// `worth` coverage counts the open personal sell-order rows a value point keeps apart (`sell_items`,
// `sell_priced`) beside its Items rows (`items`, `priced`), per owner and in total, since the service answers with every line on. The other service tests seed
// points with `sell_items = 0` only, so they cannot tell this rule from the older Σpriced / Σitems; this file can.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAR_A, CHAR_B } from './fixtures/worth.js';
import { POINT_A_AT, POINT_B_AT, call, seedPoint, simplePoint, world } from './helpers/owned.js';

const A = CHAR_A, B = CHAR_B;

test('SV8 / P2-D4: coverage counts the sell-order rows of a point beside its Items rows, per owner and in total', async () => {
  const w = await world();
  // A: 3 of 3 Items rows priced, 0 of 2 sell-order rows -> 3 of 5 = 60
  seedPoint(w.db, simplePoint(A, POINT_A_AT, 1_000, 3, 3));
  // B: no Items row, 3 of 4 sell-order rows priced -> 75 (not the no-item 100)
  seedPoint(w.db, simplePoint(B, POINT_B_AT, 0, 0, 0));
  const sell = w.db.raw.prepare('UPDATE value_point SET sell_items = ?, sell_priced = ? WHERE owner_char_id = ?');
  sell.run(2, 0, A);
  sell.run(4, 3, B);
  const r = await call(w, 'worth', { by: 'owner' });
  assert.deepEqual(r.owners.map((o: { coverage: number }) => o.coverage), [60, 75]);
  assert.equal(r.coverage, 66, '6 of 9 rows priced in total');
  const onlyB = await call(w, 'worth', { characterIds: [B] });
  assert.equal(onlyB.coverage, 75, 'a point with sell-order rows only has a coverage, not null');
});
