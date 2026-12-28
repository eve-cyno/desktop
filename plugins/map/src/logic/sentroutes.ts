// What the map last sent to each character's autopilot. ESI cannot read a character's route, so "Use route of X" works from this. Ids and options only, no names; kept in plugin storage.
import type { RouteMode } from '../contract/types.js';
import type { WaypointHops } from './waypoints.js';

export const MAX_SENT = 100;
/** The search inputs, not the path: reusing it finds the route again with today's jump bridges. System ids. `at`: ms since the epoch. */
export interface SentRoute { from: number; to: number; mode: RouteMode; avoid: number[]; useJb: boolean; hops: WaypointHops; at: number }
/** Keyed by character id as a string (JSON object keys). */
export type SentRoutes = Record<string, SentRoute>;

export function recordSent(store: SentRoutes, characterIds: readonly number[], entry: SentRoute): SentRoutes {
  const out: SentRoutes = { ...store };
  for (const id of characterIds) out[String(id)] = { ...entry, avoid: [...entry.avoid] };
  const keys = Object.keys(out);
  if (keys.length > MAX_SENT) for (const k of keys.sort((a, b) => out[a].at - out[b].at).slice(0, keys.length - MAX_SENT)) delete out[k];
  return out;
}

/** Drops the characters the plugin no longer sees. */
export function forgetSent(store: SentRoutes, visible: ReadonlySet<number>): SentRoutes {
  const out: SentRoutes = {};
  for (const [k, v] of Object.entries(store)) if (visible.has(Number(k))) out[k] = v;
  return out;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** Whatever storage holds, as far as it is well formed. An entry with a wrong field is dropped; nothing throws. */
export function parseSent(raw: unknown): SentRoutes {
  const out: SentRoutes = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[1-9]\d{0,14}$/.test(k) || typeof v !== 'object' || v === null) continue;
    const e = v as Record<string, unknown>;
    if (!isId(e.from) || !isId(e.to) || (e.mode !== 'fastest' && e.mode !== 'safest') || !Array.isArray(e.avoid) || !e.avoid.every(isId)
      || typeof e.useJb !== 'boolean' || (e.hops !== 'destination' && e.hops !== 'every') || typeof e.at !== 'number' || !Number.isFinite(e.at)) continue;
    out[k] = { from: e.from, to: e.to, mode: e.mode, avoid: [...e.avoid], useJb: e.useJb, hops: e.hops, at: e.at };
  }
  return out;
}
