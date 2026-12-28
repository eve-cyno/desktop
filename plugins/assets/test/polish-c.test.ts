// Small display fixes: one test per finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellsOf as contractCells, contractColumns, isOutstanding, type ContractLine } from '../src/view/contracts.js';
import { computeWorth, contractRowOf } from '../src/logic/worth.js';
import { NOW, contract, holder, prices } from './fixtures/worth-min.js';
import { cellsOf as jobCells, JOB_COLUMNS } from '../src/view/jobs.js';
import { BLUEPRINT_COLUMNS } from '../src/view/blueprints.js';
import { STOCK_COLUMNS } from '../src/view/stockpiles.js';
import { historyColumns } from '../src/view/history.js';
import { COLUMNS, minWidthOf } from '../src/view/grid.js';
import { journalColumns, txnColumns } from '../src/view/wallet.js';
import { orderColumns } from '../src/view/orders.js';
import { createTable, type TCol } from '../src/view/table.js';
import { makeDom } from './fakes/dom.js';
import type { TimeOpts } from '../src/logic/format.js';

const T: TimeOpts = { basis: 'utc', now: NOW, timeZone: 'UTC' };
const line = (o: Partial<ContractLine> = {}): ContractLine => ({
  id: 1, type: 'courier', status: 'in_progress', title: null, issuer: 'X', assignee: null, price: 1, reward: 0, collateral: 0, volume: 1, issuedAt: NOW - 1000,
  expiresAt: NOW - 1, from: null, to: null, owner: 'Dask', ownerSince: null, ...o,
});

test('1: only an outstanding contract past its expiry reads Expired (still listed as outstanding); an in-progress one reads In progress', () => {
  const c = line();
  assert.equal(contractCells(c, T)[1]!.text, 'In progress');
  assert.equal(isOutstanding(c, NOW), true);
  assert.equal(isOutstanding(line({ status: 'outstanding' }), NOW), true);
  assert.equal(contractCells(line({ status: 'outstanding' }), T)[1]!.text, 'Expired');
});

test('2: Worth still values an outstanding contract past its expiry (the issuer keeps the items in the contract until deleting it)', () => {
  const live = contract(701, { price: 1_000, expiresAt: NOW + 1 });
  const dead = contract(702, { price: 5_000, expiresAt: NOW });
  const open = contract(703, { price: 20, expiresAt: null });
  const r = computeWorth(holder({ contracts: [live, dead, open] }), prices());
  assert.equal(r.lines.contracts, 6_020);
  assert.deepEqual(r.contractIds, [701, 702, 703]);
});

test('2: contractRowOf carries expires_at', () => {
  const c = contractRowOf({ contract_id: 1, contract_type: 'item_exchange', status: 'outstanding', issuer_id: 1, price: 1, buyout: null, issued_at: 5, expires_at: 99 });
  assert.equal(c!.expiresAt, 99);
  assert.equal(contractRowOf({ contract_id: 1, contract_type: 'item_exchange', status: 'outstanding', issuer_id: 1, price: 1, buyout: null, issued_at: 5 })!.expiresAt, null);
});

test('8: Jobs product and place carry their full text as the title; the Transactions Item column keeps room for a long name', () => {
  const { doc } = makeDom();
  const LONG = 'Heavy Assault Missile Launcher II Blueprint';
  const j = { id: 1, activity: 'Manufacturing', blueprint: LONG, product: LONG, runs: 1, place: LONG, status: 'active', startedAt: NOW - 1, endsAt: NOW + 1, completedAt: null, owner: 'Dask', ownerSince: null } as never;
  const cells = jobCells(doc as never, j, T);
  assert.equal(cells[1]!.title, LONG);
  assert.equal(cells[2]!.title, LONG);
  assert.equal(cells[4]!.title, LONG);
  const px = (t: string): number => Number(/(\d+)px/.exec(t)![1]);
  assert.ok(px(txnColumns(T).find((c) => c.id === 'item')!.track) >= 132, 'Item fits about 13 characters before it clips');
});

test('R5-M3: an in-progress contract never reads expired in the Expires column', () => {
  const c = line({ expiresAt: NOW - 1 });
  assert.equal(contractCells(c, T)[10]!.text, '–');
  assert.equal(contractCells(line({ status: 'outstanding', expiresAt: NOW - 1 }), T)[10]!.text, 'expired', 'an outstanding one still reads expired');
});

test('R5-M1: the Jobs Activity cell carries its full text as the title', () => {
  const cells = jobCells(makeDom().doc, { id: 1, activity: 'Researching Time Efficiency', blueprint: 'B', product: null, runs: 1, place: 'P', status: 'active', endAt: NOW + 10, completedAt: null, owner: 'Dask', ownerSince: null } as never, T);
  assert.equal(cells[0]!.title, 'Researching Time Efficiency');
});

test('R5-M2: the Transactions Place and Client tracks keep a floor', () => {
  const px = (t: string): number => Number(/minmax\((\d+)px/.exec(t)?.[1] ?? 0);
  const cols = txnColumns(T);
  assert.ok(px(cols.find((c) => c.id === 'place')!.track) >= 110, 'place');
  assert.ok(px(cols.find((c) => c.id === 'client')!.track) >= 88, 'client');
  assert.ok(px(cols.find((c) => c.id === 'item')!.track) >= 132, 'item stays');
});

test('R5-M2 (contracts): Title, From, To, Issuer and Assignee keep a floor at 1280 px', () => {
  const px = (t: string): number => Number(/^(?:minmax\()?(\d+)px/.exec(t)?.[1] ?? 0);
  const cols = contractColumns(T);
  const floor = (id: string): number => px(cols.find((c) => c.id === id)!.track);
  for (const id of ['title', 'from', 'to']) assert.ok(floor(id) >= 126, id);
  for (const id of ['issuer', 'assignee']) assert.ok(floor(id) >= 98, id);
  // The minimum width is the floors plus 14 columns' gaps (13 x 12) and the row's padding (24): the table scrolls sideways below it.
  const gaps = 13 * 12 + 24;
  assert.equal(minWidthOf(cols), cols.reduce((n, c) => n + px(c.track), 0) + gaps);
});

test('Orders at 1280 px and the Journal at the default window (1228 px) fit the page beside a scrollbar', () => {
  const orders = orderColumns(T, false, true), closed = orderColumns(T, true, true), journal = journalColumns(T);
  assert.ok(minWidthOf(orders) <= 1142 - 15, `orders ${minWidthOf(orders)}`);
  assert.ok(minWidthOf(closed) <= 1142 - 15, `closed ${minWidthOf(closed)}`);
  // The main window at its default size gives a page of 1228 px, 52 px less.
  assert.ok(minWidthOf(journal) <= 842 - 52 - 15, `journal ${minWidthOf(journal)}`);
});

test('one rule for every table: each column has a floor that holds its heading with the sort mark, and the table scrolls sideways below the sum of the floors', () => {
  const floor = (t: string): number => Number(/^(?:minmax\()?(\d+)px/.exec(t)?.[1] ?? 0);
  const L: TimeOpts = { ...T, basis: 'local' };
  const tables: Record<string, readonly { label: string; track: string }[]> = {
    orders: orderColumns(T, false, true), closed: orderColumns(T, true, true), journal: journalColumns(T), txns: txnColumns(T), contracts: contractColumns(T), history: historyColumns(T),
    stockpiles: STOCK_COLUMNS, jobs: JOB_COLUMNS, blueprints: BLUEPRINT_COLUMNS, items: Object.values(COLUMNS),
  };
  // 7.5 px a letter and 16 px for the sort mark, as the page draws a heading (measured: Kind 46, Region 61, Remaining 83).
  for (const [name, cols] of Object.entries(tables)) for (const c of cols) assert.ok(floor(c.track) >= Math.floor(c.label.length * 7.5) + 16, `${name} ${c.label}: ${c.track}`);
  // An amount is at most as long as `-999.9 B` (58 px).
  for (const c of historyColumns(T)) assert.ok(floor(c.track) >= 64, c.label);
  const { doc } = makeDom(), minw = (r: { getAttribute(n: string): string | null }): string | undefined => /--as-minw:(\d+)px/.exec(r.getAttribute('style') ?? '')?.[1];
  const table = createTable(doc, { onSort() {} }, { label: 'x', columns: JOB_COLUMNS });
  assert.equal(table.root.getAttribute('class'), 'as-grid as-hs');
  assert.equal(minw(table.root), String(minWidthOf(JOB_COLUMNS)));
  const next: TCol[] = historyColumns(L);
  table.setColumns(next);
  assert.equal(minw(table.root), String(minWidthOf(next)), 'follows the columns');
});

test('the narrow layout has the same tracks in the head and in every row: one per kept column, none sized by its content', () => {
  const { doc } = makeDom();
  const narrow = (columns: readonly TCol[]): string | undefined => /--as-cols-n:([^;]*)/.exec(createTable(doc, { onSort() {} }, { label: 'x', columns }).root.getAttribute('style') ?? '')?.[1];
  const L: TimeOpts = { ...T, basis: 'local' };
  assert.equal(narrow(historyColumns(L)), '150px minmax(0,1fr) 72px');
  assert.equal(narrow(JOB_COLUMNS), 'minmax(0,1.4fr) minmax(0,1.4fr) 108px');
  assert.equal(narrow(STOCK_COLUMNS), 'minmax(0,2fr) 104px 96px');
  assert.equal(narrow(journalColumns(L)), 'minmax(0,1fr) 92px', 'no free column: the first takes the room');
  assert.equal(narrow(txnColumns(L)), '96px minmax(0,1.3fr) 84px');
  assert.equal(narrow(orderColumns(L, false, false)), 'minmax(0,2fr) 48px 72px', 'Orders before the market is read');
});

test('Contracts: Issued (UTC) holds its heading with the sort mark', () => {
  assert.equal(contractColumns(T).find((c) => c.label === 'Issued (UTC)')!.track, orderColumns(T, false, true).find((c) => c.label === 'Issued (UTC)')!.track);
});
