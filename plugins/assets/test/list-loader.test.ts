// Page-side list loader: store pages -> holder chunks, loading counts, the notice above 2 000 000, reload of one holder after a
// swap, the anchor. The loader talks to a real ListEngine through `send`, so what lands in the column set is what the Worker would hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListLoader, MAX_ROWS, type LoadState, type LoaderHolder } from '../src/pages/list-loader.js';
import { EventBus } from '../src/sync/events.js';
import type { Store } from '../src/store/store.js';
import { ListEngine, stubQueryRunner, stubTreeRunner } from '../src/worker/engine.js';
import type { HolderChunkMsg, Msg, WorkerMsg } from '../src/worker/protocol.js';
import { BIT_COPY, BIT_SINGLETON } from '../src/worker/columns.js';
import { flagLabel } from '../src/logic/flags.js';
import { generate, characterA } from './fixtures/assets.js';
import { T } from './fixtures/packs.js';
import type { FakeDb } from './fakes/db.js';
import { OUTCOME, RUN, openFresh, seedSync, stage, stageRows, swap } from './store-util.js';

const A: LoaderHolder = { idx: 0, ownerCharId: 9001, holderId: 9001 };
const B: LoaderHolder = { idx: 1, ownerCharId: 9002, holderId: 9002 };
const MIB = 1024 * 1024;

interface Rig { db: FakeDb; store: Store; engine: ListEngine; // `engine` may be replaced (reset test)
 sent: Msg[]; replies: WorkerMsg[]; progress: [number, number][]; states: LoadState[]; bus: EventBus; loader: ListLoader }

async function seed(rig: { store: Store }, h: LoaderHolder, n: number, seedNo: number, run = RUN): Promise<void> {
  await stage(rig.store, stageRows(generate(n, seedNo), h.ownerCharId, h.holderId, run));
  await swap(rig.store, h.ownerCharId, h.holderId, run, { ...OUTCOME, at: run + 5000 });
}

async function rig(opts: { store?: (s: Store) => Store; maxRows?: number } = {}): Promise<Rig> {
  const { db, store } = await openFresh();
  for (const h of [A, B]) seedSync(db, h.ownerCharId, h.holderId); // both owners exist: the swap writes only for a live owner
  const sent: Msg[] = [], replies: WorkerMsg[] = [], progress: [number, number][] = [], states: LoadState[] = [];
  const bus = new EventBus();
  let gen = 0;
  const self = { engine: new ListEngine(stubQueryRunner, stubTreeRunner) };
  const loader = new ListLoader({
    store: opts.store ? opts.store(store) : store,
    send: m => { sent.push(m); replies.push(...self.engine.run(m)); },
    nextGen: () => ++gen,
    onProgress: (n, total) => progress.push([n, total]),
    onState: s => states.push(s),
    events: bus,
    ...(opts.maxRows !== undefined ? { maxRows: opts.maxRows } : {}),
  });
  return Object.assign(self, { db, store, sent, replies, progress, states, bus, loader });
}

const types = (r: Rig) => r.sent.map(m => m.type);
const chunks = (r: Rig) => r.sent.filter((m): m is HolderChunkMsg => m.type === 'holder-chunk');
const bytes = (c: HolderChunkMsg) => [c.itemId, c.typeId, c.quantity, c.locationId, c.rootId, c.rootType, c.flag, c.bits, c.depth].reduce((s, a) => s + a.byteLength, 0);

test('the cap is 2 000 000 rows (spec 5.7, S16)', () => { assert.equal(MAX_ROWS, 2_000_000); });

test('load: begin, then chunks of one db page each (every one under 1 MiB), then end; the column set holds the holder, sorted, parents resolved', async () => {
  const r = await rig();
  const rows = generate(25_000, 1);
  await stage(r.store, stageRows(rows, A.ownerCharId, A.holderId));
  await swap(r.store);
  let queries = 0;
  const q = r.db.query.bind(r.db);
  r.db.query = (p => { if (p.sql.includes('FROM asset a')) queries++; return q(p); }) as typeof r.db.query;
  const st = await r.loader.loadAll([A]);
  assert.deepEqual(st, { state: 'ready', rows: 25_000 });
  assert.ok(chunks(r).length >= 2, `25 000 rows do not fit one 1 MiB page, got ${chunks(r).length}`);
  assert.equal(queries, chunks(r).length, 'one chunk per db page');
  for (const c of chunks(r)) { assert.ok(bytes(c) <= MIB); assert.ok(c.itemId.length > 0); }
  const t = types(r);
  assert.equal(t[0], 'load-begin');
  assert.equal(t[t.length - 1], 'load-end');
  assert.ok(t.slice(1, -1).every(x => x === 'holder-chunk'));
  const gens = new Set(r.sent.map(m => (m as { gen: number }).gen));
  assert.equal(gens.size, 1, 'one load, one gen');
  assert.deepEqual(r.sent[0], { type: 'load-begin', gen: [...gens][0], total: 25_000 });
  const c = r.engine.cols;
  assert.equal(c.length, 25_000);
  assert.deepEqual(r.replies.at(-1), { type: 'loaded', gen: [...gens][0], rows: 25_000, total: 25_000 });
  for (let i = 1; i < c.length; i++) assert.ok(c.itemId[i] > c.itemId[i - 1]);
  const ids = new Set(rows.map(x => x.item_id));
  assert.ok(Array.from(c.itemId.subarray(0, c.length)).every(id => ids.has(id)));
  const nested = rows.filter(x => x.location_type === 'item').length;
  assert.ok(nested > 0);
  assert.equal(Array.from(c.parent.subarray(0, c.length)).filter(p => p >= 0).length, nested, 'a row has a parent exactly when its container is an item');
});

test('rows carry their columns: quantity, type, flag, singleton and copy bits, depth, custom name', async () => {
  const r = await rig();
  await stage(r.store, stageRows(characterA()));
  await swap(r.store);
  r.db.raw.prepare("INSERT INTO item_name VALUES (9001, 9001, 1001, 'Big Truck', 1)").run();
  await r.loader.loadAll([A]);
  const c = r.engine.cols;
  const at = (id: number) => c.findRow(0, id);
  assert.equal(c.quantity[at(1)], 120000);
  assert.equal(c.typeId[at(1001)], T.mammoth);
  assert.ok(c.bits[at(1001)] & BIT_SINGLETON);
  assert.ok(c.bits[at(1031)] & BIT_COPY);
  assert.equal(c.bits[at(1)], 0);
  assert.equal(c.depth[at(1006)], 3);
  assert.equal(c.parent[at(1011)], at(1001));
  assert.equal(c.flags[c.flag[at(1011)]].label, 'Cargo');
  assert.equal(c.flags[c.flag[at(1)]].label, 'Hangar');
  assert.equal(c.roots[c.root[at(1)]].id, 60003760);
  assert.equal(c.names.get(at(1001)), 'Big Truck');
  assert.equal(c.names.size, 1);
});

test('a flag name goes out once, with the first chunk that uses it, across chunks and holders', async () => {
  const r = await rig();
  await seed(r, A, 12_000, 1);
  await seed(r, B, 3_000, 2);
  await r.loader.loadAll([A, B]);
  const sentNames = chunks(r).flatMap(c => c.flagNames);
  assert.equal(new Set(sentNames).size, sentNames.length);
  assert.deepEqual(sentNames.map(n => flagLabel(n)).sort(), r.engine.cols.flags.map(f => f.label).sort(), 'the loader sends ESI names, the column set keeps their labels');
  assert.equal(r.engine.cols.length, 15_000);
});

test('S14: progress reports rows loaded and the total, from 0 to the end, never backwards', async () => {
  const r = await rig();
  await seed(r, A, 30_000, 1);
  await seed(r, B, 4_000, 2);
  await r.loader.loadAll([A, B]);
  assert.deepEqual(r.progress[0], [0, 34_000]);
  assert.deepEqual(r.progress.at(-1), [34_000, 34_000]);
  assert.ok(r.progress.length >= 5, `start, three or more pages of A, one of B: ${r.progress.length}`);
  for (let i = 1; i < r.progress.length; i++) { assert.ok(r.progress[i][0] > r.progress[i - 1][0]); assert.equal(r.progress[i][1], 34_000); }
  assert.deepEqual(r.states[0], { state: 'loading', loaded: 0, total: 34_000 });
  assert.deepEqual(r.states.at(-1), { state: 'ready', rows: 34_000 });
});

test('S16: above 2 000 000 rows nothing is loaded and the state names the count; exactly 2 000 000 loads', async () => {
  const fake = (n: number) => (s: Store): Store => ({ ...s, all: q => (q.name.endsWith('.count') ? Promise.resolve({ columns: ['n'], rows: [[n]] }) : s.all(q)) });
  const over = await rig({ store: fake(2_000_001) });
  assert.deepEqual(await over.loader.loadAll([A]), { state: 'too_many', total: 2_000_001 });
  assert.deepEqual(over.sent, [], 'no load-begin, no chunk');
  assert.deepEqual(over.states, [{ state: 'too_many', total: 2_000_001 }]);
  const two = await rig({ store: fake(2_000_000), maxRows: MAX_ROWS });
  const st = await two.loader.loadAll([A]);
  assert.notEqual(st.state, 'too_many');
  assert.equal(two.sent[0]?.type, 'load-begin');
});

test('S16: two holders that together pass the cap count together; a lower cap drops what was loaded', async () => {
  const r = await rig({ maxRows: 5_000 });
  await seed(r, A, 3_000, 1);
  await seed(r, B, 1_500, 2);
  assert.deepEqual(await r.loader.loadAll([A, B]), { state: 'ready', rows: 4_500 });
  await seed(r, B, 2_500, 2, RUN + 10_000_000);
  r.bus.emit({ type: 'swap', job: { ownerCharId: B.ownerCharId, kind: 'assets', subjectId: B.holderId }, rows: 2_500 });
  await r.loader.whenIdle();
  assert.deepEqual(r.states.at(-1), { state: 'too_many', total: 5_500 });
  assert.equal(r.engine.cols.length, 0, 'the view holds no rows in S16');
});

test('reload after a swap: holder-drop of that holder, fresh chunks for it only, the other holder is not sent again', async () => {
  const r = await rig();
  await seed(r, A, 6_000, 1);
  await seed(r, B, 2_000, 2);
  await r.loader.loadAll([A, B]);
  r.sent.length = 0; r.replies.length = 0; r.progress.length = 0;
  const fresh = generate(7_000, 3);
  await stage(r.store, stageRows(fresh, A.ownerCharId, A.holderId, RUN + 10_000_000));
  await swap(r.store, A.ownerCharId, A.holderId, RUN + 10_000_000, { ...OUTCOME, at: RUN + 10_005_000 });
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: 7_000 });
  await r.loader.whenIdle();
  const t = types(r);
  assert.deepEqual(r.sent[0], { type: 'holder-drop', holder: 0 });
  assert.equal(t[1], 'load-begin');
  assert.equal(t.at(-1), 'load-end');
  assert.ok(chunks(r).every(c => c.holder === 0));
  assert.deepEqual(r.sent[1], { type: 'load-begin', gen: (r.sent[1] as { gen: number }).gen, total: 7_000 });
  assert.deepEqual(r.progress.at(-1), [7_000, 7_000]);
  const c = r.engine.cols;
  assert.equal(c.length, 9_000);
  const ids0 = new Set(fresh.map(x => x.item_id));
  const seg0 = c.segment(0)!, seg1 = c.segment(1)!;
  assert.equal(seg0.end - seg0.start, 7_000);
  assert.ok(Array.from(c.itemId.subarray(seg0.start, seg0.end)).every(id => ids0.has(id)), 'the swapped holder holds the new snapshot');
  assert.equal(seg1.end - seg1.start, 2_000);
  assert.deepEqual(r.states.at(-1), { state: 'ready', rows: 9_000 });
});

test('swap events of other kinds, unknown holders or before any load do nothing; two swaps reload one after the other without interleaving', async () => {
  const r = await rig();
  await seed(r, A, 2_000, 1);
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: 1 });
  await r.loader.whenIdle();
  assert.deepEqual(r.sent, [], 'nothing was loaded yet');
  await r.loader.loadAll([A]);
  r.sent.length = 0;
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'asset_names', subjectId: A.holderId }, rows: 1 });
  r.bus.emit({ type: 'swap', job: { ownerCharId: 1, kind: 'assets', subjectId: 1 }, rows: 1 });
  r.bus.emit({ type: 'page', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, k: 1, n: 2 });
  await r.loader.whenIdle();
  assert.deepEqual(r.sent, []);
  for (let i = 0; i < 2; i++) r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: 2_000 });
  await r.loader.whenIdle();
  const t = types(r);
  const pattern = ['holder-drop', 'load-begin', 'holder-chunk', 'load-end'];
  assert.deepEqual(t, [...pattern, ...pattern]);
  assert.equal(r.engine.cols.length, 2_000);
});

test('dropHolder (removal) sends holder-drop and forgets the holder', async () => {
  const r = await rig();
  await seed(r, A, 500, 1);
  await seed(r, B, 500, 2);
  await r.loader.loadAll([A, B]);
  r.sent.length = 0;
  r.loader.dropHolder(0);
  await r.loader.whenIdle();
  assert.deepEqual(r.sent, [{ type: 'holder-drop', holder: 0 }]);
  assert.equal(r.engine.cols.length, 500);
  r.sent.length = 0;
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: 1 });
  await r.loader.whenIdle();
  assert.deepEqual(r.sent, [], 'a dropped holder is not reloaded by a late swap');
});

test('anchor: the item the grid shows on top is found again after a reload; -1 when the swap removed it', async () => {
  const r = await rig();
  await seed(r, A, 3_000, 1);
  await seed(r, B, 1_000, 2);
  await r.loader.loadAll([A, B]);
  r.engine.run({ type: 'query', gen: 100, sort: [{ col: 'name', dir: 'asc' }] }); // the page's current view
  const keep = generate(3_000, 1)[1500].item_id;
  r.loader.setAnchor(keep);
  r.replies.length = 0;
  // the new snapshot of A is the old one without its first 100 rows, so the kept item sits 100 places earlier
  const fresh = generate(3_000, 1).slice(100);
  await stage(r.store, stageRows(fresh, A.ownerCharId, A.holderId, RUN + 10_000_000));
  await swap(r.store, A.ownerCharId, A.holderId, RUN + 10_000_000, { ...OUTCOME, at: RUN + 10_005_000 });
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: fresh.length });
  await r.loader.whenIdle();
  const end = r.sent.at(-1);
  assert.deepEqual(end, { type: 'load-end', gen: (end as { gen: number }).gen, anchor: keep });
  const res = r.replies.find(m => m.type === 'result');
  assert.ok(res && res.type === 'result');
  const c = r.engine.cols;
  const row = c.findRow(0, keep);
  assert.ok(row >= 0);
  assert.equal(res.anchor, row, 'the stub order is load order, so the index is the row');
  assert.equal(res.count, 3_900);

  r.loader.setAnchor(generate(3_000, 1)[10].item_id); // one of the removed rows
  r.replies.length = 0;
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: fresh.length });
  await r.loader.whenIdle();
  const gone = r.replies.find(m => m.type === 'result');
  assert.ok(gone && gone.type === 'result');
  assert.equal(gone.anchor, -1);

  r.loader.setAnchor(null);
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: fresh.length });
  await r.loader.whenIdle();
  // with no anchor the loader adds none: the query's own (if the page sent one) stays in force
  assert.deepEqual(r.sent.at(-1), { type: 'load-end', gen: (r.sent.at(-1) as { gen: number }).gen });
});

test('a store failure during a load drops the partial holder, ends the load and reports the code; the next load works', async () => {
  const r = await rig();
  await seed(r, A, 30_000, 1);
  const q = r.db.query.bind(r.db);
  let n = 0;
  r.db.query = (p => { if (p.sql.includes('FROM asset a') && ++n === 2) return Promise.reject(Object.assign(new Error('late'), { code: 'timeout' })); return q(p); }) as typeof r.db.query;
  const st = await r.loader.loadAll([A]);
  assert.deepEqual(st, { state: 'error', code: 'timeout' });
  assert.equal(r.engine.cols.length, 0);
  assert.equal(types(r).at(-1), 'load-end');
  r.db.query = q;
  assert.deepEqual(await r.loader.loadAll([A]), { state: 'ready', rows: 30_000 });
  assert.equal(r.engine.cols.length, 30_000);
});

test('C1: a holder of 25 000 rows loads whole through the keyset cursor of the real engine: three pages, every item once, in item id order', async () => {
  const r = await rig();
  const rows = generate(25_000, 4);
  await stage(r.store, stageRows(rows, A.ownerCharId, A.holderId));
  await swap(r.store);
  const asked: { cursor: string | undefined; keyset: string[] | undefined }[] = [];
  const q = r.db.query.bind(r.db);
  r.db.query = (p => { if (p.sql.includes('FROM asset a')) asked.push({ cursor: p.cursor, keyset: p.keyset }); return q(p); }) as typeof r.db.query;
  assert.deepEqual(await r.loader.loadAll([A]), { state: 'ready', rows: 25_000 });
  assert.deepEqual(chunks(r).map(c => c.itemId.length), [10_000, 10_000, 5_000]);
  assert.equal(asked.length, 3);
  assert.ok(asked.every(a => a.keyset?.join() === 'item_id'));
  assert.deepEqual(asked.map(a => a.cursor === undefined), [true, false, false]);
  const got = chunks(r).flatMap(c => Array.from(c.itemId));
  assert.deepEqual(got, rows.map(x => x.item_id).sort((a, b) => a - b));
  assert.equal(r.engine.cols.length, 25_000);
});

test('C1: a store that answers more: true with no cursor ends the load in the error state with a code; no half holder stays', async () => {
  const r = await rig();
  await seed(r, A, 12_000, 1);
  const q = r.db.query.bind(r.db);
  r.db.query = (async p => (p.sql.includes('FROM asset a') ? { ...(await q(p)), more: true, cursor: null } : q(p))) as typeof r.db.query;
  assert.deepEqual(await r.loader.loadAll([A]), { state: 'error', code: 'internal' });
  assert.equal(chunks(r).length, 0, 'the cut page is never sent');
  assert.equal(r.engine.cols.length, 0);
  assert.equal(types(r).at(-1), 'load-end');
});

test('an engine reset DURING a load stops it: nothing of the old load reaches the new engine, and the load asked after the reset is whole', async () => {
  const r = await rig();
  await seed(r, A, 25_000, 1);
  const q = r.db.query.bind(r.db);
  let n = 0, atReset = -1, second: Promise<LoadState> | undefined;
  r.db.query = (async p => {
    const res = await q(p);
    if (p.sql.includes('FROM asset a') && ++n === 2) { // the Worker is lost while page 2 is on its way (ListClient.onReset)
      r.engine = new ListEngine(stubQueryRunner, stubTreeRunner);
      atReset = r.sent.length;
      r.loader.engineReset();
      second = r.loader.loadAll([A]);
    }
    return res;
  }) as typeof r.db.query;
  await r.loader.loadAll([A]);
  const oldGen = (r.sent[0] as { gen: number }).gen;
  assert.equal(types(r).slice(0, atReset).join(), 'load-begin,holder-chunk', 'page 1 went to the old engine');
  assert.deepEqual(await second, { state: 'ready', rows: 25_000 });
  const after = r.sent.slice(atReset);
  assert.equal(after[0]?.type, 'load-begin');
  assert.ok(after.every(m => (m as { gen?: number }).gen !== oldGen), 'no chunk or load-end of the old gen');
  assert.equal(after.filter(m => m.type === 'load-begin').length, 1);
  assert.equal(after.filter(m => m.type === 'load-end').length, 1);
  assert.equal(after.filter(m => m.type === 'holder-drop').length, 0);
  assert.equal(r.engine.cols.length, 25_000);
  assert.deepEqual(r.replies.at(-1), { type: 'loaded', gen: (after[0] as { gen: number }).gen, rows: 25_000, total: 25_000 });
  assert.equal(r.replies.filter(m => m.type === 'error').length, 0, 'the new engine rejected nothing');
});

test('an engine reset during a reload after a swap stops that reload too', async () => {
  const r = await rig();
  await seed(r, A, 25_000, 1);
  await r.loader.loadAll([A]);
  await seed(r, A, 25_000, 2, RUN + 10_000_000);
  const q = r.db.query.bind(r.db);
  let n = 0, atReset = -1;
  r.db.query = (async p => {
    const res = await q(p);
    if (p.sql.includes('FROM asset a') && ++n === 2) { r.engine = new ListEngine(stubQueryRunner, stubTreeRunner); atReset = r.sent.length; r.loader.engineReset(); }
    return res;
  }) as typeof r.db.query;
  r.bus.emit({ type: 'swap', job: { ownerCharId: A.ownerCharId, kind: 'assets', subjectId: A.holderId }, rows: 25_000 });
  await r.loader.whenIdle();
  assert.ok(atReset > 0);
  assert.equal(r.sent.length, atReset, 'the reload sent nothing after the reset');
  assert.equal(r.engine.cols.length, 0);
});

test('an engine reset (fallback after a lost Worker) starts the flag table over: the next full load sends every flag name again', async () => {
  const r = await rig();
  await seed(r, A, 2_000, 1);
  await r.loader.loadAll([A]);
  const first = chunks(r).flatMap(c => c.flagNames);
  assert.ok(first.length > 0);
  r.sent.length = 0;
  r.engine = new ListEngine(stubQueryRunner, stubTreeRunner);
  r.loader.engineReset();
  await r.loader.loadAll([A]);
  assert.deepEqual(chunks(r).flatMap(c => c.flagNames), first);
  assert.equal(types(r).includes('holder-drop'), false, 'after a reset there is nothing to drop');
  assert.equal(r.engine.cols.length, 2_000);
});
