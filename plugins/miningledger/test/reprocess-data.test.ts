import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REPROCESS, MATERIALS } from '../src/reprocess.generated.js';
import { ORES } from '../src/ores.generated.js';

const id = (name: string): number => ORES.find((o) => o.name === name)!.typeId;

test('every entry has the fixed yield, a portion, and materials named in MATERIALS', () => {
  const keys = Object.keys(REPROCESS).map(Number);
  assert.ok(keys.length > 150, `entries: ${keys.length}`);
  for (const k of keys) {
    const e = REPROCESS[k]!;
    assert.equal(e.yieldPpb, 906281056, String(k));
    assert.ok(Number.isInteger(e.portion) && e.portion >= 1, String(k));
    assert.ok(e.materials.length > 0, String(k));
    for (const [m, q] of e.materials) {
      assert.ok(typeof MATERIALS[m] === 'string' && MATERIALS[m] !== '', `material ${m}`);
      assert.ok(Number.isInteger(q) && q > 0, `${k} qty`);
    }
  }
});

test('Veldspar: portion 100, Tritanium 400; Blue Ice: portion 1', () => {
  assert.deepEqual(REPROCESS[1230]!.materials, [[34, 400]]);
  assert.equal(REPROCESS[1230]!.portion, 100);
  assert.equal(REPROCESS[id('Blue Ice')]!.portion, 1);
  assert.equal(MATERIALS[34], 'Tritanium');
});

test('every entry is a ledger type; no gas', () => {
  const known = new Map(ORES.map((o) => [o.typeId, o]));
  for (const k of Object.keys(REPROCESS).map(Number)) {
    const o = known.get(k);
    assert.ok(o, `type ${k} not in ORES`);
    assert.notEqual(o.group, 'gas', o.name);
  }
});

test('types without materials or with an unpublished skill are absent', () => {
  const absent = [49787, 49789, 50015, 28617, 28626, 28627, 28628, 60771, 72935, 77118, 77418, 77524];
  for (const t of absent) assert.equal(REPROCESS[t], undefined, String(t));
  for (const o of ORES) if (o.group === 'gas') assert.equal(REPROCESS[o.typeId], undefined, o.name);
});

test('generated headers carry the dump date and never the old hard-coded build', () => {
  for (const f of ['ores.generated.ts', 'reprocess.generated.ts']) {
    const head = readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf8').split('\n').slice(0, 6).join('\n');
    assert.match(head, /latest dump as of 2026-12-17/, f);
    assert.doesNotMatch(head, /3662168/, f);
  }
});
