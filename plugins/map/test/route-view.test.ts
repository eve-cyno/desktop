// The route panel's proposal glue (pages/route-view.ts run()): the offer line instead of "No route" when only a connection route exists, Not now / Undo / Show, and the step list
// following the pilot. Fake DOM, the bundled universe, a fake layer store; the decisions themselves are tested in proposal.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountRoute, type RouteView } from '../src/pages/route-view.js';
import { ConnectionStore, type Connection } from '../src/logic/connections.js';
import { indexOf } from '../src/data/universe.js';
import { routeLegs } from '../src/logic/waypoints.js';
import { El, doc } from './fakedom.js';
import { bundled } from './bundled.js';
import { ZARZAKH_ID } from '../src/logic/route.js';

(globalThis as any).document = doc;
(doc as any).createTextNode = (t: string) => Object.assign(new El('#text', doc), { text: t });
Object.assign(El.prototype, {
  insertAdjacentElement(this: El, _pos: string, e: El) { this.after(e); return e; },
  before(this: El, n: El) { const p = this.parent; if (!p) return; n.remove(); n.parent = p; p.kids.splice(p.kids.indexOf(this), 0, n); },
});

const MIN = 60_000, NOW = Date.UTC(2026, 11, 19, 21, 40), PLUGIN = 'dev.evecyno.thera';
const u = bundled();
const S = indexOf(u, 30000001), A = indexOf(u, 30005207);
const lock = (() => { const a: number[] = []; for (let k = u.adjStart[A]; k < u.adjStart[A + 1]; k++) a.push(u.ids[u.adj[k]]); return a; })();   // every gate neighbour of A avoided: no gate route
const conns: Connection[] = [
  { id: 'a', hub: 'thera', system: 30002509, maxShip: 'xlarge', eol: false, expiresAt: NOW + 18 * 60 * MIN, sigExit: 'AAA-111', sigHub: 'BBB-222' },
  { id: 'c', hub: 'thera', system: 30005207, maxShip: 'large', eol: false, expiresAt: NOW + 9 * 60 * MIN, sigExit: 'EEE-555', sigHub: 'FFF-666' },
];
const cstore = (list: Connection[]): ConnectionStore => {
  const cs = new ConnectionStore(u, () => NOW);
  cs.set(PLUGIN, { asOf: NOW - 2 * MIN, credit: 'EvE-Scout / Signal Cartel', policy: { propose: true, penalty: 3, minSaving: 1, allowEol: true }, connections: list });
  return cs;
};

function setup(cs: ConnectionStore | null, avoid: number[]) {
  const mk = (tag: string, t?: string, attrs: Record<string, string> = {}): El => { const e = new El(tag, doc); if (t) e.setAttribute('data-t', t); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('div'), sum = mk('div', undefined, { class: 'map-sum' }), none = mk('p', 'route-none'), nb = mk('b'), ns = mk('span');
  none.append(nb, ns);
  const modeBox = mk('div', 'route-mode'), avoidBox = mk('div', 'route-avoid'), avoidIn = mk('input', 'route-avoid-add');
  avoidBox.append(avoidIn);
  for (const m of ['fastest', 'safest']) { const b = mk('button', undefined, { 'data-mode': m }); (b as any).dataset = { mode: m }; modeBox.append(b); }
  const el: Record<string, El> = {};
  for (const t of ['btn-route', 'btn-layers', 'route-from', 'route-to', 'route-swap', 'route-go', 'route-clear', 'route-jb', 'route-jb-count', 'route-jb-hint', 'route-jb-skipped', 'route-jb-detail', 'route-zarzakh', 'route-bridges', 'route-jumps', 'route-rows']) el[t] = mk(t === 'route-rows' ? 'ol' : 'button', t);
  const sides = [mk('div', undefined, { class: 'map-side' }), mk('div', undefined, { class: 'map-side' })];
  root.append(...sides, ...Object.values(el), modeBox, avoidBox, sum, none);
  const layers: { set: number; clear: number } = { set: 0, clear: 0 };
  const app: any = {
    universe: u, store: { setLayer: () => { layers.set++; }, clearLayer: () => { layers.clear++; } }, connections: cs, hiddenSources: new Set<string>(),
    bridges: { edges: [], adj: new Map(), skipped: [] }, routeBridges: null, routeWormholes: null, routeVias: [], onChange: (fn: () => void) => { changed.push(fn); },
  };
  const barred: number[][] = [], results: any[] = [], changed: (() => void)[] = [], states_: any[] = [];
  const view: RouteView = mountRoute(app, root as any, { from: u.ids[S], to: u.ids[A], mode: 'fastest', avoid, useJb: false, throughZarzakh: false }, { onState: r => states_.push(r), onResult: r => results.push(r), onBarred: b => barred.push(b) });
  const all = (): El[] => root.all();
  const hook = (t: string): El | undefined => all().find(e => e.attrs.get('data-t') === t);
  return { view, app, changed, onResult: results, go: () => el['route-go'].fire('click'), none, head: () => nb.textContent, why: () => ns.textContent, prop: () => hook('proposal'), hook, layers, results, barred, saved: states_, steps: () => hook('steps') };
}
const states = (e: El | undefined): string[] => e ? e.all().filter(x => x.attrs.get('data-t') === 'step').map(x => x.attrs.get('data-state')!) : [];

test('a gateless pair shows the offer line and no "No route"', () => {
  const t = setup(cstore(conns), lock); t.go();
  assert.equal(t.none.hidden, true, 'the empty-panel line is hidden while the offer stands');
  assert.equal(t.prop()!.attrs.get('data-state'), 'offer');
  assert.match(t.prop()!.querySelector('.map-prop-text')!.textContent, /^No gate route\. Via Thera: \d+ jumps/);
  assert.equal(t.layers.set, 0, 'nothing is drawn before Show');
});
test('Not now says "No gate route" with Undo; Undo brings the offer back', () => {
  const t = setup(cstore(conns), lock); t.go();
  t.hook('proposal-no')!.fire('click');
  assert.equal(t.prop()!.attrs.get('data-state'), 'dismissed'); assert.ok(t.hook('proposal-undo'));
  assert.equal(t.none.hidden, false); assert.equal(t.head(), 'No gate route');
  assert.equal(t.why(), 'with these systems avoided', 'the avoid list is why: the same wording as "No route"');
  t.hook('proposal-undo')!.fire('click');
  assert.equal(t.prop()!.attrs.get('data-state'), 'offer'); assert.equal(t.none.hidden, true);
});
test('Show draws the connection route and lists its steps', () => {
  const t = setup(cstore(conns), lock); t.go();
  t.hook('proposal-show')!.fire('click');
  assert.equal(t.prop()!.attrs.get('data-state'), 'showing'); assert.equal(t.layers.set, 1, 'the connection route is drawn');
  assert.ok(t.steps(), 'the step list'); assert.equal(t.none.hidden, true);
  assert.equal(t.results.at(-1).wormholeHops.some(Boolean), true, 'the snapshot carries the wormhole hops');
});
test('neither route: "No route" and no proposal', () => {
  const t = setup(cstore([conns[0]]), lock); t.go();
  assert.equal(t.none.hidden, false); assert.equal(t.head(), 'No route'); assert.equal(t.why(), 'with these systems avoided');
  assert.equal(t.prop(), undefined);
});
test('setFollowedFrom into the exit leg rebuilds the step list', () => {
  const t = setup(cstore(conns), lock); t.go(); t.hook('proposal-show')!.fire('click');
  const before = states(t.steps());
  assert.equal(before[0], 'next');
  const path: number[] = t.results.at(-1).path, th = path.indexOf(u.count);   // path holds universe indices; Thera is past the end
  assert.ok(th >= 0, 'the route passes through Thera');
  t.view.setFollowedFrom(path[th + 1]);   // the exit leg of a Thera route is leg 2 (leg 1 is Thera alone)
  const after = states(t.steps());
  assert.notDeepEqual(after, before, 'the steps follow the pilot'); assert.equal(after[0], 'done');
  assert.equal(t.results.at(-1).leg, 2); assert.deepEqual(after, ['done', 'done', 'done']);
});

const sends = (t: ReturnType<typeof setup>): El[] => t.hook('steps')!.parent!.kids.filter(e => e.attrs.get('data-t') === 'step-send-next');
test('one [Send next leg] under the step list, none per step, and it follows the pilot', () => {
  const t = setup(cstore(conns), lock);
  t.go(); t.hook('proposal-show')!.fire('click');
  assert.equal(sends(t).length, 1); assert.equal(t.hook('step-set'), undefined, 'no per-step button');
  const path: number[] = t.results.at(-1).path, th = path.indexOf(u.count);
  t.view.setFollowedFrom(path[th + 1]);   // exit leg: the button follows the pilot; a one-system exit leg has no gate run left to send, so no button
  const legs = routeLegs(path, t.results.at(-1).wormholeHops);
  assert.equal(sends(t).length, legs[2].length >= 2 ? 1 : 0); assert.equal(t.results.at(-1).leg, 2);
});
test('a new search that finds the same route keeps the leg the pilot is on; another route starts at leg 0', () => {
  const t = setup(cstore(conns), lock); t.go(); t.hook('proposal-show')!.fire('click');
  const path: number[] = t.results.at(-1).path, th = path.indexOf(u.count);
  t.view.setFollowedFrom(path[th + 1]);
  assert.equal(t.results.at(-1).leg, 2); assert.deepEqual(states(t.steps()), ['done', 'done', 'done']);
  // the jump-bridge network changed (the only thing that makes the panel search the shown route again; the 5-minute connection refresh and a policy change do not)
  t.app.bridges = { edges: [], adj: new Map(), skipped: [] }; for (const f of t.changed) f();
  assert.equal(t.results.at(-1).leg, 2, 'the same route keeps the leg'); assert.deepEqual(states(t.steps()), ['done', 'done', 'done']);
  // Not now and Undo search again too
  t.hook('proposal-show')!.fire('click');
  assert.equal(t.results.at(-1).leg, 2, 'Show again on the same route keeps the leg');
  // a different route (other ends) starts over
  const other = indexOf(u, 30002509);
  t.view.routeTo(other);
  assert.notEqual(t.results.at(-1)?.leg, 2);
});
test('a connection refresh or a policy change does not search the route again', () => {
  const cs = cstore(conns), t = setup(cs, lock); t.go(); t.hook('proposal-show')!.fire('click');
  const n = t.results.length, path: number[] = t.results.at(-1).path, th = path.indexOf(u.count);
  t.view.setFollowedFrom(path[th + 1]);
  const m = t.results.length;
  cs.set(PLUGIN, { asOf: NOW, credit: 'EvE-Scout / Signal Cartel', policy: { propose: true, penalty: 3, minSaving: 5, allowEol: true }, connections: conns }); for (const f of t.changed) f();
  assert.equal(t.results.length, m, 'no new result: the route on show is untouched'); assert.ok(n <= m);
  assert.equal(t.results.at(-1).leg, 2);
});

test('editing the avoid list searches the shown route again, on adding and on removing a system', () => {
  const t = setup(null, []); t.go();
  const before: number[] = t.onResult.at(-1).path, mid = before[Math.floor(before.length / 2)];
  const input = t.hook('route-avoid-add') as any;
  input.value = u.names[mid]; input.fire('keydown', { key: 'Enter' });
  assert.equal(t.onResult.at(-1).path.includes(mid), false, 'the new route does not enter it');
  t.hook('route-avoid-chip')!.all().find(e => e.tag === 'button')!.fire('click');
  assert.deepEqual(t.onResult.at(-1).path, before);
});

test('the panel keeps Zarzakh transit from its state and searches with it', () => {
  const z = indexOf(u, ZARZAKH_ID);
  const near = Array.from(u.adj.slice(u.adjStart[z], u.adjStart[z + 1]));
  const t = setup(null, []);
  assert.equal(t.view.inputs().throughZarzakh, false);
  const paths = (throughZarzakh: boolean) => near.slice(1).map(n => {
    t.view.set({ from: u.ids[near[0]], to: u.ids[n], mode: 'fastest', avoid: [], useJb: false, throughZarzakh }); t.go();
    return t.onResult.at(-1).path as number[];
  });
  assert.equal(paths(false).some(p => p.includes(z)), false);
  assert.equal(paths(true).some(p => p.includes(z)), true);
  assert.equal(t.view.inputs().throughZarzakh, true);
});

test('Fly through Zarzakh: the switch shows the state, a click saves it and finds the shown route again', () => {
  const z = indexOf(u, ZARZAKH_ID);
  const near = Array.from(u.adj.slice(u.adjStart[z], u.adjStart[z + 1]));
  const t = setup(null, []);
  const sw = t.hook('route-zarzakh')!;
  assert.equal(sw.attrs.get('aria-checked'), 'false');
  // a pair of Zarzakh neighbours whose shortest way goes through it
  const to = near.slice(1).find(n => { t.view.set({ from: u.ids[near[0]], to: u.ids[n], mode: 'fastest', avoid: [], useJb: false, throughZarzakh: true }); t.go(); return (t.onResult.at(-1).path as number[]).includes(z); })!;
  assert.ok(to !== undefined);
  assert.equal(sw.attrs.get('aria-checked'), 'true', 'set() shows the stored state');
  const runs = t.onResult.length;
  sw.fire('click');
  assert.equal(sw.attrs.get('aria-checked'), 'false');
  assert.equal(t.saved.at(-1).throughZarzakh, false, 'saved, so it survives a reload');
  assert.ok(t.onResult.length > runs, 'the shown route is found again');
  assert.equal((t.onResult.at(-1).path as number[]).includes(z), false);
  sw.fire('click');
  assert.equal(t.saved.at(-1).throughZarzakh, true);
  assert.equal((t.onResult.at(-1).path as number[]).includes(z), true);
});

test('toggleAvoid: the system joins or leaves the avoid chips, is saved, and the shown route is found again', () => {
  const t = setup(null, []);
  t.view.set({ from: u.ids[S], to: u.ids[A], mode: 'fastest', avoid: [], useJb: false, throughZarzakh: false }); t.go();
  const first = t.onResult.at(-1).path as number[];
  const mid = u.ids[first[Math.floor(first.length / 2)]];
  const chips = () => t.hook('route-avoid')!.all().filter(e => e.attrs.get('data-t') === 'route-avoid-chip').length;
  t.view.toggleAvoid(mid);
  assert.equal(chips(), 1); assert.deepEqual(t.view.inputs().avoid, [mid]); assert.deepEqual(t.saved.at(-1).avoid, [mid]);
  assert.equal((t.onResult.at(-1).path as number[]).includes(indexOf(u, mid)), false, 'found again');
  t.view.toggleAvoid(mid);
  assert.equal(chips(), 0); assert.deepEqual(t.saved.at(-1).avoid, []);
  assert.deepEqual(t.onResult.at(-1).path, first);
});

test('the canvas is told which systems to bar: the avoid list, and Zarzakh while its switch is off', () => {
  const t = setup(null, []);
  const z = indexOf(u, ZARZAKH_ID), a = [...Array(u.count).keys()].find(i => i !== z && i !== S && i !== A)!;
  const last = () => [...t.barred.at(-1)!].sort((p, q) => p - q), want = (...l: number[]) => l.filter(i => i >= 0).sort((p, q) => p - q);
  assert.deepEqual(last(), want(z), 'switch off: Zarzakh');
  t.view.toggleAvoid(u.ids[a]); assert.deepEqual(last(), want(a, z));
  t.hook('route-zarzakh')!.fire('click'); assert.deepEqual(last(), want(a), 'switch on: the list only');
  t.hook('route-avoid')!.all().find(e => e.attrs.get('data-t') === 'route-avoid-chip')!.all().find(e => e.tag === 'button')!.fire('click');
  assert.deepEqual(last(), [], 'the chip removes it');
});

test('From and To on the avoid list keep the shown route, and both stay barred', () => {
  const t = setup(null, []); t.go();
  const before = t.results.at(-1).path;
  t.view.toggleAvoid(u.ids[S]); t.view.toggleAvoid(u.ids[A]);
  assert.deepEqual(t.results.at(-1)?.path, before);
  assert.equal(t.none.hidden, true);
  assert.ok(t.barred.at(-1)!.includes(S) && t.barred.at(-1)!.includes(A));
});
test('adding past the avoid-list cap says so in the avoid area, from the menu and from the panel', () => {
  const full = Array.from({ length: 256 }, (_, i) => u.ids[i + 1000]);
  const t = setup(null, full);
  const text = 'The avoid list is full: 256 systems.';
  const said = () => t.hook('route-avoid')!.all().some(e => e.textContent === text);
  assert.equal(said(), false);
  assert.equal(t.view.toggleAvoid(u.ids[S]), text); assert.equal(said(), true);
  assert.equal(t.view.toggleAvoid(full[0]), null); assert.equal(said(), false);
  t.view.toggleAvoid(u.ids[S]);   // full again
  const input = t.hook('route-avoid-add')! as any; input.value = u.names[2000]; input.fire('keydown', { key: 'Enter', preventDefault() {} });
  assert.equal(said(), true);
});
