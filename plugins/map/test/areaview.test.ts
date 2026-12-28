// The new area markup of the layer panel (pages/layers-view.ts `buildLegend`) and of the hover card (pages/card-view.ts) against the markup of
// design/board-map-areas-2026-11-14b.html: classes, data-t hooks, data-scale / data-step, role and aria-label; consumer text is text, never markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildLegend, shadedLabel } from '../src/pages/layers-view.js';
import { renderCard } from '../src/pages/card-view.js';
import type { Card } from '../src/logic/card.js';
import type { StoredAreas } from '../src/logic/layers.js';
import { decodePack } from '../src/data/pack.js';
import { tinyPack } from './fixtures.js';
import { El, doc } from './fakedom.js';

(globalThis as any).document = doc;
const board = readFileSync(new URL('../../design/board-map-areas-2026-11-14b.html', import.meta.url), 'utf8');
const A = 30000001, B = 30000002;
const u = decodePack(tinyPack({ systems: [{ id: A, name: 'A' }, { id: B, name: 'B' }], gates: [[0, 1]] }), 'x');
const areas = (over: Partial<StoredAreas> = {}): StoredAreas => ({ owner: 'a.b.c', layerId: 'x', legend: 'Roam targets', scale: 'heat', ignored: 0, min: 12.4, max: 148.4,
  items: [{ id: 'a', scope: 'system', ids: [A, B], value: 20 }], ...over });
const all = (e: El): El[] => [e, ...e.all()];
const byT = (e: El, t: string): El[] => all(e).filter(k => k.attrs.get('data-t') === t);

test('the legend is the board\'s markup: box, name, five swatches, the ends', () => {
  // the board's legend of the heat sub-layer, as a shape: class and data-t of every element, in order
  const m = /<div class="map-legend" data-t="layer-legend">.*?<\/div>/.exec(board)![0];
  const want = [...m.matchAll(/<(\w+)([^>]*)>/g)].map(x => `${x[1]}${/class="([^"]*)"/.exec(x[2]) ? '.' + /class="([^"]*)"/.exec(x[2])![1] : ''}${/data-t="([^"]*)"/.exec(x[2]) ? '#' + /data-t="([^"]*)"/.exec(x[2])![1] : ''}`);
  const box = buildLegend(areas(), u) as unknown as El;
  const got = all(box).map(k => `${k.tag}${k.className ? '.' + k.className : ''}${k.attrs.get('data-t') ? '#' + k.attrs.get('data-t') : ''}`);
  assert.deepEqual(got, want);
  const scale = byT(box, 'legend-scale')[0];
  assert.equal(scale.getAttribute('role'), 'img'); assert.equal(scale.getAttribute('data-scale'), 'heat');
  assert.equal(scale.getAttribute('aria-label'), 'Heat scale from 12.4 to 148.4');
  assert.deepEqual(scale.kids.map(k => [k.getAttribute('data-scale'), k.getAttribute('data-step')]), [1, 2, 3, 4, 5].map(n => ['heat', String(n)]));
  assert.deepEqual([byT(box, 'legend-min')[0].textContent, byT(box, 'legend-max')[0].textContent], ['12.4', '148.4']);
  assert.equal(byT(box, 'legend-mid').length, 0, 'only a diverging legend has the midpoint');
  assert.equal(byT(box, 'legend-name')[0].textContent, 'Roam targets');
});

test('a diverging legend has the signed ends, the 0 in the middle and the midpoint in the label', () => {
  const box = buildLegend(areas({ scale: 'diverging', min: -100, max: 100 }), u) as unknown as El;
  assert.deepEqual(['legend-min', 'legend-mid', 'legend-max'].map(t => byT(box, t)[0].textContent), ['-100', '0', '+100']);
  assert.equal(byT(box, 'legend-scale')[0].getAttribute('aria-label'), 'Diverging scale from -100 to +100, midpoint 0');
  assert.ok(board.includes('aria-label="Diverging scale from -100 to +100, midpoint 0"'));
  assert.ok(byT(box, 'legend-scale')[0].kids.every(k => k.getAttribute('data-scale') === 'diverging'));
});

test('the shaded count counts known drawn systems only, and says nothing before the universe loads', () => {
  const a = areas({ items: [{ id: 'a', scope: 'system', ids: [A, 99999999, A], value: 1 }] });
  assert.equal(shadedLabel(u, a), '1 system shaded');
  assert.equal(shadedLabel(u, areas()), '2 systems shaded');
  assert.equal(shadedLabel(null, a), null, 'no count, and no "shaded" claim, before the universe is there');
});

test('consumer text in a legend is text: markup and control characters never become elements', () => {
  const evil = '<b>bold</b>\u0007<img src=x onerror=1>';
  const box = buildLegend(areas({ legend: evil }), u) as unknown as El;
  assert.equal(byT(box, 'legend-name')[0].textContent, evil);
  assert.ok(all(box).every(k => ['div', 'span', 'i'].includes(k.tag)), 'no b or img element was made');
});

const card = (over: Partial<Card> = {}): Card => ({ name: 'Jita', security: '0.9', band: 'high', region: 'The Forge', markers: [], more: 0, areas: [], ...over });
const render = (c: Card): El => { const el = new El('div', doc); renderCard(el as unknown as HTMLElement, c); return el; };

test('a card area row is the board\'s markup, above the marker rows; an area alone is no "No markers"', () => {
  const row = /<li class="map-card-row" data-t="card-area">.*?<\/li>/.exec(board)![0];
  assert.match(row, /<i class="map-sw" data-scale="[^"]*" data-step="[^"]*"><\/i><div><b>[^<]*<\/b><span class="map-age">[^<]*<\/span><p>[^<]*<\/p><\/div>/);
  const c = render(card({ areas: [{ scale: 'cool', step: 4, legend: 'Traffic', value: '300', text: 'Hub: busy' }],
    markers: [{ kind: 'report', age: '0:10', tags: [] }] }));
  const rows = c.all().filter(k => k.tag === 'li');
  assert.equal(rows[0].getAttribute('data-t'), 'card-area'); assert.equal(rows[0].className, 'map-card-row');
  assert.deepEqual(rows[0].kids.map(k => k.tag), ['i', 'div']);
  assert.equal(rows[0].kids[0].className, 'map-sw');
  assert.deepEqual([rows[0].kids[0].getAttribute('data-scale'), rows[0].kids[0].getAttribute('data-step')], ['cool', '4']);
  assert.deepEqual(rows[0].kids[1].kids.map(k => [k.tag, k.className, k.textContent]), [['b', '', 'Traffic'], ['span', 'map-age', '300'], ['p', '', 'Hub: busy']]);
  assert.equal(rows[1].getAttribute('data-t'), null, 'the marker rows follow the area rows');
  const alone = render(card({ areas: [{ scale: 'heat', step: 1, legend: 'L', value: '1' }] }));
  assert.equal(alone.all().filter(k => k.hasClass('map-card-none')).length, 0, 'an area row alone is not "No markers"');
  assert.equal(alone.all().filter(k => k.tag === 'p').length, 0, 'no text, no line');
  const none = render(card());
  assert.equal(none.all().filter(k => k.hasClass('map-card-none'))[0].textContent, 'No markers');
});

test('a card area row sets the legend and the text as text', () => {
  const evil = '<b>x</b>\u0001';
  const c = render(card({ areas: [{ scale: 'diverging', step: 3, legend: evil, value: '+1', text: `<i>${evil}</i>` }] }));
  const body = c.all().find(k => k.attrs.get('data-t') === 'card-area')!.kids[1];
  assert.equal(body.kids[0].textContent, evil); assert.equal(body.kids[2].textContent, `<i>${evil}</i>`);
  assert.deepEqual(body.all().map(k => k.tag), ['b', 'span', 'p'], 'nothing inside became an element');
});
