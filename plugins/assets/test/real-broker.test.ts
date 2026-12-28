// The ESI calls of a first sync against the REAL cynod broker. The test fakes (fakes/esi.ts, the host's fakecynod.ts) once took
// paths the broker refuses: every character route ended `error`/`bad_params` on the first try in the real host while every test passed.
//
// Two steps. First the whole engine runs a first sync of one character on the fakes (every runner, every scope, assets with a ship and a
// structure, business data) and every ESI call it makes is recorded. Then each distinct call goes, as the host's `esi.get` / `esi.lookup` pass it
// on (host/src/hostapi/methods.ts: the params plus the manifest's grant, id, version and compatibility date), to the cynod test sidecar
// (cynod/bin/test/cynod, `-tags testhooks`). Its vault holds the fake SSO's pilot (tools/fake-sso, an add round with a fetch for a browser) and its
// ESI base is a loopback server here that answers 200 to everything: an answer other than 200 is the broker's refusal.
// The test also reads the routes the plugin's sync code names out of the source and fails when one has no call here, or needs a scope the manifest lacks. No live ESI, no real token.
// Build the sidecar first: go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod (test.sh does, build-cynod-test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as netServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { fakeHost } from './fakes/host.js';
import {
  SCOPE_ASSETS, SCOPE_CONTRACTS, SCOPE_CORP_ASSETS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_WALLETS, SCOPE_JOBS, SCOPE_ORDERS,
  SCOPE_STRUCTURE_MARKETS, SCOPE_STRUCTURES, SCOPE_WALLET, type EsiAssetRow, type EsiBookOrder,
} from './fakes/esi.js';
import { CORP_A, corpWorld } from './fixtures/corp.js';
import { handFixture } from './fixtures/assets.js';
import { businessWorld, orderRow } from './fixtures/business.js';
import { addWatchStation, setOutbidBatch } from '../src/store/stations.js';
import { pressStart, testPack, T0 } from './helpers/rig.js';
import { Sidecar, exited, type RpcError } from './helpers/sidecar.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'); // build/test -> plugins/assets -> repo
const CYNOD = join(ROOT, 'cynod', 'bin', 'test', process.platform === 'win32' ? 'cynod.exe' : 'cynod');
const FAKE_SSO = join(ROOT, 'tools', 'fake-sso', 'server.mjs');
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'plugins', 'assets', 'plugin.json'), 'utf8')) as {
  id: string; version: string; esiCompatibilityDate?: string; permissions: { esi: string[]; optional?: { esi?: string[] } };
};
/** The scopes the pilot signs in with and the plugin holds as granted: the required ones and the six optional corporation ones (as if the user had turned the data on). */
const GRANTED = [...MANIFEST.permissions.esi, ...(MANIFEST.permissions.optional?.esi ?? [])];
const PILOT = 90000101; // the fake SSO's first pilot (tools/fake-sso/README.md)
const STRUCTURE = 1020000000001; // the structure of handFixture's character A
const RATE_SHARE = 'plugin rate share exhausted';
// The station books. A watched NPC station (not a hub) and the structure above, each with an open order of PILOT, so the first sync reads the
// region book (`/markets/{region}/orders`, type_id) and the structure book (`/markets/structures/{id}`, two pages). Region and station ids are game data.
const REGION = 10000002;
const STATION = 60000001;
const BOOK_TYPE = 34;
const bookOrder = (id: number, location: number): EsiBookOrder => ({
  order_id: id, type_id: BOOK_TYPE, location_id: location, price: 5 + id, is_buy_order: false, volume_remain: 10, volume_total: 10, range: 'station',
  issued: '2026-08-01T00:00:00Z', duration: 90, min_volume: 1,
});

type Call = { kind: 'get'; characterId: number; path: string; query?: Record<string, string | number | boolean> } | { kind: 'lookup'; lookup: string; characterId: number; corporationId?: number; ids: number[] };

/** Every distinct ESI call of a first sync of PILOT on the fakes, in the order of their first appearance. */
async function recordFirstSync(): Promise<Call[]> {
  const business = businessWorld()[9001]!;
  const h = fakeHost({ start: T0, characters: [{ id: PILOT, name: 'Pilot' }], esi: {
      pageSize: 20,
      regionBooks: true, bookPageSize: 1, // the market books; one order a page: the structure book has two pages
      // the contract items of the hand world's contracts (ids 501 to 505): the first sync reads them through the broker too (no query: queries.go allows none)
      contractItems: Object.fromEntries([501, 502, 503, 504, 505].map((id) => [id, [{ record_id: 1, type_id: 34, quantity: 5, is_included: true }]])),
    } });
  h.esi.account(PILOT, {
    scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES, SCOPE_WALLET, SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS,
      SCOPE_CORP_ROLES, SCOPE_CORP_ASSETS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_ORDERS, SCOPE_CORP_JOBS, SCOPE_CORP_WALLETS, SCOPE_STRUCTURE_MARKETS],
    assets: handFixture(20).A as EsiAssetRow[],
    business: { ...business, orders: [
      ...(business.orders ?? []),
      orderRow(11, { location_id: STATION, region_id: REGION, type_id: BOOK_TYPE }), orderRow(12, { location_id: STRUCTURE, region_id: REGION, type_id: BOOK_TYPE }),
    ] },
    // The pilot is a Director of a synthetic corporation (fixtures/corp.ts), so the first sync reads the corporation through the broker too
    corporationId: CORP_A, roles: ['Director', 'Accountant', 'Factory_Manager'],
  });
  const corp = corpWorld().corporations[0]!;
  h.esi.corporation(CORP_A, { ...corp, orders: corp.orders });
  h.esi.structure(STRUCTURE, { name: 'Keepstar', access: 'ok' });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  h.esi.regionBook(REGION, BOOK_TYPE, [bookOrder(901, STATION)]);
  h.esi.structureBook(STRUCTURE, [bookOrder(902, STRUCTURE), bookOrder(903, STRUCTURE)], [PILOT]);
  const seen = new Map<string, Call>();
  const note = (c: Call): void => { const k = JSON.stringify(c); if (!seen.has(k)) seen.set(k, c); };
  const esi: EsiPort = {
    get: p => { note({ kind: 'get', characterId: p.characterId, path: p.path, ...(p.query === undefined ? {} : { query: { ...p.query } }) }); return h.esi.get(p); },
    lookup: p => { note({ kind: 'lookup', lookup: p.kind, characterId: p.characterId, ...(p.corporationId === undefined ? {} : { corporationId: p.corporationId }), ids: [...p.ids].sort((a, b) => a - b) }); return h.esi.lookup(p); },
  };
  const pack = testPack();
  const store = await openStore(h.db);
  // The outbid marks on, the station and the structure watched: the station-book runner reads both books after the orders sync.
  await store.write('rb.outbid', setOutbidBatch(true).statements);
  assert.deepEqual(await addWatchStation(store, { locationId: STATION, kind: 'station', regionId: REGION, now: T0 }), { ok: true });
  assert.deepEqual(await addWatchStation(store, { locationId: STRUCTURE, kind: 'structure', regionId: REGION, now: T0 }), { ok: true });
  const engine = new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => pack, corporations: async () => true });
  await pressStart(h);
  await engine.start({ spread: false });
  for (let t = 0; t < 10 * 60_000; t += 1000) await h.clock.advance(1000);
  engine.stop();
  return [...seen.values()];
}

// ---- the routes of the source
const SYNC_DIR = join(ROOT, 'plugins', 'assets', 'src', 'sync');
const BROKER_ROUTES = join(ROOT, 'cynod', 'internal', 'broker', 'routes_gen.go');

/** A path as the broker's table spells it: every `${...}` and every digit run becomes `{n}`: /characters/{n}/wallet/journal. */
const shapeOf = (path: string): string => path.replace(/\$\{[^}]*\}/g, '{n}').replace(/\d+/g, '{n}');

/**
 * Every ESI route the plugin's sync code names, read from the source: the template literals `/characters/${...}/...`, the paths exported by
 * sync/esi.ts, and the lookup kinds. A route added to the code without a call in the first sync fails here, not in the real host.
 */
function sourceRoutes(): { paths: Set<string>; lookups: Set<string> } {
  const paths = new Set<string>(), lookups = new Set<string>();
  for (const f of readdirSync(SYNC_DIR).filter(n => n.endsWith('.ts'))) {
    const src = readFileSync(join(SYNC_DIR, f), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, ''); // comments name routes too
    for (const m of src.matchAll(/`(\/(?:characters|universe|markets|corporations)\/[^`\s]*)`/g)) paths.add(shapeOf(m[1]!));
    for (const m of src.matchAll(/(?:PRICES_PATH|[A-Z_]*_PATH) = '(\/[^']+)'/g)) paths.add(shapeOf(m[1]!));
    for (const m of src.matchAll(/kind: '(character_asset_names|character_asset_locations|corporation_asset_names|corporation_asset_locations|universe_names)'/g)) lookups.add(m[1]!);
  }
  return { paths, lookups };
}

/** The broker's table: route shape -> scope (routes_gen.go). A shape not in it is public. */
function brokerScopes(): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of readFileSync(BROKER_ROUTES, 'utf8').matchAll(/Template: "([^"]+)", Scope: "([^"]+)"/g)) out.set(m[1]!.replace(/\{[^}]*\}/g, '{n}'), m[2]!);
  return out;
}

function assertCoversSource(calls: Call[]): void {
  const gets = calls.filter((c): c is Extract<Call, { kind: 'get' }> => c.kind === 'get');
  const asked = new Set(gets.map(c => shapeOf(c.path)));
  const { paths, lookups } = sourceRoutes();
  assert.ok(paths.size >= 8, `the source scan found the plugin's routes (${[...paths].join(', ')})`);
  for (const shape of paths) assert.ok(asked.has(shape), `the source names ${shape} but the first sync never asked it through the broker`);
  for (const shape of asked) assert.ok(paths.has(shape), `the first sync asked ${shape} that the source scan does not know: widen sourceRoutes()`);
  const heard = new Set(calls.filter((c): c is Extract<Call, { kind: 'lookup' }> => c.kind === 'lookup').map(c => c.lookup));
  assert.ok(lookups.size >= 2, 'the source scan found the lookup kinds');
  for (const k of lookups) if (!heard.has(k)) assert.fail(`the source names the lookup ${k} but the first sync never asked it`);
  // The variants the broker validates differently: a second page, the keyset of transactions, the jobs and assets queries.
  const has = (re: RegExp, q: (x: Record<string, string | number | boolean>) => boolean): boolean => gets.some(c => re.test(c.path) && c.query !== undefined && q(c.query));
  assert.ok(has(/\/assets$/, q => q.page === 1) && has(/\/assets$/, q => q.page === 2), 'assets pages 1 and 2');
  assert.ok(gets.some(c => /\/wallet\/transactions$/.test(c.path) && c.query === undefined), 'transactions without from_id');
  assert.ok(has(/\/wallet\/transactions$/, q => typeof q.from_id === 'number'), 'transactions with from_id');
  assert.ok(has(/\/wallet\/journal$/, q => q.page === 1), 'journal page 1');
  assert.ok(has(/\/contracts$/, q => q.page === 1), 'contracts page 1');
  assert.ok(gets.some(c => /\/contracts\/\d+\/items$/.test(c.path) && c.query === undefined), 'contract items without a query');
  assert.ok(has(/\/industry\/jobs$/, q => q.include_completed === true), 'jobs with include_completed');
  // The corporation routes, with the queries queries.go allows (assets, orders and jobs take page; jobs also include_completed)
  assert.ok(has(/^\/corporations\/\d+\/assets$/, q => q.page === 1), 'corporation assets page 1');
  assert.ok(has(/^\/corporations\/\d+\/orders$/, q => q.page === 1), 'corporation orders page 1');
  assert.ok(has(/^\/corporations\/\d+\/industry\/jobs$/, q => q.page === 1 && q.include_completed === true), 'corporation jobs with page and include_completed');
  assert.ok(gets.some(c => /^\/corporations\/\d+\/(divisions|wallets)$/.test(c.path) && c.query === undefined), 'corporation divisions and wallets without a query');
  assert.ok(gets.some(c => /^\/characters\/\d+\/roles$/.test(c.path)) && gets.some(c => /^\/characters\/\d+$/.test(c.path)), 'roles and the public character');
  // Scopes: what the broker's table needs for each authenticated route must be in the manifest (the broker answers scope_missing otherwise).
  const table = brokerScopes();
  assert.ok(table.size > 100, 'the broker table was read');
  const missing: string[] = [];
  for (const shape of asked) {
    const need = table.get(shape);
    if (need !== undefined && !GRANTED.includes(need)) missing.push(`${shape} needs ${need}`);
  }
  assert.deepEqual(missing, [], 'the manifest requests every scope its routes need');
  for (const k of lookups) {
    const need = LOOKUP_SCOPES[k];
    assert.ok(need === null || GRANTED.includes(need!), `lookup ${k} needs ${need}`);
  }
}
const LOOKUP_SCOPES: Record<string, string | null> = {
  character_asset_names: 'esi-assets.read_assets.v1', character_asset_locations: 'esi-assets.read_assets.v1', universe_names: null,
  corporation_asset_names: 'esi-assets.read_corporation_assets.v1', corporation_asset_locations: 'esi-assets.read_corporation_assets.v1',
};

const listen = (s: Server): Promise<number> => new Promise(r => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
const freePort = async (): Promise<number> => { const s = netServer(); const p = await new Promise<number>(r => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port))); await new Promise(r => s.close(r)); return p; };
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

test('RB-first-sync: every ESI call of a first sync passes the real cynod broker (no bad_params) and reaches ESI', { timeout: 50_000 }, async () => {
  assert.ok(existsSync(CYNOD), `the cynod test sidecar is missing: go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod (${CYNOD})`);
  const calls = await recordFirstSync();
  // Not vacuous: the first sync asked every route the plugin reads.
  const gets = calls.filter((c): c is Extract<Call, { kind: 'get' }> => c.kind === 'get');
  for (const route of ['assets', 'wallet', 'wallet/journal', 'wallet/transactions', 'orders', 'orders/history', 'industry/jobs', 'contracts', 'contracts/\\d+/items']) {
    assert.ok(gets.some(c => new RegExp(`^/characters/${PILOT}/${route}/?$`).test(c.path)), `the first sync asked /characters/{id}/${route}`);
  }
  assert.ok(gets.some(c => /^\/universe\/structures\/\d+\/?$/.test(c.path)), 'the first sync asked a structure');
  assert.ok(gets.some(c => /^\/markets\/prices\/?$/.test(c.path)), 'the first sync asked the prices');
  assert.ok(calls.some(c => c.kind === 'lookup' && c.lookup === 'character_asset_names'), 'the first sync asked asset names');
  // The market books, with the queries queries.go allows: the region book takes type_id; the structure book takes only page, none on page 1.
  assert.ok(gets.some(c => c.path === `/markets/${REGION}/orders` && typeof c.query?.type_id === 'number'), 'the region book with a numeric type_id');
  assert.ok(gets.some(c => c.path === `/markets/structures/${STRUCTURE}` && c.query === undefined), 'the structure book page 1 without a query');
  assert.ok(gets.some(c => c.path === `/markets/structures/${STRUCTURE}` && c.query?.page === 2), 'the structure book page 2');
  assertCoversSource(calls);

  const upstream: string[] = [];
  const esi = createServer((req, res) => {
    upstream.push(`${req.method} ${new URL(req.url ?? '/', 'http://x').pathname}`);
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Expires', new Date(Date.now() + 3_600_000).toUTCString());
      res.end('[]');
    });
  });
  const dir = mkdtempSync(join(tmpdir(), 'assets-real-broker-'));
  let sso: ChildProcess | null = null, cynod: ChildProcess | null = null;
  try {
    const esiPort = await listen(esi);
    sso = spawn(process.execPath, [FAKE_SSO], { stdio: ['ignore', 'pipe', 'ignore'] });
    const ssoPort = await new Promise<number>((res, rej) => {
      let out = '';
      const t = setTimeout(() => rej(new Error('the fake SSO printed no FAKE_SSO_READY within 10 s')), 10_000);
      sso!.stdout!.on('data', (d: Buffer) => { out += d.toString(); const m = /FAKE_SSO_READY (\d+)/.exec(out); if (m) { clearTimeout(t); res(Number(m[1])); } });
    });
    const fake = `http://127.0.0.1:${ssoPort}`;
    cynod = spawn(CYNOD, ['serve'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? dir, CYNOD_DATA_DIR: join(dir, 'cynod'), CYNOD_KEYCHAIN_SERVICE: 'eve-cyno-desktop-test-run',
        EVECYNO_TEST_SSO_METADATA_URL: `${fake}/.well-known/oauth-authorization-server`, EVECYNO_TEST_ESI_BASE_URL: `http://127.0.0.1:${esiPort}`,
        EVECYNO_TEST_SECRETS_FILE: join(dir, 'secrets.json'), EVECYNO_CALLBACK_PORT: String(await freePort()),
      },
    });
    const rpc = new Sidecar(cynod);
    let open = false;
    for (let i = 0; i < 200 && !open; i++) { open = (await rpc.call<{ available: boolean }>('vault.state')).available; if (!open) await sleep(25); }
    assert.ok(open, 'the vault opened');
    // The add round: the pilot signs in with the manifest's scopes; a fetch is the browser.
    const begun = await rpc.call<{ attemptId: string; authorizeUrl: string }>('vault.beginAdd', { scopes: GRANTED });
    const auth = new URL(begun.authorizeUrl);
    const redirect = await fetch(new URL(auth.pathname + auth.search, fake), { redirect: 'manual' });
    await (await fetch(redirect.headers.get('location') ?? '')).text();
    const round = await rpc.call<{ code?: string; character?: { id: number } }>('vault.wait', { attemptId: begun.attemptId });
    assert.equal(round.code ?? round.character?.id, PILOT, 'the vault holds the fake pilot');

    const who = { granted: GRANTED, pluginId: MANIFEST.id, pluginVersion: MANIFEST.version, compatDate: MANIFEST.esiCompatibilityDate ?? '' };
    const answers: string[] = [];
    for (const c of calls) {
      const [method, params] = c.kind === 'get'
        ? ['esi.get', { characterId: c.characterId, path: c.path, ...(c.query === undefined ? {} : { query: c.query }), ...who }]
        : ['esi.lookup', { kind: c.lookup, characterId: c.characterId, ...(c.corporationId === undefined ? {} : { corporationId: c.corporationId }), ids: c.ids, ...who }];
      const name = c.kind === 'get' ? `${c.path}${c.query === undefined ? '' : ' ' + JSON.stringify(c.query)}` : `lookup ${c.lookup}`;
      for (let attempt = 0; ; attempt++) {
        try { answers.push(`${name} -> ${(await rpc.call<{ status: number }>(method, params)).status}`); break; } catch (e) {
          const err = e as RpcError;
          if (err.code === 'rate_limited' && err.message.includes(RATE_SHARE) && attempt < 5) { await sleep(1_100); continue; } // the broker's per-character share: wait, ask again
          answers.push(`${name} -> ${err.code}: ${err.message}`);
          break;
        }
      }
    }
    assert.deepEqual(answers.filter(a => !a.endsWith(' -> 200')), [], `refused by the broker:\n${answers.join('\n')}`);
    // Every get reached ESI on the path the plugin named (the broker adds no slash and drops none).
    for (const c of gets) assert.ok(upstream.includes(`GET ${c.path}`), `ESI saw GET ${c.path}`);
  } finally {
    cynod?.stdin?.end();
    cynod?.kill();
    sso?.kill();
    esi.close();
    // cynod writes into `dir` until it is gone: wait for both children before the directory is removed
    await Promise.all([cynod ? exited(cynod) : undefined, sso ? exited(sso) : undefined]);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
