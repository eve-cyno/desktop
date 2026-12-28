import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeData } from './fakes/data.js';
import { typesPackBytes, universePackBytes, STATION_IDS, CONTAINER_GROUPS } from './fixtures/packs.js';
import { generate, handFixture } from './fixtures/assets.js';

const dec = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));

test('sde.types pack parses in the A2 format 1 columnar shape', async () => {
  const p = await new FakeData().getPack({ id: 'sde.types' });
  assert.equal(p.id, 'sde.types');
  assert.equal(p.version, 'test');
  const j = dec(p.bytes);
  assert.equal(j.format, 1);
  assert.equal(j.id, 'sde.types');
  assert.deepEqual(j.categories, [[6, 'Ship'], [2, 'Celestial'], [4, 'Material'], [7, 'Module'], [9, 'Blueprint']]);
  assert.deepEqual(Object.keys(j.groups), ['id', 'name', 'category']);
  assert.deepEqual(Object.keys(j.types), ['id', 'name', 'group', 'volume', 'packaged', 'market']);
  assert.deepEqual(Object.keys(j.stations), ['id', 'name', 'system']);
  for (const k of ['id', 'name', 'group', 'volume', 'packaged', 'market']) assert.equal(j.types[k].length, j.types.id.length, k);
  for (const k of ['id', 'name', 'category']) assert.equal(j.groups[k].length, j.groups.id.length, k);
  for (const k of ['id', 'name', 'system']) assert.equal(j.stations[k].length, j.stations.id.length, k);
  const cats = new Set(j.categories.map((c: number[]) => c[0]));
  for (const c of j.groups.category) assert.ok(cats.has(c));
  const groups = new Set(j.groups.id);
  for (const g of j.types.group) assert.ok(groups.has(g));
  assert.ok(j.types.market.includes(null) && j.types.volume.every((v: unknown) => v === null || typeof v === 'number'));
  assert.ok(j.types.packaged.some((v: unknown) => v === null) || j.types.packaged.length > 0);
});

test('container groups are sorted group ids that exist, and are not ships', () => {
  const j = dec(typesPackBytes());
  assert.deepEqual(j.containerGroups, [12, 340, 448]);
  assert.deepEqual(CONTAINER_GROUPS, [12, 340, 448]);
  assert.deepEqual([...j.containerGroups].sort((a: number, b: number) => a - b), j.containerGroups);
  for (const g of j.containerGroups) {
    const i = j.groups.id.indexOf(g);
    assert.ok(i >= 0);
    assert.notEqual(j.groups.category[i], 6);
  }
});

test('stations carry the generator stations; universe pack has 3 regions and 8 systems', () => {
  const j = dec(typesPackBytes());
  assert.equal(STATION_IDS.length, 40);
  for (const s of STATION_IDS) assert.ok(j.stations.id.includes(s));
  const u = dec(universePackBytes());
  assert.equal(u.format, 1);
  assert.equal(u.regions.length, 3);
  assert.equal(u.systems.id.length, 8);
  assert.ok(Array.isArray(u.gates));
});

test('options drop a type from the pack; removed pack rejects unavailable', async () => {
  const d = new FakeData({ dropTypes: [652] });
  const j = dec((await d.getPack({ id: 'sde.types' })).bytes);
  assert.ok(!j.types.id.includes(652));
  d.remove('sde.universe');
  await assert.rejects(d.getPack({ id: 'sde.universe' }), (e: { code: string }) => e.code === 'unavailable');
  assert.ok((await d.getPack({ id: 'sde.types' })).bytes.length > 0);
});

test('generate is deterministic for a seed and differs across seeds', () => {
  const a = generate(2000, 7), b = generate(2000, 7), c = generate(2000, 8);
  assert.equal(a.length, 2000);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(new Set(a.map(r => r.item_id)).size, 2000);
});

test('generate has a realistic shape: mostly hangar stacks, parents before children, depth at most 4', () => {
  const rows = generate(20000, 7);
  const byId = new Map(rows.map(r => [r.item_id, r]));
  const hangar = rows.filter(r => r.location_type === 'station' && r.location_flag === 'Hangar').length;
  assert.ok(hangar / rows.length > 0.5 && hangar / rows.length < 0.9, `hangar share ${hangar / rows.length}`);
  assert.ok(new Set(rows.filter(r => r.location_type === 'station').map(r => r.location_id)).size <= 40);
  let maxDepth = 0;
  for (const r of rows) {
    let d = 0, cur = r;
    while (cur.location_type === 'item') { const p = byId.get(cur.location_id); assert.ok(p, 'parent present'); cur = p; d++; assert.ok(d < 10); }
    maxDepth = Math.max(maxDepth, d);
  }
  assert.ok(maxDepth >= 2 && maxDepth <= 4, `depth ${maxDepth}`);
  const ships = rows.filter(r => r.is_singleton && r.location_type === 'station' && rows.some(x => x.location_id === r.item_id));
  assert.ok(ships.length > 0);
});

test('hand fixture: A fits two pages of 20, B is 64 pages, C is empty, and the edge cases are present', () => {
  const f = handFixture(20);
  assert.ok(f.A.length > 20 && f.A.length <= 40, `A ${f.A.length}`);
  assert.equal(Math.ceil(f.B.length / 20), 64);
  assert.equal(f.C.length, 0);
  const ids = new Set(f.A.map(r => r.item_id));
  assert.equal(ids.size, f.A.length);
  assert.ok(f.A.some(r => r.location_flag === 'AssetSafety'));
  assert.ok(f.A.some(r => r.is_blueprint_copy));
  assert.ok(f.A.some(r => r.location_type === 'solar_system'));
  assert.ok(f.A.some(r => r.location_type === 'item' && !ids.has(r.location_id)), 'structure root');
  assert.ok(f.A.some(r => r.location_flag === 'MedSlot1'));
  assert.ok(f.A.some(r => r.type_id === f.missingTypeId));
  const j = dec(typesPackBytes());
  assert.ok(!j.types.id.includes(f.missingTypeId));
  // the cycle: two rows pointing at each other
  const cyc = f.A.filter(r => r.location_type === 'item' && f.A.find(p => p.item_id === r.location_id)?.location_id === r.item_id);
  assert.equal(cyc.length, 2);
  // a chain 18 deep
  const byId = new Map(f.A.map(r => [r.item_id, r]));
  let deepest = 0;
  for (const r of f.A) { let d = 0, cur = r; const seen = new Set<number>(); while (cur.location_type === 'item' && byId.has(cur.location_id) && !seen.has(cur.item_id)) { seen.add(cur.item_id); cur = byId.get(cur.location_id)!; d++; } deepest = Math.max(deepest, d); }
  assert.ok(deepest >= 18, `deepest ${deepest}`);
});
