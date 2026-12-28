// Structure lookups.
export type StructureState = 'ok' | 'forbidden' | 'gone' | 'error';
export interface StructureRow {
  ownerCharId: number; structureId: number; state: StructureState;
  name: string | null; systemId: number | null; typeId: number | null;
  fetchedAt: number; retryAt: number;
}
export const HOUR_MS = 3_600_000;
/**
 * How long a structure ESI answered 404 for (destroyed or unanchored) is not asked again: the name lookup's `gone` row (answerEffect) and the station-book
 * runner's `structure_gone:` wait (sync/stationbook-run.ts).
 */
export const GONE_MS = 24 * HOUR_MS;
export const LOOKUPS_PER_WINDOW = 5;
export const WINDOW_MS = 60_000;

/**
 * The broker's structure deny budget (cynod/internal/broker/budget.go `StructureDenyBudget`): the 403s on `/universe/structures/{id}` and
 * `/markets/structures/{id}` (broker.go `structureDenyTemplates`, one shared window) within `ErrorWindow` that pause the whole plugin for 60 s.
 */
export const STRUCTURE_DENY_BUDGET = 20;
/** The broker's `ErrorWindow` (budget.go): the rolling window of that budget. */
export const DENY_WINDOW_MS = 60_000;
/**
 * Structure-market 403s the station-book runner may cause in any rolling DENY_WINDOW_MS, so the broker never pauses the plugin
 * for them. Pinned against budget.go by structure-deny-pin.test.ts.
 */
export const MARKET_DENY_PER_WINDOW =
  STRUCTURE_DENY_BUDGET // the broker's budget (budget.go StructureDenyBudget)
  - 1 // the broker pauses when the window REACHES the budget (budget.go: the new 403 is appended, then `len(*window) >= limit`), so the 20th pauses
  - LOOKUPS_PER_WINDOW; // the name lookups' share of the same window (above: at most 5 lookups a minute, each of which may be a 403)

export interface RootHeld { rootId: number; rootType: string; items: number }

/** The session's (character, structure) 403 set holds these keys. */
export function forbidKey(charId: number, structureId: number): string { return `${charId}:${structureId}`; }

/**
 * Distinct root ids with rootType 'item' or 'other', not an NPC station, not a system, ordered by items held (desc, ties by id asc).
 * A candidate is skipped when any character has an 'ok' row with retryAt > now.
 */
export function candidates(p: { roots: RootHeld[]; npcStations: ReadonlySet<number>; systems: ReadonlySet<number>; rows: StructureRow[]; now: number }): number[] {
  const held = new Map<number, number>();
  for (const r of p.roots) {
    if (r.rootType !== 'item' && r.rootType !== 'other') continue;
    if (p.npcStations.has(r.rootId) || p.systems.has(r.rootId)) continue;
    held.set(r.rootId, (held.get(r.rootId) ?? 0) + r.items);
  }
  const waiting = new Set<number>();
  for (const w of p.rows) if (w.state === 'ok' && w.retryAt > p.now) waiting.add(w.structureId);
  return [...held.entries()]
    .filter(([id]) => !waiting.has(id))
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([id]) => id);
}

/**
 * Who asks: the holder's character first, then every other character in `charOrder`; each skipped when it is scope_missing for
 * structures, when its row for this structure has retryAt > now, or when (char, structure) is in the session's forbidden set. null: nobody.
 */
export function chooseAsker(p: {
  structureId: number; holderCharId: number; charOrder: number[]; rows: StructureRow[];
  scopeMissing: ReadonlySet<number>; forbiddenSession: ReadonlySet<string>; now: number;
}): number | null {
  const order = [p.holderCharId, ...p.charOrder.filter(c => c !== p.holderCharId)];
  for (const c of order) {
    if (p.scopeMissing.has(c)) continue;
    if (p.forbiddenSession.has(forbidKey(c, p.structureId))) continue;
    const row = p.rows.find(r => r.ownerCharId === c && r.structureId === p.structureId);
    if (row && row.retryAt > p.now) continue;
    return c;
  }
  return null;
}

/** At most `limit` lookups in any rolling `windowMs`. */
export class LookupWindow {
  private readonly at: number[] = [];
  constructor(private readonly limit: number = LOOKUPS_PER_WINDOW, private readonly windowMs: number = WINDOW_MS) {}
  private prune(now: number): void {
    while (this.at.length > 0 && this.at[0]! <= now - this.windowMs) this.at.shift();
  }
  canAsk(now: number): boolean { this.prune(now); return this.at.length < this.limit; }
  record(now: number): void { this.prune(now); this.at.push(now); }
  /** Earliest time a lookup is allowed (== now when allowed already). */
  nextAt(now: number): number {
    this.prune(now);
    if (this.at.length < this.limit) return now;
    return this.at[this.at.length - this.limit]! + this.windowMs;
  }
}

export type StructureAnswer =
  | { kind: 'http'; status: number; body?: unknown }
  | { kind: 'reject'; code: string; message?: string };

export interface AnswerEffect {
  /** The row to upsert for (asker, structure); null when the answer is not a row. */
  row: StructureRow | null;
  /** The asker's `structures` job becomes scope_missing. */
  scopeMissing: boolean;
  /** (asker, structure) joins the session's forbidden set. */
  forbidInSession: boolean;
}

/**
 * 200 -> ok, +24 h, name / solar_system_id / type_id from the body. 403 -> forbidden +6 h, forbids in session. 404 -> gone +24 h.
 * 5xx and timeout -> error +15 min. not_permitted "has not granted" -> scopeMissing, no row.
 */
export function answerEffect(p: { asker: number; structureId: number; answer: StructureAnswer; now: number }): AnswerEffect {
  const mk = (state: StructureState, waitMs: number, f?: { name: string | null; systemId: number | null; typeId: number | null }): StructureRow => ({
    ownerCharId: p.asker, structureId: p.structureId, state, name: f?.name ?? null, systemId: f?.systemId ?? null, typeId: f?.typeId ?? null,
    fetchedAt: p.now, retryAt: p.now + waitMs,
  });
  const a = p.answer;
  if (a.kind === 'reject') {
    if (a.code === 'not_permitted' && (a.message ?? '').includes('has not granted')) return { row: null, scopeMissing: true, forbidInSession: false };
    return { row: mk('error', 15 * 60_000), scopeMissing: false, forbidInSession: false };
  }
  if (a.status === 200) {
    const b = (a.body && typeof a.body === 'object' ? a.body : {}) as Record<string, unknown>;
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      row: mk('ok', 24 * HOUR_MS, { name: typeof b.name === 'string' && b.name !== '' ? b.name : null, systemId: num(b.solar_system_id), typeId: num(b.type_id) }),
      scopeMissing: false, forbidInSession: false,
    };
  }
  if (a.status === 403) return { row: mk('forbidden', 6 * HOUR_MS), scopeMissing: false, forbidInSession: true };
  if (a.status === 404) return { row: mk('gone', GONE_MS), scopeMissing: false, forbidInSession: false };
  return { row: mk('error', 15 * 60_000), scopeMissing: false, forbidInSession: false };
}

/**
 * Try again on a place: every forbidden row of the structure gets retryAt = now (nothing deleted); the structure's keys leave `session`
 * (mutated). Returns the new rows list.
 */
export function applyTryAgain(rows: StructureRow[], structureId: number, now: number, session: Set<string>): StructureRow[] {
  for (const k of [...session]) if (k.endsWith(`:${structureId}`)) session.delete(k);
  return rows.map(r => (r.structureId === structureId && r.state === 'forbidden' ? { ...r, retryAt: now } : r));
}
