// The corporation structures reader. Pure: an ESI lane in, plain data out; it stores
// nothing and words nothing (the screen words each state). Every ESI answer is untrusted: each field is checked, a bad row is skipped and
// counted, never handed on.
//   1. Each signed-in character, in the host's order, is read with the public GET /characters/{id} on lane 1 for its corporation_id. NPC
//      corporations (the Assets isNpcCorporation rule) are skipped and counted once each.
//   2. A corporation is read once, by its first character. A later character of it is tried only when the earlier one got 403, or must
//      sign in again (its token lacks the scope, or its refresh token is dead), and at most CORP_TRIES_MAX characters are tried, so one
//      corporation costs at most that many 403s in the broker's 30-in-60-s error budget. A scope the plugin's grant does not
//      list is no character's fault: no other character is tried.
//   3. GET /corporations/{id}/structures on lane 1, page 1 only: the broker lists no `page` key for this route. `pages` above 1 says ESI
//      has more and this reader read only the first.
//   4. `rate_limited`, `esi_paused` or `gateway_disposed` stops the whole read; what was read so far is returned with `stopped`.
//   5. CORP_TRIES_MAX bounds one corporation, not the import: many corporations, or Import pressed again, could still reach the broker's
//      budget. So every request of this file first takes a slot in the window of failed answers that every reader shares (budget.ts);
//      with none free nothing more is sent and the read stops with `wait` and `waitMs`, keeping what it read.
// The host's errors are told apart as plan/esi-skills.ts does: `not_permitted` "character N has not granted S; re-authorise it" (the token
// lacks the scope), `not_permitted` "the plugin's manifest does not list S" (the grant lacks it), and `unavailable` "re-authorization
// needed" (a dead refresh token; host registry.ts FROM_SIDECAR). Any other `not_permitted` or `unavailable` is a plain failure.
// The corporation assets reader, readCorpFittings, below: the rigs and service modules fitted to the
// corporation's structures, from GET /corporations/{id}/assets, all its pages, one at a time on lane 1. A partial read yields nothing.
// Its cross-page rule is a copy of the Assets plugin's (plugins/assets/src/logic/pages.ts runConsistent, withCount, needsCountProbe,
// endsAtNotFound; the plugins import nothing of each other), see readCorpFittings. It stores nothing but one note per corporation in
// memory: the 404 that ended its last read (lastNotFound).
import type { EsiLane } from './prefill.js';
import type { Security } from './model.js';
import { upwellHull } from './hulls.js';
import { SERVICES, isService } from './services.js';
import { SYSTEMS } from './systems.data.js';
import { STRUCTURE_ID_MIN, WORMHOLE_MAX, WORMHOLE_MIN } from './share.js';
import { LABEL_MAX, labelProblem } from './label.js';
import { closeSlot, monotonic, resetBudgetForTests, settleSlot, takeSlot } from './budget.js';

/** The most characters tried per corporation on the structures route. */
export const CORP_TRIES_MAX = 3;
/** The most rows read from one answer; ESI pages hold far fewer. Rows past it are counted as bad. */
export const CORP_STRUCTURE_ROWS_MAX = 1000;
/** The most service entries read from one row; a row with more has none read, and every entry is counted. */
const SERVICE_ENTRIES_MAX = 64;
/** The longest service name looked up. */
const SERVICE_NAME_MAX = 100;
/** The largest page count read from the structures answer; above it the count is not one (null). */
export const CORP_STRUCTURE_PAGES_MAX = 1_000_000;

/**
 * The ESI name of an online structure service (the `services[].name` of /corporations/{id}/structures) to the service module type that
 * gives it, for the six modules Industry knows (services.ts). A fallback: used only when the corporation assets cannot be read.
 * UNVERIFIED: the strings are the in-game service names as they are known so far; no real ESI answer or spec enum pins them yet.
 * A name not in the table is skipped and counted, so a wrong string costs a service, never a wrong one.
 */
export const SERVICE_NAMES: Readonly<Record<string, number>> = Object.freeze({
  'Manufacturing (Standard)': 35878,
  'Manufacturing (Capitals)': 35881,
  'Manufacturing (Super Capitals)': 35877,
  'Invention': 35886,
  'Composite Reactions': 45537,
  'Hybrid Reactions': 45538,
});

/** What the reader needs of the engine catalog: the structure types it can price. */
export type CorpCatalog = { structures: readonly { typeId: number }[] };

/**
 * One structure as read: every field checked. `name` is ESI's, for the caller to use as the label; null when ESI gave none, a bad one, or
 * one longer than the store's label (LABEL_MAX, store/validate.ts facilityShape).
 */
export type CorpStructureRow = {
  structureId: number;
  structureTypeId: number;
  systemId: number;
  security: Security;
  name: string | null;
  /** Service module type ids of the online services the table knows, in SERVICES order, no repeats. */
  services: number[];
  /** Service entries left out: a name the table does not know, or an entry that is not valid. */
  unknownServices: number;
  /**
   * Service entries ESI listed, of any state or shape (offline ones included, which neither count above holds). The merge reads it to
   * tell "slots not read" from "nothing fitted"; it never reaches a profile.
   */
  listedServices: number;
};

/**
 * - `ok`: ESI answered with a list (its rows may all have been skipped; see `skipped`);
 * - `none`: an empty list, the corporation owns no structures;
 * - `no-role`: every character tried got 403 (no Station Manager role);
 * - `reauth`: a character must sign in again (its token lacks the scope, or its refresh token is dead) and no other character read the list;
 *   it beats `no-role`;
 * - `no-grant`: the plugin's grant does not list the scope; no other character was tried;
 * - `failed`: another status, a body that is not a list, or another thrown error.
 */
export type CorpStructuresState = 'ok' | 'none' | 'no-role' | 'reauth' | 'no-grant' | 'failed';

export type CorpStructures = {
  corporationId: number;
  /**
   * The character whose answer this is: for `reauth` the first one that has to sign in again (the one the screen offers a sign-in for),
   * for `no-role` the first that got 403, else the last one tried.
   */
  characterId: number;
  /** Every character of this corporation, in host order; `readCorpFittings` takes them. */
  characters: readonly number[];
  state: CorpStructuresState;
  rows: CorpStructureRow[];
  /** ESI's page count when it is a whole number from 1 up, else null. */
  pages: number | null;
  /** True when ESI has more pages than the first, the only one read. */
  morePages: boolean;
};

export type CorpStructuresRead = {
  perCorp: CorpStructures[];
  skipped: { npcCorp: number; badRow: number; notIndustry: number; unreadCharacters: number };
  /**
   * Set when the read was stopped (`rate_limited`, `esi_paused`, the gateway disposed, or `wait`: the window of failed answers is full);
   * what is in `perCorp` was read before.
   */
  stopped: StopReason | null;
  /** With `wait` only: the ms until the window frees a slot, in the clock of `o.now`. */
  waitMs?: number;
};

const posId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const codeOf = (e: unknown): unknown => (typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined);
const messageOf = (e: unknown): string => {
  const m = typeof e === 'object' && e !== null ? (e as { message?: unknown }).message : undefined;
  return typeof m === 'string' ? m : '';
};
const isNpcCorporation = (id: number): boolean => id >= 1_000_000 && id <= 1_999_999;

/** Why a whole read stops; `wait`: the window of failed answers (budget.ts) is full, nothing more was sent. */
export type StopReason = 'rate_limited' | 'esi_paused' | 'gateway_disposed' | 'wait';
class Stopped extends Error { constructor(readonly why: StopReason, readonly waitMs = 0) { super(why); } }
/** What the budgeted lane throws, before sending, when no slot is free. */
class NoSlot extends Error { constructor(readonly waitMs: number) { super('wait'); } }

/** Rethrows a stop; any other error is the caller's to read. */
function stopOn(e: unknown): void {
  if (e instanceof NoSlot) throw new Stopped('wait', e.waitMs);
  const c = codeOf(e);
  if (c === 'rate_limited' || c === 'esi_paused' || c === 'gateway_disposed') throw new Stopped(c);
}

/** The clock option of the readers: the window's clock in ms, monotonic by default. Pass one only in tests. */
export type CorpClock = { now?: () => number };

/** `esi` behind the shared window: a slot before each request, given back on 2xx or 304, kept on any other answer or a throw. */
function budgeted(esi: EsiLane, now: () => number = monotonic): EsiLane {
  return {
    async get(lane, params) {
      const s = takeSlot(now());
      if (!('open' in s)) throw new NoSlot(s.waitMs);
      let r;
      try { r = await esi.get(lane, params); } catch (e) { closeSlot(s, now()); throw e; }
      settleSlot(s, r.status, now());
      return r;
    },
  };
}

/**
 * What a thrown error says about the character (plan/esi-skills.ts reads the same texts): `token`, its token lacks the scope; `dead`, its
 * refresh token is dead; `grant`, the plugin's grant lacks the scope (no character can help); null, any other error.
 */
function denialOf(e: unknown): 'token' | 'dead' | 'grant' | null {
  const c = codeOf(e);
  const m = messageOf(e);
  if (c === 'not_permitted' && /has not granted/.test(m)) return 'token';
  if (c === 'not_permitted' && /does not list/.test(m)) return 'grant';
  if (c === 'unavailable' && /re-authori[sz]ation needed/.test(m)) return 'dead';
  return null;
}

let security: Map<number, Security> | null = null;
/** The security class of a system: the bundled list, or 'null' for a wormhole; undefined for any other id. used.ts reads it too. */
export function securityOf(systemId: number): Security | undefined {
  if (systemId >= WORMHOLE_MIN && systemId <= WORMHOLE_MAX) return 'null';
  return (security ??= new Map(SYSTEMS.map(([id, , sec]) => [id, sec]))).get(systemId);
}

const serviceOrder = new Map(SERVICES.map(([id], i) => [id, i]));

/** The known service module ids of a structure's `services`, and how many entries were left out. Only an `online` service counts. */
export function serviceTypeIds(services: unknown): { ids: number[]; unknown: number } {
  if (!Array.isArray(services)) return { ids: [], unknown: 0 };
  if (services.length > SERVICE_ENTRIES_MAX) return { ids: [], unknown: services.length };
  const ids = new Set<number>();
  let unknown = 0;
  for (const s of services) {
    const o = obj(s);
    const name = o?.name;
    const state = o?.state;
    if (typeof name !== 'string' || typeof state !== 'string') { unknown++; continue; }
    if (state !== 'online') continue;
    const id = name.length <= SERVICE_NAME_MAX && Object.hasOwn(SERVICE_NAMES, name) ? SERVICE_NAMES[name] : undefined;
    if (id === undefined) unknown++; else ids.add(id);
  }
  return { ids: [...ids].sort((a, b) => serviceOrder.get(a)! - serviceOrder.get(b)!), unknown };
}

type RowRead = { row: CorpStructureRow } | { skip: 'badRow' | 'notIndustry' };

function readRow(v: unknown, corporationId: number, catalog: CorpCatalog): RowRead {
  const o = obj(v);
  if (!o) return { skip: 'badRow' };
  const { structure_id: sid, type_id: tid, system_id: sys, corporation_id: owner } = o;
  if (!posId(sid) || sid < STRUCTURE_ID_MIN || !posId(tid) || !posId(sys)) return { skip: 'badRow' };
  if (owner !== undefined && owner !== corporationId) return { skip: 'badRow' };
  const sec = securityOf(sys);
  if (sec === undefined) return { skip: 'badRow' };
  if (!catalog.structures.some((s) => s.typeId === tid) && !upwellHull(tid)) return { skip: 'notIndustry' };
  const name = typeof o.name === 'string' && o.name.length > 0 && o.name.length <= LABEL_MAX ? o.name : null;
  const svc = serviceTypeIds(o.services);
  return { row: { structureId: sid, structureTypeId: tid, systemId: sys, security: sec, name, services: svc.ids, unknownServices: svc.unknown,
    listedServices: Array.isArray(o.services) ? o.services.length : 0 } };
}

/** A whole number of pages from 1 up, else null. */
const pagesOf = (v: unknown): number | null => (posId(v) && v <= CORP_STRUCTURE_PAGES_MAX ? v : null);

/**
 * A corporation's name from the public read, for display only: never stored. Null when it cannot be read or is not a name a label could
 * hold; no error leaves this function and nothing is retried, so the name never changes the outcome of an import.
 */
export async function readCorpName(lane: EsiLane, characterId: number, corporationId: number, o: CorpClock = {}): Promise<string | null> {
  const esi = budgeted(lane, o.now);
  try {
    const r = await esi.get(1, { characterId, path: `/corporations/${corporationId}` });
    const name = r.status === 200 ? obj(r.body)?.name : undefined;
    return typeof name === 'string' && labelProblem(name) === null ? name : null;
  } catch { return null; }
}

/**
 * Reads the structures of the corporations of `characters` (host order). Never throws for an ESI answer or error: each outcome is a state
 * of its corporation, a count in `skipped`, or `stopped`.
 */
export async function readCorpStructures(lane: EsiLane, characters: readonly number[], o: { catalog: CorpCatalog } & CorpClock): Promise<CorpStructuresRead> {
  const esi = budgeted(lane, o.now);
  const out: CorpStructuresRead = { perCorp: [], skipped: { npcCorp: 0, badRow: 0, notIndustry: 0, unreadCharacters: 0 }, stopped: null };
  try {
    // 1. Characters to corporations, in host order; each corporation keeps its characters in that order.
    const corps = new Map<number, number[]>();
    const npc = new Set<number>();
    const seen = new Set<number>();
    for (const charId of characters) {
      if (!posId(charId) || seen.has(charId)) continue;
      seen.add(charId);
      let corp: unknown;
      try {
        const r = await esi.get(1, { characterId: charId, path: `/characters/${charId}` });
        corp = r.status === 200 ? obj(r.body)?.corporation_id : undefined;
      } catch (e) { stopOn(e); }
      if (!posId(corp)) { out.skipped.unreadCharacters++; continue; }
      if (isNpcCorporation(corp)) { npc.add(corp); continue; }
      const list = corps.get(corp);
      if (list) list.push(charId); else corps.set(corp, [charId]);
    }
    out.skipped.npcCorp = npc.size;

    // 2. One read per corporation; the next character only after a 403 or a sign-in-again answer, at most CORP_TRIES_MAX.
    for (const [corporationId, chars] of corps) {
      const empty = (characterId: number, state: CorpStructuresState): CorpStructures =>
        ({ corporationId, characterId, characters: chars, state, rows: [], pages: null, morePages: false });
      let reauth: number | null = null;
      let noRole: number | null = null;
      let last: CorpStructures | null = null;
      for (const characterId of chars.slice(0, CORP_TRIES_MAX)) {
        const base = { corporationId, characterId, characters: chars, rows: [] as CorpStructureRow[], pages: null, morePages: false };
        let r;
        try {
          r = await esi.get(1, { characterId, path: `/corporations/${corporationId}/structures` });
        } catch (e) {
          stopOn(e);
          const d = denialOf(e);
          if (d === 'token' || d === 'dead') { reauth ??= characterId; last = empty(reauth, 'reauth'); continue; }
          last = { ...base, state: d === 'grant' ? 'no-grant' : 'failed' };
          break;
        }
        if (r.status === 403) { noRole ??= characterId; last = reauth !== null ? empty(reauth, 'reauth') : empty(noRole, 'no-role'); continue; }
        if (r.status !== 200 || !Array.isArray(r.body)) { last = { ...base, state: 'failed' }; break; }
        const pages = pagesOf(r.pages);
        const rows: CorpStructureRow[] = [];
        r.body.forEach((v: unknown, i: number) => {
          if (i >= CORP_STRUCTURE_ROWS_MAX) { out.skipped.badRow++; return; }
          const x = readRow(v, corporationId, o.catalog);
          if ('row' in x) rows.push(x.row); else out.skipped[x.skip]++;
        });
        last = { ...base, state: r.body.length === 0 ? 'none' : 'ok', rows, pages, morePages: pages !== null && pages > 1 };
        break;
      }
      if (last) out.perCorp.push(last);
    }
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
    out.stopped = e.why;
    if (e.why === 'wait') out.waitMs = e.waitMs;
  }
  return out;
}

// ---- The corporation assets reader. ----

/** The most asset pages read for one corporation; more is the partial state 'too-many-pages' and nothing is read past page 1. */
export const CORP_ASSET_PAGES_MAX = 500;
/** A structure's rig slots (`RigSlot0` to `RigSlot2`) and service slots (`ServiceSlot0` to `ServiceSlot7`). */
const RIG_SLOTS = 3;
const SERVICE_SLOTS = 8;
/** No leading zero: `RigSlot01` is no slot, never slot 1. */
const SLOT_FLAG = /^(RigSlot|ServiceSlot)(0|[1-9]\d?)$/;
/** ESI's corporation asset page size: every page but the last holds this many rows (the Assets plugin's ASSET_PAGE_SIZE). */
export const CORP_ASSET_PAGE_SIZE = 1000;

/** What the reader needs of the engine catalog: the rigs Industry prices. Without `rigs`, every rig is one Industry does not use. */
export type FittingsCatalog = { rigs?: readonly { typeId: number }[] };

/**
 * The fitting of one structure: rig type ids in slot order, service module type ids in SERVICES order, no repeats. `slotRows` = the
 * `RigSlot*` and `ServiceSlot*` rows of the structure seen, valid or not: zero while the structures answer lists any service means its
 * slots were not read (the merge treats it as not read, not as nothing fitted).
 */
export type CorpFitting = { rigTypeIds: number[]; services: number[]; slotRows: number };

export type CorpFittings = {
  /** Every structure the caller listed, in the caller's order; one with nothing fitted has two empty lists. */
  byStructure: Map<number, CorpFitting>;
  /** The character whose read this is. */
  characterId: number;
  /** The pages read. */
  pages: number;
  counts: {
    /** Rigs not in the catalog: rigs Industry does not use. */
    rigsNotUsed: number;
    /** Service modules that are not one of the six Industry knows (a clone bay, a market hub). */
    otherServices: number;
    /** Slot rows that are not valid: a bad field, a slot a structure does not have, a slot already filled. */
    badRow: number;
  };
};

/**
 * Why a read gave no fitting. For 'no-director', 'per-character', 'reauth' and 'no-grant' the caller falls back to the
 * services of the structures answer and says rigs were not read; for 'partial' it changes no rig and no service of the
 * corporation; for 'rate_limited', 'esi_paused' and 'gateway_disposed' it stops the whole import. Each denied state names the first
 * character that got it; 'reauth' beats 'per-character', which beats 'no-director'.
 * - `no-director`: every character tried got 403 on page 1 (no Director role);
 * - `per-character`: a character's token lacks the scope (`not_permitted` "has not granted"; corporation data off for it) and no other
 *   character read it;
 * - `reauth`: a character's refresh token is dead (`unavailable` "re-authorization needed"; it must sign in again) and no other read it;
 * - `no-grant`: the plugin's grant does not list the scope (`not_permitted` "does not list"); no other character was tried;
 * - `partial`: see `CorpFittingsPartial`.
 */
export type CorpFittingsState = 'no-director' | 'per-character' | 'reauth' | 'no-grant' | 'partial' | StopReason;

/**
 * - `status`: a status other than 200 that is not a page-1 403 (a 403 on a later page is no retry: it counts in the error budget);
 * - `snapshot-mixed`: a page carries no Last-Modified, or another one than page 1 (two ESI generations, or a cached answer of an older one);
 * - `count-unproven`: page k answered 404 inside a cached page 1's count, after a full page k - 1, and the read right before did not
 *   meet the same 404: the list may have lost its last pages, or page k may be missing (the next read with the same 404 ends there);
 * - `error`: a thrown error other than a stop or a page-1 denial; any thrown error past page 1;
 * - `body`: an answer that is not a list;
 * - `pages-bad`: page 1 gave a page count that is not a whole number from 1 up (no count at all is 1 page);
 * - `pages-changed`: a fresh page gave no page count, one below its own page number, or another one than an earlier fresh page;
 * - `too-many-pages`: more than CORP_ASSET_PAGES_MAX pages, by a page count or by the pages read;
 * - `no-character`: no valid character id, or no valid corporation id.
 */
export type CorpFittingsPartial =
  | 'status' | 'error' | 'body' | 'pages-bad' | 'pages-changed' | 'snapshot-mixed' | 'count-unproven' | 'too-many-pages' | 'no-character';

export type CorpFittingsFailed =
  | { state: 'no-director' | 'per-character' | 'reauth' | 'no-grant'; characterId: number }
  | { state: 'partial'; reason: CorpFittingsPartial; characterId: number | null }
  | { state: Exclude<StopReason, 'wait'> }
  | { state: 'wait'; waitMs: number };

/** Page `k` of `n` has been read; for the progress line "Reading corporation assets, page k of n". */
export type OnPage = (k: number, n: number) => void;

/** A Last-Modified: a finite number, else null. */
const lastModifiedOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A page count: none is 1; a whole number from 1 up; anything else null. */
const assetPages = (v: unknown): number | null => (v === null || v === undefined ? 1 : posId(v) ? v : null);

/** The page size of a read: page 1's row count when there are more pages (every page but the last is full), else CORP_ASSET_PAGE_SIZE. */
const pageSizeOf = (rows: readonly number[]): number => (rows.length >= 2 ? rows[0]! : CORP_ASSET_PAGE_SIZE);

/**
 * The 404 that ended each corporation's last read, `page k of n` (Assets keeps the same note in sync_state): a read that meets it again
 * right after ends the list there (the Assets plugin's endsAtNotFound, `repeated`) and keeps the note for the read after it. Every read of
 * the corporation takes its note away first, so only the read right before counts. In memory only, for the life of the plugin: after a restart the first such read is partial.
 */
const lastNotFound = new Map<number, string>();

type Slots = { rigs: (number | null | undefined)[]; services: (number | null | undefined)[]; rows: number };

/**
 * Reads the rigs and service modules fitted to the structures in `o.structureIds` from the corporation's assets. `characters` are the
 * corporation's characters in the host's order; the next one is tried only after a 403, `per-character` or `reauth` on page 1, at most
 * CORP_TRIES_MAX, so a read costs at most that many 403s in the broker's 30-in-60-s error budget, and no call is ever repeated.
 * Every page goes on lane 1 after the one before has answered. Memory holds only the slot rows of the listed structures: at most
 * 3 rigs and 8 services each. Any failure past page 1 gives 'partial' and nothing else: a partial read never yields a rig or a service.
 * Never throws for an ESI answer or error; an `onPage` throw is the caller's.
 *
 * `o.structureIds` must hold only structures of corporation `corporationId` (the caller's structures answer for it): a slot row is kept by
 * its location id alone, so an id of another corporation's structure would be read as nothing fitted.
 *
 * One read is one ESI generation (the Assets plugin's runConsistent, in the branch of a run that cannot prove its cached pages are
 * revalidations: Industry keeps no cache horizon, pastCacheWindow is never true here):
 *   - every page read with rows carries a Last-Modified, page 1's ('snapshot-mixed' otherwise);
 *   - the count is the live one, X-Pages of the first page answered fresh; every later fresh page carries it ('pages-changed'
 *     otherwise). A page from the broker's cache counts with the read's count (withCount: a 304 does not refresh X-Pages, so its own may be
 *     the stale one of its last 200); until a fresh page comes, page 1's count stands in;
 *   - when every page came from the cache and the last page is full, no page named the live count: the read goes on page by page until a
 *     page is short, empty or 404 (needsCountProbe), at most CORP_ASSET_PAGES_MAX pages in all; a fresh page there names the count;
 *   - a 404 inside a cached page 1's count ends the list after a short page; after a full one only when the read right before met the
 *     same 404, else 'count-unproven' (endsAtNotFound; lastNotFound stands in for the Assets plugin's stored note). Inside a live count a
 *     404 is 'status'.
 * UNVERIFIED (open in the Assets plugin too): that the pages of one generation share one Last-Modified, and that the
 * broker sets fromCache on a 304 and passes the 304's Last-Modified. Expires is not checked: the Assets plugin checks its spread only in
 * the revalidated branch.
 */
export async function readCorpFittings(
  lane: EsiLane, corporationId: number, characters: readonly number[], onPage: OnPage,
  o: { catalog: FittingsCatalog; structureIds: ReadonlySet<number> } & CorpClock,
): Promise<CorpFittings | CorpFittingsFailed> {
  const esi = budgeted(lane, o.now);
  const prior = lastNotFound.get(corporationId);
  lastNotFound.delete(corporationId);
  const chars = [...new Set(characters.filter(posId))].slice(0, CORP_TRIES_MAX);
  if (!posId(corporationId) || chars.length === 0) return { state: 'partial', reason: 'no-character', characterId: null };
  const path = `/corporations/${corporationId}/assets`;
  // The first character of each denial, in the order that ranks them.
  const denied: { reauth?: number; 'per-character'?: number; 'no-director'?: number } = {};
  try {
    for (const characterId of chars) {
      const partial = (reason: CorpFittingsPartial): CorpFittingsFailed => ({ state: 'partial', reason, characterId });
      let r;
      try {
        r = await esi.get(1, { characterId, path, query: { page: 1 } });
      } catch (e) {
        stopOn(e);
        const d = denialOf(e);
        if (d === 'token') { denied['per-character'] ??= characterId; continue; }
        if (d === 'dead') { denied.reauth ??= characterId; continue; }
        if (d === 'grant') return { state: 'no-grant', characterId };
        return partial('error');
      }
      if (r.status === 403) { denied['no-director'] ??= characterId; continue; }
      if (r.status !== 200) return partial('status');
      if (!Array.isArray(r.body)) return partial('body');
      const n1 = assetPages(r.pages);
      if (n1 === null) return partial('pages-bad');
      if (n1 > CORP_ASSET_PAGES_MAX) return partial('too-many-pages');
      const lm = lastModifiedOf(r.lastModified);
      if (lm === null) return partial('snapshot-mixed');
      /** The read's page count: page 1's until a fresh page names the live one (`live`), or the pages read past it. */
      let n = n1;
      let live: number | null = r.fromCache === false ? n1 : null;
      /** Rows of each page read, in page order. */
      const rows: number[] = [r.body.length];

      const slots = new Map<number, Slots>();
      for (const id of o.structureIds) if (posId(id)) slots.set(id, { rigs: [], services: [], rows: 0 });
      const rigs = new Set((o.catalog.rigs ?? []).map((x) => x.typeId));
      const counts = { rigsNotUsed: 0, otherServices: 0, badRow: 0 };
      readSlots(r.body, slots, rigs, counts);
      onPage(1, n);
      for (let k = 2; ; k++) {
        // Past the count: a fresh page named it, or the last page is short. Else every page came from the cache and the last is full: the
        // list may go on, so the next page is read (needsCountProbe).
        const probe = k > n;
        if (probe && (live !== null || !(rows[n - 1]! >= pageSizeOf(rows) && pageSizeOf(rows) > 0))) break;
        // Also during a probe: after CORP_ASSET_PAGES_MAX full pages all from the cache, page MAX + 1 may exist unseen (a 304 keeps the stale
        // X-Pages), so ending there could take a truncated list as whole. Such a list stays too many pages until a page answers fresh.
        if (k > CORP_ASSET_PAGES_MAX) return partial('too-many-pages');
        let p;
        try {
          p = await esi.get(1, { characterId, path, query: { page: k } });
        } catch (e) {
          stopOn(e);
          return partial('error');
        }
        if (p.status === 404 && live === null) {
          if (probe) break; // no such page: the count stands
          // Page 1's count may be stale: the list may have lost its last pages (endsAtNotFound). A short page k - 1 ends it; a full one only
          // when the read right before met the same 404.
          const note = `page ${k} of ${n}`;
          if (prior === note) { lastNotFound.set(corporationId, note); n = k - 1; break; } // keeps the note: the next such read ends here too
          if (rows[k - 2]! < pageSizeOf(rows)) { n = k - 1; break; }
          lastNotFound.set(corporationId, note);
          return partial('count-unproven');
        }
        if (p.status !== 200) return partial('status');
        if (!Array.isArray(p.body)) return partial('body');
        if (probe && p.body.length === 0) break; // an empty page: the count stands
        if (p.fromCache === false) {
          // Fresh pages carry the live count, all of them one, and none of them lies past it.
          const pk = assetPages(p.pages);
          if (pk === null || pk < k || (live !== null && pk !== live)) return partial('pages-changed');
          if (pk > CORP_ASSET_PAGES_MAX) return partial('too-many-pages');
          live = n = pk;
        }
        if (lastModifiedOf(p.lastModified) !== lm) return partial('snapshot-mixed');
        if (live === null) n = Math.max(n, k);
        rows.push(p.body.length);
        readSlots(p.body, slots, rigs, counts);
        onPage(k, n);
      }

      const byStructure = new Map<number, CorpFitting>();
      for (const [id, s] of slots) {
        const services = [...new Set(s.services.filter((x): x is number => typeof x === 'number'))]
          .sort((a, b) => serviceOrder.get(a)! - serviceOrder.get(b)!);
        byStructure.set(id, { rigTypeIds: s.rigs.filter((x): x is number => typeof x === 'number'), services, slotRows: s.rows });
      }
      return { byStructure, characterId, pages: n, counts };
    }
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
    return e.why === 'wait' ? { state: 'wait', waitMs: e.waitMs } : { state: e.why };
  }
  for (const state of ['reauth', 'per-character', 'no-director'] as const) {
    const characterId = denied[state];
    if (characterId !== undefined) return { state, characterId };
  }
  throw new Error('industry: corporation assets read ended with no answer'); // unreachable: every character either returns or is denied
}

/**
 * Folds one page into `slots`. Rows without a slot flag, and slot rows of a structure not listed, are passed over: only listed
 * structures' slot rows are kept. A slot holds a type id kept, or null for a valid item Industry does not use (so a second item in the
 * same slot is still a bad row).
 */
function readSlots(body: readonly unknown[], slots: Map<number, Slots>, rigs: ReadonlySet<number>, counts: CorpFittings['counts']): void {
  for (const v of body) {
    const row = obj(v);
    const flag = row?.location_flag;
    if (!row || typeof flag !== 'string') { counts.badRow++; continue; }
    if (!flag.startsWith('RigSlot') && !flag.startsWith('ServiceSlot')) continue;
    const { location_id: loc, type_id: tid } = row;
    if (!posId(loc)) { counts.badRow++; continue; }
    const s = slots.get(loc);
    if (!s) continue;
    s.rows++;
    const m = SLOT_FLAG.exec(flag);
    const isRig = m?.[1] === 'RigSlot';
    const slot = m ? Number(m[2]) : -1;
    if (!m || slot >= (isRig ? RIG_SLOTS : SERVICE_SLOTS) || !posId(tid)) { counts.badRow++; continue; }
    const list = isRig ? s.rigs : s.services;
    if (list[slot] !== undefined) { counts.badRow++; continue; }
    if (isRig) {
      if (rigs.has(tid)) list[slot] = tid; else { list[slot] = null; counts.rigsNotUsed++; }
    } else if (isService(tid)) list[slot] = tid;
    else { list[slot] = null; counts.otherServices++; }
  }
}

/** Tests only: empties the shared window and forgets this file's in-memory notes (the security list, lastNotFound). */
export function resetReadersForTests(): void {
  resetBudgetForTests();
  security = null;
  lastNotFound.clear();
}
