import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundled } from './bundled.js';
import type { GateRow, GatesNow, ProfileGate } from '../src/logic/datasets.js';
import {
  CAMP_STATES, DEFAULT_AVOID_STATES, DEFAULT_SHOW_STATES, OLD_AFTER_MS, STATE_LABEL, campMarkers, campRows, cutText, displaySecurity, emptySentence, feedBehind, footerText, labelsOf, oldSentence, outOfDateSentence, parseStates,
  TEXT_MAX, profileText, rowText as rowTextWith, rowWindows, secBand, secText, snapshotAge, stateRank, trimLine, windowPhrase,
} from '../src/logic/camps.js';

function fixturePath(f: string): string {
  for (let up = 0; up < 8; up++) {
    const p = join(process.cwd(), ...Array(up).fill('..'), 'plugins', 'intel', 'test', 'fixtures', f);
    if (existsSync(p)) return p;
  }
  throw new Error('fixture missing');
}
const wordingBytes = readFileSync(fixturePath('gate-camps-wording-cases.json'));
const wording = JSON.parse(wordingBytes.toString('utf8')) as { cases: any[] };
const cases = (kind: string): any[] => wording.cases.filter(c => c.kind === kind);
const u = bundled();

test('the shared wording fixture is the data repository file at v0.12.0, byte for byte (sha256, 89 cases)', () => {
  assert.equal(createHash('sha256').update(wordingBytes).digest('hex'), 'dc4c980c3820de2bdd330f8bdc624fabe25a2a2bb3c88012c328334b4c919f84');
  assert.equal(wording.cases.length, 89);
  assert.equal(cases('row').length, 22);
  assert.equal(cases('security').length, 13);
  assert.equal(cases('answer').length, 54);
});

/** The fixture's row cases read camp_window_s 3600 and window_s 7200; production always passes rowWindows(g), so the windows are required there. */
const FIXTURE_WINDOWS = { campS: 3600, windowS: 7200 };
const rowText = (g: GateRow, names: { from: string; to: string; sec: number }, generatedAt: string, win = FIXTURE_WINDOWS): string => rowTextWith(g, names, generatedAt, win);

test('row cases: rowText is the exact copy of the data tool sentence (22 cases; the row cases read camp_window_s 3600 and window_s 7200)', () => {
  for (const c of cases('row')) {
    assert.equal(rowText(c.gate as GateRow, { from: c.from, to: c.to, sec: c.true_security }, c.generated_at), c.expected, c.name);
  }
});

test('security cases: shown value, band and band word follow the Map plugin (13 cases)', () => {
  for (const c of cases('security')) {
    assert.equal(secText(c.true_security), c.expected.shown, c.name);
    assert.equal(secBand(c.true_security), c.expected.band, c.name);
    assert.equal(`${c.expected.band}-sec`, c.expected.band_word, c.name);
  }
  assert.equal(displaySecurity(-0), 0);
  assert.ok(Object.is(displaySecurity(-0.01), 0));
});

// Real SDE ids of the answer cases, resolved with the plugin's own universe (names and true security).
const named = (id: number): { name: string; sec: number } => { const i = u.byId.get(id)!; return { name: u.names[i], sec: u.security[i] }; };
const scopeIds = (names: string[]): Set<number> => new Set(names.map(n => u.ids[u.byName.get(n.toLowerCase())!]));
const scopeName = (names: string[]): string => names.map(n => u.names[u.byName.get(n.toLowerCase())!]).join(', ');

/** The data tool's below-threshold sentence. Test-side composition only: the views word this case in the board's own form, see campsview. */
const belowTool = (scope: string, states: string[], n: number, windowS: number): string =>
  `No gate of ${scope} is in the listed ${states.length === 1 ? 'state' : 'states'} (${states.join(', ')}); ${n} gate${n === 1 ? '' : 's'} had kills in the last ${windowPhrase(windowS)} in other states. Add those states to list them. That is not proof of safety: only kills that reached zKillboard count.`;
const MIN_STATES: Record<string, string[]> = { kills: ['fight', 'likely_camp', 'gank', 'kills'], possible_camp: ['fight', 'likely_camp', 'gank'], likely_camp: ['fight', 'likely_camp', 'gank'] };

test('answer cases: the tool text is rebuilt from the plugin sentences (every case with system_names and without limit; the tool-only cases are skipped)', () => {
  let ran = 0; const skipped: string[] = [];
  for (const c of cases('answer')) {
    if (c.request.limit !== undefined || c.request.system_names === undefined) { skipped.push(c.name); continue; }
    ran++;
    const g = c.snapshot as GatesNow, now = Date.parse(c.now);
    const scope = scopeIds(c.request.system_names);
    const asked: string[] = c.request.states ?? (c.request.min_state === undefined ? ['fight', 'likely_camp', 'gank'] : MIN_STATES[c.request.min_state]);
    const inScope = g.gates.filter(x => scope.has(x.system_id));
    const shown = inScope.filter(x => asked.includes(x.state)).sort((a, b) => stateRank(b.state) - stateRank(a.state) || b.ship_kills_60m - a.ship_kills_60m || a.system_id - b.system_id || a.to_system_id - b.to_system_id);
    const foot = footerText(g, now);
    const age = snapshotAge(g.generated_at, now, g.window_s);
    const trim = trimLine(g);
    const win = rowWindows(g);
    let got: string;
    if (age.kind === 'out_of_date') {
      assert.equal(foot.length, 1, c.name);
      got = `${outOfDateSentence(age.ms)}\n${foot[0]}`;
    } else {
      const tail = trim === null ? '' : `${trim}\n`;
      if (inScope.length === 0) got = `${emptySentence(scopeName(c.request.system_names), g.window_s)}\n${tail}${foot[0]}`;
      else if (shown.length === 0) got = `${belowTool(scopeName(c.request.system_names), asked.slice().sort((a, b) => stateRank(b as any) - stateRank(a as any)), inScope.length, g.window_s)}\n${tail}${foot[0]}`;
      else got = `${shown.map(x => rowText(x, { from: named(x.system_id).name, to: named(x.to_system_id).name, sec: named(x.system_id).sec }, g.generated_at, win)).join('\n')}\n${tail}\n${foot.join('\n')}`;
      if (age.kind === 'old') got = `${oldSentence(age.ms)}\n${got}`;
    }
    assert.equal(got, c.expected, c.name);
  }
  assert.equal(ran, 52, 'the harness runs 52 answer cases');
  assert.deepEqual(skipped, ['limit 1 cuts: 1 more gate not listed', 'New Eden default: 9 rows and the not-listed line'], 'the cases only the tool can answer');
});

test('snapshot age: current up to 4 min, old above, out of date above 2 h, negative is current', () => {
  const gen = '2026-11-14T12:00:00Z', t0 = Date.parse(gen);
  const kind = (ms: number): string => snapshotAge(gen, t0 + ms, 7200).kind;
  assert.equal(kind(3 * 60_000 + 59_000), 'current');
  assert.equal(kind(4 * 60_000), 'current');
  assert.equal(kind(4 * 60_000 + 1), 'old');
  assert.equal(kind(2 * 3_600_000), 'old');
  assert.equal(kind(2 * 3_600_000 + 1), 'out_of_date');
  assert.equal(kind(-3 * 3_600_000), 'current');
  assert.equal(snapshotAge(gen, t0 - 3 * 3_600_000, 7200).ms, 0);
  assert.equal(snapshotAge(gen, t0 + 123_456, 7200).ms, 123_456);
});

test('snapshot age: out of date is age over the file window_s, not a constant; OLD is 4 min (p99.9 of the edge age 75 s + 120 s)', () => {
  const gen = '2026-11-14T12:00:00Z', t0 = Date.parse(gen);
  assert.equal(OLD_AFTER_MS, 240_000);
  assert.equal(snapshotAge(gen, t0 + 3_600_000, 3600).kind, 'old', 'exactly window_s is not out of date');
  assert.equal(snapshotAge(gen, t0 + 3_600_001, 3600).kind, 'out_of_date');
  assert.equal(snapshotAge(gen, t0 + 3_600_001, 7200).kind, 'old');
  assert.equal(snapshotAge(gen, t0 + 5_400_001, 5400).kind, 'out_of_date');
  assert.equal(snapshotAge(gen, t0 + 600_001, 600).kind, 'out_of_date', 'a window shorter than OLD: out of date wins');
});

test('feedBehind: lag over delay_p90_s, else over window_s; lag exactly the threshold is not behind', () => {
  const f = (newest: string | null, p90: number | null, windowS = 7200): GatesNow => ({ ...snap([]), window_s: windowS, feed: { newest_killmail_time: newest, delay_p50_s: 180, delay_p90_s: p90, delay_samples: 400 } });
  assert.equal(feedBehind(f('2026-11-14T11:51:00Z', 540)), false, 'exactly p90');
  assert.equal(feedBehind(f('2026-11-14T11:50:59Z', 540)), true, 'p90 plus 1 s');
  assert.equal(feedBehind(f('2026-11-14T10:00:00Z', null)), false, 'no p90: exactly window_s');
  assert.equal(feedBehind(f('2026-11-14T09:59:59Z', null)), true, 'no p90: window_s plus 1 s');
  assert.equal(feedBehind(f('2026-11-14T11:30:00Z', null, 1800)), false);
  assert.equal(feedBehind(f('2026-11-14T11:29:59Z', null, 1800)), true);
  assert.equal(feedBehind(f(null, 540)), false);
  assert.equal(feedBehind(f('2026-11-14T11:59:59Z', 0)), true, 'a p90 of 0 is a threshold of 0');
  assert.match(footerText(f('2026-11-14T11:50:59Z', 540), Date.parse('2026-11-14T12:03:00Z'))[0], /The killmail feed may be behind\.$/);
  assert.doesNotMatch(footerText(f('2026-11-14T11:51:00Z', 540), Date.parse('2026-11-14T12:03:00Z'))[0], /behind/);
});

test('age sentences: min and h are floored and never take a plural', () => {
  assert.equal(oldSentence(10 * 60_000 + 1), 'This snapshot is 10 min old; camps may have changed.');
  assert.equal(oldSentence(119 * 60_000 + 59_999), 'This snapshot is 119 min old; camps may have changed.');
  assert.equal(outOfDateSentence(2 * 3_600_000 + 1), 'Gate camp data is out of date (last update 2 h ago).');
  assert.equal(outOfDateSentence(3 * 3_600_000 - 1), 'Gate camp data is out of date (last update 2 h ago).');
  assert.equal(outOfDateSentence(26 * 3_600_000), 'Gate camp data is out of date (last update 26 h ago).');
  assert.equal(outOfDateSentence(40 * 60_000), 'Gate camp data is out of date (last update 40 min ago).');
  assert.equal(outOfDateSentence(10_000), 'Gate camp data is out of date (last update 1 min ago).', 'under a minute reads 1 min, never 0');
  assert.equal(outOfDateSentence(3_600_000), 'Gate camp data is out of date (last update 1 h ago).');
  assert.equal(outOfDateSentence(2 * 3_600_000), 'Gate camp data is out of date (last update 2 h ago).');
});

test('footer: the newest kill after now reads just now; exactly now reads 0 min ago', () => {
  const g = (): GatesNow => ({ format: 'intel-gates-now', version: 1, generated_at: '2026-11-14T12:00:00Z', window_s: 7200, radius_m: 150000, credit: 'c',
    feed: { newest_killmail_time: '2026-11-14T11:58:00Z', delay_p50_s: null, delay_p90_s: null, delay_samples: 0 }, gates: [], systems: [] });
  assert.match(footerText(g(), Date.parse('2026-11-14T11:57:00Z'))[0], /\(just now\)/);
  assert.match(footerText(g(), Date.parse('2026-11-14T11:58:00Z'))[0], /\(0 min ago\)/);
  assert.match(footerText(g(), Date.parse('2026-11-14T11:57:59Z'))[0], /\(just now\)/);
});

// ---- the view model

const gate = (over: Partial<GateRow> & { system_id: number; to_system_id: number }): GateRow => ({
  state: 'kills', ship_kills_60m: 1, ship_kills_120m: 1, pod_kills_60m: 0, pod_kills_120m: 0, structure_kills_60m: 0,
  first_kill: '2026-11-14T11:30:00Z', last_kill: '2026-11-14T11:50:00Z', groups: 1, attackers: [], no_alliance_kills: 0,
  dictor_hic: false, smartbomb: false, max_attackers: 3, ...over,
});
const id = (n: string): number => u.ids[u.byName.get(n.toLowerCase())!];
const idx = (n: string): number => u.byName.get(n.toLowerCase())!;
const snap = (gates: GateRow[]): GatesNow => ({
  format: 'intel-gates-now', version: 1, generated_at: '2026-11-14T12:00:00Z', window_s: 7200, radius_m: 150000, credit: 'c',
  feed: { newest_killmail_time: '2026-11-14T11:58:00Z', delay_p50_s: 180, delay_p90_s: 540, delay_samples: 400 }, gates, systems: [],
});

test('stateRank: kills 1, gank 2, likely_camp 3, fight 4; possible_camp is an unknown state like any other (rank 0, never listed)', () => {
  assert.deepEqual(['kills', 'gank', 'likely_camp', 'fight'].map(stateRank), [1, 2, 3, 4]);
  assert.equal(stateRank('possible_camp'), 0);
  assert.equal(stateRank('mystery'), 0);
  assert.deepEqual([...CAMP_STATES], ['fight', 'likely_camp', 'gank', 'kills'], 'the picker order of the board');
  assert.deepEqual(CAMP_STATES.map(x => STATE_LABEL[x]), ['Fight', 'Likely camp', 'Gank pattern', 'Kills']);
});

test('campRows: sorted by jumps from the origins, then state rank, then ship kills', () => {
  const g = snap([
    gate({ system_id: id('Sivala'), to_system_id: id('Tama'), state: 'fight' }),
    gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'kills' }),
    gate({ system_id: id('Perimeter'), to_system_id: id('Jita'), state: 'likely_camp' }),
  ]);
  const rows = campRows(g, u, [idx('Jita')]);
  assert.deepEqual(rows.map(r => r.fromName), ['Jita', 'Perimeter', 'Sivala']);
  assert.equal(rows[0].jumps, 0);
  assert.equal(rows[1].jumps, 1);
  assert.ok(rows[2].jumps! > 1);
  assert.equal(rows[0].band, 'high');
  assert.equal(rows[0].sec, u.security[idx('Jita')]);
});

test('campRows: with no origins the rows sort by state and jumps are null', () => {
  const g = snap([
    gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'kills' }),
    gate({ system_id: id('Perimeter'), to_system_id: id('Jita'), state: 'gank' }),
    gate({ system_id: id('Sivala'), to_system_id: id('Tama'), state: 'fight' }),
    gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'likely_camp' }),
  ]);
  const rows = campRows(g, u, []);
  assert.deepEqual(rows.map(r => r.state), ['fight', 'likely_camp', 'gank', 'kills']);
  assert.ok(rows.every(r => r.jumps === null));
});

test('campRows: only the asked states show; an unknown state (possible_camp included) never shows; a gate from a system outside the universe is dropped', () => {
  const g = snap([
    gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'kills' }),
    gate({ system_id: id('Perimeter'), to_system_id: id('Jita'), state: 'mystery' }),
    gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'possible_camp' }),
    gate({ system_id: id('Tama'), to_system_id: id('Nourvukaiken'), state: 'gank' }),
    gate({ system_id: 31000001, to_system_id: id('Sivala'), state: 'fight' }),
  ]);
  assert.deepEqual(campRows(g, u, []).map(r => r.fromName), ['Tama', 'Jita'], 'by default all four states');
  assert.deepEqual(campRows(g, u, [], ['gank']).map(r => r.toName), ['Nourvukaiken']);
  assert.deepEqual(campRows(g, u, [], DEFAULT_AVOID_STATES).map(r => r.state), ['gank']);
  assert.deepEqual(campRows(g, u, [], []), [], 'an empty set lists nothing');
  assert.deepEqual(campRows(g, u, [], ['possible_camp', 'mystery']), [], 'an unknown name in the set lists nothing');
});

test('campRows: a destination outside the universe is named by its id; a row that is not shaped like a gate is skipped without a throw', () => {
  const bad = { ...gate({ system_id: id('Jita'), to_system_id: id('Perimeter') }), attackers: 'x' } as unknown as GateRow;
  const noNum = { ...gate({ system_id: id('Tama'), to_system_id: id('Sivala') }), ship_kills_60m: 'a' } as unknown as GateRow;
  const g = snap([gate({ system_id: id('Tama'), to_system_id: 31000001, state: 'gank' }), bad, noNum, null as unknown as GateRow]);
  const rows = campRows(g, u, []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].toName, '31000001');
  assert.match(rows[0].text, /^Tama > 31000001 gate in Tama/);
});

test('rowText: structure-only wording needs structure kills; without them the ordinary sentence is used', () => {
  const none = rowText(gate({ system_id: 1, to_system_id: 2, ship_kills_60m: 0, ship_kills_120m: 0, structure_kills_60m: 0 }), { from: 'A', to: 'B', sec: 0.9 }, '2026-11-14T12:00:00Z');
  assert.match(none, /0 ship kills in the last/);
  assert.ok(!none.includes('structure'));
  const some = rowText(gate({ system_id: 1, to_system_id: 2, ship_kills_60m: 0, ship_kills_120m: 0, structure_kills_60m: 2 }), { from: 'A', to: 'B', sec: 0.9 }, '2026-11-14T12:00:00Z');
  assert.match(some, /2 structure kills in the last/);
});

test('campRows: the row text is the exact sentence with the display security of the universe', () => {
  const g = snap([gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'gank', ship_kills_60m: 3, ship_kills_120m: 3, first_kill: '2026-11-14T11:40:00Z', attackers: [{ alliance_id: 2001, name: 'Example Alliance 1', kills: 3 }] })]);
  assert.equal(campRows(g, u, [])[0].text, 'Jita > Perimeter gate in Jita (0.9 high-sec): 3 ship kills in the last 20 min, by Example Alliance 1 (3). Gank pattern (high-sec).');
});

test('rowText strips control characters from a hostile alliance name and keeps "<b>" as plain text', () => {
  const t = rowText(gate({ system_id: 1, to_system_id: 2, state: 'gank', attackers: [{ alliance_id: 2001, name: 'Evil <b>x</b>\u0007\u001b[2J', kills: 1 }] }), { from: 'A', to: 'B', sec: 0.9 }, '2026-11-14T12:00:00Z');
  assert.ok(t.includes('Evil <b>x</b>[2J (1)'));
  assert.ok(!/[\u0000-\u001f]/.test(t));
});

test('an alliance name that ends with a period reads "Name. (3)"', () => {
  const t = rowText(gate({ system_id: 1, to_system_id: 2, ship_kills_60m: 3, attackers: [{ alliance_id: 2001, name: 'Example Alliance 1 Inc.', kills: 3 }] }), { from: 'A', to: 'B', sec: 0.9 }, '2026-11-14T12:00:00Z');
  assert.ok(t.includes('by Example Alliance 1 Inc. (3).'));
});

const pg = (hours: number[], over: Partial<ProfileGate> = {}): ProfileGate => ({ system_id: 1, to_system_id: 2, ship_kills: hours.reduce((a, b) => a + b, 0), camp_days: 11, hours, ...over });
const hoursWith = (s: number, per: number): number[] => Array.from({ length: 24 }, (_, h) => ((h - s + 24) % 24 < 4 ? per : 0));

test('profileText: ship kill days of the window, then the busiest hour with its count of ship kills', () => {
  assert.equal(profileText(pg([...hoursWith(17, 5)].map((v, h) => (h === 17 ? 9 : v)), { kill_days: 9 }), 28), 'Ship kills on 9 of the last 28 days, busiest 17:00-18:00 UTC (9 of 24).');
  assert.ok(!profileText(pg(hoursWith(17, 5).map((v, h) => (h === 17 ? 9 : v)), { kill_days: 9 }), 28).includes('mostly'));
});

test('profileText: a tie for the busiest hour gives no busiest part', () => {
  const night = Array.from({ length: 24 }, (_, h) => (h === 23 ? 7 : h === 4 ? 7 : 1));
  assert.equal(profileText(pg(night, { kill_days: 12 }), 28), 'Ship kills on 12 of the last 28 days.');
  assert.equal(profileText(pg(hoursWith(17, 5), { kill_days: 9 }), 28), 'Ship kills on 9 of the last 28 days.', 'a four-way tie too');
});

test('profileText: hour 23 reads 23:00-00:00 and hours are two digits', () => {
  assert.equal(profileText(pg(Array.from({ length: 24 }, (_, h) => (h === 23 ? 4 : 0)), { kill_days: 1 }), 28), 'Ship kills on 1 of the last 28 days, busiest 23:00-00:00 UTC (4 of 4).');
  assert.equal(profileText(pg(Array.from({ length: 24 }, (_, h) => (h === 5 ? 2 : 0)), { kill_days: 1 }), 28), 'Ship kills on 1 of the last 28 days, busiest 05:00-06:00 UTC (2 of 2).');
});

test('profileText: {ship_kills} is the row field, never the sum of hours', () => {
  const hours = Array.from({ length: 24 }, (_, h) => (h === 9 ? 6 : h === 10 ? 2 : 0));
  assert.equal(profileText(pg(hours, { kill_days: 4, ship_kills: 40 }), 28), 'Ship kills on 4 of the last 28 days, busiest 09:00-10:00 UTC (6 of 40).');
  assert.equal(profileText(pg(hours, { kill_days: 4, ship_kills: 1 }), 28), 'Ship kills on 4 of the last 28 days, busiest 09:00-10:00 UTC (6 of 1).');
});

test('profileText: all-zero, short or malformed hours give no busiest part', () => {
  const z = Array.from({ length: 24 }, () => 0);
  assert.equal(profileText(pg(z, { kill_days: 2, ship_kills: 0 }), 28), 'Ship kills on 2 of the last 28 days.');
  assert.equal(profileText(pg(z, { kill_days: 2, ship_kills: 9 }), 28), 'Ship kills on 2 of the last 28 days.', 'maximum 0 even with ship_kills');
  assert.equal(profileText(pg(hoursWith(17, 5).slice(0, 23), { kill_days: 9 }), 28), 'Ship kills on 9 of the last 28 days.', 'hours that are not 24');
  assert.equal(profileText(pg([], { kill_days: 9 }), 28), 'Ship kills on 9 of the last 28 days.');
  assert.equal(profileText({ ...pg(z, { kill_days: 9 }), hours: undefined } as unknown as ProfileGate, 28), 'Ship kills on 9 of the last 28 days.', 'hours missing');
  assert.equal(profileText(pg(z.map((_, h) => (h === 3 ? 'x' : 0)) as unknown as number[], { kill_days: 9 }), 28), 'Ship kills on 9 of the last 28 days.', 'a non-number hour');
});

test('profileText: no 7-day minimum; a file without kill_days counts ship kills; no profile row reads zero days; a trimmed profile says so', () => {
  assert.equal(profileText(pg(hoursWith(17, 5).map((v, h) => (h === 17 ? 6 : v)), { kill_days: 2, ship_kills: 21 }), 3), 'Ship kills on 2 of the last 3 days, busiest 17:00-18:00 UTC (6 of 21).');
  assert.equal(profileText(pg(hoursWith(17, 5)), 28), '20 ship kills in the last 28 days.', 'no kill_days: the fallback sentence');
  assert.equal(profileText(pg([], { ship_kills: 1 }), 28), '1 ship kill in the last 28 days.');
  assert.equal(profileText(pg([], { ship_kills: 0 }), 5), '0 ship kills in the last 5 days.');
  assert.equal(profileText(undefined, 28, false, '2026-11-15T00:20:00Z'), 'No ship kills in the 28-day profile up to 2026-11-15 00:20 UTC.');
  assert.equal(profileText(undefined, 3, false, '2026-01-02T03:04:59Z'), 'No ship kills in the 3-day profile up to 2026-01-02 03:04 UTC.', 'hour and minute are zero-padded');
  assert.equal(profileText(undefined, 28), 'No ship kills in the 28-day profile.', 'no window_end');
  assert.equal(profileText(undefined, 28, false, 'b'), 'No ship kills in the 28-day profile.', 'unparsable window_end');
  assert.equal(profileText(undefined, 28, true), 'No profile for this gate: the profile was trimmed to keep it small.');
  assert.equal(profileText(pg([], { kill_days: 4 }), 28, true), 'Ship kills on 4 of the last 28 days.', 'a gate that is in a trimmed profile reads as usual');
});

test('campMarkers: one info marker per camped system, naming the gates and alliances, expiring 120 s on; a kills-only gate never has one, markers follow the list', () => {
  const g = snap([
    gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'likely_camp', attackers: [{ alliance_id: 2001, name: 'Example Alliance 1', kills: 3 }] }),
    gate({ system_id: id('Tama'), to_system_id: id('Nourvukaiken'), state: 'gank', attackers: [{ alliance_id: 2002, name: 'Example Alliance 2', kills: 2 }] }),
    gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'kills' }),
  ]);
  const rows = campRows(g, u, []);
  const ms = campMarkers(rows, 1_000_000);
  assert.equal(ms.length, 1, 'the kills-only gate stays in the list only; the two gates of Tama merge');
  const m = ms.find(x => x.system === id('Tama'))!;
  assert.equal(m.kind, 'info');
  assert.equal(m.label, 'camp');
  assert.equal(m.expiresAt, 1_000_000 + 120_000);
  assert.equal(m.at, 1_000_000);
  assert.ok(m.text!.includes('Sivala') && m.text!.includes('Nourvukaiken') && m.text!.includes('Example Alliance 1') && m.text!.includes('Example Alliance 2'));
  assert.ok(m.text!.length <= 200);
  assert.equal(campMarkers(rows, 2_000_000)[0].expiresAt, 2_120_000, 'a refresh renews the expiry');
  assert.deepEqual(campMarkers(campRows(g, u, [], ['likely_camp']), 1).map(x => x.system), [id('Tama')], 'a row the picker hides has no marker');
  assert.deepEqual(campMarkers(campRows(g, u, [], ['kills']), 1), [], 'Kills checked in the picker still draws nothing');
});

test('campMarkers: the label is the worst state of the shown gates of the system: fight, camp, gank', () => {
  const g = snap([
    gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'gank' }),
    gate({ system_id: id('Tama'), to_system_id: id('Nourvukaiken'), state: 'fight' }),
    gate({ system_id: id('Tama'), to_system_id: id('Perimeter'), state: 'likely_camp' }),
    gate({ system_id: id('Jita'), to_system_id: id('Perimeter'), state: 'likely_camp' }),
    gate({ system_id: id('Jita'), to_system_id: id('Sivala'), state: 'gank' }),
    gate({ system_id: id('Perimeter'), to_system_id: id('Jita'), state: 'gank' }),
    gate({ system_id: id('Perimeter'), to_system_id: id('Tama'), state: 'kills' }),
  ]);
  const labels = (show?: ('fight' | 'likely_camp' | 'gank' | 'kills')[]): [number, string | undefined][] =>
    campMarkers(campRows(g, u, [], show), 1).map(m => [m.system, m.label] as [number, string | undefined]).sort((a, b) => a[0] - b[0]);
  const sorted = (x: [number, string][]): [number, string][] => x.sort((a, b) => a[0] - b[0]);
  assert.deepEqual(labels(), sorted([[id('Tama'), 'fight'], [id('Jita'), 'camp'], [id('Perimeter'), 'gank']]));
  assert.deepEqual(labels(['gank']), sorted([[id('Tama'), 'gank'], [id('Jita'), 'gank'], [id('Perimeter'), 'gank']]), 'only the shown gates count');
});

test('campMarkers: a system with more gates than 200 characters hold drops whole gate parts and ends "; N more gate(s)", never a silent cut', () => {
  const names = ['Sivala', 'Nourvukaiken', 'Perimeter', 'Jita', 'Ala', 'Amamake'];
  const long = (n: string): GateRow => gate({ system_id: id('Tama'), to_system_id: id(n), state: 'likely_camp', attackers: [{ alliance_id: 1, name: `Example Alliance ${n}`.padEnd(40, 'x'), kills: 3 }] });
  const rows = campRows(snap(names.map(long)), u, []);
  assert.equal(rows.length, 6);
  const text = campMarkers(rows, 0)[0].text!;
  assert.ok(text.length <= 200, String(text.length));
  assert.match(text, /^Gate to /);
  const m = /; (\d+) more gates?$/.exec(text);
  assert.ok(m, text);
  const shown = text.slice(0, m!.index).split('; ').length;
  assert.equal(shown + Number(m![1]), 6, 'shown plus more is every gate');
  assert.ok(shown >= 1 && shown < 6);
  // one gate left over reads in the singular; everything fits reads with no suffix
  const five = campMarkers(campRows(snap(names.slice(0, 5).map(long)), u, []), 0)[0].text!;
  assert.match(five, /; \d+ more gates?$/, 'five long parts do not fit either');
  assert.ok(!/more gate/.test(campMarkers(campRows(snap(names.slice(0, 2).map(long)), u, []), 0)[0].text!));
  const one = campMarkers(campRows(snap([gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'fight', attackers: [{ alliance_id: 1, name: 'x'.repeat(300), kills: 1 }] })]), u, []), 0)[0].text!;
  assert.equal(one.length, 200);
  assert.ok(one.endsWith('…'), 'a single part longer than 200 is cut with an ellipsis');
});

test('cutText: within the limit as is; over it, ends with "…" within the limit and never splits a surrogate pair', () => {
  assert.equal(cutText('abc', 5), 'abc');
  assert.equal(cutText('abcde', 5), 'abcde');
  assert.equal(cutText('abcdef', 5), 'abcd…');
  const t = cutText('ab\u{1F600}\u{1F600}', 4);
  assert.ok(t.length <= 4 && t.endsWith('…'));
  assert.ok(!/[\ud800-\udbff]…$/.test(t));
});

test('windows: windowPhrase is whole hours for a multiple of 3600, else whole minutes; both minute values are at least 1', () => {
  assert.equal(windowPhrase(7200), '2 hours');
  assert.equal(windowPhrase(3600), '1 hour');
  assert.equal(windowPhrase(1800), '30 min');
  assert.equal(windowPhrase(5400), '90 min');
  assert.equal(windowPhrase(90), '1 min', 'whole minutes, floored');
  assert.equal(windowPhrase(30), '1 min', 'a window under a minute reads 1 min, never 0, as the data tool since v0.12.0');
  assert.deepEqual(rowWindows({ window_s: 7200 }), { campS: 3600, windowS: 7200 }, 'a file without camp_window_s reads as 3600');
  assert.deepEqual(rowWindows({ window_s: 7200, camp_window_s: 1800 }), { campS: 1800, windowS: 7200 });
  assert.deepEqual(rowWindows({ window_s: 7200, camp_window_s: 0 }), { campS: 3600, windowS: 7200 });
  const st = gate({ system_id: 1, to_system_id: 2, ship_kills_60m: 0, ship_kills_120m: 0, structure_kills_60m: 1, first_kill: '2026-11-14T11:00:00Z' });
  assert.match(rowText(st, { from: 'A', to: 'B', sec: 0.9 }, '2026-11-14T12:00:00Z', { campS: 30, windowS: 7200 }), /1 structure kill in the last 1 min\./, 'camp_window_s under 60 reads 1 min, never 0');
  assert.match(rowText(gate({ system_id: 1, to_system_id: 2, ship_kills_60m: 0, ship_kills_120m: 3, first_kill: '2026-11-14T11:00:00Z' }), { from: 'A', to: 'B', sec: 0.9 }, '2026-11-14T12:00:00Z', { campS: 3600, windowS: 30 }), /3 ship kills in the last 1 min/, 'window_s under 60 reads 1 min, never 0');
  assert.match(rowText(gate({ system_id: 1, to_system_id: 2, ship_kills_60m: 2, first_kill: '2026-11-14T10:00:00Z' }), { from: 'A', to: 'B', sec: 0.9 }, '2026-11-14T12:00:00Z', { campS: 1800, windowS: 7200 }), /in the last 30 min/, 'the row clamps at the camp window');
});

const SEC = { from: 'Otela', to: 'Jita', sec: -1 };
const GEN2 = '2026-11-14T12:00:00Z';
const three = [{ alliance_id: 1, name: 'A1', kills: 4 }, { alliance_id: 2, name: 'A2', kills: 3 }, { alliance_id: 3, name: 'A3', kills: 2 }];

test('rowText: more alliances come from groups minus the named ones, singular and plural, with or without attackers in no alliance', () => {
  const g = (groups: number, none: number): GateRow => gate({ system_id: 1, to_system_id: 2, state: 'likely_camp', ship_kills_60m: 9, groups, attackers: three, no_alliance_kills: none });
  assert.match(rowText(g(5, 0), SEC, GEN2), /by A1 \(4\), A2 \(3\), A3 \(2\) and 2 more alliances\. Likely camp\./);
  assert.match(rowText(g(4, 0), SEC, GEN2), / and 1 more alliance\. Likely camp\./);
  assert.match(rowText(g(4, 2), SEC, GEN2), /by A1 \(4\), A2 \(3\), A3 \(2\), 1 more alliance and attackers in no alliance \(2\)\./);
  assert.match(rowText(g(3, 2), SEC, GEN2), /by A1 \(4\), A2 \(3\), A3 \(2\) and attackers in no alliance \(2\)\./);
  assert.match(rowText(g(1, 0), SEC, GEN2), /by A1 \(4\), A2 \(3\), A3 \(2\)\. Likely camp\./, 'groups below the named count never go negative');
  assert.match(rowText(gate({ system_id: 1, to_system_id: 2, groups: 0, attackers: [], no_alliance_kills: 0, ship_kills_60m: 1 }), SEC, GEN2), /kill in the last \d+ min\. Kills, no camp pattern\./, 'no attackers, no "by"');
  assert.match(rowText(gate({ system_id: 1, to_system_id: 2, groups: 3, attackers: [], ship_kills_60m: 1 }), SEC, GEN2), /by 3 more alliances\./);
  assert.equal(campRows(snap([gate({ system_id: id('Tama'), to_system_id: id('Sivala'), groups: 5, attackers: three, no_alliance_kills: 1, state: 'fight' })]), u, [])[0].attackers, 'A1 (4), A2 (3), A3 (2), 2 more alliances, no alliance (1)');
});

test('rowText: the fight sentence names ships, pods and structure kills over camp_window_s; the extra sentence follows likely, gank and a fight without ship kills in that window', () => {
  const f = (over: Partial<GateRow>): GateRow => gate({ system_id: 1, to_system_id: 2, state: 'fight', ship_kills_60m: 6, ship_kills_120m: 6, structure_kills_60m: 1, groups: 0, first_kill: '2026-11-14T11:20:00Z', ...over });
  const head = 'Otela > Jita gate in Otela (-1.0 null-sec): ';
  assert.equal(rowText(f({ pod_kills_60m: 1 }), SEC, GEN2), `${head}6 ship kills, 1 pod and 1 structure kill in the last 60 min. A fight, not a camp.`);
  assert.equal(rowText(f({ pod_kills_60m: 0, structure_kills_60m: 2 }), SEC, GEN2), `${head}6 ship kills and 2 structure kills in the last 60 min. A fight, not a camp.`, 'the pods part is left out at 0');
  assert.equal(rowText(f({ pod_kills_60m: 3 }), SEC, GEN2, { campS: 1800, windowS: 7200 }), `${head}6 ship kills, 3 pods and 1 structure kill in the last 30 min. A fight, not a camp.`);
  assert.equal(rowText(f({ pod_kills_60m: 1, attackers: three, groups: 3 }), SEC, GEN2), `${head}6 ship kills, 1 pod and 1 structure kill in the last 60 min, by A1 (4), A2 (3), A3 (2). A fight, not a camp.`);
  // the three-sentence fight row: no ship kill in the camp window (the 120-min counts), a structure kill: the ordinary sentence, the state word, the extra sentence
  assert.equal(rowText(f({ ship_kills_60m: 0, ship_kills_120m: 4, pod_kills_120m: 1 }), SEC, GEN2), `${head}4 ship kills and 1 pod in the last 40 min. A fight, not a camp. Also a fight pattern in the last 60 min: 1 structure kill.`);
  const likely = f({ state: 'likely_camp', ship_kills_60m: 4, ship_kills_120m: 4, structure_kills_60m: 2 });
  assert.equal(rowText(likely, SEC, GEN2), `${head}4 ship kills in the last 40 min. Likely camp. Also a fight pattern in the last 60 min: 2 structure kills.`);
  assert.equal(rowText({ ...likely, structure_kills_60m: 1 }, SEC, GEN2, { campS: 1800, windowS: 7200 }), `${head}4 ship kills in the last 30 min. Likely camp. Also a fight pattern in the last 30 min: 1 structure kill.`);
  assert.equal(rowText({ ...likely, state: 'gank' }, { from: 'Jita', to: 'Perimeter', sec: 0.9 }, GEN2), 'Jita > Perimeter gate in Jita (0.9 high-sec): 4 ship kills in the last 40 min. Gank pattern (high-sec). Also a fight pattern in the last 60 min: 2 structure kills.');
  assert.ok(!rowText({ ...likely, state: 'kills' }, SEC, GEN2).includes('Also a fight'), 'a kills row gets no extra sentence');
  assert.ok(!rowText({ ...likely, structure_kills_60m: 0 }, SEC, GEN2).includes('Also a fight'));
});

test('parseStates: a JSON array of state names in picker order; unknown names dropped; a bad value gives the default; [] is valid; possible_camp is unknown', () => {
  assert.deepEqual(parseStates(['kills', 'fight'], DEFAULT_SHOW_STATES), ['fight', 'kills']);
  assert.deepEqual(parseStates([], DEFAULT_SHOW_STATES), [], 'an empty set is a choice');
  assert.deepEqual(parseStates(['possible_camp', 'gank', 'mystery', 7, null], DEFAULT_AVOID_STATES), ['gank']);
  assert.deepEqual(parseStates(['possible_camp'], DEFAULT_AVOID_STATES), [], 'every name unknown: an empty array, not the default');
  assert.deepEqual(parseStates(['gank', 'gank'], DEFAULT_SHOW_STATES), ['gank']);
  for (const bad of [null, undefined, 'fight', 3, { fight: true }, true]) assert.deepEqual(parseStates(bad, DEFAULT_AVOID_STATES), ['fight', 'likely_camp', 'gank'], String(bad));
  assert.deepEqual([...DEFAULT_SHOW_STATES], ['fight', 'likely_camp', 'gank', 'kills']);
  assert.deepEqual([...DEFAULT_AVOID_STATES], ['fight', 'likely_camp', 'gank']);
  assert.equal(labelsOf(['kills', 'fight']), 'Fight, Kills', 'picker order, joined by ", "');
  assert.equal(labelsOf([]), '');
  assert.equal(labelsOf(DEFAULT_AVOID_STATES), 'Fight, Likely camp, Gank pattern');
});

test('trimLine: the trim sentence of a trimmed file; none when only systems were dropped or the file is not trimmed', () => {
  const t = (over: Partial<GatesNow>): GatesNow => ({ ...snap([]), ...over });
  assert.equal(trimLine(t({})), null);
  assert.equal(trimLine(t({ trimmed: true, trimmed_gates: 0, trimmed_systems: 5 })), null);
  assert.equal(trimLine(t({ trimmed: true, trimmed_gates: 1 })), '1 more gate with kills only, anywhere in New Eden, not listed: the collector trimmed the snapshot to keep it small.');
  assert.equal(trimLine(t({ trimmed: true, trimmed_gates: 37 })), '37 more gates with kills only, anywhere in New Eden, not listed: the collector trimmed the snapshot to keep it small.');
  assert.equal(trimLine(t({ trimmed: true })), 'More gates with kills only, anywhere in New Eden, may be missing: the collector trimmed the snapshot to keep it small.');
  assert.equal(trimLine(t({ trimmed_gates: 4 })), null, 'a count without trimmed: true is not a trimmed file');
});

test('emptySentence names the window of the file: whole hours when it is a multiple of 3600, else minutes', () => {
  assert.equal(emptySentence('New Eden', 7200), 'No kills seen on gates of New Eden in the last 2 hours. That is not proof of safety: only kills that reached zKillboard count.');
  assert.equal(emptySentence('Jita', 3600), 'No kills seen on gates of Jita in the last 1 hour. That is not proof of safety: only kills that reached zKillboard count.');
  assert.equal(emptySentence('Jita', 1800), 'No kills seen on gates of Jita in the last 30 min. That is not proof of safety: only kills that reached zKillboard count.');
});

test('a 0.1.0-shaped profile (no picker keys in plugin storage) gets the defaults: all four to show, all but Kills for Route and Roam', () => {
  const stored: Record<string, unknown> = { regions: [{ region: 10000002, n: 3 }], 'roam-bands': ['high'], 'roam-jumps': '4', 'roam-sort': { key: 'away', dir: 'asc' } };
  const read = (k: string): unknown => (k in stored ? stored[k] : null);   // eve.storage.get answers null for a missing key
  assert.deepEqual(parseStates(read('camps-states'), DEFAULT_SHOW_STATES), ['fight', 'likely_camp', 'gank', 'kills']);
  assert.deepEqual(parseStates(read('route-avoid-states'), DEFAULT_AVOID_STATES), ['fight', 'likely_camp', 'gank']);
  assert.deepEqual(parseStates(read('roam-avoid-states'), DEFAULT_AVOID_STATES), ['fight', 'likely_camp', 'gank']);
});

test('TEXT_MAX is the Map service marker text limit (plugins/map/plugin.json maxLength)', () => {
  const schema = readFileSync('plugins/map/plugin.json', 'utf8');
  const limits = [...schema.matchAll(/"text"\s*:\s*\{[^}]*"maxLength"\s*:\s*(\d+)[^}]*\},\s*"text2"\s*:\s*\{[^}]*"maxLength"\s*:\s*(\d+)/g)].flatMap(m => [Number(m[1]), Number(m[2])]);
  assert.ok(limits.length >= 2);
  for (const l of limits) assert.equal(TEXT_MAX, l);
});

test('campMarkers: `at` is the newest last kill of the shown gates of the system, never later than now; an unreadable time reads as now', () => {
  const now = Date.parse('2026-11-14T12:03:00Z');
  const rows = campRows(snap([
    gate({ system_id: id('Tama'), to_system_id: id('Sivala'), state: 'fight', last_kill: '2026-11-14T11:13:00Z' }),
    gate({ system_id: id('Tama'), to_system_id: id('Perimeter'), state: 'gank', last_kill: '2026-11-14T11:40:00Z' }),
    gate({ system_id: id('Tama'), to_system_id: id('Jita'), state: 'kills', last_kill: '2026-11-14T11:59:00Z' }),
  ]), u, []);
  assert.equal(campMarkers(rows, now)[0].at, Date.parse('2026-11-14T11:40:00Z'), 'a kills-only gate does not count');
  const one = (last_kill: string) => campMarkers(rows.filter(r => r.state === 'fight').map(r => ({ ...r, gate: { ...r.gate, last_kill } })), now)[0];
  assert.equal(one('2026-11-14T11:13:00Z').at, Date.parse('2026-11-14T11:13:00Z'));
  assert.equal(one('2026-11-14T12:30:00Z').at, now, 'a time ahead of the clock');
  assert.equal(one('not a time').at, now);
  assert.equal(one('2026-11-14T11:13:00Z').expiresAt, now + 120_000, 'the expiry is counted from now, not from the kill');
});
