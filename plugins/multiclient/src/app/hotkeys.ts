// Hotkeys of the main page: one `register` with the whole set, and the dispatch of a press (cycle, activate, login cycle, minimize all, hide all, focus the most urgent).
// The choices (which window is next, which chords are valid, the binding ids) are in logic/cycle.ts and logic/hotkeys.ts.
// A press earns the plugin ONE gesture credit (host rule, 1000 ms): every press makes at most one successful focus call. A `not_found` does not spend the credit, so
// the list is read again and the press is tried once more with it.
import type { HotkeyResult, HotkeysNamespace, WindowsNamespace } from '@eve-cyno/plugin-api';
import { nextInCycle, nextLogin } from '../logic/cycle.js';
import { buildBindings, parseBindingId } from '../logic/hotkeys.js';
import { LIMITS } from '../logic/limits.js';
import type { CharKey, Profile, WindowLite } from '../logic/types.js';
import { askAgain, codeOf, jitter, realSleep, type Sleep } from './retry.js';

export interface HotkeyDeps {
  profile(): Profile;
  names(): Record<CharKey, string>;
  skipped(): ReadonlySet<CharKey>;
  toggleHide(): void;
  /** The overlay key of the most urgent client (StatusEngine.urgent()), or null: nothing urgent, or no status engine (no gamelog). */
  urgentKey(): CharKey | null;
  /** The cycle keys of a linked host group (effective order, resolved against the window list of this press) from the cached host answer; [] when the group is
   *  unknown, not read yet or has no resolved member. Absent: no linked group cycles. Never a read: a press does not wait for the host. */
  linkedKeys?(host: string, windows: readonly WindowLite[]): CharKey[];
  /** The Undo hotkey: takes back the last thumbnail edit, as the Undo row does. Absent: the press does nothing. */
  undo?(): unknown;
  /** The Restore EVE window positions hotkey: makes the one `windows.setBounds` call at once, in this press. Absent: the press does nothing. */
  restorePositions?(): unknown;
  /** After a press of a linked group's hotkey (focus done or not): the host groups are read again in the background. */
  onLinkedPress?(host: string): void;
}

/** The host's gesture credit lasts 1000 ms (host/src/gesture.ts GESTURE_MS); a `rate_limited` answer is given before the credit is looked at, so it is kept and the
 *  call may be asked again inside that time. Retries stop at 900 ms after the press. */
const GESTURE_WINDOW_MS = 900;
const LIMITED_WAITS_MS = [60, 120, 240, 480];
/** A whole `register` still refused with `rate_limited` after the shared backoff (retry.ts) is made again after these waits (each with the backoff again); after
 *  the last one the failure stands until the next register (an edit, a profile switch, a reload). About 70 s in all. */
const REARM_MS = [5000, 15000, 30000];

export class Hotkeys {
  private last: HotkeyResult[] = [];
  private over: string[] = [];
  private sig: string | null = null; // the set that is registered now (null: nothing since this page started)
  private regGen = 0; // counts the registers that asked the host: a list asked before one is stale after it, even when the set is the same again (A -> failed -> A)
  private regChain: Promise<unknown> = Promise.resolve();
  private pressChain: Promise<unknown> = Promise.resolve();
  private listeners = new Set<(r: HotkeyResult[]) => void>();
  private failure: string | null = null;
  private inflight = 0;
  private busyListeners = new Set<() => void>();
  private rearmTimer: ReturnType<typeof setTimeout> | null = null;
  private rearms = 0; // re-arms used since the last register from outside

  constructor(private eve: { windows: Pick<WindowsNamespace, 'list' | 'focus' | 'minimize'>; hotkeys?: Pick<HotkeysNamespace, 'register' | 'onPressed'> & Partial<Pick<HotkeysNamespace, 'list'>> }, private deps: HotkeyDeps) {}

  /** Starts listening for presses. */
  start(): void { this.eve.hotkeys?.onPressed((e) => { void this.press(e.id); }); }

  /** The results of the last `register`, as the host answered (empty before the first one). */
  results(): HotkeyResult[] { return this.last.map((r) => ({ ...r })); }
  /** Binding ids that were valid but did not fit LIMITS.bindings (not registered). */
  overflow(): string[] { return this.over.slice(); }
  /** The host's error code when the last `register` failed as a whole (a refused chord is not a failure: it is in the results), else null. A `rate_limited`
   *  answer is a failure only once the asking again (backoff and re-arms) is over; until then the register counts as running (busy). */
  failedWith(): string | null { return this.failure; }
  /** True while a `register` call to the host is running (on the portal path that can be minutes), or one refused with `rate_limited` waits to be made again:
   *  the view shows the waiting line. */
  busy(): boolean { return this.inflight > 0 || this.rearmTimer !== null; }
  onBusy(cb: () => void): () => void { this.busyListeners.add(cb); return () => { this.busyListeners.delete(cb); }; }
  private setBusy(delta: number): void { this.inflight += delta; this.busyChanged(); }
  private busyChanged(): void { for (const l of [...this.busyListeners]) { try { l(); } catch { /* a listener must not break the hotkeys */ } } }
  onResults(cb: (r: HotkeyResult[]) => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }

  /** Registers the profile's chords. Nothing configured, nothing registered before and no failed call (the host may still hold the old set): no call at all (the first start registers nothing). The same set again: no call.
   *  Calls queue up (a portal dialog can take minutes), each one reads the profile when its turn comes. A call refused with `rate_limited` is asked again
   *  (retry.ts backoff), then made again later (REARM_MS); this call starts that count over. */
  register(): Promise<HotkeyResult[]> {
    this.rearms = 0;
    return this.queue();
  }
  /** Asks the host for the results of the last register as they are now (the portal path can differ from the one the register saw: the release switch then fires on press) and tells the listeners when they differ.
   *  Same chords only; nothing while a register runs or none was made. */
  async reread(): Promise<void> {
    const list = this.eve.hotkeys?.list;
    if (list === undefined || this.sig === null || this.busy()) return;
    const gen0 = this.regGen;
    let now: HotkeyResult[];
    try { now = await list.call(this.eve.hotkeys); } catch { return; }
    if (this.busy() || this.regGen !== gen0 || now.length !== this.last.length || now.some((r, i) => r.id !== this.last[i].id) || JSON.stringify(now) === JSON.stringify(this.last)) return;
    this.last = now.map((r) => ({ ...r }));
    for (const l of [...this.listeners]) { try { l(this.results()); } catch { /* a listener must not break the hotkeys */ } }
  }
  private queue(): Promise<HotkeyResult[]> {
    const r = this.regChain.then(() => this.doRegister());
    this.regChain = r.catch(() => undefined);
    return r;
  }
  private sleep: Sleep = (ms) => realSleep(ms * this.pauseScale);
  private rearm(): void {
    if (this.rearmTimer !== null) return; // one is waiting already: it reads the profile when it runs
    const wait = jitter(REARM_MS[this.rearms++]) * this.pauseScale;
    this.rearmTimer = setTimeout(() => { this.rearmTimer = null; this.busyChanged(); void this.queue(); }, wait);
  }
  /** A call that ended otherwise (it worked, or failed for another reason) ends the waiting one (setBusy(-1) right after tells the view). */
  private unarm(): void { if (this.rearmTimer !== null) { clearTimeout(this.rearmTimer); this.rearmTimer = null; } }

  private async doRegister(): Promise<HotkeyResult[]> {
    if (this.eve.hotkeys === undefined) return [];
    const hk = this.eve.hotkeys;
    const profile = this.deps.profile();
    const built = buildBindings(profile, this.deps.names());
    const overflow = built.overflow;
    // Row 73: with the setting on every binding asks for the release; off sends today's set unchanged (no `trigger` key). The host's per-chord answer is in results().
    const bindings = profile.hotkeyTrigger === 'release' ? built.bindings.map((b) => ({ ...b, trigger: 'release' as const })) : built.bindings;
    const sig = JSON.stringify(bindings);
    if (sig === this.sig || (bindings.length === 0 && this.sig === null && this.failure === null)) { this.over = overflow; return this.results(); }
    this.regGen++;
    this.setBusy(1);
    try {
      this.last = await askAgain(() => hk.register({ bindings }), { sleep: this.sleep });
      this.sig = sig;
      this.failure = null;
      this.rearms = 0;
      this.unarm();
    } catch (e) {
      const code = codeOf(e);
      this.last = [];
      // The host's cap of 100 calls a second (ten overlay pages booting can use it up): not a refusal of the chords. Made again later while the re-arms last.
      if (code === 'rate_limited' && this.rearms < REARM_MS.length) { this.failure = null; this.rearm(); }
      else { this.failure = code; this.sig = null; this.unarm(); } // sig = null: the host's state is unknown now, so the next register() always asks it (reverting to the last good set must not short-circuit)
    } finally { this.setBusy(-1); }
    this.over = overflow;
    for (const l of [...this.listeners]) { try { l(this.results()); } catch { /* a listener must not break the hotkeys */ } }
    return this.results();
  }

  /** Handles one press. Presses queue up and run one after the other; the returned promise settles when this press is done. */
  press(id: string): Promise<void> {
    const at = this.now(); // the host's credit starts when the press arrives, not when its turn comes
    // Restore runs here, at arrival, outside the chain: behind a focus press that retries for up to 900 ms the host's 1 s credit would be gone.
    if (parseBindingId(id)?.kind === 'restore') { try { this.deps.restorePositions?.(); } catch { /* a read must not break the press */ } return Promise.resolve(); }
    const r = this.pressChain.then(() => this.dispatch(id, at)).catch(() => undefined);
    this.pressChain = r;
    return r;
  }

  private pauseScale = 1; // test seam: scales the waits of `limited` and of a register's backoff and re-arms
  /** `op` again while the host answers `rate_limited` (a few tries, 60 .. 480 ms, up to 50 % longer at random), but never later than 900 ms after the press began:
   *  after that the press's credit is gone and a late focus would be refused (or taken for another press). Other errors go to the caller at once. */
  private async limited<T>(op: () => Promise<T>): Promise<T> {
    const began = this.began;
    for (let n = 0; ; n++) {
      try { return await op(); } catch (e) {
        const wait = Math.round(LIMITED_WAITS_MS[n] * (1 + Math.random() / 2) * this.pauseScale);
        if (codeOf(e) !== 'rate_limited' || n >= LIMITED_WAITS_MS.length || this.now() + wait - began > GESTURE_WINDOW_MS) throw e;
        await new Promise<void>((r) => setTimeout(r, wait));
      }
    }
  }
  private began = 0;
  private now: () => number = Date.now; // test seam
  private async list(): Promise<WindowLite[]> { return (await this.limited(() => this.eve.windows.list())) as unknown as WindowLite[]; }

  private async dispatch(id: string, at: number): Promise<void> {
    const act = parseBindingId(id);
    if (act === null) return;
    this.began = at;
    const p = this.deps.profile();
    switch (act.kind) {
      case 'toggleHide': this.deps.toggleHide(); return;
      case 'urgent': {
        const key = this.deps.urgentKey();
        if (key === null) return; // nothing urgent: nothing is focused, no fallback
        await this.focusWith((l) => l.filter((w) => w.kind === 'client' && w.key === key).sort((a, b) => a.id - b.id)[0]?.id ?? null);
        return;
      }
      case 'minimizeAll': await this.minimizeAll(); return;
      case 'undo': this.deps.undo?.(); return;
      case 'restore': return; // handled in press(), at arrival
      case 'login': await this.focusWith((l) => nextLogin(l, activeOf(l), 1)); return;
      case 'activate': await this.focusWith((l) => l.filter((w) => w.kind === 'client' && w.key === act.key).sort((a, b) => a.id - b.id)[0]?.id ?? null); return;
      case 'linked':
        // Guard: no resolved key focuses nothing. `members: []` would mean "every client" (logic/cycle.ts), which is for own groups only.
        await this.focusWith((l) => {
          const members = this.deps.linkedKeys?.(act.host, l) ?? [];
          return members.length === 0 ? null : nextInCycle({ members, windows: l, activeWindowId: activeOf(l), skipped: this.deps.skipped(), dir: act.dir });
        });
        try { this.deps.onLinkedPress?.(act.host); } catch { /* a read must not break the press */ }
        return;
      case 'cycle': {
        const g = p.groups[act.group];
        if (g === undefined) return;
        await this.focusWith((l) => nextInCycle({ members: g.members, windows: l, activeWindowId: activeOf(l), skipped: this.deps.skipped(), dir: act.dir }));
        return;
      }
    }
  }

  /** One focus for this press: the target is chosen from a fresh list; `not_found` reads the list again and tries once more. */
  private async focusWith(target: (list: WindowLite[]) => number | null): Promise<void> {
    let list = await this.list();
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = target(list);
      if (id === null) return;
      try { await this.limited(() => this.eve.windows.focus({ id })); return; }
      catch (e) {
        if (codeOf(e) !== 'not_found' || attempt === 1) return;
        list = await this.list();
      }
    }
  }

  /** Row 69: every EVE window that is not minimized; the active one last and in a call of its own (it needs the press's gesture). */
  private async minimizeAll(): Promise<void> {
    let list = await this.list();
    for (let attempt = 0; attempt < 2; attempt++) {
      const eveWindows = list.filter((w) => (w.kind === 'client' || w.kind === 'login') && !w.minimized);
      const others = eveWindows.filter((w) => !w.active).map((w) => w.id);
      const act = eveWindows.find((w) => w.active);
      try {
        for (let i = 0; i < others.length; i += LIMITS.batch) { const ids = others.slice(i, i + LIMITS.batch); await this.limited(() => this.eve.windows.minimize({ ids })); }
        if (act !== undefined) await this.limited(() => this.eve.windows.minimize({ ids: [act.id] }));
        return;
      } catch (e) {
        if (codeOf(e) !== 'not_found' || attempt === 1) return;
        list = await this.list();
      }
    }
  }
}

const activeOf = (l: readonly WindowLite[]): number | null => l.find((w) => w.active)?.id ?? null;
