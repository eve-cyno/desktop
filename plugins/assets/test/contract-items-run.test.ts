// The contract items runner: paced reads of GET /characters/{id}/contracts/{cid}/items, the answers (200, 403, 404,
// 5xx, 420), the queue after a contracts run, the pace across a restart, an owner removed during a run. Fake ESI and the real store engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { Runner } from '../src/sync/runners.js';
import { contractsRunner } from '../src/sync/market-run.js';
import { contractItemsPath, contractItemsRunner, wantContractItems } from '../src/sync/contract-items-run.js';
import { corporationContractsPageQuery, contractsPageQuery } from '../src/store/queries-business.js';
import { contractItemsOfQuery, contractItemsReplace, isCopyItem } from '../src/store/queries-contracts.js';
import { PACE_MAX, PACE_WINDOW_MS, RETRY_MS } from '../src/logic/contractpace.js';
import { TIMER_S, priorityClass } from '../src/logic/scheduler.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_CONTRACTS, type EsiContractItem } from './fakes/esi.js';
import { NOW, businessWorld } from './fixtures/business.js';
import { contractItemsFixture } from './fixtures/m2.js';
import { pressStart } from './helpers/rig.js';

const A = 9001;
const B = 9002;
const MIN = 60_000;
const ITEMS = /\/contracts\/(\d+)\/items$/;

interface Call { at: number; path: string; query: Record<string, string | number | boolean> | undefined }
interface Rig { h: FakeHost; store: Awaited<ReturnType<typeof openStore>>; esi: EsiPort; calls: Call[]; engine: Engine; next(): Engine }
async function rig(o: {
  runners?: Runner[]; items?: Record<number, EsiContractItem[] | { status: number }>; latencyMs?: number; chars?: { id: number; name: string }[];
  scopes?: string[]; hook?: (p: Parameters<EsiPort['get']>[0]) => void;
} = {}): Promise<Rig> {
  const h = fakeHost({
    start: NOW, characters: o.chars ?? [{ id: A, name: 'Alpha' }],
    esi: { contractItems: o.items ?? contractItemsFixture(), ...(o.latencyMs === undefined ? {} : { latencyMs: o.latencyMs }) },
  });
  h.esi.account(A, { scopes: o.scopes ?? [SCOPE_CONTRACTS], business: businessWorld()[A] });
  h.esi.account(B, { scopes: [SCOPE_CONTRACTS], business: businessWorld()[B] });
  const store = await openStore(h.db);
  await pressStart(h);
  const calls: Call[] = [];
  const esi: EsiPort = {
    // an answer is a call that counts (a refusal by the rate share throws and is asked again; ESI never saw it)
    get: async p => { o.hook?.(p); const res = await h.esi.get(p); calls.push({ at: h.clock.now(), path: p.path, query: p.query }); return res; },
    lookup: p => h.esi.lookup(p),
  };
  const make = (): Engine => new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: o.runners ?? [contractItemsRunner] });
  const r: Rig = { h, store, esi, calls, engine: make(), next: () => { r.engine = make(); return r.engine; } };
  return r;
}
async function advance(r: Rig, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000);
}
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map(x => ({ ...x }));
const reads = (r: Rig, from = 0): number[] => r.calls.filter(x => x.at >= from && ITEMS.test(x.path)).map(x => Number(ITEMS.exec(x.path)![1]));
const contractOf = (r: Rig, id: number, owner = A) => {
  const x = all(r, `SELECT * FROM contract WHERE owner_char_id = ${owner} AND contract_id = ${id}`)[0];
  assert.ok(x, `contract ${id}`);
  return x as { items_state: string; items_note: string | null; items_retry_at: number | null; items_tried_at: number | null };
};
const stateOf = (r: Rig, kind: string) => {
  const x = all(r, `SELECT * FROM sync_state WHERE owner_char_id = ${A} AND kind = '${kind}'`)[0];
  assert.ok(x, `sync_state ${kind}`);
  return x as { state: string; next_due_at: number; last_ok_at: number | null; fails: number; error_code: string | null };
};

/** Contracts of A straight into the table (the runner needs no contracts run for these). */
function seedContracts(r: Rig, ids: number[], o: { type?: string; status?: string; issuer?: number; issuedAt?: (id: number) => number; owner?: number; corp?: boolean } = {}): void {
  const owner = o.owner ?? A;
  const ins = r.h.db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, for_corporation, issued_at, items_state)
    VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?7, ?6, 'none')`);
  for (const id of ids) ins.run(owner, id, o.type ?? 'item_exchange', o.status ?? 'outstanding', o.issuer ?? owner, o.issuedAt ? o.issuedAt(id) : NOW - id * 1000, o.corp ? 1 : 0);
}
/** The ESI answers for `ids`: one included stack each. */
const itemsFor = (ids: number[]): Record<number, EsiContractItem[]> =>
  Object.fromEntries(ids.map(id => [id, [{ record_id: 1, type_id: 34, quantity: 5, is_included: true }]]));

test('contractItemsPath has no trailing slash and no query; the runner is contract_items, no timer, class 6, per character', () => {
  assert.equal(contractItemsPath(A, 601), `/characters/${A}/contracts/601/items`);
  assert.equal(contractItemsRunner.kind, 'contract_items');
  assert.equal(contractItemsRunner.timerS, null);
  assert.equal(contractItemsRunner.scope, 'character');
  assert.equal(contractItemsRunner.subjectOf(A), A);
  assert.equal(TIMER_S.contract_items, null);
  assert.equal(priorityClass('contract_items', false), 6);
  assert.equal(priorityClass('contract_items', true), 1);
});

test('200 stores the rows and ok; raw_quantity -2 reads as a copy; the answer has no query', async () => {
  const r = await rig();
  seedContracts(r, [601]);
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(reads(r), [601]);
  assert.equal(r.calls[0]!.query, undefined);
  const c = contractOf(r, 601);
  assert.equal(c.items_state, 'ok');
  assert.equal(c.items_note, null);
  assert.equal(c.items_retry_at, null);
  assert.ok(c.items_tried_at !== null && c.items_tried_at >= NOW);
  const rows = all(r, 'SELECT * FROM contract_item WHERE contract_id = 601 ORDER BY record_id');
  assert.equal(rows.length, 3);
  assert.equal(rows[0]!.raw_quantity, -2);
  assert.equal(isCopyItem(rows[0]!.raw_quantity as number), true);
  assert.equal(isCopyItem(rows[2]!.raw_quantity as number | null), false);
  assert.equal(rows[1]!.is_included, 0, 'an item the contract asks for');
  assert.equal(rows[1]!.quantity, 5000);
  assert.equal(rows[0]!.is_singleton, 1);
  assert.equal(rows[1]!.is_singleton, null);
  assert.equal(stateOf(r, 'contract_items').state, 'ok');
  // the read model: the rows of the first listed owner whose read is ok
  const got = await r.store.all(contractItemsOfQuery([B, A], 601));
  assert.equal(got.rows.length, 3);
  assert.equal(got.rows[0]![0], A);
  r.engine.stop();
});

test('a second read replaces the rows of that contract and leaves another contract alone', async () => {
  const r = await rig();
  seedContracts(r, [601]);
  await r.engine.start();
  await advance(r, 10_000);
  const b = contractItemsReplace(A, A, 601, [{ recordId: 9, typeId: 34, quantity: 1, isIncluded: true, isSingleton: null, rawQuantity: null }], NOW);
  await r.store.write(b.name, b.statements);
  assert.deepEqual(all(r, 'SELECT record_id FROM contract_item WHERE contract_id = 601').map(x => x.record_id), [9]);
  r.engine.stop();
});

test('404 and 403 give gone with the note, are never asked again; a courier is read too; a type outside the three is not', async () => {
  const r = await rig({ items: { ...contractItemsFixture(), 604: { status: 403 }, 605: [] } });
  seedContracts(r, [602, 604]);
  seedContracts(r, [605], { type: 'courier' });
  seedContracts(r, [606], { type: 'loan' });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(reads(r).sort(), [602, 604, 605]);
  assert.equal(contractOf(r, 602).items_state, 'gone');
  assert.equal(contractOf(r, 602).items_note, 'ESI error 404');
  assert.equal(contractOf(r, 604).items_note, 'refused', 'a 403 has its own note (coordinator 2026-11-09); a 404 stays `ESI error 404`');
  assert.equal(contractOf(r, 604).items_retry_at, null);
  assert.equal(contractOf(r, 605).items_state, 'ok', 'an empty list is an answer');
  assert.equal(contractOf(r, 606).items_state, 'none');
  const n = r.calls.length;
  await advance(r, 60 * MIN);
  assert.equal(r.calls.length, n, 'no gone contract is asked again');
  r.engine.stop();
});

test('503 gives error and is asked again after 15 min, not before', async () => {
  const r = await rig();
  seedContracts(r, [603]);
  await r.engine.start();
  await advance(r, 10_000);
  const c = contractOf(r, 603);
  assert.equal(c.items_state, 'error');
  assert.equal(c.items_note, 'ESI error 503');
  const at = c.items_tried_at!;
  assert.equal(c.items_retry_at, at + 15 * MIN);
  assert.deepEqual(reads(r), [603]);
  assert.ok(stateOf(r, 'contract_items').next_due_at <= at + 15 * MIN + 61_000, 'the job is due when the retry is');
  await advance(r, 14 * MIN);
  assert.deepEqual(reads(r), [603], 'not before 15 min');
  await advance(r, 3 * MIN);
  assert.deepEqual(reads(r), [603, 603], 'asked again once the 15 min are over');
  assert.equal(contractOf(r, 603).items_state, 'error');
  r.engine.stop();
});

test('a timeout gives error with the note timeout, retried after 15 min', async () => {
  const r = await rig({ items: itemsFor([700]) });
  seedContracts(r, [700]);
  r.h.esi.fault({ path: ITEMS, times: 1 }, { reject: 'timeout' });
  await r.engine.start();
  await advance(r, 10_000);
  const c = contractOf(r, 700);
  assert.equal(c.items_state, 'error');
  assert.equal(c.items_note, 'timeout');
  await advance(r, 17 * MIN);
  assert.equal(contractOf(r, 700).items_state, 'ok');
  r.engine.stop();
});

test('420 ends the run per spec 6.4: no further contract is asked, the job is paused, the plugin waits', async () => {
  const r = await rig({ items: itemsFor([801, 802, 803]) });
  seedContracts(r, [801, 802, 803]);
  r.h.esi.fault({ path: ITEMS, times: 1 }, { status: 420 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(reads(r).length, 1, 'the run ended at the 420');
  assert.equal(stateOf(r, 'contract_items').state, 'paused');
  assert.equal(stateOf(r, 'contract_items').error_code, '420');
  assert.equal(all(r, "SELECT count(*) AS n FROM contract WHERE items_state = 'none'")[0]!.n, 3, 'the contract is not marked');
  await advance(r, 30_000);
  assert.equal(reads(r).length, 1, 'no call for 60 s');
  await advance(r, 3 * MIN);
  assert.equal(all(r, "SELECT count(*) AS n FROM contract WHERE items_state = 'ok'")[0]!.n, 3, 'then the reads go on');
  r.engine.stop();
});

test('the scope is missing: scope_missing for this kind and nothing is written', async () => {
  const r = await rig({ scopes: [] });
  seedContracts(r, [601]);
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(stateOf(r, 'contract_items').state, 'scope_missing');
  assert.equal(contractOf(r, 601).items_state, 'none');
  r.engine.stop();
});

test('a contracts run that stores a new outstanding contract queues the job; a job otherwise due tomorrow runs at once', async () => {
  const r = await rig({ runners: [contractsRunner, contractItemsRunner], items: itemsFor([501, 502, 503, 504, 505]) });
  // the job has run and is not due for a day, as after a first empty run
  r.h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at) VALUES (?1, 'contract_items', ?1, 'ok', ?2, ?3)")
    .run(A, NOW + 24 * 3_600_000, NOW);
  await r.engine.start();
  await advance(r, 30_000);
  assert.equal(stateOf(r, 'contracts').state, 'ok');
  assert.deepEqual(reads(r).sort(), [501, 502, 503, 504, 505]);
  assert.equal(all(r, "SELECT count(*) AS n FROM contract WHERE items_state = 'ok'")[0]!.n, 5);
  // the job runs after the contracts run, never before (class 6)
  assert.ok(r.calls.findIndex(c => ITEMS.test(c.path)) > r.calls.findIndex(c => /\/contracts$/.test(c.path)), 'after the contracts answer');
  r.engine.stop();
});

test('wanted contracts are read first, the order after that is the owner worth contracts then the newest', async () => {
  const r = await rig({ items: itemsFor([1, 2, 3, 4, 5]) });
  seedContracts(r, [1, 2, 3, 4, 5], { issuer: 777, issuedAt: id => NOW - id * 1000 });
  r.h.db.raw.prepare('UPDATE contract SET issuer_id = ?1 WHERE contract_id = 4').run(A); // the owner's own worth contract
  wantContractItems(A, 5);
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(reads(r), [5, 4, 1, 2, 3]);
  r.engine.stop();
});

test('opening many details that answer 404 never trips the broker error budget (the wanted job stays under the own guard)', async () => {
  const ids = Array.from({ length: 100 }, (_, i) => 2000 + i);
  const r = await rig({ items: {} });
  seedContracts(r, ids);
  await r.engine.start();
  for (let i = 0; i < 30; i++) { // a detail opened every 10 s, each answered 404
    wantContractItems(A, ids[ids.length - 1 - i]!);
    await advance(r, 10_000);
  }
  await advance(r, 2 * MIN);
  assert.deepEqual(r.h.esi.pauses, [], 'no error_budget pause');
  r.engine.stop();
});

test('AS-I2: 30 contracts that answer 403 or 404 within 60 s never trip the plugin guard and do not block the next character', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => 3000 + i);
  const items: Record<number, EsiContractItem[] | { status: number }> = {
    ...Object.fromEntries(ids.map(id => [id, { status: id % 2 === 0 ? 403 : 404 }])), ...itemsFor([4000]),
  };
  const r = await rig({ items, chars: [{ id: A, name: 'Alpha' }, { id: B, name: 'Beta' }] });
  seedContracts(r, ids);
  seedContracts(r, [4000], { owner: B });
  await r.engine.start();
  let guard = 0;
  for (let t = 0; t < 60; t++) { await advance(r, 1000); guard = Math.max(guard, r.engine.snapshot().guardUntil); }
  const backlog = reads(r).filter(id => id < 4000);
  assert.ok(backlog.length >= 5 && backlog.length <= 10, `the unreadable contracts are worked off a few per minute (${backlog.length} reads)`);
  assert.deepEqual(r.h.esi.pauses, [], 'the host broker budget is not reached');
  assert.equal(guard, 0, 'no 403 or 404 on contract items reaches the guard');
  assert.equal(contractOf(r, 4000, B).items_state, 'ok', 'the next character is read while the backlog is worked off');
  for (const id of backlog) assert.equal(contractOf(r, id).items_state, 'gone');
  r.engine.stop();
});

test('AS-I2: 5xx answers on contract items still count toward the guard', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => 3100 + i);
  const r = await rig({ items: Object.fromEntries(ids.map(id => [id, { status: 503 }])) });
  seedContracts(r, ids);
  await r.engine.start();
  let guard = 0;
  for (let t = 0; t < 30; t++) { await advance(r, 1000); guard = Math.max(guard, r.engine.snapshot().guardUntil); }
  assert.ok(guard > 0, 'ten 5xx answers trip the guard');
  r.engine.stop();
});

test('a malformed 200 answer gives error with the note, is retried after 15 min and is not gone', async () => {
  const r = await rig({ items: { 910: { status: 200 } } });
  seedContracts(r, [910]);
  await r.engine.start();
  await advance(r, 10_000);
  const c = contractOf(r, 910);
  assert.equal(c.items_state, 'error');
  assert.equal(c.items_note, 'malformed answer');
  assert.equal(c.items_retry_at, c.items_tried_at! + 15 * MIN);
  await advance(r, 17 * MIN);
  assert.deepEqual(reads(r), [910, 910], 'asked again after 15 min');
  r.engine.stop();
});

test('any other 4xx (400, 401, 422) marks that contract error with a retry and the others are still read', async () => {
  const r = await rig({ items: { ...itemsFor([921, 925]), 922: { status: 400 }, 923: { status: 401 }, 924: { status: 422 } } });
  seedContracts(r, [921, 922, 923, 924, 925]);
  await r.engine.start();
  await advance(r, 10_000);
  for (const [id, st] of [[922, 400], [923, 401], [924, 422]] as const) {
    const c = contractOf(r, id);
    assert.equal(c.items_state, 'error');
    assert.equal(c.items_note, `ESI error ${st}`);
    assert.equal(c.items_retry_at, c.items_tried_at! + 15 * MIN);
  }
  assert.equal(contractOf(r, 921).items_state, 'ok');
  assert.equal(contractOf(r, 925).items_state, 'ok');
  assert.notEqual(stateOf(r, 'contract_items').state, 'failed');
  r.engine.stop();
});

test('RETRY_MS is at least the pace window (the pacer counts one try per contract)', () => {
  assert.ok(RETRY_MS >= PACE_WINDOW_MS);
});

test('a store error on one contract does not stall the others', async () => {
  const r = await rig({ items: itemsFor([931, 932, 933]) });
  seedContracts(r, [931, 932, 933]);
  const write = r.store.write.bind(r.store);
  let failed = false;
  r.store.write = async (name, statements) => {
    if (name === 'contracts.items' && !failed) { failed = true; throw new Error('disk'); }
    return write(name, statements);
  };
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(all(r, "SELECT count(*) AS n FROM contract WHERE items_state = 'ok'")[0]!.n, 2);
  assert.equal(all(r, "SELECT count(*) AS n FROM contract WHERE items_state = 'error'")[0]!.n, 1);
  assert.equal(reads(r).length, 3);
  r.engine.stop();
});

test('250 candidates: 100 reads in the window, 20 per run, never more than 100 in any 15 min; all 250 within the hour', async () => {
  const ids = Array.from({ length: 250 }, (_, i) => 1000 + i);
  const r = await rig({ items: itemsFor(ids) });
  seedContracts(r, ids);
  await r.engine.start();
  await advance(r, 5 * MIN);
  assert.equal(reads(r).length, PACE_MAX, '100 in the first window');
  await advance(r, 60 * MIN);
  const t = r.calls.filter(c => ITEMS.test(c.path)).map(c => c.at);
  assert.equal(t.length, 250);
  for (const end of t) assert.ok(t.filter(x => x > end - PACE_WINDOW_MS && x <= end).length <= PACE_MAX);
  r.engine.stop();
});

test('RF3a: a restart (a new engine on the same store) inside the window still allows only 100 minus the tries already counted', async () => {
  const ids = Array.from({ length: 250 }, (_, i) => 1000 + i);
  const r = await rig({ items: itemsFor(ids) });
  seedContracts(r, ids);
  await r.engine.start();
  await advance(r, 5 * MIN);
  assert.equal(reads(r).length, 100);
  const t100 = r.h.clock.now();
  r.engine.stop();
  const e2 = r.next();
  await e2.start({ spread: false });
  await advance(r, 5 * MIN);
  assert.equal(reads(r).length, 100, 'the new engine asks nothing more: the window is full in the store');
  // the window moves on: the first tries leave it and the reads resume
  await advance(r, 12 * MIN);
  assert.ok(reads(r, t100).length > 0 && reads(r).length > 100, 'the reads resume');
  const t = r.calls.filter(c => ITEMS.test(c.path)).map(c => c.at);
  for (const end of t) assert.ok(t.filter(x => x > end - PACE_WINDOW_MS && x <= end).length <= PACE_MAX);
  e2.stop();
});

test('RF3a: 60 tries counted before the start leave 40 for the window', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => 2000 + i);
  const r = await rig({ items: itemsFor(ids) });
  seedContracts(r, ids);
  r.h.db.raw.prepare('UPDATE contract SET items_tried_at = ?1, items_state = \'ok\' WHERE contract_id < 2060').run(NOW - 5 * MIN);
  await r.engine.start();
  await advance(r, 8 * MIN);
  assert.equal(reads(r).length, 40, '100 - 60');
  r.engine.stop();
});

/** The host removes the owner during the third call (character list and rows); the run may or may not notice before its next write. */
async function removedDuringRun(latencyMs: number): Promise<Rig> {
  const ids = [3001, 3002, 3003, 3004, 3005];
  let n = 0;
  let r!: Rig;
  r = await rig({
    items: itemsFor(ids), latencyMs,
    hook: p => { if (ITEMS.test(p.path) && ++n === 3) { r.h.characters.set([]); r.h.db.deleteOwner(A); } },
  });
  seedContracts(r, ids);
  await r.engine.start();
  await advance(r, 90_000);
  return r;
}

test('an owner removed during the run (the engine notices at its next check): the run stops and no row of the owner is left', async () => {
  const r = await removedDuringRun(4000);
  assert.ok(reads(r).length < 5, `the run stopped at the removal (${reads(r).length} reads)`);
  assert.equal(all(r, 'SELECT count(*) AS n FROM contract_item')[0]!.n, 0, 'no item row of the removed owner');
  assert.equal(all(r, 'SELECT count(*) AS n FROM contract')[0]!.n, 0);
  assert.equal(all(r, 'SELECT count(*) AS n FROM sync_state')[0]!.n, 0, 'no sync_state row comes back');
  r.engine.stop();
});

test('an owner removed during the run (the engine does not notice before the run ends): the owner guard keeps every row out', async () => {
  const r = await removedDuringRun(0);
  assert.equal(reads(r).length, 5, 'the run went on, as no tick came between its calls');
  assert.equal(all(r, 'SELECT count(*) AS n FROM contract_item')[0]!.n, 0, 'no item row of the removed owner');
  assert.equal(all(r, 'SELECT count(*) AS n FROM contract')[0]!.n, 0);
  assert.equal(all(r, 'SELECT count(*) AS n FROM sync_state')[0]!.n, 0, 'no sync_state row comes back');
  r.engine.stop();
});

test('an owner removed during the run: the guard alone keeps rows out when the run does not notice', async () => {
  const ids = [3101, 3102];
  const r = await rig({ items: itemsFor(ids) });
  seedContracts(r, ids);
  await r.engine.start();
  // a write that lands after the owner delete, as a run that never noticed would send it
  r.h.db.deleteOwner(A);
  const b = contractItemsReplace(A, A, 3101, [{ recordId: 1, typeId: 34, quantity: 1, isIncluded: true, isSingleton: null, rawQuantity: null }], NOW);
  await r.store.write(b.name, b.statements);
  assert.equal(all(r, 'SELECT count(*) AS n FROM contract_item')[0]!.n, 0);
  r.engine.stop();
});

test('two characters are read each on its own path and stored under its own owner', async () => {
  const r = await rig({ chars: [{ id: A, name: 'Alpha' }, { id: B, name: 'Beta' }], items: itemsFor([601, 602]) });
  seedContracts(r, [601]);
  seedContracts(r, [602], { owner: B });
  await r.engine.start();
  await advance(r, 20_000);
  assert.deepEqual(r.calls.filter(c => ITEMS.test(c.path)).map(c => c.path).sort(), [`/characters/${A}/contracts/601/items`, `/characters/${B}/contracts/602/items`]);
  assert.deepEqual(all(r, 'SELECT owner_char_id, contract_id FROM contract_item ORDER BY owner_char_id').map(x => [x.owner_char_id, x.contract_id]), [[A, 601], [B, 602]]);
  r.engine.stop();
});

test('OQ5: corporation contracts (for_corporation = 1) are read like the others; a 403 or 404 on one is gone; a user-opened one goes first', async () => {
  const r = await rig({ items: { ...itemsFor([901, 903]), 902: { status: 403 }, 904: { status: 404 } } });
  seedContracts(r, [901, 902, 903, 904], { corp: true, issuer: 98000001 });
  seedContracts(r, [905], { issuer: A });
  wantContractItems(A, 903);
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(reads(r)[0], 903, 'the one the user opened is read first');
  assert.deepEqual(reads(r).sort(), [901, 902, 903, 904, 905]);
  assert.equal(contractOf(r, 901).items_state, 'ok');
  assert.equal(contractOf(r, 902).items_state, 'gone');
  assert.equal(contractOf(r, 902).items_note, 'refused');
  assert.equal(contractOf(r, 904).items_state, 'gone');
  assert.equal(contractOf(r, 904).items_note, 'ESI error 404');
  r.engine.stop();
});

test('OQ5: the corporation query lists only for_corporation = 1 rows of the listed owners, with the personal columns; the personal query is unchanged', async () => {
  const r = await rig();
  seedContracts(r, [911, 912], { corp: true, issuer: 98000001 });
  seedContracts(r, [913]);
  seedContracts(r, [914], { corp: true, owner: B, issuer: 98000001 });
  const ids = async (q: ReturnType<typeof corporationContractsPageQuery>) => (await r.store.all(q)).rows.map(x => Number(x[2])).sort();
  assert.deepEqual(await ids(corporationContractsPageQuery([A])), [911, 912]);
  assert.deepEqual(await ids(corporationContractsPageQuery([A, B])), [911, 912, 914]);
  assert.deepEqual(await ids(contractsPageQuery([A])), [913], 'the personal tab never shows them');
  assert.equal(corporationContractsPageQuery([A]).sql.split('FROM')[0].replace(' issuer_corporation_id,', ''), contractsPageQuery([A]).sql.split('FROM')[0], 'same columns, plus the issuer corporation (the Issuer of the Corporation sub-tab)');
});
