import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OverlayView, type Draw } from '../src/pages/overlayview.js';
import type { OverlayRow, ToMain } from '../src/logic/bus.js';
import { asDoc, FDoc, FEl, FText } from './fakedom.js';
import { stripComments } from './nonode.js';

const row = (o: Partial<OverlayRow> = {}): OverlayRow => ({
  key: 'k1', label: 'Aldra Venn', state: 'mining', word: 'Mining', cycle: '38 s / 61 s', cycleP: 62, late: false, rate: '1,240',
  holdPct: '~88%', holdNote: '~2 h 08 min', holdP: 88, hull: true, est: true, ...o,
});
function rig(): { doc: FDoc; root: FEl; view: OverlayView; posted: ToMain[] } {
  const doc = new FDoc(), root = doc.createElement('div'), posted: ToMain[] = [];
  root.setAttribute('class', 'mo-ov'); root.setAttribute('data-t', 'overlay');
  return { doc, root, posted, view: new OverlayView(asDoc(doc), root as never, () => doc.visibilityState !== 'hidden', (m) => posted.push(m)) };
}
const cfg = (view: OverlayView, density: 'normal' | 'compact' = 'normal', unit: 'h' | 'min' = 'h', opacity = 100): void => view.setConfig({ density, unit, scheme: 'dark', opacity });
const rowsOf = (root: FEl): FEl[] => root.querySelectorAll('[data-t="row"]');
const t = (e: FEl, sel: string): FEl => { const x = e.querySelector(sel); assert.ok(x, sel); return x; };
const text = (e: FEl, sel: string): string => t(e, sel).textContent;

test('one row element per row key, built as the board markup', () => {
  const { root, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row(), row({ key: 'k2', label: 'Pell Aris', late: true, cycle: '77 s / 61 s' })] });
  const rs = rowsOf(root);
  assert.equal(rs.length, 2);
  const r = rs[0]!;
  assert.equal(r.getAttribute('class'), 'mo-row'); assert.equal(r.getAttribute('role'), 'listitem'); assert.equal(r.getAttribute('data-state'), 'mining');
  assert.equal(text(r, '[data-t="label"]'), 'Aldra Venn');
  assert.equal(text(r, '.mo-st-w'), 'Mining');
  assert.equal(text(r, '.mo-cyc-t'), '38 s / 61 s');
  assert.equal(text(r, '[data-t="rate"]'), '1,240m³/h');
  assert.equal(text(r, '.mo-hold-t'), '~88%~2 h 08 min');
  assert.equal(t(r, '[data-t="hold-bar"]').getAttribute('data-est'), '1');
  assert.equal(t(r, '.mo-cyc-b').querySelector('.mo-cyc-b')?.tag ?? 'i', 'i');
  assert.equal(t(r, '.mo-cyc-b').children[0]!.style.getPropertyValue('--mo-p'), '62%');
  assert.equal(t(r, '[data-t="hold-bar"]').children[0]!.style.getPropertyValue('--mo-p'), '88%');
  assert.equal(r.getAttribute('data-hull'), null);
  assert.equal(r.querySelector('[data-t="late"]'), null);
  const r2 = rs[1]!;
  assert.equal(text(r2, '[data-t="late"]'), 'late');
  assert.equal(text(root, '[data-t="count"]'), '2');
  assert.equal(text(root, '[data-t="columns"]').includes('Last cycle'), true);
  assert.equal(text(root, '[data-t="footer"]'), 'Estimate: skills and rigs are not applied.');
});

test('R2: a second rows message mutates text and attributes in place (node identity kept, nothing rebuilt)', () => {
  const { doc, root, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row(), row({ key: 'k2' })] });
  const before = rowsOf(root), nodes = root.all(), created = doc.created;
  view.setRows({ logFound: true, rows: [row({ state: 'stalled', word: 'Stalled', cycle: '2 m 40 s / 61 s', cycleP: 100, rate: '410', holdNote: 'paused', late: true }), row({ key: 'k2', hull: false, holdPct: '', holdNote: 'Hull not set', holdP: 0 })] });
  assert.deepEqual(rowsOf(root), before, 'the same row elements, same order');
  for (const n of nodes.filter((x) => x.tag !== 'b')) assert.ok(n.parent !== null, 'no node of the first draw was dropped (the hold share goes when a row has none)');
  const r = before[0]!;
  assert.equal(r.getAttribute('data-state'), 'stalled');
  assert.equal(text(r, '.mo-st-w'), 'Stalled');
  assert.equal(text(r, '.mo-cyc-t'), '2 m 40 s / 61 s' + 'late');
  assert.equal(t(r, '.mo-cyc-b').children[0]!.style.getPropertyValue('--mo-p'), '100%');
  assert.equal(text(r, '.mo-hold-t'), '~88%paused');
  const r2 = before[1]!;
  assert.equal(r2.getAttribute('data-hull'), '0');
  assert.equal(text(r2, '.mo-hold-t'), 'Hull not set');
  assert.ok(doc.created - created <= 2, `only the hint node is made, not a rebuild (${doc.created - created})`);
});

test('R2: an identical message writes nothing to the DOM', () => {
  const { doc, view } = rig();
  cfg(view);
  const m = { logFound: true, rows: [row(), row({ key: 'k2' })] };
  view.setRows(m);
  const w = doc.writes;
  view.setRows({ logFound: true, rows: [row(), row({ key: 'k2' })] });
  cfg(view);
  assert.equal(doc.writes, w);
});

test('rows that go away leave; a changed order moves the elements, it does not rebuild them', () => {
  const { root, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row({ key: 'a' }), row({ key: 'b' }), row({ key: 'c' })] });
  const [a, b, c] = rowsOf(root) as [FEl, FEl, FEl];
  view.setRows({ logFound: true, rows: [row({ key: 'c' }), row({ key: 'a' })] });
  assert.deepEqual(rowsOf(root), [c, a]);
  assert.equal(b.parent, null);
  assert.equal(text(root, '[data-t="count"]'), '2');
});

test('R4: hidden, no DOM write; one draw, with the last message only, when shown', () => {
  const { doc, root, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row()] });
  doc.visibilityState = 'hidden';
  const w = doc.writes;
  view.setRows({ logFound: true, rows: [row({ rate: '999' })] });
  view.setRows({ logFound: true, rows: [row({ rate: '1,111' }), row({ key: 'k2' })] });
  view.setConfig({ density: 'compact', unit: 'min', scheme: 'light', opacity: 100 });
  view.setTheme({ '--mo-bg': '#000' });
  view.flush();
  assert.equal(doc.writes, w, 'nothing while hidden');
  doc.visibilityState = 'visible';
  view.flush();
  assert.equal(rowsOf(root).length, 2);
  assert.equal(text(rowsOf(root)[0]!, '[data-t="rate"]'), '1,111m³/min');
  assert.equal(root.getAttribute('data-density'), 'compact');
  assert.equal(root.getAttribute('data-scheme'), 'light');
  assert.equal(doc.documentElement.style.getPropertyValue('--mo-bg'), '#000');
  const w2 = doc.writes;
  view.flush();
  assert.equal(doc.writes, w2, 'a second flush draws nothing');
});

test('the bus `state` hidden flag gates the draw like the visibility state', () => {
  const { doc, root, view } = rig();
  cfg(view);
  view.setHidden(true);
  const w = doc.writes;
  view.setRows({ logFound: true, rows: [row()] });
  assert.equal(doc.writes, w);
  assert.equal(rowsOf(root).length, 0);
  view.setHidden(false);
  assert.equal(rowsOf(root).length, 1);
});

test('O2 empty states: header with a 0 count and one message, no columns, list or footer', () => {
  const { root, view } = rig();
  cfg(view);
  view.setRows({ logFound: false, rows: [] });
  assert.equal(text(root, '[data-t="count"]'), '0');
  assert.equal(text(root, '[data-t="empty"]'), 'No game log foundStart EVE and log in. The overlay reads the log of your own client on this PC.');
  assert.equal(root.getAttribute('aria-label'), 'Mining overlay, log not found');
  for (const s of ['columns', 'list', 'footer', 'row']) assert.equal(root.querySelector(`[data-t="${s}"]`), null, s);
  view.setRows({ logFound: true, rows: [] });
  assert.equal(text(root, '[data-t="empty"]'), 'No character is miningA row appears when a game log shows a mining cycle.');
  assert.equal(root.getAttribute('aria-label'), 'Mining overlay, empty');
  view.setRows({ logFound: true, rows: [row()] });
  assert.equal(root.querySelector('[data-t="empty"]'), null);
  assert.equal(rowsOf(root).length, 1);
  assert.equal(root.getAttribute('aria-label'), 'Mining overlay');
  assert.ok(root.querySelector('[data-t="columns"]') !== null && root.querySelector('[data-t="footer"]') !== null);
});

test('the empty state shows before any rows message too', () => {
  const { root, view } = rig();
  cfg(view);
  view.flush();
  assert.equal(text(root, '[data-t="empty"]').startsWith('No game log found'), true);
});

test('compact density: data-density, no column heading or footer, the board O4 texts', () => {
  const { root, view } = rig();
  cfg(view, 'compact');
  view.setRows({ logFound: true, rows: [
    row(), row({ key: 'b', cycle: '77 s / 61 s', late: true }), row({ key: 'c', state: 'learning', cycle: 'learning, 2 of 3' }),
    row({ key: 'd', state: 'stalled', cycle: '2 m 40 s / 61 s', holdNote: 'paused' }), row({ key: 'e', state: 'stopped', cycle: 'stopped 4 m ago' }),
    row({ key: 'f', state: 'full', cycle: 'hold full 14 m ago' }), row({ key: 'g', state: 'nodata', cycle: 'silent 10 min', rate: '–', holdPct: '', holdNote: '–' }),
  ] });
  assert.equal(root.getAttribute('data-density'), 'compact');
  assert.equal(root.getAttribute('aria-label'), 'Mining overlay, compact');
  assert.equal(root.querySelector('[data-t="columns"]'), null);
  assert.equal(root.querySelector('[data-t="footer"]'), null);
  const cyc = rowsOf(root).map((r) => text(r, '.mo-cyc-t'));
  assert.deepEqual(cyc, ['38 / 61 s', '77 / 61 slate', '2 of 3', '2:40', 'stopped', 'full', 'silent']);
  assert.equal(text(rowsOf(root)[0]!, '.mo-hold-t'), '~88%~2 h 08');
  assert.equal(text(rowsOf(root)[0]!, '[data-t="rate"]'), '1,240m³/h');
  view.setConfig({ density: 'normal', unit: 'h', scheme: 'dark', opacity: 100 });
  assert.equal(root.getAttribute('data-density'), null);
  assert.equal(text(rowsOf(root)[0]!, '.mo-cyc-t'), '38 s / 61 s', 'normal text again from the same message');
  assert.equal(text(rowsOf(root)[0]!, '.mo-hold-t'), '~88%~2 h 08 min');
  assert.ok(root.querySelector('[data-t="columns"]') !== null);
});

test('the unit setting changes the column heading and the unit beside each rate', () => {
  const { root, view } = rig();
  cfg(view, 'normal', 'min');
  view.setRows({ logFound: true, rows: [row({ rate: '21' })] });
  assert.equal(text(root, '[data-t="rate"]'), '21m³/min');
  assert.ok(text(root, '[data-t="columns"]').includes('m³/min'));
});

test('no label, name or other text is ever set as HTML', () => {
  const { root, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row({ label: '<img src=x onerror=alert(1)>' })] });
  assert.equal(text(root, '[data-t="label"]'), '<img src=x onerror=alert(1)>');
  assert.equal(root.all().some((e) => e.tag === 'img'), false);
});

test('move off: no edit frame, no data-move, no move hook in the DOM', () => {
  const { root, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row()] });
  assert.equal(root.getAttribute('data-move'), null);
  for (const s of ['.mo-mv', '.mo-wg', '[data-t="move-bar"]', '[data-t="done"]', '[data-t="width-grip"]']) assert.equal(root.querySelector(s), null, s);
  view.setMove(true, 'left');
  view.setMove(false, 'left');
  assert.equal(root.getAttribute('data-move'), null);
  for (const s of ['.mo-mv', '.mo-wg']) assert.equal(root.querySelector(s), null, `${s} after move off`);
});

test('move on: the board M2/M3 edit frame before the header, the width grip on the side the message names', () => {
  const { root, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row()] });
  const hdBefore = root.querySelector('[data-t="header"]');
  view.setMove(true, 'left');
  assert.equal(root.getAttribute('data-move'), '1');
  const [mv, wg, hd] = root.children as [FEl, FEl, FEl];
  assert.equal(mv.getAttribute('class'), 'mo-mv'); assert.equal(mv.getAttribute('data-t'), 'move-bar');
  assert.deepEqual(mv.children.map((c) => [c.tag, c.getAttribute('class'), c.textContent]), [['span', 'mo-mvl', 'Drag to move'], ['button', 'mo-done', 'Done']]);
  const done = mv.children[1]!;
  assert.equal(done.getAttribute('type'), 'button'); assert.equal(done.getAttribute('data-t'), 'done');
  assert.equal(wg.getAttribute('class'), 'mo-wg'); assert.equal(wg.getAttribute('data-edge'), 'left');
  assert.equal(wg.getAttribute('data-t'), 'width-grip'); assert.equal(wg.getAttribute('aria-hidden'), 'true');
  assert.equal(hd, hdBefore, 'the header follows, untouched');
  assert.equal(rowsOf(root).length, 1, 'the content stays');
  view.setMove(true, 'right');
  assert.equal(root.querySelector('.mo-wg')!.getAttribute('data-edge'), 'right');
  assert.equal(root.querySelectorAll('.mo-mv').length, 1, 'one band, not a second');
  // A frame rebuild (empty state, then compact) keeps the edit frame first.
  view.setRows({ logFound: true, rows: [] });
  assert.equal(root.children[0]!.getAttribute('class'), 'mo-mv');
  assert.equal(root.children[1]!.getAttribute('class'), 'mo-wg');
  view.setConfig({ density: 'compact', unit: 'h', scheme: 'dark', opacity: 100 });
  view.setRows({ logFound: true, rows: [row()] });
  assert.equal(root.children[0]!.getAttribute('class'), 'mo-mv');
  assert.equal(root.children[2]!.getAttribute('data-t'), 'header');
});

test('move on and an identical message again: no DOM write', () => {
  const { doc, view } = rig();
  cfg(view);
  view.setRows({ logFound: true, rows: [row()] });
  view.setMove(true, 'left');
  const w = doc.writes;
  view.setMove(true, 'left');
  cfg(view);
  assert.equal(doc.writes, w);
});

test('opacity: --mo-alpha on the overlay root from config, written only on change', () => {
  const { doc, root, view } = rig();
  cfg(view, 'normal', 'h', 60);
  assert.equal(root.style.getPropertyValue('--mo-alpha'), '60%');
  const w = doc.writes;
  cfg(view, 'normal', 'h', 60);
  assert.equal(doc.writes, w);
  cfg(view, 'normal', 'h', 100);
  assert.equal(root.style.getPropertyValue('--mo-alpha'), '100%');
});

test('pointer on the band: button-0 down captures and posts start, moves post move, up posts end (screen points, whole)', () => {
  const { root, view, posted } = rig();
  cfg(view);
  view.setMove(true, 'left');
  const mv = root.querySelector('.mo-mv')!;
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
  view.setMove(true, 'right');
  const wg = root.querySelector('.mo-wg')!;
  wg.fire('pointerdown', { button: 0, pointerId: 3, screenX: 100, screenY: 200 });
  wg.fire('pointermove', { pointerId: 3, screenX: 140, screenY: 200 });
  wg.fire('pointercancel', { pointerId: 3, screenX: 140, screenY: 200 });
  wg.fire('pointerdown', { button: 0, pointerId: 4, screenX: 10, screenY: 20 });
  wg.fire('lostpointercapture', { pointerId: 4, screenX: 12, screenY: 20 });
  assert.deepEqual(posted.map((m) => m.t === 'drag' ? `${m.phase}:${m.what}:${m.sx}` : m.t), ['start:width:100', 'move:width:140', 'end:width:140', 'start:width:10', 'end:width:12']);
});

test('a capture that throws still drags; the Done button posts done and starts no drag', () => {
  const { root, view, posted } = rig();
  cfg(view);
  view.setMove(true, 'left');
  const mv = root.querySelector('.mo-mv')!, done = root.querySelector('[data-t="done"]')!;
  mv.captureThrows = true;
  mv.fire('pointerdown', { button: 0, pointerId: 1, screenX: 1, screenY: 2 });
  assert.deepEqual(posted, [{ t: 'drag', phase: 'start', what: 'move', sx: 1, sy: 2 }]);
  mv.fire('pointerup', { pointerId: 1, screenX: 1, screenY: 2 });
  posted.length = 0;
  // The down on the button bubbles to the band in a browser: the band sees the button as its target.
  mv.fire('pointerdown', { button: 0, pointerId: 2, screenX: 1, screenY: 2, target: done });
  done.fire('click');
  assert.deepEqual(posted, [{ t: 'done' }]);
});

test('move off mid-drag drops the drag: a later pointer event posts nothing', () => {
  const { root, view, posted } = rig();
  cfg(view);
  view.setMove(true, 'left');
  const mv = root.querySelector('.mo-mv')!;
  mv.fire('pointerdown', { button: 0, pointerId: 1, screenX: 1, screenY: 2 });
  view.setMove(false, 'left');
  posted.length = 0;
  mv.fire('pointermove', { pointerId: 1, screenX: 5, screenY: 5 });
  mv.fire('pointerup', { pointerId: 1, screenX: 5, screenY: 5 });
  assert.deepEqual(posted, []);
});

test('the overlay page and its view: no requestAnimationFrame, no timer, no innerHTML, no console, no global host read', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'pages');
  for (const f of ['overlay.ts', 'overlayview.ts']) {
    const s = stripComments(readFileSync(join(dir, f), 'utf8'));
    for (const re of [/requestAnimationFrame/, /\bsetInterval\b/, /\bsetTimeout\b/, /\binnerHTML\b/, /\binsertAdjacentHTML\b/, /\bouterHTML\b/, /\bcanvas\b/i, /\banimation\b/i, /\btransition\b/i, /\beveCyno\b/]) assert.equal(re.test(s), false, `${f}: ${re}`);
  }
  const page = stripComments(readFileSync(join(dir, 'overlay.ts'), 'utf8'));
  assert.match(page, /from '\.\.\/host\.js'/, 'the page reads the host through host.ts');
});

test('Draw is the view model the page hands over; a FText node is a text node', () => {
  const d: Draw | null = null;
  assert.equal(d, null);
  assert.equal(new FText(new FDoc(), 'x').data, 'x');
});
