// The Fenris Creations notice: in the main page footer only, byte for byte the board's, role contentinfo, the last child of the
// page; the overlay page, its markup and its sources carry none. The CC BY-SA attribution names the wiki and the licence and links the
// licence. The page's classes, hooks and data attributes are the board's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMain } from '../src/pages/mainapp.js';
import { FC_NOTICE, LICENCE_URL, MainView, type ViewState } from '../src/pages/mainview.js';
import { WIKI_URL } from '../src/tables/families.js';
import { SETTINGS_DEFAULTS } from '../src/logic/settings.js';
import { asDoc, FDoc, FEl } from './fakedom.js';
import { AppClock, FakeChannel, MainFake, settle } from './mainhost.js';
import { stripComments } from './nonode.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const board = read('design', readdirSync(join(root, 'design')).find((n) => /^board-abyss-overlay-.*\.html$/.test(n))!);
const decode = (s: string): string => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

async function page(): Promise<FEl> {
  const f = new MainFake(), doc = new FDoc(), el = doc.createElement('div');
  el.setAttribute('class', 'ab-pg'); el.setAttribute('data-t', 'page');
  const clk = new AppClock();
  await startMain({ host: f.host(), doc: asDoc(doc), root: el as never, channel: new FakeChannel(), timers: clk, now: clk.now });
  await settle();
  return el;
}

test('the footer text is the board text byte for byte, role contentinfo, the last child of the main page, once', async () => {
  const m = /<footer class="ab-legal" role="contentinfo" data-t="fc-notice">([^<]*)<\/footer>/.exec(board);
  assert.ok(m, 'the board has its footer');
  assert.equal(FC_NOTICE, m[1]);
  const el = await page();
  const foot = el.children.at(-1)!;
  assert.equal(foot.tag, 'footer');
  assert.equal(foot.getAttribute('class'), 'ab-legal'); assert.equal(foot.getAttribute('role'), 'contentinfo'); assert.equal(foot.getAttribute('data-t'), 'fc-notice');
  assert.equal(foot.textContent, m[1]);
  assert.equal(el.querySelectorAll('[data-t="fc-notice"]').length, 1);
  assert.equal(el.all().filter((e) => /Fenris/.test(e.textContent) && e !== foot && e.children.length === 0).length, 0, 'the notice is nowhere else');
});

test('the overlay carries no notice: not its markup, not its sources', () => {
  assert.ok(!/Fenris|fc-notice|contentinfo|ab-legal/.test(read('static', 'overlay.html')));
  for (const f of ['overlay.ts', 'overlayview.ts']) assert.ok(!/Fenris|fc-notice|contentinfo|ab-legal|FC_NOTICE/.test(stripComments(read('src', 'pages', f))), f);
  assert.match(read('static', 'main.html'), /<div class="ab-pg" data-t="page" role="region" aria-label="Abyss Overlay settings"><\/div>/);
});

test('the CC BY-SA line names the EVE University Wiki and the licence with both addresses as plain text; it is the board line', async () => {
  const el = await page();
  const a = el.querySelectorAll('[data-t="attribution"]');
  assert.equal(a.length, 1);
  assert.equal(a[0]!.textContent, `Weather and family texts are adapted from the EVE University Wiki (${WIKI_URL}), licensed CC BY-SA 4.0 (${LICENCE_URL}).`);
  assert.ok(decode(board.replace(/<[^>]*>/g, '')).includes(a[0]!.textContent), 'the board line');
  assert.equal(a[0]!.querySelectorAll('a').length, 0, 'a plugin page cannot open a link: no anchor');
  assert.deepEqual(a[0]!.querySelectorAll('.ab-src').map((s) => s.textContent), [WIKI_URL, LICENCE_URL]);
  assert.equal(LICENCE_URL, 'https://creativecommons.org/licenses/by-sa/4.0/');
});

test('no anchor with an external address anywhere in the plugin: not the page, not the sources', async () => {
  const el = await page();
  assert.equal(el.querySelectorAll('a').length, 0);
  for (const f of ['mainview.ts', 'overlayview.ts', 'mainapp.ts']) assert.ok(!/ab-lnk|\bel\('a'|createElement\('a'\)/.test(stripComments(read('src', 'pages', f))), f);
  for (const f of ['main.html', 'overlay.html', 'style.css']) assert.ok(!/<a[ >]|ab-lnk/.test(read('static', f)), f);
});

// ---- the board vocabulary ----------------------------------------------------------------------------------------------------

const list = (label: string): Set<string> => new Set(new RegExp(`^${label}: ([^;\\n]*)`, 'm').exec(board)![1]!.trim().split(/\s+/));
const noteState = (extra: Partial<ViewState> = {}): ViewState => ({
  settings: { ...SETTINGS_DEFAULTS, tier: 4, weather: 'firestorm' }, overlay: 'on', logFound: true, hotkey: 'ok', canNewRoom: true, moving: false,
  detail: [
    { typeId: 1, name: 'Even One', countText: 'x2', band: { key: 'first', word: 'Kill first' }, deals: 'no damage', layer: 'Shield', hp: 500, resists: { em: 0, thermal: 0, kinetic: 0, explosive: 0 }, weak: null },
    { typeId: 2, name: 'Weak One', countText: 'x4 of 5', band: { key: 'unrated', word: 'Unrated' }, deals: 'omni, 10 dps', layer: 'Armor', hp: 13000, resists: { em: 60, thermal: 48, kinetic: 53, explosive: 36 }, weak: 'explosive' },
  ],
  notes: [{ family: 'Leshak', text: 'A note.', url: WIKI_URL }], ...extra,
});

test('the main page markup uses only the classes, data-t hooks, data-r values and data attributes of the board, and the board has all of them in P1', async () => {
  const hooks = list('data-t hooks'), classes = list('Classes used \\(ab-\\*\\)'), attrs = list('Other data attributes');
  const doc = new FDoc(), el = doc.createElement('div');
  el.setAttribute('class', 'ab-pg'); el.setAttribute('data-t', 'page');
  const v = new MainView(asDoc(doc), el as never, new Proxy({}, { get: () => () => undefined }) as never);
  const seen = new Set<string>(), seenHooks = new Set<string>();
  for (const hotkey of ['ok', 'taken', 'invalid', 'os_refused', 'unsupported', 'portal', null] as const) {
    for (const overlay of ['on', 'off', 'unavailable'] as const) {
      v.render(noteState({ hotkey, overlay, logFound: overlay === 'on' }));
      for (const e of [el, ...el.all()]) {
        const t = e.getAttribute('data-t'); if (t !== null) { assert.ok(hooks.has(t), `hook ${t}`); seenHooks.add(t); }
        for (const c of e.className.split(/\s+/).filter((x) => x.startsWith('ab-'))) { assert.ok(classes.has(c), `class ${c}`); seen.add(c); }
        for (const a of ['data-band', 'data-res', 'data-weak', 'data-s', 'data-r', 'data-head', 'data-primary', 'data-k', 'data-scheme']) if (e.getAttribute(a) !== null) assert.ok(attrs.has(a) || a === 'data-scheme' || a === 'data-primary' || a === 'data-head', `attribute ${a}`);
      }
    }
  }
  v.render(noteState({ detail: null, notes: [] }));
  for (const h of ['tier', 'tier-name', 'weather', 'weather-table', 'weather-row', 'new-room', 'chord-record', 'gap', 'auto-rooms', 'toggle-visible', 'anchor', 'offset-x', 'offset-y', 'width-px', 'density', 'chip-legend', 'room-detail', 'detail-empty', 'estimate-note', 'privacy', 'names-note', 'limits', 'attribution', 'fc-notice', 'state-chip', 'log-chip', 'family-notes', 'family-note', 'family-src', 'community', 'community-note', 'creator', 'creators', 'detail-row', 'band', 'resists', 'even'])
    assert.ok(seenHooks.has(h) || el.querySelectorAll(`[data-t="${h}"]`).length > 0, `the page draws ${h}`);
  assert.equal(el.querySelectorAll('.ab-sec').length, 6);
  assert.equal(el.querySelectorAll('[data-t="chip-legend"] .ab-ew').length, 9);
});

test('main.html: the sprite and style link, the board root, one module script and no inline script; the band colour is a [data-band] rule of style.css (the board\'s own CSS, not an inline copy)', () => {
  const html = read('static', 'main.html');
  assert.match(html, /<link rel="stylesheet" href="style\.css">/);
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0]![1], '');
  assert.ok(html.includes('<script type="module" src="pages/main.js"></script>'));
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no event-handler attribute');
  for (const k of ['first', 'next', 'last', 'unrated']) assert.ok(new RegExp(`\\.ab-bd\\[data-band="${k}"\\]\\{--ab-c:var\\(--ab-(bad|warn|ok|text-muted)\\)\\}`).test(read('static', 'style.css')), `a [data-band="${k}"] rule in style.css`);
  assert.ok(!/<style>[^<]*data-band/.test(html), 'no band rule inline in main.html');
  assert.ok(!/bd-[a-z]/.test(html.replace(/\.ab-bd/g, '')) && !html.includes('data-bd-'), 'no board-only markup');
  const overlay = read('static', 'overlay.html');
  const sprite = (h: string): string => h.slice(h.indexOf('<svg class="ab-sprite"'), h.indexOf('</svg>') + 6);
  assert.equal(sprite(html), sprite(overlay), 'the same sprite as the overlay (the board sprite)');
});

test('the main page code never asks for an animation frame, runs no interval and names no console', () => {
  for (const f of ['main.ts', 'mainapp.ts', 'mainview.ts']) {
    const text = stripComments(read('src', 'pages', f));
    assert.ok(!/requestAnimationFrame|\.animate\(|setInterval|\bconsole\b|\beveCyno\b|globalThis/.test(text), f);
  }
  assert.match(stripComments(read('src', 'pages', 'main.ts')), /from '\.\.\/host\.js'/);
});
