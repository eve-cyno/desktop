// The build vendors packages/gamelog-state/src into src/vendor/gamelog-state/ (the page runs under script-src 'self', so no import of the package): the copy is the source, byte for byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // plugins/multiclient
const pkg = join(root, '..', '..', 'packages', 'gamelog-state', 'src');
const copy = join(root, 'src', 'vendor', 'gamelog-state');
const ts = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.ts')).sort();

test('vendor copy equals packages/gamelog-state/src byte for byte', () => {
  const files = ts(pkg);
  assert.ok(files.includes('index.ts') && files.includes('status.ts'), 'the package has its sources');
  assert.deepEqual(ts(copy), files, 'the same file list');
  for (const f of files) assert.ok(readFileSync(join(copy, f)).equals(readFileSync(join(pkg, f))), f);
});
