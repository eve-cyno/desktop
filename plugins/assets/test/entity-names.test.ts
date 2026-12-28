// Names of journal, transaction and contract parties (table `entity_name`, kind `names`, with bisecting), end to end
// through the engine on the fake ESI and the real store engine. Virtual time only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { builtinRunners, type Runner } from '../src/sync/runners.js';
import { NAMES_MAX_404, NAMES_RETRY_MS, entityNamesRunner } from '../src/sync/entity-names-run.js';
import { TIMER_S, priorityClass, type JobKind } from '../src/logic/scheduler.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_CONTRACTS, SCOPE_WALLET, type BusinessData } from './fakes/esi.js';
import { HOUR, NOW, contractRow, journalRow, transactionRow } from './fixtures/business.js';
import { pressStart } from './helpers/rig.js';

const ME = 9001;
const ALT = 9002;
const MIN = 60_000;

interface Lookup { at: number; kind: string; characterId: number; ids: number[]; status?: number; run: number }
interface Rig { h: FakeHost; engine: Engine; lookups: Lookup[] }
async function rig(o: { runners: Runner[]; chars?: number[]; business?: Record<number, BusinessData>; seed?: (h: FakeHost) => void }): Promise<Rig> {
  const chars = o.chars ?? [ME, ALT];
  const h = fakeHost({ start: NOW, characters: chars.map(id => ({ id, name: `C${id}` })), esi: { pageSize: 10 } });
  for (const id of chars) h.esi.account(id, { scopes: [SCOPE_WALLET, SCOPE_CONTRACTS], business: o.business?.[id] ?? {} });
  const store = await openStore(h.db);
  await pressStart(h);
  o.seed?.(h);
  const lookups: Lookup[] = [];
  let run = 0; // the number of `names` runs started so far: each lookup is tagged with the run that made it
  const esi: EsiPort = {
    get: p => h.esi.get(p),
    lookup: async p => {
      const l: Lookup = { at: h.clock.now(), kind: p.kind, characterId: p.characterId, ids: [...p.ids], run };
      lookups.push(l);
      const res = await h.esi.lookup(p);
      l.status = res.status;
      return res;
    },
  };
  const engine = new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: o.runners });
  engine.events.on(e => { if (e.type === 'run-start' && e.job.kind === 'names') run++; });
  return { h, engine, lookups };
}
async function advance(r: Rig, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000);
}
const all = (r: Rig, sql: string): Record<string, unknown>[] => (r.h.db.raw.prepare(sql).all() as Record<string, unknown>[]).map(x => ({ ...x }));
const names = (r: Rig): Record<string, unknown>[] =>
  all(r, 'SELECT owner_char_id AS o, entity_id AS id, category AS c, name AS n FROM entity_name ORDER BY owner_char_id, entity_id');
const asked = (r: Rig, from = 0): number[] => r.lookups.filter(l => l.at >= from).flatMap(l => l.ids).sort((a, b) => a - b);
const stateOf = (r: Rig, owner: number, kind: JobKind): Record<string, unknown> => {
  const x = all(r, `SELECT * FROM sync_state WHERE owner_char_id = ${owner} AND kind = '${kind}'`)[0];
  assert.ok(x, `sync_state ${owner} ${kind}`);
  return x;
};

/** Rows straight into the store (host mode): journal parties, a transaction client, contract parties. */
function seedJournal(h: FakeHost, owner: number, id: number, first: number | null, second: number | null): void {
  h.db.raw.prepare(`INSERT INTO journal (owner_char_id, holder_id, division, id, at, ref_type, first_party_id, second_party_id)
    VALUES (?, ?, 1, ?, ?, 'player_trading', ?, ?)`).run(owner, owner, id, NOW - id * MIN, first, second);
}
function seedTxn(h: FakeHost, owner: number, id: number, client: number | null): void {
  h.db.raw.prepare(`INSERT INTO txn (owner_char_id, holder_id, division, id, at, type_id, quantity, unit_price, client_id, is_buy)
    VALUES (?, ?, 1, ?, ?, 34, 1, 5, ?, 0)`).run(owner, owner, id, NOW - id * MIN, client);
}
function seedContract(h: FakeHost, owner: number, id: number, issuer: number | null, assignee: number | null, acceptor: number | null): void {
  h.db.raw.prepare(`INSERT INTO contract (owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, assignee_id, acceptor_id)
    VALUES (?, ?, ?, 'item_exchange', 'outstanding', ?, ?, ?)`).run(owner, owner, id, issuer, assignee, acceptor);
}
function seedName(h: FakeHost, owner: number, id: number, name: string, fetchedAt: number): void {
  h.db.raw.prepare('INSERT INTO entity_name (owner_char_id, entity_id, category, name, fetched_at) VALUES (?, ?, ?, ?, ?)')
    .run(owner, id, name === '' ? '' : 'character', name, fetchedAt);
}
function universe(h: FakeHost, ids: number[], category = 'character'): void {
  for (const id of ids) h.esi.universe(id, `N${id}`, category);
}

// ---- registry
test('registry: names is a character job without a timer, subject = owner, business priority class', () => {
  const x = builtinRunners().find(r => r.kind === 'names');
  assert.ok(x);
  assert.equal(x.scope, 'character');
  assert.equal(x.timerS, null);
  assert.equal(x.subjectOf(77), 77);
  assert.equal(TIMER_S.names, null);
  assert.equal(priorityClass('names', false), 2);
});

// ---- candidates, own ids, owner of each row
test('candidates: the six party columns of the owner, minus own characters, minus ids with a row, minus 0 and NULL; each row is the owner\'s', async () => {
  const r = await rig({
    runners: [entityNamesRunner],
    seed: h => {
      seedJournal(h, ME, 1, ME, 701);             // first party own, second 701
      seedJournal(h, ME, 2, 702, ALT);            // first 702, second own (ALT)
      seedJournal(h, ME, 3, null, 0);             // nothing
      seedTxn(h, ME, 1, 703);
      seedTxn(h, ME, 2, ALT);                     // own client
      seedContract(h, ME, 1, ME, 704, 0);         // issuer own, assignee 704, acceptor 0
      seedContract(h, ME, 2, 705, ALT, 706);      // issuer 705, assignee own, acceptor 706
      seedContract(h, ME, 3, 701, null, null);    // a repeat: asked once
      seedName(h, ME, 707, 'Known', NOW - HOUR);  // already named for ME
      seedJournal(h, ME, 4, 707, 701);
      seedJournal(h, ALT, 1, ALT, 708);           // ALT names 708 and 701
      seedTxn(h, ALT, 1, 701);
      universe(h, [701, 702, 703, 704, 705, 706, 707, 708]);
      h.esi.universe(704, 'Corp 704', 'corporation');
    },
  });
  await r.engine.start();
  await advance(r, 10_000);
  // Own characters are never asked, never stored (their names come from characters.list()).
  assert.ok(!asked(r).includes(ME) && !asked(r).includes(ALT), 'own ids never asked');
  assert.ok(!asked(r).includes(0), 'no zero id');
  assert.ok(!asked(r).includes(707), 'an id with a row is not asked');
  assert.deepEqual(r.lookups.map(l => l.kind), ['universe_names', 'universe_names']);
  // The public call passes the first character of characters.list(), for ALT's job too.
  assert.deepEqual(r.lookups.map(l => l.characterId), [ME, ME]);
  assert.deepEqual(names(r), [
    { o: ME, id: 701, c: 'character', n: 'N701' }, { o: ME, id: 702, c: 'character', n: 'N702' }, { o: ME, id: 703, c: 'character', n: 'N703' },
    { o: ME, id: 704, c: 'corporation', n: 'Corp 704' }, { o: ME, id: 705, c: 'character', n: 'N705' }, { o: ME, id: 706, c: 'character', n: 'N706' },
    { o: ME, id: 707, c: 'character', n: 'Known' },
    { o: ALT, id: 701, c: 'character', n: 'N701' }, { o: ALT, id: 708, c: 'character', n: 'N708' },
  ]);
  assert.equal(stateOf(r, ME, 'names').state, 'ok');
  // Per-owner delete takes every row the owner's data named, and nothing of the other's.
  r.h.db.raw.prepare('DELETE FROM entity_name WHERE owner_char_id = ?').run(ME);
  assert.deepEqual(names(r).map(x => x.id), [701, 708]);
  r.engine.stop();
});

test('own ids: a row naming an own character (stored before it was added) is deleted by the owner\'s next run', async () => {
  const r = await rig({
    runners: [entityNamesRunner],
    seed: h => { seedName(h, ME, ALT, 'Alt before', NOW - HOUR); seedName(h, ME, 701, 'Other', NOW - HOUR); seedJournal(h, ME, 1, ALT, 701); },
  });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(r.lookups, [], 'nothing to ask');
  assert.deepEqual(names(r).map(x => [x.o, x.id]), [[ME, 701]]);
  r.engine.stop();
});

// ---- batching
test('batching: 2 500 new ids are asked in lookups of 1000, 1000 and 500; every id is stored once for the owner', async () => {
  const ids = Array.from({ length: 2500 }, (_, i) => 100_000 + i);
  const r = await rig({ runners: [entityNamesRunner], chars: [ME], seed: h => { ids.forEach((id, i) => seedTxn(h, ME, i + 1, id)); universe(h, ids); } });
  await r.engine.start();
  await advance(r, 20_000);
  assert.deepEqual(r.lookups.map(l => l.ids.length), [1000, 1000, 500]);
  assert.deepEqual(asked(r), ids);
  assert.equal(Number(all(r, `SELECT count(*) AS n FROM entity_name WHERE owner_char_id = ${ME} AND name <> ''`)[0]!.n), 2500);
  r.engine.stop();
});

// ---- 404 bisects
test('a 404 batch bisects down to the bad id; the others are stored, the bad id gets an empty row and is never asked again (spec 6.1: new ids only)', async () => {
  const ids = [801, 802, 803, 804, 805, 806, 807, 808];
  const r = await rig({
    runners: [entityNamesRunner], chars: [ME],
    seed: h => { ids.forEach((id, i) => seedJournal(h, ME, i + 1, id, null)); universe(h, ids.filter(x => x !== 805)); },
  });
  await r.engine.start();
  await advance(r, 10_000);
  assert.deepEqual(r.lookups.map(l => l.ids), [ids, [801, 802, 803, 804], [805, 806, 807, 808], [805, 806], [805], [806], [807, 808]]);
  const rows = names(r);
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.find(x => x.id === 805), { o: ME, id: 805, c: '', n: '' });
  assert.ok(rows.filter(x => x.id !== 805).every(x => x.n === `N${x.id}` && x.c === 'character'));
  assert.equal(stateOf(r, ME, 'names').state, 'ok');
  // The daily runs never ask it again, even when ESI would now resolve it: an id with a row, empty or not, is not a candidate.
  const t1 = r.h.clock.now();
  r.h.esi.universe(805, 'Back', 'corporation');
  await advance(r, 2 * NAMES_RETRY_MS + 2 * MIN);
  assert.ok(Number(stateOf(r, ME, 'names').last_ok_at) > t1 + NAMES_RETRY_MS, 'the daily runs ran');
  assert.deepEqual(r.lookups.filter(l => l.at > t1), []);
  assert.deepEqual(names(r).find(x => x.id === 805), { o: ME, id: 805, c: '', n: '' });
  r.engine.stop();
});

test('ESI error budget: a run makes at most NAMES_MAX_404 failing lookups, leaves the unresolved ids without a row, and later runs finish them', async () => {
  // 40 ids in one batch, every fourth one unknown to ESI: bisecting them all in one run would cost far more than 10 failing lookups.
  const ids = Array.from({ length: 40 }, (_, i) => 900 + i);
  const bad = ids.filter((_, i) => i % 4 === 3);
  const r = await rig({
    runners: [entityNamesRunner], chars: [ME],
    seed: h => { ids.forEach((id, i) => seedTxn(h, ME, i + 1, id)); universe(h, ids.filter(x => !bad.includes(x))); },
  });
  await r.engine.start();
  await advance(r, 3 * HOUR);
  const runs = [...new Set(r.lookups.map(l => l.run))];
  assert.ok(runs.length > 1, `finished over later runs (${runs.length})`);
  for (const n of runs) {
    const failing = r.lookups.filter(l => l.run === n && l.status === 404).length;
    assert.ok(failing <= NAMES_MAX_404, `run ${n}: ${failing} failing lookups`);
  }
  assert.equal(r.lookups.filter(l => l.run === runs[0] && l.status === 404).length, NAMES_MAX_404, 'the first run hits the cap');
  // Every id ends with one row: a name for the good ones, an empty row for the bad ones. A bad id is asked alone once; a good id is named once.
  const rows = names(r);
  assert.deepEqual(rows.map(x => x.id), ids);
  assert.ok(rows.every(x => (bad.includes(Number(x.id)) ? x.n === '' : x.n === `N${x.id}`)));
  for (const b of bad) assert.equal(r.lookups.filter(l => l.ids.length === 1 && l.ids[0] === b).length, 1, `${b} asked alone once`);
  for (const id of ids.filter(x => !bad.includes(x))) {
    assert.equal(r.lookups.filter(l => l.ids.includes(id) && l.status === 200).length, 1, `${id} named once`);
  }
  assert.equal(stateOf(r, ME, 'names').state, 'ok');
  r.engine.stop();
});

test('a lookup answering 503 fails the job (the engine classifies it); nothing is written, no bisecting', async () => {
  const r = await rig({ runners: [entityNamesRunner], chars: [ME], seed: h => { seedJournal(h, ME, 1, 701, 702); universe(h, [701, 702]); } });
  r.h.esi.fault({ path: /^lookup:universe_names$/, times: 1 }, { status: 503 });
  await r.engine.start();
  await advance(r, 10_000);
  assert.equal(r.lookups.length, 1);
  assert.deepEqual(names(r), []);
  const st = stateOf(r, ME, 'names');
  assert.equal(st.state, 'error');
  assert.equal(st.error_code, '503');
  r.engine.stop();
});

// ---- queued after the history runs
/** The issuer corporation the fake contract rows carry (a contract's issuer corporation is a party id too). */
const CORP = 98000001;
const TABLE = { journal: 'journal', transactions: 'txn', contracts: 'contract' } as const;
const HISTORY: { kind: 'journal' | 'transactions' | 'contracts'; wait: number; add: (b: BusinessData, id: number) => BusinessData }[] = [
  { kind: 'journal', wait: HOUR, add: (b, id) => ({ ...b, journal: [journalRow(50, { date: new Date(NOW + 30 * MIN).toISOString(), second_party_id: id }), ...b.journal!] }) },
  { kind: 'transactions', wait: HOUR, add: (b, id) => ({ ...b, transactions: [transactionRow(50, { date: new Date(NOW + 30 * MIN).toISOString(), client_id: id }), ...b.transactions!] }) },
  { kind: 'contracts', wait: 5 * MIN, add: (b, id) => ({ ...b, contracts: [contractRow(50, { acceptor_id: id }), ...b.contracts!] }) },
];
for (const k of HISTORY) {
  test(`queued after a ${k.kind} run that stored new ids, not after one that stored none`, async () => {
    const base: BusinessData = { journal: [journalRow(1, { second_party_id: 701 })], transactions: [transactionRow(1, { client_id: 702 })], contracts: [contractRow(1, { assignee_id: 703 })] };
    const r = await rig({
      runners: builtinRunners().filter(x => x.kind === k.kind || x.kind === 'names'), chars: [ME], business: { [ME]: base },
      seed: h => universe(h, [701, 702, 703, 790, CORP]),
    });
    // The queue check counts only the wrapped kind's own party columns, never the full history of the other kinds.
    const counts: string[] = [];
    const query = r.h.db.query.bind(r.h.db);
    r.h.db.query = async p => { if (/^SELECT count\(\*\)/.test(p.sql) && p.sql.includes('entity_name')) counts.push(p.sql); return query(p); };
    await r.engine.start();
    await advance(r, 30_000);
    const first = asked(r);
    assert.ok(first.length > 0 && first.every(id => [701, 702, 703, CORP].includes(id)), `${k.kind} parties named at start: ${first.join(',')}`);
    const dueAfterFirst = Number(stateOf(r, ME, 'names').next_due_at);
    assert.ok(dueAfterFirst > r.h.clock.now() + 20 * HOUR, 'the names job is not due again soon');
    // Same data: the next history run stores no new id, so names stays put.
    const t1 = r.h.clock.now();
    await advance(r, k.wait + 2 * MIN);
    assert.ok(Number(stateOf(r, ME, k.kind).last_ok_at) > t1, `${k.kind} ran again`);
    assert.deepEqual(asked(r, t1), [], 'no lookup after a run without new ids');
    assert.equal(Number(stateOf(r, ME, 'names').next_due_at), dueAfterFirst, 'not queued');
    // A new party: the next history run stores it and queues names, which asks only it.
    r.h.esi.business(ME, k.add(base, 790));
    const t2 = r.h.clock.now();
    await advance(r, k.wait + 2 * MIN);
    assert.deepEqual(asked(r, t2), [790]);
    assert.deepEqual(names(r).find(x => x.id === 790), { o: ME, id: 790, c: 'character', n: 'N790' });
    assert.ok(counts.length >= 6, `the count ran before and after each ${k.kind} run (${counts.length})`);
    for (const sql of counts) {
      const tables = [...sql.matchAll(/FROM (journal|txn|contract)\b/g)].map(m => m[1]);
      assert.deepEqual([...new Set(tables)], [TABLE[k.kind]], sql);
    }
    r.engine.stop();
  });
}

