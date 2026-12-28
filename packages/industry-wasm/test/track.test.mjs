// The Track op: the typed client sends it as "Track", Info lists it before Assist, and the sixteen track-* request lines at the pin
// answered by the module equal the native runner's answers byte for byte.
//   node --test packages/industry-wasm/test/track.test.mjs      (the module tests need dist/, the data checkout at the pinned commit, the SDE and Go)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ENGINE_VERSION, missingData, missingDist, missingSde, nativeAnswers, realClient, requestLines } from './helpers/engine.mjs';
import { firstDiff, memberRaw } from './helpers/json-text.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const skip = missingData() || missingDist() || false;
const idOf = (l) => /^\{"id":"([^"]*)"/.exec(l)[1];
const trackLines = () => requestLines('requests.ndjson').filter((l) => idOf(l).startsWith('track-'));

test('client.track posts one "Track" request line with its params as given', async () => {
  const { IndustryClient } = await import(pathToFileURL(join(here, '..', 'build', 'js', 'packages', 'industry-wasm', 'src', 'client.js')).href);
  const posted = [];
  let worker;
  const client = new IndustryClient({
    workerUrl: 'w.js', idleMs: Infinity,
    createWorker: () => (worker = { onmessage: null, onerror: null, postMessage: (m) => posted.push(m), terminate() {} }),
  });
  const p = client.track({ now: 1, input: { targets: [] } });
  worker.onmessage({ data: { t: 'ready', memBytes: 1 } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].line, `{"id":${posted[0].id},"op":"Track","params":{"now":1,"input":{"targets":[]}}}`);
  worker.onmessage({ data: { t: 'res', id: posted[0].id, line: `{"id":${posted[0].id},"ok":true,"result":{"rev":1}}`, memBytes: 1 } });
  assert.equal(JSON.stringify(await p), '{"rev":1}');
  client.dispose();
});

test('Info reports the pinned engine version and the nine ops in engine order, Volumes last; client.track answers a track line', { skip, timeout: 240_000 }, async () => {
  const { client } = await realClient();
  try {
    const info = await client.info();
    assert.equal(info.engineVersion, ENGINE_VERSION);
    assert.equal(info.ops.join(','), 'Info,Catalog,Search,Recipe,Plan,FacilityTerms,Track,Assist,Volumes');
    const line = trackLines().find((l) => idOf(l) === 'track-avatar');
    const result = await client.track(JSON.parse(line).params);
    assert.equal(typeof result, 'object');
    assert.equal(String(result.engineVersion), ENGINE_VERSION);
  } finally {
    client.dispose();
  }
});

test('the sixteen track-* lines answered by the module equal the native runner byte for byte', { skip: skip || missingSde() || false, timeout: 590_000 }, async () => {
  const lines = trackLines();
  assert.equal(lines.map(idOf).join(','), 'track-avatar,track-nyx,track-revelation,track-ishtar,track-fermionic,track-start-gap,track-delivered-gap,track-ambiguous,track-reservation-input,track-owner-asof,track-no-read,track-job-floors,track-activity-11,track-busy-until,track-cancelled-schedule,track-node-skip');
  const { client } = await realClient();
  const wasm = [];
  try {
    for (const line of lines) wasm.push(await client.raw(line));
  } finally {
    client.dispose();
  }
  for (const [i, answer] of wasm.entries()) assert.equal(memberRaw(answer, 'ok'), 'true', `${idOf(lines[i])}: ${answer.slice(0, 200)}`);
  const native = nativeAnswers(lines);
  assert.equal(native.length, wasm.length);
  const a = wasm.join('\n');
  const b = native.join('\n');
  const at = firstDiff(a, b);
  assert.equal(at, -1, `native and module differ at byte ${at}: ${a.slice(Math.max(0, at - 60), at + 60)} | ${b.slice(Math.max(0, at - 60), at + 60)}`);
});

test('E8: a Track answer keeps snapshots.busyUntil, so a busy slot delays the plan job assigned to it', { skip: skip || missingSde() || false, timeout: 590_000 }, async () => {
  // track-busy-until: character 90 has one manufacturing slot, busy until 5000 s, and 4312:1 is assigned to it (2.2.0 dropped
  // BusyUntil in liveSnapshots, so the Track plan started the job at once).
  const busy = JSON.parse(trackLines().find((l) => idOf(l) === 'track-busy-until')).params;
  assert.deepEqual(busy.snapshots.busyUntil, { 90: { manufacturing: [5000] } });
  const free = structuredClone(busy);
  delete free.snapshots.busyUntil;
  const { client } = await realClient();
  let a;
  let b;
  try {
    a = await client.track(busy);
    b = await client.track(free);
  } finally {
    client.dispose();
  }
  const start = (r) => {
    const jobs = r.plan.jobs.filter((j) => String(j.id).startsWith('4312:1:'));
    assert.ok(jobs.length > 0, 'the plan builds 4312 on the assigned slot');
    return Math.min(...jobs.map((j) => Number(j.start)));
  };
  assert.ok(start(a) >= 5000, `the busy slot delays the first 4312 job to 5000 s or later, got ${start(a)}`);
  assert.ok(start(a) > start(b), `with the slot free the job starts earlier (${start(b)} s) than with it busy (${start(a)} s)`);
});
