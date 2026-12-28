import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBorders } from '../src/logic/borders.js';
import { borderMarks, linkGroups, nearestBorder } from '../src/logic/linkrows.js';
import { bundled } from './bundled.js';

const u = bundled(), b = buildBorders(u);
const regionId = (name: string): number => { for (const r of u.regions.values()) if (r.name === name) return r.id; throw new Error(name); };
const fountain = regionId('Fountain');

test('LINK-fountain-groups', () => {
  const g = linkGroups(u, b, fountain);
  assert.equal(g.reduce((s, x) => s + x.count, 0), b.of(fountain).length);
  for (const x of g) { assert.ok(x.secMin <= x.secMax); assert.equal(x.gates.length, x.count); }
  assert.deepEqual(g.map(x => x.name), [...g.map(x => x.name)].sort((p, q) => p.localeCompare(q)));
});

test('LINK-gate-text', () => {
  const x = linkGroups(u, b, fountain)[0].gates[0];
  assert.equal(x.text, `${u.names[x.here]} to ${u.names[x.there]}`);
});

test('LINK-empty', () => { assert.deepEqual(linkGroups(u, b, -1), []); });

test('LINK-nearest-deterministic', () => {
  for (const g of linkGroups(u, b, fountain)) {
    const a = nearestBorder(u, g, fountain);
    assert.equal(nearestBorder(u, g, fountain), a);
    assert.ok(g.gates.some(x => x.there === a));
  }
});

test('LINK-name-as-text-only', () => {
  const g = linkGroups(u, b, fountain)[0];
  assert.equal(g.name, u.regions.get(g.regionId)!.name);
  assert.equal(g.gates[0].text.split(' to ')[0], u.names[g.gates[0].here]);
});

test('LINK-marks-per-region-cluster', () => {
  let split = 0;
  for (const r of u.regions.values()) {
    const { marks } = borderMarks(u, b, r.id, 1000);
    const by = new Map<number, number>(), per = new Map<number, number>();
    for (const m of marks) { by.set(m.regionId, (by.get(m.regionId) ?? 0) + m.count); per.set(m.regionId, (per.get(m.regionId) ?? 0) + 1); }
    for (const [rid, n] of by) assert.equal(n, b.of(r.id).filter(g => g.thereRegion === rid).length);
    for (const n of per.values()) if (n > 1) split++;
  }
  assert.ok(split > 0, 'some neighbour region has two distant border clusters');
});

test('LINK-marks-overflow', () => {
  const full = borderMarks(u, b, fountain, 1000);
  const regions = new Set(full.marks.map(m => m.regionId)).size;
  assert.ok(regions >= 3);
  const cut = borderMarks(u, b, fountain, 2);
  assert.equal(cut.marks.length, 2);
  assert.equal(cut.overflowRegions, regions - new Set(cut.marks.map(m => m.regionId)).size);
  assert.deepEqual(borderMarks(u, b, -1, 5), { marks: [], overflowRegions: 0 });
});
