import { test } from 'node:test';
import assert from 'node:assert/strict';
import { motionOf, renderAnchor, bandHeight, bandShown, chromeOf, inkFor, themeVars, slotOpacity, hlColor, zoomedOverlay, displayName, bandBackground, canZoom, staleDelay, STALE_MS, statusDraw, ENGAGED_TITLE } from '../src/logic/overlayview.js';
import { slotRect } from '../src/logic/geometry.js';
import { defaultProfile } from '../src/logic/profile.js';
import { KEYS } from './fixtures.js';
import type { Anchor9, Rect, StatusLook } from '../src/logic/types.js';
import type { BusStatus } from '../src/bus.js';
import { CHIP_LEVEL } from '../src/vendor/gamelog-state/index.js';
import type { Chip, ChipId } from '../src/vendor/gamelog-state/index.js';

const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const ALL: Anchor9[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];

test('renderAnchor: stored l, c, r render as bl, b, br, the six stay', () => {
  assert.deepEqual(ALL.map(renderAnchor), ['tl', 't', 'tr', 'bl', 'b', 'br', 'bl', 'b', 'br']);
});

test('bandHeight is ceil(px * 1.2) + 2 * pad, pad 3 normal and 1 compact (the board values)', () => {
  assert.equal(bandHeight(14, 'normal'), 23);
  assert.equal(bandHeight(12, 'normal'), 21);
  assert.equal(bandHeight(20, 'normal'), 30);
  assert.equal(bandHeight(13, 'normal'), 22);
  assert.equal(bandHeight(18, 'normal'), 28);
  assert.equal(bandHeight(14, 'compact'), 19);
  assert.equal(bandHeight(12, 'compact'), 17);
  assert.equal(bandHeight(20, 'compact'), 26);
});

test('bandShown: label.show, a skipped character, or an unavailable/closed slot', () => {
  assert.equal(bandShown(true, false, 'live'), true);
  assert.equal(bandShown(false, false, 'live'), false);
  assert.equal(bandShown(false, true, 'live'), true); // the skip marker shows with the label off
  assert.equal(bandShown(false, false, 'unavailable'), true);
  assert.equal(bandShown(false, false, 'closed'), true);
});

test('chromeOf: no border (the highlight is inset over the picture), the band sits at the side the anchor names', () => {
  const p = defaultProfile('p1', 'P'); // label tl, 14 px
  assert.deepEqual(chromeOf(p, 'normal', false, 'live'), { label: 23, at: 'top', anchor: 'tl', shown: true });
  p.label.anchor = 'r';
  assert.deepEqual(chromeOf(p, 'normal', false, 'live'), { label: 23, at: 'bottom', anchor: 'br', shown: true });
  p.label.show = false;
  assert.deepEqual(chromeOf(p, 'normal', false, 'live'), { label: 0, at: 'bottom', anchor: 'br', shown: false });
  assert.equal(chromeOf(p, 'compact', true, 'live').label, 19);
  p.highlight.width = 6;
  assert.equal('border' in chromeOf(p, 'normal', false, 'live'), false);
});

test('slotRect(chromeOf) is identical for highlight widths 1-6 and for the highlight off: no space is reserved', () => {
  for (const look of ['chip', 'strip', 'badges'] as const) {
    const p = defaultProfile('p1', 'P'); p.look = look;
    p.highlight.on = false;
    const off = slotRect(SZ, chromeOf(p, 'normal', false, 'live'));
    p.highlight.on = true;
    for (const w of [1, 2, 3, 4, 5, 6]) {
      p.highlight.width = w;
      assert.deepEqual(slotRect(SZ, chromeOf(p, 'normal', false, 'live')), off, `${look} ${w}`);
    }
  }
});

test('chromeOf feeds slotRect: a top band moves the slot down, a bottom band does not', () => {
  const p = defaultProfile('p1', 'P');
  assert.deepEqual(slotRect({ width: 320, height: 180 }, chromeOf(p, 'normal', false, 'live')), R(0, 23, 320, 157));
  p.label.anchor = 'b';
  assert.deepEqual(slotRect({ width: 320, height: 180 }, chromeOf(p, 'normal', false, 'live')), R(0, 0, 320, 157));
});

test('inkFor picks white or the background by contrast against own; bad input gives null', () => {
  assert.equal(inkFor('#1e66f5', '#eff1f5'), '#ffffff');
  assert.equal(inkFor('#f9e2af', '#1e1e2e'), '#1e1e2e');
  assert.equal(inkFor('#4aa3ff', '#0d1017'), '#0d1017');
  assert.equal(inkFor('nope', '#000000'), null);
  assert.equal(inkFor('#ffffff', 'x'), null);
});

test('themeVars maps ThemeInfo 1:1, the radius with its unit', () => {
  const v = themeVars({
    id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full', radius: 2,
    colors: { window: '#010101', background: '#020202', surface: '#030303', raised: '#040404', line: '#050505', text: '#060606', textMuted: '#070707', textDim: '#080808', ok: '#090909', warn: '#0a0a0a', bad: '#0b0b0b', own: '#4aa3ff' },
    fonts: { display: 'D', body: 'B', mono: 'M' },
  });
  assert.deepEqual(v, {
    '--mc-window': '#010101', '--mc-bg': '#020202', '--mc-surface': '#030303', '--mc-raised': '#040404', '--mc-line': '#050505', '--mc-text': '#060606',
    '--mc-text-muted': '#070707', '--mc-text-dim': '#080808', '--mc-ok': '#090909', '--mc-warn': '#0a0a0a', '--mc-bad': '#0b0b0b', '--mc-own': '#4aa3ff',
    '--mc-radius': '2px', '--mc-font-display': 'D', '--mc-font-body': 'B', '--mc-font-mono': 'M', '--mc-pri-ink': '#020202',
  });
});

test('slotOpacity: the profile value while inactive, 1 while active or hovered', () => {
  assert.equal(slotOpacity(0.5, false, false), 0.5);
  assert.equal(slotOpacity(0.5, true, false), 1);
  assert.equal(slotOpacity(0.5, false, true), 1);
  assert.equal(slotOpacity(0.05, false, false), 0.2); // the host range 0.2 to 1
  assert.equal(slotOpacity(NaN, false, false), 1);
});

test('hlColor: the per-character colour, else the profile colour', () => {
  const p = defaultProfile('p1', 'P');
  p.highlight.perChar = { [KEYS[0]]: '#ff0000' };
  assert.equal(hlColor(p, KEYS[0]), '#ff0000');
  assert.equal(hlColor(p, KEYS[1]), p.highlight.color);
  assert.equal(hlColor(p, 'login:1'), p.highlight.color);
});

test('displayName: the bound name, "Login N" for a login spot without one, nothing otherwise', () => {
  assert.equal(displayName('login:2', null), 'Login 2');
  assert.equal(displayName('login:2', 'x'), 'x');
  assert.equal(displayName(KEYS[0], null), '');
  assert.equal(displayName(KEYS[0], 'Mira'), 'Mira');
});

const chrome = { label: 23, at: 'bottom' as const, anchor: 'b' as const, shown: true };
const disp = R(0, 0, 1920, 1080);

test('zoomedOverlay grows the slot about its anchor and wraps the same chrome around it', () => {
  const base = R(500, 400, 320, 180);
  const z = zoomedOverlay(base, 2, 'c', { width: 4000, height: 3000 }, disp, chrome)!;
  const s0 = slotRect(base, chrome), s1 = slotRect(z, chrome);
  assert.equal(s1.width, s0.width * 2);
  assert.equal(s1.height, s0.height * 2);
  assert.equal(z.x + s1.x + s1.width / 2, base.x + s0.x + s0.width / 2); // the centre stays
});

test('zoomedOverlay never makes the slot larger than the window, nor the overlay leave the display', () => {
  const z = zoomedOverlay(R(1700, 900, 200, 120), 10, 'br', { width: 400, height: 300 }, disp, chrome)!;
  const s = slotRect(z, chrome);
  assert.ok(s.width <= 400 && s.height <= 300, JSON.stringify(s));
  assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.width <= 1920 && z.y + z.height <= 1080, JSON.stringify(z));
});

test('zoomedOverlay with a top band keeps the band at the top', () => {
  const top = { ...chrome, at: 'top' as const, anchor: 'tl' as const };
  const base = R(500, 400, 320, 180);
  const z = zoomedOverlay(base, 2, 'tl', { width: 4000, height: 3000 }, disp, top)!;
  assert.equal(z.x, base.x);
  assert.equal(z.y, base.y);
  assert.equal(slotRect(z, top).height, slotRect(base, top).height * 2);
});

test('zoomedOverlay: a window no bigger than the slot, or bad input, gives the base back', () => {
  const base = R(500, 400, 320, 180);
  const s = slotRect(base, chrome);
  assert.deepEqual(zoomedOverlay(base, 2, 'c', { width: s.width, height: s.height }, disp, chrome), base);
  assert.deepEqual(zoomedOverlay(base, NaN, 'c', { width: 800, height: 600 }, disp, chrome), base);
  assert.deepEqual(zoomedOverlay(base, 2, 'c', { width: 0, height: 0 }, disp, chrome), base);
});

test('canZoom: only with the setting on, and not for an overlay that has no slot', () => {
  assert.equal(canZoom(true, true), true);
  assert.equal(canZoom(false, true), false);
  assert.equal(canZoom(true, false), false);
});

test('staleDelay: a timer only for a drag whose cursor is off the slot', () => {
  assert.equal(staleDelay(true, false), STALE_MS);
  assert.equal(staleDelay(true, true), null);
  assert.equal(staleDelay(false, false), null);
  assert.equal(staleDelay(false, true), null);
});

test('bandBackground: rgba strings for the rest and the hover state; hover is 8 points more, capped at 100', () => {
  assert.deepEqual(bandBackground('#04060a', 92), { rest: 'rgba(4,6,10,0.92)', hover: 'rgba(4,6,10,1)' });
  assert.deepEqual(bandBackground('#ff8000', 50), { rest: 'rgba(255,128,0,0.5)', hover: 'rgba(255,128,0,0.58)' });
  assert.deepEqual(bandBackground('#ffffff', 100), { rest: 'rgba(255,255,255,1)', hover: 'rgba(255,255,255,1)' });
  assert.deepEqual(bandBackground('#ffffff', 95), { rest: 'rgba(255,255,255,0.95)', hover: 'rgba(255,255,255,1)' });
});

test('bandBackground: 0 is fully transparent at rest and on hover', () => {
  assert.deepEqual(bandBackground('#123456', 0), { rest: 'rgba(18,52,86,0)', hover: 'rgba(18,52,86,0)' });
});

test('bandBackground: a bad colour or percentage falls back to the defaults', () => {
  assert.deepEqual(bandBackground('red', 92), bandBackground('#04060a', 92));
  assert.deepEqual(bandBackground('#04060a', NaN), bandBackground('#04060a', 92));
  assert.deepEqual(bandBackground('#04060a', 250), bandBackground('#04060a', 100));
  assert.deepEqual(bandBackground('#04060a', -5), bandBackground('#04060a', 0));
  assert.deepEqual(bandBackground('#04060a', 33.4), bandBackground('#04060a', 33));
});

// ---- statusDraw: what of a status message the overlay draws ----------------------------------------------------------------------------------------
const NOW = 5_000_000;
const chipOf = (id: ChipId, extra: Partial<Chip> = {}): Chip => ({ id, level: CHIP_LEVEL[id], since: NOW - 5_000, ...extra });
const tackled = chipOf('tackled', { tackle: 'scramble' });
const viewOf = (c: Chip | null, frame: BusStatus['frame'], more: ChipId[] = []): BusStatus => ({ level: c ? c.level : 'none', frame, chip: c, more, late: false });
const draw = (v: BusStatus | null, labelShow: boolean, skip: boolean, state: 'live' | 'unavailable' | 'closed', look: StatusLook = 'chip') => {
  const p = defaultProfile('p', 'P');
  p.label.show = labelShow; p.look = look;
  return statusDraw(v, chromeOf(p, 'normal', skip, state), labelShow, state, NOW, look);
};

test('statusDraw: band shown and live: the chip is drawn, the level is the frame, the chip carries the title (the root none)', () => {
  const d = draw(viewOf(tackled, 'alert', ['attack']), true, false, 'live');
  assert.equal(d.chip, tackled);
  assert.equal(d.level, 'alert');
  assert.equal(d.title, '');
  assert.equal(d.chipTitle, 'Warp scrambled. This ship cannot warp or use a microwarpdrive.\nAlso: Under attack.');
});

test('statusDraw: no view, or frame none: no level, no chip, no title', () => {
  assert.deepEqual(draw(null, true, false, 'live'), { level: null, chip: null, title: '', chipTitle: '', more: 0 });
  const d = draw(viewOf(chipOf('miningActive', { expectedMs: 94_000 }), 'none'), true, false, 'live');
  assert.equal(d.level, null);
  assert.equal(d.chip?.id, 'miningActive');
});

test('statusDraw: band hidden (label off, not skipped, live): no chip, the level stays, the root carries the tooltip', () => {
  const d = draw(viewOf(tackled, 'alert'), false, false, 'live');
  assert.equal(d.chip, null);
  assert.equal(d.level, 'alert');
  assert.equal(d.title, 'Warp scrambled. This ship cannot warp or use a microwarpdrive.');
});

test('statusDraw: a band kept only for the skip marker draws no chip', () => {
  const d = draw(viewOf(chipOf('miningStopped', { reason: 'HoldFull' }), 'attention'), false, true, 'live');
  assert.equal(d.chip, null);
  assert.equal(d.level, 'attention');
  assert.equal(d.title, 'Mining stopped: the ore hold is full.');
});

test('statusDraw: unavailable keeps the level and the title, draws no chip', () => {
  const d = draw(viewOf(chipOf('attack', { dpsIn: 120 }), 'alert'), true, false, 'unavailable');
  assert.equal(d.chip, null);
  assert.equal(d.level, 'alert');
  assert.equal(d.title, 'Taking 120 HP/s of damage.');
});

test('statusDraw: closed drops the level and the title, draws no chip', () => {
  assert.deepEqual(draw(viewOf(tackled, 'alert', ['attack']), true, false, 'closed'), { level: null, chip: null, title: '', chipTitle: '', more: 0 });
});

test('statusDraw: engaged combat without a chip: the frame is attention and the root says why', () => {
  const d = draw(viewOf(null, 'attention'), true, false, 'live');
  assert.equal(d.level, 'attention');
  assert.equal(d.chip, null);
  assert.equal(d.title, ENGAGED_TITLE);
  assert.equal(ENGAGED_TITLE, 'Taking damage below the Under attack threshold.');
  assert.equal(draw(viewOf(null, 'attention'), false, false, 'live').title, ENGAGED_TITLE);
});

test('statusDraw: label on and the character skipped: the chip is drawn after the skip mark', () => {
  assert.equal(draw(viewOf(tackled, 'alert'), true, true, 'live').chip, tackled);
});

// Status looks: geometry per look.
const SZ = { width: 320, height: 180 };
test('Chip geometry is pinned: label on 320x157, label off 320x180', () => {
  const p = defaultProfile('p1', 'P');
  assert.deepEqual(slotRect(SZ, chromeOf(p, 'normal', false, 'live')), R(0, 23, 320, 157));
  p.label.show = false;
  assert.deepEqual(slotRect(SZ, chromeOf(p, 'normal', false, 'live')), R(0, 0, 320, 180));
});

test('bandShown: Strip always shows the band, Chip and Badges follow the old rule', () => {
  assert.equal(bandShown(false, false, 'live', 'strip'), true);
  assert.equal(bandShown(false, false, 'live', 'chip'), false);
  assert.equal(bandShown(false, false, 'live', 'badges'), false);
  assert.equal(bandShown(true, false, 'live', 'badges'), true);
  assert.equal(bandShown(false, false, 'live'), false); // the look defaults to chip
});

test('Strip: one combined band, also with the label off; the slot is the size of Chip with the label on', () => {
  const p = defaultProfile('p1', 'P'); p.look = 'strip';
  for (const show of [true, false]) {
    p.label.show = show;
    assert.deepEqual(chromeOf(p, 'normal', false, 'live'), { label: 23, at: 'top', anchor: 'tl', shown: true }, String(show));
    assert.deepEqual(slotRect(SZ, chromeOf(p, 'normal', false, 'live')), R(0, 23, 320, 157), String(show));
  }
  p.label.anchor = 'br';
  assert.deepEqual(slotRect(SZ, chromeOf(p, 'normal', false, 'live')), R(0, 0, 320, 157));
  for (const [a, b] of [['l', 'bl'], ['c', 'b'], ['r', 'br']] as const) { p.label.anchor = a; assert.equal(chromeOf(p, 'normal', false, 'live').anchor, b); }
});

test('Strip: skip marker and the unavailable/closed states keep the band shown', () => {
  const p = defaultProfile('p1', 'P'); p.look = 'strip'; p.label.show = false;
  for (const [skip, state] of [[true, 'live'], [false, 'unavailable'], [false, 'closed']] as const) {
    const c = chromeOf(p, 'normal', skip, state); assert.equal(c.shown, true); assert.equal(c.label, 23);
  }
});

test('Strip on the smallest thumbnail with the largest label: slot 192x44 with no border, never under 16x9', () => {
  const p = defaultProfile('p1', 'P'); p.look = 'strip'; p.label.px = 48; p.highlight.width = 2;
  const small = { width: 192, height: 108 };
  assert.equal(chromeOf(p, 'normal', false, 'live').label, 64);
  const s = slotRect(small, chromeOf(p, 'normal', false, 'live'));
  assert.equal(s.width, 192); assert.equal(s.height, 44);
  p.highlight.width = 6;
  const s6 = slotRect(small, chromeOf(p, 'normal', false, 'live'));
  assert.ok(s6.width >= 16 && s6.height >= 9, JSON.stringify(s6));
});

test('Strip caps the band so the slot on the smallest thumbnail keeps 16x9 (an unvalidated huge label cannot break it)', () => {
  const p = defaultProfile('p1', 'P'); p.look = 'strip'; p.label.px = 400; p.highlight.width = 6;
  const s = slotRect({ width: 192, height: 108 }, chromeOf(p, 'normal', false, 'live'));
  assert.ok(s.width >= 16 && s.height >= 9, JSON.stringify(s));
  p.look = 'chip'; // Chip is not capped (regression: unchanged)
  assert.equal(chromeOf(p, 'normal', false, 'live').label, bandHeight(400, 'normal'));
});

test('Badges geometry is identical to Chip', () => {
  const a = defaultProfile('p1', 'P'), b = defaultProfile('p1', 'P'); b.look = 'badges';
  for (const show of [true, false]) {
    a.label.show = b.label.show = show;
    assert.deepEqual(chromeOf(b, 'normal', false, 'live'), chromeOf(a, 'normal', false, 'live'));
  }
});

test('zoomedOverlay with Strip chrome keeps the whole overlay on the display', () => {
  const p = defaultProfile('p1', 'P'); p.look = 'strip'; p.label.show = false;
  const display = R(0, 0, 800, 600);
  const z = zoomedOverlay(R(700, 500, 320, 180), 2, 'c', { width: 1920, height: 1080 }, display, chromeOf(p, 'normal', false, 'live'));
  assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.width <= 800 && z.y + z.height <= 600, JSON.stringify(z));
});

// Status looks: the view model per look.
test('statusDraw Chip: the result gains only `more: 0` and is the same with the look argument left out', () => {
  const v = viewOf(tackled, 'alert', ['attack']);
  const p = defaultProfile('p', 'P');
  assert.deepEqual(statusDraw(v, chromeOf(p, 'normal', false, 'live'), true, 'live', NOW), draw(v, true, false, 'live', 'chip'));
  assert.equal(draw(v, true, false, 'live', 'chip').more, 0);
});

test('statusDraw Strip: the segment is drawn in a live state whatever labelShow says; more counts the other chips', () => {
  const v = viewOf(tackled, 'alert', ['attack', 'jammed']);
  for (const labelShow of [true, false]) {
    const d = draw(v, labelShow, false, 'live', 'strip');
    assert.equal(d.chip, tackled); assert.equal(d.level, 'alert'); assert.equal(d.title, ''); assert.equal(d.more, 2);
    assert.equal(d.chipTitle, 'Warp scrambled. This ship cannot warp or use a microwarpdrive.\nAlso: Under attack, Jammed.');
  }
  assert.equal(draw(viewOf(tackled, 'alert'), false, true, 'live', 'strip').chip, tackled); // skip marker: the band is shown anyway
});

test('statusDraw Strip: not live draws no segment, the root title carries the status, closed drops everything', () => {
  const v = viewOf(chipOf('attack', { dpsIn: 120 }), 'alert');
  const u = draw(v, true, false, 'unavailable', 'strip');
  assert.equal(u.chip, null); assert.equal(u.level, 'alert'); assert.equal(u.title, 'Taking 120 HP/s of damage.'); assert.equal(u.more, 0);
  assert.deepEqual(draw(v, true, false, 'closed', 'strip'), { level: null, chip: null, title: '', chipTitle: '', more: 0 });
});

test('statusDraw Strip: no view, frame none and engaged-only follow the Chip rules', () => {
  assert.deepEqual(draw(null, true, false, 'live', 'strip'), { level: null, chip: null, title: '', chipTitle: '', more: 0 });
  const e = draw(viewOf(null, 'attention'), false, false, 'live', 'strip');
  assert.equal(e.level, 'attention'); assert.equal(e.chip, null); assert.equal(e.title, ENGAGED_TITLE);
  const m = draw(viewOf(chipOf('miningActive', { expectedMs: 94_000 }), 'none'), true, false, 'live', 'strip');
  assert.equal(m.level, null); assert.equal(m.chip?.id, 'miningActive');
});

test('statusDraw Badges: the thumbnail draws no chip, the root title carries the status, the level is unchanged', () => {
  const v = viewOf(tackled, 'alert', ['attack']);
  for (const labelShow of [true, false]) {
    const d = draw(v, labelShow, false, 'live', 'badges');
    assert.equal(d.chip, null); assert.equal(d.level, 'alert'); assert.equal(d.more, 0);
    assert.equal(d.title, 'Warp scrambled. This ship cannot warp or use a microwarpdrive.\nAlso: Under attack.');
  }
  assert.equal(draw(viewOf(null, 'attention'), true, false, 'live', 'badges').title, ENGAGED_TITLE);
  assert.equal(draw(v, true, false, 'closed', 'badges').level, null);
});

// ---- group A helpers ----
import { zoomAnchorOf, placeholderOf, outlineOf } from '../src/logic/overlayview.js';
import { OUTLINE_DEFAULT } from '../src/logic/limits.js';
test('zoomAnchorOf prefers the character anchor, else the profile one', () => {
  const p = defaultProfile('p1', 'x'); p.zoomAnchor = 'br'; p.zoomAnchors = { [KEYS[0]]: 'tl' };
  assert.equal(zoomAnchorOf(p, KEYS[0]), 'tl'); assert.equal(zoomAnchorOf(p, KEYS[1]), 'br'); assert.equal(zoomAnchorOf(p, 'login:1'), 'br');
  delete p.zoomAnchors; assert.equal(zoomAnchorOf(p, KEYS[0]), 'br');
});
test('placeholderOf: none, per character, all (login keys too)', () => {
  const p = defaultProfile('p1', 'x');
  assert.equal(placeholderOf(p, KEYS[0]), null);
  p.placeholder = { all: false, color: '#0b0f16', chars: { [KEYS[0]]: '#112233' } };
  assert.equal(placeholderOf(p, KEYS[0]), '#112233'); assert.equal(placeholderOf(p, KEYS[1]), null); assert.equal(placeholderOf(p, 'login:1'), null);
  p.placeholder.all = true; p.placeholder.color = '#445566';
  assert.equal(placeholderOf(p, KEYS[0]), '#112233', 'the character own colour wins over all'); assert.equal(placeholderOf(p, KEYS[1]), '#445566'); assert.equal(placeholderOf(p, 'login:1'), '#445566');
  p.placeholder.all = false; assert.equal(placeholderOf(p, KEYS[1]), null);
});
test('outlineOf: null without width, else width and colour', () => {
  const p = defaultProfile('p1', 'x');
  assert.equal(outlineOf(p), null);
  p.label.outlineWidth = 0; assert.equal(outlineOf(p), null);
  p.label.outlineWidth = 2; assert.deepEqual(outlineOf(p), { width: 2, color: OUTLINE_DEFAULT.color });
  p.label.outlineColor = '#ff0000'; assert.deepEqual(outlineOf(p), { width: 2, color: '#ff0000' });
});

test('motionOf: the resolved level of ThemeInfo, anything else reads as no level (the page then follows the system setting)', () => {
  const th = (motion: unknown): never => ({ motion } as never);
  assert.equal(motionOf(th('full')), 'full');
  assert.equal(motionOf(th('reduced')), 'reduced');
  assert.equal(motionOf(th('off')), 'off');
  assert.equal(motionOf(th('fast')), null);
  assert.equal(motionOf(th(undefined)), null);
  assert.equal(motionOf(th(1)), null);
});
