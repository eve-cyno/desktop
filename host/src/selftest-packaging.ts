// Node-only self-test of the packages (no Electron): node dist/selftest-packaging.js
// Walks the static require() graph of the built host from dist/main.js (and the preloads, which Electron loads by path) and checks
// that every file it reaches is shipped by each electron-builder config (`files` globs, no exclusion), that the product package
// does not need a test-only module, and that every dist/<subdir> holding .js files has a glob. A module a package leaves out but
// the entry still requires makes the packaged app die at start ("Cannot find module"), which only an AppImage run would show.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as cp from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { ICON_SIZES, MARKER, pngText } from './desktopentry';
import { EGRESS_THREADPOOL_SIZE, egressProcEnv } from './egresspool';
import { selftest } from './selfcheck';

const suite = selftest('packaging');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const hostDir = path.resolve(__dirname, '..');
const dist = path.join(hostDir, 'dist');
const rel = (f: string) => path.relative(hostDir, f).split(path.sep).join('/');

// electron-builder's `files` for our globs: `**` any path, `*` within one segment; "!" excludes; a file ships when it matches an
// include and no exclusion.
const globRe = (g: string): RegExp => new RegExp('^' + g.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
type Matcher = (file: string) => boolean;
const shipped = (files: string[]): Matcher => {
  const inc = files.filter(f => !f.startsWith('!')).map(globRe), exc = files.filter(f => f.startsWith('!')).map(f => globRe(f.slice(1)));
  return file => inc.some(r => r.test(file)) && !exc.some(r => r.test(file));
};

// Modules only a test build may carry: the product start must not require them, and the product package leaves them out.
// test/zipwrite.mjs is the selftests' zip writer (hostile archives): no product module requires it, the product never ships it.
const testOnly = (f: string) => (/^dist\/(testmode-.*|testmodes|egress-test|clipboardtest|symlinktest|nameguard|selfcheck|manifest-shapes|hostapi\/fakecynod|fakeai|fakeclaude|selftest-.*|loadtest-.*|livetest-.*)\.js$/.test(rel(f)) && rel(f) !== 'dist/testmodeflag.js')
  || rel(f) === 'test/zipwrite.mjs';

// Every relative require() in a compiled file, top-level or nested: a lazy `await import('./x')` compiles to an indented require inside
// a function, and it still breaks the packaged app when that path runs.
const requires = (file: string): string[] => {
  const out: string[] = [];
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/\brequire\((["'])(\.{1,2}\/[^"']+)\1\)/g)) {
    const base = path.resolve(path.dirname(file), m[2]);
    out.push([base, base + '.js', path.join(base, 'index.js')].find(p => fs.existsSync(p) && fs.statSync(p).isFile()) ?? base + '.js');
  }
  return out;
};
// The one place a test-only module may be required: main.js loads the test modes through testmode-dispatch, behind TEST_BUILD.
const allowedEdge = (from: string, to: string) => rel(from) === 'dist/main.js' && rel(to) === 'dist/testmode-dispatch.js';
/** Files reached from `roots`; with `product`, an allowed edge into the test modes is cut there, and every other edge into a test-only module is recorded in `bad`. */
const reach = (roots: string[], product: boolean, bad: string[] = []): Set<string> => {
  const seen = new Set<string>(), todo = [...roots];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    if (!fs.existsSync(f)) continue;
    for (const t of requires(f)) {
      if (product && testOnly(t)) { if (!allowedEdge(f, t)) bad.push(`${rel(f)} -> ${rel(t)}`); continue; }
      todo.push(t);
    }
  }
  return seen;
};
const walkJs = (dir: string, acc: string[] = []): string[] => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkJs(p, acc); else if (e.name.endsWith('.js')) acc.push(p);
  }
  return acc;
};

const mainJs = path.join(dist, 'main.js');
if (!fs.existsSync(mainJs)) { console.log('FAIL dist/main.js missing (build first)'); process.exit(1); }
// The egress proxy's process is an entry too: main.ts starts dist/egress-proc.js by path (utilityProcess.fork), never by require.
const egressProcJs = path.join(dist, 'egress-proc.js'), egressJs = path.join(dist, 'egress.js');
const roots = [mainJs, egressProcJs, ...fs.readdirSync(dist).filter(f => /^preload-.*\.js$/.test(f)).map(f => path.join(dist, f))];
const bad: string[] = [];
const reachedProduct = reach(roots, true, bad), reachedAll = reach(roots, false);
const product = require(path.join(hostDir, 'electron-builder.config.cjs')) as { files: string[] };
const test = require(path.join(hostDir, 'electron-builder.test.cjs')) as { files: string[] };
// The ship check covers an entry only when the walk went through it: its file exists and `dep`, a module only that entry requires, was
// reached. reach() puts every root in its set, even one that does not exist, so `set.has(entry)` alone proves nothing.
const walked = (set: Set<string>, entry: string, dep: string) => fs.existsSync(entry) && set.has(entry) && set.has(dep);
{
  const ghost = path.join(dist, 'egress-proc-missing.js');
  check('PK-walked control: egress-proc.js left out of the roots is not walked', !walked(reach(roots.filter(r => r !== egressProcJs), false), egressProcJs, egressJs));
  check('PK-walked control: a root whose file does not exist is not walked', !fs.existsSync(ghost) && !walked(reach([mainJs, ghost], false), ghost, egressJs));
}

// PK-egress-not-in-main: the plugin egress proxy runs in its own process. Nothing main.js requires (the test modes included,
// any depth, lazy or not) reaches dist/egress.js; the control shows the walk does find it from the egress process's entry.
{
  const fromMain = reach([mainJs], false);
  check('PK-egress-not-in-main: the require graph of dist/main.js (test modes included) does not reach dist/egress.js', fs.existsSync(egressJs) && !fromMain.has(egressJs),
    [...fromMain].filter(f => /egress/.test(rel(f))).map(rel).join(', '));
  check('PK-egress-not-in-main control: dist/egress-proc.js reaches dist/egress.js', fs.existsSync(egressProcJs) && reach([egressProcJs], false).has(egressJs));
  // The child's loopback switch (the node self-test's upstreams are loopback listeners) and its fake resolver (--test-dns) are test
  // powers: honoured in test builds only.
  const src = fs.readFileSync(path.join(hostDir, 'src/egress-proc.ts'), 'utf8');
  for (const sw of ['--test-loopback', '--test-dns']) {
    const uses = src.split('\n').filter(l => l.includes(`'${sw}'`));
    check(`PK-egress-loopback-test-only: egress-proc.ts reads ${sw} only behind TEST_BUILD`, uses.length > 0 && uses.every(l => /TEST_BUILD &&/.test(l)), uses.join(' | '));
  }
  // The fake resolver is reachable only through testDns: testLookup is defined once and used once, as the pool's resolver when testDns
  // is set; testDns is defined only behind TEST_BUILD and used only there and for testConnect (comments left out).
  const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  const n = (re: RegExp) => code.match(re)?.length ?? 0;
  check('PK-egress-loopback-test-only: testLookup is reachable only through testDns (TEST_BUILD and --test-dns)',
    n(/\btestLookup\b/g) === 2 && n(/\nconst testLookup: Lookup = /g) === 1 && n(/\bnew LookupPool\(testDns \? testLookup : systemLookup\)/g) === 1 &&
    n(/\btestDns\b/g) === 3 && n(/\nconst testDns = TEST_BUILD && process\.argv\.includes\('--test-dns'\);\n/g) === 1,
    `testLookup=${n(/\btestLookup\b/g)} testDns=${n(/\btestDns\b/g)}`);
  check('PK-egress-loopback-test-only: testConnect, which sends the test LAN address to 127.0.0.1, is reachable only through testDns',
    n(/\btestConnect\b/g) === 2 && n(/\nconst testConnect = /g) === 1 && n(/\.\.\.\(testDns \? \{ connect: testConnect \} : \{\}\)/g) === 1 && n(/\bTEST_LAN\b/g) === 3, `testConnect=${n(/\btestConnect\b/g)} TEST_LAN=${n(/\bTEST_LAN\b/g)}`);
}

// PK-egress-spawn-env: the egress process starts with main's environment plus UV_THREADPOOL_SIZE, which its DNS lookup caps are sized
// from (egresspool.ts); libuv reads it once, when the process first uses its thread pool, so it must be there from the start. It never has
// colour: FORCE_COLOR goes and NO_COLOR=1 is set (a coloured dump hid a target from main's scrub; selftest-egress EGP-output-scrub).
{
  const forks = fs.readdirSync(path.join(hostDir, 'src')).filter(f => f.endsWith('.ts'))
    .flatMap(f => fs.readFileSync(path.join(hostDir, 'src', f), 'utf8').split('\n').filter(l => /utilityProcess\.fork\(/.test(l) && !/^\s*\/\//.test(l)));
  const egressForks = forks.filter(l => !/store-proc\.js|testmode-store-envprobe\.js/.test(l)); // the plugin database process has its own, pinned by PK-store-spawn-env; the test-mode Windows probe is not an egress fork
  check('PK-egress-spawn-env: the only other utilityProcess.fork (spawnEgressProc) passes env: egressProcEnv()',
    egressForks.length === 1 && /utilityProcess\.fork\(path\.join\(__dirname, 'egress-proc\.js'\), TEST_BUILD \? \[\.\.\.testArgs\] : \[\], \{[^}]*\benv: egressProcEnv\(\) \}\);/.test(egressForks[0]), forks.join(' | '));
  const env = egressProcEnv({ HOME: '/h', PATH: '/p', UV_THREADPOOL_SIZE: '2', FORCE_COLOR: '1', NO_COLOR: '' }), own = egressProcEnv();
  const ours = ['FORCE_COLOR', 'NO_COLOR', 'UV_THREADPOOL_SIZE'];
  check('PK-egress-spawn-env: that environment is the process\'s own, unchanged, plus UV_THREADPOOL_SIZE and NO_COLOR=1, without FORCE_COLOR (nothing else)',
    EGRESS_THREADPOOL_SIZE >= 4 && JSON.stringify(env) === JSON.stringify({ HOME: '/h', PATH: '/p', NO_COLOR: '1', UV_THREADPOOL_SIZE: String(EGRESS_THREADPOOL_SIZE) }) &&
    JSON.stringify(Object.keys(own).sort()) === JSON.stringify([...new Set([...Object.keys(process.env).filter(k => k !== 'FORCE_COLOR'), 'NO_COLOR', 'UV_THREADPOOL_SIZE'])].sort()) &&
    Object.keys(process.env).every(k => ours.includes(k) || own[k] === process.env[k]), JSON.stringify(env));
}

for (const [name, cfg] of [['product', product], ['test', test]] as const) {
  const ships = shipped(cfg.files);
  const reached = name === 'product' ? reachedProduct : reachedAll;
  const missing = [...reached].filter(f => !ships(rel(f))).map(rel);
  check(`${name} package ships every module main.js, the egress process and the preloads require`, missing.length === 0 && walked(reached, egressProcJs, egressJs),
    `${missing.join(', ')}${walked(reached, egressProcJs, egressJs) ? '' : ' (dist/egress-proc.js not walked)'}`);
  const bare = new Map<string, boolean>();
  for (const f of walkJs(dist)) {
    const sub = path.dirname(rel(f));
    if (sub === 'dist' || /^dist\/renderer/.test(sub)) continue;
    bare.set(sub, (bare.get(sub) ?? false) || ships(rel(f)));
  }
  const noGlob = [...bare].filter(([, ok]) => !ok).map(([d]) => d);
  check(`${name} package has a glob for every dist subdirectory with .js files`, noGlob.length === 0, noGlob.join(', '));
}
check('the product requires a test-only module only through main.js -> testmode-dispatch (any depth, lazy or not)', bad.length === 0, bad.join(', '));
check('main.ts loads testmode-dispatch only behind TEST_BUILD', (fs.readFileSync(path.join(hostDir, 'src/main.ts'), 'utf8').match(/^.*import\('\.\/testmode-dispatch'\).*$/gm) ?? []).length > 0 && [...fs.readFileSync(path.join(hostDir, 'src/main.ts'), 'utf8').matchAll(/(.*\n.*\n)?.*import\('\.\/testmode-dispatch'\)/g)].every(m => /TEST_BUILD/.test(m[0])));
const productShips = shipped(product.files);
const shippedTestOnly = walkJs(dist).filter(testOnly).filter(f => productShips(rel(f))).map(rel);
check('the product package leaves every test-only module out', shippedTestOnly.length === 0, shippedTestOnly.join(', '));
// The fake AI provider server (host/src/fakeai.ts) is a test double; the product package names it in an exclusion, and the test package carries it.
check('PK-no-fakeai: the product files list excludes dist/fakeai.js (an exclusion entry; the product ships nothing of that name), the test package carries it',
  product.files.includes('!dist/fakeai.js') && fs.existsSync(path.join(dist, 'fakeai.js')) && testOnly(path.join(dist, 'fakeai.js')) && !productShips('dist/fakeai.js') && shipped(test.files)('dist/fakeai.js'),
  `exclusion=${product.files.includes('!dist/fakeai.js')} product=${productShips('dist/fakeai.js')} test=${shipped(test.files)('dist/fakeai.js')}`);
// The provider keys and the data key are read and written in one module. Of the files the product ships only dist/ai/secrets.js names the three
// vault secret calls (dist/cynod.js lists them in its call-timeout table and does not call them); no preload and nothing under dist/renderer holds them.
{
  const calls = ['vault.secretGet', 'vault.secretSet', 'vault.secretDelete'];
  const holds = (f: string) => { const t = fs.readFileSync(f, 'utf8'); return calls.some(c => t.includes(c)); };
  const files = (d: string, acc: string[] = []): string[] => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) files(p, acc); else acc.push(p); } return acc; };
  const cynodJs = fs.readFileSync(path.join(dist, 'cynod.js'), 'utf8');
  // each name occurs exactly once in cynod.js, as a key of the timeout table (`'vault.secretGet': 65000`)
  const cynodOnce = calls.every(c => cynodJs.split(c).length === 2) && (cynodJs.match(/'vault\.secret(Get|Set|Delete)': \d+/g) ?? []).length === 3;
  const holders = walkJs(dist).filter(f => !testOnly(f) && holds(f)).map(rel).sort();
  const rendererDir = path.join(dist, 'renderer');
  const renderer = (fs.existsSync(rendererDir) ? files(rendererDir) : []).concat(walkJs(dist).filter(f => /\/preload-[^/]*\.js$/.test(f.split(path.sep).join('/')))).filter(holds).map(rel);
  check('PK-ai-secret-calls: of the shipped modules only dist/ai/secrets.js calls vault.secretGet/Set/Delete (dist/cynod.js names them in its timeout table only)',
    holders.join() === 'dist/ai/secrets.js,dist/cynod.js' && cynodOnce && !/call\(\s*['"]vault\.secret/.test(cynodJs), holders.join());
  check('PK-ai-secret-calls: no preload and nothing under dist/renderer holds those strings', renderer.length === 0 && fs.existsSync(path.join(dist, 'ai/secrets.js')), renderer.join());
  const control = path.join(dist, 'ai/secrets.js');
  check('PK-ai-secret-calls control: the scan finds the strings in dist/ai/secrets.js', fs.existsSync(control) && holds(control));
}
check('the test package carries the test-only modules', walkJs(dist).filter(testOnly).filter(f => !/(self|load|live)test-/.test(f)).every(f => shipped(test.files)(rel(f))));
check('the product package leaves the test zip writer out', testOnly(path.join(hostDir, 'test/zipwrite.mjs')) && fs.existsSync(path.join(hostDir, 'test/zipwrite.mjs'))
  && !productShips('test/zipwrite.mjs'));
// The Windows window-cover probe of the test modes (user32 and kernel32 through koffi): only the test build carries it.
{
  const probe = path.join(dist, 'testmode-wincover.js');
  check('the window-cover probe is test-only: left out of the product package, in the test package', fs.existsSync(probe) && testOnly(probe) && !productShips(rel(probe)) && shipped(test.files)(rel(probe)));
}

// The stack-margin mode and the at-cap manifest shapes it measures are test-only: built, left out of the product package,
// carried by the test package (its packaged run needs them).
for (const f of ['testmode-stackmargin.js', 'manifest-shapes.js', 'testmode-helpers.js', 'testmode-store-envprobe.js', 'symlinktest.js', 'selfcheck.js']) {
  const p = path.join(dist, f);
  check(`PK-test-only ${f}: built, test-only, left out of the product package, in the test package`, fs.existsSync(p) && testOnly(p) && !productShips(rel(p)) && shipped(test.files)(rel(p)),
    `exists=${fs.existsSync(p)} testOnly=${testOnly(p)} product=${productShips(rel(p))} test=${shipped(test.files)(rel(p))}`);
}

// Nothing of the store's tests ships in the app. The Windows probe is a testmode-* file, which the product leaves out.
check('PK-no-dead-or-probe-files: dist has no redmark.js and no store-envprobe.js (the probe is testmode-store-envprobe.js)',
  !fs.existsSync(path.join(dist, 'redmark.js')) && !fs.existsSync(path.join(dist, 'store-envprobe.js')),
  `redmark=${fs.existsSync(path.join(dist, 'redmark.js'))} envprobe=${fs.existsSync(path.join(dist, 'store-envprobe.js'))}`);
// The test helpers (crashRenderer, classifyAllowedHost) live in testmode-helpers.js; no product module requires it (the reach
// check above covers that) and a leftover dist/testhelpers.js (the old, shipped name) would fail here.
check('PK-no-testhelpers: dist/testhelpers.js does not exist and no product-reachable file requires a testhelpers module', !fs.existsSync(path.join(dist, 'testhelpers.js')) && ![...reach([mainJs], true)].some(f => fs.existsSync(f) && /require\(["']\.\/testhelpers["']\)/.test(fs.readFileSync(f, 'utf8'))));

// The packaged updater mode (win-updater-verify) starts the fake release server and signs with the committed test keys: the test
// package carries them (and nothing else of test/); the product package carries none of them (PK-no-test-keys below covers the keys).
{
  const need = ['test/fake-release/server.mjs', 'test/keys/test-release.key', 'test/keys/test-release.pub', 'test/keys/test-index.key', 'test/keys/test-index.pub'];
  const inTest = shipped(test.files), inProduct = productShips;
  check('PK-test-updater-files: the test package carries the fake release server and the test keys; no fixture, no TLS key; the product carries none',
    need.every(f => inTest(f)) && !inTest('test/keys/tls.key') && !inTest('test/fixtures/plugins/x/plugin.json') && !need.some(f => inProduct(f)),
    JSON.stringify({ test: need.map(inTest), tls: inTest('test/keys/tls.key'), product: need.map(inProduct) }));
}

// The test public keys exist only in test builds. A product build writes both lists empty, and nothing else in dist/ names a key
// (the selftests read test/keys at run time). The control proves the scan sees the keys where they are allowed. Every file counts,
// not only .js: the product ships dist/renderer/** and dist/schemas/*.json too.
{
  const pubs = ['test-release.pub', 'test-index.pub'].map(n => fs.readFileSync(path.join(hostDir, 'test/keys', n), 'utf8'));
  const lines = pubs.map(t => t.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('untrusted comment:'))[0]);
  const ids = pubs.map(t => /public key ([0-9A-F]{16})/.exec(t)?.[1] ?? '');
  const names = (text: string) => lines.some(l => text.includes(l)) || ids.some(id => id !== '' && text.toUpperCase().includes(id));
  const walkAll = (dir: string, acc: string[] = []): string[] => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walkAll(p, acc); else acc.push(p); }
    return acc;
  };
  const holders = (files: string[]) => files.filter(f => names(fs.readFileSync(f, 'latin1'))).map(rel);
  const all = walkAll(dist);
  check('PK-scan-control: this test build holds both test keys in dist/buildinfo.js', lines.every(l => fs.readFileSync(path.join(dist, 'buildinfo.js'), 'utf8').includes(l)) && holders(all).includes('dist/buildinfo.js'), holders(all).join(', '));
  check('PK-no-test-keys: no file of dist/ (any type) other than buildinfo.js names a test key or its id', holders(all.filter(f => rel(f) !== 'dist/buildinfo.js')).length === 0, holders(all.filter(f => rel(f) !== 'dist/buildinfo.js')).join(', '));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'buildinfo-product-'));
  try {
    const r = cp.spawnSync(process.execPath, [path.join(hostDir, 'scripts/write-buildinfo.mjs'), 'product', tmp], { encoding: 'utf8' });
    const text = fs.existsSync(path.join(tmp, 'buildinfo.js')) ? fs.readFileSync(path.join(tmp, 'buildinfo.js'), 'utf8') : '';
    check('PK-no-test-keys: the product buildinfo has TEST_BUILD=false and both TEST_*_KEYS=[] and names no test key', r.status === 0 && /TEST_BUILD = false;/.test(text) && /TEST_RELEASE_KEYS = \[\];/.test(text) && /TEST_INDEX_KEYS = \[\];/.test(text) && !names(text), `${r.status} ${text}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const ship = shipped(product.files);
  check('PK-no-test-keys: the product package ships nothing of test/', !['test/keys/test-release.pub', 'test/keys/test-release.key', 'test/keys/test-index.pub', 'test/keys/test-index.key', 'test/keys/tls.key'].some(ship));
}

// The MSIX spike is retired. Neither builder config has an appx target or block, and package.json has no dist:msix* script.
{
  const win = (c: unknown) => JSON.stringify((c as { win?: unknown }).win ?? {});
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const names = Object.keys(pkg.scripts).filter(n => /msix/i.test(n) || /appx/i.test(pkg.scripts[n]));
  check('PK-no-appx: no appx target or block in either config, no dist:msix* or appx script', ![product, test].some(c => 'appx' in c || /appx/i.test(win(c))) && names.length === 0, names.join(', '));
}

// The product ships only the untagged sidecar (cynod/bin/product/), the test package only the testhooks one (cynod/bin/test/).
{
  type Res = { from: string; to: string };
  const sidecar = (c: unknown) => ((c as { extraResources?: Res[] }).extraResources ?? []).filter(r => r.to === 'cynod/' || /cynod/.test(r.from));
  const p = sidecar(product), t = sidecar(test);
  check('PK-cynod-product-bin: the product ships only ../cynod/bin/product/ and the test package only ../cynod/bin/test/ (to cynod/)',
    p.length === 1 && p[0].from === '../cynod/bin/product/' && p[0].to === 'cynod/' && t.length === 1 && t[0].from === '../cynod/bin/test/' && t[0].to === 'cynod/', JSON.stringify({ p, t }));
}

// The bundled theme packages ship as values only: exactly the theme.json and LICENSE* files of themes/, under app-resources/themes/.
{
  const extra = (product as unknown as { extraResources?: { from: string; to: string; filter?: string[] }[] }).extraResources ?? [];
  const e = extra.filter(x => x.from === 'themes/');
  check('the product ships the bundled themes as extraResources: from, to and exactly theme.json and LICENSE* (exclusions aside)', e.length === 1 && e[0].to === 'app-resources/themes/' &&
    JSON.stringify((e[0].filter ?? []).filter(f => !f.startsWith('!')).sort()) === JSON.stringify(['**/LICENSE*', '**/theme.json']), JSON.stringify(e));
}

// PK-builtin-multiclient: the multi-client plugin ships as a built-in: its built folder (plugins/multiclient/dist/<id>/, which
// the dist:* scripts build with --release first) under app-resources/plugins/<id>/, the directory every start scans. Nothing of test/ goes
// there (fixtures belong in app-resources/test-plugins); the test package carries the same entry, once.
{
  type Res = { from: string; to: string; filter?: string[] };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const to = 'app-resources/plugins/dev.evecyno.multiclient/';
  const ok = (c: unknown): boolean => res(c).filter(r => r.to === to).length === 1 && !res(c).some(r => r.to.startsWith('app-resources/plugins/') && r.from.includes('test/'));
  const e = res(product).find(r => r.to === to);
  check('PK-builtin-multiclient: one extraResources entry ships the built plugin folder to app-resources/plugins/dev.evecyno.multiclient/, nothing of test/ under app-resources/plugins/',
    ok(product) && e?.from === '../plugins/multiclient/dist/dev.evecyno.multiclient/' && JSON.stringify(e?.filter) === JSON.stringify(['**/*', '!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*']), JSON.stringify(e));
  check('PK-builtin-multiclient: the test package carries the same entry, once', ok(test) && JSON.stringify(res(test).find(r => r.to === to)) === JSON.stringify(e));
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const dists = ['dist:linux', 'dist:win', 'dist:linux:test', 'dist:win:test'];
  const notFirst = dists.filter(s => { const t = pkg.scripts[s] ?? '', i = t.indexOf('node ../plugins/multiclient/scripts/build.mjs --release &&'); return i < 0 || i > t.indexOf('electron-builder'); });
  check('PK-builtin-multiclient: every dist:* script builds the plugin (build.mjs --release) before electron-builder', notFirst.length === 0, notFirst.join(', '));
}

// PK-builtin-map: the map plugin ships as a built-in the same way (plugins/map/dist/<id>/, built by the dist:* scripts first).
{
  type Res = { from: string; to: string; filter?: string[] };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const to = 'app-resources/plugins/dev.evecyno.map/';
  const oneEntry = (c: unknown, from: string): boolean => res(c).filter(r => r.to === to).length === 1 && res(c).find(r => r.to === to)?.from === from;
  const e = res(product).find(r => r.to === to);
  check('PK-builtin-map: one extraResources entry ships the built plugin folder to app-resources/plugins/dev.evecyno.map/ with the env-file exclusions',
    oneEntry(product, '../plugins/map/dist/dev.evecyno.map/') && JSON.stringify(e?.filter) === JSON.stringify(['**/*', '!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*']), JSON.stringify(e));
  check('PK-builtin-map: the test package carries the same entry, once', oneEntry(test, '../plugins/map/dist/dev.evecyno.map/') && JSON.stringify(res(test).find(r => r.to === to)) === JSON.stringify(e));
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const dists = ['dist:linux', 'dist:win', 'dist:linux:test', 'dist:win:test'];
  const notFirst = dists.filter(s => { const t = pkg.scripts[s] ?? '', i = t.indexOf('node ../plugins/map/scripts/build.mjs --release &&'); return i < 0 || i > t.indexOf('electron-builder'); });
  check('PK-builtin-map-built-first: every dist:* script builds the map plugin (build.mjs --release) before electron-builder', notFirst.length === 0, notFirst.join(', '));
}

// PK-not-bundled-miningledger: the Mining Ledger is an extended plugin installed from the Marketplace; no package ships it and no dist:* script builds it.
{
  type Res = { from: string; to: string };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const mentions = (c: unknown): Res[] => res(c).filter(r => /miningledger/.test(r.from) || /miningledger/.test(r.to));
  check('PK-not-bundled-miningledger: neither the product nor the test package has an extraResources entry for the Mining Ledger', mentions(product).length === 0 && mentions(test).length === 0, JSON.stringify([...mentions(product), ...mentions(test)]));
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const builds = ['dist:linux', 'dist:win', 'dist:linux:test', 'dist:win:test'].filter(s => /plugins\/miningledger/.test(pkg.scripts[s] ?? ''));
  check('PK-not-built-miningledger: no dist:* script builds the Mining Ledger plugin', builds.length === 0, builds.join(', '));
}

// PK-builtin-aichat: the AI chat plugin ships as a built-in the same way (plugins/aichat/dist/<id>/, built by the dist:* scripts first), and the
// release scripts set its version with the app's (set-version.mjs bumps it; release-build.sh lets exactly that file change).
{
  type Res = { from: string; to: string; filter?: string[] };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const to = 'app-resources/plugins/dev.evecyno.aichat/';
  const oneEntry = (c: unknown, from: string): boolean => res(c).filter(r => r.to === to).length === 1 && res(c).find(r => r.to === to)?.from === from;
  const e = res(product).find(r => r.to === to);
  check('PK-builtin-aichat: one extraResources entry ships the built plugin folder to app-resources/plugins/dev.evecyno.aichat/ with the env-file exclusions',
    oneEntry(product, '../plugins/aichat/dist/dev.evecyno.aichat/') && JSON.stringify(e?.filter) === JSON.stringify(['**/*', '!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*']), JSON.stringify(e));
  check('PK-builtin-aichat: the test package carries the same entry, once', oneEntry(test, '../plugins/aichat/dist/dev.evecyno.aichat/') && JSON.stringify(res(test).find(r => r.to === to)) === JSON.stringify(e));
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const dists = ['dist:linux', 'dist:win', 'dist:linux:test', 'dist:win:test'];
  const notFirst = dists.filter(s => { const t = pkg.scripts[s] ?? '', i = t.indexOf('node ../plugins/aichat/scripts/build.mjs --release &&'); return i < 0 || i > t.indexOf('electron-builder'); });
  check('PK-builtin-aichat: every dist:* script builds the AI chat plugin (build.mjs --release) before electron-builder', notFirst.length === 0, notFirst.join(', '));
  const repo = path.resolve(hostDir, '..');
  const setVersion = fs.readFileSync(path.join(repo, 'scripts', 'set-version.mjs'), 'utf8'), releaseSh = fs.readFileSync(path.join(repo, 'scripts', 'release-build.sh'), 'utf8');
  check('PK-builtin-aichat: the release scripts set its version (set-version.mjs bumps plugins/aichat/plugin.json; release-build.sh lets that file change)',
    /bump\('aichat', .*plugins.*aichat.*plugin\.json/.test(setVersion) && releaseSh.includes('plugins/aichat/plugin.json'));
  check('PK-builtin-aichat: the host has the test script test:aichat-plugin', typeof pkg.scripts['test:aichat-plugin'] === 'string' && pkg.scripts['test:aichat-plugin'].includes('--test=aichat-plugin'));
}

// PK-not-bundled-intel: Intel is an extended plugin installed from the Marketplace; no package ships it and no dist:* script builds it. Its version is its own (PK-intel-version-own), the release scripts do not bump it.
{
  type Res = { from: string; to: string };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const mentions = (c: unknown): Res[] => res(c).filter(r => /plugins\/intel\b|dev\.evecyno\.intel\b/.test(r.from) || /plugins\/intel\b|dev\.evecyno\.intel\b/.test(r.to));
  check('PK-not-bundled-intel: neither the product nor the test package has an extraResources entry for Intel', mentions(product).length === 0 && mentions(test).length === 0, JSON.stringify([...mentions(product), ...mentions(test)]));
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const builds = ['dist:linux', 'dist:win', 'dist:linux:test', 'dist:win:test'].filter(s => /plugins\/intel\b/.test(pkg.scripts[s] ?? ''));
  check('PK-not-built-intel: no dist:* script builds the Intel plugin', builds.length === 0, builds.join(', '));
  const repo = path.resolve(hostDir, '..');
  const setVersion = fs.readFileSync(path.join(repo, 'scripts', 'set-version.mjs'), 'utf8'), releaseSh = fs.readFileSync(path.join(repo, 'scripts', 'release-build.sh'), 'utf8');
  check('PK-intel-version-own: the release scripts leave its version alone (set-version.mjs has no Intel bump and release-build.sh does not list plugins/intel/plugin.json; the version is its own, Marketplace releases)',
    !/bump\('intel'/.test(setVersion) && !/\bintel\b/i.test(setVersion.split('\n').filter(l => !l.startsWith('//')).join('\n')) && !releaseSh.includes('plugins/intel/plugin.json') && !/aichat, intel/.test(releaseSh));
  check('PK-intel-test-script: the host has the test script test:intel-plugin', typeof pkg.scripts['test:intel-plugin'] === 'string' && pkg.scripts['test:intel-plugin'].includes('--test=intel-plugin'));
}

// PK-builtin-fitmanager: the Fit manager ships as a built-in the same way (plugins/fitmanager/dist/<id>/, built with --release by the dist:* scripts
// first), the release scripts set its version with the app's, and the folder is the shipped variant: no development-only engine/store files, no store-core.
{
  type Res = { from: string; to: string; filter?: string[] };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const to = 'app-resources/plugins/dev.evecyno.fitmanager/';
  const oneEntry = (c: unknown, from: string): boolean => res(c).filter(r => r.to === to).length === 1 && res(c).find(r => r.to === to)?.from === from;
  const e = res(product).find(r => r.to === to);
  check('PK-builtin-fitmanager: one extraResources entry ships the built plugin folder to app-resources/plugins/dev.evecyno.fitmanager/ with the env-file exclusions',
    oneEntry(product, '../plugins/fitmanager/dist/dev.evecyno.fitmanager/') && JSON.stringify(e?.filter) === JSON.stringify(['**/*', '!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*']), JSON.stringify(e));
  check('PK-builtin-fitmanager: the test package carries the same entry, once', oneEntry(test, '../plugins/fitmanager/dist/dev.evecyno.fitmanager/') && JSON.stringify(res(test).find(r => r.to === to)) === JSON.stringify(e));
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const dists = ['dist:linux', 'dist:win', 'dist:linux:test', 'dist:win:test'];
  const notFirst = dists.filter(s => { const t = pkg.scripts[s] ?? '', i = t.indexOf('node ../plugins/fitmanager/scripts/build.mjs --release &&'); return i < 0 || i > t.indexOf('electron-builder'); });
  check('PK-builtin-fitmanager: every dist:* script builds the Fit manager (build.mjs --release) before electron-builder', notFirst.length === 0, notFirst.join(', '));
  const repo = path.resolve(hostDir, '..');
  const setVersion = fs.readFileSync(path.join(repo, 'scripts', 'set-version.mjs'), 'utf8'), releaseSh = fs.readFileSync(path.join(repo, 'scripts', 'release-build.sh'), 'utf8');
  check('PK-builtin-fitmanager: the release scripts set its version (set-version.mjs bumps plugins/fitmanager/plugin.json; release-build.sh lets that file change)',
    /bump\('fitmanager', .*plugins.*fitmanager.*plugin\.json/.test(setVersion) && releaseSh.includes('plugins/fitmanager/plugin.json'));
  // The release folder (the one build.mjs --release wrote, when it exists): plugin.json and main.html, none of the development-only files.
  const dist = path.join(repo, 'plugins', 'fitmanager', 'dist', 'dev.evecyno.fitmanager');
  if (fs.existsSync(dist)) {
    const has = (rel: string) => fs.existsSync(path.join(dist, rel));
    check('PK-builtin-fitmanager-release-folder: plugin.json and main.html present; engine/fake.js, engine/faketypes.js, store/idb.js and packages/store-core absent',
      has('plugin.json') && has('main.html') && !has('engine/fake.js') && !has('engine/faketypes.js') && !has('store/idb.js') && !has('packages') && !has('store-core'),
      fs.readdirSync(dist).join(' '));
  } else if (process.env.EVECYNO_REQUIRE_FITMANAGER_DIST === '1') {
    // A gate that builds the plugin first sets this: a missing folder is then a failure, not a silent pass.
    check('PK-builtin-fitmanager-release-folder: the release folder exists (EVECYNO_REQUIRE_FITMANAGER_DIST=1)', false, `${dist} is missing; run node plugins/fitmanager/scripts/build.mjs --release`);
  } else {
    console.log(`SKIP PK-builtin-fitmanager-release-folder: ${dist} is not built (node plugins/fitmanager/scripts/build.mjs --release); the folder checks did not run`);
  }
}

// PK-builtin-assets: the Assets plugin ships as a built-in the same way as the Fit manager (plugins/assets/dist/<id>/ from build.mjs --release, run first by the dist:* scripts);
// the release scripts set its version; the folder holds the runtime only (no tests, no design boards, no build/ copy, no store-core test package).
{
  type Res = { from: string; to: string; filter?: string[] };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const to = 'app-resources/plugins/dev.evecyno.assets/';
  const oneEntry = (c: unknown, from: string): boolean => res(c).filter(r => r.to === to).length === 1 && res(c).find(r => r.to === to)?.from === from;
  const e = res(product).find(r => r.to === to);
  check('PK-builtin-assets: one extraResources entry ships the built plugin folder to app-resources/plugins/dev.evecyno.assets/ with the env-file exclusions',
    oneEntry(product, '../plugins/assets/dist/dev.evecyno.assets/') && JSON.stringify(e?.filter) === JSON.stringify(['**/*', '!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*']), JSON.stringify(e));
  check('PK-builtin-assets: the test package carries the same entry, once', oneEntry(test, '../plugins/assets/dist/dev.evecyno.assets/') && JSON.stringify(res(test).find(r => r.to === to)) === JSON.stringify(e));
  const pkg = JSON.parse(fs.readFileSync(path.join(hostDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const dists = ['dist:linux', 'dist:win', 'dist:linux:test', 'dist:win:test'];
  const notFirst = dists.filter(s => { const t = pkg.scripts[s] ?? '', i = t.indexOf('node ../plugins/assets/scripts/build.mjs --release &&'); return i < 0 || i > t.indexOf('electron-builder'); });
  check('PK-builtin-assets: every dist:* script builds Assets (build.mjs --release) last of the plugin builds, before electron-builder', notFirst.length === 0, notFirst.join(', '));
  const repo = path.resolve(hostDir, '..');
  const setVersion = fs.readFileSync(path.join(repo, 'scripts', 'set-version.mjs'), 'utf8'), releaseSh = fs.readFileSync(path.join(repo, 'scripts', 'release-build.sh'), 'utf8');
  check('PK-builtin-assets: the release scripts set its version (set-version.mjs bumps plugins/assets/plugin.json; release-build.sh lets that file change)',
    /bump\('assets', .*plugins.*assets.*plugin\.json/.test(setVersion) && releaseSh.includes('plugins/assets/plugin.json') && releaseSh.includes('plugins/assets/src/sync/q20.ts'));
  // The release-folder rule is plugins/assets/scripts/release-files.mjs (an ES module: asked in a child, so this CommonJS file needs no dynamic import).
  const releaseProblems = (files: string[]): string[] => {
    const r = cp.spawnSync(process.execPath, ['--input-type=module', '-e', `import { releaseProblems } from ${JSON.stringify(pathToFileURL(path.join(repo, 'plugins', 'assets', 'scripts', 'release-files.mjs')).href)}; console.log(JSON.stringify(releaseProblems(JSON.parse(process.argv[1]))));`, JSON.stringify(files)], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    return r.status === 0 ? JSON.parse(r.stdout) as string[] : [`release-files.mjs failed: ${(r.stderr || '').slice(0, 200)}`];
  };
  {
    const good = ['plugin.json', 'main.html', 'style.css', 'pages/main.js', 'worker/worker.js'];
    check('PK-builtin-assets-release-rule: a correct folder has no problem', releaseProblems(good).length === 0, releaseProblems(good).join(' '));
    check('PK-builtin-assets-release-rule: a second .html is flagged', releaseProblems([...good, 'pages/extra.html']).some(p => p.includes('extra.html')));
    check('PK-builtin-assets-release-rule: a missing main.html is flagged', releaseProblems(good.filter(f => f !== 'main.html')).some(p => p.includes('main.html')));
    check('PK-builtin-assets-release-rule: a missing worker/worker.js is flagged', releaseProblems(good.filter(f => f !== 'worker/worker.js')).some(p => p.includes('worker/worker.js')));
    check('PK-builtin-assets-release-rule: a test, a fake, a source and a map file are flagged', releaseProblems([...good, 'a.test.js', 'x/fakes/y.js', 'z.ts', 'z.js.map']).filter(p => p.startsWith('not shipped')).length === 4);
  }
  const dist = path.join(repo, 'plugins', 'assets', 'dist', 'dev.evecyno.assets');
  if (fs.existsSync(dist)) {
    const all: string[] = [];
    const walk = (d: string, pre: string): void => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f, `${pre}${n}/`); else all.push(`${pre}${n}`); } };
    walk(dist, '');
    const problems = releaseProblems(all);
    check('PK-builtin-assets-release-folder: plugin.json, main.html, style.css, pages/main.js and worker/worker.js present; no test, design, fake, node_modules, packages, source file or other .html', problems.length === 0, problems.join(' '));
  } else if (process.env.EVECYNO_REQUIRE_ASSETS_DIST === '1') {
    check('PK-builtin-assets-release-folder: the release folder exists (EVECYNO_REQUIRE_ASSETS_DIST=1)', false, `${dist} is missing; run node plugins/assets/scripts/build.mjs --release`);
  } else {
    console.log(`SKIP PK-builtin-assets-release-folder: ${dist} is not built (node plugins/assets/scripts/build.mjs --release); the folder checks did not run`);
  }
}

// PK-data-pack: the bundled data packs ship from host/data/<id>/ to app-resources/data/<id>/ (paths.ts bundledDataDir),
// once per package each, with the same env-file exclusions as every other entry.
{
  type Res = { from: string; to: string; filter?: string[] };
  const res = (c: unknown): Res[] => (c as { extraResources?: Res[] }).extraResources ?? [];
  const entry = (id: string) => JSON.stringify({ from: `data/${id}/`, to: `app-resources/data/${id}/`, filter: ['**/*', '!**/*.[Ee][Nn][Vv]', '!**/.[Ee][Nn][Vv].*'] });
  const mine = (c: unknown) => res(c).filter(r => r.from.startsWith('data/') || r.to.startsWith('app-resources/data/'));
  const files: Record<string, string> = { 'sde.universe': 'universe.json', 'sde.types': 'types.json' };
  for (const id of Object.keys(files)) {
    check(`PK-data-pack: the product package has exactly one ${id} entry, from data/${id}/ to app-resources/data/${id}/ with the env filter`,
      mine(product).filter(r => r.from === `data/${id}/`).length === 1 && mine(product).some(r => JSON.stringify(r) === entry(id)), JSON.stringify(mine(product)));
    check(`PK-data-pack: the test package carries the same ${id} entry, once`, mine(test).filter(r => r.from === `data/${id}/`).length === 1 && mine(test).some(r => JSON.stringify(r) === entry(id)));
    check(`PK-data-pack: the ${id} folder holds the pack manifest and its file`, fs.existsSync(path.join(hostDir, 'data', id, 'manifest.json')) && fs.existsSync(path.join(hostDir, 'data', id, files[id])));
  }
  check('PK-data-pack: no other data entry', mine(product).length === 2 && mine(test).length === 2);
}

// PK-no-env-file: no extraResources entry of either package copies an env file (.env, .env.*, *.env): not among the files it would copy
// today, and not one dropped into its source directory later. The selection runs through electron-builder's own matcher (app-builder-lib's
// FileMatcher, with copyFiles' rule that no pattern or only exclusions means **/* first), so the check sees what packaging copies.
{
  type Res = { from: string; to: string; filter?: string[] };
  type Matcher = { isEmpty(): boolean; containsOnlyIgnore(): boolean; prependPattern(p: string): void; createFilter(): (file: string, stat: fs.Stats) => boolean };
  const { FileMatcher } = require('app-builder-lib/out/fileMatcher') as { FileMatcher: new (from: string, to: string, expand: (s: string) => string, patterns?: string[]) => Matcher };
  const isEnv = (f: string) => /(^|\/)(\.env(\.[^/]*)?|[^/]*\.env)$/i.test(f);
  const selected = (dir: string, filter: string[] | undefined): string[] => {
    const m = new FileMatcher(dir, path.join(os.tmpdir(), 'unused'), s => s, filter);
    if (m.isEmpty() || m.containsOnlyIgnore()) m.prependPattern('**/*');
    const keep = m.createFilter();
    const out: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d)) {
        const p = path.join(d, e), st = fs.lstatSync(p);
        if (!keep(p, st)) continue;
        if (st.isDirectory()) walk(p); else out.push(path.relative(dir, p).split(path.sep).join('/'));
      }
    };
    if (fs.existsSync(dir)) walk(dir);
    return out;
  };
  // No two names of one folder differ only in case: NTFS (and APFS) fold case, so a second one would overwrite the first (`.Env` over `.env`).
  const planted = ['.env', '.env.local', 'x.env', 'LICENSE.env', 'theme.env', 'sub/.env', 'sub/y.env', 'SECRETS.ENV', 'case/.Env', '.ENV.prod'];
  const folded = planted.map(f => f.toLowerCase());
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-env-'));
  try {
    for (const f of [...planted, 'cynod', 'LICENSE', 'sub/theme.json', 'environment.txt']) {
      fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
      fs.writeFileSync(path.join(tmp, f), 'x');
    }
    const control = selected(tmp, undefined);
    check('PK-no-env-file control: an entry without a filter would copy every planted env file, and the name test knows them',
      new Set(folded).size === planted.length && planted.every(f => control.includes(f) && isEnv(f)) && !isEnv('environment.txt') && !isEnv('cynod'), control.join(','));
    for (const [name, cfg] of [['product', product], ['test', test]] as const) {
      const entries = (cfg as unknown as { extraResources?: Res[] }).extraResources ?? [];
      for (const r of entries) {
        const now = selected(path.resolve(hostDir, r.from), r.filter).filter(isEnv);
        const later = selected(tmp, r.filter).filter(isEnv);
        check(`PK-no-env-file: the ${name} entry ${r.from} copies no env file, now or when one is dropped into it`, entries.length > 0 && now.length === 0 && later.length === 0, [...now, ...later].join(', '));
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ---- Packaging: icons, artifact names, the assisted NSIS installer and its data page, the app version ----
type Builder = Record<string, unknown> & { nsis?: Record<string, unknown>; win?: Record<string, unknown>; linux?: Record<string, unknown>; appImage?: Record<string, unknown>; artifactName?: string; extraResources?: { from: string; to: string; filter?: string[] }[] };
const P = product as unknown as Builder, T = test as unknown as Builder;

// PK-icons: every committed PNG is the size its name says and comes from the source the script's map names (16-32 px the small favicon on a dark tile,
// 48-512 px the app tile); each carries the integration marker; tray.png is the 32 px icon; the SVG copies hold their source line and are
// byte-for-byte copies of the brand files (the sha256 in that line). Packaging: Linux takes the PNG set, Windows the 512 px PNG (.ico).
{
  type IconScript = { SOURCES: Record<string, string>; SOURCE_KEY: string };
  const script = ((): IconScript => { try { return require(path.join(hostDir, 'scripts/build-icons.cjs')) as IconScript; } catch { return { SOURCES: {}, SOURCE_KEY: '' }; } })(); // missing: every check below fails
  const want: Record<string, string> = { 16: 'favicon-small.svg', 24: 'favicon-small.svg', 32: 'favicon-small.svg', 48: 'app-icon.svg', 64: 'app-icon.svg', 128: 'app-icon.svg', 256: 'app-icon.svg', 512: 'app-icon.svg' };
  check('PK-icons: the script\'s map is 16-32 px from favicon-small.svg, 48-512 px from app-icon.svg, and covers exactly the desktop entry\'s sizes',
    JSON.stringify(script.SOURCES) === JSON.stringify(want) && Object.keys(script.SOURCES).map(Number).join() === ICON_SIZES.join(), JSON.stringify(script.SOURCES));
  const dir = path.join(hostDir, 'build/icons');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  check('PK-icons: build/icons holds exactly <n>x<n>.png for each size', JSON.stringify(names) === JSON.stringify(ICON_SIZES.map(n => `${n}x${n}.png`).sort()), names.join(','));
  for (const n of ICON_SIZES) {
    const f = path.join(dir, `${n}x${n}.png`);
    const b = fs.existsSync(f) ? fs.readFileSync(f) : Buffer.alloc(0);
    const ihdr = b.length >= 24 && b.toString('latin1', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : [0, 0];
    const text = pngText(b);
    check(`PK-icons: ${n}x${n}.png is ${n}x${n} (IHDR), from ${want[n]}, and marked`, ihdr[0] === n && ihdr[1] === n && text.get(script.SOURCE_KEY) === want[n] && text.get(MARKER.key) === MARKER.value,
      `${ihdr.join('x')} ${JSON.stringify([...text])}`);
  }
  const tray = path.join(hostDir, 'renderer/tray.png'), i32 = path.join(dir, '32x32.png');
  check('PK-icons: renderer/tray.png is the 32 px icon', fs.existsSync(tray) && fs.existsSync(i32) && fs.readFileSync(tray).equals(fs.readFileSync(i32)));
  for (const svg of ['app-icon.svg', 'favicon-small.svg']) {
    const f = path.join(hostDir, 'build/icon-src', svg);
    const text = fs.existsSync(f) ? fs.readFileSync(f, 'latin1') : '';
    const nl = text.indexOf('\n'), head = text.slice(0, nl), body = Buffer.from(text.slice(nl + 1), 'latin1');
    const m = new RegExp(`^<!-- Source: eve-cyno web repo, web/brand/${svg.replace('.', '\\.')} \\(Claude Design brand\\)\\. Below this line: a byte-for-byte copy, sha256 ([0-9a-f]{64})\\. -->$`).exec(head);
    const sha = createHash('sha256').update(body).digest('hex');
    check(`PK-icons: icon-src/${svg} names its source and is a byte-for-byte copy (the sha256 in its first line)`, m !== null && m[1] === sha && body.toString('latin1').startsWith('<svg'), head);
    check(`PK-icons: icon-src/${svg}'s source line holds no path or owner detail`, head !== '' && !/\/home\/|\/Users\/|[A-Za-z]:\\|IdeaProjects|@/.test(head), head);
  }
  check('PK-icons: Linux packages the PNG set, Windows the 512 px PNG (electron-builder derives the .ico)',
    P.linux?.icon === 'build/icons' && P.win?.icon === 'build/icons/512x512.png' && T.linux?.icon === 'build/icons' && T.win?.icon === 'build/icons/512x512.png', JSON.stringify([P.linux, P.win]));
  // The icon script refuses another platform (the committed PNGs are the Linux raster) before it starts anything; on Linux its launcher
  // starts Electron headless with an absolute throwaway profile, no session bus, the exit code passed on, and the profile gone afterwards.
  // Both run against stand-ins (a preload that fakes the platform; a fake Electron that records what it got), so no Electron starts here.
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-icons-'));
    try {
      const preWin = path.join(tmp, 'win.cjs');
      fs.writeFileSync(preWin, "Object.defineProperty(process, 'platform', { value: 'win32' });\n");
      const profiles = () => new Set(fs.readdirSync(os.tmpdir()).filter(d => d.startsWith('evecyno-icons-')));
      const before = profiles();
      const w = cp.spawnSync(process.execPath, ['-r', preWin, path.join(hostDir, 'scripts/build-icons.cjs')], { encoding: 'utf8', timeout: 20000 });
      const made = [...profiles()].filter(d => !before.has(d));
      check('PK-icons: build-icons refuses another platform with exit 2, says why, and creates no profile', w.status === 2 && /Linux only/.test(w.stderr) && made.length === 0, `${w.status} ${w.stderr} ${made.length}`);
      if (process.platform === 'linux') {
        const out = path.join(tmp, 'fake.out'), fake = path.join(tmp, 'fake-electron');
        fs.writeFileSync(fake, '#!/bin/sh\n{ printf "DBUS=%s\\n" "$DBUS_SESSION_BUS_ADDRESS"; for a in "$@"; do printf "%s\\n" "$a"; done; [ -d "$6" ] && echo PROFILE-EXISTS; } >"$FAKE_OUT"\nexit 7\n', { mode: 0o755 });
        const pre = path.join(tmp, 'fake.cjs');
        fs.writeFileSync(pre, "const M = require('module'); const load = M._load; M._load = function (r, ...a) { return r === 'electron' ? process.env.FAKE_ELECTRON : load.call(this, r, ...a); };\n");
        const r = cp.spawnSync(process.execPath, ['-r', pre, path.join(hostDir, 'scripts/build-icons.cjs'), '--check'], { encoding: 'utf8', timeout: 20000,
          env: { ...process.env, FAKE_ELECTRON: fake, FAKE_OUT: out, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/x/bus' } });
        const got = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n') : [];
        const profile = got[6] ?? '';
        check('PK-icons: the launcher starts Electron headless with the GPU in the browser process, on the script with an absolute throwaway profile and no session bus, and passes --check on',
          got[0] === 'DBUS=unix:path=/dev/null/no-bus' && got[1] === '--ozone-platform=headless' && got[2] === '--ozone-override-screen-size=2048,1024'
          && got[3] === '--in-process-gpu' && got[4] === path.join(hostDir, 'scripts/build-icons.cjs') && got[5] === '--profile' && path.isAbsolute(profile) && got[7] === '--check'
          && got[8] === 'PROFILE-EXISTS', got.join(' | '));
        check('PK-icons: the launcher passes Electron\'s exit code on and removes the profile after it', r.status === 7 && profile !== '' && !fs.existsSync(profile), `${r.status} ${profile}`);
      }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  const iconRes = (c: Builder) => (c.extraResources ?? []).filter(r => r.from === 'build/icons/');
  check('PK-icons: both packages ship build/icons/*.png as resources/icons/ (the desktop integration copies them)',
    [P, T].every(c => iconRes(c).length === 1 && iconRes(c)[0].to === 'icons/' && JSON.stringify((iconRes(c)[0].filter ?? []).filter(f => !f.startsWith('!'))) === '["*.png"]'), JSON.stringify(iconRes(P)));
}

// PK-artifact-names: the product installer is versioned, the product AppImage is not (the in-place update keeps its name), and every
// test artifact stays EVE-Cyno-test.<ext>. electron-builder takes a target's own artifactName, then the platform's, then the top level.
{
  const name = (c: Builder, target: 'nsis' | 'appImage') => (c[target] as { artifactName?: string } | undefined)?.artifactName
    ?? (c[target === 'nsis' ? 'win' : 'linux'] as { artifactName?: string } | undefined)?.artifactName ?? c.artifactName;
  check('PK-artifact-names: product EVE-Cyno-${version}-setup.exe and EVE-Cyno.AppImage', name(P, 'nsis') === 'EVE-Cyno-${version}-setup.${ext}' && name(P, 'appImage') === 'EVE-Cyno.${ext}', `${name(P, 'nsis')} ${name(P, 'appImage')}`);
  check('PK-artifact-names: test EVE-Cyno-test.${ext} for both targets', name(T, 'nsis') === 'EVE-Cyno-test.${ext}' && name(T, 'appImage') === 'EVE-Cyno-test.${ext}', `${name(T, 'nsis')} ${name(T, 'appImage')}`);
  // Nothing that runs or documents a package expects another installer name: the old one (release/EVE-Cyno.exe, the top-level name the
  // NSIS target used before the current one) or electron-builder's default (EVE-Cyno Setup <version>.exe), and every *-setup.exe named is exactly the
  // current name. The app's own executable (win-unpacked/EVE-Cyno.exe, the install dir's EVE-Cyno.exe) is not an installer and may be named.
  const oldInstaller = /release[\\/]EVE-Cyno\.exe\b|EVE-Cyno Setup [^\s"'`]*\.exe/;
  const setupNames = (t: string) => t.match(/[A-Za-z0-9_.${}<>-]*-setup\.exe/g) ?? [];
  const r15Setup = /^EVE-Cyno-(\$\{version\}|\$[Vv]ersion|<version>|\d+\.\d+\.\d+)-setup\.exe$/; // $version: the release scripts' shell variable
  const offends = (t: string) => oldInstaller.test(t) || setupNames(t).some(n => !r15Setup.test(n));
  const controls = ['host/release/EVE-Cyno.exe', 'release\\EVE-Cyno.exe', 'EVE-Cyno Setup 0.0.1.exe', 'EVE-Cyno-setup.exe', 'EVE-Cyno-0.1-setup.exe', 'Cyno-1.2.3-setup.exe'];
  const fine = ['win-unpacked\\EVE-Cyno.exe', 'the installed EVE-Cyno.exe', 'EVE-Cyno-${version}-setup.exe', 'EVE-Cyno-<version>-setup.exe', 'EVE-Cyno-0.1.0-setup.exe', "'EVE-Cyno Test.exe'", 'EVE-Cyno-$version-setup.exe', 'EVE-Cyno-$Version-setup.exe'];
  check('PK-artifact-names control: the scan flags old and wrong installer names and passes the app executable and R15\'s name',
    controls.every(offends) && !fine.some(offends), JSON.stringify({ missed: controls.filter(c => !offends(c)), flagged: fine.filter(offends) }));
  const repo = path.resolve(hostDir, '..');
  const scan = [path.join(repo, 'test.sh'), path.join(repo, 'test.ps1'), path.join(repo, 'README.md'), path.join(repo, 'docs/development.md'), path.join(repo, 'docs/platform-notes.md'),
    path.join(repo, 'docs/release-checklist.md'), path.join(repo, 'docs/user-guide.md'),
    ...fs.readdirSync(path.join(repo, 'scripts')).filter(f => f.startsWith('release-')).map(f => path.join(repo, 'scripts', f)),
    ...fs.readdirSync(path.join(hostDir, 'scripts')).map(f => path.join(hostDir, 'scripts', f)),
    ...fs.readdirSync(path.join(hostDir, 'src')).filter(f => f.endsWith('.ts') && f !== 'selftest-packaging.ts').map(f => path.join(hostDir, 'src', f))];
  // platform-notes keeps one dated record of the 2026-10-18 build (`host/release/EVE-Cyno.exe`); that line says so and is the one exception.
  const text = (f: string) => fs.readFileSync(f, 'utf8').split('\n').filter(l => !(f.endsWith('platform-notes.md') && /^- `host\/release\/EVE-Cyno\.exe`, NSIS, 117,951,623 bytes/.test(l))).join('\n');
  const old = scan.filter(f => fs.statSync(f).isFile() && offends(text(f))).map(f => path.relative(repo, f));
  check('PK-artifact-names: no runner, script, source, README, development note or platform note names another installer than EVE-Cyno-<version>-setup.exe', old.length === 0, old.join(', '));
}

// PK-nsis: an assisted installer, per user, never asking for elevation, with a directory page (tester request 2026-11-20), shortcuts named after productName, the app started at the
// end, the data page included. Every option is one electron-builder 26's NSIS schema knows by that name. The test package has the same
// installer but no data page: the page deletes the product's profile and keychain entries, which a test build never uses (it
// keeps its own, paths.ts profileFor), so its uninstaller must never offer it. `include: null` switches the include off (omitting the key would fall back to build/installer.nsh, the
// default name: platformPackager.js getResource), and installer.nsh itself defines its macros only for the product's appId.
{
  const r15: Record<string, unknown> = { oneClick: false, perMachine: false, allowElevation: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true, createStartMenuShortcut: true,
    shortcutName: '${productName}', runAfterFinish: true, include: 'build/installer.nsh' };
  const pick = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.keys(r15).map(k => [k, o?.[k]]));
  check('PK-nsis: the product\'s NSIS options are R15\'s', JSON.stringify(pick(P.nsis)) === JSON.stringify(r15), JSON.stringify(P.nsis));
  // The test package has no installer.nsh, so no folder guard (below); it keeps the fixed per-user folder.
  check('PK-nsis: the test package has the same options but no data page (include: null) and no directory page (its own artifact name aside)',
    JSON.stringify(pick(T.nsis)) === JSON.stringify({ ...r15, include: null, allowToChangeInstallationDirectory: false }) && T.nsis !== undefined && 'include' in T.nsis && T.nsis.include === null
    && JSON.stringify({ ...T.nsis, artifactName: 0, include: 0, allowToChangeInstallationDirectory: 0 })
      === JSON.stringify({ ...P.nsis, artifactName: 0, include: 0, allowToChangeInstallationDirectory: 0 }), JSON.stringify(T.nsis));
  const nsh = (fs.existsSync(path.join(hostDir, 'build/installer.nsh')) ? fs.readFileSync(path.join(hostDir, 'build/installer.nsh'), 'utf8') : '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith(';'));
  const guard = `!if "\${APP_ID}" == "${String((P as { appId?: unknown }).appId)}"`;
  // The guard's own !endif (found by nesting depth, not by position) is the file's last line, and every !macro sits
  // between the two. A macro after the guard closed, inside a second !ifdef ... !endif that ends the file, fails (the control below).
  const guardWraps = (ls: string[]): boolean => {
    const g = ls.indexOf(guard);
    if (g < 0 || ls.filter(l => l.startsWith('!if ')).length !== 1) return false;
    let depth = 0, end = -1;
    for (let i = g; i < ls.length && end < 0; i++) {
      if (/^!if(n?def|macrodef|macrondef)?\b/.test(ls[i])) depth++;
      else if (ls[i] === '!endif' && --depth === 0) end = i;
    }
    const macros = ls.flatMap((l, i) => (l.startsWith('!macro ') ? [i] : []));
    return end === ls.length - 1 && macros.length > 0 && macros.every(i => i > g && i < end)
      && ls.filter(l => l === '!endif').length === ls.filter(l => /^!if(n?def|macrodef|macrondef)?\b/.test(l)).length;
  };
  check('PK-nsis: installer.nsh defines its macros only in the product\'s build (wrapped in an !if on the product appId from the builder config)',
    typeof (P as { appId?: unknown }).appId === 'string' && (P as { appId?: unknown }).appId !== (T as { appId?: unknown }).appId && guardWraps(nsh), guard);
  {
    const after = [guard, '!macro a', '!macroend', '!endif', '!ifdef X', '!macro customUnInstall', '!macroend', '!endif'];
    const before = ['!macro a', '!macroend', guard, '!macro b', '!macroend', '!endif'];
    check('PK-nsis control: the guard check fails a macro after the guard closed (inside a second !ifdef that ends the file) or before it opened',
      !guardWraps(after) && !guardWraps(before) && guardWraps([guard, '!ifdef X', '!macro a', '!macroend', '!endif', '!endif']));
  }
  // electron-builder's instFilesPre (assistedInstaller.nsh) appends \${APP_FILENAME} only when the chosen path
  // does not contain it anywhere (StrCmp ignores case), and an update or an uninstall later deletes that whole folder (atomicRMDir, RMDir /r).
  // So the installer build, inside the product guard, has a .onVerifyInstDir that works out the same final folder and refuses it (Abort:
  // Next disabled) when it holds anything but is not an earlier EVE-Cyno install. An earlier install is its uninstaller, or both
  // the app's exe and resources\app.asar (electron-builder copies the uninstaller last, so a cancelled first install or an uninstall that
  // left a locked file has no uninstaller). The body is pinned line by line: a suffix loop that tests only offset 0 (\${LoopUntil} 1 == 1)
  // misses D:\EVE-Cyno, which instFilesPre uses as it is, and the guard would test D:\EVE-Cyno\EVE-Cyno instead.
  const dirBody = [
    'StrCpy $EveCynoDirRefused "0"', 'Push $R6', 'Push $R7', 'Push $R8', 'Push $R9',
    'StrCpy $R9 "$INSTDIR"',
    '!ifdef allowToChangeInstallationDirectory',
    'StrCpy $R9 "$INSTDIR\\${APP_FILENAME}"', 'StrLen $R8 "${APP_FILENAME}"', 'StrCpy $R7 0',
    '${Do}', 'StrCpy $R6 "$INSTDIR" $R8 $R7', '${If} $R6 == "${APP_FILENAME}"', 'StrCpy $R9 "$INSTDIR"', '${Break}', '${EndIf}',
    'IntOp $R7 $R7 + 1', '${LoopUntil} $R6 == ""',
    '!endif',
    'StrCpy $R8 "0"',
    '${If} ${FileExists} "$R9\\Uninstall ${PRODUCT_FILENAME}.exe"', 'StrCpy $R8 "1"', '${EndIf}',
    '${If} ${FileExists} "$R9\\${PRODUCT_FILENAME}.exe"', '${AndIf} ${FileExists} "$R9\\resources\\app.asar"', 'StrCpy $R8 "1"', '${EndIf}',
    '${If} $R8 == "0"',
    'ClearErrors', 'FindFirst $R7 $R6 "$R9\\*.*"',
    '${DoWhile} $R6 != ""', '${If} $R6 != "."', '${AndIf} $R6 != ".."', 'StrCpy $EveCynoDirRefused "1"', '${Break}', '${EndIf}', 'FindNext $R7 $R6', '${Loop}',
    '${If} $R7 != ""', 'FindClose $R7', '${EndIf}', 'ClearErrors',
    '${EndIf}',
    'Pop $R9', 'Pop $R8', 'Pop $R7', 'Pop $R6',
    '${If} $EveCynoDirRefused == "1"', 'Abort', '${EndIf}',
  ];
  const dirGuard = (ls: string[]): boolean => {
    const g = ls.indexOf(guard), b = ls.indexOf('!ifndef BUILD_UNINSTALLER', g + 1);
    if (g < 0 || b < 0) return false;
    let depth = 0, e = -1;
    for (let i = b; i < ls.length && e < 0; i++) {
      if (/^!if(n?def|macrodef|macrondef)?\b/.test(ls[i])) depth++;
      else if (ls[i] === '!endif' && --depth === 0) e = i;
    }
    const f = ls.indexOf('Function .onVerifyInstDir'), fe = ls.indexOf('FunctionEnd', f + 1);
    if (e < 0 || f <= b || fe < 0 || fe >= e || ls.filter(l => /\.onVerifyInstDir\b/.test(l)).length !== 1) return false;
    return JSON.stringify(ls.slice(f + 1, fe)) === JSON.stringify(dirBody);
  };
  check('PK-nsis: the installer build refuses a non-empty folder that is not an earlier EVE-Cyno install (uninstaller, or exe and app.asar) with the pinned suffix loop (.onVerifyInstDir in the product guard, outside the uninstaller build)',
    dirGuard(nsh));
  {
    const f = nsh.indexOf('Function .onVerifyInstDir'), fe = nsh.indexOf('FunctionEnd', f) + 1, fn = f < 0 ? [] : nsh.slice(f, fe);
    const without = (s: string) => nsh.filter(l => l !== s);
    const swap = (s: string, t: string) => nsh.map(l => (l === s ? t : l));
    const rest = [...nsh.slice(0, f), ...nsh.slice(fe)], outside = [...rest.slice(0, rest.indexOf(guard)), ...fn, ...rest.slice(rest.indexOf(guard))];
    check('PK-nsis control: the folder-guard check fails without the uninstaller test, with only one of the exe and app.asar, with an offset-0 suffix loop, without the Abort, or with the function outside the product guard',
      fn.length > 2 && !dirGuard(without('${If} ${FileExists} "$R9\\Uninstall ${PRODUCT_FILENAME}.exe"')) && !dirGuard(without('${AndIf} ${FileExists} "$R9\\resources\\app.asar"'))
      && !dirGuard(swap('${AndIf} ${FileExists} "$R9\\resources\\app.asar"', '${OrIf} ${FileExists} "$R9\\resources\\app.asar"'))
      && !dirGuard(swap('${LoopUntil} $R6 == ""', '${LoopUntil} 1 == 1')) && !dirGuard(without('Abort'))
      && !dirGuard(without('!ifndef BUILD_UNINSTALLER')) && !dirGuard(outside));
  }
  // It includes what it uses itself (nsDialogs, LogicLib), guarded, before the guard's body uses them.
  const incAt = (h: string, sym: string) => { const i = nsh.indexOf(`!ifndef ${sym}`); return i >= 0 && nsh[i + 1] === `!include ${h}` && nsh[i + 2] === '!endif' ? i : -1; };
  check('PK-nsis: installer.nsh includes nsDialogs.nsh and LogicLib.nsh itself, each behind its own include guard, before its macros',
    [incAt('LogicLib.nsh', 'LOGICLIB'), incAt('nsDialogs.nsh', 'NSDIALOGS_INCLUDED')].every(i => i >= 0 && i < nsh.findIndex(l => l.startsWith('!macro '))));
  const scheme = JSON.parse(fs.readFileSync(require.resolve('app-builder-lib/scheme.json'), 'utf8')) as { definitions: { NsisOptions: { properties: Record<string, unknown> } } };
  const unknown = Object.keys(P.nsis ?? {}).filter(k => !(k in scheme.definitions.NsisOptions.properties));
  check('PK-nsis: electron-builder\'s schema knows every NSIS option by that name', Object.keys(P.nsis ?? {}).length >= Object.keys(r15).length && unknown.length === 0, unknown.join(', '));
  check('PK-nsis: the include exists', fs.existsSync(path.join(hostDir, 'build/installer.nsh')));
}

// PK-nsis-delete-gated: a static check of build/installer.nsh. The data box is created unchecked and nothing checks it but the user;
// the deletion runs only when it is checked and the uninstall is neither silent nor an update; it deletes exactly the Electron profile and
// cynod's data folder under the current user's AppData (and their parent only when empty), after the credentials, from a checked base;
// cynod's ESI cache goes even when the purge failed and cynod's folder stays.
{
  const f = path.join(hostDir, 'build/installer.nsh');
  const code = (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '').split(/\r?\n/).map(l => l.trim().replace(/\s+/g, ' ')).filter(l => l && !l.startsWith(';') && !l.startsWith('#'));
  const block = (open: string, close: string): string[] | null => { const i = code.indexOf(open), j = code.indexOf(close, i + 1); return i < 0 || j < 0 ? null : code.slice(i + 1, j); };
  const count = (re: RegExp) => code.filter(l => re.test(l)).length;
  const uninstall = block('!macro customUnInstall', '!macroend');
  check('PK-nsis-delete-gated: the deletion runs only when the box is checked, not silent, not an update',
    JSON.stringify(uninstall) === JSON.stringify(['${If} $EveCynoDeleteData == "1"', '${AndIfNot} ${Silent}', '${AndIfNot} ${isUpdated}', 'Call un.EveCynoDeleteData', '${EndIf}'])
    && count(/\bun\.EveCynoDeleteData\b/) === 2 && count(/^Call un\.EveCynoDeleteData$/) === 1, JSON.stringify(uninstall));
  const page = block('Function un.EveCynoDataPage', 'FunctionEnd') ?? [];
  const box = page.indexOf('${NSD_CreateCheckbox} 0 52u 100% 12u "Also delete my EVE-Cyno data (characters, settings, plugins)"');
  const uncheck = page.indexOf('${NSD_Uncheck} $EveCynoDataBox');
  check('PK-nsis-delete-gated: the page creates the box with R15\'s text and unchecks it before it shows',
    box >= 0 && page[box + 1] === 'Pop $EveCynoDataBox' && uncheck > box && uncheck < page.indexOf('nsDialogs::Show') && count(/NSD_CreateCheckbox/) === 1, page.join(' | '));
  check('PK-nsis-delete-gated: nothing checks the box (no NSD_Check, no BM_SETCHECK, no NSD_SetState)', code.length > 0 && count(/\$\{NSD_Check\}|BM_SETCHECK|NSD_SetState/) === 0);
  const leave = block('Function un.EveCynoDataPageLeave', 'FunctionEnd') ?? [];
  const yes = leave.indexOf('StrCpy $EveCynoDeleteData "1"');
  check('PK-nsis-delete-gated: the choice is "1" only from the box\'s checked state on leaving the page; every other value is "0"',
    yes > 1 && leave[yes - 1] === '${If} $0 == ${BST_CHECKED}' && leave[yes - 2] === '${NSD_GetState} $EveCynoDataBox $0'
    && count(/^StrCpy \$EveCynoDeleteData "1"$/) === 1 && code.filter(l => /^StrCpy \$EveCynoDeleteData /.test(l)).every(l => /"[01]"$/.test(l))
    && (block('!macro customUnInit', '!macroend') ?? []).includes('StrCpy $EveCynoDeleteData "0"') && page[0] === 'StrCpy $EveCynoDeleteData "0"', leave.join(' | '));
  const del = block('Function un.EveCynoDeleteData', 'FunctionEnd') ?? [];
  const at = (s: string) => del.indexOf(s);
  const purge = del.findIndex(l => l.startsWith('nsExec::Exec ') && l.includes('cynod.exe" vault purge --service eve-cyno-desktop\''));
  const rmdirs = code.filter(l => /^RMDir\b/.test(l));
  check('PK-nsis-delete-gated: exactly the two folders go (recursively; cynod\'s ESI cache on its own as well) and their parent only when empty',
    JSON.stringify(rmdirs) === JSON.stringify(['RMDir /r "$R0\\eve-cyno-desktop\\cynod\\esi-cache"', 'RMDir /r "$R0\\eve-cyno-desktop\\electron"', 'RMDir /r "$R0\\eve-cyno-desktop\\cynod"', 'RMDir "$R0\\eve-cyno-desktop"'])
    && rmdirs.every(l => del.includes(l)) && count(/^(Delete|RMDir)\b/) === 4, JSON.stringify(rmdirs));
  // cynod's folder holds the vault index, the only list of the credentials left in Credential Manager. It goes only when the purge
  // exited 0; otherwise (a refused credential, a bad index, a timeout, no sidecar) it stays and one plain line tells the user.
  const rmCynod = at('RMDir /r "$R0\\eve-cyno-desktop\\cynod"');
  const popAt = del.findIndex((l, i) => i > purge && l === 'Pop $R1');
  const box2 = del.slice(rmCynod + 1, del.indexOf('${EndIf}', rmCynod));
  check('PK-nsis-delete-gated: a failed or missing purge keeps cynod\'s folder (the vault index) and says so in one line without a path or id',
    purge >= 0 && at('StrCpy $R1 "missing"') >= 0 && at('StrCpy $R1 "missing"') < at('${If} ${FileExists} "$INSTDIR\\resources\\cynod\\cynod.exe"') && popAt === purge + 1
    && del[rmCynod - 1] === '${If} $R1 == "0"' && !del.slice(popAt + 1, rmCynod).some(l => /^(StrCpy|Pop) \$R1\b/.test(l))
    && box2[0] === '${Else}' && box2.length === 2 && /^MessageBox MB_OK\|MB_ICONEXCLAMATION "[^"$\\/]+" \/SD IDOK$/.test(box2[1] ?? ''), box2.join(' | '));
  // The index itself may be what failed, so the box says only what is true (some sign-ins may still be in Credential
  // Manager) and promises no later try.
  check('PK-nsis-delete-gated: the failed-purge box says some sign-ins may still be in Windows Credential Manager and promises no retry',
    /may still be in Windows Credential Manager/.test(box2[1] ?? '') && !/try again|retry|later|reinstall/i.test(box2[1] ?? ''), box2[1] ?? '');
  // The ESI cache (answers to signed-in requests) goes even when the purge failed: the purge needs only
  // characters.json, so the cache is removed after the purge and outside the "$R1 == 0" branch, and the box names the folder that stays.
  const rmCache = at('RMDir /r "$R0\\eve-cyno-desktop\\cynod\\esi-cache"');
  check('PK-nsis-delete-gated: the ESI cache goes after the purge whatever its exit code, and the failed-purge box names the cynod folder with characters.json',
    rmCache > popAt && popAt > purge && rmCache < del.indexOf('${If} $R1 == "0"') && del.indexOf('${If} $R1 == "0"') === rmCynod - 1
    && /\bcynod folder\b/.test(box2[1] ?? '') && /characters\.json/.test(box2[1] ?? ''), `${purge} ${popAt} ${rmCache} ${rmCynod}`);
  const firstRm = del.findIndex(l => l.startsWith('RMDir'));
  check('PK-nsis-delete-gated: the base is the current user\'s AppData, checked non-empty and absolute before anything runs',
    at('SetShellVarContext current') >= 0 && at('StrCpy $R0 "$APPDATA"') > at('SetShellVarContext current') && at('${If} $R0 == ""') > at('StrCpy $R0 "$APPDATA"')
    && at('${OrIf} $R1 != ":"') > at('${If} $R0 == ""') && purge > at('${OrIf} $R1 != ":"') && count(/^StrCpy \$R0 /) === 1, del.join(' | '));
  check('PK-nsis-delete-gated: cynod.exe vault purge runs before the folders go', purge >= 0 && firstRm > purge, `${purge} ${firstRm}`);
  check('PK-nsis-delete-gated: the purge reads the app\'s own data dir (CYNOD_DATA_DIR) and has a time limit',
    del.some(l => l.includes('SetEnvironmentVariable') && l.includes('"CYNOD_DATA_DIR", "$R0\\eve-cyno-desktop\\cynod"')) && /\/TIMEOUT=\d+/.test(del[purge] ?? ''), String(del[purge]));
  // The installer build's folder guard (.onVerifyInstDir, PK-nsis) is not part of the uninstaller: its Abort only disables Next on the directory page.
  const vf = code.indexOf('Function .onVerifyInstDir'), vfe = code.indexOf('FunctionEnd', vf) + 1;
  const stops = (vf < 0 ? code : [...code.slice(0, vf), ...code.slice(vfe)]).filter(l => /^(Abort|Quit|SetErrorLevel)\b/.test(l));
  check('PK-nsis-delete-gated: nothing here aborts the uninstall (the page\'s own Abort skips the page only)', code.length > 0 && stops.every(l => l === 'Abort')
    && page.filter(l => l === 'Abort').length === stops.length && !del.some(l => /^(Abort|Quit|SetErrorLevel)\b/.test(l)), stops.join(','));
  const welcome = block('!macro customUnWelcomePage', '!macroend') ?? [];
  check('PK-nsis-delete-gated: the page sits after the welcome page and before the uninstall runs', welcome[0] === '!insertmacro MUI_UNPAGE_WELCOME'
    && welcome.includes('UninstPage custom un.EveCynoDataPage un.EveCynoDataPageLeave'), welcome.slice(0, 6).join(' | '));
}

// SV-semver: scripts/set-version.mjs takes a strict x.y.z only and writes host/package.json's version (and the lock's root version).
// It runs on a copy of the script and of host's package files in a temp tree, so the real files are never at stake.
{
  const repo = path.resolve(hostDir, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts')); fs.mkdirSync(path.join(tmp, 'host'));
    const src = path.join(repo, 'scripts/set-version.mjs');
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, 'scripts/set-version.mjs'));
    const pkg = fs.readFileSync(path.join(hostDir, 'package.json')), lock = fs.readFileSync(path.join(hostDir, 'package-lock.json'));
    const files = () => [fs.readFileSync(path.join(tmp, 'host/package.json')), fs.readFileSync(path.join(tmp, 'host/package-lock.json'))];
    const reset = () => { fs.writeFileSync(path.join(tmp, 'host/package.json'), pkg); fs.writeFileSync(path.join(tmp, 'host/package-lock.json'), lock); };
    const run = (...a: string[]) => cp.spawnSync(process.execPath, [path.join(tmp, 'scripts/set-version.mjs'), ...a], { encoding: 'utf8' });
    reset();
    const r12 = run('1.2');
    check('SV-semver: 1.2 exits 2 and changes nothing', r12.status === 2 && files()[0].equals(pkg) && files()[1].equals(lock), `${r12.status} ${r12.stderr}`);
    const bad = [[], ['1.2.3.4'], ['v1.2.3'], ['01.2.3'], ['1.02.3'], ['1.2.3-beta.1'], ['1.2.3+build'], [' 1.2.3'], ['1.2.3', 'extra'], ['99999999999999999999.0.0']];
    const wrong = bad.filter(a => { reset(); const r = run(...a); return r.status !== 2 || !files()[0].equals(pkg) || !files()[1].equals(lock); });
    check('SV-semver: every input but a plain x.y.z exits 2 and changes nothing', wrong.length === 0, JSON.stringify(wrong));
    reset();
    const ok = run('1.2.3');
    const [p2, l2] = files();
    const wantPkg = JSON.stringify({ ...JSON.parse(pkg.toString()), version: '1.2.3' }, null, 2) + '\n';
    const lj = JSON.parse(lock.toString()) as { version: string; packages: Record<string, { version?: string }> };
    lj.version = '1.2.3'; lj.packages[''].version = '1.2.3';
    check('SV-semver: 1.2.3 sets host/package.json and the lock\'s root version, and nothing else changes', ok.status === 0 && p2.toString() === wantPkg
      && l2.toString() === JSON.stringify(lj, null, 2) + '\n', `${ok.status} ${ok.stderr}`);
    check('SV-semver: its output names no absolute path (not the tree it ran in, not the home directory)', ![tmp, os.homedir(), hostDir].some(p => (ok.stdout + ok.stderr + r12.stdout + r12.stderr).includes(p)), ok.stdout + ok.stderr);
    check('SV-semver: the real host/package.json version is a plain x.y.z', /^\d+\.\d+\.\d+$/.test((JSON.parse(pkg.toString()) as { version: string }).version));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// SV-plugin-version: set-version.mjs also writes plugins/multiclient/plugin.json `version` (the bundled plugin follows the app),
// changing that value only (the file keeps its own layout). Setting the version a file already has changes no byte of it.
{
  const repo = path.resolve(hostDir, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svp-'));
  try {
    for (const d of ['scripts', 'host', 'plugins/multiclient', 'plugins/map', 'plugins/aichat', 'plugins/intel', 'plugins/miningledger', 'plugins/fitmanager', 'plugins/assets']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
    fs.copyFileSync(path.join(repo, 'scripts/set-version.mjs'), path.join(tmp, 'scripts/set-version.mjs'));
    const names = ['host/package.json', 'host/package-lock.json', 'plugins/multiclient/plugin.json', 'plugins/map/plugin.json', 'plugins/aichat/plugin.json', 'plugins/fitmanager/plugin.json', 'plugins/assets/plugin.json'];
    const mlFile = 'plugins/miningledger/plugin.json'; // its own version: set-version never touches it
    const mlOrig = fs.readFileSync(path.join(repo, mlFile));
    const intelFile = 'plugins/intel/plugin.json'; // its own version too (Marketplace releases)
    const intelOrig = fs.readFileSync(path.join(repo, intelFile));
    const orig = names.map(n => fs.readFileSync(path.join(repo, n)));
    const reset = () => { names.forEach((n, i) => fs.writeFileSync(path.join(tmp, n), orig[i])); fs.writeFileSync(path.join(tmp, mlFile), mlOrig); fs.writeFileSync(path.join(tmp, intelFile), intelOrig); };
    const now = () => names.map(n => fs.readFileSync(path.join(tmp, n)));
    const run = (...a: string[]) => cp.spawnSync(process.execPath, [path.join(tmp, 'scripts/set-version.mjs'), ...a], { encoding: 'utf8' });
    const cur = (JSON.parse(orig[0].toString()) as { version: string }).version;
    reset();
    const same = run(cur);
    check('SV-plugin-version: setting the current version exits 0 and changes no byte of the seven files and not the Mining Ledger or Intel plugin.json', same.status === 0 && now().every((b, i) => b.equals(orig[i])) && fs.readFileSync(path.join(tmp, mlFile)).equals(mlOrig) && fs.readFileSync(path.join(tmp, intelFile)).equals(intelOrig), `${same.status} ${same.stderr}`);
    reset();
    const ok = run('7.8.9');
    const want = orig[2].toString().replace(/^ {2}"version": "[^"]*",$/m, '  "version": "7.8.9",');
    check('SV-plugin-version: 7.8.9 writes that version into plugin.json and changes nothing else in it', ok.status === 0 && want !== orig[2].toString() && now()[2].toString() === want
      && (JSON.parse(now()[0].toString()) as { version: string }).version === '7.8.9', `${ok.status} ${ok.stderr}`);
    check('SV-plugin-version: the map plugin.json follows the same way (only its version line changes)',
      ok.status === 0 && now()[3].toString() === orig[3].toString().replace(/^ {2}"version": "[^"]*",$/m, '  "version": "7.8.9",') && now()[3].toString() !== orig[3].toString());
    check('SV-plugin-version: the AI chat plugin.json follows the same way (only its version line changes)',
      ok.status === 0 && now()[4].toString() === orig[4].toString().replace(/^ {2}"version": "[^"]*",$/m, '  "version": "7.8.9",') && now()[4].toString() !== orig[4].toString());
    check('SV-plugin-version-intel-own: 7.8.9 leaves plugins/intel/plugin.json unchanged (its version is its own)',
      ok.status === 0 && fs.readFileSync(path.join(tmp, intelFile)).equals(intelOrig), `${ok.status} ${ok.stderr}`);
    check('SV-plugin-version-ml-own: 7.8.9 leaves plugins/miningledger/plugin.json unchanged (its version is its own)',
      ok.status === 0 && fs.readFileSync(path.join(tmp, mlFile)).equals(mlOrig), `${ok.status} ${ok.stderr}`);
    check('SV-plugin-version: the Fit manager plugin.json follows the same way (only its version line changes)',
      ok.status === 0 && now()[5].toString() === orig[5].toString().replace(/^ {2}"version": "[^"]*",$/m, '  "version": "7.8.9",') && now()[5].toString() !== orig[5].toString());
    check('SV-plugin-version: the Assets plugin.json follows the same way (only its version line changes)',
      ok.status === 0 && now()[6].toString() === orig[6].toString().replace(/^ {2}"version": "[^"]*",$/m, '  "version": "7.8.9",') && now()[6].toString() !== orig[6].toString());
    // The Assets sync report's PLUGIN_VERSION constant follows the version too (one line; a file without exactly one such line is refused).
    const q20Rel = 'plugins/assets/src/sync/q20.ts';
    const q20Orig = fs.readFileSync(path.join(repo, q20Rel), 'utf8');
    fs.mkdirSync(path.join(tmp, 'plugins/assets/src/sync'), { recursive: true });
    fs.writeFileSync(path.join(tmp, q20Rel), q20Orig);
    reset();
    const q20Ok = run('7.8.9');
    check('SV-plugin-version: q20.ts PLUGIN_VERSION is set to 7.8.9 and nothing else in it changes',
      q20Ok.status === 0 && fs.readFileSync(path.join(tmp, q20Rel), 'utf8') === q20Orig.replace(/^(export const PLUGIN_VERSION = ')[^']*(')/m, '$17.8.9$2') && fs.readFileSync(path.join(tmp, q20Rel), 'utf8') !== q20Orig, `${q20Ok.status} ${q20Ok.stderr}`);
    reset();
    fs.writeFileSync(path.join(tmp, q20Rel), q20Orig.replace(/^export const PLUGIN_VERSION = .*$/m, ''));
    const q20Bad = run('7.8.9');
    check('SV-plugin-version: a q20.ts without the PLUGIN_VERSION line is refused (exit 1) and no file changes', q20Bad.status === 1 && now().every((b, i) => b.equals(orig[i])) && fs.readFileSync(path.join(tmp, q20Rel), 'utf8') === q20Orig.replace(/^export const PLUGIN_VERSION = .*$/m, '') && /no single PLUGIN_VERSION line/.test(q20Bad.stderr), `${q20Bad.status} ${q20Bad.stderr}`);
    fs.rmSync(path.join(tmp, 'plugins/assets/src'), { recursive: true, force: true });
    reset();
    run('7.8.9');
    const twice = run('7.8.9');
    check('SV-plugin-version: running it again with 7.8.9 changes nothing', twice.status === 0 && now()[2].toString() === want, `${twice.status}`);
    reset();
    const bad = run('7.8');
    check('SV-plugin-version: a bad version leaves plugin.json alone', bad.status === 2 && now()[2].equals(orig[2]));
    reset();
    fs.writeFileSync(path.join(tmp, 'plugins/multiclient/plugin.json'), orig[2].toString().replace(/^ {2}"version": [^\n]*\n/m, ''));
    const missing = run('7.8.9');
    check('SV-plugin-version: a plugin.json without a top-level version line is refused (exit 1) and no file changes',
      missing.status === 1 && now()[0].equals(orig[0]) && now()[1].equals(orig[1]), `${missing.status} ${missing.stderr}`);
    check('SV-plugin-version: its output names no absolute path', ![tmp, os.homedir(), hostDir].some(p => (same.stdout + same.stderr + ok.stdout + ok.stderr + missing.stdout + missing.stderr).includes(p)));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// PK-store-not-in-main (the engine runs only in the store process) and PK-store-spawn-env.
{
  const engineJs = path.join(dist, 'store', 'engine.gen.js'), procJs = path.join(dist, 'store-proc.js');
  const fromMain = reach([mainJs], false);
  check('PK-store-not-in-main control: dist/store-proc.js reaches dist/store/engine.gen.js', fs.existsSync(procJs) && reach([procJs], false).has(engineJs));
  check('PK-store-not-in-main: the require graph of dist/main.js does not reach the engine or the guard', fs.existsSync(procJs) && !fromMain.has(engineJs) && !fromMain.has(path.join(dist, 'store', 'guard.gen.js')));
  // node:sqlite is a builtin, so reach() (relative requires only) cannot see it: scan every file main reaches for the specifier.
  const sqliteIn = (set: Set<string>) => [...set].filter(f => fs.existsSync(f) && /\brequire\((["'])(?:node:)?sqlite\1\)/.test(fs.readFileSync(f, 'utf8'))).map(rel);
  check('PK-store-not-in-main control: the store process reaches a file that names node:sqlite', sqliteIn(reach([procJs], false)).length > 0);
  check('PK-store-not-in-main: no file reached from dist/main.js names node:sqlite', sqliteIn(fromMain).length === 0, sqliteIn(fromMain).join());
  const plugins = fs.readFileSync(path.join(hostDir, 'src', 'plugins.ts'), 'utf8');
  const storeFork = /utilityProcess\.fork\(path\.join\(__dirname, 'store-proc\.js'\), \[\], \{[\s\S]*?\n  \}\);/.exec(plugins)?.[0] ?? '';
  check('PK-store-spawn-env: the one store fork passes env: storeProcEnv(), a cwd and a V8 heap cap, and never main\'s env', /\benv: storeProcEnv\(\)/.test(storeFork) && /\bcwd\b/.test(storeFork) && /--max-old-space-size=256/.test(storeFork) && !/process\.env/.test(storeFork));
  check('PK-store-spawn-env: spawnStoreProc passes storeProcEnv() and a cwd', /spawnStoreProc/.test(plugins) && /storeProcEnv\(\)/.test(plugins) && /serviceName: `EVE-Cyno database/.test(plugins));
}

suite.end();
process.exit();
