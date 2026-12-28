// A reference backtracker for the cost bound of `matches pattern`. It runs a pattern the way the ECMAScript
// spec orders the search (RegExpBuiltinExec, RepeatMatcher; irregexp follows the same order) over the plugin's own tree (parsePattern
// in src/logic/filter.ts) and counts what the search does in the units of the estimate's written model (filter.ts, "the cost bound"),
// not in the units of the Bound code: test/filter-bound.test.ts asserts that this count never passes the estimate (`steps`).
//
// The search. Every start position of the text (code point boundaries, the end included) in turn; at each one, the top-level
// alternatives in order. An alternative that starts with `^` is tried at 0 only (the estimate follows it from one path at 0). A
// sequence runs its elements in order (right to left inside a lookbehind, as the spec runs a backward match); each element passes its
// end to a continuation, and a failure there backtracks into the element. Quantifiers are greedy; lazy ones are run greedy too, since
// parsePattern does not keep the `?` (a yes/no answer does not depend on the order, and on a cell with no match the whole tree is
// searched either way). A repeat of one atom is a loop (no recursion per iteration, so a 16 384-unit cell does not overflow the
// stack); a repeat of a group is the spec's RepeatMatcher with its empty check (an iteration that matched nothing once `min` is met
// fails). A lookaround runs its body from the same position (backwards for a lookbehind) and keeps only the yes/no answer.
// Membership of one code point in an atom is asked of `^(?:atom)$` with flags `iv`, as the linear matcher asks it, so case folding,
// `\p{...}` and the `v`-mode set operations agree with JS; a class with strings (`\q{...}`) is tried at each length, longest first.
//
// The charges (the estimate's written model: "each loop step, character test and failed try costs one unit; a step of a bounded
// quantifier or a try of an alternative SLOW_STEP units"; classes CLASS_STEP below 4 096 units):
//  - a test of one atom against the text, matched or not, the end of the text included: 1, or CLASS_STEP for a class (isClass) on a
//    cell under 4 096 units (the interpreted lengths, as the estimate weighs them);
//  - inside a repeat of one atom with min < max, the tests that match cost that weight each, times SLOW_STEP when max is finite (a
//    bounded quantifier); the test that ends the run is the loop's first exit and costs what an exit costs: each exit (the
//    continuation tried after k iterations, k from the most down to min) 1, and a run that ends before min 1 (the failed try);
//    in a pinned loop an exit is also the quick check of what follows (the model: "unless what follows pins them ... a path is not
//    spread"): after an exit below the most, where the next character is one the loop matched, the continuation's first test (an
//    atom or `^` `$` `\b` `\B`) costs nothing when it fails there. A loop that is not pinned spreads its paths, and the estimate
//    charges what follows once per path, so there that test is charged like any other. Pinned is the estimate's rule (filter.ts,
//    Bound.loop): nothing that can fail follows, or what follows is not too long to read, is not both possibly empty and holding an
//    assertion other than `$`, and cannot start with a character the loop consumes. Its follow walk is mirrored below (pinnedLoops);
//    "cannot start with" is answered more strictly than the estimate's probes do (see pinnedLoops), so the reference never takes a
//    loop as pinned that the estimate does not;
//  - a repeat of a group: what its iterations do, plus 1 for each exit (after max iterations, or skipping one more once min is met);
//  - an assertion (`^`, `$`, `\b`, `\B`, a lookaround): 1, plus what a lookaround's body does;
//  - a try of an alternative of a group with two or more: SLOW_STEP (the top-level alternatives are scanned one by one, as the
//    estimate does, with no try charge);
//  - an element repeated `{0}`: 1.
// The run stops once the count passes `limit` (match null): a test asks only whether the count stays within `steps`, so its cost is
// at most the estimates it checks.
import { budgetOf, CLASS_STEP, INTERP_BUDGET, isClass, parsePattern, SLOW_STEP } from '../../src/logic/filter.js';
import type { El } from '../../src/logic/pattern-linear.js';

export interface RefRun {
  /** Does the pattern match somewhere in the text (RegExp(src, 'iv').test)? Null when the count passed the limit first. */
  match: boolean | null;
  /** The units counted: at most the limit plus the last charge when match is null. */
  count: number;
}

const STOP = new Error('backtrack-ref: limit passed');
type Cont = (pos: number) => boolean;

/** `^(?:atom)$` with flags `iv`, per atom source (shared by all runs: the atoms of the tests are few). */
const atomRe = new Map<string, RegExp>();
function atomRegex(src: string): RegExp {
  let re = atomRe.get(src);
  if (re === undefined) { re = new RegExp(`^(?:${src})$`, 'iv'); atomRe.set(src, re); }
  return re;
}
/** Membership of one atom, asked of `^(?:atom)$` once per code point (ASCII in a table, the rest in a map). */
class Member {
  private readonly ascii = new Int8Array(128).fill(-1);
  private readonly other = new Map<number, boolean>();
  constructor(private readonly re: RegExp) {}
  has(cp: number): boolean {
    if (cp < 128) {
      let v = this.ascii[cp]!;
      if (v === -1) { v = this.re.test(String.fromCharCode(cp)) ? 1 : 0; this.ascii[cp] = v; }
      return v === 1;
    }
    let v = this.other.get(cp);
    if (v === undefined) { v = this.re.test(String.fromCodePoint(cp)); this.other.set(cp, v); }
    return v;
  }
}
const members = new Map<string, Member>();
function memberOf(src: string): Member {
  let m = members.get(src);
  if (m === undefined) { m = new Member(atomRegex(src)); members.set(src, m); }
  return m;
}
const WORD = memberOf('\\w');
const isWord = (cp: number): boolean => cp >= 0 && WORD.has(cp);
const withStrings = (src: string): boolean => src.startsWith('[') && src.includes('\\q{');

// ---- Pinned loops: the estimate's rule (filter.ts: follow, Bound.loop), mirrored ----------------------------------------------------
/** What can come right after a point (filter.ts, Follow). */
interface Follow { atoms: string[]; nullable: boolean; end: boolean; other: boolean; wide: boolean }
const FREE: Follow = { atoms: [], nullable: true, end: false, other: false, wide: false };
/** After a lookaround's body (filter.ts, OPAQUE): no loop in it is pinned. */
const OPAQUE: Follow = { atoms: [], nullable: true, end: false, other: true, wide: false };
/** Elements a scan of what follows reads before it answers "may overlap" (filter.ts FOLLOW_SCAN, not exported). */
const FOLLOW_SCAN = 256;
/** Distinct atoms the estimate's overlap checks read before every check answers "overlaps" (filter.ts MAX_OVERLAP_ATOMS, not exported). */
const MAX_OVERLAP_ATOMS = 64;
/** Characters past U+02FF a pattern adds to the estimate's probes (filter.ts MAX_OWN_PROBES, not exported). */
const MAX_OWN_PROBES = 256;
const isFree = (f: Follow): boolean => f.nullable && !f.end && !f.other && !f.wide;
const mergeFollow = (a: Follow, b: Follow): Follow =>
  ({ atoms: a.atoms.concat(b.atoms), nullable: a.nullable && b.nullable, end: a.end || b.end, other: a.other || b.other, wide: a.wide || b.wide });

/** filter.ts `follow`: what can come from element `from` of `els` on, then `after`. */
function follow(els: readonly El[], from: number, after: Follow, scan = { left: FOLLOW_SCAN }): Follow {
  const atoms: string[] = [];
  let end = false, other = false;
  const stop = (nullable: boolean, wide: boolean): Follow => ({ atoms, nullable, end, other, wide });
  for (let k = from; k < els.length; k++) {
    if (--scan.left < 0) return stop(true, true);
    const el = els[k]!;
    if (el.kind === 'assert') { if (el.src === '$') end = true; else other = true; continue; }
    if (el.q !== null && el.q.max === 0) continue;
    if (el.kind === 'atom') { atoms.push(el.src); if (el.q === null || el.q.min > 0) return stop(false, false); continue; }
    let nullable = false;
    for (const alt of el.alts) {
      const f = follow(alt, 0, FREE, scan);
      atoms.push(...f.atoms);
      end ||= f.end; other ||= f.other;
      if (f.wide) return stop(true, true);
      nullable ||= f.nullable;
    }
    if (!nullable && (el.q === null || el.q.min > 0)) return stop(false, false);
  }
  return mergeFollow({ atoms, nullable: true, end, other, wide: false }, after);
}

/** Every code point `src` matches as one atom (`^(?:src)$`, flags `iv`), as a bit set over U+0000..U+10FFFF (shared by all runs). */
const cpSets = new Map<string, Uint32Array>();
function cpSet(src: string): Uint32Array {
  let b = cpSets.get(src);
  if (b === undefined) {
    const re = atomRegex(src);
    b = new Uint32Array(0x110000 >>> 5);
    for (let cp = 0; cp < 0x110000; cp++) if (re.test(String.fromCodePoint(cp))) b[cp >>> 5]! |= 1 << (cp & 31);
    cpSets.set(src, b);
  }
  return b;
}

/**
 * Atoms whose probe bits the estimate takes as exact, a subset of filter.ts `inProbes`: a literal character that is a probe (below
 * U+0300, or one of the first MAX_OWN_PROBES characters past it the pattern names) and not a surrogate; `\w`, `\d`, `\s`; an identity
 * escape of an ASCII character (`\.`); a class that is not negated, holds no escape, nested class, `--` or `&&`, and whose items are
 * such characters and ranges ending below U+0300. The estimate counts any other atom as one that may overlap anything, or may.
 */
function exactAtom(src: string, own: ReadonlySet<number>): boolean {
  const known = (cp: number): boolean => (cp < 0x300 || own.has(cp)) && (cp < 0xd800 || cp > 0xdfff);
  if (src === '.') return false;
  if (src.startsWith('\\')) return /^\\[wds]$/.test(src) || /^\\[!-/:-@[-`{-~]$/.test(src);
  if (!src.startsWith('[')) return known(src.codePointAt(0)!);
  const body = src.slice(1, -1);
  if (body === '' || body.startsWith('^') || /[[\\]|--|&&/.test(body)) return false;
  const cps = [...body].map(ch => ch.codePointAt(0)!);
  for (let i = 0; i < cps.length; i++) {
    if (cps[i] === 0x2d && i > 0 && i + 1 < cps.length) { if (cps[i + 1]! >= 0x300) return false; i++; continue; }
    if (!known(cps[i]!)) return false;
  }
  return true;
}

/**
 * The atom loops of `tree` the estimate takes as pinned (filter.ts Bound.loop: `free || (!wide && !(nullable && other) &&
 * !meets(own, atoms))`), each with the Follow the estimate hands it (Shape.next, Shape.inner, OPAQUE in a lookaround). Here `meets`
 * answers "no" only when every atom on both sides is exact (exactAtom), the pattern has fewer than MAX_OVERLAP_ATOMS distinct atoms,
 * and no code point at all is matched by an atom of each side. For exact atoms the estimate's probe bits are exact, so where this says
 * "no" the estimate does too: a loop pinned here is pinned in the estimate, and one the estimate pins may be taken as spread here (more
 * charged, never less).
 */
function pinnedLoops(src: string, tree: readonly (readonly El[])[]): Set<El> {
  const own = new Set<number>();
  for (const ch of src) { const cp = ch.codePointAt(0)!; if (cp >= 0x300 && own.size < MAX_OWN_PROBES) own.add(cp); }
  const distinct = new Set<string>();
  const collect = (as: readonly (readonly El[])[]): void => {
    for (const a of as) for (const el of a) { if (el.kind === 'atom') distinct.add(el.src); collect(el.alts); }
  };
  collect(tree);
  const tooMany = distinct.size >= MAX_OVERLAP_ATOMS;
  const meets = (a: readonly string[], b: readonly string[]): boolean => {
    if (a.length === 0 || b.length === 0) return false;
    if (b.some(x => a.includes(x))) return true;
    if (tooMany || ![...a, ...b].every(x => exactAtom(x, own))) return true;
    const sa = a.map(cpSet), sb = b.map(cpSet);
    for (let w = 0; w < (0x110000 >>> 5); w++) {
      let x = 0, y = 0;
      for (const s of sa) x |= s[w]!;
      for (const s of sb) y |= s[w]!;
      if ((x & y) !== 0) return true;
    }
    return false;
  };
  const pins = new Set<El>();
  const seq = (els: readonly El[], after: Follow): void => { els.forEach((el, k) => elem(el, follow(els, k + 1, after))); };
  const alts = (as: readonly (readonly El[])[], after: Follow): void => { for (const a of as) seq(a, after); };
  const elem = (el: El, next: Follow): void => {
    const q = el.q;
    if (el.kind === 'assert') { if (el.alts.length > 0) alts(el.alts, OPAQUE); return; }
    if (q !== null && q.max === 0) return;
    if (el.kind === 'atom') {
      const pinned = isFree(next) || (!next.wide && !(next.nullable && next.other) && !meets([el.src], next.atoms));
      if (q !== null && q.min !== q.max && pinned) pins.add(el);
      return;
    }
    if (q === null || (q.min === 1 && q.max === 1)) { alts(el.alts, next); return; }
    alts(el.alts, mergeFollow(follow([{ ...el, q: null }], 0, FREE), next));
  };
  for (const branch of tree) seq(branch, FREE);
  return pins;
}

/** Runs `src` over `s` (see the header); `limit`: stop once the count passes it. */
export function refRun(src: string, s: string, limit = Infinity): RefRun {
  const tree = parsePattern(src);
  if (tree.backref) throw new Error(`backtrack-ref: backreferences are not supported: ${src}`);
  const pins = pinnedLoops(src, tree.alts);
  const len = s.length;
  const classStep = budgetOf(len) === INTERP_BUDGET ? CLASS_STEP : 1;
  let count = 0;
  /** The position of an exit below the most of a pinned loop, whose next character the loop matched (-1: none); any charge clears it. */
  let quick = -1;
  const charge = (n: number): void => { quick = -1; count += n; if (count > limit) throw STOP; };
  /** A first test of a continuation that fails at the quick position: the exit paid for it. */
  const free = (pos: number, ok: boolean): boolean => { if (!ok && quick === pos) { quick = -1; return true; } return false; };

  /** The code point after `pos` (-1 at the end). */
  const after = (pos: number): number => (pos < len ? s.codePointAt(pos)! : -1);
  /** The code point before `pos` (-1 at 0); a surrogate pair is one. */
  const before = (pos: number): number => {
    if (pos <= 0) return -1;
    const lo = s.charCodeAt(pos - 1);
    if (lo >= 0xdc00 && lo <= 0xdfff && pos >= 2) {
      const hi = s.charCodeAt(pos - 2);
      if (hi >= 0xd800 && hi <= 0xdbff) return ((hi - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
    }
    return lo;
  };
  const size = (cp: number): number => (cp > 0xffff ? 2 : 1);

  /** One test of a one-code-point atom at `pos` going `dir`: its end, or -1. Not charged here. */
  const step = (m: Member, pos: number, dir: 1 | -1): number => {
    const cp = dir === 1 ? after(pos) : before(pos);
    if (cp === -1 || !m.has(cp)) return -1;
    return pos + dir * size(cp);
  };

  /** A class with strings at `pos`: its ends, longest first; each length tried costs `w`. */
  const stringEnds = (src: string, pos: number, dir: 1 | -1, w: number): number[] => {
    const ends: number[] = [];
    const most = [...src].length;
    const cps: number[] = [];
    for (let p = pos, k = 0; k < most; k++) {
      const cp = dir === 1 ? after(p) : before(p);
      if (cp === -1) break;
      p += dir * size(cp);
      cps.push(p);
    }
    for (let k = cps.length; k >= 1; k--) {
      charge(w);
      const a = dir === 1 ? pos : cps[k - 1]!, b = dir === 1 ? cps[k - 1]! : pos;
      if (atomRegex(src).test(s.slice(a, b))) ends.push(cps[k - 1]!);
    }
    if (cps.length === 0) charge(w);
    return ends;
  };

  const seq = (els: readonly El[], k: number, pos: number, dir: 1 | -1, c: Cont): boolean => {
    if (k === els.length) return c(pos);
    const el = els[dir === 1 ? k : els.length - 1 - k]!;
    return elem(el, pos, dir, p => seq(els, k + 1, p, dir, c));
  };

  const alts = (as: readonly (readonly El[])[], pos: number, dir: 1 | -1, c: Cont): boolean => {
    if (as.length === 1) return seq(as[0]!, 0, pos, dir, c);
    for (const alt of as) {
      charge(SLOW_STEP);
      if (seq(alt, 0, pos, dir, c)) return true;
    }
    return false;
  };

  const assertion = (el: El, pos: number, dir: 1 | -1, c: Cont): boolean => {
    if (el.alts.length > 0) {
      charge(1);
      const behind = el.src.startsWith('(?<'), negative = el.src.startsWith('(?!') || el.src.startsWith('(?<!');
      const hit = alts(el.alts, pos, behind ? -1 : 1, () => true);
      return hit !== negative && c(pos);
    }
    let ok: boolean;
    switch (el.src) {
      case '^': ok = pos === 0; break;
      case '$': ok = pos === len; break;
      case '\\b': ok = isWord(before(pos)) !== isWord(after(pos)); break;
      case '\\B': ok = isWord(before(pos)) === isWord(after(pos)); break;
      default: throw new Error(`backtrack-ref: unknown assertion ${el.src}`);
    }
    if (!free(pos, ok)) charge(1);
    return ok && c(pos);
  };

  /** A repeat of one one-code-point atom, `w` units a test; `pinned`: its exits are quick checks (see the header). */
  const atomLoop = (m: Member, min: number, max: number, w: number, pinned: boolean, pos: number, dir: 1 | -1, c: Cont): boolean => {
    if (min === max) {
      let p = pos;
      for (let k = 0; k < min; k++) { const q = step(m, p, dir); if (!free(p, q >= 0)) charge(w); if (q < 0) return false; p = q; }
      return c(p);
    }
    // The end after k iterations is pos + dir * k while every character read is one unit; past a surrogate pair they are listed.
    let ends: number[] | null = null;
    const unit = max === Infinity ? w : w * SLOW_STEP;
    let most = 0;
    for (let p = pos; most < max;) {
      const q = step(m, p, dir);
      if (q < 0) break;
      charge(unit);
      if (ends === null && q !== p + dir) { ends = []; for (let k = 0; k <= most; k++) ends.push(pos + dir * k); }
      most++;
      ends?.push(q);
      p = q;
    }
    if (most < min) { charge(1); return false; }
    for (let k = most; k >= min; k--) {
      charge(1);
      const end = ends === null ? pos + dir * k : ends[k]!;
      if (pinned && k < most) quick = end;
      if (c(end)) return true;
    }
    return false;
  };

  /** The spec's RepeatMatcher over `body` (an atom with strings or a group). */
  const repeat = (body: (pos: number, c: Cont) => boolean, min: number, max: number, x: number, c: Cont): boolean => {
    if (max === 0) { charge(1); return c(x); }
    const d: Cont = y => (min === 0 && y === x ? false : repeat(body, min === 0 ? 0 : min - 1, max === Infinity ? max : max - 1, y, c));
    if (body(x, d)) return true;
    if (min !== 0) return false;
    charge(1);
    return c(x);
  };

  const elem = (el: El, pos: number, dir: 1 | -1, c: Cont): boolean => {
    const q = el.q;
    if (el.kind === 'assert') return assertion(el, pos, dir, c);
    if (q !== null && q.max === 0) { charge(1); return c(pos); }
    if (el.kind === 'atom') {
      const w = isClass(el.src) ? classStep : 1;
      if (withStrings(el.src)) {
        const one = (p: number, k: Cont): boolean => { for (const e of stringEnds(el.src, p, dir, w)) if (k(e)) return true; return false; };
        return q === null ? one(pos, c) : repeat(one, q.min, q.max, pos, c);
      }
      return atomLoop(memberOf(el.src), q?.min ?? 1, q?.max ?? 1, w, pins.has(el), pos, dir, c);
    }
    if (el.mod === true) throw new Error(`backtrack-ref: modifier groups are not supported: ${el.src}`);
    if (q === null || (q.min === 1 && q.max === 1)) return alts(el.alts, pos, dir, c);
    return repeat((p, k) => alts(el.alts, p, dir, k), q.min, q.max, pos, c);
  };

  try {
    for (let start = 0; start <= len; start += start < len ? size(after(start)) : 1) {
      for (const branch of tree.alts) {
        quick = -1;
        if (start > 0 && branch[0]?.kind === 'assert' && branch[0].src === '^') continue;
        if (seq(branch, 0, start, 1, () => true)) return { match: true, count };
      }
    }
    return { match: false, count };
  } catch (e) {
    if (e === STOP) return { match: null, count };
    throw e;
  }
}
