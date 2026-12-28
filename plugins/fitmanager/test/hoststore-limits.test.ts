// The host store against the host's real call limits: the fake host enforces the 2 MiB params cap, the 100 calls/s bucket,
// the waiting caps and the time caps (test/fakehoststore.ts), so a write that is too big, a refresh that is not all-or-nothing or a limit that is mistaken for a
// dead database shows here. Fixtures are realistic: about 5.7 KB per fit (the size of a real in-game fit with its body and index text).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DbNamespace } from '@eve-cyno/plugin-api';
import { createHostStore } from '../src/store/hoststore.js';
import { CALL_PARAM_CAP, createFakeHostStore, paramBytes, skewClock } from './fakehoststore.js';
import { CHAR_A, CHAR_B, communityEntry, draftFromEsi, esiEntry, localEntry, plainDraft, type Entry } from './storefixtures.js';

const MAX_CALL = 1.5 * 1024 * 1024;
/** pads the body so that row + body serialise to about 5.7 KB */
const bulky = (e: Entry, pad = 4600): Entry => { (e.body as any).description = 'x'.repeat(pad); return e; };
const listOf = (characterId: number, n: number, from = 1000): Array<{ row: Entry['row']; body: any }> =>
  Array.from({ length: n }, (_, i) => { const e = bulky(esiEntry(characterId, from + i)); return { row: e.row, body: e.body }; });
const failing = (db: DbNamespace, when: (call: number) => boolean): { db: DbNamespace; calls: () => number } => {
  let n = 0;
  return { calls: () => n, db: { ...db, write: async (p) => { n++; if (when(n)) throw Object.assign(new Error('the database is not available'), { code: 'unavailable' }); return db.write(p); } } };
};

describe('F2 big writes stay under the 2 MiB params cap', () => {
  test('the fixture is about 5.7 KB per fit', () => {
    const e = bulky(localEntry()); const size = JSON.stringify(e.row).length + JSON.stringify(e.body).length;
    assert.ok(size > 5000 && size < 6500, `${size}`);
  });
  test('a put of 20 000 realistic fits is written in chunks, none over 1.5 MiB, none refused', async () => {
    const h = createFakeHostStore({ quotaMB: 1024 }); await h.store.open();
    const es = Array.from({ length: 20_000 }, (_, i) => bulky(localEntry(`Fit ${String(i).padStart(5, '0')}`)));
    assert.deepEqual(await h.store.put(es), { added: 20_000, linked: 0 });
    assert.ok(h.maxCallBytes() <= MAX_CALL, `largest call ${h.maxCallBytes()} bytes`);
    assert.equal((await h.store.rows({ limit: 1 })).total, 20_000);
  });
  test('remove of many ids is chunked by the bytes of its params', async () => {
    const h = createFakeHostStore(); await h.store.open();
    const ids = Array.from({ length: 6000 }, (_, i) => `id-${'z'.repeat(400)}-${i}`);
    await h.store.remove(ids);
    assert.ok(h.maxCallBytes() <= MAX_CALL, `largest call ${h.maxCallBytes()} bytes`);
  });
  test('replaceCharacterList of the 1 600 fits an in-game list can hold works, over several writes, none over 1.5 MiB', async () => {
    const h = createFakeHostStore({ quotaMB: 512 }); await h.store.open();
    await h.store.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 1600), '2026-11-04T08:00:00.000Z');
    assert.ok(h.maxCallBytes() <= MAX_CALL, `largest call ${h.maxCallBytes()} bytes`);
    assert.ok(h.writes.length >= 3, `${h.writes.length} writes`);
    assert.equal((await h.store.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 5000 })).total, 1600);
    assert.equal(await h.store.asOf!(CHAR_A.id), '2026-11-04T08:00:00.000Z');
    const t = await h.tables();
    assert.equal(t.bodies!.filter((r) => r.owner === CHAR_A.id).length, 1600); assert.equal(t.fits_index!.filter((r) => r.owner === CHAR_A.id).length, 1600);
    assert.equal(t.fits_pending!.length, 0, 'the staging rows are gone after the swap');
  });
  test('replacing a big list with another: the old list is gone, the new one complete, the neighbours untouched', async () => {
    const h = createFakeHostStore({ quotaMB: 512 }); await h.store.open();
    const keep = localEntry('Keeper'); const b = esiEntry(CHAR_B.id, 5); await h.store.put([keep, b]);
    await h.store.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 700), '2026-11-04T08:00:00.000Z');
    await h.store.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 700, 5000), '2026-11-04T09:00:00.000Z');
    const ids = (await h.store.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 5000 })).rows.map((r) => r.id);
    assert.equal(ids.length, 700); assert.ok(ids.every((id) => Number(id.split('-')[2]) >= 5000));
    assert.ok(await h.store.body(keep.row.id)); assert.ok(await h.store.body(b.row.id));
    assert.equal(await h.store.asOf!(CHAR_A.id), '2026-11-04T09:00:00.000Z');
  });
  test('a refresh that fails in a staging write leaves the old list and its as-of time intact and no half list; the next refresh cleans up', async () => {
    const h = createFakeHostStore({ quotaMB: 512 }); await h.store.open();
    const old = listOf(CHAR_A.id, 300); await h.store.replaceCharacterList(CHAR_A.id, old, '2026-11-04T08:00:00.000Z');
    const before = (await h.store.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 5000 })).rows.map((r) => r.id).sort();
    const f = failing(h.db, (n) => n === 2); const s = createHostStore({ db: f.db, sleep: (ms) => h.clock.sleep(ms) }); await s.open();
    await assert.rejects(s.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 900, 7000), '2026-11-04T10:00:00.000Z'), (e: any) => e.code === 'unavailable');
    assert.deepEqual((await h.store.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 5000 })).rows.map((r) => r.id).sort(), before);
    assert.equal(await h.store.asOf!(CHAR_A.id), '2026-11-04T08:00:00.000Z');
    assert.equal((await h.store.index.query({ words: [] }, 5000)).length, 300, 'the search sees the old list only');
    assert.equal((await h.store.counts()).owner[`char:${CHAR_A.id}`], 300);
    await h.store.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 10, 9000), '2026-11-04T11:00:00.000Z');
    assert.equal((await h.tables()).fits_pending!.length, 0);
    assert.equal((await h.store.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 5000 })).total, 10);
  });
  test('an empty refresh after a failed one does not publish the stale staging rows', async () => {
    const h = createFakeHostStore({ quotaMB: 512 }); await h.store.open();
    await h.store.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 300), '2026-11-04T08:00:00.000Z');
    const f = failing(h.db, (n) => n === 2); const s = createHostStore({ db: f.db, sleep: (ms) => h.clock.sleep(ms) }); await s.open();
    await assert.rejects(s.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 900, 7000), '2026-11-04T10:00:00.000Z'), (e: any) => e.code === 'unavailable');
    assert.ok((await h.tables()).fits_pending!.length > 0, 'the failed refresh left staging rows');
    await h.store.replaceCharacterList(CHAR_A.id, [], '2026-11-04T11:00:00.000Z');
    assert.equal((await h.store.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 5000 })).total, 0);
    assert.equal((await h.tables()).fits_pending!.length, 0);
    assert.equal(await h.store.asOf!(CHAR_A.id), '2026-11-04T11:00:00.000Z');
  });
  test('a refresh whose final swap fails changes nothing visible', async () => {
    const h = createFakeHostStore({ quotaMB: 512 }); await h.store.open();
    await h.store.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 50), '2026-11-04T08:00:00.000Z');
    const before = JSON.stringify((await h.tables()).fits);
    const w0 = h.writes.length; let last = 0;
    const f = { ...h.db, write: async (p: any) => { last++; if (p.statements.some((s: any) => /INSERT OR REPLACE INTO meta/.test(s.sql))) throw Object.assign(new Error('nope'), { code: 'unavailable' }); return h.db.write(p); } };
    const s = createHostStore({ db: f, sleep: (ms) => h.clock.sleep(ms) }); await s.open();
    await assert.rejects(s.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 60, 7000), '2026-11-04T10:00:00.000Z'));
    assert.ok(last >= 2 && h.writes.length > w0);
    assert.equal(JSON.stringify((await h.tables()).fits), before); assert.equal(await h.store.asOf!(CHAR_A.id), '2026-11-04T08:00:00.000Z');
  });
  test('an empty list still clears the old one and sets the as-of time', async () => {
    const h = createFakeHostStore(); await h.store.open();
    await h.store.replaceCharacterList(CHAR_A.id, listOf(CHAR_A.id, 5), '2026-11-04T08:00:00.000Z');
    await h.store.replaceCharacterList(CHAR_A.id, [], '2026-11-04T09:00:00.000Z');
    assert.equal((await h.store.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 50 })).total, 0); assert.equal(await h.store.asOf!(CHAR_A.id), '2026-11-04T09:00:00.000Z');
  });
});

describe('F1 purgeAbsentOwners deletes what a gone character owned (until the host does, assets lane A4)', () => {
  async function world() {
    const h = createFakeHostStore(); const s = h.store; await s.open();
    const a = esiEntry(CHAR_A.id, 1); const b = esiEntry(CHAR_B.id, 2); const l = localEntry('Quixotic local'); const { entry: dr, origin } = draftFromEsi(CHAR_A.id, 1);
    await s.put([a, b, l, dr, communityEntry(), plainDraft()]);
    await s.replaceCharacterList(CHAR_A.id, [{ row: a.row, body: a.body as never, names: ['Zorb A'] }], '2026-11-04T08:00:00.000Z');
    await s.replaceCharacterList(CHAR_B.id, [{ row: b.row, body: b.body as never, names: ['Zorb B'] }], '2026-11-04T08:30:00.000Z');
    await s.overlays.put({ key: `esi/${CHAR_A.id}/h/N`, tags: ['t'], folderId: null }, CHAR_A.id); await s.origins.put(origin, CHAR_A.id);
    await (s.runs as any).put({ id: 'run-a' }, CHAR_A.id); await (s.proposals as any).put({ id: 'prop-a', skill: { kind: 'character', characterId: CHAR_A.id } }, CHAR_A.id); await (s.proposals as any).put({ id: 'prop-all', skill: { kind: 'allV' } }, null);
    await s.collections.put({ id: 'c1', root: 'local', label: 'C', importedAt: 'x', doctrines: [] } as any, null);
    return { h, s, a, b, l, dr };
  }
  const ownedBy = (t: Record<string, any[]>, id: number): string[] => Object.entries(t).flatMap(([table, recs]) => recs.filter((r) => r.owner === id).map(() => table));
  test('with the present list [B]: nothing of A is left in any table (fits, bodies, index, overlays, origins, runs, proposals, as-of), B and the NULL-owner rows stay', async () => {
    const { h, s, a, b, l, dr } = await world();
    assert.ok(ownedBy(await h.tables(), CHAR_A.id).length >= 8);
    const n = await s.purgeAbsentOwners([CHAR_B.id]);
    assert.ok(n >= 1);
    assert.deepEqual(ownedBy(await h.tables(), CHAR_A.id), []);
    assert.equal(await s.body(a.row.id), null); assert.equal(await s.asOf!(CHAR_A.id), null);
    assert.equal((await s.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 10 })).total, 0);
    assert.equal((await s.counts()).owner[`char:${CHAR_A.id}`], undefined);
    assert.deepEqual((await s.index.query({ words: ['zorb'] }, 10)).map((x) => x.id), [b.row.id], 'only B is searchable');
    assert.equal((await s.designCounts([a.row.designKey])).get(a.row.designKey), (await h.tables()).fits!.filter((r) => r.designKey === a.row.designKey).length);
    assert.ok(await s.body(b.row.id)); assert.equal(await s.asOf!(CHAR_B.id), '2026-11-04T08:30:00.000Z');
    assert.ok(await s.body(l.row.id)); assert.ok(await s.body(dr.row.id));
    assert.deepEqual((await (s.proposals as any).list()).map((p: any) => p.id), ['prop-all']);
    assert.equal((await s.collections.list()).length, 1);
    assert.deepEqual((await s.index.query({ words: ['quixotic'] }, 10)).map((x) => x.id), [l.row.id]);
  });
  test('with the present list []: no owned row of anyone is left; every NULL-owner row survives', async () => {
    const { h, s } = await world();
    const nullBefore = JSON.stringify(Object.fromEntries(Object.entries(await h.tables()).map(([k, v]) => [k, v.filter((r) => r.owner === null)])));
    await s.purgeAbsentOwners([]);
    const t = await h.tables();
    for (const [table, recs] of Object.entries(t)) assert.equal(recs.some((r) => typeof r.owner === 'number'), false, table);
    assert.equal(JSON.stringify(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.filter((r) => r.owner === null)]))), nullBefore);
    assert.ok(t.fits!.length >= 3);
  });
  test('nothing to purge when every owner is present: no row changes', async () => {
    const { h, s } = await world(); const before = JSON.stringify(await h.tables());
    assert.equal(await s.purgeAbsentOwners([CHAR_A.id, CHAR_B.id]), 0); assert.equal(JSON.stringify(await h.tables()), before);
  });
  test('staging rows of a gone character are purged too', async () => {
    const { h, s } = await world();
    await h.db.write({ statements: [{ sql: `INSERT INTO fits_pending (owner, id, hash, ref_key, design_key, root, owner_key, kind, name, sort_name, data, body, names, text) VALUES (:o, 'p', 'h', 'r', 'd', 'characters', 'k', 'fit', 'n', 'n', '{}', '{}', '[]', '')`, params: { o: CHAR_A.id } }] });
    await s.purgeAbsentOwners([CHAR_B.id]);
    assert.equal((await h.tables()).fits_pending!.length, 0);
  });
});

describe('F3 the call limits are not a dead database', () => {
  const sleeps = (h: ReturnType<typeof createFakeHostStore>): { count: () => number } => { let n = 0; const sleep = h.clock.sleep; h.clock.sleep = async (ms) => { n++; return sleep(ms); }; return { count: () => n }; };
  test('a rate_limited call is retried after a short backoff and succeeds; the schema is not migrated again', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([localEntry()]);
    let migrates = 0; const db: DbNamespace = { ...h.db, migrate: async (p) => { migrates++; return h.db.migrate(p); } };
    const s = createHostStore({ db, sleep: (ms) => h.clock.sleep(ms) }); await s.open(); const m0 = migrates;
    const w = sleeps(h);
    h.spend(100);                                            // another namespace of the plugin emptied the bucket
    assert.equal((await s.rows({ limit: 10 })).total, 1);
    assert.ok(w.count() >= 1, 'it waited'); assert.equal(migrates, m0, 'a limit is not a reason to migrate again');
  });
  test('a limit that does not lift surfaces as unavailable after a bounded number of tries, and the store works at once when it lifts', async () => {
    const h = createFakeHostStore(); await h.store.open(); let calls = 0; let on = true;
    const db: DbNamespace = { ...h.db, query: async (p) => { calls++; if (on) throw Object.assign(new Error('too many calls'), { code: 'rate_limited' }); return h.db.query(p); } };
    const s = createHostStore({ db, sleep: (ms) => h.clock.sleep(ms) }); await s.open();
    await assert.rejects(s.counts(), (e: any) => e.code === 'unavailable');
    assert.ok(calls >= 2 && calls <= 8, `${calls} tries`);
    on = false; await assert.doesNotReject(s.counts());
  });
  test('a write that hits the limit is retried whole, not duplicated', async () => {
    const h = createFakeHostStore(); await h.store.open();
    h.spend(100); await h.store.put([localEntry('One')]);
    assert.equal((await h.store.rows({ limit: 10 })).total, 1);
  });
  test('more than 100 quick calls in a row all succeed (the bucket refills during the backoff)', async () => {
    const h = createFakeHostStore(); await h.store.open();
    for (let i = 0; i < 260; i++) await h.store.body('x');
  });
  test('concurrent calls beyond the waiting cap are retried too, not failed', async () => {
    const h = createFakeHostStore({ rateLimit: false }); await h.store.open();
    const r = await Promise.allSettled(Array.from({ length: 60 }, () => h.store.body('x')));
    assert.deepEqual(r.filter((x) => x.status === 'rejected'), []);
  });
});

describe('F6 too_large is the quota only when the host says so', () => {
  const tooLarge = (db: DbNamespace, message: string): DbNamespace => ({ ...db, write: async () => { throw Object.assign(new Error(message), { code: 'too_large' }); } });
  const nearFull = (db: DbNamespace): DbNamespace => ({ ...db, usage: async () => ({ bytes: 96 * 1024 * 1024, quotaBytes: 100 * 1024 * 1024, quarantinedAt: null } as any) });
  test('a value over 1 MiB stays too_large although the database is 96 % used', async () => {
    const h = createFakeHostStore(); const s = createHostStore({ db: nearFull(tooLarge(h.db, 'a value is larger than 1 MiB')) }); await s.open();
    await assert.rejects(s.put([localEntry()]), (e: any) => e.code === 'too_large');
  });
  test('the quota message is full with the used and quota bytes whatever the usage', async () => {
    const h = createFakeHostStore(); const db = tooLarge(h.db, 'the database is full'); const s = createHostStore({ db }); await s.open();
    await assert.rejects(s.put([localEntry()]), (e: any) => e.code === 'full' && typeof e.used === 'number' && typeof e.quota === 'number');
  });
  test('an unknown too_large with a database at the limit is still not called full', async () => {
    const h = createFakeHostStore(); const s = createHostStore({ db: nearFull(tooLarge(h.db, 'something else')) }); await s.open();
    await assert.rejects(s.put([localEntry()]), (e: any) => e.code === 'too_large');
  });
});

describe('F5 remove is idempotent: a retry finishes what a failed call left', () => {
  test('a remove that fails after its first chunk leaves whole fits only; the same call again removes the rest', async () => {
    const h = createFakeHostStore(); await h.store.open();
    const es = Array.from({ length: 2500 }, () => localEntry()); await h.store.put(es);
    const ids = es.map((e) => e.row.id);
    const f = failing(h.db, (n) => n === 2); const s = createHostStore({ db: f.db, sleep: (ms) => h.clock.sleep(ms) }); await s.open();
    await assert.rejects(s.remove(ids), (e: any) => e.code === 'unavailable');
    const t = await h.tables();
    assert.ok(t.fits!.length > 0 && t.fits!.length < 2500, `${t.fits!.length} left`);
    assert.deepEqual(t.bodies!.map((r) => r.id).sort(), t.fits!.map((r) => r.id).sort(), 'no fit without its body, no body without its fit');
    await s.remove(ids);
    assert.equal((await h.tables()).fits!.length, 0); assert.equal((await h.tables()).fits_index!.length, 0);
    await assert.doesNotReject(s.remove(ids));
  });
});

describe('the fake host is faithful to the caps it stands for', () => {
  const ins = (id: string, n: number) => ({ sql: 'INSERT INTO collections (id, data) VALUES (:id, :d)', params: { id, d: JSON.stringify('x'.repeat(Math.max(0, n - 2))) } });
  test('params over 2 MiB, counted as the preload counts, are too_large and change nothing', async () => {
    const h = createFakeHostStore(); await h.store.open();
    const big = { statements: [ins('a', 900_000), ins('b', 900_000), ins('c', 900_000)] };
    assert.ok(paramBytes(big) > CALL_PARAM_CAP);
    await assert.rejects(h.db.write(big), (e: any) => e.code === 'too_large');
    assert.equal((await h.store.collections.list()).length, 0);
    await h.db.write({ statements: [ins('a', 900_000), ins('b', 900_000)] });
    assert.equal((await h.store.collections.list()).length, 2);
  });
  test('100 calls a second per plugin: the 101st in the same instant is rate_limited, the bucket refills with time, other namespaces share it', async () => {
    let t = 1_000_000; const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
    const h = createFakeHostStore({ clock });
    for (let i = 0; i < 100; i++) await h.db.usage();
    await assert.rejects(h.db.usage(), (e: any) => e.code === 'rate_limited');
    t += 10; await h.db.usage();                            // 10 ms give one token back
    await assert.rejects(h.db.usage(), (e: any) => e.code === 'rate_limited');
    t += 1000; h.spend(60); for (let i = 0; i < 40; i++) await h.db.usage();   // the other namespaces' 60 calls count against the same bucket
    await assert.rejects(h.db.usage(), (e: any) => e.code === 'rate_limited');
  });
  test('with the bucket off nothing is limited by rate', async () => {
    const h = createFakeHostStore({ rateLimit: false }); await h.store.open();
    for (let i = 0; i < 300; i++) await h.db.usage();
  });
  test('at most 32 calls wait; the one after is rate_limited', async () => {
    const h = createFakeHostStore({ rateLimit: false }); await h.store.open();
    const r = await Promise.allSettled(Array.from({ length: 40 }, () => h.db.usage()));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 33, 'one runs, 32 wait');
    assert.equal(r.filter((x) => x.status === 'rejected' && (x as any).reason.code === 'rate_limited').length, 7);
  });
  test('at most 8 MiB of params wait', async () => {
    const h = createFakeHostStore({ rateLimit: false }); await h.store.open();
    const r = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => h.db.write({ statements: [ins(`w${i}a`, 900_000), ins(`w${i}b`, 900_000)] })));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 5, 'one runs, four wait (7.2 MiB), the sixth would pass 8 MiB');
    assert.equal(r.filter((x) => x.status === 'rejected' && (x as any).reason.code === 'rate_limited').length, 3);
  });
  test('time caps through slow(ms): a query over 10 s and a write over 30 s time out and change nothing; shorter ones pass', async () => {
    const h = createFakeHostStore({ rateLimit: false }); await h.store.open();
    h.slow(11_000); await assert.rejects(h.db.query({ sql: 'SELECT 1' }), (e: any) => e.code === 'timeout');
    h.slow(9_000); await h.db.query({ sql: 'SELECT 1' });
    h.slow(11_000); await h.db.write({ statements: [ins('a', 2)] });
    h.slow(31_000); await assert.rejects(h.db.write({ statements: [ins('b', 2)] }), (e: any) => e.code === 'timeout');
    assert.deepEqual((await h.store.collections.list()).length, 1);
  });
  test('the default clock is real time plus the waits it skipped', async () => {
    const c = skewClock(); const t0 = c.now(); await c.sleep(5000); assert.ok(c.now() - t0 >= 5000);
  });
});
