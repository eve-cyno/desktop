// Page side of the list Worker: generations, the 150 ms busy flag, the fallback and its 8 ms slices, Worker failures.
// A fake Worker records posts; time is virtual. Shapes are compared with deepEqual on plain data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUSY_MS, FALLBACK_TEXT, ListClient, QUERY_WATCHDOG_MS, READY_TIMEOUT_MS, type ClientOptions, type EngineLike, type WorkerLike } from '../src/pages/worker-client.js';
import { PATTERN_TIMEOUT_TEXT } from '../src/logic/filter.js';
import type { HolderChunkMsg, Msg, QueryMsg, ReadyMsg, WorkerMsg } from '../src/worker/protocol.js';
import { FakeClock } from './fakes/clock.js';
import { T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const init = (): Msg => ({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: 1 });
const q = (gen: number): QueryMsg => ({ type: 'query', gen, sort: [{ col: 'name', dir: 'asc' }] });
const READY: ReadyMsg = { type: 'ready', typesVersion: 'v', packIndex: { stationIds: new Float64Array(0), systemIds: new Int32Array(0), shipOrContainerTypeIds: new Int32Array(0) } };

class FakeWorker implements WorkerLike {
  posts: { m: Msg; transfer: Transferable[] | undefined }[] = [];
  terminated = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessageerror: ((e: unknown) => void) | null = null;
  postMessage(m: unknown, transfer?: Transferable[]): void { this.posts.push({ m: m as Msg, transfer }); }
  terminate(): void { this.terminated = true; }
  say(data: unknown): void { this.onmessage?.({ data }); }
  get types(): string[] { return this.posts.map(p => p.m.type); }
}

function rig(o: Partial<ClientOptions> & { throws?: boolean } = {}): { clock: FakeClock; w: FakeWorker; c: ListClient; got: WorkerMsg[]; busy: boolean[] } {
  const clock = new FakeClock(1000);
  const w = new FakeWorker();
  const c = new ListClient({ clock, createWorker: () => { if (o.throws) throw new Error('no worker'); return w; }, ...o });
  const got: WorkerMsg[] = [], busy: boolean[] = [];
  c.onMessage(m => got.push(m)); c.onBusy(b => busy.push(b));
  return { clock, w, c, got, busy };
}

test('start: state messages go out at once, others wait for ready and then go in order; ready switches the mode', () => {
  const { w, c, got } = rig();
  assert.equal(c.mode, 'starting');
  c.send(init());
  c.send({ type: 'load-begin', gen: 1, total: 5 });
  c.send(q(2));
  assert.deepEqual(w.types, ['init'], 'init is not transferred (a fallback may need it)');
  assert.deepEqual(w.posts[0].transfer, []);
  w.say(READY);
  assert.equal(c.mode, 'worker');
  assert.deepEqual(w.types, ['init', 'load-begin', 'query']);
  assert.deepEqual(got.map(m => m.type), ['ready']);
  assert.equal(c.statusText(), null);
  c.send(q(3));
  assert.equal(w.types.length, 4, 'after ready, sent at once');
});

test('chunks are transferred', () => {
  const { w, c } = rig();
  w.say(READY);
  const n = 2;
  const chunk: HolderChunkMsg = {
    type: 'holder-chunk', gen: 1, holder: 0, itemId: new Float64Array(n), typeId: new Int32Array(n), quantity: new Float64Array(n), locationId: new Float64Array(n),
    rootId: new Float64Array(n), rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: [], bits: new Uint8Array(n), depth: new Uint8Array(n), names: [],
  };
  c.send(chunk);
  assert.equal(w.posts[0].transfer?.length, 9);
});

test('generations: an answer older than the newest request of its channel is dropped; equal and newer pass; channels are independent', () => {
  const { w, c, got } = rig();
  w.say(READY); got.length = 0;
  c.send(q(1)); c.send(q(2)); c.send({ type: 'detail', gen: 1, row: 0 });
  w.say({ type: 'result', gen: 1, count: 9, total: 9 });
  w.say({ type: 'result', gen: 2, count: 3, total: 9 });
  c.send({ type: 'window', gen: 2, start: 0, count: 5, cols: ['id'] });
  w.say({ type: 'rows', gen: 2, start: 0, rows: [] });
  w.say({ type: 'detail', gen: 1, fields: {} });
  c.send({ type: 'tree-window', gen: 4, start: 0, count: 5 });
  w.say({ type: 'rows', gen: 1, start: 0, rows: [] });
  assert.deepEqual(got.map(m => [m.type, 'gen' in m ? m.gen : -1]), [['result', 2], ['rows', 2], ['detail', 1]]);
});

test('errors are always delivered, including bad_message with gen 0', () => {
  const { w, c, got } = rig();
  w.say(READY); got.length = 0;
  c.send(q(5));
  w.say({ type: 'error', gen: 0, code: 'bad_message' });
  assert.deepEqual(got, [{ type: 'error', gen: 0, code: 'bad_message' }]);
});

test('tree-expand rides the tree channel: it is slow (busy), and a tree answer older than it is dropped', async () => {
  const { clock, w, c, got, busy } = rig();
  w.say(READY); got.length = 0;
  c.send({ type: 'tree-expand', gen: 3, all: true });
  assert.deepEqual(w.posts.at(-1)!.m, { type: 'tree-expand', gen: 3, all: true });
  w.say({ type: 'tree-rows', gen: 2, start: 0, total: 0, rows: [] });
  assert.equal(got.length, 0, 'older than the expand');
  await clock.advance(150);
  assert.deepEqual(busy, [true]);
  w.say({ type: 'tree-rows', gen: 3, start: 0, total: 0, rows: [] });
  assert.deepEqual(got.map(m => m.type), ['tree-rows']);
  assert.deepEqual(busy, [true, false]);
});

test('busy: set only after 150 ms without an answer, cleared by the answer; a fast answer never shows it', async () => {
  const { clock, w, c, busy } = rig();
  w.say(READY);
  c.send(q(1));
  await clock.advance(149);
  assert.deepEqual(busy, []);
  await clock.advance(1);
  assert.deepEqual(busy, [true]);
  assert.equal(c.isBusy(), true);
  w.say({ type: 'result', gen: 1, count: 1, total: 1 });
  assert.deepEqual(busy, [true, false]);
  c.send(q(2));
  await clock.advance(100);
  w.say({ type: 'result', gen: 2, count: 1, total: 1 });
  await clock.advance(500);
  assert.deepEqual(busy, [true, false], 'no second pulse');
  assert.equal(clock.pending, 0);
});

// An error settles only the request it belongs to. A Worth error (`of: 'worth'`) ends the Worth wait and nothing else; an error without `of` ends the waits
// of the list, tree, detail ... channels and never the Worth wait (the two gen counters are apart, so their numbers meet by chance).
test('an error that belongs to the Worth request does not end a waiting list query, even with a higher gen', async () => {
  const { clock, w, c, busy } = rig();
  w.say(READY);
  c.send(q(5)); await clock.advance(150);
  assert.deepEqual(busy, [true]);
  w.say({ type: 'error', gen: 9, code: 'internal', of: 'worth' });
  assert.deepEqual(busy, [true], 'the list query still waits');
  assert.equal(c.isBusy(), true);
  w.say({ type: 'result', gen: 5, count: 1, total: 1 });
  assert.deepEqual(busy, [true, false]);
});
test('an error that belongs to the Worth request ends the Worth wait (its gen or lower)', async () => {
  const { clock, w, c, busy } = rig();
  w.say(READY);
  c.send({ type: 'worth', gen: 3 } as Msg); await clock.advance(150);
  assert.deepEqual(busy, [true]);
  w.say({ type: 'error', gen: 2, code: 'internal', of: 'worth' });
  assert.deepEqual(busy, [true], 'an older Worth gen does not reach the newer request');
  w.say({ type: 'error', gen: 3, code: 'internal', of: 'worth' });
  assert.deepEqual(busy, [true, false]);
});
test('an error without `of` does not end a waiting Worth request, even with a higher gen', async () => {
  const { clock, w, c, busy } = rig();
  w.say(READY);
  c.send({ type: 'worth', gen: 3 } as Msg); await clock.advance(150);
  w.say({ type: 'error', gen: 9, code: 'pattern_invalid' });
  assert.deepEqual(busy, [true], 'the Worth request still waits');
  w.say({ type: 'worth-result', gen: 3 } as WorkerMsg);
  assert.deepEqual(busy, [true, false]);
});

test('busy stays on while a newer request waits: a stale answer does not clear it', async () => {
  const { clock, w, c, busy } = rig();
  w.say(READY);
  c.send(q(1)); await clock.advance(150);
  c.send(q(2));
  w.say({ type: 'result', gen: 1, count: 1, total: 1 });
  assert.equal(c.isBusy(), true);
  w.say({ type: 'result', gen: 2, count: 1, total: 1 });
  assert.deepEqual(busy, [true, false]);
});

test('fallback when the Worker cannot be built: status text, state replayed in order, replies from a real ListEngine', async () => {
  const { clock, c, got } = rig({ throws: true });
  assert.equal(c.mode, 'fallback');
  assert.equal(c.statusText(), 'Lists respond slower here: filtering runs on the page.');
  assert.equal(FALLBACK_TEXT, c.statusText());
  c.send(init());
  c.send({ type: 'holders', holders: [{ idx: 0, ownerId: 1, name: 'A', attention: false, dataAsOf: null }] });
  c.send({ type: 'load-begin', gen: 1, total: 1 });
  c.send({
    type: 'holder-chunk', gen: 1, holder: 0, itemId: Float64Array.of(10), typeId: Int32Array.of(T.tritanium), quantity: Float64Array.of(3), locationId: Float64Array.of(60003760),
    rootId: Float64Array.of(60003760), rootType: new Uint8Array(1), flag: new Uint16Array(1), flagNames: ['Hangar'], bits: new Uint8Array(1), depth: new Uint8Array(1), names: [],
  });
  c.send({ type: 'load-end', gen: 1 });
  c.send(q(2));
  assert.equal(got.length, 0, 'nothing runs before the page yields to the clock');
  await clock.advance(0);
  assert.deepEqual(got.map(m => m.type), ['ready', 'loaded', 'result']);
  assert.deepEqual(got[2], { type: 'result', gen: 2, count: 1, total: 1 });
  assert.equal(c.ready?.type, 'ready');
});

test('fallback after 2 s without ready: the Worker is stopped, init (copied, not transferred) is replayed, held messages follow', async () => {
  const { clock, w, c, got } = rig();
  c.send(init());
  c.send(q(1));
  await clock.advance(1999);
  assert.equal(c.mode, 'starting');
  await clock.advance(1);
  assert.equal(c.mode, 'fallback');
  assert.equal(w.terminated, true);
  await clock.advance(0);
  assert.deepEqual(got.map(m => m.type), ['ready', 'result']);
  w.say(READY); // a late word from the dead Worker
  assert.equal(got.length, 2);
});

test('fallback slices: the page runs about 8 ms per timer step, then lets the clock go; older queries are skipped', async () => {
  const clock = new FakeClock(0);
  const steps: string[] = [];
  const engine: EngineLike = {
    *handle(m) {
      steps.push(`start ${m.type}${'gen' in m ? m.gen : ''}`);
      for (let i = 0; i < 3; i++) { clock.jump(5); yield; steps.push('y'); }
      return m.type === 'query' ? [{ type: 'result', gen: m.gen, count: 0, total: 0 }] : [];
    },
  };
  const c = new ListClient({ clock, createWorker: () => { throw new Error('x'); }, makeEngine: () => engine });
  const got: WorkerMsg[] = [];
  c.onMessage(m => got.push(m));
  c.send(q(1)); c.send(q(2)); c.send(q(3));
  await clock.advance(0);
  assert.deepEqual(steps, ['start query3', 'y'], 'two engine steps (10 ms) fill one slice; queries 1 and 2 were replaced');
  assert.equal(got.length, 0);
  await clock.advance(0);
  assert.deepEqual(steps, ['start query3', 'y', 'y', 'y']);
  assert.deepEqual(got, [{ type: 'result', gen: 3, count: 0, total: 0 }]);
});

test('Worker failures: a malformed message, onerror and a throwing postMessage fall back; after ready the page is told to reload', async () => {
  for (const how of ['malformed', 'onerror', 'messageerror'] as const) {
    const { clock, w, c } = rig();
    const resets: number[] = [];
    c.onReset(() => resets.push(1));
    c.send(init());
    w.say(READY);
    if (how === 'malformed') w.say({ type: 'result', gen: 'x' });
    else if (how === 'onerror') w.onerror?.({});
    else w.onmessageerror?.({});
    assert.equal(c.mode, 'fallback', how);
    assert.equal(w.terminated, true);
    assert.deepEqual(resets, [1]);
    await clock.advance(0);
    assert.equal(c.ready?.type, 'ready', 'the page engine answered init again');
  }
  const t = rig();
  t.w.postMessage = () => { throw new Error('closed'); };
  t.w.say(READY);
  t.c.send(q(1));
  assert.equal(t.c.mode, 'fallback');
  const before = rig();
  before.w.say({ nonsense: 1 });
  assert.equal(before.c.mode, 'fallback');
  assert.equal(before.got.length, 0, 'a failure before ready does not ask for a reload');
});

test('F5a B17: the 2 s ready timer starts when init is sent, so a slow page before init does not switch to the fallback', async () => {
  const { clock, w, c } = rig();
  await clock.advance(1500); // the page prepares the packs and the first sync is busy
  assert.equal(c.mode, 'starting');
  c.send(init());
  await clock.advance(1999); // 3.5 s after the client was built, 1.999 s after init
  assert.equal(c.mode, 'starting', 'the Worker still has its 2 s for the pack decode');
  assert.equal(w.terminated, false);
  w.say(READY);
  assert.equal(c.mode, 'worker');
  await clock.advance(5000);
  assert.equal(c.mode, 'worker');
  assert.equal(clock.pending, 0);
  // and a Worker that stays silent for 2 s after init still loses
  const s = rig();
  await s.clock.advance(1500);
  s.c.send(init());
  await s.clock.advance(2000);
  assert.equal(s.c.mode, 'fallback');
  assert.equal(s.w.terminated, true);
});

test('F5a B4: the page fallback answers like the Worker: an engine fault is an internal error, a malformed message is bad_message, waiting requests settle', async () => {
  const seen: string[] = [];
  const engine: EngineLike = {
    *handle(m) {
      seen.push(m.type === 'places' ? `places ${m.roots[0]?.label.length}` : m.type);
      if (m.type === 'query' && m.gen === 1) throw new Error('boom');
      return m.type === 'query' ? [{ type: 'result', gen: m.gen, count: 0, total: 0 }] : [];
    },
  };
  const { clock, c, got, busy } = rig({ throws: true, makeEngine: () => engine });
  c.send(q(1));
  await clock.advance(0);
  assert.deepEqual(got, [{ type: 'error', gen: 1, code: 'internal' }], 'the request that met the fault is answered');
  await clock.advance(500);
  assert.deepEqual(busy, [], 'nothing is left waiting');
  c.send(q(2));
  await clock.advance(0);
  assert.deepEqual(got.at(-1), { type: 'result', gen: 2, count: 0, total: 0 }, 'the engine goes on with the next message');

  // a malformed message never reaches the engine
  got.length = 0; seen.length = 0;
  c.send({ type: 'query', gen: 5, sort: 'x' } as unknown as Msg);
  c.send({ type: 'tree-window', gen: 6, start: 0, count: 500 });
  c.send({ type: 'places', roots: [{ id: 1, kind: 'planet', label: 'x', systemId: null }] } as unknown as Msg);
  await clock.advance(0);
  assert.deepEqual(got, [
    { type: 'error', gen: 5, code: 'bad_message' }, { type: 'error', gen: 6, code: 'bad_message' }, { type: 'error', gen: 0, code: 'bad_message' },
  ]);
  assert.deepEqual(seen, []);
  await clock.advance(500);
  assert.deepEqual(busy, [], 'the waiting query and tree requests were released by their errors');

  // a valid message is the parsed one: an overlong label arrives cut
  c.send({ type: 'places', roots: [{ id: 1, kind: 'named', label: 'L'.repeat(5000), systemId: null }] });
  await clock.advance(0);
  assert.deepEqual(seen, ['places 4096']);
});

test('close stops the timers and the Worker', async () => {
  const { clock, w, c } = rig();
  c.send(q(1));
  c.close();
  assert.equal(w.terminated, true);
  assert.equal(clock.pending, 0);
});

// A query the Worker never answers (a pattern that runs away inside one regex test, where the 200 ms cap is never read) must not leave
// the list busy for ever. The watchdog stops that Worker, answers the query as pattern_timeout and goes on with a fresh Worker.
function rigMany(o: { failAfter?: number; engine?: EngineLike } = {}): { clock: FakeClock; ws: FakeWorker[]; c: ListClient; log: string[]; got: WorkerMsg[] } {
  const clock = new FakeClock(1000);
  const ws: FakeWorker[] = [];
  const c = new ListClient({
    clock,
    createWorker: () => { if (o.failAfter !== undefined && ws.length >= o.failAfter) throw new Error('no worker'); const w = new FakeWorker(); ws.push(w); return w; },
    ...(o.engine ? { makeEngine: () => o.engine! } : {}),
  });
  const log: string[] = [], got: WorkerMsg[] = [];
  c.onMessage(m => { got.push(m); log.push(m.type === 'error' ? `error ${m.gen} ${m.code}` : m.type); });
  c.onReset(() => log.push('reset'));
  c.onMode(m => log.push(`mode ${m}`));
  return { clock, ws, c, log, got };
}
const stateMsgs = (): Msg[] => [
  init(),
  { type: 'settings', timeBasis: 'utc', staleHours: 24, now: 1 } as Msg,
  { type: 'holders', holders: [{ idx: 0, ownerId: 1, name: 'A', attention: false, dataAsOf: null }] },
];

test('AU-I1 watchdog: a query unanswered 5 s after it went busy stops the Worker, is answered as pattern_timeout, and a fresh Worker gets the state', async () => {
  const { clock, ws, c, log, got } = rigMany();
  for (const m of stateMsgs()) c.send(m);
  ws[0]!.say(READY);
  log.length = 0;
  c.send(q(7));
  await clock.advance(BUSY_MS + QUERY_WATCHDOG_MS - 1);
  assert.equal(ws[0]!.terminated, false, 'not before the watchdog time');
  assert.equal(c.isBusy(), true);
  await clock.advance(1);
  assert.equal(ws[0]!.terminated, true);
  assert.equal(ws.length, 2, 'a fresh Worker');
  assert.deepEqual(ws[1]!.types, ['init', 'settings', 'holders'], 'the kept state, in fallback order; never the stuck query');
  assert.deepEqual(got.at(-1), { type: 'error', gen: 7, code: 'pattern_timeout', text: PATTERN_TIMEOUT_TEXT });
  assert.deepEqual(log, ['error 7 pattern_timeout', 'reset'], 'the error first (the page restores its last good filter), then the reset; no fallback');
  assert.equal(c.mode, 'worker');
  assert.equal(c.isBusy(), false);
  // the page's next query waits for the fresh Worker's ready, then goes to it
  c.send(q(8));
  assert.deepEqual(ws[1]!.types, ['init', 'settings', 'holders']);
  ws[1]!.say(READY);
  assert.deepEqual(ws[1]!.types, ['init', 'settings', 'holders', 'query']);
  ws[0]!.say({ type: 'result', gen: 8, count: 1, total: 1 }); // a late word from the stopped Worker
  assert.equal(got.filter(m => m.type === 'result').length, 0);
  ws[1]!.say({ type: 'result', gen: 8, count: 1, total: 1 });
  assert.deepEqual(got.at(-1), { type: 'result', gen: 8, count: 1, total: 1 });
  assert.ok(!log.includes('mode fallback'));
});

test('AU-I1 watchdog: a query answered in time, or replaced and answered, never stops the Worker; no timer is left', async () => {
  const { clock, ws, c } = rigMany();
  c.send(init()); ws[0]!.say(READY);
  c.send(q(1));
  await clock.advance(BUSY_MS + QUERY_WATCHDOG_MS - 10);
  c.send(q(2));
  ws[0]!.say({ type: 'result', gen: 2, count: 0, total: 0 });
  await clock.advance(QUERY_WATCHDOG_MS * 3);
  assert.equal(ws[0]!.terminated, false);
  assert.equal(ws.length, 1);
  assert.equal(clock.pending, 0);
});

test('AU-I1 watchdog: when no fresh Worker can be built the fallback takes over, the stuck query is not run on the page, the error comes before the reset', async () => {
  const ran: string[] = [];
  const engine: EngineLike = {
    *handle(m) { ran.push(`${m.type}${'gen' in m ? m.gen : ''}`); return m.type === 'query' ? [{ type: 'result', gen: m.gen, count: 0, total: 0 }] : m.type === 'init' ? [READY] : []; },
  };
  const { clock, ws, c, log, got } = rigMany({ failAfter: 1, engine });
  c.send(init()); ws[0]!.say(READY);
  log.length = 0;
  c.send(q(3));
  c.onMessage(m => { if (m.type === 'error' && m.gen === 3) c.send(q(4)); }); // the page restores its last good filter
  await clock.advance(BUSY_MS + QUERY_WATCHDOG_MS);
  assert.equal(ws[0]!.terminated, true);
  assert.equal(c.mode, 'fallback');
  assert.deepEqual(log.slice(0, 3), ['mode fallback', 'error 3 pattern_timeout', 'reset']);
  await clock.advance(0);
  assert.deepEqual(ran, ['init', 'query4']);
  assert.deepEqual(got.at(-1), { type: 'result', gen: 4, count: 0, total: 0 });
});

test('AU-I1 watchdog: a fresh Worker that never says ready falls back after the ready timeout and asks the page to reload', async () => {
  const { clock, ws, c, log } = rigMany();
  c.send(init()); ws[0]!.say(READY);
  c.send(q(1));
  await clock.advance(BUSY_MS + QUERY_WATCHDOG_MS);
  assert.equal(ws.length, 2);
  log.length = 0;
  await clock.advance(READY_TIMEOUT_MS);
  assert.equal(ws[1]!.terminated, true);
  assert.equal(c.mode, 'fallback');
  assert.deepEqual(log.slice(0, 2), ['mode fallback', 'reset']);
});

test('AU-I1 review: any message from the live Worker re-arms the watchdog: a Worker always one query behind is never stopped', async () => {
  const { clock, ws, c } = rigMany();
  c.send(init()); ws[0]!.say(READY);
  let gen = 1;
  c.send(q(gen));
  for (let s = 1; s <= 20; s++) { // every second the page sends the next query and the Worker answers the one before
    await clock.advance(1000);
    c.send(q(++gen));
    ws[0]!.say({ type: 'result', gen: gen - 1, count: 0, total: 0 });
  }
  assert.equal(ws[0]!.terminated, false);
  assert.equal(ws.length, 1);
});

test('AU-I1 review: messages of other channels also prove the thread alive; a Worker silent for the watchdog time after a query is stopped once', async () => {
  const { clock, ws, c, log } = rigMany();
  c.send(init()); ws[0]!.say(READY);
  c.send(q(1));
  for (let s = 0; s < 12; s++) { await clock.advance(1000); ws[0]!.say({ type: 'loaded', gen: 0, rows: 0 } as unknown as WorkerMsg); }
  assert.equal(ws[0]!.terminated, false, 'a busy but talking Worker is left alone');
  log.length = 0;
  await clock.advance(BUSY_MS + QUERY_WATCHDOG_MS);
  assert.equal(ws[0]!.terminated, true);
  assert.deepEqual(log, ['error 1 pattern_timeout', 'reset']);
  await clock.advance(QUERY_WATCHDOG_MS * 4);
  assert.equal(ws.length, 2);
});

// A watchdog reset loses a Worth request that waited in the stopped Worker; its wait ends, so the list is not busy for ever.
test('AU-I1 watchdog (r2 L-1): a Worth request in flight when the watchdog resets the Worker ends with a Worth error, and the client is not busy', async () => {
  const { clock, ws, c, got } = rigMany();
  for (const m of stateMsgs()) c.send(m);
  ws[0]!.say(READY);
  c.send(q(7));
  c.worth({ gen: 3 } as never);
  await clock.advance(BUSY_MS + QUERY_WATCHDOG_MS);
  assert.equal(ws.length, 2);
  assert.ok(got.some(m => m.type === 'error' && m.of === 'worth' && m.gen === 3), 'the Worth page hears of it');
  assert.equal(c.isBusy(), false);
  c.send(q(8));
  ws[1]!.say(READY);
  ws[1]!.say({ type: 'result', gen: 8, count: 1, total: 1 });
  assert.equal(c.isBusy(), false);
});

// A Worker crash with a Worth request in flight ends the Worth wait with the Worth error too (the fall-back drops the posted request).
test('AU-I1 crash (r2b L3): a Worker error with a Worth request in flight ends with a Worth error, and the client is not busy', async () => {
  const { clock, ws, c, got } = rigMany();
  for (const m of stateMsgs()) c.send(m);
  ws[0]!.say(READY);
  c.send(q(7));
  c.worth({ gen: 3 } as never);
  ws[0]!.onerror?.({});
  await clock.advance(50);
  assert.ok(got.some(m => m.type === 'error' && m.of === 'worth' && m.gen === 3), 'the Worth page hears of it');
  assert.equal(c.isBusy(), false);
});
