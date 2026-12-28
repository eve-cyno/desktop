import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLocation as c } from '../src/logic/location.js';

const ok = (status: number, body: unknown = {}) => ({ ok: { status, body } });
const err = (code?: string) => ({ err: { code } });

test('LOC-at', () => assert.deepEqual(c(ok(200, { solar_system_id: 30000142, station_id: 1 })), { kind: 'at', systemId: 30000142 }));
test('LOC-bad-body', () => {
  for (const b of [{ solar_system_id: '30000142' }, { solar_system_id: 1.5 }, { solar_system_id: 0 }, { solar_system_id: -4 }, { solar_system_id: 2 ** 53 }, { solar_system_id: {} }, {}, null, 'x', [1]]) assert.deepEqual(c(ok(200, b)), { kind: 'unknown' }, JSON.stringify(b));
});
test('LOC-401-403-reauth', () => { for (const s of [401, 403]) assert.deepEqual(c(ok(s)), { kind: 'reauth' }); });
test('LOC-unavailable-reauth', () => { for (const code of ['unavailable', 'not_permitted', 'not_found']) assert.deepEqual(c(err(code)), { kind: 'reauth' }, code); });
test('LOC-rate', () => { for (const s of [420, 429]) assert.deepEqual(c(ok(s)), { kind: 'retry', reason: 'rate' }); assert.deepEqual(c(err('rate_limited')), { kind: 'retry', reason: 'rate' }); });
test('LOC-5xx-retry', () => {
  for (const s of [500, 502, 503, 599]) assert.deepEqual(c(ok(s)), { kind: 'retry', reason: 'server' });
  for (const code of ['timeout', 'internal']) assert.deepEqual(c(err(code)), { kind: 'retry', reason: 'server' });
});
test('LOC-unknown-code', () => { assert.deepEqual(c(err('weird')), { kind: 'unknown' }); assert.deepEqual(c(err()), { kind: 'unknown' }); assert.deepEqual(c(ok(404)), { kind: 'unknown' }); assert.deepEqual(c(ok(304)), { kind: 'unknown' }); });
