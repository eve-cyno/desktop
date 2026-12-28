// F: the fake and the engine give the same codes for the guard table and for the keyset refusals.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { GROUPS } from './guard-table.js';
import { runGroup } from './guard-run.js';
import { makeEngine, makeFake, seedBase } from './harness.js';
import type { Target } from './harness.js';

const version = (): string => (new DatabaseSync(':memory:').prepare('select sqlite_version() v').get() as { v: string }).v;

test('F guard table: the fake and the engine disagree on no row', async () => {
  for (const g of GROUPS) {
    const a = await runGroup(g, async () => makeFake(), version(), seedBase);
    const b = await runGroup(g, async () => makeEngine(), version(), seedBase);
    assert.deepEqual(a.map(m => [m.id, m.got]), b.map(m => [m.id, m.got]), g);
  }
});

test('F keyset refusals and caps give the same codes in the fake and the engine', async () => {
  const run = async (t: Target): Promise<string[]> => {
    await seedBase(t);
    await t.call('write', { statements: [{ sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50) INSERT INTO asset (owner_char_id, holder_id, item_id, type_id, qty) SELECT 1, 1, i, 1, 1 FROM n' }] });
    const sql = 'SELECT owner_char_id, holder_id, item_id FROM asset';
    const calls: object[] = [{ keyset: ['nope'] }, { keyset: ['item_id'], limit: 0 }, { keyset: ['item_id'], cursor: 'x' }, { keyset: ['item_id'] }, { limit: 100_001 }, { keyset: [] }];
    const out: string[] = [];
    for (const c of calls) { const r = await t.call('query', { sql, ...c }); out.push(r.ok ? 'ok' : r.code); }
    return out;
  };
  const f = makeFake(), e = makeEngine();
  try { assert.deepEqual(await run(f), await run(e)); } finally { await f.close(); await e.close(); }
});

test('F a refused statement has the same message (with its guard:, sql:, cursor: or owned: prefix) in the fake and the engine (RH4)', async () => {
  const run = async (t: Target): Promise<string[]> => {
    await seedBase(t);
    const out: string[] = [];
    for (const sql of ['ATTACH \':memory:\' AS y', 'SELEKT 1']) { const r = await t.call('query', { sql }); out.push(r.ok ? 'ok' : r.message); }
    const c = await t.call('query', { sql: 'SELECT item_id FROM asset -- c', keyset: ['item_id'] }); out.push(c.ok ? 'ok' : c.message);
    const o = await t.call('migrate', { version: 2, statements: [], owned: [{ table: 'local_t', column: 'v' }] }); out.push(o.ok ? 'ok' : o.message);
    return out;
  };
  const f = makeFake(), e = makeEngine();
  try {
    const a = await run(f), b = await run(e);
    assert.deepEqual(a, b);
    assert.deepEqual(a.map(m => /^(guard|sql|cursor|owned): /.test(m)), [true, true, true, true], a.join(' | '));
  } finally { await f.close(); await e.close(); }
});
