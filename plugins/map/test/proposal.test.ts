// The route proposal: the decision (logic/proposal.ts), the line and the step list (pages/proposal-view.ts) against board-map-connections-2026-12-19.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ConnectionStore, type Connection, type Policy } from '../src/logic/connections.js';
import { ProposalState, noRouteHead, propose, proposalLine, safestCost, savesEnough, utcClock, type Proposal } from '../src/logic/proposal.js';
import { findDrawnRouteDetailed } from '../src/logic/route.js';
import { routeRows } from '../src/logic/routerows.js';
import { indexOf } from '../src/data/universe.js';
import { buildProposal, buildSendNext, buildSteps } from '../src/pages/proposal-view.js';
import { El, doc } from './fakedom.js';
import { bundled } from './bundled.js';
import type { RouteMode } from '../src/contract/types.js';

(globalThis as any).document = doc;
const board = readFileSync(new URL('../../design/board-map-connections-2026-12-19.html', import.meta.url), 'utf8');
const all = (e: El): El[] => [e, ...e.all()];
const hook = (e: El, t: string): El => { const f = all(e).find(x => x.attrs.get('data-t') === t); assert.ok(f, `data-t ${t}`); return f!; };

const MIN = 60_000, NOW = Date.UTC(2026, 11, 19, 21, 40), PLUGIN = 'dev.evecyno.thera';
const u = bundled();
// Tanoo to Nardiarang is 22 gate jumps; the exits (Odatrik, Vecamia) sit 3 jumps from each end: 3 + 1 + 1 + 3 = 8 plain jumps through Thera.
const S = indexOf(u, 30000001), A = indexOf(u, 30005207);
const conns: Connection[] = [
  { id: 'a', hub: 'thera', system: 30002509, maxShip: 'xlarge', eol: false, expiresAt: NOW + 18 * 60 * MIN, sigExit: 'AAA-111', sigHub: 'BBB-222' },
  { id: 'b', hub: 'thera', system: 30005195, maxShip: 'large', eol: false, expiresAt: NOW + 9 * 60 * MIN, sigExit: 'CCC-333', sigHub: 'DDD-444' },
];
const gateRoute = (mode: RouteMode = 'fastest') => findDrawnRouteDetailed(u, S, A, mode, new Set())!;
function store(policy: Policy | undefined, over: { asOf?: number; consumer?: string; credit?: string } = {}): ConnectionStore {
  const cs = new ConnectionStore(u, () => NOW);
  cs.set(over.consumer ?? PLUGIN, { asOf: over.asOf ?? NOW - 2 * MIN, credit: over.credit ?? 'EvE-Scout / Signal Cartel', ...(policy ? { policy } : {}), connections: conns });
  return cs;
}
const run = (cs: ConnectionStore | null, mode: RouteMode = 'fastest', hidden: ReadonlySet<string> = new Set()) => propose(u, cs, { from: S, to: A, mode, avoid: new Set(), hidden });
/** The saving of the fixture with penalty 3: gate jumps minus (connection jumps + 2 holes x 3). */
const PEN = 3;
const base = (() => { const g = gateRoute().path.length - 1, cx = findDrawnRouteDetailed(u, S, A, 'fastest', new Set(), undefined, store({ propose: true, penalty: PEN, allowEol: true }).usable({ hidden: new Set() }), NOW)!; return { g, c: cx.plain!, saving: g - (cx.plain! + 2 * PEN) }; })();

test('the fixture is the one the numbers below rest on', () => { assert.deepEqual(base, { g: 22, c: 8, saving: 8 }); });

test('proposes when the saving with penalties is at least minSaving', () => {
  const r = run(store({ propose: true, penalty: PEN, minSaving: base.saving }));
  assert.ok(r.proposal, 'a proposal');
  assert.equal(r.proposal!.gatePlain, base.g); assert.equal(r.proposal!.cxPlain, base.c); assert.equal(r.proposal!.holes, 2);
  assert.equal(r.proposal!.hub, 'Thera'); assert.equal(r.proposal!.consumer, PLUGIN); assert.equal(r.proposal!.credit, 'EvE-Scout / Signal Cartel'); assert.equal(r.proposal!.asOf, NOW - 2 * MIN);
  assert.equal(r.gate!.path.length - 1, base.g, 'the gate route stays the result until Show');
  assert.equal(r.gate!.wormholeHops, undefined);
});
test('does not propose at minSaving minus one', () => {
  assert.equal(run(store({ propose: true, penalty: PEN, minSaving: base.saving + 1 })).proposal, null);
  assert.equal(savesEnough({ gatePlain: 20, cxPlain: 8, penalties: 3, minSaving: 9 }), true);
  assert.equal(savesEnough({ gatePlain: 20, cxPlain: 8, penalties: 3, minSaving: 10 }), false);
  assert.equal(savesEnough({ gatePlain: 20, cxPlain: 8, penalties: 0, minSaving: 12 }), true, 'without penalties the same numbers save 12');
});
test('the penalty counts once per wormhole hop', () => {
  const at = (penalty: number, minSaving: number) => run(store({ propose: true, penalty, minSaving, allowEol: true })).proposal !== null;
  assert.equal(at(0, 14), true); assert.equal(at(0, 15), false, 'no penalty: 22 - 8 = 14');
  assert.equal(at(4, 6), true); assert.equal(at(4, 7), false, 'penalty 4 on two holes: 22 - (8 + 8) = 6');
});
test('safest proposes only when the safest cost is also lower', () => {
  // the safest gate route of the fixture has one low-sec system (cost 1 000 023); every route through null-sec Thera costs more than a million, so no proposal although it is shorter
  const cs = store({ propose: true, penalty: 3, minSaving: 1, allowEol: true });
  assert.ok(run(cs, 'fastest').proposal, 'fastest proposes with the same connections');
  const safe = run(cs, 'safest');
  assert.equal(safe.proposal, null); assert.ok(safestCost(u, safe.gate!.path) < 2_000_000);
  // a pair whose safest gate route crosses five low-sec systems: one entry into Thera is cheaper
  const S2 = indexOf(u, 30003004), A2 = indexOf(u, 30000008), cs2 = new ConnectionStore(u, () => NOW);
  cs2.set(PLUGIN, { asOf: NOW, credit: 'c', policy: { propose: true, penalty: 0, minSaving: 1, allowEol: true }, connections: [
    { id: 'a', hub: 'thera', system: 30003002, maxShip: 'xlarge', eol: false, expiresAt: NOW + 18 * 60 * MIN, sigExit: 'AAA-111' },
    { id: 'b', hub: 'thera', system: 30000007, maxShip: 'xlarge', eol: false, expiresAt: NOW + 18 * 60 * MIN, sigExit: 'CCC-333' }] });
  const r = propose(u, cs2, { from: S2, to: A2, mode: 'safest', avoid: new Set(), hidden: new Set() });
  assert.ok(r.proposal, 'a lower safest cost proposes');
  assert.equal(safestCost(u, r.gate!.path), 5_000_015); assert.equal(safestCost(u, r.proposal!.cx.path), 1_000_004);
  assert.deepEqual([r.proposal!.gatePlain, r.proposal!.cxPlain], [15, 4]);
  const hi = u.security.findIndex(x => x >= 0.5);
  assert.equal(safestCost(u, [hi, hi]), 1); assert.equal(safestCost(u, [hi, u.count, hi]), 2 + 1_000_000);
});
test('two sources on one route: the stricter minSaving decides', () => {
  const cs = new ConnectionStore(u, () => NOW), pol = (minSaving: number): Policy => ({ propose: true, penalty: 0, minSaving, allowEol: true });
  cs.set(PLUGIN, { asOf: NOW, credit: 'one', policy: pol(14), connections: [conns[0]] });
  cs.set('dev.other', { asOf: NOW, credit: 'two', policy: pol(15), connections: [conns[1]] });
  assert.equal(run(cs).proposal, null, 'saving 14 is below the 15 of the second source');
  cs.set('dev.other', { asOf: NOW, credit: 'two', policy: pol(14), connections: [conns[1]] });
  assert.ok(run(cs).proposal, 'both ask for 14');
});
test('the shown numbers are plain jump counts', () => {
  const p = run(store({ propose: true, penalty: PEN, minSaving: 1 })).proposal!;
  assert.equal(p.cxPlain, base.c, 'no penalty in the connection count'); assert.equal(p.gatePlain, base.g);
  assert.equal(proposalLine(p), `Via Thera: 8 jumps instead of 22 (wormholes, as of 21:38 UTC).`);
  assert.equal(proposalLine({ hub: 'Turnur', cxPlain: 9, gatePlain: 27, asOf: Date.UTC(2026, 11, 19, 21, 40) }), 'Via Turnur: 9 jumps instead of 27 (wormholes, as of 21:40 UTC).');
  assert.equal(utcClock(Date.UTC(2026, 0, 2, 3, 4)), '03:04 UTC'); assert.equal(utcClock(Date.UTC(2026, 0, 2, 23, 59)), '23:59 UTC');
});
test('Not now hides it until from, to or mode changes', () => {
  const s = new ProposalState(), p = run(store({ propose: true, penalty: PEN, minSaving: 1 })).proposal!;
  s.sync('1|2|fastest'); assert.equal(s.view(p), 'offer');
  s.notNow(); assert.equal(s.view(p), 'dismissed');
  s.sync('1|2|fastest'); assert.equal(s.view(p), 'dismissed', 'the same search keeps it hidden');
  s.sync('1|3|fastest'); assert.equal(s.view(p), 'offer', 'to changed');
  s.notNow(); s.sync('0|3|fastest'); assert.equal(s.view(p), 'offer', 'from changed');
  s.notNow(); s.sync('0|3|safest'); assert.equal(s.view(p), 'offer', 'mode changed');
  s.notNow(); s.undo(); assert.equal(s.view(p), 'offer', 'Undo brings it back');
  s.show(); assert.equal(s.view(p), 'showing'); s.sync('0|3|safest'); assert.equal(s.view(p), 'showing');
  s.sync('0|4|safest'); assert.equal(s.view(p), 'offer', 'Show is forgotten with the route');
  s.show(); assert.equal(s.view(null), 'none'); assert.equal(s.view(p), 'offer', 'no proposal forgets Show');
  s.notNow(); s.show(); assert.equal(s.view(p), 'showing', 'Show after Not now');
});
test('no source with propose true means no proposal', () => {
  assert.equal(run(store(undefined)).proposal, null, 'a consumer without a policy');
  assert.equal(run(store({ propose: false, minSaving: 1 })).proposal, null, 'propose false');
  assert.equal(run(null).proposal, null, 'no store');
  assert.ok(run(null).gate, 'the gate route stays');
  assert.equal(run(store({ propose: true, penalty: PEN, minSaving: 1 }), 'fastest', new Set([PLUGIN])).proposal, null, 'hidden in the Layers panel');
  const stale = store({ propose: true, penalty: PEN, minSaving: 1 }, { asOf: NOW - 31 * MIN });
  assert.equal(run(stale).proposal, null, 'a stale set');
  // a second source that proposes does not borrow from the one that does not
  const cs = store({ propose: false, minSaving: 1 }); cs.set('dev.other', { asOf: NOW, credit: 'Other', policy: { propose: true, penalty: 1, minSaving: 1 }, connections: [] });
  assert.equal(run(cs).proposal, null);
});

// ---- the line and the steps ------------------------------------------------------------------------------------------------------------------------------------
const hooks = () => { const calls: string[] = []; return { calls, h: { show: () => calls.push('show'), notNow: () => calls.push('notNow'), undo: () => calls.push('undo') } }; };
const offered = (): Proposal => run(store({ propose: true, penalty: PEN, minSaving: 1, allowEol: true })).proposal!;
test('the offer is the board markup: line, source, Show, Not now', () => {
  const p = offered(), { calls, h } = hooks(), el = buildProposal('offer', p, h) as unknown as El;
  assert.equal(el.className, 'map-prop'); assert.equal(el.attrs.get('data-t'), 'proposal'); assert.equal(el.attrs.get('data-state'), 'offer');
  assert.equal(el.querySelector('.map-prop-text')!.textContent, proposalLine(p));
  assert.equal(hook(el, 'proposal-src').textContent, `EvE-Scout / Signal Cartel \u00b7 ${PLUGIN}`); assert.equal(hook(el, 'proposal-src').querySelector('code')!.textContent, PLUGIN);
  const show = hook(el, 'proposal-show'); assert.equal(show.textContent, 'Show'); assert.equal(show.attrs.get('aria-pressed'), 'false');
  show.fire('click'); hook(el, 'proposal-no').fire('click'); assert.deepEqual(calls, ['show', 'notNow']);
  for (const e of all(el)) {
    for (const c of e.className.split(/\s+/).filter(Boolean)) assert.ok(board.includes(c), `class ${c}`);
    const t = e.attrs.get('data-t'); if (t) assert.ok(board.includes(`data-t="${t}"`), `hook ${t}`);
  }
});
test('showing: pressed Showing and no Not now; dismissed: a muted line with Undo; none: nothing', () => {
  const p = offered(), { calls, h } = hooks();
  const showing = buildProposal('showing', p, h) as unknown as El;
  assert.equal(showing.attrs.get('data-state'), 'showing'); assert.equal(hook(showing, 'proposal-show').textContent, 'Showing'); assert.equal(hook(showing, 'proposal-show').attrs.get('aria-pressed'), 'true');
  assert.equal(all(showing).some(e => e.attrs.get('data-t') === 'proposal-no'), false);
  const gone = buildProposal('dismissed', p, h) as unknown as El;
  assert.equal(gone.attrs.get('data-state'), 'dismissed'); assert.equal(gone.querySelector('span')!.textContent, 'Proposal hidden for this route.');
  hook(gone, 'proposal-undo').fire('click'); assert.deepEqual(calls, ['undo']);
  assert.equal(buildProposal('none', p, h), null); assert.equal(buildProposal('offer', null, h), null);
});
function steps(leg: number) {
  const p = offered(), cx = p.cx;
  const rows = routeRows(u, cx.path, cx.bridgeHops, { hops: cx.wormholeHops!, edges: cx.wormholeEdges!, now: NOW, asOf: () => NOW - 2 * MIN });
  const sent: number[] = [], copied: string[] = [];
  const ol = buildSteps(u, cx, rows, leg, { copy: s => copied.push(s) }) as unknown as El;
  const send = buildSendNext(u, cx, leg, { sendNext: j => sent.push(j) }) as unknown as El[];
  return { ol, send, sent, copied, items: ol.all().filter(e => e.attrs.get('data-t') === 'step'), p };
}
test('the step list: gates, warp and jump into the hub, warp and jump out, gates', () => {
  const { ol, items, p } = steps(0);
  assert.equal(ol.className, 'map-steps'); assert.equal(ol.attrs.get('data-t'), 'steps');
  const text = items.map(i => i.querySelector('.map-step-body')!.textContent);
  assert.ok(text.some(t => t.startsWith('Warp to signature AAA-111 in Odatrik and jump into Thera')), text.join(' | '));
  assert.ok(text.some(t => t.startsWith('Warp to signature DDD-444 in Thera and jump to Vecamia')), text.join(' | '));
  assert.ok(items.map(i => i.querySelector('.map-step-n')!.textContent).every((n, k) => n === String(k + 1)), 'numbered 1..n');
  const wh = items.filter(i => i.querySelector('.map-step-meta'));
  assert.equal(wh.length, 2);
  assert.deepEqual(wh[0].querySelector('.map-step-meta')!.all().map(e => e.textContent), ['Thera, XL', '18 h left', '2 min ago', 'Mass not known']);
  assert.equal(p.holes, 2);
  for (const e of all(ol)) {
    for (const c of e.className.split(/\s+/).filter(Boolean)) assert.ok(board.includes(c), `class ${c}`);
  }
});
test('step states follow the leg; no step has a button of its own', () => {
  const states = (leg: number) => steps(leg).items.map(i => i.attrs.get('data-state'));
  assert.deepEqual(states(0), ['next', 'todo', 'todo', 'todo']);
  assert.deepEqual(states(1), ['done', 'done', 'next', 'todo'], 'in Thera: the jump out is next');
  assert.deepEqual(states(2), ['done', 'done', 'done', 'next']);
  for (const leg of [0, 1, 2]) assert.equal(all(steps(leg).ol).filter(e => e.attrs.get('data-t') === 'step-set' || e.className === 'map-step-act').length, 0, 'one action per leg, below the list: no per-step button');
});
test('one [Send next leg] under the list: the current gate leg; disabled while a wormhole step is next, until the character is at the exit', () => {
  const btn = (leg: number) => { const s = steps(leg); return { s, b: s.send.find(e => e.attrs.get('data-t') === 'step-send-next')!, reason: s.send.find(e => e.className === 'map-prop-reason') }; };
  const first = btn(0);
  assert.equal(first.s.send.length, 2, 'the button and the reason line');
  assert.equal(first.b.className, 'map-go map-send'); assert.equal(first.b.attrs.get('disabled'), undefined);
  assert.match(first.b.textContent, /^Send next leg/); assert.match(first.b.querySelector('.map-send-sub')!.textContent, /^Gates to \S+, \d+ jumps?$/);
  assert.equal(first.reason!.textContent, 'Waypoints stop at the wormhole entry: the game cannot route through a wormhole.');
  first.b.fire('click'); assert.deepEqual(first.s.sent, [0], 'sends the current leg');
  const at = btn(1);   // the pilot is in Thera: the wormhole step is next, the last gate leg is not reachable yet
  assert.equal(at.b.attrs.get('disabled'), ''); assert.match(at.b.querySelector('.map-send-sub')!.textContent, /^Available when you are in \S+/);
  at.b.fire('click'); assert.deepEqual(at.s.sent, [], 'a disabled button sends nothing');
  const last = btn(2); assert.equal(last.b.attrs.get('disabled'), undefined); assert.match(last.b.querySelector('.map-send-sub')!.textContent, /^Gates to Nardiarang, \d+ jumps?$/);
  last.b.fire('click'); assert.deepEqual(last.s.sent, [2], 'the last gate leg is leg 2 of the route');
  assert.deepEqual(buildSendNext(u, steps(0).p.cx, 3, { sendNext() {} }), [], 'past the last leg there is nothing to send');
});
test('the proposal never sends a waypoint by itself', () => {
  const p = offered(), { calls, h } = hooks();
  const { ol, sent, copied } = steps(0);
  const prop = buildProposal('offer', p, h) as unknown as El;
  assert.deepEqual(sent, [], 'building the steps sent nothing');
  hook(prop, 'proposal-show').fire('click'); hook(prop, 'proposal-no').fire('click');
  assert.deepEqual(sent, [], 'Show and Not now send nothing'); assert.deepEqual(calls, ['show', 'notNow']);
  all(ol).find(e => e.attrs.get('data-t') === 'wh-sig')!.fire('click');
  assert.deepEqual(sent, [], 'copying a signature sends nothing'); assert.deepEqual(copied, ['AAA-111']);
  const s0 = steps(0); s0.send.find(e => e.attrs.get('data-t') === 'step-send-next')!.fire('click');
  assert.deepEqual(s0.sent, [0], 'one click on [Send next leg], one leg');
  // the legs sent stop at the wormhole entry: the virtual Thera node is never in a gate step
  const legs = p.cx.path;
  assert.ok(legs.includes(u.count), 'the proposal goes through Thera');
});

// ---- the connection route without a gate route ----------------------------------------------------------------------------------------------------------------
// The destination holds a wormhole of its own and every gate neighbour of it is on the avoid list: no gate route, but Thera reaches it.
const lock = (() => { const a = new Set<number>(); for (let k = u.adjStart[A]; k < u.adjStart[A + 1]; k++) a.add(u.adj[k]); return a; })();
const island = (cs: ConnectionStore | null) => propose(u, cs, { from: S, to: A, mode: 'fastest', avoid: lock, hidden: new Set() });
const isleConns: Connection[] = [conns[0], { id: 'c', hub: 'thera', system: 30005207, maxShip: 'large', eol: false, expiresAt: NOW + 9 * 60 * MIN, sigExit: 'EEE-555', sigHub: 'FFF-666' }];
const isleStore = (): ConnectionStore => { const cs = new ConnectionStore(u, () => NOW); cs.set(PLUGIN, { asOf: NOW - 2 * MIN, credit: 'EvE-Scout / Signal Cartel', policy: { propose: true, penalty: PEN, minSaving: 1, allowEol: true }, connections: isleConns }); return cs; };
test('a pair with a gate route keeps the gate route and the saving rule', () => {
  const r = run(store({ propose: true, penalty: PEN, minSaving: 1 }));
  assert.ok(r.gate); assert.ok(r.proposal); assert.equal(r.proposal!.gateless, undefined);
  assert.equal(proposalLine(r.proposal!), 'Via Thera: 8 jumps instead of 22 (wormholes, as of 21:38 UTC).');
  assert.equal(noRouteHead('dismissed', r.proposal), 'No route', 'a gate route exists: the head is never "No gate route"');
});
test('only the connection route exists: offered without the saving rule, then Not now says "No gate route"', () => {
  const r = island(isleStore());
  assert.equal(r.gate, null); assert.ok(r.proposal, 'offered');
  const p = r.proposal!; assert.equal(p.gateless, true); assert.equal(p.holes, 2); assert.ok(p.cx.path.includes(u.count));
  assert.equal(proposalLine(p), `No gate route. Via Thera: ${p.cxPlain} jumps (wormholes, as of 21:38 UTC).`);
  const s = new ProposalState(); s.sync('k');
  assert.equal(s.view(p), 'offer'); assert.equal(noRouteHead('offer', p), 'No route');
  const { calls, h } = hooks(), el = buildProposal('offer', p, h) as unknown as El;
  assert.equal(el.querySelector('.map-prop-text')!.textContent, proposalLine(p));
  hook(el, 'proposal-show').fire('click'); hook(el, 'proposal-no').fire('click'); assert.deepEqual(calls, ['show', 'notNow']);
  s.show(); assert.equal(s.view(p), 'showing'); assert.equal(noRouteHead('showing', p), 'No route');
  s.notNow(); assert.equal(s.view(p), 'dismissed'); assert.equal(noRouteHead('dismissed', p), 'No gate route');
});
test('the connection-only offer ignores the saving rule but not the sources', () => {
  assert.ok(island(isleStore()).proposal, 'no saving needed without a gate route');
  const off = new ConnectionStore(u, () => NOW); off.set(PLUGIN, { asOf: NOW, credit: 'c', policy: { propose: false, minSaving: 1 }, connections: isleConns });
  assert.equal(island(off).proposal, null, 'propose false'); assert.equal(island(null).proposal, null, 'no store');
});
test('neither route exists: no proposal, "No route"', () => {
  const none = island(store({ propose: true, penalty: PEN, minSaving: 1 }));   // the fixture connections do not reach the destination
  assert.equal(none.gate, null); assert.equal(none.proposal, null); assert.equal(noRouteHead('none', null), 'No route');
});
