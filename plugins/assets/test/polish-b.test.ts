// Polish: expired contracts, a way to read every clipped cell, one meaning per word, told-apart unknown structures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellsOf as contractCells, contractColumns, isOutstanding, type ContractLine } from '../src/view/contracts.js';
import { cellsOf as orderCells, orderColumns, type OrderLine } from '../src/view/orders.js';
import { journalCells, txnCells, journalColumns, txnColumns } from '../src/view/wallet.js';
import { classifyRoot } from '../src/logic/places.js';
import { S23, S33 } from '../src/strings.js';
import type { TimeOpts } from '../src/logic/format.js';

const NOW = Date.parse('2026-11-02T13:20:00Z');
const T: TimeOpts = { basis: 'utc', now: NOW, timeZone: 'UTC' };
const LONG = 'A very long name that no column can show whole';
const contract = (o: Partial<ContractLine> = {}): ContractLine => ({
  id: 1, type: 'item_exchange', status: 'outstanding', title: LONG, issuer: LONG, assignee: LONG, price: 1, reward: 0, collateral: 0, volume: 1, issuedAt: NOW - 1000,
  expiresAt: NOW + 100000, from: LONG, to: LONG, owner: 'Dask', ownerSince: null, ...o,
});
const px = (track: string): number => { const m = /^(?:minmax\((\d+)px|(\d+)px)/.exec(track); return m ? Number(m[1] ?? m[2]) : 0; };

test('item 6: an outstanding contract past its expiry reads Expired and stays under Outstanding (its items stay with the contract until the issuer deletes it)', () => {
  const c = contract({ expiresAt: NOW - 1 });
  assert.equal(contractCells(c, T)[1]!.text, 'Expired');
  assert.equal(isOutstanding(c, NOW), true);
  assert.equal(isOutstanding(contract(), NOW), true);
  assert.equal(contractCells(contract(), T)[1]!.text, 'Outstanding');
  assert.equal(contractCells(contract({ status: 'finished', expiresAt: NOW - 1 }), T)[1]!.text, 'Finished', 'only an open contract becomes Expired');
});

test('item 7: every text cell that can be clipped carries its full text as a title', () => {
  const cc = contractCells(contract(), T);
  for (const i of [2, 3, 4, 11, 12]) assert.equal(cc[i]!.title, LONG, `contracts column ${i}`);
  const o: OrderLine = { id: 1, item: LONG, buy: false, price: 1, remain: 1, total: 1, place: LONG, region: LONG, issuedAt: NOW, expiresAt: null, owner: 'Dask', state: 'open', ownerSince: null, escrow: null };
  const oc = orderCells(o, T);
  for (const i of [0, 5, 6]) assert.equal(oc[i]!.title, LONG, `orders column ${i}`);
  const jc = journalCells({ id: 1, owner: LONG, at: NOW, refType: 'market_transaction', amount: 1, balance: 1, description: LONG, reason: LONG }, T);
  assert.equal(jc[2]!.title, 'Market transaction');
  for (const i of [1, 5, 6]) assert.equal(jc[i]!.title, LONG, `journal column ${i}`);
  const tc = txnCells({ id: 1, owner: LONG, at: NOW, item: LONG, quantity: 1, unitPrice: 1, buy: true, place: LONG, client: LONG }, T);
  for (const i of [1, 2, 7, 8]) assert.equal(tc[i]!.title, LONG, `transactions column ${i}`);
});

test('item 7: the columns that clipped at 1280 px keep a floor wide enough for their text', () => {
  const j = journalColumns(T), t = txnColumns(T);
  assert.ok(px(j.find((c) => c.id === 'character')!.track) >= 99, 'journal CHARACTER header, 83 px with the sort mark');
  assert.ok(px(t.find((c) => c.id === 'character')!.track) >= 104, 'transactions CHARACTER header');
  assert.ok(px(j.find((c) => c.id === 'type')!.track) >= 136, 'wallet Type');
  assert.ok(px(orderColumns(T).find((c) => c.id === 'item')!.track) >= 150, 'orders Item');
  assert.ok(px(contractColumns(T).find((c) => c.id === 'assignee')!.track) >= 68);
});

test('item 8: Worth names its count column apart from the Items tab, with a tooltip', () => {
  assert.notEqual(S23.columns.items, 'Items');
  assert.match(S23.columnTips.items, /Items tab/);
  assert.match(S23.columnTips.items, /sell orders/);
});

test('item 13: two unreachable structures in one system read differently, the same id reads the same, no full id leaks', () => {
  const ctx = (ids: number[]) => ({
    stations: new Map(), systems: new Set<number>(), placeNames: new Map(), systemName: (id: number) => (id === 30000142 ? 'Jita' : undefined),
    structures: new Map(ids.map((i) => [i, { state: 'forbidden' as const, name: null, systemId: 30000142 }])),
  });
  const a = 1039999993111, b = 1039999994222;
  const c = ctx([a, b]);
  const la = classifyRoot({ id: a, rootType: 'other' }, c).label, lb = classifyRoot({ id: b, rootType: 'other' }, c).label;
  assert.equal(la, 'Unknown structure · Jita · #3111');
  assert.equal(lb, 'Unknown structure · Jita · #4222');
  assert.equal(classifyRoot({ id: a, rootType: 'other' }, ctx([a])).label, la, 'stable across views');
  assert.ok(!la.includes(String(a)) && !la.includes('1039999'));
  assert.equal(classifyRoot({ id: a, rootType: 'other' }, { ...ctx([a]), structures: new Map([[a, { state: 'forbidden' as const, name: null, systemId: null }]]) }).label, 'Unknown structure · #3111');
});
