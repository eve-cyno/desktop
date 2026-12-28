// Page 31 of 64 answers 503 twice. The rows of the earlier swap are kept (hash), the failed-read note names the page, the third attempt swaps.
// Runs the whole engine (ticks, ladder, timers) over the fake ESI broker and the fake store on the virtual clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { assetsRunner } from '../src/sync/assets-run.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, type EsiAssetRow } from './fakes/esi.js';
import { handFixture } from './fixtures/assets.js';
import { assetHash, assetRows, stageCountRaw } from './store-util.js';

const CHAR = 1;
const T0 = 1_800_000_000_000;

interface Row { state: string; next_due_at: number; last_ok_at: number | null; last_try_at: number | null; data_as_of: number | null; pages: number | null; etag: string | null; fails: number; error_code: string | null; error_note: string | null }
const rowOf = (h: FakeHost): Row => h.db.raw.prepare("SELECT * FROM sync_state WHERE kind = 'assets' AND owner_char_id = ?").get(CHAR) as unknown as Row;

test('I2: page 31 of 64 fails twice (503): the earlier rows are kept, S39 note "page 31 of 64", ladder 60 s then 5 min, the third attempt swaps', async () => {
  const B = handFixture(20, 64).B;
  assert.equal(Math.ceil(B.length / 20), 64);
  const h = fakeHost({ start: T0, characters: [{ id: CHAR, name: 'B' }], esi: { pageSize: 20, cacheAgeMs: 60_000 } });
  h.esi.account(CHAR, { scopes: [SCOPE_ASSETS], assets: B as EsiAssetRow[] });
  const store = await openStore(h.db);
  await h.db.write({ statements: [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_run_done_at', ?1)", params: [String(T0)] }] });
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [assetsRunner] });
  const seen = new Set<string>();
  const until = async (pred: (r: Row) => boolean, maxMs: number): Promise<Row> => {
    for (let t = 0; t < maxMs; t += 5000) {
      await h.clock.advance(5000);
      const r = rowOf(h);
      seen.add(r.state);
      if (pred(r)) return r;
    }
    assert.fail(`condition not reached in ${maxMs} ms; row ${JSON.stringify(rowOf(h))}`);
  };

  await engine.start({ spread: false });
  const first = await until(r => r.state === 'ok', 20 * 60_000);
  assert.equal(first.pages, 64);
  assert.equal(assetRows(h.db, CHAR, CHAR).length, B.length);
  const hash1 = assetHash(h.db);

  // ESI's list moves on (lastModified changes, so the unchanged skip cannot apply), and page 31 fails twice.
  const extra: EsiAssetRow = { item_id: 555_000_001, type_id: 34, quantity: 3, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false };
  h.esi.mutate(CHAR, a => { for (let i = 0; i < a.length; i += 20) a[i]!.quantity += 1; a.push(extra); }); // every page changes: a revalidated page would keep its old Last-Modified
  h.esi.fault({ path: /\/assets$/, page: 31, times: 2 }, { status: 503 });

  const f1 = await until(r => r.state === 'incomplete', 3 * 3_600_000);
  assert.equal(f1.error_note, 'page 31 of 64', 'S39: Page 31 of 64 failed');
  assert.equal(f1.error_code, '503');
  assert.equal(f1.fails, 1);
  assert.equal(f1.next_due_at - f1.last_try_at!, 60_000, 'Trying again at <time>: 60 s ladder');
  assert.equal(assetHash(h.db), hash1, 'the list from the earlier swap is kept');
  assert.equal(stageCountRaw(h.db, CHAR), 0);
  assert.equal(f1.data_as_of, first.data_as_of, 'the kept list keeps its time (The list from <time>)');
  assert.equal(f1.last_ok_at, first.last_ok_at);

  const f2 = await until(r => r.state === 'incomplete' && r.fails === 2, 30 * 60_000);
  assert.equal(f2.error_note, 'page 31 of 64');
  assert.equal(f2.next_due_at - f2.last_try_at!, 5 * 60_000, 'second step of the 5xx ladder');
  assert.equal(assetHash(h.db), hash1);
  assert.equal(stageCountRaw(h.db, CHAR), 0);

  const ok = await until(r => r.state === 'ok', 30 * 60_000);
  assert.equal(ok.fails, 0);
  assert.equal(ok.error_code, null);
  assert.equal(ok.error_note, null);
  assert.ok(ok.data_as_of! > first.data_as_of!, 'the new snapshot');
  assert.equal(assetRows(h.db, CHAR, CHAR).length, B.length + 1);
  assert.notEqual(assetHash(h.db), hash1);
  assert.equal(stageCountRaw(h.db, CHAR), 0);
  assert.equal(h.db.writes.filter(w => w.name === 'assets.swap').length, 2, 'two swaps in all: the first sync and the third attempt');
  assert.ok(!seen.has('syncing'), 'INV4: syncing is never persisted');
  assert.ok(h.esi.maxInFlight <= 3);
  engine.stop();
});
