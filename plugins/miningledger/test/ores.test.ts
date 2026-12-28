import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORES } from '../src/ores.generated.js';
import { oreInfo } from '../src/ores.js';

test('table rows are well formed', () => {
  assert.ok(ORES.length >= 60, `rows: ${ORES.length}`);
  for (const r of ORES) {
    assert.ok(r.volume > 0, r.name);
    assert.ok(Number.isInteger(r.typeId) && r.typeId > 0, r.name);
  }
  assert.equal(new Set(ORES.map((r) => r.name)).size, ORES.length);
});

test('oreInfo finds ore grades and ice', () => {
  assert.equal(oreInfo('Veldspar')?.group, 'ore');
  // The current SDE names grades 'II-Grade' etc.; the old 'Dense'/'Concentrated' names are gone.
  assert.ok(oreInfo('Veldspar II-Grade'));
  assert.ok(oreInfo('Veldspar III-Grade'));
  assert.equal(oreInfo('Dense Veldspar'), null);
  assert.equal(oreInfo('Blue Ice IV-Grade')?.group, 'ice');
});

test('oreInfo is exact and case-sensitive', () => {
  assert.equal(oreInfo('Nonesuch'), null);
  assert.equal(oreInfo('veldspar'), null);
  assert.equal(oreInfo(' Veldspar'), null);
});
