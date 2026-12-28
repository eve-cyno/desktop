// A row that is moved, tagged or renamed gets a new `updatedAt`, so the idle rehash pass (app.ts: same()) sees that it changed meanwhile and does not write its older snapshot back.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createLibOps, type LibOpsCtx } from '../src/app/libops.js';
import type { Draft, LibraryRow } from '../src/logic/model.js';
import type { LibraryStore } from '../src/store/types.js';

const T_OLD = '2026-11-01T10:00:00.000Z';
const T_NOW = '2026-11-14T10:00:00.000Z';
const row = (over: Partial<LibraryRow> = {}): LibraryRow => ({
  id: 'r1', root: 'local', ownerKey: 'local', folderId: null, name: 'Test fit', hullTypeId: 1, hullName: 'Test hull', hullClass: 'frigate', tags: [], hash: 'h', hashVersion: 1, designKey: 'k', kind: 'draft', badges: [],
  provenance: { source: 'local', ref: { kind: 'local', id: 'r1' } }, createdAt: T_OLD, updatedAt: T_OLD, ...over,
} as LibraryRow);

function rig(r: LibraryRow = row()) {
  const puts: LibraryRow[] = [];
  const body = { id: 'r1', name: r.name, description: '', fit: {}, unresolved: [], comments: [], derivedFrom: null, reason: 'new', baseChanged: false } as unknown as Draft;
  const store = { put: async (es: Array<{ row: LibraryRow }>) => { for (const e of es) puts.push(e.row); }, overlays: { put: async () => undefined }, folders: { list: async () => [], put: async () => undefined } } as unknown as LibraryStore;
  const ctx: LibOpsCtx = {
    store: () => store, newId: () => 'x', rows: async () => [], reload: async () => undefined, loadFit: async () => ({ row: r, body }), rowChanged: () => undefined, ownerOf: () => null, now: () => new Date(T_NOW),
  };
  return { ops: createLibOps(ctx), puts };
}

describe('M11 updatedAt on move, tags and rename', () => {
  test('moveRows', async () => { const x = rig(); await x.ops.moveRows([row()], 'f1'); assert.equal(x.puts[0]!.updatedAt, T_NOW); assert.equal(x.puts[0]!.folderId, 'f1'); assert.equal(x.puts[0]!.createdAt, T_OLD); });
  test('setTags', async () => { const x = rig(); await x.ops.setTags(row(), ['a']); assert.equal(x.puts[0]!.updatedAt, T_NOW); assert.deepEqual(x.puts[0]!.tags, ['a']); });
  test('renameRow', async () => { const x = rig(); assert.equal(await x.ops.renameRow(row(), 'New name'), true); assert.equal(x.puts[0]!.updatedAt, T_NOW); assert.equal(x.puts[0]!.name, 'New name'); });
});
