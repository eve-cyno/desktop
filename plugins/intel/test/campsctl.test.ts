import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatasetName, DatasetResult } from '@eve-cyno/plugin-api';
import { CampsController } from '../src/app/campsctl.js';

function fixtureDir(): string {
  for (let up = 0; up < 8; up++) {
    const d = join(process.cwd(), ...Array(up).fill('..'), 'plugins', 'intel', 'test', 'fixtures');
    if (existsSync(join(d, 'lines.json'))) return d;
  }
  throw new Error('fixtures missing');
}
const fx = (f: string): unknown => JSON.parse(readFileSync(join(fixtureDir(), f), 'utf8'));
const FILES: Record<DatasetName, string> = { 'intel-gates-now': 'intel-gates-now.v1.golden.json', 'intel-systems-hour': 'intel-systems-hour.v1.golden.json', 'intel-gates-profile': 'intel-gates-profile.v1.golden.json' };

function rig() {
  let t = Date.parse('2026-11-14T12:00:30Z');
  const calls: DatasetName[] = [];
  const callTimes: number[] = [];
  let reply: (n: DatasetName) => DatasetResult = n => ({ ok: true, name: n, data: fx(FILES[n]), fetchedAt: t, stale: false });
  const timers = new Map<number, { at: number; fn: () => void }>();
  let id = 0;
  const ctl = new CampsController({
    dataset: async n => { calls.push(n); callTimes.push(t); return reply(n); },
    now: () => t,
    setTimer: (fn, ms) => { const h = ++id; timers.set(h, { at: t + ms, fn }); return h; },
    clearTimer: h => { timers.delete(h as number); },
  });
  // Runs due timers up to t + ms, one tick at a time, letting the async fetches settle.
  const advance = async (ms: number): Promise<void> => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      timers.delete(due[0]); t = due[1].at; due[1].fn();
      await new Promise<void>(r => { setImmediate(r); });
    }
    t = end;
  };
  const settle = (): Promise<void> => new Promise(r => { setImmediate(r); });
  return { ctl, calls, callTimes, advance, settle, timers, setReply: (f: typeof reply) => { reply = f; }, clock: () => t };
}
const count = (c: DatasetName[], n: DatasetName): number => c.filter(x => x === n).length;

test('no fetch while every view is off', async () => {
  const r = rig();
  await r.advance(10 * 60_000);
  assert.deepEqual(r.calls, []);
  r.ctl.want('camps', false);
  await r.advance(10 * 60_000);
  assert.deepEqual(r.calls, []);
  assert.equal(r.timers.size, 0);
  assert.equal(r.ctl.gatesNow(), null);
});

test('a view turning on fetches the gates at once and then every 60 s; the hour file stays off', async () => {
  const r = rig();
  r.ctl.want('camps', true);
  await r.settle();
  assert.deepEqual(r.calls, ['intel-gates-now']);
  assert.equal(r.ctl.gatesNow()?.kind, 'ok');
  await r.advance(5 * 60_000);
  assert.equal(count(r.calls, 'intel-gates-now'), 6);
  assert.equal(count(r.calls, 'intel-systems-hour'), 0);
  assert.equal(count(r.calls, 'intel-gates-profile'), 0);
});

test('hour file every 300 s while the roam view is on', async () => {
  const r = rig();
  r.ctl.want('roam', true);
  await r.settle();
  assert.equal(count(r.calls, 'intel-systems-hour'), 1);
  await r.advance(10 * 60_000);
  assert.equal(count(r.calls, 'intel-systems-hour'), 3);
  assert.equal(count(r.calls, 'intel-gates-now'), 11);
  assert.equal(r.ctl.systemsHour()?.kind, 'ok');
});

test('the profile loads on demand only, once per request and never on a timer', async () => {
  const r = rig();
  r.ctl.want('camps', true);
  await r.advance(2 * 60 * 60_000);
  assert.equal(count(r.calls, 'intel-gates-profile'), 0);
  assert.equal(r.ctl.profile(), null);
  await r.ctl.loadProfile();
  assert.equal(count(r.calls, 'intel-gates-profile'), 1);
  assert.equal(r.ctl.profile()?.kind, 'ok');
});

test('calls per minute stay far under the host limit of 60, all views on', async () => {
  const r = rig();
  for (const v of ['camps', 'route', 'roam', 'mapCamps'] as const) r.ctl.want(v, true);
  await r.advance(60 * 60_000);
  // Ticks at 0, 60 ... 3600 s give 61 gates calls; the hour file at 0, 300 ... 3600 s gives 13.
  assert.equal(count(r.calls, 'intel-gates-now'), 61);
  assert.equal(count(r.calls, 'intel-systems-hour'), 13);
  assert.equal(r.calls.length, 74);
  const perMinute = new Map<number, number>();
  for (const at of r.callTimes) perMinute.set(Math.floor(at / 60_000), (perMinute.get(Math.floor(at / 60_000)) ?? 0) + 1);
  assert.ok(Math.max(...perMinute.values()) <= 2, `max per minute: ${Math.max(...perMinute.values())}`);
});

test('stops fetching within one tick after the last view closes', async () => {
  const r = rig();
  r.ctl.want('camps', true);
  r.ctl.want('mapCamps', true);
  await r.advance(2 * 60_000);
  r.ctl.want('camps', false);
  await r.advance(2 * 60_000);
  const n = r.calls.length;
  assert.ok(n >= 3);
  assert.ok(r.timers.size > 0, 'one view still on');
  r.ctl.want('mapCamps', false);
  assert.equal(r.timers.size, 0, 'the timer is cleared at once');
  await r.advance(10 * 60_000);
  assert.equal(r.calls.length, n);
});

test('a refetch happens after the views come back, and onChange fires on each result', async () => {
  const r = rig();
  let changes = 0;
  r.ctl.onChange(() => { changes++; });
  r.ctl.want('route', true);
  await r.settle();
  assert.equal(changes, 1);
  r.ctl.want('route', false);
  await r.advance(5 * 60_000);
  r.ctl.want('route', true);
  await r.settle();
  assert.equal(count(r.calls, 'intel-gates-now'), 2);
  assert.equal(changes, 2);
});

test('failures are kept as a view state and the loop goes on; a throw does not stop it', async () => {
  const r = rig();
  r.setReply(() => ({ ok: false, reason: 'not_published', message: 'x' }));
  r.ctl.want('camps', true);
  await r.settle();
  assert.deepEqual(r.ctl.gatesNow(), { kind: 'not_published' });
  r.setReply(() => { throw new Error('rate_limited'); });
  await r.advance(60_000);
  assert.deepEqual(r.ctl.gatesNow(), { kind: 'unavailable' });
  r.setReply(n => ({ ok: true, name: n, data: fx(FILES[n]), fetchedAt: r.clock(), stale: false }));
  await r.advance(60_000);
  assert.equal(r.ctl.gatesNow()?.kind, 'ok');
});

const okAt = (n: DatasetName, genAt: string, t: number): DatasetResult => {
  const d = fx(FILES[n]) as Record<string, unknown>;
  return { ok: true, name: n, data: { ...d, generated_at: genAt }, fetchedAt: t, stale: false };
};

test('a result that lands after the last view is off is dropped: no state, no change event', async () => {
  const r = rig();
  let release: (v: DatasetResult) => void = () => undefined;
  let changes = 0;
  const ctl = new CampsController({
    dataset: () => new Promise<DatasetResult>(res => { release = res; }),
    now: r.clock, setTimer: () => 1, clearTimer: () => undefined,
  });
  ctl.onChange(() => { changes++; });
  ctl.want('mapCamps', true);
  await r.settle();
  ctl.want('mapCamps', false);
  release(okAt('intel-gates-now', '2026-11-14T12:00:00Z', r.clock()));
  await r.settle();
  assert.equal(ctl.gatesNow(), null);
  assert.equal(changes, 0);
});

test('an older result arriving after a newer one does not overwrite it', async () => {
  let t = Date.parse('2026-11-14T12:01:00Z');
  const pending: ((v: DatasetResult) => void)[] = [];
  const ctl = new CampsController({
    dataset: () => new Promise<DatasetResult>(res => { pending.push(res); }),
    now: () => t, setTimer: () => 1, clearTimer: () => undefined,
  });
  const settle = (): Promise<void> => new Promise(r => { setImmediate(r); });
  ctl.want('camps', true);
  await settle();
  ctl.want('camps', false);
  t += 61_000;
  ctl.want('camps', true);
  await settle();
  assert.equal(pending.length, 2);
  pending[1](okAt('intel-gates-now', '2026-11-14T12:02:00Z', t));
  await settle();
  const fresh = ctl.gatesNow();
  pending[0](okAt('intel-gates-now', '2026-11-14T11:00:00Z', t));
  await settle();
  assert.equal(ctl.gatesNow(), fresh);
  assert.equal(fresh?.kind === 'ok' ? fresh.ageSec : -1, 1);
});

test('toggle bursts: no gates call within 60 s of the last try, and the timer waits out the rest', async () => {
  const r = rig();
  r.ctl.want('camps', true);
  await r.settle();
  for (let i = 0; i < 5; i++) { r.ctl.want('camps', false); r.ctl.want('camps', true); await r.settle(); }
  assert.equal(count(r.calls, 'intel-gates-now'), 1);
  await r.advance(60_000);
  assert.equal(count(r.calls, 'intel-gates-now'), 2);
});

test('a rejected call keeps the previous ok view; a real host answer replaces it', async () => {
  const r = rig();
  r.ctl.want('camps', true);
  await r.settle();
  const good = r.ctl.gatesNow();
  assert.equal(good?.kind, 'ok');
  r.setReply(() => { throw new Error('rate_limited'); });
  await r.advance(60_000);
  assert.equal(r.ctl.gatesNow(), good);
  r.setReply(() => ({ ok: false, reason: 'not_published', message: 'x' }));
  await r.advance(60_000);
  assert.deepEqual(r.ctl.gatesNow(), { kind: 'not_published' });
});

test('a throwing listener does not reject the fetch or stop the others', async () => {
  const r = rig();
  const seen: number[] = [];
  r.ctl.onChange(() => { throw new Error('boom'); });
  r.ctl.onChange(() => { seen.push(1); });
  r.ctl.want('camps', true);
  await r.settle();
  assert.deepEqual(seen, [1]);
  assert.equal(r.ctl.gatesNow()?.kind, 'ok');
});

test('loadProfile shares an in-flight load and skips a fresh ok profile', async () => {
  const r = rig();
  await Promise.all([r.ctl.loadProfile(), r.ctl.loadProfile()]);
  assert.equal(count(r.calls, 'intel-gates-profile'), 1);
  await r.ctl.loadProfile();
  assert.equal(count(r.calls, 'intel-gates-profile'), 1);
  await r.advance(3600_000);
  await r.ctl.loadProfile();
  assert.equal(count(r.calls, 'intel-gates-profile'), 2);
});

test('the roam map switch alone keeps the hour file coming, and off lets it go', async () => {
  const r = rig();
  r.ctl.want('mapRoam', true);
  await r.settle();
  assert.equal(count(r.calls, 'intel-systems-hour'), 1);
  await r.advance(300_000);
  assert.equal(count(r.calls, 'intel-systems-hour'), 2);
  r.ctl.want('mapRoam', false);
  const n = r.calls.length;
  await r.advance(600_000);
  assert.equal(r.calls.length, n, 'no view on: nothing is fetched');
});

function stalled() {
  const t = Date.parse('2026-11-14T12:00:30Z');
  const calls: DatasetName[] = [];
  const pending: ((v: DatasetResult) => void)[] = [];
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => { setImmediate(r); }); };
  const ctl = new CampsController({
    dataset: n => { calls.push(n); if (pending.length === 0 && calls.length === 1) return new Promise<DatasetResult>(res => { pending.push(res); }); return Promise.resolve<DatasetResult>({ ok: true, name: n, data: fx(FILES[n]), fetchedAt: t, stale: false }); },
    now: () => t, setTimer: () => 1, clearTimer: () => undefined,
  });
  return { ctl, calls, pending, settle, t };
}

test('a quick tab switch: a gates fetch in flight, the view closes and opens again, and the data arrives at once (no 60 s wait)', async () => {
  const s = stalled();
  s.ctl.want('camps', true);
  await s.settle();
  s.ctl.want('camps', false);
  s.ctl.want('camps', true);
  s.pending[0](okAt('intel-gates-now', '2026-11-14T12:00:00Z', s.t));
  await s.settle();
  assert.equal(s.ctl.gatesNow()?.kind, 'ok');
  assert.equal(count(s.calls, 'intel-gates-now'), 1, 'the fresh result is kept: one request, no refetch');
});

test('a quick tab switch: the roam hour fetch in flight is not lost either', async () => {
  const t = Date.parse('2026-11-14T12:00:30Z');
  const pending: Record<string, (v: DatasetResult) => void> = {};
  let hourCalls = 0;
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => { setImmediate(r); }); };
  const ctl = new CampsController({
    dataset: n => {
      if (n === 'intel-systems-hour' && ++hourCalls === 1) return new Promise<DatasetResult>(res => { pending[n] = res; });
      return Promise.resolve<DatasetResult>({ ok: true, name: n, data: fx(FILES[n]), fetchedAt: t, stale: false });
    },
    now: () => t, setTimer: () => 1, clearTimer: () => undefined,
  });
  ctl.want('roam', true);
  await settle();
  ctl.want('roam', false);
  ctl.want('roam', true);
  pending['intel-systems-hour'](okAt('intel-systems-hour', '2026-11-14T12:00:00Z', t));
  await settle();
  assert.equal(ctl.systemsHour()?.kind, 'ok');
  assert.equal(hourCalls, 1, 'the fresh result is kept: one request, no refetch');
});

test('a tab switch that opens the new view first keeps the controller running throughout', async () => {
  const r = rig();
  r.ctl.want('camps', true);
  await r.settle();
  r.ctl.want('route', true);
  r.ctl.want('camps', false);
  assert.equal(r.timers.size, 1, 'the timer was never cleared');
  await r.settle();
  assert.equal(count(r.calls, 'intel-gates-now'), 1, 'no second request');
  assert.equal(r.ctl.gatesNow()?.kind, 'ok');
});
