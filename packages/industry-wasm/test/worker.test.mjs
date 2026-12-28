// worker.js in a vm context with a fake Worker scope: load order, the wait for industryReady, answers, the fatal mapping (keyed on the error name).
// With dist/industry.wasm built, the last test runs the real module through the Node shim (the browser's streaming and CSP path is a host testmode).
//   node --test packages/industry-wasm/test/worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createScratch } from '../scripts/safe-scratch.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ENGINE_VERSION, SDE_BUILD, missingData, missingSde } from './helpers/engine.mjs';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(pkg, 'src', 'worker.js'), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));

class CompileError extends Error { constructor(m) { super(m); this.name = 'CompileError'; } }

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
  vm.runInNewContext(src, ctx);
  return { self, posted, go };
}
const okInstance = async () => ({ instance: { exports: { mem: { buffer: { byteLength: 4242 } } } } });

test('loads wasm_exec.js and industry.wasm; industryReady is set before go.run', async () => {
  const seen = [];
  let atRun;
  const { self } = boot({
    imports: (...a) => seen.push(['import', ...a]),
    instantiate: async (r) => { seen.push(['stream', r.url]); return okInstance(); },
    run: () => { atRun = typeof self.industryReady; return new Promise(() => {}); },
  });
  await tick();
  assert.equal(JSON.stringify(seen), '[["import","wasm_exec.js"],["stream","industry.wasm"]]');
  assert.equal(atRun, 'function');
});

test('industryReady posts ready with the memory size; a request waits for it, then is answered', async () => {
  const { self, posted } = boot({ instantiate: okInstance });
  await tick();
  self.industryHandle = async (line) => `{"echo":${JSON.stringify(line)}}`;
  const handled = self.onmessage({ data: { t: 'req', id: 7, line: 'L' } });
  await tick();
  assert.equal(JSON.stringify(posted), '[]'); // not ready yet: nothing was handled
  self.industryReady();
  await handled;
  assert.equal(JSON.stringify(posted), '[{"t":"ready","memBytes":4242},{"t":"res","id":7,"line":"{\\"echo\\":\\"L\\"}","memBytes":4242}]');
});

test('a rejected industryHandle posts fail with the message; other messages are ignored', async () => {
  const { self, posted } = boot({ instantiate: okInstance });
  await tick();
  self.industryReady();
  self.industryHandle = async () => { throw new Error('busy'); };
  await self.onmessage({ data: { t: 'req', id: 1, line: 'x' } });
  await self.onmessage({ data: { t: 'other' } });
  await self.onmessage({ data: null });
  assert.equal(JSON.stringify(posted.slice(1)), '[{"t":"fail","id":1,"reason":"busy","memBytes":4242}]');
});

test('a CompileError (by name, whatever the text) posts fatal compile; any other failure is start', async () => {
  for (const text of ["CompileError: Refused to compile: 'unsafe-eval' is not an allowed source", 'other wording']) {
    const { posted } = boot({ instantiate: async () => { throw new CompileError(text); } });
    await tick();
    assert.equal(JSON.stringify(posted), '[{"t":"fatal","reason":"compile"}]');
  }
  const { posted } = boot({ instantiate: async () => { throw new TypeError('x'); } });
  await tick();
  assert.equal(JSON.stringify(posted), '[{"t":"fatal","reason":"start"}]');
});

test('the Go program ending posts fatal engine, once', async () => {
  let end;
  const { posted } = boot({ instantiate: okInstance, run: () => new Promise((res) => { end = res; }) });
  await tick();
  end(); end();
  await tick();
  assert.equal(JSON.stringify(posted), '[{"t":"fatal","reason":"engine"}]');
});

const built = existsSync(join(pkg, 'dist', 'industry.wasm')) && existsSync(join(pkg, 'dist', 'worker.js'));
test('the real module answers Info through worker.js', { skip: !built && 'dist is not built (node scripts/build.mjs --skip-repro)', timeout: 120_000 }, async () => {
  const w = new Worker(join(pkg, 'test', 'node-worker-shim.mjs'), { workerData: { dist: join(pkg, 'dist') } });
  try {
    const next = () => new Promise((res, rej) => { w.once('message', res); w.once('error', rej); });
    const first = await next();
    assert.equal(first.t, 'ready');
    w.postMessage({ t: 'req', id: 1, line: '{"id":1,"op":"Info","params":{}}' });
    const res = await next();
    assert.equal(res.t, 'res');
    const info = JSON.parse(res.line);
    assert.equal(`${info.ok}|${info.result.engineVersion}|${info.result.sdeBuild}`, `true|${ENGINE_VERSION}|${SDE_BUILD}`);
  } finally {
    await w.terminate();
  }
});

// The inputs build.mjs checks before it looks at Go (shared with the ops tests): a skip reason or ''.
const missingInputs = () => missingData() || missingSde();
test('build.mjs exits 2 and names the toolchain when the Go on PATH is older than the data module needs', { skip: process.platform === 'win32' && 'a shell-script fake go', timeout: 60_000 }, (t) => {
  const why = missingInputs();
  if (why) { t.skip(why); return; }
  const s = createScratch({ prefix: 'industry-wasm-fakego-' });
  try {
    const bin = s.join('bin');
    // a fake `go` that reports an ancient toolchain, in a directory of its own at the front of PATH
    mkdirSync(bin);
    writeFileSync(join(bin, 'go'), '#!/bin/sh\necho go1.0.0\n');
    chmodSync(join(bin, 'go'), 0o755);
    const r = spawnSync(process.execPath, [join(pkg, 'scripts', 'build.mjs'), '--skip-repro'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /the toolchain is go1\.0\.0/);
  } finally {
    s.dispose();
  }
});
