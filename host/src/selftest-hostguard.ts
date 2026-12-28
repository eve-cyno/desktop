// Node-only self-test of the host guard's judge (is this 404 a missing load-critical file?): node dist/selftest-hostguard.js.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { alertSuppresses, BATCH_MS, effectiveDevReload, guardQuiet, HOLD_MS, isLoadCritical, isMissing, joinScanMiss, MissGuard, missingFilesLine, relRequestPath } from './hostguard';
import type { ScanMissNote } from './hostguard';
import { trySymlink } from './symlinktest';
import { selftest } from './selfcheck';

const suite = selftest('hostguard');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

// The whole judge, as the scheme handler will use it: a request path, then the extension, then the file system.
const judge = (root: string, pathname: string): boolean => {
  const rel = relRequestPath(pathname);
  return rel !== null && isLoadCritical(rel) && isMissing(root, rel);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eve-hostguard-'));
try {
  const root = path.join(tmp, 'plugin');
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(root, 'app', 'start.js'), '');
  fs.writeFileSync(path.join(root, 'outside-target.js'), '');
  fs.writeFileSync(path.join(tmp, 'x.js'), ''); // a file just outside the root: never judged

  // HG-rel: the request path becomes a relative POSIX path, or null.
  check('HG-rel: a plain path loses its leading slash', relRequestPath('/app/start.js') === 'app/start.js', String(relRequestPath('/app/start.js')));
  check('HG-rel: a percent-encoded name is decoded', relRequestPath('/app/my%20file.js') === 'app/my file.js', String(relRequestPath('/app/my%20file.js')));
  check('HG-rel: empty segments and "." collapse', relRequestPath('/app/./x//y.js') === 'app/x/y.js', String(relRequestPath('/app/./x//y.js')));
  for (const bad of ['/../x.js', '../x.js', '/%2e%2e/x.js', '%2e%2e/x.js', '/%2E%2E/x.js', '/app/../../x.js', '/app/%2e%2e/%2e%2e/x.js', '/a/..', '/..'])
    check(`HG-rel-dotdot: ${bad} is null`, relRequestPath(bad) === null, String(relRequestPath(bad)));
  for (const bad of ['/C:/x.js', 'C:/x.js', '/c:x.js', '/C%3A/x.js', '/./C:/x.js', '/.//C:/x.js', '//./C:/x.js', '/%2E/C:/x.js', '/app/C:/x.js', '/app/a:b.js', '/app/x.js:stream'])
    check(`HG-rel-drive: ${bad} is null`, relRequestPath(bad) === null, String(relRequestPath(bad)));
  for (const bad of ['//srv/x.js', '/%2Fsrv/x.js', '%2F%2Fsrv/x.js', '/\\\\srv\\x.js', '/app\\x.js', '/app%5Cx.js'])
    check(`HG-rel-unc-backslash: ${JSON.stringify(bad)} is null`, relRequestPath(bad) === null, String(relRequestPath(bad)));
  for (const bad of ['/a%00.js', '/a\0.js', '/%E0%A4%A', '/', '', '/.'])
    check(`HG-rel-other: ${JSON.stringify(bad)} is null`, relRequestPath(bad) === null, String(relRequestPath(bad)));
  check('HG-rel: never throws on a non-string', (() => { try { return relRequestPath(undefined as unknown as string) === null; } catch { return false; } })());

  // HG-critical: only the extensions that break a page's load.
  for (const n of ['a.js', 'a.mjs', 'a.cjs', 'a.css', 'a.html', 'a.htm', 'a.wasm', 'a.json', 'dir/A.JS', 'B.Css', 'x.HTML'])
    check(`HG-critical: ${n} is load-critical`, isLoadCritical(n));
  for (const n of ['a.js.map', 'a.css.map', 'favicon.ico', 'img/a.png', 'a.jpg', 'a.svg', 'a.webp', 'fonts/a.woff2', 'a.woff', 'a.ttf', 'sounds/a.ogg', 'a.txt', 'js', '.js', 'a.js/', 'README'])
    check(`HG-not-critical: ${n} is not load-critical`, !isLoadCritical(n));

  // HG-missing: ENOENT or ENOTDIR from lstat inside the root, nothing else.
  for (const n of ['app/gone.js', 'gone.css', 'pages/gone.html'])
    check(`HG-missing: a deleted ${path.extname(n)} is missing`, isMissing(root, n) && judge(root, `/${n}`));
  for (const n of ['app/gone.js.map', 'favicon.ico', 'img/gone.png', 'fonts/gone.woff2'])
    check(`HG-missing-ignored: a deleted ${n} is never judged missing`, !judge(root, `/${n}`));
  check('HG-intact: an intact file is not missing', !isMissing(root, 'app/start.js') && !judge(root, '/app/start.js') && !isMissing(root, 'index.html'));
  check('HG-enotdir: a path whose parent is a file is missing', isMissing(root, 'index.html/x.js') && judge(root, '/index.html/x.js'));

  // Links go through trySymlink: on Windows without the privilege a link case prints SKIP and runs on. A directory link is a junction there.
  const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
  if (trySymlink(path.join(root, 'outside-target.js'), path.join(root, 'app', 'linked.js'), 'HG-symlink link', 'file'))
    check('HG-symlink: a symlinked file is not missing', !isMissing(root, 'app/linked.js') && !judge(root, '/app/linked.js'));
  if (trySymlink(path.join(root, 'nowhere.js'), path.join(root, 'app', 'dangling.js'), 'HG-symlink-dangling link', 'file'))
    check('HG-symlink-dangling: a dangling symlink is not missing (a refusal, not a miss)', !isMissing(root, 'app/dangling.js'));
  fs.mkdirSync(path.join(tmp, 'elsewhere'));
  if (trySymlink(path.join(tmp, 'elsewhere'), path.join(root, 'linkdir'), 'HG-symlink-dir link', dirLink))
    check('HG-symlink-dir: a missing file under a linked directory is not missing', !isMissing(root, 'linkdir/gone.js') && !judge(root, '/linkdir/gone.js'));

  // HG-root: the root itself is lstat'ed first. Missing: a miss. A link or a non-directory: a refusal.
  if (trySymlink(root, path.join(tmp, 'rootlink'), 'HG-root-link link', dirLink)) {
    check('HG-root-link: a root that is itself a link is never missing', !isMissing(path.join(tmp, 'rootlink'), 'app/gone.js') && !judge(path.join(tmp, 'rootlink'), '/app/gone.js'));
    // `rootlink/` would be lstat'ed through the link; the judge strips trailing separators from the root first.
    for (const tail of new Set([path.sep, path.sep + path.sep, '/', '//']))
      check(`HG-root-link-trailing: a linked root given with ${JSON.stringify(tail)} is never missing`, !isMissing(path.join(tmp, 'rootlink') + tail, 'app/gone.js'));
  }
  check('HG-root-trailing: a real root given with a trailing separator still finds a miss', isMissing(root + path.sep, 'app/gone.js') && !isMissing(root + path.sep, 'app/start.js'));
  const recLstat = (seen: string[]) => ({ lstatSync: (p: fs.PathLike) => { seen.push(String(p)); return fs.lstatSync(p); } }) as unknown as typeof fs;
  const seenTrail: string[] = [];
  isMissing(root + path.sep + path.sep, 'app/gone.js', recLstat(seenTrail));
  check('HG-root-trailing: the root is lstat\'ed without its trailing separators', seenTrail[0] === root, JSON.stringify(seenTrail[0]));
  const bare = path.parse(tmp).root;
  const seenBare: string[] = [];
  check('HG-root-bare: a bare filesystem root is kept as is (a miss below it is still a miss)',
    isMissing(bare, 'eve-hostguard-no-such-dir-7f3a/gone.js', recLstat(seenBare)) && seenBare[0] === bare, JSON.stringify(seenBare[0]));
  check('HG-root-file: a root that is a file is never missing', !isMissing(path.join(root, 'index.html'), 'app/gone.js'));
  check('HG-root-file: a root under a file (ENOTDIR) counts as missing', isMissing(path.join(root, 'index.html', 'sub'), 'app/gone.js'));
  const rootErr = (code: string) => ({ lstatSync: (p: fs.PathLike) => {
    if (String(p) === root) throw Object.assign(new Error(code), { code });
    return fs.lstatSync(p);
  } }) as unknown as typeof fs;
  check('HG-root-errors: EACCES on the root is not missing', !isMissing(root, 'app/gone.js', rootErr('EACCES')));
  check('HG-root-errors: ENOENT on the root is missing', isMissing(root, 'app/gone.js', rootErr('ENOENT')));

  // HG-percent: a real file whose name holds a percent sign is judged with the rel it has, and is there.
  fs.writeFileSync(path.join(root, 'app', 'my%20file.js'), '');
  check('HG-percent: an existing app/my%20file.js is not missing', relRequestPath('/app/my%2520file.js') === 'app/my%20file.js'
    && !isMissing(root, 'app/my%20file.js') && !judge(root, '/app/my%2520file.js'), String(relRequestPath('/app/my%2520file.js')));

  fs.writeFileSync(path.join(root, 'app', 'hard.js'), '');
  fs.linkSync(path.join(root, 'app', 'hard.js'), path.join(root, 'app', 'hard2.js'));
  check('HG-hardlink: a file with two hard links is not missing', !isMissing(root, 'app/hard.js') && !isMissing(root, 'app/hard2.js') && !judge(root, '/app/hard.js'));

  for (const bad of ['../x.js', '%2e%2e/x.js', 'C:/x.js', '//srv/x.js'])
    check(`HG-escape: ${bad} is never judged missing`, !judge(root, bad) && !judge(root, `/${bad}`));
  for (const bad of ['../x.js', '../gone.js', 'app/../../gone.js', '/abs/gone.js', 'a\0.js', ''])
    check(`HG-escape-isMissing: isMissing(root, ${JSON.stringify(bad)}) is false`, !isMissing(root, bad));
  check('HG-root-sibling: a sibling folder that shares the root as a prefix is outside', !isMissing(root, '../plugin-other/gone.js'));

  // HG-errors: any other error is not a miss, and nothing throws.
  const fake = (code: string) => ({ lstatSync: () => { throw Object.assign(new Error(code), { code }); } }) as unknown as typeof fs;
  check('HG-errors: EACCES is not missing', !isMissing(root, 'app/x.js', fake('EACCES')));
  check('HG-errors: EPERM is not missing', !isMissing(root, 'app/x.js', fake('EPERM')));
  check('HG-errors: ELOOP is not missing', !isMissing(root, 'app/x.js', fake('ELOOP')));
  check('HG-errors: a fake ENOENT is missing', isMissing(root, 'app/x.js', fake('ENOENT')));
  check('HG-errors: a fake ENOTDIR is missing', isMissing(root, 'app/x.js', fake('ENOTDIR')));
  const odd = { lstatSync: () => { throw 'not an error'; } } as unknown as typeof fs;
  check('HG-errors: a thrown non-error is not missing and does not escape', (() => { try { return !isMissing(root, 'app/x.js', odd); } catch { return false; } })());
  check('HG-errors: a non-string rel does not throw', (() => { try { return !isMissing(root, undefined as unknown as string); } catch { return false; } })());
  check('HG-errors: a missing root counts as missing (the folder is gone)', isMissing(path.join(tmp, 'no-such-root'), 'app/x.js'));

  // A component that cannot be read on the real disk (a folder with mode 000) is not missing: EACCES is a refusal, not a miss.
  // Root ignores the mode and Windows has no POSIX modes, so both skip.
  if (process.platform === 'win32' || process.getuid?.() === 0) console.log('SKIP HG-eacces-real: needs a non-root POSIX user');
  else {
    const locked = path.join(root, 'locked');
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'there.js'), '');
    fs.chmodSync(locked, 0o000);
    try {
      let denied = false;
      try { fs.lstatSync(path.join(locked, 'there.js')); } catch (e) { denied = (e as { code?: unknown }).code === 'EACCES'; }
      check('HG-eacces-real: an unreadable folder answers EACCES here', denied);
      check('HG-eacces-real: a file under an unreadable folder is not missing', !isMissing(root, 'locked/there.js') && !isMissing(root, 'locked/gone.js') && !judge(root, '/locked/gone.js'));
    } finally { fs.chmodSync(locked, 0o755); }
  }

  // HG-line: the PLUGIN_FILES_MISSING log line. Names and the overlay entry print only when they match /^[A-Za-z0-9._/@+~-]+$/
  // (LINE_NAME_RE) and have no empty, `.`, `..` or `~`-led segment and no home or temp folder inside; otherwise <name> / '?'.
  const ID = 'dev.evecyno.multiclient';
  const line = (names: readonly string[], page = 'main', id = ID) => missingFilesLine(id, page, names);
  check('HG-line: the plan example', line(['pages/hostgroups.js', 'app/start.js']) === 'PLUGIN_FILES_MISSING dev.evecyno.multiclient page=main pages/hostgroups.js app/start.js', line(['pages/hostgroups.js', 'app/start.js']));
  check('HG-line: no names gives no trailing space', line([]) === 'PLUGIN_FILES_MISSING dev.evecyno.multiclient page=main', line([]));
  for (const bad of ['a\r.js', 'a\n.js', 'x.js\r\nPLUGIN_FILES_MISSING forged page=main y.js', 'app/my file.js', 'a"b.js', "a'b.js", 'a`b.js', 'zażółć.js', 'é.css', 'a\u2028b.js', 'a\tb.js', 'a<b>.js', 'a%20b.js', 'a?q=1.js', 'a#f.js', 'a\0.js'])
    check(`HG-line-name: ${JSON.stringify(bad)} prints as <name>`, line([bad]) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`, JSON.stringify(line([bad])));
  for (const good of ['@fontsource/x.css', 'vendors~main.js', '+page.js', 'routes/+layout.js', 'a~b/c@d+e.js'])
    check(`HG-line-name: ${good} is kept`, line([good]) === `PLUGIN_FILES_MISSING ${ID} page=main ${good}`, line([good]));
  for (const bad of ['~/x.js', '~bob/x.js', 'app/~bob/x.js', '~x.js', 'app/~'])
    check(`HG-line-name: ${bad} (a segment that starts with ~) prints as <name>`, line([bad]) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`, line([bad]));
  check('HG-line-name: a good name keeps its place next to a bad one', line(['a.js', 'b c.js', 'd.css']) === `PLUGIN_FILES_MISSING ${ID} page=main a.js <name> d.css`, line(['a.js', 'b c.js', 'd.css']));
  for (const bad of ['', '/abs/x.js', '//srv/x.js', '../x.js', 'app/../../x.js', 'app/..', '..', 'app//x.js', 7 as unknown as string, null as unknown as string])
    check(`HG-line-name: ${JSON.stringify(bad)} (absolute, escaping, empty or not a string) prints as <name>`, line([bad]) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`, JSON.stringify(line([bad])));
  const seven = ['a1.js', 'a2.js', 'a3.js', 'a4.js', 'a5.js', 'a6.js', 'a7.js'];
  check('HG-line-cap: 7 names give 5 names and (+2 more)', line(seven) === `PLUGIN_FILES_MISSING ${ID} page=main a1.js a2.js a3.js a4.js a5.js (+2 more)`, line(seven));
  check('HG-line-cap: exactly 5 names give no (+N more)', !line(seven.slice(0, 5)).includes('more'), line(seven.slice(0, 5)));
  check('HG-line-cap: 6 names give (+1 more)', line(seven.slice(0, 6)).endsWith(' a5.js (+1 more)'), line(seven.slice(0, 6)));
  const long = 'd/' + 'x'.repeat(295) + '.js';
  const longOut = line([long]).split(' ')[3];
  check('HG-line-len: a 300-character name is cut to 120', long.length === 300 && longOut === long.slice(0, 120), `${longOut.length}`);
  check('HG-line-len: a 120-character name is kept whole', line(['y'.repeat(117) + '.js']).endsWith(' ' + 'y'.repeat(117) + '.js'));
  check('HG-line: never throws on a non-array', (() => { try { return missingFilesLine(ID, 'main', undefined as unknown as string[]) === `PLUGIN_FILES_MISSING ${ID} page=main`; } catch { return false; } })());

  // HG-line-leak: forged names built from the temp root, the home folder, a drive or a backslash never reach the line.
  const home = os.homedir();
  const posix = (p: string) => p.replaceAll('\\', '/');
  const forged = [root, tmp, path.join(root, 'app', 'gone.js'), home, path.join(home, 'x.js'), posix(home) + '/x.js', posix(home).replace(/^\//, '') + '/x.js',
    'app' + posix(home) + '/x.js', 'app' + posix(tmp) + '/x.js', posix(tmp).replace(/^\//, ''), 'C:/x.js', 'C:\\x.js', 'c:x.js', 'D:', 'app\\x.js', '\\\\srv\\share\\x.js',
    'file:///C:/x.js', '~/x.js', posix(home).toUpperCase() + '/x.js'];
  const leakLine = line(forged, 'overlay:' + posix(tmp).replace(/^\//, ''));
  const leaks = (l: string) => [tmp, posix(tmp), root, posix(root), home, posix(home), '\\', '\r', '\n'].filter(x => x && l.includes(x))
    .concat(/[A-Za-z]:/.test(l) ? ['drive'] : [], l.toLowerCase().includes(posix(home).toLowerCase()) ? ['home-ci'] : []);
  check('HG-line-leak: forged names never leak the temp root, the home, a drive, a backslash or a line break', leaks(leakLine).length === 0, `${JSON.stringify(leaks(leakLine))} in ${JSON.stringify(leakLine)}`);
  check('HG-line-leak: each forged name prints as <name>', forged.every(f => line([f]) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`),
    JSON.stringify(forged.filter(f => line([f]) !== `PLUGIN_FILES_MISSING ${ID} page=main <name>`)));
  const capLeak = line(['a.js', 'b.js', 'c.js', 'd.js', 'e.js', path.join(home, 'x.js')]);
  check('HG-line-leak: a forged sixth name is only counted', capLeak.endsWith(' e.js (+1 more)') && leaks(capLeak).length === 0, capLeak);
  // The cut to 120 must not uncover a home folder: the name passes as a whole (`<home>zz` is another folder), the cut ends right after <home>.
  const homeTail = posix(home).replace(/\/+$/, '');
  const pad = 120 - 2 - homeTail.length;
  if (pad > 0) {
    const cutForged = 'a/' + 'b'.repeat(pad) + homeTail + 'zz/x.js';
    const cutLine = line([cutForged]);
    check('HG-line-cut-leak: a name whose 120-character cut ends at the home folder prints as <name>', cutForged.slice(0, 120).endsWith(homeTail)
      && cutLine === `PLUGIN_FILES_MISSING ${ID} page=main <name>` && !cutLine.toLowerCase().includes(homeTail.toLowerCase()), JSON.stringify(cutLine));
  } else console.log('SKIP HG-line-cut-leak case: the home folder path is too long for a 120-character cut');
  // A cut that ends on `/` loses the slash and keeps its detail; the trimmed cut is still checked for a home folder.
  check('HG-line-cut: a cut that ends on a slash prints without it', line(['d/' + 'x'.repeat(117) + '/y.js']) === `PLUGIN_FILES_MISSING ${ID} page=main d/${'x'.repeat(117)}`,
    line(['d/' + 'x'.repeat(117) + '/y.js']));
  const slashHome = 'a/' + 'b'.repeat(107) + '/users/bob/x.js';
  check('HG-line-cut: a cut that ends on a slash right after a home folder prints as <name>', slashHome.slice(0, 120).endsWith('/users/bob/')
    && missingFilesLine(ID, 'main', [slashHome], ['C:\\Users\\Bob']) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`, missingFilesLine(ID, 'main', [slashHome], ['C:\\Users\\Bob']));
  // The cut-leak case on every platform, through the raw-roots seam. privateRoots turns C:\Users\Bob into /c:/users/bob and
  // /users/bob; the name passes as a whole (`bobzz` is another folder) and its 120-character cut ends right at /users/bob.
  const winTail = '/users/bob';
  const winCut = (n: number) => 'a/' + 'b'.repeat(n) + winTail + 'zz/x.js';
  const wl = (name: string) => missingFilesLine(ID, 'main', [name], ['C:\\Users\\Bob']);
  check('HG-line-cut-leak-win: a cut that ends at the home tail of C:\\Users\\Bob prints as <name>', winCut(108).slice(0, 120).endsWith(winTail)
    && wl(winCut(108)) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`, wl(winCut(108)));
  check('HG-line-cut-leak-win: control, a cut one character earlier (ending in bobz) prints the cut', wl(winCut(107)) === `PLUGIN_FILES_MISSING ${ID} page=main ${winCut(107).slice(0, 120)}`, wl(winCut(107)));
  check('HG-line-ansi: a name with an ANSI escape prints as <name>', line(['a\x1b[31m.js']) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`, JSON.stringify(line(['a\x1b[31m.js'])));

  // HG-line-win: Windows-style home and temp roots, driven through the raw-roots seam on any platform.
  for (const raw of ['C:\\Users\\Bob', '\\\\?\\C:\\Users\\Bob', '\\\\.\\C:\\Users\\Bob', '\\\\?\\UNC\\srv\\share\\Users\\Bob', '\\\\srv\\share\\Users\\Bob', 'C:/Users/Bob/']) {
    const w = (names: readonly string[], page = 'main') => missingFilesLine(ID, page, names, [raw]);
    for (const n of ['Users/Bob/AppData/Local/x.js', 'users/bob/x.js', 'app/USERS/BOB/x.js'])
      check(`HG-line-win: ${n} under root ${JSON.stringify(raw)} prints as <name>`, w([n]) === `PLUGIN_FILES_MISSING ${ID} page=main <name>`, JSON.stringify(w([n])));
    check(`HG-line-win: app/main.js under root ${JSON.stringify(raw)} still prints`, w(['app/main.js']) === `PLUGIN_FILES_MISSING ${ID} page=main app/main.js`, w(['app/main.js']));
    check(`HG-line-win: overlay:users/bob/o.html under root ${JSON.stringify(raw)} becomes ?`, w(['a.js'], 'overlay:users/bob/o.html') === `PLUGIN_FILES_MISSING ${ID} page=? a.js`, w(['a.js'], 'overlay:users/bob/o.html'));
  }
  check('HG-line-win: a bare drive root (C:\\) hides nothing', missingFilesLine(ID, 'main', ['app/main.js'], ['C:\\', '\\\\?\\C:\\']) === `PLUGIN_FILES_MISSING ${ID} page=main app/main.js`);

  // HG-line-catch: a names list that throws on access gives the bare line.
  const throwing = new Proxy(['a.js'], { get: () => { throw new Error('boom'); } });
  check('HG-line-catch: a throwing names list gives page=? and nothing else', (() => { try { return missingFilesLine(ID, 'main', throwing) === `PLUGIN_FILES_MISSING ${ID} page=?`; } catch { return false; } })());

  // HG-line-page: main | scan | ? | overlay:<entry>; anything else is '?'.
  for (const p of ['main', 'scan', '?', 'overlay:overlay.html', 'overlay:pages/hud.html', 'overlay:' + 'z'.repeat(115) + '.html', 'overlay:@x/+o~.html'])
    check(`HG-line-page: ${p} is kept`, line(['a.js'], p) === `PLUGIN_FILES_MISSING ${ID} page=${p} a.js`, line(['a.js'], p));
  for (const p of ['', 'Main', 'MAIN', 'main ', 'popout', 'overlay:', 'overlay', 'overlay:a b.html', 'overlay:a\r\nb.html', 'overlay:/abs.html', 'overlay:../x.html',
    'overlay:C:/x.html', 'overlay:a\\b.html', 'overlay:' + posix(home) + '/x.html', 'overlay:' + posix(home).replace(/^\//, '') + '/x.html', 'overlay:' + 'z'.repeat(121), 'overlay:' + 'z'.repeat(116) + '.html', 'overlay:~/o.html',
    'main\nPLUGIN_FILES_MISSING forged', 'scan:x', 'page=main', undefined as unknown as string])
    check(`HG-line-page: ${JSON.stringify(p)} becomes ?`, missingFilesLine(ID, p, ['a.js']) === `PLUGIN_FILES_MISSING ${ID} page=? a.js`, JSON.stringify(missingFilesLine(ID, p, ['a.js'])));

  // HG-line-id: an id that isPluginId refuses prints as <id>.
  for (const id of ['dev.evecyno.x', 'com.example.my-plugin'])
    check(`HG-line-id: ${id} is kept`, line(['a.js'], 'main', id) === `PLUGIN_FILES_MISSING ${id} page=main a.js`);
  for (const id of ['', 'x', 'Dev.Evecyno.X', 'dev.evecyno.x page=scan', 'dev.evecyno.x\nPLUGIN_FILES_MISSING forged', posix(home), 'C:\\x', 'a.b.' + 'c'.repeat(200), 5 as unknown as string])
    check(`HG-line-id: ${JSON.stringify(id).slice(0, 40)} prints as <id>`, line(['a.js'], 'main', id) === 'PLUGIN_FILES_MISSING <id> page=main a.js', JSON.stringify(line(['a.js'], 'main', id)));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
check('HG-cleanup: the temp dir is removed', !fs.existsSync(tmp));

// HG-guard: the collector, on a fake clock and fake timers.
{
  const mk = (over: { quiet?: boolean; quietFn?: (id: string) => boolean; suppress?: (id: string, page: string, at: number) => boolean; throwLog?: boolean; throwNotify?: boolean; throwQuiet?: boolean } = {}) => {
    let t = 1000;
    let seq = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    const logs: string[] = [];
    const notes: string[] = [];
    const suppressCalls: Array<[string, string, number]> = [];
    const g = new MissGuard({
      now: () => t,
      setTimer: (fn, ms) => { const h = ++seq; timers.set(h, { at: t + ms, fn }); return h; },
      clearTimer: h => { timers.delete(h as number); },
      log: l => { if (over.throwLog) throw new Error('log'); logs.push(l); },
      notify: id => { if (over.throwNotify) throw new Error('notify'); notes.push(id); },
      quiet: id => { if (over.throwQuiet) throw new Error('quiet'); return over.quietFn ? over.quietFn(id) : over.quiet === true; },
      suppress: over.suppress ? (id, page, at) => { suppressCalls.push([id, page, at]); return over.suppress!(id, page, at); } : undefined,
    });
    const advance = (ms: number) => {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = end;
    };
    return { g, advance, logs, notes, suppressCalls, timers, at: () => t };
  };
  const A = 'dev.evecyno.a', B = 'dev.evecyno.b';
  const safe = (f: () => void) => { try { f(); return true; } catch { return false; } };

  check('HG-guard: BATCH_MS is 2000 and HOLD_MS is 5000', BATCH_MS === 2000 && HOLD_MS === 5000);

  { // three misses inside 2 s: one log at 2 s, one notify at 5 s, not before
    const m = mk();
    m.g.miss(A, 'main', 'a.js'); m.advance(500); m.g.miss(A, 'main', 'b.js'); m.advance(500); m.g.miss(A, 'main', 'c.css');
    m.advance(999);
    check('HG-guard-batch: nothing is logged before 2 s', m.logs.length === 0 && m.notes.length === 0);
    m.advance(1);
    check('HG-guard-batch: one line at 2 s from the first miss', m.logs.length === 1 && m.logs[0] === missingFilesLine(A, 'main', ['a.js', 'b.js', 'c.css']), JSON.stringify(m.logs));
    check('HG-guard-batch: no notify at 2 s', m.notes.length === 0);
    m.advance(2999);
    check('HG-guard-batch: no notify before 5 s', m.notes.length === 0);
    m.advance(1);
    check('HG-guard-batch: one notify at 5 s from the first miss', m.notes.length === 1 && m.notes[0] === A && m.logs.length === 1, `${m.notes.length}/${m.logs.length}`);
    m.advance(10_000);
    check('HG-guard-batch: no timer is left', m.timers.size === 0);
  }
  { // a miss after the batch (2 s to 5 s, and later) gives nothing more
    const m = mk();
    m.g.miss(A, 'main', 'a.js'); m.advance(2000);
    m.g.miss(A, 'main', 'late.js'); m.advance(10_000);
    m.g.miss(A, 'main', 'later.js'); m.advance(10_000);
    check('HG-guard-once: a miss after the batch adds no log and no notify', m.logs.length === 1 && m.notes.length === 1 && !m.logs[0].includes('late'), JSON.stringify(m.logs));
  }
  { // a second id is independent, with its own clock
    const m = mk();
    m.g.miss(A, 'main', 'a.js'); m.advance(1500); m.g.miss(B, 'scan', 'b.js');
    m.advance(500);
    check('HG-guard-ids: A logs at its own 2 s, B has not', m.logs.length === 1 && m.logs[0].includes(A));
    m.advance(1500);
    check('HG-guard-ids: B logs 2 s after its own first miss', m.logs.length === 2 && m.logs[1] === missingFilesLine(B, 'scan', ['b.js']), JSON.stringify(m.logs));
    m.advance(5000);
    check('HG-guard-ids: both notify once', m.notes.slice().sort().join() === [A, B].join(), m.notes.join());
  }
  { // quiet: a log, no notify
    const m = mk({ quiet: true });
    m.g.miss(A, 'main', 'a.js'); m.advance(10_000);
    check('HG-guard-quiet: a log and no notify', m.logs.length === 1 && m.notes.length === 0);
  }
  { // suppress true at 5 s: a log, no notify, called with the first-miss time and the batch page
    const m = mk({ suppress: () => true });
    const first = m.at();
    m.g.miss(A, 'overlay:o.html', 'o.js'); m.advance(1000); m.g.miss(A, 'main', 'm.js'); m.advance(10_000);
    check('HG-guard-suppress: a log and no notify', m.logs.length === 1 && m.notes.length === 0);
    check('HG-guard-suppress: called once, at 5 s, with id, page and the first-miss time', m.suppressCalls.length === 1 && m.suppressCalls[0][0] === A && m.suppressCalls[0][1] === 'overlay:o.html' && m.suppressCalls[0][2] === first, JSON.stringify(m.suppressCalls));
  }
  { // suppress false: notify
    const m = mk({ suppress: () => false });
    m.g.miss(A, 'main', 'a.js'); m.advance(10_000);
    check('HG-guard-suppress: false still notifies', m.notes.length === 1);
  }
  { // names: the same name twice is listed once; first-miss order; mixed pages report the first miss's page
    const m = mk();
    m.g.miss(A, 'scan', 'b.js'); m.g.miss(A, 'main', 'a.js'); m.g.miss(A, 'main', 'b.js'); m.g.miss(A, 'main', 'a.js'); m.advance(2000);
    check('HG-guard-names: de-duplicated, in first-miss order, page of the first miss', m.logs[0] === missingFilesLine(A, 'scan', ['b.js', 'a.js']), m.logs[0]);
  }
  { // dispose clears the timers
    const m = mk();
    m.g.miss(A, 'main', 'a.js'); m.g.miss(B, 'main', 'a.js');
    check('HG-guard-dispose: two timers are armed first', m.timers.size >= 2, String(m.timers.size));
    m.g.dispose();
    check('HG-guard-dispose: no timer is left', m.timers.size === 0);
    m.advance(10_000);
    check('HG-guard-dispose: nothing fires after', m.logs.length === 0 && m.notes.length === 0);
  }
  { // forget on a pending batch drops it and clears only that id's timers
    const m = mk();
    m.g.miss(A, 'main', 'a.js'); m.g.miss(B, 'main', 'b.js'); m.advance(1000);
    m.g.forget(A); m.advance(10_000);
    check('HG-guard-forget: a pending batch of that id is dropped, the other id is not', m.logs.length === 1 && m.logs[0].includes(B) && m.notes.join() === B, JSON.stringify(m.logs));
    m.g.miss(A, 'main', 'again.js'); m.advance(10_000);
    check('HG-guard-forget: a batch dropped before its log lets the id start a fresh batch', m.logs.length === 2 && m.logs[1].includes('again.js') && m.notes.length === 2);
  }
  { // forget never clears the once-sets
    const m = mk();
    m.g.miss(A, 'main', 'a.js'); m.advance(10_000); m.g.forget(A);
    m.g.miss(A, 'main', 'b.js'); m.advance(10_000);
    check('HG-guard-forget: a finished id stays once-only after forget', m.logs.length === 1 && m.notes.length === 1);
    const n = mk();
    n.g.miss(A, 'main', 'a.js'); n.advance(3000); n.g.forget(A); n.advance(10_000);
    check('HG-guard-forget: forget between the log and the notice cancels the notice and no timer is left', n.logs.length === 1 && n.notes.length === 0 && n.timers.size === 0);
  }
  { // never throws
    for (const over of [{ throwLog: true }, { throwNotify: true }, { throwQuiet: true }, { suppress: () => { throw new Error('s'); } }] as const) {
      const m = mk(over as Parameters<typeof mk>[0]);
      const ok = safe(() => { m.g.miss(A, 'main', 'a.js'); m.advance(10_000); m.g.miss(B, 'main', 'a.js'); m.advance(10_000); });
      check(`HG-guard-throw: ${Object.keys(over)[0]} does not escape miss or the timers`, ok);
    }
    const m = mk({ throwLog: true });
    safe(() => { m.g.miss(A, 'main', 'a.js'); m.advance(10_000); });
    check('HG-guard-throw: a throwing log still reaches the notice decision', m.notes.length === 1);
    const q = mk({ throwQuiet: true });
    safe(() => { q.g.miss(A, 'main', 'a.js'); q.advance(10_000); });
    check('HG-guard-throw: a throwing quiet means no notify (when in doubt, stay silent)', q.notes.length === 0);
    const bad = new MissGuard({ now: () => 0, setTimer: () => { throw new Error('t'); }, clearTimer: () => { throw new Error('c'); }, log: () => {}, notify: () => {}, quiet: () => false });
    check('HG-guard-throw: a throwing setTimer/clearTimer does not escape', safe(() => { bad.miss(A, 'main', 'a.js'); bad.forget(A); bad.dispose(); }));
  }
  { // the host's scan quiet path, from its pieces as plugins.ts wires them (missingMain joins the record and tells the guard; the
    // guard's quiet reads the record; both pinned by source in selftest-buildinfo). A non-strict root under dev reload with its main page
    // missing: one `page=scan` line, no host notice. The same record without dev reload, or a strict copy joined in, gets the notice.
    const scanCase = (records: Array<{ strict: boolean; name: string }>, devReload: boolean) => {
      const scanMisses = new Map<string, ScanMissNote>();
      const m = mk({ quietFn: id => scanMisses.get(id)?.quiet === true });
      for (const r of records) {
        scanMisses.set(A, joinScanMiss(scanMisses.get(A), { quiet: guardQuiet({ strict: r.strict }, devReload), name: r.name }));
        m.g.miss(A, 'scan', 'index.html');
      }
      m.advance(10_000);
      return { m, note: scanMisses.get(A) };
    };
    const bundled = { strict: false, name: 'Bundled' }, installed = { strict: true, name: 'Installed' };
    const q = scanCase([bundled], true);
    check('HG-scan-quiet: a non-strict root under dev reload logs one page=scan line', q.m.logs.length === 1 && q.m.logs[0] === `PLUGIN_FILES_MISSING ${A} page=scan index.html`, JSON.stringify(q.m.logs));
    check('HG-scan-quiet: ... and posts no host notice', q.m.notes.length === 0);
    const p = scanCase([bundled], false);
    check('HG-scan-quiet: without dev reload the same root gets one line and the notice', p.m.logs.length === 1 && p.m.notes.length === 1);
    const j = scanCase([bundled, installed], true);
    check('HG-scan-quiet: a strict copy in the same scan is not quieted by the bundled one (T6-L2)', j.m.logs.length === 1 && j.m.notes.length === 1 && j.note?.name === 'Installed', JSON.stringify(j.note));
  }
}

{ // the quiet rule follows the dev reload that really runs: a product build has none, so a bundled plugin gets its notice
  check('HG-quiet: bundled non-strict root, no dev reload -> not quiet (the notice is posted)', guardQuiet({ strict: false }, false) === false);
  check('HG-quiet: bundled non-strict root under dev reload -> quiet', guardQuiet({ strict: false }, true) === true);
  check('HG-quiet: installed strict root -> not quiet, with or without dev reload', guardQuiet({ strict: true }, false) === false && guardQuiet({ strict: true }, true) === false);
  check('HG-quiet: a developer folder -> quiet, with or without dev reload', guardQuiet({ strict: true, folder: true }, false) === true && guardQuiet({ strict: false, folder: true }, false) === true);
  check('HG-devreload: a product build never has dev reload, whatever the option says', effectiveDevReload(undefined, false) === false && effectiveDevReload(true, false) === false && effectiveDevReload(false, false) === false);
  check('HG-devreload: a test build follows the option, default on', effectiveDevReload(undefined, true) === true && effectiveDevReload(true, true) === true && effectiveDevReload(false, true) === false);
  check('HG-devreload+quiet: a product build bundled root is not quiet with the default option', guardQuiet({ strict: false }, effectiveDevReload(undefined, false)) === false);
}

{ // The scan records of one id join. A strict installed copy missing its main page is not quieted by a non-strict bundled copy's
  // record from the same scan (test builds, dev reload), in either order; the notice names the copy that made it loud.
  const loud = { quiet: false, name: 'Installed' }, hush = { quiet: true, name: 'Bundled' };
  check('HG-scanmiss-join: the first record stands alone', JSON.stringify(joinScanMiss(undefined, hush)) === JSON.stringify(hush) && JSON.stringify(joinScanMiss(undefined, loud)) === JSON.stringify(loud));
  check('HG-scanmiss-join: quiet then loud -> loud, named by the loud copy', JSON.stringify(joinScanMiss(hush, loud)) === JSON.stringify(loud), JSON.stringify(joinScanMiss(hush, loud)));
  check('HG-scanmiss-join: loud then quiet -> stays loud, same name', JSON.stringify(joinScanMiss(loud, hush)) === JSON.stringify(loud), JSON.stringify(joinScanMiss(loud, hush)));
  check('HG-scanmiss-join: quiet and quiet -> quiet, first name', JSON.stringify(joinScanMiss(hush, { quiet: true, name: 'Other' })) === JSON.stringify(hush));
  check('HG-scanmiss-join: loud and loud -> loud, first name', JSON.stringify(joinScanMiss(loud, { quiet: false, name: 'Other' })) === JSON.stringify(loud));
}

{ // The suppress boundary. An alert requested at the batch's first miss counts; one a millisecond before does not.
  const first = Date.UTC(2026, 11, 12, 12, 0, 0);
  check('HG-alert-suppress: an alert at firstMissAt suppresses', alertSuppresses(first, first) === true);
  check('HG-alert-suppress: an alert after firstMissAt suppresses', alertSuppresses(first + 4_000, first) === true);
  check('HG-alert-suppress: an alert at firstMissAt - 1 does not suppress', alertSuppresses(first - 1, first) === false);
  check('HG-alert-suppress: no alert does not suppress', alertSuppresses(undefined, first) === false);
}

suite.end();
process.exit();
