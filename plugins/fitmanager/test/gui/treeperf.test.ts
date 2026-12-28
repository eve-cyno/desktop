// The DOM cost of the windowed tree is O(window), not O(rows) (about 40 rows in the DOM). Fast: 2,000 and 8,000 rows must create
// about the same number of nodes, also after 30 scroll steps. The 5,000/20,000 timings live in scripts/bench.mjs (not run here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byRole } from '../fakedom.js';
import { treeRig } from '../bench/perfrig.js';

async function cost(n: number): Promise<{ created: number; live: number }> {
  const r = await treeRig(n);
  await r.expand('root:corporation'); await r.expand('coll:big');
  r.scrollTo(0);
  for (let i = 1; i <= 30; i++) { r.scrollTo(i * 26 * Math.floor(n / 31)); await r.settle(); }
  const out = { created: r.doc.created.length, live: byRole(r.root, 'treeitem').length };
  r.view.destroy();
  return out;
}

test('nodes created and rows alive stay O(window): 2,000 and 8,000 rows cost about the same', async () => {
  const small = await cost(2000); const big = await cost(8000);
  assert.ok(small.live < 70 && big.live < 70, `live rows ${small.live} / ${big.live}`);
  assert.ok(big.created <= small.created * 1.2 + 50, `created nodes grew with the row count: ${small.created} -> ${big.created}`);
  assert.ok(big.created < 8000 * 2, `created ${big.created}`);
});
