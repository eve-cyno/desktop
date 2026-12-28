// The storage keys of the Industry plugin. Every key the Store writes comes from a builder here, and every
// builder's output matches the host's KEY_RE (host/src/storage.ts:26, /^[A-Za-z0-9._:-]{1,128}$/) and never starts with `__`.
// The longest key, a quarantined revision key, is under 80 characters.
import { isUuid7 } from './uuid7.js';

export const META_KEY = 'meta';
export const SETTINGS_KEY = 'settings';
export const PROJ_INDEX_KEY = 'proj:index';
export const DRAFT_KEY = 'wizard:draft';
/** The user's own market (my market): one value, see schema.ts MyMarket. */
export const MARKET_KEY = 'market';
/** Revisions per project: 1..MAX_REV ("proj:<uuid>:rev:99999" is 51 characters). */
export const MAX_REV = 99_999;
/** Fact chunks per project: 0..MAX_CHUNK. */
export const MAX_CHUNK = 99_999;

const posInt = (n: number, min: number, max: number): boolean => Number.isSafeInteger(n) && n >= min && n <= max;

export function facKey(id: string): string {
  if (!isUuid7(id)) throw new RangeError('facility id must be a UUIDv7');
  return `fac:${id}`;
}
export function revKey(id: string, n: number): string {
  if (!isUuid7(id) || !posInt(n, 1, MAX_REV)) throw new RangeError('revision key needs a UUIDv7 and 1..99999');
  return `proj:${id}:rev:${n}`;
}
export function factsKey(id: string, k: number): string {
  if (!isUuid7(id) || !posInt(k, 0, MAX_CHUNK)) throw new RangeError('facts key needs a UUIDv7 and 0..99999');
  return `proj:${id}:facts:${k}`;
}
/** Where a corrupt value is moved aside: `quarantine:<key>:<ms>`. */
export function quarantineKey(key: string, atMs: number): string {
  return `quarantine:${key}:${Math.max(0, Math.floor(atMs))}`;
}

export type KeyFamily =
  | { family: 'meta' | 'settings' | 'proj:index' | 'wizard:draft' | 'market' | 'quarantine' }
  | { family: 'fac'; id: string }
  | { family: 'rev' | 'facts'; id: string; n: number };

const U = '([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})';
const FAC_RE = new RegExp(`^fac:${U}$`);
const REV_RE = new RegExp(`^proj:${U}:rev:([1-9][0-9]{0,4})$`);
const FACTS_RE = new RegExp(`^proj:${U}:facts:(0|[1-9][0-9]{0,4})$`);

/** The family of a key, or null for a key the plugin does not own (left alone, but counted in usage). */
export function keyFamily(key: string): KeyFamily | null {
  switch (key) {
    case META_KEY: return { family: 'meta' };
    case SETTINGS_KEY: return { family: 'settings' };
    case PROJ_INDEX_KEY: return { family: 'proj:index' };
    case DRAFT_KEY: return { family: 'wizard:draft' };
    case MARKET_KEY: return { family: 'market' };
  }
  if (key.startsWith('quarantine:')) return { family: 'quarantine' };
  let m = FAC_RE.exec(key);
  if (m) return { family: 'fac', id: m[1]! };
  m = REV_RE.exec(key);
  if (m) return { family: 'rev', id: m[1]!, n: Number(m[2]) };
  m = FACTS_RE.exec(key);
  if (m) return { family: 'facts', id: m[1]!, n: Number(m[2]) };
  return null;
}
