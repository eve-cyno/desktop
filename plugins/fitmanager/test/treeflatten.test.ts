// Hot spot: flatten() at 20,000 rows cost about 8 ms, and the view called it on every scroll event (60 fps budget 16.7 ms). The model now keeps the
// flat list until something changes it. Pinned here: unchanged model -> the same array (no work); every mutation -> a fresh array equal to what a new model
// in the same state would give (no stale rows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTreeModel, type FlatRow } from '../src/logic/tree.js';
import { BIG_COLLECTION, memoryTreeStore, syntheticRows } from './bench/perfrig.js';

const NOW = () => new Date(Date.UTC(2026, 10, 4));
const make = async (n = 450) => {
  const m = createTreeModel({ store: memoryTreeStore(syntheticRows(n, { root: 'corporation' }), [BIG_COLLECTION]) as never, characters: [], now: NOW, pageSize: 200 });
  await m.init(); return m;
};
const shape = (rows: FlatRow[]) => rows.map((r) => [r.index, r.node?.key ?? null, r.level, r.setsize, r.posinset]);

test('an unchanged model returns the same flat list', async () => {
  const m = await make(); await m.expand('root:corporation'); await m.expand('coll:big');
  assert.equal(m.flatten(), m.flatten());
});

test('every change gives a fresh list that matches a model rebuilt in the same state', async () => {
  const m = await make();
  let prev = m.flatten();
  const step = async (label: string, fn: () => void | Promise<void>, again: () => ReturnType<typeof make>): Promise<void> => {
    await fn(); const now = m.flatten();
    assert.notEqual(now, prev, `${label}: stale list`);
    const fresh = await again();
    assert.deepEqual(shape(now), shape(fresh.flatten()), label);
    prev = now;
  };
  await step('expand root', () => m.expand('root:corporation'), async () => { const f = await make(); await f.expand('root:corporation'); return f; });
  await step('expand collection (first page of 200 of 450)', () => m.expand('coll:big'), async () => { const f = await make(); await f.expand('root:corporation'); await f.expand('coll:big'); return f; });
  await step('filter', () => m.setFilter({ hullClass: ['Frigate'] }), async () => {
    const f = await make(); await f.expand('root:corporation'); await f.expand('coll:big'); f.setFilter({ hullClass: ['Frigate'] }); return f;
  });
  await step('collapse', () => m.collapse('coll:big'), async () => {
    const f = await make(); await f.expand('root:corporation'); await f.expand('coll:big'); f.setFilter({ hullClass: ['Frigate'] }); f.collapse('coll:big'); return f;
  });
});

test('loading the next page of a source drops the kept list', async () => {
  const rows = syntheticRows(450).map((r, i) => ({ ...r, root: 'community' as const, ownerKey: 'src:Hub', provenance: { source: 'dataapi' as const, ref: { kind: 'dataapi' as const, fitId: `f${i}` }, sourceName: 'Hub' } }));
  const m = createTreeModel({ store: memoryTreeStore(rows) as never, characters: [], now: NOW, pageSize: 200 });
  await m.init(); await m.expand('root:community'); await m.expand('src:Hub');
  const a = m.flatten(); const skel = a.findIndex((r) => r.node === null);
  assert.ok(skel > 0, 'unloaded rows are skeletons');
  await m.ensureLoaded(skel);
  const b = m.flatten(); assert.notEqual(a, b);
  assert.ok(b.filter((r) => r.node === null).length < a.filter((r) => r.node === null).length);
});

test('"does not fit" and grouping changes drop the kept list', async () => {
  const m = await make(); await m.expand('root:corporation'); await m.expand('coll:big');
  const id = m.flatten().find((r) => r.node?.kind === 'fit')!.node!.row!.id;
  m.setFilter({ doesNotFit: true });
  const a = m.flatten(); assert.ok(!a.some((r) => r.node?.kind === 'fit'), 'nothing is marked yet');
  m.setDoesNotFit(id, true);
  const b = m.flatten(); assert.notEqual(a, b);
  assert.ok(b.some((r) => r.node?.kind === 'fit'), 'the marked fit passes the filter');
  m.setGrouping('flat'); assert.notEqual(m.flatten(), b);
});
