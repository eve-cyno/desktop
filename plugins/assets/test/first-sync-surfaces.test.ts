// The Home tile and the status item follow the sync from the first run on, not only once the shell is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_WALLET, type EsiAssetRow } from './fakes/esi.js';
import { makeDom, byClass } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { T0 } from './helpers/rig.js';

const ROW = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 1, location_id: 60003760, location_flag: 'Hangar', location_type: 'station', is_singleton: false });

test('first sync: the tile and the status item get their text while the first-sync screen is still open', async () => {
  const chars = [{ id: 1, name: 'Dask Morrow' }, { id: 2, name: 'Corva Lune' }];
  const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: false } });
  for (const c of chars) h.esi.account(c.id, { scopes: [SCOPE_ASSETS, SCOPE_WALLET], assets: [ROW(c.id * 1000)] });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const tiles: { lines?: string[] }[] = [], items: { id: string; text: string }[] = [];
  (h as { tile?: unknown }).tile = { setSummary: async (p: (typeof tiles)[number]) => { tiles.push(p); } };
  (h as { status?: unknown }).status = { set: async (p: (typeof items)[number]) => { items.push(p); } };
  await openStore(h.db);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root); // no pressStart: the intro screen
  byClass(dom.root, 'as-btn').find((b) => textsOf(b).some((t) => /Start first sync/.test(t)))!.click();
  for (let t = 0; t < 300_000; t += 1000) await h.clock.advance(1000);
  assert.equal(app.screen(), 'first-sync', 'the owner has not pressed Open Assets');
  assert.match((tiles.at(-1)?.lines ?? []).join('|'), /Synced .* 2 characters/);
  assert.equal(items.at(-1)?.id, 'sync');
  assert.match(items.at(-1)?.text ?? '', /synced/);
  app.stop();
});

test('first sync: engine events push the tile and the status item at most once a second', async () => {
  const chars = [{ id: 1, name: 'Dask Morrow' }, { id: 2, name: 'Corva Lune' }];
  const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: false } });
  for (const c of chars) h.esi.account(c.id, { scopes: [SCOPE_ASSETS, SCOPE_WALLET], assets: [ROW(c.id * 1000)] });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const at: number[] = [];
  (h as { tile?: unknown }).tile = { setSummary: async () => { at.push(h.clock.now()); } };
  (h as { status?: unknown }).status = { set: async () => {} };
  await openStore(h.db);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root);
  byClass(dom.root, 'as-btn').find((b) => textsOf(b).some((t) => /Start first sync/.test(t)))!.click();
  for (let t = 0; t < 120_000; t += 100) await h.clock.advance(100);
  const perSecond = new Map<number, number>();
  for (const x of at) perSecond.set(Math.floor((x - T0) / 1000), (perSecond.get(Math.floor((x - T0) / 1000)) ?? 0) + 1);
  assert.ok(at.length >= 2, 'it still follows the sync: the idle push, then the first swap');
  assert.ok(Math.max(...perSecond.values()) <= 1, `pushes per second: ${[...perSecond.values()].join(',')}`);
  app.stop();
});

test('round 7b: before the first sync the plugin sends an empty tile summary (the host reads it as none: placeholder, no age; it also clears an older one), on the welcome screen and with no characters', async () => {
  for (const chars of [[{ id: 1, name: 'Dask Morrow' }], []]) {
    const h = fakeHost({ start: T0, characters: chars, settings: { hourlyDays: 90, syncPaused: false } });
    const tiles: { lines?: string[] }[] = [];
    (h as { tile?: unknown }).tile = { setSummary: async (p: (typeof tiles)[number]) => { tiles.push(p); } };
    (h as { status?: unknown }).status = { set: async () => {} };
    await openStore(h.db);
    const dom = makeDom();
    const app = await boot(h, dom.doc, dom.root);
    await h.clock.advance(10);
    assert.deepEqual(tiles.at(-1), { lines: [], severity: 'normal' }, `${chars.length} characters`);
    app.stop();
  }
});
