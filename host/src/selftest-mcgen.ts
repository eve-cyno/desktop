// Node-only self-test of the Gamelog line generator of the live multiclient checks: node dist/selftest-mcgen.js
// Pure timing helpers, the absolute schedule and batching of LogFeeder, and the line shapes against cynod's parser test (synthetic_live_test.go).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { LogFeeder, cycleTimes, line, volleyHp } from './testmode-gamelog-gen';
import { selftest } from './selfcheck';

const suite = selftest('mcgen');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const j = (v: unknown) => JSON.stringify(v);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main() {
  check('cycleTimes: a steady 60 s cycle', j(cycleTimes(60_000, 4)) === j([0, 60_000, 120_000, 180_000]));
  check('cycleTimes: a shortened cycle after 2 cycles', j(cycleTimes(60_000, 5, { after: 2, periodMs: 45_000 })) === j([0, 60_000, 105_000, 150_000, 195_000]), j(cycleTimes(60_000, 5, { after: 2, periodMs: 45_000 })));
  check('volleyHp: 200 HP/s in 3 s volleys is 600 HP', volleyHp(200, 3000) === 600 && volleyHp(20, 1000) === 20);

  // The shapes: every body the generator writes is listed in the Go test that runs the real parser over it.
  const goTest = fs.readFileSync(path.resolve(__dirname, '..', '..', 'cynod', 'internal', 'gamelog', 'synthetic_live_test.go'), 'utf8');
  const bodies: Record<string, string> = {
    npcHit: line.npcHit(120), playerHit: line.playerHit(120), scramble: line.scramble(), disruption: line.disruption(), mined: line.mined(63), crit: line.crit(21), residue: line.residue(12), cargoFull: line.cargoFull(),
  };
  for (const [k, b] of Object.entries(bodies)) check(`line ${k} is pinned against the parser (synthetic_live_test.go)`, goTest.includes('`' + b + '`'), b);

  // LogFeeder: lines are batched into few writes, in order, with the pilot of the client; the schedule does not drift.
  const writes: { at: number; text: string }[] = [];
  const t0 = Date.now();
  const f = new LogFeeder(async (text) => { writes.push({ at: Date.now() - t0, text }); }, (i) => `Test Pilot ${i + 1}`, 20);
  f.dps(0, 100, { volleyMs: 50 });          // 5 HP per 50 ms
  f.mining(1, 100, { shorten: { after: 2, periodMs: 40 }, extras: true, cycles: 6 });
  await sleep(420);
  await f.stopAll();
  const all = writes.map((w) => w.text).join('');
  const rows = all.split('\n').filter(Boolean);
  check('LogFeeder: batches (fewer writes than lines)', writes.length < rows.length, `${writes.length} writes, ${rows.length} lines`);
  const hits = rows.filter((r) => r.startsWith('log Test Pilot 1 (combat) 5 from Anchoring Testbug - Hits'));
  check('LogFeeder: dps lines carry the HP of one volley and the pilot', hits.length >= 7 && hits.length <= 10, `${hits.length} hits in 420 ms at 50 ms`);
  const mined = rows.filter((r) => r.startsWith('log Test Pilot 2 (mining) You mined'));
  check('LogFeeder: mining stops after its cycles', mined.length === 6, `${mined.length} yields`);
  check('LogFeeder: critical and residue lines come with extras', rows.some((r) => r.includes('Critical mining success')) && rows.some((r) => r.includes('as residue')));
  check('LogFeeder: nothing is written after stopAll', await (async () => { const n = writes.length; await sleep(150); return writes.length === n; })());

  const bad = new LogFeeder(async () => { throw new Error('sink down'); }, () => 'X', 10);
  bad.put(0, line.scramble());
  let caught = '';
  try { await bad.stopAll(); } catch (e) { caught = (e as Error).message; }
  check('LogFeeder: a failed write is thrown by stopAll', caught === 'sink down', caught);

  suite.end();
  process.exit();
}
void main();
