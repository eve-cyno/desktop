import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMarker } from '../src/logic/markers.js';
import { SystemState } from '../src/logic/state.js';
import { parseLine, type ParsedLine, type ShipCount } from '../src/logic/parse.js';
import { bundled, bundledShips, fixtureLines } from './bundled.js';

const u = bundled();
const ships = bundledShips();
const T0 = 1_800_000_000_000;
const state = () => new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => T0 });
const G = u.byName.get('g95f-h')!; const GID = u.ids[G];
const line = (o: Partial<ParsedLine> = {}): ParsedLine => ({ kind: 'report', system: G, confidence: 'exact', candidates: [G], pilots: [], plus: null, ships: [], flags: [], ...o });
const ship = (typeId: number, name: string, count: number): ShipCount => ({ typeId, name, group: 'g', count });

test('a report is a hostile marker with the count', () => {
  const m = toMarker(state().apply(line({ pilots: ['a'], plus: 11, ships: [ship(1, 'Hurricane', 3), ship(2, 'Sabre', 2)], flags: ['nv', 'link'] }), T0)!.entry, u);
  assert.deepEqual(m, { id: `s${GID}`, system: GID, kind: 'hostile', count: 12, label: '+12', text: '3 Hurricane, 2 Sabre', text2: 'nv', tags: ['nv'], at: T0, expiresAt: T0 + 900_000 });
});
test('known ships go to the map as counts per class, nothing else of them', () => {
  const p = parseLine('G95F-H +5 3 hurricane 1 drake sabre', { u, ships, trusted: new Set(), lastSystem: -1 });
  const m = toMarker(state().apply(p, T0)!.entry, u);
  assert.deepEqual(m.ships, [{ class: 'battlecruiser', count: 4 }, { class: 'destroyer', count: 1 }]);
});
test('with no ship of a known class the field stays out', () => {
  assert.equal('ships' in toMarker(state().apply(line({ plus: 3, ships: [ship(1, 'Hurricane', 1)] }), T0)!.entry, u), false);
  assert.equal('ships' in toMarker(state().apply(line({ plus: 3 }), T0)!.entry, u), false);
});
test('a Local list alone is a report marker, so it draws no dots', () => {
  const m = toMarker(state().applyLocal(G, 12, T0).entry, u);
  assert.equal(m.kind, 'report'); assert.equal(m.count, 12); assert.equal(m.label, '12 in local');
});
test('a Local list on a report only adds a note: kind and count stay', () => {
  const s = state();
  s.apply(line({ pilots: ['a'] }), T0);
  const m = toMarker(s.applyLocal(G, 12, T0).entry, u);
  assert.equal(m.kind, 'hostile'); assert.equal(m.count, 1); assert.equal(m.text2, '12 in local');
});
test('a Local list has no ships', () => assert.equal('ships' in toMarker(state().applyLocal(G, 12, T0).entry, u), false));
test('the limits hold with 40 ship types and every flag', () => {
  const many = Array.from({ length: 40 }, (_, i) => ship(i + 1, `Ship Type Number ${i}`, 100 + i));
  const m = toMarker(state().apply(line({ ships: many, flags: ['nv', 'ess', 'gate', 'spike', 'bubble', 'gatecamp', 'docked', 'dscan', 'link'] }), T0)!.entry, u);
  assert.ok((m.text ?? '').length <= 200); assert.ok((m.text2 ?? '').length <= 200); assert.ok((m.label ?? '').length <= 24);
  assert.ok((m.tags ?? []).length <= 8); assert.ok(m.count <= 9999);
  for (const t of m.tags ?? []) assert.ok(t.length >= 1 && t.length <= 24);
});
test('no marker field holds a pilot name, for every fixture line', () => {
  const trusted = new Set([...u.regionNames].filter(([, n]) => n === 'Cloud Ring' || n === 'Fountain').map(([id]) => id));
  const s = state();
  for (const row of fixtureLines()) {
    const lastSystem = row.lastSystem ? u.byName.get(row.lastSystem.toLowerCase())! : -1;
    const c = s.apply(parseLine(row.text, { u, ships, trusted, lastSystem }), T0);
    if (c === null) continue;
    const strings: string[] = [];
    const walk = (v: unknown): void => { if (typeof v === 'string') strings.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
    walk(toMarker(c.entry, u));
    for (const str of strings) assert.ok(!/pilot/i.test(str), `${row.text}: ${str}`);
  }
});
