// Test fixture for --test=wasm-csp (host/src/testmode-wasmcsp.ts): the probe in a classic Worker. Its CSP is the one of this script's
// own response, not the page's. One message in, the probe's report out; a load failure is reported by its error name.
'use strict';
let loadError = '';
try { importScripts('vendor/dogma-wasm/wasm_exec.js', 'probe.js'); } catch (e) { loadError = (e && e.name) || 'Error'; }
self.onmessage = async (e) => {
  if (loadError) { self.postMessage({ loadError }); return; }
  try { self.postMessage(await self.wcProbe(e.data)); } catch (err) { self.postMessage({ loadError: `probe-${(err && err.name) || 'Error'}` }); }
};
