// Node-only self-test of the host method dispatcher (no Electron): node dist/selftest-hostapi.js
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Namespace } from '@eve-cyno/plugin-api';
import { emptyGranted } from './grants';
import type { Granted } from './grants';
import type { ManifestV1 } from './manifest';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx, PageRef, Reply } from './hostapi/registry';
import { GestureCredits, GestureGrants } from './gesture';
import { READ_SCOPE, WRITE_SCOPE, registerEsiWrite } from './hostapi/esiwrite';
import { registerPermissionsMethods } from './hostapi/permissionsmethods';
import { registerCoreMethods } from './hostapi/methods';
import type { CoreHandle } from './hostapi/methods';
import { coded } from './errors';
import { FakeCynod, noServices } from './hostapi/fakecynod';
import type { ServiceBroker } from './services';
import { Contributions } from './contributions';
import { storageFor } from './storage';
import { VaultCache } from './vaultcache';
import { installNameGuard } from './nameguard';
import { registerOsMethods } from './hostapi/osmethods';
import { registerGamelogMethods } from './hostapi/gamelogmethods';
import { GamelogHub } from './gamelog';
import type { WireEvent } from './gamelog';
import { TailLease } from './taillease';
import { OsServices } from './os';
import type { NativeWindows } from './oswindows';
import type { SnapWindow } from './windowsview';
import { selftest } from './selfcheck';

/** A grant the way the broker makes one: a ticket of the consumer for the holder, minted for Fit's Ask to AI Chat (or `method`). */
const mintFor = (g: GestureGrants, consumer: string, holder: string, method = 'askStart'): string => {
  const t = g.reserve(consumer, holder);
  const x = g.mint(t, holder, 'evecyno.aichat', method);
  if (x === undefined) throw new Error('mint refused');
  return x;
};


const nameLeaks = installNameGuard();
const contributions = () => new Contributions({ storage: m => storageFor(userDataDir, m, emptyGranted()) });

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostapi-'));
// The fake pilots' names never reach a log, even in a failure message (test.sh's no-names check reads these logs).
const scrub = (s: string) => s.replace(/Pilot One|Ąśka Test/g, '<name>');
const suite = selftest('hostapi');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + scrub(extra) : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);

const manifest = (id = 'dev.test.plug'): ManifestV1 => ({ id, version: '1.2.3', esiCompatibilityDate: '2026-05-01' } as unknown as ManifestV1);
const grant = (over: Partial<Granted> = {}): Granted => ({ ...emptyGranted(), ...over });
const full = grant({ characters: 'all', esi: ['esi-location.read_online.v1'], logs: ['gamelogs'] });

type Ctx = CallCtx & { sent: [string, unknown][] };
type Rig = { d: Dispatcher; core: CoreHandle; hub?: GamelogHub; cynod: FakeCynod; events: EventEmitter; reports: [string, Record<string, string>][]; clock: { t: number };
  ctx(g?: Granted, id?: string): Ctx; call(g: Granted, method: string, params?: unknown): Promise<Reply> };
function rig(opts: { services?: ServiceBroker; openLink?: (url: string) => Promise<void>; openCharacters?: (o: { focus?: number; reauth?: number }, pluginId: string) => void; credits?: GestureCredits; testBuild?: boolean; vault?: { id: number; name: string }[]; implemented?: ReadonlySet<Namespace>; begin?: (pluginId: string, pageId: string) => { stale(): boolean }; notify?: NonNullable<Parameters<typeof registerCoreMethods>[1]['notify']>; theme?: NonNullable<Parameters<typeof registerCoreMethods>[1]['theme']>; gamelog?: boolean; builtIn?: (pluginId: string) => boolean; firstPartyExempt?: (pluginId: string) => boolean; networkDenial?: NonNullable<Parameters<typeof registerCoreMethods>[1]['networkDenial']> } = {}): Rig {
  const clock = { t: 1_000_000 };
  const d = new Dispatcher({ implemented: opts.implemented, now: () => clock.t, testFixture: id => id.startsWith('dev.test.') });
  const cynod = new FakeCynod(opts.vault ?? [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }, { id: 3, name: 'Three' }]);
  const events = new EventEmitter();
  const reports: [string, Record<string, string>][] = [];
  const core = registerCoreMethods(d, { pause: async () => undefined, openLink: opts.openLink, openCharacters: opts.openCharacters, mainCredits: () => opts.credits ?? new GestureCredits(), testBuild: opts.testBuild ?? true, onReport: (id, r) => reports.push([id, r]), cynodEvents: events, userData: userDataDir, contributions: contributions(), services: opts.services ?? noServices(), begin: opts.begin, notify: opts.notify, theme: opts.theme, builtIn: opts.builtIn, firstPartyExempt: opts.firstPartyExempt, networkDenial: opts.networkDenial, portraits: { get: async (id: number) => id === 2 ? 'data:image/png;base64,AA==' : null } as never });
  // The gamelog hub has its own vault cache and tail lease (a cache fetches at construction, which would add calls to every other check).
  let hub: GamelogHub | undefined;
  if (opts.gamelog) {
    hub = new GamelogHub({ events, hostKey: () => HOST_KEY, vault: new VaultCache(events, () => cynod), lease: new TailLease({ events, cynod: () => cynod }), cynod: () => cynod });
    registerGamelogMethods(d, hub, opts.begin ?? (() => ({ stale: () => false })));
  }
  const ctx = (g: Granted = full, id = 'dev.test.plug'): Ctx => {
    const sent: [string, unknown][] = [];
    return { manifest: manifest(id), granted: g, cynod, emit: (e: string, data: unknown) => { sent.push([e, data]); }, sent };
  };
  let n = 0;
  const call = (g: Granted, method: string, params?: unknown) => { clock.t += 20; return d.dispatch(ctx(g), { id: ++n, method, params }); };
  return { d, core, hub, cynod, events, reports, clock, ctx, call };
}
const HOST_KEY = Buffer.alloc(32, 7);
const flush = () => new Promise<void>(r => setTimeout(r, 5));
const err = (r: Reply) => r.error ? `${r.error.code}|${r.error.message}` : 'ok';
const code = (r: Reply) => r.error?.code ?? 'ok';

async function main() {
  // D-raw-ungranted: a raw message for an ungranted method is the reply an unknown method gets
  {
    const t = rig();
    const g = grant({ characters: 'none' });
    for (const m of ['esi.get', 'characters.list', 'logs.subscribe']) {
      const a = await t.call(g, m, { characterId: 1, path: '/x' });
      const b = await t.call(g, 'nope.nope', { characterId: 1, path: '/x' });
      check(`D-raw-ungranted ${m}`, a.error?.code === 'not_permitted' && b.error?.code === 'not_permitted' &&
        a.error.message === m && b.error.message === 'nope.nope' && Object.keys(a).sort().join() === Object.keys(b).sort().join() &&
        j({ ...a.error, message: '' }) === j({ ...b.error, message: '' }) && t.cynod.calls.length === 0, j(a));
    }
    // the plugin has the grant but this host does not implement the namespace yet: still "unknown"
    const s = rig({ implemented: new Set<Namespace>(['host', 'characters', 'esi', 'logs']) });
    const sd = await s.call(full, 'storage.get', { key: 'k' });
    check('D-unimplemented-is-unknown', err(sd) === 'not_permitted|storage.get');
    for (const weird of [undefined, null, 5, {}, 'x'.repeat(500)]) {
      const q = rig();
      const w = await q.d.dispatch(q.ctx(), { id: 1, method: weird as unknown as string });
      check(`D-bad-method ${typeof weird}`, w.error?.code === 'not_permitted' && w.id === 1 && (w.error?.message.length ?? 0) <= 64);
    }
  }

  // D-storage: the storage methods go through the dispatcher with picked, checked params
  {
    const t = rig();
    const set = await t.call(full, 'storage.set', { key: 'a', value: { n: 1 }, extra: 'x' });
    const get = await t.call(full, 'storage.get', { key: 'a' });
    const keys = await t.call(full, 'storage.keys');
    const badKey = await t.call(full, 'storage.get', { key: '../x' });
    const reserved = await t.call(full, 'storage.set', { key: '__settings', value: 1 });
    const noKey = await t.call(full, 'storage.get', { key: 5 });
    const big = await t.call(full, 'storage.set', { key: 'big', value: 'x'.repeat(6 * 1024 * 1024) });
    const del = await t.call(full, 'storage.delete', { key: 'a' });
    check('D-storage', set.result === true && j(get.result) === '{"n":1}' && j(keys.result) === '["a"]' && code(badKey) === 'bad_params' &&
      code(reserved) === 'bad_params' && code(noKey) === 'bad_params' && code(big) === 'too_large' && del.result === true && t.cynod.calls.length === 0,
      [set, get, keys, badKey, reserved, noKey, big, del].map(err).join(' '));
  }

  // D-spread: only picked keys reach the sidecar; granted comes from the grant
  {
    const t = rig();
    const r = await t.call(full, 'esi.get', { characterId: 1, path: '/x', granted: ['y'], Granted: ['z'], scope: 'esi-wallet.read_character_wallet.v1' });
    const sent = t.cynod.calls.find(c => c.method === 'esi.get')?.params as { granted: string[] };
    check('D-spread', r.error === undefined && Object.keys(sent).sort().join() === 'characterId,compatDate,granted,path,pluginId,pluginVersion' &&
      j(sent.granted) === j(full.esi), j(sent));
    check('D-esi-identity', j(sent) === j({ characterId: 1, path: '/x', granted: full.esi, pluginId: 'dev.test.plug', pluginVersion: '1.2.3', compatDate: '2026-05-01' }), j(sent));
    sent.granted.push('mutated');
    check('D-spread-copy', j(full.esi) === j(['esi-location.read_online.v1']));
  }

  // services.call carries the host's attestation (the grant cut by the vault, built-in state); a locked vault or `none` attests nobody
  {
    const seen: unknown[] = [];
    const svc = { call: async (...a: unknown[]) => { seen.push(a[6]); return 1; }, available: () => ({}) } as unknown as ServiceBroker;
    const t = rig({ services: svc });
    const call = (g: Granted) => t.call({ ...g, services: { 'a.b': { range: '^1', provider: 'x.y' } } }, 'services.call', { interface: 'a.b', method: 'm' });
    await call(grant({ ...full, characters: 'selected', selected: [2, 99] }));
    await call(full);
    await call(grant({ ...full, characters: 'none' }));
    t.cynod.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    await call(full);
    const core = (seen as { characterIds?: unknown; builtIn?: unknown; firstParty?: unknown }[]).map(s => ({ characterIds: s.characterIds, builtIn: s.builtIn, firstParty: s.firstParty }));
    check('D-H14-services-attest', j(core) === j([{ characterIds: [2], builtIn: false, firstParty: false }, { characterIds: [1, 2, 3], builtIn: false, firstParty: false }, { characterIds: [], builtIn: false, firstParty: false }, { characterIds: [], builtIn: false, firstParty: false }]), j(seen));
    // API 1.33.0: the attest also carries the caller's declared manifest (the source of the egress list), nothing else
    check('D-H14-services-attest-declared', seen.length === 4 && (seen as Record<string, unknown>[]).every(s => (s.declared as ManifestV1 | undefined)?.id === 'dev.test.plug'
      && j(Object.keys(s).sort()) === j(['builtIn', 'characterIds', 'declared', 'firstParty'])), j(seen));
  }
  // API 1.32.0: the attest's `firstParty` is the registry's first-party verdict (CoreDeps.firstPartyExempt) for the calling plugin, and false for a built-in.
  for (const [label, hooks, want] of [
    ['D-H14-services-attest-first-party: the first-party exempt caller is attested firstParty true, builtIn false', { firstPartyExempt: (id: string) => id === 'dev.test.plug' }, { builtIn: false, firstParty: true }],
    ['D-H14-services-attest-built-in: a built-in caller without the exemption is attested builtIn true, firstParty false', { builtIn: () => true }, { builtIn: true, firstParty: false }],
    ['D-H14-services-attest-other-exempt: the verdict is read for the calling id only', { firstPartyExempt: (id: string) => id === 'dev.test.other' }, { builtIn: false, firstParty: false }],
  ] as const) {
    const seen: { builtIn?: unknown; firstParty?: unknown }[] = [];
    const svc = { call: async (...a: unknown[]) => { seen.push(a[6] as { builtIn?: unknown; firstParty?: unknown }); return 1; }, available: () => ({}) } as unknown as ServiceBroker;
    const t = rig({ services: svc, ...hooks });
    await t.call({ ...full, services: { 'a.b': { range: '^1', provider: 'x.y' } } }, 'services.call', { interface: 'a.b', method: 'm' });
    check(label, seen.length === 1 && seen[0].builtIn === want.builtIn && seen[0].firstParty === want.firstParty, j(seen));
  }

  // portrait
  {
    const t = rig();
    const sel = grant({ ...full, characters: 'selected', selected: [2] });
    const ok = await t.call(sel, 'characters.portrait', { characterId: 2 });
    check('API-portrait-allowed-id', ok.result === 'data:image/png;base64,AA==', j(ok));
    const other = await t.call(sel, 'characters.portrait', { characterId: 1 });
    const unknown = await t.call(sel, 'characters.portrait', { characterId: 999 });
    check('API-portrait-other-id-not-found', j(other.error) === j(unknown.error) && j(other.error).includes('not_found'), j(other.error) + ' / ' + j(unknown.error));
    const none = await t.call(grant({ ...full, characters: 'none' }), 'characters.portrait', { characterId: 2 });
    check('API-portrait-needs-characters-grant', !!none.error, j(none));
    const extra = await t.call(full, 'characters.portrait', { characterId: 2, size: 64 });
    check('API-portrait-rejects-extra-fields', !!extra.error, j(extra));
    const cap = await t.call(full, 'host.capabilities');
    check('API-portrait-no-leak-in-capabilities', !j(cap.result).includes('data:image'), '');
  }

  // list
  {
    const t = rig();
    const all = await t.call(full, 'characters.list');
    check('D-list-all', j(all.result) === j([{ id: 1, name: 'One' }, { id: 2, name: 'Two' }, { id: 3, name: 'Three' }]), j(all.result));
    check('D-list-no-secrets', !j(all.result).includes('secret') && !j(all.result).includes('scopes'));
    const sel = await t.call(grant({ ...full, characters: 'selected', selected: [2] }), 'characters.list');
    check('D-selected-list', j(sel.result) === j([{ id: 2, name: 'Two' }]), j(sel.result));
    const empty = await t.call(grant({ ...full, characters: 'selected', selected: [] }), 'characters.list');
    check('D-selected-empty', j(empty.result) === '[]');
  }

  // D-fake-refuses-paths: the default esi.get of FakeCynod refuses what cynod's broker refuses (broker.go, Broker.get), so a plugin test on the fake cannot pass a path the real broker rejects
  {
    const t = rig();
    for (const path of ['characters/1/assets', '/characters/1/assets/', '/characters//1', '/characters/../1', '/characters/1/assets?page=1', '/characters/1#x', '/characters/1\u0000', '/characters/1\n/assets', '/']) {
      const r = await t.call(full, 'esi.get', { characterId: 1, path });
      check(`D-fake-refuses-${JSON.stringify(path)}`, r.error?.code === 'bad_params' && /invalid ESI path/.test(r.error.message), err(r));
    }
    const ok = await t.call(full, 'esi.get', { characterId: 1, path: '/characters/1/assets', query: { page: 1 } });
    check('D-fake-allows-a-valid-path', !ok.error, err(ok));
    const lk = await t.call(full, 'esi.lookup', { kind: 'character_asset_names', characterId: 1, ids: [1] });
    check('D-fake-lookup-unchanged', !lk.error, err(lk));
  }

  // D-selected-oracle: not selected and unknown give the same code and message, and no ESI call is made
  {
    const t = rig();
    const g = grant({ ...full, characters: 'selected', selected: [2] });
    const a = await t.call(g, 'esi.get', { characterId: 1, path: '/characters/1/online' });
    const b = await t.call(g, 'esi.get', { characterId: 99, path: '/characters/99/online' });
    check('D-selected-oracle', a.error?.code === 'not_found' && err(a) === err(b), `${err(a)} vs ${err(b)}`);
    check('D-selected-no-esi-call', !t.cynod.calls.some(c => c.method === 'esi.get'));
    // a selected id that the vault no longer holds: the same answer again
    const c = await t.call(grant({ ...full, characters: 'selected', selected: [99] }), 'esi.get', { characterId: 99, path: '/x' });
    check('D-selected-gone', err(c) === err(a), err(c));
    // all: an id the vault does not know is the same not_found
    const d = await t.call(full, 'esi.get', { characterId: 99, path: '/x' });
    check('D-all-unknown', err(d) === err(a), err(d));
    // the sidecar itself says unknown_character
    t.cynod.handlers['esi.get'] = () => { throw { code: 'unknown_character', message: 'character 1 is not in the vault' }; };
    const e = await t.call(full, 'esi.get', { characterId: 1, path: '/x' });
    check('D-sidecar-unknown', err(e) === err(a), err(e));
    // a dead refresh token: unavailable with the fixed text, whichever of the two codes cynod uses
    for (const code of ['invalid_grant', 'invalid_token']) {
      t.cynod.handlers['esi.get'] = () => { throw { code, message: 'token endpoint 400: invalid_grant secret-detail' }; };
      const g = await t.call(full, 'esi.get', { characterId: 1, path: '/x' });
      check(`D-sidecar-${code}`, g.error?.code === 'unavailable' && g.error.message === 're-authorization needed', err(g));
    }
    delete t.cynod.handlers['esi.get'];
    // a locked keychain: vault.list is an error, so a plugin sees unavailable (not an empty list, not not_found)
    t.cynod.vaultStatus = { available: false, reason: 'keychain_unavailable' };
    const lk = await t.call(full, 'characters.list');
    const le = await t.call(full, 'esi.get', { characterId: 1, path: '/x' });
    check('D-locked-unavailable', lk.error?.code === 'unavailable' && le.error?.code === 'unavailable', `${err(lk)} / ${err(le)}`);
  }

  // D-strip: only status and body
  {
    const t = rig();
    const r = await t.call(full, 'esi.get', { characterId: 1, path: '/characters/1/online' });
    check('D-strip', r.error === undefined && Object.keys(r.result as object).sort().join() === 'body,etag,expiresAt,fromCache,lastModified,pages,status', j(r.result));
    check('D-strip-values', j(r.result) === j({ status: 200, body: { ok: true }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }));
    // rate-limit and error-limit data stay in cynod, whatever it sends
    const t2 = rig();
    t2.cynod.handlers['esi.get'] = () => ({ status: 200, body: 1, pages: 3, lastModified: 5, etag: 'abc', expiresAt: 9, fromCache: true, revalidated: true, errorLimitRemain: '99', rateRemain: 4 });
    const r2 = await t2.call(full, 'esi.get', { characterId: 1, path: '/x' });
    check('D-strip-extra-dropped', j(r2.result) === j({ status: 200, body: 1, pages: 3, lastModified: 5, etag: 'abc', expiresAt: 9, fromCache: true }), j(r2.result));
  }

  // esi.get query (API 1.10.0): shape checked here, the allow-list is the broker's
  {
    const t = rig();
    const ok = await t.call(full, 'esi.get', { characterId: 1, path: '/characters/1/assets', query: { page: 2, include_completed: true, from_id: 7 }, extra: 1 });
    const sent = t.cynod.calls.find(c => c.method === 'esi.get')?.params as Record<string, unknown>;
    check('D-esi-query-passed', ok.error === undefined && j(sent.query) === j({ page: 2, include_completed: true, from_id: 7 }) &&
      Object.keys(sent).sort().join() === 'characterId,compatDate,granted,path,pluginId,pluginVersion,query', j(sent));
    const none = rig();
    await none.call(full, 'esi.get', { characterId: 1, path: '/x' });
    check('D-esi-query-absent-not-sent', !('query' in (none.cynod.calls.find(c => c.method === 'esi.get')?.params as object)));
    const empty = rig();
    await empty.call(full, 'esi.get', { characterId: 1, path: '/x', query: {} });
    check('D-esi-query-empty-ok', j((empty.cynod.calls.find(c => c.method === 'esi.get')?.params as { query: unknown }).query) === '{}');
    const bad = rig();
    for (const [label, q] of [['null', null], ['array', [1]], ['string', 'page=1'], ['5 keys', { a: 1, b: 2, c: 3, d: 4, e: 5 }], ['object value', { page: {} }],
      ['array value', { page: [1] }], ['null value', { page: null }], ['NaN', { page: NaN }], ['Infinity', { page: Infinity }], ['undefined value', { page: undefined }],
      ['string value', { page: '1' }], ['proto key', JSON.parse('{"__proto__":1}')]] as const) {
      check(`D-bad esi.get query ${label}`, code(await bad.call(full, 'esi.get', { characterId: 1, path: '/x', query: q })) === 'bad_params');
    }
    check('D-esi-query-bad-no-call', !bad.cynod.calls.some(c => c.method === 'esi.get'));
    // API 1.34.0: string values only on the keys cynod declares strings (search, categories on the character search route).
    const s = rig();
    const sr = await s.call(full, 'esi.get', { characterId: 1, path: '/characters/1/search', query: { search: 'Jita & co', categories: 'structure' } });
    const ss = s.cynod.calls.find(c => c.method === 'esi.get')?.params as Record<string, unknown> | undefined;
    check('D-esi-query-string-passed', sr.error === undefined && j(ss?.query) === j({ search: 'Jita & co', categories: 'structure' }) && ss?.path === '/characters/1/search', j(ss));
    const sb = rig();
    for (const [label, path, q] of [['string on page', '/characters/1/assets', { page: '1' }], ['control char', '/characters/1/search', { search: 'ab\ncd', categories: 'structure' }],
      ['unknown key', '/characters/1/search', { search: 'abcd', categories: 'structure', page: 1 }]] as const) {
      check(`D-bad esi.get string query ${label}`, code(await sb.call(full, 'esi.get', { characterId: 1, path, query: q })) === 'bad_params');
    }
    check('D-esi-query-string-bad-no-call', !sb.cynod.calls.some(c => c.method === 'esi.get'));
  }

  // esi.lookup (API 1.10.0): a closed kind table in cynod; the host checks shapes and owns identity and grant
  {
    const lk = 'esi.lookup';
    const t = rig();
    const ok = await t.call(full, lk, { kind: 'character_asset_names', characterId: 1, ids: [5, 6], granted: ['x'], pluginId: 'evil', scope: 's', path: '/p' });
    check('D-lookup-unknown-field', code(ok) === 'bad_params' && !t.cynod.calls.some(c => c.method === lk), err(ok));
    const r = await t.call(full, lk, { kind: 'character_asset_names', characterId: 1, ids: [5, 6] });
    const sent = t.cynod.calls.find(c => c.method === lk)?.params as Record<string, unknown>;
    check('D-lookup-sent', r.error === undefined && j(r.result) === j({ status: 200, body: [] }) &&
      j(sent) === j({ kind: 'character_asset_names', characterId: 1, ids: [5, 6], granted: full.esi, pluginId: 'dev.test.plug', pluginVersion: '1.2.3', compatDate: '2026-05-01' }), j(sent));
    const c = rig();
    await c.call(full, lk, { kind: 'corporation_asset_names', characterId: 1, corporationId: 98000001, ids: [5] });
    check('D-lookup-corporation-id', j((c.cynod.calls.find(x => x.method === 'esi.lookup')?.params as { corporationId: number }).corporationId) === '98000001');
    c.cynod.handlers[lk] = () => ({ status: 200, body: 1, extra: 'x', revalidated: true });
    const r3 = await c.call(full, lk, { kind: 'universe_names', characterId: 1, ids: [5] });
    check('D-lookup-result-picked', j(r3.result) === j({ status: 200, body: 1 }), j(r3.result));
    const b = rig();
    for (const [label, p] of [['null', null], ['no kind', { characterId: 1, ids: [1] }], ['numeric kind', { kind: 5, characterId: 1, ids: [1] }],
      ['long kind', { kind: 'x'.repeat(100), characterId: 1, ids: [1] }], ['no character', { kind: 'universe_names', ids: [1] }], ['fractional character', { kind: 'universe_names', characterId: 1.5, ids: [1] }],
      ['no ids', { kind: 'universe_names', characterId: 1 }], ['ids string', { kind: 'universe_names', characterId: 1, ids: 'x' }], ['ids empty', { kind: 'universe_names', characterId: 1, ids: [] }],
      ['ids 1001', { kind: 'universe_names', characterId: 1, ids: Array.from({ length: 1001 }, (_, i) => i + 1) }], ['id zero', { kind: 'universe_names', characterId: 1, ids: [0] }],
      ['id negative', { kind: 'universe_names', characterId: 1, ids: [-1] }], ['id fractional', { kind: 'universe_names', characterId: 1, ids: [1.5] }], ['id string', { kind: 'universe_names', characterId: 1, ids: ['1'] }],
      ['corporation string', { kind: 'universe_names', characterId: 1, corporationId: 'x', ids: [1] }], ['corporation zero', { kind: 'universe_names', characterId: 1, corporationId: 0, ids: [1] }]] as const) {
      check(`D-bad esi.lookup ${label}`, code(await b.call(full, lk, p)) === 'bad_params');
    }
    check('D-lookup-1000-ids-ok', code(await b.call(full, lk, { kind: 'universe_names', characterId: 1, ids: Array.from({ length: 1000 }, (_, i) => i + 1) })) === 'ok');
    const n = rig();
    const un = await n.call(full, lk, { kind: 'universe_names', characterId: 99, ids: [1] });
    const unk = await n.call(grant({ ...full, characters: 'selected', selected: [99] }), lk, { kind: 'universe_names', characterId: 99, ids: [1] });
    const sel = await n.call(grant({ ...full, characters: 'selected', selected: [2] }), lk, { kind: 'universe_names', characterId: 1, ids: [1] });
    check('D-lookup-not-found', err(un) === 'not_found|character' && err(unk) === 'not_found|character' && err(sel) === 'not_found|character' && !n.cynod.calls.some(c => c.method === lk), `${err(un)} ${err(unk)} ${err(sel)}`);
    n.cynod.handlers[lk] = () => { throw { code: 'unknown_character', message: 'character 1 is not in the vault' }; };
    check('D-lookup-unknown-character', err(await n.call(full, lk, { kind: 'universe_names', characterId: 1, ids: [1] })) === 'not_found|character');
    const none = rig();
    check('D-lookup-ungranted', code(await none.call(grant({ characters: 'none' }), lk, { kind: 'universe_names', characterId: 1, ids: [1] })) === 'not_permitted' && !none.cynod.calls.some(c => c.method === lk));
  }

  // bad params
  {
    const t = rig();
    for (const [label, p] of [['null', null], ['array', []], ['string', 'x'], ['fractional', { characterId: 1.5, path: '/a' }],
      ['string id', { characterId: '1', path: '/a' }], ['NaN', { characterId: NaN, path: '/a' }], ['missing path', { characterId: 1 }],
      ['numeric path', { characterId: 1, path: 5 }], ['long path', { characterId: 1, path: '/' + 'a'.repeat(2000) }]] as const) {
      check(`D-bad esi.get ${label}`, code(await t.call(full, 'esi.get', p)) === 'bad_params');
    }
    for (const [label, p] of [['none', undefined], ['other kind', { kind: 'x' }], ['array', []]] as const) {
      check(`D-bad logs.subscribe ${label}`, code(await t.call(full, 'logs.subscribe', p)) === 'bad_params');
    }
    check('D-no-sidecar-call-on-bad', t.cynod.calls.length === 0);
  }

  // esi.setWaypoint (API 1.6.0): one gesture per call, the main page's, a credit spent only when the call can run
  {
    // host.openLink: a zKillboard kill page only, from the main page, one gesture per call. It is no way out for a plugin without `network`.
    {
      const opened: string[] = [];
      const credits = new GestureCredits(() => 1_000);
      const t = rig({ credits, openLink: async url => { opened.push(url); } });
      const g = grant({});
      const url = 'https://zkillboard.com/kill/139606206/';
      check('D-link-no-gesture', err(await t.call(g, 'host.openLink', { url })) === 'not_permitted|no user gesture' && opened.length === 0);
      credits.grant('dev.test.plug');
      check('D-link-opens', (await t.call(g, 'host.openLink', { url })).result === true && j(opened) === j([url]) && !credits.has('dev.test.plug'));
      check('D-link-one-call-one-credit', err(await t.call(g, 'host.openLink', { url })) === 'not_permitted|no user gesture' && opened.length === 1);
      credits.grant('dev.test.plug');
      const refused = ['https://evil.example/kill/1/', 'http://zkillboard.com/kill/1/', 'https://zkillboard.com/character/1/', 'https://zkillboard.com/kill/1/?x=secret', 'https://zkillboard.com.evil.example/kill/1/', 'https://zkillboard.com/kill/1/\n', 'file:///etc/passwd', ''];
      const answers = await Promise.all(refused.map(u => t.call(g, 'host.openLink', { url: u })));
      check('D-link-only-kill-pages', answers.every(a => code(a) === 'bad_params') && opened.length === 1 && credits.has('dev.test.plug'), j(answers));
      check('D-link-unknown-field', code(await t.call(g, 'host.openLink', { url, extra: 1 })) === 'bad_params' && credits.has('dev.test.plug'));
      const none = rig({ credits });
      check('D-link-no-browser', code(await none.call(g, 'host.openLink', { url })) === 'unavailable' && credits.has('dev.test.plug'));
    }

    // host.networkDenial (API 1.36.0): why the proxy last refused an origin the plugin declares. Needs no grant (not_granted is one answer).
    {
      const asked: [string, string][] = [];
      let reply: 'not_granted' | null = 'not_granted';
      const t = rig({ networkDenial: async (id, origin) => { asked.push([id, origin]); return reply; } });
      let n = 0;
      const ask = (params: unknown, on = t, permissions: Record<string, unknown> | undefined = { network: ['http://nas:8080', 'https://api.example.com'], optional: { network: ['http://[::1]:9000'], localNetwork: true } }): Promise<Reply> => {
        on.clock.t += 20;
        const c = on.ctx(grant({}));
        return on.d.dispatch({ ...c, manifest: { ...c.manifest, permissions } as never }, { id: ++n, method: 'host.networkDenial', params });
      };
      const a = await ask({ origin: 'http://nas:8080' });
      check('D-lan-denial-reason: a declared origin gives the proxy\'s reason, asked for this plugin and that origin', j(a.result) === j({ reason: 'not_granted' }) && j(asked) === j([['dev.test.plug', 'http://nas:8080']]), j(a));
      check('D-lan-denial-optional: an origin of the optional list is declared too', j((await ask({ origin: 'http://[::1]:9000' })).result) === j({ reason: 'not_granted' }) && asked.length === 2);
      reply = null;
      const none = await ask({ origin: 'https://api.example.com' });
      check('D-lan-denial-none: no refusal on record gives null', none.result === null && err(none) === err(a), j(none));
      asked.length = 0;
      const bad = await Promise.all([{ origin: 'http://other:8080' }, { origin: 'https://nas:8080' }, { origin: 'http://nas' }, { origin: 'http://nas:8080/' }, { origin: 'HTTP://nas:8080' }, { origin: '' }, { origin: 5 }, {}, null, undefined, 'http://nas:8080',
        { origin: 'http://nas:8080', extra: 1 }, { origin: `http://${'a'.repeat(300)}` }].map(p => ask(p)));
      check('D-lan-denial-undeclared: an undeclared origin, another scheme, port or spelling, and bad params give bad_params and ask nobody', bad.every(r => code(r) === 'bad_params') && asked.length === 0, j(bad.map(code)));
      check('D-lan-denial-no-permissions: a plugin with no network list gives bad_params', code(await ask({ origin: 'http://nas:8080' }, t, {})) === 'bad_params');
      check('D-lan-denial-no-proxy: a host without the reader answers unavailable', code(await ask({ origin: 'http://nas:8080' }, rig({}))) === 'unavailable');
    }

    // characters.open (API 1.17.0): the host's Characters page, or one character's re-authorisation dialog. The main page's, one user
    // gesture per call (a refused call spends none); only a character this plugin may see and the vault holds (not_found otherwise, one answer); the reply is `true`.
    {
      const opened: string[] = [];
      const askers: string[] = []; // the plugin id the host is told, for the re-authorisation dialog's "Asked by" line
      const credits = new GestureCredits(() => 1_000);
      const t = rig({ credits, openCharacters: (o, by) => { opened.push(j(o)); askers.push(by); } });
      const P = 'dev.test.plug';
      const sel = grant({ characters: 'selected', selected: [1, 2] });
      let n = 0;
      const open = (params?: unknown, o: { page?: PageRef; g?: Granted; r?: Rig } = {}) => {
        const r = o.r ?? t;
        r.clock.t += 20;
        return r.d.dispatch({ ...r.ctx(o.g ?? sel), ...(o.page ? { page: o.page } : {}) }, { id: ++n, method: 'characters.open', params });
      };

      const noG = await open({ characterId: 1 });
      credits.grant(P);
      const ok = await open({ characterId: 1 });
      const spent = !credits.has(P);
      const again = await open({ characterId: 1 });
      check('D-chars-open-gesture: no credit is not_permitted and opens nothing; one call spends one credit',
        err(noG) === 'not_permitted|no user gesture' && ok.result === true && spent && err(again) === 'not_permitted|no user gesture' && j(opened) === j([j({ focus: 1 })]),
        `${err(noG)} ${j(ok)} ${err(again)} ${opened.join()}`);
      opened.length = 0;

      credits.grant(P);
      const over = await open({ characterId: 1 }, { page: { key: 'overlay:1', overlayId: 1 } });
      check('D-chars-open-main-only: an overlay page is not_permitted, spends no credit and opens nothing', err(over) === 'not_permitted|the Characters page belongs to the main page' && credits.has(P) && opened.length === 0, err(over));

      const others = await Promise.all([open({ characterId: 3 }), open({ characterId: 999 }), open({ characterId: 3, reauth: true }), open({ characterId: 999 }, { g: grant({ characters: 'all' }) })]);
      check('D-chars-open-other-character: a character outside the grant or the vault is not_found (one answer), spends no credit and opens nothing',
        others.every(r => err(r) === 'not_found|character') && credits.has(P) && opened.length === 0, others.map(err).join());

      const bads = await Promise.all([{ reauth: true }, { reauth: true, characterId: undefined }, { characterId: '1' }, { characterId: 1.5 }, { reauth: 'yes', characterId: 1 }, { characterId: 1, focus: 2 }, '1', [1], 5].map(p => open(p)));
      check('D-chars-open-reauth-needs-id: reauth without characterId, or a bad shape, is bad_params, spends no credit and opens nothing',
        bads.every(r => code(r) === 'bad_params') && err(bads[0]) === 'bad_params|reauth needs characterId' && credits.has(P) && opened.length === 0, bads.map(err).join());
      // The host takes the asking plugin from the call's context; a plugin can name neither another plugin nor scopes for the round
      const named = await Promise.all([{ characterId: 1, reauth: true, pluginId: 'dev.other' }, { characterId: 1, reauth: true, scopes: ['esi-assets.read_corporation_assets.v1'] },
        { characterId: 1, reauth: true, turnOn: 'dev.other' }].map(p => open(p)));
      check('D-chars-open-no-plugin-or-scopes: characters.open takes no plugin id and no scope list (bad_params, no credit spent, nothing opened)',
        named.every(r => code(r) === 'bad_params') && credits.has(P) && opened.length === 0, named.map(err).join());

      const bare = rig({ credits });
      const un = await open({ characterId: 1 }, { r: bare });
      check('D-chars-open-unavailable: without the host dep the call is unavailable and spends no credit', code(un) === 'unavailable' && credits.has(P), err(un));

      const replies: Reply[] = [];
      askers.length = 0;
      for (const p of [undefined, {}, { characterId: 2 }, { characterId: 2, reauth: false }, { characterId: 2, reauth: true }]) { credits.grant(P); replies.push(await open(p)); }
      check('D-chars-open-reply: `true` and nothing else; the host is told focus or reauth from the picked id only, and which plugin asked',
        replies.every(r => r.result === true && j(Object.keys(r).sort()) === j(['id', 'result'])) && !replies.some(r => /One|Two|Three/.test(j(r)))
          && j(opened) === j([j({}), j({}), j({ focus: 2 }), j({ focus: 2 }), j({ reauth: 2 })]) && j(askers) === j([P, P, P, P, P]), `${replies.map(j).join()} ${opened.join()} ${askers.join()}`);
      credits.forget(P);
    }

    const clock = { t: 5_000 };
    const credits = new GestureCredits(() => clock.t);
    const t = rig({ credits });
    const scope = 'esi-ui.write_waypoint.v1';
    const g = grant({ characters: 'selected', selected: [1], esi: [scope] });
    const params = { characterId: 1, destinationId: 30000142 };
    const sent = () => t.cynod.calls.filter(c => c.method === 'esi.setWaypoint');
    const held = () => credits.has('dev.test.plug');
    const vault = (scopes: string[]): void => { t.cynod.vaultFull = [{ id: 1, name: 'One', scopes, addedAt: '', refreshedAt: '' }]; };
    vault([scope]);

    check('D-waypoint-no-gesture', err(await t.call(g, 'esi.setWaypoint', params)) === 'not_permitted|no user gesture' && sent().length === 0);
    credits.grant('dev.test.plug');
    const ok = await t.call(g, 'esi.setWaypoint', { ...params, granted: ['esi-wallet.read_character_wallet.v1'] });
    check('D-waypoint-unknown-field', code(ok) === 'bad_params' && held() && sent().length === 0, err(ok));
    const done = await t.call(g, 'esi.setWaypoint', { ...params, clearOtherWaypoints: true });
    check('D-waypoint-call', done.result === true && !held() && j(sent()[0]?.params) === j({
      characterId: 1, destinationId: 30000142, clearOtherWaypoints: true, addToBeginning: false, granted: [scope], pluginId: 'dev.test.plug', pluginVersion: '1.2.3', compatDate: '2026-05-01',
    }), err(done));
    check('D-waypoint-one-call-one-credit', err(await t.call(g, 'esi.setWaypoint', params)) === 'not_permitted|no user gesture' && sent().length === 1);

    // a credit spent elsewhere, or past its second, is no gesture; a press earns the next call
    credits.grant('dev.test.plug');
    clock.t += 1001;
    check('D-waypoint-old-gesture', err(await t.call(g, 'esi.setWaypoint', params)) === 'not_permitted|no user gesture');

    // the same answer for a character this plugin may not see and one that does not exist, and neither costs the credit
    credits.grant('dev.test.plug');
    const unselected = err(await t.call(g, 'esi.setWaypoint', { ...params, characterId: 2 }));
    const unknown = err(await t.call(g, 'esi.setWaypoint', { ...params, characterId: 99 }));
    check('D-waypoint-not-found', unselected === unknown && unselected === 'not_found|character' && held() && sent().length === 1, `${unselected} ${unknown}`);
    const gone = err(await t.call(grant({ characters: 'selected', selected: [99], esi: [scope] }), 'esi.setWaypoint', { ...params, characterId: 99 }));
    check('D-waypoint-selected-but-gone', gone === 'not_found|character' && held(), gone);

    // bad params keep the credit
    for (const [label, p] of [
      ['zero', { ...params, destinationId: 0 }], ['negative', { ...params, destinationId: -1 }], ['float', { ...params, destinationId: 1.5 }], ['string', { ...params, destinationId: '30000142' }],
      ['huge', { ...params, destinationId: 2 ** 53 }], ['no destination', { characterId: 1 }], ['no character', { destinationId: 1 }], ['flag', { ...params, addToBeginning: 'yes' }],
      ['null flag', { ...params, clearOtherWaypoints: 1 }], ['array', []], ['none', undefined],
    ] as [string, unknown][]) check(`D-waypoint-bad ${label}`, code(await t.call(g, 'esi.setWaypoint', p)) === 'bad_params' && held());

    // an overlay or thumbnail page has its own credits: this one is the main page's
    const oc = { ...t.ctx(g), page: { key: 'overlay:1', overlayId: 1 } } as Ctx;
    const over = await t.d.dispatch(oc, { id: 9001, method: 'esi.setWaypoint', params });
    check('D-waypoint-main-page-only', err(over) === 'not_permitted|waypoints belong to the main page' && held(), err(over));

    // a call that cannot run keeps the click: no scope in the manifest, none on the token
    const readOnly = grant({ characters: 'selected', selected: [1], esi: ['esi-location.read_location.v1'] });
    const noGrant = err(await t.call(readOnly, 'esi.setWaypoint', params));
    check('D-waypoint-manifest-no-scope', noGrant === `not_permitted|the plugin's manifest does not list ${scope}` && held() && sent().length === 1, noGrant);
    vault(['esi-location.read_location.v1']);
    const noToken = err(await t.call(g, 'esi.setWaypoint', params));
    check('D-waypoint-token-no-scope', noToken === `not_permitted|character 1 has not granted ${scope}; re-authorise it` && held() && sent().length === 1, noToken);
    vault([scope]);
    const withToken = await t.call(g, 'esi.setWaypoint', params);
    check('D-waypoint-token-with-scope', withToken.result === true && !held() && sent().length === 2, err(withToken));
    credits.grant('dev.test.plug');

    // cynod's refusals: no scope on the token says what to do, an id gone from the vault reads like any other unknown character
    t.cynod.handlers['esi.setWaypoint'] = () => { throw { code: 'scope_missing', message: 'character 1 has not granted esi-ui.write_waypoint.v1; re-authorise it' }; };
    const noScope = err(await t.call(g, 'esi.setWaypoint', params));
    check('D-waypoint-scope-missing', noScope === 'not_permitted|character 1 has not granted esi-ui.write_waypoint.v1; re-authorise it' && !held(), noScope);
    credits.grant('dev.test.plug');
    t.cynod.handlers['esi.setWaypoint'] = () => { throw { code: 'unknown_character', message: 'character 1 is not in the vault' }; };
    check('D-waypoint-vault-race', err(await t.call(g, 'esi.setWaypoint', params)) === 'not_found|character');
    delete t.cynod.handlers['esi.setWaypoint'];

    // the namespace: a plugin that did not ask for ESI has no such method, one with read scopes reaches cynod's scope check
    credits.grant('dev.test.plug');
    check('D-waypoint-no-esi-grant', err(await t.call(grant({ characters: 'selected', selected: [1] }), 'esi.setWaypoint', params)) === 'not_permitted|esi.setWaypoint' && held());
  }

  // esi.setWaypoints (API 1.8.0): one gesture for the whole batch, one answer per character
  {
    const credits = new GestureCredits(() => 5_000);
    const t = rig({ credits });
    const scope = 'esi-ui.write_waypoint.v1';
    const g = grant({ characters: 'selected', selected: [1, 2, 3], esi: [scope] });
    const sent = () => t.cynod.calls.filter(c => c.method === 'esi.setWaypoint');
    const held = () => credits.has('dev.test.plug');
    const vault = (scopes: Record<number, string[]>): void => { t.cynod.vaultFull = [1, 2, 3].map(id => ({ id, name: `C${id}`, scopes: scopes[id] ?? [scope], addedAt: '', refreshedAt: '' })); };
    vault({});
    const p = { characterIds: [1, 2], destinationIds: [30000142, 30002187, 30000144] };

    check('D-waypoints-no-gesture', err(await t.call(g, 'esi.setWaypoints', p)) === 'not_permitted|no user gesture' && sent().length === 0);
    credits.grant('dev.test.plug');
    const ok = await t.call(g, 'esi.setWaypoints', { ...p, clearOtherWaypoints: true });
    const calls = sent().map(c => c.params as { characterId: number; destinationId: number; clearOtherWaypoints: boolean; addToBeginning: boolean });
    check('D-waypoints-one-credit', j(ok.result) === j([{ characterId: 1, ok: true }, { characterId: 2, ok: true }]) && calls.length === 6 && !held(), err(ok));
    check('D-waypoints-order-and-flags', j(calls.map(c => [c.characterId, c.destinationId, c.clearOtherWaypoints, c.addToBeginning])) === j([
      [1, 30000142, true, false], [1, 30002187, false, false], [1, 30000144, false, false], [2, 30000142, true, false], [2, 30002187, false, false], [2, 30000144, false, false]]), j(calls));
    check('D-waypoints-call-fields', j(Object.keys(sent()[0].params as object).sort()) === j(['addToBeginning', 'characterId', 'clearOtherWaypoints', 'compatDate', 'destinationId', 'granted', 'pluginId', 'pluginVersion']));
    check('D-waypoints-clear-default-false', await (async () => { credits.grant('dev.test.plug'); const n = sent().length; await t.call(g, 'esi.setWaypoints', p); return (sent()[n].params as { clearOtherWaypoints: boolean }).clearOtherWaypoints === false; })());

    // bad params keep the credit and reach no sidecar
    credits.grant('dev.test.plug');
    const before = sent().length;
    const ids = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);
    for (const [label, q] of [
      ['no characters', { ...p, characterIds: [] }], ['no destinations', { ...p, destinationIds: [] }], ['duplicate character', { ...p, characterIds: [1, 1] }],
      ['21 characters', { ...p, characterIds: ids(21) }], ['51 destinations', { ...p, destinationIds: ids(51) }], ['201 waypoints', { characterIds: ids(5), destinationIds: ids(41) }],
      ['float', { ...p, destinationIds: [1.5] }], ['string id', { ...p, characterIds: ['1'] }], ['zero', { ...p, destinationIds: [0] }], ['huge', { ...p, destinationIds: [2 ** 53] }],
      ['unknown field', { ...p, addToBeginning: true }], ['flag', { ...p, clearOtherWaypoints: 1 }], ['not arrays', { characterIds: 1, destinationIds: 2 }], ['array', []], ['none', undefined],
    ] as [string, unknown][]) check(`D-waypoints-bad ${label}`, code(await t.call(g, 'esi.setWaypoints', q)) === 'bad_params' && held() && sent().length === before);

    // the limits themselves are allowed: 20 x 10 = 200
    {
      const wide = grant({ characters: 'all', esi: [scope] });
      t.cynod.vaultFull = ids(20).map(id => ({ id, name: `C${id}`, scopes: [scope], addedAt: '', refreshedAt: '' }));
      const n = sent().length;
      const r = await t.call(wide, 'esi.setWaypoints', { characterIds: ids(20), destinationIds: ids(10) });
      check('D-waypoints-limit-200', (r.result as unknown[])?.length === 20 && sent().length === n + 200 && !held(), err(r));
      credits.grant('dev.test.plug');
      vault({});
    }

    // a character this plugin may not see, or one that does not exist: the whole call is not_found and the credit stays
    const n0 = sent().length;
    const unseen = err(await t.call(grant({ characters: 'selected', selected: [1], esi: [scope] }), 'esi.setWaypoints', p));
    const unknown = err(await t.call(g, 'esi.setWaypoints', { ...p, characterIds: [1, 99] }));
    check('D-waypoints-not-found', unseen === 'not_found|character' && unknown === 'not_found|character' && held() && sent().length === n0, `${unseen} ${unknown}`);
    const gone = err(await t.call(grant({ characters: 'selected', selected: [1, 99], esi: [scope] }), 'esi.setWaypoints', { ...p, characterIds: [1, 99] }));
    check('D-waypoints-selected-but-gone', gone === 'not_found|character' && held() && sent().length === n0, gone);

    // the manifest lacks the scope; the overlay page has other credits
    const noGrant = err(await t.call(grant({ characters: 'selected', selected: [1, 2], esi: ['esi-location.read_location.v1'] }), 'esi.setWaypoints', p));
    check('D-waypoints-manifest-no-scope', noGrant === `not_permitted|the plugin's manifest does not list ${scope}` && held() && sent().length === n0, noGrant);
    const oc = { ...t.ctx(g), page: { key: 'overlay:1', overlayId: 1 } } as Ctx;
    const over = await t.d.dispatch(oc, { id: 9101, method: 'esi.setWaypoints', params: p });
    check('D-waypoints-main-page-only', err(over) === 'not_permitted|waypoints belong to the main page' && held() && sent().length === n0, err(over));

    // a token without the scope: that character is answered, not sent, the others still go; the credit is spent once
    vault({ 1: ['esi-location.read_location.v1'] });
    const n1 = sent().length;
    const mixed = await t.call(g, 'esi.setWaypoints', { characterIds: [1, 2, 3], destinationIds: [30000142] });
    const first = (mixed.result as { characterId: number; ok: boolean; code?: string; sent?: number }[])?.[0];
    check('D-waypoints-token-scope-per-character', first?.ok === false && first.code === 'not_permitted' && first.sent === 0 && j((mixed.result as { ok: boolean }[]).map(x => x.ok)) === j([false, true, true]) && sent().length === n1 + 2 && !held(), j(mixed));
    check('D-waypoints-result-order', j((mixed.result as { characterId: number }[]).map(x => x.characterId)) === j([1, 2, 3]));
    vault({});

    // a failure in the middle of one character: its sent count, the next character carries on; the text is fixed, never the sidecar's
    credits.grant('dev.test.plug');
    let calls2 = 0;
    t.cynod.handlers['esi.setWaypoint'] = (q: unknown) => {
      calls2++;
      if ((q as { characterId: number }).characterId === 1 && calls2 >= 2) throw { code: 'rate_limited', message: 'rate_limited: character 90000001 at /home/someone' };
      return true;
    };
    const n2 = sent().length;
    const mid = await t.call(g, 'esi.setWaypoints', p);
    const res = mid.result as { characterId: number; ok: boolean; code?: string; message?: string; sent?: number }[];
    check('D-waypoints-mid-failure', res?.[0]?.ok === false && res[0].code === 'rate_limited' && res[0].sent === 1 && res[0].message === 'ESI is busy; send again' && res[1]?.ok === true && sent().length === n2 + 1 + 3 + 3, j(mid));   // character 1: one sent, then the 2nd waypoint tried 3 times (the budget wait is a no-op here); character 2: all 3
    // a rate_limited answer is waited out and the same waypoint tried again: one hiccup costs nothing
    credits.grant('dev.test.plug');
    let hiccup = 0;
    t.cynod.handlers['esi.setWaypoint'] = () => { if (++hiccup === 2) throw { code: 'rate_limited', message: 'rate_limited: budget' }; return true; };
    const n3 = sent().length;
    const healed = await t.call(g, 'esi.setWaypoints', { characterIds: [1], destinationIds: [30000142, 30002187, 30000144] });
    check('D-waypoints-retry-rate-limit', j(healed.result) === j([{ characterId: 1, ok: true }]) && sent().length === n3 + 4, j(healed));
    for (const [raw, want] of [['scope_missing', 'not_permitted'], ['unknown_character', 'unavailable'], ['sidecar_down', 'unavailable'], ['internal', 'failed'], [undefined, 'failed']] as const) {
      credits.grant('dev.test.plug');
      t.cynod.handlers['esi.setWaypoint'] = () => { throw { code: raw, message: 'secret /home/someone 90000001' }; };
      const r = await t.call(g, 'esi.setWaypoints', { characterIds: [1], destinationIds: [30000142] });
      const e = (r.result as { code?: string; message?: string; sent?: number }[])?.[0];
      check(`D-waypoints-failure-${raw ?? 'uncoded'}`, e?.code === want && e.sent === 0 && !/home|90000001/.test(e.message ?? ''), j(r));
    }
    delete t.cynod.handlers['esi.setWaypoint'];

    // a plugin that did not ask for ESI has no such method
    credits.grant('dev.test.plug');
    check('D-waypoints-no-esi-grant', err(await t.call(grant({ characters: 'selected', selected: [1] }), 'esi.setWaypoints', p)) === 'not_permitted|esi.setWaypoints' && held());
  }

  // error mapping
  {
    const t = rig();
    t.cynod.handlers['esi.get'] = () => { throw { code: 'rate_limited', message: 'rate_limited: paused after too many ESI errors' }; };
    const rl = err(await t.call(full, 'esi.get', { characterId: 1, path: '/x' }));
    check('D-map rate_limited', rl === 'rate_limited|paused after too many ESI errors', rl);
    t.cynod.handlers['esi.get'] = () => { throw { code: 'scope_missing', message: "the plugin's manifest does not list s" }; };
    check('D-map scope_missing', err(await t.call(full, 'esi.get', { characterId: 1, path: '/x' })) === "not_permitted|the plugin's manifest does not list s");
    t.cynod.handlers['esi.get'] = () => { throw { code: 'sidecar_down', message: 'cynod is not running' }; };
    check('D-map sidecar_down', code(await t.call(full, 'esi.get', { characterId: 1, path: '/x' })) === 'unavailable');
    const call = () => t.call(full, 'esi.get', { characterId: 1, path: '/x' });
    t.cynod.handlers['esi.get'] = () => { throw new Error('/home/someone/.config/secret.json: ENOENT'); };
    check('D-map internal', err(await call()) === 'internal|internal error');
    t.cynod.handlers['esi.get'] = () => { throw { code: 'internal', message: 'open /home/someone/.config/eve-cyno/vault.json: permission denied' }; };
    check('D-map sidecar internal path', err(await call()) === 'internal|internal error');
    t.cynod.handlers['esi.get'] = () => { throw { code: 'internal', message: 'handler panic: runtime error store.go:152 goroutine 7' }; };
    check('D-map sidecar panic', err(await call()) === 'internal|internal error');
    t.cynod.handlers['esi.get'] = () => { throw { code: 'keychain_unavailable', message: 'dbus: /run/user/1000/bus refused' }; };
    check('D-map keychain_unavailable', err(await call()) === 'unavailable|service unavailable');
    t.cynod.handlers['esi.get'] = () => { throw { code: 'sso_unavailable', message: 'the EVE SSO is not reachable: dial tcp 10.0.0.1:443' }; };
    check('D-map sso_unavailable', err(await call()) === 'unavailable|service unavailable');
    t.cynod.handlers['esi.get'] = () => { throw { code: 'timeout', message: 'GET https://esi.evetech.net/x?token=abc' }; };
    check('D-map timeout', err(await call()) === 'timeout|timed out');
    for (const c of ['too_large', 'rate_limited', 'service_conflict'] as const) {
      t.cynod.handlers['esi.get'] = () => { throw coded(c, `host says ${c}`); };
      check(`D-map host ${c}`, err(await call()) === `${c}|host says ${c}`);
    }
    t.cynod.handlers['esi.get'] = () => { throw { code: 'too_large', message: 'sidecar /home/x' }; };
    check('D-map sidecar too_large is fixed', err(await call()) === 'internal|internal error');
    t.cynod.handlers['esi.get'] = () => { throw { code: 'weird_new_code', message: 'x' }; };
    check('D-map unknown code', err(await call()) === 'internal|internal error');
    t.cynod.handlers['esi.get'] = () => { throw { code: 'bad_params', message: 'bad_params: invalid ESI path "/a//b"' + 'z'.repeat(300) }; };
    const bp = await call();
    check('D-map bad_params passes text, capped, prefix stripped', bp.error?.code === 'bad_params' && bp.error.message.startsWith('invalid ESI path') && bp.error.message.length === 200, err(bp));
  }

  // D-refusal-log: every refused method leaves one scrubbed line, deduped per plugin+method+code for a minute with a count
  {
    const t = rig();
    const lines: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    try {
      const call = () => t.call(full, 'esi.get', { characterId: 1, path: '/x' });
      t.cynod.handlers['esi.get'] = () => { throw { code: 'bad_params', message: 'bad_params: invalid ESI path "/characters/90000101/wallet/" at https://esi.evetech.net/x?token=abc' }; };
      await call();
      const first = lines.filter(l => l.includes('esi.get'));
      check('D-refusal-log line', first.length === 1 && first[0].includes('dev.test.plug') && first[0].includes('bad_params') && first[0].includes('invalid ESI path'), first.join('|'));
      check('D-refusal-log scrubbed', !/90000101|evetech|token=abc|\/characters/.test(first.join('')), first.join('|'));
      await call(); await call();
      check('D-refusal-log deduped', lines.filter(l => l.includes('esi.get')).length === 1, String(lines.length));
      t.clock.t += 61_000;
      await call();
      const again = lines.filter(l => l.includes('esi.get'));
      check('D-refusal-log count after the minute', again.length === 2 && /\(2 more since the last line\)/.test(again[1]), again.join('|'));
      await t.call(full, 'nope.nope');
      check('D-refusal-log not_permitted', lines.some(l => l.includes('nope.nope') && l.includes('not_permitted')), lines.join('|'));
    } finally { console.warn = orig; }
  }

  // D-refusal-raw: the raw sidecar code of an internal/unavailable/timeout failure is logged (a fixed shape), 'uncoded' for a thrown non-coded error
  {
    const t = rig();
    const lines: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    try {
      const call = () => t.call(full, 'esi.get', { characterId: 1, path: '/x' });
      t.cynod.handlers['esi.get'] = () => { throw { code: 'sidecar_down', message: 'cynod: dial unix /home/bob/x.sock' }; };
      await call();
      check('D-refusal-raw sidecar_down', lines.length === 1 && /code=unavailable/.test(lines[0]) && /raw=sidecar_down/.test(lines[0]), lines.join('|'));
      lines.length = 0;
      t.cynod.handlers['esi.get'] = () => { throw new TypeError('boom'); };
      await call();
      check('D-refusal-raw uncoded', lines.length === 1 && /code=internal/.test(lines[0]) && /raw=uncoded/.test(lines[0]), lines.join('|'));
      lines.length = 0;
      t.clock.t += 61_000; // past the dedupe window of the 'uncoded' line above
      t.cynod.handlers['esi.get'] = () => { throw { code: 'x\ny FATAL 2026 forged', message: 'm' }; };
      await call();
      check('D-refusal-raw hostile code is not echoed', lines.length === 1 && /raw=uncoded/.test(lines[0]) && !/forged/.test(lines[0]), lines.join('|'));
      lines.length = 0;
      t.cynod.handlers['esi.get'] = () => { throw { code: 'bad_params', message: 'bad_params: nope' }; };
      await call();
      check('D-refusal-raw not for bad_params', lines.length === 1 && !/raw=/.test(lines[0]), lines.join('|'));
      lines.length = 0;
      await t.d.dispatch(t.ctx(full), { id: 99, method: 5 as never });
      check('D-refusal-raw non-string method logs <none>', lines.length === 1 && lines[0].includes('refused: <none> '), lines.join('|'));
    } finally { console.warn = orig; }
  }

  // D-refusal-bounds: the dedupe map evicts only what expired, a plugin logs at most 30 lines a minute then counts, forget drops its keys
  {
    const t = rig();
    const lines: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    try {
      const as = (plugin: string, method: string) => t.d.dispatch(t.ctx(full, plugin), { id: 1, method });
      for (let p = 0; p < 7; p++) for (let m = 0; m < 30; m++) await as(`dev.test.p${p}`, `m${m}`); // 210 keys, each plugin at its cap
      t.clock.t += 61_000;
      await as('dev.test.y', 'keep'); await as('dev.test.y', 'keep');
      const before = lines.length;
      for (let p = 7; p < 12; p++) for (let m = 0; m < 30; m++) await as(`dev.test.p${p}`, `m${m}`); // size passes 256: the expired go, not 'keep'
      const mid = lines.length;
      await as('dev.test.y', 'keep');
      check('D-refusal-bounds a fresh key survives eviction', lines.length === mid && mid > before, `${before} ${mid} ${lines.length}`);
      lines.length = 0;
      t.d.forget('dev.test.y');
      await as('dev.test.y', 'keep');
      check('D-refusal-bounds forget drops the plugin keys', lines.length === 1, lines.join('|'));
      lines.length = 0;
      t.clock.t += 61_000;
      for (let m = 0; m < 40; m++) await as('dev.test.flood', `f${m}`);
      const own = () => lines.filter(l => l.includes('plugin=dev.test.flood'));
      check('D-refusal-bounds 30 lines a minute per plugin', own().length === 30, String(own().length));
      t.clock.t += 61_000;
      await as('dev.test.flood', 'next');
      check('D-refusal-bounds suppressed count line', own().some(l => /\(suppressed 10\)/.test(l)) && own().length === 32, own().slice(30).join('|'));
      // eviction summaries obey the per-plugin cap: distinct unknown methods called twice each, 300 keys inside one minute
      lines.length = 0;
      t.clock.t += 61_000;
      const t0 = t.clock.t;
      for (let i = 0; i < 300; i++) { t.clock.t += 25; await as('dev.test.evil', `e${i}`); await as('dev.test.evil', `e${i}`); }
      check('D-refusal-bounds eviction summaries stay under the cap', t.clock.t - t0 < 60_000 && lines.length <= 30, `${lines.length} lines`);
      t.clock.t += 61_000;
      lines.length = 0;
      await as('dev.test.evil', 'after');
      check('D-refusal-bounds eviction held counts reach the suppressed line', lines.some(l => /\(suppressed \d+\)/.test(l)), lines.join('|'));
      // a deduped key's held count is not lost when its plugin is over the cap
      t.clock.t += 61_000;
      await as('dev.test.held', 'k'); await as('dev.test.held', 'k'); await as('dev.test.held', 'k'); // held 2
      t.clock.t += 61_000; // k expired; window A over
      for (let m = 0; m < 30; m++) await as('dev.test.held', `x${m}`); // window B full
      t.clock.t += 1_000;
      await as('dev.test.held', 'k'); // over the cap: 1 + k's 2 held are counted
      lines.length = 0;
      t.clock.t += 61_000;
      await as('dev.test.held', 'next');
      check('D-refusal-bounds over-cap relog keeps the held count', lines.some(l => /\(suppressed 3\)/.test(l)), lines.join('|'));
    } finally { console.warn = orig; }
  }

  // D-rate: the 101st call within one fake second is rate limited; the bucket refills; plugins do not share a bucket
  {
    const t = rig();
    const send = (id: string, n: number) => t.d.dispatch(t.ctx(full, id), { id: n, method: 'host.capabilities' });
    let first = 0;
    for (let i = 1; i <= 100; i++) if ((await send('dev.a', i)).error === undefined) first++;
    const r101 = await send('dev.a', 101);
    check('D-rate', first === 100 && r101.error?.code === 'rate_limited', `${first} ${err(r101)}`);
    check('D-rate-other-plugin', (await send('dev.b', 1)).error === undefined);
    check('D-rate-unknown-too', code(await t.d.dispatch(t.ctx(full, 'dev.a'), { id: 5, method: 'nope.nope' })) === 'rate_limited');
    t.clock.t += 10; // 10 ms = one token at 100/s
    check('D-rate-refill', (await send('dev.a', 102)).error === undefined && (await send('dev.a', 103)).error?.code === 'rate_limited');
    t.clock.t += 5_000;
    let again = 0;
    for (let i = 0; i < 120; i++) if ((await send('dev.a', 200 + i)).error === undefined) again++;
    check('D-rate-cap', again === 100, String(again));
    t.d.forget('dev.a');
    check('D-rate-forget', (await send('dev.a', 999)).error === undefined);
  }

  // D-test-hook
  {
    const off = rig({ testBuild: false });
    const r = await off.call(full, 'test.report', { a: 'b' });
    const u = await off.call(full, 'nope.nope', { a: 'b' });
    check('D-test-hook', r.error?.code === 'not_permitted' && u.error?.code === 'not_permitted' && off.reports.length === 0, err(r));
    const on = rig({ testBuild: true });
    const ok = await on.call(grant(), 'test.report', { a: 'b' });
    check('D-test-hook-on', ok.error === undefined && j(on.reports) === j([['dev.test.plug', { a: 'b' }]]));
    const nf = rig({ testBuild: true });
    const bad = await nf.d.dispatch(nf.ctx(grant(), 'dev.other.x'), { id: 1, method: 'test.report', params: 5 });
    const unk = await nf.d.dispatch(nf.ctx(grant(), 'dev.other.x'), { id: 1, method: 'nope.nope', params: 5 });
    const ok2 = await nf.d.dispatch(nf.ctx(grant(), 'dev.other.x'), { id: 2, method: 'test.report', params: { a: 'b' } });
    check('D-test-hook-nonfixture', bad.error?.code === 'not_permitted' && ok2.error?.code === 'not_permitted' && bad.error.message === 'test.report' &&
      j({ ...bad.error, message: '' }) === j({ ...unk.error, message: '' }) && nf.reports.length === 0, err(bad));
    check('D-test-hook-values', code(await on.call(grant(), 'test.report', { a: 5 })) === 'bad_params');
  }

  // esi.saveFitting / esi.deleteFitting (API 1.24.0): on the same dispatcher as the other methods, behind the esi feature and the write scope; a call
  // refused there never reaches the host's confirmation or cynod (the write core itself is selftest-esiwrite's)
  {
    const credits = new GestureCredits();
    const t = rig({ credits });
    let opened = 0;
    registerEsiWrite(t.d, {
      mainCredits: () => credits, perCharacter: s => s === WRITE_SCOPE, itemNames: async () => new Map(), begin: () => ({ stale: () => false }),
      confirm: () => { opened++; throw new Error('the confirmation must not open'); },
    });
    const m = (optional?: string[]): ManifestV1 => ({ ...manifest(), permissions: { characters: 'all', esi: [READ_SCOPE], ...(optional ? { optional: { esi: optional } } : {}) } } as unknown as ManifestV1);
    let n = 50_000;
    const send = (g: Granted, mf: ManifestV1, method: string, params: unknown) => t.d.dispatch({ manifest: mf, granted: g, cynod: t.cynod, emit: () => {} }, { id: ++n, method, params });
    const fit = { name: 'Draft', description: '', ship_type_id: 1, items: [{ type_id: 2, flag: 'HiSlot0', quantity: 1 }] };
    const writes = () => t.cynod.calls.filter(c => c.method === 'esi.saveFitting' || c.method === 'esi.deleteFitting').length;
    const noEsi = grant({ logs: ['gamelogs'] });
    check('D-esiwrite-feature: without the esi feature both calls get the reply of an unknown method',
      err(await send(noEsi, m([WRITE_SCOPE]), 'esi.saveFitting', { characterId: 1, fitting: fit })) === 'not_permitted|esi.saveFitting'
      && err(await send(noEsi, m([WRITE_SCOPE]), 'esi.deleteFitting', { characterId: 1, fittingId: 5 })) === 'not_permitted|esi.deleteFitting');
    credits.grant('dev.test.plug');
    const noWrite = err(await send(grant({ characters: 'all', esi: [READ_SCOPE] }), m(), 'esi.saveFitting', { characterId: 1, fitting: fit }));
    check('D-esiwrite-no-scope: a plugin whose manifest and grant lack esi-fittings.write_fittings.v1 is not_permitted; no confirmation, no write',
      noWrite === 'not_permitted|the plugin may not save fittings' && opened === 0 && writes() === 0, noWrite);
    credits.forget('dev.test.plug');
    const noPress = err(await send(grant({ characters: 'all', esi: [READ_SCOPE, WRITE_SCOPE] }), m([WRITE_SCOPE]), 'esi.deleteFitting', { characterId: 1, fittingId: 5 }));
    check('D-esiwrite-no-gesture: without a main-page press the call is not_permitted; no confirmation, no write', noPress === 'not_permitted|no user gesture' && opened === 0 && writes() === 0, noPress);
  }

  // host.capabilities follows the grant
  {
    const t = rig();
    const c = (await t.call(full, 'host.capabilities')).result as { api: string; features: Record<string, boolean> };
    check('D-capabilities', c.api === '1.37.0' && c.features.images === true && c.features.esi && c.features.logs && c.features.characters && !c.features.windows, j(c));
    const n = (await t.call(grant(), 'host.capabilities')).result as { features: Record<string, boolean> };
    check('D-capabilities-none', !n.features.esi && !n.features.characters && !n.features.logs);
  }

  // logs.subscribe: lines reach a plugin for its allowed characters only, without the character name
  {
    const t = rig();
    const gAll = t.ctx(full, 'dev.all');
    const gSel = t.ctx(grant({ ...full, characters: 'selected', selected: [2] }), 'dev.sel');
    const gNo = t.ctx(grant({ ...full, characters: 'selected', selected: [] }), 'dev.nobody');
    const gOff = t.ctx(grant(), 'dev.off');
    const sub = (c: CallCtx) => t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    check('D-logs-subscribe', (await sub(gAll)).result === true && (await sub(gSel)).result === true && (await sub(gNo)).result === true);
    check('D-logs-not-granted', code(await sub(gOff)) === 'not_permitted');
    await flush(); // the first subscribe loads the vault's ids
    t.events.emit('gamelog.line', { characterId: 1, character: 'One', text: 'hello', receivedAt: 5 });
    t.events.emit('gamelog.line', { characterId: 7, character: 'Local only', text: 'secret', receivedAt: 5 });
    t.events.emit('gamelog.line', { characterId: 2, character: 'Two', text: 'world', receivedAt: 6 });
    t.events.emit('gamelog.line', { characterId: 'x', text: 'bad' });
    t.events.emit('gamelog.line', null);
    await flush();
    check('D-logs-vault-only', !j(gAll.sent).includes('secret') && !j(gSel.sent).includes('secret') && !j(gAll.sent).includes('"characterId":7'), j(gAll.sent));
    check('D-logs-all', j(gAll.sent) === j([['logs.line', { characterId: 1, line: 'hello' }], ['logs.line', { characterId: 2, line: 'world' }]]), j(gAll.sent));
    check('D-logs-selected', j(gSel.sent) === j([['logs.line', { characterId: 2, line: 'world' }]]), j(gSel.sent));
    check('D-logs-nobody', gNo.sent.length === 0 && gOff.sent.length === 0);
    check('D-logs-no-name', !j(gAll.sent).includes('One'));
    // a newer page of the same plugin replaces the older one
    const again = t.ctx(full, 'dev.all');
    await sub(again);
    t.events.emit('gamelog.line', { characterId: 1, text: 'later' });
    await flush();
    // the vault changed (cynod says so): an added character passes, a removed one is dropped
    t.cynod.vault.push({ id: 7, name: 'Added' });
    t.events.emit('vault.changed', {});
    await flush();
    t.events.emit('gamelog.line', { characterId: 7, text: 'now added' });
    check('D-logs-vault-changed', again.sent.some(x => j(x).includes('now added')));
    t.cynod.vault = t.cynod.vault.filter(c => c.id !== 7);
    t.events.emit('vault.changed', {});
    await flush();
    t.events.emit('gamelog.line', { characterId: 7, text: 'removed again' });
    check('D-logs-vault-removed', !again.sent.some(x => j(x).includes('removed again')));
    check('D-logs-resubscribe', gAll.sent.length === 2 && j(again.sent[0]).includes('later'));
  }

  // D-logs-two-pages: every page of a plugin that subscribes gets the lines; a page's subscription ends with the page
  {
    const t = rig();
    const main = t.ctx(full, 'dev.pages');
    const ovl = { ...t.ctx(full, 'dev.pages'), page: { key: 'overlay:1', overlayId: 1 } } as Ctx;
    const other = t.ctx(full, 'dev.pages.other');
    const sub = (c: CallCtx) => t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    await sub(main); await sub(ovl); await sub(other);
    await flush();
    t.events.emit('gamelog.line', { characterId: 1, text: 'one' });
    await flush();
    check('D-logs-two-pages', main.sent.length === 1 && ovl.sent.length === 1 && other.sent.length === 1, `${main.sent.length} ${ovl.sent.length} ${other.sent.length}`);
    check('D-logs-holds', t.core.holds('dev.pages') && t.core.holds('dev.pages.other') && !t.core.holds('dev.nobody'));
    t.core.forgetPage('dev.pages', 'overlay:1');
    t.events.emit('gamelog.line', { characterId: 1, text: 'two' });
    await flush();
    check('D-logs-page-forgotten', main.sent.length === 2 && ovl.sent.length === 1 && other.sent.length === 2 && t.core.holds('dev.pages'));
    t.core.forgetPage('dev.pages', 'main');
    check('D-logs-holds-ends', !t.core.holds('dev.pages') && t.core.holds('dev.pages.other'));
    // the same page subscribing again replaces its earlier subscription (one line, not two)
    const again = t.ctx(full, 'dev.pages.other');
    await sub(again);
    t.events.emit('gamelog.line', { characterId: 1, text: 'three' });
    await flush();
    check('D-logs-page-replaced', again.sent.length === 1 && other.sent.length === 2);
    // the plugin stopping ends every page's subscription
    await sub(main); await sub(ovl);
    t.core.forget('dev.pages');
    t.events.emit('gamelog.line', { characterId: 1, text: 'four' });
    await flush();
    check('D-logs-forget-all-pages', !t.core.holds('dev.pages') && main.sent.length === 2 && ovl.sent.length === 1);
  }

  // OS-reset-ends-grants (API 1.23.0): a main page that stops, crashes or reloads (OsServices.resetPlugin) ends every gesture grant its plugin gave or holds;
  // grants between other plugins live on; an overlay page that goes (pageGone, pageClosed) ends none. A grant store passed in is the one used.
  {
    const gg = new GestureGrants();
    const osg = new OsServices({ cynod: new FakeCynod([]), screen: { displays: () => [], toDip: r => ({ ...r }), fromDip: r => ({ ...r }), onChange: () => {} }, userData: userDataDir, platform: 'linux', grants: gg });
    const live = (holder: string, tok: string): string => { const s = osg.grants.spend(holder, tok); if (s.ok) { s.release(); return 'live'; } return s.why; };
    const given = mintFor(gg, 'p.c', 'p.h'), held = mintFor(gg, 'p.x', 'p.c'), other = mintFor(gg, 'p.x', 'p.h');
    osg.pageGone('p.c#overlay:1'); osg.pageClosed('p.c#overlay:1');
    const afterOverlay = [live('p.h', given), live('p.c', held), live('p.h', other)].join();
    osg.resetPlugin('p.c');
    const afterReset = [live('p.h', given), live('p.c', held), live('p.h', other)].join();
    check('OS-reset-ends-grants: an overlay page going ends no grant; the main page going ends the grants its plugin gave and holds, not others',
      osg.grants === gg && afterOverlay === 'live,live,live' && afterReset === 'ended,ended,live', `${afterOverlay} | ${afterReset}`);
    // A credited act still waiting for its mint (its ticket) dies with the reset of its consumer or of its holder; one between two other plugins
    // still mints.
    const waiting = (consumer: string, holder: string) => gg.reserve(consumer, holder);
    const mints = (t: ReturnType<typeof waiting>, holder: string): string => (gg.mint(t, holder, 'evecyno.aichat', 'askStart') === undefined ? 'none' : 'minted');
    const asC = waiting('p.r1', 'p.h'), asH = waiting('p.x', 'p.r2'), keep = waiting('p.x', 'p.h');
    osg.resetPlugin('p.r1'); osg.resetPlugin('p.r2');
    const tickets = [mints(asC, 'p.h'), mints(asH, 'p.r2'), mints(keep, 'p.h')].join();
    check('OS-reset-kills-tickets: a reset kills the waiting tickets of its plugin as consumer and as holder; another pair\'s still mints',
      tickets === 'none,none,minted', tickets);
    // A closed window forgets the plugin's presses in both credit stores (the registry calls this), and no other plugin's
    for (const id of ['p.w', 'p.v']) { osg.credits.grant(id); osg.mainCredits.grant(id); }
    osg.forgetPresses('p.w');
    const presses = [osg.credits.has('p.w'), osg.mainCredits.has('p.w'), osg.credits.has('p.v'), osg.mainCredits.has('p.v')].join();
    check('OS-forget-presses: forgetPresses drops the plugin\'s credits in both stores and keeps another plugin\'s', presses === 'false,false,true,true', presses);
  }

  // D-subscribe-reload-race: the page that asked is gone while the sidecar call is in flight: no subscription is left for it
  {
    const osr = new OsServices({
      cynod: new FakeCynod([]), screen: { displays: () => [], toDip: r => ({ ...r }), fromDip: r => ({ ...r }), onChange: () => {} }, userData: userDataDir, platform: 'linux',
    });
    const t = rig({ begin: (p, pg) => osr.begin(p, pg) });
    const c = t.ctx(full, 'dev.race');
    t.cynod.hang.add('logs.stream');
    const pending = t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    osr.resetPlugin('dev.race'); // the main page reloads
    t.cynod.hang.delete('logs.stream');
    t.cynod.release();
    const r = await pending;
    check('D-logs-subscribe-reload-race', err(r) === 'unavailable|page was reloaded' && !t.core.holds('dev.race'), err(r));
    // an overlay page closing meanwhile does the same
    const oc = { ...t.ctx(full, 'dev.race'), page: { key: 'overlay:5', overlayId: 5 } } as Ctx;
    osr.pageGone('dev.race#overlay:5');
    t.cynod.hang.add('logs.stream');
    const p2 = t.d.dispatch(oc, { id: 2, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    osr.pageClosed('dev.race#overlay:5');
    t.cynod.hang.delete('logs.stream');
    t.cynod.release();
    check('D-logs-subscribe-overlay-race', code(await p2) === 'unavailable' && !t.core.holds('dev.race'));
    // a call that is not raced registers as before
    check('D-logs-subscribe-not-raced', (await t.d.dispatch(t.ctx(full, 'dev.race'), { id: 3, method: 'logs.subscribe', params: { kind: 'gamelogs' } })).result === true && t.core.holds('dev.race'));
  }

  // D-logs-lease: logs.subscribe asks cynod for lines through the lease (logs.stream, not the 1.0 logs.subscribe); a page that goes ends it
  {
    const t = rig();
    const streams = () => t.cynod.calls.filter(x => x.method === 'logs.stream').map(x => x.params);
    const a = t.ctx(full, 'dev.lease'), b = { ...t.ctx(full, 'dev.lease'), page: { key: 'overlay:1', overlayId: 1 } } as Ctx;
    const sub = (c: CallCtx) => t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    check('D-logs-lease-subscribe', (await sub(a)).result === true && j(streams()) === j([{ lines: true, events: false }]) && !t.cynod.calls.some(x => x.method === 'logs.subscribe'), j(t.cynod.calls));
    await sub(b); // the union does not change
    check('D-logs-lease-one-send', streams().length === 1);
    t.core.forgetPage('dev.lease', 'overlay:1');
    await flush();
    check('D-logs-lease-page-kept', streams().length === 1); // the main page still needs lines
    t.core.forgetPage('dev.lease', 'main');
    await flush();
    check('D-logs-lease', j(streams().at(-1)) === j({ lines: false, events: false }) && streams().length === 2, j(streams()));
    await sub(a); await sub(b);
    t.core.forget('dev.lease');
    await flush();
    check('D-logs-lease-forget', j(streams().at(-1)) === j({ lines: false, events: false }) && streams().length === 4, j(streams()));
    // a stale subscribe must not drop the owner of the page's new load (old waits on a busy send, reload, new load, send ends)
    {
      const osr2 = new OsServices({ cynod: new FakeCynod([]), screen: { displays: () => [], toDip: x => ({ ...x }), fromDip: x => ({ ...x }), onChange: () => {} }, userData: userDataDir, platform: 'linux' });
      const r2 = rig({ begin: (p, pg) => osr2.begin(p, pg) });
      const oc = r2.ctx(full, 'dev.lease.race');
      r2.cynod.hang.add('logs.stream');
      const old = r2.d.dispatch(oc, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
      osr2.resetPlugin('dev.lease.race'); // the page reloads
      r2.core.forgetPage('dev.lease.race', 'main');
      const fresh = r2.d.dispatch(r2.ctx(full, 'dev.lease.race'), { id: 2, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
      r2.cynod.hang.delete('logs.stream');
      r2.cynod.release();
      const [ro, rn] = [await old, await fresh];
      await flush(); r2.cynod.release(); await flush();
      const st = r2.cynod.calls.filter(x => x.method === 'logs.stream').map(x => x.params);
      check('D-logs-lease-stale-keeps-new', code(ro) === 'unavailable' && rn.result === true && r2.core.holds('dev.lease.race') && j(st.at(-1)) === j({ lines: true, events: false }), `${code(ro)} ${j(st)}`);
    }
    // a lease send that fails does not fail the subscription; the sidecar restart sends it again
    const f = rig();
    f.cynod.handlers['logs.stream'] = () => { throw Object.assign(new Error('x'), { code: 'sidecar_down' }); };
    const fc = f.ctx(full, 'dev.lease.fail');
    check('D-logs-lease-down', (await f.d.dispatch(fc, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } })).result === true && f.core.holds('dev.lease.fail'));
    delete f.cynod.handlers['logs.stream'];
    await flush();
    const failedSends = f.cynod.calls.filter(x => x.method === 'logs.stream').length; // a failed send is tried again by the subscribe's own second want
    f.events.emit('cynod.started');
    await flush();
    check('D-logs-lease-restart', failedSends >= 1 && f.cynod.calls.filter(x => x.method === 'logs.stream').length === failedSends + 1, String(failedSends));
  }

  // D-logs-vault-cache: 1000 lines cause at most one vault.list
  {
    const t = rig();
    const c = t.ctx(full, 'dev.cache');
    await t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    await flush();
    for (let i = 0; i < 1000; i++) t.events.emit('gamelog.line', { characterId: 1 + (i % 2), text: `l${i}` });
    check('D-logs-vault-cache', t.cynod.calls.filter(x => x.method === 'vault.list').length === 1 && c.sent.length === 1000,
      `${t.cynod.calls.filter(x => x.method === 'vault.list').length} lists, ${c.sent.length} delivered`);
    // a sidecar restart refreshes too
    t.events.emit('cynod.started');
    await flush();
    check('D-logs-vault-restart', t.cynod.calls.filter(x => x.method === 'vault.list').length === 2);
    // refreshes never overlap: a burst of changes while one is running is one more refresh at most
    for (let i = 0; i < 50; i++) t.events.emit('vault.changed', {});
    await flush();
    check('D-logs-vault-coalesce', t.cynod.calls.filter(x => x.method === 'vault.list').length <= 4);
  }

  // D-logs-stall: vault.list never answers; lines are dropped, not queued
  {
    const t = rig();
    t.cynod.hang.add('vault.list');
    const c = t.ctx(full, 'dev.stall');
    await t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    await flush();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20000; i++) t.events.emit('gamelog.line', { characterId: 1, text: 'x'.repeat(200) });
    await flush();
    const grown = process.memoryUsage().heapUsed - before;
    check('D-logs-stall', c.sent.length === 0 && t.cynod.calls.filter(x => x.method === 'vault.list').length === 1 && grown < 20_000_000,
      `delivered ${c.sent.length}, lists ${t.cynod.calls.filter(x => x.method === 'vault.list').length}, heap +${grown}`);
  }

  // D-logs-vault-removed-hang: after vault.changed nothing is delivered until a fresh answer arrives
  {
    const t = rig();
    const c = t.ctx(full, 'dev.hang');
    await t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    await flush();
    t.events.emit('gamelog.line', { characterId: 3, text: 'before' });
    t.cynod.hang.add('vault.list');
    t.cynod.vault = t.cynod.vault.filter(x => x.id !== 3);
    t.events.emit('vault.changed', {});
    await flush();
    t.events.emit('gamelog.line', { characterId: 3, text: 'removed' });
    t.events.emit('gamelog.line', { characterId: 1, text: 'other' });
    check('D-logs-vault-removed-hang', c.sent.length === 1 && j(c.sent[0]).includes('before'), j(c.sent));
    t.cynod.hang.delete('vault.list');
    t.cynod.release();
    await flush();
    t.events.emit('gamelog.line', { characterId: 3, text: 'removed2' });
    t.events.emit('gamelog.line', { characterId: 1, text: 'other2' });
    check('D-logs-fresh-after-hang', c.sent.length === 2 && j(c.sent[1]).includes('other2'), j(c.sent));
  }

  // D-logs-generation: a refresh that started before the change must not install its (stale) result
  {
    const t = rig();
    t.cynod.hang.add('vault.list');
    const c = t.ctx(full, 'dev.gen');
    await t.d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } }); // refresh 1 starts, sees 1,2,3
    t.cynod.vault = t.cynod.vault.filter(x => x.id !== 3);
    t.events.emit('vault.changed', {});
    t.cynod.hang.delete('vault.list');
    t.cynod.release(); // refresh 1 resolves with the old vault
    await flush();     // ... is discarded; the follow-up refresh sees 1,2
    t.events.emit('gamelog.line', { characterId: 3, text: 'stale' });
    t.events.emit('gamelog.line', { characterId: 2, text: 'fine' });
    check('D-logs-generation', c.sent.length === 1 && j(c.sent[0]).includes('fine') &&
      t.cynod.calls.filter(x => x.method === 'vault.list').length === 2, `${j(c.sent)} lists ${t.cynod.calls.filter(x => x.method === 'vault.list').length}`);
  }

  // forget() ends a plugin's subscription; a method name is registered once
  {
    const d = new Dispatcher();
    const events = new EventEmitter();
    const core = registerCoreMethods(d, { testBuild: false, onReport: () => {}, cynodEvents: events, userData: userDataDir, contributions: contributions(), services: noServices() });
    const sent: unknown[] = [];
    const c: CallCtx = { manifest: manifest('dev.gone'), granted: full, cynod: new FakeCynod(), emit: (_e, data) => { sent.push(data); } };
    await d.dispatch(c, { id: 1, method: 'logs.subscribe', params: { kind: 'gamelogs' } });
    await flush();
    core.forget('dev.gone');
    events.emit('gamelog.line', { characterId: 1, text: 'x' });
    check('D-logs-forget', sent.length === 0);
    let threw = false;
    try { d.register({ name: 'host.capabilities', feature: 'host', pick: () => ({}), run: async () => 1 }); } catch { threw = true; }
    check('D-register-twice', threw);
  }

  // D-logs-kind-not-granted: a kind the grant does not list is the reply of an unknown method, and nothing is subscribed
  {
    const t = rig();
    const unknown = await t.call(full, 'nope.nope', {});
    const gameOnly = grant({ characters: 'all', logs: ['gamelogs'] });
    const chatOnly = grant({ characters: 'all', logs: ['chatlogs'] });
    const both = grant({ characters: 'all', logs: ['gamelogs', 'chatlogs'] });
    const a = await t.call(gameOnly, 'logs.subscribe', { kind: 'chatlogs' });     // namespace granted, kind not
    const b = await t.call(chatOnly, 'logs.subscribe', { kind: 'gamelogs' });     // chatlogs alone: no namespace at all
    const c = await t.call(chatOnly, 'logs.subscribe', { kind: 'chatlogs' });
    const e = await t.call(both, 'logs.subscribe', { kind: 'chatlogs' });         // granted, but this host streams gamelogs only
    const bad = await t.call(both, 'logs.subscribe', { kind: 'gamelog' });        // the old spelling is not a kind
    const ok = await t.call(both, 'logs.subscribe', { kind: 'gamelogs' });
    const shape = (r: Reply) => j({ code: r.error?.code, message: r.error?.message });
    check('D-logs-kind-not-granted', [a, b, c, e].every(r => r.error?.code === 'not_permitted' && r.error.message === 'logs.subscribe') &&
      unknown.error?.code === 'not_permitted' && shape(a) === shape(b) && code(bad) === 'bad_params' && ok.result === true &&
      t.cynod.calls.filter(x => x.method === 'logs.stream').length === 1, [a, b, c, e, bad, ok].map(err).join(' '));
    // a chatlogs-only grant never sees the namespace
    const caps = (await t.call(chatOnly, 'host.capabilities')).result as { features: Record<string, boolean> };
    check('D-logs-chatlogs-no-namespace', caps.features.logs === false);
    // the plugin that was refused receives no lines
    const x = t.ctx(gameOnly, 'dev.test.refused');
    await t.d.dispatch(x, { id: 1, method: 'logs.subscribe', params: { kind: 'chatlogs' } });
    await flush();
    t.events.emit('gamelog.line', { characterId: 1, text: 'leak?' });
    await flush();
    check('D-logs-kind-no-lines', x.sent.length === 0);
  }

  // D-inbound-too-large: params over 2 MiB are refused before any JSON work, and the plugin keeps working
  {
    const t = rig();
    const realStringify = JSON.stringify;
    let stringified = 0;
    JSON.stringify = ((...a: Parameters<typeof JSON.stringify>) => { stringified++; return realStringify(...a); }) as typeof JSON.stringify;
    let huge: Reply, bigBuf: Reply, wide: Reply, cyc: Reply, many: Reply, viewOver: Reply, dataViewOver: Reply;
    try {
      huge = await t.call(full, 'storage.set', { key: 'k', value: 'x'.repeat(3 * 1024 * 1024) });
      bigBuf = await t.call(full, 'storage.set', { key: 'k', value: new Uint8Array(3 * 1024 * 1024) });
      wide = await t.call(full, 'storage.set', { key: 'k', value: new Array(5_000_000).fill(0) });
      const cycle: Record<string, unknown> = {}; cycle.self = cycle;
      cyc = await t.call(full, 'storage.set', { key: 'k', value: cycle });
      many = await t.call(full, 'storage.set', { key: 'k', value: Array.from({ length: 300_000 }, (_, i) => ({ i })) });
      // A 1-byte view over a 3 MiB buffer is 3 MiB on the wire (structured clone copies the whole buffer)
      viewOver = await t.call(full, 'storage.set', { key: 'k', value: new Uint8Array(new ArrayBuffer(3 * 1024 * 1024), 0, 1) });
      dataViewOver = await t.call(full, 'storage.set', { key: 'k', value: new DataView(new ArrayBuffer(3 * 1024 * 1024), 0, 1) });
    } finally { JSON.stringify = realStringify; }
    check('D-inbound-too-large', [huge, bigBuf, wide, many].every(r => r.error?.code === 'too_large') && code(cyc) !== 'ok' && stringified === 0, [huge, bigBuf, wide, cyc, many].map(err).join(' ') + ` stringified=${stringified}`);
    check('D-inbound-view-whole-buffer', [viewOver, dataViewOver].every(r => r.error?.code === 'too_large'), [viewOver, dataViewOver].map(err).join(' '));
    {   // A BigInt is sent in full by structured clone, a boxed String of 64M characters throws in Object.keys: both are too_large, and a walk that throws never rejects dispatch
      const big = 1n << 30_000_000n;
      const bi = await t.call(full, 'storage.set', { key: 'k', value: [big, big, big, big, big, big, big, big] });
      const boxed = await t.call(full, 'storage.set', { key: 'k', value: new String('x'.repeat(64 * 1024 * 1024)) });
      const throws = await t.call(full, 'storage.set', { key: 'k', value: Object.defineProperty({}, 'x', { enumerable: true, get() { throw new Error('boom'); } }) });
      check('D-inbound-bigint-boxed-string-walk-throw', [bi, boxed, throws].every(r => r.error?.code === 'too_large'), [bi, boxed, throws].map(err).join(' '));
    }
    check('D-inbound-ungranted-first', code(await t.call(grant(), 'esi.get', { characterId: 1, path: 'x'.repeat(3 * 1024 * 1024) })) === 'not_permitted');
    const fine = await t.call(full, 'storage.set', { key: 'k', value: 'y'.repeat(900 * 1024) });
    check('D-inbound-under-cap', fine.result === true && (await t.call(full, 'storage.get', { key: 'k' })).result === 'y'.repeat(900 * 1024));
    const nums = await t.call(grant({ ...full, storageMB: 2 }), 'storage.set', { key: 'k', value: new Array(524287).fill(0) });
    check('D-storage-1mib-numbers', nums.result === true, err(nums));
  }

  { // The registry's DIRECT result (the method answered through another channel, so dispatch posts nothing)
    const reg = await import('./hostapi/registry');
    check('D-direct-result-exported', typeof (reg as Record<string, unknown>).DIRECT !== 'undefined');
    const dd = new reg.Dispatcher();
    dd.register({ name: 'storage.direct', feature: 'storage', pick: x => x, run: async () => reg.DIRECT });
    dd.register({ name: 'storage.plain', feature: 'storage', pick: x => x, run: async () => 5 });
    dd.register({ name: 'storage.fails', feature: 'storage', pick: x => x, run: async () => { throw reg.fail('unavailable', 'the database process stopped'); } });
    const ctx = { manifest: { id: 'dev.evecyno.d' } as never, granted: emptyGranted(), cynod: { call: async () => undefined as never }, emit: () => undefined };
    const r1 = await dd.dispatch(ctx, { id: 1, method: 'storage.direct' }), r2 = await dd.dispatch(ctx, { id: 2, method: 'storage.plain' }), r3 = await dd.dispatch(ctx, { id: 3, method: 'storage.fails' });
    check('D-direct-posts-nothing-on-success-and-an-error-still-replies', r1.direct === true && r1.result === undefined && r1.error === undefined && r2.direct === undefined && r2.result === 5 && r3.error?.code === 'unavailable' && r3.error.message === 'the database process stopped', JSON.stringify([r1, r2, r3]));
  }

  { // API 1.27.0: a host `unavailable` error may carry `retryAt` (epoch ms, the market.hubs back-off) and the reply passes it on. Only a host error,
    // only the code `unavailable`, only a whole number of at least 0; every other error replies { code, message } as before.
    const reg = await import('./hostapi/registry');
    const until = (reg as Record<string, unknown>).unavailableUntil as ((message: string, retryAt: number) => Error) | undefined;
    check('D-retry-at-helper-exported', typeof until === 'function');
    if (typeof until === 'function') {
      const dd = new reg.Dispatcher();
      const throwers: Record<string, () => unknown> = {
        'storage.until': () => until('no table yet', 1_763_250_000_000),
        'storage.foreign': () => Object.assign(new Error('x'), { code: 'unavailable', retryAt: 5 }),        // not a host error: no retryAt
        'storage.badcode': () => Object.assign(reg.fail('bad_params', 'y'), { retryAt: 5 }),                  // another code: no retryAt
        'storage.fraction': () => Object.assign(reg.fail('unavailable', 'z'), { retryAt: 1.5 }),             // not a whole number
        'storage.negative': () => Object.assign(reg.fail('unavailable', 'z'), { retryAt: -1 }),
        'storage.text': () => Object.assign(reg.fail('unavailable', 'z'), { retryAt: '5' }),
        'storage.plainfail': () => reg.fail('unavailable', 'z'),
      };
      for (const [name, t] of Object.entries(throwers)) dd.register({ name, feature: 'storage', pick: x => x, run: async () => { throw t(); } });
      const ctx = { manifest: { id: 'dev.evecyno.d' } as never, granted: emptyGranted(), cynod: { call: async () => undefined as never }, emit: () => undefined };
      const replies: Record<string, unknown> = {};
      let n = 0;
      for (const name of Object.keys(throwers)) replies[name] = (await dd.dispatch(ctx, { id: ++n, method: name })).error;
      check('D-retry-at-passes-on-a-host-unavailable', JSON.stringify(replies['storage.until']) === '{"code":"unavailable","message":"no table yet","retryAt":1763250000000}', JSON.stringify(replies['storage.until']));
      check('D-retry-at-nowhere-else', ['storage.foreign', 'storage.badcode', 'storage.fraction', 'storage.negative', 'storage.text', 'storage.plainfail'].every(k => {
        const e = replies[k] as Record<string, unknown> | undefined; return e !== undefined && Object.keys(e).sort().join() === 'code,message';
      }), JSON.stringify(replies));
    }
  }

  // D-vaultcache: names and ids from one answer; fail closed; a stale refresh never installs; a restart makes it unknown again
  {
    const cy = new FakeCynod([{ id: 90000001, name: 'Pilot One' }]);
    const ev = new EventEmitter();
    const vc = new VaultCache(ev, () => cy);
    check('D-vaultcache-unknown', vc.ids() === null && vc.idByName() === null);
    await vc.settled();
    check('D-vaultcache-names', vc.idByName()?.get('Pilot One') === 90000001 && vc.ids()?.has(90000001) === true && !j([...vc.idByName()!]).includes('secret'));
    cy.vault = [{ id: 5, name: 'Ąśka Test' }];
    ev.emit('vault.changed');
    check('D-vaultcache-fail-closed', vc.ids() === null);
    await vc.settled();
    check('D-vaultcache-refreshed', vc.ids()?.has(5) === true && !vc.ids()!.has(90000001));
    cy.hang.add('vault.list');
    ev.emit('cynod.started');
    cy.vault = [{ id: 6, name: 'Late' }];
    ev.emit('vault.changed');
    cy.hang.delete('vault.list');
    cy.release();
    await flush();
    check('D-vaultcache-stale-refresh', vc.ids() === null || !vc.ids()!.has(5), j([...(vc.ids() ?? [])]));
  }

  // ---- the windows namespace ------------------------------------------------------------------------------
  {
    const winGrant = (over: Partial<Granted> = {}) => grant({ flags: { ...emptyGranted().flags, windowThumbnails: true }, ...over });
    const W = (id: number, name: string, over: Partial<SnapWindow> = {}): SnapWindow =>
      ({ id, kind: 'client', title: `EVE - ${name}`, character: name, x: 10 * id, y: 20, w: 400, h: 300, minimized: false, ...over });
    type NativeLog = string[];
    const osRig = (opts: { platform?: NodeJS.Platform; native?: NativeWindows; vault?: { id: number; name: string }[]; builtIn?: string[] } = {}) => {
      const clock = { t: 1_000_000 };
      const cynod = new FakeCynod(opts.vault ?? []);
      cynod.desktop = { windows: [W(101, 'Pilot One'), W(102, 'Ąśka Test')], active: 101 };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osrig-'));
      const screenFns: (() => void)[] = [];
      const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, primary: true }];
      const dp = new Dispatcher({ now: () => clock.t });
      const vault = new VaultCache(cynod, () => cynod);
      const svc = new OsServices({
        cynod, screen: { displays: () => displays, toDip: r => ({ ...r }), fromDip: r => ({ ...r }), onChange: f => { screenFns.push(f); } }, userData: dir,
        platform: opts.platform ?? 'linux', now: () => clock.t, vault, native: opts.native ? () => opts.native! : undefined,
        session: { type: 'x11', xDisplay: true }, sleep: async () => undefined, // an X11 session whatever this machine runs; the setBounds read-back does not wait
      });
      registerOsMethods(dp, svc, id => (opts.builtIn ?? []).includes(id));
      const ctx = (g: Granted, id = 'dev.test.win'): Ctx => {
        const sent: [string, unknown][] = [];
        return { manifest: manifest(id), granted: g, cynod, page: { key: 'main' }, emit: (e: string, data: unknown) => { sent.push([e, data]); }, sent };
      };
      let n = 0;
      const call = (c: Ctx, method: string, params?: unknown) => { clock.t += 20; return dp.dispatch(c, { id: ++n, method, params }); };
      const calls = (m: string) => cynod.calls.filter(x => x.method === m);
      return { clock, cynod, svc, ctx, call, calls, screenFns, displays, dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
    };
    const gesture = (t: ReturnType<typeof osRig>, id = 'dev.test.win', n = 1) => { for (let i = 0; i < n; i++) t.svc.credits.grant(id); };

    // D-ungranted: no window feature, no namespace: the reply of an unknown method
    {
      const t = osRig();
      const c = t.ctx(grant());
      const r = await t.call(c, 'windows.list');
      check('D-windows-ungranted', err(r) === 'not_permitted|windows.list' && t.cynod.calls.length === 0, err(r));
      for (const flag of ['overlays', 'hotkeys', 'windowThumbnails'] as const) {
        const ok = await t.call(t.ctx(grant({ flags: { ...emptyGranted().flags, [flag]: true } })), 'windows.list');
        check(`D-windows-granted-by-${flag}`, Array.isArray(ok.result) && (ok.result as unknown[]).length === 2, err(ok));
      }
      t.done();
    }

    // D-hotkeys: absent without the grant (the reply of an unknown method); main page only; the dispatcher reaches the service
    {
      const t = osRig();
      const hkGrant = grant({ flags: { ...emptyGranted().flags, hotkeys: true } });
      const none = await Promise.all(['hotkeys.register', 'hotkeys.list', 'hotkeys.clear'].map(m => t.call(t.ctx(grant()), m, { bindings: [] })));
      const mc = t.ctx(hkGrant), oc = { ...t.ctx(hkGrant), page: { key: 'overlay:1', overlayId: 1 } } as Ctx;
      const reg = await t.call(oc, 'hotkeys.register', { bindings: [] }), clr = await t.call(oc, 'hotkeys.clear');
      const ok = await t.call(mc, 'hotkeys.register', { bindings: [{ id: 'a', chord: 'Control+F1' }] });
      check('D-hotkeys', none.every((r, i) => err(r) === `not_permitted|${['hotkeys.register', 'hotkeys.list', 'hotkeys.clear'][i]}`) && err(reg) === 'not_permitted|hotkeys belong to the main page' && err(clr).startsWith('not_permitted') &&
        Array.isArray(ok.result) && (ok.result as { ok: boolean }[]).length === 1 && (await t.call(mc, 'hotkeys.list')).result !== undefined && (await t.call(mc, 'hotkeys.clear')).result === true &&
        err(await t.call(mc, 'hotkeys.register', { bindings: 'x' })).startsWith('bad_params'), [none.map(err), err(reg), err(ok)].join(' '));
      t.done();
    }

    // D-list: names only without a network host; keys for everyone; ids only for allowed vault characters; no hash
    {
      const t = osRig({ vault: [{ id: 90000001, name: 'Pilot One' }] });
      const quiet = await t.call(t.ctx(winGrant({ characters: 'all' })), 'windows.list');
      const a = quiet.result as { character?: string; characterId?: number; key: string | null; active: boolean; bounds: { width: number } }[];
      check('D-list-names', a[0].character === 'Pilot One' && a[1].character === 'Ąśka Test' && a[0].characterId === 90000001 && a[1].characterId === undefined &&
        /^[0-9a-f]{32}$/.test(a[0].key ?? '') && a[0].active && !a[1].active && a[0].bounds.width === 400 && !j(quiet).includes('secret'), j(quiet));
      const net = await t.call(t.ctx(winGrant({ network: ['https://x.example'] })), 'windows.list');
      check('D-list-no-names-with-network', !j(net).includes('Pilot') && !j(net).includes('Ąśka') && !j(net).includes('character'), j(net));
      const noChars = await t.call(t.ctx(winGrant()), 'windows.list');
      check('D-list-no-id-without-characters', !j(noChars).includes('characterId'), j(noChars));
      const other = await t.call(t.ctx(winGrant(), 'dev.test.other'), 'windows.list');
      check('D-list-key-per-plugin', (other.result as { key: string }[])[0].key !== (noChars.result as { key: string }[])[0].key);
      t.done();
    }

    // D-displays and displaysChanged
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      const d = await t.call(c, 'windows.displays');
      await t.call(c, 'windows.subscribe');
      t.screenFns.forEach(f => f());
      check('D-displays', (d.result as { primary: boolean }[])[0].primary === true && c.sent.some(([e]) => e === 'windows.displaysChanged'), j(d));
      t.done();
    }

    // D-focus: gestures
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      const r = await t.call(c, 'windows.focus', { id: 102 });
      check('D-focus-no-gesture', err(r) === 'not_permitted|no user gesture' && t.calls('windows.focus').length === 0 && t.calls('windows.snapshot').length === 0, err(r));
      gesture(t);
      const unlisted = await t.call(c, 'windows.focus', { id: 999 });
      const later = await t.call(c, 'windows.focus', { id: 102 });
      check('D-focus-unlisted', code(unlisted) === 'not_found' && later.result === true && j(t.calls('windows.focus')[0].params) === j({ id: 102, extra: [] }), `${err(unlisted)} ${err(later)}`);
      gesture(t);
      const one = await t.call(c, 'windows.focus', { id: 101 });
      const two = await t.call(c, 'windows.focus', { id: 101 });
      check('D-focus-one-per-gesture', one.result === true && err(two) === 'not_permitted|no user gesture', `${err(one)} ${err(two)}`);
      check('D-focus-bad-params', code(await t.call(c, 'windows.focus', { id: '1' })) === 'bad_params' && code(await t.call(c, 'windows.focus')) === 'bad_params');
      gesture(t, 'dev.test.other');
      check('D-focus-credit-is-per-plugin', code(await t.call(c, 'windows.focus', { id: 101 })) === 'not_permitted');
      gesture(t); t.clock.t += 1500;
      check('D-focus-credit-expires', code(await t.call(c, 'windows.focus', { id: 101 })) === 'not_permitted');
      t.done();
    }

    // D-windows-list-only: the `windows` permission lists, it does not take control (API 1.7.0)
    {
      const t = osRig();
      const only = t.ctx(grant({ flags: { ...emptyGranted().flags, windows: true } }));
      gesture(t);
      const list = await t.call(only, 'windows.list');
      const focus = await t.call(only, 'windows.focus', { id: 101 });
      const mini = await t.call(only, 'windows.minimize', { ids: [102] });
      const last = await t.call(only, 'windows.focusLastOther');
      check('D-windows-list-only', !list.error && code(focus) === 'not_permitted' && code(mini) === 'not_permitted' && code(last) === 'not_permitted' &&
        t.calls('windows.focus').length === 0 && t.calls('windows.minimize').length === 0, `${err(focus)} ${err(mini)} ${err(last)}`);
      t.done();
    }

    // D-minimize
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      const inactive = await t.call(c, 'windows.minimize', { ids: [102] });
      check('D-minimize-inactive', inactive.result === true && j(t.calls('windows.minimize')[0].params) === j({ ids: [102], extra: [] }), err(inactive));
      const active = await t.call(c, 'windows.minimize', { ids: [101, 102] });
      check('D-minimize-active', err(active) === 'not_permitted|no user gesture' && t.calls('windows.minimize').length === 1, err(active));
      gesture(t);
      const ok = await t.call(c, 'windows.minimize', { ids: [101] });
      const again = await t.call(c, 'windows.minimize', { ids: [101] });
      check('D-minimize-active-with-gesture', ok.result === true && code(again) === 'not_permitted', `${err(ok)} ${err(again)}`);
      const cap = await t.call(c, 'windows.minimize', { ids: Array.from({ length: 65 }, (_, i) => 1000 + i) });
      check('D-minimize-cap', code(cap) === 'too_large', err(cap));
      check('D-minimize-unlisted', code(await t.call(c, 'windows.minimize', { ids: [102, 4242] })) === 'not_found');
      check('D-minimize-bad-params', code(await t.call(c, 'windows.minimize', { ids: 'x' })) === 'bad_params' && code(await t.call(c, 'windows.minimize', { ids: [1.5] })) === 'bad_params');
      check('D-minimize-inactive-keeps-credit', (() => { gesture(t); return true; })() && (await t.call(c, 'windows.minimize', { ids: [102] })).result === true && t.svc.credits.has('dev.test.win'));
      t.done();
    }

    // D-focusLastOther: the last non-zero active window that is not listed
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      gesture(t);
      const none = await t.call(c, 'windows.focusLastOther');
      check('D-focuslastother-none', code(none) === 'not_found' && t.svc.credits.has('dev.test.win') && t.calls('windows.focusOther').length === 0, err(none));
      t.cynod.desktop.active = 7777;
      await t.svc.windows.snapshot();
      t.cynod.desktop.active = 0;
      const ok = await t.call(c, 'windows.focusLastOther');
      check('D-focuslastother', ok.result === true && j(t.calls('windows.focusOther')[0].params) === j({ id: 7777, extra: [] }), err(ok));
      check('D-focuslastother-needs-gesture', err(await t.call(c, 'windows.focusLastOther')) === 'not_permitted|no user gesture');
      t.done();
    }

    // D-windows-1-29 (API 1.29.0): extraClasses, moveSupport and setBounds reach the dispatcher with their shape and rights rules and the host
    // answers them (the move itself, its credit and its read-back are selftest-windows' MV-* checks).
    {
      const t = osRig();
      const items = [{ id: 101, bounds: { x: 10, y: 20, width: 400, height: 300 } }];
      const only = t.ctx(grant({ flags: { ...emptyGranted().flags, windows: true } }));
      gesture(t);
      const listOnly = await Promise.all([t.call(only, 'windows.extraClasses'), t.call(only, 'windows.moveSupport'), t.call(only, 'windows.setBounds', { items })]);
      check('D-windows-1-29-list-only: the windows permission alone gets none of the three', listOnly.every(r => err(r) === 'not_permitted|the windows permission alone only lists windows'), listOnly.map(err).join(' '));
      const quiet = t.ctx(winGrant());
      const net = await t.call(t.ctx(winGrant({ network: ['https://x.example'] })), 'windows.extraClasses');
      const svc = await t.call({ ...t.ctx(winGrant()), manifest: { ...manifest('dev.test.win'), contributes: { services: [{ id: 'a.b', version: '1.0.0', methods: {} }] } } as unknown as ManifestV1 }, 'windows.extraClasses');
      const ok = await t.call(quiet, 'windows.extraClasses');
      check('D-extraclasses-send-out: a plugin that can send data out (a network host, a provided service) is not_permitted; one that cannot gets the user\'s classes (none here)',
        err(net) === 'not_permitted|window classes go only to a plugin that cannot send data out' && err(svc) === err(net) && j(ok.result) === '[]', `${err(net)} ${err(svc)} ${err(ok)}`);
      const ms = await t.call(quiet, 'windows.moveSupport');
      check('D-movesupport: answers a WindowMoveSupport without a gesture (an X11 session moves windows)', j(ms.result) === j({ supported: true }) && t.cynod.calls.every(x => x.method !== 'windows.setBounds'), err(ms));
      const bad = await Promise.all([
        undefined, { items: 'x' }, { items: [{ id: 101 }] }, { items: [{ id: '101', bounds: items[0].bounds }] }, { items: [{ id: 101, bounds: { ...items[0].bounds, x: Infinity } }] },
        { items: [{ id: 101, bounds: { ...items[0].bounds, width: 0 } }] }, { items: [{ id: 101, bounds: { ...items[0].bounds, height: 0.5 } }] }, { items: [items[0], { id: 101, bounds: items[0].bounds }] },
        { items: [{ id: 101, bounds: { ...items[0].bounds, y: '20' } }] },
      ].map(p => t.call(quiet, 'windows.setBounds', p)));
      check('D-setbounds-bad-params: not a list, no bounds, a bad id, a coordinate that is not finite, a size under 1x1, an id given twice', bad.every(r => code(r) === 'bad_params'), bad.map(err).join(' '));
      const big = await t.call(quiet, 'windows.setBounds', { items: Array.from({ length: 65 }, (_, i) => ({ id: 1000 + i, bounds: items[0].bounds })) });
      check('D-setbounds-too-large: more than 64 items', code(big) === 'too_large', err(big));
      const overlay = await t.call({ ...quiet, page: { key: 'overlay:1', overlayId: 1 } } as Ctx, 'windows.setBounds', { items });
      check('D-setbounds-overlay-page: a call from an overlay page is not_permitted', err(overlay) === 'not_permitted|window moves belong to the main page', err(overlay));
      t.svc.pagePress('dev.test.win', true);
      const none = await t.call(quiet, 'windows.setBounds', { items: [] });
      const main = await t.call(quiet, 'windows.setBounds', { items });
      check('D-setbounds-not-built-in (H3): a well-formed main-page call of a plugin that is not built in is not_permitted, sends nothing to cynod and keeps the act',
        err(main) === 'not_permitted|window moves are for built-in plugins' && err(none) === err(main) && t.cynod.calls.every(x => !/bounds|move/i.test(x.method)) && t.svc.moveCredits.has('dev.test.win'),
        `${err(main)} ${t.cynod.calls.map(x => x.method).join()}`);
      t.done();
    }
    {
      // A built-in plugin on a system that moves no windows (macOS): moveSupport says platform, setBounds is unavailable after its checks, sends nothing and keeps the act.
      const t = osRig({ platform: 'darwin', builtIn: ['dev.test.win'] });
      const quiet = t.ctx(grant({ flags: { ...emptyGranted().flags, windowThumbnails: true } }));
      const ms = await t.call(quiet, 'windows.moveSupport');
      const noAct = await t.call(quiet, 'windows.setBounds', { items: [{ id: 101, bounds: { x: 10, y: 20, width: 400, height: 300 } }] });
      t.svc.pagePress('dev.test.win', true);
      const main = await t.call(quiet, 'windows.setBounds', { items: [{ id: 101, bounds: { x: 10, y: 20, width: 400, height: 300 } }] });
      check('D-setbounds-unavailable (H3): where moveSupport says no, a built-in plugin\'s call with an act is unavailable, sends nothing to cynod and keeps the act; without an act it is not_permitted',
        j(ms.result) === j({ supported: false, why: 'platform' }) && err(noAct) === 'not_permitted|no user gesture' && code(main) === 'unavailable' &&
        t.cynod.calls.every(x => !/bounds|move|snapshot/i.test(x.method)) && t.svc.moveCredits.has('dev.test.win'), `${j(ms.result)} ${err(noAct)} ${err(main)} ${t.cynod.calls.map(x => x.method).join()}`);
      t.done();
    }
    {
      // A built-in plugin on an X11 session: the call reaches cynod with the outer rectangle in px and answers per item, read back.
      const t = osRig({ builtIn: ['dev.test.win'] });
      t.cynod.handlers['windows.setBounds'] = p => (p as { items: { id: number; x: number; y: number; w: number; h: number }[] }).items.map(it => {
        const w = t.cynod.desktop.windows.find(x => x.id === it.id);
        if (w) Object.assign(w, { x: it.x, y: it.y, w: it.w, h: it.h });
        return { id: it.id, moved: true };
      });
      const quiet = t.ctx(grant({ flags: { ...emptyGranted().flags, windowThumbnails: true } }));
      t.svc.pagePress('dev.test.win', true);
      const r = await t.call(quiet, 'windows.setBounds', { items: [{ id: 102, bounds: { x: 10, y: 20, width: 400, height: 300 } }, { id: 4242, bounds: { x: 0, y: 0, width: 100, height: 100 } }] });
      const sent = t.calls('windows.setBounds')[0]?.params;
      check('D-setbounds-moves (H3): a built-in plugin with a main-page act moves a listed window; an unlisted id is gone; one cynod call',
        j(r.result) === j([{ id: 102, ok: true, bounds: { x: 10, y: 20, width: 400, height: 300 } }, { id: 4242, ok: false, reason: 'gone' }]) &&
        j(sent) === j({ items: [{ id: 102, x: 10, y: 20, w: 400, h: 300 }], extra: [] }) && t.calls('windows.setBounds').length === 1 && !t.svc.moveCredits.has('dev.test.win'),
        `${err(r)} ${j(r.result)} ${j(sent)}`);
      t.done();
    }

    // D-sidecar-errors: the sidecar's own error text and bad_params never reach the plugin as its own
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      t.cynod.handlers['windows.focus'] = () => { throw Object.assign(new Error('bad_params: invalid extra window class /home/x'), { code: 'bad_params' }); };
      gesture(t);
      const a = await t.call(c, 'windows.focus', { id: 101 });
      check('D-focus-sidecar-bad-params', code(a) === 'internal' && !j(a).includes('/home') && !j(a).includes('extra'), j(a));
      t.cynod.handlers['windows.focus'] = () => { throw Object.assign(new Error('not_permitted: not a listed window'), { code: 'not_permitted' }); };
      gesture(t);
      const b = await t.call(c, 'windows.focus', { id: 101 });
      check('D-focus-stale-id', code(b) === 'not_found', j(b));
      t.done();
    }

    // D-watch: the sidecar poll follows the subscribers; re-sent after a restart and when the classes change
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      const watches = () => t.calls('windows.watch').map(x => j(x.params));
      await t.call(c, 'windows.subscribe');
      check('D-watch-start', j(watches()) === j([j({ intervalMs: 250, extra: [] })]) && t.svc.windows.interval() === 250, j(watches()));
      const c2 = t.ctx(winGrant(), 'dev.test.two');
      await t.call(c2, 'windows.subscribe');
      check('D-watch-unchanged', watches().length === 1);
      t.cynod.emit('cynod.started');
      check('D-watch-resend', watches().length === 2 && watches()[1] === watches()[0], j(watches()));
      t.svc.settings.set({ extraWindowClasses: ['gimp'] });
      check('D-watch-resend-extra', watches().length === 3 && watches()[2] === j({ intervalMs: 250, extra: ['gimp'] }), j(watches()));
      t.svc.settings.set({ closeToTray: false });
      check('D-watch-unrelated-setting', watches().length === 3);
      t.cynod.desktop = { windows: [], active: 0 };
      t.cynod.emit('windows.snapshot', t.cynod.desktop);
      check('D-watch-slow-without-clients', t.svc.windows.interval() === 2000 && watches().length === 4 && watches()[3] === j({ intervalMs: 2000, extra: ['gimp'] }), j(watches()));
      t.svc.resetPlugin('dev.test.win');
      check('D-watch-one-left', t.svc.windows.interval() === 2000 && watches().length === 4 && t.svc.holds('dev.test.two') && !t.svc.holds('dev.test.win'));
      t.svc.pageGone('dev.test.two#main');
      check('D-watch-stop', t.svc.windows.interval() === 0 && watches().length === 5 && watches()[4] === j({ intervalMs: 0, extra: ['gimp'] }), j(watches()));
      t.cynod.emit('cynod.started');
      check('D-watch-no-resend-when-idle', watches().length === 5);
      t.done();
    }

    // D-events: changed / activeChanged come from the watch snapshots, per subscriber and without names for a networked plugin
    {
      const t = osRig();
      const quiet = t.ctx(winGrant()), net = t.ctx(winGrant({ network: ['https://x.example'] }), 'dev.test.net');
      await t.call(quiet, 'windows.subscribe');
      await t.call(net, 'windows.subscribe');
      t.cynod.emit('windows.snapshot', t.cynod.desktop);
      check('D-events-baseline-silent', quiet.sent.length === 0, j(quiet.sent));
      t.cynod.desktop = { windows: [W(101, 'Pilot One'), W(102, 'Ąśka Test', { minimized: true })], active: 101 };
      t.cynod.emit('windows.snapshot', t.cynod.desktop);
      check('D-events-changed', quiet.sent.map(x => x[0]).join() === 'windows.changed' && (quiet.sent[0][1] as { minimized: boolean }[])[1].minimized === true, j(quiet.sent.map(x => x[0])));
      t.cynod.desktop = { windows: [W(101, 'Pilot One'), W(102, 'Ąśka Test', { minimized: true })], active: 102 };
      t.cynod.emit('windows.snapshot', t.cynod.desktop);
      check('D-events-active', j(quiet.sent.at(-1)) === j(['windows.activeChanged', { id: 102 }]) && quiet.sent.length === 3, j(quiet.sent.map(x => x[0])));
      t.cynod.desktop = { windows: [W(101, 'Pilot One')], active: 5555 };
      t.cynod.emit('windows.snapshot', t.cynod.desktop);
      check('D-events-other-app-active', j(quiet.sent.at(-1)) === j(['windows.activeChanged', { id: null }]));
      check('D-events-no-names-with-network', !j(net.sent).includes('Pilot') && !j(net.sent).includes('Ąśka') && net.sent.length > 0);
      const late = t.ctx(winGrant(), 'dev.test.late');
      await t.call(late, 'windows.subscribe');
      t.cynod.emit('windows.snapshot', t.cynod.desktop);
      check('D-events-late-subscriber-silent', late.sent.length === 0, j(late.sent));
      // a closed port: the emit throws and the service keeps going
      const dead = t.ctx(winGrant(), 'dev.test.dead');
      await t.call(dead, 'windows.subscribe');
      dead.emit = () => { throw new Error('port closed'); };
      t.cynod.desktop = { windows: [], active: 0 };
      let threw = false;
      try { t.cynod.emit('windows.snapshot', t.cynod.desktop); } catch { threw = true; }
      check('D-events-closed-port', !threw && quiet.sent.at(-1)![0] === 'windows.changed');
      t.done();
    }

    // A plugin that consumes or provides services gets no names; the epoch guards a subscribe that races a reload
    {
      const t = osRig();
      const consumer = t.ctx(winGrant({ services: { 'a.b': { range: '^1', provider: 'x.y' } } }), 'dev.test.consumer');
      const provider = t.ctx(winGrant(), 'dev.test.provider');
      provider.manifest = { id: 'dev.test.provider', contributes: { services: [{ id: 'a.b', version: '1.0.0', methods: {} }] } } as unknown as ManifestV1;
      const a = await t.call(consumer, 'windows.list'), b = await t.call(provider, 'windows.list');
      check('D-list-services-no-name', !j(a).includes('Pilot') && !j(b).includes('Pilot') && !j(a).includes('Ąśka') && !j(b).includes('Ąśka') && j(a).includes('"key"') && j(b).includes('"key"'));

      // a subscribe whose snapshot is still in flight when the page is reset installs nothing
      const c = t.ctx(winGrant());
      t.cynod.hang.add('windows.snapshot');
      const pending = t.call(c, 'windows.subscribe');
      await flush();
      t.svc.resetPlugin('dev.test.win');
      t.cynod.hang.delete('windows.snapshot');
      t.cynod.release();
      const r = await pending;
      check('D-subscribe-reload-race', code(r) === 'unavailable' && t.svc.windows.interval() === 0 && !t.svc.holds('dev.test.win') && t.calls('windows.watch').length === 0, err(r));
      const fresh = await t.call(t.ctx(winGrant()), 'windows.subscribe');
      check('D-subscribe-after-reset', fresh.result === true && t.svc.holds('dev.test.win'));
      t.done();
    }

    // reset clears subscriptions AND credits; the cynod snapshot error text never reaches the plugin
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      await t.call(c, 'windows.subscribe');
      gesture(t, 'dev.test.win', 2);
      check('D-reset-precondition', t.svc.holds('dev.test.win') && t.svc.credits.has('dev.test.win') && t.svc.windows.interval() > 0);
      t.svc.resetPlugin('dev.test.win');
      check('D-reset-clears', !t.svc.holds('dev.test.win') && !t.svc.credits.has('dev.test.win') && t.svc.windows.interval() === 0);
      t.cynod.handlers['windows.snapshot'] = () => { throw Object.assign(new Error('bad_params: invalid extra window class /home/x'), { code: 'bad_params' }); };
      const e = await t.call(c, 'windows.list');
      check('D-list-sidecar-error-hidden', code(e) === 'internal' && !j(e).includes('/home') && !j(e).includes('extra'), j(e));
      t.done();
    }

    // one credit, two parallel focus calls: exactly one succeeds
    {
      const t = osRig();
      const c = t.ctx(winGrant());
      gesture(t);
      const both = await Promise.all([t.call(c, 'windows.focus', { id: 101 }), t.call(c, 'windows.focus', { id: 102 })]);
      check('D-focus-parallel-one-credit', both.filter(r => r.result === true).length === 1 && both.filter(r => code(r) === 'not_permitted').length === 1 && t.calls('windows.focus').length === 1, both.map(err).join(' '));
      t.done();
    }

    // after a sidecar restart the subscribers get the list again, with characterId once the vault is known
    {
      const t = osRig({ vault: [{ id: 90000001, name: 'Pilot One' }] });
      const c = t.ctx(winGrant({ characters: 'all' }));
      await t.call(c, 'windows.subscribe');
      await flush();
      t.cynod.desktop = { windows: [W(101, 'Pilot One'), W(102, 'Ąśka Test', { minimized: true })], active: 101 };
      const lists = () => c.sent.filter(([e]) => e === 'windows.changed').map(x => x[1] as { id: number; characterId?: number }[]);
      // The vault answer is held while the sidecar restarts: the list must wait for it (a list sent now would carry no characterId).
      t.cynod.hang.add('vault.list');
      t.cynod.emit('cynod.started');
      await flush(); await flush();
      const early = lists().length;
      t.cynod.hang.delete('vault.list');
      t.cynod.release();
      await flush(); await flush();
      check('D-restart-resends-list', early === 0 && lists().length >= 1 && lists().at(-1)!.find(x => x.id === 101)?.characterId === 90000001,
        `early=${early} ${j(lists().map(l => l.map(x => x.characterId)))}`);
      t.done();
    }

    // D-win32: the Windows focus path runs under test with a fake native layer
    {
      const log: NativeLog = [];
      let iconic = false, refuse = false, alive = true;
      const native: NativeWindows = {
        isIconic: () => iconic, isWindow: () => alive, showWindow: (_h, cmd) => { log.push(`show ${cmd}`); },
        focusWindow: () => { log.push('focus'); return !refuse; }, hwndFromId: id => BigInt(id),
      };
      const t = osRig({ platform: 'win32', native });
      const c = t.ctx(winGrant());
      gesture(t);
      const plain = await t.call(c, 'windows.focus', { id: 102 });
      check('D-win32-focus', plain.result === true && j(log) === j(['focus']) && t.calls('windows.focus').length === 0, err(plain));
      log.length = 0; iconic = true; gesture(t);
      await t.call(c, 'windows.focus', { id: 102 });
      check('D-win32-restores-minimized', j(log) === j(['show 9', 'focus']), j(log));
      log.length = 0; refuse = true; gesture(t);
      const refused = await t.call(c, 'windows.focus', { id: 102 });
      check('D-win32-refused', err(refused) === 'unavailable|refused by the OS', err(refused));
      refuse = false; log.length = 0; gesture(t);
      check('D-win32-unlisted', code(await t.call(c, 'windows.focus', { id: 31337 })) === 'not_found' && log.length === 0 && t.svc.credits.has('dev.test.win'));
      t.cynod.desktop.active = 888; await t.svc.windows.snapshot(); t.cynod.desktop.active = 0;
      alive = false; log.length = 0;
      check('D-win32-lastother-gone', code(await t.call(c, 'windows.focusLastOther')) === 'not_found' && !log.includes('focus') && t.svc.credits.has('dev.test.win'));
      alive = true;
      check('D-win32-lastother', (await t.call(c, 'windows.focusLastOther')).result === true && j(log) === j(['focus']) && t.calls('windows.focusOther').length === 0, j(log));
      t.done();
    }
  }

  // ---- the overlays namespace ---------------------------------------------------------------------------------------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovrig-'));
    const clock = { t: 1_000_000 };
    const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, primary: true }];
    const man = { id: 'dev.test.ov', name: 'Ov test', contributes: { overlays: [{ id: 'thumb', entry: 'overlay.html' }] } } as unknown as ManifestV1;
    const opened: { id: number; closed: boolean }[] = [];
    const mainEvents: [string, string, unknown][] = [];
    const fakeWin = () => {
      const w = { closeFns: [] as (() => void)[], b: { x: 0, y: 0, width: 1, height: 1 }, shut: false,
        setBounds(r: object) { w.b = r as typeof w.b; }, getBounds() { return w.b; }, showInactive() {}, hide() {}, moveTop() {}, setIgnoreMouseEvents() {},
        close() { if (!w.shut) { w.shut = true; w.closeFns.forEach(f => f()); } }, handle: () => Buffer.alloc(4), nativeId: () => 0, scaleFactor: () => 1, addView() {},
        onClosed(f: () => void) { w.closeFns.push(f); } };
      return w;
    };
    const svc = new OsServices({
      cynod: new FakeCynod([]), screen: { displays: () => displays, toDip: r => ({ ...r }), fromDip: r => ({ ...r }), onChange: () => {} }, userData: dir, platform: 'linux', now: () => clock.t,
      overlay: {
        factory: o => Object.assign(fakeWin(), { b: o.bounds }),
        openPage: (_p, _w, _e, page) => { const rec = { id: page.overlayId!, closed: false }; opened.push(rec); return { close: () => { rec.closed = true; } }; },
        entryExists: () => true, manifest: () => man,
        storage: () => new (require('./storage').PluginStorage)(path.join(dir, 'storage.json'), 1 << 20, { write: () => {}, setTimer: () => 0, clearTimer: () => {} }),
        emitMain: (p, e, d) => mainEvents.push([p, e, d]),
      },
    });
    const dp = new Dispatcher({ now: () => clock.t });
    registerOsMethods(dp, svc);
    const og = grant({ flags: { ...emptyGranted().flags, overlays: true } });
    const mainCtx = (g: Granted = og): Ctx => ({ manifest: man, granted: g, cynod: new FakeCynod([]), page: { key: 'main' }, emit: () => {}, sent: [] });
    let n = 0;
    const call = (c: Ctx, method: string, params?: unknown) => { clock.t += 20; return dp.dispatch(c, { id: ++n, method, params }); };

    check('D-overlays-ungranted', err(await call(mainCtx(grant()), 'overlays.create', { type: 'thumb' })) === 'not_permitted|overlays.create' && opened.length === 0);
    const c1 = await call(mainCtx(), 'overlays.create', { type: 'thumb', key: 'k', evil: 1, bounds: { x: 100, y: 100, width: 200, height: 100, extra: 5 }, __proto__: { x: 1 } });
    const info = c1.result as { id: number; bounds: object; key: string };
    check('D-overlays-create', c1.error === undefined && info.key === 'k' && j(info.bounds) === j({ x: 100, y: 100, width: 200, height: 100 }) && opened.length === 1, err(c1));
    const ovCtx = { ...mainCtx(), page: { key: `overlay:${info.id}`, overlayId: info.id } } as Ctx;
    check('D-overlays-self', j((await call(ovCtx, 'overlays.self')).result) === j(info) && (await call(mainCtx(), 'overlays.self')).result === null);
    check('D-overlays-list', ((await call(ovCtx, 'overlays.list')).result as unknown[]).length === 1, 'an overlay page may list its plugin\'s overlays');
    check('D-overlays-holds', svc.holds('dev.test.ov'));
    const bad = async (m: string, p: unknown) => code(await call(mainCtx(), m, p));
    check('D-overlays-bad-params', await bad('overlays.create', { type: 5 }) === 'bad_params' && await bad('overlays.create', null) === 'bad_params' &&
      await bad('overlays.create', { type: 'thumb', bounds: { x: 0, y: 0, width: 'a', height: 5 } }) === 'bad_params' &&
      await bad('overlays.create', { type: 'thumb', key: 'x'.repeat(65) }) === 'bad_params' && await bad('overlays.create', { type: 'thumb', clickThrough: 'yes' }) === 'bad_params' &&
      await bad('overlays.create', { type: 'thumb', above: -1 }) === 'bad_params' && await bad('overlays.create', { type: 'nope' }) === 'not_found' &&
      await bad('overlays.setBounds', { items: 'x' }) === 'bad_params' && await bad('overlays.setBounds', { items: [{ id: info.id }] }) === 'bad_params' &&
      await bad('overlays.setBounds', { items: Array.from({ length: 65 }, () => ({ id: info.id, bounds: { x: 1, y: 1, width: 50, height: 50 } })) }) === 'too_large' &&
      await bad('overlays.update', { id: info.id, visible: 1 }) === 'bad_params' && await bad('overlays.close', {}) === 'bad_params' && await bad('overlays.raise', { id: 'a' }) === 'bad_params' &&
      opened.length === 1);
    check('D-overlays-setbounds', (await call(mainCtx(), 'overlays.setBounds', { items: [{ id: info.id, bounds: { x: 300, y: 300, width: 384, height: 216, junk: 1 } }] })).result === true &&
      j(svc.overlays.windowOf(info.id)!.getBounds()) === j({ x: 300, y: 300, width: 384, height: 216 }));
    check('D-overlays-update-raise', (await call(mainCtx(), 'overlays.update', { id: info.id, visible: false, clickThrough: true })).result === true && (await call(mainCtx(), 'overlays.raise', { id: info.id })).result === true);
    // another plugin cannot touch it
    const foreign = { ...mainCtx(), manifest: { ...man, id: 'dev.test.other' } } as Ctx;
    check('D-overlays-foreign', code(await call(foreign, 'overlays.close', { id: info.id })) === 'not_found' && svc.overlays.count('dev.test.ov') === 1);
    // a close tells the main page; a reset of the main page closes everything and tells nobody
    mainEvents.length = 0;
    check('D-overlays-close', (await call(mainCtx(), 'overlays.close', { id: info.id })).result === true && mainEvents.length === 1 && opened[0].closed && !svc.holds('dev.test.ov'));
    const c2 = await call(mainCtx(), 'overlays.create', { type: 'thumb' });
    const c3 = await call(mainCtx(), 'overlays.create', { type: 'thumb', above: (c2.result as { id: number }).id });
    mainEvents.length = 0;
    svc.resetPlugin('dev.test.ov');
    check('D-overlays-reset', c3.error === undefined && svc.overlays.count('dev.test.ov') === 0 && opened.filter(o => !o.closed).length === 0 && mainEvents.length === 0 && !svc.holds('dev.test.ov'));
    // the page that asked is gone while the overlay is being made: it is closed again, quietly
    {
      const orig = svc.overlays.create.bind(svc.overlays);
      let release: () => void = () => {};
      const gate = new Promise<void>(r => { release = r; });
      svc.overlays.create = async (id, p) => { await gate; return orig(id, p); };
      const pending = call(mainCtx(), 'overlays.create', { type: 'thumb' });
      svc.resetPlugin('dev.test.ov'); // the main page reloads
      release();
      const r = await pending;
      check('D-overlays-stale-create', err(r) === 'unavailable|page was reloaded' && svc.overlays.count('dev.test.ov') === 0 && opened.filter(o => !o.closed).length === 0 && mainEvents.length === 0, err(r));
      // the overlay page that asked is gone (pageGone), the main page is not
      const orig2 = svc.overlays.create;
      let release2: () => void = () => {};
      const gate2 = new Promise<void>(r2 => { release2 = r2; });
      svc.overlays.create = async (id, p) => { await gate2; return orig2(id, p); };
      const pend2 = call({ ...mainCtx(), page: { key: 'overlay:77', overlayId: 77 } } as Ctx, 'overlays.create', { type: 'thumb' });
      svc.pageGone('dev.test.ov#overlay:77');
      release2();
      check('D-overlays-stale-page', code(await pend2) === 'unavailable' && svc.overlays.count('dev.test.ov') === 0);
    }
    // page epochs: 1000 overlay pages come and go and the map stays as small as the live set; a request in flight for a closed page is stale
    {
      const base = svc.trackedPages();
      for (let i = 0; i < 1000; i++) {
        const pid = `dev.test.ov#overlay:${1000 + i}`;
        svc.pageGone(pid); // its load
        const live = svc.begin('dev.test.ov', pid);
        svc.pageClosed(pid);
        if (!live.stale()) { check('D-epochs-stale-after-close', false, `page ${i}`); break; }
      }
      check('D-epochs-bounded', svc.trackedPages() <= base + 1, `${base} -> ${svc.trackedPages()}`);
      svc.pageGone('dev.test.ov#overlay:live');
      const kept = svc.begin('dev.test.ov', 'dev.test.ov#overlay:live');
      svc.pageClosed('dev.test.ov#overlay:other');
      check('D-epochs-other-page-unaffected', !kept.stale() && svc.trackedPages() <= base + 2);
      svc.pageClosed('dev.test.ov#overlay:live');
    }
    let idMsg = '';
    { const r = await call(mainCtx(), 'overlays.close', { id: -1 }); idMsg = r.error?.message ?? ''; }
    check('D-overlays-id-message', idMsg === 'overlay id must be a non-negative integer', idMsg);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---- notifications.show: the plugin id is the caller's own, the texts are checked and passed on, the limit comes back as rate_limited ----
  {
    const posted: [string, unknown][] = [];
    let limited = false;
    const r = rig({ notify: (pid, p) => { posted.push([pid, p]); return limited ? { error: 'rate_limited' } : { id: `n${posted.length}`, muted: false }; } });
    const on = grant({ flags: { ...emptyGranted().flags, notifications: true } });
    const ok = await r.call(on, 'notifications.show', { title: 'Hello', body: 'World', severity: 'alert', pluginId: 'evil.other' });
    check('H-notify-show', j(ok.result) === '{"id":"n1","muted":false}' && posted.length === 1 && posted[0][0] === 'dev.test.plug' && j(posted[0][1]) === '{"title":"Hello","body":"World","severity":"alert"}', j(posted));
    check('H-notify-title-only', j((await r.call(on, 'notifications.show', { title: 'Only' })).result) === '{"id":"n2","muted":false}' && j(posted[1][1]) === '{"title":"Only"}');
    const badCodes = [{}, { title: 1 }, { title: '' }, { title: 'a\nb' }, { title: 'ok', body: 'a\u0000b' }, { title: 'ok', severity: 'info' }, { title: 'ok', body: 5 }, 'x', { title: 'x'.repeat(2000) }];
    const codes = await Promise.all(badCodes.map(async b => (await r.call(on, 'notifications.show', b)).error?.code));
    check('H-notify-bad-params', codes.every(c => c === 'bad_params') && posted.length === 2, codes.join());
    check('H-notify-long-title-passes-to-the-cut', (await r.call(on, 'notifications.show', { title: 'x'.repeat(200) })).error === undefined && (posted[2][1] as { title: string }).title.length === 200);
    limited = true;
    check('H-notify-rate-limited', (await r.call(on, 'notifications.show', { title: 'Again' })).error?.code === 'rate_limited');
    check('H-notify-needs-the-grant', (await r.call(grant(), 'notifications.show', { title: 'Hello' })).error?.code === 'not_permitted');
    const none = rig();
    check('H-notify-without-centre', (await none.call(on, 'notifications.show', { title: 'Hello' })).error?.code === 'unavailable');
  }

  // ---- theme.get: always granted, the plugin id is the caller's own, params are ignored, no theme source answers unavailable ----
  {
    const asked: string[] = [];
    const info = { id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', colors: { own: '#ff8c3d' }, radius: 2, fonts: { display: 'a', body: 'b', mono: 'c' } };
    const r = rig({ theme: pid => { asked.push(pid); return info as never; } });
    const ok = await r.call(grant(), 'theme.get', { pluginId: 'evil.other' });
    check('H-theme-get', j(ok.result) === j(info) && j(asked) === '["dev.test.plug"]', j(ok));
    check('H-theme-get-no-grant-needed', code(await r.call(grant({ characters: 'none' }), 'theme.get')) === 'ok');
    check('H-theme-get-without-source', code(await rig().call(grant(), 'theme.get')) === 'unavailable');
    check('H-theme-not-implemented-ungranted-path', code(await rig({ implemented: new Set<Namespace>(['host']) }).call(grant(), 'theme.get')) === 'not_permitted');
  }

  // ---- gamelog.subscribe / gamelog.characters (API 1.2.0) ----
  {
    // A check's detail is printed on failure only: the events carry entities and tickers, and the invented names must be the guard's ('Pilot Two' ...).
    const gc = (label: string, ok: boolean, extra = '') => check(label, ok, ok ? '' : extra);
    const ALL = ['combat', 'ewar', 'mining', 'notice'];
    const gl = (over: Partial<Granted> = {}) => grant({ gameEvents: ALL, ...over });
    const wire = (o: Partial<WireEvent> = {}): WireEvent => ({ v: 1, f: 0, listener: 'One', characterId: 0, t: 1000, rx: 1001, kind: 'MiningYield', amount: 10, ...o });
    const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
    const batchesOf = (c: Ctx) => c.sent.filter(([e]) => e === 'gamelog.events').map(([, b]) => b as { events: Record<string, unknown>[] });
    const t = rig({ gamelog: true });
    gc('D-gamelog-absent-without-grant', code(await t.call(grant({}), 'gamelog.subscribe', { families: ['mining'] })) === 'not_permitted' &&
      code(await t.call(grant({ characters: 'all', logs: ['gamelogs'] }), 'gamelog.characters')) === 'not_permitted');
    gc('D-gamelog-family-not-granted', code(await t.call(grant({ gameEvents: ['mining'] }), 'gamelog.subscribe', { families: ['combat'] })) === 'not_permitted' &&
      code(await t.call(grant({ gameEvents: ['mining'] }), 'gamelog.subscribe', { families: ['mining', 'combat'] })) === 'not_permitted');
    const bad = [{}, null, 'x', { families: [] }, { families: 'mining' }, { families: ['mining', 'mining'] }, { families: ['chat'] }, { families: [5] }, { families: ['toString'] },
      { families: ['mining'], replay: 'all' }, { families: ['mining'], replay: 5 }, { families: ['mining', 'combat', 'ewar', 'notice', 'mining'] }];
    const badCodes = await Promise.all(bad.map(async p => code(await t.call(gl(), 'gamelog.subscribe', p))));
    gc('D-gamelog-bad-params', badCodes.every(c => c === 'bad_params'), badCodes.join());
    gc('D-gamelog-no-characters-needed', j((await t.call(grant({ gameEvents: ['mining'] }), 'gamelog.subscribe', { families: ['mining'] })).result) === '{"families":["mining"]}');
    // holds: a subscription keeps the plugin awake until its page goes
    const h = t.ctx(gl(), 'dev.test.hold');
    gc('D-gamelog-holds-before', t.hub?.holds('dev.test.hold') === false);
    const sub = await t.d.dispatch(h, { id: 1, method: 'gamelog.subscribe', params: { families: ['mining'], replay: 'none', extra: 'x' } });
    const heldAfter = t.hub?.holds('dev.test.hold') === true;
    t.hub?.forgetPage('dev.test.hold#main');
    gc('D-gamelog-holds', sub.error === undefined && heldAfter && t.hub?.holds('dev.test.hold') === false, j(sub));
    // events: family filter, no key leak of the listener, the full page key
    const ev = t.ctx(gl({ gameEvents: ['mining'] }), 'dev.test.ev');
    await t.d.dispatch(ev, { id: 1, method: 'gamelog.subscribe', params: { families: ['mining'] } });
    t.events.emit('gamelog.event', wire());
    t.events.emit('gamelog.event', wire({ kind: 'DamageIn', amount: 3 }));
    await wait(300);
    const got = batchesOf(ev).flatMap(b => b.events);
    gc('D-gamelog-events', got.length === 1 && got[0].kind === 'MiningYield' && typeof got[0].key === 'string' && !j(got).includes('"One"'), j(got));
    // sendsOut is read per event: gaining a way out after subscribing withholds the entity at once
    const out = t.ctx(gl({ gameEvents: ['combat'] }), 'dev.test.out');
    await t.d.dispatch(out, { id: 1, method: 'gamelog.subscribe', params: { families: ['combat'] } });
    const dmg = () => wire({ kind: 'DamageIn', amount: 5, entity: 'Pilot Two[ABC]', entityIsPlayer: true });
    t.events.emit('gamelog.event', dmg());
    await wait(300);
    out.granted.network = ['https://example.com'];
    t.events.emit('gamelog.event', dmg());
    await wait(300);
    const outEv = batchesOf(out).flatMap(b => b.events);
    gc('D-gamelog-sends-out-per-event', outEv.length === 2 && outEv[0].entity === 'Pilot Two[ABC]' && outEv[1].entity === undefined && outEv[1].entityIsPlayer === true && typeof outEv[1].entityRef === 'number', j(outEv));
    // a provider of services sends out too
    const prov = t.ctx(gl({ gameEvents: ['combat'] }), 'dev.test.prov');
    (prov.manifest as { contributes?: unknown }).contributes = { services: [{ interface: 'x.y', version: 1 }] };
    await t.d.dispatch(prov, { id: 1, method: 'gamelog.subscribe', params: { families: ['combat'] } });
    t.events.emit('gamelog.event', dmg());
    await wait(300);
    gc('D-gamelog-provider-sends-out', batchesOf(prov).flatMap(b => b.events).every(e => e.entity === undefined));
    // the page key comes from the call, never the params: an overlay page is its own subscription
    const ov = t.ctx(gl(), 'dev.test.ov'); ov.page = { key: 'overlay:3', overlayId: 3 };
    await t.d.dispatch(ov, { id: 1, method: 'gamelog.subscribe', params: { families: ['mining'], page: 'main' } });
    gc('D-gamelog-overlay-page', t.hub?.holds('dev.test.ov') === true && (t.hub?.forgetPage('dev.test.ov#main'), t.hub?.holds('dev.test.ov')) === true && (t.hub?.forgetPage('dev.test.ov#overlay:3'), t.hub?.holds('dev.test.ov')) === false);
    // a page that went away while subscribe waited registers nothing
    let stale = false;
    const st = rig({ gamelog: true, begin: () => ({ stale: () => stale }) });
    const sc = st.ctx(gl(), 'dev.test.stale');
    stale = true;
    const sr = await st.d.dispatch(sc, { id: 1, method: 'gamelog.subscribe', params: { families: ['mining'] } });
    gc('D-gamelog-stale', sr.error?.code === 'unavailable' && st.hub?.holds('dev.test.stale') === false, j(sr));
    // characters: keyed, no listener name, characterId only for an allowed vault character
    t.cynod.handlers['gamelog.characters'] = () => [{ characterId: 1, listener: 'One', lastLineAt: 5, parsedShare: 1, eventLines: 30 }, { characterId: 0, listener: 'Pilot Four', lastLineAt: 6, parsedShare: 0.4, eventLines: 25 }];
    const ch = await t.call(gl({ characters: 'selected', selected: [1] }), 'gamelog.characters', { junk: 1 });
    const chs = (ch.result ?? []) as { key: string; characterId?: number; parsedShare: number }[];
    gc('D-gamelog-characters', ch.error === undefined && chs.length === 2 && chs[0].characterId === 1 && chs[1].characterId === undefined && chs[1].parsedShare === 0.4 &&
      !j(ch.result).includes('listener') && !j(ch.result).includes('Pilot Four'), j(ch));
    const ch0 = await t.call(gl(), 'gamelog.characters');
    gc('D-gamelog-characters-no-characters-grant', ch0.error === undefined && ((ch0.result ?? []) as { characterId?: number }[]).every(c => c.characterId === undefined), j(ch0));
    const chn = await t.call(gl({ network: ['https://x.example'] }), 'gamelog.characters');
    gc('D-gamelog-characters-with-data-out', chn.error === undefined && ((chn.result ?? []) as unknown[]).length === 2 && !j(chn.result).includes('Pilot Four'), j(chn));
    // revoked: the call fails like an unknown method; after the plugin is forgotten no event reaches the page
    const rv = t.ctx(gl({ gameEvents: ['mining'] }), 'dev.test.rev');
    await t.d.dispatch(rv, { id: 1, method: 'gamelog.subscribe', params: { families: ['mining'] } });
    t.events.emit('gamelog.event', wire()); // pending in the batcher when the grant goes
    const re = await t.d.dispatch({ ...rv, granted: grant({}) }, { id: 2, method: 'gamelog.subscribe', params: { families: ['mining'] } });
    t.hub?.forget('dev.test.rev');
    t.events.emit('gamelog.event', wire());
    await wait(300);
    gc('D-gamelog-revoked', re.error?.code === 'not_permitted' && batchesOf(rv).length === 0 && t.hub?.holds('dev.test.rev') === false);
  }

  // Optional permissions (API 1.17.0): permissions.get and permissions.request read and ask the manifest's own optional items only, the
  // request from the main page, one user gesture per call (a call refused before the decision keeps it) and one open question per plugin; who asked is the host's literal 'plugin'.
  {
    const IMG = 'https://images.evetech.net', ZK = 'https://zkillboard.com', DATA = 'https://data.eve-cyno.dev', SC = 'esi-skills.read_skills.v1';
    const clock = { t: 1_000_000 };
    const credits = new GestureCredits(() => clock.t);
    const asked: string[] = [];
    let answer: 'granted' | 'kept' | 'fails' = 'granted';
    let asking = false;
    const d = new Dispatcher({ now: () => clock.t });
    registerPermissionsMethods(d, { mainCredits: () => credits, asking: () => asking, allowOptional: async (id, items, by) => {
      asked.push(`${id}:${j(items)}:${by}`);
      if (answer === 'fails') throw new Error('the prompt failed');
      return answer;
    } });
    const pm = (id: string, optional?: unknown): ManifestV1 => ({ id, version: '1.0.0', permissions: { network: [DATA], ...(optional === undefined ? {} : { optional }) } } as unknown as ManifestV1);
    const OPT = { esi: [SC], network: [IMG, ZK], notifications: true };
    const A = pm('dev.p.a', OPT);
    const g0 = grant({ characters: 'all', network: [DATA, IMG, 'https://foreign.example'] });
    let n = 0;
    const call = (m: ManifestV1, method: string, params?: unknown, page?: PageRef, g: Granted = g0) => {
      clock.t += 20;
      return d.dispatch({ manifest: m, granted: g, cynod: new FakeCynod([]), emit: () => {}, ...(page ? { page } : {}) }, { id: ++n, method, params });
    };
    const req = (params: unknown, page?: PageRef) => call(A, 'permissions.request', params, page);

    const got = await call(A, 'permissions.get');
    const bothGranted = await call(A, 'permissions.get', {}, undefined, grant({ network: [DATA, IMG, ZK], esi: [SC], flags: { ...grant().flags, notifications: true } }));
    check('D-perm-get: only this manifest\'s optional items; `declined` is every optional item not granted now', j(got.result) === j({ granted: { network: [IMG] }, declined: { esi: [SC], network: [ZK], notifications: true } })
      && j(bothGranted.result) === j({ granted: OPT, declined: {} }) && code(await call(A, 'permissions.get', { x: 1 })) === 'bad_params', `${j(got)} ${j(bothGranted)}`);

    const unknownReply = await call(pm('dev.p.b'), 'nope.nope');
    const same = (r: Reply, m: string) => r.error?.code === 'not_permitted' && r.error.message === m && Object.keys(r).sort().join() === Object.keys(unknownReply).sort().join()
      && j({ ...r.error, message: '' }) === j({ ...unknownReply.error, message: '' });
    check('D-perm-absent-without-optional: no optional item (none listed, or only required ones) answers as an unknown method does',
      same(await call(pm('dev.p.b'), 'permissions.get'), 'permissions.get') && same(await call(pm('dev.p.b'), 'permissions.request', { network: [IMG] }), 'permissions.request')
        && same(await call(pm('dev.p.c', { network: [DATA] }), 'permissions.get'), 'permissions.get') && same(await call(pm('dev.p.c', {}), 'permissions.get'), 'permissions.get'), j(unknownReply));

    credits.grant('dev.p.a');
    const over = await req({ network: [ZK] }, { key: 'overlay:1', overlayId: 1 });
    check('D-perm-request-main-only: an overlay page is not_permitted, spends no credit and asks nothing', code(over) === 'not_permitted' && credits.has('dev.p.a') && asked.length === 0, err(over));
    credits.forget('dev.p.a');

    const noG = await req({ network: [ZK] });
    credits.grant('dev.p.a');
    const ok = await req({ network: [ZK] });
    const second = await req({ network: [ZK] });
    check('D-perm-request-gesture: no credit is not_permitted and asks nothing; one call spends one credit; who asked is the literal plugin',
      err(noG) === 'not_permitted|no user gesture' && ok.result === 'granted' && j(asked) === j([`dev.p.a:${j({ network: [ZK] })}:plugin`]) && err(second) === 'not_permitted|no user gesture' && asked.length === 1,
      `${err(noG)} ${j(ok)} ${err(second)} ${asked.join()}`);
    asked.length = 0;

    credits.grant('dev.p.a');
    const bads = await Promise.all([{ network: [DATA] }, { network: ['https://evil.example'] }, { esi: ['esi-wallet.read_character_wallet.v1'] }, { network: ['https://ZKILLBOARD.com'] },
      { network: [ZK, ZK] }, { network: [ZK], by: 'user' }, { network: [ZK], ai: true }, { notifications: false }, { clipboard: ['read'] }, 'network', [ZK]].map(p => req(p)));
    check('D-perm-request-not-optional: a required, foreign, non-canonical, repeated or unknown item, or a bad shape, is bad_params, spends no credit and asks nothing',
      bads.every(r => code(r) === 'bad_params') && credits.has('dev.p.a') && asked.length === 0, bads.map(code).join());
    const empties = await Promise.all([{}, undefined, null, { network: [] }].map(p => req(p)));
    check('D-perm-request-empty: an empty set is bad_params and spends no credit', empties.every(r => code(r) === 'bad_params') && credits.has('dev.p.a') && asked.length === 0, empties.map(code).join());
    // A list longer than its kind's bound (esi 64, network 32, clipboard 1) is refused before any item is parsed. 100k items that each cost a
    // URL parse used to hold the main process for about half a second per call, with no gesture needed (the parameters are read before the page and gesture checks).
    // That no item is read is counted in selftest-grants (G-opt-exact-bound-first); the time here is only a generous guard against a hang (no tight wall-clock bound).
    {
      const huge = (k: 'esi' | 'network' | 'clipboard') => ({ [k]: Array.from({ length: 100_000 }, () => '') });
      const t0 = performance.now();
      const big = [await req(huge('network')), await req(huge('esi')), await req(huge('clipboard'))];
      const ms = Math.round(performance.now() - t0);
      check('D-perm-request-huge: 100k items in one kind are bad_params, spend no credit and ask nothing (three calls under a generous 5 s guard)',
        big.every(r => code(r) === 'bad_params') && ms < 5_000 && credits.has('dev.p.a') && asked.length === 0, `${big.map(code).join()} ${ms} ms`);
    }

    asking = true;
    const open = await req({ network: [ZK] });
    asking = false;
    check('D-perm-request-open-ask: a question of the plugin open or queued is rate_limited, spends no credit and asks nothing', code(open) === 'rate_limited' && credits.has('dev.p.a') && asked.length === 0, err(open));

    const already = await req({ network: [IMG] });
    check('D-perm-request-already: every item granted already is granted, with no question', already.result === 'granted' && asked.length === 0, j(already));
    const spentOnGranted = !credits.has('dev.p.a');

    credits.grant('dev.p.a');
    answer = 'kept';
    const no = await req({ esi: [SC], notifications: true });
    check('D-perm-request-declined: a No (Not now, or every switch off) is declined', no.result === 'declined' && j(asked) === j([`dev.p.a:${j({ esi: [SC], notifications: true })}:plugin`]), `${j(no)} ${asked.join()}`);
    const spentOnNo = !credits.has('dev.p.a');
    credits.grant('dev.p.a');
    answer = 'fails';
    const broke = await req({ esi: [SC] });
    // The d.ts says exactly this. Every refusal above (bad_params, not_permitted, rate_limited) kept the credit; a call that reaches
    // the host's decision spends it whatever the answer: granted with no question, the user's No, or a prompt that failed.
    check('D-perm-request-spent: a call that reaches the decision spends the gesture: granted with no question, declined, and a failed prompt',
      spentOnGranted && spentOnNo && broke.error !== undefined && !credits.has('dev.p.a'), `${spentOnGranted} ${spentOnNo} ${j(broke)}`);
  }

  check('NO-NAMES-IN-OUTPUT', nameLeaks().length === 0, nameLeaks().join(' | '));
  fs.rmSync(userDataDir, { recursive: true, force: true });
  suite.end();
  process.exit();
}

void main();
