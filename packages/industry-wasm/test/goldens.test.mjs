// The five golden plans of the pinned engine commit, answered through the real module and the client, must equal the native engine's committed
// output byte for byte: the raw `result` text of the answer line equals the minified `<name>.plan.json` at the pin. Nothing parses a number.
//   node --test packages/industry-wasm/test/goldens.test.mjs      (needs dist/ and the data checkout with the pinned commit)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOLDENS, goldenPlan, missingData, missingDist, realClient, requestLines } from './helpers/engine.mjs';
import { firstDiff, integerTokens, memberRaw, minifyJson } from './helpers/json-text.mjs';

const skip = missingData() || missingDist() || false;
const MAX_SAFE = 9007199254740991n;

test('the golden requests are the five golden-* lines; the compare reports one mutated byte (and a missing tail) as a mismatch', { skip }, () => {
  const lines = requestLines('goldens.ndjson');
  assert.equal(lines.map((l) => JSON.parse(l).id).join(','), GOLDENS.map((n) => `golden-${n}`).join(','));
  const want = minifyJson(goldenPlan('ishtar'));
  assert.equal(firstDiff(want, want), -1);
  const mutated = `${want.slice(0, 100)}${want[100] === '1' ? '2' : '1'}${want.slice(101)}`;
  assert.equal(firstDiff(mutated, want), 100);
  assert.equal(firstDiff(want.slice(0, -1), want), want.length - 1);
});

test('each golden plan answer equals the minified golden file (the bigint check here is a consistency check; the five goldens hold no integer above 2^53, ops.test.mjs proves the 114)', { skip, timeout: 240_000 }, async () => {
  const lines = new Map(requestLines('goldens.ndjson').map((l) => [JSON.parse(l).id, l]));
  const { client, parseLine } = await realClient();
  try {
    for (const name of GOLDENS) {
      const answer = await client.raw(lines.get(`golden-${name}`));
      assert.equal(memberRaw(answer, 'ok'), 'true', `${name}: ${answer.slice(0, 200)}`);
      const raw = memberRaw(answer, 'result');
      const want = minifyJson(goldenPlan(name));
      // Compare strings: a short diff position instead of a 170 KB assertion message.
      const at = firstDiff(raw, want);
      assert.equal(at, -1, `${name}: differs at ${at}: ${raw.slice(Math.max(0, at - 40), at + 40)} vs ${want.slice(Math.max(0, at - 40), at + 40)}`);
      // Consistency only: the golden files hold no integer above 2^53, so this compares '' with ''; the real proof that such integers survive is in ops.test.mjs.
      const big = integerTokens(raw).filter((t) => BigInt(t) > MAX_SAFE || BigInt(t) < -MAX_SAFE);
      const seen = [];
      JSON.stringify(parseLine(answer), (_k, v) => { if (typeof v === 'bigint') { seen.push(String(v)); return null; } return v; });
      assert.equal(seen.join(','), big.join(','), `${name}: bigint values`);
    }
  } finally {
    client.dispose();
  }
});
