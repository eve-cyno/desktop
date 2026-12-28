// A `matches pattern` test reads the whole cell, and one run stops at the 200 ms cap on any cell the Items list can give it.
// compilePattern runs a pattern natively only on cells up to the length where its estimated worst cost fits the budget (`native`); a
// longer cell goes to the linear matcher, which reads the clock inside one test. Deterministic: the native cost is
// checked as a count against a reference backtracker (test/support/backtrack-ref.ts), the cap with a clock that counts its reads; the
// real clock only bounds how long a run in a fresh thread may take to answer at all (QUERY_WATCHDOG_MS, the Worker's watchdog).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import {
  ALLOC, BUCKETS, budgetOf, compileFilter, compilePattern, ESTIMATE_WORK, evalFilter, filterRows, matchCond, NATIVE_LENGTHS,
  parsePattern, PATTERN_CAP_MS, PATTERN_MAX_CHARS, type FilterSpec,
} from '../src/logic/filter.js';
import { compileLinear, GUARD_STEPS, MAX_PROGRAM } from '../src/logic/pattern-linear.js';
import { QUERY_WATCHDOG_MS } from '../src/pages/worker-client.js';
import { refRun } from './support/backtrack-ref.js';
import { BASE, cell, SHAPES } from './support/bound-shapes.js';

const FILTER = new URL('../src/logic/filter.js', import.meta.url).href;
/** Above the longest cell the list builds: a Container path is up to ~140 000 units (filter.ts, the cost bound). */
const MAX_CELL = 140_000;
const NESTED = 'nested repeats are not supported';

const nativeOf = (r: ReturnType<typeof compilePattern>): number => (r.ok ? r.native : 0);
const spec = (value: string): FilterSpec => ({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value } }] });

/**
 * The bound check of one native test: null when the reference count of `src` on `s` stays within `steps`, else what went over. When
 * the reference ends within `steps`, its answer must be the native one too.
 */
function overSteps(src: string, s: string, steps: number): string | null {
  const r = refRun(src, s, steps);
  if (r.match === null) return `${src}: the reference passed ${steps} units on ${s.length} units`;
  if (r.match !== new RegExp(src, 'iv').test(s)) return `${src}: the reference answered ${String(r.match)} on ${s.length} units`;
  return null;
}

/**
 * A clock for one run in a fresh thread: 'step' answers 0, 1, 2, ... (one ms a read, so the cap passes at read PATTERN_CAP_MS + 2:
 * the start and 201 more); 'still' always answers 0 (never passes the cap). Either way the thread counts the reads.
 */
type ClockKind = 'step' | 'still';
type Ran = { code: string; rows: number[]; reads: number } | 'hung';

/** One filterRows over `cells` (as rows) in a fresh thread with the given clock; 'hung' when it gives no answer in QUERY_WATCHDOG_MS. */
function inThread(src: string, cells: readonly string[], clock: ClockKind): Promise<Ran> {
  const code = `
    const { parentPort, workerData: d } = require('node:worker_threads');
    import(d.url).then(f => {
      let reads = 0;
      const clock = d.clock === 'step' ? () => reads++ : () => { reads++; return 0; };
      const spec = { all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: d.src } }] };
      const r = f.filterRows(spec, d.cells.map(name => ({ name })), { now: 0, clock });
      parentPort.postMessage({ code: r.ok ? 'ok' : r.code, rows: r.ok ? r.rows : [], reads });
    });`;
  return new Promise(resolve => {
    const w = new Worker(code, { eval: true, workerData: { url: FILTER, src, cells, clock } });
    const timer = setTimeout(() => { void w.terminate(); resolve('hung'); }, QUERY_WATCHDOG_MS);
    w.once('message', (m: Ran) => { clearTimeout(timer); void w.terminate(); resolve(m); });
    w.once('error', e => { clearTimeout(timer); resolve({ code: `error ${String(e)}`, rows: [], reads: 0 }); });
  });
}

/** The reads of a one-cell run the cap stopped inside its test: the start, then one a guard read until the step clock passes the cap. */
const STOPPED_READS = PATTERN_CAP_MS + 2;

test('AU-I1 every accepted shape: on its worst cell of `native` units the reference count stays within the estimate, and the estimate within the budget', t => {
  const over: string[] = [];
  const ratios: [string, number][] = [];
  for (const [src, unit, last] of SHAPES) {
    const r = compilePattern(src);
    if (!r.ok) { assert.equal(r.reason, NESTED, src); continue; }
    if (r.native === 0) continue;
    const s = cell(unit, Math.min(r.native, MAX_CELL), last);
    if (!(r.steps <= budgetOf(r.native))) over.push(`${src}: estimate ${r.steps} over the budget ${budgetOf(r.native)}`);
    const ref = refRun(src, s, r.steps);
    if (ref.match === null) { over.push(`${src}: the reference passed ${r.steps} units on ${s.length} units`); continue; }
    if (ref.match !== new RegExp(src, 'iv').test(s)) over.push(`${src}: the reference answered ${String(ref.match)} on ${s.length} units`);
    ratios.push([src, ref.count / r.steps]);
  }
  ratios.sort((a, b) => b[1] - a[1]);
  t.diagnostic(`reference/estimate, tightest first: ${ratios.map(([s, x]) => `${s} ${x.toFixed(4)}`).join('; ')}`);
  assert.deepEqual(over, []);
});

test('AU-I1 the bound check has teeth: `a{1000}!` handed a tenth of its estimate fails it (gate check)', () => {
  const src = 'a{1000}!';
  const r = compilePattern(src);
  assert.ok(r.ok && r.native > 0);
  const s = cell('a', Math.min(r.native, MAX_CELL));
  assert.equal(overSteps(src, s, r.steps), null);
  assert.notEqual(overSteps(src, s, r.steps / 10), null);
});

test('AU-I1 every accepted shape: one run over its worst cells (native length, one past it, 140 000 units) answers before the watchdog, stopped by the cap or done', async () => {
  const bad: string[] = [];
  for (const [src, unit, last] of SHAPES) {
    const r = compilePattern(src);
    if (!r.ok) continue;
    const n = Math.min(nativeOf(r), MAX_CELL);
    const cells = [...new Set([cell(unit, Math.max(1, n), last), cell(unit, n + 1, last), cell(unit, MAX_CELL, last)])];
    const ran = await inThread(src, cells, 'step');
    if (ran === 'hung') { bad.push(`${src}: no answer in ${QUERY_WATCHDOG_MS} ms`); continue; }
    if (ran.code !== 'ok' && ran.code !== 'pattern_timeout') bad.push(`${src}: ${ran.code}`);
  }
  assert.deepEqual(bad, []);
});

test('AU-I1 the reviewer shapes and the hang.mjs case: answered like native, or refused at compile', async () => {
  const name = 'Caldari Navy Antimatter Charge M (a 46 char name) xx';
  // [pattern, cells, the rows native RegExp(src, 'iv') matches]: known by construction (native takes seconds on these cells).
  const cases: [string, string[], number[]][] = [
    ['^(?:[1\\p{Script=Georgian}]|[2\\p{Lu}])+!', ['Ⴀ'.repeat(24) + 'x', 'Ⴀ'.repeat(24) + '!', 'Ⴀ'.repeat(MAX_CELL) + 'x'], [1]],
    ['^(?:[1\\p{Script=Han}]|[2[\\p{Script=Han}--[中\\u{20000}]]])+!', ['一'.repeat(24), '一'.repeat(24) + '!', '一'.repeat(MAX_CELL)], [1]],
    ['^.{200}(?<=!.*.*.*.*)', ['a'.repeat(250), '!' + 'a'.repeat(250)], [1]],
    ['.*.*.*.*.*.*.*.*!', [name, name + '!', name.repeat(4)], [1]],
  ];
  const bad: string[] = [];
  for (const [src, cells, rows] of cases) {
    const r = compilePattern(src);
    if (!r.ok) { assert.equal(r.text, `This pattern is not valid: ${NESTED}.`, src); continue; }
    const ran = await inThread(src, cells, 'still');
    if (ran === 'hung') { bad.push(`${src}: no answer in ${QUERY_WATCHDOG_MS} ms`); continue; }
    if (ran.code !== 'ok' || JSON.stringify(ran.rows) !== JSON.stringify(rows)) bad.push(`${src}: ${ran.code} ${JSON.stringify(ran.rows)}`);
  }
  assert.deepEqual(bad, []);
});

test('AU-I1 a pattern reads the whole cell: a match that starts past unit 4 000 of a long container path is found', async () => {
  const path = 'Jita IV - Moon 4 - Caldari Navy Assembly Plant > Hangar > Station Container > Box';
  const pad = (n: number): string => 'Freight Container > '.repeat(Math.ceil(n / 20)).slice(0, n);
  const cells = [pad(5000) + path, pad(MAX_CELL - path.length) + path, pad(5000) + 'Jita > Hangar > Station Container', 'a'.repeat(5000) + '!'];
  for (const [src, rows] of [['Jita.*Hangar.*Box', [0, 1]], ['.*Station.*Container.*', [0, 1, 2]], ['.*.*!', [3]]] as const) {
    const ran = await inThread(src, cells, 'still');
    assert.ok(ran !== 'hung', `${src}: no answer in ${QUERY_WATCHDOG_MS} ms`);
    assert.deepEqual({ code: ran.code, rows: ran.rows }, { code: 'ok', rows }, src);
  }
});

test('AU-I1 a costly accepted pattern on a 140 000-unit cell stops as pattern_timeout inside the one test', async () => {
  const src = '.{0,3000}!';
  assert.ok(compilePattern(src).ok, 'accepted');
  const ran = await inThread(src, [cell(BASE, MAX_CELL)], 'step');
  assert.ok(ran !== 'hung', `no answer in ${QUERY_WATCHDOG_MS} ms`);
  // One cell: past the start, every read that moved the step clock over the cap was a read of the guard inside the test.
  assert.deepEqual({ code: ran.code, reads: ran.reads }, { code: 'pattern_timeout', reads: STOPPED_READS });
});

test('AU-I1 a slow accepted pattern reads the clock often enough between native tests: no gap of tests costs more than the budget', () => {
  const src = '.*.*!';
  const r = compilePattern(src);
  assert.ok(r.ok && r.native > 0);
  // Cells of its native length, many more than one gap between two reads.
  const rows = Array.from({ length: 40_000 }, () => ({ name: 'a'.repeat(r.native) }));
  let tests = 0;
  const at: number[] = [];
  const c = compileFilter(spec(src), { now: 0, clock: () => { at.push(tests); return 0; } });
  assert.ok(c.ok);
  for (const row of rows) { c.filter.test(row); tests++; }
  at.push(tests);
  const gaps = at.slice(1).map((x, i) => x - at[i]!);
  const most = Math.max(...gaps);
  assert.ok(most * r.steps <= budgetOf(r.native), `${most} tests of ${r.steps} units between two reads, over the budget ${budgetOf(r.native)}`);
});

test('AU-I1 the ordinary patterns compile and run natively on cells up to at least 1 024 units', () => {
  for (const src of ['.*!', '.*.*!', '\\w+\\w+!', 'tri.*ium', '^tri.*ium$', '^(tri|pye|medium).*(ium|ite|II)$', '\\d+x\\d+!', 'a{1000}!', 'caldari.*charge', 'navy']) {
    assert.ok(compilePattern(src).ok, src);
  }
  for (const src of ['tri.*ium', '^tri.*ium$', 'caldari.*charge', 'navy', '^(tri|pye|medium).*(ium|ite|II)$']) {
    assert.ok(nativeOf(compilePattern(src)) >= 1024, `${src}: native ${nativeOf(compilePattern(src))}`);
  }
});

test('AU-I1 a cell goes to the linear matcher where native is not cheap against it, even when native fits the budget (short cells too)', () => {
  // `.*` eight times: on a 16-unit cell native may take ~7 M steps (inside the budget), the linear matcher ~400. native 0: every cell
  // goes to the linear matcher.
  const src = '.*.*.*.*.*.*.*.*!';
  assert.equal(nativeOf(compilePattern(src)), 0);
  const rows = Array.from({ length: 500 }, (_, i) => ({ name: `Caldari Navy ${i}`.padEnd(16, 'x') }));
  assert.deepEqual(filterRows(spec(src), rows, { now: 0, clock: () => 0 }), { ok: true, rows: [] });
  // Still native where native is cheap: an anchored or literal pattern on any cell.
  assert.equal(nativeOf(compilePattern('^(tri|pye|medium).*(ium|ite|II)$')), NATIVE_LENGTHS[NATIVE_LENGTHS.length - 1]);
});

test('AU-I1 lookarounds: a lookbehind with a variable repeat is refused; any other lookaround is accepted, natively where cheap', () => {
  for (const src of ['(?<=a.*)b', '(?<=!.*.*.*.*)x', '^.{200}(?<=!.*.*.*.*)', '(?<!a+)b', '(?<=(?:ab)*)c', '(?<=a{1,3})b']) {
    const r = compilePattern(src);
    assert.ok(!r.ok && r.reason === NESTED, src);
  }
  for (const src of ['(?<=ab)c', '(?<!x)y', '^(?=.*navy).*charge', '\\bII(?!\\w)']) {
    const r = compilePattern(src);
    assert.ok(r.ok, src);
    assert.ok(nativeOf(r) >= MAX_CELL, `${src}: native ${nativeOf(r)}`);
  }
  // Unanchored, the lookahead runs from every start: quadratic, so not cheap natively on a 140 000-unit cell; the linear matcher runs
  // it there, each lookahead a capped sub-run.
  const r = compilePattern('(?=.*navy).*charge');
  assert.ok(r.ok && nativeOf(r) < MAX_CELL && r.prog !== null, `native ${nativeOf(r)}`);
  const t = filterRows(spec('^(?=.*navy).*charge'), [{ name: 'Caldari Navy Antimatter Charge M' }, { name: 'Navy Cap Booster' }], { now: 0, clock: () => 0 });
  assert.deepEqual(t, { ok: true, rows: [0] });
});

test('AU-I1 the program of the linear matcher is capped: an expansion past it is refused unless native is cheap on every cell', () => {
  const r = compilePattern('(?:a{200}){200}!');
  assert.ok(!r.ok && r.reason === NESTED);
  assert.ok(compilePattern('a{0,5000}!').ok);
});

test('AU-I1 a costly lookahead on a 140 000-unit cell stops as pattern_timeout inside its sub-runs', async () => {
  for (const src of ['(?=.*navy).*charge', '(?=.*navy)(?=.*charge)', '(?<!y)(?=.*a.*a).*b']) {
    assert.ok(compilePattern(src).ok, `${src}: accepted`);
    const ran = await inThread(src, [cell('x', MAX_CELL)], 'step');
    assert.ok(ran !== 'hung', `${src}: no answer in ${QUERY_WATCHDOG_MS} ms`);
    assert.deepEqual({ code: ran.code, reads: ran.reads }, { code: 'pattern_timeout', reads: STOPPED_READS }, src);
  }
});

test('AU-I1 lookaround work that never takes a character step is charged too: sub-runs that match in their first closure are paid for', async () => {
  // 120 lookaheads fill the memo (64 MiB at 140 000 units), so the rest is asked again at each visit. chain(d) nests d lookaheads,
  // each repeating the one below 8 times: 8^d sub-runs per position, each answered in its first closure (`\B` is zero-width). The
  // others: closures of thousands of states (the worst probe found), and 8 000 copies of one lookahead, each a sub-run that answers
  // in its first closure. Each in a fresh thread (the memo is module-global).
  // The probes first written with 130 `(?=.)` are over PATTERN_MAX_CHARS and refused before compile; the ones here are the
  // nearest that fit (`(?=)` is the shortest lookaround). The chain(5) probe cannot both fill the memo and fit: 108 lookaheads (60 MiB) is the most.
  const chain = (d: number): string => (d === 0 ? '(?:\\B)' : `(?=(?:${chain(d - 1)}){8})`);
  for (const src of ['(?=.)'.repeat(130) + '(?!' + chain(5) + ')!', '(?=.)'.repeat(130) + '(?:(?=\\B)){8000}!']) {
    const r = compilePattern(src);
    assert.ok(!r.ok && r.reason === 'too_long', `${src.slice(0, 40)}: refused as too long`);
  }
  const NEST = 5, B = 3000;
  const thousands = `(?:(?!(?:\\B){${B}})|`.repeat(NEST) + ')'.repeat(NEST) + '!';
  const probes = ['(?=)'.repeat(108) + '(?!' + chain(5) + ')!', thousands, '(?=)'.repeat(120) + '(?:(?=\\B)){8000}!'];
  const bad: string[] = [];
  for (const src of probes) {
    assert.ok(compilePattern(src).ok, `${src.slice(0, 40)}: accepted`);
    const ran = await inThread(src, [cell('x', MAX_CELL)], 'step');
    if (ran === 'hung') { bad.push(`${src.slice(0, 40)}: no answer in ${QUERY_WATCHDOG_MS} ms`); continue; }
    if (ran.code !== 'pattern_timeout' || ran.reads !== STOPPED_READS) bad.push(`${src.slice(0, 40)}: ${ran.code} after ${ran.reads} reads`);
  }
  assert.deepEqual(bad, []);
  // The charge itself, on a short cell run to its end (a clock that never passes the cap): at each inner position of `x...x` (`\B`
  // holds) each of the NEST lookaheads is asked once (memoized) and its sub-run visits its B `\B` states before it matches, so the
  // guard is charged at least (positions) x NEST x B. The guard is read once per GUARD_STEPS charged, give or take one charge, and
  // one charge is at most MAX_PROGRAM (a closure visits a state once; the programs of a pattern have MAX_PROGRAM states in all) or a
  // memo array's (cell length + 1) / 16: so it is read at least (charged - GUARD_STEPS) / (GUARD_STEPS + that) times.
  const r = compilePattern(thousands);
  assert.ok(r.ok);
  const lin = compileLinear(parsePattern(thousands).alts);
  assert.ok(lin.ok && lin.prog.looks.length === NEST, 'one lookahead per level');
  // The run below has a clock that never passes the cap, so only its end stops it, and it charges about n x NEST x B guard steps: it
  // stays a short run only while the native length is short. Past 4 096 units it would run toward the watchdog instead.
  assert.ok(r.native <= 4096, `native ${r.native}: the uncapped run on native + 1 units must stay on a short cell`);
  const n = r.native + 1; // the shortest cell the linear matcher runs
  const ran = await inThread(thousands, [cell('x', n)], 'still');
  assert.ok(ran !== 'hung', `no answer in ${QUERY_WATCHDOG_MS} ms`);
  assert.equal(ran.code, 'ok');
  const charged = (n - 1) * NEST * B;
  const least = Math.floor((charged - GUARD_STEPS) / (GUARD_STEPS + Math.max(MAX_PROGRAM, (n + 1) >>> 4)));
  assert.ok(ran.reads >= least, `${ran.reads} clock reads, at least ${least} expected`);
});

test('AU-I1 matchCond and evalFilter run the linear matcher with the cap too: a costly test answers false once the cap is passed', () => {
  const c = cell(BASE, MAX_CELL);
  const cond = { type: 'text', op: 'matches', value: '.{0,3000}!' } as const;
  const now = performance.now;
  for (const run of [() => matchCond(cond, c, 0), () => evalFilter({ all: [{ col: 'name', cond }] }, { name: c }, 0)]) {
    let reads = 0;
    performance.now = () => reads++; // a step clock: the cap passes at read PATTERN_CAP_MS + 2
    try { assert.equal(run(), false); } finally { performance.now = now; }
    assert.equal(reads, STOPPED_READS);
  }
});

// ---- compile work of nested optional groups ---------------------------------------------------------------------------------------
/** `base` wrapped `depth` times by `wrap`, then `tail`. */
const nest = (wrap: (s: string) => string, base: string, tail: string, depth: number): string => {
  let s = base;
  for (let k = 0; k < depth; k++) s = wrap(s);
  return s + tail;
};
/** The deepest nest of `wrap` that fits PATTERN_MAX_CHARS. */
const deepest = (wrap: (s: string) => string, base: string, tail: string): string => {
  let d = 0;
  while ([...nest(wrap, base, tail, d + 1)].length <= PATTERN_MAX_CHARS) d++;
  return nest(wrap, base, tail, d);
};

/**
 * The first compile of `src` in a fresh thread, on the dialog path (`compilePattern`, as filterentry.ts checks a pattern on the page
 * before Apply) or the Worker path (`compileFilter`, as worker/query.ts compiles a query's filter): accepted or not, or 'hung' when it
 * gives no answer in QUERY_WATCHDOG_MS.
 */
function compileInThread(path: 'dialog' | 'worker', src: string): Promise<{ ok: boolean } | 'hung'> {
  const code = `
    const { parentPort, workerData: d } = require('node:worker_threads');
    import(d.url).then(f => {
      const spec = { all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: d.src } }] };
      const r = d.path === 'dialog' ? f.compilePattern(d.src) : f.compileFilter(spec, { now: 0 });
      parentPort.postMessage({ ok: r.ok });
    });`;
  return new Promise(resolve => {
    const w = new Worker(code, { eval: true, workerData: { url: FILTER, path, src } });
    const timer = setTimeout(() => { void w.terminate(); resolve('hung'); }, QUERY_WATCHDOG_MS);
    w.once('message', (m: { ok: boolean }) => { clearTimeout(timer); void w.terminate(); resolve(m); });
    w.once('error', () => { clearTimeout(timer); resolve('hung'); });
  });
}

test('AU-I1 carry: optional groups nested inside each other whose bodies branch stay within the estimate work up to the 500-character cap, on the dialog and the Worker path', async () => {
  // The estimate of how long native may take re-ran every inner group's trial iteration at each level, so its work doubled per level:
  // the first shape took ~0.3 s at 85 characters and over 30 s at ~150, freezing the dialog (page side) or running into the Worker's
  // watchdog. The first two are the worst shapes found; the rest are the variants that cost most once the doubling was gone.
  // The work is metered (Pattern.work) and stops at ESTIMATE_WORK; the passes that close the frames open at that moment add at most
  // PATTERN_MAX_CHARS increments (a distribution array, BUCKETS + ALLOC) in all: one per character of the pattern on average over the
  // pattern, not per frame (one frame may close with several).
  const shapes: [string, (s: string) => string, string, string][] = [
    ['(?:b|…a…)?', s => `(?:b|${s})?`, 'a', ''],
    ['(?:(?:.)?)?…!', s => `(?:${s})?`, '.', '!'],
    ['(?:b…|b)?', s => `(?:b${s}|b)?`, 'a', '!'],
    ['(?:…|b)?', s => `(?:${s}|b)?`, 'a', ''],
    ['(?:…b|b)?', s => `(?:${s}b|b)?`, 'a', ''],
    ['(?:.|…)?', s => `(?:.|${s})?`, '.', '!'],
    ['(?:b|c|…)?', s => `(?:b|c|${s})?`, 'a', ''],
    ['(?:b|(?:c|…)?)?', s => `(?:b|(?:c|${s})?)?`, 'a', '!'],
  ];
  const sources: [string, string][] = shapes.map(([label, wrap, base, tail]) => [label, deepest(wrap, base, tail)]);
  // the depths of the first reports: 11 and 21 levels of the first shape, 20 of the second
  sources.push([shapes[0]![0], nest(shapes[0]![1], 'a', '', 11)], [shapes[0]![0], nest(shapes[0]![1], 'a', '', 21)], [shapes[1]![0], nest(shapes[1]![1], '.', '!', 20)]);
  const most = ESTIMATE_WORK + PATTERN_MAX_CHARS * (BUCKETS + ALLOC);
  const bad: string[] = [];
  for (const [label, src] of sources) {
    const name = `${label} ${[...src].length} chars`;
    assert.ok([...src].length <= PATTERN_MAX_CHARS, `${name}: within the cap`);
    const r = compilePattern(src);
    if (!r.ok) { bad.push(`${name}: refused`); continue; }
    if (!(r.work <= most)) bad.push(`${name}: estimate work ${r.work}, over ${most}`);
    for (const path of ['dialog', 'worker'] as const) {
      const ran = await compileInThread(path, src);
      if (ran === 'hung') bad.push(`${path} ${name}: no answer in ${QUERY_WATCHDOG_MS} ms`);
      else if (!ran.ok) bad.push(`${path} ${name}: refused`);
    }
  }
  assert.deepEqual(bad, []);
});

test('AU-I1 carry: the bounded estimate leaves the native length of ordinary patterns where it was', () => {
  const alt50 = Array.from({ length: 50 }, (_, k) => `name${k}`).join('|');
  const want: [string, number][] = [
    ['Jita.*Hangar.*Box', 64], ['(?=.*navy).*charge', 1024], [alt50, 1 << 16], ['\\p{L}+', 1 << 18],
    ['a'.repeat(500), 1 << 16], ['^' + 'a'.repeat(499), 1 << 18], ['(?:' + Array.from({ length: 45 }, (_, k) => `tritan${k}`).join('|') + ')', 1 << 14],
  ];
  assert.deepEqual(want.map(([src]) => [src, nativeOf(compilePattern(src))]), want);
});

test('AU-I1 carry: the native length counts the depth of optional groups nested in each other, and the reference stays within the estimate there', () => {
  const nest = (d: number): string => '(?:'.repeat(d) + 'a*' + ')?'.repeat(d) + '!';
  const shallow = compilePattern(nest(1)), deep = compilePattern(nest(30));
  assert.ok(shallow.ok && deep.ok);
  // before the fix: depth 30 kept native 4096 and one test on a 4096-unit cell took ~300 ms (depth 40: ~420 ms). V8 retries the inner
  // repeat from every empty step of each enclosing group; the spec's empty check (the reference) does not, so the count alone cannot
  // see the depth: the native length must drop.
  assert.ok(deep.native < shallow.native, `depth 30 (${deep.native}) must not keep the native length of depth 1 (${shallow.native})`);
  assert.ok(deep.native > 0 && deep.steps <= budgetOf(deep.native));
  assert.equal(overSteps(nest(30), 'a'.repeat(Math.min(deep.native, MAX_CELL)), deep.steps), null);
});
