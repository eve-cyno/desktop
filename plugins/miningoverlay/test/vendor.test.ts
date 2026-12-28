// The build vendors three files of packages/gamelog-state/src into src/vendor/gamelog-state/ (the page runs under script-src 'self', so no
// import of the package): the copies are the sources, byte for byte, and nothing else of the package ships.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // plugins/miningoverlay
const pkg = join(root, '..', '..', 'packages', 'gamelog-state', 'src');
const copy = join(root, 'src', 'vendor', 'gamelog-state');
const id = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id as string;
const dist = join(root, 'dist', id);
const VENDORED = ['mining.ts', 'time.ts', 'types.ts'];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}

test('the vendor copy is exactly mining.ts, time.ts and types.ts of packages/gamelog-state/src, byte for byte', () => {
  for (const f of VENDORED) assert.ok(existsSync(join(pkg, f)), `the package has ${f}`);
  assert.deepEqual(readdirSync(copy).sort(), VENDORED, 'the same three files, no other');
  for (const f of VENDORED) assert.ok(readFileSync(join(copy, f)).equals(readFileSync(join(pkg, f))), f);
});

test('the built folder ships the three compiled vendor files and nothing else of the package', () => {
  assert.ok(existsSync(dist), 'dist/<id> is missing: run scripts/build.mjs before this test');
  assert.deepEqual(readdirSync(join(dist, 'vendor', 'gamelog-state')).sort(), ['mining.js', 'time.js', 'types.js']);
  const shipped = walk(dist).map((p) => p.slice(dist.length + 1).replaceAll('\\', '/'));
  for (const name of ['index', 'status', 'combat']) assert.ok(!shipped.some((p) => p.endsWith(`/${name}.js`) && p.includes('gamelog-state')), name);
});

test('the shipped JavaScript carries no source comment (removeComments): the vendored comments name package test files', () => {
  assert.ok(/test\/mining\.test\.ts/.test(readFileSync(join(copy, 'mining.ts'), 'utf8')), 'the source still has the comment this guards against');
  for (const f of walk(dist).filter((p) => p.endsWith('.js'))) {
    const js = readFileSync(f, 'utf8');
    assert.ok(!js.includes('mining.test.ts'), f);
    assert.ok(!js.split('\n').some((l) => /^\s*(\/\/|\/\*|\*)/.test(l)), `${f}: a comment line`);
  }
});
