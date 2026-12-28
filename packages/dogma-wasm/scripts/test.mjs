// The unit tests of packages/dogma-wasm (test.sh and test.ps1 step dogma-wasm): compile the page side with the host's tsc into build/js (the tests import it),
// then run the four node:test files that need no native binary. The oracle (test/oracle.test.mjs) is its own step. Needs build/dist from scripts/build.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(pkg, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');
if (!existsSync(tsc)) { console.error('test: host/node_modules/typescript is missing: run npm ci in host/'); process.exit(1); }
const run = (args) => spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1;
if (run([tsc, '-p', join(pkg, 'tsconfig.json')]) !== 0) process.exit(1);
const files = ['client', 'manifest', 'worker', 'oracle-lib'].map(n => join(pkg, 'test', `${n}.test.mjs`));
process.exit(run(['--test', ...files]));
