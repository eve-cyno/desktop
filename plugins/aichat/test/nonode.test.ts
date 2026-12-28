import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeUses } from './nonode.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}

test('src uses nothing that only exists in Node', () => {
  const found = walk(join(root, 'src')).filter((f) => /\.[cm]?tsx?$/.test(f)).flatMap((f) => nodeUses(readFileSync(f, 'utf8')).map((v) => `${f}: ${v}`));
  assert.deepEqual(found, []);
});

const mustCatch: Record<string, string> = {
  'node: import': `import { join } from 'node:path';`,
  'Buffer': `const n = Buffer.byteLength(s);`,
  'process.env': `const e = process.env.X;`,
  'require': `const f = require('x');`,
};
const mustPass: Record<string, string> = {
  'type import of the API': `import type { EveCyno } from '@eve-cyno/plugin-api';`,
  'globalThis': `const r = globalThis.eveCyno;`,
};
for (const [name, src] of Object.entries(mustCatch)) test(`nonode catches: ${name}`, () => assert.ok(nodeUses(src).length > 0, src));
for (const [name, src] of Object.entries(mustPass)) test(`nonode passes: ${name}`, () => assert.deepEqual(nodeUses(src), [], src));
