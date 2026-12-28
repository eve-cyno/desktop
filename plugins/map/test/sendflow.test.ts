import { decodePack } from '../src/data/pack.js';
import type { Universe } from '../src/data/universe.js';
import { rulesChangeRoute, ZARZAKH_ID } from '../src/logic/route.js';
import { tinyPack } from './fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiWaypointsParams, EsiWaypointsResult } from '@eve-cyno/plugin-api';
import { indexOf } from '../src/data/universe.js';
import { findRoute } from '../src/logic/route.js';
import { SENT_KEY, SendModel, sendError, UNDO_TEXT, type RouteSnapshot, type SendDeps } from '../src/logic/sendflow.js';
import { parseSent } from '../src/logic/sentroutes.js';
import { bundled } from './bundled.js';
import { zz } from './zarzakh.js';

const u = bundled();
const J = indexOf(u, 30000142), A = indexOf(u, 30002187);
const path = findRoute(u, J, A, 'fastest', new Set())!;
const route: RouteSnapshot = { path, from: 30000142, to: 30002187, mode: 'fastest', avoid: [], useJb: false };
const chars = [{ id: 1, name: 'Hophib Ranger' }, { id: 2, name: 'Vela Nyx' }, { id: 3, name: 'Tamsin Rho' }];
const groups = [{ id: 'g1', name: 'Miners', characterIds: [1, 2, 3] }, { id: 'g2', name: 'Scouts', characterIds: [2] }];

function mk(over: { answer?: (p: EsiWaypointsParams) => EsiWaypointsResult | Promise<EsiWaypointsResult>; store?: Record<string, unknown>; init?: { characterIds: number[]; every: boolean }; chars?: typeof chars } = {}) {
  const calls: EsiWaypointsParams[] = [];
  const store: Record<string, unknown> = over.store ?? {};
  const deps: SendDeps = {
    characters: { list: async () => over.chars ?? chars, groups: async () => groups },
    esi: { setWaypoints: async p => { calls.push(p); return over.answer ? over.answer(p) : p.characterIds.map(characterId => ({ characterId, ok: true as const })); } },
    storage: { get: async ({ key }) => store[key], set: async ({ key, value }) => { store[key] = value; return true; } },
    universe: () => u, now: () => 1000,
  };
  const m = new SendModel(deps, over.init ?? { characterIds: [], every: false });
  const prefs: { characterIds: number[]; every: boolean }[] = [];
  m.onPrefs(p => prefs.push(p));
  return { m, calls, store, prefs };
}

test('label follows the selection: none, one, a whole group, several', async () => {
  const { m } = mk(); await m.refresh();
  assert.equal(m.label(), 'Send to EVE');
  m.toggle(1); assert.equal(m.label(), 'Send to EVE · Hophib Ranger');
  m.toggle(2); assert.equal(m.label(), 'Send to EVE · 2 characters');
  m.toggle(3); assert.equal(m.label(), 'Send to EVE · Miners (3)');
});

test('a group ticks all its members and unticks them when all are ticked; prefs follow', async () => {
  const { m, prefs } = mk(); await m.refresh();
  m.toggleGroup('g1'); assert.deepEqual([...m.ticked].sort(), [1, 2, 3]);
  m.toggleGroup('g1'); assert.equal(m.ticked.size, 0);
  m.toggleGroup('g2'); assert.deepEqual([...m.ticked], [2]);
  assert.deepEqual(prefs[prefs.length - 1], { characterIds: [2], every: false });
});

test('refresh drops characters that are gone from the selection and the store', async () => {
  const { m, store } = mk({ init: { characterIds: [1, 9], every: false }, store: { [SENT_KEY]: { '1': { from: 1, to: 2, mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at: 5 }, '9': { from: 1, to: 2, mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at: 5 } } } });
  await m.refresh();
  assert.deepEqual([...m.ticked], [1]);
  assert.deepEqual(Object.keys(m.sent), ['1']);
  void store;
});

test('send: destination only, one call, clear on, result and stored route', async () => {
  const { m, calls, store } = mk({ init: { characterIds: [1, 2], every: false } }); await m.refresh();
  await m.send(route);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { characterIds: [1, 2], destinationIds: [30002187], clearOtherWaypoints: true });
  assert.deepEqual(m.lines.map(l => l.text), ['Hophib Ranger sent', 'Vela Nyx sent']);
  assert.deepEqual(Object.keys(store[SENT_KEY] as object).sort(), ['1', '2']);
  assert.deepEqual((store[SENT_KEY] as Record<string, unknown>)['1'], { from: 30000142, to: 30002187, mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at: 1000 });
  assert.equal(m.busy, false);
});

test('send: every jump sends the systems after the start', async () => {
  const { m, calls } = mk({ init: { characterIds: [1], every: true } }); await m.refresh();
  await m.send(route);
  assert.deepEqual(calls[0].destinationIds, path.slice(1).map(i => u.ids[i]));
});

test('send: a partial failure is shown and only the characters that went through are remembered', async () => {
  const { m, store } = mk({ init: { characterIds: [1, 2, 3], every: true }, answer: p => p.characterIds.map(id => id === 2 ? { characterId: id, ok: false as const, code: 'rate_limited' as const, message: 'x', sent: 2 } : id === 3 ? { characterId: id, ok: false as const, code: 'not_permitted' as const, message: 'x', sent: 0 } : { characterId: id, ok: true as const }) });
  await m.refresh();
  await m.send(route);
  assert.equal(m.lines[0].kind, 'ok'); assert.equal(m.lines[1].kind, 'partial'); assert.equal(m.lines[2].text, 'Tamsin Rho needs re-authorisation');
  assert.deepEqual(Object.keys(store[SENT_KEY] as object), ['1']);
});

test('send: nothing ticked, no route or a busy model sends nothing', async () => {
  const { m, calls } = mk(); await m.refresh();
  await m.send(route); assert.equal(calls.length, 0, 'nothing ticked');
  m.toggle(1); await m.send({ ...route, path: [J] }); assert.equal(calls.length, 0, 'a route of one system');
});

test('every jump on a route over 50 systems acts as off, says why, and the destination goes', async () => {
  const long = { ...route, path: Array.from({ length: 52 }, (_, i) => i) };
  const { m, calls } = mk({ init: { characterIds: [1], every: true } }); await m.refresh();
  assert.equal(m.tooLongForEvery(long), true);
  assert.equal(m.everyFor(long), false, 'the switch acts as off');
  assert.equal(m.everyNote(long), '51 jumps, 50 at most');
  assert.equal(m.canSend(long), true);
  await m.send(long);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].destinationIds, [u.ids[51]], 'only the destination goes');
  assert.equal((Object.values(m.sent)[0] as { hops: string }).hops, 'destination');
  assert.equal(m.every, true, 'the saved choice is kept for the next route');
});

test('a whole-call failure is told in words, and not_found reloads the characters', async () => {
  let listed = 0;
  const { m } = mk({ init: { characterIds: [1], every: false }, answer: () => { throw Object.assign(new Error('x'), { code: 'not_found' }); } });
  const orig = m.refresh.bind(m); m.refresh = async () => { listed++; return orig(); };
  await orig(); await m.send(route);
  assert.equal(m.error, 'A character is no longer available. Pick again.');
  assert.ok(listed >= 1);
  assert.equal(sendError({ code: 'not_permitted', message: 'no user gesture' }), 'Press the button again.');
  assert.match(sendError({ code: 'not_permitted', message: "the plugin's manifest does not list x" }), /may not set waypoints/);
  assert.match(sendError(new Error('boom')), /could not send/);
});

test('the menu lists characters with a stored route, newest first, and not the ones that are gone', async () => {
  const e = (at: number) => ({ from: 30000142, to: 30002187, mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at });
  const { m } = mk({ store: { [SENT_KEY]: { '1': e(10), '2': e(30), '9': e(40) } } }); await m.refresh();
  assert.deepEqual(m.menu().map(r => r.characterId), [2, 1]);
});

test('without the host method or characters the model says so and sends nothing', async () => {
  const m = new SendModel({ storage: { get: async () => undefined, set: async () => true }, universe: () => u }, { characterIds: [1], every: false });
  await m.refresh();
  assert.equal(m.available, false);
  assert.match(m.hint(route).text, /cannot set waypoints/);
  assert.equal(m.canSend(route), false);
});

test('send calls the host synchronously: nothing is awaited before it (the gesture lasts one second)', async () => {
  const { m, calls } = mk({ init: { characterIds: [1], every: false } }); await m.refresh();
  const p = m.send(route);
  assert.equal(calls.length, 1, 'the host call has been made before the first await returns');
  await p;
});

test('a busy model sends nothing a second time', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(r => { release = r; });
  const { m, calls } = mk({ init: { characterIds: [1], every: false }, answer: async p => { await gate; return p.characterIds.map(characterId => ({ characterId, ok: true as const })); } });
  await m.refresh();
  const first = m.send(route);
  assert.equal(m.busy, true);
  await m.send(route);
  assert.equal(calls.length, 1, 'the second press while sending does nothing');
  release(); await first;
  assert.equal(m.busy, false);
});

test('a failed read of the characters changes neither the selection nor the saved prefs', async () => {
  const { m, prefs } = mk({ init: { characterIds: [1, 2], every: true } });
  (m as unknown as { d: SendDeps }).d.characters!.groups = async () => { throw new Error('sidecar is starting'); };
  await m.refresh();
  assert.deepEqual([...m.ticked], [1, 2]);
  assert.equal(prefs.length, 0, 'nothing was written');
});

test('stored routes are written back only after they were read once', async () => {
  const { m, store } = mk({ init: { characterIds: [1], every: false } });
  const d = (m as unknown as { d: SendDeps }).d;
  d.storage.get = async () => { throw new Error('storage is busy'); };
  await m.refresh();
  await m.send(route);
  assert.equal(SENT_KEY in store, false, 'a failed read must not make the next write drop the other stored routes');
});

test('characters x waypoints over 200 acts as every-jump off, with the reason', async () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, name: `C${i + 1}` }));
  const mid = { ...route, path: Array.from({ length: 41 }, (_, i) => i) };   // 40 jumps x 6 characters = 240
  const { m, calls } = mk({ chars: many, init: { characterIds: [1, 2, 3, 4, 5, 6], every: true } }); await m.refresh();
  assert.equal(m.everyFor(mid), false);
  assert.equal(m.everyNote(mid), '40 jumps for 6 characters, 200 waypoints at most');
  await m.send(mid);
  assert.deepEqual(calls[0].destinationIds, [u.ids[40]]);
  m.toggle(6);   // 5 characters x 40 = 200 is allowed
  assert.equal(m.everyFor(mid), true);
});

test('an answer for an older route shows no lines', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(r => { release = r; });
  const { m } = mk({ init: { characterIds: [1], every: false }, answer: async p => { await gate; return p.characterIds.map(characterId => ({ characterId, ok: true as const })); } });
  await m.refresh();
  const p = m.send(route);
  m.clearResult();   // the route changed meanwhile
  release(); await p;
  assert.deepEqual(m.lines, []);
});

// ---- sendTo: menu and shortcut sends --------------
const dest = { from: 30000142, to: 30002187, mode: 'fastest' as const, avoid: [] as number[], useJb: false };

test('sendTo: explicit targets, one call, and ticked, prefs, lines and error stay as they were', async () => {
  const { m, calls, prefs } = mk({ init: { characterIds: [3], every: false } }); await m.refresh();
  const before = prefs.length;
  const r = await m.sendTo([1, 2], dest, 'destination');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { characterIds: [1, 2], destinationIds: [30002187], clearOtherWaypoints: true });
  assert.deepEqual([...m.ticked], [3], 'the panel selection is not touched');
  assert.equal(prefs.length, before, 'savePrefs is never called');
  assert.deepEqual(m.lines, []); assert.equal(m.error, null);
  assert.equal(r.skipped, null); assert.equal(r.waypoints, 1);
  assert.deepEqual(r.lines.map(l => l.text), ['Hophib Ranger sent', 'Vela Nyx sent']);
  assert.equal(m.busy, false);
});

test('sendTo: the host call is made before the first await returns', async () => {
  const { m, calls } = mk(); await m.refresh();
  const p = m.sendTo([1], dest, 'destination');
  assert.equal(calls.length, 1);
  await p;
});

test('sendTo: every jump sends the path after the start', async () => {
  const { m, calls } = mk(); await m.refresh();
  const r = await m.sendTo([1], { ...dest, path }, 'every');
  assert.deepEqual(calls[0].destinationIds, path.slice(1).map(i => u.ids[i]));
  assert.equal(r.waypoints, path.length - 1);
});

test('sendTo: every jump without a path, or over 200 calls, sends nothing', async () => {
  const { m, calls } = mk(); await m.refresh();
  assert.equal((await m.sendTo([1], dest, 'every')).skipped, 'no_plan');
  const many = Array.from({ length: 20 }, (_, i) => i + 100);
  assert.equal((await m.sendTo(many, { ...dest, path }, 'every')).skipped, 'no_plan', '20 x 11 waypoints is over 200');
  assert.equal(calls.length, 0);
});

test('sendTo: more than 20 targets, none, a busy model and a missing host method send nothing', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(r => { release = r; });
  const { m, calls } = mk({ answer: async p => { await gate; return p.characterIds.map(characterId => ({ characterId, ok: true as const })); } }); await m.refresh();
  assert.equal((await m.sendTo(Array.from({ length: 21 }, (_, i) => i + 1), dest, 'destination')).skipped, 'too_many');
  assert.equal((await m.sendTo([], dest, 'destination')).skipped, 'no_targets');
  const first = m.sendTo([1], dest, 'destination');
  assert.equal((await m.sendTo([2], dest, 'destination')).skipped, 'busy');
  release(); await first;
  assert.equal(calls.length, 1);
  const bare = new SendModel({ storage: { get: async () => undefined, set: async () => true }, universe: () => u }, { characterIds: [], every: false });
  assert.equal((await bare.sendTo([1], dest, 'destination')).skipped, 'unavailable');
});

test('sendTo: each success is recorded like a panel send, so "Use route of" lists it', async () => {
  const { m, store } = mk({ answer: p => p.characterIds.map(id => id === 2 ? { characterId: id, ok: false as const, code: 'rate_limited' as const, message: 'x', sent: 0 } : { characterId: id, ok: true as const }) });
  await m.refresh();
  await m.sendTo([1, 2], dest, 'destination');
  assert.deepEqual(Object.keys(store[SENT_KEY] as object), ['1']);
  assert.deepEqual((store[SENT_KEY] as Record<string, unknown>)['1'], { from: 30000142, to: 30002187, mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at: 1000 });
  assert.deepEqual(m.menu().map(r => r.characterId), [1]);
});

test('sendTo: a destination-only send with no start records from = the destination', async () => {
  const { m, store } = mk(); await m.refresh();
  await m.sendTo([1], { from: 30002187, to: 30002187, mode: 'fastest', avoid: [], useJb: false }, 'destination');
  const e = (store[SENT_KEY] as Record<string, { from: number; to: number }>)['1'];
  assert.equal(e.from, 30002187); assert.equal(e.to, 30002187);
  assert.deepEqual(Object.keys(parseSent(store[SENT_KEY])), ['1'], 'parseSent keeps it');
});

test('lastFail is filled from the raw results of send and sendTo, and cleared by a success', async () => {
  const bad = (id: number) => ({ characterId: id, ok: false as const, code: 'not_permitted' as const, message: 'x', sent: 0 });
  const { m } = mk({ init: { characterIds: [1], every: false }, answer: p => p.characterIds.map(id => id === 3 ? { characterId: id, ok: false as const, code: 'rate_limited' as const, message: 'x', sent: 0 } : id === 2 ? bad(id) : { characterId: id, ok: true as const }) });
  await m.refresh();
  await m.sendTo([2, 3], dest, 'destination');
  assert.deepEqual([...m.lastFail], [[2, 'reauth']], 'only not_permitted counts');
  const { m: p } = mk({ init: { characterIds: [2], every: false }, answer: q => q.characterIds.map(bad) }); await p.refresh();
  await p.send(route);
  assert.deepEqual([...p.lastFail], [[2, 'reauth']]);
  const { m: s } = mk({ answer: q => q.characterIds.map(id => id === 2 && s.lastFail.size === 0 ? bad(id) : { characterId: id, ok: true as const }) }); await s.refresh();
  await s.sendTo([2], dest, 'destination'); assert.equal(s.lastFail.size, 1);
  await s.sendTo([2], dest, 'destination'); assert.equal(s.lastFail.size, 0);
});

test('sendTo: a lost gesture credit reads as the menu text; the panel keeps its own', async () => {
  const lost = () => { throw Object.assign(new Error('x'), { code: 'not_permitted', message: 'no user gesture' }); };
  const { m } = mk({ answer: lost, init: { characterIds: [1], every: false } }); await m.refresh();
  const r = await m.sendTo([1], dest, 'destination');
  assert.equal(r.error, 'The click was held too long. Click again.');
  assert.equal(sendError({ code: 'not_permitted', message: 'no user gesture' }), 'Press the button again.');
  await m.send(route); assert.equal(m.error, 'Press the button again.');
});

test('sendTo: not_found reloads the characters', async () => {
  let listed = 0;
  const { m } = mk({ answer: () => { throw Object.assign(new Error('x'), { code: 'not_found' }); } });
  const orig = m.refresh.bind(m); m.refresh = async () => { listed++; return orig(); };
  await orig();
  const r = await m.sendTo([1], dest, 'destination');
  assert.equal(r.error, 'A character is no longer available. Pick again.'); assert.ok(listed >= 1);
});

// ---- Undo grouping --------------
const R0 = { from: 30002187, to: 30000142, mode: 'fastest' as const, avoid: [] as number[], useJb: false, hops: 'destination' as const, at: 5 };   // Amarr -> Jita
const R1 = { ...R0, from: 30000142, to: 30002187 };                                                                                               // Jita -> Amarr
const undoCalls = (calls: EsiWaypointsParams[], n: number) => assert.equal(calls.length, n);

test('undo skips a character that is offline now and sends the earlier route to the others', async () => {
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: R0, 2: R0, 3: R0 } } }); await m.refresh();
  await m.sendTo([1, 2, 3], dest, 'destination');
  m.isOffline = id => id === 2;
  const o2 = await m.undo();
  assert.deepEqual(calls[1].characterIds, [1, 3]);
  assert.equal(o2.kind, 'restored'); if (o2.kind === 'restored') assert.equal(o2.left?.length, 1);
  m.isOffline = () => true;
  assert.equal(m.undoOptions()!.buttons[0].disabled, UNDO_TEXT.offline, 'a button whose characters are all offline is disabled');
  const o4 = await m.undo(); assert.equal(o4.kind, 'offline', 'one route, nobody on it online: named, no chooser'); if (o4.kind === 'offline') assert.equal(o4.names.length, 1);
  const o3 = await m.undoButton({ ...m.undoOptions()!.buttons[0], disabled: null }); assert.equal(o3.kind, 'offline'); assert.equal(calls.length, 2, 'nobody online: no call');
});

test('undo: all targets had one earlier route: one call sends it, clearing the rest, and it is recorded', async () => {
  const { m, calls, store } = mk({ store: { [SENT_KEY]: { 1: R0, 2: R0, 3: R0 } } }); await m.refresh();
  await m.sendTo([1, 2, 3], dest, 'destination'); undoCalls(calls, 1);
  const o = await m.undo();
  undoCalls(calls, 2);
  assert.deepEqual(calls[1], { characterIds: [1, 2, 3], destinationIds: [30000142], clearOtherWaypoints: true });
  assert.equal(o.kind, 'restored'); if (o.kind === 'restored') assert.equal(o.count, 3);
  assert.deepEqual((store[SENT_KEY] as Record<string, unknown>)['2'], { ...R0, at: 1000 });
  assert.equal(m.undoOptions(), null, 'an undo is not itself undone');
});

test('undo: differing earlier routes make a chooser and no call; the label is the destination and the count', async () => {
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: R0, 2: R0, 3: R1 } } }); await m.refresh();
  await m.sendTo([1, 2, 3], dest, 'destination');
  const o = await m.undo();
  undoCalls(calls, 1);
  assert.equal(o.kind, 'chooser');
  const opt = m.undoOptions()!;
  assert.equal(opt.heading, 'Undo: send each character its earlier map route.');
  assert.deepEqual(opt.buttons.map(b => b.label), ['Back to Jita (2)', 'Back to Amarr (1)']);
  assert.deepEqual(opt.buttons.map(b => b.characterIds), [[1, 2], [3]]);
  assert.equal(opt.missing, null);
});

test('undo: a click on a chooser button is one call; the other button stays for its own click', async () => {
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: R0, 2: R1 } } }); await m.refresh();
  await m.sendTo([1, 2], dest, 'destination');
  const [b1, b2] = m.undoOptions()!.buttons;
  await m.undoButton(b1); undoCalls(calls, 2);
  assert.deepEqual(calls[1].characterIds, b1.characterIds);
  assert.deepEqual(m.undoOptions()!.buttons.map(b => b.label), [b2.label]);
  await m.undoButton(b2); undoCalls(calls, 3);
  assert.equal(m.undoOptions(), null);
});

test('undo: a target with no earlier route is named, and with none at all there is nothing to send', async () => {
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: R0 } } }); await m.refresh();
  await m.sendTo([1, 2], dest, 'destination');
  assert.equal((await m.undo()).kind, 'chooser'); undoCalls(calls, 1);
  assert.equal(m.undoOptions()!.missing, 'No earlier map route for Vela Nyx.');
  assert.equal(m.undoOptions()!.buttons.length, 1);
  const n = mk(); await n.m.refresh(); await n.m.sendTo([2, 3], dest, 'destination');
  const o = await n.m.undo(); undoCalls(n.calls, 1);
  assert.equal(o.kind, 'chooser');
  assert.equal(n.m.undoOptions()!.missing, 'No earlier map route for Vela Nyx, Tamsin Rho.');
  assert.deepEqual(n.m.undoOptions()!.buttons, []);
});

test('undo: an every-jump earlier route is found again and sent as its waypoints', async () => {
  const E = { ...R1, hops: 'every' as const };
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: E } } }); await m.refresh();
  await m.sendTo([1], { ...dest, from: 30002187, to: 30000142 }, 'destination');
  const b = m.undoOptions()!.buttons[0];
  assert.equal(b.disabled, null);
  await m.undo();
  const want = findRoute(u, J, A, 'fastest', new Set())!.slice(1).map(i => u.ids[i]);
  assert.deepEqual(calls[1].destinationIds, want);
  assert.ok(want.length > 1);
});

test('undo: an every-jump earlier route with no path now gives a disabled button and sends nothing', async () => {
  const E = { ...R1, from: 99999999, hops: 'every' as const };
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: E } } }); await m.refresh();
  await m.sendTo([1], dest, 'destination');
  const b = m.undoOptions()!.buttons[0];
  assert.equal(b.disabled, 'No route now');
  await m.undoButton(b); undoCalls(calls, 1);
});

test('undo: after a partial send it covers only the characters that were sent to', async () => {
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: R0, 2: R0 } }, answer: p => p.characterIds.map(id => id === 2 ? { characterId: id, ok: false as const, code: 'rate_limited' as const, message: 'x', sent: 0 } : { characterId: id, ok: true as const }) });
  await m.refresh(); await m.sendTo([1, 2], dest, 'destination');
  await m.undo();
  assert.deepEqual(calls[1].characterIds, [1]);
});

test('undo: the panel send gets the same capture, and a failed send keeps the earlier one', async () => {
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: R0 } }, init: { characterIds: [1], every: false } }); await m.refresh();
  await m.send(route);
  await m.undo();
  assert.deepEqual(calls[1], { characterIds: [1], destinationIds: [30000142], clearOtherWaypoints: true });
  const f = mk({ store: { [SENT_KEY]: { 1: R0 } }, answer: () => { throw new Error('x'); } }); await f.m.refresh();
  assert.equal(f.m.undoOptions(), null);
});

test('undo: identical destination-only earlier routes make one button whatever their other inputs', async () => {
  const D = (over: object) => ({ ...R0, to: 30000142, ...over });
  const { m } = mk({ store: { [SENT_KEY]: { 1: D({ from: 30002187 }), 2: D({ from: 30000144, mode: 'safest' }), 3: D({ avoid: [30000001], useJb: true }) } } }); await m.refresh();
  await m.sendTo([1, 2, 3], dest, 'destination');
  const o = m.undoOptions()!;
  assert.equal(o.buttons.length, 1); assert.deepEqual(o.buttons[0].characterIds, [1, 2, 3]);
  const E = (over: object) => ({ ...D(over), hops: 'every' as const });
  const e = mk({ store: { [SENT_KEY]: { 1: E({ from: 30002187 }), 2: E({ from: 30000144 }) } } }); await e.m.refresh();
  await e.m.sendTo([1, 2], dest, 'destination');
  assert.equal(e.m.undoOptions()!.buttons.length, 2, 'every-jump routes with different starts stay apart');
});

test('undo: a stale seq does nothing: a later send replaced the set the old toast named', async () => {
  const { m, calls } = mk({ store: { [SENT_KEY]: { 1: R0, 2: R1 } }, init: { characterIds: [2], every: false } }); await m.refresh();
  const first = await m.sendTo([1], dest, 'destination');
  assert.equal(first.seq, m.undoSeq);
  const old = first.seq!;
  await m.send(route);                                    // a panel send to character 2 replaces the undo set
  assert.notEqual(m.undoSeq, old);
  assert.deepEqual(await m.undo(undefined, old), { kind: 'none' });
  assert.equal(m.undoOptions(undefined, old), null);
  const b = m.undoOptions()!.buttons[0];
  assert.deepEqual(await m.undoButton(b, undefined, old), { kind: 'none' });
  undoCalls(calls, 2);                                    // the two sends, no undo call
  assert.equal((await m.undo(undefined, m.undoSeq)).kind, 'restored');
  undoCalls(calls, 3);
  assert.deepEqual(calls[2].characterIds, [2], 'the panel send is undone by the current seq only');
});

test('undo: canUndo is cheap and follows the set', async () => {
  const { m } = mk({ store: { [SENT_KEY]: { 1: R0 } } }); await m.refresh();
  assert.equal(m.canUndo(), false);
  await m.sendTo([1], dest, 'destination'); assert.equal(m.canUndo(), true);
  await m.undo(); assert.equal(m.canUndo(), false);
});

test('showResult puts the lines and the error of a menu send in the panel', async () => {
  const { m } = mk(); await m.refresh();
  let n = 0; m.onChange(() => n++);
  m.showResult([{ kind: 'ok', text: 'Hophib Ranger sent' }], null);
  assert.deepEqual(m.lines, [{ kind: 'ok', text: 'Hophib Ranger sent' }]); assert.equal(m.error, null); assert.ok(n > 0);
  m.showResult([], 'x'); assert.equal(m.error, 'x'); assert.deepEqual(m.lines, []);
});

// ---- wormhole legs --------------
const THERA_IDX = u.count;
const wEntry = path[2], wExit = path[path.length - 3];
const wRoute: RouteSnapshot = { ...route, path: [path[0], path[1], wEntry, THERA_IDX, wExit, path[path.length - 2], path[path.length - 1]], wormholeHops: [false, false, true, true, false, false] };

test('undo after a connection route restores the gate route', async () => {
  const E = { from: 30000142, to: 30002187, mode: 'fastest' as const, avoid: [] as number[], useJb: false, hops: 'every' as const, at: 5 };
  const { m, calls } = mk({ init: { characterIds: [1], every: true }, store: { [SENT_KEY]: { 1: E } } }); await m.refresh();
  await m.send(wRoute);
  assert.deepEqual(calls[0].destinationIds, [path[1], wEntry].map(i => u.ids[i]));
  assert.ok(!calls[0].destinationIds.includes(31000005));
  const o = await m.undo();
  assert.equal(o.kind, 'restored');
  assert.deepEqual(calls[1].destinationIds, path.slice(1).map(i => u.ids[i]), 'the whole gate route again, no wormhole leg');
});

test('a route without wormhole legs sends exactly as before', async () => {
  const { m, calls } = mk({ init: { characterIds: [1], every: true } }); await m.refresh();
  await m.send(route);
  assert.deepEqual(calls[0], { characterIds: [1], destinationIds: path.slice(1).map(i => u.ids[i]), clearOtherWaypoints: true });
  await m.send({ ...route, wormholeHops: path.slice(1).map(() => false) });
  assert.deepEqual(calls[1], calls[0]);
  m.setEvery(false);
  await m.send(route);
  assert.deepEqual(calls[2].destinationIds, [30002187]);
  const r = await m.sendTo([1], { ...route, wormholeHops: undefined }, 'destination');
  assert.equal(r.waypoints, 1); assert.deepEqual(calls[3].destinationIds, [30002187]);
});

test('sendTo stops a connection route at its wormhole entry, leg by leg', async () => {
  const { m, calls } = mk(); await m.refresh();
  await m.sendTo([1], wRoute, 'destination');
  assert.deepEqual(calls[0].destinationIds, [u.ids[wEntry]]);
  await m.sendTo([1], { ...wRoute, leg: 2 }, 'destination');
  assert.deepEqual(calls[1].destinationIds, [30002187]);
});

// ---- every jump when the avoid list or the Zarzakh switch changes the route ----------
const D1 = 'Sends every jump: your avoid list or Zarzakh changes this route.';
const R2 = 'Too long to send every jump: the game picks its own path and may cross an avoided system or Zarzakh.';
const BLOCKED = 'No route without your avoided systems or Zarzakh. Not sent.';
function ruled(o: { long?: number; avoid?: number[]; through?: boolean; every?: boolean } = {}) {
  const t = zz(o.long);
  const calls: EsiWaypointsParams[] = [], store: Record<string, unknown> = {};
  const rules = { avoid: (o.avoid ?? []).map(i => t.ids[i]), throughZarzakh: o.through ?? false };
  const m = new SendModel({
    characters: { list: async () => chars, groups: async () => [] },
    esi: { setWaypoints: async p => { calls.push(p); return p.characterIds.map(characterId => ({ characterId, ok: true as const })); } },
    storage: { get: async ({ key }) => store[key], set: async ({ key, value }) => { store[key] = value; return true; } },
    universe: () => t, now: () => 1000, rules: () => rules,
  }, { characterIds: [], every: o.every ?? false });
  const route = (path: number[]): RouteSnapshot => ({ path, from: t.ids[path[0]], to: t.ids[path.at(-1)!], mode: 'fastest', avoid: [...rules.avoid], useJb: false });
  const ids = (path: number[]) => path.slice(1).map(i => t.ids[i]);
  return { t, m, calls, store, rules, route, ids };
}
const SHORT = [0, 1, 2, 3], LONG = [0, 4, 5, 6, 3];

test('D1: a route the Zarzakh rule changes is sent jump by jump, and the panel says why', async () => {
  const r = ruled(); await r.m.refresh(); r.m.toggle(1);
  assert.deepEqual(r.m.hint(r.route(LONG)), { text: D1, warn: false });
  await r.m.send(r.route(LONG));
  assert.deepEqual(r.calls[0].destinationIds, r.ids(LONG));
  assert.equal((r.store[SENT_KEY] as Record<string, { hops: string }>)['1'].hops, 'every');
});

test('D1: a route the avoid list changes is sent jump by jump too', async () => {
  const r = ruled({ through: true, avoid: [1] }); await r.m.refresh(); r.m.toggle(1);
  await r.m.send(r.route(LONG));
  assert.deepEqual(r.calls[0].destinationIds, r.ids(LONG));
});

test('D1: an unchanged route still goes as the destination only', async () => {
  const r = ruled({ through: true }); await r.m.refresh(); r.m.toggle(1);
  assert.notEqual(r.m.hint(r.route(SHORT)).text, D1);
  await r.m.send(r.route(SHORT));
  assert.deepEqual(r.calls[0].destinationIds, [r.t.ids[3]]);
});

test('D1: past the waypoint limit the destination goes and the hint says the game picks its own path', async () => {
  const r = ruled({ long: 60 }); await r.m.refresh(); r.m.toggle(1);
  const path = [0, ...Array.from({ length: 60 }, (_, i) => 4 + i), 3];
  assert.deepEqual(r.m.hint(r.route(path)), { text: R2, warn: true });
  await r.m.send(r.route(path));
  assert.deepEqual(r.calls[0].destinationIds, [r.t.ids[3]]);
});

test('R2: past the limit on a route the rules do not change, the hint stays as it is', async () => {
  const r = ruled({ long: 60, through: true }); await r.m.refresh(); r.m.toggle(1);
  const path = [0, ...Array.from({ length: 60 }, (_, i) => 4 + i), 3];
  assert.deepEqual(r.m.hint(r.route(path)), { text: `Sends S3 to the autopilot. The game picks its own path.`, warn: false });
});

// ---- no route under the avoid list / Zarzakh rule ----
test('R1: a send to a target the rules leave no route to is blocked, from the panel and from the menu', async () => {
  const r = ruled({ avoid: [4] }); await r.m.refresh(); r.m.toggle(1);   // the ring's other side is avoided and Zarzakh is off: no way to 3
  assert.equal(r.m.blocked(r.route(LONG)), true);
  assert.deepEqual(r.m.hint(r.route(LONG)), { text: BLOCKED, warn: true });
  assert.equal(r.m.canSend(r.route(LONG)), false);
  await r.m.send(r.route(LONG));
  const out = await r.m.sendTo([1], r.route(LONG), 'destination');
  assert.equal(out.skipped, 'blocked');
  assert.equal((await r.m.sendTo([1], r.route(LONG), 'every')).skipped, 'blocked');
  assert.equal(r.calls.length, 0);
});

test('R1: a chosen target is never avoided: the send goes, destination only', async () => {
  const r = ruled({ through: true, avoid: [3] }); await r.m.refresh(); r.m.toggle(1);
  assert.equal(r.m.blocked(r.route(SHORT)), false);
  assert.equal(r.m.blocked({ from: r.t.ids[3], to: r.t.ids[3], mode: 'fastest', avoid: [], useJb: false }), false);
  assert.equal(r.m.everyForced(r.route(SHORT)), false, 'the target alone does not change the route');
  assert.equal(r.m.current(r.route(SHORT)).path?.at(-1), 3, 'a resend keeps its path');
  const out = await r.m.sendTo([1], r.route(SHORT), 'destination');
  assert.equal(out.skipped, null); assert.equal(out.hops, 'destination');
  assert.deepEqual(r.calls[0].destinationIds, [r.t.ids[3]]);
});

test('R1: an avoided target is still blocked when the other avoided systems or Zarzakh leave no way', async () => {
  const r = ruled({ avoid: [3, 4] }); await r.m.refresh();
  assert.equal(r.m.blocked(r.route(LONG)), true);
});

test('R1: not blocked while a route under the rules exists', async () => {
  const r = ruled(); await r.m.refresh();
  assert.equal(r.m.blocked(r.route(LONG)), false);
});

test('R1: Undo to a destination the rules now leave no route to is off', async () => {
  const r = ruled({ through: true }); await r.m.refresh();
  await r.m.sendTo([1], r.route(SHORT), 'destination');
  await r.m.sendTo([1], r.route([0, 4]), 'destination');
  r.rules.avoid = [r.t.ids[1], r.t.ids[4]];
  assert.equal(r.m.undoOptions()!.buttons[0].disabled, UNDO_TEXT.noRouteNow);
});

test('a forced every-jump switch is reported as forced, not one the pilot set', async () => {
  const r = ruled(); await r.m.refresh();
  assert.equal(r.m.everyForced(r.route(LONG)), true);
  r.rules.throughZarzakh = true;
  assert.equal(r.m.everyForced(r.route(SHORT)), false);
  assert.equal(r.m.everyForced(null), false);
});

test('D1: a menu send asked as destination only goes jump by jump when the rules change the route', async () => {
  const r = ruled(); await r.m.refresh();
  const out = await r.m.sendTo([1], r.route(LONG), 'destination');
  assert.deepEqual(r.calls[0].destinationIds, r.ids(LONG));
  assert.equal(out.hops, 'every');
});

test('Undo uses the avoid list as it is now, not as it was when the earlier route was sent', async () => {
  const r = ruled(); await r.m.refresh();
  await r.m.sendTo([1], r.route(LONG), 'every');
  await r.m.sendTo([1], r.route([0, 4]), 'destination');
  r.rules.avoid = [r.t.ids[5]]; r.rules.throughZarzakh = true;
  await r.m.undo();
  assert.equal(r.calls.length, 3);
  assert.deepEqual(r.calls[2].destinationIds, r.ids(SHORT), 'the way through the avoided system is not sent again');
});

test('Undo of a destination-only route goes jump by jump when the rules now change it', async () => {
  const r = ruled({ through: true }); await r.m.refresh();
  await r.m.sendTo([1], r.route(SHORT), 'destination');
  await r.m.sendTo([1], r.route([0, 4]), 'destination');
  r.rules.throughZarzakh = false;
  await r.m.undo();
  assert.deepEqual(r.calls[2].destinationIds, r.ids(LONG));
});

// ---- the game's own path, limits, From ----
/** zz() with the short side (through Zarzakh) low security: safest takes the long way by itself, the game's shortest does not. */
function lowShort(): Universe {
  return decodePack(tinyPack({
    systems: Array.from({ length: 7 }, (_, i) => ({ id: i === 2 ? ZARZAKH_ID : i + 1, name: 'S' + i, security: i === 1 || i === 2 ? 0.1 : 0.9 })),
    gates: [[0, 1], [1, 2], [2, 3], [0, 4], [4, 5], [5, 6], [6, 3]],
  }), 'x');
}
test('forced: safest mode equals the plain safest route, but the game may still cross Zarzakh or an avoided system', () => {
  const t = lowShort();
  assert.equal(rulesChangeRoute(t, 0, 3, 'safest', new Set()), true);
  assert.equal(rulesChangeRoute(t, 0, 3, 'safest', new Set([1]), undefined, true), true);
  assert.equal(rulesChangeRoute(t, 0, 3, 'safest', new Set(), undefined, true), false);
});
test('forced: an equal-length gate path through Zarzakh counts, one that is longer does not', () => {
  assert.equal(rulesChangeRoute(zz(2), 0, 3, 'fastest', new Set()), true);   // 0-4-5-3 ties with 0-1-2-3
  assert.equal(rulesChangeRoute(zz(3), 0, 4, 'fastest', new Set()), false);  // Zarzakh is on no shortest path to S4
});
test('forced: a bridge route is sent jump by jump when the gate path crosses Zarzakh', () => {
  const t = zz();
  const bridges = new Map([[0, [3]], [3, [0]]]);
  assert.equal(rulesChangeRoute(t, 0, 3, 'fastest', new Set(), bridges), true);
  assert.equal(rulesChangeRoute(t, 0, 3, 'fastest', new Set(), bridges, true), false);
});
test('a forced send past the limits says so in its result, and so does the Undo of it', async () => {
  const r = ruled({ long: 60 }); await r.m.refresh();
  const path = [0, ...Array.from({ length: 60 }, (_, i) => 4 + i), 3];
  const out = await r.m.sendTo([1], r.route(path), 'destination');
  assert.equal(out.tooLong, true); assert.equal(out.hops, 'destination');
  await r.m.sendTo([1], r.route([0, 4]), 'destination');
  const undone = await r.m.undoButton({ label: '', characterIds: [1], disabled: null, route: { from: r.t.ids[0], to: r.t.ids[3], mode: 'fastest', avoid: [], useJb: false, hops: 'destination', at: 1 } });
  assert.equal(undone.kind, 'restored');
  assert.equal(undone.kind === 'restored' && undone.result.tooLong, true);
});
test('a send within the limits, or one the rules do not change, is not marked too long', async () => {
  const r = ruled(); await r.m.refresh();
  assert.equal((await r.m.sendTo([1], r.route(LONG), 'destination')).tooLong, undefined);
});
test('From is never avoided: avoiding it neither blocks the send nor changes it', async () => {
  const r = ruled({ through: true, avoid: [0] }); await r.m.refresh(); r.m.toggle(1);
  assert.equal(r.m.blocked(r.route(SHORT)), false);
  assert.deepEqual(r.m.current({ ...r.route(SHORT) }).path, SHORT);
  await r.m.send(r.route(SHORT));
  assert.deepEqual(r.calls[0].destinationIds, [r.t.ids[3]]);
});
