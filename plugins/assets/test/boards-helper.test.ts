import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBoard, framesOf, frameByCaption, shapeOfBoard, shapeOfFake, diffShapes, textsOf, classSet, findAll, type BoardName, type BNode } from './helpers/boards.js';
import { makeDom } from './fakes/dom.js';
import { el, icon, clear } from '../src/view/dom.js';
import * as T from '../src/strings.js';

// The board helper, the DOM kit and the first sections of the string table.

// State id -> board and the number of frames the approved boards carry for it (a changed count means a board was edited: look at it).
const P1: Record<string, [BoardName, number]> = {
  S01: ['first-run', 2], S02: ['first-run', 2], S03: ['first-run', 3], S04: ['first-run', 3], S05: ['first-run', 2],
  S06: ['list', 3], S07: ['list', 3], S10: ['list', 3], S12: ['list', 8], S13: ['list', 2],
  S14: ['large', 3], S15: ['large', 3], S16: ['large', 2],
  S17: ['tree', 4], S18: ['tree', 1], S19: ['tree', 4],
  S36: ['sync', 3], // 3: the UTC basis status line frame was added S37: ['sync', 2], S38: ['sync', 1], S39: ['sync', 2], S42: ['sync', 4],
};

test('every P1 state has its frames, found by the state id in the caption', () => {
  for (const [state, [board, n]] of Object.entries(P1)) {
    const frames = framesOf(loadBoard(board), state);
    assert.equal(frames.length, n, `${state} in board-${board}`);
    for (const f of frames) {
      assert.ok(f.caption.includes(state), f.caption);
      assert.ok(!f.caption.endsWith('dark'), 'the theme label is not part of the caption');
      assert.equal(f.root.tag, 'div');
      assert.ok(f.root.attrs.class?.split(' ').includes('as'), `${state}: frame root is .as`);
    }
  }
});

test('a frame is found by caption text, and a missing or ambiguous caption throws', () => {
  const shell = loadBoard('shell');
  assert.ok(shell.frames.length >= 8, 'shell frames have no state id; they are found by caption');
  assert.equal(frameByCaption(shell, 'Search open: the box takes a row of its own').caption.startsWith('Search open'), true);
  assert.throws(() => frameByCaption(shell, 'no such caption'), /no frame/);
  assert.throws(() => frameByCaption(shell, 'Tile,'), /frames match/);
});

test('entities are decoded and the S01 text is the board text', () => {
  const f = framesOf(loadBoard('first-run'), 'S01')[0];
  const t = textsOf(f.root);
  assert.ok(t.includes("To leave a character out, change this plugin's characters in Settings > Privacy."), t.join('|'));
  assert.ok(t.includes('Characters it will read (6)'));
});

test('the shape of a board frame ignores bd-* classes and text, keeps classes, ids, nesting and aria names', () => {
  const f = framesOf(loadBoard('first-run'), 'S01')[0];
  const btn = findAll(f.root, 'as-btn')[0];
  assert.deepEqual(shapeOfBoard(btn).cls, ['as-btn', 'primary'], 'bd-focus is board only');
  const sec = shapeOfBoard(findAll(f.root, 'as-intro')[0]);
  assert.equal(sec.tag, 'section');
  assert.deepEqual(sec.attrs, ['aria-labelledby=as-welcome-t'], 'name and value');
  assert.deepEqual(shapeOfBoard(findAll(f.root, 'as-intro')[0], { valuesExcept: /^aria-labelledby$/ }).attrs, ['aria-labelledby'], 'a documented exception drops the value only');
  assert.deepEqual(classSet(sec).includes('as-names'), true);
});

test('the shape compares the VALUE of role and aria attributes: a wrong value is reported, and valuesExcept leaves only the value out', () => {
  const { doc } = makeDom();
  const want = { tag: 'ul', cls: [], attrs: ['aria-expanded=true'], kids: [] };
  const mk = (v: string) => shapeOfFake(el(doc, 'ul', { 'aria-expanded': v }));
  assert.deepEqual(diffShapes(want, mk('true')), []);
  const d = diffShapes(want, mk('false'));
  assert.equal(d.length, 1);
  assert.match(d[0], /aria-expanded=true.*aria-expanded=false/);
  const loose = (v: string) => shapeOfFake(el(doc, 'ul', { 'aria-expanded': v }), { valuesExcept: /^aria-expanded$/ });
  assert.deepEqual(diffShapes({ ...want, attrs: ['aria-expanded'] }, loose('false')), []);
});

// A hand-built copy of the S01 wide frame's list block, as a view would render it.
function names(doc: ReturnType<typeof makeDom>['doc'], cls = 'as-names') {
  return el(doc, 'ul', { class: cls, 'aria-labelledby': 'as-welcome-l' }, ['Aster Quill', 'Brennik Sol'].map((n) =>
    el(doc, 'li', {}, [icon(doc, 'user'), n])));
}

test('class-set comparison: equal passes, a changed class, a missing aria name and a moved child are reported', () => {
  const f = framesOf(loadBoard('first-run'), 'S01')[0];
  const want = shapeOfBoard(findAll(f.root, 'as-names')[0]);
  // the board list has six items; compare one item's shape, which is what a view test does per row
  const li = want.kids[0];
  const { doc } = makeDom();
  const ok = shapeOfFake(names(doc).childNodes[0]);
  assert.deepEqual(diffShapes(li, ok), []);

  const bad = shapeOfFake(names(doc, 'as-name').childNodes[0]);
  assert.deepEqual(diffShapes(li, bad), [], 'the li itself carries no class; the changed class is on the ul');
  const ulBad = shapeOfFake(names(doc, 'as-name'));
  const ulWant = { ...want, kids: want.kids.slice(0, 2) };
  const d = diffShapes(ulWant, ulBad);
  assert.equal(d.length, 1, d.join('\n'));
  assert.match(d[0], /class/);
  assert.match(d[0], /as-names/);
  assert.match(d[0], /as-name\b/);

  const noAria = el(doc, 'ul', { class: 'as-names' }, [el(doc, 'li', {}, [icon(doc, 'user')]), el(doc, 'li', {}, [icon(doc, 'user')])]);
  assert.match(diffShapes(ulWant, shapeOfFake(noAria)).join('\n'), /aria-labelledby/);

  const moved = el(doc, 'ul', { class: 'as-names', 'aria-labelledby': 'as-welcome-l' }, [el(doc, 'li', {}, []), el(doc, 'li', {}, [icon(doc, 'user')])]);
  assert.match(diffShapes(ulWant, shapeOfFake(moved)).join('\n'), /svg|children/);
});

test('text is compared separately from the shape', () => {
  const { doc } = makeDom();
  const li = el(doc, 'li', {}, [icon(doc, 'user'), 'Aster Quill', ' ', 'x']);
  assert.deepEqual(textsOf(li), ['Aster Quill x'], 'adjacent text nodes merge');
});

test('the DOM kit: attributes, class arrays, booleans, listeners, children, no markup from data', () => {
  const { doc } = makeDom();
  let clicked = 0;
  const b = el(doc, 'button', { type: 'button', class: ['as-btn', 'primary'], disabled: true, hidden: false, 'data-n': 3, title: null, onclick: () => { clicked++; } },
    ['<b>not markup</b>', null, undefined, false, el(doc, 'span', {}, ['x'])]);
  assert.equal(b.getAttribute('class'), 'as-btn primary');
  assert.equal(b.getAttribute('disabled'), '');
  assert.equal(b.getAttribute('hidden'), null);
  assert.equal(b.getAttribute('data-n'), '3');
  assert.equal(b.getAttribute('title'), null);
  assert.equal(b.childNodes.length, 2);
  assert.equal(b.textContent, '<b>not markup</b>x');
  b.fire('click'); b.fire('click');
  assert.equal(clicked, 2);
  assert.throws(() => el(doc, 'div', { innerHTML: '<i>' }), /innerHTML/);
  assert.throws(() => el(doc, 'div', { outerHTML: '<i>' }), /outerHTML/);
  const ic = icon(doc, 'user');
  assert.equal(ic.tagName, 'svg');
  assert.equal(ic.getAttribute('class'), 'as-ico');
  assert.equal(ic.getAttribute('aria-hidden'), 'true');
  assert.equal(ic.childNodes[0].getAttribute('href'), '#as-i-user');
  clear(b);
  assert.equal(b.childNodes.length, 0);
});

test('a node in a failing assert does not walk the tree (labels, not nodes)', () => {
  const { doc } = makeDom();
  const n = el(doc, 'div', { class: 'as' }, [el(doc, 'p', {}, ['x'])]);
  assert.equal(JSON.stringify({ n }), '{"n":"<div class=\\"as\\">"}');
});

// ---- src/strings.ts against the boards ---------------------------------------------------------------------------------------------
const runs = (board: BoardName, ...states: string[]): Set<string> => new Set(states.flatMap((s) => framesOf(loadBoard(board), s).flatMap((f) => textsOf(f.root))));
const has = (set: Set<string>, ...want: string[]): void => { for (const w of want) assert.ok(set.has(w), `not in the board: ${JSON.stringify(w)}`); };

test('strings: S01-S05 are the board texts, except the one Addendum edit of S01', () => {
  has(runs('first-run', 'S01'), T.S01.title, T.S01.p1, T.S01.p2Board, T.S01.p3, T.S01.p4, T.S01.listHeading(6), T.S01.note, T.S01.start);
  assert.ok(T.S01.p2.startsWith(T.S01.p2Board.slice(0, T.S01.p2Board.indexOf(' It has no internet'))));
  assert.ok(T.S01.p2.endsWith('It has no internet access of its own. Other plugins see only what you allow in Assets\' settings.'));
  has(runs('m3-sharing', 'S01'), T.S01.p2); // the corporation sharing board draws the new second paragraph
  has(runs('first-run', 'S02'), T.S02.title, T.S02.body);
  has(runs('first-run', 'S03'), T.S03.title, T.S03.estimateUnknown, T.S03.estimateMinutes(9), T.S03.estimateOneMinute, T.S03.open, T.S03.placesNote, T.S03.usable,
    T.S03.assetsPage(2, 23), T.S03.assetsWaiting, T.S03.assetsDone('3,412'), T.S03.assetsNothing, T.S03.names(38, 38), T.S03.places(4, 6), T.S03.business(6, 6),
    T.S03.prices.loading, T.S03.prices.done, T.S03.notGranted('assets'), T.S03.notGranted('orders'), T.S03.notGrantedNote('Corva Lune', 'assets'),
    T.S03.notGrantedNote('Elin Varo', 'orders'), T.S03.needsReauth, T.S03.needsReauthNote('Dask Morrow'), T.S03.announceRead('Elin Varo', '1,626'));
  has(runs('first-run', 'S04'), T.S04.banner(3, 6), T.S04.showProgress);
  has(runs('first-run', 'S05'), T.S05.title, T.S05.one('Halden Pike', '15:20'), T.S05.group, T.S05.groupScope('Fresh alts'));
});

test('strings: S36-S39 and S42 are the board texts', () => {
  has(runs('sync', 'S36'), T.S36.synced('14:20', 12, '15:20'), T.S36.syncedAttention('14:20', 2), T.S36.syncing(3, 12, 'Aster Quill', 4, 12), T.S36.upToDate('15:20'),
    T.S36.paused, T.S36.details, T.S36.prices('12 min'));
  has(runs('list', 'S06'), T.S36.pricesStale('7 h'));
  const s37 = runs('sync', 'S37');
  has(s37, T.S37.title, ...T.S37.columns, T.S37.tryAgain, T.S37.syncNow, ...Object.values(T.S37.data), ...Object.values(T.S37.state), T.S37.noteReauth('Dask Morrow'),
    T.S37.notePlacesNotGranted('Corva Lune'), T.S37.noteEsiError(502), T.S37.noteTimeout, T.S37.noteUnreachable, T.S37.footer, T.S39.pageFailed(7, 12, '13:20', '14:35'), T.S39.changedWhileRead('14:31'));
  has(runs('sync', 'S38'), T.S38.banner(['Dask Morrow', 'Corva Lune'], '09:12'), T.S38.details, T.S38.ownerMark, T.S38.ownerHidden('09:12'), T.S38.ownerNote('09:12'), T.S38.tooltipTitle('Dask Morrow'));
  has(runs('sync', 'S39'), T.S39.chip, T.S39.pageFailed(7, 12, '13:20', '14:35'), T.S39.changedWhileRead('14:31'));
  const s42 = runs('sync', 'S42');
  has(s42, T.S42.title);
  for (const f of ['the database', 'paged ESI reads', 'the item data pack', 'large file saving'] as const) has(s42, T.S42.body(f));
});

// The Addendum frames, found by caption. They reuse the boards' classes, and add UTC basis markers and tooltips.
const timesOf = (n: BNode): BNode[] => (n.tag === 'time' ? [n] : []).concat(...n.kids.map(timesOf));
const joined = (board: BoardName, cap: string): string => textsOf(frameByCaption(loadBoard(board), cap).root).join(' ');
const hasLabel = (n: BNode, label: string): boolean => n.attrs['aria-label'] === label || n.kids.some((k) => hasLabel(k, label));

test('Addendum frames: business and sync UTC basis (UTC headers, <time datetime title>, the marker, the tooltip shown)', () => {
  const orders = frameByCaption(loadBoard('business'), 'S30-S33 · UTC basis');
  const t = textsOf(orders.root);
  assert.ok(t.includes('Issued (UTC)') && t.includes('Expires') && !t.includes('Issued'), 'Issued gains (UTC); Expires is relative and stays');
  const times = timesOf(orders.root);
  assert.ok(times.length > 0);
  for (const x of times) {
    assert.match(x.attrs.datetime ?? '', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.match(x.attrs.title ?? '', /^\d{4}-\d\d-\d\d \d\d:\d\d UTC · \d{4}-\d\d-\d\d \d\d:\d\d local$/, 'UTC first in the UTC basis');
  }
  assert.ok(t.includes(times.find((x) => x.attrs['aria-describedby'])!.attrs.title!), 'the tooltip of the focused time is drawn');
  const wallet = frameByCaption(loadBoard('business'), 'S32 Wallet · UTC basis');
  const w = textsOf(wallet.root);
  assert.ok(w.includes('Time (UTC)') && w.includes('Updated (UTC)'));

  assert.ok(joined('sync', 'S36 Status line · UTC basis').includes('Synced at 13:20 UTC · 12 characters · next update about 14:20 UTC'));
  const s = frameByCaption(loadBoard('sync'), 'S36 Status line · UTC basis');
  assert.ok(timesOf(s.root).some((x) => x.attrs.title === '2026-11-02 13:20 UTC · 2026-11-02 14:20 local'));
  assert.ok(textsOf(s.root).includes('2026-11-02 13:20 UTC · 2026-11-02 14:20 local'), 'tooltip shown');
});

test('Addendum frames: shell UTC basis, S44 Other plugins and S48', () => {
  assert.ok(joined('shell', 'Tile, UTC basis').includes('Synced 13:20 UTC · 12 characters'));
  assert.ok(textsOf(frameByCaption(loadBoard('shell'), 'Status item, UTC basis').root).includes('Assets: synced 13:20 UTC'));

  const d = textsOf(frameByCaption(loadBoard('data'), 'S44 Data and backup · Other plugins').root);
  assert.equal(d.filter((x) => x === 'Other plugins').length, 2);
  assert.equal(d.filter((x) => x === 'Plugins you allowed in Settings > Privacy can ask Assets how many of each item your characters own and what they are worth. They never learn where things are.').length, 2);
  assert.ok(d.includes('Sharing is on. Turn it off in Settings > Plugins > Assets.') && d.includes('Sharing is off.'));

  const h = frameByCaption(loadBoard('history'), 'S48 Fewer hourly points');
  const ht = textsOf(h.root);
  assert.ok(ht.includes('You lowered "Keep hourly value points for" from 90 to 30 days. 17,280 hourly points older than 30 days will become one point a day. This cannot be undone.'), ht.join('|'));
  assert.ok(ht.includes('Until you choose, hourly points are kept for 90 days.'));
  assert.ok(ht.includes('Thin now') && ht.includes('Not now'));
  assert.ok(ht.includes('Thinned 17,280 hourly points. Hourly points now cover 30 days.'));
  assert.ok(ht.includes('Assets could not thin the value points. It asks again at the next start.'));
  assert.ok(hasLabel(h.root, 'Value point retention'));
  assert.equal(findAll(h.root, 'bd-focus').length, 0, 'the banner takes no focus by itself');
});
