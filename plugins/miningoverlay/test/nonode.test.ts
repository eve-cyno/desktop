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
  'Buffer': `const n = Buffer.byteLength(s);`,
  'Buffer type use': `let b: Buffer;`,
  'process.env': `const e = process.env.X;`,
  'process optional': `process?.exit();`,
  'require': `const f = require('x');`,
  '__dirname': `join(__dirname, 'a');`,
  '__filename': `const f = __filename;`,
  'node: import': `import { join } from 'node:path';`,
  'fs import': `import { readFileSync } from "fs";`,
  'path import': `import path from 'path';`,
  'os import': `import os from 'os';`,
  'fs/promises': `import { readFile } from 'fs/promises';`,
  'side-effect node import': `import 'node:fs';`,
  'dynamic node import': `const m = await import('node:fs');`,
  'multi-line': `import {\n a,\n} from 'node:os';`,
  'setImmediate': `setImmediate(() => {});`,
  'process bracket': `const e = process['env'];`,
  'module.exports': `module.exports = {};`,
  'global object': `global.foo = 1;`,
};
const mustPass: Record<string, string> = {
  'plain code': `export const x = 1;\nconst s = 'hello';`,
  'local import': `import { x } from './fs.js';`,
  'Buffer in a line comment': `// not Buffer.byteLength here\nconst a = 1;`,
  'process in a block comment': `/* process.exit() and require('x') */ const a = 1;`,
  'words that contain the names': `const buffered = 1; const processed = 2; const reprocess = (x) => x; const path2 = 3;`,
  'type import of the API': `import type { EveCyno } from '@eve-cyno/plugin-api';`,
  'a property called process': `const job = { run() {} }; job.processing = 1;`,
  'globalThis': `const r = globalThis.eveCyno; const g = globalThis as unknown;`,
  'a word ending in global': `const isGlobal = 1; const x = { global: 1 }; x.global;`,
  'setTimeout': `setTimeout(() => {}, 5); const c = new BroadcastChannel('x');`,
};
for (const [name, src] of Object.entries(mustCatch)) test(`nonode catches: ${name}`, () => assert.ok(nodeUses(src).length > 0, src));
for (const [name, src] of Object.entries(mustPass)) test(`nonode passes: ${name}`, () => assert.deepEqual(nodeUses(src), [], src));
