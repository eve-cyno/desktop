// The "Abyss community" section of the main page against the board: the section is cut out of the design snapshot (the settings pane frame) and compared
// node by node (tag, class, data-t, aria-label, text) with the rendered DOM. Plain text only: no anchor, no handler, nothing opened or copied.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './nonode.js';
import { COMMUNITY_CREATORS, MainView, type Actions, type ViewState } from '../src/pages/mainview.js';
import { SETTINGS_DEFAULTS } from '../src/logic/settings.js';
import { asDoc, FDoc, FEl } from './fakedom.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const board = read('design', readdirSync(join(root, 'design')).filter((n) => /^board-abyss-overlay-\d{4}-\d{2}-\d{2}\.html$/.test(n))[0]!);

const noop = new Proxy({}, { get: () => () => undefined }) as Actions;
const state: ViewState = { settings: SETTINGS_DEFAULTS, overlay: 'on', logFound: true, hotkey: 'ok', canNewRoom: false, moving: false, detail: null, notes: [] };
function page(): FEl {
  const doc = new FDoc(), el = doc.createElement('div');
  el.setAttribute('class', 'ab-pg'); el.setAttribute('data-t', 'page');
  const v = new MainView(asDoc(doc), el as never, noop);
  v.render(state);
  return el;
}

// ---- the board's section as a tree ----
type N = { tag: string; attrs: Record<string, string>; kids: Array<N | string> };
const decode = (s: string): string => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function boardSection(): string {
  const p1 = board.indexOf('<b>P1 Main page, dark</b>');
  assert.ok(p1 > 0, 'the P1 dark frame');
  const a = board.indexOf('<section class="ab-sec" data-t="community"', p1);
  assert.ok(a > 0, 'the community section in P1');
  const b = board.indexOf('</section>', a);
  return board.slice(a, b + '</section>'.length);
}
function parse(html: string): N {
  const top: N = { tag: '#', attrs: {}, kids: [] }; const stack = [top];
  for (const m of html.matchAll(/<(\/?)([a-z0-9]+)((?:\s+[a-z-]+="[^"]*")*)\s*>|([^<]+)/g)) {
    if (m[4] !== undefined) { stack.at(-1)!.kids.push(decode(m[4])); continue; }
    if (m[1] === '/') { stack.pop(); continue; }
    const attrs: Record<string, string> = {};
    for (const a of m[3]!.matchAll(/([a-z-]+)="([^"]*)"/g)) attrs[a[1]!] = decode(a[2]!);
    const n: N = { tag: m[2]!, attrs, kids: [] }; stack.at(-1)!.kids.push(n); stack.push(n);
  }
  return top.kids[0] as N;
}
const ATTRS = ['class', 'data-t', 'aria-label'];
function fromBoard(n: N): unknown {
  assert.deepEqual(Object.keys(n.attrs).filter((k) => !ATTRS.includes(k)), [], `the board node ${n.tag} has only ${ATTRS.join(', ')}`);
  return { tag: n.tag, attrs: Object.fromEntries(ATTRS.filter((k) => n.attrs[k] !== undefined).map((k) => [k, n.attrs[k]])), kids: n.kids.map((k) => typeof k === 'string' ? k : fromBoard(k)) };
}
function fromDom(e: FEl): unknown {
  const kids: unknown[] = [];
  for (const c of e.childNodes) {
    if (c instanceof FEl) kids.push(fromDom(c));
    else if (typeof kids.at(-1) === 'string') kids[kids.length - 1] += c.data; else kids.push(c.data);
  }
  return { tag: e.tag, attrs: Object.fromEntries(ATTRS.filter((k) => e.getAttribute(k) !== null).map((k) => [k, e.getAttribute(k)])), kids };
}
const section = (el: FEl): FEl => el.querySelectorAll('[data-t="community"]')[0]!;

test('the rendered Abyss community section equals the board section (structure, classes, hooks, aria-label and text)', () => {
  const el = page();
  assert.equal(el.querySelectorAll('[data-t="community"]').length, 1);
  assert.deepEqual(fromDom(section(el)), fromBoard(parse(boardSection())));
});

test('the section is plain text: no anchor, no button, no handler on any element, and it is static (a second render writes nothing into it)', () => {
  const doc = new FDoc(), el = doc.createElement('div');
  const v = new MainView(asDoc(doc), el as never, noop);
  v.render(state);
  const sec = section(el);
  assert.equal(sec.querySelectorAll('a').length + sec.querySelectorAll('button').length + sec.querySelectorAll('input').length, 0);
  for (const e of [sec, ...sec.all()]) assert.equal((e as unknown as { handlers: Map<string, unknown> }).handlers.size, 0, e.tag);
  const before = JSON.stringify(fromDom(sec)); v.render({ ...state, overlay: 'off' });
  assert.equal(JSON.stringify(fromDom(sec)), before);
});

test('the ab-src spans hold the 7 creator addresses in order; each is a plain https address', () => {
  const urls = section(page()).querySelectorAll('.ab-src').map((s) => s.textContent);
  assert.deepEqual(urls, ['https://www.youtube.com/@GustavMannfred', 'https://discord.gg/uHpCVzu', 'https://discord.gg/G74jUxTWuj', 'https://www.youtube.com/@CaldariJoans', 'https://www.twitch.tv/caldarijoans', 'https://abysstracker.com/', 'https://eveworkbench.com/support-us']);
  for (const u of urls) { const p = new URL(u); assert.equal(p.protocol, 'https:'); assert.equal(p.search, ''); assert.equal(p.hash, ''); }
  assert.equal(COMMUNITY_CREATORS.length, 4);
});

test('the community section is the last .ab-sec and the Fenris Creations notice is still the last child of the page', () => {
  const el = page();
  const secs = el.querySelectorAll('.ab-sec');
  assert.equal(secs.length, 6);
  assert.equal(secs.at(-1), section(el));
  assert.equal(secs.at(-2)!.querySelectorAll('.ab-h')[0]!.textContent, 'About the numbers');
  assert.equal(el.children.at(-1)!.getAttribute('data-t'), 'fc-notice');
  assert.equal(el.children.at(-2)!.children.at(-1), section(el));
});

test('the room family notes are counted by their own hook, not by the shared ab-fam classes', () => {
  const el = page();
  assert.equal(el.querySelectorAll('[data-t="family-note"]').length, 0);
  assert.equal(el.querySelectorAll('[data-t="creator"]').length, 4);
  assert.equal(el.querySelectorAll('[data-t="family-notes"]').length, 0);
});

test('nothing of it reaches the overlay: its sources and its page carry no community text, address or hook', () => {
  for (const f of [['src', 'pages', 'overlay.ts'], ['src', 'pages', 'overlayview.ts']]) assert.ok(!/community|Gustav|support-us|creator/i.test(stripComments(read(...f))), f.join('/'));
  assert.ok(!/community|Gustav|support-us|creator/i.test(read('static', 'overlay.html')));
});

test('plugin.json asks for no network permission (the section opens and fetches nothing)', () => {
  const perms = JSON.stringify((JSON.parse(read('plugin.json')) as { permissions?: unknown }).permissions ?? {});
  assert.ok(!/network/i.test(perms), perms);
});
