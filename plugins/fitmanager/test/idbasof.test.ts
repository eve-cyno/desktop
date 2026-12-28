// The stand-in store gives back the as-of time it wrote with an owned list (the ESI adapter reads it after a restart).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeIdbStore } from './harness.js';
import { CHAR_A, esiEntry } from './storefixtures.js';
import type { IdbStore } from '../src/store/idb.js';

test('asOf is null before a list was stored and the ISO time of the last replaceCharacterList after', async () => {
  const s = await makeIdbStore() as IdbStore;
  assert.equal(await s.asOf(CHAR_A.id), null);
  const e = esiEntry(CHAR_A.id, 1);
  await s.replaceCharacterList(CHAR_A.id, [{ row: e.row, body: e.body as never }], '2026-11-04T08:00:00.000Z');
  assert.equal(await s.asOf(CHAR_A.id), '2026-11-04T08:00:00.000Z');
  await s.replaceCharacterList(CHAR_A.id, [], '2026-11-04T09:00:00.000Z');
  assert.equal(await s.asOf(CHAR_A.id), '2026-11-04T09:00:00.000Z');
});
