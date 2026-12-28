// gate-plan: the planner of the parallel full gate (scripts/gate-parallel.sh). Pure functions and a small CLI.
//   node scripts/gate-plan.mjs quiet                                             the steps that run alone after the shards (comma list)
//   node scripts/gate-plan.mjs shards --nproc <n> --mem-kb <MemTotal> [-j <n>]   prints the shard count (exit 2 on a bad -j)
//   node scripts/gate-plan.mjs plan --shards <n> [--timings <file>]...         prints one line per shard: s<i> TAB <predicted seconds> TAB <comma list for --only>
// The plan is deterministic: the same steps and timings give the same bytes whatever the order of the input rows.
//   planned steps  gateSteps() of select-steps.mjs (every step of the table except the perf tier, the whole-run checks and quit-signals-sigint) without QUIET_STEPS
//   needs(s)       onlySelection([s]).steps: the step itself plus what `./test.sh --only` runs with it (the same code the shard's test.sh runs)
//   assignment     greedy, steps by seconds descending then table index; a step goes to the shard that minimises load + the seconds of the
//                  steps of needs(s) the shard does not run yet (a toolchain or plugin build counts once per shard); ties go to the lowest index
//   node scripts/gate-plan.mjs merge --dir <last> --roots <shards dir> [--checkout <dir> --head <sha>] [--elapsed <s>]
//   node scripts/gate-plan.mjs red --dir <last>                                 the red steps of merged.out to run once more, alone ("<shard>TAB<step>" lines)
//   node scripts/gate-plan.mjs after-alone --dir <last> [--checkout <dir> --head <sha>]   the lines and exit code from merged.out and alone.out
//   node scripts/gate-plan.mjs compare <a.log> <b.log>                          the per-step verdicts of two gate outputs side by side (exit 1 on a difference)
//   seconds        the --timings files in the order given (the last parallel run's merged timings first), then scripts/gate-timings.tsv, then 60
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { ALL_STEPS, PERF_STEPS, WHOLE_RUN, NO_VERDICT, ONLY_REFUSED, gateSteps, onlySelection } from './select-steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SECONDS = 60;
export const MAX_SHARDS = 12; // the most -j takes
export const DEFAULT_SHARDS = 10;
export const GIB_PER_SHARD = 6;

// QUIET_STEPS: their limit measures time, so gate-parallel.sh runs them after the shards, alone in s0, not inside one. Their verdicts join the merge.
export const QUIET_STEPS = ['stack-margin', 'fit', 'industry-time'];

// shards(nproc, memKb): there is no CPU limit, so the machine decides: at most DEFAULT_SHARDS, one per 3 threads, one per
// GIB_PER_SHARD of RAM, at least 1. memKb 0: the RAM size is unknown and does not count.
export function shards(nproc, memKb = 0) {
  const byMem = memKb > 0 ? Math.floor(memKb / (GIB_PER_SHARD * 1024 * 1024)) : DEFAULT_SHARDS;
  return Math.max(1, Math.min(DEFAULT_SHARDS, Math.floor(nproc / 3), byMem));
}

// parseJobs(text): the value of -j. A whole number from 1: refused otherwise ({ error }); above MAX_SHARDS it is clamped ({ n, note }).
export function parseJobs(text) {
  if (typeof text !== 'string' || !/^[0-9]+$/.test(text)) return { error: `-j needs a whole number from 1 to ${MAX_SHARDS} (got '${text ?? ''}')` };
  const n = Number(text);
  if (n < 1) return { error: `-j needs a whole number from 1 to ${MAX_SHARDS} (got '${text}')` };
  if (n > MAX_SHARDS) return { n: MAX_SHARDS, note: `-j ${n} is more than the ${MAX_SHARDS} shards the plan can use: using ${MAX_SHARDS}` };
  return { n };
}

// readTimings(files): Map step -> seconds. The first file that names a step wins; a missing or unreadable file is skipped; rows are
// "step<TAB>seconds[<TAB>anything]"; a bad row is skipped.
export function readTimings(files) {
  const out = new Map();
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const seen = new Set();
    for (const line of text.split('\n')) {
      const [step, secs] = line.split('\t');
      const n = Number(secs);
      if (!step || secs === undefined || secs === '' || !Number.isFinite(n) || n < 0 || seen.has(step)) continue;
      seen.add(step);
      if (!out.has(step)) out.set(step, n);
    }
  }
  return out;
}

// plan(steps, timings, n): [{ steps: [...table order], load }] with n shards. load: predicted seconds of everything the shard runs (needs included).
export function plan(steps, timings, n) {
  const idx = new Map(ALL_STEPS.map((s, i) => [s, i]));
  const secs = s => timings.get(s) ?? DEFAULT_SECONDS;
  const needs = new Map();
  for (const s of steps) {
    const r = onlySelection([s]);
    if ('error' in r) throw new Error(`gate-plan: ${s} cannot run alone: ${r.error}`);
    needs.set(s, r.steps);
  }
  const order = [...new Set(steps)].sort((a, b) => secs(b) - secs(a) || (idx.get(a) ?? 1e9) - (idx.get(b) ?? 1e9) || (a < b ? -1 : a > b ? 1 : 0));
  const out = Array.from({ length: n }, () => ({ own: [], runs: new Set(), load: 0 }));
  for (const s of order) {
    let best = -1, bestCost = Infinity, bestAdd = 0;
    out.forEach((sh, i) => {
      const add = needs.get(s).filter(x => !sh.runs.has(x)).reduce((a, x) => a + secs(x), 0);
      if (sh.load + add < bestCost) { best = i; bestCost = sh.load + add; bestAdd = add; }
    });
    const sh = out[best];
    sh.own.push(s);
    needs.get(s).forEach(x => sh.runs.add(x));
    sh.load += bestAdd;
  }
  return out.map(sh => ({ steps: sh.own.sort((a, b) => (idx.get(a) ?? 1e9) - (idx.get(b) ?? 1e9)), load: sh.load }));
}

// ---- merge ---------------------------------------------------------------------------------------------------------------
// The merged output of the shards is the output of one gate: one verdict per step in table order, then SLOWEST and one SUMMARY of the shape test.sh prints.
const VERDICTS = ['SKIP', 'PASS', 'FLAKY', 'KNOWN-FAIL', 'FIXED-KNOWN', 'FAIL']; // the index is the rank: the worst verdict of a step seen in several shards wins
const VERDICT_RE = /^(PASS|FAIL|SKIP|FLAKY|KNOWN-FAIL|FIXED-KNOWN) ([^\s:]+)/;
const SUMMARY_RE = /^SUMMARY \(--only: not a gate\) pass=(\d+) known-fail=(\d+) fixed-known=(\d+) skip=(\d+) flaky=(\d+) fail=(\d+)(?: not-selected=\d+)?$/;
const COUNTER = { PASS: 'pass', 'KNOWN-FAIL': 'known', 'FIXED-KNOWN': 'fixed', SKIP: 'skip', FLAKY: 'flaky', FAIL: 'fail' };

// parseShard(text): what a shard's `./test.sh --only` printed. verdicts: every verdict line in order ({ verdict, step, line, seconds, retries, attached }, the RETRY and
// "  info <step>:" lines of the same step attached); infos: every info line ({ step, line }); summaries: every SUMMARY line.
export function parseShard(text) {
  const verdicts = [], summaries = [], infos = [], retries = [];
  for (const line of text.split('\n')) {
    let m;
    if ((m = VERDICT_RE.exec(line))) verdicts.push({ verdict: m[1], step: m[2], line, seconds: null });
    else if ((m = /^TIME (\S+) ([0-9]+(?:\.[0-9]+)?)$/.exec(line))) { const v = verdicts.findLast(x => x.step === m[1] && x.seconds === null); if (v) v.seconds = Number(m[2]); }
    else if ((m = /^RETRY ([^\s:]+):/.exec(line))) retries.push({ step: m[1], line });
    else if (/^\s*info /.test(line)) infos.push({ step: /^\s*info ([^\s:]+): /.exec(line)?.[1] ?? null, line });
    else if (line.startsWith('SUMMARY')) summaries.push(line);
  }
  for (const v of verdicts) { v.retries = retries.filter(r => r.step === v.step); v.attached = infos.filter(e => e.step === v.step); }
  return { verdicts, infos, summaries };
}

const sh = (script, args, env = {}) => spawnSync('bash', ['-c', script, '_', ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

// stage(roots, boundary, outDir): copy the logs a step before the boundary wrote (table order, as the sequential gate scans them) into outDir/<name>/tmp (mtimes kept)
// so that scripts/test-scans.sh sees what the sequential run saw at that point. A log of a step at or after the boundary is left out; a log named after no step stays.
// A helper log or profile of a step goes with its step: <step>-*.log (fitmanager-build.log, the longest step name that is a prefix), fake-sso-<step>.log and tmp/quit-*/ (the quit-signals rounds).
// The GUI profile's log (tmp/electron-user-data/logs) is shared by many steps and cannot be split by step: it comes whole. That is a superset of what the sequential gate had at that point,
// so it can add a FAIL (a later step's leak in the shared log) but never hide a leak.
function stage(roots, boundary, outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  const idx = new Map(ALL_STEPS.map((s, i) => [s, i]));
  const stepOf = name => {
    if (idx.has(name)) return name;
    if (/^quit-/.test(name)) return 'quit-signals';
    const helper = /^fake-sso-(.+)$/.exec(name);
    if (helper) return stepOf(helper[1]);
    let best = null;
    for (const st of idx.keys()) if (name.startsWith(`${st}-`) && (best === null || st.length > best.length)) best = st;
    return best;
  };
  const late = name => { const st = stepOf(name); return st !== null && idx.get(st) >= idx.get(boundary); };
  const out = [];
  for (const { root: r, name } of roots) {
    const dst = path.join(outDir, name);
    const stamp = path.join(r, 'tmp', '.run-start');
    if (!fs.existsSync(stamp)) continue;
    const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); spawnSync('cp', ['-p', '--', from, to]); }; // cp -p: the mtime to the nanosecond (the scans compare it with the run stamp)
    copy(stamp, path.join(dst, 'tmp', '.run-start'));
    const ls = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
    for (const e of ls(path.join(r, 'tmp', 'test-logs'))) {
      if (!e.isFile() || !e.name.endsWith('.log')) continue;
      if (late(e.name.replace(/(\.try1)?\.log$/, ''))) continue;
      copy(path.join(r, 'tmp', 'test-logs', e.name), path.join(dst, 'tmp', 'test-logs', e.name));
    }
    const prof = [['tmp', 'electron-user-data', 'logs'], ...ls(path.join(r, 'tmp')).filter(e => e.isDirectory() && !late(e.name)).map(e => ['tmp', e.name, 'electron', 'logs'])];
    for (const p of prof) for (const e of ls(path.join(r, ...p))) {
      if (e.isFile() && e.name.startsWith('eve-cyno.log')) copy(path.join(r, ...p, e.name), path.join(dst, ...p, e.name));
    }
    out.push(dst);
  }
  return out;
}

// scanLogs(roots, outDir, fn, boundary, okRc): { rc, out } of a scan function of test-scans.sh over the stage of the roots, or { err } when the scan itself failed
// (bash did not start, the file did not source, rc 127 ...). Only rc 0 is a scan; the tokens scan alone also has rc 3 (nothing to scan). An error is never a clean scan.
function scanLogs(roots, outDir, fn, boundary, okRc = [0]) {
  const st = stage(roots, boundary, outDir);
  const r = sh(`. "$1"; shift; out=$(${fn} "$@"); rc=$?; echo "$rc"; printf '%s' "$out"`, [path.join(here, 'test-scans.sh'), ...st]);
  const [rcText, ...rest] = (r.stdout ?? '').split('\n');
  const rc = /^[0-9]+$/.test(rcText ?? '') ? Number(rcText) : null;
  if (r.error || r.status !== 0) return { err: `scan error (rc ${r.status ?? 'none'})` };
  if (rc === null || !okRc.includes(rc)) return { err: `scan error (rc ${rc ?? 'none'})` };
  return { rc, out: rest.join('\n') };
}

// scanAlone(merged, roots, dir): the log scans once more for the alone run, whose logs the merge never saw: [{ step, text }] of the failures. roots: the shard roots
// and the alone run's (name "alone"), together, because the token scan needs the shards' e2e logs. A check the merge skipped stays skipped.
export function scanAlone(merged, roots, dir) {
  const ran = new Set(parseShard(merged).verdicts.filter(v => v.verdict === 'PASS' || v.verdict === 'FAIL').map(v => v.step));
  const out = [];
  const check = (step, fn, boundary, okRc, what) => {
    if (!ran.has(step)) return;
    const r = scanLogs(roots, path.join(dir, 'scan-alone', fn), fn, boundary, okRc);
    if (r.err) out.push({ step, text: `in the alone run: ${r.err}` });
    else if (r.rc === 3) out.push({ step, text: 'in the alone run: nothing to scan' });
    else if (r.out !== '') out.push({ step, text: `in the alone run (scanned with the shard logs; alone/ is s0 now): ${what} is in: ${r.out}` });
  };
  check('no-fake-tokens', 'scan_fake_tokens', 'no-fake-tokens', [0, 3], 'a fake SSO token or code');
  check('no-names', 'scan_no_names', 'sb-all-kinds', [0], 'a fake pilot name or the home directory');
  return out;
}

// merge(o): o = { shards: [{ name, root, out, rc, owned }], elapsed, checkout, head, dir, xdotool } -> { lines, exit, timings }
export function merge(o) {
  const lines = [];
  const cnt = { pass: 0, known: 0, fixed: 0, skip: 0, flaky: 0, fail: 0 };
  const idx = new Map(ALL_STEPS.map((s, i) => [s, i]));
  const parsed = o.shards.map(s => ({ ...s, ...parseShard(s.out ?? '') }));
  const shardFails = []; // [name, reason]
  for (const s of parsed) {
    const c = { pass: 0, known: 0, fixed: 0, skip: 0, flaky: 0, fail: 0 };
    for (const v of s.verdicts) c[COUNTER[v.verdict]]++;
    const rc = s.rc;
    let why = null;
    if (s.out === null || s.out === undefined) why = 'no output';
    else if (!Number.isInteger(rc)) why = 'no exit code (the shard did not finish)';
    else if (![0, 1, 2].includes(rc)) why = `exit ${rc}${rc === 137 ? ' (killed or capped)' : rc === 130 || rc === 143 ? ' (interrupted)' : ''}`;
    else if (s.summaries.length !== 1) why = `${s.summaries.length ? 'more than one' : 'no'} SUMMARY line`;
    else {
      const m = SUMMARY_RE.exec(s.summaries[0]);
      if (!m) why = `SUMMARY is not the --only shape: ${s.summaries[0].slice(0, 120)}`;
      else {
        const sum = { pass: +m[1], known: +m[2], fixed: +m[3], skip: +m[4], flaky: +m[5], fail: +m[6] };
        const diff = Object.keys(c).filter(k => c[k] !== sum[k]);
        if (diff.length) why = `SUMMARY counters differ from the verdict lines (${diff.map(k => `${k}: summary ${sum[k]}, lines ${c[k]}`).join('; ')})`;
        else if (rc === 0 && (c.fail || c.fixed)) why = 'exit 0 with FAIL or FIXED-KNOWN lines';
        else if (rc === 1 && !c.fail && !c.fixed) why = 'exit 1 without a FAIL or FIXED-KNOWN line';
        else if (rc === 2 && c.pass + c.known + c.fixed + c.fail + c.flaky) why = 'exit 2 although steps ran';
      }
    }
    if (why) shardFails.push([s.name, why]);
  }
  // one verdict per step: the worst, ties to the shard that owns it, then the lowest index
  const best = new Map();
  parsed.forEach((s, si) => {
    for (const v of s.verdicts) {
      const rank = VERDICTS.indexOf(v.verdict);
      const own = s.owned?.includes(v.step) ? 1 : 0;
      const cur = best.get(v.step);
      if (!cur || rank > cur.rank || (rank === cur.rank && own > cur.own)) best.set(v.step, { rank, own, v, s, si });
    }
  });
  const tmpl = (v, s) => {
    // s0 runs again after the quiet run, so a red quiet step points to the copy gate-parallel.sh keeps in red-logs/
    const log = s.name === 'quiet' ? `red-logs/quiet-${v.step}.log` : `${s.name}/tmp/test-logs/${v.step}.log`;
    const m = /^(FAIL|KNOWN-FAIL|FIXED-KNOWN) /.test(v.line) ? ` [log ${log}]` : v.verdict === 'FLAKY' ? ` [${s.name}]` : '';
    return v.line + m;
  };
  const planned = new Map(); // step -> shard that planned it
  for (const s of parsed) for (const x of s.owned ?? []) planned.set(x, s.name);

  // the three whole-run checks over the union of the shard roots, as test.sh runs them (what each saw: steps before it in table order).
  // test.sh (the DISPLAY branch, after the fake-EVE branches) runs each check on its own condition, whatever the verdict of fake-eve:
  //   no-fake-tokens  when the build worked (else SKIP "build failed")      sb-all-kinds  when the build worked and xdotool is installed      no-names  always
  // Only a run without DISPLAY skips the whole GUI group: test.sh prints "SKIP gui: ..." then and none of the three checks runs.
  const verdictOf = x => best.get(x)?.v.verdict;
  const built = ['build-cynod-product', 'build-cynod-test', 'build-host'].every(x => ['PASS', 'FLAKY'].includes(verdictOf(x)));
  const guiRan = ['PASS', 'FLAKY'].includes(verdictOf('fake-eve')); // the last-green stamp (test.sh gui_ran)
  const noDisplay = verdictOf('gui') === 'SKIP';
  const whole = new Map(); // step -> { verdict, text }
  const roots = parsed.map(s => ({ root: s.root, name: s.name }));
  const dir = o.dir ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'evecyno-gate-merge-'));
  const scan = (fn, boundary, okRc) => scanLogs(roots, path.join(dir, 'scan', fn), fn, boundary, okRc);
  const scanned = (r, clean, leak) => r.err ? { verdict: 'FAIL', text: r.err } : r.out === '' ? clean : { verdict: 'FAIL', text: leak(r.out) };
  if (noDisplay) for (const x of WHOLE_RUN) whole.set(x, { verdict: 'SKIP', text: 'the GUI group did not run (no DISPLAY)' });
  else {
    if (!built) whole.set('no-fake-tokens', { verdict: 'SKIP', text: 'build failed' });
    else {
      const r = scan('scan_fake_tokens', 'no-fake-tokens', [0, 3]);
      if (r.err) whole.set('no-fake-tokens', { verdict: 'FAIL', text: r.err });
      else if (r.rc === 3) whole.set('no-fake-tokens', { verdict: 'FAIL', text: "nothing to scan: the e2e profile's log or tmp/test-logs/fake-sso.log is missing or older than this run" });
      else whole.set('no-fake-tokens', scanned(r, { verdict: 'PASS' }, out => `a fake SSO token or code is in: ${out}`));
    }
    if (built && o.xdotool !== false) whole.set('sb-all-kinds', scanned(scan('scan_sb_kinds', 'sb-all-kinds'), { verdict: 'PASS' }, out => `no sandboxed report of: ${out} (the SB_ALL lines are in the shard tmp/test-logs)`));
    else whole.set('sb-all-kinds', { verdict: 'SKIP', text: 'needs the build and xdotool (the multiclient step opens the thumbnail slot)' });
    whole.set('no-names', scanned(scan('scan_no_names', 'sb-all-kinds'), { verdict: 'PASS' }, out => `a fake pilot name or the home directory is in: ${out}`));
  }

  const timings = [];
  const emit = (verdict, step, text, seconds) => {
    lines.push(verdict === 'PASS' ? `PASS ${step}` : `${verdict} ${step}${text ? `: ${text}` : ''}`);
    const t = (seconds ?? 0).toFixed(3);
    lines.push(`TIME ${step} ${t}`);
    timings.push([step, t, verdict]);
    cnt[COUNTER[verdict]]++;
  };
  const expected = new Set(gateSteps());
  const order = [...new Set([...ALL_STEPS, ...best.keys()])];
  for (const step of order) {
    if (PERF_STEPS.includes(step) && !best.has(step)) { lines.push(perfLine(step)); continue; }
    if (WHOLE_RUN.includes(step)) {
      const w = whole.get(step);
      if (w) emit(w.verdict, step, w.text, 0);
      continue;
    }
    const b = best.get(step);
    if (b) {
      const attached = b.v.attached.map(e => e.line);
      lines.push(...b.v.retries.map(r => r.line), ...attached);
      lines.push(tmpl(b.v, b.s));
      const t = (b.v.seconds ?? 0).toFixed(3);
      lines.push(`TIME ${step} ${t}`);
      timings.push([step, t, b.v.verdict]);
      cnt[COUNTER[b.v.verdict]]++;
    } else if (expected.has(step)) {
      emit('FAIL', step, `no verdict from any shard${planned.has(step) ? ` (planned in ${planned.get(step)})` : ''}`, 0);
    }
  }
  for (const [name, why] of shardFails) { lines.push(`FAIL parallel-shard-${name.replace(/^s/, '')}: ${why}`); cnt.fail++; }
  // the info lines that belong to no printed verdict (cap, network, ...), once, with their shard
  const seenInfo = new Set();
  for (const s of parsed) for (const e of s.infos) {
    const bound = e.step && best.has(e.step);
    if (bound) continue;
    const text = `${e.line} (${s.name})`;
    if (!seenInfo.has(text)) { seenInfo.add(text); lines.push(text); }
  }
  const sorted = [...timings].sort((a, b) => Number(b[1]) - Number(a[1]));
  lines.push(`SLOWEST (total wall time ${Math.round(o.elapsed ?? 0)} s)`);
  for (const [step, t, v] of sorted.slice(0, 10)) lines.push(`  ${Number(t).toFixed(1).padStart(9)} s  ${step.padEnd(34)} ${v}`);
  const nPerf = PERF_STEPS.length;
  const flaky = [...best.values()].filter(b => b.v.verdict === 'FLAKY').map(b => ({ step: b.v.step, error: flakyError(b.v.line), how: RETRY_HOW }));
  lines.push(...flaky.map(flakyLine));
  lines.push(`SUMMARY pass=${cnt.pass} known-fail=${cnt.known} fixed-known=${cnt.fixed} skip=${cnt.skip} flaky=${cnt.flaky} fail=${cnt.fail} perf-tier=${nPerf}`);
  let exit;
  if (cnt.pass + cnt.known + cnt.fixed + cnt.fail + cnt.flaky === 0 && cnt.skip + nPerf > 0) exit = 2;
  else exit = cnt.fail === 0 && cnt.fixed === 0 ? 0 : 1;
  const green = cnt.fail === 0 && cnt.fixed === 0 && cnt.pass + cnt.flaky > 0 && guiRan;
  return { lines, exit, timings, green, cnt, flaky };
}

// perfLines(): the seven SKIP lines of the perf tier, as the sequential gate prints them (placed in table order by merge()).
export const perfLine = step => `SKIP ${step}: the --perf tier (./test.sh --perf runs it)`;

// ---- the red steps once more, alone ------------------------------------------------------------------------------------
// Under the load of N shards a random few steps with time limits go red and pass when run alone, so gate-parallel.sh runs them once more, together, in s0.
export const MAX_RERUN = 5; // more red steps than this are not load flakes: the merge result stands
const GATE_SUMMARY_RE = /^SUMMARY pass=(\d+) known-fail=(\d+) fixed-known=(\d+) skip=(\d+) flaky=(\d+) fail=(\d+)( perf-tier=\d+)?$/;
// failLine(line): { reason, shard } of a merged FAIL line; shard is null when the line names no log.
const failLine = line => {
  const m = /^FAIL [^\s:]+(?::\s*(.*?))?(?: \[log (?:(s\d+)\/|red-logs\/(quiet)-)[^\]]*\])?$/.exec(line);
  return { reason: m?.[1] ?? '', shard: m?.[2] ?? m?.[3] ?? null };
};

// A FLAKY step is never a plain pass: the summary block names it with its first error, and each case is one line of the history file.
const flakyError = line => (/failed once \((.*)\), passed on the retry/.exec(line)?.[1] ?? line.replace(/^\S+ [^\s:]+(?::\s*)?/, '')).split(' | ')[0];
const flakyLine = f => `  flaky ${f.step}: ${f.error} (${f.how})`;
const RETRY_HOW = 'green on the retry of test.sh';

// flakyLogPath(env): the history file, outside every worktree.
export function flakyLogPath(env = process.env) {
  return env.EVECYNO_GATE_FLAKY_LOG || path.join(env.XDG_STATE_HOME || path.join(env.HOME ?? '', '.local', 'state'), 'eve-cyno', 'gate-flaky.tsv');
}

// redSteps(merged): [{ step, shard }] the steps of the merged FAIL lines to run again (`--only` can name them, and they did not already run alone: QUIET_STEPS);
// [] when there are none or more than MAX_RERUN red steps, the quiet ones included.
export function redSteps(merged) {
  const gate = new Set(gateSteps());
  const out = new Map();
  for (const v of parseShard(merged).verdicts) {
    if (v.verdict === 'FAIL' && gate.has(v.step) && !ONLY_REFUSED[v.step]) out.set(v.step, { step: v.step, shard: failLine(v.line).shard });
  }
  return out.size > MAX_RERUN ? [] : [...out.values()].filter(x => !QUIET_STEPS.includes(x.step));
}

// the SKIP lines of test.sh that a failed prerequisite step causes (a build step that FAILed, then passed alone): such a step was not tested. An inline plugin build that fails is a FAIL of its own step, never a SKIP.
const PREREQ_SKIP_RE = /^SKIP [^\s:]+: (?:build failed|build or dist-linux failed|.*-build failed or did not run|electron binary missing)/;

// afterAlone(merged, alone, rc, logs, leaks): the lines and exit code after the alone run. merged: the merge output; alone: what the run printed (null: nothing); rc: its exit code;
// logs: { "<shard>:<step>": copied log }; leaks: scanAlone(). -> { lines, exit, cases, green } (green: record last-green, the condition of merge()).
export function afterAlone(merged, alone, rc, logs = {}, leaks = []) {
  const m = parseShard(merged);
  const a = parseShard(alone ?? '');
  const sum = GATE_SUMMARY_RE.exec(m.summaries.at(-1) ?? '');
  const cnt = sum ? sum.slice(1, 7).map(Number) : [0, 0, 0, 0, 0, 0];
  const lines = [], final = new Map(m.verdicts.map(v => [v.step, v.verdict]));
  const flakies = m.verdicts.filter(v => v.verdict === 'FLAKY').map(v => ({ step: v.step, error: flakyError(v.line), how: RETRY_HOW }));
  const cases = []; // { step, error, result: 'green' | 'red' } of every rerun step
  for (const { step, shard } of redSteps(merged)) {
    const first = failLine(m.verdicts.find(v => v.step === step && v.verdict === 'FAIL').line).reason.split(' | ')[0];
    const got = a.verdicts.findLast(v => v.step === step);
    if (got?.verdict === 'PASS') {
      const log = logs[`${shard}:${step}`];
      lines.push(`FLAKY ${step}: red beside the other shards (${first}), green alone${log ? ` [log ${log}]` : ''}`);
      final.set(step, 'FLAKY');
      cnt[4]++; cnt[5]--;
      flakies.push({ step, error: first, how: 'green alone' });
      cases.push({ step, error: first, result: 'green' });
    } else {
      const why = !got ? 'no verdict' : got.verdict === 'FAIL' ? failLine(got.line).reason : `${got.verdict}: ${got.line.replace(/^[^:]*(?::\s*)?/, '')}`;
      lines.push(`FAIL ${step}: red again alone: ${why}`);
      cases.push({ step, error: first, result: 'red' });
    }
  }
  for (const { step, text } of leaks) {
    lines.push(`FAIL ${step}: ${text}`);
    if (final.get(step) === 'PASS') { final.set(step, 'FAIL'); cnt[0]--; cnt[5]++; }
  }
  // a step skipped behind a red build never ran, whatever the build does alone
  const untested = m.verdicts.filter(v => PREREQ_SKIP_RE.test(v.line)).length;
  if (untested) lines.push(`info alone: ${untested} steps were skipped because a build failed (or an install it needs) in the shards or in the quiet run: not tested, run the gate again`);
  const finished = a.summaries.length === 1 && SUMMARY_RE.test(a.summaries[0]);
  if (!finished) lines.push('info alone: the run did not finish with a SUMMARY');
  else if (rc !== 0) lines.push(`info alone: the run exited ${rc}`);
  const [pass, known, fixed, skip, flaky, fail] = cnt;
  lines.push(...flakies.map(flakyLine));
  lines.push(`SUMMARY pass=${pass} known-fail=${known} fixed-known=${fixed} skip=${skip} flaky=${flaky} fail=${fail}${sum?.[7] ?? ''}`);
  const exit = sum && finished && rc === 0 && fail === 0 && fixed === 0 && !untested ? 0 : 1;
  return { lines, exit, cases, green: exit === 0 && pass + flaky > 0 && ['PASS', 'FLAKY'].includes(final.get('fake-eve')) };
}

// compareLogs(a, b): the steps whose verdicts differ ({ step, a, b }); npm-ci apart only when both logs PASS or SKIP it (PASS vs FAIL is a diff); the steps without a verdict in the shards (NO_VERDICT) are not compared.
export function compareLogs(a, b) {
  const verdicts = text => { const m = new Map(); for (const line of text.split('\n')) { const x = VERDICT_RE.exec(line); if (x) m.set(x[2], x[1]); } return m; };
  const A = verdicts(a), B = verdicts(b);
  const diff = [], apart = [];
  let equal = 0;
  for (const step of [...new Set([...ALL_STEPS, ...A.keys(), ...B.keys()])]) {
    if (NO_VERDICT.includes(step)) continue; // the shards never select it: the sequential gate may print a SKIP for it, no shard prints anything
    if (!A.has(step) && !B.has(step)) continue;
    if (A.get(step) === B.get(step)) { equal++; continue; }
    (step === 'npm-ci' && ['PASS', 'SKIP'].includes(A.get(step)) && ['PASS', 'SKIP'].includes(B.get(step)) ? apart : diff).push({ step, a: A.get(step) ?? '-', b: B.get(step) ?? '-' });
  }
  return { diff, apart, equal };
}

// ---- CLI ----------------------------------------------------------------------------------------------------------------
// recordGreen(checkout, head): tmp/test-cache/last-green of the checkout (the default base of test.sh --changed), as test.sh writes it after a green full run.
function recordGreen(checkout, head) {
  if (!checkout || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(head ?? '')) return;
  const f = path.join(checkout, 'tmp', 'test-cache', 'last-green');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, `${head}\n`);
  fs.renameSync(`${f}.tmp`, f);
  process.stdout.write(`  info last-green: ${head.slice(0, 12)} recorded (the default base of --changed)\n`);
}

// logFlaky(head, cases): one line per case (UTC time, head, step, first error, rerun result). Only a run that names its head is a real one.
function logFlaky(head, cases) {
  if (!head || !cases.length) return;
  const f = flakyLogPath();
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, cases.map(c => `${[now, head, c.step, c.error, c.result].map(x => String(x).replace(/[\t\r\n]+/g, ' ')).join('\t')}\n`).join(''));
  } catch (e) { console.error(`gate-plan: cannot write ${f}: ${e.code}`); }
}

const die = msg => { console.error(`gate-plan: ${msg}`); process.exit(2); };

// opts(args, spec): spec maps a flag to { many }. Returns { flag: value | [values] }; anything else is a usage error.
function opts(args, spec) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const f = args[i];
    if (!(f in spec)) die(`unknown argument '${f}'`);
    if (i + 1 >= args.length) die(`${f} needs a value`);
    const v = args[++i];
    if (spec[f].many) (out[f] ??= []).push(v); else out[f] = v;
  }
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'shards') {
    const o = opts(rest, { '--nproc': {}, '--mem-kb': {}, '-j': {} });
    let n;
    if (o['-j'] !== undefined) {
      const j = parseJobs(o['-j']);
      if (j.error) die(j.error);
      if (j.note) console.error(`gate-plan: ${j.note}`);
      n = j.n;
    } else {
      const nproc = Number(o['--nproc']), memKb = Number(o['--mem-kb'] ?? 0);
      if (!Number.isInteger(nproc) || nproc < 1 || !Number.isInteger(memKb) || memKb < 0) die('shards needs --nproc <n> (a whole number from 1) and optionally --mem-kb <MemTotal>, or -j <n>');
      n = shards(nproc, memKb);
    }
    process.stdout.write(`${n}\n`);
    return;
  }
  if (cmd === 'quiet') {
    process.stdout.write(`${QUIET_STEPS.join(',')}\n`);
    return;
  }
  if (cmd === 'plan') {
    const o = opts(rest, { '--shards': {}, '--timings': { many: true } });
    const j = parseJobs(o['--shards']);
    if (j.error) die(j.error.replace(/^-j/, '--shards'));
    if (j.note) console.error(`gate-plan: ${j.note.replace(/^-j/, '--shards')}`);
    const timings = readTimings([...(o['--timings'] ?? []), path.join(here, 'gate-timings.tsv')]);
    const p = plan(gateSteps().filter(s => !QUIET_STEPS.includes(s)), timings, j.n);
    process.stdout.write(p.map((sh, i) => `s${i}\t${Math.round(sh.load)}\t${sh.steps.join(',')}\n`).join(''));
    return;
  }
  if (cmd === 'merge') {
    const o = opts(rest, { '--dir': {}, '--roots': {}, '--s0-before': {}, '--checkout': {}, '--head': {}, '--elapsed': {} });
    if (!o['--dir'] || !o['--roots']) die('merge needs --dir <last> and --roots <shards dir>');
    const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
    const planText = read(path.join(o['--dir'], 'plan.tsv'));
    if (planText === null) die(`merge: ${o['--dir']}/plan.tsv is missing`);
    const shardsIn = planText.split('\n').filter(Boolean).map(l => { const [name, , list] = l.split('\t'); return { name, owned: (list ?? '').split(',').filter(Boolean) }; });
    // --s0-before: the quiet run used s0 after its shard. s0's own logs are the snapshot of them, and the quiet run is one more shard with the worktree as it is now.
    if (o['--s0-before']) shardsIn.push({ name: 'quiet', owned: QUIET_STEPS });
    const rootOf = name => name === 'quiet' ? path.join(o['--roots'], 's0') : name === 's0' && o['--s0-before'] ? o['--s0-before'] : path.join(o['--roots'], name);
    const shardsOut = shardsIn.map(sh => {
      const rcText = read(path.join(o['--dir'], `${sh.name}.rc`));
      return { ...sh, root: rootOf(sh.name), out: read(path.join(o['--dir'], `${sh.name}.out`)), rc: rcText === null || !/^[0-9]+\s*$/.test(rcText) ? null : Number(rcText) };
    });
    const r = merge({ shards: shardsOut, elapsed: Number(o['--elapsed'] ?? 0), dir: o['--dir'], xdotool: process.env.EVECYNO_GATE_SELFTEST === '1' && process.env.EVECYNO_GATE_ASSUME_XDOTOOL === '0' ? false : process.env.EVECYNO_GATE_SELFTEST === '1' && process.env.EVECYNO_GATE_ASSUME_XDOTOOL === '1' || spawnSync('bash', ['-c', 'command -v xdotool'], { stdio: 'ignore' }).status === 0 });
    fs.writeFileSync(path.join(o['--dir'], 'timings.tsv'), r.timings.map(t => t.join('\t') + '\n').join(''));
    r.lines.forEach(l => process.stdout.write(`${l}\n`));
    logFlaky(o['--head'], r.flaky.map(x => ({ ...x, result: 'green-retry' })));
    if (r.green) recordGreen(o['--checkout'], o['--head']);
    process.exitCode = r.exit;
    return;
  }
  if (cmd === 'red' || cmd === 'after-alone') {
    const o = opts(rest, { '--dir': {}, '--roots': {}, '--s0-before': {}, '--checkout': {}, '--head': {} });
    if (!o['--dir']) die(`${cmd} needs --dir <last>`);
    const read = f => { try { return fs.readFileSync(path.join(o['--dir'], f), 'utf8'); } catch { return null; } };
    const merged = read('merged.out');
    if (merged === null) die(`${cmd}: ${o['--dir']}/merged.out is missing`);
    if (cmd === 'red') { // one "<shard>TAB<step>" line each, shard "-" when the FAIL line names no log
      process.stdout.write(redSteps(merged).map(x => `${x.shard ?? '-'}\t${x.step}\n`).join(''));
      return;
    }
    // without the roots the alone run would go unscanned
    if (!o['--roots'] || !o['--s0-before']) die('after-alone needs --roots <shards dir> and --s0-before <dir>');
    const names = (read('plan.tsv') ?? '').split('\n').filter(Boolean).map(l => l.split('\t')[0]);
    if (!names.length) die(`after-alone: ${o['--dir']}/plan.tsv is missing`);
    const roots = [...names.map(name => ({ name, root: name === 's0' ? o['--s0-before'] : path.join(o['--roots'], name) })), { name: 'alone', root: path.join(o['--roots'], 's0') }];
    const logs = {};
    for (const { step, shard } of redSteps(merged)) {
      const f = path.join(o['--dir'], 'red-logs', `${shard}-${step}.log`);
      if (fs.existsSync(f)) logs[`${shard}:${step}`] = f;
    }
    const rc = read('alone.rc');
    const r = afterAlone(merged, read('alone.out'), rc !== null && /^[0-9]+\s*$/.test(rc) ? Number(rc) : null, logs, scanAlone(merged, roots, o['--dir']));
    r.lines.forEach(l => process.stdout.write(`${l}\n`));
    logFlaky(o['--head'], r.cases);
    if (r.green) recordGreen(o['--checkout'], o['--head']);
    process.exitCode = r.exit;
    return;
  }
  if (cmd === 'compare') {
    if (rest.length !== 2) die('usage: compare <a.log> <b.log>');
    const [a, b] = rest.map(f => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { die(`cannot read ${f}: ${e.code}`); } });
    const r = compareLogs(a, b);
    for (const d of r.diff) console.log(`DIFF ${d.step}: ${d.a} -> ${d.b}`);
    for (const d of r.apart) console.log(`apart ${d.step}: ${d.a} -> ${d.b} (depends on the node_modules stamp; not a difference)`);
    console.log(`COMPARE equal=${r.equal} differ=${r.diff.length} apart=${r.apart.length}`);
    process.exitCode = r.diff.length ? 1 : 0;
    return;
  }
  die(`usage: node scripts/gate-plan.mjs shards --nproc <n> [--mem-kb <n>] [-j <n>] | plan --shards <n> [--timings <file>]... | quiet | merge ... | red --dir <last> | after-alone --dir <last> ... | compare <a.log> <b.log>`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
