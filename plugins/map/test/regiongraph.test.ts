// The Regions graph layout (logic/regiongraph.ts) on the committed pack: the input it reads from the universe and the borders, and the promises of the layout
// (deterministic, every region present, no two pills overlapping, every line between two pills). The look is the human eye's: MPL-regions-graph saves captures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBorders } from '../src/logic/borders.js';
import { CHAR_W, GAP_X, GAP_Y, MIN_H, MIN_W, PILL_H, PILL_PAD, graphInput, layoutGraph, pillWidth, pillsOverlap } from '../src/logic/regiongraph.js';
import type { GraphInput, GraphLayout } from '../src/logic/regiongraph.js';
import { bundled } from './bundled.js';

const u = bundled(), borders = buildBorders(u), input = graphInput(u, borders);
const byName = (name: string): number => [...u.regions.values()].find(r => r.name === name)!.id;
const BOXES: [number, number][] = [[1100, 800], [MIN_W, MIN_H], [1400, 900]];   // a ~1100 x 900 window's stage, the smallest box the page lays out in, a large window

function overlaps(L: GraphLayout): string[] {
  const out: string[] = [];
  for (let i = 0; i < L.pills.length; i++) for (let j = i + 1; j < L.pills.length; j++) if (pillsOverlap(L.pills[i], L.pills[j])) out.push(`${L.pills[i].name} / ${L.pills[j].name}`);
  return out;
}
/** Lines that run under a pill other than their two ends (sampled along the line). */
function linesUnderPills(L: GraphLayout): number {
  const at = new Map(L.pills.map(p => [p.id, p]));
  let n = 0;
  for (const l of L.links) {
    const a = at.get(l.a)!, b = at.get(l.b)!;
    for (const k of L.pills) {
      if (k === a || k === b) continue;
      for (let s = 1; s < 64; s++) {
        const t = s / 64, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
        if (Math.abs(x - k.x) < k.w / 2 && Math.abs(y - k.y) < k.h / 2) { n++; break; }
      }
    }
  }
  return n;
}

test('RG-input: the regions of the Regions list (a drawn system each), and each pair of neighbouring regions once with its gate count', () => {
  const listed = [...u.regions.values()].filter(r => r.systems.some(i => u.drawn[i])).map(r => r.id).sort((a, b) => a - b);
  assert.deepEqual(input.regions.map(r => r.id), listed);
  assert.equal(input.regions.length, 66);
  const ids = new Set(listed), pairs = new Set<string>();
  let gates = 0;
  for (const l of input.links) {
    assert.ok(l.a < l.b && ids.has(l.a) && ids.has(l.b), `${l.a}-${l.b}`);
    assert.ok(Number.isInteger(l.gates) && l.gates >= 1);
    assert.ok(!pairs.has(`${l.a}-${l.b}`), 'one link a pair'); pairs.add(`${l.a}-${l.b}`);
    gates += l.gates;
  }
  assert.equal(gates * 2, borders.all.length, 'every border gate is counted once (borders list each from both ends)');
  for (const g of borders.all) { const a = u.region[g.here], b = g.thereRegion; assert.ok(pairs.has(`${Math.min(a, b)}-${Math.max(a, b)}`)); }
  assert.equal(input.links.length, 162);
});

test('RG-type: a region is the kind of space most of its drawn systems are in', () => {
  const type = (name: string) => input.regions.find(r => r.id === byName(name))!.type;
  assert.equal(type('The Forge'), 'high'); assert.equal(type('Domain'), 'high');
  assert.equal(type('Aridia'), 'low'); assert.equal(type('Black Rise'), 'low');
  assert.equal(type('Fountain'), 'null'); assert.equal(type('Delve'), 'null'); assert.equal(type('Yasna Zakh'), 'null');
  assert.equal(type('Genesis'), 'low', '51 high-sec and 52 low-sec systems');
  for (const r of input.regions) assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y), r.name);
});

test('RG-deterministic: the same input gives the same layout, whatever order the regions and links come in', () => {
  const a = layoutGraph(input, { width: 1100, height: 800 }), b = layoutGraph(input, { width: 1100, height: 800 });
  assert.deepEqual(a, b);
  const shuffled: GraphInput = { regions: [...input.regions].reverse(), links: [...input.links].reverse().map(l => ({ a: l.b, b: l.a, gates: l.gates })) };
  assert.deepEqual(layoutGraph(shuffled, { width: 1100, height: 800 }), a);
});

test('RG-all-present-no-overlap: every region is one pill inside the box, no two pills overlap (gaps kept), every line joins two pills', () => {
  for (const [w, h] of BOXES) {
    const L = layoutGraph(input, { width: w, height: h });
    assert.equal(L.pills.length, input.regions.length, `${w} x ${h}`);
    assert.deepEqual(new Set(L.pills.map(p => p.id)), new Set(input.regions.map(r => r.id)));
    assert.deepEqual(overlaps(L), [], `${w} x ${h}`);
    for (const p of L.pills) {
      assert.ok(p.x - p.w / 2 >= 0 && p.x + p.w / 2 <= w && p.y - p.h / 2 >= 0 && p.y + p.h / 2 <= h, `${p.name} inside ${w} x ${h}`);
      assert.equal(p.h, PILL_H); assert.equal(p.w, pillWidth(p.name));
    }
    const ids = new Set(L.pills.map(p => p.id));
    assert.equal(L.links.length, input.links.length);
    for (const l of L.links) assert.ok(ids.has(l.a) && ids.has(l.b) && l.a !== l.b);
  }
});

test('RG-geography: the pills keep the map\'s rough lay of the land (north up, west left)', () => {
  const L = layoutGraph(input, { width: 1100, height: 800 }), p = (n: string) => L.pills.find(x => x.id === byName(n))!;
  assert.ok(p('Fountain').x < p('The Forge').x && p('The Forge').x < p('The Spire').x, 'Fountain west of The Forge, The Spire east');
  assert.ok(p('Tenal').y < p('The Forge').y && p('The Forge').y < p('Catch').y && p('Catch').y < p('Paragon Soul').y, 'Tenal north, Paragon Soul south');
  assert.ok(p('Delve').x < p('Detorid').x && p('Delve').y > p('Deklein').y);
});

test('RG-lines-off-pills: few lines run under a pill that is not one of their ends', () => {
  // Measured 5 of 161 at 1100 x 800 (2026-11-02); the bound leaves room for a tuning change, not for the layout giving up on it.
  const n = linesUnderPills(layoutGraph(input, { width: 1100, height: 800 }));
  assert.ok(n <= 10, `${n} lines run under a pill`);
});

test('RG-isolated: a region with no neighbour keeps its pill, inside the box, clear of the others', () => {
  const lonely: GraphInput = { regions: [...input.regions, { id: 10000070, name: 'Pochven', type: 'null', x: 16000, y: 4700 }, { id: 10000004, name: 'UUA-F4', type: 'null', x: 60000, y: 60000 }], links: input.links };
  const L = layoutGraph(lonely, { width: 1100, height: 800 });
  for (const id of [10000070, 10000004]) {
    const p = L.pills.find(x => x.id === id);
    assert.ok(p, `${id} is placed`);
    assert.ok(p.x - p.w / 2 >= 0 && p.x + p.w / 2 <= 1100 && p.y - p.h / 2 >= 0 && p.y + p.h / 2 <= 800);
    assert.ok(!L.links.some(l => l.a === id || l.b === id));
  }
  assert.equal(L.pills.length, 68);
  assert.deepEqual(overlaps(L), []);
});

test('RG-edges-to-nowhere-dropped, sizes and the small cases', () => {
  const two: GraphInput = { regions: [{ id: 1, name: 'A', type: 'high', x: 0, y: 0 }, { id: 2, name: 'B', type: 'low', x: 0, y: 0 }], links: [{ a: 1, b: 2, gates: 2 }, { a: 2, b: 9, gates: 1 }, { a: 1, b: 1, gates: 1 }] };
  const L = layoutGraph(two, { width: 300, height: 200 });
  assert.deepEqual(L.links, [{ a: 1, b: 2, gates: 2 }], 'a link to a region not in the graph, or to itself, is dropped');
  assert.deepEqual(overlaps(L), [], 'two regions at one place are pushed apart');
  assert.deepEqual(layoutGraph({ regions: [], links: [] }, { width: 300, height: 200 }).pills, []);
  const one = layoutGraph({ regions: [{ id: 1, name: 'Solo', type: 'null', x: 5, y: 5 }], links: [] }, { width: 300, height: 200 }).pills[0];
  assert.deepEqual([one.x, one.y], [150, 100], 'a lone region sits in the middle');
  assert.equal(pillWidth('Fountain'), Math.ceil(8 * CHAR_W + 2 * PILL_PAD));
  assert.equal(pillWidth('Fountain', () => 50), 50 + 2 * PILL_PAD, 'the page\'s measure wins');
  assert.equal(pillWidth('Fountain', () => NaN), Math.ceil(8 * CHAR_W + 2 * PILL_PAD), 'a broken measure falls back to the estimate');
  assert.ok(GAP_X > 0 && GAP_Y > 0);
});

test('RG-time: a layout of the pack takes under 250 ms (a resize at rest redoes it once)', () => {
  const t0 = performance.now();
  for (let i = 0; i < 3; i++) layoutGraph(input, { width: 1100 + i, height: 800 });
  const ms = (performance.now() - t0) / 3;
  assert.ok(ms < 250, `${ms.toFixed(1)} ms a layout`);
});
