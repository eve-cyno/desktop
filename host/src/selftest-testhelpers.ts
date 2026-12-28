// Node-only self-test of the test modes' shared logic: node dist/selftest-testhelpers.js
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { classifyAllowedHost, crashRenderer, frameBudgetMetric, gpuStatusSettled, HIGH_DPR_MOTION_BUDGET_MS, motionFrameBudgetMs, motionWithinBudget, runLogLines } from './testmode-helpers';
import { holdsToken } from './testmode-privacy';
import { FakeCynod } from './hostapi/fakecynod';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { trySymlink, SYMLINK_SKIP_REASON } from './symlinktest';
import { seedEarlierGrant } from './testmode-industry-seed';
import type { ManifestV1 } from './manifest';
import { selftest } from './selfcheck';

// A fake web contents: `deliver` says whether forcefullyCrashRenderer emits the event itself; a kill emits it when `killWorks`.
function fake(deliver: boolean, killWorks = true) {
  const wc = new EventEmitter() as EventEmitter & { forcefullyCrashRenderer(): void; getOSProcessId(): number; killed: number[] };
  wc.killed = [];
  wc.getOSProcessId = () => 4242;
  wc.forcefullyCrashRenderer = () => { if (deliver) setTimeout(() => wc.emit('render-process-gone', {}, { reason: 'crashed' }), 5); };
  const kill = (pid: number) => { wc.killed.push(pid); if (killWorks) setTimeout(() => wc.emit('render-process-gone', {}, { reason: 'killed' }), 5); };
  return { wc, as: wc as unknown as WebContents, kill };
}

async function main() {
  const t = selftest('testhelpers');
  const check = t.check;
  // FC-esi-cache: the fake sidecar answers esi.forget and esi.keepPartitions like cynod (true), and a scripted handler still overrides them
  {
    const fc = new FakeCynod();
    const ok = await fc.call('esi.forget', { pluginId: 'acme.demo' }) === true && await fc.call('esi.keepPartitions', { pluginIds: [] }) === true;
    fc.handlers['esi.forget'] = () => { throw Object.assign(new Error('x'), { code: 'sidecar_down' }); };
    const code = await fc.call('esi.forget', { pluginId: 'acme.demo' }).then(() => 'none', (e: { code?: string }) => e.code);
    check('FC-esi-cache: esi.forget and esi.keepPartitions answer true; a handler still makes them fail', ok && code === 'sidecar_down', `${ok} ${code}`);
  }
  // AH-skip-when-offline / AH-fail-when-online
  const offline = classifyAllowedHost('down', 'FAILED: Failed to fetch');
  check('AH-skip-when-offline', offline.kind === 'skip' && offline.line === 'SKIP allowedHost (network down)', JSON.stringify(offline));
  check('AH-skip-when-offline-missing-report', classifyAllowedHost('down', undefined).kind === 'skip');
  check('AH-fail-when-online', classifyAllowedHost('up', 'FAILED: TimeoutError').kind === 'fail' && classifyAllowedHost(undefined, 'FAILED: x').kind === 'fail' && classifyAllowedHost('up', undefined).kind === 'fail');
  check('AH-ok-passes', classifyAllowedHost('up', 'ok: status 200').kind === 'ok' && classifyAllowedHost('down', 'ok: status 200').kind === 'ok');

  // CR-fallback
  const a = fake(true);
  check('CR-event', await crashRenderer(a.as, 1000, { graceMs: 200, kill: a.kill }) === 'event' && a.wc.killed.length === 0);
  const b = fake(false);
  check('CR-fallback', await crashRenderer(b.as, 1000, { graceMs: 100, kill: b.kill }) === 'killed' && b.wc.killed.join() === '4242');
  const c = fake(false, false);
  const err = await crashRenderer(c.as, 400, { graceMs: 100, kill: c.kill }).then(() => '', (e: Error) => e.message);
  check('CR-never-delivered-rejects', /no render-process-gone within 400 ms/.test(err) && c.wc.killed.length === 1, err);
  check('CR-listener-removed', a.wc.listenerCount('render-process-gone') === 0 && c.wc.listenerCount('render-process-gone') === 0);
  const d = fake(false);
  const gone = await crashRenderer(d.as, 1000, { graceMs: 50, kill: () => { throw Object.assign(new Error('x'), { code: 'ESRCH' }); } }).then(() => '', (e: Error) => e.message);
  check('CR-kill-failure-is-not-fatal', /no render-process-gone/.test(gone), gone);

  // SL-*: the one shared EPERM symlink helper (io seam: platform and symlinkSync are injected)
  {
    const errOf = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
    const capture = (fn: () => boolean) => {
      const lines: string[] = []; const orig = console.log; console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
      let r: boolean | string; try { r = fn(); } catch (e) { r = 'threw:' + (e as { code?: string }).code; } finally { console.log = orig; }
      return { r, lines };
    };
    const okRun = capture(() => trySymlink('t', 'l', 'SL-x', undefined, { platform: 'linux', symlinkSync: (() => undefined) as unknown as typeof fs.symlinkSync }));
    check('SL-ok', okRun.r === true && okRun.lines.length === 0, JSON.stringify(okRun));
    const winRun = capture(() => trySymlink('t', 'l', 'SL-x link', 'file', { platform: 'win32', symlinkSync: errOf('EPERM') as unknown as typeof fs.symlinkSync }));
    check('SL-win-eperm-skips', winRun.r === false && winRun.lines.length === 1 && winRun.lines[0] === 'SKIP SL-x link: symlinks need Developer Mode or an elevated session on Windows' && SYMLINK_SKIP_REASON === 'symlinks need Developer Mode or an elevated session on Windows', JSON.stringify(winRun));
    const linRun = capture(() => trySymlink('t', 'l', 'SL-x', 'file', { platform: 'linux', symlinkSync: errOf('EPERM') as unknown as typeof fs.symlinkSync }));
    check('SL-linux-eperm-throws', linRun.r === 'threw:EPERM' && linRun.lines.length === 0, JSON.stringify(linRun));
    const accRun = capture(() => trySymlink('t', 'l', 'SL-x', 'file', { platform: 'win32', symlinkSync: errOf('EACCES') as unknown as typeof fs.symlinkSync }));
    check('SL-win-eacces-throws', accRun.r === 'threw:EACCES' && accRun.lines.length === 0, JSON.stringify(accRun));
    const seen: unknown[] = [];
    for (const t of ['dir', 'file', 'junction', undefined] as const) {
      trySymlink('t', 'l', 'SL-x', t, { platform: 'linux', symlinkSync: ((_a: unknown, _b: unknown, ty: unknown) => { seen.push(ty); }) as unknown as typeof fs.symlinkSync });
    }
    check('SL-type-passed', seen.join() === 'dir,file,junction,', seen.join());

    // SL-one-helper: no selftest or test mode makes a link and handles EPERM itself; selftest-uninstall.ts is allowed (it falls back to a
    // junction and fails, never skips, on purpose)
    const ALLOW = new Set(['selftest-uninstall.ts', 'selftest-testhelpers.ts']); // testhelpers: it holds this scan's own sample snippets
    const offenders = (name: string, src: string): string[] => {
      if (ALLOW.has(name)) return [];
      const hits: string[] = [];
      for (let i = src.indexOf('symlinkSync('); i >= 0; i = src.indexOf('symlinkSync(', i + 1)) {
        const w = src.slice(i, i + 400);
        if ((/catch/.test(w) && /'EPERM'/.test(w)) || /SKIP/.test(w)) { hits.push(name); break; }
      }
      return hits;
    };
    const dir = __dirname.endsWith(path.join('host', 'dist')) ? path.join(__dirname, '..', 'src') : __dirname;
    const files = fs.readdirSync(dir).filter(f => /^selftest-.*\.ts$/.test(f) || f === 'testmodes.ts').sort();
    const bad = files.flatMap(f => offenders(f, fs.readFileSync(path.join(dir, f), 'utf8')));
    const scanned = files.length >= 20;
    const mutated = offenders('x.ts', "fs.symlinkSync(a, b); } catch (e) { if (e.code === 'EPERM') return false; }").length === 1
      && offenders('x.ts', "fs.symlinkSync(a, b); console.log('SKIP x')").length === 1
      && offenders('selftest-uninstall.ts', "fs.symlinkSync(a, b); } catch (e) { if (e.code !== 'EPERM') throw e; }").length === 0
      && offenders('x.ts', "fs.symlinkSync(a, b);").length === 0;
    check('SL-one-helper-self-check', mutated && scanned, `${files.length} files`);
    check('SL-one-helper', bad.length === 0, bad.length ? `own EPERM handling in: ${bad.join(' ')}` : `${files.length} files scanned`);
  }

  // RL-run-log-lines: only this run's lines of eve-cyno.log, .1 and .2 (older steps of the same profile are dropped)
  {
    const ts = (ms: number) => new Date(Date.UTC(2026, 10, 6, 12, 0, 0, 0) + ms).toISOString();
    const start = ts(0);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runlog-'));
    fs.writeFileSync(path.join(dir, 'eve-cyno.log.2'), `${ts(-5000)} old2 http://127.0.0.1:1\n${ts(10)} new2\n`);
    fs.writeFileSync(path.join(dir, 'eve-cyno.log.1'), `${ts(-1000)} old1 http://127.0.0.1:2\n${ts(20)} new1\n`);
    fs.writeFileSync(path.join(dir, 'eve-cyno.log'), `${ts(-1)} old0\n${ts(0)} equal\n${ts(30)} later\nno timestamp http://127.0.0.1:3\n`);
    const got = runLogLines(dir, start).split('\n').filter(Boolean);
    const words = got.map(l => l.slice(25));
    check('RL-drops-before-start', !words.some(w => w.startsWith('old')), words.join(','));
    check('RL-keeps-equal-and-later', words.includes('equal') && words.includes('later'), words.join(','));
    check('RL-includes-rotated-files', words.includes('new1') && words.includes('new2'), words.join(','));
    check('RL-drops-line-without-timestamp', !got.some(l => l.includes('no timestamp')), `${got.length} lines`);
    check('RL-missing-dir-is-empty', runLogLines(path.join(dir, 'nope'), start) === '' && runLogLines(dir, ts(99999)) === '', '');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // holdsToken: a number of fewer than 5 digits is a whole token inside a random UUID, so such a needle names its JSON key
  {
    const uuid = Buffer.from('{"id":"951e8078-1131-44ec-9a3b-0242ac120002"}');
    check('LK-short-plain-needle-hits-uuid-slice', holdsToken(uuid, 1131), 'the plain form is the false positive this guards against');
    check('LK-uuid-slice-not-a-json-value', !holdsToken(uuid, 1131, 'skillpoints_in_skill'), '');
    check('LK-json-value-hits', holdsToken(Buffer.from('{"skillpoints_in_skill":1131,"x":1}'), 1131, 'skillpoints_in_skill'), '');
    check('LK-json-value-hits-with-whitespace', holdsToken(Buffer.from('{"skillpoints_in_skill" :  1131}'), 1131, 'skillpoints_in_skill'), '');
    check('LK-json-value-hits-utf16', holdsToken(Buffer.from('{"skillpoints_in_skill":1131}', 'utf16le'), 1131, 'skillpoints_in_skill'), '');
    check('LK-json-value-whole-token', !holdsToken(Buffer.from('{"skillpoints_in_skill":11310}'), 1131, 'skillpoints_in_skill'), '');
    check('LK-json-value-other-key-misses', !holdsToken(Buffer.from('{"level":1131}'), 1131, 'skillpoints_in_skill'), '');
    check('LK-long-plain-needle-still-hits', holdsToken(Buffer.from('[27105,10208]'), 27105), '');
  }

  // FB-metric: which data-frame figure MPL-frame-budget judges against the 16 ms budget (never a doubled cap)
  {
    const cases: Array<[string, string | undefined, 'work' | 'frames' | null]> = [['FB-metric-enabled', 'enabled', 'work'], ['FB-metric-enabled_on', 'enabled_on', 'work'], ['FB-metric-enabled_readback', 'enabled_readback', 'work'],
      ['FB-metric-disabled_software', 'disabled_software', 'frames'], ['FB-metric-disabled_off', 'disabled_off', 'frames'], ['FB-metric-unavailable_software', 'unavailable_software', 'frames'],
      ['FB-metric-undefined', undefined, null], ['FB-metric-empty', '', null], ['FB-metric-unknown-word', 'degraded', null]];
    for (const [name, st, want] of cases) check(name, frameBudgetMetric(st) === want, String(frameBudgetMetric(st)));
  }
  // FB-settled: the GPU status is read only after a gpu-info-update AND a GPU process in the metrics
  {
    const cases: Array<[string, boolean, number, boolean]> = [['FB-settled-none', false, 0, false], ['FB-settled-update-only', true, 0, false], ['FB-settled-both', true, 1, true], ['FB-settled-process-only', false, 1, false]];
    for (const [name, saw, n, want] of cases) check(name, gpuStatusSettled(saw, n) === want, String(gpuStatusSettled(saw, n)));
  }
  // FB-motion: the budget of MPL-frame-budget's motion kinds (ease, cross-fade, layer fade): 16 ms up to a page dpr of 2.5, the measured 20 ms above it (map-plugin-dpr3-text150)
  {
    check('FB-motion-budget-pinned', HIGH_DPR_MOTION_BUDGET_MS === 20, `${HIGH_DPR_MOTION_BUDGET_MS}: a change of this number needs new measurements in its comment`);
    const budgets: Array<[string, number, number]> = [['FB-motion-dpr1', 1, 16], ['FB-motion-dpr2', 2, 16], ['FB-motion-dpr2.5', 2.5, 16], ['FB-motion-dpr3', 3, 20], ['FB-motion-dpr3.6', 3.6, 20], ['FB-motion-dpr-nan', NaN, 16]];
    for (const [name, dpr, want] of budgets) check(name, motionFrameBudgetMs(16, dpr, 'work') === want, String(motionFrameBudgetMs(16, dpr, 'work')));
    check('FB-motion-larger-base-kept', motionFrameBudgetMs(24, 3, 'work') === 24, String(motionFrameBudgetMs(24, 3, 'work')));
    // The negative control: a failing sample seen earlier (16.3 ms at dpr 3) is within, a p95 past 20 ms at dpr 3 still fails, and dpr 2 keeps 16 ms.
    const verdicts: Array<[string, number, number, boolean]> = [['FB-motion-dpr3-coordinator-sample', 16.3, 3, true], ['FB-motion-dpr3-at-budget', 20, 3, true], ['FB-motion-dpr3-over', 20.1, 3, false],
      ['FB-motion-dpr2-16.3-fails', 16.3, 2, false], ['FB-motion-dpr2-at-budget', 16, 2, true], ['FB-motion-nan-p95-fails', NaN, 3, false]];
    for (const [name, p95, dpr, want] of verdicts) check(name, motionWithinBudget(p95, 16, dpr, 'work') === want, String(motionWithinBudget(p95, 16, dpr, 'work')));
    // The raise is for the hardware-canvas metric `work` only: on a software canvas (`frames`) there is no GPU snapshot readback, the figure is real raster cost, so the budget stays 16 at every dpr.
    const byMetric: Array<[string, number, number, 'work' | 'frames', boolean]> = [['FB-motion-dpr3-frames-16.3-fails', 16.3, 3, 'frames', false], ['FB-motion-dpr3-work-16.3-passes', 16.3, 3, 'work', true],
      ['FB-motion-dpr3-work-20.1-fails', 20.1, 3, 'work', false], ['FB-motion-dpr3-frames-16-passes', 16, 3, 'frames', true], ['FB-motion-dpr3.6-frames-17-fails', 17, 3.6, 'frames', false]];
    for (const [name, p95, dpr, metric, want] of byMetric) check(name, motionWithinBudget(p95, 16, dpr, metric) === want, String(motionWithinBudget(p95, 16, dpr, metric)));
    check('FB-motion-dpr3-frames-budget-16', motionFrameBudgetMs(16, 3, 'frames') === 16, String(motionFrameBudgetMs(16, 3, 'frames')));
  }

  // IC-seed (industry-consent-shots): the earlier grant record is written only into the profile the app uses. A given profile that profileFor
  // refused (the app runs on its default) aborts the mode before any write, in either folder. Only mktemp dirs here.
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-seed-'));
    const given = path.join(root, 'given'), used = path.join(root, 'used');
    fs.mkdirSync(given); fs.mkdirSync(used);
    const m = { id: 'dev.evecyno.industry', name: 'Industry', version: '0.1.0', engines: { 'eve-cyno-api': '^1.0.0' }, main: 'index.html', activationEvents: ['onStartup'],
      permissions: { storage: { quotaMB: 5 } }, contributes: {} } as unknown as ManifestV1;
    const list = (d: string): string[] => fs.readdirSync(d, { recursive: true }).map(String);
    const refused = await seedEarlierGrant(given, used, m);
    check('IC-seed-refused-writes-nothing: a refused test profile aborts with nothing written in either folder',
      !refused.ok && list(given).length === 0 && list(used).length === 0, JSON.stringify({ refused, given: list(given), used: list(used) }));
    const ok = await seedEarlierGrant(used, used, m);
    check('IC-seed-accepted-writes-used: the accepted profile gets grants.json with the record', ok.ok && ok.file === path.join(used, 'grants.json') && fs.existsSync(ok.file) && ok.record.pluginId === m.id && list(given).length === 0,
      JSON.stringify({ ok: ok.ok, used: list(used) }));
    const other = path.join(root, 'default'); fs.mkdirSync(other);
    const unset = await seedEarlierGrant(undefined, other, m);
    check('IC-seed-unset-writes-default: with no variable the record goes into the profile the app uses', unset.ok && fs.existsSync(path.join(other, 'grants.json')), JSON.stringify(unset.ok));
    fs.rmSync(root, { recursive: true, force: true });
  }

  // SE-*: the end marker helper (selfcheck.ts), each case in a child process of its own because it works through the exit code
  {
    const child = (body: string) => {
      const src = `const t = require(${JSON.stringify(path.join(__dirname, 'selfcheck.js'))}).selftest('x'); ${body}`;
      const r = spawnSync(process.execPath, ['-e', src], { encoding: 'utf8', timeout: 20000 });
      return { rc: r.status, lines: r.stdout.split('\n').filter(Boolean), err: r.stderr.slice(0, 300) };
    };
    const marker = (lines: string[]) => lines.filter(l => l.startsWith('SELFTEST '));
    const is = (name: string, body: string, rc: number, lines: string[]) => {
      const r = child(body);
      check(name, r.rc === rc && r.lines.join('\n') === lines.join('\n'), JSON.stringify(r));
    };
    is('SE-all-passed: the end line and exit 0', "t.check('a', true, 'seen'); t.count(true); t.end();", 0, ['PASS a', 'SELFTEST OK x 2 checks']);
    is('SE-failed-check: SELFTEST FAILED and exit 1', "t.check('a', true); t.check('b', false, 'why'); t.end();", 1, ['PASS a', 'FAIL b why', 'SELFTEST FAILED x 1 of 2 checks']);
    is('SE-failed-count: a counted failure fails the run', "t.count(false); t.end();", 1, ['SELFTEST FAILED x 1 of 1 checks']);
    is('SE-zero-without-reason: 0 checks is red', 't.end();', 1, ['SELFTEST FAILED x 0 of 0 checks']);
    is('SE-zero-with-reason: 0 checks with a reason is green', "t.end('nothing to check here');", 0, ['SELFTEST OK x 0 checks: nothing to check here']);
    const drained = child("t.check('a', true); (async () => { await new Promise(() => {}); t.end(); })();");
    check('SE-drained-loop: a promise that never settles gives exit 1 and no end line', drained.rc === 1 && marker(drained.lines).length === 0 && drained.lines.join() === 'PASS a', JSON.stringify(drained));
    for (const [name, late] of [['check', "t.check('late', true)"], ['count', 't.count(true)'], ['end', 't.end()']]) {
      const r = child(`t.check('a', true); t.end(); ${late}; process.exit();`);
      check(`SE-late-${name}: ${name} after end() prints FAIL and gives exit 1`, r.rc === 1 && marker(r.lines).length === 1 && r.lines.some(l => l.startsWith('FAIL ')), JSON.stringify(r));
    }
  }

  t.end();
  process.exit();
}
void main();
