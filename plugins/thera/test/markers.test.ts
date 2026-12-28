// The exit markers: mapping, the 30 minute cap, unique ids, the Map's bounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConnection } from '../src/logic/connections.js';
import { buildMarkers, MAX_MARKERS, MAX_LIFE_MS } from '../src/logic/markers.js';
import { raw, ROWS, T0 } from './fixtures.js';

const H = 3_600_000;
const conns = (rows: unknown[]) => rows.map(r => parseConnection(r)!);

test('a marker carries the hub and size label, the lifetime, the type and the hub tag', () => {
  const [m] = buildMarkers(conns([ROWS[0]!]), T0);
  assert.equal(m!.system, 30000144); assert.equal(m!.kind, 'info');
  assert.equal(m!.label, 'Thera · XL'); assert.equal(m!.text, '18 h left'); assert.equal(m!.text2, 'K162 · XL');
  assert.deepEqual(m!.tags, ['thera']); assert.equal(m!.id, 'Thera-ABC-123');
});

test('an end-of-life exit is tagged eol; the cap is the earlier of the end and now + 30 min', () => {
  const [eol] = buildMarkers(conns([ROWS[2]!]), T0);
  assert.deepEqual(eol!.tags, ['thera', 'eol']); assert.equal(eol!.expiresAt, T0 + 30 * 60_000); assert.equal(MAX_LIFE_MS, 30 * 60_000);
  const [short] = buildMarkers(conns([raw({ system: 'X', id: 30000001, leftMs: 10 * 60_000 })]), T0);
  assert.equal(short!.expiresAt, T0 + 10 * 60_000);
});

test('wormhole exits and expired connections are left out', () => {
  const out = buildMarkers(conns([...ROWS, raw({ system: 'Gone', id: 30000002, leftMs: -1000 })]), T0);
  assert.deepEqual(out.map(m => m.system), [30000144, 30002000, 30002813, 30004759]);
});

test('ids are unique even when a system appears from both hubs; the same hub signature twice keeps the first', () => {
  const a = raw({ system: 'Perimeter', id: 30000144, leftMs: 5 * H, hubSig: 'AAA-111' });
  const b = raw({ hub: 'Turnur', system: 'Perimeter', id: 30000144, leftMs: 5 * H, hubSig: 'AAA-111' });
  const out = buildMarkers(conns([a, b, a]), T0);
  assert.deepEqual(out.map(m => m.id), ['Thera-AAA-111', 'Turnur-AAA-111']);
});

test('at most 1000 markers; label, text and tags stay inside the Map bounds', () => {
  const many = Array.from({ length: 1200 }, (_, i) => raw({ system: `S${i}`, id: 30000000 + i, leftMs: 5 * H, hubSig: `H${i}` }));
  const out = buildMarkers(conns(many), T0);
  assert.equal(out.length, MAX_MARKERS);
  for (const m of out) { assert.ok(m.label.length <= 24 && m.text.length <= 200 && m.text2.length <= 200 && m.tags.length <= 8 && m.id.length <= 64); assert.ok(m.tags.every(t => t.length >= 1 && t.length <= 24)); }
});

test('a system id outside the Map bounds is left out', () => {
  const out = buildMarkers(conns([raw({ system: 'Big', id: 100_000_000, leftMs: 5 * H }), raw({ system: 'Ok', id: 99_999_999, leftMs: 5 * H })]), T0);
  assert.deepEqual(out.map(m => m.system), [99_999_999]);
});
