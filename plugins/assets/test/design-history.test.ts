// The S48 frame of design/board-history-2026-11-03.html on the fake DOM. The banner (region, icon, the two texts, Thin now and Not now)
// and the two status lines (the after-text and the failure line) are compared with the frame: tag, classes (board-only `bd-*` dropped), ids, role and
// aria-* with their values, nesting, and every text. Also: the region and its buttons are in the tab order and nothing takes focus by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, frameByCaption, findAll, textsOf, shapeOfBoard, shapeOfFake, diffShapes, type BNode } from './helpers/boards.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { createRetentionBanner, retentionLine } from '../src/view/retention-banner.js';
import { S48 } from '../src/strings.js';

const frame = frameByCaption(loadBoard('history'), 'S48 Fewer hourly points');
const banner = findAll(frame.root, 'as-banner').find((b) => b.attrs.role === 'region')!;
const lines = findAll(frame.root, 'as-sline');
const fakeTexts = (n: FakeNode): string[] => {
  const out: string[] = [];
  const walk = (x: FakeNode): void => {
    if (x.nodeType === 3) { const t = (x.textContent ?? '').trim(); if (t) out.push(t); return; }
    for (const k of x.childNodes) walk(k);
  };
  walk(n);
  return out;
};
const boardTexts = (n: BNode): string[] => textsOf(n);

test('S48 banner: the region equals the frame (90 -> 30 days, 17,280 points), shape and texts', () => {
  const dom = makeDom();
  const b = createRetentionBanner(dom.doc, { from: 90, to: 30, count: 17_280 }, { onThin: () => {}, onNotNow: () => {} });
  assert.ok(banner, 'the frame has the region');
  assert.deepEqual(diffShapes(shapeOfBoard(banner), shapeOfFake(b)), []);
  assert.deepEqual(fakeTexts(b), boardTexts(banner));
  assert.equal(b.getAttribute('data-tone'), 'warn');
  assert.equal(b.getAttribute('aria-label'), S48.region);
});

test('S48 status lines: the after-text and the failure line equal the frame\'s third and fourth line', () => {
  const dom = makeDom();
  const after = retentionLine(dom.doc, { kind: 'thinned', count: 17_280, to: 30 });
  const failed = retentionLine(dom.doc, { kind: 'failed' });
  assert.equal(lines.length, 4);
  assert.deepEqual(diffShapes(shapeOfBoard(lines[2]!), shapeOfFake(after)), []);
  assert.deepEqual(diffShapes(shapeOfBoard(lines[3]!), shapeOfFake(failed)), []);
  assert.deepEqual(fakeTexts(after), boardTexts(lines[2]!));
  assert.deepEqual(fakeTexts(failed), boardTexts(lines[3]!));
  assert.equal(failed.getAttribute('data-tone'), lines[3]!.attrs['data-tone']);
  assert.equal(after.getAttribute('data-tone'), null);
});

test('S48 A7: the buttons are plain buttons in the tab order; building the banner moves no focus; each button calls its own action', () => {
  const dom = makeDom();
  let thin = 0, later = 0;
  const b = createRetentionBanner(dom.doc, { from: 90, to: 30, count: 5 }, { onThin: () => { thin++; }, onNotNow: () => { later++; } });
  dom.root.appendChild(b);
  const btns = byClass(b, 'as-btn');
  assert.deepEqual(btns.map((x) => x.textContent), [S48.thinNow, S48.notNow]);
  for (const x of btns) {
    assert.equal(x.tagName.toLowerCase(), 'button');
    assert.equal(x.getAttribute('tabindex'), null, 'no tabindex: the natural tab order');
    assert.equal(x.hasAttribute('disabled'), false);
    assert.equal(x.hasAttribute('autofocus'), false);
  }
  assert.equal(dom.doc.activeElement === null, true, 'no element has focus'); // a boolean: a failing compare of a fake node would print its cycles
  assert.equal(dom.doc.focusLog.length, 0);
  btns[0]!.click();
  btns[1]!.click();
  assert.deepEqual([thin, later], [1, 1]);
});
