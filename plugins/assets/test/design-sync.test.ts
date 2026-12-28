// The status line (S36), the sync details dialog (S37), the needs-attention banner (S38), the incomplete chip (S39) and the first-sync banner (S04)
// on the fake DOM against the frames of board-sync and board-first-run: class sets, ids, nesting, role and aria attributes with their values, and the text runs.
// Frame facts the plugin cannot draw: the tooltips are board chrome (`bd-tip`), so the chip and the owner cell carry `title`, not aria-describedby;
// the dialog heading id differs per frame (as-dt-1, as-dt-2), so it is checked as "labelled by its own h2". Only the UTC frame (S36 1.3) draws <time> elements, so in
// the local basis times are text with the both-bases `title` on the cell or line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createShell } from '../src/view/shell.js';
import { createStatusView, firstSyncBanner } from '../src/view/status.js';
import { openSyncDetails } from '../src/view/syncdetails.js';
import { createMissing } from '../src/view/missing.js';
import { statusModel, type StatusRow, type StatusInput, type PriceRow } from '../src/logic/statusline.js';
import * as T from '../src/strings.js';

const sync = loadBoard('sync');
const at = (hm: string): number => Date.parse(`2026-11-02T${hm}:00Z`);
const NOW = at('14:40');
const names = new Map([[1, 'Dask Morrow'], [2, 'Corva Lune'], [3, 'Elin Varo'], [4, 'Brennik Sol'], [5, 'Aster Quill'], [6, 'Nim Corrow'], [7, 'Jory Thane']]);

function row(o: Partial<StatusRow> & Pick<StatusRow, 'ownerCharId' | 'kind'>): StatusRow {
  return { subjectId: o.kind === 'structures' ? 0 : o.ownerCharId, state: 'ok', nextDueAt: at('15:20'), lastOkAt: at('14:20'), lastTryAt: at('14:20'), errorCode: null, errorNote: null, ...o };
}
const price: PriceRow = { fetchedAt: at('14:28'), nextDueAt: at('15:28'), errorCode: null };
const base: StatusInput = { rows: [], price, names, now: NOW, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null };
const input = (rows: StatusRow[], o: Partial<StatusInput> = {}): StatusInput => ({ ...base, rows, ...o });
/** Twelve characters, all synced at 14:20, next 15:20 (S36 frames). */
const twelve = (o: (id: number) => Partial<StatusRow> = () => ({})): StatusRow[] => Array.from({ length: 12 }, (_, i) => row({ ownerCharId: i + 1, kind: 'assets', ...o(i + 1) }));

function mount(opts: { onDetails?: () => void } = {}) {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  const view = createStatusView(doc, shell, { onDetails: opts.onDetails ?? (() => {}) });
  return { doc, shell, view };
}
// Exception (written, not silent): ids are not compared, so the value of aria-labelledby is not either (the dialog heading id differs per frame, see the header;
// the S37 test checks that the dialog is labelled by its own h2). Every other role and aria value is compared.
const OPTS = { ids: false, valuesExcept: /^aria-labelledby$/ };
const shapeB = (n: BNode) => shapeOfBoard(n, OPTS);
const shapeF = (n: FakeNode) => shapeOfFake(n, OPTS);
const same = (want: BNode, got: FakeNode, what: string) => assert.deepEqual(diffShapes(shapeB(want), shapeF(got)), [], what);
const sameText = (want: BNode, got: FakeNode, what: string) => assert.deepEqual(textsOf(got), textsOf(want), what);
const statuses = (n: BNode) => findAll(n, 'as-status');

// ---- S36 ----------------------------------------------------------------------------------------------------------------------
test('S36: the status area for syncing (frame 1.1) and the five variants (frame 1.2) equals the board', () => {
  const [f11, f12] = framesOf(sync, 'S36');
  const m = mount();
  m.view.update(input(twelve(), { cycle: { characters: 12, finished: 2, who: 'Aster Quill', page: 4, pages: 12 } }));
  const want11 = statuses(f11!.root)[0]!;
  same(want11, m.shell.status, 'S36 syncing');
  sameText(want11, m.shell.status, 'S36 syncing text');

  const [synced, syncing, attention, upToDate, paused] = statuses(f12!.root);
  const cases: Array<[string, BNode, StatusInput]> = [
    ['synced', synced!, input(twelve())],
    ['syncing', syncing!, input(twelve(), { cycle: { characters: 12, finished: 2, who: 'Aster Quill', page: 4, pages: 12 } })],
    ['attention', attention!, input(twelve((id) => (id <= 2 ? { state: 'reauth', lastOkAt: at('09:12') } : {})))],
    ['up to date', upToDate!, input(twelve(), { upToDate: { nextAssetDueAt: at('15:20') } })],
    ['paused', paused!, input(twelve(), { syncPaused: true })],
  ];
  for (const [name, want, inp] of cases) {
    const x = mount();
    // the frames show one line each: the sync line (the prices line is frame 1.1's second line)
    x.view.update({ ...inp, price: null });
    same(want, x.shell.status, `S36 ${name}`);
    sameText(want, x.shell.status, `S36 ${name} text`);
  }
});

test('S36: Details opens the sync details; the prices line equals the second line of frame 1.1; stale text', () => {
  let opened = 0;
  const m = mount({ onDetails: () => { opened++; } });
  m.view.update(input(twelve((id) => (id <= 2 ? { state: 'reauth', lastOkAt: at('09:12') } : {}))));
  const btn = findFake(m.shell.status, (n) => n.getAttribute('class') === 'as-link')!;
  btn.click();
  assert.equal(opened, 1);
  assert.deepEqual(textsOf(m.shell.status), [T.S36.syncedAttention('14:20', 2), T.S36.details, T.S36.prices('12 min')]);
  m.view.update(input(twelve(), { price: { ...price, fetchedAt: at('07:40') } }));
  assert.deepEqual(textsOf(m.shell.status).slice(-2), [T.S36.pricesStale('7 h'), T.S26.tryNow]); // the stale line carries Try now (S26)
});

test('S36 UTC basis (frame 1.3): each time is a <time datetime title>, the UTC marker follows it; the line has no title of its own', () => {
  const f = framesOf(sync, 'S36')[2]!;
  const m = mount();
  m.view.update(input(twelve(() => ({ lastOkAt: at('13:20'), nextDueAt: at('14:20') })), { basis: 'utc', timeZone: 'Europe/Warsaw', price: null }));
  // The first <time> of the frame carries aria-describedby (board chrome for its tooltip); the plugin has the tooltip as the `title` of the <time>.
  const o = { ids: false, attrNames: /^(role|aria-(?!describedby).+)$/, valuesExcept: /^aria-labelledby$/ };
  assert.deepEqual(diffShapes(shapeOfBoard(statuses(f.root)[0]!, o), shapeOfFake(m.shell.status, o)), []);
  sameText(statuses(f.root)[0]!, m.shell.status, 'S36 UTC text');
  const p = m.shell.status.childNodes[0]!;
  assert.equal(p.textContent, 'Synced at 13:20 UTC · 12 characters · next update about 14:20 UTC');
  assert.equal(p.getAttribute('title'), null);
  const times = p.childNodes.filter((c) => c.nodeType === 1 && c.tagName?.toLowerCase() === 'time');
  assert.deepEqual(times.map((t) => [t.getAttribute('datetime'), t.getAttribute('title')]), [
    ['2026-11-02T13:20:00Z', '2026-11-02 13:20 UTC · 2026-11-02 14:20 local'],
    ['2026-11-02T14:20:00Z', '2026-11-02 14:20 UTC · 2026-11-02 15:20 local'],
  ]);
  // the local basis draws plain text with the title on the line
  const l = mount();
  l.view.update(input(twelve(), { price: null }));
  assert.equal(l.shell.status.childNodes[0]!.getAttribute('title'), '2026-11-02 14:20 local · 2026-11-02 14:20 UTC');
});

// ---- S40 ----------------------------------------------------------------------------------------------------------------------
/** Deviates from the board on purpose: the S40 line also carries `Details`, the only way into the sync window. Drop it, then compare with the board. */
function withoutDetails(m: ReturnType<typeof mount>, what: string): void {
  const links = [] as FakeNode[];
  const walk = (n: FakeNode): void => { if (n.getAttribute('class') === 'as-link') links.push(n); n.childNodes.forEach(walk); };
  walk(m.shell.status);
  assert.equal(links.length, 1, `${what}: one Details link`);
  assert.equal(links[0]!.textContent, T.S36.details);
  links[0]!.remove();
}
const failing = (code: string): StatusRow[] => twelve((id) => (id === 1 ? { state: 'error', errorCode: code, lastOkAt: at('13:20'), nextDueAt: at('14:35') } : {}));

test('S40 frame 5.1: the not-answering line over the Items list equals the board, prices line included; the Details link (B4 F7) is the one difference', () => {
  const f = framesOf(sync, 'S40')[0]!;
  const m = mount();
  m.view.update(input(failing('503')));
  withoutDetails(m, 'S40 5.1');
  same(statuses(f.root)[0]!, m.shell.status, 'S40 5.1');
  sameText(statuses(f.root)[0]!, m.shell.status, 'S40 5.1 text');
  assert.equal(m.shell.root.childNodes.some((c) => c.getAttribute('class') === 'as-banner'), false, 'ESI trouble is not an attention banner');
});

test('S40 frame 5.2: not answering, cannot reach and the pause (seconds left) equal the board', () => {
  const f = framesOf(sync, 'S40')[1]!;
  const [answering, reach, paused] = statuses(f.root);
  const cases: Array<[string, BNode, StatusInput]> = [
    ['not answering', answering!, input(failing('502'), { price: null })],
    ['cannot reach', reach!, input(failing('unavailable'), { price: null })],
    ['paused', paused!, input(twelve(), { price: null, pausedUntil: NOW + 41_500 })],
  ];
  for (const [name, want, inp] of cases) {
    const x = mount();
    x.view.update(inp);
    if (name !== 'paused') withoutDetails(x, `S40 ${name}`);
    same(want, x.shell.status, `S40 ${name}`);
    sameText(want, x.shell.status, `S40 ${name} text`);
  }
});

// ---- S41 ----------------------------------------------------------------------------------------------------------------------
const MB = 1024 * 1024;
const bannerOf = (m: ReturnType<typeof mount>): FakeNode | undefined => m.shell.root.childNodes.find((c) => (c.getAttribute('class') ?? '').startsWith('as-banner'));

test('S41 frame 6.1: the full banner over a normal status line equals the board, with Data and backup', () => {
  const f = framesOf(sync, 'S41')[0]!;
  let asked = 0;
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  const view = createStatusView(doc, shell, { onDetails() {}, onDataBackup: () => { asked++; } });
  view.update(input(twelve(), { storage: { usage: { bytes: 1024 * MB, quotaBytes: 1024 * MB }, fullAt: at('14:00') } }));
  same(statuses(f.root)[0]!, shell.status, 'S41 6.1 status');
  const got = shell.root.childNodes.find((c) => (c.getAttribute('class') ?? '').startsWith('as-banner'))!;
  same(findAll(f.root, 'as-banner')[0]!, got, 'S41 6.1 banner');
  sameText(findAll(f.root, 'as-banner')[0]!, got, 'S41 6.1 banner text');
  findFake(got, (n) => (n.getAttribute('class') ?? '').includes('as-btn'))!.click();
  assert.equal(asked, 1);
});

test('S41 frame 6.2: near full, full, write failed and cannot open equal the four banners of the board', () => {
  const f = framesOf(sync, 'S41')[1]!;
  const wants = findAll(f.root, 'as-banner');
  assert.equal(wants.length, 4);
  const failed = twelve((id) => (id === 1 ? { state: 'incomplete', errorNote: 'store', nextDueAt: at('14:25') } : {}));
  const cases: Array<[string, StatusInput]> = [
    ['near full', input(twelve(), { storage: { usage: { bytes: 840 * MB, quotaBytes: 1024 * MB }, fullAt: null } })],
    ['full', input(twelve(), { storage: { usage: { bytes: 1024 * MB, quotaBytes: 1024 * MB }, fullAt: null } })],
    ['write failed', input(failed, { storage: { usage: { bytes: 100 * MB, quotaBytes: 1024 * MB }, fullAt: null } })],
    ['cannot open', input([], { storage: { usage: null, fullAt: null, openFailed: true } })],
  ];
  cases.forEach(([name, inp], n) => {
    const x = mount();
    x.view.update(inp);
    const got = bannerOf(x)!;
    assert.ok(got, name);
    same(wants[n]!, got, `S41 ${name}`);
    sameText(wants[n]!, got, `S41 ${name} text`);
  });
});

test('S41: the storage banner takes the banner slot before the S38 attention banner and gives it back', () => {
  const m = mount();
  const rows = twelve((id) => (id <= 2 ? { state: 'reauth', lastOkAt: at('09:12') } : {}));
  m.view.update(input(rows, { storage: { usage: { bytes: 900 * MB, quotaBytes: 1024 * MB }, fullAt: null } }));
  assert.equal(textsOf(bannerOf(m)!)[0], T.S41.nearFull('900', '1,024'));
  m.view.update(input(rows, { storage: { usage: { bytes: 100 * MB, quotaBytes: 1024 * MB }, fullAt: null } }));
  assert.equal(textsOf(bannerOf(m)!)[0], T.S38.banner(['Dask Morrow', 'Corva Lune'], '09:12'));
});

// ---- S38 ----------------------------------------------------------------------------------------------------------------------
test('S38: banner, status line with Details and the assertive announcement equal frame 3.1', () => {
  const [f] = framesOf(sync, 'S38');
  const m = mount();
  const rows = [...twelve((id) => (id <= 2 ? { state: 'reauth', lastOkAt: at('09:12') } : {}))];
  m.view.update(input(rows));
  const wantBanner = findAll(f!.root, 'as-banner')[0]!;
  const gotBanner = m.shell.root.childNodes.find((c) => c.getAttribute('class') === 'as-banner')!;
  assert.ok(gotBanner, 'banner is in the shell');
  same(wantBanner, gotBanner, 'S38 banner');
  sameText(wantBanner, gotBanner, 'S38 banner text');
  assert.equal(gotBanner.getAttribute('data-tone'), 'warn');
  same(statuses(f!.root)[0]!, m.shell.status, 'S38 status line');
  // the frame's assertive region
  const sr = findAll(f!.root, 'as-sr').find((n) => n.attrs['aria-live'] === 'assertive')!;
  const region = m.shell.root.childNodes.find((c) => c.getAttribute('aria-live') === 'assertive')!;
  same(sr, region, 'S38 assertive region');
  assert.equal(region.textContent.trim(), `${T.S38.tooltipTitle('Dask Morrow')} ${T.S38.tooltipTitle('Corva Lune')}`);
  // Details in the banner opens the dialog too
  m.view.update(input(twelve()));
  assert.equal(m.shell.root.childNodes.some((c) => c.getAttribute('class') === 'as-banner'), false, 'banner leaves with the cause');
});

test('S38: each character is announced once, in the assertive region', () => {
  const m = mount();
  const rows = twelve((id) => (id === 1 ? { state: 'reauth', lastOkAt: at('09:12') } : {}));
  m.view.update(input(rows));
  const region = () => m.shell.root.childNodes.find((c) => c.getAttribute('aria-live') === 'assertive')!;
  assert.equal(region().textContent.trim(), T.S38.tooltipTitle('Dask Morrow'));
  const before = region().textContent;
  m.view.update(input(rows));
  assert.equal(region().textContent, before, 'no repeat for the same character');
  m.view.update(input(twelve((id) => (id <= 2 ? { state: 'reauth', lastOkAt: at('09:12') } : {}))));
  assert.equal(region().textContent.trim(), T.S38.tooltipTitle('Corva Lune'));
});

// ---- S39 ----------------------------------------------------------------------------------------------------------------------
test('S39: the Incomplete chip in the status line equals frame 4.2, and carries the note as title', () => {
  const f = framesOf(sync, 'S39')[1]!;
  const [pageStatus, changedStatus] = statuses(f.root);
  const tips = findAll(f.root, 'bd-tip').map((n) => textsOf(n)[0]);
  const m = mount();
  m.view.update(input(twelve((id) => (id === 7 ? { state: 'incomplete', errorNote: 'page 7 of 12', lastOkAt: at('13:20'), nextDueAt: at('14:35') } : {})), { price: null }));
  same(pageStatus!, m.shell.status, 'S39 page failed');
  sameText(pageStatus!, m.shell.status, 'S39 text');
  const chip = findFake(m.shell.status, (n) => (n.getAttribute('class') ?? '').includes('as-tagb'))!;
  assert.equal(chip.getAttribute('title'), tips[0]);
  assert.equal(chip.getAttribute('data-tone'), 'warn');
  m.view.update(input(twelve((id) => (id === 7 ? { state: 'incomplete', errorNote: 'changed', nextDueAt: at('14:31') } : {})), { price: null }));
  same(changedStatus!, m.shell.status, 'S39 changed');
  assert.equal(findFake(m.shell.status, (n) => (n.getAttribute('class') ?? '').includes('as-tagb'))!.getAttribute('title'), tips[1]);
});

test('S39: the chip of a store failure carries the S41 wording of the board ("could not save the last update")', () => {
  const s41 = loadBoard('sync');
  const runs = new Set(framesOf(s41, 'S41').flatMap((f) => textsOf(f.root)));
  const want = T.S39.storeFailed('14:25');
  assert.ok(runs.has(want), `S41 board text: ${want}`);
  const m = mount();
  m.view.update(input(twelve((id) => (id === 1 ? { state: 'incomplete', errorNote: 'store', nextDueAt: at('14:25') } : {}))));
  assert.equal(findFake(m.shell.status, (n) => (n.getAttribute('class') ?? '').includes('as-tagb'))!.getAttribute('title'), want);
});

// ---- S04 ----------------------------------------------------------------------------------------------------------------------
test('S04: the first-sync banner equals the first-run frame', () => {
  const board = loadBoard('first-run');
  const want = findAll(framesOf(board, 'S04')[0]!.root, 'as-banner')[0]!;
  const { doc } = makeDom();
  let shown = 0;
  const b = firstSyncBanner(doc, 3, 6, () => { shown++; });
  same(want, b, 'S04 banner');
  sameText(want, b, 'S04 text');
  findFake(b, (n) => n.tagName === 'button')!.click();
  assert.equal(shown, 1);
});

// ---- S37 ----------------------------------------------------------------------------------------------------------------------
type BizSpec = Partial<StatusRow>;
/** The six business rows of a character as frame 2.1 draws them; `over` changes single kinds. */
const biz = (id: number, over: Partial<Record<StatusRow['kind'], BizSpec>> = {}, all: BizSpec = {}): StatusRow[] => {
  const dflt: Record<string, BizSpec> = {
    wallet: { lastOkAt: at('14:18'), nextDueAt: at('14:20') }, journal: { lastOkAt: at('13:40'), nextDueAt: at('14:40') }, transactions: { lastOkAt: at('13:40'), nextDueAt: at('14:40') },
    orders: { lastOkAt: at('14:02'), nextDueAt: at('14:22') }, jobs: { lastOkAt: at('14:15'), nextDueAt: at('14:20') }, contracts: { lastOkAt: at('14:15'), nextDueAt: at('14:20') },
  };
  return (['wallet', 'journal', 'transactions', 'orders', 'jobs', 'contracts'] as const).map((kind) => row({ ownerCharId: id, kind, ...dflt[kind], ...all, ...over[kind] }));
};
const syncRows: StatusRow[] = [
  ...[1].flatMap((id) => [row({ ownerCharId: id, kind: 'assets', state: 'reauth', lastOkAt: at('09:12'), nextDueAt: at('14:27') }),
    row({ ownerCharId: id, kind: 'asset_names', state: 'reauth', lastOkAt: at('09:12'), nextDueAt: at('14:27') }),
    row({ ownerCharId: id, kind: 'structures', state: 'reauth', lastOkAt: at('09:12'), nextDueAt: at('14:27') }),
    ...biz(id, {}, { state: 'reauth', lastOkAt: at('09:12'), nextDueAt: at('14:27') })]),
  row({ ownerCharId: 2, kind: 'assets', state: 'incomplete', errorNote: 'page 7 of 12', lastOkAt: at('13:20'), nextDueAt: at('14:35') }),
  row({ ownerCharId: 2, kind: 'asset_names', lastOkAt: at('13:21') }),
  row({ ownerCharId: 2, kind: 'structures', state: 'scope_missing', lastOkAt: null, nextDueAt: at('14:30') }),
  ...biz(2, { wallet: { state: 'error', errorCode: '502', lastOkAt: at('14:16'), nextDueAt: at('14:21') }, orders: { state: 'scope_missing', lastOkAt: null, nextDueAt: at('14:30') } }),
  row({ ownerCharId: 3, kind: 'assets', state: 'error', errorCode: 'timeout', lastOkAt: at('12:20'), nextDueAt: at('14:25') }),
  row({ ownerCharId: 3, kind: 'asset_names', lastOkAt: at('13:21') }),
  row({ ownerCharId: 3, kind: 'structures', lastOkAt: at('13:24') }),
  ...biz(3, { wallet: { state: 'error', errorCode: 'unavailable', lastOkAt: at('14:08'), nextDueAt: at('14:21') }, journal: { state: 'paused', nextDueAt: at('14:22') } }),
  row({ ownerCharId: 4, kind: 'assets', state: 'incomplete', errorNote: 'changed', lastOkAt: at('13:18'), nextDueAt: at('14:31') }),
  row({ ownerCharId: 4, kind: 'asset_names', lastOkAt: at('13:21') }),
  row({ ownerCharId: 4, kind: 'structures', lastOkAt: at('13:24') }),
  ...biz(4),
  row({ ownerCharId: 5, kind: 'assets', lastOkAt: at('13:20'), nextDueAt: at('14:40') }),
  row({ ownerCharId: 5, kind: 'asset_names', lastOkAt: at('13:21'), nextDueAt: at('14:00') }),
  row({ ownerCharId: 5, kind: 'structures', lastOkAt: at('13:24'), nextDueAt: at('14:00') }),
  ...biz(5),
  row({ ownerCharId: 6, kind: 'assets', state: 'never', lastOkAt: null, nextDueAt: at('14:21') }),
  row({ ownerCharId: 6, kind: 'asset_names', state: 'never', lastOkAt: null, nextDueAt: at('14:21') }),
  row({ ownerCharId: 6, kind: 'structures', state: 'never', lastOkAt: null, nextDueAt: at('14:21') }),
  ...biz(6, {}, { state: 'never', lastOkAt: null, nextDueAt: at('14:21') }),
  row({ ownerCharId: 7, kind: 'assets', lastOkAt: at('13:20'), nextDueAt: at('14:21') }),
  row({ ownerCharId: 7, kind: 'asset_names', lastOkAt: at('13:21') }),
  row({ ownerCharId: 7, kind: 'structures', lastOkAt: at('13:24') }),
  ...biz(7),
];
// one second before 14:20: a job due exactly at 14:20 is not yet due, so the business rows stay Current as in the frame
const syncInput = input(syncRows, { now: at('14:20') - 1000, price: { fetchedAt: at('14:08'), nextDueAt: at('15:08'), errorCode: null }, running: new Set(['5/assets/5']), cycle: { characters: 7, finished: 0, who: 'Aster Quill', page: 1, pages: 2 } });

function openDialog(inp = syncInput) {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  const calls = { tryAgain: [] as unknown[], syncNow: 0, closed: 0 };
  const d = openSyncDetails(doc, {
    host: shell.root, before: shell.announcer.region, input: inp,
    onTryAgain: (job) => calls.tryAgain.push(job), onSyncNow: () => { calls.syncNow++; }, onClose: () => { calls.closed++; },
  });
  return { doc, shell, d, calls };
}

test('S37: the dialog (frame 2.1, all nine data rows) equals the board: classes, nesting, aria names and every text run', () => {
  const f = framesOf(sync, 'S37')[0]!;
  const wantScrim = findAll(f.root, 'as-scrim')[0]!;
  const { shell, d } = openDialog();
  assert.ok(shell.root.childNodes.includes(d.root), 'the scrim is a child of .as');
  assert.equal(shell.root.childNodes.at(-1), shell.announcer.region, 'the live region stays last');
  assert.deepEqual(diffShapes(shapeB(wantScrim), shapeF(d.root)), []);
  assert.deepEqual(textsOf(d.root), textsOf(wantScrim));
});

test('S37 (M2): the Order history row reads "Order history"; its missing scope reads "orders"; the frame text is unchanged', () => {
  const rows = [...biz(1), row({ ownerCharId: 1, kind: 'orders_history', state: 'scope_missing', lastOkAt: null, nextDueAt: at('14:30') })];
  const { d } = openDialog(input(rows, { now: at('14:20') - 1000 }));
  const texts = textsOf(d.root);
  assert.ok(texts.includes('Order history'), 'the data label');
  assert.ok(texts.some((t) => /has not allowed reading orders\./.test(t)), 'the S38 data word');
  assert.equal(T.S37.data.orderHistory, 'Order history');
});

test('S37 (M2): the Contract items row reads "Contract items"; its missing scope reads "contracts"; the frame text is unchanged', () => {
  const rows = [...biz(1), row({ ownerCharId: 1, kind: 'contract_items', state: 'scope_missing', lastOkAt: null, nextDueAt: at('14:30') })];
  const { d } = openDialog(input(rows, { now: at('14:20') - 1000 }));
  const texts = textsOf(d.root);
  assert.ok(texts.includes('Contract items'), 'the data label');
  assert.ok(texts.some((t) => /has not allowed reading contracts\./.test(t)), 'the S38 data word');
  assert.equal(T.S37.data.contractItems, 'Contract items');
});

test('S37: header and footer equal frame 2.2; the heading is "Sync"; the dialog is labelled by its h2', () => {
  const f = framesOf(sync, 'S37')[1]!;
  const dlg = findAll(f.root, 'as-dlg')[0]!;
  const { d } = openDialog();
  const got = findFake(d.root, (n) => n.getAttribute('class') === 'as-dlg as-dlg-xl')!;
  for (const part of ['as-dlg-h', 'as-dlg-f']) {
    same(findAll(dlg, part)[0]!, findFake(got, (n) => n.getAttribute('class') === part)!, part);
  }
  const h2 = findFake(got, (n) => n.tagName === 'h2')!;
  assert.equal(h2.textContent, 'Sync');
  assert.equal(h2.textContent, textsOf(findAll(dlg, 'as-dlg-h')[0]!)[0]);
  assert.equal(got.getAttribute('aria-labelledby'), h2.getAttribute('id'));
  assert.equal(got.getAttribute('role'), 'dialog');
  assert.equal(got.getAttribute('aria-modal'), 'true');
});

test('S37: focus starts on Try again of the first incomplete row; the buttons call the hooks; Close removes the dialog', () => {
  const { doc, shell, d, calls } = openDialog();
  const active = doc.activeElement!;
  assert.equal(active.getAttribute('aria-label'), 'Try again: Corva Lune, Assets');
  active.click();
  assert.deepEqual(calls.tryAgain, [{ ownerCharId: 2, kind: 'assets', subjectId: 2 }]);
  findFake(d.root, (n) => n.getAttribute('class') === 'as-btn primary')!.click();
  assert.equal(calls.syncNow, 1);
  findFake(d.root, (n) => n.getAttribute('aria-label') === 'Close')!.click();
  assert.equal(calls.closed, 1);
  assert.equal(shell.root.childNodes.includes(d.root), false);
  assert.equal(d.isOpen, false);
});

test('S37: update redraws the rows in place (a state change shows without reopening); the UTC basis changes the headers', () => {
  const { d } = openDialog();
  d.update({ ...syncInput, basis: 'utc', timeZone: 'Europe/Warsaw' });
  const heads = findAllFake(d.root, (n) => n.tagName === 'th' && n.getAttribute('scope') === 'col').map((n) => n.textContent);
  assert.deepEqual(heads.slice(3, 5), ['Last update (UTC)', 'Next (UTC)']);
  d.update(input(syncRows.map((r) => (r.ownerCharId === 1 ? { ...r, state: 'ok' as const } : r)), { price: syncInput.price }));
  const labels = findAllFake(d.root, (n) => (n.getAttribute('aria-label') ?? '').startsWith('Try again: Dask Morrow'));
  assert.equal(labels.length, 0);
});

function findFake(n: FakeNode, f: (x: FakeNode) => boolean): FakeNode | undefined {
  if (n.nodeType === 1 && f(n)) return n;
  for (const c of n.childNodes) { const r = findFake(c, f); if (r) return r; }
  return undefined;
}
function findAllFake(n: FakeNode, f: (x: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
  if (n.nodeType === 1 && f(n)) out.push(n);
  for (const c of n.childNodes) findAllFake(c, f, out);
  return out;
}

// ---- S42 ------------------------------------------------------------------------------------------------------------------------
// The whole page is the message (frames 7.1-7.4): `.as` holding one `.as-empty`; the four frames are the four features in the board's order.
const FEATURES = ['the database', 'paged ESI reads', 'the item data pack', 'large file saving'] as const;
test('S42: each feature draws its frame (classes, nesting, aria names, every text run); the whole page is the message', () => {
  const frames = framesOf(sync, 'S42');
  assert.equal(frames.length, FEATURES.length);
  frames.forEach((f, i) => {
    const { doc } = makeDom();
    const v = createMissing(doc, FEATURES[i]!);
    assert.deepEqual(diffShapes(shapeB(f.root), shapeF(v.root)), [], `S42 ${FEATURES[i]}`);
    assert.deepEqual(textsOf(v.root), textsOf(f.root), `S42 text ${FEATURES[i]}`);
  });
});
