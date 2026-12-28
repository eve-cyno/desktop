// Rig for the FM-* scenarios: the real app and the real shell on the fake DOM, every host namespace a fake, synthetic events.
// It builds on test/gui/shellrig.ts (shared storage, seed, rows, until) and test/fakes.ts; it adds what an end-to-end walk needs on top of them:
//   - every namespace the plugin may use (characters, esi, dataapi, files, clipboard, storage, settings, commands, theme) with the recorder shared by all of them;
//   - an engine whose state can be killed and revived, over the fake engine;
//   - the AI-off path: the app gets a services port by AppDeps with NO AI Chat behind it: `services` present, never called. The port records every
//     registration, handler run and call; done() fails on any run or call. A trap on globalThis.eveCyno counts any read of `services`, `ai`, `windows`,
//     `overlays`, `hotkeys`, `logs` or `gameEvents` (host.ts is the only file allowed to touch it); the scenarios assert the count stays zero;
//   - step(label): lets the app settle, then scans the whole window for AI text and elements (24.5), so every step of every scenario is scanned.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, type App, type AppDeps } from '../src/app/app.js';
import { registerFitService } from '../src/pages/boot.js';
import { createFakeEngine, type FakeEngine } from '../src/engine/fake.js';
import type { EngineClient, EngineState, EsiFitting } from '../src/engine/types.js';
import { t } from '../src/logic/strings.js';
import type { LibraryStore } from '../src/store/types.js';
import { mount, type ShellView } from '../src/pages/shell-view.js';
import { createIdbStore } from '../src/store/idb.js';
import { manualClock, type ManualClock } from './clock.js';
import { makeDom, type FakeDocument, type FakeNode } from './fakedom.js';
import { drawnOffBoards, type BoardFacts } from './boards.js';
import { CHARS, esiOk, fakeCharacters, fakeClipboard, fakeCommands, fakeDataApi, fakeEsi, fakeFiles, fakeServices, fakeSettings, fakeTheme, fakeVisibility, fixture, recorder, type FakeServices } from './fakes.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { shared, type Shared } from './gui/shellrig.js';

export { shared, type Shared };
export const asDoc = (d: unknown): Document => d as Document;
export const asEl = (n: unknown): HTMLElement => n as HTMLElement;

// ---- the AI-off path ------------------------------------------------------------------------------------------------------------------------

const FORBIDDEN_NAMESPACES = ['services', 'ai', 'windows', 'overlays', 'hotkeys', 'logs', 'gameEvents'];
/** Installs a trap as globalThis.eveCyno that holds the fakes' namespaces only; reading a forbidden namespace is counted. Returns the counter and the uninstall. */
export function trapHost(): { reads: string[]; restore(): void } {
  const g = globalThis as unknown as { eveCyno?: unknown };
  const before = g.eveCyno;
  const reads: string[] = [];
  g.eveCyno = new Proxy({}, { get: (_t, p) => { if (typeof p === 'string' && FORBIDDEN_NAMESPACES.includes(p)) reads.push(p); return undefined; } });
  return { reads, restore: () => { if (before === undefined) delete g.eveCyno; else g.eveCyno = before; } };
}

// ---- the no-AI scan (24.5, 14.1) ----------------------------------------------------------------------------------------------------------------

/** Words that must not be on any screen without AI Chat. "Ask" stands for the Ask field (AQ-*), "Dock" for DK-*. Case matters: "AI" is not "air". */
const AI_WORDS = /\b(AI|A\.I\.|Claude|Anthropic|AI Chat|assistant|Ask|Dock)\b/;
const AI_CLASSES = /^fm-(dock|dkg|ask)|^fm-(dock|dkg|dk|ask|aq|share)(-|$)|^fm-swl?$/;       // fm-sw, fm-swl: only the share switch uses them
/** Sharing, dock and ask phrases not already caught by AI_WORDS. Banned whenever AI Chat is absent, for good. */
const L7_TEXTS: readonly string[] = [
  'Stop sharing', 'Share until Fit manager closes', 'Checking the proposal', 'Accept as draft', 'No proposals', 'Older proposals were removed',
  'Out of date: the fit it was based on changed', 'Keep open', 'Go on without an answer', 'Select fits in the library, or open one, to ask about them', 'in the dock',
];
const L7_WORDS = /\bProposals?\b/;
const L7_DATA = /share|proposal/i;
/** The one allowed sentence part: the host page name in the search states fm.sr.4, fm.sr.6 and fm.sr.7. The enclosing text must be exactly one of those three texts. */
const HOST_PAGE = 'Settings > AI';
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function allowedSentences(): RegExp[] {
  return [
    new RegExp(`^${escapeRe(t('fm.sr.4', { seconds: '@@' })).replace('@@', '\\d+')}$`),
    new RegExp(`^${escapeRe(t('fm.sr.6'))}$`),
    new RegExp(`^${escapeRe(t('fm.sr.7'))}$`),
  ];
}
/** The texts on screen that name the host page "Settings > AI" (only the search states fm.sr.4, fm.sr.6 and fm.sr.7 may). */
export function settingsAiTexts(root: FakeNode): string[] {
  const out: string[] = [];
  const walk = (n: FakeNode): void => { for (const c of n.childNodes) { if (c.nodeType === 3) { if (c.data.includes(HOST_PAGE)) out.push(c.data.trim()); } else walk(c); } };
  walk(root);
  return out;
}
/** Everything a person or a screen reader can meet in the window: text, accessible names, placeholders, tooltips, classes, ids, data attributes. */
export function scanNoAi(root: FakeNode): string[] {
  const bad: string[] = [];
  const allow = allowedSentences();
  const check = (what: string, text: string): void => {
    if (text.includes(HOST_PAGE)) {
      if (!allow.some((re) => re.test(text.trim()))) bad.push(`${what}: "${HOST_PAGE}" outside SR-4, SR-6, SR-7: ${text.slice(0, 60)}`);
      text = text.split(HOST_PAGE).join('');
    }
    const m = AI_WORDS.exec(text);
    if (m) bad.push(`${what}: ${m[0]} in "${text.slice(0, 60)}"`);
    const w = L7_WORDS.exec(text);
    if (w) bad.push(`${what}: ${w[0]} in "${text.slice(0, 60)}"`);
    const p = L7_TEXTS.find((x) => text.includes(x));
    if (p !== undefined) bad.push(`${what}: "${p}" in "${text.slice(0, 60)}"`);
  };
  const walk = (n: FakeNode): void => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { check('text', c.data); continue; }
      for (const a of ['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'aria-roledescription']) { const v = c.getAttribute(a); if (v !== null) check(a, v); }
      for (const cls of c.classNames()) if (AI_CLASSES.test(cls)) bad.push(`class ${cls}`);
      for (const [k, v] of c.attrs) if (k.startsWith('data-') && (/ask|dock|\bai\b|claude/i.test(`${k}=${v}`) || L7_DATA.test(`${k}=${v}`))) bad.push(`${k}=${v}`);
      walk(c);
    }
  };
  walk(root);
  return bad;
}

// ---- the engine with a switch -----------------------------------------------------------------------------------------------------------------

export interface SwitchEngine extends FakeEngine {
  /** The engine process stopped; evaluate and validate answer `unavailable` until revive(). */
  kill(): void;
  /** What Try again (info()) finds: the engine is back. */
  revive(): void;
  /** Starting or absent, for the scans: the state the page is told about. */
  setState(s: EngineState): void;
  infos(): number;
}
export function switchEngine(release = false): SwitchEngine {
  const base = createFakeEngine();
  let state: EngineState = 'ready'; let alive = true; let infos = 0;
  const fns = new Set<(s: EngineState) => void>();
  const set = (s: EngineState): void => { if (s === state) return; state = s; for (const f of [...fns]) f(s); };
  const down = (): never => { throw Object.assign(new Error('the engine stopped'), { code: 'unavailable' }); };
  const wrapped: SwitchEngine = {
    ...base,
    state: () => state,
    // A release build runs the real engine, whose meta says demo: false (its demo notices exist in a development build only).
    ...(release ? { meta: () => { const m = base.meta(); return m === null ? null : { ...m, demo: false }; } } : {}),
    onState: (fn) => { fns.add(fn); return () => { fns.delete(fn); }; },
    info: async () => { infos++; if (!alive) { set('stopped'); return down(); } set('ready'); return base.info(); },
    evaluate: async (fit, skills, options, p) => (alive ? base.evaluate(fit, skills, options, p) : down()),
    validate: async (fit, skills, p) => (alive ? base.validate(fit, skills, p) : down()),
    kill() { alive = false; set('stopped'); },
    revive() { alive = true; },
    setState: (s) => set(s),
    infos: () => infos,
  };
  return wrapped;
}

// ---- the rig ------------------------------------------------------------------------------------------------------------------------------------

export interface FmOpts {
  share?: Shared;
  /** The characters the host grants; [] gives the no-characters state, `null` an absent namespace. Default: the three fixture pilots. */
  granted?: typeof CHARS | null;
  settings?: Record<string, unknown>;
  visible?: 'visible' | 'hidden';
  online?: boolean;
  /** A release build: the engine is not the demo engine, so no Demo flag and no demo status text. Default false (the fake engine of a development build). */
  release?: boolean;
  /** Mount the shell (default). false: the caller mounts. */
  mountShell?: boolean;
  /** Start the app (default). */
  start?: boolean;
  /** The host theme the shell is given. */
  theme?: Parameters<typeof fakeTheme>;
  /** Script ESI before the first read; default: the three-fitting fixture for every character. */
  esi?: 'fixture' | 'none';
  /** The services port the app gets. Default: no AI Chat (24.6), so any handler run or call fails done(). A test with AI Chat passes its own and checks the traffic itself (`allowTraffic`). */
  services?: FakeServices;
  /** The test expects service traffic (it has an AI Chat fake): done() does not fail on it. */
  allowTraffic?: boolean;
  /** The 1.22.0 window port the app gets (default: a fake that records the one listener and fires it on fireClosed()). `null`: an older host, no port. */
  window?: AppDeps['window'] | null;
  /** The store to open instead of the stand-in over the shared fake IndexedDB (the host store over a shared in-memory database). */
  openStore?: () => Promise<LibraryStore>;
}

export async function fmRig(o: FmOpts = {}) {
  const trap = trapHost();
  const sh = o.share ?? shared(); installIdbGlobals();
  const clock: ManualClock = manualClock(); const rec = recorder();
  const engine = switchEngine(o.release ?? false);
  const esi = fakeEsi(rec); const characters = fakeCharacters(o.granted ?? CHARS, rec); const dataapi = fakeDataApi(rec);
  const settings = fakeSettings(o.settings ?? {}, rec); const visibility = fakeVisibility(o.visible ?? 'visible'); const storage = sh.storage;   // shared with a second rig: the remembered page state needs it to outlive the page
  const commands = fakeCommands(rec); const files = fakeFiles(clock, rec); const clipboard = fakeClipboard(clock, rec); const theme = fakeTheme(...(o.theme ?? []));
  const services = o.services ?? fakeServices();
  const closeListeners: Array<() => void> = [];
  const windowPort: AppDeps['window'] = { onClosed: (fn) => { closeListeners.push(fn); } };
  const online = { v: o.online ?? true }; const copied: string[] = []; let n = 0;
  if (o.esi !== 'none') esi.scriptAll(esiOk(fixture('esi/fittings-3.json').body, { lastModified: fixture('esi/fittings-3.json').lastModified }));
  const deps: AppDeps = {
    engine: engine as EngineClient,
    async openStore() { if (o.openStore) return o.openStore(); const s = createIdbStore({ idb: sh.idb.factory, files: sh.sf, engine, now: () => new Date(clock.now()).toISOString() }); await s.open(); return s; },
    ...(o.granted === null ? {} : { characters }), esi, dataapi, files, clipboard, storage, settings, commands, visibility, clock, services, ...(o.window === null ? {} : { window: o.window ?? windowPort }),
    online: () => online.v, copy: (text) => { copied.push(text); return true; }, now: () => new Date(clock.now()), newId: () => `id-${++n}`,
  };
  const app: App = createApp(deps);
  // the page boot registers the evecyno.fit handlers on the port (registering is not a call); the rig does the same, so a handler run or a call without AI Chat is visible to done()
  registerFitService({ port: services, ready: app.assist().whenReady().then(() => app.assist()), clock });
  const { doc, root } = makeDom();
  const scans: string[] = [];
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) { await clock.advance(60); await app.settled(); await clock.flush(); }
  };
  const step = async (label: string): Promise<void> => {
    await settle();
    const bad = scanNoAi(root);
    if (bad.length > 0) throw new Error(`no-AI scan failed at "${label}": ${bad.join('; ')}`);
    scans.push(label);
  };
  let view: ShellView | null = null;
  if (o.mountShell !== false) view = mount(asDoc(doc), asEl(root), app, { clock, copyText: (text) => { copied.push(text); return true; }, theme });
  if (o.start !== false) { await app.start(); await settle(); }
  return {
    app, view, doc: doc as FakeDocument, root, engine, esi, characters, dataapi, settings, visibility, storage, commands, files, clipboard, theme, clock, rec, online, copied,
    share: sh, scans, settle, step, hostReads: trap.reads, services, closeListeners,
    /** The user closed the window: every listener the app registered runs (the host fires it again after each reopen and close). */
    fireClosed: (): void => { for (const f of closeListeners) f(); },
    /** Ends the rig. 24.6: the page must never have reached for the AI namespaces (or windows, overlays, hotkeys, logs, game events): this throws when it did. */
    done: () => {
      app.stop(); trap.restore();
      if (trap.reads.length > 0) throw new Error(`the page read forbidden host namespaces: ${trap.reads.join(', ')}`);
      if (o.allowTraffic !== true && (services.invocations.length > 0 || services.calls.length > 0 || services.availableCalls > 1)) {
        throw new Error(`24.6: the page ran ${services.invocations.length} service handler(s), made ${services.calls.length} service call(s) and ${services.availableCalls} capabilities read(s) (at most one, after the first gesture) without AI Chat`);
      }
    },
  };
}
export type FmRig = Awaited<ReturnType<typeof fmRig>>;

/** A doctrine file text: `n` distinct Rifter fits named Doctrine 01 ... */
export function doctrineText(n: number): string {
  const parts: string[] = [];
  for (let i = 1; i <= n; i++) parts.push(['[Rifter, ' + `Doctrine ${String(i).padStart(2, '0')}]`, 'Gyrostabilizer II', '', '1MN Afterburner II', '', i % 2 === 0 ? '200mm AutoCannon II, Barrage S' : '280mm Howitzer Artillery II', '', '', ''].join('\n'));
  return parts.join('\n\n');
}

// ---- small queries and gestures the scenarios share ---------------------------------------------------------------------------------------------
import { byClass, byName, byRole } from './fakedom.js';
export { byClass, byName, byRole };
/** The one button with this accessible name (fails when there are none or several). */
export function btn(root: FakeNode, name: string | RegExp): FakeNode {
  const b = byName(root, name).filter((n) => n.tagName === 'button');
  if (b.length !== 1) throw new Error(`expected one button "${String(name)}", found ${b.length}`);
  return b[0]!;
}
export const type = (n: FakeNode, v: string): void => { n.value = v; n.dispatch('input'); };
export const dialogOf = (root: FakeNode): FakeNode | undefined => byRole(root, 'dialog')[0];
export const treeItems = (root: FakeNode): FakeNode[] => byRole(root, 'treeitem');
export const nameOfRow = (n: FakeNode): string => byClass(n, 'fm-nm')[0]?.textContent ?? '';
/** A tree row by its visible name (exact string or pattern); exactly one must match. */
export function row(root: FakeNode, label: string | RegExp): FakeNode {
  const m = treeItems(root).filter((n) => (typeof label === 'string' ? nameOfRow(n) === label : label.test(nameOfRow(n))));
  if (m.length !== 1) throw new Error(`expected one tree row "${String(label)}", found ${m.length}: ${treeItems(root).map(nameOfRow).join(' | ')}`);
  return m[0]!;
}
export const centre = (root: FakeNode): FakeNode => byClass(root, 'fm-main')[0]!.children[1]!;
export const searchBox = (root: FakeNode): FakeNode => root.querySelector('input[type="search"]')!;

/** Everything drawn that is not on a board, except what the host theme writes on purpose (custom properties and color-scheme on the document element, the default density). */
export const offBoards = (facts: BoardFacts): string[] =>
  drawnOffBoards(facts).filter((x) => !(x === 'data-density="normal"' || x === 'style color-scheme' || /^style --fm-(window|bg|surface|raised|line|text|text-muted|text-dim|ok|warn|bad|own|radius|font-display|font-body|font-mono)$/.test(x)));

const here = join(dirname(fileURLToPath(import.meta.url)), '..', '..');   // build/test/ -> the plugin root
/** An EFT fixture from test/fixtures/eft (read from the source tree). */
export const eftFixture = (name: string): string => readFileSync(join(here, 'test', 'fixtures', 'eft', name), 'utf8');

/** Imports the texts into Local through the app (the same calls the dialog makes). */
export async function seedLocal(x: Pick<FmRig, 'app' | 'settle'>, ...texts: string[]): Promise<void> {
  for (const text of texts) { await x.app.importOpen(); await x.app.importRead(text); await x.app.importRun({ kind: 'local' }); }
  await x.settle();
}
export const FIT_A = ['[Rifter, Alpha Rifter]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
export const FIT_B = ['[Rifter, Bravo Rifter]', 'Small Armor Repairer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
export const FIT_C = ['[Rifter, Charlie Rifter]', 'Gyrostabilizer II', '', 'Stasis Webifier II', '', '280mm Howitzer Artillery II', '', '', ''].join('\n');

/** One ESI fitting answer built from EFT through the engine (the ids of test/fixtures/esi are not known to the fake engine's type table). */
export async function esiFitting(engine: EngineClient, id: number, eft: string): Promise<EsiFitting> {
  const p = (await engine.parse(eft)).fits[0]!;
  const e = await engine.toEsi(p.fit, p.name, '');
  return { fitting_id: id, ...(e.body as object) } as EsiFitting;
}

/** A get_fits answer for one community fit whose EFT the fake engine resolves. */
export function communityCopy(fitId: string, eft: string, over: { name?: string; author?: string; license?: string; source?: string; url?: string } = {}) {
  const x = { source: over.source ?? 'Fixture Workbench', source_url: over.url ?? `https://example.invalid/workbench/${fitId}`, author: over.author ?? 'Fixture Author One', license: over.license ?? 'Test License 1.0' };
  return { ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: fitId, ship_name: 'Rifter', name: over.name ?? 'Synthetic Gila Alpha', tags: ['pve'], source: 'workbench', source_url: x.source_url, author: x.author, license: x.license, eft, attribution: x }] }, attribution: [] } as never;
}
export { until } from './gui/shellrig.js';   // waits by real time, not by a count of loop turns
