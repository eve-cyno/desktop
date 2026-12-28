// The S29 frames of design/board-history-2026-11-03.html on the fake DOM (the banner, the narrow one, after Delete, the failure line), and the
// page side: asks at 80 %, Not now hides it for 7 days, the after-text never claims a size that was not measured, a failed delete keeps the banner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { FakeDb } from './fakes/db.js';
import { FakeClock } from './fakes/clock.js';
import { openStore } from '../src/store/store.js';
import { createPruneBanner, pruneBannerHost, pruneLine } from '../src/view/prune-banner.js';
import { statusFeed } from '../src/pages/status-feed.js';
import { statusModel } from '../src/logic/statusline.js';
import { S29, S41 } from '../src/strings.js';
import type { HostPort } from '../src/ports.js';
import type { Store } from '../src/store/store.js';
import type { Engine } from '../src/sync/engine.js';

const board = loadBoard('history');
const fakeTexts = (n: FakeNode): string[] => {
  const out: string[] = [];
  const walk = (x: FakeNode): void => { if (x.nodeType === 3) { const t = (x.textContent ?? '').trim(); if (t) out.push(t); return; } for (const k of x.childNodes) walk(k); };
  walk(n);
  return out;
};
const banners = (cap: string): BNode[] => findAll(frameByCaption(board, cap).root, 'as-banner');
const MB = 1_048_576;
const noop = { onDelete() {}, onNotNow() {}, onClose() {} };

test('S29 frame 1: the asking banner equals the board (838 of 1,024 MB), shape with ids and texts', () => {
  const want = banners('S29 At 80 %')[0]!;
  const b = createPruneBanner(makeDom().doc, { usedMb: 838, quotaMb: 1024 }, noop);
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(b)), []);
  assert.deepEqual(fakeTexts(b), textsOf(want));
  assert.equal(b.getAttribute('data-tone'), 'warn');
});

test('S29 frame 3 (narrow): the same texts; only the radiogroup is named by aria-label there instead of by the span', () => {
  const want = banners('S29 Narrow')[0]!;
  const b = createPruneBanner(makeDom().doc, { usedMb: 838, quotaMb: 1024 }, noop);
  assert.deepEqual(fakeTexts(b), textsOf(want));
});

test('S29 frame 2: after Delete, the board shows rows and size; ours names rows and date, and the size only when measured', () => {
  const want = banners('S29 After Delete')[0]!;
  const withSize = createPruneBanner(makeDom().doc, { usedMb: 838, quotaMb: 1024, done: { rows: 412_880, before: '5 Nov 2025', usedMb: 512 } }, noop);
  assert.deepEqual(diffShapes(shapeOfBoard(want), shapeOfFake(withSize)), []);
  assert.deepEqual(fakeTexts(withSize), ['Deleted 412,880 old rows from before 5 Nov 2025. Assets now uses 512 MB.']);
  const noSize = createPruneBanner(makeDom().doc, { usedMb: 838, quotaMb: 1024, done: { rows: 1, before: '5 Nov 2025' } }, noop);
  assert.deepEqual(fakeTexts(noSize), ['Deleted 1 old row from before 5 Nov 2025.'], 'no size sentence without a measured drop');
});

test('S29 frame 4: the failure line equals the board; the asking banner stays', () => {
  const f = frameByCaption(board, 'S29 The delete failed');
  const line = findAll(f.root, 'as-sline').at(-1)!;
  const got = pruneLine(makeDom().doc, { kind: 'failed' });
  assert.deepEqual(diffShapes(shapeOfBoard(line), shapeOfFake(got)), []);
  assert.deepEqual(fakeTexts(got), textsOf(line));
  assert.equal(got.getAttribute('data-tone'), 'bad');
});

test('S29: 1 year is the default; arrows move the choice and the delete gets it', async () => {
  const dom = makeDom();
  const got: string[] = [];
  const b = createPruneBanner(dom.doc, { usedMb: 838, quotaMb: 1024 }, { ...noop, onDelete: (c) => { got.push(c); } });
  dom.root.appendChild(b);
  const radios = byClass(b, 'as-seg')[0]!.childNodes;
  assert.deepEqual(radios.map((r) => r.getAttribute('aria-checked')), ['true', 'false', 'false']);
  byClass(b, 'danger')[0]!.click();
  await settle(); // the button is disabled until the delete settles
  radios[0]!.listeners.get('keydown')![0]!({ type: 'keydown', key: 'ArrowRight', target: radios[0]!, defaultPrevented: false, preventDefault() {} });
  assert.deepEqual(radios.map((r) => r.getAttribute('tabindex')), ['-1', '0', '-1']);
  byClass(b, 'danger')[0]!.click();
  await settle();
  assert.deepEqual(got, ['1y', '6m']);
});

// ---- page side ------------------------------------------------------------------------------------------------------------------
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
async function rig(opts: { bytes: () => number; failWrite?: boolean; pruned?: () => void }) {
  const db = new FakeDb();
  const store = await openStore(db);
  const clock = new FakeClock(Date.parse('2026-11-09T12:00:00Z'), 'UTC');
  const dom = makeDom();
  const status = dom.doc.createElement('div'), tabs = dom.doc.createElement('div');
  dom.root.appendChild(status); dom.root.appendChild(tabs);
  const said: object[] = [], polite: string[] = [];
  const hostDb = { usage: async () => ({ bytes: opts.bytes(), quotaBytes: 1024 * MB }) };
  const wrapped: Store = opts.failWrite
    ? { ...store, write: async (n: string, s: any) => { if (n === 'history.prune') throw new Error('x'); return store.write(n, s); } } as Store
    : store;
  const host = pruneBannerHost(dom.doc, { root: dom.root, status, tabs, announcer: { polite: (t: string) => { polite.push(t); } } } as any, { store: wrapped, db: hostDb, clock, settings: { get: async () => ({}) }, say: (l) => said.push(l), ...(opts.pruned ? { pruned: opts.pruned } : {}) });
  const banner = (): FakeNode | undefined => byClass(dom.root, 'as-banner')[0];
  return { db, store, clock, dom, host, said, polite, banner };
}
const seedOld = (db: FakeDb, n: number, at: number): void => {
  const ins = db.raw.prepare('INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type) VALUES (1, 1, 1, ?, ?, ?)');
  for (let i = 0; i < n; i++) ins.run(i + 1, at, 'x');
};

test('S29 page: below 80 % nothing shows; at 82 % the question shows once, after the status block', async () => {
  let bytes = 700 * MB;
  const r = await rig({ bytes: () => bytes });
  await r.host.check(); assert.equal(r.banner(), undefined);
  bytes = 840 * MB;
  await r.host.check(); await r.host.check();
  assert.equal(byClass(r.dom.root, 'as-banner').length, 1);
  assert.deepEqual(fakeTexts(r.banner()!)[0], 'Assets uses 840 MB of its 1,024 MB.');
  assert.equal(r.dom.root.childNodes.indexOf(r.banner()!), 1, 'right after the status block');
  r.host.stop();
});

test('S29 page: Not now hides it for 7 days, then it asks again; a stored future time is overwritten with now', async () => {
  const r = await rig({ bytes: () => 840 * MB });
  await r.host.check();
  byClass(r.banner()!, 'as-btn')[1]!.click(); await settle();
  assert.equal(r.banner(), undefined);
  await r.host.check(); assert.equal(r.banner(), undefined, 'asked just now');
  r.clock.jump(6 * 86_400_000); await r.host.check(); assert.equal(r.banner(), undefined);
  r.clock.jump(86_400_000); await r.host.check(); assert.ok(r.banner(), 'after 7 days');
  r.host.stop();
  const f = await rig({ bytes: () => 840 * MB });
  await f.store.write('t', [{ sql: "INSERT OR REPLACE INTO meta (key, value) VALUES ('prune_asked_at', ?1)", params: [String(f.clock.now() + 365 * 86_400_000)] }]);
  await f.host.check();
  assert.equal(f.banner(), undefined, 'a future time silences, not for ever');
  const v = (await f.store.all({ name: 'x', sql: "SELECT value FROM meta WHERE key = 'prune_asked_at'", params: [] })).rows[0]![0];
  assert.equal(Number(v), f.clock.now(), 'overwritten with now');
  f.clock.jump(7 * 86_400_000); await f.host.check(); assert.ok(f.banner());
  f.host.stop();
});

test('S29 page: Delete removes only rows older than the choice, then shows rows and date and NO size when the size did not fall', async () => {
  const r = await rig({ bytes: () => 840 * MB });
  seedOld(r.db, 3, Date.parse('2024-01-01T00:00:00Z'));
  await r.host.check();
  byClass(r.banner()!, 'danger')[0]!.click(); await settle();
  const t = fakeTexts(r.banner()!);
  assert.deepEqual(t, ['Deleted 3 old rows from before 9 Nov 2025.'], 'no "Assets now uses" without a measured drop');
  assert.equal(byClass(r.banner()!, 'as-ib')[0]!.getAttribute('aria-label'), S29.close);
  assert.equal(Number((r.db.raw.prepare('SELECT COUNT(*) AS n FROM journal').get() as { n: number }).n), 0);
  byClass(r.banner()!, 'as-ib')[0]!.click();
  assert.equal(r.banner(), undefined, 'Close removes it');
  await r.host.check(); assert.equal(r.banner(), undefined, 'the delete counts as an answer: no new question for 7 days');
  r.host.stop();
});

test('S29 page: the size line shows when the measured size fell', async () => {
  let bytes = 840 * MB;
  const r = await rig({ bytes: () => bytes });
  seedOld(r.db, 2, Date.parse('2024-01-01T00:00:00Z'));
  await r.host.check();
  // the size falls once the write has run: the reading after it is smaller
  const w = r.db.write.bind(r.db);
  r.db.write = (async (...a: Parameters<typeof w>) => { const x = await w(...a); if (a[1] === 'history.prune') bytes = 500 * MB; return x; }) as typeof r.db.write;
  byClass(r.banner()!, 'danger')[0]!.click(); await settle();
  assert.deepEqual(fakeTexts(r.banner()!), ['Deleted 2 old rows from before 9 Nov 2025. Assets now uses 500 MB.']);
  r.host.stop();
});

test('S29 page: an unreadable size before the delete does not break it: the delete runs and the after-text has no size line', async () => {
  let calls = 0;
  const r = await rig({ bytes: () => { calls++; if (calls === 2) throw new Error('usage failed'); return 840 * MB; } });
  seedOld(r.db, 2, Date.parse('2024-01-01T00:00:00Z'));
  await r.host.check();
  byClass(r.banner()!, 'danger')[0]!.click(); await settle();
  assert.deepEqual(fakeTexts(r.banner()!), ['Deleted 2 old rows from before 9 Nov 2025.']);
  assert.equal(Number((r.db.raw.prepare('SELECT COUNT(*) AS n FROM journal').get() as { n: number }).n), 0);
  r.host.stop();
});

test('S29 page: while the delete runs the Delete button is disabled and aria-busy, two clicks give one history.prune write, and the result is announced politely', async () => {
  const r = await rig({ bytes: () => 840 * MB });
  seedOld(r.db, 2, Date.parse('2024-01-01T00:00:00Z'));
  await r.host.check();
  let writes = 0, release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const w = r.db.write.bind(r.db);
  r.db.write = (async (...a: Parameters<typeof w>) => { if (a[1] === 'history.prune') { writes++; await gate; } return w(...a); }) as typeof r.db.write;
  const del = byClass(r.banner()!, 'danger')[0]!;
  del.click(); await settle();
  assert.equal(del.hasAttribute('disabled'), true, 'disabled while it runs');
  assert.equal(del.getAttribute('aria-busy'), 'true');
  del.click(); await settle();
  release(); await settle();
  assert.equal(writes, 1, 'one history.prune write');
  assert.deepEqual(r.polite, ['Deleted 2 old rows from before 9 Nov 2025.']);
  r.host.stop();
});

test('S29 page: after a failed delete the Delete button works again and has the focus back', async () => {
  const r = await rig({ bytes: () => 840 * MB, failWrite: true });
  await r.host.check();
  const del = byClass(r.banner()!, 'danger')[0]!;
  del.focus(); del.click(); await settle();
  assert.equal(del.hasAttribute('disabled'), false);
  assert.equal(del.getAttribute('aria-busy'), null);
  assert.equal(r.dom.doc.activeElement === del, true);
  assert.deepEqual(r.polite, []);
  r.host.stop();
});

test('S29 page: a failed delete keeps the banner, says the failure line and deletes nothing', async () => {
  const r = await rig({ bytes: () => 840 * MB, failWrite: true });
  seedOld(r.db, 2, Date.parse('2024-01-01T00:00:00Z'));
  await r.host.check();
  const b = r.banner()!;
  byClass(b, 'danger')[0]!.click(); await settle();
  assert.equal(r.banner(), b, 'the banner stays');
  assert.equal(r.said.length, 1);
  assert.deepEqual(fakeTexts(r.said[0] as FakeNode), [S29.failed]);
  assert.equal(Number((r.db.raw.prepare('SELECT COUNT(*) AS n FROM journal').get() as { n: number }).n), 2);
  r.host.stop();
});

test('S29 page: checked every 10 minutes', async () => {
  let bytes = 700 * MB;
  const r = await rig({ bytes: () => bytes });
  bytes = 840 * MB;
  await r.clock.advance(10 * 60_000 + 1); await settle();
  assert.ok(r.banner());
  r.host.stop();
});

test('S41: its 80 % text never shows (S29 asks); the full banner stays', async () => {
  const mk = (bytes: number) => statusFeed({
    characters: { list: async () => [] }, settings: { get: async () => ({}) }, clock: { now: () => 1_000_000, timeZone: 'UTC' },
    db: { usage: async () => ({ bytes, quotaBytes: 1024 * MB }) },
  } as unknown as HostPort, { all: async () => ({ rows: [] }) } as unknown as Store, { snapshot: () => ({ cycle: null }) } as unknown as Engine);
  const at82 = statusModel(await mk(840 * MB).input());
  assert.equal(at82.storage, null);
  const full = statusModel(await mk(1024 * MB).input());
  assert.equal(full.storage?.text, S41.full('1,024'));
});

// The open business tab reads again after a delete, so it neither shows nor exports the deleted rows.
test('L-2: a successful Delete tells the page once; a failed one does not', async () => {
  let n = 0;
  const ok = await rig({ bytes: () => 840 * MB, pruned: () => { n++; } });
  seedOld(ok.db, 2, Date.parse('2024-01-01T00:00:00Z'));
  await ok.host.check();
  byClass(ok.banner()!, 'danger')[0]!.click(); await settle();
  assert.equal(n, 1);
  ok.host.stop();
  const bad = await rig({ bytes: () => 840 * MB, failWrite: true, pruned: () => { n++; } });
  await bad.host.check();
  byClass(bad.banner()!, 'danger')[0]!.click(); await settle();
  assert.equal(n, 1, 'a failed delete changed nothing');
  bad.host.stop();
});
