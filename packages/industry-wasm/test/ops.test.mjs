// The eight ops through the client over the real module, and the oracle: all 52 request lines (requests.ndjson + goldens.ndjson at the pin) answered by
// the module equal the native runner's output for the same lines (the native runner is built from an export of the pinned commit, as oracle/run.sh does).
//   node --test packages/industry-wasm/test/ops.test.mjs      (needs dist/, the data checkout at the pinned commit, the SDE of build 3682781_20261110, Go)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINE_VERSION, PACK_SHA256, SDE_BUILD, missingData, missingDist, missingSde, nativeAnswers, realClient, requestLines } from './helpers/engine.mjs';
import { firstDiff, integerTokens, memberRaw } from './helpers/json-text.mjs';

const skip = missingData() || missingDist() || false;
const idOf = (l) => /^\{"id":"([^"]*)"/.exec(l)[1];
const byId = () => new Map(requestLines('requests.ndjson').map((l) => [idOf(l), l]));
const paramsOf = (line) => JSON.parse(line).params;

test('each of the eight ops answers ok through the typed client; Info reports the pins', { skip, timeout: 240_000 }, async () => {
  const lines = byId();
  const { client } = await realClient();
  try {
    const info = await client.info();
    assert.equal(`${info.engineVersion}|${info.sdeBuild}|${info.packSha256}`, `${ENGINE_VERSION}|${SDE_BUILD}|${PACK_SHA256}`);
    const catalog = await client.catalog(paramsOf(lines.get('catalog-rigs')));
    assert.equal(typeof catalog, 'object');
    const search = await client.search(paramsOf(lines.get('search-ishtar')));
    assert.equal(JSON.stringify(search).includes('Ishtar'), true);
    const recipe = await client.recipe(paramsOf(lines.get('recipe-ishtar-bp')));
    assert.equal(typeof recipe, 'object');
    const plan = await client.plan(paramsOf(lines.get('avatar-pi-planned')));
    assert.equal(typeof plan, 'object');
    assert.notEqual(plan, null);
    const terms = await client.facilityTerms(paramsOf(lines.get('facility-terms-ishtar')));
    assert.equal(Array.isArray(terms.rows), true);
    assert.equal(terms.rows.length > 0, true);
    const track = await client.track(paramsOf(lines.get('track-ishtar')));
    assert.equal(String(track.engineVersion), ENGINE_VERSION);
    const assist = await client.assist(paramsOf(lines.get('assist-ishtar-two')));
    assert.equal(typeof assist, 'object');
    assert.notEqual(assist, null);
  } finally {
    client.dispose();
  }
});

test('rigs-removed and unknown-op answer ok:false; a typed call turns an engine error into an IndustryError with the engine code', { skip, timeout: 240_000 }, async () => {
  const lines = byId();
  const { client, IndustryError } = await realClient();
  try {
    for (const id of ['rigs-removed', 'unknown-op']) {
      const answer = await client.raw(lines.get(id));
      assert.equal(memberRaw(answer, 'ok'), 'false', id);
      assert.equal(typeof JSON.parse(memberRaw(answer, 'error')).code, 'string');
    }
    const want = JSON.parse(memberRaw(await client.raw(lines.get('zero-qty')), 'error'));
    let caught;
    try { await client.plan(paramsOf(lines.get('zero-qty'))); } catch (e) { caught = e; }
    assert.equal(caught instanceof IndustryError, true);
    assert.equal(`${caught.code}|${caught.message}`, `${want.code}|${want.message}`);
  } finally {
    client.dispose();
  }
});

test('all 52 request lines answered by the module equal the native runner byte for byte, and big integers keep their exact value', { skip: skip || missingSde() || false, timeout: 590_000 }, async () => {
  const lines = [...requestLines('requests.ndjson'), ...requestLines('goldens.ndjson')];
  assert.equal(lines.length, 52);
  let bigTotal = 0;
  const { client, parseLine } = await realClient();
  let wasm;
  try {
    wasm = [];
    for (const line of lines) wasm.push(await client.raw(line));
    // Every integer above 2^53 in every answer arrives as the exact bigint.
    for (const [i, answer] of wasm.entries()) {
      const big = integerTokens(answer).filter((t) => BigInt(t) > 9007199254740991n || BigInt(t) < -9007199254740991n);
      const seen = [];
      JSON.stringify(parseLine(answer), (_k, v) => { if (typeof v === 'bigint') { seen.push(String(v)); return null; } return v; });
      assert.equal(seen.join(','), big.join(','), `line ${i}`);
      bigTotal += big.length;
    }
    // Not vacuous: the 52 lines hold 114 integers above 2^53 (the avatar-huge request, quantity 1e12, carries most), all exact bigints.
    assert.equal(bigTotal, 114);
  } finally {
    client.dispose();
  }
  const native = nativeAnswers(lines);
  assert.equal(native.length, wasm.length);
  const a = wasm.join('\n');
  const b = native.join('\n');
  const at = firstDiff(a, b);
  assert.equal(at, -1, `native and module differ at byte ${at}: ${a.slice(Math.max(0, at - 60), at + 60)} | ${b.slice(Math.max(0, at - 60), at + 60)}`);
});
