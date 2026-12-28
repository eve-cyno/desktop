// engine(), the cached engine client: a failed load is not cached (the next call retries), concurrent callers during one load share
// it (one client, one Worker at most), and a failed load leaves no Worker behind. The client module is replaced through the test
// seam; the fake client counts the Workers it starts, as the real client starts its Worker on the first call.
// Asserts compare counts, strings and identity only: never a DOM node with deepEqual.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IndustryClient } from '../../../packages/industry-wasm/src/client.js';
import { engine, setEngineLoaderForTests } from '../src/engine.js';

type Counters = { loads: number; clients: number; liveWorkers: number };

function fakeModule(c: Counters, failLoads: number) {
  class FakeClient {
    private worker = false;
    constructor(readonly opts: { workerUrl: URL; maxResultBytes?: number }) { c.clients++; }
    async info(): Promise<unknown> { if (!this.worker) { this.worker = true; c.liveWorkers++; } return { ok: true }; }
    dispose(): void { if (this.worker) { this.worker = false; c.liveWorkers--; } }
  }
  return async () => {
    c.loads++;
    await Promise.resolve();
    if (c.loads <= failLoads) throw new Error('fake: the engine module failed to load');
    return { IndustryClient: FakeClient as unknown as new (o: { workerUrl: URL; maxResultBytes?: number }) => IndustryClient };
  };
}

test('a failed load is not cached: the next call retries and succeeds', async (t) => {
  const c: Counters = { loads: 0, clients: 0, liveWorkers: 0 };
  setEngineLoaderForTests(fakeModule(c, 1));
  t.after(() => setEngineLoaderForTests());
  await assert.rejects(engine(), /failed to load/);
  const client = await engine();
  assert.equal(c.loads, 2);
  assert.equal(c.clients, 1);
  assert.equal(await engine(), client, 'a successful load is cached');
  assert.equal(c.loads, 2);
});

test('concurrent calls during one load share it: one load, one client, one Worker', async (t) => {
  const c: Counters = { loads: 0, clients: 0, liveWorkers: 0 };
  setEngineLoaderForTests(fakeModule(c, 0));
  t.after(() => setEngineLoaderForTests());
  const [a, b, d] = await Promise.all([engine(), engine(), engine()]);
  assert.equal(a, b);
  assert.equal(a, d);
  assert.equal(c.loads, 1);
  assert.equal(c.clients, 1);
  await Promise.all([a.info(), b.info()]);
  assert.equal(c.liveWorkers, 1);
});

test('concurrent calls during a failed load all fail together, and none leaks a client or a Worker', async (t) => {
  const c: Counters = { loads: 0, clients: 0, liveWorkers: 0 };
  setEngineLoaderForTests(fakeModule(c, 1));
  t.after(() => setEngineLoaderForTests());
  const results = await Promise.allSettled([engine(), engine()]);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 2);
  assert.equal(c.loads, 1);
  assert.equal(c.clients, 0);
  assert.equal(c.liveWorkers, 0);
  const client = await engine();
  await client.info();
  assert.equal(c.clients, 1);
  assert.equal(c.liveWorkers, 1);
});

test('the test seam disposes a cached client, so no Worker outlives a reset', async () => {
  const c: Counters = { loads: 0, clients: 0, liveWorkers: 0 };
  setEngineLoaderForTests(fakeModule(c, 0));
  await (await engine()).info();
  assert.equal(c.liveWorkers, 1);
  setEngineLoaderForTests();
  await new Promise((r) => setImmediate(r));
  assert.equal(c.liveWorkers, 0);
});

test('W1: the client takes an 8 MiB answer, so a split plan of up to 5,000 jobs fits', async (t) => {
  const c: Counters = { loads: 0, clients: 0, liveWorkers: 0 };
  setEngineLoaderForTests(fakeModule(c, 0));
  t.after(() => setEngineLoaderForTests());
  const client = (await engine()) as unknown as { opts: { maxResultBytes?: number } };
  assert.equal(client.opts.maxResultBytes, 8 * 1024 * 1024);
});
