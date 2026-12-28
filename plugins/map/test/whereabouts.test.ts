import { test } from 'node:test';
import assert from 'node:assert/strict';
import { charactersByRegion, charactersBySystem } from '../src/logic/whereabouts.js';
import type { CharRow } from '../src/app/characters.js';
import { bundled } from './bundled.js';

const u = bundled();
const JITA = u.byId.get(30000142) as number, AMARR = u.byId.get(30002187) as number;
let undrawn = -1; for (let i = 0; i < u.count; i++) if (!u.drawn[i]) { undrawn = i; break; }
const row = (id: number, name: string, o: Partial<CharRow> = {}): CharRow =>
  ({ id, name, online: true, location: { kind: 'at', systemId: u.ids[JITA] }, systemIdx: JITA, drawn: true, ...o });

test('WH-top-three-plus-n: 5 characters in one region show 3 and count 2 more', () => {
  const rows = ['E', 'D', 'C', 'B', 'A'].map((n, i) => row(i + 1, n));
  const m = charactersByRegion(rows, u, null).get(u.region[JITA]);
  assert.equal(m?.shown.length, 3);
  assert.equal(m?.more, 2);
  assert.deepEqual(m?.shown.map(r => r.name), ['A', 'B', 'C']);
});

test('WH-offline-after-online: an offline row never ranks above an online one and keeps its system', () => {
  const rows = [row(1, 'A', { online: false }), row(2, 'B'), row(3, 'C'), row(4, 'D'), row(5, 'E')];
  const m = charactersByRegion(rows, u, null).get(u.region[JITA])!;
  assert.deepEqual(m.shown.map(r => r.name), ['B', 'C', 'D']);
  assert.equal(m.more, 2);
  const off = charactersBySystem(rows, null).get(JITA)!.find(r => r.id === 1)!;
  assert.equal(off.online, false);
  assert.equal(off.systemIdx, JITA);
});

test('WH-followed-first: the followed character leads however it sorts by name', () => {
  const rows = [row(1, 'A'), row(2, 'Z', { online: false })];
  assert.deepEqual(charactersByRegion(rows, u, 2).get(u.region[JITA])!.shown.map(r => r.id), [2, 1]);
  assert.deepEqual(charactersBySystem(rows, 2).get(JITA)!.map(r => r.id), [2, 1]);
});

test('WH-no-scope-no-thumbnail: a reauth row is in no region and no system bucket', () => {
  const rows = [row(1, 'A', { location: { kind: 'reauth' } }), row(2, 'B')];
  assert.deepEqual(charactersByRegion(rows, u, null).get(u.region[JITA])!.shown.map(r => r.id), [2]);
  assert.deepEqual(charactersBySystem(rows, null).get(JITA)!.map(r => r.id), [2]);
});

test('WH-undrawn-in-no-bucket: an undrawn or unknown system gets no thumbnail', () => {
  const rows = [row(1, 'A', { systemIdx: undrawn, drawn: false }), row(2, 'B', { systemIdx: null, drawn: false }), row(3, 'C', { systemIdx: AMARR })];
  assert.equal(charactersByRegion(rows, u, null).size, 1);
  assert.deepEqual([...charactersBySystem(rows, null).keys()], [AMARR]);
});
