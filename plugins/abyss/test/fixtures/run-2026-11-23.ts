// The synthetic fixture for the overlay: one Abyssal run of three rooms, expanded from a compact series table into GameEvent[].
// Each row is tagged `spike` (a number from docs/spikes/abyss-gamelog.md) or `filler` (invented to make a complete log).
// NPC names are real SDE names, read from tools/spike/npc-table.json by index; the pilots and the cache object are invented.
// Seconds are counted from the session's first line; t = BASE_MS + s * 1000.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameEvent } from '@eve-cyno/plugin-api';

export const FIXTURE_KEY = 'a'.repeat(32);
export const BASE_MS = Date.UTC(2026, 10, 23, 19, 58, 0);
export const NON_NPC_OBJECT = 'Fixture Cache Object';
/** The `N` seconds of the spike (741, 745, 930, 934, 1144, 1149): marker candidates for the DR7 tests, not events. */
export const MARKER_CANDIDATES: readonly number[] = [741, 745, 930, 934, 1144, 1149];

type Code = 'MI' | 'DI' | 'DO' | 'NI';
const KIND = { MI: 'MissIn', DI: 'DamageIn', DO: 'DamageOut', NI: 'NeutIn' } as const;

/** One series: NPC table index `i` (or the non-NPC object), line code, the seconds, and `n` identical lines per second. */
export interface Row { tag: 'spike' | 'filler'; i: number | 'obj'; code: Code; secs: number[]; n: number }

const at = (...s: number[]): number[] => s;
const every = (from: number, to: number, step: number): number[] => {
  const r: number[] = [];
  for (let s = from; s <= to; s += step) r.push(s);
  return r;
};
const spike = (i: Row['i'], code: Code, secs: number[], n = 1): Row => ({ tag: 'spike', i, code, secs, n });
const filler = (i: Row['i'], code: Code, secs: number[], n = 1): Row => ({ tag: 'filler', i, code, secs, n });

export const ROWS: readonly Row[] = [
  // Room 1: 737 to 894.
  spike(96, 'MI', at(737, 739, 741), 5),
  filler(96, 'MI', every(743, 841, 2), 5),
  spike(96, 'MI', at(843), 4),
  filler(96, 'MI', every(845, 861, 2), 4),
  spike(96, 'MI', at(863), 3),
  spike(96, 'DI', at(863), 1),
  filler(96, 'MI', every(865, 893, 2), 4),
  filler(96, 'DO', at(760, 800, 840)),
  spike(104, 'MI', at(737)),
  filler(104, 'MI', every(739, 781, 2)),
  spike(104, 'MI', at(783)),
  spike(104, 'DO', every(886, 894, 2)),
  spike(108, 'DI', at(746, 751, 756), 2),
  filler(108, 'DI', every(761, 891, 5), 2),
  spike(15, 'MI', at(746)),
  filler(15, 'MI', every(751, 891, 5)),
  spike('obj', 'DO', at(812)),
  // Room 2: 930 to 1079.
  spike(23, 'MI', at(930, 935, 940), 3),
  filler(23, 'MI', every(945, 970, 5), 3),
  spike(23, 'MI', at(975), 2),
  spike(23, 'DI', at(975)),
  filler(23, 'MI', every(980, 1075, 5), 3),
  spike(23, 'NI', at(930, 935, 940), 2),
  filler(23, 'NI', every(945, 1075, 5), 2),
  spike(23, 'DO', at(1079)),
  spike(20, 'MI', at(932, 937), 2),
  filler(20, 'MI', every(942, 1077, 5), 2),
  spike(17, 'MI', at(930), 2),
  filler(17, 'MI', every(934, 1006, 4), 2),
  filler(17, 'MI', every(1010, 1078, 4)),
  spike('obj', 'DO', at(990, 1024)),
  // Room 3: 1140 to 1260.
  spike(54, 'MI', at(1140), 2),
  filler(54, 'MI', every(1144, 1260, 4), 2),
  spike(97, 'MI', at(1140)),
  filler(97, 'MI', every(1145, 1260, 5)),
  spike(8, 'MI', at(1146)),
  filler(8, 'MI', every(1151, 1256, 5)),
  spike('obj', 'DO', at(1163)),
];

/** The spike's NPC table, read by index; this file lives in build/test/fixtures/, the table in tools/spike/. */
const tablePath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'tools', 'spike', 'npc-table.json');
const names = new Map<number, string>(
  (JSON.parse(readFileSync(tablePath, 'utf8')) as { npcs: { i: number; name: string }[] }).npcs.map((n) => [n.i, n.name]),
);

const WEAPON = 'Fixture Weapon';
const mk = (s: number, code: Code, entity: string): GameEvent => {
  const t = BASE_MS + s * 1000;
  const e: GameEvent = { key: FIXTURE_KEY, t, rx: t, kind: KIND[code], entity, entityIsPlayer: false };
  if (code === 'DI' || code === 'DO') { e.amount = 100; e.weapon = WEAPON; }
  if (code === 'NI') { e.amount = 20; e.direction = 'in'; }
  return e;
};
const byTime = (a: GameEvent, b: GameEvent): number => a.t - b.t;

/** The fixture's events, sorted by `t` (stable: series order inside one second). */
export function fixtureEvents(): GameEvent[] {
  const out: GameEvent[] = [];
  for (const s of [182, 224, 254]) {
    const t = BASE_MS + s * 1000;
    out.push({ key: FIXTURE_KEY, t, rx: t, kind: 'Notice', notice: 'Jump' });
  }
  for (const r of ROWS) {
    const entity = r.i === 'obj' ? NON_NPC_OBJECT : names.get(r.i);
    if (entity === undefined) throw new Error(`no NPC at index ${String(r.i)}`);
    for (const s of r.secs) for (let k = 0; k < r.n; k++) out.push(mk(s, r.code, entity));
  }
  return out.sort(byTime);
}

/** Adds invented players for the privacy tests: repairs and damage from "Pilot Alpha[INV1]" (a player with a ticker) and "Pilot Bravo". */
export function withPlayers(events: readonly GameEvent[]): GameEvent[] {
  const extra: GameEvent[] = [];
  for (const s of [760, 761, 950, 951, 1160, 1161]) {
    const t = BASE_MS + s * 1000;
    extra.push({ key: FIXTURE_KEY, t, rx: t, kind: 'RepIn', amount: 150, resource: 'armor', entity: 'Pilot Alpha[INV1]', entityIsPlayer: true });
    extra.push({ key: FIXTURE_KEY, t, rx: t, kind: 'DamageOut', amount: 80, weapon: WEAPON, entity: 'Pilot Bravo', entityIsPlayer: true });
  }
  return [...events, ...extra].sort(byTime);
}
