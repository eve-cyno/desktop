// `owned` with 1 000 type ids over 1 000 000 asset rows (10 characters x 100 000) on the store fake, through the services broker fake.
// The target is 1 s (recorded in the README); the time is recorded here as a diagnostic, not gated. The answer is checked against a
// straight SQL sum, so a fast wrong answer does not pass.
// Run with: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1200 node --test --test-concurrency=1 build/test/l6-owned.large.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { JITA } from './fixtures/worth.js';
import { call, ctxOf, referenceItems, seedSync, world } from './helpers/owned.js';

const OWNERS = Array.from({ length: 10 }, (_, i) => 4001 + i);
const PER_OWNER = 100_000;
const TYPE_POOL = 5_000;
const ASKED = 1_000;

/** mulberry32: a small seeded generator, so the data and the asked set are the same on every run. */
function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('L6: owned with 1 000 type ids over 1 000 000 rows (target 1 s, recorded)', { timeout: 1_200_000 }, async (t) => {
  const w = await world({ worth: false, chars: OWNERS });
  const r = rand(6);
  const ins = w.db.raw.prepare(`INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag,
    is_singleton, is_copy, parent_item_id, root_id, root_type, depth) VALUES (?, 'char', ?, ?, ?, ?, ?, 'station', 'Hangar', 0, 0, NULL, ?, 'station', 0)`);
  const t0 = performance.now();
  w.db.raw.exec('BEGIN');
  for (const owner of OWNERS) {
    seedSync(w.db, owner);
    for (let i = 0; i < PER_OWNER; i++) {
      // types skewed toward the low ids, as hangars are (minerals and ammo in many stacks)
      const type = 1 + Math.floor(TYPE_POOL * r() * r());
      ins.run(owner, owner, 10_000_000_000 + owner * PER_OWNER + i, type, 1 + Math.floor(r() * 10_000), JITA, JITA);
    }
  }
  w.db.raw.exec('COMMIT');
  t.diagnostic(`L6 seed: ${OWNERS.length * PER_OWNER} rows in ${Math.round(performance.now() - t0)} ms`);

  // 1 000 distinct type ids: 800 from the pool (most owned), 200 above it (owned by nobody)
  const asked = new Set<number>();
  while (asked.size < 800) asked.add(1 + Math.floor(r() * TYPE_POOL));
  while (asked.size < ASKED) asked.add(TYPE_POOL + 1 + Math.floor(r() * 100_000));
  const typeIds = [...asked];

  const ctx = ctxOf(OWNERS);
  await call(w, 'owned', { typeIds: typeIds.slice(0, 10) }, { ctx }); // a warm-up: the statement cache and the page cache
  const start = performance.now();
  const answer = await call(w, 'owned', { typeIds }, { ctx });
  const ms = performance.now() - start;
  t.diagnostic(`L6 owned: ${ASKED} type ids over ${OWNERS.length * PER_OWNER} rows in ${ms.toFixed(1)} ms (target 1000 ms, not gated)`);

  assert.equal(answer.characters, OWNERS.length);
  assert.deepEqual(answer.items, referenceItems(w.db, OWNERS, typeIds, 'total'));
  assert.ok(answer.items.length > 0 && answer.items.length <= 800);
});
