// selftest-owner-build: the argument handling of scripts/owner-test-build.sh in a scratch repository (a copy of the script in a repo with a main branch
// and one linked worktree). Every run uses --dry-run (or the setup-only seam), so no build starts.
// NOT covered (they need a real build): the pgrep branch on a live electron of the real host, the stale dev.evecyno.* removal, the %q start line.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
let checks = 0; // for the end line the runner requires (see host/src/selfcheck.ts)
const check = (name, ok, detail = '') => { checks++; if (!ok) fails.push(`${name}${detail ? `: ${detail}` : ''}`); };

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-ownerbuild-')));
try {
  const main = path.join(base, 'main'), wt = path.join(base, 'owner'), plain = path.join(base, 'plain');
  const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };
  fs.mkdirSync(path.join(main, 'scripts'), { recursive: true });
  fs.copyFileSync(process.env.OWNER_BUILD_SCRIPT || path.join(root, 'scripts', 'owner-test-build.sh'), path.join(main, 'scripts', 'owner-test-build.sh'));
  fs.writeFileSync(path.join(main, 'README'), 'x\n');
  git(main, 'init', '-q', '-b', 'main'); git(main, 'add', '-A'); git(main, 'commit', '-q', '-m', 'one');
  git(main, 'worktree', 'add', '-q', '--detach', wt, 'main');
  fs.mkdirSync(plain);
  const script = path.join(main, 'scripts', 'owner-test-build.sh');
  const run = (args, env = {}, cwd = base) => { const r = spawnSync('bash', [script, ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: base, ...env } }); return { rc: r.status, out: r.stdout, err: r.stderr }; };

  let r = run(['--help']);
  check('--help: exit 0 and usage on stdout', r.rc === 0 && r.out.includes('usage:') && r.err === '', JSON.stringify(r));
  r = run(['--bogus']);
  check('unknown flag: exit 2 naming it', r.rc === 2 && r.err.includes('--bogus'), JSON.stringify(r));
  r = run(['--dir']);
  check('--dir without a value: exit 2', r.rc === 2, JSON.stringify(r));
  r = run(['--dir', wt, '--ref', 'no-such-ref', '--dry-run']);
  check('unknown ref: refused', r.rc === 1 && r.err.includes('no-such-ref'), JSON.stringify(r));

  r = run(['--dir', main, '--dry-run']);
  check('--dir = the main checkout: refused', r.rc === 1 && r.err.includes('main checkout'), JSON.stringify(r));
  r = run(['--dir', path.join(main, '.'), '--dry-run'], {}, main);
  check('--dir = the main checkout through a relative path: refused', r.rc === 1 && r.err.includes('main checkout'), JSON.stringify(r));
  r = run(['--dir', plain, '--dry-run']);
  check('--dir = an existing folder that is no worktree: refused', r.rc === 1 && r.err.includes('not a worktree'), JSON.stringify(r));
  const gdOf = d => path.resolve(d, git(d, 'rev-parse', '--git-dir').trim());
  r = run(['--dir', wt, '--dry-run']);
  check('clean detached worktree without the marker: refused naming --adopt', r.rc === 1 && r.err.includes('--adopt'), JSON.stringify(r));
  fs.mkdirSync(path.join(gdOf(wt), 'rebase-merge'));
  for (const extra of [[], ['--adopt']]) {
    r = run(['--dir', wt, ...extra, '--dry-run']);
    check(`mid-rebase worktree ${extra.join(' ') || '(no flag)'}: refused, no marker written`, r.rc === 1 && r.err.includes('rebase-merge') && !fs.existsSync(path.join(gdOf(wt), 'owner-test-build')), JSON.stringify(r));
  }
  fs.rmdirSync(path.join(gdOf(wt), 'rebase-merge'));
  fs.writeFileSync(path.join(gdOf(wt), 'sequencer'), '');
  r = run(['--dir', wt, '--adopt', '--dry-run']);
  check('sequencer state: refused, no marker', r.rc === 1 && r.err.includes('sequencer') && !fs.existsSync(path.join(gdOf(wt), 'owner-test-build')), JSON.stringify(r));
  fs.rmSync(path.join(gdOf(wt), 'sequencer'));
  fs.writeFileSync(path.join(wt, 'dirty.txt'), 'x\n');
  r = run(['--dir', wt, '--adopt', '--dry-run']);
  check('--adopt on a dirty tree: refused, no marker', r.rc === 1 && r.err.includes('uncommitted') && !fs.existsSync(path.join(gdOf(wt), 'owner-test-build')), JSON.stringify(r));
  fs.rmSync(path.join(wt, 'dirty.txt'));
  r = run(['--dir', main, '--adopt', '--dry-run']);
  check('--adopt on the primary: refused', r.rc === 1 && r.err.includes('main checkout') && !fs.existsSync(path.join(gdOf(main), 'owner-test-build')), JSON.stringify(r));
  r = run(['--dir', wt, '--adopt', '--dry-run']);
  check('--adopt on a clean detached worktree: accepted, marker written', r.rc === 0 && r.out.includes('adopted') && fs.existsSync(path.join(gdOf(wt), 'owner-test-build')), JSON.stringify(r));
  // a commit made in the detached owner worktree is not on any ref: refused; once a branch holds it, the flow works again
  fs.writeFileSync(path.join(wt, 'mine.txt'), 'x\n'); git(wt, 'add', 'mine.txt'); git(wt, 'commit', '-q', '-m', 'owner work');
  r = run(['--dir', wt, '--dry-run']);
  check('commit in the detached owner worktree: refused (would orphan)', r.rc === 1 && r.err.includes('orphan'), JSON.stringify(r));
  git(wt, 'branch', 'keep-owner-work');
  r = run(['--dir', wt, '--dry-run']);
  check('same commit kept by a branch: accepted', r.rc === 0, JSON.stringify(r));
  git(wt, 'checkout', '-q', '--detach', 'main'); git(main, 'branch', '-q', '-D', 'keep-owner-work');
  r = run(['--dir', 'owner', '--dry-run']);
  check('--dir given as a really relative path (cwd = parent): accepted', r.rc === 0 && r.out.includes('existing worktree'), JSON.stringify(r));
  r = run(['--dir', wt, '--dry-run']);
  check('--dir = a clean linked worktree: accepted by --dry-run', r.rc === 0 && r.out.includes('dry run') && r.out.includes('existing worktree'), JSON.stringify(r));
  r = run(['--dir', path.join(base, 'new-owner'), '--dry-run']);
  check('--dir = a missing folder: accepted by --dry-run as a new worktree, nothing created', r.rc === 0 && r.out.includes('new worktree') && !fs.existsSync(path.join(base, 'new-owner')), JSON.stringify(r));

  // another lane's worktree (on a branch) is never used
  const lane = path.join(base, 'lane');
  git(main, 'worktree', 'add', '-q', '-b', 'lane-branch', lane, 'main');
  r = run(['--dir', lane, '--dry-run']);
  check('--dir = a clean worktree on a branch: refused naming the branch', r.rc === 1 && r.err.includes('lane-branch'), JSON.stringify(r));
  r = run(['--dir', lane, '--adopt', '--dry-run']);
  check('--adopt does not adopt a worktree on a branch', r.rc === 1 && r.err.includes('lane-branch') && !fs.existsSync(path.join(gdOf(lane), 'owner-test-build')), JSON.stringify(r));
  fs.writeFileSync(path.join(gdOf(lane), 'owner-test-build'), '');
  r = run(['--dir', lane, '--dry-run']);
  check('marked owner worktree on a branch: refused with the switch --detach way out', r.rc === 1 && r.err.includes('switch --detach') && !r.err.includes("another lane"), JSON.stringify(r));
  // creation path: the seam stops after the worktree exists and is marked
  const made = path.join(base, 'made');
  r = run(['--dir', made, '--dry-run']);
  check('--dry-run on a missing path says the marker would be written, creates nothing', r.rc === 0 && r.out.includes('marker would be written') && !fs.existsSync(made), JSON.stringify(r));
  r = run(['--dir', made], { OWNER_TEST_BUILD_STOP_AFTER_SETUP: '1' });
  check('created worktree: marked', r.rc === 0 && fs.existsSync(path.join(gdOf(made), 'owner-test-build')), JSON.stringify(r));
  check('created worktree: detached', spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: made }).status !== 0);
  // a missing path inside any checkout is refused
  for (const [n, d] of [['main', path.join(main, 'sub')], ['lane', path.join(lane, 'sub', 'deeper')], ['owner worktree', path.join(wt, 'sub')]]) {
    r = run(['--dir', d, '--dry-run']);
    check(`--dir = a missing path inside the ${n} checkout: refused`, r.rc === 1 && r.err.includes('inside the checkout') && !fs.existsSync(d), JSON.stringify(r));
  }
  // the default dir comes from the primary worktree's parent, also from a linked worktree nested in the primary
  const iso = path.join(main, '.claude', 'worktrees', 'iso');
  git(main, 'worktree', 'add', '-q', '--detach', iso, 'main');
  r = spawnSync('bash', [path.join(iso, 'scripts', 'owner-test-build.sh'), '--dry-run'], { cwd: iso, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: base } });
  check('default dir from an isolated linked worktree: <primary parent>/eve-cyno-desktop-wt-owner', r.status === 0 && r.stdout.includes(` in ${path.join(base, 'eve-cyno-desktop-wt-owner')} `), JSON.stringify({ rc: r.status, out: r.stdout, err: r.stderr }));

  // host/plugins/ (the build's own output) is not a change; any other untracked file is
  fs.mkdirSync(path.join(wt, 'host', 'plugins'), { recursive: true }); fs.writeFileSync(path.join(wt, 'host', 'plugins', 'a'), '1');
  r = run(['--dir', wt, '--dry-run']);
  check('untracked host/plugins/ only: still clean', r.rc === 0, JSON.stringify(r));
  fs.writeFileSync(path.join(wt, 'mine.txt'), 'owner work');
  r = run(['--dir', wt, '--dry-run']);
  check('an uncommitted owner file: refused, the file kept', r.rc === 1 && r.err.includes('uncommitted') && fs.readFileSync(path.join(wt, 'mine.txt'), 'utf8') === 'owner work', JSON.stringify(r));
  fs.rmSync(path.join(wt, 'mine.txt'));
  fs.writeFileSync(path.join(wt, 'README'), 'changed\n');
  r = run(['--dir', wt, '--dry-run']);
  check('a modified tracked file: refused', r.rc === 1 && r.err.includes('uncommitted'), JSON.stringify(r));
  fs.writeFileSync(path.join(wt, 'README'), 'x\n');

  // --fresh-profile moves the profile aside (content kept), at the path EVE_CYNO_TEST_PROFILE names
  const profile = path.join(base, 'profile');
  fs.mkdirSync(path.join(profile, 'electron'), { recursive: true }); fs.writeFileSync(path.join(profile, 'electron', 'state.json'), '{"a":1}');
  r = run(['--dir', wt, '--fresh-profile', '--dry-run'], { EVE_CYNO_TEST_PROFILE: profile });
  const moved = fs.readdirSync(base).filter(n => /^profile\.\d{8}-\d{6}$/.test(n));
  check('--fresh-profile: moved to <profile>.<timestamp>, original gone, content kept, name reported',
    r.rc === 0 && !fs.existsSync(profile) && moved.length === 1 && fs.readFileSync(path.join(base, moved[0], 'electron', 'state.json'), 'utf8') === '{"a":1}' && r.out.includes(moved[0]), JSON.stringify({ r, moved }));
  r = run(['--dir', wt, '--fresh-profile', '--dry-run'], { EVE_CYNO_TEST_PROFILE: profile });
  check('--fresh-profile without a profile: nothing to move, exit 0', r.rc === 0 && r.out.includes('nothing to move'), JSON.stringify(r));
  fs.mkdirSync(profile, { recursive: true }); r = run(['--dir', main, '--fresh-profile', '--dry-run'], { EVE_CYNO_TEST_PROFILE: profile });
  check('a refused --dir leaves the profile alone', r.rc === 1 && fs.existsSync(profile), JSON.stringify(r));

  // a live test app (SingletonLock naming a live pid) blocks the run and leaves the profile alone
  const lockProf = path.join(base, 'lockprof');
  fs.mkdirSync(lockProf, { recursive: true }); fs.symlinkSync(`host-${process.pid}`, path.join(lockProf, 'SingletonLock'));
  for (const extra of [[], ['--fresh-profile']]) {
    r = run(['--dir', wt, ...extra, '--dry-run'], { EVE_CYNO_TEST_PROFILE: lockProf });
    check(`live test app ${extra.join(' ') || '(no flag)'}: refused, asks to close it, profile kept`, r.rc === 1 && r.err.includes('close it') && fs.lstatSync(path.join(lockProf, 'SingletonLock'), { throwIfNoEntry: false }) !== undefined, JSON.stringify(r));
  }
  fs.rmSync(path.join(lockProf, 'SingletonLock'), { force: true }); fs.symlinkSync('host-2147483646', path.join(lockProf, 'SingletonLock'));
  r = run(['--dir', wt, '--dry-run'], { EVE_CYNO_TEST_PROFILE: lockProf });
  check('stale SingletonLock (dead pid): not a live app', r.rc === 0, JSON.stringify(r));

  // pgrep gets the worktree path as a literal, also with ERE characters in the name
  const odd = path.join(base, 'ow+n(er)');
  git(main, 'worktree', 'add', '-q', '--detach', odd, 'main');
  r = run(['--dir', odd, '--adopt', '--dry-run']);
  check('worktree with + and ( in its name: adopted', r.rc === 0, JSON.stringify(r));
  const child = spawn('bash', ['-c', 'sleep 30; :', '_', `${odd}/host/node_modules/electron`], { stdio: 'ignore' });
  try {
    await new Promise(res => setTimeout(res, 300));
    r = run(['--dir', odd, '--dry-run']);
    check('live electron of a worktree named ow+n(er): found, refused', r.rc === 1 && r.err.includes('close it'), JSON.stringify(r));
  } finally { child.kill(); }
  await new Promise(res => setTimeout(res, 200));
  r = run(['--dir', odd, '--dry-run']);
  check('no electron running in ow+n(er): accepted', r.rc === 0, JSON.stringify(r));

  // XDG_CONFIG_HOME decides the default profile path
  fs.mkdirSync(path.join(base, 'xdg', 'eve-cyno-desktop-test'), { recursive: true });
  r = run(['--dir', wt, '--fresh-profile', '--dry-run'], { XDG_CONFIG_HOME: path.join(base, 'xdg') });
  check('XDG_CONFIG_HOME: the profile under it is moved, keychain note printed', r.rc === 0 && !fs.existsSync(path.join(base, 'xdg', 'eve-cyno-desktop-test')) && r.out.includes('keychain'), JSON.stringify(r));

  r = run(['--dir', wt, '--fresh-profile', '--dry-run'], { EVE_CYNO_TEST_PROFILE: path.join(base, 'onb-profile') });
  check('start line carries EVECYNO_TEST_ONBOARDING=1 and a note says why', /== start: cd .*EVECYNO_TEST_ONBOARDING=1 npm --prefix host start/.test(r.out) && r.out.includes('skips the first-run wizard'), JSON.stringify(r));

  // a failing git status is an error, not "clean"
  const idx = path.join(path.resolve(wt, git(wt, 'rev-parse', '--git-dir').trim()), 'index'), saved = fs.readFileSync(idx);
  fs.writeFileSync(idx, 'garbage');
  r = run(['--dir', wt, '--dry-run']);
  check('git status failing: refused, not treated as clean', r.rc === 1 && r.err.includes('git status failed'), JSON.stringify(r));
  fs.writeFileSync(idx, saved);
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}

// Every scope of the owner build script keeps the memory limit and none has a CPU limit or nice.
{
  const src = fs.readFileSync(path.join(root, 'scripts', 'owner-test-build.sh'), 'utf8');
  const scopes = src.split('systemd-run --user --scope').slice(1);
  check('I2: owner-test-build.sh has its scopes, each with the memory limit and no CPU limit', scopes.length === 2 && scopes.every(c => /^ -q -p MemoryMax=2G -p MemorySwapMax=0 (true|timeout) /.test(c)), `${scopes.length} scopes`);
  check('I2: owner-test-build.sh has no CPU limit, nice or heavy-slot', !/CPUQuota|AllowedCPUs|\bnice\b|heavy-slot|\btaskset\b/.test(src), (src.split('\n').find(l => /CPUQuota|AllowedCPUs|\bnice\b|heavy-slot|\btaskset\b/.test(l)) ?? ''));
}

if (fails.length) { console.error(`FAIL selftest-owner-build (${fails.length})\n- ${fails.join('\n- ')}`); console.log(`SELFTEST FAILED owner-build ${fails.length} of ${checks} checks`); process.exit(1); }
console.log(`SELFTEST OK owner-build ${checks} checks`);
