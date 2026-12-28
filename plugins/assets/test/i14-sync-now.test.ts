// Sync now right after a sync. Jobs tried less than 60 s ago are skipped; the rest are answered from cache with no new ESI request;
// the cycle ends "up to date" with the earliest asset next due time (Up to date. ESI's next asset update is due about <time>.).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { builtinRunners } from '../src/sync/runners.js';
import type { EngineEvent } from '../src/sync/events.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { handFixture } from './fixtures/assets.js';
import { SpyEsi, T0, pressStart, testPack } from './helpers/rig.js';

const A = 1, B = 2, C = 3;
interface Sync { owner_char_id: number; kind: string; state: string; next_due_at: number; last_try_at: number | null; last_ok_at: number | null }

test('I14: Sync now after a sync: fresh jobs skipped, the rest answered from cache without an ESI request, S36 up to date', async () => {
  const fx = handFixture(20, 64);
  const h = fakeHost({ start: T0, characters: [A, B, C].map(id => ({ id, name: `C${id}` })), esi: { pageSize: 20 } });
  for (const [id, list] of [[A, fx.A], [B, fx.B], [C, fx.C]] as const) h.esi.account(id, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: list as EsiAssetRow[] });
  h.esi.structure(1020000000001, { name: 'Keepstar', access: 'ok' });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const pack = testPack();
  const store = await openStore(h.db);
  const spy = new SpyEsi(h);
  // The asset cycle's kinds only: the business kinds keep timers of their own (wallet 120 s) and would call ESI inside the windows checked below.
  const runners = builtinRunners().filter(r => ['assets', 'asset_names', 'structures', 'prices'].includes(r.kind));
  const engine = new Engine({ store, esi: spy, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => pack, runners });
  const events: EngineEvent[] = [];
  engine.events.on(e => events.push(e));
  await pressStart(h);
  await engine.start({ spread: false });
  const rows = (): Sync[] => h.db.raw.prepare('SELECT * FROM sync_state ORDER BY owner_char_id, kind').all() as unknown as Sync[];
  const row = (owner: number, kind: string): Sync => rows().find(r => r.owner_char_id === owner && r.kind === kind)!;
  const run = async (ms: number): Promise<void> => { for (let t = 0; t < ms; t += 500) await h.clock.advance(500); };
  const idle = (): boolean => engine.snapshot().running === 0 && engine.snapshot().cycle === null;
  // B's 64 pages end at the broker share with its credits spent: B's names lookup (queued by the swap) is refused once and asked again 10 s later.
  // That is still the first sync: wait for every names job to be newer than its swap.
  const synced = (): boolean => events.some(e => e.type === 'cycle-end') && idle()
    && rows().every(r => r.kind !== 'asset_names' || r.last_ok_at! >= row(r.owner_char_id, 'assets').last_ok_at!);
  for (let t = 0; t < 10 * 60_000 && !synced(); t += 500) await h.clock.advance(500);
  assert.ok(idle() && events.some(e => e.type === 'cycle-end'), 'the first sync ended');
  assert.ok(rows().every(r => r.state === 'ok'));
  const swaps = h.db.writes.filter(w => w.name === 'assets.swap').length;
  assert.equal(swaps, 3);

  // ---- right after the sync: every job was tried less than 60 s ago
  const nowFresh = h.clock.now();
  assert.ok(rows().every(r => r.last_try_at === null || nowFresh - r.last_try_at <= 60_000), 'the whole first sync took less than a minute');
  const calls0 = spy.calls.length;
  assert.equal(await engine.syncNow(), 0, 'no job is old enough');
  await run(30_000);
  assert.equal(spy.calls.length, calls0, 'and nothing is called');

  // ---- 70 s after the start: A is older than 60 s; B (64 pages at the broker share) and C (run after B) are not
  await run(T0 + 70_000 - h.clock.now());
  const now2 = h.clock.now();
  const age = (o: number, k: string): number => now2 - row(o, k).last_try_at!;
  assert.ok(age(A, 'assets') > 60_000, 'A is old');
  assert.ok(age(B, 'assets') <= 60_000 && age(C, 'assets') <= 60_000, 'B and C are young');
  const priceTry = (h.db.raw.prepare('SELECT last_try_at FROM price_book WHERE id = 1').get() as { last_try_at: number }).last_try_at;
  const old = [...rows().map(r => r.last_try_at), priceTry].filter(t => now2 - t! > 60_000); // the price job is a job too (price_book)
  const requests0 = h.esi.requests.length, hits0 = h.esi.cacheHits, callsA = spy.calls.length;
  const bTry = row(B, 'assets').last_try_at, cTry = row(C, 'assets').last_try_at;
  events.length = 0;
  assert.equal(await engine.syncNow(), old.length, 'only the old jobs are marked');
  await run(40_000);
  assert.equal(h.esi.requests.length, requests0, 'no new ESI request: every answer came from the cache');
  assert.ok(h.esi.cacheHits > hits0, 'the asset pages and the price book were cache hits');
  const asked = spy.calls.slice(callsA).filter(c => /assets/.test(c.path));
  // Every run reads all N pages (a change may touch any page alone); here every one is a cache hit
  assert.deepEqual(asked.map(c => c.characterId), [A, A], 'the two pages of A only; B and C were skipped');
  assert.equal((h.db.raw.prepare("SELECT pages FROM sync_state WHERE kind = 'assets' AND owner_char_id = ?").get(A) as { pages: number }).pages, 2);
  assert.equal(row(B, 'assets').last_try_at, bTry, 'B was not tried');
  assert.equal(row(C, 'assets').last_try_at, cTry, 'C was not tried');
  assert.ok(row(A, 'assets').last_try_at! >= now2);
  assert.equal(h.db.writes.filter(w => w.name === 'assets.unchanged').length, 1);
  assert.equal(h.db.writes.filter(w => w.name === 'assets.swap').length, swaps, 'no new swap');
  const end1 = events.find((e): e is Extract<EngineEvent, { type: 'cycle-end' }> => e.type === 'cycle-end')!;
  assert.ok(end1, 'the cycle ended');
  assert.deepEqual([end1.characters, end1.updated, end1.upToDate], [1, 1, true]);

  // ---- B is old enough now: the rest is answered the same way, and the line reads "Up to date"
  await run(Math.max(0, cTry! + 61_000 - h.clock.now()));
  events.length = 0;
  const callsB = spy.calls.length;
  assert.ok((await engine.syncNow()) >= 1);
  await run(120_000); // B reads its 64 cached pages at the broker's share rate
  assert.equal(h.esi.requests.length, requests0, 'still no new ESI request');
  const askedB = spy.calls.slice(callsB).filter(c => /assets/.test(c.path)).map(c => c.characterId);
  assert.deepEqual([...new Set(askedB)].sort(), [B, C], 'the pages of B and C');
  assert.equal(askedB.filter(id => id === C).length, 1, 'C has one page');
  assert.ok(askedB.filter(id => id === B).length >= 64, 'every page of B (share refusals asked again)');
  const end2 = events.find((e): e is Extract<EngineEvent, { type: 'cycle-end' }> => e.type === 'cycle-end')!;
  assert.equal(end2.upToDate, true, 'Up to date.');
  assert.equal(end2.nextAssetDueAt, Math.min(...rows().filter(r => r.kind === 'assets').map(r => r.next_due_at)), "ESI's next asset update is due about <time>");
  assert.ok(end2.nextAssetDueAt! > h.clock.now());
  engine.stop();
});
