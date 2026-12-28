// A Node worker_threads entry that gives worker.js (a classic browser Worker script) the scope it expects: `self`, `postMessage`,
// `onmessage`, `importScripts`, `fetch` and `WebAssembly.instantiateStreaming`, all over files in workerData.dist.
// worker.js and wasm_exec.js run unchanged. The browser's own loading path (streaming compile under the product CSP) is checked by wasm-csp.
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const dist = workerData.dist;
globalThis.self = globalThis;
globalThis.postMessage = (m) => parentPort.postMessage(m);
globalThis.importScripts = (name) => vm.runInThisContext(readFileSync(join(dist, name), 'utf8'), { filename: join(dist, name) });
globalThis.fetch = async (name) => ({ arrayBuffer: async () => { const b = readFileSync(join(dist, name)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } });
WebAssembly.instantiateStreaming = async (resp, imports) => WebAssembly.instantiate(await resp.arrayBuffer(), imports);
parentPort.on('message', (data) => { if (typeof globalThis.onmessage === 'function') globalThis.onmessage({ data }); });
vm.runInThisContext(readFileSync(join(dist, 'worker.js'), 'utf8'), { filename: join(dist, 'worker.js') });
