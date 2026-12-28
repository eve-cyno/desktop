// MANIFEST.json hashes every file that dist/ ships (all but itself), and the hashes match the files on disk.
//   node --test packages/industry-wasm/test/manifest.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { dist } from './helpers/engine.mjs';

const built = existsSync(join(dist, 'MANIFEST.json'));
const skip = built ? false : 'dist is not built (node scripts/build.mjs --skip-repro)';
const sha = (f) => createHash('sha256').update(readFileSync(join(dist, f))).digest('hex');

test('manifest: files covers every file in dist/ except MANIFEST.json, and each hash matches the disk', { skip }, () => {
  const m = JSON.parse(readFileSync(join(dist, 'MANIFEST.json'), 'utf8'));
  const onDisk = readdirSync(dist).filter((f) => f !== 'MANIFEST.json').sort();
  assert.deepEqual(Object.keys(m.files).sort(), onDisk);
  for (const f of onDisk) assert.equal(m.files[f], sha(f), f);
});
test('manifest: the module and wasm_exec hashes agree with the files map', { skip }, () => {
  const m = JSON.parse(readFileSync(join(dist, 'MANIFEST.json'), 'utf8'));
  assert.equal(m.files[m.module], m.moduleSha256);
  assert.equal(m.files[m.wasmExec], m.wasmExecSha256);
});
