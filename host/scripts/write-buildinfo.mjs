// Usage: node scripts/write-buildinfo.mjs <test|product> [outDir]
// Overwrites dist/buildinfo.js (compiled from src/buildinfo.ts) so the build kind is fixed after tsc ran.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const kind = process.argv[2];
if (kind !== 'test' && kind !== 'product') {
  console.error('usage: write-buildinfo.mjs <test|product>');
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
// The optional third argument is a directory to write into instead of dist/ (the packaging selftest renders the product form there).
const out = path.join(process.argv[3] ?? path.join(here, '..', 'dist'), 'buildinfo.js');
// the test public keys are written here, in test builds only. A product build keeps both lists empty, so the product bundle never holds them.
const pubLine = (name) => fs.readFileSync(path.join(here, '..', 'test', 'keys', name), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('untrusted comment:'))[0];
const rel = kind === 'test' ? [pubLine('test-release.pub')] : [];
const idx = kind === 'test' ? [pubLine('test-index.pub')] : [];
fs.writeFileSync(out, `"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.TEST_BUILD = ${kind === 'test'};\nexports.TEST_RELEASE_KEYS = ${JSON.stringify(rel)};\nexports.TEST_INDEX_KEYS = ${JSON.stringify(idx)};\n`);
console.log(`buildinfo: TEST_BUILD=${kind === 'test'}`);
