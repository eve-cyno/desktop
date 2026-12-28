import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundled } from './bundled.js';
import { within } from '../src/logic/distance.js';
import { secBand, type Band } from '../src/logic/camps.js';
import type { GateRow, GatesNow, HourSystem, SystemsHour } from '../src/logic/datasets.js';
import { AREA_IDS_MAX, AREA_ITEMS_MAX, DEFAULT_SORT, ROAM_LEGEND, firstDir, hourCollected, parseBands, parseJumps, parseJumpsPref, parseSortPref, roamAreas, roamTargets, sortRoam, type RoamRow, type SortKey } from '../src/logic/roam.js';

const u = bundled();
const idx = (n: string): number => u.byName.get(n.toLowerCase())!;
const START = idx('Khabi');
const ALL: Band[] = ['high', 'low', 'null'];
const near = within(u, [START], 1_000_000);
const at = (n: number): number[] => [...near].filter(([, d]) => d === n).map(([i]) => u.ids[i]).sort((a, b) => a - b);
const [A, D] = at(1), [B] = at(2), [C] = at(3);

const hour = (systems: HourSystem[], collected = { jumps: true, kills: true }): SystemsHour => ({
  format: 'intel-systems-hour', version: 1, generated_at: '2026-11-14T12:00:00Z', credit: 'Fenris Creations game data (ESI)', hour_start: '2026-11-14T10:00:00Z', collected, systems,
});
const hs = (system_id: number, npc_kills: number, ship_kills: number, pod_kills: number, jumps: number): HourSystem => ({ system_id, npc_kills, ship_kills, pod_kills, jumps });
const gate = (system_id: number, state: string): GateRow => ({
  system_id, to_system_id: 1, state: state as GateRow['state'], ship_kills_60m: 3, ship_kills_120m: 3, pod_kills_60m: 0, pod_kills_120m: 0, structure_kills_60m: 0,
  first_kill: '2026-11-14T11:30:00Z', last_kill: '2026-11-14T11:50:00Z', groups: 1, attackers: [], no_alliance_kills: 0, dictor_hic: false, smartbomb: false, max_attackers: 3,
});
const gates = (rows: GateRow[] = []): GatesNow => ({
  format: 'intel-gates-now', version: 1, generated_at: '2026-11-14T12:00:00Z', window_s: 7200, radius_m: 150000, credit: 'x',
  feed: { newest_killmail_time: null, delay_p50_s: null, delay_p90_s: null, delay_samples: 0 }, gates: rows, systems: [],
});
const H = hour([hs(A, 100, 0, 0, 10), hs(B, 100, 1, 1, 0), hs(C, 50, 0, 0, 100), hs(D, 0, 5, 0, 3)]);

test('the fixture start has systems at 1, 2 and 3 jumps and all three bands within range', () => {
  assert.ok(A !== undefined && D !== undefined && B !== undefined && C !== undefined);
  const bands = new Set([...within(u, [START], 4).keys()].map(i => secBand(u.security[i])));
  assert.deepEqual([...bands].sort(), ['high', 'low', 'null']);
});

test('parseJumps accepts whole numbers of 1 or more and refuses everything else', () => {
  for (const [t, n] of [['1', 1], ['7', 7], ['500', 500], [' 12 ', 12], ['1e3', 1000]] as const) assert.equal(parseJumps(t), n, t);
  for (const t of ['', '   ', '0', '-3', '2.5', 'abc', 'NaN', 'Infinity', '1e400']) assert.equal(parseJumps(t), null, JSON.stringify(t));
});

test('every system within the jumps is listed, zero-NPC systems too, no cut', () => {
  const r = roamTargets(u, START, 3, ALL, H, gates());
  const expected = [...within(u, [START], 3).keys()].length;
  assert.ok(expected > 10, 'a fixture where more than 10 systems qualify');
  assert.equal(r.length, expected);
  assert.ok(r.some(x => x.npc === 0), 'a system with no kills in the hour is listed with 0, 0, 0');
  assert.deepEqual(r.find(x => x.system === D), { system: D, name: r.find(x => x.system === D)!.name, away: 1, band: r.find(x => x.system === D)!.band, sec: r.find(x => x.system === D)!.sec, npc: 0, kills: 5, jumps: 3 });
  assert.deepEqual(r.find(x => x.system === B)!.kills, 2, 'ship kills plus pod kills');
});

test('a large jumps value lists every reachable system and stops', () => {
  const diameter = Math.max(...near.values());
  const all = roamTargets(u, START, 1_000_000, ALL, hour([]), gates());
  assert.equal(all.length, near.size);
  assert.deepEqual(roamTargets(u, START, diameter, ALL, hour([]), gates()).map(x => x.system), all.map(x => x.system), 'n = the diameter equals n = 1_000_000');
  assert.ok(roamTargets(u, START, diameter - 1, ALL, hour([]), gates()).length < all.length);
});

test('default order: NPC kills descending, then away, then id', () => {
  const r = roamTargets(u, START, 3, ALL, H, gates());
  assert.deepEqual(r.slice(0, 3).map(x => [x.system, x.npc, x.away]), [[A, 100, 1], [B, 100, 2], [C, 50, 3]]);
  const sorted = [...r].sort((x, y) => y.npc - x.npc || x.away - y.away || x.system - y.system);
  assert.deepEqual(r.map(x => x.system), sorted.map(x => x.system));
});

const rowsFor = (): RoamRow[] => {
  const systems = [...within(u, [START], 3).keys()].map(i => u.ids[i]);
  const h = hour(systems.map((s, k) => hs(s, (k * 7) % 5, k % 3, (k + 1) % 2, (k * 11) % 4)));
  return roamTargets(u, START, 3, ALL, h, gates());
};
const primary = (r: RoamRow, key: SortKey): number | string => (key === 'name' ? r.name : r[key]);
test('each key sorts in its first direction, a flip reverses it, ties fall back to the default order', () => {
  const rows = rowsFor();
  const def = (a: RoamRow, b: RoamRow): number => b.npc - a.npc || a.away - b.away || a.system - b.system;
  assert.deepEqual(['name', 'sec', 'away', 'npc', 'kills', 'jumps'].map(k => firstDir(k as SortKey)), ['asc', 'asc', 'asc', 'desc', 'desc', 'desc']);
  for (const key of ['name', 'sec', 'away', 'npc', 'kills', 'jumps'] as SortKey[]) {
    for (const dir of ['asc', 'desc'] as const) {
      const s = sortRoam(rows, key, dir);
      assert.equal(s.length, rows.length, key);
      for (let i = 1; i < s.length; i++) {
        const a = primary(s[i - 1], key), b = primary(s[i], key);
        const cmp = a < b ? -1 : a > b ? 1 : 0;
        assert.ok(dir === 'asc' ? cmp <= 0 : cmp >= 0, `${key} ${dir} at ${i}`);
        if (cmp === 0) assert.ok(def(s[i - 1], s[i]) <= 0, `${key} ${dir}: a tie falls back to the default order at ${i}`);
      }
    }
    const first = sortRoam(rows, key, firstDir(key)).map(x => x.system);
    const flipped = sortRoam(rows, key, firstDir(key) === 'asc' ? 'desc' : 'asc').map(x => x.system);
    assert.notDeepEqual(first, flipped, key);
  }
  assert.deepEqual(sortRoam(rows, 'npc', 'desc').map(x => x.system), rows.map(x => x.system), 'npc descending is the default order');
  assert.deepEqual(DEFAULT_SORT, { key: 'npc', dir: 'desc' });
  const names = sortRoam(rows, 'name', 'asc').map(x => x.name);
  assert.deepEqual(names, [...names].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)), 'name: code-point order of the cleaned name');
});

test('equal keys fall back to the default order whatever order the rows come in (stable sort alone would keep the input order)', () => {
  const row = (system: number, away: number, npc: number): RoamRow => ({ system, name: `S${system}`, away, band: 'null', sec: -0.5, npc, kills: 2, jumps: 5 });
  const wanted = [row(5, 1, 9), row(2, 1, 4), row(7, 1, 4), row(3, 2, 4), row(1, 3, 0)];   // npc desc, away asc, system asc
  const shuffled = [wanted[3], wanted[4], wanted[2], wanted[0], wanted[1]];
  for (const key of ['kills', 'jumps', 'sec'] as SortKey[]) assert.deepEqual(sortRoam(shuffled, key, 'desc').map(x => x.system), wanted.map(x => x.system), key);
  assert.deepEqual(sortRoam(shuffled, 'jumps', 'asc').map(x => x.system), wanted.map(x => x.system), 'asc ties also take the default order');
});

test('bands filter; no band lists nothing', () => {
  for (const bands of [['low'], ['high'], ['null'], ['high', 'null']] as Band[][]) {
    const r = roamTargets(u, START, 6, bands, hour([]), gates());
    assert.ok(r.length > 0, bands.join());
    assert.ok(r.every(x => bands.includes(x.band) && secBand(x.sec) === x.band), bands.join());
  }
  assert.deepEqual(roamTargets(u, START, 6, [], H, gates()), []);
});

test('the stored values: bands, jumps and sort; a bad or unknown value is the default', () => {
  assert.deepEqual(parseBands(['null', 'high']), ['high', 'null']);
  assert.deepEqual(parseBands([]), []);
  for (const bad of [undefined, null, 'high', ['high', 'x'], { 0: 'high' }, 3]) assert.deepEqual(parseBands(bad), ['high', 'low', 'null'], JSON.stringify(bad));
  assert.equal(parseJumpsPref('12'), '12'); assert.equal(parseJumpsPref(' 7 '), '7');
  for (const bad of [undefined, null, 5, '', '0', '2.5', 'x']) assert.equal(parseJumpsPref(bad), '', JSON.stringify(bad));
  assert.deepEqual(parseSortPref({ key: 'away', dir: 'asc' }), { key: 'away', dir: 'asc' });
  for (const bad of [undefined, null, 'npc', { key: 'x', dir: 'asc' }, { key: 'npc', dir: 'up' }, { key: 'npc' }]) assert.deepEqual(parseSortPref(bad), { key: 'npc', dir: 'desc' }, JSON.stringify(bad));
});

test('a gate in a left-out state excludes its system; by default fight, likely_camp and gank; kills, possible_camp and an unknown state do not', () => {
  const r = (rows: GateRow[], leaveOut?: string[]) => roamTargets(u, START, 3, ALL, H, gates(rows), leaveOut).map(x => x.system);
  assert.ok(r([]).includes(A));
  for (const s of ['likely_camp', 'fight', 'gank']) assert.ok(!r([gate(A, s)]).includes(A), s);
  for (const s of ['possible_camp', 'kills', 'a_future_state']) assert.ok(r([gate(A, s)]).includes(A), s);
  assert.ok(r([gate(A, 'likely_camp')]).includes(B));
  assert.ok(!r([gate(A, 'kills')], ['kills']).includes(A), 'kills leaves a system out when it is checked');
  assert.ok(r([gate(A, 'likely_camp')], ['fight', 'gank']).includes(A), 'a state that is not in the set leaves nothing out');
  assert.ok(r([gate(A, 'likely_camp'), gate(B, 'fight'), gate(C, 'kills')], []).includes(A), 'no state checked: nothing is left out');
  assert.deepEqual(r([gate(A, 'likely_camp'), gate(B, 'fight')], []), r([]));
  assert.ok(r([gate(A, 'possible_camp')], ['possible_camp']).includes(A), 'possible_camp is unknown even when named');
  assert.ok(!r([{ system_id: 'x' } as unknown as GateRow, gate(B, 'fight')]).includes(B), 'a row without a finite system_id is skipped, the good one counts');
  assert.ok(!r([{ ...gate(A, 'likely_camp'), ship_kills_60m: 'x' } as unknown as GateRow]).includes(A), 'a left-out-state row that fails wellFormed still excludes its system');
  assert.ok(!r([{ system_id: B, state: 'fight' } as unknown as GateRow]).includes(B), 'so does a bare row with a finite id and a fight state');
  assert.ok(r([{ system_id: 'x', state: 'fight' } as unknown as GateRow]).includes(A), 'no finite system_id: skipped');
  assert.ok(r([{ ...gate(A, 'kills'), ship_kills_60m: 'x' } as unknown as GateRow]).includes(A), 'a malformed row of a state that is not left out excludes nothing');
});

test('an empty left-out set (the out-of-date case) keeps camped systems', () => {
  const rows = [gate(A, 'likely_camp'), gate(B, 'fight')];
  const kept = roamTargets(u, START, 3, ALL, H, gates(rows), []).map(x => x.system);
  assert.ok(kept.includes(A) && kept.includes(B));
  const dropped = roamTargets(u, START, 3, ALL, H, gates(rows)).map(x => x.system);
  assert.ok(!dropped.includes(A) && !dropped.includes(B), 'the default still excludes');
  assert.deepEqual(roamTargets(u, START, 3, ALL, H, gates(rows), []), roamTargets(u, START, 3, ALL, H, gates([])), 'same list as with no camps at all');
});

test('hour not collected lists nothing', () => {
  const dir = ((): string => { for (let up = 0; up < 8; up++) { const d = join(process.cwd(), ...Array(up).fill('..'), 'plugins', 'intel', 'test', 'fixtures'); if (existsSync(join(d, 'lines.json'))) return d; } throw new Error('fixtures'); })();
  const partial = JSON.parse(readFileSync(join(dir, 'intel-systems-hour.v1.partial.golden.json'), 'utf8')) as SystemsHour;
  const full = JSON.parse(readFileSync(join(dir, 'intel-systems-hour.v1.golden.json'), 'utf8')) as SystemsHour;
  assert.equal(hourCollected(partial), false);
  assert.equal(hourCollected(full), true);
  assert.equal(hourCollected(hour([], { jumps: false, kills: true })), false);
  assert.deepEqual(roamTargets(u, START, 5, ALL, partial, gates()), []);
  assert.deepEqual(roamTargets(u, START, 5, ALL, hour([hs(A, 100, 0, 0, 0)], { jumps: true, kills: false }), gates()), []);
});

test('a malformed hour row is skipped, not thrown on', () => {
  const bad = hour([{ system_id: A, npc_kills: 'x', ship_kills: 0, pod_kills: 0, jumps: 0 } as unknown as HourSystem, hs(B, 10, 0, 0, 0)]);
  const r = roamTargets(u, START, 3, ALL, bad, gates());
  assert.equal(r[0].system, B);
  assert.equal(r.find(x => x.system === A)?.npc, 0);
});

const fake = (n: number, npc: (i: number) => number): RoamRow[] => Array.from({ length: n }, (_, i) => ({ system: 30_000_000 + i, name: `S${i}`, away: i % 7, band: 'null' as const, sec: -0.5, npc: npc(i), kills: 0, jumps: 0 }));
test('roamAreas: systems with equal NPC kills share one item with value = NPC kills, highest first', () => {
  const r = roamTargets(u, START, 3, ALL, H, gates());
  const { areas, sent } = roamAreas(r);
  assert.equal(areas.legend, ROAM_LEGEND); assert.equal(ROAM_LEGEND, 'Roam targets: NPC kills, last ESI hour');
  assert.equal(areas.scale, 'heat');
  const values = areas.items.map(i => i.value);
  assert.deepEqual(values, [...new Set(r.map(x => x.npc))].sort((x, y) => y - x));
  assert.deepEqual(areas.items.map(i => i.id), values.map(v => `n${v}`));
  assert.equal(areas.items[0].id, 'n100');
  assert.deepEqual(areas.items[0].ids, [A, B], 'list order: nearer first');
  assert.ok(areas.items.every(i => i.scope === 'system' && !('label' in i) && !('text' in i) && i.id.length <= 64));
  assert.equal(sent, r.length);
  assert.equal(areas.items.reduce((n, i) => n + i.ids.length, 0), r.length);
});
test('roamAreas: a group over 2000 ids splits into n{v}, n{v}-1', () => {
  const { areas, sent } = roamAreas(fake(4500, () => 7));
  assert.deepEqual(areas.items.map(i => [i.id, i.ids.length, i.value]), [['n7', AREA_IDS_MAX, 7], ['n7-1', AREA_IDS_MAX, 7], ['n7-2', 500, 7]]);
  assert.equal(sent, 4500);
});
test('roamAreas: 257 distinct values send 256 items and sent counts their ids', () => {
  const rows = fake(300, i => (i < 257 ? i : 0));
  const { areas, sent } = roamAreas(rows);
  assert.equal(AREA_ITEMS_MAX, 256);
  assert.equal(areas.items.length, 256);
  assert.equal(areas.items[0].value, 256); assert.equal(areas.items[255].value, 1, 'the lowest values are the ones left out');
  assert.equal(sent, areas.items.reduce((n, i) => n + i.ids.length, 0));
  assert.ok(sent < rows.length);
});
test('roamAreas: the whole bundled universe is under the writer\'s 200 000 bytes', () => {
  const all = roamTargets(u, START, 1_000_000, ALL, hour([...near.keys()].map((i, k) => hs(u.ids[i], (k * 37) % 250, 0, 0, 0))), gates());
  const { areas } = roamAreas(all);
  const bytes = JSON.stringify(areas).length;
  assert.ok(areas.items.length <= 256);
  assert.ok(bytes < 200_000, `${bytes} bytes`);
});

test('BFS timing over the bundled universe (logged, no time assertion)', () => {
  const jita = idx('Jita');
  const ms: number[] = []; let reached = 0;
  for (let k = 0; k < 20; k++) { const t = performance.now(); reached = within(u, [jita], 1_000_000).size; ms.push(performance.now() - t); }
  ms.sort((a, b) => a - b);
  const h = hour([...within(u, [jita], 1_000_000).keys()].map((i, k) => hs(u.ids[i], (k * 37) % 250, k % 3, 0, k % 11)));
  const t = performance.now();
  const rows = roamTargets(u, jita, 1_000_000, ALL, h, gates());
  const sorted = sortRoam(rows, 'away', 'asc');
  const full = performance.now() - t;
  console.log(`BFS-timing: within(Jita, 1e6) median ${ms[10].toFixed(2)} ms, max ${ms[19].toFixed(2)} ms, ${reached} systems reached; roamTargets+sortRoam over ${sorted.length} rows ${full.toFixed(1)} ms`);
  assert.equal(sorted.length, rows.length);
});
