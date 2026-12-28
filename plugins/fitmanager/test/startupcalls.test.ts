// A page start over a 250-fit library makes a bounded number of host calls (the host's bucket is 100 a second for the whole plugin, logic/budget.ts). Measured before the change:
// 15 `db.query` in the first tick and 22 in the first 250 ms, of which the counts (five statements) were read twice (reload, then tree.init). Now: one counts statement, read once.
// This pins the count of the store's reads, so a regression (a per-row read, a doubled load) is caught, and that the reads go through the budget (HostDeps.pace).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, type AppDeps } from '../src/app/app.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { limitEngine } from '../src/engine/client.js';
import { createHostBudget, STARTUP_KEEP } from '../src/logic/budget.js';
import { createHostStore } from '../src/store/hoststore.js';
import { manualClock } from './clock.js';
import { fakeCharacters, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from './fakes.js';
import { createFakeHostStore } from './fakehoststore.js';
import { body as mkBody, row as mkRow } from './storefixtures.js';

async function startup(o: { startTokens: number }) {
  const clock = manualClock(); const rec = recorder();
  const fh = createFakeHostStore({ clock: { now: clock.now, sleep: async (ms) => { await clock.advance(ms); } } });
  const base = createFakeEngine();
  const fit = (await base.parse('[Rifter, X]\n1MN Afterburner II\n')).fits[0]!.fit;
  const hashVersion = (await base.info()).hashVersion;
  await fh.store.open();
  await fh.store.put(Array.from({ length: 250 }, (_, i) => ({ row: mkRow({ id: `fit-${i}`, hash: `h-${i}`, hashVersion, name: `B ${String(i).padStart(3, '0')}`, provenance: { source: 'local', ref: { kind: 'local', id: `fit-${i}` } } }), body: mkBody(`fit-${i}`, `B ${i}`, fit), owner: null, names: ['x'] })));
  const budget = createHostBudget({ now: clock.now, sleep: (ms) => clock.advance(ms), startTokens: o.startTokens });
  const queries: string[] = [];
  const db = { ...fh.db, query: (p: { sql: string }) => { queries.push(p.sql.replace(/\s+/g, ' ').slice(0, 90)); return fh.db.query(p as never); } } as typeof fh.db;
  const store = createHostStore({ db, sleep: async () => undefined, pace: () => budget.room(1, STARTUP_KEEP) });
  let n = 0;
  const deps: AppDeps = {
    engine: limitEngine(base, { budget }), budget, async openStore() { return store; }, characters: fakeCharacters([], rec), files: fakeFiles(clock, rec), storage: fakeStorage(rec),
    settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock, online: () => true, copy: () => true, now: () => new Date(clock.now()), newId: () => `id-${++n}`, formatTime: () => '14:02',
  };
  return { app: createApp(deps), queries, budget, clock };
}

test('SC-1: a start over 250 fits reads the store at most 20 times in the first tick, the counts once, and nothing per row', async () => {
  const k = await startup({ startTokens: 100 });
  await k.app.start();
  const first = k.queries.length;
  await k.clock.advance(250);
  assert.ok(first <= 20, `${first} reads in the first tick: ${JSON.stringify(k.queries)}`);
  assert.ok(k.queries.length <= 20, `${k.queries.length} reads in the first 250 ms`);
  assert.equal(k.queries.filter((q) => /GROUP BY/.test(q)).length, 1, 'one counts statement for the whole start');
  assert.equal(k.queries.filter((q) => /FROM bodies/.test(q)).length, 0, 'no body is read at the start');
});

test('SC-2: the start reads wait for the reserve in the host bucket (an emptied bucket is not spent to zero by them)', async () => {
  const k = await startup({ startTokens: 0 });
  let low = 100;
  const note = k.budget.note.bind(k.budget);
  k.budget.note = () => { note(); low = Math.min(low, k.budget.tokens()); };
  await k.app.start();
  await k.clock.advance(250);
  assert.ok(k.queries.length > 0);
  assert.ok(low >= STARTUP_KEEP - 1, `the bucket estimate fell to ${low.toFixed(1)}`);
});
