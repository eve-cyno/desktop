// Compare logic (src/logic/compare.ts).
//
//
// ASSUMED API (src/logic/compare.ts):
//   type StatKey = 'dps' | 'volley' | 'ehp' | 'capacitor' | 'speed' | 'lockRange' | 'alignTime' | 'signatureRadius' | 'cpuUsed' | 'pgUsed' | 'calibrationUsed'
//                | 'droneBandwidthUsed' | 'droneBayUsed' | 'droneBandwidthCapacity' | 'droneBayCapacity' | 'turretsUsed' | 'launchersUsed' | 'highSlots' | 'midSlots' | 'lowSlots' | 'rigSlots'
//   DIRECTION: Record<StatKey, 'higher' | 'lower' | 'none'>            the direction table ("used" resources: lower; hardpoints and slots: none)
//   statsFromEvaluation(ev: Evaluation): Partial<Record<StatKey, number>>
//       reads the FAKE engine's stat shapes (src/engine/fake.ts): dps <- stats.dps.total, volley <- stats.volley, ehp <- stats.tank.ehp,
//       capacitor <- stats.capacitor.capacity, speed <- stats.navigation.speed, lockRange <- stats.targeting.lockRange, the *Used keys <- resources.*.used,
//       drone*Capacity <- resources.droneBandwidth/droneBay.capacity, turretsUsed/launchersUsed <- resources.turrets/launchers.used, *Slots <- resources.slots.<g>.used.
//       (The real engine's stat shapes are not published yet; the mapping is the one place that changes when they are.)
//   formatChange(abs: number, pct: number | null): string
//       "▲ +14 (+2.8 %)": arrow (▲ for a rise, ▼ for a fall), sign ("+" or U+2212 "−"), the value through formatNumber, the percentage with one decimal; pct null: no brackets; abs 0: "0".
//   changeOf(key: StatKey, reference: number, value: number): Change
//   Change = { abs: number; pct: number | null; arrow: '▲' | '▼' | ''; verdict: 'better' | 'worse' | 'same' | 'none'; word: string; text: string }
//       abs = value - reference; pct = abs / |reference| x 100 rounded to one decimal, null when reference is 0; word: "better", "worse", "–" (no direction) or "" (same).
//   buildCompare(cols: CompareInput[]): CompareTable          cols.length 2 to 4; cols[0] is the reference
//   CompareInput = { id: string; name: string; valid: boolean; stats: Partial<Record<StatKey, number>> }
//   CompareTable = { columns: Array<{ id: string; name: string; reference: boolean; invalidTag: string | null }>;
//                    rows: Array<{ key: StatKey; direction: 'higher' | 'lower' | 'none'; cells: Array<{ value: number | null; change: Change | null }>; delta: Change | null; range: number | null }>;
//                    extra: { kind: 'delta' | 'range'; head: string; hint: string }; }
//       two columns: extra "Δ B − A" ("vs the first column"), row.delta = change of the second against the first, cells carry no change;
//       three or four: extra "Range" ("highest − lowest"), cells[1..] carry the change against cols[0], row.range = max - min over the non-null values, row.delta null.
//       Only keys that at least one column has appear as rows, in DIRECTION's key order. A column that does not fit has invalidTag "Does not fit".
//   compareHeader(skillLabel: string): string
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../src/engine/fake.js';
import { typeByName } from '../src/engine/faketypes.js';
import type { EngineFit } from '../src/engine/types.js';
import { t } from '../src/logic/strings.js';
import { DIRECTION, buildCompare, changeOf, compareHeader, formatChange, statsFromEvaluation, type CompareInput, type StatKey } from '../src/logic/compare.js';

const col = (id: string, stats: Partial<Record<StatKey, number>>, valid = true): CompareInput => ({ id, name: `Fit ${id}`, valid, stats });
const rowOf = (tbl: ReturnType<typeof buildCompare>, key: StatKey) => tbl.rows.find((r) => r.key === key)!;

describe('direction table (18.6)', () => {
  test('higher is better for damage, tank, capacitor, speed and range; lower for align, signature and resources used; none for hardpoints and slots', () => {
    const higher: StatKey[] = ['dps', 'volley', 'ehp', 'capacitor', 'speed', 'lockRange', 'droneBandwidthCapacity', 'droneBayCapacity'];
    const lower: StatKey[] = ['alignTime', 'signatureRadius', 'cpuUsed', 'pgUsed', 'calibrationUsed', 'droneBandwidthUsed', 'droneBayUsed'];
    const none: StatKey[] = ['turretsUsed', 'launchersUsed', 'highSlots', 'midSlots', 'lowSlots', 'rigSlots'];
    for (const k of higher) assert.equal(DIRECTION[k], 'higher', k);
    for (const k of lower) assert.equal(DIRECTION[k], 'lower', k);
    for (const k of none) assert.equal(DIRECTION[k], 'none', k);
  });
});

describe('a change: arrow, sign, value, percentage, word', () => {
  test('formatChange follows the spec example', () => {
    assert.equal(formatChange(14, 2.8), '▲ +14 (+2.8 %)');
    assert.equal(formatChange(-14, -2.8), '▼ −14 (−2.8 %)');
    assert.equal(formatChange(1234.5, null), '▲ +1,234.5');
    assert.equal(formatChange(0, 0), '0');
  });

  test('higher is better: a rise is better, a fall is worse', () => {
    const up = changeOf('dps', 500, 514);
    assert.deepEqual(up, { abs: 14, pct: 2.8, arrow: '▲', verdict: 'better', word: t('fm.cp.better'), text: '▲ +14 (+2.8 %)' });
    const down = changeOf('dps', 500, 450);
    assert.equal(down.arrow, '▼'); assert.equal(down.verdict, 'worse'); assert.equal(down.word, 'worse'); assert.equal(down.text, '▼ −50 (−10.0 %)');
  });

  test('lower is better: more CPU used is worse although the arrow points up, less is better', () => {
    const more = changeOf('cpuUsed', 400, 420);
    assert.equal(more.arrow, '▲'); assert.equal(more.verdict, 'worse'); assert.equal(more.word, 'worse');
    const less = changeOf('alignTime', 6, 5.5);
    assert.equal(less.arrow, '▼'); assert.equal(less.verdict, 'better'); assert.equal(less.word, 'better');
  });

  test('no direction: the arrow and number show, the word is the dash', () => {
    const c = changeOf('turretsUsed', 3, 4);
    assert.equal(c.verdict, 'none'); assert.equal(c.word, t('fm.cp.noDirection')); assert.equal(c.arrow, '▲'); assert.equal(c.text, '▲ +1 (+33.3 %)');
  });

  test('M: a percentage above 999 carries a thousands separator, like every other figure', () => {
    assert.equal(changeOf('dps', 100, 39265.2).text, '▲ +39,165.2 (+39,165.2 %)');
    assert.equal(changeOf('dps', 39265.2, 100).text, '▼ −39,165.2 (−99.7 %)');
  });

  test('no change is "same" with no arrow and no word; a zero reference has no percentage', () => {
    assert.deepEqual(changeOf('dps', 500, 500), { abs: 0, pct: 0, arrow: '', verdict: 'same', word: '', text: '0' });
    const z = changeOf('dps', 0, 40);
    assert.equal(z.pct, null); assert.equal(z.text, '▲ +40');
  });
});

describe('column rule', () => {
  test('two fits: the first is the reference; a last column "Δ B − A" carries the change; the cells carry none', () => {
    const tbl = buildCompare([col('a', { dps: 500, cpuUsed: 400 }), col('b', { dps: 514, cpuUsed: 380 })]);
    assert.deepEqual(tbl.columns.map((c) => [c.id, c.reference, c.invalidTag]), [['a', true, null], ['b', false, null]]);
    assert.deepEqual(tbl.extra, { kind: 'delta', head: 'Δ B − A', hint: 'vs the first column' });
    const dps = rowOf(tbl, 'dps');
    assert.deepEqual(dps.cells, [{ value: 500, change: null }, { value: 514, change: null }]);
    assert.equal(dps.delta!.text, '▲ +14 (+2.8 %)'); assert.equal(dps.delta!.word, 'better');
    assert.equal(dps.range, null);
    assert.equal(rowOf(tbl, 'cpuUsed').delta!.word, 'better', 'less CPU used is better');
  });

  test('three fits: each other column shows its change against the first pick, and "Range" gives the spread without a direction', () => {
    const tbl = buildCompare([col('a', { dps: 500 }), col('b', { dps: 450 }), col('c', { dps: 540 })]);
    assert.deepEqual(tbl.extra, { kind: 'range', head: 'Range', hint: 'highest − lowest' });
    const dps = rowOf(tbl, 'dps');
    assert.equal(dps.cells[0]!.change, null, 'the reference has no change against itself');
    assert.equal(dps.cells[1]!.change!.text, '▼ −50 (−10.0 %)'); assert.equal(dps.cells[1]!.change!.verdict, 'worse');
    assert.equal(dps.cells[2]!.change!.text, '▲ +40 (+8.0 %)'); assert.equal(dps.cells[2]!.change!.verdict, 'better');
    assert.equal(dps.range, 90); assert.equal(dps.delta, null);
  });

  test('four fits: three changes against the first pick, range over all four', () => {
    const tbl = buildCompare([col('a', { ehp: 10000 }), col('b', { ehp: 12000 }), col('c', { ehp: 9000 }), col('d', { ehp: 10000 })]);
    const r = rowOf(tbl, 'ehp');
    assert.deepEqual(r.cells.map((c) => c.change?.verdict ?? null), [null, 'better', 'worse', 'same']);
    assert.equal(r.range, 3000);
  });

  test('the first pick is the reference even when it is the worst; order is kept', () => {
    const tbl = buildCompare([col('z', { dps: 100 }), col('y', { dps: 900 }), col('x', { dps: 500 })]);
    assert.deepEqual(tbl.columns.map((c) => c.id), ['z', 'y', 'x']);
    assert.equal(rowOf(tbl, 'dps').cells[1]!.change!.verdict, 'better');
  });

  test('a fit that does not fit carries the tag "Does not fit" (CP-4); its numbers still show', () => {
    const tbl = buildCompare([col('a', { dps: 1 }), col('b', { dps: 2 }, false)]);
    assert.equal(tbl.columns[1]!.invalidTag, 'Does not fit'); assert.equal(tbl.columns[0]!.invalidTag, null);
    assert.equal(rowOf(tbl, 'dps').cells[1]!.value, 2);
  });

  test('a stat only some columns have: the missing value is null and has no change; rows with no value anywhere are absent', () => {
    const tbl = buildCompare([col('a', { dps: 500 }), col('b', {}), col('c', { dps: 520 })]);
    const r = rowOf(tbl, 'dps');
    assert.equal(r.cells[1]!.value, null); assert.equal(r.cells[1]!.change, null); assert.equal(r.range, 20);
    assert.equal(tbl.rows.some((x) => x.key === 'ehp'), false);
  });

  test('rows follow the key order of the direction table', () => {
    const keys = Object.keys(DIRECTION);
    const tbl = buildCompare([col('a', { pgUsed: 1, dps: 1, ehp: 1 }), col('b', { pgUsed: 2, dps: 2, ehp: 2 })]);
    const order = tbl.rows.map((r) => keys.indexOf(r.key));
    assert.deepEqual(order, [...order].sort((p, q) => p - q));
  });

  test('CP-3 header', () => assert.equal(compareHeader('All skills V'), 'All columns: All skills V'));
});

describe('statsFromEvaluation reads an engine evaluation', () => {
  test('the fake engine\'s numbers land under the right keys, resources by used part', async () => {
    const engine = createFakeEngine();
    const id = (n: string) => typeByName(n)!.typeId;
    const fit: EngineFit = {
      hullTypeId: id('Rifter'),
      modules: [
        { group: 'high', index: 0, typeId: id('200mm AutoCannon II'), state: 'online' }, { group: 'high', index: 1, typeId: id('200mm AutoCannon II'), state: 'online' },
        { group: 'mid', index: 0, typeId: id('1MN Afterburner II'), state: 'online' }, { group: 'low', index: 0, typeId: id('Damage Control II'), state: 'online' },
      ],
      drones: [], cargo: [], implants: [],
    };
    const ev = await engine.evaluate(fit, { kind: 'allV' });
    const s = statsFromEvaluation(ev);
    const dps = ev.stats.dps as { total: number }; const tank = ev.stats.tank as { ehp: number }; const nav = ev.stats.navigation as { speed: number };
    assert.equal(s.dps, dps.total); assert.equal(s.ehp, tank.ehp); assert.equal(s.speed, nav.speed); assert.equal(s.volley, ev.stats.volley);
    assert.equal(s.cpuUsed, ev.resources.cpu.used); assert.equal(s.pgUsed, ev.resources.pg.used); assert.equal(s.calibrationUsed, ev.resources.calibration.used);
    assert.equal(s.turretsUsed, 2); assert.equal(s.highSlots, 2); assert.equal(s.midSlots, 1); assert.equal(s.lowSlots, 1);
    assert.ok(s.dps! > 0);
  });
});

// The price row (board-prices). Lower is better; compact ISK with a real minus; the full value goes in a title (compare-view).
describe('price row', () => {
  test('lower is better; the change is compact ISK with U+2212, a percentage, no thousands of ISK spelled out', () => {
    const c = changeOf('price', 412_600_000, 389_200_000);
    assert.equal(c.verdict, 'better');
    assert.equal(c.text, '▼ −23.4 M (−5.7 %)');
    const up = changeOf('price', 389_200_000, 412_600_000);
    assert.equal(up.verdict, 'worse');
    assert.equal(up.text, '▲ +23.4 M (+6.0 %)');
    assert.equal(changeOf('price', 5, 5).text, '0');
  });
  test('buildCompare: a Price row when a column has a price; a column without one has no value and no change', () => {
    const cols = [
      { id: 'a', name: 'A', valid: true, stats: { ehp: 1, price: 412_600_000 } }, { id: 'b', name: 'B', valid: true, stats: { ehp: 2 } },
    ];
    const row = buildCompare(cols).rows.find((r) => r.key === 'price')!;
    assert.deepEqual(row.cells.map((x) => x.value), [412_600_000, null]);
    assert.equal(row.delta, null);
    assert.equal(buildCompare([{ ...cols[0]!, stats: { ehp: 1 } }, cols[1]!]).rows.some((r) => r.key === 'price'), false, 'no price anywhere: no row');
  });
});
