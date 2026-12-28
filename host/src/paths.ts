// paths.ts — dev paths resolve from host/dist; packaged paths from process.resourcesPath.
// Every function takes an optional PathCtx so the rules are testable under plain node (selftest-paths).
import { app } from 'electron';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { TEST_BUILD } from './buildinfo';

export type PathCtx = {
  isPackaged: boolean;
  resourcesPath: string;
  dirname: string; // the directory of the compiled host code (host/dist in dev)
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  userData: string;
  testBuild: boolean; // the test build runs cynod/bin/test (testhooks); the product runs cynod/bin/product
};

const liveCtx = (): PathCtx => ({
  isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, dirname: __dirname,
  platform: process.platform, env: process.env, testBuild: TEST_BUILD,
  // Lazy: the live context is built before the test profile is set (appRoot() feeds profileFor), and the first
  // app.getPath('userData') must come after app.setPath('userData', ...).
  get userData() { return app.getPath('userData'); },
});

// Root of the bundled app data (themes, the built-in plugins, a test package's fixture plugins): resources/app-resources when packaged, host/ in dev.
export const appRoot = (c: PathCtx = liveCtx()) =>
  c.isPackaged ? path.join(c.resourcesPath, 'app-resources') : path.resolve(c.dirname, '..');
export const cynodBin = (c: PathCtx = liveCtx()) => {
  const exe = c.platform === 'win32' ? 'cynod.exe' : 'cynod';
  // Packaged: each electron-builder config ships only its own directory to resources/cynod/. Unpackaged: the matching build output.
  return c.isPackaged ? path.join(c.resourcesPath, 'cynod', exe) : path.resolve(c.dirname, '../../cynod/bin', c.testBuild ? 'test' : 'product', exe);
};

// Dev-only overrides: EVECYNO_DEV_<NAME>. They are ignored when packaged, so a shipped build never reads them.
export const devEnv = (name: string, c: PathCtx = liveCtx()): string | undefined =>
  c.isPackaged ? undefined : c.env[`EVECYNO_DEV_${name}`] || undefined;

// The fixture plugins of the test builds: one directory per plugin, named by its id (the loader refuses a directory whose
// name is not the manifest id). A packaged test build carries them in app-resources/test-plugins (electron-builder.test.cjs),
// never in app-resources/plugins: that is builtinPluginsDir, which every start scans, so fixtures there would load on a plain start.
export const PACKAGED_FIXTURES = 'test-plugins';
export const fixturesDir = (c: PathCtx = liveCtx()) => path.join(appRoot(c), c.isPackaged ? PACKAGED_FIXTURES : 'test/fixtures/plugins');
// EVECYNO_DEV_PLUGIN_<ID>=<dir> points a fixture plugin at a copy (used by negative-control test runs); the id's dots and
// dashes become underscores (dev.evecyno.hello -> EVECYNO_DEV_PLUGIN_DEV_EVECYNO_HELLO).
export const sharedPlugin = (id: string, c: PathCtx = liveCtx()) =>
  devEnv(`PLUGIN_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`, c) || path.join(fixturesDir(c), id);
// Where the loader looks for plugins: the built-in ones that ship with the app (none yet), the ones the user installed, and
// in test builds the fixtures. <userData>/plugins/<id>/ holds a plugin's storage; an id has three or more dot-separated parts,
// so it can never be named `installed`.
export const builtinPluginsDir = (c: PathCtx = liveCtx()) => path.join(appRoot(c), 'plugins');
// Theme packages: the added ones under the profile, and the bundled ones that ship with the app (dev: host/themes).
export const themesDir = (c: PathCtx = liveCtx()) => path.join(c.userData, 'themes');
export const bundledThemesDir = (c: PathCtx = liveCtx()) => path.join(appRoot(c), 'themes');
// Host data packs (API 1.3.0, datapacks.ts): <dir>/<pack id>/manifest.json. Dev: host/data; packaged: resources/app-resources/data.
export const bundledDataDir = (c: PathCtx = liveCtx()) => path.join(appRoot(c), 'data');
// The app icon set for the desktop integration: resources/icons when packaged (extraResources), host/build/icons in dev.
export const iconsDir = (c: PathCtx = liveCtx()) => c.isPackaged ? path.join(c.resourcesPath, 'icons') : path.resolve(c.dirname, '..', 'build', 'icons');
// The data API's published datasets (API 1.25.0, ai/datasets.ts): <userData>/datasets/<name>.json and <name>.meta.json, created at the first download.
export const datasetsDir = (c: PathCtx = liveCtx()): string => path.join(c.userData, 'datasets');
export const installedPluginsDir = (c: PathCtx = liveCtx()) => path.join(c.userData, 'plugins', 'installed');
/**
 * The uninstall guard: true only for a real directory that is a DIRECT child of the installed-plugins directory. `dir` must not contain a `..`
 * segment and must not be a link (not even one that points inside); its real path must sit directly under the real path of `installedDir`. So the
 * directory itself, a bundled or fixture plugin, a link out, and anything deeper are all refused. A missing path is false.
 */
export const isRemovable = (dir: string, installedDir: string = installedPluginsDir()): boolean => {
  try {
    if (dir === '' || installedDir === '' || dir.split(/[\\/]+/).includes('..')) return false;
    if (fs.lstatSync(dir).isSymbolicLink() || !fs.lstatSync(dir).isDirectory()) return false;
    const root = fs.realpathSync(installedDir), real = fs.realpathSync(dir);
    return path.dirname(real) === root && path.basename(real) !== '' && path.basename(real) === path.basename(dir);
  } catch { return false; }
};
// The fixtures are scanned only while a --test= mode runs (`testMode` non-empty) or EVECYNO_FIXTURES=1, so a plain `npm start`
// of a test build does not ask for consent for every fixture.
export const pluginDirs = (testBuild: boolean, c: PathCtx = liveCtx(), testMode = ''): string[] =>
  [...new Set([builtinPluginsDir(c), installedPluginsDir(c), ...(testBuild && (testMode !== '' || c.env.EVECYNO_FIXTURES === '1') ? [fixturesDir(c)] : [])])];
// EVECYNO_DEV_RESULTS_DIR keeps test runs out of the working tree; the default is gitignored (dev) or userData (packaged).
export const resultsDir = (c: PathCtx = liveCtx()) =>
  devEnv('RESULTS_DIR', c) || (c.isPackaged ? path.join(c.userData, 'results') : path.join(appRoot(c), 'tmp/results'));

// Profile directory name shared by the Electron host (<appData>/eve-cyno-desktop/electron) and cynod (.../cynod). A test build
// has its own root beside it, <appData>/eve-cyno-desktop-test, and its own keychain service.
export const APP_DIR = 'eve-cyno-desktop';
export const TEST_APP_DIR = `${APP_DIR}-test`;
export const PRODUCT_KEYCHAIN_SERVICE = 'eve-cyno-desktop';
export const TEST_KEYCHAIN_SERVICE = 'eve-cyno-desktop-test';
// The service of a --test= run (and of the runners): never the persistent test profile's, so an automated run cannot overwrite a sign-in
// the developer made by hand in a plain test-build start.
export const TEST_RUN_KEYCHAIN_SERVICE = 'eve-cyno-desktop-test-run';
export const productUserData = (appData: string) => path.join(appData, APP_DIR, 'electron');
export const productCynodData = (appData: string) => path.join(appData, APP_DIR, 'cynod');

// Env values a --test= run gets when the caller did not set them: throwaway profiles under tmpRoot and the test-run keychain
// service, so no test mode touches the real profile, the product keychain entry or the test profile's (sign-ins made by hand).
// Without a mode: nothing. The profile root carries the first 8 hex of sha256(root) (the app root of this checkout), so two
// checkouts never share a profile.
export function testEnvDefaults(env: NodeJS.ProcessEnv, testMode: string | null, tmpRoot: string, root: string): Record<string, string> {
  if (testMode === null) return {};
  const tag = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 8);
  const profile = path.join(tmpRoot, `${APP_DIR}-test-${tag}`);
  const want: Record<string, string> = {
    CYNOD_KEYCHAIN_SERVICE: TEST_RUN_KEYCHAIN_SERVICE,
    EVECYNO_TEST_USER_DATA: path.join(profile, 'electron'),
    CYNOD_DATA_DIR: path.join(profile, 'cynod'),
  };
  return Object.fromEntries(Object.entries(want).filter(([k]) => !env[k]));
}

export type Profile = { userData: string; cynodData: string; keychainService: string; refused: string[] };

/**
 * The error box of a start whose profile directory cannot be made or used (main.ts's guarded start step): the error's code, then the
 * folder on its own line. `folder` is null only when profileFor itself threw (a test build whose default would reach the product's).
 */
export const PROFILE_ERROR_TITLE = 'EVE-Cyno cannot start';
export const profileErrorText = (code: string, folder: string | null): string =>
  `EVE-Cyno cannot use its data folder (${code}). Check that the folder exists and that you can write to it, then start EVE-Cyno again.`
  + (folder ? `\n\n${folder}` : '');

// The real path of p as far as it exists: links on the existing part (dangling ones and Windows junctions too) are followed, the
// missing rest is appended. A link loop, or more than 40 links, gives up and keeps the resolved path.
const onDisk = (p: string): string => {
  let head = path.resolve(p);
  const rest: string[] = [];
  for (let hops = 0; hops <= 40;) {
    try { return path.join(fs.realpathSync.native(head), ...rest); } catch { /* missing, a dangling link or a loop */ }
    try {
      if (fs.lstatSync(head).isSymbolicLink()) { head = path.resolve(path.dirname(head), fs.readlinkSync(head)); hops++; continue; }
    } catch { /* missing */ }
    const up = path.dirname(head);
    if (up === head) break;
    rest.unshift(path.basename(head));
    head = up;
  }
  return path.resolve(p);
};

// A `..` segment (on Windows after either slash). path.resolve folds `<x>/..` by its text, the OS by the real parent of what <x> links to,
// so through a link the two name different directories: an override with one is refused before anything resolves it.
const hasDotDot = (P: typeof path.posix, p: string): boolean => p.split(P.sep === '\\' ? /[\\/]/ : '/').includes('..');
// An override names an absolute directory: a relative one would follow the working directory, and Electron's setPath refuses it. On
// Windows that means a drive and a slash, or a UNC path: `\x` (the current drive's root) and `C:x` (relative to C:) are not.
const isAbsoluteDir = (P: typeof path.posix, p: string): boolean => P.isAbsolute(p) && (P.sep !== '\\' || /^([A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(p));

// a and b are one directory, or one holds the other, by whole segments (eve-cyno-desktop-test sits beside eve-cyno-desktop, not
// in it). path.win32.relative compares without case and takes either slash, as Windows does.
const nested = (P: typeof path.posix, a: string, b: string): boolean => {
  const inside = (c: string, p: string) => { const r = P.relative(p, c); return r === '' || !(r === '..' || r.startsWith('..' + P.sep) || P.isAbsolute(r)); };
  return inside(a, b) || inside(b, a);
};

// The product's keychain entries: Credential Manager targets are `<service>:<account>` and compare without case, so a padded or
// differently cased name, or one inside the product's target namespace, counts as the product's.
const isProductService = (s: string): boolean => {
  const k = s.trim().toLowerCase();
  return k === PRODUCT_KEYCHAIN_SERVICE || k.startsWith(`${PRODUCT_KEYCHAIN_SERVICE}:`);
};

/**
 * The profile of this run: the Electron userData (and with it the single-instance lock), cynod's data dir and the keychain
 * service. main.ts takes all three from here and from nowhere else.
 * - Product build: <appData>/eve-cyno-desktop/{electron,cynod} and `eve-cyno-desktop`; the env and the mode are never read.
 * - Test build with a --test= mode: the throwaway profile under tmpRoot and `eve-cyno-desktop-test-run` (testEnvDefaults). Without a
 *   mode: the test build's own persistent <appData>/eve-cyno-desktop-test/{electron,cynod} and `eve-cyno-desktop-test`.
 * - A test build takes EVECYNO_TEST_USER_DATA, CYNOD_DATA_DIR and CYNOD_KEYCHAIN_SERVICE as given, except one that reaches the
 *   product: the product root, anything in it or holding it (links followed), or the product service; a directory that is not
 *   absolute or has a `..` segment counts as one without being resolved. That one is refused (its name lands in `refused`) and the default is used. A
 *   default that reaches the product (a tmpRoot inside it, a test root linked to it) throws, since nothing safe is left: a test
 *   build has no way to the product's data (main.ts then ends the start with TEST_PROFILE_UNSAFE).
 * `platform` is for the tests (Windows path rules on Linux); links are followed only for paths of this machine's platform.
 */
export function profileFor(testBuild: boolean, mode: string | null, env: NodeJS.ProcessEnv, appData: string, tmpRoot: string, root: string,
  platform: NodeJS.Platform = process.platform): Profile {
  if (!testBuild) return { userData: productUserData(appData), cynodData: productCynodData(appData), keychainService: PRODUCT_KEYCHAIN_SERVICE, refused: [] };
  const P = platform === 'win32' ? path.win32 : path.posix;
  const productRoot = P.join(appData, APP_DIR);
  const reaches = (dir: string): boolean =>
    nested(P, P.resolve(dir), P.resolve(productRoot)) || (platform === process.platform && nested(path, onDisk(dir), onDisk(productRoot)));
  const tmp = mode === null ? undefined : testEnvDefaults({}, mode, tmpRoot, root);
  const defaults = {
    EVECYNO_TEST_USER_DATA: tmp?.EVECYNO_TEST_USER_DATA ?? P.join(appData, TEST_APP_DIR, 'electron'),
    CYNOD_DATA_DIR: tmp?.CYNOD_DATA_DIR ?? P.join(appData, TEST_APP_DIR, 'cynod'),
  };
  const refused: string[] = [];
  const dir = (name: keyof typeof defaults): string => {
    const given = env[name];
    if (given && isAbsoluteDir(P, given) && !hasDotDot(P, given) && !reaches(given)) return given;
    if (given) refused.push(name);
    if (reaches(defaults[name])) throw new Error('the test profile would reach the product profile');
    return defaults[name];
  };
  const userData = dir('EVECYNO_TEST_USER_DATA'), cynodData = dir('CYNOD_DATA_DIR');
  const service = env.CYNOD_KEYCHAIN_SERVICE;
  if (service && isProductService(service)) refused.push('CYNOD_KEYCHAIN_SERVICE');
  return { userData, cynodData, keychainService: service && !isProductService(service) ? service : (tmp?.CYNOD_KEYCHAIN_SERVICE ?? TEST_KEYCHAIN_SERVICE), refused };
}

/**
 * The egress test's two switches. They follow the build, not `app.isPackaged`, so the packaged TEST build runs the egress matrix;
 * the product (testBuild false) has neither in any mode.
 * - layerOverride: PluginHost.configure applies a caller's egress layers (the matrix switches layers off one partition at a time).
 * - sensorExclusion: main.ts's host-resolver-rules leave EGRESS_SENSORS alone, so the unmitigated control can show each channel live.
 */
export const egressTestSwitches = (testBuild: boolean, testMode: string): { sensorExclusion: boolean; layerOverride: boolean } =>
  ({ sensorExclusion: testBuild && testMode === 'egress', layerOverride: testBuild });
// The egress test's resolver exclusions: the sensor domain (DNS rows) and the TEST-NET-1 address of the remote rows (RFC 5737, nothing
// answers there). The process-wide `MAP * ~NOTFOUND` maps IP literals too, so without its EXCLUDE no partition could reach the remote target.
export const EGRESS_SENSORS = ['*.sensor.invalid', '192.0.2.1'];

// Sidecar overrides that only test builds may use; a product build drops them from the env it hands to cynod.
export const stripProductEnv = (env: NodeJS.ProcessEnv, testBuild: boolean): NodeJS.ProcessEnv => {
  if (testBuild) return { ...env };
  const { EVECYNO_CLIENT_ID: _c, EVECYNO_CALLBACK_PORT: _p, ...rest } = env;
  return rest;
};
