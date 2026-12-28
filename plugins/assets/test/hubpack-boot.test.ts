// The lazy rule of the hub table through the page `boot` builds: the real `wanted()` predicate and the two `evaluate()` triggers (a basis change, the outbid
// switch). A counting hub table port stands in for the host; the choices are made through the Basis menu and the Orders switch. Privacy property: with the ESI
// basis and the marks off the host is never asked for the hub table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import type { HubTablePort } from '../src/ports.js';
import { fakeHost } from './fakes/host.js';
import { makeDom, byClass, type FakeNode, type FakeDocument } from './fakes/dom.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T0, pressStart } from './helpers/rig.js';
import { CHAR_A, CHAR_B, seedWorth, worthFixture } from './fixtures/worth.js';
import { fixtureHubTable } from './fakes/hub-port.js';
import { basisQuery } from '../src/store/hub-basis.js';

const MIN = 60_000;
async function rig(gated = false) {
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  await openStore(h.db);
  await pressStart(h);
  seedWorth(h.db, worthFixture());
  const calls = { get: 0, retryAt: 0 };
  let open!: () => void;
  const gate = { wait: gated ? new Promise<void>((go) => { open = go; }) : null, open: () => open?.() };
  const hubPort: HubTablePort = {
    async get() { calls.get++; await gate.wait; return { ok: true, version: (fixtureHubTable() as { builtAt: string }).builtAt, body: fixtureHubTable() }; },
    async retryAt() { calls.retryAt++; return null; },
  };
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new FakeWorker(); workers.push(w); return w; } }, hubPort });
  const prices = (): number => workers.reduce((n, w) => n + w.posted.filter((t) => t === 'prices').length, 0);
  const r = { h, dom, app, calls, prices, gate, doc: dom.doc as FakeDocument, root: dom.root };
  await settle(r, 5_000);
  return r;
}
type Rig = Awaited<ReturnType<typeof rig>>;
const settle = async (r: Pick<Rig, 'h'>, ms: number): Promise<void> => { for (let t = 0; t < ms; t += 1000) await r.h.clock.advance(1000); };
function press(doc: FakeDocument, target: FakeNode, key: string, mods: { ctrlKey?: boolean }): void {
  let stopped = false;
  const ev = { type: 'keydown', key, target, defaultPrevented: false, ...mods, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
  for (let n: FakeNode | null = target; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of doc.listeners.get('keydown') ?? []) f(ev as never);
}
/** Picks `name` in the Basis menu of the first price control (the Items toolbar). */
async function chooseBasis(r: Pick<Rig, 'h' | 'doc' | 'root'>, name: string): Promise<void> {
  const tab = byClass(r.root, 'as-tab')[0]!;
  tab.focus();
  press(r.doc, tab, '1', { ctrlKey: true });
  await settle(r, 2_000);
  const btn = byClass(r.root, 'as-btn').find((b) => b.getAttribute('aria-haspopup') === 'menu' && /^(ESI average|Hub best sell|Hub best buy)/.test(b.textContent))!;
  btn.click();
  byClass(r.root, 'as-mi').find((m) => m.textContent.startsWith(name))!.click();
  await settle(r, 3_000);
}
async function ordersSwitch(r: Pick<Rig, 'h' | 'doc' | 'root'>, label: 'On' | 'Off'): Promise<void> {
  const tab = byClass(r.root, 'as-tab')[0]!;
  tab.focus();
  press(r.doc, tab, '5', { ctrlKey: true });
  await settle(r, 3_000);
  const radio = byClass(r.root, 'as-seg').find((s) => s.getAttribute('aria-label') === 'Outbid marks')!;
  (radio.childNodes as FakeNode[]).find((b) => b.textContent === label)!.click();
  await settle(r, 3_000);
}

test('boot lazy rule: ESI basis and marks off ask the host for no table, for an hour', async () => {
  const r = await rig();
  await settle(r, 60 * MIN);
  assert.equal(r.calls.get, 0);
  r.app.stop();
});

test('boot lazy rule: choosing a hub basis asks once; going back to the ESI basis stops the schedule and the calls', async () => {
  const r = await rig();
  await chooseBasis(r, 'Hub best sell');
  assert.equal(r.calls.get, 1, 'the basis change is a trigger');
  await chooseBasis(r, 'ESI average');
  const n = r.calls.get;
  await settle(r, 120 * MIN);
  assert.equal(r.calls.get, n, 'no timer and no call after the rule ended');
  r.app.stop();
});

test('boot lazy rule: the outbid switch on asks once; off stops the schedule and the calls', async () => {
  const r = await rig();
  await ordersSwitch(r, 'On');
  assert.equal(r.calls.get, 1, 'the outbid switch is a trigger');
  await ordersSwitch(r, 'Off');
  const n = r.calls.get;
  await settle(r, 120 * MIN);
  assert.equal(r.calls.get, n);
  r.app.stop();
});

test('boot lazy rule: marks on keep the schedule while the basis returns to ESI', async () => {
  const r = await rig();
  await ordersSwitch(r, 'On');
  await chooseBasis(r, 'Hub best sell');
  await chooseBasis(r, 'ESI average');
  const n = r.calls.get;
  await settle(r, 40 * MIN);
  assert.ok(r.calls.get > n, 'marks are still on: the predicate holds on the outbid half');
  r.app.stop();
});

test('boot: a pull that finds the version held reads no packVersion beyond the one load, and the Worker prices nothing again', async () => {
  const r = await rig();
  await chooseBasis(r, 'Hub best sell');
  assert.equal(r.calls.get, 1);
  await settle(r, 60_000); // the new table's own re-price (and the prices job it makes due) settles first
  let basisReads = 0;
  const query = r.h.db.query.bind(r.h.db);
  r.h.db.query = ((p: { sql: string }) => { if (p.sql === basisQuery.sql) basisReads++; return query(p as never); }) as typeof r.h.db.query;
  const g0 = r.calls.get, v0 = r.calls.retryAt, p0 = r.prices();
  await settle(r, 50 * MIN);
  const pulls = r.calls.get - g0;
  assert.ok(pulls >= 2, `${pulls} more pulls`);
  assert.equal(r.calls.retryAt - v0, pulls, 'one packVersion read per pull (the reload after it); the start of the pull reads none');
  assert.equal(r.prices(), p0, 'the same version: no Worker re-price');
  assert.ok(basisReads <= 3 * pulls, `a held table needs no redraw at the start of a pull: the tick's rule check, the reload and the evaluate() it causes only (${basisReads} basis reads, ${pulls} pulls)`);
  r.app.stop();
});

test('boot: while the first pull of a hub with no table runs the line says loading (the busy hook redraws it)', async () => {
  const r = await rig(true);
  await chooseBasis(r, 'Hub best sell');
  assert.match(r.root.textContent, /loading Jita best sell/);
  r.gate.open();
  await settle(r, 3_000);
  assert.doesNotMatch(r.root.textContent, /loading Jita best sell/);
  r.app.stop();
});

// two valid builds five minutes apart: the loader refuses a body whose `builtAt` is not a time
const V1 = '2026-11-13T22:45:00Z', V2 = '2026-11-13T22:50:00Z';
const tableAt = (builtAt: string): object => ({ ...(fixtureHubTable() as object), builtAt, nextBuildAt: new Date(Date.parse(builtAt) + 15 * MIN).toISOString().replace('.000Z', 'Z') });

// Refresh re-priced twice (the runner's `onChanged(true)` and the controller's own `onChanged()`). The runner alone prices, and only for a new table.
async function refreshRig() {
  let version = V1;
  const calls = { refresh: 0 };
  const hubPort: HubTablePort = {
    async get() { return { ok: true, version, body: tableAt(version) }; },
    async retryAt() { return null; },
    async refresh() { calls.refresh++; return { ok: true }; },
  };
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  await openStore(h.db);
  await pressStart(h);
  seedWorth(h.db, worthFixture());
  const dom = makeDom();
  const workers: FakeWorker[] = [];
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => { const w = new FakeWorker(); workers.push(w); return w; } }, hubPort });
  const prices = (): number => workers.reduce((n, w) => n + w.posted.filter((t) => t === 'prices').length, 0);
  const r = { h, dom, app, prices, calls, doc: dom.doc as FakeDocument, root: dom.root, next(v: string) { version = v; } };
  await settle(r, 5_000);
  await chooseBasis(r, 'Hub best sell');
  await settle(r, 60_000); // the first table's own re-price settles
  return r;
}
const pressRefresh = async (r: Awaited<ReturnType<typeof refreshRig>>): Promise<void> => {
  byClass(r.root, 'as-btn').find((b) => b.textContent === 'Refresh')!.click();
  await settle(r, 3_000);
};

test('A-1a boot: a Refresh that brings a new table sends the Worker `prices` once', async () => {
  const r = await refreshRig();
  r.next(V2);
  const p0 = r.prices();
  await pressRefresh(r);
  assert.equal(r.calls.refresh, 1, 'the Refresh reached the host');
  assert.equal(r.prices() - p0, 1);
  r.app.stop();
});

test('A-1a boot: a Refresh that pulls the version already held sends the Worker no `prices`', async () => {
  const r = await refreshRig();
  const p0 = r.prices();
  await pressRefresh(r);
  assert.equal(r.calls.refresh, 1);
  assert.equal(r.prices() - p0, 0);
  r.app.stop();
});

// A new hub table makes the Orders tab read again (list-page `afterData` -> `dataChanged` -> `business.dataChanged`). While the list page is not mounted (no holder has a
// finished assets sync) `showTab` returns before `tabShown`, so Orders cannot be shown then: that case needs no second path (the row closes as fixed).
async function ordersRig(mounted: boolean) {
  let version = V1;
  const hubPort: HubTablePort = {
    async get() { onGet(); return { ok: true, version, body: tableAt(version) }; },
    async retryAt() { return null; },
  };
  let onGet = (): void => {};
  const h = fakeHost({ start: T0, characters: [{ id: CHAR_A, name: 'Aster' }, { id: CHAR_B, name: 'Corva' }], timeZone: 'UTC' });
  await openStore(h.db);
  await pressStart(h);
  seedWorth(h.db, worthFixture());
  if (!mounted) h.db.raw.prepare("DELETE FROM sync_state WHERE kind = 'assets'").run(); // no holder: the list page never mounts
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() }, hubPort });
  const r = { h, doc: dom.doc as FakeDocument, root: dom.root };
  await settle(r, 5_000);
  byClass(r.root, 'as-tab').find((t) => t.textContent === 'Orders')!.click();
  await settle(r, 3_000);
  return { ...r, app, serve(v: string, f: () => void) { version = v; onGet = f; } };
}
const marks = (root: FakeNode): FakeNode | undefined => byClass(root, 'as-seg').find((s) => s.getAttribute('aria-label') === 'Outbid marks');

/** Marks on with Orders shown, then steps the clock to the next scheduled pull (`serve` is what the host answers then) and counts the Orders reads from that pull to 3 s after it. */
async function ordersReadsAfterPull(serve: string): Promise<number> {
  const r = await ordersRig(true);
  (marks(r.root)!.childNodes as FakeNode[]).find((b) => b.textContent === 'On')!.click(); // the marks start the hub schedule and the first table
  await settle(r, 60_000);
  let reads = 0, gets = 0;
  const query = r.h.db.query.bind(r.h.db);
  r.h.db.query = ((p: { sql: string }) => { if (/FROM market_order/.test(p.sql)) reads++; return query(p as never); }) as typeof r.h.db.query;
  r.serve(serve, () => { gets++; reads = 0; }); // the count starts at the pull; the Orders tab's own 60 s redraw is far outside the 3 s window
  for (let t = 0; t < 60 * MIN && gets === 0; t += 1000) await r.h.clock.advance(1000);
  assert.equal(gets, 1, 'the scheduled pull ran');
  await settle(r, 3_000);
  r.app.stop();
  return reads;
}

test('A-13 boot: with Orders shown, a new hub table makes the Orders tab read again at once (a held table does not)', async () => {
  assert.equal(await ordersReadsAfterPull(V1), 0, 'control: the held version reads nothing in the window');
  assert.ok(await ordersReadsAfterPull(V2) > 0, 'the new table: the Orders tab reads again');
});

test('A-13 boot: while the list page is unmounted the Orders tab cannot be shown (so no re-read path is needed)', async () => {
  const r = await ordersRig(false);
  assert.equal(marks(r.root), undefined, 'no Orders content');
  r.app.stop();
});
