// Filters on the Orders, Jobs and Wallet tabs (the Items filter bar on the business views), through the page on the fake host and the real store.
// The filter runs on the page over the rows already read; a kept filter is `ui_state` `filter:<view>` with its owners in `owner_ref` `filter:live:<view>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { fakeHost } from './fakes/host.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { createBusinessPage } from '../src/pages/business-page.js';
import { BUSINESS_COLS, businessFields } from '../src/logic/business-cols.js';
import { serializeFilter } from '../src/logic/ownerref.js';
import { filterKey, liveFilterRef, liveFilterStatements } from '../src/store/ownerref.js';
import { parseDateRange, type FilterSpec } from '../src/logic/filter.js';
import { lineOwner } from '../src/logic/business-cols.js';
import { LOCAL_TABLES } from '../src/store/schema.js';
import { scanCells } from './helpers/removal-world.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B, JITA, T0, DAY, HOUR } from './fixtures/worth.js';

test('BUSINESS_COLS: the columns of each tab with their kinds (plan T6.3; Place is text on the business tabs)', () => {
  const kinds = (v: keyof typeof BUSINESS_COLS): string => BUSINESS_COLS[v].map((c) => `${c.col}:${c.kind}`).join(' ');
  assert.equal(kinds('orders'), 'item:text kind:text price:number remaining:number of:number place:text region:text issued:date expires:date owner:owner escrow:number');
  assert.equal(kinds('jobs'), 'activity:text blueprint:text product:text runs:number place:text status:text ends:date owner:owner');
  assert.equal(kinds('journal'), 'time:date character:owner type:text amount:number balance:number description:text reason:text');
  assert.equal(kinds('transactions'), 'time:date character:owner item:text quantity:number unitPrice:number total:number kind:text place:text client:text');
  assert.deepEqual(businessFields('orders').map((f) => f.label), ['Item', 'Kind', 'Price', 'Remaining', 'Of', 'Place', 'Region', 'Issued', 'Expires', 'Owner', 'Escrow']);
});

// ---- the rig ------------------------------------------------------------------------------------------------------------------------
async function rig(seed?: (h: ReturnType<typeof fakeHost>) => void, timeZone = 'UTC') {
  const scope = { members: null as number[] | null }; // the tab scope's members, changed by a test (null = All)
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone });
  const store = await openStore(h.db);
  seedWorth(h.db, worthFixture());
  const j = h.db.raw.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, amount, balance, description, reason) VALUES (?1, ?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)');
  const types = ['player_trading', 'contract_price', 'bounty_prizes', 'contract_reward', 'market_transaction', 'player_donation'];
  types.forEach((t, i) => j.run(i < 4 ? CHAR_A : CHAR_B, i + 1, T0 - i * DAY, t, (i + 1) * 500, 10_000 + i, `entry ${i}`, ''));
  const t = h.db.raw.prepare('INSERT INTO txn (owner_char_id, holder_id, division, id, at, type_id, quantity, unit_price, client_id, location_id, is_buy) VALUES (?1, ?1, 1, ?2, ?3, 34, ?4, ?5, NULL, ?6, ?7)');
  for (let i = 0; i < 4; i++) t.run(CHAR_A, i + 1, T0 - i * DAY, 10 + i, 5, JITA, i % 2);
  seed?.(h);
  const dom = makeDom();
  const shellRoot = dom.doc.createElement('div') as unknown as FakeNode;
  shellRoot.setAttribute('class', 'as');
  const main = dom.doc.createElement('div') as unknown as FakeNode;
  main.setAttribute('class', 'as-main'); main.setAttribute('role', 'tabpanel');
  shellRoot.appendChild(main);
  dom.root.appendChild(shellRoot);
  const said: string[] = [];
  const page = createBusinessPage({
    host: h, store, doc: dom.doc, shell: { main, root: shellRoot, announcer: { polite: (x: string) => { said.push(x); }, region: null } } as never, events: new EventBus(), scope: { members: () => scope.members } as never,
  });
  const flush = async (): Promise<void> => { await h.clock.advance(200); for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  return { h, store, dom, main, shellRoot, page, said, flush, scope };
}
type R = Awaited<ReturnType<typeof rig>>;
const keep = async (r: R, view: string, spec: FilterSpec): Promise<void> => {
  const s = serializeFilter(spec, liveFilterRef(view));
  await r.store.write('test.filter', liveFilterStatements(filterKey(view), view, s.json, s.refs));
};
const count = (r: R): string => (byClass(r.main, 'as-count')[0]?.textContent ?? '');
const rowCount = (r: R, label: string): number => Number(byClass(r.main, 'as-grid').find((g) => g.getAttribute('aria-label') === label)?.getAttribute('aria-rowcount') ?? 1) - 1;
const chips = (r: R): string[] => byClass(r.main, 'as-chip').map((c) => c.textContent);
const btn = (root: FakeNode, text: string): FakeNode | undefined => elements(root).find((n) => n.tagName === 'button' && n.textContent === text);
const setSel = (node: FakeNode, at: number, label: string): void => {
  const s = elements(node).filter((n) => n.tagName === 'select')[at]!;
  s.value = s.childNodes.find((o) => o.textContent === label)!.getAttribute('value')!;
  s.fire('change');
};
const inputs = (node: FakeNode): FakeNode[] => elements(node).filter((n) => n.tagName === 'input');
const text = (col: string, op: 'contains' | 'is', value: string) => ({ col, cond: { type: 'text' as const, op, value } });

// ---- one condition of each kind per tab ---------------------------------------------------------------------------------------------
test('Orders: a text, a number, a date and an owner condition; the count line reads <n> of <m> orders', async () => {
  const plain = await rig();
  plain.page.show('orders');
  await plain.flush();
  assert.equal(rowCount(plain, 'Orders'), 5);
  assert.equal(count(plain), '', 'no filter: no count');
  plain.page.stop();
  const cases: [string, FilterSpec, string][] = [
    ['text', { all: [text('kind', 'is', 'Buy')] }, '2 of 5 orders'],
    ['number', { all: [{ col: 'price', cond: { type: 'number', op: '>', value: 100 } }] }, '2 of 5 orders'],
    ['date', { all: [{ col: 'issued', cond: { type: 'date', op: 'lastDays', n: 7 } }] }, '4 of 5 orders'],
    ['owner', { all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [CHAR_B] } }] }, '0 of 5 orders'],
    ['owner A', { all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [CHAR_A] } }] }, '5 of 5 orders'],
  ];
  for (const [name, spec, want] of cases) {
    const r = await rig();
    await keep(r, 'orders', spec);
    r.page.show('orders');
    await r.flush();
    assert.equal(count(r), want, name);
    r.page.stop();
  }
});

test('Orders: the footer ignores the filter; the CSV holds the filtered rows; the chip reads Issued in the last 7 days', async () => {
  const plain = await rig();
  plain.page.show('orders');
  await plain.flush();
  const foot = textsOf(byClass(plain.main, 'as-foot')[0]!).join('|');
  plain.page.stop();
  const r = await rig();
  await keep(r, 'orders', { all: [{ col: 'issued', cond: { type: 'date', op: 'lastDays', n: 7 } }] });
  r.page.show('orders');
  await r.flush();
  assert.deepEqual(chips(r), ['Issued in the last 7 days']);
  assert.equal(textsOf(byClass(r.main, 'as-foot')[0]!).join('|'), foot);
  const src = r.page.exportView()!.source(false);
  let n = 0;
  for await (const w of src.windows()) n += w.length;
  assert.equal(n, 4);
  r.page.stop();
});

test('Jobs: text, number, date and owner conditions; Place is a text condition', async () => {
  const plain = await rig();
  plain.page.show('jobs');
  await plain.flush();
  assert.equal(rowCount(plain, 'Jobs'), 14);
  plain.page.stop();
  const cases: [string, FilterSpec, string][] = [
    ['text', { all: [text('status', 'contains', 'Ready')] }, '6 of 14 jobs'],
    ['place', { all: [text('place', 'contains', 'Jita')] }, '14 of 14 jobs'],
    ['number', { all: [{ col: 'runs', cond: { type: 'number', op: '>', value: 3 } }] }, '0 of 14 jobs'],
    ['date', { all: [{ col: 'ends', cond: { type: 'date', op: 'after', value: T0 - DAY } }] }, '14 of 14 jobs'],
    ['owner', { all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [CHAR_B] } }] }, '0 of 14 jobs'],
  ];
  for (const [name, spec, want] of cases) {
    const r = await rig();
    await keep(r, 'jobs', spec);
    r.page.show('jobs');
    await r.flush();
    assert.equal(count(r), want, name);
    r.page.stop();
  }
});

test('Wallet: the Journal and the Transactions filter apart; each has its own count noun', async () => {
  const r = await rig();
  await keep(r, 'journal', { all: [text('type', 'contains', 'Contract')] });
  await keep(r, 'transactions', { all: [text('kind', 'contains', 'Buy')] });
  r.page.show('wallet');
  await r.flush();
  assert.equal(count(r), '2 of 6 entries');
  assert.deepEqual(chips(r), ['Type contains Contract']);
  byClass(r.main, 'as-stabs')[0]!.childNodes.find((b) => textsOf(b)[0] === 'Transactions')!.click();
  await r.flush();
  assert.equal(count(r), '2 of 4 transactions');
  assert.deepEqual(chips(r), ['Kind contains Buy']);
  r.page.stop();
  // number, date and owner on the Journal
  const more: [string, FilterSpec, string][] = [
    ['number', { all: [{ col: 'amount', cond: { type: 'number', op: '≥', value: 1000 } }] }, '5 of 6 entries'],
    ['date', { all: [{ col: 'time', cond: { type: 'date', op: 'lastDays', n: 1.5 } }] }, '2 of 6 entries'],
    ['owner', { all: [{ col: 'character', cond: { type: 'owner', op: 'oneOf', ownerIds: [CHAR_A] } }] }, '4 of 6 entries'],
  ];
  for (const [name, spec, want] of more) {
    const w = await rig();
    await keep(w, 'journal', spec);
    w.page.show('wallet');
    await w.flush();
    assert.equal(count(w), want, name);
    w.page.stop();
  }
});

test('L1 Wallet: a redraw runs the filter of the open sub-tab only; the other runs when its sub-tab opens', async () => {
  const r = await rig();
  await keep(r, 'journal', { all: [text('type', 'contains', 'Contract')] });
  await keep(r, 'transactions', { all: [text('kind', 'contains', 'Buy')] });
  // a filter row reads the owner of its line through lineOwner.get: count the reads per kind of line
  const runs = { journal: 0, transactions: 0 };
  const get = lineOwner.get.bind(lineOwner);
  lineOwner.get = (k: object): number | undefined => { if ('refType' in k) runs.journal++; else if ('unitPrice' in k) runs.transactions++; return get(k); };
  try {
    r.page.show('wallet');
    await r.flush();
    assert.ok(runs.journal > 0, 'the open Journal ran');
    assert.equal(runs.transactions, 0, 'the closed Transactions did not');
    byClass(r.main, 'as-stabs')[0]!.childNodes.find((b) => textsOf(b)[0] === 'Transactions')!.click();
    await r.flush();
    assert.ok(runs.transactions > 0, 'it runs when its sub-tab opens');
    assert.equal(count(r), '2 of 4 transactions');
    assert.deepEqual(chips(r), ['Kind contains Buy']);
  } finally { lineOwner.get = get; r.page.stop(); }
});

test('date before / after on the business tabs: the typed day is out both ways, a minute value cuts at the minute (journal, UTC)', async () => {
  const stamps = ['2026-11-08T23:59:00Z', '2026-11-09T00:00:00Z', '2026-11-09T00:01:00Z', '2026-11-09T14:05:00Z', '2026-11-09T14:05:59Z', '2026-11-09T14:06:00Z', '2026-11-09T23:59:00Z', '2026-11-10T00:00:00Z'];
  const seed = (h: ReturnType<typeof fakeHost>): void => {
    const j = h.db.raw.prepare("INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, amount, balance, description, reason) VALUES (?1, ?1, 1, ?2, ?3, 'player_trading', 1, 1, ?4, '')");
    stamps.forEach((iso, i) => j.run(CHAR_A, 100 + i, Date.parse(iso), `edge ${iso.slice(11, 16)}`));
  };
  const seen = async (op: 'before' | 'after', day: string): Promise<string[]> => {
    const r = await rig(seed);
    await keep(r, 'journal', { all: [{ col: 'time', cond: { type: 'date', op, ...parseDateRange(day, 'local', 'UTC')! } }, text('description', 'contains', 'edge')] });
    r.page.show('wallet');
    await r.flush();
    const got = byClass(r.main, 'as-grid').find((g) => g.getAttribute('aria-label') === 'Journal');
    const shown = byClass(got!, 'as-row').filter((x) => !x.getAttribute('class')!.includes('as-head')).map((x) => x.textContent.match(/edge (\d\d:\d\d)/)?.[1] ?? '?');
    r.page.stop();
    return shown;
  };
  // the dates: the typed day is out both ways
  assert.equal((await seen('after', '2026-11-09')).length, 1, 'after 2026-11-09: only 2026-11-10 00:00');
  assert.equal((await seen('before', '2026-11-09')).length, 1, 'before 2026-11-09: only 2026-11-08 23:59');
  // the minutes
  assert.equal((await seen('after', '2026-11-09 14:05')).length, 3, 'after 14:05: from 14:06 (14:06, 23:59, next day 00:00)');
  assert.equal((await seen('before', '2026-11-09 14:05')).length, 3, 'before 14:05: 23:59 of the 8th, 00:00 and 00:01 of the 9th');
});

// ---- the dialog, saving, pruning, privacy ---------------------------------------------------------------------------------------------
test('Orders: + Filter opens the dialog with the date conditions and the help In local time; Apply keeps ui_state and owner_ref', async () => {
  const r = await rig();
  r.page.show('orders');
  await r.flush();
  btn(r.main, '+ Filter')!.click();
  const d = byClass(r.shellRoot, 'as-dlg')[0]!;
  setSel(d, 0, 'Issued');
  assert.deepEqual(elements(d).filter((n) => n.tagName === 'select')[1]!.childNodes.map((o) => o.textContent), ['before', 'after', 'in the last … days', 'in the last … hours']);
  setSel(d, 1, 'after');
  assert.equal(byClass(d, 'as-help')[0]!.textContent, 'In local time');
  inputs(d).find((i) => i.getAttribute('type') === 'date')!.value = '';
  btn(d, 'Apply')!.click();
  await r.flush();
  assert.equal(byClass(d, 'as-err')[0]!.textContent, 'Enter a date.');
  inputs(d).find((i) => i.getAttribute('type') === 'date')!.value = '2026-11-01';
  btn(d, 'Apply')!.click();
  await r.flush();
  assert.equal(byClass(r.shellRoot, 'as-dlg').length, 0);
  assert.deepEqual(chips(r), ['Issued after 2026-11-01']);
  const kept = JSON.parse(String(r.h.db.raw.prepare("SELECT value FROM ui_state WHERE key = 'filter:orders'").get()!.value));
  assert.equal(kept.all[0].cond.type, 'date');
  assert.equal(kept.all[0].cond.op, 'after');
  r.page.stop();
});

test('a saved filter loads only in its view; its owners are owner_ref rows and no local cell holds the character id (P3)', async () => {
  const r = await rig();
  r.page.show('orders');
  await r.flush();
  btn(r.main, '+ Filter')!.click();
  let d = byClass(r.shellRoot, 'as-dlg')[0]!;
  setSel(d, 0, 'Owner');
  (inputs(d).find((i) => i.getAttribute('type') === 'checkbox') as unknown as { checked: boolean }).checked = true;
  btn(d, 'Apply')!.click();
  await r.flush();
  btn(r.main, 'Save…')!.click();
  d = byClass(r.shellRoot, 'as-dlg')[0]!;
  inputs(d)[0]!.value = 'Mine';
  btn(d, 'Save')!.click();
  await r.flush();
  const saved = r.h.db.raw.prepare('SELECT view, name FROM saved_filter').all() as { view: string; name: string }[];
  assert.deepEqual(saved.map((s) => [s.view, s.name]), [['orders', 'Mine']]);
  const refs = r.h.db.raw.prepare("SELECT ref FROM owner_ref WHERE ref LIKE 'filter:%' ORDER BY ref").all() as { ref: string }[];
  assert.deepEqual(refs.map((x) => x.ref), ['filter:live:orders', 'filter:saved:1']);
  assert.deepEqual(scanCells(r.h, LOCAL_TABLES, { ids: new Set([CHAR_A, CHAR_B]), names: [] }), [], 'no local cell holds a character id');
  btn(r.main, 'Load')!.click();
  await r.flush();
  assert.ok(byClass(r.shellRoot, 'as-sfm')[0]!.textContent.includes('Mine'));
  btn(byClass(r.shellRoot, 'as-sfm')[0]!, 'Mine')?.click();
  await r.flush();
  r.page.show('jobs');
  await r.flush();
  btn(r.main, 'Load')!.click();
  await r.flush();
  assert.ok(byClass(r.shellRoot, 'as-sfm')[0]!.textContent.includes('No saved filters yet.'), 'the Orders filter is not offered in Jobs');
  r.page.stop();
});

test('a removed owner is pruned from the live filter, on screen and in owner_ref', async () => {
  const r = await rig();
  await keep(r, 'orders', { all: [{ col: 'owner', cond: { type: 'owner', op: 'oneOf', ownerIds: [CHAR_A, CHAR_B] } }] });
  r.page.show('orders');
  await r.flush();
  assert.equal(count(r), '5 of 5 orders');
  r.h.characters.set([{ id: CHAR_B, name: 'Corva' }]);
  r.page.refresh();
  await r.flush();
  assert.equal(count(r), '0 of 0 orders');
  const rows = r.h.db.raw.prepare("SELECT holder_id FROM owner_ref WHERE ref = 'filter:live:orders'").all() as { holder_id: number }[];
  assert.deepEqual(rows.map((x) => Number(x.holder_id)), [CHAR_B]);
  r.page.stop();
});

// ---- a narrowed scope never prunes a saved (live) filter ---------------------------------------------------------------------------------------
test('a scope narrowed to A keeps B in the owner condition of the live filter on Orders, Jobs and Wallet (spec and owner_ref); All brings B\'s rows back', async () => {
  for (const [tab, views, col] of [['orders', ['orders'], 'owner'], ['jobs', ['jobs'], 'owner'], ['wallet', ['journal', 'transactions'], 'character']] as const) {
    const r = await rig();
    const spec: FilterSpec = { all: [{ col: tab === 'wallet' ? 'character' : col, cond: { type: 'owner', op: 'oneOf', ownerIds: [CHAR_A, CHAR_B] } }] };
    for (const v of views) await keep(r, v, { all: [{ col: v === 'transactions' ? 'character' : col, cond: spec.all[0]!.cond }] });
    r.page.show(tab);
    await r.flush();
    r.scope.members = [CHAR_A];
    r.page.dataChanged();
    await r.flush();
    for (const v of views) {
      const kept = JSON.parse(String((r.h.db.raw.prepare('SELECT value FROM ui_state WHERE key = ?').get(filterKey(v)) as { value: string }).value)) as unknown;
      assert.match(JSON.stringify(kept), /oneOf|owner/, `${tab}/${v}: the filter is kept`);
      const refs = (r.h.db.raw.prepare('SELECT holder_id FROM owner_ref WHERE ref = ? ORDER BY holder_id').all(`filter:live:${v}`) as { holder_id: number }[]).map((x) => Number(x.holder_id));
      assert.deepEqual(refs, [CHAR_A, CHAR_B].sort((a, b) => a - b), `${tab}/${v}: owner_ref still names A and B under the scope of A`);
    }
    r.scope.members = null;
    r.page.dataChanged();
    await r.flush();
    for (const v of views) {
      const refs = (r.h.db.raw.prepare('SELECT holder_id FROM owner_ref WHERE ref = ? ORDER BY holder_id').all(`filter:live:${v}`) as { holder_id: number }[]).map((x) => Number(x.holder_id));
      assert.deepEqual(refs, [CHAR_A, CHAR_B].sort((a, b) => a - b), `${tab}/${v}: back on All`);
    }
    if (tab === 'orders') assert.equal(count(r), '5 of 5 orders', 'All: B\'s part of the condition still holds (A\'s five orders)');
    r.page.stop();
  }
});

// ---- the scope narrows Wallet (balances, journal, transactions, CSV) and Jobs (rows, CSV) ------------------------------------------------------
const csvRows = async (r: R): Promise<number> => { let n = 0; for await (const w of r.page.exportView()!.source(false).windows()) n += w.length; return n; };
const balanceNames = (r: R): string[] => elements(byClass(r.main, 'as-side')[0]!).filter((e) => e.tagName === 'tbody')[0]!.childNodes.map((tr) => textsOf(tr)[0]!);
const subTab = (r: R, name: string): void => { byClass(r.main, 'as-stabs')[0]!.childNodes.find((b) => textsOf(b)[0] === name)!.click(); };

test('Wallet under a scope: balances, Journal rows, Transactions rows and the CSV follow the members', async () => {
  const seen: Record<string, { bal: string[]; journal: number; journalCsv: number; txn: number; txnCsv: number }> = {};
  for (const [label, members] of [['all', null], ['A', [CHAR_A]], ['B', [CHAR_B]]] as const) {
    const r = await rig();
    r.scope.members = members ? [...members] : null;
    r.page.show('wallet');
    await r.flush();
    const bal = balanceNames(r), journal = rowCount(r, 'Journal'), journalCsv = await csvRows(r);
    subTab(r, 'Transactions');
    await r.flush();
    seen[label] = { bal, journal, journalCsv, txn: rowCount(r, 'Transactions'), txnCsv: await csvRows(r) };
    r.page.stop();
  }
  assert.deepEqual(seen.A!.bal, ['Aster']);
  assert.deepEqual(seen.B!.bal, ['Corva']);
  assert.equal(seen.A!.journal, 4); assert.equal(seen.A!.txn, 4);
  assert.equal(seen.B!.journal, 2); assert.equal(seen.B!.txn, 0);
  assert.equal(seen.all!.journal, 6);
  assert.equal(seen.A!.journalCsv, 4, 'the Journal CSV follows the scope'); assert.equal(seen.B!.journalCsv, 2);
  assert.equal(seen.A!.txnCsv, 4, 'the Transactions CSV follows the scope'); assert.equal(seen.B!.txnCsv, 0);
});

test('Jobs under a scope: rows and the CSV follow the members (every job is A\'s)', async () => {
  const out: Record<string, [number, number]> = {};
  for (const [label, members] of [['A', [CHAR_A]], ['B', [CHAR_B]]] as const) {
    const r = await rig();
    r.scope.members = [...members];
    r.page.show('jobs');
    await r.flush();
    out[label] = [rowCount(r, 'Jobs'), r.page.exportView() ? await csvRows(r) : 0];
    r.page.stop();
  }
  assert.deepEqual(out.A, [14, 14]);
  assert.deepEqual(out.B, [0, 0]);
});

// ---- a stored `after` date (no `to`) from an earlier version, on a DST day, reads like the filter made today, through the page -----------------
test('a stored `after 2026-09-27` without `to`, local basis in Auckland (a 23 h day): the rows from 00:00 local on 09-28 show, the typed day stays out', async () => {
  const seed = (h: ReturnType<typeof fakeHost>): void => {
    const ins = h.db.raw.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, amount, balance, description, reason) VALUES (?1, ?1, 1, ?2, ?3, ?4, 1, 1, ?5, ?5)');
    ins.run(CHAR_A, 100, Date.UTC(2026, 8, 27, 11, 30), 'player_trading', 'first half hour of 09-28 local'); // 00:30 on 2026-09-28 in Auckland (UTC+13)
    ins.run(CHAR_A, 101, Date.UTC(2026, 8, 27, 10, 30), 'player_trading', 'last hour of 09-27 local');
  };
  const run = async (stored: boolean): Promise<string> => {
    const r = await rig(seed, 'Pacific/Auckland');
    const fresh = parseDateRange('2026-09-27', 'local', 'Pacific/Auckland')!;
    await keep(r, 'journal', { all: [{ col: 'time', cond: { type: 'date', op: 'after', ...(stored ? { value: fresh.value } : fresh) } }] });
    r.page.show('wallet');
    await r.flush();
    const c = count(r);
    r.page.stop();
    return c;
  };
  const made = await run(false), legacy = await run(true);
  assert.equal(made, '1 of 8 entries');
  assert.equal(legacy, made, 'the stored spec matches the same rows as the filter made today');
});

// ---- right after a scope change nothing exports the old scope's lines --------------------------------------------------------------------------
test('a scope change on the open tab: Export and Ctrl+C give nothing until the read of the new scope is drawn, then the new scope\'s lines', async () => {
  const r = await rig();
  r.page.show('wallet');
  await r.flush();
  assert.equal(await csvRows(r), 6);
  r.scope.members = [CHAR_B];
  r.page.dataChanged();
  assert.equal(r.page.exportView(), null, 'the lines on screen are the old scope\'s');
  await r.flush();
  assert.equal(await csvRows(r), 2, 'the Journal CSV of B');
  r.page.stop();
});

// ---- the polite region follows the count after a scope change --------------------------------------------------------------------------
test('owner-eye 12: a scope change that moves the count of an active filter is announced; the same count is not repeated, no filter says nothing', async () => {
  const r = await rig();
  await keep(r, 'orders', { all: [{ col: 'price', cond: { type: 'number', op: '>', value: 0 } }] });
  r.page.show('orders');
  await r.flush();
  const before = r.said.length;
  const wide = count(r);
  r.scope.members = [CHAR_B]; // B has no orders: 0 of 0
  r.page.dataChanged();
  await r.flush();
  const narrow = count(r);
  assert.notEqual(narrow, wide, 'the scope moved the count');
  assert.equal(r.said.at(-1), narrow, `announced: ${r.said.join('|')}`);
  const n = r.said.length;
  assert.ok(n > before);
  r.page.dataChanged();
  await r.flush();
  assert.equal(r.said.length, n, 'the same scope and count: nothing new');
  r.page.stop();
});

// The 60 s tick redraws the tab; the filter bar keeps the focus on the control that had it.
test('M-6: the minute redraw leaves the focus on + Filter, on Load and on a chip', async () => {
  const r = await rig();
  await keep(r, 'orders', { all: [{ col: 'kind', cond: { type: 'text', op: 'is', value: 'Buy' } }] });
  r.page.show('orders');
  await r.flush();
  const doc = r.dom.doc as unknown as { activeElement: FakeNode | null };
  for (const label of ['+ Filter', 'Load', 'Kind is Buy']) {
    const node = label === 'Kind is Buy' ? byClass(r.main, 'as-chip')[0]! : btn(r.main, label)!;
    assert.ok(node, label);
    node.focus();
    const text = node.textContent;
    await r.h.clock.advance(61_000);
    for (let i = 0; i < 40; i++) await new Promise((x) => setImmediate(x));
    assert.ok(doc.activeElement, `${label}: the focus is not dropped`);
    assert.equal(doc.activeElement!.textContent, text, `${label}: the same control has it`);
  }
  r.page.stop();
});

// Leaving the tab closes the filter dialogs; no dialog stays over the next tab, and the shell gate is free.
test('FL-2 M-2: hide() closes an open filter dialog and the page then reports none open', async () => {
  const r = await rig();
  r.page.show('orders');
  await r.flush();
  btn(r.main, '+ Filter')!.click();
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 1, 'the entry dialog is open');
  assert.equal(r.page.isDialogOpen(), true);
  r.page.hide();
  assert.equal(byClass(r.dom.root, 'as-scrim').length, 0, 'the tab change closed it');
  assert.equal(r.page.isDialogOpen(), false, 'the gate is free');
  assert.equal(r.page.closeDialog(), false);
  r.page.stop();
});
