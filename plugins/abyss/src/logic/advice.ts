// Advice texts: the design board's wording, built from one table row. Pure: no DOM, no host, no clock. Everything here comes from the
// bundled NPC table (type id, name, resists, damage shares, effects, our kill-priority band); nothing from an event.
// The damage line never uses the table's `dominant` field (it breaks ties towards EM); it reads the four shares.
import type { Band, Layer, Npc } from '../tables/npcs.generated.js';
import { SCYLLA_ID } from '../tables/tables.js';

export type ResistType = 'em' | 'thermal' | 'kinetic' | 'explosive';
/** The order every tie takes: EM, thermal, kinetic, explosive. */
export const RESIST_TYPES: readonly ResistType[] = ['em', 'thermal', 'kinetic', 'explosive'];
const TYPE_WORD: Readonly<Record<ResistType, string>> = { em: 'EM', thermal: 'thermal', kinetic: 'kinetic', explosive: 'explosive' };

export type BandKey = 'first' | 'next' | 'last' | 'unrated';
export interface BandInfo { key: BandKey; word: string }
const BANDS: Readonly<Record<Band, BandInfo>> = {
  'kill first': { key: 'first', word: 'Kill first' },
  'kill next': { key: 'next', word: 'Kill next' },
  'kill last': { key: 'last', word: 'Kill last' },
  unrated: { key: 'unrated', word: 'Unrated' },
};
const BAND_RANK: Readonly<Record<Band, number>> = { 'kill first': 0, 'kill next': 1, 'kill last': 2, unrated: 3 };

export function bandOf(b: Band): BandInfo {
  return BANDS[b];
}

export type ChipKey = 'scram' | 'web' | 'neut' | 'rr' | 'tp' | 'damp' | 'td' | 'gd' | 'chain';
export interface Chip { k: ChipKey; label: string; title: string }
/** The board's chip order (legend order). */
export const CHIP_ORDER: readonly ChipKey[] = ['scram', 'web', 'neut', 'rr', 'tp', 'damp', 'td', 'gd', 'chain'];
const CHIPS: Readonly<Record<ChipKey, Chip>> = {
  scram: { k: 'scram', label: 'SCRAM', title: 'Warp scrambler' },
  web: { k: 'web', label: 'WEB', title: 'Stasis web' },
  neut: { k: 'neut', label: 'NEUT', title: 'Energy neutralizer' },
  rr: { k: 'rr', label: 'RR', title: 'Remote repair' },
  tp: { k: 'tp', label: 'TP', title: 'Target painter' },
  damp: { k: 'damp', label: 'DAMP', title: 'Sensor dampener' },
  td: { k: 'td', label: 'TD', title: 'Tracking disruptor' },
  gd: { k: 'gd', label: 'GD', title: 'Guidance disruptor' },
  chain: { k: 'chain', label: 'CHAIN', title: 'Chain lightning' },
};
/** RR is remote armor repair or remote shield boost; local repair and local boost draw no chip. */
const CHIP_OF: Readonly<Record<string, ChipKey>> = {
  warp_scramble: 'scram',
  web: 'web',
  energy_neutralizer: 'neut',
  remote_armor_repair: 'rr',
  remote_shield_boost: 'rr',
  target_painter: 'tp',
  sensor_dampener: 'damp',
  tracking_disruptor: 'td',
  guidance_disruptor: 'gd',
  chain_lightning: 'chain',
};

export function chipsOf(n: Pick<Npc, 'effects'>): Chip[] {
  const has = new Set<ChipKey>();
  for (const e of n.effects) {
    const k = CHIP_OF[e.kind];
    if (k !== undefined) has.add(k);
  }
  return CHIP_ORDER.filter((k) => has.has(k)).map((k) => ({ ...CHIPS[k] }));
}

const EPS = 1e-9;

export interface DamageAdvice {
  /** "deals EM + thermal, 28 dps", "no damage" or "damage unknown in the data". */
  text: string;
  /** The type or types named, in RESIST_TYPES order; four for omni; none when the text has no type. */
  types: ResistType[];
}

/**
 * Omni on a four-way tie; two types when the top two shares are within 10 points (inclusive); else the biggest share. An NPC with no
 * weapon reads "no damage"; an unrated one (chain lightning, no damage data) reads "damage unknown in the data".
 */
export function damageOf(n: Pick<Npc, 'damage' | 'priority'>): DamageAdvice {
  const d = n.damage;
  if (n.priority.band === 'unrated') return { text: 'damage unknown in the data', types: [] };
  const shares = RESIST_TYPES.map((t) => ({ t, s: d[t] }));
  if (d.kind === 'none' || !shares.every((x) => Number.isFinite(x.s)) || shares.every((x) => x.s <= 0)) return { text: 'no damage', types: [] };
  const dps = Number.isFinite(d.dps) ? `, ${String(Math.round(d.dps))} dps` : ''; // NaN: a row that shares no single figure (Karybdis Tyrannos with no tier)
  const max = Math.max(...shares.map((x) => x.s));
  const min = Math.min(...shares.map((x) => x.s));
  if (max - min < EPS) return { text: `deals omni${dps}`, types: [...RESIST_TYPES] };
  const rank = [...shares].sort((a, b) => b.s - a.s || RESIST_TYPES.indexOf(a.t) - RESIST_TYPES.indexOf(b.t));
  const top = rank[0]!, second = rank[1]!;
  const picked = (top.s - second.s) * 100 <= 10 + EPS ? [top.t, second.t] : [top.t];
  const types = RESIST_TYPES.filter((t) => picked.includes(t));
  return { text: `deals ${types.map((t) => TYPE_WORD[t]).join(' + ')}${dps}`, types };
}

export type LayerName = 'shield' | 'armor' | 'hull';
export interface WeakAdvice {
  /** The layer with the most HP; a tie takes the outer layer. */
  layer: LayerName;
  resists: Record<ResistType, number>;
  /** The lowest resist (ties EM, thermal, kinetic, explosive), or null when all four are equal. */
  type: ResistType | null;
}

export function weakOf(n: Pick<Npc, 'shield' | 'armor' | 'hull'>): WeakAdvice {
  const layers: ReadonlyArray<readonly [LayerName, Layer]> = [['shield', n.shield], ['armor', n.armor], ['hull', n.hull]];
  let best = layers[0]!;
  for (const l of layers) if (l[1].hp > best[1].hp) best = l;
  const L = best[1];
  const resists = { em: L.em, thermal: L.thermal, kinetic: L.kinetic, explosive: L.explosive };
  const vals = RESIST_TYPES.map((t) => resists[t]);
  if (Math.max(...vals) - Math.min(...vals) < EPS) return { layer: best[0], resists, type: null };
  let type: ResistType = 'em';
  for (const t of RESIST_TYPES) if (resists[t] < resists[type]) type = t;
  return { layer: best[0], resists, type };
}

/** "ramps to +50 %" for a disintegrator whose ceiling is above 1, else null. */
export function rampOf(n: Pick<Npc, 'damage'>): string | null {
  const d = n.damage;
  if (d.kind !== 'disintegrator' || !(d.rampMax > 1)) return null;
  return `ramps to +${String(Math.round((d.rampMax - 1) * 100))} %`;
}

export interface Advice {
  typeId: number;
  name: string;
  band: BandInfo;
  chips: Chip[];
  damageText: string;
  damageTypes: ResistType[];
  weakText: string;
  weakType: ResistType | null;
  ramp: string | null;
}

export function advise(n: Npc): Advice {
  const dm = damageOf(n);
  const wk = weakOf(n);
  return {
    typeId: n.typeId,
    name: n.name,
    band: bandOf(n.priority.band),
    chips: chipsOf(n),
    // Scylla Tyrannos is one of three cruisers that differ in their ewar: say so in words, never as three certain chips.
    damageText: n.typeId === SCYLLA_ID ? `${dm.text}; web, scram or neut` : dm.text,
    damageTypes: dm.types,
    weakText: wk.type === null ? 'even resists' : `weak: ${TYPE_WORD[wk.type]}`,
    weakType: wk.type,
    ramp: rampOf(n),
  };
}

/**
 * Row order: band (kill first, kill next, kill last, unrated), then score descending, then name ascending. Unrated rows go last even
 * with a high score: the board's rule (their score has no damage in it).
 */
export function compareRows(a: { name: string; band: Band; score: number }, b: { name: string; band: Band; score: number }): number {
  return BAND_RANK[a.band] - BAND_RANK[b.band] || b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
