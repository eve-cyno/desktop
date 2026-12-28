// The Worth tab (S23) and the price states (S24) on the fake DOM against the frames of board-worth. The view is fed with the numbers and texts
// read back from the frame (a total from its full-figure title, line values from their text, rows from their cells), then its tree is compared with the frame's
// `.as-worth`: tag, classes (board-only `bd-*` dropped), ids, roles and aria-* with their values, nesting, and every text.
//
// Board facts the comparison has to allow for:
//  - Frame 0 wires the breakdown tabs with ids (`w1-bt-*`, `w1-bp`, aria-controls, aria-labelledby); frames 1-3 draw the panel with `aria-label` and no ids, and
//    without the legend. The view follows frame 0 (the tab pattern needs the ids); frames 1-3 are compared after the view's ids and the legend are taken off.
//  - Frames 6-8 of S24 are the Items grid; their value cells are compared as `priceValue` output and by their accessible names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frameByCaption, loadBoard, framesOf, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, classSet, type BNode, type Frame } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createWorthView, BY_KEYS, LINE_KEYS, type WorthModel, type WorthLegend } from '../src/view/worth.js';
import { priceValue } from '../src/view/price-mark.js';
import { fmtTime, bothBases } from '../src/logic/format.js';
import { S06, S12, S23, S24 } from '../src/strings.js';
import { parseMessage, MAX_WORTH_ROWS } from '../src/worker/protocol.js';
import type { LineKey } from '../src/logic/worth.js';
import type { WorthBy, WorthRow, WorthMsg, WorkerMsg, WorthResultMsg } from '../src/worker/protocol.js';
import { createWorthPage, readWorthInputs, readLegendInputs, legendTexts, normalizeWorthPrefs, worthModel, defaultWorthPrefs, REFRESH_DEBOUNCE_MS, LINES_KEY, BY_KEY, type WorthFeed } from '../src/pages/worth-page.js';
import type { HolderInfo } from '../src/pages/list-feed.js';
import { fakeHost } from './fakes/host.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B, JITA, T0, BOOK_FETCHED_AT, TYPE } from './fixtures/worth.js';

const board = loadBoard('worth');
const s23 = framesOf(board, 'S23');
const s24 = framesOf(board, 'S24');
const worthOf = (f: Frame): BNode => findAll(f.root, 'as-worth')[0]!;
const rawText = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(rawText).join(''));
const kid = (n: BNode, cls: string): BNode | undefined => findAll(n, cls)[0];
const num = (s: string): number => Number(s.replace(/[^\d.]/g, ''));
/** `398.1 B` -> 398.1e9, `125.4 M` -> 125.4e6, `1.2 k` -> 1200, `412.3 B ISK` the same. */
const UNIT: Record<string, number> = { k: 1e3, M: 1e6, B: 1e9 };
const iskOf = (t: string): number => { const m = /^([\d,.]+)(?: ([kMB]))?/.exec(t.trim())!; return num(m[1]!) * (UNIT[m[2] ?? ''] ?? 1); };

const dash = (n: BNode): boolean => rawText(n).trim() === S06.cell.none;
// ---- the board frame as a model -------------------------------------------------------------------------------------------------
const LEGEND: WorthLegend = { fresh: S24.fresh('12 min'), stale: S24.stale('07:20', 6), custom: S24.custom('2 Nov 14:20') };
function modelOf(w: BNode): WorthModel {
  const btns = findAll(w, 'as-lines')[0]?.kids.filter((k) => k.tag === 'button') ?? [];
  const lines = {} as Record<LineKey, number | null>, on = {} as Record<LineKey, boolean>;
  LINE_KEYS.forEach((k, i) => { lines[k] = btns[i] ? iskOf(rawText(btns[i]!.kids.find((x) => x.tag === 'b')!)) : null; on[k] = btns[i] ? btns[i]!.attrs['aria-pressed'] === 'true' : true; });
  const tabs = findAll(w, 'as-btab');
  const by = BY_KEYS[Math.max(0, tabs.findIndex((t) => t.attrs['aria-selected'] === 'true'))]!;
  const big = kid(w, 'as-big')!;
  const totalNode = big.kids.find((k) => k.tag === 'span' && !(k.attrs.class ?? '').includes('as-tag'))!;
  const body = findAll(w, 'as-wtbl')[0]?.kids.find((k) => k.tag === 'tbody');
  const rows: WorthRow[] = (body?.kids ?? []).filter((r) => r.tag === 'tr').map((r, i) => {
    const td = r.kids.filter((k) => k.tag === 'td');
    return { key: String(i), name: rawText(td[0]!), value: num(td[1]!.attrs.title ?? ''), share: num(rawText(td[2]!)) / 100, items: dash(td[3]!) ? null : num(rawText(td[3]!)), volume: dash(td[4]!) ? null : num(rawText(td[4]!)) };
  });
  const link = kid(w, 'as-link');
  const notes = findAll(w, 'as-note').filter((p) => !p.kids.some((k) => k.tag === 'button')).map(rawText);
  return {
    total: totalNode.attrs.title ? num(totalNode.attrs.title) : iskOf(rawText(totalNode)), partial: findAll(w, 'as-tag').length > 0, coverage: kid(w, 'as-cov') ? rawText(kid(w, 'as-cov')!) : null,
    lines, on, by, rows, notes, customCount: link ? num(rawText(link)) : 0, legend: LEGEND,
  };
}
const render = (m: WorthModel, onLine: (k: LineKey, on: boolean) => void = () => {}, onBy: (b: WorthBy) => void = () => {}) => {
  const { doc } = makeDom();
  const view = createWorthView(doc, { onLine, onBy, onCustomPrices: () => {} });
  view.render(m);
  return view;
};

test('the board has the frames the tests rely on', () => {
  assert.equal(s23.length, 4);
  assert.equal(s24.length, 5);
  assert.equal(board.frames.filter((f) => findAll(f.root, 'as-worth').length === 4).length, 1, 'the coverage frame (7.4)');
});

// ---- S23 ----------------------------------------------------------------------------------------------------------------------
test('S23 frame 0: classes, ids, roles, aria names and texts equal the board (every line on, by owner, legend under it)', () => {
  const w = worthOf(s23[0]!), m = modelOf(w);
  const v = render(m);
  assert.deepEqual(diffShapes(shapeOfBoard(w), shapeOfFake(v.root)), []);
  assert.deepEqual(textsOf(v.root), textsOf(w as unknown as FakeNode & BNode));
  assert.deepEqual(classSet(shapeOfFake(v.root)), classSet(shapeOfBoard(w)));
});

for (const i of [1, 2, 3]) {
  test(`S23 frame ${i}: ${s23[i]!.caption.slice(4, 40)} equals the board (the frame has no ids and no legend)`, () => {
    const w = worthOf(s23[i]!), m = modelOf(w);
    const v = render(m);
    const root = v.root as FakeNode;
    root.removeChild(byClass(root, 'as-wleg')[0]!);
    const panel = root.childNodes.find((n) => n.getAttribute('role') === 'tabpanel')!;
    panel.removeAttribute('aria-labelledby');
    panel.setAttribute('aria-label', S23.by[m.by]);
    for (const t of byClass(root, 'as-btab')) t.removeAttribute('aria-controls');
    assert.deepEqual(diffShapes(shapeOfBoard(w, { ids: false }), shapeOfFake(root, { ids: false })), []);
    assert.deepEqual(textsOf(root), textsOf(w as unknown as FakeNode & BNode));
  });
}

test('S23 frame 1: the Partial tag (S04) and a line that is off', () => {
  const m = modelOf(worthOf(s23[1]!));
  assert.equal(m.partial, true);
  assert.equal(m.on.wallet, false);
  const v = render(m);
  const tag = byClass(v.root, 'as-tag')[0]!;
  assert.equal(tag.getAttribute('data-tone'), 'warn');
  assert.equal(tag.textContent, 'Partial');
  assert.equal(v.toggles.wallet.getAttribute('aria-pressed'), 'false');
});

test('S23 tooltips: only Sell orders and Buy escrow carry a title, the texts of the board', () => {
  const w = worthOf(s23[0]!);
  const want = findAll(w, 'as-lines')[0]!.kids.filter((k) => k.tag === 'button').map((b) => b.attrs.title ?? null);
  const v = render(modelOf(w));
  assert.deepEqual(LINE_KEYS.map((k) => v.toggles[k].getAttribute('title')), want);
  assert.deepEqual(want, [null, null, S23.lineTips.sellOrders, S23.lineTips.escrow, null]);
});

test('S23 values: the total and every value cell carry the full figure as a title', () => {
  const w = worthOf(s23[0]!);
  const v = render(modelOf(w));
  const want = findAll(w, 'as-wtbl')[0]!.kids.find((k) => k.tag === 'tbody')!.kids.map((r) => r.kids[1]!.attrs.title);
  const got = byClass(v.root, 'as-wtbl')[0]!.childNodes[1]!.childNodes.map((r) => r.childNodes[1]!.getAttribute('title'));
  assert.deepEqual(got, want);
  assert.equal(byClass(v.root, 'as-big')[0]!.childNodes[0]!.getAttribute('title'), kid(w, 'as-big')!.kids[0]!.attrs.title);
});

// ---- coverage frame (7.4) ---------------------------------------------------------------------------------------------------------
test('7.4 coverage frame: the four totals with their coverage lines equal the board', () => {
  const frame = board.frames.find((f) => findAll(f.root, 'as-worth').length === 4)!;
  const ws = findAll(frame.root, 'as-worth');
  const covs = ['100 % of items priced', '99.4 % of items priced · 18 without a price', '97 % of items priced · 1,204 without a price · 49,870 stale', 'Partial: prices are still loading'];
  assert.deepEqual(ws.map((w) => rawText(kid(w, 'as-cov')!)), covs);
  for (const w of ws) {
    const m = { ...modelOf(w), rows: [], notes: [] };
    const v = render(m);
    const head = byClass(v.root, 'as-whead')[0]!;
    assert.deepEqual(diffShapes(shapeOfBoard(kid(w, 'as-whead')!), shapeOfFake(head)), []);
    assert.deepEqual(textsOf(head), textsOf(kid(w, 'as-whead')! as unknown as FakeNode & BNode));
  }
});

// ---- S24 ----------------------------------------------------------------------------------------------------------------------
test('S24 legend frame: classes, nesting and texts equal the board', () => {
  const legend = findAll(s24[0]!.root, 'as-wleg')[0]!;
  const v = render(modelOf(worthOf(s23[0]!)));
  const got = byClass(v.root, 'as-wleg')[0]!;
  assert.deepEqual(diffShapes(shapeOfBoard(legend), shapeOfFake(got)), []);
  assert.deepEqual(textsOf(got), textsOf(legend as unknown as FakeNode & BNode));
});

test('S24 cells (frames 1-3): the value spans equal priceValue and the accessible names carry the state in words', () => {
  const { doc } = makeDom();
  const suffix: Record<string, string> = { stale: S06.cell.labelSuffix.stale, custom: S06.cell.labelSuffix.custom, est: S06.cell.labelSuffix.estimated };
  let seen = 0;
  const states = new Set<string>();
  for (const f of s24.slice(1, 4)) {
    for (const cell of findAll(f.root, 'as-cell')) {
      const v = kid(cell, 'as-v');
      if (!v) continue;
      const ps = v.attrs['data-ps']!, text = rawText(kid(v, 'as-pm') ? { ...v, kids: v.kids.filter((k) => k.tag === '#text') } : v).trim();
      states.add(ps);
      const state = ps === 'est' ? 'estimated' : ps;
      assert.deepEqual(diffShapes(shapeOfBoard(v), shapeOfFake(priceValue(doc, state, text))), [], `${f.caption} ${ps}`);
      if (ps === 'fresh' || ps === 'stale' || ps === 'custom' || ps === 'est') assert.equal(cell.attrs['aria-label'], `${text.replace('~', '')} ISK${suffix[ps] ?? ''}`);
      seen++;
    }
  }
  assert.ok(seen >= 8, `value cells compared: ${seen}`);
  assert.deepEqual([...states].sort(), ['custom', 'est', 'fresh', 'missing', 'pending', 'stale']);
});

// ---- behaviour ----------------------------------------------------------------------------------------------------------------
const base = (): WorthModel => modelOf(worthOf(s23[0]!));

test('the line toggles keep aria-pressed from the model and report the flip', () => {
  const calls: [LineKey, boolean][] = [];
  const v = render(base(), (k, on) => calls.push([k, on]));
  v.toggles.wallet.click();
  assert.deepEqual(calls, [['wallet', false]]);
  v.render({ ...base(), on: { ...base().on, wallet: false } });
  assert.equal(v.toggles.wallet.getAttribute('aria-pressed'), 'false');
  v.toggles.wallet.click();
  assert.deepEqual(calls[1], ['wallet', true]);
});

test('the breakdown tabs: click, arrows, Home and End choose; the roving tabindex follows the model', () => {
  const picks: WorthBy[] = [];
  const v = render(base(), undefined, (b) => picks.push(b));
  v.tabs.place.click();
  v.tabs.owner.fire('keydown', { key: 'ArrowRight' });
  v.tabs.owner.fire('keydown', { key: 'ArrowLeft' });
  v.tabs.owner.fire('keydown', { key: 'End' });
  v.tabs.category.fire('keydown', { key: 'Home' });
  const stop = v.tabs.owner.fire('keydown', { key: 'x' });
  assert.deepEqual(picks, ['place', 'place', 'category', 'category', 'owner']);
  assert.equal(stop.defaultPrevented, false);
  v.render({ ...base(), by: 'place' });
  assert.deepEqual(BY_KEYS.map((b) => [v.tabs[b].getAttribute('aria-selected'), v.tabs[b].getAttribute('tabindex')]), [['false', '-1'], ['true', '0'], ['false', '-1']]);
  assert.equal(v.root.childNodes.find((n: FakeNode) => n.getAttribute('role') === 'tabpanel')!.getAttribute('aria-labelledby'), 'w1-bt-place');
});

test('a rerender keeps the toggles, the tabs and the link (the focus stays)', () => {
  const v = render(base());
  const before = [v.toggles.items, v.tabs.owner, v.link];
  v.render({ ...base(), total: 1, rows: [] });
  assert.deepEqual([v.toggles.items, v.tabs.owner, v.link].map((n, i) => n === before[i]), [true, true, true]);
});

test('no data is a dash, never 0 (total, lines, items and volume of a row)', () => {
  const m: WorthModel = {
    ...base(), total: null, coverage: null, lines: { items: null, wallet: null, sellOrders: null, escrow: null, contracts: null },
    rows: [{ key: 'a', name: 'Aster', value: 5, share: 1, items: null, volume: null }],
  };
  const v = render(m);
  assert.equal(byClass(v.root, 'as-big')[0]!.textContent, S06.cell.none);
  assert.equal(byClass(v.root, 'as-cov').length, 0);
  assert.deepEqual(LINE_KEYS.map((k) => v.toggles[k].childNodes[1].textContent), LINE_KEYS.map(() => S06.cell.none));
  const tds = byClass(v.root, 'as-wtbl')[0]!.childNodes[1]!.childNodes[0]!.childNodes;
  assert.deepEqual([tds[3]!.textContent, tds[4]!.textContent], [S06.cell.none, S06.cell.none]);
});

test('the link reads Custom prices (<n>) and calls back', () => {
  const { doc } = makeDom();
  let n = 0;
  const v = createWorthView(doc, { onLine: () => {}, onBy: () => {}, onCustomPrices: () => n++ });
  v.render({ ...base(), customCount: 1204 });
  assert.equal(v.link.textContent, 'Custom prices (1,204)');
  v.link.click();
  assert.equal(n, 1);
});

test('A4: every price state in the legend carries a word or an icon, not colour alone', () => {
  const v = render(base());
  const cells = byClass(v.root, 'as-wleg')[0]!.childNodes[1]!.childNodes.filter((n: FakeNode) => n.tagName === 'dd' && byClass(n, 'as-v').length > 0);
  assert.equal(cells.length, 6);
  const marked: Record<string, boolean> = {};
  for (const dd of cells) {
    const val = byClass(dd, 'as-v')[0]!;
    const ps = val.getAttribute('data-ps')!;
    marked[ps] = byClass(val, 'as-pm').length > 0 || val.textContent.trim() !== '' || byClass(val, 'as-pend').length > 0;
  }
  assert.deepEqual(marked, { fresh: true, stale: true, est: true, missing: true, custom: true, pending: true });
  // each state also has a labelled row: dt = the state's name (S12), so the legend is readable without the value at all
  const dts = byClass(v.root, 'as-wleg')[0]!.childNodes[1]!.childNodes.filter((n: FakeNode) => n.tagName === 'dt').map((n: FakeNode) => n.textContent);
  assert.deepEqual(dts, [S12.state.fresh, S12.state.stale, S12.state.estimated, S12.state.missing, S12.state.custom, S12.state.pending]);
  const word = (ps: string): string => byClass(v.root, 'as-pm').map((n: FakeNode) => n.textContent).join(' ');
  assert.ok(word('stale').includes('stale') && word('custom').includes('custom') && word('est').includes('est.'));
  assert.ok(byClass(v.root, 'as-wleg')[0]!.childNodes[1].childNodes.some((n: FakeNode) => byClass(n, 'as-ico').length > 0), 'icons for stale and custom');
});

test('A5: the bars are plain widths, nothing animates, and the stylesheet stops motion for reduced motion', () => {
  const v = render(base());
  const bars = byClass(v.root, 'as-share');
  assert.ok(bars.length > 0);
  for (const b of bars) {
    assert.equal(b.getAttribute('aria-hidden'), 'true');
    assert.match(b.childNodes[0]!.getAttribute('style') ?? '', /^width:\d+(\.\d)?%$/);
  }
  assert.equal(byClass(v.root, 'as-lines').length, 1);
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'static', 'style.css'), 'utf8');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.as:not\(\[data-motion\]\) \*[^}]*animation:\s*none\s*!important/); // the blanket kill applies to a root with no level
  const share = /\.as-share>i\{[^}]*\}/.exec(css.replace(/\s+/g, ' ').replace(/\s*([{};:])\s*/g, '$1'));
  assert.ok(share, '.as-share>i rule');
  assert.doesNotMatch(share![0], /transition|animation/);
});

// ---- the page -----------------------------------------------------------------------------------------------------------------
const holder = (idx: number, owner: number): HolderInfo => ({ idx, ownerId: idx + 1, name: `C${owner}`, attention: false, dataAsOf: T0, ownerCharId: owner, holderId: owner, nextDueAt: T0 });

async function pageRig(o: { characters?: number; seed?: (h: ReturnType<typeof fakeHost>) => void } = {}) {
  const chars = [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }, ...(o.characters && o.characters > 2 ? [{ id: 5, name: 'Third' }] : [])];
  const h = fakeHost({ start: T0, characters: chars });
  const store = await openStore(h.db);
  seedWorth(h.db, worthFixture());
  o.seed?.(h);
  const sent: Omit<WorthMsg, 'type'>[] = [];
  const listeners: ((m: WorkerMsg) => void)[] = [];
  const holders = [holder(0, CHAR_A), holder(1, CHAR_B)];
  const feed: WorthFeed = { client: { worth: (m) => { sent.push(m); }, onMessage: (f) => { listeners.push(f); } }, holders };
  const dom = makeDom();
  const shell = { main: dom.doc.createElement('div'), root: dom.doc.createElement('div'), activeTab: 'worth' as const };
  const events = new EventBus();
  const page = createWorthPage({ host: h, store, doc: dom.doc, shell, events, feed: () => feed });
  const flush = async (): Promise<void> => { await h.clock.advance(REFRESH_DEBOUNCE_MS + 1); for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  const answer = (m: Partial<WorthResultMsg> = {}): void => {
    const msg = {
      type: 'worth-result', gen: sent.at(-1)!.gen, by: 'owner', total: 5_000_000, lines: { items: 4_000_000, wallet: 280_000, sellOrders: null, escrow: 0, contracts: 720_000 },
      counts: { items: 10, priced: 10, missing: 0, stale: 0, pending: 0, copies: 2 }, unpriced: { total: 0, top: [] }, rows: [{ key: 'o:1', name: 'Aster', value: 5_000_000, share: 1, items: 10, volume: 40 }], ...m,
    } as WorthResultMsg;
    for (const f of listeners) f(msg);
  };
  return { doc: dom.doc, h, store, sent, feed, shell, events, page, flush, answer, listenersOf: () => listeners, root: () => shell.main as FakeNode };
}

test('page reads: wallets, orders (with their place) and contracts of every holder; a kind that never synced has no entry', async () => {
  const { h, store, feed } = await pageRig({ seed: (x) => { x.db.raw.prepare("DELETE FROM sync_state WHERE owner_char_id = ? AND kind IN ('wallet','orders')").run(CHAR_B); } });
  const all = await readWorthInputs(store, feed.holders, [0, 1]);
  assert.deepEqual(all.wallets, [{ holder: 0, balance: 250_000 }]);
  assert.deepEqual(all.orders.map((e) => [e.holder, e.rows.length]), [[0, 7]]); // 9 rows, two of them gone: Worth reads open orders only
  assert.ok(all.orders[0]!.rows.every((r) => r.locationId === JITA && Number.isFinite(r.issuedAt)));
  assert.deepEqual(all.orders[0]!.rows.slice(0, 2).map((r) => [r.isBuy, r.state, r.volumeRemain]), [[false, 'open', 10], [false, 'open', 5]]);
  assert.deepEqual(all.contracts.map((e) => [e.holder, e.rows.length]), [[0, 5], [1, 0]]); // only the contracts Worth counts are read: B's rows are 501 and 502, both issued by others
  assert.equal(all.contracts[0]!.rows[0]!.startLocationId, JITA);
  assert.equal(h.clock.now(), T0);
  // the mask limits the holders
  const one = await readWorthInputs(store, feed.holders, [1]);
  assert.deepEqual([one.wallets.length, one.orders.length, one.contracts.map((e) => e.holder)], [0, 0, [1]]);
});

test('page reads: an order without an issue time and a contract without issuer or issue time never reach the Worker as Infinity or NaN', async () => {
  const { store, feed, h } = await pageRig();
  h.db.raw.prepare('UPDATE market_order SET issued_at = NULL WHERE order_id = 1').run();
  h.db.raw.prepare('UPDATE contract SET issuer_id = NULL WHERE contract_id = 503').run();
  h.db.raw.prepare('UPDATE contract SET issued_at = NULL WHERE contract_id = 504').run();
  const r = await readWorthInputs(store, feed.holders, [0]);
  assert.equal(r.orders[0]!.rows.find((o) => o.typeId === r.orders[0]!.rows[0]!.typeId)!.issuedAt <= Number.MAX_SAFE_INTEGER, true);
  assert.ok(r.orders[0]!.rows.every((o) => Number.isFinite(o.issuedAt)));
  assert.deepEqual(r.contracts[0]!.rows.map((c) => c.contractId).sort(), [501, 507, 509]);
});

test('page reads: a contract without a price is left out when its value is the price, not sent as 0; an auction with a buyout is sent (as the value point, SV8)', async () => {
  const { store, feed, h } = await pageRig();
  const ins = h.db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, buyout)
    VALUES (?, ?, ?, ?, 'outstanding', ?, NULL, ?, NULL, ?)`);
  ins.run(CHAR_A, CHAR_A, 597, 'item_exchange', CHAR_A, T0 - 1000, null);
  ins.run(CHAR_A, CHAR_A, 598, 'auction', CHAR_A, T0 - 1000, 777);
  const r = await readWorthInputs(store, feed.holders, [0]);
  assert.ok(!r.contracts[0]!.rows.some((c) => c.contractId === 597));
  assert.equal(r.contracts[0]!.rows.find((c) => c.contractId === 598)?.buyout, 777);
  assert.deepEqual(r.contracts[0]!.rows.map((c) => c.contractId).sort(), [501, 503, 504, 507, 509, 598]);
});

test('page reads: a synced kind with no rows is an empty entry, a real 0, not no data', async () => {
  const { store, feed, h } = await pageRig();
  h.db.raw.prepare('DELETE FROM wallet').run();
  h.db.raw.prepare('DELETE FROM market_order').run();
  const r = await readWorthInputs(store, feed.holders, [0, 1]);
  assert.deepEqual(r.wallets, [{ holder: 0, balance: 0 }, { holder: 1, balance: 0 }]);
  assert.deepEqual(r.orders.map((e) => e.rows.length), [0, 0]);
});

const textOf = (n: FakeNode): string => (n.textContent ?? '') + n.childNodes.map(textOf).join('');

/** `n` item rows of one contract, straight into the table (a recursive CTE: no JS loop over 250,000 rows). */
function bulkItems(h: ReturnType<typeof fakeHost>, contractId: number, n: number, firstRecord = 1): void {
  h.db.raw.prepare(`WITH RECURSIVE s(i) AS (SELECT ?3 UNION ALL SELECT i + 1 FROM s WHERE i < ?3 + ?4 - 1)
    INSERT INTO contract_item (owner_char_id, holder_id, contract_id, record_id, type_id, quantity, raw_quantity, is_included, is_singleton)
    SELECT ?1, ?1, ?2, i, 34, 1, 1, 1, 0 FROM s`).run(CHAR_A, contractId, firstRecord, n);
}

test('AS-I1: 250,000 stored item rows of finished, courier, corporation and foreign contracts do not reach Worth; it answers with the same figures', async () => {
  const { store, feed, h } = await pageRig();
  const before = await readWorthInputs(store, feed.holders, [0]);
  const ins = h.db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, items_state)
    VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, 1000, 'ok')`);
  const kinds: [string, string, number, number][] = [['item_exchange', 'finished', CHAR_A, 0], ['courier', 'outstanding', CHAR_A, 0], ['item_exchange', 'outstanding', CHAR_A, 1], ['item_exchange', 'outstanding', 777, 0]];
  kinds.forEach(([type, status, issuer, corp], k) => {
    for (let j = 0; j < 5; j++) { const id = 9_000 + k * 10 + j; ins.run(CHAR_A, id, type, status, issuer, corp, T0 - 1000); bulkItems(h, id, 12_500); }
  });
  assert.equal((h.db.raw.prepare('SELECT count(*) AS n FROM contract_item').get() as { n: number }).n >= 250_000, true);
  const after = await readWorthInputs(store, feed.holders, [0]);
  assert.deepEqual(after, before);
});

test('AS-I1: the contracts and items Worth reads are the ones it counts (outstanding, own, not for a corporation, item exchange or auction)', async () => {
  const { store, feed, h } = await pageRig();
  const r = await readWorthInputs(store, feed.holders, [0]);
  const ids = r.contracts[0]!.rows.map((c) => c.contractId).sort();
  assert.deepEqual(ids, [501, 503, 504, 507, 509]); // 505 courier, 506 finished, 508 corporation are not read
  h.db.raw.prepare('INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, items_state) VALUES (?1, ?1, 9900, \'item_exchange\', \'finished\', ?1, 0, ?2, 5, \'ok\')').run(CHAR_A, T0 - 1000);
  bulkItems(h, 9900, 10);
  h.db.raw.prepare('INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, items_state) VALUES (?1, ?1, 9901, \'item_exchange\', \'outstanding\', ?1, 0, ?2, 5, \'ok\')').run(CHAR_A, T0 - 1000);
  bulkItems(h, 9901, 3);
  const r2 = await readWorthInputs(store, feed.holders, [0]);
  assert.deepEqual(r2.contracts[0]!.rows.map((c) => c.contractId).sort(), [501, 503, 504, 507, 509, 9901]);
  assert.equal(r2.contracts[0]!.rows.find((c) => c.contractId === 9901)!.items?.length, 3);
});

test('AS-I1: counted rows past MAX_WORTH_ROWS show the Worth error text, nothing is sent (not a bad_message)', async () => {
  const r = await pageRig();
  r.h.db.raw.prepare('INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, price, items_state) VALUES (?1, ?1, 9902, \'item_exchange\', \'outstanding\', ?1, 0, ?2, 5, \'ok\')').run(CHAR_A, T0 - 1000);
  bulkItems(r.h, 9902, MAX_WORTH_ROWS + 1);
  r.page.show();
  await r.flush();
  assert.equal(r.sent.length, 0);
  assert.ok(textOf(r.root()).includes(S23.errorNote('too_many_rows')), 'error note shown');
});

test('the legend reads the book time, the custom count and the latest custom time; the texts fall back when there is none', async () => {
  const { store, h } = await pageRig();
  assert.deepEqual(await readLegendInputs(store), { fetchedAt: BOOK_FETCHED_AT, customCount: 0, customSetAt: null });
  h.db.raw.prepare("INSERT INTO custom_price (type_id, variant, isk, set_at) VALUES (1, 'item', 5, ?), (2, 'copy', 6, ?)").run(T0 - 5000, T0 - 1000);
  assert.deepEqual(await readLegendInputs(store), { fetchedAt: BOOK_FETCHED_AT, customCount: 2, customSetAt: T0 - 1000 });
  const time = { basis: 'utc' as const, now: T0, timeZone: 'UTC' };
  assert.deepEqual(legendTexts({ fetchedAt: null, customCount: 0, customSetAt: null }, { staleHours: 6, time }), { fresh: S24.freshNoBook, stale: S24.staleNoBook(6), custom: S24.customNone });
  assert.equal(legendTexts({ fetchedAt: T0 - 12 * 60_000, customCount: 0, customSetAt: null }, { staleHours: 6, time }).fresh, 'ESI average, fetched 12 min ago.');
});

test('stored choices: bad values fall back per part', () => {
  assert.deepEqual(normalizeWorthPrefs(null, null), defaultWorthPrefs());
  assert.deepEqual(normalizeWorthPrefs('{"wallet":false,"items":"no"}', 'place'), { on: { ...defaultWorthPrefs().on, wallet: false }, by: 'place', of: 'both' });
  assert.deepEqual(normalizeWorthPrefs('not json', 'galaxy'), defaultWorthPrefs());
});

test('worthModel: no answer is dashes and no notes; Partial when not every character is synced; the notes follow the lines', () => {
  const none = worthModel({ result: null, prefs: defaultWorthPrefs(), legend: { fresh: '', stale: '', custom: '' }, customCount: 0, syncedCharacters: 1, totalCharacters: 2 });
  assert.deepEqual([none.total, none.coverage, none.notes, none.partial], [null, null, [], true]);
  const prefs = { ...defaultWorthPrefs(), on: { ...defaultWorthPrefs().on, contracts: false } };
  const m = worthModel({
    result: { by: 'owner', total: 1, lines: none.lines, rows: [], counts: { items: 10, priced: 10, missing: 0, stale: 0, pending: 0, copies: 1 } },
    prefs, legend: none.legend, customCount: 0, syncedCharacters: 2, totalCharacters: 2,
  });
  assert.equal(m.partial, false);
  assert.equal(m.coverage, 'Pricing done: 100 % of items have a price');
  assert.equal(m.notes.some((n) => n.startsWith('Contracts count')), false);
  assert.ok(m.notes.some((n) => n.startsWith('1 blueprint copy')));
});

test('the page asks the Worker once for a burst, with the toggles, the breakdown and every holder', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  r.page.dataChanged(); r.page.dataChanged(); r.page.dataChanged();
  await r.flush();
  assert.equal(r.sent.length, 2);
  const m = r.sent[0]!;
  assert.deepEqual([m.lines, m.by, m.mask], [defaultWorthPrefs().on, 'owner', [0, 1]]);
  assert.ok(m.gen > 0 && r.sent[1]!.gen > m.gen);
  assert.deepEqual(m.wallets, [{ holder: 0, balance: 250_000 }, { holder: 1, balance: 30_000 }]);
});

test('the page shows the answer of the current request and ignores an older one', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  const first = r.sent[0]!.gen;
  r.page.dataChanged();
  await r.flush();
  r.answer({ gen: first, total: 99 });
  assert.equal(byClass(r.root(), 'as-big')[0]!.textContent, S06.cell.none, 'the answer to the older request is not shown');
  r.answer();
  assert.equal(byClass(r.root(), 'as-big')[0]!.textContent, '5.0 M ISK');
  assert.equal(byClass(r.root(), 'as-cov')[0]!.textContent, 'Pricing done: 100 % of items have a price');
  // a line that has no data shows a dash, a real zero shows 0
  const lines = byClass(r.root(), 'as-lines')[0]!.childNodes.map((b) => b.childNodes[1]!.textContent);
  assert.deepEqual(lines, ['4.0 M', '280.0 k', S06.cell.none, '0', '720.0 k']);
  assert.equal(byClass(r.root(), 'as-link')[0]!.textContent, 'Custom prices (0)');
});

test('the choices are kept in ui_state and come back with the next page', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  const view = byClass(r.root(), 'as-btn');
  view.find((b) => b.textContent.startsWith('Wallet'))!.click();
  byClass(r.root(), 'as-btab').find((b) => b.getAttribute('id') === 'w1-bt-place')!.click();
  await r.flush();
  const stored = Object.fromEntries(r.h.db.raw.prepare('SELECT key, value FROM ui_state WHERE key LIKE ?').all('worth:%').map((x: any) => [x.key, x.value]));
  assert.deepEqual(JSON.parse(stored[LINES_KEY]), { ...defaultWorthPrefs().on, wallet: false });
  assert.equal(stored[BY_KEY], 'place');
  const last = r.sent.at(-1)!;
  assert.deepEqual([last.lines.wallet, last.by], [false, 'place']);
  // a second page on the same database starts from them
  const again = createWorthPage({ host: r.h, store: r.store, doc: makeDom().doc, shell: { main: makeDom().doc.createElement('div'), activeTab: 'worth' }, events: new EventBus(), feed: () => r.feed });
  const before = r.sent.length;
  again.show();
  await r.flush();
  const m = r.sent[before]!;
  assert.deepEqual([m.lines.wallet, m.by], [false, 'place']);
  again.stop(); r.page.stop();
});

test('the Partial tag shows while a character is not synced yet', async () => {
  const r = await pageRig({ characters: 3 });
  r.page.show();
  await r.flush();
  r.answer();
  assert.equal(byClass(r.root(), 'as-tag').length, 1);
  assert.ok(textsOf(r.root()).some((t) => t === 'Partial: 2 of 3 characters are synced.'));
});

test('a contract_items run that ended ok asks again (the contract values change with the items)', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  assert.equal(r.sent.length, 1);
  r.events.emit({ type: 'run-end', job: { ownerCharId: CHAR_A, kind: 'contract_items', subjectId: CHAR_A }, result: 'ok', state: null, errorCode: null });
  await r.flush();
  assert.equal(r.sent.length, 2);
  r.page.stop();
});

test('a business run that ended ok asks again; a hidden tab does not ask', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  r.events.emit({ type: 'run-end', job: { ownerCharId: CHAR_A, kind: 'orders', subjectId: CHAR_A }, result: 'ok', state: null, errorCode: null });
  await r.flush();
  assert.equal(r.sent.length, 2);
  r.events.emit({ type: 'run-end', job: { ownerCharId: CHAR_A, kind: 'orders', subjectId: CHAR_A }, result: 'failed', state: null, errorCode: null });
  r.events.emit({ type: 'run-end', job: { ownerCharId: CHAR_A, kind: 'assets', subjectId: CHAR_A }, result: 'ok', state: null, errorCode: null });
  await r.flush();
  assert.equal(r.sent.length, 2);
  r.page.hide();
  r.events.emit({ type: 'run-end', job: { ownerCharId: CHAR_A, kind: 'wallet', subjectId: CHAR_A }, result: 'ok', state: null, errorCode: null });
  await r.flush();
  assert.equal(r.sent.length, 2);
  r.page.stop();
});

// ---- S26 price states of the status area ------------------------------------------------------------------------------------------
// The frames draw the whole status area (the sync line and the prices line) in five variants (frame 0) and the stale and failed ones narrow (frame 1).
import { createShell } from '../src/view/shell.js';
import { createStatusView } from '../src/view/status.js';
import { FakeClock } from './fakes/clock.js';
import type { StatusInput, StatusRow, PriceRow } from '../src/logic/statusline.js';
import { S26 } from '../src/strings.js';

const s26 = framesOf(board, 'S26');
const t26 = (hm: string): number => Date.parse(`2026-11-02T${hm}:00Z`);
const NOW26 = t26('14:40');
const synced = (id: number): StatusRow => ({ ownerCharId: id, kind: 'assets', subjectId: id, state: 'ok', nextDueAt: t26('15:20'), lastOkAt: t26('14:20'), lastTryAt: t26('14:20'), errorCode: null, errorNote: null });
const status26 = (price: PriceRow | null): StatusInput => ({
  rows: Array.from({ length: 12 }, (_, i) => synced(i + 1)), price, names: new Map(), now: NOW26, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false,
  cycle: null, running: new Set(), upToDate: null,
});
const PRICE_STATES: Array<[string, PriceRow | null]> = [
  ['fresh', { fetchedAt: t26('14:28'), nextDueAt: t26('15:28'), errorCode: null }],
  ['stale', { fetchedAt: t26('07:40'), nextDueAt: t26('14:50'), errorCode: null }],
  ['loading', { fetchedAt: null, nextDueAt: NOW26, errorCode: null }],
  ['not available', { fetchedAt: null, nextDueAt: t26('14:50'), errorCode: '503' }],
  ['failed', { fetchedAt: t26('13:05'), nextDueAt: t26('14:35'), errorCode: 'timeout' }],
];
const draw26 = (price: PriceRow | null, onPricesNow: () => void = () => {}) => {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW26) });
  createStatusView(doc, shell, { onDetails() {}, onPricesNow }).update(status26(price));
  return shell.status;
};
const o26 = { ids: false, valuesExcept: /^aria-labelledby$/ };

test('S26 frame 0: fresh, stale, loading, not available and failed equal the five status areas of the board', () => {
  const wants = findAll(s26[0]!.root, 'as-status');
  assert.equal(wants.length, 5);
  PRICE_STATES.forEach(([name, price], n) => {
    const got = draw26(price);
    assert.deepEqual(diffShapes(shapeOfBoard(wants[n]!, o26), shapeOfFake(got, o26)), [], name);
    assert.deepEqual(textsOf(got), textsOf(wants[n]!), `${name} text`);
  });
});

test('S26 frame 1 (narrow): the stale and the failed status areas equal the board', () => {
  const wants = findAll(s26[1]!.root, 'as-status');
  [PRICE_STATES[1]!, PRICE_STATES[4]!].forEach(([name, price], n) => {
    const got = draw26(price);
    assert.deepEqual(diffShapes(shapeOfBoard(wants[n]!, o26), shapeOfFake(got, o26)), [], name);
    assert.deepEqual(textsOf(got), textsOf(wants[n]!), `${name} text`);
  });
});

test('S26: Try now asks for the prices job; a fresh or loading book has no button', () => {
  let n = 0;
  const got = draw26(PRICE_STATES[3]![1], () => { n++; });
  const btn = byClass(got, 'as-btn')[0]!;
  assert.equal(btn.textContent, S26.tryNow);
  btn.click();
  assert.equal(n, 1);
  assert.equal(byClass(draw26(PRICE_STATES[0]![1]), 'as-btn').length, 0);
  assert.equal(byClass(draw26(PRICE_STATES[2]![1]), 'as-btn').length, 0);
});

test('legend (review): the stale and custom times are sentences with the basis (UTC after the time), the fresh age has both bases as its tooltip', () => {
  const time = { basis: 'utc' as const, now: T0, timeZone: 'UTC' };
  const l = legendTexts({ fetchedAt: T0 - 8 * 3_600_000, customCount: 1, customSetAt: T0 - 3_600_000 }, { staleHours: 6, time });
  assert.ok(l.stale.includes(`${fmtTime(T0 - 8 * 3_600_000, time)} UTC`), l.stale);
  assert.ok(l.custom.includes(`${fmtTime(T0 - 3_600_000, time)} UTC`), l.custom);
  assert.match(l.freshTitle!, / UTC/);
  assert.match(l.freshTitle!, / local/);
  for (const t of [l.staleTitle, l.customTitle]) { assert.match(t!, / UTC/); assert.match(t!, / local/); }
  assert.equal(l.staleTitle, bothBases(T0 - 8 * 3_600_000, 'utc', 'UTC'));
  assert.equal(l.customTitle, bothBases(T0 - 3_600_000, 'utc', 'UTC'));
  const v = render({ ...base(), legend: { ...LEGEND, ...l } });
  const dds = byClass(v.root, 'as-wleg')[0]!;
  const titled: string[] = [];
  (function walk(n: FakeNode): void { if (n.tagName === 'dd' && n.getAttribute('title')) titled.push(n.getAttribute('title')!); for (const c of n.childNodes ?? []) walk(c as FakeNode); })(dds);
  assert.deepEqual(titled, [l.freshTitle, l.staleTitle, l.customTitle]);
  const local = legendTexts({ fetchedAt: T0 - 8 * 3_600_000, customCount: 1, customSetAt: T0 - 3_600_000 }, { staleHours: 6, time: { ...time, basis: 'local' } });
  assert.ok(!local.stale.includes('UTC') && !local.custom.includes('UTC'));
});

test('legend (B4 F11): a fresh price book gives no "from <now>, older than 6 h" example; the stale row names the time only when the book is that old', () => {
  const time = { basis: 'local' as const, now: T0, timeZone: 'UTC' };
  const fresh = legendTexts({ fetchedAt: T0 - 60_000, customCount: 0, customSetAt: null }, { staleHours: 6, time });
  assert.equal(fresh.stale, S24.staleNoBook(6));
  assert.equal(fresh.staleTitle, undefined);
  const old = legendTexts({ fetchedAt: T0 - 7 * 3_600_000, customCount: 0, customSetAt: null }, { staleHours: 6, time });
  assert.equal(old.stale, S24.stale(fmtTime(T0 - 7 * 3_600_000, time), 6));
  assert.ok(old.staleTitle);
});

test('page (review): the legend age is drawn again every 60 s; one timer, none after hide or stop', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  const legendText = (): string => textsOf(byClass(r.root(), 'as-wleg')[0] as never).join('|');
  const before = legendText();
  assert.match(before, /fetched .*ago/);
  assert.equal(r.h.clock.pending, 1);
  r.h.clock.jump(3 * 3_600_000);
  await r.h.clock.advance(60_000);
  for (let i = 0; i < 30; i++) await new Promise((x) => setImmediate(x));
  assert.notEqual(legendText(), before, 'the age moved on');
  assert.equal(r.h.clock.pending, 1, 're-armed once');
  r.page.hide();
  assert.equal(r.h.clock.pending, 0);
  r.page.show();
  await r.flush();
  r.page.stop();
  assert.equal(r.h.clock.pending, 0);
});

test('view (review): a row without a value shows a dash and no title; the share bar is empty', () => {
  const m = worthModel({
    result: { by: 'owner', total: 5, lines: { items: 5, wallet: null, sellOrders: null, escrow: null, contracts: null }, rows: [{ key: 'h:1', name: 'Corva', value: null, share: 0, items: null, volume: null }], counts: { items: 1, priced: 1, missing: 0, stale: 0, pending: 0, copies: 0 } },
    prefs: defaultWorthPrefs(), legend: { fresh: '', stale: '', custom: '' }, customCount: 0, syncedCharacters: 1, totalCharacters: 1,
  });
  const view = render(m);
  const tds = byClass(view.root as FakeNode, 'as-wtbl')[0]!.childNodes.at(-1)!.childNodes[0]!.childNodes;
  assert.equal(tds[1]!.textContent, S06.cell.none);
  assert.equal(tds[1]!.getAttribute('title'), null);
});

// The Contracts note of the board-worth By category frame opens with a fixed sentence and still says why a list can be unknown.
test('S23 M2 note: the Contracts note opens with the M2 sentence, names the plain reason an item list is unknown and keeps what is counted', () => {
  const m = worthModel({
    result: { by: 'category', total: 1, lines: { items: 1, wallet: null, sellOrders: null, escrow: null, contracts: 1 }, rows: [], counts: { items: 10, priced: 10, missing: 0, stale: 0, pending: 0, copies: 0 } },
    prefs: defaultWorthPrefs(), legend: { fresh: '', stale: '', custom: '' }, customCount: 0, syncedCharacters: 1, totalCharacters: 1,
  });
  const note = m.notes.find((n) => n.startsWith('Contracts count'))!;
  assert.equal(note, 'Contracts count their items where known, otherwise their asking price. The items of a contract are unknown until they have been read, or when the game no longer lists them; an auction then counts its buyout, or its price when it has none. Only your own outstanding item exchanges and auctions count: contracts assigned to you and contracts in progress do not. Expired contracts still hold their items until you delete them in the game. Contracts issued on behalf of a corporation do not count.');
  assert.match(note, /unknown until they have been read, or when the game no longer lists them/);
  assert.match(note, /Only your own outstanding item exchanges and auctions count/);
  assert.doesNotMatch(note, /at their asking price/, 'the M1 sentence is gone');
});

// ---- closed orders (orders_history) must not kill the Worth tab -------------------------------------------------------------------
test('B-1 page reads: an expired and a cancelled order are not sent, the message still parses, and the sell-orders figures do not change', async () => {
  const { store, feed, h } = await pageRig();
  const before = await readWorthInputs(store, feed.holders, [0]);
  const ins = h.db.raw.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total, min_volume, order_range, duration,
    issued_at, escrow, state, first_seen_at, last_seen_at, is_corporation) VALUES (?, ?, ?, ?, ?, 10000002, 110, 0, 10, 10, 1, 'station', 90, ?, NULL, ?, ?, ?, 0)`);
  ins.run(CHAR_A, CHAR_A, 9101, TYPE.moduleX, JITA, T0 - 5 * 3_600_000, 'expired', T0 - 5 * 3_600_000, T0);
  ins.run(CHAR_A, CHAR_A, 9102, TYPE.moduleX, JITA, T0 - 5 * 3_600_000, 'cancelled', T0 - 5 * 3_600_000, T0);
  const after = await readWorthInputs(store, feed.holders, [0]);
  assert.deepEqual(after.orders, before.orders);
  assert.ok(after.orders[0]!.rows.every((r) => r.state === 'open'));
  const msg = { type: 'worth', gen: 1, lines: { items: true, sellOrders: true, escrow: true, contracts: true, wallet: true }, by: 'owner', mask: [0], ...after };
  assert.notEqual(parseMessage(msg), null, 'the Worker accepts what the page reads');
  // and the Worker accepts a closed order of its own, if one is ever sent: it leaves the figures alone
  const withClosed = { ...msg, orders: after.orders.map((e) => ({ ...e, rows: [...e.rows, { ...e.rows[0]!, state: 'expired' }, { ...e.rows[0]!, state: 'cancelled' }] })) };
  assert.notEqual(parseMessage(withClosed), null);
});

test('B-1 page: a bad_message answer for Worth shows a note instead of silent dashes; a stale gen and a list error do not', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  const fail = (m: Record<string, unknown>): void => { for (const f of r.listenersOf()) f({ type: 'error', code: 'bad_message', ...m } as WorkerMsg); };
  fail({ gen: r.sent.at(-1)!.gen + 5, of: 'worth' });
  fail({ gen: r.sent.at(-1)!.gen });
  assert.equal(textsOf(r.root()).some((t) => t.includes(S23.errorNote('bad_message'))), false, 'not this gen, or not a Worth error');
  fail({ gen: r.sent.at(-1)!.gen, of: 'worth' });
  assert.ok(textsOf(r.root()).some((t) => t === S23.errorNote('bad_message')), JSON.stringify(textsOf(r.root())));
  // the next good answer takes the note away
  r.answer();
  assert.equal(textsOf(r.root()).some((t) => t === S23.errorNote('bad_message')), false);
  r.page.stop();
});

// ---- the coverage line and the Items without a price (board-ot3) -------------------------------------------------------
const ot3 = loadBoard('ot3');
const UNP = (n: number): { name: string; quantity: number; holder: string; typeId: number }[] => Array.from({ length: n }, (_, i) => ({ typeId: 900 + i, name: `Sample Item ${i}`, quantity: 100 - i, holder: i % 2 ? 'Sample Pilot Two' : 'Sample Pilot One' }));
const covOf = (root: FakeNode): FakeNode => byClass(root, 'as-cov')[0]!;

test('WP-1 coverage line: finished text, the unpriced part is a button, stale follows; the loading text is unchanged', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  r.answer({ counts: { items: 1000, priced: 994, missing: 18, stale: 0, pending: 0, copies: 0 }, unpriced: { total: 18, top: UNP(18) } });
  const cov = covOf(r.root());
  const want = findAll(frameByCaption(ot3, 'Some without a price').root, 'as-cov')[0]!;
  assert.deepEqual(textsOf(cov), textsOf(want));
  assert.equal(cov.textContent, 'Pricing done: 99.4 % of items have a price · 18 without a price');
  const btn = byClass(cov, 'as-link')[0]!;
  assert.deepEqual(btn.tagName.toLowerCase(), 'button');
  assert.equal(btn.getAttribute('title'), 'Show the items without a price');
  r.answer({ counts: { items: 1000, priced: 900, missing: 100, stale: 3, pending: 0, copies: 0 }, unpriced: { total: 2, top: UNP(2) } });
  assert.equal(covOf(r.root()).textContent, 'Pricing done: 90 % of items have a price · 2 without a price · 3 stale');
  r.answer({ counts: { items: 1000, priced: 0, missing: 0, stale: 0, pending: 1000, copies: 0 }, unpriced: { total: 0, top: [] } });
  assert.equal(covOf(r.root()).textContent, 'Partial: prices are still loading');
  assert.equal(byClass(covOf(r.root()), 'as-link').length, 0);
});

test('WP-2 the button opens the Items without a price dialog; Close and Esc end it and the focus goes back to the button', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  const top = UNP(20);
  r.answer({ counts: { items: 1000, priced: 900, missing: 100, stale: 0, pending: 0, copies: 0 }, unpriced: { total: 1218, top } });
  byClass(covOf(r.root()), 'as-link')[0]!.click();
  const scrim = byClass(r.shell.root as FakeNode, 'as-scrim')[0]!;
  const dlg = byClass(scrim, 'as-dlg')[0]!;
  assert.equal(dlg.getAttribute('aria-label'), 'Items without a price');
  assert.deepEqual(byClass(scrim, 'as-tbl')[0]!.childNodes.length, 2);
  const rows = scrim.childNodes[0]!.childNodes[1]!.childNodes[1]!.childNodes[1]!.childNodes;
  assert.equal(rows.length, 20);
  assert.deepEqual(rows[0]!.childNodes.map((c) => c.textContent), ['Sample Item 0', '100', 'Sample Pilot One']);
  assert.equal(byClass(scrim, 'as-help')[1]!.textContent, 'and 1,198 more');
  // the board draws the same dialog (6 rows there): same classes, roles and texts for the head, lead and footer
  const want = findAll(frameByCaption(ot3, 'Wide 700 px').root, 'as-scrim')[0]!;
  const a = shapeOfBoard(want), b = shapeOfFake(scrim);
  assert.deepEqual([a.tag, a.cls, a.attrs], [b.tag, b.cls, b.attrs]);
  assert.deepEqual(diffShapes(a.kids[0]!.kids[0]!, b.kids[0]!.kids[0]!), [], 'dialog head');
  assert.deepEqual(diffShapes(a.kids[0]!.kids[2]!, b.kids[0]!.kids[2]!), [], 'dialog footer');
  assert.deepEqual(textsOf(dlg).slice(0, 2), textsOf(findAll(want, 'as-dlg')[0]!).slice(0, 2));
  assert.equal(r.page.isDialogOpen(), true);
  // Esc: the focus is back on the button, drawn again by a redraw meanwhile
  scrim.fire('keydown', { key: 'Escape' });
  assert.equal(byClass(r.shell.root as FakeNode, 'as-scrim').length, 0);
  assert.equal(r.page.isDialogOpen(), false);
  assert.equal(r.doc.activeElement === byClass(covOf(r.root()), 'as-link')[0], true, 'the focus is on the button');
  // Close, opened again
  byClass(covOf(r.root()), 'as-link')[0]!.click();
  const again = byClass(r.shell.root as FakeNode, 'as-scrim')[0]!;
  byClass(again, 'as-btn').find((x) => x.textContent === 'Close')!.click();
  assert.equal(byClass(r.shell.root as FakeNode, 'as-scrim').length, 0);
});

test('A1 agreement: "N without a price" on the line is what the dialog lists (rows plus "and N more"); no list, no button', async () => {
  for (const total of [3, 20, 21, 57]) {
    const r = await pageRig();
    r.page.show();
    await r.flush();
    r.answer({ counts: { items: 1000, priced: 900, missing: 100, stale: 0, pending: 0, copies: 0 }, unpriced: { total, top: UNP(Math.min(total, 20)) } });
    const btn = byClass(covOf(r.root()), 'as-link')[0]!;
    assert.equal(btn.textContent, `${total} without a price`);
    btn.click();
    const scrim = byClass(r.shell.root as FakeNode, 'as-scrim')[0]!;
    const shown = scrim.childNodes[0]!.childNodes[1]!.childNodes[1]!.childNodes[1]!.childNodes.length;
    const more = byClass(scrim, 'as-help').find((x) => /^and /.test(x.textContent));
    assert.equal(shown + (more ? Number(more.textContent.replace(/\D/g, '')) : 0), total);
  }
  // missing prices of orders or contracts only: the row count stays as plain text, no button
  const r = await pageRig();
  r.page.show();
  await r.flush();
  r.answer({ counts: { items: 10, priced: 10, missing: 2, stale: 0, pending: 0, copies: 0 }, unpriced: { total: 0, top: [] } });
  assert.equal(byClass(covOf(r.root()), 'as-link').length, 0);
  assert.equal(covOf(r.root()).textContent.includes('without a price'), true);
});

test('A1 the dialog ends with the tab (hide) and the redraw keeps the focus on the button', async () => {
  const r = await pageRig();
  r.page.show();
  await r.flush();
  const ans = { counts: { items: 1000, priced: 900, missing: 100, stale: 0, pending: 0, copies: 0 }, unpriced: { total: 3, top: UNP(3) } };
  r.answer(ans);
  byClass(covOf(r.root()), 'as-link')[0]!.click();
  assert.equal(r.page.isDialogOpen(), true);
  r.page.hide();
  assert.equal(r.page.isDialogOpen(), false);
  assert.equal(byClass(r.shell.root as FakeNode, 'as-scrim').length, 0);
  r.page.show();
  await r.flush();
  r.answer(ans);
  const btn = byClass(covOf(r.root()), 'as-link')[0]!;
  btn.focus();
  assert.equal(r.doc.activeElement === btn, true);
  r.answer(ans); // a redraw builds a new button; the focus follows
  assert.equal(r.doc.activeElement === byClass(covOf(r.root()), 'as-link')[0], true);
});
