// Pure view model of a session: no DOM, no host calls, no clock reads (`nowMs` is a parameter).
import {
  characterMiningMs, isMiningAt, miningTimeMs, sessionClockMs, unitsOf, MIN_RATE_MS,
  type CharacterLedger, type OreTally, type Session,
} from './ledger.js';
import { iskLabel } from './format.js';
import { oreInfo } from './ores.js';
import type { Basis, Prices } from './prices.js';
import { mineralValuePerUnit, reprocessedValue, yieldList } from './reprocess.js';
import { MATERIALS } from './reprocess.generated.js';

/** Which of the raw and the reprocessed value is strictly higher after rounding to whole ISK; null when equal or not comparable. */
export type More = 'raw' | 'repro' | null;

export interface OreRepro {
  /** Reprocessed value; null when the ore is not reprocessable or a mineral price is missing. A lower bound (see `lowerBound`) when the ore's own price is missing. */
  isk: number | null;
  reprocessable: boolean;
  /** Units left over after whole portions (valued at the ore price). 0 when not reprocessable. */
  remainderUnits: number;
  /** The minerals reprocessing yields (quantity above 0), for the row title. */
  minerals: Array<{ id: number; name: string; qty: number }>;
  /** A component price is the average on the Jita basis (failed or empty), or still pending: the value mixes two kinds of price. */
  mixed: boolean;
  /** A component price is the average only until its Jita call has had its turn: the value reads "at least". Absent counts as false. */
  pending?: boolean;
  /** The ore has no price and units are left over: the value is the minerals only, so it reads "at least". Absent counts as false. */
  lowerBound?: boolean;
  /** Every component is on the average basis (see `mixed`): the file says `average`, not `mixed`. Absent counts as false. */
  allAverage?: boolean;
  more: More;
}

/** The reprocessed sum of a character or of the totals. Non-reprocessable types count at their raw value. */
export interface SumRepro {
  /** Sum of the known contributions; null when none is known. */
  isk: number | null;
  /** Some contribution is unknown, priced on the average while the Jita sell is still loading, or a lower-bound row (ore unpriced): the sum is "at least". A fallback (failed or empty) alone is not: the price note marks it. */
  partial: boolean;
  more: More;
}

export interface OreRow {
  ore: string;
  units: number;
  m3: number | null;
  isk: number | null;
  critHits: number;
  /** Extra units that came from crit lines (already part of `units`). */
  critUnits: number;
  /** This ore's units over the row owner's units; 0 with no units. */
  share: number;
  priced: boolean;
  /** The average is shown for the selected best-sell basis (the Jita price was unavailable, or ignored: see `jitaIgnored`). */
  fallback: boolean;
  /** The Jita best sell was ignored as an outlier (above twice the mineral value); the average is shown if there is one. Absent counts as false. */
  jitaIgnored?: boolean;
  /** `fallback`, and only because the best-sell call is still waiting for its paced turn (not a failure). */
  pending: boolean;
  /** Price per unit used, or null when unpriced. */
  price: number | null;
  /** The form the price came from: the compressed form's (1:1 with the ore), the ore's own, or null when unpriced. Absent counts as null. */
  priceForm?: PriceForm | null;
  repro: OreRepro;
}

export interface CharRow {
  key: string;
  label: string;
  state: CharacterLedger['state'];
  stopReason?: string;
  units: number;
  m3: number;
  isk: number | null;
  iskPerHourMining: number | null;
  iskPerHourSession: number | null;
  residueUnits: number;
  /** What the residue held: volume and value of the lost units, from the ore each was booked to. Shown only, never added to units, m3 or ISK. */
  residueM3: number;
  residueIsk: number | null;
  /** Residue over mined plus residue, by units; 0 with neither. */
  residueShare: number;
  /** The m3 is a lower bound: some residue is unattributed, or of an ore with no volume. */
  residuePartialM3: boolean;
  /** The ISK is a lower bound: some residue is unattributed or of an unpriced ore (only with a known ISK; null ISK is a plain dash). */
  residuePartialIsk: boolean;
  repro: SumRepro;
  ores: OreRow[];
}

export interface ProductRow { id: number; name: string; qty: number; price: number | null; isk: number | null }
/** Units valued at the ore price; `atLeast` when some of them have no price (null ISK: none has one). */
export interface OreValued { units: number; isk: number | null; atLeast: boolean }
/** What the session's pooled stacks reprocess to; its total is `totals.repro`. */
export interface Products { rows: ProductRow[]; rest: OreValued | null; raw: OreValued | null }

export interface ViewModel {
  startT: number | null;
  chars: CharRow[];
  /** Per-ore totals over all characters. */
  totalOres: OreRow[];
  products: Products;
  totals: { isk: number | null; units: number; m3: number; residueUnits: number; residueM3: number; residueIsk: number | null; residueShare: number; residuePartialM3: boolean; residuePartialIsk: boolean; repro: SumRepro };
  iskPerHourMining: number | null;
  iskPerHourSession: number | null;
  miningMs: number;
  sessionMs: number;
  unpricedOreTypes: number;
  /** Distinct ore names whose Jita best sell was ignored as above twice their mineral value; empty on the average basis. */
  ignoredJitaOres: string[];
  /** Distinct ore names shown on the average because the best-sell price was unavailable (failed or empty answer); empty on the average basis. */
  fallbackOres: string[];
  /** Distinct ore names shown on the average only until their best-sell call has had its turn; empty on the average basis. */
  pendingOres: string[];
  /** Distinct mineral names shown on the average on the Jita basis because their best-sell price was unavailable. */
  fallbackMaterials: string[];
  /** Distinct mineral names on the average only until their best-sell call has had its turn. */
  pendingMaterials: string[];
  /** Distinct minerals of the shown ores that have no price at all. */
  unpricedMaterials: number;
  basis: Basis;
  priceLabel: { text: string; stale: boolean } | null;
  priceStatus: ReturnType<Prices['status']>;
}

const HOUR_MS = 3_600_000;

/** ISK per hour, or null when the clock is under MIN_RATE_MS, ISK is unknown, or the result is not finite. */
function rate(isk: number | null, clockMs: number): number | null {
  if (isk === null || !(clockMs >= MIN_RATE_MS)) return null;
  const r = isk / (clockMs / HOUR_MS);
  return Number.isFinite(r) ? r : null;
}

interface Acc { units: number; critUnits: number; critHits: number }

/** Which form of the ore a price came from. */
export type PriceForm = 'compressed' | 'ore';

interface OrePrice { price: number | null; fallback: boolean; pending: boolean; ignored: boolean; form: PriceForm | null }

/**
 * The ore's price per unit on the basis. One unit of Compressed ore is one unit of ore with the same minerals, and the compressed form is the one that
 * trades, so it is tried first. Order: a real (not fallback, not ignored) price of the compressed form, then of the raw ore; then the averages on the Jita
 * basis (compressed, then raw; `fallback`); else unpriced. The outlier guard applies to each candidate: a Jita sell above twice the minerals' value is not a price.
 */
function orePrice(info: ReturnType<typeof oreInfo>, p: Prices, basis: Basis): OrePrice {
  const none: OrePrice = { price: null, fallback: false, pending: false, ignored: false, form: null };
  if (info === null) return none;
  const cands: Array<{ id: number; form: PriceForm }> = [];
  if (info.compressedId !== undefined) cands.push({ id: info.compressedId, form: 'compressed' });
  cands.push({ id: info.typeId, form: 'ore' });
  const ok = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;
  let m: number | null | undefined; // minerals' value per unit, only needed for the guard
  let ignored = false;
  for (const c of cands) {
    const q = p.price(c.id, basis);
    if (!ok(q.isk) || q.fallback) continue; // no Jita sell (or the average basis has none): the next candidate, the averages come last
    if (basis === 'jita') {
      m ??= mineralValuePerUnit(info.typeId, p, basis);
      if (m !== null && q.isk > 2 * m) { ignored = true; continue; }
    }
    return { price: q.isk, fallback: false, pending: false, ignored: false, form: c.form };
  }
  if (basis === 'jita') {
    for (const c of cands) {
      const avg = p.price(c.id, 'average').isk;
      if (!ok(avg)) continue;
      return { price: avg, fallback: true, pending: !ignored && cands.some((x) => p.jitaPending(x.id)), ignored, form: c.form };
    }
  }
  return { ...none, ignored };
}

function oreRow(name: string, a: Acc, ownerUnits: number, p: Prices, basis: Basis): OreRow {
  const info = oreInfo(name);
  const { price, fallback, pending, ignored, form } = orePrice(info, p, basis);
  const rv = reprocessedValue(name, a.units, p, basis, { price, fallback, pending });
  const isk = price === null ? null : a.units * price;
  const repro: OreRepro = {
    isk: rv.isk,
    reprocessable: rv.reprocessable,
    remainderUnits: rv.remainderUnits,
    minerals: yieldList(name, a.units),
    mixed: rv.basisMix,
    pending: rv.pending,
    lowerBound: rv.lowerBound,
    allAverage: rv.allAverage,
    more: rv.reprocessable && !fallback && !rv.basisMix && !rv.lowerBound ? compare(isk, rv.isk) : null,
  };
  return {
    ore: name,
    units: a.units,
    m3: info === null ? null : a.units * info.volume,
    isk,
    critHits: a.critHits,
    critUnits: a.critUnits,
    share: ownerUnits > 0 ? a.units / ownerUnits : 0,
    priced: price !== null,
    fallback,
    pending,
    ...(ignored ? { jitaIgnored: true } : {}),
    price,
    priceForm: form,
    repro,
  };
}

/** The strictly higher value at the displayed text (two decimals, M or B, as the view prints it); null when either is unknown or they read the same. */
export function compare(raw: number | null, repro: number | null): More {
  if (raw === null || repro === null) return null;
  const a = iskLabel(raw);
  const b = iskLabel(repro);
  if (a === null || b === null || a === b) return null;
  return raw > repro ? 'raw' : 'repro';
}

/**
 * The reprocessed sum of rows (non-reprocessable ones count raw). The marker needs both sums known, neither partial (raw: every row priced;
 * reprocessed: every contribution known), and no row with a pending or fallback component on either side.
 */
function reproSum(rows: readonly OreRow[]): SumRepro {
  let isk: number | null = null;
  let partial = false;
  let rawKnown = true;
  let mixed = false;
  let reproShort = false;
  for (const r of rows) {
    const v = r.repro.reprocessable ? r.repro.isk : r.isk;
    if (v === null) partial = true; else isk = (isk ?? 0) + v;
    if (r.repro.pending === true || r.repro.lowerBound === true) reproShort = true;
    if (r.isk === null) rawKnown = false;
    if (r.fallback || r.pending || r.repro.mixed) mixed = true;
  }
  const raw = sumIsk(rows);
  return { isk, partial: partial || reproShort, more: rawKnown && !partial && !mixed ? compare(raw, isk) : null };
}

/** Mineral names (and the count without any price) over the reprocessed output of rows, from the price book. */
function materialNotes(rows: readonly OreRow[], p: Prices, basis: Basis): { fallback: string[]; pending: string[]; unpriced: number } {
  const ids = new Set<number>();
  for (const r of rows) for (const m of r.repro.minerals) ids.add(m.id);
  const fallback: string[] = [];
  const pending: string[] = [];
  let unpriced = 0;
  for (const id of [...ids].sort((a, b) => a - b)) {
    const q = p.price(id, basis);
    const name = MATERIALS[id] ?? String(id);
    if (q.isk === null || !Number.isFinite(q.isk) || !(q.isk > 0)) unpriced++;
    else if (basis !== 'average' && q.fallback) (p.jitaPending(id) ? pending : fallback).push(name);
  }
  return { fallback, pending, unpriced };
}

/** The "Reprocesses to" table: minerals summed over the pooled ore rows, then the part portions and the ore that does not reprocess. */
function productsOf(rows: readonly OreRow[], p: Prices, basis: Basis): Products {
  const qty = new Map<number, { name: string; qty: number }>();
  const rest: OreValued = { units: 0, isk: null, atLeast: false };
  const raw: OreValued = { units: 0, isk: null, atLeast: false };
  const put = (to: OreValued, units: number, isk: number | null): void => {
    to.units += units;
    if (isk === null) to.atLeast = true; else to.isk = (to.isk ?? 0) + isk;
  };
  for (const r of rows) {
    if (!r.repro.reprocessable) { put(raw, r.units, r.isk); continue; }
    for (const m of r.repro.minerals) {
      const sum = qty.get(m.id) ?? { name: m.name, qty: 0 };
      sum.qty += m.qty;
      qty.set(m.id, sum);
    }
    const n = r.repro.remainderUnits;
    if (n > 0) put(rest, n, r.price === null ? null : n * r.price);
  }
  const products = [...qty].map(([id, m]): ProductRow => {
    const q = p.price(id, basis).isk;
    const price = q !== null && Number.isFinite(q) && q > 0 ? q : null;
    return { id, name: m.name, qty: m.qty, price, isk: price === null ? null : m.qty * price };
  }).sort((a, b) => (b.isk ?? -1) - (a.isk ?? -1) || a.name.localeCompare(b.name));
  const line = (v: OreValued): OreValued | null => (v.units > 0 ? { ...v, atLeast: v.isk !== null && v.atLeast } : null);
  return { rows: products, rest: line(rest), raw: line(raw) };
}

interface Resid { units: number; m3: number; isk: number | null; share: number; partialM3: boolean; partialIsk: boolean }

/** Residue of one row (a character or the total), valued like the ore rows (same price and basis). `minedUnits` is that row's mined units. */
function residueOf(byOre: ReadonlyMap<string, number>, unattributed: number, minedUnits: number, p: Prices, basis: Basis): Resid {
  let units = unattributed;
  let m3 = 0;
  let isk: number | null = null;
  let partialM3 = unattributed > 0;
  let partialIsk = unattributed > 0;
  for (const [name, n] of byOre) {
    units += n;
    const info = oreInfo(name); // the residue is valued raw: no reprocessed value is needed here
    const price = orePrice(info, p, basis).price;
    if (info === null) partialM3 = true; else m3 += n * info.volume;
    if (price === null) partialIsk = true; else isk = (isk ?? 0) + n * price;
  }
  const all = units + minedUnits;
  return { units, m3, isk, share: all > 0 ? units / all : 0, partialM3, partialIsk: isk !== null && partialIsk };
}

function sumIsk(rows: readonly OreRow[]): number | null {
  let t: number | null = null;
  for (const r of rows) if (r.isk !== null) t = (t ?? 0) + r.isk;
  return t;
}

export function summarize(
  s: Session, p: Prices, basis: Basis, nowMs: number,
  names: (key: string, characterId?: number) => string | null,
): ViewModel {
  const order = [...s.characters.values()]
    .map((c, i) => ({ c, i, first: c.intervals.length > 0 ? c.intervals[0]![0] : Infinity }))
    .sort((a, b) => (a.first === b.first ? a.i - b.i : a.first < b.first ? -1 : 1))
    .map((x) => x.c);

  const sessionMs = sessionClockMs(s, nowMs);
  const miningMs = miningTimeMs(s, nowMs);
  const total = new Map<string, Acc>();
  const chars: CharRow[] = [];
  const residueTotal = new Map<string, number>();
  let residueUnattr = 0;

  order.forEach((c, idx) => {
    const units = unitsOf(c);
    const tallies: Array<[string, OreTally]> = [...c.ores.entries()];
    const ores = tallies.map(([name, t]) =>
      oreRow(name, { units: t.units + t.critUnits, critUnits: t.critUnits, critHits: t.critHits }, units, p, basis));
    for (const [name, t] of tallies) {
      const a = total.get(name) ?? { units: 0, critUnits: 0, critHits: 0 };
      a.units += t.units + t.critUnits; a.critUnits += t.critUnits; a.critHits += t.critHits;
      total.set(name, a);
    }
    for (const [name, n] of c.residueByOre) residueTotal.set(name, (residueTotal.get(name) ?? 0) + n);
    residueUnattr += c.residueUnattributed;
    const res = residueOf(c.residueByOre, c.residueUnattributed, units, p, basis);
    const isk = sumIsk(ores);
    const row: CharRow = {
      key: c.key,
      label: names(c.key, c.characterId) ?? `Client ${idx + 1}`,
      state: c.state === 'mining' && !isMiningAt(c, nowMs) ? 'idle' : c.state, // no stop line, no yield for a tail: not mining any more
      units,
      m3: ores.reduce((n, o) => n + (o.m3 ?? 0), 0),
      isk,
      iskPerHourMining: rate(isk, characterMiningMs(c, nowMs)),
      iskPerHourSession: rate(isk, sessionMs),
      residueUnits: c.residueUnits,
      residueM3: res.m3,
      residueIsk: res.isk,
      residueShare: res.share,
      residuePartialM3: res.partialM3,
      residuePartialIsk: res.partialIsk,
      repro: reproSum(ores),
      ores,
    };
    if (c.stopReason !== undefined) row.stopReason = c.stopReason;
    chars.push(row);
  });

  const totalUnits = chars.reduce((n, c) => n + c.units, 0);
  const resTotal = residueOf(residueTotal, residueUnattr, totalUnits, p, basis);
  const totalOres = [...total.entries()].map(([name, a]) => oreRow(name, a, totalUnits, p, basis));
  const isk = sumIsk(totalOres);
  const fallbackOres = basis === 'average' ? [] : totalOres.filter((o) => o.fallback && !o.pending && o.jitaIgnored !== true).map((o) => o.ore);
  const ignoredJitaOres = totalOres.filter((o) => o.jitaIgnored === true).map((o) => o.ore);
  const pendingOres = basis === 'average' ? [] : totalOres.filter((o) => o.pending).map((o) => o.ore);

  const notes = materialNotes(totalOres, p, basis);

  return {
    startT: s.firstYieldT,
    chars,
    totalOres,
    products: productsOf(totalOres, p, basis),
    totals: { isk, units: totalUnits, m3: chars.reduce((n, c) => n + c.m3, 0), residueUnits: resTotal.units, residueM3: resTotal.m3, residueIsk: resTotal.isk, residueShare: resTotal.share, residuePartialM3: resTotal.partialM3, residuePartialIsk: resTotal.partialIsk, repro: reproSum(totalOres) },
    iskPerHourMining: rate(isk, miningMs),
    iskPerHourSession: rate(isk, sessionMs),
    miningMs,
    sessionMs,
    unpricedOreTypes: totalOres.filter((o) => !o.priced).length,
    ignoredJitaOres,
    fallbackOres,
    pendingOres,
    fallbackMaterials: notes.fallback,
    pendingMaterials: notes.pending,
    unpricedMaterials: notes.unpriced,
    basis,
    priceLabel: p.label(basis),
    priceStatus: p.status(),
  };
}
