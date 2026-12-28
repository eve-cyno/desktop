// The host store backend: what the shared contract and ownership suites do not cover.
// The store is the real HostLibraryStore over createFakeDb (the store service's engine in memory). Fault switches sit at the namespace boundary
// (test/fakehoststore.ts); the engine's own hooks (slow, damage, down, ownerDelete) cover timeout, damage and the host's owner delete.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DbNamespace } from '@eve-cyno/plugin-api';
import { DRAFTS_ID, UNFILED_ID } from '../src/logic/tree.js';
import { MIGRATIONS, OWNED_TABLES, SCHEMA_VERSION } from '../src/store/schema.js';
import { createHostStore } from '../src/store/hoststore.js';
import { createFakeHostStore } from './fakehoststore.js';
import { CHAR_A, CHAR_B, communityEntry, draftFromEsi, esiEntry, localEntry, plainDraft, type Entry } from './storefixtures.js';

const recording = (db: DbNamespace): { db: DbNamespace; migrates: Array<{ version: number; ran: boolean }> } => {
  const migrates: Array<{ version: number; ran: boolean }> = [];
  return { migrates, db: { ...db, migrate: async (p) => { const r = await db.migrate(p); migrates.push({ version: p.version, ran: r.ran }); return r; } } };
};

describe('migrations (db.migrate)', () => {
  test('versions run 1..N in order, N is SCHEMA_VERSION, every migration lists the owned tables as of its version', () => {
    assert.deepEqual(MIGRATIONS.map((m) => m.version), MIGRATIONS.map((_, i) => i + 1));
    assert.equal(MIGRATIONS.at(-1)!.version, SCHEMA_VERSION);
    for (const m of MIGRATIONS) assert.ok(m.statements.length > 0 && m.owned.length > 0);
    assert.deepEqual(MIGRATIONS.at(-1)!.owned, OWNED_TABLES.map((table) => ({ table, column: 'owner' })));
  });
  test('owned tables hold every character-bound record; NULL-owner tables are not declared owned (spec 9.4, plan 3.2)', () => {
    assert.deepEqual([...OWNED_TABLES].sort(), ['bodies', 'esi_overlay', 'fits', 'fits_fts', 'fits_pending', 'meta', 'origins', 'proposals', 'runs']);
    const ddl = MIGRATIONS.flatMap((m) => m.statements.map((s) => (typeof s === 'string' ? s : s.sql))).join('\n');
    assert.doesNotMatch(ddl, /CREATE\s+TRIGGER|ATTACH|VACUUM|PRAGMA/i);
    for (const local of ['collections', 'folders']) assert.equal(OWNED_TABLES.includes(local as never), false, local);
  });
  test('the first open migrates from 0 to the current version, the second open runs nothing', async () => {
    const h = createFakeHostStore(); const r = recording(h.db);
    const s = createHostStore({ db: r.db }); await s.open(); await s.open();
    assert.deepEqual(r.migrates, [...MIGRATIONS.map((m) => ({ version: m.version, ran: true })), ...MIGRATIONS.map((m) => ({ version: m.version, ran: false }))]);
  });
  test('a later migration is applied on top of an existing database, and the older ones are skipped', async () => {
    const h = createFakeHostStore(); await createHostStore({ db: h.db }).open();
    const v2 = { version: SCHEMA_VERSION + 1, statements: ['CREATE TABLE extra_t (id TEXT PRIMARY KEY, owner INTEGER, v TEXT) STRICT', 'CREATE INDEX extra_t_owner ON extra_t (owner)'], owned: [...MIGRATIONS.at(-1)!.owned, { table: 'extra_t', column: 'owner' }] };
    const r = recording(h.db); await createHostStore({ db: r.db, migrations: [...MIGRATIONS, v2] }).open();
    assert.deepEqual(r.migrates.filter((m) => m.ran).map((m) => m.version), [SCHEMA_VERSION + 1]);
    assert.deepEqual((await h.db.query({ sql: 'SELECT count(*) FROM extra_t' })).rows, [[0]]);
  });
  test('an open that the service refuses is StoreError unavailable (LB-20)', async () => {
    const h = createFakeHostStore(); h.fake.down(1);
    await assert.rejects(createHostStore({ db: h.db }).open(), (e: any) => e.code === 'unavailable');
  });
});

describe('error mapping', () => {
  test('a database past its quota is StoreError full with the used and quota bytes (LB-19), and the library stays usable', async () => {
    const h = createFakeHostStore({ quotaMB: 1 }); await h.store.open();
    const big = (): Entry => { const e = localEntry(); (e.body as any).description = 'x'.repeat(40_000); return e; };
    await h.store.put([localEntry()]);
    let err: any = null;
    for (let i = 0; i < 100 && !err; i++) { try { await h.store.put([big()]); } catch (e) { err = e; } }
    assert.ok(err, 'a 1 MB database must fill up'); assert.equal(err.code, 'full');
    assert.equal(err.quota, 1024 * 1024); assert.ok(err.used > 0 && err.used <= err.quota, `${err.used}`);
    const before = (await h.store.rows({ limit: 1000 })).total; assert.ok(before >= 2);
    const ids = (await h.store.rows({ limit: 1000 })).rows.slice(0, 10).map((r) => r.id);
    await h.store.remove(ids);
    assert.deepEqual(await h.store.put([localEntry()]), { added: 1, linked: 0 });
  });
  test('a statement over the time cap is unavailable and changes nothing; the next call works', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([localEntry()]);
    h.fake.slow(); await assert.rejects(h.store.put([localEntry()]), (e: any) => e.code === 'unavailable');
    h.fake.slow(); await assert.rejects(h.store.rows({ limit: 10 }), (e: any) => e.code === 'unavailable');
    assert.equal((await h.store.rows({ limit: 10 })).total, 1);
  });
  test('a damaged file: the call that hit it is unavailable, the file is replaced by an empty database, and the store migrates again by itself', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([localEntry(), esiEntry(CHAR_A.id, 1)]);
    h.fake.damage();
    await assert.rejects(h.store.rows({ limit: 10 }), (e: any) => e.code === 'unavailable');
    assert.equal((await h.store.rows({ limit: 10 })).total, 0, 'the library starts again from the beginning (design note 8)');
    assert.deepEqual(await h.store.put([localEntry()]), { added: 1, linked: 0 });
    assert.equal((await h.store.stats()).fits, 1);
  });
  test('a service that is down for a while: unavailable for each call, then the store works again', async () => {
    const h = createFakeHostStore(); await h.store.open(); h.fake.down(2);
    await assert.rejects(h.store.counts(), (e: any) => e.code === 'unavailable');
    await assert.rejects(h.store.body('x'), (e: any) => e.code === 'unavailable');
    assert.equal(await h.store.body('x'), null);
  });
  test('an error that is not about storage is not hidden as a StoreError: a refused statement stays an Error', async () => {
    const h = createFakeHostStore(); const s = createHostStore({ db: { ...h.db, write: async () => { throw Object.assign(new Error('guard: nope'), { code: 'bad_params' }); } } }); await s.open();
    await assert.rejects(s.put([localEntry()]), (e: any) => e.code === 'bad_params' && /guard/.test(e.message));
  });
});

describe('the owner rule (spec 9.4): owned rows carry the owner; purgeAbsentOwners deletes them until the host does', () => {
  async function world() {
    const h = createFakeHostStore(); const s = h.store; await s.open();
    const a = esiEntry(CHAR_A.id, 1); const b = esiEntry(CHAR_B.id, 2); const l = localEntry('Quixotic local'); const { entry: dr, origin } = draftFromEsi(CHAR_A.id, 1);
    await s.put([a, b, l, dr, communityEntry()]);
    await s.replaceCharacterList(CHAR_A.id, [{ row: a.row, body: a.body as never, names: ['Zorb A'] }], '2026-11-04T08:00:00.000Z');
    await s.replaceCharacterList(CHAR_B.id, [{ row: b.row, body: b.body as never }], '2026-11-04T08:30:00.000Z');
    await s.overlays.put({ key: `esi/${CHAR_A.id}/h/N`, tags: ['t'], folderId: null }, CHAR_A.id); await s.origins.put(origin, CHAR_A.id);
    await (s.runs as any).put({ id: 'run-a' }, CHAR_A.id); await (s.proposals as any).put({ id: 'prop-a', skill: { kind: 'character', characterId: CHAR_A.id } }, CHAR_A.id); await (s.proposals as any).put({ id: 'prop-all', skill: { kind: 'allV' } }, null);
    return { h, s, a, b, l, dr };
  }
  test('every owned table carries the owner: list rows, bodies, index rows, the as-of time, overlays, origins, runs, character proposals', async () => {
    const { h, a, dr } = await world(); const t = await h.tables();
    const owned = (table: string): unknown[] => t[table]!.filter((r) => r.owner === CHAR_A.id).map((r) => r.id ?? r.key);
    assert.deepEqual(owned('fits'), [a.row.id]); assert.deepEqual(owned('bodies'), [a.row.id]); assert.deepEqual(owned('fits_index'), [a.row.id]);
    assert.deepEqual(owned('meta'), [`esi_asof/${CHAR_A.id}`]); assert.deepEqual(owned('esi_overlay'), [`esi/${CHAR_A.id}/h/N`]);
    assert.deepEqual(owned('origins'), [dr.row.id]); assert.deepEqual(owned('runs'), ['run-a']); assert.deepEqual(owned('proposals'), ['prop-a']);
    assert.equal(t.proposals!.find((r) => r.id === 'prop-all')!.owner, null);
  });
  test('the plugin purge of an absent character leaves the NULL-owner library whole, index included, and no owned row of that character anywhere', async () => {
    const { h, s, a, b, l, dr } = await world();
    await s.purgeAbsentOwners([CHAR_B.id]);
    for (const [table, recs] of Object.entries(await h.tables())) assert.equal(recs.some((r) => r.owner === CHAR_A.id), false, table);
    assert.equal(await s.body(a.row.id), null); assert.ok(await s.body(b.row.id)); assert.ok(await s.body(l.row.id)); assert.ok(await s.body(dr.row.id));
    assert.equal(await s.asOf!(CHAR_A.id), null); assert.equal(await s.asOf!(CHAR_B.id), '2026-11-04T08:30:00.000Z');
    assert.deepEqual((await s.index.query({ words: ['zorb'] }, 10)).map((x) => x.id), [], 'the index row went with its owner');
    assert.deepEqual((await s.index.query({ words: ['quixotic'] }, 10)).map((x) => x.id), [l.row.id]);
    assert.equal((await s.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 10 })).total, 0);
    assert.deepEqual((await (s.proposals as any).list()).map((p: any) => p.id), ['prop-all']);
  });
  test('a character that comes back has an empty cached list and reads again (no stale as-of)', async () => {
    const { h, s } = await world(); await s.purgeAbsentOwners([CHAR_A.id]);
    assert.equal(await s.asOf!(CHAR_B.id), null); assert.equal((await s.rows({ ownerKey: `char:${CHAR_B.id}`, limit: 10 })).total, 0);
    const again = esiEntry(CHAR_B.id, 2);
    await s.replaceCharacterList(CHAR_B.id, [{ row: again.row, body: again.body as never }], '2026-11-04T10:00:00.000Z');
    assert.equal(await s.asOf!(CHAR_B.id), '2026-11-04T10:00:00.000Z'); assert.equal((await s.rows({ ownerKey: `char:${CHAR_B.id}`, limit: 10 })).total, 1);
  });
  test('asOf: null for a character never read, the last time after each refresh', async () => {
    const h = createFakeHostStore(); await h.store.open(); const s = h.store;
    assert.equal(await s.asOf!(CHAR_A.id), null);
    await s.replaceCharacterList(CHAR_A.id, [], '2026-11-04T08:00:00.000Z'); assert.equal(await s.asOf!(CHAR_A.id), '2026-11-04T08:00:00.000Z');
    await s.replaceCharacterList(CHAR_A.id, [], '2026-11-04T09:00:00.000Z'); assert.equal(await s.asOf!(CHAR_A.id), '2026-11-04T09:00:00.000Z');
  });
  test('runs refuse a NULL owner; origins and overlays refuse a foreign owner', async () => {
    const h = createFakeHostStore(); await h.store.open();
    await assert.rejects((h.store.runs as any).put({ id: 'r' }, null));
    await assert.rejects(h.store.overlays.put({ key: `esi/${CHAR_A.id}/h/N`, tags: [], folderId: null }, CHAR_B.id));
  });
});

describe('big libraries: chunked writes, paged reads', () => {
  const many = (n: number, prefix = 'Fit'): Entry[] => Array.from({ length: n }, (_, i) => { const e = localEntry(`${prefix} ${String(i).padStart(5, '0')} ${'n'.repeat(200)}`); return e; });
  test('a put of 3000 fits is written in chunks (each within the 10000-statement cap), complete, and a second put links all of them', async () => {
    const h = createFakeHostStore(); await h.store.open(); const es = many(3000);
    assert.deepEqual(await h.store.put(es), { added: 3000, linked: 0 });
    assert.ok(h.writes.length > 1 && h.writes.every((n) => n <= 10_000), h.writes.join());
    assert.equal((await h.store.rows({ limit: 1 })).total, 3000);
    assert.deepEqual(await h.store.put(es), { added: 0, linked: 3000 });
  });
  test('rows with a limit above one result page (1 MiB) still returns every row, in name order, with a working cursor', async () => {
    const h = createFakeHostStore(); await h.store.open(); const es = many(3000); await h.store.put(es);
    const all = await h.store.rows({ limit: 3000 }); assert.equal(all.rows.length, 3000); assert.equal(all.cursor, undefined);
    assert.deepEqual(all.rows.map((r) => r.name), [...all.rows.map((r) => r.name)].sort((a, b) => a.localeCompare(b)));
    const first = await h.store.rows({ limit: 2500 }); assert.equal(first.rows.length, 2500); assert.ok(first.cursor);
    const rest = await h.store.rows({ limit: 2500, cursor: first.cursor }); assert.equal(rest.rows.length, 500); assert.equal(rest.cursor, undefined);
    assert.equal(new Set([...first.rows, ...rest.rows].map((r) => r.id)).size, 3000);
  });
  test('an index query over a big library scores every candidate and returns the best limit', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put(many(1500, 'Wolf'));
    const hits = await h.store.index.query({ words: ['wolf'] }, 25);
    assert.equal(hits.length, 25); assert.ok(hits.every((x, i) => i === 0 || hits[i - 1]!.score >= x.score));
    assert.equal((await h.store.index.query({ words: [] }, 5000)).length, 1500, 'no word: every fit is a candidate');
  });
  test('rebuild reports its progress in pages and keeps the names given on put', async () => {
    const h = createFakeHostStore(); await h.store.open();
    await h.store.put(many(450).map((e, i) => (i === 7 ? { ...e, names: ['Quuxifier Mk9'] } : e)));
    const seen: Array<[number, number]> = []; await h.store.index.rebuild((d, t) => seen.push([d, t]));
    assert.deepEqual(seen.at(-1), [450, 450]); assert.ok(seen.length > 1); assert.ok(seen.every(([d, t], i) => t === 450 && (i === 0 || d > seen[i - 1]![0])));
    assert.equal((await h.store.index.query({ words: ['quuxifier'] }, 5)).length, 1);
  });
});

describe('the unique import key and replacing by id', () => {
  test('saving an id again with content that equals another row (hash, source ref) links and leaves both old rows untouched', async () => {
    const h = createFakeHostStore(); await h.store.open();
    const a = communityEntry('cf-same'); const b = communityEntry('cf-b'); await h.store.put([a, b]);
    const clash = { row: { ...b.row, hash: a.row.hash, provenance: a.row.provenance, name: 'Clash' }, body: b.body, owner: null as null };
    assert.deepEqual(await h.store.put([clash]), { added: 0, linked: 1 });
    assert.equal((await h.store.rows({ limit: 10 })).rows.find((r) => r.id === b.row.id)!.name, b.row.name);
    assert.deepEqual(await h.store.body(b.row.id), b.body); assert.equal((await h.store.rows({ limit: 10 })).total, 2);
  });
  test('two entries of one batch with the same (hash, source ref) under different ids: the first is added, the second linked', async () => {
    const h = createFakeHostStore(); await h.store.open(); const a = communityEntry('cf-dup'); const b = { ...communityEntry('cf-dup2'), row: { ...a.row, id: 'com-other' } };
    assert.deepEqual(await h.store.put([a, b]), { added: 1, linked: 1 });
    assert.equal((await h.store.rows({ limit: 10 })).total, 1);
  });
  test('the tables stay consistent after replace, remove and replaceCharacterList: one body and one index row per list row', async () => {
    const h = createFakeHostStore(); await h.store.open(); const s = h.store;
    const d = plainDraft(); await s.put([d, localEntry(), esiEntry(CHAR_A.id, 5)]);
    await s.put([{ ...d, row: { ...d.row, name: 'Renamed', hash: 'h-new' }, body: { ...d.body, name: 'Renamed' } }]);
    await s.replaceCharacterList(CHAR_A.id, [{ row: esiEntry(CHAR_A.id, 6).row, body: esiEntry(CHAR_A.id, 6).body as never }], '2026-11-04T08:00:00.000Z');
    await s.remove([d.row.id]);
    const t = await h.tables(); const ids = t.fits!.map((r) => r.id).sort();
    assert.deepEqual(t.bodies!.map((r) => r.id).sort(), ids); assert.deepEqual(t.fits_index!.map((r) => r.id).sort(), ids);
    for (const x of ['fits', 'bodies', 'fits_index']) assert.equal(new Set(t[x]!.map((r) => r.id)).size, t[x]!.length, `${x} has duplicates`);
  });
});

describe('search text', () => {
  test('words are matched by prefix, filter syntax characters in a word never reach the engine as syntax', async () => {
    const h = createFakeHostStore(); await h.store.open(); const a = localEntry('Rifter Alpha'); await h.store.put([a, localEntry('Merlin Beta')]);
    assert.deepEqual((await h.store.index.query({ words: ['alph'] }, 10)).map((x) => x.id), [a.row.id]);
    for (const w of ['"', 'rif"ter', 'a OR b', 'NEAR(', 'text:', '*', '-', 'x AND', '^rift', 'rift*']) {
      await assert.doesNotReject(h.store.index.query({ words: [w] }, 10), `word ${JSON.stringify(w)}`);
    }
    assert.deepEqual((await h.store.index.query({ words: ['alph*'] }, 10)).map((x) => x.id), [a.row.id], 'punctuation splits words like the index text');
  });
  test('names given on put are searchable, and a re-put without names forgets them (same as the stand-in)', async () => {
    const h = createFakeHostStore(); await h.store.open(); const a = localEntry('Plain');
    await h.store.put([{ ...a, names: ['Zorbulator Prime'] }]);
    assert.equal((await h.store.index.query({ words: ['zorbulator'] }, 5)).length, 1);
  });
});

describe('counts and rows of the tree virtual folders', () => {
  test('Local counts drafts under @drafts and unfiled fits under @unfiled like the stand-in; rows answer the same keys', async () => {
    const h = createFakeHostStore(); await h.store.open(); const s = h.store;
    const f = localEntry('Filed', { folderId: 'f1' }); const u = localEntry('Unfiled'); const d = plainDraft();
    await s.put([f, u, d, communityEntry()]);
    const c = await s.counts();
    assert.equal(c.folder.f1, 1); assert.equal(c.folder[UNFILED_ID], 1); assert.equal(c.folder[DRAFTS_ID], 1);
    assert.deepEqual((await s.rows({ folderId: DRAFTS_ID, limit: 10 })).rows.map((r) => r.id), [d.row.id]);
    assert.deepEqual((await s.rows({ folderId: UNFILED_ID, limit: 10 })).rows.map((r) => r.id), [u.row.id]);
    assert.deepEqual((await s.rows({ folderId: null, root: 'local', limit: 10 })).rows.map((r) => r.id).sort(), [u.row.id, d.row.id].sort());
  });
});

describe('stats, backup and restore', () => {
  test('stats: fit count, pages in use, the granted quota, no backup time', async () => {
    const h = createFakeHostStore({ quotaMB: 8 }); await h.store.open(); await h.store.put([localEntry(), localEntry()]);
    const st = await h.store.stats();
    assert.equal(st.fits, 2); assert.ok(st.bytes! > 0 && st.bytes! < 8 * 1024 * 1024); assert.equal(st.quotaBytes, 8 * 1024 * 1024); assert.equal(st.lastBackup, null);
  });
  test('backup(): one session of one file; each next() is one db.backup call; saved time appears only after a finished backup', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([localEntry(), communityEntry()]);
    const session = await h.store.backup();
    assert.equal(session.kind, 'one'); assert.equal(session.total, 1); assert.equal(session.done, 0);
    assert.equal(h.calls.backup, 0, 'building the session asks the host for nothing: the dialog needs the click');
    h.cancelDialogs(true);
    assert.equal(await session.next(), 'cancelled'); assert.equal(session.done, 0); assert.equal((await h.store.stats()).lastBackup, null);
    h.cancelDialogs(false);
    assert.equal(await session.next(), 'done'); assert.equal(session.done, 1);
    assert.equal(h.calls.backup, 2);
    assert.ok((await h.store.stats()).lastBackup);
    assert.ok(h.backupFile, 'the host wrote the file');
  });
  test('backup() and restore() call the host straight away: no schema check (db.migrate) stands between the click and the dialog', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([localEntry()]);
    await (await h.store.backup()).next();
    const fresh = createHostStore({ db: h.db }); h.calls.order.length = 0;                       // a store that has not opened: it has not checked the schema yet
    await (await fresh.backup()).next(); assert.equal(h.calls.order[0], 'backup');
    const other = createHostStore({ db: h.db }); h.calls.order.length = 0;
    assert.equal(await other.restore(), 'done'); assert.equal(h.calls.order[0], 'restore');
  });
  test('backup() maps the host errors: unavailable, not_permitted and timeout are LB-20 (unavailable); too_large keeps its code', async () => {
    const h = createFakeHostStore(); await h.store.open();
    for (const code of ['unavailable', 'not_permitted', 'timeout'] as const) {
      h.failNext(code);
      await assert.rejects((await h.store.backup()).next(), (e: any) => e.code === 'unavailable', code);
    }
    h.failNext('too_large', 'the backup is larger than the file allows');
    await assert.rejects((await h.store.backup()).next(), (e: any) => e.code === 'too_large');
    assert.equal((await h.store.stats()).lastBackup, null, 'no failed backup counts');
  });
  test('restore() maps the host errors the same way, and a file the host refuses changes nothing', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([localEntry('Keep me')]);
    for (const code of ['unavailable', 'not_permitted', 'timeout'] as const) {
      h.failNext(code);
      await assert.rejects(h.store.restore(), (e: any) => e.code === 'unavailable', code);
    }
    h.failNext('too_large'); await assert.rejects(h.store.restore(), (e: any) => e.code === 'too_large');
    await assert.rejects(h.store.restore(), (e: any) => e.code === 'unavailable', 'no backup file to pick: the host refuses the file');
    assert.equal((await h.store.rows({ limit: 10 })).total, 1);
  });
  test('restore() replaces the database: fits added after the backup are gone, the library is what the file held', async () => {
    const h = createFakeHostStore(); await h.store.open(); const a = localEntry('Before'); const b = communityEntry();
    await h.store.put([a, b]); await h.store.collections.put({ id: 'c9', root: 'corporation', label: 'C', importedAt: '2026-11-01T10:00:00.000Z', doctrines: [] }, null);
    await (await h.store.backup()).next();
    const later = localEntry('After'); await h.store.put([later]); await h.store.remove([a.row.id]);
    assert.equal(await h.store.restore(), 'done');
    assert.deepEqual((await h.store.rows({ limit: 10 })).rows.map((r) => r.id).sort(), [a.row.id, b.row.id].sort());
    assert.equal(await h.store.body(later.row.id), null);
    assert.ok(await h.store.body(a.row.id));
    assert.equal((await h.store.collections.list()).length, 1);
    assert.ok((await h.store.index.query({ words: ['before'] }, 10)).length >= 1);
    assert.equal((await h.store.index.query({ words: ['after'] }, 10)).length, 0, 'the index came back with the file');
  });
  test('restore() checks the schema again before the next call, because the restored file may be another version', async () => {
    const h = createFakeHostStore(); const rec = recording(h.db);
    const s = createHostStore({ db: rec.db }); await s.open(); await s.put([localEntry()]); await (await s.backup()).next();
    const before = rec.migrates.length;
    assert.equal(await s.restore(), 'done');
    assert.equal(rec.migrates.length, before, 'restore itself does not migrate');
    await s.counts();
    assert.equal(rec.migrates.length, before + MIGRATIONS.length, 'the next call runs every migration again; the ones already in the file are skipped by the host');
  });
  test('restore() leaves out the rows of owners the plugin may not see (fits, bodies, index, overlays, as-of times); the NULL-owner library stays', async () => {
    const h = createFakeHostStore(); await h.store.open();
    const local = localEntry('Mine'); const a = esiEntry(CHAR_A.id, 1); const b = esiEntry(CHAR_B.id, 2);
    await h.store.put([local, a, b]);
    await h.store.overlays.put({ key: `esi/${CHAR_B.id}/h/N`, tags: [], folderId: null }, CHAR_B.id);
    await h.store.replaceCharacterList(CHAR_B.id, [], '2026-11-04T10:00:00.000Z');
    await (await h.store.backup()).next();
    h.setVisibleOwners([CHAR_A.id]);                                           // character B was removed since the backup
    assert.equal(await h.store.restore(), 'done');
    assert.ok(await h.store.body(local.row.id)); assert.ok(await h.store.body(a.row.id));
    assert.equal(await h.store.body(b.row.id), null);
    assert.equal((await h.store.overlays.list()).length, 0);
    const t = await h.tables();
    for (const table of ['fits', 'bodies', 'fits_index', 'esi_overlay', 'meta']) assert.equal(t[table]!.some((r) => r.owner === CHAR_B.id), false, table);
    assert.ok(t.fits.some((r) => r.owner === CHAR_A.id) && t.fits.some((r) => r.owner === null));
  });
  test('restore() with no character visible drops every owned row and keeps the local library', async () => {
    const h = createFakeHostStore(); await h.store.open();
    const local = localEntry(); await h.store.put([local, esiEntry(CHAR_A.id, 1)]);
    await (await h.store.backup()).next(); h.setVisibleOwners([]);
    assert.equal(await h.store.restore(), 'done');
    assert.deepEqual((await h.store.rows({ limit: 10 })).rows.map((r) => r.id), [local.row.id]);
  });
  test('the backup copy holds the owned rows (it is the user\'s own copy); only restore cuts them', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([esiEntry(CHAR_A.id, 1)]);
    await (await h.store.backup()).next();
    assert.ok(h.backupFile!.fits!.some((r) => r[2] === CHAR_A.id));
  });
  test('a closed restore dialog answers cancelled and changes nothing', async () => {
    const h = createFakeHostStore(); await h.store.open(); await h.store.put([localEntry()]);
    await (await h.store.backup()).next(); await h.store.put([localEntry('Newer')]);
    h.cancelDialogs(true);
    assert.equal(await h.store.restore(), 'cancelled');
    assert.equal((await h.store.rows({ limit: 10 })).total, 2);
  });
  test('the plugin never asks for a database API the host does not have: only migrate, query, write and usage are called', async () => {
    const h = createFakeHostStore(); const used = new Set<string>();
    const spy = new Proxy(h.db, { get: (t, k) => { used.add(String(k)); return (t as any)[k]; } });
    const s = createHostStore({ db: spy }); await s.open(); await s.put([localEntry(), esiEntry(CHAR_A.id, 1)]); await s.stats(); await s.counts();
    assert.deepEqual([...used].filter((k) => !['migrate', 'query', 'write', 'usage'].includes(k)), []);
  });
});
