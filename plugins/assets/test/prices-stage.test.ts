// The price book is staged across several writes (each measured under WRITE_MAX_BYTES), then one small swap write replaces
// `price` and the book row all-or-nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, WRITE_MAX_BYTES } from '../src/store/store.js';
import { runPrices, type PricesRunDeps } from '../src/sync/prices-run.js';
import { fakeHost } from './fakes/host.js';
import { T0 } from './helpers/rig.js';

const NOW = 1_800_000_000_000;
const count = (h: { db: { raw: { prepare(s: string): { get(): unknown } } } }, sql: string): number => (h.db.raw.prepare(sql).get() as { n: number }).n;
const bookOf = (n: number, shift = 0): unknown[] => Array.from({ length: n }, (_, i) => ({ type_id: i + 1, average_price: 1000.123456789 + i + shift, adjusted_price: 2000.987654321 + i + shift }));

async function rig(book: unknown[]) {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }], esi: { latencyMs: 0 } });
  h.esi.prices(book);
  const real = await openStore(h.db);
  const sizes: { name: string; bytes: number }[] = [];
  let failAt: { name: string; nth: number } | null = null;
  const seen = new Map<string, number>();
  const store = {
    all: real.all,
    async write(name: string, statements: { sql: string; params: unknown[] }[]) {
      const n = (seen.get(name) ?? 0) + 1;
      seen.set(name, n);
      sizes.push({ name, bytes: statements.reduce((a, s) => a + s.sql.length + JSON.stringify(s.params).length, 0) });
      if (failAt && failAt.name === name && failAt.nth === n) throw Object.assign(new Error('boom'), { code: 'unavailable' });
      return real.write(name, statements as Parameters<typeof real.write>[1]);
    },
  };
  const deps = (over: Partial<PricesRunDeps> = {}): PricesRunDeps => ({
    esi: h.esi, store, characterId: 1, now: NOW, fails: 0, nextDueOk: () => NOW + 3_600_000, nextDueFail: () => NOW + 60_000, ...over,
  });
  return { h, store, sizes, deps, failOn: (name: string, nth: number) => { failAt = { name, nth }; } };
}

test('a 40 000-entry book replaces: price_book.entries and the price rows are 40 000, every write is under the cap, the stage is empty', async () => {
  const r = await rig(bookOf(40_000));
  const out = await runPrices(r.deps());
  assert.deepEqual(out, { kind: 'replaced', entries: 40_000 });
  assert.equal(count(r.h, 'SELECT entries AS n FROM price_book WHERE id = 1'), 40_000);
  assert.equal(count(r.h, 'SELECT count(*) AS n FROM price'), 40_000);
  assert.equal(count(r.h, 'SELECT count(*) AS n FROM price_stage'), 0);
  for (const w of r.sizes) assert.ok(w.bytes < WRITE_MAX_BYTES, `${w.name} is ${w.bytes} bytes`);
  assert.ok(r.sizes.filter(w => w.name === 'prices.stage').length > 1, 'staged across several writes');
  assert.equal(r.sizes.filter(w => w.name === 'prices.replace').length, 1, 'one swap write');
});

test('a 100-entry book: one staging write and one swap write', async () => {
  const r = await rig(bookOf(100));
  assert.deepEqual(await runPrices(r.deps()), { kind: 'replaced', entries: 100 });
  assert.deepEqual(r.sizes.map(w => w.name).filter(n => n.startsWith('prices.') && n !== 'prices.prior'), ['prices.stage', 'prices.replace']);
  assert.equal(count(r.h, 'SELECT count(*) AS n FROM price'), 100);
});

test('a staging write that fails midway leaves price and price_book as they were; the next run clears the leftover stage and replaces', async () => {
  const r = await rig(bookOf(3));
  await runPrices(r.deps());
  const before = JSON.stringify(r.h.db.raw.prepare('SELECT * FROM price ORDER BY type_id').all()) + JSON.stringify(r.h.db.raw.prepare('SELECT * FROM price_book').all());
  r.h.esi.prices(bookOf(40_000, 5));
  r.h.clock.jump(2 * 3_600_000);
  r.failOn('prices.stage', 3);
  await assert.rejects(runPrices(r.deps({ now: NOW + 1000 })), { code: 'unavailable' });
  assert.equal(JSON.stringify(r.h.db.raw.prepare('SELECT * FROM price ORDER BY type_id').all()) + JSON.stringify(r.h.db.raw.prepare('SELECT * FROM price_book').all()), before);
  assert.ok(count(r.h, 'SELECT count(*) AS n FROM price_stage') > 0, 'precondition: a partial stage is left');
  const again = await runPrices(r.deps({ now: NOW + 2000 }));
  assert.deepEqual(again, { kind: 'replaced', entries: 40_000 });
  assert.equal(count(r.h, 'SELECT count(*) AS n FROM price'), 40_000);
  assert.equal(count(r.h, 'SELECT count(*) AS n FROM price_stage'), 0);
});
