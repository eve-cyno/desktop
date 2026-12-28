// Found by the property test (sync-invariants): the page-consistency rule against a revalidated page. The fake ESI models a 304 / unchanged-ETag
// page as keeping the lastModified of its cached response (fake-esi.test.ts). When ESI's list changes in one page only, the other
// pages revalidate with their OLD lastModified. The old rule (every page carries page 1's lastModified) then ended every run `incomplete`
// ("changed") for good. The run rule of logic/pages.ts exempts a page revalidated past the cache window, so the run swaps.
// Whether the real ESI / broker answers a revalidated page with the old or the new Last-Modified is an open question (logic/pages.ts), so: run with both
// models of the fake (its defaults, and the broker's: a 304 with a refreshed Last-Modified, one Expires per generation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { assetsRunnerOf } from '../src/sync/assets-run.js';
import { fakeHost } from './fakes/host.js';
import { BROKER_MODEL, SCOPE_ASSETS, type EsiAssetRow, type FakeEsiOptions } from './fakes/esi.js';
import { generate } from './fixtures/assets.js';
import { HOUR, T0, pressStart } from './helpers/rig.js';

const CHAR = 7;
const PAGE_SIZE = 500;

for (const [model, esi] of [['fake defaults', {}], ['broker model', BROKER_MODEL]] as const satisfies readonly (readonly [string, FakeEsiOptions])[]) {
  test(`a change in page 1 only: the other pages revalidate (${model}), the run still ends ok within 8 hours`, async () => {
    const h = fakeHost({ start: T0, characters: [{ id: CHAR, name: 'A' }], esi: { ...esi, pageSize: PAGE_SIZE } });
    const list = generate(1500, 3) as EsiAssetRow[];
    h.esi.account(CHAR, { scopes: [SCOPE_ASSETS], assets: list });
    const store = await openStore(h.db);
    await pressStart(h);
    const engine = new Engine({
      store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [assetsRunnerOf({ pageSize: PAGE_SIZE })],
    });
    await engine.start({ spread: false });
    const state = (): { state: string; error_note: string | null; fails: number; data_as_of: number } =>
      h.db.raw.prepare("SELECT state, error_note, fails, data_as_of FROM sync_state WHERE kind = 'assets'").get() as never;
    for (let t = 0; t < 60_000; t += 1000) await h.clock.advance(1000);
    assert.equal(state().state, 'ok');
    const first = state().data_as_of;
    h.clock.jump(2 * HOUR);                                  // the cached pages are stale now
    h.esi.mutate(CHAR, a => { a[0]!.quantity += 1; });       // one row of page 1 changes: pages 2 and 3 keep their body and their ETag
    for (let h8 = 0; h8 < 8 && !(state().state === 'ok' && state().data_as_of !== first); h8++) {
      h.clock.jump(HOUR);
      for (let t = 0; t < 300_000; t += 10_000) await h.clock.advance(10_000);
    }
    assert.deepEqual({ state: state().state, newer: state().data_as_of !== first }, { state: 'ok', newer: true }, `stuck: ${JSON.stringify(state())}`);
    const row0 = list[0]!; // the fake shares the row objects with `list`: the changed quantity shows here too
    const stored = h.db.raw.prepare('SELECT quantity FROM asset WHERE owner_char_id = ? AND item_id = ?').get(CHAR, row0.item_id) as { quantity: number };
    assert.equal(stored.quantity, row0.quantity, 'the changed row is stored');
    assert.equal((h.db.raw.prepare('SELECT count(*) AS n FROM asset WHERE owner_char_id = ?').get(CHAR) as { n: number }).n, list.length);
    engine.stop();
  });
}
