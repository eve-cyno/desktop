// Test fixture for --test=wasm-csp (host/src/testmode-wasmcsp.ts), not product UI. The page side of the plugin's main page and of its
// overlay page: window.__wc, which the host calls through its test hook (evalIn, evalInOverlay). Nothing runs at load: wasm_exec.js,
// probe.js and the dogma client are loaded on the first call.
// It decides nothing: every answer is a state, an error name, a count or a value the host compares.
'use strict';
(() => {
  const nameOf = (e) => (e && typeof e.name === 'string' && e.name !== '' ? e.name : 'Error');
  const here = (p) => new URL(p, location.href).href;
  const script = (src) => new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`load ${src}`));
    document.head.appendChild(s);
  });
  let loaded;
  const load = () => (loaded ??= script('vendor/dogma-wasm/wasm_exec.js').then(() => script('probe.js')));
  let dogma;

  window.__wc = {
    async probe(o) { await load(); return globalThis.wcProbe(o); },
    // The probe in a Worker of this page: `classic` or `module`.
    worker(kind, o) {
      return new Promise((resolve) => {
        let w;
        try { w = kind === 'module' ? new Worker('worker-module.js', { type: 'module' }) : new Worker('worker-classic.js'); }
        catch (e) { resolve({ loadError: `new-${nameOf(e)}` }); return; }
        w.onmessage = (e) => { w.terminate(); resolve(e.data); };
        w.onerror = (e) => { if (typeof e.preventDefault === 'function') e.preventDefault(); w.terminate(); resolve({ loadError: 'error-event' }); };
        w.postMessage(o);
      });
    },
    // The Content-Security-Policy header of each file as served to this page (null when absent). The bodies are not read.
    async headers(paths) {
      const out = {};
      for (const p of paths) {
        const res = await fetch(p);
        out[p] = res.status === 200 ? res.headers.get('content-security-policy') : `status-${res.status}`;
        try { if (res.body) await res.body.cancel(); } catch { /* nothing to cancel */ }
      }
      return out;
    },
    // Another plugin's files from this page: a Worker of its ping.js and a fetch of its module. Both must stay out of reach. The same
    // ping.js of this page's own origin is the control: it starts and answers. o: { own: this plugin's ping.js, worker: the other's ping.js,
    // wasm: the other's dogma.wasm }.
    async peer(o) {
      const seen = [];
      const onViolation = (e) => seen.push({ directive: String(e.effectiveDirective), blocked: String(e.blockedURI).split(':')[0] });
      document.addEventListener('securitypolicyviolation', onViolation);
      const run = (src) => new Promise((resolve) => {
        let w;
        try { w = new Worker(src); } catch (e) { resolve({ ran: false, errored: false, threw: nameOf(e) }); return; }
        let ran = false, errored = false;
        const end = () => { w.terminate(); resolve({ ran, errored, threw: '' }); };
        w.onmessage = () => { ran = true; end(); };
        w.onerror = (e) => { errored = true; if (typeof e.preventDefault === 'function') e.preventDefault(); };
        setTimeout(end, 1500);
      });
      try {
        const own = await run(o.own);
        const worker = await run(o.worker);
        let fetched;
        try { const res = await fetch(o.wasm); fetched = `read-${(await res.arrayBuffer()).byteLength}`; } catch (e) { fetched = nameOf(e); }
        await new Promise((r) => setTimeout(r, 150)); // the violation event is queued as a task of its own
        return { own, worker, fetched, violations: seen };
      } finally { document.removeEventListener('securitypolicyviolation', onViolation); }
    },
    // The real package client (vendor/dogma-wasm/client.js, the build output) with its own classic Worker. `info()` is the first call: no
    // Worker exists before it, so its time is the time to a ready engine.
    async client() {
      const t0 = performance.now();
      try {
        const { createDogmaWasm } = await import(here('vendor/dogma-wasm/client.js'));
        const manifest = await (await fetch('vendor/dogma-wasm/MANIFEST.json')).json();
        dogma = createDogmaWasm({ manifest, workerUrl: here('vendor/dogma-wasm/worker.js') });
        const t1 = performance.now();
        try {
          const info = await dogma.info();
          return { ok: true, info, manifest, state: dogma.state(), ms: Math.round(performance.now() - t1), loadMs: Math.round(t1 - t0) };
        } catch (e) {
          return { ok: false, name: nameOf(e), code: e && e.code, reason: e && e.reason, state: dogma.state(), ms: Math.round(performance.now() - t1) };
        }
      } catch (e) { return { ok: false, name: nameOf(e), code: 'load', reason: '', state: 'none', ms: Math.round(performance.now() - t0) }; }
    },
    // The same calls through the client (WebAssembly in a Worker of this page) and through the host's `fit` service (the native engine).
    async parity(texts) {
      const fits = [];
      for (const text of texts) {
        const [pw, ph] = [await dogma.parse({ text }), await eveCyno.fit.parse({ text })];
        const fit = ph.fits[0].fit;
        const [ew, eh] = [await dogma.evaluate({ fit, skills: { kind: 'allV' } }), await eveCyno.fit.evaluate({ fit, skills: { kind: 'allV' } })];
        const [vw, vh] = [await dogma.validate({ fit, skills: { kind: 'allZero' } }), await eveCyno.fit.validate({ fit, skills: { kind: 'allZero' } })];
        fits.push({ parse: [pw, ph], evaluate: [ew, eh], validate: [vw, vh] });
      }
      return { fits, info: [await dogma.info(), await eveCyno.fit.info()] };
    },
    // Fetch, compile and instantiate of the real module in this page, timed one by one and as one streaming call (milliseconds).
    async timing() {
      await load();
      const t0 = performance.now();
      const bytes = await (await fetch('vendor/dogma-wasm/dogma.wasm')).arrayBuffer();
      const t1 = performance.now();
      const mod = await WebAssembly.compile(bytes);
      const t2 = performance.now();
      await WebAssembly.instantiate(mod, new globalThis.Go().importObject);
      const t3 = performance.now();
      await WebAssembly.instantiateStreaming(fetch('vendor/dogma-wasm/dogma.wasm'), new globalThis.Go().importObject);
      const t4 = performance.now();
      const ms = (a, b) => Math.round((b - a) * 10) / 10;
      return { bytes: bytes.byteLength, fetch: ms(t0, t1), compile: ms(t1, t2), instantiate: ms(t2, t3), stream: ms(t3, t4) };
    },
    // Main page only: an overlay of this plugin, whose page is overlay.html (the same window.__wc).
    async overlay() {
      try { return (await eveCyno.overlays.create({ type: 'probe', key: 'wasm-csp', bounds: { x: 20, y: 20, width: 200, height: 120 } })).id; }
      catch (e) { return `error-${String(e && e.code)}`; }
    },
  };
})();
