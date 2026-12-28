// Builds the package for its tests: the host's tsc, then this package's src and test lifted to build/.
//   node packages/gamelog-state/scripts/build.mjs && node --test 'packages/gamelog-state/build/test/*.test.js'
import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');

rmSync(join(root, 'build'), { recursive: true, force: true });
const r = spawnSync(process.execPath, [tsc, '-p', root], { stdio: 'inherit' });
if (r.status !== 0) { console.error('build: tsc failed'); process.exit(1); }

// The API types resolve to packages/plugin-api/src, so tsc roots the output at the repo: lift this package's part to build/.
const nested = join(root, 'build', 'packages', 'gamelog-state');
for (const d of ['src', 'test']) cpSync(join(nested, d), join(root, 'build', d), { recursive: true });
rmSync(join(root, 'build', 'packages'), { recursive: true, force: true });
console.log('build: packages/gamelog-state/build/');
