// Decoders of sde.types and sde.universe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeTypes, SHIP_CATEGORY } from '../src/logic/typespack.js';
import { decodeUniverse } from '../src/logic/universepack.js';
import { T, STATION_IDS, MANUFACTURING, MATERIALS, PORTIONS, TYPES, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const mutate = (bytes: Uint8Array, f: (p: any) => void) => { const p = JSON.parse(new TextDecoder().decode(bytes)); f(p); return enc(p); };

test('types: lookup joins group and category', () => {
  const p = decodeTypes(typesPackBytes({ version: 'v9' }));
  assert.equal(p.version, 'v9');
  assert.equal(p.typeCount, TYPES.length);
  const d = p.type(T.drake)!;
  assert.deepEqual(d, { id: T.drake, name: 'Drake', group: 419, groupName: 'Combat Battlecruiser', category: 6, categoryName: 'Ship', volume: 252000, packaged: 15000, market: 3 });
  assert.equal(p.type(T.drakeBpc)!.market, null);
  assert.equal(p.type(T.tritanium)!.packaged, null);
});

test('types: a type in no pack shows Unknown type <id>', () => {
  const p = decodeTypes(typesPackBytes({ dropTypes: [T.rifter] }));
  assert.equal(p.type(T.rifter), undefined);
  assert.equal(p.typeName(T.rifter), 'Unknown type 587');
  assert.equal(p.typeName(T.missing), 'Unknown type 999999');
  assert.equal(p.typeName(T.mammoth), 'Mammoth');
});

test('types: ships are category 6, containers by container group', () => {
  assert.equal(SHIP_CATEGORY, 6);
  const p = decodeTypes(typesPackBytes());
  for (const id of [T.rifter, T.mammoth, T.drake]) assert.equal(p.isShip(id), true, String(id));
  for (const id of [T.tritanium, T.cargoContainer, T.drakeBpc, T.missing]) assert.equal(p.isShip(id), false, String(id));
  for (const id of [T.cargoContainer, T.secureContainer, T.auditContainer]) assert.equal(p.isContainer(id), true, String(id));
  for (const id of [T.rifter, T.tritanium, T.missing]) assert.equal(p.isContainer(id), false, String(id));
  assert.deepEqual([...p.shipOrContainerIds()].sort((a, b) => a - b), [T.mammoth, T.rifter, T.cargoContainer, T.secureContainer, T.auditContainer, T.drake].sort((a, b) => a - b));
});

test('types: unit volume uses packaged volume for stacks when present', () => {
  const p = decodeTypes(typesPackBytes());
  assert.equal(p.unitVolume(T.rifter, true), 27289);
  assert.equal(p.unitVolume(T.rifter, false), 2500);
  assert.equal(p.unitVolume(T.tritanium, false), 0.01);
  assert.equal(p.unitVolume(T.missing, true), null);
});

test('types: stations', () => {
  const p = decodeTypes(typesPackBytes());
  assert.equal(p.stationCount, STATION_IDS.length);
  assert.deepEqual(p.station(60003760), { name: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', systemId: 30000142 });
  assert.equal(p.station(1), undefined);
});

test('types: manufacturing quantities by blueprint and by product', () => {
  const p = decodeTypes(typesPackBytes());
  assert.deepEqual(p.manufacturingOf(1001), { productTypeId: 34, quantity: 100 });
  assert.deepEqual(p.manufacturingOf(1004), { productTypeId: 3296, quantity: 5 });
  assert.equal(p.manufacturingOf(999), undefined);
  assert.deepEqual(p.manufacturingFor([34, 3296, 24698, 12345]), { 1001: [34, 100], 1005: [34, 5], 1004: [3296, 5], 1003: [24698, 1] });
  assert.deepEqual(p.manufacturingFor([34]), { 1001: [34, 100], 1005: [34, 5] }, 'review G10 L-2: every blueprint of a product');
  assert.deepEqual(p.manufacturingFor([]), {});
  assert.equal(MANUFACTURING.length, 5);
});

test('types: a pack without the manufacturing key still decodes and knows no blueprint', () => {
  const p = decodeTypes(typesPackBytes({ manufacturing: null }));
  assert.equal(p.manufacturingOf(1001), undefined);
  assert.deepEqual(p.manufacturingFor([34]), {});
});

test('types: reprocessing materials by type and portion sizes', () => {
  const p = decodeTypes(typesPackBytes());
  assert.deepEqual(p.materialsOf(T.rifter), [{ materialTypeId: 34, quantity: 1000 }, { materialTypeId: 35, quantity: 200 }]);
  assert.deepEqual(p.materialsOf(T.mammoth), [{ materialTypeId: 34, quantity: 300 }]);
  assert.equal(p.materialsOf(T.drake), undefined, 'a type with no rows is not reprocessable');
  p.materialsOf(T.rifter)![0]!.quantity = 1; p.materialsOf(T.rifter)!.pop();
  assert.deepEqual(p.materialsOf(T.rifter), [{ materialTypeId: 34, quantity: 1000 }, { materialTypeId: 35, quantity: 200 }], 'a caller mutating the result does not change the next call');
  assert.equal(p.portionOf(T.tritanium), 100);
  assert.equal(p.portionOf(T.rifter), 5);
  assert.equal(p.portionOf(T.drake), 1, 'the pack lists sizes above 1 only; the rest read as 1');
  assert.equal(MATERIALS.length, 3); assert.equal(PORTIONS.length, 2);
});

test('types: isMaterial is true for the ids in the `material` column (Tritanium, Pyerite), false for a reprocessed type, a type with no row and an unknown id', () => {
  const p = decodeTypes(typesPackBytes());
  assert.equal(p.isMaterial(34), true);
  assert.equal(p.isMaterial(35), true);
  assert.equal(p.isMaterial(T.rifter), false, 'a ship is reprocessed, not an output');
  assert.equal(p.isMaterial(T.drake), false);
  assert.equal(p.isMaterial(999_999), false);
  assert.equal(decodeTypes(typesPackBytes({ materials: null })).isMaterial(34), false, 'a pack from before the materials key knows none');
});

test('types: a pack without materials and portion still decodes; unknown keys are ignored', () => {
  const old = decodeTypes(typesPackBytes({ materials: null, portion: null }));
  assert.equal(old.materialsOf(T.rifter), undefined);
  assert.equal(old.portionOf(T.tritanium), 1);
  assert.equal(old.typeCount, TYPES.length);
  const newer = decodeTypes(typesPackBytes({ extra: { future: { a: [1] }, other: 7 } }));
  assert.equal(newer.typeCount, TYPES.length);
  assert.equal(newer.portionOf(T.tritanium), 100);
});

test('types: format errors throw "pack format"', () => {
  const ok = typesPackBytes();
  const bad: Uint8Array[] = [
    new TextEncoder().encode('not json'),
    enc({ format: 2 }),
    mutate(ok, p => { p.format = 2; }),
    mutate(ok, p => { p.manufacturing = null; }), // null is not "no key"
    mutate(ok, p => { p.types.name.pop(); }),
    mutate(ok, p => { p.types.id[0] = 'x'; }),
    mutate(ok, p => { delete p.stations; }),
    mutate(ok, p => { p.containerGroups = 'x'; }),
    mutate(ok, p => { p.categories = [[2, 'Celestial']]; }),
    mutate(ok, p => { p.manufacturing.quantity.pop(); }),
    mutate(ok, p => { p.manufacturing.quantity[0] = 0; }),
    mutate(ok, p => { p.manufacturing = 'x'; }),
    mutate(ok, p => { p.materials = null; }),
    mutate(ok, p => { p.materials.quantity.pop(); }),
    mutate(ok, p => { p.materials.quantity[0] = 0; }),
    mutate(ok, p => { p.portion = null; }),
    mutate(ok, p => { p.portion.size.pop(); }),
    mutate(ok, p => { p.portion.size[0] = 1; }),
    mutate(ok, p => { p.categories = [[6, 'Not a ship']]; }),
  ];
  for (const b of bad) assert.throws(() => decodeTypes(b), /pack format/);
});

test('universe: systems and regions', () => {
  const u = decodeUniverse(universePackBytes(), 'u1');
  assert.equal(u.version, 'u1');
  assert.deepEqual(u.system(30000142), { name: 'Jita', regionId: 10000002 });
  assert.equal(u.system(1), undefined);
  assert.equal(u.regionName(10000002), 'The Forge');
  assert.equal(u.regionName(1), undefined);
  assert.equal(u.systemCount, 8);
  assert.deepEqual(u.systemByName('jita'), { id: 30000142, name: 'Jita', regionId: 10000002 });
  assert.equal(u.systemByName('Nowhere'), undefined);
});

test('universe: format errors throw "pack format"', () => {
  const ok = universePackBytes();
  const bad: Uint8Array[] = [
    new TextEncoder().encode('{'),
    mutate(ok, p => { p.format = 2; }),
    mutate(ok, p => { p.systems.name.pop(); }),
    mutate(ok, p => { p.regions = 'x'; }),
    mutate(ok, p => { p.regions = [[1]]; }),
    mutate(ok, p => { p.systems = null; }),
  ];
  for (const b of bad) assert.throws(() => decodeUniverse(b, 'x'), /pack format/);
});
