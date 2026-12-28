// Node-only self-test of the path rules: node dist/selftest-paths.js. One check (PF-main-unsafe-exits, Linux) starts the built host in
// headless Electron on a throwaway appData; that start ends before it takes a lock or writes anything.
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_BUILD } from './buildinfo';
import { EGRESS_SENSORS, PROFILE_ERROR_TITLE, PathCtx, Profile, appRoot, builtinPluginsDir, cynodBin, devEnv, egressTestSwitches, fixturesDir, iconsDir, pluginDirs, profileErrorText, profileFor, resultsDir, sharedPlugin, testEnvDefaults } from './paths';
import { selftest } from './selfcheck';

const suite = selftest('paths');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const DEV_NAMES = ['EVECYNO_DEV_PLUGIN_DEV_EVECYNO_HELLO', 'EVECYNO_DEV_RESULTS_DIR', 'EVECYNO_DEV_EGRESS', 'EVECYNO_DEV_DNS_BLOCK'];
const allEnv = Object.fromEntries(DEV_NAMES.map((n) => [n, '/evil/' + n]));
const res = path.join('/opt', 'Ścieżka Łódź', 'resources');
const packaged = (platform: NodeJS.Platform): PathCtx => ({
  isPackaged: true, resourcesPath: res, dirname: '/ignored/dist', platform, env: allEnv, userData: '/home/u/.config/EVE-Cyno', testBuild: false,
});
const dev = (platform: NodeJS.Platform, env: Record<string, string | undefined> = {}, testBuild = false): PathCtx => ({
  isPackaged: false, resourcesPath: '/ignored', dirname: '/repo/host/dist', platform, env, userData: '/home/u/.config/EVE-Cyno', testBuild,
});

// cynodBin under a resources path with spaces and a non-ASCII letter
check('cynodBin packaged linux', cynodBin(packaged('linux')) === path.join(res, 'cynod', 'cynod'), cynodBin(packaged('linux')));
check('cynodBin packaged win32', cynodBin(packaged('win32')) === path.join(res, 'cynod', 'cynod.exe'), cynodBin(packaged('win32')));
check('cynodBin path has space and L-stroke', cynodBin(packaged('linux')).includes('Ścieżka Łódź'));
check('cynodBin dev linux', cynodBin(dev('linux')) === path.resolve('/repo/host/dist', '../../cynod/bin/product', 'cynod'), cynodBin(dev('linux')));
check('cynodBin dev test build reads bin/test (the testhooks binary)', cynodBin(dev('linux', {}, true)) === path.resolve('/repo/host/dist', '../../cynod/bin/test', 'cynod') && cynodBin(dev('win32', {}, true)).endsWith(path.join('bin', 'test', 'cynod.exe')), cynodBin(dev('linux', {}, true)));
check('cynodBin dev product never reads bin/test', !cynodBin(dev('linux')).includes(path.join('bin', 'test')) && !cynodBin(dev('win32')).includes(path.join('bin', 'test')));
check('cynodBin packaged is the same for a test build (the config ships its own directory)', cynodBin({ ...packaged('linux'), testBuild: true }) === cynodBin(packaged('linux')));
check('cynodBin dev win32', cynodBin(dev('win32')).endsWith('cynod.exe'));

// The icon set for the desktop integration: resources/icons packaged (extraResources), host/build/icons in dev.
check('iconsDir packaged', iconsDir(packaged('linux')) === path.join(res, 'icons'), iconsDir(packaged('linux')));
check('iconsDir dev is host/build/icons', iconsDir(dev('linux')) === path.resolve('/repo/host/dist', '..', 'build', 'icons'), iconsDir(dev('linux')));
// appRoot packaged vs dev
check('appRoot packaged', appRoot(packaged('linux')) === path.join(res, 'app-resources'), appRoot(packaged('linux')));
check('appRoot dev is host/', appRoot(dev('linux')) === path.resolve('/repo/host'), appRoot(dev('linux')));
check('plugin packaged', sharedPlugin('dev.evecyno.hello', packaged('linux')) === path.join(res, 'app-resources', 'test-plugins', 'dev.evecyno.hello'), sharedPlugin('dev.evecyno.hello', packaged('linux')));
check('plugin dev', sharedPlugin('dev.evecyno.hello', dev('linux')) === path.resolve('/repo/host/test/fixtures/plugins/dev.evecyno.hello'), sharedPlugin('dev.evecyno.hello', dev('linux')));

// where the loader looks: built-in, installed (under userData), and the fixtures only in test builds (no duplicates when packaged)
check('pluginDirs product', JSON.stringify(pluginDirs(false, packaged('linux'))) === JSON.stringify([path.join(res, 'app-resources', 'plugins'), path.join('/home/u/.config/EVE-Cyno', 'plugins', 'installed')]), JSON.stringify(pluginDirs(false, packaged('linux'))));
check('pluginDirs test dev, test mode', pluginDirs(true, dev('linux'), 'tray').length === 3 && pluginDirs(true, dev('linux'), 'tray')[2] === path.resolve('/repo/host/test/fixtures/plugins'), JSON.stringify(pluginDirs(true, dev('linux'), 'tray')));
check('pluginDirs R21: test build without a mode has no fixtures', pluginDirs(true, dev('linux')).length === 2 && pluginDirs(true, dev('linux'), '').length === 2);
check('pluginDirs R21: EVECYNO_FIXTURES=1 adds them', pluginDirs(true, { ...dev('linux'), env: { EVECYNO_FIXTURES: '1' } }).length === 3);
check('pluginDirs R21: a product build never has fixtures', pluginDirs(false, { ...dev('linux'), env: { EVECYNO_FIXTURES: '1' } }, 'tray').length === 2);
// A packaged test build keeps its fixtures in their own directory, not in the built-in one a plain start scans.
const builtinPkg = path.join(res, 'app-resources', 'plugins'), installedPkg = path.join('/home/u/.config/EVE-Cyno', 'plugins', 'installed');
check('PD-fixtures-own-dir: a packaged test build\'s fixtures directory is not the built-in plugins directory', ['linux', 'win32'].every(pl => {
  const c = packaged(pl as NodeJS.Platform);
  return fixturesDir(c) === path.join(res, 'app-resources', 'test-plugins') && builtinPluginsDir(c) === builtinPkg && fixturesDir(c) !== builtinPluginsDir(c);
}), `${fixturesDir(packaged('linux'))} ${builtinPluginsDir(packaged('linux'))}`);
check('PD-packaged-plain: a plain start of a test package (no mode, no EVECYNO_FIXTURES) scans no fixtures directory',
  JSON.stringify(pluginDirs(true, packaged('linux'))) === JSON.stringify([builtinPkg, installedPkg]) && JSON.stringify(pluginDirs(true, packaged('win32'), '')) === JSON.stringify([builtinPkg, installedPkg]),
  JSON.stringify(pluginDirs(true, packaged('linux'))));
check('PD-packaged-mode: a test package with a --test= mode scans its fixtures directory too',
  JSON.stringify(pluginDirs(true, packaged('linux'), 'tray')) === JSON.stringify([builtinPkg, installedPkg, path.join(res, 'app-resources', 'test-plugins')]), JSON.stringify(pluginDirs(true, packaged('linux'), 'tray')));
check('PD-packaged-env: EVECYNO_FIXTURES=1 adds them to a plain start of a test package, never to a product package',
  pluginDirs(true, { ...packaged('linux'), env: { EVECYNO_FIXTURES: '1' } }).includes(path.join(res, 'app-resources', 'test-plugins'))
  && !pluginDirs(false, { ...packaged('linux'), env: { EVECYNO_FIXTURES: '1' } }, 'tray').some(d => d.endsWith('test-plugins')));

// dev overrides: honoured in dev, ignored when packaged
check('devEnv honoured in dev', devEnv('EGRESS', dev('linux', { EVECYNO_DEV_EGRESS: 'deny' })) === 'deny');
check('devEnv unset in dev', devEnv('EGRESS', dev('linux')) === undefined);
check('plugin override honoured in dev', sharedPlugin('dev.evecyno.hello', dev('linux', { EVECYNO_DEV_PLUGIN_DEV_EVECYNO_HELLO: '/x/hello' })) === '/x/hello');
check('results override honoured in dev', resultsDir(dev('linux', { EVECYNO_DEV_RESULTS_DIR: '/x/r' })) === '/x/r');
check('results default dev', resultsDir(dev('linux')) === path.resolve('/repo/host/tmp/results'), resultsDir(dev('linux')));
check('legacy POC_ names are not read', sharedPlugin('dev.evecyno.hello', dev('linux', { POC_TEST_PLUGIN_HELLO: '/x' })) !== '/x'
  && resultsDir(dev('linux', { POC_RESULTS_DIR: '/x' })) !== '/x'
  && devEnv('EGRESS', dev('linux', { POC_EGRESS: 'deny' })) === undefined);

const p = packaged('linux');
check('plugin override ignored when packaged', sharedPlugin('dev.evecyno.hello', p) === path.join(res, 'app-resources', 'test-plugins', 'dev.evecyno.hello'));
check('results override ignored when packaged', resultsDir(p) === path.join('/home/u/.config/EVE-Cyno', 'results'), resultsDir(p));
for (const n of ['EGRESS', 'DNS_BLOCK']) check(`EVECYNO_DEV_${n} ignored when packaged`, devEnv(n, p) === undefined);
check('every EVECYNO_DEV_* ignored when packaged', DEV_NAMES.every((n) => devEnv(n.replace('EVECYNO_DEV_', ''), p) === undefined));

// Production sign-in uses the loopback callback (no URL scheme), so no host source registers a protocol client.
const srcDir = __dirname.endsWith('dist') ? path.resolve(__dirname, '../src') : __dirname;
const srcs = fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts') && f !== 'selftest-paths.ts');
const callers = srcs.filter((f) => /setAsDefaultProtocolClient\s*\(/.test(fs.readFileSync(path.join(srcDir, f), 'utf8')));
check('no setAsDefaultProtocolClient call in host sources', callers.length === 0, callers.join(','));
// The electron-builder config lives in electron-builder.config.cjs (product) and electron-builder.test.cjs (adds fixtures).
const pkg = { build: require(path.resolve(srcDir, '../electron-builder.config.cjs')) as { files?: string[]; extraResources?: { from: string }[] } };
const testCfg = require(path.resolve(srcDir, '../electron-builder.test.cjs')) as { extraResources: { from: string; to: string }[]; directories?: { output?: string }; appId?: string; artifactName?: string };
check('test build has its own output, appId and artifact name', testCfg.directories?.output === 'release-test' && testCfg.appId === 'dev.evecyno.desktop.test' && /-test\./.test(testCfg.artifactName ?? ''));
check('product build ships no fixture plugins', !(pkg.build.files ?? []).every(f => f !== '!test/fixtures/**') && !pkg.build.extraResources!.some(r => r.from.startsWith('test/')));
check('test build adds the fixture plugins', testCfg.extraResources.some(r => r.from.startsWith('test/fixtures/plugins')));
// The package puts them where the packaged fixturesDir reads them, and no test entry (a `from` under test/) lands in the built-in plugins
// directory; real built-in plugins may ship there later from their own sources.
const fixtureRes = testCfg.extraResources.filter(r => r.from.startsWith('test/fixtures/plugins'));
const builtinDir = builtinPluginsDir(packaged('linux'));
const testIntoBuiltin = (rs: { from: string; to: string }[]) => rs.filter(r => r.from.startsWith('test/'))
  .some(r => path.join(res, r.to).startsWith(builtinDir + path.sep) || path.join(res, r.to) === builtinDir);
check('PD-builder-fixtures-to: the test package ships the fixtures to the packaged fixturesDir, not to app-resources/plugins',
  fixtureRes.length === 1 && path.join(res, fixtureRes[0].to) === fixturesDir(packaged('linux')) + path.sep && !testIntoBuiltin(testCfg.extraResources),
  JSON.stringify(testCfg.extraResources.map(r => r.to)));
check('PD-builder-fixtures-to: a built-in plugin from its own source may go to app-resources/plugins, an entry from test/ may not',
  !testIntoBuiltin([{ from: 'plugins/', to: 'app-resources/plugins/' }]) && testIntoBuiltin([{ from: 'test/fixtures/extra/', to: 'app-resources/plugins/x/' }])
  && testIntoBuiltin([{ from: 'test/x/', to: 'app-resources/plugins' }]));
check('host/package.json has no build key (config lives in electron-builder.*.cjs)', !('build' in JSON.parse(fs.readFileSync(path.resolve(srcDir, '../package.json'), 'utf8'))));
for (const [name, cfg] of [['product', pkg.build], ['test', testCfg]] as const) {
  check(`${name} builder config has no protocols key`, !('protocols' in cfg));
  check(`${name} builder config has no scheme registration anywhere`, !/protocols|x-scheme-handler|eveauth/.test(JSON.stringify(cfg)), JSON.stringify(cfg).match(/protocols|x-scheme-handler|eveauth/)?.[0]);
}
check('the selftest console guard is not packaged', (pkg.build?.files ?? []).includes('!dist/nameguard.js') && (pkg.build?.files ?? []).includes('!dist/selftest-*.js'));

// The test userData override must be an active top-level statement that runs before anything reads userData.
const stripComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, (m) => ' '.repeat(m.length));
const mainSrc = stripComments(fs.readFileSync(path.join(srcDir, 'main.ts'), 'utf8'));
const setPathAt = mainSrc.search(/^ {2}app\.setPath\('userData', profile\.userData\);/m);
// getPath('appData') is what picks the profile directory; any other getPath must come after the userData override.
const firstAt = (needle: string) => (needle === 'getPath(' ? mainSrc.search(/getPath\((?!'appData')/) : mainSrc.indexOf(needle));
for (const needle of ['devEnv(', 'getPath(', 'requestSingleInstanceLock']) {
  const at = firstAt(needle);
  check(`main.ts sets the test userData before ${needle}`, setPathAt >= 0 && (at < 0 || setPathAt < at), `setPath@${setPathAt} ${needle}@${at}`);
}
check('paths.ts reads userData lazily (appRoot() runs before app.setPath)', /get userData\(\)\s*\{\s*return app\.getPath\('userData'\)/.test(stripComments(fs.readFileSync(path.join(srcDir, 'paths.ts'), 'utf8'))));
{
  let reads = 0;
  const lazy: PathCtx = { isPackaged: false, resourcesPath: '/r', dirname: '/h/dist', platform: 'linux', env: {}, testBuild: false, get userData() { reads++; return '/u'; } };
  appRoot(lazy);
  check('appRoot() and the profile root never read userData', reads === 0 && testEnvDefaults({}, 'x', '/t', appRoot(lazy)).EVECYNO_TEST_USER_DATA !== undefined && reads === 0);
}
check('paths.ts has no top-level getPath( call', !/^[^\s}\])][^\n]*getPath\(/m.test(stripComments(fs.readFileSync(path.join(srcDir, 'paths.ts'), 'utf8'))));

// Every selftest-*.ts must be in both runner lists (test.sh, test.ps1), or it silently never runs.
{
  const root = path.resolve(srcDir, '..', '..');
  const names = fs.readdirSync(srcDir).filter(f => /^selftest-.+\.ts$/.test(f)).map(f => f.slice(9, -3));
  const sh = fs.readFileSync(path.join(root, 'test.sh'), 'utf8');
  const ps = fs.readFileSync(path.join(root, 'test.ps1'), 'utf8');
  const missing = names.filter(n => !new RegExp(`(^|[ ,'])${n}([ ,';])`).test(sh.split('\n').find(l => l.includes('for t in')) ?? '') ||
    !new RegExp(`'${n}'`).test(ps.split('\n').find(l => l.includes('foreach ($t in')) ?? ''));
  check('selftests are in both runner lists', names.length >= 10 && missing.length === 0, missing.join());
}

// The store-core suite needs the shipped runtime (setAuthorizer, the pinned SQLite; Windows run 2026-11-04: system Node 22 failed 66 of 67). test.ps1 runs it once, inside selftest-store (Electron as Node).
// plugin-fitmanager's and plugin-assets' tests use the store fake, which needs the same (Windows run 2026-11-05: 111 of 1599 failed on system Node 22).
{
  const ps = fs.readFileSync(path.join(path.resolve(srcDir, '..', '..'), 'test.ps1'), 'utf8').split('\n');
  for (const step of ['plugin-fitmanager', 'plugin-assets']) {
    const i = ps.findIndex(l => l.includes(`Step '${step}' `));
    const block = ps.slice(Math.max(0, i - 2), i + 1).join('\n');
    check(`test.ps1 runs the ${step} tests on Electron as Node`, i >= 0 && /ELECTRON_RUN_AS_NODE = '1'/.test(block) &&
      new RegExp(`Step '${step}' \\$Limit \\(Join-Path \\$Root 'host\\\\node_modules\\\\electron\\\\dist\\\\electron\\.exe'\\)`).test(block), block.slice(0, 200));
  }
  // The suite must not run a second time as its own step: selftest-store runs every build/test/*.test.js (ST-package-suite-on-shipped-runtime), on Electron as Node.
  const loop = ps.findIndex(l => l.includes("$t -eq 'store'") && l.includes('elseif'));
  const loopBlock = ps.slice(Math.max(0, loop), loop + 3).join('\n');
  check('test.ps1 runs the store-core suite once',
    !ps.some(l => l.includes("Step 'store-core' ")) && ps.some(l => l.includes("Step 'store-core-build'")) &&
    loop >= 0 && /ELECTRON_RUN_AS_NODE = '1'/.test(loopBlock) && /Step "selftest-\$t" \$Limit \(Join-Path \$Root 'host\\node_modules\\electron\\dist\\electron\.exe'\)/.test(loopBlock), loopBlock.slice(0, 200));
  const st = fs.readFileSync(path.join(srcDir, 'selftest-store.ts'), 'utf8');
  check('selftest-store runs the whole store-core suite on the shipped runtime', st.includes('ST-package-suite-on-shipped-runtime') && st.includes("'--test'") && st.includes('.test.js'));
  // Windows PowerShell 5.1 reads a script without a BOM as ANSI: one non-ASCII byte (the U+2139 in a comment, commit 588bac8e) garbles it.
  const bytes = fs.readFileSync(path.join(path.resolve(srcDir, '..', '..'), 'test.ps1'));
  const bad = bytes.findIndex(b => b >= 0x80);
  check('test.ps1 stays ASCII', bad < 0, `first non-ASCII byte at offset ${bad}`);
}

// ---- profileFor: the one way to a profile (a test build always uses its own, decided 2026-10-22) ----------------------
// Every case injects appData, env, tmpRoot and the platform: nothing here reads or writes the real <appData>. The labels carry no path.
{
  const AD = '/home/u/.config';
  const prodRoot = path.join(AD, 'eve-cyno-desktop');
  const PROD = { userData: path.join(prodRoot, 'electron'), cynodData: path.join(prodRoot, 'cynod'), keychainService: 'eve-cyno-desktop' };
  const TEST = { userData: path.join(AD, 'eve-cyno-desktop-test', 'electron'), cynodData: path.join(AD, 'eve-cyno-desktop-test', 'cynod'), keychainService: 'eve-cyno-desktop-test' };
  type Want = { userData: string; cynodData: string; keychainService: string };
  const same = (a: Profile, b: Want) => a.userData === b.userData && a.cynodData === b.cynodData && a.keychainService === b.keychainService;
  const show = (p: Profile) => JSON.stringify(p);
  const pf = (testBuild: boolean, mode: string | null, env: NodeJS.ProcessEnv, appData = AD) => profileFor(testBuild, mode, env, appData, '/t', '/r');
  // POSIX rules on every host, for the checks whose POSIX-style directories must be allowed: under Windows rules (pf on a Windows host)
  // `/x/e` and `\home\u\...` have no drive, so they are relative to the current drive and rightly refused (PF-relative-refused-win). The
  // Windows rules have their own -win cases.
  const pfx = (testBuild: boolean, mode: string | null, env: NodeJS.ProcessEnv) => profileFor(testBuild, mode, env, AD, '/t', '/r', 'linux');
  const throws = (f: () => unknown): string => { try { f(); return ''; } catch (e) { return String((e as Error).message ?? e) || 'threw'; } };

  // product: the product profile and service whatever the env and the flag say; it never even reads the env
  let reads = 0;
  const ov = { EVECYNO_TEST_USER_DATA: '/x/e', CYNOD_DATA_DIR: '/x/c', CYNOD_KEYCHAIN_SERVICE: 'mine' };
  const watched = new Proxy({ ...ov }, {
    get: (t, k) => { reads++; return Reflect.get(t, k); }, has: (t, k) => { reads++; return Reflect.has(t, k); },
    ownKeys: (t) => { reads++; return Reflect.ownKeys(t); }, getOwnPropertyDescriptor: (t, k) => { reads++; return Reflect.getOwnPropertyDescriptor(t, k); },
  });
  const prodPlain = pf(false, null, watched), prodMode = pf(false, 'egress', watched);
  check('PF-product', same(prodPlain, PROD) && same(prodMode, PROD) && prodPlain.refused.length === 0 && prodMode.refused.length === 0, show(prodPlain));
  check('PF-product-reads-no-env', reads === 0, String(reads));
  check('PF-product-win', same(profileFor(false, null, {}, 'C:\\U\\AppData\\Roaming', 'C:\\T', 'C:\\r', 'win32'),
    { userData: path.join('C:\\U\\AppData\\Roaming', 'eve-cyno-desktop', 'electron'), cynodData: path.join('C:\\U\\AppData\\Roaming', 'eve-cyno-desktop', 'cynod'), keychainService: 'eve-cyno-desktop' }));

  // test build, plain start: its own persistent profile and keychain service
  const plain = pf(true, null, {});
  check('PF-test-plain-own-profile', same(plain, TEST) && plain.refused.length === 0, show(plain));
  // test build with a mode: today's throwaway profile under tmp (testEnvDefaults, unchanged)
  const d = testEnvDefaults({}, 'egress', '/t', '/r');
  const moded = pf(true, 'egress', {});
  check('PF-test-mode-tmp', same(moded, { userData: d.EVECYNO_TEST_USER_DATA, cynodData: d.CYNOD_DATA_DIR, keychainService: d.CYNOD_KEYCHAIN_SERVICE }), show(moded));
  check('PF-test-empty-mode-tmp', same(pf(true, '', {}), { userData: testEnvDefaults({}, '', '/t', '/r').EVECYNO_TEST_USER_DATA, cynodData: d.CYNOD_DATA_DIR, keychainService: 'eve-cyno-desktop-test-run' }));
  // A mode run's own service is not the test profile's (a sign-in made by hand there survives every automated run); an explicit one still
  // wins, the test profile's included, and the product's never
  check('PF-mode-run-service', moded.keychainService === 'eve-cyno-desktop-test-run' && plain.keychainService === 'eve-cyno-desktop-test'
    && pf(true, 'egress', { CYNOD_KEYCHAIN_SERVICE: 'eve-cyno-desktop-test' }).keychainService === 'eve-cyno-desktop-test'
    && pf(true, 'egress', { CYNOD_KEYCHAIN_SERVICE: 'EVE-Cyno-Desktop' }).keychainService === 'eve-cyno-desktop-test-run', show(moded));
  // ...and every automated run names it: the runners and the updater mode's product start (a plain start, so it sets the service itself)
  {
    const root = path.resolve(srcDir, '..', '..');
    const sets = [['test.sh', /CYNOD_KEYCHAIN_SERVICE=([\w-]+)/g], ['test.ps1', /CYNOD_KEYCHAIN_SERVICE\s*(?:=|-ne)\s*'([\w-]+)'/g], ['host/src/testmode-updater.ts', /CYNOD_KEYCHAIN_SERVICE: ([\w-]+)/g]] as const;
    const found = sets.map(([f, re]) => [f, [...fs.readFileSync(path.join(root, f), 'utf8').matchAll(re)].map(x => x[1])] as const);
    check('PF-runners-test-run-service', found.every(([, v]) => v.length > 0 && v.every(x => x === 'eve-cyno-desktop-test-run' || x === 'TEST_RUN_KEYCHAIN_SERVICE')), JSON.stringify(found));
  }
  // explicit overrides still win in a test build; an empty one counts as unset
  check('PF-override-wins', [null, 'egress'].every(m => { const r = pfx(true, m, ov); return same(r, { userData: '/x/e', cynodData: '/x/c', keychainService: 'mine' }) && r.refused.length === 0; }));
  check('PF-override-wins-win', [null, 'egress'].every(m => {
    const r = profileFor(true, m, { EVECYNO_TEST_USER_DATA: 'D:\\x\\e', CYNOD_DATA_DIR: '\\\\srv\\share\\c', CYNOD_KEYCHAIN_SERVICE: 'mine' }, 'C:\\U', 'C:\\T', 'C:\\r', 'win32');
    return r.userData === 'D:\\x\\e' && r.cynodData === '\\\\srv\\share\\c' && r.keychainService === 'mine' && r.refused.length === 0;
  }));
  check('PF-empty-is-unset', same(pf(true, null, { EVECYNO_TEST_USER_DATA: '', CYNOD_DATA_DIR: '', CYNOD_KEYCHAIN_SERVICE: '' }), TEST));
  // a relative directory would follow the working directory, and Electron's setPath refuses it: refused like the product's
  const rel = pf(true, null, { EVECYNO_TEST_USER_DATA: 'tmp/me', CYNOD_DATA_DIR: 'rel/c' });
  check('PF-relative-refused', same(rel, TEST) && rel.refused.join() === 'EVECYNO_TEST_USER_DATA,CYNOD_DATA_DIR', show(rel));
  const wrel = (o: string) => profileFor(true, null, { CYNOD_DATA_DIR: o }, 'C:\\U', 'C:\\T', 'C:\\r', 'win32').cynodData === o;
  check('PF-relative-refused-win: C:x, \\x and x are refused; C:\\x, C:/x and \\\\server\\share\\x are kept',
    !['C:c', '\\c', 'c', 'c\\d', '/c'].some(wrel) && ['C:\\c', 'D:/c', '\\\\srv\\share\\c'].every(wrel));
  // A directory override with a `..` segment is refused before it is resolved (through a link `..` is not what path.resolve makes of it);
  // dots inside a name are no segment, and the service is no path
  const dd = pf(true, null, { EVECYNO_TEST_USER_DATA: '/x/a/../e', CYNOD_DATA_DIR: '../c', CYNOD_KEYCHAIN_SERVICE: '..' });
  check('PF-dotdot-refused', same(dd, { ...TEST, keychainService: '..' }) && dd.refused.join() === 'EVECYNO_TEST_USER_DATA,CYNOD_DATA_DIR', show(dd));
  check('PF-dotdot-in-a-name-allowed', ['/x/a..b/e', '/x/..a/e', '/x/a../e', '/x/.../e'].every(o => pfx(true, null, { EVECYNO_TEST_USER_DATA: o }).userData === o));
  check('PF-dotdot-in-a-name-allowed-win', ['D:\\x\\a..b\\e', 'D:\\x\\..a\\e', 'D:/x/a../e', 'D:\\x\\...\\e'].every(o =>
    profileFor(true, null, { EVECYNO_TEST_USER_DATA: o }, 'C:\\U', 'C:\\T', 'C:\\r', 'win32').userData === o));
  const wdd = profileFor(true, null, { EVECYNO_TEST_USER_DATA: 'D:\\x\\..\\e', CYNOD_DATA_DIR: 'D:/x/../c' }, 'C:\\U', 'C:\\T', 'C:\\r', 'win32');
  check('PF-dotdot-refused-win', wdd.refused.join() === 'EVECYNO_TEST_USER_DATA,CYNOD_DATA_DIR' && wdd.userData === 'C:\\U\\eve-cyno-desktop-test\\electron', show(wdd));

  // an override that reaches the product's profile or service is refused (named in `refused`) and the test default is used
  const badDirs = [PROD.userData, PROD.cynodData, prodRoot, prodRoot + '/', path.join(prodRoot, 'electron', 'Partitions'), AD, '/',
    path.join(AD, 'eve-cyno-desktop-test') + '/../eve-cyno-desktop/cynod', AD + '//eve-cyno-desktop/./electron', path.relative(process.cwd(), PROD.cynodData), path.join(prodRoot, '..x')];
  badDirs.forEach((bad, i) => {
    const r = pf(true, null, { EVECYNO_TEST_USER_DATA: bad, CYNOD_DATA_DIR: bad });
    check(`PF-refuse-dir-${i}`, same(r, TEST) && r.refused.join() === 'EVECYNO_TEST_USER_DATA,CYNOD_DATA_DIR', show(r));
  });
  ['eve-cyno-desktop', 'EVE-Cyno-Desktop', ' eve-cyno-desktop\t', 'eve-cyno-desktop:character'].forEach((bad, i) => {
    const r = pf(true, null, { CYNOD_KEYCHAIN_SERVICE: bad });
    check(`PF-refuse-service-${i}`, same(r, TEST) && r.refused.join() === 'CYNOD_KEYCHAIN_SERVICE', show(r));
  });
  const rm = pf(true, 'egress', { EVECYNO_TEST_USER_DATA: PROD.userData, CYNOD_DATA_DIR: PROD.cynodData, CYNOD_KEYCHAIN_SERVICE: 'eve-cyno-desktop' });
  check('PF-refuse-with-mode', same(rm, { userData: d.EVECYNO_TEST_USER_DATA, cynodData: d.CYNOD_DATA_DIR, keychainService: 'eve-cyno-desktop-test-run' }) && rm.refused.length === 3, show(rm));
  // neighbours of the product root are not inside it (whole path segments): the test profile, names that only start alike
  check('PF-sibling-allowed', ['eve-cyno-desktop-test', 'eve-cyno-desktop2', 'eve-cyno-desktop.bak'].every(n => {
    const o = path.posix.join(AD, n, 'x'); const r = pfx(true, null, { EVECYNO_TEST_USER_DATA: o }); return r.userData === o && r.refused.length === 0;
  }));
  check('PF-sibling-allowed-win', ['eve-cyno-desktop-test', 'EVE-Cyno-Desktop2', 'eve-cyno-desktop.bak'].every(n => {
    const o = path.win32.join('C:\\U', n, 'x'); const r = profileFor(true, null, { EVECYNO_TEST_USER_DATA: o }, 'C:\\U', 'C:\\T', 'C:\\r', 'win32');
    return r.userData === o && r.refused.length === 0;
  }));
  check('PF-service-neighbours-allowed', ['eve-cyno-desktop-test', 'eve-cyno-desktop-dev', 'eve-cyno-desktopx', 'x:eve-cyno-desktop'].every(s => pf(true, null, { CYNOD_KEYCHAIN_SERVICE: s }).keychainService === s));
  // a default that would reach the product (a TMPDIR inside it) has no safe fallback: it throws, with no path in the message
  const tmpInside = throws(() => profileFor(true, 'egress', {}, AD, path.join(prodRoot, 'tmp'), '/r'));
  check('PF-default-inside-product-throws', tmpInside !== '' && !/[\\/]/.test(tmpInside), tmpInside);
  const appDataInside = throws(() => profileFor(true, null, {}, '/', '/t', '/r')); // appData '/' still has the test root beside the product's
  check('PF-root-appdata-ok', appDataInside === '' && pf(true, null, {}, '/').userData === path.join('/', 'eve-cyno-desktop-test', 'electron'));

  // Windows: %APPDATA% with a space and non-ASCII letters; Windows paths compare without case and with either slash
  const WAD = 'C:\\Users\\Łukasz Żółć\\AppData\\Roaming';
  const wpf = (env: NodeJS.ProcessEnv, mode: string | null = null) => profileFor(true, mode, env, WAD, 'C:\\Temp', 'C:\\r', 'win32');
  const w = wpf({});
  check('PF-win-test-plain', w.userData === 'C:\\Users\\Łukasz Żółć\\AppData\\Roaming\\eve-cyno-desktop-test\\electron'
    && w.cynodData === 'C:\\Users\\Łukasz Żółć\\AppData\\Roaming\\eve-cyno-desktop-test\\cynod' && w.keychainService === 'eve-cyno-desktop-test', show(w));
  const wbad = wpf({ EVECYNO_TEST_USER_DATA: 'c:\\users\\łukasz żółć\\appdata\\roaming\\EVE-CYNO-DESKTOP\\electron', CYNOD_DATA_DIR: 'C:/Users/Łukasz Żółć/AppData/Roaming/eve-cyno-desktop/cynod' });
  check('PF-win-refuse-case-and-slash', same(wbad, w) && wbad.refused.length === 2, show(wbad));
  check('PF-win-other-drive-allowed', wpf({ CYNOD_DATA_DIR: 'D:\\eve-cyno-desktop\\cynod' }).cynodData === 'D:\\eve-cyno-desktop\\cynod');

  // links: the real path counts (an override through a link, a dangling link, appData through a link, a test root linked to the product's)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-profile-'));
  try {
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    // the temp dir holds the user name on Windows: the output shows it as <tmp>
    const showT = (r: Profile) => JSON.stringify({ ...r, userData: r.userData.split(tmp).join('<tmp>'), cynodData: r.cynodData.split(tmp).join('<tmp>') });
    const ad = path.join(tmp, 'cfg'), pr = path.join(ad, 'eve-cyno-desktop'), want = { userData: path.join(ad, 'eve-cyno-desktop-test', 'electron'), cynodData: path.join(ad, 'eve-cyno-desktop-test', 'cynod'), keychainService: 'eve-cyno-desktop-test' };
    fs.mkdirSync(path.join(pr, 'electron'), { recursive: true });
    fs.symlinkSync(pr, path.join(tmp, 'link'), kind);
    const viaLink = profileFor(true, null, { EVECYNO_TEST_USER_DATA: path.join(tmp, 'link', 'electron'), CYNOD_DATA_DIR: path.join(tmp, 'link', 'cynod', 'deeper') }, ad, tmp, '/r');
    check('PF-link-refused', same(viaLink, want) && viaLink.refused.length === 2, showT(viaLink));
    const ad2 = path.join(tmp, 'cfg2');
    fs.mkdirSync(ad2);
    fs.symlinkSync(path.join(ad2, 'eve-cyno-desktop'), path.join(tmp, 'dangling'), kind); // the product root does not exist yet
    const dangling = profileFor(true, null, { CYNOD_DATA_DIR: path.join(tmp, 'dangling', 'cynod') }, ad2, tmp, '/r');
    check('PF-dangling-link-refused', dangling.refused.join() === 'CYNOD_DATA_DIR' && dangling.cynodData === path.join(ad2, 'eve-cyno-desktop-test', 'cynod'), showT(dangling));
    fs.symlinkSync(ad, path.join(tmp, 'cfglink'), kind);
    const adLink = profileFor(true, null, { EVECYNO_TEST_USER_DATA: path.join(pr, 'electron') }, path.join(tmp, 'cfglink'), tmp, '/r');
    check('PF-appdata-link-refused', adLink.refused.join() === 'EVECYNO_TEST_USER_DATA', showT(adLink));
    // <link>/.. is the parent of the link's target on disk but the link's own parent to path.resolve: lexically outside the product, on disk in it
    fs.mkdirSync(path.join(ad, 'sub'));
    fs.symlinkSync(path.join(ad, 'sub'), path.join(tmp, 'up'), kind);
    const viaUp = path.join(tmp, 'up') + path.sep + '..' + path.sep + path.join('eve-cyno-desktop', 'electron');
    check('PF-dotdot-link-control: the lexical form is outside the product root', !path.resolve(viaUp).startsWith(pr));
    const upRes = profileFor(true, null, { EVECYNO_TEST_USER_DATA: viaUp }, ad, tmp, '/r');
    check('PF-dotdot-link-refused', same(upRes, want) && upRes.refused.join() === 'EVECYNO_TEST_USER_DATA', showT(upRes));
    fs.symlinkSync(pr, path.join(ad, 'eve-cyno-desktop-test'), kind);
    const linkedRoot = throws(() => profileFor(true, null, {}, ad, tmp, '/r'));
    check('PF-linked-test-root-throws', linkedRoot !== '' && !linkedRoot.includes(tmp), linkedRoot.split(tmp).join('<tmp>'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  // The invariant over a grid of adversarial inputs: a test build never lands on or around the product root, nor on its service.
  const within = (a: string, b: string) => { const r = path.relative(b, a); return r === '' || !(r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)); };
  const hits = (p: string) => within(path.resolve(p), prodRoot) || within(prodRoot, path.resolve(p));
  const dirs = [undefined, '', PROD.userData, PROD.cynodData, prodRoot, AD, '/', '/x/ok', 'rel/x', path.join(AD, 'eve-cyno-desktop-test')];
  const svcs = [undefined, '', 'eve-cyno-desktop', 'EVE-CYNO-DESKTOP', 'eve-cyno-desktop:x', 'mine'];
  let grid = 0, bad = 0;
  for (const mode of [null, '', 'egress']) for (const u of dirs) for (const c of dirs) for (const s of svcs) {
    const r = pf(true, mode, { EVECYNO_TEST_USER_DATA: u, CYNOD_DATA_DIR: c, CYNOD_KEYCHAIN_SERVICE: s });
    const k = r.keychainService.trim().toLowerCase();
    grid++;
    if (hits(r.userData) || hits(r.cynodData) || k === 'eve-cyno-desktop' || k.startsWith('eve-cyno-desktop:')) bad++;
  }
  check('PF-test-never-product (grid)', grid === 1800 && bad === 0, `${bad}/${grid}`);

  // main.ts reaches the profile only through profileFor: no second rule, no product fallback of its own
  const m = stripComments(fs.readFileSync(path.join(srcDir, 'main.ts'), 'utf8'));
  check('PF-main-only-profileFor', /^ {2}profile = profileFor\(TEST_BUILD, resolvedMode, process\.env, app\.getPath\('appData'\), os\.tmpdir\(\), appRoot\(\)\);$/m.test(m)
    && /^const userData = profile\.userData;$/m.test(m) && /CYNOD_DATA_DIR: profile\.cynodData,/.test(m) && /CYNOD_KEYCHAIN_SERVICE: profile\.keychainService,/.test(m)
    && !/productUserData|productCynodData|testEnvDefaults|EVECYNO_TEST_USER_DATA|process\.env\.CYNOD_|['"`]eve-cyno-desktop/.test(m));
  check('PF-main-logs-names-only', /for \(const name of profile\.refused\) console\.error\('TEST_PROFILE_REFUSED', name\);/.test(m));
  // profileFor, the profile directory and the userData switch are one guarded step: a throw in any of them ends the start at once,
  // before the lock; nothing else in main.ts creates the directory or switches userData
  const step = /^try \{\n {2}profile = profileFor\([^\n]*\n {2}profileDir = profile\.userData;\n {2}for \(const name of profile\.refused\)[^\n]*\n {2}fs\.mkdirSync\(profile\.userData, \{ recursive: true \}\);\n {2}app\.setPath\('userData', profile\.userData\);\n\} catch \(e\) \{\n {2}const code = [^\n]*\n {2}console\.error\(TEST_BUILD \? 'TEST_PROFILE_UNSAFE' : 'PROFILE_UNUSABLE', code\);\n {2}if \(resolvedMode === null\) \{ try \{ dialog\.showErrorBox\(PROFILE_ERROR_TITLE, profileErrorText\(code, profileDir\)\); \} catch \{ +\} \}\n {2}exitApp\(1\); process\.exit\(1\);\n\}$/m.exec(m);
  const firstOf = (re: RegExp) => m.search(re);
  check('PF-main-unsafe-caught', step !== null && step.index < firstOf(/requestSingleInstanceLock/) && firstOf(/^const exitApp = /m) >= 0 && firstOf(/^const exitApp = /m) < step.index
    && (m.match(/app\.setPath\('userData'/g) ?? []).length === 1 && (m.match(/mkdirSync\(profile\.userData|mkdirSync\(userData/g) ?? []).length === 1, String(step?.index));
  // A start the user made shows an error box before it exits (the product always: it has no --test= mode); a --test=
  // run never does. The box comes before exitApp in the catch, behind `resolvedMode === null`, inside its own try/catch (a throw from it
  // must still end the start with exit 1), and it is main.ts's only error box.
  const box = step?.[0] ?? '';
  check('PF-main-unusable-shows-box', box.indexOf('dialog.showErrorBox(') > 0 && box.indexOf('dialog.showErrorBox(') < box.indexOf('exitApp(1)')
    && /if \(resolvedMode === null\) \{ try \{ dialog\.showErrorBox\([^\n]*\); \} catch \{ +\} \}\n {2}exitApp\(1\); process\.exit\(1\);/.test(box) && (m.match(/showErrorBox\(/g) ?? []).length === 1
    && /^const resolvedMode = resolveTestMode\(process\.argv, TEST_BUILD\);$/m.test(m) && /^let profileDir: string \| null = null;$/m.test(m), step ? '' : 'the guarded step was not found');
  check('PF-profile-error-text', PROFILE_ERROR_TITLE === 'EVE-Cyno cannot start'
    && profileErrorText('EACCES', '/home/u/.config/eve-cyno-desktop/electron') === 'EVE-Cyno cannot use its data folder (EACCES). Check that the folder exists and that you can write to it, then start EVE-Cyno again.\n\n/home/u/.config/eve-cyno-desktop/electron'
    && profileErrorText('error', null) === 'EVE-Cyno cannot use its data folder (error). Check that the folder exists and that you can write to it, then start EVE-Cyno again.');
  // No other host source names the product profile or service, or asks Electron for appData (the plugins mode only compares with it).
  const tree = (fs.readdirSync(srcDir, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/')).filter(f => f.endsWith('.ts'));
  const others = tree.filter(f => !/^(paths|main)\.ts$/.test(f) && !/(^|\/)selftest-/.test(f) && /['"`]eve-cyno-desktop['"`/\\]|getPath\('appData'\)/.test(stripComments(fs.readFileSync(path.join(srcDir, f), 'utf8'))));
  check('PF-no-other-profile-source', others.join() === 'testmode-plugins.ts', others.join());
}

// PF-main-unsafe-exits: real starts of the built test host (on Linux XDG_CONFIG_HOME picks appData, so a run never sees the real one)
// whose profile step fails: its default would land in the product's, a relative override, a file where the directory goes. Each prints its
// line and exits 1, and the throwaway root holds nothing new: no profile, no lock, no log. A --test= run shows no error box; a plain start
// shows it (before ready, Electron on Linux writes the box to stderr, so the run's output holds its title and text).
{
  let electronBin = '';
  try { electronBin = require('electron') as unknown as string; } catch { /* not installed */ }
  if (process.platform !== 'linux') console.log('SKIP PF-main-unsafe-exits: appData can be pointed elsewhere only on Linux (XDG_CONFIG_HOME)');
  else if (!TEST_BUILD || !electronBin) check('PF-main-unsafe-exits needs a test build and the electron package', false, `${TEST_BUILD} ${electronBin !== ''}`);
  else {
    // One start of the built host on a throwaway XDG_CONFIG_HOME, TMPDIR, HOME and working directory; `prep` makes what the case needs and
    // `want` is everything under the throwaway root afterwards (what prep made, nothing new).
    const run = (label: string, line: RegExp, prep: (t: { root: string; cfg: string; home: string }) => NodeJS.ProcessEnv, want: string,
      plain?: (t: { root: string }) => string): void => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-unsafe-'));
      try {
        const cfg = path.join(tmp, 'cfg'), home = path.join(tmp, 'home'), cwd = path.join(tmp, 'cwd');
        for (const d of [cfg, home, cwd]) fs.mkdirSync(d);
        const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: cfg, TMPDIR: path.join(tmp, 'tmpdir'), HOME: home, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null/no-bus' };
        for (const k of ['EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR', 'CYNOD_KEYCHAIN_SERVICE', 'ELECTRON_RUN_AS_NODE', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) delete env[k];
        fs.mkdirSync(env.TMPDIR!);
        Object.assign(env, prep({ root: tmp, cfg, home }));
        const args = [path.resolve(srcDir, '..'), '--ozone-platform=headless', ...(plain ? [] : ['--test=ui-shell'])];
        const r = cp.spawnSync(electronBin, args, { env, cwd, encoding: 'utf8', timeout: 30_000 });
        const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
        const left = (fs.readdirSync(tmp, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/')).sort().join();
        check(`PF-main-unsafe-exits (${label}): exit 1 and the line`, r.status === 1 && line.test(out) && !/SINGLE_INSTANCE|TEST_PASS|TEST_FAIL/.test(out),
          `status ${r.status} ${r.signal ?? ''} ${out.split(tmp).join('<tmp>').slice(-300)}`);
        const boxText = plain ? profileErrorText(line.exec(out)?.[1] ?? '?', plain({ root: tmp })) : '';
        const boxOk = plain ? out.includes(PROFILE_ERROR_TITLE) && out.includes(boxText) : !out.includes(PROFILE_ERROR_TITLE) && !out.includes('cannot use its data folder');
        check(`PF-main-unsafe-exits (${label}): ${plain ? 'the error box with the code and the folder' : 'no error box in a --test= run'}`, boxOk,
          boxOk ? '' : out.split(tmp).join('<tmp>').replace(/\s+/g, ' ').slice(-400));
        check(`PF-main-unsafe-exits (${label}): nothing written (no profile, no lock, no log)`, left === want, left);
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    };
    const base = 'cfg,cwd,home,tmpdir';
    // the test build's own default would reach the product's: TMPDIR inside <appData>/eve-cyno-desktop
    run('default inside the product', /^TEST_PROFILE_UNSAFE error$/m, t => { const inside = path.join(t.cfg, 'eve-cyno-desktop', 'tmp'); fs.mkdirSync(inside, { recursive: true }); return { TMPDIR: inside }; },
      'cfg,cfg/eve-cyno-desktop,cfg/eve-cyno-desktop/tmp,cwd,home,tmpdir');
    // a relative override is refused and never created under the working directory; here the default that replaces it cannot be made
    // either (a file holds its parent's name), so the guarded step ends the start after naming the refused variable
    run('relative override', /^TEST_PROFILE_REFUSED EVECYNO_TEST_USER_DATA$[\s\S]*^TEST_PROFILE_UNSAFE ENOTDIR$/m, t => {
      const tmpdir = path.join(t.root, 'tmpdir'), blocked = path.dirname(testEnvDefaults({}, 'ui-shell', tmpdir, path.resolve(srcDir, '..')).EVECYNO_TEST_USER_DATA);
      fs.writeFileSync(blocked, '');
      return { EVECYNO_TEST_USER_DATA: 'tmp/me', CYNOD_DATA_DIR: path.join(t.root, 'ok', 'cynod') };
    }, `${base},tmpdir/${path.basename(path.dirname(testEnvDefaults({}, 'ui-shell', '/t', path.resolve(srcDir, '..')).EVECYNO_TEST_USER_DATA))}`);
    // a file where the profile directory should be: mkdirSync throws EEXIST inside the guarded step, so Electron never runs on with its
    // default userData (<appData>/eve-cyno-desktop, the product's root)
    run('file as the profile', /^TEST_PROFILE_UNSAFE EEXIST$/m, t => { const f = path.join(t.root, 'afile'); fs.writeFileSync(f, ''); return { EVECYNO_TEST_USER_DATA: f, CYNOD_DATA_DIR: path.join(t.root, 'ok', 'cynod') }; },
      `afile,${base}`);
    // the same failure in a plain start (no --test= mode, as a user starts it): the line, then the error box naming the code and the folder
    run('file as the profile, plain start', /^TEST_PROFILE_UNSAFE (EEXIST)$/m, t => { const f = path.join(t.root, 'afile'); fs.writeFileSync(f, ''); return { EVECYNO_TEST_USER_DATA: f, CYNOD_DATA_DIR: path.join(t.root, 'ok', 'cynod') }; },
      `afile,${base}`, t => path.join(t.root, 'afile'));
  }
}

// main.ts exits only through exitApp (which flushes plugin storage first): app.exit() fires no before-quit.
{
  const code = stripComments(fs.readFileSync(path.join(srcDir, 'main.ts'), 'utf8'));
  const bare = code.split('\n').filter(l => /\bapp\.exit\(/.test(l) && !/^const exitApp = /.test(l.trim()));
  check('main.ts has no bare app.exit(', bare.length === 0 && /const exitApp = /.test(code) && /flushAll\(\); app\.exit\(/.test(code), bare.join('|'));
}

// PA-egress-switches: the egress test's two switches follow the build, not app.isPackaged, so a packaged TEST build runs the
// matrix while the product (TEST_BUILD false) has neither, in any mode. Every mode main.ts can dispatch is tried, plus none at all.
{
  const modes = ['', 'egress', 'ui-shell', ...[...fs.readFileSync(path.join(srcDir, 'testmode-dispatch.ts'), 'utf8').matchAll(/case '([a-z0-9-]+)'/g)].map(m => m[1])];
  const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
  check('PA-egress-switches: the mode list is read (control)', modes.length > 20 && modes.includes('stack-margin') && modes.includes('sandbox'), modes.join(','));
  const productOn = modes.filter(m => { const s = egressTestSwitches(false, m); return s.sensorExclusion || s.layerOverride; });
  check('PA-egress-switches: a product build has no egress switch in any mode', productOn.length === 0, productOn.join(','));
  check("PA-egress-switches: a test build in mode 'egress' has both", same(egressTestSwitches(true, 'egress'), { sensorExclusion: true, layerOverride: true }), JSON.stringify(egressTestSwitches(true, 'egress')));
  check("PA-egress-switches: a test build in mode 'ui-shell' has the layer override only", same(egressTestSwitches(true, 'ui-shell'), { sensorExclusion: false, layerOverride: true }), JSON.stringify(egressTestSwitches(true, 'ui-shell')));
  const sensing = modes.filter(m => egressTestSwitches(true, m).sensorExclusion);
  check("PA-egress-switches: only mode 'egress' gets the sensor exclusion", same([...new Set(sensing)], ['egress']), sensing.join(','));
  check('PA-egress-switches: the sensors are the sensor domain and the TEST-NET-1 target (RFC 5737), nothing else', same(EGRESS_SENSORS, ['*.sensor.invalid', '192.0.2.1']), EGRESS_SENSORS.join(','));
  // The two gates use the function: neither may decide on app.isPackaged any more.
  const main = stripComments(fs.readFileSync(path.join(srcDir, 'main.ts'), 'utf8'));
  const dns = /\nif \(app\.isPackaged \|\| devEnv\('DNS_BLOCK'\) !== '0'\) \{\n([^]*?)\n\}/.exec(main)?.[1] ?? '';
  check('PA-egress-switches: main.ts host-resolver-rules excludes the sensors through egressTestSwitches(TEST_BUILD, testMode)',
    /\.\.\.\(egressTestSwitches\(TEST_BUILD, testMode\)\.sensorExclusion \? EGRESS_SENSORS : \[\]\)/.test(dns) && !/isPackaged/.test(dns) && /host-resolver-rules/.test(dns), JSON.stringify(dns));
  const plugins = stripComments(fs.readFileSync(path.join(srcDir, 'plugins.ts'), 'utf8'));
  const conf = /\n  configure\([^]*?\n  \}/.exec(plugins)?.[0] ?? '';
  check('PA-egress-switches: PluginHost.configure takes the layer override through egressTestSwitches(TEST_BUILD, ...)',
    /egressTestSwitches\(TEST_BUILD, .*\)\.layerOverride \? override : \{\}/.test(conf) && !/isPackaged/.test(conf), JSON.stringify(conf));
}

suite.end();
process.exit();
