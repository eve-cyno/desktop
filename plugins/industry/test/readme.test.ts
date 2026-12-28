// README "Data kept" names what the store holds now: the schema number, and the two stored fields that say something about the player.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA_VERSION } from '../src/store/schema.js';

test('README: "Data kept" names the schema of this build, the marked total and the stored pilot name', () => {
  const readme = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'README.md'), 'utf8');
  const kept = readme.split('\n').find((l) => l.startsWith('Data kept.')) ?? '';
  assert.deepEqual([...kept.matchAll(/schema[- ](\d+)/g)].map((m) => Number(m[1])).filter((n) => n !== SCHEMA_VERSION), [], 'no other schema number');
  for (const part of [`at schema ${SCHEMA_VERSION}`, '`summary.costLacks`', '`input.assignmentUnit[].member`']) assert.ok(kept.includes(part), part);
});
