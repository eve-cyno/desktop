// The Corporation sub-tab of the Contracts tab. The view (sub-tab row, list, empty, foot notes), the page on the store (separate lists, scope, dedupe,
// detail with items, CSV of the active sub-tab). Board: board-business `Corporation contracts`, `Corporation contracts, none`, `Corporation contract detail`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byClass, makeDom, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { createContractsView, type ContractLine } from '../src/view/contracts.js';
import { corporationContractsOnce, createBusinessPage } from '../src/pages/business-page.js';
import { CONTRACTS_CSV_HEADER } from '../src/logic/business-csv.js';
import { S06, S33, S33_CORP } from '../src/strings.js';
import { fakeHost } from './fakes/host.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B, T0 } from './fixtures/worth.js';
import type { TimeOpts } from '../src/logic/format.js';

const T: TimeOpts = { basis: 'utc', now: T0, timeZone: 'UTC' };
const line = (o: Partial<ContractLine> = {}): ContractLine => ({
  id: 1, type: 'item_exchange', status: 'outstanding', title: null, issuer: 'X', assignee: null, price: 1, reward: 0, collateral: 0, volume: 1, issuedAt: T0 - 1000,
  expiresAt: T0 + 100000, from: null, to: null, owner: 'Dask', ownerSince: null, ...o,
});
const rowsOf = (m: FakeNode): FakeNode[] => byClass(m, 'as-grid').flatMap((g) => byClass(g, 'as-row').filter((r) => r.getAttribute('class') === 'as-row'));
const titlesOf = (m: FakeNode): string[] => rowsOf(m).map((r) => textsOf(byClass(r, 'as-cell')[2]!)[0]!);
const stabs = (m: FakeNode): FakeNode[] => byClass(byClass(m, 'as-stabs')[0]!, 'as-stab');

test('view: a model without a Corporation list draws no sub-tab row', () => {
  const { doc } = makeDom(); const main = doc.createElement('div');
  createContractsView(doc, main).render({ rows: [line()], time: T });
  assert.equal(byClass(main, 'as-stabs').length, 0);
});

test('view: Characters and Corporation sub-tabs switch the list, share the Show filter, and keep the lists apart', () => {
  const { doc } = makeDom(); const main = doc.createElement('div');
  const subs: string[] = [];
  const v = createContractsView(doc, main, { onSub: (s) => subs.push(s) });
  v.render({ rows: [line({ id: 1, title: 'mine' }), line({ id: 2, title: 'mine done', status: 'finished' })], corp: [line({ id: 9, title: 'corp one' }), line({ id: 8, title: 'corp done', status: 'finished' })], time: T });
  assert.deepEqual(stabs(main).map((b) => textsOf(b)[0]), ['Characters', 'Corporation']);
  assert.equal(byClass(main, 'as-stabs')[0]!.getAttribute('aria-label'), 'Contracts');
  assert.deepEqual(stabs(main).map((b) => b.getAttribute('aria-selected')), ['true', 'false']);
  assert.deepEqual(titlesOf(main), ['mine']);
  stabs(main)[1]!.click();
  assert.deepEqual(subs, ['corporation']);
  assert.equal(v.sub(), 'corporation');
  assert.deepEqual(stabs(main).map((b) => b.getAttribute('aria-selected')), ['false', 'true']);
  assert.deepEqual(titlesOf(main), ['corp one']);
  assert.deepEqual(v.shownLines().map((c) => c.id), [9]);
  byClass(main, 'as-seg')[0]!.childNodes[2]!.click(); // All: the filter is shared by both sub-tabs
  assert.deepEqual(titlesOf(main).sort(), ['corp done', 'corp one']);
  stabs(main)[0]!.click();
  assert.deepEqual(titlesOf(main).sort(), ['mine', 'mine done']);
  const foot = textsOf(byClass(main, 'as-foot')[0]!);
  assert.deepEqual(foot, [S33.note]);
});

// The sub-tab row names its panel; the Show bar, the list and the foot sit in it.
test('L-7: the selected sub-tab has aria-controls naming a tabpanel labelled by it, that holds the Show bar, the list and the foot; no row, no panel', () => {
  const { doc } = makeDom(); const main = doc.createElement('div');
  const v = createContractsView(doc, main);
  v.render({ rows: [line()], time: T });
  assert.equal(byClass(main, 'as-pane').length, 0, 'no sub-tab row, no sub-tab panel');
  const { doc: doc2 } = makeDom(); const main2 = doc2.createElement('div');
  const v2 = createContractsView(doc2, main2);
  v2.render({ rows: [line()], corp: [line({ id: 9 })], time: T });
  const panel = byClass(main2, 'as-pane')[0]!;
  assert.equal(panel.getAttribute('role'), 'tabpanel');
  const [chars, corp] = stabs(main2);
  assert.equal(chars!.getAttribute('aria-controls'), panel.getAttribute('id'));
  assert.equal(corp!.getAttribute('aria-controls'), null, 'only the selected tab controls the panel');
  assert.equal(panel.getAttribute('aria-labelledby'), chars!.getAttribute('id'));
  assert.ok(byClass(panel, 'as-viewbar').length === 1 && byClass(panel, 'as-grid').length === 1 && byClass(panel, 'as-foot').length === 1);
  assert.equal(byClass(panel, 'as-stabs').length, 0, 'the sub-tab row is outside its panel');
  corp!.click();
  assert.equal(byClass(main2, 'as-pane')[0], panel, 'one panel node serves both sub-tabs');
  assert.equal(corp!.getAttribute('aria-controls'), panel.getAttribute('id'));
  assert.equal(chars!.getAttribute('aria-controls'), null);
  assert.equal(panel.getAttribute('aria-labelledby'), corp!.getAttribute('id'));
  assert.equal(byClass(panel, 'as-foot').length, 1);
});

test('view: the Corporation list foot holds the corporation note (Worth does not count them) and the 30-day note; the empty text is the board\'s', () => {
  const { doc } = makeDom(); const main = doc.createElement('div');
  const v = createContractsView(doc, main);
  v.render({ rows: [line()], corp: [], time: T });
  v.setSub('corporation');
  assert.deepEqual(textsOf(byClass(main, 'as-empty')[0]!), ['No corporation contracts in the last 30 days.']);
  assert.deepEqual(textsOf(byClass(main, 'as-foot')[0]!), [
    "These contracts were issued on behalf of a corporation. They are not your characters' own contracts. Worth does not count them.",
    'ESI lists contracts of the last 30 days. Assets keeps older ones it has seen.',
  ]);
  assert.equal(S33_CORP.empty, 'No corporation contracts in the last 30 days.');
  assert.equal(byClass(main, 'as-stabs').length, 1, 'the sub-tab row stays on the empty state');
  v.setSub('characters');
  assert.equal(byClass(main, 'as-empty').length, 0);
});

test('view: arrows, Home and End move between the sub-tabs; switching closes an open panel', () => {
  const { doc } = makeDom(); const body = doc.createElement('div'); const main = doc.createElement('div'); body.appendChild(main);
  const v = createContractsView(doc, main, { onOpen: () => undefined });
  v.render({ rows: [line({ id: 1 })], corp: [line({ id: 1 })], time: T });
  byClass(byClass(main, 'as-row').filter((r) => r.getAttribute('class') === 'as-row')[0]!, 'as-cell')[0]!.fire('dblclick');
  assert.equal(v.detailId(), 1);
  byClass(main, 'as-stabs')[0]!.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.equal(v.sub(), 'corporation');
  assert.equal(v.detailId(), null);
  byClass(main, 'as-stabs')[0]!.fire('keydown', { key: 'Home', preventDefault() {} });
  assert.equal(v.sub(), 'characters');
});

test('view (review G9 L-3): a click on a sub-tab keeps the focus on the sub-tab after the relayout; the Show radios keep theirs too', () => {
  const { doc } = makeDom(); const main = doc.createElement('div');
  const v = createContractsView(doc, main);
  v.render({ rows: [line({ id: 1, title: 'mine' })], corp: [], time: T });
  stabs(main)[1]!.focus();
  stabs(main)[1]!.click(); // corporation: no rows, another layout
  assert.equal((doc as unknown as { activeElement: FakeNode | null }).activeElement, stabs(main)[1]!, 'focus on the Corporation tab');
  stabs(main)[0]!.focus();
  stabs(main)[0]!.click();
  assert.equal((doc as unknown as { activeElement: FakeNode | null }).activeElement, stabs(main)[0]!, 'focus on the Characters tab');
  const radio = byClass(main, 'as-seg')[0]!.childNodes[2]!;
  radio.focus(); radio.click(); // Show: All (the layout may change when the list empties or fills)
  assert.equal((doc as unknown as { activeElement: FakeNode | null }).activeElement, radio);
});

test('corporationContractsOnce: one row per contract id, the lowest owner id wins whatever the order', () => {
  const r = (owner: number, id: number, extra = {}) => ({ owner_char_id: owner, holder_id: owner, contract_id: id, ...extra });
  const out = corporationContractsOnce([r(CHAR_B, 7, { t: 'b' }), r(CHAR_A, 7, { t: 'a' }), r(CHAR_B, 8)]);
  assert.deepEqual(out.map((x) => [x.contract_id, x.owner_char_id]).sort(), [[7, Math.min(CHAR_A, CHAR_B)], [8, CHAR_B]]);
  assert.equal(out.find((x) => x.contract_id === 7)!.owner_char_id, Math.min(CHAR_A, CHAR_B));
});

// ---- the page on the store ----------------------------------------------------------------------------------------------------------
async function rig(scope?: { members(view: never): number[] | null }) {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  const store = await openStore(h.db);
  seedWorth(h.db, worthFixture());
  const ins = h.db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, assignee_id, for_corporation, issued_at, expires_at, price, title, items_state)
    VALUES (?1, ?1, ?2, 'item_exchange', 'outstanding', 98000001, ?3, 1, ?4, ?5, ?6, ?7, ?8)`);
  ins.run(CHAR_A, 601, CHAR_A, T0 - 1000, T0 + 86_400_000, 5_000, 'Corp hauler', 'ok'); // on both characters' lists
  ins.run(CHAR_B, 601, CHAR_B, T0 - 1000, T0 + 86_400_000, 5_000, 'Corp hauler', 'ok');
  ins.run(CHAR_B, 602, CHAR_B, T0 - 2000, T0 + 86_400_000, 6_000, 'Corp only B', 'none');
  h.db.raw.prepare("UPDATE contract SET title = 'Corp 508' WHERE contract_id = 508").run();
  h.db.raw.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton) VALUES (?1, ?1, 601, 1, 34, 12, NULL, 1, 0)').run(CHAR_A);
  const doc = makeDom().doc;
  const main = doc.createElement('div'); main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel');
  const body = doc.createElement('div'); body.appendChild(main);
  const said: string[] = []; const wanted: string[] = []; const events = new EventBus();
  const page = createBusinessPage({ host: h, store, doc, shell: { main, announcer: { polite: (t: string) => { said.push(t); } } } as never, events, ...(scope ? { scope: scope as never } : {}), wantContractItems: (o, c) => { wanted.push(`${o}:${c}`); } });
  const flush = async (): Promise<void> => { await h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  return { h, main, body, page, flush, wanted, events };
}
const csvOf = async (r: Awaited<ReturnType<typeof rig>>): Promise<string[][]> => {
  const src = r.page.exportView()!.source(false);
  assert.deepEqual(src.header, CONTRACTS_CSV_HEADER);
  const out: string[][] = [];
  for await (const w of src.windows()) for (const row of w) out.push(row.map(String));
  return out;
};
const switchTo = async (r: Awaited<ReturnType<typeof rig>>, i: number): Promise<void> => { stabs(r.main)[i]!.click(); await r.flush(); };

test('page: the Corporation sub-tab lists the for_corporation contracts once each; no personal contract is in it and no corporation one in Characters', async () => {
  const r = await rig();
  r.page.show('contracts'); await r.flush();
  const personal = titlesOf(r.main);
  assert.ok(!personal.includes('Corp 508') && !personal.includes('Corp hauler') && !personal.includes('Corp only B'), JSON.stringify(personal));
  await switchTo(r, 1);
  assert.deepEqual(titlesOf(r.main).sort(), ['Corp 508', 'Corp hauler', 'Corp only B'], '601 is on two lists and shows once');
  const csv = await csvOf(r);
  assert.equal(csv.length, 3, 'the CSV is the active sub-tab');
  assert.ok(csv.some((c) => c.includes('Corp hauler')));
  const corpOwner = (title: string): string => rowsOf(r.main).map((x) => byClass(x, 'as-cell').map((c) => textsOf(c)[0]!)).find((c) => c[2] === title)!.at(-1)!;
  assert.equal(corpOwner('Corp hauler'), 'Aster', 'the lowest owner id keeps the row');
  await switchTo(r, 0);
  assert.ok(!titlesOf(r.main).includes('Corp hauler'));
  assert.ok((await csvOf(r)).every((c) => !c.includes('Corp hauler')));
  r.page.stop();
});

test('page: the Corporation list follows the scope of the Contracts tab', async () => {
  const members = { v: [CHAR_B] as number[] | null };
  const r = await rig({ members: () => members.v });
  r.page.show('contracts'); await r.flush();
  await switchTo(r, 1);
  assert.deepEqual(titlesOf(r.main).sort(), ['Corp hauler', 'Corp only B']);
  assert.equal(rowsOf(r.main).map((x) => byClass(x, 'as-cell')[13] ? textsOf(byClass(x, 'as-cell')[13]!)[0] : '').every((o) => o === 'Corva'), true, 'only B\'s rows');
  members.v = [CHAR_A];
  r.page.dataChanged(); await r.flush();
  assert.deepEqual(titlesOf(r.main).sort(), ['Corp 508', 'Corp hauler']);
  r.page.stop();
});

test('page: Corporation, empty: the sub-tab row and the board text stay', async () => {
  const r = await rig({ members: () => [] });
  r.page.show('contracts'); await r.flush();
  await switchTo(r, 1);
  assert.deepEqual(textsOf(byClass(r.main, 'as-empty')[0]!), [S33_CORP.empty]);
  assert.equal(stabs(r.main).length, 2);
  r.page.stop();
});

test('page: opening a corporation contract reads its items as for a personal one; an unread one asks the items run', async () => {
  const r = await rig();
  r.page.show('contracts'); await r.flush();
  await switchTo(r, 1);
  const open = async (title: string): Promise<void> => {
    const row = rowsOf(r.main).find((x) => textsOf(byClass(x, 'as-cell')[2]!)[0] === title)!;
    byClass(row, 'as-cell')[0]!.fire('dblclick'); await r.flush();
  };
  await open('Corp hauler');
  const aside = r.body.childNodes.find((n) => n.getAttribute('class') === 'as-detail')!;
  assert.deepEqual(textsOf(aside).slice(0, 2), ['Back', 'Corp hauler']);
  const sections = (a: FakeNode): string[] => byClass(a, 'as-sect-h').map((h) => textsOf(h)[0]!);
  const lines = (a: FakeNode): string[] => byClass(a, 'as-sect-l').flatMap((l) => textsOf(l));
  // 601: the corporation issued it to Aster (assignee) and the read of Aster lists Tritanium as included: Aster receives it, so it is on the `You ask for` side, and `You give` is empty
  assert.deepEqual(sections(aside), ['You ask for']);
  assert.deepEqual(lines(aside).join('|'), ['Tritanium', '12'].join('|'));
  assert.deepEqual(r.wanted, []);
  // an open Corporation detail is read again from the Corporation list (601 is on no personal list): an item the run just wrote shows without a click
  r.h.db.raw.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton) VALUES (?1, ?1, 601, 2, 35, 3, NULL, 0, 0)').run(CHAR_A);
  r.events.emit({ type: 'run-end', job: { kind: 'contract_items', ownerCharId: CHAR_A } as never, result: 'ok' } as never);
  await r.flush();
  const again = r.body.childNodes.find((n) => n.getAttribute('class') === 'as-detail')!;
  assert.deepEqual(sections(again), ['You give', 'You ask for'], 'the panel was read again');
  assert.deepEqual(lines(again).join('|'), ['Pyerite', '3', 'Tritanium', '12'].join('|'));
  await open('Corp only B');
  assert.deepEqual(r.wanted, [`${CHAR_B}:602`]);
  await switchTo(r, 0);
  assert.equal(r.body.childNodes.find((n) => n.getAttribute('class') === 'as-detail'), undefined, 'switching sub-tab closes the panel');
  r.page.stop();
});

// ---- Issuer on the Corporation sub-tab is the issuing corporation (board `Corporation contracts`) --------------------------------------------
test('contractLines (corp): Issuer is the issuer corporation resolved through the names path, a dash when unresolved; the character list keeps the character', async () => {
  const { contractLines } = await import('../src/pages/business-page.js');
  const row = { owner_char_id: CHAR_A, holder_id: CHAR_A, contract_id: 9, contract_type: 'item_exchange', status: 'outstanding', issuer_id: CHAR_A, issuer_corporation_id: 98000001 };
  const o = { places: new Map(), names: new Map([[CHAR_A, 'Aster']]), clients: new Map([[98000001, 'Placeholder Freight Corp']]), since: new Map() };
  assert.equal(contractLines([row as never], o, { corporation: true })[0]!.issuer, 'Placeholder Freight Corp', 'a listed character issuing for its own corporation still shows the corporation');
  const unresolved = contractLines([row as never], { ...o, clients: new Map() }, { corporation: true })[0]!.issuer;
  assert.equal(unresolved, S06.cell.none, 'unresolved: the shared fallback');
  assert.equal(contractLines([{ ...row, issuer_corporation_id: null } as never], o, { corporation: true })[0]!.issuer, S06.cell.none);
  assert.ok(!/98000001/.test(contractLines([row as never], { ...o, clients: new Map() }, { corporation: true })[0]!.issuer));
  assert.equal(contractLines([row as never], o)[0]!.issuer, 'Aster', 'Characters sub-tab: unchanged');
});

test('page: the Corporation sub-tab shows the corporation as Issuer; the query selects issuer_corporation_id', async () => {
  const { corporationContractsPageQuery } = await import('../src/store/queries-business.js');
  assert.match(corporationContractsPageQuery([1]).sql, /\bissuer_corporation_id\b/);
  const r = await rig();
  r.h.db.raw.prepare("INSERT INTO entity_name (owner_char_id, entity_id, category, name, fetched_at) VALUES (?1, 98000001, 'corporation', 'Placeholder Freight Corp', 0)").run(CHAR_A);
  const ins = r.h.db.raw.prepare('UPDATE contract SET issuer_corporation_id = 98000001 WHERE contract_id IN (601, 602)'); ins.run();
  r.page.show('contracts'); await r.flush();
  await switchTo(r, 1);
  const issuerOf = (title: string): string => rowsOf(r.main).map((x) => byClass(x, 'as-cell').map((c) => textsOf(c)[0]!)).find((c) => c[2] === title)![3]!;
  assert.equal(issuerOf('Corp hauler'), 'Placeholder Freight Corp');
  r.page.stop();
});

test('names run: the issuer corporation id of a contract is a name candidate', async () => {
  const { ENTITY_CANDIDATES_SQL } = await import('../src/sync/entity-names-run.js');
  assert.match(ENTITY_CANDIDATES_SQL, /issuer_corporation_id/);
});

test('owner-eye 8: records of the same type (and copy flag) in a section are one line with the summed quantity; a copy stays apart', async () => {
  const r = await rig();
  const ins = r.h.db.raw.prepare('INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton) VALUES (?1, ?1, 601, ?2, ?3, ?4, ?5, 1, 0)');
  ins.run(CHAR_A, 5, 34, 5, null); // a second Tritanium record
  ins.run(CHAR_A, 6, 35, 1, -2); // a copy of Pyerite (blueprint copy flag)
  ins.run(CHAR_A, 7, 35, 2, -2);
  r.page.show('contracts'); await r.flush();
  await switchTo(r, 1);
  const row = rowsOf(r.main).find((x) => textsOf(byClass(x, 'as-cell')[2]!)[0] === 'Corp hauler')!;
  byClass(row, 'as-cell')[0]!.fire('dblclick'); await r.flush();
  const aside = r.body.childNodes.find((n) => n.getAttribute('class') === 'as-detail')!;
  const lines = byClass(aside, 'as-sect-l').flatMap((l) => textsOf(l));
  assert.equal(lines.filter((t) => t === 'Tritanium').length, 1, lines.join('|'));
  assert.ok(lines.join('|').includes('Tritanium|17'), lines.join('|'));
  r.page.stop();
});
