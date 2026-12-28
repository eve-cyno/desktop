// The corporation rows of Orders, Jobs and Wallet (the corporation frames of board-m3-corp). A corporation's order, job and wallet division
// joins the tables with the Owner `Corp: <name>`; the Orders footer counts its open orders; the balances list its seven divisions by name (`Division <n>` without one) after the
// characters, with the header `Owner` while a corporation is in scope; a scope of characters shows none and a corporation scope shows only that corporation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBusinessPage, type BusinessPage } from '../src/pages/business-page.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { CORP_A, READER_A, rig, type Rig } from './helpers/corp-rig.js';

interface Scope { members: number[] | null; corp: number | null }
async function page(r: Rig, scope: Scope = { members: null, corp: null }): Promise<{ page: BusinessPage; main: FakeNode; flush: () => Promise<void>; scope: Scope }> {
  const doc = makeDom().doc;
  const main = doc.createElement('div'); main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel');
  const body = doc.createElement('div'); body.appendChild(main);
  const p = createBusinessPage({
    host: r.h, store: r.store, doc, shell: { main, announcer: { polite: () => undefined } } as never, events: r.engine.events,
    scope: { members: () => scope.members, corp: () => scope.corp } as never,
  });
  const flush = async (): Promise<void> => { await r.h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((res) => setImmediate(res)); };
  return { page: p, main: main as FakeNode, flush, scope };
}
const cellsOf = (main: FakeNode): string[][] => byClass(main, 'as-row').filter((x) => byClass(x, 'as-cell').length > 0 && x.getAttribute('class') !== 'as-row as-head').map((x) => byClass(x, 'as-cell').map((c) => textsOf(c).join('')));
const tableOf = (main: FakeNode): string[][] => byClass(main, 'as-tbl')[0] ? (function rows(n: FakeNode, out: string[][] = []): string[][] { if (n.tagName === 'tr') out.push(n.childNodes.map((c) => c.textContent)); for (const c of n.childNodes) rows(c, out); return out; })(byClass(main, 'as-tbl')[0]!) : [];

test('Orders: the corporation\'s orders are rows with the Owner Corp: <name>; the footer counts its open sell orders', async () => {
  const r = await rig();
  r.h.db.raw.prepare('UPDATE price_book SET fetched_at = ?, data_as_of = ? WHERE id = 1').run(r.h.clock.now(), r.h.clock.now());
  for (const t of r.h.db.raw.prepare('SELECT DISTINCT type_id FROM market_order').all() as { type_id: number }[]) r.h.db.raw.prepare('INSERT OR REPLACE INTO price (type_id, average, adjusted) VALUES (?, 10, 10)').run(t.type_id);
  const x = await page(r);
  x.page.show('orders'); await x.flush();
  const texts = byClass(x.main, 'as-row').map((row) => textsOf(row).join(' | '));
  assert.equal(texts.filter((t) => t.includes('Corp: Testcorp Alpha')).length, 3, texts.join('\n'));
  const foot = textsOf(byClass(x.main, 'as-foot')[0]!).join(' ');
  assert.match(foot, /Sell orders:/);
  assert.doesNotMatch(foot, /Sell orders: – /, 'the corporation\'s sell orders are counted');
  x.page.stop();
});

test('Jobs: the corporation\'s jobs are rows with the Owner Corp: <name>', async () => {
  const r = await rig();
  const x = await page(r);
  x.page.show('jobs'); await x.flush();
  const texts = byClass(x.main, 'as-row').map((row) => textsOf(row).join(' | '));
  assert.ok(texts.filter((t) => t.includes('Corp: Testcorp Alpha')).length >= 2, texts.join('\n'));
  x.page.stop();
});

test('Wallet: seven division rows named by the corporation (Division <n> without a name), the header Owner, the total row All', async () => {
  const r = await rig();
  r.h.db.raw.prepare("DELETE FROM corp_division WHERE kind = 'wallet' AND division = 3").run();
  const x = await page(r);
  x.page.show('wallet'); await x.flush();
  const rows = tableOf(x.main);
  assert.equal(rows[0]![0], 'Owner');
  assert.deepEqual(rows.filter((c) => c[0]!.startsWith('Corp: Testcorp Alpha · ')).map((c) => c[0]), [
    'Master wallet', 'Wallet 2', 'Division 3', 'Wallet 4', 'Wallet 5', 'Wallet 6', 'Wallet 7',
  ].map((d) => `Corp: Testcorp Alpha · ${d}`));
  assert.equal(rows.at(-1)![0], 'All');
  x.page.stop();
});

test('scope: a scope of characters shows no corporation row and keeps the header Character; a corporation scope shows only that corporation and no character row', async () => {
  const r = await rig();
  const chars = await page(r, { members: [READER_A], corp: null });
  chars.page.show('wallet'); await chars.flush();
  assert.equal(tableOf(chars.main)[0]![0], 'Character');
  assert.ok(tableOf(chars.main).every((c) => !c[0]!.startsWith('Corp:')));
  chars.page.stop();
  const one = await page(r, { members: [CORP_A], corp: CORP_A });
  one.page.show('wallet'); await one.flush();
  const rows = tableOf(one.main);
  assert.equal(rows.filter((c) => c[0]!.startsWith('Corp: Testcorp Alpha')).length, 7);
  assert.ok(rows.every((c) => c[0] === 'Owner' || c[0] === 'All' || c[0]!.startsWith('Corp:')), JSON.stringify(rows.map((c) => c[0])));
  one.page.stop();
  const orders = await page(r, { members: [READER_A], corp: null });
  orders.page.show('orders'); await orders.flush();
  assert.ok(byClass(orders.main, 'as-row').every((row) => !textsOf(row).join('').includes('Corp: Testcorp')));
  orders.page.stop();
});
