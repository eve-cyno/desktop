// Node-only self-test of the local log file: node dist/selftest-logfile.js
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { inspect } from 'node:util';
import { PassThrough } from 'node:stream';
import { Cynod } from './cynod';
import { wireEgressProc } from './egresshost';
import { LogFile, homeScrubber, redactSecrets, windowsHomeAliases, safeError, safeText, scrubElectronWarning, scrubProcessOutput, scrubRefusal, teeConsole } from './logfile';
import { EventEmitter } from 'node:events';
import { DIALOG_TITLE, MAX_LOGGED, installCrashLog } from './crashlog';
import { selftest } from './selfcheck';

const suite = selftest('logfile');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-'));
const sub = (n: string) => path.join(tmp, n);
const MiB = 1024 * 1024;
const names = (d: string) => fs.existsSync(d) ? fs.readdirSync(d).sort() : [];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /;

try {
  // LOG-rotate: 5 MiB in 1 KiB lines leaves three files, each at most 2 MiB plus one line.
  {
    const d = sub('rot');
    const log = new LogFile(d);
    const text = 'x'.repeat(1000);
    for (let i = 0; i < 5 * 1024; i++) log.line(text);
    log.close();
    const files = names(d);
    check('LOG-rotate: three files', files.join() === 'eve-cyno.log,eve-cyno.log.1,eve-cyno.log.2', files.join());
    const sizes = files.map(f => fs.statSync(path.join(d, f)).size);
    check('LOG-rotate: each at most 2 MiB plus one line', sizes.length > 0 && sizes.every(s => s <= 2 * MiB + 1100), sizes.join());
    check('LOG-rotate: the older files are full', sizes.length === 3 && sizes[1] > 1.9 * MiB && sizes[2] > 1.9 * MiB, sizes.join());
  }
  // LOG-crash: an uncaught exception reaches the log file, home directory, hosts and query strings scrubbed, stack included; the handler
  // never throws (a failing log or dialog), shows the dialog Electron would show (never nested), stops logging after MAX_LOGGED entries and
  // leaves unhandled rejections alone (no listener: teeConsole's scrubbed warning and Electron's exit code stay as they were).
  {
    const d = sub('crash');
    const home = os.homedir();
    const log = new LogFile(d, { home });
    const proc = new EventEmitter();
    const dialogs: string[] = [];
    let nested: (() => void) | undefined;
    installCrashLog(proc, l => log.line(l), (t, b) => { dialogs.push(`${t}|${b}`); nested?.(); });
    const err = new Error(`cannot open ${path.join(home, 'secret.json')} or fetch https://pilot-host.example/esi/x?character_name=Vela%20Nyx&token=abc`);
    proc.emit('uncaughtException', err);
    nested = () => proc.emit('uncaughtException', new Error('inside the dialog'));
    proc.emit('uncaughtException', new Error('second'));
    nested = undefined;
    log.close();
    const text = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
    check('LOG-crash: the exception reaches the file with the stack, home scrubbed', text.includes('UNCAUGHT_EXCEPTION Error: cannot open ~') && !text.includes(home) && /UNCAUGHT_EXCEPTION[^\n]*\n[^\n]*\bat /.test(text), text.slice(0, 400));
    check('LOG-crash: no host name, query string or pilot name in the file or the dialog', !/pilot-host|Vela|character_name|token=abc/.test(text + dialogs.join()), text.slice(0, 400));
    check('LOG-crash: Electron\'s dialog for an exception, never nested', dialogs.length === 2 && dialogs.every(x => x.startsWith(`${DIALOG_TITLE}|Uncaught Exception:\n`)) && text.includes('inside the dialog'), dialogs.join('//'));
    check('LOG-crash: no listener for an unhandled rejection', proc.listenerCount('unhandledRejection') === 0);
    const hostile = new EventEmitter();
    installCrashLog(hostile, () => { throw new Error('log gone'); }, () => { throw new Error('no display'); });
    let threw = false;
    try { hostile.emit('uncaughtException', new Error('x')); } catch { threw = true; }
    check('LOG-crash: a failing log or dialog never throws', !threw);
    const flood = new EventEmitter(); const lines: string[] = [];
    installCrashLog(flood, l => lines.push(l), () => {});
    for (let i = 0; i < MAX_LOGGED * 3; i++) flood.emit('uncaughtException', new Error(`e${i}`));
    check('LOG-crash: logging stops after the cap with one closing line', lines.length === MAX_LOGGED + 1 && lines[MAX_LOGGED].includes('not logged'), String(lines.length));
  }
  // LOG-keep-3: 9 MiB forces four rotations; there is still no .3, and the newest lines survive in the live file.
  {
    const d = sub('keep3');
    const log = new LogFile(d);
    const text = 'k'.repeat(1000);
    for (let i = 0; i < 9 * 1024; i++) log.line(`${i} ${text}`);
    log.line('LAST-LINE');
    log.close();
    const files = names(d);
    check('LOG-keep-3: never a .3 after four rotations', files.join() === 'eve-cyno.log,eve-cyno.log.1,eve-cyno.log.2', files.join());
    check('LOG-keep-3: the newest line is in the live file', fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8').includes('LAST-LINE'));
  }
  // LOG-rotation-stuck: .1 and .2 are non-empty directories, so the live file cannot move; the file stays bounded at about twice the cap.
  {
    const d = sub('stuck');
    for (const n of ['1', '2']) { fs.mkdirSync(path.join(d, `eve-cyno.log.${n}`), { recursive: true }); fs.writeFileSync(path.join(d, `eve-cyno.log.${n}`, 'x'), 'x'); }
    const log = new LogFile(d, { maxBytes: 10_000 });
    for (let i = 0; i < 1000; i++) log.line('s'.repeat(100));
    log.close();
    const size = fs.statSync(path.join(d, 'eve-cyno.log')).size;
    check('LOG-rotation-stuck: the live file stays near twice the cap', size > 10_000 && size <= 20_000 + 200, String(size));
  }
  // A single line longer than the cap goes in whole; keep and maxBytes are options.
  {
    const d = sub('small');
    const log = new LogFile(d, { maxBytes: 100, keep: 2 });
    for (let i = 0; i < 20; i++) log.line('y'.repeat(40));
    log.line('z'.repeat(500));
    log.close();
    const files = names(d);
    check('LOG-keep option: keep 2 leaves .log and .1 only', files.join() === 'eve-cyno.log,eve-cyno.log.1', files.join());
    check('LOG-long-line: a line over the cap stays whole', fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8').includes('z'.repeat(500)));
  }
  // LOG-home-scrub: the home directory never reaches the file, in any of its forms.
  {
    const win = 'C:\\Users\\Bob';
    const forms = homeScrubber(win, true);
    check('LOG-home-scrub: plain Windows form', forms('open C:\\Users\\Bob\\AppData\\x') === 'open ~\\AppData\\x', forms('open C:\\Users\\Bob\\AppData\\x'));
    check('LOG-home-scrub: forward-slash form', forms('open C:/Users/Bob/AppData') === 'open ~/AppData');
    check('LOG-home-scrub: doubled-backslash form (quoted by slog)', forms('err="open C:\\\\Users\\\\Bob\\\\x"') === 'err="open ~\\\\x"', forms('err="open C:\\\\Users\\\\Bob\\\\x"'));
    check('LOG-home-scrub: case-insensitive on Windows', forms('c:\\users\\BOB\\x') === '~\\x');
    const posix = homeScrubber('/home/bob', false);
    check('LOG-home-scrub: POSIX home, case-sensitive', posix('open /home/bob/.config/x /HOME/BOB') === 'open ~/.config/x /HOME/BOB');
    const d = sub('home');
    const log = new LogFile(d, { home: '/home/bob' });
    log.line('permission denied: /home/bob/.config/eve-cyno-desktop/x');
    log.close();
    const txt = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
    check('LOG-home-scrub: a LogFile line is scrubbed', txt.includes(' permission denied: ~/.config/eve-cyno-desktop/x') && !txt.includes('bob'), txt);
    // A home with a space: no part of the user name survives, in every form, through the scrubber and through safeText.
    const spaced = homeScrubber('C:\\Users\\John Smith', true);
    for (const [label, line] of [
      ['backslash', 'open C:\\Users\\John Smith\\AppData\\x: denied'],
      ['doubled backslash', 'err="open C:\\\\Users\\\\John Smith\\\\x"'],
      ['forward slash', 'open C:/Users/John Smith/AppData/x'],
    ] as const) {
      const out = safeText(spaced(line));
      check(`LOG-home-space: ${label}: no part of the name survives`, !/John|Smith/.test(out), out);
    }
    const viaError = safeError('open C:\\Users\\John Smith\\x', spaced);
    check('LOG-home-space: through safeError', !/John|Smith/.test(viaError), viaError);
    const posixSpace = homeScrubber('/home/al ice', false);
    check('LOG-home-space: POSIX home with a space', !/ice|al /.test(posixSpace('open /home/al ice/.config/x')) , posixSpace('open /home/al ice/.config/x'));
    // A file: URL holds the home percent-encoded (Node's pathToFileURL: a space is %20, a non-ASCII letter its UTF-8 bytes, ~ is %7E);
    // that form goes too, in an ES module's frame and through a LogFile.
    const encWin = homeScrubber('C:\\Users\\Pilot One', true);
    const encFrame = '    at f (file:///C:/Users/Pilot%20One/app/x.mjs:1:2)';
    check('LOG-home-encoded: a file: URL with a percent-encoded Windows home', encWin(encFrame) === '    at f (file:///~/app/x.mjs:1:2)', encWin(encFrame));
    check('LOG-home-encoded: case-insensitive on Windows', encWin('file:///c:/users/pilot%20one/x') === 'file:///~/x', encWin('file:///c:/users/pilot%20one/x'));
    const encPosix = homeScrubber('/home/pilot éne~', false);
    check('LOG-home-encoded: a POSIX home with a space, a non-ASCII letter and a tilde', encPosix('file:///home/pilot%20%C3%A9ne%7E/x.js') === 'file://~/x.js', encPosix('file:///home/pilot%20%C3%A9ne%7E/x.js'));
    check('LOG-home-encoded: a home with a lone surrogate keeps its plain forms', homeScrubber('/home/a\ud800', false)('/home/a\ud800/x') === '~/x');
    {
      const d = sub('home-encoded');
      const log = new LogFile(d, { home: 'C:\\Users\\Pilot One' });
      log.line(scrubElectronWarning('(node:1) Warning: x\n' + encFrame));
      log.close();
      const txt = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
      check('LOG-home-encoded: an ES module frame keeps its location in the file, without the user name', txt.includes(' at f (file:///~/app/x.mjs:1:2)\n') && !/Pilot|One/.test(txt), txt);
    }
    // scrubRefusal: control characters cannot forge a log line; the home is scrubbed before the path pass (a space in the name)
    const forged = scrubRefusal('unknown field a\n2026-11-07T10:00:00Z FATAL x\r\u2028y\u0085z\u007f');
    check('LOG-refusal: no control character survives', !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(forged), JSON.stringify(forged));
    const spacedRefusal = scrubRefusal('open C:\\Users\\John Smith\\x denied', spaced);
    check('LOG-refusal: a home with a space does not leak the name', !/John|Smith/.test(spacedRefusal), spacedRefusal);
    const quoted = safeText(`failed to open "C:\\Program Files\\Some App\\x.dll" and '/opt/my dir/y'`);
    check('LOG-safe-text: quoted segments are replaced whole', !/Program|Some|App|my dir/.test(quoted) && quoted.includes('<path>'), quoted);
    // Boundary: the home matches only before a separator, a quote or the end of the token; a root is never scrubbed.
    const al = homeScrubber('/home/al', false);
    check('LOG-home-boundary: /home/al does not touch /home/alice', al('/home/alice/x') === '/home/alice/x' && al('/home/al/x') === '~/x' && al('"/home/al"') === '"~"' && al('at /home/al') === 'at ~', al('/home/alice/x'));
    for (const root of ['/', 'C:\\', 'c:/', '\\']) check(`LOG-home-root: ${JSON.stringify(root)} is never scrubbed`, homeScrubber(root, true)('C:\\x /y c:/z') === 'C:\\x /y c:/z');
    // A home with a trailing separator (HOME=/home/alpha beta/) still scrubs the home without it; a root stays a root.
    for (const [label, home, line, want] of [
      ['POSIX', '/home/alpha beta/', 'cwd /home/alpha beta failed', 'cwd ~ failed'],
      ['POSIX, doubled', '/home/alpha beta//', 'cwd /home/alpha beta/x', 'cwd ~/x'],
      ['Windows', 'C:\\Users\\alpha beta\\', 'cwd C:\\Users\\alpha beta failed', 'cwd ~ failed'],
      ['Windows, forward slash', 'C:\\Users\\alpha beta\\', 'cwd C:/Users/alpha beta/x', 'cwd ~/x'],
    ] as const) {
      const out = homeScrubber(home, label.startsWith('Windows'))(line);
      check(`LOG-home-trailing: ${label}: a home with a trailing separator is scrubbed`, out === want, out.replace(/alpha|beta/gi, '<name>')); // masked: no user name in the step log
    }
    for (const root of ['//', 'C:\\\\', 'c://']) check(`LOG-home-root: ${JSON.stringify(root)} is never scrubbed`, homeScrubber(root, true)('C:\\x /y c:/z') === 'C:\\x /y c:/z');
    // Windows 8.3 short names: TEMP and os.tmpdir() often hold C:\Users\ALPHAB~1\..., which the long home never matches. Its first
    // N components (N = the home's) become an alias when they differ from the home but resolve to it.
    {
      const home = 'C:\\Users\\alpha beta';
      const real = (p: string) => {
        if (p.toUpperCase() === 'C:\\USERS\\ALPHAB~1') return 'C:\\Users\\Alpha Beta';
        if (p.toUpperCase() === 'C:\\USERS\\OTHER~1') return 'C:\\Users\\other one';
        if (p.startsWith('X:')) throw new Error('ENOENT');
        return p;
      };
      const aliases = windowsHomeAliases(home, ['C:\\Users\\ALPHAB~1\\AppData\\Local\\Temp', 'C:/Users/ALPHAB~1/AppData/Local/Temp', 'C:\\Users\\alpha beta\\AppData\\Local\\Temp',
        'C:\\Users\\OTHER~1\\Temp', 'D:\\Temp', 'X:\\a\\b\\c', undefined, ''], real);
      check('LOG-home-alias: only a short form that resolves to the home becomes an alias, once', JSON.stringify(aliases) === JSON.stringify(['C:\\Users\\ALPHAB~1']), `${aliases.length} aliases`); // the count only: no user name in the step log
      check('LOG-home-alias: a home with a trailing separator counts its components without it', JSON.stringify(windowsHomeAliases(home + '\\', ['C:\\Users\\ALPHAB~1\\Temp'], real)) === JSON.stringify(['C:\\Users\\ALPHAB~1']));
      // A home that is a junction (C:\Users\kappa lambda -> D:\Profiles\kappa lambda): realpath of its short form is the target,
      // which is compared with realpath(home) too; the target itself and its short form become aliases. A UNC home keeps its
      // leading \\, and a \\?\ (or \\?\UNC\) temp path is read without that prefix. Counts only: no user name in the step log.
      {
        const jHome = 'C:\\Users\\kappa lambda';
        const jReal = (p: string) => {
          const u = p.toUpperCase();
          if (u === 'C:\\USERS\\KAPPA LAMBDA' || u === 'C:\\USERS\\KAPPAL~1' || u === 'D:\\PROFILES\\KAPPAL~1') return 'D:\\Profiles\\kappa lambda';
          if (u === '\\\\SRV\\SHARE\\KAPPAL~1') return '\\\\srv\\share\\kappa lambda';
          if (!/^(?:[A-Za-z]:\\|\\\\[^\\?])/.test(p)) throw new Error('ENOENT'); // a path that lost its drive or its \\ does not resolve
          return p;
        };
        const j = windowsHomeAliases(jHome, ['C:\\Users\\KAPPAL~1\\Temp', 'D:\\Profiles\\KAPPAL~1\\Temp', 'D:\\Profiles\\kappa lambda\\Temp'], jReal);
        check('LOG-home-alias: a junction home gets its short form, its target and the target\'s short form', JSON.stringify(j) === JSON.stringify(['C:\\Users\\KAPPAL~1', 'D:\\Profiles\\KAPPAL~1', 'D:\\Profiles\\kappa lambda']), `${j.length} aliases`);
        const unc = windowsHomeAliases('\\\\srv\\share\\kappa lambda', ['\\\\srv\\share\\KAPPAL~1\\Temp', '\\\\?\\UNC\\srv\\share\\KAPPAL~1\\Temp'], jReal);
        check('LOG-home-alias: a UNC home keeps its leading separators', JSON.stringify(unc) === JSON.stringify(['\\\\srv\\share\\KAPPAL~1']), `${unc.length} aliases`);
        const ext = windowsHomeAliases(jHome, ['\\\\?\\C:\\Users\\KAPPAL~1\\Temp'], jReal);
        check('LOG-home-alias: a \\\\?\\ temp path is read without its prefix', JSON.stringify(ext) === JSON.stringify(['C:\\Users\\KAPPAL~1', 'D:\\Profiles\\kappa lambda']), `${ext.length} aliases`);
        const d = sub('home-alias-unc');
        const log = new LogFile(d, { home: '\\\\srv\\share\\kappa lambda', homeAliases: unc });
        log.line('mkdtemp \\\\srv\\share\\KAPPAL~1\\Temp\\x: EPERM');
        log.line('mkdtemp //srv/share/KAPPAL~1/Temp/x: EPERM');
        log.close();
        const txt = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
        check('LOG-home-alias: a UNC alias leaves no part of the user name in the file', !/KAPPA|lambda/i.test(txt) && txt.includes(' mkdtemp ~\\Temp\\x: EPERM\n'));
        // A junction home whose temp directories run under the home itself (TEMP=C:\Users\<name>\AppData\Local\Temp): its target is an
        // alias all the same, since a realpath of a file under the home names it.
        const oReal = (p: string) => p.toUpperCase() === 'C:\\USERS\\OMICRON PI' ? 'D:\\Profiles\\omicron pi' : p;
        const tgt = windowsHomeAliases('C:\\Users\\omicron pi', ['C:\\Users\\omicron pi\\AppData\\Local\\Temp'], oReal);
        check('LOG-home-alias: a junction target is an alias with TEMP under the home', JSON.stringify(tgt) === JSON.stringify(['D:\\Profiles\\omicron pi']), `${tgt.length} aliases`);
        const dt = sub('home-alias-target');
        const lt = new LogFile(dt, { home: 'C:\\Users\\omicron pi', homeAliases: tgt });
        lt.line('open D:\\Profiles\\omicron pi\\x: EPERM');
        lt.close();
        const tt = fs.readFileSync(path.join(dt, 'eve-cyno.log'), 'utf8');
        check('LOG-home-alias: a junction target leaves no part of the user name in the file', !/omicron|pi\\/i.test(tt) && tt.includes(' open ~\\x: EPERM\n'));
      }
      const d = sub('home-alias');
      const log = new LogFile(d, { home, homeAliases: aliases });
      for (const l of [
        'mkdtemp C:\\Users\\ALPHAB~1\\AppData\\Local\\Temp\\eve-cyno-claude-x: EPERM',
        'mkdtemp C:/Users/ALPHAB~1/AppData/Local/Temp/eve-cyno-claude-x: EPERM',
        'err="mkdtemp C:\\\\Users\\\\ALPHAB~1\\\\AppData\\\\Local\\\\Temp"',
        'at f (file:///C:/Users/ALPHAB%7E1/AppData/Local/Temp/x.mjs:1:2)',
        'at f (file:///C:/Users/ALPHAB~1/AppData/Local/Temp/x.mjs:1:2)',
        'cwd C:\\Users\\alpha beta failed',
      ]) log.line(l);
      log.close();
      const txt = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
      check('LOG-home-alias: no short name and no part of the user name in the file (plain, slashes, doubled backslash, file:)', !/ALPHAB|alpha|beta/i.test(txt));
      check('LOG-home-alias: the alias leaves the home marker and the tail', txt.includes(' mkdtemp ~\\AppData\\Local\\Temp\\eve-cyno-claude-x: EPERM\n') && txt.includes('file:///~/AppData/Local/Temp/x.mjs:1:2'));
    }
    // FATAL text: name, code, message and the stack, each through the home scrubber only.
    const scrub = homeScrubber('/home/bob', false);
    const err = Object.assign(new Error('ENOENT: open /home/bob/x.json'), { code: 'ENOENT' });
    err.stack = 'Error: ENOENT: open /home/bob/x.json\n    at f (/home/bob/app/main.js:10:5)\n    at g (node:internal/x:1:1)';
    const se = safeError(err, scrub);
    check('LOG-safe-error: name, code, message and the stack are kept, home scrubbed', se.startsWith('Error ENOENT: ENOENT: open ~/x.json') && se.includes('at f (~/app/main.js:10:5)') && se.includes('node:internal/x:1:1') && !se.includes('bob'), se);
    check('LOG-safe-error: a {code, message} rejection renders both', safeError({ code: 'bad_thing', message: 'oops at /home/bob/z' }, scrub) === 'bad_thing: oops at ~/z', safeError({ code: 'bad_thing', message: 'oops at /home/bob/z' }, scrub));
    // The scrubber also runs before punctuation (Go's PathError shape), never into a longer name.
    const pun = homeScrubber('/home/al', false);
    for (const p of [':', ',', ')', '.', ';', ']']) check(`LOG-home-punct: /home/al${p} is scrubbed`, pun(`open /home/al${p} x`) === `open ~${p} x`, pun(`open /home/al${p} x`));
    check('LOG-home-punct: Go PathError shape', pun('open /home/al: permission denied') === 'open ~: permission denied');
    check('LOG-home-punct: longer names stay (digit, underscore, dash, letter)', ['/home/al1', '/home/al_x', '/home/al-x', '/home/alé'].every(x => pun(x) === x));
    // safeError never throws: a non-string stack and throwing getters.
    const weird = Object.assign(new Error('boom'), { stack: 42 as unknown as string });
    check('LOG-safe-error: a non-string stack does not throw', typeof safeError(weird, scrub) === 'string' && safeError(weird, scrub).startsWith('Error: boom'), safeError(weird, scrub));
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'message', { get() { throw new Error('getter'); } });
    Object.defineProperty(hostile, 'stack', { get() { throw new Error('getter'); } });
    let hostileOut = '';
    try { hostileOut = safeError(hostile, scrub); } catch { hostileOut = 'THREW'; }
    check('LOG-safe-error: throwing getters do not throw', hostileOut === 'non-error', hostileOut);
    check('LOG-safe-error: a string and an unknown value', !safeError('plain /home/bob/x', scrub).includes('bob') && safeError('plain /home/bob/x', scrub).startsWith('plain ') && safeError(42, scrub) === 'non-error', safeError('plain /home/bob/x', scrub));
  }
  // LOG-timestamp
  {
    const d = sub('ts');
    const log = new LogFile(d);
    log.line('one');
    log.line('two\nthree');
    log.close();
    const lines = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8').split('\n').filter(Boolean);
    check('LOG-timestamp: every line starts with an ISO-8601 UTC time', lines.length === 3 && lines.every(l => ISO.test(l)), lines.join(' | '));
    check('LOG-timestamp: text follows after one space', lines[0]?.endsWith(' one') === true && lines[2]?.endsWith(' three') === true);
  }
  // LOG-cynod-prefix and console tee
  {
    const d = sub('tee');
    const log = new LogFile(d);
    const seen: string[] = [];
    const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    console.log = (...a: unknown[]) => { seen.push('log ' + a.join(' ')); };
    console.info = console.warn = console.error = console.debug = console.log;
    const restore = teeConsole(log);
    console.log('hello %s', 'world');
    console.error('bad', 42);
    console.warn('careful\nsecond');
    console.log('request failed x-api-key: sk-ant-api03-LEAKYLEAKYLEAKY0123456789 for %s', 'plugin');
    restore();
    console.log('after restore');
    Object.assign(console, orig);
    log.close();
    const txt = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
    check('LOG-tee: console output reaches the file', txt.includes(' hello world\n') && txt.includes(' bad 42\n') && txt.includes(' second\n'), txt);
    check('LOG-tee: the original output is kept', seen.includes('log hello world') && seen.includes('log bad 42'), seen.join('|'));
    check('LOG-tee: the original output carries the same redacted text as the file, not the secret', !seen.join('|').includes('LEAKYLEAKY') && !txt.includes('LEAKYLEAKY') && seen.some(l => l.includes('x-api-key') && l.includes('for plugin')), seen.join('|'));
    check('LOG-tee: restore stops the tee', !txt.includes('after restore') && seen.includes('log after restore'));
  }
  // LOG-write-failure-silent: a file where the directory should be, then a deleted directory.
  {
    const blocked = sub('blocked');
    fs.writeFileSync(blocked, 'not a dir');
    let threw = false;
    try { const log = new LogFile(path.join(blocked, 'logs')); log.line('a'); log.line('b'); log.close(); } catch { threw = true; }
    check('LOG-write-failure-silent: an unusable directory never throws', !threw);
    const d = sub('gone');
    const log = new LogFile(d);
    log.line('first');
    fs.rmSync(d, { recursive: true, force: true });
    try { log.line('second'); } catch { threw = true; }
    check('LOG-write-failure-silent: a deleted directory never throws', !threw);
    log.line('third');
    const txt = fs.existsSync(path.join(d, 'eve-cyno.log')) ? fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8') : '';
    check('LOG-write-failure-silent: the log recovers on a later line', txt.includes(' third'), txt);
    log.close();
    log.line('after close');
    check('LOG-close: a line after close is dropped', !fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8').includes('after close'));
    const t2 = tee2();
    check('LOG-write-failure-silent: console.error through a broken log does not throw', t2);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function tee2(): boolean {
  const blocked = sub('blocked');
  const log = new LogFile(path.join(blocked, 'logs'));
  const e = console.error;
  console.error = () => {};
  const restore = teeConsole(log);
  let ok = true;
  try { console.error('x'); } catch { ok = false; }
  restore();
  console.error = e;
  return ok;
}


// LF-redact: API keys never reach the file; ordinary words that look alike stay.
{
  const d = sub('redact');
  const log = new LogFile(d);
  log.line('x-api-key: sk-ant-api03-AAAAAAAAAAAA');
  log.line('Authorization: Bearer abc.def');
  log.line('key sk-proj-0123456789abcdefgh here');
  log.line('{"api_key":"zz"}');
  log.line('ask-me sk-1');
  log.close();
  const txt = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
  const gone = ['sk-ant-api03', 'AAAAAAAAAAAA', 'abc.def', 'sk-proj', '0123456789abcdefgh', '"zz"'].every(v => !txt.includes(v));
  check('LF-redact: each key shape becomes <redacted> and no value is left', gone && (txt.match(/<redacted>/g) ?? []).length === 4, txt);
  check('LF-redact: ask-me and sk-1 stay', txt.includes('ask-me sk-1'), txt);
}
check('LF-redact-exact-first: exact strings go before the patterns, longest first', redactSecrets('k: mykey+sk-abcdefghijklmnopqrst', ['mykey+sk-abcdefghijklmnopqrst']) === 'k: <redacted>' && redactSecrets('abcd', ['ab', 'abcd']) === '<redacted>' && redactSecrets('abc', ['']) === 'abc');
{
  const V = 'k1secretvalue';
  const shapes = [
    '{\\"x-api-key\\":\\"' + V + '\\"}', '{\\"api_key\\":\\"' + V + '\\"}', "{ apiKey: '" + V + "' }", "Map(1) { 'x-api-key' => '" + V + "' }",
    'bearer ' + V, '"X-Api-Key": "' + V + '"', 'x-api-key=' + V, 'X-API-KEY: ' + V, '{"api_key":"' + V + '"}',
  ];
  for (const sh of shapes) {
    const r = redactSecrets(sh);
    check('LF-redact-shapes: ' + sh.slice(0, 18), !r.includes(V) && r.includes('<redacted>') && !r.includes('<redacted>>'), r);
  }
  check('LF-redact-shapes: only the value goes', redactSecrets("Map(1) { 'x-api-key' => 'k1' }") === "Map(1) { 'x-api-key' => '<redacted>' }");
  for (const adv of ['x-api-key' + ' '.repeat(MiB), 'Bearer' + ' '.repeat(MiB), '"api_key"' + ':'.repeat(MiB), "'" .repeat(MiB), '\\"x-api-key\\":'.repeat(50000), 'sk-' + 'a'.repeat(MiB)]) {
    const t0 = Date.now();
    redactSecrets(adv);
    check('LF-redact-redos: 1 MiB input stays fast', Date.now() - t0 < 500, String(Date.now() - t0));
  }
}
check('LF-redact-exact', redactSecrets('a Q9xQ9x b Q9xQ9x', ['Q9xQ9x']) === 'a <redacted> b <redacted>');

// LOG-electron-warning-scrub: in Electron's own warnings every URL keeps at most its scheme; other text and other lines stay.
{
  const P = '(node:4242) electron: ';
  const HINT = '\n(Use `electron --trace-warnings ...` to show where the warning was created)';
  const cases: [string, string, string][] = [
    // Electron's fixed shape: "Failed to load URL: " + spec + " with error: " + code. The spec is one URL that may hold
    // spaces (data:, about: and javascript: URLs keep them); everything after its scheme up to the last " with error: " goes.
    ['a data: URL', P + 'Failed to load URL: data:text/html,<b>90000001</b> with error: ERR_INVALID_URL',
      P + 'Failed to load URL: data:<redacted> with error: ERR_INVALID_URL'],
    ['a data: URL with spaces', P + 'Failed to load URL: data:text/html,<p>Pilot One</p> secret with error: ERR_BLOCKED_BY_CSP',
      P + 'Failed to load URL: data:<redacted> with error: ERR_BLOCKED_BY_CSP'],
    ['a data: URL with spaces, then the hint line', P + 'Failed to load URL: data:text/html,<p>Pilot One</p> secret with error: ERR_BLOCKED_BY_CSP' + HINT,
      P + 'Failed to load URL: data:<redacted> with error: ERR_BLOCKED_BY_CSP' + HINT],
    ['an about: URL with spaces', P + 'Failed to load URL: about:blank#Pilot One secret with error: ERR_ABORTED',
      P + 'Failed to load URL: about:<redacted> with error: ERR_ABORTED'],
    ['a javascript: URL with spaces', P + "Failed to load URL: javascript:alert('Pilot One'); void 'secret' with error: ERR_BLOCKED_BY_CLIENT",
      P + 'Failed to load URL: <redacted> with error: ERR_BLOCKED_BY_CLIENT'], // javascript: is not a kept scheme (below)
    ['a blob: URL', P + 'Failed to load URL: blob:https://h/uuid-1 with error: ERR_FAILED',
      P + 'Failed to load URL: blob:<redacted> with error: ERR_FAILED'],
    ['a spec that holds " with error: " goes whole (the last one is Electron\'s)',
      P + 'Failed to load URL: data:text/html,Pilot with error: ERR_SPOOF One secret with error: ERR_BLOCKED_BY_CSP',
      P + 'Failed to load URL: data:<redacted> with error: ERR_BLOCKED_BY_CSP'],
    ['a spec that ends in " with error: <CODE>" goes whole',
      P + 'Failed to load URL: data:text/html,Pilot One with error: ERR_SPOOF with error: ERR_ABORTED',
      P + 'Failed to load URL: data:<redacted> with error: ERR_ABORTED'],
    ['a URL inside the spec goes with it', P + 'Failed to load URL: https://a.example/p?x=1 from http://b.example:8080/q#t with error: ERR_ABORTED',
      P + 'Failed to load URL: https://<redacted> with error: ERR_ABORTED'],
    // A first line in that shape never falls back to one URL per token: the spec goes up to the last " with error: " when a
    // single token (the code, possibly empty) follows it, otherwise to the end of the line. With no scheme the whole spec goes.
    ['an empty error code', P + 'Failed to load URL: data:text/html,<p>Pilot One</p> secret with error: ',
      P + 'Failed to load URL: data:<redacted> with error: '],
    ['an error code outside [A-Z0-9_]', P + 'Failed to load URL: data:text/html,Pilot One secret with error: net::ERR_FAILED',
      P + 'Failed to load URL: data:<redacted> with error: net::ERR_FAILED'],
    ['a trailing \\r', P + 'Failed to load URL: about:blank#Pilot One secret with error: ERR_ABORTED\r',
      P + 'Failed to load URL: about:<redacted> with error: ERR_ABORTED\r'],
    ['a trailing \\r, then the hint line', P + 'Failed to load URL: about:blank#Pilot One secret with error: ERR_ABORTED\r' + HINT,
      P + 'Failed to load URL: about:<redacted> with error: ERR_ABORTED\r' + HINT],
    ['text after the error code: the rest of the line goes',
      P + 'Failed to load URL: data:text/html,Pilot One secret with error: ERR_FAILED (Pilot)',
      P + 'Failed to load URL: data:<redacted>'],
    ['no scheme', P + 'Failed to load URL: Pilot One secret with error: ERR_INVALID_URL',
      P + 'Failed to load URL: <redacted> with error: ERR_INVALID_URL'],
    ['no scheme, no suffix', P + 'Failed to load URL: Pilot One secret', P + 'Failed to load URL: <redacted>'],
    ['a first line without the suffix goes to its end', P + 'Failed to load URL: http://h/p?x=1 then more',
      P + 'Failed to load URL: http://<redacted>'],
    ['a quoted spec has no scheme', P + `Failed to load URL: "http://h/p?token=abc" or 'file:///home/x/y' with error: ERR_FAILED`,
      P + 'Failed to load URL: <redacted> with error: ERR_FAILED'],
    ['two URLs in another electron warning', P + 'Navigation to https://a.example/p?x=1 from http://b.example:8080/q#t was blocked',
      P + 'Navigation to https://<redacted> from http://<redacted> was blocked'],
    ['blob: and about: URLs in another electron warning', P + 'Frame blob:https://h/uuid-1 or about:blank#id=1 failed',
      P + 'Frame blob:<redacted> or about:<redacted> failed'],
    ['a --trace-warnings frame line after the first line is scrubbed per URL',
      P + 'Failed to load URL: data:text/html,Pilot One with error: ERR_FAILED\n    at https://h/x.js?id=1:1:1',
      P + 'Failed to load URL: data:<redacted> with error: ERR_FAILED\n    at https://<redacted>'],
    ['a URL in quotes keeps its quotes', P + `Navigation to "http://h/p?token=abc" or 'file:///home/x/y' was blocked`,
      P + `Navigation to "http://<redacted>" or 'file://<redacted>' was blocked`],
    // With no closing quote on the line nothing says where the URL ends (it may hold spaces): it goes to the end of the line.
    ['an unclosed quote: the URL goes to the end of the line', P + 'Navigation to "http://h/p?token=abc was blocked',
      P + 'Navigation to "http://<redacted>'],
    ["the error code and Node's hint line stay", P + 'Failed to load URL: http://127.0.0.1:43759/f.html with error: ERR_BLOCKED_BY_CSP' + HINT,
      P + 'Failed to load URL: http://<redacted> with error: ERR_BLOCKED_BY_CSP' + HINT],
    // Only a real scheme stays (http, https, file, data, blob, about, chrome, devtools, ws, wss, ftp), lower-cased: any other
    // scheme-shaped word is text a plugin chose, and goes whole with the rest of the URL.
    ['a spec whose scheme a plugin chose goes whole', P + 'Failed to load URL: pilot:Pilot One secret with error: ERR_ABORTED',
      P + 'Failed to load URL: <redacted> with error: ERR_ABORTED'],
    ['a spec whose scheme-like word holds no colon goes whole', P + 'Failed to load URL: pilot//x with error: ERR_ABORTED',
      P + 'Failed to load URL: <redacted> with error: ERR_ABORTED'],
    ['a kept scheme is lower-cased', P + 'Failed to load URL: HTTPS://h/x with error: ERR_ABORTED', P + 'Failed to load URL: https://<redacted> with error: ERR_ABORTED'],
    ['every real scheme stays', P + 'Frames http://a https://a file:///a data:a blob:a about:a chrome://a devtools://a ws://a wss://a ftp://a',
      P + 'Frames http://<redacted> https://<redacted> file://<redacted> data:<redacted> blob:<redacted> about:<redacted> chrome://<redacted> devtools://<redacted> ws://<redacted> wss://<redacted> ftp://<redacted>'],
    ['a plugin-chosen scheme in another electron warning goes whole', P + 'Frame pilot:secret or "eve:Pilot" failed', P + 'Frame <redacted> or "<redacted>" failed'],
    // Every Node process warning, not only Electron's, and also one a helper process printed (main logs its stderr behind its tag):
    // URLs as above, and a target a Node error names (address:port, IPv4 and IPv6 addresses, the name after an errno code) goes.
    ['a Node warning: its URL keeps only the scheme', '(node:1) Warning: something at http://x/y?id=1', '(node:1) Warning: something at http://<redacted>'],
    ['a deprecation that quotes a URL (DEP0170)', '(node:1) [DEP0170] DeprecationWarning: The URL http://secret.example:x/ is invalid. Future versions of Node.js will throw an error.',
      '(node:1) [DEP0170] DeprecationWarning: The URL http://<redacted> is invalid. Future versions of Node.js will throw an error.'],
    ["an unhandled rejection names the target Node's connect failed on", '(node:1) UnhandledPromiseRejectionWarning: Error: connect ECONNREFUSED 10.0.0.5:8443\n    at TCPConnectWrap.afterConnect [as oncomplete] (/app/dist/x.js:12:5)',
      '(node:1) UnhandledPromiseRejectionWarning: Error: connect ECONNREFUSED <redacted>\n    at TCPConnectWrap.afterConnect [as oncomplete] (/app/dist/x.js:12:5)'],
    ['a name the resolver did not find', '(node:1) UnhandledPromiseRejectionWarning: Error: getaddrinfo ENOTFOUND secret.example',
      '(node:1) UnhandledPromiseRejectionWarning: Error: getaddrinfo ENOTFOUND <redacted>'],
    ['EAI_AGAIN and a DNS query timeout', '(node:1) Warning: getaddrinfo EAI_AGAIN secret.example; queryA ETIMEOUT other.example',
      '(node:1) Warning: getaddrinfo EAI_AGAIN <redacted>; queryA ETIMEOUT <redacted>'],
    ['an IPv6 target and a local address', '(node:1) Warning: connect ECONNREFUSED ::1:8443 - Local (fe80::1%eth0:51515) [2001:db8::5]:443',
      '(node:1) Warning: connect ECONNREFUSED <redacted> - Local (<redacted>) <redacted>'],
    ['an address in text, with and without a port', '(node:1) Warning: listen EADDRINUSE: address already in use 10.0.0.5:8443, from 192.0.2.7.',
      '(node:1) Warning: listen EADDRINUSE: address already in use <redacted>, from <redacted>.'],
    ['a host:port in text', '(node:1) Warning: proxy secret.example:8443 or localhost:3000. refused',
      '(node:1) Warning: proxy <redacted> or <redacted>. refused'],
    ['a quoted URL in an Electron load rejection', "(node:1) UnhandledPromiseRejectionWarning: Error: ERR_CONNECTION_REFUSED (-102) loading 'http://10.0.0.5:8443/p?x=1'",
      "(node:1) UnhandledPromiseRejectionWarning: Error: ERR_CONNECTION_REFUSED (-102) loading 'http://<redacted>'"],
    ['a warning a helper process printed', '[egress] (node:7) Warning: connect ECONNREFUSED 10.0.0.5:8443 via http://secret.example/',
      '[egress] (node:7) Warning: connect ECONNREFUSED <redacted> via http://<redacted>'],
    ['a deprecation without a target stays', '(node:1) [DEP0005] DeprecationWarning: Buffer() is deprecated due to security and usability issues. Please use the Buffer.alloc(), Buffer.allocUnsafe(), or Buffer.from() methods instead.',
      '(node:1) [DEP0005] DeprecationWarning: Buffer() is deprecated due to security and usability issues. Please use the Buffer.alloc(), Buffer.allocUnsafe(), or Buffer.from() methods instead.'],
    ['MaxListeners stays', '(node:1) MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 error listeners added to [Socket]. MaxListeners is 10. Use emitter.setMaxListeners() to increase limit',
      '(node:1) MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 error listeners added to [Socket]. MaxListeners is 10. Use emitter.setMaxListeners() to increase limit'],
    ['frames keep their file, line and column', '(node:1) Warning: x\n    at f (/app/dist/main.js:12:5)\n    at C:\\app\\abc.js:1:2\n    at g (main.js:3:4)',
      '(node:1) Warning: x\n    at f (/app/dist/main.js:12:5)\n    at C:\\app\\abc.js:1:2\n    at g (main.js:3:4)'],
    // Full-form IPv6 (no ::), with Node's unbracketed "Local (<address>:<port>)" port and a bracketed one, also in a frame line.
    ['a full-form IPv6 address with a port', '(node:1) Warning: x - Local (2001:1234:5678:1234:5678:1234:5678:1234:51515)', '(node:1) Warning: x - Local (<redacted>)'],
    ['a full-form IPv6 address, bare and bracketed', '(node:1) Warning: peer 2001:db8:1:2:3:4:5:6 or [2001:1234:5678:9abc:5678:1234:5678:1234]:443 refused',
      '(node:1) Warning: peer <redacted> or <redacted> refused'],
    ['a full-form IPv6 address in a frame line', '(node:1) Warning: x\n    at f (2001:1234:5678:1234:5678:1234:5678:1234:51515)', '(node:1) Warning: x\n    at f (<redacted>)'],
    // A frame line keeps only a code location: node:, a drive letter, a file: URL or path with line and column, <anonymous>, index N.
    // A scheme a plugin chose, a host name or an address in the location goes.
    ['a frame with a plugin-chosen scheme', '(node:1) Warning: x\n    at eve:Pilot_One_secret', '(node:1) Warning: x\n    at <redacted>'],
    ['a tab-indented frame with a scheme and a host', '(node:1) Warning: x\n\tat pilot:secret.example/x', '(node:1) Warning: x\n\tat <redacted>'],
    ['a frame whose location is a host name', '(node:1) Warning: x\n    at f (secret.example)', '(node:1) Warning: x\n    at f (<redacted>)'],
    ['a frame whose location names a host after // or \\\\', '(node:1) Warning: x\n    at f (//secret.example/x)\n    at \\\\secret\\share\\x.js\n    at g (/app/x.js)',
      '(node:1) Warning: x\n    at f (<redacted>)\n    at <redacted>\n    at g (/app/x.js)'],
    ['a frame whose location holds spaces', "(node:1) Warning: x\n    at f (eve:Pilot One's secret)\r", '(node:1) Warning: x\n    at f (<redacted>)\r'],
    ['an IDN host:port in a frame', '(node:1) Warning: x\n    at f (sécret.example:8443)', '(node:1) Warning: x\n    at f (<redacted>)'],
    ['code locations stay', '(node:1) Warning: x\n    at f (file:///app/main.js:12:5)\n    at internalConnectMultiple (node:net:1139:18)\n    at async Promise.all (index 0)\n    at new Promise (<anonymous>)\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1595:16)',
      '(node:1) Warning: x\n    at f (file:///app/main.js:12:5)\n    at internalConnectMultiple (node:net:1139:18)\n    at async Promise.all (index 0)\n    at new Promise (<anonymous>)\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1595:16)'],
    // IPv4 with an unusual tail, IDN host:port, errno codes followed by other whitespace or markup, host names after "host" and in TLS.
    ['an IPv4 address before a colon, a long port or another colon', '(node:1) Warning: from 10.0.0.5: refused, 10.0.0.6:123456 or 10.0.0.7:8443:extra',
      '(node:1) Warning: from <redacted>: refused, <redacted> or <redacted>:extra'],
    ['an IDN host:port', '(node:1) Warning: proxy 例え.テスト:8443 or sécret.example:8443 refused', '(node:1) Warning: proxy <redacted> or <redacted> refused'],
    ['an errno code before a tab, two spaces or markup', '(node:1) Warning: getaddrinfo ENOTFOUND\tsecret.example; ENOTFOUND  a.example; ENOTFOUND <x>b.example',
      '(node:1) Warning: getaddrinfo ENOTFOUND\t<redacted>; ENOTFOUND  <redacted>; ENOTFOUND <redacted>'],
    ['a host name after "host" or "hostname:"', "(node:1) Warning: connect to host secret.example failed, hostname: 'a.example'", "(node:1) Warning: connect to host <redacted> failed, hostname: '<redacted>'"],
    ['a host word before no dotted name stays', '(node:1) Warning: the host process exited', '(node:1) Warning: the host process exited'],
    // The properties of an error or object dump that name a target (Node prints them on continuation lines, or inline for a short object).
    ['the target properties of a dump', "(node:1) Warning: lookup failed\n  hostname: 'secrethost',\n  port: 8443\n  address: \"10.0.0.5\",\n  path: '/run/secret sock\n  code: 'ENOTFOUND'",
      "(node:1) Warning: lookup failed\n  hostname: '<redacted>',\n  port: <redacted>\n  address: \"<redacted>\",\n  path: '<redacted>\n  code: 'ENOTFOUND'"],
    ['inline and JSON properties, a URL object\'s fields', '(node:1) Warning: x { host: `secrethost`, localPort: 51515 } {"host":"secrethost","port":8443} URL { pathname: \'/p\', search: \'?q=1\', password: \'pw\' }',
      '(node:1) Warning: x { host: `<redacted>`, localPort: <redacted> } {"host":"<redacted>","port":<redacted>} URL { pathname: \'<redacted>\', search: \'<redacted>\', password: \'<redacted>\' }'],
    ['a key inside a longer name, after a dot, or in a frame location stays', '(node:1) Warning: myhost: a, x.port: 1, ipv6: no\n    at Object.path (node:path:12:3)\n    at f (/app/url:1:2)',
      '(node:1) Warning: myhost: a, x.port: 1, ipv6: no\n    at Object.path (node:path:12:3)\n    at f (/app/url:1:2)'],
    ["TLS names the host, the cert's altnames and its CN", "(node:1) Warning: Hostname/IP does not match certificate's altnames: Host: secret.example. is not in the cert's altnames: DNS:other.example, DNS:b.example; Host: c.example. is not cert's CN: c.example",
      "(node:1) Warning: Hostname/IP does not match certificate's altnames: Host: <redacted> is not in the cert's altnames: <redacted>, <redacted>; Host: <redacted> is not cert's CN: <redacted>"],
    ['a quoted URL with spaces goes up to its closing quote', "(node:1) UnhandledPromiseRejectionWarning: Error: ERR_FAILED (-2) loading 'eve-cyno-plugin://acme/Pilot One/secret page.html' or 'http://h/Pilot One secret'",
      "(node:1) UnhandledPromiseRejectionWarning: Error: ERR_FAILED (-2) loading '<redacted>' or 'http://<redacted>'"],
    // Not targets: an all-capitals word that is no errno code, a version, a non-address, and the bracket that closes a URL.
    ['a capitals word that is no errno code stays', '(node:1) Warning: EVENT emitter leak, EPERM denied', '(node:1) Warning: EVENT emitter leak, EPERM denied'],
    ['a version stays', '(node:1) Warning: version 1.2.3.4, v1.2.3.4, 1.2.3.400 and section 3.2.1.4: stay', '(node:1) Warning: version 1.2.3.4, v1.2.3.4, 1.2.3.400 and section 3.2.1.4: stay'],
    ['the bracket after a URL stays', '(node:1) Warning: x (pilot:secret) y [eve:x] <http://h/x> z', '(node:1) Warning: x (<redacted>) y [<redacted>] <http://<redacted>> z'],
    // A version word shields only a bare dotted quad of single digits (version 1.2.3.4); an address with a port is never a version.
    ['a version word never shields an address with a port', '(node:1) Warning: Electron 10.0.0.5:8443 refused, chrome 192.168.1.10:9222, node 10.0.0.5:8443, version 1.2.3.4:5',
      '(node:1) Warning: Electron <redacted> refused, chrome <redacted>, node <redacted>, version <redacted>'],
    ['after a version word only single-digit parts make a version', '(node:1) Warning: release 10.0.0.5, version 10.0.0.5, build 1.2.3.4, section 3.2.1.4: x, version 1.2.3.4:5x',
      '(node:1) Warning: release <redacted>, version <redacted>, build 1.2.3.4, section 3.2.1.4: x, version <redacted>:5x'],
    // A frame location after // or \\ (a host) or with a scheme other than node: and file:/// goes, also with line and column.
    ['a frame location after // or \\\\ goes, also with line and column', '(node:1) Warning: x\n    at f (//secret.example/x.js:1:2)\n    at f (\\\\secret-host\\share\\x.js:1:2)\n    at //secret.example/x.js:1:2',
      '(node:1) Warning: x\n    at f (<redacted>)\n    at f (<redacted>)\n    at <redacted>'],
    ['a frame location with a plugin-chosen scheme goes, also with line and column', '(node:1) Warning: x\n    at pilot:Pilot_One:1:2\n    at f (pilot://secret.example/x.js:1:2)\n    at f (file://secret-host/share/x.js:1:2)\n    at f (file:////secret-host/x.js:1:2)',
      '(node:1) Warning: x\n    at <redacted>\n    at f (<redacted>)\n    at f (file://<redacted>)\n    at f (file://<redacted>)'],
    ['a relative frame location stays only when it names a script', '(node:1) Warning: x\n    at f (secret.example:1:2)\n    at secret-host:1:2\n    at f (Pilot One:1:2)\n    at g (main.js:3:4)\n    at h (evalmachine.<anonymous>:1:2)',
      '(node:1) Warning: x\n    at f (<redacted>)\n    at <redacted>\n    at f (<redacted>)\n    at g (main.js:3:4)\n    at h (evalmachine.<anonymous>:1:2)'],
    // The function name goes when it holds a colon, a parenthesis, a slash or a backslash (a location or a scheme of its own).
    ['a function name that holds a location or a scheme goes', "(node:1) Warning: x\n    at f (secret.example) (/app/x.js:1:2)\n    at eve:Pilot One's secret (index 0)\n    at secret.example/x (/app/x.js:1:2)",
      '(node:1) Warning: x\n    at <redacted> (/app/x.js:1:2)\n    at <redacted> (index 0)\n    at <redacted> (/app/x.js:1:2)'],
    ['an eval frame keeps its code locations and loses a host', '(node:1) Warning: x\n    at eval (eval at <anonymous> (//secret.example/x.js:1:2), <anonymous>:1:1)\n    at eval (eval at pilot:x (/app/x.js:1:2), secret.example:1:1)',
      '(node:1) Warning: x\n    at eval (eval at <anonymous> (<redacted>), <anonymous>:1:1)\n    at eval (eval at <redacted> (/app/x.js:1:2), <redacted>)'],
    ['an absolute location with spaces and no line and column goes', '(node:1) Warning: x\n    at f (/app/Pilot One secret)\n    at C:\\Pilot One\\x',
      '(node:1) Warning: x\n    at f (<redacted>)\n    at <redacted>'],
    ['a node: location that is no module name goes', '(node:1) Warning: x\n    at node:Pilot_One_secret:1:2\n    at f (node:secret.example)',
      '(node:1) Warning: x\n    at <redacted>\n    at f (<redacted>)'],
    ['a function name with a hyphen or a quote goes', "(node:1) Warning: x\n    at secret-host.example (/app/x.js:1:2)\n    at Pilot O'Neil (index 0)",
      '(node:1) Warning: x\n    at <redacted> (/app/x.js:1:2)\n    at <redacted> (index 0)'],
    ['real frames keep their locations', '(node:1) Warning: x\n    at fn (/app/dist/main.js:1:2)\n    at f (C:\\Users\\some one\\AppData\\Local\\Programs\\EVE-Cyno\\resources\\app.asar\\dist\\main.js:1:2)\n' +
      '    at Object.<anonymous> (/opt/EVE Cyno/resources/app.asar/dist/main.js:1:2)\n    at f [as g] (node:events:519:28)\n    at f (node:electron/js2c/browser_init:2:113708)\n    at new Promise (<anonymous>)\n' +
      '    at async Promise.all (index 0)\n    at get foo (file:///app/x.mjs:5:32)\n    at f (file:///C:/Users/some%20one/app/x.mjs:1:2)\n    at file:///app/x.mjs:2:48\n    at async file:///app/x.mjs:2:1\n' +
      '    at eval (eval at <anonymous> (/app/x.js:1:2), <anonymous>:1:1)\n    at eval (eval at f (eval at g (file:///app/x.mjs:3:11), <anonymous>:3:4), <anonymous>:1:21)\n    at f (native)\n    at /app/dist/main.js:1:2\n    at f (/app/x.js)\n    at wasm://wasm/0145fffe:wasm-function[0]:0x1e\n    at Module.executeUserEntryPoint [as runMain] (node:internal/modules/run_main:154:5)\n    at eval (eval at g (eval at <anonymous> (/app/x.js:5:7)), <anonymous>:1:7)' +
      '\n    at f (~\\AppData\\x.js:1:2)\n    at f (~/x.js)\n    at f (file:///~/app/x.mjs:1:2)\n    at file://~/app/x.mjs:1:2',
      '(node:1) Warning: x\n    at fn (/app/dist/main.js:1:2)\n    at f (C:\\Users\\some one\\AppData\\Local\\Programs\\EVE-Cyno\\resources\\app.asar\\dist\\main.js:1:2)\n' +
      '    at Object.<anonymous> (/opt/EVE Cyno/resources/app.asar/dist/main.js:1:2)\n    at f [as g] (node:events:519:28)\n    at f (node:electron/js2c/browser_init:2:113708)\n    at new Promise (<anonymous>)\n' +
      '    at async Promise.all (index 0)\n    at get foo (file:///app/x.mjs:5:32)\n    at f (file:///C:/Users/some%20one/app/x.mjs:1:2)\n    at file:///app/x.mjs:2:48\n    at async file:///app/x.mjs:2:1\n' +
      '    at eval (eval at <anonymous> (/app/x.js:1:2), <anonymous>:1:1)\n    at eval (eval at f (eval at g (file:///app/x.mjs:3:11), <anonymous>:3:4), <anonymous>:1:21)\n    at f (native)\n    at /app/dist/main.js:1:2\n    at f (/app/x.js)\n    at wasm://wasm/0145fffe:wasm-function[0]:0x1e\n    at Module.executeUserEntryPoint [as runMain] (node:internal/modules/run_main:154:5)\n    at eval (eval at g (eval at <anonymous> (/app/x.js:5:7)), <anonymous>:1:7)' +
      '\n    at f (~\\AppData\\x.js:1:2)\n    at f (~/x.js)\n    at f (file:///~/app/x.mjs:1:2)\n    at file://~/app/x.mjs:1:2'],
    // A quoted URL whose closing quote is followed by anything but whitespace, punctuation or the end (O'Neil) goes to the end of the line.
    ['a quote inside a quoted URL: the rest of the line goes', "(node:1) UnhandledPromiseRejectionWarning: Error: ERR_FAILED (-2) loading 'eve-cyno-plugin://acme/Pilot O'Neil secret.html'\n    at f (/app/x.js:1:2)",
      "(node:1) UnhandledPromiseRejectionWarning: Error: ERR_FAILED (-2) loading '<redacted>\n    at f (/app/x.js:1:2)"],
    ['a quote inside a quoted URL with a kept scheme, and a trailing \\r', "(node:1) Warning: loading 'http://h/a'b c' or \"pilot:Pilot One\"secret\r\nx \"pilot:Pilot One\"s secret\r",
      "(node:1) Warning: loading 'http://<redacted>\r\nx \"<redacted>\r"],
    // A quoted URL with no closing quote on its line (a line cut at 4 KiB) goes to the end of the line, spaces included.
    ['a quoted URL with no closing quote goes to the end of the line', "(node:1) Warning: loading 'eve-cyno-plugin://a/Pilot One/secret \nx \"pilot:Pilot One secret\r\nnext",
      "(node:1) Warning: loading '<redacted>\nx \"<redacted>\r\nnext"],
    // Node writes " {" after the last frame of an error that has properties of its own: the frame before it is read as any other.
    ['the last frame before a dump\'s properties keeps its location and its " {"', '(node:1) Warning: x\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16) {\n' +
      '    at f (pilot://secret.example/x.js:1:2) {\n    at node:internal/main/run_main_module:33:47 {\n    at Pilot One secret {',
      '(node:1) Warning: x\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16) {\n    at f (<redacted>) {\n    at node:internal/main/run_main_module:33:47 {\n    at <redacted> {'],
    // A dump printed with FORCE_COLOR set: every terminal sequence goes before the passes, so a colour code never hides a value from the
    // property rule or a frame from the frame rule (ESC [ and the 8-bit CSI). An OSC (a hyperlink, a title) goes with its text, also
    // unterminated (to the end of the line). Every other C0 and C1 control and DEL goes too, and so does a lone \r; tabs, \r\n and a
    // trailing \r stay.
    ['colour codes go before the passes', "(node:1) Warning: x\n  hostname: \x1b[32m'secret.example'\x1b[39m,\n  port: \x1b[33m8443\x1b[39m,\n  host: \x9b32msecret.example\x9b39m\n" +
      '\x1b[90m    at f (/app/x.js:1:2)\x1b[39m\n\x1b[90m    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)\x1b[39m {',
      "(node:1) Warning: x\n  hostname: '<redacted>',\n  port: <redacted>,\n  host: <redacted>\n    at f (/app/x.js:1:2)\n    at process.processTicksAndRejections (node:internal/process/task_queues:105:5) {"],
    ['an OSC goes with its text, also unterminated', '(node:1) Warning: see \x1b]8;;http://secret.example/a b\x07link\x1b]8;;\x1b\\ now \x9d8;;pilot:Pilot One\x9clink\n\x1b]0;secret title',
      '(node:1) Warning: see link now link\n'],
    ['other controls go, tabs and line ends stay', '(node:1) Warning: a\x00b\x08c\x7fd\x85e\x1b(Bf\x1b7g\x1b\th\ri\r\nj\r', '(node:1) Warning: abcdefg\thi\r\nj\r'],
    ["a control sequence after Electron's error code goes", P + 'Failed to load URL: data:text/html,Pilot One with error: ERR_ABORTED\x1b]0;secret\x07',
      P + 'Failed to load URL: data:<redacted> with error: ERR_ABORTED'],
    ['a line without the warning prefix stays', '[egress] connect ECONNREFUSED 10.0.0.5:8443', '[egress] connect ECONNREFUSED 10.0.0.5:8443'],
    ['a plain line stays', 'plain https://example.com/x', 'plain https://example.com/x'],
  ];
  const F = P + 'Failed to load URL: ';
  for (const [label, input, want] of cases) {
    const got = scrubElectronWarning(input);
    check(`LOG-electron-warning-scrub: ${label}`, got === want, got);
    if (input.startsWith(F)) check(`LOG-electron-warning-scrub: no part of the spec stays (${label})`, !/Pilot|One|secret/.test(got), got);
  }
  for (const adv of [P + '"a:'.repeat(300000), P + '"' + 'a:'.repeat(400000), P + 'a.'.repeat(400000), P + "'a:/".repeat(250000),
    // Electron's shape with no match at the end: every " with error: " and every scheme-like run is a backtracking point.
    F + 'a:' + ' with error: A'.repeat(80000) + ' x', F + 'a:' + ' with error: ' + 'A'.repeat(MiB) + 'a', F + 'a'.repeat(MiB),
    F + 'a:' + 'x'.repeat(MiB), F + 'a:'.repeat(400000), F + 'a:' + ' with error: A'.repeat(80000) + '\n' + 'x'.repeat(MiB),
    // The branches without a code of [A-Z0-9_]: an empty code, a code with other characters, a trailing \r, text after the
    // code, no scheme, a scheme-like run with no colon, whitespace runs.
    F + 'a:' + ' with error: '.repeat(80000), F + 'a:' + ' with error: net::'.repeat(60000) + 'x', F + ' with error: x\r'.repeat(70000),
    F + ' with error: x'.repeat(75000) + ' y', F + 'Pilot One '.repeat(100000) + 'with error: ', F + 'a+'.repeat(500000) + ' with error: x',
    F + 'a:' + ' '.repeat(MiB) + 'with error: x', F + 'a:' + '\r'.repeat(MiB), F + 'x'.repeat(MiB / 2) + ' with error: ' + 'y'.repeat(MiB / 2)]) {
    // Each input whole and cut below the 64 KiB the passes read, so the passes themselves meet it too.
    for (const [size, a] of [['1 MiB', adv], ['63 KiB', adv.slice(0, 63 * 1024)]] as const) {
      const t0 = Date.now();
      const out = scrubElectronWarning(a);
      // At most the length of the input plus one <redacted> (an empty spec still gets the marker).
      check(`LOG-electron-warning-scrub: ${size} input stays fast`, Date.now() - t0 < 500 && out.length <= a.length + '<redacted>'.length,
        String(Date.now() - t0));
    }
  }
  // The target passes of every Node warning: runs of digits and dots, colons, hex and colons, labels and dots, errno-like words.
  const W = '(node:1) Warning: ';
  for (const [i, adv] of [W + '1.'.repeat(500000), W + '1.1.1.1:'.repeat(130000), W + ':'.repeat(MiB), W + 'f:'.repeat(500000), W + '[::'.repeat(300000),
    W + '(f::'.repeat(250000), W + '::1%'.repeat(250000), W + 'a.'.repeat(500000) + ':', W + 'a-'.repeat(500000) + ':1', W + '(a.b'.repeat(250000) + ':1',
    W + 'a:1:'.repeat(250000), W + 'ENOTFOUND '.repeat(100000), W + 'EAI_'.repeat(250000), W + 'E'.repeat(MiB), W + 'x:9 '.repeat(250000),
    // Newline-dense input (a cost per line, not per byte) and frame lines, which take the location pass.
    W + '\n'.repeat(MiB), W + '\nx'.repeat(MiB / 2), W + '\n    at a:'.repeat(MiB / 10), W + '\n    at f ('.repeat(MiB / 10), W + '\n    at ' + ' ('.repeat(MiB / 2), W + '\n    at ' + ' ('.repeat(MiB / 2) + ')',
    W + '\n    at ' + 'a.'.repeat(MiB / 2), W + 'host '.repeat(MiB / 5), W + 'host a'.repeat(MiB / 6), W + "'a:".repeat(MiB / 3), W + "'a:x ".repeat(MiB / 5),
    W + ')'.repeat(MiB), W + 'a:' + ')'.repeat(MiB) + 'x', W + 'ENOTFOUND ' + ')'.repeat(MiB) + 'x', W + '1.2.3.4:'.repeat(MiB / 8), W + 'f:'.repeat(7) + 'f' + ':1'.repeat(MiB / 2),
    W + '\n    at f (' + ':1'.repeat(MiB / 2) + 'x)', W + '\n    at f (/' + 'a'.repeat(MiB) + ' )', W + '\n    at f (node:' + 'a:'.repeat(MiB / 2) + ')',
    // Frame shapes the location parser walks: nested parentheses, eval origins, a comma run.
    W + '\n    at f ' + '('.repeat(MiB / 2) + ')'.repeat(MiB / 2), W + '\n    at f (' + 'eval at g ('.repeat(MiB / 16) + ')', W + '\n    at eval (' + 'eval at f (x), '.repeat(MiB / 16) + ')',
    W + '\n    at f (' + ', '.repeat(MiB / 2) + ')', W + "'a:'b".repeat(MiB / 5), W + '"a:"'.repeat(MiB / 4),
    // Terminal sequences (stripped before the passes) and quoted URLs with no closing quote.
    W + '\x1b['.repeat(MiB / 2), W + '\x1b[' + '0'.repeat(MiB), W + '\x1b]'.repeat(MiB / 2), W + '\x1b]' + 'a'.repeat(MiB), W + '\x9d'.repeat(MiB), W + '\x1b'.repeat(MiB),
    W + '\r'.repeat(MiB), W + "'a: b".repeat(MiB / 5), W + "'a:" + ' '.repeat(MiB), W + '\n    at f (x) {'.repeat(MiB / 16)].entries()) {
    for (const [size, a] of [['1 MiB', adv], ['63 KiB', adv.slice(0, 63 * 1024)]] as const) {
      const t0 = Date.now();
      scrubElectronWarning(a);
      check(`LOG-node-warning-scrub: ${size} input stays fast`, Date.now() - t0 < 500, `#${i} ${Date.now() - t0} ms`);
    }
  }
  // Each pass runs over the whole text: 4 MiB of empty lines took about 1 s when every line ran its own passes.
  {
    const t0 = Date.now();
    scrubElectronWarning(W + '\n'.repeat(4 * MiB));
    check('LOG-node-warning-scrub: 4 MiB of empty lines stays fast', Date.now() - t0 < 500, `${Date.now() - t0} ms`);
  }
}

// LOG-scrub-fail-closed: the scrub never returns the raw text of a warning. Each input below (over 4 million characters behind a
// target) made one regular expression overflow its backtrack stack (RangeError) and come back unscrubbed; the passes now read only
// the whole lines within the first 64 KiB, and the rest becomes <truncated>.
const FAIL_PREFIX = '(node:1) Warning: connect ECONNREFUSED 10.0.0.5:8443 x-api-key: sk-abc123 ';
const OVERFLOWS: [string, string][] = [
  ['HOST_WORD (a dotted name after host)', FAIL_PREFIX + 'host a' + '.'.repeat(4_300_000)],
  ['HOST_PORT (a letter run)', FAIL_PREFIX + '例'.repeat(4_300_000)],
  ['HOST_PORT (a digit run)', FAIL_PREFIX + '\u0661'.repeat(4_300_000)],
  ['HOST_PORT (labels and dashes)', FAIL_PREFIX + '例-'.repeat(2_150_000)],
  ['FRAME_OR_URL (labels and dots)', FAIL_PREFIX + '例.'.repeat(2_150_000)],
  ['FRAME_OR_URL (digits and dots)', FAIL_PREFIX + '\u0661.'.repeat(2_150_000)],
  ['URL_IN_FRAME (a frame line)', FAIL_PREFIX + '\n    at ' + '例.'.repeat(2_150_000)],
  ['many short lines', FAIL_PREFIX + ('\n' + '例'.repeat(1000)).repeat(4300)],
];
{
  for (const [label, input] of OVERFLOWS) {
    const t0 = Date.now();
    let out: string;
    try { out = scrubElectronWarning(input); } catch (e) { out = `THREW ${(e as Error).name}`; }
    const ms = Date.now() - t0;
    check(`LOG-scrub-fail-closed: ${label}, ${input.length} characters: no throw, no target, bounded, fast`,
      out.startsWith('(node:1) ') && !out.includes('10.0.0.5') && out.length <= 64 * 1024 + 100 && ms < 500, `${ms} ms ${out.slice(0, 100)}`);
  }
  // The whole lines within 64 KiB are scrubbed as usual and the rest becomes one <truncated>; a longer first line goes whole.
  const many = scrubElectronWarning(OVERFLOWS[7][1]);
  check('LOG-scrub-fail-closed: the lines kept are scrubbed, the rest is <truncated>', many.startsWith('(node:1) Warning: connect ECONNREFUSED <redacted> ') && many.endsWith('\n<truncated>') && many.split('\n').length < 70, many.slice(0, 100));
  check('LOG-scrub-fail-closed: a first line over 64 KiB goes whole', scrubElectronWarning(OVERFLOWS[1][1]) === '(node:1) <truncated>', scrubElectronWarning(OVERFLOWS[1][1]).slice(0, 100));
  const big = scrubElectronWarning('(node:1) electron: Failed to load URL: data:text/html,' + 'Pilot '.repeat(20000) + ' with error: ERR_BLOCKED_BY_CSP\n' + '例'.repeat(70000));
  check("LOG-scrub-fail-closed: Electron's long first line keeps its scheme and code, a long rest is <truncated>",
    big === '(node:1) electron: Failed to load URL: data:<redacted> with error: ERR_BLOCKED_BY_CSP\n<truncated>', big.slice(0, 120));
  // A scrub that throws (here a value whose methods are missing) returns the prefix and <redacted>, never the text.
  const odd = { toString: () => FAIL_PREFIX } as unknown as string;
  let r: string;
  try { r = scrubElectronWarning(odd); } catch { r = 'THREW'; }
  check('LOG-scrub-fail-closed: a scrub that throws returns the prefix and <redacted>', r === '(node:1) <redacted>', r);
}

// LOG-process-output-scrub: one line the egress process printed (scrubProcessOutput, egresshost.ts wireEgressProc). A child that has
// FORCE_COLOR in its environment colours an uncaught exception's dump even on a pipe: "  hostname: \x1b[32m'secrethost'\x1b[39m,"
// left the value after <redacted>[32m (the bare-token rule stopped at the '['). The terminal sequences go before the passes.
{
  const cases: [string, string, string][] = [
    ['a coloured string property', "  hostname: \x1b[32m'secrethost'\x1b[39m,", "  hostname: '<redacted>',"],
    ['a coloured number property', '  port: \x1b[33m43759\x1b[39m', '  port: <redacted>'],
    ['a coloured path property', "  path: \x1b[32m'/secret/path'\x1b[39m", "  path: '<redacted>'"],
    ['a coloured address property', "  address: \x1b[32m'10.0.0.5'\x1b[39m,", "  address: '<redacted>',"],
    ['a coloured message', '\x1b[1mError\x1b[22m: connect ECONNREFUSED 10.0.0.5:8443', 'Error: connect ECONNREFUSED <redacted>'],
    ['a coloured frame keeps its location', '\x1b[90m    at emitErrorNT (node:internal/streams/destroy:170:8)\x1b[39m', '    at emitErrorNT (node:internal/streams/destroy:170:8)'],
    ['a coloured last frame keeps its location and its " {"', '\x1b[90m    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)\x1b[39m {',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5) {'],
    ['the last frame keeps its location and its " {"', '    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16) {', '    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16) {'],
    ['the last frame with a target loses it, keeps its " {"', '    at f (pilot://secret.example/x.js:1:2) {', '    at f (<redacted>) {'],
    ["a coloured header of Node's own code stays", '\x1b[31mnode:events:487\x1b[39m', 'node:events:487'],
    ['a quoted URL with no closing quote goes to the end of the line', "x loading 'eve-cyno-plugin://a/Pilot One/secret ", "x loading '<redacted>"],
    ['a quoted URL with its closing quote keeps it', "x loading 'eve-cyno-plugin://a/Pilot One/secret page.html' end", "x loading '<redacted>' end"],
  ];
  for (const [label, input, want] of cases) {
    const got = scrubProcessOutput(input);
    check(`LOG-process-output-scrub: ${label}`, got === want, JSON.stringify(got));
  }
  for (const [i, adv] of ['\x1b['.repeat(MiB / 2), '\x1b]'.repeat(MiB / 2), '\x1b]' + 'a'.repeat(MiB), "'a: b".repeat(MiB / 5), '  host: ' + '\x1b[32m'.repeat(MiB / 5)].entries()) {
    const t0 = Date.now();
    const out = scrubProcessOutput(adv);
    check('LOG-process-output-scrub: 1 MiB input stays fast and bounded', Date.now() - t0 < 500 && out.length <= adv.length + '<redacted>'.length, `#${i} ${Date.now() - t0} ms`);
  }
}

// LOG-electron-warning: Electron reports a frame that failed to load as a process warning, which Node prints through
// console.error. Through a real tee the URL the page chose (host, port, path, query) reaches neither the file nor the
// terminal copy; the warning, the scheme and the error code do.
async function electronWarning(): Promise<void> {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-warn-'));
  const seen: string[] = [];
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  try {
    const log = new LogFile(path.join(d, 'logs'));
    console.log = (...a: unknown[]) => { seen.push(a.join(' ')); };
    console.info = console.warn = console.error = console.debug = console.log;
    const restore = teeConsole(log);
    try {
      process.emitWarning('Failed to load URL: http://127.0.0.1:43759/f.html?id=90000001&token=abc with error: ERR_BLOCKED_BY_CSP', 'electron');
      // A plugin frame of a data: URL blocked by CSP: the spec keeps its spaces, and none of it may follow the scheme.
      process.emitWarning('Failed to load URL: data:text/html,<p>Pilot One</p> secret with error: ERR_BLOCKED_BY_CSP', 'electron');
      // A spec with no scheme and a code outside [A-Z0-9_]: the whole spec goes, the code stays.
      process.emitWarning('Failed to load URL: Pilot One secret with error: net::ERR_FAILED', 'electron');
      // A spec whose scheme a plugin chose goes whole; a plain Node warning and a deprecation lose the target they name.
      process.emitWarning('Failed to load URL: pilot:x with error: ERR_ABORTED', 'electron');
      process.emitWarning('connect ECONNREFUSED 10.0.0.5:8443 via http://secret.example:8443/p');
      process.emitWarning('The URL http://secret.example:x/ is invalid.', { type: 'DeprecationWarning', code: 'DEP0170' });
      await new Promise(r => setImmediate(r)); // Node prints a warning on a later tick
      console.log('plain https://example.com/x');
    } finally {
      restore();
      Object.assign(console, orig);
      log.close();
    }
    const f = path.join(d, 'logs', 'eve-cyno.log');
    const txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    const term = seen.join('\n');
    for (const [where, s] of [['file', txt], ['terminal', term]] as const) {
      check(`LOG-electron-warning: the ${where} keeps the warning, the scheme and the error code`,
        s.includes('Failed to load URL') && s.includes('http://<redacted>') && s.includes('ERR_BLOCKED_BY_CSP'), s);
      const bare = s.replace(/\(node:\d+\)/g, '(node:N)'); // a pid may hold 8443 or 43759
      const left = ['127.0.0.1', '43759', 'f.html', '90000001', 'token=abc', '10.0.0.5', '8443', 'secret.example', 'pilot'].filter(v => bare.includes(v));
      check(`LOG-electron-warning: no part of the URL reaches the ${where}`, left.length === 0, left.join());
      check(`LOG-electron-warning: a data: URL with spaces keeps only its scheme and the error code in the ${where}`,
        /Failed to load URL: data:<redacted> with error: ERR_BLOCKED_BY_CSP\n/.test(s + '\n') && !/Pilot|One|secret/.test(s), s);
      check(`LOG-electron-warning: a spec with no scheme goes whole and the error code stays in the ${where}`,
        /Failed to load URL: <redacted> with error: net::ERR_FAILED\n/.test(s + '\n'), s);
      check(`LOG-electron-warning: a spec whose scheme a plugin chose goes whole in the ${where}`,
        /Failed to load URL: <redacted> with error: ERR_ABORTED\n/.test(s + '\n'), s);
      check(`LOG-node-warning: a Node warning keeps its type and errno code but not its target in the ${where}`,
        /\(node:\d+\) Warning: connect ECONNREFUSED <redacted> via http:\/\/<redacted>\n/.test(s + '\n'), s);
      check(`LOG-node-warning: a deprecation keeps its code and the URL's scheme in the ${where}`,
        /\(node:\d+\) \[DEP0170\] DeprecationWarning: The URL http:\/\/<redacted> is invalid\.\n/.test(s + '\n'), s);
    }
    check('LOG-electron-warning: a plain line with a URL stays unchanged in the file',
      / plain https:\/\/example\.com\/x\n/.test(txt) && seen.includes('plain https://example.com/x'), txt);
  } finally {
    Object.assign(console, orig);
    fs.rmSync(d, { recursive: true, force: true });
  }
}

// LOG-tee-fail-closed: through a real tee, a warning the scrub could not read and a line that cannot be formatted never reach the file
// or the terminal copy raw: the first is scrubbed within its first 64 KiB, the second becomes a fixed placeholder in both.
function teeFailClosed(): void {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-failclosed-'));
  const seen: string[] = [];
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  try {
    const log = new LogFile(path.join(d, 'logs'));
    console.log = (...a: unknown[]) => { seen.push(a.map(String).join(' ')); };
    console.info = console.warn = console.error = console.debug = console.log;
    const restore = teeConsole(log);
    const times: number[] = [];
    try {
      for (const [, input] of OVERFLOWS) { const t0 = Date.now(); console.error(input); times.push(Date.now() - t0); }
      // util.format throws on an inspect hook that throws: the raw arguments (a key and a target) must not follow.
      console.error('x-api-key: sk-abc123 connect ECONNREFUSED 10.0.0.5:8443', { [inspect.custom]() { throw new Error('no'); } });
    } finally {
      restore();
      Object.assign(console, orig);
      log.close();
    }
    const f = path.join(d, 'logs', 'eve-cyno.log');
    const txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    for (const [where, s] of [['file', txt], ['terminal', seen.join('\n')]] as const) {
      const left = ['10.0.0.5', 'sk-abc123'].filter(v => s.includes(v));
      check(`LOG-tee-fail-closed: no raw target or key reaches the ${where}`, left.length === 0, left.join());
      check(`LOG-tee-fail-closed: every long warning reaches the ${where} as its prefix`, (s.match(/\(node:1\) /g) ?? []).length === OVERFLOWS.length, String((s.match(/\(node:1\) /g) ?? []).length));
      check(`LOG-tee-fail-closed: a line that cannot be formatted leaves a fixed placeholder in the ${where}`, s.includes('<console line dropped: it could not be formatted or scrubbed>'), s.slice(-200));
    }
    check('LOG-tee-fail-closed: each long warning takes under 500 ms', times.every(t => t < 500), times.join());
  } finally {
    Object.assign(console, orig);
    fs.rmSync(d, { recursive: true, force: true });
  }
}

async function cynodPrefix(): Promise<void> {
  if (process.platform === 'win32') { console.log('SKIP LOG-cynod-prefix: needs a POSIX shell fixture'); return; }
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-cynod-'));
  try {
    const bin = path.join(d, 'fake-cynod.sh');
    fs.writeFileSync(bin, '#!/bin/sh\necho "esi-cache entries=0" >&2\nexec sleep 5\n', { mode: 0o755 });
    const log = new LogFile(path.join(d, 'logs'));
    // A broken onStderr must read as FAIL, not crash the selftest.
    let thrown = '';
    const onUncaught = (e: Error) => { thrown = e.message; };
    process.on('uncaughtException', onUncaught);
    const c = new Cynod(bin, {}, { onStderr: l => log.line('cynod: ' + l) });
    c.on('error', () => {});
    try {
      await c.start();
      await new Promise(r => setTimeout(r, 400));
    } finally {
      c.stop();
      process.off('uncaughtException', onUncaught);
    }
    log.close();
    const f = path.join(d, 'logs', 'eve-cyno.log');
    const txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    check('LOG-cynod-prefix: a real sidecar stderr line reaches the file with cynod: ', thrown === '' && /Z cynod: esi-cache entries=0\n/.test(txt), thrown || txt);
    await new Promise(r => setTimeout(r, 200));
    const pg = spawnSync('pgrep', ['-f', bin]);
    if (pg.error) console.log('SKIP LOG-cynod-prefix: no leftover check (pgrep is not available)');
    else {
      const left = pg.stdout.toString().trim();
      check('LOG-cynod-prefix: no fixture process is left behind', left === '', left);
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

// LOG-warning-printer: Node prints a process warning through console.error, but it reads console.error once, at the first warning it
// prints, and keeps that function. A warning printed before teeConsole (by Electron's startup, a preload) would send every later
// warning around the tee: raw to the terminal, never to the file. teeConsole takes the printing over. Real child processes, so the
// warnings Node prints and the flags it reads are its own.
function warningPrinter(): void {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-printer-'));
  const lib = JSON.stringify(path.join(__dirname, 'logfile.js'));
  // argv: <logs dir> <tee: "tee" | "none"> <when: "before" | "after" | "never">; "before" prints one warning before the tee, then
  // waits a tick, so Node has read console.error; the target is passed in argv, so only a printed warning can show it.
  const script = `const { LogFile, teeConsole } = require(${lib});
const [dir, tee, first, ip, port] = process.argv.slice(1);
if (first === 'before') process.emitWarning('printed before the tee');
setImmediate(() => {
  const log = tee === 'tee' ? new LogFile(dir) : undefined;
  if (log) teeConsole(log);
  process.emitWarning('connect ECONNREFUSED ' + ip + ':' + port);
  process.emitWarning('plain words', { type: 'DeprecationWarning', code: 'DEP0999', detail: 'more words' });
  const e = new Error('custom text'); e.name = 'CustomWarning'; process.emitWarning(e);
  process.emit('warning', 'not an Error');
  setImmediate(() => { if (log) log.close(); });
});`;
  const run = (tee: string, first: string, flags: string[] = [], nodeOptions = '') => {
    const logs = fs.mkdtempSync(path.join(d, 'run-'));
    const r = spawnSync(process.execPath, [...flags, '-e', script, logs, tee, first, '10.0.0.5', '8443'],
      { encoding: 'utf8', timeout: 20_000, env: { ...process.env, NODE_OPTIONS: nodeOptions } });
    const f = path.join(logs, 'eve-cyno.log');
    return { err: String(r.stderr), file: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '', status: r.status };
  };
  const norm = (s: string) => s.replace(/\(node:\d+\)/g, '(node:N)').replace(/^\s+at .*$/gm, '    at <frame>')
    .replace(/connect ECONNREFUSED \S+/g, 'connect ECONNREFUSED <target>');
  try {
    {
      const r = run('tee', 'before');
      const left = (s: string) => ['10.0.0.5', '8443'].filter(v => s.replace(/\(node:\d+\)/g, '').includes(v)).join(); // a pid may hold 8443
      check('LOG-warning-printer: the warning printed before the tee reaches the terminal', /\(node:\d+\) Warning: printed before the tee\n/.test(r.err), r.err);
      check('LOG-warning-printer: a later warning reaches the terminal scrubbed', /\(node:\d+\) Warning: connect ECONNREFUSED <redacted>\n/.test(r.err) && left(r.err) === '', r.err);
      check('LOG-warning-printer: a later warning reaches the file scrubbed', /Z \(node:\d+\) Warning: connect ECONNREFUSED <redacted>\n/.test(r.file) && left(r.file) === '', r.file);
      check('LOG-warning-printer: a later deprecation reaches the file with its code and detail', /Z \(node:\d+\) \[DEP0999\] DeprecationWarning: plain words\n\S+Z more words\n/.test(r.file), r.file);
    }
    // The printer writes what Node's would, for each flag Node's printer reads (the target aside, which only the tee scrubs).
    for (const [label, flags, opts] of [['no flag', [], ''], ['--trace-warnings', ['--trace-warnings'], ''], ['--trace-deprecation', ['--trace-deprecation'], ''],
      ['--no-deprecation', ['--no-deprecation'], ''], ['--disable-warning', ['--disable-warning=DEP0999', '--disable-warning', 'CustomWarning'], ''],
      ['--disable-warning in NODE_OPTIONS', [], '--disable-warning=DEP0999'], ['--no-warnings', ['--no-warnings'], '']] as const) {
      const node = run('none', 'never', [...flags], opts), ours = run('tee', 'never', [...flags], opts);
      check(`LOG-warning-printer: with ${label} the terminal gets what Node prints`, ours.status === 0 && norm(ours.err) === norm(node.err), `${JSON.stringify(norm(node.err))} vs ${JSON.stringify(norm(ours.err))}`);
    }
    {
      const out = path.join(d, 'redirected.txt');
      const r = run('tee', 'before', ['--redirect-warnings=' + out]);
      const txt = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
      check('LOG-warning-printer: with --redirect-warnings Node keeps writing its file and the terminal gets nothing', r.err === '' && txt.includes('Warning: printed before the tee'), r.err + txt);
    }
    // In this process: the tee replaces Node's printer (the listener named onWarning) and its restore puts it back.
    const names = () => process.listeners('warning').map(f => f.name).join();
    const before = names();
    check('LOG-warning-printer: Node\'s printer is the one warning listener, named onWarning', before === 'onWarning', before);
    const restore = teeConsole(new LogFile(path.join(d, 'inproc')));
    const during = names();
    restore();
    check('LOG-warning-printer: the tee replaces Node\'s printer', !during.includes('onWarning') && process.listenerCount('warning') === 1, during);
    check('LOG-warning-printer: the restore puts Node\'s printer back', names() === before, names());
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

// LOG-home-tee: a warning's frames and text under the home directory reach the file through the real path (console.* -> teeConsole ->
// LogFile, and a line of the egress process: wireEgressProc -> console.* -> teeConsole) with no part of the user name in any form
// (plain, backslash, forward slash, doubled backslash, percent-encoded in a file: URL) and each frame's location tail kept. The home
// goes before the warning scrub: its URL rule reads a drive letter as a scheme and cuts a bare path at a space, so a home scrubbed
// after it ("<redacted> beta\...") left the rest of the name. The terminal copy of a warning is the file's text; any other console
// line keeps its path there (only secrets go). Neutral homes with a space (so the file: URL form differs); only verdicts are printed.
async function homeThroughTee(): Promise<void> {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-hometee-'));
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  try {
    for (const [label, home, sep] of [['Windows', 'C:\\Users\\alpha beta', '\\'], ['POSIX', '/home/alpha beta', '/']] as const) {
      const fwd = home.replaceAll('\\', '/');
      const enc = fwd.replaceAll(' ', '%20');
      const url = 'file://' + (fwd.startsWith('/') ? '' : '/') + enc;
      const tail = ['AppData', 'Local', 'Programs', 'EVE-Cyno', 'resources', 'app.asar', 'dist', 'main.js:1:2'];
      const frames = [`    at f (${home}${sep}${tail.join(sep)})`, `    at g (${fwd}/${tail.join('/')})`, `    at h (${url}/${tail.join('/')})`, `    at ${home}${sep}${tail.join(sep)}`];
      const req = tail.slice(0, -1).join(sep) + sep + 'main.js'; // Node's Require stack: a bare path, no line and column
      const want = frames.map(f => f.replace(home, '~').replace(fwd, '~').replace(enc, '~'));
      const warning = `(node:1) Warning: open ${home}${sep}cfg.json failed, loading ${url}/x.html\n` + frames.join('\n');
      const e = Object.assign(new Error('open failed'), { path: `${home}${sep}cfg.json` });
      e.stack = 'Error: open failed\n' + frames.join('\n');
      const seen: string[] = [];
      const logs = path.join(d, label);
      const log = new LogFile(logs, { home });
      console.log = (...a: unknown[]) => { seen.push(a.join(' ')); };
      console.info = console.warn = console.error = console.debug = console.log;
      const restore = teeConsole(log);
      try {
        console.error(warning);
        console.error(e);
        const pt = new PassThrough();
        wireEgressProc({ stdout: null, stderr: pt, on: () => undefined }, homeScrubber(home, false));
        pt.end(`${warning}\nRequire stack:\n- ${home}${sep}${req}\n`);
        await new Promise(r => pt.on('end', r));
        await new Promise(r => setImmediate(r));
      } finally { restore(); Object.assign(console, orig); log.close(); }
      const txt = fs.readFileSync(path.join(logs, 'eve-cyno.log'), 'utf8');
      check(`LOG-home-tee: ${label}: no part of the user name in the file (plain, slashes, doubled backslash, %20, file:)`, !/alpha|beta/.test(txt));
      const counts = want.map(w => txt.split(w).length - 1);
      check(`LOG-home-tee: ${label}: every frame keeps its location tail (console, error object, egress process)`, counts.every(n => n >= 3), counts.join());
      check(`LOG-home-tee: ${label}: the egress process's Require stack line keeps its tail`, txt.includes(`[egress] - ~${sep}${req}\n`));
      check(`LOG-home-tee: ${label}: the terminal copy of a warning carries no part of the user name`, seen.length > 0 && !/alpha|beta/.test(seen.filter(l => /\(node:1\)|\[egress\]/.test(l)).join('\n')));
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

// LOG-home-default: teeConsole makes its LogFile's home scrubber the module default while it runs, so a caller that passes none
// (spawnEgressProc's wireEgressProc(p), safeError, scrubRefusal) scrubs the same home as the file; its restore puts the old one back.
async function homeDefault(): Promise<void> {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-homedefault-'));
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const seen: string[] = [];
  let during = '', after = '';
  try {
    const log = new LogFile(d, { home: '/home/alpha beta' });
    console.log = (...a: unknown[]) => { seen.push(a.join(' ')); };
    console.info = console.warn = console.error = console.debug = console.log;
    const restore = teeConsole(log);
    try {
      const pt = new PassThrough();
      wireEgressProc({ stdout: null, stderr: pt, on: () => undefined });
      pt.end('(node:1) Warning: open /home/alpha beta/cfg.json failed\n    at f (/home/alpha beta/app/main.js:1:2)\n');
      await new Promise(r => pt.on('end', r));
      await new Promise(r => setImmediate(r));
      during = safeError('open /home/alpha beta/x') + ' | ' + scrubRefusal('open /home/alpha beta/x');
    } finally { restore(); Object.assign(console, orig); log.close(); }
    after = safeError('open /home/alpha beta/x');
    const txt = fs.readFileSync(path.join(d, 'eve-cyno.log'), 'utf8');
    check('LOG-home-default: an egress line wired without a scrubber carries no part of the LogFile\'s home', txt.includes('[egress] ') && !/alpha|beta/.test(txt) && !/alpha|beta/.test(seen.join('\n')));
    check('LOG-home-default: safeError and scrubRefusal use the LogFile\'s home while the tee runs', during === 'open ~<path> | open ~<path>', during.replace(/alpha|beta/g, '<name>'));
    check('LOG-home-default: the restore puts the previous default back', /beta/.test(after));
  } finally { Object.assign(console, orig); fs.rmSync(d, { recursive: true, force: true }); }
}

// LOG-tee-restore: a restore whose warning hand-back throws still puts the console methods and the default scrubber back; nested
// tees restored out of order leave the default of the tee still running, and the OS default once none runs (never a stale one).
function teeRestore(): void {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-teerestore-'));
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const warningListeners = process.listeners('warning');
  const onWarnings = () => process.listeners('warning').filter(f => f.name === 'onWarning').length;
  const nodeCount = onWarnings(); // measured before the first teeConsole, so a leaked listener makes the checks fail
  const results: [string, boolean, string?][] = []; // checked after the console is back: a failed restore would swallow the lines
  const probe = (who: string) => safeError(`open /home/${who}/x`); // safeText cuts the path at the space: the second word stays unless the home was scrubbed
  try {
    const sink = () => undefined;
    console.log = console.info = console.warn = console.error = console.debug = sink;
    const a = new LogFile(path.join(d, 'a'), { home: '/home/rho sigma' });
    const b = new LogFile(path.join(d, 'b'), { home: '/home/tau upsilon' });
    // The hand-back throws (process.off fails), only when the tee took Node's printer over (a run without --no-warnings).
    const restoreA = teeConsole(a);
    const tookOver = process.listeners('warning').some(f => f.name === 'printWarning');
    const off = process.off;
    let threw = false;
    process.off = () => { throw new Error('off failed'); };
    try { restoreA(); } catch { threw = true; } finally { process.off = off; }
    results.push(['LOG-tee-restore: a throwing hand-back still restores the console methods', console.log === sink && console.error === sink]);
    results.push(['LOG-tee-restore: a throwing hand-back still restores the default scrubber', probe('rho sigma').includes('sigma')]);
    results.push(['LOG-tee-restore: the hand-back did throw (the case is exercised)', !tookOver || threw]);
    process.removeAllListeners('warning');
    for (const f of warningListeners) process.on('warning', f as (w: Error) => void);
    // Out of order: A, then B, A restored first: B still runs, so its scrubber stays the default; then B: the OS default.
    const rA = teeConsole(a), rB = teeConsole(b);
    rA();
    const mid = probe('tau upsilon');
    rB();
    const end = `${probe('rho sigma')} ${probe('tau upsilon')}`;
    results.push(['LOG-tee-restore: out of order, the running tee keeps its default', mid === 'open ~<path>', mid.includes('upsilon') ? 'name kept' : 'other']);
    results.push(['LOG-tee-restore: out of order, no tee left gives the OS default back', /sigma/.test(end) && /upsilon/.test(end)]);
    // Out of order, the console and Node's printer too: B's wrappers must not write A's wrappers (and A's closed log) back.
    results.push(['LOG-tee-restore: out of order, the console methods are the originals again', console.log === sink && console.error === sink && console.debug === sink]);
    results.push(['LOG-tee-restore: out of order, Node\'s printer is back once', onWarnings() === nodeCount && !process.listeners('warning').some(f => f.name === 'printWarning')]);
    // Idempotent: a second call of a restore is a no-op (no second copy of Node's printer, no write-back over a running tee).
    const r1 = teeConsole(a);
    r1();
    const r2 = teeConsole(b);
    r1();
    results.push(['LOG-tee-restore: a second restore leaves a running tee in place', console.log !== sink && probe('tau upsilon') === 'open ~<path>']);
    r2();
    r2();
    results.push(['LOG-tee-restore: a second restore adds no second copy of Node\'s printer', onWarnings() === nodeCount, `${onWarnings()} vs ${nodeCount}`]);
    results.push(['LOG-tee-restore: after repeated restores the console methods are the originals', console.log === sink]);
    a.close(); b.close();
  } finally {
    Object.assign(console, orig);
    process.removeAllListeners('warning');
    for (const f of warningListeners) process.on('warning', f as (w: Error) => void);
    fs.rmSync(d, { recursive: true, force: true });
  }
  for (const [label, ok, extra] of results) check(label, ok, extra);
}

teeFailClosed();
warningPrinter();
teeRestore();
void electronWarning().then(cynodPrefix).then(homeThroughTee).then(homeDefault).then(() => {
suite.end();
process.exit();
});
