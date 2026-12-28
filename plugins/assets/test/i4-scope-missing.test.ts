// One character lacks the orders scope. The others go on, its other kinds go on, its orders job is `scope_missing` (the input
// of the note `<name> has not allowed reading orders.`), retried every 15 min, and read once the scope is granted. Virtual time only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { contractsRunner, jobsRunner, ordersRunner } from '../src/sync/market-run.js';
import { statusModel, type StatusRow } from '../src/logic/statusline.js';
import type { JobKind } from '../src/logic/scheduler.js';
import type { JobState } from '../src/logic/backoff.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_CONTRACTS, SCOPE_JOBS, SCOPE_ORDERS } from './fakes/esi.js';
import { NOW, businessWorld, contractRow, jobRow, orderRow } from './fixtures/business.js';
import { pressStart } from './helpers/rig.js';

const A = 9001;
const B = 9002;
const MIN = 60_000;

test('I4: B lacks the orders scope -> A and B\'s other kinds go on; B orders is scope_missing (S38 input), retried every 15 min, read once granted', async () => {
  const h = fakeHost({ start: NOW, characters: [{ id: A, name: 'Alpha' }, { id: B, name: 'Beta' }], esi: { pageSize: 10 } });
  const bBusiness = { orders: [orderRow(80)], jobs: [jobRow(81)], contracts: [contractRow(82, { issuer_id: B })] };
  h.esi.account(A, { scopes: [SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS], business: businessWorld()[A]! });
  h.esi.account(B, { scopes: [SCOPE_JOBS, SCOPE_CONTRACTS], business: bBusiness });
  const store = await openStore(h.db);
  await pressStart(h);
  const calls: { at: number; characterId: number; path: string }[] = [];
  const engine = new Engine({
    store, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [ordersRunner, jobsRunner, contractsRunner],
    esi: { get: p => { calls.push({ at: h.clock.now(), characterId: p.characterId, path: p.path }); return h.esi.get(p); }, lookup: p => h.esi.lookup(p) },
  });
  const advance = async (ms: number): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
  const rows = (): StatusRow[] => (h.db.raw.prepare('SELECT * FROM sync_state ORDER BY owner_char_id, kind').all() as Record<string, unknown>[]).map(x => ({
    ownerCharId: Number(x.owner_char_id), kind: x.kind as JobKind, subjectId: Number(x.subject_id), state: x.state as JobState, nextDueAt: Number(x.next_due_at),
    lastOkAt: x.last_ok_at as number | null, lastTryAt: x.last_try_at as number | null, errorCode: x.error_code as string | null, errorNote: x.error_note as string | null,
  }));
  const row = (owner: number, kind: JobKind): StatusRow => rows().find(x => x.ownerCharId === owner && x.kind === kind)!;
  const ordersCalls = (owner: number) => calls.filter(c => c.characterId === owner && /\/orders$/.test(c.path)).length;
  const model = () => statusModel({
    rows: rows(), price: null, names: new Map([[A, 'Alpha'], [B, 'Beta']]), now: h.clock.now(), basis: 'utc', timeZone: 'UTC', staleHours: 6, syncPaused: false,
    cycle: null, running: new Set(), upToDate: null,
  });

  await engine.start();
  await advance(10_000);
  // A goes on in full; B reads what it may.
  for (const kind of ['orders', 'jobs', 'contracts'] as const) assert.equal(row(A, kind).state, 'ok', `A ${kind}`);
  assert.equal(row(B, 'jobs').state, 'ok');
  assert.equal(row(B, 'contracts').state, 'ok');
  assert.equal(Number((h.db.raw.prepare(`SELECT count(*) AS n FROM market_order WHERE owner_char_id = ${A}`).get() as { n: number }).n), 3);
  assert.equal(Number((h.db.raw.prepare(`SELECT count(*) AS n FROM market_order WHERE owner_char_id = ${B}`).get() as { n: number }).n), 0);
  assert.equal(Number((h.db.raw.prepare(`SELECT count(*) AS n FROM industry_job WHERE owner_char_id = ${B}`).get() as { n: number }).n), 1);
  // B's orders: not granted, one kind only (a missing scope is not the character's token), retried in 15 min.
  const bo = row(B, 'orders');
  assert.equal(bo.state, 'scope_missing');
  assert.equal(bo.errorCode, 'not_permitted');
  assert.equal(bo.nextDueAt - bo.lastTryAt!, 15 * MIN);
  // A business scope never granted is a Sync details note only; it is no input of that banner and raises no attention.
  assert.deepEqual(model().attention, []);
  assert.equal(ordersCalls(B), 1);

  // Retried every 15 min while still not granted.
  await advance(15 * MIN + 2 * MIN);
  assert.equal(ordersCalls(B), 2);
  assert.equal(row(B, 'orders').state, 'scope_missing');

  // Granted (re-authorised in Characters): the next retry reads the orders and B stays off the attention list.
  h.esi.account(B, { scopes: [SCOPE_ORDERS, SCOPE_JOBS, SCOPE_CONTRACTS], business: bBusiness });
  await advance(15 * MIN + 2 * MIN);
  assert.equal(ordersCalls(B), 3);
  assert.equal(row(B, 'orders').state, 'ok');
  assert.deepEqual(h.db.raw.prepare(`SELECT order_id, state FROM market_order WHERE owner_char_id = ${B}`).all().map(x => ({ ...(x as object) })), [{ order_id: 80, state: 'open' }]);
  assert.deepEqual(model().attention, []);
  engine.stop();
});
