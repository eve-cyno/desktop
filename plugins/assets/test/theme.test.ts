// The page sets its --as-* tokens from eveCyno.theme (the host injects no CSS; found in the real host: the page was unstyled, the harness had hidden it
// by injecting a dark token block). src/theme.ts: apply on boot, re-apply on the host's change event, the boards' dark set when the host has no theme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FALLBACK_THEME, applyTheme, markRoot, startTheme, themeVars } from '../src/theme.js';
import { boot, startPage } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { FakeTheme, HOST_DARK, HOST_LIGHT, fakeThemeDoc, mkRoot } from './fakes/theme.js';
import { makeDom } from './fakes/dom.js';
import { T0 } from './helpers/rig.js';

const TOKENS = [
  '--as-window', '--as-bg', '--as-surface', '--as-raised', '--as-line', '--as-text', '--as-text-muted', '--as-text-dim', '--as-ok', '--as-warn', '--as-bad', '--as-own',
  '--as-radius', '--as-font-display', '--as-font-body', '--as-font-mono',
];

test('themeVars: the sixteen tokens of the boards, 1:1 from ThemeInfo, the radius with its unit', () => {
  assert.deepEqual(Object.keys(themeVars(HOST_DARK)).sort(), [...TOKENS].sort());
  assert.deepEqual(themeVars(HOST_DARK), {
    '--as-window': '#0a0c10', '--as-bg': '#10131a', '--as-surface': '#161a23', '--as-raised': '#1e2430', '--as-line': '#303a4c', '--as-text': '#e1e7f0',
    '--as-text-muted': '#93a0b6', '--as-text-dim': '#7a879c', '--as-ok': '#5fd16b', '--as-warn': '#f0b050', '--as-bad': '#f0606e', '--as-own': '#8d7dff',
    '--as-radius': '4px', '--as-font-display': HOST_DARK.fonts.display, '--as-font-body': HOST_DARK.fonts.body, '--as-font-mono': HOST_DARK.fonts.mono,
  });
});

test('the fallback is the dark set of the boards (board-first-run [data-bd-theme="dark"])', () => {
  const v = themeVars(FALLBACK_THEME);
  assert.equal(v['--as-window'], '#030507');
  assert.equal(v['--as-bg'], '#06080c');
  assert.equal(v['--as-own'], '#7d8bff');
  assert.equal(v['--as-radius'], '2px');
  assert.equal(FALLBACK_THEME.scheme, 'dark');
  // The values are the boards', not a copy that drifted
  const board = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'design', 'board-first-run-2026-11-03.html'), 'utf8');
  const dark = /\[data-bd-theme="dark"\]\{([^}]*)\}/.exec(board)![1]!;
  for (const [k, val] of Object.entries(v)) assert.ok(dark.includes(`${k}:${val}`), `${k}:${val}`);
});

test('applyTheme (dark): every token on <html>, color-scheme, data-scheme and data-density', () => {
  const doc = fakeThemeDoc();
  applyTheme(doc, HOST_DARK);
  for (const [k, v] of Object.entries(themeVars(HOST_DARK))) assert.equal(doc.props.get(k), v, k);
  assert.equal(doc.props.get('color-scheme'), 'dark');
  assert.equal(doc.attrs.get('data-scheme'), 'dark');
  assert.equal(doc.attrs.get('data-density'), 'normal');
});

test('applyTheme (light, compact): the light set as the host gives it; the `.as` roots in the page get data-scheme', () => {
  const doc = fakeThemeDoc();
  const root = doc.addRoot();
  applyTheme(doc, HOST_LIGHT);
  assert.equal(doc.props.get('--as-bg'), '#eff1f5');
  assert.equal(doc.props.get('--as-radius'), '6px');
  assert.equal(doc.props.get('color-scheme'), 'light');
  assert.equal(doc.attrs.get('data-density'), 'compact');
  assert.equal(root.attrs.get('data-scheme'), 'light');
});

test('startTheme: the host theme is read once and applied before it resolves', async () => {
  const doc = fakeThemeDoc();
  await startTheme({ theme: new FakeTheme(HOST_LIGHT) }, doc);
  assert.equal(doc.props.get('--as-own'), '#1e66f5');
  assert.equal(doc.attrs.get('data-scheme'), 'light');
});

test('startTheme: the host\'s change event re-applies (dark to light and back), roots included', async () => {
  const doc = fakeThemeDoc();
  const theme = new FakeTheme(HOST_DARK);
  await startTheme({ theme }, doc);
  const root = doc.addRoot();
  theme.set(HOST_LIGHT);
  assert.equal(doc.props.get('--as-bg'), '#eff1f5');
  assert.equal(doc.attrs.get('data-scheme'), 'light');
  assert.equal(root.attrs.get('data-scheme'), 'light');
  theme.set(HOST_DARK);
  assert.equal(doc.props.get('--as-bg'), '#10131a');
  assert.equal(root.attrs.get('data-scheme'), 'dark');
  assert.equal(doc.attrs.get('data-density'), 'normal');
});

test('startTheme: a host with no theme namespace (older host) gets the dark fallback, the page is never unstyled', async () => {
  const doc = fakeThemeDoc();
  await startTheme({}, doc);
  for (const t of TOKENS) assert.ok((doc.props.get(t) ?? '') !== '', t);
  assert.equal(doc.props.get('--as-bg'), '#06080c');
  assert.equal(doc.attrs.get('data-scheme'), 'dark');
});

test('startTheme: a theme.get that fails also gets the fallback; a later change still applies', async () => {
  const doc = fakeThemeDoc();
  const theme = new FakeTheme(HOST_LIGHT);
  theme.fail = true;
  await startTheme({ theme }, doc);
  assert.equal(doc.props.get('--as-bg'), '#06080c');
  theme.set(HOST_LIGHT);
  assert.equal(doc.props.get('--as-bg'), '#eff1f5');
});

test('startTheme: a change that comes while get is pending is not overwritten by the older answer', async () => {
  const doc = fakeThemeDoc();
  const theme = new FakeTheme(HOST_DARK);
  const p = startTheme({ theme }, doc);
  theme.set(HOST_LIGHT);
  await p;
  assert.equal(doc.props.get('--as-bg'), '#eff1f5');
});

test('markRoot: a new root gets the scheme left on <html>; with no theme applied yet it is left alone', () => {
  const doc = fakeThemeDoc();
  const none = mkRoot();
  markRoot(doc, none);
  assert.equal(none.attrs.has('data-scheme'), false);
  applyTheme(doc, HOST_LIGHT);
  const r = mkRoot();
  markRoot(doc, r);
  assert.equal(r.attrs.get('data-scheme'), 'light');
  const noHtml = mkRoot();
  markRoot({}, noHtml); // a document with no <html> (the view tests' fake) is fine
  assert.equal(noHtml.attrs.has('data-scheme'), false);
});

test('the page: every screen root is stamped with the scheme as it is shown (S42, S02)', async () => {
  const h = fakeHost({ start: T0, characters: [] });
  await openStore(h.db);
  const th = fakeThemeDoc();
  applyTheme(th, HOST_LIGHT);
  const dom = makeDom();
  Object.assign(dom.doc, { documentElement: th.documentElement });
  const miss = await startPage({ host: h, missing: ['the database'], doc: dom.doc, mount: dom.root });
  assert.equal(miss.screen(), 'missing');
  assert.equal(dom.root.firstChild!.getAttribute('data-scheme'), 'light');
  const app = await boot(h, dom.doc, dom.root);
  assert.equal(app.screen(), 'no-characters');
  assert.equal(dom.root.firstChild!.getAttribute('data-scheme'), 'light');
  app.stop();
});

test('the page: the intro screen (S01) is stamped too', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }] });
  await openStore(h.db);
  const th = fakeThemeDoc();
  applyTheme(th, HOST_DARK);
  const dom = makeDom();
  Object.assign(dom.doc, { documentElement: th.documentElement });
  const app = await boot(h, dom.doc, dom.root);
  assert.equal(app.screen(), 'intro');
  assert.equal(dom.root.firstChild!.getAttribute('data-scheme'), 'dark');
  app.stop();
});

test('the harness no longer injects the tokens: the page styles itself, and the fake preload offers a theme namespace', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const harness = readFileSync(join(here, '..', '..', 'scripts', 'harness.mjs'), 'utf8');
  assert.equal(/insertCSS/.test(harness), false, 'insertCSS');
  assert.equal(/--as-window:#/.test(harness), false, 'a token block');
  const preload = readFileSync(join(here, '..', '..', 'test', 'harness', 'preload.cjs'), 'utf8');
  assert.match(preload, /theme:\s*\{/);
  assert.match(preload, /theme\.get/);
});
