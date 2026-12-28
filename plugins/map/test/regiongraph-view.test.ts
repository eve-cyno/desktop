// The Regions graph and its List | Graph switch (pages/regiongraph-view.ts) against a minimal fake DOM (no jsdom in the tree): the pills as keyboard buttons with their
// names and kinds, a click / Enter / Space opening the region, names as text only, the lines, the fit to the box and the switch's radio group. The pixels and the
// real page are MPL-regions-graph (host/src/testmode-mapplugin.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBorders } from '../src/logic/borders.js';
import { MIN_H, MIN_W, graphInput } from '../src/logic/regiongraph.js';
import type { GraphInput } from '../src/logic/regiongraph.js';
import { TYPE_WORD, lineWidth, mountRegionGraph, mountRegionsSwitch } from '../src/pages/regiongraph-view.js';
import { bundled } from './bundled.js';

import { El, doc } from './fakedom.js';
// A ResizeObserver the test drives: the graph lays out again after the box has rested.
const observers: (() => void)[] = [];
(globalThis as any).ResizeObserver = class { constructor(cb: () => void) { observers.push(cb); } observe(): void { /* the test calls the callback */ } disconnect(): void { /* nothing */ } };

const u = bundled(), input = graphInput(u, buildBorders(u));
function mk(w = 1100, h = 800, data: GraphInput = input) {
  const host = new El('div', doc); host.clientWidth = w; host.clientHeight = h;
  const opened: number[] = [];
  const g = mountRegionGraph(host as unknown as HTMLElement, id => opened.push(id));
  g.setInput(data);
  const svg = host.kids[0];
  const pills = (): El[] => svg.all().filter(e => e.getAttribute('data-t') === 'region-node');
  const lines = (): El[] => svg.all().filter(e => e.tag === 'line');
  return { host, g, svg, opened, pills, lines };
}
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

test('RGV-pills: one keyboard button a region, labelled with its name and kind, in name order, the name as text', () => {
  const t = mk(); t.g.show();
  const pills = t.pills();
  assert.equal(pills.length, input.regions.length);
  assert.equal(pills.length, 66, 'as many pills as the Regions list has rows');
  const names = pills.map(p => p.kids.find(k => k.tag === 'text')!.textContent);
  assert.deepEqual(names, input.regions.map(r => r.name).sort((a, b) => a.localeCompare(b)), 'Tab order is name order');
  for (const p of pills) {
    const r = input.regions.find(x => String(x.id) === p.getAttribute('data-region'))!;
    assert.equal(p.getAttribute('role'), 'button'); assert.equal(p.getAttribute('tabindex'), '0');
    assert.equal(p.getAttribute('aria-label'), `${r.name}, ${TYPE_WORD[r.type]} region`);
    assert.equal(p.getAttribute('data-type'), r.type);
    assert.match(p.getAttribute('transform') ?? '', /^translate\([\d.]+ [\d.]+\)$/);
    const [ring, pill] = p.kids;
    assert.equal(ring.getAttribute('class'), 'map-rg-ring'); assert.equal(pill.getAttribute('class'), 'map-rg-pill');
    assert.ok(Number(ring.getAttribute('width')) > Number(pill.getAttribute('width')), 'the focus ring stands outside the pill');
  }
  assert.equal(t.svg.getAttribute('role'), 'group'); assert.equal(t.svg.getAttribute('aria-label'), 'Regions graph');
  assert.equal(t.svg.kids[0].getAttribute('aria-hidden'), 'true', 'the lines are not read out');
  assert.equal(TYPE_WORD.null, 'null-sec');
});

test('RGV-open: a click, Enter or Space opens the region; other keys do not', () => {
  const t = mk(); t.g.show();
  const forge = t.pills().find(p => p.getAttribute('aria-label')!.startsWith('The Forge,'))!, id = Number(forge.getAttribute('data-region'));
  forge.fire('click'); assert.deepEqual(t.opened, [id]);
  const enter = forge.fire('keydown', { key: 'Enter' }), space = forge.fire('keydown', { key: ' ' });
  assert.deepEqual(t.opened, [id, id, id]); assert.ok(enter.defaultPrevented && space.defaultPrevented, 'Space does not scroll the page');
  const other = forge.fire('keydown', { key: 'a' }); forge.fire('keydown', { key: 'Tab' });
  assert.deepEqual(t.opened, [id, id, id]); assert.equal(other.defaultPrevented, false);
});

test('RGV-text-only: a hostile name is shown as text and labelled as text (innerHTML would throw)', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const t = mk(1100, 800, { regions: [{ id: 1, name: evil, type: 'null', x: 0, y: 0 }, { id: 2, name: 'B', type: 'high', x: 10, y: 0 }], links: [{ a: 1, b: 2, gates: 1 }] });
  t.g.show();
  const p = t.pills().find(x => x.getAttribute('data-region') === '1')!;
  assert.equal(p.kids.find(k => k.tag === 'text')!.textContent, evil);
  assert.equal(p.getAttribute('aria-label'), `${evil}, null-sec region`);
});

test('RGV-lines: a link is two halves meeting in the middle, each in the colour of the region it leaves, as wide as its gates', () => {
  const t = mk(); t.g.show();
  const lines = t.lines(), type = new Map(input.regions.map(r => [r.id, r.type]));
  assert.equal(lines.length, input.links.length * 2);
  const pos = new Map(t.pills().map(p => { const m = /translate\(([\d.]+) ([\d.]+)\)/.exec(p.getAttribute('transform')!)!; return [Number(p.getAttribute('data-region')), [Number(m[1]), Number(m[2])]]; }));
  for (let k = 0; k < input.links.length; k++) {
    const l = input.links[k], [h1, h2] = [lines[2 * k], lines[2 * k + 1]];
    assert.equal(h1.getAttribute('data-type'), type.get(l.a)); assert.equal(h2.getAttribute('data-type'), type.get(l.b));
    assert.equal(h1.getAttribute('stroke-width'), String(lineWidth(l.gates)));
    const [ax, ay] = pos.get(l.a)!, [bx, by] = pos.get(l.b)!;
    assert.deepEqual([Number(h1.getAttribute('x1')), Number(h1.getAttribute('y1'))], [ax, ay]);
    assert.deepEqual([Number(h2.getAttribute('x1')), Number(h2.getAttribute('y1'))], [bx, by]);
    assert.equal(h1.getAttribute('x2'), h2.getAttribute('x2')); assert.equal(h1.getAttribute('y2'), h2.getAttribute('y2'));
  }
  assert.equal(lineWidth(1), 1); assert.equal(lineWidth(4), 2); assert.equal(lineWidth(64), 2.5);
});

test('RGV-highlight: the pill under the mouse, else the focused one, brings its lines forward; leave and blur put them back', () => {
  const t = mk(); t.g.show();
  const [p, q] = t.pills(), id = Number(p.getAttribute('data-region')), qid = Number(q.getAttribute('data-region'));
  p.fire('focus');
  assert.equal(t.svg.getAttribute('data-hl'), String(id));
  const on = t.lines().filter(l => l.getAttribute('data-on') === '1').length, mine = input.links.filter(l => l.a === id || l.b === id).length * 2;
  assert.ok(mine > 0); assert.equal(on, mine);
  q.fire('pointerenter'); assert.equal(t.svg.getAttribute('data-hl'), String(qid), 'the mouse wins over the focus');
  q.fire('pointerleave'); assert.equal(t.svg.getAttribute('data-hl'), String(id), 'and the focus comes back');
  p.fire('blur'); assert.equal(t.svg.getAttribute('data-hl'), null);
  p.fire('pointerenter'); assert.equal(t.svg.getAttribute('data-hl'), String(id)); p.fire('pointerleave'); assert.equal(t.svg.getAttribute('data-hl'), null);
  p.fire('pointerenter'); t.g.hide(); assert.equal(t.svg.getAttribute('data-hl'), null, 'a hidden graph holds no highlight');
});

test('RGV-fit: laid out only when shown in a box with a size; a small box shows the smallest layout scaled down; a resize lays out again once it rests', async () => {
  const t = mk(0, 0);
  t.g.show();
  assert.equal(t.svg.getAttribute('viewBox'), null, 'no size, no layout');
  t.host.clientWidth = 1100; t.host.clientHeight = 800; t.g.hide(); t.g.show();
  assert.equal(t.svg.getAttribute('viewBox'), '0 0 1100 800'); assert.equal(t.host.getAttribute('data-fit'), '1100 800 1');
  t.host.clientWidth = 600; t.host.clientHeight = 400;
  for (const cb of observers) cb();
  assert.equal(t.svg.getAttribute('viewBox'), '0 0 1100 800', 'not before the box rests');
  await sleep(150);
  assert.equal(t.svg.getAttribute('viewBox'), `0 0 ${MIN_W} ${MIN_H}`);
  assert.equal(t.host.getAttribute('data-fit'), `${MIN_W} ${MIN_H} ${+Math.min(600 / MIN_W, 400 / MIN_H).toFixed(3)}`);
  t.g.hide(); t.host.clientWidth = 1300; t.host.clientHeight = 900;
  for (const cb of observers) cb();
  await sleep(150);
  assert.equal(t.svg.getAttribute('viewBox'), `0 0 ${MIN_W} ${MIN_H}`, 'a hidden graph is not laid out');
  t.g.show(); assert.equal(t.svg.getAttribute('viewBox'), '0 0 1300 900', 'but is when it shows');
  t.g.dispose(); assert.equal(t.host.kids.length, 0);
});

test('RGV-selected and new data: the Region tab\'s region is marked; a new universe rebuilds the pills; none empties the graph', () => {
  const t = mk(); t.g.show();
  const forge = input.regions.find(r => r.name === 'The Forge')!.id;
  t.g.setSelected(forge);
  assert.deepEqual(t.pills().filter(p => p.getAttribute('data-sel') === '1').map(p => Number(p.getAttribute('data-region'))), [forge]);
  t.g.setInput(input);
  assert.deepEqual(t.pills().filter(p => p.getAttribute('data-sel') === '1').map(p => Number(p.getAttribute('data-region'))), [forge], 'the mark survives a rebuild');
  assert.equal(t.pills().length, 66); assert.ok(t.pills().every(p => p.getAttribute('transform')), 'a rebuild while shown is laid out at once');
  t.g.setInput(null);
  assert.equal(t.pills().length, 0); assert.equal(t.lines().length, 0);
});

function bar() {
  const b = new El('div', doc), seg = new El('div', doc), list = new El('button', doc), graph = new El('button', doc);
  list.setAttribute('data-mode', 'list'); graph.setAttribute('data-mode', 'graph'); seg.append(list, graph); b.append(seg);
  return { b, list, graph };
}
test('RGV-switch: List | Graph is a radio group; a click or an arrow key picks, set() only shows', () => {
  const x = bar(), picks: string[] = [];
  const sw = mountRegionsSwitch(x.b as unknown as HTMLElement, 'list', m => picks.push(m));
  assert.deepEqual([x.list.getAttribute('aria-checked'), x.graph.getAttribute('aria-checked'), x.b.getAttribute('data-shown')], ['true', 'false', 'list']);
  x.graph.fire('click');
  assert.deepEqual(picks, ['graph']); assert.deepEqual([x.list.getAttribute('aria-checked'), x.graph.getAttribute('aria-checked'), x.b.getAttribute('data-shown')], ['false', 'true', 'graph']);
  const e = x.b.fire('keydown', { key: 'ArrowLeft' });
  assert.deepEqual(picks, ['graph', 'list']); assert.ok(e.defaultPrevented); assert.equal(doc.activeElement, x.list, 'the focus follows the pick');
  x.b.fire('keydown', { key: 'ArrowDown' }); assert.equal(doc.activeElement, x.graph); assert.deepEqual(picks, ['graph', 'list', 'graph']);
  x.b.fire('keydown', { key: 'Enter' }); assert.equal(picks.length, 3, 'Enter is the button\'s own click');
  sw.set('list');
  assert.equal(picks.length, 3, 'set() calls nothing'); assert.equal(x.list.getAttribute('aria-checked'), 'true'); assert.equal(x.b.getAttribute('data-shown'), 'list');
  const y = bar(); mountRegionsSwitch(y.b as unknown as HTMLElement, 'graph', () => undefined);
  assert.equal(y.graph.getAttribute('aria-checked'), 'true', 'a saved graph choice shows from the start');
});

test('RGV-who: the characters of a region stand in a box over the right end of its pill; null removes them; the pills stay the only buttons of the nodes', () => {
  const t = mk(); t.g.show();
  const forge = input.regions.find(r => r.name === 'The Forge')!;
  t.g.setWho(id => (id === forge.id ? (doc.createElement('div') as unknown as HTMLElement) : null));
  const boxes = t.svg.all().filter(e => e.tag === 'foreignObject');
  assert.equal(boxes.length, 1, 'one box, for the one region that has characters');
  assert.ok(Number(boxes[0].getAttribute('width')) > 0 && boxes[0].kids.length === 1);
  assert.ok(t.pills().every(p => p.all().every(k => k.tag !== 'foreignObject')), 'not inside a pill (no button in a button)');
  t.g.setWho(null);
  assert.equal(t.svg.all().filter(e => e.tag === 'foreignObject').length, 0);
  t.g.setWho(() => (doc.createElement('div') as unknown as HTMLElement));
  assert.equal(t.svg.all().filter(e => e.tag === 'foreignObject').length, 66, 'a layout draws them again');
  t.g.dispose();
});
