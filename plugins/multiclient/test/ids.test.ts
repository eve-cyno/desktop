import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCharKey, isOverlayKey, isProfileId } from '../src/logic/ids.js';

test('isCharKey takes 32 lowercase hex only', () => { assert.ok(isCharKey('a'.repeat(32))); assert.ok(!isCharKey('A'.repeat(32))); assert.ok(!isCharKey('a'.repeat(31))); });
test('isCharKey refuses non-strings and a trailing newline', () => { assert.ok(!isCharKey(5)); assert.ok(!isCharKey(null)); assert.ok(!isCharKey('a'.repeat(32) + '\n')); assert.ok(!isCharKey('g'.repeat(32))); });
test('isOverlayKey bounds login spots', () => { assert.ok(isOverlayKey('login:1')); assert.ok(!isOverlayKey('login:0')); assert.ok(!isOverlayKey('login:65')); });
test('isOverlayKey takes login:64 and a CharKey, refuses leading zeros and junk', () => {
  assert.ok(isOverlayKey('login:64')); assert.ok(isOverlayKey('a'.repeat(32)));
  for (const s of ['login:01', 'login:', 'login:1 ', 'login:1\n', 'login:-1', 'login:1.5', 'Login:1', 7, undefined]) assert.ok(!isOverlayKey(s), String(s));
});
test('isProfileId is a short storage-safe token', () => { assert.ok(isProfileId('p1abc')); assert.ok(!isProfileId('a:b')); assert.ok(!isProfileId('')); assert.ok(!isProfileId('x'.repeat(17))); });

// ---- row 2: other programs ----------------------------------------------------------------------------------------------------------------------
import { otherKey } from '../src/logic/ids.js';
test('otherKey is other:<8 hex of the lowercased class hash>:<n>, FNV-1a 32; the class is never in the key', () => {
  assert.equal(otherKey('a', 1), 'other:e40c292c:1'); // FNV-1a 32 of "a"
  assert.equal(otherKey('OBS', 2), otherKey('obs', 2));
  assert.notEqual(otherKey('obs', 1), otherKey('discord', 1));
  assert.ok(!otherKey('obs', 1).includes('obs'));
  assert.ok(isOverlayKey(otherKey('obs', 1)));
});
test('isOverlayKey takes other keys up to the 64 limit and refuses junk', () => {
  assert.ok(isOverlayKey('other:0a1b2c3d:1')); assert.ok(isOverlayKey('other:0a1b2c3d:64'));
  assert.ok(isOverlayKey(otherKey('x'.repeat(500), 64)));
  assert.ok(otherKey('x'.repeat(500), 64).length <= 64);
  for (const s of ['other:0a1b2c3d:0', 'other:0a1b2c3d:65', 'other:0a1b2c3d:01', 'other:0A1B2C3D:1', 'other:0a1b2c3:1', 'other:0a1b2c3d0:1', 'other:0a1b2c3d', 'other::1', 'other:0a1b2c3d:1\n', 'other:0a1b2c3d:1:2', 'Other:0a1b2c3d:1']) assert.ok(!isOverlayKey(s), s);
});
