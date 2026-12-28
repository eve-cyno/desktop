// Measures the engine's real memory over the five golden plans: the Wasm linear memory the Worker reports after each answer
// (`memBytes`, which only grows) and the process RSS, over repeated runs of each plan in ONE worker (no watermark kill, so the growth shows).
//   node scripts/measure.mjs [repeats=5]        (needs dist/ and the data checkout with the pinned commit)
//   node scripts/measure.mjs assist              the Assist op at 25, 50, 100 and 200 characters over the Ishtar assist line and the five golden inputs:
//                                                params size, answer size and time per call (the evidence for the character cap)
// Run it through cap: cap 600 node scripts/measure.mjs   (cap <seconds> <command>: a memory limit, no CPU limit)
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { GOLDENS, dist, missingData, missingDist, pkg, requestLines } from '../test/helpers/engine.mjs';

const why = missingData() || missingDist();
if (why) { console.error(`cannot measure: ${why}`); process.exit(2); }
const assistMode = process.argv[2] === 'assist';
const repeats = assistMode ? 1 : Number(process.argv[2] || 5);
const lines = new Map(requestLines('goldens.ndjson').map((l) => [/^\{"id":"([^"]*)"/.exec(l)[1], l]));
const MiB = (n) => (n / 1048576).toFixed(1);

const w = new Worker(join(pkg, 'test', 'node-worker-shim.mjs'), { workerData: { dist } });
const waiters = new Map();
let onReady;
const ready = new Promise((r) => { onReady = r; });
w.on('message', (m) => { if (m.t === 'ready') onReady(m); else if (m.t === 'res') waiters.get(m.id)(m); else if (m.t === 'fail' || m.t === 'fatal') { console.error(`worker ${m.t}: ${m.reason}`); process.exit(1); } });
w.on('error', (e) => { console.error(e); process.exit(1); });
let seq = 0;
const call = (line) => new Promise((resolve) => { const id = ++seq; waiters.set(id, resolve); w.postMessage({ t: 'req', id, line }); });

const rss = () => process.memoryUsage().rss;
const r0 = await ready;
console.log(`ready: wasm memory ${MiB(r0.memBytes)} MiB, process RSS ${MiB(rss())} MiB`);
let peakMem = r0.memBytes, peakRss = rss(), maxAnswer = 0;
if (assistMode) {
  // One character of the oracle line (all skills at 5), repeated with fresh ids; every character has 10 slots in each pool, none busy.
  const base = JSON.parse(requestLines('requests.ndjson').find((l) => l.startsWith('{"id":"assist-ishtar-two"')));
  const skills = base.params.snapshots.skills['101'];
  const inputs = [['assist-ishtar-two', base.params.input], ...GOLDENS.map((g) => [`golden-${g}`, JSON.parse(lines.get(`golden-${g}`)).params])];
  for (const n of [25, 50, 100, 200]) {
    for (const [name, input] of inputs) {
      const snapshots = { skills: {}, slots: {} };
      const characters = [];
      for (let i = 0; i < n; i++) {
        const id = 90000001 + i;
        snapshots.skills[id] = skills;
        snapshots.slots[id] = { manufacturing: 10, science: 10, reactions: 10 };
        characters.push({ characterId: id, member: `m${i}` });
      }
      const line = JSON.stringify({ id: 'm', op: 'Assist', params: { input, snapshots, characters } });
      const s = performance.now();
      const m = await call(line);
      const t = performance.now() - s;
      peakMem = Math.max(peakMem, m.memBytes); peakRss = Math.max(peakRss, rss());
      const ok = /^\{"id":[^,]*,"ok":true/.test(m.line);
      console.log(`assist ${n} characters ${name}: params ${(Buffer.byteLength(line) / 1024).toFixed(0)} KiB, answer ${(Buffer.byteLength(m.line) / 1024).toFixed(0)} KiB, ${t.toFixed(0)} ms, ok ${ok}${ok ? '' : ` ${m.line.slice(0, 200)}`}, wasm memory ${MiB(m.memBytes)} MiB`);
    }
  }
  console.log(`PEAK wasm linear memory ${MiB(peakMem)} MiB, peak process RSS ${MiB(peakRss)} MiB`);
  await w.terminate();
  process.exit(0);
}
for (const name of GOLDENS) {
  const line = lines.get(`golden-${name}`);
  let last = 0, size = 0, t = 0;
  for (let i = 0; i < repeats; i++) {
    const s = performance.now();
    const m = await call(line);
    t = performance.now() - s; last = m.memBytes; size = Buffer.byteLength(m.line);
    peakMem = Math.max(peakMem, m.memBytes); peakRss = Math.max(peakRss, rss()); maxAnswer = Math.max(maxAnswer, size);
  }
  console.log(`golden-${name}: answer ${(size / 1024).toFixed(0)} KiB, last call ${t.toFixed(0)} ms, wasm memory after ${repeats} runs ${MiB(last)} MiB, RSS ${MiB(rss())} MiB`);
}
console.log(`PEAK wasm linear memory ${MiB(peakMem)} MiB (${peakMem} bytes), peak process RSS ${MiB(peakRss)} MiB, max ru_maxrss ${MiB(process.resourceUsage().maxRSS * 1024)} MiB, largest answer ${(maxAnswer / 1024).toFixed(0)} KiB`);
await w.terminate();
process.exit(0);
