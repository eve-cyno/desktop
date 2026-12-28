// The badge overlay page against a fake host and a recording DOM (no Electron). It only draws: it never opens a slot and never calls anything that takes input.
import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { EveCyno } from '@eve-cyno/plugin-api';
import { BadgePage } from '../src/pages/badge.js';
import { KEYS } from './fixtures.js';
import { defaultProfile } from '../src/logic/profile.js';
import type { BusStatus } from '../src/bus.js';
import { CHIP_LEVEL } from '../src/vendor/gamelog-state/index.js';
import type { Chip, ChipId } from '../src/vendor/gamelog-state/index.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const KEY = KEYS[0];
const NOW0 = 1_800_000_000_000;

class FakeEl {
  className = '';
  attrs = new Map<string, string>();
  vars = new Map<string, string>();
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  text = '';
  style = { setProperty: (k: string, v: string): void => { this.vars.set(k, v); } };
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  removeAttribute(k: string): void { this.attrs.delete(k); }
  appendChild(c: FakeEl): FakeEl { c.remove(); c.parent = this; this.children.push(c); return c; }
  remove(): void { if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  get firstElementChild(): FakeEl | null { return this.children[0] ?? null; }
  get nextElementSibling(): FakeEl | null { const s = this.parent?.children ?? []; return s[s.indexOf(this) + 1] ?? null; }
  insertBefore(c: FakeEl, ref: FakeEl | null): FakeEl { c.remove(); c.parent = this; if (ref === null) this.children.push(c); else this.children.splice(this.children.indexOf(ref), 0, c); return c; }
  replaceChildren(): void { for (const c of this.children) c.parent = null; this.children = []; this.text = ''; }
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.replaceChildren(); this.text = v; }
  all(): FakeEl[] { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel: string): FakeEl[] {
    const m = /^\[data-t="([^"]+)"\]$/.exec(sel);
    return m === null ? [] : this.all().filter((e) => e.attrs.get('data-t') === m[1]);
  }
  querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
}
const root = new FakeEl('div');
const docVars = new Map<string, string>();
(globalThis as Any).document = {
  querySelector: () => root, createElement: (t: string) => new FakeEl(t), createElementNS: (_n: string, t: string) => new FakeEl(t),
  documentElement: { style: { setProperty: (k: string, v: string) => { docVars.set(k, v); } } }, addEventListener() {},
};
(globalThis as Any).window = { addEventListener() {}, innerWidth: 320 };

const open: (() => void)[] = [];
afterEach(() => { mock.timers.reset(); for (const c of open.splice(0)) c(); });

function harness(width = 320, motion: 'full' | 'reduced' | 'off' | null = 'off') { // the old tests are about what is drawn: Off removes a badge in the same turn (motion tests pick their level)
  root.attrs.clear(); root.vars.clear(); root.replaceChildren(); root.setAttribute('data-t', 'badges');
  (globalThis as Any).window.innerWidth = width;
  const calls: string[] = [];
  const eve: Any = { theme: { get: () => new Promise(() => {}), onChanged() {} }, overlays: new Proxy({ self: async () => ({ id: 77, type: 'badge', key: null, bounds: { x: 0, y: 0, width, height: 180 }, visible: true }) },
    { get: (t: Any, fn: string) => (fn === 'self' ? t.self : (): never => { calls.push(`overlays.${fn}`); throw new Error(`unexpected overlays.${fn}`); }) }) };
  for (const ns of ['thumbnails', 'windows', 'hotkeys', 'storage', 'notifications']) Object.defineProperty(eve, ns, { get: () => { calls.push(ns); throw new Error(`unexpected ${ns}`); } });
  const page = new BadgePage(eve as EveCyno);
  const P = page as Any;
  P.setup({ id: 77, type: 'badge', key: null, bounds: { x: 0, y: 0, width, height: 180 }, visible: true });
  open.push(() => P.ch.close());
  const posted: Any[] = [];
  P.post = (m: Any) => posted.push(m);
  P.now = () => NOW0;
  if (motion !== null) P.applyTheme(THEME(motion));
  return { P, calls, posted };
}
const chipFor = (id: ChipId, extra: Partial<Chip> = {}): Chip => ({ id, level: CHIP_LEVEL[id], since: NOW0 - 5_000, ...extra });
const view = (c: Chip | null, more: ChipId[] = [], frame: BusStatus['frame'] = 'alert'): BusStatus => ({ level: c ? c.level : 'none', frame, chip: c, more, late: false });
const bind = (id = 77, key: string = KEY): Any => ({ t: 'bbind', overlayKey: key, overlayId: id });
const stat = (v: BusStatus, key: string = KEY): Any => ({ t: 'bstatus', overlayKey: key, view: v });
/** The root's corner boxes: the frame layer's ring (always there once bound) is not one. */
const kids = (): FakeEl[] => root.children.filter((c) => c.className !== 'mc-ovb-frame');
const frame = (): FakeEl | undefined => root.children.find((c) => c.className === 'mc-ovb-frame');
const corners = (): FakeEl[] => root.querySelectorAll('[data-t="badge"]').map((b) => b.parent as FakeEl);

test('a bound page draws .mc-ovb with anchor, density and the two variables, one corner per used corner, badges in chip order', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['attack', 'miningStopped', 'quiet'])));
  assert.equal(root.getAttribute('data-t'), 'badges');
  assert.equal(root.getAttribute('data-anchor'), 'tl', 'the default profile band anchor');
  assert.equal(root.getAttribute('data-density'), 'normal');
  assert.equal(root.vars.get('--mc-band'), '23px');
  const cs = kids();
  assert.deepEqual(cs.map((c) => [c.className, c.getAttribute('data-corner')]), [['mc-ovb-c', 'tl'], ['mc-ovb-c', 'tr'], ['mc-ovb-c', 'br']]);
  assert.deepEqual(cs[0].children.map((b) => b.getAttribute('data-chip')), ['tackled', 'attack']);
  assert.deepEqual(cs[1].children.map((b) => b.getAttribute('data-chip')), ['miningStopped']);
  assert.deepEqual(cs[2].children.map((b) => b.getAttribute('data-chip')), ['quiet']);
});

test('a badge: role img, aria-label, no title, icon; the first of a corner has the word, the others icon only; the detail only on the top chip', () => {
  const h = harness(500);
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['attack', 'miningStopped'])));
  const [a, b] = kids()[0].children;
  assert.equal(a.className, 'mc-ovb-badge');
  assert.equal(a.getAttribute('data-t'), 'badge');
  assert.equal(a.getAttribute('role'), 'img');
  assert.equal(a.getAttribute('aria-label'), 'Tackled, scramble');
  assert.equal(a.getAttribute('title'), null);
  assert.equal(a.children[0].tag, 'svg');
  assert.equal(a.children[0].children[0].getAttribute('href'), '#mc-i-tackle');
  assert.deepEqual(a.children.slice(1).map((x) => [x.className, x.textContent]), [['mc-ovb-w', 'Tackled'], ['mc-ovb-d', 'scramble']]);
  assert.equal(b.getAttribute('aria-label'), 'Under attack');
  assert.equal(b.getAttribute('title'), null);
  assert.deepEqual(b.children.slice(1).map((x) => x.className), [], 'icon only');
  const mining = kids()[1].children[0];
  assert.deepEqual(mining.children.slice(1).map((x) => x.className), ['mc-ovb-w'], 'a word, no detail: the bus carries details for the top chip only');
});

test('the detail follows the width and the density (labelFor): none under 260 px, none in compact; alone-in-corner rule under 420 px', () => {
  const h = harness(200);
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }))));
  assert.equal(root.querySelectorAll('[data-t="badge"]')[0].children.length, 2, 'icon and word at 200 px');
  (globalThis as Any).window.innerWidth = 300;
  h.P.onResize();
  assert.equal(root.querySelectorAll('[data-t="badge"]')[0].children.length, 3, 'detail at 300 px while alone');
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['repaired'])));
  assert.equal(root.querySelectorAll('[data-t="badge"]')[0].children.length, 3, 'a corner of the other edge does not take it');
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['miningStopped'])));
  assert.equal(root.querySelectorAll('[data-t="badge"]')[0].children.length, 2, 'the other corner of the same edge does');
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['jammed'])));
  assert.equal(root.querySelectorAll('[data-t="badge"]')[0].children.length, 2, 'a second badge in the corner takes the detail at 300 px');
  h.P.density = 'compact';
  (globalThis as Any).window.innerWidth = 500;
  h.P.onResize();
  assert.equal(root.querySelectorAll('[data-t="badge"]')[0].children.length, 2, 'compact: the word alone');
  assert.equal(root.getAttribute('data-density'), 'compact');
});

test('data-hover is "1" while the thumbnail page reports hover, and absent otherwise', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('attack', { dpsIn: 10 }))));
  assert.equal(root.hasAttribute('data-hover'), false);
  h.P.onBus({ t: 'bhover', overlayKey: KEY, hover: true });
  assert.equal(root.getAttribute('data-hover'), '1');
  h.P.onBus({ t: 'bhover', overlayKey: KEY, hover: false });
  assert.equal(root.hasAttribute('data-hover'), false);
});

// A crash restarts every page of the plugin at once: the badge page's first overlays.self() can be refused. A page that gave up there never said bhello.
test('rate_limited: a start whose overlays.self() is refused asks again and takes its identity', async () => {
  let refuse = 2;
  const eve: Any = { theme: { get: () => new Promise(() => {}), onChanged() {} }, overlays: { self: async () => {
    if (refuse > 0) { refuse--; throw Object.assign(new Error('rate_limited'), { code: 'rate_limited' }); }
    return { id: 78, type: 'badge', key: null, bounds: { x: 0, y: 0, width: 320, height: 180 }, visible: true };
  } } };
  const P2 = new BadgePage(eve as EveCyno) as Any;
  open.push(() => P2.ch.close());
  P2.key = KEY; // bound already: no hello loop after the start
  await P2.start();
  assert.equal(refuse, 0);
  assert.equal(P2.self?.id, 78, 'the page took its identity');
});

test('an empty view, a frame-only view and an unbound page draw nothing', () => {
  const h = harness();
  h.P.onBus(stat(view(chipFor('attack', { dpsIn: 10 })))); // not bound yet
  assert.equal(kids().length, 0);
  assert.equal(kids().length, 0);
  h.P.onBus(bind());
  assert.equal(kids().length, 0, 'a status that came before the bind is not kept');
  h.P.onBus(stat(view(chipFor('attack', { dpsIn: 10 }))));
  assert.equal(kids().length, 1);
  h.P.onBus(stat(view(null, [], 'attention')));
  assert.equal(kids().length, 0);
  h.P.onBus(stat(view(chipFor('quiet'))));
  assert.equal(kids().length, 1);
  h.P.onBus(stat(view(null, [], 'none')));
  assert.equal(kids().length, 0);
});

test('messages for another overlay are ignored: a foreign bind id, a foreign status key, a foreign hover', () => {
  const h = harness();
  h.P.onBus(bind(78));
  h.P.onBus(stat(view(chipFor('attack', { dpsIn: 10 }))));
  assert.equal(kids().length, 0, 'bound to another overlay id');
  h.P.onBus(bind(77));
  h.P.onBus(stat(view(chipFor('attack', { dpsIn: 10 }))));
  h.P.onBus(stat(view(chipFor('quiet')), KEYS[1]));
  h.P.onBus({ t: 'bhover', overlayKey: KEYS[1], hover: true });
  assert.equal(kids().length, 1, 'the earlier status of KEY still shows');
  assert.equal(root.hasAttribute('data-hover'), false);
});

test('config moves the anchor and the band: a top anchor, a hidden label (band 0), and a skipped key keeps its band', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('quiet'))));
  const p = defaultProfile('p1', 'P'); p.label.anchor = 'tr'; p.label.show = false; p.highlight.width = 3;
  h.P.onBus({ t: 'config', profile: p, settings: { snap: true, zoomOnHover: false, zoomFactor: 2, hideDelayMs: 0 }, skipped: [] });
  assert.equal(root.getAttribute('data-anchor'), 'tr');
  assert.equal(root.vars.get('--mc-band'), '0px');
  h.P.onBus({ t: 'config', profile: p, settings: { snap: true, zoomOnHover: false, zoomFactor: 2, hideDelayMs: 0 }, skipped: [KEY] });
  assert.equal(root.vars.get('--mc-band'), '23px');
});

test('the stalled-mining badge ticks its clock once a second (data-t chip-clock)', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: NOW0 });
  const h = harness(500);
  h.P.now = () => Date.now();
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('miningStalled', { lastVolley: NOW0 - 65_000 }))));
  const clock = root.querySelector('[data-t="chip-clock"]')!;
  assert.equal(clock.textContent, '1:05');
  t.mock.timers.tick(3000);
  assert.equal(clock.textContent, '1:08');
  assert.equal(clock.getAttribute('data-since'), String(NOW0 - 65_000));
});

test('the page never calls the host beyond self() and theme: no overlays.create/close/setBounds/update, no thumbnails, no windows, no slot', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['attack'])));
  h.P.onBus({ t: 'bhover', overlayKey: KEY, hover: true });
  h.P.onResize();
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.posted, []);
});

test('hello: the page says which overlay it is, so the main page can bind it', () => {
  const h = harness();
  h.P.sayHello();
  assert.deepEqual(h.posted, [{ t: 'bhello', overlayId: 77 }]);
});

test('an unavailable slot keeps the badges drawn over the empty picture (the board); a closed slot draws none; the live slot brings them back', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('attack', { dpsIn: 10 }))));
  assert.equal(root.querySelectorAll('[data-t="badge"]').length, 1);
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'unavailable' });
  assert.equal(root.querySelectorAll('[data-t="badge"]').length, 1, 'unavailable: the badges stay');
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'closed' });
  assert.equal(root.querySelectorAll('[data-t="badge"]').length, 0, 'closed');
  assert.equal(kids().length, 0, 'closed');
  h.P.onBus({ t: 'bslot', overlayKey: 'login:9', state: 'live' }); // another thumbnail's: ignored
  assert.equal(root.querySelectorAll('[data-t="badge"]').length, 0);
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'live' });
  assert.equal(root.querySelectorAll('[data-t="badge"]').length, 1);
});

test('a bind resets a remembered non-live state; a status that arrives while non-live is kept and drawn once the slot is live', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'closed' });
  h.P.onBus(stat(view(chipFor('attack', { dpsIn: 10 }))));
  assert.equal(root.querySelectorAll('[data-t="badge"]').length, 0);
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'live' });
  assert.equal(root.querySelectorAll('[data-t="badge"]').length, 1);
});

// ---- motion: the nodes are keyed by chip id and kept across renders; a chip that goes takes .mo-leave and is removed after --mc-dur-1 + 30 ms (at once at Off) ----------------
const THEME = (motion: 'full' | 'reduced' | 'off'): Any => ({ id: 't', name: 'T', scheme: 'dark', density: 'normal', motion, radius: 2,
  colors: { window: '#010101', background: '#020202', surface: '#030303', raised: '#040404', line: '#050505', text: '#060606', textMuted: '#070707', textDim: '#080808', ok: '#090909', warn: '#0a0a0a', bad: '#0b0b0b', own: '#4aa3ff' }, fonts: { display: 'D', body: 'B', mono: 'M' } });
const tick = (ms: number): void => mock.timers.tick(ms); // the leave timers run on the mock clock: 149 ms is still there, 150 is gone
const badgesNow = (): FakeEl[] => root.querySelectorAll('[data-t="badge"]');
const leaving = (): FakeEl[] => badgesNow().filter((b) => b.className.split(' ').includes('mo-leave'));

test('M13: the theme level is written to the root as data-motion', () => {
  const h = harness(320, null);
  assert.equal(root.hasAttribute('data-motion'), false);
  h.P.applyTheme(THEME('off'));
  assert.equal(root.getAttribute('data-motion'), 'off');
  h.P.applyTheme(THEME('full'));
  assert.equal(root.getAttribute('data-motion'), 'full');
});

test('M13: a render with the same chips keeps every corner and badge node (the fade does not replay), and updates their text', () => {
  const h = harness(500);
  h.P.applyTheme(THEME('full'));
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['attack', 'miningStopped'])));
  const before = [...kids(), ...badgesNow()];
  h.P.onBus({ t: 'bhover', overlayKey: KEY, hover: true });
  h.P.onResize();
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'disruption' }), ['attack', 'miningStopped'])));
  const after = [...kids(), ...badgesNow()];
  assert.equal(after.length, before.length);
  after.forEach((n, i) => assert.equal(n, before[i], `node ${i} is the same object`));
  assert.equal(badgesNow()[0].querySelector('[data-t="chip-clock"]'), null);
  assert.equal(badgesNow()[0].textContent, 'Tackleddisruption', 'the kept badge shows the new detail');
  assert.equal(badgesNow()[0].getAttribute('aria-label'), 'Tackled, disruption');
});

test('M13: a badge that goes takes .mo-leave and is removed after --mc-dur-1 + 30 ms; the others stay', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  h.P.applyTheme(THEME('full'));
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['attack'])));
  const [a, b] = badgesNow();
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }))));
  assert.deepEqual(badgesNow().map((x) => x.getAttribute('data-chip')), ['tackled', 'attack']);
  assert.equal(badgesNow()[0], a);
  assert.equal(b.className, 'mc-ovb-badge mo-leave');
  assert.equal(b.getAttribute('aria-hidden'), 'true');
  tick(149);
  assert.equal(b.parent !== null, true, 'still there at 149 ms');
  tick(1);
  assert.equal(b.parent, null, 'gone at 150 ms');
  assert.deepEqual(badgesNow(), [a]);
});

test('M13: Off removes at once, with no timer', () => {
  const h = harness();
  h.P.applyTheme(THEME('off'));
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['attack'])));
  h.P.onBus(stat(view(null, [], 'none')));
  assert.deepEqual(badgesNow(), []);
  assert.deepEqual(kids(), [], 'the corners went with them');
});

test('M13: when the whole status clears the corners stay until their badges are gone; a returning chip is a new node', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  h.P.applyTheme(THEME('reduced'));
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }))));
  const [a] = badgesNow();
  h.P.onBus(stat(view(null, [], 'none')));
  assert.equal(leaving().length, 1);
  assert.equal(kids().length, 1, 'the corner holds its leaving badge');
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }))));
  const live = badgesNow().filter((x) => !leaving().includes(x));
  assert.equal(live.length, 1);
  assert.notEqual(live[0], a, 'a chip that left is not revived');
  tick(150);
  assert.deepEqual(badgesNow(), live);
  assert.equal(kids().length, 1);
});

test('M13: with no level yet the leave takes the CSS default (120 ms plus 30)', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(320, null);
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }))));
  h.P.onBus(stat(view(null, [], 'none')));
  tick(149);
  assert.equal(badgesNow().length, 1);
  tick(1);
  assert.equal(badgesNow().length, 0);
});

test('M13: a render with the same order moves no badge and no corner', () => {
  const h = harness(500);
  h.P.applyTheme(THEME('full'));
  h.P.onBus(bind());
  h.P.onBus(stat(view(chipFor('tackled', { tackle: 'scramble' }), ['attack', 'miningStopped'])));
  const moves: string[] = [];
  const orig = FakeEl.prototype.insertBefore;
  FakeEl.prototype.insertBefore = function (this: FakeEl, c: FakeEl, ref: FakeEl | null) { moves.push(c.attrs.get('data-t') ?? c.className); return orig.call(this, c, ref); };
  try {
    h.P.onResize();
    h.P.onBus({ t: 'bhover', overlayKey: KEY, hover: true });
    h.P.onBus(stat(view(chipFor('tackled', { tackle: 'disruption' }), ['attack', 'miningStopped'])));
  } finally { FakeEl.prototype.insertBefore = orig; }
  assert.deepEqual(moves, []);
});

// ---- the frame layer: the ring over the thumbnail (2026-11-26) ---------------------------------------------------------------------------------------
const state = (activeWindowId: number | null, hidden = false): Any => ({ t: 'state', activeWindowId, hidden });
const bindWin = (windowId: number | null, key: string = KEY): Any => ({ t: 'bind', overlayKey: key, windowId, name: null });
const sel = (selected: boolean, key: string = KEY): Any => ({ t: 'selection', overlayKey: key, selected });
const flagOf = (n: string): string | null => frame()!.getAttribute(n);

test('frame: an unbound page has no ring; a bound one has the ring with the hook, the highlight colour and width, and nothing else set', () => {
  const h = harness();
  assert.equal(frame(), undefined, 'unbound: no ring');
  h.P.onBus(bind());
  const f = frame()!;
  assert.equal(f.getAttribute('data-t'), 'bframe');
  assert.equal(f.vars.get('--mc-hl-width'), `${defaultProfile('p0', 'Default').highlight.width}px`);
  assert.equal(f.vars.get('--mc-hl-color'), defaultProfile('p0', 'Default').highlight.color);
  for (const a of ['data-active', 'data-hover', 'data-selected', 'data-level', 'data-hl']) assert.equal(f.hasAttribute(a), false, a);
  assert.equal(kids().length, 0, 'no status, no corner');
});

test('frame: active is the bound window equal to the active window; a width and per-character colour follow the profile', () => {
  const h = harness();
  const p = defaultProfile('p0', 'Default');
  p.highlight.width = 5; p.highlight.perChar = { [KEY]: '#112233' };
  h.P.onBus({ t: 'config', profile: p, settings: {}, skipped: [] });
  h.P.onBus(bind());
  h.P.onBus(bindWin(9)); h.P.onBus(state(4));
  assert.equal(frame()!.hasAttribute('data-active'), false);
  h.P.onBus(state(9));
  assert.equal(flagOf('data-active'), '1');
  assert.equal(frame()!.vars.get('--mc-hl-width'), '5px');
  assert.equal(frame()!.vars.get('--mc-hl-color'), '#112233');
  h.P.onBus(state(null));
  assert.equal(frame()!.hasAttribute('data-active'), false);
  h.P.onBus(bindWin(null)); h.P.onBus(state(null));
  assert.equal(frame()!.hasAttribute('data-active'), false, 'an unbound window is never active');
});

test('frame: a bind that arrives before our bbind is remembered; a bind for another key does not make us active', () => {
  const h = harness();
  h.P.onBus(bindWin(9)); h.P.onBus(state(9)); h.P.onBus(sel(true));
  h.P.onBus(bind());
  assert.equal(flagOf('data-active'), '1');
  assert.equal(flagOf('data-selected'), '1');
  h.P.onBus(bindWin(3, KEYS[1])); h.P.onBus(sel(false, KEYS[1]));
  assert.equal(flagOf('data-active'), '1');
  assert.equal(flagOf('data-selected'), '1');
});

test('frame: hover, selected and the highlight switch (data-hl=0 only when off) are drawn from the bus', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus({ t: 'bhover', overlayKey: KEY, hover: true });
  h.P.onBus(sel(true));
  assert.equal(flagOf('data-hover'), '1');
  assert.equal(flagOf('data-selected'), '1');
  h.P.onBus({ t: 'bhover', overlayKey: KEY, hover: false });
  h.P.onBus(sel(false));
  assert.equal(frame()!.hasAttribute('data-hover'), false);
  assert.equal(frame()!.hasAttribute('data-selected'), false);
  const off = defaultProfile('p0', 'Default'); off.highlight.on = false;
  h.P.onBus({ t: 'config', profile: off, settings: {}, skipped: [] });
  assert.equal(flagOf('data-hl'), '0');
  h.P.onBus({ t: 'config', profile: defaultProfile('p0', 'Default'), settings: {}, skipped: [] });
  assert.equal(frame()!.hasAttribute('data-hl'), false);
});

test('frame: a frame-only status (no chip) sets the level and draws no corner; level none clears it', () => {
  const h = harness();
  h.P.onBus(bind());
  h.P.onBus(stat(view(null, [], 'attention')));
  assert.equal(flagOf('data-level'), 'attention');
  assert.equal(kids().length, 0);
  h.P.onBus(stat(view(chipFor('tackled'), [], 'alert')));
  assert.equal(flagOf('data-level'), 'alert');
  assert.equal(kids().length, 1);
  h.P.onBus(stat(view(null, [], 'none')));
  assert.equal(frame()!.hasAttribute('data-level'), false);
});

test('frame: an unavailable slot keeps its ring and level; a closed slot has no active ring and no level, and keeps hover and selection', () => {
  const h = harness();
  h.P.onBus(bind()); h.P.onBus(bindWin(9)); h.P.onBus(state(9)); h.P.onBus(sel(true));
  h.P.onBus(stat(view(chipFor('tackled'))));
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'unavailable' });
  assert.equal(flagOf('data-active'), '1');
  assert.equal(flagOf('data-level'), 'alert');
  assert.equal(flagOf('data-state'), 'unavailable');
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'closed' });
  assert.equal(frame()!.hasAttribute('data-active'), false);
  assert.equal(frame()!.hasAttribute('data-level'), false);
  assert.equal(flagOf('data-selected'), '1');
  h.P.onBus({ t: 'bslot', overlayKey: KEY, state: 'live' });
  assert.equal(flagOf('data-active'), '1');
  assert.equal(flagOf('data-level'), 'alert');
});

test('frame: the ring stays in the page across renders (one node) and comes first, before the corners', () => {
  const h = harness();
  h.P.onBus(bind());
  const f = frame()!;
  h.P.onBus(stat(view(chipFor('tackled'))));
  h.P.onBus(stat(view(chipFor('tackled'), ['attack'])));
  assert.equal(frame(), f);
  assert.equal(root.children[0], f);
  h.P.onBus(stat(view(null, [], 'none')));
  assert.equal(frame(), f);
});

test('frame: the memo of binds is bounded', () => {
  const h = harness();
  for (let i = 0; i < 300; i++) h.P.onBus(bindWin(i, `login:${i}`));
  assert.ok(h.P.binds.size <= 128);
});
