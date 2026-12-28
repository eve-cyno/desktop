import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePack } from '../src/data/pack.js';
import { findByName } from '../src/data/universe.js';
import { adjacency, JB_MAX_EDGES, parseJumpBridges } from '../src/logic/jumpbridges.js';
import { tinyPack } from './fixtures.js';
import { bundled } from './bundled.js';

const names = ['Aaa', 'Bbb', 'Ccc', 'Ddd', 'New Jita', 'Ghost'];
// drawn = in the largest gate component: Ghost has no gate, so the map does not draw it
const u = decodePack(tinyPack({ systems: names.map((name, i) => ({ id: 100 + i, name })), gates: [[0, 1], [1, 2], [2, 3], [3, 4]] }), 'x');
const ix = (n: string): number => findByName(u, n);
assert.equal(u.drawn[ix('Ghost')], 0);
const A = ix('Aaa'), B = ix('Bbb'), C = ix('Ccc'), D = ix('Ddd');

test('every accepted form gives one edge: A -> B, A->B, extra spaces, A <-> B, any case, a name with a space', () => {
  for (const line of ['Aaa -> Bbb', 'Aaa --> Bbb', 'Aaa-->Bbb', 'Aaa => Bbb', 'Aaa <--> Bbb', '1047005323995 Aaa --> Bbb', '1047005323995\u00a0Aaa --> Bbb', '1047005323995\u2003\u00a0Aaa -> Bbb', '1047005323995\tAaa->Bbb', 'Aaa->Bbb', '   Aaa    ->     Bbb   ', 'Aaa <-> Bbb', 'aaa -> BBB', '\tAaa\t->\tBbb', 'Aaa<->Bbb']) {
    const r = parseJumpBridges(line, u);
    assert.deepEqual(r.edges, [[A, B]], line); assert.deepEqual(r.skipped, [], line);
  }
  assert.deepEqual(parseJumpBridges('New Jita -> Ccc', u).edges, [[ix('New Jita'), C]]);
});
test('A - B is not a bridge line, nor is a line without two ends or with three', () => {
  for (const line of ['Aaa - Bbb', 'Aaa -- Bbb', 'Aaa -> ', '-> Bbb', 'Aaa', 'hello world', 'Aaa -> Bbb -> Ccc', 'Aaa --> Bbb => Ccc', 'Aaa <- Bbb', '1047005323995 Aaa', '1047005323995']) {
    const r = parseJumpBridges(line, u);
    assert.deepEqual(r.edges, [], line); assert.deepEqual(r.skipped.map(s => [s.line, s.reason]), [[1, 'format']], line);
  }
});
test('blank lines and # lines are ignored and still count for line numbers', () => {
  const r = parseJumpBridges('# my network\n\n   \nAaa -> Bbb\n  # indented comment\nCcc -> Nope', u);
  assert.deepEqual(r.edges, [[A, B]]);
  assert.deepEqual(r.skipped, [{ line: 6, text: 'Ccc -> Nope', reason: 'unknown_system' }]);
});
test('a duplicate and a reversed duplicate count once, whatever the arrow', () => {
  const r = parseJumpBridges('Aaa -> Bbb\nAaa -> Bbb\nBbb -> Aaa\nBbb <-> Aaa\nAaa <-> Ccc', u);
  assert.deepEqual(r.edges, [[A, B], [A, C]]); assert.deepEqual(r.skipped, []);
});
test('CRLF, lone CR and LF all end a line', () => {
  const r = parseJumpBridges('Aaa -> Bbb\r\nCcc -> Ddd\rBbb -> Ccc\nAaa -> Zzz\r\n', u);
  assert.deepEqual(r.edges, [[A, B], [C, D], [B, C]]);
  assert.deepEqual(r.skipped, [{ line: 4, text: 'Aaa -> Zzz', reason: 'unknown_system' }]);
});
test('unknown system, same system and a system the map does not draw are skipped with their line and reason', () => {
  const r = parseJumpBridges('Aaa -> Ccc\nBadName -> Jita\nAaa -> Aaa\naaa <-> AAA\nBbb -> Ghost\nGhost -> Ccc', u);
  assert.deepEqual(r.edges, [[A, C]]);
  assert.deepEqual(r.skipped, [
    { line: 2, text: 'BadName -> Jita', reason: 'unknown_system' }, { line: 3, text: 'Aaa -> Aaa', reason: 'same_system' }, { line: 4, text: 'aaa <-> AAA', reason: 'same_system' },
    { line: 5, text: 'Bbb -> Ghost', reason: 'not_drawn' }, { line: 6, text: 'Ghost -> Ccc', reason: 'not_drawn' }]);
});
test('a long skipped line is cut in the report, empty or non-string input is no bridge', () => {
  const r = parseJumpBridges(`Aaa -> ${'x'.repeat(500)}`, u);
  assert.equal(r.skipped[0].text.length <= 80, true);
  for (const bad of ['', '   ', '\n\n', undefined, null, 5, {}]) assert.deepEqual(parseJumpBridges(bad as unknown as string, u), { edges: [], skipped: [] });
});
test('at most 2000 edges: the rest are skipped as too_many', () => {
  const many = decodePack(tinyPack({ systems: Array.from({ length: 2200 }, (_, i) => ({ id: 1000 + i, name: `N${i}` })), gates: Array.from({ length: 2199 }, (_, i) => [i, i + 1] as [number, number]) }), 'x');
  const text = Array.from({ length: 2100 }, (_, i) => `N${i} -> N${i + 1}`).join('\n');
  const r = parseJumpBridges(text, many);
  assert.equal(JB_MAX_EDGES, 2000); assert.equal(r.edges.length, 2000);
  assert.equal(r.skipped.length, 100); assert.ok(r.skipped.every(s => s.reason === 'too_many')); assert.equal(r.skipped[0].line, 2001);
  // a duplicate of an accepted edge after the cap is still just a duplicate
  assert.deepEqual(parseJumpBridges(`${text}\nN1 -> N0`, many).skipped.length, 100);
});
test('adjacency is undirected and holds each end once', () => {
  const adj = adjacency([[A, B], [A, C]]);
  assert.deepEqual([...adj.get(A)!].sort(), [B, C].sort()); assert.deepEqual(adj.get(B), [A]); assert.deepEqual(adj.get(C), [A]); assert.equal(adj.get(D), undefined);
  assert.equal(adjacency([]).size, 0);
});
test('real names with hyphens and digits parse on the bundled universe', () => {
  const real = bundled();
  const r = parseJumpBridges('C-N4OD -> J5A-IX\n97-M96->00GD-D\nJita <-> Perimeter', real);
  assert.equal(r.edges.length, 3); assert.deepEqual(r.skipped, []);
  assert.equal(real.names[r.edges[0][0]], 'C-N4OD'); assert.equal(real.names[r.edges[1][1]], '00GD-D');
});

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRoute } from '../src/logic/route.js';
test('the owner\'s real list (16 lines, both directions listed) is 8 bridges and nothing skipped', () => {
  const sample = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'jb-sample.txt'), 'utf8');
  const real = bundled();
  const r = parseJumpBridges(sample, real);
  assert.deepEqual(r.skipped, []);
  assert.equal(r.edges.length, 8);
  const pairs = r.edges.map(([a, b]) => [real.names[a], real.names[b]].sort().join(' ~ ')).sort();
  assert.equal(new Set(pairs).size, 8);
  assert.ok(pairs.includes('C-N4OD ~ J5A-IX') && pairs.includes('9-VO0Q ~ EI-O0O') && pairs.includes('6VDT-H ~ O-PNSN') && pairs.includes('7X-02R ~ Q-XEB3'));
  assert.equal(parseJumpBridges(sample.replace(/\n/g, '\r\n'), real).edges.length, 8, 'CRLF');
  // a route that uses one of them: C-N4OD to EI-O0O is shorter through the C-N4OD <-> J5A-IX bridge, both ways
  const c = real.byName.get('c-n4od')!, e = real.byName.get('ei-o0o')!, adj = adjacency(r.edges);
  const gate = findRoute(real, c, e, 'fastest', new Set())!, bridged = findRoute(real, c, e, 'fastest', new Set(), adj)!;
  assert.ok(bridged.length < gate.length, `${bridged.length - 1} jumps with the bridge, ${gate.length - 1} by gates`);
  assert.equal(findRoute(real, e, c, 'fastest', new Set(), adj)!.length, bridged.length);
});

test('an adversarial paste parses in linear time: one 65000 character line, many spaces, a digit and no arrow', () => {
  for (const evil of ['1' + ' '.repeat(65000) + 'x', ' '.repeat(65000) + 'x', '1 '.repeat(30000) + 'x', 'a'.repeat(65000), '1' + ' '.repeat(30000) + '-' + ' '.repeat(30000)]) {
    const t0 = performance.now();
    const r = parseJumpBridges(evil, u);
    const ms = performance.now() - t0;
    assert.ok(ms < 200, `${ms.toFixed(0)} ms`);
    assert.deepEqual(r.edges, []); assert.equal(r.skipped.length, 1); assert.equal(r.skipped[0].reason, 'format');
  }
  // many such lines in one paste
  const many = Array.from({ length: 300 }, () => '1' + ' '.repeat(200) + 'x').join('\n');
  const t0 = performance.now(); parseJumpBridges(many, u); assert.ok(performance.now() - t0 < 200);
});
test('a line longer than 200 characters is skipped as format, even if it holds an arrow', () => {
  const long = `Aaa ${' '.repeat(200)} --> Bbb`;
  assert.deepEqual(parseJumpBridges(long, u).skipped.map(s => s.reason), ['format']);
  assert.equal(parseJumpBridges('Aaa --> Bbb', u).edges.length, 1);
});
