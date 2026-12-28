// The comparison helpers of the oracle (test/oracle-lib.mjs): masks and the answer classes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MASKS, maskLine, maskReady, classify, ulpDistance } from './oracle-lib.mjs';

test('the masks are exactly the plan section 6.3 list', () => {
  assert.deepEqual(MASKS.ready, ['loadMs', 'workers', 'evalMs', 'evaluationsPerSolve.convert']);
  assert.deepEqual(MASKS.info, ['workers', 'evalMs', 'evaluationsPerSolve.convert']);
  assert.equal(Object.keys(MASKS).length, 2);
});

test('maskLine drops the info paths only, keeps the engine block and maxJobMs', () => {
  const line = '{"id":3,"result":{"version":"v","sdeVersion":"s","hashVersion":1,"engine":{"version":"v","sdeVersion":"s","hashVersion":1},"evalMs":1.5,"workers":7,"evaluationsPerSolve":{"refit":10,"downgrade":20,"convert":30},"maxJobMs":900}}';
  const out = JSON.parse(maskLine('info', line));
  assert.equal(out.result.evalMs, undefined);
  assert.equal(out.result.workers, undefined);
  assert.deepEqual(out.result.evaluationsPerSolve, { refit: 10, downgrade: 20 });
  assert.equal(out.result.maxJobMs, 900);
  assert.deepEqual(out.result.engine, { version: 'v', sdeVersion: 's', hashVersion: 1 });
});

test('maskLine leaves every other method byte for byte', () => {
  const line = '{"id":1,"result":{"workers":7,"evalMs":1}}';
  assert.equal(maskLine('parse', line), line);
});

test('maskReady drops the four ready paths', () => {
  const data = { protocol: 1, version: 'v', loadMs: 5, workers: 3, evalMs: 2, evaluationsPerSolve: { refit: 1, downgrade: 2, convert: 3 }, maxJobMs: 9 };
  assert.equal(maskReady(data), '{"protocol":1,"version":"v","evaluationsPerSolve":{"refit":1,"downgrade":2},"maxJobMs":9}');
});

test('classify: byte-equal, value-equal with the ulp, different', () => {
  assert.deepEqual(classify('{"a":1.5}', '{"a":1.5}'), { cls: 'byte-equal', maxUlp: 0 });
  assert.equal(classify('{"a":1}', '{"a":1.0}').cls, 'value-equal');
  const next = Number('1.0000000000000002');
  const v = classify('{"a":1}', `{"a":${next}}`);
  assert.equal(v.cls, 'value-equal');
  assert.equal(v.maxUlp, 1);
  assert.equal(classify('{"a":"x"}', '{"a":"y"}').cls, 'different');
  assert.equal(classify('{"a":[1,2]}', '{"a":[1]}').cls, 'different');
  assert.equal(classify('{"a":1,"b":2}', '{"b":2,"a":1}').cls, 'different');
  assert.equal(classify('not json', 'not json!').cls, 'different');
});

test('ulpDistance', () => {
  assert.equal(ulpDistance(1, 1), 0);
  assert.equal(ulpDistance(1, 1 + Number.EPSILON), 1);
  assert.equal(ulpDistance(-0, 0), 0);
});

test('maskLine refuses an info line that JSON.stringify would not reproduce (the re-serialisation must not hide a byte difference)', () => {
  assert.throws(() => maskLine('info', '{"id": 1, "result": {"workers":7}}'), /not canonical/);
  assert.throws(() => maskLine('info', '{"id":1,"result":{"x":1.0}}'), /not canonical/);
});
