// Runs the built tests (build/test/*.test.js). Default: the fast suite, every file but *.large.test.js.
//   node plugins/assets/scripts/test.mjs            the fast suite
//   node plugins/assets/scripts/test.mjs --large    the large tests only, one at a time (timeout 1200, --test-concurrency=1)
// Build first (node plugins/assets/scripts/build.mjs). Run both under the memory cap:
//   systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 node plugins/assets/scripts/test.mjs
// The fast suite runs 8 files at once (--test-concurrency=8): the node default (one per core, ~31 files on 32 cores) peaks above that 2G cap.
// Test processes run in the time zone Pacific/Auckland unless the caller sets TZ, so a local-time bug shows on a UTC machine.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'test');
const large = process.argv.includes('--large');
const files = readdirSync(dir).filter(f => f.endsWith('.test.js') && f.endsWith('.large.test.js') === large).sort().map(f => join(dir, f));
if (files.length === 0) { console.error(`test: no ${large ? 'large ' : ''}test files in build/test (build first)`); process.exit(1); }
// A hanging test fails after 60 s with its name instead of stalling its file until the outer `timeout` kills the whole run (found by mutation checks).
const args = ['--test', ...(large ? ['--test-concurrency=1'] : ['--test-concurrency=8', '--test-timeout=60000']), ...files];
process.exit(spawnSync(process.execPath, args, { stdio: 'inherit', env: { ...process.env, TZ: process.env.TZ || 'Pacific/Auckland' } }).status ?? 1);
