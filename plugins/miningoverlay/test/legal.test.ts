// The Fenris Creations notice: in the main page footer only. Byte for byte the board's, role contentinfo, the last child of the
// page; the overlay page, its markup and its sources carry none. The page's data-t hooks and classes are the board's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMain } from '../src/pages/mainapp.js';
import { FC_NOTICE } from '../src/pages/mainview.js';
import { asDoc, FDoc, FEl } from './fakedom.js';
import { settle } from './fakehost.js';
import { AppClock, FakeChannel, MainFake } from './mainhost.js';
import { stripComments } from './nonode.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const board = read('design', readdirSync(join(root, 'design')).find((n) => /^board-mining-overlay-.*\.html$/.test(n))!);

async function page(): Promise<FEl> {
  const f = new MainFake(), doc = new FDoc(), el = doc.createElement('div');
  el.setAttribute('class', 'mo-pg'); el.setAttribute('data-t', 'page');
  const clk = new AppClock();
  await startMain({ host: f.host(), doc: asDoc(doc), root: el as never, channel: new FakeChannel(), timers: clk, now: clk.now });
  await settle();
  return el;
}

test('the footer text is the board text byte for byte, role contentinfo, the last child of the main page', async () => {
  const m = /<footer class="mo-legal" role="contentinfo" data-t="fc-notice">([^<]*)<\/footer>/.exec(board);
  assert.ok(m, 'the board has its footer');
  assert.equal(FC_NOTICE, m[1]);
  const el = await page();
  const foot = el.children.at(-1)!;
  assert.equal(foot.tag, 'footer');
  assert.equal(foot.getAttribute('class'), 'mo-legal'); assert.equal(foot.getAttribute('role'), 'contentinfo'); assert.equal(foot.getAttribute('data-t'), 'fc-notice');
  assert.equal(foot.textContent, m[1]);
  assert.equal(el.querySelectorAll('[data-t="fc-notice"]').length, 1);
});

test('the overlay carries no notice: not its markup, not its sources', () => {
  assert.ok(!/Fenris|fc-notice|contentinfo|mo-legal/.test(read('static', 'overlay.html')));
  for (const f of ['overlay.ts', 'overlayview.ts']) assert.ok(!/Fenris|fc-notice|contentinfo|mo-legal|FC_NOTICE/.test(stripComments(read('src', 'pages', f))), f);
  assert.ok(read('static', 'main.html').includes('class="mo-pg"'));
});

test('the main page markup uses only the data-t hooks, classes and other data attributes of the board', async () => {
  const list = (label: string): Set<string> => new Set(new RegExp(`^${label}: (.*)$`, 'm').exec(board)![1]!.trim().split(/\s+/));
  const hooks = new Set([...list('data-t hooks')]), classes = new Set([...list('Classes used \\(mo-\\*\\)')]), attrs = list('Other data attributes');
  const el = await page();
  const all = [el, ...el.all()];
  for (const e of all) {
    const t = e.getAttribute('data-t'); if (t !== null) assert.ok(hooks.has(t), `hook ${t}`);
    for (const c of e.className.split(/\s+/).filter((x) => x.startsWith('mo-'))) assert.ok(classes.has(c), `class ${c}`);
  }
  for (const h of ['toggle-visible', 'state-chip', 'anchor', 'offset-x', 'offset-y', 'width-px', 'density', 'unit-rate', 'characters', 'esi-permission', 'esi-allow', 'esi-state', 'tolerance', 'extrawait', 'reset-note', 'estimate-note', 'privacy', 'fc-notice'])
    assert.equal(el.querySelectorAll(`[data-t="${h}"]`).length, 1, h);
  const head = el.querySelectorAll('.mo-tr')[0]!;
  assert.ok(attrs.has('data-head') && head.getAttribute('data-head') === '' && head.getAttribute('aria-hidden') === 'true', 'the heading row');
  assert.equal(el.querySelector('[data-t="state-chip"]')!.getAttribute('data-s'), 'on');
  assert.ok(attrs.has('data-s'));
  assert.equal(el.querySelectorAll('.mo-tr').length, 1, 'the heading row of an empty table');
  assert.equal(el.querySelectorAll('.mo-sec').length, 5);
});

test('the pages never ask for an animation frame and run no endless animation (R1, R2)', () => {
  for (const f of ['main.ts', 'mainapp.ts', 'mainview.ts', 'overlay.ts', 'overlayview.ts']) {
    const text = stripComments(read('src', 'pages', f));
    assert.ok(!/requestAnimationFrame|\.animate\(|@keyframes|setInterval\s*\(\s*\(\)\s*=>\s*\{?\s*(?:render|draw)/.test(text), f);
  }
  assert.ok(!/@keyframes|animation:/.test(read('static', 'style.css')));
});

test('the main page reads the host through src/host.ts only', () => {
  for (const f of ['main.ts', 'mainapp.ts', 'mainview.ts']) {
    const text = stripComments(read('src', 'pages', f));
    assert.ok(!/\beveCyno\b|globalThis/.test(text), f);
  }
  assert.match(stripComments(read('src', 'pages', 'main.ts')), /from '\.\.\/host\.js'/);
});
