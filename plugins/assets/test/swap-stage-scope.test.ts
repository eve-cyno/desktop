import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from './fixtures/assets.js';
import { HOLDER, OWNER, RUN, openFresh, seedSync, stage, stageCountRaw, stageRows, swap } from './store-util.js';

// The swap clears the stage by (owner, run_id, holder), so a second holder of the owner is never hit. These tests pin the scope.
const CORP = 7777;

test('a swap clears the stage rows of its own run only: another run of the same owner (a stale or later run) stays', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  await stage(store, stageRows(generate(12, 1)));
  await stage(store, stageRows(generate(8, 2), OWNER, CORP, RUN + 1));
  await swap(store);
  assert.equal(stageCountRaw(db, OWNER), 8, 'only run RUN+1 rows remain');
});

test('a swap leaves another holder\'s stage rows of the same owner and the same run id untouched (INV9)', async () => {
  const { db, store } = await openFresh();
  seedSync(db);
  await stage(store, stageRows(generate(12, 1)));
  await stage(store, stageRows(generate(8, 2), OWNER, CORP)); // same run id, other holder
  await swap(store, OWNER, HOLDER, RUN);
  assert.equal(stageCountRaw(db, OWNER), 8, 'only the other holder\'s rows remain');
});
