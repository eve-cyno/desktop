import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { roamLayerState, supportsAreas } from '../src/logic/mapservice.js';

test('a Map of 1.2.0 or newer inside major 1 draws areas; older, another major and no version do not', () => {
  for (const v of ['1.2.0', '1.2.3', '1.3.0', '1.10.0', '1.2.0-beta.1']) assert.equal(supportsAreas(v), true, v);
  for (const v of ['1.0.0', '1.1.0', '1.1.9', '2.0.0', '2.2.0', '2.5.1', '3.9.0', '0.9.0', '', 'x', '1.2', undefined]) assert.equal(supportsAreas(v), false, String(v));
});

test('the Map plugin of this build provides a version that draws areas', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const map = JSON.parse(readFileSync(join(root, '..', 'map', 'plugin.json'), 'utf8'));
  assert.equal(supportsAreas(map.contributes.services.find((s: { id: string }) => s.id === 'evecyno.map').version), true);
});

test('the Roam layer state: a Map older than 1.2.0, of another major or without a version reads as missing, whatever the writer says', () => {
  assert.equal(roamLayerState(true, '1.1.9', 'ok'), 'missing');
  assert.equal(roamLayerState(true, '1.2.0', 'ok'), 'ok');
  assert.equal(roamLayerState(true, undefined, 'ok'), 'missing');
  assert.equal(roamLayerState(true, '2.0.0', 'ok'), 'missing');
  assert.equal(roamLayerState(true, '2.3.0', 'ok'), 'missing');
  assert.equal(roamLayerState(true, '1.2.0', 'missing'), 'missing', 'the writer can still say missing');
  assert.equal(roamLayerState(false, '1.2.0', 'ok'), 'missing', 'no host services');
});
