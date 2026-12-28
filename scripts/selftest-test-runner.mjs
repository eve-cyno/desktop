// selftest-test-runner: the flag parser of test.sh (scripts/test-args.sh, sourced with stub arguments) and the order of test.sh's top
// (flags, --list and --only errors come before the memory cap, the lock and the no-names stamp). No real step runs here.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_STEPS, PERF_STEPS as PERF_EXPORT, STANDALONE } from './select-steps.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
let checks = 0; // for the end line the runner requires (see host/src/selfcheck.ts)
const check = (name, ok, detail = '') => { checks++; if (!ok) fails.push(`${name}${detail ? `: ${detail}` : ''}`); };
const testSh = fs.readFileSync(path.join(root, 'test.sh'), 'utf8');
const argsSh = fs.readFileSync(path.join(root, 'scripts', 'test-args.sh'), 'utf8');

// args(...a): source the parser, run it, print the variables it sets as k=v pairs. env: extra environment.
const FIELDS = 'u=$want_unit g=$want_gui h=$want_headless d=$want_desktop c=$CHANGED base=$CHANGED_BASE nc=$NO_CACHE list=$LIST help=$HELP only=$ONLY onlylist=$ONLY_LIST perf=$PERF';
const parse = (a, env = {}) => {
  const r = spawnSync('bash', ['-c', `. scripts/test-args.sh; parse_test_args "$@"; echo "rc=$? ${FIELDS}"`, '_', ...a], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  const out = Object.fromEntries((r.stdout.trim().split(' ') ?? []).map(kv => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
  return { ...out, stderr: r.stderr };
};
const args = (...a) => parse(a);

// --- parse_test_args -------------------------------------------------------------------------------------------------
let p = args();
check('no flags: rc 0, both groups unset (finish_flags decides later)', p.rc === '0' && p.u === '0' && p.g === '0' && p.c === '0' && p.nc === '0' && p.list === '0' && p.only === '0', JSON.stringify(p));
p = args('--unit', '--gui', '--headless', '--no-cache');
check('--unit --gui --headless --no-cache set the four', p.rc === '0' && p.u === '1' && p.g === '1' && p.h === '1' && p.nc === '1', JSON.stringify(p));
p = args('--changed');
check('--changed alone: CHANGED=1, base empty (chosen later)', p.rc === '0' && p.c === '1' && p.base === '', JSON.stringify(p));
p = args('--changed', 'HEAD~2');
check('--changed HEAD~2: base HEAD~2', p.rc === '0' && p.c === '1' && p.base === 'HEAD~2', JSON.stringify(p));
p = args('--changed', '--unit');
check('--changed --unit: base empty, unit 1', p.rc === '0' && p.c === '1' && p.base === '' && p.u === '1', JSON.stringify(p));
p = args('--bogus');
check('--bogus: rc 2 and a reason on stderr', p.rc === '2' && p.stderr.startsWith('test.sh: ') && p.stderr.includes('--bogus'), JSON.stringify(p));
check('TEST_NO_CACHE=1 sets NO_CACHE', parse([], { TEST_NO_CACHE: '1' }).nc === '1');
check('TEST_NO_CACHE=0 does not', parse([], { TEST_NO_CACHE: '0' }).nc === '0');
check('TEST_NO_CACHE empty does not', parse([], { TEST_NO_CACHE: '' }).nc === '0');
check('--list sets LIST', args('--list').list === '1');
const nightly = a => spawnSync('bash', ['-c', `. scripts/test-args.sh; parse_test_args ${a}; echo "$NIGHTLY"`], { cwd: root, encoding: 'utf8' }).stdout.trim();
check('--nightly sets NIGHTLY, off by default', nightly('--nightly') === '1' && nightly('--unit') === '0');
check('-h and --help set HELP', args('-h').help === '1' && args('--help').help === '1');

// --- --only, --desktop, only_groups, finish_flags, summary_marker ----------------------------------------------------
p = args('--only', 'ui-shell');
check('--only ui-shell: ONLY=1 ONLY_LIST=ui-shell', p.rc === '0' && p.only === '1' && p.onlylist === 'ui-shell', JSON.stringify(p));
check('--desktop sets want_desktop', args('--desktop').d === '1');
for (const bad of [['--only'], ['--only', '--unit'], ['--only', 'a', '--changed'], ['--changed', '--only', 'a'], ['--only', 'a', '--gui'], ['--unit', '--only', 'a'], ['--desktop', '--headless']]) {
  const b = args(...bad);
  check(`${bad.join(' ')}: rc 2 with a reason`, b.rc === '2' && b.stderr.startsWith('test.sh: '), JSON.stringify(b));
}
check('--only with --unit says it picks its groups itself', args('--only', 'a', '--unit').stderr.includes('--only picks its groups itself'));
const fn = (script, env = {}) => spawnSync('bash', ['-c', `. scripts/test-args.sh; ${script}`], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } }).stdout.trim();
const grp = sel => fn(`want_unit=0 want_gui=0; only_groups " ${sel} " "a b fake-eve c"; echo "u=$want_unit g=$want_gui"`);
check('only_groups: a is the unit group', grp('a') === 'u=1 g=0', grp('a'));
check('only_groups: c is the GUI group', grp('c') === 'u=0 g=1', grp('c'));
check('only_groups: fake-eve itself is the GUI group', grp('fake-eve') === 'u=0 g=1', grp('fake-eve'));
check('only_groups: a and c are both', grp('a c') === 'u=1 g=1', grp('a c'));
const fin2 = (flags, u, g) => fn(`parse_test_args ${flags}; want_unit=${u} want_gui=${g}; finish_flags; echo "u=$want_unit g=$want_gui h=$want_headless"`);
check('finish_flags: --only with gui -> headless', fin2('--only x', 0, 1) === 'u=0 g=1 h=1', fin2('--only x', 0, 1));
check('finish_flags: --only --desktop with gui -> not headless', fin2('--only x --desktop', 0, 1) === 'u=0 g=1 h=0', fin2('--only x --desktop', 0, 1));
check('finish_flags: --only unit only -> not headless', fin2('--only x', 1, 0) === 'u=1 g=0 h=0', fin2('--only x', 1, 0));
check('finish_flags: --changed -> both groups, headless', fin2('--changed', 0, 0) === 'u=1 g=1 h=1', fin2('--changed', 0, 0));
check('finish_flags: plain -> both groups, not headless', fin2('', 0, 0) === 'u=1 g=1 h=0', fin2('', 0, 0));
check('finish_flags: --headless stays', fin2('--headless', 0, 0) === 'u=1 g=1 h=1', fin2('--headless', 0, 0));
check('summary_marker: --changed', fn('CHANGED=1 ONLY=0; summary_marker') === '(--changed: the merge check, not the full gate)');
check('summary_marker: --only', fn('CHANGED=0 ONLY=1; summary_marker') === '(--only: not a gate)');
check('summary_marker: plain is empty', fn('CHANGED=0 ONLY=0; summary_marker; echo x') === 'x');
// --- one long run per lane branch ------------------------------------------------------------------------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-longrun-'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.mkdirSync(path.join(dir, 'tmp', 'test-cache'), { recursive: true });
  fs.copyFileSync(path.join(root, 'test.sh'), path.join(dir, 'test.sh'));
  fs.chmodSync(path.join(dir, 'test.sh'), 0o755);
  fs.copyFileSync(path.join(root, 'scripts', 'test-args.sh'), path.join(dir, 'scripts', 'test-args.sh'));
  // the stub ends the run where --headless would start Xvfb: "RAN" means the run was let through
  fs.writeFileSync(path.join(dir, 'scripts', 'headless.sh'), '#!/bin/sh\necho RAN\n', { mode: 0o755 });
  const env = { ...process.env, EVECYNO_NO_CAP: '1' };
  for (const k of ['EVECYNO_HEADLESS', 'EVECYNO_HEADLESS_XVFB_PID', 'EVECYNO_CAPPED', 'GIT_DIR', 'GIT_WORK_TREE']) delete env[k];
  spawnSync('git', ['init', '-q', '-b', 'wt/x'], { cwd: dir, env });
  const record = path.join(dir, 'tmp', 'test-cache', 'long-run');
  const run = (...a) => spawnSync('./test.sh', a, { cwd: dir, encoding: 'utf8', env });
  const ran = r => r.status === 0 && r.stdout.includes('RAN');
  const refused = r => r.status === 2 && !r.stdout.includes('RAN') && r.stderr.includes('already had its long run');
  check('long run: the first one on wt/x runs', ran(run('--changed')));
  // record_long_run writes what long_run_refusal reads
  fs.writeFileSync(path.join(dir, 'tmp', 'timings.tsv'), 'npm-ci\t3.0\tPASS\nui-shell\t9.0\tFAIL\nbuild-host\t2.0\tFAIL\nno-names\t1.0\tFAIL\nnot-a-step\t1.0\tFAIL\n');
  const rec = (branch, timings) => spawnSync('bash', ['-c', `. scripts/test-args.sh; parse_test_args --unit; finish_flags; record_long_run "$1" "$2" 0123456789abcdef "$3" "npm-ci build-host ui-shell no-names"`, '_', record, branch, timings], { cwd: dir, encoding: 'utf8', env });
  rec('main', 'tmp/timings.tsv');
  check('long run: main records nothing', !fs.existsSync(record));
  rec('wt/x', 'tmp/timings.tsv');
  let r = run('--changed');
  check('long run: a second --changed is refused and names the failed steps', refused(r) && r.stderr.includes('./test.sh --only ui-shell,build-host ') && r.stderr.includes('(--unit at 0123456789ab') && r.stderr.includes('--again'), `${r.status} ${r.stdout} ${r.stderr}`);
  r = run('--gui', '--headless');
  check('long run: a second GUI run is refused too', refused(r), `${r.status} ${r.stdout} ${r.stderr}`);
  r = run('--again', '--changed');
  check('long run: --again runs it', ran(r), `${r.status} ${r.stdout} ${r.stderr}`);
  const say = (flags, branch = 'wt/x') => spawnSync('bash', ['-c', `. scripts/test-args.sh; parse_test_args ${flags}; finish_flags; long_run_refusal "$1" "$2"`, '_', record, branch], { cwd: dir, encoding: 'utf8', env }).stdout;
  for (const f of ['', '--unit', '--changed HEAD']) check(`long run: "${f || 'full'}" is refused`, say(f).includes('already had its long run'), say(f));
  for (const f of ['--only ui-shell', '--perf', '--again', '--again --unit']) check(`long run: "${f}" is not refused`, say(f) === '', say(f));
  check('long run: another branch is not refused', say('--unit', 'wt/y') === '' && say('--unit', 'main') === '' && say('--unit', '') === '');
  rec('wt/x', 'tmp/none.tsv');
  check('long run: nothing failed: the refusal points at the tests of the touched files', say('--unit').includes('the tests of the files you touched'), say('--unit'));
  check('long run: test.sh records after its SUMMARY, not for --only or --perf', /\nif \(\( ! ONLY && ! PERF && [^\n]*\)\); then\n  record_long_run /.test(testSh) && testSh.indexOf('echo "SUMMARY') < testSh.indexOf('  record_long_run '));
  fs.rmSync(dir, { recursive: true, force: true });
}
// --only errors exit before the cap, the lock and the stamp (spawned with the cap off; the stamp mtime must not move)
{
  const stamp = path.join(root, 'tmp', '.run-start');
  const mtime = () => { try { return fs.statSync(stamp).mtimeMs; } catch { return null; } };
  const before = mtime();
  for (const [name, want] of [['nope', 'valid steps:'], ['sb-all-kinds', 'full gate'], ['no-names', 'full gate']]) {
    const r = spawnSync('./test.sh', ['--only', name], { cwd: root, encoding: 'utf8', env: { ...process.env, EVECYNO_NO_CAP: '1' } });
    check(`./test.sh --only ${name}: exit 2 and "${want}" on stderr`, r.status === 2 && r.stderr.includes(want), `${r.status} ${r.stderr.slice(0, 100)}`);
  }
  check('--only errors leave tmp/.run-start alone', mtime() === before, `${before} -> ${mtime()}`);
}

// --- --perf ---------------------------------------------------------------------------------------------------
check('--perf sets PERF', args('--perf').rc === '0' && args('--perf').perf === '1');
for (const bad of [['--perf', '--changed'], ['--perf', '--only', 'x'], ['--only', 'x', '--perf'], ['--perf', '--unit'], ['--perf', '--gui']]) {
  const b = args(...bad);
  check(`${bad.join(' ')}: rc 2 with a reason`, b.rc === '2' && b.stderr.startsWith('test.sh: '), JSON.stringify(b));
}
check('--perf: finish_flags leaves the desktop (h=0)', fin2('--perf', 0, 0) === 'u=1 g=1 h=0', fin2('--perf', 0, 0));
check('--perf --headless: h=1', fin2('--perf --headless', 0, 0) === 'u=1 g=1 h=1', fin2('--perf --headless', 0, 0));
check('summary_marker: --perf', fn('CHANGED=0 ONLY=0 PERF=1; summary_marker') === '(--perf)');

// --- help covers every flag the parser accepts -----------------------------------------------------------------------
const help = spawnSync('./test.sh', ['--help'], { cwd: root, encoding: 'utf8', env: { ...process.env, EVECYNO_NO_CAP: '1' } });
check('./test.sh --help exits 0', help.status === 0, `${help.status} ${help.stderr.slice(0, 80)}`);
const flags = [...argsSh.matchAll(/(--[a-z][a-z-]*)\)/g)].map(m => m[1]).filter(f => f !== '--help');
check('test-args.sh has flag labels', flags.length >= 6, flags.join());
for (const f of new Set(flags)) check(`--help names ${f}`, help.stdout.includes(f));

// --- ./test.sh --list ------------------------------------------------------------------------------------------------
const list = spawnSync('./test.sh', ['--list'], { cwd: root, encoding: 'utf8', env: { ...process.env, EVECYNO_NO_CAP: '1' } });
const sel = spawnSync('node', ['scripts/select-steps.mjs', '--list'], { cwd: root, encoding: 'utf8' });
check('./test.sh --list exits 0 with the selector list', list.status === 0 && list.stdout === sel.stdout && sel.stdout.length > 0, `${list.status} ${list.stderr.slice(0, 80)}`);

// --- order at the top of test.sh: nothing with a side effect before the flags are known -------------
const at = s => testSh.indexOf(s);
const after = at('parse_test_args "$@"');
const listExit = at('select-steps.mjs --list');
check('test.sh calls parse_test_args', after > 0);
check('test.sh runs --list', listExit > after);
for (const later of ['systemd-run --user', 'RUN_STAMP=', 'flock -n 9']) check(`test.sh: ${later} comes after parse_test_args and the --list exit`, at(later) > listExit && listExit > 0, `${later} at ${at(later)}, list at ${listExit}`);

// The gate runs at the machine's full speed: no CPU limit in the runner, the sharded gate or its planner. The memory cap and the unique unit name stay.
{
  const exec = testSh.split('\n').find(l => l.includes('exec env EVECYNO_CAPPED=1 systemd-run')) ?? '';
  check('test.sh keeps the memory cap on its own scope', exec.includes('-p "MemoryMax=${EVECYNO_TEST_MEMMAX:-16G}"'), exec);
  check('test.sh gives its scope a unique --unit', /--unit="evecyno-test-\$\$-\$\(date \+%s%N\)"/.test(exec), exec);
  // one pattern over every tracked shell script, test.ps1 and the gate scripts: a CPU limit, CPUWeight, taskset, nice as a command (nice -n 10, nice -10, bare nice), heavy-slot
  const limit = /CPUQuota|CPUQUOTA|CPUWeight|AllowedCPUs|CPUAffinity|ProcessorAffinity|\btaskset\b|(?:^|[\s;&|(])nice(?:\s|$)|heavy-slot/;
  const tracked = spawnSync('git', ['ls-files', '*.sh'], { cwd: root, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const files = [...new Set([...tracked, 'test.sh', 'test.ps1', 'scripts/gate-parallel.sh', 'scripts/gate-plan.mjs'])];
  check('the CPU guard reads every tracked shell script', tracked.length > 20 && tracked.includes('scripts/headless.sh') && tracked.includes('scripts/accept-app.sh'), `${tracked.length} scripts`);
  for (const f of files) {
    const hit = fs.readFileSync(path.join(root, f), 'utf8').split('\n').find(l => limit.test(l));
    check(`${f}: no CPU limit`, hit === undefined, hit);
  }
  for (const probe of ['systemd-run -p CPUQuota=50% x', 'nice -n 10 cmd', 'a; nice -n 10 cmd', 'systemd-run -p CPUWeight=10 x', 'nice -10 cmd', 'nice cmd', 'taskset -c 0 cmd']) check(`CPU guard catches "${probe}"`, limit.test(probe));
  check('CPU guard ignores words that only contain nice', !limit.test('a nicety, Venice, nicely') && !limit.test('cap 600 node x'));
  const eye = fs.readFileSync(path.join(root, 'scripts', 'owner-eye.sh'), 'utf8').split('\n').join(' ').split('systemd-run --user --scope').slice(1);
  check('I2: owner-eye.sh has its ten scopes, each with the memory limit', eye.length === 10 && eye.every(c => /^ -q -p MemoryMax=2G -p MemorySwapMax=0 /.test(c)), `${eye.length} scopes`);
  // the dev scripts, the measure script and the READMEs: no CPU limit, no nice, no heavy-slot.sh (it is gone: cap <seconds> <command> instead)
  const nice = /CPUQuota|CPUQUOTA|AllowedCPUs|CPUAffinity|\btaskset\b|\bnice -n\b|heavy-slot/;
  for (const f of ['scripts/owner-eye.sh', 'scripts/market-shots.sh', 'scripts/accept-app.sh', 'scripts/owner-test-build.sh', 'scripts/hold-hotkey-check.sh', 'packages/industry-wasm/scripts/measure.mjs', 'packages/industry-wasm/README.md', 'plugins/industry/README.md']) {
    const hit = fs.readFileSync(path.join(root, f), 'utf8').split('\n').find(l => nice.test(l));
    check(`${f}: no CPU limit, nice or heavy-slot`, hit === undefined, hit);
  }
  const shotScopes = fs.readFileSync(path.join(root, 'scripts', 'market-shots.sh'), 'utf8').split('\n').join(' ').split('systemd-run --user --scope').slice(1);
  check('market-shots.sh keeps the memory limit in every scope', shotScopes.length === 4 && shotScopes.every(c => /^ -q -p MemoryMax=2G -p MemorySwapMax=0 /.test(c)), `${shotScopes.length} scopes`);
  check('accept-app.sh keeps the memory limit and the timeout', /systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout "\$lim" "\$@"/.test(fs.readFileSync(path.join(root, 'scripts', 'accept-app.sh'), 'utf8')));
}

// A port that cynod binds minutes later must not come from listen(0): a parallel step's outgoing connection can take it in between.
{
  check('test.sh picks no later-bound port with listen(0)', !testSh.includes('listen(0'), 'use scripts/free-port.cjs');
  const picked = Array.from({ length: 3 }, () => Number(spawnSync(process.execPath, [path.join(root, 'scripts', 'free-port.cjs')], { encoding: 'utf8' }).stdout.trim()));
  check('free-port.cjs prints a port below the ephemeral range', picked.every(p => Number.isInteger(p) && p >= 20000 && p < 32000), picked.join());
}

// --- is_full_run and the last-green stamp wiring ------------------------------------------------------------
const full = a => fn(`parse_test_args ${a}; finish_flags; is_full_run; echo $?`);
check('is_full_run: no flags is a full run', full('') === '0', full(''));
for (const a of ['--changed', '--only x', '--unit', '--gui', '--perf']) check(`is_full_run: ${a} is not`, full(a) === '1', full(a));
check('is_full_run: --headless --no-cache is a full run', full('--headless --no-cache') === '0');
{
  const flock = at('flock -n 9'), rh = at('RUN_HEAD='), ug = at('# ---- unit group');
  check('test.sh: RUN_HEAD= comes after flock -n 9 and before the unit group', flock > 0 && rh > flock && ug > rh, `${flock} ${rh} ${ug}`);
  check('test.sh: record_green appears once', (testSh.match(/record_green/g) ?? []).length === 1);
  check('test.sh: the old CHANGED_BASE=main default is gone', !testSh.includes('CHANGED_BASE=main'));
  check('test.sh: the base comes from changed_base and the stamp file', testSh.includes('changed_base "$CHANGED_BASE" "$ROOT/tmp/test-cache/last-green"'));
}

// green_ok (the end condition of the last-green stamp): behaviour, one case per way a run can fall short
{
  const green = (flags, v) => fn(`parse_test_args ${flags}; finish_flags; gui_ran=1 n_fail=0 n_fixed=0 n_pass=5 n_flaky=0 n_known=0; ${v}; green_ok; echo $?`);
  check('green_ok: a clean full run records', green('', ':') === '0', green('', ':'));
  check('green_ok: a red run does not', green('', 'n_fail=1') === '1');
  check('green_ok: a fixed-known run does not', green('', 'n_fixed=1') === '1');
  check('green_ok: a run without the GUI steps does not', green('', 'gui_ran=0') === '1');
  check('green_ok: a run where nothing passed does not', green('', 'n_pass=0') === '1');
  check('green_ok: a FLAKY-only run counts as green', green('', 'n_pass=0 n_flaky=2') === '0');
  check('green_ok: known-fail does not block', green('', 'n_known=3') === '0');
  for (const a of ['--changed', '--only x', '--unit', '--gui', '--perf']) check(`green_ok: a partial run (${a}) does not`, green(a, ':') === '1', green(a, ':'));
}
// test.sh: gui_ran is set only where the fake EVE really runs, the stamp goes through green_ok, and the headless re-exec forwards the arguments
{
  check('test.sh: the last-green stamp is guarded by green_ok', /\n\s*if green_ok && \[ -n "\$RUN_HEAD" \] && record_green /.test(testSh));
  check('test.sh: gui_ran=1 is set once, in the branch that runs the fake EVE', (testSh.match(/gui_ran=1/g) ?? []).length === 1 && testSh.indexOf('gui_ran=1') > testSh.indexOf('elif ! sel_ok fake-eve; then'));
  check('test.sh: the headless re-exec forwards "${ARGV[@]}"', testSh.includes('exec "$ROOT/scripts/headless.sh" "$ROOT/test.sh" "${ARGV[@]}"'));
  check('test.sh: ARGV is captured from "$@" before parse_test_args', /ARGV=\("\$@"\)/.test(testSh) && at('ARGV=("$@")') < at('parse_test_args "$@"'));
}

// The documents name the gate and the new flags
{
  const devdoc = fs.readFileSync(path.join(root, 'docs', 'development.md'), 'utf8');
  check('docs/development.md names the merge gate ./test.sh --headless --no-cache', devdoc.includes('./test.sh --headless --no-cache'));
  for (const f of ['--only', '--list', '--perf', '--changed']) check(`docs/development.md names ${f}`, devdoc.includes(f));
  const checklist = fs.readFileSync(path.join(root, 'docs', 'release-checklist.md'), 'utf8');
  const gates = checklist.split(/^### 1\. Gates$/m)[1]?.split(/^### /m)[0] ?? '';
  check('docs/release-checklist.md: the Gates section names ./test.sh --perf', gates.includes('./test.sh --perf'), gates.slice(0, 80));
}

// --- the table -------------------------------------------------------------------------------------------------------
check('ALL_STEPS has selftest-test-runner', ALL_STEPS.includes('selftest-test-runner'));
check('test.sh runs selftest-test-runner', testSh.includes('run selftest-test-runner node scripts/selftest-test-runner.mjs'));
// A failed electron-binary skips the steps that call dist/electron directly; a step that is not selected must get no SKIP line or n_skip (only sel_ok's n_unsel).
// Static: the branch sits deep in the unit group, after real builds, so the stub runner below cannot reach it.
{
  const hits = [...testSh.matchAll(/skip (\S+) "electron binary missing"/g)];
  const bare = hits.filter(m => !testSh.slice(0, m.index).endsWith(`! sel_ok ${m[1]} || `)).map(m => m[1]);
  check('test.sh: every "electron binary missing" SKIP follows selection (! sel_ok <step> || skip <step>)', hits.length >= 2 && bare.length === 0, `${hits.length} hits, unguarded: ${bare.join()}`);
}

// --- step runner (stubs): scripts/test-steps.sh sourced in bash -c, scratch LOGS, no real step ---------------------------
const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'selftest-steps-'));
let caseNo = 0;
// steps(body, pre): run `body` after sourcing the runner with stubs; prints the counters last. pre: extra shell run before steps_init.
const steps = (body, pre = '') => {
  const logs = path.join(scratch, `c${++caseNo}`); fs.mkdirSync(logs);
  const script = `. scripts/test-steps.sh; LOGS=${logs}; LIMIT=5; BUILD_LIMIT=5; STEP_LIMIT=; SEL_ALL=1; SEL_STEPS=; CHANGED=0; ONLY=0; PERF=0; PERF_STEPS=' '; RETRY_STEPS=' '
known_re() { echo '^$.'; }
${pre}
steps_init
${body}
echo "COUNTERS pass=$n_pass fail=$n_fail known=$n_known fixed=$n_fixed skip=$n_skip unsel=$n_unsel perf=$n_perf flaky=$n_flaky"`;
  const r = spawnSync('bash', ['-c', script], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 60000 });
  return { out: r.stdout, err: r.stderr, tsv: fs.existsSync(path.join(logs, 'timings.tsv')) ? fs.readFileSync(path.join(logs, 'timings.tsv'), 'utf8') : '' };
};
let r = steps('run ok true');
check('run ok: PASS line, TIME line, pass=1', r.out.includes('PASS ok\n') && /TIME ok \d+\.\d{3}\n/.test(r.out) && r.out.includes('pass=1 fail=0'), r.out + r.err);
r = steps(`run bad bash -c 'echo FAIL x; exit 3'`);
check('run bad: FAIL with exit and the FAIL line', r.out.includes('FAIL bad: exit 3; FAIL x') && r.out.includes('fail=1'), r.out + r.err);
r = steps('LIMIT=1; run slow sleep 5');
check('run slow: timeout', r.out.includes('(timeout)') && r.out.includes('fail=1'), r.out + r.err);
r = steps(`run_test m bash -c 'echo TEST_PASS'`);
check('run_test pass', r.out.includes('PASS m\n') && r.out.includes('pass=1'), r.out + r.err);
r = steps(`run_test m bash -c 'echo TEST_PARTIAL a; echo TEST_PASS'`);
check('run_test partial: info line and PASS', r.out.includes('  info m: TEST_PARTIAL a') && r.out.includes('PASS m'), r.out + r.err);
r = steps(`run_test m bash -c 'echo TEST_FAIL r; exit 1'`);
check('run_test fail', r.out.includes('FAIL m: r') && r.out.includes('fail=1'), r.out + r.err);
r = steps(`run_test m bash -c 'echo TEST_FAIL r; exit 1'`, `known_re() { echo '^r$'; }`);
check('run_test known-fail', r.out.includes('KNOWN-FAIL m: r') && r.out.includes('known=1 fixed=0'), r.out + r.err);
r = steps(`run_test m bash -c 'echo TEST_PASS'`, `known_re() { echo '^r$'; }`);
check('run_test fixed-known', r.out.includes('FIXED-KNOWN m:') && r.out.includes('fixed=1'), r.out + r.err);
r = steps(`run_test m bash -c 'echo SKIP m: no display; echo TEST_PASS'`);
check('run_test skip', r.out.includes('SKIP m: no display') && r.out.includes('skip=1'), r.out + r.err);
// Every run_test step gets its own throwaway secrets file (EVECYNO_TEST_SECRETS_FILE): no step touches the OS keychain or another step's file.
{
  const root2 = path.join(scratch, 'secrets-root'); fs.mkdirSync(path.join(root2, 'tmp', 'test-secrets'), { recursive: true });
  fs.writeFileSync(path.join(root2, 'tmp', 'test-secrets', 'm1.json'), 'stale');
  const probe = n => `run_test ${n} bash -c 'echo "SF=$EVECYNO_TEST_SECRETS_FILE"; [ -e "$EVECYNO_TEST_SECRETS_FILE" ] && echo "STALE=1"; echo TEST_PASS'`;
  r = steps(`${probe('m1')}; ${probe('m2')}; run_test m3 env EVECYNO_TEST_SECRETS_FILE=/own/s.json bash -c 'echo "SF=$EVECYNO_TEST_SECRETS_FILE"; echo TEST_PASS'; run m4 bash -c 'echo "SF=$EVECYNO_TEST_SECRETS_FILE"'; echo "AFTER=\${EVECYNO_TEST_SECRETS_FILE:-unset}"`, `ROOT=${root2}; unset EVECYNO_TEST_SECRETS_FILE`);
  const sf = n => fs.readFileSync(path.join(scratch, `c${caseNo}`, `${n}.log`), 'utf8');
  check('run_test: m1 and m2 get distinct files under tmp/test-secrets', /SF=\S*\/tmp\/test-secrets\/m1\.json/.test(sf('m1')) && /SF=\S*\/tmp\/test-secrets\/m2\.json/.test(sf('m2')), sf('m1') + sf('m2'));
  check('run_test: a stale file of an earlier run is removed before the step', !sf('m1').includes('STALE=1'), sf('m1'));
  check('run_test: a file the command sets itself wins', sf('m3').includes('SF=/own/s.json'), sf('m3'));
  check('run (budget and e2e10 style): gets its own file too', /SF=\S*\/tmp\/test-secrets\/m4\.json/.test(sf('m4')), sf('m4'));
  check('run_test: the variable does not leak into the runner shell', r.out.includes('AFTER=unset'), r.out + r.err);
}
r = steps(`run p bash -c 'echo "SKIP P-sub: no link"'`);
check('run plain: SKIP line repeated as info, still PASS', r.out.includes('  info p: SKIP P-sub: no link') && r.out.includes('PASS p') && r.out.includes('skip=0'), r.out + r.err);
r = steps(`run p bash -c 'echo "ℹ skipped 2"'`);
check('run plain: spec-reporter skip count repeated', r.out.includes('  info p: ℹ skipped 2'), r.out + r.err);
r = steps(`run p bash -c 'echo "# skip 1"'`);
check('run plain: TAP skip count repeated', r.out.includes('  info p: # skip 1'), r.out + r.err);
r = steps(`run p bash -c 'echo "ℹ skipped 0"; echo "# skip 0"'`);
check('run plain: zero skip count not repeated', !r.out.includes('info p:'), r.out + r.err);
r = steps(`run q bash -c 'echo INFO x'`);
check('run plain: INFO line not repeated (ruling 1)', !r.out.includes('info q:'), r.out + r.err);
r = steps('sel_ok y; echo "rc=$?"', 'SEL_ALL=0; SEL_STEPS=" x "; CHANGED=1');
check('sel_ok under --changed: SKIP line and unsel=1', r.out.includes('SKIP y: not selected by --changed\n') && r.out.includes('rc=1') && r.out.includes('unsel=1'), r.out + r.err);
r = steps('sel_ok y; echo "rc=$?"; sel_ok x; echo "rc=$?"', 'SEL_ALL=0; SEL_STEPS=" x "; ONLY=1');
check('sel_ok under --only: silent but counted', !r.out.includes('SKIP') && r.out.includes('rc=1') && r.out.includes('rc=0') && r.out.includes('unsel=1'), r.out + r.err);
// assets_built (test.sh): 1 only when plugin-assets-build is selected AND passed; run_lim returns 0 for an unselected step
{
  const ln = /^\s*assets_built=0;.*$/m.exec(testSh)?.[0] ?? '';
  const body = `${ln}; echo "assets_built=$assets_built"`;
  r = steps(body, 'SEL_ALL=0; SEL_STEPS=" selftest-packaging "');
  check('test.sh: assets_built stays 0 when plugin-assets-build is not selected', r.out.includes('assets_built=0'), `${ln} => ${r.out}`);
  r = steps(body.replace('node plugins/assets/scripts/build.mjs --release', 'true'), 'SEL_ALL=0; SEL_STEPS=" plugin-assets-build selftest-packaging "');
  check('test.sh: assets_built is 1 when plugin-assets-build is selected and passes', r.out.includes('assets_built=1'), `${ln} => ${r.out}`);
  r = steps(body.replace('node plugins/assets/scripts/build.mjs --release', 'false'), 'SEL_ALL=0; SEL_STEPS=" plugin-assets-build "');
  check('test.sh: assets_built stays 0 when plugin-assets-build fails', r.out.includes('assets_built=0'), r.out);
}
r = steps('sel_has x; echo "has=$?"; sel_has y; echo "has=$?"', 'SEL_ALL=0; SEL_STEPS=" x "');
check('sel_has is silent', r.out.includes('has=0') && r.out.includes('has=1') && !r.out.includes('SKIP') && r.out.includes('unsel=0'), r.out + r.err);
r = steps('run ok true; run_test m bash -c "echo TEST_FAIL r; exit 1"; skip s why');
check('timings.tsv: one row per verdict', r.tsv.trim().split('\n').map(l => l.split('\t')[0] + ':' + l.split('\t')[2]).join(',') === 'ok:PASS,m:FAIL,s:SKIP', r.tsv);
// --perf tier
const PRE = `PERF_STEPS=' p '`;
r = steps('sel_ok p; echo "rc=$?"; sel_ok q; echo "rc=$?"', PRE);
check('perf tier: the default run skips p visibly and counts it', r.out.includes('SKIP p: the --perf tier (./test.sh --perf runs it)\n') && r.out.includes('rc=1\nrc=0') && r.out.includes('perf=1') && r.out.includes('unsel=0'), r.out + r.err);
r = steps('sel_has p; echo "has=$?"; sel_has q; echo "has=$?"', PRE);
check('perf tier: sel_has p fails silently in the default mode', r.out.includes('has=1\nhas=0') && !r.out.includes('SKIP') && r.out.includes('perf=0'), r.out + r.err);
r = steps('sel_ok p; echo "rc=$?"', `${PRE}; SEL_ALL=0; SEL_STEPS=" p "; ONLY=1`);
check('perf tier: --only p runs it', r.out.includes('rc=0') && !r.out.includes('SKIP') && r.out.includes('perf=0'), r.out + r.err);
r = steps('sel_ok p; echo "rc=$?"', `${PRE}; SEL_ALL=0; SEL_STEPS=" p "; PERF=1`);
check('perf tier: --perf runs it', r.out.includes('rc=0') && !r.out.includes('SKIP') && r.out.includes('perf=0'), r.out + r.err);
r = steps('sel_ok p; echo "rc=$?"', `${PRE}; SEL_ALL=0; SEL_STEPS=" p "; CHANGED=1`);
check('perf tier: --changed still skips it with the tier line', r.out.includes('SKIP p: the --perf tier') && r.out.includes('rc=1') && r.out.includes('perf=1'), r.out + r.err);
r = steps('run dep true; skip p "no display"; perf_tier_ran; echo "ran=$?"', `${PRE}; PERF=1`);
check('--perf: no perf verdict exits 2 (a pass of a non-perf step and a SKIP of a perf step are no verdict)', r.out.includes('ran=1'), r.out + r.err);
r = steps('run_test p bash -c "echo TEST_FAIL x; exit 1"; perf_tier_ran; echo "ran=$?"', `${PRE}; PERF=1`);
check('--perf: a FAIL verdict of a perf step counts as ran', r.out.includes('ran=0'), r.out + r.err);
r = steps('run p true; perf_tier_ran; echo "ran=$?"', `${PRE}; PERF=1`);
check('--perf: a PASS verdict of a perf step counts as ran', r.out.includes('ran=0'), r.out + r.err);
check('--perf: test.sh prints the perf-tier FAIL line and exits 2 when no perf verdict', /\(\( PERF \)\) && ! perf_tier_ran; then echo "FAIL perf-tier: no perf step ran \([^"]*"; exit 2; fi/.test(testSh));
{
  const perfLit = testSh.match(/^PERF_STEPS="([^"]*)"/m);
  check('test.sh: PERF_STEPS is exactly the thirteen steps of the ruling', perfLit && perfLit[1] === ' budget budget-badges budget-mining-overlay budget-wasm budget-abyss budget-industry idle-frames map-soak map-kwin-x11 map-plugin-dpr1.25 map-plugin-dpr1.5 map-plugin-dpr2 map-plugin-dpr3-text150 ', perfLit && perfLit[1]);
  for (const n of (perfLit ? perfLit[1].trim().split(/\s+/) : [])) check(`PERF_STEPS: ${n} is in ALL_STEPS`, ALL_STEPS.includes(n));
  {
    const ab = testSh.slice(testSh.indexOf('run_budget_abyss() {'), testSh.indexOf('# wasm-csp'));
    check('test.sh: budget-abyss skips while an EVE client is open (as budget-mining-overlay)', /skip budget-abyss "an EVE client is open/.test(ab) && /xdotool search --class/.test(ab));
    check('test.sh: budget-abyss needs a measured row count in DEMO_READY', /DEMO_READY overlays=1 clients=3 rows='\[1-9\]\*/.test(testSh));
  }
  check('PERF_STEPS: multiclient-e2e10 stays in the default run', perfLit && !perfLit[1].includes('multiclient-e2e10'));
  check('select-steps: the exported PERF_STEPS equals the literal of test.sh', perfLit && perfLit[1].trim().split(/\s+/).join() === PERF_EXPORT.join(), perfLit && perfLit[1]);
  check('test.sh: runs selftest-gate-parallel after selftest-test-runner', /^  run selftest-test-runner .*\n  run selftest-gate-parallel node scripts\/selftest-gate-parallel\.mjs$/m.test(testSh));
  check('select-steps: selftest-gate-parallel is in ALL_STEPS right after selftest-test-runner, and standalone', ALL_STEPS.indexOf('selftest-gate-parallel') === ALL_STEPS.indexOf('selftest-test-runner') + 1 && STANDALONE.includes('selftest-gate-parallel'));
  check('test.sh: SUMMARY prints perf-tier=', testSh.includes('perf-tier=$n_perf'));
}
// skip follows the step selection: an unselected step behaves as under sel_ok; skip_now is the unconditional old body
r = steps('skip y "build failed"', 'SEL_ALL=0; SEL_STEPS=" x "; ONLY=1');
check('skip of an unselected step under --only: silent, unsel=1 skip=0, no timings row', !r.out.includes('SKIP') && r.out.includes('skip=0 unsel=1') && r.tsv.trim() === '', r.out + r.err + r.tsv);
r = steps('skip y "build failed"', 'SEL_ALL=0; SEL_STEPS=" x "; CHANGED=1');
check('skip of an unselected step under --changed: exactly one not-selected line, skip=0', (r.out.match(/^SKIP y: /gm) ?? []).length === 1 && r.out.includes('SKIP y: not selected by --changed\n') && !r.out.includes('build failed') && r.out.includes('skip=0 unsel=1'), r.out + r.err);
r = steps('skip x why', 'SEL_ALL=0; SEL_STEPS=" x "; ONLY=1');
check('skip of a selected step is unchanged', r.out.includes('SKIP x: why\n') && r.out.includes('skip=1 unsel=0') && r.tsv.trim().endsWith('SKIP'), r.out + r.err);
r = steps('skip x why');
check('skip under SEL_ALL is unchanged', r.out.includes('SKIP x: why\n') && r.out.includes('skip=1'), r.out + r.err);
r = steps('skip p "xdotool not installed"', PRE);
check('skip of a perf-tier step in the default run: the perf line, perf=1 skip=0', r.out.includes('SKIP p: the --perf tier (./test.sh --perf runs it)\n') && !r.out.includes('xdotool') && r.out.includes('skip=0') && r.out.includes('perf=1'), r.out + r.err);
r = steps('skip_now g why', 'SEL_ALL=0; SEL_STEPS=" x "; ONLY=1');
check('skip_now prints and counts whatever the selection', r.out.includes('SKIP g: why\n') && r.out.includes('skip=1 unsel=0'), r.out + r.err);
{
  const sn = [...testSh.matchAll(/skip_now\s+(\S+)/g)].map(m => m[1]);
  check('test.sh: skip_now only for gui', sn.length === 1 && sn[0] === 'gui', sn.join());
}
// one retry for the allowlisted steps. stub: fails the first $2 calls (prints TEST_FAIL r<n> or, for run, boom<n>), then passes; the call count lands in $LOGS/cnt
const STUB = (n, mode) => `bash -c 'f=$1; c=$(cat "$f" 2>/dev/null || echo 0); echo $((c+1)) >"$f"; if [ "$c" -lt "$2" ]; then ${mode === 'test' ? 'echo "TEST_FAIL r$c"' : 'echo "boom$c"'}; exit 1; fi; ${mode === 'test' ? 'echo TEST_PASS' : 'true'}' _ "$LOGS/cnt" ${n}`;
const RETRY = `RETRY_STEPS=' st '`;
const cnt = `echo "calls=$(cat "$LOGS/cnt")"`;
r = steps(`run_test st ${STUB(1, 'test')}; ${cnt}; ls "$LOGS"`, RETRY);
check('retry run_test: RETRY line, FLAKY line, flaky=1 pass=0 fail=0, two calls, try1 log', r.out.includes('RETRY st: r0\n') && /FLAKY st: failed once \(r0\), passed on the retry; first log tmp\/test-logs\/st\.try1\.log\n/.test(r.out) && r.out.includes('pass=0 fail=0') && r.out.includes('flaky=1') && r.out.includes('calls=2') && r.out.includes('st.try1.log') && !r.out.includes('PASS st'), r.out + r.err);
check('retry run_test: timings.tsv has one FLAKY row', r.tsv.trim().split('\n').map(l => l.split('\t')[0] + ':' + l.split('\t')[2]).join(',') === 'st:FLAKY', r.tsv);
r = steps(`run st ${STUB(1, 'run')}; ${cnt}`, RETRY);
check('retry run: FLAKY, two calls', r.out.includes('FLAKY st: failed once (exit 1; ') && r.out.includes('flaky=1') && r.out.includes('pass=0') && r.out.includes('calls=2'), r.out + r.err);
r = steps(`run_test st ${STUB(2, 'test')}; ${cnt}`, RETRY);
check('retry: two failures are one FAIL naming both reasons', (r.out.match(/^FAIL st: /gm) ?? []).length === 1 && r.out.includes('FAIL st: r1 (the first try failed too: r0)') && r.out.includes('fail=1') && r.out.includes('flaky=0') && r.out.includes('calls=2'), r.out + r.err);
r = steps(`run_test st ${STUB(2, 'test')}; ${cnt}`, `${RETRY}; known_re() { echo '^r1$'; }`);
check('retry: first FAIL then KNOWN-FAIL settles as FAIL naming both', r.out.includes('FAIL st: the retry ended as KNOWN-FAIL (r1); the first try failed: r0') && !r.out.includes('\nKNOWN-FAIL') && r.out.includes('fail=1') && r.out.includes('known=0'), r.out + r.err);
r = steps(`run_test st bash -c 'f=$1; if [ -e "$f" ]; then echo "SKIP st: no display"; echo TEST_PASS; else : >"$f"; echo "TEST_FAIL r0"; exit 1; fi' _ "$LOGS/n"`, RETRY);
check('retry: first FAIL then SKIP settles as FAIL naming both', r.out.includes('FAIL st: ') && r.out.includes('r0') && r.out.includes('no display') && r.out.includes('fail=1') && r.out.includes('skip=0'), r.out + r.err);
r = steps(`run_test other ${STUB(1, 'test')}; ${cnt}`, RETRY);
check('retry: a step off the allowlist fails once, one call', r.out.includes('FAIL other: r0') && !r.out.includes('RETRY') && r.out.includes('calls=1') && r.out.includes('fail=1'), r.out + r.err);
r = steps(`LIMIT=1; run st sleep 5; ${cnt.replace('$(cat "$LOGS/cnt")', '$(ls "$LOGS"/*.try1.log 2>/dev/null | wc -l)')}`, RETRY);
check('retry: a timeout is never retried', r.out.includes('(timeout)') && !r.out.includes('RETRY') && r.out.includes('flaky=0') && r.out.includes('calls=0'), r.out + r.err);
r = steps(`run st bash -c 'kill -KILL $$'; ls "$LOGS"`, RETRY);
check('retry: a killed step (exit 137) is never retried', r.out.includes('exit 137 (timeout, killed)') && !r.out.includes('RETRY') && !r.out.includes('try1') && r.out.includes('flaky=0') && r.out.includes('fail=1'), r.out + r.err);
r = steps(`run_test st bash -c 'echo TEST_FAIL x; exit 137'; ls "$LOGS"`, RETRY);
check('retry: a run_test exit 137 is never retried', r.out.includes('(exit 137 (timeout, killed))') && !r.out.includes('RETRY') && r.out.includes('flaky=0') && r.out.includes('fail=1'), r.out + r.err);
r = steps(`STEP_LIMIT=1; run_test st bash -c 'echo TEST_FAIL slow; sleep 5; exit 1'; ls "$LOGS"`, RETRY);
check('retry: a run_test timeout is never retried', r.out.includes('(exit 124 (timeout))') && !r.out.includes('RETRY') && !r.out.includes('try1') && r.out.includes('fail=1'), r.out + r.err);
r = steps(`run_test st ${STUB(1, 'test')}; ${cnt}`, `${RETRY}; known_re() { echo '^r0$'; }`);
check('retry: KNOWN-FAIL is never retried', r.out.includes('KNOWN-FAIL st: r0') && !r.out.includes('RETRY') && r.out.includes('calls=1') && r.out.includes('known=1'), r.out + r.err);
r = steps(`run_test st bash -c 'echo TEST_PASS'; ${cnt.replace('$(cat "$LOGS/cnt")', '0')}`, `${RETRY}; known_re() { echo '^r0$'; }`);
check('retry: FIXED-KNOWN is never retried', r.out.includes('FIXED-KNOWN st:') && !r.out.includes('RETRY') && r.out.includes('fixed=1') && r.out.includes('flaky=0'), r.out + r.err);
r = steps(`run_test st ${STUB(1, 'test')}; ${cnt}`, `${RETRY}; export EVECYNO_NO_RETRY=1`);
check('retry: EVECYNO_NO_RETRY=1 turns it off', r.out.includes('FAIL st: r0') && !r.out.includes('RETRY') && r.out.includes('calls=1') && r.out.includes('flaky=0'), r.out + r.err);
r = steps(`run_test st ${STUB(0, 'test')}; ${cnt}`, RETRY);
check('retry: a first-try pass is a plain PASS', r.out.includes('PASS st\n') && !r.out.includes('RETRY') && !r.out.includes('FLAKY') && r.out.includes('pass=1') && r.out.includes('flaky=0') && r.out.includes('calls=1'), r.out + r.err);
{
  const lit = testSh.match(/^RETRY_STEPS="([^"]*)"/m);
  check('test.sh: RETRY_STEPS is exactly the three allowlisted steps', lit && lit[1] === ' multiclient-plugin map-plugin-dpr2 quit-signals ', lit && lit[1]);
  check('test.sh: SUMMARY prints flaky= before fail=', /skip=\$n_skip flaky=\$n_flaky fail=\$n_fail/.test(testSh));
  check('test.sh: the nothing-ran sum counts FLAKY', /n_pass \+ n_known \+ n_fixed \+ n_fail \+ n_flaky == 0/.test(testSh));
}
// Linux: run_go runs under GO_LIMIT, not LIMIT.
const g = steps('LIMIT=1; BUILD_LIMIT=30; GO_LIMIT=5; run_go gt bash -c "sleep 2; echo ok"');
check('WIN-5: run_go uses GO_LIMIT, not LIMIT', g.out.includes('PASS gt') && g.out.includes('pass=1'), g.out + g.err);
const h = steps('LIMIT=30; BUILD_LIMIT=30; GO_LIMIT=1; run_go gt sleep 5');
check('WIN-5: run_go names a timeout', h.out.includes('(timeout)') && h.out.includes('fail=1'), h.out + h.err);
check('test.sh: the ozone no-DISPLAY spawn sets EVE_CYNO_CHROMIUM_LOG=1', /env -u DISPLAY EVE_CYNO_CHROMIUM_LOG=1 "\$img" --test=ozone/.test(testSh));
check('test.sh sources scripts/test-steps.sh and calls steps_init', testSh.includes('. "$ROOT/scripts/test-steps.sh"') && testSh.includes('\nsteps_init'));
for (const fn of ['sel_ok()', 'sel_has()', 'now_ms()', 'tick()', 'pass()', 'fail()', 'skip()', 'kill_group()', 'exec_step()', 'run_lim()', 'run_test()']) check(`test.sh no longer defines ${fn}`, !testSh.includes(`\n${fn}`));

// A failed host build skips every map step of run_map_plugin (skip follows the selection since it follows the selection), not only map-plugin
{
  const MAP = ['map-plugin', 'map-persist', 'map-soak', 'map-kwin-x11', 'map-plugin-dpr1.25', 'map-plugin-dpr1.5', 'map-plugin-dpr2', 'map-plugin-dpr3-text150'];
  const body = /\n  run_map_plugin\(\) \{\n([^]*?)\n  \}\n/.exec(testSh)?.[1] ?? '';
  const line = body.split('\n').find(l => /^\s*elif \(\( ! built \)\)/.test(l)) ?? '';
  check('test.sh: run_map_plugin found', body.length > 0 && line.length > 0);
  check('test.sh: a failed host build skips every map step with "build failed"', MAP.every(n => new RegExp(`(^|[ ;])${n.replace(/\./g, '\\.')}([ ;]|$)`).test(line.split('; do')[0] ?? '')) && /skip "\$_s" "build failed"/.test(line), line);
  const pbf = body.split('\n').find(l => /build_fail "\$_s" plugin/.test(l)) ?? '';
  const pbfList = pbf.split('; do')[0].split('for _s in ')[1] ?? '';
  check('test.sh: a failed plugin build loops over every map step and FAILs each (build_fail)', pbf.length > 0 && MAP.every(n => pbfList.split(/\s+/).includes(n)) && pbf.includes('build_fail "$_s" plugin') && !/skip "\$_s" "plugin build failed/.test(pbf), pbf);
}

// A failed inline build is a FAIL of its step, never a SKIP (a green run then never tested the step). A skip for another reason stays a skip.
{
  const bad = testSh.split('\n').filter(l => /\bskip\b[^\n]*"(plugin|dogma-wasm) build failed/.test(l));
  check('test.sh: no SKIP says "plugin build failed" or "dogma-wasm build failed"', bad.length === 0, bad[0]);
  const inline = testSh.split('\n').filter(l => /scripts\/build\.mjs >>?"\$LOGS\/[^"]*-build\.log" 2>&1/.test(l));
  check('test.sh: every inline build is followed by build_fail or fail on its failure', inline.length >= 15 && inline.every((l, i) => { const at = testSh.indexOf(l); return /\b(build_fail|fail) /.test(testSh.slice(at).split('\n').slice(0, 12).join('\n')); }), `${inline.length} inline builds`);
  // the helper itself: a broken build gives one FAIL line with the log's last lines, counts fail=1, the exit code is red; an unselected step stays silent
  const log = path.join(scratch, 'broken-build.log');
  fs.writeFileSync(log, 'compiling\nError: planted build failure in plugins/x\n');
  let b = steps(`build_fail pstep plugin ${log}`);
  check('build_fail: FAIL line names the step, the build and the planted error; fail=1 skip=0', /^FAIL pstep: plugin build failed \(.*broken-build\.log\) \| .*planted build failure/m.test(b.out) && b.out.includes('fail=1') && b.out.includes('skip=0') && b.tsv.trim().endsWith('FAIL'), b.out + b.err);
  b = steps(`build_fail pstep plugin ${log}`, 'SEL_ALL=0; SEL_STEPS=" other "; ONLY=1');
  check('build_fail: a step the selection leaves out gets no FAIL (unsel=1 fail=0)', !b.out.includes('FAIL') && b.out.includes('fail=0') && b.out.includes('unsel=1'), b.out + b.err);
  fs.writeFileSync(log, `Error: crlf line in ${os.homedir()}/x and ${root}/y\r\n`);
  b = steps(`build_fail pstep plugin ${log}`, `HOME=${os.homedir()}`);
  check('build_fail: no CR, no home path, no repo path in the FAIL line', /^FAIL pstep: /m.test(b.out) && !b.out.includes('\r') && !b.out.includes(os.homedir()) && b.out.includes('~/x'), JSON.stringify(b.out));
  check('test.sh: hostguard deletes both build logs before its builds', /elif rm -f "\$LOGS\/hostguard-ml-build\.log" "\$LOGS\/hostguard-mc-build\.log"; node plugins\/miningledger/.test(testSh));
  b = steps(`build_fail pstep plugin ${path.join(scratch, 'no-such.log')}`);
  check('build_fail: a missing log still gives the FAIL', b.out.includes('FAIL pstep: plugin build failed') && b.out.includes('fail=1'), b.out + b.err);
  b = steps('skip tool "xdotool not installed"');
  check('a skip for another reason stays a SKIP', b.out.includes('SKIP tool: xdotool not installed') && b.out.includes('skip=1') && b.out.includes('fail=0'), b.out + b.err);
}

// Source shape: the abyss-market step runs its test after a good build and calls build_fail after a bad one (the run itself needs the full environment: ./test.sh --only abyss-market)
check('test.sh: the abyss-market step FAILs on a failed build and runs its test on a good one', /node plugins\/abyss\/scripts\/build\.mjs >"\$LOGS\/abyss-market-build\.log" 2>&1; then [^\n]*run_test abyss-market[^\n]*\n\s*else build_fail abyss-market plugin "\$LOGS\/abyss-market-build\.log"; fi/.test(testSh));

// Every temp-dir prefix a script creates (mktemp / mkdtemp under scripts/ and host/scripts/) is in test.sh's leftover sweep, so a killed run cannot leave dirs for ever.
{
  const sweep = /find "\$\{TMPDIR[^\n]*/.exec(testSh)?.[0] ?? '';
  check('test.sh: the leftover sweep was found', sweep.includes("-name 'evecyno-plugin-*'"));
  const prefixes = new Map();
  for (const dir of ['scripts', 'host/scripts']) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
      if (!/\.(sh|mjs|cjs|js|ts)$/.test(f) || f === 'selftest-test-runner.mjs') continue; // this file only quotes the patterns
      const rel = `${dir}/${f}`;
      for (const line of fs.readFileSync(path.join(root, rel), 'utf8').split('\n')) {
        if (!/mktemp|mkdtemp/.test(line) || line.startsWith('import ')) continue; // an import only names the function
        const m = /(evecyno-[a-z0-9.-]*-)(?:XXXXXX)?['"]/.exec(line) ?? /(evecyno-[a-z0-9.-]*-)XXXXXX/.exec(line);
        if (m) prefixes.set(m[1], rel);
        else if (/mkdtemp|mktemp -d/.test(line) && !/release-sign\.sh|selftest-test-runner/.test(rel)) check(`temp dir in ${rel} has no evecyno- prefix`, false, line.trim());
      }
    }
  }
  check('RN-M4: prefixes were found', prefixes.size >= 4, [...prefixes.keys()].join());
  const globs = [...sweep.matchAll(/-name '([^']*)\*'/g)].map(m => m[1]); // a broader glob (evecyno-selftest-*) covers a longer prefix
  for (const [pre, rel] of prefixes) check(`RN-M4: test.sh sweeps ${pre}* (created in ${rel})`, globs.some(g => pre.startsWith(g)));
  const kw = fs.readFileSync(path.join(root, 'scripts', 'kwin-wayland.sh'), 'utf8');
  check('RN-M4: kwin-wayland.sh makes its temp dir under its chosen base (TMPDIR or /tmp), where the sweep looks', kw.includes('mktemp -d "$kwin_base/evecyno-kwin-XXXXXX"'));
  check('RN-M4: test.sh sweeps /tmp as well as TMPDIR (kwin-wayland.sh falls back to /tmp)', /\nfind "\$\{TMPDIR:-\$\{TMP:-\$\{TEMP:-\/tmp\}\}\}" \/tmp -mindepth/.test(testSh));
  // A long TMPDIR would push the Wayland socket path past the 107-byte limit of sun_path: the script then uses /tmp. The choice is read without starting kwin.
  const kwBase = tmpdir => spawnSync('bash', ['scripts/kwin-wayland.sh', '1.25', 'x11'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, EVECYNO_KWIN_PRINT_BASE: '1', ...(tmpdir === undefined ? {} : { TMPDIR: tmpdir }) } }).stdout.trim();
  const shortDir = '/var/tmp/short', longDir = `/home/agent/${'scratchpad/'.repeat(10)}run`;
  check('RN-M4: a short TMPDIR is used for the kwin temp dir', kwBase(shortDir) === shortDir, kwBase(shortDir));
  check('RN-M4: a long TMPDIR (the socket path would pass 107 bytes) falls back to /tmp', longDir.length > 100 && kwBase(longDir) === '/tmp', kwBase(longDir));
  check('RN-M4: an unset TMPDIR uses /tmp', kwBase(undefined) === '/tmp', kwBase(undefined));
  check('RN-M4: the longest accepted base keeps the socket path inside 107 bytes', 40 + '/evecyno-kwin-XXXXXX/run/evecyno-kw-'.length + String(2 ** 22).length <= 107);
}

// The memory cap is never skipped silently. cap_reason (scripts/test-args.sh) names why the run cannot be capped (empty: it can); test.sh prints it as an info line
// and refuses a full run without a cap unless EVECYNO_NO_CAP is set on purpose.
{
  const capRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-cap-'));
  const stubs = path.join(capRoot, 'stubs'), empty = path.join(capRoot, 'empty');
  fs.mkdirSync(stubs); fs.mkdirSync(empty);
  const stub = (name, body) => { fs.writeFileSync(path.join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); };
  const reason = (env, bin) => spawnSync('/bin/bash', ['-c', '. scripts/test-args.sh; cap_reason'], { cwd: root, encoding: 'utf8', env: { PATH: bin, ...env } });
  let c = reason({}, empty);
  check('cap_reason: no systemd-run is named', c.status === 0 && /systemd-run is not installed/.test(c.stdout), `${c.status} ${c.stdout} ${c.stderr}`);
  stub('systemd-run', 'exit 0'); stub('systemctl', 'exit 3');
  c = reason({}, stubs);
  check('cap_reason: no user manager is named', /no systemd user manager/.test(c.stdout), c.stdout + c.stderr);
  stub('systemctl', 'exit 0');
  c = reason({}, stubs);
  check('cap_reason: capable machine -> empty', c.status === 0 && c.stdout.trim() === '', JSON.stringify(c.stdout));
  c = reason({ EVECYNO_NO_CAP: '1' }, stubs);
  check('cap_reason: EVECYNO_NO_CAP=1 is named', /EVECYNO_NO_CAP/.test(c.stdout), c.stdout);
  check('test.sh prints "info cap: running without a memory cap (<reason>)"', testSh.includes('info cap: running without a memory cap ($cap_why)'));
  check('test.sh refuses a full run without a cap unless EVECYNO_NO_CAP is set', /is_full_run && \[ -z "\$\{EVECYNO_NO_CAP:-\}" \]/.test(testSh) && testSh.includes('set EVECYNO_NO_CAP=1'));
  const devdoc = fs.readFileSync(path.join(root, 'docs', 'development.md'), 'utf8');
  check('docs/development.md documents EVECYNO_NO_CAP and EVECYNO_TEST_MEMMAX', devdoc.includes('EVECYNO_NO_CAP') && devdoc.includes('EVECYNO_TEST_MEMMAX'));
  fs.rmSync(capRoot, { recursive: true, force: true });
}

// test.sh judges a log with "SKIP <step>: " + TEST_PASS + exit 0 as SKIP (scripts/test-steps.sh); test.ps1 must too, in TestStep's verdict and in WinMode
// (a mode that skips itself must show in skip=, never as PASS; WinMode fails win-updater-verify before its SKIP branch, so `SKIP updater:` is not a case that reaches it).
const testPs1 = fs.readFileSync(path.join(root, 'test.ps1'), 'utf8');
{
  const psFn = n => new RegExp(`\\nfunction ${n}\\b[^]*?\\n\\}\\n`).exec(testPs1)?.[0] ?? '';
  check('RN-M2: test.sh keeps its "^SKIP $step: " verdict', fs.readFileSync(path.join(root, 'scripts', 'test-steps.sh'), 'utf8').includes('grep -m1 "^SKIP $step: "'));
  check('RN-M2: test.ps1 defines Get-WholeSkip matching ^SKIP <name>: ', /function Get-WholeSkip[^\n]*\n?[^]*?'\^SKIP '\s*\+\s*\[regex\]::Escape\(\$Name\)\s*\+\s*': '/.test(testPs1));
  const verdict = psFn('Write-TestVerdict'), winmode = psFn('WinMode');
  check('RN-M2: Write-TestVerdict was found', verdict.includes('Write-Pass'));
  check('RN-M2: Write-TestVerdict turns a whole-step SKIP into Write-Skip before Write-Pass', /Get-WholeSkip \$lines \$Name/.test(verdict) && /Write-Skip \$Name/.test(verdict) && verdict.indexOf('Write-Skip $Name') < verdict.indexOf('Write-Pass $Name'));
  check('RN-M2: WinMode looks for the mode\'s own SKIP line and calls Write-Skip', /Get-WholeSkip \$lines \$Mode/.test(winmode) && /Write-Skip \$Name/.test(winmode));
}

// The `fit` GUI step (real `cynod engine` behind eveCyno.fit, run on Windows 2026-11-09) is registered in test.ps1's $GuiSteps as in test.sh, so `-Gui` and `-Only fit` reach it.
check('RN-M8: test.ps1 registers the fit GUI step', /^\$GuiSteps \+= 'fit'\s*(#.*)?$/m.test(testPs1) && /run_test fit npm --prefix host run test:fit/.test(fs.readFileSync(path.join(root, 'test.sh'), 'utf8')));

// test.sh's layout_check (the test package's app-resources) is driven on a fake tree; test.ps1's win-package-layout carries the same rules, sde.types included.
{
  const lc = /\n      layout_check\(\) \{\n[^]*?\n      \}\n/.exec(testSh)?.[0] ?? '';
  check('RN-M3: layout_check was found in test.sh', lc.includes('sde.universe'));
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-layout-'));
  const res = path.join(tree, 'host', 'release-test', 'linux-unpacked', 'resources', 'app-resources');
  const touch = (...p) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}'); };
  const BUILTINS = ['aichat', 'assets', 'fitmanager', 'map', 'multiclient'];
  for (const b of BUILTINS) touch(res, 'plugins', `dev.evecyno.${b}`, 'plugin.json');
  touch(res, 'plugins', 'dev.evecyno.assets', 'main.html'); touch(res, 'plugins', 'dev.evecyno.assets', 'worker', 'worker.js');
  for (const f of ['manifest.json', 'universe.json']) touch(res, 'data', 'sde.universe', f);
  for (const f of ['manifest.json', 'types.json']) touch(res, 'data', 'sde.types', f);
  for (const n of ['a', 'b']) { touch(res, 'test-plugins', n, 'plugin.json'); touch(tree, 'host', 'test', 'fixtures', 'plugins', n, 'plugin.json'); }
  const layout = () => spawnSync('bash', ['-c', `${lc}\nlayout_check "$1"`, '_', tree], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  let l = layout();
  check('RN-M3: layout_check passes a correct tree', l.status === 0 && /^ok 2 fixtures/.test(l.stdout), l.stdout + l.stderr);
  check('RN-M3: the ok message names all five built-ins incl. Assets, Fit manager and sde.types', /Assets/.test(l.stdout) && /Fit manager/.test(l.stdout) && /sde\.types/.test(l.stdout) && !/Intel/.test(l.stdout), l.stdout);
  const broken = (name, mutate, undo) => { mutate(); const r = layout(); undo(); check(`RN-M3: layout_check fails ${name}`, r.status === 1, r.stdout + r.stderr); };
  const rm = f => { const b = fs.readFileSync(f); return [() => fs.rmSync(f), () => fs.writeFileSync(f, b)]; };
  { const f = path.join(res, 'data', 'sde.types', 'types.json'); const [m, u] = rm(f); broken('without data/sde.types/types.json', m, u); }
  { const d = path.join(res, 'data', 'sde.types'); const b = fs.readdirSync(d); const keep = b.map(n => [n, fs.readFileSync(path.join(d, n))]); broken('without data/sde.types', () => fs.rmSync(d, { recursive: true }), () => { fs.mkdirSync(d); for (const [n, c] of keep) fs.writeFileSync(path.join(d, n), c); }); }
  { const d = path.join(res, 'plugins', 'dev.evecyno.miningledger'); broken('with the Mining Ledger in plugins/ (an extended plugin, not shipped)', () => touch(d, 'plugin.json'), () => fs.rmSync(d, { recursive: true })); }
  { const d = path.join(res, 'plugins', 'dev.evecyno.intel'); broken('with Intel in plugins/ (an extended plugin, not shipped)', () => touch(d, 'plugin.json'), () => fs.rmSync(d, { recursive: true })); }
  { const d = path.join(res, 'plugins', 'dev.evecyno.fixture'); broken('with a fixture in plugins/', () => touch(d, 'plugin.json'), () => fs.rmSync(d, { recursive: true })); }
  { const f = path.join(res, 'plugins', 'dev.evecyno.fitmanager', 'engine', 'fake.js'); broken('with the Fit manager engine/fake.js', () => touch(f), () => fs.rmSync(f)); }
  { const d = path.join(res, 'plugins', 'dev.evecyno.assets', 'test'); broken('with the Assets test/ folder', () => touch(d, 'x.test.js'), () => fs.rmSync(d, { recursive: true })); }
  { const f = path.join(res, 'plugins', 'dev.evecyno.assets', 'worker', 'worker.js'); const [m, u] = rm(f); broken('without the Assets worker/worker.js', m, u); }
  l = layout();
  check('RN-M3: the tree is correct again after the mutations', l.status === 0, l.stdout + l.stderr);
  fs.rmSync(tree, { recursive: true, force: true });
  const pl = /\nfunction Get-PackageLayoutProblem[^]*?\n\}\n/.exec(testPs1)?.[0] ?? '';
  check('RN-M3: test.ps1 defines Get-PackageLayoutProblem and win-package-layout calls it', pl.length > 0 && /Get-PackageLayoutProblem \(Join-Path \$unpacked/.test(testPs1));
  check('RN-M3: Get-PackageLayoutProblem names the five built-in plugin ids and no other', BUILTINS.every(b => pl.includes(`dev.evecyno.${b}`)) && (pl.match(/dev\.evecyno\.\w+/g) ?? []).every(id => BUILTINS.includes(id.slice('dev.evecyno.'.length))), pl.match(/dev\.evecyno\.\w+/g)?.join(','));
  check('RN-M3: Get-PackageLayoutProblem checks sde.types, the Fit manager dev files and the fixture count', pl.includes('sde.types') && pl.includes('types.json') && pl.includes('manifest.json') && pl.includes('engine\\fake.js') && pl.includes('store\\idb.js') && pl.includes("'packages'") && pl.includes('worker\\worker.js') && pl.includes('test-plugins') && pl.includes('$Fixtures'));
  const ec = fs.readFileSync(path.join(root, 'host', 'electron-builder.config.cjs'), 'utf8');
  check('RN-M3: electron-builder.config.cjs still ships data/sde.types', ec.includes('sde.types'));
}

// test.sh's industry_eye_check is driven with the real fake SSO and Industry shim and a stubbed npm: the env it hands to the mode, its exit code, and no server left behind.
if (process.platform !== 'win32') {
  const fn = /\n  industry_eye_check\(\) \{[^\n]*\n[^]*?\n  \}\n/.exec(testSh)?.[0] ?? '';
  check('EYES-D2: industry_eye_check was found in test.sh', fn.includes('industry-eye/server.mjs'));
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-eye-'));
  const logs = path.join(tree, 'logs');
  for (const d of [logs, path.join(tree, 'bin')]) fs.mkdirSync(d);
  for (const d of ['tools', 'scripts']) fs.symlinkSync(path.join(root, d), path.join(tree, d));
  const vars = ['EVECYNO_TEST_SSO_METADATA_URL', 'EVECYNO_TEST_ESI_BASE_URL', 'EVECYNO_TEST_DATAAPI_BASE', 'EVECYNO_TEST_SECRETS_FILE', 'EVECYNO_CALLBACK_PORT', 'EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR'];
  fs.writeFileSync(path.join(tree, 'bin', 'npm'), `#!/usr/bin/env bash
{ echo "args=$*"; for v in ${vars.join(' ')}; do echo "$v=\${!v}"; done; } >"$STUB_OUT"
node -e 'fetch(process.env.EVECYNO_TEST_ESI_BASE_URL + "/characters/90000222/").then(r => r.json()).then(j => console.log("corp=" + j.corporation_id))' >>"$STUB_OUT"
exit 7
`, { mode: 0o755 });
  const out = path.join(tree, 'npm.txt');
  const r = spawnSync('bash', ['-c', `${fn}\nindustry_eye_check "$1" "$2" industry-time`, '_', tree, logs], { encoding: 'utf8', timeout: 60_000, env: { PATH: `${path.join(tree, 'bin')}:${process.env.PATH}`, STUB_OUT: out } });
  const seen = fs.existsSync(out) ? Object.fromEntries(fs.readFileSync(out, 'utf8').trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : {};
  check('EYES-D2: industry_eye_check returns the npm script\'s exit code', r.status === 7, `${r.status} ${r.stdout}${r.stderr}`);
  check('EYES-D2: industry_eye_check runs test:<mode> of the host', seen.args === `--prefix ${tree}/host run test:industry-time`, seen.args);
  check('EYES-D2: ESI and the Data API point at the Industry shim, which answers for pilot 90000222', !!seen.EVECYNO_TEST_ESI_BASE_URL && seen.EVECYNO_TEST_DATAAPI_BASE === seen.EVECYNO_TEST_ESI_BASE_URL && seen.corp === '98000001', JSON.stringify(seen));
  check('EYES-D2: the profile, the secrets and the cynod data dir are under tmp/<mode>', ['EVECYNO_TEST_SECRETS_FILE', 'EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR'].every(v => seen[v]?.startsWith(`${tree}/tmp/industry-time/`)), JSON.stringify(seen));
  check('EYES-D2: the SSO metadata comes from the fake SSO and a callback port is set', /\/\.well-known\/oauth-authorization-server$/.test(seen.EVECYNO_TEST_SSO_METADATA_URL ?? '') && Number(seen.EVECYNO_CALLBACK_PORT) > 0, JSON.stringify(seen));
  for (const [what, url] of [['shim', seen.EVECYNO_TEST_ESI_BASE_URL], ['fake SSO', seen.EVECYNO_TEST_SSO_METADATA_URL]]) {
    check(`EYES-D2: the ${what} is stopped afterwards`, !!url && await fetch(url).then(() => false, () => true), url);
  }
  fs.rmSync(tree, { recursive: true, force: true });
}

// Every build step of test.ps1 runs under $BuildLimit (900 s), not $Limit (300 s); its SUMMARY has the keys of test.sh's, in order (flaky is always 0 there: no retry on Windows).
{
  const builds = [...testPs1.matchAll(/Step '([^']*-build[^']*)' (\$\w+)/g)];
  check('RN-M5: build steps were found in test.ps1', builds.length >= 8, String(builds.length));
  for (const [, name, lim] of builds) check(`RN-M5: test.ps1 runs ${name} under $BuildLimit`, lim === '$BuildLimit', lim);
  const keys = (src, re) => [...(re.exec(src)?.[0] ?? '').matchAll(/([a-z-]+)=/g)].map(m => m[1]).filter(k => !['not-selected', 'perf-tier'].includes(k));
  const bashKeys = keys(testSh, /echo "SUMMARY[^\n]*/), psKeys = keys(testPs1, /Write-Host "SUMMARY[^\n]*/);
  check('RN-M5: test.ps1 SUMMARY has the same keys as test.sh, in order', bashKeys.length === 6 && psKeys.join() === bashKeys.join(), `${psKeys} vs ${bashKeys}`);
}

// The Go test steps run under $GoLimit (the Windows PC needs more than 300 s for cynod); a timeout is a named reason, never a bare exit code.
{
  check('WIN-5: test.ps1 defines $GoLimit of at least 900 s', Number(/^\$GoLimit = (\d+)/m.exec(testPs1)?.[1] ?? 0) >= 900);
  const goSteps = [...testPs1.matchAll(/Step '(go-test(?:-hooks)?)' (\$\w+)/g)];
  check('WIN-5: go-test and go-test-hooks were found', goSteps.length === 2, String(goSteps.length));
  for (const [, name, lim] of goSteps) check(`WIN-5: test.ps1 runs ${name} under $GoLimit`, lim === '$GoLimit', lim);
  const step = /\nfunction Step\(.*?\n\}\n/s.exec(testPs1)?.[0] ?? '', verdict = /\nfunction Write-TestVerdict[^]*?\n\}\n/.exec(testPs1)?.[0] ?? '';
  check('WIN-5: Step names a timeout with its limit', /timed out after \$LimitSec s/.test(step), step.slice(0, 80));
  check('WIN-5: Write-TestVerdict and TestStep name a timeout with its limit', /timed out after/.test(verdict) && /Write-TestVerdict \$Name \$log \$rc \$Limit/.test(testPs1));
  check('WIN-5: the --test verdict names a timeout with its limit', /timed out after/.test(/--test=\$\{Mode\}[^\n]*/.exec(testPs1)?.[0] ?? ''));
}

// Linux: test.sh runs the Go test steps under GO_LIMIT (900 s; cynod/internal/engine alone takes ~295 s under -race at low load); run_go uses it.
{
  check('WIN-5: test.sh defines GO_LIMIT of at least 900 s', Number(/^GO_LIMIT=(\d+)/m.exec(testSh)?.[1] ?? 0) >= 900);
check('go test -race gets its own timeout inside GO_LIMIT, above the 10 min default', testSh.match(/go -C cynod test -race -timeout 25m /g)?.length === 2 && Number(/^GO_LIMIT=(\d+)/m.exec(testSh)?.[1] ?? 0) > 25 * 60);
  const goSh = [...testSh.matchAll(/^\s*(run\w*) (go-test(?:-hooks)?) /gm)];
  check('WIN-5: test.sh go-test and go-test-hooks were found', goSh.length === 2, String(goSh.length));
  for (const [, fn, name] of goSh) check(`WIN-5: test.sh runs ${name} with run_go`, fn === 'run_go', fn);
}

// test.ps1 has no memory cap (Windows has no systemd-run) and says so in its header; a plain node step gets a 4 GiB heap limit, an Electron step none.
{
  const head = testPs1.split('\n').slice(0, 25).join('\n');
  check('RN-M7: the test.ps1 header names the memory limit', /^# Memory:[^\n]*no (OS-level )?memory cap[^\n]*--max-old-space-size=4096/m.test(head));
  const inv = /\nfunction Invoke-Step[^]*?\n\}\n/.exec(testPs1)?.[0] ?? '';
  check('RN-M7: Invoke-Step adds --max-old-space-size=4096 for the node exe only', /\$Exe -eq 'node'[^\n]*--max-old-space-size=4096/.test(inv) && (testPs1.match(/max-old-space-size/g) ?? []).length === 2 /* the header and Invoke-Step, no Electron step */);
}

// The end marker rule: a selftest-* step that exits 0 passes only when its log holds exactly one `SELFTEST OK <t> ...` line of its own
// name (a promise that never settles drains the event loop, and the script then exits 0).
{
  const OK = 'SELFTEST OK x 3 checks';
  const verdict = (lines, { step = 'selftest-x', rc = 0 } = {}) => steps(`run ${step} bash -c 'printf "%s\\n" "$@"; exit ${rc}' _ ${lines.map(l => `"${l}"`).join(' ')}`);
  const passes = (name, r, step = 'selftest-x') => check(`end marker: ${name} passes`, r.out.includes(`PASS ${step}\n`) && r.out.includes('pass=1 fail=0'), r.out + r.err);
  const fails = (name, r, why = 'FAIL selftest-x: no end marker') => check(`end marker: ${name} fails`, r.out.includes(why) && r.out.includes('pass=0 fail=1'), r.out + r.err);
  const none = verdict(['PASS a']);
  fails('exit 0 without a marker', none);
  check('end marker: the FAIL line keeps the last log lines', none.out.includes('last lines: PASS a'), none.out);
  passes('a marker among other lines', verdict(['PASS a', OK, 'late stderr']));
  fails('the marker of another step', verdict(['SELFTEST OK y 3 checks']));
  fails('a bare SELFTEST OK', verdict(['SELFTEST OK']));
  fails('a marker inside a longer line', verdict([`child: ${OK}`]));
  fails('a marker with a tail', verdict([`${OK} and more`]));
  fails('the marker twice', verdict([OK, OK]));
  fails('a marker in another case', verdict([OK.toLowerCase()]));
  fails('0 checks without a reason', verdict(['SELFTEST OK x 0 checks']));
  passes('0 checks with a reason', verdict(['SELFTEST OK x 0 checks: nothing to check here']));
  fails('exit 1 with a marker', verdict([OK], { rc: 1 }), 'FAIL selftest-x: exit 1; ');
  passes('a step that is no selftest, without a marker', verdict(['PASS a'], { step: 'other' }), 'other');
  const step = /\nfunction Step\([^]*?\n\}\n/.exec(testPs1)?.[0] ?? '';
  check('end marker: test.ps1 Step keys the rule on a selftest- step that exits 0', step.includes("if ($rc -eq 0 -and $Name -cmatch '^selftest-') {"), step);
  check('end marker: test.ps1 Step has the same line pattern, case-sensitive, with the escaped step name',
    step.includes("'^SELFTEST OK ' + [regex]::Escape($Name.Substring(9)) + ' ([1-9][0-9]* checks|0 checks: .+)$'") && step.includes('$_ -cmatch $re'), step);
  check('end marker: test.ps1 Step wants exactly one line', step.includes('if ($marks.Count -ne 1) {') && step.includes('"no end marker; '), step);
  check('end marker: test.ps1 Step is ASCII (Windows PowerShell 5.1 reads the file as ANSI)', /^[\x00-\x7f]+$/.test(step));
}

fs.rmSync(scratch, { recursive: true, force: true });
if (fails.length) { for (const f of fails) console.log(`FAIL ${f}`); console.log(`SELFTEST FAILED test-runner ${fails.length} of ${checks} checks`); process.exit(1); }
console.log(`SELFTEST OK test-runner ${checks} checks`);
