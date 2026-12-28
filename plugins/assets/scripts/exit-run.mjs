// Shared runner for the milestone exit scripts (m1-exit.mjs, m2-exit.mjs).
// runExit({ title, criteria, extra }): builds once, runs each criterion's test files with node --test and prints one line per criterion.
// PASS: every test file of the criterion passed. FAIL: a test failed (exit code 1 at the end). NOT BUILT: a test file is missing; it fails the run too (a renamed or deleted criterion file must not pass unseen).
// A criterion is { name, files: [<test name without .test.js>], large?: true } or { name, run: async () => string | void } (throws = FAIL).
// Test processes run in the time zone Pacific/Auckland unless the caller sets TZ, as in test.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = join(root, '..', '..');
const buildDir = join(root, 'build', 'test');
const env = { ...process.env, TZ: process.env.TZ || 'Pacific/Auckland' };

export async function runExit({ title, criteria }) {
  const b = spawnSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit', env });
  if (b.status !== 0) { console.error(`${title}: build failed`); process.exit(1); }

  let failed = false;
  const lines = [];
  for (const c of criteria) {
    if (c.run) {
      try { const note = await c.run(); lines.push(`PASS  ${c.name}${note ? `  [${note}]` : ''}`); }
      catch (e) { failed = true; lines.push(`FAIL  ${c.name}  [${e && e.message ? e.message : e}]`); }
      continue;
    }
    const paths = c.files.map(f => join(buildDir, `${f}.test.js`));
    const names = c.files.map(f => `${f}.test`).join(', ');
    if (paths.some(p => !existsSync(p))) { failed = true; lines.push(`NOT BUILT  ${c.name}  [${names}]`); continue; }
    const args = ['--test', ...(c.large ? ['--test-concurrency=1'] : ['--test-timeout=60000']), ...paths];
    const r = spawnSync(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit'], env });
    const ok = r.status === 0;
    if (!ok) failed = true;
    lines.push(`${ok ? 'PASS' : 'FAIL'}  ${c.name}  [${names}]`);
  }
  console.log(`\n${title}`);
  for (const l of lines) console.log(l);
  process.exit(failed ? 1 : 0);
}
