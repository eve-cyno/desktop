// The revoked-sign-in sentences name the host page exactly as the host labels it: Settings, section "Characters".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as T from '../src/strings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const hostSettings = readFileSync(join(root, 'host', 'renderer-src', 'settings.ts'), 'utf8');
const hostLabel = /id: 'characters', label: '([^']+)'/.exec(hostSettings)?.[1];

test('the host labels its Characters section "Characters" (the tie below reads this label)', () => {
  assert.equal(hostLabel, 'Characters');
  assert.match(hostSettings, /order is fixed: Characters,/);
});

test('S03 and S37 re-authorise sentences name the host page by its label, under Settings', () => {
  const page = `Settings > ${hostLabel}`;
  assert.equal(T.S03.needsReauthNote('Dask Morrow'), `Re-authorise Dask Morrow in ${page}. Its data is read after that.`);
  assert.equal(T.S37.noteReauth('Dask Morrow'), `Re-authorise Dask Morrow in ${page}.`);
  assert.doesNotMatch(T.S03.needsReauthNote('X') + T.S37.noteReauth('X'), /Characters page/);
});
