// Engine-level tests: Q (quota), K (cursor), M (migrate), R (quarantine). They run the engine on a real file under
// the system Node; host/src/selftest-store.ts runs the same areas on the shipped runtime.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openEngine } from '../src/engine.js';
import { MiB, BASE_OWNED, BASE_STATEMENTS, makeEngine, seedBase } from './harness.js';
import type { EngineTarget, Out } from './harness.js';

const must = (o: Out, what = ''): any => { assert.ok(o.ok, `${what} ${o.ok ? '' : `${o.code}: ${o.message}`}`); return (o as { result: any }).result; };
const code = (o: Out): string => (o.ok ? 'ok' : o.code);
const w = (t: EngineTarget, sql: string, params?: unknown[]): Promise<Out> => t.call('write', { statements: [{ sql, params }] });
const q = (t: EngineTarget, sql: string, extra: object = {}): Promise<Out> => t.call('query', { sql, ...extra });
const count = async (t: EngineTarget, table: string): Promise<number> => must(await q(t, `SELECT count(*) AS n FROM ${table}`)).rows[0][0];
const withEngine = async (o: Parameters<typeof makeEngine>[0], fn: (t: EngineTarget) => Promise<void>): Promise<void> => {
  const t = makeEngine(o);
  try { await fn(t); } finally { await t.close(); }
};
const SEQ = (n: number): string => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})`;
const OWNED_BASE = BASE_OWNED;

// ---- Q: quota -------------------------------------------------------------------------------------------------------------------------
test('Q1 a full quota is too_large, nothing is left half written, and deletes and inserts work afterwards', () => withEngine({ quotaMB: 1 }, async t => {
  await seedBase(t);
  let last: Out = await w(t, 'INSERT INTO local_t (v) VALUES (zeroblob(4000))');
  let rows = 1;
  while (last.ok && rows < 1000) { last = await w(t, 'INSERT INTO local_t (v) VALUES (zeroblob(4000))'); if (last.ok) rows++; }
  assert.equal(code(last), 'too_large');
  assert.equal(await count(t, 'local_t'), rows, 'the failed insert left no row');
  must(await w(t, 'DELETE FROM local_t WHERE id <= 50'));
  must(await w(t, 'INSERT INTO local_t (v) VALUES (zeroblob(4000))'));
}));

test('Q2 usage() follows inserts, deletes and the incremental vacuum', () => withEngine({ quotaMB: 8 }, async t => {
  await seedBase(t);
  const u0 = must(await t.call('usage'));
  assert.equal(u0.quotaBytes, 8 * MiB);
  must(await w(t, `${SEQ(2000)} INSERT INTO local_t (v) SELECT zeroblob(1000) FROM n`));
  const u1 = must(await t.call('usage'));
  assert.ok(u1.bytes > u0.bytes + 1_500_000, `${u0.bytes} -> ${u1.bytes}`);
  assert.ok(u1.fileBytes >= u1.bytes - 4096 * 4);
  must(await w(t, 'DELETE FROM local_t'));
  const u2 = must(await t.call('usage'));
  assert.ok(u2.bytes < u1.bytes / 2, 'free pages are not counted');
  assert.equal(u2.quarantinedAt, null);
}));

test('Q3 a 100 000-row swap at 90 and 95 percent of the quota: ok, or too_large with nothing changed (the result is recorded)', async () => {
  for (const fill of [0.9, 0.95]) {
    await withEngine({ quotaMB: 64 }, async t => {
      await seedBase(t);
      must(await w(t, `${SEQ(100_000)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty) SELECT 1, i % 50, i, i % 1000, i FROM n`));
      const bytes = must(await t.call('usage')).bytes;
      const quotaMB = Math.floor(bytes / fill / MiB);
      await t.reopen({ quotaMB });
      const swap = await t.call('write', { statements: [{ sql: 'DELETE FROM asset WHERE owner_char_id = 1' },
        { sql: `${SEQ(100_000)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty) SELECT 1, i % 50, i, i % 1000, i FROM n` }] });
      const after = await count(t, 'asset');
      if (swap.ok) assert.equal(after, 100_000); else { assert.equal(code(swap), 'too_large'); assert.equal(after, 100_000, 'unchanged'); }
      console.log(`Q3 fill ${fill} quota ${quotaMB} MB: swap ${code(swap)}`);
    });
  }
});

test('Q4 a lowered quota: reads and deletes work, growing writes fail, bytes exceeds quotaBytes', () => withEngine({ quotaMB: 8 }, async t => {
  await seedBase(t);
  must(await w(t, `${SEQ(3000)} INSERT INTO local_t (v) SELECT zeroblob(1500) FROM n`));
  await t.reopen({ quotaMB: 1 });
  assert.equal(await count(t, 'local_t'), 3000);
  assert.equal(code(await w(t, 'INSERT INTO local_t (v) VALUES (zeroblob(4000))')), 'too_large');
  const u = must(await t.call('usage'));
  assert.ok(u.bytes > u.quotaBytes);
  must(await w(t, 'DELETE FROM local_t WHERE id > 1000'));
}));

test('Q5 no pragma form changes max_page_count (the quota still holds after every G6 form)', () => withEngine({ quotaMB: 1 }, async t => {
  await seedBase(t);
  for (const s of ['PRAGMA max_page_count = 100000', 'pragma MAIN.max_page_count=100000', 'select * from pragma_max_page_count(100000)']) {
    assert.equal(code(await w(t, s)), 'bad_params');
    assert.equal(code(await q(t, s)), 'bad_params');
  }
  let n = 0;
  while ((await w(t, 'INSERT INTO local_t (v) VALUES (zeroblob(4000))')).ok && n < 1000) n++;
  assert.ok(n < 300, `the 1 MiB quota stopped the fill at ${n} rows`);
}));

test('Q6 the WAL after a quota-sized write is at most 4 MiB', () => withEngine({ quotaMB: 8 }, async t => {
  await seedBase(t);
  must(await w(t, `${SEQ(1800)} INSERT INTO local_t (v) SELECT zeroblob(4000) FROM n`));
  const wal = path.join(t.dir!, 'main.sqlite-wal');
  const size = fs.existsSync(wal) ? fs.statSync(wal).size : 0;
  console.log(`Q6 wal after write: ${size} bytes`);
  assert.ok(size <= 4 * MiB, `${size}`);
}));

test('Q8 fileBytes counts the kept damaged copy (RB22)', () => withEngine({}, async t => {
  await seedBase(t);
  const before = must(await t.call('usage')).fileBytes;
  await t.reopen();
  fs.writeFileSync(path.join(t.dir!, 'main.sqlite.corrupt-1'), Buffer.alloc(300_000, 7));
  const after = must(await t.call('usage')).fileBytes;
  assert.ok(after >= before + 300_000, `${before} -> ${after}`);
}));

// Compaction after a large delete. A delete leaves free pages in the file; `bytes` never counted them, but the
// file and its WAL kept the peak size until the store closed. After a delete that frees at least 256 pages and a tenth of the file, the engine
// runs a bounded `PRAGMA incremental_vacuum` and truncates the WAL, so `fileBytes` follows `bytes` again.
const fillAssets = (t: EngineTarget, n: number, from = 1): Promise<Out> =>
  w(t, `${SEQ(n)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty, note) SELECT i % 3, i % 17, i + ${from - 1}, (i * 7) % 1000, i, zeroblob(80) FROM n`);
const assetDigest = async (t: EngineTarget): Promise<string> => {
  const r = must(await q(t, 'SELECT owner_char_id, holder_id, item_id, type_id, qty, length(note) FROM asset ORDER BY owner_char_id, holder_id, item_id', { limit: 100_000 }));
  assert.equal(r.more, false);
  return `${r.rows.length}:${createHash('sha256').update(JSON.stringify(r.rows)).digest('hex')}`;
};
/** page_count, freelist_count and quick_check of the file as another connection sees it (the WAL included). */
const pages = (file: string): { pageCount: number; freelist: number; check: string } => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const one = (sql: string): unknown => Object.values(db.prepare(sql).get() as Record<string, unknown>)[0];
    return { pageCount: Number(one('PRAGMA page_count')), freelist: Number(one('PRAGMA freelist_count')), check: String(one('PRAGMA quick_check(1)')) };
  } finally { db.close(); }
};

test('Q9 a large delete compacts the file: fileBytes falls with bytes, the kept rows are unchanged, usage never goes negative', () => withEngine({ quotaMB: 16 }, async t => {
  await seedBase(t);
  must(await fillAssets(t, 40_000));   // about 1200 pages: the delete frees more than one compaction step (1024 pages)
  must(await w(t, 'INSERT INTO local_t (v) VALUES (?)', ['kept']));
  const peak = must(await t.call('usage'));
  must(await w(t, 'DELETE FROM asset WHERE item_id > 2000'));   // keeps the first 2000 rows, spread over the 51 owner and holder groups
  const kept = await assetDigest(t);
  const after = must(await t.call('usage'));
  const disk = pages(t.file);
  console.log(`Q9 peak bytes=${peak.bytes} fileBytes=${peak.fileBytes}; after bytes=${after.bytes} fileBytes=${after.fileBytes} pages=${disk.pageCount} free=${disk.freelist}`);
  assert.ok(after.bytes >= 0 && after.bytes < peak.bytes / 2, `bytes ${peak.bytes} -> ${after.bytes}`);
  assert.ok(after.fileBytes < peak.fileBytes / 2, `the file shrinks after a large delete: fileBytes ${peak.fileBytes} -> ${after.fileBytes}`);
  assert.ok(after.fileBytes - after.bytes <= 16 * 4096, `bytes is the live size of the compacted file: bytes ${after.bytes}, fileBytes ${after.fileBytes}`);
  assert.equal(disk.check, 'ok');
  assert.ok(disk.freelist * 10 < disk.pageCount, `free pages left: ${disk.freelist} of ${disk.pageCount}`);
  assert.equal(kept.split(':')[0], '2000');
  assert.equal(must(await q(t, 'SELECT v FROM local_t')).rows[0][0], 'kept');
  await t.reopen();
  assert.equal(await assetDigest(t), kept, 'the kept rows survive the compaction and a restart');
  must(await w(t, 'DELETE FROM asset'));
  const empty = must(await t.call('usage'));
  assert.ok(empty.bytes > 0 && empty.bytes <= after.bytes && empty.fileBytes >= empty.bytes, JSON.stringify(empty));
  must(await fillAssets(t, 1000));
  assert.equal((await assetDigest(t)).split(':')[0], '1000', 'the compacted file takes new rows');
}));

test('Q10 a delete below the threshold does not compact: the free pages stay in the file for the next insert', () => withEngine({ quotaMB: 32 }, async t => {
  await seedBase(t);
  const below = async (what: string, sql: string, gone: number): Promise<void> => {
    const before = pages(t.file), u0 = must(await t.call('usage'));
    must(await w(t, sql));
    const after = pages(t.file), u = must(await t.call('usage'));
    console.log(`Q10 ${what}: pages ${before.pageCount} -> ${after.pageCount}, free ${before.freelist} -> ${after.freelist}`);
    assert.ok(after.freelist >= before.freelist + gone, `${what}: the delete freed at least ${gone} pages (else the test proves nothing)`);
    assert.equal(after.pageCount, before.pageCount, `${what}: no compaction below the threshold`);
    assert.ok(u.bytes >= 0 && u.bytes < u0.bytes, `${what}: ${u0.bytes} -> ${u.bytes}`);
  };
  must(await fillAssets(t, 20_000));
  // 15 % of the file but under 256 pages (1 MiB): the absolute floor holds
  await below('under 256 pages', 'DELETE FROM asset WHERE item_id <= 3000', 60);
  must(await fillAssets(t, 100_000, 20_001));
  // over 256 pages but under a tenth of the file: the share holds
  await below('under a tenth', 'DELETE FROM asset WHERE item_id BETWEEN 20001 AND 32000', 256);
  assert.equal(must(await q(t, 'SELECT count(*) FROM asset')).rows[0][0], 17_000 + 88_000);
}));

test('Q11 the owner delete of a large owner compacts too; the other owners keep their rows', () => withEngine({ quotaMB: 16 }, async t => {
  await seedBase(t);
  must(await w(t, `${SEQ(20_000)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty, note) SELECT CASE WHEN i <= 1000 THEN 7 ELSE 9 END, 1, i, 1, i, zeroblob(80) FROM n`));
  const peak = must(await t.call('usage'));
  const eng = t.engine();
  eng.ownerDelete([9]);
  const after = must(await t.call('usage'));
  console.log(`Q11 owner delete fileBytes ${peak.fileBytes} -> ${after.fileBytes}, bytes ${peak.bytes} -> ${after.bytes}`);
  assert.ok(after.fileBytes < peak.fileBytes / 2, `${peak.fileBytes} -> ${after.fileBytes}`);
  assert.equal(must(await q(t, 'SELECT count(*), sum(qty) FROM asset WHERE owner_char_id = 7')).rows[0].join(','), `1000,${(1000 * 1001) / 2}`);
  assert.equal(pages(t.file).check, 'ok');
  // a migrate that drops a large local table, and the reset (wipeAll), compact the same way
  must(await w(t, `${SEQ(20_000)} INSERT INTO local_t (v) SELECT printf('%0100d', i) FROM n`));
  const filled = must(await t.call('usage'));
  must(await t.call('migrate', { version: 2, statements: [{ sql: 'DROP TABLE local_t' }], owned: OWNED_BASE }));
  const dropped = must(await t.call('usage'));
  assert.ok(dropped.fileBytes < filled.fileBytes / 2, `migrate DROP: ${filled.fileBytes} -> ${dropped.fileBytes}`);
  must(await w(t, `${SEQ(20_000)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty, note) SELECT 7, 2, i, 1, i, zeroblob(80) FROM n`));
  const refilled = must(await t.call('usage'));
  eng.wipeAll();
  const wiped = must(await t.call('usage'));
  assert.ok(wiped.fileBytes < refilled.fileBytes / 2 && wiped.bytes >= 0, `wipeAll: ${refilled.fileBytes} -> ${wiped.fileBytes}`);
  assert.equal(pages(t.file).check, 'ok');
}));

/** An engine on its own file with a chosen clock and a spy on every statement the writer runs. */
const spyEngine = (dir: string, o: { now?: () => number } = {}): { eng: ReturnType<typeof openEngine>; sql: string[] } => {
  const sql: string[] = [];
  class Spy extends DatabaseSync { override exec(s: string): void { sql.push(s); super.exec(s); } }
  const eng = openEngine({ DatabaseSync: Spy as unknown as typeof DatabaseSync, file: path.join(dir, 'main.sqlite'), pluginId: 'dev.evecyno.test', quotaPages: 64 * 256, firstInSession: true, ...o });
  return { eng, sql };
};
const fillDelete = async (eng: ReturnType<typeof openEngine>): Promise<void> => {
  await eng.migrate({ version: 1, statements: BASE_STATEMENTS, owned: BASE_OWNED });
  await eng.write({ statements: [{ sql: `${SEQ(80_000)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty, note) SELECT i % 3, i % 17, i, (i * 7) % 1000, i, zeroblob(80) FROM n` }] });
};

test('Q12 the compaction budget runs on the injected clock: a slow clock stops after one step, the commit succeeds, the next commit finishes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-'));
  let tick = 0, step = 0;
  const { eng } = spyEngine(dir, { now: () => (tick += step) });
  try {
    await fillDelete(eng);
    step = 60;   // every clock read advances 60 ms, more than the 50 ms budget
    const del = await eng.write({ statements: [{ sql: 'DELETE FROM asset WHERE item_id > 2000' }] });
    assert.ok(del, 'the commit succeeded');
    const one = pages(path.join(dir, 'main.sqlite'));
    assert.ok(one.freelist > 0, `one step ran, the rest is left: free ${one.freelist}`);
    assert.ok(one.freelist >= 256, `exactly one step of 1024 pages ran: free ${one.freelist}`);
    step = 0;
    await eng.write({ statements: [{ sql: 'INSERT INTO local_t (v) VALUES (1)' }] });
    assert.equal(pages(path.join(dir, 'main.sqlite')).freelist, 0, 'the next commit finished the job');
  } finally { eng.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Q13 a file whose auto_vacuum is not INCREMENTAL is never compacted: no vacuum step, the free pages stay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-'));
  const file = path.join(dir, 'main.sqlite');
  try {
    const first = spyEngine(dir);
    await fillDelete(first.eng);
    first.eng.close();
    const raw = new DatabaseSync(file);   // an older file: back to auto_vacuum NONE
    raw.exec('PRAGMA auto_vacuum = NONE; VACUUM');
    raw.close();
    const { eng, sql } = spyEngine(dir);
    try {
      await eng.write({ statements: [{ sql: 'DELETE FROM asset WHERE item_id > 2000' }] });
      assert.deepEqual(sql.filter(s => /incremental_vacuum/i.test(s)), [], 'no vacuum step');
      assert.ok(pages(file).freelist >= 256, 'the free pages stay in the file');
      assert.equal(pages(file).check, 'ok');
    } finally { eng.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- K: keyset cursor -----------------------------------------------------------------------------------------------------------------
const seedAssets = async (t: EngineTarget, n: number): Promise<void> => {
  must(await w(t, `${SEQ(n)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty) SELECT i % 3, i % 17, i, 1, 1 FROM n`));
};
const KEY = ['owner_char_id', 'holder_id', 'item_id'];
const ASSET_SQL = 'SELECT owner_char_id, holder_id, item_id, qty FROM asset';

test('K1 keyset paging over 100 000 asset rows: each row once, in key order, pages at most 1 MiB, the last page ends the walk', () => withEngine({ quotaMB: 64 }, async t => {
  await seedBase(t);
  await seedAssets(t, 100_000);
  let cursor: string | null = null, seen = 0, pages = 0, prev: number[] | null = null;
  for (;;) {
    const r = must(await q(t, ASSET_SQL, { keyset: KEY, ...(cursor ? { cursor } : {}) }));
    assert.ok(JSON.stringify(r.rows).length <= 1.3 * MiB, 'a page is about 1 MiB at most');
    for (const row of r.rows as number[][]) {
      const k = [row[0]!, row[1]!, row[2]!];
      if (prev) assert.ok(k[0]! > prev[0]! || (k[0] === prev[0] && (k[1]! > prev[1]! || (k[1] === prev[1] && k[2]! > prev[2]!))), 'ascending, no repeat');
      prev = k; seen++;
    }
    pages++;
    if (!r.more) { assert.equal(r.cursor, null); break; }
    assert.ok(typeof r.cursor === 'string'); cursor = r.cursor;
  }
  assert.equal(seen, 100_000);
  assert.ok(pages >= 2);
  // the plugin cannot EXPLAIN: read the plan on a connection of the test's own
  let plan = '';
  await raw(t, db => { plan = JSON.stringify(db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM asset WHERE (owner_char_id, holder_id, item_id) > (1, 2, 3) ORDER BY owner_char_id, holder_id, item_id LIMIT 10`).all()); });
  assert.ok(plan.includes('SEARCH'), 'the wrapper must keep an index search');
}));

test('K2 keyset with ?NNN, named and anonymous params', () => withEngine({ quotaMB: 8 }, async t => {
  await seedBase(t);
  await seedAssets(t, 500);
  for (const [sql, params] of [[`${ASSET_SQL} WHERE qty >= ?1`, [1]], [`${ASSET_SQL} WHERE qty >= :min`, { min: 1 }], [`${ASSET_SQL} WHERE qty >= ?`, [1]]] as [string, unknown][]) {
    let cursor: string | null = null, seen = 0;
    do {
      const r = must(await q(t, sql, { params, keyset: KEY, limit: 100, ...(cursor ? { cursor } : {}) }));
      seen += r.rows.length; cursor = r.cursor;
    } while (cursor);
    assert.equal(seen, 500, sql);
  }
}));

test('K3 keyset refusals are bad_params; a trailing ; works (RB18, RB21)', () => withEngine({ quotaMB: 8 }, async t => {
  await seedBase(t);
  await seedAssets(t, 50);
  const first = must(await q(t, ASSET_SQL, { keyset: KEY, limit: 10 }));
  const cur: string = first.cursor;
  assert.ok(cur);
  const bad: [string, object][] = [
    ['unknown keyset name', { keyset: ['nope'] }], ['a cursor from another query', { cursor: cur, sql: 'SELECT item_id FROM asset', keyset: ['item_id'] }],
    ['a tampered cursor', { cursor: cur.slice(0, -3) + 'AAA' }], ['a cursor over 4096 characters', { cursor: 'A'.repeat(4097) }],
    ['a cursor without keyset', { cursor: cur, keyset: undefined }], ['five keyset names', { keyset: ['owner_char_id', 'holder_id', 'item_id', 'qty', 'qty'] }],
  ];
  for (const [what, o] of bad) assert.equal(code(await q(t, ASSET_SQL, { keyset: KEY, limit: 10, ...o })), 'bad_params', what);
  assert.equal(code(await q(t, `${ASSET_SQL} -- trailing`, { keyset: KEY })), 'bad_params', 'trailing comment');
  assert.equal(code(await q(t, `${ASSET_SQL} /* open`, { keyset: KEY })), 'bad_params', 'trailing unterminated comment');
  must(await q(t, `${ASSET_SQL};  `, { keyset: KEY }), 'trailing ;');
  // NULL key and non-finite key
  must(await t.call('migrate', { version: 2, statements: ['CREATE TABLE k (a REAL, b INTEGER)', `INSERT INTO k VALUES (NULL, 1), (1e999, 2), (3.5, 3)`], owned: OWNED_BASE }));
  assert.equal(code(await q(t, 'SELECT a, b FROM k', { keyset: ['a'] })), 'bad_params', 'NULL key on the first page');
  assert.equal(code(await q(t, 'SELECT a, b FROM k WHERE a IS NOT NULL', { keyset: ['a'], limit: 1 })), 'bad_params', 'a non-finite key is refused on any page');
}));

test('K4 no keyset and a big result: more is true and the cursor is null', () => withEngine({ quotaMB: 16 }, async t => {
  await seedBase(t);
  must(await w(t, `${SEQ(5000)} INSERT INTO local_t (v) SELECT zeroblob(500) FROM n`));
  const r = must(await q(t, 'SELECT id, v FROM local_t', { limit: 100_000 }));
  assert.equal(r.more, true); assert.equal(r.cursor, null);
  assert.ok(r.rows.length > 100 && r.rows.length < 5000);
}));

test('K5 one row over 1 MiB is too_large', () => withEngine({ quotaMB: 8 }, async t => {
  await seedBase(t);
  // a stored row is at most 1 MiB (limits.length), so the result row is built over that: the same 500 000-character column twice plus a blob
  must(await w(t, `INSERT INTO fit (id, owner, name, data) VALUES (1, NULL, hex(zeroblob(250000)), zeroblob(500000))`));
  assert.equal(code(await q(t, 'SELECT id, name, data, name AS again FROM fit')), 'too_large');
}));

test('K9 lastInsertRowid past 2^53 is null; a safe rowid is a number (RB26)', () => withEngine({}, async t => {
  await seedBase(t);
  assert.equal(must(await w(t, `INSERT INTO local_t (id, v) VALUES (4611686018427387904, 'x')`)).lastInsertRowid, null);
  assert.equal(must(await w(t, `INSERT INTO local_t (id, v) VALUES (7, 'x')`)).lastInsertRowid, 7);
}));

test('K9b lastInsertRowid is null when the insert inserted nothing, not the rowid of an earlier insert (Fable review PK-I2)', () => withEngine({}, async t => {
  await seedBase(t);
  must(await w(t, `INSERT INTO local_t (id, v) VALUES (7, 'x')`));
  const ignored = must(await w(t, `INSERT OR IGNORE INTO local_t (id, v) VALUES (7, 'y')`));
  assert.deepEqual(ignored.changes, [0]);
  assert.equal(ignored.lastInsertRowid, null);
  const other = must(await t.call('write', { statements: [{ sql: `INSERT INTO fit (id, owner, name, data) VALUES (9, NULL, 'a', x'00')` }, { sql: `INSERT OR IGNORE INTO local_t (id, v) VALUES (7, 'z')` }] }));
  assert.deepEqual(other.changes, [1, 0]);
  assert.equal(other.lastInsertRowid, null, 'not the rowid of the insert into the other table');
  const ret = must(await w(t, `INSERT OR IGNORE INTO local_t (id, v) VALUES (7, 'q') RETURNING id`));
  assert.deepEqual(ret.changes, [0]);
  assert.equal(ret.lastInsertRowid, null, 'the RETURNING branch too');
}));

test('K9c lastInsertRowid is null after an upsert, whether it updated or inserted (Fable review PK-I2, round 3)', () => withEngine({}, async t => {
  await seedBase(t);
  must(await w(t, `INSERT INTO local_t (id, v) VALUES (7, 'x')`));
  const other = must(await t.call('write', { statements: [{ sql: `INSERT INTO fit (id, owner, name, data) VALUES (9, NULL, 'a', x'00')` }, { sql: `INSERT INTO local_t (id, v) VALUES (7, 'z') ON CONFLICT(id) DO UPDATE SET v = excluded.v` }] }));
  assert.deepEqual(other.changes, [1, 1]);
  assert.equal(other.lastInsertRowid, null, 'not the rowid 9 of the insert into the other table');
  const ret = must(await t.call('write', { statements: [{ sql: `INSERT INTO fit (id, owner, name, data) VALUES (10, NULL, 'b', x'00')` }, { sql: `INSERT INTO local_t (id, v) VALUES (7, 'q') ON CONFLICT(id) DO UPDATE SET v = excluded.v RETURNING id` }] }));
  assert.deepEqual(ret.changes, [1, 1]);
  assert.equal(ret.lastInsertRowid, null, 'the RETURNING branch too');
  const fresh = must(await w(t, `INSERT INTO local_t (id, v) VALUES (8, 'n') ON CONFLICT(id) DO UPDATE SET v = excluded.v`));
  assert.equal(fresh.lastInsertRowid, null, 'the insert branch of an upsert reports null too');
  const freshRet = must(await w(t, `INSERT INTO local_t (id, v) VALUES (11, 'n') ON CONFLICT(id) DO UPDATE SET v = excluded.v RETURNING id`));
  assert.equal(freshRet.lastInsertRowid, null);
  }));

test('K9d REPLACE into a parent with an ON DELETE SET NULL child still reports its rowid; a self-referencing table too; an upsert after an insert into another table reports null (PK-I2 round 3)', () => withEngine({}, async t => {
  await seedBase(t);
  must(await t.call('migrate', { version: 2, owned: BASE_OWNED, statements: [
    'CREATE TABLE par (id INTEGER PRIMARY KEY, v TEXT)',
    'CREATE TABLE kid (id INTEGER PRIMARY KEY, p INTEGER REFERENCES par(id) ON DELETE SET NULL)',
    'CREATE TABLE tree (id INTEGER PRIMARY KEY, up INTEGER REFERENCES tree(id) ON DELETE SET NULL, v TEXT)',
    'CREATE TABLE a2 (id INTEGER PRIMARY KEY, v TEXT)',
    'CREATE TABLE b2 (id INTEGER PRIMARY KEY, v TEXT)',
  ] }));
  must(await w(t, `INSERT INTO par (id, v) VALUES (5, 'y')`));
  must(await w(t, `INSERT INTO kid (id, p) VALUES (1, 5)`));
  for (let i = 0; i < 2; i++) assert.equal(must(await w(t, `REPLACE INTO par (id, v) VALUES (5, 'x')`)).lastInsertRowid, 5, `REPLACE ${i}`);
  for (let i = 0; i < 2; i++) assert.equal(must(await w(t, `INSERT OR REPLACE INTO tree (id, up, v) VALUES (6, NULL, 'x')`)).lastInsertRowid, 6, `tree ${i}`);
  const r = must(await t.call('write', { statements: [{ sql: `INSERT INTO a2 (id, v) VALUES (1, 'a')` }, { sql: `INSERT INTO b2 (id, v) VALUES (1, 'b') ON CONFLICT(id) DO UPDATE SET v = excluded.v` }] }));
  assert.equal(r.lastInsertRowid, null, 'an upsert reports null even when it inserted');
  const ret = must(await w(t, `INSERT INTO b2 (id, v) VALUES (2, 'b') ON CONFLICT(id) DO UPDATE SET v = excluded.v RETURNING rowid`));
  assert.equal(ret.lastInsertRowid, null);
  assert.deepEqual(must(await q(t, `SELECT rowid FROM b2 WHERE id = 2`)).rows, [[2]]);
}));

test('K9e ON CONFLICT DO UPDATE only inside a string literal or a comment is not an upsert (plain insert rule)', () => withEngine({}, async t => {
  await seedBase(t);
  // par has a child FK with ON DELETE SET NULL, so the authorizer sees an UPDATE during REPLACE: only the lexer keeps the upsert flag false
  must(await t.call('migrate', { version: 2, owned: BASE_OWNED, statements: [
    'CREATE TABLE par (id INTEGER PRIMARY KEY, v TEXT)',
    'CREATE TABLE kid (id INTEGER PRIMARY KEY, p INTEGER REFERENCES par(id) ON DELETE SET NULL)',
  ] }));
  must(await w(t, `INSERT INTO par (id, v) VALUES (5, 'y')`));
  must(await w(t, `INSERT INTO kid (id, p) VALUES (1, 5)`));
  const cases = [
    `REPLACE INTO par (id, v) VALUES (5, 'ON CONFLICT(id) DO UPDATE SET v = 1')`,
    `REPLACE INTO par (id, v) VALUES (5, 'q') /* ON CONFLICT(id) DO UPDATE SET v = 1 */`,
    `REPLACE INTO par (id, v) VALUES (5, 'q') -- ON CONFLICT(id) DO UPDATE SET v = 1`,
  ];
  for (const sql of cases) for (let i = 0; i < 2; i++) assert.equal(must(await w(t, sql)).lastInsertRowid, 5, `${sql} run ${i}`);
}));

// ---- M: migrate -----------------------------------------------------------------------------------------------------------------------
test('M1 a failing statement rolls the whole migration back, the version included', () => withEngine({}, async t => {
  await seedBase(t);
  const r = await t.call('migrate', { version: 2, statements: ['CREATE TABLE gone (a INTEGER)', 'THIS IS NOT SQL'], owned: OWNED_BASE });
  assert.equal(code(r), 'bad_params');
  assert.match((r as { message: string }).message, /statement 1/);
  assert.equal(code(await q(t, 'SELECT * FROM gone')), 'bad_params', 'the table is gone');
  assert.deepEqual(must(await t.call('migrate', { version: 2, statements: ['CREATE TABLE here (a INTEGER)'], owned: OWNED_BASE })), { ran: true, from: 1, to: 2 });
}));

test('M1b a migration that fails at COMMIT (quota) leaves the authorizer state equal to the file (RB23)', () => withEngine({ quotaMB: 1 }, async t => {
  await seedBase(t);
  const big = await t.call('migrate', { version: 2, statements: ['CREATE TABLE big (a BLOB)', `${SEQ(400)} INSERT INTO big SELECT zeroblob(4000) FROM n`], owned: OWNED_BASE });
  assert.equal(code(big), 'too_large');
  assert.equal(code(await q(t, 'SELECT * FROM big')), 'bad_params');
  // the owned set is the stored one: updating the owner column of fit is still refused, and a later migrate can own a new table
  assert.equal(code(await w(t, 'UPDATE fit SET owner = 1')), 'bad_params');
  must(await t.call('migrate', { version: 2, statements: ['CREATE TABLE ok2 (id INTEGER PRIMARY KEY)'], owned: OWNED_BASE }));
}));

test('M3 owned-table rules', () => withEngine({}, async t => {
  await seedBase(t);
  let v = 1;
  const mig = (statements: string[], owned: { table: string; column: string }[]) => t.call('migrate', { version: ++v, statements, owned });
  const cases: [string, string[], { table: string; column: string }[], string][] = [
    ['missing table', [], [...OWNED_BASE, { table: 'nope', column: 'x' }], 'bad_params'],
    ['missing column', [], [...OWNED_BASE, { table: 'local_t', column: 'nope' }], 'bad_params'],
    ['a non-STRICT table', ['CREATE TABLE ns (id INTEGER PRIMARY KEY, o INTEGER)', 'CREATE INDEX ns_o ON ns(o)'], [...OWNED_BASE, { table: 'ns', column: 'o' }], 'bad_params'],
    ['a non-integer owner column', ['CREATE TABLE ti (id INTEGER PRIMARY KEY, o TEXT) STRICT', 'CREATE INDEX ti_o ON ti(o)'], [...OWNED_BASE, { table: 'ti', column: 'o' }], 'bad_params'],
    ['an owner column that leads no index', ['CREATE TABLE ni (id INTEGER PRIMARY KEY, o INTEGER) STRICT'], [...OWNED_BASE, { table: 'ni', column: 'o' }], 'bad_params'],
    ['a generated owner (virtual)', ['CREATE TABLE gv (id INTEGER PRIMARY KEY, s INTEGER, o INTEGER GENERATED ALWAYS AS (s) VIRTUAL) STRICT', 'CREATE INDEX gv_o ON gv(o)'], [...OWNED_BASE, { table: 'gv', column: 'o' }], 'bad_params'],
    ['a generated owner (stored)', ['CREATE TABLE gs (id INTEGER PRIMARY KEY, s INTEGER, o INTEGER GENERATED ALWAYS AS (s) STORED) STRICT', 'CREATE INDEX gs_o ON gs(o)'], [...OWNED_BASE, { table: 'gs', column: 'o' }], 'bad_params'],
    ['a partial index only', ['CREATE TABLE pi (id INTEGER PRIMARY KEY, o INTEGER) STRICT', 'CREATE INDEX pi_o ON pi(o) WHERE o > 0'], [...OWNED_BASE, { table: 'pi', column: 'o' }], 'bad_params'],
    ['an expression index only', ['CREATE TABLE ei (id INTEGER PRIMARY KEY, o INTEGER) STRICT', 'CREATE INDEX ei_o ON ei(o + 0)'], [...OWNED_BASE, { table: 'ei', column: 'o' }], 'bad_params'],
    ['a renamed owned table', ['ALTER TABLE fit RENAME TO fit2'], OWNED_BASE, 'bad_params'],
    ['an owned table left out of the list', [], [OWNED_BASE[0]!], 'bad_params'],
    ['rename plus add of the owner column (moved)', ['ALTER TABLE fit RENAME COLUMN owner TO was_owner', 'ALTER TABLE fit ADD COLUMN owner INTEGER'], OWNED_BASE, 'bad_params'],
    ['a column dropped left of the owner column (moved)', ['ALTER TABLE fit DROP COLUMN id'], OWNED_BASE, 'bad_params'],
  ];
  for (const [what, st, owned, want] of cases) assert.equal(code(await mig(st, owned)), want, what);
  // allowed: an owned table dropped, a new valid owned table, an owned FTS5 table
  must(await mig(['CREATE TABLE ok_own (id INTEGER PRIMARY KEY, o INTEGER) STRICT', 'CREATE INDEX ok_own_o ON ok_own(o)'], [...OWNED_BASE, { table: 'ok_own', column: 'o' }]), 'a valid owned table');
  must(await mig(['DROP TABLE ok_own'], OWNED_BASE), 'a dropped owned table');
  must(await mig(['CREATE VIRTUAL TABLE fts_own USING fts5(o UNINDEXED, body)'], [...OWNED_BASE, { table: 'fts_own', column: 'o' }]), 'an owned FTS5 table');
  must(await w(t, `INSERT INTO fts_own (o, body) VALUES (7, 'x')`));
  // REPLACE with a NULL owner in a nullable column is allowed
  must(await w(t, `REPLACE INTO fit (id, owner, name) VALUES (1, NULL, 'local')`));
}));

test('M3b the rebuild pattern works (create, copy, drop, rename) and FTS5 owned tables get secure-delete', () => withEngine({}, async t => {
  await seedBase(t);
  must(await t.call('migrate', { version: 2, owned: OWNED_BASE, statements: ['CREATE TABLE fit_new (owner INTEGER, id INTEGER PRIMARY KEY, name TEXT, data BLOB) STRICT', 'INSERT INTO fit_new SELECT owner, id, name, data FROM fit',
    'DROP TABLE fit', 'ALTER TABLE fit_new RENAME TO fit', 'CREATE INDEX fit_owner ON fit(owner)'] }));
}));

test('M4 version <= user_version is a no-op; a higher version may skip ahead', () => withEngine({}, async t => {
  await seedBase(t);
  assert.deepEqual(must(await t.call('migrate', { version: 1, statements: ['CREATE TABLE never (a)'], owned: OWNED_BASE })), { ran: false, from: 1, to: 1 });
  assert.equal(code(await q(t, 'SELECT * FROM never')), 'bad_params');
  assert.deepEqual(must(await t.call('migrate', { version: 5, statements: [], owned: OWNED_BASE })), { ran: true, from: 1, to: 5 });
}));

test('M5 statement count and size caps are bad_params', () => withEngine({}, async t => {
  await seedBase(t);
  assert.equal(code(await t.call('migrate', { version: 2, statements: Array.from({ length: 1001 }, () => 'SELECT 1'), owned: OWNED_BASE })), 'bad_params');
  assert.equal(code(await t.call('write', { statements: Array.from({ length: 10_001 }, () => ({ sql: 'SELECT 1' })) })), 'bad_params');
  assert.equal(code(await t.call('write', { statements: [] })), 'bad_params');
  assert.equal(code(await t.call('migrate', { version: 0, statements: [], owned: [] })), 'bad_params');
  assert.equal(code(await t.call('migrate', { version: 2, statements: [], owned: Array.from({ length: 65 }, (_, i) => ({ table: `t${i}`, column: 'o' })) })), 'bad_params');
  assert.equal(code(await t.call('write', { statements: [{ sql: 'SELECT ?', params: [true] }] })), 'bad_params', 'booleans');
  assert.equal(code(await t.call('write', { statements: [{ sql: 'SELECT ?', params: [Number.NaN] }] })), 'bad_params', 'NaN');
  assert.equal(code(await t.call('write', { statements: [{ sql: 'SELECT ?', params: [2 ** 53] }] })), 'bad_params', 'outside the safe integer range');
  assert.equal(code(await t.call('write', { statements: [{ sql: 'SELECT :evecyno_k0', params: { evecyno_k0: 1 } }] })), 'bad_params', 'evecyno_ params are reserved');
  for (const name of ['__proto__', ':constructor', '@prototype', '$__proto__']) {
    const params = JSON.parse(`{${JSON.stringify(name)}: 1}`) as Record<string, number>;
    assert.ok(Object.prototype.hasOwnProperty.call(params, name), 'the key is an own property');
    assert.equal(code(await t.call('write', { statements: [{ sql: 'SELECT 1', params }] })), 'bad_params', `${name} is reserved`);
  }
  assert.equal(code(await t.call('write', { statements: [{ sql: 'SELECT :n AS n', params: { ':n': 7 } }] })), 'ok', 'a normal named param binds');
  assert.equal(code(await t.call('write', { statements: [{ sql: 'SELECT 1', extra: 1 }] })), 'bad_params', 'unknown fields');
}));

// ---- R: quarantine ---------------------------------------------------------------------------------------------------------------------
const corruptFiles = (t: EngineTarget): string[] => fs.readdirSync(t.dir!).filter(f => f.startsWith('main.sqlite.corrupt-'));
const scribbleHeader = (t: EngineTarget): void => { const fd = fs.openSync(t.file, 'r+'); fs.writeSync(fd, Buffer.alloc(100, 0x41), 0, 100, 0); fs.closeSync(fd); };

test('R1 an overwritten header: file renamed, fresh file, quarantinedAt set, user_version 0', () => withEngine({}, async t => {
  await seedBase(t);
  await t.reopen({ firstInSession: false });
  scribbleHeader(t);
  await t.reopen({ firstInSession: true });
  assert.equal(corruptFiles(t).length, 1);
  const u = must(await t.call('usage'));
  assert.ok(typeof u.quarantinedAt === 'number');
  assert.deepEqual(must(await t.call('migrate', { version: 1, statements: BASE_STATEMENTS, owned: OWNED_BASE })), { ran: true, from: 0, to: 1 });
}));

test('R2 a corrupted index page hit by a query: quick_check fails, the file is set aside, the call is unavailable', () => withEngine({}, async t => {
  await seedBase(t);
  must(await w(t, `${SEQ(5000)} INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty) SELECT 1, 1, i, 1, 1 FROM n`));
  await t.reopen();
  const buf = fs.readFileSync(t.file);
  for (let p = 2; p * 4096 < buf.length; p++) if (p % 2 === 0) buf.fill(0xff, p * 4096, p * 4096 + 64);
  fs.writeFileSync(t.file, buf);
  const r = await q(t, 'SELECT count(*) FROM asset');
  assert.equal(code(r), 'unavailable');
  assert.equal(corruptFiles(t).length, 1);
}));

test('R4 only the newest kept copy stays', () => withEngine({}, async t => {
  for (let i = 0; i < 2; i++) {
    await seedBase(t).catch(() => undefined);
    await t.reopen({ firstInSession: false });
    scribbleHeader(t);
    await t.reopen({ firstInSession: true });
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal(corruptFiles(t).length, 1);
}));

test('R5 a file with a trigger written by another tool is refused at open and set aside', () => withEngine({}, async t => {
  await seedBase(t);
  await t.reopen({ firstInSession: false });
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(t.file);
  raw.exec('CREATE TRIGGER sneaky AFTER INSERT ON local_t BEGIN SELECT 1; END');
  raw.close();
  await t.reopen({ firstInSession: true });
  assert.equal(corruptFiles(t).length, 1);
}));

test('R7 host_schema: a newer file is unavailable and untouched; other host columns are internal and untouched', () => withEngine({}, async t => {
  await seedBase(t);
  await t.reopen({ firstInSession: false });
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(t.file);
  raw.exec(`UPDATE evecyno_meta SET value = '999' WHERE key = 'host_schema'`);
  raw.close();
  const r = await t.call('usage');
  assert.equal(code(r), 'unavailable');
  assert.equal(corruptFiles(t).length, 0, 'a host-table problem never quarantines');
}));

test('R8 a second confirmed damage in one session closes the store and keeps the first copy', () => withEngine({}, async t => {
  await seedBase(t);
  scribbleHeader(t);
  await q(t, 'SELECT 1');
  const first = corruptFiles(t);
  assert.equal(first.length, 1);
  must(await t.call('migrate', { version: 1, statements: BASE_STATEMENTS, owned: OWNED_BASE }));
  scribbleHeader(t);
  const r = await q(t, 'SELECT 1');
  assert.equal(code(r), 'unavailable');
  assert.match((r as { message: string }).message, /damaged again/);
  assert.deepEqual(corruptFiles(t), first, 'no second rename');
}));

test('R10 a link at main.sqlite-wal stops the open and the rename (RB20)', t0 => withEngine({}, async t => {
  await seedBase(t);
  await t.reopen({ firstInSession: false });
  scribbleHeader(t);
  try { fs.symlinkSync('/nonexistent-target', path.join(t.dir!, 'main.sqlite-wal')); } catch (e) {
    // A non-admin Windows user cannot make symlinks (EPERM): SKIP, never PASS. Any other platform or error code still fails.
    if (process.platform === 'win32' && (e as { code?: string }).code === 'EPERM') { t0.skip('symlinks need Developer Mode or an elevated session on Windows'); return; }
    throw e;
  }
  await t.reopen({ firstInSession: true }).catch(() => undefined);
  assert.equal(corruptFiles(t).length, 0);
  assert.equal(code(await t.call('usage')), 'unavailable');
}));

// ---- F: fuzz and stress findings --------------------------------------------------------------------------------------------
// A write or migrate statement that returns rows (a SELECT, a RETURNING) used to collect every row in JS: `SELECT zeroblob(1000000) FROM` 3000 rows
// held 3 GB and a 2 GB cap killed the run. The result of a write is only `changes`, so the rows must be dropped as they come. The check runs in a fresh
// process because the peak resident size of this one is already high from the tests above.
test('F1 a write or migrate that returns 1.5 GB of rows does not hold them', () => {
  const root = new URL('../', import.meta.url).href;
  const script = `
    import { makeEngine, seedBase } from '${root}test/harness.js';
    const t = makeEngine(); await seedBase(t);
    const seq = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 700)';
    const a = await t.call('write', { statements: [{ sql: seq + ' SELECT zeroblob(1000000) FROM n' }] });
    const b = await t.call('write', { statements: [{ sql: seq.replace('700', '150') + ' INSERT INTO local_t (v) SELECT 1 FROM n RETURNING zeroblob(1000000)' }] });   // SQLite buffers RETURNING rows itself: 150 MB stays under its 256 MB heap limit
    const c = await t.call('migrate', { version: 2, statements: [seq + ' SELECT zeroblob(1000000) FROM n'], owned: [{ table: 'asset', column: 'owner_char_id' }, { table: 'fit', column: 'owner' }] });
    console.log(JSON.stringify({ a: a.ok || a.code, b: b.ok || b.code, c: c.ok || c.code, maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024) }));
    await t.close();`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, `child failed: ${r.stderr.slice(0, 300)}`);
  const o = JSON.parse(r.stdout.trim().split('\n').pop()!);
  assert.deepEqual([o.a, o.b, o.c], [true, true, true]);
  assert.ok(o.maxRssMB < 900, `peak resident size ${o.maxRssMB} MB`);
});

// ---- RG: guard holes and their fixes ----------------------------------------------------------
const GEO = `geopoly_area('[[0,0],[1,0],[1,1],[0,0]]')`;
const msgOf = (o: Out): string => (o.ok ? '' : o.message);
const raw = async (t: EngineTarget, fn: (db: import('node:sqlite').DatabaseSync) => void): Promise<void> => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(t.file); try { fn(db); } finally { db.close(); }
};

test('RG1 a DEFAULT clause cannot run a function the allow-list denies (migrate, ADD COLUMN, a crafted file)', () => withEngine({}, async t => {
  await seedBase(t);
  let v = 1;
  const mig = (statements: string[]) => t.call('migrate', { version: ++v, statements, owned: OWNED_BASE });
  for (const [what, st] of [['CREATE TABLE', `CREATE TABLE dg (a INTEGER, b DEFAULT (${GEO}))`], ['ADD COLUMN', `ALTER TABLE local_t ADD COLUMN g DEFAULT (${GEO})`],
    ['sqlite_log', `CREATE TABLE dl (a INTEGER, b DEFAULT (sqlite_log(1, 'x')))`], ['nested', `CREATE TABLE dn (a INTEGER, b DEFAULT (abs(length(geopoly_json(geopoly_regular(0,0,1,6))))))`]] as [string, string][]) {
    const r = await mig([st]);
    assert.equal(code(r), 'bad_params', what);
    // SQLite 3.53.4 prepares the statement and the engine's definitionProblem refuses it with `guard: ...`. SQLite 3.54.0+
    // passes DEFAULT functions through the authorizer (release note item 11), so the guard's authorizer refuses at prepare,
    // with SQLite's own text and still code bad_params: earlier and stricter, the denied function never runs on either.
    assert.match(msgOf(r), /^(guard: .*function|statement 0: not authorized to use function: )/, `${what}: the guard made the refusal`);
  }
  must(await mig([`CREATE TABLE dok (a INTEGER, b DEFAULT (abs(-1)), c TEXT DEFAULT 'x', d DEFAULT CURRENT_TIMESTAMP, e INTEGER DEFAULT -1)`]), 'allowed defaults');
  must(await mig([`ALTER TABLE local_t ADD COLUMN ok2 INTEGER DEFAULT (abs(-3))`]), 'an allowed default in ADD COLUMN');
  assert.equal(code(await q(t, 'SELECT * FROM dg')), 'bad_params', 'a refused migration left no table');
  // a crafted file: another tool made the table; the open sets the file aside
  await t.reopen({ firstInSession: false });
  await raw(t, db => db.exec(`CREATE TABLE crafted (a INTEGER, b DEFAULT (${GEO}))`));
  await t.reopen({ firstInSession: true });
  assert.equal(corruptFiles(t).length, 1, 'the crafted file was set aside');
}));

test('RR2 the DEFAULT check runs after every CREATE and ALTER inside a migrate, so a later statement of the same call cannot run the denied function', () => withEngine({}, async t => {
  await seedBase(t);
  let v = 1;
  const mig = (statements: string[]) => t.call('migrate', { version: ++v, statements, owned: OWNED_BASE });
  const SVG = `geopoly_svg(geopoly_regular(0,0,1,3))`;
  const forms: [string, string[]][] = [
    ['create, insert, read', [`CREATE TABLE dg (a INTEGER, b DEFAULT (${SVG}))`, `INSERT INTO dg (a) VALUES (1)`, `SELECT json_extract('{}', (SELECT b FROM dg))`]],
    ['add column, insert, read', [`ALTER TABLE local_t ADD COLUMN b DEFAULT (${SVG})`, `INSERT INTO local_t (id) VALUES (91)`, `SELECT json_extract('{}', (SELECT b FROM local_t WHERE id = 91))`]],
    ['sqlite_log', [`CREATE TABLE dl (a INTEGER, b DEFAULT (sqlite_log(1, 'x')))`, `INSERT INTO dl (a) VALUES (1)`]],
  ];
  for (const [what, st] of forms) {
    const r = await mig(st);
    assert.equal(code(r), 'bad_params', what);
    // On SQLite 3.54.1 the authorizer refuses the DEFAULT function at prepare (`not authorized to use function: X`, code
    // bad_params) before the engine's own check: the same refusal point (the CREATE or ALTER), nothing stored, nothing run.
    assert.match(msgOf(r), /^(statement 0: )?(guard: .*function|not authorized to use function: )/, `${what}: refused at the CREATE or ALTER by the guard`);
    assert.doesNotMatch(msgOf(r), /polyline|<|points/, `${what}: no output of the denied function reaches the plugin`);
  }
  must(await mig([`CREATE TABLE dok (a INTEGER, b DEFAULT (abs(-1)))`, `INSERT INTO dok (a) VALUES (1)`]), 'an allowed default still works in one call');
  // write mode cannot create or alter anything, so it cannot plant such a default
  for (const s of [`CREATE TABLE wd (a INTEGER, b DEFAULT (${SVG}))`, `ALTER TABLE local_t ADD COLUMN w DEFAULT (${SVG})`]) {
    const r = await t.call('write', { statements: [{ sql: s }] });
    assert.equal(code(r), 'bad_params', s);
    assert.match(msgOf(r), /guard:|not authorized/, s);
  }
}));

test('RG3 a plain DROP of a local table or index is not a rename, however the root pages move (auto_vacuum)', () => withEngine({}, async t => {
  await seedBase(t);
  let v = 1;
  // o2 is the newest object: it holds the largest root page, so a DROP of an older table moves it into the freed slot
  const owned = [...OWNED_BASE, { table: 'o2', column: 'owner' }];
  const mig = (statements: string[], list = owned) => t.call('migrate', { version: ++v, statements, owned: list });
  must(await mig(['CREATE TABLE o2 (owner INTEGER PRIMARY KEY, v TEXT) STRICT']), 'create o2');
  must(await mig(['DROP TABLE local_t']), 'drop a local table');
  must(await mig(['CREATE TABLE l2 (id INTEGER PRIMARY KEY, v TEXT)', 'CREATE INDEX l2_v ON l2(v)', 'CREATE TABLE o3 (owner INTEGER PRIMARY KEY, v TEXT) STRICT'], [...owned, { table: 'o3', column: 'owner' }]), 'a local table and index, then a newer owned table');
  must(await mig(['DROP INDEX l2_v', 'DROP TABLE l2'], [...owned, { table: 'o3', column: 'owner' }]), 'drop a local index and table below the newest owned table');
  must(await mig(['ALTER TABLE fit ADD COLUMN note TEXT', 'CREATE TABLE l9 (a INTEGER)', 'DROP TABLE l9', 'ALTER TABLE o2 ADD COLUMN w TEXT'], [...owned, { table: 'o3', column: 'owner' }]), 'a column added to an owned table, then a DROP');
  // an owned FTS5 table as the newest object
  const withFts = [...owned, { table: 'o3', column: 'owner' }, { table: 'fts_n', column: 'o' }];
  must(await mig(['CREATE TABLE l3 (a INTEGER)', 'CREATE VIRTUAL TABLE fts_n USING fts5(o UNINDEXED, body)'], withFts), 'an owned FTS5 table');
  must(await mig(['DROP TABLE l3'], withFts), 'drop a local table below an owned FTS5 table');
  // a real rename still fails
  assert.equal(code(await mig(['ALTER TABLE o2 RENAME TO o2b'], withFts)), 'bad_params');
  assert.match(msgOf(await mig(['ALTER TABLE fit RENAME TO fit_old', 'CREATE TABLE fit (id INTEGER, owner INTEGER PRIMARY KEY, name TEXT, data BLOB) STRICT'], withFts)), /renamed/, 'a swap by rename is still refused');
}));

test('RR3 a stored owned table renamed away cannot come back as a local table through a DROP that gives a new table its root page', () => withEngine({}, async t => {
  await seedBase(t);
  const owned = [...OWNED_BASE, { table: 'o', column: 'owner' }];
  must(await t.call('migrate', { version: 2, statements: ['CREATE TABLE y (a INTEGER)', 'CREATE TABLE o (owner INTEGER PRIMARY KEY, v TEXT) STRICT'], owned }), 'v1: y, then o');
  must(await w(t, `INSERT INTO o (owner, v) VALUES (90000001, 'a'), (90000002, 'b')`));
  const r = await t.call('migrate', { version: 3, statements: ['ALTER TABLE o RENAME TO x', 'DROP TABLE y', 'CREATE TABLE o (owner INTEGER PRIMARY KEY, v TEXT) STRICT'], owned });
  assert.equal(code(r), 'bad_params');
  assert.match(msgOf(r), /renamed/);
  assert.equal(code(await t.call('migrate', { version: 3, statements: ['ALTER TABLE o RENAME TO x'], owned })), 'bad_params', 'a rename alone is refused at the rename');
  // nothing moved: the stored owned table o still holds its rows (the host's owner delete reaches o by name)
  const left = await q(t, 'SELECT count(*) AS n FROM o');
  assert.equal(left.ok ? left.result.rows[0][0] : left, 2);
}));

// ---- V: one class, a denied function or an owned-table identity change through DDL the authorizer does not cover ----
const SVG3 = `geopoly_svg(geopoly_regular(0,0,1,3))`;
const LEAK = /polyline|<|points/;
const refusedByGuard = (r: Out, what: string): void => {
  assert.equal(code(r), 'bad_params', `${what}: ${msgOf(r).slice(0, 120)}`);
  // SQLite 3.54 refuses at prepare: DEFAULT functions go through the guard's authorizer (`not authorized to use function: X`),
  // and sqlite_log is DIRECTONLY, so a schema naming it fails SQLite's own check (`unsafe use of sqlite_log()`). Both come
  // before the engine's `guard:` checks, keep code bad_params (asserted above), store nothing and run no denied function.
  assert.match(msgOf(r), /guard:|not authorized to use function: |unsafe use of sqlite_log\(\)/, `${what}: refused before anything ran, by the guard or by SQLite (${msgOf(r).slice(0, 120)})`);
  assert.doesNotMatch(msgOf(r), LEAK, `${what}: no output of the denied function reaches the plugin`);
};

test('V1 a DEFAULT check is not defeated by a comment or any syntax quirk, at CREATE, ADD COLUMN and on existing rows', () => withEngine({}, async t => {
  await seedBase(t);
  must(await w(t, `INSERT INTO local_t (v) VALUES ('a'), ('b')`));
  let v = 1;
  const mig = (statements: string[]) => t.call('migrate', { version: ++v, statements, owned: OWNED_BASE });
  const fn = `json_extract('{}', ${SVG3})`;
  const forms: [string, string][] = [
    ['-- comment, CREATE', `CREATE TABLE dg (a INTEGER, b DEFAULT (${fn} -- x\n))`],
    ['-- comment, ADD COLUMN on an empty table', `ALTER TABLE e ADD COLUMN b DEFAULT (${fn} -- x\n)`],
    ['-- comment, sqlite_log', `CREATE TABLE dl (a INTEGER, b DEFAULT (sqlite_log(1, 'x') -- x\n))`],
    ['block comment', `CREATE TABLE dc (a INTEGER, b DEFAULT (${fn} /* x */))`],
    ['block comment, ADD COLUMN', `ALTER TABLE e ADD COLUMN b DEFAULT (${fn} /* x */)`],
    ['upper case', `CREATE TABLE du (a INTEGER, b DEFAULT (JSON_EXTRACT('{}', GEOPOLY_SVG(GEOPOLY_REGULAR(0,0,1,3))) -- x\n))`],
    ['nested in an allowed call', `CREATE TABLE dn (a INTEGER, b DEFAULT (abs(length(${SVG3})) -- x\n))`],
    ['comment inside the call', `CREATE TABLE di (a INTEGER, b DEFAULT (json_extract('{}', /* a */ ${SVG3} -- b\n)))`],
    ['comment, a quoted table', `CREATE TABLE "dq" ("a" INTEGER, "b" DEFAULT (${fn} -- x\n))`],
    ['tab and newline around', `CREATE TABLE dw (a INTEGER, b DEFAULT\t(\n${fn}\n--x\n))`],
  ];
  must(await mig([`CREATE TABLE e (a INTEGER)`]), 'an empty table to alter');
  for (const [what, st] of forms) refusedByGuard(await mig([st]), what);
  // SQLite itself refuses a non-constant default on a table that holds rows; the denied function does not run and nothing leaks
  const onRows = await mig([`ALTER TABLE local_t ADD COLUMN b DEFAULT (${fn} -- x\n)`]);
  assert.equal(code(onRows), 'bad_params');
  assert.doesNotMatch(msgOf(onRows), LEAK);
  must(await mig([`ALTER TABLE local_t ADD COLUMN b2 INTEGER DEFAULT (5 /* x */)`]), 'an allowed default with comments on rows');
  must(await mig([`CREATE TABLE dok (a INTEGER, b DEFAULT (abs(-1) -- fine\n), c DEFAULT (1 /* ok */))`]), 'an allowed default with comments');
  assert.equal(code(await q(t, 'SELECT * FROM dg')), 'bad_params', 'a refused migration left no table');
}));

test('V2 an ADD COLUMN with a generated column or a CHECK goes through the function allow-list before it runs on rows, and the stored table is re-validated', () => withEngine({}, async t => {
  await seedBase(t);
  must(await w(t, `INSERT INTO local_t (v) VALUES ('a'), ('b')`));
  let v = 1;
  const mig = (statements: string[]) => t.call('migrate', { version: ++v, statements, owned: OWNED_BASE });
  const fn = `json_extract('{}', ${SVG3})`;
  const forms: [string, string][] = [
    ['generated virtual', `ALTER TABLE local_t ADD COLUMN g AS (${fn})`],
    ['generated stored (needs rows)', `ALTER TABLE local_t ADD COLUMN g AS (${fn}) STORED`],
    ['generated, GENERATED ALWAYS', `ALTER TABLE local_t ADD COLUMN g GENERATED ALWAYS AS (${fn}) VIRTUAL`],
    ['CHECK', `ALTER TABLE local_t ADD COLUMN c INTEGER CHECK (${fn} IS NULL)`],
    ['CHECK that passes on the rows', `ALTER TABLE local_t ADD COLUMN c INTEGER CHECK (geopoly_area('[[0,0],[1,0],[1,1],[0,0]]') > 0)`],
    ['CHECK that fails on the rows', `ALTER TABLE local_t ADD COLUMN c INTEGER CHECK (geopoly_area('[[0,0],[1,0],[1,1],[0,0]]') < 0)`],
    ['NOT NULL generated on geopoly_area', `ALTER TABLE local_t ADD COLUMN g INTEGER NOT NULL AS (geopoly_area('[[0,0],[1,0],[1,1],[0,0]]'))`],
    ['lower case, no COLUMN keyword', `alter table local_t add g as (json_extract('{}', geopoly_svg(geopoly_regular(0,0,1,3))))`],
    ['comments and a quoted table', `ALTER /* a */ TABLE "local_t" -- b\n ADD COLUMN "g" AS (${fn})`],
    ['sqlite_log in a CHECK', `ALTER TABLE local_t ADD COLUMN c INTEGER CHECK (sqlite_log(1, 'x') IS NULL)`],
    ['nested expression', `ALTER TABLE local_t ADD COLUMN g AS (abs(length(${fn})))`],
    ['an owned STRICT table', `ALTER TABLE fit ADD COLUMN g INTEGER AS (${fn})`],
  ];
  for (const [what, st] of forms) refusedByGuard(await mig([st]), what);
  // the same expressions in a later statement of the same call cannot run: nothing was added
  must(await mig([`ALTER TABLE local_t ADD COLUMN ok1 AS (abs(-2))`, `ALTER TABLE local_t ADD COLUMN ok2 INTEGER CHECK (abs(-1) > 0)`, `ALTER TABLE local_t ADD COLUMN ok3 INTEGER NOT NULL DEFAULT 5`]), 'allowed generated, CHECK and DEFAULT');
  must(await w(t, `INSERT INTO local_t (v) VALUES ('c')`));
  assert.equal(code(await q(t, 'SELECT g FROM local_t')), 'bad_params', 'no refused column exists');
  // the stored definition is re-validated at the end and at open: a crafted file with a generated column is set aside
  await t.reopen({ firstInSession: false });
  await raw(t, db => db.exec(`CREATE TABLE crafted2 (a INTEGER, g AS (${fn}))`));
  await t.reopen({ firstInSession: true });
  assert.equal(corruptFiles(t).length, 1, 'the crafted file was set aside');
}));

test('V3 EXPLAIN and EXPLAIN QUERY PLAN are refused in every mode, so no statement marks a table dropped without dropping it', () => withEngine({}, async t => {
  await seedBase(t);
  const owned = [...OWNED_BASE, { table: 'o', column: 'owner' }];
  must(await t.call('migrate', { version: 2, statements: ['CREATE TABLE o (owner INTEGER PRIMARY KEY, v TEXT) STRICT'], owned }), 'o');
  must(await w(t, `INSERT INTO o (owner, v) VALUES (90000001, 'a'), (90000002, 'b')`));
  const prefixes = ['EXPLAIN ', 'EXPLAIN QUERY PLAN ', 'explain query plan ', 'Explain\nQuery\tPlan ', '/* c */ EXPLAIN ', '-- c\nEXPLAIN ', '﻿EXPLAIN ', '  \n EXPLAIN /* a */ QUERY /* b */ PLAN ', ';EXPLAIN ', '/**/-- x\n/**/EXPLAIN '];
  let v = 2;
  for (const p of prefixes) {
    for (const body of ['DROP TABLE o', 'ALTER TABLE o RENAME TO x', 'SELECT 1', 'DROP TABLE local_t']) {
      const m = await t.call('migrate', { version: ++v, statements: [`${p}${body}`], owned });
      assert.equal(code(m), 'bad_params', JSON.stringify(p + body));
      assert.match(msgOf(m), /guard: EXPLAIN is not allowed/, JSON.stringify(p + body));
    }
    refusedByGuard(await w(t, `${p}SELECT 1`), `write ${JSON.stringify(p)}`);
    refusedByGuard(await q(t, `${p}SELECT 1`), `query ${JSON.stringify(p)}`);
  }
  // the repro: EXPLAIN DROP, a rename, a re-create
  const r = await t.call('migrate', { version: ++v, statements: ['EXPLAIN DROP TABLE o', 'ALTER TABLE o RENAME TO x', 'CREATE TABLE o (owner INTEGER PRIMARY KEY, v TEXT) STRICT'], owned });
  assert.equal(code(r), 'bad_params');
  const left = await q(t, 'SELECT count(*) AS n FROM o');
  assert.equal(left.ok ? left.result.rows[0][0] : left, 2, 'o still holds its rows under the owner delete');
  // a DROP that names the table but runs on another schema does not count as a drop of main.o
  const d = await t.call('migrate', { version: ++v, statements: ['DROP TABLE IF EXISTS temp.o', 'ALTER TABLE o RENAME TO x'], owned });
  assert.equal(code(d), 'bad_params');
  // the word is only refused as a statement start: a column or string of that name works
  must(await q(t, `SELECT 'explain' AS explain`), 'a column called explain');
}));

const kept = (t: EngineTarget): string[] => corruptFiles(t).filter(f => !f.endsWith('-wal'));
test('RG4 a schema row that no longer parses is confirmed on a throwaway connection and set aside, at the first open and at a later one', async () => {
  const malform = (t: EngineTarget) => raw(t, db => { db.enableDefensive(false); db.exec('PRAGMA writable_schema=ON'); db.exec(`UPDATE sqlite_schema SET sql = 'CREATE TABLE local_t (id INTEGER PRIMARY KEY, v TEXT' WHERE name = 'local_t'`); });
  await withEngine({}, async t => {   // the first open of a session
    await seedBase(t);
    await t.reopen({ firstInSession: false });
    await malform(t);
    await t.reopen({ firstInSession: true });
    assert.equal(kept(t).length, 1, 'set aside at the first open');
    assert.equal(msgOf(await t.call('usage')), '', 'a fresh file works');
    assert.ok(typeof must(await t.call('usage')).quarantinedAt === 'number');
  });
  await withEngine({}, async t => {   // a later open: the first call after the respawn fails damaged, the next one works
    await seedBase(t);
    await t.reopen({ firstInSession: false });
    await malform(t);
    const r = await t.call('usage');
    assert.equal(code(r), 'unavailable');
    assert.match(msgOf(r), /damaged and was replaced/);
    assert.equal(kept(t).length, 1);
    assert.ok(must(await t.call('usage')).quarantinedAt !== null);
  });
});

test('RG5 the once-per-session quarantine survives a respawn: main passes quarantinedAt, a second damage keeps the first copy', () => withEngine({}, async t => {
  await seedBase(t);
  scribbleHeader(t);
  await q(t, 'SELECT 1');   // damaged: the first copy
  const first = kept(t);
  assert.equal(first.length, 1);
  const at = must(await t.call('usage')).quarantinedAt as number;
  assert.equal(typeof at, 'number');
  await t.reopen({ firstInSession: false, quarantinedAt: at });   // the process ended and main started another
  assert.equal(must(await t.call('usage')).quarantinedAt, at, 'usage reports the quarantine of this session');
  must(await t.call('migrate', { version: 1, statements: BASE_STATEMENTS, owned: OWNED_BASE }));
  scribbleHeader(t);
  await t.reopen({ firstInSession: false, quarantinedAt: at });
  const r = await q(t, 'SELECT 1');
  assert.equal(code(r), 'unavailable');
  assert.match(msgOf(r), /damaged again/);
  assert.deepEqual(kept(t), first, 'no second rename, the first copy stays');
  // the same at a first-in-session open: the constructor opens at once and refuses
  await assert.rejects(t.reopen({ firstInSession: true, quarantinedAt: at }), (e: Error) => /damaged again/.test(e.message));
  assert.deepEqual(kept(t), first);
}));

// One result row could hold 2000 columns of 1 MB each (limits.column is now 64); every layer copied it before the 1 MiB page cap looked at it. A fresh process measures the peak
// (as in the F tests: this process's own peak is already high). The store process runs with a 256 MB V8 heap and SQLite is capped at 256 MiB.
test('RG6 a result row of 64 x 1 MB columns is too_large and its peak stays within a budget', () => {
  const root = new URL('../', import.meta.url).href;
  const script = `
    import { makeEngine, seedBase } from '${root}test/harness.js';
    const t = makeEngine(); await seedBase(t);
    const rss0 = Math.round(process.resourceUsage().maxRSS / 1024);
    const cols = (n, f) => Array.from({ length: n }, (_, i) => f + ' AS c' + i).join(', ');
    const blobs = await t.call('query', { sql: 'SELECT ' + cols(64, 'zeroblob(1000000)') });
    const text = await t.call('query', { sql: 'SELECT ' + cols(64, "printf('%.*c', 1000000, 'x')") });
    const ok = await t.call('query', { sql: 'SELECT ' + cols(60, 'zeroblob(1000)') });
    const wide = await t.call('query', { sql: 'SELECT ' + cols(65, '1') });   // limits.column 64: a result set of 65 columns is refused
    console.log(JSON.stringify({ blobs: blobs.ok || blobs.code, text: text.ok || text.code, small: ok.ok, wide: wide.ok || wide.code, rss0, rss1: Math.round(process.resourceUsage().maxRSS / 1024) }));
    await t.close();`;
  const r = spawnSync(process.execPath, ['--input-type=module', '--max-old-space-size=256', '-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, `child failed: ${r.stderr.slice(0, 300)}`);
  const o = JSON.parse(r.stdout.trim().split('\n').pop()!);
  assert.deepEqual([o.blobs, o.text, o.small, o.wide], ['too_large', 'too_large', true, 'bad_params']);
  assert.ok(o.rss1 - o.rss0 < 300, `the peak grew by ${o.rss1 - o.rss0} MB (from ${o.rss0} to ${o.rss1})`);
});

// The verdict cache of the definition check kept the full text of every definition it had approved (up to 4096 keys). Each RENAME COLUMN writes a new
// 90 KB definition, so about 2500 of them aborted the 256 MB store process (V8 heap limit, exit 134). The cache is keyed by a hash and bounded in bytes.
test('V5 3000 RENAME COLUMNs on a 90 KB table definition keep the store process within its 256 MB heap', () => {
  const root = new URL('../', import.meta.url).href;
  const script = `
    import { makeEngine, seedBase } from '${root}test/harness.js';
    const t = makeEngine(); await seedBase(t);
    const owned = [{ table: 'asset', column: 'owner_char_id' }, { table: 'fit', column: 'owner' }];
    const first = await t.call('migrate', { version: 2, statements: ["CREATE TABLE big (c0 INTEGER, z TEXT CHECK (z <> '" + 'x'.repeat(90000) + "'))"], owned });
    let ok = first.ok, v = 2, n = 0;
    for (let round = 0; round < 3 && ok; round++) {
      const statements = Array.from({ length: 1000 }, () => { const s = 'ALTER TABLE big RENAME COLUMN c' + n + ' TO c' + (n + 1); n++; return s; });
      const r = await t.call('migrate', { version: ++v, statements, owned });
      ok = r.ok || r.code;
    }
    console.log(JSON.stringify({ ok, renames: n, heapMB: Math.round(process.memoryUsage().heapUsed / 1048576) }));
    await t.close();`;
  const r = spawnSync(process.execPath, ['--input-type=module', '--max-old-space-size=256', '-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 100_000 });
  assert.equal(r.status, 0, `child failed (status ${r.status}, signal ${r.signal}): ${r.stderr.slice(0, 300)}`);
  const o = JSON.parse(r.stdout.trim().split('\n').pop()!);
  assert.deepEqual([o.ok, o.renames], [true, 3000]);
  assert.ok(o.heapMB < 100, `the heap holds ${o.heapMB} MB after the renames`);
});

test('RG7 UPDATE of an INTEGER PRIMARY KEY owner through rowid, _rowid_ or oid is refused (5.2); other columns and other tables are not', () => withEngine({}, async t => {
  await seedBase(t);
  const owned = [...OWNED_BASE, { table: 'o', column: 'owner' }];
  must(await t.call('migrate', { version: 2, statements: ['CREATE TABLE o (owner INTEGER PRIMARY KEY, v TEXT) STRICT', `INSERT INTO o (owner, v) VALUES (1, 'a')`], owned }));
  must(await w(t, `INSERT INTO local_t (id, v) VALUES (1, 'x')`));
  assert.equal(code(await w(t, 'UPDATE o SET owner = 5')), 'bad_params');
  for (const alias of ['rowid', '_rowid_', 'oid', 'ROWID', 'Oid']) {
    const r = await w(t, `UPDATE o SET ${alias} = 5`);
    assert.equal(code(r), 'bad_params', alias);
    assert.match(msgOf(r), /^guard: /, `${alias}: the guard made the refusal`);
  }
  assert.equal(must(await q(t, 'SELECT owner FROM o')).rows[0][0], 1, 'the owner is unchanged');
  must(await w(t, `UPDATE o SET v = 'b'`));
  must(await w(t, 'UPDATE local_t SET rowid = 9'));   // a table that is not owned
  // inside the migrate that declares it
  const m = await t.call('migrate', { version: 3, statements: ['CREATE TABLE o2 (owner INTEGER PRIMARY KEY, v TEXT) STRICT', 'UPDATE o2 SET rowid = 3'], owned: [...owned, { table: 'o2', column: 'owner' }] });
  assert.equal(code(m), 'bad_params');
}));

test('RG8 a plugin cannot leave FTS5 secure-delete off: the engine sets it again after a write and at open', () => withEngine({}, async t => {
  await seedBase(t);
  const owned = [...OWNED_BASE, { table: 'note', column: 'o' }];
  must(await t.call('migrate', { version: 2, statements: ['CREATE VIRTUAL TABLE note USING fts5(o UNINDEXED, body)'], owned }));
  const flag = async (): Promise<unknown> => must(await q(t, `SELECT v FROM note_config WHERE k = 'secure-delete'`)).rows[0]?.[0];
  assert.equal(await flag(), 1, 'migrate sets it');
  must(await w(t, `INSERT INTO note(note, rank) VALUES ('secure-delete', 0)`));
  assert.equal(await flag(), 1, 'a write that turned it off is undone before the call returns');
  await t.reopen({ firstInSession: false });
  await raw(t, db => db.exec(`INSERT INTO note(note, rank) VALUES ('secure-delete', 0)`));   // another tool turned it off
  assert.equal(code(await q(t, 'SELECT 1')), 'ok');
  assert.equal(await flag(), 1, 'open sets it again');
}));

// With an AUTOINCREMENT table present (sqlite_sequence exists), SQLite's own bookkeeping touches sqlite_sequence on RENAME, DROP and
// ADD of tables; the authorizer allowed only sqlite_master and sqlite_schema in migrate, so any rename or drop failed (the rebuild pattern of a migration included).
test('RG9b with an AUTOINCREMENT table, RENAME and DROP of tables work in migrate; a plugin still cannot write sqlite_sequence', () => withEngine({}, async t => {
  await seedBase(t);   // BASE_STATEMENTS holds an AUTOINCREMENT table
  must(await w(t, `INSERT INTO seq_t (v) VALUES ('a')`));
  let v = 1;
  const mig = (statements: string[]) => t.call('migrate', { version: ++v, statements, owned: OWNED_BASE });
  must(await mig(['ALTER TABLE local_t RENAME TO local_u']), 'rename a plain table');
  must(await mig(['ALTER TABLE seq_t RENAME TO seq_u']), 'rename the AUTOINCREMENT table');
  assert.equal(must(await w(t, `INSERT INTO seq_u (v) VALUES ('b')`)).lastInsertRowid, 2, 'the sequence followed the rename');
  must(await mig(['DROP TABLE seq_u']), 'drop the AUTOINCREMENT table');
  assert.equal(code(await w(t, `UPDATE sqlite_sequence SET seq = 5`)), 'bad_params');
  assert.equal(code(await w(t, `DELETE FROM sqlite_sequence`)), 'bad_params');
  assert.equal(code(await mig([`UPDATE sqlite_sequence SET seq = 5`])), 'bad_params', 'not even in migrate');
}));

// main logs `STORE_QUARANTINED <cause>`; the cause is a code from a closed set, never an identifier or text read from the file.
const CAUSES = new Set(['notadb', 'corrupt', 'check_failed', 'foreign_id', 'trigger', 'fts5_option', 'reserved_name', 'host_view', 'default_fn']);
test('RH5 the quarantine cause is a code from a closed set', async () => {
  const cases: [string, string, (t: EngineTarget) => Promise<void>][] = [
    ['notadb', 'an overwritten header', async t => scribbleHeader(t)],
    ['trigger', 'a trigger', t => raw(t, db => db.exec('CREATE TRIGGER sneaky AFTER INSERT ON local_t BEGIN SELECT 1; END'))],
    ['foreign_id', 'another plugin id', t => raw(t, db => { db.enableDefensive(false); db.exec(`UPDATE evecyno_meta SET value = 'dev.evecyno.other' WHERE key = 'plugin_id'`); })],
    ['default_fn', 'a denied function in a DEFAULT', t => raw(t, db => db.exec(`CREATE TABLE crafted (a INTEGER, b DEFAULT (${GEO}))`))],
    ['reserved_name', 'a table named like a module', t => raw(t, db => db.exec('CREATE TABLE "dbstat" (a INTEGER)'))],
    ['host_view', 'a view over the host tables', t => raw(t, db => db.exec('CREATE VIEW hv AS SELECT * FROM evecyno_meta'))],
    ['fts5_option', 'an fts5 table with content', t => raw(t, db => db.exec(`CREATE VIRTUAL TABLE bad USING fts5(a, content='')`))],
    ['corrupt', 'a schema row that does not parse', t => raw(t, db => { db.enableDefensive(false); db.exec('PRAGMA writable_schema=ON'); db.exec(`UPDATE sqlite_schema SET sql = 'CREATE TABLE local_t (id' WHERE name = 'local_t'`); })],
  ];
  for (const [want, what, damage] of cases) {
    await withEngine({}, async t => {
      await seedBase(t);
      await t.reopen({ firstInSession: false });
      await damage(t);
      await t.reopen({ firstInSession: true });
      assert.deepEqual(t.causes, [want], what);
      assert.ok(t.causes.every(c => CAUSES.has(c)));
    });
  }
});

// ---- the host-mode owner deletes ----------------------------------------------------------------------------------------------------
test('A4 ownedWipe keeps NULL-owner rows, wipeAll empties every table, checkpoint truncates the log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-a4-'));
  const file = path.join(dir, 'main.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine } = await import('../src/engine.js');
  const eng = openEngine({ DatabaseSync, file, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
  try {
    await eng.migrate({ version: 1, statements: ['CREATE TABLE a (id INTEGER PRIMARY KEY, owner INTEGER, v TEXT) STRICT', 'CREATE INDEX a_owner ON a(owner)', 'CREATE TABLE l (id INTEGER PRIMARY KEY, v TEXT) STRICT', 'CREATE VIRTUAL TABLE n USING fts5(o UNINDEXED, body)'], owned: [{ table: 'a', column: 'owner' }, { table: 'n', column: 'o' }] } as never);
    for (const o of [1, 2, null]) {
      await eng.write({ statements: [{ sql: 'INSERT INTO a(owner, v) VALUES (?, ?)', params: [o, 'x'] }, { sql: 'INSERT INTO n(o, body) VALUES (?, ?)', params: [o, 'x'] }, { sql: 'INSERT INTO l(v) VALUES (?)', params: ['x'] }] } as never);
    }
    const n = async (t: string): Promise<number> => (await eng.query({ sql: `SELECT count(*) FROM ${t}` } as never) as any).rows[0][0];
    eng.ownerDelete([1]);
    assert.equal(await n('a'), 2);
    assert.equal(await n('n'), 2, 'an FTS5 owner column holds numbers as REAL: the rows of the other owner stay');
    eng.ownerKeep([2]);
    assert.equal(await n('a'), 2, 'the kept owner and the NULL-owner row stay');
    assert.equal(await n('n'), 2, 'the kept owner and the NULL-owner FTS5 row stay');
    eng.ownerKeep([7]);
    assert.equal(await n('a'), 1, 'an owner outside the keep list goes, the NULL-owner row stays');
    assert.equal(await n('n'), 1);
    assert.throws(() => eng.ownerKeep([]), /ownedWipe/);
    eng.ownedWipe();
    assert.equal(await n('a'), 1, 'the NULL-owner row stays');
    assert.equal(await n('n'), 1);
    assert.equal(await n('l'), 3);
    eng.wipeAll();
    assert.equal(await n('a'), 0); assert.equal(await n('n'), 0); assert.equal(await n('l'), 0);
    assert.equal(eng.checkpoint(), 0);
    assert.equal(fs.existsSync(`${file}-wal`) ? fs.statSync(`${file}-wal`).size : 0, 0);
  } finally { eng.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('A4-wipeAll-prefix: wipeAll empties an ordinary table named like an FTS5 table plus an underscore; the FTS5 index stays sound (Fable review PK-I1)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-a4p-'));
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine } = await import('../src/engine.js');
  const eng = openEngine({ DatabaseSync, file: path.join(dir, 'main.sqlite'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
  try {
    await eng.migrate({ version: 1, statements: ['CREATE VIRTUAL TABLE notes USING fts5(o UNINDEXED, body)', 'CREATE TABLE notes_tags (id INTEGER PRIMARY KEY, note_id INTEGER, tag TEXT) STRICT'], owned: [{ table: 'notes', column: 'o' }] } as never);
    await eng.write({ statements: [{ sql: 'INSERT INTO notes(o, body) VALUES (1, ?)', params: ['hello world'] }, { sql: 'INSERT INTO notes_tags(note_id, tag) VALUES (1, ?)', params: ['t'] }] } as never);
    const n = async (t: string): Promise<number> => (await eng.query({ sql: `SELECT count(*) FROM ${t}` } as never) as any).rows[0][0];
    assert.equal(await n('notes_tags'), 1);
    eng.wipeAll();
    assert.equal(await n('notes_tags'), 0, 'an ordinary table is emptied even when its name starts with an FTS5 table name');
    assert.equal(await n('notes'), 0);
    await eng.write({ statements: [{ sql: 'INSERT INTO notes(o, body) VALUES (2, ?)', params: ['fresh words'] }] } as never);
    const hit = await eng.query({ sql: "SELECT count(*) FROM notes WHERE notes MATCH 'fresh'" } as never) as any;
    assert.equal(hit.rows[0][0], 1, 'the FTS5 index still answers MATCH after the wipe');
  } finally { eng.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- backup and the restore check -----------------------------------------------------------------------------------------------------
test('A4-backup: VACUUM INTO makes a copy that holds the owned rows, leaves the live file alone and verifies as a backup of this plugin', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-bk-'));
  const file = path.join(dir, 'main.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine, verifyBackup, StoreError } = await import('../src/engine.js');
  const eng = openEngine({ DatabaseSync, file, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
  try {
    await eng.migrate({ version: 1, statements: ['CREATE TABLE a (id INTEGER PRIMARY KEY, owner INTEGER, v TEXT) STRICT', 'CREATE INDEX a_owner ON a(owner)', 'CREATE VIRTUAL TABLE n USING fts5(o UNINDEXED, body)'], owned: [{ table: 'a', column: 'owner' }, { table: 'n', column: 'o' }] } as never);
    for (const o of [1, 2, null]) await eng.write({ statements: [{ sql: 'INSERT INTO a(owner, v) VALUES (?, ?)', params: [o, 'x'] }, { sql: 'INSERT INTO n(o, body) VALUES (?, ?)', params: [o, 'x'] }] } as never);
    eng.backup('backup.tmp');
    const bk = path.join(dir, 'backup.tmp');
    assert.ok(fs.existsSync(bk));
    assert.throws(() => eng.backup('../x'), (e: unknown) => e instanceof StoreError && e.reason === 'bad_params');
    assert.throws(() => eng.backup('a/b'), (e: unknown) => e instanceof StoreError && e.reason === 'bad_params');
    // the live engine is untouched and keeps working
    assert.equal(((await eng.query({ sql: 'SELECT count(*) FROM a' } as never)) as any).rows[0][0], 3);
    const raw = new DatabaseSync(bk);
    assert.equal((raw.prepare('SELECT count(*) AS c FROM a').get() as { c: number }).c, 3, 'a backup holds every owned row (it is the user\'s own copy)');
    assert.equal((raw.prepare('SELECT count(*) AS c FROM n').get() as { c: number }).c, 3);
    raw.close();
    // the check accepts it and puts it into the engine's form (WAL, incremental auto_vacuum)
    const staged = path.join(dir, 'restore.tmp');
    fs.copyFileSync(bk, staged);
    verifyBackup({ DatabaseSync, file: staged, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256 });
    const chk = new DatabaseSync(staged);
    assert.equal(String((chk.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode), 'wal');
    assert.equal((chk.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum, 2);
    chk.close();
  } finally { eng.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('HP-I1: the restore check of a database above the page cache writes no temp file (no temp database, so no temp directory is needed; design note A12)', { skip: process.platform === 'win32' ? 'the SQLite temp directory of Unix (SQLITE_TMPDIR) is what the proof watches' : false }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-vac-'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-sqltmp-'));
  const staged = path.join(dir, 'restore.tmp');
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine } = await import('../src/engine.js');
  const PLUGIN = 'dev.evecyno.test';
  const eng = openEngine({ DatabaseSync, file: path.join(dir, 'main.sqlite'), pluginId: PLUGIN, quotaPages: 16 * 256, firstInSession: true });
  try {
    await eng.migrate({ version: 1, statements: ['CREATE TABLE a (id INTEGER PRIMARY KEY, v BLOB) STRICT'], owned: [] } as never);
    const blob = new Uint8Array(4000).fill(7);
    for (let i = 0; i < 3; i++) await eng.write({ statements: Array.from({ length: 1000 }, () => ({ sql: 'INSERT INTO a(v) VALUES (?)', params: [blob] })) } as never);
    eng.backup('backup.tmp');
  } finally { eng.close(); }
  fs.renameSync(path.join(dir, 'backup.tmp'), staged);
  assert.ok(fs.statSync(staged).size >= 8 * MiB, 'the fixture is above the temp spill size');
  // A child with its own SQLite temp directory: SQLite creates and unlinks etilqs_* there when a temp database spills, which moves the directory's mtime.
  const old = new Date('2001-02-03T04:05:06Z');
  fs.utimesSync(tmpDir, old, old);
  const before = fs.statSync(tmpDir).mtimeMs;
  const script = path.join(dir, 'child.mjs');
  fs.writeFileSync(script, `import { DatabaseSync } from 'node:sqlite'; import { verifyBackup } from ${JSON.stringify(new URL('../src/engine.js', import.meta.url).href)};\n` +
    `verifyBackup({ DatabaseSync, file: ${JSON.stringify(staged)}, pluginId: ${JSON.stringify(PLUGIN)}, quotaPages: 16 * 256 });\n`);
  const r = spawnSync(process.execPath, [script], { env: { ...process.env, SQLITE_TMPDIR: tmpDir }, encoding: 'utf8' });
  try {
    assert.equal(r.status, 0, `the check failed: ${r.stderr}`);
    assert.equal(fs.statSync(tmpDir).mtimeMs, before, 'SQLite created a temp file during the restore check');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['child.mjs', 'main.sqlite', 'restore.tmp'], 'no sibling file is left');
    const chk = new DatabaseSync(staged);
    assert.equal(String((chk.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode), 'wal');
    assert.equal((chk.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum, 2);
    assert.equal((chk.prepare('SELECT count(*) AS c FROM a').get() as { c: number }).c, 3000);
    chk.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('HP-I1: a vacuum that fails after it wrote its copy leaves no .vac and no .vac-journal, and the check says bad_backup; a path with a quote works', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine, verifyBackup, StoreError } = await import('../src/engine.js');
  for (const sub of ["plain", "it's"]) {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-vacw-')), sub);
    fs.mkdirSync(dir);
    const file = path.join(dir, 'restore.tmp');
    const eng = openEngine({ DatabaseSync, file: path.join(dir, 'main.sqlite'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
    try {
      await eng.migrate({ version: 1, statements: ['CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT) STRICT'], owned: [] } as never);
      await eng.write({ statements: [{ sql: 'INSERT INTO a(v) VALUES (?)', params: ['x'] }] } as never);
      eng.backup('backup.tmp');
    } finally { eng.close(); }
    fs.renameSync(path.join(dir, 'backup.tmp'), file);
    const o = { file, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256 };
    try {
      // the bound parameter: a quote in the path needs no escaping
      verifyBackup({ DatabaseSync, ...o });
      // a vacuum that writes its target and its journal, then fails
      class Failing extends DatabaseSync {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        override prepare(sql: string): any {
          const st = super.prepare(sql);
          if (!sql.startsWith('VACUUM INTO')) return st;
          return { run: (...a: never[]) => { st.run(...a); fs.writeFileSync(`${file}.vac-journal`, 'J'); throw new Error('disk gone'); } };
        }
      }
      assert.throws(() => verifyBackup({ DatabaseSync: Failing as never, ...o }), (e: unknown) => e instanceof StoreError && e.reason === 'bad_backup');
      assert.deepEqual(fs.readdirSync(dir).filter(f => f.includes('.vac')), [], 'no .vac and no .vac-journal');
    } finally { fs.rmSync(path.dirname(dir), { recursive: true, force: true }); }
  }
});

test('HP-I1: a failed restore check leaves no vacuum copy beside the file, and a stale one does not stop the next check', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-vacf-'));
  const file = path.join(dir, 'restore.tmp');
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine, verifyBackup, StoreError } = await import('../src/engine.js');
  const eng = openEngine({ DatabaseSync, file: path.join(dir, 'main.sqlite'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
  try {
    await eng.migrate({ version: 1, statements: ['CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT) STRICT'], owned: [] } as never);
    await eng.write({ statements: [{ sql: 'INSERT INTO a(v) VALUES (?)', params: ['x'] }] } as never);
    eng.backup('backup.tmp');
  } finally { eng.close(); }
  fs.renameSync(path.join(dir, 'backup.tmp'), file);
  try {
    fs.writeFileSync(`${file}.vac`, 'STALE');
    verifyBackup({ DatabaseSync, file, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256 });
    assert.equal(fs.existsSync(`${file}.vac`), false, 'the stale copy was replaced and renamed away');
    assert.throws(() => verifyBackup({ DatabaseSync, file, pluginId: 'dev.other.x', quotaPages: 8 * 256 }), (e: unknown) => e instanceof StoreError && e.reason === 'bad_backup');
    assert.ok(!fs.readdirSync(dir).some(f => f.includes('.vac')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('A4-backup-fail: a failed VACUUM INTO closes its connection before it removes the half-written copy, and the VACUUM error is the one thrown, even when the remove fails', async t0 => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-bkf-'));
  const file = path.join(dir, 'main.sqlite');
  const target = path.join(dir, 'backup.tmp');
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine, StoreError } = await import('../src/engine.js');
  const boom = new StoreError('busy', 'VACUUM INTO failed (test)');
  const rmSync = fs.rmSync.bind(fs);
  let rmThrows = false;
  let armed = false;   // set once the copy is written: only the remove after the failure throws, not the one at the start of backup()
  const rm = t0.mock.method(fs, 'rmSync', (p: fs.PathLike, o?: fs.RmOptions) => {
    if (armed && rmThrows) throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${String(p)}'`), { code: 'EBUSY' });
    return rmSync(p, o);
  });
  let existedAtClose: boolean | undefined;
  // Only backup()'s own connection (read-only, one attach allowed) fails: VACUUM INTO writes the copy, then throws; its close records whether the copy is still there.
  class FailingVacuum extends DatabaseSync {
    private readonly isBackup: boolean;
    constructor(...a: ConstructorParameters<typeof DatabaseSync>) {
      super(...a);
      const o = a[1] as { readOnly?: boolean; limits?: { attach?: number } } | undefined;
      this.isBackup = o?.readOnly === true && o.limits?.attach === 1;
    }
    exec(sql: string): void {
      super.exec(sql);
      if (this.isBackup && sql.startsWith('VACUUM INTO')) { armed = true; throw boom; }
    }
    close(): void {
      if (this.isBackup) existedAtClose = fs.existsSync(target);
      super.close();
    }
  }
  const eng = openEngine({ DatabaseSync: FailingVacuum, file, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
  try {
    await eng.migrate({ version: 1, statements: ['CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT) STRICT'], owned: [] } as never);
    await eng.write({ statements: [{ sql: 'INSERT INTO a(v) VALUES (?)', params: ['x'] }] } as never);
    assert.throws(() => eng.backup('backup.tmp'), (e: unknown) => e === boom, 'the VACUUM error is the one thrown');
    assert.equal(existedAtClose, true, 'the connection closed while the copy was still there: close comes before the remove (Windows cannot delete a file a connection holds)');
    assert.equal(fs.existsSync(target), false, 'the half-written copy is gone');
    // The remove itself fails (EBUSY: an antivirus holds the file on Windows): the VACUUM error still wins.
    rmThrows = true; armed = false; existedAtClose = undefined;
    assert.throws(() => eng.backup('backup.tmp'), (e: unknown) => e === boom, 'a failing remove does not replace the VACUUM error');
    assert.equal(existedAtClose, true);
    assert.ok(rm.mock.calls.some(c => c.arguments[0] === target && c.error !== undefined), 'the remove after the failure ran and threw');
  } finally { rm.mock.restore(); eng.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

/**
 * Whether this process still holds `f` open (a refused copy must be closed, or Windows cannot delete or rename it: EBUSY). Linux reads /proc/self/fd; win32 tries a rename.
 * On platforms other than Linux and win32 it returns false, so the checks that use it are vacuous there. On win32 a Defender scan can lock the file for a
 * moment and make the rename probe report "held": that is a flaky FAIL, never a false PASS.
 */
const heldOpen = (f: string): boolean => {
  if (process.platform === 'linux') {
    const real = fs.realpathSync(f);
    return fs.readdirSync('/proc/self/fd').some(fd => { try { return fs.readlinkSync(`/proc/self/fd/${fd}`) === real; } catch { return false; } });
  }
  if (process.platform === 'win32') {
    try { fs.renameSync(f, `${f}.probe`); } catch (e) { const c = (e as { code?: string }).code; if (c === 'EBUSY' || c === 'EPERM') return true; throw e; }
    fs.renameSync(`${f}.probe`, f);
    return false;
  }
  return false;
};

test('A4-E13-restore-check: verifyBackup refuses a file with a trigger, another plugin\'s id, a foreign virtual table, junk, a newer host schema and one over the quota; the file is not changed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-core-bkv-'));
  const file = path.join(dir, 'main.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const { openEngine, verifyBackup } = await import('../src/engine.js');
  const eng = openEngine({ DatabaseSync, file, pluginId: 'dev.evecyno.test', quotaPages: 8 * 256, firstInSession: true });
  try {
    await eng.migrate({ version: 1, statements: ['CREATE TABLE a (id INTEGER PRIMARY KEY, owner INTEGER, v TEXT) STRICT', 'CREATE INDEX a_owner ON a(owner)'], owned: [{ table: 'a', column: 'owner' }] } as never);
    await eng.write({ statements: [{ sql: 'INSERT INTO a(owner, v) VALUES (1, ?)', params: ['x'] }] } as never);
    eng.backup('good.tmp');
    const good = path.join(dir, 'good.tmp');
    const bad = (name: string, edit: (d: import('node:sqlite').DatabaseSync) => void, quotaPages = 8 * 256): string => {
      const f = path.join(dir, name);
      fs.copyFileSync(good, f);
      const d = new DatabaseSync(f); try { edit(d); } finally { d.close(); }
      const before = fs.readFileSync(f);
      let reason = 'accepted';
      try { verifyBackup({ DatabaseSync, file: f, pluginId: 'dev.evecyno.test', quotaPages }); } catch (e) { reason = (e as { reason?: string }).reason ?? String(e); }
      assert.ok(!heldOpen(f), `${name}: a refused file is closed (Windows cannot delete an open one)`);
      assert.ok(before.equals(fs.readFileSync(f)), `${name}: a refused file is not touched`);
      assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith(name) && n !== name), [], `${name}: nothing left beside it`);
      return reason;
    };
    assert.equal(bad('trigger.tmp', d => d.exec('CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET v = 1; END')), 'bad_backup', 'a trigger');
    assert.equal(bad('foreign-id.tmp', d => d.exec("UPDATE evecyno_meta SET value = 'dev.other.plugin' WHERE key = 'plugin_id'")), 'bad_backup', 'another plugin\'s id');
    assert.equal(bad('vtab.tmp', d => d.exec('CREATE VIRTUAL TABLE r USING rtree(id, a, b)')), 'bad_backup', 'a foreign virtual table');
    assert.equal(bad('newer.tmp', d => d.exec("UPDATE evecyno_meta SET value = '99' WHERE key = 'host_schema'")), 'newer_file', 'a newer host schema is not a bad file');
    assert.equal(bad('nometa.tmp', d => d.exec('DROP TABLE evecyno_meta')), 'bad_backup', 'no host tables');
    assert.equal(bad('quota.tmp', () => undefined, 1), 'full_quota', 'a file larger than the quota');
    fs.writeFileSync(path.join(dir, 'junk.tmp'), Buffer.alloc(8192, 7));
    assert.throws(() => verifyBackup({ DatabaseSync, file: path.join(dir, 'junk.tmp'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256 }), (e: unknown) => (e as { reason?: string }).reason === 'bad_backup');
    assert.ok(!heldOpen(path.join(dir, 'junk.tmp')), 'a junk file is closed after the check');
    fs.writeFileSync(path.join(dir, 'empty.tmp'), '');
    assert.throws(() => verifyBackup({ DatabaseSync, file: path.join(dir, 'empty.tmp'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256 }), (e: unknown) => (e as { reason?: string }).reason === 'bad_backup');
    assert.equal(fs.existsSync(path.join(dir, 'missing.tmp')), false);
    assert.throws(() => verifyBackup({ DatabaseSync, file: path.join(dir, 'missing.tmp'), pluginId: 'dev.evecyno.test', quotaPages: 8 * 256 }), (e: unknown) => (e as { reason?: string }).reason === 'bad_backup');
    assert.equal(fs.existsSync(path.join(dir, 'missing.tmp')), false, 'a missing file is not created by the check');
  } finally { eng.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
