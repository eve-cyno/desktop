// --test=stack-margin: how much stack the at-cap manifest shapes (manifest-shapes.ts) leave, in the Electron main thread (where the
// loader parses a manifest) and in a worker_threads Worker started with the validator's options (validator.ts compiles and calls a
// contributed schema there). Windows has less stack than Linux, so the packaged test builds of both run this mode.
//  - baseline: the deepest `pad` (a fixed probe function) recurses before V8 throws a RangeError;
//  - pass: the deepest padding of that same function under which every step of a shape still works: parseManifest, newPluginAjv().compile
//    and the call, which must give the result it gives with no padding.
// Prints `STACK_MARGIN thread=<main|worker> shape=<name> baseline=<n> pass=<n> ratio=<r>` per shape, and TEST_PASS when every ratio is
// at least MIN_RATIO. Main-thread trials run warm (one process); each worker trial runs in a fresh Worker, so the worker numbers are cold.
// A control shape (padding of 60 % of the baseline as its work) must come out below MIN_RATIO: the measurement can fail.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { newPluginAjv, parseManifest } from './manifest';
import { base, stackShapes, stackValue, svc } from './manifest-shapes';
import { WORKER_OPTIONS } from './validator';

export const MIN_RATIO = 0.5;
const CONTROL = 'control';
const CONTROL_SHARE = 0.6;
const MARK = 'evecynoStackMargin';

// The fixed probe: d frames of itself, then `work`. Baseline and padding are the same function, so their frames are the same size.
function pad(d: number, work: (() => void) | null): number {
  if (d > 0) return pad(d - 1, work) + 1;
  if (work) work();
  return 0;
}

// want: the shape's call result with no padding, taken once in the main thread (a worker computing it first would warm its ajv).
type Trial = { shape: string | null; d: number; controlDepth: number; want: boolean | null };
// What a shape does at the bottom of the padding. A shape's call must give `want` (its result with no padding): an ajv that swallowed the
// RangeError and answered differently does not count as working.
function workFor(t: Trial): (() => void) | null {
  if (t.shape === null) return null;
  if (t.shape === CONTROL) return () => { pad(t.controlDepth, null); };
  const s = stackShapes[t.shape]();
  const m = base(svc(s)), value = stackValue();
  return () => {
    parseManifest(m);
    const got = newPluginAjv().compile(s)(value);
    if (got !== t.want) throw new Error(`call gave ${got}, ${t.want} without padding`);
  };
}
function fits(t: Trial): boolean {
  try { pad(t.d, workFor(t)); return true; } catch { return false; }
}

// ---- worker side: one trial per fresh Worker ------------------------------------------------------------------------------------------
if (!isMainThread && (workerData as Record<string, unknown> | null)?.[MARK]) {
  parentPort!.postMessage(fits((workerData as { trial: Trial }).trial));
}

// The largest d in [0, cap] with ok(d), for an ok that holds up to some depth and fails beyond it; -1 when ok(0) fails.
async function deepest(ok: (d: number) => Promise<boolean>, cap: number): Promise<number> {
  if (!(await ok(0))) return -1;
  let lo = 0, hi = 1024;
  while (hi < cap && await ok(hi)) { lo = hi; hi *= 2; }
  if (hi >= cap) { if (await ok(cap)) return cap; hi = cap; }
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (await ok(mid)) lo = mid; else hi = mid; }
  return lo;
}
const CAP = 1 << 22;

const inWorker = (trial: Trial) => new Promise<boolean>(resolve => {
  const w = new Worker(__filename, { ...WORKER_OPTIONS, workerData: { [MARK]: true, trial } });
  w.once('message', m => { resolve(m === true); void w.terminate(); });
  w.once('error', () => resolve(false));
  w.once('exit', () => resolve(false));
});
const inMain = async (trial: Trial) => fits(trial);

type Line = { thread: 'main' | 'worker'; shape: string; baseline: number; pass: number; ratio: number };
// Main thread: one process, so JIT tiering changes the probe's frame size while the first stack overflows happen (observed: the first
// round's control came out at 0.65 instead of 0.4). Baseline and control are measured in rounds until two rounds agree; after the shapes
// the baseline is measured again and must not have moved by more than 2 %. Worker: every trial is a fresh Worker, one round is enough.
async function measure(thread: 'main' | 'worker', unstable: string[]): Promise<Line[]> {
  const run = thread === 'main' ? inMain : inWorker;
  const want = Object.fromEntries(Object.keys(stackShapes).map(s => [s, newPluginAjv().compile(stackShapes[s]())(stackValue())]));
  const round = async () => {
    const baseline = await deepest(d => run({ shape: null, d, controlDepth: 0, want: null }), CAP);
    const controlDepth = Math.floor(baseline * CONTROL_SHARE);
    return { baseline, controlDepth, control: await deepest(d => run({ shape: CONTROL, d, controlDepth, want: null }), Math.max(baseline, 0)) };
  };
  let r = await round();
  for (let i = 0, prev = { baseline: -1, controlDepth: 0, control: -1 }; thread === 'main' && i < 8 && (r.baseline !== prev.baseline || r.control !== prev.control); i++) { prev = r; r = await round(); }
  const out: Line[] = [];
  const line = (shape: string, pass: number): Line => ({ thread, shape, baseline: r.baseline, pass, ratio: r.baseline > 0 ? Math.max(pass, 0) / r.baseline : 0 });
  for (const shape of Object.keys(stackShapes)) out.push(line(shape, await deepest(d => run({ shape, d, controlDepth: 0, want: want[shape] }), Math.max(r.baseline, 0))));
  out.push(line(CONTROL, r.control));
  if (thread === 'main') {
    const again = await deepest(d => run({ shape: null, d, controlDepth: 0, want: null }), CAP);
    if (Math.abs(again - r.baseline) > r.baseline * 0.02) unstable.push(`main: the baseline moved from ${r.baseline} to ${again} during the measurement`);
  }
  return out;
}

export async function runStackMarginTest(): Promise<void> {
  const { done } = await import('./testmodes'); // lazy: the worker side of this file must not load Electron
  setTimeout(() => done(false, 'timeout'), 240_000);
  const findings: string[] = [];
  try {
    for (const thread of ['main', 'worker'] as const) {
      for (const l of await measure(thread, findings)) {
        console.log(`${l.shape === CONTROL ? 'STACK_MARGIN_CONTROL' : 'STACK_MARGIN'} thread=${l.thread} shape=${l.shape} baseline=${l.baseline} pass=${l.pass} ratio=${l.ratio.toFixed(3)}`);
        if (l.baseline <= 0) findings.push(`${l.thread}: no baseline (${l.baseline})`);
        else if (l.shape === CONTROL) { if (l.ratio >= MIN_RATIO) findings.push(`${l.thread}: the control (work = ${CONTROL_SHARE * 100} % of the baseline) came out at ratio ${l.ratio.toFixed(3)}: the measurement cannot fail`); }
        else if (l.ratio < MIN_RATIO) findings.push(`${l.thread}/${l.shape}: ratio ${l.ratio.toFixed(3)} < ${MIN_RATIO} (pass ${l.pass} of baseline ${l.baseline})`);
      }
    }
  } catch (e) { findings.push(`threw ${(e as Error).message}`); }
  done(findings.length === 0, findings.join(' | '));
}
