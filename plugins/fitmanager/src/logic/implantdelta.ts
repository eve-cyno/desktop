// What a choice of implants changes in the rail: the stats of an evaluation with the implants against one without. Pure. It reads `ev.stats` through its own short
// table, with the rail's string ids and the rail's display rounding (src/pages/rail-view.ts rowsOf), so a change below what the rail shows is no row. rowsOf, layersOf and the Tank code stay untouched;
// a test checks that every `rail` entry of the table names a row that rowsOf draws. The repair rows are delta-only: the rail draws no repair row.
import type { Evaluation, StatBlock } from '../engine/types.js';
import { formatNumber, MINUS } from './format.js';
import { t, type StringId } from './strings.js';

export interface DeltaRow { key: string; label: string; delta: string; text: string; dir: 'up' | 'down' }

type Read = (ev: Evaluation) => number | undefined;
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const at = (ev: Evaluation, ...path: string[]): number | undefined => {
  let o: unknown = ev.stats;
  for (const p of path) { if (typeof o !== 'object' || o === null) return undefined; o = (o as Record<string, unknown>)[p]; }
  return num(o);
};
/** The rail's floorTo (rail-view.ts), kept here so a logic module does not import a view. */
const floorTo = (v: number, digits = 0): number => { const k = 10 ** digits; return Math.floor(v * k + 1e-9) / k; };
const floored = (v: number | undefined, digits = 0): number | undefined => (v === undefined ? undefined : floorTo(v, digits));

interface Entry {
  /** The stats path, "dps.total". */
  key: string;
  /** The rail block and the id of the rail's row label that rowsOf draws; `big` for the block's big value (no row). Absent for a delta-only entry. */
  rail?: { block: StatBlock; label: StringId | 'big' };
  label: () => string;
  /** The value as the rail shows it. */
  read: Read;
  /** The delta text of a signed figure. */
  unit?: StringId;
}
const rail = (key: string, block: StatBlock, label: StringId, read: Read, unit?: StringId): Entry => ({ key, rail: { block, label }, label: () => t(label), read, ...(unit === undefined ? {} : { unit }) });

export const TABLE: readonly Entry[] = [
  { key: 'dps.total', rail: { block: 'dps', label: 'big' }, label: () => t('fm.imp.fit.k.dps'), read: (ev) => at(ev, 'dps', 'total') ?? num(ev.stats.dps) },
  { key: 'tank.ehp', rail: { block: 'tank', label: 'big' }, label: () => t('fm.imp.fit.k.ehp'), read: (ev) => floored(at(ev, 'tank', 'ehp')) },
  ...(['shield', 'armor', 'hull'] as const).map((layer): Entry => ({ key: `tank.repair.${layer}`, label: () => t('fm.imp.fit.rep', { layer: t(`fm.rail.layer.${layer}`) }), read: (ev) => { const v = at(ev, 'tank', 'repair', layer); return v === undefined ? undefined : Math.round(v * 10) / 10; }, unit: 'fm.imp.fit.u.hps' })),
  rail('capacitor.capacity', 'capacitor', 'fm.rail.k.capacity', (ev) => floored(at(ev, 'capacitor', 'capacity')), 'fm.rail.u.gj'),
  rail('capacitor.rechargeSec', 'capacitor', 'fm.rail.k.rechargeSec', (ev) => at(ev, 'capacitor', 'rechargeSec'), 'fm.rail.u.s'),
  rail('capacitor.stablePct', 'capacitor', 'fm.rail.k.stablePct', (ev) => (ev.stats.capacitor?.stable === true ? at(ev, 'capacitor', 'stablePct') : undefined), 'fm.rail.u.pct'),
  rail('capacitor.secondsToEmpty', 'capacitor', 'fm.rail.k.secondsToEmpty', (ev) => (ev.stats.capacitor?.stable === true ? undefined : floored(at(ev, 'capacitor', 'secondsToEmpty'))), 'fm.rail.u.s'),
  rail('navigation.speed', 'navigation', 'fm.rail.k.speed', (ev) => at(ev, 'navigation', 'speed'), 'fm.rail.u.ms'),
  rail('navigation.alignTime', 'navigation', 'fm.rail.k.alignTime', (ev) => floored(at(ev, 'navigation', 'alignTime'), 2), 'fm.rail.u.s'),
  rail('navigation.signatureRadius', 'navigation', 'fm.rail.k.signatureRadius', (ev) => at(ev, 'navigation', 'signatureRadius'), 'fm.rail.u.m'),
  rail('targeting.lockRange', 'targeting', 'fm.rail.k.lockRange', (ev) => { const v = at(ev, 'targeting', 'lockRange'); return v === undefined ? undefined : Math.round(v / 100) / 10; }, 'fm.rail.u.km'),
  rail('targeting.scanResolution', 'targeting', 'fm.rail.k.scanResolution', (ev) => floored(at(ev, 'targeting', 'scanResolution')), 'fm.rail.u.mm'),
  rail('targeting.maxLockedTargets', 'targeting', 'fm.rail.k.maxTargets', (ev) => at(ev, 'targeting', 'maxLockedTargets')),
  rail('drones.dps', 'drones', 'fm.rail.k.droneDps', (ev) => at(ev, 'drones', 'dps'), 'fm.rail.dps'),
  rail('drones.maxActive', 'drones', 'fm.rail.k.droneMaxActive', (ev) => at(ev, 'drones', 'maxActive')),
];

/** "+12.5", "−3": the figure with its sign (U+2212 for a negative), at most 2 decimals, thousands separators. */
const signedNumber = (d: number): string => (d < 0 ? MINUS : '+') + formatNumber(Math.abs(d));

/** The stats an evaluation with implants changes against one without, in the rail's order, as "Max velocity +12.5 m/s". A stat missing on either side, or equal as the rail shows it, gives no row. */
export function deltaRows(withEv: Evaluation, withoutEv: Evaluation): DeltaRow[] {
  const rows: DeltaRow[] = [];
  for (const e of TABLE) {
    const a = e.read(withEv); const b = e.read(withoutEv);
    if (a === undefined || b === undefined) continue;
    // each side is rounded first: 300.004 against 299.996 is 300 against 300 (the rail shows no change), not a difference of 0.008
    const d = Math.round((Math.round(a * 100) - Math.round(b * 100))) / 100;
    if (d === 0) continue;
    const figure = signedNumber(d);
    // "DPS +30" and "EHP +1,240" read the figure bare; a unit id wraps it ("+12.5 m/s", "+2.01 %"; the rail's { n } texts have the sign inside n).
    const delta = e.unit === undefined ? figure : t(e.unit, { n: figure });
    const label = e.label();
    rows.push({ key: e.key, label, delta, text: t('fm.imp.fit.row', { stat: label, delta }), dir: d > 0 ? 'up' : 'down' });
  }
  return rows;
}
