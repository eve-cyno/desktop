// Filter conditions of the Items list. Pure: no DOM, no Worker, no host.
// test/filter.test.ts is the contract; the comments are the rules.
//
// Model. A filter is a list of entries ANDed together plus at most one "any of" group (an OR of entries) that is ANDed with the rest.
// An entry is on a column (`col: null` = "Any column") with one condition. An entry with `off: true` is ignored everywhere
// (it is neither true nor false); an any-of group whose entries are all off is ignored.
// A row is a record column id -> value. Missing/empty cells are `null`.

import { S09 } from '../strings.js';
import { compileLinear, GUARD_STEPS, runLinear, type El, type Guard, type Program, type Quant } from './pattern-linear.js';

export type FilterValue = string | number | boolean | null | readonly number[];
export type FilterRow = Readonly<Record<string, FilterValue>>;

/** Text, number, date, owner, place, yes/no plus the in-memory container condition (never saved). */
export type FilterCond =
  | { type: 'text'; op: 'contains' | 'notContains' | 'is' | 'isNot' | 'matches'; value: string }
  | { type: 'number'; op: '=' | '≠' | '>' | '≥' | '<' | '≤'; value: number }
  | { type: 'number'; op: 'between'; lo: number; hi: number }
  /** `before` / `after`: `value` is an instant (epoch ms), already read in the cell basis by parseDateValue. */
  | { type: 'date'; op: 'before' | 'after'; value: number; /** Where `after` starts: the end of the day (date only) or of the minute (with HH:MM) that was typed, in the cell basis; absent in older (date-only) stored filters, which read as a whole day (value + 24 h). */ to?: number }
  | { type: 'date'; op: 'lastDays' | 'lastHours'; n: number }
  /** row value: the owner's character id (number). */
  | { type: 'owner'; op: 'oneOf'; ownerIds: number[] }
  /** row value: number[] = the ids of the place and of every ancestor (children included); matches when any id is in `placeIds`. */
  | { type: 'place'; op: 'in'; placeIds: number[] }
  /** row value: number[] = the item ids of the container chain of the row; matches when `itemId` is in it. Memory only. */
  | { type: 'container'; op: 'is'; itemId: number; holder: number }
  /** row value: boolean. */
  | { type: 'yesno'; op: 'yes' | 'no' };

export interface FilterEntry { col: string | null; cond: FilterCond; off?: boolean }
export interface FilterSpec { all: FilterEntry[]; anyOf?: FilterEntry[] }

export interface FilterOpts {
  now: number;
  /** Monotonic ms clock for the pattern cap; default performance.now. */
  clock?: () => number;
  /** Cap per run for the time spent in `matches pattern` conditions; default PATTERN_CAP_MS (200). */
  capMs?: number;
  /** Only these row indices are looked at (narrowing). The result must equal a full run when the spec narrows the previous one. */
  within?: readonly number[];
}

export const PATTERN_CAP_MS = 200;
/**
 * The longest `matches pattern` value, in characters (code points, as the parser reads an atom); a longer one is refused before it is
 * parsed or compiled. Chosen by measurement: at 500 the costliest shapes (deep nesting, long
 * alternations, many lookarounds, `\p{..}` classes) compile in under ~20 ms once warm (~31 ms at 1 000), and the deepest nesting it
 * allows (249 groups) stays below the depth where compiling throws RangeError even on a 0.5 MB Worker stack (~384 lookaheads, ~512 groups).
 * Optional groups nested inside each other whose bodies branch (`(?:b|(?:b|a)?)?`, `(?:(?:.)?)?!`) once cost the estimate about twice
 * as much per level; it is polynomial now, and ESTIMATE_WORK bounds whatever shape is left.
 */
export const PATTERN_MAX_CHARS = 500;

export type FilterRun =
  | { ok: true; rows: number[] }
  | { ok: false; code: 'pattern_invalid'; reason: string; text: string }
  | { ok: false; code: 'pattern_timeout'; text: string };

const INVALID = (reason: string): { ok: false; reason: string; text: string } => ({ ok: false, reason, text: `This pattern is not valid: ${reason}.` });
export const PATTERN_TIMEOUT_TEXT = 'This pattern took too long and was stopped. Try a simpler one.';
const BACKREF = 'backreferences are not supported';
const NESTED = 'nested repeats are not supported';
/** The `reason` of a pattern over PATTERN_MAX_CHARS; its `text` is S09.errTooLong. */
const TOO_LONG = 'too_long';

// ---- pattern analysis: a small tolerant parser (never throws) that finds backreferences and risky repeats ----
// It runs after the engine accepted the pattern, so it reads valid `v`-mode syntax; the linear matcher (pattern-linear.ts) runs on
// its tree, so an atom is exactly one code point's test: `\uD83D\uDE00` is one atom, as the `v` flag reads it.

const HEX4 = /^[0-9a-fA-F]{4}$/;
/** The tree of `src` (exported for the reference backtracker of the tests, test/support/backtrack-ref.ts). */
export function parsePattern(src: string): { alts: El[][]; backref: boolean } {
  let i = 0, backref = false;
  const readEscape = (): string => {
    const start = i;
    i++; // the backslash
    const c = src[i];
    if (c === undefined) return src.slice(start);
    if (c === 'k' && src[i + 1] === '<') { backref = true; const e = src.indexOf('>', i); i = e < 0 ? src.length : e + 1; return src.slice(start, i); }
    if ((c === 'p' || c === 'P' || c === 'u') && src[i + 1] === '{') { const e = src.indexOf('}', i); i = e < 0 ? src.length : e + 1; return src.slice(start, i); }
    if (c === 'u' && HEX4.test(src.slice(i + 1, i + 5))) {
      const hi = parseInt(src.slice(i + 1, i + 5), 16);
      i += 5;
      // A surrogate pair written as two escapes is one code point under the `v` flag.
      if (hi >= 0xd800 && hi <= 0xdbff && src[i] === '\\' && src[i + 1] === 'u' && HEX4.test(src.slice(i + 2, i + 6))) {
        const lo = parseInt(src.slice(i + 2, i + 6), 16);
        if (lo >= 0xdc00 && lo <= 0xdfff) i += 6;
      }
      return src.slice(start, i);
    }
    if (c === 'x' && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 1, i + 3))) { i += 3; return src.slice(start, i); }
    if (c === 'c' && /^[a-zA-Z]$/.test(src[i + 1] ?? '')) { i += 2; return src.slice(start, i); }
    if (c >= '1' && c <= '9') backref = true;
    i++;
    return src.slice(start, i);
  };
  const readClass = (): string => {
    const start = i;
    i++; // [
    for (let depth = 1; i < src.length && depth > 0;) {
      const c = src[i]!;
      if (c === '\\') { i += 2; continue; }
      if (c === '[') depth++;
      else if (c === ']') depth--;
      i++;
    }
    return src.slice(start, Math.min(i, src.length));
  };
  const readQuant = (): Quant | null => {
    const c = src[i];
    let q: Quant | null = null;
    if (c === '*') { q = { min: 0, max: Infinity }; i++; }
    else if (c === '+') { q = { min: 1, max: Infinity }; i++; }
    else if (c === '?') { q = { min: 0, max: 1 }; i++; }
    else if (c === '{') {
      const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(src.slice(i, i + 24));
      if (m) { const lo = Number(m[1]); q = { min: lo, max: m[2] === undefined ? lo : m[3] === '' ? Infinity : Number(m[3]) }; i += m[0].length; }
    }
    if (q && src[i] === '?') i++; // lazy
    return q;
  };
  const alternatives = (nested: boolean): El[][] => {
    const alts: El[][] = [[]];
    while (i < src.length) {
      const c = src[i]!;
      if (c === ')') { if (nested) return alts; i++; continue; }
      if (c === '|') { alts.push([]); i++; continue; }
      const cur = alts[alts.length - 1]!;
      let el: El;
      if (c === '(') {
        const start = i;
        i++;
        let look = false, mod = false;
        if (src[i] === '?') {
          const n = src[i + 1], n2 = src[i + 2];
          if (n === '=' || n === '!') { look = true; i += 2; }
          else if (n === '<' && (n2 === '=' || n2 === '!')) { look = true; i += 3; }
          else if (n === '<') { const e = src.indexOf('>', i); i = e < 0 ? src.length : e + 1; } // named group
          else { mod = n !== ':'; const e = src.indexOf(':', i); i = e < 0 ? i + 1 : e + 1; } // `?:` and modifiers such as `?i:`
        }
        const inner = alternatives(true);
        if (src[i] === ')') i++;
        el = { kind: look ? 'assert' : 'group', src: src.slice(start, i), alts: inner, q: null, ...(mod ? { mod } : {}) };
      } else if (c === '[') el = { kind: 'atom', src: readClass(), alts: [], q: null };
      else if (c === '\\') {
        const e = readEscape();
        el = { kind: /^\\[bB]$/.test(e) ? 'assert' : 'atom', src: e, alts: [], q: null };
      } else if (c === '^' || c === '$') { i++; el = { kind: 'assert', src: c, alts: [], q: null }; }
      else { const cp = src.codePointAt(i)!; const ch = String.fromCodePoint(cp); i += ch.length; el = { kind: 'atom', src: ch, alts: [], q: null }; }
      if (el.kind !== 'assert' || el.alts.length > 0) el.q = readQuant();
      cur.push(el);
    }
    return alts;
  };
  const alts = alternatives(false);
  return { alts, backref };
}

const variable = (q: Quant | null): boolean => q !== null && q.min !== q.max;
const repeating = (q: Quant | null): boolean => q !== null && q.max > 1;
function hasVariable(el: El): boolean {
  if (variable(el.q)) return true;
  return el.alts.some(a => a.some(hasVariable));
}

interface First { atoms: string[]; nullable: boolean }
function firstOf(branch: readonly El[]): First {
  const atoms: string[] = [];
  for (const el of branch) {
    if (el.kind === 'assert') continue;
    if (el.kind === 'atom') { atoms.push(el.src); if (el.q === null || el.q.min > 0) return { atoms, nullable: false }; continue; }
    let nullable = false;
    for (const a of el.alts) { const f = firstOf(a); atoms.push(...f.atoms); nullable ||= f.nullable; }
    if (!nullable && (el.q === null || el.q.min > 0)) return { atoms, nullable: false };
  }
  return { atoms, nullable: true };
}

/** Compiled atoms (`^(?:atom)$`), shared by every pattern; cleared above 64 entries like regexCache, so it cannot grow without bound. */
const atomRe = new Map<string, RegExp | null>();
function atomRegex(src: string): RegExp | null {
  let r = atomRe.get(src);
  if (r === undefined) {
    if (atomRe.size > 64) atomRe.clear();
    try { r = new RegExp(`^(?:${src})$`, 'iv'); } catch { r = null; }
    atomRe.set(src, r);
  }
  return r;
}
const PROBES: string[] = [];
for (let c = 0; c < 0x300; c++) PROBES.push(String.fromCodePoint(c));
// One letter of each common script, a few symbols, a private-use and a supplementary-plane character.
for (const c of [0x3b1, 0x410, 0x4e2d, 0x1f600, 0x3042, 0x30a2, 0xac00, 0x627, 0x5d0, 0xe01, 0x915, 0xff21, 0x2014, 0x3000, 0xe000, 0x20000]) {
  PROBES.push(String.fromCodePoint(c));
}
/** Characters past the fixed probes that one pattern may add: the ones it names (literally or as `\u{..}`, `\uXXXX`, `\xHH`). */
const MAX_OWN_PROBES = 256;
/** The fixed probes plus the characters the pattern names itself (so `(一|一)+` is seen to overlap). */
function probesFor(src: string): string[] {
  const own = new Set<number>();
  const add = (c: number): void => { if (c >= 0x300 && c <= 0x10ffff && own.size < MAX_OWN_PROBES) own.add(c); };
  for (const ch of src) add(ch.codePointAt(0)!);
  for (const m of src.matchAll(/\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g)) add(parseInt(m[1] ?? m[2] ?? m[3]!, 16));
  const fixed = new Set(PROBES);
  const extra = [...own].map(c => String.fromCodePoint(c)).filter(ch => !fixed.has(ch));
  return extra.length === 0 ? PROBES : PROBES.concat(extra);
}

/**
 * Distinct atoms one pattern's overlap checks may read. Each costs one test per probe (~770); past the limit every check answers
 * "overlaps", so a repeated alternation with more distinct first atoms than this is refused (400 branches took ~460 ms).
 */
const MAX_OVERLAP_ATOMS = 64;

/**
 * The probes each atom of one pattern matches, as a bit set, built on demand. Unknown is null: an atom past the limit, one that does
 * not compile alone, or one that matches no probe (its characters were never tried, so it may overlap anything).
 * `strict` (the cost bound): an atom that may match a character outside the probes (see `inProbes`) matches every probe, so it
 * overlaps everything; the probes alone decided `[1\p{Script=Georgian}]` and `[2\p{Lu}]` were disjoint.
 */
class Overlap {
  private readonly bits = new Map<string, Uint32Array | null>();
  private readonly words: number;
  private readonly set: ReadonlySet<number> | null;
  constructor(private readonly probes: readonly string[], strict: boolean) {
    this.words = (probes.length + 31) >>> 5;
    this.set = strict ? new Set(probes.map(p => p.codePointAt(0)!)) : null;
  }
  private of(src: string): Uint32Array | null {
    let b = this.bits.get(src);
    if (b !== undefined) return b;
    if (this.bits.size >= MAX_OVERLAP_ATOMS) return null;
    if (this.set && !inProbes(src, this.set)) { b = new Uint32Array(this.words).fill(0xffffffff); this.bits.set(src, b); return b; }
    const re = atomRegex(src);
    b = null;
    if (re) {
      const set = new Uint32Array(this.words);
      let any = false;
      for (let k = 0; k < this.probes.length; k++) if (re.test(this.probes[k]!)) { set[k >>> 5]! |= 1 << (k & 31); any = true; }
      b = any ? set : null;
    }
    this.bits.set(src, b);
    return b;
  }
  /** The probes any of `atoms` matches; null when one of them is unknown. */
  union(atoms: readonly string[]): Uint32Array | null {
    const u = new Uint32Array(this.words);
    for (const a of atoms) { const b = this.of(a); if (!b) return null; for (let w = 0; w < this.words; w++) u[w]! |= b[w]!; }
    return u;
  }
  /** Can an atom of `a` and an atom of `b` match the same character? Unknown counts as yes; an empty side as no. */
  meets(a: readonly string[], b: readonly string[]): boolean {
    if (a.length === 0 || b.length === 0) return false;
    const same = new Set(a);
    if (b.some(x => same.has(x))) return true;
    const ua = this.union(a), ub = ua && this.union(b);
    return !ua || !ub || meet(ua, ub);
  }
}
/** One code point of a class or an escape (`\n`, `\x41`, `\u{1F600}`, `\-`); null when it is not one (`\w`, `\p{L}`) or not known. */
function escapeCode(e: string): number | null {
  const c = e[1];
  if (c === undefined) return null;
  const simple: Record<string, number> = { n: 10, r: 13, t: 9, f: 12, v: 11, b: 8, '0': 0 };
  if (e.length === 2 && c in simple) return simple[c]!;
  if (c === 'c' && e.length === 3) return e.charCodeAt(2) & 31;
  if (c === 'u' && e[2] === '{') return parseInt(e.slice(3, -1), 16);
  if ((c === 'x' && e.length === 4) || (c === 'u' && e.length === 6)) return parseInt(e.slice(2), 16);
  if (e.length === 2 && !/[a-zA-Z0-9]/.test(c)) return c.codePointAt(0)!; // an identity escape: `\.`, `\-`, `\]`
  return null;
}

/**
 * Can every character the atom matches be found among the probes? Only then are its probe bits exact (case folding keeps them so:
 * an equivalence class of a probed character has a probed member). Yes: a literal or escaped character that is a probe (and not a
 * surrogate), `\w`, `\d`, `\s`, a class of such characters, `\w`/`\d`/`\s` and ranges below U+0300 (every one is a probe).
 * No: `.`, `\W`, `\D`, `\S`, `\p{...}`, `\P{...}`, a negated or nested class, `--`, `&&`, `\q{...}`, a range that reaches U+0300.
 */
function inProbes(src: string, probes: ReadonlySet<number>): boolean {
  const known = (cp: number | null): cp is number => cp !== null && (cp < 0x300 || (probes.has(cp) && (cp < 0xd800 || cp > 0xdfff)));
  if (src === '.') return false;
  if (src.startsWith('\\')) return /^\\[wds]$/.test(src) || known(escapeCode(src));
  if (!src.startsWith('[')) return known(src.codePointAt(0)!);
  const body = src.slice(1, -1);
  if (body.startsWith('^') || body.includes('--') || body.includes('&&')) return false;
  // Items: a character or an escape; `a-b` is a range.
  const items: (number | 'set' | null)[] = [];
  const dash: boolean[] = [];
  for (let i = 0; i < body.length;) {
    const ch = body[i]!;
    if (ch === '[') return false;
    if (ch === '-' && items.length > 0 && i + 1 < body.length) { dash[items.length] = true; i++; continue; }
    if (ch === '\\') {
      const m = /^\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|c[a-zA-Z]|[\s\S])/.exec(body.slice(i));
      const e = m ? m[0] : body.slice(i);
      i += e.length;
      if (/^\\[wds]$/.test(e)) items.push('set'); else { const cp = escapeCode(e); if (cp === null) return false; items.push(cp); }
      continue;
    }
    const cp = body.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    items.push(cp);
  }
  for (let k = 0; k < items.length; k++) {
    const it = items[k]!;
    if (dash[k]) {
      const lo = items[k - 1]!;
      if (it === 'set' || lo === 'set' || it === null || lo === null || it >= 0x300) return false;
      continue;
    }
    if (it !== 'set' && !known(it)) return false;
  }
  return true;
}

const meet = (a: Uint32Array, b: Uint32Array): boolean => { for (let w = 0; w < a.length; w++) if ((a[w]! & b[w]!) !== 0) return true; return false; };

/**
 * Two branches of an alternation can start with the same character (or one can be empty): inside a repeat that is an ambiguity.
 * Linear in the branches: each branch's first characters are checked against the union of the branches before it.
 */
function overlapping(alts: readonly (readonly El[])[], ov: Overlap): boolean {
  let seen: Uint32Array | null = null;
  for (const branch of alts) {
    const f = firstOf(branch);
    if (f.nullable) return true;
    const mine = ov.union(f.atoms);
    if (!mine) return true;
    if (seen && meet(seen, mine)) return true;
    if (seen) for (let w = 0; w < seen.length; w++) seen[w]! |= mine[w]!; else seen = mine;
  }
  return false;
}

function risky(alts: readonly (readonly El[])[], ov: Overlap): boolean {
  for (const branch of alts) {
    for (const el of branch) {
      if (el.kind === 'atom') continue;
      if (el.kind === 'group' && repeating(el.q) && (el.alts.some(a => a.some(hasVariable)) || (el.alts.length > 1 && overlapping(el.alts, ov)))) return true;
      if (risky(el.alts, ov)) return true;
    }
  }
  return false;
}


// ---- the cost bound ----
// The structural refusals above leave patterns that are still polynomial in the cell length: `.*.*.*!` on a 52-unit name already
// costs ~19 ms, and on a long cell any of them runs for minutes (a Container path is up to ~140 000 units). A test always reads the
// whole cell. The solution is a hybrid: compilePattern estimates the worst work of one native test on a
// cell of each length of NATIVE_LENGTHS and keeps the longest length up to which every estimate fits the budget (`native`); a cell
// up to that length is tested with the native RegExp, a longer one with the linear matcher (pattern-linear.ts), which reads the
// clock inside the test. The linear matcher runs lookarounds as capped sub-runs (supported, capped), so a
// lookaround is never refused for its cost. A pattern it cannot run (a class with strings, a modifier group, a program past its
// cap) is accepted only when native is cheap on every cell; else it is refused (`nested repeats are not supported`).
// The estimate is conservative: in it an atom that may match a character outside the probes overlaps everything (Overlap strict),
// and a lookaround's body is followed by something that may fail; a lookbehind runs backwards, so one with a variable repeat is
// refused (`(?<=!.*.*.*.*)` was estimated forwards and cost 255 ms on 250 units).
//
// The estimate follows, for every start position, the number of backtracking paths at each length consumed (a distribution over
// 0..length, kept in BUCKETS buckets) through the pattern: a fixed atom shifts it; `x*`, `x{lo,hi}` and a repeated group spread
// each path over the lengths they can take, unless what follows pins them (it cannot start with a character they consume, or it is
// `$`, or nothing that can fail follows); an alternation whose branches overlap adds its branches' paths, one whose branches do not
// keeps the largest; a lookaround adds its cost and keeps the paths. Each loop step, character test and failed try costs one unit;
// a step of a bounded quantifier or a try of an alternative SLOW_STEP units. At the top level, once only optional parts are left the
// first path that gets there ends the search, so their full cost is counted once.
// The estimate itself stays polynomial in the pattern: what it reads of the tree alone is kept per compile (Shape), each repeated
// group is probed once per length, and its work is capped (ESTIMATE_WORK), so one compile stays under ~20 ms at PATTERN_MAX_CHARS.

/** Cell lengths the estimate is made for, shortest first. The last is above every cell the list builds. */
export const NATIVE_LENGTHS = [16, 32, 64, 128, 256, 512, 1024, 4096, 16_384, 65_536, 1 << 18] as const;
const LONGEST = NATIVE_LENGTHS[NATIVE_LENGTHS.length - 1];
/**
 * Budget of one test in units, for a cell length of 4 096 or more: a test of a cell of 1 000 units or more runs V8's compiled regexp code
 * (measured here at up to ~0.7 ns a unit: `.*!` on 4 200 units, ~25 M units, 17.6 ms), and a shorter cell costs at most a 16th of it.
 */
export const NATIVE_BUDGET = 40_000_000;
/**
 * Budget for the shorter lengths: the first test of a pattern on a cell under 1 000 units runs V8's regexp interpreter (measured here
 * at up to ~2.2 ns a unit for `.` and up to ~7.6 ns for a class, see CLASS_STEP: `.*.*!` on 256 units, ~8.6 M units, 11.7 ms).
 */
export const INTERP_BUDGET = 10_000_000;
export const budgetOf = (w: number): number => (w >= 4096 ? NATIVE_BUDGET : INTERP_BUDGET);
/** Cost of a step of a bounded quantifier (`?`, `{0,8}`) or of one try of an alternative, against a step of `*` or `+`. */
export const SLOW_STEP = 8;
/**
 * Cost of a step of a class (`[a-z]`, `\w`, `\p{L}`, `[^!]`) against `.` or a letter, at the interpreted lengths: measured here at
 * 2.5 to 7.6 ns a unit against 1.4 to 2.2 for `.` (`[a-z]+[a-z]+!` on 256 units: 43 ms). Compiled code shows no such gap (weight 1).
 */
export const CLASS_STEP = 4;
export const isClass = (src: string): boolean => src.startsWith('[') || /^\\[wWdDsSpP]/.test(src);
/** Elements a scan of what follows reads before it gives up (and answers "may overlap"). */
const FOLLOW_SCAN = 256;
/** Buckets of the length distribution: a cell of W units is followed in steps of W / BUCKETS (exact up to 256). */
export const BUCKETS = 256;
/**
 * The most work the estimates of one compile may do, all NATIVE_LENGTHS together, in buckets: each distribution array allocated
 * counts its buckets plus ALLOC, each pass over one its buckets. Past it the estimate of that length counts as over its budget, so the
 * cells from that length on go to the linear matcher (the target: a compile stays under ~20 ms at
 * PATTERN_MAX_CHARS). Measured here at ~2 to 3.5 ns a bucket once warm, so ~4 to 7 ms, and ~10 to 13 ms for the first compile of a
 * thread. The ordinary patterns fit: 500 literal characters ~1.6 M (`^` and 499 of them ~1.7 M, the most for a chain of atoms),
 * a 50-branch alternation ~1.1 M, `(?=.*navy).*charge` ~30 000, `Jita.*Hangar.*Box` ~12 000. A backstop: the shapes it was set
 * against (optional groups nested inside each other whose bodies branch) are polynomial since the probe memo, but some still reach
 * ~18 M at the cap (`(?:b(?:b(?:…)|b)?|b)?`, ~50 ms).
 * The budget can lower a native length that the estimate alone would allow: the anchored
 * `^(?:x|y|…)$` with 247 one-character branches (499 characters) drops from 262 144 to 65 536, as do the nested shapes above, by
 * one or more NATIVE_LENGTHS. No answer changes: the linear matcher answers as native does, and only cells longer than the lowered
 * length (here over 65 536 units) run linear. A pattern the linear matcher cannot run is refused under the existing rule instead.
 */
export const ESTIMATE_WORK = 2_000_000;
/**
 * The fixed cost of allocating one distribution array, in buckets, whatever its length: in the profile of a compile whose arrays were
 * 17 to 65 buckets long (the short cell lengths) the allocations and their garbage collection took most of the time.
 */
export const ALLOC = 128;

/** What can come right after a point: the atoms that can start it; can it be empty; does it hold `$`, another assertion; too long to read. */
interface Follow { atoms: string[]; nullable: boolean; end: boolean; other: boolean; wide: boolean }
const FREE: Follow = { atoms: [], nullable: true, end: false, other: false, wide: false };
/** After a lookaround's body: the body's last loop is never taken as pinned (a negative or failing lookaround tries every path). */
const OPAQUE: Follow = { atoms: [], nullable: true, end: false, other: true, wide: false };
const isFree = (f: Follow): boolean => f.nullable && !f.end && !f.other && !f.wide;
const mergeFollow = (a: Follow, b: Follow): Follow =>
  ({ atoms: a.atoms.concat(b.atoms), nullable: a.nullable && b.nullable, end: a.end || b.end, other: a.other || b.other, wide: a.wide || b.wide });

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

function atomsIn(el: El, out: string[]): void {
  if (el.kind === 'atom') out.push(el.src);
  else if (el.kind === 'group') for (const a of el.alts) for (const x of a) atomsIn(x, out);
}

/** A class with `\q{...}` strings (`v` flag) can match several strings of several lengths: how many choices to count (at least 2). */
const classChoices = (src: string): number => (src.startsWith('[') && src.includes('\\q{') ? 2 + (src.match(/\|/g)?.length ?? 0) : 1);
const mul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : a * b);
function widths(alts: readonly (readonly El[])[]): [number, number] {
  let lo = Infinity, hi = 0;
  for (const alt of alts) {
    let a = 0, b = 0;
    for (const el of alt) {
      const qmin = el.q?.min ?? 1, qmax = el.q?.max ?? 1;
      if (el.kind === 'assert') continue;
      if (el.kind === 'atom') { if (classChoices(el.src) > 1) b = Infinity; else { a += qmin; b += qmax; } continue; }
      const [x, y] = widths(el.alts);
      a += mul(x, qmin); b += mul(y, qmax);
    }
    lo = Math.min(lo, a); hi = Math.max(hi, b);
  }
  return alts.length === 0 ? [0, 0] : [lo, hi];
}

const mass = (d: Float64Array): number => { let m = 0; for (const x of d) m += x; return m; };
/** Is `d` the single path at 0 a probe starts from? */
const isUnit = (d: Float64Array): boolean => { if (d[0] !== 1) return false; for (let i = 1; i < d.length; i++) if (d[i] !== 0) return false; return true; };
/**
 * One iteration of a repeated group from the single path at 0, under the Follow `inner`: its paths (`once`, never written to) and
 * cost; `whole` when the budget was not passed inside it, nor inside a probe within it (so both are complete); can it branch; its cost
 * as a loop step (at least 1).
 */
interface Probe { inner: Follow; once: Float64Array; cost: number; whole: boolean; branches: boolean; c1: number }

/**
 * What the estimate reads of the pattern's tree alone, the same at every cell length: worked out once per compile and shared by the
 * estimates of all NATIVE_LENGTHS. Worked out at every visit, each costs time in the size of what it scans, so a nest of groups paid it
 * once per level per visit. What follows a point is fixed by where it stands, so a Follow is kept with the `after` it was
 * built on and built again (not kept) when another one is asked for.
 */
class Shape {
  private readonly nexts = new Map<readonly El[], { after: Follow; at: Follow[] }>();
  private readonly inners = new Map<El, { after: Follow; f: Follow }>();
  private readonly ambs = new Map<readonly (readonly El[])[], boolean>();
  private readonly ws = new Map<El, [number, number]>();
  private readonly owns = new Map<El, string[]>();
  /** The work done so far by the estimates of this compile, in buckets (see ESTIMATE_WORK). */
  work = 0;
  constructor(readonly ov: Overlap) {}
  /** What can come after element `k` of `els`, then `after`. */
  next(els: readonly El[], k: number, after: Follow): Follow {
    let e = this.nexts.get(els);
    if (e === undefined) { e = { after, at: [] }; this.nexts.set(els, e); }
    if (e.after !== after) return follow(els, k + 1, after);
    return (e.at[k] ??= follow(els, k + 1, after));
  }
  /** What can come after one iteration of the repeated group `el`: another one, or `after`. */
  inner(el: El, after: Follow): Follow {
    const e = this.inners.get(el);
    if (e !== undefined && e.after === after) return e.f;
    const f = mergeFollow(follow([{ ...el, q: null }], 0, FREE), after);
    if (e === undefined) this.inners.set(el, { after, f });
    return f;
  }
  /** Can two branches of `alts` start with the same character (see overlapping)? */
  amb(alts: readonly (readonly El[])[]): boolean {
    let a = this.ambs.get(alts);
    if (a === undefined) { a = overlapping(alts, this.ov); this.ambs.set(alts, a); }
    return a;
  }
  /** The least and most units one iteration of the group `el` reads. */
  widths(el: El): [number, number] {
    let w = this.ws.get(el);
    if (w === undefined) { w = widths(el.alts); this.ws.set(el, w); }
    return w;
  }
  /** Every atom inside the group `el`. */
  own(el: El): string[] {
    let o = this.owns.get(el);
    if (o === undefined) { o = []; atomsIn(el, o); this.owns.set(el, o); }
    return o;
  }
}

/** The estimate for one cell length; `cost` passes the budget (or turns NaN on overflow) when the pattern does not fit it. */
class Bound {
  cost = 0;
  private readonly n: number;
  private readonly unit: number;
  private readonly classStep: number;
  /** The probe of each repeated group (see probe). */
  private readonly probed = new Map<El, Probe>();
  /** Probes cut short by the budget so far: a probe with one inside it is not whole either (see probe). */
  private cut = 0;
  private readonly ov: Overlap;
  constructor(private readonly shape: Shape, private readonly w: number, readonly budget: number) {
    this.ov = shape.ov;
    this.n = Math.min(w, BUCKETS);
    this.unit = w / this.n;
    this.classStep = budget === INTERP_BUDGET ? CLASS_STEP : 1;
  }
  over(): boolean { return !(this.cost <= this.budget) || this.spent(); }
  /** Has this compile's estimates passed ESTIMATE_WORK? The estimate then counts as over its budget. */
  spent(): boolean { return this.shape.work > ESTIMATE_WORK; }
  private rem(i: number): number { return this.w - i * this.unit; }
  private at(len: number): number { return Math.floor(len / this.unit); }
  private zero(): Float64Array { this.shape.work += this.n + ALLOC; return new Float64Array(this.n + 1); }
  private copy(d: Float64Array): Float64Array { this.shape.work += this.n + ALLOC; return d.slice(); }
  /** The paths in `d`, counted as a pass over its buckets. */
  private mass(d: Float64Array): number { this.shape.work += this.n; return mass(d); }
  /** One path per start position (unanchored), or one at 0. */
  start(anchored: boolean): Float64Array {
    const d = this.zero();
    if (anchored) d[0] = 1; else { d.fill(this.unit); d[this.n] = 1; }
    return d;
  }

  seq(els: readonly El[], d: Float64Array, after: Follow, top: boolean): Float64Array {
    for (let k = 0; k < els.length && !this.over(); k++) d = this.el(els[k]!, d, () => this.shape.next(els, k, after), top);
    return d;
  }

  alts(alts: readonly (readonly El[])[], d: Float64Array, after: Follow, top: boolean): Float64Array {
    if (alts.length === 1) return this.seq(alts[0]!, d, after, top);
    const amb = this.shape.amb(alts);
    const before = this.cost;
    let out: Float64Array | null = null, most = 0;
    for (const alt of alts) {
      const base = this.cost;
      const r = this.seq(alt, this.copy(d), after, top);
      if (!amb) { most = Math.max(most, this.cost - base); this.cost = base; }
      if (!out) out = r;
      else {
        this.shape.work += this.n;
        for (let i = 0; i < out.length; i++) out[i] = amb ? out[i]! + r[i]! : Math.max(out[i]!, r[i]!);
      }
      if (this.over()) break;
    }
    if (!amb) this.cost = before + most;
    this.cost += this.mass(d) * alts.length * SLOW_STEP;
    return out ?? d;
  }

  private el(el: El, d: Float64Array, next: () => Follow, top: boolean): Float64Array {
    const q = el.q;
    if (el.kind === 'assert') {
      this.cost += this.mass(d);
      if (el.alts.length > 0) this.alts(el.alts, this.copy(d), OPAQUE, false);
      return d;
    }
    if (q !== null && q.max === 0) { this.cost += this.mass(d); return d; }
    if (el.kind === 'atom') {
      const choices = classChoices(el.src);
      if (choices > 1 && (q === null ? 1 : q.max) > 1) { this.cost = Infinity; return d; }
      const step = isClass(el.src) ? this.classStep : 1;
      if (q === null || q.min === q.max) return this.fixed(d, q === null ? 1 : q.min, choices, step);
      return this.loop(d, q.min, q.max, 1, 1, (q.max === Infinity ? 1 : SLOW_STEP) * step, [el.src], next(), top);
    }
    if (q === null || (q.min === 1 && q.max === 1)) return this.alts(el.alts, d, next(), top);
    // A repeated group: risky() left only fixed-width branches; one iteration is tried from a single path to see if it can branch.
    const after = next();
    const [wmin, wmax] = this.shape.widths(el);
    const inner = this.shape.inner(el, after);
    const p = this.probe(el, inner);
    if (!p.branches) {
      return this.loop(d, q.min, q.max, wmin, wmax, p.c1, this.shape.own(el), after, top);
    }
    // An iteration can branch (`(?:(?:a|a)b)+`): the paths grow with each one, so follow the iterations until the budget is passed.
    // From the single path at 0 (where a probe starts) the first iteration is the probe itself: its paths and cost are taken from it.
    let cur = d;
    const acc = this.zero();
    const most = wmin > 0 ? Math.min(q.max, Math.floor(this.w / wmin)) : q.min + 1;
    for (let k = 1; k <= most && !this.over(); k++) {
      if (k === 1 && p.whole && isUnit(d)) { cur = this.copy(p.once); this.cost += p.cost; }
      else cur = this.alts(el.alts, cur, inner, false);
      if (k >= q.min) { this.shape.work += this.n; for (let i = 0; i < acc.length; i++) acc[i] = acc[i]! + cur[i]!; }
      if (this.mass(cur) === 0) break;
    }
    return q.min === q.max ? cur : acc;
  }

  /**
   * One iteration of a repeated group tried from a single path at 0 (see Probe). What follows a group is fixed by where it stands,
   * so the answer depends on the group alone and is worked out once per group and cell length. Worked out at every visit, each
   * enclosing group's probe re-ran the probes of every group inside it, so the work doubled per level of optional groups nested
   * inside each other whose bodies branch (`(?:b|(?:b|a)?)?` nested 14 deep took 1.3 s).
   */
  private probe(el: El, inner: Follow): Probe {
    const kept = this.probed.get(el);
    if (kept !== undefined && kept.inner === inner) return kept;
    const before = this.cost, cuts = this.cut;
    const unit = this.zero();
    unit[0] = 1;
    const once = this.alts(el.alts, unit, inner, false);
    const whole = !this.over() && this.cut === cuts;
    const p: Probe = { inner, once, cost: this.cost - before, whole, branches: this.mass(once) > 1, c1: Math.max(1, this.cost - before) };
    this.cost = before;
    // Only a whole probe is kept. Nothing in it was cut short, so its paths and cost depend on the group, `inner` and
    // the cell length alone, and a kept one is what running the probe again to its end gives. A probe cut short by the budget, or holding
    // one that was (the inner probe gives its cost back, so the budget may no longer look passed here), depends on the cost and work
    // spent before it: it is worked out again at the next visit, as before the memo. ESTIMATE_WORK still bounds the time.
    if (!whole) this.cut++;
    else if (kept === undefined) this.probed.set(el, p);
    return p;
  }

  /** `n` characters (`x`, `x{n}`), `choices` strings each, `step` units a character. */
  private fixed(d: Float64Array, n: number, choices: number, step: number): Float64Array {
    const out = this.zero();
    for (let i = 0; i <= this.n; i++) {
      const m = d[i]!;
      if (m === 0) continue;
      const left = this.rem(i);
      if (left < n) { this.cost += m * (left + 1) * step; continue; }
      this.cost += m * n * choices * step;
      const j = i + this.at(n);
      out[j] = out[j]! + m * choices;
    }
    return out;
  }

  /** A loop of `qmin..qmax` iterations of `wmin..wmax` units, `step` units of work each (an atom: 1 unit wide). */
  private loop(d: Float64Array, qmin: number, qmax: number, wmin: number, wmax: number, step: number, own: string[], after: Follow, top: boolean): Float64Array {
    const out = this.zero(), diff = new Float64Array(this.n + 2);
    const free = isFree(after);
    const pinned = free || (!after.wide && !(after.nullable && after.other) && !this.ov.meets(own, after.atoms));
    const lo = mul(qmin, wmin);
    let once = 0;
    for (let i = 0; i <= this.n; i++) {
      const m = d[i]!;
      if (m === 0) continue;
      const left = this.rem(i);
      const its = wmin > 0 ? Math.min(qmax, Math.floor(left / wmin)) : Math.min(qmax, qmin + 1);
      if (its < qmin) { this.cost += m * (its * step + 1); continue; }
      const exits = its - qmin + 1, work = its * step + exits;
      const j0 = i + this.at(lo);
      if (free && top) { this.cost += m * (qmin * step + 1); once = Math.max(once, work); out[j0] = out[j0]! + m; continue; }
      this.cost += m * work;
      if (pinned) { out[j0] = out[j0]! + m; continue; }
      const j1 = i + this.at(Math.min(mul(its, wmax), left)), each = (m * exits) / (j1 - j0 + 1);
      diff[j0] = diff[j0]! + each;
      diff[j1 + 1] = diff[j1 + 1]! - each;
    }
    this.cost += once;
    for (let i = 0, run = 0; i <= this.n; i++) { run += diff[i]!; out[i] = out[i]! + run; }
    return out;
  }
}

/**
 * The deepest nesting of repeated groups that may match nothing (`(?:(?:a*)?)?`), at least 1. The estimate walks such a chain once, but V8
 * retries the inner repeat from every empty step of each enclosing group, so one native test grows about linearly with this depth
 * (measured: `(?:` x D `a*` `)?` x D `!` on a 4 096-unit cell, 87 ms at D 8, 204 ms at D 20, 422 ms at D 40, with the estimate flat at 25 M).
 * The estimate of a length is multiplied by it, so a deep chain gives its long cells to the linear matcher (same answers).
 */
function emptyDepth(alts: readonly (readonly El[])[]): number {
  let max = 1;
  const walk = (as: readonly (readonly El[])[], d: number): void => {
    for (const branch of as) for (const e of branch) {
      const open = e.kind === 'group' && e.q !== null && e.q.min === 0;
      const nd = open ? d + 1 : d;
      if (nd > max) max = nd;
      if (e.alts.length > 0) walk(e.alts, nd);
    }
  };
  walk(alts, 0);
  return max;
}

/** The estimated worst units of one test on a cell of `w` units; above the length's budget (or NaN) when it does not fit. */
function estimate(alts: readonly (readonly El[])[], shape: Shape, w: number): number {
  const b = new Bound(shape, w, budgetOf(w));
  for (const branch of alts) {
    const anchored = branch[0]?.kind === 'assert' && branch[0].src === '^';
    b.seq(branch, b.start(anchored), FREE, true);
    if (b.over()) return b.spent() ? Infinity : b.cost;
  }
  return b.cost;
}

/**
 * Native is kept only while its estimated worst test costs at most this many units per step of the linear matcher's worst test
 * (cell length x program size). A linear step costs ~5 native units here (`.*` eight times then `!` on 37 units: 7 us), and the
 * estimate is a worst case that V8 rarely meets, so native stays on every ordinary pattern up to 1 024 units (`tri.*ium`: 257 a
 * step there) while `.*.*.*.*.*.*.*.*!`, ~17 000 a step at 16 units, runs linear on every cell (500 cells of 16 units: seconds
 * natively, about a millisecond linear).
 */
const CROSSOVER = 512;

/**
 * The longest of NATIVE_LENGTHS up to which every estimate fits its budget and, when the linear matcher can run the pattern
 * (`size`: its program size), stays within CROSSOVER of the linear worst (0: none), and the estimate there.
 */
function nativeLength(alts: readonly (readonly El[])[], ov: Overlap, size: number | null): { native: number; steps: number; work: number } {
  let native = 0, steps = 0;
  const shape = new Shape(ov);
  const depth = emptyDepth(alts);
  for (const w of NATIVE_LENGTHS) {
    const cost = estimate(alts, shape, w) * depth;
    if (!(cost <= budgetOf(w)) || (size !== null && !(cost <= CROSSOVER * w * size))) break;
    native = w; steps = cost;
  }
  return { native, steps, work: shape.work };
}

/** A lookbehind runs backwards, which the estimate does not follow: one with a variable repeat inside is refused. */
function variableLookbehind(alts: readonly (readonly El[])[]): boolean {
  return alts.some(a => a.some(el =>
    (el.kind === 'assert' && /^\(\?<[=!]/.test(el.src) && el.alts.some(x => x.some(hasVariable))) || variableLookbehind(el.alts)));
}

/**
 * A compiled pattern. A cell of up to `native` units is tested with `re` (`steps`: the estimated worst work of one such test);
 * a longer cell with `prog`, the linear matcher. `prog` is null only when `native` covers every cell. `work`: what the estimates of
 * this compile did, in buckets (see ESTIMATE_WORK; read by the tests).
 */
export interface Pattern { re: RegExp; native: number; steps: number; work: number; prog: Program | null }
/** One test of the whole cell; null when `guard` stopped the linear matcher. */
const testPattern = (p: Pattern, s: string, guard: Guard): boolean | null =>
  (s.length <= p.native || p.prog === null ? p.re.test(s) : runLinear(p.prog, s, guard));

/**
 * Compiles a `matches pattern` source (case-insensitive, `v` flag). Refuses, with ok:false:
 *  - a backreference (`\1`, `\k<name>`): reason `backreferences are not supported`;
 *  - a nested quantifier (a repeated group that contains a quantifier, or an alternation whose branches overlap: `(a+)+`, `(a*)*`, `(?:a+){2,}`, `(a|a)+`, `(\w|\d)+$`): reason `nested repeats are not supported`;
 *    a repeated alternation whose branches start with more than MAX_OVERLAP_ATOMS (64) distinct atoms counts as overlapping;
 *    the same reason for a lookbehind with a variable repeat (`(?<=a.*)b`), and for a pattern the linear matcher
 *    cannot run (a class with strings, a modifier group, programs past MAX_PROGRAM states in all) whose native test is not cheap
 *    on every cell (`(?:a{200}){200}`); any other lookaround is accepted (`(?=.*a).*b`: natively where cheap, else linear);
 *  - a syntax error of the engine: reason = the engine's message;
 *  - before any of these, a pattern over PATTERN_MAX_CHARS characters: reason `too_long`, `text` S09.errTooLong
 *    (`This pattern is too long. Use at most 500 characters.`); it is never parsed or compiled.
 * `text` is otherwise `This pattern is not valid: <reason>.`
 * An accepted pattern reads the whole cell: natively up to `native` units, past that with the linear matcher (see the cost bound).
 */
export function compilePattern(src: string): ({ ok: true } & Pattern) | { ok: false; reason: string; text: string } {
  if (tooLong(src)) return { ok: false, reason: TOO_LONG, text: S09.errTooLong(String(PATTERN_MAX_CHARS)) };
  const parsed = parsePattern(src);
  if (parsed.backref) return INVALID(BACKREF);
  let re: RegExp;
  try { re = new RegExp(src, 'iv'); } catch (e) {
    const msg = e instanceof Error ? e.message : 'the pattern cannot be read';
    return INVALID(msg.replace(/^Invalid regular expression: \/[\s\S]*\/[a-z]*: /, '').replace(/\.$/, '') || 'the pattern cannot be read');
  }
  const probes = probesFor(src);
  if (risky(parsed.alts, new Overlap(probes, false))) return INVALID(NESTED);
  if (variableLookbehind(parsed.alts)) return INVALID(NESTED);
  const lin = compileLinear(parsed.alts);
  const { native, steps, work } = nativeLength(parsed.alts, new Overlap(probes, true), lin.ok ? lin.prog.size : null);
  if (!lin.ok && native < LONGEST) return INVALID(NESTED);
  return { ok: true, re, native, steps, work, prog: lin.ok ? lin.prog : null };
}

/** Over PATTERN_MAX_CHARS code points? Counted only when the UTF-16 length alone does not decide it. */
function tooLong(src: string): boolean {
  if (src.length <= PATTERN_MAX_CHARS) return false;
  if (src.length > 2 * PATTERN_MAX_CHARS) return true;
  let n = 0;
  for (const _ of src) if (++n > PATTERN_MAX_CHARS) return true;
  return false;
}

/** A guard that never stops: the differential test only, which must see every answer. */
const UNCAPPED: Guard = { left: Infinity, stop: () => false };
/**
 * For the differential test: the linear matcher of `src` alone (always, whatever the length, with no cap and none of
 * compilePattern's refusals), or null when it cannot run it.
 */
export function linearMatcher(src: string): ((s: string) => boolean) | null {
  const parsed = parsePattern(src);
  if (parsed.backref) return null;
  try { new RegExp(src, 'iv'); } catch { return null; }
  const lin = compileLinear(parsed.alts);
  return lin.ok ? (s: string) => runLinear(lin.prog, s, UNCAPPED) === true : null;
}

/**
 * Reads a date field in the cell basis: `YYYY-MM-DD` (start of that day) or `YYYY-MM-DD HH:MM`, in UTC for basis 'utc' or in
 * `timeZone` for 'local'. Returns the epoch ms, or null when it is not a real date (`Enter a date.`).
 */
export function parseDateValue(text: string, basis: 'local' | 'utc', timeZone: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(wall);
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  if (basis === 'utc') return wall;
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    const offsetAt = (t: number): number => {
      const part: Record<string, number> = {};
      for (const p of fmt.formatToParts(t)) if (p.type !== 'literal') part[p.type] = Number(p.value);
      return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!) - Math.floor(t / 60_000) * 60_000;
    };
    let t = wall;
    for (let k = 0; k < 3; k++) t = wall - offsetAt(t);
    return t;
  } catch { return null; }
}

/**
 * A date field as a range in the cell basis: `value` is its start and `to` the start of what follows it (the next day for `YYYY-MM-DD`, the next minute for
 * `YYYY-MM-DD HH:MM`). `before` takes t < value, `after` takes t >= to: the typed day (or minute) is out both ways. A day is the wall-clock day of the zone,
 * so on a DST day `to - value` is 23 or 25 hours. Null when the text is not a real date.
 */
export function parseDateRange(text: string, basis: 'local' | 'utc', timeZone: string): { value: number; to: number } | null {
  const value = parseDateValue(text, basis, timeZone);
  if (value === null) return null;
  const t = text.trim();
  if (t.length > 10) return { value, to: value + 60_000 };
  const next = new Date(Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10)) + 1)).toISOString().slice(0, 10);
  const to = parseDateValue(next, basis, timeZone);
  return to === null ? null : { value, to };
}

/**
 * An instant as the date field shows it (the inverse of parseDateValue): `YYYY-MM-DD` when it is midnight in the cell basis, else `YYYY-MM-DD HH:MM`.
 * `timeZone` is read for the 'local' basis only.
 */
export function formatDateValue(ms: number, basis: 'local' | 'utc', timeZone: string): string {
  let part: Record<string, string> = {};
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: basis === 'utc' ? 'UTC' : timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    for (const p of fmt.formatToParts(ms)) if (p.type !== 'literal') part[p.type] = p.value;
  } catch { part = {}; }
  if (part.year === undefined) { const iso = new Date(ms).toISOString(); return `${iso.slice(0, 10)}${iso.slice(11, 16) === '00:00' ? '' : ` ${iso.slice(11, 16)}`}`; }
  const date = `${part.year}-${part.month}-${part.day}`;
  return part.hour === '00' && part.minute === '00' ? date : `${date} ${part.hour}:${part.minute}`;
}

const HOUR = 3_600_000;
const regexCache = new Map<string, Pattern | null>();
function cachedPattern(src: string): Pattern | null {
  let r = regexCache.get(src);
  if (r === undefined) {
    if (regexCache.size > 64) regexCache.clear();
    const c = compilePattern(src);
    r = c.ok ? c : null;
    regexCache.set(src, r);
  }
  return r;
}
/**
 * The `matches pattern` test of matchCond and evalFilter: one PATTERN_CAP_MS cap for the whole call, read by the linear matcher
 * inside its tests as in compileFilter; a test it stops answers false (as do the later ones of the call).
 */
function cappedTest(): (src: string, s: string) => boolean {
  let start = -1, over = false;
  const guard: Guard = { left: GUARD_STEPS, stop: () => (over ||= performance.now() - start > PATTERN_CAP_MS) };
  return (src, s) => {
    if (start < 0) start = performance.now();
    const p = over ? null : cachedPattern(src);
    return p !== null && testPattern(p, s, guard) === true;
  };
}

const asText = (v: FilterValue): string | null => (v === null || Array.isArray(v) ? null : String(v));

function textTest(op: 'contains' | 'is', needle: string, value: FilterValue): boolean {
  const s = asText(value);
  if (s === null) return false;
  const a = s.toLowerCase(), b = needle.toLowerCase();
  return op === 'contains' ? a.includes(b) : a === b;
}

/** `match` runs a `matches pattern` test: matchCond and evalFilter compile on demand (cappedTest), filterRows passes its precompiled one; both guarded. */
function matchWith(cond: FilterCond, value: FilterValue, now: number, match: (src: string, s: string) => boolean): boolean {
  switch (cond.type) {
    case 'text': {
      switch (cond.op) {
        case 'contains': return textTest('contains', cond.value, value);
        case 'notContains': return !textTest('contains', cond.value, value);
        case 'is': return textTest('is', cond.value, value);
        case 'isNot': return !textTest('is', cond.value, value);
        case 'matches': { const s = asText(value); return s !== null && match(cond.value, s); }
      }
      return false;
    }
    case 'number': {
      if (typeof value !== 'number' || Number.isNaN(value)) return false;
      switch (cond.op) {
        case '=': return value === cond.value;
        case '≠': return value !== cond.value;
        case '>': return value > cond.value;
        case '≥': return value >= cond.value;
        case '<': return value < cond.value;
        case '≤': return value <= cond.value;
        case 'between': return value >= cond.lo && value <= cond.hi;
      }
      return false;
    }
    case 'date': {
      if (typeof value !== 'number' || Number.isNaN(value)) return false;
      switch (cond.op) {
        case 'before': return value < cond.value; // the start of the day (or minute) that was typed: that day is out
        case 'after': return value >= dateTo(cond); // from the next day (or minute): that day is out too
        case 'lastDays': return value >= now - cond.n * 24 * HOUR && value <= now;
        case 'lastHours': return value >= now - cond.n * HOUR && value <= now;
      }
      return false;
    }
    case 'owner': return typeof value === 'number' && cond.ownerIds.includes(value);
    case 'place': return Array.isArray(value) && (value as readonly number[]).some(id => cond.placeIds.includes(id));
    case 'container': return Array.isArray(value) && (value as readonly number[]).includes(cond.itemId);
    case 'yesno': return cond.op === 'yes' ? value === true : value === false;
  }
}

/**
 * Does one cell value satisfy the condition? (`matches` compiles the pattern with compilePattern; a refused pattern gives false, and
 * so does a test the PATTERN_CAP_MS cap stops.)
 *  text:   case-insensitive; `contains` substring, `is` whole string; the negations are the exact complement of the positive test,
 *          so a null cell (empty) does NOT contain and IS NOT anything (negations true, positives false).
 *  number: null never matches (not even `≠`). `between` is inclusive.
 *  date:   null never matches. before: t < value (the typed day or minute is out); after: t >= value.to (the next day or minute; the typed one is out too); lastDays/lastHours: now - n*unit <= t <= now (both ends inclusive).
 *  owner:  value is in ownerIds. place / container: any id of the chain is in the set / equals itemId. yes/no: strictly true / strictly false.
 */
/**
 * Where `after` starts for a before / after condition: its stored `to`. A stored filter without `to` is from the older dialog, which took a date only, so it
 * reads as a whole day (`value` + 24 h), the same as the filter made today for that day; it is not read as `value` + 1 minute. (On a DST day of a local
 * basis the zone's day is 23 or 25 h; the old value does not say which zone made it, so 24 h stands.)
 */
export function dateTo(cond: { value: number; to?: number }): number {
  return cond.to ?? cond.value + 24 * HOUR;
}

/**
 * A stored spec read in a cell basis: a before / after date condition without `to` (one from the older dialog) gets the `to` the filter made today for that day would have, so on a
 * DST day of a local basis (a 23 h or 25 h day) it matches exactly the same rows. A value that is not a local midnight keeps `value` + 24 h (see dateTo).
 * Returns the same object when nothing needed filling.
 */
export function fillDateTo(spec: FilterSpec, basis: 'local' | 'utc', timeZone: string): FilterSpec {
  const fill = (es: FilterEntry[]): FilterEntry[] => {
    let changed = false;
    const out = es.map((e) => {
      const c = e.cond;
      if (c.type !== 'date' || !('value' in c) || c.to !== undefined) return e;
      const day = formatDateValue(c.value, basis, timeZone);
      const to = day.length === 10 ? parseDateRange(day, basis, timeZone)?.to : undefined;
      if (to === undefined) return e;
      changed = true;
      return { ...e, cond: { ...c, to } };
    });
    return changed ? out : es;
  };
  const all = fill(spec.all), anyOf = spec.anyOf ? fill(spec.anyOf) : undefined;
  if (all === spec.all && anyOf === spec.anyOf) return spec;
  return anyOf ? { ...spec, all, anyOf } : { ...spec, all };
}

export function matchCond(cond: FilterCond, value: FilterValue, now: number): boolean {
  return matchWith(cond, value, now, cappedTest());
}

const isOn = (e: FilterEntry): boolean => e.off !== true;

function entryPasses(e: FilterEntry, row: FilterRow, now: number, match: (src: string, s: string) => boolean): boolean {
  if (e.col !== null) return matchWith(e.cond, row[e.col] ?? null, now, match);
  const values = Object.values(row);
  if (e.cond.type === 'text') {
    const strings = values.filter((v): v is string => typeof v === 'string');
    if (e.cond.op === 'notContains') return !strings.some(s => textTest('contains', (e.cond as { value: string }).value, s));
    if (e.cond.op === 'isNot') return !strings.some(s => textTest('is', (e.cond as { value: string }).value, s));
    return strings.some(s => matchWith(e.cond, s, now, match));
  }
  return values.some(v => matchWith(e.cond, v, now, match));
}

function specPasses(spec: FilterSpec, row: FilterRow, now: number, match: (src: string, s: string) => boolean): boolean {
  for (const e of spec.all) if (isOn(e) && !entryPasses(e, row, now, match)) return false;
  const group = (spec.anyOf ?? []).filter(isOn);
  if (group.length === 0) return true;
  return group.some(e => entryPasses(e, row, now, match));
}

/**
 * Does one row pass the filter? Entries that are off are ignored. "Any column" (col null, text conditions only): the positive
 * conditions pass when ANY string-valued column of the row passes; the negations (`notContains`, `isNot`) pass when NO string column
 * contains / equals (the complement of the positive Any-column test). Its pattern tests share one PATTERN_CAP_MS cap (see matchCond).
 */
export function evalFilter(spec: FilterSpec, row: FilterRow, now: number): boolean {
  return specPasses(spec, row, now, cappedTest());
}

export type FilterFailure =
  | { ok: false; code: 'pattern_invalid'; reason: string; text: string }
  | { ok: false; code: 'pattern_timeout'; text: string };

/** A compiled filter: `test` per row; `timedOut()` turns true once the pattern cap is passed (later tests answer false). */
export interface CompiledFilter { test(row: FilterRow): boolean; timedOut(): boolean }

/**
 * Compiles every pattern of the entries that are on; the first refused one gives ok:false 'pattern_invalid'. Reads `clock()` once for the
 * start of the run, and again after the first pattern test and then after every `every`th: 1 024 for cheap patterns, fewer as the
 * estimated worst native test of the costliest pattern grows (budget / steps), down to every test, so the cap is passed by at most
 * about one native test. The linear matcher also reads it every GUARD_STEPS steps, across its tests and inside one, and
 * stops there. When `clock() - start > capMs` the filter is timed out. Every test reads the whole cell.
 */
export function compileFilter(spec: FilterSpec, o: { now: number; clock?: () => number; capMs?: number }): { ok: true; filter: CompiledFilter } | FilterFailure {
  const patterns = new Map<string, Pattern>();
  let every = 1024;
  for (const e of [...spec.all, ...(spec.anyOf ?? [])]) {
    if (!isOn(e) || e.cond.type !== 'text' || e.cond.op !== 'matches' || patterns.has(e.cond.value)) continue;
    const c = compilePattern(e.cond.value);
    if (!c.ok) return { ok: false, code: 'pattern_invalid', reason: c.reason, text: c.text };
    patterns.set(e.cond.value, c);
    if (c.native > 0) every = Math.max(1, Math.min(every, Math.floor(budgetOf(c.native) / Math.max(1, c.steps))));
  }
  const clock = o.clock ?? (() => performance.now());
  const cap = o.capMs ?? PATTERN_CAP_MS;
  const start = clock();
  let due = 1, over = false;
  const guard: Guard = { left: GUARD_STEPS, stop: () => (over ||= clock() - start > cap) };
  const match = (src: string, s: string): boolean => {
    if (over) return false;
    const hit = testPattern(patterns.get(src)!, s, guard);
    if (hit === null) return false;
    if (--due === 0) { due = every; if (clock() - start > cap) over = true; }
    return hit;
  };
  return { ok: true, filter: { test: row => specPasses(spec, row, o.now, match), timedOut: () => over } };
}

/**
 * The indices of the rows that pass, in row order. Compiles every pattern of the entries that are on first: the first refused
 * pattern gives ok:false 'pattern_invalid' with its `text`. The 200 ms cap: see compileFilter; when it is passed the run stops with
 * ok:false 'pattern_timeout' and `text` `This pattern took too long and was stopped. Try a simpler one.` Rows that never reach a pattern never advance the cap.
 */
export function filterRows(spec: FilterSpec, rows: readonly FilterRow[], o: FilterOpts): FilterRun {
  const c = compileFilter(spec, o);
  if (!c.ok) return c.code === 'pattern_invalid' ? c : { ok: false, code: 'pattern_timeout', text: PATTERN_TIMEOUT_TEXT };
  const f = c.filter;
  const out: number[] = [];
  const visit = (i: number): boolean => {
    const r = rows[i];
    if (r !== undefined && f.test(r)) out.push(i);
    return !f.timedOut();
  };
  if (o.within) { for (const i of o.within) if (!visit(i)) return { ok: false, code: 'pattern_timeout', text: PATTERN_TIMEOUT_TEXT }; }
  else for (let i = 0; i < rows.length; i++) if (!visit(i)) return { ok: false, code: 'pattern_timeout', text: PATTERN_TIMEOUT_TEXT };
  return { ok: true, rows: out };
}

function stable(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(stable).join(',')}]`;
  if (x !== null && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(x) ?? 'null';
}

/**
 * True when `next` can only drop rows from the result of `prev` (so the page may run it over the previous result with `within`).
 * Conservative: every entry that is on in `prev.all` appears (deep-equal, on) in `next.all`, and `anyOf` is deep-equal in both.
 * Added entries narrow; a removed entry, an entry turned off, a changed value or a changed any-of group do not.
 */
export function narrows(prev: FilterSpec, next: FilterSpec): boolean {
  const nextOn = new Set(next.all.filter(isOn).map(e => stable({ col: e.col, cond: e.cond })));
  for (const e of prev.all) if (isOn(e) && !nextOn.has(stable({ col: e.col, cond: e.cond }))) return false;
  return stable(prev.anyOf ?? []) === stable(next.anyOf ?? []);
}
