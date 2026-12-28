// The oracle: the same request lines go to the product `cynod engine` and to the WASM module through the client,
// and the answer lines are compared byte for byte after the named masks (test/oracle-lib.mjs MASKS). Two runs per side, each side's two runs
// equal, then native against WASM. Any difference fails; none is tolerated, and a difference is fixed at its source.
// It fails, never skips, when the native binary, the WASM build or a pinned input file is missing.
//   node --test packages/dogma-wasm/test/oracle.test.mjs   (needs bin/product/cynod, or DOGMA_ORACLE_CYNOD, and build/dist from scripts/build.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gen, loadInputs } from './requests.mjs';
import { startNative, startWasm } from './oracle-sides.mjs';
import { maskLine, maskReady, classify } from './oracle-lib.mjs';

const T0 = Date.now();
const progress = (m) => { if (process.env.DOGMA_ORACLE_PROGRESS) console.error(`[oracle ${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`); };
const clip = (s) => (s.length > 400 ? `${s.slice(0, 400)}...(${s.length} chars)` : s);
const lineOf = (id, method, params) => `{"id":${id},"method":${JSON.stringify(method)}${params === undefined ? '}' : `,"params":${JSON.stringify(params)}}`}`;

/** Run 1 of the native side drives the generator and records the steps; its answers are the first native answer set. */
async function nativeGenerate(inputs) {
  const native = await startNative();
  const steps = [];
  const answers = [];
  let n = 0; let rawN = 9_100_000;
  let counts;
  try {
    const call = async (method, params, cat) => {
      const id = ++n;
      const line = lineOf(id, method, params);
      const ans = await native.ask(line);
      steps.push({ kind: 'api', method, params, id, line, cat });
      answers.push(ans);
      const msg = JSON.parse(ans);
      return 'result' in msg ? msg.result : undefined;
    };
    const raw = async (line, cat) => {
      const ans = await native.ask(line);
      steps.push({ kind: 'raw', method: 'raw', id: ++rawN, line, cat });
      answers.push(ans);
      return undefined;
    };
    counts = await gen(inputs, call, raw);
  } finally { await native.close(); }
  return { ready: native.ready, steps, answers, counts };
}

async function nativeReplay(steps) {
  const native = await startNative();
  const answers = [];
  try { for (const s of steps) answers.push(await native.ask(s.line)); progress('native replay done'); } finally { await native.close(); }
  return { ready: native.ready, answers };
}

async function wasmRun(steps) {
  const w = await startWasm();
  const answers = []; const mems = [];
  try {
    for (const [i, s] of steps.entries()) {
      if (i % 50 === 0) progress(`wasm step ${i}/${steps.length} (${s.method})`);
      if (s.kind === 'raw') {
        const r = await w.inject(s.id, s.line);
        answers.push(r.line);
        mems.push(r.memBytes);
        continue;
      }
      try { await w.client[s.method](...(s.params === undefined ? [] : [s.params])); } catch { /* error answers are compared as lines below */ }
      assert.equal(w.posted.get(s.id), s.line, `the client posted another line than the native side got for step ${s.id} (${s.method})`);
      const a = w.answers.get(s.id);
      assert.ok(a, `no answer line for step ${s.id} (${s.method})`);
      answers.push(a.line);
      mems.push(a.memBytes);
    }
  } finally { w.close(); }
  return { ready: w.rec.ready, rec: w.rec, answers, mems, manifest: w.manifest };
}

const view = (steps, answers) => answers.map((a, i) => maskLine(steps[i].method, a));
function firstDifferences(steps, aa, bb, label) {
  const out = [];
  for (let i = 0; i < steps.length; i++) if (aa[i] !== bb[i]) out.push(`${label} step ${i} ${steps[i].method}\n  request: ${clip(steps[i].line)}\n  A: ${clip(aa[i])}\n  B: ${clip(bb[i])}`);
  return out;
}

test('oracle: native cynod engine and WASM agree line for line', { timeout: 1_800_000 }, async (t) => {
  const t0 = Date.now();
  const inputs = loadInputs();
  const n1 = await nativeGenerate(inputs);
  progress(`native generate done: ${n1.steps.length} requests`);
  const { steps } = n1;
  // Coverage is pinned: an `if (ships?.cursor)` or `if (esi)` in requests.mjs must not shrink it silently.
  assert.deepEqual(n1.counts, { catalogue: 69, corpus: 216, engineFits: 161, profiles: 102, solve: 96, convert: 13, errors: 36 }, 'the request counts moved: coverage changed');
  // The second native run and both WASM runs go side by side (each WASM run is one Worker thread; a run alone takes minutes).
  const [n2, w1, w2] = await Promise.all([nativeReplay(steps), wasmRun(steps), wasmRun(steps)]);
  progress('native replay and both wasm runs done');

  const nv1 = view(steps, n1.answers); const nv2 = view(steps, n2.answers);
  const wv1 = view(steps, w1.answers); const wv2 = view(steps, w2.answers);
  assert.deepEqual(firstDifferences(steps, nv1, nv2, 'native run 1 vs 2'), [], 'native is not deterministic across two runs');
  assert.deepEqual(firstDifferences(steps, wv1, wv2, 'wasm run 1 vs 2'), [], 'wasm is not deterministic across two runs');
  assert.equal(maskReady(n1.ready), maskReady(n2.ready));
  assert.equal(maskReady(w1.ready), maskReady(w2.ready));
  assert.equal(maskReady(n1.ready), maskReady(w1.ready), 'engine.ready differs after the masks');

  const classes = { 'byte-equal': 0, 'value-equal': 0, different: 0 };
  let maxUlp = 0;
  const diffs = [];
  for (let i = 0; i < steps.length; i++) {
    const c = classify(nv1[i], wv1[i]);
    classes[c.cls]++;
    maxUlp = Math.max(maxUlp, c.maxUlp);
    if (c.cls !== 'byte-equal') diffs.push(`${c.cls} (max ulp ${c.maxUlp}) step ${i} ${steps[i].method}\n  request: ${clip(steps[i].line)}\n  native: ${clip(nv1[i])}\n  wasm:   ${clip(wv1[i])}`);
  }
  const mem = w1.rec; const mem2 = w2.rec;
  // Linear memory after the last request of each category (it never shrinks), and the largest step-to-step jump.
  const memAfter = {};
  steps.forEach((s, i) => { memAfter[s.cat] = w1.mems[i]; });
  let maxJump = 0;
  w1.mems.forEach((m, i) => { if (i > 0) maxJump = Math.max(maxJump, m - w1.mems[i - 1]); });
  const okAnswers = nv1.filter((l) => l.includes('"result"')).length;
  const report = {
    requests: steps.length, counts: n1.counts, classes, maxUlp,
    masks: 'ready: loadMs workers evalMs evaluationsPerSolve.convert; info result: workers evalMs evaluationsPerSolve.convert',
    wasm: { readyMemBytes: mem.readyMem, maxMemBytes: Math.max(mem.maxMem, mem2.maxMem), run1MaxMemBytes: mem.maxMem, run2MaxMemBytes: mem2.maxMem, workersSpawned: [mem.workers, mem2.workers] },
    memAfterCategoryBytes: memAfter, maxStepJumpBytes: maxJump, answersWithResult: okAnswers, answersWithError: steps.length - okAnswers,
    wallMs: Date.now() - t0,
  };
  t.diagnostic(`ORACLE ${JSON.stringify(report)}`);
  console.log(`ORACLE ${JSON.stringify(report)}`);
  for (const d of diffs) console.log(`ORACLE DIFF ${d}`);
  assert.deepEqual(diffs, [], `${diffs.length} answer pairs are not byte-equal (OQ-1 (a): any difference fails)`);
  assert.equal(classes['byte-equal'], steps.length);
  assert.ok(okAnswers > steps.length * 0.9, `only ${okAnswers} of ${steps.length} answers carry a result: the oracle compares errors with errors`);
  assert.equal(w1.rec.workers, 1, 'the oracle run recycled or restarted the Worker');
});
