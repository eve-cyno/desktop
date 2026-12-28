// The fitted-ship sections (logic/shipview.ts) and the children query (store/queries-ship.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHIP_SECTIONS, shipSections, type ShipChild } from '../src/logic/shipview.js';
import { shipChildOfRow, shipChildrenQuery } from '../src/store/queries-ship.js';
import { FITTED_FLAG } from '../src/logic/stockpile.js';
import type { PriceCtx } from '../src/logic/worth.js';
import type { TypesPack } from '../src/logic/typespack.js';

const BLASTER = 3001, CHARGE = 3002, AB = 3003, PASTE = 3004, DRONE = 3005, OZONE = 3006, RIG = 3007, SUB = 3008;
const pack = { type: (id: number) => ({ id, category: id === CHARGE || id === PASTE ? 8 : 7 }) } as unknown as TypesPack;
const AVG = new Map<number, { average: number | null; adjusted: number | null }>([
  [BLASTER, { average: 1_000_000, adjusted: null }], [CHARGE, { average: 100, adjusted: null }], [AB, { average: 500_000, adjusted: null }],
  [RIG, { average: 200_000, adjusted: null }], [SUB, { average: null, adjusted: null }],
]);
const price: PriceCtx = { book: { fetchedAt: 0 }, prices: AVG, custom: () => undefined, now: 1000, staleHours: 6 };
const c = (typeId: number, quantity: number, flag: string): ShipChild => ({ typeId, quantity, flag, isCopy: false });

const cruiser: ShipChild[] = [
  c(BLASTER, 1, 'HiSlot0'), c(BLASTER, 1, 'HiSlot1'), c(BLASTER, 1, 'HiSlot2'), c(CHARGE, 360, 'HiSlot0'),
  c(AB, 1, 'MedSlot0'), c(RIG, 2, 'RigSlot0'), c(SUB, 1, 'SubSystemSlot0'),
  c(DRONE, 5, 'DroneBay'), c(PASTE, 100, 'Cargo'), c(OZONE, 20000, 'FleetHangar'), c(OZONE, 10, 'SpecializedFuelBay'),
];

test('SHIP_SECTIONS: the board order', () => {
  assert.deepEqual([...SHIP_SECTIONS], ['High slots', 'Mid slots', 'Low slots', 'Rig slots', 'Subsystems', 'Drone bay', 'Fighter bay', 'Cargo', 'Other holds']);
});

test('shipSections: three blasters are one line of 3; a charge sits in its slot section but is not a module', () => {
  const v = shipSections(cruiser, pack, price);
  const hi = v.sections.find((s) => s.title === 'High slots')!;
  assert.deepEqual(hi.lines, [{ typeId: BLASTER, quantity: 3, variant: 'icon' }, { typeId: CHARGE, quantity: 360, variant: 'icon' }]);
  // 3 blasters + 1 afterburner + 2 rigs + 1 subsystem; the charge and the cargo are not modules
  assert.equal(v.modules, 7);
  assert.equal(v.isk, 3_000_000 + 500_000 + 400_000);
  assert.equal(v.unpriced, 1);
});

test('shipSections: empty sections are not drawn and the order is the board order', () => {
  const v = shipSections(cruiser, pack, price);
  assert.deepEqual(v.sections.map((s) => s.title), ['High slots', 'Mid slots', 'Rig slots', 'Subsystems', 'Drone bay', 'Cargo', 'Other holds']);
  assert.deepEqual(shipSections([], pack, price).sections, []);
});

test('shipSections: FleetHangar and any other flag go to Other holds with their 7.5 label, one line per type and label', () => {
  const other = shipSections(cruiser, pack, price).sections.find((s) => s.title === 'Other holds')!;
  assert.deepEqual(other.lines, [
    { typeId: OZONE, quantity: 20000, flagLabel: 'Fleet hangar', variant: 'icon' }, { typeId: OZONE, quantity: 10, flagLabel: 'Specialized fuel bay', variant: 'icon' },
  ]);
});

test('shipSections: cargo and bays count toward no module, no ISK and no unpriced', () => {
  const v = shipSections([c(PASTE, 5, 'Cargo'), c(DRONE, 5, 'DroneBay')], pack, price);
  assert.equal(v.modules, 0);
  assert.equal(v.isk, 0);
  assert.equal(v.unpriced, 0);
});

test('shipSections: no price book yet means every module is unpriced', () => {
  const v = shipSections(cruiser, pack, { ...price, book: null });
  assert.equal(v.unpriced, 7);
  assert.equal(v.isk, 0);
});

test('slot sections use the same flags as FITTED_FLAG', () => {
  for (const f of ['HiSlot0', 'MedSlot7', 'LoSlot3', 'RigSlot2', 'SubSystemSlot4']) {
    assert.ok(FITTED_FLAG.test(f));
    const v = shipSections([c(AB, 1, f)], pack, price);
    assert.equal(v.modules, 1, f);
    assert.notEqual(v.sections[0]!.title, 'Other holds', f);
  }
  assert.equal(shipSections([c(AB, 1, 'Hangar')], pack, price).modules, 0);
});

test('shipChildrenQuery: direct children of one item by the asset_parent columns, and the row mapper', () => {
  const q = shipChildrenQuery(9001, 4, 777);
  assert.equal(q.name, 'ship.children');
  assert.deepEqual(q.params, [9001, 4, 777]);
  assert.match(q.sql, /holder_id = \?2 AND parent_item_id = \?3/);
  assert.match(q.sql, /owner_char_id = \?1/);
  assert.deepEqual(shipChildOfRow([55, BLASTER, 3, 'HiSlot0', 0]), { typeId: BLASTER, quantity: 3, flag: 'HiSlot0', isCopy: false });
  assert.equal(shipChildOfRow([55, BLASTER, 1, 'Cargo', 1]).isCopy, true);
});
