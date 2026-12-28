// Ship and container names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAME_MAX_AGE_MS, bisect, nameCandidates, normalizeName, resolveNames, toBatches, type Ask, type HeldItem } from '../src/logic/names.js';
import { FakeClock } from './fakes/clock.js';
import { FakeEsi, SCOPE_ASSETS } from './fakes/esi.js';
import { T } from './fixtures/packs.js';

const NOW = 1_800_000_000_000;
const SHIPS_AND_CONTAINERS = new Set<number>([T.rifter, T.mammoth, T.drake, T.cargoContainer, T.secureContainer, T.auditContainer]);
const item = (itemId: number, typeId: number, isSingleton: boolean): HeldItem => ({ itemId, typeId, isSingleton });

test('candidates: only singletons of ship or container types, missing or older than 24 h', () => {
  const items: HeldItem[] = [
    item(1, T.mammoth, true),            // missing name -> yes
    item(2, T.drake, true),              // name 25 h old -> yes
    item(3, T.rifter, true),             // name 1 h old -> no
    item(4, T.tritanium, true),          // singleton but not a ship or container -> no
    item(5, T.mammoth, false),           // a stack of ships -> no
    item(6, T.cargoContainer, true),     // container, missing -> yes
    item(7, T.drakeBpc, true),           // blueprint copy: not a ship -> no
    item(8, T.missing, true),            // type not in the pack -> no
    item(9, T.secureContainer, true),    // exactly 24 h: not older -> no
    item(10, T.auditContainer, true),    // 24 h + 1 ms -> yes
  ];
  const fetchedAt = new Map<number, number>([[2, NOW - 25 * 3_600_000], [3, NOW - 3_600_000], [9, NOW - NAME_MAX_AGE_MS], [10, NOW - NAME_MAX_AGE_MS - 1]]);
  assert.deepEqual(nameCandidates({ items, fetchedAt, shipOrContainer: SHIPS_AND_CONTAINERS, now: NOW }), [1, 2, 6, 10]);
});

test('2 500 candidates make batches of 1000, 1000 and 500 in order', () => {
  const ids = Array.from({ length: 2500 }, (_, i) => 1000 + i);
  const b = toBatches(ids);
  assert.deepEqual(b.map(x => x.length), [1000, 1000, 500]);
  assert.deepEqual(b.flat(), ids);
  assert.deepEqual(toBatches([]), []);
  assert.deepEqual(toBatches([1, 2, 3], 2), [[1, 2], [3]]);
});

test('names: empty and type-equal names are NULL, others kept', () => {
  assert.equal(normalizeName('Hauler 1', 'Mammoth'), 'Hauler 1');
  assert.equal(normalizeName('', 'Mammoth'), null);
  assert.equal(normalizeName(null, 'Mammoth'), null);
  assert.equal(normalizeName(undefined, 'Mammoth'), null);
  assert.equal(normalizeName('Mammoth', 'Mammoth'), null);
  assert.equal(normalizeName('mammoth', 'Mammoth'), 'mammoth', 'only an equal name is dropped');
});

test('names: the word ESI answers for an unnamed item ("None") is no name (T5.13: ships showed as Mammoth "None")', async () => {
  assert.equal(normalizeName('None', 'Mammoth'), null);
  assert.equal(normalizeName('none', 'Mammoth'), 'none', 'only the exact word ESI uses');
  const ask: Ask = async (ids) => ({ status: 200, body: ids.map((item_id) => ({ item_id, name: item_id === 2 ? 'Hauler 1' : 'None' })) });
  const got = await resolveNames([1, 2], ask, () => 'Mammoth');
  assert.deepEqual([...got], [[1, null], [2, 'Hauler 1']]);
});

test('bisect halves a batch and gives null for one id', () => {
  assert.deepEqual(bisect([1, 2, 3, 4, 5]), [[1, 2], [3, 4, 5]]);
  assert.deepEqual(bisect([1, 2]), [[1], [2]]);
  assert.equal(bisect([1]), null);
});

function world(owned: number, names: Record<number, string>): { esi: FakeEsi; ask: Ask; calls: number[][] } {
  const clock = new FakeClock(NOW);
  const esi = new FakeEsi(clock, { latencyMs: 0 });
  const assets = Array.from({ length: owned }, (_, i) => ({ item_id: 100 + i, type_id: T.mammoth, quantity: 1, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: true }));
  esi.account(5, { scopes: [SCOPE_ASSETS], assets });
  esi.names(5, names);
  const calls: number[][] = [];
  const ask: Ask = (ids) => { calls.push(ids); return esi.lookup({ kind: 'character_asset_names', characterId: 5, ids }); };
  return { esi, ask, calls };
}

test('a clean batch is one call; names come back normalised, empty and type-equal names NULL', async () => {
  const { ask, calls } = world(4, { 100: 'Hauler 1', 101: 'Mammoth', 102: 'Pit Stop', 103: '' });
  const typeName = () => 'Mammoth';
  const got = await resolveNames([100, 101, 102, 103], ask, typeName);
  assert.equal(calls.length, 1);
  assert.deepEqual([...got.entries()], [[100, 'Hauler 1'], [101, null], [102, 'Pit Stop'], [103, null]]);
});

test('an id missing from the answer gets NULL', async () => {
  const ask: Ask = async (ids) => ({ status: 200, body: ids.filter(i => i !== 7).map(item_id => ({ item_id, name: `n${item_id}` })) });
  const got = await resolveNames([5, 6, 7], ask, () => 'Rifter');
  assert.deepEqual([...got.entries()], [[5, 'n5'], [6, 'n6'], [7, null]]);
});

test('a 404 batch bisects and stores NULL for the bad id only, in at most 2 log n + 1 calls', async () => {
  const names = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [100 + i, `Ship ${i}`]));
  const { ask, calls } = world(8, names);
  const ids = [100, 101, 102, 103, 104, 105, 106, 999999]; // 999999 is not owned: the whole batch answers 404
  const got = await resolveNames(ids, ask, () => 'Mammoth');
  assert.equal(got.size, 8);
  for (let i = 0; i < 7; i++) assert.equal(got.get(100 + i), `Ship ${i}`);
  assert.equal(got.get(999999), null);
  assert.ok(calls.length <= 7, `calls ${calls.length}`);
  assert.deepEqual(calls[0], ids);
  assert.ok(calls.every(c => c.length >= 1));
});

test('a rejection propagates, and so does a 5xx', async () => {
  const boom: Ask = async () => { throw Object.assign(new Error('unavailable'), { code: 'unavailable' }); };
  await assert.rejects(resolveNames([1, 2], boom, () => 'x'), { code: 'unavailable' });
  const e503: Ask = async () => ({ status: 503, body: {} });
  await assert.rejects(resolveNames([1, 2], e503, () => 'x'), { status: 503 });
});
