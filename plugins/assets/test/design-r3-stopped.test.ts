// A job stopped for this session, ported from board-sync-2026-11-03 section #b8 (frames 8.1-8.8):
// the status line entry (one job, several jobs, a call stop), the Sync dialog row by writer, the banner that stays for too_large, the cleared state, the
// entry beside the other lines and the prices entry. Class sets, nesting, role and aria values, and every text run, compared as design-sync.test.ts does.
// The one written exception is that of design-sync: the S40 line also carries `Details`, which frame 8.7 does not draw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, shapeOfBoard, shapeOfFake, diffShapes, textsOf, type BNode } from './helpers/boards.js';
import { makeDom, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createShell } from '../src/view/shell.js';
import { createStatusView } from '../src/view/status.js';
import { openSyncDetails, type JobRef } from '../src/view/syncdetails.js';
import { detailRows, retrySentence, statusModel, type PriceRow, type StatusInput, type StatusRow, type StoppedJob } from '../src/logic/statusline.js';
import { itemModel, tileModel } from '../src/pages/surface-feed.js';
import * as T from '../src/strings.js';
import { statusFeed } from '../src/pages/status-feed.js';

const sync = loadBoard('sync');
const at = (hm: string): number => Date.parse(`2026-11-02T${hm}:00Z`);
const NOW = at('14:40');
const names = new Map([[1, 'Dask Morrow'], [2, 'Corva Lune'], [3, 'Elin Varo'], [4, 'Brennik Sol'], [5, 'Aster Quill'], [6, 'Nim Corrow'], [7, 'Jory Thane']]);

function row(o: Partial<StatusRow> & Pick<StatusRow, 'ownerCharId' | 'kind'>): StatusRow {
  return { subjectId: o.ownerCharId, state: 'ok', nextDueAt: at('15:20'), lastOkAt: at('14:20'), lastTryAt: at('14:20'), errorCode: null, errorNote: null, ...o };
}
const price: PriceRow = { fetchedAt: at('14:28'), nextDueAt: at('15:28'), errorCode: null };
const base: StatusInput = { rows: [], price, names, now: NOW, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null };
const input = (rows: StatusRow[], o: Partial<StatusInput> = {}): StatusInput => ({ ...base, rows, ...o });
/** Twelve characters, all synced at 14:20, next 15:20 (the sync line of every #b8 frame). */
const twelve = (o: (id: number) => Partial<StatusRow> = () => ({})): StatusRow[] => Array.from({ length: 12 }, (_, i) => row({ ownerCharId: i + 1, kind: 'assets', ...o(i + 1) }));
const stop = (ownerCharId: number, kind: StoppedJob['kind'], by: StoppedJob['by'], code: string, note: string | null = null): StoppedJob =>
  ({ ownerCharId, kind, subjectId: kind === 'prices' ? 0 : ownerCharId, by, code, note });
const PRICES_JOB = { ownerCharId: 0, kind: 'prices', subjectId: 0 };

function mount(o: { onTryAgain?: (j: JobRef) => void; onDetails?: () => void; onPricesNow?: () => void } = {}) {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  const view = createStatusView(doc, shell, { onDetails: o.onDetails ?? (() => {}), onPricesNow: o.onPricesNow, onTryAgain: o.onTryAgain });
  return { doc, shell, view };
}
function dialog(inp: StatusInput, onTryAgain: (j: JobRef | null) => void = () => {}) {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: new FakeClock(NOW) });
  return openSyncDetails(doc, { host: shell.root, before: shell.announcer.region, input: inp, onTryAgain, onSyncNow() {} });
}
const OPTS = { ids: false };
const same = (want: BNode, got: FakeNode, what: string): void => {
  assert.deepEqual(diffShapes(shapeOfBoard(want, OPTS), shapeOfFake(got, OPTS)), [], what);
  assert.deepEqual(textsOf(got), textsOf(want), `${what} text`);
};
const frame = (n: string): BNode => frameByCaption(sync, `${n} ·`).root;
const statuses = (n: BNode): BNode[] => findAll(n, 'as-status');
const tbodyOf = (table: BNode): BNode => table.kids.find((k) => k.tag === 'tbody')!;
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
const buttonOf = (n: FakeNode, text: string): FakeNode => findFake(n, (x) => x.tagName.toLowerCase() === 'button' && x.textContent === text)!;
/** The dialog's first tbody (the character group; the second one is Prices). */
const firstGroup = (root: FakeNode): FakeNode => findFake(root, (x) => x.tagName.toLowerCase() === 'tbody')!;
const theadOf = (root: FakeNode): FakeNode => findFake(root, (x) => x.tagName.toLowerCase() === 'thead')!;

// ---- 8.1 to 8.3: the entry --------------------------------------------------------------------------------------------------------
test('R3 frame 8.1: one job stopped by a store error: the entry under the sync line, above the price line; internal and bad_params read the same; Try again runs that job', () => {
  const want = statuses(frame('8.1'))[0]!;
  for (const code of ['internal', 'bad_params']) {
    const asked: JobRef[] = [];
    const m = mount({ onTryAgain: (j) => asked.push(j) });
    m.view.update(input([...twelve(), row({ ownerCharId: 5, kind: 'wallet', lastOkAt: at('14:08') })], { stopped: [stop(5, 'wallet', 'store', code)] }));
    same(want, m.shell.status, `8.1 ${code}`);
    buttonOf(m.shell.status, 'Try again').click();
    assert.deepEqual(asked, [{ ownerCharId: 5, kind: 'wallet', subjectId: 5 }], `8.1 ${code}: Try again names the stopped job`);
  }
});

test('R3 frame 8.2: jobs of several characters stopped: one entry with Details; prices and a second job of one character are not counted twice', () => {
  const want = statuses(frame('8.2'))[0]!;
  let opened = 0;
  const m = mount({ onDetails: () => { opened++; } });
  m.view.update(input(twelve(), { stopped: [stop(5, 'wallet', 'store', 'internal'), stop(2, 'orders', 'call', 'bad_params'), stop(3, 'jobs', 'call', 'not_found')] }));
  same(want, m.shell.status, '8.2');
  buttonOf(m.shell.status, 'Details').click();
  assert.equal(opened, 1, 'Details opens the Sync dialog');
  const second = (stopped: StoppedJob[]): string => statusModel(input(twelve(), { stopped })).lines[1]!.text;
  assert.equal(second([stop(5, 'wallet', 'store', 'internal'), stop(5, 'journal', 'store', 'internal')]), 'Some data is stopped for this session for 1 character.');
  assert.equal(second([stop(5, 'wallet', 'store', 'internal'), stop(0, 'prices', 'call', 'bad_params')]), 'Some data is stopped for this session for 1 character.', 'prices belongs to no character');
  assert.equal(statusModel(input(twelve(), { stopped: [stop(5, 'wallet', 'store', 'internal'), stop(2, 'orders', 'call', 'bad_params')] })).lines[1]!.details, true);
});

test('R3 frame 8.3: a call stop of a job with data: the sync line stays Synced (no ESI trouble line, no stale retry time); not_found persists nothing and only the entry says it', () => {
  const [badParams, notFound] = statuses(frame('8.3'));
  // the call stop persisted `error` and kept its old next time (14:02): without the stop that row is a real failure and turns the sync line (S40)
  const rows = [...twelve(), row({ ownerCharId: 2, kind: 'orders', state: 'error', errorCode: 'bad_params', lastOkAt: at('13:40'), nextDueAt: at('14:02') })];
  assert.match(statusModel(input(rows)).lines[0]!.text, /^Cannot reach ESI\. Showing data from 13:40; trying again at 14:02\.$/, 'the same row, not stopped');
  const a = mount();
  a.view.update(input(rows, { stopped: [stop(2, 'orders', 'call', 'bad_params')] }));
  same(badParams!, a.shell.status, '8.3 bad_params');
  const b = mount();
  b.view.update(input([...twelve(), row({ ownerCharId: 2, kind: 'orders', lastOkAt: at('13:40') })], { stopped: [stop(2, 'orders', 'call', 'not_found')] }));
  same(notFound!, b.shell.status, '8.3 not_found');
  // a stopped assets job in error does not pick the S40 wording of another failing row either
  const other = [...twelve((id) => (id === 1 ? { state: 'error', errorCode: '503', lastOkAt: at('13:20'), nextDueAt: at('14:35') } : {})), row({ ownerCharId: 2, kind: 'wallet', state: 'error', errorCode: '502', lastOkAt: at('13:30'), nextDueAt: at('14:36') })];
  assert.equal(statusModel(input(other, { stopped: [stop(1, 'assets', 'call', 'internal')] })).lines[0]!.text, T.S40.someData('13:30', '14:36'));
});

// ---- 8.4 and 8.5: the Sync dialog row, the banner that stays ------------------------------------------------------------------------
test('R3 frame 8.4: the Sync dialog row of a stopped job, by writer: Error, Next –, the reason plus "Stopped for this session.", Try again', () => {
  const tables = findAll(frame('8.4'), 'as-tbl');
  assert.equal(tables.length, 4);
  const cases: Array<[string, StatusRow, StoppedJob]> = [
    ['store internal', row({ ownerCharId: 5, kind: 'wallet', lastOkAt: at('14:08'), nextDueAt: at('14:10') }), stop(5, 'wallet', 'store', 'internal')],
    ['store bad_params', row({ ownerCharId: 5, kind: 'journal', lastOkAt: at('14:08'), nextDueAt: at('14:10') }), stop(5, 'journal', 'store', 'bad_params')],
    ['call bad_params', row({ ownerCharId: 2, kind: 'orders', state: 'error', errorCode: 'bad_params', lastOkAt: at('13:40'), nextDueAt: at('14:02') }), stop(2, 'orders', 'call', 'bad_params')],
    ['call not_found', row({ ownerCharId: 3, kind: 'jobs', lastOkAt: at('14:15'), nextDueAt: at('14:20') }), stop(3, 'jobs', 'call', 'not_found')],
  ];
  cases.forEach(([name, r, s], k) => {
    const asked: Array<JobRef | null> = [];
    const d = dialog(input([r], { stopped: [s] }), (j) => asked.push(j));
    same(tables[k]!.kids.find((x) => x.tag === 'thead')!, theadOf(d.root), `8.4 ${name} head`);
    same(tbodyOf(tables[k]!), firstGroup(d.root), `8.4 ${name}`);
    buttonOf(firstGroup(d.root), 'Try again').click();
    assert.deepEqual(asked, [{ ownerCharId: s.ownerCharId, kind: s.kind, subjectId: s.subjectId }], `8.4 ${name}: Try again runs the stopped job`);
  });
});

test('R3 frame 8.5: too_large keeps its S41 full banner and adds no status line entry; its row shows Error with the store note and Try again', () => {
  const f = frame('8.5');
  const MB = 1024 * 1024;
  const inp = input([...twelve(), row({ ownerCharId: 5, kind: 'wallet', lastOkAt: at('14:08'), nextDueAt: at('14:10') })], {
    storage: { usage: { bytes: 1024 * MB, quotaBytes: 1024 * MB }, fullAt: at('14:00') }, stopped: [stop(5, 'wallet', 'store', 'too_large')],
  });
  const m = mount();
  m.view.update(inp);
  same(statuses(f)[0]!, m.shell.status, '8.5 status');
  const banner = m.shell.root.childNodes.find((c) => (c.getAttribute('class') ?? '').startsWith('as-banner'))!;
  same(findAll(f, 'as-banner')[0]!, banner, '8.5 banner');
  same(tbodyOf(findAll(f, 'as-tbl')[0]!), firstGroup(dialog({ ...inp, rows: inp.rows.filter((r) => r.kind === 'wallet') }).root), '8.5 row');
  // too_large among several: it is not counted, so one other job is the one-job entry
  assert.equal(statusModel({ ...inp, stopped: [stop(5, 'wallet', 'store', 'too_large'), stop(2, 'orders', 'call', 'bad_params')] }).lines[1]!.text,
    'Corva Lune: Orders is stopped for this session. EVE-Cyno sent a request ESI cannot accept.');
});

// ---- 8.6 to 8.8: cleared, beside the other lines, prices -----------------------------------------------------------------------------
test('R3 frame 8.6: cleared: with no stop the entry is gone and the row is Current', () => {
  const f = frame('8.6');
  const [before, after] = statuses(f);
  const rows = [...twelve(), row({ ownerCharId: 5, kind: 'wallet', lastOkAt: at('14:32'), nextDueAt: at('14:34') })];
  const a = mount();
  a.view.update(input(rows, { stopped: [stop(5, 'wallet', 'store', 'internal')] }));
  same(before!, a.shell.status, '8.6 before');
  const b = mount();
  b.view.update(input(rows, { stopped: [] }));
  same(after!, b.shell.status, '8.6 after');
  same(tbodyOf(findAll(f, 'as-tbl')[0]!), firstGroup(dialog(input(rows.filter((r) => r.kind === 'wallet'), { stopped: [] })).root), '8.6 row');
});

test('R3 frame 8.7: the entry beside the ESI trouble line, needs attention with Details, and stale prices with Try now: each button runs its own action', () => {
  const [esi, attention, stale] = statuses(frame('8.7'));
  const stopped = [stop(5, 'wallet', 'store', 'internal')];
  const a = mount();
  a.view.update(input(twelve((id) => (id === 1 ? { state: 'error', errorCode: '503', lastOkAt: at('13:20'), nextDueAt: at('14:35') } : {})), { stopped }));
  // the S40 line also carries Details (design-sync.test.ts withoutDetails); the board does not draw it
  const links = findAllFake(a.shell.status, (n) => n.getAttribute('class') === 'as-link');
  assert.equal(links.length, 1, 'one Details link, on the S40 line');
  links[0]!.remove();
  same(esi!, a.shell.status, '8.7 ESI line');
  const b = mount();
  b.view.update(input(twelve((id) => (id <= 2 ? { state: 'reauth', lastOkAt: at('09:12') } : {})), { stopped }));
  same(attention!, b.shell.status, '8.7 attention');
  const asked: JobRef[] = [];
  let now = 0;
  const c = mount({ onTryAgain: (j) => asked.push(j), onPricesNow: () => { now++; } });
  c.view.update(input(twelve(), { stopped, price: { ...price, fetchedAt: at('07:40'), nextDueAt: at('08:40') } }));
  same(stale!, c.shell.status, '8.7 stale prices');
  buttonOf(c.shell.status, 'Try now').click();
  assert.deepEqual([now, asked.length], [1, 0], 'Try now runs the prices job only');
  buttonOf(c.shell.status, 'Try again').click();
  assert.deepEqual(asked, [{ ownerCharId: 5, kind: 'wallet', subjectId: 5 }], 'Try again runs the stopped job only');
  assert.equal(now, 1);
});

test('R3 frame 8.8: the prices job stopped: no person name; the price line keeps its age and drops its retry time and its own button', () => {
  const [store, call] = statuses(frame('8.8'));
  const asked: JobRef[] = [];
  const a = mount({ onTryAgain: (j) => asked.push(j) });
  a.view.update(input(twelve(), { price: { fetchedAt: at('07:40'), nextDueAt: at('08:40'), errorCode: null }, stopped: [stop(0, 'prices', 'store', 'internal')] }));
  same(store!, a.shell.status, '8.8 store');
  buttonOf(a.shell.status, 'Try again').click();
  assert.deepEqual(asked, [PRICES_JOB]);
  const b = mount();
  b.view.update(input(twelve(), { price: { fetchedAt: at('07:40'), nextDueAt: at('08:40'), errorCode: 'bad_params' }, stopped: [stop(0, 'prices', 'call', 'bad_params')] }));
  same(call!, b.shell.status, '8.8 call');
});

// ---- rules of the port note the frames do not draw ----------------------------------------------------------------------------------
test('R3: the store reason is the first sentence of the S41 write failure; a call reason is reasonText with a full stop', () => {
  assert.equal(T.S41.writeFailed('14:25').split('. ')[0] + '.', T.R3.storeReason);
  assert.equal(T.R3.callReason('internal', 'malformed body'), "ESI's answer could not be read.");
  assert.equal(T.R3.rowNote(T.R3.storeReason), 'Assets could not save the last update. Stopped for this session.');
});

test('R3: a stopped asset job keeps no stale "next update" time on the Synced line', () => {
  const rows = twelve((id) => (id === 1 ? { nextDueAt: at('14:08') } : {}));
  assert.equal(statusModel(input(rows)).lines[0]!.text, T.S36.synced('14:20', 12, '14:08'), 'not stopped: due now, it is the next one');
  assert.equal(statusModel(input(rows, { stopped: [stop(1, 'assets', 'store', 'internal')] })).lines[0]!.text, T.S36.synced('14:20', 12, '15:20'));
});

test('R3: a stopped job promises no retry time: no S39 chip note, no S41 write-failed banner, no S03 retry time (review I1)', () => {
  // the row of an assets run whose write failed (incomplete, error_note store) keeps the retry time it had before the stop
  const rows = twelve((id) => (id === 1 ? { state: 'incomplete', errorNote: 'store', errorCode: 'internal', nextDueAt: at('14:08') } : {}));
  const storage = { usage: null, fullAt: null };
  const live = statusModel(input(rows, { storage }));
  assert.equal(live.lines[0]!.chip?.note, T.S39.storeFailed('14:08'), 'not stopped: the chip says when it tries again');
  assert.equal(live.storage?.text, T.S41.writeFailed('14:08'), 'not stopped: so does the S41 banner');
  assert.equal(retrySentence(input(rows)), '14:08', 'not stopped: and the S03 card');
  const stopped = [stop(1, 'assets', 'store', 'internal')];
  const m = statusModel(input(rows, { storage, stopped }));
  assert.equal(m.lines[0]!.chip, null, 'stopped: no chip with a retry that never comes');
  assert.equal(m.storage, null, 'stopped: no S41 write-failed banner (the entry says the store words)');
  assert.equal(m.lines[1]!.text, T.R3.one('Dask Morrow', T.S37.data.assets, T.R3.storeReason), 'the entry carries the store words instead');
  assert.equal(retrySentence(input(rows, { stopped })), null, 'stopped: no S03 retry time');
  // a call stop of an assets job persists `error` with its old next_due_at (COALESCE)
  const err = twelve((id) => (id === 2 ? { state: 'error', errorCode: 'internal', nextDueAt: at('14:05') } : {}));
  assert.equal(retrySentence(input(err)), '14:05');
  assert.equal(retrySentence(input(err, { stopped: [stop(2, 'assets', 'call', 'internal')] })), null);
});

test('R3: the Home tile and the status item skip a stopped job: no "ESI not answering", no attention severity (review I2)', () => {
  // a call stop persists `error` on a row with data: 6 h 40 min since its last good time
  const rows = twelve((id) => (id === 1 ? { state: 'error', errorCode: 'internal', lastOkAt: at('08:00'), nextDueAt: at('08:30') } : {}));
  const of = (o: Partial<StatusInput>) => ({ status: input(rows, o), points: [], on: {} });
  const live = tileModel(of({}));
  assert.ok(live.lines.includes(T.S46.notAnswering('08:00')), 'not stopped: the tile says so');
  assert.equal(live.severity, 'attention', 'not stopped: failing for more than 6 h');
  assert.equal(itemModel(of({}))!.text, T.S46.item.notAnswering);
  const stopped = { stopped: [stop(1, 'assets', 'call', 'internal')] };
  const tile = tileModel(of(stopped));
  assert.equal(tile.lines.includes(T.S46.notAnswering('08:00')), false, 'stopped: ESI answered, the job will not run again');
  assert.equal(tile.severity, 'normal');
  assert.equal(itemModel(of(stopped))!.kind, 'synced');
});

test('R3: too_large gives way to the S41 full banner only while that banner shows; on a database that is not full (the plugin\'s write cap, a host refusal) it is an entry like any store stop', () => {
  const MB = 1024 * 1024;
  const rows = [...twelve(), row({ ownerCharId: 5, kind: 'wallet', lastOkAt: at('14:08') })];
  const stopped = [stop(5, 'wallet', 'store', 'too_large')];
  const one = T.R3.one('Aster Quill', T.S37.data.wallet, T.R3.storeReason);
  const linesOf = (storage: StatusInput['storage']) => { const m = statusModel(input(rows, { stopped, storage })); return { entry: m.lines.find((l) => l.id === 'stopped') ?? null, banner: m.storage?.text ?? null }; };
  for (const [what, storage] of [['no reading', undefined], ['no usage yet', { usage: null, fullAt: null }], ['half full', { usage: { bytes: 512 * MB, quotaBytes: 1024 * MB }, fullAt: null }]] as const) {
    const got = linesOf(storage);
    assert.deepEqual([got.entry?.text, got.entry?.action, got.banner], [one, 'try-again', null], what);
  }
  for (const [what, storage] of [['a refused history write', { usage: null, fullAt: at('14:00') }], ['at the quota', { usage: { bytes: 1024 * MB, quotaBytes: 1024 * MB }, fullAt: null }]] as const) {
    const got = linesOf(storage);
    assert.equal(got.entry, null, `${what}: no entry`);
    assert.equal(got.banner, statusModel(input(rows, { storage })).storage?.text, `${what}: the S41 full banner speaks`);
    assert.ok(got.banner !== null && got.banner.startsWith(T.S41.full('X').slice(0, 12)), `${what}: ${got.banner}`);
  }
});

test('R3: while the Try again of the stopped job runs its entry has no Try again (review M3); prices stopped by too_large keeps Try now on its own line (review M4)', () => {
  const stopped = [stop(5, 'wallet', 'store', 'internal')];
  const entry = (o: Partial<StatusInput>): [string, string | null] => { const l = statusModel(input(twelve(), { stopped, ...o })).lines.find((x) => x.id === 'stopped')!; return [l.text, l.action ?? null]; };
  const idle = entry({});
  assert.equal(idle[1], 'try-again');
  assert.deepEqual(entry({ running: new Set(['5/wallet/5']) }), [idle[0], null], 'running: the same words, no second press');
  assert.deepEqual(entry({ running: new Set(['6/wallet/6']) }), idle, 'another job running: the button stays');
  // too_large on a full database adds no entry (its S41 banner speaks), so the price line keeps its own button
  const m = statusModel(input(twelve(), { price: { fetchedAt: at('07:40'), nextDueAt: at('08:40'), errorCode: null }, stopped: [stop(0, 'prices', 'store', 'too_large')], storage: { usage: null, fullAt: at('14:00') } }));
  assert.deepEqual(m.lines.map((l) => [l.id, l.action ?? null]), [['sync', null], ['prices', 'try-now']]);
});

test('R3: prices stopped before any book was fetched: "not available yet" with no button of its own (the entry has Try again)', () => {
  const m = statusModel(input(twelve(), { price: { fetchedAt: null, nextDueAt: at('14:10'), errorCode: 'bad_params' }, stopped: [stop(0, 'prices', 'call', 'bad_params')] }));
  assert.deepEqual(m.lines.map((l) => [l.text, l.action ?? null]), [
    [T.S36.synced('14:20', 12, '15:20'), null],
    ['Prices is stopped for this session. EVE-Cyno sent a request ESI cannot accept.', 'try-again'],
    [T.S26.notAvailable, null],
  ]);
});

test('R3: the Sync dialog: a stopped job tried again shows Syncing; kinds without a row of their own get one only while stopped (Blueprints, Corp blueprints, char_public as Roles); the Prices row', () => {
  const syncing = detailRows(input([row({ ownerCharId: 5, kind: 'wallet' })], { stopped: [stop(5, 'wallet', 'store', 'internal')], running: new Set(['5/wallet/5']) }));
  assert.equal(syncing.groups[0]!.rows[0]!.state, T.S37.state.syncing, 'a running Try again wins over the stop');
  const rows = [row({ ownerCharId: 5, kind: 'wallet' }), row({ ownerCharId: 5, kind: 'blueprints' }), row({ ownerCharId: 5, kind: 'char_public' }), row({ ownerCharId: 5, kind: 'corp_blueprints', subjectId: 98000001 })];
  const data = (stopped: StoppedJob[]): string[] => detailRows(input(rows, { stopped })).groups[0]!.rows.map((r) => `${r.data}:${r.state}`);
  assert.deepEqual(data([]), ['Wallet:Current'], 'no stop: no new row');
  const cb = { ...stop(5, 'corp_blueprints', 'call', 'internal'), subjectId: 98000001 };
  assert.deepEqual(data([stop(5, 'blueprints', 'call', 'bad_params'), stop(5, 'char_public', 'call', 'not_found'), cb]), ['Wallet:Current', 'Blueprints:Error', 'Roles:Error', 'Corp blueprints:Error']);
  const line = (s: StoppedJob): string => statusModel(input(rows, { stopped: [s] })).lines.find((l) => l.action === 'try-again')!.text;
  assert.equal(line(stop(5, 'blueprints', 'call', 'bad_params')), 'Aster Quill: Blueprints is stopped for this session. EVE-Cyno sent a request ESI cannot accept.');
  assert.equal(line(stop(5, 'char_public', 'call', 'not_found')), 'Aster Quill: Roles is stopped for this session. The character is not known to EVE-Cyno.');
  assert.equal(line(cb), 'Aster Quill: Corp blueprints is stopped for this session. EVE-Cyno failed internally.');
  assert.equal(line(stop(5, 'names', 'store', 'internal')), 'Aster Quill: Names is stopped for this session. Assets could not save the last update.');
  const p = detailRows(input(rows, { stopped: [stop(0, 'prices', 'store', 'internal')] })).prices!;
  assert.deepEqual([p.state, p.next, p.note, p.tryAgain], [T.S37.state.error, '–', 'Assets could not save the last update. Stopped for this session.', true]);
});

// A station-book job stopped for the session by the store's fault leaves no meta of its own (the outcome write failed). The feed writes nothing for it
// (the pages read the engine's record through `bookStop`); the status line keeps no entry for that job (the marks own the state).
test('MA-1: the feed keeps no sync-line entry for a station-book stop and writes nothing (the pages read a store stop from the engine)', async () => {
  const mk = (stopped: unknown[]) => statusFeed(
    { characters: { list: async () => [{ id: 1, name: 'Dask Morrow' }] }, settings: { get: async () => ({}) }, clock: { now: () => NOW, timeZone: 'UTC' } } as never,
    { all: async () => ({ rows: [] }), write: async () => { throw new Error('the feed must not write'); } } as never,
    { snapshot: () => ({ cycle: null, stopped }) } as never);
  const job = { ownerCharId: 1, kind: 'station_book', subjectId: 0 };
  assert.deepEqual((await mk([{ job, by: 'store', code: 'internal', note: null }]).input()).stopped, []);
  assert.deepEqual((await mk([{ job, by: 'call', code: 'internal', note: null }]).input()).stopped, []);
});
