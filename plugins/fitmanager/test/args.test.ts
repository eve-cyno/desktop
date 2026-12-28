// The args checker ("args is checked by the Fit manager against the tool's own schema"): the schema subset the pack uses, first error path.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSchema, checkArgs } from '../src/service/args.js';
import type { ArgSchema } from '../src/service/args.js';

const S: ArgSchema = {
  type: 'object', additionalProperties: false, required: ['fitRef'],
  properties: {
    fitRef: { type: 'string', maxLength: 8 },
    tolerance: { type: 'integer', minimum: 90, maximum: 100 },
    ratio: { type: 'number', minimum: 0, maximum: 1 },
    on: { type: 'boolean' },
    mode: { type: 'string', enum: ['a', 'b'] },
    tags: { type: 'array', maxItems: 2, items: { type: 'string', maxLength: 3 } },
    nested: { type: 'object', additionalProperties: false, required: ['k'], properties: { k: { type: 'string' } } },
  },
};

describe('args checker', () => {
  test('accepts valid args', () => {
    assert.equal(checkArgs(S, { fitRef: 'f_1' }), null);
    assert.equal(checkArgs(S, { fitRef: 'f_1', tolerance: 98, ratio: 0.5, on: false, mode: 'a', tags: ['x', 'yz'], nested: { k: 'v' } }), null);
  });
  test('the args must be an object', () => {
    for (const bad of [null, undefined, 5, 'x', [], true]) assert.equal(checkArgs(S, bad), '');
  });
  test('required: the path of the missing property', () => {
    assert.equal(checkArgs(S, {}), 'fitRef');
    assert.equal(checkArgs(S, { fitRef: 'a', nested: {} }), 'nested.k');
  });
  test('additionalProperties:false: the path of the extra key', () => {
    assert.equal(checkArgs(S, { fitRef: 'a', extra: 1 }), 'extra');
    assert.equal(checkArgs(S, { fitRef: 'a', nested: { k: 'v', z: 1 } }), 'nested.z');
  });
  test('type', () => {
    assert.equal(checkArgs(S, { fitRef: 5 }), 'fitRef');
    assert.equal(checkArgs(S, { fitRef: 'a', tolerance: 98.5 }), 'tolerance');
    assert.equal(checkArgs(S, { fitRef: 'a', tolerance: '98' }), 'tolerance');
    assert.equal(checkArgs(S, { fitRef: 'a', ratio: Number.NaN }), 'ratio');
    assert.equal(checkArgs(S, { fitRef: 'a', ratio: Infinity }), 'ratio');
    assert.equal(checkArgs(S, { fitRef: 'a', on: 1 }), 'on');
    assert.equal(checkArgs(S, { fitRef: 'a', tags: 'x' }), 'tags');
    assert.equal(checkArgs(S, { fitRef: 'a', nested: [] }), 'nested');
    assert.equal(checkArgs(S, { fitRef: 'a', nested: null }), 'nested');
  });
  test('enum, minimum, maximum, maxLength, maxItems', () => {
    assert.equal(checkArgs(S, { fitRef: 'a', mode: 'c' }), 'mode');
    assert.equal(checkArgs(S, { fitRef: 'a', tolerance: 89 }), 'tolerance');
    assert.equal(checkArgs(S, { fitRef: 'a', tolerance: 101 }), 'tolerance');
    assert.equal(checkArgs(S, { fitRef: 'a', tolerance: 90 }), null);
    assert.equal(checkArgs(S, { fitRef: 'a', tolerance: 100 }), null);
    assert.equal(checkArgs(S, { fitRef: '123456789' }), 'fitRef');
    assert.equal(checkArgs(S, { fitRef: '12345678' }), null);
    assert.equal(checkArgs(S, { fitRef: 'a', tags: ['a', 'b', 'c'] }), 'tags');
  });
  test('items: the path carries the index', () => {
    assert.equal(checkArgs(S, { fitRef: 'a', tags: ['ok', 'long'] }), 'tags[1]');
    assert.equal(checkArgs(S, { fitRef: 'a', tags: [1] }), 'tags[0]');
  });
  test('the first error in schema order wins', () => {
    assert.equal(checkArgs(S, { fitRef: 5, tolerance: 1 }), 'fitRef');
  });
  test('a schema keyword outside the subset throws, so a pack cannot use one by mistake', () => {
    assert.throws(() => checkArgs({ type: 'object', properties: { a: { type: 'string', pattern: 'x' } as unknown as ArgSchema } }, { a: 'x' }), /pattern/);
  });
  test('assertSchema walks the whole tree: an unsupported keyword anywhere throws, even where no args reach', () => {
    const bad = { type: 'object', properties: { a: { type: 'string', pattern: 'x' } } } as unknown as ArgSchema;
    assert.throws(() => assertSchema(bad), /pattern/);
    assert.throws(() => assertSchema({ type: 'array', items: { type: 'object', properties: { z: { type: 'string', format: 'x' } } } } as unknown as ArgSchema), /format/);
    assert.doesNotThrow(() => assertSchema(S));
  });
  test('an unknown or missing type, or additionalProperties as a schema, throws', () => {
    for (const s of [{ type: 'nul' }, {}, { type: 'object', properties: { a: {} } }]) {
      assert.throws(() => assertSchema(s as unknown as ArgSchema), /type/);
    }
    assert.throws(() => checkArgs({ type: 'nul' } as unknown as ArgSchema, 1), /type/);
    assert.throws(() => assertSchema({ type: 'object', additionalProperties: { type: 'string' } } as unknown as ArgSchema), /additionalProperties/);
  });
  test('prototype keys in args are plain data, not properties of the schema', () => {
    for (const k of ['__proto__', 'constructor', 'toString']) {
      const args = JSON.parse(`{"fitRef":"a","${k}":1}`) as unknown;
      assert.equal(checkArgs(S, args), k);
    }
  });
});
