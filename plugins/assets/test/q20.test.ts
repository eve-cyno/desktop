// The sync report. The collector listens to the engine's events (no change of sync behaviour), keeps the numbers of the last 20 runs per
// character and formats them as text without a name or an id. Driven here by a full sync of the hand fixture and of generate(...) on the fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store/store.js';
import { Engine } from '../src/sync/engine.js';
import type { EngineEvent } from '../src/sync/events.js';
import { PLUGIN_VERSION, Q20Collector, Q20_RING, formatReport, reportFileName, type Q20Run } from '../src/sync/q20.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { generate, handFixture } from './fixtures/assets.js';
import { HOUR, T0, pressStart, testPack } from './helpers/rig.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// build/test/ -> the plugin root
const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin.json'), 'utf8')) as { version: string };

const IDS = [90000001, 90000002, 90000003];
const NAMES = ['Dask Morrow', 'Vexa Thorn', 'Ilen Qar'];
const STRUCTURE = 1020000000001;

async function rig(assets: EsiAssetRow[][]) {
  const h = fakeHost({ start: T0, characters: IDS.map((id, i) => ({ id, name: NAMES[i]! })), esi: { pageSize: 20 } });
  IDS.forEach((id, i) => h.esi.account(id, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: assets[i] ?? [] }));
  h.esi.structure(STRUCTURE, { name: 'Secret Keepstar', access: 'forbidden' });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const store = await openStore(h.db);
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => testPack() });
  const col = new Q20Collector({ now: () => h.clock.now(), version: PLUGIN_VERSION });
  engine.events.on((e) => col.onEvent(e));
  const events: EngineEvent[] = [];
  engine.events.on((e) => events.push(e));
  await pressStart(h);
  await engine.start({ spread: false });
  return { h, engine, col, events };
}

/** Runs the virtual clock until `n` cycles have ended. */
async function cycles(h: FakeHost, events: EngineEvent[], n: number): Promise<void> {
  for (let t = 0; t < 30 * 60_000 && events.filter((e) => e.type === 'cycle-end').length < n; t += 100) await h.clock.advance(100);
  assert.ok(events.filter((e) => e.type === 'cycle-end').length >= n, `${n} cycles ended`);
  for (let i = 0; i < 100; i++) await h.clock.advance(1000); // the follow-up jobs (names, places) of the cycle
}

const runsOf = (col: Q20Collector, id: number): Q20Run[] => {
  const s = col.summary();
  return s.runs.filter((r) => r.char === col.slots().indexOf(id) + 1);
};

test('Q20: a full first sync is summarised per character index, numbers only', async () => {
  const fx = handFixture(20, 4);
  const { h, col, events } = await rig([fx.A as EsiAssetRow[], fx.B as EsiAssetRow[], fx.C as EsiAssetRow[]]);
  await cycles(h, events, 1);
  const s = col.summary();
  assert.equal(s.v, 2);
  assert.ok(!JSON.stringify(s).match(/9000000[123]/), 'P3: the stored summary holds no character id');
  assert.equal(s.version, PLUGIN_VERSION);
  assert.deepEqual([...col.slots()].sort(), IDS);
  for (const [id, list] of [[IDS[0]!, fx.A], [IDS[1]!, fx.B], [IDS[2]!, fx.C]] as const) {
    const runs = runsOf(col, id);
    assert.equal(runs.length, 1);
    const r = runs[0]!;
    const pages = Math.max(1, Math.ceil(list.length / 20));
    assert.equal(r.outcome, 'ok');
    assert.equal(r.first, true);
    assert.equal(r.pages, pages);
    assert.equal(r.rowsPerPage.length, pages);
    assert.equal(r.totalRows, list.length);
    assert.equal(r.rowsPerPage.reduce((a, b) => a + b, 0), list.length);
    assert.equal(r.calls, pages, 'one call per page, no share waits');
    assert.equal(r.shareWaits, 0);
    assert.equal(r.notModified, 0);
    assert.equal(r.lastModified, 'all equal');
    assert.equal(r.lmDistinct, 1);
    assert.ok(r.etagDistinct >= 1 && r.etagDistinct <= pages);
    assert.equal(r.etagChanged, null, 'no earlier swap to compare with');
    assert.equal(r.version, PLUGIN_VERSION);
    assert.ok(r.startedAt.endsWith('Z') && r.finishedAt!.endsWith('Z'));
    assert.ok(r.durationMs! > 0 && r.durationMs === Date.parse(r.finishedAt!) - Date.parse(r.startedAt));
    assert.ok(r.firstSyncMs! >= r.durationMs!, 'the first-sync total covers the assets run');
    assert.ok(r.peakRows >= list.length);
    const hist = Object.values(r.flags).reduce((a, b) => a + b, 0);
    assert.equal(hist, list.length, 'the flag histogram counts every row');
  }
  const a = runsOf(col, IDS[0]!)[0]!;
  for (const flag of ['Hangar', 'Unlocked', 'Cargo', 'AssetSafety']) assert.ok((a.flags[flag] ?? 0) > 0, flag);
  const all = col.summary().runs;
  assert.ok(all.some((r) => r.names !== null && r.names.asked > 0 && r.names.returned >= 0 && r.names.none >= 0), 'the names job asked ids');
  assert.ok(all.some((r) => r.structures !== null && r.structures.lookups >= 1 && r.structures.forbidden >= 1), 'a structure lookup answered 403');
});

test('Q20: a changed list shows which pages changed their ETag and Last-Modified; an unchanged run reads every page, each a 304', async () => {
  const { h, col, events } = await rig([generate(50, 7) as EsiAssetRow[], [], []]);
  await cycles(h, events, 1);
  // A row at the front moves every page boundary: all three pages change.
  h.esi.mutate(IDS[0]!, (list) => { list.unshift({ ...list[0]!, item_id: 999_000_000_001 }); });
  await h.clock.advance(1.5 * HOUR); // one asset cycle falls in this window (timer 1 h)
  await cycles(h, events, 2);
  const [first, second] = runsOf(col, IDS[0]!);
  assert.equal(first!.pages, 3);
  assert.equal(second!.outcome, 'ok');
  assert.equal(second!.first, false);
  assert.equal(second!.totalRows, 51);
  assert.deepEqual(second!.rowsPerPage, [20, 20, 11]);
  assert.deepEqual(second!.etagChanged, [1, 2, 3]);
  assert.deepEqual(second!.lmChanged, [1, 2, 3]);
  await h.clock.advance(2 * HOUR);
  await cycles(h, events, 3);
  const third = runsOf(col, IDS[0]!)[2]!;
  assert.equal(third.outcome, 'unchanged');
  assert.equal(third.calls, 3);
  assert.equal(third.notModified, 3);
  assert.deepEqual(third.cachedPages, [1, 2, 3]);
  assert.deepEqual(third.rowsPerPage, [20, 20, 11]);
  assert.equal(third.totalRows, 51);
  assert.equal(third.firstSyncMs, null);
});

test('Q20 (F2b): a change on the last page only: the fresh page\'s Last-Modified count, the pages from cache, page 1 unchanged in the swap diff', async () => {
  const { h, col, events } = await rig([generate(50, 7) as EsiAssetRow[], [], []]);
  await cycles(h, events, 1);
  const first = runsOf(col, IDS[0]!)[0]!;
  assert.equal(first.lmDistinctFresh, 1, 'Q20-1: the fresh pages of one generation');
  assert.deepEqual(first.cachedPages, []);
  assert.deepEqual(first.sameEtagFresh, [], 'no earlier swap');
  h.esi.mutate(IDS[0]!, (list) => { list.push({ ...list[0]!, item_id: 999_000_000_002 }); }); // page 3 only
  await h.clock.advance(1.5 * HOUR);
  await cycles(h, events, 2);
  const second = runsOf(col, IDS[0]!)[1]!;
  assert.equal(second.outcome, 'ok');
  assert.deepEqual(second.cachedPages, [1, 2], 'Q20-2: pages 1 and 2 revalidated');
  assert.equal(second.lmDistinctFresh, 1);
  assert.equal(second.lmDistinct, 2, 'the revalidated pages keep their old Last-Modified');
  assert.deepEqual(second.sameEtagFresh, []);
  assert.deepEqual(second.etagChanged, [3], 'Q20-3: page 1 kept its ETag, a page-1 pre-skip would have missed this change');
  assert.deepEqual(second.lmChanged, [3]);
  const text = formatReport(col.summary(), h.clock.now());
  assert.match(text, /fresh pages: last-modified 1 distinct · from cache: pages 1, 2 · fresh with the last swap's etag: pages none/);
});

test('Q20 (F2b): a fresh page with the ETag of the last swap is listed (a 304 the broker did not flag); an older stored run without the fields still prints', () => {
  const col = new Q20Collector({ now: () => 1_800_000_000_000, version: '1' });
  const job = { ownerCharId: 5, kind: 'assets', subjectId: 5 } as const;
  const page = (k: number, fromCache: boolean, etag: string, lastModified: number): EngineEvent =>
    ({ type: 'call', job, call: 'page', page: k, status: 200, fromCache, shareWaits: 0, rows: 2, asked: null, none: 0, lastModified, etag });
  col.onEvent({ type: 'run-start', job });
  col.onEvent(page(1, false, '"a"', 1000));
  col.onEvent(page(2, false, '"b"', 1000));
  col.onEvent({ type: 'swap', job, rows: 4, flags: {} });
  col.onEvent({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  col.onEvent({ type: 'run-start', job });
  col.onEvent(page(1, false, '"a"', 1000)); // same ETag, not flagged fromCache
  col.onEvent(page(2, false, '"c"', 2000));
  col.onEvent({ type: 'swap', job, rows: 4, flags: {} });
  col.onEvent({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  const r = col.summary().runs[1]!;
  assert.deepEqual(r.sameEtagFresh, [1]);
  assert.equal(r.lmDistinctFresh, 2);
  const old = JSON.parse(JSON.stringify(col.summary())) as { runs: Record<string, unknown>[] };
  for (const x of old.runs) { delete x.lmDistinctFresh; delete x.cachedPages; delete x.sameEtagFresh; }
  const back = new Q20Collector({ now: () => 0, version: '1', initial: old, ids: col.slots() });
  assert.equal(back.summary().runs.length, 2, 'a run without the new fields still loads');
  assert.doesNotMatch(formatReport(back.summary(), 0), /fresh pages:/);
});

test('Q20 (F8): the page-count probes (page, status, rows) and the Expires spread of a run; a probe page without rows is not a page of the list', () => {
  const col = new Q20Collector({ now: () => 1_800_000_000_000, version: '1' });
  const job = { ownerCharId: 5, kind: 'assets', subjectId: 5 } as const;
  const call = (k: number, status: number, rows: number | null): EngineEvent =>
    ({ type: 'call', job, call: 'page', page: k, status, fromCache: status !== 404, shareWaits: 0, rows, asked: null, none: 0, lastModified: status === 404 ? null : 1000, etag: status === 404 ? null : `"${k}"` });
  // run 1: pages 1 and 2 from the cache, page 3 read past X-Pages (1 row), page 4 answers 404
  col.onEvent({ type: 'run-start', job });
  col.onEvent(call(1, 200, 20)); col.onEvent({ type: 'page', job, k: 1, n: 2 });
  col.onEvent(call(2, 200, 20)); col.onEvent({ type: 'page', job, k: 2, n: 2 });
  col.onEvent(call(3, 200, 20)); col.onEvent({ type: 'probe', job, page: 3, status: 200, rows: 20 }); col.onEvent({ type: 'page', job, k: 3, n: 3 });
  col.onEvent(call(4, 404, null)); col.onEvent({ type: 'probe', job, page: 4, status: 404, rows: null });
  col.onEvent({ type: 'pages-check', job, expiresSpreadMs: 1200 });
  col.onEvent({ type: 'swap', job, rows: 60, flags: {} });
  col.onEvent({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  // run 2: the probe page answers an empty list
  col.onEvent({ type: 'run-start', job });
  col.onEvent(call(1, 200, 20)); col.onEvent({ type: 'page', job, k: 1, n: 1 });
  col.onEvent(call(2, 200, 0)); col.onEvent({ type: 'probe', job, page: 2, status: 200, rows: 0 });
  col.onEvent({ type: 'pages-check', job, expiresSpreadMs: null });
  col.onEvent({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null, upToDate: true });
  const [r1, r2] = col.summary().runs;
  assert.deepEqual(r1!.probes, [{ page: 3, status: 200, rows: 20 }, { page: 4, status: 404, rows: null }]);
  assert.equal(r1!.expiresSpreadMs, 1200);
  assert.equal(r1!.calls, 4, 'the probe calls count');
  assert.equal(r1!.pages, 3);
  assert.deepEqual(r1!.rowsPerPage, [20, 20, 20]);
  assert.deepEqual(r2!.probes, [{ page: 2, status: 200, rows: 0 }]);
  assert.equal(r2!.expiresSpreadMs, null);
  assert.deepEqual(r2!.rowsPerPage, [20], 'the empty probe page is not a page of the list');
  assert.equal(r2!.pages, 1);
  const text = formatReport(col.summary(), 0);
  assert.match(text, /checks: expires spread 1200 ms · probes: page 3 200 \(20 rows\), page 4 404/);
  assert.match(text, /checks: expires spread - · probes: page 2 200 \(0 rows\)/);
  const old = JSON.parse(JSON.stringify(col.summary())) as { runs: Record<string, unknown>[] };
  for (const x of old.runs) { delete x.probes; delete x.expiresSpreadMs; }
  assert.doesNotMatch(formatReport(new Q20Collector({ now: () => 0, version: '1', initial: old, ids: col.slots() }).summary(), 0), /checks:/, 'an older stored run prints without the line');
});

test('Q20: a failed page after page 1 is incomplete with its note', async () => {
  const { h, col, events } = await rig([generate(50, 7) as EsiAssetRow[], [], []]);
  h.esi.fault({ path: /\/assets$/, page: 2 }, { status: 500 });
  await cycles(h, events, 1);
  const r = runsOf(col, IDS[0]!)[0]!;
  assert.equal(r.outcome, 'incomplete');
  assert.ok(r.note !== null && r.note.length > 0);
  assert.equal(r.pages, 3);
});

test('Q20: the ring keeps the last 20 runs of a character, older ones go; the summary survives JSON', () => {
  let t = 1_800_000_000_000;
  const col = new Q20Collector({ now: () => t, version: '9.9.9' });
  const job = { ownerCharId: 5, kind: 'assets', subjectId: 5 } as const;
  for (let i = 0; i < Q20_RING + 5; i++) {
    col.onEvent({ type: 'run-start', job });
    col.onEvent({ type: 'call', job, call: 'page', page: 1, status: 200, fromCache: false, shareWaits: 0, rows: i, asked: null, none: 0, lastModified: 1000, etag: '"a"' });
    t += 1000;
    col.onEvent({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  }
  const s = col.summary();
  assert.equal(s.runs.length, Q20_RING);
  assert.equal(s.runs[0]!.rowsPerPage[0], 5, 'the five oldest runs are gone');
  const back = new Q20Collector({ now: () => t, version: '9.9.9', initial: JSON.parse(JSON.stringify(s)), ids: col.slots() });
  assert.deepEqual(back.summary(), s);
  back.onEvent({ type: 'run-start', job });
  assert.equal(back.summary().runs.length, Q20_RING, 'still bounded after a restart');
  assert.deepEqual(back.slots(), [5], 'the character keeps its index');
  assert.deepEqual(new Q20Collector({ now: () => t, version: '9.9.9', initial: JSON.parse(JSON.stringify(s)) }).summary().runs, [], 'without its owned index map a run belongs to nobody');
});

/** One finished, swapped assets run of `owner` with the given flags. */
function oneRun(col: Q20Collector, owner: number, flags: Record<string, number> = { Hangar: 2 }): void {
  const job = { ownerCharId: owner, kind: 'assets', subjectId: owner } as const;
  col.onEvent({ type: 'run-start', job });
  col.onEvent({ type: 'call', job, call: 'page', page: 1, status: 200, fromCache: false, shareWaits: 0, rows: 2, asked: null, none: 0, lastModified: 1000, etag: '"a"' });
  col.onEvent({ type: 'swap', job, rows: 2, flags });
  col.onEvent({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
}

test('Q20 (F4 I4): drop removes the ids with their runs and last; another character keeps its index, and a new one takes the free slot', () => {
  const col = new Q20Collector({ now: () => 1_800_000_000_000, version: '1' });
  oneRun(col, 11); oneRun(col, 22); oneRun(col, 33);
  assert.deepEqual(col.slots(), [11, 22, 33]);
  assert.equal(col.drop([22, 999]), true, 'something changed');
  const s = col.summary();
  assert.ok(!col.slots().includes(22), `no trace of the removed id: ${JSON.stringify(col.slots())}`);
  assert.deepEqual(s.runs.map((r) => r.char).sort(), [1, 3], 'its run is gone, the others keep their index');
  assert.deepEqual(Object.keys(s.last).sort(), ['1', '3'], 'its last-swap fingerprint is gone');
  assert.deepEqual(col.ownerIds().sort(), [11, 33]);
  assert.equal(col.drop([22]), false, 'nothing left to drop');
  oneRun(col, 44);
  assert.deepEqual(col.ownerIds().sort(), [11, 33, 44]);
  assert.equal(col.summary().runs.filter((r) => r.char === col.slots().indexOf(44) + 1).length, 1, 'a new character does not inherit the old runs');
  col.drop([33, 44]);
  assert.deepEqual(col.slots(), [11], 'trailing free slots are trimmed');
});

test('Q20 (F4 I4): retain keeps only the present characters; an empty list is not a removal of all', () => {
  const col = new Q20Collector({ now: () => 1_800_000_000_000, version: '1' });
  oneRun(col, 11); oneRun(col, 22);
  assert.equal(col.retain([11, 22]), false);
  assert.equal(col.retain([]), false, 'an empty list proves nothing here: the removal guard decides after 10 minutes');
  assert.equal(col.retain([22]), true);
  assert.deepEqual(col.ownerIds(), [22]);
  assert.ok(!col.slots().includes(11));
});

test('Q20 (F4 I4): a stored summary with a free slot loads without runs of that slot', () => {
  const col = new Q20Collector({ now: () => 1_800_000_000_000, version: '1' });
  oneRun(col, 11); oneRun(col, 22); oneRun(col, 33);
  col.drop([22]);
  const back = new Q20Collector({ now: () => 0, version: '1', initial: JSON.parse(JSON.stringify(col.summary())), ids: col.slots() });
  assert.deepEqual(back.summary(), col.summary());
  const poisoned = JSON.parse(JSON.stringify(col.summary())) as { runs: { char: number }[]; last: Record<string, unknown> };
  poisoned.runs.push({ ...poisoned.runs[0]!, char: 2 });
  poisoned.last['2'] = { lm: [], etag: [], rows: 0 };
  const clean = new Q20Collector({ now: () => 0, version: '1', initial: poisoned, ids: col.slots() });
  assert.ok(clean.summary().runs.every((r) => r.char !== 2) && !('2' in clean.summary().last));
});

test('Q20 (F4 minor): a flag name like constructor or __proto__ is a key of its own, not an inherited property', () => {
  const col = new Q20Collector({ now: () => 1_800_000_000_000, version: '1' });
  const flags = JSON.parse('{"constructor": 2, "toString": 1, "__proto__": 4, "Hangar": 3}') as Record<string, number>;
  oneRun(col, 11, flags);
  const out = col.summary().runs[0]!.flags;
  assert.deepEqual(Object.entries(out).sort(), [['Hangar', 3], ['__proto__', 4], ['constructor', 2], ['toString', 1]]);
  assert.ok(Object.values(out).every((n) => typeof n === 'number'));
  assert.equal((JSON.parse(JSON.stringify(col.summary())) as { runs: { flags: Record<string, number> }[] }).runs[0]!.flags['constructor'], 2);
  assert.match(formatReport(col.summary(), 0), /flags: __proto__ 4, Hangar 3, constructor 2, toString 1/);
});

test('Q20: unreadable stored data gives an empty summary', () => {
  for (const initial of [null, 7, 'x', { v: 3 }, { v: 2, runs: 'no' }, { v: 1, runs: 'no' }, { v: 1, ids: [1], runs: [{ char: 'x' }] }]) {
    const col = new Q20Collector({ now: () => 0, version: '1', initial });
    assert.deepEqual(col.summary().runs, []);
  }
});

test('Q20: the report holds no character name, id, item name or type id; characters are c1, c2, c3', async () => {
  const fx = handFixture(20, 4);
  const { h, col, events } = await rig([fx.A as EsiAssetRow[], fx.B as EsiAssetRow[], fx.C as EsiAssetRow[]]);
  await cycles(h, events, 1);
  const text = formatReport(col.summary(), h.clock.now());
  for (const bad of [...NAMES, ...IDS.map(String), 'Tritanium', 'Mammoth', 'Keepstar', String(STRUCTURE)]) assert.ok(!text.includes(bad), `no ${bad}`);
  for (const c of ['c1', 'c2', 'c3']) assert.match(text, new RegExp(`^${c}$`, 'm'));
  assert.match(text, /plugin \d+\.\d+\.\d+/);
  assert.match(text, /first sync/);
  assert.match(text, /Hangar \d+/);
  assert.match(text, /last-modified: all equal \(1 distinct\)/);
  assert.match(text, /names: asked \d+, returned \d+, none \d+/);
  assert.match(text, /structures: lookups \d+, 403 \d+, negative cache hits \d+/);
  assert.match(text, /run 1 · \d{4}-\d{2}-\d{2}T[\d:.]+Z to \d{4}-\d{2}-\d{2}T[\d:.]+Z · \d+ ms · ok/);
});

test('Q20: the report of an empty summary says so; the file name carries the UTC date', () => {
  const col = new Q20Collector({ now: () => 0, version: '1' });
  assert.match(formatReport(col.summary(), 0), /No sync run recorded yet\./);
  assert.equal(reportFileName(Date.UTC(2026, 10, 4, 23, 59)), 'assets-sync-report-2026-11-04.txt');
});

test('Q20: events carry no name, place, item or ISK (plan 6.7): call events hold counts, codes and header values only', async () => {
  const fx = handFixture(20, 4);
  const { h, events } = await rig([fx.A as EsiAssetRow[], [], []]);
  await cycles(h, events, 1);
  const calls = events.filter((e) => e.type === 'call');
  assert.ok(calls.length > 0);
  for (const c of calls) assert.deepEqual(Object.keys(c).sort(), ['asked', 'call', 'etag', 'fromCache', 'job', 'lastModified', 'none', 'page', 'rows', 'shareWaits', 'status', 'type']);
});

test('Q20: the plugin version of the report is the manifest version', () => {
  assert.equal(PLUGIN_VERSION, manifest.version);
});

test('Q20 (P3): a stored v1 summary hands its ids over once: the runs keep their index, the summary keeps no id', () => {
  const col = new Q20Collector({ now: () => 1_800_000_000_000, version: '1' });
  oneRun(col, 11); oneRun(col, 22);
  const v1 = { ...JSON.parse(JSON.stringify(col.summary())), v: 1, ids: [11, 22] };
  const back = new Q20Collector({ now: () => 0, version: '1', initial: v1 });
  assert.deepEqual(back.slots(), [11, 22]);
  assert.equal(back.summary().runs.length, 2);
  assert.equal(back.summary().v, 2);
  assert.ok(!('ids' in back.summary()) && !JSON.stringify(back.summary()).includes('22,'), 'no id in what is stored');
  assert.deepEqual(new Q20Collector({ now: () => 0, version: '1', initial: v1, ids: [22] }).summary().runs.map((r) => r.char), [1], 'an owned map wins over the v1 ids');
});
