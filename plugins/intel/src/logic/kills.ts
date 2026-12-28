// What the data service answers about one system, read as untrusted input. Only the named fields are copied, so nothing else the server might send can reach the page.
// The server sends no pilot; a KillRow has no field that could hold one.
import type { DataApiAttribution } from '@eve-cyno/plugin-api';

export const KILLS_TOOL = 'get_recent_kills';
export const ACTIVITY_TOOL = 'get_system_activity';
export const NO_CHARACTER = 'No selected character is online: route and waypoint need one.';
const LIST_MAX = 10;
const SHIP_MAX = 64;
const KILL_URL = /^https:\/\/zkillboard\.com\/kill\/\d{1,12}\/?$/;   // what host.openLink takes: any other link would be a dead button

export interface KillRow { time: number | null; ship: string; value: number | null; attackers: number | null; url: string }
export type KillsView =
  | { state: 'loading' }
  | { state: 'ready'; asOf: number | null; count: number; kills: KillRow[]; attribution: string; sources: string }
  | { state: 'empty'; asOf: number | null; attribution: string; sources: string }
  | { state: 'hourly'; ships: number; pods: number; jumps: number; attribution: string; sources: string }
  | { state: 'quota'; retryAfterSec: number | null }
  | { state: 'refused'; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const when = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** The short line under a list: `Sources: zKillboard, ESI`. */
export function attributionText(a: DataApiAttribution[]): string {
  return a.length === 0 ? '' : `Sources: ${a.map(x => x.name).join(', ')}`;
}
/** Its tooltip, one source a line: `zKillboard · https://zkillboard.com/ · a license`. */
export function attributionDetail(a: DataApiAttribution[]): string {
  return a.map(x => [x.name, x.url, x.license].filter(s => s !== '').join(' · ')).join('\n');
}

function readRow(v: unknown): KillRow | null {
  if (!isObj(v) || typeof v.ship !== 'string' || v.ship === '') return null;
  const value = typeof v.value === 'number' && Number.isFinite(v.value) && v.value >= 0 ? v.value : null;
  const url = typeof v.url === 'string' && KILL_URL.test(v.url) ? v.url : '';
  return { time: when(v.time), ship: v.ship.slice(0, SHIP_MAX), value, attackers: whole(v.attackers), url };
}

/** `data` of get_recent_kills; null when it is not that. */
export function readKills(data: unknown, attribution: DataApiAttribution[]): KillsView | null {
  if (!isObj(data) || !Array.isArray(data.kills)) return null;
  const kills = data.kills.slice(0, LIST_MAX).flatMap(k => readRow(k) ?? []);
  const asOf = when(data.as_of), source = { attribution: attributionText(attribution), sources: attributionDetail(attribution) };
  if (kills.length === 0) return { state: 'empty', asOf, ...source };
  return { state: 'ready', asOf, count: Math.max(whole(data.count) ?? 0, kills.length), kills, ...source };
}

/** `data` of get_system_activity for one system; null when it is not that. */
export function readActivity(data: unknown, attribution: DataApiAttribution[]): KillsView | null {
  const row = isObj(data) && Array.isArray(data.systems) ? data.systems[0] : undefined;
  if (!isObj(row)) return null;
  const ships = whole(row.ship_kills), pods = whole(row.pod_kills), jumps = whole(row.jumps);
  if (ships === null || pods === null || jumps === null) return null;
  return { state: 'hourly', ships, pods, jumps, attribution: attributionText(attribution), sources: attributionDetail(attribution) };
}

/** `48.2m`, `993.8m`, `1.2b`. */
export function iskText(v: number | null): string {
  if (v === null) return '';
  const a = Math.abs(v), sign = v < 0 ? '-' : '';
  if (a < 999.5) return v.toFixed(0);
  // Round first, then choose the unit: a value that rounds to 1000.0 of a unit moves up to the next one (t is the top).
  const units = [[1e3, 'k'], [1e6, 'm'], [1e9, 'b'], [1e12, 't']] as const;
  let i = a >= 1e12 ? 3 : a >= 1e9 ? 2 : a >= 1e6 ? 1 : 0;
  if (i < 3 && Number((a / units[i]![0]).toFixed(1)) >= 1000) i++;
  const [size, unit] = units[i]!;
  return `${sign}${(a / size).toFixed(1)}${unit}`;
}

export const attackersText = (n: number | null): string => (n === null ? '' : `${n} ${n === 1 ? 'attacker' : 'attackers'}`);

const asOfText = (t: number | null): string => (t === null ? '' : `, as of ${new Date(t).toISOString().slice(11, 16)} UTC`);
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The block's one line, whatever the state. */
export function killsHead(v: KillsView): string {
  switch (v.state) {
    case 'loading': return 'Asking the data service.';
    case 'ready': return v.count > v.kills.length
      ? `Last hour: newest ${v.kills.length} of ${v.count} kills${asOfText(v.asOf)}`
      : `Last hour: ${plural(v.count, 'kill')}${asOfText(v.asOf)}`;
    case 'empty': return `No kills here in the last hour${asOfText(v.asOf)}.`;
    case 'hourly': return `Hourly counters, no kill list yet: ${plural(v.ships, 'ship')}, ${plural(v.pods, 'pod')}, ${plural(v.jumps, 'jump')} in the last hour.`;
    case 'quota': return `Out of free data calls for now. Try again ${v.retryAfterSec === null ? 'later' : `in ${v.retryAfterSec} s`}.`;
    case 'refused': return v.message;
  }
}
