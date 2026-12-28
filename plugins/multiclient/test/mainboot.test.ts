// The main page's boot (pages/main.ts) against the real static page (static/main.html, parsed into the fake DOM) and the real build (build/src):
// a module file that is missing never leaves the page blank (Windows Defender removed app/hostgroups.js of 0.4.0 on 2026-12-10, and the pane stayed white).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as main from '../src/pages/main.js';
import { boot, walkImports, OVERLAY_ENTRIES, PARTS_MISSING_TITLE, START_FAILED, type BootDeps, type BootDoc, type BootFetch } from '../src/pages/main.js';
import type { Started } from '../src/pages/start.js';
import { FEl, parseHtml } from './fakedom.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
mock.method(console, 'warn', () => undefined);

const here = dirname(fileURLToPath(import.meta.url)); // build/test
const built = join(here, '..', 'src'); // build/src: the compiled sources, as they ship
const plugin = join(here, '..', '..'); // plugins/multiclient
const STATIC = readFileSync(join(plugin, 'static', 'main.html'), 'utf8');
const EVE = { windows: {}, overlays: {} };

/** The body of static/main.html as a fake DOM. */
function page(): { doc: BootDoc; pane: FEl; root: FEl; text: (t: string) => string } {
  const body = new FEl('body');
  parseHtml(STATIC.slice(STATIC.indexOf('<body>') + '<body>'.length, STATIC.indexOf('</body>')), body);
  const pane = body.querySelector('[data-t="boot"]'), root = body.querySelector('[id="mc-root"]');
  assert.ok(pane !== null && root !== null, 'main.html has the boot pane and #mc-root');
  const doc: BootDoc = { querySelector: (s) => body.querySelector(s) as Any, getElementById: (id) => body.querySelector(`[id="${id}"]`) as Any };
  return { doc, pane, root, text: (t) => pane.querySelector(`[data-t="${t}"]`)?.textContent ?? '' };
}
const diskFetch: BootFetch = async (url) => {
  try { const t = readFileSync(fileURLToPath(url), 'utf8'); return { ok: true, text: async () => t }; } catch { return { ok: false, text: async () => '' }; }
};
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const rel = (p: string): string => relative(built, p).split(sep).join('/');
/** A fresh copy of build/src with `drop` removed; its pages/main.js URL is the boot's base. */
function copyWithout(drop: string | null): { dir: string; base: string; load: BootDeps['load'] } {
  const dir = mkdtempSync(join(tmpdir(), 'mc-boot-'));
  cpSync(built, dir, { recursive: true });
  if (drop !== null) rmSync(join(dir, ...drop.split('/')));
  return { dir, base: pathToFileURL(join(dir, 'pages', 'main.js')).href, load: () => import(pathToFileURL(join(dir, 'pages', 'start.js')).href) };
}
const deps = (doc: BootDoc, o: Partial<BootDeps> = {}): BootDeps => ({ eve: EVE, doc, base: pathToFileURL(join(built, 'pages', 'main.js')).href, load: () => { throw new Error('not here'); }, fetch: diskFetch, ...o });
const shown = (pane: FEl): boolean => pane.getAttribute('data-state') === 'failed' && pane.getAttribute('hidden') === null;

test('main.ts has no static value import, and its build loads no other module file before boot runs', async () => {
  const src = readFileSync(join(plugin, 'src', 'pages', 'main.ts'), 'utf8');
  for (const line of src.split('\n').filter((l) => /^\s*(import|export)\b[^(]*\bfrom\b/.test(l) || /^\s*import\s*['"]/.test(l))) assert.match(line, /^import type /, line);
  const js = pathToFileURL(join(built, 'pages', 'main.js')).href;
  assert.deepEqual(await walkImports(js, pathToFileURL(built + sep).href, diskFetch), { files: ['pages/main.js'], missing: [] });
});

test('the static page: the pane sits before #mc-root, says what to do without any script, and shows by itself only when main.js never ran', () => {
  const at = STATIC.indexOf('data-t="boot"'), root = STATIC.indexOf('<div id="mc-root"');
  assert.ok(at > 0 && root > at, 'pane before #mc-root');
  const { pane, text } = page();
  assert.equal(pane.getAttribute('data-state'), null, 'no state in the markup: the CSS reveal runs until main.js sets one');
  assert.equal(pane.getAttribute('class'), 'mc-root mc-boot');
  assert.equal(text('boot-title'), 'Multi-client could not start');
  assert.match(text('boot-cause'), /missing or damaged.*antivirus/);
  assert.match(text('boot-help'), /^Reinstall EVE-Cyno.*settings and layouts are kept.*allow the file in the antivirus/);
  assert.notEqual(pane.querySelector('[data-t="boot-detail"]')?.getAttribute('hidden'), null, 'the detail line waits for the boot');
  for (const rule of ['.mc-root.mc-boot{min-height:0;padding-top:var(--mc-pad);visibility:hidden;animation:mc-boot-show 0s 5s forwards}', '.mc-boot[data-state]{animation:none}',
    '.mc-boot[data-state="failed"]{visibility:visible}', '.mc-boot[hidden]{display:none}', '@keyframes mc-boot-show{to{visibility:visible}}']) assert.ok(STATIC.includes(rule), rule);
});

test('OVERLAY_ENTRIES are the scripts of the two overlay pages', () => {
  const scripts = ['overlay.html', 'badge.html'].flatMap((f) => [...readFileSync(join(plugin, 'static', f), 'utf8').matchAll(/<script type="module" src="([^"]+)"><\/script>/g)].map((m) => m[1]));
  assert.deepEqual(scripts, [...OVERLAY_ENTRIES]);
});

// HostGroups moved into app/app.ts after 0.4.0 (the removed file is gone from the build); the same removal now hits app/app.js.
test('regression: the HostGroups file removed (app/hostgroups.js by Defender in 0.4.0, now app/app.js): the real import fails and the pane names the file', async () => {
  assert.ok(!existsSync(join(built, 'app', 'hostgroups.js')), 'HostGroups lives in app/app.js');
  const c = copyWithout('app/app.js');
  try {
    const { doc, pane, root, text } = page();
    await boot(deps(doc, { base: c.base, load: c.load }));
    assert.ok(shown(pane), 'the pane shows');
    assert.equal(text('boot-detail'), 'Missing: app/app.js');
    assert.match(text('boot-cause'), /antivirus/, 'the static cause stays');
    assert.equal(root.children.length, 0);
    assert.equal(main.app, null);
    assert.equal(main.view, null);
  } finally { rmSync(c.dir, { recursive: true, force: true }); }
});

test('every module file: removed, the import of start.js fails exactly when the walk lists it, and the pane then names it', async () => {
  const { files, missing } = await walkImports(pathToFileURL(join(built, 'pages', 'start.js')).href, pathToFileURL(built + sep).href, diskFetch);
  assert.deepEqual(missing, []);
  for (const f of ['pages/start.js', 'app/app.js', 'pages/settings-view.js', 'logic/linked.js', 'vendor/gamelog-state/index.js']) assert.ok(files.includes(f), f);
  const all = walk(built).filter((p) => p.endsWith('.js')).map(rel);
  for (const f of files) assert.ok(all.includes(f), `${f} exists`);
  for (const f of all) {
    const c = copyWithout(f);
    try {
      const failed = await c.load().then(() => false, () => true);
      assert.equal(failed, files.includes(f), `${f}: ${files.includes(f) ? 'in the graph, the import must fail' : 'not in the graph, the import must load'}`);
      if (!failed) continue;
      const { doc, pane, text } = page();
      await boot(deps(doc, { base: c.base, load: c.load }));
      assert.ok(shown(pane), f);
      assert.equal(text('boot-detail'), `Missing: ${f}`);
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  }
});

test('a file of the thumbnail or badge pages removed: the main page runs, and the pane names the file above the view', async () => {
  const root = pathToFileURL(built + sep).href;
  const inMain = new Set((await walkImports(root + 'pages/start.js', root, diskFetch)).files);
  const parts = new Set<string>();
  for (const e of OVERLAY_ENTRIES) for (const f of (await walkImports(root + e, root, diskFetch)).files) if (!inMain.has(f)) parts.add(f);
  for (const f of ['pages/overlay.js', 'pages/badge.js', 'logic/input.js', 'logic/badges.js', 'host.js']) assert.ok(parts.has(f), f);
  for (const f of parts) {
    const c = copyWithout(f);
    try {
      const { doc, pane, text } = page();
      await boot(deps(doc, { base: c.base, load: async () => ({ start: () => ({ app: {} as Started['app'], view: null, started: Promise.resolve() }) }) }));
      assert.ok(shown(pane), f);
      assert.equal(text('boot-title'), PARTS_MISSING_TITLE);
      assert.match(text('boot-cause'), /antivirus/);
      assert.equal(text('boot-detail'), `Missing: ${f}`);
    } finally { rmSync(c.dir, { recursive: true, force: true }); }
  }
});

test('a start that throws shows the pane with the start text and the error; nothing is kept', async () => {
  const { doc, pane, text } = page();
  const before = main.app; // module state: an earlier test may have set it
  await boot(deps(doc, { load: async () => ({ start: () => { throw new TypeError('boom'); } }) }));
  assert.ok(shown(pane));
  assert.equal(text('boot-title'), START_FAILED.title);
  assert.equal(text('boot-cause'), START_FAILED.cause);
  assert.equal(text('boot-help'), START_FAILED.help);
  assert.equal(text('boot-detail'), 'Error: TypeError: boom');
  assert.equal(main.app, before);
});

test('without the windows or overlays namespace nothing loads and the pane stays hidden, as before', async () => {
  for (const eve of [undefined, {}, { windows: {} }, { overlays: {} }]) {
    const { doc, pane } = page();
    let loads = 0;
    await boot(deps(doc, { eve, load: async () => { loads++; throw new Error('x'); } }));
    assert.equal(loads, 0);
    assert.notEqual(pane.getAttribute('hidden'), null);
    assert.notEqual(pane.getAttribute('data-state'), null, 'the reveal is stopped');
  }
});

test('the pane takes the theme when it can, and shows without it when the theme fails', async () => {
  const set = new Map<string, string>();
  const ok = page();
  await boot(deps(ok.doc, { eve: { ...EVE, theme: { get: async () => ({}) } }, load: async () => { throw new Error('x'); }, loadTheme: async () => ({ themeVars: () => ({ '--mc-bg': '#000' }) }), setVar: (k, v) => { set.set(k, v); } }));
  assert.ok(shown(ok.pane));
  assert.equal(set.get('--mc-bg'), '#000');
  const bad = page();
  await boot(deps(bad.doc, { eve: { ...EVE, theme: { get: async () => { throw new Error('no theme'); } } }, load: async () => { throw new Error('x'); }, loadTheme: async () => ({ themeVars: () => ({}) }), setVar: () => undefined }));
  assert.ok(shown(bad.pane));
});

test('more than ten missing files: ten are named, the rest counted', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `./m${i}.js`);
  const get: BootFetch = async (url) => (url.endsWith('/pages/start.js') ? { ok: true, text: async () => names.map((n) => `import { x } from '${n}';`).join('\n') } : { ok: false, text: async () => '' });
  const { doc, text } = page();
  await boot(deps(doc, { base: 'eve-plugin://dev.evecyno.multiclient/pages/main.js', fetch: get, load: async () => { throw new Error('x'); } }));
  assert.equal(text('boot-detail'), `Missing: ${names.slice(0, 10).map((n) => `pages/${n.slice(2)}`).join(', ')} and 2 more`);
});

test('a start that rejects later shows the pane above the view, which stays', async () => {
  const fake = { tag: 'app' } as unknown as Started['app'];
  const { doc, pane, root, text } = page();
  let rootSeen: unknown = null;
  let fail: (e: unknown) => void = () => undefined;
  const run = boot(deps(doc, { load: async () => ({ start: (_e: unknown, r: unknown) => { rootSeen = r; return { app: fake, view: null, started: new Promise<void>((_ok, no) => { fail = no; }) }; } }) }));
  await new Promise((r) => setImmediate(r));
  assert.equal(rootSeen, root, 'start gets #mc-root');
  assert.equal(main.app, fake);
  assert.equal(pane.getAttribute('data-state'), 'ok');
  assert.notEqual(pane.getAttribute('hidden'), null);
  fail(Object.assign(new Error('x'), { code: 'unavailable' }));
  await run;
  assert.ok(shown(pane));
  assert.equal(text('boot-detail'), 'Error: unavailable');
  assert.equal(text('boot-title'), START_FAILED.title);
  assert.equal(text('boot-cause'), START_FAILED.cause);
  assert.equal(main.app, fake, 'the brain is kept');
});

test('files of the overlay pages missing and a start that rejects: the start error is what the pane shows last', async () => {
  const c = copyWithout('pages/overlay.js');
  try {
    const { doc, pane, text } = page();
    await boot(deps(doc, { base: c.base, load: async () => ({ start: () => ({ app: {} as Started['app'], view: null, started: Promise.reject(Object.assign(new Error('x'), { code: 'not_permitted' })) }) }) }));
    assert.ok(shown(pane));
    assert.equal(text('boot-title'), START_FAILED.title);
    assert.equal(text('boot-detail'), 'Error: not_permitted');
  } finally { rmSync(c.dir, { recursive: true, force: true }); }
});

test('a start that succeeds with every file in place keeps the pane hidden; only the overlay pages\' files are read', async () => {
  const fake = { tag: 'app2' } as unknown as Started['app'];
  const { doc, pane } = page();
  const read: string[] = [];
  const root = pathToFileURL(built + sep).href;
  await boot(deps(doc, { fetch: (u) => { read.push(u.slice(root.length)); return diskFetch(u); }, load: async () => ({ start: () => ({ app: fake, view: null, started: Promise.resolve() }) }) }));
  assert.equal(pane.getAttribute('data-state'), 'ok');
  assert.notEqual(pane.getAttribute('hidden'), null);
  assert.ok(read.includes('pages/overlay.js') && read.includes('pages/badge.js') && !read.includes('pages/start.js'), read.join(' '));
  assert.equal(main.app, fake);
});

// The host shows its own notice for a missing load-critical file unless this plugin sets an alert on its Home tile within 5 s.
type Summary = { title?: string; lines?: string[]; severity?: string };
const CAUSE = 'A file of the plugin is missing or damaged. An antivirus program may have removed it by mistake.';
function tileEve(mode: 'ok' | 'throws' | 'rejects' = 'ok'): { eve: unknown; calls: Summary[]; log: string[] } {
  const calls: Summary[] = [], log: string[] = [];
  const setSummary = (s: Summary): Promise<void> => {
    calls.push(s); log.push(s.severity === 'alert' ? 'alert' : 'clear');
    if (mode === 'throws') throw new Error('tile broke');
    return mode === 'rejects' ? Promise.reject(new Error('tile rejected')) : Promise.resolve();
  };
  return { eve: { ...EVE, tile: { setSummary } }, calls, log };
}
const alertsOf = (calls: Summary[]): Summary[] => calls.filter((c) => c.severity === 'alert');
const okStart: BootDeps['load'] = async () => ({ start: () => ({ app: {} as Started['app'], view: null, started: Promise.resolve() }) });

test('T7b: a failed load sends one alert (boot title, the static cause) before the walk fetches anything', async () => {
  const t = tileEve();
  const { doc, pane } = page();
  await boot(deps(doc, { eve: t.eve, load: async () => { throw new Error('x'); }, fetch: (u) => { t.log.push('fetch'); return diskFetch(u); } }));
  assert.ok(shown(pane));
  assert.deepEqual(t.calls, [{ title: START_FAILED.title, lines: [CAUSE], severity: 'alert' }]);
  assert.equal(t.log[0], 'alert', t.log.join(' '));
});

test('T7b: a parts gap sends the alert with PARTS_MISSING_TITLE and the Missing line, and no clear', async () => {
  const c = copyWithout('pages/overlay.js');
  try {
    const t = tileEve();
    const { doc } = page();
    await boot(deps(doc, { eve: t.eve, base: c.base, load: okStart }));
    assert.deepEqual(t.calls, [{ title: PARTS_MISSING_TITLE, lines: ['Missing: pages/overlay.js'], severity: 'alert' }]);
  } finally { rmSync(c.dir, { recursive: true, force: true }); }
});

test('T7b: a start that throws sends the alert with the start title and the error code', async () => {
  const t = tileEve();
  const { doc } = page();
  await boot(deps(doc, { eve: t.eve, load: async () => ({ start: () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); } }) }));
  assert.deepEqual(t.calls, [{ title: START_FAILED.title, lines: ['Error: unavailable'], severity: 'alert' }]);
});

test('T7b: a start that rejects later clears first and alerts after it', async () => {
  const t = tileEve();
  const { doc } = page();
  await boot(deps(doc, { eve: t.eve, load: async () => ({ start: () => ({ app: {} as Started['app'], view: null, started: Promise.reject(Object.assign(new Error('x'), { code: 'not_permitted' })) }) }) }));
  assert.deepEqual(t.log, ['clear', 'alert']);
  assert.deepEqual(t.calls[0], {});
  assert.deepEqual(t.calls[1], { title: START_FAILED.title, lines: ['Error: not_permitted'], severity: 'alert' });
});

test('T7b: without the boot pane the alert is still sent', async () => {
  const t = tileEve();
  const doc: BootDoc = { querySelector: () => null, getElementById: () => null };
  await boot(deps(doc, { eve: t.eve, load: async () => { throw new Error('x'); } }));
  assert.equal(alertsOf(t.calls).length, 1);
});

test('T7b: no tile namespace, a throwing setSummary and a rejecting setSummary leave the pane as before', async () => {
  const unhandled: unknown[] = [];
  const on = (r: unknown): void => { unhandled.push(r); };
  process.on('unhandledRejection', on);
  try {
    for (const eve of [EVE, tileEve('throws').eve, tileEve('rejects').eve]) {
      const { doc, pane, text } = page();
      await boot(deps(doc, { eve, load: async () => ({ start: () => { throw new TypeError('boom'); } }) }));
      assert.ok(shown(pane));
      assert.equal(text('boot-detail'), 'Error: TypeError: boom');
    }
    const bad = tileEve('rejects'), ok = page();
    await boot(deps(ok.doc, { eve: bad.eve, load: okStart }));
    assert.equal(ok.pane.getAttribute('data-state'), 'ok');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(unhandled, []);
  } finally { process.off('unhandledRejection', on); }
});

test('T7b: a clean boot with every file in place sends exactly one empty setSummary and no alert', async () => {
  const t = tileEve();
  const { doc } = page();
  await boot(deps(doc, { eve: t.eve, load: okStart }));
  assert.deepEqual(t.calls, [{}]);
});

test('T7b: without the windows or overlays namespace there is no setSummary call at all', async () => {
  const t = tileEve();
  for (const eve of [{ tile: (t.eve as { tile: unknown }).tile }, { windows: {}, tile: (t.eve as { tile: unknown }).tile }]) {
    const { doc } = page();
    await boot(deps(doc, { eve, load: async () => { throw new Error('x'); } }));
  }
  assert.deepEqual(t.calls, []);
});
