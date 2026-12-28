// The keyboard path of the route menu: which keys open it, which system it opens for, and the search box wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMenuKey, menuKeyTarget, NOTHING_PINNED } from '../src/logic/menukeys.js';
import { mountSearch } from '../src/pages/search-view.js';
import type { MapApp } from '../src/app/app.js';
import { bundled } from './bundled.js';

test('Shift+F10 and the ContextMenu key open the menu; other chords and keys do not', () => {
  assert.equal(isMenuKey({ key: 'F10', shiftKey: true }), true);
  assert.equal(isMenuKey({ key: 'ContextMenu' }), true);
  assert.equal(isMenuKey({ key: 'F10' }), false);
  assert.equal(isMenuKey({ key: 'F10', shiftKey: true, ctrlKey: true }), false);
  assert.equal(isMenuKey({ key: 'F10', shiftKey: true, altKey: true }), false);
  assert.equal(isMenuKey({ key: 'F10', shiftKey: true, metaKey: true }), false);
  assert.equal(isMenuKey({ key: 'Enter', shiftKey: true }), false);
});

test('the target is the pinned system, else the highlighted one, else none', () => {
  assert.equal(menuKeyTarget(7, 3), 7);
  assert.equal(menuKeyTarget(-1, 3), 3);
  assert.equal(menuKeyTarget(-1, -1), -1);
});

test('the empty-state text is the spec 8 text', () => {
  assert.equal(NOTHING_PINNED, 'Find a system first, then press Shift+F10.');
});

type Fn = (e: any) => void;
class El {
  attrs = new Map<string, string>(); kids: El[] = []; hidden = true; id = 'l'; className = ''; textContent = ''; value = ''; private on = new Map<string, Fn[]>();
  constructor(public tag: string) {}
  setAttribute(k: string, v: string): void { this.attrs.set(k, v); } getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; } removeAttribute(k: string): void { this.attrs.delete(k); }
  addEventListener(t: string, f: Fn): void { this.on.set(t, [...(this.on.get(t) ?? []), f]); }
  fire(t: string, e: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    const ev = { defaultPrevented: false, isComposing: false, keyCode: 0, button: 0, ...e, preventDefault() { ev.defaultPrevented = true; }, stopImmediatePropagation() { /* */ }, stopPropagation() { /* */ } };
    for (const f of this.on.get(t) ?? []) f(ev);
    return ev;
  }
  append(...k: El[]): void { this.kids.push(...k); } replaceChildren(...k: El[]): void { this.kids = k; }
  querySelectorAll(): El[] { return []; }
}
(globalThis as any).document = { createElement: (t: string) => new El(t), activeElement: null };

function mkSearch() {
  const input = new El('input'), list = new El('ul'), calls: string[] = [];
  const root = { querySelector: (s: string) => (s.includes('search') ? input : list) };
  mountSearch({ universe: bundled() } as unknown as MapApp, root as unknown as HTMLElement, { focus: i => calls.push(`focus:${i}`), menuKey: () => calls.push('menu') });
  return { input, list, calls };
}

test('search box: Shift+F10 and ContextMenu with the list closed ask for the menu and are consumed', () => {
  const t = mkSearch();
  assert.equal(t.input.fire('keydown', { key: 'F10', shiftKey: true }).defaultPrevented, true);
  assert.equal(t.input.fire('keydown', { key: 'ContextMenu' }).defaultPrevented, true);
  assert.deepEqual(t.calls, ['menu', 'menu']);
  t.input.fire('keydown', { key: 'F10' });
  assert.deepEqual(t.calls, ['menu', 'menu'], 'a plain F10 is not the menu key');
});

test('search box: with the list open the key does nothing', () => {
  const t = mkSearch();
  t.input.value = 'Jit'; t.input.fire('input');
  assert.equal(t.list.hidden, false);
  assert.equal(t.input.fire('keydown', { key: 'F10', shiftKey: true }).defaultPrevented, false);
  assert.deepEqual(t.calls, []);
});
