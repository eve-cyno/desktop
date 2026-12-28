// Text and classes of one connection, as the board writes them. Pure: no clock, no DOM.
import type { Connection } from './connections.js';

export type Space = 'high' | 'low' | 'null' | 'wh';
export const HOUR = 3_600_000;
export const MIN = 60_000;
/** A wormhole with less than this left is "end of life": the lifetime reads in words and colour. */
export const EOL_MS = 4 * HOUR;

export function spaceOf(c: Connection): Space {
  const k = c.systemClass.toLowerCase();
  return k === 'hs' ? 'high' : k === 'ls' ? 'low' : k === 'ns' ? 'null' : 'wh';
}

/** "HS 0.9", "LS 0.3", "NS -0.4", "C5". */
export function spaceLabel(c: Connection): string {
  const sp = spaceOf(c);
  if (sp === 'wh') return c.systemClass.toUpperCase();
  const tag = sp === 'high' ? 'HS' : sp === 'low' ? 'LS' : 'NS';
  const sec = c.sec !== null ? c.sec.replace(/^\+/, '') : c.security !== null ? c.security.toFixed(1) : '';
  return sec === '' ? tag : `${tag} ${sec}`;
}

const SIZE: Record<string, { rank: number; short: string }> = {
  small: { rank: 0, short: 'S' }, medium: { rank: 1, short: 'M' }, large: { rank: 2, short: 'L' }, xlarge: { rank: 3, short: 'XL' }, capital: { rank: 4, short: 'Cap' },
};
/** The short size word of a class name ("XL"). */
export const SIZE_SHORT: Record<string, string> = Object.fromEntries(Object.entries(SIZE).map(([k, v]) => [k, v.short]));
export const SHIP_SIZES = ['small', 'medium', 'large', 'xlarge', 'capital'] as const;
export type ShipSize = (typeof SHIP_SIZES)[number];
export const SIZE_NAME: Record<ShipSize, string> = { small: 'Small', medium: 'Medium', large: 'Large', xlarge: 'Extra large', capital: 'Capital' };

/** True when a ship of `ship` fits the wormhole's largest class. An unknown class fits nothing: the page cannot promise it. */
export function fits(maxShipSize: string, ship: ShipSize): boolean {
  const s = SIZE[maxShipSize.toLowerCase()];
  return s !== undefined && s.rank >= SIZE[ship]!.rank;
}

/** "K162 · XL". */
export function typeLabel(c: Connection): string {
  const s = SIZE[c.maxShipSize.toLowerCase()];
  const code = c.wormholeType === '' ? '?' : c.wormholeType;
  return s === undefined ? code : `${code} · ${s.short}`;
}

export function isEol(c: Connection, now: number): boolean { return c.expiresAt - now < EOL_MS; }

/** "18 h left", "45 min left", "expired"; under 4 h the words add "end of life". */
export function lifeText(c: Connection, now: number): string {
  const left = c.expiresAt - now;
  if (left <= 0) return 'expired';
  const base = left >= HOUR ? `${Math.floor(left / HOUR)} h left` : `${Math.max(1, Math.floor(left / MIN))} min left`;
  return left < EOL_MS ? `${base}, end of life` : base;
}

/** The age of the last scout update: "2m", "3h", "1d"; "-" without one. */
export function updatedText(c: Connection, now: number): string {
  if (c.updatedAt === null) return '-';
  const age = Math.max(0, now - c.updatedAt);
  if (age < MIN) return '<1m';
  if (age < HOUR) return `${Math.floor(age / MIN)}m`;
  if (age < 24 * HOUR) return `${Math.floor(age / HOUR)}h`;
  return `${Math.floor(age / (24 * HOUR))}d`;
}

export function utcClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}
