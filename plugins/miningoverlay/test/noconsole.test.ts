// No data in logs: the plugin never touches the console. Its sources name no `console` (any reference, so an alias is caught too), and
// the built folder (pages, CSS, compiled code, the vendored package) holds the word nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './nonode.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test/ -> the plugin root
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const usesConsole = (text: string): boolean => /\bconsole\b/.test(stripComments(text));

test('src/** names no console', () => {
  const files = walk(join(root, 'src')).filter((f) => f.endsWith('.ts'));
  assert.ok(files.some((f) => f.endsWith('host.ts')), 'the scan sees src/');
  assert.deepEqual(files.filter((f) => usesConsole(readFileSync(f, 'utf8'))).map((f) => relative(root, f)), []);
});

test('the built folder holds no console', () => {
  const id = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id as string;
  const dist = join(root, 'dist', id);
  assert.ok(existsSync(dist), 'dist/<id> is missing: run scripts/build.mjs before this test');
  const files = walk(dist);
  assert.ok(files.some((f) => f.endsWith('.js')), 'the built folder has compiled code');
  assert.deepEqual(files.filter((f) => /\bconsole\b/.test(readFileSync(f, 'utf8'))).map((f) => relative(dist, f)), []);
});

const mustCatch: Record<string, string> = {
  'console.log': `console.log(e.characterId);`,
  'bracket access': `console['warn'](x);`,
  'through globalThis': `globalThis.console.error(x);`,
  'an alias': `const c = console; c.info(x);`,
  'destructured': `const { debug } = console;`,
};
const mustPass: Record<string, string> = {
  'a line comment': `// console.log(x) was here\nconst a = 1;`,
  'a block comment': `/* never console.log */ const a = 1;`,
  'words that contain it': `const consoleLike = 1; const myconsole = 2;`,
};
for (const [name, src] of Object.entries(mustCatch)) test(`noconsole catches: ${name}`, () => assert.ok(usesConsole(src), src));
for (const [name, src] of Object.entries(mustPass)) test(`noconsole passes: ${name}`, () => assert.ok(!usesConsole(src), src));
