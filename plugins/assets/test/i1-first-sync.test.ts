// First sync, engine-events part: the first sync of three characters (2 pages, 64 pages, nothing owned) through the whole engine on the
// fakes, with the events folded into the first-sync screen model of logic/firstsync.ts step by step. The UI part (strings, class sets) is further down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent } from '../src/sync/events.js';
import {
  applyEvent, estimateOf, initFirstSync, placesProgress, setCharacters, setPlaces, viewOf, type AssetsLine, type FirstSyncState, type FirstSyncView,
} from '../src/logic/firstsync.js';
import { loadStructureRows } from '../src/sync/structures-run.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, SCOPE_WALLET, type EsiAssetRow } from './fakes/esi.js';
import { handFixture } from './fixtures/assets.js';
import { makeDom } from './fakes/dom.js';
import { FakeClock } from './fakes/clock.js';
import { createFirstSync } from '../src/view/firstrun.js';
import { textsOf } from './helpers/boards.js';
import { boot } from '../src/pages/main.js';
import { HOUR, SpyEsi, T0, pressStart, testPack } from './helpers/rig.js';

const STRUCTURE = 1020000000001;
const A = 1, B = 2, C = 3;

interface Sync { owner_char_id: number; kind: string; state: string; next_due_at: number; last_ok_at: number | null; data_as_of: number | null; pages: number | null; fails: number }

test('I1: first sync of 3 characters: S03 lines step by step, Open Assets after the first, S04 count, S05 for the empty one', async () => {
  const fx = handFixture(20, 64);
  assert.equal(Math.ceil(fx.A.length / 20), 2);
  assert.equal(Math.ceil(fx.B.length / 20), 64);
  const h = fakeHost({ start: T0, characters: [A, B, C].map(id => ({ id, name: `C${id}` })), esi: { pageSize: 20 } });
  for (const [id, list] of [[A, fx.A], [B, fx.B], [C, fx.C]] as const) h.esi.account(id, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES, SCOPE_WALLET], assets: list as EsiAssetRow[] });
  h.esi.structure(STRUCTURE, { name: 'Keepstar', access: 'ok' });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const pack = testPack();
  const store = await openStore(h.db);
  const spy = new SpyEsi(h);
  const engine = new Engine({ store, esi: spy, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => pack });

  // Start is pressed before the engine starts, so the first-sync screen exists from the first event.
  await pressStart(h);
  let model: FirstSyncState = initFirstSync([A, B, C]);
  const first = viewOf(model);
  assert.deepEqual(first.chars.map(c => c.assets.kind), ['waiting', 'waiting', 'waiting']);
  assert.equal(first.canOpen, false, 'Open Assets is disabled');
  assert.equal(first.estimate.ready, false, 'Working out how long this takes…');
  assert.equal(first.prices, 'loading');

  const lines: Record<number, string[]> = { [A]: [], [B]: [], [C]: [] };
  const views: { at: number; type: string; v: FirstSyncView }[] = [];
  const events: EngineEvent[] = [];
  engine.events.on(e => {
    events.push(e);
    model = applyEvent(model, e, h.clock.now());
    const v = viewOf(model);
    for (const c of v.chars) {
      const s = JSON.stringify(c.assets);
      const l = lines[c.charId]!;
      if (l[l.length - 1] !== s) l.push(s);
    }
    views.push({ at: h.clock.now(), type: e.type, v });
  });

  const states = new Set<string>();
  const syncRows = (): Sync[] => h.db.raw.prepare("SELECT * FROM sync_state WHERE kind = 'assets' ORDER BY owner_char_id").all() as unknown as Sync[];
  await engine.start({ spread: false });
  let over = false;
  // B's 64 pages end with the broker share spent: B's names lookup (queued by its swap) is refused once and asked again 10 s later. The names of every
  // block are part of the first sync, so the run is over when each names job is newer than the swap of its character.
  const namesAfterSwap = (): boolean => {
    const t = new Map<string, number | null>((h.db.raw.prepare("SELECT owner_char_id || '/' || kind AS k, last_ok_at FROM sync_state WHERE kind IN ('assets', 'asset_names')").all() as { k: string; last_ok_at: number | null }[]).map(r => [r.k, r.last_ok_at]));
    return [A, B, C].every(id => (t.get(`${id}/asset_names`) ?? -1) >= (t.get(`${id}/assets`) ?? Infinity));
  };
  for (let t = 0; t < 15 * 60_000 && !over; t += 100) {
    await h.clock.advance(100);
    for (const r of h.db.raw.prepare('SELECT DISTINCT state FROM sync_state').all() as { state: string }[]) states.add(r.state);
    over = model.chars.every(c => c.settled) && model.prices === 'done' && events.some(e => e.type === 'cycle-end') && engine.snapshot().running === 0 && namesAfterSwap();
  }
  assert.ok(over, 'the first sync ended within 15 minutes of virtual time');
  assert.ok(!states.has('syncing'), 'INV4: syncing is never persisted');

  // ---- the lines per block, step by step
  const pageLines = (n: number): string[] => Array.from({ length: n }, (_, i) => JSON.stringify({ kind: 'page', page: i + 1, pages: n } satisfies AssetsLine));
  const W = JSON.stringify({ kind: 'waiting' });
  const R = JSON.stringify({ kind: 'reading' }); // a run is in flight, no page back yet: the block says it is reading, never "waiting"
  assert.deepEqual(lines[A], [W, R, ...pageLines(2), JSON.stringify({ kind: 'done', items: fx.A.length })], 'Assets: page 1 of 2, page 2 of 2, done, <n> items');
  assert.deepEqual(lines[B], [W, R, ...pageLines(64), JSON.stringify({ kind: 'done', items: fx.B.length })], 'Assets: page 1 of 64 ... page 64 of 64, done');
  assert.deepEqual(lines[C], [W, R, JSON.stringify({ kind: 'page', page: 1, pages: 1 }), JSON.stringify({ kind: 'nothing' })], 'Assets: nothing owned');

  // ---- Open Assets and the first-sync banner: 0, 1, 2, 3 characters done, in this order, never back
  const counts = views.map(x => x.v.doneCount);
  assert.deepEqual([...new Set(counts)], [0, 1, 2, 3]);
  assert.ok(counts.every((c, i) => i === 0 || c >= counts[i - 1]!), 'the count of done characters never drops');
  const at1 = views.find(x => x.v.doneCount === 1)!;
  assert.equal(at1.v.canOpen, true, 'Open Assets is enabled once the first character is done');
  assert.deepEqual(at1.v.chars.map(c => c.done), [true, false, false], 'First sync: 1 of 3 characters done');
  assert.equal(at1.v.total, 3);
  assert.equal(at1.v.over, false);
  assert.equal(views.filter(x => !x.v.canOpen).every(x => x.v.doneCount === 0), true);
  const at2 = views.find(x => x.v.doneCount === 2)!;
  assert.deepEqual(at2.v.chars.map(c => c.done), [true, true, false], 'First sync: 2 of 3 characters done');
  assert.equal(at2.v.over, false);
  const end = viewOf(model);
  assert.equal(end.over, true);
  // the test tokens carry no business scope: 'Orders not granted' etc. are lines of the block, but no asset problem and no lost token
  assert.deepEqual(end.chars.map(c => c.problems.filter(p => p.kind === 'reauth' || ['Assets', 'Places'].includes(p.data)).length), [0, 0, 0]);
  assert.equal(end.prices, 'done');
  const priceDone = views.findIndex(x => x.v.prices === 'done');
  assert.ok(priceDone > 0 && views.slice(0, priceDone).every(x => x.v.prices === 'loading'), 'Prices (ESI average): loading, then done');

  // ---- estimate: measuring until 3 pages are timed, then a number that ends at 0
  const firstReady = views.findIndex(x => x.v.estimate.ready);
  assert.ok(firstReady > 0);
  assert.equal(views[firstReady]!.v.estimate.timedPages, 3, 'ready on the third timed page');
  assert.ok(views.slice(0, firstReady).every(x => x.v.estimate.timedPages < 3 && x.v.estimate.remainingMs === null));
  const ready = views[firstReady]!.v.estimate;
  assert.ok(ready.remainingPages > 0 && ready.remainingMs! > 0, 'a number of pages and a time are known on the third page');
  assert.ok(Math.ceil(ready.remainingMs! / 60_000) >= 1, 'About a minute more');
  assert.equal(estimateOf(model).remainingPages, 0);
  assert.equal(estimateOf(model).remainingMs, 0);
  assert.equal(estimateOf(model).timedPages, 2 + 64 + 1, 'every page of every character was timed once');

  // ---- names and places per block
  const names = Object.fromEntries(end.chars.map(c => [c.charId, c.names]));
  assert.deepEqual(names[A], { done: 25, total: 25 }, 'Ship and container names: 25 of 25 (names, not the one lookup batch)');
  assert.deepEqual(names[C], { done: 0, total: 0 });
  assert.ok(names[B] !== null && names[B].done === names[B].total, 'names of B complete');
  for (const id of [A, B, C]) {
    const roots = (h.db.raw.prepare("SELECT root_id, root_type, count(*) AS n FROM asset WHERE owner_char_id = ? AND root_type IN ('item','other') GROUP BY root_id, root_type").all(id) as { root_id: number; root_type: string; n: number }[])
      .map(r => ({ rootId: r.root_id, rootType: r.root_type, items: r.n }));
    const rows = (await loadStructureRows(store)).filter(r => r.ownerCharId === id);
    const p = placesProgress({ roots, npcStations: pack.npcStations, systems: pack.systems, rows });
    model = setPlaces(model, id, p);
  }
  const places = Object.fromEntries(viewOf(model).chars.map(c => [c.charId, c.places]));
  assert.deepEqual(places[A], { done: 1, total: 1 }, 'Places: 1 of 1 looked up');
  assert.deepEqual(places[B], { done: 0, total: 0 });
  assert.deepEqual(places[C], { done: 0, total: 0 });
  assert.equal(viewOf(setCharacters(model, [A, B])).total, 2, 'a character that left drops its block');

  // ---- persisted state and the next-due times, the empty state for the empty one
  const rows = syncRows();
  assert.deepEqual(rows.map(r => [r.owner_char_id, r.state, r.pages, r.fails]), [[A, 'ok', 2, 0], [B, 'ok', 64, 0], [C, 'ok', 1, 0]]);
  for (const r of rows) {
    const p1 = h.esi.requests.find(q => q.characterId === r.owner_char_id && /assets/.test(q.path) && q.query?.page === 1)!;
    assert.ok(p1, 'page 1 was requested');
    const f = p1.at; // the answer arrived at the request time of the fake (latency is slept before the record)
    // Next due: max(fetchedAt + timer, the latest page expiresAt) + jitter; the fake's expiresAt is the answer time + 1 h
    const last = Math.max(...h.esi.requests.filter(q => q.characterId === r.owner_char_id && /assets/.test(q.path)).map(q => q.at));
    const floor = Math.max(f, last) + HOUR;
    assert.ok(r.next_due_at >= floor && r.next_due_at <= floor + 60_000, `INV6: next due ${r.next_due_at - floor} ms after the floor`);
    assert.ok(r.last_ok_at !== null && r.data_as_of !== null);
  }
  const cEnd = rows.find(r => r.owner_char_id === C)!;
  assert.equal(end.chars.find(c => c.charId === C)!.assets.kind, 'nothing');
  assert.ok(cEnd.next_due_at > h.clock.now(), 'S05: the next update is due at <time> (in the future)');
  const cycleEnd = events.find((e): e is Extract<EngineEvent, { type: 'cycle-end' }> => e.type === 'cycle-end')!;
  assert.deepEqual([cycleEnd.characters, cycleEnd.updated, cycleEnd.upToDate], [3, 3, false]);
  assert.equal(cycleEnd.nextAssetDueAt, Math.min(...rows.map(r => r.next_due_at)));

  // ---- the gate held and the store has the rows
  assert.ok(spy.maxAssetInflight <= 3 && spy.maxInflight <= 4 && h.esi.maxInFlight <= 4, `in flight: ${spy.maxInflight} calls, ${spy.maxAssetInflight} asset pages`);
  assert.equal((h.db.raw.prepare('SELECT count(*) AS n FROM asset_stage').get() as { n: number }).n, 0);
  assert.equal((h.db.raw.prepare('SELECT count(*) AS n FROM asset WHERE owner_char_id = ?').get(B) as { n: number }).n, fx.B.length);
  console.log(`I1: ${views.length} events, ended at +${((h.clock.now() - T0) / 1000).toFixed(1)} s, ${h.esi.requests.length} ESI requests, ready on page 3 with ${(ready.remainingMs! / 1000).toFixed(1)} s`);
  engine.stop();
});

test('firstsync: problem lines, retries, a restart seed and the places rule (pure model)', () => {
  let s = initFirstSync([A, B], [{ charId: B, assetsDone: { items: 12 }, names: { done: 1, total: 2 } }]);
  assert.deepEqual(viewOf(s).chars[1]!.assets, { kind: 'done', items: 12 });
  assert.equal(viewOf(s).canOpen, true);
  const job = (c: number, kind: 'assets' | 'asset_names' | 'structures') => ({ ownerCharId: c, kind, subjectId: kind === 'structures' ? 0 : c });
  s = applyEvent(s, { type: 'attention', job: job(A, 'assets'), state: 'reauth', errorCode: 'unavailable' }, 1);
  assert.deepEqual(viewOf(s).chars[0]!.problems, [{ kind: 'reauth' }], 'Needs re-authorising');
  assert.equal(viewOf(s).chars[0]!.settled, true);
  assert.equal(viewOf(s).chars[0]!.done, false, 'a problem is settled, not done');
  assert.equal(viewOf(s).over, true);
  s = applyEvent(s, { type: 'attention', job: job(A, 'structures'), state: 'scope_missing', errorCode: 'not_permitted' }, 2);
  s = applyEvent(s, { type: 'attention', job: job(A, 'structures'), state: 'scope_missing', errorCode: 'not_permitted' }, 3);
  assert.deepEqual(viewOf(s).chars[0]!.problems, [{ kind: 'reauth' }, { kind: 'not_granted', data: 'Places' }], 'Places not granted, once');
  s = applyEvent(s, { type: 'run-end', job: job(A, 'structures'), result: 'ok', state: 'ok', errorCode: null }, 4);
  assert.deepEqual(viewOf(s).chars[0]!.problems, [], 'a later success clears reauth and its own data line');
  // a failing run is not a problem line: the block waits and the engine retries
  s = applyEvent(s, { type: 'run-start', job: job(A, 'assets') }, 10);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'reading' }, 'a run in flight is reading, not waiting');
  s = applyEvent(s, { type: 'page', job: job(A, 'assets'), k: 1, n: 5 }, 11);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'page', page: 1, pages: 5 });
  s = applyEvent(s, { type: 'run-end', job: job(A, 'assets'), result: 'failed', state: 'incomplete', errorCode: '503' }, 12);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'waiting', retry: true });
  assert.equal(viewOf(s).chars[0]!.settled, false);
  // a refused first call (state error) is shown, with its code and text, until a page arrives
  s = applyEvent(s, { type: 'run-start', job: job(A, 'assets') }, 13);
  s = applyEvent(s, { type: 'run-end', job: job(A, 'assets'), result: 'failed', state: 'error', errorCode: 'bad_params', message: 'invalid ESI path' }, 14);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'error', code: 'bad_params', note: 'invalid ESI path', stopped: true });
  assert.equal(viewOf(s).chars[0]!.settled, false, 'the engine retries; the block is not settled');
  s = applyEvent(s, { type: 'run-start', job: job(A, 'assets') }, 15);
  assert.equal(viewOf(s).chars[0]!.assets.kind, 'error', 'a new run keeps the error until it reads a page');
  assert.equal((viewOf(s).chars[0]!.assets as { retrying?: boolean }).retrying, true, 'and says it is trying again');
  s = applyEvent(s, { type: 'page', job: job(A, 'assets'), k: 1, n: 5 }, 16);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'page', page: 1, pages: 5 });
  // a failure on page 2+ is what the engine really emits: state 'error', incomplete, note 'page 2 of 5' (or 'store'); the block keeps saying waiting
  s = applyEvent(s, { type: 'run-end', job: job(A, 'assets'), result: 'failed', state: 'error', errorCode: '503', note: 'page 2 of 5', incomplete: true }, 17);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'waiting', retry: true }, 'a page 2+ failure is waiting, not an error line');
  s = applyEvent(s, { type: 'run-end', job: job(A, 'assets'), result: 'failed', state: 'error', errorCode: 'internal', note: 'store', incomplete: true }, 18);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'waiting', retry: true }, 'a store failure is waiting too');
  // a successful run-end clears an error line back to waiting
  s = applyEvent(s, { type: 'run-end', job: job(A, 'assets'), result: 'failed', state: 'error', errorCode: 'bad_params', message: 'x' }, 19);
  assert.equal(viewOf(s).chars[0]!.assets.kind, 'error');
  s = applyEvent(s, { type: 'run-end', job: job(A, 'assets'), result: 'ok', state: 'ok', errorCode: null }, 19);
  assert.deepEqual(viewOf(s).chars[0]!.assets, { kind: 'waiting' }, 'an ok run-end resets the error line');
  // a done block does not go back on a later run
  s = applyEvent(s, { type: 'run-start', job: job(B, 'assets') }, 20);
  s = applyEvent(s, { type: 'page', job: job(B, 'assets'), k: 1, n: 9 }, 21);
  assert.deepEqual(viewOf(s).chars[1]!.assets, { kind: 'done', items: 12 });
  // events of an unknown character change nothing
  assert.equal(applyEvent(s, { type: 'swap', job: job(99, 'assets'), rows: 5 }, 30).chars.length, 2);
  // places: m counts candidates without the fresh-row skip; an error row does not count as looked up
  const roots = [{ rootId: 1, rootType: 'item', items: 5 }, { rootId: 2, rootType: 'item', items: 3 }, { rootId: 3, rootType: 'other', items: 1 }, { rootId: 60003760, rootType: 'item', items: 9 }, { rootId: 4, rootType: 'station', items: 2 }];
  const p = placesProgress({ roots, npcStations: new Set([60003760]), systems: new Set(), rows: [{ structureId: 1, state: 'ok' }, { structureId: 2, state: 'error' }, { structureId: 3, state: 'forbidden' }] });
  assert.deepEqual(p, { done: 2, total: 3 });
});

// ---- UI part: the boot gate, Start, welcome focus, first-sync texts, Open Assets ------------------------------------------------------------
function uiRig(opts: { chars?: number[]; firstRunDone?: boolean } = {}) {
  const ids = opts.chars ?? [A, B, C];
  const fx = handFixture(20, 64);
  const h = fakeHost({ start: T0, characters: ids.map(id => ({ id, name: `C${id}` })), esi: { pageSize: 20 }, settings: { hourlyDays: 90 } });
  for (const [id, list] of [[A, fx.A], [B, fx.B], [C, fx.C]] as const) h.esi.account(id, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES, SCOPE_WALLET], assets: list as EsiAssetRow[] });
  h.esi.structure(STRUCTURE, { name: 'Keepstar', access: 'ok' });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const spy = new SpyEsi(h);
  const host = { ...h, esi: spy };
  const dom = makeDom();
  const meta = () => Object.fromEntries((h.db.raw.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map(r => [r.key, r.value]));
  return { h, host, spy, dom, fx, meta };
}
const findAllCls = (n: any, c: string, out: any[] = []): any[] => {
  if ((n.getAttribute?.('class') ?? '').split(' ').includes(c)) out.push(n);
  for (const k of n.childNodes ?? []) if (k.nodeType === 1) findAllCls(k, c, out);
  return out;
};
const cls = (n: { getAttribute(k: string): string | null }) => (n.getAttribute('class') ?? '').split(' ');
const findCls = (n: any, c: string): any => {
  if (cls(n).includes(c)) return n;
  for (const k of n.childNodes) { if (k.nodeType !== 1) continue; const r = findCls(k, c); if (r) return r; }
  return undefined;
};

test('I1 UI: before Start nothing is called, S01 has the focus on Start; Start writes the meta rows and starts the engine', async () => {
  const { h, host, spy, dom, meta } = uiRig();
  const app = await boot(host, dom.doc, dom.root);
  assert.equal(app.screen(), 'intro');
  assert.deepEqual(textsOf(dom.root).slice(0, 2), ['Assets', 'Assets keeps a list of everything your characters own on this computer, so you can find any item, see what is in each place and what it is worth.']);
  assert.ok(textsOf(dom.root).includes('Characters it will read (3)'));
  assert.ok(textsOf(dom.root).includes("It reads your characters' assets, wallet, market orders, industry jobs, contracts and structure names from ESI through EVE-Cyno. It has no internet access of its own. Other plugins see only what you allow in Assets' settings."));
  const start = findCls(dom.root, 'primary');
  assert.equal(dom.doc.activeElement, start, 'S01 focus starts on Start');
  assert.equal(start.textContent, 'Start first sync');

  await h.clock.advance(10 * 60_000);
  assert.equal(spy.calls.length, 0, 'no ESI call before Start');
  assert.equal(meta().first_run_done_at, undefined);
  assert.equal((h.db.raw.prepare('SELECT count(*) AS n FROM sync_state').get() as { n: number }).n, 0, 'no sync_state row before Start');

  start.click();
  for (let i = 0; i < 20; i++) await h.clock.advance(100);
  assert.equal(app.screen(), 'first-sync');
  assert.equal(meta().first_run_done_at, String(T0 + 10 * 60_000));
  assert.equal(meta().hourly_days_applied, '90');
  assert.ok(spy.calls.length > 0, 'the first sync started');
  assert.ok(spy.calls[0]!.at - (T0 + 10 * 60_000) < 1000, 'no start-up spread: the first call comes right after the Start press');
  assert.ok(textsOf(dom.root).includes('Getting your assets'));
  assert.ok(textsOf(dom.root).some(t => /^Assets: page \d+ of \d+$/.test(t)));

  // the sync runs to the end; Open Assets is enabled once the first character is done and opens the shell
  const open = findCls(dom.root, 'primary');
  let ok = false;
  for (let t = 0; t < 15 * 60_000 && !ok; t += 100) { await h.clock.advance(100); ok = textsOf(dom.root).includes('Assets: nothing owned'); }
  assert.ok(ok, 'the empty character shows Assets: nothing owned');
  assert.ok(textsOf(dom.root).some(t => t === 'You can use Assets now for the characters that are done.' || t === 'Your assets are ready.'));
  assert.equal(open.hasAttribute('disabled'), false);
  open.click();
  assert.equal(app.screen(), 'shell');
  assert.ok(findCls(dom.root, 'as-tabs'), 'the shell is mounted');
  app.stop();
});

test('I1 UI: with Start already pressed the shell opens and the engine starts', async () => {
  const { h, host, spy, dom } = uiRig();
  await openStore(h.db);
  await pressStart(h);
  const app = await boot(host, dom.doc, dom.root);
  assert.equal(app.screen(), 'shell');
  for (let i = 0; i < 1300; i++) await h.clock.advance(100); // the start-up spread is at most 60 s
  assert.ok(spy.calls.length > 0, 'the engine is running');
  assert.equal(app.engine!.snapshot().firstRunDone, true);
  app.stop();
});

test('I1 UI: no characters shows S02 and starts nothing', async () => {
  const { h, host, spy, dom } = uiRig({ chars: [] });
  await openStore(h.db);
  await pressStart(h);
  const app = await boot(host, dom.doc, dom.root);
  assert.equal(app.screen(), 'no-characters');
  assert.ok(textsOf(dom.root).includes('No characters'));
  await h.clock.advance(60_000);
  assert.equal(spy.calls.length, 0);
  app.stop();
});

// A business scope the user never granted is a line in the block, but the block is not settled by it
test('firstsync: a business not_granted line does not settle the block; an asset one and a lost token do', () => {
  const ev = (state: string, kind: string) => ({ type: 'attention', job: { ownerCharId: 1, kind, subjectId: 1 }, state, errorCode: null }) as never;
  const start = initFirstSync([1]);
  for (const kind of ['wallet', 'journal', 'transactions', 'orders', 'jobs', 'contracts']) {
    const s = applyEvent(start, ev('scope_missing', kind), 0);
    assert.equal(s.chars[0]!.problems.length, 1);
    assert.equal(s.chars[0]!.settled, false, kind);
  }
  assert.equal(applyEvent(start, ev('scope_missing', 'assets'), 0).chars[0]!.settled, true);
  assert.equal(applyEvent(start, ev('reauth', 'wallet'), 0).chars[0]!.settled, true);
});

// `Wallet, orders, jobs, contracts: <i> of 6` counts the business kinds that finished an ok run; a kind not granted does not count
test('firstsync: the business count is the distinct business kinds with an ok run; other kinds and failed runs do not count', () => {
  const run = (kind: string, result: string) => ({ type: 'run-end', job: { ownerCharId: 1, kind, subjectId: 1 }, result }) as never;
  let s = initFirstSync([1, 2]);
  assert.deepEqual(s.chars[0]!.business, { done: 0, total: 6 });
  s = applyEvent(s, run('wallet', 'ok'), 0);
  s = applyEvent(s, run('wallet', 'ok'), 1);
  s = applyEvent(s, run('orders', 'ok'), 2);
  s = applyEvent(s, run('jobs', 'error'), 3);
  s = applyEvent(s, run('assets', 'ok'), 4);
  assert.deepEqual(s.chars[0]!.business, { done: 2, total: 6 });
  assert.deepEqual(s.chars[1]!.business, { done: 0, total: 6 });
  for (const k of ['journal', 'transactions', 'jobs', 'contracts']) s = applyEvent(s, run(k, 'ok'), 5);
  assert.deepEqual(s.chars[0]!.business, { done: 6, total: 6 });
});

test('S03 UI: an assets error is said in plain words (the code only in a title), with a Try again button that asks for that character', () => {
  const dom = makeDom();
  const asked: number[] = [];
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {}, onRetry: (id) => asked.push(id) });
  const blank = { names: null, places: null, business: { done: 0, total: 6 }, problems: [], done: false, settled: false };
  const v = {
    chars: [{ charId: 7, assets: { kind: 'error', code: 'bad_params', note: 'invalid ESI path' }, ...blank }, { charId: 8, assets: { kind: 'waiting' }, ...blank }],
    prices: 'loading', doneCount: 0, total: 2, canOpen: false, over: false, estimate: { timedPages: 0, ready: false, remainingPages: 0, msPerPage: null, remainingMs: null },
  } as unknown as FirstSyncView;
  ui.render(v, new Map([[7, 'Aster'], [8, 'Brennik']]));
  const texts = textsOf(ui.root);
  assert.ok(texts.includes('Assets: error. EVE-Cyno sent a request ESI cannot accept.'), JSON.stringify(texts));
  assert.ok(!texts.some(t => t.includes('bad_params')), 'no raw code in the visible text');
  assert.ok(findAllCls(ui.root, 'as-fs-l').some((u: any) => (u.childNodes as any[]).some(li => li.getAttribute?.('title') === 'bad_params: invalid ESI path')), 'the code is in a title');
  assert.equal(texts.filter(t => t === 'Assets: next in line').length, 1, 'only the other character is queued');
  const btns = findAllCls(ui.root, 'as-btn').filter((b: any) => b.textContent === 'Try again');
  assert.equal(btns.length, 1);
  btns[0].click();
  assert.deepEqual(asked, [7]);
});

test('S03 UI: the Try again button survives a redraw (same node, focus kept); while the job runs it says Trying again, is aria-disabled and keeps the focus', () => {
  const dom = makeDom();
  let asked = 0;
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {}, onRetry() { asked++; } });
  const blank = { names: null, places: null, business: { done: 0, total: 6 }, problems: [], done: false, settled: false };
  const view = (assets: unknown) => ({
    chars: [{ charId: 7, assets, ...blank }], prices: 'loading', doneCount: 0, total: 1, canOpen: false, over: false,
    estimate: { timedPages: 0, ready: false, remainingPages: 0, msPerPage: null, remainingMs: null },
  }) as unknown as FirstSyncView;
  const names = new Map([[7, 'Aster']]);
  const retryBtn = () => findAllCls(ui.root, 'as-btn').filter((b: any) => /^Try(ing)? again/.test(b.getAttribute('aria-label') ?? ''))[0];
  ui.render(view({ kind: 'error', code: 'bad_params', note: null }), names);
  const first = retryBtn();
  first.focus();
  assert.equal(dom.doc.activeElement, first);
  ui.render(view({ kind: 'error', code: 'bad_params', note: null }), names);
  assert.equal(retryBtn(), first, 'one button node per character across renders');
  assert.equal(dom.doc.activeElement, first, 'the focus is still on it');
  ui.render(view({ kind: 'error', code: 'bad_params', note: null, retrying: true }), names);
  assert.equal(retryBtn(), first);
  assert.equal(first.textContent, 'Trying again…');
  assert.equal(first.hasAttribute('disabled'), false, 'a disabled button cannot keep the focus');
  assert.equal(first.getAttribute('aria-disabled'), 'true');
  assert.equal(dom.doc.activeElement, first, 'the focus is still on the button while it retries');
  assert.equal(first.getAttribute('aria-label'), 'Trying again…: Aster, assets');
  first.click();
  assert.equal(asked, 0, 'a click while it retries is ignored');
  assert.ok(textsOf(ui.root).includes('Assets: trying again…'), JSON.stringify(textsOf(ui.root)));
  ui.render(view({ kind: 'error', code: 'bad_params', note: null }), names);
  assert.equal(first.textContent, 'Try again');
  assert.equal(first.hasAttribute('disabled'), false);
  assert.equal(first.hasAttribute('aria-disabled'), false);
  assert.equal(first.getAttribute('aria-label'), 'Try again: Aster, assets');
  assert.equal(dom.doc.activeElement, first);
  first.click();
  assert.equal(asked, 1);
});

test('I1 UI: the Try again button of the first-sync screen asks the engine for the assets job of that character', async () => {
  const { h, host, dom } = uiRig({ chars: [A] });
  await openStore(h.db);
  const app = await boot(host, dom.doc, dom.root);
  const tried: unknown[] = [];
  findCls(dom.root, 'primary').click();
  await h.clock.advance(100);
  assert.equal(app.screen(), 'first-sync');
  app.engine!.stop(); // nothing else draws on the screen; the test sends the events
  app.engine!.tryAgain = async (job) => { tried.push(job); return true; };
  app.engine!.events.emit({ type: 'run-end', job: { ownerCharId: A, kind: 'assets', subjectId: A }, result: 'failed', state: 'error', errorCode: 'bad_params', message: 'invalid ESI path' });
  const btn = findAllCls(dom.root, 'as-btn').find((b: any) => b.textContent === 'Try again');
  assert.ok(btn, 'the button is drawn');
  btn.click();
  assert.deepEqual(tried, [{ ownerCharId: A, kind: 'assets', subjectId: A }]);
  app.stop();
});

test('I3 UI: a failed ESI call is said in plain words, and the header stops promising minutes while a character waits for Try again', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {}, onRetry() {} });
  const blank = { names: null, places: null, business: { done: 0, total: 6 }, problems: [], done: false, settled: false };
  const est = { timedPages: 5, ready: true, remainingPages: 0, msPerPage: 1000, remainingMs: 0 };
  const v = (retrying: boolean, stopped = false) => ({
    chars: [{ charId: 7, assets: { kind: 'error', code: stopped ? 'bad_params' : '500', note: null, retrying, ...(stopped ? { stopped: true } : {}) }, ...blank }, { charId: 8, assets: { kind: 'done', items: 4 }, ...blank, done: true, settled: true }],
    prices: 'done', doneCount: 1, total: 2, canOpen: true, over: false, estimate: est,
  }) as unknown as FirstSyncView;
  ui.render(v(false), new Map([[7, 'Aster'], [8, 'Brennik']]));
  const texts = textsOf(ui.root);
  assert.ok(texts.includes('Assets: error. ESI is having trouble right now.'), JSON.stringify(texts));
  assert.ok(!texts.some(t => /ESI error 500/.test(t)), 'no raw code');
  assert.ok(texts.includes('ESI had trouble. EVE-Cyno tries again by itself, or press Try again.'), JSON.stringify(texts));
  assert.ok(!texts.some(t => t.startsWith('About')), 'no minutes promised');
  ui.render(v(false, true), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(textsOf(ui.root).includes('Waiting for you: press Try again.'), 'a job stopped for the session waits for the owner');
  ui.render(v(true), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(textsOf(ui.root).includes('About a minute more.'), 'a retry in flight is working again');
});

test('minor: characters settled by Assets not granted have no list either: the header does not say every list is in', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {}, onRetry() {} });
  const base = { names: null, places: null, business: { done: 6, total: 6 } };
  const est = { timedPages: 5, ready: true, remainingPages: 0, msPerPage: 1000, remainingMs: 0 };
  const v = {
    chars: [{ charId: 7, assets: { kind: 'waiting' }, ...base, problems: [{ kind: 'not_granted', data: 'Assets' }], done: false, settled: true }, { charId: 8, assets: { kind: 'done', items: 4 }, ...base, problems: [], done: true, settled: true }],
    prices: 'done', doneCount: 1, total: 2, canOpen: true, over: true, estimate: est,
  } as unknown as FirstSyncView;
  ui.render(v, new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(!textsOf(ui.root).includes('Every asset list is in.'), JSON.stringify(textsOf(ui.root)));
  assert.ok(textsOf(ui.root).includes('1 character has no asset list.'), JSON.stringify(textsOf(ui.root)));
});

test('R1: the model marks a failed first call stopped only for the codes the engine stops for the session', () => {
  const run = (code: string) => {
    let s = initFirstSync([7]);
    s = applyEvent(s, { type: 'run-end', job: { ownerCharId: 7, kind: 'assets', subjectId: 7 }, result: 'failed', state: 'error', errorCode: code, message: 'x' }, 1);
    return s.chars[0]!.assets as { kind: string; stopped?: boolean };
  };
  for (const c of ['bad_params', 'internal', 'not_permitted']) assert.equal(run(c).stopped, true, c);
  for (const c of ['500', 'timeout', 'unavailable']) assert.notEqual(run(c).stopped, true, c);
});

test('minor: the header does not say every list is in while a character that needs signing in again has none', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {}, onRetry() {} });
  const base = { names: null, places: null, business: { done: 0, total: 6 } };
  const est = { timedPages: 5, ready: true, remainingPages: 0, msPerPage: 1000, remainingMs: 0 };
  const v = {
    chars: [{ charId: 7, assets: { kind: 'waiting' }, ...base, problems: [{ kind: 'reauth' }], done: false, settled: true }, { charId: 8, assets: { kind: 'done', items: 4 }, ...base, problems: [], done: true, settled: true }],
    prices: 'done', doneCount: 1, total: 2, canOpen: true, over: true, estimate: est,
  } as unknown as FirstSyncView;
  ui.render(v, new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(textsOf(ui.root).includes('Waiting for you: re-authorise 1 character.'), JSON.stringify(textsOf(ui.root)));
  assert.ok(!textsOf(ui.root).includes('Every asset list is in.'));
});

// ---- "Assets: waiting" must not read as hung ----------------------------------------------------
function fsView(chars: Array<Record<string, unknown>>, o: Record<string, unknown> = {}): FirstSyncView {
  const blank = { assets: { kind: 'waiting' }, names: null, places: null, business: { done: 0, total: 6 }, problems: [], done: false, settled: false };
  return {
    chars: chars.map(c => ({ ...blank, ...c })), prices: 'loading', doneCount: 0, total: chars.length, canOpen: false, over: false,
    estimate: { timedPages: 0, ready: false, remainingPages: 0, msPerPage: null, remainingMs: null }, ...o,
  } as unknown as FirstSyncView;
}

test('S03 polish: a block with a page in flight says it is reading (no "waiting"); a queued block says it is next in line', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {} });
  ui.render(fsView([{ charId: 7, assets: { kind: 'reading' } }, { charId: 8, assets: { kind: 'waiting' } }]), new Map([[7, 'Aster'], [8, 'Brennik']]));
  const texts = textsOf(ui.root);
  assert.ok(texts.includes('Reading your assets…'), JSON.stringify(texts));
  assert.ok(texts.includes('Assets: next in line'), JSON.stringify(texts));
  assert.ok(!texts.some(t => /waiting/i.test(t)), 'the word "waiting" is not on the card');
  const bars = findAllCls(ui.root, 'as-prog');
  assert.equal(bars.length, 2);
  assert.deepEqual(bars.map((b: any) => b.getAttribute('data-state')), ['busy', 'wait'], 'the reading bar moves, the queued one is still');
  assert.ok(bars.every((b: any) => !b.hasAttribute('aria-valuenow')), 'both bars are indeterminate');
});

test('S03 polish: no "0 of 0" counters; the names line counts names, the places line shows once there is something to count', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {} });
  const done = { assets: { kind: 'done', items: 10 }, done: true, settled: true };
  ui.render(fsView([{ charId: 7, ...done, names: { done: 0, total: 0 }, places: { done: 0, total: 0 } }]), new Map([[7, 'Aster']]));
  assert.ok(!textsOf(ui.root).some(t => /0 of 0/.test(t)), JSON.stringify(textsOf(ui.root)));
  ui.render(fsView([{ charId: 7, ...done, names: { done: 0, total: 1500 }, places: { done: 0, total: 3 } }]), new Map([[7, 'Aster']]));
  assert.ok(textsOf(ui.root).includes('Ship and container names: 0 of 1500'), JSON.stringify(textsOf(ui.root)));
  assert.ok(textsOf(ui.root).includes('Places: 0 of 3 looked up'));
});

test('S03 polish: names are counted as names, not as lookup batches', async () => {
  const { runNames } = await import('../src/sync/names-run.js');
  const seen: Array<[number, number]> = [];
  const held = Array.from({ length: 2500 }, (_, i) => [1000 + i, 5, 1, null]);
  const store = { all: async () => ({ rows: held }), write: async () => undefined } as never;
  const esi = { lookup: async (r: { ids: number[] }) => ({ status: 200, body: r.ids.map(id => ({ item_id: id, name: `N${id}` })) }) } as never;
  await runNames({ esi, store, characterId: 1, ownerCharId: 1, holderId: 1, now: 1, shipOrContainer: new Set([5]), typeNameOf: () => 'Ship', onProgress: (d, t) => seen.push([d, t]) }).catch(() => undefined);
  assert.deepEqual(seen[0], [0, 2500], 'total = names to ask, not batches');
  assert.ok(seen.length === 1 || seen.at(-1)![0] === 2500, JSON.stringify(seen));
});

test('S03 polish: "Every asset list is in." never shows while a settled character has no list (re-authorise or Assets not granted); a missing Places grant leaves the asset list in', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {} });
  const E = 'Every asset list is in.';
  const cases: Array<Array<Record<string, unknown>>> = [
    [{ charId: 7, assets: { kind: 'done', items: 3 }, done: true, settled: true }, { charId: 8, problems: [{ kind: 'reauth' }], settled: true }],
    [{ charId: 7, assets: { kind: 'done', items: 3 }, done: true, settled: true }, { charId: 8, problems: [{ kind: 'not_granted', data: 'Assets' }], settled: true }],
    [{ charId: 7, assets: { kind: 'done', items: 3 }, done: true, settled: true }, { charId: 8, problems: [{ kind: 'reauth' }, { kind: 'not_granted', data: 'Assets' }], settled: true }],
  ];
  for (const chars of cases) {
    ui.render(fsView(chars, { over: true, doneCount: 1, canOpen: true }), new Map([[7, 'Aster'], [8, 'Brennik']]));
    assert.ok(!textsOf(ui.root).includes(E), JSON.stringify(chars[1]));
  }
  // the error state is not settled, so the sync is not over; the header must not claim it either
  ui.render(fsView([{ charId: 7, assets: { kind: 'done', items: 3 }, done: true, settled: true }, { charId: 8, assets: { kind: 'error', code: '503', note: null } }]), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(!textsOf(ui.root).includes(E));
  ui.render(fsView([{ charId: 7, assets: { kind: 'done', items: 3 }, done: true, settled: true }], { over: true, doneCount: 1, canOpen: true }), new Map([[7, 'Aster']]));
  assert.ok(textsOf(ui.root).includes(E), 'every list in: the sentence stays');
  ui.render(fsView([{ charId: 7, assets: { kind: 'done', items: 3 }, done: true, settled: true }, { charId: 8, assets: { kind: 'done', items: 2 }, problems: [{ kind: 'not_granted', data: 'Places' }], settled: true }], { over: true, doneCount: 1, canOpen: true }), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(textsOf(ui.root).includes(E), 'Places not granted: the asset list is in');
});

// ---- smaller status texts ------------------------------------------------------------------------------------------------------------------
test('round 4 (7): a lone character waiting for its retry is not "next in line"; with another reading it still is', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {} });
  ui.render(fsView([{ charId: 7, assets: { kind: 'waiting', retry: true } }]), new Map([[7, 'Aster']]));
  assert.ok(!textsOf(ui.root).includes('Assets: next in line'), JSON.stringify(textsOf(ui.root)));
  assert.ok(textsOf(ui.root).includes('Assets: trying again soon'), JSON.stringify(textsOf(ui.root)));
  ui.render(fsView([{ charId: 7, assets: { kind: 'waiting', retry: true } }, { charId: 8, assets: { kind: 'reading' } }]), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(textsOf(ui.root).includes('Assets: next in line'), JSON.stringify(textsOf(ui.root)));
});

test('round 4 (6): only characters without the Assets grant count as having no asset list', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {} });
  const done = { charId: 8, assets: { kind: 'done', items: 4 }, done: true, settled: true, business: { done: 6, total: 6 } };
  const other = { charId: 7, settled: true, business: { done: 6, total: 6 }, problems: [{ kind: 'not_granted', data: 'Orders' }] };
  ui.render(fsView([other, done], { over: true, canOpen: true }), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(!textsOf(ui.root).some((t) => /no asset list/.test(t)), JSON.stringify(textsOf(ui.root)));
  assert.ok(textsOf(ui.root).includes('Every asset list is in.'), JSON.stringify(textsOf(ui.root)));
});

test('round 4 (11): when every list is done the card says the assets are ready, not "for the characters that are done"', () => {
  const dom = makeDom();
  const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {} });
  const d = (id: number) => ({ charId: id, assets: { kind: 'done', items: 4 }, done: true, settled: true, business: { done: 6, total: 6 } });
  ui.render(fsView([d(7), d(8)], { over: true, canOpen: true, doneCount: 2 }), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(textsOf(ui.root).includes('Your assets are ready.'), JSON.stringify(textsOf(ui.root)));
  assert.ok(!textsOf(ui.root).some((t) => /characters that are done/.test(t)));
  ui.render(fsView([d(7), { charId: 8, assets: { kind: 'reading' } }], { canOpen: true, doneCount: 1 }), new Map([[7, 'Aster'], [8, 'Brennik']]));
  assert.ok(textsOf(ui.root).includes('You can use Assets now for the characters that are done.'), JSON.stringify(textsOf(ui.root)));
});

// ---- a first-sync assets run that leaves its job stopped for this session ----------------------------------
test('firstsync R3: an assets run-end with `stopped` shows the S03 error line, its Try again and "Waiting for you", for a store stop or a page 2+ call stop', () => {
  const job = { ownerCharId: A, kind: 'assets' as const, subjectId: A };
  const after = (e: EngineEvent): FirstSyncState => applyEvent(applyEvent(initFirstSync([A]), { type: 'run-start', job }, 1), e, 2);
  const cases: { what: string; e: EngineEvent; want: AssetsLine }[] = [
    { what: 'the runner persisted a store failure (a full database at the swap)', e: { type: 'run-end', job, result: 'failed', state: 'incomplete', errorCode: 'internal', note: 'store', incomplete: true, stopped: true }, want: { kind: 'error', code: 'internal', note: null, stopped: true } },
    { what: 'the outcome write failed (state null, the store code)', e: { type: 'run-end', job, result: 'failed', state: null, errorCode: 'too_large', note: 'store', stopped: true }, want: { kind: 'error', code: 'too_large', note: null, stopped: true } },
    { what: 'a call stop on page 2 (persisted incomplete)', e: { type: 'run-end', job, result: 'failed', state: 'error', errorCode: 'bad_params', note: 'page 2 of 5', incomplete: true, stopped: true }, want: { kind: 'error', code: 'bad_params', note: null, stopped: true } },
    { what: 'a not_found call stop (no state written)', e: { type: 'run-end', job, result: 'failed', state: null, errorCode: 'not_found', message: 'gone', stopped: true }, want: { kind: 'error', code: 'not_found', note: 'gone', stopped: true } },
  ];
  for (const c of cases) {
    const s = after(c.e);
    assert.deepEqual(viewOf(s).chars[0]!.assets, c.want, c.what);
    const dom = makeDom();
    const asked: number[] = [];
    const ui = createFirstSync(dom.doc, { clock: new FakeClock(0), onOpen() {}, onRetry: (id) => asked.push(id) });
    ui.render(viewOf(s), new Map([[A, 'Aster']]));
    const texts = textsOf(ui.root);
    assert.ok(texts.includes('Waiting for you: press Try again.'), `${c.what}: ${JSON.stringify(texts)}`);
    assert.ok(!texts.includes('Assets: trying again soon'), `${c.what}: no retry is promised`);
    const btn = findAllCls(ui.root, 'as-btn').find((b: any) => b.textContent === 'Try again');
    assert.ok(btn, `${c.what}: the Try again button`);
    btn.click();
    assert.deepEqual(asked, [A]);
  }
  // without the flag a page 2+ failure still waits for the engine's own retry
  assert.deepEqual(viewOf(after({ type: 'run-end', job, result: 'failed', state: 'error', errorCode: '503', note: 'page 2 of 5', incomplete: true })).chars[0]!.assets, { kind: 'waiting', retry: true });
});
