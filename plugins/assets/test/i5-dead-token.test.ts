// A dead token (`unavailable`, "re-authorization needed"). The stored orders, jobs and contracts are kept (no order turns
// gone), every kind of the character is `reauth`, retried every 15 min; once the token works again every kind is read. Virtual time only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { contractsRunner, jobsRunner, ordersRunner } from '../src/sync/market-run.js';
import type { JobKind } from '../src/logic/scheduler.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_CONTRACTS, SCOPE_JOBS, SCOPE_ORDERS, type BusinessData } from './fakes/esi.js';
import { NOW, businessWorld, contractRows } from './fixtures/business.js';
import { pressStart } from './helpers/rig.js';

const A = 9001;
const MIN = 60_000;
const SCOPES = [SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS];
const KINDS: JobKind[] = ['contracts', 'jobs', 'orders'];

async function boot(business: BusinessData): Promise<{ h: FakeHost; engine: Engine; calls: { at: number; path: string }[] }> {
  const h = fakeHost({ start: NOW, characters: [{ id: A, name: 'Alpha' }], esi: { pageSize: 10 } });
  h.esi.account(A, { scopes: SCOPES, business });
  const store = await openStore(h.db);
  await pressStart(h);
  const calls: { at: number; path: string }[] = [];
  const engine = new Engine({
    store, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [ordersRunner, jobsRunner, contractsRunner],
    esi: { get: p => { calls.push({ at: h.clock.now(), path: p.path }); return h.esi.get(p); }, lookup: p => h.esi.lookup(p) },
  });
  return { h, engine, calls };
}
const advance = async (h: FakeHost, ms: number): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
const states = (h: FakeHost) => h.db.raw.prepare(`SELECT kind, state, error_code FROM sync_state WHERE owner_char_id = ${A} ORDER BY kind`).all().map(x => ({ ...(x as object) }));
const data = (h: FakeHost) => ({
  orders: h.db.raw.prepare('SELECT order_id, state FROM market_order ORDER BY order_id').all().map(x => ({ ...(x as object) })),
  jobs: Number((h.db.raw.prepare('SELECT count(*) AS n FROM industry_job').get() as { n: number }).n),
  contracts: Number((h.db.raw.prepare('SELECT count(*) AS n FROM contract').get() as { n: number }).n),
});

test('I5: the token dies -> data kept, every kind reauth, retried every 15 min; a working token reads every kind again', async () => {
  const world = businessWorld()[A]!;
  const { h, engine, calls } = await boot(world);
  await engine.start();
  await advance(h, 10_000);
  const kept = data(h);
  assert.deepEqual(kept.orders.map(x => (x as { state: string }).state), ['open', 'open', 'open']);
  assert.equal(kept.jobs, 4);
  assert.equal(kept.contracts, 5);

  // The token dies and the orders list empties: a failed read must not take the stored orders for gone.
  h.esi.account(A, { scopes: SCOPES, token: 'dead', business: { ...world, orders: [] } });
  await advance(h, 7 * MIN); // jobs and contracts are due after 5 min
  assert.deepEqual(states(h), KINDS.map(kind => ({ kind, state: 'reauth', error_code: 'unavailable' })));
  assert.deepEqual(data(h), kept);
  const t1 = h.clock.now();
  await advance(h, 16 * MIN);
  assert.ok(calls.filter(c => c.at >= t1).length >= 1, 'retried within 15 min (one share token, no ESI request)');
  assert.deepEqual(states(h).map(x => (x as { state: string }).state), ['reauth', 'reauth', 'reauth']);

  // Re-authorised: the next retry succeeds and wakes the other kinds.
  h.esi.account(A, { scopes: SCOPES, business: world });
  await advance(h, 17 * MIN);
  assert.deepEqual(states(h), KINDS.map(kind => ({ kind, state: 'ok', error_code: null })));
  assert.deepEqual(data(h), kept);
  engine.stop();
});

test('I5: the token dies between contracts pages -> page 1 kept, every kind reauth (not incomplete)', async () => {
  const { h, engine } = await boot({ ...businessWorld()[A]!, contracts: contractRows(25) });
  h.esi.fault({ path: /\/contracts$/, page: 2, times: 1 }, { reject: 'unavailable', message: 're-authorization needed' });
  await engine.start();
  await advance(h, 10_000);
  assert.equal(data(h).contracts, 10, 'page 1 stays');
  const rows = h.db.raw.prepare(`SELECT kind, state, error_code, error_note, next_due_at - last_try_at AS wait FROM sync_state WHERE owner_char_id = ${A} AND kind = 'contracts'`).all();
  assert.deepEqual(rows.map(x => ({ ...(x as object) })), [{ kind: 'contracts', state: 'reauth', error_code: 'unavailable', error_note: null, wait: 15 * MIN }]);
  assert.deepEqual(states(h).map(x => (x as { state: string }).state), ['reauth', 'reauth', 'reauth']);
  engine.stop();
});
