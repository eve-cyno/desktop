import type { CharactersPort, Clock } from '../ports.js';
import { OWNED_TABLES } from '../store/schema.js';
import type { Store } from '../store/store.js';

// Defence in depth. The host deletes a removed character's rows; this guard covers the time before that and a host that fails.
// An owner absent from characters.list() is hidden at once. Only a check at least CHECK_INTERVAL_MS after the first absence deletes
// its owned rows, so one transient empty or short list never deletes anything. Absence must be unbroken: an owner seen again is forgotten.
// A host event (`characters.onChanged`) would replace the polling.
export const CHECK_INTERVAL_MS = 10 * 60_000;

export interface CheckResult { hidden: number[]; deleted: number[] }
export interface RemovalGuard {
  /** One comparison of characters.list() with the owners of every owned table. Never throws; `hidden` lists owners newly hidden, `deleted` owners whose rows were deleted. */
  check(): Promise<CheckResult>;
  /** First check now, then one every 10 minutes. */
  start(): Promise<void>;
  stop(): void;
  isHidden(ownerCharId: number): boolean;
  hiddenOwners(): ReadonlySet<number>;
}
export interface RemovalGuardDeps {
  characters: CharactersPort;
  store: Store;
  clock: Clock;
  /** Called with the owners newly hidden: the engine drops their jobs, the list loader drops their holders, the sync report summary drops their ids. */
  onHide?: (ownerCharIds: number[]) => void;
  /** Called with an owner whose rows were just deleted (after the `owner.delete` write): local data of that owner goes too (the sync report summary). */
  onDelete?: (ownerCharIds: number[]) => void;
  /** Owners the store tables do not show but the page holds data for (the sync report summary): they are hidden and deleted by the same rule. */
  extraOwners?: () => number[];
}

/** The statements of one `owner.delete` write: every owned table, one DELETE each. Local tables are never listed. */
export function ownerDeleteStatements(ownerCharId: number): { sql: string; params: number[] }[] {
  return OWNED_TABLES.map((t) => ({ sql: `DELETE FROM ${t} WHERE owner_char_id = ?`, params: [ownerCharId] }));
}

/** Every owner any owned table holds a row of, not only sync_state: rows written late (names, structures) after an owner delete must still be found. */
const OWNERS_SQL = OWNED_TABLES.map((t) => `SELECT owner_char_id FROM ${t}`).join(' UNION ');

export function createRemovalGuard(deps: RemovalGuardDeps): RemovalGuard {
  const { characters, store, clock } = deps;
  const absentSince = new Map<number, number>();
  let timer: unknown = null;
  let running = false;
  let checking: Promise<CheckResult> | null = null;

  async function run(): Promise<CheckResult> {
    const result: CheckResult = { hidden: [], deleted: [] };
    let present: Set<number>;
    try {
      present = new Set((await characters.list()).map((c) => c.id));
    } catch {
      return result; // an unresolved list proves nothing: no change
    }
    let owners: number[];
    try {
      const r = await store.all({ name: 'owners', sql: OWNERS_SQL, params: [] });
      owners = [...new Set([...r.rows.map((row) => Number(row[0])), ...(deps.extraOwners?.() ?? [])])];
    } catch {
      return result;
    }
    const now = clock.now();
    for (const id of [...absentSince.keys()]) if (present.has(id) || !owners.includes(id)) absentSince.delete(id);
    for (const id of owners) {
      if (present.has(id)) continue;
      const since = absentSince.get(id);
      if (since === undefined) {
        absentSince.set(id, now);
        result.hidden.push(id);
      } else if (now - since >= CHECK_INTERVAL_MS) {
        try {
          await store.write('owner.delete', ownerDeleteStatements(id));
          absentSince.delete(id);
          result.deleted.push(id);
        } catch {
          // stays hidden; the next check retries
        }
      }
    }
    // A subscriber's failure is its own: the check, and the deletes already done, stand.
    if (result.hidden.length > 0) try { deps.onHide?.([...result.hidden]); } catch { /* ignored */ }
    if (result.deleted.length > 0) try { deps.onDelete?.([...result.deleted]); } catch { /* ignored */ }
    return result;
  }

  function check(): Promise<CheckResult> {
    // Concurrent callers (the timer and a not_found) share one run.
    checking ??= run().finally(() => { checking = null; });
    return checking;
  }

  function schedule(): void {
    if (!running) return;
    timer = clock.setTimeout(() => { void check().finally(schedule); }, CHECK_INTERVAL_MS);
  }

  return {
    check,
    async start() {
      if (running) return;
      running = true;
      await check();
      schedule();
    },
    stop() {
      running = false;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
    },
    isHidden: (id) => absentSince.has(id),
    hiddenOwners: () => new Set(absentSince.keys()),
  };
}
