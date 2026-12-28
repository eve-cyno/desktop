// The industry WASM Worker: a classic Worker script (the classic form works under eve-plugin: and is the default).
// Next to this file: wasm_exec.js and industry.wasm. No eval and no blob: the CSP of the plugin page has 'wasm-unsafe-eval' only.
//   page -> Worker  { t: 'req', id, line }
//   Worker -> page  { t: 'ready', memBytes } | { t: 'res', id, line, memBytes } | { t: 'fail', id, reason, memBytes } | { t: 'fatal', reason }
// The Go program calls `industryReady` once `industryHandle` is set; a request that arrives earlier waits for it.
'use strict';

let memory = null;
let fatalSent = false;
const post = (message) => self.postMessage(message);
const memBytes = () => (memory ? memory.buffer.byteLength : 0);
const fatal = (reason) => {
  if (fatalSent) return;
  fatalSent = true;
  post({ t: 'fatal', reason });
};

let markReady;
const ready = new Promise((resolve) => { markReady = resolve; });

// Set before go.run, as the Go program reads it at start.
self.industryReady = () => {
  markReady();
  post({ t: 'ready', memBytes: memBytes() });
};

self.onmessage = async (e) => {
  const m = e.data;
  if (!m || m.t !== 'req') return;
  try {
    await ready;
    const line = await self.industryHandle(m.line);
    post({ t: 'res', id: m.id, line, memBytes: memBytes() });
  } catch (err) {
    post({ t: 'fail', id: m.id, reason: err && typeof err.message === 'string' ? err.message : 'failed', memBytes: memBytes() });
  }
};

(async () => {
  try {
    importScripts('wasm_exec.js');
    const go = new self.Go();
    const response = await fetch('industry.wasm');
    const { instance } = await WebAssembly.instantiateStreaming(response, go.importObject);
    memory = instance.exports.mem;
    // The Promise settles when the Go program ends: the engine is gone.
    go.run(instance).then(() => fatal('engine'), () => fatal('engine'));
  } catch (err) {
    // Keyed on the error name, never its text: a CSP refusal is a CompileError whose message names 'unsafe-eval', and other engines word it otherwise.
    fatal(err && err.name === 'CompileError' ? 'compile' : 'start');
  }
})();
