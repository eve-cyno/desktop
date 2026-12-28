// Node-only self-test of the start-up hardening (no Electron): node dist/selftest-hardening.js
// The pure rules of hardening.ts, the quit path's robustness, the fuse flip of scripts/after-pack.cjs on a copy of the stock Electron binary
// (no packaging), the builder configs, and main.ts's wiring (read as text: main.ts cannot be loaded without Electron). The packaged checks
// (the fuses of the real test AppImage, the refused switches, the quit signals) are test.sh's appimage-fuses, appimage-debug-refused and
// quit-signals steps.
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allowSecondInstance, appListenerPorts, debugSwitchIn, hardenStartup, installSignalQuit, refuseDebugSwitch, REFUSED } from './hardening';
import { makeQuit } from './tray';
import { occlusionSwitches, pageThrottling } from './pageprefs';
import { selftest } from './selfcheck';

const suite = selftest('hardening');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra && !ok ? ': ' + extra : ''}`);
};
const hostDir = path.resolve(__dirname, '..');
const mainTs = fs.readFileSync(path.join(hostDir, 'src/main.ts'), 'utf8');

// DBG-switch: both forms of the port switch and the pipe switch, any prefix Chromium takes, any case; nothing else.
{
  for (const a of ['--remote-debugging-port=0', '--remote-debugging-port=9222', '--remote-debugging-port', '--remote-debugging-pipe', '--Remote-Debugging-Port=1', '-remote-debugging-pipe', '--remote-debugging-pipe=1']) {
    check(`DBG-switch: ${a} is refused`, debugSwitchIn(['/x/app', '--hidden', a]) !== undefined, String(debugSwitchIn(['/x/app', a])));
  }
  check('DBG-switch: the space form (--remote-debugging-port 9222) is refused', debugSwitchIn(['/x/app', '--remote-debugging-port', '9222']) === 'remote-debugging-port');
  check('DBG-switch: other switches pass', debugSwitchIn(['/x/app', '--hidden', '--ozone-platform=x11', '--no-sandbox', '--remote-debugging-address=1', '--remote-allow-origins=*', '--user-data-dir=/a/remote-debugging-port=1', 'remote-debugging-port', '---remote-debugging-port=1']) === undefined);
  check('DBG-switch: a lone -- ends the switches', debugSwitchIn(['/x/app', '--', '--remote-debugging-port=1']) === undefined);
  check('DBG-switch: /name is a switch on Windows only', debugSwitchIn(['x.exe', '/remote-debugging-port=1'], 'win32') !== undefined && debugSwitchIn(['x', '/remote-debugging-port=1'], 'linux') === undefined);
}
// DBG-refuse: packaged builds only; the line and exit code 1; a switch known to Chromium's command line counts too.
{
  const run = (argv: string[], packaged: boolean, hasSwitch?: (n: string) => boolean) => {
    const out: string[] = [], codes: number[] = [];
    const r = refuseDebugSwitch({ argv, packaged, hasSwitch, log: l => out.push(l), exit: c => codes.push(c) });
    return { r, out, codes };
  };
  const a = run(['x', '--remote-debugging-port=0'], true);
  check('DBG-refuse: a packaged build refuses with REFUSED_DEBUG_SWITCH and exit 1', a.r && a.out.length === 1 && a.out[0] === `${REFUSED} remote-debugging-port` && a.codes.join() === '1', JSON.stringify(a));
  const b = run(['x', '--remote-debugging-pipe'], false);
  check('DBG-refuse: an unpackaged (dev) run is left alone', !b.r && b.out.length === 0 && b.codes.length === 0);
  const c = run(['x', '--hidden'], true);
  check('DBG-refuse: no switch, no refusal', !c.r && c.codes.length === 0);
  const d = run(['x'], true, n => n === 'remote-debugging-pipe');
  check('DBG-refuse: a switch Chromium parsed but argv does not show still refuses', d.r && d.codes.join() === '1' && d.out[0] === `${REFUSED} remote-debugging-pipe`, JSON.stringify(d));
  check('DBG-refuse: the line holds no path', !/[\\/]/.test(a.out[0] ?? '/'), a.out[0]);
}
// DBG-second: the running instance does not act on a debugging switch in a second instance's argv.
{
  check('DBG-second: a packaged instance ignores a second launch with --remote-debugging-port', !allowSecondInstance(['x', '--remote-debugging-port=0'], true));
  check('DBG-second: and with --remote-debugging-pipe', !allowSecondInstance(['x', '--remote-debugging-pipe'], true));
  check('DBG-second: an ordinary second launch is served', allowSecondInstance(['x', '--hidden'], true) && allowSecondInstance(['x'], true));
  check('DBG-second: main.ts guards the second-instance handler first', /app\.on\('second-instance', \(_e, argv\) => \{\n\s*if \(!allowSecondInstance\(argv, app\.isPackaged\)\) return;/.test(mainTs));
}
// HARD-startup: the refusal first, then the sandbox, and nothing when refused; main.ts runs it at top level before anything else acts.
{
  const calls: string[] = [];
  const app = { enableSandbox: () => calls.push('sandbox'), commandLine: { hasSwitch: () => false, appendSwitch: () => {} } };
  const ok = hardenStartup(app, { argv: ['x'], packaged: true, exit: c => calls.push(`exit${c}`) });
  check('HARD-startup: enableSandbox runs', !ok && calls.join() === 'sandbox', calls.join());
  calls.length = 0;
  const unpacked = hardenStartup(app, { argv: ['x', '--remote-debugging-port=1'], packaged: false, exit: c => calls.push(`exit${c}`) });
  check('HARD-startup: an unpackaged run is sandboxed too', !unpacked && calls.join() === 'sandbox', calls.join());
  calls.length = 0;
  const err = console.error; console.error = () => {};
  let refused: boolean;
  try { refused = hardenStartup(app, { argv: ['x', '--remote-debugging-pipe'], packaged: true, exit: c => calls.push(`exit${c}`) }); } finally { console.error = err; }
  check('HARD-startup: a debugging switch exits 1 and enables nothing', refused && calls.join() === 'exit1', calls.join());
  const line = /^hardenStartup\(app, \{ argv: process\.argv, packaged: app\.isPackaged, exit: c => process\.exit\(c\) \}\);/m.exec(mainTs);
  const later = ['resolveTestMode(process.argv', 'app.setPath(', 'registerSchemes()', 'requestSingleInstanceLock', 'new LogFile', 'app.whenReady()', 'new Cynod('].map(s => mainTs.indexOf(s));
  check('HARD-startup: main.ts calls it at top level, before the profile, the schemes, the lock, the log file, ready and the sidecar',
    line !== null && later.every(i => i > line.index), `${line?.index} vs ${later.join(',')}`);
}
// PPS: one renderer process per site in every build. hardenStartup, which main.ts runs at top level before anything else (HARD-startup),
// appends Chromium's process-per-site switch whether the build is packaged or not; a refused start appends nothing; no other product module
// and no dev switch touches it.
{
  const sw: string[] = [];
  const app = { enableSandbox: () => {}, commandLine: { hasSwitch: () => false, appendSwitch: (n: string, v?: string) => { sw.push(v === undefined ? n : `${n}=${v}`); } } };
  hardenStartup(app, { argv: ['x'], packaged: true, exit: () => {}, env: {} });
  const packaged = sw.splice(0);
  hardenStartup(app, { argv: ['x', '--remote-debugging-port=1'], packaged: false, exit: () => {}, env: {} });
  const unpacked = sw.splice(0);
  check('PPS-every-build: process-per-site is appended in a packaged and in an unpackaged (dev) run', JSON.stringify(packaged) === JSON.stringify(['process-per-site', 'log-level=3']) && JSON.stringify(unpacked) === JSON.stringify(['process-per-site', 'log-level=3']), `${packaged.join()}|${unpacked.join()}`);
  hardenStartup(app, { argv: ['x'], packaged: true, exit: () => {}, env: { EVE_CYNO_CHROMIUM_LOG: '1' } });
  check('PPS-every-build: with the logging opt-in the list is exactly process-per-site', JSON.stringify(sw.splice(0)) === JSON.stringify(['process-per-site']));
  const err = console.error; console.error = () => {};
  try { hardenStartup(app, { argv: ['x', '--remote-debugging-pipe'], packaged: true, exit: () => {} }); } finally { console.error = err; }
  check('PPS-refused-start: a start refused for a debugging switch appends nothing', sw.length === 0, sw.join());
  check('PPS-no-dev-switch: main.ts neither reads a PROCESS_PER_SITE variable nor sets the switch itself', !/PROCESS_PER_SITE/.test(mainTs) && !mainTs.includes('process-per-site'));
  const src = path.join(hostDir, 'src');
  const others = (fs.readdirSync(src, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/'))
    .filter(f => f.endsWith('.ts') && f !== 'hardening.ts' && !/(^|\/)(selftest|testmode|loadtest)-[^/]*$/.test(f) && f !== 'testmodes.ts')
    .filter(f => /process-per-site|PROCESS_PER_SITE/.test(fs.readFileSync(path.join(src, f), 'utf8')));
  check('PPS-one-place: hardening.ts is the only product module that names the switch', others.length === 0, others.join(','));
}
// Chromium's own stderr logging (the "Frame latency is negative" flood of display.cc, 2 GB of journal in 2 days) is off in every build:
// --log-level=3 (fatal only), set by hardenStartup before ready. EVE_CYNO_CHROMIUM_LOG=1 restores it for debugging. Our own logger and console.error
// are not Chromium's logging and are untouched; a refused start appends nothing. Not reproducible headless (it needs a compositing GPU window).
{
  const sw: string[] = [];
  const app = { enableSandbox: () => {}, commandLine: { hasSwitch: () => false, appendSwitch: (n: string, v?: string) => { sw.push(v === undefined ? n : `${n}=${v}`); } } };
  hardenStartup(app, { argv: ['x'], packaged: true, exit: () => {}, env: {} });
  const packaged = sw.splice(0);
  hardenStartup(app, { argv: ['x'], packaged: false, exit: () => {}, env: {} });
  const unpacked = sw.splice(0);
  check('CHROMIUM-LOG-quiet: log-level=3 is appended in a packaged and an unpackaged run', packaged.includes('log-level=3') && unpacked.includes('log-level=3'), `${packaged.join()}|${unpacked.join()}`);
  hardenStartup(app, { argv: ['x'], packaged: false, exit: () => {}, env: { EVE_CYNO_CHROMIUM_LOG: '1' } });
  check('CHROMIUM-LOG-optin: EVE_CYNO_CHROMIUM_LOG=1 leaves Chromium logging on', !sw.splice(0).some(x => x.startsWith('log-level')));
  const err = console.error; console.error = () => {};
  try { hardenStartup(app, { argv: ['x', '--remote-debugging-pipe'], packaged: true, exit: () => {}, env: {} }); } finally { console.error = err; }
  check('CHROMIUM-LOG-refused: a refused start appends nothing', sw.length === 0, sw.join());
  // The user chose a level or logging: leave it alone (a --log-level or --enable-logging switch, or ELECTRON_ENABLE_LOGGING).
  const has = (...names: string[]) => ({ enableSandbox: () => {}, commandLine: { hasSwitch: (n: string) => names.includes(n), appendSwitch: (n: string, v?: string) => { sw.push(v === undefined ? n : `${n}=${v}`); } } });
  hardenStartup(has('log-level'), { argv: ['x'], packaged: false, exit: () => {}, env: {} });
  check('CHROMIUM-LOG-user-level: an existing --log-level switch is not overridden', !sw.splice(0).some(x => x.startsWith('log-level')));
  hardenStartup(has('enable-logging'), { argv: ['x'], packaged: false, exit: () => {}, env: {} });
  check('CHROMIUM-LOG-enable-logging: --enable-logging leaves logging on', !sw.splice(0).some(x => x.startsWith('log-level')));
  hardenStartup(has('v'), { argv: ['x'], packaged: false, exit: () => {}, env: {} });
  check('CHROMIUM-LOG-v: --v leaves logging on', !sw.splice(0).some(x => x.startsWith('log-level')));
  hardenStartup(has('vmodule'), { argv: ['x'], packaged: false, exit: () => {}, env: {} });
  check('CHROMIUM-LOG-vmodule: --vmodule leaves logging on', !sw.splice(0).some(x => x.startsWith('log-level')));
  hardenStartup(has(), { argv: ['x'], packaged: false, exit: () => {}, env: { ELECTRON_ENABLE_LOGGING: '1' } });
  check('CHROMIUM-LOG-env-logging: ELECTRON_ENABLE_LOGGING leaves logging on', !sw.splice(0).some(x => x.startsWith('log-level')));
  // One place: no other product module names the switch, in any quoting (same scan as PPS-one-place).
  const srcDir = path.join(hostDir, 'src');
  const logOthers = (fs.readdirSync(srcDir, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/'))
    .filter(f => f.endsWith('.ts') && f !== 'hardening.ts' && !/(^|\/)(selftest|testmode|loadtest)-[^/]*$/.test(f) && f !== 'testmodes.ts')
    .filter(f => /log-level/.test(fs.readFileSync(path.join(srcDir, f), 'utf8')));
  check('CHROMIUM-LOG-one-place: hardening.ts is the only product module that names log-level', logOthers.length === 0, logOthers.join(','));
}
// QUIT-signals: all three registered, one shutdown however many signals come, a throwing step cannot keep the app alive, no SIGHUP is fine.
{
  const proc = new EventEmitter();
  const steps: string[] = [];
  const quit = makeQuit({ onQuit: () => steps.push('on'), stopCynod: () => steps.push('stop'), destroyTray: () => steps.push('tray'), flush: () => steps.push('flush'), exit: c => steps.push(`exit${c}`) });
  const lines: string[] = [];
  const reg = installSignalQuit(proc, quit, l => lines.push(l));
  check('QUIT-signals: SIGTERM, SIGINT and SIGHUP are registered', reg.join() === 'SIGTERM,SIGINT,SIGHUP' && proc.listenerCount('SIGTERM') === 1 && proc.listenerCount('SIGINT') === 1 && proc.listenerCount('SIGHUP') === 1);
  proc.emit('SIGTERM'); proc.emit('SIGHUP'); proc.emit('SIGINT'); proc.emit('SIGTERM');
  check('QUIT-signals: four signals run the shutdown once', steps.join() === 'on,stop,tray,flush,exit0', steps.join());
  check('QUIT-signals: each signal is logged by name, without a path', lines.join('|') === 'quit on SIGTERM|quit on SIGHUP|quit on SIGINT|quit on SIGTERM', lines.join('|'));
  const noHup = { on(sig: string, fn: () => void) { if (sig === 'SIGHUP') throw new Error('ENOSYS'); proc.on(sig, fn); } };
  let regNoHup: string[] = [];
  let threw = false;
  try { regNoHup = installSignalQuit(noHup, () => {}); } catch { threw = true; }
  check('QUIT-signals: a runtime that refuses SIGHUP registers the others and does not throw', !threw && regNoHup.join() === 'SIGTERM,SIGINT', regNoHup.join());
  const order: string[] = [];
  const q2 = makeQuit({ onQuit: () => { order.push('on'); throw new Error('boom'); }, stopCynod: () => { order.push('stop'); throw new Error('boom'); }, destroyTray: () => { order.push('tray'); throw new Error('boom'); }, flush: () => order.push('flush'), exit: c => order.push(`exit${c}`), log: () => {} });
  let threw2 = false;
  try { q2(); q2(); } catch { threw2 = true; }
  check('QUIT-throwing-step: steps that throw still reach exit, once, after the other steps', !threw2 && order.join() === 'on,stop,tray,flush,exit0', order.join());
  // QUIT-step-logged: a failing step leaves one line with its name and a plain error code, never the message (it can carry a path);
  // a log that throws does not stop the quit either.
  const logged: string[] = [], ends: number[] = [];
  const pathErr = Object.assign(new Error('write /home/pilot/.config/eve-cyno-desktop/x: broken pipe'), { code: 'EPIPE' });
  const badCode = Object.assign(new Error('x'), { code: '/home/pilot/secret' });
  const getterErr = { get code(): string { throw new Error('/home/pilot'); } };
  const q3 = makeQuit({ onQuit: () => { throw new Error('open /home/pilot/a'); }, stopCynod: () => { throw pathErr; }, destroyTray: () => { throw badCode; },
    flush: () => { throw getterErr; }, exit: c => ends.push(c), log: l => logged.push(l) });
  q3(); q3();
  check('QUIT-step-logged: one line per failing step, name and code only', logged.join('|') === 'QUIT_STEP_FAILED onQuit error|QUIT_STEP_FAILED stopCynod EPIPE|QUIT_STEP_FAILED destroyTray error|QUIT_STEP_FAILED flush error' && ends.join() === '0', logged.join('|'));
  check('QUIT-step-logged: no line names a path', logged.length === 4 && logged.every(l => !/[\\/]/.test(l)), logged.join('|'));
  const quiet: string[] = [];
  const q4 = makeQuit({ onQuit: () => {}, stopCynod: () => { quiet.push('stop'); }, destroyTray: () => { throw new Error('t'); }, flush: () => quiet.push('flush'), exit: c => quiet.push(`exit${c}`), log: () => { throw new Error('log down'); } });
  let threw4 = false;
  try { q4(); } catch { threw4 = true; }
  check('QUIT-step-logged: a throwing log still reaches flush and exit', !threw4 && quiet.join() === 'stop,flush,exit0', quiet.join());
  check('QUIT-step-logged: steps that succeed log nothing', (() => { const l: string[] = []; makeQuit({ stopCynod: () => {}, destroyTray: () => {}, flush: () => {}, exit: () => {}, log: x => l.push(x) })(); return l.length === 0; })());
  // Electron 44 (Linux) installs its own SIGTERM/SIGINT/SIGHUP handlers (a graceful app.quit) after main.js's top level has run: a handler
  // registered there never fires (measured: the packaged quit-signals step). So main.ts registers them first thing once ready.
  const wired = /\napp\.whenReady\(\)\.then\(async \(\) => \{\n {2}if \(!gotLock\) return;\n(?: {2}\/\/[^\n]*\n)* {2}if \(testMode === ''\) installSignalQuit\(process, quitApp, /.exec(mainTs);
  check('QUIT-wired: main.ts routes the signals into quitApp in a product run (no test mode), first thing once ready, before the sidecar starts',
    wired !== null && wired.index < mainTs.indexOf('new Cynod(') && (mainTs.match(/installSignalQuit\(/g) ?? []).length === 1);
  const ref = mainTs.indexOf('  cynodRef = cynod;'), start = mainTs.indexOf('  await cynod.start();');
  check('QUIT-ai-aborted: the quit path and before-quit both abort every AI stream (a claude-cli child must not outlive the app), and aiRef is set where the service is made',
    /onQuit: \(\) => \{[^}]*aiRef\?\.abortEverything\(\);/.test(mainTs) && /app\.on\('before-quit', \(\) => \{ quitting = true; aiRef\?\.abortEverything\(\);/.test(mainTs) && /\n {2}aiRef = ai;\n/.test(mainTs));
  check('QUIT-wired: cynodRef is set before the start is awaited (a signal during the start still stops the sidecar)', ref > 0 && start > ref && /stopCynod: \(\) => cynodRef\?\.stop\(\)/.test(mainTs), `${ref} ${start}`);
}
// QUIT-no-early-listener: libuv installs a signal's OS handler for its first watcher only, so a product module that registers
// SIGTERM/SIGINT/SIGHUP at load time would keep Electron's handler and quitApp would never run. No module the product package ships may
// name a quit signal or give process a listener for a computed event name; hardening.ts (installSignalQuit) is the one place.
{
  const LISTEN = '(?:on|once|addListener|prependListener|prependOnceListener)';
  const signalName = /(['"`])SIG(?:TERM|INT|HUP)\1/;
  const computed = new RegExp(`\\bprocess\\s*\\.\\s*${LISTEN}\\s*\\(\\s*(?![\\s'"\`])`);
  const offends = (text: string): boolean => signalName.test(text) || computed.test(text);
  const controls = ["process.on('SIGTERM', f)", 'process.once("SIGHUP", f)', 'x.prependListener(`SIGINT`, f)', "for (const s of ['SIGINT']) o.proc.on(s, f)", 'process.on(sig, f)', 'process . addListener( name, f)'];
  const fine = ["process.on('exit', f)", 'child.kill()', "app.on('before-quit', f)", 'const SIGMA = [1]'];
  check('QUIT-no-early-listener control: the scan catches literal, listed and computed registrations and passes ordinary listeners',
    controls.every(offends) && !fine.some(offends), JSON.stringify({ missed: controls.filter(c => !offends(c)), flagged: fine.filter(offends) }));
  // electron-builder's `files` globs as selftest-packaging reads them: `**` any path, `*` within one segment, `!` excludes.
  const globRe = (g: string): RegExp => new RegExp('^' + g.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
  const files = (require(path.join(hostDir, 'electron-builder.config.cjs')) as { files: string[] }).files;
  const inc = files.filter(f => !f.startsWith('!')).map(globRe), exc = files.filter(f => f.startsWith('!')).map(f => globRe(f.slice(1)));
  const dist = path.join(hostDir, 'dist');
  const walk = (d: string, acc: string[] = []): string[] => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, acc); else if (e.name.endsWith('.js')) acc.push(p); }
    return acc;
  };
  const product = walk(dist).map(f => path.relative(hostDir, f).split(path.sep).join('/')).filter(r => inc.some(x => x.test(r)) && !exc.some(x => x.test(r)));
  const bad = product.filter(r => r !== 'dist/hardening.js' && offends(fs.readFileSync(path.join(hostDir, r), 'utf8')));
  check('QUIT-no-early-listener: no module the product ships (but hardening.js) names a quit signal or listens on a computed process event',
    product.length > 20 && product.includes('dist/main.js') && product.includes('dist/hardening.js') && bad.length === 0, `${product.length} modules; offending: ${bad.join(', ')}`);
}
// READY: PRODUCT_READY is a test-build line, printed once, after the default startProduct resolved.
{
  const lines = mainTs.split('\n').filter(l => l.includes('PRODUCT_READY'));
  check('READY: PRODUCT_READY appears once in main.ts, behind TEST_BUILD', lines.length === 1 && /^\s*if \(TEST_BUILD\) console\.log\('PRODUCT_READY'\);/.test(lines[0]), lines.join('|'));
  const awaited = "  await startProduct({ hidden: process.argv.includes('--hidden') });\n";
  const i = mainTs.indexOf(awaited);
  check('READY: it is the line right after the awaited default startProduct', i > 0 && mainTs.indexOf('PRODUCT_READY') > i && !mainTs.slice(i + awaited.length, mainTs.indexOf('PRODUCT_READY')).includes('\n'));
  check('READY: no other source file prints it', fs.readdirSync(path.join(hostDir, 'src')).filter(f => f.endsWith('.ts') && f !== 'main.ts' && f !== 'selftest-hardening.ts' && fs.readFileSync(path.join(hostDir, 'src', f), 'utf8').includes('PRODUCT_READY')).length === 0);
}
// FZ-config: both packages run scripts/after-pack.cjs, neither asks electron-builder for its own fuses (they would land on the Linux wrapper),
// and fuse-config.cjs holds exactly the R14 values.
{
  type Cfg = { afterPack?: unknown; electronFuses?: unknown };
  const product = require(path.join(hostDir, 'electron-builder.config.cjs')) as Cfg;
  const test = require(path.join(hostDir, 'electron-builder.test.cjs')) as Cfg;
  check('FZ-config: product and test both use scripts/after-pack.cjs, neither sets electronFuses',
    product.afterPack === 'scripts/after-pack.cjs' && test.afterPack === 'scripts/after-pack.cjs' && !('electronFuses' in product) && !('electronFuses' in test), JSON.stringify({ p: product.afterPack, t: test.afterPack }));
  const fc = require(path.join(hostDir, 'scripts/fuse-config.cjs')) as { R14: Record<string, boolean>; KEEP_DEFAULT: string[] };
  const want = { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, grantFileProtocolExtraPrivileges: false,
    loadBrowserProcessSpecificV8Snapshot: false, onlyLoadAppFromAsar: true, enableEmbeddedAsarIntegrityValidation: true };
  const sorted = (o: Record<string, boolean>) => JSON.stringify(Object.entries(o).sort());
  check('FZ-config: the R14 values (five off, two on) and enableCookieEncryption left at its default', sorted(fc.R14) === sorted(want) && fc.KEEP_DEFAULT.includes('enableCookieEncryption') && !('enableCookieEncryption' in fc.R14), JSON.stringify(fc));
}

// FZ-flip: after-pack.cjs flips the R14 values on the Electron binary BEFORE the Linux wrapper renames it; the Windows branch flips the exe in place.
async function fuses(): Promise<void> {
  const stock = require('electron') as unknown as string; // the npm package exports the path of its stock binary
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fuses-'));
  try {
    const afterPack = (require(path.join(hostDir, 'scripts/after-pack.cjs')) as { default: (c: unknown) => Promise<void> }).default;
    const read = (f: string) => spawnSync(process.execPath, [path.join(hostDir, 'scripts/read-fuses.mjs'), f, '--expect'], { encoding: 'utf8' });
    const control = read(stock);
    check('FZ-flip control: the stock Electron binary fails the R14 check', control.status === 1 && /FUSE-CHECK FAIL runAsNode/.test(control.stdout) && /FUSE-CHECK FAIL onlyLoadAppFromAsar/.test(control.stdout), control.stdout.slice(-300));
    const linux = path.join(tmp, 'linux');
    fs.mkdirSync(linux);
    fs.copyFileSync(stock, path.join(linux, 'app-exe'), fs.constants.COPYFILE_FICLONE);
    await afterPack({ electronPlatformName: 'linux', appOutDir: linux, packager: { executableName: 'app-exe', appInfo: { productFilename: 'App' } } });
    const bin = read(path.join(linux, 'app-exe.bin'));
    check('FZ-flip: the renamed Linux binary holds every R14 value and the stock cookie-encryption value', bin.status === 0 && /FUSE-CHECK PASS/.test(bin.stdout) && /^FUSE enableCookieEncryption=off$/m.test(bin.stdout), bin.stdout.slice(-300));
    const wrapper = fs.readFileSync(path.join(linux, 'app-exe'), 'utf8');
    const exec = process.platform === 'win32' || (fs.statSync(path.join(linux, 'app-exe')).mode & 0o111) !== 0; // Windows has no exec bit
    check('FZ-flip: the executable is the sh wrapper of the .bin (the fuses are not on the wrapper)', wrapper.startsWith('#!/bin/sh') && wrapper.includes('app-exe.bin') && exec);
    fs.rmSync(linux, { recursive: true, force: true }); // one copy of the binary at a time
    const win = path.join(tmp, 'win');
    fs.mkdirSync(win);
    fs.copyFileSync(stock, path.join(win, 'App.exe'), fs.constants.COPYFILE_FICLONE);
    await afterPack({ electronPlatformName: 'win32', appOutDir: win, packager: { executableName: 'app', appInfo: { productFilename: 'App' } } });
    const w = read(path.join(win, 'App.exe'));
    check('FZ-flip: the Windows exe (<productFilename>.exe) is flipped in place, not renamed', w.status === 0 && /FUSE-CHECK PASS/.test(w.stdout) && fs.readdirSync(win).join() === 'App.exe', w.stdout.slice(-300));
    fs.rmSync(win, { recursive: true, force: true });
    const mac = path.join(tmp, 'mac');
    fs.mkdirSync(mac);
    await afterPack({ electronPlatformName: 'darwin', appOutDir: mac, packager: { executableName: 'x', appInfo: { productFilename: 'X' } } });
    check('FZ-flip: other platforms are left alone', fs.readdirSync(mac).length === 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

{
  // A plugin MAIN page runs its timers unthrottled when its window is hidden (tray mode); an overlay page and every other window keep Chromium's default.
  check('THR-main-unthrottled', pageThrottling(true).backgroundThrottling === false);
  check('THR-overlay-default', !('backgroundThrottling' in pageThrottling(false)));
  check('THR-map-visibility-aware', !('backgroundThrottling' in pageThrottling(true, 'dev.evecyno.map')) && pageThrottling(true, 'dev.evecyno.other').backgroundThrottling === false && pageThrottling(true, undefined).backgroundThrottling === false);
}

{
  // OCC: on Linux, the frame-layer window stacked over each thumbnail overlay made X11 occlusion tracking hide the overlay below it: its pages were `hidden`,
  // rAF and the video stopped, and a lone pointermove (rAF-aligned) never reached the page, so a stale drag never ended (MCP-stale-drag-ends).
  // Covered windows keep drawing on Linux in every build; a Windows test build keeps its own switch; other builds keep Chromium's default.
  const sw = (p: NodeJS.Platform, t: boolean) => JSON.stringify(occlusionSwitches(p, t));
  check('OCC-linux-draws-covered: Linux product and test builds keep a covered window drawing', sw('linux', false) === JSON.stringify([['disable-backgrounding-occluded-windows']]) && sw('linux', true) === sw('linux', false), `${sw('linux', false)}|${sw('linux', true)}`);
  check('OCC-win-test: a Windows test build turns native occlusion off, a Windows product build keeps the default', sw('win32', true) === JSON.stringify([['disable-features', 'CalculateNativeWinOcclusion']]) && sw('win32', false) === '[]', `${sw('win32', true)}|${sw('win32', false)}`);
  check('OCC-mac-default: macOS keeps the default', sw('darwin', false) === '[]' && sw('darwin', true) === '[]');
  check('OCC-applied: main.ts applies occlusionSwitches and names no occlusion switch itself', /for \(const \[n, v\] of occlusionSwitches\(process\.platform, TEST_BUILD\)\)/.test(mainTs) && !/CalculateNativeWinOcclusion|disable-backgrounding-occluded-windows/.test(mainTs));
}

// APP-ports: the app's own listeners that a plugin with localNetwork must not reach.
{
  const p = (o: Partial<Parameters<typeof appListenerPorts>[0]>) => JSON.stringify(appListenerPorts({ callbackPort: 47811, packaged: false, debugSwitch: '', inspectorPort: 0, ...o }));
  check('APP-ports-callback: the sign-in callback port in use is listed, packaged or not', p({ callbackPort: 50123 }) === '[50123]' && p({ callbackPort: 50123, packaged: true }) === '[50123]', p({ callbackPort: 50123 }));
  check('APP-ports-debug: an unpackaged run adds the DevTools port and the inspector port', p({ debugSwitch: '9222', inspectorPort: 9229 }) === '[47811,9222,9229]', p({ debugSwitch: '9222', inspectorPort: 9229 }));
  check('APP-ports-packaged: a packaged run refuses both switches, so it lists neither', p({ packaged: true, debugSwitch: '9222', inspectorPort: 9229 }) === '[47811]');
  check('APP-ports-invalid: a value that is no port is left out (the egress process refuses every start for a bad list)',
    ['0', '', 'x', '-1', '65536', '92.5', '1e3', ' '].every(debugSwitch => p({ debugSwitch }) === '[47811]') && p({ inspectorPort: 70000 }) === '[47811]' && p({ inspectorPort: NaN }) === '[47811]' && p({ debugSwitch: '47811' }) === '[47811]');
  const made = mainTs.indexOf('const egress = new EgressHost(spawnEgressProc);'), reserved = mainTs.indexOf('\negress.reserve(appListenerPorts({');
  check('APP-ports-wired: main.ts reserves them before it makes the plugin host, with the callback port cynod gets',
    made > 0 && reserved > made && reserved < mainTs.indexOf('new PluginHost(') && /const callbackPort = TEST_BUILD \? parseCallbackPort\(process\.env\.EVECYNO_CALLBACK_PORT\) : CALLBACK_PORT;/.test(mainTs)
      && (mainTs.match(/parseCallbackPort\(/g) ?? []).length === 1, `${made} ${reserved}`);
}

void fuses().then(() => {
  suite.end();
  process.exit();
}, e => { // an fs error's message names its path: the code only
  console.log('FAIL FZ-flip threw:', String((e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? e).split('\n')[0]);
  console.log('SELFTEST FAILED hardening'); process.exit(1);
});
