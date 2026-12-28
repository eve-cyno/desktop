// The behaviour of the search box (debounce, clear button, Escape, searchOnEnter, count announcement, keyboard path).
// Markup against the board is in design-list.test.ts. Nodes are never passed to assert.equal; texts and flags are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDom } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createShell } from '../src/view/shell.js';
import { createSearch, SEARCH_DEBOUNCE_MS } from '../src/view/search.js';
import { FILTER_DEBOUNCE_MS } from '../src/view/announce.js';
import { S07 } from '../src/strings.js';
import { parseMessage } from '../src/worker/protocol.js';

function rig(enterMode = false) {
  const { doc } = makeDom();
  const clock = new FakeClock(0);
  const sh = createShell(doc, { clock });
  const sent: string[] = [];
  const hits: string[] = [];
  const search = createSearch(doc, { box: sh.searchBox, input: sh.searchInput }, {
    client: { search: (t: string) => { sent.push(t); } }, announcer: sh.announcer, timers: clock, enterMode, onToGrid: () => { hits.push('grid'); },
  });
  const type = (text: string): void => { sh.searchInput.value = text; sh.searchInput.fire('input'); };
  const clearBtn = () => sh.searchBox.childNodes.find((c: any) => c.getAttribute?.('aria-label') === S07.clear) ?? null;
  return { doc, clock, sh, search, sent, hits, type, clearBtn };
}

test('typing waits for the debounce and sends only the last text', async () => {
  const r = rig();
  r.type('h'); await r.clock.advance(SEARCH_DEBOUNCE_MS - 1);
  r.type('ha'); await r.clock.advance(SEARCH_DEBOUNCE_MS - 1);
  assert.deepEqual(r.sent, []);
  await r.clock.advance(1);
  assert.deepEqual(r.sent, ['ha']);
  assert.equal(r.clock.pending, 0);
});

test('the clear button exists only while the box has text, clears at once, cancels a pending send and returns the focus', async () => {
  const r = rig();
  assert.equal(r.clearBtn(), null);
  r.type('hau');
  assert.ok(r.clearBtn());
  assert.equal(r.clearBtn()!.getAttribute('type'), 'button');
  (r.clearBtn() as any).click();
  assert.equal(r.sh.searchInput.value, '');
  assert.equal(r.clearBtn(), null);
  assert.deepEqual(r.sent, ['']);
  await r.clock.advance(5000);
  assert.deepEqual(r.sent, [''], 'the cancelled debounce does not send "hau" later');
  assert.equal(r.doc.activeElement, r.sh.searchInput);
});

test('Escape in the box clears it and is consumed; Escape in an empty box is left to the shell', async () => {
  const r = rig();
  r.type('hauler'); await r.clock.advance(SEARCH_DEBOUNCE_MS);
  const e = r.sh.searchInput.fire('keydown', { key: 'Escape' });
  assert.equal(e.defaultPrevented, true);
  assert.equal(r.sh.searchInput.value, '');
  assert.deepEqual(r.sent, ['hauler', '']);
  const e2 = r.sh.searchInput.fire('keydown', { key: 'Escape' });
  assert.equal(e2.defaultPrevented, false);
  assert.deepEqual(r.sent, ['hauler', '']);
});

test('the shell Esc path (shell clears the box, then reports the change) leaves one empty search and no clear button', () => {
  const r = rig();
  r.type('hauler');
  r.sh.searchInput.value = '';
  r.search.changed(); // what the host wires to ShellOpts.onSearchChange
  assert.deepEqual(r.sent, ['']);
  assert.equal(r.clearBtn(), null);
});

test('IME composition does not send a half-typed text', async () => {
  const r = rig();
  r.sh.searchInput.value = 'ha';
  r.sh.searchInput.fire('input', { isComposing: true });
  await r.clock.advance(SEARCH_DEBOUNCE_MS);
  assert.deepEqual(r.sent, []);
});

test('searchOnEnter: typing sends nothing, Enter sends, clearing sends at once; placeholder and name say "press Enter"', async () => {
  const r = rig(true);
  assert.equal(r.sh.searchInput.getAttribute('placeholder'), S07.placeholderEnter);
  assert.equal(r.sh.searchInput.getAttribute('aria-label'), S07.placeholderEnter);
  r.type('hauler'); await r.clock.advance(10_000);
  assert.deepEqual(r.sent, []);
  r.sh.searchInput.fire('keydown', { key: 'Enter' });
  assert.deepEqual(r.sent, ['hauler']);
  (r.clearBtn() as any).click();
  assert.deepEqual(r.sent, ['hauler', '']);
});

test('without searchOnEnter Enter sends a pending text now (no wait) and moves to the grid; ArrowDown moves to the grid', async () => {
  const r = rig();
  r.type('hauler');
  r.sh.searchInput.fire('keydown', { key: 'Enter' });
  assert.deepEqual(r.sent, ['hauler']);
  await r.clock.advance(SEARCH_DEBOUNCE_MS * 4);
  assert.deepEqual(r.sent, ['hauler'], 'sent once');
  assert.deepEqual(r.hits, ['grid']);
  const e = r.sh.searchInput.fire('keydown', { key: 'ArrowDown' });
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(r.hits, ['grid', 'grid']);
});

test('setCount announces "<n> of <m> items" once, 500 ms after the last call, through the polite region', async () => {
  const r = rig();
  r.search.setCount(12, 1284);
  r.search.setCount(4, 1284);
  await r.clock.advance(FILTER_DEBOUNCE_MS - 1);
  assert.equal(r.sh.announcer.region.textContent, '');
  await r.clock.advance(1);
  assert.equal(r.sh.announcer.region.textContent.trim(), '4 of 1,284 items');
});

test('setText fills the box without sending and shows the clear button; a null total announces the bare count', async () => {
  const r = rig();
  r.search.setText('hauler');
  assert.equal(r.sh.searchInput.value, 'hauler');
  assert.ok(r.clearBtn());
  assert.deepEqual(r.sent, []);
  r.search.setCount(1284, null);
  await r.clock.advance(FILTER_DEBOUNCE_MS);
  assert.equal(r.sh.announcer.region.textContent.trim(), '1,284 items');
  assert.equal(r.search.text(), 'hauler');
});

test('search text over MAX_TEXT is cut on the page, with a notice, so the Worker never refuses the query', async () => {
  const r = rig();
  r.type('a'.repeat(5000));
  await r.clock.advance(SEARCH_DEBOUNCE_MS);
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0]!.length, 4096);
  assert.equal(r.sh.searchInput.value.length, 4096, 'the box shows what is searched');
  assert.equal(r.sh.announcer.region.textContent.trim(), 'Search text is too long; shortened to 4,096 characters.', 'the limit is written like S09\'s: with a comma');
  assert.equal(parseMessage({ type: 'query', gen: 1, sort: [{ col: 'name', dir: 'asc' }], search: r.sent[0] })?.type, 'query');
});

test('the cut never splits a surrogate pair', async () => {
  const r = rig();
  r.type('a'.repeat(4095) + '\u{1F600}');
  await r.clock.advance(SEARCH_DEBOUNCE_MS);
  assert.equal(r.sent[0]!.length, 4095);
});
