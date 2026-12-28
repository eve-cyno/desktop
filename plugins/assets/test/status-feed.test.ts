// The status feed names the running character even when the run starts before the first input() call has filled the names (Start path).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusFeed } from '../src/pages/status-feed.js';
import { statusModel, type StatusInput } from '../src/logic/statusline.js';
import * as T from '../src/strings.js';
import type { HostPort } from '../src/ports.js';
import type { Store } from '../src/store/store.js';
import type { Engine } from '../src/sync/engine.js';

const base: StatusInput = { rows: [], price: null, names: new Map(), now: 1_000_000, basis: 'local', timeZone: 'UTC', staleHours: 6, syncPaused: false, cycle: null, running: new Set(), upToDate: null };
const job = { ownerCharId: 9001, kind: 'assets' as const, subjectId: 9001 };
function feed() {
  const host = {
    characters: { list: async () => [{ id: 9001, name: 'Alpha Pilot' }, { id: 9002, name: 'Bravo Pilot' }] },
    settings: { get: async () => ({}) },
    clock: { now: () => 1_000_000, timeZone: 'UTC' },
  } as unknown as HostPort;
  const store = { all: async () => ({ rows: [] }) } as unknown as Store;
  const engine = { snapshot: () => ({ cycle: { characters: 3, finished: 1, updated: 0 } }) } as unknown as Engine;
  return statusFeed(host, store, engine);
}

test('run-start before the first input(): the name shows once the names are loaded, and the line never has an empty name', async () => {
  const f = feed();
  f.onEvent({ type: 'cycle-start', characters: 3 }, false);
  f.onEvent({ type: 'run-start', job }, false);
  f.onEvent({ type: 'page', job, k: 1, n: 1 }, false);
  const input = await f.input();
  assert.equal(input.cycle?.who, 'Alpha Pilot');
  const text = statusModel(input).lines[0]!.text;
  assert.equal(text, 'Syncing 2 of 3 characters · Alpha Pilot: assets page 1 of 1');
});

test('a run for a character the host does not list leaves the name out instead of printing "· :"', async () => {
  const f = feed();
  f.onEvent({ type: 'run-start', job: { ...job, ownerCharId: 7, subjectId: 7 } }, false);
  const text = statusModel(await f.input()).lines[0]!.text;
  assert.equal(text, 'Syncing 2 of 3 characters · assets page 1 of 1');
});

test('syncing never renders an empty character name: no "· :", the name part is left out', () => {
  const none = statusModel({ ...base, cycle: { characters: 3, finished: 1, who: null, page: 1, pages: 1 } }).lines[0]!.text;
  assert.equal(none, 'Syncing 2 of 3 characters · assets page 1 of 1');
  assert.doesNotMatch(none, /· :|: assets/);
  assert.equal(T.S36.syncing(2, 3, '', 1, 1), none);
  assert.equal(T.S36.syncing(2, 3, 'Aster Quill', 1, 1), 'Syncing 2 of 3 characters · Aster Quill: assets page 1 of 1');
});

// ---- pause and storage notice inputs ---------------------------------------------------------------------------------------
test('S40: the pause is the later of the plugin pause and the guard; a snapshot without them means no pause', async () => {
  const mk = (snap: object) => statusFeed(
    { characters: { list: async () => [] }, settings: { get: async () => ({}) }, clock: { now: () => 1_000_000, timeZone: 'UTC' } } as unknown as HostPort,
    { all: async () => ({ rows: [] }) } as unknown as Store, { snapshot: () => ({ cycle: null, ...snap }) } as unknown as Engine);
  assert.equal((await mk({ pluginPausedUntil: 1_020_000, guardUntil: 1_050_000 }).input()).pausedUntil, 1_050_000);
  assert.equal((await mk({}).input()).pausedUntil, 0);
});

test('S41: db.usage() is read after a swap and then at most every 10 minutes; a failed read keeps the last one; no db means no reading', async () => {
  let now = 1_000_000, calls = 0, fail = false;
  const host = {
    characters: { list: async () => [] }, settings: { get: async () => ({}) }, clock: { now: () => now, timeZone: 'UTC' },
    db: { usage: async () => { calls++; if (fail) throw new Error('x'); return { bytes: 700 * 1048576, quotaBytes: 1024 * 1048576 }; } },
  } as unknown as HostPort;
  const f = statusFeed(host, { all: async () => ({ rows: [] }) } as unknown as Store, { snapshot: () => ({ cycle: null }) } as unknown as Engine);
  assert.deepEqual((await f.input()).storage, { usage: { bytes: 700 * 1048576, quotaBytes: 1024 * 1048576 }, fullAt: null });
  now += 5 * 60_000;
  await f.input();
  assert.equal(calls, 1, 'within 10 minutes: the reading is reused');
  f.onEvent({ type: 'swap', job, rows: 1 }, false);
  await f.input();
  assert.equal(calls, 2, 'a swap asks again');
  now += 10 * 60_000; fail = true;
  assert.equal((await f.input()).storage!.usage!.bytes, 700 * 1048576, 'a failed read keeps the last one');
  assert.equal(calls, 3);
  const bare = statusFeed({ characters: { list: async () => [] }, settings: { get: async () => ({}) }, clock: { now: () => now } } as unknown as HostPort,
    { all: async () => ({ rows: [] }) } as unknown as Store, { snapshot: () => ({ cycle: null }) } as unknown as Engine);
  assert.equal((await bare.input()).storage!.usage, null);
});

test('P7 fix 2: an assets run and a blueprints run interleaved keep their own pages and wording; run-end falls back to the other running job', async () => {
  const f = feed();
  const a = { ownerCharId: 9001, kind: 'assets' as const, subjectId: 9001 }, b = { ownerCharId: 9002, kind: 'blueprints' as const, subjectId: 9002 };
  f.onEvent({ type: 'cycle-start', characters: 3 }, false);
  f.onEvent({ type: 'run-start', job: a }, false);
  f.onEvent({ type: 'page', job: a, k: 2, n: 5 }, false);
  f.onEvent({ type: 'run-start', job: b }, false);
  f.onEvent({ type: 'page', job: b, k: 7, n: 20 }, false);
  f.onEvent({ type: 'page', job: a, k: 3, n: 5 }, false);
  let c = (await f.input()).cycle!;
  assert.deepEqual([c.who, c.page, c.pages, c.data], ['Bravo Pilot', 7, 20, 'blueprints'], 'the asset page 3 does not touch the blueprints line');
  f.onEvent({ type: 'run-end', job: b, result: 'ok', state: 'ok', errorCode: null }, false);
  c = (await f.input()).cycle!;
  assert.deepEqual([c.who, c.page, c.pages, c.data], ['Alpha Pilot', 3, 5, undefined], 'falls back to the asset run with its own pages');
});

// ---- the jobs the engine stopped for this session reach the status line
test('R3: input() passes the engine\'s stopped jobs on, without the station book (the marks own it) and without an owner the host does not list; prices stays', async () => {
  const stopped = [
    { job: { ownerCharId: 9001, kind: 'wallet', subjectId: 9001 }, by: 'store', code: 'internal', note: null },
    { job: { ownerCharId: 9001, kind: 'station_book', subjectId: 0 }, by: 'call', code: 'bad_params', note: null },
    { job: { ownerCharId: 7, kind: 'orders', subjectId: 7 }, by: 'call', code: 'bad_params', note: 'x' },
    { job: { ownerCharId: 0, kind: 'prices', subjectId: 0 }, by: 'call', code: 'internal', note: 'y' },
  ];
  const host = { characters: { list: async () => [{ id: 9001, name: 'Alpha Pilot' }] }, settings: { get: async () => ({}) }, clock: { now: () => 1_000_000, timeZone: 'UTC' } } as unknown as HostPort;
  const f = statusFeed(host, { all: async () => ({ rows: [] }) } as unknown as Store, { snapshot: () => ({ cycle: null, stopped }) } as unknown as Engine);
  assert.deepEqual((await f.input()).stopped, [
    { ownerCharId: 9001, kind: 'wallet', subjectId: 9001, by: 'store', code: 'internal', note: null },
    { ownerCharId: 0, kind: 'prices', subjectId: 0, by: 'call', code: 'internal', note: 'y' },
  ]);
  assert.deepEqual((await feed().input()).stopped, [], 'a snapshot without the field: nothing stopped');
});
