// The page writers' gate (pages/write-gate.ts). close() waits for the writes already sent and holds the later ones;
// drop() resolves them without writing; open() lets them go on, in order. Reads and the other ports are never held.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWriteGate } from '../src/pages/write-gate.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { T0 } from './helpers/rig.js';

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const UPSERT = 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value';

async function rig() {
  const h = fakeHost({ start: T0 });
  const store = await openStore(h.db);
  const gate = createWriteGate();
  const host = gate.host(h);
  const pages = gate.store(store);
  const keys = (): string => (h.db.raw.prepare('SELECT key FROM ui_state ORDER BY key').all() as { key: string }[]).map((r) => r.key).join(',');
  const put = (k: string) => pages.write('t.put', [{ sql: UPSERT, params: [k, '1'] }]);
  const putDb = (k: string) => host.db.write({ statements: [{ sql: UPSERT, params: [k, '1'] }] }, 't.db');
  return { h, store, gate, host, pages, keys, put, putDb };
}

test('open: writes through the gated store and the gated db port land as before; reads and the other ports are the host\'s own', async () => {
  const r = await rig();
  assert.deepEqual(await r.put('a'), [1]);
  assert.deepEqual((await r.putDb('b')).changes, [1]);
  assert.equal(r.keys(), 'a,b');
  assert.equal((await r.pages.all({ name: 't.q', sql: 'SELECT count(*) FROM ui_state', params: [] })).rows[0]![0], 2);
  assert.equal(r.host.clock, r.h.clock);
  assert.equal(r.host.settings, r.h.settings);
});

test('close waits for a write already sent; a write after close waits; drop resolves it (and every later one) without writing', async () => {
  const r = await rig();
  let release: () => void = () => {};
  const held = new Promise<void>((res) => { release = res; });
  const write = r.h.db.write.bind(r.h.db);
  r.h.db.write = async (p, name) => { if (name === 't.put') await held; return write(p, name); };
  const first = r.put('sent');
  await flush();
  let closed = false;
  const closing = r.gate.close().then(() => { closed = true; });
  await flush();
  assert.equal(closed, false, 'close waits for the write in flight');
  release();
  await closing;
  assert.deepEqual(await first, [1]);
  let late = false;
  const after = r.putDb('late').then((x) => { late = true; return x; });
  await flush();
  assert.equal(late, false, 'a write after close is held');
  r.gate.drop();
  assert.deepEqual((await after).changes, []);
  assert.deepEqual(await r.put('later'), []);
  assert.equal(r.keys(), 'sent', 'only the write sent before close landed');
  // the gate's owner still writes through the store itself
  await r.store.write('t.own', [{ sql: UPSERT, params: ['own', '1'] }]);
  assert.equal(r.keys(), 'own,sent');
});

test('open after close: the held writes go on, in the order they came, and the gate stays open', async () => {
  const r = await rig();
  await r.gate.close();
  const a = r.put('a');
  const b = r.putDb('b');
  await flush();
  assert.equal(r.keys(), '', 'held');
  r.gate.open();
  await Promise.all([a, b]);
  assert.equal(r.h.db.writes.filter((w) => w.name === 't.put' || w.name === 't.db').map((w) => w.name).join(','), 't.put,t.db');
  await r.put('c');
  assert.equal(r.keys(), 'a,b,c');
});
