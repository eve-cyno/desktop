// selftest-gate-parallel: the parallel merge gate (scripts/gate-parallel.sh, scripts/gate-plan.mjs) and the pieces test.sh shares with it.
// First: the three whole-run scans of test.sh (scripts/test-scans.sh) on stub roots. Then the plan, the select-steps exports and the fallback timings. No real step runs here.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fails = [];
let checks = 0; // for the end line the runner requires (see host/src/selfcheck.ts)
const check = (name, ok, detail = '') => { checks++; if (!ok) fails.push(`${name}${detail ? `: ${detail}` : ''}`); };
const testSh = fs.readFileSync(path.join(root, 'test.sh'), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-gate-'));
const HOME = path.join(tmp, 'home-of-nobody');
// every gate run and merge of this selftest appends its flaky history here, never to the user's own file
const FLAKY_LOG = path.join(tmp, 'gate-flaky.tsv');
process.env.EVECYNO_GATE_FLAKY_LOG = FLAKY_LOG;

// ---------------------------------------------------------------------------------------------------------------------
// test-scans.sh
// ---------------------------------------------------------------------------------------------------------------------
const FAKE_JWT = 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2Utc3NvLTEiLCJ0eXAiOiJKV1QifQ';
const sec = ms => new Date(Date.now() + ms);
// mkroot(name): a stub root with tmp/.run-start (mtime 10 s ago) and tmp/test-logs.
const mkroot = name => {
  const r = path.join(tmp, name);
  fs.mkdirSync(path.join(r, 'tmp', 'test-logs'), { recursive: true });
  const stamp = path.join(r, 'tmp', '.run-start');
  fs.writeFileSync(stamp, '');
  fs.utimesSync(stamp, sec(-10_000), sec(-10_000));
  return r;
};
// put(root, rel, text, ageMs): a file in the root; ageMs < -10000 is older than the stamp, anything above is newer.
const put = (r, rel, text, ageMs = 0) => {
  const f = path.join(r, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  fs.utimesSync(f, sec(ageMs), sec(ageMs));
  return f;
};
// scan(fn, ...roots): source test-scans.sh and call the function; { rc, out }.
const scan = (fn, ...roots) => {
  const r = spawnSync('bash', ['-c', `HOME=${JSON.stringify(HOME)}; . scripts/test-scans.sh; out=$(${fn} "$@"); rc=$?; echo "$rc"; printf '%s' "$out"`, '_', ...roots],
    { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH } });
  const [rc, ...rest] = r.stdout.split('\n');
  return { rc: Number(rc), out: rest.join('\n'), stderr: r.stderr };
};
const names = out => out.split(/\s+/).filter(Boolean);

// scan_no_names
{
  const a = mkroot('n1'), b = mkroot('n2');
  check('no_names: files exist', fs.existsSync(path.join(root, 'scripts', 'test-scans.sh')));
  let s = scan('scan_no_names', a);
  check('no_names: clean root prints nothing', s.rc === 0 && s.out === '', JSON.stringify(s));
  put(b, 'tmp/test-logs/ui-home.log', 'x Pilot One y\n');
  s = scan('scan_no_names', a, b);
  check('no_names: a name in the second root gives <root>/<file>', names(s.out).join() === 'n2/ui-home.log', JSON.stringify(s));
  s = scan('scan_no_names', b);
  check('no_names: one root gives the bare file name (the text of test.sh)', names(s.out).join() === 'ui-home.log', JSON.stringify(s));
  put(a, 'tmp/test-logs/old.log', 'Pilot One\n', -60_000);
  s = scan('scan_no_names', a);
  check('no_names: a log older than its own root stamp is ignored', s.out === '', JSON.stringify(s));
  put(a, 'tmp/test-logs/fake-eve.log', 'Pilot One\n');
  s = scan('scan_no_names', a);
  check('no_names: fake-eve.log is skipped', s.out === '', JSON.stringify(s));
  put(a, 'tmp/test-logs/other.log', 'Ąśka Test\n');
  s = scan('scan_no_names', a);
  check('no_names: the second invented name is found', names(s.out).join() === 'other.log', JSON.stringify(s));
  const c = mkroot('n3');
  put(c, 'tmp/electron-user-data/logs/eve-cyno.log.1', `opened ${HOME}/x\n`);
  s = scan('scan_no_names', c);
  check('no_names: $HOME in an app log is reported as home-path-in', s.out === 'home-path-in:eve-cyno.log.1', JSON.stringify(s));
  put(c, 'tmp/e2e-esi/electron/logs/eve-cyno.log', 'Pilot One\n');
  s = scan('scan_no_names', c);
  check('no_names: the e2e profile log is scanned', names(s.out).join(' ') === 'eve-cyno.log home-path-in:eve-cyno.log.1', JSON.stringify(s));
  s = scan('scan_no_names', a, c);
  check('no_names: several roots prefix the home leak names', s.out.includes('home-path-in:n3/eve-cyno.log.1') && s.out.includes('n3/eve-cyno.log'), JSON.stringify(s));
  const d = mkroot('n4');
  put(d, 'tmp/test-logs/ok.log', 'nothing here\n');
  put(d, 'tmp/e2e-esi/electron/logs/eve-cyno.log', 'fine\n', -60_000);
  s = scan('scan_no_names', d);
  check('no_names: an app log older than the stamp is ignored', s.out === '', JSON.stringify(s));
}

// scan_sb_kinds
{
  const KINDS = ['host:index', 'host:characters', 'host:popout', 'host:toast', 'plugin', 'thumb:thumb'];
  const a = mkroot('k1'), b = mkroot('k2');
  put(a, 'tmp/test-logs/a.log', `SB_ALL kinds=${KINDS.slice(0, 3).join(',')} n=3\n`);
  put(b, 'tmp/test-logs/b.log', `SB_ALL kinds=${KINDS.slice(3).join(',')} n=3\n`);
  let s = scan('scan_sb_kinds', a);
  check('sb_kinds: one root alone lacks the other three', names(s.out).join() === 'host:toast,plugin,thumb:thumb'.split(',').join(), JSON.stringify(s));
  s = scan('scan_sb_kinds', b);
  check('sb_kinds: the other root lacks the first three', names(s.out).join() === 'host:index,host:characters,host:popout', JSON.stringify(s));
  s = scan('scan_sb_kinds', a, b);
  check('sb_kinds: complete across two roots', s.rc === 0 && s.out === '', JSON.stringify(s));
  const c = mkroot('k3');
  put(c, 'tmp/test-logs/c.log', `SB_ALL kinds=${KINDS.join(',')} n=6\n`, -60_000);
  s = scan('scan_sb_kinds', c);
  check('sb_kinds: a log older than its stamp counts for nothing', names(s.out).length === 6, JSON.stringify(s));
  s = scan('scan_sb_kinds', c, a, b);
  check('sb_kinds: a stale root does not hide nor add kinds', s.out === '', JSON.stringify(s));
}

// scan_fake_tokens
{
  const mk = (n, withE2e = true, withSso = true) => {
    const r = mkroot(n);
    if (withE2e) put(r, 'tmp/e2e-esi/electron/logs/eve-cyno.log', 'started\n');
    if (withSso) put(r, 'tmp/test-logs/fake-sso.log', 'FAKE_SSO_READY 1234\n');
    return r;
  };
  let s = scan('scan_fake_tokens', mk('t0', false, false));
  check('fake_tokens: no e2e log and no fake-sso log gives rc 3', s.rc === 3 && s.out === '', JSON.stringify(s));
  s = scan('scan_fake_tokens', mk('t0b', true, false), mk('t0c', false, true));
  check('fake_tokens: the two logs in different roots do not count: rc 3', s.rc === 3, JSON.stringify(s));
  const a = mk('t1'), b = mk('t2', false, false), c = mk('t3', false, false);
  s = scan('scan_fake_tokens', a, b, c);
  check('fake_tokens: one root with both logs is enough; clean is rc 0 and empty', s.rc === 0 && s.out === '', JSON.stringify(s));
  put(c, 'tmp/test-logs/step.log', 'got FAKE-TOKEN-abc\n');
  s = scan('scan_fake_tokens', a, b, c);
  check('fake_tokens: a token in s3 is found as t3/<path>', s.rc === 0 && names(s.out).join() === 't3/tmp/test-logs/step.log', JSON.stringify(s));
  s = scan('scan_fake_tokens', a);
  check('fake_tokens: s3 is not scanned when it is not given', s.out === '', JSON.stringify(s));
  put(b, 'tmp/fitmanager/electron/logs/eve-cyno.log.2', `jwt ${FAKE_JWT}.x\n`);
  s = scan('scan_fake_tokens', a, b);
  check('fake_tokens: the JWT header in a step profile log is found', names(s.out).join() === 't2/tmp/fitmanager/electron/logs/eve-cyno.log.2', JSON.stringify(s));
  put(a, 'tmp/test-logs/stale.log', 'FAKE-TOKEN-zz\n', -60_000);
  s = scan('scan_fake_tokens', a);
  check('fake_tokens: a stale log is ignored', s.out === '', JSON.stringify(s));
  const old = mk('t4');
  fs.utimesSync(path.join(old, 'tmp/e2e-esi/electron/logs/eve-cyno.log'), sec(-60_000), sec(-60_000));
  s = scan('scan_fake_tokens', old);
  check('fake_tokens: an e2e log older than the stamp is nothing to scan: rc 3', s.rc === 3, JSON.stringify(s));
  const one = mk('t5');
  put(one, 'tmp/test-logs/leak.log', 'FAKE-TOKEN-1\n');
  s = scan('scan_fake_tokens', one);
  check('fake_tokens: one root gives tmp/test-logs/<file> (the text of test.sh)', names(s.out).join() === 'tmp/test-logs/leak.log', JSON.stringify(s));
}

// test.sh calls the functions and holds no inline scan of its own
{
  check('test.sh: sources scripts/test-scans.sh', /^\. "\$ROOT\/scripts\/test-scans\.sh"/m.test(testSh));
  check('test.sh: scan_no_names "$ROOT"', /\$\(scan_no_names "\$ROOT"\)/.test(testSh));
  check('test.sh: scan_sb_kinds "$ROOT"', /\$\(scan_sb_kinds "\$ROOT"\)/.test(testSh));
  check('test.sh: scan_fake_tokens "$ROOT"', /\$\(scan_fake_tokens "\$ROOT"\)/.test(testSh));
  check('test.sh: no inline -newer "$RUN_STAMP" scan is left', !testSh.includes('-newer "$RUN_STAMP"'));
  check('test.sh: prints the memory.peak info line', /info cap: memory\.peak/.test(testSh));
}

// ---------------------------------------------------------------------------------------------------------------------
// The plan (scripts/gate-plan.mjs plan, shards), the exports of select-steps.mjs, the fallback timings
// ---------------------------------------------------------------------------------------------------------------------
const sel = await import('./select-steps.mjs');
const { ALL_STEPS, PERF_STEPS, WHOLE_RUN, NO_VERDICT, TOOLCHAIN, ONLY_REFUSED, gateSteps, onlySelection } = sel;
let gp = null;
try { gp = await import('./gate-plan.mjs'); } catch (e) { check('gate-plan.mjs loads', false, String(e.message).split('\n')[0]); }
const fallbackRows = fs.existsSync(path.join(root, 'scripts', 'gate-timings.tsv')) ? fs.readFileSync(path.join(root, 'scripts', 'gate-timings.tsv'), 'utf8').split('\n').filter(Boolean) : [];
const gate = gateSteps();
{
  check('exports: gateSteps is ALL_STEPS minus the perf tier, the whole-run checks and quit-signals-sigint',
    gate.length === ALL_STEPS.length - PERF_STEPS.length - WHOLE_RUN.length - NO_VERDICT.length && gate.every(x => ALL_STEPS.includes(x)) && ALL_STEPS.every(x => gate.includes(x) !== [...PERF_STEPS, ...WHOLE_RUN, ...NO_VERDICT].includes(x)));
  check('exports: gateSteps keeps the table order', gate.join() === ALL_STEPS.filter(x => gate.includes(x)).join());
  check('exports: WHOLE_RUN and NO_VERDICT are the named steps', WHOLE_RUN.join() === 'no-fake-tokens,sb-all-kinds,no-names' && NO_VERDICT.join() === 'quit-signals-sigint');
  check('exports: thirteen perf steps', PERF_STEPS.length === 13 && PERF_STEPS.every(x => ALL_STEPS.includes(x)));
  check('wiring: selftest-gate-parallel is in ALL_STEPS and is planned', ALL_STEPS.includes('selftest-gate-parallel') && gate.includes('selftest-gate-parallel'));
  check('wiring: test.sh runs selftest-gate-parallel', /^  run selftest-gate-parallel node scripts\/selftest-gate-parallel\.mjs$/m.test(testSh));
  const rows = new Map(fallbackRows.map(l => l.split('\t')));
  check('timings: every row is "<step><TAB><seconds>"', fallbackRows.every(l => /^[a-z0-9][A-Za-z0-9.:-]*\t\d+(\.\d+)?$/.test(l)), fallbackRows.find(l => !/^[a-z0-9][A-Za-z0-9.:-]*\t\d+(\.\d+)?$/.test(l)));
  check('timings: no step twice', rows.size === fallbackRows.length);
  check('timings: every planned step has a fallback row (a new step needs one row)', gate.every(x => rows.has(x)), gate.filter(x => !rows.has(x)).join(' '));
  check('timings: no row for a step that is not in ALL_STEPS', [...rows.keys()].every(x => ALL_STEPS.includes(x)), [...rows.keys()].filter(x => !ALL_STEPS.includes(x)).join(' '));
}
// the decisions of the second run of the red steps (redSteps, afterAlone)
if (gp?.redSteps) {
  const { redSteps, afterAlone } = gp;
  const sum = f => `SUMMARY pass=10 known-fail=0 fixed-known=0 skip=2 flaky=1 fail=${f} perf-tier=13`;
  const asText = a => a.map(x => `${x.shard ?? '-'}:${x.step}`).join();
  const merged = ['FAIL licenses: boom [log s1/tmp/test-logs/licenses.log]', 'FAIL ui-home: no verdict from any shard (planned in s2)', 'FAIL no-names: a fake pilot name', 'FAIL parallel-shard-2: exit 137', sum(4)].join('\n');
  check('redSteps: the FAIL lines that --only can name, with the shard of their log; no whole-run check, no dead shard', asText(redSteps(merged)) === 's1:licenses,-:ui-home', asText(redSteps(merged)));
  const red = n => [...gate.filter(x => !ONLY_REFUSED[x]).slice(0, n).map(x => `FAIL ${x}: boom [log s0/tmp/test-logs/${x}.log]`), sum(n)].join('\n');
  check('redSteps: 5 red steps run again, 6 do not, none named gives none', redSteps(red(5)).length === 5 && redSteps(red(6)).length === 0 && redSteps(`FAIL no-names: x\n${sum(1)}`).length === 0);
  const q = ['FAIL stack-margin: slow [log red-logs/quiet-stack-margin.log]', 'FAIL licenses: boom [log s1/tmp/test-logs/licenses.log]', sum(2)].join('\n');
  check('redSteps: a red quiet step already ran alone and is not run again', asText(redSteps(q)) === 's1:licenses', asText(redSteps(q)));
  check('redSteps: the quiet ones count towards the 5', redSteps(`FAIL fit: slow\n${red(5)}`).length === 0 && redSteps(`FAIL fit: slow\n${red(4)}`).length === 4);
  const green = 'PASS licenses\nSUMMARY (--only: not a gate) pass=1 known-fail=0 fixed-known=0 skip=0 flaky=0 fail=0 not-selected=0\n';
  const one = (extra = []) => ['PASS fake-eve', 'FAIL licenses: first | second [log s1/tmp/test-logs/licenses.log]', ...extra, sum(1 + extra.filter(l => l.startsWith('FAIL')).length)].join('\n');
  const a = afterAlone(one(), green, 0, { 's1:licenses': '/l/s1-licenses.log' });
  check('afterAlone: green alone is FLAKY, the counts move, exit 0, green', a.exit === 0 && a.green && a.lines.join('\n') === 'FLAKY licenses: red beside the other shards (first), green alone [log /l/s1-licenses.log]\n  flaky licenses: first (green alone)\nSUMMARY pass=10 known-fail=0 fixed-known=0 skip=2 flaky=2 fail=0 perf-tier=13', a.lines.join('|'));
  const skipped = afterAlone(one(), 'SKIP licenses: no tool\n' + green.split('\n')[1], 0, {});
  check('afterAlone: a step that is not PASS alone stays FAIL', skipped.exit === 1 && !skipped.green && skipped.lines.some(l => l === 'FAIL licenses: red again alone: SKIP: no tool'), skipped.lines.join('|'));
  check('afterAlone: no alone output is red', afterAlone(one(), null, null, {}).exit === 1);
  check('afterAlone: a non-zero alone exit is red even with the steps PASS', afterAlone(one(), green, 1, {}).exit === 1);
  check('afterAlone: another FAIL of the merge or a FIXED-KNOWN keeps exit 1', afterAlone(one(['FAIL no-names: leak']), green, 0, {}).exit === 1 && afterAlone(one(['FIXED-KNOWN ui-home: gone']).replace('fixed-known=0', 'fixed-known=1'), green, 0, {}).exit === 1);
  const sk = afterAlone(one(['SKIP gamelog: build failed']), green, 0, {});
  check('afterAlone: a step skipped because a build failed was not tested: exit 1', sk.exit === 1 && !sk.green && sk.lines.some(l => /^info .*build failed/.test(l)), sk.lines.join('|'));
  // every SKIP of test.sh that a failed prerequisite causes, with its exact text
  {
    const sh = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test.sh'), 'utf8');
    const prereq = ['build failed', 'build or dist-linux failed',
      'packages/dogma-wasm/build/dist is missing (dogma-wasm-build failed or did not run)', 'electron binary missing'];
    check('afterAlone: the SKIP reasons under test are the ones test.sh prints', prereq.every(w => sh.includes(`"${w}"`)), prereq.filter(w => !sh.includes(`"${w}"`)).join('|'));
    for (const why of prereq) {
      const u = afterAlone(one([`SKIP quit-signals: ${why}`]), green, 0, {});
      check(`afterAlone: SKIP "${why.split(' (')[0]}" means not tested: exit 1`, u.exit === 1 && !u.green && u.lines.some(l => /^info alone: 1 steps .*shards or in the quiet run/.test(l)), u.lines.join('|'));
    }
    // an inline plugin build that fails is a FAIL of its step, so test.sh prints no such SKIP and the planner has no rule for one
    check('test.sh prints no SKIP for a failed inline build', !/skip [^\n]*"(plugin|dogma-wasm) build failed/.test(sh));
    const pbm = ['FAIL abyss-market: plugin build failed (tmp/test-logs/abyss-market-build.log) [log s1/tmp/test-logs/abyss-market.log]', sum(1)].join('\n');
    check('redSteps: a failed inline build is a red step like any other', asText(redSteps(pbm)) === 's1:abyss-market', asText(redSteps(pbm)));
    const pb = afterAlone(pbm, 'FAIL abyss-market: plugin build failed (tmp/test-logs/abyss-market-build.log)\nSUMMARY (--only: not a gate) pass=0 known-fail=0 fixed-known=0 skip=0 flaky=0 fail=1 not-selected=0\n', 1, {});
    check('afterAlone: a failed inline build that fails again alone is red: exit 1, not green', pb.exit === 1 && !pb.green && pb.lines.some(l => /^FAIL abyss-market: red again alone/.test(l)), pb.lines.join('|'));
    const env = ['xdotool not installed', 'no DISPLAY (no desktop session)', 'an EVE client is open (close EVE, run the step again)'];
    check('afterAlone: a SKIP of the machine is not a failed prerequisite', env.every(w => afterAlone(one([`SKIP budget: ${w}`]), green, 0, {}).exit === 0));
  }
  check('afterAlone: without the GUI group nothing is recorded as green', !afterAlone(one().replace('PASS fake-eve', 'SKIP fake-eve: x'), green, 0, {}).green);
  const withRetry = afterAlone(one(['FLAKY quit-signals: failed once (TEST_FAIL round 2 | x), passed on the retry; first log tmp/test-logs/quit-signals.try1.log [s2]']), green, 0, {});
  check('afterAlone: the summary block names the retry flakies and the rerun ones with their first error', /^  flaky quit-signals: TEST_FAIL round 2 \(green on the retry of test\.sh\)\n  flaky licenses: first \(green alone\)\nSUMMARY /m.test(withRetry.lines.join('\n')), withRetry.lines.join('|'));
  check('afterAlone: every rerun step is one history case with its result, red ones too', JSON.stringify(a.cases) === JSON.stringify([{ step: 'licenses', error: 'first', result: 'green' }]) && JSON.stringify(skipped.cases) === JSON.stringify([{ step: 'licenses', error: 'first', result: 'red' }]), JSON.stringify([a.cases, skipped.cases]));
  check('flakyLogPath: the override, then XDG_STATE_HOME, then ~/.local/state', gp.flakyLogPath({ EVECYNO_GATE_FLAKY_LOG: '/x/y.tsv', XDG_STATE_HOME: '/s', HOME: '/h' }) === '/x/y.tsv' && gp.flakyLogPath({ XDG_STATE_HOME: '/s', HOME: '/h' }) === '/s/eve-cyno/gate-flaky.tsv' && gp.flakyLogPath({ HOME: '/h' }) === '/h/.local/state/eve-cyno/gate-flaky.tsv');
} else check('gate-plan exports redSteps and afterAlone', false);
if (gp) {
  const { shards, parseJobs, plan, readTimings } = gp;
  const G = 1024 * 1024; // KiB per GiB
  check('shards: the laptop (32 threads, 94 GiB) gets the default 10', shards(32, 94 * G) === 10, String(shards(32, 94 * G)));
  check('shards: a 24-thread machine with 64 GiB gets 8', shards(24, 64 * G) === 8, String(shards(24, 64 * G)));
  check('shards: one per 3 threads', shards(12, 94 * G) === 4 && shards(4, 94 * G) === 1 && shards(2, 94 * G) === 1, [shards(12, 94 * G), shards(4, 94 * G), shards(2, 94 * G)].join());
  check('shards: one per 6 GiB of RAM', shards(32, 24 * G) === 4 && shards(32, 16 * G) === 2 && shards(32, 4 * G) === 1, [shards(32, 24 * G), shards(32, 16 * G), shards(32, 4 * G)].join());
  check('shards: an unknown RAM size does not count', shards(32) === 10 && shards(32, 0) === 10 && shards(12, 0) === 4);
  check('parseJobs: 1..12 pass through', parseJobs('1').n === 1 && parseJobs('6').n === 6 && parseJobs('10').n === 10 && parseJobs('12').n === 12);
  check('parseJobs: 0 is refused', typeof parseJobs('0').error === 'string');
  check('parseJobs: x, empty, -1, 2.5 and 1e1 are refused', ['x', '', '-1', '2.5', '1e1', ' 3'].every(v => typeof parseJobs(v).error === 'string'), JSON.stringify(['x', '', '-1', '2.5', '1e1', ' 3'].map(v => parseJobs(v))));
  check('parseJobs: 99 is clamped to 12 with a note', parseJobs('99').n === 12 && /12/.test(parseJobs('99').note ?? ''), JSON.stringify(parseJobs('99')));

  const fb = readTimings([path.join(root, 'scripts', 'gate-timings.tsv')]);
  const asText = p => p.map(sh => `${sh.steps.join(',')}\t${sh.load}`).join('\n');
  const p6 = plan(gate, fb, 6);
  const flat = p6.flatMap(sh => sh.steps);
  check('plan: every planned step lands in exactly one shard', flat.length === gate.length && new Set(flat).size === gate.length, `${flat.length} of ${gate.length}`);
  check('plan: the union is gateSteps()', gate.every(x => flat.includes(x)) && flat.every(x => gate.includes(x)));
  check('plan: no perf step, no whole-run step, no quit-signals-sigint', flat.every(x => !PERF_STEPS.includes(x) && !WHOLE_RUN.includes(x) && !NO_VERDICT.includes(x)));
  check('plan: each shard lists its steps in table order', p6.every(sh => sh.steps.join() === ALL_STEPS.filter(x => sh.steps.includes(x)).join()));
  check('plan: six shards', p6.length === 6 && p6.every(sh => sh.steps.length > 0));
  // shuffled input rows: the same bytes
  const rowsOf = [...fb.entries()];
  const shuffled = new Map([...rowsOf].reverse());
  const shuffled2 = new Map(rowsOf.map((r, i) => [r, (i * 7919) % rowsOf.length]).sort((x, y) => x[1] - y[1]).map(x => x[0]));
  check('plan: byte-identical output for shuffled timing rows', asText(plan(gate, shuffled, 6)) === asText(p6) && asText(plan(gate, shuffled2, 6)) === asText(p6));
  check('plan: byte-identical output for a shuffled step list', asText(plan([...gate].reverse(), fb, 6)) === asText(p6));
  check('plan: the same call twice is the same', asText(plan(gate, fb, 6)) === asText(p6));
  // every shard list passes onlySelection and holds its planned steps
  for (const [i, sh] of p6.entries()) {
    const r = onlySelection(sh.steps);
    check(`plan: shard s${i} list raises no error in onlySelection`, !('error' in r), 'error' in r ? r.error.slice(0, 160) : '');
    check(`plan: shard s${i} onlySelection holds its planned steps`, !('error' in r) && sh.steps.every(x => r.steps.includes(x)));
  }
  // selftest-packaging requires the assets release folder: the shard that holds it runs plugin-assets-build (needs, so it also lands in the shard's --only list)
  for (const [i, sh] of p6.entries()) if (sh.steps.includes('selftest-packaging')) {
    check(`plan: shard s${i} holding selftest-packaging also runs plugin-assets-build`, onlySelection(sh.steps).steps?.includes('plugin-assets-build'));
  }
  check('plan: selftest-packaging is in a 6-shard plan', p6.some(sh => sh.steps.includes('selftest-packaging')));
  // N = 1
  const p1 = plan(gate, fb, 1);
  check('plan: N=1 gives one shard with all of them', p1.length === 1 && p1[0].steps.join() === gate.join(), `${p1.length} shards, ${p1[0].steps.length} steps`);
  // balance on the fallback timings
  const sec = x => fb.get(x) ?? 60;
  const sum = gate.reduce((a, x) => a + sec(x), 0);
  const tool = [...TOOLCHAIN, 'plugin-api-pack'].reduce((a, x) => a + sec(x), 0);
  const loads = p6.map(sh => sh.load);
  const maxLoad = Math.max(...loads), minLoad = Math.min(...loads);
  check('plan: predicted max load is at most 1.3 x (sum / 6 + toolchain)', maxLoad <= 1.3 * (sum / 6 + tool), `max ${maxLoad.toFixed(0)} s, sum ${sum.toFixed(0)} s, toolchain ${tool.toFixed(0)} s`);
  check('plan: the six predicted loads differ by at most 25%', (maxLoad - minLoad) / maxLoad <= 0.25, loads.map(l => l.toFixed(0)).join(' '));
  // a shard's load is the seconds of its steps plus what they need
  const need = sh => new Set(sh.steps.flatMap(x => onlySelection([x]).steps));
  check('plan: a shard load is the seconds of its steps and their needs', p6.every(sh => Math.abs(sh.load - [...need(sh)].reduce((a, x) => a + sec(x), 0)) < 1e-6));
  // unknown timings fall back to 60 s
  const p2 = plan(['licenses', 'go-vet'], new Map(), 2);
  check('plan: a step without timings counts 60 s', p2.length === 2 && p2.every(sh => sh.load === 60), JSON.stringify(p2));
  // the CLI
  const cli = (...a) => spawnSync('node', ['scripts/gate-plan.mjs', ...a], { cwd: root, encoding: 'utf8' });
  const c = cli('plan', '--shards', '6');
  const lines = c.stdout.split('\n').filter(Boolean);
  check('cli: plan --shards 6 prints six lines "s<i> TAB load TAB list"', c.status === 0 && lines.length === 6 && lines.every((l, i) => l.split('\t')[0] === `s${i}` && /^\d+$/.test(l.split('\t')[1]) && l.split('\t')[2].length > 0), c.stdout.slice(0, 200) + c.stderr);
  check('cli: the printed lists are the plan of the gate steps without the quiet ones', gp.QUIET_STEPS?.join() === 'stack-margin,fit,industry-time' && lines.map(l => l.split('\t')[2]).join('|') === plan(gate.filter(x => !gp.QUIET_STEPS?.includes(x)), fb, 6).map(sh => sh.steps.join(',')).join('|'));
  check('cli: quiet prints the quiet steps', cli('quiet').stdout === 'stack-margin,fit,industry-time\n', cli('quiet').stdout);
  const cc = cli('plan', '--shards', '6', '--timings', path.join(root, 'scripts', 'gate-timings.tsv'));
  check('cli: --timings with the fallback file gives the same plan', cc.stdout === c.stdout, cc.stderr);
  check('cli: plan --shards 0 and --shards x are refused with exit 2', cli('plan', '--shards', '0').status === 2 && cli('plan', '--shards', 'x').status === 2);
  check('cli: shards --nproc 18 prints 6', cli('shards', '--nproc', '18').stdout.trim() === '6');
  check('cli: shards --nproc 32 --mem-kb of 24 GiB prints 4', cli('shards', '--nproc', '32', '--mem-kb', String(24 * G)).stdout.trim() === '4');
  check('cli: shards -j 3 overrides', cli('shards', '--nproc', '24', '-j', '3').stdout.trim() === '3');
  check('cli: shards -j 0 is refused with exit 2', cli('shards', '--nproc', '24', '-j', '0').status === 2);
  check('cli: shards without --nproc or -j is refused with exit 2', cli('shards').status === 2);
  check('cli: an unknown command exits 2', cli('bogus').status === 2);
  const tmpTimings = path.join(tmp, 'last.tsv');
  fs.writeFileSync(tmpTimings, 'licenses\t500\tPASS\n');
  check('readTimings: the first file wins, a third column is ignored', readTimings([tmpTimings, path.join(root, 'scripts', 'gate-timings.tsv')]).get('licenses') === 500 && readTimings([path.join(root, 'scripts', 'gate-timings.tsv'), tmpTimings]).get('licenses') !== 500);
  check('readTimings: a missing file is skipped', readTimings([path.join(tmp, 'nope.tsv')]).size === 0);
}

// ---------------------------------------------------------------------------------------------------------------------
// The merge (gate-plan.mjs merge) and compare
// ---------------------------------------------------------------------------------------------------------------------
const KINDS6 = ['host:index', 'host:characters', 'host:popout', 'host:toast', 'plugin', 'thumb:thumb'];
const mergeEnv = { ...process.env, EVECYNO_GATE_SELFTEST: '1', EVECYNO_GATE_ASSUME_XDOTOOL: '1', HOME };
// A stub gate run: n shards, each owning a slice of the gate steps; mk(over) writes <last>/plan.tsv, s<i>.out, s<i>.rc and the shard roots under <base>/roots/s<i>.
// over: { verdicts: { step: 'FAIL: why' | 'SKIP: why' | ... } for the shard that owns it, extra: { i: [lines] }, rc: { i: n }, summary: { i: line|null }, drop: [steps], also: { i: { step: line } } }
const stubRun = (name, n, over = {}) => {
  const base = path.join(tmp, name);
  const last = path.join(base, 'last');
  fs.mkdirSync(last, { recursive: true });
  const owned = Array.from({ length: n }, () => []);
  gate.forEach((st, i) => owned[i % n].push(st));
  // the build steps and fake-eve run in every shard that needs them: s0 owns them all here
  for (const x of ['build-cynod-product', 'build-cynod-test', 'build-host', 'fake-eve', 'e2e-esi', 'fitmanager', 'multiclient']) for (const l of owned) { const k = l.indexOf(x); if (k >= 0) l.splice(k, 1); }
  owned[0].push('build-cynod-product', 'build-cynod-test', 'build-host', 'fake-eve', 'e2e-esi', 'fitmanager', 'multiclient');
  const own = owned.map(l => ALL_STEPS.filter(x => l.includes(x)));
  fs.writeFileSync(path.join(last, 'plan.tsv'), own.map((l, i) => `s${i}\t100\t${l.join(',')}\n`).join(''));
  const roots = [];
  for (let i = 0; i < n; i++) {
    const r = mkroot(`${name}/roots/s${i}`);
    roots.push(r);
    const lines = [];
    const c = { pass: 0, known: 0, fixed: 0, skip: 0, flaky: 0, fail: 0 };
    for (const st of own[i]) {
      if ((over.drop ?? []).includes(st)) continue;
      const v = (over.verdicts ?? {})[st] ?? 'PASS';
      const verb = v.split(':')[0];
      if (verb === 'FLAKY') lines.push(`RETRY ${st}: first reason`);
      lines.push(verb === 'PASS' ? `PASS ${st}` : `${v.includes(':') ? v.replace(/^([A-Z-]+):/, `$1 ${st}:`) : `${verb} ${st}`}`);
      lines.push(`TIME ${st} 1.500`);
      c[{ PASS: 'pass', FAIL: 'fail', SKIP: 'skip', FLAKY: 'flaky', 'KNOWN-FAIL': 'known', 'FIXED-KNOWN': 'fixed' }[verb]]++;
    }
    for (const [st, l] of Object.entries((over.also ?? {})[i] ?? {})) { lines.push(l); lines.push(`TIME ${st} 2.000`); c[{ PASS: 'pass', FAIL: 'fail', SKIP: 'skip', FLAKY: 'flaky' }[l.split(' ')[0]]]++; }
    lines.push(...((over.extra ?? {})[i] ?? []));
    lines.push('SLOWEST (total wall time 5 s)');
    lines.push(`info cap: memory.peak ${100 + i} MiB`);
    const sum = ((over.summary ?? {})[i]) !== undefined ? over.summary[i] : `SUMMARY (--only: not a gate) pass=${c.pass} known-fail=${c.known} fixed-known=${c.fixed} skip=${c.skip} flaky=${c.flaky} fail=${c.fail} not-selected=0`;
    if (sum !== null) lines.push(sum);
    fs.writeFileSync(path.join(last, `s${i}.out`), lines.join('\n') + '\n');
    const rc = (over.rc ?? {})[i] === undefined ? (c.fail || c.fixed ? 1 : 0) : over.rc[i];
    if (rc !== null) fs.writeFileSync(path.join(last, `s${i}.rc`), `${rc}\n`);
    if (i === 0 && !over.noScanLogs) {
      put(r, 'tmp/e2e-esi/electron/logs/eve-cyno.log', 'started\n');
      put(r, 'tmp/test-logs/fake-sso.log', 'FAKE_SSO_READY 1\n');
      put(r, 'tmp/test-logs/multiclient.log', `SB_ALL kinds=${KINDS6.slice(0, 3).join(',')} n=3\n`);
    }
    if (i === 1 && !over.noScanLogs) put(r, 'tmp/test-logs/ui-home.log', `SB_ALL kinds=${KINDS6.slice(3).join(',')} n=3\n`);
  }
  return { base, last, roots, own };
};
const runMerge = (run, extra = [], env = mergeEnv) => {
  const r = spawnSync('node', ['scripts/gate-plan.mjs', 'merge', '--dir', run.last, '--roots', path.join(run.base, 'roots'), '--elapsed', '321', ...extra], { cwd: root, encoding: 'utf8', env });
  const out = r.stdout.split('\n');
  return { rc: r.status, out: r.stdout, lines: out, stderr: r.stderr, summary: out.filter(l => l.startsWith('SUMMARY')) };
};
const verdictLines = (m, step) => m.lines.filter(l => new RegExp(`^(PASS|FAIL|SKIP|FLAKY|KNOWN-FAIL|FIXED-KNOWN) ${step.replace(/\./g, '\\.')}(:|$)`).test(l));
if (gp) {
  const SUM_OK = /^SUMMARY pass=\d+ known-fail=0 fixed-known=0 skip=\d+ flaky=0 fail=0 perf-tier=13$/;
  let run = stubRun('m-pass', 3);
  let m = runMerge(run);
  check('merge: all PASS exits 0 with one sequential-shaped SUMMARY', m.rc === 0 && m.summary.length === 1 && SUM_OK.test(m.summary[0]), `${m.rc} ${m.summary.join('|')} ${m.stderr.slice(0, 300)}`);
  const pcount = Number(/pass=(\d+)/.exec(m.summary[0] ?? '')?.[1]);
  check('merge: every gate step and the three whole-run checks have exactly one verdict line', gate.every(x => verdictLines(m, x).length === 1) && WHOLE_RUN.every(x => verdictLines(m, x).length === 1), gate.filter(x => verdictLines(m, x).length !== 1).slice(0, 5).join(' '));
  check('merge: pass counts the gate steps plus the three whole-run checks', pcount === gate.length + 3, `${pcount} vs ${gate.length + 3}`);
  check('merge: the thirteen perf SKIP lines are printed, none counted in skip', PERF_STEPS.every(x => m.lines.includes(`SKIP ${x}: the --perf tier (./test.sh --perf runs it)`)) && /skip=0 /.test(m.summary[0] ?? ''), m.summary[0]);
  check('merge: verdict lines come in table order', (() => { const seen = m.lines.map(l => /^(?:PASS|SKIP|FAIL) ([^\s:]+)/.exec(l)?.[1]).filter(x => x && ALL_STEPS.includes(x)); const ix = seen.map(x => ALL_STEPS.indexOf(x)); return ix.every((v, i) => i === 0 || v > ix[i - 1]); })());
  check('merge: SLOWEST carries the wall time given', m.lines.some(l => l === 'SLOWEST (total wall time 321 s)'), m.lines.filter(l => l.startsWith('SLOWEST')).join());
  check('merge: the memory.peak info lines are carried with their shard', ['s0', 's1', 's2'].every((s, i) => m.lines.includes(`info cap: memory.peak ${100 + i} MiB (${s})`)), m.lines.filter(l => l.includes('info cap')).join('|'));
  const tim = fs.readFileSync(path.join(run.last, 'timings.tsv'), 'utf8').split('\n').filter(Boolean);
  const tsteps = tim.map(l => l.split('\t')[0]);
  check('merge: timings.tsv has one row per step with a verdict', new Set(tsteps).size === tsteps.length && gate.every(x => tsteps.includes(x)) && tim.every(l => l.split('\t').length === 3), `${tim.length} rows`);
  check('merge: the whole-run checks pass on clean logs', WHOLE_RUN.every(x => verdictLines(m, x)[0] === `PASS ${x}`), WHOLE_RUN.map(x => verdictLines(m, x)[0]).join('|'));

  run = stubRun('m-fail', 3, { verdicts: { 'ui-home': 'FAIL: UI-x broke' } });
  m = runMerge(run);
  const fl = verdictLines(m, 'ui-home')[0] ?? '';
  const owner = run.own.findIndex(l => l.includes('ui-home'));
  check('merge: a FAIL exits 1, keeps its reason and names the shard log', m.rc === 1 && fl.startsWith('FAIL ui-home: UI-x broke') && fl.includes(`s${owner}/tmp/test-logs/ui-home.log`) && /fail=1 /.test(m.summary[0]), `${m.rc} ${fl} ${m.summary[0]}`);
  check('merge: a FAIL line matches the pc-gate grep', m.lines.some(l => /^(FAIL|FLAKY|KNOWN-FAIL|FIXED-KNOWN) /.test(l)) && m.lines.some(l => /^SUMMARY|total wall time/.test(l)));

  run = stubRun('m-fixed', 3, { verdicts: { 'ui-home': 'FIXED-KNOWN: its known finding no longer fails' } });
  m = runMerge(run);
  check('merge: FIXED-KNOWN exits 1', m.rc === 1 && /fixed-known=1 /.test(m.summary[0]), `${m.rc} ${m.summary[0]}`);

  run = stubRun('m-known', 3, { verdicts: { 'ui-home': 'KNOWN-FAIL: a known thing' } });
  m = runMerge(run);
  check('merge: KNOWN-FAIL alone exits 0 and counts in known-fail', m.rc === 0 && /known-fail=1 /.test(m.summary[0]) && verdictLines(m, 'ui-home')[0].startsWith('KNOWN-FAIL ui-home: a known thing'), `${m.rc} ${m.summary[0]}`);

  run = stubRun('m-flaky', 3, { verdicts: { 'ui-home': 'FLAKY: failed once (x), passed on the retry; first log tmp/test-logs/ui-home.try1.log' } });
  m = runMerge(run);
  check('merge: FLAKY counts in flaky, not in pass, exit 0, and its RETRY line is kept', m.rc === 0 && /flaky=1 /.test(m.summary[0]) && m.lines.includes('RETRY ui-home: first reason') && verdictLines(m, 'ui-home')[0].startsWith('FLAKY ui-home'), `${m.rc} ${m.summary[0]}`);
  check('merge: the RETRY line comes before its verdict', m.lines.indexOf('RETRY ui-home: first reason') < m.lines.findIndex(l => l.startsWith('FLAKY ui-home')));

  // a step seen in several shards counts once, with the worst verdict
  run = stubRun('m-helper', 3, { also: { 1: { 'build-host': 'FAIL build-host: helper copy broke' } } });
  m = runMerge(run);
  check('merge: a FAIL of build-host in a non-owner shard gives FAIL (counted once)', m.rc === 1 && verdictLines(m, 'build-host').length === 1 && verdictLines(m, 'build-host')[0].startsWith('FAIL build-host: helper copy broke'), `${m.rc} ${verdictLines(m, 'build-host')}`);
  check('merge: build failed makes sb-all-kinds and no-fake-tokens SKIP "build failed"', verdictLines(m, 'no-fake-tokens')[0] === 'SKIP no-fake-tokens: build failed' && /^SKIP sb-all-kinds: needs the build/.test(verdictLines(m, 'sb-all-kinds')[0] ?? ''), `${verdictLines(m, 'no-fake-tokens')}|${verdictLines(m, 'sb-all-kinds')}`);
  run = stubRun('m-skip-pass', 3, { also: { 1: { 'build-host': 'SKIP build-host: not needed here' } } });
  m = runMerge(run);
  check('merge: SKIP in one shard and PASS in another gives PASS', m.rc === 0 && verdictLines(m, 'build-host').join() === 'PASS build-host', `${m.rc} ${verdictLines(m, 'build-host')}`);

  // fail closed
  run = stubRun('m-missing', 3, { drop: ['ui-home'] });
  m = runMerge(run);
  check('merge: a planned step with no verdict gives FAIL', m.rc === 1 && /^FAIL ui-home: no verdict/.test(verdictLines(m, 'ui-home')[0] ?? ''), `${m.rc} ${verdictLines(m, 'ui-home')}`);
  check('merge: a missing verdict does not leave a mismatch (the summary counts it as fail)', /fail=1 /.test(m.summary[0] ?? ''), m.summary[0]);
  for (const rc of [137, 130, 143]) {
    run = stubRun(`m-rc${rc}`, 3, { rc: { 2: rc } });
    m = runMerge(run);
    check(`merge: shard rc ${rc} gives FAIL parallel-shard-2`, m.rc === 1 && m.lines.some(l => l.startsWith('FAIL parallel-shard-2: exit ' + rc)), `${m.rc} ${m.lines.filter(l => l.includes('parallel-shard')).join('|')}`);
  }
  run = stubRun('m-nosum', 3, { summary: { 1: null } });
  m = runMerge(run);
  check('merge: a shard with no SUMMARY gives FAIL parallel-shard-1', m.rc === 1 && m.lines.some(l => /^FAIL parallel-shard-1: no SUMMARY/.test(l)), m.lines.filter(l => l.includes('parallel-shard')).join('|'));
  run = stubRun('m-nosum2', 3, { summary: { 1: 'SUMMARY pass=1 known-fail=0 fixed-known=0 skip=0 flaky=0 fail=0' } });
  m = runMerge(run);
  check('merge: a SUMMARY without the --only marker gives FAIL (a full-gate SUMMARY is not a shard)', m.rc === 1 && m.lines.some(l => /^FAIL parallel-shard-1: SUMMARY is not/.test(l)));
  run = stubRun('m-mismatch', 3, { summary: { 0: 'SUMMARY (--only: not a gate) pass=3 known-fail=0 fixed-known=0 skip=0 flaky=0 fail=0 not-selected=0' } });
  m = runMerge(run);
  check('merge: a counter mismatch gives FAIL parallel-shard-0', m.rc === 1 && m.lines.some(l => /^FAIL parallel-shard-0: SUMMARY counters differ/.test(l)), m.lines.filter(l => l.includes('parallel-shard')).join('|'));
  run = stubRun('m-norc', 3, { rc: { 1: null } });
  m = runMerge(run);
  check('merge: a shard with no rc file gives FAIL', m.rc === 1 && m.lines.some(l => /^FAIL parallel-shard-1: no exit code/.test(l)));
  run = stubRun('m-rc0fail', 3, { verdicts: { 'ui-home': 'FAIL: x' }, rc: { 0: 0, 1: 0, 2: 0 } });
  m = runMerge(run);
  check('merge: exit 0 of a shard that printed a FAIL is a mismatch', m.rc === 1 && m.lines.some(l => /^FAIL parallel-shard-\d: exit 0 with FAIL/.test(l)), m.lines.filter(l => l.includes('parallel-shard')).join('|'));

  // everything SKIP
  const allSkip = Object.fromEntries(gate.map(x => [x, 'SKIP: nope']));
  run = stubRun('m-allskip', 3, { verdicts: allSkip, noScanLogs: true, also: { 0: { gui: 'SKIP gui: no DISPLAY (no desktop session)' } } });
  m = runMerge(run);
  check('merge: everything SKIP exits 2', m.rc === 2 && /pass=0 /.test(m.summary[0] ?? ''), `${m.rc} ${m.summary[0]}`);

  // whole-run checks over the union of the roots, with the scope the sequential gate has
  run = stubRun('m-leak', 3);
  put(run.roots[2], 'tmp/test-logs/ui-home.log', 'x Pilot One y\n');
  m = runMerge(run);
  check('merge: a pilot name in a log gives FAIL no-names naming s2/<file>', m.rc === 1 && /^FAIL no-names: a fake pilot name or the home directory is in: s2\/ui-home\.log$/.test(verdictLines(m, 'no-names')[0] ?? ''), verdictLines(m, 'no-names').join());
  run = stubRun('m-tok', 3);
  put(run.roots[1], 'tmp/test-logs/ui-home.log', 'got FAKE-TOKEN-abc\n');
  m = runMerge(run);
  check('merge: a fake token in s1 gives FAIL no-fake-tokens naming s1/<path>', /^FAIL no-fake-tokens: a fake SSO token or code is in: s1\/tmp\/test-logs\/ui-home\.log$/.test(verdictLines(m, 'no-fake-tokens')[0] ?? ''), verdictLines(m, 'no-fake-tokens').join());
  run = stubRun('m-sb', 3, { noScanLogs: true });
  put(run.roots[0], 'tmp/e2e-esi/electron/logs/eve-cyno.log', 'started\n');
  put(run.roots[0], 'tmp/test-logs/fake-sso.log', 'x\n');
  put(run.roots[0], 'tmp/test-logs/multiclient.log', `SB_ALL kinds=${KINDS6.slice(0, 5).join(',')} n=5\n`);
  m = runMerge(run);
  check('merge: a missing web contents kind gives FAIL sb-all-kinds', /^FAIL sb-all-kinds: no sandboxed report of: thumb:thumb /.test(verdictLines(m, 'sb-all-kinds')[0] ?? ''), verdictLines(m, 'sb-all-kinds').join());
  run = stubRun('m-nosso', 3, { noScanLogs: true });
  m = runMerge(run);
  check('merge: no e2e log and no fake-sso log gives FAIL no-fake-tokens (nothing to scan)', /^FAIL no-fake-tokens: nothing to scan/.test(verdictLines(m, 'no-fake-tokens')[0] ?? ''), verdictLines(m, 'no-fake-tokens').join());
  // exact parity: the logs of steps after each check in table order are not scanned
  run = stubRun('m-parity', 3);
  put(run.roots[2], 'tmp/test-logs/files.log', 'FAKE-TOKEN-late\n');           // files runs after no-fake-tokens
  put(run.roots[2], 'tmp/fitmanager/electron/logs/eve-cyno.log', 'FAKE-TOKEN-late\n'); // fitmanager runs after no-fake-tokens
  put(run.roots[2], 'tmp/test-logs/appimage-multiclient.log', 'Pilot One\n');     // after no-names
  put(run.roots[2], 'tmp/test-logs/dist-linux.log', 'Pilot One\n');
  m = runMerge(run);
  check('merge parity: no-fake-tokens ignores the logs of steps after it in table order', verdictLines(m, 'no-fake-tokens')[0] === 'PASS no-fake-tokens', verdictLines(m, 'no-fake-tokens').join());
  check('merge parity: no-names ignores the logs of steps after it in table order', verdictLines(m, 'no-names')[0] === 'PASS no-names', verdictLines(m, 'no-names').join());
  run = stubRun('m-parity2', 3);
  put(run.roots[2], 'tmp/test-logs/e2e-esi.log', 'FAKE-TOKEN-x\n');
  put(run.roots[2], 'tmp/test-logs/fitmanager.log', 'Pilot One\n');
  put(run.roots[1], 'tmp/test-logs/fitmanager.try1.log', 'Pilot One\n');
  m = runMerge(run);
  check('merge parity: the log of the step right before the check is scanned (e2e-esi for tokens)', /^FAIL no-fake-tokens: .*s2\/tmp\/test-logs\/e2e-esi\.log/.test(verdictLines(m, 'no-fake-tokens')[0] ?? ''), verdictLines(m, 'no-fake-tokens').join());
  check('merge parity: the log of fitmanager (before no-names) is scanned, a .try1 log too', /^FAIL no-names: .*s1\/fitmanager\.try1\.log/.test(verdictLines(m, 'no-names')[0] ?? '') && /s2\/fitmanager\.log/.test(verdictLines(m, 'no-names')[0] ?? ''), verdictLines(m, 'no-names').join());
  run = stubRun('m-stale', 3);
  put(run.roots[2], 'tmp/test-logs/ui-home.log', 'Pilot One\n', -60_000);
  m = runMerge(run);
  check('merge: a log older than its own shard stamp is ignored', verdictLines(m, 'no-names')[0] === 'PASS no-names', verdictLines(m, 'no-names').join());

  // finding 3: the helper logs of a later step (<step>-*.log, fake-sso-<step>.log, tmp/quit-*/electron/logs) leave with the step; the shared GUI profile log stays whole
  run = stubRun('m-helper', 3);
  put(run.roots[2], 'tmp/test-logs/fitmanager-build.log', 'FAKE-TOKEN-late\n');
  put(run.roots[2], 'tmp/test-logs/fake-sso-fitmanager.log', 'FAKE-TOKEN-late\n');
  put(run.roots[2], 'tmp/quit-1/electron/logs/eve-cyno.log', 'FAKE-TOKEN-late\nPilot One\n');
  put(run.roots[2], 'tmp/test-logs/appimage-multiclient-extra.log', 'Pilot One\n');
  m = runMerge(run);
  check('merge parity: helper logs of steps after the check (fitmanager-build, fake-sso-fitmanager, quit-*) are not scanned', verdictLines(m, 'no-fake-tokens')[0] === 'PASS no-fake-tokens' && verdictLines(m, 'no-names')[0] === 'PASS no-names', `${verdictLines(m, 'no-fake-tokens')}|${verdictLines(m, 'no-names')}`);
  run = stubRun('m-helper2', 3);
  put(run.roots[2], 'tmp/test-logs/e2e-esi-helper.log', 'FAKE-TOKEN-early\n');
  put(run.roots[1], 'tmp/electron-user-data/logs/eve-cyno.log', 'Pilot One\n');
  m = runMerge(run);
  check('merge parity: a helper log of an earlier step (e2e-esi-helper) is scanned', /^FAIL no-fake-tokens: .*s2\/tmp\/test-logs\/e2e-esi-helper\.log/.test(verdictLines(m, 'no-fake-tokens')[0] ?? ''), verdictLines(m, 'no-fake-tokens').join());
  check('merge parity: the shared GUI profile log is scanned whole', /^FAIL no-names: .*s1\/eve-cyno\.log/.test(verdictLines(m, 'no-names')[0] ?? ''), verdictLines(m, 'no-names').join());
  // finding 9: staging keeps the full (nanosecond) mtime
  {
    run = stubRun('m-mtime', 3);
    put(run.roots[2], 'tmp/test-logs/ui-home.log', 'x\n');
    spawnSync('touch', ['-d', '@4102444800.123456789', path.join(run.roots[2], 'tmp/test-logs/ui-home.log')]);
    spawnSync('touch', ['-d', '@4102444800.987654321', path.join(run.roots[2], 'tmp/.run-start')]);
    spawnSync('touch', ['-d', '@4102444801.123456789', path.join(run.roots[2], 'tmp/test-logs/ui-home.log')]);
    runMerge(run);
    const st = f => fs.statSync(path.join(run.last, 'scan', 'scan_no_names', 's2', f), { bigint: true }).mtimeNs;
    check('merge: the staged copies keep the nanoseconds of their mtime', st('tmp/test-logs/ui-home.log') === 4102444801123456789n && st('tmp/.run-start') === 4102444800987654321n, `${st('tmp/test-logs/ui-home.log')} ${st('tmp/.run-start')}`);
  }

  // worst verdict across shards; ties go to the owning shard; more than one SUMMARY; rc 1 with nothing failed
  {
    const ow = run => run.own.findIndex(l => l.includes('ui-home'));
    const r0 = stubRun('m-worst', 3);
    const o = ow(r0), other = (o + 1) % 3;
    const r1 = stubRun('m-worst2', 3, { also: { [other]: { 'ui-home': 'FIXED-KNOWN ui-home: its known finding no longer fails' } }, verdicts: { 'ui-home': 'FAIL: real' } });
    const mw = runMerge(r1);
    check('merge: FAIL beats FIXED-KNOWN when a step is seen in two shards', verdictLines(mw, 'ui-home').length === 1 && verdictLines(mw, 'ui-home')[0].startsWith('FAIL ui-home: real'), verdictLines(mw, 'ui-home').join());
    const tieStep = r0.own[2][0];
    const r2 = stubRun('m-tie', 3, { also: { 1: { [tieStep]: `PASS ${tieStep}` } } });
    runMerge(r2);
    const row = fs.readFileSync(path.join(r2.last, 'timings.tsv'), 'utf8').split('\n').find(l => l.startsWith(`${tieStep}\t`));
    check('merge: a tie between shards takes the owner shard (its time), not the lowest index', row === `${tieStep}\t1.500\tPASS`, row);
    const r3 = stubRun('m-twosum', 3);
    fs.appendFileSync(path.join(r3.last, 's1.out'), 'SUMMARY (--only: not a gate) pass=0 known-fail=0 fixed-known=0 skip=0 flaky=0 fail=0 not-selected=0\n');
    check('merge: two SUMMARY lines in a shard give FAIL', runMerge(r3).lines.some(l => /^FAIL parallel-shard-1: more than one SUMMARY/.test(l)));
    const r4 = stubRun('m-rc1', 3, { rc: { 1: 1 } });
    check('merge: exit 1 of a shard with nothing failed is a mismatch', runMerge(r4).lines.some(l => /^FAIL parallel-shard-1: exit 1 without/.test(l)));
    const r5 = stubRun('m-boundary', 3);
    put(r5.roots[2], 'tmp/test-logs/no-fake-tokens.log', 'FAKE-TOKEN-1\n');
    put(r5.roots[2], 'tmp/test-logs/sb-all-kinds.log', 'Pilot One\n');
    const mb = runMerge(r5);
    check('merge parity: a log named after the check itself is not scanned', verdictLines(mb, 'no-fake-tokens')[0] === 'PASS no-fake-tokens' && verdictLines(mb, 'no-names')[0] === 'PASS no-names');
  }

  // last-green
  const head = 'a'.repeat(40);
  run = stubRun('m-green', 3);
  const co = path.join(tmp, 'm-green-checkout');
  fs.mkdirSync(co, { recursive: true });
  m = runMerge(run, ['--checkout', co, '--head', head]);
  check('merge: a green run writes tmp/test-cache/last-green', m.rc === 0 && fs.existsSync(path.join(co, 'tmp/test-cache/last-green')) && fs.readFileSync(path.join(co, 'tmp/test-cache/last-green'), 'utf8').trim() === head, m.rc + m.stderr);
  run = stubRun('m-red', 3, { verdicts: { 'ui-home': 'FAIL: x' } });
  const co2 = path.join(tmp, 'm-red-checkout');
  fs.mkdirSync(co2, { recursive: true });
  m = runMerge(run, ['--checkout', co2, '--head', head]);
  check('merge: a red run does not write last-green', m.rc === 1 && !fs.existsSync(path.join(co2, 'tmp/test-cache/last-green')));
  run = stubRun('m-nogui', 3, { also: { 0: { gui: 'SKIP gui: no DISPLAY (no desktop session)' } } });
  const co3 = path.join(tmp, 'm-nogui-checkout');
  fs.mkdirSync(co3, { recursive: true });
  m = runMerge(run, ['--checkout', co3, '--head', head]);
  check('merge: without a display (SKIP gui) the three whole-run checks SKIP', WHOLE_RUN.every(x => verdictLines(m, x)[0]?.startsWith(`SKIP ${x}`)), `${m.rc} ${WHOLE_RUN.map(x => verdictLines(m, x)).join('|')}`);
  // finding 2: test.sh runs the whole-run checks whenever DISPLAY is set, whatever the verdict of fake-eve (no xdotool: fake-eve SKIP)
  run = stubRun('m-noxdo', 3, { verdicts: { 'fake-eve': 'SKIP: xdotool not installed' } });
  put(run.roots[2], 'tmp/test-logs/ui-home.log', 'x Pilot One y\n');
  m = runMerge(run);
  check('merge: fake-eve SKIP (no xdotool) still runs no-names: a leak is FAIL', /^FAIL no-names: .*s2\/ui-home\.log/.test(verdictLines(m, 'no-names')[0] ?? ''), verdictLines(m, 'no-names').join());
  check('merge: fake-eve SKIP still runs no-fake-tokens (clean logs: PASS)', verdictLines(m, 'no-fake-tokens')[0] === 'PASS no-fake-tokens', verdictLines(m, 'no-fake-tokens').join());
  run = stubRun('m-failfake', 3, { verdicts: { 'fake-eve': 'FAIL: it broke' } });
  put(run.roots[1], 'tmp/test-logs/ui-home.log', 'got FAKE-TOKEN-abc\n');
  m = runMerge(run);
  check('merge: fake-eve FAIL still runs no-fake-tokens: a leak is FAIL', /^FAIL no-fake-tokens: a fake SSO token/.test(verdictLines(m, 'no-fake-tokens')[0] ?? ''), verdictLines(m, 'no-fake-tokens').join());
  run = stubRun('m-noxdo2', 3, { verdicts: { 'fake-eve': 'SKIP: xdotool not installed' } });
  m = runMerge(run, [], { ...mergeEnv, EVECYNO_GATE_ASSUME_XDOTOOL: '0' });
  check('merge: sb-all-kinds is still SKIP without xdotool (test.sh condition), the others run', /^SKIP sb-all-kinds: needs the build and xdotool/.test(verdictLines(m, 'sb-all-kinds')[0] ?? '') && verdictLines(m, 'no-names')[0] === 'PASS no-names', verdictLines(m, 'sb-all-kinds').join());

  { // the assume flag counts only with the selftest flag; a PATH without xdotool then decides (SKIP)
    const nx = path.join(tmp, 'nox-bin'); fs.mkdirSync(nx, { recursive: true });
    fs.symlinkSync(spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim(), path.join(nx, 'bash'));
    fs.symlinkSync(process.execPath, path.join(nx, 'node'));
    const e = { ...mergeEnv, EVECYNO_GATE_ASSUME_XDOTOOL: '1', PATH: nx }; delete e.EVECYNO_GATE_SELFTEST;
    const mm = runMerge(stubRun('m-noselftest', 3, { verdicts: { 'fake-eve': 'PASS' } }), [], e);
    check('merge ignores EVECYNO_GATE_ASSUME_XDOTOOL without the selftest flag', /^SKIP sb-all-kinds: needs the build and xdotool/.test(verdictLines(mm, 'sb-all-kinds')[0] ?? ''), verdictLines(mm, 'sb-all-kinds').join());
  }

  // finding 1: a scan that errors is not a clean scan. A copy of the planner with a test-scans.sh of its own, and a spawn that fails.
  {
    const mkScripts = (name, scansText) => {
      const d = path.join(tmp, name);
      fs.mkdirSync(d, { recursive: true });
      for (const f of ['gate-plan.mjs', 'select-steps.mjs']) fs.copyFileSync(path.join(root, 'scripts', f), path.join(d, f));
      fs.writeFileSync(path.join(d, 'test-scans.sh'), scansText);
      return path.join(d, 'gate-plan.mjs');
    };
    const mergeWith = (planner, run, env = mergeEnv) => {
      const r = spawnSync(process.execPath, [planner, 'merge', '--dir', run.last, '--roots', path.join(run.base, 'roots'), '--elapsed', '1'], { cwd: root, encoding: 'utf8', env });
      const lines = r.stdout.split('\n');
      return { rc: r.status, lines, stderr: r.stderr };
    };
    const errTxt = (m, x) => verdictLines(m, x)[0] ?? '';
    const gone = mergeWith(mkScripts('scans-gone', '# no functions: every call is rc 127\n'), stubRun('m-scan127', 3));
    check('merge: a scan that is not there (rc 127) is FAIL "scan error (rc 127)" for all three checks', WHOLE_RUN.every(x => errTxt(gone, x) === `FAIL ${x}: scan error (rc 127)`) && gone.rc === 1, WHOLE_RUN.map(x => errTxt(gone, x)).join('|'));
    const five = mergeWith(mkScripts('scans-five', 'scan_fake_tokens() { return 5; }\nscan_sb_kinds() { return 0; }\nscan_no_names() { return 0; }\n'), stubRun('m-scan5', 3));
    check('merge: rc 5 of a scan is FAIL scan error, rc 0 with no output stays PASS', errTxt(five, 'no-fake-tokens') === 'FAIL no-fake-tokens: scan error (rc 5)' && errTxt(five, 'sb-all-kinds') === 'PASS sb-all-kinds' && errTxt(five, 'no-names') === 'PASS no-names', WHOLE_RUN.map(x => errTxt(five, x)).join('|'));
    const three = mergeWith(mkScripts('scans-three', 'scan_fake_tokens() { return 3; }\nscan_sb_kinds() { return 3; }\nscan_no_names() { return 3; }\n'), stubRun('m-scan3', 3));
    check('merge: rc 3 keeps its meaning for the tokens scan only (nothing to scan), it is a scan error for the others', /^FAIL no-fake-tokens: nothing to scan/.test(errTxt(three, 'no-fake-tokens')) && errTxt(three, 'sb-all-kinds') === 'FAIL sb-all-kinds: scan error (rc 3)' && errTxt(three, 'no-names') === 'FAIL no-names: scan error (rc 3)', WHOLE_RUN.map(x => errTxt(three, x)).join('|'));
    const nobash = path.join(tmp, 'nobash');
    fs.mkdirSync(nobash, { recursive: true });
    const noSpawn = mergeWith(path.join(root, 'scripts', 'gate-plan.mjs'), stubRun('m-spawn', 3), { ...mergeEnv, PATH: nobash });
    check('merge: a failed bash spawn is FAIL scan error for all three checks', WHOLE_RUN.every(x => new RegExp(`^FAIL ${x}: scan error \\(rc `).test(errTxt(noSpawn, x))), WHOLE_RUN.map(x => errTxt(noSpawn, x)).join('|') + noSpawn.stderr.slice(0, 200));
  }

  // compare
  const A = path.join(tmp, 'cmp-a.log'), B = path.join(tmp, 'cmp-b.log');
  fs.writeFileSync(A, 'PASS npm-ci\nPASS licenses\nFAIL ui-home: x\nSKIP budget: the --perf tier\nPASS go-test\nTIME go-test 3\n');
  fs.writeFileSync(B, 'SKIP npm-ci: matches\nPASS licenses\nPASS ui-home\nSKIP budget: the --perf tier\nPASS ui-shots\n');
  const cmp = spawnSync('node', ['scripts/gate-plan.mjs', 'compare', A, B], { cwd: root, encoding: 'utf8' });
  { const C = path.join(tmp, 'cmp-c.log'), D = path.join(tmp, 'cmp-d.log');
    fs.writeFileSync(C, 'PASS npm-ci\n'); fs.writeFileSync(D, 'FAIL npm-ci: boom\n');
    const c = spawnSync('node', ['scripts/gate-plan.mjs', 'compare', C, D], { cwd: root, encoding: 'utf8' });
    check('compare: npm-ci PASS vs FAIL is a diff', c.status === 1 && /^DIFF npm-ci: PASS -> FAIL$/m.test(c.stdout) && !/^apart npm-ci/m.test(c.stdout), c.stdout); }
  check('compare: lists the steps whose verdicts differ, npm-ci apart, exit 1', cmp.status === 1 && /^DIFF ui-home: FAIL -> PASS$/m.test(cmp.stdout) && /^DIFF go-test: PASS -> -$/m.test(cmp.stdout) && /^DIFF ui-shots: - -> PASS$/m.test(cmp.stdout) && /^apart npm-ci: PASS -> SKIP/m.test(cmp.stdout) && !/^DIFF npm-ci/m.test(cmp.stdout) && /^COMPARE equal=2 differ=3 apart=1$/m.test(cmp.stdout), cmp.stdout);
  const cmp2 = spawnSync('node', ['scripts/gate-plan.mjs', 'compare', A, A], { cwd: root, encoding: 'utf8' });
  check('compare: equal logs exit 0', cmp2.status === 0 && /differ=0/.test(cmp2.stdout), cmp2.stdout);
  check('compare: a merged run against itself is equal', (() => { const f = path.join(tmp, 'cmp-merged.log'); fs.writeFileSync(f, runMerge(stubRun('m-cmp', 3)).out); return spawnSync('node', ['scripts/gate-plan.mjs', 'compare', f, f], { cwd: root, encoding: 'utf8' }).status === 0; })());
  {
    const C = path.join(tmp, 'cmp-c.log'), D = path.join(tmp, 'cmp-d.log');
    fs.writeFileSync(C, 'PASS licenses\nSKIP quit-signals-sigint: needs coreutils 9.1\n');
    fs.writeFileSync(D, 'PASS licenses\n');
    const c = spawnSync('node', ['scripts/gate-plan.mjs', 'compare', C, D], { cwd: root, encoding: 'utf8' });
    check('compare: quit-signals-sigint has no verdict in the shards, so a SKIP of it in the sequential gate is no difference', c.status === 0 && /differ=0/.test(c.stdout) && !/quit-signals-sigint/.test(c.stdout), c.stdout);
  }
  check('compare: a missing file exits 2', spawnSync('node', ['scripts/gate-plan.mjs', 'compare', A, path.join(tmp, 'nope')], { cwd: root, encoding: 'utf8' }).status === 2);
}

// ---------------------------------------------------------------------------------------------------------------------
// The orchestrator (scripts/gate-parallel.sh) against a stub test.sh in a temp git repo
// ---------------------------------------------------------------------------------------------------------------------
{
  const { spawn } = await import('node:child_process');
  const sleepMs = ms => new Promise(r => setTimeout(r, ms));
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const sysd = spawnSync('systemctl', ['--user', 'is-active', '--quiet', 'default.target']).status === 0 && spawnSync('systemd-run', ['--version']).status === 0;
  const STUB = `#!/usr/bin/env bash
# stub test.sh of selftest-gate-parallel: prints what the real one prints for --only, runs nothing
cd "$(dirname "$(readlink -f "$0")")" || exit 2
[ "$1" = --headless ] && [ "$2" = --no-cache ] && [ "$3" = --only ] || { echo "stub: bad args: $*" >&2; exit 2; }
list=$4; name=$(basename "$PWD")
rec=\${STUB_RECORD:?}
quiet=; if [ "$list" = stack-margin,fit,industry-time ]; then quiet=1; ls "$rec" | grep -c '^done\\.' >"$rec/quiet-after"; rec=$rec/quiet-run; mkdir -p "$rec"; name=quiet; echo "$*" >"$rec/args"; basename "$PWD" >"$rec/worktree"; fi
[ -n "\${STUB_IGNORE_TERM:-}" ] && trap '' TERM INT HUP
# a second start in the same worktree of one gate run is the alone run of the red steps (it records under alone-*, not over the shard's files)
if [ -e "$rec/list.$name" ] && [ -n "\${STUB_RED:-}" ]; then
  echo "$*" >"$rec/alone-args"; echo "\${EVECYNO_NO_RETRY-unset}" >"$rec/alone-noretry"; echo "$name" >"$rec/alone-name"; echo "$$" >"$rec/alone-pid"; echo "\${EVECYNO_TEST_MEMMAX-unset} \${EVE_CYNO_DATA-unset} \${EVECYNO_CAPPED-unset} $([ -e /proc/$$/fd/9 ] && echo open || echo closed)" >"$rec/alone-env"
  mkdir -p tmp/test-logs; : >tmp/.run-start; sleep 1.1
  [ -n "\${STUB_ALONE_LEAK:-}" ] && { echo 'Pilot One' >tmp/test-logs/licenses.extra.log; echo 'FAKE-TOKEN-x' >tmp/test-logs/licenses.log.extra.log; }
  if [ -n "\${STUB_ALONE_SLEEP:-}" ]; then sleep "$STUB_ALONE_SLEEP" & wait $!; fi
  n=0 f=0
  for st in $(node scripts/select-steps.mjs --only "$list" | sed -n 's/^STEP //p'); do
    echo alone >"tmp/test-logs/$st.log"
    case ",\${STUB_ALONE_RED:-}," in *",$st,"*) echo "FAIL $st: still boom"; f=$((f + 1)) ;; *) echo "PASS $st"; n=$((n + 1)) ;; esac
  done
  [ -n "\${STUB_ALONE_NOSUMMARY:-}" ] && exit 1
  echo "SUMMARY (--only: not a gate) pass=$n known-fail=0 fixed-known=0 skip=0 flaky=0 fail=$f not-selected=0"
  exit $((f > 0))
fi
echo "\${EVECYNO_TEST_MEMMAX-unset}" >"$rec/mem.$name"; { [ -e /proc/$$/fd/9 ] && echo open || echo closed; } >"$rec/fd9.$name"; echo "\${EVECYNO_CAPPED-unset}" >"$rec/capped.$name"; echo "\${EVE_CYNO_DATA-unset}" >"$rec/data.$name"; echo "$$" >"$rec/pid.$name"; echo "$list" >"$rec/list.$name"; echo "\${EVECYNO_NO_RETRY-unset}" >"$rec/noretry.$name"
mkdir -p tmp/test-logs tmp/e2e-esi/electron/logs; : >tmp/.run-start; sleep 1.1
if [ -n "\${STUB_SCOPE:-}" ]; then exec systemd-run --user --scope -q --unit="evecyno-test-$$-selftest" bash -c 'trap "" TERM INT HUP; echo ready >"$1"; setsid sleep 300 & wait' _ "$rec/scope.$name"; fi
if [ -n "\${STUB_SLEEP:-}" ] && [ "\${STUB_FAST:-}" != "$name" ]; then
  sleep "$STUB_SLEEP" & wait $!; while [ -n "\${STUB_IGNORE_TERM:-}" ]; do sleep 1; done
fi
if [ -z "$quiet" ]; then
  echo started >tmp/e2e-esi/electron/logs/eve-cyno.log; echo FAKE_SSO_READY >tmp/test-logs/fake-sso.log
  echo "SB_ALL kinds=host:index,host:characters,host:popout,host:toast,plugin,thumb:thumb n=6" >tmp/test-logs/sb.log
fi
[ -n "$quiet" ] && [ -n "\${STUB_LEAK_QUIET:-}" ] && echo 'Pilot One' >tmp/test-logs/fit.extra.log
if [ -n "$quiet" ] && [ -n "\${STUB_QUIET_SLEEP:-}" ]; then echo "$$" >"$rec/sleeping"; sleep "$STUB_QUIET_SLEEP" & wait $!; fi
[ "\${STUB_DIE:-}" = "$name" ] && kill -9 $$
n=0 f=0
[ -n "\${STUB_LEAK:-}" ] && [ "$name" = s0 ] && echo 'Pilot One' >tmp/test-logs/licenses.extra.log
k=0
for st in $(node scripts/select-steps.mjs --only "$list" | sed -n 's/^STEP //p'); do
  if [ "\${STUB_RETRY:-}" = "$st" ]; then
    echo "first try $name" >"tmp/test-logs/$st.try1.log"; echo "second try" >"tmp/test-logs/$st.log"
    echo "RETRY $st: flaked once"; echo "FLAKY $st: failed once (flaked once), passed on the retry; first log tmp/test-logs/$st.try1.log"; k=$((k + 1)); echo "TIME $st 0.5"; continue
  fi
  case ",\${STUB_RED:-}," in
    *",$st,"*) echo "shard $name" >"tmp/test-logs/$st.log"; echo "FAIL $st: boom $st | second finding"; f=$((f + 1)) ;;
    *) echo "PASS $st"; n=$((n + 1)) ;;
  esac
  echo "TIME $st 0.5"
done
echo "SLOWEST (total wall time 1 s)"
echo "info cap: memory.peak 7 MiB"
echo "SUMMARY (--only: not a gate) pass=$n known-fail=0 fixed-known=0 skip=0 flaky=$k fail=$f not-selected=0"
[ -n "$quiet" ] || : >"$rec/done.$name"
[ "\${STUB_DIE_LATE:-}" = "$name" ] && kill -9 $$
exit $((f > 0))
`;
  const mkrepo = name => {
    const repo = path.join(tmp, name);
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    for (const f of ['gate-parallel.sh', 'gate-plan.mjs', 'select-steps.mjs', 'gate-timings.tsv', 'test-scans.sh', 'test-args.sh']) fs.copyFileSync(path.join(root, 'scripts', f), path.join(repo, 'scripts', f));
    fs.chmodSync(path.join(repo, 'scripts', 'gate-parallel.sh'), 0o755);
    fs.writeFileSync(path.join(repo, 'test.sh'), STUB);
    fs.chmodSync(path.join(repo, 'test.sh'), 0o755);
    fs.mkdirSync(path.join(repo, 'host'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'host', 'package.json'), '{}\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'tmp/\nnode_modules/\n');
    const g = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' });
    g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-q', '-m', 'stub');
    return { repo, g };
  };
  const envFor = (name, extra = {}) => {
    const rec = path.join(tmp, `${name}-rec`);
    fs.mkdirSync(rec, { recursive: true });
    // EVE_CYNO_DATA and EVECYNO_TEST_MEMMAX are dropped: gate-parallel.sh exports them to every shard, so a caller inside the gate would otherwise hide the unset case; a case that wants one passes it in extra.
    const { EVE_CYNO_DATA: _data, EVECYNO_TEST_MEMMAX: _memmax, EVECYNO_NO_RETRY: _noretry, ...base } = process.env;
    return { ...base, HOME, EVECYNO_NO_CAP: '1', EVECYNO_GATE_SHARDS_DIR: path.join(tmp, `${name}-shards`), STUB_RECORD: rec, EVECYNO_GATE_SELFTEST: '1', EVECYNO_GATE_ASSUME_XDOTOOL: '1', EVECYNO_GATE_GRACE: '8', EVECYNO_GATE_MEMTOTAL_KB: String(64 * 1024 * 1024), ...extra };
  };
  const gp4 = (repo, args, env) => spawnSync(path.join(repo, 'scripts', 'gate-parallel.sh'), args, { cwd: repo, encoding: 'utf8', env, timeout: 120_000 });
  const recs = (rec, kind) => (fs.existsSync(rec) ? fs.readdirSync(rec) : []).filter(f => f.startsWith(`${kind}.`)).sort().map(f => fs.readFileSync(path.join(rec, f), 'utf8').trim());

  // a normal run, a reused run, the refusals, dry-run and clean
  {
    const { repo, g } = mkrepo('e2e1');
    const env = envFor('e2e1', { EVECYNO_CAPPED: '1' });
    const head = g('rev-parse', 'HEAD').stdout.trim();
    const r = gp4(repo, ['-j', '3'], env);
    const shardsDir = fs.readdirSync(env.EVECYNO_GATE_SHARDS_DIR).map(d => path.join(env.EVECYNO_GATE_SHARDS_DIR, d))[0];
    check('gate-parallel: -j 3 merges to one SUMMARY and exits 0', r.status === 0 && (r.stdout.match(/^SUMMARY /gm) ?? []).length === 1 && /^SUMMARY pass=\d+ known-fail=0 fixed-known=0 skip=\d+ flaky=0 fail=0 perf-tier=13$/m.test(r.stdout), `${r.status} ${r.stderr.slice(0, 300)} ${r.stdout.split('\n').slice(-6).join('|')}`);
    check('gate-parallel: three worktrees at HEAD', shardsDir && [0, 1, 2].every(i => spawnSync('git', ['-C', path.join(shardsDir, `s${i}`), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim() === head), shardsDir);
    check('gate-parallel: the shard dir is <name>-<8 hex>', /^e2e1-[0-9a-f]{8}$/.test(path.basename(shardsDir ?? '')), shardsDir);
    check('gate-parallel: each stub saw a memory cap of min(16G, 0.75 x 64 GiB / 3)', recs(env.STUB_RECORD, 'mem').join() === '16384M,16384M,16384M', recs(env.STUB_RECORD, 'mem').join());
    check('gate-parallel: the shards do not inherit the gate lock (fd 9 is closed in every shard)', recs(env.STUB_RECORD, 'fd9').join() === 'closed,closed,closed', recs(env.STUB_RECORD, 'fd9').join());
    check('gate-parallel: the shards do not inherit EVECYNO_CAPPED (each makes its own scope)', recs(env.STUB_RECORD, 'capped').join() === 'unset,unset,unset', recs(env.STUB_RECORD, 'capped').join());
    check('gate-parallel: EVE_CYNO_DATA unset reaches every shard as the absolute <checkout>/../eve-cyno-data (a shard root is not next to the data checkout)', (() => { const want = path.join(tmp, 'eve-cyno-data'); const d = recs(env.STUB_RECORD, 'data'); return d.length === 3 && d.every(x => x === want); })(), recs(env.STUB_RECORD, 'data').join());
    check('gate-parallel: the plan reached the stubs: all steps are covered', (() => { const all = new Set([...recs(env.STUB_RECORD, 'list'), ...recs(path.join(env.STUB_RECORD, 'quiet-run'), 'list')].flatMap(l => l.split(','))); return gate.every(x => all.has(x)); })());
    check('gate-parallel: tmp/gate-parallel/last holds plan, outputs, rcs and timings', ['plan.tsv', 's0.out', 's1.out', 's2.out', 's0.rc', 's2.rc', 'timings.tsv', 'merged.out'].every(f => fs.existsSync(path.join(repo, 'tmp/gate-parallel/last', f))));
    check('gate-parallel: the green run recorded last-green', fs.existsSync(path.join(repo, 'tmp/test-cache/last-green')) && fs.readFileSync(path.join(repo, 'tmp/test-cache/last-green'), 'utf8').trim() === head);
    const quiet = f => { try { return fs.readFileSync(path.join(env.STUB_RECORD, 'quiet-run', f), 'utf8').trim(); } catch { return null; } };
    check('quiet: stack-margin, fit and industry-time are in no shard list', recs(env.STUB_RECORD, 'list').every(l => l.split(',').every(x => x !== 'stack-margin' && x !== 'fit' && x !== 'industry-time')));
    check('quiet: they run together in s0 after all three shards ended, with the memory cap of a shard', quiet('list.quiet') === 'stack-margin,fit,industry-time' && quiet('worktree') === 's0' && fs.readFileSync(path.join(env.STUB_RECORD, 'quiet-after'), 'utf8').trim() === '3' && quiet('mem.quiet') === '16384M' && quiet('fd9.quiet') === 'closed' && quiet('capped.quiet') === 'unset', `${quiet('list.quiet')} ${quiet('worktree')} ${quiet('mem.quiet')}`);
    check('quiet: their verdicts and timings are part of the one merge', /^PASS stack-margin$/m.test(r.stdout) && /^PASS fit$/m.test(r.stdout) && /^fit\t0\.500\tPASS$/m.test(fs.readFileSync(path.join(repo, 'tmp/gate-parallel/last/timings.tsv'), 'utf8')));
    // second run: reuse; git clean drops a planted file but keeps host/node_modules
    fs.writeFileSync(path.join(shardsDir, 's1', 'planted.txt'), 'x');
    fs.mkdirSync(path.join(shardsDir, 's1', 'host', 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(shardsDir, 's1', 'host', 'node_modules', 'x'), 'keep');
    fs.writeFileSync(path.join(shardsDir, 's2', 'tmp-note.txt'), 'x');
    const ino = fs.statSync(path.join(shardsDir, 's1', '.git')).ino;
    fs.writeFileSync(path.join(repo, 'tmp/gate-parallel/last/timings.tsv'), 'licenses\t99999\tPASS\n');
    const r2 = gp4(repo, ['-j', '3'], env);
    check('gate-parallel: the plan of the next run starts from the last run timings', fs.readFileSync(path.join(repo, 'tmp/gate-parallel/last/plan.tsv'), 'utf8').split('\n').some(l => l.split('\t')[2]?.split(',').includes('licenses') && Number(l.split('\t')[1]) >= 99999));
    check('gate-parallel: a second run exits 0', r2.status === 0, `${r2.status} ${r2.stderr.slice(0, 200)}`);
    check('gate-parallel: the second run removed the planted untracked file and kept host/node_modules/x', !fs.existsSync(path.join(shardsDir, 's1', 'planted.txt')) && !fs.existsSync(path.join(shardsDir, 's2', 'tmp-note.txt')) && fs.readFileSync(path.join(shardsDir, 's1', 'host', 'node_modules', 'x'), 'utf8') === 'keep');
    check('gate-parallel: the second run reused the worktrees (no new ones)', fs.statSync(path.join(shardsDir, 's1', '.git')).ino === ino && g('worktree', 'list').stdout.trim().split('\n').length === 4, g('worktree', 'list').stdout);
    // the plan of the second run starts from the timings of the first
    check('gate-parallel: timings.tsv of the last run exists with one row per step', fs.readFileSync(path.join(repo, 'tmp/gate-parallel/last/timings.tsv'), 'utf8').split('\n').filter(Boolean).length >= gate.length);

    // tracked edit: exit 2, no shard starts
    for (const f of fs.readdirSync(env.STUB_RECORD)) fs.rmSync(path.join(env.STUB_RECORD, f), { recursive: true });
    fs.appendFileSync(path.join(repo, 'host', 'package.json'), ' \n');
    const r3 = gp4(repo, ['-j', '3'], env);
    check('gate-parallel: a tracked change gives exit 2 and no shard starts', r3.status === 2 && /tracked changes/.test(r3.stderr) && fs.readdirSync(env.STUB_RECORD).length === 0, `${r3.status} ${r3.stderr.slice(0, 200)}`);
    g('checkout', '--', 'host/package.json');
    // untracked files are listed, not refused
    fs.writeFileSync(path.join(repo, 'new-file.txt'), 'x');
    const r4 = gp4(repo, ['-j', '3'], env);
    check('gate-parallel: an untracked file is listed as info and does not stop the run', r4.status === 0 && /info untracked .*new-file\.txt/.test(r4.stdout), `${r4.status} ${r4.stdout.slice(0, 200)}`);
    // bad -j
    check('gate-parallel: -j 0 and -j x exit 2', gp4(repo, ['-j', '0'], env).status === 2 && gp4(repo, ['-j', 'x'], env).status === 2);
    check('gate-parallel: an unknown argument exits 2', gp4(repo, ['--bogus'], env).status === 2);
    // dry-run: plan, nothing started
    for (const f of fs.readdirSync(env.STUB_RECORD)) fs.rmSync(path.join(env.STUB_RECORD, f), { recursive: true });
    const dry = gp4(repo, ['--dry-run'], { ...env, EVECYNO_GATE_SHARDS_DIR: path.join(tmp, 'e2e1-dry') });
    const dryLines = dry.stdout.split('\n').filter(l => /^s\d+\t/.test(l));
    // The host's nproc caps the plan (at most nproc / 3 shards): inside a shard nproc can be small.
    const hostNproc = Number(spawnSync('nproc', { encoding: 'utf8' }).stdout), wantN = Math.max(1, Math.min(10, Math.floor(hostNproc / 3)));
    check('gate-parallel: --dry-run prints the default plan (no CPU limit), starts nothing, exits 0', dry.status === 0 && dryLines.length === wantN && /no CPU limit/.test(dry.stdout) && !/%/.test(dry.stdout.split('\n')[0]) && fs.readdirSync(env.STUB_RECORD).length === 0 && !fs.existsSync(path.join(tmp, 'e2e1-dry')), `${dry.status} ${dry.stdout.slice(0, 300)}`);
    const memEnv = { ...env }; delete memEnv.EVECYNO_TEST_MEMMAX;
    const dm = (kb, extra = {}) => gp4(repo, ['--dry-run', '-j', '2'], { ...memEnv, EVECYNO_GATE_MEMTOTAL_KB: String(kb), ...extra }).stdout;
    check('dry run: per-shard MemoryMax is min(16G, 0.75 x MemTotal / N)', /MemoryMax 16384M each/.test(dm(64 * 1024 * 1024)) && /MemoryMax 6144M each/.test(dm(16 * 1024 * 1024)) && /MemoryMax 3G each/.test(dm(16 * 1024 * 1024, { EVECYNO_TEST_MEMMAX: '3G' })), dm(16 * 1024 * 1024).slice(0, 200));
    const dry12 = gp4(repo, ['--dry-run', '-j', '10'], env);
    check('gate-parallel: -j 10 plans ten shards', dry12.status === 0 && dry12.stdout.split('\n').filter(l => /^s\d+\t/.test(l)).length === 10, dry12.stdout.slice(0, 200));
    check('gate-parallel: --dry-run works with a dirty tree', (() => { fs.appendFileSync(path.join(repo, 'host', 'package.json'), ' \n'); const d = gp4(repo, ['--dry-run', '-j', '2'], env); g('checkout', '--', 'host/package.json'); return d.status === 0; })());
    // clean
    const cl = gp4(repo, ['--clean'], env);
    check('gate-parallel: --clean removes the shard worktrees and exits 0', cl.status === 0 && !fs.existsSync(path.join(shardsDir, 's0')) && g('worktree', 'list').stdout.trim().split('\n').length === 1, `${cl.status} ${cl.stderr} ${g('worktree', 'list').stdout}`);
  }
  // no cap and no EVECYNO_NO_CAP: refused. A fake systemctl that is never active makes cap_reason say "no systemd user manager".
  {
    const { repo } = mkrepo('e2e-cap');
    const fb = path.join(tmp, 'fake-bin');
    fs.mkdirSync(fb, { recursive: true });
    fs.writeFileSync(path.join(fb, 'systemctl'), '#!/bin/sh\nexit 3\n');
    fs.chmodSync(path.join(fb, 'systemctl'), 0o755);
    const env = envFor('e2e-cap', { PATH: `${fb}:${process.env.PATH}` });
    delete env.EVECYNO_NO_CAP;
    const r = gp4(repo, ['-j', '2'], env);
    check('gate-parallel: with no cap and no EVECYNO_NO_CAP it refuses with exit 2 and starts nothing', r.status === 2 && /memory cap/.test(r.stderr) && fs.readdirSync(env.STUB_RECORD).length === 0, `${r.status} ${r.stderr.slice(0, 200)}`);
    const r2 = gp4(repo, ['-j', '2'], { ...env, EVECYNO_NO_CAP: '1' });
    check('gate-parallel: EVECYNO_NO_CAP=1 runs uncapped and says so', r2.status === 0 && /^info cap: running without a memory cap/m.test(r2.stdout), `${r2.status} ${r2.stdout.slice(0, 200)}`);
  }
  // a shard killed in the middle: FAIL parallel-shard-1 and exit 1
  {
    const { repo } = mkrepo('e2e-kill');
    const env = envFor('e2e-kill', { STUB_DIE: 's1' });
    const r = gp4(repo, ['-j', '3'], env);
    check('gate-parallel: a shard killed by SIGKILL gives FAIL parallel-shard-1 (exit 137) and exit 1', r.status === 1 && /^FAIL parallel-shard-1: exit 137/m.test(r.stdout) && /^FAIL /m.test(r.stdout) && !fs.existsSync(path.join(repo, 'tmp/test-cache/last-green')), `${r.status} ${r.stdout.split('\n').filter(l => l.startsWith('FAIL')).slice(0, 3).join('|')}`);
    check('gate-parallel: the steps the dead shard never reported are FAIL "no verdict"', /^FAIL [a-z0-9.:-]+: no verdict from any shard \(planned in s1\)/m.test(r.stdout));
  }
  // the red steps run once more, alone
  {
    const last = repo => path.join(repo, 'tmp/gate-parallel/last');
    const green = repo => fs.existsSync(path.join(repo, 'tmp/test-cache/last-green'));
    const red = (name, extra, args = ['-j', '3']) => {
      const { repo, g } = mkrepo(name);
      const env = envFor(name, { STUB_RED: 'licenses,ui-home', ...extra });
      const r = gp4(repo, args, env);
      const rec = f => { try { return fs.readFileSync(path.join(env.STUB_RECORD, f), 'utf8').trim(); } catch { return null; } };
      const sums = r.stdout.split('\n').filter(l => l.startsWith('SUMMARY '));
      const tail = `${r.status} ${r.stderr.slice(0, 300)} ${r.stdout.split('\n').filter(l => /^(FAIL|FLAKY|SUMMARY|info|gate-parallel)/.test(l)).join('|').slice(0, 900)}`;
      return { repo, g, env, r, rec, sums, tail };
    };
    const counts = l => Object.fromEntries([...(l ?? '').matchAll(/([a-z-]+)=(\d+)/g)].map(m => [m[1], Number(m[2])]));
    {
      const t = red('a-green', {}, ['-j', '3', '--nightly']);
      const lines = t.r.stdout.split('\n');
      check('alone: red steps that pass alone give exit 0', t.r.status === 0, t.tail);
      check('alone: one line names the steps before the run', lines.filter(l => /^gate-parallel: .*once more.*alone.*: /.test(l) && l.includes('licenses') && l.includes('ui-home')).length === 1, t.tail);
      check('alone: the rerun has EVECYNO_NO_RETRY=1 (once, never twice); the shards and the quiet run do not', t.rec('alone-noretry') === '1' && recs(t.env.STUB_RECORD, 'noretry').every(x => x === 'unset') && t.rec('quiet-run/noretry.quiet') === 'unset', `${t.rec('alone-noretry')} ${recs(t.env.STUB_RECORD, 'noretry')}`);
      check('alone: it runs in s0, once, with the same arguments as a shard plus --nightly', t.rec('alone-name') === 's0' && /^--headless --no-cache --only (licenses,ui-home|ui-home,licenses) --nightly$/.test(t.rec('alone-args') ?? ''), `${t.rec('alone-name')} ${t.rec('alone-args')}`);
      check('alone: the same memory cap, DATA_DIR, no EVECYNO_CAPPED and no gate lock as a shard', t.rec('alone-env') === `16384M ${path.join(tmp, 'eve-cyno-data')} unset closed`, t.rec('alone-env'));
      const copies = fs.existsSync(path.join(last(t.repo), 'red-logs')) ? fs.readdirSync(path.join(last(t.repo), 'red-logs')).sort() : [];
      check('alone: the red logs are copied before the run, with what the shard wrote', copies.filter(f => !f.endsWith('.alone.log')).length === 2 && copies.filter(f => !f.endsWith('.alone.log')).every(f => /^s[0-2]-(licenses|ui-home)\.log$/.test(f) && fs.readFileSync(path.join(last(t.repo), 'red-logs', f), 'utf8').trim() === `shard ${f.slice(0, 2)}`), copies.join());
      for (const st of ['licenses', 'ui-home']) {
        const l = lines.find(x => x.startsWith(`FLAKY ${st}: `)) ?? '';
        check(`alone: ${st} is FLAKY with the first reason and the copied log`, l.startsWith(`FLAKY ${st}: red beside the other shards (boom ${st}), green alone [log ${last(t.repo)}/red-logs/s`) && l.endsWith(`-${st}.log]`), l);
      }
      const [a, b] = t.sums.map(counts);
      const final = lines.filter(Boolean);
      const block = final.slice(0, final.findLastIndex(l => l.startsWith('SUMMARY ')));
      check('alone: the final summary block names each flaky step with its first error', ['licenses', 'ui-home'].every(st => block.slice(-2).includes(`  flaky ${st}: boom ${st} (green alone)`)), block.slice(-4).join('|'));
      check('alone: both logs are kept', ['licenses', 'ui-home'].every(st => fs.readFileSync(path.join(last(t.repo), 'red-logs', `${st}.alone.log`), 'utf8').trim() === 'alone'), copies.join());
      const hist = () => fs.readFileSync(FLAKY_LOG, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'));
      const head = t.g('rev-parse', 'HEAD').stdout.trim();
      const mine = hist().filter(r => r[1] === head);
      check('alone: one history line per case: UTC time, head, step, first error, rerun result', mine.length === 2 && mine.every(r => r.length === 5 && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(r[0]) && r[3] === `boom ${r[2]}` && r[4] === 'green') && mine.map(r => r[2]).sort().join() === 'licenses,ui-home', JSON.stringify(mine));
      check('alone: a second SUMMARY with the two steps moved from fail to flaky', t.sums.length === 2 && a.fail === 2 && b.fail === 0 && b.flaky === a.flaky + 2 && b.pass === a.pass && b['perf-tier'] === a['perf-tier'] && lines.filter(Boolean).at(-1).includes('last-green'), t.sums.join(' / '));
      check('alone: the green result records last-green', green(t.repo) && fs.readFileSync(path.join(t.repo, 'tmp/test-cache/last-green'), 'utf8').trim() === t.g('rev-parse', 'HEAD').stdout.trim());
      const merged = fs.readFileSync(path.join(last(t.repo), 'merged.out'), 'utf8');
      check('alone: merged.out holds the alone lines and both summaries', /^FLAKY licenses: red beside/m.test(merged) && (merged.match(/^SUMMARY /gm) ?? []).length === 2 && /once more/.test(merged));
      check('alone: timings.tsv keeps the parallel run', /^licenses\t0\.500\tFAIL$/m.test(fs.readFileSync(path.join(last(t.repo), 'timings.tsv'), 'utf8')));
      // the next run of the same checkout removes alone.out and red-logs
      fs.mkdirSync(path.join(last(t.repo), 'red-logs'), { recursive: true });
      fs.writeFileSync(path.join(last(t.repo), 'red-logs', 'stale.log'), 'x');
      fs.writeFileSync(path.join(last(t.repo), 'alone.out'), 'x');
      const next = gp4(t.repo, ['-j', '3'], { ...t.env, STUB_RED: '' });
      check('alone: a new gate run removes alone.out and red-logs', next.status === 0 && !fs.existsSync(path.join(last(t.repo), 'alone.out')) && !fs.existsSync(path.join(last(t.repo), 'red-logs')), `${next.status} ${fs.readdirSync(last(t.repo))}`);
    }
    {
      const t = red('a-again', { STUB_ALONE_RED: 'ui-home' });
      const [a, b] = t.sums.map(counts);
      check('alone: a step red again gives exit 1 and FAIL "red again alone", the other is FLAKY', t.r.status === 1 && /^FAIL ui-home: red again alone: still boom$/m.test(t.r.stdout) && /^FLAKY licenses: /m.test(t.r.stdout) && b?.fail === 1 && b.flaky === a.flaky + 1 && !green(t.repo), t.tail);
    }
    {
      const t = red('a-retry', { STUB_RED: '', STUB_RETRY: 'licenses' });
      const dir = path.join(last(t.repo), 'red-logs');
      const kept = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
      const head = t.g('rev-parse', 'HEAD').stdout.trim();
      const rows = fs.readFileSync(FLAKY_LOG, 'utf8').split('\n').filter(l => l.includes(head));
      check('alone: a retry flaky of a shard is named in the summary block, its two logs kept, and logged once', t.r.status === 0 && /^  flaky licenses: flaked once \(green on the retry of test\.sh\)\nSUMMARY /m.test(t.r.stdout) && kept.length === 2 && /^s\d-licenses\.log$/.test(kept[0]) && /^s\d-licenses\.retry\.log$/.test(kept[1]) && fs.readFileSync(path.join(dir, kept[0]), 'utf8').startsWith('first try') && rows.length === 1 && rows[0].endsWith('\tlicenses\tflaked once\tgreen-retry'), `${t.tail} ${kept} ${rows}`);
    }
    {
      const t = red('a-nosum', { STUB_ALONE_NOSUMMARY: '1' });
      check('alone: an alone run without a SUMMARY gives exit 1', t.r.status === 1 && !green(t.repo), t.tail);
    }
    {
      const t = red('a-leak', { STUB_LEAK: '1' });
      check('alone: a failed whole-run check keeps exit 1 though the steps pass alone', t.r.status === 1 && /^FAIL no-names: .*s0\/licenses\.extra\.log/m.test(t.r.stdout) && /^FLAKY licenses: /m.test(t.r.stdout) && counts(t.sums[1]).fail === 1 && !green(t.repo), t.tail);
    }
    {
      const t = red('a-leak-alone', { STUB_ALONE_LEAK: '1' });
      check('alone: no-names scans the logs of the alone run: a leak there gives exit 1', t.r.status === 1 && /^FAIL no-names: .*in the alone run.*alone\/licenses\.extra\.log/m.test(t.r.stdout) && /^FLAKY licenses: /m.test(t.r.stdout) && !green(t.repo), t.tail);
      check('alone: no-fake-tokens scans them too', /^FAIL no-fake-tokens: .*in the alone run.*alone\/tmp\/test-logs\/licenses\.log\.extra\.log/m.test(t.r.stdout), t.tail);
      check('alone: both leaks count in the final SUMMARY', counts(t.sums[1])?.fail === 2 && counts(t.sums[1]).pass === counts(t.sums[0]).pass - 2, t.sums.join(' / '));
    }
    {
      const t = red('a-dead', { STUB_DIE_LATE: 's1' });
      check('alone: a dead shard keeps exit 1 though the steps pass alone', t.r.status === 1 && /^FAIL parallel-shard-1: exit 137/m.test(t.r.stdout) && /^FLAKY licenses: /m.test(t.r.stdout) && counts(t.sums[1]).fail === 1 && !green(t.repo), t.tail);
    }
    {
      const many = gate.filter(x => !ONLY_REFUSED[x]).slice(0, 6);
      const t = red('a-many', { STUB_RED: many.join() });
      check('alone: more than 5 red steps: no alone run, the merge result stands', t.r.status === 1 && t.rec('alone-args') === null && t.sums.length === 1 && !/once more/.test(t.r.stdout), t.tail);
    }
    {
      const t = red('a-noretry', { EVECYNO_NO_RETRY: '1' });
      check('alone: EVECYNO_NO_RETRY=1 means no alone run', t.r.status === 1 && t.rec('alone-args') === null && t.sums.length === 1, t.tail);
    }
  }
  // the quiet run: a red step there is not run again, its logs are scanned too, and it can fail like a shard
  {
    const last = repo => path.join(repo, 'tmp/gate-parallel/last');
    const run = (name, extra) => {
      const { repo } = mkrepo(name);
      const env = envFor(name, extra);
      const r = gp4(repo, ['-j', '3', '--nightly'], env);
      const rec = f => { try { return fs.readFileSync(path.join(env.STUB_RECORD, f), 'utf8').trim(); } catch { return null; } };
      return { repo, env, r, rec, tail: `${r.status} ${r.stderr.slice(0, 300)} ${r.stdout.split('\n').filter(l => /^(FAIL|FLAKY|SUMMARY|gate-parallel)/.test(l)).join('|').slice(0, 900)}` };
    };
    {
      const t = run('q-red', { STUB_RED: 'stack-margin' });
      check('quiet: a red quiet step is red and is not run again', t.r.status === 1 && /^FAIL stack-margin: boom stack-margin .*\[log red-logs\/quiet-stack-margin\.log\]$/m.test(t.r.stdout) && t.rec('alone-args') === null, t.tail);
      check('quiet: --nightly reaches the quiet run, and its red log is kept', / --nightly$/.test(t.rec('quiet-run/args') ?? '') && fs.existsSync(path.join(last(t.repo), 'red-logs', 'quiet-stack-margin.log')), t.rec('quiet-run/args'));
    }
    {
      const t = run('q-mixed', { STUB_RED: 'stack-margin,licenses' });
      check('quiet: the rerun holds the red shard step only; the red quiet step keeps exit 1', t.r.status === 1 && /--only licenses --nightly$/.test(t.rec('alone-args') ?? '') && /^FLAKY licenses: /m.test(t.r.stdout), `${t.rec('alone-args')} ${t.tail}`);
    }
    {
      const t = run('q-leak', { STUB_LEAK_QUIET: '1' });
      check('quiet: no-names scans the logs of the quiet run', t.r.status === 1 && /^FAIL no-names: .*quiet\/fit\.extra\.log/m.test(t.r.stdout), t.tail);
    }
    {
      const t = run('q-dead', { STUB_DIE: 'quiet' });
      check('quiet: a killed quiet run is a failed shard and its steps have no verdict', t.r.status === 1 && /^FAIL parallel-shard-quiet: exit 137/m.test(t.r.stdout) && /^FAIL fit: no verdict from any shard \(planned in quiet\)/m.test(t.r.stdout), t.tail);
    }
  }
  // concurrent runs and interrupts
  const waitFor = async (fn, ms = 20_000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleepMs(100); } return false; };
  const interrupt = async (name, sig, expectRc, extraEnv = {}, withLock = false) => {
    const { repo } = mkrepo(name);
    const env = envFor(name, { STUB_SLEEP: '100', ...extraEnv });
    const child = spawn(path.join(repo, 'scripts', 'gate-parallel.sh'), ['-j', '3'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    const exited = new Promise(res => child.on('exit', (code, s) => res({ code, s })));
    const started = await waitFor(() => fs.readdirSync(env.STUB_RECORD).filter(f => f.startsWith('pid.')).length === 3);
    check(`gate-parallel ${name}: all three stubs started`, started, `${fs.readdirSync(env.STUB_RECORD)}`);
    const pids = recs(env.STUB_RECORD, 'pid').map(Number);
    if (withLock) {
      const second = gp4(repo, ['-j', '3'], env);
      check('gate-parallel: a second concurrent run is refused by the lock (exit 2)', second.status === 2 && /gate-parallel\.lock/.test(second.stderr), `${second.status} ${second.stderr.slice(0, 200)}`);
      check('gate-parallel: the refused run started no extra shard', recs(env.STUB_RECORD, 'pid').length === 3);
    }
    if (extraEnv.STUB_SCOPE) await waitFor(() => fs.readdirSync(env.STUB_RECORD).filter(f => f.startsWith('scope.')).length === 3, 20_000);
    const t0 = Date.now();
    process.kill(child.pid, sig);
    const res = await Promise.race([exited, sleepMs(40_000).then(() => ({ code: 'timeout' }))]);
    const took = (Date.now() - t0) / 1000;
    if (!extraEnv.STUB_IGNORE_TERM && !extraEnv.STUB_SCOPE) check(`gate-parallel ${name}: a cooperative shard ends on the signal, not on the kill after the grace period`, took < 6, `${took}s`);
    check(`gate-parallel ${name}: ${sig} gives exit ${expectRc} within 35 s`, res.code === expectRc && took < 35, `${JSON.stringify(res)} after ${took}s ${err.slice(0, 200)}`);
    await sleepMs(300);
    check(`gate-parallel ${name}: every stub pid is gone`, pids.every(p => !alive(p)), pids.filter(alive).join());
    check(`gate-parallel ${name}: no merged SUMMARY after an interrupt`, !/^SUMMARY /m.test(out));
    if (extraEnv.STUB_SCOPE) {
      const left = spawnSync('systemctl', ['--user', 'list-units', '--all', '--plain', '--no-legend', 'evecyno-test-*-selftest.scope'], { encoding: 'utf8' }).stdout.split('\n').filter(l => /\b(active|running)\b/.test(l) && l.trim());
      check(`gate-parallel ${name}: no test scope is left running`, left.length === 0, left.join('|'));
      for (const l of left) spawnSync('systemctl', ['--user', 'kill', '--signal=SIGKILL', l.trim().split(/\s+/)[0]]);
    }
    for (const p of pids) { try { process.kill(-p, 'SIGKILL'); } catch { /* gone */ } }
  };
  // finding 4: a shard that already finished is not signalled again (its pid may be reused), nor is its scope queried
  {
    const { repo } = mkrepo('e2e-done');
    const fb = path.join(tmp, 'fake-bin-log');
    fs.mkdirSync(fb, { recursive: true });
    const sysLog = path.join(tmp, 'e2e-done-systemctl.log');
    fs.writeFileSync(path.join(fb, 'systemctl'), `#!/bin/sh\necho "$*" >>"${sysLog}"\nexit 0\n`);
    fs.chmodSync(path.join(fb, 'systemctl'), 0o755);
    const env = envFor('e2e-done', { STUB_SLEEP: '100', STUB_FAST: 's0', PATH: `${fb}:${process.env.PATH}` });
    const child = spawn(path.join(repo, 'scripts', 'gate-parallel.sh'), ['-j', '3'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', () => {}); child.stderr.on('data', () => {});
    const exited = new Promise(res => child.on('exit', code => res(code)));
    const up = await waitFor(() => fs.readdirSync(env.STUB_RECORD).filter(f => f.startsWith('pid.')).length === 3 && fs.existsSync(path.join(repo, 'tmp/gate-parallel/last/s0.rc')));
    check('gate-parallel e2e-done: the fast shard finished while the others run', up, `${fs.readdirSync(env.STUB_RECORD)}`);
    const pid = n => fs.readFileSync(path.join(env.STUB_RECORD, `pid.s${n}`), 'utf8').trim();
    process.kill(child.pid, 'SIGTERM');
    const code = await Promise.race([exited, sleepMs(40_000).then(() => 'timeout')]);
    const log = fs.existsSync(sysLog) ? fs.readFileSync(sysLog, 'utf8') : '';
    check('gate-parallel e2e-done: TERM gives exit 143', code === 143, String(code));
    check('gate-parallel e2e-done: the scopes of the running shards are queried, the finished shard is not', log.includes(`evecyno-test-${pid(1)}-`) && log.includes(`evecyno-test-${pid(2)}-`) && !log.includes(`evecyno-test-${pid(0)}-`), log);
    for (const n of [0, 1, 2]) { try { process.kill(-Number(pid(n)), 'SIGKILL'); } catch { /* gone */ } }
  }
  await interrupt('e2e-term', 'SIGTERM', 143, {}, true);
  await interrupt('e2e-int', 'SIGINT', 130);
  await interrupt('e2e-hup', 'SIGHUP', 129);
  await interrupt('e2e-ign', 'SIGTERM', 143, { STUB_IGNORE_TERM: '1' });
  // a signal during the quiet run or the alone run stops it like a shard
  for (const [what, extra, marker] of [['quiet', { STUB_QUIET_SLEEP: '100' }, 'quiet-run/sleeping'], ['alone', { STUB_RED: 'licenses', STUB_ALONE_SLEEP: '100' }, 'alone-pid']]) {
    const { repo } = mkrepo(`${what}-term`);
    const env = envFor(`${what}-term`, extra);
    const child = spawn(path.join(repo, 'scripts', 'gate-parallel.sh'), ['-j', '3'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', () => {}); child.stderr.on('data', () => {});
    const exited = new Promise(res => child.on('exit', code => res(code)));
    const file = path.join(env.STUB_RECORD, marker);
    const up = await waitFor(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').endsWith('\n'));
    const pid = up ? Number(fs.readFileSync(file, 'utf8')) : 0;
    child.kill('SIGTERM');
    const code = await Promise.race([exited, sleepMs(40_000).then(() => 'timeout')]);
    await sleepMs(300);
    check(`gate-parallel: TERM during the ${what} run gives exit 143 and stops it`, up && code === 143 && !alive(pid), `${up} ${code} ${pid && alive(pid)}`);
    if (pid) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
  }
  if (sysd) await interrupt('e2e-scope', 'SIGTERM', 143, { STUB_SCOPE: '1' });
  else console.log('skip: no systemd user manager: the test-scope interrupt case did not run');
}

fs.rmSync(tmp, { recursive: true, force: true });
if (fails.length) { console.error(`FAIL selftest-gate-parallel (${fails.length})\n- ${fails.join('\n- ')}`); console.log(`SELFTEST FAILED gate-parallel ${fails.length} of ${checks} checks`); process.exit(1); }
console.log(`SELFTEST OK gate-parallel ${checks} checks`);
