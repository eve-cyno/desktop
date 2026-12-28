import { test } from 'node:test';
import assert from 'node:assert/strict';
import { K, parseLayoutKey } from '../src/logic/storekeys.js';

test('layout keys fit the storage key grammar', () => assert.match(K.layout('p1abc', 'f'.repeat(32)), /^[A-Za-z0-9._:-]{1,128}$/));
test('fixed keys', () => { assert.equal(K.index, 'profiles:index'); assert.equal(K.profile('p1'), 'profile:p1'); assert.equal(K.layout('p1', 'flat'), 'layout:p1:flat'); assert.equal(K.status, 'status-settings'); });
test('parseLayoutKey round-trips', () => {
  assert.deepEqual(parseLayoutKey(K.layout('p1abc', 'flat')), { profileId: 'p1abc', scope: 'flat' });
  assert.deepEqual(parseLayoutKey(K.layout('p1abc', 'e'.repeat(32))), { profileId: 'p1abc', scope: 'e'.repeat(32) });
});
test('parseLayoutKey refuses anything else', () => {
  for (const k of ['', 'layout:p1:', 'layout::flat', 'layout:p1:FLAT', 'layout:p1:' + 'e'.repeat(31), 'profile:p1', 'layout:p1:flat\n', 'layout:a:b:flat', 'x'.repeat(500)]) assert.equal(parseLayoutKey(k), null, k);
});
