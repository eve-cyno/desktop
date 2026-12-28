import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, type StorageLike } from '../src/store.js';

function fake(seed: Record<string, unknown> = {}): { s: StorageLike; data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  return {
    data,
    s: {
      get: async ({ key }) => (data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null),
      set: async ({ key, value }) => { data.set(key, JSON.parse(JSON.stringify(value))); return true; },
      delete: async ({ key }) => data.delete(key),
    },
  };
}

test('round trips: names, baseline, basis, price cache', async () => {
  const f = fake();
  const a = createStore(f.s);
  await a.saveName('k1', 'Miner One');
  await a.saveBaseline(1234);
  await a.saveBasis('jita');
  await a.priceCacheIO.save({ v: 1, x: [1, 2] });
  const b = createStore(f.s);
  assert.deepEqual(await b.loadNames(), { k1: 'Miner One' });
  assert.equal(await b.loadBaseline(), 1234);
  assert.equal(await b.loadBasis(), 'jita');
  assert.deepEqual(await b.priceCacheIO.load(), { v: 1, x: [1, 2] });
  await b.saveBaseline(null);
  assert.equal(await createStore(f.s).loadBaseline(), null);
});

test('defaults on an empty storage', async () => {
  const st = createStore(fake().s);
  assert.deepEqual(await st.loadNames(), {});
  assert.equal(await st.loadBaseline(), null);
  assert.equal(await st.loadBasis(), 'average');
});

test('junk or wrong-type stored values give defaults', async () => {
  for (const junk of [null, 'x', 7, true, [], ['a'], { a: 1 }]) {
    const st = createStore(fake({ names: junk, baselineT: junk, basis: junk }).s);
    const names = await st.loadNames();
    assert.ok(Object.values(names).every((v) => typeof v === 'string'));
    assert.equal(await st.loadBaseline(), typeof junk === 'number' ? 7 : null);
    assert.equal(await st.loadBasis(), 'average');
  }
  assert.equal(await createStore(fake({ baselineT: -5 }).s).loadBaseline(), null);
  assert.equal(await createStore(fake({ baselineT: 'NaN' }).s).loadBaseline(), null);
  assert.equal(await createStore(fake({ basis: 'JITA' }).s).loadBasis(), 'average');
  assert.deepEqual(await createStore(fake({ names: { a: 'ok', b: 5, c: null, d: '\u0000\u0007' } }).s).loadNames(), { a: 'ok' });
});

test('a storage that throws gives defaults and does not throw on write', async () => {
  const bad: StorageLike = { get: async () => { throw new Error('x'); }, set: async () => { throw new Error('x'); }, delete: async () => { throw new Error('x'); } };
  const st = createStore(bad);
  assert.deepEqual(await st.loadNames(), {});
  assert.equal(await st.loadBaseline(), null);
  await st.saveName('k', 'n');
  await st.saveBaseline(5);
  await st.saveBaseline(null);
  await st.saveBasis('jita');
});

test('250 stored names are cut to 200', async () => {
  const seed: Record<string, string> = {};
  for (let i = 0; i < 250; i++) seed[`k${i}`] = `n${i}`;
  const names = await createStore(fake({ names: seed }).s).loadNames();
  assert.equal(Object.keys(names).length, 200);
});

test('saving past 200 names drops the oldest', async () => {
  const f = fake();
  const st = createStore(f.s);
  for (let i = 0; i < 205; i++) await st.saveName(`k${i}`, `n${i}`);
  const names = await createStore(f.s).loadNames();
  assert.equal(Object.keys(names).length, 200);
  assert.equal(names.k0, undefined);
  assert.equal(names.k204, 'n204');
});

test('a name over 60 chars is cut; control characters are stripped', async () => {
  const f = fake();
  const st = createStore(f.s);
  await st.saveName('k', 'a'.repeat(100));
  await st.saveName('c', 'Mi\u0000ner\n\u009f\u007f X');
  const names = await createStore(f.s).loadNames();
  assert.equal(names.k, 'a'.repeat(60));
  assert.equal(names.c, 'Miner X');
  const stored = await createStore(fake({ names: { k: 'b'.repeat(90) } }).s).loadNames();
  assert.equal(stored.k.length, 60);
});

test('an empty name removes the entry; a __proto__ key is ignored', async () => {
  const f = fake();
  const st = createStore(f.s);
  await st.saveName('k', 'x');
  await st.saveName('k', '  ');
  await st.saveName('__proto__', 'x');
  assert.deepEqual(await createStore(f.s).loadNames(), {});
});

test('null storage keeps everything in memory without throwing', async () => {
  const st = createStore(null);
  assert.deepEqual(await st.loadNames(), {});
  assert.equal(await st.loadBaseline(), null);
  assert.equal(await st.loadBasis(), 'average');
  assert.equal(await st.priceCacheIO.load(), null);
  await st.saveName('k', 'n');
  await st.saveBaseline(9);
  await st.saveBasis('jita');
  await st.priceCacheIO.save({ a: 1 });
  assert.deepEqual(await st.loadNames(), { k: 'n' });
  assert.equal(await st.loadBaseline(), 9);
  assert.equal(await st.loadBasis(), 'jita');
  assert.deepEqual(await st.priceCacheIO.load(), { a: 1 });
});
