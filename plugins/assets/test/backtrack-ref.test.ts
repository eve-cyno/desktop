// The reference backtracker of the cost bound (test/support/backtrack-ref.ts) answers as RegExp(src, 'iv').test
// does, and counts what its header says. test/filter-bound.test.ts checks the estimate against it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refRun } from './support/backtrack-ref.js';
import { BASE, cell, SHAPES } from './support/bound-shapes.js';
import { CLASS_STEP, INTERP_BUDGET, SLOW_STEP } from '../src/logic/filter.js';

/** Cell lengths of the small cells each shape is tried on (test data: the empty cell and short ones; the exponential shapes stay within INTERP_BUDGET). */
const SMALL = [0, 1, 2, 3, 5, 8, 13];
/** What a small cell may end with besides its unit, so that some cells match. */
const ENDS = ['', '!', 'c', 'x', '\n', '!x'];

const native = (src: string, s: string): boolean => new RegExp(src, 'iv').test(s);

test('AU-I1 reference: every shape answers as RegExp(src, "iv").test on small cells', () => {
  const wrong: string[] = [];
  let cases = 0;
  for (const [src, unit, last] of SHAPES) {
    for (const n of SMALL) for (const end of ENDS) {
      const s = cell(unit, n, last) + end;
      const r = refRun(src, s, INTERP_BUDGET);
      cases++;
      if (r.match !== native(src, s)) wrong.push(`${src} on ${JSON.stringify(s)}: ${String(r.match)}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.equal(cases, SHAPES.length * SMALL.length * ENDS.length);
});

test('AU-I1 reference: the hand-counted tiny cases', () => {
  // `a{3}!` on `aaaa`: from start 0 and 1, 3 tests of `a` and one of `!` (4 each); from 2, 3 and 4 the `a` tests run into the end
  // (3, 2, 1): 14.
  assert.deepEqual(refRun('a{3}!', 'aaaa'), { match: false, count: 14 });
  // `a*!` on `aaaa` (`a*` is pinned: `!` cannot be a character `a` matches): from a start with L units left, L matching tests, L + 1
  // exits and one test of `!` (after the first exit, at the end; after the others `!` fails on an `a` the loop matched, which the
  // exit paid for): 2L + 2, over L = 4..0: 30.
  assert.deepEqual(refRun('a*!', 'aaaa'), { match: false, count: 30 });
  // `.*!` on `aaaa` (`.*` is not pinned: `.` matches `!`, so the estimate spreads the paths and charges `!` once per exit): L matching
  // tests, L + 1 exits and L + 1 tests of `!`: 3L + 2, over L = 4..0: 40.
  assert.deepEqual(refRun('.*!', 'aaaa'), { match: false, count: 40 });
  // `[a-z]*!` on `aaaa`: as `a*!` (pinned), a class test costing CLASS_STEP on a short cell: (CLASS_STEP + 1)L + 2, over L = 4..0.
  assert.deepEqual(refRun('[a-z]*!', 'aaaa'), { match: false, count: (CLASS_STEP + 1) * 10 + 2 * 5 });
  // `(?:a|a)b` on `aaa`: from starts 0, 1 and 2 each alternative costs its try, one `a` and one `b` test (2 x (SLOW_STEP + 2)); from
  // the end each costs its try and one `a` test (2 x (SLOW_STEP + 1)).
  assert.deepEqual(refRun('(?:a|a)b', 'aaa'), { match: false, count: 3 * 2 * (SLOW_STEP + 2) + 2 * (SLOW_STEP + 1) });
  // `(?:(?:a*)?)?!` on `aa`. From 0: `a*` takes 2 (2); its exits after 2 and 1 each pass the two groups (1 exit each) and test `!`
  // (4 + 4); the exit after 0 (1) fails the inner group's empty check; the inner group skipped (1) fails the outer one's; the outer
  // group skipped (1) and `!` (1): 14. From 1: 1 + 4 + 1 + 1 + 2 = 9. From 2: the exit after 0 (1), the two skips (1 + 1) and `!`
  // (1): 4. 27 in all.
  assert.deepEqual(refRun('(?:(?:a*)?)?!', 'aa'), { match: false, count: 27 });
  // The limit: the run stops once the count passes it.
  assert.deepEqual(refRun('.*!', 'aaaa', 39).match, null);
  assert.deepEqual(refRun('.*!', 'aaaa', 40), { match: false, count: 40 });
});

/** A seeded pseudo-random source (an LCG, the constants of Numerical Recipes): the same cases on every run. */
function lcg(seed: number): (n: number) => number {
  let x = seed >>> 0;
  return n => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x % n; };
}

/** A random pattern of the parts the reference reads: atoms, classes, assertions, groups, alternations, lookarounds, quantifiers. */
function randomPattern(rnd: (n: number) => number, depth: number): string {
  const atoms = ['a', 'b', '.', '!', '[ab]', '[^a]', '\\w', '\\d', '\\s', '\\W', 'A', '\\p{L}', '[a-z--[b]]'];
  const quants = ['', '', '', '*', '+', '?', '{2}', '{0,2}', '{1,}', '*?', '+?', '??'];
  const term = (): string => {
    const k = rnd(depth > 0 ? 10 : 6);
    if (k < 5) return atoms[rnd(atoms.length)]! + quants[rnd(quants.length)]!;
    if (k === 5) return ['^', '$', '\\b', '\\B'][rnd(4)]!;
    const inner = randomAlts(rnd, depth - 1);
    if (k === 6) return `(?:${inner})${quants[rnd(quants.length)]!}`;
    if (k === 7) return `(${inner})${quants[rnd(quants.length)]!}`;
    return `${['(?=', '(?!', '(?<=', '(?<!'][rnd(4)]!}${inner})`;
  };
  const seqOf = (): string => Array.from({ length: 1 + rnd(3) }, term).join('');
  return seqOf();
}
function randomAlts(rnd: (n: number) => number, depth: number): string {
  return Array.from({ length: 1 + rnd(2) }, () => randomPattern(rnd, depth)).join('|');
}

test('AU-I1 reference: seeded random patterns answer as RegExp(src, "iv").test', t => {
  const rnd = lcg(20261114);
  const chars = ['a', 'b', 'A', '!', ' ', '1', '\n', 'é'];
  const wrong: string[] = [];
  let cases = 0;
  for (let k = 0; k < 600; k++) {
    const src = randomAlts(rnd, 2);
    try { new RegExp(src, 'iv'); } catch { continue; }
    for (let j = 0; j < 8; j++) {
      const s = Array.from({ length: rnd(11) }, () => chars[rnd(chars.length)]!).join('');
      const r = refRun(src, s, INTERP_BUDGET);
      cases++;
      if (r.match !== native(src, s)) wrong.push(`${src} on ${JSON.stringify(s)}: ${String(r.match)}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(cases > 0, 'some random patterns compile');
  t.diagnostic(`${cases} random cases`);
});

test('AU-I1 reference: a surrogate pair is one code point, a lone surrogate one too', () => {
  for (const [src, s] of [['^.$', '\u{1F600}'], ['^..$', '\u{1F600}'], ['^.$', '\uD83D'], ['\\p{L}+!', '\u{20000}\u{20000}!'], ['(?<=\u{1F600})a', '\u{1F600}a'], ['\\b', BASE]] as const) {
    assert.equal(refRun(src, s).match, native(src, s), `${src} on ${JSON.stringify(s)}`);
  }
});
