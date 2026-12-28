// Node-only self-test of the bundled plugins' asks: node dist/selftest-bundled-grants.js
// A host namespace (`eveCyno.<ns>`) reaches a plugin only when its manifest asks for the permission that grants it (namespaces.ts, grantedNamespaces). A bundled plugin
// whose source calls a namespace its shipped plugin.json does not request gets `undefined` at run time (the Fit manager shipped without `permissions.fit` and ran on
// no engine). This test reads every plugins/<name>/plugin.json and the plugin's own source (src/ and static/, not tests or the build), finds the namespaces the source reads
// off the host object and fails when one is not in the set the host would expose for that manifest (a built-in plugin: namespacesFor with builtIn on).
// The namespace list comes from the preload's own table (preload-plugin.ts, NAMESPACES), the permission mapping from namespaces.ts: neither is copied here.
// No output line names an absolute path.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseManifest } from './manifest';
import type { ManifestV1 } from './manifest';
import { GrantStore, allowGrant, ensureGrant, isEmpty, requested, withItems } from './grants';
import type { Answer, Granted, PermissionPrompter, Providers } from './grants';
import { optionalOf } from './optional';
import { FIRST_PARTY_ALLOWLIST } from './firstpartyallow';
import { IMPLEMENTED, namespacesFor } from './namespaces';
import { ServiceBroker } from './services';
import { productPromptView } from './prompts';
import type { PromptView } from '../shared/hostui';
import { NAMES_FACT, SAVED_CLAUSE_LEAD, permLines } from './permtext';
import { privacyPlugin } from './privacy';
import { plannedScopes, vaultGrants } from './vaultservice';
import { selftest } from './selfcheck';

const suite = selftest('bundled-grants');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const repo = path.resolve(__dirname, '..', '..');

/** The namespaces the preload can expose: the keys of its NAMESPACES table. `test` is a fixture namespace of test builds; no bundled plugin may use it. */
function preloadNamespaces(preloadSource: string): string[] {
  const start = preloadSource.indexOf('const NAMESPACES');
  const end = preloadSource.indexOf('const nsArg', start);
  if (start < 0 || end < 0) return [];
  return [...preloadSource.slice(start, end).matchAll(/^ {2}(\w+): \{ methods:/gm)].map(m => m[1]);
}

/** Source files of one plugin: src/ and static/, without tests, the build output, node_modules and the design boards. */
function sources(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!['node_modules', 'build', 'dist', 'test', 'design'].includes(e.name)) walk(p); }
      else if (/\.(ts|js|mjs|html)$/.test(e.name)) out.push(p);
    }
  };
  for (const sub of ['src', 'static']) if (fs.existsSync(path.join(dir, sub))) walk(path.join(dir, sub));
  return out;
}

/**
 * Namespaces a source text reads off the host object. The host object is `eveCyno`, `api()`/`hostApi()`, the names the plugins give it (`eve`, `h`, `api`) and any
 * identifier assigned or defaulted from `api()` or `globalThis.eveCyno` in the same file. Reads seen: `R.ns`, `R['ns']`, a typed probe `(R as unknown as { a?: unknown; b?: unknown })`
 * (every key) and a destructuring `const { ns, other: x } = R`. Comments are dropped in one pass that keeps string literals whole, so `'a // b'` hides nothing and `'image/*'` opens no comment.
 */
function usedNamespaces(text: string, known: readonly string[]): string[] {
  const s = text.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, m => (m[0] === '/' ? ' ' : m));
  const recv = new Set<string>(['eveCyno', 'eve', 'h', 'api', 'api\\(\\)', 'hostApi\\(\\)']);
  for (const m of s.matchAll(/\b(\w+)\s*(?::[^=,)(]+)?=\s*(?:\(?globalThis[^;]*?\.eveCyno|(?:host)?[aA]pi\(\))/g)) recv.add(m[1]);
  const R = [...recv].join('|');
  const N = known.join('|');
  const found = new Set<string>();
  const keys = new RegExp(`(?:^|[,;{])\\s*(${N})\\s*\\??\\s*(?=[:=,;}]|$)`, 'g');
  const addKeys = (body: string): void => { for (const k of body.matchAll(keys)) found.add(k[1]); };
  for (const m of s.matchAll(new RegExp(`\\b(?:${R})\\s*\\)?\\s*\\??\\.\\s*(${N})\\b`, 'g'))) found.add(m[1]);
  for (const m of s.matchAll(new RegExp(`\\b(?:${R})\\s*\\)?\\s*\\??\\.?\\s*\\[\\s*(['"\`])(${N})\\1\\s*\\]`, 'g'))) found.add(m[2]);
  for (const m of s.matchAll(new RegExp(`\\b(?:${R})\\s*\\)?\\s+as\\s+unknown\\s+as\\s+\\{([^}]*)\\}`, 'g'))) addKeys(m[1]);
  for (const m of s.matchAll(new RegExp(`\\{([^}]*)\\}\\s*=\\s*(?:${R})(?![\\w$])`, 'g'))) addKeys(m[1]);
  return [...found];
}

const known = preloadNamespaces(fs.readFileSync(path.join(repo, 'host', 'src', 'preload-plugin.ts'), 'utf8')).filter(n => n !== 'test');
check('BG-table-implemented: every implemented namespace is in the parsed preload table', [...IMPLEMENTED].every(n => known.includes(n)), [...IMPLEMENTED].filter(n => !known.includes(n)).join(','));
check('BG-table: the preload table is read and lists fit, db and dataapi', ['fit', 'db', 'dataapi', 'storage', 'theme'].every(n => known.includes(n)), known.join(','));

// The scanner itself: a probe it must see and a text it must not flag.
check('BG-scan: sees a direct read, an alias, a default and a typed probe',
  usedNamespaces('const x = eveCyno.fit; const e = api(); e.db.query(); function f(h = api()) { h.files; } (api() as unknown as { dataapi?: unknown }).dataapi;', known).sort().join() === 'dataapi,db,files,fit');
check('BG-scan: ignores identifiers that only end in a receiver name (graph.data, fresh.files)', usedNamespaces('const a = graph.data; const b = fresh.files; const c = myapi.db;', known).length === 0);
check('BG-scan: a string literal holding /* does not hide a later read', usedNamespaces("const t = 'image/*'; const u = eveCyno.fit; const v = 'x */';", known).join() === 'fit');
check('BG-scan: a typed probe on any receiver, `(h as unknown as { fit?: unknown }).fit`', usedNamespaces('const f = (h as unknown as { fit?: unknown }).fit;', known).join() === 'fit');
check('BG-scan: a typed probe with two keys finds both', usedNamespaces('(api() as unknown as { db?: unknown; fit?: unknown }).db;', known).sort().join() === 'db,fit');
check('BG-scan: `//` inside a string does not eat the code after it', usedNamespaces("const s = 'a // b'; const y = eveCyno.fit;", known).join() === 'fit');
check('BG-scan: destructuring (plain, renamed, defaulted) and bracket access', usedNamespaces("const { fit } = api(); const { db: d, files = 1 } = eveCyno; api()['dataapi'];", known).sort().join() === 'dataapi,db,files,fit');
check('BG-scan: a destructuring of something else and an object literal are not reads', usedNamespaces('const { fit } = other(); const u = { fit: 1 };', known).length === 0);
check('BG-scan: ignores comments and unrelated members', usedNamespaces('// eveCyno.fit\n/* api().db */ const y = thing.fit; const z = other.files;', known).length === 0);

const pluginsDir = path.join(repo, 'plugins');
// Built-in per plugin: the ids the product package ships under app-resources/plugins/ (extraResources of the builder config), not every folder under plugins/.
// A plugin folder that is not shipped (the Mining Ledger, Intel) is an installed, extended plugin: no `db` or `data` open to it.
const builtInIds = new Set((require(path.join(repo, 'host', 'electron-builder.config.cjs')) as { extraResources?: { to: string }[] }).extraResources
  ?.map(r => /^app-resources\/plugins\/([^/]+)\/$/.exec(r.to)?.[1]).filter((x): x is string => !!x) ?? []);
const names = fs.readdirSync(pluginsDir).filter(n => fs.existsSync(path.join(pluginsDir, n, 'plugin.json'))).sort();
check('BG-plugins: the plugin folders are found', names.length >= 7 && names.includes('fitmanager') && names.includes('assets'), names.join(','));

/**
 * The namespaces the host can expose to a bundled plugin: computed as the host computes them for a built-in plugin (`db` and `data` are open to it), from the required
 * part and every optional item switched on (the source may read what an optional item grants, and checks `permissions.get` for it).
 */
// `exempt`: the first-party verdict (firstpartyallow.ts) of an installed official copy; it reaches chat and data only (decided 2026-11-20), never db.
const reachOf = (m: ManifestV1, builtIn = true, exempt = false): Set<string> => new Set(namespacesFor(withItems(requested(m, builtIn, exempt), optionalOf(m)), IMPLEMENTED, m, builtIn, exempt));
{
  // Optional items: a namespace that only an optional item grants is the plugin's to use while the item is on, so its source may read it.
  const m = parseManifest({ id: 'dev.evecyno.optscan', name: 'Opt Scan', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17' }, main: 'index.html',
    permissions: { characters: 'all', esi: ['esi-skills.read_skills.v1'], optional: { notifications: true, clipboard: ['read'] } } });
  const ns = reachOf(m);
  check('BG-scan-optional: the namespaces of the required part and of every optional item (notifications, clipboard), and permissions', ['esi', 'characters', 'notifications', 'clipboard', 'permissions'].every(n => ns.has(n)), [...ns].join(','));
}

check('BG-miningledger-not-builtin: dev.evecyno.miningledger is not shipped under app-resources/plugins/ (an extended plugin installed from the Marketplace)', !builtInIds.has('dev.evecyno.miningledger') && builtInIds.has('dev.evecyno.assets'), [...builtInIds].sort().join(','));

check('BG-intel-not-builtin: dev.evecyno.intel is not shipped under app-resources/plugins/ (an extended plugin installed from the Marketplace)', !builtInIds.has('dev.evecyno.intel') && builtInIds.has('dev.evecyno.assets'), [...builtInIds].sort().join(','));
{
  // Intel's reach as an installed (builtIn false) first-party plugin: chat and data only through the exemption, never db; without the exemption it has neither.
  const m = parseManifest(JSON.parse(fs.readFileSync(path.join(pluginsDir, 'intel', 'plugin.json'), 'utf8')));
  const exempt = reachOf(m, false, true), plain = reachOf(m, false, false);
  check('BG-intel-reach: not built-in, the first-party exemption gives it chat and data (db stays closed: namespaces N-first-party-not-db covers it)', exempt.has('chat') && exempt.has('data'), [...exempt].join(','));
  check('BG-intel-reach: not built-in and not exempt it gets neither chat nor data', !plain.has('chat') && !plain.has('data') && !plain.has('db'), [...plain].join(','));
}

const usedBy: Record<string, string[]> = {};
for (const name of names) {
  const dir = path.join(pluginsDir, name);
  let allowed: Set<string> | null = null;
  try {
    const m = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')));
    allowed = reachOf(m, builtInIds.has(m.id), !builtInIds.has(m.id) && FIRST_PARTY_ALLOWLIST.has(m.id));
  } catch (e) { check(`BG-${name}: plugin.json parses`, false, String((e as Error).message).slice(0, 200)); continue; }
  const where = new Map<string, string>();
  for (const f of sources(dir)) {
    for (const ns of usedNamespaces(fs.readFileSync(f, 'utf8'), known)) if (!where.has(ns)) where.set(ns, path.relative(dir, f).split(path.sep).join('/'));
  }
  usedBy[name] = [...where.keys()];
  const missing = [...where].filter(([ns]) => !allowed!.has(ns));
  check(`BG-${name}: every host namespace the source uses is granted by its manifest`, missing.length === 0,
    missing.map(([ns, f]) => `${ns} used in ${f} but not requested in plugin.json`).join('; '));
}
// The scanner must not be blind on the plugins that matter most: the Fit manager reads the fit namespace, the Assets plugin the database.
check('BG-sees-fit: the Fit manager source reads the fit namespace', (usedBy.fitmanager ?? []).includes('fit'), (usedBy.fitmanager ?? []).join(','));
check('BG-sees-db: the Assets plugin source reads the db namespace', (usedBy.assets ?? []).includes('db'), (usedBy.assets ?? []).join(','));

{
  // The shipped Assets plugin, as the host treats a built-in plugin (the folder under the bundled root is the whole rule): `db` and `data` are granted to it, its service has a consent label.
  const m = parseManifest(JSON.parse(fs.readFileSync(path.join(pluginsDir, 'assets', 'plugin.json'), 'utf8')));
  const asBuiltIn = new Set(namespacesFor(requested(m, true), IMPLEMENTED, m, true)), asOther = new Set(namespacesFor(requested(m, false), IMPLEMENTED, m, false));
  check('BG-assets-builtin: as a built-in plugin Assets gets db, data and services; as any other plugin it gets no db', asBuiltIn.has('db') && asBuiltIn.has('data') && !asOther.has('db'), [...asBuiltIn].join(','));
  const labels = JSON.parse(fs.readFileSync(path.join(repo, 'host', 'src', 'schemas', 'service-labels.json'), 'utf8')) as Record<string, string>;
  check('BG-assets-service: the assets.owned service of the built-in has a consent label', typeof labels['assets.owned@dev.evecyno.assets'] === 'string' && (m.contributes.services ?? []).some(sv => sv.id === 'assets.owned'));
}

// ---- Fit manager: the two consent labels and the 0.1.0 grant upgrade --------------------------------------------------------------------------------------
const FIT = 'dev.evecyno.fitmanager', AIC = 'dev.evecyno.aichat', IND = 'dev.evecyno.industry';
// The consent wording of each pair (decided 2026-11-11), exact. `{provider}` is the installed provider's name, at every place it stands.
const FIT_LABEL = 'This plugin can ask {provider} to answer a request about the fits you pick, in the background. {provider} sends the request and what it reads to your AI provider.';
const AIC_LABEL = 'This plugin can read your fit library from {provider} and have it compute fits. A character\'s skills, implants and in-game fits are used only after you share that character in {provider}, and only until {provider} closes.';
/**
 * The grants file of a beta 0.1.0 profile, frozen: written by the grant code of tag desktop-v0.1.0 (its GrantStore and ensureGrant, run with the tag's own plugin.json
 * files and the 0.1.0 loader's ask for a bundled built-in, `{ source: 'bundled', builtIn: true }`), byte for byte but for `decidedAt`. ALLOW: the user allowed both prompts
 * as shown (every optional item on). PICKED: the Fit manager allowed for two characters only, with the image server switched off. Never derive these from today's code.
 */
const BETA_ALLOW = '{"version":1,"plugins":{"dev.evecyno.fitmanager":{"pluginId":"dev.evecyno.fitmanager","version":"0.1.0","granted":{"characters":"all","selected":[],"esi":["esi-fittings.read_fittings.v1","esi-skills.read_skills.v1","esi-clones.read_implants.v1","esi-clones.read_clones.v1"],"logs":[],"clipboard":["read"],"network":["https://data.eve-cyno.dev","https://images.evetech.net"],"gameEvents":[],"flags":{"overlays":false,"hotkeys":false,"windowThumbnails":false,"windows":false,"notifications":false,"ai":false,"account":false,"files":true,"fit":true},"storageMB":5,"databaseMB":256,"services":{}},"decidedAt":"2026-11-01T10:00:00.000Z","provides":false,"background":false},"dev.evecyno.aichat":{"pluginId":"dev.evecyno.aichat","version":"0.1.0","granted":{"characters":"none","selected":[],"esi":[],"logs":[],"clipboard":[],"network":["https://data.eve-cyno.dev"],"gameEvents":[],"flags":{"overlays":false,"hotkeys":false,"windowThumbnails":false,"windows":false,"notifications":false,"ai":true,"account":false,"files":false,"fit":false},"storageMB":5,"databaseMB":0,"services":{}},"decidedAt":"2026-11-01T10:00:00.001Z","provides":false,"background":false}}}';
const BETA_PICKED = '{"version":1,"plugins":{"dev.evecyno.fitmanager":{"pluginId":"dev.evecyno.fitmanager","version":"0.1.0","granted":{"characters":"selected","selected":[1,2],"esi":["esi-fittings.read_fittings.v1","esi-skills.read_skills.v1","esi-clones.read_implants.v1","esi-clones.read_clones.v1"],"logs":[],"clipboard":["read"],"network":["https://data.eve-cyno.dev"],"gameEvents":[],"flags":{"overlays":false,"hotkeys":false,"windowThumbnails":false,"windows":false,"notifications":false,"ai":false,"account":false,"files":true,"fit":true},"storageMB":5,"databaseMB":256,"services":{}},"decidedAt":"2026-11-01T10:00:00.002Z","provides":false,"background":false,"narrowed":true,"declined":{"network":["https://images.evetech.net"]}},"dev.evecyno.aichat":{"pluginId":"dev.evecyno.aichat","version":"0.1.0","granted":{"characters":"none","selected":[],"esi":[],"logs":[],"clipboard":[],"network":["https://data.eve-cyno.dev"],"gameEvents":[],"flags":{"overlays":false,"hotkeys":false,"windowThumbnails":false,"windows":false,"notifications":false,"ai":true,"account":false,"files":false,"fit":false},"storageMB":5,"databaseMB":0,"services":{}},"decidedAt":"2026-11-01T10:00:00.003Z","provides":false,"background":false}}}';

// The consent texts of the two newer Assets interfaces.
const STOCK_LABEL = 'This plugin can ask {provider} how many of each item your characters keep, at every place, for the characters it may see. It sees your corporation\'s hangars only after you turn on corporation sharing, a separate switch in {provider}, and only through a character with the Director role.';
const INDUSTRY_LABEL = 'This plugin can ask {provider} for your characters\' blueprints, with their ME, TE and runs, and for their industry jobs, both current and past, for the characters it may see. It sees your corporation\'s blueprints and jobs only after you turn on corporation sharing, a separate switch in {provider}: blueprints through a character with the Director role, jobs through one with the Factory Manager or Director role.';
const J = JSON.stringify;
const same = (a: unknown, b: unknown): boolean => J(a) === J(b);
const AI_WORD = /\bAI\b|claude|anthropic|assistant/i;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-bg-'));
let files = 0;
const betaStore = (text: string): GrantStore => { const f = path.join(tmp, `grants-${files++}.json`); fs.writeFileSync(f, text); const s = new GrantStore(f); s.load(); return s; };
const manifests: Record<string, ManifestV1> = { [FIT]: parseManifest(JSON.parse(fs.readFileSync(path.join(pluginsDir, 'fitmanager', 'plugin.json'), 'utf8'))), [AIC]: parseManifest(JSON.parse(fs.readFileSync(path.join(pluginsDir, 'aichat', 'plugin.json'), 'utf8'))), [IND]: parseManifest(JSON.parse(fs.readFileSync(path.join(pluginsDir, 'industry', 'plugin.json'), 'utf8'))) };
// Fit (saving fittings): the shipped Fit manifest lists esi-fittings.write_fittings.v1 in permissions.optional.esi. The BG-l7 checks below are about the update from 0.1.0
// to the Fit release before it, so they start the Fit manager as that release shipped it (the same manifest without that one optional item); BG-l8 at the end starts the real one.
const WF = 'esi-fittings.write_fittings.v1';
const L8_FIT: ManifestV1 = manifests[FIT];
const withoutWrite = (m: ManifestV1): ManifestV1 => {
  const opt = m.permissions.optional;
  if (opt === undefined) return m;
  return { ...m, permissions: { ...m.permissions, optional: { ...opt, ...(opt.esi === undefined ? {} : { esi: opt.esi.filter(x => x !== WF) }) } } };
};
manifests[FIT] = withoutWrite(L8_FIT);
// The broker as the loader holds it: both built-ins registered as providers at discovery (a provider is known before it has run).
const brokerOf = (ids: string[]): ServiceBroker => {
  const b = new ServiceBroker({ activate: async () => { throw new Error('no page in a selftest'); } });
  for (const id of ids) b.addProvider(manifests[id]);
  return b;
};
// AI Chat also consumes evecyno.industry, so the broker of the BG-l7 cases holds the Industry plugin as well (a provider known before it has run); BG-l7-industry-absent below starts without it.
const BOTH = brokerOf([FIT, AIC, IND]);
const NAMES: Record<string, string> = { [FIT]: manifests[FIT].name, [AIC]: manifests[AIC].name, [IND]: manifests[IND].name };
type Asked = Parameters<PermissionPrompter['ask']>[0];
const prompter = (decision: 'allow' | 'deny'): { asked: Asked[]; p: PermissionPrompter } => {
  const asked: Asked[] = [];
  return { asked, p: { ask: async req => { asked.push(req); return { decision }; } } };
};
const ASK = { source: 'bundled' as const, builtIn: true }; // the loader's askOf for a bundled built-in
// The prompt's view as the product builds it (main.ts: productPrompter), the provider names from the registry's manifests.
const viewOf = (req: Asked): PromptView => productPromptView({ reserve: () => 'p1', manifestOf: id => manifests[id], isViewShown: () => false, colorClass: () => 'c-x' })(req);
const lineText = (v: PromptView): string => [...v.lines, ...v.unchanged].map(l => `${l.title} ${l.detail} ${l.mono.join(' ')}`).join('\n');
const without = (g: Granted, keys: (keyof Granted)[]): Record<string, unknown> => Object.fromEntries(Object.entries(g).filter(([k]) => !keys.includes(k as keyof Granted)));

{
  // BG-*-service-label: each pair's consent text is the ruled wording, keyed by the built-in provider, and the prompt line puts the provider's name in every place.
  const labels = JSON.parse(fs.readFileSync(path.join(repo, 'host', 'src', 'schemas', 'service-labels.json'), 'utf8')) as Record<string, string>;
  check('BG-fit-service-label: evecyno.aichat@dev.evecyno.aichat is the ruled text', labels['evecyno.aichat@dev.evecyno.aichat'] === FIT_LABEL, J(labels['evecyno.aichat@dev.evecyno.aichat']));
  check('BG-aichat-service-label: evecyno.fit@dev.evecyno.fitmanager is the ruled text', labels['evecyno.fit@dev.evecyno.fitmanager'] === AIC_LABEL, J(labels['evecyno.fit@dev.evecyno.fitmanager']));
  check('BG-l7-manifests: the Fit manager consumes evecyno.aichat ^1 and provides evecyno.fit; AI Chat consumes evecyno.fit ^1 and evecyno.industry ^1 and provides evecyno.aichat',
    same(manifests[FIT].permissions.services, { 'evecyno.aichat': '^1' }) && (manifests[FIT].contributes.services ?? []).some(s => s.id === 'evecyno.fit')
      && same(manifests[AIC].permissions.services, { 'evecyno.fit': '^1', 'evecyno.industry': '^1' }) && (manifests[AIC].contributes.services ?? []).some(s => s.id === 'evecyno.aichat'));
  const lineFor = (consumer: string, iface: string): { title: string; detail: string } | undefined => {
    const m = manifests[consumer];
    const g = withItems(requested(m, true), optionalOf(m));
    const providers: Providers = BOTH.providersFor(m);
    const g2: Granted = { ...g, services: { [iface]: { range: '^1', provider: providers[iface]?.pluginId ?? null } } };
    return permLines(g2, { background: false, providers, provides: (m.contributes.services?.length ?? 0) > 0, providerNames: id => NAMES[id] ?? id, characterCount: () => null, wasm: false }).find(l => l.kind === 'services');
  };
  const fitLine = lineFor(FIT, 'evecyno.aichat'), aiLine = lineFor(AIC, 'evecyno.fit');
  check('BG-fit-service-label-line: the Fit manager\'s line names AI Chat in every place and starts with the ruled text',
    fitLine?.title === 'Use a service from AI Chat' && fitLine.detail.startsWith(FIT_LABEL.replaceAll('{provider}', 'AI Chat')) && !fitLine.detail.includes('{provider}'), J(fitLine));
  check('BG-aichat-service-label-line: AI Chat\'s line names the Fit manager in every place and starts with the ruled text',
    aiLine?.title === 'Use a service from Fit manager' && aiLine.detail.startsWith(AIC_LABEL.replaceAll('{provider}', 'Fit manager')) && !aiLine.detail.includes('{provider}'), J(aiLine));
  // The two new Assets interfaces (their wording is fixed), no number in any label, and the prompt line of a synthetic consumer with no way out of its
  // own: the stock line is the label with Assets filled in and nothing appended; a consumer that provides a service adds the one sentence about its users.
  check('BG-assets-stock-label: assets.stock@dev.evecyno.assets is the ruled text', labels['assets.stock@dev.evecyno.assets'] === STOCK_LABEL, J(labels['assets.stock@dev.evecyno.assets']));
  check('BG-assets-stock-label-every-place: the stock label says every place and not the places you tick', STOCK_LABEL.includes('every place') && !STOCK_LABEL.includes('places you tick') && String(labels['assets.stock@dev.evecyno.assets']).includes('every place') && !String(labels['assets.stock@dev.evecyno.assets']).includes('places you tick'), J(labels['assets.stock@dev.evecyno.assets']));
  check('BG-assets-industry-label: assets.industry@dev.evecyno.assets is the ruled text', labels['assets.industry@dev.evecyno.assets'] === INDUSTRY_LABEL, J(labels['assets.industry@dev.evecyno.assets']));
  check('BG-assets-label-digits: no service label holds a digit', Object.values(labels).every(t => !/[0-9]/.test(t)), J(Object.values(labels).filter(t => /[0-9]/.test(t))));
  const ASSETS = 'dev.evecyno.assets';
  const assetsManifest = parseManifest(JSON.parse(fs.readFileSync(path.join(pluginsDir, 'assets', 'plugin.json'), 'utf8')));
  const assetsOnly = new ServiceBroker({ activate: async () => { throw new Error('no page in a selftest'); } });
  assetsOnly.addProvider(assetsManifest);
  const industryConsumer = (iface: string, provides: boolean): ManifestV1 => parseManifest({
    id: 'dev.example.industry', name: 'Industry Example', version: '1.0.0', engines: { 'eve-cyno-api': '^1.17' }, main: 'index.html',
    permissions: { services: { [iface]: '^1' } },
    ...(provides ? { contributes: { services: [{ id: 'test.plan', version: '1.0.0', methods: { get: { params: { type: 'object' }, result: { type: 'object' } } } }] } } : {}),
  });
  const assetsLine = (iface: string, provides: boolean): { title: string; detail: string } | undefined => {
    const m = industryConsumer(iface, provides);
    const providers: Providers = assetsOnly.providersFor(m);
    const g: Granted = { ...withItems(requested(m, false), optionalOf(m)), services: { [iface]: { range: '^1', provider: providers[iface]?.pluginId ?? null } } };
    return permLines(g, { background: false, providers, provides: (m.contributes.services?.length ?? 0) > 0, providerNames: id => id === ASSETS ? assetsManifest.name : id, characterCount: () => null, wasm: false })
      .find(l => l.kind === 'services');
  };
  const stockLine = assetsLine('assets.stock', false), industryLine = assetsLine('assets.industry', true);
  check('BG-assets-stock-label-line: a consumer with no way out of its own gets the stock label with Assets filled in and nothing appended',
    stockLine?.title === 'Use a service from Assets' && stockLine.detail === STOCK_LABEL.replaceAll('{provider}', 'Assets'), J(stockLine));
  check('BG-assets-industry-label-line: a consumer that provides test.plan gets the industry label with Assets filled in and the one sentence about the plugins that use its services',
    industryLine?.title === 'Use a service from Assets' && industryLine.detail === `${INDUSTRY_LABEL.replaceAll('{provider}', 'Assets')} What it learns could reach the plugins that use its services.`, J(industryLine));
}

async function l7Upgrade(): Promise<void> {
  // BG-l7-upgrade: a beta 0.1.0 profile (the frozen grants file) starts the build with the Fit manager's AI services. Each plugin gets one update prompt that asks for its new service only, with no permission
  // reset and nothing wiped. A Deny keeps it running with the services grant unset and the kind revoked (the AI-off path: the broker lists no interface for it); a later
  // start asks nothing; Privacy offers Allow, which grants the service. An Allow in the prompt grants the service at once.
  const pairs: [string, [string, string][]][] = [[FIT, [['evecyno.aichat', AIC]]], [AIC, [['evecyno.fit', FIT], ['evecyno.industry', IND]]]];
  for (const [label, beta] of [['allow', BETA_ALLOW], ['picked', BETA_PICKED]] as const) {
    for (const [id, wants] of pairs) {
      const [iface, provider] = wants[0];
      const expected = Object.fromEntries(wants.map(([i, pr]) => [i, { range: '^1', provider: pr }]));
      const tag = `${label}, ${NAMES[id]}`;
      const m = manifests[id];
      const providers = BOTH.providersFor(m);
      // Deny
      let st = betaStore(beta);
      const old = st.get(id)!;
      const other = J(wants.map(([, pr]) => st.get(pr)));
      let wipes = 0;
      const deny = prompter('deny');
      const g = await ensureGrant(st, deny.p, m, providers, { wipe: () => { wipes++; }, narrow: () => { wipes++; } }, ASK);
      const req = deny.asked[0];
      const rec = st.get(id);
      check(`BG-l7-upgrade-asks-service-only (${tag}): one update prompt, its delta is the new service only, with the installed provider; no reset`,
        deny.asked.length === 1 && req.previous?.version === '0.1.0' && req.reset === false && same(req.delta.services, expected) && isEmpty({ ...req.delta, services: {} })
          && same(req.denyRevokes, ['services']), J(req.delta));
      const v = viewOf(req);
      const svcLine = v.lines[0];
      check(`BG-l7-upgrade-prompt-lines (${tag}): the update shows exactly one new line, the service with its ruled text, and the lead says a Deny keeps the plugin running`,
        v.kind === 'update' && v.lines.length === wants.length && v.lines.every((l, k) => l.kind === 'services' && l.new === true && l.title === `Use a service from ${NAMES[wants[k][1]]}`) && svcLine.kind === 'services'
          && svcLine.detail.startsWith((id === FIT ? FIT_LABEL : AIC_LABEL).replaceAll('{provider}', NAMES[provider])) && v.denyRuns === true && v.unchanged.every(l => l.kind !== 'services'), J(v.lines));
      check(`BG-l7-upgrade-deny-runs (${tag}): Deny keeps the plugin running with the service unset and revoked; nothing wiped or narrowed; the rest of the 0.1.0 grant kept`,
        g !== null && same(g.services, {}) && wipes === 0 && rec?.deniedVersion === undefined && same(rec?.revoked, ['services']) && rec?.version === m.version
          && same(without(rec!.granted, ['services']), without(old.granted, ['services'])) && rec?.narrowed === old.narrowed && same(rec?.declined, old.declined) && J(wants.map(([, pr]) => st.get(pr))) === other, J(rec));
      check(`BG-l7-upgrade-deny-ai-off (${tag}): after the Deny the broker offers the plugin no interface (capabilities().services is empty)`, same(BOTH.available(m, g!), {}), J(BOTH.available(m, g!)));
      const again = prompter('allow');
      const g2 = await ensureGrant(st, again.p, m, providers, undefined, ASK);
      check(`BG-l7-upgrade-deny-restart (${tag}): the next start asks nothing and the service stays unset`, again.asked.length === 0 && g2 !== null && same(g2.services, {}) && same(st.get(id)?.revoked, ['services']));
      const row = privacyPlugin({ id, name: m.name, colorClass: 'c-x', manifest: m, builtIn: true, record: st.get(id), characterName: () => undefined, characterCount: 2, clipboard: { enabled: false, paused: false } })
        .rows.find(r => r.kind === 'services');
      check(`BG-l7-upgrade-privacy-row (${tag}): Privacy shows the service revoked, with Allow`, row?.state === 'revoked' && row.label === 'Services', J(row));
      const later = await allowGrant(st, prompter('allow').p, m, providers, ['services'], undefined, true);
      const g3 = st.get(id)?.granted;
      check(`BG-l7-upgrade-allow-later (${tag}): Allow on Privacy grants the service; the broker offers it`,
        later === 'granted' && same(g3?.services, expected) && st.get(id)?.revoked === undefined && wants.every(([i]) => Object.hasOwn(BOTH.available(m, g3!), i)), J(st.get(id)));
      // Allow in the update prompt
      st = betaStore(beta);
      const allow = prompter('allow');
      const g4 = await ensureGrant(st, allow.p, m, providers, { wipe: () => { wipes++; } }, ASK);
      check(`BG-l7-upgrade-allow (${tag}): Allow grants the service with its provider; nothing revoked, nothing wiped; the broker offers it`,
        allow.asked.length === 1 && g4 !== null && same(g4.services, expected) && st.get(id)?.revoked === undefined && st.get(id)?.deniedVersion === undefined && wipes === 0
          && wants.every(([i]) => Object.hasOwn(BOTH.available(m, g4), i)), J(st.get(id)));
      const granted = privacyPlugin({ id, name: m.name, colorClass: 'c-x', manifest: m, builtIn: true, record: st.get(id), characterName: () => undefined, characterCount: 2, clipboard: { enabled: false, paused: false }, pluginName: pid => NAMES[pid] })
        .rows.find(r => r.kind === 'services');
      check(`BG-l7-upgrade-allow-privacy-row (${tag}): Privacy shows the service allowed, the provider named, with Revoke`,
        granted?.state === 'granted' && granted.revocable && !granted.resets && same([...(granted.values ?? [])].sort(), wants.map(([, pr]) => NAMES[pr]).sort()), J(granted));
    }
  }
  // BG-l7-upgrade-both: ONE frozen 0.1.0 profile, both real manifests started in turn as the loader does. Allow on both prompts: both services granted. Deny on both: both plugins run, services unset.
  for (const decision of ['allow', 'deny'] as const) {
    const st = betaStore(BETA_ALLOW);
    const p = prompter(decision);
    const gs: Record<string, Granted | null> = {};
    for (const id of [FIT, AIC]) gs[id] = await ensureGrant(st, p.p, manifests[id], BOTH.providersFor(manifests[id]), undefined, ASK);
    const granted = decision === 'allow';
    const ok = p.asked.length === 2 && [FIT, AIC].every(id => gs[id] !== null && (granted
      ? Object.keys(gs[id]!.services).length === (id === AIC ? 2 : 1) && st.get(id)?.revoked === undefined
      : same(gs[id]!.services, {}) && same(st.get(id)?.revoked, ['services'])) && st.get(id)?.deniedVersion === undefined);
    check(`BG-l7-upgrade-both (${decision}): one profile, two prompts; ${granted ? 'both services granted' : 'both plugins run with services unset'}`, ok, J([gs[FIT]?.services, gs[AIC]?.services]));
  }
  // BG-l7-no-ai-word: with AI Chat absent (no evecyno.aichat provider), the Fit manager's prompt says nothing about AI; a Deny keeps it running.
  {
    const m = manifests[FIT];
    const providers = brokerOf([FIT]).providersFor(m);
    const st = betaStore(BETA_ALLOW);
    const deny = prompter('deny');
    const g = await ensureGrant(st, deny.p, m, providers, undefined, ASK);
    const v = deny.asked[0] ? viewOf(deny.asked[0]) : undefined;
    const text = v ? lineText(v) : '';
    check('BG-l7-no-ai-word: without AI Chat the Fit manager\'s update lines carry no AI word; the service line names no provider',
      v !== undefined && !AI_WORD.test(text) && v.lines.length === 1 && v.lines[0].title === 'Use a service from a plugin not installed yet' && same(deny.asked[0].denyRevokes, ['services']), text);
    check('BG-l7-no-ai-word-deny-runs: that Deny keeps the Fit manager running with the service unset and revoked', g !== null && same(g.services, {}) && same(st.get(FIT)?.revoked, ['services']), J(st.get(FIT)));
  }
  // BG-l7-provider-later (decided 2026-11-11): the Fit manager's update was allowed while AI Chat was absent (the service granted with no
  // provider); AI Chat appears later. That start asks for the provider; a Deny keeps the Fit manager running with the service unset and revoked (never turned off), and an
  // Allow grants AI Chat.
  for (const decision of ['deny', 'allow'] as const) {
    const m = manifests[FIT];
    const st = betaStore(BETA_ALLOW);
    const first = prompter('allow');
    const g0 = await ensureGrant(st, first.p, m, brokerOf([FIT]).providersFor(m), undefined, ASK);
    const nullOnly = g0 !== null && same(g0.services, { 'evecyno.aichat': { range: '^1', provider: null } });
    const p = prompter(decision);
    const g = await ensureGrant(st, p.p, m, BOTH.providersFor(m), undefined, ASK);
    const req = p.asked[0];
    const rec = st.get(FIT);
    const asked = nullOnly && p.asked.length === 1 && same(req.delta.services, { 'evecyno.aichat': { range: '^1', provider: AIC } }) && isEmpty({ ...req.delta, services: {} })
      && same(req.denyRevokes, ['services']) && viewOf(req).denyRuns === true;
    if (decision === 'deny') {
      check('BG-l7-provider-later-deny-runs: allowed without AI Chat, AI Chat appears: one ask for the provider, whose lead says a Deny keeps the plugin running; the Deny keeps the Fit manager on, service unset and revoked',
        asked && g !== null && same(g.services, {}) && rec?.deniedVersion === undefined && same(rec?.revoked, ['services']) && same(BOTH.available(m, g), {}), J({ g0: g0?.services, rec, asked: p.asked.length }));
      const again = prompter('allow');
      const g2 = await ensureGrant(st, again.p, m, BOTH.providersFor(m), undefined, ASK);
      check('BG-l7-provider-later-deny-restart: the next start asks nothing; the Fit manager runs with the service unset', again.asked.length === 0 && g2 !== null && same(g2.services, {}) && same(st.get(FIT)?.revoked, ['services']));
    } else {
      check('BG-l7-provider-later-allow: allowed without AI Chat, AI Chat appears: Allow grants the service with AI Chat; the broker offers it',
        asked && g !== null && same(g.services, { 'evecyno.aichat': { range: '^1', provider: AIC } }) && rec?.revoked === undefined && rec?.deniedVersion === undefined && Object.hasOwn(BOTH.available(m, g), 'evecyno.aichat'), J(rec));
    }
  }
  // BG-l7-industry-absent (the profile-compatibility rule): a frozen 0.1.0 profile starts the new AI Chat (it also consumes evecyno.industry) while NO plugin provides
  // evecyno.industry (the Industry plugin is not installed). OBSERVED, pinned here: one update prompt (a services-only delta, Deny revokes the services kind), with two new lines (the
  // Fit manager's, and "a plugin not installed yet" for Industry); Allow grants evecyno.fit with its provider and evecyno.industry with provider null (nothing revoked, nothing wiped);
  // Deny keeps AI Chat running with every service unset (the Fit tools go off with it, a cost of the one services switch); the next start asks nothing. When Industry appears later,
  // that start asks once for the provider and an Allow grants it.
  for (const decision of ['allow', 'deny'] as const) {
    const m = manifests[AIC];
    const noInd = brokerOf([FIT, AIC]);
    const st = betaStore(BETA_ALLOW);
    let wipes = 0;
    const p = prompter(decision);
    const g = await ensureGrant(st, p.p, m, noInd.providersFor(m), { wipe: () => { wipes++; }, narrow: () => { wipes++; } }, ASK);
    const req = p.asked[0];
    const v = req === undefined ? undefined : viewOf(req);
    const rec = st.get(AIC);
    const prompt = p.asked.length === 1 && req.previous?.version === '0.1.0' && req.reset === false && isEmpty({ ...req.delta, services: {} })
      && same(req.delta.services, { 'evecyno.fit': { range: '^1', provider: FIT }, 'evecyno.industry': { range: '^1', provider: null } }) && same(req.denyRevokes, ['services'])
      && v !== undefined && v.lines.length === 2 && v.lines[0].title === 'Use a service from Fit manager' && v.lines[1].title === 'Use a service from a plugin not installed yet' && v.denyRuns === true;
    if (decision === 'allow') {
      check('BG-l7-industry-absent-allow: 0.1.0 profile, no Industry provider: one prompt with the Fit line and a not-installed line; Allow grants fit with its provider and industry with provider null; nothing revoked or wiped',
        prompt && g !== null && same(g.services, { 'evecyno.fit': { range: '^1', provider: FIT }, 'evecyno.industry': { range: '^1', provider: null } }) && rec?.revoked === undefined && wipes === 0, J({ asked: p.asked.length, g: g?.services }));
      const later = prompter('allow');
      const g2 = await ensureGrant(st, later.p, m, BOTH.providersFor(m), undefined, ASK);
      check('BG-l7-industry-absent-provider-later: the Industry plugin appears: one ask for the provider alone; Allow grants it, the broker offers both interfaces',
        later.asked.length === 1 && same(later.asked[0].delta.services, { 'evecyno.industry': { range: '^1', provider: IND } }) && g2 !== null && same(g2.services, { 'evecyno.fit': { range: '^1', provider: FIT }, 'evecyno.industry': { range: '^1', provider: IND } })
          && Object.hasOwn(BOTH.available(m, g2), 'evecyno.industry') && Object.hasOwn(BOTH.available(m, g2), 'evecyno.fit'), J({ asked: later.asked.map(a => a.delta.services), g2: g2?.services }));
    } else {
      check('BG-l7-industry-absent-deny: 0.1.0 profile, no Industry provider: the Deny keeps AI Chat running with every service unset and revoked (so Fit tools go off too); nothing wiped; the next start asks nothing',
        prompt && g !== null && same(g.services, {}) && same(rec?.revoked, ['services']) && rec?.deniedVersion === undefined && wipes === 0 && same(noInd.available(m, g), {}), J({ asked: p.asked.length, g: g?.services, rec }));
      const again = prompter('allow');
      const g2 = await ensureGrant(st, again.p, m, noInd.providersFor(m), undefined, ASK);
      check('BG-l7-industry-absent-deny-restart: the next start asks nothing and the services stay unset', again.asked.length === 0 && g2 !== null && same(g2.services, {}));
    }
  }
}

// BG-l8: the real Fit manifest with saving fittings over both frozen 0.1.0 grants files. Its one new item is optional: once the earlier update was allowed, this start asks one
// optional-only question that lists write_fittings with its detail line; Allow and Not now both keep the plugin running. Allow queues no character: the vault reads the scope
// as per character (asked only of a character the user turns saving fittings on for), never as a scope every character is asked for.
const CD6_DETAIL = 'Through ESI. You confirm each save and delete in a host dialog. Only for characters with saving fittings on in Settings > Characters (every character on Everything).';
async function l8Upgrade(): Promise<void> {
  check('BG-l8-manifest: the shipped Fit manifest lists write_fittings in permissions.optional.esi only, never in the required esi list',
    (optionalOf(L8_FIT).esi ?? []).includes(WF) && !(L8_FIT.permissions.esi ?? []).includes(WF) && !(optionalOf(manifests[FIT]).esi ?? []).includes(WF), J(L8_FIT.permissions));
  for (const [label, beta] of [['allow', BETA_ALLOW], ['picked', BETA_PICKED]] as const) {
    for (const decision of ['allow', 'deny'] as const) {
      const tag = `${label}, ${decision}`;
      const st = betaStore(beta);
      const l7 = prompter('allow');
      await ensureGrant(st, l7.p, manifests[FIT], BOTH.providersFor(manifests[FIT]), undefined, ASK);       // the earlier update, allowed
      const p = prompter(decision);
      const g = await ensureGrant(st, p.p, L8_FIT, BOTH.providersFor(L8_FIT), undefined, ASK);
      const req = p.asked[0];
      const v = req === undefined ? undefined : viewOf(req);
      check(`BG-l8-optional-question (${tag}): one optional-only question; its delta is write_fittings alone, offered as an optional item, and its line carries the CD-6 detail`,
        p.asked.length === 1 && req?.optionalOnly === true && same(req.delta.esi, [WF]) && isEmpty({ ...req.delta, esi: [] }) && (req.optional?.esi ?? []).includes(WF)
          && v !== undefined && lineText(v).includes(CD6_DETAIL), J({ asked: p.asked.length, delta: req?.delta, optional: req?.optional, lines: v === undefined ? null : lineText(v) }));
      const rec = st.get(FIT);
      check(`BG-l8-runs (${tag}): the Fit manager keeps running (no denied version); ${decision === 'allow' ? 'write_fittings is granted' : 'write_fittings joins declined'}`,
        g !== null && rec?.deniedVersion === undefined
          && (decision === 'allow' ? g.esi.includes(WF) : !g.esi.includes(WF) && (rec?.declined?.esi ?? []).includes(WF)), J(rec));
      if (g === null) continue;
      const view = vaultGrants([{ pluginId: FIT, granted: { characters: g.characters, selected: g.selected, esi: g.esi } }], () => true,
        () => ({ required: L8_FIT.permissions.esi ?? [], optional: optionalOf(L8_FIT).esi ?? [] }))[0];
      check(`BG-l8-no-queue (${tag}): write_fittings is never a scope every character is asked for (plannedScopes), and once allowed it is per character in the vault's view`,
        !plannedScopes([{ characters: g.characters, esi: g.esi }]).includes(WF) && (decision === 'allow' ? (view?.perCharacter ?? []).includes(WF) : !(view?.esi ?? []).includes(WF)), J(view));
    }
    // A 0.1.0 profile that skips the earlier update: one update prompt for the service and the optional item together; a Deny keeps the plugin running (services revoked, write_fittings declined).
    const st = betaStore(beta);
    const deny = prompter('deny');
    const g = await ensureGrant(st, deny.p, L8_FIT, BOTH.providersFor(L8_FIT), undefined, ASK);
    const req = deny.asked[0];
    const rec = st.get(FIT);
    check(`BG-l8-from-010 (${label}): one prompt offers write_fittings with the service; Deny keeps the Fit manager running, the service revoked and write_fittings declined`,
      deny.asked.length === 1 && (req?.optional?.esi ?? []).includes(WF) && same(req?.denyRevokes, ['services']) && g !== null && rec?.deniedVersion === undefined
        && !g.esi.includes(WF) && (rec?.declined?.esi ?? []).includes(WF) && same(rec?.revoked, ['services']), J({ req: req?.delta, rec }));
  }
}

// The dynamic pre-grant guard. `./pregrant` is loaded at run time, so a missing module fails these checks and not the build.
// A kind is pre-granted only when its own permtext line, drawn from the prompt's whole grant, carries no names fact and no "What it saves can include ..." clause.
type PreGuard = (whole: Granted, ctx: { providers: Providers; provides: boolean }) => string[];
const realGuard: PreGuard | undefined = (() => { try { return (require('./pregrant') as { preGrantable?: PreGuard }).preGrantable; } catch { return undefined; } })();
const C1_KINDS = ['database', 'files', 'fit', 'notifications', 'windows'];
const escRe = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NAMES_CLAUSE = new RegExp(`${escRe(SAVED_CLAUSE_LEAD)}|${escRe(NAMES_FACT.trim().replace(/\.$/, ''))}`);
const guardOf = (m: ManifestV1): ((whole: Granted) => string[]) =>
  whole => (realGuard ?? (() => []))(whole, { providers: BOTH.providersFor(m), provides: (m.contributes.services?.length ?? 0) > 0 });
const lineOf = (m: ManifestV1, whole: Granted, kind: string): { title: string; detail: string } | undefined =>
  permLines(whole, { background: false, providers: BOTH.providersFor(m), provides: (m.contributes.services?.length ?? 0) > 0, providerNames: id => NAMES[id] ?? id, characterCount: () => null, wasm: false }).find(l => l.kind === kind);
const preOf = (r: Asked | undefined): string[] => [...((r as { preGranted?: string[] } | undefined)?.preGranted ?? [])].sort();
const shipped = (name: string): ManifestV1 => parseManifest(JSON.parse(fs.readFileSync(path.join(pluginsDir, name, 'plugin.json'), 'utf8')));

const viewFor = (m: ManifestV1, req: Asked): PromptView => productPromptView({ reserve: () => 'p1', manifestOf: id => (id === m.id ? m : manifests[id]), isViewShown: () => false, colorClass: () => 'c-x' })(req);

async function c1Guard(): Promise<void> {
  check('G3-guard-module: ./pregrant exports preGrantable', typeof realGuard === 'function');
  const ml = shipped('miningledger');
  const wholeOf = (m: ManifestV1): Granted => requested(m, true);
  // Nothing revoked: Mining Ledger sends out, its files line has no clause, so files is pre-granted.
  const open = guardOf(ml)(wholeOf(ml));
  check('G3-mining-ledger-files-pregranted: with nothing revoked the Mining Ledger files line has no clause and files is pre-granted', open.includes('files') && !NAMES_CLAUSE.test(lineOf(ml, wholeOf(ml), 'files')?.detail ?? ''), J(open));
  // network revoked: it cannot send out, the clause "the names of other players" is back, files is asked.
  const revokedWhole = { ...wholeOf(ml), network: [] as string[] };
  const lineRevoked = lineOf(ml, revokedWhole, 'files');
  check('G3-mining-ledger-clause-returns: with network revoked the files line carries the saved clause naming other players', (lineRevoked?.detail ?? '').includes('the names of other players'), J(lineRevoked));
  check('G3-mining-ledger-files-asked: with network revoked the guard does not pre-grant files', !guardOf(ml)(revokedWhole).includes('files'), J(guardOf(ml)(revokedWhole)));
  for (const revoked of [[], ['network']] as const) { // end to end: a record that holds nothing and has taken network back
    const st = betaStore(J({ version: 1, plugins: { [ml.id]: { pluginId: ml.id, version: '0.0.1', granted: JSON.parse(J(requested({ ...ml, permissions: { storage: { quotaMB: 1 } } } as ManifestV1, true))),
      decidedAt: '2026-01-01T00:00:00Z', ...(revoked.length > 0 ? { revoked } : {}) } } }));
    const p = prompter('deny');
    await ensureGrant(st, p.p, ml, BOTH.providersFor(ml), undefined, { ...ASK, preGrantable: guardOf(ml) } as never);
    const q = p.asked[0];
    const v = q === undefined ? undefined : viewFor(ml, q);
    const filesAsked = q?.delta.flags.files === true;
    check(`G3-mining-ledger-ask (revoked ${J(revoked)}): files is ${revoked.length === 0 ? 'pre-granted: out of the delta and the lines' : 'asked: in the delta, preGranted and the lines, with the names clause'}`,
      q !== undefined && (revoked.length === 0
        ? !filesAsked && preOf(q).includes('files') && v !== undefined && !lineText(v).includes('Save and open files you pick')
        : filesAsked && !preOf(q).includes('files') && v !== undefined && lineText(v).includes('the names of other players')), J(q && { files: filesAsked, pre: preOf(q) }));
  }
  // The guard reads the wording from permtext.ts: both clauses are exported, really appear in the lines they guard, and the guard keeps their kinds asked.
  {
    const mcWhole = wholeOf(shipped('multiclient'));
    const winLines = permLines(mcWhole, { background: false, providers: BOTH.providersFor(shipped('multiclient')), provides: false, providerNames: id => id, characterCount: () => null, wasm: false })
      .filter(l => l.kind === 'windows' || l.kind === 'overlays' || l.kind === 'hotkeys' || l.kind === 'windowThumbnails');
    check('G3-clause-constants: permtext exports the clauses and the lines carry them', SAVED_CLAUSE_LEAD.length > 0 && NAMES_FACT.length > 0
      && (lineOf(shipped('multiclient'), mcWhole, 'files')?.detail ?? '').includes(SAVED_CLAUSE_LEAD) && winLines.some(l => l.detail.includes(NAMES_FACT)), J(winLines.map(l => l.detail)));
    check('G3-clause-guard-asks: a windows grant that cannot send out keeps the names kinds asked',
      !guardOf(shipped('multiclient'))({ ...mcWhole, network: [], esi: [] } as Granted).includes('files'));
  }
  // Multiclient's files line carries the clause (it sees character names and cannot send out): files stays asked, notifications is pre-granted (guard kept, option i).
  const mc = shipped('multiclient');
  const mcPre = guardOf(mc)(wholeOf(mc));
  check('G3-multiclient-files-asked: the guard keeps Multiclient\'s files asked and pre-grants notifications', !mcPre.includes('files') && mcPre.includes('notifications')
    && (lineOf(mc, wholeOf(mc), 'files')?.detail ?? '').includes(SAVED_CLAUSE_LEAD), J(mcPre));
  {
    const p = prompter('allow');
    const st = betaStore('{"version":1,"plugins":{}}');
    const g = await ensureGrant(st, p.p, mc, BOTH.providersFor(mc), undefined, { ...ASK, preGrantable: guardOf(mc) } as never);
    const q = p.asked[0];
    check('G3-multiclient-ask: the Multiclient ask keeps files in the delta, drops notifications from it, and the stored grant holds both',
      q?.delta.flags.files === true && q.delta.flags.notifications === false && preOf(q).includes('notifications') && !preOf(q).includes('files') && g?.flags.files === true && g.flags.notifications === true,
      J(q && { files: q.delta.flags.files, notifications: q.delta.flags.notifications, pre: preOf(q) }));
  }
  // Cross-check: over every bundled manifest, a pre-granted kind never has a names fact or a saved clause in its own line (same whole).
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const m = shipped(name);
    const whole = wholeOf(m);
    for (const k of guardOf(m)(whole)) {
      seen.add(k);
      const line = lineOf(m, whole, k);
      if (!C1_KINDS.includes(k) || (line !== undefined && NAMES_CLAUSE.test(line.detail))) bad.push(`${name}:${k}`);
    }
  }
  check('G3-cross-check: over every bundled manifest, preGranted holds no kind whose own line has a names fact or a saved clause', bad.length === 0 && seen.size > 0, `${bad.join(',') || '-'} seen ${[...seen].sort().join(',')}`);
  // The view of a real built-in: the pre-granted lines are out of `lines` and `unchanged`, the stored grant holds the kinds whole.
  {
    const fit = shipped('fitmanager');
    const st = betaStore('{"version":1,"plugins":{}}');
    const p = prompter('allow');
    const g = await ensureGrant(st, p.p, fit, BOTH.providersFor(fit), undefined, { ...ASK, preGrantable: guardOf(fit) } as never);
    const q = p.asked[0];
    const v = q === undefined ? undefined : viewFor(fit, q);
    const text = v === undefined ? '' : lineText(v);
    check('C1-view-fitmanager: the Fit manager ask has no files, fit or database line in lines or unchanged, and an Allow stores all three',
      q !== undefined && !/Save and open files you pick|Use the fitting engine|Keep a database/.test(text) && g?.flags.files === true && g.flags.fit === true && (g.databaseMB ?? 0) > 0, J({ pre: preOf(q), text: text.slice(0, 200) }));
  }
}

/** API 1.36.0: `localNetwork` is no pre-grant kind. A bundled plugin that names it still asks, in either place, with the loader's own guard. */
async function lanNotPreGranted(): Promise<void> {
  const LN = { localNetwork: true } as const;
  for (const [place, perms] of [['top level', LN], ['optional', { optional: LN }]] as const) {
    const m = parseManifest({ id: 'dev.example.lan', name: 'Lan', version: '1.0.0', engines: { 'eve-cyno-api': '^1.36' }, main: 'index.html', permissions: { files: true, network: ['http://localhost:5000'], ...perms } });
    const run = async (answer: Answer) => {
      const st = betaStore('{"version":1,"plugins":{}}');
      const asked: Asked[] = [];
      await ensureGrant(st, { ask: async req => { asked.push(req); return answer; } }, m, BOTH.providersFor(m), undefined, { ...ASK, preGrantable: guardOf(m) } as never);
      return { asked, rec: st.get(m.id) };
    };
    // A plain Allow stores what was pre-granted (files) with no question about it: localNetwork must not be stored the same way.
    const plain = await run({ decision: 'allow' }), on = await run({ decision: 'allow', turnedOn: LN });
    const q = plain.asked[0];
    check(`BG-lan-not-pregranted (${place}): a bundled manifest that names localNetwork is asked for it; files is pre-granted beside it`,
      plain.asked.length === 1 && q?.delta.flags.localNetwork === true && same(q.optional, LN) && preOf(q).includes('files') && !preOf(q).includes('localNetwork'), J({ n: plain.asked.length, delta: q?.delta, optional: q?.optional, pre: preOf(q) }));
    check(`BG-lan-plain-allow (${place}): a plain Allow stores the pre-granted files and leaves localNetwork off and declined; turning it on grants it`,
      plain.rec?.granted.flags.files === true && plain.rec.granted.flags.localNetwork === false && same(plain.rec.declined, LN) && on.rec?.granted.flags.localNetwork === true && on.rec.declined === undefined, J([plain.rec, on.rec]));
  }
}

l7Upgrade().catch(e => check('BG-l7: the upgrade checks ran', false, String((e as Error)?.stack ?? e).slice(0, 400)))
  .then(() => l8Upgrade()).catch(e => check('BG-l8: the upgrade checks ran', false, String((e as Error)?.stack ?? e).slice(0, 400)))
  .then(() => c1Guard()).catch(e => check('BG-c1: the pre-grant checks ran', false, String((e as Error)?.stack ?? e).slice(0, 400)))
  .then(() => lanNotPreGranted()).catch(e => check('BG-lan: the localNetwork checks ran', false, String((e as Error)?.stack ?? e).slice(0, 400))).then(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  suite.end();
  process.exit();
});
