// `too_large` on a write. The swap goes before history: a full database refuses the value point, the swap stands, no
// part of the point is written, the skip is counted and the storage notice input (the database is full) is set. A later point that fits clears the input,
// the count stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historySkips } from '../src/sync/valuepoint.js';
import { RIG_LIST, RIG_OWNER, runAssetsOnce, runRig, valuePoints } from './helpers/value-rig.js';

test('I11: too_large on value.point: the swap is kept, no partial point, counter +1, S41 input set; the next point clears the input', async () => {
  const r = await runRig({ book: true });
  assert.deepEqual(historySkips(r.store), { skipped: 0, fullAt: null });
  r.h.db.failNext({ match: 'value.point', code: 'too_large' });
  const res = await runAssetsOnce(r);
  assert.equal(res.status, 'ok', 'a skipped point never fails the run');

  // the swap stands
  const names = r.h.db.writes.map((w) => w.name);
  assert.ok(names.indexOf('assets.swap') >= 0 && names.indexOf('assets.swap') < names.indexOf('value.point'), 'the swap goes first');
  const ids = (r.h.db.raw.prepare('SELECT item_id FROM asset ORDER BY item_id').all() as { item_id: number }[]).map((x) => x.item_id);
  assert.deepEqual(ids, RIG_LIST.map((x) => x.item_id));
  const st = r.h.db.raw.prepare("SELECT state, last_ok_at, error_code FROM sync_state WHERE owner_char_id = ? AND kind = 'assets'").get(RIG_OWNER) as { state: string; last_ok_at: number | null; error_code: string | null };
  assert.deepEqual([st.state, st.error_code], ['ok', null], 'the run is a success: the point is history, not the sync');
  assert.ok(st.last_ok_at !== null);

  // no point, counted, storage notice input
  assert.deepEqual(valuePoints(r.h.db), []);
  const s = historySkips(r.store);
  assert.equal(s.skipped, 1);
  assert.ok(s.fullAt !== null && s.fullAt >= Number(st.last_ok_at), 'S41: the database is full since the refused point');

  // another store has its own count
  const other = await runRig({ book: true });
  assert.deepEqual(historySkips(other.store), { skipped: 0, fullAt: null });

  // a store error that is not the quota loses the point but is not counted as a full database
  r.h.clock.jump(2 * 3_600_000);
  r.h.db.failNext({ match: 'value.point', code: 'unavailable' });
  assert.equal((await runAssetsOnce(r)).status, 'ok');
  assert.deepEqual(valuePoints(r.h.db), []);
  assert.equal(historySkips(r.store).skipped, 1);

  // the next point fits: written, the storage notice input clears, the count stays
  r.h.clock.jump(2 * 3_600_000);
  assert.equal((await runAssetsOnce(r)).status, 'ok');
  assert.equal(valuePoints(r.h.db).length, 1);
  assert.deepEqual(historySkips(r.store), { skipped: 1, fullAt: null });
});
