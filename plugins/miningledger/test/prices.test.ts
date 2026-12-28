import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrices, RETRY_MS, MAX_RETRIES, AVERAGE_BATCH, PACE_WINDOW_MS, MARKET_PER_WINDOW, type PriceDeps } from '../src/prices.js';
import { averageData, marketData, okResult, refusal, AVERAGE_ARGS_SHAPE, MARKET_ARGS_SHAPE, AVERAGE_DATA_SHAPE, MARKET_DATA_SHAPE } from './fixtures-prices.js';

type Call = { tool: string; arguments: Record<string, unknown> };
type Reply = unknown;
type Handler = (c: Call) => Reply | Promise<Reply>;

const T0 = 1_800_000_000_000;

/** Default replies: average of id is id*10, best sell is id*10+1. */
function defaultHandler(c: Call): Reply {
  if (c.tool === 'get_average_prices') {
    const ids = c.arguments.type_ids as number[];
    return okResult(c.tool, averageData(ids.map((i) => [i, i * 10] as [number, number])));
  }
  const id = c.arguments.type_id as number;
  return okResult(c.tool, marketData(id, id * 10 + 1));
}

function rig(opts: { handler?: Handler; cache?: unknown } = {}) {
  let handler: Handler = opts.handler ?? defaultHandler;
  const calls: Call[] = [];
  const timers: Array<{ id: number; due: number; fn: () => void }> = [];
  let nextTimer = 1;
  let now = T0;
  let stored: unknown = opts.cache;
  const saves: unknown[] = [];
  let changes = 0;
  let inflight = 0;
  let maxInflight = 0;
  const deps: PriceDeps = {
    async call(p) {
      calls.push({ tool: p.tool, arguments: p.arguments });
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      try {
        await Promise.resolve();
        return (await handler(p)) as never;
      } finally { inflight--; }
    },
    now: () => now,
    setTimeout(fn, ms) { const id = nextTimer++; timers.push({ id, due: now + ms, fn }); return id; },
    clearTimeout(h) { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1); },
    load: async () => stored,
    save: async (v) => { saves.push(v); stored = v; },
    onChange: () => { changes++; },
  };
  return {
    deps, calls, saves, timers,
    get changes() { return changes; },
    get maxInflight() { return maxInflight; },
    setHandler(h: Handler) { handler = h; },
    setNow(t: number) { now = t; },
    async advance(ms: number) {
      now += ms;
      for (;;) {
        const due = timers.filter((t) => t.due <= now).sort((a, b) => a.due - b.due)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        due.fn();
      }
      await settle();
    },
    avg: () => calls.filter((c) => c.tool === 'get_average_prices'),
    mkt: () => calls.filter((c) => c.tool === 'get_market_price'),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

/** Advances the fake clock in pacing windows until the promise settles. */
async function finish(r: ReturnType<typeof rig>, pr: Promise<void>): Promise<void> {
  let done = false;
  void pr.then(() => { done = true; });
  for (let i = 0; i < 200 && !done; i++) { await settle(); if (!done) await r.advance(PACE_WINDOW_MS); }
  assert.ok(done, 'finished');
}

const failAverage: Handler = (c) => (c.tool === 'get_average_prices' ? refusal('unavailable') : defaultHandler(c));

test('fixture shapes match what the argument builders produce', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await p.ensure([1230, 1228]);
  assert.deepEqual(Object.keys(r.avg()[0].arguments), Object.keys(AVERAGE_ARGS_SHAPE));
  assert.deepEqual(Object.keys(r.mkt()[0].arguments).sort(), Object.keys(MARKET_ARGS_SHAPE).sort());
  assert.equal(r.mkt()[0].arguments.hub, 'jita');
  // The pinned data shapes parse.
  const q = rig({ handler: (c) => okResult(c.tool, c.tool === 'get_average_prices' ? AVERAGE_DATA_SHAPE : MARKET_DATA_SHAPE) });
  const p2 = createPrices(q.deps);
  await p2.ensure([1230, 1228]);
  assert.equal(p2.price(1230, 'average').isk, 12.5);
  assert.equal(p2.price(1228, 'average').isk, null);
  assert.equal(p2.price(1230, 'jita').isk, 13.1);
});

test('ensure: one average call with all ids, one market call per id, both bases held', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await p.ensure([1, 2, 3]);
  assert.equal(r.avg().length, 1);
  assert.deepEqual(r.avg()[0].arguments.type_ids, [1, 2, 3]);
  assert.deepEqual(r.mkt().map((c) => c.arguments), [{ type_id: 1, hub: 'jita' }, { type_id: 2, hub: 'jita' }, { type_id: 3, hub: 'jita' }]);
  assert.equal(r.maxInflight, 1, 'calls are sequential');
  assert.equal(p.status(), 'ok');
  assert.deepEqual(p.price(2, 'average'), { isk: 20, fallback: false });
  assert.deepEqual(p.price(2, 'jita'), { isk: 21, fallback: false });
  const b = p.book();
  assert.equal(b.average.size, 3);
  assert.equal(b.jita.size, 3);
  assert.equal(b.fetchedAt, T0);
  assert.equal(b.asOf, Date.parse('2026-10-31T00:00:00Z'));
  assert.ok(r.changes > 0);
});

test('ensure: duplicate ids in one call are requested once; ids in flight are not requested twice', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  const a = p.ensure([1, 1, 2]);
  const b = p.ensure([2, 3]);
  await Promise.all([a, b]);
  const asked = r.avg().flatMap((c) => c.arguments.type_ids as number[]).sort();
  assert.deepEqual(asked, [1, 2, 3]);
  assert.equal(r.mkt().length, 3);
  assert.equal(r.maxInflight, 1);
});

test('ensure: 250 ids split the average call at 200', async () => {
  assert.equal(AVERAGE_BATCH, 200);
  const r = rig();
  const p = createPrices(r.deps);
  const ids = Array.from({ length: 250 }, (_, i) => i + 1);
  await finish(r, p.ensure(ids));
  assert.deepEqual(r.avg().map((c) => (c.arguments.type_ids as number[]).length), [200, 50]);
  assert.equal(p.status(), 'ok');
  assert.equal(p.book().average.size, 250);
});

test('unresolved ids get no price and no market call; a price of 0 or null is no price', async () => {
  const r = rig({
    handler: (c) => {
      if (c.tool === 'get_average_prices') return okResult(c.tool, averageData([[1, 10], [2, 0], [3, null]], ['type_id 4', 'Nonesuch Ore']));
      return okResult(c.tool, marketData(c.arguments.type_id as number, c.arguments.type_id === 1 ? 0 : 5));
    },
  });
  const p = createPrices(r.deps);
  await p.ensure([1, 2, 3, 4, 5]);
  // 4 is named unresolved, 5 is missing from the answer: both are unresolved.
  assert.deepEqual(p.book().unresolved.slice().sort(), [4, 5]);
  assert.deepEqual(r.mkt().map((c) => c.arguments.type_id), [1, 2, 3]);
  assert.deepEqual(p.price(4, 'average'), { isk: null, fallback: false });
  assert.deepEqual(p.price(4, 'jita'), { isk: null, fallback: false });
  assert.deepEqual(p.price(5, 'average'), { isk: null, fallback: false });
  assert.equal(p.price(2, 'average').isk, null, 'average 0 is no price');
  assert.equal(p.price(3, 'average').isk, null, 'average null is no price');
  // Best sell 0 for id 1 is no sell price: the average stands in.
  assert.deepEqual(p.price(1, 'jita'), { isk: 10, fallback: true });
  // Id 2 has no average but a best sell.
  assert.deepEqual(p.price(2, 'jita'), { isk: 5, fallback: false });
  // Ids are not requested again.
  await p.ensure([4, 5]);
  assert.equal(r.avg().length, 1);
});

test('a refused or failing best-sell call falls back to the average for that id only', async () => {
  const r = rig({
    handler: (c) => {
      if (c.tool === 'get_market_price' && c.arguments.type_id === 2) return refusal('quota', 30);
      if (c.tool === 'get_market_price' && c.arguments.type_id === 3) throw new Error('rate_limited');
      return defaultHandler(c);
    },
  });
  const p = createPrices(r.deps);
  await p.ensure([1, 2, 3]);
  assert.equal(p.status(), 'ok', 'a failed best-sell call is not a failed fetch');
  assert.deepEqual(p.price(1, 'jita'), { isk: 11, fallback: false });
  assert.deepEqual(p.price(2, 'jita'), { isk: 20, fallback: true });
  assert.deepEqual(p.price(3, 'jita'), { isk: 30, fallback: true });
  assert.deepEqual(p.price(2, 'average'), { isk: 20, fallback: false });
  assert.deepEqual([...p.book().jitaFallback].sort(), [2, 3]);
  assert.equal(r.avg().length, 1);
});

test('a malformed answer counts as a failed call', async () => {
  const r = rig({ handler: (c) => okResult(c.tool, { prices: 'nope' }) });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  assert.equal(p.status(), 'retrying');
  assert.equal(p.book().average.size, 0);
});

test('failed average call: retries after 60 s and not before, 5 retries then failed with no timer; refresh resets', async () => {
  assert.equal(RETRY_MS, 60_000);
  assert.equal(MAX_RETRIES, 5);
  const r = rig({ handler: failAverage });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  assert.equal(p.status(), 'retrying');
  assert.equal(r.timers.length, 1);
  assert.equal(r.avg().length, 1);
  await r.advance(RETRY_MS - 1);
  assert.equal(r.avg().length, 1, 'not before 60 s');
  await r.advance(1);
  assert.equal(r.avg().length, 2);
  assert.equal(p.status(), 'retrying');
  for (let i = 0; i < MAX_RETRIES - 1; i++) await r.advance(RETRY_MS);
  assert.equal(r.avg().length, 1 + MAX_RETRIES);
  assert.equal(p.status(), 'failed');
  assert.equal(r.timers.length, 0, 'no timer pending after failed');
  await r.advance(10 * RETRY_MS);
  assert.equal(r.avg().length, 1 + MAX_RETRIES, 'no more calls after failed');
  // ensure while failed does not call or schedule.
  await p.ensure([2]);
  assert.equal(r.avg().length, 1 + MAX_RETRIES);
  assert.equal(r.timers.length, 0);
  assert.equal(p.status(), 'failed');
  // refresh calls again (now succeeding) and picks up the id ensure queued.
  r.setHandler(defaultHandler);
  await p.refresh([1]);
  assert.equal(p.status(), 'ok');
  assert.equal(r.timers.length, 0);
  assert.deepEqual(r.avg().at(-1)?.arguments.type_ids, [1, 2]);
  assert.equal(p.price(2, 'average').isk, 20);
});

test('refresh resets the retry count', async () => {
  const r = rig({ handler: failAverage });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  for (let i = 0; i < MAX_RETRIES; i++) await r.advance(RETRY_MS);
  assert.equal(p.status(), 'failed');
  const before = r.avg().length;
  await p.refresh([1]);
  assert.equal(r.avg().length, before + 1);
  assert.equal(p.status(), 'retrying', 'a full set of retries is available again');
  for (let i = 0; i < MAX_RETRIES; i++) await r.advance(RETRY_MS);
  assert.equal(p.status(), 'failed');
  assert.equal(r.avg().length, before + 1 + MAX_RETRIES);
  assert.equal(r.timers.length, 0);
});

test('a success mid-way stops retrying and leaves no timer', async () => {
  const r = rig({ handler: failAverage });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  await r.advance(RETRY_MS);
  await r.advance(RETRY_MS);
  r.setHandler(defaultHandler);
  await r.advance(RETRY_MS);
  assert.equal(p.status(), 'ok');
  assert.equal(r.timers.length, 0);
  const n = r.calls.length;
  await r.advance(10 * RETRY_MS);
  assert.equal(r.calls.length, n);
  assert.equal(p.price(1, 'average').isk, 10);
});

test('ensure while retrying does not double-schedule; the retry picks up the new ids', async () => {
  const r = rig({ handler: failAverage });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  await p.ensure([2]);
  await p.ensure([3]);
  assert.equal(r.timers.length, 1);
  assert.equal(r.avg().length, 1, 'no extra call while retrying');
  r.setHandler(defaultHandler);
  await r.advance(RETRY_MS);
  assert.deepEqual(r.avg().at(-1)?.arguments.type_ids, [1, 2, 3]);
  assert.equal(p.status(), 'ok');
  assert.equal(r.timers.length, 0);
});

test('refresh while retrying clears the pending timer', async () => {
  const r = rig({ handler: failAverage });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  assert.equal(r.timers.length, 1);
  r.setHandler(defaultHandler);
  await p.refresh([1]);
  assert.equal(p.status(), 'ok');
  assert.equal(r.timers.length, 0);
});

test('a rejected call (rate_limited) counts as failed and retries', async () => {
  let reject = true;
  const r = rig({ handler: (c) => { if (reject) throw new Error('rate_limited'); return defaultHandler(c); } });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  assert.equal(p.status(), 'retrying');
  reject = false;
  await r.advance(RETRY_MS);
  assert.equal(p.status(), 'ok');
});

test('an id first seen later: only that id is requested', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await p.ensure([1, 2, 3]);
  const a = r.avg().length;
  const m = r.mkt().length;
  await p.ensure([1, 2, 3, 4]);
  assert.equal(r.avg().length, a + 1);
  assert.deepEqual(r.avg().at(-1)?.arguments.type_ids, [4]);
  assert.equal(r.mkt().length, m + 1);
  assert.deepEqual(r.mkt().at(-1)?.arguments, { type_id: 4, hub: 'jita' });
  await p.ensure([1, 4]);
  assert.equal(r.avg().length, a + 1, 'nothing new, no call');
});

test('save after success; loadCache shows it at once; a fresh ensure still fetches', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await p.ensure([1, 2]);
  assert.equal(r.saves.length, 1);
  const saved = r.saves[0] as { fetchedAt: number };
  assert.equal(saved.fetchedAt, T0);
  assert.equal(JSON.stringify(saved), JSON.stringify(JSON.parse(JSON.stringify(saved))), 'plain JSON');

  const r2 = rig({ cache: JSON.parse(JSON.stringify(saved)) });
  r2.setNow(T0 + 5 * 60_000);
  const q = createPrices(r2.deps);
  assert.equal(q.status(), 'none');
  await q.loadCache();
  assert.equal(q.status(), 'ok');
  assert.deepEqual(q.price(1, 'average'), { isk: 10, fallback: false });
  assert.deepEqual(q.price(2, 'jita'), { isk: 21, fallback: false });
  assert.equal(q.label('average')?.text, 'Prices: ESI average, fetched 5 min ago (cached). Not a sell price.');
  assert.equal(q.label('jita')?.text, 'Prices: Jita best sell, fetched 5 min ago (cached).');
  assert.equal(r2.calls.length, 0);
  await q.ensure([1, 2]);
  assert.equal(r2.avg().length, 1, 'a fresh start still fetches');
  assert.equal(q.label('average')?.text, 'Prices: ESI average, fetched 0 min ago. Not a sell price.');
  assert.equal(r2.saves.length, 1);
});

test('a failed save does not break the fetch', async () => {
  const r = rig();
  r.deps.save = async () => { throw new Error('disk'); };
  const p = createPrices(r.deps);
  await p.ensure([1]);
  assert.equal(p.status(), 'ok');
});

test('a corrupt cache is ignored without throwing', async () => {
  const good = {
    v: 1, fetchedAt: T0, asOf: null, average: [[1, 10]], jita: [[1, 11]], fallback: [], unresolved: [],
  };
  const bad: unknown[] = [
    undefined, null, 5, 'junk', [], {},
    { ...good, fetchedAt: 'x' },
    { ...good, fetchedAt: Number.NaN },
    { ...good, asOf: 'yesterday' },
    { ...good, average: 'x' },
    { ...good, average: [[1]] },
    { ...good, average: [['1', 10]] },
    { ...good, average: [[1.5, 10]] },
    { ...good, average: [[1, '10']] },
    { ...good, average: [[1, Number.POSITIVE_INFINITY]] },
    { ...good, average: [[1, -3]] },
    { ...good, jita: [[1, null]] },
    { ...good, fallback: ['1'] },
    { ...good, unresolved: [{}] },
    { ...good, unresolved: null },
  ];
  for (const cache of bad) {
    const r = rig({ cache });
    const p = createPrices(r.deps);
    await p.loadCache();
    assert.equal(p.status(), 'none', JSON.stringify(cache));
    assert.equal(p.book().average.size, 0);
    assert.equal(p.label('average'), null);
  }
  // A load that throws is ignored too.
  const r = rig();
  r.deps.load = async () => { throw new Error('storage'); };
  const p = createPrices(r.deps);
  await p.loadCache();
  assert.equal(p.status(), 'none');
  // And the good one loads.
  const g = createPrices(rig({ cache: good }).deps);
  await g.loadCache();
  assert.equal(g.status(), 'ok');
  assert.equal(g.price(1, 'average').isk, 10);
});

test('label texts, ages and stale', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  assert.equal(p.label('average'), null, 'no fetch yet');
  await p.ensure([1]);
  r.setNow(T0 + 5 * 60_000);
  assert.deepEqual(p.label('average'), { text: 'Prices: ESI average, fetched 5 min ago. Not a sell price.', stale: false });
  r.setNow(T0 + 89 * 60_000);
  assert.equal(p.label('jita')?.text, 'Prices: Jita best sell, fetched 89 min ago.');
  r.setNow(T0 + 119 * 60_000 + 59_000);
  assert.equal(p.label('jita')?.text, 'Prices: Jita best sell, fetched 119 min ago.');
  r.setNow(T0 + 150 * 60_000);
  assert.equal(p.label('jita')?.text, 'Prices: Jita best sell, fetched 3 h ago.');
  r.setNow(T0 + 2 * 3600_000);
  assert.deepEqual(p.label('jita'), { text: 'Prices: Jita best sell, fetched 2 h ago.', stale: false });
  r.setNow(T0 + 2 * 3600_000 + 1000);
  assert.equal(p.label('jita')?.stale, true);
  assert.equal(p.label('average')?.stale, true);
  for (const b of ['average', 'jita'] as const) assert.ok(!/live/i.test(p.label(b)?.text ?? ''));
  assert.ok(!/sell price/.test(p.label('jita')?.text.replace('best sell', '') ?? ''));
});

test('createPrices(null) (no network grant): everything reports unavailable and nothing throws', async () => {
  const p = createPrices(null);
  assert.equal(p.status(), 'unavailable'); // not "none", which the page words as "Loading prices"
  assert.equal(p.jitaPending(1), false);
  assert.deepEqual(p.price(1, 'average'), { isk: null, fallback: false });
  assert.deepEqual(p.price(1, 'jita'), { isk: null, fallback: false });
  assert.equal(p.label('average'), null);
  await p.ensure([1, 2]);
  await p.refresh([1]);
  await p.loadCache();
  assert.equal(p.status(), 'unavailable');
  assert.equal(p.book().average.size, 0);
  assert.equal(p.book().fetchedAt, null);
});

test('ensure with no ids makes no call', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await p.ensure([]);
  assert.equal(r.calls.length, 0);
  assert.equal(p.status(), 'none');
});

test('pacing: at most 4 market calls per rolling 60 s, sequential, averages shown at once', async () => {
  assert.equal(MARKET_PER_WINDOW, 4);
  const r = rig();
  const p = createPrices(r.deps);
  const done = p.ensure([1, 2, 3, 4, 5, 6]);
  await settle();
  assert.equal(r.avg().length, 1);
  assert.equal(r.mkt().length, 4, 'four at once, then the pacer waits');
  assert.equal(p.status(), 'loading');
  // Averages are there; the pending ids show the average on the Jita basis, flagged.
  assert.deepEqual(p.price(5, 'average'), { isk: 50, fallback: false });
  assert.deepEqual(p.price(5, 'jita'), { isk: 50, fallback: true });
  assert.deepEqual(p.price(1, 'jita'), { isk: 11, fallback: false });
  await r.advance(PACE_WINDOW_MS - 1);
  assert.equal(r.mkt().length, 4, 'not before the window has passed');
  await r.advance(1);
  await done;
  assert.equal(r.mkt().length, 6);
  assert.deepEqual(p.price(5, 'jita'), { isk: 51, fallback: false });
  assert.equal(p.status(), 'ok');
  assert.equal(r.timers.length, 0);
  assert.equal(r.maxInflight, 1);
  // Rolling: later calls count against the same window, also from refresh.
  const t = r.mkt().length;
  const rf = p.refresh([1, 2, 3, 4, 5, 6]);
  await settle();
  assert.equal(r.mkt().length - t, 2, 'only 2 slots left in the window (calls 5 and 6 are 0 s old)');
  await finish(r, rf);
  assert.equal(r.mkt().length - t, 6);
});

test('fetched age follows the oldest id: a later ensure does not make the label fresh', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await p.ensure([1, 2, 3]);
  await r.advance(3 * 3600_000);
  await p.ensure([4]);
  assert.equal(p.book().fetchedAt, T0);
  assert.deepEqual(p.label('average'), { text: 'Prices: ESI average, fetched 3 h ago. Not a sell price.', stale: true });
  assert.equal((r.saves.at(-1) as { fetchedAt: number }).fetchedAt, T0, 'the cache holds the oldest time');
  // Refreshing everything makes it fresh.
  await finish(r, p.refresh([1, 2, 3, 4])); // the 4th market call waits for the window
  assert.equal(p.label('average')?.stale, false);
});

test('ids only in the cache are dropped at the first fresh commit; until then they show as cached', async () => {
  const cache = { v: 1, fetchedAt: T0 - 3 * 3600_000, asOf: null, average: [[1, 5], [9, 7]], jita: [[1, 6], [9, 8]], fallback: [], unresolved: [8] };
  const r = rig({ cache, handler: failAverage });
  const p = createPrices(r.deps);
  await p.loadCache();
  await p.ensure([1]);
  assert.equal(p.status(), 'retrying');
  assert.equal(p.price(9, 'average').isk, 7, 'cached value still shown after a failed fetch');
  assert.equal(p.label('average')?.text, 'Prices: ESI average, fetched 180 min ago (cached). Not a sell price.'.replace('180 min', '3 h'));
  assert.equal(p.label('average')?.stale, true);
  r.setHandler(defaultHandler);
  await r.advance(RETRY_MS);
  assert.equal(p.status(), 'ok');
  assert.equal(p.price(1, 'average').isk, 10, 'fresh value');
  assert.equal(p.price(9, 'average').isk, null, 'cache-only id is gone');
  assert.equal(p.price(9, 'jita').isk, null);
  assert.deepEqual(p.book().unresolved, []);
  assert.equal(p.book().fetchedAt, T0 + RETRY_MS);
  assert.ok(!/cached/.test(p.label('average')?.text ?? ''));
});

test('averages are committed and announced before the market calls', async () => {
  const r = rig();
  let seen: string[] = [];
  const p = createPrices(r.deps);
  let changes = 0;
  r.deps.onChange = () => { changes++; seen.push(`${p.book().average.size}/${p.book().jita.size}`); };
  const done = p.ensure([1, 2, 3, 4, 5]);
  await settle();
  assert.equal(p.book().average.size, 5);
  assert.equal(p.book().fetchedAt, T0, 'time set at the average commit');
  assert.ok(changes > 0);
  assert.ok(seen.includes('5/0'), seen.join(' '));
  await finish(r, done);
});

test('loadCache finishing after a fetch committed does not overwrite fresh data', async () => {
  const stale = { v: 1, fetchedAt: T0 - 1000, asOf: null, average: [[1, 999]], jita: [[1, 999]], fallback: [], unresolved: [] };
  const r = rig();
  let release: (v: unknown) => void = () => {};
  r.deps.load = () => new Promise((res) => { release = res; });
  const p = createPrices(r.deps);
  const loading = p.loadCache();
  await p.ensure([1]);
  release(stale);
  await loading;
  assert.equal(p.price(1, 'average').isk, 10);
  assert.equal(p.price(1, 'jita').isk, 11);
  assert.ok(!/cached/.test(p.label('average')?.text ?? ''));
  // Between the average commit and the market calls.
  const r2 = rig();
  let release2: (v: unknown) => void = () => {};
  r2.deps.load = () => new Promise((res) => { release2 = res; });
  const q = createPrices(r2.deps);
  const l2 = q.loadCache();
  const e2 = q.ensure([1, 2, 3, 4, 5]);
  await settle();
  release2(stale);
  await l2;
  assert.equal(q.price(1, 'average').isk, 10);
  await finish(r2, e2);
});

test('a throwing onChange does not strand ids or break the state machine', async () => {
  const r = rig();
  r.deps.onChange = () => { throw new Error('render'); };
  const p = createPrices(r.deps);
  await p.ensure([1, 2]);
  assert.equal(p.status(), 'ok');
  assert.equal(p.price(2, 'jita').isk, 21);
  const n = r.avg().length;
  await p.ensure([1, 2]);
  assert.equal(r.avg().length, n);
});

test('refresh while a refresh is running returns the running promise', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await p.ensure([1]);
  const a = p.refresh([1]);
  const b = p.refresh([1]);
  assert.equal(a, b);
  await a;
  assert.equal(r.avg().length, 2, 'one refresh call, not two');
});

test('a cached fetchedAt in the future is rejected', async () => {
  const cache = { v: 1, fetchedAt: T0 + 1000, asOf: null, average: [[1, 5]], jita: [], fallback: [], unresolved: [] };
  const p = createPrices(rig({ cache }).deps);
  await p.loadCache();
  assert.equal(p.status(), 'none');
});

test('market answer for another type id is no price', async () => {
  const r = rig({ handler: (c) => (c.tool === 'get_average_prices' ? defaultHandler(c) : okResult(c.tool, marketData(777, 5))) });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  assert.deepEqual(p.price(1, 'jita'), { isk: 10, fallback: true });
});

test('hostile average shapes', async () => {
  const price = async (row: unknown) => {
    const r = rig({ handler: (c) => (c.tool === 'get_average_prices' ? okResult(c.tool, { as_of: null, prices: [row], unresolved: [] }) : defaultHandler(c)) });
    const p = createPrices(r.deps);
    await p.ensure([1]);
    return p;
  };
  for (const v of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, -5, 0, null]) {
    const p = await price({ type_id: 1, name: 'x', average_isk: v });
    assert.equal(p.status(), 'ok', String(v));
    assert.equal(p.price(1, 'average').isk, null, String(v));
  }
  const inf = JSON.parse('{"type_id":1,"name":"x","average_isk":1e400}');
  assert.equal((await price(inf)).price(1, 'average').isk, null);
  for (const row of [{ type_id: 1, name: 'x', average_isk: '5' }, 'row', null, 5, [], { type_id: '1', average_isk: 5 }, { type_id: 1.5, average_isk: 5 }]) {
    const p = await price(row);
    assert.equal(p.status(), 'retrying', JSON.stringify(row));
    assert.equal(p.book().average.size, 0);
  }
  // `prices` not an array, `unresolved` of the wrong type: failed call.
  for (const data of [{ prices: 'x', unresolved: [] }, { prices: {}, unresolved: [] }, { prices: [], unresolved: 'x' }, null, 5]) {
    const r = rig({ handler: (c) => okResult(c.tool, data) });
    const p = createPrices(r.deps);
    await p.ensure([1]);
    assert.equal(p.status(), 'retrying', JSON.stringify(data));
  }
  // `unresolved` missing is tolerated.
  const r = rig({ handler: (c) => (c.tool === 'get_average_prices' ? okResult(c.tool, { as_of: '2026-10-31', prices: [{ type_id: 1, name: 'x', average_isk: 4 }] }) : defaultHandler(c)) });
  const p = createPrices(r.deps);
  await p.ensure([1]);
  assert.equal(p.status(), 'ok');
  assert.equal(p.price(1, 'average').isk, 4);
});

// a best-sell call that is only waiting for its paced turn is pending, not unavailable.
test('jitaPending: true from the average commit until the best-sell call answers; a failed call is no longer pending', async () => {
  const r = rig({ handler: (c) => (c.tool === 'get_market_price' && c.arguments.type_id === 2 ? refusal('unavailable') : defaultHandler(c)) });
  const p = createPrices(r.deps);
  const done = p.ensure([1, 2, 3, 4, 5]);
  await settle();
  assert.equal(r.mkt().length, 4);
  assert.deepEqual([1, 2, 3, 4, 5].map((id) => p.jitaPending(id)), [false, false, false, false, true], 'only the id still waiting for its turn');
  assert.deepEqual(p.price(2, 'jita'), { isk: 20, fallback: true }, 'a refused call: the average, flagged, and not pending');
  assert.equal(p.jitaPending(99), false, 'an unknown id');
  await finish(r, done);
  assert.equal(p.jitaPending(5), false);
  assert.deepEqual(p.price(5, 'jita'), { isk: 51, fallback: false });
});

// a wall clock that steps back (NTP, VM resume) must not stall the serial runner for the length of the step.
test('pacing does not stall when the clock steps back', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  const done = p.ensure([1, 2, 3, 4, 5]);
  await settle();
  assert.equal(r.mkt().length, 4, 'four calls, then the pacer waits');
  r.setNow(T0 - 3_600_000); // an hour back
  r.timers.shift()!.fn(); // the waiting timer fires after its 60 s, whatever the wall clock says
  await settle();
  assert.equal(r.mkt().length, 5, 'the fifth call goes at once; calls stamped in the future do not count');
  await done;
  assert.equal(r.timers.length, 0, 'no hour-long timer is left');
});

// the snapshot date follows the answer; a fresh answer without as_of must not keep the cache's date.
test('the first fresh commit resets the cached asOf; an answer without as_of leaves it null', async () => {
  const asOf = Date.UTC(2026, 9, 29);
  const cache = { v: 1, fetchedAt: T0 - 3600_000, asOf, average: [[1, 5]], jita: [[1, 6]], fallback: [], unresolved: [] };
  const r = rig({ cache, handler: (c) => (c.tool === 'get_average_prices' ? okResult(c.tool, averageData([[1, 10]], [], null)) : defaultHandler(c)) });
  const p = createPrices(r.deps);
  await p.loadCache();
  assert.equal(p.book().asOf, asOf);
  await p.ensure([1]);
  assert.equal(p.book().asOf, null);
});

// ---- compressed forms: the best-sell call order --------------------------------------------------------------------------------------------------------

test('compressed pairs: Jita calls go compressed ids first, then minerals, then a raw ore only when its compressed form has no sell', async () => {
  const pairs = new Map([[46317, 62506], [1230, 62516], [45512, 62504]]); // raw -> compressed
  // 62516 has no sell order: Veldspar is then asked; 62506 and 62504 have one: Shining Loparite and Loparite are never asked
  const handler: Handler = (c) => {
    if (c.tool === 'get_average_prices') return defaultHandler(c);
    const id = c.arguments.type_id as number;
    return okResult(c.tool, marketData(id, id === 62516 ? null : id * 10 + 1));
  };
  const r = rig({ handler });
  const p = createPrices(r.deps, pairs);
  // the caller's order: ores, compressed ids, minerals (34 Tritanium, 35 Pyerite)
  await finish(r, p.ensure([46317, 1230, 45512, 62506, 62516, 62504, 34, 35]));
  assert.equal(r.avg().length, 1);
  assert.deepEqual(r.avg()[0]!.arguments.type_ids, [62506, 62516, 62504, 34, 35, 46317, 1230, 45512]); // the average batch holds compressed and raw both
  assert.deepEqual(r.mkt().map((c) => c.arguments.type_id), [62506, 62516, 62504, 34, 35, 1230]);
  assert.equal(p.price(46317, 'jita').isk, 463_170); // Shining Loparite: no call, the average, flagged
  assert.equal(p.price(46317, 'jita').fallback, true);
  assert.equal(p.price(62506, 'jita').isk, 625_061);
  assert.equal(p.price(62506, 'jita').fallback, false);
  assert.equal(p.jitaPending(46317), false);
  assert.equal(p.jitaPending(1230), false);
  assert.equal(p.price(1230, 'jita').isk, 12_301); // asked: its compressed form had no sell
});

test('no pairs: the call order is the caller\'s', async () => {
  const r = rig();
  const p = createPrices(r.deps);
  await finish(r, p.ensure([46317, 62506, 34]));
  assert.deepEqual(r.mkt().map((c) => c.arguments.type_id), [46317, 62506, 34]);
});

test('a raw id whose Jita call is skipped drops its old cached sell: it is a fallback, never a fresh real price, and the cache no longer holds it', async () => {
  const pairs = new Map([[45512, 62504]]);
  const cache = { v: 1, fetchedAt: T0 - 3 * 86_400_000, asOf: null, average: [[45512, 7000]], jita: [[45512, 9000]], fallback: [], unresolved: [] };
  const r = rig({ cache });
  const p = createPrices(r.deps, pairs);
  await p.loadCache();
  assert.deepEqual(p.price(45512, 'jita'), { isk: 9000, fallback: false }); // the cached value, before the fetch
  await finish(r, p.ensure([62504, 45512]));
  assert.deepEqual(r.mkt().map((c) => c.arguments.type_id), [62504]); // raw not asked
  assert.deepEqual(p.price(45512, 'jita'), { isk: 455_120, fallback: true }); // the fresh average, flagged
  assert.equal(p.jitaPending(45512), false);
  const saved = r.saves.at(-1) as { jita: Array<[number, number]>; fallback: number[] };
  assert.equal(saved.jita.some(([id]) => id === 45512), false);
  assert.ok(saved.fallback.includes(45512));
});

test('within one run: a raw id fetched while the compressed form had no sell stops being a real Jita price once a refresh finds a compressed sell', async () => {
  const pairs = new Map([[45512, 62504]]);
  let compressedSell: number | null = null;
  const handler: Handler = (c) => {
    if (c.tool === 'get_average_prices') return defaultHandler(c);
    const id = c.arguments.type_id as number;
    return okResult(c.tool, marketData(id, id === 62504 ? compressedSell : id * 10 + 1));
  };
  const r = rig({ handler });
  const p = createPrices(r.deps, pairs);
  await finish(r, p.ensure([62504, 45512]));
  assert.deepEqual(p.price(45512, 'jita'), { isk: 455_121, fallback: false }); // asked: no compressed sell
  compressedSell = 5000;
  await finish(r, p.refresh([62504, 45512]));
  assert.deepEqual(p.price(62504, 'jita'), { isk: 5000, fallback: false });
  assert.deepEqual(p.price(45512, 'jita'), { isk: 455_120, fallback: true });
});

test('a compressed sell the outlier guard rejects does not skip the raw Jita call', async () => {
  const pairs = new Map([[45512, 62504]]);
  const guard = (_raw: number, _c: number, isk: number): boolean => isk <= 100_000;
  const handler: Handler = (c) => {
    if (c.tool === 'get_average_prices') return defaultHandler(c);
    const id = c.arguments.type_id as number;
    return okResult(c.tool, marketData(id, id === 62504 ? 5_000_000 : 777));
  };
  const r = rig({ handler });
  const p = createPrices(r.deps, pairs, guard);
  await finish(r, p.ensure([62504, 45512]));
  assert.deepEqual(r.mkt().map((c) => c.arguments.type_id), [62504, 45512]);
  assert.deepEqual(p.price(45512, 'jita'), { isk: 777, fallback: false });
  // a sane compressed sell skips it
  const r2 = rig({ handler: (c) => (c.tool === 'get_average_prices' ? defaultHandler(c) : okResult(c.tool, marketData(c.arguments.type_id as number, 50_000))) });
  const q = createPrices(r2.deps, pairs, guard);
  await finish(r2, q.ensure([62504, 45512]));
  assert.deepEqual(r2.mkt().map((c) => c.arguments.type_id), [62504]);
});
