// A lost scope or a lost token is the character's state wherever the run meets it: asset page 1 (the engine persists it), page 3 or the last page
// (the runner persists it), a structure lookup, a names lookup. The state written to sync_state is the classified one (scope_missing, reauth), never
// `incomplete` with a page note; a lost token reaches every kind of the character; the old rows stay and the stage is cleared.
// Whole engine over the fake ESI broker and the fake store, on the virtual clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent, JobId } from '../src/sync/events.js';
import { builtinRunners, structuresRunner, type EsiCalls, type RunContext, type SyncRow } from '../src/sync/runners.js';
import { EventBus } from '../src/sync/events.js';
import type { JobKind } from '../src/logic/scheduler.js';
import { LookupWindow } from '../src/logic/structures.js';
import type { EsiPort } from '../src/ports.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { handFixture } from './fixtures/assets.js';
import { pressStart, T0, testPack } from './helpers/rig.js';
import { assetHash, stageCountRaw } from './store-util.js';

const MIN = 60_000;
interface Row { owner_char_id: number; kind: string; subject_id: number; state: string; next_due_at: number; last_try_at: number | null; last_ok_at: number | null; fails: number; error_code: string | null; error_note: string | null }
const rowsOf = (h: FakeHost, owner: number): Row[] => h.db.raw.prepare('SELECT * FROM sync_state WHERE owner_char_id = ? ORDER BY kind').all(owner) as unknown as Row[];
const rowOf = (h: FakeHost, owner: number, kind: JobKind): Row => rowsOf(h, owner).find(r => r.kind === kind)!;
const jobOf = (owner: number, kind: JobKind): JobId => ({ ownerCharId: owner, kind, subjectId: kind === 'structures' ? 0 : owner });
const kindsOf = (...kinds: JobKind[]) => builtinRunners().filter(r => kinds.includes(r.kind));

const SCOPE_LOSS = { reject: 'not_permitted', message: `character 1 has not granted ${SCOPE_ASSETS}; re-authorise it` } as const;
const TOKEN_LOSS = { reject: 'unavailable', message: 're-authorization needed' } as const;

// ---- asset pages: 1, 3 and the last one (64), scope and token

async function syncedEngine() {
  const B = handFixture(20, 64).B as EsiAssetRow[];
  assert.equal(Math.ceil(B.length / 20), 64);
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'B' }], esi: { pageSize: 20, cacheAgeMs: 60_000 } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: B });
  const store = await openStore(h.db);
  await pressStart(h);
  const engine = new Engine({
    store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: kindsOf('assets', 'asset_names', 'structures'), pack: async () => testPack(),
  });
  const events: EngineEvent[] = [];
  engine.events.on(e => events.push(e));
  await engine.start({ spread: false });
  const settled = (): boolean => engine.snapshot().running === 0 && engine.snapshot().cycle === null && rowsOf(h, 1).length === 3 && rowsOf(h, 1).every(r => r.state === 'ok');
  for (let t = 0; t < 20 * MIN && !(settled() && rowOf(h, 1, 'assets').last_ok_at !== null && t > 70_000); t += 1000) await h.clock.advance(1000);
  assert.ok(settled(), `the first sync ended: ${JSON.stringify(rowsOf(h, 1).map(r => [r.kind, r.state]))}`);
  return { h, engine, events };
}

for (const page of [1, 3, 64]) {
  for (const loss of [{ name: 'scope', fault: SCOPE_LOSS, state: 'scope_missing', code: 'not_permitted' }, { name: 'token', fault: TOKEN_LOSS, state: 'reauth', code: 'unavailable' }]) {
    test(`F7b: ${loss.name} loss on asset page ${page} of 64 is persisted as ${loss.state}, the old rows stay, and a lost token reaches the character's other kinds`, async () => {
      const { h, engine, events } = await syncedEngine();
      const hash = assetHash(h.db);
      const before = rowOf(h, 1, 'assets');
      await h.clock.advance(61_000); // the cache of ESI answers is stale: every page is a real request, the fault meets page `page`
      h.esi.fault({ path: /\/assets$/, page, times: 1 }, loss.fault);
      events.length = 0;
      assert.equal(await engine.tryAgain(jobOf(1, 'assets')), true);
      for (let t = 0; t < 5 * MIN && rowOf(h, 1, 'assets').state === 'ok'; t += 1000) await h.clock.advance(1000);
      for (let i = 0; i < 5; i++) await h.clock.advance(1000);
      const a = rowOf(h, 1, 'assets');
      assert.equal(a.state, loss.state, `page ${page}: the classified state, not incomplete`);
      assert.equal(a.error_code, loss.code);
      assert.equal(a.error_note, null, 'the state says it; no page note');
      assert.equal(a.fails, 1);
      assert.equal(a.next_due_at - a.last_try_at!, 15 * MIN, 'both are retried every 15 min');
      assert.equal(a.last_ok_at, before.last_ok_at, 'the kept list keeps its time');
      assert.equal(assetHash(h.db), hash, 'INV1: the old rows are intact');
      assert.equal(stageCountRaw(h.db, 1), 0, 'the stage is cleared');
      assert.equal(h.db.writes.filter(w => w.name === 'assets.swap').length, 1, 'no second swap');
      const att = events.filter((e): e is Extract<EngineEvent, { type: 'attention' }> => e.type === 'attention' && e.job.kind === 'assets');
      assert.deepEqual(att.map(e => e.state), [loss.state], 'the attention event and the row agree');
      const others = rowsOf(h, 1).filter(r => r.kind !== 'assets');
      if (loss.name === 'token') {
        assert.deepEqual(others.map(r => r.state), ['reauth', 'reauth'], 'every kind of the character learns it');
        assert.ok(others.every(r => r.error_code === 'unavailable' && r.next_due_at === a.next_due_at), 'retried together');
      } else {
        assert.deepEqual(others.map(r => r.state), ['ok', 'ok'], 'a missing scope is the one job\'s state');
      }
      engine.stop();
    });
  }
}

// ---- names: a lost token in a lookup is the engine's (the run rejects)

test('F7b: a lost token in a names lookup records reauth for every kind of the character', async () => {
  const { h, engine } = await syncedEngine();
  h.db.raw.exec('DELETE FROM item_name'); // the names are due again
  assert.ok((h.db.raw.prepare('SELECT count(*) AS n FROM asset WHERE is_singleton = 1').get() as { n: number }).n > 0, 'there is something to ask for');
  h.esi.fault({ path: /^lookup:character_asset_names$/, times: 1 }, TOKEN_LOSS);
  assert.equal(await engine.tryAgain(jobOf(1, 'asset_names')), true);
  for (let i = 0; i < 20; i++) await h.clock.advance(1000);
  assert.deepEqual(rowsOf(h, 1).map(r => [r.kind, r.state, r.error_code]), [['asset_names', 'reauth', 'unavailable'], ['assets', 'reauth', 'unavailable'], ['structures', 'reauth', 'unavailable']]);
  engine.stop();
});

// ---- structures: a lost token of the asker

/** `forbiddenFor`: this character already has a `forbidden` row for the structure, so the next character in line asks. */
async function structureRig(rootHolder: number, deadChar: number, farRows: number[], forbiddenFor?: number) {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], esi: { pageSize: 20 } });
  for (const id of [1, 2]) h.esi.account(id, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: [], ...(id === deadChar ? { token: 'dead' as const } : {}) });
  h.esi.structure(2_000_000_001, { name: 'Keepstar', access: 'ok' });
  const store = await openStore(h.db);
  await pressStart(h);
  h.db.raw.prepare("INSERT INTO asset VALUES (?1, 'char', ?1, 500, 34, 1, 2000000001, 'item', 'Hangar', 0, 0, NULL, 2000000001, 'item', 0)").run(rootHolder);
  if (forbiddenFor !== undefined) {
    h.db.raw.prepare("INSERT INTO structure VALUES (?1, 2000000001, 'forbidden', NULL, NULL, NULL, ?2, ?3)").run(forbiddenFor, T0, T0 + 6 * 3_600_000);
  }
  for (const c of farRows) { // these characters' jobs are not due: the job of the other one runs alone
    for (const kind of ['asset_names', 'structures'] as const) {
      h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (?1, ?2, ?3, 'ok', ?4)").run(c, kind, kind === 'structures' ? 0 : c, T0 + 24 * 3_600_000);
    }
  }
  const pack = { ...testPack(), npcStations: new Set<number>(), systems: new Set<number>() };
  const engine = new Engine({
    store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: kindsOf('asset_names', 'structures'), pack: async () => pack,
  });
  await engine.start({ spread: false });
  return { h, engine };
}
const structureRows = (h: FakeHost): { owner_char_id: number; state: string }[] => (h.db.raw.prepare('SELECT owner_char_id, state FROM structure').all() as { owner_char_id: number; state: string }[]).map(r => ({ ...r }));

test('F7b: a structure lookup that meets the lost token of ANOTHER character records reauth for all of that character\'s kinds; no structure row', async () => {
  // The job of character 1 runs alone; character 1 is forbidden for the structure, so character 2, whose token is dead, is the next to ask.
  const { h, engine } = await structureRig(1, 2, [2], 1);
  for (let i = 0; i < 15; i++) await h.clock.advance(1000);
  assert.deepEqual(structureRows(h), [{ owner_char_id: 1, state: 'forbidden' }], 'no row for the dead token of character 2');
  const dead = rowsOf(h, 2);
  assert.deepEqual(dead.map(r => [r.kind, r.state, r.error_code]), [['asset_names', 'reauth', 'unavailable'], ['structures', 'reauth', 'unavailable']]);
  const due = dead.map(r => r.next_due_at - h.clock.now());
  assert.ok(due.every(d => d > 14 * MIN && d <= 15 * MIN), `retried in about 15 min: ${due}`);
  assert.deepEqual(rowsOf(h, 1).map(r => r.state), ['ok', 'ok'], 'character 1 is fine');
  engine.stop();
});

test('F7b: a structure lookup that meets the lost token of the job\'s OWN character fails the job as reauth (engine), reaches its other kinds, and the next asker resolves the structure', async () => {
  const { h, engine } = await structureRig(1, 1, [2]); // the job of character 1 runs alone and asks character 1 first, whose token is dead
  for (let i = 0; i < 15; i++) await h.clock.advance(1000);
  assert.deepEqual(structureRows(h), []);
  const s = rowOf(h, 1, 'structures');
  assert.deepEqual([s.state, s.error_code, s.fails], ['reauth', 'unavailable', 1]);
  assert.equal(rowOf(h, 1, 'asset_names').state, 'reauth');
  // Character 1 is no asker while it is in reauth: the job of character 2 resolves the structure with its own token.
  assert.equal(await engine.tryAgain(jobOf(2, 'structures')), true);
  for (let i = 0; i < 15; i++) await h.clock.advance(1000);
  assert.deepEqual(structureRows(h), [{ owner_char_id: 2, state: 'ok' }]);
  engine.stop();
});

test('F8: a structures run aborted after it met the lost token of the job\'s OWN character leaves the job\'s own row alone (P1-D12); its other kinds learn reauth', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'A' }], esi: { pageSize: 20 } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: [], token: 'dead' });
  const store = await openStore(h.db);
  for (const [item, sid] of [[500, 2_000_000_001], [501, 2_000_000_002]]) { // two queued structures: the abort is seen before the second
    h.esi.structure(sid!, { name: 'Keepstar', access: 'ok' });
    h.db.raw.prepare("INSERT INTO asset VALUES (1, 'char', 1, ?1, 34, 1, ?2, 'item', 'Hangar', 0, 0, NULL, ?2, 'item', 0)").run(item!, sid!);
  }
  const due = T0 + 24 * 3_600_000;
  for (const [kind, subject] of [['structures', 0], ['asset_names', 1]] as const) {
    h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at) VALUES (1, ?1, ?2, 'ok', ?3)").run(kind, subject, due);
  }
  const own = (): Row => rowOf(h, 1, 'structures');
  const before = own();
  let aborted = false;
  const esiPort: EsiPort = {
    get: async p => { try { return await h.esi.get(p); } finally { aborted = true; } }, // Pause comes on while the first lookup is answered
    lookup: p => h.esi.lookup(p),
  };
  const row: SyncRow = { ownerCharId: 1, kind: 'structures', subjectId: 0, state: 'ok', nextDueAt: due, lastOkAt: null, lastTryAt: null, dataAsOf: null, etag: null, pages: null, cursor: null, errorCode: null, errorNote: null, fails: 0 };
  const ctx: RunContext = {
    job: jobOf(1, 'structures'), userAsked: false, row, store, esi: {} as EsiCalls, esiPort, clock: h.clock, rand: h.rand, events: new EventBus(), characters: [1],
    pack: async () => ({ ...testPack(), npcStations: new Set<number>(), systems: new Set<number>() }),
    structures: { window: new LookupWindow(), seeded: null, forbidden: new Set<string>(), market: { window: new LookupWindow(), seeded: null } },
    shouldAbort: () => aborted, waitForCalls: async () => {}, queueDueNow: async () => {},
  };
  assert.deepEqual(await structuresRunner.run(ctx), { status: 'aborted' });
  assert.deepEqual(own(), before, 'the aborted job\'s own row is untouched');
  const names = rowOf(h, 1, 'asset_names');
  assert.deepEqual([names.state, names.error_code], ['reauth', 'unavailable'], 'the character\'s other kinds learn the lost token');
  assert.ok(names.next_due_at > T0 && names.next_due_at <= h.clock.now() + 15 * MIN);
});
