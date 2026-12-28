// Removal leaves nothing behind. The owned writes (value points, wallet balance, journal, transactions,
// market orders, industry jobs, contracts) carry an owner-exists guard in the same statement: a run or a value point that ends after the host's
// per-owner delete or the removal guard's `owner.delete` writes nothing for that owner. The owner exists while it has a sync_state row (the
// engine seeds one per job before any run; the owner delete takes them all).
// Never pass a big array to assert.deepEqual: compare counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, type Store } from '../src/store/store.js';
import { stageClear, stageCount, stageInsert, swapStatements, type WriteBatch } from '../src/store/queries.js';
import { valuePointWrite, type ValuePointRow } from '../src/store/queries-worth.js';
import { journalUpserts, txnUpserts, walletUpsert, type JournalRow, type TxnRow } from '../src/store/queries-wallet.js';
import { contractUpserts, jobUpserts, ordersReplace, type ContractRec, type JobRec, type OrderRec } from '../src/store/queries-market.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { T0 } from './helpers/rig.js';
import { characterA } from './fixtures/assets.js';
import { stageRows } from './store-util.js';

const A = 9001;
const B = 9002;

const point = (owner: number): ValuePointRow => ({
  ownerCharId: owner, holderKind: 'char', holderId: owner, takenAt: T0, tier: 'hour', itemsIsk: 1, walletIsk: 2, sellOrdersIsk: 0, escrowIsk: 0,
  contractsIsk: 0, items: 1, priced: 1, sellItems: 0, sellPriced: 0, contractItems: 0, contractPriced: 0, nullLines: 0, priceAsOf: T0,
});
const journal = (id: number): JournalRow => ({
  id, at: T0, refType: 'bounty_prizes', amount: 10, balance: 100, description: 'd', reason: null, contextId: null, contextType: null,
  firstPartyId: null, secondPartyId: null, tax: null, taxReceiverId: null,
});
const txn = (id: number): TxnRow => ({
  id, at: T0, typeId: 34, quantity: 1, unitPrice: 5, clientId: null, locationId: null, isBuy: true, isPersonal: true, journalRefId: null,
});
const order = (id: number): OrderRec => ({
  orderId: id, typeId: 34, locationId: 60003760, regionId: null, price: 5, isBuy: false, volumeRemain: 1, volumeTotal: 1, minVolume: null, range: null,
  duration: 90, issuedAt: T0, escrow: null, isCorporation: false,
});
const job = (id: number): JobRec => ({
  jobId: id, activityId: 1, status: 'active', blueprintId: null, blueprintTypeId: null, blueprintLocationId: null, outputLocationId: null, facilityId: null,
  stationId: null, installerId: null, runs: 1, licensedRuns: null, productTypeId: null, cost: null, probability: null, startAt: T0, endAt: null,
  pauseAt: null, completedAt: null, successfulRuns: null,
});
const contract = (id: number): ContractRec => ({
  contractId: id, type: 'item_exchange', status: 'outstanding', availability: 'personal', issuerId: null, issuerCorporationId: null, assigneeId: null,
  acceptorId: null, forCorporation: false, issuedAt: T0, expiresAt: null, acceptedAt: null, completedAt: null, price: 1, reward: null, collateral: null,
  buyout: null, volume: null, title: null, startLocationId: null, endLocationId: null, daysToComplete: null,
});

/** Every owned write of `owner`, by the table it fills. Each table has its own entry, so a guard dropped from one write fails that table only. */
const writes = (owner: number): [string, WriteBatch[]][] => [
  ['value_point', [valuePointWrite(point(owner))]],
  ['wallet', [walletUpsert(owner, 1000, T0)]],
  ['journal', journalUpserts(owner, [journal(1), journal(2)])],
  ['txn', txnUpserts(owner, [txn(1), txn(2)], 1)],
  ['market_order', [ordersReplace(owner, [order(1), order(2)], T0)]],
  ['industry_job', jobUpserts(owner, [job(1), job(2)])],
  ['contract', contractUpserts(owner, [contract(1), contract(2)])],
];

const count = (h: FakeHost, table: string, owner: number): number =>
  Number((h.db.raw.prepare(`SELECT count(*) AS n FROM ${table} WHERE owner_char_id = ?`).get(owner) as { n: number | bigint }).n);
const seedOwner = (h: FakeHost, owner: number): void => {
  h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (?, 'assets', ?, 'never', 0)").run(owner, owner);
};
async function writeAll(store: Store, batches: WriteBatch[]): Promise<void> {
  for (const b of batches) await store.write(b.name, b.statements);
}
async function rig(): Promise<{ h: FakeHost; store: Store }> {
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Aria Vex' }, { id: B, name: 'Borin Kade' }] });
  return { h, store: await openStore(h.db) };
}

test('an owner with a sync_state row: every P2 owned write lands, and a second one upserts the same rows', async () => {
  const { h, store } = await rig();
  seedOwner(h, A);
  for (let round = 0; round < 2; round++) {
    for (const [table, batches] of writes(A)) {
      await writeAll(store, batches);
      assert.equal(count(h, table, A), table === 'value_point' || table === 'wallet' ? 1 : 2, `${table}: rows of A (round ${round})`);
    }
  }
});

test('the host deletes an owner (H7), then a write of that owner lands: no row of it comes back, the other owner keeps its rows', async () => {
  const { h, store } = await rig();
  seedOwner(h, A);
  seedOwner(h, B);
  for (const [, batches] of writes(A)) await writeAll(store, batches);
  for (const [, batches] of writes(B)) await writeAll(store, batches);
  h.db.deleteOwner(A);
  for (const [table, batches] of writes(A)) {
    await writeAll(store, batches);
    assert.equal(count(h, table, A), 0, `${table}: a late write of a deleted owner writes nothing`);
    assert.ok(count(h, table, B) > 0, `${table}: the other owner keeps its rows`);
  }
});

test('an owner that never had a sync_state row (removed before its first run was seeded) gets no row either', async () => {
  const { h, store } = await rig();
  for (const [table, batches] of writes(A)) {
    await writeAll(store, batches);
    assert.equal(count(h, table, A), 0, `${table}: no owner, no row`);
  }
});

// ---- the swap. The host's owner delete can land before the run's first stage write: the stage clear and the page inserts then
// stage the deleted owner's rows, the count matches and SWAP_GUARD_SQL passes. Both `INSERT INTO asset … SELECT` of the swap carry the owner guard.
async function stageAndSwap(store: Store, owner: number): Promise<void> {
  const RUN = T0 + 1;
  const hand = characterA();
  // two items that hold each other (a cycle) never hang below a root: they reach `asset` through the swap's second insert, as 'unknown' roots
  const cycle = [
    { ...hand[0]!, item_id: 990_000_001, location_id: 990_000_002, location_type: 'item' as const },
    { ...hand[0]!, item_id: 990_000_002, location_id: 990_000_001, location_type: 'item' as const },
  ];
  const rows = stageRows([...hand, ...cycle], owner, owner, RUN);
  await writeAll(store, [stageClear(owner, owner), stageInsert(rows)]);
  const staged = Number((await store.all(stageCount(owner, RUN, owner))).rows[0]?.[0]);
  assert.equal(staged, rows.length, 'precondition: the run staged every row it read');
  await writeAll(store, [swapStatements(owner, owner, RUN, { at: T0 + 2, dataAsOf: T0, pages: 1, etag: 'e', nextDueAt: T0 + 3_600_000, rows: staged, cursor: null })]);
}

test('review S: a swap of an owner with a sync_state row writes the tree and the unknown roots (both inserts)', async () => {
  const { h, store } = await rig();
  seedOwner(h, A);
  await stageAndSwap(store, A);
  assert.equal(count(h, 'asset', A), characterA().length + 2);
  assert.equal(Number((h.db.raw.prepare("SELECT count(*) AS n FROM asset WHERE owner_char_id = ? AND root_type = 'unknown' AND item_id >= 990000001").get(A) as { n: number }).n), 2,
    'precondition: the cycle came in through the second insert');
});

test('review S: the host deletes an owner (H7) before its run\'s first stage write: the swap brings no asset row of it back and leaves no stage row', async () => {
  const { h, store } = await rig();
  seedOwner(h, A);
  seedOwner(h, B);
  await stageAndSwap(store, B);
  h.db.deleteOwner(A);
  await stageAndSwap(store, A);
  assert.equal(count(h, 'asset', A), 0, 'no asset row of the deleted owner, from either insert');
  assert.equal(count(h, 'asset_stage', A), 0, 'the swap emptied its stage');
  assert.equal(count(h, 'sync_state', A), 0, 'the swap wrote no sync_state row');
  assert.equal(count(h, 'asset', B), characterA().length + 2, 'the other owner keeps its rows');
});
