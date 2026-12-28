// What a plugin contributes to the host UI at run time: commands, a settings schema with its values, status items and the
// tile summary. Pure Node (no Electron); the plugin host feeds it manifests and the page's event channel, the host API
// methods (hostapi/methods.ts) and the settings UI read and write it.
//
// Settings values live in the plugin's own storage under the host-internal key `__settings` (hidden from `storage.keys`,
// counted in the quota) and are checked against the contributed schema in the validator worker (validator.ts).
//
// Fail closed: a stored value that could not be checked (a timeout, the breaker, a busy or dead worker) is
// never replaced by its schema default; getSettings leaves the key out and the next read (`ready`) checks it again. A lost
// storage file (quarantined: the store starts empty) lists every declared key under `__settingsUnknown`, so they stay
// unknown across restarts until the user saves each one.
import * as crypto from 'node:crypto';
import { coded } from './errors';
import type { PluginStorage } from './storage';
import type { ManifestV1 } from './manifest';
import { isDisplayText } from './manifest';
import { BREAKER_MS, validate as validateInWorker, forget as forgetValidator } from './validator';
import type { ValidationResult } from './validator';
import { fieldErrors, formFor, MAX_STRING_VALUE, MAX_MULTILINE_VALUE } from './settingsform';
import { TileStore } from './tiles';
import type { TileSummary } from './tiles';

export const MAX_STATUS_TEXT = 80;
export const MAX_TILE_CONTEXT = 30;
const CONTEXT_WINDOW_MS = 2000; // at most one context change per 2 s per plugin
export const MAX_TOOLTIP = 200;
export const SETTINGS_KEY = '__settings';
/** Host-internal key: the declared settings keys whose stored value was lost with a quarantined storage file (a string array). */
export const SETTINGS_UNKNOWN_KEY = '__settingsUnknown';
const MAX_PATCH_KEYS = 64;
const NOT_FORMAT = 'Not in the expected format.'; // the one message for a value the form cannot judge more closely
const MAX_VALUE_BYTES = 8192; // one saved setting, serialised
// A value the form saves is bounded before it reaches the validator: a text of at most MAX_STRING_VALUE characters, anything else of at most MAX_VALUE_BYTES.
const fits = (v: unknown, cap = MAX_STRING_VALUE): boolean => {
  if (typeof v === 'string') return v.length <= cap || (v.length <= 2 * cap && Array.from(v).length <= cap); // code points, as the form and Ajv count
  try { return Buffer.byteLength(JSON.stringify(v) ?? '') <= MAX_VALUE_BYTES; } catch { return false; }
};

/** What `ready` resolves to: the declared keys whose value is unknown (left out of getSettings) and, for those with one, the raw stored value (null prototype). */
export type UnknownSettings = { keys: string[]; stored: Record<string, unknown> };

export type StatusValue = { text: string; tooltip?: string; command?: string };
export type TileValue = TileSummary & { context?: string };
export type Emit = (event: string, data: unknown) => void;

export type ContributionDeps = {
  /** The plugin's storage (the same instance the `storage` methods use). */
  storage(m: ManifestV1): PluginStorage;
  validate?: (pluginId: string, schemaKey: string, schema: object, value: unknown) => Promise<ValidationResult>;
  /** The tile summaries (default: in memory only, with real timers). The plugin host passes the one backed by tiles.json. */
  tiles?: TileStore;
  /** Starts the plugin for a command (activation `onCommand:<id>`) and resolves once its page can receive events. */
  activate?: (pluginId: string, commandId: string) => Promise<unknown>;
  /** The clock of the re-check throttle (default Date.now; tests pass a fake one). */
  now?: () => number;
};

type State = {
  m: ManifestV1;
  schema?: { obj: Record<string, unknown>; key: string };
  emit?: Emit;
  status: Map<string, StatusValue>;
  context?: string;
  ctxAt?: number;                  // when the context last changed
  ctxPending?: { text: string; timer: NodeJS.Timeout }; // the newest context waiting for its 2 s window
  queue: Promise<unknown>; // settings writes of one plugin run one after the other (the first waits for the stored-value check)
  verified: Set<string>;   // stored keys whose value passed its property schema; the others are left out of getSettings
  checking: Promise<void>; // the stored-value check in flight (the first one at add, or a re-check started by ready)
  inFlight: boolean;       // `checking` has not settled yet
  checkedAt?: number;      // when the last check settled: the next re-check waits RECHECK_GAP_MS after it
  alertAt?: number;        // when the plugin last MOVED INTO `alert` in its validated tile summary requests (the TileStore may still be holding it back)
  reqSev?: string;         // the severity of its last validated summary request (omitted = normal); unset at the start of each run, never seeded from the TileStore
  warned: Set<string>;     // keys already warned about in this episode (it ends when the key verifies or is dropped)
};

// While the validator's breaker is open it answers every check at once, so a re-check sooner than the breaker time only
// repeats the same answer (and the Assets kernel reads settings on every service call).
const RECHECK_GAP_MS = BREAKER_MS;

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const copy = <T>(v: T): T => structuredClone(v);

export class Contributions {
  private plugins = new Map<string, State>();
  // Per plugin id, kept across `add` (a reload): keys marked unknown after a quarantine whose `__settingsUnknown` write
  // failed (this session only). A save clears its keys, like the marker; an uninstall forgets them (`forgetLost`).
  private lost = new Map<string, Set<string>>();
  private now: () => number;
  private validate: NonNullable<ContributionDeps['validate']>;
  readonly tiles: TileStore;
  private contextFns: ((pluginId: string) => void)[] = [];
  private statusFns: ((pluginId: string) => void)[] = [];

  constructor(private deps: ContributionDeps) {
    this.validate = deps.validate ?? validateInWorker;
    this.now = deps.now ?? Date.now;
    this.tiles = deps.tiles ?? new TileStore('');
  }

  /** Registers (or resets) a plugin's contributions. */
  add(m: ManifestV1): void {
    const schema = m.contributes.settings;
    const st: State = {
      m, status: new Map(), queue: Promise.resolve(), verified: new Set(), checking: Promise.resolve(), inFlight: true, warned: new Set(),
      ...(isMap(schema) ? { schema: { obj: schema, key: crypto.createHash('sha256').update(JSON.stringify(schema)).digest('hex') } } : {}),
    };
    this.plugins.set(m.id, st);
    // A value stored under an older schema may no longer fit (a tightened maximum, a smaller enum): check each stored key
    // against its property schema in the worker; until then the key is left out of getSettings (never its default).
    st.queue = st.checking = this.checkStored(st).catch(() => undefined).finally(() => { st.inFlight = false; st.checkedAt = this.now(); });
  }

  /**
   * The "next read" (settings.get and the settings form await it before getSettings). When a stored key is still unchecked
   * and no check is in flight, one re-check is chained on the plugin's write queue (so a save is never raced); concurrent
   * callers share it. Within RECHECK_GAP_MS of the last check no re-check starts: it resolves at once with the current
   * unknown keys. Resolves to the keys that stay unknown.
   */
  ready(pluginId: string): Promise<UnknownSettings> {
    const s = this.state(pluginId);
    const due = s.checkedAt === undefined || this.now() - s.checkedAt >= RECHECK_GAP_MS;
    if (!s.inFlight && due && this.uncheckedStored(s)) {
      s.inFlight = true;
      s.queue = s.checking = s.queue.then(() => this.checkStored(s)).catch(() => undefined).finally(() => { s.inFlight = false; s.checkedAt = this.now(); });
    }
    return s.checking.then(() => this.unknown(s));
  }

  // A declared stored key that has not passed its check yet. False when the store cannot be read (nothing to check now).
  private uncheckedStored(s: State): boolean {
    if (!s.schema) return false;
    try {
      const stored = this.deps.storage(s.m).getInternal(SETTINGS_KEY);
      return isMap(stored) && Object.keys(stored).some(k => k !== '__proto__' && Object.hasOwn(this.declared(s), k) && !s.verified.has(k));
    } catch { return false; }
  }

  // The declared keys getSettings leaves out: a stored key not verified, and a key marked lost with no verified stored value.
  private unknownKeys(s: State, storage: PluginStorage, stored: unknown): Set<string> {
    const out = new Set<string>();
    if (!s.schema) return out;
    this.markLost(s, storage);
    const props = this.declared(s);
    const marked = storage.getInternal(SETTINGS_UNKNOWN_KEY);
    const lost = new Set<string>([...(Array.isArray(marked) ? marked.filter((k): k is string => typeof k === 'string') : []), ...(this.lost.get(s.m.id) ?? [])]);
    for (const k of Object.keys(props)) {
      if (k === '__proto__') continue;
      const isStored = isMap(stored) && Object.hasOwn(stored, k);
      if (isStored ? !s.verified.has(k) : lost.has(k)) out.add(k);
    }
    return out;
  }

  private unknown(s: State): UnknownSettings {
    const storedOut: Record<string, unknown> = Object.create(null);
    if (this.plugins.get(s.m.id) !== s || !s.schema) return { keys: [], stored: storedOut };
    let keys: string[];
    try {
      const storage = this.deps.storage(s.m);
      const stored = storage.getInternal(SETTINGS_KEY);
      keys = [...this.unknownKeys(s, storage, stored)];
      if (isMap(stored)) for (const k of keys) if (Object.hasOwn(stored, k)) storedOut[k] = stored[k];
    } catch {
      keys = Object.keys(this.declared(s)).filter(k => k !== '__proto__'); // the store cannot be read: nothing is known
    }
    return { keys, stored: storedOut };
  }

  // After a load that quarantined the storage file, every declared key is marked unknown (persisted under `__settingsUnknown`).
  private markLost(s: State, storage: PluginStorage): void {
    if (!s.schema || !storage.takeQuarantined()) return;
    const keys = Object.keys(this.declared(s)).filter(k => k !== '__proto__');
    if (keys.length === 0) return;
    console.warn('settings: the storage file was lost; every setting is unknown until it is saved');
    // Written at once, not through the delayed flush: the corrupt file is already moved aside, and a crash inside the
    // delay would leave no storage.json (read as a fresh install). A failed flush keeps the marker in memory and retries.
    try { storage.setInternal(SETTINGS_UNKNOWN_KEY, keys); storage.flush(); }
    catch { this.lost.set(s.m.id, new Set(keys)); console.warn('settings: could not save the unknown-settings marker; kept for this session'); } // no key names
  }

  // A save removes the saved keys from the unknown marker (in the same storage write as the values) and deletes the marker once it is empty.
  private clearLost(s: State, storage: PluginStorage, saved: string[]): void {
    const lost = this.lost.get(s.m.id);
    if (lost) { for (const k of saved) lost.delete(k); if (lost.size === 0) this.lost.delete(s.m.id); }
    let marked: unknown;
    try { marked = storage.getInternal(SETTINGS_UNKNOWN_KEY); } catch { return; }
    if (marked === null) return;
    const props = this.declared(s);
    const rest = Array.isArray(marked) ? marked.filter((k): k is string => typeof k === 'string' && k !== '__proto__' && Object.hasOwn(props, k) && !saved.includes(k)) : [];
    if (Array.isArray(marked) && rest.length === marked.length) return;
    try { if (rest.length > 0) storage.setInternal(SETTINGS_UNKNOWN_KEY, rest); else storage.deleteInternal(SETTINGS_UNKNOWN_KEY); }
    catch { console.warn('settings: could not update the unknown-settings marker'); }
  }

  // The schema of one property, with the root's $defs so a `#/$defs/x` reference resolves.
  private propertySchema(s: State, key: string): object {
    const sub = this.declared(s)[key];
    const defs = s.schema?.obj.$defs;
    return { ...(isMap(sub) ? sub : {}), ...(defs !== undefined ? { $defs: defs } : {}) };
  }

  private async checkStored(s: State): Promise<void> {
    if (!s.schema) return;
    const storage = this.deps.storage(s.m);
    const stored = storage.getInternal(SETTINGS_KEY); // reads the store when the check runs (it is on the write queue), not when it was queued
    this.markLost(s, storage);
    if (!isMap(stored)) return;
    const drop: string[] = [];
    for (const [k, v] of Object.entries(stored)) {
      if (k === '__proto__' || !Object.hasOwn(this.declared(s), k)) { drop.push(k); console.warn(`settings: dropped a stored value (not declared)`); continue; }
      if (s.verified.has(k)) continue; // a re-check checks only what is still unchecked
      const r = await this.validate(s.m.id, `${s.schema.key}:${k}`, this.propertySchema(s, k), v);
      if (this.plugins.get(s.m.id) !== s) return;
      if (r.ok) { s.verified.add(k); s.warned.delete(k); }
      // Only a value that is wrong is deleted. A timeout, a busy worker or a worker failure says nothing about the value:
      // it is kept, left out of getSettings (never replaced by its default), and the next read checks it again. One warn
      // line per key per episode: re-checks while the breaker is open would otherwise repeat it.
      else if (r.code !== 'bad_params') {
        if (!s.warned.has(k)) { s.warned.add(k); console.warn(`settings: could not check stored value of ${k.slice(0, 64)} (${r.code}); kept, left out until checked`); }
      }
      else { drop.push(k); s.warned.delete(k); console.warn(`settings: reset ${k.slice(0, 64)} to its default (${r.code})`); } // key and code only
    }
    if (drop.length === 0) return;
    const now = storage.getInternal(SETTINGS_KEY);
    const next = Object.fromEntries(Object.entries(isMap(now) ? now : {}).filter(([k]) => !drop.includes(k)));
    try { storage.setInternal(SETTINGS_KEY, next); } catch { console.warn('settings: could not save the reset values'); }
  }

  /** The wipe on a grant reset: the plugin's status items and tile context (host-held texts it may have filled with names) are cleared; the top bar and header hear of it. */
  clearTexts(pluginId: string): void {
    const s = this.plugins.get(pluginId);
    if (!s) return;
    const hadStatus = s.status.size > 0, hadContext = s.context !== undefined || s.ctxPending !== undefined;
    s.status.clear();
    if (s.ctxPending) { clearTimeout(s.ctxPending.timer); s.ctxPending = undefined; }
    s.context = undefined;
    s.ctxAt = undefined;
    if (hadStatus) for (const fn of [...this.statusFns]) { try { fn(pluginId); } catch { /* a listener must not break the call */ } }
    if (hadContext) for (const fn of [...this.contextFns]) { try { fn(pluginId); } catch { /* a listener must not break the call */ } }
  }

  // The tile summary stays on purpose: an update keeps the last summary. TileStore.forget is for uninstall.
  // The session-only lost keys stay on purpose: remove also runs on a failed reload, an update rollback and a dev-folder
  // unload, where the stored values are still unknown; only an uninstall forgets them (`forgetLost`).
  remove(pluginId: string): void {
    if (this.plugins.delete(pluginId)) forgetValidator(pluginId);
  }

  /** Uninstall only, after its storage is removed: the session-only lost keys go, so a reinstall gets its schema defaults. */
  forgetLost(pluginId: string): void {
    this.lost.delete(pluginId);
  }

  /** The plugin page is up (or gone): where `command` and `settings.changed` events go. */
  connect(pluginId: string, emit: Emit | undefined): void {
    const s = this.plugins.get(pluginId);
    if (s) s.emit = emit;
  }

  private state(pluginId: string): State {
    const s = this.plugins.get(pluginId);
    if (!s) throw coded('not_found', 'plugin');
    return s;
  }

  // ---- commands ----------------------------------------------------------------------------------------------------
  commands(): { pluginId: string; id: string; title: string }[] {
    const out: { pluginId: string; id: string; title: string }[] = [];
    for (const s of this.plugins.values()) for (const c of s.m.contributes.commands ?? []) out.push({ pluginId: s.m.id, id: c.id, title: c.title });
    return out;
  }

  /** Delivers the `command` event to the plugin, starting it first when it is not running (lazy activation). */
  async invoke(pluginId: string, commandId: string): Promise<void> {
    const s = this.plugins.get(pluginId);
    if (!s || !(s.m.contributes.commands ?? []).some(c => c.id === commandId)) throw coded('not_found', 'command');
    if (!s.emit) {
      if (!this.deps.activate) throw coded('unavailable', 'plugin is not running');
      try { await this.deps.activate(pluginId, commandId); }
      catch (e) { throw coded('unavailable', (e as { code?: unknown })?.code === 'unavailable' && typeof (e as Error).message === 'string' ? (e as Error).message : 'plugin is not running'); }
    }
    // The plugin may have been unloaded or replaced while it started: deliver to the current page only.
    const now = this.plugins.get(pluginId);
    if (!now?.emit) throw coded('unavailable', 'plugin is not running');
    now.emit('command', { id: commandId });
  }

  // ---- settings ----------------------------------------------------------------------------------------------------
  settingsSchema(pluginId: string): object | undefined {
    const o = this.plugins.get(pluginId)?.schema?.obj;
    return o ? copy(o) : undefined;
  }

  private declared(s: State): Record<string, unknown> {
    const p = s.schema?.obj.properties;
    return isMap(p) ? p : {};
  }

  /**
   * Defaults from the schema, overlaid with the verified stored values. A key whose value is unknown (stored but not checked
   * yet, or lost with a quarantined storage file) is left out: never served as its default.
   */
  getSettings(pluginId: string): Record<string, unknown> {
    const s = this.state(pluginId);
    const props = this.declared(s);
    const storage = this.deps.storage(s.m);
    const stored = storage.getInternal(SETTINGS_KEY);
    const unknown = this.unknownKeys(s, storage, stored);
    const out: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(props)) {
      if (k !== '__proto__' && !unknown.has(k) && isMap(def) && Object.hasOwn(def, 'default')) out[k] = copy(def.default);
    }
    if (isMap(stored)) for (const [k, v] of Object.entries(stored)) if (k !== '__proto__' && Object.hasOwn(props, k) && s.verified.has(k)) out[k] = v;
    return out;
  }

  /**
   * Host-internal (the settings UI). The value must pass its property's schema in the contributed settings schema; an invalid value is `bad_params` and changes nothing. A full quota is `too_large` and a failing disk
   * `unavailable`, with messages the UI can show. Emits one `settings.changed` event with the key.
   */
  async setSetting(pluginId: string, key: string, value: unknown): Promise<void> {
    const s = this.state(pluginId);
    const run = s.queue.then(() => this.applySetting(s, key, value));
    s.queue = run.catch(() => undefined);
    return await run;
  }

  private async applySetting(s: State, key: string, value: unknown): Promise<void> {
    if (!s.schema) throw coded('not_found', 'this plugin has no settings');
    if (key === '__proto__' || !Object.hasOwn(this.declared(s), key)) throw coded('bad_params', 'unknown setting');
    // Only the key being set is checked, against its own property schema: another stored key cannot block this write.
    const r = await this.validate(s.m.id, `${s.schema.key}:${key}`, this.propertySchema(s, key), value);
    if (!r.ok) throw coded(r.code, r.message);
    if (this.plugins.get(s.m.id) !== s) throw coded('unavailable', 'plugin was unloaded');
    const storage = this.deps.storage(s.m);
    const stored = storage.getInternal(SETTINGS_KEY);
    try {
      storage.setInternal(SETTINGS_KEY, { ...(isMap(stored) ? stored : {}), [key]: value });
      this.clearLost(s, storage, [key]); // same tick: the same file write as the value
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      if (code === 'too_large') throw coded('too_large', 'settings were not saved: the plugin storage quota is full');
      if (code === 'unavailable') throw coded('unavailable', 'settings were not saved: storage is not writable');
      throw e;
    }
    s.verified.add(key);
    s.warned.delete(key);
    s.emit?.('settings.changed', { key });
  }

  /**
   * Host-internal (the settings form). Saves several settings at once: every key is checked first (unknown keys, the form's rules, then the contributed
   * schema in the validator), and when any is wrong nothing is written and `errors` names the keys. Otherwise one storage write and one `settings.changed` per key.
   * A full quota is `too_large` and a failing disk `unavailable`. `__proto__` is ignored.
   */
  async setSettings(pluginId: string, patch: Record<string, unknown>): Promise<{ errors: Record<string, string> }> {
    const s = this.state(pluginId);
    if (!isMap(patch)) throw coded('bad_params', 'values must be an object');
    const keys = Object.keys(patch).filter(k => k !== '__proto__');
    if (keys.length > MAX_PATCH_KEYS) throw coded('bad_params', 'too many settings');
    const run = s.queue.then(() => this.applySettings(s, keys, patch));
    s.queue = run.catch(() => undefined);
    return await run;
  }

  private async applySettings(s: State, keys: string[], patch: Record<string, unknown>): Promise<{ errors: Record<string, string> }> {
    const errors: Record<string, string> = {};
    const declared = s.schema ? this.declared(s) : {};
    const known = keys.filter(k => {
      if (Object.hasOwn(declared, k)) return true;
      errors[k] = 'Unknown setting.';
      return false;
    });
    // The form's own rules give the message the page shows, one property at a time (another property the form cannot draw does not matter);
    // the contributed schema in the validator stays the authority.
    const required = Array.isArray(s.schema?.obj.required) ? (s.schema!.obj.required as unknown[]) : [];
    const byForm: Record<string, string> = {};
    const unset = new Set<string>(); // null or undefined for an optional text: unset, as the page reads it; the stored key is removed (the default applies)
    for (const k of known) {
      const props: Record<string, unknown> = {};
      Object.defineProperty(props, k, { value: declared[k], enumerable: true, writable: true, configurable: true });
      const shape = formFor({ type: 'object', properties: props, ...(required.includes(k) ? { required: [k] } : {}) }, {});
      if (shape.kind !== 'form') continue;
      const one: Record<string, unknown> = {};
      Object.defineProperty(one, k, { value: patch[k], enumerable: true, writable: true, configurable: true });
      const e = fieldErrors(shape.fields, one);
      if (Object.hasOwn(e, k)) byForm[k] = e[k];
      else if ((patch[k] === null || patch[k] === undefined) && shape.fields[0]?.widget === 'text' && !shape.fields[0].required) unset.add(k);
    }
    for (const k of known) {
      if (Object.hasOwn(errors, k) || unset.has(k)) continue; // an unset key has nothing to check
      const v = patch[k];
      if (Object.hasOwn(byForm, k)) { errors[k] = byForm[k]; continue; }
      const cap = isMap(declared[k]) && (declared[k] as Record<string, unknown>)['x-multiline'] === true ? MAX_MULTILINE_VALUE : MAX_STRING_VALUE;   // a multi-line text (`x-multiline`) may be longer
      if (!fits(v, cap)) { errors[k] = typeof v === 'string' ? `At most ${cap} characters.` : NOT_FORMAT; continue; }
      const r = await this.validate(s.m.id, `${s.schema!.key}:${k}`, this.propertySchema(s, k), v);
      if (this.plugins.get(s.m.id) !== s) throw coded('unavailable', 'plugin was unloaded');
      if (r.ok) continue;
      if (r.code === 'bad_params') errors[k] = NOT_FORMAT;
      else throw coded(r.code, r.message); // a timeout or a busy worker says nothing about the value: nothing is written
    }
    const write = known;
    if (Object.keys(errors).length > 0 || write.length === 0) return { errors };
    const storage = this.deps.storage(s.m);
    const stored = storage.getInternal(SETTINGS_KEY);
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(isMap(stored) ? stored : {})) if (k !== '__proto__') Object.defineProperty(next, k, { value: v, enumerable: true, writable: true, configurable: true });
    for (const k of write) {
      if (unset.has(k)) delete (next as Record<string, unknown>)[k];
      else Object.defineProperty(next, k, { value: patch[k], enumerable: true, writable: true, configurable: true });
    }
    try {
      storage.setInternal(SETTINGS_KEY, next);
      this.clearLost(s, storage, write); // an unset key counts as saved too
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      if (code === 'too_large') throw coded('too_large', 'settings were not saved: the plugin storage quota is full');
      if (code === 'unavailable') throw coded('unavailable', 'settings were not saved: storage is not writable');
      throw e;
    }
    for (const k of write) { s.verified.add(k); s.warned.delete(k); s.emit?.('settings.changed', { key: k }); }
    return { errors };
  }

  /** Host-internal (the form's Play): the plugin's main page hears the form as it stands. Nothing is stored. False when the plugin is not running. */
  previewSetting(pluginId: string, key: string, values: Record<string, unknown>): boolean {
    const s = this.plugins.get(pluginId);
    if (!s?.emit) return false;
    s.emit('settings.preview', { key, values });
    return true;
  }

  // ---- status items ------------------------------------------------------------------------------------------------
  /** Plugin call: sets one of the plugin's declared status items. */
  setStatus(pluginId: string, p: { id: string; text: string; tooltip?: string; command?: string }): void {
    const s = this.state(pluginId);
    if (!(s.m.contributes.statusItems ?? []).some(i => i.id === p.id)) throw coded('not_found', 'status item');
    if (!isDisplayText(p.text, MAX_STATUS_TEXT)) throw coded('bad_params', `text must be 1-${MAX_STATUS_TEXT} printable characters on one line`);
    if (p.tooltip !== undefined && !isDisplayText(p.tooltip, MAX_TOOLTIP)) throw coded('bad_params', `tooltip must be 1-${MAX_TOOLTIP} printable characters on one line`);
    if (p.command !== undefined && !(s.m.contributes.commands ?? []).some(c => c.id === p.command)) throw coded('not_found', 'command');
    s.status.set(p.id, { text: p.text, ...(p.tooltip !== undefined ? { tooltip: p.tooltip } : {}), ...(p.command !== undefined ? { command: p.command } : {}) });
    for (const fn of [...this.statusFns]) { try { fn(pluginId); } catch { /* a listener must not break the call */ } }
  }

  /** `fn` runs with the plugin id whenever a plugin sets a status item (the top bar shows it). */
  onStatus(fn: (pluginId: string) => void): void { this.statusFns.push(fn); }

  status(pluginId: string): Record<string, StatusValue> {
    return Object.fromEntries([...this.state(pluginId).status].map(([k, v]) => [k, { ...v }]));
  }

  // ---- tile --------------------------------------------------------------------------------------------------------
  /** Tile API v2: validated, cut and throttled by the TileStore (`bad_params` on bad input). */
  setSummary(pluginId: string, p: { title?: string; lines?: string[]; severity?: string; badge?: string }): void {
    const s = this.state(pluginId);
    this.tiles.set(pluginId, p); // throws bad_params before anything is kept
    const sev = p.severity ?? 'normal';
    if (sev === 'alert' && s.reqSev !== 'alert') s.alertAt = this.now(); // only a move into alert: a changed alert text (Intel) keeps the first time
    s.reqSev = sev;
  }

  /**
   * When the plugin last moved into an `alert` summary request (this.now(), Date.now in the host: the host guard's clock), or undefined.
   * Host policy, not tile state: it is read at the request, never from the TileStore's throttled value, and lives in the plugin's state, so a
   * remove or a fresh add (a reload, a reinstall) starts clean. The previous severity starts fresh each run, so a run's first alert always counts
   * as a move (Multi-client's repeat boot failure after a restart, though the TileStore still holds the old alert).
   */
  lastAlertRequestAt(pluginId: string): number | undefined {
    return this.plugins.get(pluginId)?.alertAt;
  }

  /** The plugin was undone (stopped): an alert it requested before, and the severity it last asked for, do not outlive that run. */
  forgetAlertRequest(pluginId: string): void {
    const s = this.plugins.get(pluginId);
    if (s) { s.alertAt = undefined; s.reqSev = undefined; }
  }

  /** An unchanged text is a no-op; a change applies at once when the last one is 2 s old, else the newest waits for the window's end (like tiles). */
  setContext(pluginId: string, text: string): void {
    const s = this.state(pluginId);
    if (!isDisplayText(text, MAX_TILE_CONTEXT)) throw coded('bad_params', `text must be 1-${MAX_TILE_CONTEXT} printable characters on one line`);
    if (text === (s.ctxPending?.text ?? s.context)) return;
    const wait = (s.ctxAt ?? -Infinity) + CONTEXT_WINDOW_MS - Date.now();
    if (s.ctxPending) clearTimeout(s.ctxPending.timer);
    if (wait <= 0) { s.ctxPending = undefined; this.applyContext(pluginId, s, text); return; }
    const timer = setTimeout(() => {
      const cur = this.plugins.get(pluginId);
      if (cur !== s || s.ctxPending?.timer !== timer) return;
      s.ctxPending = undefined;
      this.applyContext(pluginId, s, text);
    }, wait);
    timer.unref();
    s.ctxPending = { text, timer };
  }

  private applyContext(pluginId: string, s: State, text: string): void {
    s.context = text;
    s.ctxAt = Date.now();
    for (const fn of [...this.contextFns]) { try { fn(pluginId); } catch { /* a listener must not break the call */ } }
  }

  /** `fn` runs with the plugin id whenever a plugin sets its tile context (the full view header shows it). */
  onContext(fn: (pluginId: string) => void): void { this.contextFns.push(fn); }

  /** The summary (persisted by the TileStore) with its context; undefined until the plugin sets a summary. */
  tile(pluginId: string): TileValue | undefined {
    const s = this.state(pluginId);
    const t = this.tiles.get(pluginId);
    return t ? { ...t, ...(s.context !== undefined ? { context: s.context } : {}) } : undefined;
  }

  /** Title-bar context text alone (it can be set before a summary). */
  tileContext(pluginId: string): string | undefined { return this.state(pluginId).context; }
}
