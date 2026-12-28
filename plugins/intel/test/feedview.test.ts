// The feed and the band under motion: a new report carries data-new for 1300 ms, a band change flips data-rev on the same element. Fake DOM, fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, type El } from './fakedom.js';
import { bundled } from './bundled.js';
import type { ParsedLine } from '../src/logic/parse.js';
import type { FeedRow } from '../src/app/app.js';
import type { BandState } from '../src/pages/feedview.js';
import { applyMotion, motionOf } from '../src/logic/theme.js';
import type { ThemeInfo } from '@eve-cyno/plugin-api';

(globalThis as any).document = doc;
const { mountFeed } = await import('../src/pages/feedview.js');

const u = bundled();
const G = u.byName.get('g95f-h')!, H = u.byName.get('b-dbyq')!;
const T0 = 1_800_000_000_000;
const line = (system = G, over: Partial<ParsedLine> = {}): ParsedLine => ({ kind: 'report', system, confidence: 'exact', candidates: [system], pilots: [], plus: null, ships: [], flags: [], ...over });
const mk = (id: number, over: Partial<FeedRow> = {}): FeedRow => ({ id, at: T0, heard: T0, channel: 'Intel South', speaker: 's', line: 'x', parsed: line(), ...over });

function rig(rows: FeedRow[], band: Partial<BandState> = {}) {
  const st = { rows, now: T0, band: { channels: { state: 'listening', value: '1 listening', sub: 'Intel South' }, references: null, map: 'ok', clipboard: 'on', ...band } as BandState };
  let picks = 0;
  const app: any = { rows: () => st.rows, openCount: () => 0, rowOf: () => undefined, pickCandidate: () => undefined };
  const root = doc.createElement('div') as unknown as HTMLElement;
  const view = mountFeed(root, app, u, () => st.now, { band: () => st.band, pickChannels: () => { picks++; } });
  const r = root as unknown as El;
  const all = (t: string): El[] => r.all().filter(e => e.attrs.get('data-t') === t);
  const fresh = (): string[] => all('feed-row').filter(e => e.hasAttribute('data-new')).map(e => e.getAttribute('data-kind') ?? '');
  const marked = (): number => all('feed-row').filter(e => e.hasAttribute('data-new')).length;
  const item = (t: string): El => all(t)[0]!;
  return { st, view, r, all, marked, fresh, item, picks: () => picks };
}

test('the first draw marks no row; a report that arrives after it is marked, with data-new="a"', () => {
  const g = rig([mk(1), mk(2)]);
  assert.equal(g.marked(), 0);
  g.st.rows = [mk(3), mk(1), mk(2)];
  g.view.refresh();
  assert.equal(g.marked(), 1);
  const li = g.all('feed-row')[0]!;
  assert.equal(li.getAttribute('data-new'), 'a');
});

test('a second refresh with no new report plays nothing: the same nodes, no new mark', () => {
  const g = rig([mk(1)]);
  g.st.rows = [mk(2), mk(1)];
  g.view.refresh();
  const before = g.all('feed-row');
  g.st.now += 300;
  g.view.refresh();
  g.view.refresh();
  assert.equal(g.marked(), 1, 'the one mark stays until it expires; no second row is marked');
  assert.deepEqual(g.all('feed-row'), before, 'the rows are the same nodes');
  g.st.now += 1_100;   // 1400 ms after the arrival
  g.view.refresh();
  assert.equal(g.marked(), 0);
  g.view.refresh();
  g.view.refresh();
  assert.equal(g.marked(), 0, 'a refresh after the mark ended plays nothing');
});

test('the mark clears once 1300 ms have passed, not before', () => {
  const g = rig([]);
  g.st.rows = [mk(1)];
  g.view.refresh();
  assert.equal(g.marked(), 1);
  g.st.now += 1_299; g.view.refresh();
  assert.equal(g.marked(), 1);
  g.st.now += 1; g.view.refresh();
  assert.equal(g.marked(), 0);
});

test('a filter round trip marks nothing: rows that come back are not new', () => {
  const g = rig([mk(1, { channel: 'A' }), mk(2, { channel: 'B' })]);
  const sel = g.all('filter-channel')[0]!;
  sel.value = 'A'; sel.fire('change');
  assert.equal(g.all('feed-row').length, 1);
  sel.value = ''; sel.fire('change');
  assert.equal(g.all('feed-row').length, 2);
  assert.equal(g.marked(), 0);
});

test('a report that arrives while the filter hides it is not marked when the filter ends', () => {
  const g = rig([mk(1, { channel: 'A' })]);
  const sel = g.all('filter-channel')[0]!;
  sel.value = 'A'; sel.fire('change');
  g.st.rows = [mk(2, { channel: 'B' }), mk(1, { channel: 'A' })];
  g.view.refresh();
  assert.equal(g.all('feed-row').length, 1);
  sel.value = ''; sel.fire('change');
  assert.equal(g.all('feed-row').length, 2);
  assert.equal(g.marked(), 0);
});

test('a row rebuilt by a candidate pick (new parse, same id) is not marked', () => {
  const g = rig([mk(1, { parsed: line(-1, { confidence: 'ambiguous', candidates: [G, H] }) })]);
  g.st.rows = [mk(1, { parsed: line(G) })];
  g.view.refresh();
  assert.equal(g.all('feed-row').length, 1);
  assert.equal(g.marked(), 0);
});

test('a re-sort that moves a marked row drops its mark instead of replaying it; a row that stays keeps it', () => {
  const g = rig([mk(1), mk(2)]);
  g.st.rows = [mk(1), mk(2), mk(3)];   // arrives last (an older timestamp sorts below)
  g.view.refresh();
  assert.equal(g.marked(), 1);
  g.st.now += 100;
  g.view.refresh();
  assert.equal(g.marked(), 1, 'a refresh in place keeps the mark running');
  g.st.rows = [mk(3), mk(1), mk(2)];   // the sort moves it to the top
  g.view.refresh();
  assert.equal(g.all('feed-row')[0]!.getAttribute('data-new'), null);
  assert.equal(g.marked(), 0, 'a moved node plays no animation again');
});

test('a clear carries its kind for the green mark', () => {
  const g = rig([]);
  g.st.rows = [mk(1, { parsed: line(G, { kind: 'clear' }) })];
  g.view.refresh();
  assert.deepEqual(g.fresh(), ['clear']);
});

test('band: a state change flips data-rev on the same element; the minute line does not', () => {
  const g = rig([]);
  const ch = g.item('band-channels');
  assert.equal(ch.hasAttribute('data-rev'), false, 'the first draw sends no ring');
  g.st.band = { ...g.st.band, channels: { state: 'listening', value: '1 listening', sub: 'Intel South, again' } };
  g.view.refresh();
  assert.equal(g.item('band-channels'), ch);
  assert.equal(ch.hasAttribute('data-rev'), false, 'a sub-text change sends no ring');
  assert.equal(ch.all().find(e => e.hasClass('in-sub'))!.textContent, 'Intel South, again');
  g.st.band = { ...g.st.band, channels: { state: 'deaf', value: 'Not listening', sub: 'x' } };
  g.view.refresh();
  assert.equal(g.item('band-channels'), ch, 'the same element');
  assert.equal(ch.getAttribute('data-state'), 'deaf');
  assert.equal(ch.getAttribute('data-rev'), 'a');
  g.st.band = { ...g.st.band, channels: { state: 'listening', value: '1 listening', sub: 'x' } };
  g.view.refresh();
  assert.equal(ch.getAttribute('data-rev'), 'b', 'the twin keyframes alternate');
  g.st.band = { ...g.st.band, channels: { state: 'listening', value: '2 listening', sub: 'y' } };
  g.view.refresh();
  assert.equal(ch.getAttribute('data-rev'), 'b', 'value and sub changes keep the mark where it was');
});

test('band: a second refresh with no change flips nothing; the item order stays', () => {
  const g = rig([], { references: { state: 'ok', value: '1 character', sub: 'x' } });
  const order = (): string[] => g.r.all().filter(e => e.hasClass('in-band-item')).map(e => e.getAttribute('data-t')!);
  assert.deepEqual(order(), ['band-channels', 'band-references', 'band-map', 'band-clipboard']);
  g.view.refresh(); g.view.refresh();
  assert.equal(g.r.all().filter(e => e.hasAttribute('data-rev')).length, 0);
  g.st.band = { ...g.st.band, references: null };
  g.view.refresh();
  assert.deepEqual(order(), ['band-channels', 'band-map', 'band-clipboard']);
  g.st.band = { ...g.st.band, references: { state: 'ok', value: '1 character', sub: 'x' } };
  g.view.refresh();
  assert.deepEqual(order(), ['band-channels', 'band-references', 'band-map', 'band-clipboard']);
});

test('band: the focused Pick channels button keeps the focus and stays the same node through a state change', () => {
  const g = rig([]);
  const pick = g.item('band-channels-pick');
  pick.focus();
  g.st.band = { ...g.st.band, channels: { state: 'deaf', value: 'Not listening', sub: 'x' } };
  g.view.refresh();
  assert.equal(g.item('band-channels-pick'), pick);
  assert.equal(doc.activeElement, pick);
  pick.fire('click');
  assert.equal(g.picks(), 1);
});

const theme = (extra: Record<string, unknown> = {}): ThemeInfo => ({ id: 'cyno', name: 'Cyno', scheme: 'dark', motion: 'full', ...extra } as unknown as ThemeInfo);
test('motionOf returns null for a missing field and for an unknown value, the value for the three levels', () => {
  assert.equal(motionOf(theme({ motion: undefined })), null);
  assert.equal(motionOf(theme({ motion: 'fast' })), null);
  assert.equal(motionOf(theme({ motion: null })), null);
  for (const l of ['full', 'reduced', 'off']) assert.equal(motionOf(theme({ motion: l })), l);
});

test('applyMotion writes data-motion for a level and removes it for null', () => {
  const root = doc.createElement('div');
  applyMotion(root as unknown as HTMLElement, theme({ motion: 'reduced' }));
  assert.equal(root.getAttribute('data-motion'), 'reduced');
  applyMotion(root as unknown as HTMLElement, theme({ motion: undefined }));
  assert.equal(root.hasAttribute('data-motion'), false);
  applyMotion(null, theme({ motion: 'off' }));
});

test('band: data-rev goes 600 ms after the change, so a re-attached band plays nothing; a fresh change still rings once', () => {
  const g = rig([]);
  const ch = g.item('band-channels');
  g.st.band = { ...g.st.band, channels: { state: 'deaf', value: 'Not listening', sub: 'x' } };
  g.view.refresh();
  assert.equal(ch.getAttribute('data-rev'), 'a');
  g.st.now += 599; g.view.refresh();
  assert.equal(ch.getAttribute('data-rev'), 'a', 'the ring is still playing');
  g.st.now += 1; g.view.refresh();
  assert.equal(ch.hasAttribute('data-rev'), false, 'the ring is over, nothing left to replay on a tab return');
  g.st.band = { ...g.st.band, channels: { state: 'listening', value: '1 listening', sub: 'x' } };
  g.view.refresh();
  assert.equal(ch.getAttribute('data-rev'), 'a', 'a fresh change rings once');
});
