// The dev and the release builds. Runs scripts/build.mjs into a temp folder (--out) so the build/ the other suites run from stays untouched.
// The shipped build is the default one (no flag) and --release (the same files plus the archive); --dev is never shipped.
//   release: no engine/fake.js, engine/faketypes.js, store/idb.js; buildflags { standin: false, fakeEngine: false }; no backupReminderDays; every file at most 1 MiB;
//            no file statically imports a missing file; the app starts with no engine namespace (no engine) and no store (library not opened).
//   dev:     the three files, both flags true, backupReminderDays in the manifest; the app starts on the stand-in (stand-in status line) over the fake engine.
// Platform file limits found: a plugin file is bounded by the host's validator and serve budgets (1 MiB validator default, 16 MiB per served file) and an archive by
// ZIP_LIMITS (2000 entries, 64 MiB unpacked, ratio 100); the json/txt/csv/md/xml/yaml/yml/log list is the files API allowlist for the user's save/open dialogs, not a
// rule for plugin files (aichat and map ship .html, .js and .css). This test applies the strictest of these: 1 MiB per file, 2000 entries.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { createFakeHostStore } from './fakehoststore.js';
import { t } from '../src/logic/strings.js';
import { buildflags } from '../src/buildflags.js';
import { el, type image } from '../src/pages/dom.js';
import { makeDom } from './fakedom.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');   // build/test/ -> the plugin root
const ID = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id as string;
const VERSION = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).version as string;
const EXCLUDED = ['engine/fake.js', 'engine/faketypes.js', 'store/idb.js'];
const MiB = 1024 * 1024;

interface Built { out: string; dist: string; files: string[]; manifest: Record<string, any>; flags: string }
const tmp = mkdtempSync(join(tmpdir(), 'fm-build-'));
writeFileSync(join(tmp, 'package.json'), '{"type":"module"}\n');           // so Node loads the built .js files as modules

function build(name: string, args: string[]): Built {
  const out = join(tmp, name);
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'build.mjs'), '--out', out, ...args], { encoding: 'utf8', timeout: 240_000 });
  assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
  const dist = join(out, 'dist', ID);
  return { out, dist, files: list(dist), manifest: JSON.parse(readFileSync(join(dist, 'plugin.json'), 'utf8')), flags: readFileSync(join(dist, 'buildflags.js'), 'utf8') };
}
function list(dir: string, pre = ''): string[] {
  return readdirSync(dir).flatMap((e) => (statSync(join(dir, e)).isDirectory() ? list(join(dir, e), `${pre}${e}/`) : [`${pre}${e}`])).sort();
}
/** The files an archive holds (stored entries, central directory), by name. */
function zipNames(buf: Buffer): Array<{ name: string; size: number }> {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, 'end of central directory');
  const count = buf.readUInt16LE(end + 10); let p = buf.readUInt32LE(end + 16);
  const out: Array<{ name: string; size: number }> = [];
  for (let i = 0; i < count; i++) {
    const n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), c = buf.readUInt16LE(p + 32);
    out.push({ name: buf.toString('utf8', p + 46, p + 46 + n), size: buf.readUInt32LE(p + 24) });
    p += 46 + n + x + c;
  }
  return out;
}
/** Static `import ... from './x.js'` and `export ... from './x.js'` targets of one built file (a dynamic import(...) is not matched). */
function staticImports(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  return [...src.matchAll(/^\s*(?:import|export)\s[^'"\n]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => (m[1] ?? m[2])!);
}
function staticImportProblems(b: Built): string[] {
  const problems: string[] = [];
  for (const f of b.files.filter((x) => x.endsWith('.js'))) {
    for (const spec of staticImports(join(b.dist, f))) {
      if (!spec.startsWith('.')) { problems.push(`${f} imports ${spec}`); continue; }
      const target = relative(b.dist, resolve(dirname(join(b.dist, f)), spec)).split('\\').join('/');
      if (!b.files.includes(target)) problems.push(`${f} imports the missing ${target}`);
    }
  }
  return problems;
}

let rel: Built, dflt: Built, dev: Built;
before(() => {
  rel = build('release', ['--release']);
  dflt = build('default', []);
  dev = build('dev', ['--dev']);
}, { timeout: 600_000 });
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('release build (--release) and the default build', () => {
  test('no fake engine, fake types or stand-in store in the shipped folder', () => {
    for (const b of [rel, dflt]) for (const f of EXCLUDED) assert.equal(b.files.includes(f), false, f);
  });
  test('the default build and --release hold the same files in the folder; the page, styles and logic are there', () => {
    assert.deepEqual(dflt.files, rel.files);
    for (const f of ['plugin.json', 'main.html', 'main.css', 'buildflags.js', 'host.js', 'app/app.js', 'store/select.js', 'engine/client.js', 'pages/main.js']) assert.ok(rel.files.includes(f), f);
  });
  test('the host database backend is in the shipped folder; the store service package and its fake are not (they are test tools)', () => {
    for (const b of [rel, dflt, dev]) {
      for (const f of ['store/hoststore.js', 'store/schema.js']) assert.ok(b.files.includes(f), f);
      assert.equal(b.files.some((f) => f.includes('store-core')), false);
    }
    assert.ok(rel.manifest.permissions.database.quotaMB >= 1, 'the manifest asks for a database');
  });
  test('no shipped file reaches for node:sqlite or the store service package', () => {
    for (const f of rel.files.filter((x) => x.endsWith('.js'))) assert.doesNotMatch(readFileSync(join(rel.dist, f), 'utf8'), /node:sqlite|store-core/, f);
  });
  test('buildflags are both false', () => {
    for (const b of [rel, dflt]) assert.match(b.flags, /standin:\s*false/), assert.match(b.flags, /fakeEngine:\s*false/), assert.doesNotMatch(b.flags, /true/);
  });
  test('the manifest is the repo manifest: no backupReminderDays, the four release settings', () => {
    for (const b of [rel, dflt]) {
      assert.deepEqual(b.manifest, JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')));
      assert.deepEqual(Object.keys(b.manifest.contributes.settings.properties), ['communitySearch', 'autoRefreshEsi', 'defaultSkills', 'showPrices']);
    }
  });
  test('no built file imports (statically) a file the folder does not hold', () => assert.deepEqual(staticImportProblems(rel), []));
  test('no built file names an excluded file outside a guarded dynamic import', () => {
    for (const f of rel.files.filter((x) => x.endsWith('.js'))) {
      const src = readFileSync(join(rel.dist, f), 'utf8');
      for (const ex of EXCLUDED) {
        const base = ex.split('/')[1]!;
        for (const m of src.matchAll(new RegExp(`from\\s*['"][^'"]*${base.replace('.', '\\.')}['"]`, 'g'))) assert.fail(`${f}: static ${m[0]}`);
      }
    }
  });
  test('every file is at most 1 MiB and the archive stays under the entry cap', () => {
    for (const f of rel.files) assert.ok(statSync(join(rel.dist, f)).size <= MiB, f);
    assert.ok(rel.files.length <= 2000);
  });
  test('only the release build writes the archive; it holds exactly the folder, plugin.json at the root, within the platform limits', () => {
    const zip = join(rel.out, 'dist', `${ID}-${VERSION}.zip`);
    assert.equal(existsSync(join(dflt.out, 'dist', `${ID}-${VERSION}.zip`)), false);
    assert.equal(existsSync(join(dev.out, 'dist', `${ID}-${VERSION}.zip`)), false);
    const buf = readFileSync(zip);
    const entries = zipNames(buf);
    assert.deepEqual(entries.map((e) => e.name), rel.files);
    assert.equal(entries.some((e) => EXCLUDED.includes(e.name)), false);
    assert.ok(entries.some((e) => e.name === 'plugin.json'));
    for (const e of entries) assert.ok(e.size <= MiB, e.name);
    assert.ok(buf.length <= 64 * MiB);
    // Stored entries: the archive is about the unpacked size plus headers (up to 160 bytes an entry: the 418 hull files have long names), and a size regression shows here.
    const unpacked = rel.files.reduce((n, f) => n + statSync(join(rel.dist, f)).size, 0);
    assert.ok(buf.length >= unpacked && buf.length < unpacked + 160 * rel.files.length + 1024, `${buf.length} vs ${unpacked}`);
  });
  test('the archive is deterministic: a second archive of the same folder has the same bytes', () => {
    const second = join(tmp, 'again'); mkdirSync(second, { recursive: true });
    const r = spawnSync(process.execPath, [join(root, 'scripts', 'archive.mjs'), '--src', rel.dist, '--out', second], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readFileSync(join(second, `${ID}-${VERSION}.zip`)), readFileSync(join(rel.out, 'dist', `${ID}-${VERSION}.zip`)));
  });
  test('--release --dev is refused', () => {
    const r = spawnSync(process.execPath, [join(root, 'scripts', 'build.mjs'), '--out', join(tmp, 'refused'), '--release', '--dev'], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.equal(existsSync(join(tmp, 'refused')), false);
  });
});

describe('dev build (--dev)', () => {
  test('has the fake engine, the fake types and the stand-in store on top of the release files', () => {
    for (const f of EXCLUDED) assert.ok(dev.files.includes(f), f);
    assert.deepEqual(dev.files.filter((f) => !EXCLUDED.includes(f)), rel.files);
  });
  test('buildflags are both true; backupReminderDays is merged into the manifest (integer 0-90, days, default 14)', () => {
    assert.match(dev.flags, /standin:\s*true/); assert.match(dev.flags, /fakeEngine:\s*true/);
    const p = dev.manifest.contributes.settings.properties;
    assert.deepEqual(Object.keys(p), ['communitySearch', 'autoRefreshEsi', 'defaultSkills', 'showPrices', 'backupReminderDays']);
    assert.deepEqual([p.backupReminderDays.type, p.backupReminderDays.minimum, p.backupReminderDays.maximum, p.backupReminderDays['x-unit'], p.backupReminderDays.default], ['integer', 0, 90, 'days', 14]);
  });
  test('no built file imports (statically) a missing file', () => assert.deepEqual(staticImportProblems(dev), []));
  test('the repo manifest and the build/ folder of the other suites stay clean', () => {
    assert.equal(JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).contributes.settings.properties.backupReminderDays, undefined);
    assert.match(readFileSync(join(root, 'build', 'src', 'buildflags.js'), 'utf8'), /standin:\s*false/);
  });
});

/** Starts the built app as the page does (bootApp) over a stubbed host with no engine namespace. */
async function boot(b: Built, extra: Record<string, unknown> = {}) {
  const g = globalThis as Record<string, unknown>;
  const settings = { get: async () => ({}), onChanged: () => () => undefined };
  g.eveCyno = { settings, ...extra };
  installIdbGlobals(); g.indexedDB = fakeIdb().factory;
  const m = await import(pathToFileURL(join(b.dist, 'app', 'app.js')).href) as { bootApp(): Promise<{ start(): Promise<void>; settled(): Promise<void>; state(): any; engine(): { state(): string }; stop(): void }> };
  const app = await m.bootApp();
  await app.start(); await app.settled();
  return app;
}
describe('the built app', () => {
  test('release: a host with the db namespace opens the host store (no stand-in file, flags off); the library is empty, not LB-20', async () => {
    const h = createFakeHostStore();
    const app = await boot(rel, { db: h.db });
    try {
      assert.equal(app.state().backend, 'host');
      assert.equal(app.state().library.kind, 'empty');
    } finally { app.stop(); }
  });
  test('release: a db namespace that cannot be opened gives LB-20 and does not fall back to a stand-in', async () => {
    const h = createFakeHostStore(); h.failNextOpen();
    const app = await boot(rel, { db: h.db });
    try { assert.deepEqual(app.state().library, { kind: 'failed', text: t('fm.lb.20') }); assert.equal(app.state().backend, null); } finally { app.stop(); }
  });
  test('release: no engine namespace gives the engine state absent (ED-5) and no store gives LB-20, with no fake file around', async () => {
    const app = await boot(rel);
    try {
      assert.equal(app.engine().state(), 'absent');
      assert.equal(app.state().backend, null);
      assert.deepEqual(app.state().library, { kind: 'failed', text: t('fm.lb.20') });
    } finally { app.stop(); }
  });
  test('dev: the stand-in store opens (ST-3 shows) and the fake engine answers', async () => {
    const app = await boot(dev);
    try {
      assert.equal(app.state().backend, 'standin');
      assert.notEqual(app.state().library.kind, 'failed');
      assert.notEqual(app.engine().state(), 'absent');
    } finally { app.stop(); }
  });
});

// The design-board check of dom.ts: strict in the build the tests run (build/), lenient in the shipped one.
describe('an undrawn class, attribute, tag or state', () => {
  type Dom = { el: typeof el };
  const load = async (b: Built): Promise<Dom> => await import(pathToFileURL(join(b.dist, 'pages', 'dom.js')).href) as Dom;
  const draw = (m: Dom, doc: Document): HTMLElement =>
    m.el(doc, 'div', { cls: 'undrawn', attrs: { 'data-state': 'paused', 'data-new': '1' }, style: { '--new': '1' } }, m.el(doc, 'details' as 'div', { text: 'x' }));

  test('throws in the test build and stays strict in the dev build', async () => {
    assert.equal(buildflags.strictBoards, true);
    assert.throws(() => draw({ el }, makeDom().doc as unknown as Document), /is not on the boards|not a board class/);
    const d = await load(dev);
    assert.throws(() => draw(d, makeDom().doc as unknown as Document), /is not on the boards|not a board class/);
  });
  test('shipped build: drawn, and each name logged once', async (ctx) => {
    const m = await load(rel);
    const warn = ctx.mock.method(console, 'warn', () => undefined);
    const doc = makeDom().doc as unknown as Document;
    draw(m, doc);
    const e = draw(m, doc);
    assert.equal(e.textContent, 'x');
    assert.equal(e.getAttribute('data-state'), 'paused');
    assert.ok(e.classList.contains('undrawn'));
    assert.deepEqual(warn.mock.calls.map((c) => c.arguments[0]), [
      'fitmanager: dom: tag "details" is not on the boards',
      'fitmanager: dom: class "undrawn" is not a board class name',
      'fitmanager: dom: data-state value "paused" is not allowed',
      'fitmanager: dom: attribute "data-new" is not on the boards',
      'fitmanager: dom: style property "--new" is not on the boards',
    ]);
  });
  test('shipped build: the safety rules still throw', async () => {
    const m = await load(rel) as Dom & { image: typeof image };
    const doc = makeDom().doc as unknown as Document;
    assert.throws(() => m.image(doc, { cls: 'fm-x', src: 'https://example.com/a.png' }), /image source/);
    for (const tag of ['script', 'iframe', 'img', 'SCRIPT', 'IFRAME', 'Img']) assert.throws(() => m.el(doc, tag as 'div'), /tag/, tag);
    for (const name of ['onclick', 'style', 'href', 'src', 'srcdoc', 'ONCLICK', 'HREF', 'Src', 'STYLE', 'SrcDoc']) assert.throws(() => m.el(doc, 'div', { attrs: { [name]: 'x' } }), /attribute/, name);
    assert.throws(() => m.el(doc, 'div', { attrs: { id: 'x1' } }), /id/);
    assert.throws(() => m.el(doc, 'div', { style: { 'background-image': 'url(x)' } }), /style/);
    assert.throws(() => m.el(doc, 'div', { style: { '--new': 'url(x)' } }), /style/);
  });
});
