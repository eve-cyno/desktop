// More small display fixes: one test per item.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContractsView, cellsOf, type ContractLine } from '../src/view/contracts.js';
import { createFirstSync } from '../src/view/firstrun.js';
import { estimateText } from '../src/logic/estimate.js';
import { retrySentence, type StatusInput, type StatusRow } from '../src/logic/statusline.js';
import { coverageNotes } from '../src/logic/coverage.js';
import { S03 } from '../src/strings.js';
import { NOW } from './fixtures/worth-min.js';
import { makeDom } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { textsOf } from './helpers/boards.js';
import type { FirstSyncView } from '../src/logic/firstsync.js';
import type { TimeOpts } from '../src/logic/format.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const T: TimeOpts = { basis: 'utc', now: NOW, timeZone: 'UTC' };
const line = (o: Partial<ContractLine> = {}): ContractLine => ({
  id: 1, type: 'item_exchange', status: 'outstanding', title: null, issuer: 'X', assignee: null, price: 1, reward: 0, collateral: 0, volume: 1, issuedAt: NOW - 1000,
  expiresAt: NOW - 1, from: null, to: null, owner: 'Dask', ownerSince: null, ...o,
});

test('1: the Contracts tab lists an expired outstanding contract under Outstanding with the line about deleting it in the game', () => {
  const { doc } = makeDom();
  const main = doc.createElement('div');
  const v = createContractsView(doc, main);
  v.render({ rows: [line({ id: 1 }), line({ id: 2, expiresAt: NOW + 5_000 })], time: T });
  assert.equal(v.filter(), 'outstanding');
  assert.deepEqual(v.shownLines().map((c) => c.id).sort(), [1, 2]);
  assert.ok(textsOf(main).includes('Delete an expired contract in the game to get its items back.'), JSON.stringify(textsOf(main)));
  const m2 = doc.createElement('div');
  const v2 = createContractsView(doc, m2);
  v2.render({ rows: [line({ expiresAt: NOW + 5_000 })], time: T });
  assert.ok(!textsOf(m2).includes('Delete an expired contract in the game to get its items back.'));
});

test('1: the Worth note says an expired contract still holds its items', () => {
  const notes = coverageNotes({ copies: 0, contractsOn: true, syncedCharacters: 1, totalCharacters: 1 });
  assert.deepEqual(notes, ['Contracts count their items where known, otherwise their asking price. The items of a contract are unknown until they have been read, or when the game no longer lists them; an auction then counts its buyout, or its price when it has none. Only your own outstanding item exchanges and auctions count: contracts assigned to you and contracts in progress do not. Expired contracts still hold their items until you delete them in the game. Contracts issued on behalf of a corporation do not count.']);
});

const row = (o: Partial<StatusRow>): StatusRow => ({ ownerCharId: 1, kind: 'assets', subjectId: 1, state: 'error', nextDueAt: Date.parse('2026-11-02T15:07:00Z'), lastOkAt: null, lastTryAt: null, errorCode: '503', errorNote: null, ...o });
const input = (rows: StatusRow[], o: Partial<StatusInput> = {}): StatusInput => ({
  rows, price: null, names: new Map([[1, 'A']]), now: Date.parse('2026-11-02T14:40:00Z'), basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null, ...o,
});

test('2: retrySentence is the earliest retry time of a failed assets row, in the status-line format; null with none', () => {
  assert.equal(retrySentence(input([row({})])), '15:07');
  assert.equal(retrySentence(input([row({}), row({ ownerCharId: 2, nextDueAt: Date.parse('2026-11-02T14:55:00Z') })])), '14:55');
  assert.equal(retrySentence(input([row({})], { basis: 'utc' })), '15:07 UTC');
  assert.equal(retrySentence(input([row({ state: 'ok' })])), null);
  assert.equal(retrySentence(input([])), null);
});

const est = { timedPages: 5, ready: true, remainingPages: 0, msPerPage: 1000, remainingMs: 0 };
test('2: the stalled-with-trouble estimate names the retry time, and falls back to the old wording without one', () => {
  assert.equal(estimateText(est, false, true, { stopped: false, retryAt: '15:07' }), 'ESI had trouble. EVE-Cyno tries again at 15:07, or press Try again.');
  assert.equal(estimateText(est, false, true, { stopped: false }), S03.estimateTrouble);
  assert.equal(estimateText(est, false, true, { stopped: false, retryAt: null }), 'ESI had trouble. EVE-Cyno tries again by itself, or press Try again.');
});

test('2: the first-sync card shows the retry time it is given', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {}, onRetry() {} });
  const blank = { names: null, places: null, business: { done: 0, total: 6 }, problems: [], done: false, settled: false };
  const v = { chars: [{ charId: 7, assets: { kind: 'error', code: '500', note: null }, ...blank }], prices: 'done', doneCount: 0, total: 1, canOpen: false, over: false, estimate: est } as unknown as FirstSyncView;
  ui.render(v, new Map([[7, 'Aster']]), '15:07');
  assert.ok(textsOf(ui.root).includes('ESI had trouble. EVE-Cyno tries again at 15:07, or press Try again.'), JSON.stringify(textsOf(ui.root)));
  ui.render(v, new Map([[7, 'Aster']]));
  assert.ok(textsOf(ui.root).includes('ESI had trouble. EVE-Cyno tries again by itself, or press Try again.'));
});

test('3: below 900 px the export result line sits in its own row of the status block, in the base CSS of every board and in static/style.css', () => {
  const rule = '@media (max-width:899px){.as-sline[data-x="overlay"]{position:static;padding-left:0}}';
  const squash = (s: string): string => s.replace(/\s+/g, '');
  assert.ok(squash(readFileSync(join(root, 'static', 'style.css'), 'utf8')).includes(squash(rule)), 'static/style.css');
  for (const n of ['shell', 'first-run', 'list', 'large', 'tree', 'sync', 'filters', 'scope', 'worth', 'business', 'data', 'history']) {
    assert.ok(squash(readFileSync(join(root, 'design', `board-${n}-2026-11-03.html`), 'utf8')).includes(squash(rule)), n);
  }
  assert.match(readFileSync(join(root, 'design', 'board-data-2026-11-03.html'), 'utf8'), /below 900 px[^<]*own row/i, 'the data board says it');
});

test('B1: an auction with a buyout shows the buyout in Price and both figures in the title; other contracts show their price', () => {
  const a = cellsOf(line({ type: 'auction', price: 705_000_000, buyout: 1_343_000_000 }), T)[5]!;
  assert.equal(a.text, '1.3 B');
  assert.match(a.title ?? '', /Buyout 1,343,000,000 ISK/);
  assert.match(a.title ?? '', /starting bid 705,000,000 ISK/);
  const z = cellsOf(line({ type: 'auction', price: 705_000_000, buyout: 0 }), T)[5]!;
  assert.equal(z.title, '705,000,000 ISK');
  assert.equal(cellsOf(line({ price: 5_000_000, buyout: 9_000_000 }), T)[5]!.title, '5,000,000 ISK', 'only an auction shows a buyout');
});

test('B1: the contract lines carry the buyout column', async () => {
  const { contractLines } = await import('../src/pages/business-page.js');
  const { contractsPageQuery } = await import('../src/store/queries-business.js');
  assert.match(contractsPageQuery([1]).sql, /\bbuyout\b/);
  const row = { owner_char_id: 1, holder_id: 1, contract_id: 9, contract_type: 'auction', status: 'outstanding', issuer_id: 1, price: 5, buyout: 50 };
  const l = contractLines([row as never], { places: new Map(), names: new Map(), clients: new Map(), since: new Map() });
  assert.equal(l[0]!.buyout, 50);
});

test('round 8b: a finished auction shows its ESI price (the starting bid) with a hint that it is not the sale price; a finished item exchange has a plain fixed price', () => {
  const fin = cellsOf(line({ type: 'auction', status: 'finished', price: 705_000_000, buyout: 1_343_000_000 }), T)[5]!;
  assert.equal(fin.text, '705.0 M');
  assert.equal(fin.title, '705,000,000 ISK · Starting bid, not the sale price');
  assert.equal(cellsOf(line({ status: 'finished', price: 5_000_000 }), T)[5]!.title, '5,000,000 ISK', 'a fixed price: no hint');
  assert.equal(cellsOf(line({ type: 'auction', status: 'finished', price: 0 }), T)[5]!.title, '0 ISK', 'no figure, no hint');
  assert.equal(cellsOf(line({ type: 'courier', status: 'finished', price: 0 }), T)[5]!.title, '0 ISK', 'a courier has no asking price');
  assert.equal(cellsOf(line({ type: 'auction', price: 7, buyout: 90 }), T)[5]!.text, '90');
});

test('round 8b: shownPrice lives in logic/contract-price and the view and the CSV share it', async () => {
  const m = await import('../src/logic/contract-price.js');
  assert.equal(m.shownPrice({ type: 'auction', status: 'outstanding', price: 7, buyout: 90 }), 90);
  assert.equal(m.shownPrice({ type: 'auction', status: 'finished', price: 7, buyout: 90 }), 7);
  assert.equal(m.shownPrice({ type: 'auction', status: 'outstanding', price: 7, buyout: 0 }), 7);
});

test('round 8: the Contracts CSV writes the figure the tab shows', async () => {
  const { contractsCsvRow, CONTRACTS_CSV_HEADER } = await import('../src/logic/business-csv.js');
  const i = CONTRACTS_CSV_HEADER.indexOf('price');
  assert.equal(contractsCsvRow(line({ type: 'auction', price: 7, buyout: 90 }))[i], 90);
  assert.equal(contractsCsvRow(line({ type: 'auction', status: 'finished', price: 7, buyout: 90 }))[i], 7);
  assert.equal(contractsCsvRow(line({ price: 7, buyout: 90 }))[i], 7);
});
