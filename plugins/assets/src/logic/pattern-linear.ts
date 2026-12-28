// The linear matcher of `matches pattern`. Pure: no DOM, no Worker, no host. test/filter-linear.test.ts is the contract.
//
// Native RegExp backtracks: on a long cell some accepted patterns cost seconds in one test. logic/filter.ts runs a pattern natively
// only on cells where its estimated worst cost fits the budget; every longer cell comes here. This is a Thompson NFA run the Pike
// way: the set of live states per position, each state at most once, so one test costs at most (cell length) x (program size)
// steps, and the guard reads the clock inside the test, so the 200 ms cap holds even in one long cell. What the guard is charged:
// every state a closure visits, at the end of that closure (all other work of a run is bounded by these visits: a step tests the
// threads the last closures listed), so no work goes unpaid, not even a sub-run that answers in its first closure; and every
// memo array a lookaround allocates.
//
// It reads the pattern tree logic/filter.ts parses (literals, `.`, classes, escapes, `^` `$` without the `m` flag, `\b` `\B`,
// groups, alternation, `*` `+` `?` `{n}` `{n,}` `{n,m}`, lookarounds; greedy and lazy are the same for a yes/no test). Whether one
// code point is in an atom is asked of a native single-character RegExp `^(?:atom)$` with the same flags (`iv`), so case folding,
// `\p{...}` and the `v`-mode set operations agree with JS exactly. Not supported (compileLinear says why; such a pattern may run
// natively only): a class with strings (`\q{...}`), modifier groups (`(?i:...)`), an atom that does not compile alone, and
// programs past MAX_PROGRAM states in all (`{n,m}` is expanded).
//
// Lookarounds (supported, capped). Each lookaround has its own program; a LOOK state is true at a
// position when a sub-run of that program, anchored there, reaches MATCH: forward for a lookahead, backwards over a reversed
// program for a lookbehind (so any lookbehind runs; logic/filter.ts refuses one with a variable repeat by rule). A sub-run is
// asked once per lookaround and position in one test (memoized), nested lookarounds the same way one level deeper, and every
// sub-run's closures are charged to the same guard, so a stop ends the whole test. Past the memo's cap a lookaround is asked again at
// each visit, so nested copies (`(?=(?:(?=...){8}))`) may cost (copies)^(depth) sub-runs per position: paid for, so stopped in time.

export interface Quant { min: number; max: number }
/** One element of a parsed pattern; `mod`: a modifier group (`(?i:...)`, `(?-i:...)`). */
export interface El { kind: 'atom' | 'assert' | 'group'; src: string; alts: El[][]; q: Quant | null; mod?: boolean }

/** States of one program at most (`a{0,5000}` takes 10 000). */
export const MAX_PROGRAM = 16_384;
/** Code points above ASCII remembered per atom; the map is cleared when it is full. */
const MEMBER_CACHE = 1024;
/** Steps (states a closure visits) between two reads of the guard. */
export const GUARD_STEPS = 4096;

/** Membership of one atom, asked of `^(?:atom)$` with flags `iv` and remembered (ASCII in a table, the rest in a bounded map). */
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
    if (v === undefined) {
      if (this.other.size >= MEMBER_CACHE) this.other.clear();
      v = this.re.test(String.fromCodePoint(cp));
      this.other.set(cp, v);
    }
    return v;
  }
}
/** `\b` reads word characters as JS does with `iv` (U+017F and U+212A count, by case folding). */
const WORD = new Member(new RegExp('^\\w$', 'iv'));
const isWord = (cp: number): boolean => cp >= 0 && WORD.has(cp);

const CHAR = 0, SPLIT = 1, JMP = 2, BOL = 3, EOL = 4, WORDB = 5, NOTWORDB = 6, MATCH = 7, LOOK = 8;

export interface Program {
  readonly op: Uint8Array;
  /** SPLIT: both targets; JMP: x; LOOK: x = the lookaround's index in `looks`. */
  readonly x: Int32Array;
  readonly y: Int32Array;
  readonly member: readonly (Member | null)[];
  /** Every top-level alternative starts with `^`: no thread starts past position 0. */
  readonly anchored: boolean;
  /** Every lookaround of the pattern (one array, shared by the main program and every sub-program). */
  readonly looks: readonly Look[];
  /** States of the main program and every lookaround's program together (at most MAX_PROGRAM). */
  readonly size: number;
}
/** One lookaround: its body's program (reversed for a lookbehind) and its kind. */
export interface Look { prog: Program; behind: boolean; negative: boolean }

type Why = 'strings' | 'modifiers' | 'atom' | 'size';
export type LinearCompile = { ok: true; prog: Program } | { ok: false; why: Why };

/** Cleared above 256 entries; atoms are shared by every program. */
const members = new Map<string, Member | null>();
function memberOf(src: string): Member | null {
  let m = members.get(src);
  if (m === undefined) {
    if (members.size > 256) members.clear();
    try { m = new Member(new RegExp(`^(?:${src})$`, 'iv')); } catch { m = null; }
    members.set(src, m);
  }
  return m;
}

class Unsupported { constructor(readonly why: Why) {} }

/** States one element takes once, with no quantifier, in its own program (a lookaround: one LOOK state; saturates past the cap). */
function sizeOne(el: El): number {
  if (el.kind === 'atom' || el.kind === 'assert') return 1;
  if (el.mod) throw new Unsupported('modifiers');
  return sizeAlts(el.alts);
}
function sizeEl(el: El): number {
  const one = sizeOne(el), q = el.q;
  if (q === null || one === 0) return one;
  const extra = q.max === Infinity ? one + 2 : (q.max - q.min) * (one + 1);
  return Math.min(q.min * one + extra, MAX_PROGRAM + 1);
}
function sizeAlts(alts: readonly (readonly El[])[]): number {
  let n = 2 * (alts.length - 1);
  for (const alt of alts) for (const el of alt) n = Math.min(n + sizeEl(el), MAX_PROGRAM + 1);
  return n;
}

/** Builds the program of a parsed pattern, or says why it cannot (the caller then runs it natively or refuses it). */
export function compileLinear(alts: readonly (readonly El[])[]): LinearCompile {
  const ctx: Build = { looks: [], byEl: new Map(), total: 0 };
  let prog: Program;
  try { prog = build(alts, false, ctx); } catch (e) { if (e instanceof Unsupported) return { ok: false, why: e.why }; throw e; }
  return { ok: true, prog };
}

/** One pattern's build: its lookarounds (one program per lookaround element, however often `{n,m}` copies it) and the states so far. */
interface Build { looks: Look[]; byEl: Map<El, number>; total: number }

/** The program of `alts`; `reverse`: read backwards (a lookbehind's body: every sequence in reverse order). */
function build(alts: readonly (readonly El[])[], reverse: boolean, ctx: Build): Program {
  const size = sizeAlts(alts) + 1;
  ctx.total += size;
  if (ctx.total > MAX_PROGRAM) throw new Unsupported('size');
  const op = new Uint8Array(size), x = new Int32Array(size), y = new Int32Array(size);
  const member: (Member | null)[] = new Array<Member | null>(size).fill(null);
  let pc = 0;
  const emit = (o: number, m: Member | null = null): number => { op[pc] = o; member[pc] = m; return pc++; };
  const lookOf = (el: El): number => {
    let k = ctx.byEl.get(el);
    if (k === undefined) {
      const behind = el.src.startsWith('(?<');
      k = ctx.looks.length;
      ctx.byEl.set(el, k);
      ctx.looks.push(null as unknown as Look); // its slot, before nested lookarounds take theirs
      ctx.looks[k] = { prog: build(el.alts, behind, ctx), behind, negative: el.src[behind ? 3 : 2] === '!' };
    }
    return k;
  };
  const one = (el: El): void => {
    if (el.kind === 'group') { alternatives(el.alts); return; }
    if (el.kind === 'assert') {
      if (el.alts.length > 0) { const k = lookOf(el); x[emit(LOOK)] = k; return; }
      emit(el.src === '^' ? BOL : el.src === '$' ? EOL : el.src === '\\b' ? WORDB : NOTWORDB);
      return;
    }
    if (el.src.startsWith('[') && el.src.includes('\\q{')) throw new Unsupported('strings');
    const m = memberOf(el.src);
    if (!m) throw new Unsupported('atom');
    emit(CHAR, m);
  };
  const element = (el: El): void => {
    const q = el.q;
    if (q === null) { one(el); return; }
    if (sizeOne(el) === 0) return;
    for (let k = 0; k < q.min; k++) one(el);
    if (q.max === Infinity) {
      const s = emit(SPLIT);
      x[s] = pc; one(el);
      const j = emit(JMP); x[j] = s;
      y[s] = pc;
      return;
    }
    // (e(e(e)?)?)?: each optional copy may skip to the end of all of them.
    const splits: number[] = [];
    for (let k = q.min; k < q.max; k++) { const s = emit(SPLIT); x[s] = pc; splits.push(s); one(el); }
    for (const s of splits) y[s] = pc;
  };
  const sequence = (els: readonly El[]): void => {
    if (reverse) for (let k = els.length - 1; k >= 0; k--) element(els[k]!);
    else for (const el of els) element(el);
  };
  const alternatives = (as: readonly (readonly El[])[]): void => {
    const jumps: number[] = [];
    for (let k = 0; k < as.length - 1; k++) {
      const s = emit(SPLIT);
      x[s] = pc; sequence(as[k]!); jumps.push(emit(JMP));
      y[s] = pc;
    }
    sequence(as[as.length - 1] ?? []);
    for (const j of jumps) x[j] = pc;
  };
  alternatives(alts);
  emit(MATCH);
  const anchored = !reverse && alts.length > 0 && alts.every(a => a[0]?.kind === 'assert' && a[0].src === '^');
  return { op: op.subarray(0, pc), x, y, member, anchored, looks: ctx.looks, get size() { return ctx.total; } };
}

/**
 * Work buffers of one nesting depth (the main run is depth 0; a lookaround's sub-run is one deeper than the run that asks it, and
 * runs to its end before that run goes on): two state lists, the visit marks and the closure stack, grown on demand.
 */
class Work {
  a = new Int32Array(64); b = new Int32Array(64); mark = new Uint32Array(64); stack = new Int32Array(130); gen = 0;
  room(n: number): void {
    if (this.mark.length >= n) return;
    this.a = new Int32Array(n); this.b = new Int32Array(n); this.mark = new Uint32Array(n); this.stack = new Int32Array(2 * n + 2);
    this.gen = 0;
  }
  nextGen(): void { if (++this.gen === 0xffffffff) { this.mark.fill(0); this.gen = 1; } }
}
const works: Work[] = [new Work()];
const workAt = (depth: number): Work => (works[depth] ??= new Work());

/** The time guard of one run: `left` steps until `stop()` is asked again; `stop()` true ends the test with null. */
export interface Guard { left: number; stop(): boolean }

/** Thrown by a closure when the guard says stop; runLinear turns it into null. */
const STOP = new Error('pattern-linear: stopped');

// The test in progress (one at a time: a run never starts another). `looks`: its lookarounds; `testId`: stamps the memo; `left`:
// the guard's `left` while the test runs (written back when it ends).
let text = '', guard: Guard = { left: Infinity, stop: () => false }, looks: readonly Look[] = [], depth = 0, testId = 0, left = 0;
/**
 * Memo of the lookarounds, one array per lookaround index, entry per position: testId * 2 + truth (an older testId: not known).
 * Its arrays are shared by every pattern and hold at most MEMO_BYTES; a lookaround past that is asked again at each visit. A test
 * that leaves more than MEMO_KEEP bytes releases arrays from the last index down until MEMO_KEEP is left, so a Worker does not hold
 * 64 MiB after one long cell. Allocating an array is charged to the guard (a unit a visit of the closure costs: 16 entries).
 */
const memo: (Int32Array | undefined)[] = [];
let memoBytes = 0;
const MEMO_BYTES = 64 << 20;
/** Bytes of memo arrays held between tests (a test that leaves more releases arrays when it ends, down to this). */
export const MEMO_KEEP = 4 << 20;
/** Bytes the memo holds now (tests only). */
export const memoHeld = (): number => memoBytes;

/** The code point that ends just before `pos` (-1 at 0); a surrogate pair is one, as the `v` flag reads it. */
function before(s: string, pos: number): number {
  if (pos <= 0) return -1;
  const lo = s.charCodeAt(pos - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && pos >= 2) {
    const hi = s.charCodeAt(pos - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return ((hi - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
  }
  return lo;
}

/** Is lookaround `k` true at `pos` (its body matches from `pos` on, or, behind, up to `pos`)? Memoized for the current test. */
function lookAt(k: number, pos: number): boolean {
  const L = looks[k]!;
  let m = memo[k];
  if (m === undefined || m.length <= pos) {
    const want = text.length + 1, had = m?.byteLength ?? 0;
    if (memoBytes - had + 4 * want <= MEMO_BYTES) {
      m = new Int32Array(want); memo[k] = m; memoBytes += 4 * want - had;
      charge(want >>> 4);
    } else m = undefined;
  }
  if (m !== undefined) { const e = m[pos]!; if (e >>> 1 === testId) return (e & 1) === 1; }
  const v = subRun(L.prog, pos, L.behind) !== L.negative;
  if (m !== undefined) m[pos] = (testId << 1) | (v ? 1 : 0);
  return v;
}

/**
 * Adds the states reachable from `pc0` at `pos` without reading a character to `list` (from `n`); -1 when MATCH is reached. Charges
 * the states it visits to the guard when it ends (a LOOK's sub-run charges its own on the way) and throws STOP when the guard says
 * stop: the work not yet charged is at most one visit per state of the programs on the stack, MAX_PROGRAM in all.
 */
function closure(p: Program, w: Work, list: Int32Array, n: number, pc0: number, prev: number, cur: number, pos: number): number {
  const { op, x, y } = p, mark = w.mark, stack = w.stack, gen = w.gen;
  let sp = 0, seen = 0;
  stack[sp++] = pc0;
  visit: while (sp > 0) {
    const pc = stack[--sp]!;
    if (mark[pc] === gen) continue;
    mark[pc] = gen;
    seen++;
    switch (op[pc]) {
      case CHAR: list[n++] = pc; break;
      case SPLIT: stack[sp++] = y[pc]!; stack[sp++] = x[pc]!; break;
      case JMP: stack[sp++] = x[pc]!; break;
      case BOL: if (prev === -1) stack[sp++] = pc + 1; break;
      case EOL: if (cur === -1) stack[sp++] = pc + 1; break;
      case WORDB: if (isWord(prev) !== isWord(cur)) stack[sp++] = pc + 1; break;
      case NOTWORDB: if (isWord(prev) === isWord(cur)) stack[sp++] = pc + 1; break;
      case LOOK: if (lookAt(x[pc]!, pos)) stack[sp++] = pc + 1; break;
      case MATCH: n = -1; break visit;
    }
  }
  charge(seen);
  return n;
}

/** Charges `steps` to the guard; throws STOP when it says stop. */
function charge(steps: number): void {
  if ((left -= steps) <= 0) { left = GUARD_STEPS; if (guard.stop()) throw STOP; }
}

/**
 * A lookaround's sub-run: does `p` reach MATCH from `start`, reading forward (or backwards, `behind`)? Its closures throw STOP when
 * the guard says stop. Positions and the characters around them (`prev`, `cur`) are those of the text read forward, whichever way it runs.
 */
function subRun(p: Program, start: number, behind: boolean): boolean {
  const w = workAt(++depth);
  w.room(p.op.length);
  const s = text, len = s.length, member = p.member;
  let pos = start, prev = before(s, pos), cur = pos < len ? s.codePointAt(pos)! : -1;
  let a = w.a, b = w.b;
  w.nextGen();
  let n = closure(p, w, a, 0, 0, prev, cur, pos);
  let hit = n < 0;
  while (!hit && n > 0) {
    const ch = behind ? prev : cur;
    if (ch === -1) break;
    let next: number, nprev: number, ncur: number;
    if (behind) { next = pos - (prev > 0xffff ? 2 : 1); ncur = prev; nprev = before(s, next); }
    else { next = pos + (cur > 0xffff ? 2 : 1); nprev = cur; ncur = next < len ? s.codePointAt(next)! : -1; }
    w.nextGen();
    let m = 0;
    for (let t = 0; t < n && m >= 0; t++) {
      const pc = a[t]!;
      if (member[pc]!.has(ch)) m = closure(p, w, b, m, pc + 1, nprev, ncur, next);
    }
    if (m < 0) { hit = true; break; }
    const t = a; a = b; b = t;
    n = m; pos = next; prev = nprev; cur = ncur;
  }
  depth--;
  return hit;
}

/**
 * Does the pattern match anywhere in `s` (like RegExp.prototype.test with flags `iv`)? Reads `s` by code points, as the `v` flag
 * does (a lone surrogate is one). Null when `g.stop()` said to stop, in the main run or in a lookaround's sub-run. Every run has a
 * guard (a test that must never stop passes one whose `stop()` is always false).
 */
export function runLinear(p: Program, s: string, g: Guard): boolean | null {
  text = s; guard = g; looks = p.looks; depth = 0; left = g.left;
  if (p.looks.length > 0 && ++testId === 1 << 30) { for (const m of memo) m?.fill(0); testId = 1; }
  try { return runMain(p, s); } catch (e) { if (e === STOP) return null; throw e; } finally {
    text = ''; g.left = left;
    for (let k = memo.length - 1; k >= 0 && memoBytes > MEMO_KEEP; k--) { memoBytes -= memo[k]?.byteLength ?? 0; memo.length = k; }
  }
}

function runMain(p: Program, s: string): boolean {
  const w = works[0]!;
  w.room(p.op.length);
  const len = s.length, member = p.member;
  let cur = len > 0 ? s.codePointAt(0)! : -1, pos = 0;
  let a = w.a, b = w.b;
  w.nextGen();
  let n = closure(p, w, a, 0, 0, -1, cur, 0);
  if (n < 0) return true;
  while (cur !== -1) {
    const next = pos + (cur > 0xffff ? 2 : 1);
    const ncp = next < len ? s.codePointAt(next)! : -1;
    w.nextGen();
    let m = 0;
    for (let t = 0; t < n; t++) {
      const pc = a[t]!;
      if (member[pc]!.has(cur)) { m = closure(p, w, b, m, pc + 1, cur, ncp, next); if (m < 0) return true; }
    }
    if (!p.anchored) { m = closure(p, w, b, m, 0, cur, ncp, next); if (m < 0) return true; }
    const t = a; a = b; b = t;
    n = m; cur = ncp; pos = next;
    if (n === 0 && p.anchored) return false;
  }
  return false;
}
