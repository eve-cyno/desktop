// The client against a fake Worker (no wasm, no Go): limits, timeout, watermark restart, idle end, exact int64, FIFO, fatal reasons.
//   npm --prefix ../../host exec -- tsc -p packages/industry-wasm/tsconfig.json   (the build step; `npm test` in this package does it)
//   node --test packages/industry-wasm/test/limits.test.mjs
// Compare strings, never deep-equal live objects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { IndustryClient, IndustryError, parseLine, serializeParams } = await import(pathToFileURL(join(here, '..', 'build', 'js', 'packages', 'industry-wasm', 'src', 'client.js')).href);
const MIB = 1024 * 1024;

class FakeWorker {
  constructor(url) { this.url = url; this.posted = []; this.terminated = false; this.onmessage = null; this.onerror = null; }
  postMessage(m) { this.posted.push(m); }
  terminate() { this.terminated = true; }
  emit(data) { if (!this.terminated) this.onmessage?.({ data }); }
  ready(memBytes = 1000) { this.emit({ t: 'ready', memBytes }); }
  answerLine(id, line, memBytes = 1000) { this.emit({ t: 'res', id, line, memBytes }); }
  answer(id, result, memBytes = 1000) { this.answerLine(id, `{"id":${id},"ok":true,"result":${JSON.stringify(result)}}`, memBytes); }
  fatal(reason) { this.emit({ t: 'fatal', reason }); }
}

function clock() {
  let now = 0; let next = 1; const timers = new Map();
  return {
    setTimeout(fn, ms) { const h = next++; timers.set(h, { at: now + ms, fn }); return h; },
    clearTimeout(h) { timers.delete(h); },
    advance(ms) { now += ms; for (const [h, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now && timers.has(h)) { timers.delete(h); t.fn(); } },
    pending: () => timers.size,
  };
}

function make(extra = {}) {
  const workers = []; const c = clock();
  const api = new IndustryClient({
    workerUrl: 'worker.js', timers: c,
    createWorker: (url) => { const w = new FakeWorker(url); workers.push(w); return w; },
    ...extra,
  });
  return { api, workers, c, last: () => workers[workers.length - 1] };
}
const tick = () => new Promise((r) => setImmediate(r));
const outcome = (p) => p.then((v) => ({ v }), (e) => ({ e }));

test('params of 2 MiB + 1 are too_large and never reach the worker', async () => {
  const { api, workers } = make();
  const err = await outcome(api.plan({ blob: 'x'.repeat(2 * MIB) }));
  assert.equal(err.e instanceof IndustryError, true);
  assert.equal(err.e.code, 'too_large');
  assert.equal(workers.length, 0);
  // exactly at the limit is let through: {"blob":"..."} is 11 bytes of framing
  const ok = api.plan({ blob: 'x'.repeat(2 * MIB - 11) });
  await tick();
  assert.equal(workers.length, 1);
  api.dispose();
  assert.equal((await outcome(ok)).e.code, 'cancelled');
});

test('the 2 MiB limit counts UTF-8 bytes, not characters', async () => {
  const { api, workers } = make();
  const err = await outcome(api.plan({ s: '€'.repeat(MIB) })); // 3 bytes each
  assert.equal(err.e.code, 'too_large');
  assert.equal(workers.length, 0);
});

test('maxParamsBytes is configurable; raw() is limited the same way', async () => {
  const { api, workers } = make({ maxParamsBytes: 100 });
  assert.equal((await outcome(api.search({ q: 'y'.repeat(200) }))).e.code, 'too_large');
  assert.equal((await outcome(api.raw('z'.repeat(101)))).e.code, 'too_large');
  assert.equal(workers.length, 0);
});

test('a hung call is timeout after timeoutMs, the worker is terminated, the next call starts a new one', async () => {
  const { api, workers, c } = make({ timeoutMs: 5000 });
  const p = outcome(api.info());
  await tick();
  workers[0].ready();
  assert.equal(workers[0].posted.length, 1);
  c.advance(4999);
  assert.equal(workers[0].terminated, false);
  c.advance(1);
  const r = await p;
  assert.equal(r.e.code, 'timeout');
  assert.equal(workers[0].terminated, true);
  const next = api.info();
  assert.equal(workers.length, 2);
  workers[1].ready();
  workers[1].answer(workers[1].posted[0].id, { engineVersion: '2.5.1' });
  assert.equal(JSON.stringify(await next), '{"engineVersion":"2.5.1"}');
});

test('the wait for ready counts toward the timeout', async () => {
  const { api, workers, c } = make({ timeoutMs: 1000 });
  const p = outcome(api.info());
  c.advance(1000);
  assert.equal((await p).e.code, 'timeout');
  assert.equal(workers[0].terminated, true);
});

test('a worker over the watermark is restarted after its answer and the next call answers', async () => {
  const { api, workers } = make({ memoryWatermarkBytes: 10_000 });
  const p1 = api.info();
  workers[0].ready();
  workers[0].answer(workers[0].posted[0].id, { n: 1 }, 10_001);
  assert.equal(JSON.stringify(await p1), '{"n":1}');
  assert.equal(workers[0].terminated, true);
  const p2 = api.info();
  assert.equal(workers.length, 2);
  workers[1].ready();
  workers[1].answer(workers[1].posted[0].id, { n: 2 }, 500);
  assert.equal(JSON.stringify(await p2), '{"n":2}');
  assert.equal(workers[1].terminated, false);
});

test('idle stop after idleMs; a call before it keeps the worker and re-arms', async () => {
  const { api, workers, c } = make({ idleMs: 3000 });
  const p1 = api.info();
  workers[0].ready();
  workers[0].answer(workers[0].posted[0].id, 1);
  await p1;
  c.advance(2999);
  assert.equal(workers[0].terminated, false);
  const p2 = api.info();
  workers[0].answer(workers[0].posted[1].id, 2);
  await p2;
  c.advance(2999);
  assert.equal(workers[0].terminated, false);
  c.advance(1);
  assert.equal(workers[0].terminated, true);
  assert.equal(api.state(), 'idle');
});

test('Infinity idleMs arms no timer', async () => {
  const { api, workers, c } = make({ idleMs: Infinity });
  const p = api.info();
  workers[0].ready();
  workers[0].answer(workers[0].posted[0].id, 1);
  await p;
  assert.equal(c.pending(), 0);
  assert.equal(workers[0].terminated, false);
});

test('an answer above maxResultBytes is too_large', async () => {
  const { api, workers } = make({ maxResultBytes: 64 });
  const p = outcome(api.plan({}));
  workers[0].ready();
  workers[0].answer(workers[0].posted[0].id, { pad: 'p'.repeat(100) });
  assert.equal((await p).e.code, 'too_large');
});

test('one call at a time, in order; requests carry id, op and params', async () => {
  const { api, workers } = make();
  const a = api.recipe({ typeId: 1 });
  const b = api.facilityTerms({ activity: 1 });
  const w = workers[0];
  w.ready();
  assert.equal(w.posted.length, 1);
  assert.equal(w.posted[0].line, `{"id":${w.posted[0].id},"op":"Recipe","params":{"typeId":1}}`);
  w.answer(w.posted[0].id, 'A');
  assert.equal(w.posted.length, 2);
  assert.equal(w.posted[1].line, `{"id":${w.posted[1].id},"op":"FacilityTerms","params":{"activity":1}}`);
  w.answer(w.posted[1].id, 'B');
  assert.equal(`${await a}${await b}`, 'AB');
});

test('engine errors keep their code and message; info and catalog send no params', async () => {
  const { api, workers } = make();
  const p = outcome(api.search({ q: '' }));
  workers[0].ready();
  const id = workers[0].posted[0].id;
  workers[0].answerLine(id, `{"id":${id},"ok":false,"error":{"code":"bad_params","message":"q: empty"}}`);
  const r = await p;
  assert.equal(`${r.e.code}|${r.e.message}`, 'bad_params|q: empty');
  const i = api.info();
  assert.equal(workers[0].posted[1].line, `{"id":${workers[0].posted[1].id},"op":"Info"}`);
  workers[0].answer(workers[0].posted[1].id, {});
  await i;
});

test('exact int64: an integer above 2^53 in an answer survives as its exact decimal string', async () => {
  const { api, workers } = make();
  const p = api.plan({});
  workers[0].ready();
  const id = workers[0].posted[0].id;
  workers[0].answerLine(id, `{"id":${id},"ok":true,"result":{"isk":9223372036854775807,"neg":-9007199254740993,"small":9007199254740991,"frac":1.5,"big2":[12345678901234567890],"s":"9007199254740993"}}`);
  const r = await p;
  assert.equal(typeof r.isk, 'bigint');
  assert.equal(String(r.isk), '9223372036854775807');
  assert.equal(String(r.neg), '-9007199254740993');
  assert.equal(typeof r.small, 'number');
  assert.equal(r.frac, 1.5);
  assert.equal(String(r.big2[0]), '12345678901234567890');
  assert.equal(r.s, '9007199254740993');
});

test('exact int64 in params: a bigint is written as a bare literal, a string with the same text stays a string', async () => {
  const { api, workers } = make();
  api.plan({ price: 9007199254740993n, nested: [{ q: -9223372036854775808n }], note: '\u0000big:5', n: 3, skip: undefined });
  await tick();
  workers[0].ready();
  const line = workers[0].posted[0].line;
  assert.equal(line.includes('"params":{"price":9007199254740993,"nested":[{"q":-9223372036854775808}],"note":"\\u0000big:5","n":3}'), true);
  assert.equal(serializeParams({ a: 1 }), '{"a":1}');
  assert.equal(String(parseLine('{"a":9007199254740993}').a), '9007199254740993');
});

test('a fatal after ready fails the call once, the second in a row is unavailable for good', async () => {
  const { api, workers } = make();
  const a = outcome(api.info());
  workers[0].ready();
  workers[0].fatal('engine');
  assert.equal((await a).e.code, 'unavailable');
  assert.equal(api.state(), 'idle');
  const b = outcome(api.info());
  workers[1].ready();
  workers[1].fatal('engine');
  assert.equal((await b).e.reason, 'engine');
  assert.equal(api.state(), 'failed');
  assert.equal((await outcome(api.info())).e.code, 'unavailable');
});

test('a compile fatal is final; a fail message is worker_failed', async () => {
  const { api, workers } = make();
  const a = outcome(api.info());
  workers[0].fatal('compile');
  assert.equal((await a).e.reason, 'compile');
  const m = make();
  const b = outcome(m.api.info());
  m.workers[0].ready();
  m.workers[0].emit({ t: 'fail', id: m.workers[0].posted[0].id, reason: 'boom' });
  assert.equal((await b).e.code, 'worker_failed');
});

test('dispose rejects pending calls with cancelled and refuses new ones', async () => {
  const { api, workers } = make();
  const a = outcome(api.info());
  const b = outcome(api.info());
  workers[0].ready();
  api.dispose();
  assert.equal((await a).e.code, 'cancelled');
  assert.equal((await b).e.code, 'cancelled');
  assert.equal(workers[0].terminated, true);
  assert.equal((await outcome(api.info())).e.reason, 'disposed');
});

test('serializeParams writes null for holes like JSON.stringify and keeps the index', () => {
  assert.equal(serializeParams([, 1n]), '[null,1]');
  assert.equal(serializeParams([1n, , 3]), '[1,null,3]');
  assert.equal(serializeParams({ a: [1n, , undefined, () => 1, Symbol('s'), 2] }), '{"a":[1,null,null,null,null,2]}');
  assert.deepEqual(JSON.parse(serializeParams([, 1n])), [null, 1]);
  assert.deepEqual(JSON.parse(serializeParams([1n, , 3])), [1, null, 3]);
});

test('serializeParams finds a bigint behind toJSON and unboxes boxed primitives', () => {
  assert.equal(serializeParams({ a: { toJSON() { return { v: 9007199254740993n }; } } }), '{"a":{"v":9007199254740993}}');
  assert.equal(serializeParams([Object('s'), Object(2), Object(true), 5n]), '["s",2,true,5]');
  assert.equal(serializeParams({ k: Object(7n) }), '{"k":7}'); // a boxed bigint is a bigint
  assert.equal(serializeParams({ k: new Number(NaN), m: 1n }), '{"k":null,"m":1}');
});

test('serializeParams reads boxed primitives like JSON.stringify: internal slot only, fakes are plain objects', () => {
  const boolOverride = Object.assign(new Boolean(false), { valueOf() { return true; } });
  const numOverride = Object.assign(new Number(1), { valueOf() { return 2; } });
  const strOverride = Object.assign(new String('a'), { toString() { return 'b'; } });
  const cases = [
    Object.create(Number.prototype), Object.create(String.prototype), Object.create(Boolean.prototype),
    boolOverride, numOverride, strOverride, new Boolean(true), new Number(3), new String('x'),
  ];
  for (const [i, c] of cases.entries()) assert.equal(serializeParams({ k: c }), JSON.stringify({ k: c }), `case ${i}`);
  assert.equal(serializeParams({ k: boolOverride }), '{"k":false}');
  assert.equal(serializeParams({ k: Object.create(Number.prototype) }), '{"k":{}}');
  const bigOverride = Object.assign(Object(7n), { valueOf() { return 9n; } });
  assert.equal(serializeParams({ k: bigOverride }), '{"k":7}');
  assert.equal(serializeParams({ k: Object.create(BigInt.prototype) }), '{"k":{}}');
});

test('parseLine fails loudly when JSON.parse has no source access', async () => {
  const { makeParseLine } = await import(pathToFileURL(join(here, '..', 'build', 'js', 'packages', 'industry-wasm', 'src', 'client.js')).href);
  const fake = { parse: (text, reviver) => JSON.parse(text, (k, v) => reviver.call(this, k, v)) }; // a reviver never gets the context
  const pl = makeParseLine(fake);
  assert.throws(() => pl('{"a":1}'), /source text access/);
  const real = makeParseLine(JSON);
  assert.equal(String(real('{"a":9007199254740993}').a), '9007199254740993');
});

test('a message delivered through a stale handler reference is ignored (handlers are not the only guard)', async () => {
  const { api, workers, c } = make({ timeoutMs: 1000 });
  const p = outcome(api.info());
  const old = workers[0];
  const stale = old.onmessage; const staleErr = old.onerror; // captured before kill detaches them
  old.ready();
  c.advance(1000);
  await p;
  const next = api.info();
  workers[1].ready();
  const id1 = workers[1].posted[0].id;
  stale({ data: { t: 'res', id: id1, line: `{"id":${id1},"ok":true,"result":"LATE"}`, memBytes: 1 } });
  stale({ data: { t: 'fatal', reason: 'start' } });
  staleErr();
  assert.equal(api.state(), 'ready');
  workers[1].answer(id1, 'FRESH');
  assert.equal(await next, 'FRESH');
});

test('engineFatals resets after a good answer: two non-consecutive engine fatals are not final', async () => {
  const { api, workers } = make();
  const a = outcome(api.info());
  workers[0].ready(); workers[0].fatal('engine');
  assert.equal((await a).e.code, 'unavailable');
  const b = api.info();
  workers[1].ready();
  workers[1].answer(workers[1].posted[0].id, 'ok');
  assert.equal(await b, 'ok');
  const d = outcome(api.info());
  workers[1].fatal('engine'); // second fatal overall, first since a good answer
  assert.equal((await d).e.code, 'unavailable');
  assert.notEqual(api.state(), 'failed');
  const e = api.info();
  workers[2].ready();
  workers[2].answer(workers[2].posted[0].id, 'again');
  assert.equal(await e, 'again');
});

test('the Go program ending before industryReady is a start-or-engine fatal, the call fails once and a retry starts a new worker', async () => {
  const { api, workers } = make();
  const a = outcome(api.info());
  // the worker posts fatal engine before any ready: workerReady is false
  workers[0].fatal('engine');
  assert.equal((await a).e.code, 'unavailable');
  assert.equal(api.state(), 'idle');
  const b = api.info();
  assert.equal(workers.length, 2);
  workers[1].ready();
  workers[1].answer(workers[1].posted[0].id, 'retry');
  assert.equal(await b, 'retry');
});

test('limits follow the design: 4 MiB answers, 256 MiB memory watermark', async () => {
  const { MAX_RESULT_BYTES, WASM_MEM_WATERMARK_BYTES, MAX_PARAMS_BYTES } = await import(pathToFileURL(join(here, '..', 'build', 'js', 'packages', 'industry-wasm', 'src', 'client.js')).href);
  assert.equal(MAX_RESULT_BYTES, 4 * MIB);
  assert.equal(WASM_MEM_WATERMARK_BYTES, 256 * MIB);
  assert.equal(MAX_PARAMS_BYTES, 2 * MIB);
});

test('request ids are the ids the queue assigns, also with several calls queued', async () => {
  const { api, workers } = make();
  api.info(); api.catalog(); api.raw('{"id":0}').catch(() => {});
  workers[0].ready();
  const w = workers[0];
  const id0 = w.posted[0].id;
  assert.equal(w.posted[0].line.startsWith(`{"id":${id0},`), true);
  w.answer(id0, 1);
  await tick();
  const id1 = w.posted[1].id;
  assert.equal(id1, id0 + 1);
  assert.equal(w.posted[1].line.startsWith(`{"id":${id1},`), true);
});

test('serializeParams matches JSON.stringify: toJSON once with the key, no re-prepare, a Date from toJSON is {}', () => {
  const self = { toJSON() { return this; } };
  assert.equal(serializeParams(self), JSON.stringify(self)); // used to overflow the stack
  assert.equal(serializeParams({ a: self, b: 1n }), '{"a":{},"b":1}');
  const dated = { x: { toJSON() { return new Date(0); } } };
  assert.equal(serializeParams(dated), JSON.stringify(dated));
  assert.equal(serializeParams(dated), '{"x":{}}');
  assert.equal(serializeParams({ ...dated, b: 1n }), '{"x":{},"b":1}');
  const keys = [];
  const rec = (k) => ({ toJSON(key) { keys.push(key); return 1; } });
  const input = { p: rec(), q: [rec(), rec()] };
  assert.equal(serializeParams(input), JSON.stringify(input));
  assert.equal(keys.join(','), 'p,0,1,p,0,1'); // the first three from serializeParams (once each, with the key), the rest from JSON.stringify
});

test('serializeParams runs a getter and a toJSON once, with and without a bigint', () => {
  for (const big of [false, true]) {
    let g = 0; let t = 0;
    const o = { get a() { g++; return 1; }, b: { toJSON() { t++; return 2; } } };
    if (big) o.c = 3n;
    serializeParams(o);
    assert.equal(`${g},${t}`, '1,1');
  }
});

test('serializeParams stops at the byte limit: a sparse array of length 1e9 with a bigint is too_large without allocating', async () => {
  const a = []; a.length = 1e9; a[0] = 1n;
  const t0 = Date.now();
  assert.throws(() => serializeParams(a, 2 * MIB), (e) => e instanceof IndustryError && e.code === 'too_large');
  assert.equal(Date.now() - t0 < 5000, true);
  const { api, workers } = make();
  const err = await outcome(api.plan(a));
  assert.equal(err.e.code, 'too_large');
  assert.equal(workers.length, 0);
});

test('a bigint is written with String(): a boxed or plain bigint, negative and large', () => {
  assert.equal(serializeParams([-9223372036854775808n, 9223372036854775807n, Object(5n)]), '[-9223372036854775808,9223372036854775807,5]');
});

test('without JSON.parse source access every call is unavailable with reason runtime and a clear message', async () => {
  const noSource = { parse: (text) => JSON.parse(text) };
  const { api, workers } = make({ json: noSource });
  assert.equal(api.state(), 'failed');
  for (const call of [() => api.plan({}), () => api.info(), () => api.raw('{}')]) {
    const err = await outcome(call());
    assert.equal(`${err.e instanceof IndustryError}|${err.e.code}|${err.e.reason}`, 'true|unavailable|runtime');
    assert.match(err.e.message, /JSON\.parse source text access/);
  }
  assert.equal(workers.length, 0);
});

test('a top-level toJSON runs once', () => {
  let n = 0;
  assert.equal(serializeParams({ toJSON() { n++; return { v: 1n }; } }), '{"v":1}');
  assert.equal(n, 1);
  const again = { toJSON() { n++; return 5; } };
  const top = { toJSON() { n++; return again; } };
  assert.equal(serializeParams(top), JSON.stringify(top)); // {}: the object toJSON returned is not asked again
  assert.equal(n, 3);
});

test('M8 review H1: a failed call over the memory watermark also drops the worker; the next call starts a new one', async () => {
  const { api, workers } = make({ memoryWatermarkBytes: 10_000 });
  const p1 = outcome(api.info());
  workers[0].ready();
  workers[0].emit({ t: 'fail', id: workers[0].posted[0].id, reason: 'boom', memBytes: 10_001 });
  assert.equal((await p1).e.code, 'worker_failed');
  assert.equal(workers[0].terminated, true);
  const p2 = api.info();
  assert.equal(workers.length, 2);
  workers[1].ready();
  workers[1].emit({ t: 'fail', id: workers[1].posted[0].id, reason: 'boom', memBytes: 500 });
  assert.equal((await outcome(p2)).e.code, 'worker_failed');
  assert.equal(workers[1].terminated, false, 'a failed call under the watermark keeps the worker');
});

test('M8 review H2: two timeouts in a row count as engine failures: the client is unavailable for good', async () => {
  const { api, workers, c } = make({ timeoutMs: 1000 });
  const p1 = outcome(api.info());
  workers[0].ready();
  c.advance(1000);
  assert.equal((await p1).e.code, 'timeout');
  const p2 = outcome(api.info());
  assert.equal(workers.length, 2, 'the first timeout still allows a new worker');
  workers[1].ready();
  c.advance(1000);
  assert.equal((await p2).e.code, 'timeout');
  const p3 = await outcome(api.info());
  assert.equal(p3.e.code, 'unavailable');
  assert.equal(workers.length, 2, 'no third worker');
});

test('M8 review H2: a good answer between two timeouts resets the streak', async () => {
  const { api, workers, c } = make({ timeoutMs: 1000 });
  const p1 = outcome(api.info());
  workers[0].ready(); c.advance(1000); await p1;
  const ok = api.info();
  workers[1].ready(); workers[1].answer(workers[1].posted[0].id, 1); await ok;
  const p3 = outcome(api.info());
  c.advance(1000);
  assert.equal((await p3).e.code, 'timeout');
  const p4 = api.info();
  assert.equal(workers.length, 3, 'not final: a worker starts');
  workers[2].ready(); workers[2].answer(workers[2].posted[0].id, 2);
  assert.equal(await p4, 2);
});
