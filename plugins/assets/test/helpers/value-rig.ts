// A small assets-runner rig for the value-point tests (valuepoint.test.ts, i11-too-large.test.ts): one character, a three-row list, an optional
// price book, the runner driven on the virtual clock until it answers.
import assert from 'node:assert/strict';
import { openStore, type Store } from '../../src/store/store.js';
import { EsiClient, type CallStops, type PageCallOptions } from '../../src/sync/esi.js';
import { CallGate } from '../../src/logic/scheduler.js';
import { ErrorGuard, PluginPause } from '../../src/logic/guard.js';
import { assetsRunnerOf } from '../../src/sync/assets-run.js';
import type { EsiCalls, RunContext, RunResult, StructureSession } from '../../src/sync/runners.js';
import { EventBus } from '../../src/sync/events.js';
import { fakeHost, type FakeHost } from '../fakes/host.js';
import type { FakeDb } from '../fakes/db.js';
import { SCOPE_ASSETS, type EsiAssetRow } from '../fakes/esi.js';

export const RIG_T0 = 1_700_000_000_000;
export const RIG_OWNER = 7001;
/** Tritanium 100 x 5, Pyerite 10 x 9, one row of a type with no price: items 590 ISK, 3 rows, 2 priced. */
export const RIG_LIST: readonly EsiAssetRow[] = [
  { item_id: 1, type_id: 34, quantity: 100, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false },
  { item_id: 2, type_id: 35, quantity: 10, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false },
  { item_id: 3, type_id: 999_999, quantity: 1, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false },
];

export type Point = Record<string, number | string | null>;
export const valuePoints = (db: FakeDb): Point[] =>
  db.raw.prepare('SELECT * FROM value_point ORDER BY owner_char_id, holder_id, taken_at').all().map((r) => ({ ...(r as Point) }));

export interface RunRig { h: FakeHost; store: Store; client: EsiClient }

export async function runRig(o: { book: boolean }): Promise<RunRig> {
  const h = fakeHost({ start: RIG_T0, characters: [{ id: RIG_OWNER, name: 'A' }], esi: { latencyMs: 0 } });
  h.esi.account(RIG_OWNER, { scopes: [SCOPE_ASSETS], assets: RIG_LIST.map((r) => ({ ...r })) });
  const store = await openStore(h.db);
  h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (?, 'assets', ?, 'never', 0)").run(RIG_OWNER, RIG_OWNER);
  if (o.book) {
    h.db.raw.prepare(`UPDATE price_book SET fetched_at = ${RIG_T0 - 60_000} WHERE id = 1`).run();
    h.db.raw.prepare('INSERT INTO price (type_id, average, adjusted) VALUES (34, 5, 4), (35, 9, 8)').run();
  }
  const client = new EsiClient({ esi: h.esi, gate: new CallGate(), guard: new ErrorGuard(), pause: new PluginPause(), clock: h.clock, rand: h.rand });
  return { h, store, client };
}

/** One run of the assets runner, with the virtual clock driven until it answers. */
export async function runAssetsOnce(r: RunRig): Promise<RunResult> {
  const raw = r.h.db.raw.prepare("SELECT * FROM sync_state WHERE owner_char_id = ? AND kind = 'assets'").get(RIG_OWNER) as Record<string, number | string | null>;
  const ctx: RunContext = {
    job: { ownerCharId: RIG_OWNER, kind: 'assets', subjectId: RIG_OWNER }, userAsked: false,
    row: {
      ownerCharId: RIG_OWNER, kind: 'assets', subjectId: RIG_OWNER, state: raw.state as never, nextDueAt: Number(raw.next_due_at),
      lastOkAt: raw.last_ok_at as number | null, lastTryAt: raw.last_try_at as number | null, dataAsOf: raw.data_as_of as number | null,
      etag: raw.etag as string | null, pages: raw.pages as number | null, cursor: raw.cursor as number | null, errorCode: raw.error_code as string | null,
      errorNote: raw.error_note as string | null, fails: Number(raw.fails),
    },
    store: r.store,
    esi: { assetsPage: (c: number, k: number, _s?: CallStops, o?: PageCallOptions) => r.client.assetsPage(c, k, undefined, o) } as unknown as EsiCalls,
    esiPort: r.h.esi, clock: r.h.clock, rand: r.h.rand, events: new EventBus(), characters: [RIG_OWNER],
    pack: () => Promise.reject(new Error('no pack')), structures: {} as StructureSession,
    shouldAbort: () => false, waitForCalls: async () => undefined, queueDueNow: async () => undefined,
  };
  let res: RunResult | undefined;
  let err: unknown;
  void assetsRunnerOf({ pageSize: 1000 }).run(ctx).then((x) => { res = x; }, (e) => { err = e; });
  for (let i = 0; res === undefined && err === undefined && i < 5000; i++) await r.h.clock.advance(1000);
  if (err !== undefined) throw err;
  assert.ok(res, 'the run finished within 5000 virtual seconds');
  return res;
}
