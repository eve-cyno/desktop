// Filter conditions per type, AND plus one any-of group, entries off, narrowing, the 200 ms pattern cap, refused patterns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compilePattern, dateTo, evalFilter, fillDateTo, filterRows, matchCond, narrows, parseDateRange, parseDateValue, PATTERN_CAP_MS, PATTERN_MAX_CHARS,
  type FilterCond, type FilterEntry, type FilterRow, type FilterSpec,
} from '../src/logic/filter.js';

const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
const H = 3_600_000, D = 24 * H;
const STATION = 60003760, SYSTEM = 30000142, REGION = 10000002;
const ROWS: FilterRow[] = [
  { name: 'Tritanium', group: 'Mineral', flag: 'Hangar', qty: 1500, issued: NOW - H, owner: 1, place: [STATION, SYSTEM, REGION], container: [], single: false },
  { name: 'Pyerite', group: 'Mineral', flag: 'Hangar', qty: 1000, issued: NOW - 25 * H, owner: 2, place: [STATION, SYSTEM, REGION], container: [], single: false },
  { name: 'Rifter', group: 'Frigate', flag: 'Hangar', qty: 1, issued: NOW - 3 * D, owner: 1, place: [60008494, 30002187, 10000043], container: [], single: true },
  { name: 'Drake', group: 'Combat Battlecruiser', flag: 'Hangar', qty: 1, issued: NOW + 2 * H, owner: 3, place: [STATION, SYSTEM, REGION], container: [555, 777], single: true },
  { name: null, group: 'Mineral', flag: 'Hangar', qty: null, issued: null, owner: 2, place: null, container: [], single: null },
];
const ALL = [0, 1, 2, 3, 4];
const e = (col: string | null, cond: FilterCond, off = false): FilterEntry => (off ? { col, cond, off } : { col, cond });
const run = (spec: FilterSpec, within?: readonly number[]): number[] => {
  const r = filterRows(spec, ROWS, { now: NOW, ...(within ? { within } : {}) });
  assert.ok(r.ok, JSON.stringify(r));
  return r.rows;
};
const one = (entry: FilterEntry) => run({ all: [entry] });
const text = (op: 'contains' | 'notContains' | 'is' | 'isNot' | 'matches', value: string): FilterCond => ({ type: 'text', op, value });
const num = (op: '=' | '≠' | '>' | '≥' | '<' | '≤', value: number): FilterCond => ({ type: 'number', op, value });

test('U12 text: contains, does not contain, is, is not, matches pattern; case-insensitive; an empty cell contains nothing', () => {
  assert.deepEqual(one(e('name', text('contains', 'trit'))), [0]);
  assert.deepEqual(one(e('name', text('contains', 'TRIT'))), [0]);
  assert.deepEqual(one(e('name', text('contains', 'e'))), [1, 2, 3]);
  // The complement, empty cell (row 4) included.
  assert.deepEqual(one(e('name', text('notContains', 'trit'))), [1, 2, 3, 4]);
  assert.deepEqual(one(e('name', text('is', 'rifter'))), [2]);
  assert.deepEqual(one(e('name', text('is', 'rif'))), []);
  assert.deepEqual(one(e('name', text('isNot', 'rifter'))), [0, 1, 3, 4]);
  assert.deepEqual(one(e('name', text('matches', '^(tri|pye)'))), [0, 1]);
  assert.deepEqual(one(e('name', text('matches', 'ER$'))), [2]);
});

test('U12 text on Any column: positives pass when any text column passes, negations when none does', () => {
  assert.deepEqual(one(e(null, text('contains', 'mineral'))), [0, 1, 4]);
  assert.deepEqual(one(e(null, text('notContains', 'mineral'))), [2, 3]);
  assert.deepEqual(one(e(null, text('is', 'frigate'))), [2]);
  assert.deepEqual(one(e(null, text('isNot', 'frigate'))), [0, 1, 3, 4]);
  assert.deepEqual(one(e(null, text('matches', 'battle'))), [3]);
  assert.deepEqual(one(e(null, text('contains', 'hangar'))), ALL);
});

test('U12 number: = ≠ > ≥ < ≤ between; an empty cell never matches, not even ≠', () => {
  assert.deepEqual(one(e('qty', num('=', 1000))), [1]);
  assert.deepEqual(one(e('qty', num('≠', 1000))), [0, 2, 3]);
  assert.deepEqual(one(e('qty', num('>', 1000))), [0]);
  assert.deepEqual(one(e('qty', num('≥', 1000))), [0, 1]);
  assert.deepEqual(one(e('qty', num('<', 1000))), [2, 3]);
  assert.deepEqual(one(e('qty', num('≤', 1))), [2, 3]);
  assert.deepEqual(one(e('qty', { type: 'number', op: 'between', lo: 1000, hi: 1500 })), [0, 1]);
  assert.deepEqual(one(e('qty', { type: 'number', op: 'between', lo: 2, hi: 999 })), []);
});

test('U12 date: before and after are strict; the last n days / hours are inclusive at both ends and exclude the future; an empty cell never matches', () => {
  assert.deepEqual(one(e('issued', { type: 'date', op: 'before', value: NOW - 2 * H })), [1, 2]);
  assert.deepEqual(one(e('issued', { type: 'date', op: 'after', value: NOW - 2 * H, to: NOW - 2 * H + 60_000 })), [0, 3]);
  assert.deepEqual(one(e('issued', { type: 'date', op: 'before', value: NOW - H })), [1, 2], 'before is strict: the row at exactly the value is out');
  assert.deepEqual(one(e('issued', { type: 'date', op: 'after', value: NOW - 25 * H, to: NOW - 25 * H + 60_000 })), [0, 3], 'after a value with `to`: from `to`, the minute itself is out');
  assert.deepEqual(one(e('issued', { type: 'date', op: 'after', value: NOW - 26 * H })), [0, 3], 'a stored value without `to` (M1, date only) is a whole day: from value + 24 h');
  assert.deepEqual(one(e('issued', { type: 'date', op: 'lastHours', n: 24 })), [0]);
  assert.deepEqual(one(e('issued', { type: 'date', op: 'lastHours', n: 25 })), [0, 1], 'exactly 25 h old is inside');
  assert.deepEqual(one(e('issued', { type: 'date', op: 'lastDays', n: 1 })), [0]);
  assert.deepEqual(one(e('issued', { type: 'date', op: 'lastDays', n: 3 })), [0, 1, 2], 'exactly 3 d old is inside; row 3 is in the future');
});

test('U12 owner, place (children included), container, yes/no', () => {
  assert.deepEqual(one(e('owner', { type: 'owner', op: 'oneOf', ownerIds: [1, 3] })), [0, 2, 3]);
  assert.deepEqual(one(e('owner', { type: 'owner', op: 'oneOf', ownerIds: [2] })), [1, 4]);
  assert.deepEqual(one(e('place', { type: 'place', op: 'in', placeIds: [STATION] })), [0, 1, 3]);
  assert.deepEqual(one(e('place', { type: 'place', op: 'in', placeIds: [SYSTEM] })), [0, 1, 3], 'a system includes the places in it');
  assert.deepEqual(one(e('place', { type: 'place', op: 'in', placeIds: [10000043] })), [2], 'a region includes its systems');
  assert.deepEqual(one(e('place', { type: 'place', op: 'in', placeIds: [STATION, 60008494] })), [0, 1, 2, 3], 'several places: any of them; an empty place cell never matches');
  assert.deepEqual(one(e('container', { type: 'container', op: 'is', itemId: 555, holder: 0 })), [3]);
  assert.deepEqual(one(e('container', { type: 'container', op: 'is', itemId: 999, holder: 0 })), []);
  assert.deepEqual(one(e('single', { type: 'yesno', op: 'yes' })), [2, 3]);
  assert.deepEqual(one(e('single', { type: 'yesno', op: 'no' })), [0, 1], 'an empty cell is neither yes nor no');
});

test('U12 matchCond and evalFilter agree with the run on single rows', () => {
  assert.equal(matchCond(num('>', 5), 6, NOW), true);
  assert.equal(matchCond(num('≠', 5), null, NOW), false);
  assert.equal(matchCond(text('notContains', 'x'), null, NOW), true);
  assert.equal(evalFilter({ all: [e('qty', num('>', 1000))] }, ROWS[0]!, NOW), true);
  assert.equal(evalFilter({ all: [e('qty', num('>', 1000))] }, ROWS[1]!, NOW), false);
  assert.equal(evalFilter({ all: [] }, ROWS[4]!, NOW), true);
});

test('U12 AND of entries, plus one any-of group ANDed with them', () => {
  // qty > 1 -> [0,1]; owner one of 1, 3 -> [0,2,3]; AND -> [0].
  assert.deepEqual(run({ all: [e('qty', num('>', 1)), e('owner', { type: 'owner', op: 'oneOf', ownerIds: [1, 3] })] }), [0]);
  // group is Mineral -> [0,1,4]; any of (name contains pyer -> [1], qty > 1200 -> [0]) -> [0,1]; AND -> [0,1].
  const anyOf = [e('name', text('contains', 'pyer')), e('qty', num('>', 1200))];
  assert.deepEqual(run({ all: [e('group', text('is', 'Mineral'))], anyOf }), [0, 1]);
  // Row 4 (group Mineral) is in the first part and in neither any-of entry: out.
  assert.ok(!run({ all: [e('group', text('is', 'Mineral'))], anyOf }).includes(4));
  // The group alone.
  assert.deepEqual(run({ all: [], anyOf }), [0, 1]);
  // The group is ANDed, not ORed, with the entries: owner 3 (row 3) is in no any-of entry.
  assert.deepEqual(run({ all: [e('owner', { type: 'owner', op: 'oneOf', ownerIds: [3] })], anyOf }), []);
});

test('U12 entries that are off are ignored, as is an any-of group with every entry off', () => {
  assert.deepEqual(run({ all: [] }), ALL);
  assert.deepEqual(run({ all: [] }, [1, 3]), [1, 3], 'an empty AND keeps every row it looks at');
  assert.deepEqual(run({ all: [e('group', text('is', 'Mineral')), e('qty', num('>', 1200), true)] }), [0, 1, 4]);
  assert.deepEqual(run({ all: [e('qty', num('>', 1200), true), e('name', text('is', 'nothing'), true)] }), ALL);
  assert.deepEqual(run({ all: [], anyOf: [e('name', text('contains', 'pyer'), true)] }), ALL);
  assert.deepEqual(run({ all: [], anyOf: [e('name', text('contains', 'pyer'), true), e('qty', num('>', 1200))] }), [0], 'only the entry that is on counts');
  assert.deepEqual(run({ all: [e('name', text('matches', '('), true)] }), ALL, 'a refused pattern in an entry that is off is not compiled');
});

test('U12 narrowing equals a full run, for every spec that narrows', () => {
  const prev: FilterSpec = { all: [e('group', text('is', 'Mineral'))] };
  const prevRows = run(prev);
  assert.deepEqual(prevRows, [0, 1, 4]);
  const adds: FilterEntry[] = [
    e('qty', num('>', 1000)), e('name', text('contains', 'p')), e('owner', { type: 'owner', op: 'oneOf', ownerIds: [2] }),
    e('single', { type: 'yesno', op: 'no' }), e('issued', { type: 'date', op: 'lastDays', n: 2 }), e('name', text('matches', 'e$')),
  ];
  for (const add of adds) {
    const next: FilterSpec = { all: [...prev.all, add] };
    assert.ok(narrows(prev, next), JSON.stringify(add));
    assert.deepEqual(run(next, prevRows), run(next), JSON.stringify(add));
  }
  // An entry that was off in prev is not part of prev's result: turning it on narrows.
  const withOff: FilterSpec = { all: [...prev.all, e('qty', num('>', 1000), true)] };
  assert.ok(narrows(withOff, { all: [...prev.all, e('qty', num('>', 1000))] }));
});

test('U12 narrows is conservative: a removed entry, an entry turned off, a changed value or a changed any-of group do not narrow', () => {
  const a = e('group', text('is', 'Mineral')), b = e('qty', num('>', 1000));
  const prev: FilterSpec = { all: [a, b], anyOf: [e('name', text('contains', 'p'))] };
  assert.equal(narrows(prev, { all: [a, b], anyOf: [e('name', text('contains', 'p'))] }), true, 'equal specs');
  assert.equal(narrows(prev, { all: [a], anyOf: prev.anyOf! }), false, 'entry removed');
  assert.equal(narrows(prev, { all: [a, { ...b, off: true }], anyOf: prev.anyOf! }), false, 'entry turned off');
  assert.equal(narrows(prev, { all: [a, e('qty', num('>', 500))], anyOf: prev.anyOf! }), false, 'value changed');
  assert.equal(narrows(prev, { all: [a, b], anyOf: [e('name', text('contains', 'py'))] }), false, 'any-of changed');
  assert.equal(narrows(prev, { all: [a, b] }), false, 'any-of removed');
  // An entry that was off in prev may be turned on or stay: it is not part of prev's result.
  assert.equal(narrows({ all: [a, { ...b, off: true }] }, { all: [a, b] }), true);
});

test('U12 patterns: a pattern with a backreference is refused with its text', () => {
  for (const src of ['(a)\\1', '(?<x>a)\\k<x>', '(\\w+) \\1']) {
    const r = compilePattern(src);
    assert.ok(!r.ok, src);
    if (r.ok) continue;
    assert.equal(r.reason, 'backreferences are not supported', src);
    assert.equal(r.text, 'This pattern is not valid: backreferences are not supported.', src);
  }
});

test('U12 patterns: a quantified group that holds a quantifier is refused with its text', () => {
  for (const src of ['(a+)+', '(a*)*', '(.*)*', '(?:a+){2,}', '(\\d+)+$', '(a+)*b', '(x|y+)+', '(a|a)+', '(\\w|\\d)+$']) {
    const r = compilePattern(src);
    assert.ok(!r.ok, src);
    if (r.ok) continue;
    assert.equal(r.reason, 'nested repeats are not supported', src);
    assert.equal(r.text, 'This pattern is not valid: nested repeats are not supported.', src);
  }
});

test('AU-M2 a repeated group with hundreds of branches is refused or compiles in under 50 ms (the overlap check is linear and capped)', () => {
  const han = (from: number, n: number): string[] => Array.from({ length: n }, (_, k) => String.fromCodePoint(from + k));
  // 400 branches (803 characters) are over PATTERN_MAX_CHARS now; 240 (483) still pass far more than MAX_OVERLAP_ATOMS to the check.
  const over = compilePattern(`(${han(0x4e00, 400).join('|')})+`);
  assert.ok(!over.ok && over.reason === 'too_long');
  const big = `(${han(0x4e00, 240).join('|')})+`;
  const t0 = performance.now();
  const r = compilePattern(big);
  const ms = performance.now() - t0;
  assert.ok(!r.ok || ms < 50, `240 branches: ${ms.toFixed(1)} ms`);
  if (!r.ok) assert.equal(r.reason, 'nested repeats are not supported');
  // A repeated group with a few dozen disjoint branches still compiles.
  const small = compilePattern(`(${han(0x5000, 40).join('|')})+`);
  assert.ok(small.ok, 'forty disjoint branches compile');
});

test('AU-I1 the overlap check probes the characters the pattern itself names, so a repeat of two equal non-Latin branches is refused', () => {
  for (const src of ['(一|一)+', '(?:あ|[あい])+$', '(\\u{4e01}|丁)+', '(\\p{sc=Hiragana}|あ)+']) {
    const r = compilePattern(src);
    assert.ok(!r.ok, src);
    if (!r.ok) assert.equal(r.reason, 'nested repeats are not supported', src);
  }
  assert.ok(compilePattern('(一|丁)+').ok, 'two different characters do not overlap');
});

test('U12 patterns: a syntax error is refused with the engine message; a plain pattern compiles, case-insensitive, with no global state', () => {
  for (const src of ['(', '[', '*a', 'a{2,1}']) {
    const r = compilePattern(src);
    assert.ok(!r.ok, src);
    if (r.ok) continue;
    assert.ok(r.reason.length > 0);
    assert.equal(r.text, `This pattern is not valid: ${r.reason}.`);
  }
  for (const src of ['a+b+', '(ab)+', '(a|b)+', '(?:foo|bar)+', '\\(a+\\)', '[\\w.]+', '(\\d{3})+', '(?=a)b', '[a-z]+\\d+', '^tri.*ium$', 'x{2,3}', '(foo|bar)']) {
    const r = compilePattern(src);
    assert.ok(r.ok, src);
    if (!r.ok) continue;
    assert.ok(!r.re.global && !r.re.sticky, 'test() must keep no lastIndex between rows');
  }
  // A lookahead is accepted; where native is not cheap (`(?=a+)` rescans a run of `a` at each start), the
  // linear matcher runs it.
  const la = compilePattern('(?=a+)b');
  assert.ok(la.ok && la.prog !== null);
  assert.deepEqual(run({ all: [e('name', text('matches', '(?=t+r)t'))] }), [0]);
  const t = compilePattern('^tri.*ium$');
  assert.ok(t.ok && t.re.test('TRITANIUM') && t.re.test('Tritanium') && !t.re.test('Pyerite'));
});

test('U12 filterRows: the first refused pattern stops the run with its text; nothing is run', () => {
  const r = filterRows({ all: [e('name', text('contains', 'e')), e('name', text('matches', '(a+)+'))] }, ROWS, { now: NOW });
  assert.deepEqual(r, { ok: false, code: 'pattern_invalid', reason: 'nested repeats are not supported', text: 'This pattern is not valid: nested repeats are not supported.' });
});

// A pattern over PATTERN_MAX_CHARS code points is refused before it is parsed or compiled,
// so its compile time and nesting depth stay bounded (N chosen by measurement: see the commit message).
const TOO_LONG = 'This pattern is too long. Use at most 500 characters.';
test('AU-I1 carry: a pattern of 501 characters is refused with the S09 text before compile; 500 characters are accepted', () => {
  assert.equal(PATTERN_MAX_CHARS, 500);
  const at = 'a'.repeat(500), over = 'a'.repeat(501);
  assert.ok(compilePattern(at).ok, 'N characters are accepted');
  // Compared as a small projection: a failing deepEqual on a compiled Pattern (its program) diffs a large object.
  const refusal = (src: string): unknown => { const c = compilePattern(src); return c.ok ? 'accepted' : { ok: c.ok, reason: c.reason, text: c.text }; };
  assert.deepEqual(refusal(over), { ok: false, reason: 'too_long', text: TOO_LONG });
  assert.deepEqual(filterRows({ all: [e('name', text('matches', over))] }, ROWS, { now: NOW }), { ok: false, code: 'pattern_invalid', reason: 'too_long', text: TOO_LONG });
  assert.equal(matchCond(text('matches', over), 'a'.repeat(600), NOW), false, 'a refused pattern matches nothing');
  // Characters are code points, as the parser reads an atom: 500 emoji are 1 000 UTF-16 units and are accepted, 501 are refused.
  assert.ok(compilePattern('\u{1F600}'.repeat(500)).ok);
  assert.deepEqual(refusal('\u{1F600}'.repeat(501)), { ok: false, reason: 'too_long', text: TOO_LONG });
  // An entry that is off is never compiled, so its length does not matter.
  assert.deepEqual(filterRows({ all: [e('name', text('matches', over), true)] }, ROWS, { now: NOW }), { ok: true, rows: [0, 1, 2, 3, 4] });
});

test('U12 the 200 ms cap: a run whose pattern tests take longer than the cap stops with the S09 text', () => {
  assert.equal(PATTERN_CAP_MS, 200);
  const spec: FilterSpec = { all: [e('name', text('matches', '^tri'))] };
  // The first clock() call is the start (0); every later one says 201 ms have passed: over the cap.
  let calls = 0;
  const slow = () => (calls++ === 0 ? 0 : 201);
  assert.deepEqual(filterRows(spec, ROWS, { now: NOW, clock: slow }),
    { ok: false, code: 'pattern_timeout', text: 'This pattern took too long and was stopped. Try a simpler one.' });
  // Exactly 200 ms is not over the cap.
  calls = 0;
  const edge = () => (calls++ === 0 ? 0 : 200);
  assert.deepEqual(filterRows(spec, ROWS, { now: NOW, clock: edge }), { ok: true, rows: [0] });
  // The cap is a parameter.
  calls = 0;
  const r = filterRows(spec, ROWS, { now: NOW, clock: () => (calls++ === 0 ? 0 : 60), capMs: 50 });
  assert.ok(!r.ok && r.code === 'pattern_timeout');
});

test('U12 the cap counts pattern tests only: a slow clock does not stop a run without a pattern', () => {
  let t = 0;
  const r = filterRows({ all: [e('name', text('contains', 'e')), e('qty', num('>', 0))] }, ROWS, { now: NOW, clock: () => (t += 1_000) });
  assert.deepEqual(r, { ok: true, rows: [1, 2, 3] });
});

test('U12 parseDateValue reads the value in the cell basis; a bad date is null', () => {
  assert.equal(parseDateValue('2026-11-02', 'utc', 'Europe/Warsaw'), Date.UTC(2026, 10, 2));
  assert.equal(parseDateValue('2026-11-02 13:20', 'utc', 'Europe/Warsaw'), Date.UTC(2026, 10, 2, 13, 20));
  // Warsaw is UTC+1 in November: 2 Nov 00:00 local = 1 Nov 23:00 UTC; UTC+2 in July: 10:00 local = 08:00 UTC.
  assert.equal(parseDateValue('2026-11-02', 'local', 'Europe/Warsaw'), Date.UTC(2026, 10, 1, 23, 0));
  assert.equal(parseDateValue('2026-07-01 10:00', 'local', 'Europe/Warsaw'), Date.UTC(2026, 6, 1, 8, 0));
  for (const bad of ['', 'abc', '2026-13-01', '2026-02-30', '2026-11-02 25:00', '02/11/2026', '2026-11-2x']) {
    assert.equal(parseDateValue(bad, 'utc', 'UTC'), null, bad);
  }
});

// ---- date before / after, one rule: the typed day (or minute) is out both ways ---------------------------------------------------
const at = (iso: string): number => Date.parse(iso);
const dateCond = (op: 'before' | 'after', text: string, basis: 'local' | 'utc' = 'utc', tz = 'UTC'): FilterCond => ({ type: 'date', op, ...parseDateRange(text, basis, tz)! });
const hit = (cond: FilterCond, iso: string): boolean => matchCond(cond, at(iso), NOW);

test('date before / after with a date only (UTC): the typed day is out both ways', () => {
  const after = dateCond('after', '2026-11-09'), before = dateCond('before', '2026-11-09');
  for (const [iso, a, b] of [
    ['2026-11-08T23:59:00Z', false, true], ['2026-11-09T00:00:00Z', false, false], ['2026-11-09T00:01:00Z', false, false], ['2026-11-09T23:59:59.999Z', false, false],
    ['2026-11-10T00:00:00Z', true, false], ['2026-11-10T00:01:00Z', true, false],
  ] as const) {
    assert.equal(hit(after, iso), a, `after 2026-11-09: ${iso}`);
    assert.equal(hit(before, iso), b, `before 2026-11-09: ${iso}`);
  }
});

test('date before / after with HH:MM: before = t < that minute, after = t >= the next minute', () => {
  const after = dateCond('after', '2026-11-09 14:05'), before = dateCond('before', '2026-11-09 14:05');
  for (const [iso, a, b] of [
    ['2026-11-09T14:04:59.999Z', false, true], ['2026-11-09T14:05:00Z', false, false], ['2026-11-09T14:05:59.999Z', false, false],
    ['2026-11-09T14:06:00Z', true, false],
  ] as const) {
    assert.equal(hit(after, iso), a, `after 14:05: ${iso}`);
    assert.equal(hit(before, iso), b, `before 14:05: ${iso}`);
  }
});

test('date before / after in the local basis: the day is the zone\'s wall-clock day (Auckland is UTC+13 in November)', () => {
  const after = dateCond('after', '2026-11-09', 'local', 'Pacific/Auckland'), before = dateCond('before', '2026-11-09', 'local', 'Pacific/Auckland');
  // 2026-11-09 in Auckland runs from 2026-11-08T11:00Z to 2026-11-09T11:00Z
  assert.equal(hit(before, '2026-11-08T10:59:00Z'), true);
  assert.equal(hit(before, '2026-11-08T11:00:00Z'), false);
  assert.equal(hit(after, '2026-11-09T10:59:59Z'), false);
  assert.equal(hit(after, '2026-11-09T11:00:00Z'), true);
  // the same text in UTC is another range
  assert.equal(hit(dateCond('after', '2026-11-09'), '2026-11-09T11:00:00Z'), false);
});

test('date before / after on a DST day: the day is 23 h (Auckland, spring forward 2026-09-27) or 25 h (Berlin, fall back 2026-10-25)', () => {
  const nz = parseDateRange('2026-09-27', 'local', 'Pacific/Auckland')!;
  assert.equal(nz.to - nz.value, 23 * H);
  assert.equal(matchCond(dateCond('after', '2026-09-27', 'local', 'Pacific/Auckland'), nz.to - 1, NOW), false);
  assert.equal(matchCond(dateCond('after', '2026-09-27', 'local', 'Pacific/Auckland'), nz.to, NOW), true);
  const de = parseDateRange('2026-10-25', 'local', 'Europe/Berlin')!;
  assert.equal(de.to - de.value, 25 * H);
  assert.equal(matchCond(dateCond('after', '2026-10-25', 'local', 'Europe/Berlin'), de.to - 1, NOW), false);
  assert.equal(matchCond(dateCond('after', '2026-10-25', 'local', 'Europe/Berlin'), de.to, NOW), true);
  assert.equal(matchCond(dateCond('before', '2026-10-25', 'local', 'Europe/Berlin'), de.value, NOW), false);
  assert.equal(matchCond(dateCond('before', '2026-10-25', 'local', 'Europe/Berlin'), de.value - 1, NOW), true);
});

test('an M1-shaped stored date condition (no `to`) reads date-only: the same matches as the filter built today', () => {
  const rows = ['2026-11-08T23:59:00Z', '2026-11-09T00:00:00Z', '2026-11-09T00:01:00Z', '2026-11-09T12:00:00Z', '2026-11-09T23:59:59Z', '2026-11-10T00:00:00Z'];
  for (const op of ['before', 'after'] as const) {
    const fresh = dateCond(op, '2026-11-09');
    const stored = JSON.parse(JSON.stringify({ type: 'date', op, value: (fresh as { value: number }).value })) as FilterCond; // an earlier version saved no `to`
    assert.equal('to' in stored, false);
    const spec = (c: FilterCond): FilterSpec => ({ all: [{ col: 'when', cond: c }] });
    for (const iso of rows) {
      const t = Date.parse(iso);
      assert.equal(matchCond(stored, t, NOW), matchCond(fresh, t, NOW), `${op} ${iso}`);
      assert.equal(evalFilter(spec(stored), { when: t }, NOW), evalFilter(spec(fresh), { when: t }, NOW), `evalFilter ${op} ${iso}`);
    }
  }
  assert.equal(matchCond(JSON.parse('{"type":"date","op":"after","value":' + Date.UTC(2026, 10, 9) + '}') as FilterCond, Date.UTC(2026, 10, 9, 0, 1), NOW), false);
});

test('an M1-stored `after` date read in a local basis on a DST day matches the filter made today (fillDateTo)', () => {
  const cases: [string, string, string][] = [['2026-09-27', 'Pacific/Auckland', '23 h day'], ['2026-04-05', 'Pacific/Auckland', '25 h day'], ['2026-10-25', 'Europe/Warsaw', '25 h day'], ['2026-11-09', 'Pacific/Auckland', 'plain day']];
  for (const [day, tz, why] of cases) {
    const fresh = dateCond('after', day, 'local', tz) as { type: 'date'; op: 'after'; value: number; to: number };
    const stored = JSON.parse(JSON.stringify({ type: 'date', op: 'after', value: fresh.value })) as FilterCond; // an earlier version saved no `to`
    const filled = fillDateTo({ all: [{ col: 'when', cond: stored }], anyOf: [{ col: 'when', cond: stored }] }, 'local', tz);
    assert.equal(dateTo(filled.all[0]!.cond as { value: number; to?: number }), fresh.to, `${day} ${why}: to`);
    assert.equal(dateTo(filled.anyOf![0]!.cond as { value: number; to?: number }), fresh.to, `${day} ${why}: anyOf to`);
    for (const t of [fresh.value, fresh.value + 30 * 60_000, fresh.to - 1, fresh.to - 30 * 60_000, fresh.to, fresh.to + 30 * 60_000, fresh.to + H]) {
      assert.equal(evalFilter(filled, { when: t }, NOW), evalFilter({ all: [{ col: 'when', cond: fresh }] }, { when: t }, NOW), `${day} ${why}: ${new Date(t).toISOString()}`);
    }
  }
  // a spec that already has `to`, a UTC basis and a condition of another kind are left as they are
  const keep: FilterSpec = { all: [{ col: 'when', cond: dateCond('after', '2026-09-27', 'local', 'Pacific/Auckland') }, { col: 'x', cond: { type: 'text', op: 'contains', value: 'a' } }] };
  assert.deepEqual(fillDateTo(keep, 'local', 'Pacific/Auckland'), keep);
  const utc = fillDateTo({ all: [{ col: 'when', cond: { type: 'date', op: 'after', value: Date.UTC(2026, 8, 27) } }] }, 'utc', 'Pacific/Auckland');
  assert.equal(dateTo(utc.all[0]!.cond as { value: number }), Date.UTC(2026, 8, 28));
});

test('parseDateRange: a month and a year end roll over; a bad date is null', () => {
  assert.equal(parseDateRange('2026-12-31', 'utc', 'UTC')!.to, Date.UTC(2027, 0, 1));
  assert.equal(parseDateRange('2028-02-28', 'utc', 'UTC')!.to, Date.UTC(2028, 1, 29));
  assert.equal(parseDateRange('2026-02-30', 'utc', 'UTC'), null);
});

test('the engine runs the same rule over rows (the Items-list path)', () => {
  const rows: FilterRow[] = ['2026-11-08T23:59:00Z', '2026-11-09T00:00:00Z', '2026-11-09T23:59:00Z', '2026-11-10T00:00:00Z'].map((iso) => ({ t: at(iso) }));
  const go = (c: FilterCond): number[] => { const r = filterRows({ all: [{ col: 't', cond: c }] }, rows, { now: NOW }); assert.ok(r.ok); return r.rows; };
  assert.deepEqual(go(dateCond('after', '2026-11-09')), [3]);
  assert.deepEqual(go(dateCond('before', '2026-11-09')), [0]);
});
