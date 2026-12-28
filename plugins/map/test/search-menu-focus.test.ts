// The route menu opened from the search box (Shift+F10) gives the focus back when it closes; the search list must stay closed then, and reopen on a user focus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountSearch } from '../src/pages/search-view.js';
import type { MapApp } from '../src/app/app.js';
import { bundled } from './bundled.js';
import { doc } from './fakedom.js';

(globalThis as any).document = doc;

function mk(keepsFocus = false) {
  const input = doc.createElement('input'), list = doc.createElement('ul'), item = doc.createElement('button'), calls: string[] = [];
  list.hidden = true;
  const root = { querySelector: (s: string) => (s.includes('search') ? input : list) };
  // A stand-in for the menu view: it takes the focus on open and gives it back to the opener on close (the browser fires `focus` when the element gets it).
  const menuKey = (): void => { calls.push('menu'); if (keepsFocus) return; input.fire('blur'); item.focus(); };
  const closeMenu = (): void => { input.focus(); input.fire('focus'); };
  mountSearch({ universe: bundled() } as unknown as MapApp, root as unknown as HTMLElement, { focus: () => {}, menuKey });
  const shiftF10 = () => input.fire('keydown', { key: 'F10', shiftKey: true });
  return { input, list, calls, closeMenu, shiftF10 };
}

test('the search list stays closed when the menu gives the focus back, and Shift+F10 opens the menu again', () => {
  const t = mk();
  (t.input as any).value = 'Jit'; t.input.focus();
  t.shiftF10();
  assert.deepEqual(t.calls, ['menu']);
  t.closeMenu();
  assert.equal(t.list.hidden, true, 'the list stays closed after the menu returns the focus');
  t.shiftF10();
  assert.deepEqual(t.calls, ['menu', 'menu']);
});

test('a user focus after the menu closed reopens the list', () => {
  const t = mk();
  (t.input as any).value = 'Jit'; t.input.focus();
  t.shiftF10(); t.closeMenu();
  assert.equal(t.list.hidden, true);
  t.input.fire('blur'); t.input.focus(); t.input.fire('focus');
  assert.equal(t.list.hidden, false, 'the user focus reopens the list');
});

test('typing after the menu closed reopens the list', () => {
  const t = mk();
  (t.input as any).value = 'Jit'; t.input.focus();
  t.shiftF10(); t.closeMenu();
  (t.input as any).value = 'Jita'; t.input.fire('input');
  assert.equal(t.list.hidden, false);
});

test('a menu key that leaves the focus on the box (nothing pinned, only a toast) arms no skip: the next user focus opens the list', () => {
  const t = mk(true);
  (t.input as any).value = 'Jit'; t.input.focus();
  t.shiftF10();
  assert.deepEqual(t.calls, ['menu']);
  t.input.fire('blur'); t.input.focus(); t.input.fire('focus');
  assert.equal(t.list.hidden, false, 'the user focus opens the list (no skip armed)');
});
