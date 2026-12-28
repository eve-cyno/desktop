// The string-aware JSON text helpers: whitespace outside strings goes, inside stays, numbers are never parsed.
//   node --test packages/industry-wasm/test/minify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { minifyJson, memberRaw, integerTokens } from './helpers/json-text.mjs';

test('minify keeps spaces and escaped quotes inside strings and removes whitespace outside', () => {
  assert.equal(minifyJson('{\n  "a b": "x  y \\" z",\n  "c": [ 1, 2 ]\n}\n'), '{"a b":"x  y \\" z","c":[1,2]}');
  assert.equal(minifyJson('{"k":"line\\\\"  ,  "z" : 1}'), '{"k":"line\\\\","z":1}'); // a string ending in an escaped backslash closes
  assert.equal(minifyJson('  "só  lo"  \n'), '"só  lo"');
  assert.equal(minifyJson('{\t"a"\r\n:\t[1,\r2]}'), '{"a":[1,2]}'); // tab and CR outside strings go too, inside they stay
  assert.equal(minifyJson('"a\tb"'), '"a\tb"');
});

test('minify never parses numbers: 12345678901234567890 and 1.50 survive as written', () => {
  assert.equal(minifyJson('[ 12345678901234567890 , -9223372036854775808, 1.50, 1e400 ]'), '[12345678901234567890,-9223372036854775808,1.50,1e400]');
});

test('memberRaw cuts the raw text of a top-level member, strings with braces and commas included', () => {
  const line = '{"id":"golden-x","ok":true,"result":{"a":"}, \\"{","n":12345678901234567890,"l":[1,{"b":2}]},"tail":null}';
  assert.equal(memberRaw(line, 'result'), '{"a":"}, \\"{","n":12345678901234567890,"l":[1,{"b":2}]}');
  assert.equal(memberRaw(line, 'id'), '"golden-x"');
  assert.equal(memberRaw(line, 'tail'), 'null');
  assert.equal(memberRaw(line, 'missing'), undefined);
  assert.equal(memberRaw('{"id":7,"ok":false,"error":{"code":"x"}}', 'error'), '{"code":"x"}');
});

test('integerTokens lists the integer literals outside strings, exactly', () => {
  assert.equal(integerTokens('{"s":"123 456","n":9007199254740993,"f":1.5,"e":2e3,"m":-5,"l":[7,"8"]}').join('|'), '9007199254740993|-5|7');
});
