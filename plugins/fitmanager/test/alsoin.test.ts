// The place line and the source badge of one row of the Also in N list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alsoInPlace, type AlsoInKnown } from '../src/logic/alsoin.js';
import type { LibraryRow } from '../src/logic/model.js';

const base: LibraryRow = {
  id: 'r1', root: 'local', ownerKey: 'local', folderId: null, name: 'Shield Gila v3', hullTypeId: 593, hullName: 'Gila', hullClass: 'Cruiser', tags: [], hash: 'h', hashVersion: 1, designKey: 'd',
  kind: 'fit', badges: [], provenance: { source: 'paste', ref: { kind: 'paste', hash: 'h' } }, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
};
const known: AlsoInKnown = {
  folders: [{ id: 'f1', parentId: null, name: 'PvE' }, { id: 'f2', parentId: 'f1', name: 'Abyss' }],
  collections: [{ id: 'c1', root: 'corporation', label: 'Kestrel Works doctrines', importedAt: '2026-11-02T00:00:00Z', doctrines: ['Shield Gila'] }],
  characters: [{ id: 9990001, name: 'Vela Nyx' }],
};
const of = (o: Partial<LibraryRow>) => alsoInPlace({ ...base, ...o }, known);

test('Local: the folder chain, Unfiled, or Drafts; badge Local with the box icon', () => {
  assert.equal(of({ folderId: 'f2' }).path, 'Local › PvE › Abyss');
  assert.equal(of({}).path, 'Local › Unfiled');
  assert.equal(of({ kind: 'draft' }).path, 'Local › Drafts');
  assert.deepEqual(of({}).badge, { icon: '▤', text: 'Local' });
});
test('a draft inside a results folder shows the folder path; a loose draft shows Drafts', () => {
  assert.equal(of({ kind: 'draft', folderId: 'f2' }).path, 'Local › PvE › Abyss');
  assert.equal(of({ kind: 'draft', folderId: null }).path, 'Local › Drafts');
});
test('In game: My characters › the character, badge In game', () => {
  const p = of({ root: 'characters', ownerKey: 'char:9990001', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 9990001, fittingId: 5 } } });
  assert.equal(p.path, 'My characters › Vela Nyx');
  assert.deepEqual(p.badge, { icon: '◎', text: 'In game' });
});
test('a collection: Corporation › the label › the doctrine; the badge carries the collection label', () => {
  const p = of({ root: 'corporation', ownerKey: 'coll:c1', provenance: { source: 'file', ref: { kind: 'file', collectionId: 'c1', block: 0 }, doctrine: 'Shield Gila' } });
  assert.equal(p.path, 'Corporation › Kestrel Works doctrines › Shield Gila');
  assert.deepEqual(p.badge, { icon: '⇣', text: 'Kestrel Works doc…', tooltip: 'Kestrel Works doctrines' });
});
test('community: a stored key shows its display name in the path and the badge, with no support note', () => {
  for (const [key, name] of [['workbench', 'EVE Workbench'], ['abysstracker', 'Abyss Tracker']] as const) {
    const p = of({ root: 'community', ownerKey: `src:${key}`, provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f9' }, sourceName: key } });
    assert.equal(p.path, `Community › ${name}`);
    assert.deepEqual(p.badge, { icon: '⦾', text: name });
    for (const x of ['fm.cr', 'support-us', 'not affiliated']) assert.ok(!JSON.stringify(p).includes(x), x);
  }
});
test('community: Community › the source name; badge with the source name', () => {
  const p = of({ root: 'community', ownerKey: 'src:EVE Workbench', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f9' }, sourceName: 'EVE Workbench' } });
  assert.equal(p.path, 'Community › EVE Workbench');
  assert.deepEqual(p.badge, { icon: '⦾', text: 'EVE Workbench' });
});
test('KI-12: a Local collection fit with no folder shows Local › the collection; moved into a folder, the folder path', () => {
  const withLocal: AlsoInKnown = { ...known, collections: [...known.collections, { id: 'lc', root: 'local', label: 'Set L', importedAt: '2026-11-02T00:00:00Z', doctrines: [] }] };
  const inSet = { ...base, ownerKey: 'coll:lc', provenance: { source: 'file' as const, ref: { kind: 'file' as const, collectionId: 'lc', block: 0 } } };
  assert.equal(alsoInPlace(inSet, withLocal).path, 'Local › Set L');
  assert.equal(alsoInPlace({ ...inSet, folderId: 'f2' }, withLocal).path, 'Local › PvE › Abyss');
  assert.equal(alsoInPlace(base, withLocal).path, 'Local › Unfiled', 'a plain Local fit stays Unfiled');
});
