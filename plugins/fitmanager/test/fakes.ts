// Fakes of the host namespaces the plugin uses, each with a call recorder, built to refuse what the host refuses:
//  esi.get       resolves { status, body, pages, lastModified, etag, expiresAt, fromCache }, or rejects not_permitted (no scope), unavailable (re-authorisation or cynod down), rate_limited (30-errors pause)
//  dataapi       tools() / call() / status(); failures are RESOLVED { ok:false, reason, ... } except rate_limited and bad_params, which reject
//  files         text only, 1 MiB, extensions json txt csv md xml yaml yml log (no .eft), one dialog per user gesture (the gesture credit lasts 1 s and is used up by the call)
//  clipboard     subscribe() + onChanged (read side); the page copy (execCommand in a click) is `page.copy`, which only works shortly after a click
// Fixtures are read from the source tree (tsc does not copy JSON): see fixture().
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CharacterGroup, CharacterInfo, ClipboardChange, DataApiResult, DataApiTool, ErrorCode, EsiGetParams, EsiResult, ServiceCallContext, ServiceCallParams, ThemeInfo,
} from '@eve-cyno/plugin-api';
import type { ServicesPort } from '../src/host.js';
import type { Clock } from './clock.js';
import type { EngineFit, EsiFitting, ParsedFit } from '../src/engine/types.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');   // build/test/ -> the plugin root
/** A JSON fixture from test/fixtures/<path> (read from the source tree). */
export function fixture<T = any>(path: string): T {   // eslint-disable-line @typescript-eslint/no-explicit-any
  return JSON.parse(readFileSync(join(root, 'test', 'fixtures', path), 'utf8')) as T;
}

export const rejection = (code: ErrorCode, message = 'refused'): Error => Object.assign(new Error(message), { code });

// ---- recorder -------------------------------------------------------------------------------------------------------------------------------

export interface Rec { ns: string; method: string; args: unknown; seq: number }
export interface Recorder {
  readonly calls: Rec[];
  record(ns: string, method: string, args?: unknown): void;
  /** Calls of one namespace (and method), in order. */
  of(ns: string, method?: string): Rec[];
  clear(): void;
}
/** One recorder is shared by every fake of a rig, so a test sees the order of calls across namespaces. Arguments are copied at call time. */
export function recorder(): Recorder {
  const calls: Rec[] = [];
  return {
    calls,
    record(ns, method, args) { calls.push({ ns, method, args: args === undefined ? undefined : structuredClone(args), seq: calls.length }); },
    of: (ns, method) => calls.filter((c) => c.ns === ns && (method === undefined || c.method === method)),
    clear() { calls.length = 0; },
  };
}

// ---- characters -----------------------------------------------------------------------------------------------------------------------------

/** Synthetic roster: made-up ids and names, nothing from a real account. */
export const CHARS: CharacterInfo[] = [
  { id: 9990001, name: 'Fixture Pilot A' }, { id: 9990002, name: 'Fixture Pilot B' }, { id: 9990003, name: 'Fixture Pilot C' },
];

export interface FakeCharacters {
  list(): Promise<CharacterInfo[]>;
  groups(): Promise<CharacterGroup[]>;
  portrait(p: { characterId: number }): Promise<string | null>;
  /** Test control: the granted characters change (a character removed or added). */
  setList(next: CharacterInfo[]): void;
}
/** The granted characters (the host narrows `list()` to the plugin's grant). An absent namespace is `undefined` in the rig, not a fake. */
export function fakeCharacters(initial: CharacterInfo[] = CHARS, rec: Recorder = recorder()): FakeCharacters {
  let chars = structuredClone(initial);
  return {
    async list() { rec.record('characters', 'list'); return structuredClone(chars); },
    async groups() { rec.record('characters', 'groups'); return []; },
    async portrait(p) { rec.record('characters', 'portrait', p); return null; },
    setList(next) { chars = structuredClone(next); },
  };
}

// ---- esi ------------------------------------------------------------------------------------------------------------------------------------

export type EsiStep = { resolve: Partial<EsiResult> & { status: number; body: unknown } } | { reject: ErrorCode; message?: string };
/** A 200 answer. `over` sets lastModified, expiresAt, fromCache, etag, pages. */
export const esiOk = (body: unknown, over: Partial<EsiResult> = {}): EsiStep => ({ resolve: { status: 200, body, ...over } });
/** Any status ESI answered (420, 429, 5xx, 403 ...): the broker resolves these, it does not reject. */
export const esiStatus = (status: number, body: unknown = { error: 'x' }, over: Partial<EsiResult> = {}): EsiStep => ({ resolve: { status, body, ...over } });
export const esiRejects = (code: 'not_permitted' | 'unavailable' | 'rate_limited' | 'timeout' | 'not_found', message?: string): EsiStep => ({ reject: code, message });

export interface FakeEsi {
  get(p: EsiGetParams): Promise<EsiResult>;
  /** Sets what the next calls for one character answer, in order; the last step repeats. Replaces an earlier script. */
  script(characterId: number, ...steps: EsiStep[]): void;
  /** Same script for every character without its own. */
  scriptAll(...steps: EsiStep[]): void;
}
/** `now` stamps nothing; a step without lastModified/expiresAt answers null for both, like a route that sends neither header. */
export function fakeEsi(rec: Recorder = recorder()): FakeEsi {
  const per = new Map<number, EsiStep[]>();
  let all: EsiStep[] = [];
  return {
    script(id, ...steps) { per.set(id, steps); },
    scriptAll(...steps) { all = steps; },
    async get(p) {
      rec.record('esi', 'get', p);
      if (!(typeof p.characterId === 'number' && /^\/[A-Za-z0-9_/]+$/.test(p.path))) throw rejection('bad_params');
      if (p.path !== `/characters/${p.characterId}/fittings`) throw rejection('not_permitted', 'scope not in the manifest');   // the manifest holds read_fittings only
      const steps = per.get(p.characterId) ?? all;
      const step = steps.length > 1 ? steps.shift()! : steps[0];
      if (step === undefined) throw new Error(`fakeEsi: no script for character ${p.characterId}`);
      if ('reject' in step) throw rejection(step.reject, step.message ?? step.reject);
      return { pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false, ...structuredClone(step.resolve) } as EsiResult;
    },
  };
}

// ---- dataapi --------------------------------------------------------------------------------------------------------------------------------

export type DataApiStep = { result: DataApiResult } | { reject: ErrorCode; message?: string };
export const daOk = (result: DataApiResult): DataApiStep => ({ result });
export const daRejects = (code: 'rate_limited' | 'unavailable' | 'bad_params' | 'timeout', message?: string): DataApiStep => ({ reject: code, message });

export interface FakeDataApi {
  tools(): Promise<DataApiTool[]>;
  call(p: { tool: string; arguments: Record<string, unknown> }): Promise<DataApiResult>;
  status(): Promise<{ keyed: boolean }>;
  /** Test control: what the next calls of one tool answer, in order; the last step repeats. Defaults: the ok fixtures of test/fixtures/dataapi. */
  script(tool: string, ...steps: DataApiStep[]): void;
  setKeyed(keyed: boolean): void;
}
export function fakeDataApi(rec: Recorder = recorder()): FakeDataApi {
  const scripts = new Map<string, DataApiStep[]>([
    ['list_fits', [daOk(fixture('dataapi/list_fits.ok.json').result)]],
    ['get_fits', [daOk(fixture('dataapi/get_fits.ok.json').result)]],
  ]);
  let keyed = false;
  return {
    async tools() { rec.record('dataapi', 'tools'); return structuredClone(fixture('dataapi/tools.json').tools as DataApiTool[]); },
    async status() { rec.record('dataapi', 'status'); return { keyed }; },
    setKeyed(k) { keyed = k; },
    script(tool, ...steps) { scripts.set(tool, steps); },
    async call(p) {
      rec.record('dataapi', 'call', p);
      if (!/^[a-z0-9_]{1,64}$/.test(p.tool)) throw rejection('bad_params', 'tool');
      let json: string;
      try { json = JSON.stringify(p.arguments); } catch { throw rejection('bad_params', 'arguments'); }
      if (typeof p.arguments !== 'object' || p.arguments === null || Array.isArray(p.arguments) || json.length > 64 * 1024) throw rejection('bad_params', 'arguments');
      const steps = scripts.get(p.tool);
      if (steps === undefined) return { ok: false, reason: 'not_found', message: 'no such tool' };
      const step = steps.length > 1 ? steps.shift()! : steps[0];
      if ('reject' in step) throw rejection(step.reject, step.message ?? step.reject);
      return structuredClone(step.result);
    },
  };
}

// ---- files ----------------------------------------------------------------------------------------------------------------------------------

const MIB = 1024 * 1024;
const DATA_EXT = ['json', 'txt', 'csv', 'md', 'xml', 'yaml', 'yml', 'log'];
export type OpenStep = string | null | { reject: 'too_large' | 'unavailable' | 'not_permitted' };

export interface FakeFiles {
  openText(p?: { extensions?: string[] }): Promise<string | null>;
  saveText(p: { suggestedName: string; text: string; extensions?: string[] }): Promise<boolean>;
  /** A user click: grants ONE dialog, valid for 1 s of the clock. Runs `fn` and returns its result. Everything the plugin does with files must happen inside a click. */
  click<T>(fn: () => Promise<T> | T): Promise<T>;
  /** Test control: what the next openText answers (a text, null = the user cancelled, or a rejection). */
  queueOpen(...steps: OpenStep[]): void;
  /** Test control: the next saveText answers false (the user cancelled the dialog). */
  cancelNextSave(): void;
  /** Every file written, in order. */
  readonly saved: Array<{ suggestedName: string; text: string }>;
}
export function fakeFiles(clock: Clock, rec: Recorder = recorder()): FakeFiles {
  let credit = false;
  let clickedAt = -Infinity;
  const opens: OpenStep[] = [];
  let cancel = false;
  const saved: Array<{ suggestedName: string; text: string }> = [];
  const gesture = (): void => {
    if (!credit || clock.now() - clickedAt > 1000) throw rejection('not_permitted', 'no user gesture');
    credit = false;
  };
  const exts = (e: string[] | undefined): string[] => {
    const list = e ?? ['txt'];
    if (list.length < 1 || list.length > 4 || list.some((x) => !DATA_EXT.includes(x))) throw rejection('bad_params', 'extensions');
    return list;
  };
  return {
    saved,
    async click(fn) { credit = true; clickedAt = clock.now(); return await fn(); },
    queueOpen(...steps) { opens.push(...steps); },
    cancelNextSave() { cancel = true; },
    async openText(p) {
      rec.record('files', 'openText', p);
      exts(p?.extensions);
      gesture();
      const step = opens.shift();
      if (step === undefined) throw new Error('fakeFiles: nothing queued for openText');
      if (step === null) return null;
      if (typeof step === 'object') throw rejection(step.reject);
      if (Buffer.byteLength(step, 'utf8') > MIB) throw rejection('too_large');
      return step;
    },
    async saveText(p) {
      rec.record('files', 'saveText', { suggestedName: p.suggestedName, bytes: Buffer.byteLength(p.text, 'utf8'), extensions: p.extensions });
      const list = exts(p.extensions);
      const name = p.suggestedName;
      const dot = name.lastIndexOf('.');
      const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
      if (Array.from(name).length < 1 || Array.from(name).length > 64 || /[/\\:*?"<>|]/.test(name) || name.startsWith('.') || /[. ]$/.test(name)) throw rejection('bad_params', 'suggestedName');
      if (ext !== null && !DATA_EXT.includes(ext)) throw rejection('bad_params', 'suggestedName extension');   // so no ".eft"
      void list;
      gesture();
      if (Buffer.byteLength(p.text, 'utf8') > MIB) throw rejection('too_large');
      if (cancel) { cancel = false; return false; }
      saved.push({ suggestedName: ext === null ? `${name}.${list[0]}` : name, text: p.text });
      return true;
    },
  };
}

// ---- clipboard ------------------------------------------------------------------------------------------------------------------------------

export interface FakeClipboard {
  subscribe(): Promise<{ enabled: boolean }>;
  onChanged(handler: (c: ClipboardChange) => void): void;
  /** Test control: the user switched watching on or off for this plugin. */
  setEnabled(on: boolean): void;
  /** Test control: the system clipboard changed to `text`. Delivered only while enabled and at most 16 KiB (UTF-8), like the host. */
  emit(text: string): void;
  /** The page-side copy the plugin uses (hidden textarea + execCommand('copy')): works only within 5 s of a click, else returns false and copies nothing. */
  page: { copy(text: string): boolean };
  /** A user click for `page.copy`. */
  click<T>(fn: () => Promise<T> | T): Promise<T>;
  /** What the page copied, in order. */
  readonly copied: string[];
}
export function fakeClipboard(clock: Clock, rec: Recorder = recorder()): FakeClipboard {
  const handlers: Array<(c: ClipboardChange) => void> = [];
  let enabled = false;
  let clickedAt = -Infinity;
  const copied: string[] = [];
  return {
    copied,
    async subscribe() { rec.record('clipboard', 'subscribe'); return { enabled }; },
    onChanged(h) { handlers.push(h); },
    setEnabled(on) { enabled = on; },
    emit(text) { if (enabled && Buffer.byteLength(text, 'utf8') <= 16 * 1024) for (const h of handlers) h({ text }); },
    page: {
      copy(text) {
        rec.record('clipboard', 'page.copy', { bytes: Buffer.byteLength(text, 'utf8') });
        if (clock.now() - clickedAt > 5000) return false;
        copied.push(text);
        return true;
      },
    },
    async click(fn) { clickedAt = clock.now(); try { return await fn(); } finally { /* activation lasts 5 s of the clock, not the handler */ } },
  };
}

// ---- storage, settings, theme, commands, visibility -----------------------------------------------------------------------------------------

export interface FakeStorage {
  get(p: { key: string }): Promise<unknown>;
  set(p: { key: string; value: unknown }): Promise<true>;
  delete(p: { key: string }): Promise<boolean>;
  keys(): Promise<string[]>;
}
export function fakeStorage(rec: Recorder = recorder()): FakeStorage {
  const m = new Map<string, string>();
  const ok = (k: string): void => { if (!/^[A-Za-z0-9._:-]{1,128}$/.test(k) || k.startsWith('__')) throw rejection('bad_params', 'key'); };
  return {
    async get(p) { rec.record('storage', 'get', p); ok(p.key); const v = m.get(p.key); return v === undefined ? null : JSON.parse(v); },
    async set(p) {
      rec.record('storage', 'set', p); ok(p.key);
      let s: string | undefined;
      try { s = JSON.stringify(p.value); } catch { s = undefined; }
      if (s === undefined) throw rejection('bad_params', 'value');
      if (Buffer.byteLength(s, 'utf8') > MIB) throw rejection('too_large');
      m.set(p.key, s); return true;
    },
    async delete(p) { rec.record('storage', 'delete', p); ok(p.key); return m.delete(p.key); },
    async keys() { return [...m.keys()]; },
  };
}

export const SETTING_DEFAULTS: Record<string, unknown> = { communitySearch: true, autoRefreshEsi: 30 };
export interface FakeSettings {
  get(): Promise<Record<string, unknown>>;
  onChanged(h: (c: { key: string }) => void): void;
  onPreview(h: (p: { key: string; values: Record<string, unknown> }) => void): void;
  /** Test control: the user changed a setting in the host UI. Handlers run after the new value is readable. */
  set(key: string, value: unknown): void;
}
export function fakeSettings(over: Record<string, unknown> = {}, rec: Recorder = recorder()): FakeSettings {
  const values: Record<string, unknown> = { ...SETTING_DEFAULTS, ...over };
  const handlers: Array<(c: { key: string }) => void> = [];
  return {
    async get() { rec.record('settings', 'get'); return structuredClone(values); },
    onChanged(h) { handlers.push(h); },
    onPreview() { /* no x-preview setting in this plugin */ },
    set(key, value) { values[key] = value; for (const h of handlers) h({ key }); },
  };
}

/** The host theme. `motion` is 'off' by default: a card that goes leaves at once (the tests of the dock count cards right after an answer); the motion tests set the level they test. */
export function fakeTheme(scheme: 'dark' | 'light' = 'dark', density: 'normal' | 'compact' = 'normal'): { get(): Promise<ThemeInfo>; onChanged(h: (t: ThemeInfo) => void): void; switchTo(s: 'dark' | 'light', d?: 'normal' | 'compact'): void } {
  const mk = (s: 'dark' | 'light', d: 'normal' | 'compact'): ThemeInfo => ({
    id: 'cyno', name: 'Cyno', scheme: s, density: d, motion: 'off',
    colors: { window: '#000000', background: '#101010', surface: '#181818', raised: '#202020', line: '#303030', text: '#f0f0f0', textMuted: '#b0b0b0', textDim: '#808080', ok: '#40c040', warn: '#e0a000', bad: '#e04040', own: '#d0b040' },
    radius: 4, fonts: { display: 'sans-serif', body: 'sans-serif', mono: 'monospace' },
  });
  let cur = mk(scheme, density);
  const hs: Array<(t: ThemeInfo) => void> = [];
  return { async get() { return structuredClone(cur); }, onChanged(h) { hs.push(h); }, switchTo(s, d = cur.density) { cur = mk(s, d); for (const h of hs) h(structuredClone(cur)); } };
}

export const COMMAND_IDS = ['fm.open', 'fm.import', 'fm.search', 'fm.compare'];
export function fakeCommands(rec: Recorder = recorder()): { execute(p: { id: string }): Promise<true>; onCommand(h: (c: { id: string }) => void): void; run(id: string): void } {
  const hs: Array<(c: { id: string }) => void> = [];
  return {
    async execute(p) { rec.record('commands', 'execute', p); if (!COMMAND_IDS.includes(p.id)) throw rejection('not_found'); setImmediate(() => hs.forEach((h) => h({ id: p.id }))); return true; },
    onCommand(h) { hs.push(h); },
    run(id) { hs.forEach((h) => h({ id })); },
  };
}

export interface FakeVisibility { state(): 'visible' | 'hidden'; onChange(fn: (s: 'visible' | 'hidden') => void): void; onFocus(fn: () => void): void; set(s: 'visible' | 'hidden'): void; focus(): void }
/** document.visibilityState and its event, as the adapters see them. */
export function fakeVisibility(initial: 'visible' | 'hidden' = 'visible'): FakeVisibility {
  let s = initial;
  const hs: Array<(s: 'visible' | 'hidden') => void> = [];
  const fs: Array<() => void> = [];
  return { state: () => s, onChange: (fn) => { hs.push(fn); }, onFocus: (fn) => { fs.push(fn); }, set(next) { s = next; hs.forEach((h) => h(next)); }, focus() { fs.forEach((f) => f()); } };
}

// ---- a small engine stub ----------------------------------------------------------------------------------------------------------------------
// Not the full fake engine: just enough for the adapter and export tests. fromEsi maps ESI flags to slot groups; hash is a readable canonical text.

const GROUP_OF: Array<[RegExp, EngineFit['modules'][number]['group']]> = [[/^HiSlot/, 'high'], [/^MedSlot/, 'mid'], [/^LoSlot/, 'low'], [/^RigSlot/, 'rig'], [/^SubSystemSlot/, 'subsystem']];

export interface StubEngine {
  fromEsi(f: EsiFitting): Promise<{ fit: EngineFit; name: string; description: string; unmapped: Array<{ typeId: number; flag: string }>; hash: string; hashVersion: number; designKey: string }>;
  hash(fit: EngineFit): Promise<{ hash: string; hashVersion: number; designKey: string }>;
  render(fit: EngineFit, name: string): Promise<string>;
  parse(text: string): Promise<{ fits: ParsedFit[] }>;
}
export function stubEngine(rec: Recorder = recorder(), renderOverride?: (fit: EngineFit, name: string) => string): StubEngine {
  const hash = (fit: EngineFit): string =>
    `stub:${fit.hullTypeId}:${fit.modules.map((m) => `${m.group}${m.typeId}`).sort().join(',')}:${fit.drones.map((d) => `${d.typeId}x${d.quantity}`).sort().join(',')}:${fit.cargo.map((c) => `${c.typeId}x${c.quantity}`).sort().join(',')}`;
  return {
    async fromEsi(f) {
      rec.record('engine', 'fromEsi', { fitting_id: f.fitting_id });
      const fit: EngineFit = { hullTypeId: f.ship_type_id, modules: [], drones: [], cargo: [], implants: [] };
      const unmapped: Array<{ typeId: number; flag: string }> = [];
      for (const it of f.items) {
        const g = GROUP_OF.find(([re]) => re.test(it.flag));
        if (g) fit.modules.push({ group: g[1], index: Number(/\d+$/.exec(it.flag)?.[0] ?? 0), typeId: it.type_id, state: 'online' });
        else if (it.flag === 'DroneBay') fit.drones.push({ typeId: it.type_id, quantity: it.quantity, active: 0 });
        else if (it.flag === 'Cargo') fit.cargo.push({ typeId: it.type_id, quantity: it.quantity });
        else unmapped.push({ typeId: it.type_id, flag: it.flag });
      }
      return { fit, name: f.name, description: f.description, unmapped, hash: hash(fit), hashVersion: 0, designKey: `esi:${hash(fit)}` };
    },
    async hash(fit) { rec.record('engine', 'hash'); return { hash: hash(fit), hashVersion: 0, designKey: `esi:${hash(fit)}` }; },
    async render(fit, name) {
      rec.record('engine', 'render', { name });
      if (renderOverride) return renderOverride(fit, name);
      const lines = [`[Hull ${fit.hullTypeId}, ${name}]`, ...fit.modules.map((m) => `Item ${m.typeId}`), '', ...fit.drones.map((d) => `Drone ${d.typeId} x${d.quantity}`)];
      return `${lines.join('\n')}\n`;
    },
    async parse() { throw new Error('stubEngine: parse is not used here'); },
  };
}

// ---- services -----------------------------------------------------------------------------------------------------------------

type Handler = (params: unknown, consumer: string, ctx: ServiceCallContext) => unknown | Promise<unknown>;
export interface FakeServices extends ServicesPort {
  /** Every `handle` registration, in order. */
  readonly registrations: Array<{ iface: string; method: string }>;
  /** Every run of a registered handler (the host calling in). 24.6: zero without AI Chat. */
  readonly invocations: Array<{ iface: string; method: string; consumer: string }>;
  /** Every `call` the page made. 24.6: zero without AI Chat. */
  readonly calls: ServiceCallParams[];
  /** How many times the page asked which interfaces are listed (a host call). 24.6: zero without AI Chat. */
  availableCalls: number;
  /** Plays the host: runs the handler registered for the interface and method as a call from `consumer`. A missing handler rejects not_found. */
  invoke(iface: string, method: string, params?: unknown, consumer?: string, ctx?: Omit<ServiceCallContext, 'canSendOut' | 'egress'> & Partial<ServiceCallContext>): Promise<unknown>;
  /** The interfaces `capabilities().services` lists. */
  readonly listed: Record<string, string>;
}
/** A services namespace for the page. `aichat`: AI Chat is installed and consented (listed; its methods answer through the function, default `{}`). Default: no AI Chat. */
export function fakeServices(o: { aichat?: boolean | ((method: string, params: unknown) => unknown) } = {}): FakeServices {
  const handlers = new Map<string, Handler>();
  const registrations: FakeServices['registrations'] = []; const invocations: FakeServices['invocations'] = []; const calls: ServiceCallParams[] = [];
  const answer = typeof o.aichat === 'function' ? o.aichat : (): unknown => ({});
  const listed: Record<string, string> = o.aichat ? { 'evecyno.aichat': '1.0.0' } : {};
  const fake: FakeServices = {
    present: true, availableCalls: 0, registrations, invocations, calls, listed,
    handle(iface, method, handler) { registrations.push({ iface, method }); handlers.set(`${iface}/${method}`, handler); },
    async call(p) {
      calls.push(p);
      if (!o.aichat || p.interface !== 'evecyno.aichat') throw rejection('not_permitted', 'no consent');
      return answer(p.method, p.params);
    },
    available: async () => { fake.availableCalls++; return { ...listed }; },
    async invoke(iface, method, params = {}, consumer = 'dev.evecyno.aichat', ctx = { characterIds: [], builtIn: true, firstParty: false }) {
      const h = handlers.get(`${iface}/${method}`);
      if (!h) throw rejection('not_found', 'no handler');
      invocations.push({ iface, method, consumer });
      // 1.33.0 fields: the closed default, as the host's fail-closed EGRESS_ALL (a consumer that can send data out by every path).
      return h(params, consumer, { canSendOut: true, egress: ['account', 'ai', 'network', 'provides', 'services'], ...ctx });
    },
  };
  return fake;
}
