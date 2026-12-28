// B-PRICE parity: lineCost against the real engine. A plan with prices is run on the engine (the oracle's plan-assignment-unit request, as
// test/track-live-engine.test.ts takes its cases) and every `buyList[i].cost` is compared with `lineCost` over the same entry and quantity:
// ladder walk, top of book, a short ladder, a rest, and a price of no worth. Skips when the engine dist is not built.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lineCost } from '../src/prices/linecost.js';
import type { PriceEntry } from '../src/prices/entry.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Helper = any;

test('B-PRICE: lineCost equals the engine\'s buyList cost for every line, top of book, short and rest lines included', { timeout: 900_000 }, async (t) => {
  const h: Helper = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist() !== '' || h.missingData() !== '') { t.skip('no engine dist or data pin'); return; }
  const line = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith('{"id":"plan-assignment-unit"'))!;
  const params = (JSON.parse(line) as { params: Record<string, unknown> }).params;
  const { client } = await h.realClient();
  try {
    const bare = await client.plan(params) as { buyList: Array<{ typeId: number; quantity: number; cost?: number }> };
    assert.ok(bare.buyList.length >= 4, 'the case buys at least four types');
    // One entry shape per type, cycling: a ladder that covers, a short ladder, top of book, a ladder with a rest, a ladder with a rest that is short too.
    const shapes: Array<(q: bigint) => PriceEntry> = [
      (q) => ({ unit: 100n, ladder: [{ price: 300n, qty: q, orderId: 5n }, { price: 100n, qty: q / 2n + 1n, orderId: 9n }], source: 'depth' }),
      (q) => ({ unit: 100n, ladder: [{ price: 100n, qty: q / 3n + 1n, orderId: 9n }, { price: 250n, qty: 1n, orderId: 2n }], source: 'depth' }),
      () => ({ unit: 1234n, source: 'top' }),
      (q) => ({ unit: 100n, ladder: [{ price: 100n, qty: q / 2n + 1n, orderId: 9n }], rest: { unit: 120n, ladder: [{ price: 120n, qty: q, orderId: 1n }], source: 'depth' }, source: 'depth' }),
      () => ({ unit: 100n, ladder: [{ price: 100n, qty: 1n, orderId: 9n }], rest: { unit: 120n, ladder: [{ price: 120n, qty: 1n, orderId: 1n }, { price: 125n, qty: 1n, orderId: 2n }], source: 'depth' }, source: 'depth' }),
      () => ({ unit: 0n, source: 'top' }),
    ];
    const entries = new Map<number, PriceEntry>();
    bare.buyList.forEach((b, i) => entries.set(b.typeId, shapes[i % shapes.length]!(BigInt(b.quantity))));
    const priced = await client.plan({ ...params, snapshots: { ...(params.snapshots as object), prices: Object.fromEntries([...entries].map(([k, v]) => [k, v])) } }) as typeof bare;
    let compared = 0;
    for (const b of priced.buyList) {
      const mine = lineCost(entries.get(b.typeId)!, BigInt(b.quantity));
      if (b.cost === undefined) assert.equal(mine.cost, null, `type ${b.typeId}: the engine leaves the cost out`);
      else { assert.equal(mine.cost, BigInt(b.cost), `type ${b.typeId} cost`); compared++; }
    }
    assert.ok(compared >= 4, `compared ${compared} priced lines`);
  } finally {
    client.dispose();
  }
});
