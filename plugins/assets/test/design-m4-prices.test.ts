// The price basis views against design/board-m4-prices-2026-11-14.html, frame by frame: the Basis and Hub
// menus (Worth header and Items toolbar), the hub line (its refusals, the source help, its note), the cell tooltips, the legend, the details panel, and
// the CSS the board adds (its third <style>) in static/style.css. Shapes: tag, classes (board-only `bd-*` dropped), roles and aria values, nesting; then every text run.
// Frame facts the plugin cannot draw: the board's tooltips are chrome (`bd-tip`), the plugin's are `title`; `.as-hbox` is the board's layout wrapper (the popover is a
// child of the shell root, which is positioned); the menu frames repeat the basis menu in two places (the same markup, compared once per frame).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, byClass, elements, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createPricePrefs, type PrefsState } from '../src/view/prefs.js';
import { createFilterBar } from '../src/view/filterbar.js';
import { createShell } from '../src/view/shell.js';
import { createStatusView } from '../src/view/status.js';
import { openHubHelp } from '../src/view/hubhelp.js';
import { createWorthView, type WorthModel } from '../src/view/worth.js';
import { createDetails, type DetailData, type DetailsClient, type DetailsEnv } from '../src/view/details.js';
import { createHistoryView } from '../src/view/history.js';
import { legendTexts } from '../src/pages/worth-page.js';
import { statusModel, type HubLineInput, type StatusInput, type StatusRow } from '../src/logic/statusline.js';
import { S27, S50, S51 } from '../src/strings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const board = loadBoard('m4-prices');
const frame = (cap: string): BNode => frameByCaption(board, cap).root;
const OPTS = { ids: false };
const sameShape = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(diffShapes(shapeOfBoard(want, OPTS), shapeOfFake(got, OPTS)), [], what);
const sameText = (want: BNode, got: FakeNode, what: string): void => assert.deepEqual(textsOf(got), textsOf(want), what);
const MIN = 60_000, H = 3_600_000;
const at = (hm: string): number => Date.parse(`2026-11-02T${hm}:00Z`);
const NOW = at('14:40');

// ---- CSS ----------------------------------------------------------------------------------------------------------------------
test('CSS: the rules of the board\'s third <style> ("new for M4") are in static/style.css, byte for byte apart from the board-only .bd-* rules', async () => {
  const port: any = await import(pathToFileURL(join(root, 'scripts', 'port-css.mjs')).href);
  const html = readFileSync(join(root, 'design', 'board-m4-prices-2026-11-14.html'), 'utf8');
  const third = port.styles(html)[2] as string;
  const rules = port.splitRules(third) as Array<{ text: string; prelude: string }>;
  const ported = rules.filter((r) => port.portable(r)), chrome = rules.filter((r) => !port.portable(r));
  assert.deepEqual(ported.map((r) => r.prelude.slice(0, 22)).slice(0, 4), ['.as-prefs', '.as-pref', '.as-pref[hidden]', '.as-pref .as-menu']);
  assert.ok(ported.length >= 10, `${ported.length} rules ported`);
  assert.ok(chrome.every((r) => /^\.bd-/.test(r.prelude)), 'only board chrome stays out');
  const css = readFileSync(join(root, 'static', 'style.css'), 'utf8');
  const from = css.indexOf('/* board: m4-prices');
  assert.ok(from > 0);
  const next = css.indexOf('/* board: ', from + 1); // a later board's section follows (m4-orders)
  assert.equal(css.slice(from, next < 0 ? undefined : next).split('\n').slice(1).join('\n').trim(), ported.map((r) => r.text).join('\n'), 'the section is exactly the ported rules, in order');
});

test('CSS: the narrow rule overrides the shared 150 px text column on purpose and comes after it', () => {
  const css = readFileSync(join(root, 'static', 'style.css'), 'utf8').replace(/\s+/g, '');
  const old = css.indexOf('@container(width<480px){.as-sline>.as-stext{flex:110;min-width:0}}'.replace(/\s+/g, ''));
  const mine = css.indexOf('@container(width<480px){.as-sline>.as-stext{flex:11calc(100%-24px)}}');
  assert.ok(old > 0 && mine > old);
});

// ---- the Basis and Hub menus ----------------------------------------------------------------------------------------------------------------------
const AGES = { jita: NOW - 12 * MIN, amarr: NOW - 8 * H, dodixie: NOW - 14 * MIN, rens: NOW - 11 * MIN, hek: NOW - 13 * MIN };
const state = (basis: PrefsState['basis'], hub: PrefsState['hub'] = 'jita'): PrefsState => ({ basis, hub, ages: AGES });
function prefs(s: PrefsState, onChoose: (b: string, h: string) => void = () => {}) {
  const { doc } = makeDom();
  const host = doc.createElement('div');
  const p = createPricePrefs(doc, { onChoose: (b, h) => onChoose(b, h), now: () => NOW });
  host.appendChild(p.root);
  p.render(s);
  return { doc, p };
}
const prefsOf = (f: BNode): BNode => findAll(f, 'as-prefs')[0]!;

test('S49-1: the Basis menu on the ESI basis; the Hub control is hidden and draws only its label', () => {
  const { p } = prefs(state('esi_average'));
  p.basisButton().click();
  const want = prefsOf(frame('S49-1'));
  sameShape(want, p.root, 'S49-1 shape');
  sameText(want, p.root, 'S49-1 text');
  assert.equal(p.hubButton(), null);
  assert.equal(byClass(p.root, 'as-pref')[1]!.hasAttribute('hidden'), true);
});

test('S49-2: the Hub menu with each hub\'s age (Amarr is the older one)', () => {
  const { p } = prefs(state('hub_sell'));
  p.hubButton()!.click();
  const want = prefsOf(frame('S49-2'));
  sameShape(want, p.root, 'S49-2 shape');
  sameText(want, p.root, 'S49-2 text');
});

test('S49-3: the Basis menu with a hub basis; S49-4 and S49-5: the toolbar controls at rest (Hub best buy at Rens, Hub best sell at Hek)', () => {
  const a = prefs(state('hub_sell', 'jita'));
  a.p.basisButton().click();
  sameShape(prefsOf(frame('S49-3')), a.p.root, 'S49-3 shape');
  sameText(prefsOf(frame('S49-3')), a.p.root, 'S49-3 text');
  const b = prefs(state('hub_buy', 'rens'));
  sameShape(prefsOf(frame('S49-4')), b.p.root, 'S49-4 shape');
  sameText(prefsOf(frame('S49-4')), b.p.root, 'S49-4 text');
  const c = prefs(state('hub_sell', 'hek'));
  sameShape(prefsOf(frame('S49-5')), c.p.root, 'S49-5 shape');
  sameText(prefsOf(frame('S49-5')), c.p.root, 'S49-5 text');
});

test('S49 keyboard: Down opens with the focus on the checked item; Up and Down wrap, Home and End jump; Enter picks and closes; Esc closes to the button; Tab closes', () => {
  const picks: string[] = [];
  const { doc, p } = prefs(state('hub_sell'), (b, h) => picks.push(`${b}/${h}`));
  const press = (n: FakeNode, key: string) => n.fire('keydown', { key, stopPropagation() {} } as never);
  const btn = p.basisButton();
  btn.focus();
  press(btn, 'ArrowDown');
  assert.equal(p.openMenu(), 'basis');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  const items = byClass(p.root, 'as-mi');
  assert.equal((doc as { activeElement: unknown }).activeElement, items[1], 'the checked item (Hub best sell) has the focus');
  press(items[1]!, 'ArrowDown'); assert.equal(doc.activeElement, items[2]);
  press(items[2]!, 'ArrowDown'); assert.equal(doc.activeElement, items[0], 'wraps to the first');
  press(items[0]!, 'ArrowUp'); assert.equal(doc.activeElement, items[2], 'wraps to the last');
  press(items[2]!, 'Home'); assert.equal(doc.activeElement, items[0]);
  press(items[0]!, 'End'); assert.equal(doc.activeElement, items[2]);
  press(items[2]!, 'Escape');
  assert.equal(p.openMenu(), null);
  assert.equal(doc.activeElement, btn, 'Esc: the focus is on the button again');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  press(btn, 'ArrowDown');
  press(byClass(p.root, 'as-mi')[2]!, 'Enter');
  assert.deepEqual(picks, ['hub_buy/jita']);
  assert.equal(p.openMenu(), null);
  assert.equal(doc.activeElement, btn);
  // Tab leaves: the menu closes and the focus is on the button (Tab goes on from there)
  press(btn, 'ArrowDown');
  press(byClass(p.root, 'as-menu')[0]!, 'Tab'); // the Tab listener sits on the menu (the fake does not bubble)
  assert.equal(p.openMenu(), null);
  assert.equal(doc.activeElement, btn);
});

test('S49: a click on the button opens and closes its menu; a pick of the Hub menu keeps the basis; choosing a hub basis shows the Hub control', () => {
  const picks: string[] = [];
  const { p } = prefs(state('esi_average'), (b, h) => picks.push(`${b}/${h}`));
  p.basisButton().click();
  p.basisButton().click();
  assert.equal(p.openMenu(), null);
  p.basisButton().click();
  byClass(p.root, 'as-mi')[1]!.click();
  assert.deepEqual(picks, ['hub_sell/jita']);
  p.render(state('hub_sell'));
  assert.notEqual(p.hubButton(), null);
  p.hubButton()!.click();
  byClass(p.root, 'as-mi')[2]!.click();
  assert.deepEqual(picks, ['hub_sell/jita', 'hub_sell/dodixie']);
});

test('S49: a repaint after a pick keeps the focus on the button that had it', () => {
  const { doc, p } = prefs(state('esi_average'));
  p.basisButton().focus();
  p.render(state('hub_sell'));
  assert.equal(doc.activeElement, p.basisButton());
});

test('S49-3 / S49-4: in the Items toolbar the controls sit between the count and `+ Filter` (with and without a filter)', () => {
  const { doc } = makeDom();
  const count = doc.createElement('span'); count.setAttribute('class', 'as-count');
  const bar = createFilterBar(doc, { count, labels: { col: () => '', place: () => '' }, onAdd() {}, onAddAny() {}, onClear() {}, onEdit() {}, onRemove() {}, onSave() {}, onLoad() {} } as never);
  const p = createPricePrefs(doc, { onChoose() {}, now: () => NOW });
  bar.setPrefs(p.root);
  p.render(state('hub_buy', 'rens'));
  const kids = (bar.viewbar as FakeNode).childNodes.map((c) => c.getAttribute('class'));
  assert.deepEqual(kids, ['as-count', 'as-prefs', 'as-vb-r']);
  const want = findAll(frame('S49-4'), 'as-viewbar')[0]!;
  assert.deepEqual(kids, findAll(frame('S49-4'), 'as-viewbar')[0]!.kids.filter((k) => k.tag !== '#text').map((k) => k.attrs.class), 'the board\'s order');
  bar.set({ all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'x' } }] } as never);
  assert.deepEqual((bar.viewbar as FakeNode).childNodes.map((c) => c.getAttribute('class')), ['as-count', 'as-prefs'], 'with a filter the view bar has no vb-r');
});

// ---- S50 ----------------------------------------------------------------------------------------------------------------------
const six = (): StatusRow[] => Array.from({ length: 6 }, (_, i) => ({ ownerCharId: i + 1, kind: 'assets', subjectId: i + 1, state: 'ok', nextDueAt: at('15:20'), lastOkAt: at('14:20'), lastTryAt: at('14:20'), errorCode: null, errorNote: null }) as StatusRow);
const names = new Map([1, 2, 3, 4, 5, 6].map((i) => [i, `Char ${i}`] as [number, string]));
const hubLine = (h: Partial<HubLineInput>): HubLineInput => ({ key: 'jita', side: 'sell', asOf: NOW - 12 * MIN, phase: 'idle', retryAt: null, now: NOW, refusal: null, ...h });
const statusInput = (hub: HubLineInput | null, o: Partial<StatusInput> = {}): StatusInput => ({
  rows: six(), price: { fetchedAt: at('14:28'), nextDueAt: at('15:28'), errorCode: null }, names, now: NOW, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false,
  cycle: null, running: new Set(), upToDate: null, hub, ...o,
});
function status(onAction: { refresh?: () => void; about?: (l: unknown) => void } = {}) {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  const view = createStatusView(doc, shell, { onDetails() {}, onPricesNow() { calls.push('try-now'); }, onHubRefresh: onAction.refresh ?? (() => calls.push('refresh')), onAbout: onAction.about ?? (() => calls.push('about')) });
  const calls: string[] = [];
  return { doc, shell, view, calls };
}
const hubStatuses = (cap: string): BNode[] => findAll(frame(cap), 'as-status');
const secondLine = (n: BNode): BNode => n.kids.filter((k) => k.tag === 'p')[1]!;

test('S50-1: the six hub lines (loading, fresh, stale, failed, none yet, one hub older) equal the board and replace the S26 line', () => {
  const lines: Array<[string, Partial<HubLineInput>]> = [
    ['loading', { asOf: null, phase: 'loading' }],
    ['fresh', {}],
    ['stale', { asOf: at('07:20') }],
    ['failed', { asOf: at('13:05'), phase: 'failed', retryAt: at('14:35') }],
    ['none yet', { asOf: null }],
    ['one hub older', { key: 'amarr', asOf: at('06:40') }],
  ];
  const want = hubStatuses('S50-1');
  assert.equal(want.length, lines.length);
  lines.forEach(([name, h], i) => {
    const m = status();
    m.view.update(statusInput(hubLine(h)));
    const got = m.shell.status as FakeNode;
    assert.equal(got.childNodes.length, 2, `${name}: the sync line and one price line (the S26 line is replaced)`);
    sameShape(secondLine(want[i]!), got.childNodes[1]!, `${name} shape`);
    sameText(secondLine(want[i]!), got.childNodes[1]!, `${name} text`);
    assert.doesNotMatch(textsOf(got).join(' '), /ESI average, fetched|Try now/, name);
  });
});

test('S50: the two refusal lines (a plain line, no button) equal the board', () => {
  const want = hubStatuses('S50-2');
  const cases: Array<[string, Partial<HubLineInput>]> = [['fresh', { refusal: { kind: 'fresh', at: at('14:35') } }], ['retry later', { refusal: { kind: 'retry', at: at('14:36') } }]];
  cases.forEach(([name, h], i) => {
    const m = status();
    m.view.update(statusInput(hubLine(h)));
    const line = (m.shell.status as FakeNode).childNodes[1]!;
    sameShape(secondLine(want[i]!), line, `${name} shape`);
    sameText(secondLine(want[i]!), line, `${name} text`);
    assert.equal(byClass(line, 'as-btn').length + byClass(line, 'as-link').length, 0, 'no button, no link');
  });
});

test('S50-3: the narrow frame has the same markup as the wide ones (the wrap is the CSS rule)', () => {
  const want = hubStatuses('S50-3');
  const m = status();
  m.view.update(statusInput(hubLine({ asOf: at('07:20') })));
  sameShape(secondLine(want[0]!), (m.shell.status as FakeNode).childNodes[1]!, 'stale narrow');
});

test('S50: Refresh and About these prices call back; a hub basis has no Try now; the ESI basis keeps the S26 line and its Try now', () => {
  const m = status();
  m.view.update(statusInput(hubLine({ asOf: at('07:20') })));
  const line = (m.shell.status as FakeNode).childNodes[1]!;
  byClass(line, 'as-btn')[0]!.click();
  byClass(line, 'as-link')[0]!.click();
  assert.deepEqual(m.calls, ['refresh', 'about']);
  const esi = status();
  esi.view.update(statusInput(null, { price: { fetchedAt: at('02:00'), nextDueAt: at('15:28'), errorCode: null } }));
  const l2 = (esi.shell.status as FakeNode).childNodes[1]!;
  assert.match(textsOf(l2).join(' '), /^Prices: ESI average/);
  byClass(l2, 'as-btn')[0]!.click();
  assert.deepEqual(esi.calls, ['try-now']);
});

test('S50: the line words age and time from the hub\'s own table time; stale beyond priceStaleHours; a buy basis says best buy; a UTC basis draws <time>', () => {
  const m = status();
  m.view.update(statusInput(hubLine({ side: 'buy', key: 'rens', asOf: NOW - 3 * H })));
  assert.equal(textsOf((m.shell.status as FakeNode).childNodes[1]!)[0], 'Prices: Rens best buy, 3 h old.');
  const fresh = statusModel(statusInput(hubLine({ asOf: NOW - 6 * H }), { staleHours: 6 }));
  assert.equal(fresh.lines[1]!.tone, undefined, 'exactly priceStaleHours old is not stale yet');
  const stale = statusModel(statusInput(hubLine({ asOf: NOW - 6 * H - 1 }), { staleHours: 6 }));
  assert.equal(stale.lines[1]!.tone, 'warn');
  const utc = status();
  utc.view.update(statusInput(hubLine({ asOf: at('07:20') }), { basis: 'utc' }));
  assert.equal(byClass((utc.shell.status as FakeNode).childNodes[1]!, 'as-stext')[0]!.childNodes.filter((c) => c.tagName === 'time').length, 1);
});

test('S50-4: the source help is a dialog popover, a child of the shell root; Esc closes it and the focus goes back to the link', () => {
  const m = status();
  m.view.update(statusInput(hubLine({})));
  const link = byClass(m.shell.status as FakeNode, 'as-link')[0]!;
  link.focus();
  const help = openHubHelp(m.doc, { host: m.shell.root, before: m.shell.announcer.region, anchor: link, link: () => link });
  const want = findAll(frame('S50-4'), 'as-hlp')[0]!;
  sameShape(want, help.root, 'help shape');
  sameText(want, help.root, 'help text');
  assert.equal((m.shell.root as FakeNode).childNodes.includes(help.root), true);
  m.doc.focusLog.length = 0;
  (m.doc as unknown as { fire(t: string): void }).fire('keydown');
  const ev = { key: 'Escape', preventDefault() {}, stopPropagation() {} };
  for (const f of (m.doc as unknown as { listeners: Map<string, Array<(e: unknown) => void>> }).listeners.get('keydown') ?? []) f(ev);
  assert.equal(help.isOpen, false);
  assert.equal((m.shell.root as FakeNode).childNodes.includes(help.root), false);
  assert.equal(m.doc.activeElement, link);
});

// ---- S50-5: the S27 note ------------------------------------------------------------------------------------------------------
test('S50-5: the History tab says the value history uses the ESI average whatever price basis is picked: the same note on every basis', () => {
  const want = findAll(frame('S50-5'), 'as-note')[0]!;
  assert.equal(textsOf(want)[0], S27.notes.basis);
  const { doc } = makeDom();
  const view = createHistoryView(doc, { onRange() {}, onLines() {}, onView() {}, announce() {}, basisNote: true }) as never as { root: FakeNode; setModel(m: unknown): void };
  const DAY = 86_400_000, start = Math.floor(NOW / DAY) * DAY;
  const buckets = Array.from({ length: 40 }, (_, i) => ({
    start: start - (39 - i) * DAY, kind: 'day', missing: 0, lines: { items: 4e11 + i, wallet: null, sellOrders: null, escrow: null, contracts: null },
    counts: { items: { items: 100, priced: 96 }, sellOrders: { items: 0, priced: 0 }, contracts: { items: 0, priced: 0 } },
  }));
  const m = { range: '90d', on: { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true }, view: 'chart', boundary: null, appliedDays: 90, firstPointAt: buckets[0]!.start, pointCount: 40, historyHours: 960, time: { basis: 'local', now: NOW, timeZone: 'UTC' }, width: 1000, buckets };
  view.setModel(m);
  const notes = textsOf(byClass(view.root, 'as-wnotes')[0]!);
  assert.ok(notes.includes(S27.notes.basis), notes.join(' | '));
});

// ---- S51 ----------------------------------------------------------------------------------------------------------------------
import { ListEngine, stubTreeRunner } from '../src/worker/engine.js';
import { createQueryRunner } from '../src/worker/runners.js';
import { BIT_COPY } from '../src/worker/columns.js';
import type { HolderChunkMsg, Msg, RowOut, DetailMsg } from '../src/worker/protocol.js';
import type { HubFeed } from '../src/store/hub-basis.js';
import { T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const WNOW = 1_800_000_000_000;
const JITA_ST = 60003760;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
/** Rows by item id: 1 Tritanium (hub price), 2 Shield Extender (no hub price: ESI average), 3 Laser (average 0: adjusted price), 4 a blueprint copy, 5 an unknown type (no price at all), 6 custom price. */
function worker(feed: HubFeed | null, o: { custom?: boolean } = {}): ListEngine {
  const e = new ListEngine(createQueryRunner(), stubTreeRunner);
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: WNOW });
  e.run({ type: 'places', roots: [{ id: JITA_ST, kind: 'station', label: 'Jita IV', systemId: 30000142 }] });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: WNOW }] });
  e.run({
    type: 'prices', typeIds: Int32Array.of(T.tritanium, T.shieldExtender, T.laser), average: Float64Array.of(5, 100, 0), adjusted: Float64Array.of(4, 90, 40),
    fetchedAt: WNOW - H, staleHours: 6, failed: false, custom: o.custom ? [{ typeId: T.drake, variant: 'item', isk: 77, setAt: WNOW - H }] : [], ...(feed ? { hub: feed } : {}),
  } as Msg);
  e.run({ type: 'settings', timeBasis: 'utc', staleHours: 6, now: WNOW });
  const rows = [{ id: 1, type: T.tritanium, qty: 1000 }, { id: 2, type: T.shieldExtender, qty: 2 }, { id: 3, type: T.laser, qty: 10 }, { id: 4, type: T.drake, qty: 1 }, { id: 5, type: T.missing, qty: 3 }];
  const n = rows.length;
  const chunk: HolderChunkMsg = {
    type: 'holder-chunk', gen: 1, holder: 0, itemId: Float64Array.from(rows, (r) => r.id), typeId: Int32Array.from(rows, (r) => r.type), quantity: Float64Array.from(rows, (r) => r.qty),
    locationId: new Float64Array(n).fill(JITA_ST), rootId: new Float64Array(n).fill(JITA_ST), rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: ['Hangar'],
    bits: Uint8Array.from(rows, (r) => (r.id === 4 && !o.custom ? BIT_COPY : 0)), depth: new Uint8Array(n), names: [],
  };
  e.run({ type: 'load-begin', gen: 1, total: n }); e.run(chunk); e.run({ type: 'load-end', gen: 1 });
  e.run({ type: 'query', gen: 2, sort: [{ col: 'itemId', dir: 'asc' }] } as Msg);
  return e;
}
const hubFeed = (side: 'hub_sell' | 'hub_buy', ageMs: number, key: 'jita' | 'amarr' = 'jita'): HubFeed => ({
  basis: side, hub: key, table: { asOf: WNOW - ageMs, typeIds: Int32Array.of(T.tritanium), price: Float64Array.of(4.08) },
});
const cellRows = (e: ListEngine): RowOut[] => (e.run({ type: 'window', gen: 2, start: 0, count: 5, cols: ['name', 'price', 'value'] } as Msg)[0] as unknown as { rows: RowOut[] }).rows;
const valueTitle = (r: RowOut): string | null => r.titles[2] ?? null;

test('S51-1: the cell tooltips of a hub basis: fresh, estimated (average, adjusted), missing; custom and copy keep theirs', () => {
  const rows = cellRows(worker(hubFeed('hub_sell', 12 * MIN), {}));
  assert.equal(valueTitle(rows[0]!)?.split('\n')[0], 'Jita best sell, 12 min old.');
  assert.equal(valueTitle(rows[0]!)?.split('\n')[1], '4,080 ISK', 'the full figure stays on the second line');
  assert.equal(valueTitle(rows[1]!)?.split('\n')[0], 'No sell orders at Jita: ESI average used.');
  assert.equal(valueTitle(rows[2]!)?.split('\n')[0], 'No sell orders at Jita: ESI adjusted price used.');
  assert.equal(rows[3]!.state, 'estimated');
  assert.equal(valueTitle(rows[3]!), '0 ISK', 'a blueprint copy keeps its own cell (no hub text)');
  assert.equal(valueTitle(rows[4]!)?.split('\n')[0], 'No price: no Jita orders and no ESI average.');
  const custom = cellRows(worker(hubFeed('hub_sell', 12 * MIN), { custom: true }));
  assert.equal(custom[3]!.state, 'custom');
  assert.equal(valueTitle(custom[3]!), '77 ISK', 'a custom price has no hub text');
});

test('S51-2: a stale table says older than 6 h with the hub\'s own time; the buy side and another hub are named', () => {
  const stale = cellRows(worker(hubFeed('hub_sell', 7 * H + 20 * MIN)));
  assert.equal(valueTitle(stale[0]!)?.split('\n')[0], 'Jita best sell from 00:40 UTC, older than 6 h.');
  assert.equal(stale[0]!.state, 'stale');
  assert.equal(valueTitle(stale[1]!)?.split('\n')[0], 'No sell orders at Jita: ESI average used.', 'the fallback is estimated, not stale');
  const buy = cellRows(worker(hubFeed('hub_buy', 3 * H, 'amarr')));
  assert.equal(valueTitle(buy[0]!)?.split('\n')[0], 'Amarr best buy, 3 h old.');
  assert.equal(valueTitle(buy[1]!)?.split('\n')[0], 'No buy orders at Amarr: ESI average used.');
});

test('S51: no table held, or the ESI basis, leaves every cell tooltip as it was (the full figure only)', () => {
  for (const feed of [null, { basis: 'hub_sell', hub: 'jita', table: null } as HubFeed]) {
    const rows = cellRows(worker(feed));
    assert.equal(valueTitle(rows[0]!), '5,000 ISK');
    assert.equal(valueTitle(rows[1]!), '200 ISK');
  }
});

test('S51-4 / S51-5: the legend names the hub and side for a hub basis; the ESI legend is unchanged; no table = the ESI legend', () => {
  const time = { basis: 'local' as const, now: NOW, timeZone: 'UTC' };
  const li = { fetchedAt: NOW - 12 * MIN, customCount: 0, customSetAt: null };
  const hub = legendTexts(li, { staleHours: 6, time, hub: { basis: 'hub_sell', hub: 'jita', asOf: NOW - 12 * MIN } });
  const staleHub = legendTexts(li, { staleHours: 6, time, hub: { basis: 'hub_sell', hub: 'jita', asOf: at('07:20') } });
  const legend = { ...hub, stale: staleHub.stale, staleTitle: staleHub.staleTitle, custom: 'Your price, set 2 Nov 14:20.' };
  const want13 = findAll(frame('S51-4'), 'as-wleg')[0]!;
  const render = (l: typeof legend): FakeNode => {
    const { doc } = makeDom();
    const v = createWorthView(doc, { onLine() {}, onBy() {}, onCustomPrices() {} });
    v.render({ total: null, partial: false, coverage: null, lines: { items: null, wallet: null, sellOrders: null, escrow: null, contracts: null }, on: { items: true, wallet: true, sellOrders: true, escrow: true, contracts: true }, by: 'owner', rows: [], notes: [], customCount: 0, legend: l } as WorthModel);
    return byClass(v.root as FakeNode, 'as-wleg')[0]!;
  };
  const got = render(legend);
  sameShape(want13, got, 'S51-4 shape');
  sameText(want13, got, 'S51-4 text');
  assert.equal(staleHub.stale, 'Jita best sell from 07:20, older than 6 h.');
  // The ESI legend keeps its rows
  const esiStale = legendTexts({ ...li, fetchedAt: at('07:20') }, { staleHours: 6, time });
  const esi = legendTexts(li, { staleHours: 6, time });
  const want14 = findAll(frame('S51-5'), 'as-wleg')[0]!;
  const got14 = render({ ...esi, stale: esiStale.stale, staleTitle: esiStale.staleTitle, custom: 'Your price, set 2 Nov 14:20.' });
  sameShape(want14, got14, 'S51-5 shape');
  sameText(want14, got14, 'S51-5 text');
  // a hub basis with no table for the hub: the ESI rows, as the cells show their ESI states
  assert.deepEqual(legendTexts(li, { staleHours: 6, time, hub: { basis: 'hub_sell', hub: 'jita', asOf: null } }), esi);
  // a legend for the buy side and another hub
  const buy = legendTexts(li, { staleHours: 6, time, hub: { basis: 'hub_buy', hub: 'rens', asOf: NOW - 3 * H } });
  assert.equal(buy.fresh, 'Rens best buy, 3 h old.');
  assert.deepEqual(buy.estimated?.slice(0, 2), ['No buy orders at Rens: ESI average used.', 'No buy orders at Rens: ESI adjusted price used.']);
  assert.equal(buy.missing, 'No price: no Rens orders and no ESI average.');
});

// ---- S51-6 details ------------------------------------------------------------------------------------------------------------
function detail(o: Partial<DetailData> & { name: string; price: string; value: string }): DetailData {
  const cells: Record<string, string> = { name: o.name, quantity: '2', price: o.price, value: o.value, volume: '1 m³', group: 'G', category: 'C', owner: 'Aster Quill', place: 'Kessra IV - Moon 3 - Sample Logistics Depot', container: '', flag: '', single: '–', copy: '–', itemId: '1' };
  return {
    row: 0, itemId: 1, typeId: 34, state: 'fresh', cells, labels: {}, titles: {}, quantity: 2, single: false, copy: false, customName: null,
    owner: { holder: 0, ownerId: 1, name: 'Aster Quill', dataAsOf: NOW }, attention: false, unitVolume: 1, place: null,
    hub: { key: 'jita', side: 'sell', asOf: NOW - 12 * MIN }, ...o,
  } as DetailData;
}
async function panel(f: DetailData, env: Partial<DetailsEnv> = {}): Promise<FakeNode> {
  const { doc } = makeDom();
  const body = doc.createElement('div');
  const client: DetailsClient = { async detail() { return f; }, async find() { return f; } };
  const d = createDetails(doc, { body, client, env: { time: () => ({ basis: 'local', now: NOW, timeZone: 'UTC' }), priceFetchedAt: () => NOW - 40 * MIN, customSetAt: () => null, staleHours: () => 6, ...env } });
  await d.open(0);
  return byClass(body, 'as-detail')[0]!;
}
const dd = (n: FakeNode, label: string): FakeNode => { const kids = byClass(n, 'as-dl')[0]!.childNodes; return kids[kids.findIndex((k) => k.tagName === 'dt' && k.textContent === label) + 1]!; };
const wantDd = (a: BNode, label: string): BNode => { const dl = findAll(a, 'as-dl')[0]!.kids.filter((k) => k.tag !== '#text'); return dl[dl.findIndex((k) => k.tag === 'dt' && textsOf(k)[0] === label) + 1]!; };

test('S51-6: the details panel under a hub basis: Price reason from the hub, Value mark, the new Market row after Value (fresh, estimated, missing)', async () => {
  const [a1, a2, a3] = findAll(frame('S51-6'), 'as-detail');
  const fresh = await panel(detail({ name: 'Tritanium', price: '4.08', value: '9.8 M', state: 'fresh', via: { hub: 'jita', side: 'sell', from: 'hub' }, market: { forSale: 18_400_000, wanted: 2_100_000 } }));
  const est = await panel(detail({ name: 'Gnosis', price: '~700,000,000', value: '~1.4 B', state: 'estimated', via: { hub: 'jita', side: 'sell', from: 'average' }, market: { forSale: 0, wanted: 3 } }));
  const none = await panel(detail({ name: 'Unknown type 99001234', price: '–', value: '–', state: 'missing', market: null }));
  for (const [want, got, name] of [[a1!, fresh, 'fresh'], [a2!, est, 'estimated'], [a3!, none, 'missing']] as const) {
    for (const label of ['Price', 'Value']) {
      sameShape(wantDd(want, label), dd(got, label), `${name} ${label} shape`);
      sameText(wantDd(want, label), dd(got, label), `${name} ${label} text`);
    }
    assert.equal(dd(got, 'Market').textContent, textsOf(wantDd(want, 'Market'))[0], `${name} Market`);
    const labels = byClass(got, 'as-dl')[0]!.childNodes.filter((k) => k.tagName === 'dt').map((k) => k.textContent);
    assert.equal(labels[labels.indexOf('Value') + 1], 'Market', 'Market follows Value');
  }
});

test('S51-6: the details reason follows `via`: stale hub, adjusted fallback, ESI basis (no Market row, the ESI wording), no table (the ESI wording)', async () => {
  const reason = async (f: DetailData): Promise<string> => byClass(dd(await panel(f), 'Price'), 'as-hist').length === 0 ? (dd(await panel(f), 'Price').childNodes[1]?.textContent ?? '') : '';
  const base = { name: 'X', price: '1', value: '2' };
  assert.equal(await reason(detail({ ...base, state: 'stale', hub: { key: 'jita', side: 'sell', asOf: at('07:20') - (NOW - at('14:40')) }, via: { hub: 'jita', side: 'sell', from: 'hub' } })), 'Jita best sell from 07:20, older than 6 h');
  assert.equal(await reason(detail({ ...base, state: 'estimated', via: { hub: 'jita', side: 'buy', from: 'adjusted' }, hub: { key: 'jita', side: 'buy', asOf: NOW } })), 'No buy orders at Jita: ESI adjusted price used');
  assert.equal(await reason(detail({ ...base, state: 'estimated', via: { hub: 'jita', side: 'sell', from: 'average' } })), 'No sell orders at Jita: ESI average used');
  const esi = detail({ ...base, state: 'fresh', hub: null });
  assert.equal(await reason(esi), 'ESI average, fetched 40 min ago');
  assert.equal(byClass(await panel(esi), 'as-dl')[0]!.childNodes.some((k) => k.textContent === 'Market'), false);
  const adjusted = detail({ ...base, state: 'estimated', hub: null });
  assert.equal(await reason(adjusted), 'ESI adjusted price: there is no average for this item');
  const copy = detail({ ...base, state: 'estimated', copy: true, hub: { key: 'jita', side: 'sell', asOf: NOW }, market: null });
  assert.equal(await reason(copy), 'Blueprint copy: valued at 0 ISK until you set a price', 'a copy keeps its wording under a hub basis');
});

test('the details data carries via and hub from the Worker; a custom price or a copy has no via', () => {
  const e = worker(hubFeed('hub_sell', 12 * MIN));
  const fields = (row: number) => (e.run({ type: 'detail', gen: 9, row } as Msg)[0] as DetailMsg).fields as { via: unknown; hub: unknown };
  assert.deepEqual(fields(0).via, { hub: 'jita', side: 'sell', from: 'hub' });
  assert.deepEqual(fields(1).via, { hub: 'jita', side: 'sell', from: 'average' });
  assert.deepEqual(fields(2).via, { hub: 'jita', side: 'sell', from: 'adjusted' });
  assert.equal(fields(3).via, null);
  assert.equal(fields(4).via, null);
  assert.deepEqual(fields(0).hub, { key: 'jita', side: 'sell', asOf: WNOW - 12 * MIN });
  assert.equal((e.run({ type: 'detail', gen: 9, row: 0 } as Msg)[0] as DetailMsg).fields !== undefined, true);
  const esi = worker(null);
  const f = (esi.run({ type: 'detail', gen: 9, row: 0 } as Msg)[0] as DetailMsg).fields as { via: unknown; hub: unknown };
  assert.deepEqual([f.via, f.hub], [null, null]);
});

// ---- the controller (basis, hub) --------------------------------------------------------------------------------------------------
import { createPriceBasis, type HubRefreshAnswer } from '../src/pages/price-basis.js';
import { openFresh } from './store-util.js';
import { unavailableHubTablePort } from '../src/ports.js';
import { fakeHost } from './fakes/host.js';
import { openStore } from '../src/store/store.js';
import { EventBus } from '../src/sync/events.js';
import { createBusinessPage } from '../src/pages/business-page.js';
import { setBasisBatch } from '../src/store/hub-basis.js';
import { seedWorth, worthFixture, CHAR_A, CHAR_B, T0 } from './fixtures/worth.js';

async function ctl(answer: HubRefreshAnswer | (() => HubRefreshAnswer) = { ok: false, reason: 'unavailable' }) {
  const { db, store } = await openFresh();
  let changed = 0;
  const c = createPriceBasis({ store, onChanged: () => { changed++; }, refresh: async () => (typeof answer === 'function' ? answer() : answer) });
  await c.load();
  const stamp = (asOfSec: number): void => { db.raw.prepare("INSERT OR REPLACE INTO hub_price (hub, type_id, sell, buy, sell_volume, buy_volume, as_of) VALUES ('jita', 34, 5, 4, 1, 1, ?)").run(asOfSec); };
  return { db, c, stamp, changed: () => changed, set(a: HubRefreshAnswer) { answer = a; } };
}

test('S49 controller: choose writes the meta, reads it back, tells the page once; the same choice does nothing', async () => {
  const k = await ctl();
  assert.equal(k.c.line(NOW), null, 'the ESI basis has no hub line');
  await k.c.choose('hub_buy', 'rens');
  assert.deepEqual([k.c.state().basis, k.c.state().hub, k.changed()], ['hub_buy', 'rens', 1]);
  assert.deepEqual(k.db.raw.prepare("SELECT key, value FROM meta WHERE key LIKE '%basis%' OR key LIKE '%hub%' ORDER BY key").all().map((r) => (r as { value: string }).value).sort(), ['hub_buy', 'rens']);
  await k.c.choose('hub_buy', 'rens');
  assert.equal(k.changed(), 1);
  assert.equal(k.c.line(NOW)?.side, 'buy');
});

test('S50 controller: the Wave A port answers unavailable; Refresh changes nothing and never calls the host', async () => {
  const k = await ctl(); // no `refresh` over a real port: unavailable
  await k.c.choose('hub_sell', 'jita');
  const before = k.c.line(NOW);
  await k.c.refresh();
  assert.deepEqual(k.c.line(NOW), before);
  assert.deepEqual(await unavailableHubTablePort.get(), { ok: false, reason: 'unavailable' });
});

test('S50 controller: the two refusals stay until the next press, a basis change, a new table or leaving the tab; no timer is set', async () => {
  const timers: unknown[] = [];
  const st = globalThis.setTimeout, si = globalThis.setInterval;
  (globalThis as { setTimeout: unknown }).setTimeout = (...a: unknown[]) => { timers.push(a); return 0; };
  (globalThis as { setInterval: unknown }).setInterval = (...a: unknown[]) => { timers.push(a); return 0; };
  try {
    const k = await ctl({ ok: false, reason: 'fresh', nextAt: NOW + 5 * MIN });
    k.stamp(Math.floor(NOW / 1000) - 600);
    await k.c.choose('hub_sell', 'jita');
    await k.c.refresh();
    assert.deepEqual(k.c.line(NOW)?.refusal, { kind: 'fresh', at: NOW + 5 * MIN });
    k.set({ ok: false, reason: 'retry_later', retryAt: NOW + 9 * MIN });
    await k.c.refresh();
    assert.deepEqual(k.c.line(NOW + 60 * MIN)?.refusal, { kind: 'retry', at: NOW + 9 * MIN }, 'the next press replaces it; time passing does not clear it');
    k.c.leave();
    assert.equal(k.c.line(NOW)?.refusal, null, 'leaving the tab clears it');
    await k.c.refresh();
    assert.notEqual(k.c.line(NOW)?.refusal, null);
    await k.c.choose('hub_buy', 'jita');
    assert.equal(k.c.line(NOW)?.refusal, null, 'a basis change clears it');
    await k.c.refresh();
    assert.notEqual(k.c.line(NOW)?.refusal, null);
    k.stamp(Math.floor(NOW / 1000) - 60);
    await k.c.load();
    assert.equal(k.c.line(NOW)?.refusal, null, 'a new table clears it');
    assert.equal(timers.length, 0, 'no timer anywhere');
  } finally { globalThis.setTimeout = st; globalThis.setInterval = si; }
});

// ---- the Orders footer on the page ---------------------------------------------------------------------------------------------
test('Orders (page): with a stored hub basis and table the footer sell total is the hub value, not the ESI one', async () => {
  const run = async (hub: boolean): Promise<string[]> => {
    const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
    const store = await openStore(h.db);
    seedWorth(h.db, worthFixture());
    if (hub) {
      const b = setBasisBatch('hub_sell', 'jita');
      for (const s of b.statements) h.db.raw.prepare(s.sql.replace(/\?(\d+)/g, '?$1')).run(...((s.params ?? []) as never[]));
      h.db.raw.prepare("INSERT INTO hub_price (hub, type_id, sell, buy, sell_volume, buy_volume, as_of) SELECT 'jita', type_id, average * 2.5, average, 1, 1, ? FROM price WHERE average > 0").run(Math.floor(T0 / 1000));
    }
    const dom = makeDom();
    const main = dom.doc.createElement('div');
    const page = createBusinessPage({ host: h, store, doc: dom.doc, shell: { main, announcer: { polite() {} } } as never, events: new EventBus() });
    page.show('orders');
    await h.clock.advance(200);
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
    const t = elements(byClass(main, 'as-foot')[0]!).filter((s) => s.tagName === 'span' && s.getAttribute('title')).map((s) => s.getAttribute('title')!);
    page.stop();
    return t;
  };
  const esi = await run(false), hub = await run(true);
  assert.equal(esi[0], '1,000 ISK');
  assert.notEqual(hub[0], esi[0]);
  assert.equal(hub[0], '2,500 ISK', 'every sell order priced at 2.5 x its ESI average');
  assert.equal(hub[1], esi[1], 'escrow is cash, the basis does not reach it');
});
