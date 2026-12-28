// Test fixture for --test=wasm-csp (host/src/testmode-wasmcsp.ts), not product UI. One probe for every context of the plugin: the main
// page, the overlay page, a classic Worker (importScripts) and a module Worker (a side-effect import). It assigns globalThis.wcProbe and
// nothing else, and it decides nothing: the host reads the report and gives the verdict.
// Every outcome is an error NAME or a state, never message text: a CSP refusal of WebAssembly is a CompileError whose message names
// 'unsafe-eval', and a refused Worker fires an error event with an empty message.
'use strict';
globalThis.wcProbe = async (o) => {
  // o: { wasm: the URL of dogma.wasm, ping: the URL of ping.js, outside: an http URL outside connect-src, granted: the URL of the same
  // module on the plugin's granted network origin }
  const EMPTY = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]); // the 8-byte empty module
  const nameOf = (e) => (e && typeof e.name === 'string' && e.name !== '' ? e.name : 'Error');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const seen = []; // securitypolicyviolation events: the directive and the scheme of what was blocked
  const target = globalThis.document || globalThis;
  const onViolation = (e) => seen.push({ directive: String(e.effectiveDirective), blocked: String(e.blockedURI).split(':')[0] });
  target.addEventListener('securitypolicyviolation', onViolation);
  const attempt = async (f) => { try { await f(); return 'ok'; } catch (e) { return nameOf(e); } };
  // A fetched module: the body is cancelled when the call did not read it, so a refused compile holds no served bytes (the serve budget).
  const streamed = async (f) => {
    let res;
    try { res = await fetch(o.wasm); } catch (e) { return `fetch-${nameOf(e)}`; }
    try { await f(res); return 'ok'; } catch (e) { return nameOf(e); }
    finally { try { if (!res.bodyUsed && res.body) await res.body.cancel(); } catch { /* already read */ } }
  };
  // A Worker made by `make`: whether it ran (posted a message), fired an error event, threw at once, and which violations came with it.
  const tryWorker = (make) => new Promise((resolve) => {
    const from = seen.length;
    let w;
    try { w = make(); } catch (e) { resolve({ ran: false, errored: false, threw: nameOf(e), violations: seen.slice(from) }); return; }
    let ran = false, errored = false;
    w.onmessage = () => { ran = true; };
    w.onerror = (e) => { errored = true; if (e && typeof e.preventDefault === 'function') e.preventDefault(); };
    const end = Date.now() + 3000;
    const tick = () => {
      const decided = ran || (errored && seen.length > from) || Date.now() > end;
      if (!decided) { setTimeout(tick, 25); return; }
      // A refusal is decided once its error and violation are in; a late message still counts as a run, so wait a little before the answer.
      setTimeout(() => { try { w.terminate(); } catch { /* gone */ } resolve({ ran, errored, threw: '', violations: seen.slice(from) }); }, ran ? 0 : 300);
    };
    tick();
  });
  const r = { secure: globalThis.isSecureContext === true, isolated: globalThis.crossOriginIsolated === true, origin: String(globalThis.location.origin) };
  try {
    r.compile = await attempt(() => WebAssembly.compile(EMPTY));
    r.module = await attempt(() => new WebAssembly.Module(EMPTY));
    r.instantiate = await attempt(() => WebAssembly.instantiate(EMPTY));
    r.compileStreaming = await streamed((res) => WebAssembly.compileStreaming(res));
    r.instantiateStreaming = await streamed((res) => WebAssembly.instantiateStreaming(res, new globalThis.Go().importObject));
    r.eval = (() => { try { eval('1'); return 'ran'; } catch (e) { return nameOf(e); } })();
    r.newFunction = (() => { try { new Function('return 1')(); return 'ran'; } catch (e) { return nameOf(e); } })();
    // A string timer throws nothing when the CSP refuses it: its code just does not run. Checked by its effect, after a function timer
    // set behind it has run (timers of one delay run in order, so the string one had its turn).
    r.stringTimer = await new Promise((resolve) => {
      const mark = `__wcTimer${Math.random().toString(36).slice(2)}`;
      let threw = '', after = false;
      try { setTimeout(`globalThis.${mark} = 1`, 0); } catch (e) { threw = nameOf(e); }
      setTimeout(() => { after = true; }, 0);
      setTimeout(() => resolve(globalThis[mark] === 1 ? 'ran' : !after ? 'inconclusive' : threw ? `threw-${threw}` : 'not-run'), 200);
    });
    r.pingWorker = await tryWorker(() => new Worker(o.ping)); // the control: a Worker from the plugin's own origin starts
    r.blobWorker = await tryWorker(() => new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' }))));
    r.dataWorker = await tryWorker(() => new Worker('data:text/javascript,postMessage(1)'));
    r.fetchOutside = await (async () => {
      const from = seen.length;
      let got;
      try { const res = await fetch(o.outside); got = `read-${(await res.arrayBuffer()).byteLength}`; } catch (e) { got = nameOf(e); }
      await sleep(150); // the violation event is queued as a task of its own
      return { got, violations: seen.slice(from) };
    })();
    // Bytes the plugin did not ship: the module fetched from its granted origin, read whole and then compiled, and once more
    // compiled as a stream. The fetch is allowed by connect-src; only script-src decides the compile.
    r.granted = await (async () => {
      let bytes, got;
      try { const res = await fetch(o.granted); bytes = await res.arrayBuffer(); got = `read-${bytes.byteLength}`; } catch (e) { got = nameOf(e); }
      const compile = bytes ? await attempt(() => WebAssembly.compile(bytes)) : 'not-run';
      const streaming = await attempt(() => WebAssembly.compileStreaming(fetch(o.granted)));
      return { got, compile, streaming };
    })();
  } finally {
    target.removeEventListener('securitypolicyviolation', onViolation);
  }
  return r;
};
