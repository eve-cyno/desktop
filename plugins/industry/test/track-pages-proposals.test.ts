// The Jobs page listens to the session's proposals (each run proposes again while a listener is there), so opening any page,
// opening Jobs again, going Back or leaving for Projects drops that listener; none is left behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { createTrackPages } from '../src/ui/track-pages.js';
import type { TrackPagesDeps } from '../src/ui/track-pages.js';

(globalThis as unknown as { document: unknown }).document = doc;
const PID = '01900000-0000-7000-8000-00000000000a';
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function rig(o: { store?: object; deps?: object; session?: object } = {}) {
  const listeners = new Set<unknown>();
  const aiListeners = new Set<unknown>();
  const session = {
    onRun: () => () => undefined,
    onProposals: (fn: unknown) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    onAiProposals: (fn: unknown) => { aiListeners.add(fn); return () => { aiListeners.delete(fn); }; },
    aiProposals: () => ({ rev: 1, list: () => [], requestedBy: () => undefined, askedWhileOff: () => false, drop: () => false }),
    acceptFlip: async () => ({ ok: false }),
    recompute: () => undefined, typeName: () => 'x', placeName: () => 'p', reserved: () => [],
    replan: () => undefined, replanReason: () => undefined, proposals: async () => null, accept: async () => ({ ok: false }),
    ...o.session,
    runner: { noticeSeen: () => undefined, latest: () => undefined, asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [], stockAsOf: null, jobsAsOf: null }), context: () => undefined },
  };
  const store = { getSettings: () => ({ assist: true }), setSettings: async () => undefined, getProjectIndex: () => [], getRev: () => undefined, appendFact: async () => undefined, ...o.store };
  const pages = createTrackPages({ session, store, assets: createAssetsSource({ call: new FakeAssets().call }), nowMs: () => 1, characters: [], showPriority: () => undefined, ...o.deps } as unknown as TrackPagesDeps);
  const root = doc.createElement('div') as unknown as HTMLElement;
  return { pages, root, listeners, aiListeners };
}

test('IND-M8 review B: opening Jobs again, another page, Back or Projects leaves no proposals listener behind', async () => {
  const r = rig();
  r.pages.openJobs(r.root, PID, () => undefined); await flush();
  assert.equal(r.listeners.size, 1);
  r.pages.openJobs(r.root, PID, () => undefined); await flush();
  assert.equal(r.listeners.size, 1, 'the second Jobs replaced the first one');
  r.pages.openTree(r.root, PID, () => undefined); await flush();
  assert.equal(r.listeners.size, 0, 'another page drops it');
  assert.equal(r.aiListeners.size, 0, 'and the AI flips listener too');
  let back = 0;
  r.pages.openJobs(r.root, PID, () => { back++; }); await flush();
  assert.equal(r.listeners.size, 1);
  const b = (r.root as unknown as { querySelectorAll(s: string): { fire(t: string, e: object): void }[] }).querySelectorAll('[data-t="back"]');
  assert.ok(b.length > 0, 'a back control');
  b[0]!.fire('click', {});
  assert.equal(back, 1);
  assert.equal(r.listeners.size, 0, 'Back drops it');
});

function pricesRig(input: Record<string, unknown> | undefined) {
  const engine = { search: async () => [], recipe: async (p: { typeId: number }) => ({ typeId: p.typeId, name: 'Hurricane', materials: [] }) };
  const cache = { request: async () => undefined, cell: () => undefined, on: () => () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  return rig({
    store: { getProjectIndex: () => (input === undefined ? [] : [{ id: PID, name: 'Storm fleet', headRev: 1 }]), getRev: () => (input === undefined ? undefined : { input }), getMarket: () => null, listFacilities: () => [] },
    deps: { engine, cache, timer: { set: () => 1, clear: () => undefined } },
  });
}
const count = (root: HTMLElement, t: string): number => (root as unknown as { querySelectorAll(s: string): unknown[] }).querySelectorAll(`[data-t="${t}"]`).length;
const text = (root: HTMLElement, t: string): string => (root as unknown as { querySelectorAll(s: string): { textContent: string }[] }).querySelectorAll(`[data-t="${t}"]`).map((e) => e.textContent).join('|');
type Node = { className?: string; textContent: string; kids?: Node[] };
const subs = (n: Node): string[] => [...((n.className ?? '').split(/\s+/).includes('in-sub') ? [n.textContent] : []), ...(n.kids ?? []).flatMap(subs)];
const sub = (root: HTMLElement): string => subs(root as unknown as Node)[0] ?? '';

test('UX-I-08: the project Prices bar names the project and the page opens on its product', async () => {
  const r = pricesRig({ targets: [{ typeId: 24692, quantity: 3, goal: 'build' }] });
  r.pages.openPrices(r.root, PID, () => undefined);
  for (let i = 0; i < 20; i++) await flush();
  assert.equal(sub(r.root), 'Prices \u00b7 Storm fleet');
  assert.equal(text(r.root, 'product-name'), 'x', 'the session names the product');
});

test('UX-I-08: a project with no head revision keeps the plain Prices sub and the idle search', async () => {
  const r = pricesRig(undefined);
  r.pages.openPrices(r.root, PID, () => undefined);
  for (let i = 0; i < 20; i++) await flush();
  assert.equal(sub(r.root), 'Prices');
  assert.equal(text(r.root, 'product-name'), '');
});

test('UXF2 NR: a project whose first target has no recipe (bought, not built) opens the Prices tab on its product, no error state', async () => {
  const input = { targets: [{ typeId: 34, quantity: 5, goal: 'buy' }] };
  const engine = { search: async () => [], recipe: async (p: { typeId: number }) => ({ typeId: p.typeId, name: 'Tritanium', activities: [] }) };
  const cache = { request: async () => undefined, cell: () => undefined, on: () => () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  const r = rig({
    store: { getProjectIndex: () => [{ id: PID, name: 'Mineral run', headRev: 1 }], getRev: () => ({ input }), getMarket: () => null, listFacilities: () => [] },
    deps: { engine, cache, timer: { set: () => 1, clear: () => undefined } },
  });
  r.pages.openPrices(r.root, PID, () => undefined);
  for (let i = 0; i < 20; i++) await flush();
  assert.equal(count(r.root, 'msg-loading'), 0, 'not stuck loading: no loading message is on the page');
  assert.equal(count(r.root, 'product-name'), 1, 'the product header is drawn');
  assert.equal(sub(r.root), 'Prices \u00b7 Mineral run');
  assert.equal(text(r.root, 'product-name'), 'x', 'the session names the product');
  assert.equal(text(r.root, 'msg-error'), '', 'no error state');
});

// The page hands the project's v2 basis to the picker whole, so a re-price from Track keeps Home, haul and the default markers.
test('T10: a Track Prices re-price keeps a v2 basis', async () => {
  const held = { v: 2, side: 'sell', hub: 'jita', home: { v: 1, kind: 'hub', hub: 'amarr' }, haul: { rateH: 100_000, feeE4: 100, maxM3E4: 3_000_000, minRewardH: 5_000 }, from: { side: true, home: false, haul: false } };
  const sent: unknown[] = [];
  const engine = { search: async () => [], recipe: async (p: { typeId: number }) => ({ typeId: p.typeId, name: 'Hurricane', materials: [] }) };
  const cache = { request: async () => undefined, cell: () => undefined, on: () => () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  const r = rig({
    store: { getProjectIndex: () => [{ id: PID, name: 'Storm fleet', headRev: 1, summary: { costTotal: '130000' } }], getRev: () => ({ input: { targets: [{ typeId: 24692, quantity: 3, goal: 'build' }], priceBasis: held } }), getMarket: () => null, listFacilities: () => [] },
    deps: { engine, cache, timer: { set: () => 1, clear: () => undefined } },
    session: { reprice: async (_id: string, b: unknown) => { sent.push(b); return { ok: true }; } },
  });
  r.pages.openPrices(r.root, PID, () => undefined);
  for (let i = 0; i < 20; i++) await flush();
  const q = (t: string) => (r.root as unknown as { querySelectorAll(s: string): { value: string; fire(t: string, e: object): void; kids: { getAttribute(n: string): string | null }[] }[] }).querySelectorAll(`[data-t="${t}"]`);
  const tg = q('price-basis')[0]! as unknown as { kids: { textContent: string; getAttribute(n: string): string | null; fire(t: string, e?: object): void }[] };
  assert.deepEqual(tg.kids.map((o) => `${o.textContent}:${o.getAttribute('aria-pressed')}`), ['Jita sell:true', 'Jita buy:false'], 'the v2 project reached the page as v2');
  tg.kids[1]!.fire('click', {});
  for (let i = 0; i < 5; i++) await flush();
  assert.deepEqual(sent, [{ ...held, side: 'buy', from: { ...held.from, side: false } }], 'a v2 side change re-prices at once and the side is no longer from the defaults');
});

// The project Prices page reads the head's assumptions once per head revision, not at every draw.
test('T15c2: the Prices page reads assume() once per head revision', async () => {
  let headRev = 1, reads = 0;
  const input = { targets: [{ typeId: 24692, quantity: 3, goal: 'build' }] };
  const engine = { search: async () => [], recipe: async (p: { typeId: number }) => ({ typeId: p.typeId, name: 'Hurricane', materials: [] }) };
  const cache = { request: async () => undefined, cell: () => undefined, on: () => () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  const seam = { preview: async () => null, plan: async () => ({ ok: false, state: 'failed', message: 'no' }), save: async () => ({ ok: false }), undo: async () => ({ ok: false }) };
  const r = rig({
    store: { getProjectIndex: () => [{ id: PID, name: 'Storm fleet', headRev }], getRev: () => { reads++; return { input, assume: { longestJobS: 604_800, fromSlots: true } }; }, getMarket: () => null, listFacilities: () => [] },
    deps: { engine, cache, timer: { set: () => 1, clear: () => undefined } },
    session: { replan: () => seam },
  });
  r.pages.openPrices(r.root, PID, () => undefined);
  for (let i = 0; i < 20; i++) await flush();
  const custom = (): { fire(t: string, e: object): void } => (r.root as unknown as { querySelectorAll(s: string): { getAttribute(n: string): string | null; fire(t: string, e: object): void }[] }).querySelectorAll('[data-t="longest-opt"]').find((b) => b.getAttribute('data-id') === '5')!;
  const n0 = reads;
  custom().fire('click', {}); custom().fire('click', {});
  assert.equal(reads, n0, 'redraws on the same head read nothing again');
  headRev = 2;
  custom().fire('click', {});
  assert.equal(reads, n0 + 1, 'a moved head is read once');
  custom().fire('click', {});
  assert.equal(reads, n0 + 1);
});

// Every re-plan member of the project Prices page reaches it through createTrackPages, checked on what the page draws or calls.
test('T15c2: assume, summary, replan, typeName, pilots, defaultSlots, inventionDefault and rev reach the project Prices page', async () => {
  let headRev = 1, previews = 0, invReads = 0;
  const plans: { slotLimits?: unknown; invention?: unknown }[] = [];
  const input = { targets: [{ typeId: 24692, quantity: 3, goal: 'build' }], invention: { science1: 2, science2: 2, encryption: 1 } };
  const assume = { longestJobS: 604_800, fromSlots: false, slotLimits: { '90000009': { manufacturing: 4 } } };
  const engine = { search: async () => [], recipe: async (p: { typeId: number }) => ({ typeId: p.typeId, name: 'Hurricane', materials: [] }) };
  const cache = { request: async () => undefined, cell: () => undefined, on: () => () => undefined, requestMarket: async () => undefined, marketCell: () => undefined };
  let capJobs: { node: string; typeId: number }[] = [{ node: '35:1', typeId: 35 }];
  const seam = {
    preview: async () => { previews++; return null; },
    plan: async (p: { assume: { slotLimits?: unknown; invention?: unknown } }) => {
      plans.push(p.assume);
      return { ok: true, drift: [], draft: { id: PID, rev: { rev: headRev + 1, baseRev: headRev }, summary: { jobsTotal: 265 }, records: [], ignoredFacts: [], factCount: 0, started: 0, newKeys: [], capJobs, assume: p.assume } };
    },
    save: async () => ({ ok: true, rev: { rev: headRev } }),
    undo: async () => ({ ok: false, state: 'failed', message: 'no' }),
  };
  const r = rig({
    store: {
      getProjectIndex: () => [{ id: PID, name: 'Storm fleet', headRev, summary: { jobsTotal: 253 } }], getRev: () => ({ input, assume }), getMarket: () => null, listFacilities: () => [],
      getSettings: () => ({ assist: true, defaults: { slotLimits: { '90000001': { science: 3 } } } }),
    },
    deps: { engine, cache, timer: { set: () => 1, clear: () => undefined }, characters: [{ id: 90000001, name: 'Pilot A' }] },
    session: { replan: () => seam, typeName: (t: number) => (t === 35 ? 'Pilot B Widget' : 'Home Widget'), inventionDefault: async () => { invReads++; return { science1: 1, science2: 2, encryption: 3 }; } },
  });
  r.pages.openPrices(r.root, PID, () => undefined);
  for (let i = 0; i < 20; i++) await flush();
  type Q = { textContent: string; getAttribute(n: string): string | null; fire(t: string, e: object): void; value: string };
  const q = (t: string): Q[] => (r.root as unknown as { querySelectorAll(s: string): Q[] }).querySelectorAll(`[data-t="${t}"]`);
  const row = (id: string): { querySelectorAll(s: string): Q[] } => (r.root as unknown as { querySelectorAll(s: string): (Q & { querySelectorAll(s: string): Q[] })[] }).querySelectorAll('[data-t="assume-row"]').find((x) => x.getAttribute('data-id') === id)!;
  assert.equal(q('longest-opt').find((b) => b.getAttribute('aria-pressed') === 'true')?.getAttribute('data-id'), '2', 'assume: the head\'s 7 days is pressed');
  assert.deepEqual(q('assume-slots-pilot').map((p) => p.textContent), ['Pilot A No limit', 'Character 90000009 4 \u00b7 No limit \u00b7 No limit'], 'pilots: the roster, then the limits\' other pilot');
  assert.equal(previews, 1);
  q('longest-opt').find((b) => b.getAttribute('data-id') === '5')!.fire('click', {});
  assert.equal(previews, 1, 'the same head asks no preview again');
  headRev = 2;
  q('longest-opt').find((b) => b.getAttribute('data-id') === '5')!.fire('click', {});
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(previews, 2, 'rev: a moved head asks the preview again');
  q('longest-opt').find((b) => b.getAttribute('data-id') === '3')!.fire('click', {});
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(plans.length, 1, 'replan: the change was planned through the session\'s seam');
  assert.match(q('assume-capjobs')[0]?.textContent ?? '', /Pilot B Widget/, 'typeName: the refusal names the type through the session');
  capJobs = [];
  const reset = row('slots').querySelectorAll('[data-t="assume-reset"]')[0]!;
  reset.fire('click', {});
  for (let i = 0; i < 5; i++) await flush();
  assert.deepEqual(plans[1]!.slotLimits, { '90000001': { science: 3 } }, 'defaultSlots: Reset sends the settings\' limits');
  assert.match(q('basis-change')[0]?.textContent ?? '', /jobs 253 \u2192 265/, 'summary: the change line reads the head\'s jobs before');
  row('invention').querySelectorAll('[data-t="inv-edit"]')[0]!.fire('click', {});
  assert.equal(q('inv-level').map((c) => c.value).join('/'), '2/2/1', 'the head input\'s levels are shown');
  assert.equal(invReads, 0);
  q('inv-edit')[0]!.fire('click', {});
  const inv = assume as { invention?: unknown };
  inv.invention = { science1: 5, science2: 5, encryption: 5, fromSkills: false };
  headRev = 3;
  q('longest-opt').find((b) => b.getAttribute('data-id') === '5')!.fire('click', {});
  row('invention').querySelectorAll('[data-t="assume-reset"]')[0]!.fire('click', {});
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(invReads, 1, 'inventionDefault: Reset reads the session\'s levels');
  assert.deepEqual(plans.at(-1)!.invention, { science1: 1, science2: 2, encryption: 3, fromSkills: true });
});
