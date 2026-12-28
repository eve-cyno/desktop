// ESI changes the list between page 1 and page 2. No swap, the note "ESI changed the list while it was read", and the retry after
// page 1's expiresAt swaps the new list. Whole engine on the virtual clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { assetsRunner } from '../src/sync/assets-run.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, type EsiAssetRow } from './fakes/esi.js';
import { generate } from './fixtures/assets.js';
import { assetHash, assetRows, stageCountRaw } from './store-util.js';

const CHAR = 1;
const T0 = 1_800_000_000_000;
const H = 3_600_000;

interface Row { state: string; next_due_at: number; last_ok_at: number | null; last_try_at: number | null; data_as_of: number | null; pages: number | null; fails: number; error_code: string | null; error_note: string | null }
const rowOf = (h: FakeHost): Row => h.db.raw.prepare("SELECT * FROM sync_state WHERE kind = 'assets' AND owner_char_id = ?").get(CHAR) as unknown as Row;
/** Changes every page (a revalidated page with an unchanged body would keep its cached Last-Modified, like a 304) and appends a row. */
const change = (a: EsiAssetRow[], add: number): void => { for (let i = 0; i < a.length; i += 20) a[i]!.quantity += 1; a.push(newRow(add)); };
const newRow = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 7, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false });

test('I3: mutate between pages 1 and 2: no swap, "changed" note, retry after expiresAt swaps the new list', async () => {
  const list = generate(50, 5) as EsiAssetRow[]; // 3 pages of 20
  const h = fakeHost({ start: T0, characters: [{ id: CHAR, name: 'A' }], esi: { pageSize: 20 } });
  h.esi.account(CHAR, { scopes: [SCOPE_ASSETS], assets: list });
  const store = await openStore(h.db);
  await h.db.write({ statements: [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_run_done_at', ?1)", params: [String(T0)] }] });

  // The world changes once, right after page 1 of the second run was answered.
  let armed = false;
  const page1: { expiresAt: number | null; lastModified: number | null }[] = [];
  const esi: EsiPort = {
    async get(p) {
      const page = typeof p.query?.page === 'number' ? p.query.page : 0;
      if (armed && page === 2) { armed = false; h.esi.mutate(CHAR, a => { change(a, 555_000_002); }); }
      const r = await h.esi.get(p);
      if (page === 1) page1.push({ expiresAt: r.expiresAt, lastModified: r.lastModified });
      return r;
    },
    lookup: p => h.esi.lookup(p),
  };
  const engine = new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [assetsRunner] });
  const until = async (pred: (r: Row) => boolean, maxMs: number): Promise<Row> => {
    for (let t = 0; t < maxMs; t += 5000) { await h.clock.advance(5000); if (pred(rowOf(h))) return rowOf(h); }
    assert.fail(`condition not reached in ${maxMs} ms; row ${JSON.stringify(rowOf(h))}`);
  };

  await engine.start({ spread: false });
  const first = await until(r => r.state === 'ok', 10 * 60_000);
  assert.equal(first.pages, 3);
  const hash1 = assetHash(h.db);
  const swapsBefore = h.db.writes.filter(w => w.name === 'assets.swap').length;

  // v2 appears before the next run (so page 1 differs from the stored lastModified); v3 appears between its page 1 and page 2.
  h.esi.mutate(CHAR, a => { change(a, 555_000_001); });
  armed = true;
  const failed = await until(r => r.state === 'incomplete', 2 * H);
  assert.equal(failed.error_note, 'changed', 'S39: ESI changed the list while it was read');
  assert.equal(failed.error_code, 'changed');
  assert.equal(failed.fails, 1);
  assert.equal(assetHash(h.db), hash1, 'no swap: the old rows stand');
  assert.equal(stageCountRaw(h.db, CHAR), 0);
  assert.equal(failed.data_as_of, first.data_as_of);
  assert.equal(h.db.writes.filter(w => w.name === 'assets.swap').length, swapsBefore);
  const p1 = page1.at(-1)!;
  assert.ok(failed.next_due_at >= p1.expiresAt! && failed.next_due_at <= p1.expiresAt! + 60_000, 'Trying again at expiresAt plus the jitter');

  const ok = await until(r => r.state === 'ok', 3 * H);
  assert.equal(ok.fails, 0);
  assert.equal(ok.error_note, null);
  assert.ok(ok.last_ok_at! >= failed.next_due_at, 'the retry ran at its time, not before');
  const ids = assetRows(h.db, CHAR, CHAR).map(r => r.item_id);
  assert.ok(ids.includes(555_000_001) && ids.includes(555_000_002), 'the new list, both additions');
  assert.equal(ids.length, list.length + 2);
  assert.equal(stageCountRaw(h.db, CHAR), 0);
  assert.equal(h.db.writes.filter(w => w.name === 'assets.swap').length, swapsBefore + 1);
  engine.stop();
});
