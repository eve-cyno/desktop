// The linear matcher (logic/pattern-linear.ts) answers exactly as native `RegExp(src, 'iv').test`. A differential test:
// generated patterns x generated short strings, a fixed seed, Unicode, case folding, `\p{...}`, `v`-mode set operations,
// anchors and `\b`. Plus the cases the generator might miss, and the page-level path (filterRows on a long cell).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePattern, filterRows, linearMatcher } from '../src/logic/filter.js';
import { compileLinear, MAX_PROGRAM, MEMO_KEEP, memoHeld } from '../src/logic/pattern-linear.js';

/** mulberry32: a small seeded generator, so a failure always comes back. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Kelvin sign U+212A and long s U+017F fold to k and s; Georgian U+10A0 and U+2D00 are a case pair; ẞ U+1E9E folds to ß.
const LITERALS = ['a', 'b', 'A', 'B', 'k', 'K', 's', 'S', 'ſ', 'K', 'é', 'É', 'ß', 'ẞ', '一', '😀', 'Ⴀ', 'ⴀ', ' ', '!', '_', '1',
  '\\.', '\\-', '\\u{1F600}', '\\u00e9', '\\x41', '\\n', '\\t', '\\uD83D\\uDE00', '\\u212A', '\\cJ', '\\0'];
const CLASSES = ['.', '\\w', '\\W', '\\d', '\\D', '\\s', '\\S', '[a-c]', '[^a]', '[ab1]', '[\\w--[a]]', '[\\p{L}&&\\p{Lu}]',
  '[\\p{Ll}--[a-z]]', '\\p{L}', '\\P{L}', '\\p{Lu}', '\\p{Script=Han}', '\\p{Script=Georgian}', '[[a-z]--[aeiou]]', '[^\\p{L}]',
  '[é-ë]', '[\\u{1F600}-\\u{1F64F}]', '[\\b]', '[\\-a]', '[k]', '[^k]', '\\p{Any}', '[\\s\\d]', '[ſ]', '[\\uD83D]'];
const ASSERTS = ['^', '$', '\\b', '\\B'];
const QUANTS = ['', '', '', '*', '+', '?', '{2}', '{1,}', '{0,2}', '{1,3}', '*?', '+?', '??', '{0}', '{2,}?'];
const ALPHABET = ['a', 'b', 'A', 'B', 'k', 'K', 's', 'S', 'ſ', 'é', 'É', 'ë', 'ß', 'ẞ', '一', '😀', 'Ⴀ', 'ⴀ', ' ', '!', '1', '_',
  '\n', '\t', '\b', '\0', '\uD83D', '\uDE00', '-', '.', 'x', 'ﬀ'];

/** Quantifiers of a fixed width (the body of a fixed lookbehind). */
const FIXED_QUANTS = ['', '', '', '{2}', '{0}', '{1}'];
const LOOKS = ['(?=', '(?!', '(?<=', '(?<!'];

/**
 * `looks`: a group may be a lookaround (ahead or behind, positive or negative, nested up to the depth); half of the lookbehinds
 * get a fixed-width body (`fixed`), the rest any body (the matcher runs both; compilePattern refuses a variable one).
 * Without `looks` the random sequence is the one of the first differential (seed 0x5eed_a1), unchanged.
 */
function genPattern(r: () => number, depth: number, o: { looks?: boolean; fixed?: boolean } = {}): string {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const quant = (): string => pick(o.fixed ? FIXED_QUANTS : QUANTS);
  const seq = (): string => {
    let out = '';
    const n = 1 + Math.floor(r() * 4);
    for (let k = 0; k < n; k++) {
      const x = r();
      if (x < 0.38) out += pick(LITERALS) + quant();
      else if (x < 0.66) out += pick(CLASSES) + quant();
      else if (x < 0.78) out += pick(ASSERTS);
      else if (depth < 2 && o.looks && r() < 0.6) {
        const look = pick(LOOKS);
        const fixed = o.fixed || (look.startsWith('(?<') && r() < 0.5);
        out += look + genPattern(r, depth + 1, { looks: true, fixed }) + ')';
      } else if (depth < 2) out += (r() < 0.5 ? '(?:' : '(') + genPattern(r, depth + 1, o) + ')' + quant();
      else out += pick(LITERALS);
    }
    return out;
  };
  const alts = 1 + (r() < 0.3 ? Math.floor(r() * 3) : 0);
  return Array.from({ length: alts }, seq).join('|');
}

function genString(r: () => number): string {
  const n = Math.floor(r() * 9);
  let s = '';
  for (let k = 0; k < n; k++) s += ALPHABET[Math.floor(r() * ALPHABET.length)]!;
  return s;
}

test('AU-I1 differential: the linear matcher answers like native RegExp(src, "iv").test on generated patterns and strings', () => {
  const r = seeded(0x5eed_a1);
  let cases = 0, hits = 0, patterns = 0, invalid = 0, unsupported = 0;
  const bad: string[] = [];
  while (cases < 6000) {
    const src = genPattern(r, 0);
    let re: RegExp;
    try { re = new RegExp(src, 'iv'); } catch { invalid++; continue; }
    if (/\\[1-9]|\\k</.test(src)) continue;
    const lin = linearMatcher(src);
    if (!lin) { unsupported++; continue; }
    patterns++;
    for (let k = 0; k < 12; k++) {
      const s = genString(r);
      const want = re.test(s), got = lin(s);
      cases++;
      if (want) hits++;
      if (want !== got && bad.length < 20) bad.push(`${JSON.stringify(src)} on ${JSON.stringify(s)}: native ${want}, linear ${got}`);
    }
  }
  console.log(`differential: ${cases} cases (${hits} matches) over ${patterns} patterns; ${invalid} generated patterns invalid, ${unsupported} not supported`);
  assert.deepEqual(bad, []);
  assert.equal(unsupported, 0, 'the generator uses only supported syntax');
  assert.ok(hits > cases / 5 && hits < cases - cases / 5, `${hits} of ${cases} match: both answers are well represented`);
});

test('AU-I1 differential: the hand-picked cases (case folding, \\b with folded word characters, surrogates, sets, anchors)', () => {
  const cases: [string, string][] = [
    ['k', 'K'], ['K', 'k'], ['\\bk\\b', ' K '], ['\\Bs', 'aſ'], ['[\\p{Lu}--[A-Z]]', 'É'], ['[\\p{L}&&\\p{Script=Greek}]', 'Ω'],
    ['^😀$', '😀'], ['^.$', '😀'], ['^..$', '😀'], ['^.$', '\uD83D'], ['\\uD83D', '😀'], ['[\\uD83D]', '😀'], ['^\\uD83D\\uDE00$', '😀'],
    ['a$', 'a\n'], ['^a', 'b\na'], ['.', '\n'], ['.', ' '], ['^$', ''], ['\\b', ''], ['\\B', ''], ['x*', ''], ['ß', 'ẞ'],
    ['ﬀ', 'FF'], ['[\\q{abc}]', 'abc'], ['(?:ab|a)(?:c|bc)$', 'abc'], ['(a|b)*c{2,3}d?$', 'ababcc'], ['a{0}b', 'b'],
    ['(?:)*x', 'x'], ['(?:\\b)+a', 'a'], ['Ⴀ', 'ⴀ'], ['\\p{Script=Georgian}+!', 'Ⴀⴀ!'], ['[^\\p{L}]', '😀'], ['\\W', 'K'],
    // Lookarounds: surrogates read backwards, anchors and \b inside, alternatives of other widths behind, nesting, empty bodies.
    ['(?<=😀)a', '😀a'], ['(?<=\\uDE00)a', '😀a'], ['(?<=\\uD83D)a', '\uD83Da'], ['(?<=^)a', 'ba'], ['(?<!^)a', 'ba'], ['(?<=\\b)a', 'b a'],
    ['a(?=$)', 'ab'], ['a(?=$)', 'ba'], ['(?<=a|bc)d', 'bcd'], ['(?<=a|bc)d', 'cd'], ['(?<=(?<=a)b)c', 'abc'], ['(?<=(?<=a)b)c', 'xbc'],
    ['(?=(?=a)a)a', 'a'], ['(?=)', ''], ['(?!)', 'a'], ['(?<=ab{2})c', 'abbc'], ['(?<=K)s', 'kſ'], ['(?<!\\w)ii\\b', 'Large II'],
    ['(?<=(?:ab){2})c', 'ababc'], ['(?=a(?<=^a))', 'a'], ['(?=.*(?<=x)y)z', 'zxy'], ['(?!.*(?<!x)y)z', 'zxy'], ['^(?:(?=a)\\w)+$', 'aa'],
    ['^(?:(?=a)\\w)+$', 'ab'], ['(?<=^.{3})x', 'abcx'], ['(?<=^.{3})x', 'abx'], ['(?<=😀{2})!', '😀😀!'],
  ];
  const bad: string[] = [];
  for (const [src, s] of cases) {
    const lin = linearMatcher(src);
    if (!lin) { if (!src.includes('\\q{')) bad.push(`${src}: not supported`); continue; }
    const want = new RegExp(src, 'iv').test(s);
    if (lin(s) !== want) bad.push(`${JSON.stringify(src)} on ${JSON.stringify(s)}: native ${want}`);
  }
  assert.deepEqual(bad, []);
  assert.equal(linearMatcher('[\\q{abc}]'), null, 'a class with strings is native only');
  assert.ok(linearMatcher('(?=a)b'), 'lookarounds run in the linear matcher (owner 2026-11-06)');
  assert.equal(linearMatcher('(?-i:a)b'), null, 'modifier groups are native only');
});

test('AU-I1 the linear program is capped at MAX_PROGRAM states ({n,m} expanded)', () => {
  const sizeOf = (src: string) => compileLinear([[{ kind: 'atom', src, alts: [], q: { min: 0, max: MAX_PROGRAM } }]]);
  assert.deepEqual(sizeOf('a'), { ok: false, why: 'size' });
  assert.ok(linearMatcher('a{0,5000}!'));
  assert.equal(linearMatcher('(?:a{200}){200}'), null);
});

test('AU-I1 the page path: filterRows on cells past `native` (the linear matcher) answers like native on safe patterns', () => {
  const r = seeded(0xce11);
  const words = ['Jita', 'Hangar', 'Box', 'Station', 'Container', 'Navy', 'Caldari', 'ſ', 'K', '😀', '!', ' > ', 'II', 'x'];
  const pats = ['Jita.*Hangar.*Box', '.*Station.*Container.*', 'navy\\b', '\\bII$', '^caldari', 'k.*😀', '[\\p{Lu}--[A-Z]]', 'x{3,}!', '(?:box|hangar)+ > ii'];
  let compared = 0;
  for (const src of pats) {
    const p = compilePattern(src);
    assert.ok(p.ok, src);
    const rows = Array.from({ length: 20 }, () => {
      let s = '';
      const len = Math.min(p.native, 30_000) + 50 + Math.floor(r() * 400);
      while (s.length < len) s += words[Math.floor(r() * words.length)];
      return { name: s };
    });
    const want = rows.flatMap((row, i) => (new RegExp(src, 'iv').test(row.name) ? [i] : []));
    assert.deepEqual(filterRows({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: src } }] }, rows, { now: 0, capMs: 1e9 }), { ok: true, rows: want }, src);
    compared += rows.length;
  }
  assert.ok(compared >= 180);
});

test('AU-I1 differential with lookarounds: ahead and behind, positive and negative, fixed and variable bodies, nested', () => {
  const r = seeded(0x100c_a1);
  let cases = 0, hits = 0, patterns = 0, behind = 0, nested = 0, unsupported = 0;
  const bad: string[] = [];
  // Only patterns with a lookaround count here (the first differential has the rest).
  while (cases < 6000) {
    const src = genPattern(r, 0, { looks: true });
    if (!/\(\?<?[=!]/.test(src)) continue;
    let re: RegExp;
    try { re = new RegExp(src, 'iv'); } catch { continue; }
    if (/\\[1-9]|\\k</.test(src)) continue;
    const lin = linearMatcher(src);
    if (!lin) { unsupported++; continue; }
    patterns++;
    if (/\(\?<[=!]/.test(src)) behind++;
    if (/\(\?<?[=!][^)]*\(\?<?[=!]/.test(src)) nested++;
    for (let k = 0; k < 12; k++) {
      const s = genString(r);
      const want = re.test(s), got = lin(s);
      cases++;
      if (want) hits++;
      if (want !== got && bad.length < 20) bad.push(`${JSON.stringify(src)} on ${JSON.stringify(s)}: native ${want}, linear ${got}`);
    }
  }
  console.log(`differential with lookarounds: ${cases} cases (${hits} matches) over ${patterns} patterns, each with a lookaround; ${behind} with a lookbehind, ${nested} nested`);
  assert.deepEqual(bad, []);
  assert.equal(unsupported, 0);
  assert.ok(behind > patterns / 4 && nested > patterns / 10, `${behind} / ${nested} of ${patterns}`);
  assert.ok(hits > cases / 5 && hits < cases - cases / 5, `${hits} of ${cases} match`);
});

test('AU-I1 lookarounds (owner 2026-11-06): the review patterns are accepted and answer like native, short and long cells', () => {
  const short = ['Caldari Navy Antimatter Charge M', 'Navy Cap Booster', 'charge NAVY', 'aaab', 'b', 'xx!', 'x!', 'ab!', '!', 'II', 'Large Shield Extender II',
    'IIx', 'navy charge', 'Navycharge', '', 'K!', 'ſ!'];
  const pad = (n: number): string => 'Freight Container > '.repeat(Math.ceil(n / 20)).slice(0, n);
  const pats = ['(?=.*navy).*charge', 'navy(?=.*charge)', '(?=.*navy)(?=.*charge)', '(?=a+)b', '(?!x)\\w+!', '^(?=.*navy).*charge', '\\bII(?!\\w)',
    '(?<=navy )charge', '(?<!x)!', '(?<=(?=n)navy)charge', '(?=(?<!\\w)n)navy'];
  const bad: string[] = [];
  for (const src of pats) {
    const p = compilePattern(src);
    if (!p.ok) { bad.push(`${src}: refused (${p.reason})`); continue; }
    const re = new RegExp(src, 'iv');
    const lin = linearMatcher(src);
    if (!lin) { bad.push(`${src}: the linear matcher cannot run it`); continue; }
    const long = Math.max(3000, Math.min(p.native, 4096) + 100);
    const cells = [...short, ...short.map(s => pad(long) + s), ...short.map(s => s + pad(long))];
    for (const c of cells) if (lin(c) !== re.test(c)) bad.push(`${src} linear on ${JSON.stringify(c.slice(-40))} (${c.length})`);
    const want = cells.flatMap((c, i) => (re.test(c) ? [i] : []));
    const got = filterRows({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: src } }] }, cells.map(name => ({ name })), { now: 0, capMs: 1e9 });
    if (JSON.stringify(got) !== JSON.stringify({ ok: true, rows: want })) bad.push(`${src} filterRows: ${JSON.stringify(got).slice(0, 80)}`);
  }
  assert.deepEqual(bad, []);
  const lb = compilePattern('(?<=navy.*)charge');
  assert.ok(!lb.ok && lb.reason === 'nested repeats are not supported', 'a lookbehind with a variable repeat stays refused');
});

test('AU-I1 the lookaround memo is not held after a test: a run that filled it (64 MiB) leaves at most MEMO_KEEP bytes', () => {
  // 124 lookaheads on a 140 000-unit cell: one memo array of 560 kB each, up to the 64 MiB cap (~120 arrays), taken when the test starts.
  // `(?=)` is the shortest lookaround, so the most of them fit in PATTERN_MAX_CHARS (497 of 500 characters).
  const cell = 'x'.repeat(140_000);
  const r = filterRows({ all: [{ col: 'name', cond: { type: 'text', op: 'matches', value: '(?=)'.repeat(124) + '!' } }] }, [{ name: cell }], { now: 0 });
  assert.ok(r.ok || r.code === 'pattern_timeout', JSON.stringify(r));
  assert.ok(memoHeld() <= MEMO_KEEP, `held ${memoHeld()} bytes`);
  // A small test keeps its arrays (no allocation per test), and answers the same after a release.
  const run = linearMatcher('(?=x!)')!;
  assert.deepEqual([run(cell), run(cell + '!')], [false, true]);
  assert.ok(memoHeld() > 0 && memoHeld() <= MEMO_KEEP, `held ${memoHeld()} bytes`);
  // The release frees arrays from the top index down, so index 0 above was never freed. A lookaround at index 100 had its array
  // released by the run above (only 7 of 560 kB stay): the probe allocates it again and must read only its own answers.
  assert.ok(memoHeld() < 100 * 4 * (cell.length + 1), 'the high index array is not held before the probe');
  const high = linearMatcher('(?=.)'.repeat(100) + '(?=x!)')!;
  assert.deepEqual([high(cell), high(cell + '!')], [false, true]);
  assert.ok(memoHeld() <= MEMO_KEEP, `held ${memoHeld()} bytes`);
});
