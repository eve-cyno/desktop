// Node-only self-test of the AppImage desktop entry (no Electron): node dist/selftest-desktopentry.js
// Every file it writes or removes lives under a throwaway home and XDG_DATA_HOME in the temp directory; the real
// ~/.local/share is never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appId, desktopEntry, desktopEntryPath, ensureDesktopEntry, execLine, iconPath, ICON_SIZES, isAppImageRun, launchCommand, MARKER, removeDesktopIntegration, withPngText } from './desktopentry';
import { trySymlink } from './symlinktest';
import { selftest } from './selfcheck';

const suite = selftest('desktopentry');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const execOf = (cmd: string) => desktopEntry({ id: 'x', name: 'N', exec: execLine(cmd), noDisplay: true }).split('\n').find(l => l.startsWith('Exec='));
check('DE-exec-appimage', execOf(launchCommand({ APPIMAGE: '/home/u/Apps/EVE-Cyno.AppImage' }, '/tmp/x.bin')) === 'Exec=/home/u/Apps/EVE-Cyno.AppImage %u');
check('DE-exec-fallback', launchCommand({}, '/opt/eve') === '/opt/eve');
check('DE-exec-space', execOf('/home/u/My Apps/E.AppImage') === 'Exec="/home/u/My Apps/E.AppImage" %u');
check('DE-exec-escape', execOf('/a/$x"b') === 'Exec="/a/\\\\$x\\\\"b" %u', String(execOf('/a/$x"b')));
check('DE-exec-escape-all', execLine('/a`b\\c') === '"/a\\\\`b\\\\\\\\c" %u', execLine('/a`b\\c'));
check('DE-exec-squote', execLine("/h/it's/E") === `"/h/it's/E" %u`, execLine("/h/it's/E"));
check('DE-exec-percent', execLine('/h/100%u/E') === '/h/100%%u/E %u', execLine('/h/100%u/E'));
check('DE-exec-backslash', execLine('/h/a\\b/E') === '"/h/a\\\\\\\\b/E" %u', execLine('/h/a\\b/E'));
check('DE-exec-reserved', execLine('/h/R&D(old)/E') === '"/h/R&D(old)/E" %u', execLine('/h/R&D(old)/E'));
check('DE-exec-plain', execLine('/h/a=b/E') === '/h/a=b/E %u');
check('DE-app-id', appId(false) === 'dev.evecyno.desktop' && appId(true) === 'dev.evecyno.desktop.test');
check('DE-path-xdg', desktopEntryPath({ XDG_DATA_HOME: '/x/data' }, '/home/u', 'a.b') === path.join('/x/data', 'applications', 'a.b.desktop'));
check('DE-path-default', desktopEntryPath({}, '/home/u', 'a.b') === path.join('/home/u', '.local/share/applications', 'a.b.desktop'));
check('DE-path-relative-xdg', desktopEntryPath({ XDG_DATA_HOME: 'rel' }, '/home/u', 'a.b') === path.join('/home/u', '.local/share/applications', 'a.b.desktop'));
check('DE-icon-sizes', ICON_SIZES.join() === '16,24,32,48,64,128,256,512', ICON_SIZES.join());
check('DE-iconpath-default', iconPath({}, '/home/u', 'a.b', 32) === path.join('/home/u', '.local/share/icons/hicolor/32x32/apps/a.b.png'), iconPath({}, '/home/u', 'a.b', 32));
check('DE-iconpath-xdg', iconPath({ XDG_DATA_HOME: '/x/data' }, '/home/u', 'a.b', 256) === path.join('/x/data', 'icons/hicolor/256x256/apps/a.b.png'));
check('DE-iconpath-relative-xdg', iconPath({ XDG_DATA_HOME: 'rel' }, '/home/u', 'a.b', 16) === path.join('/home/u', '.local/share/icons/hicolor/16x16/apps/a.b.png'));

// A small PNG (the code under test reads chunks only) with or without the generated marker.
const png = (n: number, marked: boolean, salt = 0): Buffer => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 6;
  const base = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', Buffer.from([salt, 1, 2, 3])), chunk('IEND', Buffer.alloc(0))]);
  return marked ? withPngText(base, MARKER.key, MARKER.value) : base;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-'));
try {
  const env = { XDG_DATA_HOME: path.join(tmp, 'data'), APPIMAGE: '/home/u/Apps/E.AppImage', APPDIR: path.join(tmp, 'mount') };
  fs.mkdirSync(env.APPDIR);
  // A junction on Windows: a symbolic link needs Developer Mode or an elevated token there, a junction does not.
  fs.symlinkSync(env.APPDIR, path.join(tmp, 'mount-link'), process.platform === 'win32' ? 'junction' : 'dir');
  const iconDir = path.join(tmp, 'icons-src');
  fs.mkdirSync(iconDir);
  for (const n of ICON_SIZES) fs.writeFileSync(path.join(iconDir, `${n}x${n}.png`), png(n, true));
  const base = { home: tmp, execPath: path.join(tmp, 'mount', 'eve-cyno.bin'), iconDir };
  check('DE-appimage-run exported', isAppImageRun(env, base.execPath) && !isAppImageRun({ ...env, APPDIR: undefined }, base.execPath) && !isAppImageRun(env, '/usr/lib/electron/electron'));
  check('DE-skip-not-appimage', ensureDesktopEntry({ ...base, env: { XDG_DATA_HOME: env.XDG_DATA_HOME }, testBuild: false }) === 'skipped'
    && !fs.existsSync(path.join(tmp, 'data')));
  const noFile = () => !fs.existsSync(path.join(tmp, 'data'));
  check('DE-skip-inherited', ['relative', 'noappdir', 'outside'].every(k => ensureDesktopEntry({ ...base, testBuild: false,
    env: k === 'relative' ? { ...env, APPIMAGE: 'E.AppImage' } : k === 'noappdir' ? { ...env, APPDIR: undefined } : env,
    execPath: k === 'outside' ? '/usr/lib/electron/electron' : base.execPath }) === 'skipped') && noFile());
  const errs: unknown[][] = [];
  const realErr = console.error; console.error = (...a: unknown[]) => { errs.push(a); };
  const inherited = ensureDesktopEntry({ ...base, env: { ...env, APPDIR: path.join(tmp, 'nope') }, testBuild: false });
  console.error = realErr;
  check('DE-skip-logged', inherited === 'skipped' && errs.length === 1 && errs[0].join(' ') === 'DESKTOP_ENTRY_SKIPPED not-appimage' && noFile(), JSON.stringify(errs));
  check('DE-appdir-link', ensureDesktopEntry({ ...base, env: { ...env, APPDIR: path.join(tmp, 'mount-link'), XDG_DATA_HOME: path.join(tmp, 'linkdata') }, testBuild: false }) === 'written');
  check('DE-exec-control', ['/h/a\nMimeType=x', '/h/a\x7f', '/h/a\rb'].every(p => ensureDesktopEntry({ ...base, env: { ...env, APPIMAGE: p }, testBuild: false }) === 'skipped') && noFile());
  const errs2: unknown[][] = [];
  console.error = (...a: unknown[]) => { errs2.push(a); };
  ensureDesktopEntry({ ...base, env: { ...env, APPIMAGE: '/h/100%u/E.AppImage', XDG_DATA_HOME: path.join(tmp, 'pct') }, testBuild: false });
  console.error = realErr;
  check('DE-warn-percent', errs2.length === 1 && errs2[0].join(' ') === 'DESKTOP_ENTRY_WARN percent', JSON.stringify(errs2));
  check('DE-written', ensureDesktopEntry({ ...base, env, testBuild: false }) === 'written');
  const file = path.join(tmp, 'data/applications/dev.evecyno.desktop.desktop');
  const body = fs.readFileSync(file, 'utf8');
  check('DE-content', body === '[Desktop Entry]\nType=Application\nName=EVE-Cyno\nExec=/home/u/Apps/E.AppImage %u\nIcon=dev.evecyno.desktop\nTerminal=false\nNoDisplay=false\nCategories=Game;\nStartupWMClass=dev.evecyno.desktop\nX-EVE-Cyno-Generated=true\n', JSON.stringify(body));
  check('DE-no-mime', !/MimeType/.test(body));
  check('DE-icon-line', body.includes('\nExec=/home/u/Apps/E.AppImage %u\nIcon=dev.evecyno.desktop\n'), body);
  // DE-icon-set: every size of the packaged set lands in the hicolor theme under the app id; a second run writes nothing.
  const icon = (n: number, id = 'dev.evecyno.desktop', data = 'data') => path.join(tmp, data, `icons/hicolor/${n}x${n}/apps/${id}.png`);
  check('DE-icon-set: every size is copied', ICON_SIZES.every(n => fs.existsSync(icon(n)) && fs.readFileSync(icon(n)).equals(fs.readFileSync(path.join(iconDir, `${n}x${n}.png`)))),
    ICON_SIZES.filter(n => !fs.existsSync(icon(n))).join());
  const old = new Date(2020, 0, 1);
  for (const f of [file, ...ICON_SIZES.map(n => icon(n))]) fs.utimesSync(f, old, old);
  check('DE-unchanged', ensureDesktopEntry({ ...base, env, testBuild: false }) === 'unchanged' && fs.statSync(file).mtimeMs === old.getTime());
  check('DE-icon-set: a second run writes no icon', ICON_SIZES.every(n => fs.statSync(icon(n)).mtimeMs === old.getTime()));
  fs.writeFileSync(path.join(iconDir, '64x64.png'), png(64, true, 9));
  check('DE-icon-rewrite', ensureDesktopEntry({ ...base, env, testBuild: false }) === 'written' && fs.readFileSync(icon(64)).equals(png(64, true, 9))
    && ICON_SIZES.filter(n => n !== 64).every(n => fs.statSync(icon(n)).mtimeMs === old.getTime()));
  const errs3: unknown[][] = [];
  console.error = (...a: unknown[]) => { errs3.push(a); };
  const missing = ensureDesktopEntry({ ...base, iconDir: path.join(tmp, 'nope'), env, testBuild: false });
  console.error = realErr;
  check('DE-icon-missing-source', missing === 'unchanged' && errs3.length === 1 && errs3[0].join(' ') === 'DESKTOP_ENTRY_WARN icon'
    && fs.readFileSync(icon(64)).equals(png(64, true, 9)), JSON.stringify(errs3));
  const fresh = { ...env, XDG_DATA_HOME: path.join(tmp, 'order') };
  check('DE-icon-before-entry', ensureDesktopEntry({ ...base, env: fresh, testBuild: false }) === 'written'
    && ICON_SIZES.every(n => fs.statSync(icon(n, 'dev.evecyno.desktop', 'order')).mtimeMs <= fs.statSync(path.join(tmp, 'order/applications/dev.evecyno.desktop.desktop')).mtimeMs));
  check('DE-rewrite-on-change', ensureDesktopEntry({ ...base, env: { ...env, APPIMAGE: '/other.AppImage' }, testBuild: false }) === 'written'
    && fs.readFileSync(file, 'utf8').includes('Exec=/other.AppImage %u'));
  // Product and test build side by side: the test build (here with other icon bytes and another launcher) writes only its own entry
  // and icons; the product's stay byte for byte, and nothing is removed.
  const productFiles = [file, ...ICON_SIZES.map(n => icon(n))];
  const productBefore = productFiles.map(f => fs.readFileSync(f));
  const testIconDir = path.join(tmp, 'icons-src-test');
  fs.mkdirSync(testIconDir);
  for (const n of ICON_SIZES) fs.writeFileSync(path.join(testIconDir, `${n}x${n}.png`), png(n, true, 7));
  check('DE-test-id', ensureDesktopEntry({ ...base, iconDir: testIconDir, env: { ...env, APPIMAGE: '/test/EVE-Cyno-test.AppImage' }, testBuild: true }) === 'written'
    && fs.readFileSync(path.join(tmp, 'data/applications/dev.evecyno.desktop.test.desktop'), 'utf8').includes('Name=EVE-Cyno Test'));
  const testBody = fs.readFileSync(path.join(tmp, 'data/applications/dev.evecyno.desktop.test.desktop'), 'utf8');
  check('DE-wmclass-test', testBody.includes('\nStartupWMClass=dev.evecyno.desktop.test\n'));
  // DE-nodisplay: the product entry shows in the app menu, the test entry stays hidden.
  check('DE-nodisplay: false for the product, true for the test build', fs.readFileSync(file, 'utf8').includes('\nNoDisplay=false\n') && testBody.includes('\nNoDisplay=true\n')
    && !testBody.includes('NoDisplay=false'), testBody);
  check('DE-test-leaves-product', productFiles.every((f, i) => fs.readFileSync(f).equals(productBefore[i]))
    && ICON_SIZES.every(n => fs.readFileSync(icon(n, 'dev.evecyno.desktop.test')).equals(png(n, true, 7)))
    && fs.readdirSync(path.join(tmp, 'data/applications')).sort().join() === 'dev.evecyno.desktop.desktop,dev.evecyno.desktop.test.desktop');

  // DE-remove-only-ours: only files that carry X-EVE-Cyno-Generated=true (the entry's line, the icons' PNG text chunk) go; a foreign file of
  // the same name stays, a link is never followed, and the count is returned.
  {
    const home = path.join(tmp, 'rm-home');
    const renv = { XDG_DATA_HOME: path.join(home, 'xdg') };
    const setup = { home, execPath: path.join(tmp, 'mount', 'eve-cyno.bin'), iconDir, env: { ...env, ...renv } };
    check('DE-remove: setup writes the product and the test integration', ensureDesktopEntry({ ...setup, testBuild: false }) === 'written'
      && ensureDesktopEntry({ ...setup, testBuild: true }) === 'written');
    const ricon = (n: number, id: string) => iconPath(renv, home, id, n);
    const pid = 'dev.evecyno.desktop', tid = 'dev.evecyno.desktop.test';
    // Foreign files of our names: an entry the user wrote (the marker only in a comment) and an icon without the text chunk.
    const userEntry = '[Desktop Entry]\nType=Application\nName=Mine\nExec=/usr/bin/true\n# X-EVE-Cyno-Generated=true\n';
    fs.writeFileSync(desktopEntryPath(renv, home, pid), userEntry);
    fs.writeFileSync(ricon(16, pid), png(16, false));
    // A link named like our 24 px icon that points at a marked file elsewhere: neither the link nor its target may go.
    const target = path.join(tmp, 'elsewhere.png');
    fs.writeFileSync(target, png(24, true));
    fs.rmSync(ricon(24, pid));
    // Windows lets a file symlink be made only with Developer Mode or an elevated token: without one the link case is skipped (said so),
    // and a foreign icon takes the 24 px place so the counts below still hold.
    const linked = trySymlink(target, ricon(24, pid), 'DE-remove-only-ours link case', 'file');
    if (!linked) fs.writeFileSync(ricon(24, pid), png(24, false));
    const testFiles = [desktopEntryPath(renv, home, tid), ...ICON_SIZES.map(n => ricon(n, tid))];
    const n = removeDesktopIntegration({ env: renv, home, testBuild: false });
    const exists = (p: string) => { try { fs.lstatSync(p); return true; } catch { return false; } };
    check('DE-remove-only-ours: the count is the number of files removed (6 of the 8 product icons; the entry is foreign)', n === 6, String(n));
    check('DE-remove-only-ours: our marked product icons are gone', ICON_SIZES.filter(s => s !== 16 && s !== 24).every(s => !exists(ricon(s, pid))));
    check('DE-remove-only-ours: a foreign entry of the same name stays (a marker in a comment is no marker)', fs.readFileSync(desktopEntryPath(renv, home, pid), 'utf8') === userEntry);
    check('DE-remove-only-ours: a foreign icon of the same name stays', fs.readFileSync(ricon(16, pid)).equals(png(16, false)));
    if (linked) check('DE-remove-only-ours: a link is not followed (the link and its target stay)', fs.lstatSync(ricon(24, pid)).isSymbolicLink() && fs.readFileSync(target).equals(png(24, true)));
    check('DE-remove-only-ours: the other build\'s files stay', testFiles.every(exists));
    const nt = removeDesktopIntegration({ env: renv, home, testBuild: true });
    check('DE-remove-only-ours: the test build removes its own entry and icons', nt === 1 + ICON_SIZES.length && testFiles.every(p => !exists(p)), String(nt));
    check('DE-remove-only-ours: a second run removes nothing', removeDesktopIntegration({ env: renv, home, testBuild: true }) === 0 && removeDesktopIntegration({ env: renv, home, testBuild: false }) === 0);
    // The marker must be the entry's own key line: a value of false, or a mention inside another value, is not ours.
    fs.writeFileSync(desktopEntryPath(renv, home, tid), '[Desktop Entry]\nName=x\nX-EVE-Cyno-Generated=false\nComment=X-EVE-Cyno-Generated=true\n');
    check('DE-remove-only-ours: X-EVE-Cyno-Generated=false or a mention in another key is not the marker', removeDesktopIntegration({ env: renv, home, testBuild: true }) === 0 && exists(desktopEntryPath(renv, home, tid)));
    // Without XDG_DATA_HOME it looks under <home>/.local/share of the home it is given (a throwaway one here).
    const home2 = path.join(tmp, 'rm-home2');
    fs.mkdirSync(path.join(home2, '.local/share/applications'), { recursive: true });
    fs.writeFileSync(path.join(home2, '.local/share/applications', `${tid}.desktop`), desktopEntry({ id: tid, name: 'x', exec: 'x', noDisplay: true }));
    check('DE-remove: without XDG_DATA_HOME it looks under <home>/.local/share', removeDesktopIntegration({ env: {}, home: home2, testBuild: true }) === 1
      && !exists(path.join(home2, '.local/share/applications', `${tid}.desktop`)));
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
suite.end();
process.exit();
