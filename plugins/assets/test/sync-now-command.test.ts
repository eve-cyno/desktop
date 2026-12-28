// The command `sync-now` (also the tile action) does what the shell's Sync now button does: nothing before Start, nothing the stops forbid
// (syncPaused, the plugin pause), and a repeated fire runs each job once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import type { HostPort } from '../src/ports.js';
import { openStore } from '../src/store/store.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, type EsiAssetRow } from './fakes/esi.js';
import { makeDom } from './fakes/dom.js';
import { SpyEsi, T0, pressStart } from './helpers/rig.js';

const ROW = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 1, location_id: 60003760, location_flag: 'Hangar', location_type: 'station', is_singleton: false });
const advance = async (h: FakeHost, ms: number, step = 1000): Promise<void> => { for (let t = 0; t < ms; t += step) await h.clock.advance(step); };
const syncRows = (h: FakeHost): number => (h.db.raw.prepare('SELECT COUNT(*) c FROM sync_state').get() as { c: number }).c;

async function rig(o: { started?: boolean; paused?: boolean; pluginPause?: boolean } = {}) {
  const h = fakeHost({ start: T0, characters: [{ id: 90000001, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: o.paused ?? false } });
  h.esi.account(90000001, { scopes: [SCOPE_ASSETS], assets: [ROW(1), ROW(2), ROW(3)] });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  // Installed before boot: a job that never synced starts on the first tick (no start-up spread), so a fault set after boot would come too late.
  if (o.pluginPause) h.esi.fault({ path: /\/assets$/, times: 1 }, { reject: 'rate_limited', message: 'plugin paused after too many ESI errors' });
  await openStore(h.db);
  if (o.started !== false) await pressStart(h);
  const spy = new SpyEsi(h);
  let handler: ((c: { id: string }) => void) | null = null;
  const host: HostPort = {
    esi: spy, db: h.db, data: h.data, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand,
    commands: { onCommand: (f) => { handler = f; } },
  };
  const dom = makeDom();
  const app = await boot(host, dom.doc, dom.root);
  return { h, spy, app, fire: (id = 'sync-now') => handler?.({ id }) };
}

test('F4 I6: before Start (the intro screen) sync-now calls nothing and creates no row', async () => {
  const r = await rig({ started: false });
  assert.equal(r.app.screen(), 'intro');
  assert.equal(r.app.engine, null);
  r.fire();
  await advance(r.h, 5 * 60_000, 5000);
  assert.equal(r.spy.calls.length, 0);
  assert.equal(syncRows(r.h), 0);
  assert.equal(r.app.engine, null, 'no implied Start');
  r.app.stop();
});

test('F4 I6: with Sync paused the command starts no call', async () => {
  const r = await rig({ paused: true });
  await advance(r.h, 90_000, 5000);
  const n = r.spy.calls.length;
  r.fire();
  await advance(r.h, 90_000, 5000);
  assert.equal(r.spy.calls.length, n);
  r.app.stop();
});

test('F4 I6: inside a plugin pause the command starts no call before the pause ends', async () => {
  const r = await rig({ pluginPause: true });
  await advance(r.h, 20_000, 500);
  const until = r.app.engine!.snapshot().pluginPausedUntil;
  assert.ok(until > r.h.clock.now(), 'the plugin is paused');
  const n = r.spy.calls.length;
  r.fire();
  await advance(r.h, until - r.h.clock.now() - 1000, 500);
  assert.equal(r.spy.calls.length, n, 'nothing before `until`');
  r.app.stop();
});

test('F4 I6: two fires run each job once (running, user-asked and the 60 s rule make the repeat idempotent)', async () => {
  const r = await rig();
  await advance(r.h, 5 * 60_000, 2000);
  const starts = new Map<string, number>();
  r.app.engine!.events.on((e) => { if (e.type === 'run-start') { const k = `${e.job.ownerCharId}/${e.job.kind}/${e.job.subjectId}`; starts.set(k, (starts.get(k) ?? 0) + 1); } });
  r.fire();
  r.fire();
  await advance(r.h, 60_000, 500);
  assert.ok([...starts.keys()].some((k) => k.includes('/assets/')), `the jobs ran: ${[...starts.keys()].join(', ')}`);
  for (const [k, n] of starts) assert.equal(n, 1, k);
  r.app.stop();
});

test('F4 I6: the command does what the Sync button does: the engine is asked once and the cycle is a user sync', async () => {
  const r = await rig({ paused: true });
  let calls = 0;
  r.app.engine!.syncNow = async () => { calls++; return 0; };
  r.fire();
  await r.h.clock.advance(1);
  assert.equal(calls, 1);
  r.fire('some-other-command');
  await r.h.clock.advance(1);
  assert.equal(calls, 1);
  r.app.stop();
});
