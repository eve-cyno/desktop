// Root classification and labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRoot, type PlaceContext } from '../src/logic/places.js';

const JITA_STATION = 60003760;
const JITA = 30000142;
const ctx = (o: Partial<PlaceContext> = {}): PlaceContext => ({
  stations: new Map([[JITA_STATION, { name: 'Jita IV - Moon 4', systemId: JITA }]]),
  systems: new Set([JITA]),
  structures: new Map(),
  placeNames: new Map(),
  ...o,
});

test('station table wins first', () => {
  assert.deepEqual(classifyRoot({ id: JITA_STATION, rootType: 'station' }, ctx()), { id: JITA_STATION, kind: 'station', label: 'Jita IV - Moon 4', systemId: JITA });
  // even when a structure row or a name exists for the same id
  const c = ctx({ structures: new Map([[JITA_STATION, { state: 'ok', name: 'X', systemId: 1 }]]) });
  assert.equal(classifyRoot({ id: JITA_STATION, rootType: 'item' }, c).kind, 'station');
});

test('a system root is In space', () => {
  assert.deepEqual(classifyRoot({ id: JITA, rootType: 'solar_system' }, ctx()), { id: JITA, kind: 'system', label: 'In space', systemId: JITA });
});

test('an ok structure shows its name and system', () => {
  const c = ctx({ structures: new Map([[1000000000001, { state: 'ok', name: 'Keepstar One', systemId: JITA }]]) });
  assert.deepEqual(classifyRoot({ id: 1000000000001, rootType: 'item' }, c), { id: 1000000000001, kind: 'structure', label: 'Keepstar One', systemId: JITA });
});

test('a forbidden structure: no access label', () => {
  const c = ctx({ structures: new Map([[1000000000002, { state: 'forbidden', name: null, systemId: null }]]) });
  assert.deepEqual(classifyRoot({ id: 1000000000002, rootType: 'other' }, c), { id: 1000000000002, kind: 'no_access', label: 'Unknown structure \u00b7 #0002', systemId: null });
});

test('a user name replaces the no-access label and carries its system', () => {
  const c = ctx({
    structures: new Map([[1000000000002, { state: 'forbidden', name: null, systemId: null }]]),
    placeNames: new Map([[1000000000002, { name: 'My hole', systemId: JITA }]]),
  });
  assert.deepEqual(classifyRoot({ id: 1000000000002, rootType: 'other' }, c), { id: 1000000000002, kind: 'named', label: 'My hole (your name)', systemId: JITA });
});

test('an ok structure name beats the user name', () => {
  const c = ctx({
    structures: new Map([[5, { state: 'ok', name: 'Real', systemId: JITA }]]),
    placeNames: new Map([[5, { name: 'Mine', systemId: null }]]),
  });
  assert.equal(classifyRoot({ id: 5, rootType: 'item' }, c).label, 'Real');
});

test('candidate without any row is Unknown place; so is root_type unknown', () => {
  assert.deepEqual(classifyRoot({ id: 77, rootType: 'item' }, ctx()), { id: 77, kind: 'unknown', label: 'Unknown place 77', systemId: null });
  assert.equal(classifyRoot({ id: 78, rootType: 'unknown' }, ctx()).label, 'Unknown place 78');
});

test('gone and error structure rows without a name: Unknown place', () => {
  const c = ctx({ structures: new Map([[9, { state: 'gone', name: null, systemId: null }], [10, { state: 'error', name: null, systemId: null }]]) });
  assert.equal(classifyRoot({ id: 9, rootType: 'item' }, c).label, 'Unknown place 9');
  assert.equal(classifyRoot({ id: 10, rootType: 'item' }, c).label, 'Unknown place 10');
});

test('a user name on an unknown place', () => {
  const c = ctx({ placeNames: new Map([[77, { name: 'Camp', systemId: null }]]) });
  assert.deepEqual(classifyRoot({ id: 77, rootType: 'item' }, c), { id: 77, kind: 'named', label: 'Camp (your name)', systemId: null });
});

test('R4: a structure without access is "Unknown structure · <system>" when its system is known and by name, else "Unknown structure" with the #digits', () => {
  const ctx = (systemId: number | null, systemName?: (id: number) => string | undefined) => ({
    stations: new Map(), systems: new Set<number>(), placeNames: new Map(), ...(systemName ? { systemName } : {}),
    structures: new Map([[5, { state: 'forbidden' as const, name: null, systemId }]]),
  });
  const name = (id: number) => (id === 30000142 ? 'Jita' : undefined);
  assert.equal(classifyRoot({ id: 5, rootType: 'other' }, ctx(30000142, name)).label, 'Unknown structure \u00b7 Jita \u00b7 #0005');
  assert.equal(classifyRoot({ id: 5, rootType: 'other' }, ctx(null, name)).label, 'Unknown structure \u00b7 #0005');
  assert.equal(classifyRoot({ id: 5, rootType: 'other' }, ctx(99, name)).label, 'Unknown structure \u00b7 #0005', 'a system id without a name');
  assert.equal(classifyRoot({ id: 5, rootType: 'other' }, ctx(30000142)).label, 'Unknown structure \u00b7 #0005', 'no name source');
});
