// The package's test entry: typecheck (builds build/js for the tests), then every test file. The data-dependent tests (worker, goldens, ops)
// skip with a reason when dist/, the data checkout at the pinned commit or the SDE is missing; they never pass silently.
//   node scripts/test.mjs
//   REQUIRE_DATA=1 node scripts/test.mjs   a skipped test fails the run (for a machine that has the data; the default stays skip-with-reason)
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, args) => spawnSync(cmd, args, { cwd: pkg, stdio: 'inherit' }).status ?? 1;

const hostTsc = join(pkg, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');
const typecheck = existsSync(hostTsc) ? run(process.execPath, [hostTsc, '-p', 'tsconfig.json']) : run('tsc', ['-p', 'tsconfig.json']);
if (typecheck !== 0) process.exit(typecheck);
const files = readdirSync(join(pkg, 'test')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => join('test', f));
if (process.env.REQUIRE_DATA !== '1') process.exit(run(process.execPath, ['--test', ...files]));
const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: pkg, encoding: 'utf8', maxBuffer: 64 << 20 });
process.stdout.write(r.stdout ?? '');
process.stderr.write(r.stderr ?? '');
const skipped = Number(/^# skipped (\d+)/m.exec(r.stdout ?? '')?.[1] ?? 0);
if (skipped > 0) { console.error(`REQUIRE_DATA=1: ${skipped} test(s) skipped, the data-dependent tests must run`); process.exit(1); }
process.exit(r.status ?? 1);
