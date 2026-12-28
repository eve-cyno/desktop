// The status engine against a scripted gamelog, a fake notifications namespace and fake timers (no Electron). Pilot names are 'Test Pilot n' only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent, GameEventBatch, GamelogCharacter } from '@eve-cyno/plugin-api';
import { FAMILIES, META_POLL_MS, STATUS_POST_MS, StatusEngine, toBusChip, toBusStatus } from '../src/app/status.js';
import { isToOverlay, type BusStatus, type ToOverlay } from '../src/bus.js';
import { defaultStatusSettings, type StatusSettings } from '../src/logic/statussettings.js';
import { CharacterState, CHIP_ORDER, QUIET_MS } from '../src/vendor/gamelog-state/index.js';
import type { Chip, StatusView } from '../src/vendor/gamelog-state/index.js';
import { clock } from './clock.js';
import { KEYS } from './fixtures.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const T0 = 1_000_000_000_000;
const [A, B, C, D, E] = KEYS;
const NAMES: Record<string, string> = { [A]: 'Test Pilot 1', [B]: 'Test Pilot 2', [C]: 'Test Pilot 3', [D]: 'Test Pilot 4', [E]: 'Test Pilot 5' };
const settle = (): Promise<void> => new Promise((r) => { setImmediate(r); });
const CLEARED: BusStatus = { level: 'none', frame: 'none', chip: null, more: [], late: false };

function rig(o: { keys?: string[]; gamelog?: boolean; notifications?: boolean; subscribeError?: unknown; holdSubscribe?: boolean} = {}) {
  const clk = clock();
  const now = (): number => T0 + clk.now();
  const posted: ToOverlay[] = [];
  const subs: Any[] = [];
  const shows: { title: string; body?: string; severity?: string }[] = [];
  let handler: ((b: GameEventBatch) => void) | null = null;
  let rows: GamelogCharacter[] = [];
  let showError: unknown = null;
  const r = {
    keys: o.keys ?? [A], active: null as string | null, settings: defaultStatusSettings() as StatusSettings, names: { ...NAMES },
  };
  const gate: (() => void)[] = [];
  const gamelog = {
    subscribe: async (p: Any) => { subs.push(p); if (o.holdSubscribe === true) await new Promise<void>((res) => { gate.push(res); }); if (o.subscribeError !== undefined) throw o.subscribeError; return { families: p.families }; },
    characters: async () => rows,
    onEvents: (h: (b: GameEventBatch) => void) => { handler = h; },
  };
  const notifications = { show: async (p: Any) => { shows.push(p); if (showError !== null) throw showError; return { id: `n${shows.length}` }; }, onOpened() {} };
  const engine = new StatusEngine(
    { gamelog: gamelog as Any, notifications: o.notifications === false ? undefined : (notifications as Any) },
    {
      post: (m) => { assert.ok(isToOverlay(m), `the bus guard refuses ${JSON.stringify(m)}`); posted.push(m); },
      overlayKeys: () => r.keys, activeKey: () => r.active, settings: () => r.settings, names: () => r.names, now,
      timers: clk,
    },
  );
  const ev = (key: string, kind: GameEvent['kind'], rest: Partial<GameEvent> = {}): GameEvent => {
    const rx = now();
    return { key, t: Math.floor((rx - 800) / 1000) * 1000, rx, kind, ...rest };
  };
  const e = {
    yield: (key: string) => ev(key, 'MiningYield', { amount: 100 }),
    stop: (key: string, stop: NonNullable<GameEvent['stop']> = 'HoldFull') => ev(key, 'MiningStop', { stop }),
    scramble: (key: string) => ev(key, 'Ewar', { ewar: 'scramble', direction: 'in' }),
    hit: (key: string, amount = 120, extra: Partial<GameEvent> = {}) => ev(key, 'DamageIn', { amount, direction: 'in', entityIsPlayer: true, entityRef: 1, ...extra }),
    rep: (key: string, amount = 80) => ev(key, 'RepIn', { amount, resource: 'shield', direction: 'in', entityRef: 2 }),
  };
  const send = (...events: GameEvent[]): void => { assert.ok(handler !== null, 'onEvents was registered'); handler!({ events, dropped: 0 }); };
  /** One second at a time for `seconds`; `plan(second)` lists the events sent at the start of that second. */
  const drive = (seconds: number, plan: (s: number) => GameEvent[] = () => []): void => {
    for (let s = 0; s < seconds; s++) { const evs = plan(s); if (evs.length > 0) send(...evs); clk.advance(1000); }
  };
  const statusOf = (key: string): Extract<ToOverlay, { t: 'status' }>[] => posted.filter((m): m is Extract<ToOverlay, { t: 'status' }> => m.t === 'status' && m.overlayKey === key);
  const lastOf = (key: string): BusStatus | null => statusOf(key).at(-1)?.view ?? null;
  return {
    clk, now, posted, subs, shows, engine, ev, e, send, drive, statusOf, lastOf, r,
    rows: (x: GamelogCharacter[]) => { rows = x; },
    failShows: (err: unknown) => { showError = err; },
    release: () => { while (gate.length > 0) gate.shift()!(); },
    start: async () => { await engine.start(); await settle(); },
  };
}
/** Mining at a steady cycle for `key` from second `phase`: three volleys, then nothing. */
const mining = (key: string, e: ReturnType<typeof rig>['e'], phase: number, period = 94) => (s: number): GameEvent[] =>
  s >= phase && s <= phase + 2 * period && (s - phase) % period === 0 ? [e.yield(key)] : [];

test('one subscribe with the four families and no replay', async () => {
  const t = rig();
  await t.start();
  assert.deepEqual(t.subs, [{ families: ['combat', 'ewar', 'mining', 'notice'], replay: 'none' }]);
  assert.deepEqual([...FAMILIES], ['combat', 'ewar', 'mining', 'notice']);
  t.drive(12, (s) => (s === 3 ? [t.e.scramble(A)] : []));
  t.engine.settingsChanged();
  assert.equal(t.subs.length, 1, 'ticks and settings changes never subscribe again');
  t.engine.stop();
});

test('a failed subscribe leaves the engine off', async () => {
  const t = rig({ subscribeError: Object.assign(new Error('x'), { code: 'not_permitted' }) });
  await t.start();
  t.drive(5);
  assert.equal(t.clk.pending(), 0, 'no timer runs');
  assert.deepEqual(t.posted, []);
  assert.equal(t.engine.urgent(), null);
});

test('a hot attack posts one status for that key, at most 4 per second', async () => {
  const t = rig();
  await t.start();
  t.send(t.e.hit(A));
  const first = t.statusOf(A);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.view.chip?.id, 'attack');
  assert.equal(first[0]!.view.frame, 'alert');
  assert.equal(t.statusOf(B).length, 0, 'only the key that fought');
  // 10 batches a second with a changing damage: the view changes every time, the posts do not follow
  const before = t.statusOf(A).length;
  for (let i = 0; i < 10; i++) { t.send(t.e.hit(A, 100 + i * 37)); t.clk.advance(100); }
  const n = t.statusOf(A).length - before;
  assert.ok(n >= 1 && n <= 4, `${n} posts in one second`);
  // never two posts closer than 250 ms: count every window of 250 ms
  const stamps: number[] = [];
  const t2 = rig();
  await t2.start();
  const orig = t2.posted.push.bind(t2.posted);
  t2.posted.push = (...m: ToOverlay[]) => { stamps.push(t2.clk.now()); return orig(...m); };
  for (let i = 0; i < 30; i++) { t2.send(t2.e.hit(A, 90 + i * 11)); t2.clk.advance(100); }
  assert.ok(stamps.length >= 2);
  for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i]! - stamps[i - 1]! >= STATUS_POST_MS, `posts ${stamps[i - 1]} and ${stamps[i]}`);
  t.engine.stop(); t2.engine.stop();
});

test('a view that flips faster than 250 ms is posted at most 4 times a second, and the last view always arrives', async () => {
  const t = rig();
  await t.start();
  t.drive(200, mining(A, t.e, 0));   // learned: active
  t.drive(1);
  const before = t.statusOf(A).length;
  const stamps: number[] = [];
  const orig = t.posted.push.bind(t.posted);
  t.posted.push = (...m: ToOverlay[]) => { stamps.push(t.clk.now()); return orig(...m); };
  // stop, volley, stop, volley ... every 50 ms for 2 s
  for (let i = 0; i < 40; i++) { t.send(i % 2 === 0 ? t.e.stop(A) : t.e.yield(A)); t.clk.advance(50); }
  const n = t.statusOf(A).length - before;
  assert.ok(n >= 2, `${n} posts: the view did flip`);
  assert.ok(n <= 9, `${n} posts in 2 s`);
  for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i]! - stamps[i - 1]! >= STATUS_POST_MS, `posts ${stamps[i - 1]} and ${stamps[i]}`);
  t.send(t.e.stop(A));
  t.clk.advance(STATUS_POST_MS);
  assert.equal(t.lastOf(A)?.chip?.id, 'miningStopped', 'the held-back post carries the newest view');
  t.engine.stop();
});

test('an unchanged view is not posted again', async () => {
  const t = rig();
  await t.start();
  t.send(t.e.scramble(A));
  t.drive(8);
  const n = t.statusOf(A).length;
  assert.ok(n >= 1);
  t.drive(2);
  assert.equal(t.statusOf(A).length, n, 'ticks alone post nothing while the view stays');
  assert.equal(t.lastOf(A)?.chip?.id, 'tackled');
  t.engine.stop();
});

test('notifications: tackled once; none for the active client, a muted key, a key without a window, or when off', async () => {
  const t = rig();
  await t.start();
  t.send(t.e.scramble(A));
  assert.equal(t.shows.length, 1);
  assert.deepEqual(t.shows[0], { title: 'Test Pilot 1 is tackled', body: 'Warp scrambled. This ship cannot warp or use a microwarpdrive.', severity: 'alert' });
  t.drive(6, () => [t.e.scramble(A)]);
  assert.equal(t.shows.length, 1, 'a renewed scramble is the same transition');
  t.engine.stop();

  const active = rig(); active.r.active = A; await active.start();
  active.send(active.e.scramble(A)); active.drive(3);
  assert.equal(active.shows.length, 0, 'the client in the foreground');
  assert.equal(active.lastOf(A)?.chip?.id, 'tackled', 'its chip still shows');
  active.engine.stop();

  const muted = rig(); muted.r.settings.muted = [A]; await muted.start();
  muted.send(muted.e.scramble(A)); muted.drive(3);
  assert.equal(muted.shows.length, 0, 'muted');
  assert.equal(muted.lastOf(A)?.chip?.id, 'tackled', 'its chip stays');
  muted.engine.stop();

  const none = rig({ keys: [B] }); await none.start();
  none.send(none.e.scramble(A)); none.drive(3);
  assert.equal(none.shows.length, 0, 'no window');
  assert.deepEqual(none.posted, [], 'no status either');
  none.engine.stop();

  const gone = rig(); await gone.start();
  gone.send(gone.e.scramble(A));
  assert.equal(gone.shows.length, 1);
  gone.engine.stop();

  const off = rig(); off.r.settings.notify.on = false; await off.start();
  off.send(off.e.scramble(A)); off.drive(3);
  assert.equal(off.shows.length, 0, 'master switch off');
  off.engine.stop();

  const per = rig(); per.r.settings.notify.per.tackled = false; await per.start();
  per.send(per.e.scramble(A)); per.drive(3);
  assert.equal(per.shows.length, 0, 'the chip switch off');
  assert.equal(per.lastOf(A)?.chip?.id, 'tackled');
  per.engine.stop();

  const nameless = rig(); delete (nameless.r.names as Any)[A]; await nameless.start();
  nameless.send(nameless.e.scramble(A));
  assert.equal(nameless.shows.length, 0, 'no name known: nothing to say');
  nameless.engine.stop();

  const nons = rig({ notifications: false }); await nons.start();
  nons.send(nons.e.scramble(A)); nons.drive(2);
  assert.equal(nons.lastOf(A)?.chip?.id, 'tackled', 'no notifications namespace: the chip still works');
  nons.engine.stop();
});

test('the active window changing between ticks is read at send time', async () => {
  const t = rig({ keys: [A, B] });
  await t.start();
  t.r.active = B;
  t.send(t.e.scramble(B));
  assert.equal(t.shows.length, 0);
  t.r.active = null;
  t.send(t.e.scramble(A));
  assert.equal(t.shows.length, 1);
  t.engine.stop();
});

test('local bucket 3 then 1 per 10 s; rate_limited swallowed', async () => {
  const t = rig({ keys: [A, B, C, D, E] });
  t.r.settings = { ...t.r.settings, holdS: { ...t.r.settings.holdS, tackled: 12 } };   // the tackles lapse after 12 s, as the timing below needs
  await t.start();
  t.send(t.e.scramble(A), t.e.scramble(B), t.e.scramble(C), t.e.scramble(D));
  assert.equal(t.shows.length, 3, 'a burst of 3');
  t.drive(5, (s) => (s === 4 ? [t.e.scramble(E)] : []));
  assert.equal(t.shows.length, 3, 'empty after 5 s');
  // the tackles lapse (12 s), new ones come at 20 s: two tokens have come back since the burst
  t.drive(20);
  const before = t.shows.length;
  t.send(t.e.scramble(A), t.e.scramble(B), t.e.scramble(C));
  assert.equal(t.shows.length - before, 2, 'about 1 token per 10 s');

  // rate_limited from the host is swallowed; any other error too, with nothing logged
  const u = rig();
  await u.start();
  const logged: unknown[][] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(saved) as (keyof typeof saved)[]) console[k] = (...a: unknown[]) => { logged.push(a); };
  try {
    u.failShows(Object.assign(new Error('Test Pilot 1 slow down'), { code: 'rate_limited' }));
    u.send(u.e.scramble(A));
    await settle();
    assert.equal(u.shows.length, 1);
    u.drive(30);
    u.failShows(Object.assign(new Error('boom Test Pilot 1'), { code: 'unavailable' }));
    u.send(u.e.hit(A));
    await settle();
    assert.equal(u.shows.length, 1, 'attack notifications are off by default');
    u.send(u.e.stop(A));  // not mining: no stop alarm
    u.drive(40);
    u.r.settings.notify.per.attack = true;
    u.engine.settingsChanged();
    u.drive(30, () => [u.e.hit(A, 130)]);
    await settle();
    assert.ok(u.shows.length >= 2, 'the engine goes on after the errors');
    assert.deepEqual(logged, [], 'nothing is logged');
  } finally { Object.assign(console, saved); }
  u.engine.stop();
  t.engine.stop();
});

test('a character switch: no stall notification, status cleared', async () => {
  const control = rig();
  await control.start();
  control.drive(520, mining(A, control.e, 0));
  assert.equal(control.lastOf(A)?.chip?.id, 'miningStalled', 'without the switch the miner stalls');
  assert.equal(control.shows.length, 1);
  assert.deepEqual(control.shows[0]!.title, 'Test Pilot 1 may have stopped mining');
  control.engine.stop();

  const t = rig();
  await t.start();
  t.drive(200, mining(A, t.e, 0));
  assert.equal(t.lastOf(A)?.chip?.id, 'miningActive');
  t.r.keys = [B];   // the window now holds another character
  t.drive(1);
  assert.deepEqual(t.lastOf(A), CLEARED, 'a key that left gets a cleared status');
  const posts = t.statusOf(A).length;
  t.drive(600);
  assert.equal(t.shows.length, 0, 'no stall for a character that has no window');
  assert.equal(t.statusOf(A).length, posts, 'the cleared status is sent once');
  assert.equal(t.engine.view(A), null);
  // back again: a fresh state, learning, not the old stall
  t.r.keys = [A];
  t.drive(2);
  assert.equal(t.shows.length, 0);
  assert.notEqual(t.lastOf(A)?.chip?.id, 'miningStalled');
  t.engine.stop();
});

test('urgent(): tackled over stalled, ties by longest, null for mining active only', async () => {
  const t = rig({ keys: [A, B, C, D] });
  await t.start();
  assert.equal(t.engine.urgent(), null, 'nothing yet');
  // B and C mine; B stops after three volleys and stalls, C keeps mining
  t.drive(500, (s) => [...mining(B, t.e, 0)(s), ...(s % 94 === 0 ? [t.e.yield(C)] : [])]);
  assert.equal(t.lastOf(B)?.chip?.id, 'miningStalled');
  assert.equal(t.lastOf(C)?.chip?.id, 'miningActive');
  assert.equal(t.engine.urgent(), B, 'stalled over active');
  // A is tackled: tackled over stalled
  t.send(t.e.scramble(A));
  assert.equal(t.engine.urgent(), A);
  // D is tackled too, later: the longest wins
  t.drive(3);
  t.send(t.e.scramble(D));
  t.drive(1);
  assert.equal(t.engine.urgent(), A, 'ties by longest');
  t.engine.stop();

  const only = rig({ keys: [A, B] });
  await only.start();
  only.drive(200, (s) => (s % 94 === 0 ? [only.e.yield(A), only.e.yield(B)] : []));
  assert.equal(only.lastOf(A)?.chip?.id, 'miningActive');
  assert.equal(only.engine.urgent(), null, 'mining active ranks last');
  only.engine.stop();

  // only alert and attention chips are urgent: a lone repaired chip is not
  const rep = rig({ keys: [A, B] });
  await rep.start();
  rep.drive(6, () => [rep.e.rep(A)]);
  assert.equal(rep.lastOf(A)?.chip?.id, 'repaired');
  assert.equal(rep.engine.urgent(), null, 'a lone repaired chip is never urgent');
  // repaired on one key and stalled on another: the stalled key
  rep.drive(500, (s) => [...mining(B, rep.e, 0)(s), ...(s >= 490 ? [rep.e.rep(A)] : [])]);
  assert.equal(rep.lastOf(B)?.chip?.id, 'miningStalled');
  assert.equal(rep.lastOf(A)?.chip?.id, 'repaired');
  assert.equal(rep.engine.urgent(), B);
  rep.engine.stop();

  const gone = rig({ keys: [A] });
  await gone.start();
  gone.send(gone.e.scramble(A));
  assert.equal(gone.engine.urgent(), A);
  gone.r.keys = [B];
  assert.equal(gone.engine.urgent(), null, 'only among the overlay keys');
  gone.engine.stop();
});

test('T_hot 200 applies without a new subscribe', async () => {
  const t = rig();
  await t.start();
  t.drive(6, () => [t.e.hit(A, 120, { entityIsPlayer: false })]);
  assert.equal(t.lastOf(A)?.chip?.id, 'attack');
  t.r.settings = { ...t.r.settings, tHot: 200 };
  t.engine.settingsChanged();
  t.drive(8, () => [t.e.hit(A, 120, { entityIsPlayer: false })]);
  assert.notEqual(t.lastOf(A)?.chip?.id, 'attack', 'the same 120 HP/s is below 200');
  assert.equal(t.subs.length, 1);
  t.r.settings = { ...t.r.settings, tHot: 50 };
  t.engine.settingsChanged();
  t.drive(5, () => [t.e.hit(A, 120, { entityIsPlayer: false })]);
  assert.equal(t.lastOf(A)?.chip?.id, 'attack');
  assert.equal(t.subs.length, 1);
  t.engine.stop();
});

test('a hidden chip silences its notification even with the notification switch on', async () => {
  const t = rig();
  t.r.settings.chips.tackled = false;
  assert.equal(t.r.settings.notify.per.tackled, true, 'the notification switch stays on');
  await t.start();
  t.send(t.e.scramble(A));
  t.drive(3);
  assert.equal(t.shows.length, 0);
  assert.notEqual(t.lastOf(A)?.chip?.id, 'tackled');
  t.engine.stop();
});

test('frame is not an alert source: light damage raises a frame and no notification', async () => {
  const t = rig();
  t.r.settings.notify.per.attack = true;
  await t.start();
  t.drive(8, () => [t.e.hit(A, 10, { entityIsPlayer: false })]);
  assert.equal(t.lastOf(A)?.frame, 'attention');
  assert.equal(t.lastOf(A)?.chip, null);
  assert.equal(t.shows.length, 0);
  t.engine.stop();
});

test('mining stalled: the body counts from the last volley, 2:00 or more (94 s + 25 % + 3 s), never 0:00', async () => {
  const t = rig();
  await t.start();
  t.drive(520, mining(A, t.e, 0));
  assert.equal(t.shows.length, 1);
  const m = /No mining cycle for (\d+):(\d\d); the usual cycle is 94 s\. It may have stopped on purpose\./.exec(t.shows[0]!.body ?? '');
  assert.ok(m, t.shows[0]!.body ?? '');
  const secs = Number(m![1]) * 60 + Number(m![2]);
  assert.ok(secs >= 120, `reads ${m![0]}`);
  assert.equal(t.shows[0]!.severity, 'attention');
  const chip = t.lastOf(A)!.chip!;
  assert.equal(chip.id, 'miningStalled');
  assert.ok(chip.lastVolley !== undefined && chip.lastVolley < T0 + t.clk.now(), 'the chip carries PC time');
  t.engine.stop();
});

test('fleet stop: three stalls within 10 s send no stalled notification, the chips still show', async () => {
  const t = rig({ keys: [A, B, C] });
  await t.start();
  t.drive(560, (s) => [...mining(A, t.e, 0)(s), ...mining(B, t.e, 2)(s), ...mining(C, t.e, 4)(s)]);
  for (const k of [A, B, C]) assert.equal(t.lastOf(k)?.chip?.id, 'miningStalled', k);
  assert.equal(t.shows.length, 0, 'a deliberate fleet stop looks identical');
  t.engine.stop();

  const two = rig({ keys: [A, B, C] });
  await two.start();
  two.drive(560, (s) => [...mining(A, two.e, 0)(s), ...mining(B, two.e, 2)(s)]);
  assert.equal(two.shows.length, 2, 'two are not a fleet');
  assert.deepEqual(two.shows.map((s) => s.title).sort(), ['Test Pilot 1 may have stopped mining', 'Test Pilot 2 may have stopped mining']);
  two.engine.stop();

  const apart = rig({ keys: [A, B, C] });
  await apart.start();
  apart.drive(660, (s) => [...mining(A, apart.e, 0)(s), ...mining(B, apart.e, 40)(s), ...mining(C, apart.e, 80)(s)]);
  assert.equal(apart.shows.length, 3, 'three that stall far apart are three');
  apart.engine.stop();
});

test('fleet stop: a stalled miner that resumes inside the hold sends nothing', async () => {
  const t = rig();
  await t.start();
  // stall the miner, then mine again before the 10 s hold is over
  let resumed = false;
  for (let s = 0; s < 500 && !resumed; s++) {
    t.send(...mining(A, t.e, 0)(s));
    t.clk.advance(1000);
    if (t.lastOf(A)?.chip?.id === 'miningStalled') { t.send(t.e.yield(A)); t.clk.advance(1000); resumed = true; }
  }
  assert.ok(resumed, 'it stalled');
  t.drive(15);
  assert.equal(t.shows.length, 0);
  t.engine.stop();
});

test('mining stopped: the local bucket caps the volume, nothing extra', async () => {
  const t = rig({ keys: [A, B, C, D, E] });
  t.r.settings.notify.per.miningStopped = true;   // off by default since 2026-10-30
  await t.start();
  t.drive(3, () => [A, B, C, D, E].map((k) => t.e.yield(k)));
  t.send(...[A, B, C, D, E].map((k) => t.e.stop(k, 'HoldFull')));
  t.drive(2);
  assert.equal(t.shows.length, 3);
  assert.ok(t.shows.every((s) => s.title.endsWith(' stopped mining') && s.body === 'The ore hold is full.'), JSON.stringify(t.shows));
  assert.ok(t.shows.every((s) => s.severity === 'attention'));
  assert.equal(t.lastOf(E)?.chip?.id, 'miningStopped', 'the chips all show');
  t.engine.stop();
});

test('repaired: derived from the chip, only with its switch on', async () => {
  const off = rig();
  await off.start();
  off.drive(10, () => [off.e.rep(A)]);
  assert.equal(off.lastOf(A)?.chip?.id, 'repaired');
  assert.equal(off.shows.length, 0, 'off by default');
  off.engine.stop();

  const on = rig();
  on.r.settings.notify.per.repaired = true;
  await on.start();
  on.drive(10, () => [on.e.rep(A)]);
  assert.equal(on.shows.length, 1);
  assert.deepEqual(on.shows[0], { title: 'Test Pilot 1 is being repaired', body: 'Receiving 80 HP/s of remote repairs.', severity: 'normal' });
  on.drive(60);   // the spell ends
  assert.notEqual(on.lastOf(A)?.chip?.id, 'repaired');
  on.drive(10, () => [on.e.rep(A)]);
  assert.equal(on.shows.length, 2, 'a new spell is a new transition');
  on.engine.stop();
});

test('text never carries another name or entity', async () => {
  const t = rig();
  t.r.settings.notify.per.attack = true;
  t.r.settings.notify.per.repaired = true;
  await t.start();
  t.drive(6, () => [t.e.hit(A, 120, { entity: 'Evil Other Pilot[EVIL]', entityIsPlayer: true }), t.e.rep(A, 80), t.e.scramble(A)]);
  assert.ok(t.shows.length >= 2);
  const all = JSON.stringify([t.shows, t.posted]);
  assert.ok(!all.includes('Evil'), 'no entity in any text or status');
  for (const s of t.shows) assert.ok(s.title.startsWith('Test Pilot 1 '), s.title);
  t.engine.stop();
});

test('characters() every 5 s feeds the quiet and unsupported chips; present follows overlayKeys()', async () => {
  const t = rig({ keys: [A, B] });
  t.rows([
    { key: A, lastLineAt: T0, parsedShare: 1, eventLines: 3 },
    { key: B, lastLineAt: T0, parsedShare: 0.2, eventLines: 40 },
    { key: C, lastLineAt: T0 - 5 * QUIET_MS, parsedShare: 1, eventLines: 0 },
  ]);
  await t.start();
  t.clk.advance(META_POLL_MS);
  await settle();
  t.drive(Math.ceil(QUIET_MS / 1000) + 30);
  assert.equal(t.lastOf(A)?.chip?.id, 'quiet');
  assert.equal(t.lastOf(B)?.chip?.id, 'quiet');
  assert.ok(!t.lastOf(B)?.more.includes('unsupported'), 'a thumbnail never lists Log not readable');
  assert.ok(t.engine.view(B)?.more.includes('unsupported'), 'view() (the Characters table) keeps it');
  assert.equal(t.lastOf(C), null, 'a character without a window gets no status');
  assert.equal(t.engine.view(C), null);
  t.engine.stop();
});

test('urgent(): a client whose only chip is quiet is never urgent', async () => {
  const t = rig({ keys: [A, B] });
  t.rows([{ key: A, lastLineAt: T0, parsedShare: 1, eventLines: 3 }, { key: B, lastLineAt: T0, parsedShare: 1, eventLines: 3 }]);
  await t.start();
  t.clk.advance(META_POLL_MS);
  await settle();
  t.drive(Math.ceil(QUIET_MS / 1000) + 30);
  assert.equal(t.lastOf(A)?.chip?.id, 'quiet');
  assert.equal(t.lastOf(B)?.chip?.id, 'quiet');
  assert.equal(t.engine.urgent(), null, 'quiet is an info chip: no client is brought forward');
  t.engine.stop();
});

test('stallExtraWaitS changed on a running engine delays a stall that is already armed', async () => {
  const t = rig();
  await t.start();
  const plan = mining(A, t.e, 0);   // last volley at second 188, deadline about 308.5 s
  t.drive(290, plan);
  assert.notEqual(t.lastOf(A)?.chip?.id, 'miningStalled', 'not stalled yet');
  t.r.settings = { ...t.r.settings, stallExtraWaitS: 60 };
  t.engine.settingsChanged();
  let at = -1;
  for (let s = 290; s < 500 && at < 0; s++) { t.drive(1, () => plan(s)); if (t.lastOf(A)?.chip?.id === 'miningStalled') at = s + 1; }
  assert.ok(at >= 308 + 60 && at <= 312 + 60, `stalled seen at ${at} s, not at the old deadline (about 309 s)`);
  t.engine.stop();
});

test('a header-only log (lastLineAt 0) shows quiet only 10 minutes after the entry was added', async () => {
  const t = rig({ keys: [A] });
  t.rows([{ key: A, lastLineAt: 0, parsedShare: 1, eventLines: 0 }]);
  await t.start();
  t.clk.advance(META_POLL_MS);
  await settle();
  t.drive(Math.floor(QUIET_MS / 1000) - 60);
  assert.notEqual(t.lastOf(A)?.chip?.id, 'quiet', 'not quiet within the first 10 minutes');
  assert.ok(!(t.lastOf(A)?.more ?? []).includes('quiet'));
  t.drive(120);
  assert.equal(t.lastOf(A)?.chip?.id, 'quiet', 'quiet after 10 minutes without a line');
  assert.ok(!JSON.stringify(t.posted).includes('29'), 'no absurd minute count');
  t.engine.stop();
});

test('the states are viewed at least once a second', async () => {
  const proto = CharacterState.prototype as Any;
  const orig = proto.view;
  let calls = 0;
  proto.view = function (...a: unknown[]) { calls++; return orig.apply(this, a); };
  try {
    const t = rig({ keys: [A, B] });
    await t.start();
    calls = 0;
    t.clk.advance(10_000);
    assert.ok(calls >= 20, `${calls} views for 2 keys in 10 s`);
    t.engine.stop();
  } finally { proto.view = orig; }
});

test('stop() then start() while the first start() awaits the host leaves one tick chain', async () => {
  const t = rig({ holdSubscribe: true });
  const first = t.engine.start();
  t.engine.stop();
  const second = t.engine.start();
  await settle();
  t.release();
  await Promise.all([first, second]);
  await settle();
  assert.ok(t.clk.pending() <= 2, `${t.clk.pending()} timers: one tick and one poll`);
  const proto = CharacterState.prototype as Any;
  const orig = proto.view;
  let calls = 0;
  proto.view = function (...a: unknown[]) { calls++; return orig.apply(this, a); };
  try { t.clk.advance(10_000); } finally { proto.view = orig; }
  assert.ok(calls >= 20 && calls <= 40, `${calls} views for one key in 10 s (take and view per tick)`);
  t.engine.stop();
  assert.equal(t.clk.pending(), 0);
});

test('stop() ends the timers and the events', async () => {
  const t = rig();
  await t.start();
  t.engine.stop();
  assert.equal(t.clk.pending(), 0);
  t.send(t.e.scramble(A));
  t.drive(5);
  assert.deepEqual(t.posted, []);
  assert.equal(t.shows.length, 0);
});

test('Show statuses off: nothing is subscribed or ticking; on again subscribes with no replay and the state starts empty', async () => {
  const t = rig();
  t.r.settings = { ...t.r.settings, show: false };
  await t.start();
  assert.deepEqual(t.subs, []);
  assert.equal(t.clk.pending(), 0);
  t.send(t.e.scramble(A));
  t.drive(3);
  assert.deepEqual(t.posted, []);
  assert.equal(t.engine.view(A), null);
  assert.equal(t.engine.urgent(), null);
  assert.equal(t.shows.length, 0);
  t.r.settings = { ...t.r.settings, show: true };
  t.engine.settingsChanged();
  await settle();
  assert.deepEqual(t.subs, [{ families: ['combat', 'ewar', 'mining', 'notice'], replay: 'none' }]);
  assert.equal(t.lastOf(A), null, 'the scramble sent while it was off is not remembered');
  t.send(t.e.scramble(A));
  t.drive(2);
  assert.equal(t.lastOf(A)?.chip?.id, 'tackled');
  t.engine.stop();
});

test('Show statuses turned off while running: the chips are cleared once, the tick and the events stop, no notification, no urgent client', async () => {
  const t = rig({ keys: [A, B] });
  await t.start();
  t.send(t.e.scramble(A));
  t.drive(2);
  assert.equal(t.lastOf(A)?.chip?.id, 'tackled');
  assert.equal(t.engine.urgent(), A);
  const shown = t.shows.length;
  t.r.settings = { ...t.r.settings, show: false };
  t.engine.settingsChanged();
  assert.equal(t.lastOf(A)?.chip, null);
  assert.equal(t.lastOf(A)?.frame, 'none');
  assert.equal(t.lastOf(A)?.level, 'none');
  assert.equal(t.engine.urgent(), null);
  assert.equal(t.engine.view(A), null);
  assert.equal(t.clk.pending(), 0, 'no tick, no poll, no throttle timer');
  const n = t.posted.length;
  t.send(t.e.scramble(B), t.e.scramble(A));
  t.drive(20);
  assert.equal(t.posted.length, n, 'events are ignored');
  assert.equal(t.shows.length, shown);
  t.engine.stop();
});

test('stallExtraWaitS delays Mining stalled: the chip comes one cycle + tolerance after the last volley, or that many seconds later', async () => {
  const first = async (extraS: number): Promise<number> => {
    const t = rig();
    t.r.settings = { ...t.r.settings, stallExtraWaitS: extraS };
    await t.start();
    let at = -1;
    const plan = mining(A, t.e, 0);
    for (let s = 0; s < 700 && at < 0; s++) {
      t.drive(1, () => plan(s));
      if (t.lastOf(A)?.chip?.id === 'miningStalled') at = s + 1;
    }
    t.engine.stop();
    return at;
  };
  const base = await first(0);
  const late = await first(60);
  // last volley at second 188 (3 volleys, 94 s apart): deadline 188 + 94 + 23.5 + 3 = 308.5 s, seen by the 1 Hz tick
  assert.ok(base >= 309 && base <= 312, `no extra wait: ${base}`);
  assert.ok(late - base >= 59 && late - base <= 61, `60 s extra wait: ${late} vs ${base}`);
});

// ---- virtual time: minutes in milliseconds ------------------------------------------------------------------------------------------------------------
test('stall deadline = last yield + cycle + max(tolerance x cycle, 5 s) + extra wait + max(3 s, 2 x lag), seen by the 1 Hz tick', async () => {
  // yields at 0, P, 2P (log time rounds down to the second, the rig's lag is 800 ms); the chip is looked for every second
  for (const [period, tol, extra] of [[60, 25, 0], [60, 25, 60], [94, 10, 0], [10, 10, 0], [10, 100, 600], [4, 50, 5]] as const) {
    const t = rig();
    t.r.settings = { ...t.r.settings, tolerancePct: tol, stallExtraWaitS: extra };
    await t.start();
    const last = 2 * period;
    const lower = last + period + Math.max(Math.ceil(period * tol / 100), 5) + extra;   // before this: never
    let at = -1;
    const plan = mining(A, t.e, 0, period);
    for (let sec = 0; sec < lower + 20 && at < 0; sec++) { t.drive(1, () => plan(sec)); if (t.lastOf(A)?.chip?.id === 'miningStalled') at = sec + 1; }
    t.engine.stop();
    assert.ok(at >= lower + 3 - 1 && at <= lower + 3 + 3, `period ${period} tol ${tol} extra ${extra}: stalled seen at ${at} s, deadline ${lower} s + 3 s lag part`);
  }
});

test('tackled clears by the hold setting after the last scramble line: 30 s by default, 12 s and 60 s when set; the extra wait does not touch it', async () => {
  const run = async (holdS?: number): Promise<number> => {
    const t = rig();
    if (holdS !== undefined) t.r.settings = { ...t.r.settings, holdS: { ...t.r.settings.holdS, tackled: holdS } };
    await t.start();
    t.drive(3, () => [t.e.scramble(A)]);
    let gone = -1;
    for (let sec = 0; sec < 100 && gone < 0; sec++) { t.drive(1); if (t.lastOf(A)?.chip === null) gone = sec + 1; }
    t.engine.stop();
    return gone;
  };
  // the last line was sent at second 2 of the drive; the chip is gone when the hold (from the log second) has run out
  const d = await run();
  assert.ok(d >= 28 && d <= 31, `default: cleared ${d} s after the drive`);
  const short = await run(12);
  assert.ok(short >= 10 && short <= 13, `12 s: cleared ${short} s after the drive`);
  const long = await run(60);
  assert.ok(long >= 58 && long <= 61, `60 s: cleared ${long} s after the drive`);
});

test('a fleet of ten: two tackle waves of five and a fleet stop send at most the bucket and no stalled notification', async () => {
  const keys = Array.from({ length: 10 }, (_, i) => `${(i + 1).toString(16).padStart(32, '0')}`);
  const t = rig({ keys });
  keys.forEach((k, i) => { t.r.names[k] = `Test Pilot ${i + 1}`; });
  await t.start();
  const miner = (k: string, phase: number) => (sec: number): GameEvent[] => (sec >= phase && (sec - phase) % 60 === 0 ? [t.e.yield(k)] : []);   // staggered 60 s cycles, until the stop
  const plans = keys.map((k, i) => miner(k, i * 6));
  const waves = [300, 540];
  const stopAt = 720;
  t.drive(1000, (s) => {
    const ev = s < stopAt ? plans.flatMap((p) => p(s)) : [];
    for (const w of waves) if (s >= w && s < w + 4 && s % 2 === 0) for (let i = 0; i < 5; i++) ev.push(t.e.scramble(keys[i]));
    return ev;
  });
  const titles = t.shows.map((n) => n.title);
  const tackled = titles.filter((x) => x.endsWith(' is tackled')).length;
  assert.equal(titles.filter((x) => x.endsWith(' may have stopped mining')).length, 0, 'a fleet stop sends no stalled notification');
  assert.equal(tackled, titles.length, 'only tackled notifications');
  // per wave: the burst of 3, plus one more per 10 s of the 4 s the lines span
  assert.ok(tackled >= 4 && tackled <= 6, `${tackled} tackled notifications for two waves of five`);
  let stalled = 0;
  for (const k of keys) if (t.lastOf(k)?.chip?.id === 'miningStalled') stalled++;
  assert.equal(stalled, 10, 'every miner shows the chip');
  t.engine.stop();
});

test('view(): the guard-valid status of a key', async () => {
  const t = rig();
  await t.start();
  t.send(t.e.scramble(A));
  const v = t.engine.view(A)!;
  assert.equal(v.chip?.id, 'tackled');
  assert.ok(isToOverlay({ t: 'status', overlayKey: A, view: v }));
  assert.deepEqual(t.engine.view(B), null);
  t.engine.stop();
});

// ---- toBusChip: every chip of a real CharacterState.view() --------------------------------------------------------------------------------------
const LOG0 = 1_000_000_000_000;
const ls = (s: number): number => LOG0 + s * 1000;
const LAG = 800;
const sev = (s: number, kind: GameEvent['kind'], rest: Partial<GameEvent> = {}): GameEvent => ({ key: 'k', t: ls(s), rx: ls(s) + LAG, kind, ...rest });
const pc = (s: number): number => ls(s) + LAG;

function allViews(): StatusView[] {
  const out: StatusView[] = [];
  const mine = (st: CharacterState): void => { for (const x of [0, 94, 188]) st.feed(sev(x, 'MiningYield', { amount: 100 })); };
  // tackled, attack (with reps), jammed, mining stopped, quiet, unsupported
  const a = new CharacterState();
  mine(a);
  a.feed(sev(195, 'MiningStop', { stop: 'HoldFull' }));
  a.feed(sev(196, 'Ewar', { ewar: 'jam', direction: 'in' }));
  a.feed(sev(198, 'Ewar', { ewar: 'scramble', direction: 'in' }));
  for (let x = 198; x < 202; x++) {
    a.feed(sev(x, 'DamageIn', { amount: 120, direction: 'in', entityIsPlayer: true, entityRef: 1 }));
    a.feed(sev(x, 'RepIn', { amount: 80, resource: 'shield', direction: 'in', entityRef: 2 }));
  }
  a.meta({ present: true, lastLineAt: pc(202) - QUIET_MS, parsedShare: 0.4, eventLines: 20 });
  out.push(a.view(pc(202)));
  // stalled, repaired, quiet
  const b = new CharacterState();
  mine(b);
  for (let x = 480; x < 485; x++) b.feed(sev(x, 'RepIn', { amount: 80, resource: 'shield', direction: 'in', entityRef: 2 }));
  b.meta({ present: true, lastLineAt: pc(486) - QUIET_MS, parsedShare: 1, eventLines: 0 });
  out.push(b.view(pc(486)));
  // repaired and mining active; disruption
  const c = new CharacterState();
  mine(c);
  for (let x = 190; x < 195; x++) c.feed(sev(x, 'RepIn', { amount: 80, resource: 'armor', direction: 'in', entityRef: 2 }));
  c.feed(sev(193, 'Ewar', { ewar: 'disruption', direction: 'in' }));
  out.push(c.view(pc(196)));
  // mining stopped by depletion
  const d = new CharacterState();
  mine(d);
  d.feed(sev(190, 'MiningStop', { stop: 'AsteroidDepleted' }));
  out.push(d.view(pc(191)));
  return out;
}

test('toBusChip: every chip of real views passes the bus guard, in PC time, with no undefined field', () => {
  const seen = new Set<string>();
  for (const v of allViews()) {
    // PC time = log time + lag; the view itself comes from a state with that lag
    const toPc = (t: number): number => t + LAG;
    for (let i = 0; i < v.chips.length; i++) {
      const c = v.chips[i]!;
      const bc = toBusChip(c, toPc);
      seen.add(c.id);
      assert.equal(bc.since, c.since + LAG, `${c.id} since`);
      for (const f of ['until', 'lastVolley'] as const) {
        if (c[f] === undefined) assert.equal(f in bc, false, `${c.id} has no ${f}`);
        else assert.equal(bc[f], c[f]! + LAG, `${c.id} ${f}`);
      }
      for (const [k, val] of Object.entries(bc)) assert.ok(val !== undefined && !(typeof val === 'number' && !Number.isFinite(val)), `${c.id}.${k}`);
      const msg = { t: 'status', overlayKey: A, view: { level: c.level, frame: 'none' as const, chip: bc, more: [], late: false } };
      assert.ok(isToOverlay(msg), `${c.id}: ${JSON.stringify(bc)}`);
    }
    const whole = toBusStatus(v, toPc);
    assert.ok(isToOverlay({ t: 'status', overlayKey: A, view: whole }), JSON.stringify(whole));
    assert.deepEqual(whole.chip === null ? [] : [whole.chip.id, ...whole.more], v.chips.map((c) => c.id), 'chip and more keep the CHIP_ORDER order');
  }
  assert.deepEqual(CHIP_ORDER.filter((id) => !seen.has(id)), [], 'every chip went through');
});

test('toBusChip: a chip with no optional field stays without them', () => {
  const c: Chip = { id: 'miningStalled', level: 'attention', since: 5 };
  assert.deepEqual(toBusChip(c, (t) => t + 1000), { id: 'miningStalled', level: 'attention', since: 1005 });
  const m: Chip = { id: 'miningStopped', level: 'attention', since: 5, reason: 'TargetLost' };
  assert.deepEqual(toBusChip(m, (t) => t + 1000), { id: 'miningStopped', level: 'attention', since: 1005, reason: 'TargetLost' });
  const q: Chip = { id: 'attack', level: 'alert', since: 5, dpsIn: 119.6, repIn: 0.2 };
  assert.deepEqual(toBusChip(q, (t) => t), { id: 'attack', level: 'alert', since: 5, dpsIn: 120, repIn: 0 });
  const big: Chip = { id: 'attack', level: 'alert', since: 5, dpsIn: 1e9 };
  assert.equal(toBusChip(big, (t) => t).dpsIn, 1e7);
});

test('toBusStatus: frame off drops only the frame; chip, level and more stay', () => {
  const v = { level: 'alert', frame: 'alert', chips: [{ id: 'attack', level: 'alert', since: 5 }, { id: 'tackled', level: 'alert', since: 6 }], late: false } as unknown as Parameters<typeof toBusStatus>[0];
  const on = toBusStatus(v, (t) => t);
  assert.equal(on.frame, 'alert');
  const off = toBusStatus(v, (t) => t, false);
  assert.equal(off.frame, 'none');
  assert.deepEqual({ ...off, frame: 'alert' }, on);
});

test('toBusStatus: Log not readable is dropped for a thumbnail and kept for the Characters table', () => {
  type V = Parameters<typeof toBusStatus>[0];
  const only = { level: 'info', frame: 'none', chips: [{ id: 'unsupported', level: 'info', since: 5 }], late: false } as unknown as V;
  assert.equal(toBusStatus(only, (x) => x).chip?.id, 'unsupported', 'the table path keeps the chip');
  const thumb = toBusStatus(only, (x) => x, true, true);
  assert.equal(thumb.chip, null);
  assert.equal(thumb.level, 'none');
  assert.deepEqual(thumb.more, []);
  const both = { level: 'info', frame: 'none', chips: [{ id: 'quiet', level: 'info', since: 5 }, { id: 'unsupported', level: 'info', since: 5 }], late: false } as unknown as V;
  const t2 = toBusStatus(both, (x) => x, true, true);
  assert.equal(t2.chip?.id, 'quiet');
  assert.deepEqual(t2.more, []);
  assert.deepEqual(toBusStatus(both, (x) => x).more, ['unsupported']);
});
