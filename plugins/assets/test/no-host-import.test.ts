// The path alias for `@eve-cyno/host` exists for tests only: a plugin file that imports it would not load in the shipped page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // plugins/assets (build/test -> build -> assets)

function files(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : files(p)) : /\.(ts|js|mjs)$/.test(n) ? [p] : []; });
}

test('no file under plugins/assets/src or build/src imports @eve-cyno/host', () => {
  const list = [...files(join(root, 'src')), ...files(join(root, 'build', 'src'))];
  assert.ok(list.length > 20, 'it found the sources');
  const bad = list.filter((f) => /['"]@eve-cyno\/host(\/|['"])/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});
