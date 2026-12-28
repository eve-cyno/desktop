// The host refuses `pattern` in a contributed schema, so the `ownerKey` of an `assets.stock` or `assets.industry` row is shaped by the
// service, not by the result schema. ownerKeyOf is the one place both services build it: digits for a character, `corp-<digits>` for a corporation,
// and null (the row is left out) for an owner that is not a positive safe integer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOwnerKey, ownerKeyOf } from '../src/service/corp-scope.js';

test('ownerKeyOf: a character is its id in digits, a corporation corp-<id>', () => {
  assert.equal(ownerKeyOf('char', 90_000_001), '90000001');
  assert.equal(ownerKeyOf('corp', 98_000_001), 'corp-98000001');
  assert.equal(ownerKeyOf('char', Number.MAX_SAFE_INTEGER), String(Number.MAX_SAFE_INTEGER));
  assert.equal(ownerKeyOf('corp', 1), 'corp-1');
});

test('ownerKeyOf: no key for zero, a negative, a fraction, NaN, an infinity or an unsafe integer', () => {
  for (const bad of [0, -1, -98_000_001, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 1e21]) {
    assert.equal(ownerKeyOf('char', bad), null, `char ${bad}`);
    assert.equal(ownerKeyOf('corp', bad), null, `corp ${bad}`);
  }
});

test('isOwnerKey: digits or corp-<digits>, at most 25 characters, nothing else', () => {
  for (const ok of ['1', '90000001', 'corp-1', 'corp-98000001', `corp-${Number.MAX_SAFE_INTEGER}`]) assert.ok(isOwnerKey(ok), ok);
  for (const bad of ['', 'corp-', 'corp', '-1', '1.5', '1e21', 'Corp-1', 'corp--1', 'corp-1x', ' 1', '1 ', 'NaN', '0x1', '1'.repeat(26), `corp-${'1'.repeat(21)}`]) {
    assert.ok(!isOwnerKey(bad), JSON.stringify(bad));
  }
});

test('the stock and industry services build every ownerKey through ownerKeyOf, never by hand', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test -> the plugin root
  for (const f of ['stock.ts', 'industry.ts']) {
    const src = readFileSync(join(root, 'src', 'service', f), 'utf8');
    assert.ok(/ownerKey: ownerKeyOf\(|ownerKey(?:: key)?[,\s]/.test(src) && src.includes('ownerKeyOf('), `${f} calls ownerKeyOf`);
    assert.ok(!/ownerKey:\s*(?!ownerKeyOf\()[^,}\n]*(corpKey|String)\(/.test(src), `${f} builds no ownerKey by hand`);
  }
});
