// The permission prompt on screen: which host window shows the current prompt, what the rest of the desktop does while it
// shows, and the page's three calls. Pure Node (the windows are injected), so the choreography runs under test.
//
//   - A runtime request, a channel picker and an ESI write confirmation (kind `esiWrite`) show in the plugin's own pop-out when it is popped out;
//     every other prompt (install, update) in the main window; with no main window, in an open pop-out. The confirmation counts only presses of the host page
//     of the window that draws it (PromptUiDeps.esi, watchInput).
//   - An ESI write confirmation is drawn only in the plugin's own pop-out or the main window, never in another plugin's pop-out or the overview window
//     (on purpose). With neither open, the host opens the main window (showMain) and draws it there; when the main window
//     cannot be opened (the app is quitting, no showMain) or was closed again after it was opened for that confirmation, the confirmation answers cancel and
//     nothing is written. When that open fails (showMain throws, its promise rejects or answers false) before the main window or the plugin's own pop-out
//     shows, the confirmation ends with an error at once (EsiConfirms.fail: the call is unavailable, nothing is written) instead of waiting until the plugin's
//     page stops.
//   - That window's title bar switches to the ice request state; an unfocused window only gets its frame flashed, never the focus.
//   - Shield only what collides: a host window other than the prompt's is shielded (its plugin view hidden under reason
//     `shield:<prompt id>`, the shield shown, its always-on-top dropped until the shield goes) only when it is pinned or its bounds intersect the prompt
//     window's bounds. Pop-outs elsewhere (a second monitor) keep their live views. Every move, resize, pin, minimise, restore, focus or blur of the
//     involved windows, and every pop-out opening or closing, calls `refresh()`, which re-evaluates.
//   - The plugins' overlays hide only while the prompt is in front (its window visible, not minimised, focused); otherwise the thumbnails stay.
//   - Nothing shows while no host window is open: the queue waits.
//   - A window other than the main one (a pop-out, the overview window) whose content is under 480x400,
//     or whose size is unknown, does not draw the prompt or the channel picker; it draws a short notice whose one button ("Show request") shows, restores and
//     focuses the main window (opening it when it is closed or in the tray), which draws the request full size. The main window takes the request only on that
//     click or when the user focuses it while the notice is up; being visible is not enough. The notice cannot answer; one answer closes both. Once a request
//     of a run has moved to the main window, the rest of the run is drawn there while the main window stays in front.
import { coded } from '../errors';
import { cleanPicks } from '../grants';
import { STARTS_OFF, fromKeys, optionalKeys } from '../optional';
import type { OptionalSet } from '../optional';
import { MAX_BATCH } from '../prompts';
import type { PromptQueue } from '../prompts';
import type { PromptCharacters, PromptView, Rect, WindowId } from '../../shared/hostui';
import type { CallMeta, HostUiServer } from './server';
import type { EsiConfirms } from './esiconfirm';

export const MAX_SELECTED = 1024;
/** A window other than the main one whose content is under this width or height draws the notice instead of the prompt. */
export const NOTICE_MIN = { width: 480, height: 400 } as const;
const MAX_KEYS = 128;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

// The checks prompt.answer and prompt.answerBatch share.
/** The shape of `selected`: a non-empty list of at most MAX_SELECTED character ids (safe integers > 0), de-duplicated. */
function selectedShape(sel: unknown): number[] {
  if (!Array.isArray(sel) || sel.length === 0 || sel.length > MAX_SELECTED || !sel.every(n => Number.isSafeInteger(n) && n > 0)) throw coded('bad_params', 'selected');
  return [...new Set(sel as number[])];
}
/** The shape of `declined` and `turnedOn`: a list of at most MAX_KEYS strings. */
function keysShape(d: unknown, field: 'declined' | 'turnedOn'): string[] {
  if (!Array.isArray(d) || d.length > MAX_KEYS || !d.every(k => typeof k === 'string')) throw coded('bad_params', field);
  return d as string[];
}
/**
 * The declined keys against the prompt: each must be one of the optional lines `item` shows (so a required, foreign or non-canonical item is refused), and
 * a Deny names none (grants read a Deny as every optional item refused). undefined: nothing declined.
 */
function declinedFor(item: PromptView, decision: 'allow' | 'deny', keys: string[]): OptionalSet | undefined {
  const shown = shownKeys(item);
  if (decision !== 'allow' || !keys.every(k => shown.has(k))) throw coded('bad_params', 'declined');
  return setOf(keys);
}
/**
 * The keys of the switches turned on, against the prompt: each must be an item that starts off (STARTS_OFF), whose line `item` shows, and that `declined` does
 * not name too; a Deny names none. undefined: nothing turned on.
 */
function turnedOnFor(item: PromptView, decision: 'allow' | 'deny', keys: string[], declined: string[] = []): OptionalSet | undefined {
  const shown = shownKeys(item), startsOff = optionalKeys(STARTS_OFF);
  if (decision !== 'allow' || !keys.every(k => startsOff.includes(k) && shown.has(k) && !declined.includes(k))) throw coded('bad_params', 'turnedOn');
  return setOf(keys);
}
const shownKeys = (item: PromptView): Set<string> => new Set(item.lines.flatMap(l => (l.optional ? [l.optional.key] : [])));
const setOf = (keys: string[]): OptionalSet | undefined => { const set = fromKeys(keys); return Object.keys(set).length > 0 ? set : undefined; };
/** The keys one entry of prompt.answerBatch may carry (rule 4: `channels` and `trusted` never batch, and nothing else is accepted). */
const BATCH_ENTRY_KEYS = new Set(['id', 'decision', 'ticked', 'selected', 'declined', 'turnedOn']);
/**
 * PromptUiDeps.showMain's result as main.ts makes it from its open of the main window (MainWindow.open): false when the open rejected, or when the window it
 * resolved with is destroyed already (its first load aborted, and MainWindow dropped it). Never rejects.
 */
export const mainOpenResult = (open: Promise<{ isDestroyed(): boolean }>): Promise<boolean> => open.then(w => !w.isDestroyed(), () => false);
const popoutOf = (win: WindowId): string | null => (win.startsWith('popout:') ? win.slice('popout:'.length) : null);

export type PromptUiDeps = {
  server: HostUiServer;
  queue: PromptQueue<PromptView>;
  /** The host windows open now: `main` when the main window is open, `popout:<plugin id>` for each open pop-out, `view:characters` for the overview window. */
  windows: () => WindowId[];
  isFocused: (win: WindowId) => boolean;
  /** Flashes the window's frame (the taskbar entry); never focuses it. */
  flash: (win: WindowId) => void;
  /** Stops that flash (the prompt was answered, moved or cancelled). */
  unflash: (win: WindowId) => void;
  /** The window is minimised: its prompt waits there, the overlays come back. */
  minimized: (win: WindowId) => boolean;
  /** The window's on-screen bounds; undefined when it is minimised or gone (it collides with nothing then). */
  bounds: (win: WindowId) => Rect | undefined;
  /** Whether the window is pinned (always on top) as the user set it, also while the shield has dropped the pin. */
  pinned: (win: WindowId) => boolean;
  /** Drops (`on`) or restores the window's always-on-top: a shielded window must not sit above the prompt's window. */
  setShieldPin?: (win: WindowId, on: boolean) => void;
  /** The prompt, its window or the shields changed (toasts move away from the dialog). */
  changed?: () => void;
  /** The plugin whose view the main window shows now (null: none). */
  mainPlugin: () => string | null;
  /** The window's title bar request text (undefined: back to normal). */
  setRequest: (win: WindowId, text: string | undefined) => void;
  hideView: (pluginId: string, reason: string) => void;
  unhideView: (pluginId: string, reason: string) => void;
  overlays: { hideAll(reason: string): void; restoreAll(reason: string): void; /** Overlays that intersect these bounds are hidden (a visible prompt window, focused or not); null: none. */ setAvoid?(r: Rect | null): void };
  /** The picker's characters, grouped. */
  characters: () => PromptCharacters;
  /** Whether every id is a character of the vault. */
  known: (ids: number[]) => boolean;
  /**
   * "Add characters" in the picker (a vault with none): the host holds the queue, opens the add dialog and gives the prompt back when the dialog closes.
   * The queue's current prompt goes back to the front of the line meanwhile, so the dialog is never kept away by it.
   */
  addCharacters?: () => void;
  /** A window's content size: a window other than the main one under 480x400 draws the notice instead of the prompt. Undefined (size unknown): the notice. */
  size: (win: WindowId) => { width: number; height: number } | undefined;
  /**
   * "Show request": shows, restores and focuses the main window, opening it when it is closed. It may return the open's result (main.ts: mainOpenResult):
   * false, a rejection or a throw means the main window could not be opened, and an ESI write confirmation it was opened for then fails.
   */
  showMain?: () => void | Promise<boolean>;
  /** Whether showMain can open the main window now (false: the app is quitting). Absent: it can when showMain is given. */
  mainAvailable?: () => boolean;
  /**
   * The open ESI write confirmations (PromptView kind `esiWrite`). Without it such a prompt can only be cancelled. PromptUi tells it
   * where and when the confirmation is drawn, the focus of that window and that window's input events, and hands it the page's answer.
   */
  esi?: EsiConfirms;
  /**
   * Every Electron `input-event` of the host page of `win` goes to `fn` until the returned function is called (its ConfirmPress: a real press of the window
   * that draws it). Absent, or a window with no page: no press counts, so a confirmation can only be cancelled.
   */
  watchInput?: (win: WindowId, fn: (input: { type?: unknown; modifiers?: unknown }) => void) => () => void;
};

export class PromptUi {
  private shownIn: WindowId | null = null;
  private shownId: string | null = null;
  private shownPlace = ''; // "n/of" the page was last told for the shown prompt
  private noticeIn: WindowId | null = null; // The small pop-out that draws the notice of the current prompt
  private noticeId: string | null = null;
  private noticePlace = '';
  private toMain: string | null = null; // the prompt the user sent to the main window (Show request, or focusing it while the notice is up)
  private mainWasUp = false; // the main window was in front at the last sync: only a change to in front moves the prompt
  private shielded = new Map<WindowId, string | null>(); // the shielded windows, each with the plugin view hidden under it
  private shieldReason: string | null = null; // the hide reason those views carry
  private overlaysHidden = false;
  private batchShown = false; // the main window draws the permissions window (shownId is then its id)
  private shownItem: PromptView | null = null; // the item last sent to `shownIn` (an ESI write confirmation's item changes when it starts saving)
  private noticeItem: PromptView | null = null;
  // The ESI write confirmation drawn now, the window that draws it, that window's focus at the last sync, and the input watch on it.
  private esiId: string | null = null;
  private esiWin: WindowId | null = null;
  private esiFocus = false;
  private esiOff: (() => void) | undefined;
  // The confirmation the main window was opened for (no own pop-out, no main window), whether the main window has been open since, and the
  // confirmation the main window last drew.
  private esiMainFor: string | null = null;
  private esiMainSeen = false;
  private esiDrawnMain: string | null = null;
  private esiOpenFail: string | null = null; // The confirmation whose open of the main window failed (it is ending; it opens nothing again)
  /** Frames flashed so far (tests read it). */
  flashes = 0;

  constructor(private readonly d: PromptUiDeps) {
    d.queue.onCurrent(() => this.sync());
    d.queue.onChange(() => this.sync()); // a prompt that joins or leaves the line changes the count of the one on screen
    d.server.register('prompt.answer', (p, from, _wc, meta) => this.answer(p, from, meta));
    d.server.register('prompt.characters', (_p, from) => {
      if (from !== this.shownIn) throw coded('not_permitted', 'no prompt in this window');
      return d.characters();
    });
    d.server.register('prompt.shielded', (_p, from) => this.shielded.has(from));
    d.server.register('prompt.current', (_p, from) => {
      const c = d.queue.current();
      if (!c) return null;
      if (from === this.shownIn) return this.viewOf(c.item);
      return from === this.noticeIn ? this.noticeOf(c.item) : null;
    });
    d.server.register('prompt.toMain', (p, from) => this.showInMain(p, from));
    d.server.register('prompt.addCharacters', (_p, from) => {
      if (from !== this.shownIn || !d.queue.current()) throw coded('not_permitted', 'no prompt in this window');
      if (!d.addCharacters) throw coded('unavailable', 'adding characters is not available');
      d.addCharacters();
    });
    // The permissions window: only the main window draws it, so it forms only while the main window is open (refresh() rechecks).
    d.queue.setFormable(() => this.d.windows().includes('main'));
    d.queue.onBatch(() => this.sync());
    d.server.register('prompt.currentBatch', (_p, from) => {
      const b = d.queue.currentBatch();
      return b && this.batchShown && from === this.shownIn ? { id: b.id, entries: b.items } : null;
    });
    d.server.register('prompt.answerBatch', (p, from, _wc, meta) => this.answerBatch(p, from, meta));
  }

  /** Whether a prompt is on screen now (plugin toasts wait while it is). */
  showing(): boolean { return this.shownIn !== null || this.noticeIn !== null; }

  /** Whether the prompt is in front of the user: its window shows it, is not minimised and has the focus. A pending prompt behind the game or in a minimised window is not. */
  inFront(): boolean { const w = this.shownIn ?? this.noticeIn; return w !== null && this.front(w); }
  private front(win: WindowId): boolean { return !this.d.minimized(win) && this.d.isFocused(win); }

  /** The bounds of the window showing the prompt (undefined: none, or minimised). */
  promptBounds(): Rect | undefined { const w = this.shownIn ?? this.noticeIn; return w === null ? undefined : this.d.bounds(w); }

  /** The set of open host windows changed (a window opened, closed, minimised): the queue waits or shows, the prompt may move. */
  refresh(): void {
    this.d.queue.setVisible(this.d.windows().length > 0);
    this.d.queue.recheck(); // whether the main window is open decides whether a permissions window forms
    this.sync();
  }

  private target(pluginId: string, kind: PromptView['kind']): WindowId | null {
    const open = this.d.windows();
    const own: WindowId = `popout:${pluginId}`;
    // Only a request that comes from the plugin's own view (runtime, the channel picker, an ESI write confirmation) shows there; an install or update
    // question is the host's, asked in the main window. A pop-out under 480x400 draws the notice instead.
    if ((kind === 'runtime' || kind === 'channels' || kind === 'esiWrite') && open.includes(own)) return own;
    // An ESI write confirmation never falls back to another window (another plugin's pop-out, the overview): esiMain opens the main window.
    if (kind === 'esiWrite') return open.includes('main') ? 'main' : null;
    if (open.includes('main')) return 'main';
    return open[0] ?? null;
  }

  /** Whether `win` is too small for the prompt: a window other than the main one with content under 480x400, or of unknown size. */
  private small(win: WindowId): boolean {
    if (win === 'main') return false;
    const s = this.d.size(win);
    return s === undefined || s.width < NOTICE_MIN.width || s.height < NOTICE_MIN.height;
  }

  private noticeOf(item: PromptView): PromptView { return { ...this.viewOf(item), notice: true }; }

  /** The prompt as the page gets it: with its place in the run when more than one plugin prompt is in the line ("Plugin 2 of 7"). */
  private viewOf(item: PromptView): PromptView {
    const p = this.d.queue.place();
    return p && p.of > 1 ? { ...item, place: p } : item;
  }

  private text(v: PromptView): string {
    if (v.kind === 'channels') return `Chat channels · ${v.name}`;
    if (v.kind === 'esiWrite') return `Confirmation · ${v.name}`; // the confirmation's title bar
    return `${v.previousVersion !== undefined && v.by === undefined ? 'Permission update' : 'Permission request'} · ${v.name}`; // an ask about optional items of an installed plugin (`by`) is a request
  }

  private syncing = false;
  private again = false;

  // Window events can arrive while a sync drops a pin: the nested call waits and the sync runs once more.
  private sync(): void {
    if (this.syncing) { this.again = true; return; }
    this.syncing = true;
    try { do { this.again = false; this.syncOnce(); this.esiMain(); } while (this.again); } finally { this.syncing = false; }
  }

  /**
   * The ESI write confirmation next in line (the current prompt, or, while no host window is open and the queue waits, the first one waiting)
   * whose plugin has no pop-out open while the main window is closed. The host opens the main window once for it; the queue then draws it there. It answers
   * cancel (nothing written) when the main window cannot be opened, or when the main window drew it (or was opened for it) and is closed now (the user closed
   * it over the request). An open that fails before a window could draw it ends it with an error (esiOpenFailed).
   */
  private esiMain(): void {
    const esi = this.d.esi;
    if (esi === undefined) return;
    const open = this.d.windows();
    const head = this.d.queue.current() ?? (open.length === 0 ? this.d.queue.next() : null);
    if (head === null || head.item.kind !== 'esiWrite' || !esi.has(head.id)) { this.esiMainFor = null; return; }
    if (open.includes('main')) { if (this.esiMainFor === head.id) this.esiMainSeen = true; return; }
    if (open.includes(`popout:${head.pluginId}`)) return;
    if (this.esiOpenFail === head.id) return; // its open failed: it is ending with an error, no second open
    // The main window drew it, or was opened for it, and is closed now: the user closed it over the request, which goes (nothing is written).
    if (this.esiDrawnMain === head.id || (this.esiMainFor === head.id && this.esiMainSeen)) { this.esiMainFor = null; esi.cancel(head.id); return; }
    if (this.esiMainFor === head.id) return; // opening: the window shows soon (refresh)
    if (this.d.showMain === undefined || this.d.mainAvailable?.() === false) { esi.cancel(head.id); return; }
    this.esiMainFor = head.id;
    this.esiMainSeen = false;
    const id = head.id, pluginId = head.pluginId;
    let opening: Promise<boolean | void>;
    try { opening = Promise.resolve(this.d.showMain()); } catch { opening = Promise.resolve(false); }
    void opening.then(ok => ok !== false, () => false).then(ok => { if (!ok) this.esiOpenFailed(id, pluginId); });
  }

  /**
   * The open of the main window for the confirmation `id` failed. Unless a window has shown since (the main window,
   * opened another way, or the plugin's own pop-out: it draws the confirmation), the confirmation answers 'unshown' (EsiConfirms.fail): the call fails with
   * unavailable and nothing is written, instead of waiting until the plugin's page stops.
   */
  private esiOpenFailed(id: string, pluginId: string): void {
    const esi = this.d.esi;
    if (esi === undefined || this.esiMainFor !== id || this.esiMainSeen || !esi.has(id)) return;
    const open = this.d.windows();
    if (open.includes('main') || open.includes(`popout:${pluginId}`)) return;
    this.esiMainFor = null;
    this.esiOpenFail = id;
    esi.fail(id);
  }

  /**
   * The permissions window: drawn in the main window only, under its own id. Any window that showed a prompt or a notice is cleared,
   * the main window gets the request title and a flash when it is not focused, the windows over it are shielded and the overlays avoid it. It has no notice.
   */
  private syncBatch(b: { id: string; items: PromptView[] }): void {
    const target: WindowId = 'main';
    const changed = !this.batchShown || this.shownId !== b.id || this.shownIn !== target;
    this.shield(b.id, target);
    this.d.overlays.setAvoid?.(this.d.bounds(target) ?? null);
    const up = this.front(target);
    if (up && !this.overlaysHidden) { this.overlaysHidden = true; this.d.overlays.hideAll('prompt'); }
    else if (!up && this.overlaysHidden) { this.overlaysHidden = false; this.d.overlays.restoreAll('prompt'); }
    if (changed) {
      for (const old of new Set([this.shownIn, this.noticeIn])) {
        if (old !== null && old !== target) { this.d.server.emit('prompt.show', null, old); this.d.setRequest(old, undefined); this.d.unflash(old); }
      }
      this.shownIn = target;
      this.shownId = b.id;
      this.batchShown = true;
      this.shownPlace = '';
      this.shownItem = null;
      this.noticeIn = null;
      this.noticeId = null;
      this.noticePlace = '';
      this.noticeItem = null;
      this.toMain = null;
      // The batch goes out first: the renderer holds its scrim across the `prompt.show` null that follows, so the window never flickers between the two.
      this.d.server.emit('prompt.batch', { id: b.id, entries: b.items }, target);
      this.d.server.emit('prompt.show', null, target);
      this.d.setRequest(target, b.items.every(v => v.kind === 'update') ? `Permission request · update · ${b.items.length} plugins` : `Permission request · ${b.items.length} plugins`);
      if (!this.d.isFocused(target)) { this.flashes++; this.d.flash(target); }
    }
    this.esiSync(null, null);
    this.d.changed?.();
  }

  /** The main window stops drawing the permissions window (it was answered, it shrank to one prompt, it went back to the line). */
  private endBatch(): void {
    if (!this.batchShown) return;
    this.batchShown = false;
    this.shownId = null; // the single path draws whatever follows as a change
    if (this.d.windows().includes('main')) this.d.server.emit('prompt.batch', null, 'main');
  }

  private syncOnce(): void {
    const batch = this.d.queue.currentBatch();
    if (batch !== null && this.d.windows().includes('main')) { this.syncBatch(batch); return; }
    this.endBatch();
    const cur = this.d.queue.current();
    const view = cur?.item ?? null;
    const base = cur ? this.target(cur.pluginId, cur.item.kind) : null;
    if (!view || base === null) { this.teardown(); return; }
    // A small window draws the notice; the prompt waits for the main window (Show request, or the user focusing it while the notice shows)
    const notice = this.small(base) ? base : null;
    const mainOpen = this.d.windows().includes('main');
    const mainUp = mainOpen && this.front('main');
    // The next prompt of a run that went to the main window goes there too when the main window is in front as it comes (the user answered there); otherwise it
    // starts over as a notice. A run ends in teardown, which forgets toMain.
    if (this.toMain !== null && this.toMain !== view.id) this.toMain = mainUp ? view.id : null;
    if (notice !== null && this.noticeIn === notice && this.noticeId === view.id && mainUp && !this.mainWasUp) this.toMain = view.id;
    this.mainWasUp = mainUp;
    const target: WindowId | null = this.toMain === view.id && mainOpen ? 'main' : notice === null ? base : null;
    const anchor = target ?? notice ?? base; // the window the user answers in, or the one that tells them where
    const changed = this.shownId !== (target === null ? null : view.id) || this.shownIn !== target;
    const noticeChanged = this.noticeId !== (notice === null ? null : view.id) || this.noticeIn !== notice;
    // Shields first: the views are hidden before the dialog is announced. Only a drawn prompt shields; the notice alone hides nothing.
    if (target !== null) this.shield(view.id, target);
    else this.unshield(() => true);
    // The overlays hide only while the prompt is in front (its window visible, focused); otherwise the thumbnails stay.
    this.d.overlays.setAvoid?.(this.d.bounds(anchor) ?? null); // a visible prompt window is never under an overlay, focused or not
    const up = this.front(anchor);
    if (up && !this.overlaysHidden) { this.overlaysHidden = true; this.d.overlays.hideAll('prompt'); }
    else if (!up && this.overlaysHidden) { this.overlaysHidden = false; this.d.overlays.restoreAll('prompt'); }
    const place = this.d.queue.place(), placeKey = place && place.of > 1 ? `${place.n}/${place.of}` : '';
    if (!changed && !noticeChanged) {
      // the same prompt, a new count (or a new item: an ESI write confirmation that started saving): the page updates it in place
      if (target !== null && (placeKey !== this.shownPlace || view !== this.shownItem)) { this.shownPlace = placeKey; this.shownItem = view; this.d.server.emit('prompt.show', this.viewOf(view), target); }
      if (notice !== null && (placeKey !== this.noticePlace || view !== this.noticeItem)) { this.noticePlace = placeKey; this.noticeItem = view; this.d.server.emit('prompt.show', this.noticeOf(view), notice); }
      this.esiSync(view, target);
      this.d.changed?.();
      return;
    }
    // A window that showed the prompt or the notice and now shows neither is cleared first.
    for (const old of new Set([this.shownIn, this.noticeIn])) {
      if (old !== null && old !== target && old !== notice) { this.d.server.emit('prompt.show', null, old); this.d.setRequest(old, undefined); this.d.unflash(old); }
    }
    this.shownIn = target;
    this.shownId = target === null ? null : view.id;
    this.noticeIn = notice;
    this.noticeId = notice === null ? null : view.id;
    if (target !== null && changed) {
      this.shownPlace = placeKey;
      this.shownItem = view;
      this.d.setRequest(target, this.text(view));
      this.d.server.emit('prompt.show', this.viewOf(view), target);
      if (!this.d.isFocused(target)) { this.flashes++; this.d.flash(target); } // the prompt never takes the focus
    } else if (target !== null && (placeKey !== this.shownPlace || view !== this.shownItem)) { this.shownPlace = placeKey; this.shownItem = view; this.d.server.emit('prompt.show', this.viewOf(view), target); }
    if (notice !== null && noticeChanged) {
      this.noticePlace = placeKey;
      this.noticeItem = view;
      this.d.setRequest(notice, this.text(view)); // the title bar keeps the request state: the request is still this window's
      this.d.server.emit('prompt.show', this.noticeOf(view), notice);
      if (!this.d.isFocused(notice)) { this.flashes++; this.d.flash(notice); }
    } else if (notice !== null && (placeKey !== this.noticePlace || view !== this.noticeItem)) { this.noticePlace = placeKey; this.noticeItem = view; this.d.server.emit('prompt.show', this.noticeOf(view), notice); }
    this.esiSync(view, target);
    this.d.changed?.();
  }

  /**
   * The ConfirmPress of the ESI write confirmation drawn now follows where it is drawn. A new drawing (another prompt, another window, the move
   * from the notice to the main window) arms it and watches that window's input events; the window gaining the focus arms it again, losing it disarms it. A
   * confirmation drawn in an unfocused window counts no press until the window gains the focus. The notice window never feeds it (it cannot answer).
   */
  private esiSync(view: PromptView | null, target: WindowId | null): void {
    const esi = this.d.esi;
    const id = esi !== undefined && view !== null && view.kind === 'esiWrite' && target !== null ? view.id : null;
    if (id !== this.esiId || (id !== null && target !== this.esiWin)) {
      this.esiOff?.();
      this.esiOff = undefined;
      this.esiId = id;
      this.esiWin = id === null ? null : target;
      if (id === null || target === null || esi === undefined) return;
      esi.drawn(id);
      if (target === 'main') this.esiDrawnMain = id;
      this.esiOff = this.d.watchInput?.(target, e => esi.input(id, e));
      this.esiFocus = this.d.isFocused(target);
      if (!this.esiFocus) esi.blurred(id);
      return;
    }
    if (id === null || target === null || esi === undefined) return;
    const f = this.d.isFocused(target);
    if (f === this.esiFocus) return;
    this.esiFocus = f;
    if (f) esi.focused(id); else esi.blurred(id);
  }

  /** Whether `win` can sit over the dialog: pinned, or its bounds intersect the prompt window's. */
  private collides(win: WindowId, target: WindowId): boolean {
    if (this.d.pinned(win)) return true;
    const a = this.d.bounds(target), b = this.d.bounds(win);
    return a !== undefined && b !== undefined && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }

  private shield(promptId: string, target: WindowId): void {
    // Only the host windows that can sit over the dialog: pinned ones, and ones whose bounds intersect the prompt window's.
    const want = new Set(this.d.windows().filter(w => w !== target && this.collides(w, target)));
    const reason = `shield:${promptId}`;
    if (this.shieldReason !== null && this.shieldReason !== reason) this.unshield(() => true); // another prompt: every shield is redone under its reason
    this.unshield(w => !want.has(w));
    for (const w of want) {
      if (this.shielded.has(w)) continue;
      const plugin = w === 'main' ? this.d.mainPlugin() : popoutOf(w); // a host view window (the overview) holds no plugin view
      this.shielded.set(w, plugin);
      this.shieldReason = reason;
      if (plugin !== null) this.d.hideView(plugin, reason);
      this.d.setShieldPin?.(w, true);
      this.d.server.emit('prompt.shield', true, w);
    }
    // The main window may show another plugin by now (a toast's "Open"): whatever it shows stays hidden while it is shielded.
    if (this.shielded.has('main')) {
      const was = this.shielded.get('main') ?? null, now = this.d.mainPlugin();
      if (was !== now) {
        if (was !== null) this.d.unhideView(was, reason);
        if (now !== null) this.d.hideView(now, reason);
        this.shielded.set('main', now);
        this.shieldReason = reason;
      }
    }
  }

  private unshield(which: (win: WindowId) => boolean): void {
    for (const [w, plugin] of [...this.shielded]) {
      if (!which(w)) continue;
      const reason = this.shieldReason;
      this.shielded.delete(w);
      if (this.shielded.size === 0) this.shieldReason = null;
      if (plugin !== null && reason !== null) this.d.unhideView(plugin, reason);
      this.d.setShieldPin?.(w, false);
      this.d.server.emit('prompt.shield', false, w);
    }
  }

  private teardown(): void {
    this.endBatch();
    this.unshield(() => true);
    const olds = new Set([this.shownIn, this.noticeIn]);
    this.shownIn = null;
    this.shownId = null;
    this.shownPlace = '';
    this.noticeIn = null;
    this.noticeId = null;
    this.noticePlace = '';
    this.shownItem = null;
    this.noticeItem = null;
    this.toMain = null;
    this.esiSync(null, null);
    for (const old of olds) if (old !== null) { this.d.server.emit('prompt.show', null, old); this.d.setRequest(old, undefined); this.d.unflash(old); }
    this.d.overlays.setAvoid?.(null);
    if (this.overlaysHidden) { this.overlaysHidden = false; this.d.overlays.restoreAll('prompt'); }
    this.d.changed?.();
  }

  /** "Show request" on the notice: only the notice's window, only for the prompt on screen. The main window is shown and draws the prompt. */
  private showInMain(p: unknown, from: WindowId): void {
    const id = isObj(p) ? p.id : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) throw coded('bad_params', 'id');
    const cur = this.d.queue.current();
    if (!cur || cur.id !== id) throw coded('bad_params', 'id');
    if (this.noticeIn === null || from !== this.noticeIn || this.noticeId !== cur.item.id) throw coded('not_permitted', 'no notice in this window');
    this.toMain = cur.item.id;
    void Promise.resolve(this.d.showMain?.()).catch(() => {}); // a failed open leaves the notice up
    this.sync();
  }

  /**
   * The answer to one prompt. An Allow of an install or update of a plugin that is not bundled (no `source` reads as not bundled) needs the tick (`ticked`
   * exactly true: the page sends it from the Allow press, after any review gate) and a user gesture, as prompt.answerBatch rules 7 and 9 ask.
   * Only an Allow of an install or update carries `ticked`.
   */
  private answer(p: unknown, from: WindowId, meta: CallMeta): void {
    const id = isObj(p) ? p.id : undefined;
    const decision = isObj(p) ? p.decision : undefined;
    const sel = isObj(p) ? p.selected : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) throw coded('bad_params', 'id');
    if (decision !== 'allow' && decision !== 'deny') throw coded('bad_params', 'decision');
    const selected = sel === undefined ? undefined : selectedShape(sel);
    let channels: string[] | undefined;
    if (isObj(p) && p.channels !== undefined) {
      const list = cleanPicks(p.channels);
      if (list === null) throw coded('bad_params', 'channels');
      channels = list;
    }
    // Optional permissions: the keys of the switches turned off, and of those that start off and were turned on. Only an Allow carries them; the shape first,
    // the keys against the view below.
    const keys = isObj(p) && p.declined !== undefined ? keysShape(p.declined, 'declined') : undefined;
    const onKeys = isObj(p) && p.turnedOn !== undefined ? keysShape(p.turnedOn, 'turnedOn') : undefined;
    // `trusted` is the DOM event's isTrusted of the press that answers an ESI write confirmation; any other prompt takes none.
    const trusted = isObj(p) ? p.trusted : undefined;
    if (trusted !== undefined && typeof trusted !== 'boolean') throw coded('bad_params', 'trusted');
    const ticked = isObj(p) ? p.ticked : undefined;
    if (ticked !== undefined && ticked !== true) throw coded('bad_params', 'ticked');
    const cur = this.d.queue.current();
    if (!cur || cur.id !== id) throw coded('bad_params', 'id');
    if (from !== this.shownIn) throw coded('not_permitted', 'the prompt is not in this window');
    if (cur.item.kind === 'esiWrite') {
      // Allow is the confirm button ('go'), Deny is Cancel. Only the id, the decision and `trusted`: a 'go' counts only when the confirmation's ConfirmPress
      // accepts the press (armed, a real input event of this window, trusted); else the dialog stays and the page arms it again.
      if (sel !== undefined || ticked !== undefined || (isObj(p) && (p.channels !== undefined || p.declined !== undefined || p.turnedOn !== undefined))) throw coded('bad_params', 'a confirmation takes no choices');
      if (!this.d.esi || !this.d.esi.answer(id, decision === 'allow' ? 'go' : 'cancel', trusted === true)) throw coded('not_permitted', 'the press did not count');
      return;
    }
    if (trusted !== undefined) throw coded('bad_params', 'trusted');
    if (channels !== undefined && (decision !== 'allow' || cur.item.kind !== 'channels')) throw coded('bad_params', 'channels');
    if (selected !== undefined && !this.selectable(cur.item, decision, selected)) throw coded('bad_params', 'selected');
    const declined = keys === undefined ? undefined : declinedFor(cur.item, decision, keys);
    const turnedOn = onKeys === undefined ? undefined : turnedOnFor(cur.item, decision, onKeys, keys);
    const consent = cur.item.kind === 'install' || cur.item.kind === 'update';
    if (ticked !== undefined && (decision !== 'allow' || !consent)) throw coded('bad_params', 'ticked');
    if (decision === 'allow' && consent && cur.item.source !== 'bundled') {
      if (ticked !== true) throw coded('not_permitted', 'a plugin that is not bundled is allowed only with its tick');
      if (!meta.gesture) throw coded('not_permitted', 'an Allow needs a user gesture');
    }
    this.d.queue.answer(id, { decision, ...(selected ? { selected } : {}), ...(channels ? { channels } : {}), ...(declined ? { declined } : {}), ...(turnedOn ? { turnedOn } : {}) });
  }

  /** `selected` fits the prompt: an Allow of a prompt that asks for characters, every id a known character. */
  private selectable(item: PromptView, decision: 'allow' | 'deny', selected: number[]): boolean {
    return decision === 'allow' && item.charactersAsked && this.d.known(selected);
  }

  /**
   * The answer to the permissions window (rules 1-9). Nothing resolves unless every entry passes: the window that draws it (1), its
   * id (2), exactly its members once each (3), allow or deny with only the known keys (4), declined, turnedOn and selected as prompt.answer checks them (5, 6), the tick
   * of every Allow of a plugin that is not bundled (7) and a user gesture for any Allow (9). Then each member gets its own answer; a Deny is only the decision (8).
   */
  private answerBatch(p: unknown, from: WindowId, meta: CallMeta): void {
    if (!isObj(p) || !Object.keys(p).every(k => k === 'id' || k === 'entries')) throw coded('bad_params', 'params');
    const b = this.d.queue.currentBatch();
    if (b === null || !this.batchShown || from !== this.shownIn) throw coded('not_permitted', 'no permissions window in this window'); // rule 1
    if (!isId(p.id) || p.id !== b.id) throw coded('not_permitted', 'not the open permissions window'); // rule 2
    const list = p.entries;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BATCH) throw coded('bad_params', 'entries'); // rule 3
    const items = new Map(b.ids.map((id, i) => [id, b.items[i]]));
    const answers = new Map<string, { decision: 'allow' | 'deny'; selected?: number[]; declined?: OptionalSet; turnedOn?: OptionalSet }>();
    let untickedAllow = false;
    for (const e of list) {
      if (!isObj(e) || !Object.keys(e).every(k => BATCH_ENTRY_KEYS.has(k))) throw coded('bad_params', 'entry'); // rule 4: channels, trusted, any other key
      if (!isId(e.id) || answers.has(e.id)) throw coded('bad_params', 'entry id'); // rule 3
      const item = items.get(e.id);
      if (item === undefined) throw coded('bad_params', 'entry id'); // rule 3: not a member
      const decision = e.decision;
      if (decision !== 'allow' && decision !== 'deny') throw coded('bad_params', 'decision'); // rule 4
      if (e.ticked !== undefined && e.ticked !== true) throw coded('bad_params', 'ticked');
      const keys = e.declined === undefined ? undefined : keysShape(e.declined, 'declined'); // rule 5
      const declined = keys === undefined ? undefined : declinedFor(item, decision, keys);
      const turnedOn = e.turnedOn === undefined ? undefined : turnedOnFor(item, decision, keysShape(e.turnedOn, 'turnedOn'), keys);
      const selected = e.selected === undefined ? undefined : selectedShape(e.selected); // rule 6
      if (selected !== undefined && !this.selectable(item, decision, selected)) throw coded('bad_params', 'selected');
      if (decision === 'allow' && item.source !== 'bundled' && e.ticked !== true) untickedAllow = true; // rule 7
      answers.set(e.id, decision === 'deny' ? { decision } : { decision, ...(selected ? { selected } : {}), ...(declined ? { declined } : {}), ...(turnedOn ? { turnedOn } : {}) }); // rule 8
    }
    if (answers.size !== b.ids.length) throw coded('bad_params', 'entries'); // rule 3: a member is missing
    if (untickedAllow) throw coded('not_permitted', 'a plugin that is not bundled is allowed only with its tick'); // rule 7
    if ([...answers.values()].some(a => a.decision === 'allow') && !meta.gesture) throw coded('not_permitted', 'an Allow needs a user gesture'); // rule 9
    if (!this.d.queue.answerBatch(b.id, answers)) throw coded('not_permitted', 'not the open permissions window');
  }
}
