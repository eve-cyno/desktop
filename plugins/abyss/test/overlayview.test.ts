import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OverlayView } from '../src/pages/overlayview.js';
import type { HudModel, HudRow } from '../src/logic/view.js';
import type { ToMain } from '../src/logic/bus.js';
import { asDoc, FDoc, FEl } from './fakedom.js';
import { stripComments } from './nonode.js';

const row = (o: Partial<HudRow> = {}): HudRow => ({
  typeId: 47847, name: 'Sparkneedle Tessella', state: 'active', band: { key: 'last', word: 'Kill last' },
  count: { shown: 4, max: 5, text: 'x4 of 5' }, chips: [{ k: 'rr', label: 'RR', title: 'Remote repair' }, { k: 'damp', label: 'DAMP', title: 'Sensor dampener' }],
  damage: 'deals EM, 25 dps', weak: { text: 'weak: explosive', type: 'explosive' }, ramp: 'ramps to +50 %', ...o,
});
const room = (rows: HudRow[] = [row(), row({ typeId: 47849, name: 'Strikeneedle Tessella', state: 'quiet', count: { shown: 1, max: 1, text: 'x1' }, chips: [], ramp: null })], o: Partial<HudModel> = {}): HudModel => ({
  state: 'room', room: { n: 1, mode: 'auto' }, tierChip: { text: 'T4 Raging, Firestorm', set: true },
  weatherLine: 'Firestorm: thermal resist -50 or 70 % for everyone. Deal thermal damage.', partial: null, empty: null, rows, ...o,
});
const nolog = (): HudModel => ({ state: 'nolog', room: null, tierChip: { text: 'Tier and weather not set', set: false }, weatherLine: null, partial: null, rows: [], empty: { title: 'No game log found', body: 'Check the log folder.' } });
const waiting = (): HudModel => ({ state: 'waiting', room: { n: 3, mode: 'manual' }, tierChip: { text: 'T4 Raging, Dark', set: true }, weatherLine: 'Dark: turret range.', partial: null, rows: [], empty: { title: 'Waiting for the first volley', body: 'Room 3 was started by you.' } });

function rig(): { doc: FDoc; root: FEl; view: OverlayView; posted: ToMain[] } {
  const doc = new FDoc(), root = doc.createElement('div'), posted: ToMain[] = [];
  root.setAttribute('class', 'ab-ov'); root.setAttribute('data-t', 'overlay');
  return { doc, root, posted, view: new OverlayView(asDoc(doc), root as never, () => doc.visibilityState !== 'hidden', (m) => posted.push(m)) };
}
const cfg = (view: OverlayView, density: 'normal' | 'compact' = 'normal', opacity = 100): void => view.setConfig({ density, scheme: 'dark', opacity });
const rowsOf = (root: FEl): FEl[] => root.querySelectorAll('[data-t="row"]');
const t = (e: FEl, sel: string): FEl => { const x = e.querySelector(sel); assert.ok(x, sel); return x; };
const text = (e: FEl, sel: string): string => t(e, sel).textContent;
const rootKids = (root: FEl): Array<string | null> => root.children.map((c) => c.getAttribute('data-t'));

test('one row element per type id, built as the board markup (H1)', () => {
  const { root, view } = rig();
  cfg(view);
  view.setModel(room());
  assert.equal(root.getAttribute('data-state'), 'room');
  assert.equal(root.getAttribute('data-density'), 'normal');
  assert.equal(root.getAttribute('data-scheme'), 'dark');
  assert.equal(root.getAttribute('role'), 'group');
  assert.equal(root.getAttribute('aria-label'), 'Abyss overlay');
  assert.deepEqual(rootKids(root), ['header', 'weather-line', 'list']);
  assert.equal(text(root, '[data-t="header"] .ab-ttl'), 'Abyss');
  assert.equal(text(root, '[data-t="room"]'), 'Room 1auto');
  assert.equal(t(root, '[data-t="room"]').getAttribute('data-mode'), 'auto');
  assert.equal(text(root, '[data-t="room-mode"]'), 'auto');
  assert.equal(text(root, '[data-t="tier-chip"]'), 'T4 Raging, Firestorm');
  assert.equal(t(root, '[data-t="tier-chip"]').getAttribute('data-set'), '1');
  assert.equal(text(root, '[data-t="weather-line"]'), 'Firestorm: thermal resist -50 or 70 % for everyone. Deal thermal damage.');
  const rs = rowsOf(root);
  assert.equal(rs.length, 2);
  const r = rs[0]!;
  assert.equal(r.getAttribute('class'), 'ab-row'); assert.equal(r.getAttribute('role'), 'listitem');
  assert.equal(r.getAttribute('data-state'), 'active'); assert.equal(r.getAttribute('data-band'), 'last'); assert.equal(r.getAttribute('data-type'), '47847');
  assert.equal(text(r, '[data-t="band"]'), 'Kill last');
  assert.equal(t(r, '[data-t="band"] use').getAttribute('href'), '#ab-i-last');
  assert.equal(text(r, '[data-t="name"]'), 'Sparkneedle Tessella');
  assert.equal(text(r, '[data-t="count"]'), 'x4 of 5');
  assert.equal(text(r, '.ab-of'), ' of 5');
  assert.deepEqual(t(r, '[data-t="chips"]').children.map((c) => [c.getAttribute('class'), c.getAttribute('data-k'), c.getAttribute('title'), c.textContent]),
    [['ab-ew', 'rr', 'Remote repair', 'RR'], ['ab-ew', 'damp', 'Sensor dampener', 'DAMP']]);
  assert.equal(text(r, '[data-t="damage"]'), 'deals EM, 25 dps');
  assert.equal(text(r, '[data-t="weak"]'), 'weak: explosive');
  assert.equal(text(r, '[data-t="ramp"]'), 'ramps to +50 %');
  assert.equal(r.querySelector('[data-t="quiet-hint"]'), null);
  const q = rs[1]!;
  assert.equal(q.getAttribute('data-state'), 'quiet');
  assert.equal(text(q, '[data-t="quiet-hint"]'), 'quiet');
  assert.equal(text(q, '[data-t="name"]'), 'Strikeneedle Tessellaquiet');
  assert.equal(text(q, '[data-t="count"]'), 'x1');
  assert.equal(q.querySelector('.ab-of'), null);
  assert.equal(q.querySelector('[data-t="ramp"]'), null);
  assert.equal(t(q, '[data-t="chips"]').children.length, 0);
});

test('R2: a second message mutates text and attributes in place (node identity kept)', () => {
  const { doc, root, view } = rig();
  cfg(view);
  view.setModel(room());
  const before = rowsOf(root), name = t(before[0]!, '[data-t="name"]'), chip = t(before[0]!, '[data-t="chips"]').children[0]!, list = t(root, '[data-t="list"]');
  view.setModel(room([
    row({ count: { shown: 5, max: 5, text: 'x5' }, state: 'quiet', band: { key: 'first', word: 'Kill first' }, chips: [{ k: 'rr', label: 'RR', title: 'Remote repair' }], ramp: null, weak: { text: 'even resists', type: null } }),
    row({ typeId: 47849, name: 'Strikeneedle Tessella', state: 'active', count: { shown: 1, max: 1, text: 'x1' }, chips: [], ramp: null }),
  ], { room: { n: 2, mode: 'manual' }, tierChip: { text: 'Tier and weather not set', set: false } }));
  assert.deepEqual(rowsOf(root), before, 'the same row elements, same order');
  assert.equal(t(root, '[data-t="list"]'), list);
  assert.equal(t(before[0]!, '[data-t="name"]'), name);
  assert.equal(t(before[0]!, '[data-t="chips"]').children[0], chip, 'the first chip element is kept');
  assert.equal(t(before[0]!, '[data-t="chips"]').children.length, 1);
  const r = before[0]!;
  assert.equal(r.getAttribute('data-state'), 'quiet'); assert.equal(r.getAttribute('data-band'), 'first');
  assert.equal(text(r, '[data-t="band"]'), 'Kill first'); assert.equal(t(r, '[data-t="band"] use').getAttribute('href'), '#ab-i-first');
  assert.equal(text(r, '[data-t="count"]'), 'x5'); assert.equal(r.querySelector('.ab-of'), null);
  assert.equal(text(r, '[data-t="weak"]'), 'even resists');
  assert.equal(r.querySelector('[data-t="ramp"]'), null);
  assert.equal(text(root, '[data-t="room"]'), 'Room 2manual');
  assert.equal(t(root, '[data-t="room"]').getAttribute('data-mode'), 'manual');
  assert.equal(t(root, '[data-t="tier-chip"]').getAttribute('data-set'), '0');
  assert.equal(doc.visibilityState, 'visible');
});

test('a row that turns active again loses its quiet hint; a quiet row gets one', () => {
  const { root, view } = rig();
  cfg(view);
  view.setModel(room([row({ state: 'quiet' })]));
  assert.equal(text(root, '[data-t="quiet-hint"]'), 'quiet');
  view.setModel(room([row({ state: 'active' })]));
  assert.equal(root.querySelector('[data-t="quiet-hint"]'), null);
  assert.equal(text(root, '[data-t="name"]'), 'Sparkneedle Tessella');
  view.setModel(room([row({ state: 'quiet' })]));
  assert.equal(text(root, '[data-t="quiet-hint"]'), 'quiet');
});

test('R2: an identical message writes nothing to the DOM', () => {
  const { doc, view } = rig();
  cfg(view);
  view.setModel(room());
  const w = doc.writes;
  view.setModel(room());
  cfg(view);
  assert.equal(doc.writes, w);
});

test('rows that go away leave; a changed order moves the elements, it does not rebuild them', () => {
  const { root, view } = rig();
  cfg(view);
  const r = (id: number): HudRow => row({ typeId: id, name: `N${String(id)}` });
  view.setModel(room([r(1), r(2), r(3)]));
  const [a, b, c] = rowsOf(root) as [FEl, FEl, FEl];
  view.setModel(room([r(3), r(1)]));
  assert.deepEqual(rowsOf(root), [c, a]);
  assert.equal(b.parent, null);
});

test('R4: hidden, no DOM write; one draw, with the last message only, when shown', () => {
  const { doc, root, view } = rig();
  cfg(view);
  view.setModel(room());
  doc.visibilityState = 'hidden';
  const w = doc.writes;
  view.setModel(room([row({ damage: 'deals EM, 99 dps' })]));
  view.setModel(room([row({ damage: 'deals EM, 111 dps' }), row({ typeId: 5, name: 'Other' })]));
  view.setConfig({ density: 'compact', scheme: 'light', opacity: 100 });
  view.setTheme({ '--ab-bg': '#000' });
  view.flush();
  assert.equal(doc.writes, w, 'nothing while hidden');
  doc.visibilityState = 'visible';
  view.flush();
  assert.equal(rowsOf(root).length, 2);
  assert.equal(text(rowsOf(root)[0]!, '[data-t="damage"]'), 'deals EM, 111 dps');
  assert.equal(root.getAttribute('data-density'), 'compact');
  assert.equal(root.getAttribute('data-scheme'), 'light');
  assert.equal(doc.documentElement.style.getPropertyValue('--ab-bg'), '#000');
  const w2 = doc.writes;
  view.flush();
  assert.equal(doc.writes, w2, 'a second flush draws nothing');
});

test('the bus `state` hidden flag gates the draw like the visibility state', () => {
  const { doc, root, view } = rig();
  cfg(view);
  view.setHidden(true);
  const w = doc.writes;
  view.setModel(room());
  assert.equal(doc.writes, w);
  assert.equal(rowsOf(root).length, 0);
  view.setHidden(false);
  assert.equal(rowsOf(root).length, 2);
});

test('before any model the page draws no frame', () => {
  const { root, view } = rig();
  cfg(view);
  view.flush();
  assert.equal(root.children.length, 0);
});

test('H3 states: nolog and waiting show the empty message, no list; a room shows no empty message', () => {
  const { root, view } = rig();
  cfg(view);
  view.setModel(nolog());
  assert.equal(root.getAttribute('data-state'), 'nolog');
  assert.deepEqual(rootKids(root), ['header', 'empty']);
  assert.equal(text(root, '[data-t="empty"]'), 'No game log foundCheck the log folder.');
  assert.equal(text(root, '[data-t="tier-chip"]'), 'Tier and weather not set');
  assert.equal(root.querySelector('[data-t="room"]'), null);
  view.setModel(waiting());
  assert.equal(root.getAttribute('data-state'), 'waiting');
  assert.deepEqual(rootKids(root), ['header', 'weather-line', 'empty']);
  assert.equal(text(root, '[data-t="room"]'), 'Room 3manual');
  assert.equal(text(root, '[data-t="empty"]'), 'Waiting for the first volleyRoom 3 was started by you.');
  const tier = t(root, '[data-t="tier-chip"]');
  assert.equal(root.querySelector('[data-t="header"]')!.children.at(-1), tier, 'the tier chip stays last in the header');
  view.setModel(room());
  assert.equal(root.querySelector('[data-t="empty"]'), null);
  assert.deepEqual(rootKids(root), ['header', 'weather-line', 'list']);
  assert.equal(rowsOf(root).length, 2);
  assert.equal(t(root, '[data-t="tier-chip"]'), tier, 'the header elements are kept across a state change');
});

test('partial: the strip sits between the weather line and the list, and goes when the flag goes', () => {
  const { root, view } = rig();
  cfg(view);
  view.setModel(room(undefined, { partial: 'Some log lines were dropped. Counts may be low.' }));
  assert.equal(root.getAttribute('data-partial'), '1');
  assert.deepEqual(rootKids(root), ['header', 'weather-line', 'partial', 'list']);
  assert.equal(text(root, '[data-t="partial"]'), 'Some log lines were dropped. Counts may be low.');
  assert.equal(t(root, '[data-t="partial"]').getAttribute('role'), 'status');
  view.setModel(room());
  assert.equal(root.getAttribute('data-partial'), null);
  assert.deepEqual(rootKids(root), ['header', 'weather-line', 'list']);
});

test('no weather line without a weather; the line leaves in place', () => {
  const { root, view } = rig();
  cfg(view);
  view.setModel(room(undefined, { weatherLine: null }));
  assert.deepEqual(rootKids(root), ['header', 'list']);
  view.setModel(room());
  assert.equal(text(root, '[data-t="weather-line"]').startsWith('Firestorm'), true);
});

test('the density attribute follows the config message', () => {
  const { root, view } = rig();
  cfg(view, 'compact');
  view.setModel(room());
  assert.equal(root.getAttribute('data-density'), 'compact');
  cfg(view, 'normal');
  assert.equal(root.getAttribute('data-density'), 'normal');
});

test('text is never HTML: a model string with markup stays one text node, no element appears', () => {
  const { root, view } = rig();
  cfg(view);
  const evil = '<img src=x onerror=alert(1)>';
  view.setModel(room([row({ name: evil, damage: evil, ramp: evil, weak: { text: evil, type: null }, chips: [{ k: 'rr', label: evil, title: evil }] })], { weatherLine: evil, partial: evil, tierChip: { text: evil, set: true } }));
  assert.equal(text(root, '[data-t="name"]'), evil);
  assert.equal(text(root, '[data-t="weather-line"]'), evil);
  assert.equal(root.all().filter((e) => e.tag === 'img').length, 0);
});

test('move off: no edit frame, no data-move, no move hook in the DOM', () => {
  const { root, view } = rig();
  cfg(view);
  view.setModel(room());
  assert.equal(root.getAttribute('data-move'), null);
  for (const q of ['.ab-mv', '.ab-wg', '[data-t="move-bar"]', '[data-t="done"]', '[data-t="width-grip"]']) assert.equal(root.querySelector(q), null, q);
  view.setMove(true, 'left');
  view.setMove(false, 'left');
  assert.equal(root.getAttribute('data-move'), null);
  for (const q of ['.ab-mv', '.ab-wg']) assert.equal(root.querySelector(q), null, `${q} after move off`);
});

test('move on: the board A2 edit frame before the header, the width grip on the side the message names', () => {
  const { root, view } = rig();
  cfg(view);
  view.setModel(room());
  view.setMove(true, 'right');
  assert.equal(root.getAttribute('data-move'), '1');
  const [mv, wg, hd] = root.children as [FEl, FEl, FEl];
  assert.equal(mv.getAttribute('class'), 'ab-mv'); assert.equal(mv.getAttribute('data-t'), 'move-bar');
  assert.deepEqual(mv.children.map((c) => [c.tag, c.getAttribute('class'), c.textContent]), [['span', 'ab-mvl', 'Drag to move'], ['button', 'ab-done', 'Done']]);
  const done = mv.children[1]!;
  assert.equal(done.getAttribute('type'), 'button'); assert.equal(done.getAttribute('data-t'), 'done');
  assert.equal(wg.getAttribute('class'), 'ab-wg'); assert.equal(wg.getAttribute('data-edge'), 'right');
  assert.equal(wg.getAttribute('data-t'), 'width-grip'); assert.equal(wg.getAttribute('aria-hidden'), 'true');
  assert.equal(hd.getAttribute('data-t'), 'header', 'the header follows');
  assert.equal(rowsOf(root).length, 2, 'the content stays');
  view.setMove(true, 'left');
  assert.equal(root.querySelector('.ab-wg')!.getAttribute('data-edge'), 'left');
  assert.equal(root.querySelectorAll('.ab-mv').length, 1, 'one band, not a second');
  // A change of the parts (the empty message, then a room again) keeps the edit frame first.
  view.setModel(waiting());
  assert.deepEqual(rootKids(root).slice(0, 3), ['move-bar', 'width-grip', 'header']);
  view.setModel(room());
  assert.deepEqual(rootKids(root).slice(0, 3), ['move-bar', 'width-grip', 'header']);
  assert.equal(root.querySelectorAll('.ab-mv').length, 1);
});

test('move on and an identical message again: no DOM write', () => {
  const { doc, view } = rig();
  cfg(view);
  view.setModel(room());
  view.setMove(true, 'left');
  const w = doc.writes;
  view.setMove(true, 'left');
  cfg(view);
  assert.equal(doc.writes, w);
});

test('opacity: --ab-alpha on the overlay root from config, written only on change', () => {
  const { doc, root, view } = rig();
  cfg(view, 'normal', 60);
  assert.equal(root.style.getPropertyValue('--ab-alpha'), '60%');
  const w = doc.writes;
  cfg(view, 'normal', 60);
  assert.equal(doc.writes, w);
  cfg(view, 'normal', 100);
  assert.equal(root.style.getPropertyValue('--ab-alpha'), '100%');
});

test('pointer on the band: button-0 down captures and posts start, moves post move, up posts end (screen points, whole)', () => {
  const { root, view, posted } = rig();
  cfg(view);
  view.setModel(room());
  view.setMove(true, 'left');
  const mv = root.querySelector('.ab-mv')!;
  mv.fire('pointermove', { pointerId: 1, screenX: 5, screenY: 5 });
  assert.deepEqual(posted, [], 'no move before a down');
  mv.fire('pointerdown', { button: 2, pointerId: 1, screenX: 5, screenY: 5 });
  assert.deepEqual(posted, [], 'a right button does nothing');
  mv.fire('pointerdown', { button: 0, pointerId: 7, screenX: -1500.4, screenY: 300.6 });
  assert.ok(mv.hasPointerCapture(7), 'captured');
  mv.fire('pointermove', { pointerId: 7, screenX: -1490, screenY: 310 });
  mv.fire('pointerup', { pointerId: 7, screenX: -1490, screenY: 310 });
  mv.fire('lostpointercapture', { pointerId: 7 });
  mv.fire('pointermove', { pointerId: 7, screenX: 0, screenY: 0 });
  assert.deepEqual(posted, [
    { t: 'drag', phase: 'start', what: 'move', sx: -1500, sy: 301 },
    { t: 'drag', phase: 'move', what: 'move', sx: -1490, sy: 310 },
    { t: 'drag', phase: 'end', what: 'move', sx: -1490, sy: 310 },
  ], 'one end only; nothing after it');
});

test('pointer on the width grip posts what: width; pointercancel and lostpointercapture each end a drag', () => {
  const { root, view, posted } = rig();
  cfg(view);
  view.setModel(room());
  view.setMove(true, 'right');
  const wg = root.querySelector('.ab-wg')!;
  wg.fire('pointerdown', { button: 0, pointerId: 3, screenX: 100, screenY: 200 });
  wg.fire('pointermove', { pointerId: 3, screenX: 140, screenY: 200 });
  wg.fire('pointercancel', { pointerId: 3, screenX: 140, screenY: 200 });
  wg.fire('pointerdown', { button: 0, pointerId: 4, screenX: 10, screenY: 20 });
  wg.fire('lostpointercapture', { pointerId: 4, screenX: 12, screenY: 20 });
  assert.deepEqual(posted.map((m) => m.t === 'drag' ? `${m.phase}:${m.what}:${String(m.sx)}` : m.t), ['start:width:100', 'move:width:140', 'end:width:140', 'start:width:10', 'end:width:12']);
});

test('a capture that throws still drags; the Done button posts done and starts no drag', () => {
  const { root, view, posted } = rig();
  cfg(view);
  view.setModel(room());
  view.setMove(true, 'left');
  const mv = root.querySelector('.ab-mv')!, done = root.querySelector('[data-t="done"]')!;
  mv.captureThrows = true;
  mv.fire('pointerdown', { button: 0, pointerId: 1, screenX: 1, screenY: 2 });
  assert.deepEqual(posted, [{ t: 'drag', phase: 'start', what: 'move', sx: 1, sy: 2 }]);
  mv.fire('pointerup', { pointerId: 1, screenX: 1, screenY: 2 });
  posted.length = 0;
  mv.fire('pointerdown', { button: 0, pointerId: 2, screenX: 1, screenY: 2, target: done });
  done.fire('click');
  assert.deepEqual(posted, [{ t: 'done' }]);
});

test('move off mid-drag drops the drag: a later pointer event posts nothing', () => {
  const { root, view, posted } = rig();
  cfg(view);
  view.setModel(room());
  view.setMove(true, 'left');
  const mv = root.querySelector('.ab-mv')!;
  mv.fire('pointerdown', { button: 0, pointerId: 1, screenX: 1, screenY: 2 });
  view.setMove(false, 'left');
  posted.length = 0;
  mv.fire('pointermove', { pointerId: 1, screenX: 5, screenY: 5 });
  mv.fire('pointerup', { pointerId: 1, screenX: 5, screenY: 5 });
  assert.deepEqual(posted, []);
});

test('R1: the overlay page and its view: no requestAnimationFrame, no timer, no innerHTML, no console, no global host read', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'pages');
  for (const f of ['overlay.ts', 'overlayview.ts']) {
    const s = stripComments(readFileSync(join(dir, f), 'utf8'));
    for (const re of [/requestAnimationFrame/, /\bsetInterval\b/, /\bsetTimeout\b/, /\binnerHTML\b/, /\binsertAdjacentHTML\b/, /\bouterHTML\b/, /\bcanvas\b/i, /\banimation\b/i, /\btransition\b/i, /\beveCyno\b/, /\bconsole\b/]) assert.equal(re.test(s), false, `${f}: ${String(re)}`);
  }
  const page = stripComments(readFileSync(join(dir, 'overlay.ts'), 'utf8'));
  assert.match(page, /from '\.\.\/host\.js'/, 'the page reads the host through host.ts');
  assert.match(page, /api\(\)\.theme/, 'the theme is the only host member the page reads');
  assert.equal(/api\(\)\.(?!theme)/.test(page), false, 'no other host member');
  assert.equal(/\bapi\(\)/.test(page.replace(/api\(\)\.theme/g, '')), false, 'api() is used for the theme only');
});
