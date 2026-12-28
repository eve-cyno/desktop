// Opt-in load test (not part of the default unit gate; it loads the whole machine for several seconds). Run it after changes to
// validator.ts, contributions.ts or selftest-contributions.ts:  npm --prefix host run test:load   or   EVECYNO_LOAD_TESTS=1 ./test.sh --unit
// The timing-sensitive selftest-contributions (validator worker budget, breaker, fairness) must also pass on a machine under heavy CPU
// load, as when several checkouts run their gates at once.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';

const BURN_MS = 60_000; // each busy loop ends by itself, so an orphan cannot spin for long
const RUN_MS = 90_000; // deadline of the runs
const children = new Set<ChildProcess>();
const stopAll = () => { for (const b of children) b.kill('SIGKILL'); children.clear(); };
process.on('exit', stopAll); // normal end; a signal does not emit 'exit'
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { stopAll(); process.exit(128 + (os.constants.signals[sig] ?? 15)); });

const run = (file: string): Promise<{ code: number | null; signal: string | null; out: string }> => new Promise(resolve => {
  const c = spawn(process.execPath, [path.join(__dirname, file)], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(c);
  let out = '';
  c.stdout.on('data', d => { out += d; });
  c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => { out += '\nFAIL deadline: no result in time'; c.kill('SIGKILL'); }, RUN_MS);
  c.on('close', (code, signal) => { clearTimeout(t); children.delete(c); resolve({ code, signal, out }); });
});

async function main() {
  // One busy loop per available core, plus two concurrent copies of the selftest, which also compete with each other.
  for (let i = 0; i < os.availableParallelism(); i++) {
    children.add(spawn(process.execPath, ['-e', `const e=Date.now()+${BURN_MS};while(Date.now()<e);`], { stdio: 'ignore' }));
  }
  const runs = await Promise.all([run('selftest-contributions.js'), run('selftest-contributions.js')]);
  stopAll();
  let bad = 0;
  runs.forEach((r, i) => {
    if (r.code === 0) return;
    bad++;
    console.log(`FAIL run ${i + 1} exited ${r.code ?? 'by signal ' + r.signal}: ${r.out.split('\n').filter(l => /^FAIL|^SELFTEST FAILED /.test(l)).join(' | ') || r.out.slice(-300)}`);
  });
  console.log(`${bad ? 'SELFTEST_FAIL' : 'SELFTEST_PASS'} contributions-load${bad ? ` (${bad})` : ''}`);
  process.exit(bad ? 1 : 0);
}

void main();
