import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MenuChildModel, MenuModel, MenuRowModel } from '../src/logic/menu.js';
import { navOpen, navPress, navRows, SUB_SCROLL_ABOVE, type NavKey, type NavState } from '../src/logic/menunav.js';

const noop = () => {};
const kid = (id: string, label: string, disabled: string | null = null): MenuChildModel => ({ id, label, disabled, run: noop });
function row(id: string, label: string, over: Partial<MenuRowModel> = {}): MenuRowModel {
  return { kind: 'row', id, label, reason: null, showReason: false, disabled: false, click: null, children: null, run: noop, ...over };
}
// 0 Route to (disabled) | sep | 2 Send char (children) | 3 Send group (children) | sep | 5 Marks (children) | 6 Zoom
const MODEL: MenuModel = {
  items: [
    row('route.to', 'Route to X', { disabled: true, reason: 'why', run: null }),
    { kind: 'sep' },
    row('send.char', 'Send to a character', { run: null, children: [kid('a', 'Alpha'), kid('b', 'Beta', 'no'), kid('c', 'Alto')] }),
    row('send.group', 'Send to a group', { run: null, children: [kid('g', 'Haulers')] }),
    { kind: 'sep' },
    row('group:marks', 'Marks', { run: null, children: [kid('m', 'Mark')] }),
    row('zoom', 'Zoom'),
  ],
};
const press = (s: NavState, key: string, o: Partial<NavKey> = {}, drill = false, m = MODEL) => navPress(m, s, { key, ...o }, drill);
const start = () => navOpen(MODEL);

test('open focuses the first row, disabled rows included', () => {
  assert.equal(start().top, 0);
  assert.deepEqual(navRows(MODEL), [0, 2, 3, 5, 6]);
});

test('arrows skip separators and wrap both ways', () => {
  let s = start();
  const seen: number[] = [];
  for (let i = 0; i < 6; i++) { s = press(s, 'ArrowDown').state; seen.push(s.top); }
  assert.deepEqual(seen, [2, 3, 5, 6, 0, 2]);
  s = start();
  assert.equal(press(s, 'ArrowUp').state.top, 6);
});

test('Home and End', () => {
  let s = press(start(), 'End').state;
  assert.equal(s.top, 6);
  s = press(s, 'Home').state;
  assert.equal(s.top, 0);
});

test('Tab and Shift+Tab move like arrows and never close', () => {
  const a = press(start(), 'Tab');
  assert.equal(a.state.top, 2);
  assert.equal(a.handled, true);
  assert.deepEqual(a.action, { type: 'none' });
  assert.equal(press(a.state, 'Tab', { shift: true }).state.top, 0);
  assert.equal(press(start(), 'Tab', { shift: true }).state.top, 6);
});

test('Enter and Space on a disabled row do nothing', () => {
  for (const k of ['Enter', ' ']) {
    const r = press(start(), k);
    assert.deepEqual(r.action, { type: 'none' });
    assert.equal(r.handled, true);
    assert.equal(r.state.open, null);
  }
});

test('Enter on a plain row runs it', () => {
  const s = press(start(), 'End').state;
  const r = press(s, 'Enter');
  assert.equal(r.action.type, 'run');
  assert.equal(r.action.type === 'run' && r.action.item.id, 'zoom');
});

test('Right, Enter and Space open a submenu and focus its first row', () => {
  for (const k of ['ArrowRight', 'Enter', ' ']) {
    const s = press(start(), 'ArrowDown').state;
    const r = press(s, k);
    assert.equal(r.state.open, 2, k);
    assert.equal(r.state.sub, 0, k);
    assert.deepEqual(r.action, { type: 'none' });
  }
});

test('ArrowRight on a plain row is not handled', () => {
  const s = press(start(), 'End').state;
  assert.equal(press(s, 'ArrowRight').handled, false);
});

test('submenu: arrows wrap, disabled child focusable but not run, Enter runs', () => {
  let s = press(press(start(), 'ArrowDown').state, 'ArrowRight').state;
  s = press(s, 'ArrowDown').state;
  assert.equal(s.sub, 1);
  const dis = press(s, 'Enter');
  assert.deepEqual(dis.action, { type: 'none' });
  s = press(s, 'ArrowDown').state;
  assert.equal(s.sub, 2);
  assert.equal(press(s, 'ArrowDown').state.sub, 0);
  assert.equal(press(s, 'Enter').action.type === 'run' && (press(s, 'Enter').action as { item: { id: string } }).item.id, 'c');
  assert.equal(press(s, 'Tab').state.sub, 0);
});

test('Left and Escape in a submenu go back to its row; Escape at top closes', () => {
  const open = press(press(start(), 'ArrowDown').state, 'ArrowRight').state;
  for (const k of ['ArrowLeft', 'Escape']) {
    const r = press(open, k);
    assert.equal(r.state.open, null, k);
    assert.equal(r.state.sub, null, k);
    assert.equal(r.state.top, 2, k);
    assert.deepEqual(r.action, { type: 'none' });
  }
  const c = press(start(), 'Escape');
  assert.deepEqual(c.action, { type: 'close' });
  assert.equal(c.handled, true);
  assert.equal(press(start(), 'ArrowLeft').handled, false);
});

test('type-ahead: next row starting with the letter, case-insensitive, cycles', () => {
  let s = start();
  s = press(s, 's').state; assert.equal(s.top, 2);
  s = press(s, 'S').state; assert.equal(s.top, 3);
  s = press(s, 's').state; assert.equal(s.top, 2);
  s = press(s, 'z').state; assert.equal(s.top, 6);
  s = press(s, 'q').state; assert.equal(s.top, 6);
  assert.equal(press(s, 'q').handled, true);
  assert.equal(press(s, 'a', { ctrl: true }).handled, false);
});

test('type-ahead inside a submenu', () => {
  let s = press(press(start(), 'ArrowDown').state, 'ArrowRight').state;
  s = press(s, 'a').state; assert.equal(s.sub, 2);
  s = press(s, 'a').state; assert.equal(s.sub, 0);
  s = press(s, 'b').state; assert.equal(s.sub, 1);
});

test('drill-in: Back row above the children, Enter on it returns', () => {
  let s = press(press(start(), 'ArrowDown').state, 'ArrowRight', {}, true).state;
  assert.equal(s.sub, 0);
  s = press(s, 'ArrowUp', {}, true).state;
  assert.equal(s.sub, -1);
  assert.equal(press(s, 'ArrowUp', {}, true).state.sub, 2);
  const back = press(s, 'Enter', {}, true);
  assert.equal(back.state.open, null);
  assert.equal(back.state.top, 2);
  assert.equal(press(s, 'Home', {}, true).state.sub, -1);
  assert.equal(press(s, 'ArrowDown', {}, true).state.sub, 0);
});

test('without drill-in the submenu has no Back row', () => {
  const s = press(press(start(), 'ArrowDown').state, 'ArrowRight').state;
  assert.equal(press(s, 'ArrowUp').state.sub, 2);
});

test('submenu scroll flag above 10 rows', () => {
  assert.equal(SUB_SCROLL_ABOVE, 10);
});

test('a menu of one row and a menu with no rows', () => {
  const one: MenuModel = { items: [row('x', 'X')] };
  const s = navOpen(one);
  assert.equal(navPress(one, s, { key: 'ArrowDown' }, false).state.top, 0);
  const none: MenuModel = { items: [{ kind: 'sep' }] };
  assert.equal(navPress(none, navOpen(none), { key: 'ArrowDown' }, false).handled, true);
});

test('an empty submenu in drill-in lands on the Back row (sub -1); beside the menu it stays on the row (sub null)', () => {
  const m: MenuModel = { items: [row('send.char', 'Send to a character', { run: null, children: [] })] };
  assert.deepEqual(navPress(m, navOpen(m), { key: 'ArrowRight' }, true).state, { top: 0, open: 0, sub: -1 });
  assert.deepEqual(navPress(m, navOpen(m), { key: 'ArrowRight' }, false).state, { top: 0, open: 0, sub: null });
});
