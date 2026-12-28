// The fee inputs: adjusted prices, cost indices and the ESI security class of a system, all public ESI read through the
// gateway (src/prices/gateway.ts), memory only like the price cache.
//   - Adjusted prices (`/markets/prices`) and cost indices (`/industry/systems`): one call each on lane 2, held for ADJUSTED_TTL_MS or
//     the answer's `expiresAt`, whichever is sooner, never less than MIN_EXPIRY_MS (the same UNVERIFIED 30 s floor as depth.ts). A read
//     inside the hold makes no call; a read while a call is out waits for it; a failed call sets `error` and drops the expired data
//     (nothing stale is served silently), and the next read waits FAILED_RETRY_MS (60 s, as cache.ts) before it asks again.
//   - Adjusted prices are the engine's `Snapshots.AdjustedPrices` (bigint hundredths of ISK, 0..1e15); indices are `Snapshots.Indices`
//     (system -> activity -> cost index times 10000, 0..10000), converted from the decimal text half up, exactly. A per-profile
//     override (`FacilityProfile.costIndexE4`) wins over ESI for the activities it names.
//   - `/universe/systems/{id}` `security_status` becomes the class a profile stores (`securityClass`), on lane 1 (the user waits on it).
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import type { Clock } from './bucket.js';
import { FAILED_RETRY_MS } from './cache.js';
import { MIN_EXPIRY_MS } from './depth.js';
import type { DepthLane } from './depth.js';
import { MAX_HUNDREDTHS } from './hubs.js';
import type { ActivityId, Security } from '../store/schema.js';

/** How long adjusted prices, indices and a system's security are held at most (spec: cache 3600 s). */
export const ADJUSTED_TTL_MS = 3_600_000;
/** The first wormhole system id (UNVERIFIED: the SDE numbers J-space systems from 31000000). */
export const WORMHOLE_MIN_ID = 31_000_000;

/** `value` (the text of a non-negative number, plain or with an exponent) times 10^digits, rounded half up, as a bigint; null if not a number. */
export function scaleHalfUp(text: string, digits: number): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(text);
  if (!m) return null;
  const frac = m[2] ?? '';
  const n = BigInt(m[1]! + frac);
  const exp = (m[3] === undefined ? 0 : Number(m[3])) - frac.length + digits;
  if (exp >= 0) return exp > 40 ? null : n * 10n ** BigInt(exp);
  const d = 10n ** BigInt(-exp);
  return n / d + ((n % d) * 2n >= d ? 1n : 0n);
}

/** An ESI JSON number (a double) to `digits` decimals half up from its shortest text; null for a negative or non-finite number. */
export function jsonScaled(p: unknown, digits: number): bigint | null {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0) return null;
  return scaleHalfUp(String(p), digits);
}

/**
 * The shortest decimal text that reads back as the same float32 as `x` (ESI's security_status is a float32 on the wire: 0.45 arrives
 * as 0.44999998807907104 once read as a double). Up to 9 significant digits always round-trip.
 */
export function float32Text(x: number): string {
  const f = Math.fround(x);
  for (let d = 1; d <= 9; d++) {
    const s = String(Number(f.toPrecision(d)));
    if (Math.fround(Number(s)) === f) return s;
  }
  return String(f);
}

/**
 * The class of a security status (`security_status` of `/universe/systems/{id}`): null is <= 0.0, and any positive status is at least
 * low (the game shows a true security in (0, 0.05) as 0.1, as plugins/map/src/data/universe.ts and plugins/intel/src/logic/camps.ts
 * do). Only the high boundary rounds: the status is read as the float32 ESI means (shortest round-trip decimal), then rounded to one
 * decimal half up on that text; high is >= 0.5. So 0.45 and its float32 double 0.44999998807907104 are high, 0.4499999 is low, and
 * 0.04 or 0.01 is low. A status that is not a number in -1..1 gives null (no class).
 * A wormhole system (id >= WORMHOLE_MIN_ID) is the null class whatever the status (UNVERIFIED: J-space has its own class in the game,
 * the engine's security multiplier treats it as null-sec).
 */
export function securityClass(status: unknown, systemId?: number): Security | null {
  if (systemId !== undefined && systemId >= WORMHOLE_MIN_ID) return 'null';
  if (typeof status !== 'number' || !Number.isFinite(status) || status < -1 || status > 1) return null;
  if (status <= 0) return 'null';
  return scaleHalfUp(float32Text(status), 1)! >= 5n ? 'high' : 'low';
}

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const codeOf = (e: unknown): string => {
  const c = isRec(e) || e instanceof Error ? (e as { code?: unknown }).code : undefined;
  return typeof c === 'string' && c !== '' ? c : 'esi_error';
};

export interface Reading<T> { ok: true; data: T; fetchedAt: string; expiresAt: string }
export interface ReadFailure { ok: false; error: { code: string; at: string } }
export type FeeRead<T> = Reading<T> | ReadFailure;

/** One public ESI document, read once and held (see the file comment). `parse` returns null for a body it does not take (`bad_body`). */
class Held<T> {
  private held: Reading<T> | undefined;
  private failure: ReadFailure | undefined;
  private holdUntil = 0;
  private inflight: Promise<FeeRead<T>> | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly call: () => Promise<EsiResult>,
    private readonly parse: (body: unknown) => T | null,
  ) {}

  /** What is held now, without a call: fresh data, or the last failure, or undefined. */
  peek(): FeeRead<T> | undefined {
    const now = this.clock.now();
    if (this.held && now < Date.parse(this.held.expiresAt)) return this.held;
    return this.failure;
  }

  read(): Promise<FeeRead<T>> {
    const now = this.clock.now();
    if (this.held && now < Date.parse(this.held.expiresAt)) return Promise.resolve(this.held);
    if (this.inflight) return this.inflight;
    if (this.failure && now < this.holdUntil) return Promise.resolve(this.failure);
    const p = this.load().finally(() => { this.inflight = undefined; });
    this.inflight = p;
    return p;
  }

  private async load(): Promise<FeeRead<T>> {
    let code: string | undefined;
    let r: EsiResult | undefined;
    try { r = await this.call(); } catch (e) { code = codeOf(e); }
    const now = this.clock.now();
    if (r) {
      if (r.status !== 200) code = `esi_${r.status}`;
      else {
        const data = this.parse(r.body);
        if (data === null) code = 'bad_body';
        else {
          const expires = Math.max(Math.min(now + ADJUSTED_TTL_MS, r.expiresAt ?? Infinity), now + MIN_EXPIRY_MS);
          this.held = { ok: true, data, fetchedAt: new Date(now).toISOString(), expiresAt: new Date(expires).toISOString() };
          this.failure = undefined;
          return this.held;
        }
      }
    }
    // The expired data stays unreachable (every reader checks expiresAt); the failure is what a reader sees.
    this.failure = { ok: false, error: { code: code!, at: new Date(now).toISOString() } };
    this.holdUntil = now + FAILED_RETRY_MS;
    return this.failure;
  }
}

/** ESI activity names to the engine's activity ids (industry/plan_cost.go; ESI `/industry/systems` cost_indices[].activity). */
export const ACTIVITY_IDS: Readonly<Record<string, ActivityId>> = {
  manufacturing: '1', researching_time_efficiency: '3', researching_material_efficiency: '4',
  copying: '5', invention: '8', reaction: '11',
};

/** Type id to adjusted price in hundredths of ISK (0..MAX_HUNDREDTHS). */
export type AdjustedPrices = Map<number, bigint>;
/** System id to activity id to the cost index times 10000 (0..10000). */
export type CostIndices = Map<number, Partial<Record<ActivityId, number>>>;

/** `/markets/prices`: entries without an `adjusted_price` are skipped; a present one that is no price fails the body. */
export function parseAdjusted(body: unknown): AdjustedPrices | null {
  if (!Array.isArray(body)) return null;
  const out: AdjustedPrices = new Map();
  for (const e of body) {
    if (!isRec(e) || typeof e.type_id !== 'number' || !Number.isSafeInteger(e.type_id) || e.type_id <= 0) return null;
    if (e.adjusted_price === undefined) continue;
    const v = jsonScaled(e.adjusted_price, 2);
    if (v === null || v > MAX_HUNDREDTHS) return null;
    out.set(e.type_id, v);
  }
  return out;
}

/**
 * `/industry/systems`: an entry that names no known activity (unknown name, no name, not an object) is skipped before its value is
 * read; a known activity whose index is not a number in 0..1 fails the body.
 */
export function parseIndices(body: unknown): CostIndices | null {
  if (!Array.isArray(body)) return null;
  const out: CostIndices = new Map();
  for (const s of body) {
    if (!isRec(s) || typeof s.solar_system_id !== 'number' || !Number.isSafeInteger(s.solar_system_id) || !Array.isArray(s.cost_indices)) return null;
    const row: Partial<Record<ActivityId, number>> = {};
    for (const c of s.cost_indices) {
      const id = isRec(c) && typeof c.activity === 'string' && Object.hasOwn(ACTIVITY_IDS, c.activity) ? ACTIVITY_IDS[c.activity] : undefined;
      if (id === undefined) continue;
      const v = jsonScaled((c as Record<string, unknown>).cost_index, 4);
      if (v === null || v > 10000n) return null;
      row[id] = Number(v);
    }
    out.set(s.solar_system_id, row);
  }
  return out;
}

/**
 * The engine's `Snapshots.Indices` for the systems of some profiles: ESI's index per activity, the profile's `costIndexE4` over it
 * (a wormhole has none from ESI). A system with neither gets no row, so the engine warns `index_missing` rather than charging 0.
 * The indices are keyed by system, so profiles that share a system share one row: ESI's values go in once per system, then the
 * overrides; per activity the first profile in list order with a valid override (an integer in 0..10000) wins and later ones are
 * ignored. A profile without an override never puts ESI back over one.
 */
export function buildIndices(
  esi: CostIndices | undefined,
  profiles: readonly { systemId: number; costIndexE4?: Partial<Record<ActivityId, number>> }[],
): Record<number, Record<number, number>> {
  const rows = new Map<number, Record<number, number>>();
  for (const p of profiles) {
    if (rows.has(p.systemId)) continue;
    const row: Record<number, number> = {};
    for (const [a, v] of Object.entries(esi?.get(p.systemId) ?? {})) row[Number(a)] = v as number;
    rows.set(p.systemId, row);
  }
  const overridden = new Set<string>();
  for (const p of profiles) {
    const row = rows.get(p.systemId)!;
    for (const [a, v] of Object.entries(p.costIndexE4 ?? {})) {
      const key = `${p.systemId}:${a}`;
      if (overridden.has(key) || !Number.isSafeInteger(v) || v! < 0 || v! > 10000) continue;
      row[Number(a)] = v as number;
      overridden.add(key);
    }
  }
  const out: Record<number, Record<number, number>> = {};
  for (const [s, row] of rows) if (Object.keys(row).length > 0) out[s] = row;
  return out;
}

export interface FeeSourceDeps { gateway: DepthLane; clock: Clock; characterId: number }
export interface SystemSecurity { systemId: number; status: number; class: Security }

export class FeeSource {
  private readonly adjustedHeld: Held<AdjustedPrices>;
  private readonly indicesHeld: Held<CostIndices>;
  private readonly systems = new Map<number, Held<SystemSecurity>>();

  constructor(private readonly deps: FeeSourceDeps) {
    this.adjustedHeld = new Held(deps.clock, () => this.get(2, { path: '/markets/prices' }), parseAdjusted);
    this.indicesHeld = new Held(deps.clock, () => this.get(2, { path: '/industry/systems' }), parseIndices);
  }

  private get(lane: 1 | 2, p: Omit<EsiGetParams, 'characterId'>): Promise<EsiResult> {
    return this.deps.gateway.get(lane, { characterId: this.deps.characterId, ...p });
  }

  adjustedPrices(): Promise<FeeRead<AdjustedPrices>> { return this.adjustedHeld.read(); }
  costIndices(): Promise<FeeRead<CostIndices>> { return this.indicesHeld.read(); }
  /** What is held now for each, with no call (a screen paints from this, then reads). */
  peekAdjusted(): FeeRead<AdjustedPrices> | undefined { return this.adjustedHeld.peek(); }
  peekIndices(): FeeRead<CostIndices> | undefined { return this.indicesHeld.peek(); }

  /** The security class of one system from `/universe/systems/{id}`; a status that gives no class is `bad_body`. */
  systemSecurity(systemId: number): Promise<FeeRead<SystemSecurity>> {
    let h = this.systems.get(systemId);
    if (!h) {
      h = new Held(this.deps.clock, () => this.get(1, { path: `/universe/systems/${systemId}` }), (body) => {
        if (!isRec(body)) return null;
        const c = securityClass(body.security_status, systemId);
        return c === null ? null : { systemId, status: body.security_status as number, class: c };
      });
      this.systems.set(systemId, h);
    }
    return h.read();
  }
}
