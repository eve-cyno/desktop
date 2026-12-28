// The removal guard is started by boot, the engine's `characters-check` event runs it, and a removed character leaves nothing behind:
// its rows in every owned table after 10 unbroken minutes, and its entry in the sync report summary (its runs in ui_state, its index map in owner_ref) at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { CHECK_INTERVAL_MS } from '../src/sync/characters.js';
import { OWNED_TABLES } from '../src/store/schema.js';
import { openStore } from '../src/store/store.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, type EsiAssetRow } from './fakes/esi.js';
import { makeDom, byClass } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { T0, pressStart } from './helpers/rig.js';

const A = 90000001, B = 90000002;
const MIN = 60_000;
const ROW = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 1, location_id: 60003760, location_flag: 'Hangar', location_type: 'station', is_singleton: false });
const both = [{ id: A, name: 'Dask Morrow' }, { id: B, name: 'Vexa Thorn' }];
const count = (h: FakeHost, t: string, owner: number): number => (h.db.raw.prepare(`SELECT COUNT(*) c FROM ${t} WHERE owner_char_id = ?`).get(owner) as { c: number }).c;
/** The characters of the sync report summary: its index map (owner_ref `q20:c<n>`, owned); the summary itself (ui_state, local) holds no id. */
const summaryIds = (h: FakeHost): number[] | null => {
  const r = h.db.raw.prepare("SELECT value FROM ui_state WHERE key = 'q20:summary'").get() as { value: string } | undefined;
  if (!r) return null;
  assert.ok(![A, B].some((id) => r.value.includes(String(id))), 'P3: the stored summary names no character');
  return (h.db.raw.prepare("SELECT owner_char_id FROM owner_ref WHERE ref LIKE 'q20:c%' ORDER BY CAST(substr(ref, 6) AS INTEGER)").all() as { owner_char_id: number }[])
    .map((x) => x.owner_char_id);
};
const advance = async (h: FakeHost, ms: number, step = 1000): Promise<void> => { for (let t = 0; t < ms; t += step) await h.clock.advance(step); };

async function rig(o: { paused?: boolean } = {}) {
  const h = fakeHost({ start: T0, characters: both, settings: { hourlyDays: 90, syncPaused: o.paused ?? true } });
  for (const c of both) h.esi.account(c.id, { scopes: [SCOPE_ASSETS], assets: [ROW(c.id * 10), ROW(c.id * 10 + 1)] });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root);
  await h.clock.advance(1);
  return { h, app };
}

/** Rows of B in several owned tables, as a sync and a late names / structures upsert leave them. */
function seedB(h: FakeHost): void {
  h.db.raw.prepare(`INSERT INTO asset VALUES (?, 'char', ?, 1, 34, 5, 60003760, 'station', 'Hangar', 0, 0, NULL, 1, 'station', 0)`).run(B, B);
  h.db.raw.prepare(`INSERT INTO item_name VALUES (?, ?, 2, 'x', 5)`).run(B, B);
  h.db.raw.prepare(`INSERT INTO entity_name VALUES (?, 3, 'station', 'y', 5)`).run(B);
  h.db.raw.prepare(`INSERT INTO structure VALUES (?, 4, 'ok', 'z', 1, 2, 5, 6)`).run(B);
}

test('F4 I3: a character absent from characters.list() for 10 unbroken minutes loses its rows in every owned table; the other keeps them', async () => {
  const { h, app } = await rig();
  seedB(h);
  assert.ok(count(h, 'sync_state', B) > 0, 'the engine created its rows at Start');
  h.characters.set([both[0]!]);
  await advance(h, 21 * MIN, 10_000);
  for (const t of OWNED_TABLES) assert.equal(count(h, t, B), 0, t);
  assert.ok(h.db.writes.some((w) => w.name === 'owner.delete'));
  assert.ok(count(h, 'sync_state', A) > 0, 'the present character is untouched');
  app.stop();
});

test('F4 I3: absent less than 10 minutes is not deleted, and a character that comes back is forgotten', async () => {
  const { h, app } = await rig();
  seedB(h);
  await advance(h, MIN);
  h.characters.set([both[0]!]);
  await advance(h, CHECK_INTERVAL_MS, 10_000); // the first check after the removal hides it
  assert.ok(count(h, 'asset', B) > 0 && count(h, 'item_name', B) > 0, 'hidden, not deleted');
  await advance(h, 5 * MIN, 10_000);
  h.characters.set(both); // back before the second check
  await advance(h, 30 * MIN, 10_000);
  for (const t of ['asset', 'item_name', 'entity_name', 'structure', 'sync_state']) assert.ok(count(h, t, B) > 0, t);
  assert.ok(!h.db.writes.some((w) => w.name === 'owner.delete'));
  app.stop();
});

test('F4 I3: a characters.list() that fails (not an empty list) deletes nothing, however long it lasts', async () => {
  const { h, app } = await rig();
  seedB(h);
  h.characters.list = async () => { throw new Error('host busy'); };
  await advance(h, 2 * 60 * MIN, 30_000);
  assert.ok(count(h, 'asset', B) > 0 && count(h, 'sync_state', B) > 0);
  assert.ok(!h.db.writes.some((w) => w.name === 'owner.delete'));
  app.stop();
});

test('F4 I3: the engine event characters-check runs the guard at once', async () => {
  const { h, app } = await rig();
  seedB(h);
  await advance(h, 4 * MIN, 10_000);
  h.characters.set([both[0]!]);
  const check = (): void => app.engine!.events.emit({ type: 'characters-check', job: { ownerCharId: B, kind: 'assets', subjectId: B } });
  check(); // hidden at minute 4; the timer would see the absence only at minute 10 and delete at minute 20
  await advance(h, 11 * MIN, 10_000);
  assert.ok(count(h, 'asset', B) > 0, 'the timer check of minute 10 saw 6 minutes of absence: nothing deleted');
  check(); // 11 unbroken minutes since the event: this check deletes
  await advance(h, 2000);
  assert.equal(count(h, 'asset', B), 0);
  app.stop();
});

test('F4 I4: a removed character is dropped from the Q20 summary at once (characters-check), and a restart does not bring it back', async () => {
  const { h, app } = await rig({ paused: false });
  await advance(h, 5 * MIN);
  assert.deepEqual(summaryIds(h)?.slice().sort(), [A, B], 'both characters ran');
  h.characters.set([both[0]!]);
  app.engine!.events.emit({ type: 'characters-check', job: { ownerCharId: B, kind: 'assets', subjectId: B } });
  await advance(h, 1000);
  assert.deepEqual(summaryIds(h), [A], 'B left the stored summary');
  app.stop();
  const dom = makeDom();
  const app2 = await boot(h, dom.doc, dom.root);
  await advance(h, 2000);
  assert.deepEqual(summaryIds(h), [A]);
  app2.stop();
});

test('F4 I4: a summary that still holds a removed character is purged when the page opens', async () => {
  const { h, app } = await rig({ paused: false });
  await advance(h, 5 * MIN);
  app.stop();
  assert.deepEqual(summaryIds(h)?.slice().sort(), [A, B]);
  h.characters.set([both[0]!]); // removed while the page was closed
  const dom = makeDom();
  const app2 = await boot(h, dom.doc, dom.root);
  await advance(h, 2000);
  assert.deepEqual(summaryIds(h), [A]);
  const raw = (h.db.raw.prepare("SELECT value FROM ui_state WHERE key = 'q20:summary'").get() as { value: string }).value;
  assert.ok(!raw.includes(String(B)));
  app2.stop();
});

test('F4 I4: the guard also removes the summary entry of a character the tables no longer know (H7 deleted its rows first)', async () => {
  const { h, app } = await rig({ paused: false });
  await advance(h, 5 * MIN);
  assert.deepEqual(summaryIds(h)?.slice().sort(), [A, B]);
  h.characters.set([both[0]!]);
  for (const t of OWNED_TABLES) h.db.raw.prepare(`DELETE FROM ${t} WHERE owner_char_id = ?`).run(B); // the host hook did it
  await advance(h, CHECK_INTERVAL_MS + MIN, 10_000);
  assert.deepEqual(summaryIds(h), [A]);
  app.stop();
});

test('M16: the guard hides a character while History is open: the History tab reads again and B leaves it at once', async () => {
  const { h, app } = await rig({ paused: false });
  await advance(h, 300_000, 1000); // the first cycle (the public page of each character too)ends before the app is stopped, so no job is cut off in flight
  const points = h.db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk, contracts_isk,
    items, priced, price_as_of, sell_items, sell_priced, null_lines) VALUES (?, 'char', ?, ?, 'hour', ?, 0, 0, 0, 0, 1, 1, NULL, 0, 0, 0)`);
  for (let i = 1; i <= 6; i++) { points.run(A, A, T0 - i * 3_600_000, 1_000_000 * i); points.run(B, B, T0 - i * 3_600_000, 7_000_000 * i); }
  h.db.raw.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', '90')");
  app.stop();
  const dom = makeDom();
  const app2 = await boot(h, dom.doc, dom.root);
  await advance(h, 120_000, 1000);
  const tab = byClass(dom.root, 'as-tab').find((t) => t.textContent.includes('History'))!;
  tab.click();
  await advance(h, 5000, 100);
  const hist = (): string => textsOf(byClass(dom.root, 'as-hist')[0]!).join('|');
  const before = hist();
  assert.ok(before.length > 0);
  h.characters.set([both[0]!]);
  app2.engine!.events.emit({ type: 'characters-check', job: { ownerCharId: B, kind: 'assets', subjectId: B } });
  await advance(h, 3000, 100);
  assert.notEqual(hist(), before, 'onHide refreshed History: B is out of the figures');
  app2.stop();
});
