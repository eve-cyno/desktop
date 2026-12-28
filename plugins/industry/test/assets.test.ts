// Contract tests of the Assets consumer against the fake Assets provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAssetsSource, ownedTypes, readOwnedTypes } from '../src/assets/client.js';
import type { Avail } from '../src/assets/types.js';
import { ANSWER_MAX_CHARS, FakeAssets, INDUSTRY_TOO_LARGE, STOCK_TOO_LARGE, bareJob, blueprintRow, stockRow } from './fakes/assets.js';

const JITA = 60003760;
const AMARR = 60008494;

function value<T>(a: Avail<T>): T {
  assert.equal(a.ok, true, a.ok ? '' : `${a.state}: ${a.message}`);
  return (a as { ok: true; value: T }).value;
}

test('sharing off in Assets is the sharing-off state for that service only, never a throw', async () => {
  const fake = new FakeAssets();
  fake.stock = [stockRow(34, JITA, 100)];
  fake.shareStock = false;
  const src = createAssetsSource(fake);
  assert.deepEqual(await src.stockAt([34], [JITA]), { ok: false, state: 'sharing-off', message: 'sharing is off in Assets' });
  assert.deepEqual(await src.places(), { ok: false, state: 'sharing-off', message: 'sharing is off in Assets' });
  value(await src.jobs());
  fake.shareStock = true;
  fake.shareIndustry = false;
  assert.equal((await src.blueprints()).ok, false);
  assert.deepEqual(await src.jobs(), { ok: false, state: 'sharing-off', message: 'sharing is off in Assets' });
  value(await src.stockAt([34], [JITA]));
});

test('a developer-folder copy is the not-official state; a closed store is no-data', async () => {
  const fake = new FakeAssets();
  const src = createAssetsSource(fake);
  fake.official = false;
  assert.deepEqual(await src.places(), { ok: false, state: 'not-official', message: 'Assets answers built-in plugins only' });
  fake.official = true;
  fake.storeOpen = false;
  assert.deepEqual(await src.blueprints([999]), { ok: false, state: 'no-data', message: 'Assets cannot open its data' });
});

test('any other refusal is the failed state with its message: a failed read, the host without consent, no services namespace', async () => {
  const fake = new FakeAssets();
  fake.readFails = true;
  assert.deepEqual(await createAssetsSource(fake).jobs(), { ok: false, state: 'failed', message: 'query failed' });
  fake.readFails = false;
  fake.hostError = Object.assign(new Error('no consent'), { code: 'not_permitted' });
  const r = await createAssetsSource(fake).places();
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.state, 'failed');
  const none = await createAssetsSource(undefined).stockAt([34], [JITA]);
  assert.equal(!none.ok && none.state, 'failed');
});

test('T6.1: a host refusal whose text is only the method name reads as plain words naming Assets, with the neutral code', async () => {
  const fake = new FakeAssets();
  fake.hostError = Object.assign(new Error('services.call'), { code: 'not_permitted' });
  assert.deepEqual(await createAssetsSource(fake).blueprints([999]), { ok: false, state: 'failed', message: 'Assets is not available to Industry (not_permitted).' });
  fake.hostError = Object.assign(new Error('services.call'), { code: '' });
  assert.deepEqual(await createAssetsSource(fake).jobs(), { ok: false, state: 'failed', message: 'Assets is not available to Industry.' });
});

test('a too-large refusal is a state with the service\'s own text, never a throw', async () => {
  const fake = new FakeAssets();
  fake.stock = [stockRow(34, JITA, 1), stockRow(35, JITA, 1)];
  fake.jobs = [bareJob(1), bareJob(2)];
  fake.maxChars = 50;
  const src = createAssetsSource(fake);
  assert.deepEqual(await src.stockAt([34, 35], [JITA]), { ok: false, state: 'failed', message: STOCK_TOO_LARGE });
  assert.deepEqual(await src.jobs(), { ok: false, state: 'failed', message: INDUSTRY_TOO_LARGE });
});

test('without the blueprints scope a row keeps ME, TE and runs null ("owned, ME/TE unknown"); it is not dropped', async () => {
  const fake = new FakeAssets();
  fake.blueprints = [blueprintRow(999, JITA), blueprintRow(998, JITA, { me: null, te: null, runs: null })];
  const rows = value(await createAssetsSource(fake).blueprints()).rows;
  assert.equal(rows.length, 2);
  const unknown = rows.find((r) => r.typeId === 998)!;
  assert.equal(unknown.me, null);
  assert.equal(unknown.te, null);
  assert.equal(unknown.runs, null);
});

test('corporation rows only when shareCorp is on and holders hold corp; the marker only when corp is asked', async () => {
  const fake = new FakeAssets();
  fake.stock = [stockRow(34, JITA, 10), stockRow(34, JITA, 500, { holder: 'corp', ownerKey: 'corp-98000001', flagClass: 'corp-division-1' })];
  fake.blueprints = [blueprintRow(999, JITA), blueprintRow(999, JITA, { holder: 'corp', ownerKey: 'corp-98000001', itemKey: 'b2' })];
  const src = createAssetsSource(fake);
  // default holders: char only, no marker
  const plain = value(await src.stockAt([34], [JITA]));
  assert.deepEqual(plain.rows.map((r) => r.holder), ['char']);
  assert.equal(plain.corp, undefined);
  assert.deepEqual(fake.calls.at(-1)!.params, { typeIds: [34], places: [{ kind: 'place', id: JITA }] });
  // corp asked, sharing off
  const off = value(await src.stockAt([34], [JITA], { holders: ['char', 'corp'] }));
  assert.deepEqual(off.rows.map((r) => r.holder), ['char']);
  assert.equal(off.corp, 'sharing-off');
  // corp asked and shared
  fake.shareCorp = true;
  const on = value(await src.stockAt([34], [JITA], { holders: ['char', 'corp'] }));
  assert.deepEqual(on.rows.map((r) => r.holder), ['char', 'corp']);
  assert.equal(on.corp, 'shared');
  const bps = value(await src.blueprints(undefined, { holders: ['char', 'corp'] }));
  assert.deepEqual(bps.rows.map((r) => r.holder), ['char', 'corp']);
  // shared, but corp not asked
  assert.deepEqual(value(await src.blueprints()).rows.map((r) => r.holder), ['char']);
});

test('a job with every nullable field null is accepted as it is', async () => {
  const fake = new FakeAssets();
  fake.jobs = [bareJob(7), bareJob(8, { activity: 8, successfulRuns: null, status: 'delivered', completedAt: 1_764_849_000_000 })];
  const jobs = value(await createAssetsSource(fake).jobs());
  assert.deepEqual(jobs.rows, fake.jobs);
  assert.equal(jobs.asOf, fake.asOf);
});

test('K2.9 review: a job\'s installerId is accepted when absent or an id; any other value is the failed state', async () => {
  const fake = new FakeAssets();
  fake.jobs = [bareJob(1), bareJob(2, { installerId: 90000001 })];
  assert.deepEqual(value(await createAssetsSource(fake).jobs()).rows, fake.jobs);
  for (const bad of [0, -1, 1.5, '90000001', null]) {
    fake.jobs = [bareJob(3, { installerId: bad } as never)];
    assert.equal((await createAssetsSource(fake).jobs()).ok, false, JSON.stringify(bad));
  }
});

test('jobs passes activeOnly through', async () => {
  const fake = new FakeAssets();
  fake.jobs = [bareJob(1), bareJob(2, { status: 'delivered' })];
  const jobs = value(await createAssetsSource(fake).jobs({ activeOnly: true }));
  assert.deepEqual(jobs.rows.map((r) => r.jobId), [1]);
  assert.deepEqual(fake.calls.at(-1)!.params, { activeOnly: true });
});

test('stockAt chunks type ids above 1000 and places above 100, and merges the rows', async () => {
  const fake = new FakeAssets();
  const types = Array.from({ length: 2500 }, (_, i) => i + 1);
  const places = Array.from({ length: 150 }, (_, i) => 60_000_000 + i);
  fake.stock = [stockRow(1, places[0]!, 5), stockRow(1500, places[120]!, 6), stockRow(2500, places[149]!, 7)];
  const got = value(await createAssetsSource(fake).stockAt(types, places));
  assert.equal(fake.calls.length, 6);
  for (const c of fake.calls) {
    const p = c.params as { typeIds: number[]; places: unknown[] };
    assert.ok(p.typeIds.length <= 1000 && p.places.length <= 100);
  }
  assert.deepEqual(got.rows.map((r) => [r.typeId, r.quantity]), [[1, 5], [1500, 6], [2500, 7]]);
  assert.equal(got.asOf, fake.asOf);
});

test('K2.8: stockAt passes asOfByOwner on, merges it per owner over chunks (the older time) and drops it when a chunk lacks it', async () => {
  const fake = new FakeAssets();
  fake.stock = [stockRow(34, JITA, 5)];
  fake.asOfByOwner = { '90000001': 1_000, '90000002': null };
  assert.deepEqual(value(await createAssetsSource(fake).stockAt([34], [JITA])).asOfByOwner, { '90000001': 1_000, '90000002': null });
  fake.asOfByOwner = undefined;
  assert.equal('asOfByOwner' in value(await createAssetsSource(fake).stockAt([34], [JITA])), false, 'a 1.0.0 answer has none');

  const answers = [
    { asOf: 900, asOfByOwner: { a: 1_000, b: null, c: 700 }, rows: [] },
    { asOf: 800, asOfByOwner: { a: 800, b: 600, d: 500 }, rows: [] },
  ];
  let n = 0;
  const chunked = createAssetsSource({ call: async () => answers[n++ % 2] });
  const places = Array.from({ length: 101 }, (_, i) => 60_000_000 + i);
  const got = value(await chunked.stockAt([34], places));
  assert.equal(n, 2);
  assert.deepEqual(got.asOfByOwner, { a: 800, b: 600, c: 700, d: 500 }, 'per owner the older time; null only where every chunk has none');

  const partial = [answers[0], { asOf: 800, rows: [] }];
  let m = 0;
  const half = createAssetsSource({ call: async () => partial[m++ % 2] });
  assert.equal('asOfByOwner' in value(await half.stockAt([34], places)), false, 'one chunk without it: the map is not whole');

  // An own __proto__ key (JSON.parse makes one) would set the map's prototype instead of a time: BadAnswer.
  for (const bad of [[], { a: -1 }, { a: 1.5 }, { a: '1' }, { '': 1 }, 'x', JSON.parse('{"__proto__":1}'), JSON.parse('{"a":1,"__proto__":null}')]) {
    const src = createAssetsSource({ call: async () => ({ asOf: 1, asOfByOwner: bad, rows: [] }) });
    assert.equal((await src.stockAt([34], [JITA])).ok, false, JSON.stringify(bad));
  }
});

test('blueprints chunks type ids above 1000; item keys stay unique over the merged answer', async () => {
  const fake = new FakeAssets();
  fake.blueprints = [blueprintRow(5, JITA, { itemKey: 'b1' }), blueprintRow(1005, AMARR, { itemKey: 'b1' })];
  const types = Array.from({ length: 1200 }, (_, i) => i + 1);
  const got = value(await createAssetsSource(fake).blueprints(types));
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(got.rows.map((r) => r.typeId), [5, 1005]);
  assert.equal(new Set(got.rows.map((r) => r.itemKey)).size, 2);
});

test('blueprints: an answer too large for Assets is asked again in halves; any other refusal, and one type that is too large alone, is the failure it was', async () => {
  const types = Array.from({ length: 40 }, (_, i) => i + 1);
  const many = (n: number) => types.flatMap((t) => Array.from({ length: n }, (_, i) => blueprintRow(t, JITA, { kind: 'copy', runs: 1, itemKey: `b${i + 1}` })));
  const fake = new FakeAssets();
  fake.blueprints = many(50);
  assert.ok(Buffer.byteLength(JSON.stringify({ asOf: fake.asOf, rows: fake.blueprints })) > ANSWER_MAX_CHARS, 'precondition: 2,000 copies do not fit in one answer');
  const got = value(await createAssetsSource(fake).blueprints(types, { characterIds: [7] }));
  assert.deepEqual([got.rows.length, new Set(got.rows.map((r) => r.itemKey)).size], [2000, 2000]);
  assert.deepEqual(fake.calls.map((c) => (c.params as { typeIds: number[] }).typeIds.length), [40, 20, 20]);
  assert.ok(fake.calls.every((c) => JSON.stringify((c.params as { characterIds?: number[] }).characterIds) === '[7]'), 'each half keeps the options');

  // One type alone is over the limit: the halves end there, and the answer is a failure, never a part of the rows.
  const one = new FakeAssets();
  one.blueprints = Array.from({ length: 2000 }, () => blueprintRow(3, JITA, { kind: 'copy', runs: 1 }));
  assert.deepEqual(await createAssetsSource(one).blueprints([1, 2, 3, 4]), { ok: false, state: 'failed', message: INDUSTRY_TOO_LARGE });
  assert.deepEqual(one.calls.map((c) => (c.params as { typeIds: number[] }).typeIds), [[1, 2, 3, 4], [1, 2], [3, 4], [3]]);

  for (const [code, message] of [['internal', 'query failed'], ['rate_limited', 'too many service calls'], ['unavailable', 'service unavailable'], ['timeout', 'services.call']] as const) {
    let calls = 0;
    const r = await createAssetsSource({ call: () => { calls++; return Promise.reject(Object.assign(new Error(message), { code })); } }).blueprints(types);
    assert.deepEqual([r.ok, calls], [false, 1], message);
  }
});

test('no type or no place asks nothing and answers no rows', async () => {
  const fake = new FakeAssets();
  const src = createAssetsSource(fake);
  assert.deepEqual(value(await src.stockAt([], [JITA])).rows, []);
  assert.deepEqual(value(await src.stockAt([34], [])).rows, []);
  assert.equal(fake.calls.length, 0);
});

test('an answer of an unknown shape is the failed state, never passed on', async () => {
  const fake = new FakeAssets();
  const src = createAssetsSource(fake);
  for (const raw of [null, [], { asOf: 'x', rows: [] }, { asOf: null }, { asOf: null, rows: [{ typeId: 'x' }] }, { asOf: null, rows: [{ ...stockRow(34, JITA, 1), quantity: -1 }] }]) {
    fake.rawAnswer = raw;
    const r = await src.stockAt([34], [JITA]);
    assert.equal(r.ok, false, JSON.stringify(raw));
    assert.equal(!r.ok && r.state, 'failed');
  }
  fake.rawAnswer = { asOf: null, rows: [{ ...bareJob(1), runs: 'x' }] };
  assert.equal((await src.jobs()).ok, false);
  fake.rawAnswer = { asOf: null, rows: [{ ...blueprintRow(1, JITA), me: 1.5 }] };
  assert.equal((await src.blueprints()).ok, false);
  fake.rawAnswer = { asOf: null, places: [{ placeId: 1, name: 3, systemId: null, kind: 'station', holderKinds: ['char'] }] };
  assert.equal((await src.places()).ok, false);
});

test('M8 review H6: a very long answer is merged without spreading it into call arguments', async () => {
  const row = bareJob(1, {});
  const rows = Array.from({ length: 300_000 }, () => row);
  const src = createAssetsSource({ call: () => Promise.resolve({ asOf: 5, rows }) });
  const r = value(await src.jobs());
  assert.equal(r.rows.length, 300_000);
});

// A re-price takes a real "no blueprints" answer as null and refuses a read that did not land.
test('ownedTypes: sharing off, a foreign copy, no data, Assets absent or no services are answers (null); a crash, unavailable, rate limit, timeout or bad answer throw', async () => {
  const via = (e: unknown | undefined) => createAssetsSource(e === undefined ? undefined : { call: async () => { throw e; } });
  const fail = (message: string, code?: string) => Object.assign(new Error(message), code === undefined ? {} : { code });
  for (const e of [fail('sharing is off in Assets'), fail('Assets answers built-in plugins only'), fail('Assets cannot open its data'), fail('services.call', 'not_permitted'), fail('method', 'not_found')]) {
    assert.equal(ownedTypes(await via(e).blueprints([1])), null, String((e as Error).message));
  }
  assert.equal(ownedTypes(await via(undefined).blueprints([1])), null, 'the host offers no services');
  for (const e of [fail('service unavailable', 'unavailable'), fail('too many service calls', 'rate_limited'), fail('timed out', 'timeout'), fail('internal error', 'internal'), fail('boom')]) {
    const r = await via(e).blueprints([1]);
    assert.throws(() => ownedTypes(r), /./, String((e as Error).message));
  }
  const bad = await createAssetsSource({ call: async () => ({ unknown: true }) }).blueprints([1]);
  assert.throws(() => ownedTypes(bad), /./, 'an answer of an unknown shape');
  const fake = new FakeAssets(); fake.blueprints = [blueprintRow(11568, 1)];
  assert.deepEqual([...ownedTypes(await createAssetsSource(fake).blueprints([11568]))!], [11568]);
});

// The host's schema for assets.industry blueprints: characterIds holds 1 to 100 ids, anything else is refused before Assets sees the call.
test('readOwnedTypes: no character is an answer (null) and asks nothing; more than 100 characters are asked in parts; a failed part throws', async () => {
  const asked: number[] = [];
  let failAt = 0;
  const src = createAssetsSource({ call: async (c) => {
    const ids = (c.params as { characterIds?: number[] }).characterIds ?? [];
    if (ids.length < 1) throw new Error('/characterIds: must NOT have fewer than 1 items');
    if (ids.length > 100) throw new Error('/characterIds: must NOT have more than 100 items');
    asked.push(ids.length);
    if (asked.length === failAt) throw Object.assign(new Error('service unavailable'), { code: 'unavailable' });
    return { asOf: 1, rows: ids.includes(150) ? [blueprintRow(11568, 1)] : [blueprintRow(999, 1)] };
  } });
  const pilots = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);
  assert.equal(await readOwnedTypes(src, [11568], []), null);
  assert.deepEqual(asked, [], 'Assets was not called');
  assert.deepEqual([...(await readOwnedTypes(src, [999], pilots(100)))!], [999]);
  assert.deepEqual([...(await readOwnedTypes(src, [999, 11568], pilots(150)))!].sort((a, b) => a - b), [999, 11568]);
  assert.deepEqual(asked, [100, 100, 50]);
  failAt = 5;
  await assert.rejects(readOwnedTypes(src, [999], pilots(150)), 'half an answer is no answer');
});

test('readOwnedTypes (KI-31): a corporation blueprint counts as owned where the player shares corporation data, and only there', async () => {
  const fake = new FakeAssets();
  fake.blueprints = [blueprintRow(999, 1), blueprintRow(46166, 1, { holder: 'corp', ownerKey: 'corp-98000001' })];
  const read = async (): Promise<number[]> => [...(await readOwnedTypes(createAssetsSource(fake), [999, 46166], [90000001]))!].sort((a, b) => a - b);
  assert.deepEqual(await read(), [999], 'sharing off');
  fake.shareCorp = true;
  assert.deepEqual(await read(), [999, 46166]);
  fake.corpInScope = false;
  assert.deepEqual(await read(), [999], 'no corporation snapshot');
});
