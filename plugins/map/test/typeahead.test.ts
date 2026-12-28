// attachTypeahead against a minimal fake DOM (no jsdom in the tree): the keys, the closing rules and the rows. The pixels and the real events are MPL-typeahead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachTypeahead } from '../src/pages/typeahead.js';
import type { MapApp } from '../src/app/app.js';
import { bundled } from './bundled.js';

type Fn = (e: any) => void;
class El {
  attrs = new Map<string, string>(); kids: El[] = []; hidden = false; id = ''; className = ''; textContent = ''; value = ''; private on = new Map<string, Fn[]>();
  constructor(public tag: string) {}
  setAttribute(k: string, v: string): void { this.attrs.set(k, v); } getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; } removeAttribute(k: string): void { this.attrs.delete(k); }
  addEventListener(t: string, f: Fn): void { this.on.set(t, [...(this.on.get(t) ?? []), f]); }
  fire(t: string, e: Record<string, unknown> = {}): { defaultPrevented: boolean; stopped: boolean } {
    const ev = { defaultPrevented: false, stopped: false, isComposing: false, keyCode: 0, button: 0, ...e, preventDefault() { ev.defaultPrevented = true; }, stopImmediatePropagation() { ev.stopped = true; }, stopPropagation() { /* */ } };
    for (const f of this.on.get(t) ?? []) { f(ev); if (ev.stopped) break; }
    return ev;
  }
  append(...k: El[]): void { this.kids.push(...k); } replaceChildren(...k: El[]): void { this.kids = k; }
  insertAdjacentElement(_w: string, e: El): void { this.after = e; } after: El | null = null;
  querySelectorAll(sel: string): El[] { const hook = /data-t="([^"]+)"/.exec(sel)?.[1]; return this.kids.filter(k => k.attrs.get('data-t') === hook); }
}
(globalThis as any).document = { createElement: (t: string) => new El(t), activeElement: null };

const u = bundled();
const app = { universe: u } as unknown as MapApp;
function mk(autoFirst = false) {
  const input = new El('input'); input.id = 'box'; input.setAttribute('data-t', 'box');
  const picked: string[] = [];
  const ta = attachTypeahead(app, input as unknown as HTMLInputElement, { autoFirst, optionHook: 'opt', onPick: r => picked.push(r.name) });
  const list = input.after!;
  const type = (v: string) => { input.value = v; input.fire('input'); };
  const key = (k: string, extra: Record<string, unknown> = {}) => input.fire('keydown', { key: k, ...extra });
  const names = () => list.kids.filter(k => k.attrs.get('data-t') === 'opt').map(k => k.kids[0].textContent);
  return { input, list, ta, picked, type, key, names };
}

test('the list opens after one character with at most 8 rows and the combobox attributes', () => {
  const t = mk(); t.type('C');
  assert.equal(t.list.hidden, false); assert.ok(t.names().length > 0 && t.names().length <= 8);
  assert.equal(t.input.getAttribute('aria-expanded'), 'true'); assert.equal(t.input.getAttribute('role'), 'combobox'); assert.equal(t.list.getAttribute('role'), 'listbox');
  assert.equal(t.list.kids[0].getAttribute('role'), 'option');
});
test('ArrowDown highlights the first row, wraps, ArrowUp wraps back, Enter picks the highlighted row and closes', () => {
  const t = mk(); t.type('C-N');
  assert.equal(t.names()[0], 'C-N4OD');
  const n = t.names().length;
  t.key('ArrowDown'); assert.equal(t.input.getAttribute('aria-activedescendant'), t.list.kids[0].id);
  t.key('ArrowUp'); assert.equal(t.input.getAttribute('aria-activedescendant'), t.list.kids[n - 1].id, 'wraps to the last');
  t.key('ArrowDown'); assert.equal(t.input.getAttribute('aria-activedescendant'), t.list.kids[0].id, 'wraps to the first');
  const e = t.key('Enter');
  assert.deepEqual(t.picked, ['C-N4OD']); assert.equal(t.input.value, 'C-N4OD'); assert.equal(t.list.hidden, true); assert.ok(e.defaultPrevented && e.stopped);
});
test('Enter with no highlighted row is left to the page and the list closes (the exact name case)', () => {
  const t = mk(); t.type('Jita'); assert.equal(t.list.hidden, false);
  const e = t.key('Enter');
  assert.equal(t.list.hidden, true, 'closed'); assert.equal(t.list.kids.length, 0, 'no stale rows'); assert.equal(e.defaultPrevented, false); assert.equal(e.stopped, false); assert.deepEqual(t.picked, []);
});
test('autoFirst highlights the first row as the list opens, so Enter picks it', () => {
  const t = mk(true); t.type('jit'); t.key('Enter'); assert.deepEqual(t.picked, ['Jita']);
});
test('Escape and blur close; an empty box closes; the no-match row cannot be picked and is no live status', () => {
  const t = mk(); t.type('jit'); t.key('Escape'); assert.equal(t.list.hidden, true);
  t.type('jit'); t.input.fire('blur'); assert.equal(t.list.hidden, true);
  t.type('jit'); t.type(''); assert.equal(t.list.hidden, true);
  t.type('Zzzzq'); const none = t.list.kids[0];
  assert.equal(t.list.kids.length, 1); assert.equal(none.getAttribute('aria-disabled'), 'true'); assert.equal(none.getAttribute('role'), 'option'); assert.ok(none.textContent.startsWith('No system named'));
  t.key('ArrowDown'); t.key('Enter'); assert.deepEqual(t.picked, []); assert.equal(t.list.hidden, true);
});
test('a click on a row picks it (left button only); IME composition does not pick', () => {
  const t = mk(); t.type('C-N');
  t.list.kids[1].fire('mousedown', { button: 2 }); assert.deepEqual(t.picked, [], 'a right click is not a pick');
  t.key('ArrowDown'); t.key('Enter', { isComposing: true }); assert.deepEqual(t.picked, [], 'Enter during composition');
  t.key('Enter', { keyCode: 229 }); assert.deepEqual(t.picked, []);
  const second = t.names()[1];
  t.list.kids[1].fire('mousedown', { button: 0 }); assert.deepEqual(t.picked, [second]); assert.equal(t.list.hidden, true);
});
