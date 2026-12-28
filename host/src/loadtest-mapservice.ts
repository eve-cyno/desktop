// Opt-in load test of the host's service limits against the map's real contributed schemas. It is not part of the default
// unit gate (it runs about 70 s of real time). Run:  npm --prefix host run test:load-map   or   EVECYNO_LOAD_TESTS=1 ./test.sh --unit
// Real ServiceBroker and real validator worker; the provider is fake: it answers each invoke with the matching sample result of
// plugins/map/test/fixtures/samples.json after a hold time. Output carries counts, codes and milliseconds only.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { emptyGranted } from './grants';
import type { Granted } from './grants';
import { parseManifest } from './manifest';
import { ServiceBroker } from './services';
import { BUDGET_MS, stopValidator, validate } from './validator';

let failed = 0;
const check = (label: string, ok: boolean, extra = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const info = (label: string, extra: string) => console.log(`INFO ${label}: ${extra}`);

const ROOT = path.resolve(__dirname, '..', '..');
const manifest = parseManifest(JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'map', 'plugin.json'), 'utf8')));
const samples = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'map', 'test', 'fixtures', 'samples.json'), 'utf8')) as {
  results: { method: string; result: unknown }[];
};
const resultOf = new Map(samples.results.map(r => [r.method, r.result]));
const MAP = manifest.id, IFACE = 'evecyno.map';
const setLayerSchema = manifest.contributes.services![0].methods.setLayer.params;
const MAX_BYTES = 262144;

const granted = (): Granted => ({ ...emptyGranted(), services: { [IFACE]: { range: '^1', provider: MAP } } });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : 0; };
const ms2 = (n: number) => n.toFixed(1);
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

// ---------------------------------------------------------------- payloads
type Marker = { id: string; system: number; kind: string; count?: number; label?: string; text?: string; text2?: string; tags?: string[]; at: number; expiresAt: number };
const NOW = 1761700000000;
const marker = (i: number, pad: number): Marker => ({
  id: `m${i}`, system: 30000000 + (i % 5000), kind: 'hostile', count: i % 9, label: `Sys${i % 100}`,
  text: 'x'.repeat(Math.min(200, pad)), ...(pad > 200 ? { text2: 'y'.repeat(Math.min(200, pad - 200)) } : {}),
  tags: ['red', 'solo'], at: NOW, expiresAt: NOW + 600_000 + i,
});
const layer = (n: number, pad: number) => ({ layerId: 'intel', label: 'Intel', markers: Array.from({ length: n }, (_, i) => marker(i, pad)) });
/** A setLayer of 1000 markers whose JSON size is just under `target` bytes (padding the free text of each marker). */
function layerOfSize(target: number): ReturnType<typeof layer> {
  let lo = 0, hi = 400;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bytes(layer(1000, mid)) <= target) lo = mid; else hi = mid - 1; }
  return layer(1000, lo);
}

// ---------------------------------------------------------------- broker with a fake provider
type Codes = Record<string, number>;
function makeBroker(holdMs: number) {
  const broker = new ServiceBroker({
    activate: async () => ({
      send: (msg: object) => {
        const d = (msg as { data: { callId: string; method: string } }).data;
        setTimeout(() => broker.result(MAP, { callId: d.callId, result: resultOf.get(d.method) }), holdMs);
      },
    }),
  });
  broker.addProvider(manifest);
  return broker;
}
type Outcome = { code: string; ms: number };
async function oneCall(broker: ServiceBroker, consumer: string, method: string, params: unknown): Promise<Outcome> {
  const t = performance.now();
  try { await broker.call(consumer, granted(), IFACE, method, params); return { code: 'ok', ms: performance.now() - t }; }
  catch (e) { return { code: (e as { code?: string }).code ?? 'other', ms: performance.now() - t }; }
}
const tally = (os: Outcome[]): Codes => { const c: Codes = {}; for (const o of os) c[o.code] = (c[o.code] ?? 0) + 1; return c; };
const fmt = (c: Codes) => Object.entries(c).map(([k, v]) => `${k}=${v}`).join(' ') || 'none';

/** `callsPerSec` calls on an even grid for `seconds`; each call is made by `mk(i)` and runs on its own. */
async function paced(broker: ServiceBroker, consumer: string, callsPerSec: number, seconds: number, method: string, mk: (i: number) => unknown): Promise<Outcome[]> {
  const total = callsPerSec * seconds, start = performance.now(), runs: Promise<Outcome>[] = [];
  for (let i = 0; i < total; i++) {
    const wait = start + (i * 1000) / callsPerSec - performance.now();
    if (wait > 0) await sleep(wait);
    runs.push(oneCall(broker, consumer, method, mk(i)));
  }
  return Promise.all(runs);
}
const burst = (broker: ServiceBroker, consumer: string, n: number, params: unknown) =>
  Promise.all(Array.from({ length: n }, () => oneCall(broker, consumer, 'setLayer', params)));

async function validateMs(params: unknown, runs: number, plugin: string): Promise<number[]> {
  const key = 'load:setLayer';
  for (let i = 0; i < 5; i++) await validate(plugin, key, setLayerSchema, params, MAX_BYTES); // warm-up
  const out: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    const r = await validate(plugin, key, setLayerSchema, params, MAX_BYTES);
    if (!r.ok) throw new Error(`validation refused: ${r.code}`);
    out.push(performance.now() - t);
  }
  return out;
}

async function main() {
  // LM-validate-256k: validating a setLayer just under the 256 KiB cap stays within 100 ms at p95.
  const big = layerOfSize(256 * 1024 - 512);
  info('payload', `1000 markers, ${bytes(big)} bytes at the 256 KiB cap; ${bytes(layer(1000, 0))} bytes with no free text; ${bytes(layer(1000, 40))} bytes with 40 chars of text`);
  for (const kib of [64, 128]) {
    const xs = await validateMs(layerOfSize(kib * 1024 - 512), 30, `v${kib}`);
    info(`validate-${kib}k`, `p50 ${ms2(pct(xs, 0.5))} ms, p95 ${ms2(pct(xs, 0.95))} ms, max ${ms2(Math.max(...xs))} ms`);
  }
  {
    const xs = await validateMs(layer(1000, 40), 30, 'vtyp');
    info('validate-typical-1000', `p50 ${ms2(pct(xs, 0.5))} ms, p95 ${ms2(pct(xs, 0.95))} ms (1000 markers, 40 chars of text)`);
  }
  {
    const xs = await validateMs(big, 30, 'v256');
    const p95 = pct(xs, 0.95);
    check('LM-validate-256k', p95 <= 100, `p50 ${ms2(pct(xs, 0.5))} ms, p95 ${ms2(p95)} ms, max ${ms2(Math.max(...xs))} ms (limit 100 ms, breaker budget ${BUDGET_MS} ms)`);
  }

  // LM-intel-sustained: an Intel plugin parsing chat sends 4 calls/s of 25 markers for 30 s.
  {
    const broker = makeBroker(5);
    const os = await paced(broker, 'dev.evecyno.test.intel', 4, 30, 'setLayer', () => layer(25, 40));
    const limited = os.filter(o => o.code === 'rate_limited').length;
    check('LM-intel-sustained', limited === 0 && os.every(o => o.code === 'ok'), `${os.length} calls, ${fmt(tally(os))}, p95 ${ms2(pct(os.map(o => o.ms), 0.95))} ms`);
  }

  // LM-burst-in-flight: the provider holds replies 200 ms; 8 calls in flight pass, the 9th is refused.
  {
    const broker = makeBroker(200);
    const os = await burst(broker, 'dev.evecyno.test.burst9', 9, layer(25, 40));
    check('LM-burst-in-flight', os.filter(o => o.code === 'rate_limited').length === 1 && os.filter(o => o.code === 'ok').length === 8, fmt(tally(os)));
  }

  // LM-no-breaker: eight 256 KiB calls at once do not trip the 250 ms validation budget.
  {
    const broker = makeBroker(200);
    const t = performance.now();
    const os = await burst(broker, 'dev.evecyno.test.burst8', 8, big);
    check('LM-no-breaker', os.every(o => o.code !== 'too_large'), `${fmt(tally(os))}, ${ms2(performance.now() - t)} ms for all eight, slowest ${ms2(Math.max(...os.map(o => o.ms)))} ms`);
    const again = await oneCall(broker, 'dev.evecyno.test.burst8', 'setLayer', big);
    info('after-burst', `next 256 KiB call: ${again.code}, ${ms2(again.ms)} ms`);
  }

  // Busy layer: a full 1000-marker setLayer re-sent at a steady rate (what a consumer does when it has no deltas). INFO only.
  for (const [rate, pad] of [[5, 40], [10, 40], [20, 40], [20, 400]] as const) {
    const broker = makeBroker(20), params = layer(1000, pad);
    const os = await paced(broker, `dev.evecyno.test.busy${rate}x${pad}`, rate, 10, 'setLayer', () => params);
    info(`busy-1000 ${rate}/s ${bytes(params)} B`, `${os.length} calls, ${fmt(tally(os))}, p50 ${ms2(pct(os.map(o => o.ms), 0.5))} ms, p95 ${ms2(pct(os.map(o => o.ms), 0.95))} ms`);
  }
  // The same layer kept current by deltas: 1000 markers once, then updateMarkers of 25 at 10/s.
  {
    const broker = makeBroker(20);
    const first = await oneCall(broker, 'dev.evecyno.test.delta', 'setLayer', layer(1000, 40));
    const os = await paced(broker, 'dev.evecyno.test.delta', 10, 10, 'updateMarkers', i => ({ layerId: 'intel', markers: layer(25, 40).markers.map(m => ({ ...m, id: `d${i}-${m.id}` })) }));
    info('delta-25 10/s', `first ${first.code}, ${os.length} calls, ${fmt(tally(os))}, p95 ${ms2(pct(os.map(o => o.ms), 0.95))} ms`);
  }

  await stopValidator();
  console.log(failed ? `SELFTEST_FAIL loadtest-mapservice (${failed})` : 'SELFTEST_PASS loadtest-mapservice');
  process.exit(failed ? 1 : 0);
}

void main().catch(e => { console.log(`FAIL loadtest-mapservice crashed: ${(e as Error).message}`); process.exit(1); });
