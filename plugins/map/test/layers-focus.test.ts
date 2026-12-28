// The Layers panel keeps its source rows across renders: a change event (store, the 5-minute Thera push) must not detach the row the user has focused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountLayers } from '../src/pages/layers-view.js';
import { El, doc } from './fakedom.js';

(globalThis as any).document = doc;
(doc as any).createTextNode = (t: string) => Object.assign(new El('#text', doc), { text: t });

function setup(count: { n: number }) {
  const mk = (tag: string, attrs: Record<string, string> = {}): El => { const e = new El(tag, doc); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('div'), btn = mk('button', { 'data-t': 'btn-layers' }), side = mk('div', { class: 'map-side' }), list = mk('ul', { 'data-t': 'layers' }), none = mk('p', { class: 'map-empty' });
  const chips = [mk('div'), mk('div')];
  const box = mk('div'); box.append(mk('span'), chips[1]);
  root.append(btn, side, list, none, box);
  const sel: Record<string, El> = { '[data-t="btn-layers"]': btn, '.map-side': side, 'ul[data-t="layers"]': list, 'p.map-empty': none };
  (root as any).querySelector = (s: string) => sel[s];
  (root as any).querySelectorAll = (s: string) => (s === '.map-chips' ? [chips[0], chips[1]] : []);
  let change = (): void => {};
  const app: any = {
    store: null, universe: null, hiddenSources: new Set<string>(),
    connections: { sources: () => [{ consumer: 'dev.evecyno.thera', credit: 'EvE-Scout', asOf: 1, count: count.n, stale: false }] },
    onChange: (f: () => void) => { change = f; },
  };
  mountLayers(app, root as any, { hidden: [], kinds: null, tags: null }, { setOverlay() {}, setVisibility() {}, onState() {} });
  return { list, fire: () => change() };
}

test('a store change keeps the focused source button and updates its count in place', () => {
  const c = { n: 3 };
  const { list, fire } = setup(c);
  const li = list.children[0], b = li.querySelector('[data-t="layer-source-hide"]')!;
  b.focus();
  c.n = 4; fire();
  assert.equal(list.children[0], li, 'the same row element');
  assert.equal(li.querySelector('[data-t="layer-source-hide"]'), b, 'the same button');
  assert.equal(doc.activeElement, b); assert.ok(list.contains(doc.activeElement), 'still attached');
  assert.equal(li.querySelector('.map-layer-meta')!.textContent, '4 connections');
  b.fire('click');
  assert.equal(list.children[0], li); assert.equal(li.getAttribute('data-hidden'), '1');
  assert.equal(b.getAttribute('aria-pressed'), 'true'); assert.equal(b.getAttribute('aria-label'), 'Show layer');
  assert.equal(li.querySelector('.map-layer-meta')!.textContent, '4 connections hidden');
  assert.equal(doc.activeElement, b);
});
