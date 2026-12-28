// boot(host, root), the composition root that src/main.ts calls, on a fake host: it mounts the shell once, a manual profile goes
// through the host storage and survives a re-boot, a price search fills the material states, and a host without `data` (a
// developer-folder install) still boots with depth only. The engine answers come from a real engine capture
// (fixtures/recipe/rifter.json), so the price panel is checked against the recipe shape the engine really returns.
// Asserts compare strings and attribute values only: never a DOM node with deepEqual (cyclic nodes, the 2026-10-30 OOM).
import { IconLoader } from '../src/ui/item.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EsiGetParams, EsiResult, EveCyno } from '@eve-cyno/plugin-api';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeBroker, FakeClock } from './fakes/esi.js';
import { AS_OF, FakeData, OrdersBook, hubTable, order } from './fakes/data.js';
import { FakeStorage } from './fakes/storage.js';
import { boot } from '../src/boot.js';
import { FeeSource } from '../src/prices/fees.js';
import { newState } from '../src/ui/wizard-steps.js';
import type { WizardDeps } from '../src/ui/wizard.js';
import type { mountFacilities } from '../src/ui/facilities.js';
import { fullPlan } from '../src/ui/wizard-plan.js';
import { Store } from '../src/store/store.js';
import { STRUCTURE_MARKETS_SCOPE } from '../src/prices/structure.js';

const root0 = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIFTER = JSON.parse(readFileSync(join(root0, 'test', 'fixtures', 'recipe', 'rifter.json'), 'utf8')) as {
  search: Array<{ typeId: number; name: string; group: number; category: number }>;
  recipe: { activities: Array<{ activity: number; inputs: Array<{ typeId: number; quantity: number }> }> };
  names: Record<string, string>;
};
const MATS = RIFTER.recipe.activities.find((a) => a.activity === 1)!.inputs.map((i) => i.typeId);

/** The engine answers of the real capture; recipe(id) of a material answers its name only, as the engine does. */
function fixtureEngine() {
  return {
    async catalog() { return { structures: [{ typeId: 35827, name: 'Sotiyo', group: 1404, rigSize: 4, materialE4: 9900, costE4: 9500, timeE4: 7000, reactionTimeE4: 10000 }], filters: [] }; },
    async facilityTerms() { return { rows: [] }; },
    async search() { return RIFTER.search; },
    async recipe(p: { typeId: number }) {
      if (p.typeId === 587) return RIFTER.recipe;
      return { typeId: p.typeId, name: RIFTER.names[String(p.typeId)] ?? `Type ${p.typeId}`, blueprint: false, marketOnly: true, activities: [] };
    },
  };
}

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = async (n = 4): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const fieldInput = (root: El, id: string): El => byT(root, 'field').find((f) => f.getAttribute('data-id') === id)!.all().find((k) => k.tag === 'input')!;
const type = (root: El, id: string, v: string): void => { const i = fieldInput(root, id); i.value = v; i.fire('change'); };

function page(): El {
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const legal = doc.createElement('footer'); legal.setAttribute('data-t', 'fc-disclaimer'); root.append(legal);
  return root;
}

function fakeHost(o: { storage?: FakeStorage; data?: boolean } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  const book = new OrdersBook(clock, new FakeBroker(clock, 1_000));
  const storage = o.storage ?? new FakeStorage();
  const data = new FakeData(clock, hubTable({ 34: 4.35, 35: 12.5, 36: 80.01, 37: 30.2 }));
  const host = {
    storage,
    characters: { list: async () => [{ id: 90000001, name: 'Pilot' }] },
    esi: book.port(),
    ...(o.data === false ? {} : { data }),
  } as unknown as EveCyno;
  return { host, clock, book, storage, data };
}

const opts = (h: ReturnType<typeof fakeHost>) => ({ engine: fixtureEngine(), clock: h.clock, timer: h.clock });

test('the wizard gets every character the host lists', async () => {
  const h = fakeHost();
  (h.host as unknown as { characters: unknown }).characters = { list: async () => [{ id: 90000001, name: 'Pilot' }, { id: 90000002, name: 'Alt' }] };
  let seen: Array<{ id: number; name: string }> = [];
  const wizardKit = { mount: ((_r: HTMLElement, deps: { characters: Array<{ id: number; name: string }> }) => { seen = [...deps.characters]; return { ready: Promise.resolve() }; }) as never, create: (() => async () => 'x') as never };
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, { ...opts(h), wizardKit }).ready; await flush();
  one(root, 'new-project').fire('click');
  assert.deepEqual(seen, [{ id: 90000001, name: 'Pilot' }, { id: 90000002, name: 'Alt' }]);
});

test('facilities gets the characters list and the assets source', async () => {
  const h = fakeHost();
  (h.host as unknown as { characters: unknown }).characters = { list: async () => [{ id: 90000001, name: 'Pilot' }, { id: 90000002, name: 'Alt' }] };
  const calls: string[] = [];
  (h.host as unknown as { services: unknown }).services = {
    call: async (p: { interface: string; method: string }) => { calls.push(`${p.interface}.${p.method}`); return { asOf: null, rows: [] }; },
  };
  type Seen = { characters?: ReadonlyArray<{ id: number; name: string }>; assets?: { jobs(o?: unknown): Promise<unknown> } };
  const seen: Seen[] = [];
  const mount: typeof mountFacilities = (_r, deps) => { seen.push(deps); return { ready: Promise.resolve(), refresh: async () => {} }; };
  const facilitiesKit = { mount };
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, { ...opts(h), facilitiesKit }).ready; await flush();
  one(root, 'nav-facilities').fire('click'); await flush();
  assert.equal(seen.length, 1, 'facilities was mounted once');
  const d = seen[0]!;
  assert.deepEqual(d.characters?.map((c) => `${c.id}:${c.name}`), ['90000001:Pilot', '90000002:Alt']);
  assert.equal(typeof d.assets?.jobs, 'function');
  calls.length = 0;
  await d.assets!.jobs({ holders: ['char', 'corp'] });
  assert.deepEqual(calls, ['assets.industry.jobs'], 'the jobs read goes to the Assets service');
});

test('T6.0: boot wires live skills and fees into the wizard, and one plan run reads them through ESI', async () => {
  const h = fakeHost();
  const port = (h.host as unknown as { esi: { get(p: EsiGetParams): Promise<EsiResult> } }).esi;
  const paths: string[] = [];
  const res = (body: unknown): EsiResult => ({ status: 200, body, pages: 1, lastModified: null, etag: null } as unknown as EsiResult);
  (h.host as unknown as { esi: unknown }).esi = { get: async (p: EsiGetParams): Promise<EsiResult> => {
    paths.push(p.path);
    if (p.path === '/characters/90000001/skills') return res({ skills: [{ skill_id: 3380, active_skill_level: 5 }, { skill_id: 3387, active_skill_level: 4 }, { skill_id: 3398, active_skill_level: 3 }] });
    if (p.path === '/markets/prices') return res([{ type_id: 34, adjusted_price: 5.5 }]);
    if (p.path === '/industry/systems') return res([{ solar_system_id: 30000142, cost_indices: [{ activity: 'manufacturing', cost_index: 0.0431 }] }]);
    return port.get(p);
  } };
  const planned: Array<Record<string, unknown>> = [];
  const base = fixtureEngine();
  const engine = { ...base,
    async plan(p: Record<string, unknown>) { planned.push(p); return { nodes: [{ key: '587:1', typeId: 587, kind: 'make', activity: 1, depth: 0 }], jobs: [], totals: {} }; } };
  let deps: WizardDeps | null = null;
  const wizardKit = { mount: ((_r: HTMLElement, d: WizardDeps) => { deps = d; return { ready: Promise.resolve() }; }) as never, create: (() => async () => 'x') as never };
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, { engine, clock: h.clock, timer: h.clock, wizardKit }).ready; await flush();
  one(root, 'new-project').fire('click');
  const d = deps as WizardDeps | null;
  assert.ok(d !== null, 'the wizard was mounted');
  assert.equal(typeof d.esi?.skills, 'function', 'esi skills are wired');
  assert.ok(d.fees instanceof FeeSource, 'the fee source is wired');

  const s = newState();
  s.selected = { typeId: 587, name: 'Rifter', group: 25, category: 6 } as never;
  // A picked facility: cost indices are read only for systems a picked profile names.
  s.profiles = [{ id: '01900000-1111-7111-8111-111111111111', label: 'Raitaru', kind: 'structure', structureTypeId: 35825, systemId: 30000142, security: 'high', rigTypeIds: [], source: {} } as never];
  s.pick = { 'group:25': '01900000-1111-7111-8111-111111111111' };
  // The gateway paces its lanes on the fake timer: the plan run settles only as the fake clock moves.
  let done = false;
  const run = fullPlan({ deps: d, s, icons: new IconLoader(null), changed: () => undefined }).finally(() => { done = true; });
  for (let i = 0; i < 20 && !done; i++) { await h.clock.advance(1_000); await flush(); }
  assert.ok(done, 'the plan run settled within 20 s of fake time');
  await run;
  for (const path of ['/characters/90000001/skills', '/markets/prices', '/industry/systems']) assert.ok(paths.includes(path), `ESI was asked for ${path}: ${paths.join(',')}`);
  const call = planned[planned.length - 1]!;
  assert.deepEqual(call.skills, { industry: 5, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0, levels: { 3398: 3 } });
  assert.equal(String((call.snapshots as { adjustedPrices?: Record<string, unknown> }).adjustedPrices?.['34']), '550');
});

test('T6.0: Sign in reaches the host: a named character opens its re-authorisation, no character the Characters page', async () => {
  const h = fakeHost();
  const opened: unknown[] = [];
  (h.host as unknown as { characters: Record<string, unknown> }).characters.open = async (p?: unknown) => { opened.push(p); return true; };
  let deps: WizardDeps | null = null;
  const wizardKit = { mount: ((_r: HTMLElement, d: WizardDeps) => { deps = d; return { ready: Promise.resolve() }; }) as never, create: (() => async () => 'x') as never };
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, { ...opts(h), wizardKit }).ready; await flush();
  one(root, 'new-project').fire('click');
  const d = deps as WizardDeps | null;
  assert.equal(typeof d?.signIn, 'function', 'sign-in is wired when the host has characters.open');
  d!.signIn!(90000001);
  d!.signIn!();
  await flush();
  assert.deepEqual(opened, [{ characterId: 90000001, reauth: true }, undefined]);
});

test('T6.0: the built boot module carries no "not wired" stub or comment', () => {
  const id = (JSON.parse(readFileSync(join(root0, 'plugin.json'), 'utf8')) as { id: string }).id;
  const js = readFileSync(join(root0, 'dist', id, 'boot.js'), 'utf8');
  assert.ok(js.includes('esiSkillsReader'), 'the scan reads the real boot module');
  assert.doesNotMatch(js, /not wired|wired yet|stub (?:for|until)|todo: wire/i);
});

test('boot mounts the shell once on the page root, before the FC footer', async () => {
  const h = fakeHost();
  const root = page();
  const view = boot(h.host, root as unknown as HTMLElement, opts(h));
  await view.ready;
  assert.equal(byT(root, 'msg-loading').length, 0, 'ready means the shell has opened its store');
  assert.equal(byT(root, 'nav').length, 1);
  await flush();
  assert.equal(byT(root, 'bar').length, 1);
  assert.equal(byT(root, 'nav').length, 1);
  assert.equal(byT(root, 'fc-disclaimer').length, 1);
  assert.equal(root.kids[root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
});

test('a manual profile is saved through the host storage and is listed again after a re-boot', async () => {
  const h = fakeHost();
  const a = page();
  await boot(h.host, a as unknown as HTMLElement, opts(h)).ready; await flush();
  assert.equal(byT(a, 'msg-empty').length, 1, 'first run: no projects yet');
  one(a, 'nav-facilities').fire('click'); await flush();
  one(a, 'new-profile').fire('click'); await flush();
  type(a, 'label', 'Yard');
  one(a, 'structure-type-select').value = '35827'; one(a, 'structure-type-select').fire('change');
  one(a, 'system-search').value = 'Jita'; one(a, 'system-search').fire('input');
  byT(a, 'system-option').find((o) => o.getAttribute('data-id') === '30000142')!.all().find((k) => k.getAttribute('data-t') === 'system-pick')!.fire('click');
  one(a, 'save').fire('click'); await flush();
  assert.equal(byT(a, 'profile-row').length, 1);
  assert.ok(h.storage.writes().some((c) => c.op === 'set' && c.ok), 'the profile reached the host storage');

  const h2 = fakeHost({ storage: h.storage });
  const b = page();
  await boot(h2.host, b as unknown as HTMLElement, opts(h2)).ready; await flush();
  assert.equal(one(b, 'panel').getAttribute('data-id'), 'projects', 'Projects stays the first tab');
  one(b, 'nav-facilities').fire('click'); await flush();
  const rows = byT(b, 'profile-row');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.textContent.includes('Yard'), true);
});

test('a price search with the real Rifter recipe lists its four materials by name, estimate first, then depth', async () => {
  const h = fakeHost();
  for (const [i, t] of MATS.entries()) h.book.set(t, [[order({ order_id: i + 1, type_id: t, price: 5 + i })]]);
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, opts(h)).ready; await flush();
  one(root, 'nav-prices').fire('click'); await flush();
  one(root, 'price-search').value = 'Rifter';
  one(root, 'price-search-go').fire('click'); await flush();
  const hit = byT(root, 'search-result').find((x) => x.getAttribute('data-id') === '587');
  assert.ok(hit, 'Rifter is listed');
  hit.fire('click'); await flush(8);
  assert.equal(one(root, 'product-name').textContent.includes('Rifter'), true);
  const rows = byT(root, 'material-row');
  assert.equal(rows.map((r) => r.getAttribute('data-id')).join(','), MATS.join(','));
  assert.equal(rows.map((r) => one(r, 'mat-name').textContent).join(','), 'Tritanium,Pyerite,Mexallon,Isogen');
  assert.ok(rows.every((r) => ['fetching', 'estimate'].includes(r.getAttribute('data-s')!)), rows.map((r) => r.getAttribute('data-s')).join(','));
  assert.notEqual(one(root, 'price-line').getAttribute('data-k'), 'official', 'the host has data: estimates are available');
  await h.clock.advance(1_000); await flush();
  const after = byT(root, 'material-row');
  assert.equal(after.map((r) => r.getAttribute('data-s')).join(','), 'depth,depth,depth,depth');
});

test('a host without data (developer folder) boots, shows the official-install line and fills depth only', async () => {
  const h = fakeHost({ data: false });
  for (const [i, t] of MATS.entries()) h.book.set(t, [[order({ order_id: i + 1, type_id: t, price: 5 + i })]]);
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, opts(h)).ready; await flush();
  assert.equal(byT(root, 'bar').length, 1);
  one(root, 'nav-prices').fire('click'); await flush();
  one(root, 'price-search').value = 'Rifter';
  one(root, 'price-search-go').fire('click'); await flush();
  byT(root, 'search-result').find((x) => x.getAttribute('data-id') === '587')!.fire('click'); await flush(8);
  assert.equal(one(root, 'price-line').getAttribute('data-k'), 'official');
  assert.equal('data' in h.host, false, 'the host has no data namespace, so no pack can be asked for');
  await h.clock.advance(1_000); await flush();
  assert.equal(byT(root, 'material-row').map((r) => r.getAttribute('data-s')).join(','), 'depth,depth,depth,depth');
});

test('a host without esi or characters still boots; depth then fails with a reason, never a throw', async () => {
  (globalThis as { document: unknown }).document = doc;
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  const host = { storage: new FakeStorage() } as unknown as EveCyno;
  const root = page();
  await boot(host, root as unknown as HTMLElement, { engine: fixtureEngine(), clock, timer: clock }).ready; await flush();
  assert.equal(byT(root, 'bar').length, 1);
  one(root, 'nav-prices').fire('click'); await flush();
  one(root, 'price-search').value = 'Rifter';
  one(root, 'price-search-go').fire('click'); await flush();
  byT(root, 'search-result').find((x) => x.getAttribute('data-id') === '587')!.fire('click'); await flush(8);
  await clock.advance(1_000); await flush();
  assert.equal(byT(root, 'material-row').length, 4);
  for (const r of byT(root, 'material-row')) {
    assert.equal(r.getAttribute('data-s'), 'failed');
    assert.match(r.textContent, /The price could not be read \(ESI is not answering now\)/, 'the row names the refusal');
  }
});

test('a host with esi but no character never calls esi.get; every row fails with the character refusal', async () => {
  (globalThis as { document: unknown }).document = doc;
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  let calls = 0;
  const host = { storage: new FakeStorage(), characters: { list: async () => [] }, esi: { get: async () => { calls++; throw new Error('esi.get must not be called'); } } } as unknown as EveCyno;
  const root = page();
  await boot(host, root as unknown as HTMLElement, { engine: fixtureEngine(), clock, timer: clock }).ready; await flush();
  one(root, 'nav-prices').fire('click'); await flush();
  one(root, 'price-search').value = 'Rifter';
  one(root, 'price-search-go').fire('click'); await flush();
  byT(root, 'search-result').find((x) => x.getAttribute('data-id') === '587')!.fire('click'); await flush(8);
  await clock.advance(1_000); await flush();
  assert.equal(byT(root, 'material-row').length, 4);
  for (const r of byT(root, 'material-row')) {
    assert.equal(r.getAttribute('data-s'), 'failed');
    assert.match(r.textContent, /The price could not be read \(ESI is not answering now\)/);
  }
  assert.equal(calls, 0, 'the character guard stops the call');
});

test('boot themes the page from eveCyno.theme: variables on :root, data-scheme on .in, re-applied on a change', async () => {
  const h = fakeHost();
  const props = new Map<string, string>(), attrs = new Map<string, string>();
  const colors = { window: '#000001', background: '#000002', surface: '#000003', raised: '#000004', line: '#000005', text: '#000006', textMuted: '#000007', textDim: '#000008', ok: '#000009', warn: '#00000a', bad: '#00000b', own: '#00000c' };
  const info = (scheme: 'dark' | 'light') => ({ id: 'cyno', name: 'Cyno', scheme, density: 'normal', motion: 'full', colors, radius: 3, fonts: { display: 'D', body: 'B', mono: 'M' } });
  let fire: (t: unknown) => void = () => undefined;
  (h.host as unknown as { theme: unknown }).theme = { get: async () => info('dark'), onChanged: (f: (t: unknown) => void) => { fire = f; } };
  const themeTarget = { html: { style: { setProperty: (k: string, v: string) => { props.set(k, v); } } }, root: { setAttribute: (k: string, v: string) => { attrs.set(k, v); }, removeAttribute: (k: string) => { attrs.delete(k); } } };
  await boot(h.host, page() as unknown as HTMLElement, { ...opts(h), themeTarget }).ready;
  assert.equal(props.get('--in-bg'), '#000002');
  assert.equal(attrs.get('data-scheme'), 'dark');
  fire(info('light'));
  assert.equal(attrs.get('data-scheme'), 'light');
});

const KEEP = 1035000000001;

/** A host whose stored market is a structure, with the grant list `esi`; `paths` holds every ESI path asked and its character. */
async function structureHost(esi: string[]) {
  const h = fakeHost();
  const store = await Store.open(h.host.storage);
  await store.setMarket({ v: 1, kind: 'structure', structureId: KEEP, name: 'Keep', characterId: 90000001 });
  const port = (h.host as unknown as { esi: { get(p: EsiGetParams): Promise<EsiResult> } }).esi;
  const paths: string[] = [];
  (h.host as unknown as { esi: unknown }).esi = { get: async (p: EsiGetParams): Promise<EsiResult> => {
    paths.push(`${p.characterId} ${p.path}`);
    if (p.path !== `/markets/structures/${KEEP}`) return port.get(p);
    const body = MATS.map((t, i) => order({ order_id: 900 + i, type_id: t, price: 9, location_id: KEEP }));
    return { status: 200, body, pages: 1, lastModified: null, etag: null } as unknown as EsiResult;
  } };
  (h.host as unknown as { permissions: unknown }).permissions = { get: async () => ({ granted: { esi } }), request: async () => 'declined' };
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, opts(h)).ready; await flush();
  one(root, 'nav-prices').fire('click'); await flush();
  one(root, 'price-search').value = 'Rifter';
  one(root, 'price-search-go').fire('click'); await flush();
  byT(root, 'search-result').find((x) => x.getAttribute('data-id') === '587')!.fire('click'); await flush(8);
  await h.clock.advance(1_000); await flush(8);
  return { root, paths };
}

const structureReads = (paths: string[]): string => paths.filter((p) => p.includes('/markets/structures/')).join(',');

test('T-U3: boot reads the stored structure market once the host granted the scope, as the signed-in character', async () => {
  const { root, paths } = await structureHost([STRUCTURE_MARKETS_SCOPE]);
  assert.equal(structureReads(paths), `90000001 /markets/structures/${KEEP}`);
  assert.equal((one(root, 'my-market') as unknown as { value: string }).value, `t:${KEEP}`);
  assert.equal(byT(root, 'mm-state').length, 0);
  const trios = root.all().filter((k) => k.getAttribute('class') === 'in-pxline');
  // One trio per material, plus the product's own price row (046be5328); the structure holds orders for the materials only.
  assert.equal(trios.length, MATS.length + 1);
  assert.equal(trios.filter((t) => t.textContent.includes('M9.00')).length, MATS.length, trios.map((t) => t.textContent).join(' | '));
});

test('T-U3: without the live grant boot asks ESI nothing about the structure and shows the consent line', async () => {
  const { root, paths } = await structureHost([]);
  assert.equal(structureReads(paths), '');
  assert.equal(one(root, 'mm-state').getAttribute('data-s'), 'no_scope');
});

test('a stored non-Jita Settings hub feeds the price cache, the Prices page names and the picker', async () => {
  const h = fakeHost();
  const store = await Store.open(h.host.storage);
  await store.setSettings({ hub: 'amarr' });
  const port = (h.host as unknown as { esi: { get(p: EsiGetParams): Promise<EsiResult> } }).esi;
  const paths: string[] = [];
  (h.host as unknown as { esi: unknown }).esi = { get: (p: EsiGetParams): Promise<EsiResult> => { paths.push(p.path); return port.get(p); } };
  const root = page();
  await boot(h.host, root as unknown as HTMLElement, opts(h)).ready; await flush();
  one(root, 'nav-prices').fire('click'); await flush();
  one(root, 'price-search').value = 'Rifter';
  one(root, 'price-search-go').fire('click'); await flush();
  byT(root, 'search-result').find((x) => x.getAttribute('data-id') === '587')!.fire('click'); await flush(8);
  await h.clock.advance(1_000); await flush(8);
  const orders = paths.filter((p) => p.includes('/orders'));
  assert.ok(orders.length > 0 && orders.every((p) => p.startsWith('/markets/10000043/')), orders.join(','));
  assert.match(one(root, 'product').textContent, /prices from Amarr VIII/);
  const sel = one(root, 'my-market') as unknown as { value: string };
  assert.equal(sel.value, 'h:amarr');
  assert.equal(store.getMarket(), null);
});

test('the gateway takes the order-book share from the host version; no version, a failed or an unanswered call keeps the one share of 20', async () => {
  for (const [capabilities, books] of [
    [async () => ({ api: '1.37.0' }), 250], [async () => ({ api: '1.36.0' }), 20], [undefined, 20],
    [async () => { throw new Error('x'); }, 20], [() => new Promise(() => {}), 20],
  ] as const) {
    const h = fakeHost();
    (h.host as unknown as { host: unknown }).host = capabilities === undefined ? undefined : { capabilities };
    const calls: string[] = [];
    (h.host as unknown as { esi: unknown }).esi = { get: (p: { path: string }) => { calls.push(p.path); return Promise.resolve({ status: 200, body: [], pages: 1, lastModified: null, etag: null, expiresAt: h.clock.now() + 300_000, fromCache: false }); } };
    let gw: { get(lane: 3, p: { characterId: number; path: string }): Promise<unknown> } | undefined;
    const mount: typeof mountFacilities = (_r, deps) => { gw = (deps as unknown as { gateway: typeof gw }).gateway; return { ready: Promise.resolve(), refresh: async () => {} }; };
    const root = page();
    await boot(h.host, root as unknown as HTMLElement, { ...opts(h), facilitiesKit: { mount } }).ready; await flush();
    one(root, 'nav-facilities').fire('click'); await flush();
    for (let i = 0; i < 260; i++) void gw!.get(3, { characterId: 1, path: '/markets/10000002/orders' }).catch(() => undefined);
    await h.clock.advance(0);
    assert.equal(calls.length, books);
  }
});
