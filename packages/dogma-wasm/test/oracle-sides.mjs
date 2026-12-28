// The two sides of the oracle: the product `cynod engine` over pipes, and the WASM through the client (src/client.ts) over a Node worker_threads Worker.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const here = dirname(fileURLToPath(import.meta.url));
export const DIST = process.env.DOGMA_ORACLE_DIST || join(here, '..', 'build', 'dist');
export const NATIVE = process.env.DOGMA_ORACLE_CYNOD || join(here, '..', '..', '..', 'cynod', 'bin', 'product', process.platform === 'win32' ? 'cynod.exe' : 'cynod');

/** The oracle fails, never skips: every missing input throws with its reason. */
export function requireFile(path, what) {
  if (!existsSync(path)) throw new Error(`oracle: ${what} is missing: ${path}`);
  return path;
}

/** The native side: one process, one request at a time. `ask(line)` resolves with the next answer line. */
export async function startNative(bin = NATIVE) {
  requireFile(bin, 'the product cynod binary (go -C cynod build -o <bin> ./cmd/cynod; DOGMA_ORACLE_CYNOD names it)');
  // The float policy holds for GOAMD64=v1 only: a higher level may fuse float operations.
  let info = '';
  try { info = execFileSync('go', ['version', '-m', bin], { encoding: 'utf8' }); } catch { /* not a Go binary we can read: no check */ }
  if (/GOAMD64=v[234]/.test(info)) throw new Error('oracle: the native binary was built with GOAMD64 above v1; rebuild it with GOAMD64=v1');
  const child = spawn(bin, ['engine'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [];
  let waiter = null;
  let buf = Buffer.alloc(0);
  let ended = false;
  const deliver = () => { if (waiter && lines.length) { const w = waiter; waiter = null; w.resolve(lines.shift()); } else if (waiter && ended) { const w = waiter; waiter = null; w.reject(new Error('oracle: native engine ended')); } };
  child.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    let i;
    while ((i = buf.indexOf(0x0a)) >= 0) { lines.push(buf.subarray(0, i).toString('utf8')); buf = buf.subarray(i + 1); }
    deliver();
  });
  child.on('close', () => { ended = true; deliver(); });
  child.on('error', (e) => { ended = true; if (waiter) { waiter.reject(e); waiter = null; } });
  const next = () => new Promise((resolve, reject) => { waiter = { resolve, reject }; deliver(); });
  const readyLine = await next();
  const ready = JSON.parse(readyLine);
  if (ready.event !== 'engine.ready') throw new Error(`oracle: native first line is not engine.ready: ${readyLine.slice(0, 200)}`);
  return {
    ready: ready.data,
    async ask(line) { child.stdin.write(`${line}\n`); return next(); },
    close() { child.stdin.end(); return new Promise((r) => { if (child.exitCode !== null) r(); else child.on('close', () => r()); }); },
  };
}

/**
 * The WASM side: createDogmaWasm from dist/client.js over a Worker that wraps a worker_threads Worker running worker.js unchanged.
 * `wrap` records every request line the client posts and every answer line the Worker returns (id -> line, memBytes); `inject`
 * sends a raw line the client has no method for (unknown method, invalid JSON, an oversized line) and returns its answer line.
 */
export async function startWasm({ dist = DIST, timeoutMs = 600_000 } = {}) {
  for (const f of ['client.js', 'worker.js', 'wasm_exec.js', 'dogma.wasm', 'MANIFEST.json']) requireFile(join(dist, f), `${f} of the WASM build (node packages/dogma-wasm/scripts/build.mjs)`);
  if (typeof WebAssembly !== 'object') throw new Error('oracle: this Node has no WebAssembly');
  const manifest = JSON.parse(readFileSync(join(dist, 'MANIFEST.json'), 'utf8'));
  const { createDogmaWasm } = await import(pathToFileURL(join(dist, 'client.js')).href);
  const answers = new Map(); // id -> { line, memBytes }
  const posted = new Map(); // id -> request line the client sent
  const injected = new Map(); // id -> resolver
  const rec = { ready: null, readyMem: 0, maxMem: 0, memSeries: [], workers: 0 };
  const shim = join(here, 'node-worker-shim.mjs');
  const createWorker = () => {
    rec.workers++;
    const w = new Worker(shim, { workerData: { dist } });
    const wrapper = {
      onmessage: null,
      onerror: null,
      postMessage: (m) => { posted.set(m.id, m.line); w.postMessage(m); },
      terminate: () => { w.terminate(); },
    };
    w.on('message', (d) => {
      if (d && d.t === 'ready') { rec.ready = d.data; rec.readyMem = d.memBytes; rec.maxMem = Math.max(rec.maxMem, d.memBytes); }
      if (d && d.t === 'res') {
        answers.set(d.id, { line: d.line, memBytes: d.memBytes });
        rec.maxMem = Math.max(rec.maxMem, d.memBytes);
        const r = injected.get(d.id);
        if (r) { injected.delete(d.id); r(d); return; } // not the client's call: it never sees it
      }
      wrapper.onmessage?.({ data: d });
    });
    w.on('error', (e) => wrapper.onerror?.(e));
    rec.worker = w;
    return wrapper;
  };
  // The watermark is disabled for the run: the oracle measures the peak, it must not recycle the Worker.
  const client = createDogmaWasm({ manifest, createWorker, timeoutMs, memWatermarkBytes: Number.MAX_SAFE_INTEGER, disposeOnHidden: false, idleMs: Infinity });
  return {
    client, manifest, rec, answers, posted,
    inject(id, line) {
      return new Promise((resolve, reject) => { injected.set(id, resolve); try { rec.worker.postMessage({ t: 'req', id, line }); } catch (e) { reject(e); } });
    },
    close() { client.dispose(); },
  };
}
