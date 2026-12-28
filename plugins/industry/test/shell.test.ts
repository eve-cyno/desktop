// The shell page on the fake DOM: nav, storage line, reset notice, the loading, error and empty states, and the two live panels.
// Asserts compare strings and attribute values only: never a DOM node with deepEqual (cyclic nodes, the 2026-10-30 OOM).
import { setIconPort } from '../src/ui/item.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeClock } from './fakes/esi.js';
import { AS_OF, FakeData, hubTable } from './fakes/data.js';
import { FakeBroker } from './fakes/esi.js';
import { OrdersBook } from './fakes/data.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache } from '../src/prices/cache.js';
import { mountShell } from '../src/ui/shell.js';
import { StoreError } from '../src/store/store.js';
import type { ShellDeps, ShellStore } from '../src/ui/shell.js';
import type { FacilityProfile } from '../src/facilities/model.js';
import type { ProjectEntry } from '../src/store/schema.js';
import type { WizardDeps } from '../src/ui/wizard-steps.js';
import { shellHook } from './fakes/perfhook.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function stubStore(o: { bytes?: number; profiles?: FacilityProfile[]; projects?: ProjectEntry[]; settings?: { assist?: boolean } } = {}) {
  const resets: Array<(i: { at: string; keys: string[]; reason: string }) => void> = [];
  const state = { bytes: o.bytes ?? 3_200_000 };
  const store: ShellStore = {
    listFacilities: () => o.profiles ?? [],
    putFacility: async () => undefined,
    deleteFacility: async () => true,
    usage: () => ({ bytes: state.bytes, basis: 20_000_000, level: state.bytes >= 19_000_000 ? 'full' : state.bytes >= 16_000_000 ? 'warn' : 'ok' }),
    onReset: (h: (i: { at: string; keys: string[]; reason: string }) => void) => { resets.push(h); },
    getProjectIndex: () => o.projects ?? [],
    getFacts: () => [],
    getDraft: () => undefined,
    putDraft: async () => undefined,
    clearDraft: async () => undefined,
    createProject: async () => { throw new Error('not used'); },
    ...(o.settings !== undefined ? { getSettings: () => ({ ...o.settings }), setSettings: async (n: { assist?: boolean }) => { Object.assign(o.settings!, n); } } : {}),
  } as unknown as ShellStore;
  return { store, state, fireReset: () => resets.forEach((h) => h({ at: '2026-12-04T10:00:00Z', keys: ['fac:x'], reason: 'corrupt' })) };
}

function engine() {
  return {
    async catalog() { return { structures: [], filters: [] }; },
    async facilityTerms() { return { rows: [] }; },
    async search() { return []; },
    async recipe() { return { typeId: 1, name: 'x', blueprint: 0, marketOnly: true, activities: [] }; },
  };
}

const ENTRY: ProjectEntry = { id: 'p-1', name: 'Rifter run', status: 'active', priority: 0, headRev: 1, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: AS_OF, qty: 1, jobsTotal: 3 } };

/** A stand-in for the wizard: it takes the page like the real one and hands its deps to the test. */
function fakeKit() {
  const seen: { deps?: WizardDeps; made?: unknown } = {};
  const kit = {
    mount: ((root: HTMLElement, deps: WizardDeps) => {
      seen.deps = deps;
      const w = doc.createElement('div'); w.setAttribute('data-t', 'stepper');
      (root as unknown as El).replaceChildren(w);
      return { ready: Promise.resolve(), dispose: () => {} };
    }) as never,
    create: ((deps: unknown) => { seen.made = deps; return async () => 'p-new'; }) as never,
  };
  return { seen, kit };
}

function rig(o: { open?: () => Promise<ShellStore>; profiles?: FacilityProfile[]; bytes?: number; projects?: ProjectEntry[]; settings?: { assist?: boolean }; kit?: ReturnType<typeof fakeKit>['kit']; openBuild?: (root: never, id: string, back: () => void) => void; extra?: Partial<ShellDeps> } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  const broker = new FakeBroker(clock, 0);
  const gw = new EsiGateway({ esi: new OrdersBook(clock, broker).port(), clock, timer: clock });
  const cache = new PriceCache({ gateway: gw, data: new FakeData(clock, hubTable({ 34: 4.35 })), clock, timer: clock, characterId: 1 });
  const s = stubStore({ ...(o.bytes !== undefined ? { bytes: o.bytes } : {}), ...(o.profiles ? { profiles: o.profiles } : {}), ...(o.projects ? { projects: o.projects } : {}), ...(o.settings ? { settings: o.settings } : {}) });
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const legal = doc.createElement('footer'); legal.setAttribute('data-t', 'fc-disclaimer'); root.append(legal);
  const view = mountShell(root as unknown as HTMLElement, {
    openStore: o.open ?? (async () => s.store), engine: engine(), gateway: gw, cache, characterId: 1, now: () => AS_OF, nowMs: clock.now, timer: clock,
    wizard: { client: engine() as never, assets: {} as never, prices: cache, clock, characters: [{ id: 1, name: 'Pilot' }] },
    ...(o.kit ? { wizardKit: o.kit } : {}),
    ...(o.openBuild ? { openBuild: o.openBuild as never } : {}),
    ...(o.extra ?? {}),
  });
  return { root, view, clock, ...s };
}

const PROFILE: FacilityProfile = { id: 'p1', label: 'Home', kind: 'structure', systemId: 30000142, security: 'high', rigTypeIds: [], source: {} };

test('loading: skeleton and "Opening local storage", no nav and no storage line; the footer is last', async () => {
  let release!: (s: ShellStore) => void;
  const r = rig({ open: () => new Promise<ShellStore>((res) => { release = res; }) });
  assert.equal(byT(r.root, 'msg-loading').length, 1);
  assert.equal(r.root.textContent.includes('Opening local storage'), true);
  assert.equal(byT(r.root, 'nav').length, 0);
  assert.equal(byT(r.root, 'storage-banner').length, 0);
  assert.equal(r.root.kids[r.root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
  release(stubStore().store);
  await r.view.ready;
  assert.equal(byT(r.root, 'msg-loading').length, 0);
});

test('budget-industry: mountShell draws the hook the perf demo waits for once, in the ready state only (absent while loading and on error)', async () => {
  const hook = shellHook();
  let release!: (s: ShellStore) => void;
  const a = rig({ open: () => new Promise<ShellStore>((res) => { release = res; }) });
  assert.equal(byT(a.root, hook).length, 0, 'loading');
  release(stubStore().store);
  await a.view.ready;
  assert.equal(byT(a.root, hook).length, 1, 'ready');
  const b = rig({ open: async () => { throw new Error('refused'); } });
  await b.view.ready;
  assert.equal(byT(b.root, hook).length, 0, 'error');
});

test('error: the host refused storage; Try again opens it again', async () => {
  let n = 0;
  const ok = stubStore().store;
  const r = rig({ open: async () => { if (n++ === 0) throw new Error('refused'); return ok; } });
  await r.view.ready;
  assert.equal(byT(r.root, 'msg-error').length, 1);
  assert.equal(r.root.textContent.includes('Local storage cannot be opened'), true);
  assert.equal(byT(r.root, 'nav').length, 0);
  assert.equal(byT(r.root, 'storage-banner').length, 0);
  one(r.root, 'retry').fire('click');
  await flush();
  assert.equal(byT(r.root, 'msg-error').length, 0);
  assert.equal(byT(r.root, 'nav').length, 1);
  assert.equal(r.root.kids[r.root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
});

const NEWER = 'This data was saved by a newer version of Industry. Update Industry to open it. Nothing was changed.';

test('a newer store shows the update message and Try again', async () => {
  let n = 0;
  const ok = stubStore().store;
  const r = rig({ open: async () => { if (n++ === 0) throw new StoreError('schema_newer', 'meta.schema 5 is newer than this build (4)'); return ok; } });
  await r.view.ready;
  const m = one(r.root, 'msg-error');
  assert.equal(m.textContent.includes(NEWER), true, m.textContent);
  assert.equal(m.textContent.includes('The host refused the storage request'), false);
  one(r.root, 'retry').fire('click');
  await flush();
  assert.equal(byT(r.root, 'msg-error').length, 0);
  assert.equal(byT(r.root, 'nav').length, 1);
  // Any other error keeps the board text.
  for (const e of [new Error('refused'), new StoreError('unavailable', 'host refused')]) {
    const p = rig({ open: async () => { throw e; } });
    await p.view.ready;
    const x = one(p.root, 'msg-error');
    assert.equal(x.textContent.includes('Local storage cannot be opened'), true);
    assert.equal(x.textContent.includes('The host refused the storage request'), true);
    assert.equal(x.textContent.includes(NEWER), false);
    one(p.root, 'retry');
  }
});

test('Try again after a newer store forgets it: a later plain error shows the host text', async () => {
  let n = 0;
  const r = rig({ open: async () => { if (n++ === 0) throw new StoreError('schema_newer', 'meta.schema 5 is newer than this build (4)'); throw new Error('refused'); } });
  await r.view.ready;
  assert.equal(one(r.root, 'msg-error').textContent.includes(NEWER), true);
  one(r.root, 'retry').fire('click');
  await flush();
  const m = one(r.root, 'msg-error');
  assert.equal(m.textContent.includes('The host refused the storage request'), true, m.textContent);
  assert.equal(m.textContent.includes(NEWER), false, 'the newer-version text is not kept from the first open');
});

test('empty first run: Projects is selected (last in the nav, as the board orders it), its empty state shows, Facilities and Prices are reachable, no soon tabs remain', async () => {
  const r = rig();
  await r.view.ready;
  assert.equal(one(r.root, 'panel').getAttribute('data-id'), 'projects');
  assert.equal(r.root.textContent.includes('No projects yet'), true);
  assert.equal(r.root.textContent.includes('Nothing saved yet'), false);
  const nav = one(r.root, 'nav');
  assert.equal(nav.getAttribute('role'), 'tablist');
  assert.equal(one(nav, 'nav-projects').getAttribute('aria-selected'), 'true');
  assert.equal(one(nav, 'nav-facilities').getAttribute('aria-selected'), 'false');
  assert.equal(one(nav, 'nav-prices').getAttribute('aria-selected'), 'false');
  assert.deepEqual(nav.kids.slice(0, 3).map((x) => x.getAttribute('data-t')), ['nav-facilities', 'nav-prices', 'nav-projects'], 'the board order; Projects is the one selected on open');
  assert.equal(byT(nav, 'nav-soon').length, 0, 'no disabled tabs: Materials and Jobs open per project');
  assert.equal(nav.kids.length, 3);
  const sub = one(r.root, 'bar').textContent;
  assert.equal(sub.includes('Industry'), true);
  assert.equal(sub.includes('dev.evecyno'), false, 'UX-I-06: the plugin id is not shown to the player');
  assert.equal(r.root.kids[r.root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
});

test('saved facilities do not move the first tab: Projects stays selected', async () => {
  const r = rig({ profiles: [PROFILE] });
  await r.view.ready;
  assert.equal(one(r.root, 'panel').getAttribute('data-id'), 'projects');
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true');
});

test('the nav switches the panel; a disabled tab does nothing; Facilities mounts embedded (one bar, one footer)', async () => {
  const r = rig({ profiles: [PROFILE] });
  await r.view.ready;
  one(r.root, 'nav-facilities').fire('click');
  assert.equal(one(r.root, 'panel').getAttribute('data-id'), 'facilities');
  await flush();
  assert.equal(byT(r.root, 'bar').length, 1, 'the embedded Facilities draws no bar of its own');
  assert.equal(byT(r.root, 'fc-disclaimer').length, 1, 'and no footer of its own');
  assert.equal(one(r.root, 'nav-facilities').getAttribute('aria-selected'), 'true');
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'false');
  one(r.root, 'nav-prices').fire('click');
  assert.equal(one(r.root, 'panel').getAttribute('data-id'), 'prices');
  assert.equal(one(r.root, 'nav-prices').getAttribute('aria-selected'), 'true');
  assert.equal(one(r.root, 'nav-facilities').getAttribute('aria-selected'), 'false');
  assert.equal(byT(r.root, 'price-search').length, 1);
  one(r.root, 'nav-facilities').fire('click');
  assert.equal(byT(r.root, 'price-search').length, 0);
  assert.equal(byT(r.root, 'refresh').length, 1, 'the refresh button stays in the embedded panel');
  one(r.root, 'nav-projects').fire('click');
  assert.equal(one(r.root, 'panel').getAttribute('data-id'), 'projects');
  assert.equal(r.root.kids[r.root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
});

test('New project sits in the bar tools on the Projects tab only', async () => {
  const r = rig({ projects: [ENTRY] });
  await r.view.ready;
  assert.equal(byT(one(r.root, 'bar'), 'new-project').length, 1);
  one(r.root, 'nav-prices').fire('click');
  assert.equal(byT(r.root, 'new-project').length, 0);
  one(r.root, 'nav-projects').fire('click');
  assert.equal(byT(one(r.root, 'bar'), 'new-project').length, 1);
});

test('Projects lists the stored projects as cards', async () => {
  const r = rig({ projects: [ENTRY] });
  await r.view.ready;
  assert.equal(byT(r.root, 'project-card').length, 0, 'a project with no linked job is Planned, the Active tab is empty');
  one(r.root, 'tab-planned').fire('click');
  assert.equal(one(r.root, 'card-title').textContent, 'Rifter run');
});

test('returning to the Projects tab re-reads the index', async () => {
  const projects: ProjectEntry[] = [];
  const r = rig({ projects });
  await r.view.ready;
  assert.equal(r.root.textContent.includes('No projects yet'), true);
  one(r.root, 'nav-prices').fire('click');
  projects.push(ENTRY);
  one(r.root, 'nav-projects').fire('click');
  assert.equal(r.root.textContent.includes('No projects yet'), false);
  assert.equal(one(r.root, 'tab-planned').textContent, 'Planned 1');
});

test('New project: the wizard takes the page with the shell\'s Store and storage rule; Cancel returns to Projects', async () => {
  const k = fakeKit();
  const r = rig({ projects: [ENTRY], kit: k.kit });
  await r.view.ready;
  one(r.root, 'new-project').fire('click');
  assert.equal(byT(r.root, 'stepper').length, 1);
  assert.equal(byT(r.root, 'nav').length, 0);
  assert.equal(k.seen.deps!.storeFull!(), false);
  assert.equal(k.seen.deps!.characters[0]!.name, 'Pilot');
  k.seen.deps!.onCancel!();
  assert.equal(byT(r.root, 'stepper').length, 0);
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true');
  assert.equal(r.root.kids[r.root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
});

test('a project card opens the Build view on the whole page; its Back returns to Projects', async () => {
  const seen: { id?: string; back?: () => void } = {};
  const r = rig({ projects: [ENTRY], openBuild: (_root, id, back) => { seen.id = id; seen.back = back; } });
  await r.view.ready;
  one(r.root, 'tab-planned').fire('click');
  one(r.root, 'card-title').fire('click');
  assert.equal(seen.id, ENTRY.id);
  seen.back!();
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true');
});

test('without an openBuild seam a card title does nothing', async () => {
  const r = rig({ projects: [ENTRY] });
  await r.view.ready;
  one(r.root, 'tab-planned').fire('click');
  one(r.root, 'card-title').fire('click');
  assert.equal(byT(r.root, 'project-card').length, 1);
});

// ---- The seams boot wires the Track session through ----------------------------------------------------------------

test('IND-M7 boot: projectsExtra reaches the Projects view (the Notifications button) and refreshProjects re-reads the index', async () => {
  const projects: ProjectEntry[] = [];
  const panel = doc.createElement('section'); panel.setAttribute('data-t', 'notify-settings');
  let asked = 0;
  const r = rig({ projects, extra: { projectsExtra: () => { asked++; return { notify: panel as unknown as HTMLElement }; } } });
  await r.view.ready;
  assert.equal(asked, 1, 'read once, when the Projects panel is built');
  one(r.root, 'notify-open');
  one(r.root, 'tab-planned').fire('click');
  assert.equal(byT(r.root, 'project-card').length, 0);
  projects.push(ENTRY);
  r.view.refreshProjects();
  // No tab click after the push: a click would re-read the index by itself, so the card proves refreshProjects did.
  assert.equal(byT(r.root, 'project-card').length, 1);
});

test('IND-M8 T2.5: projectsExtra hands the characters and the clock to Projects, so Today draws the Free slots row', async () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const live = { slots: new Map([[7, { manufacturing: 2, reactions: 0, science: 0 }]]), jobs: [] };
  const runner = { latest: () => ({ ok: true as const, result: { next: [{ kind: 'start', jobIds: ['1:1:0'], typeId: 1, quantity: null, from: null, to: null, reason: null }] } }), context: () => ({ live, ctx: {} }) };
  const r = rig({ projects: [ENTRY], extra: { projectsExtra: () => ({ runner, characters: [{ id: 7, name: 'Pilot A' }], nowMs: () => now }) as never } });
  Object.assign(r.store, { getFacts: () => [{ id: 'f1', at: AS_OF, kind: 'job_linked' }] });
  await r.view.ready;
  const row = byT(r.root, 'today-row').find((x) => x.getAttribute('data-g') === 'slots')!;
  assert.equal(row.kids[1]!.textContent, 'Pilot A: 2 manufacturing slots free.');
});

test('IND-M7 boot: openPage takes the whole page and its back returns to Projects; refreshProjects leaves a page alone', async () => {
  const r = rig({ projects: [ENTRY] });
  await r.view.ready;
  let back: (() => void) | null = null;
  r.view.openPage((root, b) => { back = b; const x = doc.createElement('div'); x.setAttribute('data-t', 'jobs-page'); (root as unknown as El).replaceChildren(x); });
  one(r.root, 'jobs-page');
  const read = r.store.getProjectIndex.bind(r.store);
  let reads = 0;
  Object.assign(r.store, { getProjectIndex: () => { reads++; return read(); } });
  r.view.refreshProjects();
  assert.equal(reads, 0, 'the hidden Projects panel is not drawn again under a page');
  r.fireReset();
  one(r.root, 'jobs-page');
  assert.equal(byT(r.root, 'nav').length, 0);
  back!();
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true');
});

test('IND-M7 boot: showPriority leaves a page for Projects and opens the priority editor on the project', async () => {
  const settings = { schema: 1, priority: [] as string[] };
  const r = rig({ projects: [ENTRY] });
  Object.assign(r.store, { getSettings: () => settings, setSettings: async () => undefined });
  await r.view.ready;
  r.view.openPage((root) => { (root as unknown as El).replaceChildren(doc.createElement('div')); });
  r.view.showPriority(ENTRY.id);
  one(r.root, 'priority-editor');
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true');
});

test('New project: a storage reset while the wizard is open does not redraw the shell over it', async () => {
  const k = fakeKit();
  const r = rig({ projects: [ENTRY], kit: k.kit });
  await r.view.ready;
  one(r.root, 'new-project').fire('click');
  r.fireReset();
  assert.equal(byT(r.root, 'stepper').length, 1);
  assert.equal(byT(r.root, 'nav').length, 0);
});

test('New project: the wizard sees a full store', async () => {
  const k = fakeKit();
  const r = rig({ projects: [ENTRY], kit: k.kit, bytes: 19_500_000 });
  await r.view.ready;
  one(r.root, 'new-project').fire('click');
  assert.equal(k.seen.deps!.storeFull!(), true);
});

test('New project: a created project returns to Projects on the Planned tab and the wizard gets the id', async () => {
  const k = fakeKit();
  const r = rig({ projects: [ENTRY], kit: k.kit });
  await r.view.ready;
  one(r.root, 'new-project').fire('click');
  const id = await k.seen.deps!.create!({ name: 'x', input: {}, picks: {}, profiles: [], live: {} } as never);
  assert.equal(id, 'p-new');
  assert.equal(byT(r.root, 'stepper').length, 0);
  assert.equal(one(r.root, 'nav-projects').getAttribute('aria-selected'), 'true');
  assert.equal(one(r.root, 'tab-planned').getAttribute('aria-selected'), 'true');
  assert.equal(one(r.root, 'card-title').textContent, 'Rifter run');
});

test('New project: a refused create rejects to the wizard and keeps the wizard on the page', async () => {
  const k = fakeKit();
  const kit = { ...k.kit, create: (() => async () => { throw new Error('refused'); }) as never };
  const r = rig({ projects: [ENTRY], kit });
  await r.view.ready;
  one(r.root, 'new-project').fire('click');
  await assert.rejects(k.seen.deps!.create!({} as never), /refused/);
  assert.equal(byT(r.root, 'stepper').length, 1);
});

test('the storage line: ok, warn from 80 %, full from 95 %, with the meter and the message', async () => {
  for (const [bytes, s, text, msg, role] of [
    [3_200_000, 'ok', 'Storage 3.2 MB of 20.0 MB (16%)', '', 'status'],
    [16_800_000, 'warn', 'Storage 16.8 MB of 20.0 MB (84%)', 'Storage is getting full. Existing projects keep working.', 'alert'],
    [19_400_000, 'full', 'Storage 19.4 MB of 20.0 MB (97%)', 'Storage is full. New projects are refused until space is freed; existing projects keep working.', 'alert'],
  ] as const) {
    const r = rig({ bytes });
    await r.view.ready;
    const b = one(r.root, 'storage-banner');
    assert.equal(b.getAttribute('data-s'), s);
    assert.equal(b.getAttribute('role'), role);
    assert.equal(one(b, 'storage-text').textContent, text);
    const meter = one(b, 'storage-meter').kids[0]!;
    assert.equal(meter.attrs.get('style'), `width:${Math.floor(bytes / 200_000)}%`);
    assert.equal(b.textContent.includes(msg), true);
    if (msg === '') assert.equal(b.textContent, text);
  }
});

test('a reset notice appears when the store reports one and goes on Dismiss', async () => {
  const r = rig();
  await r.view.ready;
  assert.equal(byT(r.root, 'reset-notice').length, 0);
  r.fireReset();
  const n = one(r.root, 'reset-notice');
  assert.equal(n.getAttribute('data-k'), 'warn');
  assert.equal(n.textContent.includes('One saved item was unreadable and was moved aside; it was reset to empty. The rest of your data is unchanged.'), true);
  one(r.root, 'reset-dismiss').fire('click');
  assert.equal(byT(r.root, 'reset-notice').length, 0);
});

test('New project: the wizard is handed the Settings hub, Jita when none is set', async () => {
  for (const [stored, want] of [['amarr', 'amarr'], [undefined, 'jita']] as const) {
    const k = fakeKit();
    const r = rig({ projects: [ENTRY], kit: k.kit });
    Object.assign(r.store, { getSettings: () => (stored !== undefined ? { hub: stored } : {}), setSettings: async () => undefined });
    await r.view.ready;
    one(r.root, 'new-project').fire('click');
    assert.equal((k.seen.deps as unknown as { hub?: string }).hub, want);
  }
});

test('T-U6 New project: the wizard is handed my market, the structure reader and the roster', async () => {
  const k = fakeKit();
  const structures = { on: () => () => undefined, request: async () => undefined, cell: () => undefined };
  const roster = { list: () => [], refresh: async () => undefined };
  const r = rig({ projects: [ENTRY], kit: k.kit, extra: { structures, roster } as never });
  Object.assign(r.store, { getMarket: () => null, setMarket: async () => undefined, clearMarket: async () => undefined });
  await r.view.ready;
  one(r.root, 'new-project').fire('click');
  const seen = k.seen.deps as unknown as { market?: unknown; structures?: unknown; roster?: unknown };
  assert.equal(seen.market === r.store, true);
  assert.equal(seen.structures === structures, true);
  assert.equal(seen.roster === roster, true);
});

test('T-U8 opening the wizard or a page leaves the Projects view, which stops its icon loader', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  let gone = 0;
  g['IntersectionObserver'] = class { observe(): void {} unobserve(): void {} disconnect(): void { gone++; } };
  setIconPort(async () => null);
  try {
    const store = (): Promise<ShellStore> => {
      const x = stubStore({ projects: [ENTRY] });
      return Promise.resolve({ ...x.store, getRev: () => ({ input: { targets: [{ typeId: 587, quantity: 1 }] } }) } as unknown as ShellStore);
    };
    const r = rig({ open: store, kit: fakeKit().kit, extra: { projectsExtra: () => ({ typeName: () => 'Rifter' }) } });
    await r.view.ready;
    r.root.querySelectorAll('[data-t="tab-planned"]')[0]!.fire('click');
    assert.equal(r.root.querySelectorAll('[data-t="item"]').length, 1);
    r.view.openPage(() => undefined);
    assert.equal(gone, 1);
    r.view.showPriority('p-1');
    r.root.querySelectorAll('[data-t="new-project"]')[0]!.fire('click');
    assert.equal(gone, 2);
  } finally { delete g['IntersectionObserver']; setIconPort(null); }
});

test('the Facilities and Prices tabs leave the Projects view: its icon loader stops, a Track run draws nothing there, the way back makes a new one', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  // The Prices panel has observers of its own, so each is followed by instance.
  const seen: Array<{ gone: boolean }> = [];
  g['IntersectionObserver'] = class { gone = false; constructor() { seen.push(this); } observe(): void {} unobserve(): void {} disconnect(): void { this.gone = true; } };
  setIconPort(async () => null);
  try {
    for (const other of ['nav-facilities', 'nav-prices']) {
      seen.length = 0;
      const store = (): Promise<ShellStore> => {
        const x = stubStore({ projects: [ENTRY] });
        return Promise.resolve({ ...x.store, getRev: () => ({ input: { targets: [{ typeId: 587, quantity: 1 }] } }) } as unknown as ShellStore);
      };
      const facilitiesKit = { mount: (() => ({ ready: Promise.resolve() })) as never };
      const r = rig({ open: store, extra: { projectsExtra: () => ({ typeName: () => 'Rifter' }), facilitiesKit } });
      await r.view.ready;
      one(r.root, 'tab-planned').fire('click');
      assert.deepEqual(seen.map((o) => o.gone), [false], other);
      const first = seen[0]!;
      one(r.root, other).fire('click');
      assert.equal(first.gone, true, `${other}: left`);
      const away = seen.length;
      r.view.refreshProjects();
      assert.equal(seen.length, away, `${other}: a run`);
      one(r.root, 'nav-projects').fire('click');
      assert.equal(seen.length, away + 1, `${other}: back`);
      assert.equal(byT(r.root, 'item').length, 1, other);
      one(r.root, 'nav-projects').fire('click');
      assert.equal(seen.length, away + 1, `${other}: the same tab again keeps the loader`);
      assert.equal(seen[away]!.gone, false, other);
    }
  } finally { delete g['IntersectionObserver']; setIconPort(null); }
});

test('leaving the wizard by openPage, showPriority or Cancel disposes it: its price and structure listeners go', async () => {
  for (const leave of ['openPage', 'showPriority', 'cancel'] as const) {
    const prices = new Set<() => void>();
    const structures = new Set<() => void>();
    let disposed = 0;
    const kit = fakeKit();
    const plain = kit.kit.mount as (root: HTMLElement, deps: WizardDeps) => { ready: Promise<void> };
    let cancel = (): void => {};
    kit.kit.mount = ((root: HTMLElement, deps: WizardDeps) => {
      const view = plain(root, deps);
      const fn = (): void => {};
      prices.add(fn); structures.add(fn);
      cancel = () => deps.onCancel?.();
      return { ...view, dispose: () => { disposed++; prices.delete(fn); structures.delete(fn); } };
    }) as never;
    const r = rig({ kit: kit.kit });
    await r.view.ready;
    one(r.root, 'new-project').fire('click');
    assert.equal(prices.size, 1, leave);
    if (leave === 'openPage') r.view.openPage(() => {});
    else if (leave === 'showPriority') r.view.showPriority('p-new');
    else cancel();
    assert.equal(disposed, 1, leave);
    assert.equal(prices.size + structures.size, 0, leave);
    r.view.openPage(() => {});
    assert.equal(disposed, 1, `${leave}: a dropped wizard is not disposed again`);
  }
});

test('KI-54: Facilities tells the age of a structure read as time passes, and its tick ends with the tab, the wizard or a page', async () => {
  const read: FacilityProfile = { ...PROFILE, structureTypeId: 35827, source: { structureTypeId: 'esi' }, prefilledAt: new Date(Date.parse(AS_OF) - 5 * 60_000).toISOString() };
  const clock = { at: AS_OF };
  const r = rig({ profiles: [read], kit: fakeKit().kit, extra: { now: () => clock.at } });
  await r.view.ready;
  const idle = r.clock.pending();
  const pass = async (min: number): Promise<void> => { clock.at = new Date(Date.parse(clock.at) + min * 60_000).toISOString(); await r.clock.advance(min * 60_000); };
  one(r.root, 'nav-facilities').fire('click'); await flush();
  // the shell clock runs a minute ahead of AS_OF, and the page draws with the shell's `now`
  const age = one(r.root, 'age-esi');
  assert.equal(age.textContent, 'Structures read 5 min ago');
  await pass(4);
  assert.match(age.textContent, /^Structures read (9|10) min ago$/);
  assert.ok(one(r.root, 'age-esi') === age, 'the same line');
  assert.equal(r.clock.pending(), idle, 'Projects had the only tick, now Facilities has it');
  one(r.root, 'nav-projects').fire('click'); await flush();
  assert.equal(r.clock.pending(), idle, 'another tab ends it and has its own');
  one(r.root, 'nav-facilities').fire('click'); await flush();
  assert.equal(r.clock.pending(), idle);
  r.view.openPage(() => {});
  assert.equal(r.clock.pending(), idle - 1, 'a page ends it');
});

/** Prices with a product search, a My market picker and a structure listener; `away` leaves the tab in one of the ways a player can, `back` opens it again. */
const LEAVES = ['projects', 'facilities', 'page', 'wizard', 'priority'] as const;
async function pricesRig() {
  const { kit, seen } = fakeKit();
  const structures = { on: () => () => undefined, get: () => undefined, list: () => [], demand: async () => undefined } as never;
  const eng = { ...engine(), async search() { return [{ typeId: 587, name: 'Rifter', group: 'Frigate' }]; },
    async recipe(p: { typeId: number }) { return { typeId: p.typeId, name: p.typeId === 587 ? 'Rifter' : 'Tritanium', activities: p.typeId === 587 ? [{ activity: 1, inputs: [{ typeId: 34, quantity: 10 }], outputs: [{ typeId: 587, quantity: 1 }] }] : [] }; } };
  const store = Object.assign(stubStore({ projects: [ENTRY] }).store, { getMarket: () => undefined, setMarket: async () => undefined, clearMarket: async () => undefined }) as ShellStore;
  const r = rig({ open: async () => store, kit, extra: { facilitiesKit: { mount: (() => ({ ready: Promise.resolve() })) as never }, structures, engine: eng as never } });
  await r.view.ready;
  const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await flush(); await r.clock.advance(10_000); for (let i = 0; i < 12; i++) await flush(); };
  let pageBack: (() => void) | undefined;
  const away = (how: (typeof LEAVES)[number]): void => {
    if (how === 'page') r.view.openPage((_, back) => { pageBack = back; });
    else if (how === 'priority') r.view.showPriority('p-1');
    else if (how === 'wizard') { one(r.root, 'nav-projects').fire('click'); one(r.root, 'new-project').fire('click'); }
    else one(r.root, `nav-${how}`).fire('click');
  };
  const back = async (how: (typeof LEAVES)[number]): Promise<void> => {
    if (how === 'page') pageBack!();
    else if (how === 'wizard') seen.deps!.onCancel!();
    one(r.root, 'nav-prices').fire('click');
    await settle();
  };
  return { ...r, settle, away, back };
}

test('KI-54: the timer of Prices stops while the page is not on screen, and one runs again on return', async () => {
  for (const how of LEAVES) {
    const r = await pricesRig();
    const start = r.clock.pending() - 1; // without the tick of Projects
    one(r.root, 'nav-prices').fire('click'); await r.settle();
    one(r.root, 'price-search').value = 'rif'; one(r.root, 'price-search-go').fire('click'); await r.settle();
    one(r.root, 'search-result').fire('click'); await r.settle();
    assert.equal(byT(r.root, 'material-row').length, 1, how);
    const open = r.clock.pending();
    assert.equal(open, start + 1, how);
    one(r.root, 'nav-prices').fire('click');
    assert.equal(r.clock.pending(), open, `${how}: the same tab again adds no timer`);
    for (let i = 0; i < 3; i++) {
      r.away(how);
      assert.equal(r.clock.pending(), start + (how === 'page' || how === 'wizard' ? 0 : 1), `${how}: no timer of Prices`); // Facilities and Projects have their own
      await r.back(how);
      assert.equal(byT(r.root, 'material-row').length, 1, `${how}: the product is still there`);
      assert.equal(r.clock.pending(), open, `${how}: one timer, not two`);
    }
  }
});

test('KI-54: search text that was typed and not searched for is there when Prices opens again', async () => {
  for (const how of LEAVES) {
    const r = await pricesRig();
    one(r.root, 'nav-prices').fire('click'); await r.settle();
    one(r.root, 'price-search').value = 'dominix nav';
    r.away(how); await r.clock.advance(90_000); await r.back(how);
    assert.equal(one(r.root, 'price-search').value, 'dominix nav', how);
  }
});

test('KI-54: the hits of a search are there when Prices opens again, also when they land while it is away', async () => {
  for (const late of [false, true]) {
    for (const how of LEAVES) {
      const r = await pricesRig();
      one(r.root, 'nav-prices').fire('click'); await r.settle();
      one(r.root, 'price-search').value = 'rif'; one(r.root, 'price-search-go').fire('click');
      if (!late) { await r.settle(); assert.equal(byT(r.root, 'search-result').length, 1, how); }
      r.away(how); await r.settle(); await r.back(how);
      assert.equal(one(r.root, 'price-search').value, 'rif', how);
      assert.equal(byT(r.root, 'search-result').length, 1, `${how}, late ${late}`);
      one(r.root, 'search-result').fire('click'); await r.settle();
      assert.equal(byT(r.root, 'material-row').length, 1, `${how}: a hit can still be picked`);
    }
  }
});

test('KI-54: an open My market entry keeps its field and its text when Prices opens again', async () => {
  for (const [value, field, typed] of [['new-structure', 'mm-structure-id', '10350000'], ['new-station', 'mm-system', 'Perim']] as const) {
    for (const how of LEAVES) {
      const r = await pricesRig();
      one(r.root, 'nav-prices').fire('click'); await r.settle();
      const select = one(r.root, 'my-market');
      select.value = value; select.fire('change'); await r.settle();
      one(r.root, field).value = typed;
      r.away(how); await r.clock.advance(90_000); await r.back(how);
      assert.equal(one(r.root, field).value, typed, `${how} ${field}`);
      assert.equal(one(r.root, 'my-market').value, value, `${how}: the picker still names the entry`);
    }
  }
});
