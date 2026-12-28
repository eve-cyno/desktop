// Plugin hotkeys. One path per chord: Linux grabs every chord with an X11 key grab and uses the
// GlobalShortcuts portal (through cynod) only for a chord whose grab failed (setting `auto`) or when the setting says `portal`, and ends
// the sidecar's portal session once no portal chord is left (the desktop would otherwise keep taking those keys until a restart).
// The X11 grab is Electron's globalShortcut, except for keypad chords (Num0-Num9): Electron grabs a keycode in every lock state, so with
// NumLock off the keypad key would reach no window; cynod grabs those only with NumLock on (`hotkeys.keypadGrabs`),
// and with NumLock off the key goes to the focused window, EVE included, as on Windows. Their path is `x11` all the same.
// Windows uses RegisterHotKey with MOD_NOREPEAT. A held key is one press: the X11 and portal paths go through a repeat gate, and a
// 250 ms cross-path dedupe is the safety net. Each delivered press earns the plugin one gesture credit, then reaches its page.
// API 1.29.0: a binding with `trigger: 'release'` fires once, when its key goes up (releasegate.ts): the X11 grab and cynod's keypad grab
// read `keys.down`, Windows reads GetAsyncKeyState after WM_HOTKEY. The portal path fires such a binding on press in v1, and its result
// says `trigger: 'press'` (never silently). The default (`press`) path is unchanged.
// The host only reads key state (`keys.down`, GetAsyncKeyState); it installs no keyboard hook and sends no input. No log line carries a name or a title.
import type { HotkeyBinding, HotkeyResult } from '@eve-cyno/plugin-api';
import { TEST_BUILD } from './buildinfo';
import { accelerator, canonical, isNumpadKey, keysym, parseChord, portalTrigger, vk, win32Mods } from './chords';
import type { Chord } from './chords';
import { coded } from './errors';
import { DedupeRouter, choosePath } from './hotkeyrouter';
import type { HotkeyPath } from './hotkeyrouter';
import { createReleaseWatch } from './releasegate';
import type { ReleaseWatch } from './releasegate';
import { createRepeatGate } from './repeatgate';
import type { Gate } from './repeatgate';
import type { GestureCredits } from './gesture';
import type { OsSettingsData } from './ossettings';
import type { Cynod } from './cynod';
import type { HotkeyRow, HotkeyState, HotkeysView } from '../shared/hostui';

type Emit = (event: string, data: unknown) => void;

/** One registered chord as the host sees it: the plugin's result plus what Settings needs. */
export type HotkeyInfo = HotkeyResult & { pluginId: string; label: string; why?: HotkeyState; takenById?: string; missingKey?: string };

export const MAX_BINDINGS = 64;
const ID_PATTERN = /^[a-z][A-Za-z0-9.-]{0,63}$/;
export const MAX_PORTAL = 32; // cynod's limit for one portalBind
const MAX_LABEL = 40;
const WIN32_HOTKEY_TAKEN = 1409; // ERROR_HOTKEY_ALREADY_REGISTERED
const REBIND_MS = 500;
const MAX_WIN_ID = 0xbfff;

/** One keypad chord for cynod's grab: the host's id, the keypad digit's keysym (KP_0-KP_9) and the chord's modifiers. */
export type KeypadGrab = { id: string; keysym: number; ctrl: boolean; alt: boolean; shift: boolean };

/** What the service needs from the system. `electronBackend` is the real one; the self-test brings a fake. */
export interface HotkeyBackend {
  /** Electron's `globalShortcut.register`. True also for a key that is not on the keyboard (see `keyDown`). */
  x11Register(accel: string, cb: () => void): boolean;
  x11Unregister(accel: string): void;
  /** Whether the key is down now. Rejects with `bad_params` when the keysym is not on this keyboard. */
  keyDown(keysym: number): Promise<boolean>;
  portalBind(l: { id: string; description: string; trigger: string }[]): Promise<{ id: string; trigger: string }[]>;
  /** Ends the sidecar's portal session (cynod `hotkeys.portalUnbind`), so the desktop no longer takes its keys; a no-op without one. */
  portalUnbind(): Promise<void>;
  /**
   * Linux: the whole set of keypad chords cynod grabs on X11 (`hotkeys.keypadGrabs`), each grabbed only with NumLock on, so with NumLock off
   * the key goes to the focused window. One result per item: ok, or a code (`taken`: another X client holds it).
   */
  keypadGrabs(l: KeypadGrab[]): Promise<{ id: string; ok: boolean; code?: string }[]>;
  /** A press of a keypad grab (cynod's `hotkey.keypad`), auto-repeats included. */
  onKeypad(f: (id: string) => void): void;
  onPortal(f: (id: string, phase: 'down' | 'up') => void): void;
  /** The sidecar (and with it the portal session) started again: the portal set has to be bound again. */
  onSidecarStarted(f: () => void): void;
  win32Register(id: number, mods: number, vk: number): { ok: boolean; error?: number };
  win32Unregister(id: number): void;
  onWin32(f: (id: number) => void): void;
  /**
   * Windows, the release mode (API 1.29.0): whether the virtual key is down now (GetAsyncKeyState). Absent, or a throw: the key state is
   * unreadable, and a release binding fires on press.
   */
  keyDownWin32?(vk: number): boolean;
}

type Entry = {
  pluginId: string; id: string; chord: string; accel: string; keysym: number; c?: Chord;
  /** What Settings shows for the binding (never given back to the plugin). */
  label?: string;
  /** Why the chord is not working, for Settings only; the plugin API sees `reason`. `takenById`: the plugin that holds the chord; `missingKey`: the key this keyboard lacks. */
  why?: HotkeyState; takenById?: string; missingKey?: string;
  path?: HotkeyPath; portalId?: string; winId?: number;
  /** Linux keypad chords: the id of cynod's grab (`kp<n>`), while the entry is on it. */
  kpId?: string;
  live: boolean;               // registered with the backend (or in the portal set): it holds the chord
  ok: boolean; reason?: HotkeyResult['reason']; assigned?: boolean;
  held: boolean;               // portal: between Activated and Deactivated
  gates: Partial<Record<HotkeyPath, Gate>>;
  /** API 1.29.0: the binding's `trigger` as the plugin sent it (absent: press, and the result carries none). */
  trigger?: 'press' | 'release';
  /** Release mode: the watch of the chord's key, per path (the portal fires on press). */
  watches: Partial<Record<'x11' | 'win32', ReleaseWatch>>;
};
type State = { emit: Emit; entries: Entry[] };
type Fired = { fired: boolean; settled: Promise<void> };

const codeOf = (e: unknown): string | undefined => (e as { code?: unknown } | null)?.code as string | undefined;
const bad = (m: string) => coded('bad_params', m);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class HotkeyService {
  private states = new Map<string, State>();
  private owners = new Map<string, Entry>();          // canonical chord -> the entry that holds it
  private lastSetting: OsSettingsData['hotkeyPath'];
  private byPortal = new Map<string, Entry>();
  private byWin = new Map<number, Entry>();
  private chains = new Map<string, Promise<unknown>>();
  private router: DedupeRouter;
  private now: () => number;
  private wait: (ms: number) => Promise<void>;
  private nextWin = 1;
  private delivered = 0;
  private override = new Map<Entry, number>();        // test builds: the key counts as down until this time
  private portalRun?: Promise<void>;
  private portalWanted = false;
  private portalBound = false;                         // a portalBind went out since the last portalUnbind: the sidecar may hold a session
  private byKeypad = new Map<string, Entry>();          // cynod's keypad grab id -> entry
  private nextKeypad = 0;
  private keypadRun?: Promise<void>;
  private keypadWanted = false;
  private lastBind = -Infinity;
  private log: (s: string) => void;
  private listeners: (() => void)[] = [];

  constructor(private deps: {
    platform: NodeJS.Platform; backend: HotkeyBackend; settings: () => OsSettingsData; credits: GestureCredits;
    /** API 1.29.0: the credits `windows.setBounds` spends (`OsServices.moveCredits`); each delivered press grants one too, like `credits`. */
    moveCredits?: GestureCredits;
    /** `OsServices.begin`: stale() turns true when the plugin's page is gone (`resetPlugin`), so queued work for the old page aborts. */
    begin: (pluginId: string) => { stale(): boolean };
    now?: () => number; wait?: (ms: number) => Promise<void>; log?: (s: string) => void;
  }) {
    this.now = deps.now ?? Date.now;
    this.wait = deps.wait ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
    this.log = deps.log ?? (s => console.log(s));
    this.router = new DedupeRouter(this.now);
    this.lastSetting = deps.settings().hotkeyPath;
    if (deps.platform === 'linux') {
      deps.backend.onPortal((id, phase) => { this.onPortal(id, phase); });
      deps.backend.onKeypad(id => { const e = this.byKeypad.get(id); if (e) this.onX11(e); });
      deps.backend.onSidecarStarted(() => {
        // A sidecar that started again holds no portal session and no keypad grab. A loop still running may have reached the new one: it
        // keeps the flag (at worst one unbind too many).
        if (!this.portalRun) this.portalBound = false;
        if (this.portalEntries().length > 0) void this.bindPortal().catch(() => undefined);
        if (this.keypadEntries().length > 0) void this.syncKeypad().catch(() => undefined);
      });
    }
    if (deps.platform === 'win32') deps.backend.onWin32(id => { const e = this.byWin.get(id); if (e) this.onWin32(e); });
  }

  // ---- plugin calls -----------------------------------------------------------------------------------------------------

  /**
   * Replaces the plugin's whole set. `live` (from `OsServices.begin`) is checked after the awaits, before anything is installed: a page
   * that went away meanwhile gets nothing registered.
   */
  async register(pluginId: string, emit: Emit, bindings: unknown, live?: { stale(): boolean }): Promise<HotkeyResult[]> {
    const list = this.check(bindings);
    return this.serial(pluginId, () => this.apply(pluginId, emit, list, live));
  }

  list(pluginId: string): HotkeyResult[] { return (this.states.get(pluginId)?.entries ?? []).map(e => this.result(e)); }

  async clear(pluginId: string): Promise<true> {
    await this.serial(pluginId, () => this.apply(pluginId, this.states.get(pluginId)?.emit ?? (() => undefined), [], undefined));
    return true;
  }

  // ---- host calls -------------------------------------------------------------------------------------------------------

  all(): HotkeyInfo[] {
    return [...this.states.entries()].flatMap(([pluginId, s]) => s.entries.map(e => ({
      ...this.result(e), pluginId, label: e.label ?? e.id,
      ...(e.why ? { why: e.why } : {}), ...(e.takenById ? { takenById: e.takenById } : {}), ...(e.missingKey ? { missingKey: e.missingKey } : {}),
    })));
  }

  /** Settings listens: called after the set of results or their states changed (coalescing is the listener's business). */
  onChange(fn: () => void): void { this.listeners.push(fn); }
  private changed(): void { for (const f of this.listeners) { try { f(); } catch { /* a listener never blocks hotkeys */ } } }

  /** The plugin's main page is gone (reload, crash, stop): every chord is released, with no events. */
  forgetPlugin(pluginId: string): void {
    // The work queued for the departed page aborts on its own `stale()`, but it may still wait on the system (a portal dialog, a key
    // probe). The new page's register must not wait behind it: a fresh chain starts here. The old tail's cleanup is a no-op then.
    this.chains.delete(pluginId);
    const s = this.states.get(pluginId);
    if (!s) return;
    const hadPortal = s.entries.some(e => e.live && e.path === 'portal'), hadKeypad = s.entries.some(e => e.live && e.kpId !== undefined);
    for (const e of s.entries) { try { this.release(e); } catch { /* it is marked released all the same; the next one still goes */ } }
    this.states.delete(pluginId);
    this.changed();
    if (hadPortal) void this.bindPortal().catch(() => undefined); // binds what is left, or ends the session when nothing is
    if (hadKeypad) void this.syncKeypad().catch(() => undefined); // cynod releases the page's keypad grabs
  }

  /** The `hotkeyPath` setting changed: every chord is placed again under the new setting, without a new `register`. */
  settingsChanged(): void {
    const now = this.deps.settings().hotkeyPath;
    if (now === this.lastSetting) return;
    this.lastSetting = now;
    for (const pluginId of [...this.states.keys()]) {
      // The set is read when the work runs (a register queued before it may have replaced it), and a page that is gone meanwhile aborts it.
      void this.serial(pluginId, async () => {
        const s = this.states.get(pluginId);
        if (!s) return;
        await this.apply(pluginId, s.emit, s.entries.map(e => ({
          id: e.id, chord: e.chord, ...(e.label !== undefined ? { label: e.label } : {}), ...(e.trigger !== undefined ? { trigger: e.trigger } : {}),
        })), this.deps.begin(pluginId));
      }).catch(() => undefined);
    }
  }

  /** How many chords the plugin holds (a chord the system refused holds nothing). */
  count(pluginId: string): number { return (this.states.get(pluginId)?.entries ?? []).filter(e => e.live && e.ok).length; }

  // ---- registration -----------------------------------------------------------------------------------------------------

  private serial<T>(pluginId: string, f: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(pluginId) ?? Promise.resolve();
    const run = prev.then(f, f);
    const tail = run.catch(() => undefined);
    this.chains.set(pluginId, tail);
    void tail.then(() => { if (this.chains.get(pluginId) === tail) this.chains.delete(pluginId); });
    return run;
  }

  private check(bindings: unknown): HotkeyBinding[] {
    if (!Array.isArray(bindings)) throw bad('bindings must be a list');
    if (bindings.length > MAX_BINDINGS) throw coded('too_large', `at most ${MAX_BINDINGS} bindings`);
    const seen = new Set<string>(), out: HotkeyBinding[] = [];
    for (const b of bindings) {
      if (!isObj(b)) throw bad('a binding must be an object');
      if (typeof b.id !== 'string' || !ID_PATTERN.test(b.id)) throw bad('binding id must match ^[a-z][A-Za-z0-9.-]{0,63}$');
      if (typeof b.chord !== 'string') throw bad('binding chord must be a string');
      if (b.label !== undefined && (typeof b.label !== 'string' || [...b.label].length > MAX_LABEL || b.label.trim() === '' || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(b.label))) {
        throw bad(`binding label must be 1 to ${MAX_LABEL} characters, not blank, without control characters`);
      }
      if (b.trigger !== undefined && b.trigger !== 'press' && b.trigger !== 'release') throw bad("binding trigger must be 'press' or 'release'");
      if (seen.has(b.id)) throw bad('binding ids must be unique');
      seen.add(b.id);
      out.push({ id: b.id, chord: b.chord, ...(b.label !== undefined ? { label: b.label } : {}), ...(b.trigger !== undefined ? { trigger: b.trigger } : {}) }); // a fresh object: nothing else of the plugin's object is kept
    }
    return out;
  }

  private result(e: Entry): HotkeyResult {
    const r: HotkeyResult = { id: e.id, chord: e.chord, ok: e.ok };
    if (e.reason) r.reason = e.reason;
    if (e.ok && e.path) r.path = e.path;
    if (e.ok && e.path === 'portal' && e.assigned !== undefined) r.assigned = e.assigned;
    if (e.ok && e.trigger !== undefined) r.trigger = this.firesOn(e);
    return r;
  }

  /** When the entry fires on this host: a release binding on the portal fires on press in v1, and its result says so. */
  private firesOn(e: Entry): 'press' | 'release' { return e.trigger === 'release' && e.path !== 'portal' ? 'release' : 'press'; }

  private fresh(pluginId: string, b: HotkeyBinding): Entry {
    return { pluginId, id: b.id, label: b.label, chord: b.chord.slice(0, 64), accel: '', keysym: 0, live: false, ok: false, held: false, gates: {}, trigger: b.trigger, watches: {} };
  }

  private async apply(pluginId: string, emit: Emit, bindings: HotkeyBinding[], live: { stale(): boolean } | undefined): Promise<HotkeyResult[]> {
    const platform = this.deps.platform;
    const setting = this.deps.settings().hotkeyPath;
    const parsed = bindings.map(b => ({ b, c: parseChord(b.chord) }));
    // A key that is not on this keyboard cannot be grabbed, yet Electron's register says true: ask the sidecar before the grab.
    const unmapped = new Set<number>();
    if (platform === 'linux' && setting !== 'portal') {
      const syms = [...new Set(parsed.flatMap(p => p.c ? [keysym(p.c.key)] : []))];
      await Promise.all(syms.map(async ks => {
        try { await this.deps.backend.keyDown(ks); } catch (e) { if (codeOf(e) === 'bad_params') unmapped.add(ks); } // another failure does not block the grab
      }));
    }
    if (live?.stale()) throw coded('unavailable', 'page was reloaded'); // from here on everything is synchronous: nothing is installed for a dead page

    const old = this.states.get(pluginId)?.entries ?? [];
    const oldSig = this.portalSig(old), oldKeypad = this.keypadSig(old);
    const oldBy = new Map(old.filter(e => e.live && e.c).map(e => [e.chord, e]));
    const entries = parsed.map(p => this.fresh(pluginId, p.b)), wanted = new Set<string>();
    // Pass 1: which chords this call asks for and may have.
    parsed.forEach(({ c }, i) => {
      const e = entries[i];
      if (platform !== 'linux' && platform !== 'win32') { e.reason = 'unsupported'; e.why = 'invalid'; return; }
      if (!c) { e.reason = 'invalid'; e.why = 'invalid'; return; }
      e.c = c; e.chord = canonical(c); e.accel = accelerator(c); e.keysym = keysym(c.key);
      const owner = this.owners.get(e.chord);
      if (wanted.has(e.chord) || (owner !== undefined && owner.pluginId !== pluginId && owner.ok)) { e.reason = 'taken'; e.why = 'taken'; e.takenById = owner && owner.pluginId !== pluginId && owner.ok ? owner.pluginId : pluginId; return; }
      wanted.add(e.chord);
    });
    const out: Entry[] = [], attempted = new Map<HotkeyPath, Entry[]>();
    // Under `auto` a portal chord tries the grab again (x11 first); a Windows chord has one path.
    const fits = (k: Entry) => platform === 'win32' || (setting === 'auto' ? k.path !== 'portal' : k.path === setting);
    try {
      // Pass 2: release what the set no longer holds, so its chords are free again.
      for (const o of old) if (o.live && !wanted.has(o.chord)) this.release(o);
      // Pass 3: keep the chords that stay (no gap) unless the setting now wants another path, register the new ones.
      for (const e of entries) {
        if (!e.c || e.reason) { out.push(e); continue; }
        const kept = oldBy.get(e.chord);
        if (kept && fits(kept)) {
          kept.id = e.id; kept.label = e.label; kept.trigger = e.trigger; // a trigger change keeps the grab too: no gap, only the mode changes
          if (kept.portalId !== undefined) kept.portalId = this.portalIdOf(kept); // re-indexed below
          out.push(kept); continue;
        }
        if (kept) this.release(kept);
        const prev = this.owners.get(e.chord);
        if (prev && prev.pluginId !== pluginId) this.release(prev); // a chord the system refused to its old holder: not held
        try { this.install(e, setting, unmapped.has(e.keysym)); } catch { this.release(e); e.live = false; e.ok = false; e.reason = 'os_refused'; e.why = 'invalid'; }
        if (e.path && e.path !== 'portal') attempted.set(e.path, [...(attempted.get(e.path) ?? []), e]);
        if (e.live) this.owners.set(e.chord, e);
        out.push(e);
      }
    } catch (err) {
      // Whatever this set held is released (a backend that throws again does not stop that); the portal and cynod's keypad grabs follow
      // before the error reaches the plugin.
      const all = [...entries, ...out, ...old];
      const hadPortal = all.some(e => e.portalId !== undefined), hadKeypad = all.some(e => e.kpId !== undefined); // before release clears them
      for (const e of all) { try { this.release(e); } catch { /* it is marked released all the same */ } }
      this.states.delete(pluginId);
      this.changed();
      if (hadPortal) void this.bindPortal().catch(() => undefined); // Windows has neither, and asks cynod for nothing
      if (hadKeypad) void this.syncKeypad().catch(() => undefined);
      throw err;
    }
    // The plugin's portal ids are rebuilt from its live entries: a rename that swaps or reuses an id cannot leave one pointing at the wrong chord.
    for (const [id, e] of [...this.byPortal]) if (e.pluginId === pluginId) this.byPortal.delete(id);
    for (const e of out) if (e.live && e.portalId !== undefined) this.byPortal.set(e.portalId, e);
    // The cap counts the rebuilt index (every plugin's live portal chords), so a stale entry can neither hide nor fake an overflow.
    // Only entries installed by this call can be refused (a kept entry already holds its place), and the latest ones go first.
    for (let i = out.length - 1; i >= 0 && this.portalEntries().length > MAX_PORTAL; i--) {
      const e = out[i];
      if (e.live && e.path === 'portal' && !old.includes(e)) { this.release(e); e.ok = false; e.reason = 'os_refused'; e.why = 'portal_limit'; }
    }
    if (out.length === 0) this.states.delete(pluginId); else this.states.set(pluginId, { emit, entries: out });
    this.changed();

    // cynod's keypad grabs first: a refused one goes to the portal under `auto`, which the bind below then takes along. Like the portal, any
    // register that holds keypad chords sends the set (an identical one repairs grabs a restarted sidecar lost).
    if (this.keypadSig(out) !== oldKeypad || out.some(e => e.live && e.kpId !== undefined)) await this.syncKeypad().catch(() => undefined);
    // Any register that holds portal chords asks for a bind (rate limited), so an identical one can repair a session the portal closed.
    // One that leaves the portal empty (its last portal chord released, or moved to the grab under `auto`) ends the session; the
    // register does not wait for that.
    const changed = this.portalSig(out) !== oldSig || out.some(e => e.live && e.path === 'portal');
    if (changed && this.portalEntries().length > 0) await this.bindPortal().catch(() => undefined);
    else if (changed && this.portalBound) void this.bindPortal().catch(() => undefined);
    for (const [path, list] of attempted) {
      const ok = list.filter(e => e.ok && e.path === path).length; // a keypad chord the grab refused may sit on the portal now
      this.log(`HOTKEY_REGISTER ${path} ok=${ok} refused=${list.length - ok}`);
    }
    this.changed();
    return out.map(e => this.result(e));
  }

  /** Registers one chord on the path the router picks; leaves `reason: 'os_refused'` when nothing took it. */
  private install(e: Entry, setting: OsSettingsData['hotkeyPath'], unmapped: boolean): void {
    const platform = this.deps.platform, be = this.deps.backend;
    if (platform === 'linux' && setting !== 'portal' && !unmapped && isNumpadKey(e.c!.key)) {
      // A keypad chord is cynod's grab (NumLock on only), never Electron's. Held until cynod answers (syncKeypad), as a portal chord is.
      e.path = 'x11'; e.kpId = `kp${++this.nextKeypad}`; this.byKeypad.set(e.kpId, e);
      e.live = true; e.ok = true;
      return;
    }
    let x11Ok = false;
    if (platform === 'linux' && setting !== 'portal' && !unmapped) x11Ok = be.x11Register(e.accel, () => { this.onX11(e); });
    const path = choosePath(platform, setting, x11Ok);
    e.path = path ?? (setting === 'portal' ? 'portal' : 'x11');
    if (path === null) {
      e.reason = 'os_refused';
      if (unmapped) { e.why = 'no_key'; e.missingKey = e.c!.key; } else e.why = 'other_app';
      return;
    }
    if (path === 'x11') { e.live = true; e.ok = true; return; }
    if (path === 'portal') {
      e.portalId = this.portalIdOf(e);
      this.byPortal.set(e.portalId, e);
      e.live = true; e.ok = true; // until the bind says otherwise
      return;
    }
    const winId = this.freeWinId();
    if (winId === 0) { e.reason = 'os_refused'; e.why = 'invalid'; return; }
    const r = be.win32Register(winId, win32Mods(e.c!), vk(e.c!.key));
    if (!r.ok) { e.reason = 'os_refused'; e.why = r.error === WIN32_HOTKEY_TAKEN ? 'other_app' : 'invalid'; return; }
    e.winId = winId; e.live = true; e.ok = true;
    this.byWin.set(winId, e);
  }

  /** Stable per plugin and binding: the desktop keeps the user's trigger under this id, across reloads and restarts. */
  private portalIdOf(e: Entry): string { return `${e.pluginId}/${e.id}`; }

  private freeWinId(): number {
    for (let n = 0; n < MAX_WIN_ID; n++) {
      const id = ((this.nextWin - 1 + n) % MAX_WIN_ID) + 1;
      if (!this.byWin.has(id)) { this.nextWin = (id % MAX_WIN_ID) + 1; return id; }
    }
    return 0;
  }

  private release(e: Entry): void {
    if (!e.live) return;
    e.live = false;
    // The maps first, the system calls last: this runs once per entry, so a call that throws must leave no stale route or id behind.
    if (this.owners.get(e.chord) === e) this.owners.delete(e.chord);
    this.router.forget(e.chord);
    if (e.portalId && this.byPortal.get(e.portalId) === e) this.byPortal.delete(e.portalId);
    this.override.delete(e);
    if (e.kpId !== undefined) { if (this.byKeypad.get(e.kpId) === e) this.byKeypad.delete(e.kpId); } // cynod lets it go with the next keypad set
    else if (e.path === 'x11') this.deps.backend.x11Unregister(e.accel);
    if (e.path === 'win32' && e.winId !== undefined) { this.byWin.delete(e.winId); this.deps.backend.win32Unregister(e.winId); }
  }

  // ---- cynod's keypad grabs (Linux) --------------------------------------------------------------------------------------

  private keypadEntries(): Entry[] { return [...this.byKeypad.values()].filter(e => e.live); }
  private keypadSig(list: Entry[]): string {
    return list.filter(e => e.live && e.kpId !== undefined).map(e => `${e.kpId}:${e.chord}`).sort().join('|');
  }

  /**
   * Sends cynod the whole set of live keypad chords, one call at a time: calls that arrive meanwhile join the running loop, which sends
   * once more with the set as it is then. An empty set releases every grab. A refused grab is `os_refused`: `other_app` when another X
   * client holds the key (`taken`), `no_key` when the keyboard lacks it (or has no NumLock modifier, `unsupported`: the line names
   * NumLock), else `invalid` (an internal error, or a failed call); it stays in the set, so the next call (an identical register, a
   * restarted sidecar) can repair it. Under `auto` a key cynod refused (`taken`, `unsupported`, `no_key`) goes to the portal instead, as
   * a refused Electron grab does; a failed call or an internal error stays on the grab.
   */
  private syncKeypad(): Promise<void> {
    this.keypadWanted = true;
    if (this.keypadRun) return this.keypadRun;
    const run = (async () => {
      while (this.keypadWanted) {
        this.keypadWanted = false;
        const list = this.keypadEntries();
        let got: { id: string; ok: boolean; code?: string }[] = [];
        let failed = false;
        try { got = await this.deps.backend.keypadGrabs(list.map(e => ({ id: e.kpId!, keysym: e.keysym, ctrl: e.c!.ctrl, alt: e.c!.alt, shift: e.c!.shift }))); }
        catch { failed = true; }
        let toPortal = false;
        for (const e of list) {
          if (e.kpId === undefined || this.byKeypad.get(e.kpId) !== e || !e.live) continue; // released or moved meanwhile: the next turn sends it
          const g = failed ? undefined : got.find(x => x.id === e.kpId);
          if (g?.ok) { e.ok = true; e.reason = undefined; e.why = undefined; e.missingKey = undefined; continue; }
          const code = g?.code ?? 'internal';
          const keyRefused = code === 'taken' || code === 'unsupported' || code === 'no_key';
          if (keyRefused && this.deps.settings().hotkeyPath === 'auto') { toPortal = this.keypadToPortal(e) || toPortal; continue; }
          e.ok = false; e.reason = 'os_refused';
          e.why = code === 'taken' ? 'other_app' : code === 'no_key' || code === 'unsupported' ? 'no_key' : 'invalid';
          e.missingKey = code === 'unsupported' ? 'NumLock' : code === 'no_key' ? e.c!.key : undefined;
        }
        this.changed();
        if (toPortal) void this.bindPortal().catch(() => undefined);
      }
    })().finally(() => { this.keypadRun = undefined; });
    this.keypadRun = run;
    return run;
  }

  /** `auto`: a keypad chord cynod could not grab moves to the portal (its trigger `KP_<n>`), within the portal limit. Reports whether it did. */
  private keypadToPortal(e: Entry): boolean {
    this.byKeypad.delete(e.kpId!); e.kpId = undefined;
    if (this.portalEntries().length >= MAX_PORTAL) {
      e.live = false; if (this.owners.get(e.chord) === e) this.owners.delete(e.chord); this.router.forget(e.chord);
      e.ok = false; e.reason = 'os_refused'; e.why = 'portal_limit';
      return false;
    }
    e.path = 'portal'; e.portalId = this.portalIdOf(e); this.byPortal.set(e.portalId, e);
    e.ok = true; e.reason = undefined; e.why = undefined; // until the bind says otherwise
    return true;
  }

  // ---- the portal -------------------------------------------------------------------------------------------------------

  private portalEntries(): Entry[] { return [...this.byPortal.values()].filter(e => e.live); }
  private portalSig(list: Entry[]): string {
    return list.filter(e => e.live && e.path === 'portal').map(e => `${e.portalId}:${e.chord}`).sort().join('|');
  }

  /**
   * Binds the whole portal set in one `portalBind` list, at most once per 500 ms. Calls that arrive meanwhile join the running loop,
   * which binds once more with the set as it is then. A bind that a newer one replaced (`not_permitted`) is not a refusal. When the set
   * is empty and a bind went out since the last unbind, the loop ends the sidecar's session instead (`portalUnbind`), once: in the
   * same loop, so it never overtakes a bind still waiting for the system dialog. A failed unbind (the sidecar gone, and its session with
   * it) is not retried.
   */
  private bindPortal(): Promise<void> {
    this.portalWanted = true;
    if (this.portalRun) return this.portalRun;
    const run = (async () => {
      let retried = false;
      while (this.portalWanted) {
        this.portalWanted = false;
        if (this.portalEntries().length > 0) {
          const gap = this.lastBind + REBIND_MS - this.now();
          if (gap > 0) await this.wait(gap);
        }
        const list = this.portalEntries();
        if (list.length === 0) {
          if (!this.portalBound) continue;
          this.portalBound = false;
          try { await this.deps.backend.portalUnbind(); this.log('HOTKEY_UNBIND portal'); } catch { /* the sidecar is gone: so is its session */ }
          continue;
        }
        this.lastBind = this.now();
        this.portalBound = true;
        try {
          const got = await this.deps.backend.portalBind(list.map(e => ({ id: e.portalId!, description: `${e.pluginId}: ${e.id}`.slice(0, 120), trigger: portalTrigger(e.c!) })));
          for (const e of list) {
            const g = got.find(x => x.id === e.portalId);
            if (!g) { e.ok = false; e.reason = 'os_refused'; e.why = 'portal_failed'; e.assigned = undefined; continue; }
            e.ok = true; e.reason = undefined; e.why = undefined; e.assigned = g.trigger !== '';
          }
          retried = false;
          this.log(`HOTKEY_REGISTER portal ok=${list.filter(e => e.ok).length} refused=${list.filter(e => !e.ok).length}`);
          this.changed();
        } catch (e) {
          if (codeOf(e) === 'not_permitted') { // superseded by a newer bind: that one answers; if none is pending, bind once more so the entries get their triggers
            if (!this.portalWanted && !retried) { retried = true; this.portalWanted = true; }
            continue;
          }
          for (const x of list) { x.ok = false; x.reason = 'os_refused'; x.why = 'portal_failed'; x.assigned = undefined; }
          this.log(`HOTKEY_REGISTER portal ok=0 refused=${list.length}`);
          this.changed();
        }
      }
    })().finally(() => { this.portalRun = undefined; });
    this.portalRun = run;
    return run;
  }

  // ---- presses ----------------------------------------------------------------------------------------------------------

  private gate(e: Entry, path: 'x11' | 'portal'): Gate {
    return e.gates[path] ??= createRepeatGate({
      isDown: () => {
        const until = this.override.get(e);
        if (until !== undefined) return Promise.resolve(this.now() < until);
        return path === 'x11' ? this.deps.backend.keyDown(e.keysym) : Promise.resolve(e.held);
      },
      now: this.now, wait: this.wait, pollMs: path === 'portal' ? 10 : undefined,
    });
  }

  private onX11(e: Entry): Fired | undefined {
    if (!e.live) return undefined;
    if (e.trigger === 'release') return this.watchRelease(e, 'x11');
    return this.gate(e, 'x11').trigger(async () => this.deliver(e, 'x11'));
  }

  /** WM_HOTKEY (MOD_NOREPEAT: one per press). A press binding hears it at once, as before API 1.29.0. */
  private onWin32(e: Entry): Fired | undefined {
    if (e.trigger === 'release') return this.watchRelease(e, 'win32');
    this.deliver(e, 'win32');
    return undefined;
  }

  /**
   * Release mode (API 1.29.0): the press starts a watch of the chord's own key (never another key, never after the binding is let go),
   * and the plugin hears the press once, at the release: the credit and the move credit come then. A key state the first read cannot
   * get fires the binding at once, as a press; a key held longer than the cap fires nothing (releasegate.ts).
   */
  private watchRelease(e: Entry, path: 'x11' | 'win32'): Fired | undefined {
    if (!e.live) return undefined;
    const w = e.watches[path] ??= createReleaseWatch({
      isDown: () => {
        if (!e.live) return Promise.resolve(false); // let go meanwhile: the watch ends, and deliver() refuses a released entry
        const until = this.override.get(e);
        if (until !== undefined) return Promise.resolve(this.now() < until);
        return path === 'x11' ? this.deps.backend.keyDown(e.keysym) : this.keyDownWin32(e);
      },
      now: this.now, wait: this.wait,
    });
    return w.trigger({
      up: () => this.deliver(e, path),
      unreadable: () => { this.log('HOTKEY release unreadable'); this.deliver(e, path); },
      capped: () => { this.log('HOTKEY release held too long'); },
    });
  }

  private keyDownWin32(e: Entry): Promise<boolean> {
    const read = this.deps.backend.keyDownWin32;
    if (!read) return Promise.reject(coded('unavailable', 'the key state is not readable'));
    try { return Promise.resolve(read(vk(e.c!.key))); } catch (err) { return Promise.reject(err); }
  }

  private onPortal(id: string, phase: 'down' | 'up'): Fired | undefined {
    const e = this.byPortal.get(id);
    if (!e || !e.live) return undefined;
    if (phase === 'up') { e.held = false; return undefined; }
    e.held = true;
    return this.gate(e, 'portal').trigger(async () => this.deliver(e, 'portal'));
  }

  /** The router decides, then the plugin earns its credit (and its move credit, API 1.29.0) and hears the press. */
  private deliver(e: Entry, path: HotkeyPath): void {
    if (!e.live || !this.router.accept(e.chord, path)) return;
    this.delivered++;
    this.deps.credits.grant(e.pluginId);
    this.deps.moveCredits?.grant(e.pluginId);
    this.log(`HOTKEY ${path} pressed`);
    this.states.get(e.pluginId)?.emit('hotkeys.pressed', { id: e.id });
  }

  /**
   * Test builds only: a press of the chord as the given path's callback receives it, with the key "down" for `holdMs` and the trigger
   * repeating every 33 ms meanwhile (auto-repeat). It runs the real gate and router. Returns how many presses were delivered.
   * On `win32` (one call, no repeat, as MOD_NOREPEAT gives) a release binding runs its release watch with the key state read from the
   * hold, so the Windows path is testable on any OS; a press binding is delivered at once.
   */
  async testPress(chord: string, path: HotkeyPath, holdMs: number): Promise<number> {
    if (!TEST_BUILD) throw new Error('testPress exists only in test builds');
    const c = parseChord(chord);
    const e = c && [...this.states.values()].flatMap(s => s.entries).find(x => x.live && x.chord === canonical(c));
    if (!e) throw new Error('no such chord is registered');
    const before = this.delivered, until = this.now() + holdMs;
    this.override.set(e, until);
    let settled: Promise<void> = Promise.resolve();
    const fire = () => {
      const r = path === 'x11' ? this.onX11(e) : path === 'portal' ? this.gate(e, 'portal').trigger(async () => this.deliver(e, 'portal')) : this.onWin32(e);
      if (r?.fired) settled = r.settled;
    };
    fire();
    if (path !== 'win32') while (this.now() + 33 <= until) { await this.wait(33); fire(); }
    const rest = until - this.now();
    if (rest > 0) await this.wait(rest);
    await settled;
    this.override.delete(e);
    return this.delivered - before;
  }
}

// ---- the real backend -----------------------------------------------------------------------------------------------------

/**
 * Electron and cynod. `sink` makes the hidden window that receives WM_HOTKEY on Windows (called on the first Windows registration).
 * Electron is loaded when the backend is made, so the self-test (plain node) never loads it.
 */
export function electronBackend(cynod: Cynod, sink: () => import('electron').BaseWindow): HotkeyBackend {
  const { globalShortcut } = require('electron') as typeof import('electron');
  let winHandler: ((id: number) => void) | undefined;
  let hwnd: bigint | undefined;
  const w32 = () => require('./win32') as typeof import('./win32');
  const ensureSink = (): bigint => {
    if (hwnd !== undefined) return hwnd;
    const win = sink();
    const m = w32();
    hwnd = m.hwndOf(win.getNativeWindowHandle());
    win.hookWindowMessage(m.WM_HOTKEY, (wParam: Buffer) => winHandler?.(wParam.readUIntLE(0, Math.min(4, wParam.length))));
    return hwnd;
  };
  return {
    x11Register: (accel, cb) => { try { return globalShortcut.register(accel, cb); } catch { return false; } },
    x11Unregister: accel => { try { globalShortcut.unregister(accel); } catch { /* not registered */ } },
    keyDown: ks => cynod.call<boolean>('keys.down', { keysym: ks }),
    portalBind: async l => (await cynod.call<{ shortcuts: { id: string; trigger: string }[] }>('hotkeys.portalBind', { shortcuts: l })).shortcuts,
    portalUnbind: async () => { await cynod.call('hotkeys.portalUnbind', {}); },
    keypadGrabs: async l => (await cynod.call<{ grabs: { id: string; ok: boolean; code?: string }[] }>('hotkeys.keypadGrabs', { grabs: l })).grabs,
    onKeypad: f => { cynod.on('hotkey.keypad', d => f(String((d as { id?: unknown })?.id))); },
    onPortal: f => {
      cynod.on('hotkey.activated', d => f(String((d as { id?: unknown })?.id), 'down'));
      cynod.on('hotkey.deactivated', d => f(String((d as { id?: unknown })?.id), 'up'));
    },
    onSidecarStarted: f => { cynod.on('cynod.started', f); },
    win32Register: (id, mods, key) => { try { return w32().registerHotkey(ensureSink(), id, mods, key); } catch { return { ok: false }; } },
    win32Unregister: id => { if (hwnd !== undefined) w32().unregisterHotkey(hwnd, id); },
    onWin32: f => { winHandler = f; },
    keyDownWin32: key => w32().keyDown(key),
  };
}

// ---- Settings rows ------------------------------------------------------------------------------------------------------------

/** The host-wide row that always comes first: the command palette, in-app, always working, no Change. */
const HOST_ROW: HotkeyRow = { pluginId: null, plugin: 'EVE-Cyno', colorClass: null, id: 'palette', label: 'Search or run command', keys: ['Ctrl', 'K'], state: 'working' };

/** The state of one result. A working portal chord that has no trigger yet is `portal_unassigned`. */
function stateOf(r: HotkeyInfo): HotkeyState {
  if (r.ok) return r.path === 'portal' && r.assigned !== true ? 'portal_unassigned' : 'working'; // no answer yet counts as no trigger: green only once the portal accepted it
  if (r.why) return r.why;
  return r.reason === 'taken' ? 'taken' : r.reason === 'invalid' || r.reason === 'unsupported' ? 'invalid' : 'other_app';
}

/** `Control+Shift+E` as the keys the page draws: `["Ctrl","Shift","E"]`. */
const keysOf = (chord: string): string[] => chord.split('+').filter(k => k !== '').map(k => (k === 'Control' ? 'Ctrl' : k));

/** Pure: the Settings > Hotkeys view of every registered chord. `names` maps a plugin id to its name and palette class. */
export function hotkeyRows(all: HotkeyInfo[], names: Map<string, { name: string; colorClass: string }>): HotkeysView {
  const rows: HotkeyRow[] = [{ ...HOST_ROW, keys: [...HOST_ROW.keys] }];
  let direct = 0, portal = 0;
  for (const r of all) {
    const n = names.get(r.pluginId), state = stateOf(r);
    if (r.ok && r.path === 'portal') portal++;
    else if (r.ok && (r.path === 'x11' || r.path === 'win32')) direct++;
    const row: HotkeyRow = {
      pluginId: r.pluginId, plugin: n?.name ?? r.pluginId, colorClass: n?.colorClass ?? null, id: r.id, label: r.label, keys: keysOf(r.chord), state,
    };
    if (state === 'taken' && r.takenById !== undefined) row.takenBy = names.get(r.takenById)?.name ?? r.takenById;
    if (state === 'no_key' && r.missingKey !== undefined) row.missingKey = r.missingKey;
    rows.push(row);
  }
  return { rows, direct, portal, portalMax: MAX_PORTAL };
}
