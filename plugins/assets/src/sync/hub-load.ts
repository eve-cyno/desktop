// Loads a hub table into the store: parse in full, then `replaceHubTable` (stage, one swap write). Single-flight: a call made while one runs joins it and gets its
// outcome, so two overlapping runs never interleave their stage writes. The joiner's own body is dropped, unparsed: when it is a different table (another
// `version`), the caller must call `load` again once the first call settled. One loader per store: the guard is per loader, not per store. The hub pack runner (`hubpack-run.ts`) calls `load` with each `getPack` answer; nothing here
// asks the host for anything.
import { parseHubTable } from '../logic/hubtable.js';
import { replaceHubTable, type HubPriceRow } from '../store/queries.js';
import type { Store } from '../store/store.js';

export type HubLoadOutcome = { ok: true; version: string; rows: number; builtAt: number; nextBuildAt: number } | { ok: false; reason: string };

export function createHubLoader(store: Store, clock: { now(): number }): { load(body: unknown): Promise<HubLoadOutcome> } {
  let inFlight: Promise<HubLoadOutcome> | null = null;
  const run = async (body: unknown): Promise<HubLoadOutcome> => {
    const p = parseHubTable(body);
    if (!p.ok) return { ok: false, reason: p.reason };
    const rows: HubPriceRow[] = p.table.rows;
    try {
      await replaceHubTable(store, { version: p.table.version, builtAt: p.table.builtAt, nextBuildAt: p.table.nextBuildAt, fetchedAt: Math.floor(clock.now() / 1000) }, rows);
    } catch (e) {
      return { ok: false, reason: `store: ${e instanceof Error ? e.message : String(e)}` };
    }
    return { ok: true, version: p.table.version, rows: rows.length, builtAt: p.table.builtAt * 1000, nextBuildAt: p.table.nextBuildAt * 1000 };
  };
  return {
    load(body) {
      if (inFlight) return inFlight;
      const f = run(body).finally(() => { inFlight = null; });
      inFlight = f;
      return f;
    },
  };
}
