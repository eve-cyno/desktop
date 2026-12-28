// Node-only self-test of the fitting engine against the REAL `cynod engine` binary (no Electron): node dist/selftest-fitproc.js
// Covers: lazy start, one call per method on a Rifter EFT, `engine` meta in every result, kill -9, the memory cap,
// byte-identical results across two processes, a `levels` evaluate (FP-levels-evaluate), a solve (FP-solve), job paging with acknowledgement
// (FP-job-page-ack), an over-cap request refused by the host and an over-long line sent straight to the engine (FP-host-refuses, FP-overlong-line). The binary is cynod/bin/test/cynod (test.sh `ensure_build`); a missing binary FAILS, it never skips.
// Focused build: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 env GOWORK=off go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod
// Check ids: FP-*. Prints `INFO fit engine ready in N ms` for each of three runs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FIT_METHODS, FitEngine, realDeps } from './fitengine';
import type { FitMethod } from './fitengine';
import { selftest } from './selfcheck';

const BIN = path.resolve(__dirname, '../../cynod/bin/test', process.platform === 'win32' ? 'cynod.exe' : 'cynod');
const BUILD = 'systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 env GOWORK=off go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod';
const LINUX = process.platform === 'linux';
const RIFTER = 587;
const RIFTER_EFT = `[Rifter, FP test]

200mm AutoCannon I, Hail S
200mm AutoCannon I, Hail S
200mm AutoCannon I, Hail S
Rocket Launcher I, Scourge Rocket
Rocket Launcher I, Scourge Rocket

1MN Afterburner I
Warp Scrambler I

Damage Control I
Small Armor Repairer I

Small Core Defense Field Extender I
`;

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer in ${ms} ms`)), ms))]);
type Err = { code?: unknown; message?: unknown };
const errText = (e: unknown): string => `${String((e as Err).code)} "${String((e as Err).message)}"`;

/** Pids of running engine processes of BIN that are children of this process (Linux /proc): the command line starts with BIN, then `engine`, and the environment has the marker. */
function engines(): number[] {
  if (!LINUX) return [];
  const out: number[] = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      // only the engines this process spawned: its direct children (another run's engine of the same binary is not ours to count or kill)
      const ppid = Number(/^\d+ \(.*\) \S (\d+) /s.exec(fs.readFileSync(`/proc/${d}/stat`, 'latin1'))?.[1]);
      if (ppid !== process.pid) continue;
      const argv = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0');
      if (argv[0] !== BIN || argv[1] !== 'engine') continue;
      if (!fs.readFileSync(`/proc/${d}/environ`, 'utf8').split('\0').includes('EVECYNO_ENGINE=1')) continue;
      out.push(Number(d));
    } catch { /* gone, or not ours */ }
  }
  return out;
}

/** True when every thread of the process is stopped (state T or t in the stat file of each task under /proc/<pid>/task); false on any read error. */
function threadsStopped(pid: number): boolean {
  try {
    const tasks = fs.readdirSync(`/proc/${pid}/task`);
    if (tasks.length === 0) return false;
    for (const t of tasks) {
      const stat = fs.readFileSync(`/proc/${pid}/task/${t}/stat`, 'latin1');
      const state = stat[stat.lastIndexOf(')') + 2];
      if (state !== 'T' && state !== 't') return false;
    }
    return true;
  } catch { return false; }
}

/** Polls until every thread of the process is stopped; false when `ms` passes first. */
async function waitStopped(pid: number, ms = 5_000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (threadsStopped(pid)) return true;
    if (Date.now() >= end) return false;
    await sleep(1);
  }
}

/** The pid when exactly one engine process runs, else the failure text. */
function oneEngine(): number | string {
  const all = engines();
  return all.length === 1 ? all[0] : `${all.length} engine processes, want 1`;
}

const newEngine = (logs: string[] = []) => new FitEngine(realDeps(BIN, l => logs.push(l)));
const call = (e: FitEngine, method: FitMethod, params: unknown) => withTimeout(e.call(method, params, { pluginId: 'fp.test', timeoutMs: 30_000 }), 35_000, method);

type R = Record<string, unknown>;
/** One call per method on the Rifter; returns the raw results by method. */
async function oneOfEach(e: FitEngine): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  out.info = await withTimeout(e.info('fp.test'), 35_000, 'info');
  out.parse = await call(e, 'parse', { text: RIFTER_EFT });
  const fit = ((out.parse as R).fits as R[])[0]!.fit;
  out.render = await call(e, 'render', { fit, name: 'FP test', format: 'eft' });
  out.hash = await call(e, 'hash', { fit });
  out.searchItems = await call(e, 'searchItems', { query: 'rifter', category: 'ship', limit: 5 });
  out.itemInfo = await call(e, 'itemInfo', { typeIds: [RIFTER, 2_000_000_000] });
  out.evaluate = await call(e, 'evaluate', { fit, skills: { kind: 'allV' } });
  out.validate = await call(e, 'validate', { fit, skills: { kind: 'allV' } });
  out.requiredSkills = await call(e, 'requiredSkills', { typeIds: [RIFTER, 486] });
  out.canUse = await call(e, 'canUse', { skills: { kind: 'levels', levels: [[3329, 1]] }, typeIds: [RIFTER, 486] });
  out.toEsi = await call(e, 'toEsi', { fit, name: 'FP test', description: 'd' });
  out.fromEsi = await call(e, 'fromEsi', { fitting: { fitting_id: 0, ...((out.toEsi as R).body as R) } });
  out.implantSets = await call(e, 'implantSets', {});   // UNRUN until the data pin carries gofa.ImplantSets (the engine answers method_not_found before that)
  out.implantBonuses = await call(e, 'implantBonuses', { implants: [10228] });
  return out;
}

async function main(): Promise<void> {
  const suite = selftest('fitproc');
  const run = async (label: string, fn: () => boolean | string | Promise<boolean | string>) => {
    let r: boolean | string;
    try { r = await fn(); } catch (e) { r = (e instanceof Error ? e.message : String(e)).split('\n')[0] ?? 'threw'; }
    const ok = r === true || r === '';
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${typeof r === 'string' && r ? `: ${r}` : ''}`);
    suite.count(ok);
  };
  const watchdog = setTimeout(() => { console.log('FAIL FP-watchdog: the selftest ran longer than 240 s'); process.exit(1); }, 240_000);
  const live: FitEngine[] = [];
  const made = (e: FitEngine): FitEngine => { live.push(e); return e; };

  await run('FP-binary-exists', () => fs.existsSync(BIN) ? true : `${BIN} is missing; build it with: ${BUILD}`);

  await run('FP-start-no-process-before-the-first-call-then-one-and-the-ready-time', async () => {
    if (!LINUX) return true;
    const before = engines().length;
    if (before !== 0) return `${before} engine processes already running`;
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const e = made(newEngine());
      await sleep(100);
      if (engines().length !== 0) return `run ${i + 1}: a process before the first call`;
      const t0 = Date.now();
      await withTimeout(e.info('fp.test'), 30_000, 'first call');
      times.push(Date.now() - t0);
      const n = engines().length;
      if (n !== 1) return `run ${i + 1}: ${n} engine processes after the first call, want 1`;
      await e.stopAll();
      await sleep(100);
      if (engines().length !== 0) return `run ${i + 1}: a process after stopAll`;
    }
    console.log(`INFO fit engine ready in ${times.join(', ')} ms (3 runs)`);
    return true;
  });

  await run('FP-meta-every-method-returns-the-handshake-engine-meta', async () => {
    const e = made(newEngine());
    const r = await oneOfEach(e);
    const info = r.info as R;
    const meta = info.engine as R;
    const bad: string[] = [];
    if (typeof meta.version !== 'string' || !String(meta.version).startsWith('1+') || typeof meta.sdeVersion !== 'string' || meta.sdeVersion === '' || meta.hashVersion !== 1) bad.push(`info.engine ${JSON.stringify(meta)}`);
    if (info.version !== meta.version || info.sdeVersion !== meta.sdeVersion || info.hashVersion !== meta.hashVersion) bad.push('info top-level fields differ from info.engine');
    for (const m of FIT_METHODS) {
      if (m === 'info' || m === 'solve' || m.startsWith('job')) continue;   // solve and the job calls: FP-solve and FP-job-page-ack compare their meta
      const eng = (r[m] as R | undefined)?.engine;
      if (JSON.stringify(eng) !== JSON.stringify(meta)) bad.push(`${m}: engine ${JSON.stringify(eng)}`);
    }
    await e.stopAll();
    return bad.join('; ');
  });

  await run('FP-methods-the-rifter-fit-gives-sane-structure', async () => {
    const e = made(newEngine());
    const r = await oneOfEach(e);
    const bad: string[] = [];
    const fits = (r.parse as R).fits as R[];
    const fit = fits[0]!.fit as R;
    if (fits.length !== 1 || fit.hullTypeId !== RIFTER || (fits[0]!.unresolved as unknown[]).length !== 0) bad.push(`parse: ${fits.length} fits, hull ${String(fit.hullTypeId)}, unresolved ${JSON.stringify(fits[0]!.unresolved)}`);
    if (!String((r.render as R).text).startsWith('[Rifter, FP test]')) bad.push(`render: ${String((r.render as R).text).slice(0, 40)}`);
    const h = r.hash as R;
    if (!String(h.hash).startsWith('h1:') || h.hashVersion !== 1) bad.push(`hash: ${JSON.stringify(h)}`);
    if (!((r.searchItems as R).items as R[]).some(i => i.typeId === RIFTER)) bad.push('searchItems: no Rifter');
    const ii = r.itemInfo as R;
    if (((ii.items as R[])[0] as R | undefined)?.typeId !== RIFTER || JSON.stringify(ii.unknown) !== '[2000000000]') bad.push(`itemInfo: ${JSON.stringify(ii).slice(0, 120)}`);
    const ev = r.evaluate as R;
    const res = ev.resources as R;
    if (ev.skills !== 'allV' || !Array.isArray(ev.violations) || typeof (res.cpu as R).capacity !== 'number' || (res.cpu as R).capacity === 0) bad.push('evaluate: shape');
    const va = r.validate as R;
    if (JSON.stringify(va.resources) !== JSON.stringify(res) || JSON.stringify(va.violations) !== JSON.stringify(ev.violations)) bad.push('validate differs from evaluate');
    if (((r.toEsi as R).body as R).ship_type_id !== RIFTER) bad.push('toEsi: ship_type_id');
    if (((r.fromEsi as R).fit as R).hullTypeId !== RIFTER) bad.push('fromEsi: hullTypeId');
    await e.stopAll();
    return bad.join('; ');
  });

  await run('FP-determinism-byte-identical-results-across-two-processes', async () => {
    const a = made(newEngine()); const ra = await oneOfEach(a); await a.stopAll();
    const b = made(newEngine()); const rb = await oneOfEach(b); await b.stopAll();
    const bad = Object.keys(ra).filter(k => JSON.stringify(ra[k]) !== JSON.stringify(rb[k]));
    return bad.length === 0 ? true : `differ: ${bad.join()}`;
  });

  await run('FP-bad_params-from-the-engine-reaches-the-caller-with-its-path', async () => {
    const e = made(newEngine());
    const r = await call(e, 'evaluate', { fit: { hullTypeId: 2_000_000_000, modules: [], drones: [], cargo: [], implants: [] }, skills: { kind: 'allV' } }).then(() => 'accepted', (x: unknown) => errText(x));
    await e.stopAll();
    return /^bad_params "fit\.hullTypeId: /.test(r) ? true : r;
  });

  // Skills for the levels checks: every skill the Rifter and its modules need, at V (the engine's own `requiredSkills` closure, not a hand list).
  const levelsFor = async (e: FitEngine, typeIds: number[], level: number): Promise<Array<[number, number]>> => {
    const q = await call(e, 'requiredSkills', { typeIds }) as { items: Array<{ all: Array<[number, number]> }> };
    const ids = new Set<number>();
    for (const it of q.items) for (const [id] of it.all) ids.add(id);
    return [...ids].sort((a, b) => a - b).map(id => [id, level] as [number, number]);
  };
  const rifterFit = async (e: FitEngine): Promise<R> => ((await call(e, 'parse', { text: RIFTER_EFT }) as R).fits as R[])[0]!.fit as R;
  const fitTypeIds = (fit: R): number[] => [RIFTER, ...(fit.modules as R[]).flatMap(m => [m.typeId as number, ...(typeof m.chargeTypeId === 'number' ? [m.chargeTypeId] : [])])];
  const dpsOf = (ev: unknown): number => (((ev as R).stats as R).dps as R).total as number;
  const POLICY = { gates: [], baseline: 'flown', allowT2toT1: true, allowRigChanges: true, from: 'request' };

  await run('FP-levels-evaluate-a-levels-form-sits-between-allZero-and-allV-and-counts-unknown-ids', async () => {
    const e = made(newEngine());
    const fit = await rifterFit(e);
    const need = await levelsFor(e, fitTypeIds(fit), 5);
    if (need.length < 3) return `requiredSkills gave ${need.length} skills for the Rifter fit`;
    const bad: string[] = [];
    const v = await call(e, 'evaluate', { fit, skills: { kind: 'allV' } });
    const z = await call(e, 'evaluate', { fit, skills: { kind: 'allZero' } });
    const empty = await call(e, 'evaluate', { fit, skills: { kind: 'levels', levels: [] } }) as R;
    const full = await call(e, 'evaluate', { fit, skills: { kind: 'levels', levels: need } }) as R;
    const withUnknown = await call(e, 'evaluate', { fit, skills: { kind: 'levels', levels: [...need, [2_000_000_000, 3]] } }) as R;
    if (empty.skills !== 'levels' || full.skills !== 'levels') bad.push(`skills field ${String(empty.skills)}/${String(full.skills)}`);
    // a skill missing from `levels` counts 0, never V; only the hull's (and a subsystem's) own skill that the pilot lacks counts I, like the game, so an empty list is
    // the all-zero pilot plus those: the same list with every required skill at 0 is the all-zero pilot, and the empty list flies better
    const zeroed = await call(e, 'evaluate', { fit, skills: { kind: 'levels', levels: need.map(([id]) => [id, 0] as [number, number]) } }) as R;
    // Resource violations are 'hard' under `levels` and 'soft' (within 5 %) under allZero without implants, so the violations compare without severity.
    const strip = (x: unknown): string => JSON.stringify({ ...(x as R), skills: 0, engine: 0, violations: ((x as R).violations as R[]).map(v => ({ ...v, severity: 0 })) });
    if (!(dpsOf(empty) > dpsOf(z))) bad.push(`levels [] does not count the absent hull skill as I: dps ${dpsOf(empty)} against allZero ${dpsOf(z)}`);
    if (strip(zeroed) !== strip(z)) { const a = zeroed, b = z as R; bad.push(`levels with every required skill at 0 differs from allZero (beyond violation severity) in ${Object.keys(a).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])).join()}`); }
    if (!(dpsOf(full) > dpsOf(empty))) bad.push(`required skills at V gave dps ${dpsOf(full)}, not above ${dpsOf(empty)}`);
    if (!(dpsOf(full) <= dpsOf(v) + 1e-9)) bad.push(`levels dps ${dpsOf(full)} above allV ${dpsOf(v)}`);
    if (empty.skillsIgnored !== 0 || full.skillsIgnored !== 0) bad.push(`skillsIgnored ${String(empty.skillsIgnored)}/${String(full.skillsIgnored)} for known ids`);
    if (withUnknown.skillsIgnored !== 1) bad.push(`skillsIgnored ${String(withUnknown.skillsIgnored)} for one unknown id, want 1`);
    if (dpsOf(withUnknown) !== dpsOf(full)) bad.push('an unknown id changed the numbers');
    // duplicate id, level 6 and 11 implants are the engine's bad_params too (the host rejects them first; the engine must not rely on that)
    const dup = await call(e, 'evaluate', { fit, skills: { kind: 'levels', levels: [[3300, 1], [3300, 2]] } }).then(() => 'accepted', (x: unknown) => errText(x));
    if (!/^bad_params /.test(dup)) bad.push(`duplicate skill id: ${dup}`);
    const six = await call(e, 'evaluate', { fit, skills: { kind: 'levels', levels: [[3300, 6]] } }).then(() => 'accepted', (x: unknown) => errText(x));
    if (!/^bad_params /.test(six)) bad.push(`level 6: ${six}`);
    await e.stopAll();
    return bad.join('; ');
  });

  await run('FP-solve-a-refit-under-levels-returns-a-full-result', async () => {
    const e = made(newEngine());
    const fit = await rifterFit(e);
    const levels = await levelsFor(e, fitTypeIds(fit), 5);
    const bad: string[] = [];
    const s = await call(e, 'solve', { kind: 'refit', fit, skills: { kind: 'levels', levels: [...levels, [2_000_000_000, 4]] }, policy: POLICY }) as R;
    if (s.status !== 'ok' && s.status !== 'ok_with_downgrades') bad.push(`status ${String(s.status)}`);
    const res = s.result as R | undefined;
    const base = s.baseline as R | undefined;
    if (!res || !(res.dps as number > 0) || !(res.ehp as number > 0) || res.valid !== true) bad.push(`result ${JSON.stringify(res)}`);
    if (!base || (base.used !== 'flown' && base.used !== 'designed') || !base.designed || !base.flown) bad.push(`baseline ${JSON.stringify(base)}`);
    if (!Array.isArray(s.changes) || !Array.isArray(s.warnings)) bad.push('changes or warnings is not a list');
    if (!((s.evaluations as number) > 0) || s.capped !== false) bad.push(`evaluations ${String(s.evaluations)}, capped ${String(s.capped)}`);
    if (s.skillsIgnored !== 1) bad.push(`skillsIgnored ${String(s.skillsIgnored)}, want 1`);
    if (JSON.stringify(s.policy) !== JSON.stringify(POLICY)) bad.push(`policy ${JSON.stringify(s.policy)}`);
    if (JSON.stringify(s.engine) !== JSON.stringify((await withTimeout(e.info('fp.test'), 35_000, 'info') as unknown as R).engine)) bad.push('engine meta differs from info');
    const again = await call(e, 'solve', { kind: 'refit', fit, skills: { kind: 'levels', levels: [...levels, [2_000_000_000, 4]] }, policy: POLICY });
    if (JSON.stringify(again) !== JSON.stringify(s)) bad.push('a second identical solve differs');
    // a convert to another hull, allV
    const c = await call(e, 'solve', { kind: 'convert', fit, skills: { kind: 'allV' }, policy: POLICY, target: { hullTypeId: 585 } }) as R;
    if (!['ok', 'ok_with_downgrades', 'no_candidate', 'uncertain'].includes(c.status as string) || (c.fit && (c.fit as R).hullTypeId !== 585)) bad.push(`convert: status ${String(c.status)}, hull ${String((c.fit as R | undefined)?.hullTypeId)}`);
    await e.stopAll();
    return bad.join('; ');
  });

  await run('FP-job-page-ack-a-page-leaves-only-when-the-next-call-names-its-cursor', async () => {
    const e = made(newEngine());
    const fit = await rifterFit(e);
    const hulls = [585, 598, 593, 591];
    const bad: string[] = [];
    const j = await call(e, 'jobStart', { spec: { kind: 'convert', fits: [{ ref: 'a', fit }], hulls, skills: { kind: 'allV' }, policy: POLICY } }) as R;
    if (!/^[0-9a-f]{32}$/.test(String(j.jobId)) || j.pairs !== hulls.length || !((j.estimateMs as number) > 0)) return `jobStart ${JSON.stringify(j)}`;
    const jobId = j.jobId as string;
    if (JSON.stringify(j.engine) !== JSON.stringify((await withTimeout(e.info('fp.test'), 35_000, 'info') as unknown as R).engine)) bad.push('jobStart engine meta differs from info');
    let st = await call(e, 'jobStatus', { jobId }) as R;
    for (let i = 0; i < 300 && st.state !== 'done'; i++) { await sleep(100); st = await call(e, 'jobStatus', { jobId }) as R; }
    if (st.state !== 'done' || st.done !== hulls.length || st.unread !== hulls.length) return `status ${JSON.stringify(st)}`;
    const p1 = await call(e, 'jobPage', { jobId, limit: 2 }) as { results: R[]; cursor: string };
    const p1b = await call(e, 'jobPage', { jobId, limit: 2 }) as { results: R[]; cursor: string };
    if (p1.results.length !== 2 || typeof p1.cursor !== 'string' || p1.cursor === '') bad.push(`page 1: ${p1.results.length} results, cursor ${JSON.stringify(p1.cursor)}`);
    // no cursor = the first unacknowledged result: the same two again, nothing was lost
    if (JSON.stringify(p1b.results) !== JSON.stringify(p1.results)) bad.push('a second page with no cursor gave other results');
    if (((await call(e, 'jobStatus', { jobId }) as R).unread) !== hulls.length) bad.push('unread fell before an acknowledgement');
    const p2 = await call(e, 'jobPage', { jobId, cursor: p1b.cursor, limit: 2 }) as { results: R[]; cursor: string };
    if (p2.results.length !== 2) bad.push(`page 2: ${p2.results.length} results, want 2`);
    const seen = [...p1.results, ...p2.results].map(r => r.hullTypeId as number).sort((a, b) => a - b);
    if (JSON.stringify(seen) !== JSON.stringify([...hulls].sort((a, b) => a - b))) bad.push(`hulls paged ${seen.join()}`);
    if (p1.results.some(r => r.ref !== 'a')) bad.push('a result lost its ref');
    const unread2 = (await call(e, 'jobStatus', { jobId }) as R).unread;
    if (unread2 !== 2) bad.push(`unread ${String(unread2)} after the first page was acknowledged, want 2`);
    // limit 0 only acknowledges
    const p3 = await call(e, 'jobPage', { jobId, cursor: p2.cursor, limit: 0 }) as { results: R[]; cursor: string };
    if (p3.results.length !== 0) bad.push(`limit 0 returned ${p3.results.length} results`);
    const end = await call(e, 'jobStatus', { jobId }) as R;
    if (end.unread !== 0 || end.state !== 'done') bad.push(`after the last acknowledgement: ${JSON.stringify(end)}`);
    // the first page's cursor is behind the acknowledged position now (stale), and a made-up one never matched
    for (const cursor of [p1.cursor, 'x.not.a.cursor']) {
      const r = await call(e, 'jobPage', { jobId, cursor, limit: 2 }).then(() => 'accepted', (x: unknown) => errText(x));
      if (!/^bad_params /.test(r)) bad.push(`cursor ${cursor}: ${r}`);
    }
    const nf = await call(e, 'jobStatus', { jobId: '0'.repeat(32) }).then(() => 'accepted', (x: unknown) => errText(x));
    if (!/^not_found /.test(nf)) bad.push(`unknown job: ${nf}`);
    await e.stopAll();
    return bad.join('; ');
  });

  await run('FP-kill-kill-9-fails-the-waiting-call-and-the-next-call-restarts', async () => {
    if (!LINUX) return true;
    const e = made(newEngine());
    await withTimeout(e.info('fp.test'), 30_000, 'start');
    const pid = oneEngine();
    if (typeof pid === 'string') return pid;
    process.kill(pid, 'SIGKILL');
    await sleep(500);
    if (engines().includes(pid)) return 'the process survived SIGKILL';
    const first = await call(e, 'hash', { fit: { hullTypeId: RIFTER, modules: [], drones: [], cargo: [], implants: [] } }).then(() => 'ok', (x: unknown) => errText(x));
    const second = first === 'ok' ? 'ok' : await call(e, 'hash', { fit: { hullTypeId: RIFTER, modules: [], drones: [], cargo: [], implants: [] } }).then(() => 'ok', (x: unknown) => errText(x));
    const after = engines();
    await e.stopAll();
    // the first exit is delay 0: the call after it starts a new process at once
    return second === 'ok' && after.length === 1 && after[0] !== pid && (first === 'ok' || first.startsWith('unavailable')) ? true : `first ${first}, second ${second}, processes ${after.join()} (killed ${pid})`;
  });

  await run('FP-kill-an-in-flight-call-gets-unavailable', async () => {
    if (!LINUX) return true;
    // kill(2) only queues SIGSTOP: the group stop completes a median 0.37 ms later (p99 1.5 ms, max 4.3 ms), while a warm
    // searchItems answer takes 0.24-0.40 ms. Without waiting for every thread to stop, 11 of 100 calls were answered.
    // With the wait each round is deterministic; the extra rounds only guard the test's own wait, they do not test FitEngine further.
    for (let round = 1; round <= 3; round++) {
      const e = made(newEngine());     // a fresh FitEngine per round: a reused one refuses calls in backoff after its second exit (FIT_RESTART_MS[1] = 1 s), not only after the 5-exit give-up
      await withTimeout(e.info('fp.test'), 30_000, 'start');
      const pid = oneEngine();
      if (typeof pid === 'string') return `round ${round}: ${pid}`;
      process.kill(pid, 'SIGSTOP');
      if (!await waitStopped(pid)) { process.kill(pid, 'SIGKILL'); await e.stopAll(); return `round ${round}: the engine did not stop within 5 s`; }
      const p = call(e, 'searchItems', { limit: 5 }).then(() => 'ok', (x: unknown) => errText(x));
      await sleep(50);
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
      const r = await p;
      await e.stopAll();
      if (r !== 'unavailable "the fitting engine stopped; the next call starts it again"') return `round ${round}: ${r}`;
    }
    return true;
  });

  // On Windows the engine also runs under its Job object; the Job limit keeps a fixed margin above the cap (jobLimitBytes in
  // cynod/internal/engine/memcap.go), so the watchdog's exit 3 comes first. The env is the production one (realDeps: SystemRoot
  // on Windows); stdout and stderr are drained so a crash dump cannot block on a full pipe, and stderr's tail explains a failure.
  await run('FP-memcap-a-16-MiB-cap-ends-the-engine-with-exit-3', async () => {
    if (!fs.existsSync(BIN)) return `${BIN} is missing`;
    const env: Record<string, string> = { EVECYNO_ENGINE: '1' };
    if (process.platform === 'win32' && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    const child = spawn(BIN, ['engine', '--mem-cap-mb=16'], { stdio: ['pipe', 'pipe', 'pipe'], env });
    let stderr = '';
    child.stdout.resume();
    child.stderr.on('data', (b: Buffer) => { stderr = (stderr + b.toString('utf8')).slice(-600); });
    const code = await withTimeout(new Promise<number | null>(res => { child.on('close', c => res(c)); child.on('error', () => res(-1)); }), 30_000, 'exit').catch((e: Error) => { child.kill('SIGKILL'); return e.message; });
    return code === 3 ? true : `exit ${String(code)}, want 3; stderr tail: ${JSON.stringify(stderr.slice(-300))}`;
  });

  // Host route: 1 MiB of U+0001 is a 6 MiB request line in JSON. FitEngine.call refuses it `too_large` before writing, so the same
  // process (same pid, same generation) answers the next call. Before, the line reached the engine and stopped it.
  await run('FP-host-refuses-an-over-cap-request-and-the-engine-generation-stays', async () => {
    const e = made(newEngine());
    await withTimeout(e.info('fp.test'), 30_000, 'start');
    const gen = e.generation();
    const pids = engines();
    const r = await call(e, 'parse', { text: '\u0001'.repeat(1024 * 1024) }).then(() => 'accepted', (x: unknown) => errText(x));
    const next = await call(e, 'hash', { fit: { hullTypeId: RIFTER, modules: [], drones: [], cargo: [], implants: [] } }).then(() => 'ok', (x: unknown) => errText(x));
    const after = engines();
    const genAfter = e.generation();
    await e.stopAll();
    const bad: string[] = [];
    if (r !== 'too_large "params: the request is larger than the fitting engine takes"') bad.push(`over-cap parse: ${r}`);
    if (next !== 'ok') bad.push(`the call after it: ${next}`);
    if (gen === undefined || genAfter !== gen) bad.push(`generation ${String(gen)} then ${String(genAfter)}`);
    if (LINUX && (pids.length !== 1 || after.join() !== pids.join())) bad.push(`engine pids ${pids.join()} then ${after.join()}`);
    return bad.join('; ');
  });

  // A request line over the engine's 4 MiB read cap gets `too_large` under its id and the same process answers the next request.
  // Before, the line ended the engine's serve loop: every call in flight and every job of every plugin went with it. The host never sends such a
  // line (FitEngine.call refuses it first), so the binary is driven directly here.
  await run('FP-overlong-line-gets-too_large-and-the-same-process-serves-on', async () => {
    if (!fs.existsSync(BIN)) return `${BIN} is missing`;
    const env: Record<string, string> = { EVECYNO_ENGINE: '1' };
    if (process.platform === 'win32' && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    const child = spawn(BIN, ['engine', '--mem-cap-mb=1024'], { stdio: ['pipe', 'pipe', 'pipe'], env });
    child.stderr.resume();
    child.stdin.on('error', () => undefined);
    const exited = new Promise<number | null>(res => { child.on('close', c => res(c)); child.on('error', () => res(-1)); });
    let buf = '';
    const waiters: Array<(line: R) => void> = [];
    const queue: R[] = [];
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      buf += c;
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const line = JSON.parse(buf.slice(0, nl)) as R;
        buf = buf.slice(nl + 1);
        const w = waiters.shift();
        if (w) w(line); else queue.push(line);
      }
    });
    const nextLine = (what: string): Promise<R> => withTimeout(new Promise<R>(res => { const q = queue.shift(); if (q) res(q); else waiters.push(res); }), 30_000, what);
    try {
      const ready = await nextLine('engine.ready');
      if (ready.event !== 'engine.ready') return `first line ${JSON.stringify(ready).slice(0, 120)}`;
      child.stdin.write(`{"id":1,"method":"parse","params":{"text":"${'a'.repeat(5 * 1024 * 1024)}"}}\n`);
      const r1 = await nextLine('the answer to the over-long line');
      const e1 = r1.error as R | undefined;
      if (r1.id !== 1 || e1?.code !== 'too_large') return `over-long line answered ${JSON.stringify(r1).slice(0, 160)}`;
      child.stdin.write('{"id":2,"method":"info"}\n');
      const r2 = await nextLine('the info after it');
      if (r2.id !== 2 || r2.error !== undefined || typeof (r2.result as R | undefined)?.version !== 'string') return `info after the over-long line: ${JSON.stringify(r2).slice(0, 160)}`;
      child.stdin.end();
      const code = await withTimeout(exited, 10_000, 'exit after stdin closed');
      return code === 0 ? true : `exit ${String(code)} after stdin closed, want 0`;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  await run('FP-stopAll-leaves-no-process', async () => {
    if (!LINUX) return true;
    const e = made(newEngine());
    await withTimeout(e.info('fp.test'), 30_000, 'start');
    await e.stopAll();
    await sleep(200);
    return engines().length === 0 ? true : `${engines().length} engine processes after stopAll`;
  });

  clearTimeout(watchdog);
  for (const e of live) await e.stopAll().catch(() => undefined);
  suite.end();
  process.exit();
}
void main();
