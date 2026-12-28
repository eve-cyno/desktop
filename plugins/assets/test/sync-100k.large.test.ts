// Scale check: a 100 000-row character syncs completely through the engine on the fakes: 100 pages of 1 000 at 200 ms virtual
// latency, from Start until idle. Records the real wall time, the swap write's time (gate: at most 2 s), the peak of rows held by the plugin
// between an ESI answer and its stage write, and the process memory peaks.
// Run with: systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 1200 node --test --test-concurrency=1 build/test/sync-100k.large.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DbPort, EsiPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent } from '../src/sync/events.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { generate } from './fixtures/assets.js';
import { SpyEsi, T0, pressStart, testPack } from './helpers/rig.js';

const CHAR = 5;
const STRUCTURE = 1020000000001;
const N = 100_000;
const key = (r: { item_id: number; type_id: number; quantity: number; location_id: number; location_flag: string }): string =>
  `${r.item_id}|${r.type_id}|${r.quantity}|${r.location_id}|${r.location_flag}`;

/** The reference tree walk: depth, parent and root of each row from the list alone. */
function reference(list: EsiAssetRow[]): Map<number, { parent: number | null; rootId: number; rootType: string; depth: number }> {
  const byId = new Map(list.map(r => [r.item_id, r]));
  const out = new Map<number, { parent: number | null; rootId: number; rootType: string; depth: number }>();
  for (const r of list) {
    let cur = r, depth = 0;
    while (cur.location_type === 'item' && byId.has(cur.location_id)) {
      cur = byId.get(cur.location_id)!;
      depth++;
      assert.ok(depth <= 16, 'the generator makes no chain deeper than 16');
    }
    out.set(r.item_id, { parent: depth === 0 ? null : r.location_id, rootId: cur.location_id, rootType: cur.location_type, depth });
  }
  return out;
}

test('100 000 rows sync completely through the engine on the fakes (phase 3 gate)', { timeout: 1_200_000 }, async () => {
  const list = generate(N, 7) as EsiAssetRow[];
  for (let i = N - 3; i < N; i++) list[i] = { ...list[i]!, location_id: STRUCTURE, location_type: 'item' }; // a structure root outside the list: the places queue has work
  const h = fakeHost({ start: T0, characters: [{ id: CHAR, name: 'Big' }], esi: { pageSize: 1000, latencyMs: 200 } });
  h.esi.account(CHAR, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: list });
  h.esi.structure(STRUCTURE, { name: 'Keepstar', access: 'ok' });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const pack = testPack();

  // Rows between an ESI answer and the end of their stage write (the pages the plugin holds), and the swap write's real time.
  let held = 0, peakHeld = 0, maxStatementRows = 0, swapMs = -1, stageWriteMs = 0;
  const spy = new SpyEsi(h);
  const esi: EsiPort = {
    get: async p => {
      const r = await spy.get(p);
      if (/\/assets$/.test(p.path) && Array.isArray(r.body)) { held += r.body.length; peakHeld = Math.max(peakHeld, held); }
      return r;
    },
    lookup: p => spy.lookup(p),
  };
  const db: DbPort = {
    migrate: p => h.db.migrate(p),
    query: p => h.db.query(p),
    usage: () => h.db.usage(),
    write: async (p, name) => {
      const t = performance.now();
      const r = await h.db.write(p, name);
      const ms = performance.now() - t;
      if (name === 'assets.swap') swapMs = ms;
      if (name === 'assets.stage.page') {
        stageWriteMs += ms;
        let rows = 0;
        for (const s of p.statements) { const n = (s.params?.length ?? 0) / 12; rows += n; maxStatementRows = Math.max(maxStatementRows, n); }
        held -= rows;
      }
      return r;
    },
  };
  const store = await openStore(db);
  const engine = new Engine({ store, esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => pack });
  const events: EngineEvent[] = [];
  engine.events.on(e => events.push(e));
  await pressStart(h);

  const mem0 = process.memoryUsage();
  let peakRss = mem0.rss, peakHeap = mem0.heapUsed;
  const w0 = performance.now();
  await engine.start({ spread: false });
  const swapped = (): boolean => events.some(e => e.type === 'swap');
  const placesDone = (): boolean => events.some(e => e.type === 'places');
  const namesAfterSwap = (): boolean => {
    const i = events.findIndex(e => e.type === 'swap');
    return i >= 0 && events.slice(i).some(e => e.type === 'names' && e.done === e.total);
  };
  let steps = 0;
  for (let t = 0; t < 30 * 60_000; t += 1000, steps++) {
    await h.clock.advance(1000);
    if (steps % 5 === 0) { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed); }
    if (swapped() && namesAfterSwap() && placesDone() && engine.snapshot().running === 0 && engine.snapshot().cycle === null) break;
  }
  const wallMs = performance.now() - w0;
  const virtualMs = h.clock.now() - T0;
  assert.ok(swapped() && namesAfterSwap() && placesDone(), 'the swap, the names and the places queue all ran');

  // ---- the rows
  const count = (sql: string): number => (h.db.raw.prepare(sql).get() as { n: number }).n;
  assert.equal(count('SELECT count(*) AS n FROM asset'), N, '100 000 asset rows');
  assert.equal(count('SELECT count(*) AS n FROM asset_stage'), 0, 'the stage is empty');
  const stored = h.db.raw.prepare('SELECT item_id, type_id, quantity, location_id, location_flag, parent_item_id, root_id, root_type, depth FROM asset').all() as
    { item_id: number; type_id: number; quantity: number; location_id: number; location_flag: string; parent_item_id: number | null; root_id: number; root_type: string; depth: number }[];
  const want = list.map(key).sort();
  const got = stored.map(key).sort();
  assert.equal(got.length, want.length);
  let diff = -1;
  for (let i = 0; i < want.length; i++) if (got[i] !== want[i]) { diff = i; break; }
  assert.equal(diff, -1, 'the multiset equals the fake list');
  const ref = reference(list);
  let bad = 0, deepest = 0;
  for (const r of stored) {
    const e = ref.get(r.item_id)!;
    if (e.parent !== r.parent_item_id || e.rootId !== r.root_id || e.rootType !== r.root_type || e.depth !== r.depth) bad++;
    deepest = Math.max(deepest, r.depth);
  }
  assert.equal(bad, 0, 'every root_id, root_type, parent and depth equals the reference walk');
  assert.ok(deepest >= 3, `the fixture has real nesting (depth ${deepest})`);

  // ---- the state, the gate, the queues
  const row = h.db.raw.prepare("SELECT state, pages, fails, error_code FROM sync_state WHERE kind = 'assets'").get() as { state: string; pages: number; fails: number; error_code: string | null };
  assert.deepEqual({ ...row }, { state: 'ok', pages: 100, fails: 0, error_code: null });
  assert.ok(spy.maxInflight <= 4 && h.esi.maxInFlight <= 4, `calls in flight: ${spy.maxInflight}`);
  assert.ok(spy.maxAssetInflight <= 3, `asset pages in flight: ${spy.maxAssetInflight}`);
  const shipsAndContainers = list.filter(r => r.is_singleton && pack.shipOrContainer.has(r.type_id)).length;
  assert.ok(shipsAndContainers > 100);
  assert.equal(count('SELECT count(*) AS n FROM item_name'), shipsAndContainers, 'a name row for every singleton ship and container');
  assert.equal(count(`SELECT count(*) AS n FROM structure WHERE structure_id = ${STRUCTURE} AND state = 'ok'`), 1, 'the structure was looked up');
  assert.ok(swapMs >= 0 && swapMs <= 2000, `L1: the swap write took ${swapMs.toFixed(0)} ms (gate 2000 ms)`);
  const mb = (n: number): string => (n / 1048576).toFixed(0);
  console.log(`sync-100k: wall ${(wallMs / 1000).toFixed(1)} s for ${(virtualMs / 1000).toFixed(0)} s virtual (${steps} steps); swap write ${swapMs.toFixed(0)} ms; stage writes ${stageWriteMs.toFixed(0)} ms; `
    + `peak rows held between answer and stage write ${peakHeld} (bound: 3 pages in flight = 3000), largest stage statement ${maxStatementRows} rows; `
    + `rss ${mb(mem0.rss)} -> ${mb(peakRss)} MB, heap ${mb(mem0.heapUsed)} -> ${mb(peakHeap)} MB; ${shipsAndContainers} names, ${h.esi.requests.length} ESI requests`);
  engine.stop();
});
