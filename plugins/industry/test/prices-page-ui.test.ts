// The Prices page as the board draws it: item cells, the price trio line, the header with the my-market picker, the market state
// banners and the structure-market consent. Asserts compare strings and attribute values only: never a DOM node with deepEqual.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { doc, mount, moveFocus } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { AS_OF, FakeData, OrdersBook, depthFile, hubTable, order } from './fakes/data.js';
import { FakeStorage } from './fakes/storage.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache } from '../src/prices/cache.js';
import { STRUCTURE_MARKETS_SCOPE, StructureMarkets } from '../src/prices/structure.js';
import { Store } from '../src/store/store.js';
import { MARKET_KEY, facKey } from '../src/store/keys.js';
import type { FacilityProfile, MyMarket } from '../src/store/schema.js';
import { mountPrices } from '../src/ui/prices.js';
import { mountDefaults } from '../src/ui/defaults-panel.js';
import type { DefaultsDeps } from '../src/ui/defaults-panel.js';
import type { ProjectPrices } from '../src/ui/prices.js';
import type { StoredBasis, StoredBasisV2 } from '../src/prices/basis.js';
import { haulText } from '../src/ui/assume-rows.js';
import { hubOf } from '../src/prices/hubs.js';
import { basisOf, homeOf, storedBasis } from '../src/prices/basis.js';
import { nameOf } from '../src/ui/market.js';

const T0 = Date.parse(AS_OF) + 60_000;
const CHAR = 90000001, ALT = 90000002;
const TRIT = 34, PYE = 35, HURRICANE = 641;
const KEEP = 1035000007946;
const SYSTEM = 30000142, CONSTELLATION = 20000020, REGION = 10000099;
const STATION = 60012345, FAC_N = '01930000-0000-7000-8000-00000000000b';
const PLANT = 60003760, ACADEMY = 60003761, AMARR_SYSTEM = 30002187, EMPEROR = 60008494;
/** The stations of the fake universe: SYSTEM is Jita, AMARR_SYSTEM is Amarr, as in the bundled system list. */
const SYSTEM_STATIONS: Record<number, number[]> = { [SYSTEM]: [PLANT, ACADEMY], [AMARR_SYSTEM]: [EMPEROR] };
const STATION_NAMES: Record<number, string> = { [PLANT]: 'Jita IV - Plant', [ACADEMY]: 'Jita V - Academy', [EMPEROR]: 'Amarr Emperor Academy' };
const NAMES: Record<number, string> = { [TRIT]: 'Tritanium', [PYE]: 'Pyerite', [HURRICANE]: 'Hurricane' };

/** Units one run makes (the recipe's `outputs`); null: the fake recipe carries no outputs, as most tests have it. */
let perRun: number | null = null;

const engine = {
  async search() { return [{ typeId: HURRICANE, name: 'Hurricane', group: 'Combat Battlecruiser' }]; },
  async recipe(p: { typeId: number }) {
    if (p.typeId === HURRICANE) return { name: 'Hurricane', activities: [{ activity: 1, inputs: [{ typeId: TRIT, quantity: 1000 }, { typeId: PYE, quantity: 500 }], ...(perRun !== null ? { outputs: [{ typeId: HURRICANE, quantity: perRun }] } : {}) }] };
    return { name: NAMES[p.typeId], activities: [] };
  },
};

interface Opts {
  /** The page's (Settings) hub; absent is Jita. */
  hub?: 'amarr';
  /** The project this page prices: the picker and the re-price dialog. */
  project?: ProjectPrices;
  /** The Home a project page shows read-only (the project's priceBasis.home); the stored market key is separate. */
  home?: MyMarket;
  /** The same, read again at each draw: a Home that moves with the project's re-prices. */
  homeNow?: () => MyMarket | null;
  market?: MyMarket; depth?: unknown; facilities?: FacilityProfile[]; granted?: string[]; answer?: 'granted' | 'declined' | 'throws';
  chars?: { id: number; name: string }[]; structureStatus?: number; structureName?: string;
  /** The structure name read (/universe/structures) throws, as a host whose RPC is lost does. */
  nameThrows?: boolean;
  /** A schema-1 store whose schema-moving meta write the host refuses (`unavailable`) while `metaFails.on` holds. */
  metaFails?: { on: boolean };
  /** The recipe read throws, so an opened product lands in the error state. */
  recipeFails?: boolean;
  /** The recipe read waits for this promise: a product load held in flight. */
  recipeGate?: Promise<void>;
  /** The searched product's own price: hub sell (null: no hub price) and an optional sell order at the Jita region (price in ISK). */
  product?: { hub: number | null; order?: number };
  /** Pyerite has no price: a partial materials total. */
  noPye?: boolean;
  /** Units one run of the recipe makes (outputs[].quantity); absent: the recipe carries no outputs. */
  perRun?: number;
}

async function rig(o: Opts = {}) {
  perRun = o.perRun ?? null;
  (globalThis as { document: unknown }).document = doc;
  doc.activeElement = null;
  const clock = new FakeClock(T0);
  const broker = new FakeBroker(clock, 0);
  const book = new OrdersBook(clock, broker);
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  if (!o.noPye) book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
  if (o.product?.order !== undefined) book.set(HURRICANE, [[order({ order_id: 3, type_id: HURRICANE, price: o.product.order, volume_remain: 5 })]]);
  const base = book.port();
  /** `refresh` and `permissionsRead` hold the roster read and the permission read while a test sets them. */
  const state: { structureStatus: number; refresh?: () => Promise<void>; permissionsRead?: Promise<void> } = { structureStatus: o.structureStatus ?? 200 };
  /** Per path: a status in place of 200, and a promise the answer waits for. `stations` replaces a system's station list. */
  const universe = { fail: new Map<string, number>(), gate: new Map<string, Promise<void>>(), stations: new Map<number, number[]>() };
  const seen: string[] = [];
  const esi = {
    get: async (p: EsiGetParams): Promise<EsiResult> => {
      seen.push(`${p.characterId}:${p.path}`);
      const r = await base.get(p);
      if (p.path.startsWith('/markets/structures/')) {
        const id = Number(p.path.split('/')[3]);
        return { ...r, status: state.structureStatus, pages: 1, expiresAt: clock.now() + 300_000,
          body: [{ type_id: TRIT, location_id: id, is_buy_order: false, price: 5.5, volume_remain: 100000, order_id: 9 }] };
      }
      if (p.path === `/universe/structures/${KEEP}` && o.nameThrows) throw new Error('rpc lost');
      if (p.path === `/universe/structures/${KEEP}`) return { ...r, status: 200, body: { type_id: 35833, solar_system_id: SYSTEM, name: o.structureName ?? '' } };
      await universe.gate.get(p.path);
      const failed = universe.fail.get(p.path);
      if (failed !== undefined) return { ...r, status: failed, body: null };
      const system = Number(/^\/universe\/systems\/(\d+)$/.exec(p.path)?.[1]);
      if (SYSTEM_STATIONS[system]) return { ...r, status: 200, body: { constellation_id: CONSTELLATION, security_status: 0.9, stations: universe.stations.get(system) ?? SYSTEM_STATIONS[system] } };
      const station = Number(/^\/universe\/stations\/(\d+)$/.exec(p.path)?.[1]);
      if (STATION_NAMES[station]) return { ...r, status: 200, body: { name: STATION_NAMES[station] } };
      if (p.path === `/universe/constellations/${CONSTELLATION}`) return { ...r, status: 200, body: { region_id: REGION } };
      return r;
    },
  };
  const gateway = new EsiGateway({ esi, clock, timer: clock });
  const data = new FakeData(clock, hubTable({ [TRIT]: 4.35, [PYE]: o.noPye ? null : 12.5, ...(o.product ? { [HURRICANE]: o.product.hub } as Record<number, number | null> : {}) }), 0);
  data.depth = o.depth;
  const cache = new PriceCache({ gateway, data, clock, timer: clock, characterId: CHAR });
  let store: Store;
  if (o.metaFails) {
    const fails = o.metaFails;
    const inner = new FakeStorage({ initial: {
      meta: { schema: 1, createdAt: '2026-12-01T00:00:00.000Z', quotaBytesSeen: 0 },
      ...Object.fromEntries((o.facilities ?? []).map((f) => [facKey(f.id), f])), ...(o.market ? { [MARKET_KEY]: o.market } : {}),
    } });
    store = await Store.open({
      get: (p: { key: string }) => inner.get(p), delete: (p: { key: string }) => inner.delete(p), keys: () => inner.keys(),
      set: (p: { key: string; value: unknown }) => (fails.on && p.key === 'meta'
        ? Promise.reject(Object.assign(new Error('storage is not writable'), { code: 'unavailable' })) : inner.set(p)),
    } as never);
  } else {
    store = await Store.open(new FakeStorage());
    for (const f of o.facilities ?? []) await store.putFacility(f);
    if (o.market) await store.setMarket(o.market);
  }
  const chars = o.chars ?? [{ id: CHAR, name: 'Pilot' }];
  const asks: { esi: string[]; storedAtAsk: MyMarket | null }[] = [];
  const perm = { granted: o.granted ?? [], answer: o.answer ?? 'granted' };
  /** The calls that would put the host's question: it answers a held grant at once (host permissionsmethods.ts). */
  const questions: string[][] = [];
  const permissions = {
    get: async () => { await state.permissionsRead; return { granted: { esi: [...perm.granted] }, declined: {} }; },
    request: async (p: { esi?: string[] }) => {
      asks.push({ esi: [...(p.esi ?? [])], storedAtAsk: store.getMarket() });
      if (perm.answer === 'throws') throw Object.assign(new Error('no user gesture'), { code: 'not_permitted' });
      if ((p.esi ?? []).every((x) => perm.granted.includes(x))) return 'granted';
      questions.push([...(p.esi ?? [])]);
      if (perm.answer === 'granted') perm.granted.push(...(p.esi ?? []));
      return perm.answer;
    },
  };
  const structures = new StructureMarkets({ gateway, clock, granted: async () => perm.granted.includes(STRUCTURE_MARKETS_SCOPE), characters: () => chars.map((c) => c.id) });
  const root = mount(doc.createElement('div')); root.setAttribute('class', 'in');
  const view = mountPrices(root as unknown as HTMLElement, {
    engine: o.recipeFails ? { ...engine, recipe: async () => { throw new Error('recipe lost'); } }
      : o.recipeGate ? { ...engine, recipe: async (p: { typeId: number }) => { await o.recipeGate; return engine.recipe(p); } } : engine, cache, nowMs: clock.now, timer: clock, store, structures, gateway,
    permissions: permissions as never,
    characters: { list: () => chars, refresh: async () => { await state.refresh?.(); } },
    ...(o.project ? { project: o.project } : {}),
    // A project page always arrives with the read-only Home from the Track pages; without a Home the project names none.
    ...(o.project ? { readOnly: { id: 'project', market: () => null, pointer: 'Change for this project in Assumptions' } } : {}),
    ...(o.homeNow ? { readOnly: { id: 'project', market: o.homeNow, pointer: 'Change for this project in Assumptions' } } : {}),
    ...(o.home ? { readOnly: { id: 'project', market: () => o.home!, pointer: 'Change for this project in Assumptions' } } : {}),
    ...(o.hub ? { hub: o.hub } : {}),
  });
  return { clock, broker, book, data, cache, store, structures, root, view, seen, asks, questions, perm, state, chars, universe };
}
type Rig = Awaited<ReturnType<typeof rig>>;

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const row = (root: El, id: number): El => byT(root, 'material-row').find((r) => r.getAttribute('data-id') === String(id))!.parent!;
const shape = (e: El): string => `${e.tag}${e.className ? `.${e.className.split(/\s+/).join('.')}` : ''}${e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : ''}`;
const kids = (e: El): string[] => e.kids.map(shape);
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const land = async (r: Rig): Promise<void> => { await flush(); await r.clock.advance(1_000); await settle(); await flush(); };

async function search(r: Rig): Promise<void> {
  one(r.root, 'price-search').value = 'hurr';
  one(r.root, 'price-search-go').fire('click');
  await flush();
}
async function open(r: Rig): Promise<void> {
  await search(r);
  one(r.root, 'search-result').fire('click');
  await land(r);
}
const banner = (r: Rig): string => { const s = byT(r.root, 'mm-state'); return s.length === 0 ? '' : `${s[0]!.getAttribute('data-s')}: ${s[0]!.kids[0]!.textContent}`; };
const mine = (r: Rig, id: number): string => one(row(r.root, id), 'px-mine').textContent;
const structureCalls = (r: Rig): string[] => r.seen.filter((s) => s.includes('/markets/structures/'));
const structureMarket: MyMarket = { v: 1, kind: 'structure', structureId: KEEP, name: 'Keepstar', characterId: CHAR };

// ---- 5.1 search hits ------------------------------------------------------------------------------------------------------------------

test('search hits are a thumb and name button with a sibling copy button, with no listbox or combobox semantics', async () => {
  const r = await rig();
  await search(r);
  const list = one(r.root, 'search-results');
  assert.deepEqual(kids(list), ['span.in-item[item]']);
  assert.deepEqual(kids(list.kids[0]!), ['button.in-hit[search-result]', 'button.in-copy-name[copy-name]']);
  const hit = one(r.root, 'search-result');
  assert.equal(hit.type, 'button');
  assert.equal(hit.getAttribute('data-id'), String(HURRICANE));
  assert.deepEqual(kids(hit), ['span.in-thumb[item-ico]', 'span.in-name', 'span.in-dim.in-mono']);
  assert.equal(one(list, 'copy-name').getAttribute('aria-label'), 'Copy Hurricane');
  for (const sel of ['[role="listbox"]', '[role="option"]', '[role="combobox"]', '[aria-expanded]', '[aria-selected]']) {
    assert.equal(r.root.querySelectorAll(sel).length, 0, sel);
  }
});

test('keyboard focus on a hit and on its copy button survives the age tick redraw', async () => {
  const r = await rig();
  await search(r);
  for (const t of ['search-result', 'copy-name']) {
    one(r.root, t).focus();
    await r.clock.advance(30_000);
    assert.ok(doc.activeElement === one(r.root, t), `${t} keeps focus`);
  }
});

// ---- rows -----------------------------------------------------------------------------------------------------------------------------

test('a material row is an item cell with copy, and the price trio has its own line under it', async () => {
  const r = await rig({ market: { v: 1, kind: 'hub', hub: 'jita' } });
  await open(r);
  const trit = row(r.root, TRIT);
  assert.deepEqual(kids(trit), ['div.in-cols.in-prp[material-row]', 'div.in-pxline']);
  assert.equal(shape(trit.kids[0]!.kids[0]!), 'span.in-item[item]');
  assert.deepEqual(kids(trit.kids[0]!.kids[0]!), ['span.in-thumb[item-ico]', 'span.in-name[mat-name]', 'button.in-copy-name[copy-name]']);
  assert.deepEqual(kids(trit.kids[1]!), ['span.in-pxw']);
  assert.equal(one(trit, 'px-sell').textContent, 'S4.40');
  assert.equal(mine(r, TRIT), 'M4.40 ×10', 'a stored hub is my market: its depth');
});

test('with no stored market my market is the Settings hub: the trio has its M value', async () => {
  const r = await rig();
  await open(r);
  assert.equal(mine(r, TRIT), 'M4.40 \u00d710');
  assert.equal(one(row(r.root, TRIT), 'px-sell').textContent, 'S4.40');
});

test('focus on a row\'s trio and copy button survives redraws', async () => {
  const r = await rig();
  await open(r);
  for (const t of ['px', 'copy-name']) {
    one(row(r.root, PYE), t).focus();
    await r.clock.advance(30_000);
    assert.ok(doc.activeElement === one(row(r.root, PYE), t), `${t} keeps focus`);
  }
});

// ---- header ---------------------------------------------------------------------------------------------------------------------------

// ---- structure markets ------------------------------------------------------------------------------------------------------------------

test('without the grant nothing is requested and the banner offers it', async () => {
  const r = await rig({ market: structureMarket });
  await open(r);
  assert.equal(structureCalls(r).length, 0);
  assert.equal(r.asks.length, 0, 'a view never asks by itself');
  assert.equal(banner(r), 'no_scope: Reading this structure market needs your permission.');
});

test('a 403 names the character refused; ticks do not ask again; Refresh asks only after the block', async () => {
  const r = await rig({ market: { ...structureMarket, characterId: ALT }, granted: [STRUCTURE_MARKETS_SCOPE], structureStatus: 403,
    chars: [{ id: CHAR, name: 'Pilot' }, { id: ALT, name: 'Hauler' }] });
  await open(r);
  assert.equal(banner(r), 'no_access: No market access at this structure for Pilot.');
  assert.equal(structureCalls(r).length, 1);
  await r.clock.advance(120_000);
  await settle();
  assert.equal(structureCalls(r).length, 1, 'no listener and no tick requests');
  one(r.root, 'price-refresh').fire('click');
  await land(r);
  assert.equal(structureCalls(r).length, 2, 'the next character is tried on demand');
  assert.equal(banner(r), 'no_access: No market access at this structure for Hauler.');
  one(r.root, 'price-refresh').fire('click');
  await land(r);
  assert.equal(structureCalls(r).length, 2, 'both blocked: a wait');
});

test('Refresh takes a newer order-book file for the hub and my market; time alone does not', async () => {
  const file = (hub: number, amarr: number, asOf: number): unknown => depthFile([TRIT, PYE, HURRICANE].flatMap((t) => [
    order({ order_id: t * 10, type_id: t, price: hub, volume_remain: 1_000_000 }), order({ order_id: t * 10 + 1, type_id: t, price: amarr, volume_remain: 1_000_000, location_id: 60008494 })]),
  { asOf, nextBuildAt: Date.parse(AS_OF), hubs: ['jita', 'amarr'] });
  const r = await rig({ market: { v: 1, kind: 'hub', hub: 'amarr' }, depth: file(6, 7, Date.parse(AS_OF) - 60_000) });
  await open(r);
  const shown = (): string[] => [String(r.cache.cell(TRIT)?.depth?.ladder[0]?.price), mine(r, TRIT)];
  const first = shown();
  assert.match(first.join('|'), /^600\|M7\.00/);
  r.data.depth = file(8, 9, Date.parse(AS_OF) + 30_000);
  await r.clock.advance(120_000);
  await land(r);
  assert.deepEqual(shown(), first, 'time alone takes no newer file');
  one(r.root, 'price-refresh').fire('click');
  await land(r);
  assert.match(shown().join('|'), /^800\|M9\.00/);
  assert.equal(r.broker.calls.filter((c) => c.path.endsWith('/orders')).length, 0, 'no order call');
});

test('gone and too large say so', async () => {
  const r = await rig({ market: structureMarket, granted: [STRUCTURE_MARKETS_SCOPE], structureStatus: 404 });
  await open(r);
  assert.equal(banner(r), 'gone: Structure not found. Check the ID or pick another market.');
});

test('a structure stored for a character that signed out is read by the characters signed in now', async () => {
  const r = await rig({ market: { ...structureMarket, characterId: 90000003 }, granted: [STRUCTURE_MARKETS_SCOPE],
    chars: [{ id: CHAR, name: 'Pilot' }, { id: ALT, name: 'Hauler' }] });
  await open(r);
  assert.deepEqual(structureCalls(r), [`${CHAR}:/markets/structures/${KEEP}`]);
  assert.equal(banner(r), '');
  assert.equal(mine(r, TRIT), 'M5.50 ×100k');
});

test('a product load that lands after dispose asks for no prices and no demand', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const r = await rig({ recipeGate: gate });
  const asked: string[] = [];
  const request = r.cache.request.bind(r.cache);
  r.cache.request = ((ids: number[]) => { asked.push('request'); return request(ids); }) as never;
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push('market'); return requestMarket(m, ids); }) as never;
  await search(r);
  one(r.root, 'search-result').fire('click');
  await flush();
  r.view.dispose();
  const seenBefore = r.seen.length;
  release();
  await land(r);
  assert.deepEqual(asked, [], 'no hub read and no market demand for a page that is gone');
  assert.equal(r.seen.length, seenBefore, 'no ESI call after dispose');
});

test('dispose stops the redraws', async () => {
  const r = await rig();
  await open(r);
  const before = row(r.root, TRIT);
  r.view.dispose();
  await r.clock.advance(120_000);
  assert.ok(row(r.root, TRIT) === before);
});

// ---- The project Prices tab re-prices the project at another basis, after asking.

function projectRig(basis: StoredBasis | undefined) {
  const calls: (StoredBasis | undefined)[] = [];
  let answer: { ok: true } | { ok: false; message: string } = { ok: true };
  const project: ProjectPrices = { basis, reprice: async (b) => { calls.push(b); return answer; } };
  return { project, calls, fail: (message: string) => { answer = { ok: false, message }; } };
}

const tagsOf = (e: El, tag: string): El[] => e.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...tagsOf(k, tag)]);

const picked = (r: Rig): string => one(r.root, 'price-basis-pick').value;
/** The label of the pressed side of a v2 project's Prices toggle. */
const pressed = (r: Rig): string => one(r.root, 'price-basis').kids.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent).join('|');
const sideBtn = (r: Rig, label: string): El => one(r.root, 'price-basis').kids.find((b) => b.textContent === label)!;
/** One row of the Assumptions block by its id. */
const arow = (r: Rig, id: string): El => byT(r.root, 'assume-row').find((x) => x.getAttribute('data-id') === id)!;

async function choosePrice(r: Rig, side: string): Promise<void> {
  const sel = one(r.root, 'price-basis-pick');
  sel.value = side;
  sel.fire('change');
  await flush();
}

test('X1: without a project the page has no picker and no dialog', async () => {
  const r = await rig();
  assert.equal(byT(r.root, 'price-basis-pick').length, 0);
  assert.equal(byT(r.root, 'price-basis').length, 0);
  assert.equal(byT(r.root, 'assumptions').length, 0);
  assert.equal(byT(r.root, 'reprice-dialog').length, 0);
});

test('X1: the picker shows the basis the project holds, in the Prices row of Assumptions', async () => {
  const p = projectRig({ v: 1, side: 'buy', hub: 'jita' });
  const r = await rig({ project: p.project });
  assert.equal(picked(r), 'buy');
  assert.deepEqual(one(r.root, 'price-basis-pick').kids.map((o) => `${o.getAttribute('value')}=${o.textContent}${o.getAttribute('disabled') !== null ? ' (off)' : ''}`),
    ['sell=Jita sell', 'buy=Jita buy', 'market=My market (set one on Projects › Defaults) (off)']);
  assert.equal(byT(r.root, 'basis-line').length, 0, 'the old line is gone');
  assert.equal(one(one(r.root, 'assumptions'), 'price-basis-pick').getAttribute('aria-label'), 'Price basis');
  assert.equal(arow(r, 'prices').kids.at(-1)!.kids.length, 0, 'a v1 project has an empty mark');
  assert.equal(byT(r.root, 'reprice-dialog').length, 0);
  const q = projectRig(undefined);
  assert.equal(picked(await rig({ project: q.project })), 'sell');
});

test('X1: a change opens the dialog and writes nothing; cancel puts the picker back', async () => {
  const p = projectRig(undefined);
  const r = await rig({ project: p.project });
  await choosePrice(r, 'buy');
  assert.equal(one(r.root, 'reprice-dialog').getAttribute('role'), 'dialog');
  assert.equal(one(r.root, 'reprice-dialog').kids.find((k) => k.tag === 'h3')!.textContent, 'Re-price this project at Jita buy?');
  assert.equal(one(r.root, 'reprice-cancel').textContent, 'Keep Jita sell');
  assert.equal(one(r.root, 'reprice-confirm').getAttribute('data-pri'), '1');
  assert.equal(picked(r), 'buy', 'the picker behind the dialog shows the new choice');
  assert.equal(p.calls.length, 0, 'nothing is written before the owner confirms');
  one(r.root, 'reprice-cancel').fire('click');
  await flush();
  assert.equal(byT(r.root, 'reprice-dialog').length, 0);
  assert.equal(picked(r), 'sell');
  assert.equal(p.calls.length, 0);
});

test('X1: confirm calls reprice with the new basis once, and the picker keeps it', async () => {
  const p = projectRig(undefined);
  const r = await rig({ project: p.project });
  await choosePrice(r, 'buy');
  one(r.root, 'reprice-confirm').fire('click');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(p.calls.length, 1, 'a second click while it runs does nothing');
  assert.equal(JSON.stringify(p.calls[0]), JSON.stringify({ v: 1, side: 'buy', hub: 'jita' }));
  assert.equal(byT(r.root, 'reprice-dialog').length, 0);
  assert.equal(picked(r), 'buy');
  await choosePrice(r, 'sell');
  assert.equal(one(r.root, 'reprice-cancel').textContent, 'Keep Jita buy');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[1], undefined, 'hub sell is stored as absent');
});

test('X1 (T10 fix): with the page\'s hub Amarr and no project basis, a switch to buy re-prices at Amarr buy', async () => {
  const p = projectRig(undefined);
  const r = await rig({ project: p.project, hub: 'amarr' });
  await choosePrice(r, 'buy');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(p.calls.length, 1);
  assert.equal(JSON.stringify(p.calls[0]), JSON.stringify({ v: 1, side: 'buy', hub: 'amarr' }));
});

test('X1: a refused re-price says why and puts the picker back at the held basis', async () => {
  const p = projectRig(undefined);
  p.fail('Re-pricing would change the jobs of this project, so nothing was changed. Re-plan the project instead.');
  const r = await rig({ project: p.project });
  await choosePrice(r, 'buy');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(byT(r.root, 'reprice-dialog').length, 0);
  assert.equal(picked(r), 'sell');
  assert.ok(r.root.querySelectorAll('[role="status"]').some((n) => n.textContent.startsWith('Re-pricing would change the jobs')));
});

test('X1: a rejected re-price shows its error, unlocks the picker and lets the owner try again', async () => {
  const p = projectRig(undefined);
  let boom = true;
  const project: ProjectPrices = { basis: undefined, reprice: async (b) => { if (boom) throw new Error('The store is busy.'); return p.project.reprice(b); } };
  const r = await rig({ project });
  await choosePrice(r, 'buy');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(byT(r.root, 'reprice-dialog').length, 0);
  assert.equal(picked(r), 'sell');
  assert.equal(one(r.root, 'price-basis-pick').getAttribute('disabled'), null, 'the picker is not left locked');
  assert.ok(r.root.querySelectorAll('[role="status"]').some((n) => n.textContent === 'The store is busy.'));
  boom = false;
  await choosePrice(r, 'buy');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(p.calls.length, 1, 'a second try goes through');
});

// ---- A v2 project keeps Home, haul and the default markers across side switches, and a switch shows before and after with Undo.

const V2_HELD: StoredBasis = {
  v: 2, side: 'sell', hub: 'jita', home: { v: 1, kind: 'hub', hub: 'amarr' } as never,
  haul: { rateH: 100_000, feeE4: 100, maxM3E4: 3_000_000, minRewardH: 5_000 }, from: { side: true, home: false, haul: false },
};
/** A project whose head total moves with each re-price, as the head revision's summary does; `totals` is what each next revision holds (hundredths). */

function totalRig(basis: StoredBasis | undefined, totals: bigint[]) {
  const calls: (StoredBasis | undefined)[] = [];
  let now: bigint | null = totals[0] ?? null;
  const left = totals.slice(1);
  const project: ProjectPrices = {
    basis, total: () => now,
    reprice: async (b) => { calls.push(b); if (left.length > 0) now = left.shift()!; return { ok: true }; },
  };
  return { project, calls };
}

/** A v2 project re-prices at once: a click on the other side of the toggle, no dialog. */
const confirm = async (r: Rig, side: string): Promise<void> => {
  sideBtn(r, side === 'buy' ? 'Jita buy' : 'Jita sell').fire('click');
  await flush();
};

test('T10: a v2 project offers Jita sell and Jita buy only, as a toggle', async () => {
  const p = projectRig(V2_HELD);
  const r = await rig({ project: { ...p.project, market: { basis: { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'jita' } as never }, name: 'Jita' } } });
  const tg = one(r.root, 'price-basis');
  assert.equal(`${tg.tag}.${tg.className}`, 'span.in-toggle');
  assert.equal(tg.getAttribute('role'), 'group');
  assert.deepEqual(tg.kids.map((b) => `${b.tag}:${b.textContent}:${b.getAttribute('aria-pressed')}`), ['button:Jita sell:true', 'button:Jita buy:false']);
  assert.equal(byT(r.root, 'price-basis-pick').length, 0);
  assert.equal(pressed(r), 'Jita sell');
  const v1 = projectRig({ v: 1, side: 'buy', hub: 'jita' });
  assert.equal(one((await rig({ project: v1.project })).root, 'price-basis-pick').kids.length, 3, 'a v1 project keeps My market');
});

test('T10: sell, buy, sell keeps haul and home', async () => {
  const p = totalRig(V2_HELD, [1300n, 1200n, 1300n, 1200n]);
  const r = await rig({ project: p.project });
  await confirm(r, 'buy');
  await confirm(r, 'sell');
  await confirm(r, 'buy');
  assert.equal(p.calls.length, 3);
  assert.deepEqual(p.calls.map((c) => (c as { side: string }).side), ['buy', 'sell', 'buy']);
  const { side: _a, ...first } = p.calls[0] as Extract<StoredBasis, { v: 2 }>;
  const { side: _b, ...last } = p.calls[2] as Extract<StoredBasis, { v: 2 }>;
  const { side: _c, ...held } = V2_HELD as Extract<StoredBasis, { v: 2 }>;
  assert.deepEqual(last, first);
  assert.equal(first.from.side, false, 'a side the project chose is no longer from the defaults');
  assert.deepEqual({ ...first, from: { ...first.from, side: held.from.side } }, held, 'only the side moved: Home and haul are the project\'s');
});

test('T10: switching side shows before to after and Undo restores the previous total', async () => {
  const p = totalRig(V2_HELD, [1300n, 1200n, 1300n]);
  const r = await rig({ project: p.project });
  assert.equal(byT(r.root, 'basis-change').length, 0);
  await confirm(r, 'buy');
  const n = one(r.root, 'basis-change');
  assert.equal(n.getAttribute('role'), 'status');
  assert.equal(tagsOf(n, 'span')[0]!.textContent, 'Prices: Jita sell \u2192 Jita buy \u00b7 Total 13 ISK \u2192 12 ISK');
  assert.equal(n.getAttribute('aria-label'), 'Prices: Jita sell \u2192 Jita buy \u00b7 Total 13 ISK \u2192 12 ISK \u00b7 Undo');
  assert.equal(n.parent!.getAttribute('data-id'), 'prices', 'the note sits in the row it changed');
  one(r.root, 'change-undo').fire('click');
  await flush();
  assert.equal(p.calls.length, 2, 'the Undo is one more re-price');
  assert.deepEqual(p.calls[1], V2_HELD, 'it sends the previous basis whole');
  assert.equal(pressed(r), 'Jita sell');
  assert.equal(byT(r.root, 'basis-change').length, 0, 'an Undo writes no new note');
  assert.equal(p.project.total!(), 1300n, 'the total is the previous one again');
});

test('T10: an Undo the store refuses shows the refusal and keeps the note off', async () => {
  const p = totalRig(V2_HELD, [1300n, 1200n]);
  let refuse = false;
  const project: ProjectPrices = { ...p.project, reprice: async (b) => (refuse ? { ok: false, message: 'Re-pricing would change the jobs of this project.' } : p.project.reprice(b)) };
  const r = await rig({ project });
  await confirm(r, 'buy');
  refuse = true;
  one(r.root, 'change-undo').fire('click');
  await flush();
  assert.ok(r.root.querySelectorAll('[role="status"]').some((n) => n.textContent.startsWith('Re-pricing would change the jobs')));
  assert.equal(pressed(r), 'Jita buy', 'the project still holds buy');
});

test('R1: under a My market basis a row whose market read failed says my market could not be read, not "not read yet"', async () => {
  const mk: MyMarket = { v: 1, kind: 'station', stationId: EMPEROR, systemId: AMARR_SYSTEM, regionId: REGION, name: 'Amarr Emperor Academy - Trade Hub' };
  const basis: StoredBasis = { v: 1, side: 'market', hub: 'jita', market: mk };
  const p = projectRig(basis);
  const r = await rig({ project: { ...p.project, market: { basis, name: mk.name } } });
  r.book.regionStatus.set(`${REGION}:${TRIT}`, 500);
  r.book.set(PYE, [[]], REGION);
  await open(r);
  for (let i = 0; i < 10; i++) await land(r);
  const src = one(row(r.root, TRIT), 'mat-source').textContent;
  assert.equal(src, 'Jita sell, my market could not be read');
});

test('X1: with a market the My market option is on and stores the market', async () => {
  const mk: StoredBasis = { v: 1, side: 'market', hub: 'jita', market: { v: 1, kind: 'hub', hub: 'jita' } as never };
  const p = projectRig(undefined);
  const r = await rig({ project: { ...p.project, market: { basis: mk, name: 'Jita' } } });
  const opt = one(r.root, 'price-basis-pick').kids.find((o) => o.getAttribute('value') === 'market')!;
  assert.equal(opt.getAttribute('disabled'), null);
  await choosePrice(r, 'market');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(p.calls[0], mk);
});

test('R1: under a My market basis the rows price from the market ladder first and Jita sell for the rest, name the source, and the header follows', async () => {
  const mk: MyMarket = { v: 1, kind: 'station', stationId: EMPEROR, systemId: AMARR_SYSTEM, regionId: REGION, name: 'Amarr Emperor Academy - Trade Hub' };
  const basis: StoredBasis = { v: 1, side: 'market', hub: 'jita', market: mk };
  const p = projectRig(basis);
  const r = await rig({ project: { ...p.project, market: { basis, name: mk.name } } });
  // My market sells 600 Tritanium at 4.00 and no Pyerite: 400 Tritanium and all 500 Pyerite come from Jita sell (4.40 and 12.60).
  r.book.set(TRIT, [[order({ order_id: 7, type_id: TRIT, price: 4.0, volume_remain: 600, location_id: EMPEROR })]], REGION);
  r.book.set(PYE, [[]], REGION);
  await open(r);
  await land(r);
  const cells = (id: number): string => ['mat-unit', 'mat-total', 'mat-source'].map((t) => one(row(r.root, id), t).textContent).join(' | ');
  assert.equal(cells(TRIT), '4.16 | 4,160.00 | Amarr Emperor Academy, rest at Jita sell', 'UNIT is the average fill (LINE / QUANTITY)');
  assert.equal(cells(PYE), '12.60 | 6,300.00 | Jita sell');
  assert.equal(one(r.root, 'total-amount').textContent, '10,460.00 ISK');
  assert.ok(one(r.root, 'product').textContent.includes('prices from Amarr Emperor Academy, then Jita 4-4'), one(r.root, 'product').textContent);
  // Under hub sell the same page keeps the hub numbers and the hub header.
  const q = await rig({ project: projectRig(undefined).project });
  await open(q);
  assert.equal(one(row(q.root, TRIT), 'mat-total').textContent, '4,400.00');
  assert.ok(one(q.root, 'product').textContent.includes('prices from Jita 4-4'));
});

// UNIT times QUANTITY is LINE TOTAL. UNIT is the average fill of the line; the best price stays in the S/B/M line.

const hundredths = (s: string): bigint => BigInt(s.replace(/[^0-9]/g, ''));

function unitTimesQty(root: El, id: number): { unit: bigint; qty: bigint; line: bigint } {
  const r = row(root, id);
  return { unit: hundredths(one(r, 'mat-unit').textContent), qty: BigInt(one(r, 'mat-qty').textContent.replace(/[^0-9]/g, '')), line: hundredths(one(r, 'mat-total').textContent) };
}

function assertUnitTimesQty(root: El, id: number): void {
  const { unit, qty, line } = unitTimesQty(root, id);
  const diff = unit * qty - line;
  assert.ok((diff < 0n ? -diff : diff) * 2n <= qty, `unit ${unit} x qty ${qty} = ${unit * qty}, line ${line} (hundredths)`);
}

test('G2: under a My market basis a several-level ladder on both books gives UNIT x QUANTITY = LINE TOTAL, the best price stays in the M line', async () => {
  const mk: MyMarket = { v: 1, kind: 'station', stationId: EMPEROR, systemId: AMARR_SYSTEM, regionId: REGION, name: 'Amarr Emperor Academy - Trade Hub' };
  const basis: StoredBasis = { v: 1, side: 'market', hub: 'jita', market: mk };
  const r = await rig({ project: { ...projectRig(basis).project, market: { basis, name: mk.name } }, home: { v: 1, kind: 'hub', hub: 'jita' } });
  // My market: 300 at 4.00 and 200 at 4.13; Jita: 100 at 4.40 and 2 000 at 4.71. Need 1 000: 1 200 + 826 + 440 + 1 884 = 4 350.00.
  r.book.set(TRIT, [[order({ order_id: 7, type_id: TRIT, price: 4.0, volume_remain: 300, location_id: EMPEROR }), order({ order_id: 8, type_id: TRIT, price: 4.13, volume_remain: 200, location_id: EMPEROR })]], REGION);
  r.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4, volume_remain: 100 }), order({ order_id: 9, type_id: TRIT, price: 4.71, volume_remain: 2000 })]]);
  r.book.set(PYE, [[]], REGION);
  await open(r);
  await land(r);
  assert.equal(one(row(r.root, TRIT), 'mat-total').textContent, '4,350.00');
  assert.equal(one(row(r.root, TRIT), 'mat-unit').textContent, '4.35');
  assertUnitTimesQty(r.root, TRIT);
  assertUnitTimesQty(r.root, PYE);
  // The trio keeps best prices, not the average: with the project's Home at the hub M is the hub's depth, its best level first.
  assert.ok(mine(r, TRIT).startsWith('M4.40'), mine(r, TRIT));
});

test('G2: under the hub basis a several-level Jita ladder is walked for the line and UNIT is its average fill', async () => {
  const r = await rig({ project: projectRig(undefined).project, home: { v: 1, kind: 'hub', hub: 'jita' } });
  // Jita: 100 at 4.40, 300 at 4.50 and 2 000 at 4.71. Need 1 000: 440 + 1 350 + 2 826 = 4 616.00, so 4.62 a unit (4.616 rounded).
  r.book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4, volume_remain: 100 }), order({ order_id: 3, type_id: TRIT, price: 4.5, volume_remain: 300 }), order({ order_id: 9, type_id: TRIT, price: 4.71, volume_remain: 2000 })]]);
  await open(r);
  await land(r);
  assert.equal(one(row(r.root, TRIT), 'mat-total').textContent, '4,616.00');
  assert.equal(one(row(r.root, TRIT), 'mat-unit').textContent, '4.62');
  assertUnitTimesQty(r.root, TRIT);
  assertUnitTimesQty(r.root, PYE);
  assert.ok(mine(r, TRIT).startsWith('M4.40'), `the best Jita price stays in the M line: ${mine(r, TRIT)}`);
});

// ---- a project's Prices tab opens on the project's product, with no search.

test('UX-I-08: with project.product the page shows that product at once and not the idle search text', async () => {
  const p = projectRig(undefined);
  const r = await rig({ project: { ...p.project, product: { typeId: HURRICANE, name: 'Hurricane' } } });
  await land(r);
  assert.equal(one(r.root, 'product-name').textContent, 'Hurricane');
  assert.equal(byT(r.root, 'msg-empty').length, 0, 'no idle "Search a product" message');
  assert.ok(byT(r.root, 'material-row').length > 0, 'the recipe materials are priced');
  assert.equal(one(r.root, 'price-search').value, 'Hurricane');
});

test('UX-I-08: without project.product the page stays idle', async () => {
  const p = projectRig(undefined);
  const r = await rig({ project: p.project });
  await land(r);
  assert.equal(byT(r.root, 'product-name').length, 0);
  assert.equal(byT(r.root, 'msg-empty').length, 1);
});

// ---- The picker without a product ---------------------------------------------------------------------------------------------------

// ---- My market is read-only outside Projects > Defaults ------------------------------------------------------------------------

describe('My market: a picker on the Prices tab, read-only on a project page', () => {
  const STORED: MyMarket = { v: 1, kind: 'hub', hub: 'amarr' };
  const HOME_A: MyMarket = { v: 1, kind: 'station', stationId: 60000001, systemId: 30000142, regionId: 10000002, name: 'Home' };
  /** Fails when a surface writes the stored key. */
  const spy = (r: Rig): { writes: string[] } => {
    const writes: string[] = [];
    const set = r.store.setMarket.bind(r.store), clear = r.store.clearMarket.bind(r.store);
    r.store.setMarket = (async (m: MyMarket) => { writes.push('set'); return set(m); }) as never;
    r.store.clearMarket = (async () => { writes.push('clear'); return clear(); }) as never;
    return { writes };
  };
  const ro = (root: El): { mount: string; name: string; hint: string } => ({
    mount: one(root, 'my-market-mount').getAttribute('data-id') ?? '', name: one(root, 'my-market-ro').textContent, hint: one(root, 'my-market-hint').textContent,
  });

  test('the Prices tab shows the My market picker, set to the stored market, and writes nothing on its own', async () => {
    const r = await rig({ market: STORED });
    const w = spy(r);
    await open(r);
    assert.equal(byT(r.root, 'my-market-mount').length, 0, 'no read-only mount on the tab');
    assert.equal(one(r.root, 'my-market').value, 'h:amarr');
    assert.ok(r.seen.length > 0 || r.asks.length > 0, 'prices still read');
    assert.deepEqual(w.writes, []);
  });

  test('the Prices tab with no stored market still shows the picker, on the Settings hub', async () => {
    const r = await rig();
    const w = spy(r);
    await open(r);
    assert.equal(byT(r.root, 'my-market-mount').length, 0);
    assert.equal(byT(r.root, 'my-market').length, 1);
    assert.equal(one(r.root, 'my-market').value, 'h:jita');
    assert.deepEqual(w.writes, []);
  });

  test('a pick on the Prices tab writes the stored market key, and Projects \u203a Defaults then shows the same market', async () => {
    const r = await rig();
    const w = spy(r);
    await open(r);
    const sel = one(r.root, 'my-market');
    sel.value = 'h:amarr';
    sel.fire('change');
    await flush();
    assert.deepEqual(w.writes, ['set']);
    assert.deepEqual(r.store.getMarket(), STORED);
    assert.equal(one(r.root, 'my-market').value, 'h:amarr', 'the select keeps its pick');
    const panel = mountDefaults({ store: r.store, pilots: () => [{ id: CHAR, name: 'Pilot A' }], hub: 'jita',
      cache: { cell: () => undefined, requestMarket: async () => undefined, marketCell: () => undefined } } as unknown as DefaultsDeps);
    const el = mount(panel.el as unknown as El);
    await flush();
    assert.equal(one(el, 'my-market').value, 'h:amarr', 'Defaults reads the same key');
  });

  test('a project Prices page names the project Home, not the stored key', async () => {
    const r = await rig({ market: STORED, home: HOME_A });
    const w = spy(r);
    await open(r);
    assert.equal(byT(r.root, 'my-market').length, 0);
    assert.deepEqual(ro(r.root), { mount: 'project', name: 'Home', hint: 'Change for this project in Assumptions' });
    assert.equal(r.seen.some((x) => x.includes('/markets/10000043/')), false, 'the stored Amarr key is never read');
    assert.equal(r.seen.some((x) => x.includes('/markets/10000002/')), true, 'the project Home region is read');
    assert.deepEqual(w.writes, []);
  });

  test('homeOf: Home wins; a v1 market basis gives its market; any other v1 side gives none', () => {
    assert.deepEqual(homeOf({ v: 2, side: 'sell', hub: 'jita', home: HOME_A } as never), HOME_A);
    assert.deepEqual(homeOf({ v: 2, side: 'sell', hub: 'jita', home: HOME_A, market: STORED, ...{} } as never), HOME_A);
    assert.deepEqual(homeOf({ v: 1, side: 'market', hub: 'jita', market: STORED } as never), STORED);
    assert.equal(homeOf({ v: 1, side: 'sell', hub: 'jita' } as never), null);
    assert.equal(homeOf({ v: 1, side: 'buy', hub: 'jita' } as never), null);
  });
});

// ---- "Use my defaults" brings an old project's prices to the current defaults.

const DEF_HOME = { v: 1, kind: 'hub', hub: 'amarr' } as never;
const DEF_HAUL = { rateH: 100_000, feeE4: 100, maxM3E4: 3_000_000, minRewardH: 5_000 };
const DEFAULTS: StoredBasisV2 = { v: 2, side: 'sell', hub: 'jita', home: DEF_HOME, haul: DEF_HAUL, from: { side: true, home: true, haul: true } };

/** A project that holds `stored` (the raw head value) and whose defaults are `defaults`. */
function oldRig(stored: unknown, defaults: StoredBasisV2 | undefined, totals: bigint[] = [465_000_000_000n, 451_000_000_000n]) {
  const calls: unknown[] = [];
  let answer: { ok: true } | { ok: false; message: string } | 'throw' = { ok: true };
  let now: bigint | null = totals[0] ?? null;
  const left = totals.slice(1);
  const basis = storedBasis(basisOf({ priceBasis: stored }));
  const project: ProjectPrices = {
    basis, stored, ...(defaults === undefined ? {} : { defaults }), total: () => now,
    reprice: async (b) => {
      calls.push(b);
      if (answer === 'throw') throw new Error('The store is busy.');
      if (answer.ok && left.length > 0) now = left.shift()!;
      return answer;
    },
  };
  return { project, calls, fail: (message: string) => { answer = { ok: false, message }; }, boom: () => { answer = 'throw'; }, heal: () => { answer = { ok: true }; } };
}
const useDefaults = async (r: Rig): Promise<void> => { one(r.root, 'use-defaults').fire('click'); await flush(); };

test('T14: a v1 project shows Hauling not included in the Hauling row of Assumptions, with the action', async () => {
  for (const stored of [{ v: 1, side: 'buy', hub: 'jita' }, undefined]) {
    const p = oldRig(stored, DEFAULTS);
    const r = await rig({ project: p.project });
    assert.equal(byT(r.root, 'basis-row').length, 0, 'the T14 row is the Hauling row of Assumptions now');
    const row = arow(r, 'hauling');
    assert.equal(row.className, 'ind-row');
    assert.deepEqual(row.kids.map((k) => `${k.tag}.${k.className}`), ['span.in-lab', 'div.ind-ctl', 'span.ind-mark']);
    assert.equal(row.kids[0]!.textContent, 'Hauling');
    const ctl = row.kids[1]!;
    assert.deepEqual(ctl.kids.map((k) => `${k.tag}.${k.className}[${k.getAttribute('data-t')}]`), ['span.in-chip[haul-off]', 'button.in-btn[use-defaults]']);
    assert.equal(one(r.root, 'haul-off').getAttribute('data-s'), 'warn');
    assert.equal(one(r.root, 'haul-off').textContent, 'Hauling not included');
    assert.equal(one(r.root, 'use-defaults').textContent, 'Use my defaults');
    assert.deepEqual(byT(r.root, 'assume-row').map((x) => x.getAttribute('data-id')), ['prices', 'home', 'hauling']);
  }
});

test('T14: Use my defaults sends the defaults\' v2 basis once and draws the change line', async () => {
  const p = oldRig({ v: 1, side: 'buy', hub: 'jita' }, DEFAULTS);
  const r = await rig({ project: p.project });
  one(r.root, 'use-defaults').fire('click');
  one(r.root, 'use-defaults').fire('click');
  await flush();
  assert.equal(p.calls.length, 1, 'a second click while it runs does nothing');
  assert.equal(JSON.stringify(p.calls[0]), JSON.stringify(DEFAULTS));
  assert.equal(p.calls[0] !== DEFAULTS, true, 'a copy, never the defaults object');
  assert.equal(one(r.root, 'basis-change').textContent.includes('My defaults applied: Jita buy \u2192 Jita sell + Home + hauling \u00b7 Total 4.65 B ISK \u2192 4.51 B ISK'), true, one(r.root, 'basis-change').textContent);
  assert.equal(byT(r.root, 'price-basis-pick').length, 0, 'the project is a v2 now: the toggle replaces the select');
  assert.equal(pressed(r), 'Jita sell');
  assert.equal(byT(r.root, 'haul-off').length, 0);
  assert.equal(byT(r.root, 'use-defaults').length, 0);
  assert.equal(byT(r.root, 'basis-row').length, 0);
  assert.equal(one(r.root, 'basis-change').parent!.getAttribute('data-id'), 'hauling', 'the line sits in the Hauling row');
});

test('KI-17: a re-price that leaves a formula out of the total says so in the change line, and its Undo says it too', async () => {
  const p = oldRig({ v: 1, side: 'buy', hub: 'jita' }, DEFAULTS, [465_000_000_000n, 451_000_000_000n, 460_000_000_000n]);
  const notes = ['1 formula not priced, left out of the total'];
  const project: ProjectPrices = { ...p.project, reprice: async (b) => { const r = await p.project.reprice(b); return r.ok ? { ok: true, notes } : r; } };
  const r = await rig({ project });
  await useDefaults(r);
  const line = one(r.root, 'basis-change');
  assert.ok(line.textContent.includes('Total 4.65 B ISK \u2192 4.51 B ISK \u00b7 1 formula not priced, left out of the total'), line.textContent);
  tagsOf(line, 'button')[0]!.fire('click');
  await flush();
  assert.equal(p.calls.length, 2, 'the Undo re-priced');
  assert.equal(one(r.root, 'basis-change').textContent, notes[0], 'no line of its own, only what the total leaves out');
});

test('T14: a project equal to the defaults in price shows the chip and no action', async () => {
  const plain: StoredBasisV2 = { v: 2, side: 'sell', hub: 'jita', from: { side: true, home: true, haul: true } };
  const p = oldRig(undefined, plain);
  const r = await rig({ project: p.project });
  assert.equal(byT(r.root, 'haul-off').length, 1);
  assert.equal(byT(r.root, 'use-defaults').length, 0);
  // A v1 buy head against buy defaults with no Home and no hauling: the chip stays, the action does not show.
  // Slot limits are not compared here; the boot-track test proves them end to end (head assume 2 vs defaults 9, assume unchanged).
  const q = oldRig({ v: 1, side: 'buy', hub: 'jita' }, { ...plain, side: 'buy' });
  const rq = await rig({ project: q.project });
  assert.equal(byT(rq.root, 'haul-off').length, 1);
  assert.equal(byT(rq.root, 'use-defaults').length, 0);
});

test('T14: Use my defaults does nothing while the side-switch dialog is open', async () => {
  const p = oldRig({ v: 1, side: 'buy', hub: 'jita' }, DEFAULTS);
  const r = await rig({ project: p.project });
  await choosePrice(r, 'sell');
  assert.equal(byT(r.root, 'reprice-dialog').length, 1);
  one(r.root, 'use-defaults').fire('click');
  await flush();
  assert.equal(p.calls.length, 0, 'no re-price');
  assert.equal(byT(r.root, 'reprice-dialog').length, 1, 'the dialog is still open');
  assert.equal(byT(r.root, 'basis-change').length, 0, 'no change line');
});

test('T14: a v2 project never shows Use my defaults', async () => {
  const noHaul: StoredBasisV2 = { v: 2, side: 'buy', hub: 'jita', from: { side: false, home: false, haul: false } };
  const a = await rig({ project: oldRig(noHaul, DEFAULTS).project });
  assert.equal(byT(a.root, 'haul-off').length, 1, 'v2 without hauling shows the chip');
  assert.equal(byT(a.root, 'use-defaults').length, 0);
  const b = await rig({ project: oldRig(V2_HELD, DEFAULTS).project });
  assert.equal(byT(b.root, 'use-defaults').length, 0);
  assert.equal(byT(b.root, 'haul-off').length, 0);
});

test('T14: with no defaults the chip shows and no action does', async () => {
  const r = await rig({ project: oldRig(undefined, undefined).project });
  assert.equal(byT(r.root, 'haul-off').length, 1);
  assert.equal(byT(r.root, 'use-defaults').length, 0);
});

test('T14: a refused or thrown re-price writes nothing, shows the failure and keeps the action', async () => {
  const p = oldRig({ v: 1, side: 'buy', hub: 'jita' }, DEFAULTS);
  p.fail('Re-pricing would change the jobs of this project, so nothing was changed. Re-plan the project instead.');
  const r = await rig({ project: p.project });
  await useDefaults(r);
  assert.ok(r.root.querySelectorAll('[role="status"]').some((n) => n.textContent.startsWith('Re-pricing would change the jobs')));
  assert.equal(byT(r.root, 'basis-change').length, 0);
  assert.equal(byT(r.root, 'use-defaults').length, 1);
  assert.equal(one(r.root, 'use-defaults').getAttribute('disabled'), null);
  assert.equal(picked(r), 'buy');
  p.boom();
  await useDefaults(r);
  assert.ok(r.root.querySelectorAll('[role="status"]').some((n) => n.textContent === 'The store is busy.'));
  assert.equal(byT(r.root, 'basis-change').length, 0);
  assert.equal(byT(r.root, 'use-defaults').length, 1);
  p.heal();
  await useDefaults(r);
  assert.equal(byT(r.root, 'basis-change').length, 1, 'a later try goes through');
});

test('T14: Undo sends the exact old basis and the chip and action show again', async () => {
  for (const stored of [{ v: 1, side: 'sell' }, undefined]) {
    const p = oldRig(stored, DEFAULTS);
    const r = await rig({ project: p.project });
    await useDefaults(r);
    one(r.root, 'change-undo').fire('click');
    await flush();
    assert.equal(p.calls.length, 2);
    assert.equal(JSON.stringify(p.calls[1]), JSON.stringify(stored), 'the raw old value');
    assert.equal(byT(r.root, 'haul-off').length, 1);
    assert.equal(byT(r.root, 'use-defaults').length, 1);
    assert.equal(byT(r.root, 'basis-change').length, 0);
    assert.deepEqual(one(r.root, 'price-basis-pick').kids.map((o) => o.getAttribute('value')), ['sell', 'buy', 'market']);
  }
});

// ---- A saved project's Assumptions block: Prices, Home market and Hauling re-price through the project, each with its Reset and its Undo.

const DODIXIE = { v: 1, kind: 'hub', hub: 'dodixie' } as never;
const NEW_HAUL = { rateH: 90_000, feeE4: 50, maxM3E4: 2_000_000, minRewardH: 1_000 };
/** A v2 project whose every row differs from its defaults, so each row carries Reset. */
const CHANGED: StoredBasisV2 = { v: 2, side: 'buy', hub: 'jita', home: DODIXIE, haul: NEW_HAUL, from: { side: false, home: false, haul: false } };
const sameLine = (n: El): string => tagsOf(n, 'span')[0]!.textContent;
const T = (a: bigint, b: bigint): bigint[] => [a, b];
const homePick = async (r: Rig, v: string): Promise<void> => {
  one(r.root, 'assume-home-change').fire('click');
  const sel = one(r.root, 'my-market');
  sel.value = v;
  sel.fire('change');
  await flush();
};
const tradeStation = (): FacilityProfile => ({
  id: FAC_N, label: 'Trade station', kind: 'npc', systemId: SYSTEM, security: 'null', rigTypeIds: [], stationId: STATION,
  source: { label: 'user', systemId: 'user' },
} as FacilityProfile);
/** Holds the answer of a path of the fake universe until the returned function is called. */
function held(r: Rig, path: string): () => void {
  let open!: () => void;
  r.universe.gate.set(path, new Promise((res) => { open = res; }));
  return open;
}
/** Picks the trade station in the open Home picker: its region read is the pending answer. */
const pickStation = async (r: Rig): Promise<void> => { const sel = one(r.root, 'my-market'); sel.value = `s:${STATION}`; sel.fire('change'); await flush(); };
const typeHaul = (r: Rig, id: string, v: string): void => { const i = one(r.root, `defaults-${id}`); i.value = v; i.fire('input'); };

test('T15b: a saved project\'s Home row re-prices with the new Home and leaves the market key unchanged', async () => {
  const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
  const homeNow = (): MyMarket | null => ((p.calls.at(-1) ?? V2_HELD) as StoredBasisV2).home ?? null;
  const r = await rig({ project: p.project, homeNow });
  await open(r);
  const asked: { m: unknown; ids: number[] }[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push({ m, ids: [...ids] }); return requestMarket(m, ids); }) as never;
  const set: unknown[] = [], clear: unknown[] = [];
  const s = r.store as unknown as { setMarket: (m: unknown) => Promise<void>; clearMarket: () => Promise<void> };
  const sm = s.setMarket.bind(r.store), cm = s.clearMarket.bind(r.store);
  s.setMarket = async (m) => { set.push(m); return sm(m); };
  s.clearMarket = async () => { clear.push(1); return cm(); };
  const row = arow(r, 'home');
  assert.equal(one(row, 'assume-home-ro').textContent, nameOf(DEF_HOME));
  assert.equal(one(row, 'assume-home-change').textContent, 'Change');
  assert.equal(one(row, 'assume-home-change').getAttribute('aria-expanded'), 'false');
  await homePick(r, 'h:dodixie');
  assert.equal(p.calls.length, 1, 'one re-price');
  const sent = p.calls[0] as StoredBasisV2;
  assert.equal(JSON.stringify(sent.home), JSON.stringify(DODIXIE));
  assert.deepEqual(sent.from, { side: true, home: false, haul: false });
  assert.equal(sent.haul !== undefined && sent.side === 'sell', true, 'the rest is the project\'s');
  const n = one(r.root, 'basis-change');
  assert.equal(n.parent!.getAttribute('data-id'), 'home');
  assert.equal(sameLine(n), `Home market: ${nameOf(DEF_HOME)} \u2192 ${nameOf(DODIXIE)} \u00b7 Total 13 ISK \u2192 12 ISK`);
  assert.deepEqual([set.length, clear.length], [0, 0], 'the page never writes the market key');
  assert.equal(one(r.root, 'my-market-ro').textContent, nameOf(DODIXIE), 'the header names the new Home');
  const read = asked.filter((a) => JSON.stringify(a.m) === JSON.stringify(hubOf('dodixie')));
  assert.equal(read.length, 1, 'the new Home\'s market is read once');
  assert.deepEqual(read[0]!.ids.sort((a, b) => a - b), [TRIT, PYE, HURRICANE], 'for the shown type ids (the product included)');
});

test('T15b: a saved project\'s hauling row re-prices and shows the change line with Undo', async () => {
  const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
  const r = await rig({ project: p.project });
  const row = arow(r, 'hauling');
  assert.ok(one(row, 'assume-haul').textContent.includes('ISK/m'), 'the held haul is shown');
  one(row, 'haul-edit').fire('click');
  assert.equal(byT(r.root, 'haul-edit').length, 0, 'the form replaces the Edit button while open');
  assert.equal(byT(r.root, 'haul-form').length, 1);
  typeHaul(r, 'rate', '900');
  one(r.root, 'haul-save').fire('click');
  await flush();
  assert.equal(p.calls.length, 1);
  const sent = p.calls[0] as StoredBasisV2;
  assert.equal(sent.haul?.rateH, 90_000);
  assert.deepEqual(sent.from, { side: true, home: false, haul: false });
  const n = one(r.root, 'basis-change');
  assert.equal(n.parent!.getAttribute('data-id'), 'hauling');
  assert.ok(sameLine(n).startsWith('Hauling: '));
  assert.ok(sameLine(n).endsWith(' \u00b7 Total 13 ISK \u2192 12 ISK'));
  assert.equal(byT(r.root, 'haul-form').length, 0, 'the form closes');
  one(r.root, 'change-undo').fire('click');
  await flush();
  assert.equal(p.calls.length, 2);
  assert.deepEqual(p.calls[1], V2_HELD, 'Undo sends the previous basis');
  assert.equal(byT(r.root, 'basis-change').length, 0);
});

test('T15b: Reset on a saved project\'s row copies the current default and sets its from flag', async () => {
  const cases: { row: string; check: (b: StoredBasisV2) => void; line: string }[] = [
    { row: 'prices', check: (b) => { assert.equal(b.side, 'sell'); assert.equal(b.from.side, true); }, line: 'Prices: Jita buy \u2192 Jita sell \u00b7 Total 13 ISK \u2192 12 ISK' },
    { row: 'home', check: (b) => { assert.equal(JSON.stringify(b.home), JSON.stringify(DEF_HOME)); assert.equal(b.from.home, true); }, line: `Home market: ${nameOf(DODIXIE)} \u2192 ${nameOf(DEF_HOME)} \u00b7 Total 13 ISK \u2192 12 ISK` },
    { row: 'hauling', check: (b) => { assert.deepEqual(b.haul, DEF_HAUL); assert.equal(b.from.haul, true); }, line: `Hauling: ${haulText(NEW_HAUL, 'Hauling not included')} \u2192 ${haulText(DEF_HAUL, 'Hauling not included')} \u00b7 Total 13 ISK \u2192 12 ISK` },
  ];
  for (const c of cases) {
    const p = oldRig(CHANGED, DEFAULTS, T(1300n, 1200n));
    const r = await rig({ project: p.project });
    assert.equal(arow(r, c.row).kids.at(-1)!.getAttribute('data-s'), 'changed');
    one(arow(r, c.row), 'assume-reset').fire('click');
    await flush();
    assert.equal(p.calls.length, 1, `${c.row}: one re-price`);
    c.check(p.calls[0] as StoredBasisV2);
    const n = one(r.root, 'basis-change');
    assert.equal(n.parent!.getAttribute('data-id'), c.row);
    assert.equal(sameLine(n), c.line);
  }
  // an equal value only sets the flag, and the line says so
  for (const c of [
    { row: 'prices', from: { side: false, home: true, haul: true }, check: (b: StoredBasisV2) => assert.equal(b.from.side, true) },
    { row: 'home', from: { side: true, home: false, haul: true }, check: (b: StoredBasisV2) => assert.equal(b.from.home, true) },
    { row: 'hauling', from: { side: true, home: true, haul: false }, check: (b: StoredBasisV2) => assert.equal(b.from.haul, true) },
  ]) {
    const eq = oldRig({ ...DEFAULTS, from: c.from }, DEFAULTS, T(1300n, 1300n));
    const r = await rig({ project: eq.project });
    one(arow(r, c.row), 'assume-reset').fire('click');
    await flush();
    assert.equal(eq.calls.length, 1, `${c.row}: one re-price`);
    c.check(eq.calls[0] as StoredBasisV2);
    assert.equal(sameLine(one(r.root, 'basis-change')), `${{ prices: 'Prices', home: 'Home market', hauling: 'Hauling' }[c.row]}: back to your defaults \u00b7 Total 13 ISK \u2192 13 ISK`);
  }
  // no defaults, no call
  const none = oldRig(CHANGED, undefined);
  const r2 = await rig({ project: none.project });
  one(arow(r2, 'home'), 'assume-reset').fire('click');
  await flush();
  assert.equal(none.calls.length, 0);
});

test('T15b: a v2 Prices toggle re-prices at once and shows \'Prices: Jita sell \u2192 Jita buy \u00b7 Total 13 ISK \u2192 12 ISK\'', async () => {
  const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
  const r = await rig({ project: p.project });
  sideBtn(r, 'Jita sell').fire('click');
  await flush();
  assert.equal(p.calls.length, 0, 'the pressed side sends no call');
  sideBtn(r, 'Jita buy').fire('click');
  await flush();
  assert.equal(p.calls.length, 1);
  assert.equal(byT(r.root, 'reprice-dialog').length, 0, 'no dialog');
  const sent = p.calls[0] as StoredBasisV2;
  assert.equal(sent.side, 'buy');
  assert.deepEqual(sent.from, { side: false, home: false, haul: false });
  assert.equal(sameLine(one(arow(r, 'prices'), 'basis-change')), 'Prices: Jita sell \u2192 Jita buy \u00b7 Total 13 ISK \u2192 12 ISK');
  assert.equal(pressed(r), 'Jita buy');
});

test('T15b: a refused price-row change writes nothing and keeps the old value', async () => {
  const p = oldRig(V2_HELD, DEFAULTS);
  p.fail('Re-pricing would change the jobs of this project, so nothing was changed. Re-plan the project instead.');
  const r = await rig({ project: p.project });
  sideBtn(r, 'Jita buy').fire('click');
  await flush();
  assert.equal(pressed(r), 'Jita sell', 'the old value stays');
  assert.equal(arow(r, 'prices').kids.at(-1)!.getAttribute('data-s'), 'default');
  assert.equal(byT(r.root, 'basis-change').length, 0);
  assert.ok(r.root.querySelectorAll('[role="status"]').some((n) => n.className === 'in-note' && n.textContent.startsWith('Re-pricing would change the jobs')));
  p.boom();
  sideBtn(r, 'Jita buy').fire('click');
  await flush();
  assert.ok(r.root.querySelectorAll('[role="status"]').some((n) => n.textContent === 'The store is busy.'));
  assert.equal(pressed(r), 'Jita sell');
});

test('T15b: the hauling row shows all four values and Edit; Save with four values re-prices once and Save with any field empty re-prices without hauling', async () => {
  const p = oldRig(CHANGED, DEFAULTS, [1300n, 1200n, 1100n, 1000n]);
  const r = await rig({ project: p.project });
  const text = one(arow(r, 'hauling'), 'assume-haul').textContent;
  for (const part of ['900', '0.5', '2']) assert.ok(text.includes(part), `${part} in ${text}`);
  assert.equal(one(arow(r, 'hauling'), 'haul-edit').textContent, 'Edit');
  one(r.root, 'haul-edit').fire('click');
  typeHaul(r, 'rate', '950');
  typeHaul(r, 'fee', '1');
  typeHaul(r, 'maxvol', '3000000');
  typeHaul(r, 'minreward', '5000');
  one(r.root, 'haul-save').fire('click');
  await flush();
  assert.equal(p.calls.length, 1);
  assert.deepEqual((p.calls[0] as StoredBasisV2).haul, { rateH: 95_000, feeE4: 100, maxM3E4: 30_000_000_000, minRewardH: 500_000 });
  one(r.root, 'haul-edit').fire('click');
  typeHaul(r, 'minreward', '');
  assert.equal(byT(r.root, 'defaults-error').length, 0, 'an empty field is allowed');
  one(r.root, 'haul-save').fire('click');
  await flush();
  assert.equal(p.calls.length, 2);
  assert.equal('haul' in (p.calls[1] as StoredBasisV2), false, 'any empty field leaves the haul out');
  assert.equal(one(arow(r, 'hauling'), 'haul-off').textContent, 'Hauling not included');
  // unchanged or cancelled sends nothing
  one(r.root, 'haul-edit').fire('click');
  one(r.root, 'haul-cancel').fire('click');
  await flush();
  assert.equal(p.calls.length, 2);
  assert.equal(byT(r.root, 'haul-form').length, 0);
});

test('T15b: a hauling Save equal to the current haul sends no call and leaves no line', async () => {
  const p = oldRig(CHANGED, DEFAULTS);
  const r = await rig({ project: p.project });
  one(r.root, 'haul-edit').fire('click');
  one(r.root, 'haul-save').fire('click');
  await flush();
  assert.equal(p.calls.length, 0, 'the values are the held ones');
  assert.equal(byT(r.root, 'basis-change').length, 0);
  assert.equal(byT(r.root, 'haul-form').length, 0, 'the form closes');
});

test('T15b: a Home Reset while a pick is still reading drops the pick: one re-price, to the default', async () => {
  const p = oldRig(CHANGED, DEFAULTS, [1300n, 1200n, 1100n]);
  const r = await rig({ project: p.project, facilities: [tradeStation()], homeNow: () => (((p.calls.at(-1) ?? CHANGED) as StoredBasisV2).home ?? null) });
  const release = held(r, `/universe/systems/${SYSTEM}`);
  one(r.root, 'assume-home-change').fire('click');
  await pickStation(r);
  assert.equal(p.calls.length, 0, 'the pick still reads');
  one(arow(r, 'home'), 'assume-reset').fire('click');
  await flush();
  release();
  await land(r);
  assert.equal(p.calls.length, 1, 'one re-price');
  const sent = p.calls[0] as StoredBasisV2;
  assert.equal(JSON.stringify(sent.home), JSON.stringify(DEF_HOME));
  assert.equal(sent.from.home, true);
  assert.equal(one(r.root, 'my-market-ro').textContent, nameOf(DEF_HOME));
  assert.equal(r.root.textContent.includes('My market could not be saved.'), false, 'no notice');
  assert.equal(one(r.root, 'my-market').value, 'h:amarr', 'the open picker shows the default Home, not the dropped station');
});

test('T15b: a Home Undo while a pick is still reading drops the pick: only the Undo re-prices', async () => {
  const p = oldRig(V2_HELD, DEFAULTS, [1300n, 1200n, 1100n]);
  const r = await rig({ project: p.project, facilities: [tradeStation()] });
  one(r.root, 'assume-home-change').fire('click');
  const sel = one(r.root, 'my-market');
  sel.value = 'h:dodixie';
  sel.fire('change');
  await flush();
  assert.equal(p.calls.length, 1, 'pick A applied');
  const release = held(r, `/universe/systems/${SYSTEM}`);
  await pickStation(r);
  one(r.root, 'change-undo').fire('click');
  await flush();
  release();
  await land(r);
  assert.equal(p.calls.length, 2, 'one more re-price only: the Undo\'s');
  assert.deepEqual(p.calls[1], V2_HELD);
  assert.equal(r.root.textContent.includes('My market could not be saved.'), false, 'no notice');
  assert.equal(one(r.root, 'my-market').value, 'h:amarr', 'the open picker shows the Home now held');
});

test('T15b: a refused Home re-price requests no market read', async () => {
  const p = oldRig(V2_HELD, DEFAULTS);
  p.fail('Re-pricing would change the jobs of this project, so nothing was changed. Re-plan the project instead.');
  const r = await rig({ project: p.project });
  await open(r);
  const asked: unknown[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push(m); return requestMarket(m, ids); }) as never;
  await homePick(r, 'h:dodixie');
  assert.equal(p.calls.length, 1);
  assert.equal(asked.length, 0, 'no read for a Home that was not taken');
});

test('a Home pick whose re-price is refused shows the panel\'s reason once, not a save error, and keeps the old Home', async () => {
  const p = oldRig(V2_HELD, DEFAULTS);
  const reason = 'The Home market prices could not be read in time (still reading or the read failed), so nothing was re-priced. Try again in a moment.';
  p.fail(reason);
  const r = await rig({ project: p.project });
  await open(r);
  const shownBefore = one(r.root, 'my-market-ro').textContent;
  await homePick(r, 'h:dodixie');
  assert.equal(p.calls.length, 1, 'one re-price was tried');
  const lines = r.root.querySelectorAll('[role="status"]').filter((n) => n.textContent === reason);
  assert.equal(lines.length, 1, 'the refusal line shows once');
  assert.equal(r.root.textContent.includes('My market could not be saved.'), false, 'no save error');
  assert.equal(one(r.root, 'my-market').value, 'h:amarr', 'the picker still shows the old Home');
  assert.equal(JSON.stringify(p.project.stored), JSON.stringify(V2_HELD), 'the stored basis is unchanged');
  assert.equal(one(r.root, 'my-market-ro').textContent, shownBefore, 'the Home shown is still the old one');
});

const V1_MARKET = { v: 1, side: 'market', hub: 'jita', market: DODIXIE } as const;

test('T15b: Use my defaults on a v1 project whose defaults hold another Home reads the new Home\'s market once, and its Undo reads again', async () => {
  const p = oldRig(V1_MARKET, DEFAULTS, T(1300n, 1200n));
  const homeNow = (): MyMarket | null => {
    const last = p.calls.at(-1);
    return last === undefined || p.calls.length % 2 === 0 ? homeOf(basisOf({ priceBasis: V1_MARKET })) : (last as StoredBasisV2).home ?? null;
  };
  const r = await rig({ project: p.project, homeNow });
  await open(r);
  const asked: unknown[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push(m); return requestMarket(m, ids); }) as never;
  await useDefaults(r);
  await land(r);
  assert.equal(p.calls.length, 1, 'one re-price');
  assert.equal(asked.length, 1, 'the new Home is read once');
  assert.equal(JSON.stringify(asked[0]), JSON.stringify(hubOf('amarr')));
  one(r.root, 'change-undo').fire('click');
  await land(r);
  assert.equal(p.calls.length, 2, 'the Undo re-prices');
  // Back on a v1 market basis the page's own basis read and the header's read both ask for the Home it goes back to: the Undo adds
  // exactly two asks (the seam counts calls, not deduplicated reads), never one for the Home it left.
  assert.equal(asked.length, 3, 'the Undo reads the Home it goes back to, once for the page and once for the header');
  assert.equal(asked.slice(1).every((m) => JSON.stringify(m) === JSON.stringify(hubOf('dodixie'))), true, 'only the Home it goes back to');
});

test('T15b: a Home change that lands after the page is disposed reads no market', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const calls: unknown[] = [];
  const project: ProjectPrices = { basis: storedBasis(basisOf({ priceBasis: V2_HELD })), stored: V2_HELD, defaults: DEFAULTS, total: () => 1300n,
    reprice: async (b) => { calls.push(b); await gate; return { ok: true }; } };
  // The header's market follows the Home being taken, so a read after dispose would be counted.
  const r = await rig({ project, homeNow: () => (calls.length > 0 ? DODIXIE : DEF_HOME) });
  await open(r);
  const asked: unknown[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push(m); return requestMarket(m, ids); }) as never;
  await homePick(r, 'h:dodixie');
  assert.equal(calls.length, 1, 'the re-price is pending');
  r.view.dispose();
  release();
  await land(r);
  assert.equal(asked.length, 0, 'no read for a page that is gone');
});

test('T15b: a flag-only Home Reset (the same Home) reads no market', async () => {
  const same = { ...V2_HELD, from: { side: true, home: false, haul: false } } as StoredBasisV2;
  const p = oldRig(same, DEFAULTS, T(1300n, 1200n));
  // The header's market follows the stored Home, so an unwanted header read would be counted.
  const r = await rig({ project: p.project, homeNow: () => ((p.calls.at(-1) ?? same) as StoredBasisV2).home ?? null });
  await open(r);
  const asked: unknown[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push(m); return requestMarket(m, ids); }) as never;
  one(arow(r, 'home'), 'assume-reset').fire('click');
  await land(r);
  assert.equal(p.calls.length, 1, 'the flag is re-priced');
  assert.equal(asked.length, 0, 'the Home did not change, so nothing is read');
});

test('T15b: a v1 switch from Jita sell to My market reads that market, once for the page and once for the header', async () => {
  const SELL = { v: 1, side: 'sell', hub: 'jita' } as const;
  const p = oldRig(SELL, DEFAULTS, T(1300n, 1200n));
  // The header's market follows the stored basis: none under Jita sell, the market once My market is held.
  const homeNow = (): MyMarket | null => homeOf(basisOf({ priceBasis: p.calls.at(-1) ?? SELL }));
  const r = await rig({ project: { ...p.project, market: { basis: V1_MARKET as never, name: nameOf(DODIXIE) } }, homeNow });
  await open(r);
  const asked: unknown[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push(m); return requestMarket(m, ids); }) as never;
  await choosePrice(r, 'market');
  one(r.root, 'reprice-confirm').fire('click');
  await land(r);
  assert.equal(p.calls.length, 1, 'one re-price');
  assert.deepEqual(p.calls[0], V1_MARKET);
  assert.equal(asked.length, 2, 'the market is read once by the page and once by the header');
  assert.equal(asked.every((m) => JSON.stringify(m) === JSON.stringify(hubOf('dodixie'))), true, 'every ask is for that market');
});

test('T15b carry: a My market re-price that lands after the page is disposed requests no market read', async () => {
  const SELL = { v: 1, side: 'sell', hub: 'jita' } as const;
  const p = oldRig(SELL, DEFAULTS, T(1300n, 1200n));
  const g = gate();
  const slow = p.project.reprice;
  p.project.reprice = async (b) => { const x = await slow(b); await g.p; return x; };
  const homeNow = (): MyMarket | null => homeOf(basisOf({ priceBasis: p.calls.at(-1) ?? SELL }));
  const r = await rig({ project: { ...p.project, market: { basis: V1_MARKET as never, name: nameOf(DODIXIE) } }, homeNow });
  await open(r);
  const asked: unknown[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push(m); return requestMarket(m, ids); }) as never;
  await choosePrice(r, 'market');
  one(r.root, 'reprice-confirm').fire('click');
  await flush();
  assert.equal(p.calls.length, 1, 'the re-price is pending');
  r.view.dispose();
  g.open();
  await land(r);
  assert.equal(asked.length, 0, 'no read for a page that is gone');
});

test('T15b: an invalid hauling entry shows the inline error under its input and Save sends no call', async () => {
  const p = oldRig(CHANGED, DEFAULTS);
  const r = await rig({ project: p.project });
  one(r.root, 'haul-edit').fire('click');
  const errors: Record<string, string> = {
    rate: 'Rate is a number in ISK per m\u00b3, such as 850.',
    fee: 'Collateral fee is a percentage from 0 to 100.',
    maxvol: 'Max volume is a number in m\u00b3 with no spaces or commas, such as 350000.',
    minreward: 'Minimum reward is a number in ISK with no spaces or commas, such as 1200000.',
  };
  for (const [id, msg] of Object.entries(errors)) {
    const input = one(r.root, `defaults-${id}`);
    const was = input.value;
    typeHaul(r, id, 'abc');
    const wrap = byT(r.root, 'defaults-field').find((w) => w.getAttribute('data-id') === id)!;
    assert.equal(one(wrap, 'defaults-error').textContent, msg);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.notEqual(one(r.root, 'haul-save').getAttribute('disabled'), null, 'Save is off');
    one(r.root, 'haul-save').fire('click');
    await flush();
    assert.equal(p.calls.length, 0);
    typeHaul(r, id, was);
  }
});

test('T15b: a v1 project shows Home and Hauling read-only and offers Use my defaults', async () => {
  const p = oldRig({ v: 1, side: 'sell', hub: 'jita' }, DEFAULTS);
  const r = await rig({ project: p.project });
  assert.equal(one(arow(r, 'home'), 'assume-home-ro').textContent, 'Not used');
  assert.equal(byT(r.root, 'assume-home-change').length, 0);
  assert.equal(arow(r, 'home').kids.at(-1)!.className, 'ind-mark');
  assert.equal(arow(r, 'home').kids.at(-1)!.kids.length, 0);
  assert.equal(one(arow(r, 'hauling'), 'haul-off').textContent, 'Hauling not included');
  assert.equal(byT(r.root, 'haul-edit').length, 0);
  assert.equal(one(arow(r, 'hauling'), 'use-defaults').textContent, 'Use my defaults');
  assert.equal(byT(r.root, 'assume-reset').length, 0);
  assert.equal(one(r.root, 'price-basis-pick').getAttribute('aria-label'), 'Price basis');
});

test('T15b: a change in flight disables every control in Assumptions and a second click sends no call', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const calls: unknown[] = [];
  const project: ProjectPrices = { basis: storedBasis(basisOf({ priceBasis: CHANGED })), stored: CHANGED, defaults: DEFAULTS, total: () => 1300n,
    reprice: async (b) => { calls.push(b); await gate; return { ok: true }; } };
  const r = await rig({ project });
  one(r.root, 'haul-edit').fire('click');
  sideBtn(r, 'Jita sell').fire('click');
  await flush();
  const sec = one(r.root, 'assumptions');
  assert.equal(sec.getAttribute('aria-busy'), 'true');
  const ctl = (e: El): El[] => e.kids.flatMap((k) => [...(['button', 'input', 'select'].includes(k.tag) ? [k] : []), ...ctl(k)]);
  const all = ctl(sec);
  assert.ok(all.length >= 8, `controls ${all.length}`);
  for (const c of all) assert.notEqual(c.getAttribute('disabled'), null, `${c.tag}[${c.getAttribute('data-t')}] disabled`);
  sideBtn(r, 'Jita buy').fire('click');
  one(arow(r, 'home'), 'assume-reset').fire('click');
  await flush();
  assert.equal(calls.length, 1, 'a second click sends no call');
  release();
  await flush();
  assert.equal(one(r.root, 'assumptions').getAttribute('aria-busy'), null, 'no aria-busy attribute when idle');
});

test('T15b: Change on the Home row reads Done with aria-expanded true while the picker is open', async () => {
  const p = oldRig(V2_HELD, DEFAULTS);
  const r = await rig({ project: p.project });
  assert.equal(byT(r.root, 'assume-home-picker').length, 0);
  one(r.root, 'assume-home-change').fire('click');
  assert.equal(one(r.root, 'assume-home-change').textContent, 'Done');
  assert.equal(one(r.root, 'assume-home-change').getAttribute('aria-expanded'), 'true');
  assert.equal(byT(r.root, 'assume-home-picker').length, 1);
  one(r.root, 'assume-home-change').fire('click');
  assert.equal(one(r.root, 'assume-home-change').textContent, 'Change');
  assert.equal(one(r.root, 'assume-home-change').getAttribute('aria-expanded'), 'false');
  assert.equal(byT(r.root, 'assume-home-picker').length, 0);
});

// ---- The Longest job row on a saved project's Prices page, over a fake ReplanSeam.

const DAY = 86_400;
const AS0 = '2026-12-01T00:00:00.000Z';
const at = (sec: number): string => new Date(Date.parse(AS0) + sec * 1000).toISOString();
const SUM0 = { derived: true, asOf: AS0, finishAt: at(19 * DAY + 6 * 3600), jobsTotal: 253, costTotal: '4180000000000' };
const SUM1 = { derived: true, asOf: AS0, finishAt: at(12 * DAY + 5 * 3600), jobsTotal: 265, costTotal: '4190000000000' };
const ROWS = [{ id: '641:1:0', typeId: HURRICANE, activity: 1, runs: 10, seconds: 10 * DAY }];
const ROWS_OVER = [...ROWS, { id: '35:1:0', typeId: PYE, activity: 1, runs: 150_000, seconds: 150_000 * DAY }];
const REPLAN_MOVED_TEXT = 'The plan changed since this re-plan was computed. Open the project again.';
const UNREADABLE_TEXT = 'The project\'s plan could not be read.';
const JOBS2 = '2 jobs of this plan are already started or delivered; they stay in the project\'s history.';
type LjFact = { id: string; kind: string; jobKey?: string; nodeKey?: string };
type LjPlan = { fail?: string; started?: number; facts?: LjFact[]; capJobs?: { node: string; typeId: number | null }[]; pass1Jobs?: typeof ROWS; jobsAbout?: true; planJobs?: number | null; spreadNote?: string };
/** The re-plan's own text for a cap over 5,000 jobs; the page shows its cap line in its place. */
const W1_REFUSED = 'W1 refusal message';
type LjUndo = { ok: false; ask: number } | { ok: false; state: string; message: string };

/** A saved project with a fake ReplanSeam: it records every plan, save, undo and preview, and moves its head on a written save or Undo. */
type TAssume = { longestJobS: number; fromSlots: boolean; slotLimits?: Record<string, Record<string, number>>; invention?: { science1: number; science2: number; encryption: number; fromSkills: boolean } };
interface LjOpts {
  cap?: number;
  /** The head's other assumptions. */
  assume?: Partial<TAssume>;
  /** The summary the head holds after a save, in place of the draft's. */
  savedSummary?: unknown;
  /** The head's summary before any change (undefined). */
  summary0?: unknown;
  /** The draft's summary, in place of SUM1. */
  summary1?: unknown;
  pilots?: { id: number; name: string }[];
  defaultSlots?: Record<string, Record<string, number>>;
  invDefault?: { science1: number; science2: number; encryption: number } | null;
  /** The page reads the head revision. */
  rev?: boolean;
  /** The head input's invention levels (the Invention row's fallback before 0/0/0). */
  headInvention?: { science1: number; science2: number; encryption: number };
}
function ljRig(o: LjOpts = {}) {
  const st = { cap: o.cap ?? 2_592_000, summary: ('summary0' in o ? o.summary0 : SUM0) as unknown, head: 1, prev: [] as TAssume[], assume: { longestJobS: o.cap ?? 2_592_000, fromSlots: true, ...o.assume } as TAssume };
  const plans: number[] = [], saves: unknown[] = [], undos: { change: { n: number; summary: unknown; newKeys: readonly string[]; records: readonly unknown[] }; k: number }[] = [];
  const assumes: TAssume[] = [];
  const a = {
    st, plans, saves, undos, assumes, previews: 0, invReads: 0,
    next: {} as LjPlan,
    planGate: null as Promise<void> | null,
    saveFail: null as string | null,
    undoQueue: [] as LjUndo[],
    previewGate: null as Promise<void> | null,
    previewAbout: false,
    previewRows: [ROWS] as (typeof ROWS | null)[],
  };
  const seam = {
    async plan(p: { assume?: TAssume } = {}) {
      const next = p.assume ?? st.assume;
      const cap = next.longestJobS;
      plans.push(cap); assumes.push(next);
      if (a.planGate) await a.planGate;
      const n = a.next;
      if (n.fail !== undefined) return { ok: false, state: 'failed', message: n.fail };
      if (n.planJobs !== undefined) return { ok: false, state: 'failed', message: W1_REFUSED, planJobs: { jobs: n.planJobs } };
      const draft = {
        id: 'p1', rev: { rev: st.head + 1, baseRev: st.head }, summary: 'summary1' in o ? o.summary1 : SUM1, records: [], ignoredFacts: n.facts ?? [], factCount: 0,
        started: n.started ?? 0, newKeys: ['641:1:9'], capJobs: n.capJobs ?? [], ...(n.pass1Jobs ? { pass1Jobs: n.pass1Jobs } : {}), ...(n.jobsAbout ? { jobsAbout: n.jobsAbout } : {}), ...(n.spreadNote === undefined ? {} : { spreadNote: n.spreadNote }), cap, assume: next,
      };
      return { ok: true, draft, drift: [] };
    },
    async save(draft: { cap: number; summary: unknown; assume: TAssume }) {
      saves.push(draft);
      if (a.saveFail !== null) return { ok: false, state: 'failed', message: a.saveFail };
      st.prev.push(st.assume); st.assume = draft.assume; st.cap = draft.cap; st.summary = 'savedSummary' in o ? o.savedSummary : draft.summary; st.head += 1;
      return { ok: true, rev: { rev: st.head } };
    },
    async undo(change: { n: number; summary: unknown; newKeys: readonly string[]; records: readonly unknown[] }, k: number) {
      undos.push({ change, k });
      const q = a.undoQueue.shift();
      if (q !== undefined) return q;
      st.assume = st.prev.pop() ?? { longestJobS: 2_592_000, fromSlots: true }; st.cap = st.assume.longestJobS; st.summary = change.summary; st.head += 1;
      return { ok: true, rev: { rev: st.head } };
    },
    async preview() {
      a.previews += 1;
      const rows = a.previewRows.length > 1 ? a.previewRows.shift()! : a.previewRows[0]!;
      if (a.previewGate) await a.previewGate;
      return rows === null ? null : { pass1Jobs: rows, ...(a.previewAbout ? { jobsAbout: true } : {}) };
    },
  };
  const project = {
    basis: storedBasis(basisOf({ priceBasis: V2_HELD })), stored: V2_HELD, defaults: DEFAULTS, total: () => 1300n,
    reprice: async () => ({ ok: true }),
    assume: () => st.assume,
    summary: () => st.summary,
    replan: seam,
    typeName: (t: number) => NAMES[t] ?? `Type ${t}`,
    ...(o.pilots ? { pilots: () => o.pilots! } : {}),
    ...(o.pilots || 'defaultSlots' in o ? { defaultSlots: () => o.defaultSlots } : {}),
    ...('invDefault' in o ? { inventionDefault: async () => { a.invReads += 1; return o.invDefault ?? null; } } : {}),
    ...(o.rev ? { rev: () => st.head } : {}),
    ...(o.headInvention ? { headInvention: o.headInvention } : {}),
  } as unknown as ProjectPrices;
  return Object.assign(a, { project });
}
type Lj = ReturnType<typeof ljRig>;
const ljRow = (r: Rig): El => arow(r, 'longest');
const opt = (r: Rig, i: number): El => byT(ljRow(r), 'longest-opt').find((b) => b.getAttribute('data-id') === String(i))!;
const ljPressed = (r: Rig): string => byT(ljRow(r), 'longest-opt').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-id')).join('|');
const smalls = (r: Rig): string[] => byT(ljRow(r), 'longest-opt').map((b) => tagsOf(b, 'small')[0]!.textContent);
const failLine = (r: Rig): string => one(r.root, 'assumptions').kids.filter((k) => k.tag === 'p').map((k) => k.textContent).join('|');
const changeLine = (r: Rig): string => tagsOf(one(ljRow(r), 'basis-change'), 'span')[0]!.textContent;
const gate = (): { p: Promise<void>; open: () => void } => { let open: () => void = () => {}; const p = new Promise<void>((res) => { open = res; }); return { p, open }; };
const ljOpen = async (a: Lj): Promise<Rig> => { const r = await rig({ project: a.project }); await flush(); return r; };
const LINE_3D = 'Longest job: 30 days \u2192 3 days \u00b7 finish 19 d 6 h \u2192 12 d 5 h \u00b7 jobs 253 \u2192 265 \u00b7 Total 41.80 B ISK \u2192 41.90 B ISK';

describe('T15c1: the Longest job row in Assumptions', () => {
  test('1: at 30 days the mark is empty; at 7 days it reads Changed for this project and Reset plans 2,592,000', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    assert.deepEqual(byT(r.root, 'assume-row').map((x) => x.getAttribute('data-id')), ['prices', 'home', 'hauling', 'longest']);
    const row = ljRow(r);
    assert.equal(row.kids[0]!.textContent, 'Longest job');
    const mk = row.kids[2]!;
    assert.equal(mk.className, 'ind-mark');
    assert.equal(mk.kids.length, 0);
    assert.equal(mk.getAttribute('data-t'), null);
    assert.equal(ljPressed(r), '0');
    const ctl = row.kids[1]!.kids[0]!;
    assert.equal(ctl.className, 'ind-opts');
    assert.equal(ctl.getAttribute('role'), 'group');
    assert.equal(ctl.getAttribute('aria-label'), 'Longest job');
    assert.deepEqual(byT(row, 'longest-opt').map((b) => tagsOf(b, 'b')[0]!.textContent), ['30 days', '14 days', '7 days', '3 days', '1 day', 'Custom']);
    const b = ljRig({ cap: 604_800 });
    const r2 = await ljOpen(b);
    const mk2 = ljRow(r2).kids[2]!;
    assert.equal(mk2.getAttribute('data-t'), 'assume-mark');
    assert.equal(mk2.getAttribute('data-s'), 'changed');
    assert.equal(mk2.textContent, 'Changed for this project \u00b7 Reset');
    assert.equal(ljPressed(r2), '2');
    one(ljRow(r2), 'assume-reset').fire('click');
    await flush();
    assert.deepEqual(b.plans, [2_592_000]);
  });

  test('2: a preset applies at once: one plan, one save, the change line and Undo in the Longest row', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    opt(r, 3).fire('click');
    await flush();
    assert.deepEqual(a.plans, [259_200]);
    assert.equal(a.saves.length, 1);
    assert.equal(changeLine(r), LINE_3D);
    assert.equal(one(ljRow(r), 'change-undo').textContent, 'Undo');
    assert.equal(byT(r.root, 'basis-change').length, 1);
    assert.equal(ljPressed(r), '3');
    assert.equal(ljRow(r).kids[2]!.getAttribute('data-s'), 'changed');
  });

  test('2b: the change line says why the jobs did not get a pilot each', async () => {
    const a = ljRig();
    a.next = { spreadNote: 'Each item runs on one pilot' };
    const r = await ljOpen(a);
    opt(r, 3).fire('click');
    await flush();
    assert.equal(changeLine(r), `${LINE_3D} \u00b7 Each item runs on one pilot`);
  });

  test('3: Custom commits only on Apply or Enter; typing and blur send nothing; a bad value shows the error', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    assert.equal(byT(r.root, 'assume-apply').length, 0, 'only Custom has Apply');
    opt(r, 5).fire('click');
    assert.equal(ljPressed(r), '5');
    const inp = one(ljRow(r), 'longest-custom');
    assert.equal(inp.value, '720');
    assert.notEqual(one(ljRow(r), 'assume-apply').getAttribute('disabled'), null, 'Apply is off on the current cap');
    inp.value = '48'; inp.fire('input'); inp.fire('blur');
    await flush();
    assert.deepEqual(a.plans, []);
    assert.equal(one(ljRow(r), 'assume-apply').getAttribute('disabled'), null);
    assert.equal(one(ljRow(r), 'assume-apply').getAttribute('data-pri'), '1');
    one(ljRow(r), 'assume-apply').fire('click');
    await flush();
    assert.deepEqual(a.plans, [172_800]);
    // As in the wizard, Custom stays open while the cap is not one of the five presets; Apply is off again on the new cap.
    assert.equal(one(ljRow(r), 'longest-custom').value, '48', 'a written Custom stays open on its cap');
    assert.notEqual(one(ljRow(r), 'assume-apply').getAttribute('disabled'), null, 'Apply is off on the written cap');
    assert.equal(ljPressed(r), '5');
    opt(r, 5).fire('click');
    const i2 = one(ljRow(r), 'longest-custom');
    assert.equal(i2.value, '48');
    i2.value = 'abc'; i2.fire('input'); i2.fire('keydown', { key: 'Enter' });
    await flush();
    assert.deepEqual(a.plans, [172_800]);
    assert.equal(one(ljRow(r), 'msg-error').textContent, 'Enter whole hours from 1 to 720.');
    const i3 = one(ljRow(r), 'longest-custom');
    i3.value = '12'; i3.fire('input'); i3.fire('keydown', { key: 'Enter' });
    await flush();
    assert.deepEqual(a.plans, [172_800, 43_200]);
  });

  test('4: with pilots whose jobs take different times each count says about, from the preview and from a saved draft', async () => {
    const a = ljRig();
    a.previewAbout = true;
    const r = await ljOpen(a);
    const about = ['about 3 fewer jobs', 'about 3 fewer jobs', 'about 2 fewer jobs', 'no change', 'about 6 more jobs'];
    assert.deepEqual(smalls(r).slice(0, 5), ['no change', 'about as many jobs', 'about 1 more job', 'about 3 more jobs', 'about 9 more jobs'], 'only the cap in force is exact');
    assert.equal(opt(r, 2).getAttribute('aria-label'), '7 days \u00b7 about 1 more job');
    a.next = { pass1Jobs: ROWS, jobsAbout: true };
    opt(r, 3).fire('click');
    await flush();
    assert.deepEqual([a.previews, smalls(r).slice(0, 5)], [1, about], 'the saved draft\'s rows are about too');
    a.previewAbout = false;
    a.next = {};
    opt(r, 2).fire('click');
    await flush();
    assert.deepEqual([a.previews, smalls(r).filter((x) => x.includes('about'))], [2, []], 'the next preview is exact again');
  });
  test('4: the counts read from the preview, one preview per head revision; a saved draft\'s pass1Jobs seeds the cache', async () => {
    const a = ljRig();
    const g = gate();
    a.previewGate = g.p;
    const r = await ljOpen(a);
    assert.equal(a.previews, 1);
    assert.deepEqual(smalls(r), ['', '', '', '', '', '1 to 720 hours'], 'empty before the preview lands');
    assert.equal((opt(r, 2) as unknown as { title: string }).title, '7 days');
    assert.equal(opt(r, 2).getAttribute('aria-label'), '7 days');
    g.open();
    await flush();
    assert.deepEqual(smalls(r), ['no change', 'no change', '1 more job', '3 more jobs', '9 more jobs', '1 to 720 hours']);
    assert.equal((opt(r, 2) as unknown as { title: string }).title, '7 days \u00b7 1 more job');
    opt(r, 5).fire('click'); opt(r, 5).fire('click');
    await flush();
    assert.equal(a.previews, 1, 'redraws send no second preview');
    a.next = { pass1Jobs: ROWS };
    opt(r, 3).fire('click');
    await flush();
    assert.equal(a.previews, 1, 'the saved draft\'s pass1Jobs seeds the cache');
    assert.deepEqual(smalls(r).slice(0, 5), ['3 fewer jobs', '3 fewer jobs', '2 fewer jobs', 'no change', '6 more jobs']);
    a.next = {};
    opt(r, 2).fire('click');
    await flush();
    assert.equal(a.previews, 2, 'a save without pass1Jobs previews again');
    sideBtn(r, 'Jita buy').fire('click');
    await flush();
    assert.equal(a.previews, 3, 'a re-price previews again');
    const b = ljRig();
    b.previewRows = [ROWS_OVER];
    const r2 = await ljOpen(b);
    assert.equal(tagsOf(opt(r2, 4), 'small')[0]!.textContent, 'more than 100,000 jobs');
    assert.notEqual(opt(r2, 4).getAttribute('disabled'), null);
    // 3 days splits the 150,000 runs into 50,000 jobs, past the 5,000 a plan holds, so it is off too; 30 days (no split) is not.
    assert.equal(tagsOf(opt(r2, 3), 'small')[0]!.textContent, 'more than 5,000 jobs');
    assert.notEqual(opt(r2, 3).getAttribute('disabled'), null);
    assert.equal(opt(r2, 0).getAttribute('disabled'), null);
  });

  test('5: a refused change writes nothing', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    a.next = { fail: UNREADABLE_TEXT };
    opt(r, 2).fire('click');
    await flush();
    assert.equal(failLine(r), UNREADABLE_TEXT);
    assert.equal(a.saves.length, 0);
    assert.equal(ljPressed(r), '0');
    a.next = { capJobs: [{ node: '35:1', typeId: PYE }] };
    opt(r, 4).fire('click');
    await flush();
    const cj = one(ljRow(r), 'assume-capjobs');
    assert.equal(cj.textContent, 'Pyerite: a 1 day longest job would need more than 100,000 jobs. Choose a longer longest job.');
    assert.equal(cj.className, 'in-err');
    assert.equal(cj.getAttribute('role'), 'alert');
    assert.equal(ljPressed(r), '0');
    assert.equal(a.saves.length, 0);
    assert.equal(failLine(r), '');
    opt(r, 0).fire('click');
    await flush();
    assert.equal(byT(r.root, 'assume-capjobs').length, 0, 'the current cap clears the line');
    assert.equal(a.plans.length, 2, 'the current cap sends no call');
    a.next = {};
    a.saveFail = REPLAN_MOVED_TEXT;
    opt(r, 2).fire('click');
    await flush();
    assert.equal(failLine(r), REPLAN_MOVED_TEXT);
    assert.equal(byT(r.root, 'basis-change').length, 0);
    assert.equal(ljPressed(r), '0');
  });

  test('W1: a cap whose plan passes 5,000 jobs is refused in the cap line, keeps the old cap and writes nothing', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    a.next = { planJobs: 6_001 };
    opt(r, 4).fire('click');
    await flush();
    const cj = one(ljRow(r), 'assume-capjobs');
    assert.equal(cj.textContent, 'A 1 day longest job would need about 6,001 jobs; a plan holds at most 5,000. Choose a longer longest job.');
    assert.equal(cj.className, 'in-err');
    assert.equal(cj.getAttribute('role'), 'alert');
    assert.equal(ljPressed(r), '0', 'the old cap stays pressed');
    assert.equal(a.saves.length, 0, 'nothing is written');
    assert.equal(failLine(r), '', 'a refusal, not a failure');
    a.next = { planJobs: null };
    opt(r, 3).fire('click');
    await flush();
    assert.equal(one(ljRow(r), 'assume-capjobs').textContent, 'A 3 days longest job would need more than 5,000 jobs. Choose a longer longest job.');
    assert.equal(ljPressed(r), '0');
    assert.equal(a.saves.length, 0);
    assert.equal(r.root.textContent.includes(W1_REFUSED), false, 'the re-plan\'s own text is not shown');
  });

  test('6: started jobs ask first; Cancel writes nothing; Change saves; one job reads singular', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    a.next = { started: 2 };
    opt(r, 2).fire('click');
    await flush();
    assert.equal(a.saves.length, 0);
    const q = one(ljRow(r), 'replan-prompt');
    assert.equal(q.className, 'in-notice');
    assert.equal(q.getAttribute('data-k'), 'warn');
    assert.equal(q.getAttribute('role'), 'status');
    assert.equal(tagsOf(q, 'b').length, 0);
    assert.equal(tagsOf(q, 'span')[0]!.textContent, `Longest job: 30 days \u2192 7 days. ${JOBS2} Change anyway?`);
    assert.equal(one(q, 'replan').getAttribute('data-pri'), '1');
    assert.equal(one(q, 'replan').textContent, 'Change');
    assert.equal(one(q, 'replan-cancel').textContent, 'Cancel');
    assert.equal(ljPressed(r), '2', 'the pending pick is pressed');
    assert.equal(opt(r, 3).getAttribute('disabled'), null, 'the rows stay enabled while it asks');
    one(q, 'replan-cancel').fire('click');
    await flush();
    assert.equal(byT(r.root, 'replan-prompt').length, 0);
    assert.equal(ljPressed(r), '0');
    assert.equal(a.saves.length, 0);
    opt(r, 2).fire('click');
    await flush();
    one(r.root, 'replan').fire('click');
    await flush();
    assert.equal(a.saves.length, 1);
    assert.equal(ljPressed(r), '2');
    const b = ljRig();
    const r2 = await ljOpen(b);
    b.next = { started: 1 };
    opt(r2, 2).fire('click');
    await flush();
    assert.equal(tagsOf(one(r2.root, 'replan-prompt'), 'span')[0]!.textContent,
      'Longest job: 30 days \u2192 7 days. 1 job of this plan is already started or delivered; it stays in the project\'s history. Change anyway?');
  });

  test('7: the facts list: title, items, Cancel writes nothing, Change saves; started asks before facts', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    a.next = { facts: [{ id: 'f1', kind: 'job_linked', jobKey: '641:1:0' }, { id: 'f2', kind: 'step_done_manual', nodeKey: '34:1' }] };
    opt(r, 2).fire('click');
    await flush();
    const q = one(ljRow(r), 'replan-facts');
    assert.equal(tagsOf(q, 'b')[0]!.textContent, 'Longest job: 30 days \u2192 7 days. 2 recorded facts no longer fit');
    assert.equal(tagsOf(q, 'span')[0]!.textContent, 'The new plan would change these steps. The facts stay in the project\'s history.');
    assert.equal(tagsOf(q, 'ul')[0]!.className, 'in-facts');
    assert.deepEqual(byT(q, 'replan-fact').map((li) => `${li.getAttribute('data-k')}=${li.textContent}`),
      ['job_linked=Job linked \u00b7 Hurricane, job', 'step_done_manual=Step marked done \u00b7 Tritanium, step']);
    assert.equal(tagsOf(byT(q, 'replan-fact')[0]!, 'span')[0]!.className, 'in-mono');
    one(q, 'replan-later').fire('click');
    await flush();
    assert.equal(byT(r.root, 'replan-facts').length, 0);
    assert.equal(a.saves.length, 0);
    opt(r, 2).fire('click');
    await flush();
    one(r.root, 'replan').fire('click');
    await flush();
    assert.equal(a.saves.length, 1);
    const b = ljRig();
    const r2 = await ljOpen(b);
    b.next = { started: 1, facts: [{ id: 'f1', kind: 'job_linked', jobKey: '641:1:0' }] };
    opt(r2, 2).fire('click');
    await flush();
    assert.equal(byT(r2.root, 'replan-facts').length, 0);
    one(r2.root, 'replan').fire('click');
    await flush();
    assert.equal(b.saves.length, 0);
    assert.equal(tagsOf(one(r2.root, 'replan-facts'), 'b')[0]!.textContent, 'Longest job: 30 days \u2192 7 days. 1 recorded fact no longer fits');
    one(r2.root, 'replan').fire('click');
    await flush();
    assert.equal(b.saves.length, 1);
  });

  test('8: Undo writes, asks about started jobs, and drops its line when the plan moved', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    opt(r, 3).fire('click');
    await flush();
    one(ljRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(a.undos.length, 1);
    assert.equal(a.undos[0]!.k, 0);
    assert.equal(a.undos[0]!.change.n, 1);
    assert.deepEqual(a.undos[0]!.change.newKeys, ['641:1:9']);
    assert.equal((a.undos[0]!.change.summary as { jobsTotal: number }).jobsTotal, 253);
    assert.equal(byT(r.root, 'basis-change').length, 0);
    assert.equal(ljPressed(r), '0');
    // the question
    opt(r, 3).fire('click');
    await flush();
    a.undoQueue = [{ ok: false, ask: 2 }];
    one(ljRow(r), 'change-undo').fire('click');
    await flush();
    const q = one(ljRow(r), 'undo-ask');
    assert.equal(q.getAttribute('data-k'), 'warn');
    assert.equal(tagsOf(q, 'span')[0]!.textContent, `Longest job: 3 days \u2192 30 days. ${JOBS2} Undo anyway?`);
    assert.equal(one(q, 'undo-ask-undo').getAttribute('data-pri'), '1');
    assert.notEqual(one(ljRow(r), 'change-undo').getAttribute('disabled'), null);
    one(q, 'undo-ask-cancel').fire('click');
    await flush();
    assert.equal(byT(r.root, 'undo-ask').length, 0);
    assert.equal(one(ljRow(r), 'change-undo').getAttribute('disabled'), null);
    a.undoQueue = [{ ok: false, ask: 2 }, { ok: false, ask: 3 }];
    one(ljRow(r), 'change-undo').fire('click');
    await flush();
    one(r.root, 'undo-ask-undo').fire('click');
    await flush();
    assert.equal(a.undos.at(-1)!.k, 2);
    assert.match(tagsOf(one(r.root, 'undo-ask'), 'span')[0]!.textContent, /^Longest job: 3 days \u2192 30 days\. 3 jobs of this plan/);
    one(r.root, 'undo-ask-undo').fire('click');
    await flush();
    assert.equal(a.undos.at(-1)!.k, 3);
    assert.equal(byT(r.root, 'undo-ask').length, 0);
    assert.equal(byT(r.root, 'basis-change').length, 0);
    assert.equal(ljPressed(r), '0');
    // a failure other than a moved plan keeps the line
    opt(r, 3).fire('click');
    await flush();
    a.undoQueue = [{ ok: false, state: 'failed', message: 'The store is busy.' }];
    one(ljRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(failLine(r), 'The store is busy.');
    assert.equal(byT(ljRow(r), 'basis-change').length, 1);
    // a moved plan drops it
    a.undoQueue = [{ ok: false, state: 'failed', message: REPLAN_MOVED_TEXT }];
    one(ljRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(failLine(r), REPLAN_MOVED_TEXT);
    assert.equal(byT(r.root, 'basis-change').length, 0);
  });

  test('9: one change in flight: every control locked and a second click sends no call', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    assert.equal(a.previews, 1);
    const g = gate();
    a.planGate = g.p;
    opt(r, 2).fire('click');
    await flush();
    assert.equal(one(r.root, 'assumptions').getAttribute('aria-busy'), 'true');
    for (const b of byT(ljRow(r), 'longest-opt')) assert.notEqual(b.getAttribute('disabled'), null);
    opt(r, 3).fire('click');
    sideBtn(r, 'Jita buy').fire('click');
    await flush();
    assert.deepEqual(a.plans, [604_800]);
    g.open();
    await flush();
    assert.equal(a.saves.length, 1);
    assert.equal(one(r.root, 'assumptions').getAttribute('aria-busy'), null);
  });

  test('9b: a preview that lands after a write started draws nothing', async () => {
    const a = ljRig();
    const g = gate();
    a.previewGate = g.p;
    a.previewRows = [ROWS, null];
    const r = await ljOpen(a);
    opt(r, 3).fire('click');
    await flush();
    g.open();
    await flush();
    assert.equal(a.saves.length, 1);
    assert.deepEqual(smalls(r).slice(0, 5), ['', '', '', '', ''], 'the late answer is dropped');
  });

  test('10: a preview landing after dispose draws nothing', async () => {
    const a = ljRig();
    const g = gate();
    a.previewGate = g.p;
    const r = await ljOpen(a);
    const before = ljRow(r);
    r.view.dispose();
    g.open();
    await flush();
    assert.equal(ljRow(r) === before, true, 'the row is not redrawn');
    assert.deepEqual(smalls(r).slice(0, 5), ['', '', '', '', '']);
  });
});

// ---- One change flow for every job-changing row; Slots per pilot and Invention skills.

describe('T15c2: the carries of the change flow', () => {
  test('11a: a head without a summary writes the change line without Undo (no made-up summary is sent back)', async () => {
    const a = ljRig({ summary0: undefined });
    const r = await ljOpen(a);
    opt(r, 3).fire('click');
    await flush();
    assert.equal(a.saves.length, 1);
    assert.equal(changeLine(r), 'Longest job: 30 days \u2192 3 days \u00b7 finish unknown \u2192 12 d 5 h \u00b7 jobs unknown \u2192 265 \u00b7 Total unknown \u2192 41.90 B ISK');
    assert.equal(byT(ljRow(r), 'change-undo').length, 0, 'no Undo without the summary it would restore');
    assert.equal(one(ljRow(r), 'basis-change').getAttribute('aria-label'), 'Longest job: 30 days \u2192 3 days \u00b7 finish unknown \u2192 12 d 5 h \u00b7 jobs unknown \u2192 265 \u00b7 Total unknown \u2192 41.90 B ISK');
  });

  test('11a2: the change line names only the figures that moved, and says so when none did', async () => {
    const HEAD = 'Longest job: 30 days \u2192 3 days', none = { derived: true, asOf: AS0 };
    const { costTotal: _c, ...noCost } = SUM1;
    for (const [summary0, tail] of [
      [{ ...SUM1, jobsTotal: 253 }, ' \u00b7 jobs 253 \u2192 265'],
      [{ ...SUM1, finishAt: SUM0.finishAt }, ' \u00b7 finish 19 d 6 h \u2192 12 d 5 h'],
      [{ ...SUM1, costTotal: SUM0.costTotal }, ' \u00b7 Total 41.80 B ISK \u2192 41.90 B ISK'],
      [SUM1, ' \u00b7 same finish, same jobs'],
      [{ ...SUM1, finishAt: at(12 * DAY + 5 * 3600 + 1), costTotal: '4190000000100' }, ' \u00b7 same finish, same jobs'],
      [noCost, ' \u00b7 Total unknown \u2192 41.90 B ISK'],
      [none, ' \u00b7 finish unknown \u2192 12 d 5 h \u00b7 jobs unknown \u2192 265 \u00b7 Total unknown \u2192 41.90 B ISK'],
    ] as const) {
      const r = await ljOpen(ljRig({ summary0 }));
      opt(r, 3).fire('click');
      await flush();
      assert.equal(changeLine(r), HEAD + tail);
    }
    // A figure known on neither side is not called the same.
    const r = await ljOpen(ljRig({ summary0: none, summary1: none }));
    opt(r, 3).fire('click');
    await flush();
    assert.equal(changeLine(r), HEAD);
  });

  test('11b: the change line\'s after-values come from the draft\'s summary, not the head read after the save', async () => {
    const a = ljRig({ savedSummary: SUM0 });
    const r = await ljOpen(a);
    opt(r, 3).fire('click');
    await flush();
    assert.equal(changeLine(r), LINE_3D);
  });

  test('11c: the pass-1 counts are kept per head revision: a head moved elsewhere previews again at the next draw', async () => {
    const a = ljRig({ rev: true });
    const r = await ljOpen(a);
    assert.equal(a.previews, 1);
    opt(r, 5).fire('click');
    await flush();
    assert.equal(a.previews, 1, 'the same head asks once');
    a.st.head += 1;
    opt(r, 5).fire('click');
    await flush();
    assert.equal(a.previews, 2, 'a moved head asks again');
    a.next = { pass1Jobs: ROWS };
    opt(r, 3).fire('click');
    await flush();
    assert.equal(a.previews, 2, 'a saved draft\'s pass1Jobs is the new head\'s');
  });
});

// ---- The Slots per pilot row on a saved project's Prices page.

const PILOTS = [{ id: CHAR, name: 'Pilot A' }, { id: ALT, name: 'Pilot B' }];
const TAIL = ' \u00b7 finish 19 d 6 h \u2192 12 d 5 h \u00b7 jobs 253 \u2192 265 \u00b7 Total 41.80 B ISK \u2192 41.90 B ISK';
const slRow = (r: Rig): El => arow(r, 'slots');
const cellOf = (r: Rig, label: string): El => { const c = byT(slRow(r), 'slot-cell').find((x) => x.getAttribute('aria-label') === label); assert.ok(c, label); return c; };
const typeCell = (c: El, v: string): void => { c.value = v; c.fire('input'); };
const setCell = async (r: Rig, label: string, v: string): Promise<void> => { const c = cellOf(r, label); typeCell(c, v); c.fire('change'); await flush(); };
const rowNote = (row: El): string => tagsOf(one(row, 'basis-change'), 'span')[0]!.textContent;
const slOpen = async (a: Lj): Promise<Rig> => { const r = await ljOpen(a); one(slRow(r), 'slots-edit').fire('click'); return r; };
const ctlOf = (row: El): El => row.kids[1]!;

describe('T15c2: the Slots per pilot row', () => {
  test('1: the closed view reads each pilot\'s limits; a limit of a pilot not on the roster reads Character {id}', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { slotLimits: { [String(ALT)]: { manufacturing: 3, reactions: 1 }, '90000003': { science: 2 } } } });
    const r = await ljOpen(a);
    assert.deepEqual(byT(r.root, 'assume-row').map((x) => x.getAttribute('data-id')), ['prices', 'home', 'hauling', 'slots', 'longest']);
    const row = slRow(r);
    assert.equal(row.kids[0]!.textContent, 'Slots per pilot');
    const view = one(row, 'assume-slots');
    assert.equal(view.className, 'ind-slotv');
    assert.deepEqual(byT(view, 'assume-slots-pilot').map((p) => p.textContent),
      ['Pilot A No limit', 'Pilot B 3 \u00b7 No limit \u00b7 1', 'Character 90000003 No limit \u00b7 2 \u00b7 No limit']);
    assert.deepEqual(kids(ctlOf(row)), ['span.ind-slotv[assume-slots]', 'button.in-btn[slots-edit]']);
    assert.equal(one(row, 'slots-edit').textContent, 'Edit');
    assert.equal(one(row, 'slots-edit').getAttribute('aria-expanded'), 'false');
    assert.equal(row.kids[2]!.textContent, 'From your defaults \u00b7 Set on Projects \u203a Defaults');
  });

  test('2: Edit opens the table with Done last; Done closes it', async () => {
    const a = ljRig({ pilots: PILOTS });
    const r = await slOpen(a);
    const table = one(slRow(r), 'slots-table');
    assert.equal(table.className, 'ind-slots');
    assert.deepEqual(byT(table, 'slot-cell').map((c) => c.getAttribute('aria-label')),
      ['Pilot A Manufacturing', 'Pilot A Science', 'Pilot A Reactions', 'Pilot B Manufacturing', 'Pilot B Science', 'Pilot B Reactions']);
    assert.equal(byT(table, 'slot-cell')[0]!.getAttribute('placeholder'), 'No limit');
    assert.equal(byT(table, 'slot-cell')[0]!.className, 'in-input');
    assert.deepEqual(table.kids.filter((k) => k.className === 'ind-th').map((k) => k.textContent), ['Pilot', 'Manufacturing', 'Science', 'Reactions']);
    const ctl = ctlOf(slRow(r));
    const done = ctl.kids[ctl.kids.length - 1]!;
    assert.equal(done.getAttribute('data-t'), 'slots-edit');
    assert.equal(done.textContent, 'Done');
    assert.equal(done.getAttribute('aria-expanded'), 'true');
    done.fire('click');
    assert.equal(byT(slRow(r), 'slots-table').length, 0);
    assert.equal(one(slRow(r), 'slots-edit').getAttribute('aria-expanded'), 'false');
    assert.equal(a.plans.length, 0);
  });

  test('3: a cell change plans with the new limits and fromSlots false, saves, and its line with Undo sits in the Slots row', async () => {
    const a = ljRig({ pilots: PILOTS });
    const r = await slOpen(a);
    await setCell(r, 'Pilot A Manufacturing', '5');
    assert.equal(a.plans.length, 1);
    assert.deepEqual(a.assumes[0]!.slotLimits, { [String(CHAR)]: { manufacturing: 5 } });
    assert.equal(a.assumes[0]!.fromSlots, false);
    assert.equal(a.assumes[0]!.longestJobS, 2_592_000);
    assert.equal(a.saves.length, 1);
    assert.equal(rowNote(slRow(r)), `Slots per pilot: Pilot A Manufacturing No limit \u2192 5${TAIL}`);
    assert.equal(byT(ljRow(r), 'basis-change').length, 0);
    assert.equal(slRow(r).kids[2]!.getAttribute('data-s'), 'changed');
    assert.equal(cellOf(r, 'Pilot A Manufacturing').value, '5');
    one(slRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(a.undos.length, 1);
    assert.equal(a.st.assume.slotLimits, undefined);
    assert.equal(byT(r.root, 'basis-change').length, 0);
  });

  test('4: an empty cell drops its key, then the pilot, then the limits', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { fromSlots: false, slotLimits: { [String(CHAR)]: { manufacturing: 3, science: 2 }, [String(ALT)]: { reactions: 1 } } } });
    const r = await slOpen(a);
    await setCell(r, 'Pilot A Manufacturing', '');
    assert.deepEqual(a.assumes[0]!.slotLimits, { [String(CHAR)]: { science: 2 }, [String(ALT)]: { reactions: 1 } });
    assert.equal(rowNote(slRow(r)), `Slots per pilot: Pilot A Manufacturing 3 \u2192 No limit${TAIL}`);
    await setCell(r, 'Pilot A Science', ' ');
    assert.deepEqual(a.assumes[1]!.slotLimits, { [String(ALT)]: { reactions: 1 } });
    await setCell(r, 'Pilot B Reactions', '');
    assert.equal(a.assumes[2]!.slotLimits, undefined);
    assert.equal('slotLimits' in a.assumes[2]!, false, 'no slotLimits key is left behind');
    assert.equal(a.assumes[2]!.fromSlots, false);
  });

  test('5: a bad cell is marked with the error line and sends nothing; the same value sends nothing', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { slotLimits: { [String(CHAR)]: { manufacturing: 3 } } } });
    const r = await slOpen(a);
    for (const bad of ['x', '501', '-1', '2.5']) {
      await setCell(r, 'Pilot A Science', bad);
      assert.equal(cellOf(r, 'Pilot A Science').getAttribute('aria-invalid'), 'true', bad);
      assert.equal(cellOf(r, 'Pilot A Science').value, bad);
      const err = one(slRow(r), 'slots-error');
      assert.equal(err.textContent, 'A slot limit is a whole number from 0 to 500; leave it empty for no limit.');
      assert.equal(err.getAttribute('role'), 'alert');
      assert.equal(err.className, 'ind-err');
    }
    assert.equal(a.plans.length, 0, 'a bad cell sends nothing');
    await setCell(r, 'Pilot A Science', '');
    assert.equal(a.plans.length, 0, 'putting the cell back sends nothing');
    assert.equal(cellOf(r, 'Pilot A Science').getAttribute('aria-invalid'), null);
    assert.equal(byT(slRow(r), 'slots-error').length, 0);
    await setCell(r, 'Pilot A Manufacturing', ' 3 ');
    assert.equal(a.plans.length, 0, 'the same value sends nothing');
    assert.equal(cellOf(r, 'Pilot A Manufacturing').value, '3');
  });

  test('6: Reset plans with your default limits and fromSlots true, even when they are equal', async () => {
    const lim = { [String(CHAR)]: { manufacturing: 2 } };
    const a = ljRig({ pilots: PILOTS, defaultSlots: lim, assume: { fromSlots: false, slotLimits: { [String(CHAR)]: { manufacturing: 7 } } } });
    const r = await ljOpen(a);
    const mk = slRow(r).kids[2]!;
    assert.equal(mk.textContent, 'Changed for this project \u00b7 Reset');
    one(mk, 'assume-reset').fire('click');
    await flush();
    assert.deepEqual(a.assumes[0]!.slotLimits, lim);
    assert.equal(a.assumes[0]!.fromSlots, true);
    assert.equal(rowNote(slRow(r)), `Slots per pilot: back to your defaults${TAIL}`);
    const b = ljRig({ pilots: PILOTS, defaultSlots: lim, assume: { fromSlots: false, slotLimits: structuredClone(lim) } });
    const r2 = await ljOpen(b);
    one(slRow(r2).kids[2]!, 'assume-reset').fire('click');
    await flush();
    assert.equal(b.plans.length, 1, 'equal limits still go through the flow');
    assert.equal(b.assumes[0]!.fromSlots, true);
    const c = ljRig({ pilots: PILOTS, assume: { fromSlots: false, slotLimits: lim } });
    const r3 = await ljOpen(c);
    one(slRow(r3).kids[2]!, 'assume-reset').fire('click');
    await flush();
    assert.equal(c.assumes[0]!.slotLimits, undefined, 'no default limits: none');
  });

  test('7: Tab and Shift+Tab from a committed cell land on the next and previous cell after the redraw', async () => {
    const a = ljRig({ pilots: PILOTS });
    const r = await slOpen(a);
    const c0 = cellOf(r, 'Pilot A Manufacturing');
    c0.focus();
    typeCell(c0, '4');
    moveFocus(c0, cellOf(r, 'Pilot A Science'), { tab: 'next' });
    await flush();
    assert.equal(a.saves.length, 1);
    assert.equal(doc.activeElement === cellOf(r, 'Pilot A Science'), true, 'Tab lands on the next cell drawn again');
    const c2 = cellOf(r, 'Pilot B Manufacturing');
    c2.focus();
    typeCell(c2, '6');
    moveFocus(c2, cellOf(r, 'Pilot A Reactions'), { tab: 'prev' });
    await flush();
    assert.equal(a.saves.length, 2);
    assert.equal(doc.activeElement === cellOf(r, 'Pilot A Reactions'), true, 'Shift+Tab lands on the previous cell drawn again');
    const last = cellOf(r, 'Pilot B Reactions');
    last.focus();
    typeCell(last, '1');
    moveFocus(last, null, { tab: 'next' });
    await flush();
    assert.equal(a.saves.length, 3);
    assert.equal(doc.activeElement === one(slRow(r), 'slots-edit'), true, 'Tab from the last cell lands on Done');
  });

  test('10: the flow in the Slots row: its words in the questions, Cancel writes nothing, the refusal sits there, one change at a time', async () => {
    const a = ljRig({ pilots: PILOTS });
    const r = await slOpen(a);
    a.next = { started: 2 };
    await setCell(r, 'Pilot A Manufacturing', '5');
    const q = one(slRow(r), 'replan-prompt');
    assert.equal(tagsOf(q, 'span')[0]!.textContent, `Slots per pilot: Pilot A Manufacturing No limit \u2192 5. ${JOBS2} Change anyway?`);
    assert.equal(byT(ljRow(r), 'replan-prompt').length, 0);
    one(q, 'replan-cancel').fire('click');
    await flush();
    assert.equal(a.saves.length, 0, 'Cancel writes nothing');
    assert.equal(byT(r.root, 'replan-prompt').length, 0);
    a.next = { facts: [{ id: 'f1', kind: 'job_linked', jobKey: '641:1:0' }] };
    await setCell(r, 'Pilot A Manufacturing', '5');
    const fx = one(slRow(r), 'replan-facts');
    assert.equal(tagsOf(fx, 'b')[0]!.textContent, 'Slots per pilot: Pilot A Manufacturing No limit \u2192 5. 1 recorded fact no longer fits');
    one(fx, 'replan-later').fire('click');
    await flush();
    assert.equal(a.saves.length, 0);
    a.next = { capJobs: [{ node: '35:1', typeId: PYE }] };
    await setCell(r, 'Pilot A Manufacturing', '5');
    assert.equal(byT(slRow(r), 'assume-capjobs').length, 1, 'the refusal sits in the Slots row');
    assert.equal(byT(ljRow(r), 'assume-capjobs').length, 0);
    const ctl = ctlOf(slRow(r));
    assert.equal(ctl.kids[ctl.kids.length - 1]!.getAttribute('data-t'), 'slots-edit', 'Done stays last');
    a.next = {};
    const g = gate();
    a.planGate = g.p;
    await setCell(r, 'Pilot A Manufacturing', '5');
    const n = a.plans.length;
    assert.equal(cellOf(r, 'Pilot B Science').getAttribute('disabled'), '');
    opt(r, 3).fire('click');
    one(slRow(r), 'slots-edit').fire('click');
    await setCell(r, 'Pilot B Science', '2');
    await flush();
    assert.equal(a.plans.length, n, 'a click in another row or cell sends nothing while a change runs');
    g.open();
    await flush();
    assert.equal(a.saves.length, 1);
    assert.equal(a.plans.length, n);
  });
});

describe('T15c2-f1: a second edit while a change question is open (Slots)', () => {
  const head = { [String(CHAR)]: { manufacturing: 10 } };
  test('a second cell builds on the question: both cells in the plan, the question, the change line and the Undo', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { slotLimits: head } });
    const r = await slOpen(a);
    a.next = { started: 2 };
    await setCell(r, 'Pilot A Manufacturing', '8');
    await setCell(r, 'Pilot A Science', '4');
    assert.deepEqual(a.assumes[1]!.slotLimits, { [String(CHAR)]: { manufacturing: 8, science: 4 } });
    const text = 'Slots per pilot: Pilot A Manufacturing 10 \u2192 8, Pilot A Science No limit \u2192 4';
    assert.equal(tagsOf(one(slRow(r), 'replan-prompt'), 'span')[0]!.textContent, `${text}. ${JOBS2} Change anyway?`);
    one(r.root, 'replan').fire('click');
    await flush();
    assert.equal(a.saves.length, 1);
    assert.equal(rowNote(slRow(r)), `${text}${TAIL}`);
    a.undoQueue = [{ ok: false, ask: 2 }];
    one(slRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(tagsOf(one(slRow(r), 'undo-ask'), 'span')[0]!.textContent,
      `Slots per pilot: Pilot A Manufacturing 8 \u2192 10, Pilot A Science 4 \u2192 No limit. ${JOBS2} Undo anyway?`);
  });

  test('a cell put back to the head value closes the question with no call', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { slotLimits: head } });
    const r = await slOpen(a);
    a.next = { started: 2 };
    await setCell(r, 'Pilot A Manufacturing', '8');
    assert.equal(a.plans.length, 1);
    await setCell(r, 'Pilot A Manufacturing', '10');
    assert.equal(a.plans.length, 1, 'no plan call');
    assert.equal(byT(r.root, 'replan-prompt').length, 0, 'the question is closed');
    assert.equal(cellOf(r, 'Pilot A Manufacturing').value, '10');
    assert.equal(a.saves.length, 0);
  });
});

describe('T15c2-f1 carry: a question open in another row, and a chain of edits', () => {
  const head = { [String(CHAR)]: { manufacturing: 10 } };
  test('a Longest question is open and a Slots cell commits: the plan builds on the head cap and the question moves to Slots', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { slotLimits: head } });
    const r = await slOpen(a);
    a.next = { started: 2 };
    opt(r, 2).fire('click');
    await flush();
    assert.equal(byT(ljRow(r), 'replan-prompt').length, 1, 'the Longest question is open');
    await setCell(r, 'Pilot A Manufacturing', '8');
    const last = a.assumes[a.assumes.length - 1]!;
    assert.equal(last.longestJobS, 2_592_000, 'the plan carries the head cap, not the open Longest pick');
    assert.deepEqual(last.slotLimits, { [String(CHAR)]: { manufacturing: 8 } });
    assert.equal(byT(ljRow(r), 'replan-prompt').length, 0, 'the Longest question is gone');
    assert.equal(byT(slRow(r), 'replan-prompt').length, 1, 'the Slots question stands');
    assert.equal(a.saves.length, 0);
  });

  test('an Undo question is open and a Slots cell commits: the plan builds on the head', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { slotLimits: head } });
    const r = await slOpen(a);
    a.next = {};
    opt(r, 3).fire('click');
    await flush();
    assert.equal(a.saves.length, 1);
    a.undoQueue = [{ ok: false, ask: 2 }];
    one(ljRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(byT(ljRow(r), 'undo-ask').length, 1, 'the Undo question is open');
    a.next = { started: 2 };
    await setCell(r, 'Pilot A Manufacturing', '8');
    const last = a.assumes[a.assumes.length - 1]!;
    assert.equal(last.longestJobS, 259_200, 'the plan builds on the saved head, not on the undone state');
    assert.deepEqual(last.slotLimits, { [String(CHAR)]: { manufacturing: 8 } });
    assert.equal(byT(ljRow(r), 'undo-ask').length, 0, 'the Undo question is replaced');
  });

  test('an Undo question is open and an Invention cell commits: the plan builds on the head', async () => {
    const H = { science1: 5, science2: 5, encryption: 5, fromSkills: true };
    const a = ljRig({ invDefault: null, assume: { invention: H } });
    const r = await ljOpen(a);
    a.next = {};
    opt(r, 3).fire('click');
    await flush();
    a.undoQueue = [{ ok: false, ask: 2 }];
    one(ljRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(byT(ljRow(r), 'undo-ask').length, 1);
    one(invRow(r), 'inv-edit').fire('click');
    a.next = { started: 2 };
    await setInv(r, 0, '4');
    const last = a.assumes[a.assumes.length - 1]!;
    assert.equal(last.longestJobS, 259_200, 'the plan builds on the saved head');
    assert.deepEqual(last.invention, { science1: 4, science2: 5, encryption: 5, fromSkills: false });
    assert.equal(byT(ljRow(r), 'undo-ask').length, 0, 'the Undo question is replaced');
  });

  test('three edits in one row: the question text reads head to the final value', async () => {
    const a = ljRig({ pilots: PILOTS, assume: { slotLimits: head } });
    const r = await slOpen(a);
    a.next = { started: 2 };
    await setCell(r, 'Pilot A Manufacturing', '8');
    await setCell(r, 'Pilot A Manufacturing', '6');
    await setCell(r, 'Pilot A Manufacturing', '4');
    assert.equal(tagsOf(one(slRow(r), 'replan-prompt'), 'span')[0]!.textContent,
      `Slots per pilot: Pilot A Manufacturing 10 \u2192 4. ${JOBS2} Change anyway?`);
    assert.deepEqual(a.assumes[a.assumes.length - 1]!.slotLimits, { [String(CHAR)]: { manufacturing: 4 } });
  });
});

// ---- The Invention skills row on a saved project's Prices page.

const INV_HINT_TEXT = 'Lowest level among the ticked pilots. Set your own for this project.';
const invRow = (r: Rig): El => arow(r, 'invention');
const invCell = (r: Rig, i: number): El => { const c = byT(invRow(r), 'inv-level').find((x) => x.getAttribute('data-id') === String(i)); assert.ok(c, `level ${i}`); return c; };
const setInv = async (r: Rig, i: number, v: string): Promise<void> => { const c = invCell(r, i); typeCell(c, v); c.fire('change'); await flush(); };
const INV432 = { science1: 4, science2: 3, encryption: 2 };

describe('T15c2: the Invention skills row', () => {
  test('8a: closed it reads the project\'s levels, then the hint, then Edit; the fallbacks are the head input, then 0/0/0', async () => {
    const a = ljRig({ invDefault: { science1: 1, science2: 1, encryption: 1 }, assume: { invention: { ...INV432, fromSkills: true } } });
    const r = await ljOpen(a);
    assert.deepEqual(byT(r.root, 'assume-row').map((x) => x.getAttribute('data-id')), ['prices', 'home', 'hauling', 'longest', 'invention']);
    const row = invRow(r);
    assert.equal(row.kids[0]!.textContent, 'Invention skills');
    assert.deepEqual(kids(ctlOf(row)), ['span.in-mono[assume-inv]', 'span.in-dim', 'button.in-btn[inv-edit]']);
    assert.equal(one(row, 'assume-inv').textContent, 'Science 4 \u00b7 Science 3 \u00b7 Encryption 2');
    assert.equal(ctlOf(row).kids[1]!.textContent, INV_HINT_TEXT);
    assert.equal(one(row, 'inv-edit').textContent, 'Edit');
    assert.equal(one(row, 'inv-edit').getAttribute('aria-expanded'), 'false');
    assert.equal(row.kids[2]!.textContent, 'From your pilots', 'fromSkills: not changed');
    const b = ljRig({ invDefault: null, headInvention: { science1: 2, science2: 2, encryption: 1 } });
    assert.equal(one(invRow(await ljOpen(b)), 'assume-inv').textContent, 'Science 2 \u00b7 Science 2 \u00b7 Encryption 1');
    const c = ljRig({ invDefault: null });
    assert.equal(one(invRow(await ljOpen(c)), 'assume-inv').textContent, 'Science 0 \u00b7 Science 0 \u00b7 Encryption 0');
    const e = ljRig({ invDefault: null, assume: { invention: { ...INV432, fromSkills: false } } });
    assert.equal(invRow(await ljOpen(e)).kids[2]!.textContent, 'Changed for this project \u00b7 Reset');
  });

  test('8b: open it shows the levels, the hint and Done; a change plans with fromSkills false; bad values and the same value send nothing', async () => {
    const a = ljRig({ invDefault: null, assume: { invention: { ...INV432, fromSkills: true } } });
    const r = await ljOpen(a);
    one(invRow(r), 'inv-edit').fire('click');
    assert.deepEqual(kids(ctlOf(invRow(r))), ['span.ind-lvls[inv-levels]', 'span.in-dim', 'button.in-btn[inv-edit]']);
    assert.equal(one(invRow(r), 'inv-edit').textContent, 'Done');
    assert.equal(one(invRow(r), 'inv-edit').getAttribute('aria-expanded'), 'true');
    assert.deepEqual(byT(invRow(r), 'inv-level').map((x) => x.getAttribute('aria-label')), ['First science level (0 to 5)', 'Second science level (0 to 5)', 'Encryption level (0 to 5)']);
    assert.deepEqual(byT(invRow(r), 'inv-level').map((x) => (x.parentNode as El).textContent), ['Science ', 'Science ', 'Encryption '], 'the visible names stay as drawn');
    for (const v of ['6', '-1', '2.5', '']) {
      await setInv(r, 1, v);
      assert.equal(invCell(r, 1).getAttribute('aria-invalid'), 'true', `${JSON.stringify(v)} is invalid`);
    }
    assert.equal(a.plans.length, 0, 'a bad value sends nothing');
    await setInv(r, 1, '3');
    assert.equal(a.plans.length, 0, 'the same value sends nothing');
    assert.equal(invCell(r, 1).getAttribute('aria-invalid'), null);
    await setInv(r, 1, '5');
    assert.deepEqual(a.assumes[0]!.invention, { science1: 4, science2: 5, encryption: 2, fromSkills: false });
    assert.equal(a.saves.length, 1);
    assert.equal(rowNote(invRow(r)), `Invention skills: Science 4 \u00b7 Science 3 \u00b7 Encryption 2 \u2192 Science 4 \u00b7 Science 5 \u00b7 Encryption 2${TAIL}`);
    assert.equal(invRow(r).kids[2]!.textContent, 'Changed for this project \u00b7 Reset');
    a.undoQueue = [{ ok: false, ask: 2 }];
    one(invRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(tagsOf(one(invRow(r), 'undo-ask'), 'span')[0]!.textContent,
      `Invention skills: Science 4 \u00b7 Science 5 \u00b7 Encryption 2 \u2192 Science 4 \u00b7 Science 3 \u00b7 Encryption 2. ${JOBS2} Undo anyway?`);
  });

  test('9: Reset plans with your pilots\' levels and fromSkills true; an unreadable default shows the failure line and sends nothing', async () => {
    const a = ljRig({ invDefault: { science1: 1, science2: 2, encryption: 3 }, assume: { invention: { ...INV432, fromSkills: false } } });
    const r = await ljOpen(a);
    one(invRow(r).kids[2]!, 'assume-reset').fire('click');
    await flush();
    assert.equal(a.invReads, 1);
    assert.deepEqual(a.assumes[0]!.invention, { science1: 1, science2: 2, encryption: 3, fromSkills: true });
    assert.equal(rowNote(invRow(r)), `Invention skills: back to your pilots\' levels${TAIL}`);
    const b = ljRig({ invDefault: null, assume: { invention: { ...INV432, fromSkills: false } } });
    const r2 = await ljOpen(b);
    one(invRow(r2).kids[2]!, 'assume-reset').fire('click');
    await flush();
    assert.equal(one(invRow(r2), 'assume-capjobs').textContent, 'Your pilots\' skills could not be read.', 'the refusal sits in the Invention row');
    assert.equal(failLine(r2), '', 'not in the section');
    assert.equal(b.plans.length, 0);
    assert.equal(b.saves.length, 0);
  });

  test('9b: an unreadable default after a saved change keeps that change line and its Undo', async () => {
    const a = ljRig({ invDefault: null, assume: { invention: { ...INV432, fromSkills: true } } });
    const r = await ljOpen(a);
    one(invRow(r), 'inv-edit').fire('click');
    await setInv(r, 1, '5');
    assert.equal(a.saves.length, 1);
    const line = rowNote(invRow(r));
    one(invRow(r), 'assume-reset').fire('click');
    await flush();
    assert.equal(one(invRow(r), 'assume-capjobs').textContent, 'Your pilots\' skills could not be read.');
    assert.equal(failLine(r), '');
    assert.equal(rowNote(invRow(r)), line, 'the change line stays');
    assert.equal(one(invRow(r), 'change-undo').textContent, 'Undo');
    assert.equal(one(invRow(r), 'change-undo').getAttribute('disabled'), null, 'the Undo stays usable');
    assert.equal(a.plans.length, 1, 'the failed read planned nothing');
    assert.equal(a.saves.length, 1);
  });
});

describe('T15c2-f1: a second edit while a change question is open (Invention)', () => {
  const H = { science1: 5, science2: 5, encryption: 5, fromSkills: true };
  test('the second edit builds on the question; the texts read head to plan', async () => {
    const a = ljRig({ invDefault: null, assume: { invention: H } });
    const r = await ljOpen(a);
    one(invRow(r), 'inv-edit').fire('click');
    a.next = { started: 2 };
    await setInv(r, 0, '4');
    await setInv(r, 1, '3');
    assert.deepEqual(a.assumes[1]!.invention, { science1: 4, science2: 3, encryption: 5, fromSkills: false });
    const text = 'Invention skills: Science 5 \u00b7 Science 5 \u00b7 Encryption 5 \u2192 Science 4 \u00b7 Science 3 \u00b7 Encryption 5';
    assert.equal(tagsOf(one(invRow(r), 'replan-prompt'), 'span')[0]!.textContent, `${text}. ${JOBS2} Change anyway?`);
    one(r.root, 'replan').fire('click');
    await flush();
    assert.equal(rowNote(invRow(r)), `${text}${TAIL}`);
    a.undoQueue = [{ ok: false, ask: 2 }];
    one(invRow(r), 'change-undo').fire('click');
    await flush();
    assert.equal(tagsOf(one(invRow(r), 'undo-ask'), 'span')[0]!.textContent,
      `Invention skills: Science 4 \u00b7 Science 3 \u00b7 Encryption 5 \u2192 Science 5 \u00b7 Science 5 \u00b7 Encryption 5. ${JOBS2} Undo anyway?`);
  });

  test('a level put back to the head closes the question with no call', async () => {
    const a = ljRig({ invDefault: null, assume: { invention: H } });
    const r = await ljOpen(a);
    one(invRow(r), 'inv-edit').fire('click');
    a.next = { started: 2 };
    await setInv(r, 0, '4');
    assert.equal(a.plans.length, 1);
    await setInv(r, 0, '5');
    assert.equal(a.plans.length, 1, 'no plan call');
    assert.equal(byT(r.root, 'replan-prompt').length, 0);
    assert.equal(invCell(r, 0).value, '5');
  });
});

test('T10 carry: the market column follows the held My market after a re-price, not the market the page was mounted on', async () => {
  const M1 = { v: 1, kind: 'hub', hub: 'dodixie' } as never;
  const M2 = { v: 1, kind: 'hub', hub: 'amarr' } as never;
  const mounted: StoredBasis = { v: 1, side: 'market', hub: 'jita', market: M1 };
  const defaults: StoredBasis = { v: 1, side: 'market', hub: 'jita', market: M2 };
  const p = projectRig(mounted);
  const r = await rig({ project: { ...p.project, market: { basis: defaults, name: 'Home' } } });
  await open(r);
  const asked: unknown[] = [];
  const requestMarket = r.cache.requestMarket.bind(r.cache);
  r.cache.requestMarket = ((m: never, ids: number[]) => { asked.push(m); return requestMarket(m, ids); }) as never;
  await choosePrice(r, 'sell');
  one(r.root, 'reprice-confirm').fire('click');
  await land(r);
  await choosePrice(r, 'market');
  one(r.root, 'reprice-confirm').fire('click');
  await land(r);
  assert.equal(p.calls.length, 2, 'two accepted re-prices');
  assert.equal(JSON.stringify(p.calls[1]), JSON.stringify(defaults), 'back to My market sends the defaults market');
  assert.equal(asked.length > 0, true, 'the market is read after the switch');
  assert.equal(asked.every((m) => JSON.stringify(m) === JSON.stringify(hubOf('amarr'))), true, 'every read is for the held market, never the mounted one');
});

// ---- Keyboard: a redraw of Assumptions puts a focus it dropped back on the same control, else on its row's first enabled
// control; a focus that sits on a live control outside the section stays where it is.

describe('P3: the keyboard focus across a redraw of the Prices page\'s Assumptions', () => {
  const focused = (): El | null => doc.activeElement as El | null;
  const press = (e: El): void => { e.focus(); e.fire('click'); };
  const is = (want: El, what: string): void => { const a = focused(); assert.equal(a === want, true, `${what}: the focus is on ${a === null ? 'nothing' : `${a.tag}[${a.getAttribute('data-t')}]`}`); };

  test('haul-edit lands on the first field of the opened form; Cancel lands on haul-edit', async () => {
    const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
    const r = await rig({ project: p.project });
    press(one(arow(r, 'hauling'), 'haul-edit'));
    is(one(r.root, 'defaults-rate'), 'Edit');
    press(one(r.root, 'haul-cancel'));
    is(one(r.root, 'haul-edit'), 'Cancel');
  });

  test('hauling Save closes the form and lands on haul-edit', async () => {
    const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
    const r = await rig({ project: p.project });
    one(r.root, 'haul-edit').fire('click');
    typeHaul(r, 'rate', '900');
    press(one(r.root, 'haul-save'));
    await flush();
    assert.equal(p.calls.length, 1, 'the changed haul re-priced');
    assert.equal(byT(r.root, 'haul-form').length, 0, 'the form closed');
    is(one(r.root, 'haul-edit'), 'Save');
  });

  test('the Home change button keeps the focus as Done and as Change', async () => {
    const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
    const r = await rig({ project: p.project });
    press(one(r.root, 'assume-home-change'));
    is(one(r.root, 'assume-home-change'), 'Change');
    assert.equal(one(r.root, 'assume-home-change').textContent, 'Done');
    press(one(r.root, 'assume-home-change'));
    is(one(r.root, 'assume-home-change'), 'Done');
  });

  test('the side toggle keeps the focus on the pressed side; Undo whose note goes away lands on the row\'s first enabled control', async () => {
    const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
    const r = await rig({ project: p.project });
    press(sideBtn(r, 'Jita buy'));
    await flush();
    assert.equal(p.calls.length, 1);
    is(sideBtn(r, 'Jita buy'), 'the side toggle');
    press(one(r.root, 'change-undo'));
    await flush();
    assert.equal(byT(r.root, 'basis-change').length, 0, 'the note went away');
    is(sideBtn(r, 'Jita sell'), 'Undo');
  });

  test('Reset lands on the row\'s first enabled control', async () => {
    const p = oldRig(CHANGED, DEFAULTS, T(1300n, 1200n));
    const r = await rig({ project: p.project });
    press(one(arow(r, 'hauling'), 'assume-reset'));
    await flush();
    assert.equal(p.calls.length, 1);
    assert.equal(byT(arow(r, 'hauling'), 'assume-reset').length, 0, 'the mark has no Reset now');
    is(one(r.root, 'haul-edit'), 'Reset');
  });

  test('Use my defaults lands on the Hauling row\'s Edit', async () => {
    const p = oldRig({ v: 1, side: 'buy', hub: 'jita' }, DEFAULTS);
    const r = await rig({ project: p.project });
    one(r.root, 'use-defaults').focus();
    await useDefaults(r);
    assert.equal(p.calls.length, 1);
    is(one(r.root, 'haul-edit'), 'Use my defaults');
  });

  test('a Longest preset keeps the focus on itself', async () => {
    const a = ljRig();
    const r = await ljOpen(a);
    press(opt(r, 3));
    await flush();
    assert.deepEqual(a.plans, [259_200]);
    is(opt(r, 3), 'the preset');
  });

  test('a redraw while the focus is on a live control outside the section does not move it', async () => {
    const p = oldRig(V2_HELD, DEFAULTS, T(1300n, 1200n));
    const r = await rig({ project: p.project });
    press(sideBtn(r, 'Jita buy'));
    const search = one(r.root, 'price-search');
    search.focus();
    await flush();
    assert.equal(p.calls.length, 1);
    is(search, 'the search field');
  });
});

// ---- the product's own price row (board frames 32-39) ---------------------------------------------------------------------

const prodRows = (r: Rig): El[] => byT(r.root, 'product-row');
const compare = (r: Rig): string[] => byT(r.root, 'product-compare').map((n) => n.textContent);
const beforeIn = (root: El, a: string, b: string): boolean => { const all = root.querySelectorAll('[data-t]').map((n) => n.getAttribute('data-t')); return all.indexOf(a) >= 0 && all.indexOf(a) < all.indexOf(b); };

test('product row: a priced product has a row above the materials with the S / B / M line', async () => {
  const r = await rig({ product: { hub: 2000, order: 2100 } });
  await open(r);
  assert.equal(prodRows(r).length, 1);
  assert.equal(one(r.root, 'product-rows').getAttribute('data-t'), 'product-rows');
  assert.ok(beforeIn(r.root, 'product-rows', 'materials'), 'the product rows sit above the materials');
  const pr = one(r.root, 'product-row');
  assert.equal(pr.getAttribute('data-id'), String(HURRICANE));
  assert.equal(one(pr, 'prod-name').textContent, 'Hurricane');
  assert.equal(one(pr, 'prod-qty').textContent, '1');
  const w = pr.parent!;
  assert.equal(one(w, 'px-sell').textContent, 'S2,100', 'the best order of the book the plan pays');
  assert.equal(one(w, 'px-mine').textContent.startsWith('M2,100'), true);
  assert.equal(byT(w, 'px-buy').length, 1);
  assert.equal(byT(r.root, 'material-row').length, 2, 'the materials stay two rows');
});

test('product row: a market with no sell orders for the product says so on the M value', async () => {
  const r = await rig({ product: { hub: 2000 }, market: { v: 1, kind: 'hub', hub: 'amarr' } });
  await open(r);
  const w = one(r.root, 'product-row').parent!;
  assert.equal(one(w, 'px-mine').textContent.startsWith('MNo sell orders at'), true);
  assert.equal(one(w, 'px-sell').textContent, 'S\u2014', 'the hub book was read too, and it has none');
});

test('product row: the product is not counted in Recipe types, the materials sum or the price line', async () => {
  const r = await rig({ product: { hub: 2000, order: 2100 } });
  await open(r);
  assert.ok(r.root.textContent.includes('Recipe: 2 material types'));
  assert.equal(one(r.root, 'price-line').kids[0]!.textContent, 'All 2 types have depth prices.');
  const sum = byT(r.root, 'material-row').map((m) => one(m, 'mat-total').textContent.replace(/[,.]/g, '')).reduce((a, t) => a + BigInt(t), 0n);
  assert.equal(one(r.root, 'total-amount').textContent.replace(/[,. ISK]/g, ''), sum.toString());
  assert.equal(byT(r.root, 'total-note').length, 0);
});

test('product row: the compare line says which is cheaper, and says partial when a material has no price', async () => {
  const dear = await rig({ product: { hub: 20000, order: 20000 } });
  await open(dear);
  assert.equal(one(dear.root, 'total-amount').textContent, '10,700.00 ISK');
  assert.deepEqual(compare(dear), ['Materials 10,700.00, buy the Hurricane 20,000.00.']);
  assert.ok(beforeIn(dear.root, 'total-amount', 'product-compare'), 'the line sits under the materials total');
  const cheap = await rig({ product: { hub: 5000, order: 5000 } });
  await open(cheap);
  assert.deepEqual(compare(cheap), ['Buying the Hurricane (5,000.00) costs less than its materials (10,700.00).']);
  const part = await rig({ product: { hub: 20000, order: 20000 }, noPye: true });
  await open(part);
  assert.deepEqual(compare(part), ['Materials so far 4,400.00 (partial), buy the Hurricane 20,000.00.']);
});

test('product row: a recipe that makes 40 per run compares one run of materials with 40 units of the product', async () => {
  // Unit price 500: one unit (500) is below the materials (10,700), but the 40 units one run makes cost 20,000.
  const dear = await rig({ product: { hub: 500, order: 500 }, perRun: 40 });
  await open(dear);
  assert.equal(one(dear.root, 'prod-qty').textContent, '40');
  assert.equal(one(dear.root, 'prod-total').textContent, '20,000.00');
  assert.deepEqual(compare(dear), ['Materials 10,700.00, buy the Hurricane 20,000.00.']);
  const cheap = await rig({ product: { hub: 200, order: 200 }, perRun: 40 });
  await open(cheap);
  assert.deepEqual(compare(cheap), ['Buying the Hurricane (8,000.00) costs less than its materials (10,700.00).']);
});

test('product row: a product with no price shows its own state and no compare line, and never blocks the materials', async () => {
  const r = await rig({ product: { hub: null } });
  await open(r);
  assert.equal(prodRows(r).length, 1);
  assert.notEqual(one(r.root, 'prod-state').getAttribute('data-s'), 'depth');
  assert.equal(one(r.root, 'prod-unit').textContent, '—');
  assert.deepEqual(compare(r), []);
  assert.equal(one(r.root, 'total-amount').textContent, '10,700.00 ISK');
});

test('product row: the product id is requested from the cache with the materials', async () => {
  const r = await rig({ product: { hub: 2000, order: 2000 } });
  const asked: number[][] = [];
  const req = r.cache.request.bind(r.cache);
  r.cache.request = (ids: number[]) => { asked.push([...ids]); return req(ids); };
  await open(r);
  assert.ok(asked.some((ids) => ids.includes(HURRICANE) && ids.includes(TRIT) && ids.includes(PYE)), JSON.stringify(asked));
});

// ---- The estimate mark (0.7.10): the stored total at rest, its mark, and Re-price at the held side.

type Lacks = { books?: number; formulas?: number };
const marked = (p: ReturnType<typeof oldRig>, lacks: Lacks | undefined, total = '65280000000000'): ProjectPrices => ({
  ...p.project, summary: () => ({ derived: true, asOf: '2026-12-01T10:00:00Z', costTotal: total, ...(lacks === undefined ? {} : { costLacks: lacks }) }),
});
const TOT = 65_280_000_000_000n;
const prow = (r: Rig): El => arow(r, 'prices');

test('mark: a project whose total was made before every book was read shows the chip, the stored total and the reason in its Prices row', async () => {
  const r = await rig({ project: marked(oldRig(V2_HELD, DEFAULTS, [TOT]), { books: 12 }) });
  const row = prow(r);
  const chip = one(row, 'estimate-chip');
  assert.equal(chip.getAttribute('class'), 'in-chip');
  assert.equal(chip.getAttribute('data-s'), 'esi');
  assert.equal(chip.textContent, 'Estimate');
  assert.equal(one(row, 'estimate-note').textContent, 'Stored total 652.80 B ISK is an estimate: the order books of 12 items were not read. Re-price reads them.');
  assert.equal(one(row, 'estimate-note').getAttribute('class'), 'in-note');
});

test('mark: one book reads in the singular; an older project, or one with only formulas left out, shows neither chip nor note', async () => {
  const one1 = await rig({ project: marked(oldRig(V2_HELD, DEFAULTS, [TOT]), { books: 1 }) });
  assert.equal(one(prow(one1), 'estimate-note').textContent, 'Stored total 652.80 B ISK is an estimate: the order book of 1 item was not read. Re-price reads it.');
  for (const lacks of [undefined, { formulas: 2 }]) {
    const r = await rig({ project: marked(oldRig(V2_HELD, DEFAULTS), lacks) });
    assert.equal(byT(r.root, 'estimate-chip').length + byT(r.root, 'estimate-note').length, 0);
  }
  const bare = await rig({ project: oldRig(V2_HELD, DEFAULTS).project });
  assert.equal(byT(bare.root, 'estimate-chip').length, 0, 'a page with no summary claims nothing');
});

test('Re-price: a button after the price side, for a v2, a v1 and an absent basis, sends the raw stored basis and says what it did', async () => {
  for (const stored of [V2_HELD, { v: 1, side: 'buy', hub: 'jita' }, undefined]) {
    const p = oldRig(stored, DEFAULTS, T(65_280_000_000_000n, 64_000_000_000_000n));
    const r = await rig({ project: marked(p, undefined) });
    const kids = one(prow(r), 'reprice-now').parent!.kids.map((k) => k.getAttribute('data-t'));
    assert.equal(kids.indexOf('reprice-now') > 0, true, 'after the price side, not before');
    assert.equal(one(r.root, 'reprice-now').textContent, 'Re-price');
    assert.equal(one(r.root, 'reprice-now').getAttribute('class'), 'in-btn');
    one(r.root, 'reprice-now').fire('click');
    one(r.root, 'reprice-now').fire('click');
    await flush();
    assert.equal(p.calls.length, 1, 'a second click while it runs does nothing');
    assert.equal(JSON.stringify(p.calls[0]), JSON.stringify(stored), 'the raw basis, so a v1 or absent one comes back unchanged');
    const side = stored === undefined ? 'Jita sell' : isV2(stored) ? 'Jita sell' : 'Jita buy';
    assert.equal(one(r.root, 'basis-change').textContent.startsWith(`Re-priced at ${side} \u00b7 Total 652.80 B ISK \u2192 640.00 B ISK`), true, one(r.root, 'basis-change').textContent);
    assert.equal(byT(r.root, 'change-undo').length, 0, 'no Undo: it would price at today\'s books again');
  }
});
const isV2 = (b: unknown): boolean => (b as { v?: number } | undefined)?.v === 2;

test('Re-price: what it says when nothing changed, was refused or failed stands under the button too, and nowhere else', async () => {
  const REFUSED = '3 order books could not be read, so nothing was re-priced. Try again in a few minutes.';
  for (const said of ['Nothing changed: the total is the same.', REFUSED, 'The store is busy.']) {
    for (const lacks of [undefined, { books: 3 }]) {
      const p = oldRig(V2_HELD, DEFAULTS, T(65_280_000_000_000n, 64_000_000_000_000n));
      if (said === 'The store is busy.') p.boom(); else p.fail(said);
      const r = await rig({ project: marked(p, lacks) });
      one(r.root, 'reprice-now').fire('click');
      await flush();
      assert.equal(p.calls.length, 1);
      assert.equal(one(prow(r), 'basis-change').textContent, said, 'in the Prices row, where a changed total is said');
      assert.equal(byT(r.root, 'change-undo').length, 0);
      assert.equal(r.root.querySelectorAll('[role="status"]').filter((n) => n.textContent === said).length, 1, 'said once');
      assert.equal(byT(r.root, 'estimate-chip').length, lacks === undefined ? 0 : 1, 'the mark stays');
      p.heal();
      one(r.root, 'reprice-now').fire('click');
      await flush();
      assert.equal(one(prow(r), 'basis-change').textContent.startsWith('Re-priced at Jita sell'), true, 'the next one says its own');
    }
  }
});

test('Re-price: the button is switched off while a write runs, and on again after', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const base = oldRig(V2_HELD, DEFAULTS, T(65_280_000_000_000n, 64_000_000_000_000n));
  const r = await rig({ project: marked({ ...base, project: { ...base.project, reprice: async (b) => { await gate; return base.project.reprice(b); } } }, { books: 2 }) });
  one(r.root, 'reprice-now').fire('click');
  assert.equal(one(r.root, 'reprice-now').getAttribute('disabled') !== null, true);
  release();
  await flush();
  assert.equal(one(r.root, 'reprice-now').getAttribute('disabled'), null);
});

test('Re-price: a change line says when the new total is still an estimate, and leaves out a total that is unknown on both sides', async () => {
  const line = async (totals: (bigint | null)[], was: Lacks | undefined, now: Lacks | undefined): Promise<string> => {
    const p = oldRig(V2_HELD, DEFAULTS, totals as bigint[]);
    let lacks = was;
    const project: ProjectPrices = { ...p.project, summary: () => ({ derived: true, asOf: '2026-12-01T10:00:00Z', costTotal: '1', ...(lacks === undefined ? {} : { costLacks: lacks }) }),
      reprice: async (b) => { const x = await p.project.reprice(b); lacks = now; return x; } };
    const r = await rig({ project });
    one(r.root, 'reprice-now').fire('click');
    await flush();
    return one(r.root, 'basis-change').textContent;
  };
  const two = [65_280_000_000_000n, 64_000_000_000_000n], SAID = 'Re-priced at Jita sell \u00b7 Total 652.80 B ISK \u2192 640.00 B ISK';
  assert.equal(await line(two, { books: 60 }, { books: 58 }), `${SAID} \u00b7 still an estimate, 58 order books not read`);
  assert.equal(await line(two, { books: 2 }, { books: 1 }), `${SAID} \u00b7 still an estimate, 1 order book not read`);
  assert.equal(await line(two, undefined, { books: 3 }), `${SAID} \u00b7 an estimate, 3 order books not read`, 'it was a full total before');
  assert.equal(await line(two, { books: 2 }, { formulas: 1 }), SAID);
  assert.equal(await line([null as never, null as never], undefined, undefined), 'Re-priced at Jita sell', 'no "Total \u2014 \u2192 \u2014"');
  assert.equal(await line([null as never, 64_000_000_000_000n], undefined, undefined), 'Re-priced at Jita sell \u00b7 Total \u2014 \u2192 640.00 B ISK', 'a total that came is said');
  const near = (a: bigint, b: bigint): Promise<string> => line([a, b], undefined, undefined);
  assert.equal(await near(56_201_776_798n, 56_198_000_000n), 'Re-priced at Jita sell \u00b7 Total 562 M ISK, changed by less than shown', 'both read 562 M');
  assert.equal(await near(56_201_776_798n, 56_201_776_798n), 'Re-priced at Jita sell \u00b7 Total 562 M ISK \u2192 562 M ISK', 'the very same total did not change');
});

test('Re-price: the mark goes when the head summary no longer carries it', async () => {
  const p = oldRig(V2_HELD, DEFAULTS, T(65_280_000_000_000n, 64_000_000_000_000n));
  let lacks: Lacks | undefined = { books: 2 };
  const project: ProjectPrices = { ...p.project, summary: () => ({ derived: true, asOf: '2026-12-01T10:00:00Z', costTotal: '1', ...(lacks === undefined ? {} : { costLacks: lacks }) }),
    reprice: async (b) => { const x = await p.project.reprice(b); lacks = undefined; return x; } };
  const r = await rig({ project });
  assert.equal(byT(r.root, 'estimate-chip').length, 1);
  one(r.root, 'reprice-now').fire('click');
  await flush();
  assert.equal(byT(r.root, 'estimate-chip').length + byT(r.root, 'estimate-note').length, 0);
});
