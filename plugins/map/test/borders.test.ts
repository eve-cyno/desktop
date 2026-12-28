import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBorders, borderStats } from '../src/logic/borders.js';
import { neighbours } from '../src/data/universe.js';
import { bundled } from './bundled.js';

const u = bundled();
const regionId = (name: string): number => { for (const r of u.regions.values()) if (r.name === name) return r.id; throw new Error(name); };
const key = (a: number, b: number): string => `${a}>${b}`;

test('BORDER-fountain-matches-bruteforce', () => {
  const b = buildBorders(u), f = regionId('Fountain');
  const want = new Set<string>();
  for (let a = 0; a < u.count; a++) for (const n of neighbours(u, a)) if (u.drawn[a] && u.drawn[n] && u.region[a] === f && u.region[n] !== f) want.add(key(a, n));
  const got = b.of(f);
  assert.ok(got.length > 0);
  assert.deepEqual(new Set(got.map((g) => key(g.here, g.there))), want);
  for (const g of got) { assert.notEqual(g.thereRegion, f); assert.equal(g.thereRegion, u.region[g.there]); }
});

test('BORDER-constellation-not-a-link', () => {
  const b = buildBorders(u);
  for (const g of b.all) assert.notEqual(u.region[g.here], u.region[g.there]);
  let seen = false;
  for (let a = 0; a < u.count && !seen; a++) for (const n of neighbours(u, a)) if (u.drawn[a] && u.drawn[n] && u.region[a] === u.region[n] && u.constellation[a] !== u.constellation[n]) { seen = true; assert.ok(!b.all.some((g) => g.here === a && g.there === n)); break; }
  assert.ok(seen, 'the pack has a gate between two constellations of one region');
});

test('BORDER-undrawn-excluded', () => {
  for (const g of buildBorders(u).all) { assert.equal(u.drawn[g.here], 1); assert.equal(u.drawn[g.there], 1); }
});

test('BORDER-wormhole-empty', () => {
  const b = buildBorders(u);
  assert.deepEqual([...b.of(-1)], []);
  for (const r of u.regions.values()) if (!r.drawn) assert.deepEqual([...b.of(r.id)], []);
});

test('BORDER-symmetric', () => {
  const b = buildBorders(u);
  const set = new Set(b.all.map((g) => key(g.here, g.there)));
  for (const g of b.all) assert.ok(set.has(key(g.there, g.here)), `${u.names[g.here]} -> ${u.names[g.there]}`);
});

test('BORDER-once', () => {
  const before = borderStats.builds, b = buildBorders(u);
  assert.equal(borderStats.builds, before + 1);
  for (let i = 0; i < 50; i++) for (const r of u.regions.values()) b.of(r.id);
  assert.equal(borderStats.builds, before + 1);
});
