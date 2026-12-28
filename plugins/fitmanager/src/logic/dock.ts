// The proposals dock, pure part: the figures of a card, the count of changes, the time of an ask, the cut of the ask text, the name of a consumer.
// Nothing here reads the engine, the store or the page; src/app/dock.ts feeds it. Texts come from strings.ts. A proposal carries no numbers: everything shown is computed here from
// evaluations the page made.
import type { EngineFit, Evaluation } from '../engine/types.js';
import { signedPercent } from './acceptance.js';
import { statsFromEvaluation } from './compare.js';
import { formatNumber, plural } from './format.js';
import { t } from './strings.js';
import { cleanLine } from '../pages/sanitize.js';
import type { ChangeLine } from './solver.js';

/** The request is cut at 80 characters with an ellipsis; the whole text is the tooltip and a screen-reader span. */
export const ASK_CUT = 80;
/** The ids of built-in consumers and the names they are shown under. Any other id is shown as it came, cleaned. */
const BUILT_IN_NAMES: Readonly<Record<string, () => string>> = { 'dev.evecyno.aichat': () => t('fm.dk.consumer.aichat') };
const CONSUMER_MAX = 60;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function consumerName(id: string): string {
  const known = BUILT_IN_NAMES[id];
  if (known !== undefined) return known();
  const a = Array.from(cleanLine(id));
  return a.length <= CONSUMER_MAX ? a.join('') : a.slice(0, CONSUMER_MAX).join('');
}

/**
 * The `{time}` of a group header and an answer: a time of today as `formatTime` gives it (the app's UTC HH:MM); a time of an earlier day "D Mon HH:MM" ("10 Nov 14:20"),
 * the day and the month in UTC, English month names. Never the badge date.
 */
export function askTime(ms: number, nowMs: number, formatTime: (ms: number) => string): string {
  const d = new Date(ms); const n = new Date(nowMs);
  const same = d.getUTCFullYear() === n.getUTCFullYear() && d.getUTCMonth() === n.getUTCMonth() && d.getUTCDate() === n.getUTCDate();
  return same ? formatTime(ms) : t('fm.dk.time.old', { day: String(d.getUTCDate()), month: MONTHS[d.getUTCMonth()]!, time: formatTime(ms) });
}

/** The request text for the header. `shown` is cut at 80 characters with an ellipsis (only when it was cut); `full` is the whole cleaned text. */
export function cutAsk(text: string): { shown: string; full: string; cut: boolean } {
  const full = cleanLine(text);
  const a = Array.from(full);
  return a.length <= ASK_CUT ? { shown: full, full, cut: false } : { shown: `${a.slice(0, ASK_CUT).join('').trimEnd()}…`, full, cut: true };
}

const slotKey = (m: EngineFit['modules'][number]): string => `${m.group}:${m.index}`;
const sig = (m: EngineFit['modules'][number]): string => `${m.typeId}/${m.chargeTypeId ?? 0}`;

/**
 * The number of changes between two fits: every slot whose module or charge differs counts one (an add, a removal and a swap are one each); modules with no slot index are matched as a
 * multiset per group; every drone type whose quantity differs counts one. The hull is not counted (a convert changes the modules).
 */
export function changeCount(base: EngineFit, next: EngineFit): number {
  let n = 0;
  const slotted = (f: EngineFit): Map<string, string> => new Map(f.modules.filter((m) => m.index !== null).map((m) => [slotKey(m), sig(m)]));
  const a = slotted(base); const b = slotted(next);
  for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) n++;
  const loose = (f: EngineFit): Map<string, number> => {
    const out = new Map<string, number>();
    for (const m of f.modules) if (m.index === null) out.set(`${m.group}|${sig(m)}`, (out.get(`${m.group}|${sig(m)}`) ?? 0) + 1);
    return out;
  };
  const la = loose(base); const lb = loose(next);
  const per = new Map<string, { out: number; in: number }>();
  for (const k of new Set([...la.keys(), ...lb.keys()])) {
    const g = k.split('|')[0]!; const e = per.get(g) ?? { out: 0, in: 0 };
    const x = la.get(k) ?? 0; const y = lb.get(k) ?? 0;
    if (x > y) e.out += x - y; else e.in += y - x;
    per.set(g, e);
  }
  for (const e of per.values()) n += Math.max(e.out, e.in);
  const drones = (f: EngineFit): Map<number, number> => { const out = new Map<number, number>(); for (const d of f.drones) out.set(d.typeId, (out.get(d.typeId) ?? 0) + d.quantity); return out; };
  const da = drones(base); const db = drones(next);
  for (const k of new Set([...da.keys(), ...db.keys()])) if ((da.get(k) ?? 0) !== (db.get(k) ?? 0)) n++;
  return n;
}

/** What a card needs from one evaluation: the two figures of a ready card, whether the fit is valid (no hard violation) and the first thing the engine does not model. */
export interface Figures { dps: number; ehp: number; valid: boolean; effect: string | null }
export function figuresOf(ev: Evaluation): Figures {
  const s = statsFromEvaluation(ev);
  const effect = ev.flags.unmodelled[0]?.what;
  return {
    dps: s.dps ?? 0, ehp: s.ehp ?? 0, valid: !ev.violations.some((v) => v.severity === 'hard'),
    effect: effect === undefined ? null : cleanLine(effect) || null,
  };
}

const whole = (n: number): string => formatNumber(Math.round(n));
const pct = (cand: number, base: number): string => signedPercent(cand, base) ?? '–';

/** The figures line of a ready card: "{k} changes · DPS {a} → {b} ({d}) · EHP {x} → {y} ({e}) · Fits". {a} and {x} are the base fit's, {b} and {y} the proposal's, both under the same skills. */
export function figuresLine(changes: number, base: Figures, next: Figures): string {
  return t('fm.dk.3.n', {
    changes: t(plural(changes, { one: 'fm.cp.ba.changes.one', other: 'fm.cp.ba.changes.other' }) as 'fm.cp.ba.changes.one', { n: formatNumber(changes) }),
    a: whole(base.dps), b: whole(next.dps), d: pct(next.dps, base.dps), x: whole(base.ehp), y: whole(next.ehp), e: pct(next.ehp, base.ehp),
  });
}

/** "{k} proposals" through the plural helper. */
export function countText(k: number): string {
  return t(plural(k, { one: 'fm.dk.14.count.one', other: 'fm.dk.14.count.other' }) as 'fm.dk.14.count.one', { k: formatNumber(k) });
}

/** Every type id the module lines of two fits name (modules and charges): one itemInfo call resolves them. */
export function changedTypeIds(base: EngineFit, next: EngineFit): number[] {
  const ids = new Set<number>();
  for (const f of [base, next]) for (const m of f.modules) { ids.add(m.typeId); if (m.chargeTypeId !== undefined && m.chargeTypeId > 0) ids.add(m.chargeTypeId); }
  for (const f of [base, next]) for (const d of f.drones) ids.add(d.typeId);
  return [...ids].filter((i) => i > 0);
}

/**
 * The module lines of the Preview (the before-and-after layout of board-compare): per slot the module that went out and the one that came in, then a charge that changed; modules with no slot
 * index are matched as a multiset per group and listed with the group alone. Drones are not listed (the count on the card includes them).
 */
export function moduleChanges(base: EngineFit, next: EngineFit, nameOf: (typeId: number) => string): ChangeLine[] {
  const out: ChangeLine[] = [];
  const slotted = (f: EngineFit): Map<string, EngineFit['modules'][number]> => new Map(f.modules.filter((m) => m.index !== null).map((m) => [slotKey(m), m]));
  const a = slotted(base); const b = slotted(next);
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => { const [gx, ix] = x.split(':'); const [gy, iy] = y.split(':'); return gx === gy ? Number(ix) - Number(iy) : (gx! < gy! ? -1 : 1); });
  for (const k of keys) {
    const x = a.get(k); const y = b.get(k);
    if (x !== undefined && y !== undefined && sig(x) === sig(y)) continue;
    const m = (y ?? x)!;
    const slot = `${m.group} ${m.index! + 1}`;
    if (x !== undefined && y !== undefined && x.typeId === y.typeId) {                    // the same module, another charge
      if (x.chargeTypeId !== undefined && x.chargeTypeId > 0) out.push({ op: 'out', name: nameOf(x.chargeTypeId), slot });
      if (y.chargeTypeId !== undefined && y.chargeTypeId > 0) out.push({ op: 'in', name: nameOf(y.chargeTypeId), slot });
      continue;
    }
    if (x !== undefined) out.push({ op: 'out', name: nameOf(x.typeId), slot });
    if (y !== undefined) out.push({ op: 'in', name: nameOf(y.typeId), slot });
  }
  const loose = (f: EngineFit): Map<string, { group: string; typeId: number; n: number }> => {
    const o = new Map<string, { group: string; typeId: number; n: number }>();
    for (const m of f.modules) if (m.index === null) { const k = `${m.group}|${sig(m)}`; const e = o.get(k) ?? { group: m.group, typeId: m.typeId, n: 0 }; e.n++; o.set(k, e); }
    return o;
  };
  const la = loose(base); const lb = loose(next);
  for (const k of [...new Set([...la.keys(), ...lb.keys()])].sort()) {
    const x = la.get(k); const y = lb.get(k);
    const d = (y?.n ?? 0) - (x?.n ?? 0);
    const e = (x ?? y)!;
    for (let i = 0; i < Math.abs(d); i++) out.push({ op: d < 0 ? 'out' : 'in', name: nameOf(e.typeId), slot: e.group });
  }
  const drones = (f: EngineFit): Map<number, number> => { const o = new Map<number, number>(); for (const d of f.drones) o.set(d.typeId, (o.get(d.typeId) ?? 0) + d.quantity); return o; };
  const da = drones(base); const db = drones(next);
  for (const k of [...new Set([...da.keys(), ...db.keys()])].sort((x, y) => x - y)) {
    const d = (db.get(k) ?? 0) - (da.get(k) ?? 0);
    if (d !== 0) out.push({ op: d < 0 ? 'out' : 'in', name: nameOf(k), slot: t('fm.dk.pv.drones') });          // one line per type, as changeCount counts one
  }
  return out;
}
