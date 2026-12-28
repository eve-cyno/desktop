// The Fenris Creations disclaimer (board-legal-footers-2026-11-10, frame L-AC): footer.ac-legal, the last child of #ac-root in every state, once, same text as the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANTHROPIC, OLLAMA, end, text } from './fakes.js';
import { elements, one } from './fakedom.js';
import type { FakeNode } from './fakedom.js';
import { rig, until } from './rig.js';

const TEXT = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');

function checkFooter(r: FakeNode, what: string): void {
  const feet = elements(r).filter((n) => n.tagName === 'footer');
  assert.equal(feet.length, 1, `${what}: exactly one footer`);
  const f = feet[0]!;
  assert.equal(r.lastChild, f, `${what}: the footer is the last child of the root`);
  assert.equal(f.getAttribute('class'), 'ac-legal');
  assert.equal(f.getAttribute('role'), 'contentinfo');
  assert.equal(f.textContent, TEXT);
}

test('legal: the footer is the last child of the root, once, with the exact text, in the empty state, with an answer, on an error, with no provider and on the narrow list', async () => {
  const r = await rig({ providers: [OLLAMA, ANTHROPIC], rounds: [[text('hi'), end('stop')]] });
  const dom = r.dom.root;
  checkFooter(dom, 'empty');
  const i = one(dom, 'input'); i.value = 'hello'; i.fire('input');
  one(dom, 'send').fire('click');
  await until(() => !!elements(dom).find((n) => n.getAttribute('data-t') === 'msg-copy'), 'the answer');
  checkFooter(dom, 'with an answer');
  // the copy helper textarea is added while the root is drawn: it must not follow the footer
  r.dom.doc.copyWorks = false; // the helper textarea then stays on the page ("Press Ctrl+C"), which is the state that could break the order
  elements(dom).find((n) => n.getAttribute('data-t') === 'msg-copy')!.fire('click');
  checkFooter(dom, 'during copy');
  const none = await rig({ providers: [] });
  checkFooter(none.dom.root, 'no provider');
  const err = await rig({ rounds: [[{ type: 'error', code: 'no_provider', message: 'No AI provider is set up.' }, end('error')]] });
  const j = one(err.dom.root, 'input'); j.value = 'x'; j.fire('input');
  one(err.dom.root, 'send').fire('click');
  await until(() => !!elements(err.dom.root).find((n) => n.getAttribute('data-t') === 'err'), 'the error');
  checkFooter(err.dom.root, 'error');
  one(err.dom.root, 'conv-toggle').fire('click');
  checkFooter(err.dom.root, 'list pane');
});

test('legal: the plugin CSS carries the board rules for .ac-legal byte for byte, and the sources hold the text once', () => {
  const board = readFileSync(join(root, '..', '..', 'docs', 'open_design_sync', 'board-legal-footers-2026-11-10.html'), 'utf8');
  const rules = board.split('\n').filter((l) => l.startsWith('.ac-legal{') || l.startsWith('.ac-root[data-density="compact"] .ac-legal{'));
  assert.equal(rules.length, 2);
  const css = read('static', 'main.css');
  for (const l of rules) assert.ok(css.includes(l + '\n') || css.endsWith(l), l);
  assert.equal(read('src', 'logic', 'words.ts').split(TEXT).length - 1, 1);
});
