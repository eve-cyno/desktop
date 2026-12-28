// --test=budget-wasm: the perf demo of the dogma WASM engine, for the budget judge (tools/measure/budget.sh,
// wired into it) the way `miningoverlay-demo` is. DEV ONLY: REPO, DIST and the fit files resolve from __dirname into the source tree (it needs
// packages/dogma-wasm/build/dist and the cynod test binary), like --test=wasm-csp, whose fixture it reuses: one plugin, dev.evecyno.wasmon
// (`wasm: true`), copied at run time with the real build output under vendor/dogma-wasm/. No fixture is duplicated: this mode injects its page code
// through the host's test hook (evalIn), so the fixture's files stay as they were built.
// One host, one plugin, the REAL client (vendor/dogma-wasm/client.js) with its own Worker. Markers on stdout (the judge reads them):
//   MAIN_PID <pid>                      first line, once the plugin's page is up
//   TREE baseline ...                   the tree with the plugin up and no Worker, taken before DEMO_BASELINE (outside the judge's sample window)
//   DEMO_BASELINE                       the plugin is up and no Worker exists yet
//   (10 s)                              budget.sh's start sample is taken in this gap (the length miningoverlay-demo sleeps)
//   DEMO_READY worker=1 info=1 evaluates=<n> ms=<n>   first part done: the Worker is up, `info` answered and `evaluate` of golden fits repeated (what a consumer does)
//   DEMO_SOLVE_DONE worker=1 solves=<n> refits=<n> downgrades=<n> ms=<n>   second part done: refit and downgrade solves on the six reference fits (the memory peak)
//   TREE <phase> ...                    one line per process of the electron tree at baseline, ready, solve, hold, disposed and idle-end: role, PSS and RSS in MB
//                                       (read-only /proc/<pid>/smaps_rollup, as test.sh's budget_check does), then `TREE <phase> total ...`. INFO only, never a criterion.
// BW-evaluate, BW-solve and BW-watermark print right after their phase, before the hold. Then the mode holds the Worker alive for EVECYNO_BUDGET_WASM_HOLD_S
// seconds (default 75: budget.sh needs 20 s + a 30 s window after DEMO_READY), then gives the rest of its verdicts, `PASS <check> <counts>` / `FAIL <check>: <why>`
// and TEST_PASS / TEST_FAIL (it ends the run; a judge that kills the demo earlier never sees them):
//   BW-evaluate    every golden fit answered the same evaluate five times (equal as JSON) and the answers are objects
//   BW-solve       every refit and downgrade solve resolved with an object result (no error)
//   BW-watermark   one memBytes report per answered call, every one above 0 and none above WASM_MEM_WATERMARK_BYTES, one Worker for both phases (no respawn)
//   BW-dispose     client.dispose() ended the Worker: live Workers 0, state `failed` (disposed), the renderer's PSS dropped by at least half of the Worker's last memBytes
//   BW-idle-end    a client with idleMs ends its Worker after the idle time (not before 80 % of it): state `idle`, live Workers 0, PSS dropped by at least half of
//                  memBytes; the next call loads a Worker again (first-use load)
//   BW-hidden-end  SIMULATED: the client (disposeOnHidden) is told through its `document` option that the page is hidden (the real page never is, see below) and
//                  ends its Worker: state `idle`, live Workers 0, PSS dropped as above; the next call loads a Worker again
// Output carries states and counts only (no path, no plugin name). The "half of memBytes" drop is a proof threshold of the mode, not a budget cap.
import fs from 'node:fs';
import path from 'node:path';
import { BaseWindow } from 'electron';
import { safeError } from './logfile';
import type { Cynod } from './cynod';
import { PluginHost } from './plugins';
import { allowAll, copyPlugin, done } from './testmodes';

const ID = 'dev.evecyno.wasmon';
const REPO = path.resolve(__dirname, '..', '..');
const FIXTURE = path.resolve(__dirname, '..', 'test', 'fixtures', 'wasm-csp', ID); // not fixturesDir(): no other mode may register it
const DIST = path.join(REPO, 'packages', 'dogma-wasm', 'build', 'dist');
const ENGINE_DATA = path.join(REPO, 'cynod', 'internal', 'engine', 'testdata');
const GOLDEN = ['drake.eft', 'ishtar.eft', 'tengu.eft'].map(f => path.join(ENGINE_DATA, 'fits', f)); // first part: golden fits of the engine tests
const REFS = [1, 2, 3, 4, 5, 6].map(n => path.join(ENGINE_DATA, 'solve', `ref${n}.eft`)); // second part: the oracle's six reference fits
const PROFILE = 'fitIII'; // the oracle's skill profile of that name (cynod/internal/engine/testdata/solve/profiles.json)
// The oracle's fallback policies per kind: the `fallback` entries of the fit manager's acceptance vectors (the same file as the pinned data module's).
const VECTORS = path.join(REPO, 'plugins', 'fitmanager', 'test', 'fixtures', 'acceptance-vectors.json');
const REPEATS = 5; // the repeat count for evaluate
const HOLD_S = Number(process.env.EVECYNO_BUDGET_WASM_HOLD_S ?? '75');
const IDLE_MS = 1500; // the idle client's idleMs
const GAP_MS = 10_000; // DEMO_BASELINE to the first call: budget.sh's start sample (miningoverlay-demo sleeps the same)
// Per-step limits; the run-wide timeout is their sum plus the hold, so no step can outlast it.
const LIM = { setup: 50_000, phase1: 120_000, phase2: 400_000, tail: 180_000 };

type Obj = Record<string, unknown>;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>, every = 100): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) throw new Error(`${what} did not happen within ${ms} ms`);
    await sleep(every);
  }
}

// --- the process tree of this electron, read-only from /proc (as test.sh's budget_check does through mem.sh) ---
type Proc = { pid: number; role: string; pss: number; rss: number };
function readTree(root: number, pluginPid: number): Proc[] {
  const kids = new Map<number, number[]>();
  for (const e of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(e)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${e}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)!).push(Number(e));
    } catch { /* gone */ }
  }
  const out: Proc[] = [];
  const walk = (pid: number): void => {
    try {
      const smaps = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+) kB`, 'm').exec(smaps)?.[1] ?? '0');
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const type = /--type=([a-z-]+)/.exec(cmd)?.[1] ?? 'main';
      const comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim().replace(/\s/g, '_');
      out.push({ pid, role: pid === pluginPid ? 'plugin-renderer' : type === 'main' ? `main:${comm}` : type, pss: kb('Pss'), rss: kb('Rss') });
    } catch { /* gone, or no permission */ }
    for (const k of kids.get(pid) ?? []) walk(k);
  };
  walk(root);
  return out;
}
const mb = (kb: number) => (kb / 1024).toFixed(1);
function printTree(phase: string, procs: Proc[]): void {
  for (const p of procs) console.log(`TREE ${phase} ${p.role} pss_mb=${mb(p.pss)} rss_mb=${mb(p.rss)}`);
  console.log(`TREE ${phase} total pss_mb=${mb(procs.reduce((a, p) => a + p.pss, 0))} rss_mb=${mb(procs.reduce((a, p) => a + p.rss, 0))} processes=${procs.length}`);
}

// --- the page side: injected through evalIn into the plugin's main page (its CSP allows the module, the Worker and dynamic import of its own files) ---
// `__bw` keeps the Worker bookkeeping: every Worker the client creates goes through `createWorker`, which wraps it so that terminate() and each `res` message
// (memBytes) are counted. Nothing here decides: the host reads the numbers and gives the verdicts.
const PAGE = `(() => {
  if (window.__bw) return 'ready';
  const log = { created: 0, live: 0, mem: [], calls: 0, lastAnswer: 0, endedAt: 0 };
  const wrap = () => (url) => {
    const w = new Worker(url);
    log.created++; log.live++;
    let ended = false;
    const end = () => { if (!ended) { ended = true; log.live--; log.endedAt = performance.now(); } };
    return {
      postMessage: (m) => w.postMessage(m),
      terminate: () => { end(); w.terminate(); },
      set onmessage(f) { w.onmessage = f === null ? null : (e) => { const d = e.data; if (d && d.t === 'res' && typeof d.memBytes === 'number') log.mem.push(d.memBytes); f(e); }; },
      get onmessage() { return w.onmessage; },
      set onerror(f) { w.onerror = f; },
      get onerror() { return w.onerror; },
    };
  };
  // One answered call (a result or an error line: the Worker reports memBytes for both).
  const q = (p) => p.then((v) => { log.calls++; log.lastAnswer = performance.now(); return v; }, (e) => { log.calls++; log.lastAnswer = performance.now(); throw e; });
  const here = (p) => new URL(p, location.href).href;
  window.__bw = {
    log,
    async make(opts) {
      const mod = await import(here('vendor/dogma-wasm/client.js'));
      const manifest = await (await fetch('vendor/dogma-wasm/MANIFEST.json')).json();
      const fake = { visibilityState: 'visible', fns: [], addEventListener(t, f) { this.fns.push(f); }, removeEventListener(t, f) { this.fns = this.fns.filter((x) => x !== f); } };
      window.__bw.fake = fake;
      window.__bw.client = mod.createDogmaWasm({ manifest, workerUrl: here('vendor/dogma-wasm/worker.js'), createWorker: wrap(), ...(opts.fakeDoc ? { document: fake } : {}), ...opts.client });
      window.__bw.watermark = mod.WASM_MEM_WATERMARK_BYTES;
      return { watermark: mod.WASM_MEM_WATERMARK_BYTES };
    },
    setVisibility(v) { window.__bw.fake.visibilityState = v; for (const f of window.__bw.fake.fns) f(); },
    state: () => ({ state: window.__bw.client.state(), live: log.live, created: log.created, visibility: window.__bw.fake.visibilityState, realVisibility: document.visibilityState, memReports: log.mem.length, calls: log.calls, minMem: Math.min(...log.mem), idleLived: log.endedAt - log.lastAnswer, maxMem: Math.max(0, ...log.mem) }),
    // Phase 1: the first call loads the Worker; then the golden fits, evaluate repeated (equal answers each time).
    async phase1(texts, repeats) {
      const c = window.__bw.client;
      const info = await q(c.info());
      let evaluates = 0, same = 0, objects = 0;
      for (const text of texts) {
        const fit = (await q(c.parse({ text }))).fits[0].fit;
        let first;
        for (let i = 0; i < repeats; i++) {
          const r = await q(c.evaluate({ fit, skills: { kind: 'allV' } }));
          evaluates++;
          if (r && typeof r === 'object') objects++;
          const s = JSON.stringify(r);
          if (first === undefined) first = s;
          if (s === first) same++;
        }
      }
      return { info: info && info.state === 'ready' ? 1 : 0, evaluates, same, objects };
    },
    // Phase 2: refit and downgrade of each reference fit.
    async phase2(texts, levels, policy) {
      const c = window.__bw.client;
      const out = { solves: 0, objects: 0, refits: 0, downgrades: 0, errors: [] };
      for (const text of texts) {
        const fit = (await q(c.parse({ text }))).fits[0].fit;
        for (const kind of ['refit', 'downgrade']) {
          try {
            const r = await q(c.solve({ kind, fit, skills: { kind: 'levels', levels }, policy: policy[kind] }));
            out.solves++; out[kind + 's']++;
            if (r && typeof r === 'object') out.objects++;
          } catch (e) { out.errors.push(String(e && e.code) + ' ' + String(e && e.reason)); }
        }
      }
      return out;
    },
    async info() { const i = await q(window.__bw.client.info()); return i && i.state === 'ready'; },
    dispose() { window.__bw.client.dispose(); },
  };
  return 'ready';
})()`;

const scrub = (e: unknown): string =>
  safeError(e, t => t.replace(/eve-plugin:\/\/\S+/g, '<plugin-url>').replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@~-]+){2,}/g, '<path>'));

export async function runBudgetWasmDemo(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), LIM.setup + GAP_MS + LIM.phase1 + LIM.phase2 + HOLD_S * 1000 + LIM.tail); // armed first: nothing below may hang the run
  if (!fs.existsSync(path.join(DIST, 'dogma.wasm')) || !fs.existsSync(path.join(DIST, 'MANIFEST.json'))) {
    return done(false, 'the dogma-wasm package is not built (node packages/dogma-wasm/scripts/build.mjs)');
  }
  const failed: string[] = [];
  let tmp = '';
  const finish = (why: string): void => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    done(failed.length === 0, why);
  };
  try {
    const win = new BaseWindow({ show: false, width: 450, height: 600, title: 'EVE-Cyno budget wasm' }); // hidden: no focus taken from the work in progress
    const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll() });
    const dir = copyPlugin(FIXTURE, ID);
    tmp = path.dirname(dir);
    fs.cpSync(DIST, path.join(dir, 'vendor', 'dogma-wasm'), { recursive: true });
    if ((await host.open(dir, { x: 0, y: 0, width: 450, height: 600 })) === null) { failed.push('setup'); return finish('the fixture did not load'); }
    type St = { state: string; live: number; created: number; visibility: string; memReports: number; calls: number; minMem: number; maxMem: number; idleLived: number };
    const js = <T>(code: string, ms = 120_000): Promise<T> =>
      Promise.race([host.evalIn(ID, code) as Promise<T>, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`page: no answer within ${ms} ms`)), ms))]);
    const rendererPid = (): number => host.pids().get(ID) ?? 0;
    const tree = (phase: string): Proc[] => { const t = readTree(process.pid, rendererPid()); printTree(phase, t); return t; };
    const rendPss = (): number => readTree(process.pid, rendererPid()).find(p => p.role === 'plugin-renderer')?.pss ?? 0;
    const st = () => js<St>('window.__bw.state()');
    const check = (name: string, bad: string[], ok: string): void => {
      if (bad.length) { failed.push(name); console.log(`FAIL ${name}: ${bad.join('; ')}`); } else console.log(`PASS ${name} ${ok}`);
    };
    // The drop proof: PSS fell, within 10 s, by at least half of the Worker's last memBytes reported (kB). Returns the drop in MiB and whether it was enough.
    const dropProof = async (before: number, lastMemBytes: number): Promise<{ mib: number; ok: boolean }> => {
      const want = lastMemBytes / 2 / 1024;
      await waitFor('the renderer PSS drop', 10_000, () => before - rendPss() >= want).catch(() => undefined);
      const d = before - rendPss();
      return { mib: Math.round(d / 1024 * 10) / 10, ok: d >= want };
    };
    const lastMem = async (): Promise<number> => js<number>('window.__bw.log.mem[window.__bw.log.mem.length - 1] || 0');

    await waitFor('the plugin page', 20_000, () => host.isReady(ID));
    await js(PAGE, 30_000);
    console.log('MAIN_PID', process.pid);
    tree('baseline'); // outside the judge's sample window: it samples 1 s after DEMO_BASELINE
    console.log('DEMO_BASELINE');
    const vectors = JSON.parse(fs.readFileSync(VECTORS, 'utf8')) as { fallback: { kind: string; policy: unknown }[] };
    const policy = Object.fromEntries(vectors.fallback.filter(f => f.kind === 'refit' || f.kind === 'downgrade').map(f => [f.kind, f.policy]));
    const levels = (JSON.parse(fs.readFileSync(path.join(ENGINE_DATA, 'solve', 'profiles.json'), 'utf8')) as { profiles: Record<string, { skills: Record<string, number> }> })
      .profiles[PROFILE].skills;
    const pairs = Object.entries(levels).map(([k, v]) => [Number(k), v]).sort((a, b) => a[0] - b[0]);
    const text = (f: string) => fs.readFileSync(f, 'utf8');
    await sleep(GAP_MS);
    // First part.
    let t0 = Date.now();
    const made = await js<{ watermark: number }>('window.__bw.make({ client: { disposeOnHidden: false, idleMs: Infinity } })', 30_000);
    const p1 = await js<{ info: number; evaluates: number; same: number; objects: number }>(`window.__bw.phase1(${JSON.stringify(GOLDEN.map(text))}, ${REPEATS})`, LIM.phase1);
    console.log(`DEMO_READY worker=${(await st()).live} info=${p1.info} evaluates=${p1.evaluates} ms=${Date.now() - t0}`);
    check('BW-evaluate', [...(p1.info !== 1 ? ['info is not ready'] : []), ...(p1.same !== p1.evaluates ? [`${p1.evaluates - p1.same} answers differ from the first`] : []),
      ...(p1.objects !== p1.evaluates ? [`${p1.evaluates - p1.objects} answers are not objects`] : [])], `${GOLDEN.length} fits x ${REPEATS} evaluates equal`);
    tree('ready');
    // Second part: the solves (the memory peak).
    t0 = Date.now();
    const p2 = await js<{ solves: number; objects: number; refits: number; downgrades: number; errors: string[] }>(
      `window.__bw.phase2(${JSON.stringify(REFS.map(text))}, ${JSON.stringify(pairs)}, ${JSON.stringify(policy)})`, LIM.phase2);
    const s2 = await st();
    console.log(`DEMO_SOLVE_DONE worker=${s2.live} solves=${p2.solves} refits=${p2.refits} downgrades=${p2.downgrades} ms=${Date.now() - t0}`);
    check('BW-solve', [...(p2.errors.length ? [`${p2.errors.length} errors: ${[...new Set(p2.errors)].join(', ')}`] : []), ...(p2.solves !== REFS.length * 2 ? [`${p2.solves} solves of ${REFS.length * 2}`] : []),
      ...(p2.objects !== p2.solves ? [`${p2.solves - p2.objects} results are not objects`] : [])], `${p2.refits} refits and ${p2.downgrades} downgrades resolved`);
    check('BW-watermark', [...(s2.memReports !== s2.calls ? [`${s2.memReports} reports for ${s2.calls} answered calls`] : []), ...(s2.memReports === 0 || !(s2.minMem > 0) ? ['a report is not above 0'] : []),
      ...(s2.maxMem > made.watermark ? ['a report is above WASM_MEM_WATERMARK_BYTES'] : []), ...(s2.created !== 1 || s2.live !== 1 ? [`created=${s2.created} live=${s2.live} (want one Worker for both phases)`] : [])],
      `${s2.memReports} reports for ${s2.calls} calls, all above 0, none above the watermark (max ${(s2.maxMem / 1048576).toFixed(1)} MiB of ${(made.watermark / 1048576).toFixed(0)}), one Worker for both phases`);
    tree('solve');
    await sleep(HOLD_S * 1000); // for the judge's samples
    tree('hold');
    // Dispose: the first client's Worker ends.
    let before = rendPss();
    let mem = await lastMem();
    await js('window.__bw.dispose()');
    const gone = await st();
    let drop = await dropProof(before, mem);
    check('BW-dispose', [...(gone.live !== 0 ? [`live Workers ${gone.live}`] : []), ...(gone.state !== 'failed' ? [`state ${gone.state}`] : []), ...(drop.ok ? [] : [`the renderer PSS dropped ${drop.mib} MiB of the ${(mem / 1048576).toFixed(1)} MiB reported`])],
      `Worker ended, state failed, PSS dropped ${drop.mib} MiB (last memBytes ${(mem / 1048576).toFixed(1)} MiB)`);
    tree('disposed');
    // Idle end: a client with idleMs; its Worker ends by itself.
    await js(`window.__bw.make({ client: { disposeOnHidden: false, idleMs: ${IDLE_MS} } })`, 30_000);
    await js('window.__bw.info()');
    const up = await st();
    before = rendPss();
    mem = await lastMem();
    await waitFor('the idle end', IDLE_MS + 8_000, async () => (await st()).live === 0).catch(() => undefined);
    const ended = await st();
    drop = await dropProof(before, mem);
    const bad: string[] = [];
    if (up.live !== 1 || up.state !== 'ready') bad.push(`before: live ${up.live} state ${up.state}`);
    if (ended.live !== 0 || ended.state !== 'idle') bad.push(`after: live ${ended.live} state ${ended.state}`);
    if (!(ended.idleLived >= IDLE_MS * 0.8)) bad.push(`the Worker ended ${Math.round(ended.idleLived)} ms after the last answer (idleMs ${IDLE_MS})`);
    if (!drop.ok) bad.push(`the renderer PSS dropped ${drop.mib} MiB of the ${(mem / 1048576).toFixed(1)} MiB reported`);
    tree('idle-end');
    const again = await js<boolean>('window.__bw.info()');
    const reload = await st();
    if (!again || reload.live !== 1) bad.push(`the next call: ok=${String(again)} live ${reload.live}`);
    check('BW-idle-end', bad, `ended ${Math.round(ended.idleLived)} ms after the last answer (idleMs ${IDLE_MS}), PSS dropped ${drop.mib} MiB, the next call loaded a Worker again`);
    await js('window.__bw.dispose()');
    // Hidden end. The page's own visibilityState never turns hidden here: main pages of every plugin but the visibility-aware built-ins run with backgroundThrottling
    // false (pageprefs.ts), so hiding the view changes nothing for the page. The client's `document` option (made for tests) stands in: the page hands the client a
    // document that says `hidden`, so only what the client does with it (a real Worker ended, real renderer memory freed) is observed here, not the host's hidden path.
    await js('window.__bw.make({ fakeDoc: true, client: { disposeOnHidden: true, idleMs: Infinity } })', 30_000);
    await js('window.__bw.info()');
    const up2 = await st();
    before = rendPss();
    mem = await lastMem();
    host.hideView(ID, 'manual');
    await sleep(500);
    const realVis = (await js<{ realVisibility: string }>('({ realVisibility: document.visibilityState })')).realVisibility;
    await js('window.__bw.setVisibility("hidden")');
    await waitFor('the hidden end', 8_000, async () => (await st()).live === 0).catch(() => undefined);
    const hid = await st();
    drop = await dropProof(before, mem);
    host.unhideView(ID, 'manual');
    await js('window.__bw.setVisibility("visible")');
    const back = await js<boolean>('window.__bw.info()');
    const shown = await st();
    const bad2: string[] = [];
    if (up2.live !== 1 || up2.state !== 'ready') bad2.push(`before: live ${up2.live} state ${up2.state}`);
    if (hid.live !== 0 || hid.state !== 'idle') bad2.push(`after: live ${hid.live} state ${hid.state}`);
    if (!drop.ok) bad2.push(`the renderer PSS dropped ${drop.mib} MiB of the ${(mem / 1048576).toFixed(1)} MiB reported`);
    if (!back || shown.live !== 1) bad2.push(`the next call: ok=${String(back)} live ${shown.live}`);
    check('BW-hidden-end', bad2, `simulated through the client's document option; the real page stayed ${realVis}; Worker ended, PSS dropped ${drop.mib} MiB, the next call loaded a Worker again`);
    await js('window.__bw.dispose()');
    finish(`${failed.length} checks failed: ${failed.join(', ')}`);
  } catch (e) { failed.push('run'); console.log(`FAIL run: ${scrub(e)}`); finish(`run failed: ${scrub(e)}`); }
}
