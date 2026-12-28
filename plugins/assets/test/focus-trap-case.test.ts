// A real browser reports `tagName` in upper case ('BUTTON'). The focus traps of the dialogs must not depend on the case the fake DOM happens to use.
// Never pass a FakeNode to assert.equal: the checks compare booleans and strings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom as makeLowerDom, type FakeNode } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { openPlaceName } from '../src/view/placename.js';
import { openSyncDetails } from '../src/view/syncdetails.js';
import { createShell } from '../src/view/shell.js';
import type { StatusInput } from '../src/logic/statusline.js';

/** The fake DOM with the browser's tag names: every element made through `createElement` reports `BUTTON`, `INPUT`, ... */
function makeDom() {
  const d = makeLowerDom();
  const make = d.doc.createElement.bind(d.doc);
  d.doc.createElement = (tag: string): FakeNode => {
    const n = make(tag);
    Object.defineProperty(n, 'tagName', { value: tag.toUpperCase(), enumerable: true });
    return n;
  };
  return d;
}

function enabled(root: FakeNode, tags: string[]): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (n: FakeNode): void => { for (const c of n.childNodes) { if (c.nodeType !== 1) continue; if (tags.includes(c.tagName.toLowerCase()) && !c.hasAttribute('disabled')) out.push(c); walk(c); } };
  walk(root);
  return out;
}

test('the fake document used here reports upper-case tag names', () => {
  const { doc } = makeDom();
  assert.equal(doc.createElement('button').tagName, 'BUTTON');
});

test('Name this place: Tab on the last control goes to the first, Shift+Tab on the first to the last (upper-case tag names)', () => {
  const { doc, root } = makeDom();
  const host = doc.createElement('div'); root.appendChild(host);
  const dlg = openPlaceName(doc, { host, label: 'Home citadel (your name)', name: 'Home citadel', removable: true, idPrefix: 'np', suggest: () => [], resolve: () => null, onSave() {}, onRemove() {}, onClose() {} });
  const list = enabled(dlg.root, ['button', 'input']);
  assert.ok(list.length >= 4);
  list.at(-1)!.focus();
  const t = dlg.root.fire('keydown', { key: 'Tab' });
  assert.equal(t.defaultPrevented, true);
  assert.equal(doc.activeElement === list[0], true);
  dlg.root.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement === list.at(-1), true);
});

test('Sync details: Tab on the last button goes to the first (upper-case tag names)', () => {
  const { doc } = makeDom();
  const now = Date.UTC(2026, 10, 3, 14, 20);
  const shell = createShell(doc, { clock: new FakeClock(now) });
  const input: StatusInput = { rows: [], price: { fetchedAt: now, nextDueAt: now + 3600_000, errorCode: null }, names: new Map(), now, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null };
  const d = openSyncDetails(doc, { host: shell.root, before: shell.announcer.region, input, onTryAgain() {}, onSyncNow() {}, onClose() {} });
  const list = enabled(d.root, ['button']);
  assert.ok(list.length >= 2);
  list.at(-1)!.focus();
  d.root.fire('keydown', { key: 'Tab' });
  assert.equal(doc.activeElement === list[0], true);
  d.root.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement === list.at(-1), true, 'Shift+Tab on the first control wraps to the last');
});
