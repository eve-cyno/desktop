// The Assist op (engine 2.2.0 and later): the typed client sends it as "Assist", the seven assist-* request lines and the two Plan lines that carry an
// assignment unit or assist pins (plan-assignment-unit, plan-assist-pins) answered by the module equal the native runner's answers byte for byte,
// and the two refused requests come back as bad_request with the native message.
//   node --test packages/industry-wasm/test/assist.test.mjs      (the module tests need dist/, the data checkout at the pinned commit, the SDE and Go)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { missingData, missingDist, missingSde, nativeAnswers, realClient, requestLines } from './helpers/engine.mjs';
import { firstDiff, memberRaw } from './helpers/json-text.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const skip = missingData() || missingDist() || false;
const idOf = (l) => /^\{"id":"([^"]*)"/.exec(l)[1];
const ASSIST_IDS = ['assist-ishtar-two', 'assist-no-skill', 'assist-no-pool', 'assist-busy', 'assist-bad-pins', 'assist-empty-characters', 'assist-pin-delayed'];
const PLAN_IDS = ['plan-assignment-unit', 'plan-assist-pins'];
const linesOf = (ids) => {
  const all = new Map(requestLines('requests.ndjson').map((l) => [idOf(l), l]));
  return ids.map((id) => { const l = all.get(id); assert.ok(l, `${id} is not in requests.ndjson at the pin`); return l; });
};

test('client.assist posts one "Assist" request line with its params as given', async () => {
  const { IndustryClient } = await import(pathToFileURL(join(here, '..', 'build', 'js', 'packages', 'industry-wasm', 'src', 'client.js')).href);
  const posted = [];
  let worker;
  const client = new IndustryClient({
    workerUrl: 'w.js', idleMs: Infinity,
    createWorker: () => (worker = { onmessage: null, onerror: null, postMessage: (m) => posted.push(m), terminate() {} }),
  });
  const p = client.assist({ input: { targets: [] }, characters: [{ characterId: 1, member: 'a' }] });
  worker.onmessage({ data: { t: 'ready', memBytes: 1 } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].line, `{"id":${posted[0].id},"op":"Assist","params":{"input":{"targets":[]},"characters":[{"characterId":1,"member":"a"}]}}`);
  worker.onmessage({ data: { t: 'res', id: posted[0].id, line: `{"id":${posted[0].id},"ok":true,"result":{"finish":3}}`, memBytes: 1 } });
  assert.equal(JSON.stringify(await p), '{"finish":3}');
  client.dispose();
});

test('the seven assist-* lines and plan-assignment-unit, plan-assist-pins answered by the module equal the native runner byte for byte', { skip: skip || missingSde() || false, timeout: 590_000 }, async () => {
  const lines = linesOf([...ASSIST_IDS, ...PLAN_IDS]);
  const { client } = await realClient();
  const wasm = [];
  try {
    for (const line of lines) wasm.push(await client.raw(line));
  } finally {
    client.dispose();
  }
  const native = nativeAnswers(lines);
  assert.equal(native.length, wasm.length);
  const a = wasm.join('\n');
  const b = native.join('\n');
  const at = firstDiff(a, b);
  assert.equal(at, -1, `native and module differ at byte ${at}: ${a.slice(Math.max(0, at - 60), at + 60)} | ${b.slice(Math.max(0, at - 60), at + 60)}`);
  // Not vacuous: the five accepted Assist lines and the two Plan lines answer ok, the two refused ones bad_request.
  const refused = new Set(['assist-bad-pins', 'assist-empty-characters']);
  for (const [i, answer] of wasm.entries()) {
    const id = idOf(lines[i]);
    assert.equal(memberRaw(answer, 'ok'), refused.has(id) ? 'false' : 'true', `${id}: ${answer.slice(0, 200)}`);
  }
});

test('assist-bad-pins and assist-empty-characters come back through client.assist as an IndustryError bad_request with the native message', { skip: skip || missingSde() || false, timeout: 590_000 }, async () => {
  const lines = linesOf(['assist-bad-pins', 'assist-empty-characters']);
  const native = nativeAnswers(lines).map((l) => JSON.parse(memberRaw(l, 'error')));
  const { client, IndustryError } = await realClient();
  try {
    for (const [i, line] of lines.entries()) {
      let caught;
      try { await client.assist(JSON.parse(line).params); } catch (e) { caught = e; }
      assert.equal(caught instanceof IndustryError, true, idOf(line));
      assert.equal(caught.code, 'bad_request', idOf(line));
      assert.equal(`${caught.code}|${caught.message}`, `${native[i].code}|${native[i].message}`, idOf(line));
    }
  } finally {
    client.dispose();
  }
});
