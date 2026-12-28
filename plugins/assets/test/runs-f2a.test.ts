// The names, structures and prices runs on the real store engine (test/fakes/db.ts): keyset paging above one host page, the share refusal rule
// of non-asset jobs, the price book's ETag rule, the names bisect rule, and scope or token loss.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { builtinRunners, outcomeOfError } from '../src/sync/runners.js';
import { runNames } from '../src/sync/names-run.js';
import { loadRoots, loadStructureRows, lookupStructure, seedLookupWindow, type StructureLookupDeps } from '../src/sync/structures-run.js';
import { runPrices, type PricesRunDeps } from '../src/sync/prices-run.js';
import { readHolders, readPlaces, packsLoader } from '../src/pages/list-feed.js';
import { classify, RATE_SHARE_MESSAGE } from '../src/logic/backoff.js';
import { LookupWindow } from '../src/logic/structures.js';
import { TICK_MS } from '../src/logic/scheduler.js';
import { resolveNames } from '../src/logic/names.js';
import { fakeHost } from './fakes/host.js';
import { FakeDb } from './fakes/db.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES } from './fakes/esi.js';
import { pressStart, T0, testPack } from './helpers/rig.js';

const NOW = 1_800_000_000_000;
const OWNER = 9001;

const shareRefusal = (): Error => Object.assign(new Error(RATE_SHARE_MESSAGE), { code: 'rate_limited' });
const count = (db: FakeDb, sql: string): number => (db.raw.prepare(sql).get() as { n: number }).n;

/** Inserts `n` asset rows in one transaction; `make(i)` gives item_id, type_id, root_id, is_singleton. */
function seedAssets(db: FakeDb, n: number, make: (i: number) => { item: number; type: number; root: number; singleton: number }): void {
  const ins = db.raw.prepare("INSERT INTO asset VALUES (?1, 'char', ?1, ?2, ?3, 1, ?4, 'item', 'Hangar', ?5, 0, NULL, ?4, 'item', 0)");
  db.raw.exec('BEGIN');
  for (let i = 0; i < n; i++) { const r = make(i); ins.run(OWNER, r.item, r.type, r.root, r.singleton); }
  db.raw.exec('COMMIT');
}

// ---- keyset paging: more than one host page (10 000 rows)

test('names.held pages by keyset: 25 000 singletons of one holder are all asked and all stored', async () => {
  const db = new FakeDb();
  const store = await openStore(db);
  seedAssets(db, 25_000, i => ({ item: 1_000_000 + i, type: 34, root: 60003760, singleton: 1 }));
  const asked: number[] = [];
  const esi: Pick<EsiPort, 'lookup'> = {
    lookup: async p => { asked.push(p.ids.length); return { status: 200, body: p.ids.map(item_id => ({ item_id, name: `Ship ${item_id}` })) }; },
  };
  const stored = await runNames({
    esi, store, characterId: OWNER, ownerCharId: OWNER, holderId: OWNER, now: NOW, shipOrContainer: new Set([34]), typeNameOf: () => 'Mammoth',
  });
  assert.equal(stored, 25_000);
  assert.equal(asked.length, 25);
  assert.equal(asked.reduce((a, b) => a + b, 0), 25_000);
  assert.equal(count(db, 'SELECT count(*) AS n FROM item_name WHERE name IS NOT NULL'), 25_000);
});

test('structures.roots, structures.rows and list.roots page by keyset: 12 000 roots and 12 000 structure rows', async () => {
  const h = fakeHost({ start: T0 });
  const db = h.db;
  const store = await openStore(db);
  seedAssets(db, 12_000, i => ({ item: 1_000_000 + i, type: 34, root: 1_020_000_000_000 + i, singleton: 0 }));
  const ins = db.raw.prepare("INSERT INTO structure VALUES (?1, ?2, 'ok', 'S', 30000142, 35834, ?3, ?4)");
  db.raw.exec('BEGIN');
  for (let i = 0; i < 12_000; i++) ins.run(OWNER + (i % 2), 1_020_000_000_000 + i, NOW, NOW + 3_600_000);
  db.raw.exec('COMMIT');

  const roots = await loadRoots(store);
  assert.equal(roots.length, 12_000);
  assert.equal(new Set(roots.map(r => r.rootId)).size, 12_000);
  assert.ok(roots.every(r => r.rootType === 'item' && r.items === 1));

  const rows = await loadStructureRows(store);
  assert.equal(rows.length, 12_000);
  assert.equal(new Set(rows.map(r => `${r.ownerCharId}:${r.structureId}`)).size, 12_000);

  const places = await readPlaces(store, await packsLoader(h.data)(), [OWNER, OWNER + 1]);
  assert.equal(places.length, 12_000);
  assert.equal(new Set(places.map(p => p.id)).size, 12_000);
});

// ---- decision 2: a share refusal on a non-asset job is a short wait and a retry

function lookupDeps(esi: Pick<EsiPort, 'get'>, store: StructureLookupDeps['store'], over: Partial<StructureLookupDeps> = {}): StructureLookupDeps {
  return { esi, store, window: new LookupWindow(), forbiddenSession: new Set(), charOrder: [1, 2], scopeMissing: new Set(), rows: [], now: NOW, ...over };
}

test('decision 2: a share refusal of a structure lookup writes no row, takes no window slot and asks again in 1 s', async () => {
  const db = new FakeDb();
  const store = await openStore(db);
  const d = lookupDeps({ get: async () => { throw shareRefusal(); } }, store);
  const r = await lookupStructure(d, 1_020_000_000_001, 1);
  assert.deepEqual(r, { asked: false, reason: 'window', nextAt: NOW + 1000 });
  assert.equal(count(db, 'SELECT count(*) AS n FROM structure'), 0, 'no error row');
  assert.equal(d.rows.length, 0);
  assert.equal(d.forbiddenSession.size, 0);
  for (let i = 0; i < 4; i++) d.window.record(NOW);
  assert.equal(d.window.canAsk(NOW), true, 'the refused lookup consumed none of the 5 slots');
  // Any other rejection still makes the 15 min error row.
  const t = await lookupStructure(lookupDeps({ get: async () => { throw Object.assign(new Error('slow'), { code: 'timeout' }); } }, store), 1_020_000_000_001, 1);
  assert.equal(t.asked, true);
  assert.equal(count(db, "SELECT count(*) AS n FROM structure WHERE state = 'error'"), 1);
});

test('A-7a: structure rows fetched after session start (clock step back) seed no window slot; the lookup is asked at once', async () => {
  const db = new FakeDb();
  const store = await openStore(db);
  const ins = db.raw.prepare("INSERT INTO structure VALUES (?1, ?2, 'ok', 'S', 30000142, 35834, ?3, ?4)");
  for (let i = 0; i < 5; i++) ins.run(OWNER, 1_020_000_000_100 + i, NOW + 30_000, NOW + 3_600_000);
  const session = { window: new LookupWindow(), seeded: null as Promise<void> | null };
  await seedLookupWindow(store, session, NOW);
  assert.equal(session.window.canAsk(NOW), true, 'future-dated rows took no slot');
  let asks = 0;
  const esi: Pick<EsiPort, 'get'> = { get: async () => { asks++; return { status: 200, body: { name: 'K', solar_system_id: 30000142, type_id: 35834 }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }; } };
  const r = await lookupStructure(lookupDeps(esi, store, { window: session.window }), 1_020_000_000_200, 1);
  assert.equal(r.asked, true);
  assert.equal(asks, 1);
});

test('decision 2, through the engine: share refusals on a structure lookup never leave an error row; the lookup succeeds on the third tick', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }], esi: { pageSize: 1 } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: [] });
  h.esi.structure(2_000_000_001, { name: 'Keepstar', access: 'ok' });
  h.esi.fault({ path: /^\/universe\/structures\// , times: 2 }, { reject: 'rate_limited', message: RATE_SHARE_MESSAGE });
  const store = await openStore(h.db);
  await pressStart(h);
  h.db.raw.prepare("INSERT INTO asset VALUES (1, 'char', 1, 500, 34, 1, 2000000001, 'item', 'Hangar', 0, 0, NULL, 2000000001, 'item', 0)").run();
  const pack = { ...testPack(), npcStations: new Set<number>(), systems: new Set<number>() };
  const engine = new Engine({
    store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand,
    runners: builtinRunners().filter(x => x.kind === 'structures'), pack: async () => pack,
  });
  const seen = new Set<string>();
  await engine.start({ spread: false });
  for (let t = 0; t < 4 * TICK_MS; t += 500) { // the job is due 1 s after a refusal and the engine looks at it on its next tick
    await h.clock.advance(500);
    for (const r of h.db.raw.prepare('SELECT state FROM structure').all() as { state: string }[]) seen.add(r.state);
  }
  assert.deepEqual([...seen], ['ok']);
  assert.equal(count(h.db, "SELECT count(*) AS n FROM structure WHERE structure_id = 2000000001 AND state = 'ok' AND name = 'Keepstar'"), 1);
  const s = h.db.raw.prepare("SELECT state, fails, error_code FROM sync_state WHERE kind = 'structures'").get() as { state: string; fails: number; error_code: string | null };
  assert.deepEqual({ ...s }, { state: 'ok', fails: 0, error_code: null });
  engine.stop();
});

test('decision 2: a share refusal of the price book is not a failure of the book: the error propagates for the engine\'s 1 s wait', async () => {
  const db = new FakeDb();
  const store = await openStore(db);
  await assert.rejects(runPrices(pricesDeps({ get: async () => { throw shareRefusal(); } }, store)), (e: unknown) => {
    assert.equal(classify(outcomeOfError(e), { kind: 'prices', timerS: 3600 }, 0, { now: NOW, rand: () => 0 }).state, 'paused', 'rate_limited without the share message would pause');
    assert.equal((e as Error).message, RATE_SHARE_MESSAGE);
    return true;
  });
  const b = db.raw.prepare('SELECT fails, error_code, next_due_at FROM price_book WHERE id = 1').get() as { fails: number; error_code: string | null; next_due_at: number };
  assert.deepEqual({ ...b }, { fails: 0, error_code: null, next_due_at: 0 });
});

// ---- prices: a cached answer is "unchanged" only when it is the book that is stored

function pricesDeps(esi: Pick<EsiPort, 'get'>, store: PricesRunDeps['store'], over: Partial<PricesRunDeps> = {}): PricesRunDeps {
  return { esi, store, characterId: 1, now: NOW, fails: 0, nextDueOk: () => NOW + 3_600_000, nextDueFail: () => NOW + 60_000, ...over };
}
const BOOK = [{ type_id: 34, average_price: 5, adjusted_price: 5.5 }, { type_id: 35, average_price: 9, adjusted_price: 9.5 }];

test('prices: a failed replace leaves no etag, so the next cached answer (200 fromCache or 304) is not "unchanged"', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }], esi: { latencyMs: 0 } });
  h.esi.prices(BOOK);
  const store = await openStore(h.db);
  h.db.failNext({ match: 'prices.replace', code: 'unavailable' });
  await assert.rejects(runPrices(pricesDeps(h.esi, store)), { code: 'unavailable' });
  assert.equal(count(h.db, 'SELECT count(*) AS n FROM price'), 0);
  // ESI's cache now answers fromCache with the book: it is not the stored one (the stored etag is empty), so the run replaces.
  const again = await runPrices(pricesDeps(h.esi, store, { now: NOW + 1000 }));
  assert.deepEqual(again, { kind: 'replaced', entries: 2 });
  assert.equal(count(h.db, 'SELECT count(*) AS n FROM price'), 2);
  // Now the stored etag equals the answer's: unchanged, and the rows stay.
  const same = await runPrices(pricesDeps(h.esi, store, { now: NOW + 2000 }));
  assert.deepEqual(same, { kind: 'unchanged' });
  assert.equal(count(h.db, 'SELECT count(*) AS n FROM price'), 2);
  assert.equal(count(h.db, `SELECT count(*) AS n FROM price_book WHERE fetched_at = ${NOW + 2000}`), 1);
});

test('prices: a 304 for a book that is not the stored one (or no stored book) fails with a code; it never marks the book fresh', async () => {
  const db = new FakeDb();
  const store = await openStore(db);
  const notModified = (etag: string | null): Pick<EsiPort, 'get'> => ({
    get: async () => ({ status: 304, body: null, pages: null, lastModified: null, etag, expiresAt: null, fromCache: false }),
  });
  const r = await runPrices(pricesDeps(notModified('"abc"'), store));
  assert.deepEqual(r, { kind: 'failed', errorCode: 'http_304' });
  const b = db.raw.prepare('SELECT fetched_at, etag, fails, error_code FROM price_book WHERE id = 1').get() as { fetched_at: number | null; etag: string | null; fails: number; error_code: string | null };
  assert.deepEqual({ ...b }, { fetched_at: null, etag: null, fails: 1, error_code: 'http_304' });
  // A stored book with the same etag: a 304 is unchanged.
  await db.write({ statements: [{ sql: "UPDATE price_book SET etag = '\"abc\"', fetched_at = 1 WHERE id = 1", params: [] }] });
  assert.deepEqual(await runPrices(pricesDeps(notModified('"abc"'), store)), { kind: 'unchanged' });
  // A stored book with another etag: not unchanged.
  assert.equal((await runPrices(pricesDeps(notModified('"other"'), store))).kind, 'failed');
});

test('prices: no price_book row at all is never "unchanged" (a cached answer replaces and creates the book state)', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }], esi: { latencyMs: 0 } });
  h.esi.prices(BOOK);
  const store = await openStore(h.db);
  await h.esi.get({ characterId: 1, path: '/markets/prices' }); // fills ESI's cache: the next answer is fromCache
  h.db.raw.exec('DELETE FROM price_book');
  const r = await runPrices(pricesDeps(h.esi, store));
  assert.notEqual(r.kind, 'unchanged');
});

// ---- names: bisect on 404 and 400 only

test('names: 404 and 400 bisect down to single ids; 403, 420, 429 and 5xx stop at once, ask once and store nothing', async () => {
  for (const status of [400, 404]) {
    const calls: number[] = [];
    // The id 3 is the bad one: a batch holding it answers `status`.
    const got = await resolveNames([1, 2, 3, 4], async ids => {
      calls.push(ids.length);
      return ids.includes(3) ? { status, body: null } : { status: 200, body: ids.map(item_id => ({ item_id, name: `N${item_id}` })) };
    }, () => 'Type');
    assert.deepEqual([...got], [[1, 'N1'], [2, 'N2'], [3, null], [4, 'N4']], `${status}`);
    assert.ok(calls.length > 1, `${status} bisected`);
  }
  for (const status of [401, 403, 420, 429, 500, 503]) {
    const calls: number[] = [];
    await assert.rejects(resolveNames([1, 2, 3, 4], async ids => { calls.push(ids.length); return { status, body: null }; }, () => 'Type'), { status });
    assert.deepEqual(calls, [4], `${status}: one call`);
  }
});

test('names: a 403 or a 420 from ESI ends the run with the status for the engine to classify; no NULL name rows, one call', async () => {
  for (const status of [403, 420]) {
    const h = fakeHost({ start: T0, characters: [{ id: OWNER, name: 'A' }], esi: { latencyMs: 0 } });
    h.esi.account(OWNER, { scopes: [SCOPE_ASSETS], assets: Array.from({ length: 2500 }, (_, i) => ({ item_id: 1000 + i, type_id: 34, quantity: 1, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: true })) });
    h.esi.fault({ path: /^lookup:character_asset_names$/ }, { status });
    const store = await openStore(h.db);
    seedAssets(h.db, 2500, i => ({ item: 1000 + i, type: 34, root: 60003760, singleton: 1 }));
    await assert.rejects(
      runNames({ esi: h.esi, store, characterId: OWNER, ownerCharId: OWNER, holderId: OWNER, now: NOW, shipOrContainer: new Set([34]), typeNameOf: () => 'Mammoth' }),
      (e: unknown) => {
        assert.equal((e as { status?: number }).status, status);
        const d = classify(outcomeOfError(e), { kind: 'asset_names', timerS: 3600 }, 0, { now: NOW, rand: () => 0 });
        assert.equal(d.state, status === 420 ? 'paused' : 'error');
        return true;
      },
    );
    assert.equal(h.esi.requests.length, 1, `${status}: no bisecting`);
    assert.equal(count(h.db, 'SELECT count(*) AS n FROM item_name'), 0, `${status}: no NULL names`);
  }
});

// ---- scope or token loss

test('names: a missing scope rejects the run with not_permitted, which the engine records as scope_missing', async () => {
  const db = new FakeDb();
  const store = await openStore(db);
  seedAssets(db, 3, i => ({ item: 10 + i, type: 34, root: 60003760, singleton: 1 }));
  const msg = `character ${OWNER} has not granted ${SCOPE_ASSETS}; re-authorise it`;
  const esi: Pick<EsiPort, 'lookup'> = { lookup: async () => { throw Object.assign(new Error(msg), { code: 'not_permitted' }); } };
  await assert.rejects(
    runNames({ esi, store, characterId: OWNER, ownerCharId: OWNER, holderId: OWNER, now: NOW, shipOrContainer: new Set([34]), typeNameOf: () => '' }),
    (e: unknown) => {
      assert.equal(classify(outcomeOfError(e), { kind: 'asset_names', timerS: 3600 }, 0, { now: NOW, rand: () => 0 }).state, 'scope_missing');
      return true;
    },
  );
  assert.equal(count(db, 'SELECT count(*) AS n FROM item_name'), 0);
});

test('structures: a lost token (re-authorization needed) writes no error row and that asker is skipped for the rest of the run', async () => {
  const db = new FakeDb();
  const store = await openStore(db);
  const askers: number[] = [];
  const esi: Pick<EsiPort, 'get'> = {
    get: async p => {
      askers.push(p.characterId);
      if (p.characterId === 1) throw Object.assign(new Error('re-authorization needed'), { code: 'unavailable' });
      return { status: 200, body: { name: 'Keepstar', solar_system_id: 30000142, type_id: 35834 }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
  const d = lookupDeps(esi, store);
  const first = await lookupStructure(d, 1_020_000_000_001, 1);
  assert.equal(first.asked, true);
  assert.equal(count(db, 'SELECT count(*) AS n FROM structure'), 0, 'no error row for a dead token');
  assert.ok(d.scopeMissing.has(1), 'character 1 asks no more this run');
  const second = await lookupStructure(d, 1_020_000_000_001, 1);
  assert.equal(second.asked, true);
  assert.deepEqual(askers, [1, 2], 'the next character asks');
  assert.equal(count(db, "SELECT count(*) AS n FROM structure WHERE owner_char_id = 2 AND state = 'ok'"), 1);
});

// The owner cell flags a character for a lost token (any kind) or a missing scope of an asset kind, never for a business scope it never granted.
test('list.holders: attention is reauth on any kind or scope_missing on an asset kind', async () => {
  const h = fakeHost({ start: T0 });
  const store = await openStore(h.db);
  const ins = h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at) VALUES (?1, ?2, ?1, ?3, ?4, ?4)");
  for (const id of [1, 2, 3, 4]) ins.run(id, 'assets', 'ok', NOW);
  ins.run(1, 'wallet', 'scope_missing', NOW);
  ins.run(1, 'contracts', 'scope_missing', NOW);
  ins.run(2, 'journal', 'reauth', NOW);
  ins.run(3, 'asset_names', 'scope_missing', NOW);
  const chars = [1, 2, 3, 4].map(id => ({ id, name: `C${id}` }));
  const holders = await readHolders(store, chars);
  assert.deepEqual(holders.map(x => [x.ownerCharId, x.attention]), [[1, false], [2, true], [3, true], [4, false]]);
});
