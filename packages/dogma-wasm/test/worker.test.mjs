// worker.js in a vm context with a fake Worker scope: the fatal mapping (keyed on the error name), ready, request and answer.
//   node --test packages/dogma-wasm/test/worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'worker.js'), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));

class CompileError extends Error { constructor(m) { super(m); this.name = 'CompileError'; } }

// `instantiate` decides what the module does; `run` is go.run.
function boot({ instantiate, run = () => new Promise(() => {}), imports = () => {} } = {}) {
  const posted = [];
  const self = { postMessage: (m) => posted.push(JSON.parse(JSON.stringify(m))) };
  const go = { importObject: { go: {} }, run };
  const ctx = {
    self, console, Promise, JSON, Error, TypeError,
    importScripts: (...a) => { imports(...a); self.Go = function Go() { return go; }; },
    fetch: async (u) => ({ url: u }),
    WebAssembly: { instantiateStreaming: instantiate, CompileError },
  };
  ctx.self = self;
  vm.runInNewContext(src, ctx);
  return { self, posted, go };
}
const okInstance = async () => ({ instance: { exports: { mem: { buffer: { byteLength: 4242 } } } } });

test('loads wasm_exec.js and the module, sets the callbacks before go.run', async () => {
  const seen = [];
  let atRun;
  const { self } = boot({
    imports: (...a) => seen.push(['import', ...a]),
    instantiate: async (r, imp) => { seen.push(['stream', r.url]); return okInstance(); },
    run: () => { atRun = [typeof self.dogmaOnEvent, typeof self.dogmaOnFatal]; return new Promise(() => {}); },
  });
  await tick();
  assert.deepEqual(seen, [['import', 'wasm_exec.js'], ['stream', 'dogma.wasm']]);
  assert.deepEqual(atRun, ['function', 'function']);
});

test('a CompileError (by name, whatever the text) posts fatal compile', async () => {
  for (const text of ["CompileError: WebAssembly.instantiate(): Refused to compile: 'unsafe-eval' is not an allowed source", 'other wording']) {
    const { posted } = boot({ instantiate: async () => { throw new CompileError(text); } });
    await tick();
    assert.deepEqual(posted, [{ t: 'fatal', reason: 'compile' }]);
  }
});

test('a message that names unsafe-eval on another error name is not a compile failure', async () => {
  const { posted } = boot({ instantiate: async () => { throw new TypeError("unsafe-eval is mentioned here"); } });
  await tick();
  assert.deepEqual(posted, [{ t: 'fatal', reason: 'start' }]);
});

test('a failing importScripts or fetch posts fatal start', async () => {
  const { posted } = boot({ imports: () => { throw new Error('NetworkError'); }, instantiate: okInstance });
  await tick();
  assert.deepEqual(posted, [{ t: 'fatal', reason: 'start' }]);
});

test('engine.ready is posted with the memory size; engine.failed and dogmaOnFatal are fatal engine, once', async () => {
  const { self, posted } = boot({ instantiate: okInstance });
  await tick();
  self.dogmaOnEvent(JSON.stringify({ event: 'engine.ready', data: { protocol: 1 } }));
  assert.deepEqual(posted, [{ t: 'ready', data: { protocol: 1 }, memBytes: 4242 }]);
  self.dogmaOnEvent('not json');
  self.dogmaOnEvent(JSON.stringify({ event: 'engine.failed', data: {} }));
  self.dogmaOnFatal('engine');
  assert.deepEqual(posted.slice(1), [{ t: 'fatal', reason: 'engine' }]);
});

test('the settling of go.run posts fatal engine', async () => {
  let end;
  const { posted } = boot({ instantiate: okInstance, run: () => new Promise((r) => { end = r; }) });
  await tick();
  end();
  await tick();
  assert.deepEqual(posted, [{ t: 'fatal', reason: 'engine' }]);
});

test('a request is answered with the line and the memory size; a rejection posts fail with the bridge message', async () => {
  const { self, posted } = boot({ instantiate: okInstance });
  await tick();
  self.dogmaHandle = async (line) => { if (line === 'bad') throw new Error('busy'); return `answer:${line}`; };
  await self.onmessage({ data: { t: 'req', id: 7, line: 'x' } });
  await self.onmessage({ data: { t: 'req', id: 8, line: 'bad' } });
  await self.onmessage({ data: { t: 'other' } });
  assert.deepEqual(posted, [{ t: 'res', id: 7, line: 'answer:x', memBytes: 4242 }, { t: 'fail', id: 8, reason: 'busy' }]);
});
