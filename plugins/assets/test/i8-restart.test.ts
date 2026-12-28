// The page dies after page 40 of 64 with the stage half full. A new engine over the same store finds an empty stage before its
// first call, reads from page 1 again, and ends with the rows a clean run gives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DbPort, EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { assetsRunner } from '../src/sync/assets-run.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, type EsiAssetRow } from './fakes/esi.js';
import { handFixture } from './fixtures/assets.js';
import { SpyEsi, T0, pressStart } from './helpers/rig.js';
import { stageCountRaw } from './store-util.js';

const CHAR = 2;
const hang = <T>(): Promise<T> => new Promise<T>(() => { /* a killed page never answers */ });
/** Runs `f` unless the page is dead, and drops its answer when the page died while it ran. */
async function alive<T>(k: { dead: boolean }, f: () => Promise<T>): Promise<T> {
  if (k.dead) return hang<T>();
  const r = await f();
  return k.dead ? hang<T>() : r;
}

/** A host whose calls stop answering for good once `dead` is set: the page was closed, its in-flight promises are dropped. */
function killable(h: FakeHost, k: { dead: boolean }): { db: DbPort; esi: EsiPort } {
  const db: DbPort = {
    migrate: p => alive(k, () => h.db.migrate(p)),
    query: p => alive(k, () => h.db.query(p)),
    write: (p, name) => alive(k, () => h.db.write(p, name)),
    usage: () => alive(k, () => h.db.usage()),
  };
  const esi: EsiPort = { get: p => alive(k, () => h.esi.get(p)), lookup: p => alive(k, () => h.esi.lookup(p)) };
  return { db, esi };
}

const world = (): FakeHost => {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR, name: 'B' }], esi: { pageSize: 20 } });
  h.esi.account(CHAR, { scopes: [SCOPE_ASSETS], assets: handFixture(20, 64).B as EsiAssetRow[] });
  return h;
};
const assetTable = (h: FakeHost): string => JSON.stringify(h.db.raw.prepare('SELECT * FROM asset ORDER BY owner_char_id, holder_id, item_id').all());

test('I8: killed after page 40 of 64: empty stage before the first call, a run from page 1, the rows of a clean run', async () => {
  // ---- the clean reference
  const ref = world();
  const refStore = await openStore(ref.db);
  await pressStart(ref);
  const refEngine = new Engine({ store: refStore, esi: ref.esi, characters: ref.characters, settings: ref.settings, clock: ref.clock, rand: ref.rand, runners: [assetsRunner] });
  await refEngine.start({ spread: false });
  for (let t = 0; t < 5 * 60_000; t += 1000) await ref.clock.advance(1000);
  const refRows = assetTable(ref);
  assert.equal((ref.db.raw.prepare('SELECT count(*) AS n FROM asset').get() as { n: number }).n, handFixture(20, 64).B.length);
  refEngine.stop();

  // ---- the run that dies
  const h = world();
  const k = { dead: false };
  const wrap = killable(h, k);
  const store1 = await openStore(wrap.db);
  await pressStart(h);
  const engine1 = new Engine({ store: store1, esi: wrap.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [assetsRunner] });
  let pages = 0;
  engine1.events.on(e => { if (e.type === 'page') pages++; });
  await engine1.start({ spread: false });
  for (let t = 0; t < 5 * 60_000 && pages < 40; t += 100) await h.clock.advance(100);
  assert.ok(pages >= 40, `page 40 was staged (${pages})`);
  assert.ok(pages < 64, 'the run is still going');
  k.dead = true;
  engine1.stop();
  const staged = stageCountRaw(h.db, CHAR);
  assert.ok(staged >= 40 * 20 - 3 * 20, `the stage is half full (${staged} rows)`);
  assert.equal((h.db.raw.prepare('SELECT count(*) AS n FROM asset').get() as { n: number }).n, 0, 'no swap happened');
  assert.deepEqual(h.db.raw.prepare("SELECT state, last_ok_at, data_as_of FROM sync_state WHERE kind = 'assets'").all().map(r => ({ ...r })), [{ state: 'never', last_ok_at: null, data_as_of: null }], 'nothing but never is persisted');
  await h.clock.advance(2000); // the calls that were already inside the fake end

  // ---- the new page
  const store2 = await openStore(h.db);
  assert.equal(stageCountRaw(h.db, CHAR), 0, 'INV9: the stage is empty after open');
  const spy = new SpyEsi(h);
  let stageAtFirstCall: number | null = null;
  const pageCalls: (number | null)[] = [];
  spy.onCall = c => {
    if (stageAtFirstCall === null) stageAtFirstCall = stageCountRaw(h.db, CHAR);
    if (/assets/.test(c.path)) pageCalls.push(c.page);
  };
  const engine2 = new Engine({ store: store2, esi: spy, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, runners: [assetsRunner] });
  await engine2.start({ spread: false });
  for (let t = 0; t < 5 * 60_000; t += 1000) await h.clock.advance(1000);
  assert.equal(stageAtFirstCall, 0, 'INV9: no stage row when the first call starts');
  assert.equal(pageCalls[0], 1, 'the run starts at page 1');
  assert.deepEqual([...new Set(pageCalls)].sort((a, b) => a! - b!), Array.from({ length: 64 }, (_, i) => i + 1), 'and reads all 64 pages');
  assert.equal(assetTable(h), refRows, 'the final rows equal a clean run');
  assert.equal(stageCountRaw(h.db, CHAR), 0);
  const row = h.db.raw.prepare("SELECT state, pages, fails FROM sync_state WHERE kind = 'assets'").get() as { state: string; pages: number; fails: number };
  assert.deepEqual({ ...row }, { state: 'ok', pages: 64, fails: 0 });
  assert.equal(h.db.writes.filter(w => w.name === 'assets.swap').length, 1, 'exactly one swap, by the second engine');
  assert.ok(h.esi.maxInFlight <= 4);
  engine2.stop();
});
