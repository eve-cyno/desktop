// --test=wasm-csp: the behavioural proof of the `wasm: true` CSP token (API 1.30.0) in the real host,
// under the real `eve-plugin:` scheme, its single protocol handler per plugin session and the product CSP (plugincsp.ts, plugins.ts).
// DEV ONLY: REPO, DIST, FITS and FIXTURES resolve from __dirname into the source tree (it needs packages/dogma-wasm/build/dist and the
// cynod test binary), so a packaged test build cannot run it; the gate wires it as a dev step.
// Two fixture plugins run in ONE host at the same time: dev.evecyno.wasmon (`wasm: true`) and dev.evecyno.wasmoff (no `wasm`). They live
// in host/test/fixtures/wasm-csp/, not in the scanned fixtures root, so no other --test= mode registers them; this mode reads them by
// path. Both serve the same files byte for byte (the mode copies the wasmon page files into both copies and gives each its own
// plugin.json), and both get packages/dogma-wasm/build/dist under vendor/dogma-wasm/ at run time: the real module, Worker and client. So
// any difference between the two plugins comes from the manifest, and one plugin's token can be seen never to reach the other.
// Both are granted the same network origin, https://wasm-origin.test. The manifest refuses loopback, IP and localhost origins
// and the egress proxy refuses non-global addresses, so that origin is a protocol handler of the mode on each plugin's session (as the
// fitmanager mode fakes images.evetech.net): it serves dogma.wasm and counts requests. The fetch passes the plugin's connect-src, which
// the grant built; the egress path is not what this mode tests.
// The fixture pages decide nothing: they report states, error names and values; the host gives every verdict. Error NAMES only, never
// message text (a CSP refusal is a CompileError whose text names 'unsafe-eval'; a refused Worker fires an empty error event).
// Every check runs, and the run fails when any of them failed: `PASS <check> <counts>` or `FAIL <check>: <why>`, then TEST_PASS or
// TEST_FAIL. Output carries states and counts only (no path, no plugin name). Contexts: the main page, a classic Worker and a module
// Worker of it, and an overlay page (its own page load). A pop-out moves the main page's view without reloading it, so it is that page.
//   WC-fixtures          the two copies differ only in plugin.json, and the manifests only in id, name and `wasm`; the scanned fixtures
//                        root holds neither id
//   WC-same-host         both plugins are up in the same host at the same time, each in its own origin, a secure context, not cross-origin isolated
//   WC-headers           every served file (pages, scripts, Worker scripts, the module, JSON) carries one CSP per plugin; script-src is
//                        'self' 'wasm-unsafe-eval' for wasmon and 'self' for wasmoff; every other directive is the same for both; no 'unsafe-eval'
//   WC-page-compile      WebAssembly.compile, new Module, instantiate (the 8-byte empty module), compileStreaming and instantiateStreaming
//                        (the real dogma.wasm) in the main page: each ok for wasmon, each CompileError for wasmoff
//   WC-worker-compile    the same five in a classic and in a module Worker (a Worker obeys the CSP of its own script response)
//   WC-overlay-compile   the same five in the overlay page
//   WC-eval              eval and new Function throw EvalError and a string setTimeout does not run (checked by effect), in every context of both
//   WC-blob-worker       blob: and data: Workers are refused with a worker-src violation, in every context of both; a same-origin Worker starts (control)
//   WC-fetch-outside     a fetch of module bytes from an origin outside connect-src is refused with a connect-src violation in every context of
//                        both, and the server saw no request (the mode's own fetch of it got the bytes: the control)
//   WC-granted-origin    dogma.wasm fetched from the granted origin (bytes the plugin did not ship): the fetch reads every byte in every
//                        context of both (connect-src holds the origin), and compile and compileStreaming of them are ok for wasmon and
//                        CompileError for wasmoff; each plugin's session served the requests
//   WC-peer              a Worker of the other plugin's ping.js throws SecurityError and its module fetch is refused with a connect-src
//                        violation, in both directions; the same ping.js of the plugin's own origin starts (the control)
//   WC-client            createDogmaWasm().info() from the package's build output: wasmon is ready and its meta equals MANIFEST.json;
//                        wasmoff rejects `unavailable` with reason `compile` within the 30 s call timeout
//   WC-parity-host-fit   3 engine test fits: parse, evaluate (allV) and validate (allZero) through the client (WebAssembly in a Worker) and
//                        through eveCyno.fit (the native engine) are equal as JSON values; `info` too, with the oracle's masks (workers, evalMs,
//                        evaluationsPerSolve.convert)
//   WC-instantiate-ms    fetch, compile, instantiate and streaming times of the real module under eve-plugin:, and the client's time to ready (printed, no cap)
//   WC-flip-off          wasmon updated in place to a version with an explicit `"wasm": false` (registry.replaceFiles, the swap a staged
//                        market update applies through, market/updates.ts, and that selftest-plugin-updates drives; the running plugin
//                        restarts and its overlay closes): the registered manifest has no `wasm`, no served file carries the token, and in
//                        the page, both Workers and a new overlay the five calls and the granted bytes give CompileError; the outside
//                        fetch is refused again and the server still saw no request
//   WC-flip-on           wasmoff updated the same way to a version with `wasm: true`: the token on every served file, and in every context
//                        the five calls and the granted bytes compile; the outside fetch is refused again, the server saw no request
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { BaseWindow, session } from 'electron';
import type { Cynod } from './cynod';
import { FitEngine, realDeps as fitRealDeps } from './fitengine';
import { cynodBin, fixturesDir } from './paths';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done } from './testmodes';

const ON = 'dev.evecyno.wasmon', OFF = 'dev.evecyno.wasmoff';
const LABEL: Record<string, string> = { [ON]: 'on', [OFF]: 'off' };
const REPO = path.resolve(__dirname, '..', '..');
const FIXTURES = path.resolve(__dirname, '..', 'test', 'fixtures', 'wasm-csp'); // not fixturesDir(): no other mode may register them
const DIST = path.join(REPO, 'packages', 'dogma-wasm', 'build', 'dist');
const GRANTED = 'https://wasm-origin.test'; // the fixtures' network grant; a reserved name (RFC 6761), served only by the mode's handler
const FITS = ['drake.eft', 'ishtar.eft', 'tengu.eft'].map(f => path.join(REPO, 'cynod', 'internal', 'engine', 'testdata', 'fits', f));
const COMPILE = ['compile', 'module', 'instantiate', 'compileStreaming', 'instantiateStreaming'] as const;
const CALL_TIMEOUT_MS = 30_000; // the client's per-call rule (packages/dogma-wasm CALL_TIMEOUT_MS, the host's 30 s)
// The fields the oracle masks in `info`: they describe the machine and the run, not the answers.
const INFO_MASKS: string[][] = [['workers'], ['evalMs'], ['evaluationsPerSolve', 'convert']];
const SERVED = ['index.html', 'overlay.html', 'page.js', 'probe.js', 'worker-classic.js', 'worker-module.js', 'ping.js',
  'vendor/dogma-wasm/worker.js', 'vendor/dogma-wasm/wasm_exec.js', 'vendor/dogma-wasm/client.js', 'vendor/dogma-wasm/dogma.wasm', 'vendor/dogma-wasm/MANIFEST.json'];

type Obj = Record<string, unknown>;
type Violation = { directive: string; blocked: string };
type WorkerRun = { ran: boolean; errored?: boolean; threw: string; violations?: Violation[] };
type Report = Obj & { secure: boolean; isolated: boolean; origin: string; eval: string; newFunction: string; stringTimer: string;
  pingWorker: WorkerRun; blobWorker: WorkerRun; dataWorker: WorkerRun; fetchOutside: { got: string; violations: Violation[] };
  granted: { got: string; compile: string; streaming: string }; loadError?: string };

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(25);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}
const within = <T>(ms: number, what: string, p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer within ${ms} ms`)), ms))]);

/** JSON with every object's keys sorted: equal values give equal text whatever the key order. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) =>
  x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);
function masked(info: unknown): unknown {
  const c = JSON.parse(JSON.stringify(info)) as Obj;
  for (const p of INFO_MASKS) {
    let o: Obj | undefined = c;
    for (const k of p.slice(0, -1)) o = (o?.[k] ?? undefined) as Obj | undefined;
    if (o && p[p.length - 1] in o) o[p[p.length - 1]] = '<masked>';
  }
  return c;
}
/** The directives of a CSP header: name -> value (tokens joined by one space). */
function directives(h: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const part of h.split(';')) {
    const toks = part.trim().split(/\s+/).filter(Boolean);
    if (toks.length) m.set(toks[0], toks.slice(1).join(' '));
  }
  return m;
}
/** Every file below `dir` (relative paths), sorted. */
function filesOf(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesOf(dir, r)); else out.push(r);
  }
  return out.sort();
}

// Verdicts over one context's report; each returns what is wrong ('' when nothing).
const compileBad = (r: Report, ok: boolean): string[] => COMPILE.filter(k => r[k] !== (ok ? 'ok' : 'CompileError')).map(k => `${k}=${String(r[k])}`);
function evalBad(r: Report): string[] {
  const bad: string[] = [];
  if (r.eval !== 'EvalError') bad.push(`eval=${r.eval}`);
  if (r.newFunction !== 'EvalError') bad.push(`newFunction=${r.newFunction}`);
  if (r.stringTimer !== 'not-run' && !String(r.stringTimer).startsWith('threw-')) bad.push(`stringTimer=${r.stringTimer}`);
  return bad;
}
function workerBad(r: Report): string[] {
  const bad: string[] = [];
  if (r.pingWorker?.ran !== true) bad.push(`control Worker ran=${String(r.pingWorker?.ran)} threw=${String(r.pingWorker?.threw)}`);
  for (const [k, scheme] of [['blobWorker', 'blob'], ['dataWorker', 'data']] as const) {
    const w = r[k];
    const v = (w?.violations ?? []).some(x => x.directive === 'worker-src' && x.blocked === scheme);
    if (w?.ran !== false || !v) bad.push(`${scheme}: ran=${String(w?.ran)} worker-src violation=${v} threw=${String(w?.threw)}`);
  }
  return bad;
}
function fetchBad(r: Report): string[] {
  const f = r.fetchOutside;
  const v = (f?.violations ?? []).some(x => x.directive === 'connect-src');
  return !f || f.got.startsWith('read-') || !v ? [`got=${String(f?.got)} connect-src violation=${v}`] : [];
}
/** The granted-origin pair: the whole module was read, and both compiles of it follow the token (`size`: dogma.wasm's bytes). */
function grantedBad(r: Report, ok: boolean, size: number): string[] {
  const g = r.granted, want = ok ? 'ok' : 'CompileError';
  return !g || g.got !== `read-${size}` || g.compile !== want || g.streaming !== want
    ? [`granted got=${String(g?.got)} compile=${String(g?.compile)} streaming=${String(g?.streaming)}`] : [];
}

export async function runWasmCspTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 240_000); // armed first: nothing below may hang the run
  if (!fs.existsSync(path.join(DIST, 'dogma.wasm')) || !fs.existsSync(path.join(DIST, 'MANIFEST.json'))) {
    return done(false, 'the dogma-wasm package is not built (node packages/dogma-wasm/scripts/build.mjs)');
  }
  // The origin outside every connect-src: a local server that would hand out the 8-byte module to anyone (CORS open). Hits are counted.
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'application/wasm', 'Access-Control-Allow-Origin': '*' });
    res.end(Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  const outside = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/m.wasm`;
  const win = new BaseWindow({ width: 900, height: 600, title: 'EVE-Cyno wasm csp' });
  const engine = new FitEngine(fitRealDeps(cynodBin(), l => console.log('FIT_ENGINE', l)));
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), fit: engine, devReload: false }); // no dev reload: on Windows its watcher reloads a page under a probe call after reads and scans
  const finish = async (ok: boolean, why = ''): Promise<void> => { await engine.stopAll().catch(() => undefined); server.close(); done(ok, why); };

  // Both copies from the wasmon page files; wasmoff gets its own plugin.json (copyPlugin rewrote the id only).
  const fixture = (id: string) => path.join(FIXTURES, id);
  const dirs: Record<string, string> = { [ON]: copyPlugin(fixture(ON), ON), [OFF]: copyPlugin(fixture(ON), OFF) };
  fs.copyFileSync(path.join(fixture(OFF), 'plugin.json'), path.join(dirs[OFF], 'plugin.json'));
  for (const d of Object.values(dirs)) fs.cpSync(DIST, path.join(d, 'vendor', 'dogma-wasm'), { recursive: true });
  const ids = [ON, OFF];
  // The granted origin on each plugin's session: dogma.wasm (no-store, so every fetch is a request), every other https request fails as offline.
  const wasmBytes = new Uint8Array(fs.readFileSync(path.join(DIST, 'dogma.wasm')));
  const grantedHits: Record<string, number> = { [ON]: 0, [OFF]: 0 };
  for (const id of ids) {
    session.fromPartition(`persist:plugin-${id}`).protocol.handle('https', (req) => {
      const u = new URL(req.url);
      if (u.origin !== GRANTED) return Response.error();
      grantedHits[id]++;
      if (u.pathname !== '/dogma.wasm') return new Response('', { status: 404 });
      return new Response(wasmBytes, { status: 200, headers: { 'Content-Type': 'application/wasm', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
    });
  }
  const url = (id: string, p: string) => `eve-plugin://${id}/${p}`;
  const opts = (id: string) => ({ wasm: url(id, 'vendor/dogma-wasm/dogma.wasm'), ping: url(id, 'ping.js'), outside, granted: `${GRANTED}/dogma.wasm` });
  const js = <T>(id: string, code: string, ms = 60_000): Promise<T> => within(ms, `${LABEL[id]} page`, host.evalIn(id, code) as Promise<T>);
  const overlays: Record<string, number> = {};
  // An overlay of the plugin (its own page load of overlay.html); a restart closes it, so a flip opens a new one.
  const openOverlay = async (id: string): Promise<void> => {
    const ov = await js<number | string>(id, 'window.__wc.overlay()');
    if (typeof ov !== 'number') throw new Error(`the ${LABEL[id]} overlay was not created (${String(ov)})`);
    overlays[id] = ov;
    await waitFor(`the ${LABEL[id]} overlay page`, 10_000, async () => (await host.evalInOverlay(ov, 'typeof window.__wc').catch(() => '')) === 'object');
  };

  // One report per context of one plugin; a context that could not run the probe fails with its error name.
  type Ctx = 'page' | 'classic' | 'module' | 'overlay';
  const CTXS: Ctx[] = ['page', 'classic', 'module', 'overlay'];
  const probeIn = async (id: string, ctx: Ctx): Promise<Report> => {
    const o = JSON.stringify(opts(id));
    const r = ctx === 'page' ? await js<Report>(id, `window.__wc.probe(${o})`)
      : ctx === 'overlay' ? await within(60_000, `${LABEL[id]} overlay`, host.evalInOverlay(overlays[id], `window.__wc.probe(${o})`) as Promise<Report>)
        : await js<Report>(id, `window.__wc.worker(${JSON.stringify(ctx)}, ${o})`);
    if (!r || typeof r !== 'object' || r.loadError) throw new Error(`${LABEL[id]} ${ctx}: the probe did not run (${String(r?.loadError)})`);
    return r;
  };
  const reports = new Map<string, Report>(); // `${id} ${ctx}` -> the report, gathered once for the probe checks
  const each = (ctxs: Ctx[], bad: (r: Report, id: string) => string[]): string[] =>
    ids.flatMap(id => ctxs.flatMap(ctx => {
      const r = reports.get(`${id} ${ctx}`);
      return r ? bad(r, id).map(b => `${LABEL[id]} ${ctx}: ${b}`) : [`${LABEL[id]} ${ctx}: no report`];
    }));
  const csp = async (id: string, paths: string[]): Promise<Record<string, string | null>> => js(id, `window.__wc.headers(${JSON.stringify(paths)})`);
  // An in-place update through the registry's swap (the path of a staged market update): plugin.json gets `version` and an explicit
  // `wasm` (false too: the manifest drops it, selftest-manifest M-wasm-false-dropped; here the running host is seen to drop it).
  const update = async (id: string, version: string, wasm: boolean): Promise<void> => {
    const f = path.join(dirs[id], 'plugin.json');
    const before = fs.readFileSync(f, 'utf8');
    await host.registry.replaceFiles(id, async () => {
      const mf = JSON.parse(before) as Obj;
      mf.version = version;
      mf.wasm = wasm;
      fs.writeFileSync(f, JSON.stringify(mf, null, 2));
      return { rollback: () => fs.writeFileSync(f, before) };
    });
    await waitFor(`${LABEL[id]} ${version} running`, 20_000, () => host.isReady(id) && host.registry.manifestOf(id)?.version === version);
  };
  // After a flip: every served file carries one policy whose script-src is `want`, and every context (a new overlay too) compiles as `ok`
  // says, the granted bytes too, while the outside fetch stays refused and its server sees nothing.
  const flipped = async (id: string, ok: boolean): Promise<string[]> => {
    const want = ok ? "'self' 'wasm-unsafe-eval'" : "'self'";
    const bad: string[] = [];
    const h = Object.values(await csp(id, SERVED));
    if (h.some(v => typeof v !== 'string' || directives(v).get('script-src') !== want)) bad.push(`a served file has no CSP or a script-src other than ${want}`);
    await openOverlay(id);
    for (const ctx of CTXS) {
      const r = await probeIn(id, ctx);
      bad.push(...[...compileBad(r, ok), ...grantedBad(r, ok, wasmBytes.byteLength), ...fetchBad(r)].map(b => `${ctx}: ${b}`));
    }
    if (hits !== 0) bad.push(`the outside server saw ${hits} requests`);
    return bad;
  };
  let clientMs = 0;

  const checks: [string, () => Promise<string>][] = [
    ['WC-fixtures', async () => {
      const [a, b] = ids.map(id => filesOf(dirs[id]));
      if (a.join('\n') !== b.join('\n')) throw new Error('the two copies hold different file lists');
      const differ = a.filter(f => !fs.readFileSync(path.join(dirs[ON], f)).equals(fs.readFileSync(path.join(dirs[OFF], f))));
      if (differ.join() !== 'plugin.json') throw new Error(`${differ.length} files differ (want only plugin.json)`);
      const [mOn, mOff] = ids.map(id => JSON.parse(fs.readFileSync(path.join(dirs[id], 'plugin.json'), 'utf8')) as Obj);
      if (mOn.wasm !== true || 'wasm' in mOff) throw new Error(`wasm on=${String(mOn.wasm)} off=${String(mOff.wasm)}`);
      const rest = (m: Obj) => canon({ ...m, id: undefined, name: undefined, wasm: undefined });
      if (rest(mOn) !== rest(mOff)) throw new Error('the manifests differ in more than id, name and wasm');
      const scanned = ids.filter(id => fs.existsSync(path.join(fixturesDir(), id))).length;
      if (scanned) throw new Error(`${scanned} of the fixtures sit in the scanned fixtures root`);
      return `${a.length} files each, 1 differs, 0 in the scanned root`;
    }],
    ['WC-same-host', async () => {
      const pids = host.pids();
      if (!ids.every(id => host.isReady(id) && (pids.get(id) ?? 0) > 0)) throw new Error('both plugins are not up at once');
      for (const id of ids) for (const ctx of CTXS) reports.set(`${id} ${ctx}`, await probeIn(id, ctx));
      const bad = each(CTXS, (r, id) => [
        ...(r.origin !== `eve-plugin://${id}` ? ['the origin is not the plugin\'s own'] : []), ...(r.secure ? [] : ['not a secure context']), ...(r.isolated ? ['cross-origin isolated'] : [])]);
      if (bad.length) throw new Error(bad.join('; '));
      return `2 plugins, ${ids.length * CTXS.length} contexts`;
    }],
    ['WC-headers', async () => {
      const got = await Promise.all(ids.map(id => csp(id, SERVED)));
      const one: string[] = [];
      for (const [i, id] of ids.entries()) {
        const all = Object.values(got[i]);
        const missing = all.filter(v => typeof v !== 'string').length;
        const values = [...new Set(all)];
        if (missing || values.length !== 1 || typeof values[0] !== 'string') throw new Error(`${LABEL[id]}: no CSP on ${missing} of ${SERVED.length} files, ${values.length} distinct values`);
        one.push(values[0]);
      }
      const [dOn, dOff] = one.map(directives);
      const bad: string[] = [];
      if (dOn.get('script-src') !== "'self' 'wasm-unsafe-eval'") bad.push(`on script-src is ${JSON.stringify(dOn.get('script-src'))}`);
      if (dOff.get('script-src') !== "'self'") bad.push(`off script-src is ${JSON.stringify(dOff.get('script-src'))}`);
      const names = [...new Set([...dOn.keys(), ...dOff.keys()])].filter(n => n !== 'script-src');
      for (const n of names) if (dOn.get(n) !== dOff.get(n)) bad.push(`${n} differs between on and off`);
      for (const [label, d] of [['on', dOn], ['off', dOff]] as const) {
        for (const [n, v] of d) {
          const toks = v.split(' ');
          if (toks.includes("'unsafe-eval'")) bad.push(`${label} ${n} holds 'unsafe-eval'`);
          if (toks.includes("'wasm-unsafe-eval'") && !(label === 'on' && n === 'script-src')) bad.push(`${label} ${n} holds 'wasm-unsafe-eval'`);
          if (n === 'script-src' && toks.includes("'unsafe-inline'")) bad.push(`${label} script-src holds 'unsafe-inline'`);
        }
      }
      if (bad.length) throw new Error(bad.join('; '));
      return `${SERVED.length} files per plugin, 1 policy each, ${names.length + 1} directives, only script-src differs`;
    }],
    ['WC-page-compile', async () => {
      const bad = each(['page'], (r, id) => compileBad(r, id === ON));
      if (bad.length) throw new Error(bad.join('; '));
      return `on ${COMPILE.length}/${COMPILE.length} ok, off ${COMPILE.length}/${COMPILE.length} CompileError`;
    }],
    ['WC-worker-compile', async () => {
      const bad = each(['classic', 'module'], (r, id) => compileBad(r, id === ON));
      if (bad.length) throw new Error(bad.join('; '));
      return `2 Worker kinds: on ${2 * COMPILE.length} ok, off ${2 * COMPILE.length} CompileError`;
    }],
    ['WC-overlay-compile', async () => {
      const bad = each(['overlay'], (r, id) => compileBad(r, id === ON));
      if (bad.length) throw new Error(bad.join('; '));
      return `on ${COMPILE.length}/${COMPILE.length} ok, off ${COMPILE.length}/${COMPILE.length} CompileError`;
    }],
    ['WC-eval', async () => {
      const bad = each(CTXS, r => evalBad(r));
      if (bad.length) throw new Error(bad.join('; '));
      return `${ids.length * CTXS.length} contexts x 3 refused`;
    }],
    ['WC-blob-worker', async () => {
      const bad = each(CTXS, r => workerBad(r));
      if (bad.length) throw new Error(bad.join('; '));
      return `${ids.length * CTXS.length} contexts: blob and data refused with worker-src, the control started`;
    }],
    ['WC-fetch-outside', async () => {
      const bad = each(CTXS, r => fetchBad(r));
      if (hits !== 0) bad.push(`the outside server saw ${hits} requests`);
      if (bad.length) throw new Error(bad.join('; '));
      return `${ids.length * CTXS.length} contexts refused with connect-src, 0 requests reached the server`;
    }],
    ['WC-granted-origin', async () => {
      const bad: string[] = [];
      for (const id of ids) {
        const h = (await csp(id, ['index.html']))['index.html'];
        if (typeof h !== 'string' || directives(h).get('connect-src') !== `'self' ${GRANTED}`) bad.push(`${LABEL[id]}: connect-src is not 'self' plus the granted origin`);
        if (grantedHits[id] < 2 * CTXS.length) bad.push(`${LABEL[id]}: the granted origin saw ${grantedHits[id]} requests (want at least ${2 * CTXS.length})`);
      }
      bad.push(...each(CTXS, (r, id) => grantedBad(r, id === ON, wasmBytes.byteLength)));
      if (bad.length) throw new Error(bad.join('; '));
      return `${wasmBytes.byteLength} bytes read in ${ids.length * CTXS.length} contexts (${grantedHits[ON] + grantedHits[OFF]} requests): on ${2 * CTXS.length} compiles ok, off ${2 * CTXS.length} CompileError`;
    }],
    ['WC-peer', async () => {
      const bad: string[] = [];
      for (const [from, to] of [[OFF, ON], [ON, OFF]]) {
        const o = { own: url(from, 'ping.js'), worker: url(to, 'ping.js'), wasm: url(to, 'vendor/dogma-wasm/dogma.wasm') };
        const p = await js<{ own: WorkerRun; worker: WorkerRun; fetched: string; violations: Violation[] }>(from, `window.__wc.peer(${JSON.stringify(o)})`);
        if (p.own?.ran !== true) bad.push(`${LABEL[from]}: its own ping Worker ran=${String(p.own?.ran)} threw=${String(p.own?.threw)} (control)`);
        if (p.worker?.ran !== false || p.worker?.threw !== 'SecurityError') bad.push(`${LABEL[from]} Worker of ${LABEL[to]}: ran=${String(p.worker?.ran)} threw=${String(p.worker?.threw)}`);
        const v = (p.violations ?? []).some(x => x.directive === 'connect-src' && x.blocked === 'eve-plugin');
        if (p.fetched !== 'TypeError' || !v) bad.push(`${LABEL[from]} fetch of the ${LABEL[to]} module: got=${String(p.fetched)} connect-src violation=${v}`);
      }
      if (bad.length) throw new Error(bad.join('; '));
      return '2 directions: the peer Worker throws SecurityError, the peer module is refused with connect-src, the own ping Worker ran';
    }],
    ['WC-client', async () => {
      const [on, off] = await Promise.all(ids.map(id => js<Obj>(id, 'window.__wc.client()', 45_000)));
      const bad: string[] = [];
      const info = on.info as Obj | undefined, m = on.manifest as Obj | undefined;
      if (on.ok !== true || !info || !m) bad.push(`on: ${String(on.name)} ${String(on.code)} ${String(on.reason)}`);
      else {
        if (info.state !== 'ready' || on.state !== 'ready') bad.push(`on: info.state ${String(info.state)}, client ${String(on.state)}`);
        if (info.version !== m.engineVersion || info.sdeVersion !== m.sdeVersion || info.hashVersion !== m.hashVersion) bad.push('on: the engine meta is not the MANIFEST\'s');
        if (canon(info.engine) !== canon({ version: m.engineVersion, sdeVersion: m.sdeVersion, hashVersion: m.hashVersion })) bad.push('on: info.engine is not the MANIFEST\'s');
      }
      if (off.ok !== false || off.code !== 'unavailable' || off.reason !== 'compile' || off.state !== 'failed') bad.push(`off: ok=${String(off.ok)} ${String(off.code)} ${String(off.reason)} state ${String(off.state)}`);
      if (!((off.ms as number) < CALL_TIMEOUT_MS)) bad.push(`off answered after ${String(off.ms)} ms`);
      if (bad.length) throw new Error(bad.join('; '));
      clientMs = on.ms as number;
      return 'on ready with the MANIFEST meta, off unavailable (compile)';
    }],
    ['WC-parity-host-fit', async () => {
      const texts = FITS.map(f => fs.readFileSync(f, 'utf8'));
      const r = await js<{ fits: Record<string, [unknown, unknown]>[]; info: [unknown, unknown] }>(ON, `window.__wc.parity(${JSON.stringify(texts)})`, 120_000);
      const bad: string[] = [];
      let pairs = 0, bytes = 0;
      for (const [i, f] of r.fits.entries()) {
        for (const [method, [w, h]] of Object.entries(f)) {
          pairs++;
          if (JSON.stringify(w) === JSON.stringify(h)) bytes++;
          if (canon(w) !== canon(h)) bad.push(`fit ${i + 1} ${method} differs`);
        }
      }
      pairs++;
      if (JSON.stringify(masked(r.info[0])) === JSON.stringify(masked(r.info[1]))) bytes++;
      if (canon(masked(r.info[0])) !== canon(masked(r.info[1]))) bad.push('info differs outside the masks');
      if (bad.length) throw new Error(bad.join('; '));
      return `${pairs} answer pairs equal as JSON, ${bytes} of them byte-equal`;
    }],
    ['WC-instantiate-ms', async () => {
      const t = await js<Obj>(ON, 'window.__wc.timing()');
      console.log(`INFO WC-instantiate-ms module ${String(t.bytes)} bytes: fetch ${String(t.fetch)} ms, compile ${String(t.compile)} ms, instantiate ${String(t.instantiate)} ms, `
        + `instantiateStreaming ${String(t.stream)} ms; client first info() (Worker, module, engine ready) ${clientMs} ms`);
      return 'printed';
    }],
    ['WC-flip-off', async () => {
      await update(ON, '0.0.2', false);
      const bad: string[] = [];
      const onDisk = (JSON.parse(fs.readFileSync(path.join(dirs[ON], 'plugin.json'), 'utf8')) as Obj).wasm;
      const registered = host.registry.manifestOf(ON) as Obj | undefined;
      if (onDisk !== false || !registered || 'wasm' in registered) bad.push(`plugin.json wasm=${String(onDisk)}, registered manifest has wasm=${String(registered?.wasm)}`);
      bad.push(...await flipped(ON, false));
      if (bad.length) throw new Error(bad.join('; '));
      return `restarted on "wasm": false (dropped): no token on ${SERVED.length} files, ${CTXS.length} contexts x ${COMPILE.length + 2} CompileError, outside refused, 0 requests`;
    }],
    ['WC-flip-on', async () => {
      await update(OFF, '0.0.2', true);
      const bad = await flipped(OFF, true);
      if (host.registry.manifestOf(OFF)?.wasm !== true) bad.push('the registered manifest has no wasm: true');
      if (bad.length) throw new Error(bad.join('; '));
      return `restarted with wasm: the token on ${SERVED.length} files, ${CTXS.length} contexts x ${COMPILE.length + 2} ok, outside refused, 0 requests`;
    }],
  ];

  try {
    // The control for WC-fetch-outside: the server hands out its bytes to a plain client.
    const control = await fetch(outside).then(r => r.arrayBuffer());
    if (control.byteLength !== 8) return finish(false, 'the outside server did not answer its control fetch');
    hits = 0;
    const opened = await Promise.all([host.open(dirs[ON], { x: 0, y: 0, width: 450, height: 600 }), host.open(dirs[OFF], { x: 450, y: 0, width: 450, height: 600 })]);
    if (opened.some(o => o === null)) return finish(false, 'a fixture did not load');
    await waitFor('both pages ready', 20_000, () => ids.every(id => host.isReady(id)));
    for (const id of ids) await openOverlay(id);
  } catch (e) { return finish(false, `setup: ${String((e as Error)?.message ?? e)}`); }

  const failed: string[] = [];
  for (const [name, run] of checks) {
    try { console.log(`PASS ${name} ${await within(150_000, name, run())}`); }
    catch (e) { failed.push(name); console.log(`FAIL ${name}: ${String((e as Error)?.message ?? e)}`); }
  }
  await finish(failed.length === 0, `${failed.length} of ${checks.length} checks failed: ${failed.join(', ')}`);
}
