// Compare logic: which direction is better, one change (arrow, sign, value, percentage, word), the table for 2 to 4 fits.
import type { Evaluation, SlotGroup } from '../engine/types.js';
import { decimal1, fmtIsk, formatNumber } from './format.js';
import { t } from './strings.js';

export type StatKey = 'dps' | 'volley' | 'ehp' | 'capacitor' | 'speed' | 'lockRange' | 'alignTime' | 'signatureRadius' | 'cpuUsed' | 'pgUsed' | 'calibrationUsed'
  | 'droneBandwidthUsed' | 'droneBayUsed' | 'droneBandwidthCapacity' | 'droneBayCapacity' | 'turretsUsed' | 'launchersUsed' | 'highSlots' | 'midSlots' | 'lowSlots' | 'rigSlots'
  /** The estimate from market data, in ISK; set by the view when the setting is on. */
  | 'price';
type Direction = 'higher' | 'lower' | 'none';

/** The key order is the row order. */
export const DIRECTION: Record<StatKey, Direction> = {
  dps: 'higher', volley: 'higher', ehp: 'higher', capacitor: 'higher', speed: 'higher', lockRange: 'higher',
  alignTime: 'lower', signatureRadius: 'lower',
  cpuUsed: 'lower', pgUsed: 'lower', calibrationUsed: 'lower', droneBandwidthUsed: 'lower', droneBayUsed: 'lower',
  droneBandwidthCapacity: 'higher', droneBayCapacity: 'higher',
  turretsUsed: 'none', launchersUsed: 'none', highSlots: 'none', midSlots: 'none', lowSlots: 'none', rigSlots: 'none',
  price: 'lower',
};
const KEYS = Object.keys(DIRECTION) as StatKey[];

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const field = (o: unknown, k: string): number | undefined => (typeof o === 'object' && o !== null ? num((o as Record<string, unknown>)[k]) : undefined);

/** Reads the engine's stat shapes (plugin-api FitStats; the fake engine emits the same). */
export function statsFromEvaluation(ev: Evaluation): Partial<Record<StatKey, number>> {
  const r = ev.resources;
  const slot = (g: SlotGroup): number | undefined => num(r.slots[g]?.used);
  const raw: Record<StatKey, number | undefined> = {
    dps: field(ev.stats.dps, 'total'), volley: num(ev.stats.volley), ehp: field(ev.stats.tank, 'ehp'), capacitor: field(ev.stats.capacitor, 'capacity'),
    speed: field(ev.stats.navigation, 'speed'), lockRange: field(ev.stats.targeting, 'lockRange'),
    alignTime: field(ev.stats.navigation, 'alignTime'), signatureRadius: field(ev.stats.navigation, 'signatureRadius'),
    cpuUsed: num(r.cpu.used), pgUsed: num(r.pg.used), calibrationUsed: num(r.calibration.used),
    droneBandwidthUsed: num(r.droneBandwidth.used), droneBayUsed: num(r.droneBay.used),
    droneBandwidthCapacity: num(r.droneBandwidth.capacity), droneBayCapacity: num(r.droneBay.capacity),
    turretsUsed: num(r.turrets.used), launchersUsed: num(r.launchers.used),
    highSlots: slot('high'), midSlots: slot('mid'), lowSlots: slot('low'), rigSlots: slot('rig'),
    price: undefined,                                                        // not an engine number: the view adds it from the prices
  };
  const out: Partial<Record<StatKey, number>> = {};
  for (const k of KEYS) if (raw[k] !== undefined) out[k] = raw[k];
  return out;
}

export interface Change { abs: number; pct: number | null; arrow: '▲' | '▼' | ''; verdict: 'better' | 'worse' | 'same' | 'none'; word: string; text: string }

/** "▲ +14 (+2.8 %)": arrow, sign (a real minus for a fall), value, percentage with one decimal; no brackets without a percentage; "0" for no change. */
export function formatChange(abs: number, pct: number | null): string {
  if (abs === 0) return '0';
  const up = abs > 0;
  const sign = up ? '+' : '−';
  const tail = pct === null ? '' : ` (${sign}${decimal1(Math.abs(pct))} %)`;
  return `${up ? '▲' : '▼'} ${sign}${formatNumber(Math.abs(abs))}${tail}`;
}

/** The price row: the same shape as formatChange, the value as compact ISK ("▼ −23.4 M (−5.7 %)"); the full figure is the title of the cell. */
function formatPriceChange(abs: number, pct: number | null): string {
  if (abs === 0) return '0';
  const up = abs > 0;
  const tail = pct === null ? '' : ` (${up ? '+' : '\u2212'}${decimal1(Math.abs(pct))} %)`;
  return `${up ? '▲' : '▼'} ${up ? '+' : ''}${fmtIsk(abs)}${tail}`;
}

export function changeOf(key: StatKey, reference: number, value: number): Change {
  const abs = Math.round((value - reference) * 100) / 100 || 0;
  const pct = reference === 0 ? null : Math.round((abs / Math.abs(reference)) * 1000) / 10 || 0;
  const text = key === 'price' ? formatPriceChange(abs, pct) : formatChange(abs, pct);
  if (abs === 0) return { abs, pct, arrow: '', verdict: 'same', word: '', text };
  const arrow = abs > 0 ? '▲' : '▼';
  const dir = DIRECTION[key];
  if (dir === 'none') return { abs, pct, arrow, verdict: 'none', word: t('fm.cp.noDirection'), text };
  const better = (dir === 'higher') === (abs > 0);
  return { abs, pct, arrow, verdict: better ? 'better' : 'worse', word: better ? t('fm.cp.better') : t('fm.cp.worse'), text };
}

export interface CompareInput { id: string; name: string; valid: boolean; stats: Partial<Record<StatKey, number>> }
export interface CompareTable {
  columns: Array<{ id: string; name: string; reference: boolean; invalidTag: string | null }>;
  rows: Array<{ key: StatKey; direction: Direction; cells: Array<{ value: number | null; change: Change | null }>; delta: Change | null; range: number | null }>;
  extra: { kind: 'delta' | 'range'; head: string; hint: string };
}

/** cols[0] is the reference. Two columns: a last "Δ B − A" column; three or four: a change under each other value and a "Range" column. */
export function buildCompare(cols: CompareInput[]): CompareTable {
  const two = cols.length === 2;
  const rows: CompareTable['rows'] = [];
  for (const key of KEYS) {
    if (!cols.some((c) => c.stats[key] !== undefined)) continue;
    const values = cols.map((c) => c.stats[key] ?? null);
    const ref = values[0] ?? null;
    const cells = values.map((value, i) => ({
      value, change: !two && i > 0 && value !== null && ref !== null ? changeOf(key, ref, value) : null,
    }));
    const present = values.filter((v): v is number => v !== null);
    const second = values[1] ?? null;
    rows.push({
      key, direction: DIRECTION[key], cells,
      delta: two && ref !== null && second !== null ? changeOf(key, ref, second) : null,
      range: !two && present.length > 1 ? Math.max(...present) - Math.min(...present) : null,
    });
  }
  return {
    columns: cols.map((c, i) => ({ id: c.id, name: c.name, reference: i === 0, invalidTag: c.valid ? null : t('fm.cp.4') })),
    rows,
    extra: two ? { kind: 'delta', head: t('fm.cp.delta'), hint: t('fm.cp.delta.hint') } : { kind: 'range', head: t('fm.cp.range'), hint: t('fm.cp.range.hint') },
  };
}

/** How many fits can be compared. */
export function compareHeader(skillLabel: string): string {
  return t('fm.cp.3', { 'skill label': skillLabel });
}

/** The capacity shown after a "used" value ("412.6 / 450"): resources and slots of one evaluation. */
export function capsOf(ev: Evaluation): Partial<Record<StatKey, number>> {
  const r = ev.resources;
  return {
    cpuUsed: r.cpu.capacity, pgUsed: r.pg.capacity, calibrationUsed: r.calibration.capacity, turretsUsed: r.turrets.capacity, launchersUsed: r.launchers.capacity,
    highSlots: r.slots.high.capacity, midSlots: r.slots.mid.capacity, lowSlots: r.slots.low.capacity, rigSlots: r.slots.rig.capacity,
  };
}
