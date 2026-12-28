import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { violations } from './nohost.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}

test('src imports nothing from host or electron', () => {
  const found = walk(join(root, 'src')).filter((f) => /\.[cm]?tsx?$/.test(f)).flatMap((f) => violations(readFileSync(f, 'utf8')).map((v) => `${f}: ${v}`));
  assert.deepEqual(found, []);
});

test('only host.ts reads the eveCyno global', () => {
  const strip = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const found = walk(join(root, 'src')).filter((f) => /\.[cm]?tsx?$/.test(f) && !/[/\\]host\.ts$/.test(f)).filter((f) => /\beveCyno\b/.test(strip(readFileSync(f, 'utf8'))));
  assert.deepEqual(found, []);
  assert.ok(/\beveCyno\b/.test(strip("const x = (globalThis as any).eveCyno;")), 'the scan sees a global read');
  assert.ok(!/\beveCyno\b/.test(strip("// eveCyno in a comment\nconst x: EveCyno = y;")));
});

const mustCatch: Record<string, string> = {
  'bare import': `import 'electron';`,
  'named import': `import { app } from "electron";`,
  'require': `const e = require('electron');`,
  'dynamic import': `const e = await import('electron');`,
  'template-literal dynamic import': 'const e = await import(`electron`);',
  'template-literal from': 'import { app } from `electron`;',
  'relative into host': `import { x } from '../../host/src/manifest';`,
  'export star from host': `export * from '../../host/src/index.js';`,
  'export named from host': `export { a } from "../host/x";`,
  'multi-line import from host': `import {\n  a,\n  b,\n} from '../../host/y';`,
  'value import of the API package': `import { x } from '@eve-cyno/plugin-api';`,
  'value re-export of the API package': `export { X } from '@eve-cyno/plugin-api';`,
  'export star of the API package': `export * from '@eve-cyno/plugin-api';`,
  'mixed inline type and value': `import { type A, B } from '@eve-cyno/plugin-api';`,
  'default import of the API package': `import api from '@eve-cyno/plugin-api';`,
  'dynamic import of the API package as a value': `const a = await import('@eve-cyno/plugin-api');`,
};
const mustPass: Record<string, string> = {
  'import type': `import type { EveCyno } from '@eve-cyno/plugin-api';`,
  'export type from the API package': `export type { EveCyno } from '@eve-cyno/plugin-api';`,
  'inline type specifier': `import { type A } from '@eve-cyno/plugin-api';`,
  'all inline type specifiers': `import { type A, type B } from '@eve-cyno/plugin-api';`,
  'type-position import()': `const f: () => import('@eve-cyno/plugin-api').EveCyno = () => g;`,
  'node builtin and local file': `import { join } from 'node:path';\nimport { x } from './local.js';`,
};

for (const [name, src] of Object.entries(mustCatch)) test(`detector catches: ${name}`, () => assert.ok(violations(src).length > 0, src));
for (const [name, src] of Object.entries(mustPass)) test(`detector passes: ${name}`, () => assert.deepEqual(violations(src), [], src));
