// Found by `scripts/harness.mjs --measure` (real Chromium, 1 000 000 rows): in scroll-proxy mode a jump to the middle or the end ended near the top.
// `render()` removed the rows' margin styles, then read `vp.scrollTop` again for the first row's margin-top; that read forces a layout in which the list is only a
// screen tall, and the browser clamps scrollTop to it. The fake DOM has no layout, so the test checks the cause: `scrollTop` is read before the first style change
// of a render, never after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, FakeNode } from './fakes/dom.js';
import { createGrid } from '../src/view/grid.js';

test('proxy mode: render reads scrollTop before it changes any row style', () => {
  const { doc } = makeDom();
  const grid = createGrid(doc, { requestWindow() {} }, { columns: ['name', 'quantity', 'value'] });
  grid.vp.clientHeight = 600;
  grid.setCount(1_000_000);

  let mutations = 0, scrollTop = 0;
  const reads: number[] = [];
  const proto = FakeNode.prototype;
  const { setAttribute, removeAttribute } = proto;
  proto.setAttribute = function (this: FakeNode, k: string, v: string): void { if (k === 'style') mutations++; setAttribute.call(this, k, v); };
  proto.removeAttribute = function (this: FakeNode, k: string): void { if (k === 'style') mutations++; removeAttribute.call(this, k); };
  Object.defineProperty(grid.vp, 'scrollTop', { configurable: true, get: () => { reads.push(mutations); return scrollTop; }, set: (v: number) => { scrollTop = v; } });
  try {
    scrollTop = 5_000_000;
    const start = mutations;
    grid.vp.fire('scroll');
    assert.ok(mutations > start, 'the render changed row styles');
    assert.ok(reads.length >= 1, 'the render read scrollTop');
    assert.deepEqual(reads.filter((r) => r !== start), [], 'every read of scrollTop came before the first style change');
    assert.equal(grid.topRow() > 400_000, true, 'the rows follow the scroll position');
  } finally {
    proto.setAttribute = setAttribute;
    proto.removeAttribute = removeAttribute;
  }
});
