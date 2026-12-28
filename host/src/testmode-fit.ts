// --test=fit: the fitting engine end to end in the real host. The fixture plugin dev.evecyno.test.fit has the `fit` grant (test seam: allowAll) and a page
// with a textarea, an Evaluate button and a <pre id="out">. The real `cynod engine` child runs under a real FitEngine; nothing leaves this machine.
// Checks run in order and the first failure ends the run: `TEST_FAIL <check>: <why>`. FIT-start and FIT-isolation count the engine processes through /proc on Linux and
// through Win32_Process (parent pid, image name, command line) on Windows.
//   FIT-start      no engine process (EVECYNO_ENGINE=1 in its environment) before the first call, one after it
//   FIT-numbers    an EFT typed with sendInputEvent, a real click, and the numbers on the page equal a direct evaluate from the page
//   FIT-isolation  the engine killed: the next call is `unavailable` or a restart, the one after works, and `cynod serve` still answers a vault call
//   FIT-absent     a plugin without the grant has no `eveCyno.fit`
//   FIT-job-lifecycle  a convert job of the fixture through the real host and engine (API 1.16.0): start, status, a page with acknowledgement (the page
//                  leaves only when the next call names its cursor), cancel of a long job, and the next job starts after the cancel
//   FIT-levels     a `levels` SkillInput through the host: evaluate sits between allZero and allV, an unknown id is counted in skillsIgnored, level 6 is bad_params
//   FIT-solve      a refit under `levels`, through the host: status, baseline, result, warnings, skillsIgnored, the engine meta
//   FIT-batch-240  6 reference fits x 40 hulls = 240 convert pairs: the batch finishes within 3 times its estimate (a guard of 3 x `estimateMs`, at most 200 s: the `fit`
//                  step has 300 s; the estimate itself is not asserted, only printed as a ratio); prints INFO lines with the elapsed seconds, the estimate, the ratio and the peak engine RSS (Linux)
//   FIT-job-purge-hooks  a job of the fixture is dropped in the engine by the host's own paths: an update that narrows Characters,
//                  an update that no longer asks for `fit`, the plugin reset (resetPlugin; the purge is fire-and-forget, so the engine is polled) and the uninstall
//                  (the Uninstaller over the host's stores); an update that keeps the grant keeps the job. Last: it uninstalls the fixture. Needs an engine with jobs (the pinned engine pack).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app, BaseWindow } from 'electron';
import type { Cynod } from './cynod';
import { FIT_HELD_MS, FitEngine, realDeps as fitRealDeps } from './fitengine';
import { cynodBin, sharedPlugin } from './paths';
import { PluginHost } from './plugins';
import { disposeStorage, forgetStorage } from './storage';
import { allowAll, copyPlugin, done } from './testmodes';
import { Uninstaller, storeDeps } from './uninstall';

const ID = 'dev.evecyno.test.fit';
const SURFACE = 'dev.evecyno.test.surface';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const EFT = [
  '[Rifter, FIT-test]', '200mm AutoCannon II', '200mm AutoCannon II', '200mm AutoCannon II', '',
  '1MN Afterburner II', 'Warp Scrambler II', '', 'Damage Control II', 'Small Armor Repairer II', 'Nanofiber Internal Structure II', '',
  'Small Core Defense Field Extender I', '',
].join('\n');

const REF_FITS: string[] = [
  "[Rifter, Reference 1 T1 frigate]\nDamage Control I\nSmall Armor Repairer I\nGyrostabilizer I\n200mm Steel Plates I\n\n1MN Afterburner I\nStasis Webifier I\nInitiated Compact Warp Scrambler\n\n200mm AutoCannon I, EMP S\n200mm AutoCannon I, EMP S\n200mm AutoCannon I, EMP S\n\nSmall Projectile Burst Aerator I\nSmall Projectile Burst Aerator I",
  "[Vexor, Reference 2 drone cruiser]\nDrone Damage Amplifier II\nDrone Damage Amplifier II\nMedium Armor Repairer II\nMultispectrum Energized Membrane II\nDamage Control II\n\n10MN Afterburner II\nMedium Capacitor Booster II, Navy Cap Booster 400\nDrone Navigation Computer II\nWarp Scrambler II\n\nDrone Link Augmentor II\n\nMedium Auxiliary Nano Pump I\nMedium Auxiliary Nano Pump I\nMedium Nanobot Accelerator I\n\nHammerhead II x5\nHobgoblin II x5\nValkyrie II x5",
  "[Cerberus, Reference 3 T2 missile ship]\nBallistic Control System II\nBallistic Control System II\nDamage Control II\nPower Diagnostic System II\n\n10MN Afterburner II\nLarge Shield Extender II\nLarge Shield Extender II\nMultispectrum Shield Hardener II\nWarp Disruptor II\n\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\n\nMedium Core Defense Field Extender I\nMedium Core Defense Field Extender I",
  "[Tengu, Reference 4 T3 cruiser]\nBallistic Control System II\nBallistic Control System II\n\nLarge Shield Extender II\nLarge Shield Extender II\nCap Recharger II\nCap Recharger II\nCap Recharger II\n\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\nHeavy Missile Launcher II, Scourge Heavy Missile\n\nMedium Core Defense Field Extender I\nMedium Core Defense Field Extender I\nMedium Core Defense Field Extender I\n\nTengu Core - Augmented Graviton Reactor\nTengu Defensive - Amplification Node\nTengu Offensive - Accelerated Ejection Bay\nTengu Propulsion - Fuel Catalyst",
  "[Megathron, Reference 5 turret battleship]\nDamage Control II\nMagnetic Field Stabilizer II\nMagnetic Field Stabilizer II\nMagnetic Field Stabilizer II\n1600mm Steel Plates II\n1600mm Steel Plates II\nMultispectrum Energized Membrane II\nMultispectrum Energized Membrane II\n\n500MN Microwarpdrive II\nWarp Scrambler II\nStasis Webifier II\nSensor Booster II, Scan Resolution Script\n\nNeutron Blaster Cannon II, Void L\nNeutron Blaster Cannon II, Void L\nNeutron Blaster Cannon II, Void L\nNeutron Blaster Cannon II, Void L\nNeutron Blaster Cannon II, Void L\nNeutron Blaster Cannon II, Void L\nNeutron Blaster Cannon II, Void L\n\nLarge Trimark Armor Pump I\nLarge Trimark Armor Pump I\nLarge Trimark Armor Pump I\n\nHammerhead II x5",
  "[Myrmidon, Reference 6 capacitor-heavy active tank]\nMedium Armor Repairer II\nMedium Armor Repairer II\nReactive Armor Hardener\nDamage Control II\nMultispectrum Energized Membrane II\nDrone Damage Amplifier II\n\n10MN Afterburner II\nMedium Capacitor Booster II, Navy Cap Booster 400\nCap Recharger II\nDrone Navigation Computer II\nWarp Scrambler II\n\nHeavy Electron Blaster II, Null M\nHeavy Electron Blaster II, Null M\nHeavy Electron Blaster II, Null M\nHeavy Electron Blaster II, Null M\nDrone Link Augmentor II\n\nMedium Auxiliary Nano Pump I\nMedium Nanobot Accelerator I\nMedium Capacitor Control Circuit I\n\nHammerhead II x5\nHobgoblin II x5\nValkyrie II x5\nVespa II x5",
];

/** Policy and hull-list snippets for code that runs in the fixture page. */
const POLICY = "{ gates: [], baseline: 'flown', allowT2toT1: true, allowRigChanges: true, from: 'request' }";
/** An async function expression: the first N ship type ids by name (the engine's own item search, paged by cursor), run in the page. */
const HULLS = `(async (n) => { const out = []; let cursor; while (out.length < n) { const r = await eveCyno.fit.searchItems({ category: 'ship', limit: 50, ...(cursor ? { cursor } : {}) }); if (!r.items.length) break; for (const i of r.items) out.push(i.typeId); if (r.items.length < 50 || !r.cursor) break; cursor = r.cursor; } return out.slice(0, n); })`;

async function waitFor(what: string, ms: number, ok: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() >= end) break;
    await sleep(25);
  }
  throw new Error(`${what} did not happen within ${ms} ms`);
}

/** The parent pid of PID from /proc/PID/stat (the field after the `)` that closes the command name), or null when the process is gone. */
function ppidOf(pid: string): number | null {
  try { return Number(/^\d+ \(.*\) \S (\d+) /s.exec(fs.readFileSync(`/proc/${pid}/stat`, 'latin1'))?.[1] ?? NaN) || null; } catch { return null; }
}
/** The pids of the direct children of this process whose command line is BIN then SUB (Linux; a process of another run or user is never ours). */
function childrenOf(sub: string, needEnv?: string): number[] {
  const bin = cynodBin();
  const out: number[] = [];
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || ppidOf(name) !== process.pid) continue;
    try {
      const argv = fs.readFileSync(`/proc/${name}/cmdline`, 'latin1').split('\0');
      if (argv[0] !== bin || argv[1] !== sub) continue;
      if (needEnv !== undefined && !fs.readFileSync(`/proc/${name}/environ`, 'latin1').split('\0').includes(needEnv)) continue;
      out.push(Number(name));
    } catch { /* gone or not ours */ }
  }
  return out;
}
/** The engine children of this process: `cynod engine` with `EVECYNO_ENGINE=1`, started by this host's FitEngine. Other runs' engines are not counted. */
const enginePids = (): number[] => childrenOf('engine', 'EVECYNO_ENGINE=1');
/** The Windows twin of childrenOf: the pids of the direct children of this process that are `cynod.exe SUB` (through Win32_Process; no environment check there). */
function winChildren(sub: string): number[] {
  const ps = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Where-Object { $_.Name -eq 'cynod.exe' -and $_.CommandLine -match ' ${sub}( |$)' } | ForEach-Object { $_.ProcessId }`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true });
  return out.split(/\r?\n/).map(x => x.trim()).filter(Boolean).map(Number);
}
const rssMiB = (pid: number): number => Math.round(Number(/VmRSS:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024);

export async function runFitTest(cynod: Cynod) {
  setTimeout(() => done(false, 'timeout'), 290_000); // armed first: nothing below may hang the run (FIT-batch-240 may take 200 s; the step limit in test.sh is 300 s)
  const linux = process.platform === 'linux';
  const win = new BaseWindow({ width: 800, height: 600, title: 'EVE-Cyno fit' });
  const engine = new FitEngine(fitRealDeps(cynodBin(), l => console.log('FIT_ENGINE', l)));
  const host = new PluginHost(win, cynod, () => undefined, { prompter: allowAll(), fit: engine });
  const bounds = { x: 0, y: 0, width: 800, height: 600 };
  const js = <T>(code: string): Promise<T> => host.evalIn(ID, code) as Promise<T>;
  const rectOf = (sel: string) => js<{ x: number; y: number } | null>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  const click = async (sel: string): Promise<void> => {
    const at = await rectOf(sel);
    if (at === null) throw new Error(`no ${sel} on the page`);
    host.viewOf(ID)?.webContents.focus();
    host.inputIn(ID, { type: 'mouseMove', ...at });
    host.inputIn(ID, { type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
    host.inputIn(ID, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
  };
  const typeText = async (text: string): Promise<void> => {
    for (const ch of text) {
      if (ch === '\n') {
        host.inputIn(ID, { type: 'keyDown', keyCode: 'Enter' }); host.inputIn(ID, { type: 'char', keyCode: '\r' }); host.inputIn(ID, { type: 'keyUp', keyCode: 'Enter' });
      } else {
        host.inputIn(ID, { type: 'keyDown', keyCode: ch }); host.inputIn(ID, { type: 'char', keyCode: ch }); host.inputIn(ID, { type: 'keyUp', keyCode: ch });
      }
    }
    await sleep(50);
  };
  /** Runs an async expression in the fixture page and returns its JSON value; a thrown error is rethrown here with its code and message. */
  const fitJson = async (expr: string): Promise<Record<string, unknown>> => {
    const r = await js<string>(`(async () => { try { return JSON.stringify(await (${expr})); } catch (e) { return 'error ' + String(e && e.code) + ' ' + String(e && e.message); } })()`);
    if (r.startsWith('error ')) throw new Error(r);
    return JSON.parse(r) as Record<string, unknown>;
  };
  const outText = (): Promise<string> => js<string>(`document.getElementById('out').textContent`);
  let shown = '';

  const checks: [string, () => Promise<void>][] = [
    ['FIT-start', async () => {
      await waitFor('the page ready', 15_000, () => host.isReady(ID));
      if (!(await js<boolean>(`typeof eveCyno.fit === 'object'`))) throw new Error('the granted fixture has no eveCyno.fit');
      if (linux) { await sleep(500); if (enginePids().length !== 0) throw new Error(`an engine process exists before the first call (${enginePids().join(',')})`); }
      else { await sleep(500); const pre = winChildren('engine'); if (pre.length !== 0) throw new Error(`an engine process exists before the first call (${pre.join(',')})`); }
      await click('#eft');
      await typeText(EFT);
      const typed = await js<string>(`document.getElementById('eft').value`);
      if (typed !== EFT) throw new Error(`the textarea holds ${JSON.stringify(typed.slice(0, 80))}, not the typed text`);
      await click('#go');
      await waitFor('the numbers', 30_000, async () => { const t = await outText(); if (t.startsWith('error')) throw new Error(t); return t.startsWith('name='); });
      shown = await outText();
      if (linux) { const n = enginePids().length; if (n !== 1) throw new Error(`${n} engine processes after the first call (want 1)`); }
      else { const w = winChildren('engine'); if (w.length !== 1) throw new Error(`${w.length} engine processes after the first call (want 1)`); }
    }],
    ['FIT-numbers', async () => {
      const direct = await js<string>(`window.__fitLine(document.getElementById('eft').value)`);
      if (shown !== direct) throw new Error(`page ${JSON.stringify(shown)} != direct ${JSON.stringify(direct)}`);
      if (!shown.startsWith('name=FIT-test ')) throw new Error(`name: ${shown}`);
      const num = (k: string): number => Number(new RegExp(`${k}=([\\d.]+)`).exec(shown)?.[1] ?? NaN);
      if (!(num('dps') > 0) || !(num('ehp') > 0)) throw new Error(`no dps or ehp: ${shown}`);
      if (!/cpu=[\d.]+\/[\d.]+ pg=[\d.]+\/[\d.]+ violations=\d+ sde=\S+$/.test(shown)) throw new Error(`shape: ${shown}`);
      console.log(`INFO ${shown}`);
      if (linux) {
        for (let i = 0; i < 5; i++) await js<string>(`window.__fitLine(document.getElementById('eft').value)`);
        const pids = enginePids();
        if (pids.length === 1) console.log(`INFO fit engine RSS ${rssMiB(pids[0])} MiB`);
      }
    }],
    ['FIT-isolation', async () => {
      const kids = (sub: string): number[] => (linux ? (sub === 'engine' ? enginePids() : childrenOf(sub)) : winChildren(sub));
      const pids = kids('engine');
      if (pids.length !== 1) throw new Error(`${pids.length} engine processes to kill (want 1)`);
      const serve = kids('serve');
      if (serve.length !== 1) throw new Error(`${serve.length} cynod serve processes (want 1)`);
      if (linux) process.kill(pids[0], 'SIGKILL');
      else execFileSync('taskkill', ['/F', '/PID', String(pids[0])], { encoding: 'utf8', windowsHide: true });
      await waitFor('the engine to be gone', 5000, () => !kids('engine').includes(pids[0]));
      const first = await js<string>(`window.__fitCode(document.getElementById('eft').value)`);
      if (first !== 'ok' && first !== 'unavailable') throw new Error(`the call after the kill gave ${first} (want ok or unavailable)`);
      if (first === 'unavailable') await sleep(1500);
      const second = await js<string>(`window.__fitCode(document.getElementById('eft').value)`);
      if (second !== 'ok') throw new Error(`the call after that gave ${second} (want ok)`);
      const now = kids('engine');
      if (now.length !== 1 || now[0] === pids[0]) throw new Error(`no new engine process (${now.join(',')})`);
      // The real cynod serve still answers: the same process (Cynod restarts a dead sidecar by itself), and any reply of the vault service
      // (an answer or its own coded error). `sidecar_down` means the sidecar is gone and is never accepted.
      const serveNow = kids('serve');
      if (serveNow.length !== 1 || serveNow[0] !== serve[0]) throw new Error(`cynod serve pid ${serve[0]} became ${serveNow.join(',') || 'none'}`);
      const vault = await cynod.call('vault.list').then(() => 'resolved', (e: { code?: string }) => e.code ?? 'error');
      if (vault === 'sidecar_down' || vault === 'unavailable' || vault === 'error' || vault === 'timeout') throw new Error(`vault.list gave ${vault}`);
      console.log(`INFO first call after the kill: ${first}; vault.list: ${vault}`);
    }],
    ['FIT-absent', async () => {
      const dir = copyPlugin(sharedPlugin(SURFACE), SURFACE);
      if ((await host.open(dir, bounds)) === null) throw new Error('the surface fixture did not load');
      await waitFor('the surface page ready', 15_000, () => host.isReady(SURFACE));
      const t = await host.evalIn(SURFACE, `typeof eveCyno.fit`);
      if (t !== 'undefined') throw new Error(`eveCyno.fit is ${String(t)} for a plugin without the grant`);
    }],
    ['FIT-job-lifecycle', async () => {
      const r = await fitJson(`(async () => {
        const p = await eveCyno.fit.parse({ text: ${JSON.stringify(EFT)} });
        const fit = p.fits[0].fit;
        const hulls = [585, 598, 593, 591];
        const j = await eveCyno.fit.jobStart({ spec: { kind: 'convert', fits: [{ ref: 'a', fit }], hulls, skills: { kind: 'allV' }, policy: ${POLICY} } });
        let st = await eveCyno.fit.jobStatus({ jobId: j.jobId });
        const first = st.state;
        for (let i = 0; i < 300 && st.state !== 'done'; i++) { await new Promise(r => setTimeout(r, 100)); st = await eveCyno.fit.jobStatus({ jobId: j.jobId }); }
        const p1 = await eveCyno.fit.jobPage({ jobId: j.jobId, limit: 2 });
        const p1b = await eveCyno.fit.jobPage({ jobId: j.jobId, limit: 2 });
        const unreadBefore = (await eveCyno.fit.jobStatus({ jobId: j.jobId })).unread;
        const p2 = await eveCyno.fit.jobPage({ jobId: j.jobId, cursor: p1b.cursor, limit: 2 });
        const unreadMid = (await eveCyno.fit.jobStatus({ jobId: j.jobId })).unread;
        const p3 = await eveCyno.fit.jobPage({ jobId: j.jobId, cursor: p2.cursor, limit: 0 });
        const end = await eveCyno.fit.jobStatus({ jobId: j.jobId });
        let stale = 'accepted';
        try { await eveCyno.fit.jobPage({ jobId: j.jobId, cursor: p1.cursor, limit: 2 }); } catch (e) { stale = String(e && e.code); }
        return { jobId: j.jobId, pairs: j.pairs, estimateMs: j.estimateMs, first, st, same: JSON.stringify(p1.results) === JSON.stringify(p1b.results),
          n1: p1.results.length, n2: p2.results.length, n3: p3.results.length, unreadBefore, unreadMid, end, stale,
          hulls: [...p1.results, ...p2.results].map(x => x.hullTypeId).sort((a, b) => a - b), refs: p1.results.map(x => x.ref) };
      })()`);
      const bad: string[] = [];
      if (!/^[0-9a-f]{32}$/.test(String(r.jobId)) || r.pairs !== 4 || !((r.estimateMs as number) > 0)) bad.push(`jobStart ${JSON.stringify([r.jobId, r.pairs, r.estimateMs])}`);
      if (r.first !== 'queued' && r.first !== 'running' && r.first !== 'done') bad.push(`first state ${String(r.first)}`);
      const st = r.st as Record<string, unknown>;
      if (st.state !== 'done' || st.total !== 4 || st.done !== 4 || st.unread !== 4) bad.push(`done status ${JSON.stringify(st)}`);
      if (r.n1 !== 2 || r.n2 !== 2 || r.n3 !== 0 || r.same !== true) bad.push(`pages ${String(r.n1)}/${String(r.n2)}/${String(r.n3)}, same-without-cursor ${String(r.same)}`);
      if (r.unreadBefore !== 4 || r.unreadMid !== 2) bad.push(`unread ${String(r.unreadBefore)} then ${String(r.unreadMid)}, want 4 then 2`);
      if ((r.end as Record<string, unknown>).unread !== 0) bad.push(`unread after the last acknowledgement ${JSON.stringify(r.end)}`);
      if (JSON.stringify(r.hulls) !== '[585,591,593,598]' || JSON.stringify(r.refs) !== '["a","a"]') bad.push(`hulls ${JSON.stringify(r.hulls)} refs ${JSON.stringify(r.refs)}`);
      if (r.stale !== 'bad_params') bad.push(`a stale cursor gave ${String(r.stale)}`);
      if (bad.length) throw new Error(bad.join('; '));
      // Cancel: a long job (every hull the search lists) is cancelled while it runs; the state is `cancelled`, then a new job starts at once (one job per plugin).
      const c = await fitJson(`(async () => {
        const p = await eveCyno.fit.parse({ text: ${JSON.stringify(EFT)} });
        const hulls = await ${HULLS}(100);
        const j = await eveCyno.fit.jobStart({ spec: { kind: 'convert', fits: [{ ref: 'a', fit: p.fits[0].fit }], hulls, skills: { kind: 'allV' }, policy: ${POLICY} } });
        let second = 'accepted';
        try { await eveCyno.fit.jobStart({ spec: { kind: 'convert', fits: [{ ref: 'a', fit: p.fits[0].fit }], hulls: [585], skills: { kind: 'allV' }, policy: ${POLICY} } }); } catch (e) { second = String(e && e.code); }
        const cancelled = await eveCyno.fit.jobCancel({ jobId: j.jobId });
        let st = cancelled;
        for (let i = 0; i < 100 && (st.state === 'queued' || st.state === 'running'); i++) { await new Promise(r => setTimeout(r, 100)); st = await eveCyno.fit.jobStatus({ jobId: j.jobId }); }
        const next = await eveCyno.fit.jobStart({ spec: { kind: 'convert', fits: [{ ref: 'a', fit: p.fits[0].fit }], hulls: [585], skills: { kind: 'allV' }, policy: ${POLICY} } });
        let nst = await eveCyno.fit.jobStatus({ jobId: next.jobId });
        for (let i = 0; i < 200 && nst.state !== 'done'; i++) { await new Promise(r => setTimeout(r, 100)); nst = await eveCyno.fit.jobStatus({ jobId: next.jobId }); }
        return { pairs: j.pairs, second, cancelled: cancelled.state, st, nextState: nst.state };
      })()`);
      const cb: string[] = [];
      if (c.pairs !== 100) cb.push(`pairs ${String(c.pairs)}, want 100`);
      if (c.second !== 'rate_limited') cb.push(`a second job while one runs gave ${String(c.second)}, want rate_limited`);
      if ((c.st as Record<string, unknown>).state !== 'cancelled') cb.push(`after jobCancel the job is ${JSON.stringify(c.st)} (first reply ${String(c.cancelled)})`);
      if (c.nextState !== 'done') cb.push(`the job after the cancel ended ${String(c.nextState)}`);
      if (cb.length) throw new Error(cb.join('; '));
    }],
    ['FIT-levels', async () => {
      const r = await fitJson(`(async () => {
        const p = await eveCyno.fit.parse({ text: ${JSON.stringify(EFT)} });
        const fit = p.fits[0].fit;
        const ids = [fit.hullTypeId, ...fit.modules.flatMap(m => [m.typeId, ...(m.chargeTypeId ? [m.chargeTypeId] : [])])];
        const req = await eveCyno.fit.requiredSkills({ typeIds: ids });
        const need = [...new Set(req.items.flatMap(i => i.all.map(a => a[0])))].sort((a, b) => a - b).map(id => [id, 5]);
        const ev = async skills => (await eveCyno.fit.evaluate({ fit, skills })).stats.dps.total;
        const full = await eveCyno.fit.evaluate({ fit, skills: { kind: 'levels', levels: [...need, [2000000000, 3]] } });
        let six = 'accepted';
        try { await eveCyno.fit.evaluate({ fit, skills: { kind: 'levels', levels: [[3300, 6]] } }); } catch (e) { six = String(e && e.code); }
        let dup = 'accepted';
        try { await eveCyno.fit.evaluate({ fit, skills: { kind: 'levels', levels: [[3300, 1], [3300, 2]] } }); } catch (e) { dup = String(e && e.code); }
        let strayLevels = 'accepted';
        try { await eveCyno.fit.evaluate({ fit, skills: { kind: 'allV', levels: [[3300, 1]] } }); } catch (e) { strayLevels = String(e && e.code); }
        return { n: need.length, allV: await ev({ kind: 'allV' }), allZero: await ev({ kind: 'allZero' }), empty: await ev({ kind: 'levels', levels: [] }),
          full: full.stats.dps.total, kind: full.skills, ignored: full.skillsIgnored, six, dup, strayLevels };
      })()`);
      const bad: string[] = [];
      const n = (k: string): number => r[k] as number;
      if (!(n('n') >= 3)) bad.push(`requiredSkills gave ${n('n')} skills`);
      if (r.kind !== 'levels') bad.push(`skills field ${String(r.kind)}`);
      if (!(n('empty') > n('allZero'))) bad.push(`levels [] dps ${n('empty')} not above allZero ${n('allZero')} (a missing skill counts 0, but an absent hull skill counts I; allZero has no such raise)`);
      if (!(n('full') > n('empty'))) bad.push(`required skills at V dps ${n('full')} not above ${n('empty')}`);
      if (!(n('full') <= n('allV') + 1e-9)) bad.push(`levels dps ${n('full')} above allV ${n('allV')}`);
      if (r.ignored !== 1) bad.push(`skillsIgnored ${String(r.ignored)}, want 1`);
      if (r.six !== 'bad_params' || r.dup !== 'bad_params' || r.strayLevels !== 'bad_params') bad.push(`level 6 ${String(r.six)}, duplicate ${String(r.dup)}, levels on allV ${String(r.strayLevels)}; want bad_params`);
      if (bad.length) throw new Error(bad.join('; '));
      console.log(`INFO levels dps: allZero ${n('allZero')}, required-at-V ${n('full')}, allV ${n('allV')}`);
    }],
    ['FIT-solve', async () => {
      const r = await fitJson(`(async () => {
        const p = await eveCyno.fit.parse({ text: ${JSON.stringify(EFT)} });
        const fit = p.fits[0].fit;
        const ids = [fit.hullTypeId, ...fit.modules.flatMap(m => [m.typeId, ...(m.chargeTypeId ? [m.chargeTypeId] : [])])];
        const req = await eveCyno.fit.requiredSkills({ typeIds: ids });
        const levels = [...new Set(req.items.flatMap(i => i.all.map(a => a[0])))].sort((a, b) => a - b).map(id => [id, 5]);
        const policy = ${POLICY};
        const s = await eveCyno.fit.solve({ kind: 'refit', fit, skills: { kind: 'levels', levels: [...levels, [2000000000, 4]] }, policy });
        const info = await eveCyno.fit.info();
        return { s, info: info.engine };
      })()`);
      const s = r.s as Record<string, unknown>;
      const res = s.result as Record<string, unknown> | undefined;
      const base = s.baseline as Record<string, unknown> | undefined;
      const bad: string[] = [];
      if (s.status !== 'ok' && s.status !== 'ok_with_downgrades') bad.push(`status ${String(s.status)}`);
      if (!res || !((res.dps as number) > 0) || !((res.ehp as number) > 0) || res.valid !== true) bad.push(`result ${JSON.stringify(res)}`);
      if (!base || !base.designed || !base.flown || (base.used !== 'flown' && base.used !== 'designed')) bad.push(`baseline ${JSON.stringify(base)}`);
      if (!Array.isArray(s.changes) || !Array.isArray(s.warnings)) bad.push('changes or warnings is not a list');
      if (!((s.evaluations as number) > 0) || s.capped !== false) bad.push(`evaluations ${String(s.evaluations)}, capped ${String(s.capped)}`);
      if (s.skillsIgnored !== 1) bad.push(`skillsIgnored ${String(s.skillsIgnored)}, want 1`);
      if (JSON.stringify(s.engine) !== JSON.stringify(r.info)) bad.push('engine meta differs from info()');
      if (bad.length) throw new Error(bad.join('; '));
      console.log(`INFO solve: ${String(s.status)}, ${String(s.evaluations)} evaluations, dps ${String(res?.dps)}, ehp ${String(res?.ehp)}, ${(s.changes as unknown[]).length} changes`);
    }],
    ['FIT-batch-240', async () => {
      const t0 = Date.now();
      const start = await fitJson(`(async () => {
        const fits = [];
        for (const [i, text] of ${JSON.stringify(REF_FITS)}.entries()) {
          const p = await eveCyno.fit.parse({ text });
          if (p.fits.length !== 1 || p.fits[0].unresolved.length) throw new Error('reference fit ' + (i + 1) + ': ' + JSON.stringify(p.fits[0] && p.fits[0].unresolved));
          fits.push({ ref: 'ref' + (i + 1), fit: p.fits[0].fit });
        }
        const hulls = await ${HULLS}(40);
        const info = await eveCyno.fit.info();
        const j = await eveCyno.fit.jobStart({ spec: { kind: 'convert', fits, hulls, skills: { kind: 'allV' }, policy: ${POLICY} } });
        return { pairs: j.pairs, estimateMs: j.estimateMs, jobId: j.jobId, workers: info.workers, evalMs: info.evalMs, perConvert: info.evaluationsPerSolve.convert };
      })()`).catch((e: Error) => { throw new Error(`jobStart: ${e.message}`); });
      if (start.pairs !== 240) throw new Error(`${String(start.pairs)} pairs, want 240`);
      const started = Date.now();
      const estimate = start.estimateMs as number;
      const guard = Math.min(3 * estimate, 200_000);
      let peak = 0;
      let last: Record<string, unknown> = {};
      for (;;) {
        last = await fitJson(`eveCyno.fit.jobStatus({ jobId: ${JSON.stringify(start.jobId)} })`);
        if (linux) for (const pid of enginePids()) peak = Math.max(peak, rssMiB(pid));
        if (last.state === 'done') break;
        if (last.state !== 'queued' && last.state !== 'running') throw new Error(`the batch ended ${JSON.stringify(last)}`);
        if (Date.now() - started > guard) {
          await js(`eveCyno.fit.jobCancel({ jobId: ${JSON.stringify(start.jobId)} }).then(() => 'ok', () => 'ok')`);
          throw new Error(`the batch did not finish within ${guard} ms (estimate ${estimate} ms, guard 3 x estimate at most 200 s); ${String(last.done)}/240 done`);
        }
        await sleep(500);
      }
      const secs = (Date.now() - started) / 1000;
      const counts = last.counts as Record<string, number>;
      const sum = Object.values(counts).reduce((a, b) => a + b, 0);
      if (last.total !== 240 || last.done !== 240 || sum !== 240) throw new Error(`240 pairs, but ${JSON.stringify(last)}`);
      if (counts.uncertain > 0) console.log(`INFO ${counts.uncertain} uncertain results in the batch`);
      // The first page reads like any other: 50 results, a cursor, then everything acknowledged.
      const page = await fitJson(`(async () => { const a = await eveCyno.fit.jobPage({ jobId: ${JSON.stringify(start.jobId)}, limit: 50 });
        const b = await eveCyno.fit.jobPage({ jobId: ${JSON.stringify(start.jobId)}, cursor: a.cursor, limit: 0 });
        return { n: a.results.length, refs: [...new Set(a.results.map(r => r.ref))], unread: (await eveCyno.fit.jobStatus({ jobId: ${JSON.stringify(start.jobId)} })).unread }; })()`);
      if (page.n !== 50 || page.unread !== 190) throw new Error(`first page ${JSON.stringify(page)}, want 50 results and 190 unread`);
      console.log(`INFO fit batch: 240 pairs in ${secs.toFixed(1)} s (guard ${(guard / 1000).toFixed(0)} s; estimate ${(estimate / 1000).toFixed(1)} s, ratio ${(secs * 1000 / estimate).toFixed(2)}); `
        + `workers ${String(start.workers)}, evalMs ${String(start.evalMs)}, convert evaluations ${String(start.perConvert)} per pair; `
        + `statuses ok ${counts.ok}, ok_with_downgrades ${counts.ok_with_downgrades}, no_candidate ${counts.no_candidate}, uncertain ${counts.uncertain}`);
      console.log(linux ? `INFO fit engine peak RSS ${peak} MiB (sampled every 500 ms during the batch; setup ${((started - t0) / 1000).toFixed(1)} s not counted in the elapsed time)` : 'INFO peak RSS not measured (needs /proc)');
    }],
    // Last: it uninstalls the fixture.
    ['FIT-job-purge-hooks', async () => {
      // The fixture again, as an update of the registered plugin (a new version in a new directory), with these permissions.
      let dir = '';
      const update = async (version: string, permissions: Record<string, unknown>): Promise<void> => {
        dir = copyPlugin(sharedPlugin(ID), ID);
        const f = path.join(dir, 'plugin.json');
        fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>, version, permissions }, null, 2));
        if ((await host.open(dir, bounds)) === null) throw new Error(`the ${version} update did not load`);
        await waitFor(`the ${version} page ready`, 15_000, () => host.isReady(ID) && host.registry.manifestOf(ID)?.version === version);
      };
      const startJob = async (): Promise<string> => {
        const r = await js<string>(`(async () => { try {
          const p = await eveCyno.fit.parse({ text: ${JSON.stringify(EFT)} });
          const j = await eveCyno.fit.jobStart({ spec: { kind: 'convert', fits: [{ ref: 'a', fit: p.fits[0].fit }], hulls: [585, 598], skills: { kind: 'allV' },
            policy: { gates: [], baseline: 'flown', allowT2toT1: true, allowRigChanges: true, from: 'request' } } });
          return j.jobId;
        } catch (e) { return 'error ' + String(e && e.code) + ' ' + String(e && e.message); } })()`);
        if (!/^[0-9a-f]{32}$/.test(r)) throw new Error(`jobStart: ${r}`);
        return r;
      };
      // What the engine itself holds (the host's own call; a dropped job is not even a tombstone).
      const listed = async (jobId: string): Promise<boolean> => {
        const r = await engine.internal('jobsHeld', undefined, { timeoutMs: FIT_HELD_MS }) as { jobs?: { jobId?: string }[] };
        return (r.jobs ?? []).some(j => j.jobId === jobId);
      };
      const dropped = async (what: string, jobId: string): Promise<void> => waitFor(`${what}: the job dropped in the engine`, 10_000, async () => !(await listed(jobId)));
      await update('0.0.2', { characters: 'all', fit: true });
      const j1 = await startJob();
      if (!(await listed(j1))) throw new Error('the engine does not list the job it started');
      await update('0.0.3', { characters: 'all', fit: true });   // the same grant: the page reloads, the job stays
      if (!(await listed(j1))) throw new Error('an update that keeps the grant dropped the job');
      await update('0.0.4', { characters: 'selected', fit: true });   // Characters narrowed: every character to selected ones (none picked)
      await dropped('Characters narrowed', j1);
      const j2 = await startJob();
      await update('0.0.5', { characters: 'selected' });   // `fit` withdrawn, Characters as they were
      await dropped('fit withdrawn', j2);
      if ((await js<string>(`typeof eveCyno.fit`)) !== 'undefined') throw new Error('the update without `fit` still has eveCyno.fit');
      await update('0.0.6', { characters: 'selected', fit: true });
      const jr = await startJob();
      // The plugin reset (plugins.ts resetPlugin) purges the plugin's jobs fire-and-forget: the wipe resolves first, so the engine is polled (waitFor, 10 s).
      const manifest = host.registry.manifestOf(ID);
      if (!manifest) throw new Error('the fixture is not registered before the reset');
      await host.resetStaged(manifest, true);
      await dropped('reset', jr);
      await update('0.0.7', { characters: 'selected', fit: true });   // the reset leaves the plugin stopped (the caller starts it): load it again for the uninstall
      const j3 = await startJob();
      // The uninstall over the host's stores; the window, AI and partition stores of the product shell are not part of this host.
      const uninstaller = new Uninstaller(storeDeps({
        userData: app.getPath('userData'), registry: host.registry, removable: d => d === dir, bundled: () => false, pluginDir: () => dir,
        popouts: { close: () => undefined }, windowState: { setPopout: () => undefined, flush: () => true }, clipboard: host.clipboard, tiles: host.tiles,
        contributions: host.contributions, notifications: host.notifications, prefs: host.prefs, ai: { forgetPlugin: () => undefined }, grants: host.grants,
        describe: () => ({ colorClass: 'c0', icon: 'puzzle' }), issuedKeys: host.issuedKeys, storage: { forget: forgetStorage, dispose: disposeStorage },
        clearPartition: async () => undefined, esi: { forget: id => host.esiForgets.send(id, 'all') }, onState: () => undefined,
      }));
      const end = await uninstaller.run(ID);
      if (end.phase !== 'done') throw new Error(`the uninstall ended ${JSON.stringify(end)}`);
      await dropped('uninstall', j3);
      if (host.grants.get(ID) !== undefined || host.registry.manifestOf(ID) !== undefined) throw new Error('the uninstall left the grant or the registration');
    }],
  ];

  try {
    if ((await host.open(copyPlugin(sharedPlugin(ID), ID), bounds)) === null) return done(false, 'the fit fixture did not load');
    for (const [name, run] of checks) {
      try { await run(); console.log(`PASS ${name}`); }
      catch (e) { await engine.stopAll(); return done(false, `${name}: ${String((e as Error)?.message ?? e)}`); }
    }
  } catch (e) { await engine.stopAll(); return done(false, String((e as Error)?.message ?? e)); }
  await engine.stopAll();
  done(true);
}
