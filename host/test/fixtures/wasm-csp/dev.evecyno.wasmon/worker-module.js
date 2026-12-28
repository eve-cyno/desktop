// Test fixture for --test=wasm-csp (host/src/testmode-wasmcsp.ts): the probe in a module Worker. wasm_exec.js and probe.js are side-effect
// imports (each assigns a global: Go, wcProbe). Its CSP is the one of this script's own response, not the page's.
import './vendor/dogma-wasm/wasm_exec.js';
import './probe.js';

self.onmessage = async (e) => {
  try { self.postMessage(await self.wcProbe(e.data)); } catch (err) { self.postMessage({ loadError: `probe-${(err && err.name) || 'Error'}` }); }
};
