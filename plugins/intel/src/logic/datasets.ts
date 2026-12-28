// Reads the published intel datasets (the file names its format and major version; readers ignore unknown fields).
import type { DatasetName, DatasetResult } from '@eve-cyno/plugin-api';
import { feedBehind } from './camps.js';

export interface GateAttacker { alliance_id: number; name: string; kills: number }
export type GateState = 'likely_camp' | 'fight' | 'gank' | 'kills';
/** A newer file may add a state (or still write the retired `possible_camp`); an unknown one is typed as a plain string. The camps view gives it rank 0 and does not list it (`stateRank`). */
export type GateStateField = GateState | (string & {});
export interface GateRow {
  system_id: number; to_system_id: number; state: GateStateField;
  ship_kills_60m: number; ship_kills_120m: number; pod_kills_60m: number; pod_kills_120m: number; structure_kills_60m: number;
  first_kill: string; last_kill: string; groups: number; attackers: GateAttacker[]; no_alliance_kills: number;
  dictor_hic: boolean; smartbomb: boolean; max_attackers: number;
}
export interface SystemRow { system_id: number; ship_kills_60m: number; pod_kills_60m: number; ship_kills_120m: number; last_kill: string }
export interface GatesNow {
  format: 'intel-gates-now'; version: number; generated_at: string; window_s: number; radius_m: number; credit: string;
  feed: { newest_killmail_time: string | null; delay_p50_s: number | null; delay_p90_s: number | null; delay_samples: number };
  gates: GateRow[]; systems: SystemRow[]; trimmed?: true;
  /** Additive: the window of the camp facts in seconds (3600 when absent) and what the collector dropped when it trimmed the file. */
  camp_window_s?: number; trimmed_gates?: number; trimmed_systems?: number;
}
export interface HourSystem { system_id: number; jumps: number; ship_kills: number; pod_kills: number; npc_kills: number }
export interface SystemsHour {
  format: 'intel-systems-hour'; version: number; generated_at: string; credit: string; hour_start: string;
  collected: { jumps: boolean; kills: boolean }; systems: HourSystem[];
}
export interface ProfileGate { system_id: number; to_system_id: number; ship_kills: number; camp_days: number; hours: number[]; kill_days?: number }
export interface GatesProfile {
  format: 'intel-gates-profile'; version: number; generated_at: string; credit: string; window_start: string; window_end: string;
  history_days: number; gates: ProfileGate[]; trimmed?: true; trimmed_gates?: number;
}

export type DatasetView<T> =
  | { kind: 'ok'; data: T; ageSec: number; stale: boolean; feedBehind: boolean }
  | { kind: 'newer' }
  | { kind: 'not_published' }
  | { kind: 'unavailable' };

/** The major version this reader knows. */
const KNOWN_VERSION = 1;
/** Top-level arrays each dataset must carry. */
const ARRAYS: Record<DatasetName, string[]> = { 'intel-gates-now': ['gates', 'systems'], 'intel-systems-hour': ['systems'], 'intel-gates-profile': ['gates'] };

function isObject(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }

export function readDataset<T>(name: DatasetName, r: DatasetResult, nowMs: number = Date.now()): DatasetView<T> {
  if (!r.ok) return r.reason === 'not_published' ? { kind: 'not_published' } : { kind: 'unavailable' };
  const d = r.data;
  if (!isObject(d) || d.format !== name || typeof d.version !== 'number' || !Number.isInteger(d.version)) return { kind: 'unavailable' };
  if (d.version > KNOWN_VERSION) return { kind: 'newer' };
  if (d.version < KNOWN_VERSION) return { kind: 'unavailable' };
  const generated = typeof d.generated_at === 'string' ? Date.parse(d.generated_at) : NaN;
  if (!Number.isFinite(generated)) return { kind: 'unavailable' };
  for (const k of ARRAYS[name]) if (!Array.isArray(d[k])) return { kind: 'unavailable' };
  if (name === 'intel-gates-now' && !isObject(d.feed)) return { kind: 'unavailable' };
  // The gates file names its window in seconds; out of date and the feed fallback both read it, so a file without a positive whole one is malformed.
  if (name === 'intel-gates-now' && !(typeof d.window_s === 'number' && Number.isInteger(d.window_s) && d.window_s > 0)) return { kind: 'unavailable' };
  const behind = name === 'intel-gates-now' && feedBehind(d as unknown as GatesNow);
  return { kind: 'ok', data: d as unknown as T, ageSec: Math.max(0, Math.floor((nowMs - generated) / 1000)), stale: r.stale, feedBehind: behind };
}
