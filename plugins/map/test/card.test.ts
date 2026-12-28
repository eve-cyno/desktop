import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardModel, formatAge, safeKind } from '../src/logic/card.js';
import type { StoredMarker } from '../src/logic/layers.js';
import { indexOf } from '../src/data/universe.js';
import { bundled } from './bundled.js';

const u = bundled();

test('formatAge: 0:24, 12:05, 1:02:03', () => {
  assert.equal(formatAge(24_000), '0:24'); assert.equal(formatAge(725_000), '12:05'); assert.equal(formatAge(3_723_000), '1:02:03');
  assert.equal(formatAge(0), '0:00'); assert.equal(formatAge(-5000), '0:00', 'a future stamp reads 0:00'); assert.equal(formatAge(59_999), '0:59');
});

test('cardModel lists the newest five markers and counts the rest', () => {
  const jita = indexOf(u!, 30000142), now = 1_000_000;
  const mk = (n: number, at: number): StoredMarker => ({ id: `m${n}`, system: 30000142, kind: n % 2 ? 'hostile' : 'report', owner: 'dev.x.y', layerId: 'a', idx: jita, at, expiresAt: Infinity,
    text: `t${n}`, tags: n === 6 ? ['Fleet'] : undefined });
  const all = [1, 2, 3, 4, 5, 6, 7].map(n => mk(n, now - n * 10_000));   // m1 is the newest
  const c = cardModel(u!, jita, all.reverse(), now);
  assert.equal(c.name, 'Jita'); assert.equal(c.security, '0.9'); assert.equal(c.band, 'high'); assert.equal(c.region, 'The Forge');
  assert.equal(c.markers.length, 5); assert.equal(c.more, 2);
  assert.deepEqual(c.markers.map(m => m.text), ['t1', 't2', 't3', 't4', 't5']); assert.equal(c.markers[0].age, '0:10'); assert.equal(c.markers[4].age, '0:50');
  const few = cardModel(u!, jita, [mk(6, now - 60_000)], now);
  assert.equal(few.more, 0); assert.deepEqual(few.markers[0].tags, ['Fleet']);
  assert.deepEqual(cardModel(u!, jita, [], now).markers, []);
});

test('the card kind is whitelisted: an unknown value reads as info, in the model and for the view', () => {
  for (const k of ['report', 'hostile', 'friendly', 'ping', 'status', 'info']) assert.equal(safeKind(k), k);
  for (const bad of ['"><script>', 'x" onload="y', '', 'Report', undefined, null, 5, 'search']) assert.equal(safeKind(bad), 'info');
  const jita = indexOf(u, 30000142);
  const m = { id: 'm', system: 30000142, kind: 'a#b" x' as never, owner: 'dev.x.y', layerId: 'a', idx: jita, at: 0, expiresAt: Infinity } as StoredMarker;
  assert.equal(cardModel(u, jita, [m], 1000).markers[0].kind, 'info');
});
