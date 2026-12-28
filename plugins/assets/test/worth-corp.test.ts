// Worth: the corporation's value point, the business rows Worth reads for a corporation holder, the switch
// `Personal | Corporation | Both` (the holders it sums, its stored choice) and the notes. Synthetic corporation fixtures only (test/fixtures/corp.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorthPage, readWorthInputs, normalizeWorthPrefs, defaultWorthPrefs, worthModel, OF_KEY, REFRESH_DEBOUNCE_MS, type WorthFeed } from '../src/pages/worth-page.js';
import { readHolders, type HolderInfo } from '../src/pages/list-feed.js';
import { takeValuePoint, takeValuePointsForAll } from '../src/sync/valuepoint.js';
import { coverageNotes } from '../src/logic/coverage.js';
import { S23COV } from '../src/strings.js';
import { makeDom, byClass } from './fakes/dom.js';
import { CORP_A, READER_A, rig, type Rig } from './helpers/corp-rig.js';
import type { WorkerMsg, WorthMsg } from '../src/worker/protocol.js';

/** The rig with a price book and a price for every type the corporation holds, and one personal holder of the reader (an asset snapshot with one row). */
async function world(): Promise<{ r: Rig; holders: HolderInfo[] }> {
  const r = await rig();
  const db = r.h.db.raw;
  db.prepare('UPDATE price_book SET fetched_at = ?, data_as_of = ? WHERE id = 1').run(r.h.clock.now(), r.h.clock.now());
  for (const t of db.prepare('SELECT type_id FROM asset UNION SELECT type_id FROM market_order').all() as { type_id: number }[]) db.prepare('INSERT OR REPLACE INTO price (type_id, average, adjusted) VALUES (?, 10, 10)').run(t.type_id);
  db.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, data_as_of) VALUES (?, 'assets', ?, 'ok', 1, 1, 1)").run(READER_A, READER_A);
  return { r, holders: await readHolders(r.store, r.chars) };
}
const row = (r: Rig, sql: string, ...p: (string | number)[]): Record<string, number | string> | undefined => r.h.db.raw.prepare(sql).get(...p) as never;

test('value point: a corporation holder gets a point of kind corp with its items, its wallet divisions summed and no contracts; no point for a corporation without a snapshot', async () => {
  const { r } = await world();
  assert.equal(await takeValuePoint(r.store, READER_A, CORP_A, r.h.clock.now(), 'corp'), 'written');
  const p = row(r, "SELECT * FROM value_point WHERE holder_kind = 'corp' AND holder_id = ?", CORP_A)!;
  assert.ok(Number(p.items_isk) > 0 && Number(p.items) > 0, 'its items are valued');
  assert.equal(p.wallet_isk, (1 + 2 + 3 + 4 + 5 + 6 + 7) * 1_000_000.5);
  assert.equal(p.contracts_isk, 0);
  assert.equal(row(r, "SELECT count(*) AS n FROM value_point WHERE holder_kind = 'char'")!.n, 0, 'no personal point from the corporation');
  assert.equal(await takeValuePoint(r.store, READER_A, 9_990_000_077, r.h.clock.now(), 'corp'), 'no_snapshot');
});

test('value point: a corporation order counts although ESI flags it is_corporation (the whole holder is the corporation\'s); escrow is its buy escrow', async () => {
  const { r } = await world();
  await takeValuePoint(r.store, READER_A, CORP_A, r.h.clock.now(), 'corp');
  const orders = row(r, 'SELECT count(*) AS n FROM market_order WHERE holder_id = ? AND is_corporation = 1 AND is_buy = 0 AND state = \'open\'', CORP_A)!.n;
  assert.ok(Number(orders) > 0, 'the fixture has open corporation sell orders');
  assert.ok(Number(row(r, "SELECT sell_orders_isk AS v FROM value_point WHERE holder_kind = 'corp'")!.v) > 0);
});

test('value points of the first price book: one per holder, the corporations included', async () => {
  const { r } = await world();
  const written = await takeValuePointsForAll(r.store, r.h.clock.now());
  assert.equal(written, 2, 'Alpha and the reader\'s own holder (Beta has no reader with a role: no snapshot)');
  assert.equal(row(r, "SELECT count(*) AS n FROM value_point WHERE holder_kind = 'corp'")!.n, 1);
});

test('readWorthInputs: a corporation holder reads corp_wallets and corp_orders of its own, has an empty contracts entry (a real 0) and keeps its orders\' rows as its own', async () => {
  const { r, holders } = await world();
  const corp = holders.find((h) => h.corpRank !== undefined && h.holderId === CORP_A)!;
  const person = holders.find((h) => h.corpRank === undefined)!;
  const w = await readWorthInputs(r.store, holders, [person.idx, corp.idx]);
  assert.deepEqual(w.wallets, [{ holder: corp.idx, balance: 28_000_014 }], 'the personal holder has no wallet kind synced');
  assert.deepEqual(w.contracts, [{ holder: corp.idx, rows: [] }]);
  const o = w.orders.find((x) => x.holder === corp.idx)!;
  assert.ok(o.rows.length > 0 && o.rows.every((x) => x.isCorporation === false));
});

test('prefs: the switch is Both by default; a stored word is kept; anything else is Both', () => {
  assert.equal(defaultWorthPrefs().of, 'both');
  assert.equal(normalizeWorthPrefs(null, null, 'corp').of, 'corp');
  assert.equal(normalizeWorthPrefs(null, null, 'personal').of, 'personal');
  assert.equal(normalizeWorthPrefs(null, null, 'Corp: 1').of, 'both');
  assert.equal(normalizeWorthPrefs(null, null).of, 'both');
});

test('notes: Includes corporation assets. first when corporations are counted; the Corporation view has no PLEX and no contracts note; Personal has no corporation note', () => {
  const base = { copies: 0, contractsOn: true, syncedCharacters: 1, totalCharacters: 1 };
  assert.deepEqual(coverageNotes({ ...base, plex: true }), [S23COV.plex, S23COV.contracts]);
  assert.deepEqual(coverageNotes({ ...base, plex: true, corp: true }), [S23COV.includesCorp, S23COV.plex, S23COV.contracts]);
  const m = (of: 'personal' | 'corp' | 'both') => worthModel({
    result: { lines: { items: 1, wallet: 1, sellOrders: 1, escrow: 1, contracts: 0 }, total: 4, counts: { items: { items: 1, priced: 1, stale: 0, estimated: 0, missing: 0, custom: 0, pending: 0 }, sellOrders: { items: 0, priced: 0, stale: 0, estimated: 0, missing: 0, custom: 0, pending: 0 }, contracts: { items: 0, priced: 0, stale: 0, estimated: 0, missing: 0, custom: 0, pending: 0 }, copies: 0 } as never, rows: [], by: 'owner' },
    prefs: { ...defaultWorthPrefs(), of }, legend: { fresh: '', stale: '', custom: '' }, customCount: 0, syncedCharacters: 1, totalCharacters: 1, corpListed: true,
  }).notes;
  assert.deepEqual(m('corp'), [S23COV.includesCorp]);
  assert.deepEqual(m('personal'), [S23COV.plex, S23COV.contracts]);
  assert.deepEqual(m('both')[0], S23COV.includesCorp);
});

test('the page: the switch narrows the holders Worth asks for, is stored as ui_state worth:of, and is not drawn while no corporation is listed', async () => {
  const { r, holders } = await world();
  const msgs: Omit<WorthMsg, 'type'>[] = [];
  const feed: WorthFeed = { client: { worth: (m) => msgs.push(m), onMessage: () => undefined }, holders };
  const { doc, root } = makeDom();
  const shell = { main: root, activeTab: 'worth' } as never;
  const page = createWorthPage({ host: r.h, store: r.store, doc, shell, events: r.engine.events, feed: () => feed });
  const tick = async (): Promise<void> => { for (let i = 0; i < 5; i++) await r.h.clock.advance(REFRESH_DEBOUNCE_MS); };
  page.show();
  await tick();
  const corpIdx = holders.filter((h) => h.corpRank !== undefined).map((h) => h.idx), personIdx = holders.filter((h) => h.corpRank === undefined).map((h) => h.idx);
  assert.deepEqual([...msgs.at(-1)!.mask].sort(), holders.map((h) => h.idx).sort(), 'Both by default: every holder');
  const radios = byClass(root, 'as-wsw')[0]!.childNodes[0]!.childNodes;
  radios[0]!.click(); // Personal
  await tick();
  assert.deepEqual(msgs.at(-1)!.mask, personIdx);
  radios[1]!.click(); // Corporation
  await tick();
  assert.deepEqual([...msgs.at(-1)!.mask].sort(), [...corpIdx].sort());
  assert.equal(row(r, 'SELECT value AS v FROM ui_state WHERE key = ?', OF_KEY)!.v, 'corp');
  // no corporation listed: no switch, every holder counted whatever was chosen
  feed.holders = holders.filter((h) => h.corpRank === undefined);
  page.dataChanged();
  await tick();
  assert.equal(byClass(root, 'as-wsw').length, 0);
  assert.deepEqual(msgs.at(-1)!.mask, personIdx);
  page.stop();
});
void ({} as WorkerMsg);
