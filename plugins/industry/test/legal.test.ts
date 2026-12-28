// The Fenris Creations disclaimer is in the page, once, and the engine's licence files are in the build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { FakeBroker, FakeClock } from './fakes/esi.js';
import { AS_OF, FakeData, OrdersBook, hubTable } from './fakes/data.js';
import { createAssetsSource } from '../src/assets/client.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache } from '../src/prices/cache.js';
import { mountJobs } from '../src/ui/jobs.js';
import type { JobsDeps } from '../src/ui/jobs.js';
import { mountWizard } from '../src/ui/wizard.js';
import type { WizardDeps } from '../src/ui/wizard.js';
import { mountFacilities } from '../src/ui/facilities.js';
import { StoreError } from '../src/store/store.js';
import { HOME, RUN, targets, trackRig } from './fakes/track-rig.js';
import type { TrackRigOpts } from './fakes/track-rig.js';
import { cellsOf, engine as planEngine, world } from './fakes/views-rig.js';
import { mountShell } from '../src/ui/shell.js';
import type { ShellDeps, ShellStore } from '../src/ui/shell.js';
import type { ProjectRun } from '../src/track/runner.js';
import type { ProposalsResult } from '../src/track/propose.js';
import type { ReplanResult } from '../src/track/replan.js';
import type { ProjectEntry, WizardDraft } from '../src/store/schema.js';

const TEXT = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const engine = join(root, 'build', 'static', 'engine');
/** The mounts that draw no footer, because they are part of a page that has one. */
const PANELS = ['defaults-panel.ts', 'notify-settings.ts', 'prices.ts', 'projects.ts', 'slots.ts'];

test('legal: main.html carries the Fenris Creations disclaimer exactly once', () => {
  const html = readFileSync(join(root, 'static', 'main.html'), 'utf8');
  assert.equal(html.split(TEXT).length - 1, 1);
  assert.match(html, /<footer[^>]*>[^<]*Fenris Creations[^<]*<\/footer>/);
});
test('legal: the engine licence, NOTICE and Go licence are in the build, not empty', async () => {
  for (const f of ['LICENSE', 'NOTICE', 'GO-LICENSE']) {
    assert.ok(existsSync(join(engine, f)), `${f} is in build/static/engine`);
    assert.ok(readFileSync(join(engine, f), 'utf8').trim().length > 100, `${f} has text`);
  }
  // dist/LICENSE is PolyForm Strict and covers worker.js and client.js; the engine code inside industry.wasm is MIT (eve-cyno-data), its text is in NOTICE.
  const licence = readFileSync(join(engine, 'LICENSE'), 'utf8');
  assert.ok(licence.startsWith('# PolyForm Strict License 1.0.0'), 'LICENSE is PolyForm Strict');
  assert.match(licence, /Copyright \(c\) 2026 Bythlak/);
  const notice = readFileSync(join(engine, 'NOTICE'), 'utf8');
  const pins = (await import(pathToFileURL(join(root, '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs')).href)) as { DATA_COMMIT_FULL: string };
  assert.ok(notice.includes(`eve-cyno.dev/go/data ${pins.DATA_COMMIT_FULL.slice(0, 7)} (MIT)`), 'NOTICE names the MIT engine module and its pin');
  assert.ok(notice.includes('Permission is hereby granted'), 'NOTICE carries the MIT text');
  assert.match(readFileSync(join(engine, 'GO-LICENSE'), 'utf8'), /Go Authors/);
});
test('legal: the engine files and their licences are in the installable folder', () => {
  const dir = join(root, 'dist', 'dev.evecyno.industry', 'engine');
  for (const f of ['LICENSE', 'NOTICE', 'GO-LICENSE', 'industry.wasm', 'worker.js', 'client.js', 'wasm_exec.js']) assert.ok(existsSync(join(dir, f)), f);
});
test('legal: every full-page view takes the footer from legalFooter, and no view carries its own copy of the text', () => {
  const ui = join(root, 'src', 'ui');
  const files = readdirSync(ui).filter(f => f.endsWith('.ts'));
  const withFooter = files.filter(f => /\blegalFooter\(/.test(readFileSync(join(ui, f), 'utf8'))).sort();
  // The shell, the wizard, the Build page and its Jobs and Tree and Materials views, the project's Prices page (track-pages.ts draws it around
  // the Prices panel) and the standalone Facilities view; the panels they host draw none.
  assert.deepEqual(withFooter, ['build.ts', 'facilities.ts', 'jobs.ts', 'legal.ts', 'materials.ts', 'shell.ts', 'track-pages.ts', 'tree.ts', 'wizard.ts']);
  // A new mount is a new page or a new panel: it goes on one of these lists, and a page goes through the tests below too.
  const mounts = files.filter(f => /^export (?:async )?function mount[A-Z]/m.test(readFileSync(join(ui, f), 'utf8'))).sort();
  assert.deepEqual(mounts.filter(f => !withFooter.includes(f)), PANELS);
  for (const f of files) if (f !== 'legal.ts') assert.ok(!readFileSync(join(ui, f), 'utf8').includes('property of Fenris Creations'), `${f} has no copy of the disclaimer`);
  assert.ok(readFileSync(join(root, 'src', 'ui', 'legal.ts'), 'utf8').includes(TEXT));
});

// ---- the later panes, drawn on the fake DOM: the disclaimer is there once, with the exact text, as the page's last child ----
// The page starts with no footer, so the text checked is the one the view itself puts there (legalFooter), not a test stub.
// Asserts compare strings and attributes only (never a DOM node with deepEqual).
const NOW = Date.parse('2026-12-06T12:00:00Z');
const PID = '01900000-0000-7000-8000-00000000000a';
const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const byT = (r: El, t: string): El[] => r.querySelectorAll(`[data-t="${t}"]`);
function page(): El {
  (globalThis as unknown as { document: unknown }).document = doc;
  const p = doc.createElement('div');
  p.setAttribute('id', 'in-root');
  return p;
}
/** A page with the footer main.html puts there; the views adopt it (data-host stays) and add none of their own. */
function hostPage(): El {
  const p = page();
  const f = doc.createElement('footer');
  f.setAttribute('data-t', 'fc-disclaimer');
  f.setAttribute('data-host', '1');
  f.textContent = TEXT;
  p.append(f);
  return p;
}
const adopted = (p: El, where: string): void => assert.equal(byT(p, 'fc-disclaimer')[0]!.getAttribute('data-host'), '1', `${where}: the host footer is kept`);
function disclaimerOnce(p: El, where: string): void {
  const f = byT(p, 'fc-disclaimer');
  assert.equal(f.length, 1, `${where}: one disclaimer`);
  assert.equal(f[0]!.textContent, TEXT, `${where}: the exact text`);
  assert.equal(p.kids[p.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer', `${where}: the disclaimer is last`);
}

for (const host of [false, true]) test(`legal M8: the Jobs page carries the disclaimer on its Jobs, Slots, Timeline and Assist panes and over the ask dialog (${host ? 'host footer' : 'no footer'})`, async () => {
  const p = host ? hostPage() : page();
  const ask = [{ jobKey: 'j7', reason: 'several', candidates: [9000001, 9000002] }];
  const run: ProjectRun = { id: PID, ok: true, result: { engineVersion: '2.3.0', rev: 2, jobs: [{ id: 'j7', state: 'planned' }], steps: [], next: [], ask, insideJobs: [], drift: [], claimsOpen: [], warnings: [], jobsAsOf: NOW, stockAsOf: NOW }, carried: [], asOf: NOW } as unknown as ProjectRun;
  const fake = new FakeAssets();
  fake.official = true;
  fake.shareIndustry = true;
  fake.jobs = [9000001, 9000002].map((jobId) => ({
    jobId, activity: 1, blueprintTypeId: 100, productTypeId: 2, runs: 1, licensedRuns: 1, status: 'active', startAt: NOW - 3_600_000, endAt: NOW + 3_600_000,
    facilityId: 1, placeId: 1000, holder: 'char', ownerKey: 'c91', installedByCountedCharacter: true,
  })) as typeof fake.jobs;
  const proposals = { at: NOW, headRev: 2, key: 'k1', finish: 1, finishAll: 1, finishSingle: 1, single: 91, proposals: [], unplaced: [], warnings: [], leftOut: 0, source: 'Industry: assist', slackNote: '' } as unknown as ProposalsResult;
  const deps: JobsDeps = {
    runner: {
      noticeSeen: () => undefined, latest: () => run, asks: () => ask, answer: async () => undefined,
      runOnce: async () => ({ projects: [run], stockAsOf: null, jobsAsOf: null }),
      context: () => ({ live: { slots: new Map([[91, { manufacturing: 2, science: 1, reactions: 1 }]]) } }) as unknown as ReturnType<NonNullable<JobsDeps['runner']['context']>>,
    },
    store: { getProjectIndex: () => [], getRev: () => ({ basis: { carried: {} } }), appendFact: async () => undefined } as unknown as JobsDeps['store'],
    projectId: PID, nowMs: () => NOW,
    characters: [{ id: 91, name: 'Pilot B' }],
    assets: createAssetsSource({ call: fake.call }),
    assist: {
      on: () => true, setOn: async () => undefined,
      proposals: async () => proposals,
      accept: async () => ({ ok: true, rev: { rev: 3 }, ignoredFacts: [] }) as unknown as ReplanResult,
      onProposals: () => () => undefined,
    },
  };
  const view = mountJobs(p as unknown as HTMLElement, deps);
  await view.ready; await flush();
  const tabs = byT(p, 'view-tab').map((t) => t.getAttribute('data-id') ?? '');
  assert.deepEqual(tabs, ['jobs', 'slots', 'timeline', 'assist'], 'the four panes');
  for (const id of tabs) {
    byT(p, 'view-tab').find((t) => t.getAttribute('data-id') === id)!.fire('click', {});
    await flush();
    assert.equal(byT(p, 'view-tab').find((t) => t.getAttribute('aria-selected') === 'true')?.getAttribute('data-id'), id, `${id} is shown`);
    disclaimerOnce(p, `Jobs page, ${id}`);
    if (host) adopted(p, `Jobs page, ${id}`);
  }
  byT(p, 'view-tab').find((t) => t.getAttribute('data-id') === 'jobs')!.fire('click', {});
  await flush();
  byT(p, 'job-ask')[0]!.fire('click', {});
  await flush();
  assert.equal(byT(p, 'ask-later').length, 1, 'the ask dialog is open');
  disclaimerOnce(p, 'Jobs page, ask dialog');
  if (host) adopted(p, 'Jobs page, ask dialog');
});

test('legal M8: the wizard carries the disclaimer on the Who step', async () => {
  const p = page();
  const draft: WizardDraft = { v: 1, ord: 3, step: 5, savedAt: '2026-12-06T11:00:00Z', name: 'Avatar', input: { targets: [{ typeId: 11567, quantity: 1, goal: 'build' }] }, picks: { placeIds: [], characterIds: [91], groupProfiles: {} } };
  const refuse = async (): Promise<never> => { throw new Error('not in this test'); };
  const deps: WizardDeps = {
    store: { listFacilities: () => [], putFacility: async () => undefined, getDraft: () => draft, putDraft: async () => undefined, clearDraft: async () => undefined },
    client: { search: async () => [], recipe: refuse, plan: refuse, catalog: refuse, facilityTerms: refuse },
    assets: createAssetsSource({ call: new FakeAssets().call }),
    prices: {}, clock: { now: () => NOW }, debounceMs: 0,
    characters: [{ id: 91, name: 'Pilot A' }],
  };
  const view = mountWizard(p as unknown as HTMLElement, deps);
  await view.ready; await flush();
  disclaimerOnce(p, 'wizard, What with the draft offer');
  byT(p, 'draft-continue')[0]!.fire('click', {});
  await flush();
  assert.equal(byT(p, 'step-body')[0]!.getAttribute('data-id'), '5');
  assert.ok(byT(p, 'step-body')[0]!.textContent.includes('Who builds?'), 'the Who step is drawn');
  disclaimerOnce(p, 'wizard, Who');
});

function shellRig(p: El, over: Partial<ShellDeps> = {}) {
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  const gw = new EsiGateway({ esi: new OrdersBook(clock, new FakeBroker(clock, 0)).port(), clock, timer: clock });
  const cache = new PriceCache({ gateway: gw, data: new FakeData(clock, hubTable({ 34: 4.35 })), clock, timer: clock, characterId: 1 });
  const entry: ProjectEntry = { id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 1, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: AS_OF, qty: 1, jobsTotal: 3 } } as unknown as ProjectEntry;
  const store = {
    listFacilities: () => [], putFacility: async () => undefined, deleteFacility: async () => true,
    usage: () => ({ bytes: 1, basis: 20_000_000, level: 'ok' }), onReset: () => undefined,
    getProjectIndex: () => [entry], getFacts: () => [{ id: 'f1', at: AS_OF, kind: 'job_linked' }],
    getDraft: () => undefined, putDraft: async () => undefined, clearDraft: async () => undefined,
    createProject: async () => { throw new Error('not in this test'); },
  } as unknown as ShellStore;
  const engine = {
    async catalog() { return { structures: [], filters: [] }; }, async facilityTerms() { return { rows: [] }; },
    async search() { return []; }, async recipe() { return { typeId: 1, name: 'x', blueprint: 0, marketOnly: true, activities: [] }; },
  };
  const live = { slots: new Map([[7, { manufacturing: 2, reactions: 0, science: 0 }]]), jobs: [] };
  const runner = { latest: () => ({ ok: true as const, result: { next: [{ kind: 'start', jobIds: ['1:1:0'], typeId: 1, quantity: null, from: null, to: null, reason: null }] } }), context: () => ({ live, ctx: {} }) };
  const store0: ShellStore = store;
  const deps: ShellDeps = {
    openStore: async () => store0, engine, gateway: gw, cache, characterId: 1, now: () => AS_OF, nowMs: clock.now, timer: clock,
    wizard: { client: engine as never, assets: {} as never, prices: cache, clock, characters: [{ id: 7, name: 'Pilot A' }] },
    projectsExtra: () => ({ runner, characters: [{ id: 7, name: 'Pilot A' }], nowMs: () => NOW }) as never,
    ...over,
  };
  return { view: mountShell(p as unknown as HTMLElement, deps), store: store0, deps };
}

test('legal M8: the Projects home with the Today panel carries the disclaimer', async () => {
  const p = page();
  const { view } = shellRig(p);
  await view.ready; await flush();
  assert.equal(byT(p, 'today-panel').length, 1, 'the Today panel is drawn');
  assert.ok(byT(p, 'today-row').length > 0, 'with rows');
  disclaimerOnce(p, 'Projects, Today');
});

// ---- every page in every state ----

/** The box a Track page draws in (the root's only child): its footer is the one of the whole page. */
function trackOnce(r: ReturnType<typeof trackRig>, where: string): void {
  const p = r.root as unknown as El;
  assert.equal(byT(p, 'fc-disclaimer').length, 1, `${where}: one disclaimer on the page`);
  assert.equal(p.kids.length, 1, `${where}: one box`);
  disclaimerOnce(p.kids[0]!, where);
}
const never = (): Promise<never> => new Promise(() => undefined);
const homeInput = { targets, priceBasis: { v: 2, side: 'sell', hub: 'jita', home: HOME, from: { side: true, home: true, haul: true } } };
const TRACK_STATES: ReadonlyArray<{ name: string; input: Record<string, unknown>; o: TrackRigOpts }> = [
  { name: 'ready', input: homeInput, o: { seam: true } },
  { name: 'reading', input: homeInput, o: { run: undefined, typeName: () => undefined, recipe: never } },
  { name: 'failed', input: homeInput, o: { run: { id: PID, ok: false, error: 'the engine stopped' }, typeName: () => undefined, recipe: async () => { throw new Error('refused'); } } },
  { name: 'an empty project', input: { targets: [] }, o: { run: { ...RUN, result: { ...RUN.result, next: [] } } } },
  { name: 'a project that is gone', input: {}, o: { run: undefined, gone: true } },
];
for (const page of Object.keys(trackRig(homeInput).pages) as (keyof ReturnType<typeof trackRig>['pages'])[]) {
  for (const st of TRACK_STATES) test(`legal: ${page} carries the disclaimer once, as it opens and after: ${st.name}`, async () => {
    const r = trackRig(st.input, st.o);
    r.pages[page](r.root, PID, () => undefined);
    trackOnce(r, `${page}, ${st.name}, as it opens`);
    await flush(); await flush();
    trackOnce(r, `${page}, ${st.name}`);
    // Every page of the project's own nav, and back to this one.
    const p = r.root as unknown as El;
    const ids = byT(p, 'proj-nav').flatMap((n) => n.kids.map((k) => k.getAttribute('data-id')));
    assert.ok(ids.length >= 4, `${page}: the project's nav is drawn`);
    for (const id of ids) {
      byT(p, 'proj-nav')[0]!.kids.find((k) => k.getAttribute('data-id') === id)!.fire('click', {});
      await flush();
      trackOnce(r, `${page}, ${st.name}, then ${id}`);
    }
  });
}

test('legal: the project Prices page keeps the disclaimer under its dialogs and after a re-price, done or refused', async () => {
  const r = trackRig(homeInput, { seam: true });
  const p = r.root as unknown as El;
  r.pages.openPrices(r.root, PID, () => undefined);
  await flush(); await flush();
  const buttons = (): string[] => byT(p, 'assumptions')[0]!.all().filter((b) => b.tag === 'button').map((b) => b.getAttribute('data-t') ?? '').filter((t) => t !== '');
  const seen = new Set<string>();
  // Every button of Assumptions, those that a click brings in with it.
  for (let next: string | undefined = buttons()[0]; next !== undefined; next = buttons().find((t) => !seen.has(t))) {
    seen.add(next);
    byT(p, next)[0]!.fire('click', {});
    trackOnce(r, `Prices, ${next}, at the click`);
    await flush();
    trackOnce(r, `Prices, ${next}`);
  }
  assert.ok(seen.has('reprice-now') && seen.size > 5, [...seen].join(', '));
  assert.ok(r.repriced.length > 0, 'a re-price ran');
});

test('legal: the shell carries the disclaimer once while its store opens, when that fails and on every tab', async () => {
  const p = page();
  const waiting = shellRig(p, { openStore: never });
  disclaimerOnce(p, 'shell, opening');
  assert.equal(byT(p, 'msg-loading').length, 1);
  void waiting;
  for (const [name, error] of [['refused', new Error('no')], ['newer', new StoreError('schema_newer', 'newer')]] as const) {
    const q = page();
    const { view } = shellRig(q, { openStore: async () => { throw error; } });
    await view.ready; await flush();
    assert.equal(byT(q, 'msg-error').length, 1, name);
    disclaimerOnce(q, `shell, ${name}`);
  }
  const q = page();
  const { view } = shellRig(q);
  await view.ready; await flush();
  const tabs = byT(q, 'nav')[0]!.kids.map((k) => k.getAttribute('data-t')!);
  assert.equal(tabs.length, 3);
  for (const t of tabs) {
    byT(q, t)[0]!.fire('click', {});
    disclaimerOnce(q, `shell, ${t}, at the click`);
    await flush();
    disclaimerOnce(q, `shell, ${t}`);
  }
});

test('legal: a page opened over the shell has the disclaimer once, and Projects has it again after Back', async () => {
  const p = page();
  const r = trackRig(homeInput);
  const { view } = shellRig(p);
  await view.ready; await flush();
  for (const open of Object.values(r.pages)) {
    let back = (): void => undefined;
    view.openPage((root, b) => { back = b; open(root, PID, b); });
    await flush(); await flush();
    assert.equal(byT(p, 'fc-disclaimer').length, 1, 'the page');
    disclaimerOnce(p.kids[0]!, 'the page over the shell');
    back(); await flush();
    disclaimerOnce(p, 'Projects after Back');
  }
});

test('legal: Facilities on its own page carries the disclaimer, empty and refused', async () => {
  for (const refused of [false, true]) {
    const p = page();
    const { deps, store } = shellRig(page());
    const no = async (): Promise<never> => { throw new Error('refused'); };
    const view = mountFacilities(p as unknown as HTMLElement, { store, engine: refused ? { ...deps.engine, catalog: no, facilityTerms: no } as never : deps.engine, gateway: deps.gateway, characterId: 1, now: () => AS_OF });
    disclaimerOnce(p, 'Facilities, as it opens');
    await view.ready.catch(() => undefined); await flush();
    disclaimerOnce(p, `Facilities, ${refused ? 'refused' : 'empty'}`);
  }
});

for (const mode of ['ready', 'reading', 'failed'] as const) test(`legal: every step of the wizard carries the disclaimer once, with its drawer open too: ${mode}`, async () => {
  const w = world();
  const full = planEngine(w), cells = cellsOf(w);
  const stop = mode === 'reading' ? never : async (): Promise<never> => { throw new Error('refused'); };
  let drawers = 0;
  for (const step of [1, 2, 3, 4, 5, 6, 7] as const) {
    const p = page();
    const draft: WizardDraft = { v: 1, ord: 3, step, savedAt: '2026-12-06T11:00:00Z', name: 'Avatar', input: { targets: [{ typeId: 11567, quantity: 1, goal: 'build' }] }, picks: { placeIds: [], characterIds: [91], groupProfiles: {} } };
    const view = mountWizard(p as unknown as HTMLElement, {
      store: { listFacilities: () => [], putFacility: async () => undefined, getDraft: () => draft, putDraft: async () => undefined, clearDraft: async () => undefined },
      client: (mode === 'ready' ? full : { search: stop, recipe: stop, plan: stop, catalog: stop, facilityTerms: stop }) as unknown as WizardDeps['client'],
      assets: createAssetsSource({ call: new FakeAssets().call }),
      prices: { request: () => undefined, cell: (t: number) => cells.get(t), requestMarket: async () => undefined, marketCell: () => undefined, on: () => () => undefined } as unknown as WizardDeps['prices'],
      clock: { now: () => NOW }, debounceMs: 0, characters: [{ id: 91, name: 'Pilot A' }],
    });
    await view.ready;
    byT(p, 'draft-continue')[0]!.fire('click', {});
    assert.equal(byT(p, 'step-body')[0]!.getAttribute('data-id'), String(step));
    disclaimerOnce(p, `step ${step}, as it opens`);
    await flush(); await flush();
    disclaimerOnce(p, `step ${step}`);
    const open = byT(p, 'assume-open')[0];
    if (open !== undefined) {
      open.fire('click', {}); await flush();
      drawers += byT(p, 'assume-drawer').length;
      disclaimerOnce(p, `step ${step}, Assumptions drawer`);
    }
    view.dispose();
  }
  if (mode === 'ready') assert.ok(drawers > 0, 'a drawer was open');
});
