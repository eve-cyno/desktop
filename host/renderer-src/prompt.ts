// The permission prompt: drawn by the host page from the boards' `prompt`, `prompt-escalation`, `prompt-narrow` and `picker`
// templates. It opens through the host layer like every popup, so no plugin view can sit over it; Escape and a click outside do nothing on a
// permission prompt (a consent is an explicit answer; the ESI write confirmation takes Escape as Cancel, see showEsiWrite); the next prompt
// replaces the content in place and the layer stays up. Every plugin-supplied string goes in as text. The page sends the user's answer and, for the picker, only character ids.
import { call, on } from './bridge.js';
import { $, setMore, text, tpl, leaveScrim } from './dom.js';
import { setColor, setLabel } from './common.js';
import { closeAllPopups, releaseLayer, setBlocker, withLayer } from './layer.js';
import { hostDragging } from './chrome.js';
import { dragThumb } from './scrolldrag.js';
import { identityLines, lookalike } from './identity.js';
import { untransformed } from './menus.js';
import { perCharacterNoteShown, perCharacterNoteWords } from './promptnote.gen.js';
import type { BatchEntryAnswer, EsiWriteSlot, EsiWriteView, PermLine, PromptBatch, PromptCharacters, PromptView } from '../shared/hostui';

const ICONS: Record<PermLine['kind'], string> = {
  characters: 'users', esi: 'key', network: 'globe', localNetwork: 'globe', logs: 'file', clipboard: 'clip', overlays: 'square', hotkeys: 'kbd', windowThumbnails: 'eye', windows: 'eye',
  notifications: 'bell', services: 'link', storage: 'server', database: 'server', ai: 'spark', account: 'wallet', files: 'file', fit: 'cpu', gameEvents: 'file', background: 'power', reset: 'warn', wasm: 'layers',
};
const END_SLACK = 2; // the list counts as read within 2 px of its end
const PICKS_MAX = 32; // keep in step with grants.ts cleanPicks
const LIST_MIN_PX = 60;
/** The "Unchanged since" row of an update prompt (the board's opacity .75, contrast 2026-11-09): dark blends the ink 75% into the dialog as the opacity did, light takes the next ink down. */
const UNCHANGED_TITLE = 'light-dark(var(--c-fg-muted), color-mix(in srgb, var(--c-fg) 75%, var(--c-void-2)))';
const UNCHANGED_NOTE = 'light-dark(var(--c-fg-dim), color-mix(in srgb, var(--c-fg-muted) 75%, var(--c-void-2)))';
const BODY_MIN_PX = 48; // the channel picker's scrolled body at the least (a guard: every window that draws the picker is at least 480x400)

let latest: PromptView | null = null;
let latestBatch: PromptBatch | null = null; // the permissions window: while it is up the host's `prompt.show` is null
let ui: { scrim: HTMLElement; id: string | null } | undefined;
let opening = false;
let shieldEl: HTMLElement | undefined;
let raiseFailures = 0;
let wizardHold = false; // the add-characters / re-authorisation dialog (wizard.ts) is up: the page below it is inert and no popup opens over it

const TITLE_BAR_PX = 34; // the title bar (`.tb`): the shield starts below it, so the window's own buttons and drag region stay reachable

/** The shield stops the pointer and the scrim stops it too; `inert` stops the keyboard (Tab, Enter on a tile or a rail item) reaching what is under either. */
function syncInert(win: HTMLElement): void {
  const on = shieldEl !== undefined || ui !== undefined || wizardHold;
  for (const el of win.querySelectorAll<HTMLElement>('.top, .shell, .pv, [data-shield-inert]')) el.inert = on;
}

/** The wizard dialog is up (true) or gone (false): the page below it is inert and no popup (menu, palette, hover card) opens over it. */
export function holdInert(win: HTMLElement, on: boolean): void { wizardHold = on; syncInert(win); }

export function initPrompt(win: HTMLElement): void {
  setBlocker(() => ui !== undefined || opening || shieldEl !== undefined || latest !== null || latestBatch !== null || wizardHold);
  const setShield = (onShield: boolean): void => {
    shieldEl?.remove();
    shieldEl = undefined;
    if (onShield) {
      shieldEl = $(tpl('shield'), '.shield');
      shieldEl.style.top = `${TITLE_BAR_PX}px`; // repo-only glue (divergence.md): the board's shield covers the whole window
      win.append(shieldEl);
    }
    syncInert(win);
  };
  on('prompt.shield', setShield);
  // A page that has just loaded (or reloaded) asks whether another window's prompt covers it.
  // The window gaining the focus re-arms the dialog: the click that activates the window must never answer it.
  window.addEventListener('focus', () => { if (ui) { arm(); rearm?.(); } }); // rearm: the ESI write confirmation's button dims again for ARM_MS
  void call('prompt.shielded', {}).then(v => { if (v && !shieldEl) setShield(true); }).catch(() => {});
  // The host sends `prompt.batch` before the null `prompt.show` of the same moment; a batch holds until a batch null or a prompt of its own replaces it.
  on('prompt.batch', b => { latestBatch = b; if (b === null) paStates = new Map(); void sync(win); });
  on('prompt.show', v => { latest = v; if (v !== null) { latestBatch = null; paStates = new Map(); } void sync(win); });
  // A page that has just loaded (or reloaded) asks what its window shows.
  void call('prompt.current', {}).then(v => { if (v && latest === null && latestBatch === null) { latest = v; void sync(win); } }).catch(() => {});
  void call('prompt.currentBatch', {}).then(b => { if (b && latestBatch === null && latest === null) { latestBatch = b; void sync(win); } }).catch(() => {});
}

/** What the scrim draws: the prompt, or the notice of a pop-out too small for it. The same prompt switching between them is drawn again. */
const keyOf = (v: PromptView): string => (v.notice ? `notice:${v.id}` : v.id);

async function sync(win: HTMLElement): Promise<void> {
  if (opening) return;
  if (latest === null && latestBatch === null) {
    if (ui) { const gone = ui.scrim; ui = undefined; leaveScrim(gone); releaseLayer(); offResize?.(); watchFooter(undefined); syncInert(win); }
    return;
  }
  if (ui) {
    if (latestBatch !== null) { if (ui.id !== `batch:${latestBatch.id}`) renderBatch(ui.scrim, latestBatch); }
    else if (latest === null) return;
    else if (ui.id !== keyOf(latest)) render(ui.scrim, latest);
    else { placeTag(ui.scrim); if (latest.kind === 'esiWrite' && latest.esiWrite?.busy === true && !latest.notice) esiBusy?.(); } // the host says the write runs
    return;
  }
  opening = true;
  try {
    closeAllPopups(); // a menu or the palette never stays open beside a consent
    await withLayer(() => {
      const scrim = $(tpl('scrim-below'), '.scrim');
      win.append(scrim);
      ui = { scrim, id: null };
      syncInert(win); // the scrim stops the pointer; the keyboard must not reach the tiles, the search or the rail under it either
    }, true);
    raiseFailures = 0;
  } catch { ui = undefined; syncInert(win); raiseFailures++; }
  finally { opening = false; }
  // The prompt may have changed or gone while the layer was rising. A refused raise is tried again after a growing pause, not in a tight loop.
  if (raiseFailures === 0) void sync(win);
  else setTimeout(() => { void sync(win); }, Math.min(2000, 100 * 2 ** Math.min(raiseFailures, 5)));
}

// ---- building the dialog -------------------------------------------------------------------------------------------------------

// A dialog that was just drawn (or replaced by the next prompt) ignores its buttons for a moment, so the second click of a double-click or a
// held key never answers a prompt the user has not seen.
const ARM_MS = 500;
let armedAt = 0;
// Test hook: `data-prompt-armed` on the body is the page time from which a press counts again (a window that gains the focus arms the dialog again)
const arm = (): void => { armedAt = performance.now() + ARM_MS; document.body.dataset.promptArmed = String(Math.ceil(armedAt)); };
// `fn` gets the DOM event of the press (the host counts an ESI write confirmation only when that event `isTrusted`).
const press = (el: HTMLElement, fn: (e: Event) => void, role = 'button'): void => {
  el.tabIndex = 0;
  el.setAttribute('role', role);
  const go = (e: Event): void => { if (!el.classList.contains('dis') && !el.closest('.mo-leave') && performance.now() >= armedAt) fn(e); }; // a leaving prompt never counts: the host already has the answer
  el.addEventListener('click', go);
  el.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); go(e); } else if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });
};

function setDisabled(btn: HTMLElement, off: boolean): void {
  btn.classList.toggle('dis', off);
  btn.setAttribute('aria-disabled', String(off));
  if (off) btn.tabIndex = -1; else btn.tabIndex = 0;
}

// A dimmed "Allow with 2 off" says why: every switch is off, so there is nothing to allow. The reason is a line in the footer's spacer, which the dimmed button
// names (`aria-describedby`), and the button stays in the tab ring so the keyboard reaches it too (its press does nothing while dimmed); the tooltip says it again.
// Inline glue (the stylesheet is the design's, verbatim); all of it goes once a switch is on. How the line wraps is fitFooter's (one line, or two beside the primary).
const WHY_NOT = 'Turn at least one on, or press Not now.';
const WHY_STYLE: Record<string, string> = { 'font-size': '12px', color: 'var(--c-fg-dim)', 'text-align': 'right', 'min-width': '0', padding: '0 8px' };
function whyNot(dlg: HTMLElement, allow: HTMLElement, none: boolean): void {
  const sp = dlg.querySelector<HTMLElement>('.dlg-f .sp');
  if (sp) {
    sp.id = 'prompt-allow-why';
    sp.setAttribute('aria-live', 'polite'); // before the text: a live region announces what comes into it
    sp.textContent = none ? WHY_NOT : '';
    for (const [k, v] of Object.entries(WHY_STYLE)) sp.style.setProperty(k, none ? v : '');
  }
  if (none) {
    allow.title = WHY_NOT;
    if (sp) allow.setAttribute('aria-describedby', 'prompt-allow-why');
    allow.tabIndex = 0;
  } else {
    allow.removeAttribute('title');
    allow.removeAttribute('aria-describedby');
  }
  // The reason came or went: the footer fits again (a reason that does not fit beside the buttons takes a row of its own)
  const f = allow.closest<HTMLElement>('.dlg-f');
  if (f) fitFooter(f);
}

/** Replaces the dialog's own text node (the one beside the cyno mark and the `.r` tag). */
function headerText(dlg: HTMLElement, s: string): void {
  const h = $(dlg, '.dlg-h');
  for (const n of [...h.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
  h.insertBefore(document.createTextNode(s), h.querySelector('.r'));
}

/**
 * The dialog header's right-hand tag: "Drawn by EVE-Cyno" for a single prompt; while several plugin prompts are in the line (a first run groups the bundled plugins into one permissions window; single prompts remain for the rest) it says
 * which one this is and how many follow ("Plugin 2 of 7 · 5 more after this"). Copy only, the board's `.r` slot (divergence.md). The prompt's own words, not a count of anything else.
 */
export function placeText(p: { n: number; of: number } | undefined): string {
  if (!p || p.of < 2 || p.n < 1 || p.n > p.of) return 'Drawn by EVE-Cyno';
  const more = p.of - p.n;
  return `Plugin ${p.n} of ${p.of} \u00b7 ${more === 0 ? 'last one' : `${more} more after this`}`;
}
function placeTag(scrim: HTMLElement): void {
  const r = scrim.querySelector<HTMLElement>('.dlg-h .r');
  if (r) text(r, placeText(latest?.notice || latest?.kind === 'esiWrite' ? undefined : latest?.place)); // the notice and the ESI write confirmation keep the trust mark
}

function monoLines(el: HTMLElement, lines: string[]): void {
  el.replaceChildren();
  lines.forEach((l, i) => { if (i > 0) el.append(document.createElement('br')); el.append(document.createTextNode(l)); });
}

// ---- optional items ------------------------------------------------------------------------------------------
/**
 * The switches of one prompt. Every optional line has a key; the keys switched off go to the host as `declined` with an Allow. The state lives as long as the prompt
 * (the picker's Back returns to the same switches); the rows, the summary, the Allow button and the reset row follow it through `bind`. A single optional item that is
 * the whole question (nothing required is new) has no switch: Not now and Allow answer it.
 */
class Opts {
  readonly keys: string[];
  readonly off = new Set<string>();
  readonly shown: boolean;
  private follow: (() => void) | undefined;
  private frozen = false;
  /** The keys whose switch starts off (the host marks the line): an Allow grants one only by naming it in `turnedOn`. */
  readonly startsOff: string[];
  constructor(readonly v: PromptView) {
    this.keys = v.lines.flatMap(l => (l.optional ? [l.optional.key] : []));
    this.startsOff = v.lines.flatMap(l => (l.optional && l.startsOff ? [l.optional.key] : []));
    this.shown = this.keys.length > 0 && !(v.optionalOnly === true && this.keys.length === 1);
    if (this.shown) for (const k of this.startsOff) this.off.add(k);
  }
  /** `turnedOn` of an Allow: the starts-off items left on. A question with no switch is about its one item, so Allow names it. */
  turnedOn(): string[] { return this.startsOff.filter(k => !this.shown || this.isOn(k)); }
  /** A switch differs from how the prompt first drew it. */
  changed(): boolean { return this.shown && this.keys.some(k => this.off.has(k) !== this.startsOff.includes(k)); }
  isOn(key: string): boolean { return !this.off.has(key); }
  /** While an answer is on its way the switches hold still (what was sent is what the user chose). */
  freeze(on: boolean): void { this.frozen = on; }
  /** Draws the state again (an answer the host refused leaves the dialog open). */
  resync(): void { this.follow?.(); }
  flip(key: string): void {
    if (this.frozen) return;
    if (this.off.has(key)) this.off.delete(key); else this.off.add(key);
    this.follow?.();
  }
  bind(fn: () => void): void { this.follow = fn; }
  /** The Allow button: the switches that are off, said in its label. */
  allowLabel(): string {
    const off = this.shown ? this.off.size : 0;
    return off > 0 ? `Allow with ${off} off` : this.v.optionalOnly === true || !isUpdate(this.v) ? 'Allow' : 'Allow update';
  }
  /** Nothing would be allowed: only optional items are asked and every switch is off. */
  nothing(): boolean { return this.shown && this.v.optionalOnly === true && this.off.size === this.keys.length; }
  /** The reset row shows while the required part fires it (no `resetWhen`) or one of the origins that fire it stays on. */
  resetShown(): boolean {
    const w = this.v.resetWhen;
    return w === undefined || w.length === 0 || w.some(o => this.isOn(`network:${o}`));
  }
  summary(): string {
    const req = this.v.lines.filter(l => l.kind !== 'reset' && !l.optional).map(l => l.title);
    if (this.keys.length === 0) return req.join(' \u00b7 ');
    // the local network line's title is the switch's label: asked alone, the summary names the access instead (board lan-1)
    if (req.length === 0 && this.keys.length === 1 && this.keys[0] === 'localNetwork') return 'Access to this computer and your local network';
    if (req.length === 0) return this.v.lines.filter(l => l.optional).map(l => l.title).join(' \u00b7 ');
    const n = this.keys.length, off = this.shown ? this.off.size : 0;
    return [...req, off > 0 ? `${n - off} of ${n} optional on` : `${n} optional`].join(' \u00b7 ');
  }
}

/** What an optional line asks for, in the words of the runtime title ("asks for your implants"). */
function askedWord(l: PermLine): string {
  const key = l.optional?.key ?? '';
  // as permtext.ts's shownHost, which the renderer cannot import: an http origin keeps its scheme, so it never reads as an https host
  if (key.startsWith('network:')) { try { const u = new URL(key.slice('network:'.length)); return u.protocol === 'http:' ? `http://${u.host}` : u.host; } catch { return key.slice('network:'.length); } }
  if (key === 'clipboard:read') return 'the clipboard';
  if (key === 'notifications') return 'notifications';
  if (key === 'localNetwork') return 'access to this computer and your local network';
  const bare = l.title.replace(/^(?:Read|Search for) /, '');
  return bare !== l.title ? bare : l.title.charAt(0).toLowerCase() + l.title.slice(1);
}

/**
 * An optional-permission ask of an installed plugin: made by the plugin (permissions.request) or by the user (a Privacy switch). It reads as a request, never as an update.
 * Only the host's `by` says so: an in-place update with only optional items new, asked while the plugin's view is open (kind runtime), stays an update, as the
 * title bar reads it (hostui/prompt.ts).
 */
const asksNow = (v: PromptView): boolean => v.optionalOnly === true && v.lines.some(l => l.optional !== undefined) && v.by !== undefined;
/** Whether the dialog is an update's (it names the old version): an ask about optional items is not, even when its view carries the plugin's own version. */
const isUpdate = (v: PromptView): boolean => v.previousVersion !== undefined && !asksNow(v);
const lcFirst = (t: string): string => t.charAt(0).toLowerCase() + t.slice(1);
/** The plugin's ask in the runtime title: what it reads ("asks for your implants"), or the action of a write scope ("asks to set autopilot waypoint"). */
function pluginAsks(v: PromptView, keys: string[]): string {
  if (keys.length !== 1) return `asks for ${keys.length} permissions`;
  const l = v.lines.find(x => x.optional !== undefined)!;
  return l.optional!.key.startsWith('esi:') && l.optional!.key.includes('.write_') ? `asks to ${lcFirst(l.title)}` : `asks for ${askedWord(l)}`;
}

/**
 * The lead in two parts: its opener ("Only what is new is listed.") and its facts (who asked, what a refusal does, that the optional items can stay off). The compact dialog
 * says the same facts after "Read the whole list. Allow unlocks at the end.", so both sizes say the same thing. Copy only (divergence.md).
 */
function leadOf(v: PromptView, opts: Opts): { open: string; facts: string } {
  const opt = opts.keys.length > 0, one = opts.keys.length === 1;
  // A Privacy switch is the user's own ask: the lead says where they asked; the note says what Not now does, once.
  if (asksNow(v) && v.by === 'user') return { open: '', facts: `You asked for ${one ? 'this' : 'these'} in Settings > Privacy.` };
  if (isUpdate(v)) {
    if (v.optionalOnly === true) return { open: 'Only what is new is listed.', facts: 'It runs without them.' };
    // The board's lead names the old version it keeps ("Keep 1.0.3 runs the old version with its old permissions"); an escalation in place has no old version to keep
    // (the host sends no `keepVersion`), so it says the plugin stays off. With optional items it also says the update can run without them. A bundled plugin's update that asks
    // only for kinds it never held (`denyRuns`) keeps running on a Deny, with them revoked: the lead says that instead (copy only).
    const no = v.keepVersion !== undefined ? `Keep ${v.keepVersion} runs the old version with its old permissions.`
      : v.denyRuns === true ? 'If you do not allow it, the plugin keeps running without it. You can allow it later in Settings > Privacy.'
      : 'If you do not allow it, the plugin stays off until you do.';
    return { open: 'Only what is new is listed.', facts: opt ? `${no} The update runs without the optional ones.` : no };
  }
  if (v.kind === 'runtime') return { open: '', facts: asksNow(v) ? `It asked while you were using it. It also runs without ${one ? 'this permission' : 'these permissions'}.` : 'It asked while you were using it. Nothing is granted until you answer.' };
  return { open: 'Review what it can see.', facts: opt ? 'It runs without the optional ones.' : '' };
}
const joined = (...parts: string[]): string => parts.filter(x => x !== '').join(' ');

/** One optional row from the board's row template: the tag stays, the switch only where `opts` shows switches. */
function optRow(l: PermLine, mark: boolean, opts: Opts): HTMLElement {
  const r = $(tpl('prompt-opt-row'), '.req');
  r.classList.toggle('new', mark);
  if (l.kind === 'wasm') r.dataset.kind = 'wasm'; // board desktop-host-wasm: the row's hook (no styling)
  r.querySelector('use')?.setAttribute('href', `#i-${ICONS[l.kind]}`);
  text($(r, 'b'), mark ? `NEW: ${l.title}` : l.title);
  text($(r, '.d'), l.detail);
  const m = $(r, '.m');
  if (l.mono.length > 0) monoLines(m, l.mono); else m.remove();
  const tog = $(r, '.tog');
  const key = l.optional?.key ?? '';
  if (!opts.shown) { tog.remove(); r.removeAttribute('style'); return r; }
  tog.dataset.key = key;
  tog.setAttribute('aria-label', l.title);
  const sync = (): void => {
    const on = opts.isOn(key);
    tog.classList.toggle('on', on);
    tog.setAttribute('aria-checked', String(on));
    $(r, 'svg').style.color = on ? '' : 'var(--c-fg-dim)'; // the board dims the icon of an item that is off
  };
  sync();
  press(tog, () => opts.flip(key), 'switch');
  return r;
}

/** One `.req` row from a prototype clone (the Marketplace page draws a listing's permission lines with this too: the same lines as the prompt). */
export function reqRow(proto: HTMLElement, l: PermLine, mark: boolean): HTMLElement {
  const r = proto.cloneNode(true) as HTMLElement;
  r.removeAttribute('style');
  r.classList.toggle('new', mark);
  r.querySelector('use')?.setAttribute('href', `#i-${ICONS[l.kind]}`);
  text($(r, 'b'), mark ? `NEW: ${l.title}` : l.title);
  let d = r.querySelector<HTMLElement>('.d');
  if (!d) { d = document.createElement('div'); d.className = 'd'; $(r, 'b').after(d); }
  text(d, l.detail);
  r.querySelector('.m')?.remove();
  if (l.mono.length > 0) { const m = document.createElement('div'); m.className = 'm'; monoLines(m, l.mono); d.after(m); }
  return r;
}

/**
 * The line under the plugin's name: who made it, its version and where it came from. "signed" ends the line only for a plugin the
 * marketplace installed (`source: market`, the host's word); a manual copy reads "unverified" after the author and "not signed" at the end; a
 * bundled plugin or a request that names no source carries neither.
 */
function subOf(v: PromptView, update: boolean): string {
  const ver = `v${v.version}${update && v.previousVersion !== undefined && v.previousVersion !== v.version ? ` (update from v${v.previousVersion})` : ''}`;
  const who = v.author ? [`by ${v.author}`, ...(v.source === 'manual' ? ['unverified'] : [])] : [];
  return [...who, ver, ...(v.source === 'market' ? ['signed'] : v.source === 'manual' ? ['not signed'] : [])].join(' \u00b7 ');
}

/**
 * The rows above "Asks for": the "Not signed" row for a manual copy, and (an update that changes who the plugin is, UpdateIdentity) a row of the same
 * form that says what changed; a look-alike change reads "Looks alike". Copy only, a repo-only fallback (divergence.md): the design draws no change of author.
 */
function trustRows(v: PromptView): HTMLElement[] {
  const rows: HTMLElement[] = [];
  if (v.source === 'manual') rows.push($(tpl('prompt-unsigned'), '.sum'));
  const said = v.identity ? identityLines(v.identity) : [];
  if (v.identity && said.length > 0) {
    const r = $(tpl('prompt-unsigned'), '.sum');
    text($(r, '.sl'), lookalike(v.identity) ? 'Looks alike' : 'Changed');
    text($(r, ':scope > span:not(.sl)'), said.join(' '));
    rows.push(r);
  }
  return rows;
}

/**
 * The install and update prompts name where the plugin comes from, above "Asks for". A private source: its name (the user's text: cut with an ellipsis, in full as
 * the title) and the not-reviewed line, which stay above the scrolling list of a compact prompt. The official index: the Source row only, with the name the host sends. The host
 * decides (`sourceKind`): a view without it has no Source row, whatever its `source`; the page never names the official index by itself. A manual copy,
 * a bundled plugin and the other kinds have none (the manual copy has its own "Not signed" row).
 */
function sourceRows(v: PromptView): HTMLElement[] {
  if (v.kind !== 'install' && v.kind !== 'update') return [];
  if (v.sourceKind !== 'official' && v.sourceKind !== 'private') return [];
  const row = $(tpl('src-prompt-source'), '.sum');
  row.dataset.src = 'true';
  const name = $(row, 'span > span');
  const shown = v.sourceName ?? '';
  text(name, shown);
  name.title = shown;
  return v.sourceKind === 'private' ? [row, $(tpl('src-prompt-notrev'), '.sum')] : [row];
}

/** Fills everything above the buttons: header, plugin box, title, lead, summary and the rows. Returns the row container. */
function fillBody(dlg: HTMLElement, v: PromptView, tplName: 'prompt' | 'prompt-escalation' | 'prompt-narrow', opts: Opts): HTMLElement {
  const upd = isUpdate(v);
  headerText(dlg, upd ? 'Permission update' : 'Permission request');
  const pbox = $(dlg, '.pbox');
  setColor(pbox, v.colorClass);
  text($(pbox, 'b'), v.name);
  text($(pbox, '.sub'), subOf(v, upd));
  const asked = asksNow(v), byUser = asked && v.by === 'user', one = opts.keys.length === 1;
  // the local network line's title starts with "Allow" itself
  const title = byUser ? `Allow ${v.name} to ${one ? lcFirst(v.lines.find(l => l.optional !== undefined)!.title.replace(/^Allow access to /, 'access ')) : `use ${opts.keys.length} permissions`}`
    : asked ? `${v.name} ${pluginAsks(v, opts.keys)}` : upd ? `${v.name} ${v.version} asks for more` : `${v.name} wants to…`;
  text($(dlg, 'h2'), title);
  const lead = leadOf(v, opts);
  text($(dlg, '.lead'), joined(lead.open, lead.facts));
  const sum = $(dlg, '.sum');
  sum.before(...sourceRows(v), ...trustRows(v));
  text($(sum, '.sl'), upd ? 'New' : byUser ? 'You asked' : 'Asks for'); // the user's own ask: the summary does not say the plugin asked (m4, n2)
  const val = sum.querySelector<HTMLElement>(':scope > span:not(.sl)');
  // The titles joined with " · ": keep in step with permSummary (src/permtext.ts), which the renderer cannot import (a sole localNetwork item reads "Access to this computer and your local network", see summary()). The reset row is a notice, not something asked for;
  // the optional items are counted ("3 of 4 optional") unless they are all there is, then they are named.
  if (val) text(val, opts.summary());
  // The rows: the template's own `.req` are prototypes, then removed.
  const host = tplName === 'prompt-narrow' ? $(dlg, '.dlg-l .in') : $(dlg, '.dlg-b');
  const protoPlain = $(dlg, '.req:not(.new)').cloneNode(true) as HTMLElement;
  for (const r of [...host.querySelectorAll(':scope > .req')]) r.remove();
  const rows: HTMLElement[] = [];
  if (upd) {
    const un = protoPlain.cloneNode(true) as HTMLElement;
    un.removeAttribute('style');
    un.dataset.unchanged = '1';
    // the board draws the whole row at opacity .75; a word at .75 of Latte's ink is 3.7:1, so the words take a colour and only the icon keeps the opacity
    // (dark: the same blend over the dialog, so Cyno looks as before; light: the next ink down, 4.5:1 or more)
    $(un, '.i').style.opacity = '.75';
    un.querySelector('use')?.setAttribute('href', '#i-check');
    text($(un, 'b'), `Unchanged since ${v.previousVersion}`);
    $(un, 'b').style.color = UNCHANGED_TITLE;
    let d = un.querySelector<HTMLElement>('.d');
    if (!d) { d = document.createElement('div'); d.className = 'd'; $(un, 'b').after(d); }
    d.style.color = UNCHANGED_NOTE;
    text(d, v.unchanged.length > 0 ? `${v.unchanged.map((l, i) => i === 0 ? l.title : lcFirst(l.title)).join(', ')}. Not shown again.` : 'Nothing else.');
    un.querySelector('.m')?.remove();
    rows.push(un);
  }
  for (const l of v.lines) {
    const row = l.optional ? optRow(l, upd && l.new === true, opts) : reqRow(protoPlain, l, upd && l.new === true);
    if (l.kind === 'reset') row.dataset.reset = 'true';
    rows.push(row);
  }
  if (asked) { // the board's note: Allow restarts the plugin's page
    const note = $(tpl('prompt-note'), '.note');
    text($(note, 'span'), byUser ? `Allow restarts ${v.name}\u2019s page to use ${one ? 'it' : 'them'}. Not now leaves ${one ? 'it' : 'them'} off.` : `Allow restarts ${v.name}\u2019s page to use the new permission${one ? '' : 's'}. Not now changes nothing.`);
    rows.push(note);
  }
  if (v.perCharacterNote) { // Allow starts no sign-in; shown while a marked row is on (perCharacterNoteShown, host/shared/promptnote.ts)
    const note = $(tpl('prompt-note'), '.note');
    note.querySelector('use')?.setAttribute('href', '#i-info');
    text($(note, 'span'), perCharacterNoteWords(v, k => opts.isOn(k))); // the words of the groups that are on
    note.dataset.perCharacter = 'true';
    if (!perCharacterNoteShown(v, k => opts.isOn(k))) note.style.display = 'none';
    rows.push(note);
  }
  host.append(...rows);
  return host;
}

/**
 * A compact dialog whose pinned footer would scroll who asks away: only the summary line and the "Requests always show in the title
 * bar" line give way (the title bar names the plugin on one line, chrome.ts). The plugin's box, the title, the lead and the trust rows (Not signed, Changed, Looks
 * alike) move into the gated list (`list`, its `.in`) and scroll with it: fixed above it they would leave it no room, scrolled away or hidden they would be lost.
 * Rows moved into a list that already gates keep the header's left edge (the gate starts the rows 4 px in).
 */
function shortWindow(dlg: HTMLElement, list: HTMLElement | null): void {
  dlg.dataset.tiny = 'true';
  for (const el of dlg.querySelectorAll<HTMLElement>('.sum:not(.bad):not([data-src]), .rl2')) el.style.display = 'none';
  if (!list) return;
  const who = [dlg.querySelector<HTMLElement>('.dlg-b > .pbox'), dlg.querySelector<HTMLElement>('.dlg-b > h2'), dlg.querySelector<HTMLElement>('.dlg-b > .lead'),
    ...dlg.querySelectorAll<HTMLElement>('.dlg-b > .sum.bad, .dlg-b > .sum[data-src]')].filter((el): el is HTMLElement => el !== null);
  list.prepend(...who);
  if (list.parentElement?.tabIndex === 0) for (const el of who) el.style.marginLeft = '-4px';
}

type Btns = { deny: HTMLElement; allow: HTMLElement | null; selected: HTMLElement | null };

/** Rebuilds the footer: Deny / "Don't allow", then the allow buttons. The template's own buttons are prototypes. */
function fillFooter(dlg: HTMLElement, v: PromptView, o: {
  onDeny: () => void; onAllow: () => void; onSelected: (() => void) | null; allowLabel?: string; allowAll: boolean;
}): Btns {
  const upd = isUpdate(v);
  const f = $(dlg, '.dlg-f');
  const protoN = $(f, '.btn.lg.n').cloneNode(true) as HTMLElement;
  const protoG = $(f, '.btn.lg.g').cloneNode(true) as HTMLElement;
  protoG.classList.remove('dis');
  const sp = $(f, '.sp').cloneNode(true) as HTMLElement;
  f.replaceChildren();
  const deny = protoN;
  // "Keep <version>" only where an old version can be kept (a staged update, the host's `keepVersion`); an escalation in place keeps "Don't allow".
  // Only optional items new: the refusal is "Not now" (the plugin runs without them), on a staged update too (no Keep: the new version runs either way) and on a bundled first start;
  // a market install keeps Deny (the host sets no `optionalOnly` there).
  const keep = upd && v.optionalOnly !== true && v.keepVersion !== undefined;
  setLabel(deny, v.optionalOnly === true ? 'Not now' : upd ? (keep ? `Keep ${v.keepVersion}` : "Don't allow") : 'Deny');
  // "Not now" and "Keep <version>" are plain buttons on the boards, in the plain and the compact dialog alike; Deny keeps its icon
  if (v.optionalOnly === true || keep) deny.querySelector('svg')?.remove();
  press(deny, o.onDeny);
  f.append(deny, sp);
  let selected: HTMLElement | null = null, allow: HTMLElement | null = null;
  if (o.onSelected) {
    selected = protoG.cloneNode(true) as HTMLElement;
    setLabel(selected, 'Allow for selected characters only');
    press(selected, o.onSelected);
    f.append(selected);
  }
  if (o.allowAll) {
    allow = protoG.cloneNode(true) as HTMLElement;
    setLabel(allow, o.allowLabel ?? (upd && v.optionalOnly !== true ? 'Allow update' : 'Allow'));
    press(allow, o.onAllow);
    f.append(allow);
  }
  return { deny, allow, selected };
}

// ---- the footer's fit (inline glue, the stylesheet is the design's) ------------------------------------------------------------

const GATE_MIN_PX = 48; // the gated list of a compact dialog at the least: the footer stays pinned and the body scrolls under it rather than the list getting less
// The inline properties fitFooter owns, cleared before each fit
const FIT_F = ['flex-wrap', 'flex-shrink', 'padding-right'];
const FIT_SP = ['display', 'flex', 'order', 'white-space', 'overflow', 'text-overflow'];
const FIT_BTN = ['flex', 'justify-content', 'padding', 'min-width', 'margin-left', 'display', 'text-align', 'line-height', 'overflow', 'text-overflow'];
const FIT_ICON = ['display', 'vertical-align', 'margin-right'];

const labelOf = (b: HTMLElement): string => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent ?? '').join('').trim();

/** A label longer than its box: a block box, which the browser ellipsizes (a flex box does not); the label stays the button's own text and its tooltip says it whole. */
function cut(b: HTMLElement): void {
  Object.assign(b.style, { display: 'block', textAlign: 'center', lineHeight: `${b.clientHeight}px`, overflow: 'hidden', textOverflow: 'ellipsis' });
  const icon = b.querySelector<SVGElement>(':scope > svg');
  if (icon && icon.style.display !== 'none') Object.assign(icon.style, { verticalAlign: 'middle', marginRight: '7px' });
  if (!b.hasAttribute('title')) { b.title = labelOf(b); b.dataset.cut = ''; }
}

/**
 * Fits the footer to its width, measured on the attached footer (a detached one measures nothing, so it is only reset). The rules of
 * the boards desktop-host-prompt-footer:
 * - The board's single row whenever it fits. In a short dialog (`data-tiny`, shortWindow) a footer of one or two buttons keeps that row: the refusal drops its icon
 *   and both buttons take 12 px of side padding. Buttons that still do not fit wrap onto rows of their own, each the full width; a label longer than its row is
 *   ellipsized and the button's tooltip says it whole. Every window that draws the prompt is at least 480x400 (a smaller pop-out draws the notice), so the
 *   compact footer of the 360 px boards is no longer drawn.
 * - The reason a button is dimmed (whyNot, in the spacer) is never hidden. It stays on one line beside the buttons, or takes a row of its own, the first
 *   (`order: -1`), and the last button keeps the right edge.
 * - The footer stays pinned: when it leaves the gated list under 48 px, the list keeps 48 px and the body scrolls between the header and the footer (pin); where that
 *   would scroll who asks away, those rows move into the list first (shortWindow). Only when the
 *   footer leaves the body no room for the whole list (three full-width rows in a short wide window) does the dialog scroll under its header instead (the host's
 *   `scroll` class on the dialog, its gutter taken out of the right-hand paddings), so the last button is a scroll away inside the window.
 */
function fitFooter(f: HTMLElement): void {
  const dlg = f.closest<HTMLElement>('.dlg');
  const sp = f.querySelector<HTMLElement>(':scope > .sp');
  const btns = [...f.querySelectorAll<HTMLElement>(':scope > .btn')];
  const reset = (): void => {
    for (const p of FIT_F) f.style.removeProperty(p);
    if (sp) for (const p of FIT_SP) sp.style.removeProperty(p);
    for (const b of btns) {
      for (const p of FIT_BTN) b.style.removeProperty(p);
      const icon = b.querySelector<SVGElement>(':scope > svg');
      if (icon) for (const p of FIT_ICON) icon.style.removeProperty(p);
      if (b.dataset.cut !== undefined) { b.removeAttribute('title'); delete b.dataset.cut; }
    }
  };
  reset();
  const top = dlg?.scrollTop ?? 0; // a dialog that scrolls keeps its place across a fit (a switch flipped, a label changed)
  if (dlg) { unscroll(dlg); unpin(dlg); }
  if (!f.isConnected || !dlg || btns.length === 0) return;
  fitWidth.set(f, Math.round(dlg.getBoundingClientRect().width));
  const tiny = dlg.dataset.tiny === 'true' && btns.length <= 2;
  const reason = sp !== null && (sp.textContent ?? '').trim() !== '' ? sp : null;
  const over = (): boolean => {
    const right = f.getBoundingClientRect().right - parseFloat(getComputedStyle(f).paddingRight);
    return f.scrollWidth > f.clientWidth + 0.5 || btns.some(b => b.getBoundingClientRect().right > right + 0.5);
  };
  const place = (): void => {
    if (reason) Object.assign(reason.style, { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }); // one line, beside the buttons or on its own row
    if (tiny) for (const b of btns) { b.style.padding = '0 12px'; b.querySelector<SVGElement>(':scope > svg')?.style.setProperty('display', 'none'); }
    if (over()) {
      f.style.flexWrap = 'wrap';
      if (reason) { reason.style.flex = '1 1 100%'; reason.style.order = '-1'; } else sp?.style.setProperty('display', 'none');
      for (const b of btns) {
        b.style.flex = '1 1 100%';
        b.style.justifyContent = 'center';
        b.style.minWidth = '0';
        if (b.scrollWidth > b.clientWidth + 0.5) cut(b); // longer than its row
      }
    } else if (reason && reason.scrollWidth > reason.clientWidth + 0.5) {
      f.style.flexWrap = 'wrap';
      reason.style.flex = '1 1 100%';
      reason.style.order = '-1';
      btns[btns.length - 1].style.marginLeft = 'auto';
    }
  };
  place();
  const list = dlg.classList.contains('cmp') ? dlg.querySelector<HTMLElement>('.dlg-l') : null;
  if (!list || list.clientHeight >= GATE_MIN_PX) return;
  const floor = `0 0 ${GATE_MIN_PX + list.offsetHeight - list.clientHeight}px`; // 48 px inside the list's borders
  const body = dlg.querySelector<HTMLElement>(':scope > .dlg-b');
  // Who asks never scrolls away: when the pin would scroll more than the body's top padding away, the plugin's box, the title, the lead and the trust
  // rows move into the list as in a short window, and the footer fits again with that window's rules
  if (body && dlg.dataset.tiny !== 'true' && GATE_MIN_PX - list.clientHeight > parseFloat(getComputedStyle(body).paddingTop)) {
    shortWindow(dlg, list.querySelector<HTMLElement>(':scope > .in'));
    fitFooter(f);
    return;
  }
  if (body && pin(dlg, body, list, floor)) return;
  dlg.classList.add('scroll');
  dlg.dataset.fitScroll = '';
  const head = dlg.querySelector<HTMLElement>(':scope > .dlg-h');
  if (head) Object.assign(head.style, { position: 'sticky', top: '0', zIndex: '1', flexShrink: '0' });
  if (body) body.style.flex = '0 0 auto';
  list.style.flex = floor;
  // The scrollbar's gutter comes out of the right-hand paddings, so the header, the list and the footer keep their widths (the header stays one line); the footer is
  // placed again on that width
  const cs = getComputedStyle(dlg), gutter = dlg.offsetWidth - dlg.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
  const inset = (el: HTMLElement): void => { if (gutter > 0) el.style.paddingRight = `${Math.max(0, parseFloat(getComputedStyle(el).paddingRight) - gutter)}px`; };
  if (head) inset(head);
  if (body) inset(body);
  reset();
  f.style.flexShrink = '0';
  inset(f);
  place();
  dlg.scrollTop = top;
}

/**
 * The pinned footer: the gated list keeps its 48 px and the body scrolls between the header and the footer, kept at its end so the whole
 * list shows (what is scrolled away is the body's top padding, or what sits above the list). The scrollbar's gutter comes out of the body's right-hand padding, so the
 * list keeps its width. False (nothing changed) when the body cannot show the whole list even so.
 */
function pin(dlg: HTMLElement, body: HTMLElement, list: HTMLElement, floor: string): boolean {
  dlg.dataset.fitPin = '';
  list.style.flex = floor;
  // The host's scroller (`.scroll`); the board's `.dlg.cmp .dlg-b { overflow: hidden }` outranks it, so the scroll is also set inline, beside the class (PAR-scroll-class)
  body.classList.add('scroll'); body.style.overflowY = 'auto';
  const gutter = body.offsetWidth - body.clientWidth;
  if (gutter > 0) body.style.paddingRight = `${Math.max(0, parseFloat(getComputedStyle(body).paddingRight) - gutter)}px`;
  if (body.clientHeight < list.offsetHeight) { unpin(dlg); return false; }
  body.scrollTop = body.scrollHeight;
  return true;
}

/** Undoes the pinned footer of fitFooter. */
function unpin(dlg: HTMLElement): void {
  if (dlg.dataset.fitPin === undefined) return;
  delete dlg.dataset.fitPin;
  const body = dlg.querySelector<HTMLElement>(':scope > .dlg-b');
  if (body) { body.classList.remove('scroll'); for (const p of ['overflow-y', 'padding-right']) body.style.removeProperty(p); }
  dlg.querySelector<HTMLElement>('.dlg-l')?.style.removeProperty('flex');
}

/** A pinned dialog's body stays at its end: what a focus scroll moved goes back (Gate.reveal). */
function pinnedEnd(list: HTMLElement): void {
  const dlg = list.closest<HTMLElement>('.dlg'), body = list.closest<HTMLElement>('.dlg-b');
  if (dlg?.dataset.fitPin !== undefined && body) body.scrollTop = body.scrollHeight;
}

/** Undoes the scrolling dialog of fitFooter. */
function unscroll(dlg: HTMLElement): void {
  if (dlg.dataset.fitScroll === undefined) return;
  delete dlg.dataset.fitScroll;
  dlg.classList.remove('scroll');
  const head = dlg.querySelector<HTMLElement>(':scope > .dlg-h');
  if (head) for (const p of ['position', 'top', 'z-index', 'flex-shrink', 'padding-right']) head.style.removeProperty(p);
  const body = dlg.querySelector<HTMLElement>(':scope > .dlg-b');
  if (body) for (const p of ['flex', 'padding-right']) body.style.removeProperty(p);
  dlg.querySelector<HTMLElement>('.dlg-l')?.style.removeProperty('flex');
}

// The footer on screen is watched by one observer (the old footer is let go on each new dialog and when the prompt goes): a dialog that changes width fits its footer
// again. Only a new width refits, and on the next frame: a fit changes the footer's height, never the dialog's width, so the observer never loops.
let footerRo: ResizeObserver | undefined;
let footerOn: HTMLElement | undefined;
const fitWidth = new WeakMap<HTMLElement, number>();
function watchFooter(f: HTMLElement | undefined): void {
  if (footerOn === f) return;
  if (footerOn) footerRo?.unobserve(footerOn);
  footerOn = f;
  if (!f) return;
  footerRo ??= new ResizeObserver(entries => {
    const els = entries.map(e => e.target as HTMLElement);
    requestAnimationFrame(() => {
      for (const el of els) if (el.isConnected && fitWidth.get(el) !== Math.round(el.closest('.dlg')?.getBoundingClientRect().width ?? 0)) fitFooter(el);
    });
  });
  footerRo.observe(f);
}

/** The footer of a dialog just put on screen: watched, and fitted before anything measures the dialog. */
function fitNew(dlg: HTMLElement): HTMLElement {
  const f = $(dlg, '.dlg-f');
  watchFooter(f);
  fitFooter(f);
  return f;
}

// ---- the dialog's life ---------------------------------------------------------------------------------------------------------

let session = 0;
let offResize: (() => void) | undefined; // the one resize listener of the dialog on screen (the ESI write confirmation's also removes its document Escape listener)
let resizeListeners = 0; // test hook: data-prompt-resize on the body
// The ESI write confirmation on screen: `rearm` dims its confirm button again for ARM_MS (the window gained the focus), `esiBusy` draws the Saving state
let rearm: (() => void) | undefined;
let esiBusy: (() => void) | undefined;

function render(scrim: HTMLElement, v: PromptView): void {
  const mine = ++session;
  if (ui) ui.id = keyOf(v);
  watchFooter(undefined);
  rearm = undefined;
  esiBusy = undefined;
  if (v.notice) {
    offResize?.();
    showNotice(scrim, v);
    return;
  }
  if (v.kind === 'esiWrite') {
    offResize?.();
    showEsiWrite(scrim, v, mine);
    return;
  }
  const upd = isUpdate(v);
  const sending = { on: false };
  const opts = new Opts(v);
  const answer = (decision: 'allow' | 'deny', selected?: number[], channels?: string[]): void => {
    if (sending.on) return;
    sending.on = true;
    opts.freeze(true);
    for (const b of scrim.querySelectorAll<HTMLElement>('.dlg-f .btn')) setDisabled(b, true);
    const declined = decision === 'allow' && opts.shown ? [...opts.off] : []; // the switches turned off; Deny names none
    // The host takes an Allow of an install or update of a plugin that is not bundled only with the tick: this press, made after any review gate
    const ticked = decision === 'allow' && (v.kind === 'install' || v.kind === 'update') && v.source !== 'bundled';
    const turnedOn = decision === 'allow' ? opts.turnedOn() : [];
    void call('prompt.answer', { id: v.id, decision, ...(selected ? { selected } : {}), ...(channels ? { channels } : {}), ...(declined.length > 0 ? { declined } : {}), ...(turnedOn.length > 0 ? { turnedOn } : {}), ...(ticked ? { ticked: true as const } : {}) }).catch(() => {
      if (mine === session) { sending.on = false; opts.freeze(false); for (const b of scrim.querySelectorAll<HTMLElement>('.dlg-f .btn')) setDisabled(b, false); opts.resync(); } // resync: Allow dims or stays gated as the state says
    });
  };
  if (v.kind === 'channels') {
    offResize?.();
    showChannels(scrim, v, list => answer('allow', undefined, list), () => answer('deny'));
    return;
  }
  const level = v.charactersLevel;
  let step: 'list' | 'picker' = 'list';
  // A resized window re-measures: plain or compact dialog, and the review gate starts again (it never opens early).
  let timer: number | undefined;
  const onResize = (): void => {
    if (mine !== session) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => { if (mine === session && step === 'list' && !sending.on && (window.innerWidth !== drawn.w || window.innerHeight !== drawn.h)) showList(); }, 150);
  };
  offResize?.();
  window.addEventListener('resize', onResize);
  offResize = () => { window.removeEventListener('resize', onResize); document.body.dataset.promptResize = String(--resizeListeners); offResize = undefined; };
  document.body.dataset.promptResize = String(++resizeListeners);
  const drawn = { w: 0, h: 0 }; // the window's size the list was drawn for: a resize event that changes nothing (the grow it waited for) draws nothing again
  const showList = (): void => {
    step = 'list';
    drawn.w = window.innerWidth;
    drawn.h = window.innerHeight;
    arm();
    scrim.replaceChildren();
    // A dialog that fits the window is the board's plain one; a longer list is the compact one with a clipped, gated list.
    let dlg = $(tpl(upd ? 'prompt-escalation' : 'prompt'), '.dlg');
    sizeTo(scrim, dlg);
    fillBody(dlg, v, upd ? 'prompt-escalation' : 'prompt', opts);
    let btns = fillFooter(dlg, v, {
      onDeny: () => answer('deny'), onAllow: () => answer('allow'), allowAll: level !== 'selected', allowLabel: opts.allowLabel(),
      onSelected: v.charactersAsked ? () => void showPicker() : null,
    });
    scrim.append(dlg);
    placeTag(scrim); // the header's tag, before the footer and the list are measured
    fitNew(dlg); // before fits() measures the dialog
    let gate: Gate | undefined;
    // The switches, the summary, the Allow button and the reset row follow the state (a locked gate keeps its own label and state until the end of the list).
    // Then the footer fits its labels again, and a gated list whose box changed with it is measured again.
    const follow = (): void => {
      if (sending.on) return;
      for (const t of dlg.querySelectorAll<HTMLElement>('.tog[data-key]')) {
        const on = opts.isOn(t.dataset.key ?? '');
        t.classList.toggle('on', on);
        t.setAttribute('aria-checked', String(on));
        t.closest<HTMLElement>('.req')?.querySelector<HTMLElement>('svg')?.style.setProperty('color', on ? '' : 'var(--c-fg-dim)');
      }
      const sp = dlg.querySelector<HTMLElement>('.sum:not(.bad):not([data-src]) > span:not(.sl)');
      if (sp) text(sp, opts.summary());
      const rr = dlg.querySelector<HTMLElement>('.req[data-reset]');
      if (rr) { const was = rr.style.display; rr.style.display = opts.resetShown() ? '' : 'none'; if (was !== rr.style.display) gate?.relayout(); }
      const pn = dlg.querySelector<HTMLElement>('.note[data-per-character]');
      if (pn) {
        const was = pn.style.display, words = $(pn, 'span'), said = words.textContent;
        pn.style.display = perCharacterNoteShown(v, k => opts.isOn(k)) ? '' : 'none';
        text(words, perCharacterNoteWords(v, k => opts.isOn(k))); // the words follow the switches (one group's text, or both)
        if (was !== pn.style.display || said !== words.textContent) gate?.relayout();
      }
      if (gate?.locked()) gate.relock();
      if (btns.allow && !gate?.locked()) {
        setLabel(btns.allow, opts.allowLabel());
        const none = opts.nothing();
        setDisabled(btns.allow, none);
        whyNot(dlg, btns.allow, none);
      }
      fitFooter($(dlg, '.dlg-f'));
      gate?.resized();
    };
    opts.bind(follow);
    follow(); // the plain dialog is measured with what the state draws (a reset row a switch turned off before a resize stays hidden, a reason in the footer)
    if (!fits(scrim, dlg)) {
      scrim.replaceChildren();
      dlg = $(tpl('prompt-narrow'), '.dlg');
      sizeTo(scrim, dlg);
      const host = fillBody(dlg, v, 'prompt-narrow', opts);
      btns = fillFooter(dlg, v, {
        onDeny: () => answer('deny'), onAllow: () => answer('allow'), allowAll: level !== 'selected', allowLabel: opts.allowLabel(),
        onSelected: v.charactersAsked ? () => void showPicker() : null,
      });
      scrim.append(dlg);
      placeTag(scrim);
      fitNew(dlg); // before the gate measures the list; follow() below fits it again to the gate's label
      const list = $(dlg, '.dlg-l');
      gate = new Gate(list, host, [btns.allow, btns.selected].filter((b): b is HTMLElement => b !== null), btns.allow ?? btns.selected, btns.allow ? () => opts.allowLabel() : null, follow);
      // S:21's copy while the list gates, then the lead's own facts where the prompt has optional items (the same facts as the plain dialog, m1)
      if (gate.firstFocus()) text($(dlg, '.lead'), joined('Read the whole list. Allow unlocks at the end.', opts.keys.length > 0 ? leadOf(v, opts).facts : ''));
    }
    follow(); // the Allow button and the reset row start from the state (a switch the user turned off before a resize stays off)
    placeTag(scrim);
    trap(dlg);
    (gate?.firstFocus() ?? btns.deny).focus();
  };

  const showPicker = async (): Promise<void> => {
    let data: PromptCharacters;
    let failedLoad = false;
    try { data = await call('prompt.characters', {}); }
    catch (e) {
      // Only an unavailable vault is "locked"; any other failure says so plainly.
      const code = (e as { code?: unknown } | null)?.code;
      const locked = code === 'unavailable' || code === 'keychain_unavailable';
      data = { groups: [], locked };
      failedLoad = !locked;
    }
    if (mine !== session) return;
    step = 'picker';
    arm();
    scrim.replaceChildren();
    const dlg = $(tpl('picker'), '.dlg');
    sizeTo(scrim, dlg);
    headerText(dlg, upd ? 'Permission update' : 'Permission request');
    const pbox = $(dlg, '.pbox');
    setColor(pbox, v.colorClass);
    text($(pbox, 'b'), v.name);
    text($(pbox, '.sub'), subOf(v, false));
    text($(dlg, 'h2'), `Which characters can ${v.name} see?`);
    const chosen = new Set<number>();
    const body = $(dlg, '.g2c');
    const protoCol = $(body, ':scope > div').cloneNode(true) as HTMLElement;
    const protoRow = $(protoCol, '.hr').cloneNode(true) as HTMLElement;
    const protoH = $(protoCol, 'h4').cloneNode(true) as HTMLElement;
    body.replaceChildren();
    let allow: HTMLElement | null = null;
    const refresh = (): void => {
      if (!allow) return;
      setLabel(allow, `Allow for ${chosen.size} ${chosen.size === 1 ? 'character' : 'characters'}`);
      setDisabled(allow, chosen.size === 0);
      const f = allow.closest<HTMLElement>('.dlg-f');
      if (f) fitFooter(f); // the label changed (only measured once on screen)
    };
    const empty = !data.locked && !failedLoad && data.groups.every(g => g.characters.length === 0); // a usable vault with no character in it
    const noList = data.locked || failedLoad || empty;
    if (noList) {
      const lead = $(dlg, '.lead');
      text(lead, failedLoad ? 'Your characters could not be loaded' : empty
        ? (level === 'all' ? 'No characters yet. Use Add characters to sign one in, or choose Allow for all.' : 'No characters yet, so there is nothing to choose. Use Add characters to sign one in.')
        : 'Unlock your keychain to choose characters');
      body.remove();
    } else {
      for (const g of data.groups) {
        const col = document.createElement('div');
        const h = protoH.cloneNode(true) as HTMLElement;
        text(h, `${g.name.toUpperCase()} · ${g.characters.length}`);
        col.append(h);
        for (const c of g.characters) {
          const r = protoRow.cloneNode(true) as HTMLElement;
          const chk = $(r, '.chk');
          chk.className = 'chk';
          const glyph = chk.firstElementChild?.cloneNode(true); // the prototype row is ticked: keep its check, draw it only while ticked
          chk.replaceChildren();
          const av = $(r, '.av');
          const od = av.querySelector('.od');
          av.replaceChildren(document.createTextNode(initials(c.name)));
          if (od) av.append(od.cloneNode(true));
          av.classList.remove('on');
          text($(r, 'span[style]'), c.name);
          r.tabIndex = 0;
          r.setAttribute('role', 'checkbox');
          r.setAttribute('aria-checked', 'false');
          r.dataset.id = String(c.id);
          const flip = (): void => {
            const on = !chosen.has(c.id);
            if (on) chosen.add(c.id); else chosen.delete(c.id);
            chk.classList.toggle('on', on);
            if (on && glyph) chk.replaceChildren(glyph.cloneNode(true)); else chk.replaceChildren();
            r.setAttribute('aria-checked', String(on));
            refresh();
          };
          r.addEventListener('click', flip);
          r.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } });
          col.append(r);
        }
        body.append(col);
      }
      body.style.maxHeight = `${Math.max(120, scrim.clientHeight - 300)}px`;
      body.classList.add('scroll');
    }
    const f = $(dlg, '.dlg-f');
    const protoN = $(f, '.btn.lg.n').cloneNode(true) as HTMLElement;
    const protoG = $(f, '.btn.lg.g').cloneNode(true) as HTMLElement;
    const sp = $(f, '.sp').cloneNode(true) as HTMLElement;
    f.replaceChildren();
    const back = protoN;
    setLabel(back, 'Back');
    press(back, () => { if (mine === session) showList(); });
    if (noList) {
      // No character can be chosen: Back to the rows, Deny, or (when the plugin asks for all and the vault is only locked) Allow all.
      const deny = protoN.cloneNode(true) as HTMLElement;
      setLabel(deny, 'Deny');
      press(deny, () => answer('deny'));
      f.append(back, sp, deny);
      if (empty) {
        // The way out of a vault with no character (after "Skip setup" or "Add later"): the add dialog, the same entry as the Characters page's Add card. The host holds this
        // prompt in the line meanwhile and shows it again when the dialog closes; Allow for selected characters then lists the new character. With "all" asked, Allow for all stays the primary.
        const addBtn = (level === 'all' ? protoN : protoG).cloneNode(true) as HTMLElement;
        setLabel(addBtn, 'Add characters');
        press(addBtn, () => {
          if (mine !== session || addBtn.classList.contains('dis')) return;
          setDisabled(addBtn, true);
          void call('prompt.addCharacters', {}).catch(() => { if (mine === session) setDisabled(addBtn, false); });
        });
        f.append(addBtn);
      }
      if (level === 'all' && !failedLoad) { const all = protoG; setLabel(all, empty ? 'Allow for all' : 'Allow'); press(all, () => answer('allow')); f.append(all); }
    } else {
      allow = protoG;
      press(allow, () => { if (chosen.size > 0) answer('allow', [...chosen]); });
      f.append(back, sp, allow);
      refresh();
    }
    scrim.append(dlg);
    fitNew(dlg); // the character picker's footer fits as the list's does (Back, Deny, Add characters, Allow)
    placeTag(scrim);
    trap(dlg);
    back.focus();
  };

  showList();
}

/**
 * The channel picker (board "Channel picker"): the picks first, then the seen channels, a filter, a typed name, the count. A channel a client never logged can only be typed.
 * A window too low for the board loses the title-bar line, the plugin box and the lead, then the list shrinks, then the body scrolls between the header and the footer
 * (repo-only glue, divergence.md): Cancel and Save stay in the window. A resized window fits the picker again.
 */
/**
 * (board `pf-s` of desktop-host-prompt-footer.html): a pop-out under 480x400 draws this notice instead of the prompt. Its one
 * button asks the host to show the main window, which draws the prompt full size; the notice never answers and closes when the request is answered there.
 */
function showNotice(scrim: HTMLElement, v: PromptView): void {
  arm();
  scrim.replaceChildren();
  // An ESI write confirmation's notice is the same notice with that dialog's title ("Save to game", "Delete from game")
  const w = v.kind === 'esiWrite' ? v.esiWrite : undefined;
  const dlg = $(tpl(w !== undefined ? 'esiw-notice' : 'prompt-small'), '.dlg');
  if (w !== undefined) headerText(dlg, w.texts.title);
  sizeTo(scrim, dlg);
  const btn = $(dlg, '.dlg-f .btn');
  press(btn, () => { void call('prompt.toMain', { id: v.id }).catch(() => {}); });
  scrim.append(dlg);
  placeTag(scrim);
  trap(dlg);
  btn.focus();
}

function showChannels(scrim: HTMLElement, v: PromptView, save: (list: string[]) => void, cancel: () => void): void {
  arm();
  scrim.replaceChildren();
  const dlg = $(tpl('channels'), '.dlg');
  const width0 = dlg.style.width; // the board's width, before sizeTo narrows it to the window
  sizeTo(scrim, dlg);
  const pbox = $(dlg, '.pbox');
  setColor(pbox, v.colorClass);
  text($(pbox, 'b'), v.name);
  text($(pbox, '.sub'), subOf(v, false));
  text($(dlg, 'h2'), `Which channels can ${v.name} read?`);
  const list = $(dlg, '.ch-list');
  const height0 = list.style.height; // the board's list height
  const proto = $(list, '.hr').cloneNode(true) as HTMLElement;
  list.replaceChildren();
  const seen = v.channels?.seen ?? [];
  const picked = new Set(v.channels?.picked ?? []);
  const names = [...picked, ...seen.filter(n => !picked.has(n)).sort((a, b) => a.localeCompare(b))];
  const filter = $(dlg, '.ch-filter') as HTMLInputElement;
  const typed = $(dlg, '.ch-typed') as HTMLInputElement;
  const add = $(dlg, '.ch-add');
  const count = $(dlg, '.ch-count');
  filter.tabIndex = 0; typed.tabIndex = 0;
  const syncAdd = (): void => {
    const name = typed.value.trim();
    setDisabled(add, name === '' || (picked.size >= PICKS_MAX && !picked.has(name)));
  };
  const row = (name: string): HTMLElement => {
    const r = proto.cloneNode(true) as HTMLElement;
    const on = picked.has(name), full = !on && picked.size >= PICKS_MAX;
    const box = $(r, '.chk');
    box.classList.toggle('on', on);
    if (!on) box.replaceChildren();
    text($(r, ':scope > span:not(.chk)'), name);
    r.style.opacity = full ? '.45' : '';
    r.classList.toggle('dis', full);
    press(r, () => {
      if (on) picked.delete(name); else picked.add(name);
      draw(name);
    });
    r.setAttribute('role', 'checkbox');
    r.setAttribute('aria-checked', String(on));
    if (full) { r.setAttribute('aria-disabled', 'true'); r.tabIndex = -1; }
    return r;
  };
  const draw = (focus?: string): void => {
    const needle = filter.value.trim().toLowerCase();
    const shown = names.filter(n => n.toLowerCase().includes(needle));
    const rows = shown.map(n => ({ n, r: row(n) }));
    list.replaceChildren(...rows.map(x => x.r));
    if (rows.length === 0) {
      const none = $(tpl('channels-none'), '.ch-none');
      if (names.length === 0) text(none, 'No chat logs found yet. Turn on Log Chat to File in the game, or type a channel name below.');
      list.append(none);
    }
    const full = picked.size >= PICKS_MAX;
    text(count, `${picked.size} of ${PICKS_MAX}`);
    count.style.color = full ? 'var(--c-warn-text)' : 'var(--c-fg-dim)'; // --c-warn-text: --c-warn darkened under a light colour scheme (tokens.css)
    syncAdd();
    rows.find(x => x.n === focus)?.r.focus();
  };
  const addTyped = (): void => {
    const name = typed.value.trim();
    if (name === '' || (picked.size >= PICKS_MAX && !picked.has(name))) return;
    if (!names.includes(name)) names.unshift(name);
    picked.add(name);
    typed.value = '';
    filter.value = '';
    draw();
  };
  filter.addEventListener('input', () => draw());
  typed.addEventListener('input', syncAdd);
  typed.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); addTyped(); } });
  press(add, addTyped);
  press($(dlg, '.dlg-f .btn.lg.n'), cancel);
  press($(dlg, '.dlg-f .btn.lg.g'), () => save([...picked]));
  draw();
  scrim.append(dlg);
  placeTag(scrim); // the header's tag, before the picker is measured
  const body = $(dlg, '.dlg-b');
  const over = (): number => bottomOf(dlg) - scrim.getBoundingClientRect().bottom + 8;
  // Each fit starts from the board's layout (the window may have grown since the last one); the picks, the filter and the typed name stay.
  const fit = (): void => {
    dlg.style.width = width0;
    sizeTo(scrim, dlg);
    for (const sel of ['.rl2', '.pbox', '.lead']) $(dlg, sel).style.removeProperty('display');
    list.classList.add('scroll');
    list.style.height = height0;
    body.classList.remove('scroll');
    body.style.removeProperty('max-height');
    for (const sel of ['.rl2', '.pbox', '.lead']) if (!fits(scrim, dlg)) $(dlg, sel).style.display = 'none';
    if (!fits(scrim, dlg)) list.style.height = `${Math.max(LIST_MIN_PX, list.clientHeight - over())}px`;
    // Still too low (a pop-out under about 400 px, down to its 240 px minimum): the body scrolls between the header and the footer, so Cancel and Save stay in the
    // window and the title, the filter, the list and the typed name are a scroll away (inline glue and the host's `scroll` class, as the picker's `.g2c`). One scrollbar:
    // the list gives up its own and is drawn whole inside the body.
    if (!fits(scrim, dlg)) {
      list.classList.remove('scroll');
      list.style.removeProperty('height');
      body.classList.add('scroll');
      body.style.maxHeight = `${Math.max(BODY_MIN_PX, body.getBoundingClientRect().height - over())}px`;
    }
    body.scrollTop = 0; // the title first
  };
  fit();
  trap(dlg);
  filter.focus({ preventScroll: true });
  // A resized window fits the picker again (the dialog's one resize listener, as the list's)
  let timer: number | undefined;
  const onResize = (): void => { clearTimeout(timer); timer = window.setTimeout(fit, 150); };
  window.addEventListener('resize', onResize);
  offResize = () => { window.removeEventListener('resize', onResize); clearTimeout(timer); document.body.dataset.promptResize = String(--resizeListeners); offResize = undefined; };
  document.body.dataset.promptResize = String(++resizeListeners);
}

// ---- the host's confirmation of an ESI fitting write ---------------------------------------------------------------------
//
// Board desktop-host-esi-write.html, template `esiw-dialog` (the dialog, byte for byte) and `esiw-undo`
// (the delete warning line). Every string is the host's view (PromptView.esiWrite: host texts, the vault's character name, the engine's item names, the
// plugin's names cleaned by the host) and goes in with textContent only. Cancel has the focus first. The confirm button is disarmed (dimmed,
// aria-disabled, data-armed false) for ARM_MS after the dialog is drawn and after the window gains the focus; the host counts a press only
// when its own rule agrees (hostapi/esiwrite.ts ConfirmPress), so the page sends `trusted` (the press event's isTrusted) and the host decides.
// Escape is Cancel (a confirmation, not a consent; Cancel stores nothing, as the host's other confirmations take Escape): a
// trusted, non-repeated Escape keydown answers deny, never in the Saving state or while an answer is on its way. It listens on the document while
// the dialog is on screen, so a focus that left the dialog still has it; a key inside another host dialog's scrim is not this dialog's. A click outside
// does nothing. An Escape pressed while the window is moved by its title bar is the drag's: the window manager's move loop takes it (the page gets no key),
// and a host-driven drag (chrome.ts) cancels the drag with it, so the dialog does not answer then (hostDragging).

/** The dialog's width: the board's 680 px (the template is its 620 px board art); a window narrower than it clamps it (sizeTo). */
const ESIW_WIDTH = 680;
/** The board's dialog heights: save, replace (the Then deletes line), delete (no description). */
const ESIW_HEIGHT: Record<EsiWriteView['action'], number> = { save: 500, replace: 520, delete: 470 };
/** The list's slot headings in the board's order (High slots to Cargo are the board's; Subsystems, Services, Fighters and Other the same style for the slots it does not draw). */
const ESIW_SLOTS: [EsiWriteSlot, string][] = [['high', 'High slots'], ['mid', 'Mid slots'], ['low', 'Low slots'], ['rig', 'Rigs'], ['subsystem', 'Subsystems'],
  ['service', 'Services'], ['drones', 'Drones'], ['fighters', 'Fighters'], ['cargo', 'Cargo'], ['other', 'Other']];

/** One row per item name in a slot group, its quantities summed ("Heavy Missile Launcher II ×3" for three launchers), in the order they first come. */
export function esiRows(lines: EsiWriteView['fitting']['lines'], slot: EsiWriteSlot): { name: string; quantity: number }[] {
  const rows: { name: string; quantity: number }[] = [];
  for (const l of lines) {
    if (l.slot !== slot) continue;
    const r = rows.find(x => x.name === l.name);
    if (r) r.quantity += l.quantity; else rows.push({ name: l.name, quantity: l.quantity });
  }
  return rows;
}

function showEsiWrite(scrim: HTMLElement, v: PromptView, mine: number): void {
  const w = v.esiWrite;
  if (w === undefined) return; // the host sends a kind esiWrite prompt with its view; nothing to draw without one (and nothing can answer it)
  offResize?.();
  arm();
  scrim.replaceChildren();
  const dlg = $(tpl('esiw-dialog'), '.dlg');
  const hook = (h: string): HTMLElement => $(dlg, `[data-t="${h}"]`);
  text(hook('esiw-title'), w.texts.title);
  text(hook('esiw-lead'), w.texts.lead);
  text(hook('esiw-name'), w.fitting.name);
  const desc = w.action !== 'delete' && w.fitting.description !== ''; // a delete draws no description; an empty one has no row either
  if (desc) text(hook('esiw-description'), w.fitting.description);
  else hook('esiw-description').closest('[data-t="esiw-sum"]')?.remove();
  text(hook('esiw-ship'), w.fitting.shipName);
  text(hook('esiw-lines'), String(w.fitting.lines.length)); // one per ESI item, as the game counts them
  const then = hook('esiw-then');
  if (w.texts.thenDeletes !== undefined) text($(then, 'span'), w.texts.thenDeletes);
  else then.remove();
  const source = hook('esiw-source');
  for (const n of [...source.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove(); // the icon stays, the words are the host's
  source.append(document.createTextNode(w.texts.source));
  if (w.texts.undo !== undefined) {
    const undo = $(tpl('esiw-undo'), '[data-t="esiw-undo"]');
    for (const n of [...undo.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
    undo.append(document.createTextNode(w.texts.undo));
    source.before(undo);
  }
  // The list: the template's rows are the prototypes (a slot heading, the description row, a line with its quantity)
  const list = hook('esiw-list');
  const inner = $(list, '.in');
  const slotProto = $(inner, '[data-t="esiw-slot"]').cloneNode(true) as HTMLElement;
  const descProto = $(inner, '[data-t="esiw-desc-full"]').cloneNode(true) as HTMLElement;
  const lineProto = $(inner, '[data-t="esiw-line"]').cloneNode(true) as HTMLElement; // the board's first line has its count (×3)
  inner.replaceChildren();
  const heading = (s: string): void => { const el = slotProto.cloneNode(true) as HTMLElement; text(el, s); inner.append(el); };
  if (desc) {
    heading('Description');
    const d = descProto.cloneNode(true) as HTMLElement;
    text($(d, 'span'), w.fitting.description);
    inner.append(d);
  }
  for (const [slot, label] of ESIW_SLOTS) {
    const rows = esiRows(w.fitting.lines, slot);
    if (rows.length === 0) continue;
    heading(label);
    for (const r of rows) {
      const el = lineProto.cloneNode(true) as HTMLElement;
      text($(el, 'span'), r.name);
      if (r.quantity > 1) text($(el, '.q'), `×${r.quantity}`);
      else $(el, '.q').remove(); // a single item has no count
      inner.append(el);
    }
  }
  // The footer: Cancel and the confirm button (Delete is the destructive one)
  const cancel = hook('esiw-cancel');
  const confirm = hook('esiw-confirm');
  text(cancel, w.texts.cancel);
  text(confirm, w.texts.confirm);
  if (w.action === 'delete') confirm.classList.replace('g', 'bad');
  // The board draws Cancel's focus ring inline (a picture cannot focus); it goes when Cancel loses the focus, and the host's ring draws from then on
  cancel.addEventListener('blur', () => { cancel.style.removeProperty('outline'); cancel.style.removeProperty('outline-offset'); }, { once: true });
  let sending = false;
  let armTimer: number | undefined;
  const armed = (on: boolean): void => {
    confirm.classList.toggle('dis', !on);
    if (on) confirm.removeAttribute('aria-disabled'); else confirm.setAttribute('aria-disabled', 'true');
    confirm.dataset.armed = String(on);
  };
  // Dimmed for ARM_MS, then the save state. The page's own gate (press(), armedAt) and the host's ConfirmPress hold the same rule.
  const disarm = (): void => {
    if (sending || mine !== session) return;
    clearTimeout(armTimer);
    armed(false);
    armTimer = window.setTimeout(() => { if (!sending && mine === session) armed(true); }, ARM_MS);
  };
  // The host says the write runs. Both buttons disabled, the confirm button reads Saving… (Deleting…); the host closes the dialog when its call answers.
  const busy = (): void => {
    if (mine !== session) return;
    sending = true;
    clearTimeout(armTimer);
    for (const b of [cancel, confirm]) { b.classList.add('dis'); b.setAttribute('aria-disabled', 'true'); }
    cancel.style.removeProperty('outline');
    cancel.style.removeProperty('outline-offset');
    confirm.removeAttribute('data-armed');
    confirm.setAttribute('aria-busy', 'true');
    text(confirm, w.texts.busy);
  };
  const answer = (decision: 'allow' | 'deny', e: Event): void => {
    if (sending || mine !== session) return;
    sending = true;
    clearTimeout(armTimer);
    for (const b of [cancel, confirm]) { b.classList.add('dis'); b.setAttribute('aria-disabled', 'true'); }
    // `trusted`: a press of the user (a script's synthetic click is not one); the host counts the confirm press only with it, after its own ARM_MS and window focus rule
    void call('prompt.answer', { id: v.id, decision, trusted: e.isTrusted }).then(() => { if (decision === 'allow') busy(); }).catch(() => {
      // Not counted (too early for the host, the window not focused, a synthetic event) or the call failed: the dialog stays, disarmed again, Cancel focused
      if (mine !== session) return;
      sending = false;
      cancel.classList.remove('dis');
      cancel.removeAttribute('aria-disabled');
      arm();
      disarm();
      cancel.focus({ preventScroll: true });
    });
  };
  press(cancel, e => answer('deny', e));
  press(confirm, e => answer('allow', e));
  // A press on the disarmed confirm button does not count, and the dimmed button takes no pointer (`.btn.dis`): the press lands on the footer
  // and would take the keyboard focus to the page body. Inside the button's box the press keeps the focus on Cancel instead.
  dlg.addEventListener('mousedown', e => {
    if (sending || !confirm.classList.contains('dis')) return;
    const r = confirm.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) return;
    e.preventDefault();
    cancel.focus({ preventScroll: true });
  });
  // Escape listens on the document while this dialog is on screen: a focus that left the dialog (the page body after a press beside a button, the title
  // bar) still has Cancel. The dialog's teardown (offResize, which every close, every next dialog and every redraw of it calls) removes the listener. A key whose
  // target is inside another host dialog's scrim is that dialog's; a popup of the layer stack takes Escape before it reaches the document (layer.ts).
  const onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.repeat || !e.isTrusted || hostDragging() || mine !== session) return;
    const t = e.target;
    if (t instanceof Element && !scrim.contains(t) && t.closest('.scrim') !== null) return;
    e.preventDefault();
    if (!sending) answer('deny', e); // Saving, or an answer on its way: nothing
  };
  document.addEventListener('keydown', onEscape);
  // Sized as the board: 680 px wide and its height (save, replace, delete); a fit whose list does not fit takes the room the window has, up to the compact
  // dialog's 548 px, and only the list scrolls. Never larger than the window.
  const fitHeight = (): void => {
    const room = scrim.clientHeight - 32;
    dlg.style.height = `${Math.max(120, Math.min(ESIW_HEIGHT[w.action], room))}px`;
    if (inner.offsetHeight > list.clientHeight) dlg.style.height = `${Math.max(120, Math.min(548, room))}px`;
  };
  dlg.style.width = `${ESIW_WIDTH}px`;
  sizeTo(scrim, dlg);
  scrim.append(dlg);
  fitHeight();
  placeTag(scrim);
  // The list scrolls as the prompt's list does (`.in` moves, the thumb drags); nothing waits on reading it to the end
  new Gate(list, inner, [], null, null);
  list.tabIndex = 0;
  list.setAttribute('aria-label', 'Every line of the fitting');
  trap(dlg);
  disarm();
  rearm = disarm;
  esiBusy = busy;
  cancel.focus({ preventScroll: true }); // the default focus is Cancel
  if (w.busy === true) busy(); // drawn again (a reload, the main window) while the write runs
  // A resized window draws the dialog again for its size (disarmed again, Cancel focused), unless the answer is on its way or the write runs
  let timer: number | undefined;
  const drawnAt = { w: window.innerWidth, h: window.innerHeight };
  const onResize = (): void => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (mine !== session || (window.innerWidth === drawnAt.w && window.innerHeight === drawnAt.h)) return;
      if (sending) { fitHeight(); return; }
      showEsiWrite(scrim, latest?.id === v.id && latest.kind === 'esiWrite' ? latest : v, mine);
    }, 150);
  };
  window.addEventListener('resize', onResize);
  offResize = () => { window.removeEventListener('resize', onResize); document.removeEventListener('keydown', onEscape); clearTimeout(timer); clearTimeout(armTimer); document.body.dataset.promptResize = String(--resizeListeners); offResize = undefined; };
  document.body.dataset.promptResize = String(++resizeListeners);
}

const initials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
};

/** The dialog never wider than its window; the compact dialog never taller. */
function sizeTo(scrim: HTMLElement, dlg: HTMLElement): void {
  const w = Math.max(280, scrim.clientWidth - 24);
  if (dlg.style.width) dlg.style.width = `${Math.min(parseInt(dlg.style.width, 10) || 680, w)}px`;
  // The compact dialog takes the room the window has, floor 120 px; every window that draws it is at least 480x400, so the floor is a guard only.
  if (dlg.classList.contains('cmp')) {
    const h = Math.max(120, Math.min(548, scrim.clientHeight - 32));
    dlg.style.height = `${h}px`;
  }
}

/** The plain dialog fits when its bottom edge is inside the window. */
function fits(scrim: HTMLElement, dlg: HTMLElement): boolean {
  return bottomOf(dlg) <= scrim.getBoundingClientRect().bottom - 8;
}

/** The bottom edge of the dialog in window coordinates, measured on the untransformed box: `mo-rise` and `mo-drop` move the dialog 8 px in the first frame, which would fit it 8 px short. */
function bottomOf(dlg: HTMLElement): number {
  const u = untransformed(dlg);
  return u.top + u.height;
}

/** Tab stays inside the dialog (the live view is hidden, so nothing else should take the keyboard). */
export function trap(dlg: HTMLElement): void {
  dlg.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const items = [...dlg.querySelectorAll<HTMLElement>('[tabindex="0"]')];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at + 1) % items.length;
    e.preventDefault();
    items[next].focus();
  });
}

/**
 * The review gate: the compact dialog clips its list (`.dlg-l`), so the list is scrolled by moving `.in` (inline `top`), with the board's
 * `.end` state at the bottom. While it overflows, the allow buttons are disabled ("Review all to allow") until the end was reached.
 */
class Gate {
  private off = 0;
  private max = 0;
  private reached = false;
  constructor(private readonly list: HTMLElement, private readonly inner: HTMLElement, private readonly allow: HTMLElement[], private readonly main: HTMLElement | null, private readonly allowLabel: (() => string) | null, private readonly onReach?: () => void) {
    // The focused list draws the board's 2 px inset ring (`outline-offset: -2px`); start the rows right of it so it does not cut the row icons (inline glue, the stylesheet stays the design's).
    // Set before the list is measured (a row that is 4 px narrower may wrap), cleared when the list fits (it is not focusable then, no ring).
    inner.style.left = '4px';
    this.max = Math.max(0, inner.offsetHeight - list.clientHeight);
    if (this.max <= END_SLACK) { inner.style.left = ''; list.classList.add('end'); setMore(list, false); this.top(true); return; } // it fits: nothing to read through
    list.tabIndex = 0;
    // A compact dialog in a short window moves the plugin's box, the title, the lead and the trust rows into the list: they stay under the header, not 4 px right of it
    for (const el of inner.querySelectorAll<HTMLElement>(':scope > .pbox, :scope > h2, :scope > .lead, :scope > .sum')) el.style.marginLeft = '-4px';
    list.setAttribute('role', 'region');
    list.setAttribute('aria-label', 'Permissions');
    for (const b of allow) setDisabled(b, true);
    if (main && allowLabel) setLabel(main, 'Review all to allow');
    list.addEventListener('wheel', e => { e.preventDefault(); this.to(this.off + e.deltaY); }, { passive: false });
    // A switch the keyboard focuses inside the clipped list moves the list to it (the browser would scroll the clipped box itself, which `.in` does not follow).
    list.addEventListener('focusin', e => { const t = e.target; if (t instanceof HTMLElement && t !== list) this.reveal(t); });
    list.addEventListener('keydown', e => {
      if (e.target !== list || e.defaultPrevented) return; // a key meant for a switch inside the list (Space) is the switch's, not a page
      const page = Math.max(40, list.clientHeight - 24);
      const step = e.key === 'End' ? this.max : e.key === 'Home' ? 0 : e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey) ? this.off + page
        : e.key === 'PageUp' || (e.key === ' ' && e.shiftKey) ? this.off - page : e.key === 'ArrowDown' ? this.off + 40 : e.key === 'ArrowUp' ? this.off - 40 : null;
      if (step === null) return;
      e.preventDefault();
      this.to(step);
    });
    // The scrollbar drags: the list is not natively scrollable (`.in` moves), so its thumb needs its own pointer drag.
    dragThumb(list, { thumb: () => list.querySelector<HTMLElement>('.thumb'), max: () => this.max, off: () => this.off, to: v => this.to(v) });
    this.to(0);
  }

  firstFocus(): HTMLElement | null { return this.list.tabIndex === 0 ? this.list : null; }

  /** Gated and not yet read to the end. */
  locked(): boolean { return this.list.tabIndex === 0 && !this.reached; }

  /** The allow buttons are disabled again while the list is not read to the end (a refused answer had enabled every button). */
  relock(): void { for (const b of this.allow) setDisabled(b, true); }

  /** The list changed height (the reset row came or went): measure again; a list that now fits is read. */
  relayout(): void {
    if (this.list.tabIndex !== 0) return;
    this.max = Math.max(0, this.inner.offsetHeight - this.list.clientHeight);
    this.to(this.off);
  }

  /** The list's box or rows changed size (the footer fitted again): measure again; a list read to its end stays at its end. */
  resized(): void {
    if (this.list.tabIndex !== 0) return;
    const end = this.list.classList.contains('end');
    this.max = Math.max(0, this.inner.offsetHeight - this.list.clientHeight);
    this.to(end ? this.max : this.off);
  }

  /** Scrolls the list so that the row of `el` (a switch that took the focus) is inside it: the whole row when it fits, else its top (the switch sits there). */
  private reveal(el: HTMLElement): void {
    // The browser scrolled the clipped boxes (the list, and the dialog body above it) to show the focused switch; the list moves by `.in`, so put them back.
    for (let p: HTMLElement | null = this.list; p !== null; p = p.parentElement) { p.scrollTop = 0; p.scrollLeft = 0; }
    pinnedEnd(this.list);
    const row = el.closest<HTMLElement>('.req, .pa-row') ?? el;
    const top = row.getBoundingClientRect().top - this.inner.getBoundingClientRect().top;
    const h = row.offsetHeight, view = this.list.clientHeight;
    if (top < this.off || h > view) this.to(top - 8);
    else if (top + h > this.off + view) this.to(top + h - view + 8);
  }

  /**
   * A list that fits starts at the top, with no thumb: the board's `.end` pins `.in` to the bottom, which leaves an empty band above the rows of a list shorter than its
   * box (the reset row went), and the thumb would fill the track. Inline glue (the stylesheet is the design's, verbatim): `bottom: auto` keeps `.in` its own height, so
   * the next measure (the reset row came back) reads the rows, not the box.
   */
  private top(fits: boolean): void {
    this.inner.style.bottom = fits ? 'auto' : '';
    if (fits) this.inner.style.top = '0px';
    const thumb = this.list.querySelector<HTMLElement>('.thumb');
    if (thumb) thumb.style.display = fits ? 'none' : '';
  }

  private to(v: number): void {
    this.top(this.max <= END_SLACK);
    if (this.max <= END_SLACK) { // it fits now: read, nothing to scroll
      this.off = 0;
      this.list.classList.add('end');
      setMore(this.list, false);
      this.reach();
      return;
    }
    this.off = Math.max(0, Math.min(this.max, Math.round(v)));
    const end = this.max - this.off <= END_SLACK;
    this.list.classList.toggle('end', end);
    setMore(this.list, !end);
    if (end) this.off = this.max;
    this.inner.style.top = end ? '' : `${-this.off}px`;
    const thumb = this.list.querySelector<HTMLElement>('.thumb');
    if (thumb) {
      const h = Math.max(24, Math.round((this.list.clientHeight / (this.inner.offsetHeight || 1)) * this.list.clientHeight));
      thumb.style.height = `${h}px`;
      thumb.style.top = end ? '' : `${4 + Math.round((this.off / (this.max || 1)) * (this.list.clientHeight - h - 8))}px`;
    }
    if (end) this.reach();
  }

  private reach(): void {
    if (this.reached) return;
    this.reached = true;
    for (const b of this.allow) setDisabled(b, false);
    if (this.main && this.allowLabel) {
      setLabel(this.main, this.allowLabel());
      // "Review all to allow" gave way to the allow label: the footer fits again, and the list with it
      const f = this.main.closest<HTMLElement>('.dlg-f');
      if (f) { fitFooter(f); this.resized(); }
    }
    this.onReach?.();
  }
}

// ---- the permissions window (board desktop-host-permissions-all) ---------------------------------------------
// One window for the plugins that ask at once: a row per plugin (tick, name, one summary line, Details), then Refuse all, Allow selected (N) and Allow all (N).
// The ticks, the switches, the open sections and the character picks live in `paStates` (they outlive a redraw and a batch of the same plugins); the host decides
// what an answer is worth (the rules of `prompt.answerBatch`): this page only sends what the user pressed. An unticked plugin is refused; Allow all
// never covers a plugin that is not bundled and never overrides an untick.

interface PaState { ticked: boolean; open: boolean; off: Set<string>; seen: Set<string>; choose: boolean; picks: Set<number> }
let paStates = new Map<string, PaState>();

const SVG_NS = 'http://www.w3.org/2000/svg';
const NUM_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const isBundled = (v: PromptView): boolean => v.source === 'bundled';
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

function mk(tag: string, cls = '', txt?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt !== undefined) e.textContent = txt;
  return e;
}
function svgIcon(id: string): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('class', 'i');
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVG_NS, 'use');
  u.setAttribute('href', `#${id}`);
  s.append(u);
  return s;
}

/** What the list says for one plugin: its titles on one line, never the details. An update names only what is new. */
function paSummary(v: PromptView, opts: Opts): string {
  if (isUpdate(v)) {
    const fresh = v.lines.filter(l => l.new === true && l.kind !== 'reset');
    return (fresh.length > 0 ? fresh : v.lines.filter(l => l.kind !== 'reset')).map(l => l.title).join(' · ');
  }
  return opts.summary();
}

function renderBatch(scrim: HTMLElement, batch: PromptBatch): void {
  const mine = ++session;
  if (ui) ui.id = `batch:${batch.id}`;
  watchFooter(undefined);
  rearm = undefined;
  esiBusy = undefined;
  const entries = [...batch.entries.filter(isBundled), ...batch.entries.filter(e => !isBundled(e))]; // "From EVE-Cyno" first
  const keep = new Set(entries.map(e => e.pluginId));
  for (const k of [...paStates.keys()]) if (!keep.has(k)) paStates.delete(k);
  const stOf = (v: PromptView): PaState => {
    let s = paStates.get(v.pluginId);
    if (!s) {
      // A bundled plugin starts ticked and closed; any other starts unticked and open (its list is read before it can be ticked)
      s = { ticked: isBundled(v), open: !isBundled(v), off: new Set(), seen: new Set(), choose: v.charactersAsked && v.charactersLevel === 'selected', picks: new Set() };
      paStates.set(v.pluginId, s);
    }
    return s;
  };
  const optsOf = new Map<string, Opts>();
  for (const v of entries) {
    const o = new Opts(v), st = stOf(v);
    // a switch the state has not seen takes the prompt's default; after that the state holds what the user left
    for (const k of o.off) if (!st.seen.has(k)) st.off.add(k);
    for (const k of o.keys) st.seen.add(k);
    o.off.clear();
    for (const k of st.off) if (o.keys.includes(k)) o.off.add(k);
    optsOf.set(v.id, o);
  }
  const anyOther = entries.some(v => !isBundled(v));
  const allUpdates = entries.every(isUpdate);

  let locked = true; // the first 500 ms (and the first 500 ms after the window gains the focus): the buttons are dimmed and the footer says so
  let lockTimer: number | undefined;
  let sending = false;
  let reached = false; // some draw of the list was read to its end (a plugin that is not bundled can be ticked from then on)
  let gate: Gate | undefined;
  let chars: PromptCharacters | 'loading' | 'failed' | undefined;
  const lock = (): void => {
    locked = true;
    clearTimeout(lockTimer);
    lockTimer = window.setTimeout(() => { if (mine === session) { locked = false; paint(); } }, ARM_MS + 20);
  };
  arm();
  lock();
  rearm = () => { if (mine === session) { lock(); paint(); } };
  const isRead = (): boolean => reached || !gate?.locked();

  let dlg: HTMLElement;
  let note: HTMLElement;
  let refuse: HTMLElement, selBtn: HTMLElement, allBtn: HTMLElement;
  const rows: { v: PromptView; st: PaState; opts: Opts; row: HTMLElement; chk: HTMLElement; sum: Text; stat: HTMLElement }[] = [];

  const ensureChars = (): void => {
    if (chars !== undefined) return;
    chars = 'loading';
    void call('prompt.characters', {}).then(d => { chars = d; }, () => { chars = 'failed'; }).then(() => { if (mine === session && !sending) draw(); });
  };

  const needPick = (v: PromptView, st: PaState): boolean => v.charactersAsked && st.choose && st.picks.size === 0;
  // An entry that cannot be allowed as it stands goes out as a refusal and never blocks the others: choose mode with no pick (Intel on a first run), or an optional-only entry with every switch off.
  const refusedAsIs = (v: PromptView, st: PaState, opts: Opts): boolean => needPick(v, st) || opts.nothing();
  const coveredBy = (mode: 'all' | 'selected', v: PromptView, st: PaState): boolean => st.ticked && (mode === 'selected' || isBundled(v));

  const paint = (): void => {
    for (const r of rows) {
      const { v, st, opts } = r;
      r.row.classList.toggle('off', !st.ticked);
      r.chk.classList.toggle('on', st.ticked);
      r.chk.setAttribute('aria-checked', String(st.ticked));
      r.chk.replaceChildren(...(st.ticked ? [svgIcon('i-check')] : []));
      r.stat.hidden = !(isBundled(v) && !st.ticked);
      r.sum.data = paSummary(v, opts);
      for (const t of r.row.querySelectorAll<HTMLElement>('.tog[data-key]')) {
        const on = opts.isOn(t.dataset.key ?? '');
        t.classList.toggle('on', on);
        t.setAttribute('aria-checked', String(on));
        t.closest<HTMLElement>('.req')?.querySelector<HTMLElement>('svg')?.style.setProperty('color', on ? '' : 'var(--c-fg-dim)');
      }
    }
    const ticked = rows.filter(r => r.st.ticked);
    const bundledTicked = ticked.filter(r => isBundled(r.v));
    const offCount = rows.reduce((n, r) => n + (r.st.ticked && r.opts.shown ? r.st.off.size : 0), 0);
    const customised = rows.some(r => r.st.ticked !== isBundled(r.v) || r.opts.changed());
    const asIsAll = bundledTicked.filter(r => !refusedAsIs(r.v, r.st, r.opts));
    const asIsSel = ticked.filter(r => !refusedAsIs(r.v, r.st, r.opts));
    const dropped = ticked.find(r => needPick(r.v, r.st)); // ticked, but no characters chosen: sent as a refusal
    const unread = !isRead() ? rows.find(r => !isBundled(r.v) && !r.st.ticked) : undefined;
    const refused = rows.length - ticked.length;
    setLabel(refuse, allUpdates ? 'Don’t allow' : 'Refuse all');
    setLabel(selBtn, `Allow selected (${asIsSel.length})`);
    setLabel(allBtn, allUpdates ? `Allow all updates (${asIsAll.length})` : anyOther ? `Allow all from EVE-Cyno (${asIsAll.length})` : `Allow all (${asIsAll.length})`);
    const showSel = customised && ticked.length > 0, showAll = bundledTicked.length > 0;
    selBtn.hidden = !showSel; // not style.display: fitFooter clears the buttons' inline display before each fit, which showed a hidden button again
    allBtn.hidden = !showAll;
    setDisabled(refuse, locked || sending);
    setDisabled(selBtn, !showSel || locked || sending || asIsSel.length === 0);
    setDisabled(allBtn, !showAll || locked || sending || asIsAll.length === 0);
    const words = locked ? 'Allow unlocks in a moment.'
      : unread ? `${unread.v.name}: read the whole list to tick it.`
      : dropped ? `${dropped.v.name}: no characters chosen, it will be refused.`
      : refused > 0 ? (allUpdates ? `${refused} ${plural(refused, 'plugin', 'plugins')} will not be allowed.` : `${refused} ${plural(refused, 'plugin', 'plugins')} will be refused. Home shows “Needs permission.” on ${plural(refused, 'it', 'them')}.`)
      : offCount > 0 ? `${offCount} optional ${plural(offCount, 'item is', 'items are')} off.`
      : '';
    text(note, words);
    note.hidden = words === '';
    fitFooter($(dlg, '.dlg-f'));
    gate?.resized();
  };

  const send = (mode: 'refuse' | 'all' | 'selected'): void => {
    if (sending) return;
    const answers: BatchEntryAnswer[] = entries.map(v => {
      const st = stOf(v), opts = optsOf.get(v.id)!;
      if (mode === 'refuse' || !coveredBy(mode, v, st) || refusedAsIs(v, st, opts)) return { id: v.id, decision: 'deny' }; // an unticked plugin is refused
      const a: BatchEntryAnswer = { id: v.id, decision: 'allow' };
      if (!isBundled(v)) a.ticked = true; // the host asks for it on a plugin that is not bundled (the tick was made after the list was read)
      if (v.charactersAsked && st.choose && st.picks.size > 0) a.selected = [...st.picks];
      const declined = opts.shown ? opts.keys.filter(k => st.off.has(k)) : [];
      if (declined.length > 0) a.declined = declined;
      const turnedOn = opts.turnedOn();
      if (turnedOn.length > 0) a.turnedOn = turnedOn;
      return a;
    });
    sending = true;
    for (const o of optsOf.values()) o.freeze(true);
    paint();
    void call('prompt.answerBatch', { id: batch.id, entries: answers }).catch(() => {
      if (mine !== session) return;
      sending = false;
      for (const o of optsOf.values()) o.freeze(false);
      paint();
    });
  };

  const tick = (v: PromptView): void => {
    const st = stOf(v);
    if (sending) return;
    if (!isBundled(v) && !st.ticked && !isRead()) { paint(); return; } // the note says why (owner: the list is read to its end first)
    st.ticked = !st.ticked;
    paint();
  };

  const openSection = (v: PromptView, st: PaState, opts: Opts, proto: HTMLElement): HTMLElement => {
    const box = mk('div', 'pa-open');
    for (const r of [...trustRows(v), ...sourceRows(v)]) box.append(r);
    const upd = isUpdate(v);
    for (const l of v.lines) box.append(l.optional ? optRow(l, upd && l.new === true, opts) : reqRow(proto, l, upd && l.new === true));
    if (v.charactersAsked) {
      const choice = mk('div', 'pa-choice');
      choice.setAttribute('role', 'radiogroup');
      choice.setAttribute('aria-label', `${v.name}: characters`);
      const radio = (label: string, on: boolean, key: string, set: () => void): HTMLElement => {
        const rad = mk('span', on ? 'rad on' : 'rad');
        rad.setAttribute('aria-checked', String(on));
        rad.setAttribute('aria-label', label);
        rad.dataset.fk = `r:${v.id}:${key}`;
        press(rad, () => { if (!sending && !on) { set(); draw(`r:${v.id}:${key}`); } }, 'radio');
        const lab = mk('span', '', label);
        lab.addEventListener('click', () => rad.click());
        choice.append(rad, lab);
        return rad;
      };
      if (v.charactersLevel !== 'selected') { radio('All characters', !st.choose, 'all', () => { st.choose = false; }); choice.append(mk('span', 'sp')); }
      radio('Choose characters…', st.choose, 'ch', () => { st.choose = true; ensureChars(); });
      box.append(choice);
      if (st.choose) {
        ensureChars();
        if (chars === undefined || chars === 'loading') box.append(mk('div', 'pa-fold', 'Loading characters…'));
        else if (chars === 'failed' || chars.locked || chars.groups.every(g => g.characters.length === 0)) {
          box.append(mk('div', 'pa-fold', chars === 'failed' ? 'Your characters could not be loaded.' : chars.locked ? 'Unlock your keychain to choose characters.' : 'No characters to choose from yet. Add one on the Characters page.'));
        } else {
          for (const g of chars.groups) for (const c of g.characters) {
            const line = mk('div', 'pa-choice');
            const c2 = mk('span', st.picks.has(c.id) ? 'pa-chk on' : 'pa-chk');
            if (st.picks.has(c.id)) c2.append(svgIcon('i-check'));
            c2.setAttribute('aria-checked', String(st.picks.has(c.id)));
            c2.setAttribute('aria-label', c.name);
            c2.dataset.fk = `c:${v.id}:${c.id}`;
            const flip = (): void => {
              if (sending) return;
              if (st.picks.has(c.id)) st.picks.delete(c.id); else if (st.picks.size < PICKS_MAX) st.picks.add(c.id);
              c2.classList.toggle('on', st.picks.has(c.id));
              c2.setAttribute('aria-checked', String(st.picks.has(c.id)));
              c2.replaceChildren(...(st.picks.has(c.id) ? [svgIcon('i-check')] : []));
              paint();
            };
            press(c2, flip, 'checkbox');
            const nm = mk('span', '', c.name);
            nm.addEventListener('click', flip);
            line.append(c2, nm);
            box.append(line);
          }
        }
      }
    }
    if (upd) {
      const n = v.unchanged.length;
      if (n > 0) box.append(mk('div', 'pa-fold', `${n} unchanged ${plural(n, 'line', 'lines')} hidden`));
    }
    return box;
  };

  const drawn = { w: 0, h: 0 };
  const draw = (focusKey?: string): void => {
    const fk = focusKey ?? (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.fk : undefined);
    drawn.w = window.innerWidth;
    drawn.h = window.innerHeight;
    scrim.replaceChildren();
    dlg = $(tpl('prompt-narrow'), '.dlg');
    sizeTo(scrim, dlg);
    headerText(dlg, allUpdates ? 'Permission update' : 'Permission request');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-label', `Permissions: ${entries.length} ${plural(entries.length, 'plugin', 'plugins')}`);
    dlg.querySelector(':scope .dlg-b > .pbox')?.remove();
    dlg.querySelector(':scope .dlg-b > .sum')?.remove();
    text($(dlg, 'h2'), 'Permissions');
    const n = entries.length, many = NUM_WORDS[n] ?? String(n);
    text($(dlg, '.lead'), allUpdates ? `${many} ${plural(n, 'plugin asks', 'plugins ask')} for more access. Nothing new is allowed until you answer.`
      : anyOther ? `${many} ${plural(n, 'plugin asks', 'plugins ask')} for access. Nothing is allowed until you answer.`
      : `${many} ${plural(n, 'plugin that ships', 'plugins that ship')} with EVE-Cyno ask for access. Nothing is allowed until you answer.`);
    const list = $(dlg, '.dlg-l');
    const inner = $(list, '.in');
    inner.replaceChildren();
    inner.classList.add('pa-list');
    rows.length = 0;
    const proto = $(tpl('prompt'), '.req:not(.new)');
    let group = '';
    for (const v of entries) {
      const st = stOf(v), opts = optsOf.get(v.id)!;
      opts.bind(() => { st.off = new Set(opts.off); paint(); gate?.relayout(); });
      if (anyOther) {
        const g = isBundled(v) ? 'From EVE-Cyno' : 'From other authors · read each list before you tick';
        if (g !== group) { group = g; inner.append(mk('div', isBundled(v) ? 'pa-grp' : 'pa-grp o', g)); }
      }
      const row = mk('div', 'pa-row');
      setColor(row, v.colorClass);
      const chk = mk('span', 'pa-chk');
      chk.setAttribute('aria-label', v.name);
      chk.dataset.fk = `t:${v.id}`;
      press(chk, () => tick(v), 'checkbox');
      const m = mk('div', 'pa-m');
      const nm = mk('div', 'nm');
      const stat = mk('span', 'pa-st', 'Will be refused');
      nm.append(mk('span', 'pd'), mk('b', '', v.name), isBundled(v) ? mk('span', 'tag', 'Built in') : mk('span', 'tag warn', `By ${v.author ?? 'unknown author'}`), stat);
      const sumEl = mk('div', 's');
      if (isUpdate(v)) sumEl.append(mk('span', 'tag warn', 'New'), document.createTextNode(' '));
      const sum = document.createTextNode('');
      sumEl.append(sum);
      m.append(nm, sumEl);
      const det = mk('span', st.open || !isBundled(v) ? 'pa-det open' : 'pa-det', 'Details');
      det.append(svgIcon('i-chd'));
      if (isBundled(v)) {
        det.dataset.fk = `d:${v.id}`;
        det.setAttribute('aria-label', `${v.name}: details`);
        det.setAttribute('aria-expanded', String(st.open));
        press(det, () => { if (sending) return; st.open = !st.open; draw(`d:${v.id}`); });
      } else det.setAttribute('aria-hidden', 'true'); // a plugin that is not bundled keeps its list open: collapsing it would hide what the tick is about
      row.append(chk, m, det);
      if (st.open || !isBundled(v)) row.append(openSection(v, st, opts, proto));
      inner.append(row);
      rows.push({ v, st, opts, row, chk, sum, stat });
    }
    // Footer: Refuse all, the note, the spacer, Allow selected, Allow all (the board's pa-1 and pa-10)
    const f = $(dlg, '.dlg-f');
    const protoN = $(f, '.btn.lg.n').cloneNode(true) as HTMLElement;
    const protoG = $(f, '.btn.lg.g').cloneNode(true) as HTMLElement;
    const sp = $(f, '.sp').cloneNode(true) as HTMLElement;
    f.replaceChildren();
    refuse = protoN;
    selBtn = protoG.cloneNode(true) as HTMLElement;
    selBtn.className = 'btn lg g';
    allBtn = protoG.cloneNode(true) as HTMLElement;
    allBtn.className = 'btn lg p';
    note = mk('span', 'pa-note');
    note.setAttribute('role', 'status');
    press(refuse, () => send('refuse'));
    press(selBtn, () => send('selected'));
    press(allBtn, () => send('all'));
    f.append(refuse, note, sp, selBtn, allBtn);
    scrim.append(dlg);
    placeBatchTag();
    paint();
    fitNew(dlg);
    gate = new Gate(list, inner, [], null, null, () => { reached = true; paint(); });
    if (!gate.locked()) reached = true; // the list fits: it is read
    paint();
    trap(dlg);
    const back = fk ? [...dlg.querySelectorAll<HTMLElement>('[data-fk]')].find(e => e.dataset.fk === fk) : undefined;
    (back ?? gate.firstFocus() ?? rows[0]?.chk ?? refuse).focus({ preventScroll: true });
  };
  const placeBatchTag = (): void => { const r = scrim.querySelector<HTMLElement>('.dlg-h .r'); if (r) text(r, 'Drawn by EVE-Cyno'); };

  // A resized window measures again (the list may fit now or not); the ticks and the open sections stay.
  let timer: number | undefined;
  const onResize = (): void => {
    if (mine !== session) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => { if (mine === session && !sending && (window.innerWidth !== drawn.w || window.innerHeight !== drawn.h)) draw(); }, 150);
  };
  offResize?.();
  window.addEventListener('resize', onResize);
  offResize = () => { window.removeEventListener('resize', onResize); clearTimeout(lockTimer); document.body.dataset.promptResize = String(--resizeListeners); offResize = undefined; };
  document.body.dataset.promptResize = String(++resizeListeners);
  for (const v of entries) if (v.charactersAsked && stOf(v).choose && (stOf(v).open || !isBundled(v))) ensureChars();
  draw();
}
