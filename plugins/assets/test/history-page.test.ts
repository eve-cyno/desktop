// The History page on the fakes (store, characters, settings, clock, bus; the real view and the real query). Range and lines survive a reload; the scope narrows
// the holders; a character the host no longer lists leaves the chart and the table at once (before the host's own delete); 1 year and All ask the daily query.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDb } from './fakes/db.js';
import { FakeCharacters } from './fakes/characters.js';
import { FakeClock } from './fakes/clock.js';
import { FakeSettings } from './fakes/settings.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { openStore, type Store } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { createHistoryPage, normalizeHistoryPrefs, rangeWindow, type HistoryPage } from '../src/pages/history-page.js';
import { valuePointsYear } from './fixtures/m2.js';
import { DAY, HOUR, NOW } from './fixtures/business.js';
import { textsOf } from './helpers/boards.js';

const A = 9001, B = 9002;

async function rig(o: { members?: number[] | null } = {}) {
  const clock = new FakeClock(NOW, 'UTC');
  const db = new FakeDb({ now: () => clock.now() });
  const store = await openStore(db);
  const rows = valuePointsYear({ owners: [A, B], days: 40, hourlyDays: 7, now: NOW });
  const ins = db.raw.prepare(`INSERT OR REPLACE INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk,
    escrow_isk, contracts_isk, items, priced, price_as_of, sell_items, sell_priced, null_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.raw.exec('BEGIN');
  for (const r of rows) ins.run(r.ownerCharId, r.holderKind, r.holderId, r.takenAt, r.tier, r.itemsIsk, r.walletIsk, r.sellOrdersIsk, r.escrowIsk, r.contractsIsk, r.items, r.priced, r.priceAsOf, r.sellItems, r.sellPriced, r.nullLines);
  db.raw.exec('COMMIT');
  db.raw.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('hourly_days_applied', '7')");
  const characters = new FakeCharacters([{ id: A, name: 'Aster' }, { id: B, name: 'Corva' }]);
  const settings = new FakeSettings({ hourlyDays: 7, timeBasis: 'utc' });
  const dom = makeDom();
  const bus = new EventBus();
  const said: string[] = [];
  const shell = { main: dom.root, announcer: { polite: (t: string) => { said.push(t); } } };
  let members: number[] | null = o.members ?? null;
  const mk = (st: Store = store): HistoryPage => createHistoryPage({ store: st, bus, shell: shell as never, doc: dom.doc, scope: { members: () => members }, characters, settings, clock });
  return { clock, db, store, characters, settings, dom, bus, said, mk, setMembers: (m: number[] | null) => { members = m; } };
}
const settle = async (r: { clock: FakeClock }, ms = 1000): Promise<void> => { for (let t = 0; t < ms; t += 100) await r.clock.advance(100); };
const table = (root: FakeNode): FakeNode | undefined => byClass(root, 'as-htbl')[0];
const hist = (root: FakeNode): FakeNode => byClass(root, 'as-hist')[0]!;

test('normalizeHistoryPrefs: unknown values fall back, known ones stay', () => {
  assert.deepEqual(normalizeHistoryPrefs('1y', JSON.stringify({ wallet: false, items: 'x' }), 'table'), { range: '1y', on: { items: true, wallet: false, sellOrders: true, escrow: true, contracts: true }, view: 'table' });
  assert.deepEqual(normalizeHistoryPrefs('2y', '{bad', 'cube'), normalizeHistoryPrefs(undefined, undefined, undefined));
});

test('rangeWindow: 1 year and All are daily, the others hourly; from keeps the 3 h carry', () => {
  assert.deepEqual(rangeWindow('7d', NOW), { from: NOW - 7 * DAY - 3 * HOUR, daily: false });
  assert.deepEqual(rangeWindow('90d', NOW), { from: NOW - 90 * DAY - 3 * HOUR, daily: false });
  assert.deepEqual(rangeWindow('1y', NOW), { from: NOW - 365 * DAY - 3 * HOUR, daily: true });
  assert.deepEqual(rangeWindow('all', NOW), { from: 0, daily: true });
});

test('range and lines survive a reload (ui_state history:range, history:lines, history:view)', async () => {
  const r = await rig();
  const p1 = r.mk();
  p1.show();
  await settle(r);
  const root = hist(r.dom.root);
  const radio = (label: string): FakeNode => byClass(root, 'as-seg')[0]!.childNodes.find((n: FakeNode) => n.textContent === label)!;
  radio('7 days').click();
  await settle(r);
  byClass(root, 'as-lines')[0]!.childNodes[1]!.click(); // Wallet off
  await settle(r);
  byClass(root, 'as-hhead')[0]!.childNodes.find((n: FakeNode) => n.textContent === 'Show as table')!.click();
  await settle(r);
  p1.stop();
  const ui = Object.fromEntries((await r.store.all({ name: 't.ui', sql: "SELECT key, value FROM ui_state WHERE key LIKE 'history:%'", params: [], keyset: ['key'] })).rows.map((x) => [String(x[0]), String(x[1])]));
  assert.equal(ui['history:range'], '7d');
  assert.equal(JSON.parse(ui['history:lines']!).wallet, false);
  assert.equal(ui['history:view'], 'table');
  const dom2 = makeDom();
  const p2 = createHistoryPage({ store: r.store, bus: r.bus, shell: { main: dom2.root, announcer: { polite() {} } } as never, doc: dom2.doc, scope: { members: () => null }, characters: r.characters, settings: r.settings, clock: r.clock });
  p2.show();
  await settle(r);
  const root2 = byClass(dom2.root, 'as-hist')[0]!;
  assert.equal(byClass(root2, 'as-seg')[0]!.childNodes.find((n: FakeNode) => n.getAttribute('aria-checked') === 'true')!.textContent, '7 days');
  assert.equal(byClass(root2, 'as-lines')[0]!.childNodes[1]!.getAttribute('aria-pressed'), 'false', 'Wallet stays off');
  assert.ok(table(root2), 'the table view is back');
  p2.stop();
});

test('the scope narrows the holders: a table row total follows the members', async () => {
  const r = await rig();
  const p = r.mk();
  p.show();
  await settle(r);
  const all = textsOf(hist(r.dom.root)).join('|');
  r.setMembers([A]);
  p.refresh();
  await settle(r);
  const one = textsOf(hist(r.dom.root)).join('|');
  assert.notEqual(one, all, 'the figures change when B leaves the scope');
  r.setMembers([]);
  p.refresh();
  await settle(r);
  assert.ok(byClass(r.dom.root, 'as-empty')[0], 'no member: the S28 frame');
  p.stop();
});

test('RF5a: a character the host stops listing leaves the chart and the table at once, before H7', async () => {
  const r = await rig();
  const p = r.mk();
  p.show();
  await settle(r);
  byClass(hist(r.dom.root), 'as-hhead')[0]!.childNodes.find((n: FakeNode) => n.textContent === 'Show as table')!.click();
  const before = textsOf(table(r.dom.root)!);
  r.characters.set([{ id: A, name: 'Aster' }]); // the guard hid B; its rows are still in the store
  p.refresh();
  await settle(r);
  const after = textsOf(table(r.dom.root)!);
  assert.notDeepEqual(after, before, 'the table changed');
  // the same figures as a page that only ever had A
  const r2 = await rig({ members: [A] });
  const q = r2.mk();
  q.show();
  await settle(r2);
  byClass(hist(r2.dom.root), 'as-hhead')[0]!.childNodes.find((n: FakeNode) => n.textContent === 'Show as table')!.click();
  assert.deepEqual(after, textsOf(table(r2.dom.root)!), 'the hidden character is in no cell');
  // the rows B has are still stored, none is read
  const stored = r.db.raw.prepare('SELECT count(*) AS n FROM value_point WHERE owner_char_id = ?').get(B) as { n: number };
  assert.ok(stored.n > 0, 'B still has stored points');
  p.stop(); q.stop();
});

test('a run-end of assets or prices reads again; another kind does not; stop() ends it all', async () => {
  const r = await rig();
  const p = r.mk();
  p.show();
  await settle(r);
  let asked = 0;
  const store = { all: (q: Parameters<Store['all']>[0]) => { if (q.name === 'history.points') asked++; return r.store.all(q); }, write: r.store.write.bind(r.store) };
  const dom = makeDom();
  const q = createHistoryPage({ store, bus: r.bus, shell: { main: dom.root, announcer: { polite() {} } } as never, doc: dom.doc, scope: { members: () => null }, characters: r.characters, settings: r.settings, clock: r.clock });
  q.show();
  await settle(r);
  const base = asked;
  r.bus.emit({ type: 'run-end', job: { ownerCharId: A, kind: 'wallet', subjectId: 0 }, result: 'ok', state: null, errorCode: null } as never);
  await settle(r);
  assert.equal(asked, base, 'wallet is not History');
  r.bus.emit({ type: 'run-end', job: { ownerCharId: A, kind: 'assets', subjectId: 0 }, result: 'ok', state: null, errorCode: null } as never);
  await settle(r);
  assert.equal(asked, base + 1);
  r.bus.emit({ type: 'run-end', job: { ownerCharId: 0, kind: 'prices', subjectId: 0 }, result: 'ok', state: null, errorCode: null } as never);
  await settle(r);
  assert.equal(asked, base + 2);
  q.stop();
  r.bus.emit({ type: 'run-end', job: { ownerCharId: A, kind: 'assets', subjectId: 0 }, result: 'ok', state: null, errorCode: null } as never);
  await settle(r);
  assert.equal(asked, base + 2, 'stopped');
  p.stop();
});

test('1 year asks the daily query: no hourly point crosses the store', async () => {
  const r = await rig();
  const seen: unknown[][] = [];
  const store = { all: (q: Parameters<Store['all']>[0]) => { if (q.name === 'history.points') seen.push(q.params as unknown[]); return r.store.all(q); }, write: r.store.write.bind(r.store) };
  await r.store.write('t.pref', [{ sql: "INSERT INTO ui_state (key, value) VALUES ('history:range', '1y')", params: [] }]);
  const dom = makeDom();
  const p = createHistoryPage({ store, bus: r.bus, shell: { main: dom.root, announcer: { polite() {} } } as never, doc: dom.doc, scope: { members: () => null }, characters: r.characters, settings: r.settings, clock: r.clock });
  p.show();
  await settle(r);
  assert.equal(seen.at(-1)![3], 1, 'daily = 1');
  assert.equal(seen.at(-1)![1], NOW - 365 * DAY - 3 * HOUR);
  p.stop();
});

test('the scope button applies on History; the history scope never widens the holder load', async () => {
  const { SCOPE_VIEWS, LOADED_VIEWS, isScopeView } = await import('../src/pages/scope-state.js');
  assert.ok((SCOPE_VIEWS as readonly string[]).includes('history'));
  assert.equal(isScopeView('history'), true);
  assert.equal((LOADED_VIEWS as readonly string[]).includes('history'), false);
});

test('M9: a custom History scope that lists a removed character does not read it', async () => {
  const r = await rig({ members: [A, B] });
  r.characters.set([{ id: A, name: 'Aster' }]); // B is hidden by the guard, its rows are still stored
  const p = r.mk();
  p.show();
  await settle(r);
  const r2 = await rig({ members: [A] });
  const q = r2.mk();
  q.show();
  await settle(r2);
  assert.deepEqual(textsOf(hist(r.dom.root)), textsOf(hist(r2.dom.root)), 'the figures are those of A alone');
  p.stop(); q.stop();
});

test('owner-eye 7: S28 names the time of the first point, not the start of its hour', async () => {
  const r = await rig();
  r.db.raw.exec('DELETE FROM value_point');
  const at = Math.floor(NOW / HOUR) * HOUR + 45 * 60_000; // hh:45
  r.db.raw.prepare(`INSERT INTO value_point (owner_char_id, holder_kind, holder_id, taken_at, tier, items_isk, wallet_isk, sell_orders_isk, escrow_isk, contracts_isk, items, priced, price_as_of, sell_items, sell_priced, null_lines)
    VALUES (?, 'char', ?, ?, 'hour', 1, 1, 1, 1, 1, 1, 1, ?, 0, 0, 0)`).run(A, A, at, at);
  const p = r.mk();
  p.show();
  await settle(r);
  const text = textsOf(byClass(r.dom.root, 'as-empty')[0]!).join(' ');
  const hh = String(new Date(at).getUTCHours()).padStart(2, '0');
  assert.match(text, new RegExp(`The first point is from ${hh}:45`), text);
  p.stop();
});

// The S28 frame is about the history, not the chosen range; a range with fewer than two points keeps its Range control.
test('M-1: a range with no points while older points exist shows S28 with the Range radios; a history that is short altogether shows S28 alone', async () => {
  const r = await rig();
  r.db.raw.prepare('DELETE FROM value_point WHERE taken_at > ?').run(NOW - 10 * DAY);
  r.db.raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('history:range', '7d')").run();
  const p = r.mk();
  p.show();
  await settle(r);
  assert.equal(byClass(r.dom.root, 'as-empty').length, 1, 'S28');
  assert.equal(byClass(r.dom.root, 'as-seg').length, 1, 'the Range control stays');
  const radios = byClass(r.dom.root, 'as-seg')[0]!.childNodes;
  assert.equal(radios.length, 5);
  assert.equal(radios.find((b) => b.getAttribute('aria-checked') === 'true')!.textContent, '7 days');
  radios.find((b) => b.textContent === '30 days')!.click();
  await settle(r);
  assert.equal(byClass(r.dom.root, 'as-empty').length, 0, '30 days has points: the chart');
  p.stop();
  // one hour of history only: nothing to choose, S28 alone (the board frame)
  const q = await rig();
  q.db.raw.prepare('DELETE FROM value_point WHERE taken_at <> (SELECT MAX(taken_at) FROM value_point)').run();
  const p2 = q.mk();
  p2.show();
  await settle(q);
  assert.equal(byClass(q.dom.root, 'as-empty').length, 1);
  assert.equal(byClass(q.dom.root, 'as-seg').length, 0);
  p2.stop();
});

// S28 under the Range control has no chart or table, so the swap button is not shown (it did nothing); it is back with the chart.
test('FL-4: S28 with the Range control shows no Show as table button; a range with points has it', async () => {
  const r = await rig();
  r.db.raw.prepare('DELETE FROM value_point WHERE taken_at > ?').run(NOW - 10 * DAY);
  r.db.raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('history:range', '7d')").run();
  const p = r.mk();
  p.show();
  await settle(r);
  assert.equal(byClass(r.dom.root, 'as-empty').length, 1, 'S28');
  assert.equal(byClass(r.dom.root, 'as-seg').length, 1, 'the Range control stays');
  assert.equal(byClass(r.dom.root, 'as-hswap').length, 0, 'no swap button over S28');
  byClass(r.dom.root, 'as-seg')[0]!.childNodes.find((b) => b.textContent === '30 days')!.click();
  await settle(r);
  assert.equal(byClass(r.dom.root, 'as-hswap').length, 1, 'the chart has it');
  p.stop();
});

// The plugin API has no unsubscribe for `settings.onChanged` (it returns nothing), so the page's callback is a no-op once the page is stopped: no timer, no read.
test('N-2: a setting that changes after stop() reads nothing and arms no timer', async () => {
  const r = await rig();
  const p = r.mk();
  p.show();
  await settle(r);
  p.stop();
  let reads = 0;
  const all = r.store.all.bind(r.store);
  (r.store as { all: typeof all }).all = ((q: Parameters<typeof all>[0]) => { reads++; return all(q); }) as typeof all;
  r.settings.set('hourlyDays', 30);
  r.settings.set('timeBasis', 'local');
  await settle(r);
  assert.equal(reads, 0);
  assert.equal(r.clock.pending, 0, 'no timer left');
});
