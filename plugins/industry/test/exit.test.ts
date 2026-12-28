// The exit test: from an empty store, with fake Assets, the real shell opens on Projects (empty state), New project walks
// the real wizard through What, Where, Blueprints, Stock, Build or buy, Who and Review against the real engine, "Create project" stores the
// project in the real Store, and the Projects home shows its card in Planned. Nothing between the click and the card is a stub: wizard plan ->
// wizardCreate -> createFromDraft -> Store -> mountProjects. A fresh shell over the same storage still shows the card.
// Asserts compare strings and attribute values only: never a DOM node with deepEqual (cyclic nodes, the 2026-10-30 OOM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets, blueprintRow, stockRow } from './fakes/assets.js';
import { FakeStorage } from './fakes/storage.js';
import { AS_OF, FakeData, OrdersBook, hubTable } from './fakes/data.js';
import { FakeBroker, FakeClock } from './fakes/esi.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache } from '../src/prices/cache.js';
import type { PriceCell } from '../src/prices/cache.js';
import { createAssetsSource } from '../src/assets/client.js';
import { Store } from '../src/store/store.js';
import { DRAFT_KEY, META_KEY, PROJ_INDEX_KEY } from '../src/store/keys.js';
import { mountShell } from '../src/ui/shell.js';
import type { ShellDeps } from '../src/ui/shell.js';
import { planOnce } from '../src/plan/run.js';
import { STAGE_NAME, ZERO_SKILLS } from '../src/ui/wizard-steps.js';

const ENGINE_HELPER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
const disabled = (e: El): boolean => e.getAttribute('disabled') !== null;
/** Waits for a condition the real engine (a worker thread) settles; fails with the label after `ms`. */
async function until(what: string, ok: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const NOW = Date.parse('2026-12-04T12:00:00Z');
const AVATAR = 11567, AVATAR_BP = 11568, TRITANIUM = 34;
const HANGAR = 60003760, CHAR = 90000001;
/**
 * Every type is priced at about 10 million ISK a unit (10^9 + 7 hundredths, odd on purpose), so the plan is complete and its total
 * (about 1.7e18 hundredths, within int64) is far above 2^53: a trip through a JS number would round it to a multiple of 256, which is
 * then no longer a multiple of UNIT. The cost must reach the Store through strings and bigints only.
 */
const UNIT = 1_000_000_007n;
const cell = (typeId: number): PriceCell => ({ typeId, state: 'estimate', pending: false, estimate: { unit: UNIT, asOf: new Date(NOW - 60_000).toISOString(), hub: 'jita' } });

function assets(): FakeAssets {
  const a = new FakeAssets();
  a.asOf = NOW - 10 * 60_000;
  a.places = [{ placeId: HANGAR, name: 'Jita IV - Moon 4', systemId: 30000142, kind: 'station', holderKinds: ['char'] }];
  a.stock = [stockRow(TRITANIUM, HANGAR, 1_000)];
  a.blueprints = [blueprintRow(AVATAR_BP, HANGAR)];
  return a;
}

type Engine = { dispose(): void } & ShellDeps['engine'] & ShellDeps['wizard']['client'];

/** The real shell over `storage`, with the real engine, the fake Assets and a price cell for every type. */
function shell(storage: FakeStorage, engine: Engine) {
  (globalThis as { document: unknown }).document = doc;
  const clock = new FakeClock(Date.parse(AS_OF) + 60_000);
  const gw = new EsiGateway({ esi: new OrdersBook(clock, new FakeBroker(clock, 0)).port(), clock, timer: clock });
  const cache = new PriceCache({ gateway: gw, data: new FakeData(clock, hubTable({ 34: 4.35 })), clock, timer: clock, characterId: CHAR });
  const fake = assets();
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const legal = doc.createElement('footer'); legal.setAttribute('data-t', 'fc-disclaimer'); root.append(legal);
  let store: Store | null = null;
  const view = mountShell(root as unknown as HTMLElement, {
    openStore: async () => (store = await Store.open(storage, { now: () => NOW })),
    engine, gateway: gw, cache, characterId: CHAR, now: () => new Date(NOW).toISOString(), nowMs: () => NOW, timer: clock,
    wizard: {
      client: engine, assets: createAssetsSource({ call: fake.call }), prices: { cell }, clock: { now: () => NOW }, debounceMs: 0,
      characters: [{ id: CHAR, name: 'Main' }],
    },
  });
  return { root, view, store: () => store!, fake };
}

const stepIs = (root: El, n: number): boolean => byT(root, 'step-body')[0]?.getAttribute('data-id') === String(n);
/** Next, then wait for step `n` to have drawn and finished loading. */
async function nextTo(root: El, n: number): Promise<void> {
  await until(`Next enabled on step ${n - 1}`, () => byT(root, 'next').length === 1 && !disabled(one(root, 'next')));
  one(root, 'next').fire('click', {});
  await until(`step ${n}`, () => stepIs(root, n) && byT(one(root, 'step-body'), 'msg-loading').length === 0);
}

test('exit: from an empty store, New project walks the seven steps against the real engine and "Create project" puts the card in Planned', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient() as { client: Engine };
  try {
    const storage = new FakeStorage();
    const s = shell(storage, client);
    await s.view.ready;

    // The empty first run: Projects is the selected tab and shows its empty state with New project.
    assert.equal(one(s.root, 'panel').getAttribute('data-id'), 'projects');
    assert.equal(one(s.root, 'nav-projects').getAttribute('aria-selected'), 'true');
    assert.equal(text(one(s.root, 'msg-empty')).startsWith('No projects yet'), true);
    assert.equal(byT(s.root, 'project-card').length, 0);
    assert.deepEqual(storage.ownKeys(), [META_KEY], 'the store starts empty: its meta record only');
    one(one(s.root, 'msg-empty'), 'new-project').fire('click', {});
    assert.equal(byT(s.root, 'stepper').length, 1, 'the wizard takes the page');
    assert.equal(byT(s.root, 'nav').length, 0);

    // 1 What: the real engine's search finds the Avatar; the fake Assets names its blueprint.
    await until('step 1', () => stepIs(s.root, 1));
    const search = one(s.root, 'target-search');
    search.value = 'Avatar';
    search.fire('input', {});
    await until('the Avatar row', () => byT(s.root, 'target-row').some((x) => text(x).startsWith('Avatar')));
    byT(s.root, 'target-row').find((x) => text(x).startsWith('Avatar'))!.fire('click', {});

    // 2 Where: no facility saved, so every row names the default facility and nothing blocks.
    await nextTo(s.root, 2);
    await until('the Where rows', () => byT(s.root, 'facility-pick').length > 0);
    assert.equal(byT(s.root, 'can-build').length, 0);

    // 3 Blueprints: the Avatar blueprint is owned (from Assets), the rest are assumed.
    await nextTo(s.root, 3);
    await until('the blueprint rows', () => byT(s.root, 'bp-row').length > 1);
    const avatarBp = byT(s.root, 'bp-row').find((x) => text(x).startsWith('Avatar Blueprint'));
    assert.ok(avatarBp !== undefined, byT(s.root, 'bp-row').map(text).join('|'));
    assert.equal(byT(avatarBp, 'assumed-chip').length, 0, 'the owned blueprint is not assumed');

    // 4 Stock (tick the hangar), 5 Who, 6 Build or buy, 7 Review.
    await nextTo(s.root, 4);
    await until('the stock places', () => byT(s.root, 'stock-place').length === 1);
    byT(s.root, 'stock-place')[0]!.fire('click', {});
    await until('the hangar ticked', () => byT(s.root, 'stock-place')[0]?.getAttribute('aria-checked') === 'true');
    await nextTo(s.root, 5);
    await until('the pilot box', () => byT(s.root, 'pilot-pick').length === 1);
    await nextTo(s.root, 6);
    await nextTo(s.root, 7);
    await until('Create enabled', () => byT(s.root, 'create').length === 1 && !disabled(one(s.root, 'create')) && text(one(s.root, 'create')) === 'Create project');
    assert.equal(byT(s.root, 'msg-error').length, 0, byT(s.root, 'msg-error').map(text).join('|'));
    assert.notEqual(storage.peek(DRAFT_KEY), undefined, 'the walk saved a draft');
    assert.equal(s.store().getProjectIndex().length, 0, 'nothing is created before the click');

    // Create project: the shell comes back on Projects, Planned selected, with the card.
    one(s.root, 'create').fire('click', {});
    await until('the Projects home', () => byT(s.root, 'project-card').length > 0 || byT(s.root, 'msg-error').length > 0);
    assert.equal(byT(s.root, 'msg-error').length, 0, byT(s.root, 'msg-error').map(text).join('|'));
    assert.equal(byT(s.root, 'stepper').length, 0);
    assert.equal(one(s.root, 'nav-projects').getAttribute('aria-selected'), 'true');
    assert.equal(one(s.root, 'tab-planned').getAttribute('aria-selected'), 'true');
    assert.equal(text(one(s.root, 'tab-planned')), 'Planned 1');

    // The index entry and revision 1 the Store holds; the jobs count is checked against an independent plan of the stored input.
    const idx = s.store().getProjectIndex();
    assert.equal(idx.length, 1);
    const entry = idx[0]!;
    const rev = s.store().getRev(entry.id, 1);
    assert.ok(rev !== null, 'revision 1 is stored');
    assert.deepEqual(rev.input.targets, [{ typeId: AVATAR, quantity: 1, goal: 'build' }]);
    assert.deepEqual(rev.input.stockPlaces, [HANGAR]);
    const again = await planOnce(client, { input: rev.input, profiles: [] }, { now: NOW, stock: s.fake.stock, blueprints: s.fake.blueprints, skills: { ...ZERO_SKILLS } });
    const jobs = (again.result as { jobs: unknown[] }).jobs.length;
    assert.ok(jobs > 1, `the Avatar plan has jobs (${jobs})`);
    const sum = entry.summary;
    assert.equal(sum.jobsTotal, jobs);

    const c = one(s.root, 'project-card');
    assert.equal(c.getAttribute('data-id'), entry.id);
    assert.equal(text(one(c, 'card-title')), 'Avatar');
    assert.equal(text(one(c, 'card-qty')), '1 unit');
    assert.equal(text(one(c, 'card-state')), 'Planned');
    assert.equal(one(c, 'card-state').getAttribute('data-s'), 'planned');
    const chips = byT(c, 'card-stage').map(text);
    assert.equal(chips[chips.length - 1], `Delivered 0/${jobs}`);
    assert.equal(chips.includes('Hull assembly 0/1'), true, chips.join('|'));
    assert.deepEqual(chips.slice(0, -1), (sum.stages ?? []).map((x) => `${STAGE_NAME[x.kind]} 0/${x.total}`));
    assert.equal((sum.stages ?? []).reduce((n, x) => n + x.total, 0), jobs, 'the stage chips sum to the jobs');
    assert.equal(c.textContent.includes(`0 of ${jobs} jobs delivered`), true);
    assert.equal(c.textContent.includes('Revision'), false, 'revision 1 shows no Revision text');

    // The cost: above 2^53 hundredths, stored as an exact decimal string, and drawn on the card.
    assert.equal(typeof sum.costTotal, 'string', `a complete plan stores its cost: ${JSON.stringify(sum)}`);
    const cost = BigInt(sum.costTotal!);
    assert.ok(cost > 2n ** 53n, `the total ${sum.costTotal} is above 2^53 hundredths`);
    assert.equal(cost % UNIT, 0n, 'every priced unit costs UNIT exactly: no float rounding on the way');
    assert.equal(JSON.stringify(storage.peek(PROJ_INDEX_KEY)).includes(`"costTotal":"${sum.costTotal}"`), true,
      'the stored bytes hold the exact decimal string');
    assert.match(text(one(c, 'card-cost')), /^[\d.,]+ B ISK$/);

    // The draft is gone, in the Store and in the host storage.
    assert.equal(s.store().getDraft(), null);
    assert.equal(storage.peek(DRAFT_KEY), undefined);

    // A fresh shell over the same storage: Projects opens on Active (no linked job), Planned holds the same card.
    const again2 = shell(storage, client);
    await again2.view.ready;
    assert.equal(one(again2.root, 'nav-projects').getAttribute('aria-selected'), 'true');
    assert.equal(byT(again2.root, 'msg-empty').filter((x) => text(x).startsWith('No projects yet')).length, 0);
    assert.equal(text(one(again2.root, 'tab-planned')), 'Planned 1');
    one(again2.root, 'tab-planned').fire('click', {});
    const c2 = one(again2.root, 'project-card');
    assert.equal(c2.getAttribute('data-id'), entry.id);
    assert.equal(text(one(c2, 'card-title')), 'Avatar');
    assert.deepEqual(byT(c2, 'card-stage').map(text), chips);
    assert.equal(text(one(c2, 'card-cost')), text(one(c, 'card-cost')));
    assert.equal(again2.store().getDraft(), null, 'no draft is offered again');
  } finally {
    client.dispose();
  }
});
