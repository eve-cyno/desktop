// The host of the Build or buy page elements the board draws above the table: the tiles (You pay, Done in, Buying it instead) with the
// Split table, the change line, the pace and longest-job selector and the Finish sooner offer. It holds the state they share (the changes made, the
// baseline plan, the open Split table) and nothing else: the decisions, the cap and the plans stay in the wizard, handed in through `M1Deps`.
import { el, grp } from './dom.js';
import { endOf, pricedFrom, totalWithHaul, warningText } from './wizard-plan.js';
import type { FPlan, Prov } from './wizard-plan.js';
import { hubStockPrice, tilesView } from './pay.js';
import type { NotPriced, StockLine } from './pay.js';
import { changeLine, goneKeys, totalsOf } from './change.js';
import type { Totals } from './change.js';
import { dur } from './slots.js';
import { PACE_HELP, paceView } from './pace.js';
import { LJ } from './assume-rows.js';
import { THIRTY_DAYS_S } from '../plan/longest.js';
import { widthOf } from './assume-drawer.js';
import { finishSooner, soonerView } from './sooner.js';
import type { Sooner } from './sooner.js';
import { counted } from '../plural.js';
import { noEntryWhy } from '../prices/entry.js';
import type { NoEntryWhy } from '../prices/entry.js';
import type { PriceCell } from '../prices/cache.js';

export const HOOKS: string[] = [];
export const CLASSES: string[] = [];
export const STATES: string[] = [];

/** The blocking codes that leave a job fee out: no price the user could switch to fills them. */
const FEE_CODES: ReadonlySet<string> = new Set(['adjusted_price_missing', 'fee_incomplete', 'index_missing']);

export interface M1Deps {
  now: () => number;
  hub: string;
  cell: (typeId: number) => PriceCell | undefined;
  getDec: () => ReadonlySet<string>;
  /** `by`: the owners of the items in `dec` (`M1State.by`); without it, they keep the ones they have. `qty`: the quantities typed by hand (`M1State.qty`). */
  setDec: (dec: ReadonlySet<string>, by?: ReadonlyMap<string, string>, qty?: ReadonlyMap<string, number>) => void;
  getCap: () => number | null;
  setCap: (cap: number | null) => Promise<void>;
  /** What a plan was made from: the Buy set and the assumptions it was planned with (`planProv`). */
  madeOf: (plan: FPlan) => Prov;
  /** The plan for the decisions `dec` (cached by the wizard). */
  replan: (dec: ReadonlySet<string>) => Promise<FPlan>;
  /** The state the player has set now: the Buy set and the assumption parts (JSON-safe values). */
  state: () => M1State;
  /** The assumption parts of a state as one string, as `madeOf` names them (`assumeKey`). */
  keyOf: (a: M1State['a']) => string;
  /** The plan Build or buy would draw for the state `st` (cached by the wizard): the figures of a change whose plan the page never drew. */
  planAt: (st: M1State) => Promise<FPlan>;
  /** Puts the assumption parts (prices side, Home, hauling, slots) back to the user's defaults; resolves when the plan is drawn again. */
  resetAssume: () => Promise<void>;
  /**
   * Whether the row a change was made on is off its default now, read when Reset is done: true for a row Reset could not put back (its own
   * reset was refused or failed, or a change in flight then took after it), false for a row at its default. Null for the pace selector, whose
   * Reset goes to the cap the line started from, not to a default.
   */
  offDefault: (note: M1Note) => boolean | null;
  /** The page width in px (0 when not laid out): the `data-w` variant. */
  width: () => number;
  /** The decisions changed: the wizard saves, re-plans and draws. */
  decided: () => void;
  /** How many nodes of the plan are ghosts (set to Buy above, so not needed). */
  ghosts: (plan: FPlan) => number;
  /** Whether a node of the plan is a ghost (below a bought node). */
  isGhost?: (plan: FPlan, key: string) => boolean;
  timeoutMs: number;
}

/** A state of the page as m1 records it: the Buy set, the group whose Buy set an item (`by`, group-buys.ts), the quantity to buy typed for an item (`qty`) and the assumption parts by name. */
export interface M1State { readonly dec: ReadonlySet<string>; readonly by?: ReadonlyMap<string, string>; readonly qty?: ReadonlyMap<string, number>; readonly a: Readonly<Record<string, unknown>> }

export interface M1 {
  host: HTMLElement;
  /** Draws every element for the plan the page just drew. */
  update: (base: FPlan, names: ReadonlyMap<number, string>) => void;
  /** A price changed: the tiles are drawn again in place when their text changed, nothing else (the pace input and a running Finish sooner stay). */
  prices: () => void;
  /** The "was" the tiles and the change line show (the baseline plan's end, in seconds); null before the first change. */
  wasEnd: () => number | null;
  /** The player changed the Buy set (the wizard's `decided`): the change is recorded now, on top of the changes. */
  decisions: () => void;
  /** The state moved without a change of its own (a marker reset, a Buy dropped for a lost price): no change is recorded. */
  settle: () => void;
  /** An assumption change was just made (the state already holds it): recorded now, on top; its figures follow from the plans. */
  noting: (note: M1Note, at?: number) => void;
  /** A change clicked now that runs later (queued behind a change in flight): its place in the order, handed to `noting` when it runs. */
  reserve: () => number;
  /** The change `note` names did not take (refused, or its plan failed) and was put back: it leaves the changes. */
  dropped: (note: M1Note) => void;
  /** The change `note` names is being undone (its Undo, or its own row): it leaves the changes now; the returned call puts it back if the Undo does not take. */
  reverting: (note: M1Note) => () => void;
  /** Reset is on its way: it sets every assumption back, so an assumption the player commits meanwhile is not applied (the pace selector here, the Prices row in the wizard). */
  resetting: () => boolean;
  /** The change line's Reset (a failed Reset's Retry presses it again); nothing while one is on its way. */
  reset: () => void;
  /** The changes on the line, for the next Build or buy of the same wizard (Review and Back); null when there are none. */
  handOver: () => M1Changes | null;
  /** Starts from the changes a closed page left; `revive` makes the note of a setting again from its row and the states around it. */
  takeOver: (left: M1Changes, revive: (row: string, at: () => M1At | null) => M1Note) => void;
  /** The page is closed: a plan that answers after it (a failure included) asks the engine for nothing more. */
  dispose: () => void;
}
/**
 * What a closed page leaves of its changes: the settings each one set, in the order made, and the state before the first. Never a plan, a total or
 * a closure: the next page asks for its plans again, at the prices then.
 */
export interface M1Changes {
  readonly seq: number; readonly s0: ReadonlyMap<string, string>; readonly cap0: number | null;
  readonly entries: ReadonlyArray<{ readonly seq: number; readonly label: string; readonly delta: ReadonlyMap<string, string | undefined>; readonly row?: string }>;
}
/** The states around a change still listed: before it, with it, and the state now with only what it set taken back. */
export interface M1At { readonly was: M1State; readonly made: M1State; readonly back: M1State }

/**
 * One assumption change as the wizard hands it in, known by identity: its line is `head` (what changed, known at once) and `tail` (its effect,
 * from the plan before it to the plan it made); `undo` reverts it.
 */
export interface M1Note { /** The setting's row, when the change can be handed over. */ readonly row?: string; readonly head: () => string; readonly tail: (from: FPlan, to: FPlan) => string; readonly undo: () => Promise<void> }

// A state as flat keys: `d<SEP>key` for a Buy (its value: the group whose Buy set it, empty for the player's own), `q<SEP>key` for a quantity to buy typed by hand, `a<SEP>name` for an assumption part and `a<SEP>name<SEP>field` for each field of an object part.
// A change is the keys it set (undefined: removed), so a change taken out of the middle leaves the later ones as they were made.
type Flat = Map<string, string>;
type Delta = Map<string, string | undefined>;
const SEP = '\0';
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const flatOf = (st: M1State): Flat => {
  const out: Flat = new Map();
  for (const k of st.dec) out.set(`d${SEP}${k}`, st.by?.get(k) ?? '');
  for (const [k, q] of st.qty ?? []) out.set(`q${SEP}${k}`, String(q));
  for (const [n, v] of Object.entries(st.a)) {
    if (v === undefined) continue;
    if (!isObj(v)) { out.set(`a${SEP}${n}`, JSON.stringify(v)); continue; }
    out.set(`a${SEP}${n}`, '{}');
    for (const [f, x] of Object.entries(v)) if (x !== undefined) out.set(`a${SEP}${n}${SEP}${f}`, JSON.stringify(x));
  }
  return out;
};
const stateOf = (f: Flat): M1State => {
  const dec = new Set<string>();
  const by = new Map<string, string>();
  const qty = new Map<string, number>();
  const a: Record<string, unknown> = {};
  const fields: Array<[string[], string]> = [];
  for (const [k, v] of f) {
    const p = k.split(SEP);
    if (p[0] === 'd') { const key = p.slice(1).join(SEP); dec.add(key); if (v !== '') by.set(key, v); }
    else if (p[0] === 'q') qty.set(p.slice(1).join(SEP), Number(v));
    else if (p.length === 2) a[p[1]!] = JSON.parse(v);
    else fields.push([p, v]);
  }
  for (const [p, v] of fields) { const o = a[p[1]!]; if (isObj(o)) o[p[2]!] = JSON.parse(v); }
  return { dec, by, qty, a };
};
const applied = (f: Flat, delta: Delta): Flat => {
  const out = new Map(f);
  for (const [k, v] of delta) { if (v === undefined) out.delete(k); else out.set(k, v); }
  return out;
};
const diffOf = (from: Flat, to: Flat, pick: (k: string) => boolean): Delta => {
  const out: Delta = new Map();
  for (const [k, v] of to) if (pick(k) && from.get(k) !== v) out.set(k, v);
  for (const k of from.keys()) if (pick(k) && !to.has(k)) out.set(k, undefined);
  return out;
};
/** No Buy or Build, no quantity and no setting in it: at most whose Buy an item was. */
const nothing = (from: Flat, delta: Delta): boolean => [...delta].every(([k, v]) => isDec(k) && from.has(k) === (v !== undefined));
const isDec = (k: string): boolean => k.startsWith(`d${SEP}`);
const isQty = (k: string): boolean => k.startsWith(`q${SEP}`);
/** What the player sets in the rows of the table: Buy or Build, and how many to buy. */
const isRow = (k: string): boolean => isDec(k) || isQty(k);
const isAssume = (k: string): boolean => k.startsWith(`a${SEP}`);
const sameTotals = (a: Totals, b: Totals): boolean => a.total === b.total && a.end === b.end && a.jobs === b.jobs;

export function createM1(d: M1Deps): M1 {
  const host = el('div', { cls: 'in-m1' });
  host.setAttribute('data-w', widthOf(d.width()));
  // A change is recorded when the player makes it, in the order made (`decisions`, `noting`), with the state it produced; a plan never
  // decides the order or what a change is. Each change's figures are its own: the plan for the state before it against the plan for the state it
  // made, each the plan drawn for that state or, for a state the page never drew (two changes inside one re-plan's wait), a plan asked for it.
  // Until both are known the line names the change and shows no figures. "was" is the plan of the state before the first change; a re-plan of the
  // state now that is not a change (prices) moves it by the plan's move. A plan made for a state the player has left changes nothing.
  // `drawn`: the count of plans for the state now taken in when the change was made; while it is still the count, the change waits for its plan.
  type Entry = { seq: number; note: M1Note | null; label: string; delta: Delta; bk: string; ak: string; fig: { text: string; gone: number; gen: number; saysJobs: boolean; same: boolean } | null; drawn: number };
  let entries: Entry[] = [];
  let seq = 0;
  let drawn = 0;
  /** The state before the first change still shown, and the cap it had (Reset puts both back). */
  let s0: Flat = flatOf(d.state());
  let cap0: number | null = d.getCap();
  /** The state the changes make, and every state on the way by its key. */
  let tip: Flat = s0;
  let flats = new Map<string, Flat>();
  /** Plans by state key: the plans drawn and the plans asked for; `gen` moves when prices moved, so an answer asked before is dropped. */
  const seen = new Map<string, FPlan>();
  const asking = new Set<string>();
  let gen = 0;
  /** The page is closed (`dispose`): a failed answer is not asked again. */
  let dead = false;
  /** Answers that failed, by state key, since the last plan drawn or price move: asked again at once, at most `TRIES` times in all. */
  const failed = new Map<string, number>();
  const TRIES = 3;
  /**
   * "was": the totals of the plan for `s0` (`base0Key`). A re-plan that is not a change moves it by the plan's move at once; after a price
   * move (`base0Gen` behind `gen`) the plan for `s0` at the new prices is asked for and replaces it.
   */
  let base0: Totals | null = null;
  let base0Key: string | null = null;
  let base0Gen = 0;
  /** The `gen` whose prices "was" is at: behind `gen` its total is not shown (only its end and jobs, which prices do not move) until the plan for `s0` lands. */
  let base0At = 0;
  /** The newest price epoch a plan drawn for the state now was made at (`madeOf`); null before the first. */
  let epoch: number | null = null;
  /** The last plan drawn for the state then: its key and its total (the last known one while its prices load). */
  let lastCur: { k: string; total: bigint | null } | null = null;
  let prevPlan: FPlan | null = null;
  const top = (): Entry | null => entries[entries.length - 1] ?? null;
  // While Reset puts the state back, what it changes is not recorded as changes; a Buy or Build the player makes meanwhile is (`reset`).
  let resetting = false;
  /**
   * The changes Reset took off the line at its click, while it is on its way: a change in flight then that does not take leaves them, and an
   * Undo in flight then that does not take puts its change back among them. Reset sorts them out when it is done.
   */
  let held: Entry[] = [];
  let open = false;
  let all = false;
  let token = 0;
  let offer: { base: FPlan; sooner: Sooner | null } | null = null;
  let cur: { base: FPlan; names: ReadonlyMap<number, string> } | null = null;
  /** The search a press of Fastest started, or why it found nothing; it counts for the state `k` it was pressed in only. */
  let search: { k: string; text: string; running: boolean } | null = null;
  let paceEl: HTMLElement | null = null;
  /** What Fastest found: the state it holds for (`k`, without the longest job), the longest job and the plan's end and jobs. */
  let found: { k: string; cap: number; end: number; jobs: number } | null = null;

  const nameOf = (names: ReadonlyMap<number, string>, key: string): string => { const t = Number(key.split(':')[0]); return names.get(t) ?? `Type ${t}`; };

  const goneOf = (from: FPlan, to: FPlan): number => Math.max(0, d.ghosts(to) - d.ghosts(from)) || goneKeys(from, to);
  /** The quantities typed by hand that change the plan: none of an item that is bought whole. */
  const splitsIn = (dec: ReadonlySet<string>, qty?: ReadonlyMap<string, number>): unknown => [...qty ?? []].filter(([k]) => !dec.has(k)).sort(([a], [b]) => (a < b ? -1 : 1));
  const keySt = (st: M1State): string => JSON.stringify([[...st.dec].sort(), d.keyOf(st.a), splitsIn(st.dec, st.qty)]);
  const keyFlat = (f: Flat): string => keySt(stateOf(f));
  const keyNow = (): string => keySt(d.state());
  const planKey = (p: FPlan): string => { const m = d.madeOf(p); return JSON.stringify([[...m.dec].sort(), m.assume, splitsIn(m.dec, m.qty)]); };
  const withTotal = (t: Totals): Totals => ({ ...t, total: t.total ?? base0?.total ?? null });
  const epochOf = (p: FPlan): number => d.madeOf(p).epoch ?? 0;

  /** Replays the changes from `s0`: a Buy change that no longer changes anything leaves; a change whose states moved loses its figures. */
  const refresh = (): void => {
    let s = s0;
    const k0 = keyFlat(s0);
    flats = new Map([[k0, s0]]);
    let bk = k0;
    const keep: Entry[] = [];
    for (const e of entries) {
      const n = applied(s, e.delta);
      if (e.note === null && nothing(s, diffOf(s, n, () => true))) continue;
      const ak = keyFlat(n);
      if (bk !== e.bk || ak !== e.ak) { e.bk = bk; e.ak = ak; e.fig = null; }
      flats.set(ak, n);
      keep.push(e);
      s = n; bk = ak;
    }
    entries = keep;
    tip = s;
  };
  /**
   * The state moved where no change was recorded: each key is put on the last change that set it, or on the state before the first. Not while
   * Reset is on its way: the state is between the two, and Reset puts it in place when it is done.
   */
  const sync = (): void => {
    if (resetting) return;
    const delta = diffOf(tip, flatOf(d.state()), () => true);
    if (delta.size === 0) return;
    for (const [k, v] of delta) {
      const e = [...entries].reverse().find((x) => x.delta.has(k));
      if (e !== undefined) e.delta.set(k, v);
      else { s0 = new Map(s0); if (v === undefined) s0.delete(k); else s0.set(k, v); }
    }
    const had = entries.length;
    refresh();
    // A change that left with it may have held whose Buy an item is: that goes to the change before it.
    if (entries.length < had) sync();
  };
  /**
   * Both plans of a change known: its line and its rows no longer needed. Figures worked out before prices moved (`gen`) stay on the line until
   * both plans at the new prices are known, then are worked out again: a change's figures are always at the prices You pay shows.
   */
  const base0Stale = (k0: string): boolean => base0Key !== k0 || base0Gen !== gen || base0 === null || base0.total === null;
  const resolve = (): void => {
    for (const e of entries) {
      if (e.fig !== null && e.fig.gen === gen) continue;
      const from = seen.get(e.bk), to = seen.get(e.ak);
      if (from === undefined || to === undefined) continue;
      const tail = e.note === null ? '' : e.note.tail(from, to);
      e.fig = {
        text: e.note === null ? e.label : e.note.head() + (tail === '' ? '' : ` · ${tail}`), gone: goneOf(from, to), gen, saysJobs: /\bjobs \d/.test(tail),
        same: e.note !== null && tail === '' && from.jobs.length === to.jobs.length && dur(endOf(from)) === dur(endOf(to)),
      };
    }
    if (entries.length === 0) return;
    const k0 = keyFlat(s0);
    const p0 = seen.get(k0);
    if (p0 !== undefined && base0Stale(k0)) { base0 = withTotal(totalsOf(p0)); base0Key = k0; base0Gen = gen; base0At = gen; }
  };
  /** Asks for the plan of a state the page will not draw: the state now is drawn by the wizard. */
  const ask = (k: string): void => {
    const f = flats.get(k);
    if (f === undefined || seen.has(k) || asking.has(k) || k === keyNow() || (failed.get(k) ?? 0) >= TRIES) return;
    asking.add(k);
    const g = gen;
    const fail = (): void => { asking.delete(k); failed.set(k, (failed.get(k) ?? 0) + 1); };
    let p: Promise<FPlan>;
    try { p = d.planAt(stateOf(f)); } catch { fail(); return; }
    // An answer made at other prices than the plans drawn (prices moved while it was made) is dropped: it is asked again at the prices drawn.
    // A failed answer is asked again at once, so the change's figures do not wait for some later draw; a plan that keeps failing stops at `TRIES`.
    p.then((plan) => { if (g !== gen) return; asking.delete(k); if (epoch !== null && epochOf(plan) !== epoch) return; seen.set(k, plan); resolve(); redraw(); }, () => { if (g === gen && !dead) { fail(); request(); } });
  };
  /**
   * Asks only for what the page shows: the newest change's plans and "was" (the plan for `s0`), and only once the plan for the state now is
   * drawn (toggles inside one re-plan's wait ask for nothing). A change Undo brings to the top is asked for then.
   */
  const request = (): void => {
    if (!seen.has(keyNow())) return;
    const e = top();
    if (e === null) return;
    if (e.fig === null || e.fig.gen !== gen) { ask(e.bk); ask(e.ak); }
    const k0 = keyFlat(s0);
    if (base0Stale(k0)) ask(k0);
  };
  const prune = (): void => {
    const keep = new Set([keyFlat(s0), keyNow(), ...entries.flatMap((e) => [e.bk, e.ak])]);
    for (const k of [...seen.keys()]) if (!keep.has(k)) seen.delete(k);
  };
  // A recorded change, a change gone or the state moved: what moved with no change recorded is put in place first (`sync`).
  const after = (): void => { sync(); refresh(); resolve(); request(); prune(); redraw(); };

  /** A change clicked earlier and run now (`at`, from `reserve`) takes its place in the order of the clicks. */
  const push = (note: M1Note | null, label: string, delta: Delta, at?: number): void => {
    entries.push({ seq: at ?? ++seq, note, label, delta, bk: '', ak: '', fig: null, drawn });
    if (at !== undefined) entries.sort((a, b) => a.seq - b.seq);
  };
  const decisions = (): void => {
    if (entries.length === 0 && !resetting) cap0 = d.getCap();
    const delta = diffOf(tip, flatOf(d.state()), isRow);
    if (nothing(tip, delta)) { after(); return; }
    // The Buy set put back where the newest Buy change found it while that change still waits for its plan (a quick toggle, a group there and
    // back): no change at all, as if never made. Only the Buy set counts: while Reset is on its way its assumptions are still to put back.
    const e = top();
    const before = e === null ? undefined : flats.get(e.bk);
    if (e !== null && e.note === null && e.drawn === drawn && before !== undefined && nothing(before, diffOf(before, flatOf(d.state()), isRow))) {
      entries.pop();
      after();
      return;
    }
    const typed = [...delta].find(([k]) => isQty(k));
    if (typed !== undefined && nothing(tip, new Map([...delta].filter(([k]) => isDec(k))))) {
      const [k, v] = typed;
      // The same field typed again before any other change (each digit is one): the newest change takes the new quantity and keeps what it was.
      const again = e !== null && e.note === null && e.seq === seq && before !== undefined && [...e.delta.keys()].every((x) => x === k);
      const nf = (q: string | undefined): string => grp(q ?? '0');
      const label = `${nameOf(cur?.names ?? new Map<number, string>(), k.slice(2))}: buy ${nf((again ? before : tip).get(k))} → ${nf(v)}`;
      if (again) { e.delta = delta; e.label = label; e.drawn = drawn; e.fig = null; } else push(null, label, delta);
      after();
      return;
    }
    const added = [...delta].filter(([k, v]) => isDec(k) && v !== undefined && !tip.has(k)).map(([k]) => k.slice(2));
    const removed = [...delta].filter(([k, v]) => isDec(k) && v === undefined).map(([k]) => k.slice(2));
    const keys = added.length > 0 ? added : removed;
    const verb = added.length > 0 ? 'Buy' : 'Build';
    const names = cur?.names ?? new Map<number, string>();
    push(null, keys.length === 1 ? `${nameOf(names, keys[0]!)}: ${verb}` : `${counted(keys.length, 'item')}: ${verb}`, delta);
    after();
  };
  // While Reset is on its way the line is empty but the cap it goes back to stays: Reset's own cap reset (noted here) may yet be refused.
  const settle = (): void => { sync(); if (entries.length === 0 && !resetting) cap0 = d.getCap(); after(); };
  const noting = (note: M1Note, at?: number): void => {
    if (resetting) { settle(); return; }
    push(note, '', diffOf(tip, flatOf(d.state()), isAssume), at);
    after();
  };
  const dropped = (note: M1Note): void => {
    entries = entries.filter((e) => e.note !== note);
    held = held.filter((e) => e.note !== note);
    after();
  };
  const reverting = (note: M1Note): (() => void) => {
    const e = entries.find((x) => x.note === note);
    if (e === undefined) { settle(); return () => { settle(); }; }
    entries = entries.filter((x) => x !== e);
    after();
    return () => {
      if (resetting) { if (!held.includes(e)) held.push(e); } else if (!entries.includes(e)) { entries.push(e); entries.sort((a, b) => a.seq - b.seq); }
      after();
    };
  };

  const undoTop = (): void => {
    sync();
    refresh();
    const e = top();
    if (e === null) return;
    if (e.note !== null) { void e.note.undo(); return; }
    entries.pop();
    refresh();
    const back = stateOf(tip);
    d.setDec(back.dec, back.by, back.qty);
    d.decided();
  };
  const reset = (): void => {
    sync();
    const back = stateOf(s0);
    held = entries; entries = []; resetting = true;
    refresh();
    d.setDec(back.dec, back.by, back.qty);
    // The changes leave the line at the click: no Undo or second Reset to press while the assumption reset is on its way.
    redraw();
    // Always, even when the cap now is cap0: a change to cap0 still in flight may yet be refused or fail and put its old cap back. Reset's
    // own cap reset waits for it; when the cap is cap0 by then, it plans nothing.
    const cap = d.setCap(cap0);
    // A page closed meanwhile has sorted its changes out already (`handOver`).
    const done = (): void => { if (dead) return; sortOut(); d.decided(); };
    void cap.then(() => d.resetAssume()).then(done, done);
  };
  /** Reset is done, or the page closes on it: what it did not put back stays on the line. `s0` does not move while it is on its way. */
  const sortOut = (): void => {
    resetting = false;
    // A Buy or Build the player made while Reset was on its way is a change of its own, after the Reset, in the order made.
    const during = entries;
    const mine = new Set(during.flatMap((e) => [...e.delta.keys()]));
    // A row Reset could not put back (its own reset was refused or failed, or a change in flight then took after all) is still off where
    // Reset sent it: every change of that row stays, in the order made, so each Undo takes the row one change back. Reset sends the rows to
    // the user's defaults and the cap to `cap0`, not to `s0`: a project saved off the defaults starts off them, so a change Reset did put
    // back may still differ from `s0`. A Buy change stays only while it is still in effect, whole, and off the Buy set Reset put back.
    const now = flatOf(d.state());
    const off = (e: Entry): boolean => (e.note === null ? [...e.delta.keys()].some((k) => now.get(k) !== s0.get(k)) : d.offDefault(e.note) ?? d.getCap() !== cap0);
    const kept = held.filter((e) => [...e.delta].every(([k, v]) => !mine.has(k) && (e.note !== null || now.get(k) === v)) && off(e));
    held = [];
    entries = [...kept, ...during].sort((a, b) => a.seq - b.seq);
    sync();
    // What Reset put back is now part of where the line starts: "was" made for the state before Reset is not shown again, the plan for the
    // state the line starts from now is asked for.
    if (base0Key !== keyFlat(s0)) { base0 = null; base0Key = null; }
  };
  const handOver = (): M1Changes | null => {
    if (resetting) sortOut(); else sync();
    refresh();
    if (entries.length === 0) return null;
    return { seq, s0: new Map(s0), cap0, entries: entries.map((e) => ({ seq: e.seq, label: e.label, delta: new Map(e.delta), ...(e.note?.row === undefined ? {} : { row: e.note.row }) })) };
  };
  const takeOver = (left: M1Changes, revive: (row: string, at: () => M1At | null) => M1Note): void => {
    seq = left.seq; s0 = new Map(left.s0); cap0 = left.cap0;
    const at = (e: Entry): M1At | null => {
      let was = s0;
      for (const x of entries) {
        const made = applied(was, x.delta);
        if (x === e) return { was: stateOf(was), made: stateOf(made), back: stateOf(applied(flatOf(d.state()), new Map([...e.delta.keys()].map((k) => [k, was.get(k)])))) };
        was = made;
      }
      return null;
    };
    entries = left.entries.map((x) => {
      const e: Entry = { seq: x.seq, note: null, label: x.label, delta: new Map(x.delta), bk: '', ak: '', fig: null, drawn: -1 };
      if (x.row !== undefined) e.note = revive(x.row, () => at(e));
      return e;
    });
    const before = new Map(entries.map((e) => [e, JSON.stringify([...e.delta.values()].map((v) => v ?? null))]));
    refresh();
    // What moved while the page was away (Review, or a step before this one) joins the last change of the same setting, as any move without a
    // change of its own. A setting put back that way is a change no more.
    sync();
    entries = entries.filter((e) => e.note === null || e.bk !== e.ak || before.get(e) === JSON.stringify([...e.delta.values()].map((v) => v ?? null)));
    refresh();
    sync();
  };

  /**
   * Why You pay is a dash, once the reads are done: the bought items with no price; with none, what the engine's blocking warnings name. Empty
   * while a read is still running, so no item is named before its price had a chance to arrive; a price that landed after the plan was made
   * counts as running too, until the re-plan has read it.
   */
  const whyNotPriced = (base: FPlan, names: ReadonlyMap<number, string>): NotPriced[] => {
    const late = (x: PriceCell): boolean => { const was = base.priced?.get(x.typeId); return was !== undefined && was !== 'depth' && x.state === 'depth' && noEntryWhy(x, d.now()) === null; };
    const loading = (x: PriceCell | undefined): boolean => x !== undefined && (x.state === 'queued' || x.pending || late(x));
    const typeName = (t: number): string => names.get(t) ?? `Type ${t}`;
    const priceWhy = (x: PriceCell | undefined): NoEntryWhy | null => (x === undefined ? 'unread' : noEntryWhy(x, d.now()));
    const out = new Map<string, NotPriced>();
    for (const n of base.nodes) {
      if (n.activity !== 0 || n.buyCost !== null) continue;
      const x = d.cell(n.typeId);
      if (loading(x)) return [];
      out.set(`${n.typeId}`, { name: typeName(n.typeId), why: priceWhy(x) });
    }
    if (out.size > 0 || totalWithHaul(base) !== null) return [...out.values()];
    const top = base.nodes.find((n) => n.depth === 0);
    const product = top === undefined ? 'item' : typeName(top.typeId);
    for (const w of base.blocking) {
      const name = w.typeId === 0 ? product : typeName(w.typeId);
      if (w.code === 'price_missing') {
        const x = d.cell(w.typeId);
        if (loading(x)) return [];
        out.set(`${name}:price`, { name, why: priceWhy(x) });
        continue;
      }
      const reason = FEE_CODES.has(w.code) ? 'no job fee data' : (warningText({ code: w.code }) ?? 'the plan is incomplete');
      out.set(`${name}:${reason}`, { name, why: null, reason });
    }
    return out.size > 0 ? [...out.values()] : [{ name: product, why: null, reason: 'the plan is incomplete' }];
  };

  const shownWas = (): Totals | null => (entries.length === 0 || base0 === null ? null : base0At === gen ? base0 : { ...base0, total: null });
  const tilesFor = (base: FPlan, names: ReadonlyMap<number, string>): HTMLElement => {
    const nodes = base.nodes.filter((n) => n.depth === 0);
    const instead = (): { cost: bigint | null; why: NoEntryWhy | null; name: string; hub: string; loading?: boolean } => {
      // The whole-item price counts once its order book is read: a queued or estimate-only cell is still on its way, so the tile shows a dash like You pay.
      const loading = nodes.some((n) => { const x = d.cell(n.typeId); return x !== undefined && (x.state === 'queued' || x.state === 'estimate'); });
      if (loading) return { cost: null, why: null, name: nodes[0] === undefined ? 'item' : (names.get(nodes[0].typeId) ?? `Type ${nodes[0].typeId}`) + (nodes.length > 1 ? ` and ${nodes.length - 1} more` : ''), hub: d.hub, loading: true };
      const costs = nodes.map((n) => n.buyCost);
      const cost = costs.length === 0 || costs.some((x) => x === null) ? null : costs.reduce((a, x) => a! + x!, 0n);
      const first = nodes[0];
      const why = cost !== null || first === undefined ? null : ((): NoEntryWhy => { const x = d.cell(first.typeId); return x === undefined ? 'unread' : (noEntryWhy(x, d.now()) ?? 'no_sell_orders'); })();
      return { cost, why, name: first === undefined ? 'item' : (names.get(first.typeId) ?? `Type ${first.typeId}`) + (nodes.length > 1 ? ` and ${nodes.length - 1} more` : ''), hub: d.hub };
    };
    const notPriced = whyNotPriced(base, names);
    const price = hubStockPrice(d.cell, d.now());
    const buySide = pricedFrom(base)?.side === 'buy';
    const stockPrice = (l: StockLine): bigint | null => (buySide ? price(l).buy : price(l).sell);
    return tilesView({ plan: base, names, now: d.now(), was: shownWas(), open, onToggle: () => { open = !open; if (!open) all = false; draw(); }, all, onAll: () => { all = !all; draw(); if (!all) host.querySelector<HTMLElement>('[data-t="split-more"]')?.scrollIntoView({ block: 'center' }); }, instead: instead(), notPriced,
      // The From stock column's price of the used stock, on the side the plan was priced on (wizard-late brkOf).
      stockPrice, isGhost: (k) => d.isGhost?.(base, k) === true });
  };

  /** Puts `nu` in the place of `old`, keeping the focus on the element with the same `data-t`. */
  const swap = (old: HTMLElement, nu: HTMLElement): void => {
    const at = host.ownerDocument.activeElement as HTMLElement | null;
    const focused = at !== null && old.contains(at) ? at.getAttribute('data-t') : null;
    host.insertBefore(nu, old);
    old.remove();
    if (focused !== null) [...nu.querySelectorAll<HTMLElement>('[data-t]')].find((x) => x.getAttribute('data-t') === focused)?.focus();
  };

  const prices = (): void => {
    const old = host.firstChild as HTMLElement | null;
    if (cur === null || old === null) return;
    const tiles = tilesFor(cur.base, cur.names);
    if (tiles.textContent === old.textContent) return;
    swap(old, tiles);
  };

  /** The change line: the newest change by its own line (its figures once both its plans are known), "You pay" from "was" to the plan now. */
  const lineView = (base: FPlan): HTMLElement => {
    const e = top();
    const was = shownWas();
    const nowPlan = seen.get(keyNow());
    // The plan drawn is not yet the plan for the state now: no figures that belong to another state.
    const now = nowPlan !== undefined ? totalsOf(nowPlan) : (was ?? totalsOf(base));
    return changeLine({
      label: e === null ? null : (e.fig?.text ?? (e.note === null ? e.label : e.note.head())), now, was, count: entries.length, gone: e?.fig?.gone ?? 0, saysJobs: e?.fig?.saysJobs ?? false, same: e?.fig?.same ?? false,
      start: d.now(), onUndo: undoTop, onReset: reset, controls: true,
    });
  };

  /** A change recorded or a plan asked for came in: the tiles and the line are drawn again in place, the pace and Finish sooner stay. */
  const redraw = (): void => {
    const kids = host.childNodes as unknown as HTMLElement[];
    if (cur === null || kids.length < 2) return;
    const tilesOld = kids[0]!, lineOld = kids[1]!;
    swap(lineOld, lineView(cur.base));
    const tiles = tilesFor(cur.base, cur.names);
    if (tiles.textContent !== tilesOld.textContent) swap(tilesOld, tiles);
  };

  const capNow = (): number => d.getCap() ?? THIRTY_DAYS_S;
  /** The state now with another longest job. */
  const atCap = (longestJobS: number): M1State => { const { dec, qty, a } = d.state(); return { dec: new Set(dec), ...(qty === undefined ? {} : { qty: new Map(qty) }), a: { ...a, assume: { ...(a.assume as object), longestJobS } } }; };
  const foundIn = (base: FPlan): boolean => found !== null && found.cap === capNow() && found.end === endOf(base) && found.jobs === base.jobs.length && found.k === keySt(atCap(0));
  /** The plan at `cap` within the time limit; null for a choice that would be refused (too many jobs). */
  const triedAt = async (cap: number): Promise<FPlan | 'late' | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<'late'>((res) => { timer = setTimeout(() => res('late'), d.timeoutMs); });
    try {
      const p = await Promise.race([d.planAt(atCap(cap)), limit]);
      return p !== 'late' && (p.capTotal !== null || p.capJobs.length > 0) ? null : p;
    } catch (e) {
      if (e instanceof Error && e.name === 'PlanSizeError') return null;
      throw e;
    } finally { clearTimeout(timer); }
  };
  /**
   * Fastest: the plan of every Longest job choice, one after another, and the one that ends first is set like any choice. Only on a
   * press, so no draw waits for these plans. Of choices that end together the longest is taken (the fewest jobs). A cap of the player's own
   * is tried too, so the press never makes the plan end later. Any other choice made meanwhile wins: the search is dropped.
   */
  const findFastest = async (): Promise<void> => {
    if (resetting) { draw(); return; }
    if (search?.running === true && search.k === keyNow()) return;
    const mine = search = { k: keyNow(), text: 'Working out each Longest job choice…', running: true };
    // In place: the button keeps the focus and a number half typed in Custom stays.
    const say = (text: string): void => { const help = [...(paceEl?.childNodes ?? [])].at(-1); if (help !== undefined) help.textContent = text; };
    say(mine.text);
    const mayGo = (): boolean => search === mine && !dead && !resetting && keyNow() === mine.k;
    let best: { cap: number; end: number; jobs: number } | null = null;
    let why = 'Fastest could not be worked out.';
    try {
      for (const cap of [...new Set([...LJ.map((p) => p.cap), capNow()])].sort((a, b) => b - a)) {
        const p = await triedAt(cap);
        if (!mayGo()) break;
        if (p === 'late') { best = null; why = 'Fastest was not worked out in time.'; break; }
        if (p !== null && (best === null || endOf(p) < best.end)) best = { cap, end: endOf(p), jobs: p.jobs.length };
      }
    } catch { best = null; }
    const go = mayGo();
    if (search !== mine) return;
    search = null;
    if (!go) { say(PACE_HELP); return; }
    if (best === null) { search = { k: mine.k, text: why, running: false }; say(why); return; }
    found = { ...best, k: keySt(atCap(0)) };
    say(PACE_HELP);
    const same = best.cap === capNow();
    void d.setCap(best.cap);
    // Nothing is planned again for the choice already set: the button is drawn pressed here, and keeps the focus.
    if (!same) return;
    const focused = paceEl?.contains(host.ownerDocument.activeElement) === true;
    draw();
    if (focused) [...host.querySelectorAll<HTMLElement>('[data-t="pace-pick"]')].at(-1)?.focus();
  };

  const draw = (): void => {
    if (cur === null) return;
    const { base, names } = cur;
    const my = ++token;
    const tiles = tilesFor(base, names);
    const line = lineView(base);
    // A cap picked or typed while Reset is on its way is not taken: the control is drawn again with the cap held.
    // A refused cap (capTotal) draws the plan without it: its button keeps the count that was refused.
    const pace = paceEl = paceView({ rows: base.pass1Jobs, cap: d.getCap(), endS: endOf(base), ...(base.capTotal === null ? { jobs: base.jobs.length } : {}), about: base.jobsAbout === true, onFastest: () => { void findFastest(); }, fastest: foundIn(base),
      ...(search !== null && search.k === keyNow() ? { status: search.text } : {}), onCap: (cap) => { if (!resetting) void d.setCap(cap); else draw(); } });
    const sooner = el('div');
    // "N more formulas" in the Split is the same button after the draw: it keeps the keyboard focus.
    const heldMore = (host.ownerDocument.activeElement as HTMLElement | null)?.getAttribute?.('data-t') === 'split-more' && host.contains(host.ownerDocument.activeElement);
    host.replaceChildren(tiles, line, pace, sooner);
    if (heldMore) host.querySelector<HTMLElement>('[data-t="split-more"]')?.focus({ preventScroll: true });
    // Finish sooner is worked out on a press, not on every draw: it plans the plan again with the date-setting chain bought (one more engine call,
    // cached by the wizard), under the same time limit as the Days added plans.
    const ask = el('button', { cls: 'in-btn', text: 'Finish sooner' });
    ask.type = 'button';
    const say = (t: string): void => { sooner.replaceChildren(el('span', { cls: 'in-note', text: t })); };
    if (offer !== null && offer.base === base) {
      if (offer.sooner === null) say('Buying the items of the jobs that set the date would not finish the plan sooner.');
      else sooner.replaceChildren(soonerView({ sooner: offer.sooner, baseTotal: totalWithHaul(base), onApply: (keys) => { d.setDec(new Set([...d.getDec(), ...keys])); d.decided(); } }));
      return;
    }
    ask.addEventListener('click', () => {
      ask.disabled = true;
      say('Working out the finish with the items of the jobs that set the date bought…');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<'late'>((res) => { timer = setTimeout(() => res('late'), d.timeoutMs); });
      const work = finishSooner(base, (keys) => d.replan(new Set([...d.getDec(), ...keys]))).catch(() => 'failed' as const);
      void Promise.race([work, limit]).then((r) => {
        clearTimeout(timer);
        if (my !== token) return;
        if (r === 'late' || r === 'failed') { say(r === 'late' ? 'The plan did not answer in time.' : 'The plan could not be worked out.'); return; }
        offer = { base, sooner: r };
        draw();
      });
    });
    sooner.append(ask);
  };

  const update = (base: FPlan, names: ReadonlyMap<number, string>): void => {
    host.setAttribute('data-w', widthOf(d.width()));
    cur = { base, names };
    // The plan already seen, drawn again (a row selected, a group opened, a market read): no plan to take in. What the wizard moved in that draw
    // with no change of its own (a Buy dropped for a price gone for certain) is put in place now, so the player's next change does not carry it.
    if (base === prevPlan) { sync(); resolve(); request(); prune(); draw(); return; }
    prevPlan = base;
    sync();
    const k = planKey(base);
    // A plan made for a state the player has left already (its re-plan is on the way): drawn, never a change, never "was".
    if (k !== keyNow()) { draw(); return; }
    // A plan at prices a newer plan already replaced: drawn, never kept.
    const ep = epochOf(base);
    if (epoch !== null && ep < epoch) { draw(); return; }
    const newer = epoch !== null && ep > epoch;
    epoch = ep;
    drawn += 1;
    // A new plan drawn: the plans that failed before get their tries again.
    failed.clear();
    const t = totalsOf(base);
    const old = seen.get(k);
    // Prices moved (a newer price epoch, or the same state planned again with other figures), so the plans asked for before are asked again:
    // a change whose plan is drawn at the new prices is never credited with the price move. With no plan kept for the state, the last total
    // drawn for it tells.
    const moved = newer || (old !== undefined ? old !== base && !sameTotals(totalsOf(old), t)
      : lastCur !== null && lastCur.k === k && lastCur.total !== null && t.total !== null && lastCur.total !== t.total);
    if (moved) {
      seen.clear(); asking.clear(); gen += 1;
      // Only a newer price epoch puts "was" at other prices than the plan drawn: its total is hidden until the plan for `s0` at them lands.
      // A re-plan at the same prices (a total that appeared or went, a volume or home moved) keeps it.
      if (!newer) base0At = gen;
    }
    seen.set(k, base);
    // While Reset is on its way the cap is still the one it goes back from: the cap it goes back to stays (its own reset may wait for a change in
    // flight, and a Buy made meanwhile keeps the line from taking the cap again once Reset is done).
    if (entries.length === 0) { base0 = withTotal(t); base0Key = k; base0Gen = gen; base0At = gen; if (!resetting) cap0 = d.getCap(); }
    else if (lastCur !== null && lastCur.k === k && t.total !== null && lastCur.total !== null && base0 !== null && base0.total !== null) {
      // A re-plan that is not a change: "was" moves by the plan's move, so a price move is never credited to a change.
      // Its total is at the new prices at once; the plan for `s0` at them still replaces it when it lands.
      base0 = { ...base0, total: base0.total + (t.total - lastCur.total) };
      base0At = gen;
    }
    lastCur = { k, total: t.total ?? (lastCur?.k === k ? lastCur.total : null) };
    resolve();
    request();
    prune();
    draw();
  };

  refresh();
  return { host, update, prices, wasEnd: () => shownWas()?.end ?? null, decisions, settle, noting, dropped, reverting, reserve: () => ++seq, resetting: () => resetting, reset: () => { if (!resetting) reset(); }, handOver, takeOver, dispose: () => { dead = true; } };
}
