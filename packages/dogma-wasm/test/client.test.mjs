// The client against a fake Worker (no wasm, no Go): FIFO, one in flight, cancel, timeout, watermark, lifecycle, fatal reasons, limits, MANIFEST check.
//   npm --prefix ../../host exec -- tsc -p packages/dogma-wasm/tsconfig.json   (the build step; `npm test` in this package does it)
//   node --test packages/dogma-wasm/test/client.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { createDogmaWasm, DEFAULT_IDLE_MS } = await import(pathToFileURL(join(here, '..', 'build', 'js', 'packages', 'dogma-wasm', 'src', 'client.js')).href); // a bare C:\ path is not a valid ESM specifier on Windows

const MANIFEST = { engineProtocol: 1, engineVersion: '1+v1.2.3', sdeVersion: 'sde-1', hashVersion: 2 };
const READY = { protocol: 1, version: '1+v1.2.3', sdeVersion: 'sde-1', hashVersion: 2 };
const META = { version: '1+v1.2.3', sdeVersion: 'sde-1', hashVersion: 2 };
const MIB = 1024 * 1024;

class FakeWorker {
  constructor(url) { this.url = url; this.posted = []; this.terminated = false; this.onmessage = null; this.onerror = null; }
  postMessage(m) { this.posted.push(m); }
  terminate() { this.terminated = true; }
  emit(data) { if (!this.terminated) this.onmessage?.({ data }); }
  ready(data = READY, memBytes = 1000) { this.emit({ t: 'ready', data, memBytes }); }
  answer(id, result, memBytes = 1000) { this.emit({ t: 'res', id, line: JSON.stringify({ id, result }), memBytes }); }
  engineError(id, code, message) { this.emit({ t: 'res', id, line: JSON.stringify({ id, error: { code, message } }), memBytes: 1000 }); }
  fatal(reason) { this.emit({ t: 'fatal', reason }); }
}

function clock() {
  let now = 0; let next = 1; const timers = new Map();
  return {
    setTimeout(fn, ms) { const h = next++; timers.set(h, { at: now + ms, fn }); return h; },
    clearTimeout(h) { timers.delete(h); },
    advance(ms) {
      now += ms;
      for (const [h, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now && timers.has(h)) { timers.delete(h); t.fn(); }
    },
    pending: () => timers.size,
  };
}

function fakeDocument(state = 'visible') {
  const listeners = new Set();
  return {
    visibilityState: state,
    addEventListener(type, fn) { if (type === 'visibilitychange') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'visibilitychange') listeners.delete(fn); },
    set(s) { this.visibilityState = s; for (const fn of [...listeners]) fn(); },
    count: () => listeners.size,
  };
}

function make(extra = {}) {
  const workers = []; const c = clock(); const document = fakeDocument();
  const api = createDogmaWasm({
    manifest: MANIFEST, workerUrl: 'worker.js', timers: c, document,
    createWorker: (url) => { const w = new FakeWorker(url); workers.push(w); return w; },
    ...extra,
  });
  return { api, workers, c, document, last: () => workers[workers.length - 1] };
}
const tick = () => new Promise((r) => setImmediate(r));
const rejection = async (p) => { try { await p; } catch (e) { return e; } assert.fail('expected a rejection'); };
const lineOf = (w, i = 0) => JSON.parse(w.posted[i].line);

test('no Worker until the first call; the request waits for engine.ready', async () => {
  const { api, workers } = make();
  assert.equal(api.state(), 'idle');
  assert.equal(workers.length, 0);
  const p = api.parse({ text: 'x' });
  assert.equal(workers.length, 1);
  assert.equal(workers[0].url, 'worker.js');
  assert.equal(api.state(), 'starting');
  assert.equal(workers[0].posted.length, 0);
  workers[0].ready();
  assert.equal(api.state(), 'ready');
  assert.equal(workers[0].posted.length, 1);
  assert.deepEqual(workers[0].posted[0], { t: 'req', id: 1, line: '{"id":1,"method":"parse","params":{"text":"x"}}' });
  workers[0].answer(1, { fits: [], engine: META });
  assert.deepEqual(await p, { fits: [], engine: META });
});

test('a method without params writes no params member', async () => {
  const { api, last } = make();
  const p = api.implantSets();
  last().ready();
  assert.equal(last().posted[0].line, '{"id":1,"method":"implantSets"}');
  last().answer(1, { sets: [], engine: META });
  await p;
});

test('one Worker per client; FIFO; one request in flight', async () => {
  const { api, workers, last } = make();
  const a = api.render({ fit: {}, name: 'a', format: 'eft' });
  const b = api.hash({ fit: { n: 2 } });
  const c = api.hash({ fit: { n: 3 } });
  last().ready();
  assert.equal(workers.length, 1);
  assert.equal(last().posted.length, 1);
  assert.equal(lineOf(last(), 0).method, 'render');
  last().answer(1, { text: 'a' });
  assert.deepEqual(await a, { text: 'a' });
  assert.equal(last().posted.length, 2);
  assert.equal(lineOf(last(), 1).id, 2);
  last().answer(2, { hash: 'b' });
  await b;
  assert.equal(last().posted.length, 3);
  assert.equal(lineOf(last(), 2).params.fit.n, 3);
  last().answer(3, { hash: 'c' });
  await c;
  assert.equal(workers.length, 1);
});

test('engine error lines map through the host table', async () => {
  const { api, last } = make();
  const cases = [
    ['bad_params', 'fit.modules[3].typeId: must be an integer', 'bad_params', 'fit.modules[3].typeId: must be an integer'],
    ['bad_params', 'some internal wording', 'bad_params', 'fit: the engine refused the parameters'],
    ['too_large', 'result is big', 'too_large', 'fit: result is larger than 4 MiB'],
    ['not_found', 'whatever', 'not_found', 'jobId: no such job'],
    ['rate_limited', 'at most 4', 'rate_limited', 'fit: too many jobs are waiting'],
    ['something_else', 'a path of the engine host', 'internal', 'the fitting engine failed'],
  ];
  let id = 0;
  for (const [code, message, wantCode, wantMessage] of cases) {
    const p = api.hash({ fit: {} });
    if (id === 0) last().ready();
    id++;
    last().engineError(id, code, message);
    const e = await rejection(p);
    assert.equal(e.code, wantCode);
    assert.equal(e.message, wantMessage);
  }
  const p = api.hash({ fit: {} });
  last().engineError(++id, 'bad_params', 'a.b: ' + 'x'.repeat(500));
  assert.equal((await rejection(p)).message.length, 200);
});

test('an answer line that is not JSON rejects internal', async () => {
  const { api, last } = make();
  const p = api.hash({ fit: {} });
  last().ready();
  last().emit({ t: 'res', id: 1, line: 'not json', memBytes: 1 });
  assert.equal((await rejection(p)).code, 'internal');
});

test('dogmaHandle failures: fatal and closed are unavailable, the others internal', async () => {
  const { api, last } = make();
  const p = api.hash({ fit: {} });
  last().ready();
  last().emit({ t: 'fail', id: 1, reason: 'bad_line' });
  assert.equal((await rejection(p)).code, 'internal');
  const q = api.hash({ fit: {} });
  last().emit({ t: 'fail', id: 2, reason: 'closed' });
  const e = await rejection(q);
  assert.equal(e.code, 'unavailable');
  assert.equal(e.reason, 'engine');
});

test('cancel rejects the in-flight call, terminates the Worker, keeps the queue and respawns', async () => {
  const { api, workers } = make();
  const a = api.hash({ fit: { n: 1 } });
  const b = api.hash({ fit: { n: 2 } });
  workers[0].ready();
  api.cancel();
  const e = await rejection(a);
  assert.equal(e.code, 'cancelled');
  assert.equal(workers[0].terminated, true);
  assert.equal(workers.length, 2);
  workers[1].ready();
  assert.equal(workers[1].posted.length, 1);
  assert.equal(lineOf(workers[1]).params.fit.n, 2);
  workers[1].answer(lineOf(workers[1]).id, { hash: 'b' });
  assert.deepEqual(await b, { hash: 'b' });
});

test('cancel with nothing in flight does nothing', async () => {
  const { api, workers } = make();
  api.cancel();
  assert.equal(workers.length, 0);
  const p = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {});
  await p;
  api.cancel();
  assert.equal(workers[0].terminated, false);
});

test('a late answer of a terminated Worker is ignored', async () => {
  const { api, workers } = make();
  const a = api.hash({ fit: {} });
  workers[0].ready();
  const stale = workers[0].onmessage;
  api.cancel();
  await rejection(a);
  const b = api.hash({ fit: {} });
  workers[1].ready();
  stale({ data: { t: 'res', id: 1, line: '{"id":1,"result":{"stale":true}}', memBytes: 1 } });
  workers[1].answer(lineOf(workers[1]).id, { fresh: true });
  assert.deepEqual(await b, { fresh: true });
});

test('timeout: 30 s per call terminates, rejects timeout and respawns for the queue; the ready wait counts', async () => {
  const { api, workers, c } = make({ idleMs: Infinity });
  const a = api.hash({ fit: { n: 1 } });
  const b = api.hash({ fit: { n: 2 } });
  c.advance(29_999);
  assert.equal(workers[0].terminated, false);
  c.advance(1);
  const e = await rejection(a);
  assert.equal(e.code, 'timeout');
  assert.equal(workers[0].terminated, true);
  assert.equal(workers.length, 2);
  workers[1].ready();
  assert.equal(lineOf(workers[1]).params.fit.n, 2);
  // The queued call's 30 s start when it is dispatched, not when it was queued.
  c.advance(29_000);
  workers[1].answer(lineOf(workers[1]).id, { hash: 'b' });
  assert.deepEqual(await b, { hash: 'b' });
  assert.equal(c.pending(), 0);
});

test('a call that is answered in time never times out', async () => {
  const { api, last, c } = make({ idleMs: Infinity });
  const p = api.hash({ fit: {} });
  last().ready();
  last().answer(1, { ok: 1 });
  await p;
  c.advance(60_000);
  assert.equal(last().terminated, false);
});

test('memory watermark: above it the Worker is recycled after the answer; at it, not', async () => {
  const { api, workers } = make({ memWatermarkBytes: 5000 });
  const a = api.hash({ fit: {} });
  workers[0].ready(READY, 4000);
  workers[0].answer(1, { n: 1 }, 5000);
  assert.deepEqual(await a, { n: 1 });
  assert.equal(workers[0].terminated, false);
  const b = api.hash({ fit: {} });
  workers[0].answer(2, { n: 2 }, 5001);
  assert.deepEqual(await b, { n: 2 });
  assert.equal(workers[0].terminated, true);
  assert.equal(api.state(), 'idle');
  const c2 = api.hash({ fit: {} });
  assert.equal(workers.length, 2);
  workers[1].ready();
  workers[1].answer(lineOf(workers[1]).id, { n: 3 });
  assert.deepEqual(await c2, { n: 3 });
});

test('the default watermark is the measured constant (T6): below it no recycling, above it the Worker is recycled', async () => {
  const { api, workers } = make();
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {}, 268_435_456);
  await a;
  assert.equal(workers[0].terminated, false);
  const b = api.hash({ fit: {} });
  workers[0].answer(2, {}, 268_435_457);
  await b;
  assert.equal(workers[0].terminated, true);
});

test('a queued call is served by the respawned Worker after a recycle', async () => {
  const { api, workers } = make({ memWatermarkBytes: 10 });
  const a = api.hash({ fit: { n: 1 } });
  const b = api.hash({ fit: { n: 2 } });
  workers[0].ready();
  workers[0].answer(1, {}, 11);
  await a;
  assert.equal(workers[0].terminated, true);
  assert.equal(workers.length, 2);
  workers[1].ready();
  assert.equal(lineOf(workers[1]).params.fit.n, 2);
  workers[1].answer(lineOf(workers[1]).id, { ok: 1 });
  await b;
});

test('disposeOnHidden: hidden idle terminates now; hidden in flight terminates after the answer', async () => {
  const { api, workers, document, c } = make();
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {});
  await a;
  document.set('hidden');
  assert.equal(workers[0].terminated, true);
  assert.equal(api.state(), 'idle');
  document.set('visible');
  const b = api.hash({ fit: {} });
  workers[1].ready();
  document.set('hidden');
  assert.equal(workers[1].terminated, false);
  workers[1].answer(lineOf(workers[1]).id, { ok: 1 });
  assert.deepEqual(await b, { ok: 1 });
  c.advance(0);
  assert.equal(workers[1].terminated, true);
});

test('disposeOnHidden false keeps the Worker; dispose removes the listener', async () => {
  const { api, workers, document } = make({ disposeOnHidden: false });
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {});
  await a;
  document.set('hidden');
  assert.equal(workers[0].terminated, false);
  assert.equal(document.count(), 0);
  const second = make();
  assert.equal(second.document.count(), 1);
  second.api.dispose();
  assert.equal(second.document.count(), 0);
});

test('idleMs terminates an idle Worker; a new call cancels the timer', async () => {
  const { api, workers, c } = make({ idleMs: 1000 });
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {});
  await a;
  c.advance(999);
  assert.equal(workers[0].terminated, false);
  const b = api.hash({ fit: {} });
  c.advance(5000);
  assert.equal(workers[0].terminated, false);
  workers[0].answer(2, {});
  await b;
  c.advance(1000);
  assert.equal(workers[0].terminated, true);
  assert.equal(api.state(), 'idle');
});

test('dispose terminates, rejects what is pending and refuses later calls', async () => {
  const { api, workers } = make();
  const a = api.hash({ fit: {} });
  const b = api.hash({ fit: {} });
  workers[0].ready();
  api.dispose();
  assert.equal(workers[0].terminated, true);
  assert.equal((await rejection(a)).code, 'cancelled');
  assert.equal((await rejection(b)).code, 'cancelled');
  const e = await rejection(api.hash({ fit: {} }));
  assert.equal(e.code, 'unavailable');
  assert.equal(workers.length, 1);
});

for (const reason of ['compile', 'start']) {
  test(`fatal ${reason} before ready: state failed, every call is unavailable, no respawn`, async () => {
    const { api, workers } = make();
    const a = api.hash({ fit: {} });
    const b = api.hash({ fit: {} });
    workers[0].fatal(reason);
    for (const p of [a, b]) {
      const e = await rejection(p);
      assert.equal(e.code, 'unavailable');
      assert.equal(e.reason, reason);
    }
    assert.equal(api.state(), 'failed');
    assert.equal(workers[0].terminated, true);
    const e = await rejection(api.parse({ text: 'x' }));
    assert.equal(e.reason, reason);
    assert.equal(workers.length, 1);
  });
}

test('a Worker error event before ready is a start failure; after ready an engine failure', async () => {
  const one = make();
  const a = one.api.hash({ fit: {} });
  one.last().onerror({ message: '' });
  assert.equal((await rejection(a)).reason, 'start');
  assert.equal(one.api.state(), 'failed');

  const two = make();
  const b = two.api.hash({ fit: {} });
  two.last().ready();
  two.last().onerror({ message: '' });
  const e = await rejection(b);
  assert.equal(e.reason, 'engine');
  assert.equal(two.api.state(), 'idle');
});

test('a Worker that cannot be created is a start failure', async () => {
  const api = createDogmaWasm({ manifest: MANIFEST, createWorker: () => { throw new Error('blocked'); }, timers: clock(), document: fakeDocument() });
  const e = await rejection(api.hash({ fit: {} }));
  assert.equal(e.code, 'unavailable');
  assert.equal(e.reason, 'start');
  assert.equal(api.state(), 'failed');
});

test('fatal engine after ready: in-flight rejects, the next call respawns once', async () => {
  const { api, workers } = make();
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].fatal('engine');
  const e = await rejection(a);
  assert.equal(e.code, 'unavailable');
  assert.equal(e.reason, 'engine');
  assert.equal(workers[0].terminated, true);
  assert.equal(api.state(), 'idle');
  const b = api.hash({ fit: {} });
  assert.equal(workers.length, 2);
  workers[1].ready();
  workers[1].answer(lineOf(workers[1]).id, { ok: 1 });
  assert.deepEqual(await b, { ok: 1 });
});

test('a second fatal before a call completes makes the state failed; a completed call resets the count', async () => {
  const one = make();
  const a = one.api.hash({ fit: {} });
  one.workers[0].ready();
  one.workers[0].fatal('engine');
  await rejection(a);
  const b = one.api.hash({ fit: {} });
  one.workers[1].ready();
  one.workers[1].fatal('engine');
  assert.equal((await rejection(b)).reason, 'engine');
  assert.equal(one.api.state(), 'failed');
  assert.equal((await rejection(one.api.hash({ fit: {} }))).reason, 'engine');
  assert.equal(one.workers.length, 2);

  const two = make();
  const c = two.api.hash({ fit: {} });
  two.workers[0].ready();
  two.workers[0].fatal('engine');
  await rejection(c);
  const d = two.api.hash({ fit: {} });
  two.workers[1].ready();
  two.workers[1].answer(lineOf(two.workers[1]).id, {});
  await d;
  two.workers[1].fatal('engine');
  const e = two.api.hash({ fit: {} });
  assert.equal(two.workers.length, 3);
  two.workers[2].ready();
  two.workers[2].answer(lineOf(two.workers[2]).id, { ok: 1 });
  assert.deepEqual(await e, { ok: 1 });
  assert.equal(two.api.state(), 'ready');
});

test('fatal engine with calls queued rejects only the in-flight one', async () => {
  const { api, workers } = make();
  const a = api.hash({ fit: { n: 1 } });
  const b = api.hash({ fit: { n: 2 } });
  workers[0].ready();
  workers[0].fatal('engine');
  assert.equal((await rejection(a)).reason, 'engine');
  assert.equal(workers.length, 2);
  workers[1].ready();
  workers[1].answer(lineOf(workers[1]).id, { ok: 2 });
  assert.deepEqual(await b, { ok: 2 });
});

test('request limits: parse text 1 MiB of UTF-8, itemInfo 512 ids, params 2 MiB; nothing is sent', async () => {
  const { api, workers } = make();
  const big = await rejection(api.parse({ text: 'a'.repeat(MIB + 1) }));
  assert.equal(big.code, 'too_large');
  assert.equal(big.message, 'text: at most 1 MiB');
  // 400,000 two-byte characters are 800,000 bytes: under the limit; 600,000 are 1.2 MB: over (more bytes than characters).
  const multi = await rejection(api.parse({ text: 'é'.repeat(600_000) }));
  assert.equal(multi.code, 'too_large');
  const ids = await rejection(api.itemInfo({ typeIds: Array.from({ length: 513 }, (_, i) => i + 1) }));
  assert.equal(ids.code, 'too_large');
  assert.equal(ids.message, 'typeIds: at most 512 entries');
  const params = await rejection(api.render({ fit: { pad: 'x'.repeat(2 * MIB) }, name: 'n', format: 'eft' }));
  assert.equal(params.code, 'too_large');
  assert.equal(params.message, 'params: the request is larger than the fitting engine takes');
  assert.equal(workers.length, 0);
});

test('request limits: the edges are accepted', async () => {
  const { api, last } = make();
  const a = api.parse({ text: 'a'.repeat(MIB) });
  last().ready();
  last().answer(1, { fits: [], engine: META });
  await a;
  const b = api.itemInfo({ typeIds: Array.from({ length: 512 }, (_, i) => i + 1) });
  last().answer(2, { items: [], unknown: [], engine: META });
  await b;
  // params of exactly 2 MiB: `{"fit":"` + 2 MiB - 11 bytes + `"}`.
  const edge = 2 * MIB - 9;
  const c = api.render({ pad: 'x'.repeat(edge - 'pad'.length - 7) });
  assert.ok(c instanceof Promise);
  last().answer(3, { text: '' });
  await c;
});

test('a params value that is not JSON is bad_params and is never sent', async () => {
  const { api, workers } = make();
  const cyc = {}; cyc.self = cyc;
  const e = await rejection(api.evaluate({ fit: cyc, skills: { kind: 'allV' } }));
  assert.equal(e.code, 'bad_params');
  assert.equal(workers.length, 0);
});

for (const [field, value] of [['engineProtocol', 9], ['engineVersion', '1+other'], ['sdeVersion', 'sde-2'], ['hashVersion', 3]]) {
  test(`MANIFEST mismatch on ${field}: unavailable with reason manifest, state failed`, async () => {
    const { api, workers } = make();
    const a = api.hash({ fit: {} });
    const wire = { engineProtocol: 'protocol', engineVersion: 'version', sdeVersion: 'sdeVersion', hashVersion: 'hashVersion' }[field];
    workers[0].ready({ ...READY, [wire]: value });
    const e = await rejection(a);
    assert.equal(e.code, 'unavailable');
    assert.equal(e.reason, 'manifest');
    assert.equal(api.state(), 'failed');
    assert.equal(workers[0].terminated, true);
    assert.equal((await rejection(api.hash({ fit: {} }))).reason, 'manifest');
    assert.equal(workers.length, 1);
  });
}

test('info: the engine meta, state ready, the solver figures of the engine answer', async () => {
  const { api, last } = make();
  const figures = { evalMs: 3.5, workers: 1, evaluationsPerSolve: { refit: 10, downgrade: 20, convert: 30 }, maxJobMs: 60000 };
  const p = api.info();
  last().ready({ ...READY, ...figures, evalMs: 1 });
  assert.equal(lineOf(last()).method, 'info');
  last().answer(1, figures);
  assert.deepEqual(await p, { ...META, state: 'ready', engine: META, ...figures });
});

test('info falls back to the figures of engine.ready when the engine refuses, and omits them when there are none', async () => {
  const one = make();
  const figures = { evalMs: 2, workers: 1, evaluationsPerSolve: { refit: 1, downgrade: 2, convert: 3 }, maxJobMs: 5 };
  const p = one.api.info();
  one.last().ready({ ...READY, ...figures });
  one.last().engineError(1, 'internal', 'boom');
  assert.deepEqual(await p, { ...META, state: 'ready', engine: META, ...figures });

  const two = make();
  const q = two.api.info();
  two.last().ready();
  two.last().answer(1, { evalMs: 'x' });
  assert.deepEqual(await q, { ...META, state: 'ready', engine: META });
});

test('info does not swallow local failures', async () => {
  const { api, last, c } = make();
  const p = api.info();
  last().ready();
  c.advance(30_000);
  assert.equal((await rejection(p)).code, 'timeout');
});

test('the object has the fit methods and no job method', () => {
  const { api } = make();
  for (const m of ['info', 'parse', 'render', 'hash', 'searchItems', 'itemInfo', 'evaluate', 'validate', 'fromEsi', 'toEsi', 'requiredSkills', 'canUse', 'solve', 'implantSets', 'implantBonuses', 'cancel', 'dispose', 'state']) {
    assert.equal(typeof api[m], 'function', m);
  }
  for (const m of ['jobStart', 'jobStatus', 'jobPage', 'jobCancel']) assert.equal(m in api, false, m);
});

test('a late fatal or ready of a replaced Worker is ignored', async () => {
  const { api, workers } = make();
  const a = api.hash({ fit: {} });
  workers[0].ready();
  const stale = workers[0].onmessage;
  api.cancel();
  await rejection(a);
  const b = api.hash({ fit: {} });
  stale({ data: { t: 'fatal', reason: 'compile' } });
  stale({ data: { t: 'ready', data: { ...READY, protocol: 9 }, memBytes: 1 } });
  assert.equal(api.state(), 'starting');
  workers[1].ready();
  workers[1].answer(lineOf(workers[1]).id, { ok: 1 });
  assert.deepEqual(await b, { ok: 1 });
});

test('calls queued while hidden are served, then the Worker is terminated', async () => {
  const { api, workers, document, c } = make();
  const a = api.hash({ fit: { n: 1 } });
  const b = api.hash({ fit: { n: 2 } });
  workers[0].ready();
  document.set('hidden');
  workers[0].answer(1, { n: 1 });
  await a;
  assert.equal(workers[0].terminated, false, 'a queued call is still to serve');
  workers[0].answer(2, { n: 2 });
  assert.deepEqual(await b, { n: 2 });
  c.advance(0);
  assert.equal(workers[0].terminated, true);
  assert.equal(api.state(), 'idle');
});

test('a call made while hidden is served and its Worker terminated after the answer', async () => {
  const { api, workers, document, c } = make();
  document.set('hidden');
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, { ok: 1 });
  assert.deepEqual(await a, { ok: 1 });
  c.advance(0);
  assert.equal(workers[0].terminated, true);
  document.set('visible');
  const b = api.hash({ fit: {} });
  workers[1].ready();
  workers[1].answer(lineOf(workers[1]).id, {});
  await b;
  assert.equal(workers[1].terminated, false);
});

test('a hidden loop of sequential awaited calls uses one Worker; it ends after the loop', async () => {
  const { api, workers, document, c } = make();
  document.set('hidden');
  const N = 5;
  for (let i = 1; i <= N; i++) {
    const p = api.hash({ fit: { i } });
    if (i === 1) workers[0].ready();
    workers[0].answer(i, { i });
    assert.deepEqual(await p, { i });
  }
  assert.equal(workers.length, 1, 'one cold start, not one per call');
  assert.equal(workers[0].terminated, false);
  c.advance(0);
  assert.equal(workers[0].terminated, true);
  assert.equal(c.pending(), 0);
});

test('hidden in flight, then visible before the answer: the Worker stays', async () => {
  const { api, workers, document, c } = make({ idleMs: Infinity });
  const a = api.hash({ fit: {} });
  workers[0].ready();
  document.set('hidden');
  document.set('visible');
  workers[0].answer(1, { ok: 1 });
  await a;
  c.advance(0);
  assert.equal(workers[0].terminated, false);
  assert.equal(c.pending(), 0);
});

test('hidden, answered, then the page turns visible before the timer: the Worker stays and no timer leaks', async () => {
  const { api, workers, document, c } = make({ idleMs: Infinity });
  document.set('hidden');
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {});
  await a;
  document.set('visible');
  c.advance(0);
  assert.equal(workers[0].terminated, false);
  assert.equal(c.pending(), 0);
});

test('idleMs default: DEFAULT_IDLE_MS (60,000) arms a timer that ends an idle Worker, not before', async () => {
  assert.equal(DEFAULT_IDLE_MS, 60_000);
  const { api, workers, c } = make();
  const a = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {});
  await a;
  assert.equal(c.pending(), 1);
  c.advance(59_999);
  assert.equal(workers[0].terminated, false);
  c.advance(1);
  assert.equal(workers[0].terminated, true);
  assert.equal(api.state(), 'idle');
});

for (const [name, idleMs] of [['Infinity', Infinity], ['NaN', NaN], ['2^31', 2 ** 31], ['negative', -1]]) {
  test(`idleMs ${name} arms no timer: the Worker stays`, async () => {
    const { api, workers, c } = make({ idleMs });
    const a = api.hash({ fit: {} });
    workers[0].ready();
    workers[0].answer(1, {});
    await a;
    assert.equal(c.pending(), 0);
    c.advance(10 ** 10);
    assert.equal(workers[0].terminated, false);
  });
}

test('idleMs 2^31-1 and 0 are valid and arm a timer', async () => {
  for (const idleMs of [2_147_483_647, 0]) {
    const { api, workers, c } = make({ idleMs });
    const a = api.hash({ fit: {} });
    workers[0].ready();
    workers[0].answer(1, {});
    await a;
    assert.equal(c.pending(), 1, String(idleMs));
  }
});

test('idleMs with a hidden loop: no idle timer is left once the hidden end killed the Worker', async () => {
  const { api, workers, document, c } = make({ idleMs: 1000 });
  document.set('hidden');
  for (let i = 1; i <= 3; i++) {
    const p = api.hash({ fit: { i } });
    if (i === 1) workers[0].ready();
    workers[0].answer(i, { i });
    await p;
  }
  assert.equal(workers.length, 1);
  c.advance(0);
  assert.equal(workers[0].terminated, true);
  assert.equal(c.pending(), 0);
});

test('dispose with the hidden timer pending leaves no timer', async () => {
  const { api, workers, document, c } = make({ idleMs: Infinity });
  document.set('hidden');
  const p = api.hash({ fit: {} });
  workers[0].ready();
  workers[0].answer(1, {});
  await p;
  assert.equal(c.pending(), 1);
  api.dispose();
  assert.equal(c.pending(), 0);
});
