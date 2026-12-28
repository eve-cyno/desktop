// showFatal: the visible one-line error of src/main.ts when the plugin cannot start. Strings only, never a DOM node in deepEqual.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import { showFatal } from '../src/fatal.js';

test('showFatal puts the message as text (not markup) in the root', () => {
  const root = doc.createElement('div');
  assert.equal(showFatal(doc, root, 'Industry could not start: <b>x</b>.'), true);
  const p = root.querySelectorAll('[data-t="fatal"]');
  assert.equal(p.length, 1);
  assert.equal(p[0]!.textContent, 'Industry could not start: <b>x</b>.');
  assert.equal(p[0]!.getAttribute('role'), 'alert');
});

test('showFatal falls back to the body, and reports false when there is nowhere to show it', () => {
  const body = doc.createElement('body');
  assert.equal(showFatal({ createElement: (t: string) => doc.createElement(t), body }, null, 'm'), true);
  assert.equal(body.textContent, 'm');
  assert.equal(showFatal(doc, null, 'm'), false);
  assert.equal(showFatal(null, null, 'm'), false);
});
