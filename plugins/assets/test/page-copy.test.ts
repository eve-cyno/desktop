// Copy through the page in the user's gesture (document.execCommand('copy')), because the plugin session refuses the clipboard permission.
// Never pass a FakeNode to assert.equal: the checks compare strings, numbers and booleans.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyInGesture } from '../src/pages/page-copy.js';
import { LIST_TEXT } from '../src/strings.js';
import { createCopier, writeClipboard } from '../src/pages/list-copy.js';
import { makeDom, type FakeDocument, type FakeNode } from './fakes/dom.js';

/** A fake page with a `body` and an opener button that has the focus. */
/** `badRemovals` counts removeChild calls on a node that is not a child (the production code swallows that throw, so the test counts it). */
let badRemovals = 0;
function page(): { doc: FakeDocument; body: FakeNode; opener: FakeNode } {
  badRemovals = 0;
  const { doc, root } = makeDom();
  (doc as unknown as { body: FakeNode }).body = root;
  const opener = doc.createElement('button');
  // Strict like a browser: removing a node that is not a child throws, so a second removal path is caught.
  const loose = root.removeChild.bind(root);
  root.removeChild = (<T extends FakeNode>(n: T): T => { if (!root.childNodes.includes(n)) { badRemovals++; throw new Error('NotFoundError: not a child'); } return loose(n); }) as typeof root.removeChild;
  root.appendChild(opener);
  opener.focus();
  return { doc, body: root, opener };
}

/** `document` and `navigator` for the length of `fn`; restored after. */
async function withGlobals(doc: unknown, clipboard: unknown, fn: () => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const hadDoc = Object.getOwnPropertyDescriptor(g, 'document');
  const hadNav = Object.getOwnPropertyDescriptor(g, 'navigator');
  Object.defineProperty(g, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(g, 'navigator', { value: clipboard === undefined ? {} : { clipboard }, configurable: true, writable: true });
  try { await fn(); } finally {
    if (hadDoc) Object.defineProperty(g, 'document', hadDoc); else delete g['document'];
    if (hadNav) Object.defineProperty(g, 'navigator', hadNav); else delete g['navigator'];
  }
}

test('copyInGesture: copies the text, removes its textarea and gives the focus back to the opener', () => {
  const { doc, body, opener } = page();
  assert.equal(copyInGesture(doc, 'a\tb'), true);
  assert.deepEqual(doc.copied, ['a\tb']);
  assert.equal(doc.created.filter((n) => n.tagName === 'textarea').length, 1);
  assert.equal(doc.created.filter((n) => n.tagName === 'textarea').every((n) => n.parentNode === null), true, 'the textarea is gone');
  assert.equal(body.childNodes.length, 1, 'only the opener is left');
  assert.equal(badRemovals, 0, 'the textarea is removed once, by remove()');
  assert.equal(doc.activeElement === opener, true, 'the focus is back on the opener');
});

test('copyInGesture: false when execCommand answers false, and the page is left clean', () => {
  const { doc, body, opener } = page();
  doc.copyWorks = false;
  assert.equal(copyInGesture(doc, 'x'), false);
  assert.equal(body.childNodes.length, 1);
  assert.equal(doc.activeElement === opener, true);
});

test('writeClipboard: the page copy goes first; the clipboard API is not asked when it worked', async () => {
  const { doc } = page();
  const written: string[] = [];
  await withGlobals(doc, { writeText: async (t: string) => { written.push(t); } }, async () => {
    assert.equal(await writeClipboard('hello'), true);
  });
  assert.deepEqual(doc.copied, ['hello']);
  assert.deepEqual(written, []);
});

test('writeClipboard: falls back to the clipboard API when the page copy fails', async () => {
  const { doc } = page();
  doc.copyWorks = false;
  const written: string[] = [];
  await withGlobals(doc, { writeText: async (t: string) => { written.push(t); } }, async () => {
    assert.equal(await writeClipboard('hello'), true);
  });
  assert.deepEqual(written, ['hello']);
});

test('writeClipboard: reports failure only when both paths fail', async () => {
  const { doc } = page();
  doc.copyWorks = false;
  await withGlobals(doc, { writeText: async () => { throw new Error('refused'); } }, async () => { assert.equal(await writeClipboard('x'), false); });
  await withGlobals(doc, undefined, async () => { assert.equal(await writeClipboard('x'), false); });
  doc.copyWorks = true;
  await withGlobals(doc, { writeText: async () => { throw new Error('refused'); } }, async () => { assert.equal(await writeClipboard('x'), true); });
});

test('Items Ctrl+C: the copy path calls copyInGesture (execCommand) once', async () => {
  const { doc } = page();
  const said: string[] = [];
  await withGlobals(doc, undefined, async () => {
    const copier = createCopier({
      clock: { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) as never, clearTimeout: (t: never) => clearTimeout(t) },
      requestWindow: (gen, start) => { queueMicrotask(() => copier.rows({ gen, start, rows: [{ cells: ['a', 'b'] }, { cells: ['c', 'd'] }] as never })); },
      gen: () => 1, resultCount: () => 2, selectedCount: () => 2, columns: () => [] as never, say: (t) => { said.push(t); }, isDead: () => false,
    });
    await copier.copyRanges([[0, 1]]);
  });
  assert.deepEqual(doc.copied, ['a\tb\nc\td']);
  assert.deepEqual(said, [LIST_TEXT.copied(2)]);
});

test('copyInGesture: execCommand throws -> false, textarea removed, focus restored', () => {
  const { doc, body, opener } = page();
  doc.execCommand = () => { throw new Error('boom'); };
  assert.equal(copyInGesture(doc, 'x'), false);
  assert.equal(body.childNodes.length, 1);
  assert.equal(doc.created.filter((n) => n.tagName === 'textarea').every((n) => n.parentNode === null), true);
  assert.equal(doc.activeElement === opener, true);
});

test('copyInGesture: select throws -> false, textarea removed, focus restored, execCommand not reached', () => {
  const { doc, body, opener } = page();
  const make = doc.createElement.bind(doc);
  doc.createElement = ((tag: string) => { const n = make(tag); n.select = () => { throw new Error('no select'); }; return n; }) as typeof doc.createElement;
  assert.equal(copyInGesture(doc, 'x'), false);
  assert.deepEqual(doc.copied, []);
  assert.equal(body.childNodes.length, 1);
  assert.equal(doc.activeElement === opener, true);
});

test('copyInGesture: focus is restored without scrolling', () => {
  const { doc, opener } = page();
  const calls: unknown[] = [];
  opener.focus = ((o?: unknown) => { calls.push(o); }) as typeof opener.focus;
  assert.equal(copyInGesture(doc, 'x'), true);
  assert.deepEqual(calls, [{ preventScroll: true }]);
});

test('writeClipboard: a document without body or without execCommand goes straight to the clipboard API', async () => {
  for (const broken of [{ createElement: () => { throw new Error('not used'); }, execCommand: () => true }, { createElement: () => { throw new Error('not used'); }, body: {} }]) {
    const written: string[] = [];
    await withGlobals(broken, { writeText: async (t: string) => { written.push(t); } }, async () => {
      assert.equal(await writeClipboard('hi'), true);
    });
    assert.deepEqual(written, ['hi']);
  }
});
