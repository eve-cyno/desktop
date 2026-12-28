// The <time> element helper: datetime in UTC, cell text in the basis, title with both bases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeEl } from '../src/view/time.js';
import { makeDom } from './fakes/dom.js';

const t = Date.parse('2026-11-02T13:20:00Z');
const now = Date.parse('2026-11-02T20:00:00Z');

test('local basis: text in local time, datetime in UTC, title with both bases (local first)', () => {
  const { doc } = makeDom();
  const el = timeEl(doc, t, { basis: 'local', now, timeZone: 'Europe/Warsaw' });
  assert.equal(el.tagName, 'time');
  assert.equal(el.getAttribute('datetime'), '2026-11-02T13:20:00Z');
  assert.equal(el.textContent, '14:20');
  assert.equal(el.getAttribute('title'), '2026-11-02 14:20 local · 2026-11-02 13:20 UTC');
});

test('UTC basis: text in UTC, title has UTC first; the marker only when sentence is set', () => {
  const { doc } = makeDom();
  const o = { basis: 'utc' as const, now, timeZone: 'Europe/Warsaw' };
  const cell = timeEl(doc, t, o);
  assert.equal(cell.textContent, '13:20');
  assert.equal(cell.getAttribute('title'), '2026-11-02 13:20 UTC · 2026-11-02 14:20 local');
  assert.equal(timeEl(doc, t, { ...o, sentence: true }).textContent, '13:20 UTC');
  assert.equal(timeEl(doc, t, { basis: 'local', now, timeZone: 'Europe/Warsaw', sentence: true }).textContent, '14:20');
});

test('the accessible name is the visible text: no aria-label, no extra children; extra tooltip goes above', () => {
  const { doc } = makeDom();
  const el = timeEl(doc, t, { basis: 'local', now, timeZone: 'America/New_York', tooltip: 'Your price, set 2 Nov.' });
  assert.equal(el.hasAttribute('aria-label'), false);
  assert.equal(el.childNodes.length, 1);
  assert.equal(el.childNodes[0]!.nodeType, 3);
  assert.equal(el.getAttribute('title'), 'Your price, set 2 Nov.\n2026-11-02 08:20 local · 2026-11-02 13:20 UTC');
  assert.equal(JSON.stringify(el), JSON.stringify(el.label()));    // toJSON, never a cyclic walk
});
