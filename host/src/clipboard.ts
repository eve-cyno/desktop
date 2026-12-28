// Clipboard watching for plugins granted `clipboard: ['read']`. The service polls the system clipboard only while at least one
// subscribed plugin is enabled, asks the ClipboardGate what to do with each new text and sends `clipboard.changed {text}` to the pages
// of the enabled, subscribed plugins. The Electron calls sit behind ClipboardPort (electronClipboardPort), so this file runs in Node.
// Never logs clipboard text, plugin names or ids.
import * as path from 'node:path';
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';
import { ClipboardGate, MAX_CLIPBOARD_BYTES, POLL_MS } from './clipboardgate';
import { coded } from './errors';

/** What the service needs of a clipboard. Both calls may throw (the poll is then skipped and nothing is delivered). */
export interface ClipboardPort {
  readText(): Promise<string>;
  /** Whether the clipboard carries the password-manager hint format of this platform. */
  hasHint(): Promise<boolean>;
}
export type PollTimers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
export type Emit = (event: string, data: unknown) => void;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string => (e as { code?: unknown })?.code as string ?? 'error';
const ID_MAX = 128;
const validId = (id: unknown): id is string => typeof id === 'string' && id.length >= 1 && id.length <= ID_MAX;
const realTimers: PollTimers = {
  set: (fn, ms) => { const h = setInterval(fn, ms); h.unref(); return h; },
  clear: h => clearInterval(h as NodeJS.Timeout),
};

export class ClipboardService {
  private readonly gate = new ClipboardGate({ maxBytes: MAX_CLIPBOARD_BYTES });
  private readonly port: ClipboardPort;
  private readonly timers: PollTimers;
  private readonly file: string;
  private enabled = new Set<string>();                                   // plugin ids the user switched on (persisted)
  private subs = new Map<string, { plugin: string; emit: Emit }>();     // one per page: `<plugin id>#<page key>`
  private locked = false;                                                // a busy read (Windows lock): read-only this session
  private handle: unknown = null;                                        // the running poll timer
  private readonly test: boolean;
  private gen = 0;                                                       // bumped at each start and end of a sign-in round: a read that began before it is stale
  private run: Promise<void> | null = null;                              // the read in flight (a tick that finds one is skipped)
  private watchFns: (() => void)[] = [];
  private watchSig = 'r\n';                                               // watching() as the listeners last heard it

  constructor(o: { file: string; port: ClipboardPort; timers?: PollTimers; io?: ReadIO; test?: boolean /* test builds: enables testPoll() */ }) {
    this.file = o.file; this.test = o.test === true; this.port = o.port; this.timers = o.timers ?? realTimers;
    const r = readJsonDetailed(this.file, isObj, o.io);
    if (r.status === 'busy') this.locked = true;
    if (r.status !== 'ok') return; // missing or corrupt (moved aside): everything is off
    for (const [id, v] of Object.entries(r.value as Record<string, unknown>)) if (v === true && validId(id)) this.enabled.add(id);
  }

  isEnabled(pluginId: string): boolean { return this.enabled.has(pluginId); }

  /** The user's per-plugin switch (default off), kept in clipboard-watch.json. A locked file refuses edits with `unavailable`. */
  setEnabled(pluginId: string, on: boolean): void {
    if (!validId(pluginId)) throw coded('bad_params', 'plugin id');
    if (this.locked) throw coded('unavailable', 'clipboard settings file is locked');
    if (this.enabled.has(pluginId) === on) return;
    if (on) this.enabled.add(pluginId); else this.enabled.delete(pluginId);
    this.save();
    this.sync();
    this.watchChanged();
  }

  /** A sign-in round is pending: nothing is read or delivered (the Privacy page and the status strip say "paused"). */
  paused(): boolean { return this.gate.paused; }

  /** `fn` runs whenever the set returned by `watching()` or `paused()` changes (the visible indicator follows it). */
  onWatchingChange(fn: () => void): void { this.watchFns.push(fn); }
  private watchChanged(): void {
    const sig = `${this.paused() ? 'p' : 'r'}\n${this.watching().join('\n')}`;
    if (sig === this.watchSig) return;
    this.watchSig = sig;
    for (const fn of [...this.watchFns]) { try { fn(); } catch { /* a listener must not stop the service */ } }
  }

  /** The plugins whose clipboard is being read now: switched on and subscribed (the visible indicator). */
  watching(): string[] {
    return [...new Set([...this.subs.values()].filter(s => this.enabled.has(s.plugin)).map(s => s.plugin))].sort();
  }

  /** The plugin has a subscription (a page that asked for events): the idle suspension must not close it. */
  holds(pluginId: string): boolean {
    for (const s of this.subs.values()) if (s.plugin === pluginId) return true;
    return false;
  }

  /** `clipboard.subscribe` of one page. Subscribing while switched off is allowed: events start when the user switches the plugin on. */
  subscribe(pageId: string, pluginId: string, emit: Emit): { enabled: boolean } {
    this.subs.set(pageId, { plugin: pluginId, emit });
    this.sync();
    this.watchChanged();
    return { enabled: this.enabled.has(pluginId) };
  }
  forgetPage(pageId: string): void { this.subs.delete(pageId); this.sync(); this.watchChanged(); }
  forget(pluginId: string): void {
    for (const [k, s] of this.subs) if (s.plugin === pluginId) this.subs.delete(k);
    this.sync();
    this.watchChanged();
  }

  /** An uninstall: the plugin's subscriptions go and so does its switch, which is saved (a locked file keeps the flag; it stays inert without a plugin). */
  dropPlugin(pluginId: string): void {
    this.forget(pluginId);
    if (!this.enabled.delete(pluginId)) return;
    if (!this.locked) this.save();
    this.watchChanged();
  }

  /** True while a sign-in round is pending (wired from `VaultService.onPending`). Nothing is read or delivered meanwhile; the text on the clipboard at the end is already seen. */
  pendingRound(on: boolean): void {
    if (on !== this.gate.paused) this.gen++;
    this.gate.pendingRound(on);
    this.watchChanged();
    if (!on && this.handle !== null) void this.baseline();
  }

  /** Test hook (test builds only): waits for a read in flight, then polls once. */
  async testPoll(): Promise<void> {
    if (!this.test) throw coded('unavailable', 'test builds only');
    if (this.run) await this.run.catch(() => undefined);
    await this.poll();
  }

  private active(): boolean {
    for (const s of this.subs.values()) if (this.enabled.has(s.plugin)) return true;
    return false;
  }

  // Polling runs exactly while some subscribed plugin is enabled.
  private sync(): void {
    if (this.active()) {
      if (this.handle !== null) return;
      this.handle = this.timers.set(() => void this.poll(), POLL_MS);
      void this.baseline(); // what is on the clipboard now is not a change
    } else if (this.handle !== null) {
      this.timers.clear(this.handle);
      this.handle = null;
    }
  }

  private exclusive(work: () => Promise<void>): Promise<void> {
    if (this.run) return this.run; // a read is in flight: this tick is skipped
    const p = work().catch(() => undefined).finally(() => { if (this.run === p) this.run = null; });
    this.run = p;
    return p;
  }

  private baseline(): Promise<void> {
    return this.exclusive(async () => {
      if (this.gate.paused) return;
      const gen = this.gen;
      const text = await this.port.readText();
      if (gen !== this.gen) return; // a round started or ended during the read: the text may be older than the round
      this.gate.adopt(text);
    });
  }

  private poll(): Promise<void> {
    return this.exclusive(async () => {
      if (!this.active() || this.gate.paused) return; // a disabled plugin's clipboard is not even read
      // The hint is looked at before and after the text is read, so a copy that lands in between cannot slip past it.
      const gen = this.gen;
      const before = await this.port.hasHint();
      const text = await this.port.readText();
      const hint = before || await this.port.hasHint();
      if (gen !== this.gen) return; // a sign-in round started or ended during the read: drop it, the round-end resync takes the next text as seen
      if (this.gate.offer(text, hint) !== 'deliver') return;
      for (const s of [...this.subs.values()]) {
        if (!this.enabled.has(s.plugin)) continue;
        try { s.emit('clipboard.changed', { text }); } catch { /* a page that went away must not stop the others */ }
      }
    });
  }

  private save(): void {
    const body: Record<string, true> = Object.fromEntries([...this.enabled].sort().map(id => [id, true as const]));
    try { writeFileAtomic(this.file, JSON.stringify(body)); }
    catch (e) { console.warn(`clipboard: switches not saved (${codeOf(e)})`); }
  }
}

// The password-manager hint, per platform. Electron 44 types `has(mimetype)` at MIME level; a native platform format is asked as
// `electron application/osclipboard;format="<format>"` (probed on Linux XWayland/X11: the plain name answers false, this form true).
// A platform not listed has no known hint, so nothing is delivered there (fail closed). Browser-extension managers set no hint. Real
// password managers (KeePassXC, Windows) are not covered by any automatic test: they need a manual check.
export const HINT_FORMAT: Record<string, string | undefined> = {
  linux: 'x-kde-passwordManagerHint',
  win32: 'ExcludeClipboardContentFromMonitorProcessing',
};
export const rawFormat = (format: string): string => `electron application/osclipboard;format="${format}"`;

/** The system clipboard (text only). Electron 44's clipboard API is asynchronous. */
export function electronClipboardPort(platform: string = process.platform): ClipboardPort {
  const { clipboard } = require('electron') as typeof import('electron');
  const format = HINT_FORMAT[platform];
  return {
    readText: () => clipboard.readText(),
    hasHint: async () => {
      if (format === undefined) throw coded('unavailable', 'no password-manager hint on this platform');
      return clipboard.has(rawFormat(format));
    },
  };
}

export const clipboardFile = (userData: string): string => path.join(userData, 'clipboard-watch.json');

/** The sign-in pause: every start and end of a vault round reaches the clipboard (main.ts wires `VaultService.onPending` here). */
export function wireVaultPause(vault: { onPending(fn: (pending: boolean) => void): void }, clipboard: { pendingRound(on: boolean): void }): void {
  vault.onPending(on => clipboard.pendingRound(on));
}
