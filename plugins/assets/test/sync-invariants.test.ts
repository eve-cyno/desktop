// The seeded property test of the sync invariants: 200 seeds, each a random walk over restarts, clock jumps (sleep), faults of ESI and of the
// store, list changes, duplicate ids and Pause, on four characters with 0, 2 400, 9 000 and 500 rows (one full page: growth 1 -> 2 and back).
// After every step the invariants hold; when the faults stop, the engine restarts once and 3 hours pass, every character
// is `ok` and holds exactly ESI's list. Even seeds run the fake's default answers, odd seeds the broker model (fakes/esi.ts BROKER_MODEL).
//
//   SYNC_SEEDS=200 SYNC_SEED_FROM=0   how many seeds and from which; a failure names its seed, rerun with SYNC_SEED_FROM=<seed> SYNC_SEEDS=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DbPort, EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import { assetsRunnerOf } from '../src/sync/assets-run.js';
import { builtinRunners, type Runner } from '../src/sync/runners.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { BROKER_MODEL, SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { generate } from './fixtures/assets.js';
import { mulberry32 } from './helpers/rng.js';
import { HOUR, T0, assetChecksum, pressStart, testPack } from './helpers/rig.js';

const SEEDS = Number(process.env.SYNC_SEEDS ?? 200);
const FROM = Number(process.env.SYNC_SEED_FROM ?? 0);
const CHARS = [101, 102, 103, 104];
const PAGE_SIZE = 500;
const SIZES = [0, 2400, 9000, PAGE_SIZE];
/** The runner of the fake's page size: a single page is full at PAGE_SIZE rows. */
const ASSETS = assetsRunnerOf({ pageSize: PAGE_SIZE });

const hang = <T>(): Promise<T> => new Promise<T>(() => { /* a killed page never answers */ });
const ASSET_SQL = /(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|UPDATE|REPLACE\s+INTO)\s+"?asset"?\b/i;
const PRICE_SQL = /(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|UPDATE|REPLACE\s+INTO)\s+"?price"?\b/i;

/** Everything the checks share across the engines of one scenario. */
interface World {
  h: FakeHost;
  violations: string[];
  started: boolean;
  paused: boolean;
  inflight: number; maxInflight: number; assetInflight: number; maxAssetInflight: number;
  runs: number; maxRuns: number; running: Set<number>;
  armed: boolean;
  /** The change the armed mismatch makes. */
  armedMove: Move;
  rowId: number;
  mirror: Map<number, EsiAssetRow[]>;
  calls: number;
}
interface Gen { dead: boolean; engine: Engine | null; firstCall: boolean }

const rowKey = (r: { item_id: number; type_id: number; quantity: number; location_id: number; location_flag: string }): string =>
  `${r.item_id}|${r.type_id}|${r.quantity}|${r.location_id}|${r.location_flag}`;

function stageRows(h: FakeHost): number {
  return (h.db.raw.prepare('SELECT count(*) AS n FROM asset_stage').get() as { n: number }).n;
}

function chaosEsi(w: World, g: Gen): EsiPort {
  const h = w.h;
  const begin = (path: string): void => {
    const now = h.clock.now();
    w.calls++;
    if (!w.started) w.violations.push(`INV7: a call before Start: ${path}`);
    if (w.paused) w.violations.push(`INV7: a call during Pause: ${path}`);
    const snap = g.engine?.snapshot();
    if (snap && snap.pluginPausedUntil > now) w.violations.push(`INV7: a call during the plugin pause (${snap.pluginPausedUntil - now} ms left): ${path}`);
    if (snap && snap.guardUntil > now) w.violations.push(`INV7: a non-user call during the own guard (${snap.guardUntil - now} ms left): ${path}`);
    if (g.firstCall) {
      g.firstCall = false;
      if (stageRows(h) !== 0) w.violations.push(`INV9: ${stageRows(h)} stage rows when the first call of a new engine starts`);
    }
  };
  return {
    async get(p) {
      if (g.dead) return hang();
      const asset = /\/assets$/.test(p.path);
      const page = typeof p.query?.page === 'number' ? p.query.page : null;
      begin(p.path);
      if (w.armed && asset && page !== null && page >= 2) { w.armed = false; edit(w, p.characterId, w.armedMove); }
      w.inflight++; w.maxInflight = Math.max(w.maxInflight, w.inflight);
      if (asset) { w.assetInflight++; w.maxAssetInflight = Math.max(w.maxAssetInflight, w.assetInflight); }
      try {
        const r = await h.esi.get(p);
        return g.dead ? hang() : r;
      } finally { w.inflight--; if (asset) w.assetInflight--; }
    },
    async lookup(p) {
      if (g.dead) return hang();
      begin(`lookup:${p.kind}`);
      w.inflight++; w.maxInflight = Math.max(w.maxInflight, w.inflight);
      try {
        const r = await h.esi.lookup(p);
        return g.dead ? hang() : r;
      } finally { w.inflight--; }
    },
  };
}

function chaosDb(w: World, g: Gen): DbPort {
  const h = w.h;
  const alive = async <T>(f: () => Promise<T>): Promise<T> => {
    if (g.dead) return hang<T>();
    const r = await f();
    return g.dead ? hang<T>() : r;
  };
  return {
    migrate: p => alive(() => h.db.migrate(p)),
    query: p => alive(() => h.db.query(p)),
    write: (p, name) => alive(async () => {
      for (const s of p.statements) {
        if (/'syncing'/.test(s.sql) || (s.params ?? []).includes('syncing')) w.violations.push(`INV4: a write mentions syncing: ${s.sql.slice(0, 60)}`);
      }
      return h.db.write(p, name);
    }),
    usage: () => alive(() => h.db.usage()),
  };
}

/** The assets runner counted: at most one run at a time, and which owners are mid-run. */
function countedAssets(w: World, g: Gen): Runner {
  return {
    ...ASSETS,
    async run(ctx) {
      w.runs++; w.maxRuns = Math.max(w.maxRuns, w.runs); w.running.add(ctx.job.ownerCharId);
      try { return await ASSETS.run(ctx); } finally {
        if (!g.dead) { w.runs--; w.running.delete(ctx.job.ownerCharId); }
      }
    },
  };
}

type Move = 'add' | 'dup' | 'heal' | 'tail' | 'inplace' | 'shrink';
/**
 * A change of ESI's list, applied to the fake and to the mirror alike. The fake answers a revalidated page (same ETag as its cached response)
 * with the cached response's lastModified, so a change that leaves some pages' bodies alone gives a run with mixed lastModified (the run rule
 * of logic/pages.ts exempts the revalidated pages; page-lm-liveness.test.ts).
 *   add:     one new row in front: every page changes.
 *   dup:     two rows in front with the same item id (the stage drops one: the count check fails, 6.5 "conflict").
 *   heal:    the duplicate removed, two new rows in front.
 *   tail:    one new row at the end: the last page only while it has room; past a full last page the row opens page N+1 while pages 1..N
 *            keep their bodies (growth: each of them a 304 with the old X-Pages, the run reads past it).
 *   inplace: a middle page only: the quantity of the row in the middle of the list changes.
 *   shrink:  the list loses its last page while pages 1..N-1 keep their bodies (each a 304 with the old X-Pages, page N 404). A list of one
 *            page stays.
 */
function edit(w: World, char: number, what: Move): void {
  const fresh = (): EsiAssetRow => ({ item_id: 900_000_000_000 + w.rowId++, type_id: 34, quantity: 7, location_id: 60003760, location_type: 'station', location_flag: 'Hangar', is_singleton: false });
  const front: EsiAssetRow[] = what === 'add' ? [fresh()] : what === 'dup' ? (() => { const r = fresh(); return [r, { ...r }]; })() : what === 'heal' ? [fresh(), fresh()] : [];
  const tail = what === 'tail' ? fresh() : null;
  const fn = (a: EsiAssetRow[]): void => {
    if (what === 'heal') {
      const seen = new Set<number>();
      const kept = a.filter(r => (seen.has(r.item_id) ? false : (seen.add(r.item_id), true)));
      a.splice(0, a.length, ...kept);
    }
    if (tail) a.push({ ...tail });
    if (what === 'shrink' && a.length > PAGE_SIZE) a.splice(a.length - (a.length % PAGE_SIZE || PAGE_SIZE));
    if (what === 'inplace' && a.length > 0) a[Math.floor(a.length / 2)]!.quantity += 1;
    a.unshift(...front.map(r => ({ ...r })));
  };
  w.h.esi.mutate(char, fn);
  fn(w.mirror.get(char)!);
}

interface Boot { engine: Engine; gen: Gen }
async function boot(w: World): Promise<Boot> {
  const gen: Gen = { dead: false, engine: null, firstCall: true };
  const store = await openStore(chaosDb(w, gen));
  const pack = testPack();
  const runners = [countedAssets(w, gen), ...builtinRunners().filter(r => r.kind !== 'assets')];
  const engine = new Engine({ store, esi: chaosEsi(w, gen), characters: w.h.characters, settings: w.h.settings, clock: w.h.clock, rand: w.h.rand, runners, pack: async () => pack });
  gen.engine = engine;
  return { engine, gen };
}

async function run(h: FakeHost, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 10_000) await h.clock.advance(Math.min(10_000, ms - t));
}

interface Stats {
  swaps: number; incomplete: number; restarts: number; killedMidRun: number; faults: number; jumps: number; steps: number; unchanged: number; onePage: number;
  shrinks: number; brokerSeeds: number;
}

async function scenario(seed: number, stats: Stats): Promise<void> {
  const rnd = mulberry32(seed * 7919 + 17);
  const int = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
  const broker = seed % 2 === 1;
  if (broker) stats.brokerSeeds++;
  const h = fakeHost({ start: T0, characters: CHARS.map(id => ({ id, name: `C${id}` })), esi: { ...(broker ? BROKER_MODEL : {}), pageSize: PAGE_SIZE }, seed: seed + 1 });
  const w: World = {
    h, violations: [], started: false, paused: false, inflight: 0, maxInflight: 0, assetInflight: 0, maxAssetInflight: 0,
    runs: 0, maxRuns: 0, running: new Set(), armed: false, armedMove: 'add', rowId: 0, mirror: new Map(), calls: 0,
  };
  CHARS.forEach((id, i) => {
    const list = generate(SIZES[i]!, seed * 3 + i + 1) as EsiAssetRow[];
    h.esi.account(id, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: list });
    w.mirror.set(id, list.map(r => ({ ...r })));
  });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }, { type_id: 35, average_price: 6, adjusted_price: 6.5 }]);

  let cur = await boot(w);
  await cur.engine.start();

  // ---- before Start nothing is called and nothing is created
  await run(h, int(1, 5) * 60_000);
  assert.equal(w.calls, 0, 'INV7: no call before Start');
  assert.equal((h.db.raw.prepare('SELECT count(*) AS n FROM sync_state').get() as { n: number }).n, 0, 'and no row');
  await pressStart(h);
  w.started = true;
  await cur.engine.tick();

  // ---- the walk
  let seenWrites = h.db.writes.length;
  let lastSum = assetChecksum(h);
  let lastState = JSON.stringify(h.db.raw.prepare("SELECT owner_char_id, data_as_of, pages, last_ok_at, etag FROM sync_state WHERE kind = 'assets' ORDER BY owner_char_id").all());
  const check = (label: string): void => {
    const ctx = `[${label}]`;
    const fresh = h.db.writes.slice(seenWrites);
    seenWrites = h.db.writes.length;
    // Who may write asset and price
    for (const wr of fresh) {
      if (wr.sql.some(s => ASSET_SQL.test(s)) && wr.name !== 'assets.swap' && wr.name !== 'owner.delete') assert.fail(`${ctx} INV1: a write named "${wr.name}" touches asset`);
      if (wr.sql.some(s => PRICE_SQL.test(s)) && wr.name !== 'prices.replace') assert.fail(`${ctx} INV11: a write named "${wr.name}" touches price`);
    }
    stats.swaps += fresh.filter(x => x.name === 'assets.swap').length;
    stats.unchanged += fresh.filter(x => x.name === 'assets.unchanged').length;
    const sum = assetChecksum(h);
    if (sum !== lastSum) assert.ok(fresh.some(x => x.name === 'assets.swap'), `${ctx} INV1: asset changed without a swap write`);
    lastSum = sum;
    // price rows
    assert.equal((h.db.raw.prepare("SELECT count(*) AS n FROM sync_state WHERE state = 'syncing'").get() as { n: number }).n, 0, `${ctx} INV4: syncing persisted`);
    const st = JSON.stringify(h.db.raw.prepare("SELECT owner_char_id, data_as_of, pages, last_ok_at, etag FROM sync_state WHERE kind = 'assets' ORDER BY owner_char_id").all());
    if (st !== lastState) assert.ok(fresh.some(x => x.name === 'assets.swap' || x.name === 'assets.unchanged'), `${ctx} INV4: data_as_of/pages/last_ok_at/etag changed without a swap or unchanged write`);
    lastState = st;
    stats.incomplete += (h.db.raw.prepare("SELECT count(*) AS n FROM sync_state WHERE state = 'incomplete'").get() as { n: number }).n;
    // No stage rows of an owner without a run in flight
    for (const o of CHARS) {
      if (w.running.has(o)) continue;
      const n = (h.db.raw.prepare('SELECT count(*) AS n FROM asset_stage WHERE owner_char_id = ?').get(o) as { n: number }).n;
      assert.equal(n, 0, `${ctx} INV3: ${n} stage rows of owner ${o} with no run in flight`);
    }
    // runs, calls and the error budget
    assert.ok(w.maxInflight <= 4 && h.esi.maxInFlight <= 4, `${ctx} INV5: ${w.maxInflight} calls in flight`);
    assert.ok(w.maxAssetInflight <= 3, `${ctx} INV5: ${w.maxAssetInflight} asset pages in flight`);
    assert.ok(w.maxRuns <= 1, `${ctx} INV5: ${w.maxRuns} asset runs at once`);
    assert.deepEqual(w.violations, [], `${ctx} violations`);
    assert.equal(h.esi.pauses.length, 0, `${ctx} INV10: the broker paused the plugin`);
  };

  const dbFaults: ('timeout' | 'unavailable' | 'too_large')[] = ['timeout', 'unavailable', 'too_large'];
  let dupOn = false;
  const steps = int(18, 32);
  for (let i = 0; i < steps; i++) {
    stats.steps++;
    const x = rnd() * 27;
    const char = CHARS[int(1, 3)]!; // the empty character gets faults too, but the pages are on the other three
    let label: string;
    if (x < 5) { const ms = int(1, 120) * 1000; label = `advance ${ms / 1000}s`; await run(h, ms); }
    else if (x < 7) {
      const kind = int(0, 2);
      const a = kind === 0 ? { status: 500 } : kind === 1 ? { reject: 'timeout' as const } : { reject: 'rate_limited' as const, message: 'plugin paused after too many ESI errors' };
      h.esi.fault({ path: new RegExp(`/characters/${char}/assets`), page: int(1, Math.ceil(SIZES[CHARS.indexOf(char)]! / PAGE_SIZE)), times: 1 }, a);
      stats.faults++;
      label = `page fault ${JSON.stringify(a)} char ${char}`;
    }
    else if (x < 8) { h.esi.fault({ path: /lookup:|\/universe\/structures|\/markets\// , times: 1 }, { status: 503 }); stats.faults++; label = 'fault names/structures/prices'; }
    else if (x < 10) { const code = dbFaults[int(0, 2)]!; const match = rnd() < 0.5 ? 'assets.stage.page' : 'assets.swap'; h.db.failNext({ match, code }); stats.faults++; label = `db fault ${match} ${code}`; }
    else if (x < 12) {
      w.armed = true; w.armedMove = (['add', 'tail', 'inplace', 'shrink'] as const)[int(0, 3)]!;
      label = `mismatch armed (${w.armedMove} right after the next page >= 2)`;
    }
    else if (x < 13) { if (!dupOn) { edit(w, char, 'dup'); dupOn = true; } label = 'duplicate id'; }
    else if (x < 14) { if (dupOn) { for (const c of CHARS) edit(w, c, 'heal'); dupOn = false; } label = 'heal'; }
    else if (x < 15) { edit(w, char, 'add'); label = 'ESI list changed'; }
    else if (x < 18) { const hh = int(1, 9); h.clock.jump(hh * HOUR); stats.jumps++; label = `jump ${hh}h`; }
    else if (x < 20) {
      // a restart: the page dies mid-run when it can (an hour later, so that jobs are due), a new engine over the same store
      if (rnd() < 0.6) { h.clock.jump(HOUR); stats.jumps++; }
      for (let t = 0; t < 90 && w.running.size === 0; t++) await h.clock.advance(1000);
      if (w.running.size > 0) await h.clock.advance(int(0, 40) * 100);
      const mid = w.running.size > 0;
      cur.gen.dead = true; cur.engine.stop();
      w.runs = 0; w.running.clear(); w.inflight = 0 + w.inflight; // the fake's own in-flight calls end by themselves
      stats.restarts++;
      if (mid) stats.killedMidRun++;
      await run(h, 2000);
      cur = await boot(w);
      assert.equal(stageRows(h), 0, 'INV9: the stage is empty after the store opens');
      await cur.engine.start();
      label = `restart (${mid ? 'mid-run' : 'idle'})`;
    }
    else if (x < 24) { w.paused = false; const on = !((await h.settings.get()).syncPaused === true); if (on) { h.settings.set('syncPaused', true); await h.clock.advance(0); w.paused = true; } else { h.settings.set('syncPaused', false); } label = on ? 'Pause on' : 'Pause off'; }
    else if (x < 25) { edit(w, char, 'tail'); stats.onePage++; label = 'ESI list changed on the last page only'; }
    else if (x < 26) { edit(w, char, 'inplace'); stats.onePage++; label = 'ESI list changed in place on a middle page'; }
    else { edit(w, char, 'shrink'); stats.shrinks++; label = 'ESI list lost its last page'; }
    check(`seed ${seed} step ${i} ${label}`);
  }

  // ---- the faults stop; one restart (a job stopped for the session is due again at the next start); 3 hours pass
  h.esi.clearFaults(); h.db.clearFaults(); w.armed = false;
  w.paused = false; h.settings.set('syncPaused', false);
  if (dupOn) for (const c of CHARS) edit(w, c, 'heal');
  await run(h, 15_000);
  cur.gen.dead = true; cur.engine.stop(); w.runs = 0; w.running.clear(); stats.restarts++;
  await run(h, 2000);
  cur = await boot(w);
  await cur.engine.start();
  check(`seed ${seed} final restart`);
  for (let round = 0; round < 3; round++) {
    h.clock.jump(HOUR);
    await run(h, 5 * 60_000);
    check(`seed ${seed} round ${round}`);
  }
  for (const [i, id] of CHARS.entries()) {
    const row = h.db.raw.prepare("SELECT state, error_code, error_note, fails FROM sync_state WHERE kind = 'assets' AND owner_char_id = ?").get(id) as { state: string; error_code: string | null; error_note: string | null; fails: number };
    assert.equal(row.state, 'ok', `seed ${seed}: character ${id} (${SIZES[i]} rows) is ${row.state} (${row.error_code} ${row.error_note}, fails ${row.fails}) after 3 h without faults`);
    const stored = (h.db.raw.prepare('SELECT item_id, type_id, quantity, location_id, location_flag FROM asset WHERE owner_char_id = ?').all(id) as Parameters<typeof rowKey>[0][]).map(rowKey).sort();
    const want = w.mirror.get(id)!.map(rowKey).sort();
    assert.equal(stored.length, want.length, `seed ${seed}: character ${id} holds ${stored.length} rows, ESI lists ${want.length}`);
    assert.deepEqual(stored.filter((k, j) => k !== want[j]).slice(0, 3), [], `seed ${seed}: the rows of character ${id} equal ESI's list`);
  }
  assert.equal(stageRows(h), 0);
  let peak = 0;
  for (const r of h.esi.requests) peak = Math.max(peak, h.esi.nonOk60s(r.at));
  assert.ok(peak < 30, `INV10: ${peak} non-2xx answers in 60 s`);
  cur.engine.stop();
}

test(`INV1-INV11 hold over ${SEEDS} seeded random walks (restarts, clock jumps, ESI and store faults, Pause)`, { timeout: 600_000 }, async () => {
  const stats: Stats = { swaps: 0, incomplete: 0, restarts: 0, killedMidRun: 0, faults: 0, jumps: 0, steps: 0, unchanged: 0, onePage: 0, shrinks: 0, brokerSeeds: 0 };
  const t0 = performance.now();
  for (let s = FROM; s < FROM + SEEDS; s++) {
    try { await scenario(s, stats); } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      throw new Error(`seed ${s}: ${m}\n(rerun: SYNC_SEED_FROM=${s} SYNC_SEEDS=1)`, { cause: e });
    }
  }
  console.log(`sync-invariants: ${SEEDS} seeds in ${((performance.now() - t0) / 1000).toFixed(1)} s; ${stats.steps} steps, ${stats.swaps} swap writes, ${stats.unchanged} unchanged confirmations, ${stats.restarts} restarts (${stats.killedMidRun} mid-run), ${stats.faults} injected faults, ${stats.jumps} jumps, ${stats.onePage} one-page changes, ${stats.shrinks} lost last pages; ${stats.brokerSeeds} seeds on the broker model`);
});
