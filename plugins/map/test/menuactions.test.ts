import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiWaypointsParams, EsiWaypointsResult } from '@eve-cyno/plugin-api';
import { MSG, MenuController, type Outcome } from '../src/app/menuactions.js';
import type { CharRow } from '../src/app/characters.js';
import { indexOf, neighbours } from '../src/data/universe.js';
import type { FollowView } from '../src/logic/follow.js';
import { findRoute } from '../src/logic/route.js';
import { BLOCKED_TEXT, SENT_KEY, SendModel, sendError, type RouteSnapshot } from '../src/logic/sendflow.js';
import { bundled } from './bundled.js';

const u = bundled();
const J = indexOf(u, 30000142), A = indexOf(u, 30002187), XID = 30002187;
const path = findRoute(u, J, A, 'fastest', new Set())!;   // 11 jumps
const WALL = Array.from(neighbours(u, J), i => u.ids[i]);   // every way out of the start
const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)); };
const FOLLOW_1: FollowView = { source: { kind: 'char', id: 1 }, characterId: 1, systemIdx: J, paused: false, note: 'none' };
const NO_FOLLOW: FollowView = { source: null, characterId: null, systemIdx: null, paused: false, note: 'none' };
const ACTIVE_NONE: FollowView = { source: { kind: 'active' }, characterId: null, systemIdx: null, paused: false, note: 'active-no-character' };
const R_OLD = { from: 30000142, to: 30002187, mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at: 5 };
const ok = (p: EsiWaypointsParams): EsiWaypointsResult => p.characterIds.map(characterId => ({ characterId, ok: true as const }));

interface Opts { full?: string;
  n?: number; online?: (id: number) => boolean; every?: boolean; from?: number | null; avoid?: number[]; follow?: FollowView; windows?: boolean;
  panelOpen?: boolean; throwOutcomeOnce?: boolean;
  answer?: (p: EsiWaypointsParams) => EsiWaypointsResult | Promise<EsiWaypointsResult>; groups?: { id: string; name: string; characterIds: number[] }[]; available?: boolean;
  rules?: () => { avoid: number[]; throughZarzakh: boolean };
}
async function rig(o: Opts = {}) {
  const n = o.n ?? 3, online = o.online ?? (() => true);
  const chars = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `Pilot ${i + 1}` }));
  const calls: EsiWaypointsParams[] = [], order: string[] = [], outcomes: Outcome[] = [], store: Record<string, unknown> = {};
  let listed = 0, fed = 0, thrown = false;
  const model = new SendModel({
    characters: { list: async () => { listed++; return chars; }, groups: async () => o.groups ?? [] },
    esi: o.available === false ? {} : { setWaypoints: async p => { order.push('call'); calls.push(p); return o.answer ? o.answer(p) : ok(p); } },
    storage: { get: async ({ key }) => store[key], set: async ({ key, value }) => { store[key] = value; return true; } },
    universe: () => u, now: () => 1000, rules: o.rules,
  }, { characterIds: [], every: o.every ?? false });
  await model.refresh();
  const drawn: number[] = [], toggled: number[] = [];
  let shown: RouteSnapshot | null = null;   // the route the panel shows: the last one drawn
  const rows = (): CharRow[] => chars.map(c => ({ id: c.id, name: c.name, online: online(c.id), location: { kind: 'unknown' }, systemIdx: null, drawn: false }));
  const ctl = new MenuController({
    model,
    route: { toggleAvoid: id => { toggled.push(id); return o.full ?? null; }, inputs: () => ({ from: o.from === undefined ? J : o.from, mode: 'fastest', avoid: o.avoid ?? [], useJb: false }),
      routeTo: idx => { order.push('draw'); drawn.push(idx); shown = { path, from: u.ids[J], to: u.ids[idx], mode: 'fastest', avoid: [], useJb: false }; return shown; } },
    shownRoute: () => shown, routePanelOpen: () => o.panelOpen ?? false,
    universe: () => u, rows, follow: () => o.follow ?? FOLLOW_1, grants: () => ({ characters: true, esi: true, windows: o.windows ?? true }),
    bridges: () => undefined, view: () => 'universe', shortcutsOn: () => true, refreshFeed: async () => { fed++; }, onOutcome: x => { if (o.throwOutcomeOnce && !thrown) { thrown = true; throw new Error('toast draw failed'); } outcomes.push(x); },
  });
  const ctx = () => ctl.context(A, 'pointer', { x: 1, y: 2 })!;
  return { ctl, model, calls, order, outcomes, store, drawn, toggled, ctx, counts: () => ({ listed, fed }) };
}
const last = (r: { outcomes: Outcome[] }): Outcome => r.outcomes[r.outcomes.length - 1];
const sent = (o: Outcome) => { assert.equal(o.kind, 'sent'); return o as Extract<Outcome, { kind: 'sent' }>; };

test('context: a system target with the loaded lists, the follow state and the panel inputs', async () => {
  const r = await rig({ every: true });
  const c = r.ctx();
  assert.equal(c.targetName, u.names[A]); assert.equal(c.route.start, J); assert.deepEqual(c.route.path, path); assert.equal(c.route.every, true);
  assert.equal(c.send.shortcutId, 1); assert.equal(c.send.available, true); assert.equal(c.send.characters.length, 3);
  assert.deepEqual(c.at, { x: 1, y: 2 });
  assert.equal(r.ctl.context(-1, 'pointer', { x: 0, y: 0 }), null, 'no such system');
});

test('send to all online: exactly one setWaypoints, the destination, clear on; the route is drawn after the call', async () => {
  const r = await rig({ online: id => id !== 2 });
  r.ctl.runShortcut(A, 'route.send.all');
  assert.equal(r.calls.length, 1, 'the host call has started before any await');
  assert.deepEqual(r.calls[0], { characterIds: [1, 3], destinationIds: [XID], clearOtherWaypoints: true });
  await flush();
  assert.deepEqual(r.order, ['call', 'draw']); assert.deepEqual(r.drawn, [A]);
  const o = sent(last(r));
  assert.deepEqual(o.okIds, [1, 3]); assert.deepEqual(o.okNames, ['Pilot 1', 'Pilot 3']); assert.equal(o.destination, u.names[A]); assert.equal(o.from, u.names[J]);
  assert.equal(o.hops, 'destination'); assert.equal(o.waypoints, 1); assert.equal(o.again, null); assert.equal(o.rest, null);
  assert.deepEqual([...r.model.ticked], [], 'the panel selection is not touched');
  assert.equal(r.calls.length, 1, 'one action, one call');
});

test('the destination is sent whatever the map route is: X is the start sends [X] and draws nothing', async () => {
  const r = await rig({ from: A });
  r.ctl.runShortcut(A, 'route.send.all'); await flush();
  assert.deepEqual(r.calls[0].destinationIds, [XID]); assert.deepEqual(r.drawn, []);
  assert.equal(sent(last(r)).fell, null, 'no fallback is reported for the start itself');
});

test('no start: [X] goes, nothing is drawn, and the stored route has from = X', async () => {
  const r = await rig({ from: null, follow: NO_FOLLOW });
  const c = r.ctx(); r.ctl.sendAll(c); await flush();
  assert.deepEqual(r.calls[0].destinationIds, [XID]); assert.deepEqual(r.drawn, []);
  assert.equal(sent(last(r)).from, null);
  const e = (r.store[SENT_KEY] as Record<string, { from: number; to: number }>)['1'];
  assert.equal(e.from, XID); assert.equal(e.to, XID);
});

test('every jump: the found path goes in order, then the route is drawn', async () => {
  const r = await rig({ every: true });
  r.ctl.runShortcut(A, 'route.send.all'); await flush();
  assert.deepEqual(r.calls[0].destinationIds, path.slice(1).map(i => u.ids[i]));
  const o = sent(last(r)); assert.equal(o.hops, 'every'); assert.equal(o.waypoints, 11); assert.equal(o.fell, null);
  assert.deepEqual(r.order, ['call', 'draw']);
  assert.equal((r.store[SENT_KEY] as Record<string, { hops: string }>)['1'].hops, 'every');
});

test('every jump with no path falls back to the destination with the reason', async () => {
  const r = await rig({ every: true, avoid: WALL });
  r.ctl.runShortcut(A, 'route.send.all'); await flush();
  assert.deepEqual(r.calls[0].destinationIds, [XID]);
  assert.deepEqual(sent(last(r)).fell, { reason: 'no_route', note: null }); assert.equal(sent(last(r)).hops, 'destination');
  assert.deepEqual(r.drawn, [], 'no route is drawn');
});

test('every jump over 200 waypoints for the real target count falls back with the panel note', async () => {
  const r = await rig({ every: true, n: 20 });
  r.ctl.runShortcut(A, 'route.send.all'); await flush();
  assert.equal(r.calls[0].characterIds.length, 20); assert.deepEqual(r.calls[0].destinationIds, [XID]);
  assert.deepEqual(sent(last(r)).fell, { reason: 'too_many', note: '11 jumps for 20 characters, 200 waypoints at most' });
  const few = await rig({ every: true, n: 3 });
  few.ctl.runShortcut(A, 'route.send.all'); await flush();
  assert.equal(few.calls[0].destinationIds.length, 11, '3 characters x 11 fit');
});

test('a group sends to its members and the first 20 only; the rest is the next click', async () => {
  const ids = Array.from({ length: 23 }, (_, i) => i + 1);
  const r = await rig({ n: 23, groups: [{ id: 'g', name: 'Big', characterIds: ids }] });
  r.ctl.sendGroup(r.ctx(), 'g'); await flush();
  assert.equal(r.calls.length, 1, 'never a loop over batches');
  assert.deepEqual(r.calls[0].characterIds, ids.slice(0, 20));
  const o = sent(last(r));
  assert.equal(o.total, 23); assert.equal(o.attempted, 20); assert.equal(o.restCount, 3); assert.deepEqual(o.rest!.ids, [21, 22, 23]);
  r.ctl.resend(o.rest!); await flush();
  assert.equal(r.calls.length, 2, 'its own click');
  assert.deepEqual(r.calls[1], { characterIds: [21, 22, 23], destinationIds: [XID], clearOtherWaypoints: true });
  assert.equal(sent(last(r)).rest, null);
});

test('one character: the submenu row sends to that character only', async () => {
  const r = await rig();
  r.ctl.sendChar(r.ctx(), 2); await flush();
  assert.deepEqual(r.calls[0].characterIds, [2]); assert.equal(sent(last(r)).okNames[0], 'Pilot 2');
});

test('Send again re-sends to every character whose result is not ok, partial results included, as its own call', async () => {
  const r = await rig({ answer: p => p.characterIds.map(id => id === 1 ? { characterId: id, ok: true as const } : id === 2 ? { characterId: id, ok: false as const, code: 'rate_limited' as const, message: 'x', sent: 2 } : { characterId: id, ok: false as const, code: 'unavailable' as const, message: 'x', sent: 0 }) });
  r.ctl.runShortcut(A, 'route.send.all'); await flush();
  const o = sent(last(r));
  assert.deepEqual(o.again!.ids, [2, 3]); assert.equal(o.again!.hops, 'destination'); assert.equal(o.again!.route.to, XID);
  assert.equal(r.calls.length, 1);
  r.ctl.resend(o.again!); await flush();
  assert.deepEqual(r.calls[1].characterIds, [2, 3]);
});

test('disabled entry: its reason is the toast and no call is made', async () => {
  const noStart = await rig({ from: null, follow: NO_FOLLOW });
  noStart.ctl.runShortcut(A, 'route.to');
  assert.deepEqual(last(noStart), { kind: 'message', text: MSG.noStart }); assert.equal(MSG.noStart, 'Set a start: type From in Route, or follow a character.');
  assert.deepEqual(noStart.drawn, []);
  const none = await rig({ online: () => false });
  none.ctl.runShortcut(A, 'route.send.all');
  assert.deepEqual(last(none), { kind: 'message', text: 'No character has an EVE window open.' }); assert.equal(none.calls.length, 0);
  const isStart = await rig({ from: A });
  isStart.ctl.runShortcut(A, 'route.to'); assert.deepEqual(last(isStart), { kind: 'message', text: `${u.names[A]} is the start` });
  const noApi = await rig({ available: false });
  noApi.ctl.runShortcut(A, 'route.send.all'); assert.match((last(noApi) as { text: string }).text, /cannot set waypoints/); assert.equal(noApi.calls.length, 0);
});

test('no shortcut character gives its toast; with one, Ctrl+click sends to it', async () => {
  const a = await rig({ follow: NO_FOLLOW });
  a.ctl.runShortcut(A, 'route.send.char');
  assert.deepEqual(last(a), { kind: 'message', text: 'Ctrl+click sends to the character you follow. Follow one in Characters.' }); assert.equal(a.calls.length, 0);
  const b = await rig({ follow: ACTIVE_NONE });
  b.ctl.runShortcut(A, 'route.send.char');
  assert.deepEqual(last(b), { kind: 'message', text: 'The active EVE window has no character yet.' });
  const c = await rig();
  c.ctl.runShortcut(A, 'route.send.char'); await flush();
  assert.deepEqual(c.calls[0].characterIds, [1]);
});

test('Ctrl+click on an offline followed character: a toast, no call', async () => {
  const r = await rig({ online: id => id !== 1 });
  r.ctl.runShortcut(A, 'route.send.char'); await flush();
  assert.deepEqual(last(r), { kind: 'message', text: 'Pilot 1 is offline. Log in first: the game ignores a route sent to an offline character.' });
  assert.equal(r.calls.length, 0);
  r.ctl.sendChar(r.ctx(), 1); await flush();
  assert.equal(r.calls.length, 0, 'sendChar on an offline id makes no call either');
  r.ctl.sendChar(r.ctx(), 2); await flush();
  assert.deepEqual(r.calls.map(c => c.characterIds), [[2]]);
});

test('without the window grant an offline-looking character is still sent to', async () => {
  const r = await rig({ online: () => false, windows: false });
  r.ctl.runShortcut(A, 'route.send.char'); await flush();
  assert.deepEqual(r.calls.map(c => c.characterIds), [[1]]);
});

test('a group send goes to its online members; the offline ones are named in the outcome and get no sent:v1', async () => {
  const r = await rig({ online: id => id !== 2, groups: [{ id: 'g1', name: 'Team', characterIds: [1, 2, 3] }] });
  r.ctl.sendGroup(r.ctx(), 'g1'); await flush();
  assert.deepEqual(r.calls.map(c => c.characterIds), [[1, 3]]);
  const o = sent(last(r));
  assert.deepEqual(o.okIds, [1, 3]); assert.deepEqual(o.left, ['Pilot 2']); assert.equal(o.total, 2);
  assert.deepEqual(Object.keys(r.store[SENT_KEY] as object).sort(), ['1', '3'], 'sent:v1 only for the characters sent to');
});

test('online state is read again at click time, not from the context the menu opened with', async () => {
  const off = new Set<number>();
  const r = await rig({ online: id => !off.has(id), groups: [{ id: 'g1', name: 'Team', characterIds: [1, 2] }] });
  const c = r.ctx();   // everybody is online here
  off.add(1);
  r.ctl.sendChar(c, 1); await flush();
  assert.equal(r.calls.length, 0); assert.match((last(r) as { text: string }).text, /^Pilot 1 is offline\./);
  off.add(2);
  r.ctl.sendGroup(c, 'g1'); await flush();
  assert.equal(r.calls.length, 0); assert.match((last(r) as { text: string }).text, /^Nobody in that group is online\./);
  off.add(3);
  r.ctl.sendAll(c); await flush();
  assert.equal(r.calls.length, 0); assert.equal((last(r) as { text: string }).text, MSG.nobodyOnline);
  off.delete(2); off.delete(3);
  r.ctl.sendGroup(c, 'g1'); await flush();
  assert.deepEqual(r.calls.map(x => x.characterIds), [[2]]); assert.deepEqual(sent(last(r)).left, ['Pilot 1']);
});

test('Send again and Send to the other n drop characters that went offline since, and name them', async () => {
  const off = new Set<number>();
  const ids = Array.from({ length: 23 }, (_, i) => i + 1);
  const r = await rig({ n: 23, online: id => !off.has(id), groups: [{ id: 'g', name: 'Big', characterIds: ids }],
    answer: p => p.characterIds.map(characterId => characterId === 1 ? { characterId, ok: false as const, code: 'failed' as const, message: 'x', sent: 0 } : { characterId, ok: true as const }) });
  r.ctl.sendGroup(r.ctx(), 'g'); await flush();
  const o = sent(last(r));
  assert.ok(o.again && o.rest);
  off.add(1); off.add(22);
  r.ctl.resend(o.again!); await flush();
  assert.equal(r.calls.length, 1, 'the only failed character is offline now: no call');
  assert.match((last(r) as { text: string }).text, /^Pilot 1 is offline\./);
  r.ctl.resend(o.rest!); await flush();
  assert.deepEqual(r.calls[1].characterIds, [21, 23]);
  assert.deepEqual(sent(last(r)).left, ['Pilot 22']);
});

test('Undo skips a character that logged out since the send (the controller wires model.isOffline)', async () => {
  const off = new Set<number>();
  const r = await rig({ online: id => !off.has(id), n: 3 });
  r.store[SENT_KEY] = { 1: R_OLD, 2: R_OLD, 3: R_OLD };
  await r.model.refresh();
  r.ctl.sendAll(r.ctx()); await flush();
  assert.equal(r.calls.length, 1);
  off.add(2);
  const o = await r.model.undo(); await flush();
  assert.equal(r.calls.length, 2); assert.deepEqual(r.calls[1].characterIds, [1, 3]);
  assert.equal(o.kind, 'restored');
});

test('a Send again whose characters are all offline now says so for several', async () => {
  const off = new Set<number>();
  const r = await rig({ online: id => !off.has(id), answer: p => p.characterIds.map(characterId => ({ characterId, ok: false as const, code: 'failed' as const, message: 'x', sent: 0 })) });
  r.ctl.sendAll(r.ctx()); await flush();
  const o = sent(last(r)); assert.ok(o.again);
  off.add(1); off.add(2); off.add(3);
  r.ctl.resend(o.again!); await flush();
  assert.equal(r.calls.length, 1);
  assert.match((last(r) as { text: string }).text, /^None of those characters is online\./);
});

test('a group with nobody online makes no call and says so', async () => {
  const r = await rig({ online: () => false, groups: [{ id: 'g1', name: 'Team', characterIds: [1, 2] }] });
  r.ctl.sendGroup(r.ctx(), 'g1'); await flush();
  assert.equal(r.calls.length, 0);
  assert.deepEqual(last(r), { kind: 'message', text: 'Nobody in that group is online. Log in first: the game ignores a route sent to an offline character.' });
});

test('busy: a second send only shows "Still sending. Wait for the result." and makes no call', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(res => { release = res; });
  const r = await rig({ answer: async p => { await gate; return ok(p); } });
  r.ctl.runShortcut(A, 'route.send.all');
  r.ctl.runShortcut(A, 'route.send.all');
  assert.deepEqual(last(r), { kind: 'message', text: 'Still sending. Wait for the result.' });
  assert.equal(r.calls.length, 1);
  release(); await flush();
});

test('a lost gesture credit shows the menu text', async () => {
  const r = await rig({ answer: () => { throw Object.assign(new Error('x'), { code: 'not_permitted', message: 'no user gesture' }); } });
  r.ctl.runShortcut(A, 'route.send.all'); await flush();
  const o = sent(last(r));
  assert.equal(o.error, 'The click was held too long. Click again.'); assert.deepEqual(o.okIds, []);
});

test('lastFail is filled from the results and reaches the next context', async () => {
  const r = await rig({ answer: p => p.characterIds.map(id => id === 2 ? { characterId: id, ok: false as const, code: 'not_permitted' as const, message: 'x', sent: 0 } : { characterId: id, ok: true as const }) });
  r.ctl.runShortcut(A, 'route.send.all'); await flush();
  assert.deepEqual([...r.ctx().send.lastFail], [[2, 'reauth']]);
});

test('Route to draws and reports the jumps; it never calls the host', async () => {
  const r = await rig();
  r.ctl.runShortcut(A, 'route.to');
  assert.deepEqual(r.drawn, [A]); assert.equal(r.calls.length, 0);
  assert.deepEqual(last(r), { kind: 'routed', destination: u.names[A], from: u.names[J], jumps: 11 });
});

test('refresh reads the characters, the groups and the online state again', async () => {
  const r = await rig();
  const before = r.counts();
  await r.ctl.refresh();
  assert.equal(r.counts().listed, before.listed + 1); assert.equal(r.counts().fed, before.fed + 1);
});

test('nothing in the controller writes names to the console', async () => {
  const seen: unknown[][] = [];
  const o = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(o) as (keyof typeof o)[]) console[k] = (...a: unknown[]) => { seen.push(a); };
  try {
    const r = await rig({ answer: () => { throw new Error('boom'); } });
    r.ctl.runShortcut(A, 'route.send.all'); await flush();
  } finally { Object.assign(console, o); }
  assert.deepEqual(seen, []);
});

test('a menu send shows its result lines in the Route panel when the route on show ends at the destination', async () => {
  const r = await rig();
  r.ctl.sendAll(r.ctx()); await flush();
  assert.deepEqual(r.model.lines.map(l => l.text), ['Pilot 1 sent', 'Pilot 2 sent', 'Pilot 3 sent']); assert.equal(r.model.error, null);
  assert.deepEqual(r.model.ticked.size, 0, 'the selection is still untouched');
});

test('a menu send to a system other than the one on show leaves the panel lines alone', async () => {
  const r = await rig({ from: A });                          // X is the start: nothing is drawn for the send
  r.ctl.sendAll(r.ctx()); await flush();
  assert.deepEqual(r.model.lines, []);
  const q = await rig();
  q.ctl.sendAll(q.ctx());                                    // draws the route to A ...
  const other = indexOf(u, 30000144);
  q.ctl.routeTo(q.ctl.context(other, 'pointer', { x: 0, y: 0 })!);   // ... then the panel shows another route before the host answers
  await flush();
  assert.deepEqual(q.model.lines, []);
});

test('Route to: the toast is skipped when the Route panel is open (spec 5)', async () => {
  const closed = await rig(); closed.ctl.runShortcut(A, 'route.to');
  assert.equal(last(closed).kind, 'routed');
  const open = await rig({ panelOpen: true }); open.ctl.runShortcut(A, 'route.to');
  assert.equal(open.outcomes.length, 0); assert.deepEqual(open.drawn, [A], 'the route is still drawn');
});

test('MP-M3: an outcome handler that throws gives no unhandled rejection and the fallback message', async () => {
  const r = await rig({ throwOutcomeOnce: true });
  const seen: unknown[] = [], logged: unknown[][] = [];
  const onRej = (e: unknown): void => { seen.push(e); };
  const realError = console.error;
  process.on('unhandledRejection', onRej); console.error = (...a: unknown[]): void => { logged.push(a); };
  try {
    r.ctl.sendAll(r.ctx());
    await flush();
  } finally { process.off('unhandledRejection', onRej); console.error = realError; }
  assert.equal(seen.length, 0);
  assert.equal(logged.length, 1);
  assert.deepEqual(last(r), { kind: 'message', text: 'The route went to EVE; its result could not be shown.' });
});

test('Send again takes the avoid list as it is now: an avoided system is not in the waypoints', async () => {
  for (const every of [false, true]) {
    let avoid: number[] = [];
    const r = await rig({ every, rules: () => ({ avoid, throughZarzakh: false }),
      answer: p => p.characterIds.map(characterId => ({ characterId, ok: false as const, code: 'unavailable' as const, message: 'x', sent: 0 })) });
    r.ctl.runShortcut(A, 'route.send.all'); await flush();
    avoid = [u.ids[path[3]]];
    r.ctl.resend(sent(last(r)).again!); await flush();
    assert.ok(r.calls[1].destinationIds.length > 1, 'jump by jump');
    assert.equal(r.calls[1].destinationIds.includes(avoid[0]), false);
  }
});

test('a target with no route under the avoid list is not sent from the menu, and the toast says why', async () => {
  const r = await rig({ avoid: WALL, rules: () => ({ avoid: WALL, throughZarzakh: false }) });
  r.ctl.sendAll(r.ctx()); await flush();
  assert.equal(r.calls.length, 0);
  assert.deepEqual(last(r), { kind: 'message', text: BLOCKED_TEXT });
  assert.deepEqual(r.drawn, []);
});

test('a target on the avoid list is sent from the menu when a way to it exists', async () => {
  const r = await rig({ avoid: [XID], rules: () => ({ avoid: [XID], throughZarzakh: false }) });
  r.ctl.sendAll(r.ctx()); await flush();
  assert.equal(r.calls.length, 1); assert.equal(r.calls[0].destinationIds.at(-1), XID);
  assert.deepEqual(r.drawn, [A]);
});

test('the menu knows whether the target is on the avoid list, and its row hands the system id to the Route panel', async () => {
  const off = await rig();
  assert.equal(off.ctx().route.avoided, false);
  off.ctl.toggleAvoid(off.ctx());
  assert.deepEqual(off.toggled, [u.ids[A]]);
  const on = await rig({ avoid: [u.ids[A]] });
  assert.equal(on.ctx().route.avoided, true);
});

test('a forced menu send past the limits, and its Send again, are marked too long', async () => {
  const avoid = [u.ids[path[3]]];
  const r = await rig({ n: 20, rules: () => ({ avoid, throughZarzakh: false }),
    answer: p => p.characterIds.map(characterId => ({ characterId, ok: false as const, code: 'unavailable' as const, message: 'x', sent: 0 })) });
  r.ctl.sendAll(r.ctx()); await flush();
  assert.equal(sent(last(r)).tooLong, true);
  r.ctl.resend(sent(last(r)).again!); await flush();
  assert.equal(sent(last(r)).tooLong, true);
});

test('adding past the avoid-list cap from the menu says so when the Route panel is closed', async () => {
  for (const panelOpen of [false, true]) {
    const r = await rig({ panelOpen, full: 'The avoid list is full: 256 systems.' });
    r.ctl.toggleAvoid(r.ctx());
    assert.deepEqual(r.outcomes, panelOpen ? [] : [{ kind: 'message', text: 'The avoid list is full: 256 systems.' }]);
  }
});
