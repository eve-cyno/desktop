// The my-market picker (MyMarketControl in store mode), the control the Prices tab and Projects › Defaults mount. The
// project pages and the wizard show a Home read-only. This file drives the control through a small harness page that draws what
// the picker needs from a page (a product header, price rows with the M value, the entry, the banner and the notice), so the picker behaviour
// tests moved here from prices-page-ui.test.ts keep their assertions. Asserts compare strings and attribute values only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeBroker, FakeClock, settle } from './fakes/esi.js';
import { AS_OF, FakeData, OrdersBook, hubTable, order } from './fakes/data.js';
import { FakeStorage } from './fakes/storage.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache } from '../src/prices/cache.js';
import { STRUCTURE_MARKETS_SCOPE, StructureMarkets } from '../src/prices/structure.js';
import { LOCATION_SCOPE } from '../src/facilities/docked.js';
import { STRUCTURE_SCOPE } from '../src/facilities/prefill.js';
import { Store } from '../src/store/store.js';
import { MARKET_KEY, facKey } from '../src/store/keys.js';
import type { FacilityProfile, MyMarket } from '../src/store/schema.js';
import { MyMarketControl } from '../src/ui/market.js';
import { IconLoader, bootIconPort, copyNameButton, itemCell, itemThumb, priceCell } from '../src/ui/item.js';
import { el } from '../src/ui/dom.js';
import { HUB_NAMES } from '../src/ui/prices.js';
import type { HubKey } from '../src/prices/hubs.js';
import { FAILED_MAX, FAILED_WINDOW_MS, closeSlot, monotonic, resetBudgetForTests, takeSlot } from '../src/facilities/budget.js';
import type { Slot } from '../src/facilities/budget.js';

const T0 = Date.parse(AS_OF) + 60_000;
const CHAR = 90000001;
const TRIT = 34, PYE = 35, HURRICANE = 641;
const KEEP = 1035000007946, SOTIYO = 1035000007947;
const STATION = 60012345, SYSTEM = 30000142, CONSTELLATION = 20000020, REGION = 10000099;
const PLANT = 60003760, ACADEMY = 60003761, AMARR_SYSTEM = 30002187, EMPEROR = 60008494;
/** The stations of the fake universe: SYSTEM is Jita, AMARR_SYSTEM is Amarr, as in the bundled system list. */
const SYSTEM_STATIONS: Record<number, number[]> = { [SYSTEM]: [PLANT, ACADEMY], [AMARR_SYSTEM]: [EMPEROR] };
const STATION_NAMES: Record<number, string> = { [PLANT]: 'Jita IV - Plant', [ACADEMY]: 'Jita V - Academy', [EMPEROR]: 'Amarr Emperor Academy' };
const FAC_S = '01930000-0000-7000-8000-00000000000a', FAC_N = '01930000-0000-7000-8000-00000000000b';
const AMARR = 'Amarr VIII (Oris) - Emperor Family Academy';
const JITA = 'Jita IV - Moon 4 - Caldari Navy Assembly Plant';

const facility = (over: Partial<FacilityProfile>): FacilityProfile => ({
  id: FAC_S, label: 'Home Sotiyo', kind: 'structure', structureTypeId: 35827, structureId: SOTIYO, systemId: SYSTEM, security: 'null',
  rigTypeIds: [], source: { label: 'user', systemId: 'user', structureTypeId: 'user' }, ...over,
});

interface Opts {
  /** The page's (Settings) hub; absent is Jita. */
  hub?: 'amarr';
  market?: MyMarket; facilities?: FacilityProfile[]; granted?: string[]; answer?: 'granted' | 'declined' | 'throws';
  chars?: { id: number; name: string }[]; structureStatus?: number; structureName?: string;
  /** The structure name read (/universe/structures) throws, as a host whose RPC is lost does. */
  nameThrows?: boolean;
  /** A schema-1 store whose schema-moving meta write the host refuses (`unavailable`) while `metaFails.on` holds. */
  metaFails?: { on: boolean };
  /** The recipe read throws, so an opened product lands in the error state. */
  recipeFails?: boolean;
  /** Bound mode: the picker edits a draft's Home through its owner and never the market key; `home` is the draft's Home at the start. */
  bound?: { home?: MyMarket | null; refuse?: boolean; shown?: boolean; notStored?: boolean };
  /** Where each character is docked (`/characters/{id}/location`); a character absent is in space. */
  docked?: Record<number, { structure?: number; station?: number; system?: number }>;
  /** The location read answers this status in place of 200, or throws (`not_permitted`: the login lacks the scope; `other`). */
  location?: { status?: number; throws?: 'not_permitted' | 'other' };
  /** The structure name read (/universe/structures/{id}) answers this status in place of 200. */
  nameStatus?: number;
  /** The host grants only these scopes of a question (the others stay missing); absent: all of them. */
  grants?: string[];
}

async function rig(o: Opts = {}) {
  (globalThis as { document: unknown }).document = doc;
  doc.activeElement = null;
  const clock = new FakeClock(T0);
  const broker = new FakeBroker(clock, 0);
  const book = new OrdersBook(clock, broker);
  book.set(TRIT, [[order({ order_id: 1, type_id: TRIT, price: 4.4 })]]);
  book.set(PYE, [[order({ order_id: 2, type_id: PYE, price: 12.6 })]]);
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
      const loc = /^\/characters\/(\d+)\/location$/.exec(p.path);
      if (loc) {
        await universe.gate.get(p.path);
        if (o.location?.throws === 'not_permitted') throw Object.assign(new Error('scope missing'), { code: 'not_permitted' });
        if (o.location?.throws === 'other') throw new Error('rpc lost');
        const at = o.docked?.[Number(loc[1])];
        return { ...r, status: o.location?.status ?? 200, body: { solar_system_id: at?.system ?? SYSTEM, ...(at?.structure ? { structure_id: at.structure } : {}), ...(at?.station ? { station_id: at.station } : {}) } };
      }
      if (p.path === `/universe/structures/${KEEP}` && o.nameThrows) throw new Error('rpc lost');
      if (p.path === `/universe/structures/${KEEP}`) return { ...r, status: o.nameStatus ?? 200, body: { type_id: 35833, solar_system_id: SYSTEM, name: o.structureName ?? '' } };
      await universe.gate.get(p.path);
      const failed = universe.fail.get(p.path);
      if (failed !== undefined) return { ...r, status: failed, body: null };
      const system = Number(/^\/universe\/systems\/(\d+)$/.exec(p.path)?.[1]);
      if (SYSTEM_STATIONS[system]) return { ...r, status: 200, body: { constellation_id: CONSTELLATION, security_status: 0.9, stations: universe.stations.get(system) ?? SYSTEM_STATIONS[system] } };
      const station = Number(/^\/universe\/stations\/(\d+)$/.exec(p.path)?.[1]);
      if (STATION_NAMES[station]) return { ...r, status: 200, body: { name: STATION_NAMES[station], system_id: Number(Object.keys(SYSTEM_STATIONS).find((k) => SYSTEM_STATIONS[Number(k)]!.includes(station))) } };
      if (p.path === `/universe/constellations/${CONSTELLATION}`) return { ...r, status: 200, body: { region_id: REGION } };
      return r;
    },
  };
  const gateway = new EsiGateway({ esi, clock, timer: clock });
  const data = new FakeData(clock, hubTable({ [TRIT]: 4.35, [PYE]: 12.5 }), 0);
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
  /** The draft of a bound picker: `home` is its live Home, `saved` what a flush stored, `calls` every report the picker made. */
  const draft: { home: MyMarket | null; saved: MyMarket | null; flushes: number; calls: { how: string; market: MyMarket | null }[]; down?: boolean; again?: () => void } = { home: o.bound?.home ?? null, saved: null, flushes: 0, calls: [] };
  const bound = o.bound === undefined ? undefined : {
    value: () => draft.home,
    onPick: (m: MyMarket | null, how: 'pick' | 'revert' | 'rename', again?: () => void): boolean | 'shown' => {
      draft.calls.push({ how, market: m });
      // An owner that could not apply the pick shows why and keeps `again` for its Retry.
      if (draft.down) { draft.again = again; return 'shown'; }
      if (o.bound?.shown) return 'shown';
      if (o.bound?.refuse) return false;
      draft.home = m;
      return true;
    },
    flush: async (): Promise<boolean> => { draft.flushes += 1; if (o.bound?.notStored) return false; draft.saved = draft.home; return true; },
    facilities: () => store.listFacilities(),
  };
  const asks: { esi: string[]; storedAtAsk: MyMarket | null; draftSavedAtAsk: MyMarket | null; flushesAtAsk: number; locationReadsAtAsk: number }[] = [];
  const perm = { granted: o.granted ?? [], answer: o.answer ?? 'granted' };
  /** The calls that would put the host's question: it answers a held grant at once (host permissionsmethods.ts). */
  const questions: string[][] = [];
  const permissions = {
    get: async () => { await state.permissionsRead; return { granted: { esi: [...perm.granted] }, declined: {} }; },
    request: async (p: { esi?: string[] }) => {
      asks.push({ esi: [...(p.esi ?? [])], storedAtAsk: store.getMarket(), draftSavedAtAsk: draft.saved, flushesAtAsk: draft.flushes, locationReadsAtAsk: seen.filter((x) => x.includes('/location')).length });
      if (perm.answer === 'throws') throw Object.assign(new Error('no user gesture'), { code: 'not_permitted' });
      if ((p.esi ?? []).every((x) => perm.granted.includes(x))) return 'granted';
      questions.push([...(p.esi ?? [])]);
      if (perm.answer === 'granted') perm.granted.push(...(p.esi ?? []).filter((x) => o.grants === undefined || o.grants.includes(x)));
      return perm.answer;
    },
  };
  const structures = new StructureMarkets({ gateway, clock, granted: async () => perm.granted.includes(STRUCTURE_MARKETS_SCOPE), characters: () => chars.map((c) => c.id) });
  const root = mount(doc.createElement('div')); root.setAttribute('class', 'in');
  const view = mountHarness(root as unknown as HTMLElement, {
    cache, hub: o.hub ?? 'jita', store, structures, gateway, permissions: permissions as never,
    characters: { list: () => chars, refresh: async () => { await state.refresh?.(); } }, failing: o.recipeFails === true, ...(bound ? { bound } : {}),
  });
  return { draft, clock, broker, book, cache, store, structures, root, view, seen, asks, questions, perm, state, chars, universe, failing: o.recipeFails === true };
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
  await r.view.show('hits');
  await flush();
}
async function open(r: Rig): Promise<void> {
  await r.view.show(r.failing ? 'error' : 'ready');
  await land(r);
}
const options = (r: Rig): string[] => one(r.root, 'my-market').kids.map((g) => `${g.getAttribute('label')}: ${g.kids.map((o) => o.textContent).join(' | ')}`);
const chosen = (r: Rig): string => {
  const sel = one(r.root, 'my-market');
  return sel.kids.flatMap((g) => g.kids).find((o) => o.getAttribute('value') === sel.value)!.textContent;
};
async function choose(r: Rig, label: string): Promise<void> {
  const sel = one(r.root, 'my-market');
  const opt = sel.kids.flatMap((g) => g.kids).find((o) => o.textContent === label);
  assert.ok(opt, `option ${label}`);
  sel.value = opt.getAttribute('value')!;
  sel.fire('change');
  await land(r);
}
const banner = (r: Rig): string => { const s = byT(r.root, 'mm-state'); return s.length === 0 ? '' : `${s[0]!.getAttribute('data-s')}: ${s[0]!.kids[0]!.textContent}`; };
const mine = (r: Rig, id: number): string => one(row(r.root, id), 'px-mine').textContent;
const structureCalls = (r: Rig): string[] => r.seen.filter((s) => s.includes('/markets/structures/'));
const notes = (r: Rig): string => r.root.querySelectorAll('[role="status"]').filter((n) => n.className === 'in-note').map((n) => n.textContent).join(' ');
const structureMarket: MyMarket = { v: 1, kind: 'structure', structureId: KEEP, name: 'Keepstar', characterId: CHAR };


// ---- the harness page ---------------------------------------------------------------------------------------------------------------------
interface HarnessDeps {
  cache: PriceCache; hub: HubKey; store: Store; structures: StructureMarkets; gateway: EsiGateway; permissions: never;
  characters: { list(): { id: number; name: string }[]; refresh(): Promise<void> }; failing: boolean;
  bound?: NonNullable<ConstructorParameters<typeof MyMarketControl>[0]['bound']>;
}
type Status = 'idle' | 'hits' | 'ready' | 'error';
/** A page with the Prices page's market row: a product header, the picker and its entry, the banner, the notice and one price line per material. */
function mountHarness(root: HTMLElement, d: HarnessDeps): { show(s: Status): Promise<void>; dispose(): void; drop(): void; cancelEntry(): void } {
  let status: Status = 'idle';
  let disposed = false;
  const ids = [TRIT, PYE];
  const need: Record<number, bigint> = { [TRIT]: 1000n, [PYE]: 500n };
  const hubName = HUB_NAMES[d.hub];
  const icons = new IconLoader(bootIconPort());
  const panel = el('div', { cls: 'in-panel' });
  root.append(panel);
  const market = new MyMarketControl({
    cache: d.cache, hub: d.hub, ...(d.bound ? { bound: d.bound } : { store: d.store }), structures: d.structures, permissions: d.permissions, characters: d.characters, gateway: d.gateway,
  }, () => (status === 'ready' ? ids : []), () => { if (!disposed) render(); });
  const prod = el('div', { cls: 'in-prod', t: 'product' });
  const sub = el('span', { cls: 'in-sub' });
  const refresh = el('button', { cls: 'in-btn', t: 'price-refresh', text: 'Refresh' });
  refresh.setAttribute('title', 'Asks again only for values past expiry');
  refresh.addEventListener('click', () => {
    void d.cache.request(ids).then(render, render);
    void market.demand();
    render();
  });
  if (market.label) prod.append(market.label);
  let product: HTMLElement | null = null;
  let entry: HTMLElement | null = null;
  let banner: HTMLElement | null = null;
  let dyn: HTMLElement[] = [];

  function header(): void {
    const shown = status === 'ready';
    if (shown) {
      if (!product) { product = itemCell(icons, { typeId: HURRICANE, name: 'Hurricane', nameEl: el('h3', { t: 'product-name', text: 'Hurricane' }) }); prod.insertBefore(product, prod.firstChild); }
      if (refresh.parentNode !== prod) prod.append(refresh);
      sub.textContent = `Recipe: 2 material types · prices from ${hubName}`;
      if (sub.parentNode !== prod) prod.insertBefore(sub, market.label ?? refresh);
    } else { product?.remove(); product = null; sub.remove(); refresh.remove(); }
    market.sync();
    const next = market.entryEl();
    if (next !== entry) { entry?.remove(); entry = next; if (next) prod.insertBefore(next, shown ? refresh : null); }
    if (prod.parentNode !== panel) panel.append(prod);
    const state = market.bannerEl();
    if (state !== banner) { banner?.remove(); banner = state; if (state) panel.append(state); }
  }

  function rowEl(id: number): HTMLElement {
    const wrap = el('div', { cls: 'in-row' });
    const line = el('div', { cls: 'in-cols in-prp', t: 'material-row' });
    line.setAttribute('data-id', String(id));
    wrap.append(line);
    const c = d.cache.cell(id);
    const mine = market.view(id);
    if (c && (c.estimate || c.buyOnly || c.depth || mine.mine?.depth)) {
      const px = el('div', { cls: 'in-pxline' });
      const hub = { ...(c.estimate ? { estimate: c.estimate } : {}), ...(c.buyOnly ? { buyOnly: c.buyOnly } : {}) };
      px.append(priceCell({ hubName: hubName.split(' ')[0]!, need: need[id]!, now: Date.now(), hub, ...mine }));
      wrap.append(px);
    }
    return wrap;
  }

  function render(): void {
    for (const n of dyn) n.remove();
    dyn = [];
    header();
    const out: HTMLElement[] = [];
    if (status === 'hits') {
      const list = el('div', { cls: 'in-hits', t: 'search-results' });
      const wrap = el('span', { cls: 'in-item', t: 'item' });
      const b = el('button', { cls: 'in-hit', t: 'search-result' });
      b.setAttribute('data-id', String(HURRICANE));
      b.append(itemThumb(icons, HURRICANE), el('span', { cls: 'in-name', text: 'Hurricane' }));
      wrap.append(b, copyNameButton('Hurricane'));
      list.append(wrap);
      out.push(list);
    } else if (status === 'error') out.push(el('div', { cls: 'in-msg', t: 'msg-error', text: 'The recipe cannot be read' }));
    else if (status === 'ready') {
      if (market.notice !== '') { const p = el('p', { cls: 'in-note', text: market.notice }); p.setAttribute('role', 'status'); out.push(p); }
      for (const id of ids) out.push(rowEl(id));
    }
    for (const n of out) panel.append(n);
    dyn = out;
  }
  const off = d.cache.on(() => { if (status === 'ready') render(); });
  const offStructures = d.structures.on(() => { if (status === 'ready') render(); });
  render();
  return {
    async show(s: Status): Promise<void> {
      status = s;
      if (s === 'ready') market.notice = '';
      render();
      if (s === 'ready') { void market.demand(); await d.cache.request(ids); }
    },
    dispose(): void { disposed = true; market.dispose(); off(); offStructures(); icons.dispose(); },
    drop(): void { market.drop(); },
    cancelEntry(): void { market.cancelEntry(); render(); },
  };
}

test('the header holds the product item cell, the hub line, the picker and Refresh, and keeps its nodes and focus across redraws', async () => {
  const r = await rig();
  await open(r);
  const head = one(r.root, 'product');
  assert.deepEqual(kids(head), ['span.in-item[item]', 'span.in-sub', 'label.in-mymarket', 'button.in-btn[price-refresh]']);
  assert.deepEqual(kids(head.kids[0]!), ['span.in-thumb[item-ico]', 'h3[product-name]', 'button.in-copy-name[copy-name]']);
  assert.equal(head.kids[1]!.textContent, 'Recipe: 2 material types · prices from Jita 4-4');
  assert.equal(head.kids[2]!.textContent.startsWith('My market '), true);
  const sel = one(r.root, 'my-market');
  assert.equal(sel.className, 'in-input');
  assert.equal(sel.getAttribute('aria-label'), 'My market');
  const refresh = one(r.root, 'price-refresh');
  assert.equal(refresh.textContent, 'Refresh');
  assert.equal(refresh.getAttribute('title'), 'Asks again only for values past expiry');
  sel.focus();
  await r.clock.advance(30_000);
  assert.ok(one(r.root, 'my-market') === sel, 'same node');
  assert.ok(doc.activeElement === sel, 'focus kept');
});

test('the picker lists the trade hubs, my facilities, the other station and the other structure, in that order', async () => {
  const r = await rig({ facilities: [facility({}), facility({ id: FAC_N, label: 'Trade station', kind: 'npc', structureTypeId: undefined, structureId: undefined, stationId: STATION, source: { label: 'user', systemId: 'user' } })] });
  await open(r);
  assert.deepEqual(options(r), [
    `Trade hubs: ${JITA} | ${AMARR} | Dodixie IX - Moon 20 - Federation Navy Assembly Plant | Rens VI - Moon 8 - Brutor Tribe Treasury | Hek VIII - Moon 12 - Boundless Creation Factory`,
    'My facilities: Home Sotiyo | Trade station',
    'Other station: Pick a system, then a station…',
    "Other structure: The structure I'm docked in | Enter a structure ID…",
  ]);
  assert.equal(chosen(r), JITA);
  assert.equal(byT(r.root, 'mm-station-pick').length, 0);
});

test('another trade hub is stored and read; the hub itself clears the stored market', async () => {
  const r = await rig();
  r.book.set(TRIT, [[order({ order_id: 7, type_id: TRIT, price: 6.6, location_id: 60008494 })]], 10000043);
  await open(r);
  await choose(r, AMARR);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.equal(mine(r, TRIT), 'M6.60 ×10');
  assert.equal(one(row(r.root, TRIT), 'px-sell').textContent, 'S4.35', 'S stays the Settings hub');
  await choose(r, JITA);
  assert.equal(r.store.getMarket(), null);
});

test('a station of a facility is stored with its region read from its system', async () => {
  const r = await rig({ facilities: [facility({ id: FAC_N, label: 'Trade station', kind: 'npc', structureTypeId: undefined, structureId: undefined, stationId: STATION, source: { label: 'user', systemId: 'user' } })] });
  await open(r);
  await choose(r, 'Trade station');
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'station', stationId: STATION, systemId: SYSTEM, regionId: REGION, name: 'Trade station' });
  assert.equal(r.seen.some((s) => s.includes(`/markets/${REGION}/orders`)), true);
});

test('picking a structure writes the pick first, then asks for the scope in the click, then reads it', async () => {
  const r = await rig({ facilities: [facility({})] });
  await open(r);
  assert.equal(r.asks.length, 0);
  await choose(r, 'Home Sotiyo');
  assert.deepEqual(r.asks.map((a) => a.esi), [[STRUCTURE_MARKETS_SCOPE]]);
  assert.deepEqual(r.asks[0]!.storedAtAsk, { v: 1, kind: 'structure', structureId: SOTIYO, name: 'Home Sotiyo', characterId: CHAR });
  assert.deepEqual(structureCalls(r), [`${CHAR}:/markets/structures/${SOTIYO}`]);
  assert.equal(mine(r, TRIT), 'M5.50 ×100k');
  assert.equal(banner(r), '');
});

test('a held grant raises no question: the request is answered at once and the market is read', async () => {
  const r = await rig({ facilities: [facility({})], granted: [STRUCTURE_MARKETS_SCOPE] });
  await open(r);
  await choose(r, 'Home Sotiyo');
  assert.equal(r.questions.length, 0);
  assert.deepEqual(structureCalls(r), [`${CHAR}:/markets/structures/${SOTIYO}`]);
});

test('the request waits for no permission read: the host takes it only just after the click', async () => {
  const r = await rig({ facilities: [facility({})] });
  await open(r);
  r.state.permissionsRead = new Promise<void>(() => undefined);
  await choose(r, 'Home Sotiyo');
  assert.deepEqual(r.asks.map((a) => a.esi), [[STRUCTURE_MARKETS_SCOPE]]);
});

test('focusing the select reads an empty roster ahead of the pick, so the click does not wait for it', async () => {
  const r = await rig({ chars: [], facilities: [facility({})] });
  await open(r);
  r.state.refresh = async () => { if (r.chars.length === 0) r.chars.push({ id: CHAR, name: 'Pilot' }); };
  one(r.root, 'my-market').fire('focus');
  await flush();
  assert.equal(r.chars.length, 1, 'read on focus');
  let reads = 0;
  r.state.refresh = () => { reads += 1; return new Promise<void>(() => undefined); };
  await choose(r, 'Home Sotiyo');
  assert.equal(reads, 1, 'only the market read that follows the answer asks the host again');
  assert.equal(r.asks.length, 1);
});

test('a refusal leaves the market at the last non-structure pick with a notice', async () => {
  const r = await rig({ facilities: [facility({})], answer: 'declined', market: { v: 1, kind: 'hub', hub: 'amarr' } });
  await open(r);
  await choose(r, 'Home Sotiyo');
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.equal(chosen(r), AMARR);
  assert.equal(notes(r), `Structure market access was not allowed. My market stays ${AMARR}.`);
  assert.equal(structureCalls(r).length, 0);
});

test('a request the host cannot take keeps the pick, and Allow asks again in its own click', async () => {
  const r = await rig({ facilities: [facility({})], answer: 'throws' });
  await open(r);
  await choose(r, 'Home Sotiyo');
  assert.equal(r.store.getMarket()?.kind, 'structure');
  assert.equal(banner(r), 'no_scope: Reading this structure market needs your permission.');
  const state = one(r.root, 'mm-state');
  assert.equal(state.className, 'in-mmstate');
  assert.equal(state.getAttribute('role'), 'status');
  const allow = one(r.root, 'mm-allow');
  assert.equal(allow.textContent, 'Allow structure markets');
  assert.equal(allow.type, 'button');
  allow.focus();
  await r.clock.advance(30_000);
  assert.ok(doc.activeElement === allow, 'the banner is not rebuilt under the user');
  r.perm.answer = 'granted';
  allow.fire('click');
  await land(r);
  assert.equal(r.asks.length, 2);
  assert.equal(banner(r), '');
  assert.equal(mine(r, TRIT), 'M5.50 ×100k');
});

test('while a schema-moving meta cannot be written, a pick stores nothing, asks nothing and says so; it goes through once meta lands', async () => {
  const metaFails = { on: true };
  const amarr: MyMarket = { v: 1, kind: 'hub', hub: 'amarr' };
  const r = await rig({ facilities: [facility({})], market: amarr, metaFails });
  await open(r);
  await choose(r, JITA);
  assert.deepEqual(r.store.getMarket(), amarr, 'the clear was refused');
  assert.equal(notes(r), 'My market could not be saved.');
  await choose(r, 'Home Sotiyo');
  assert.deepEqual(r.store.getMarket(), amarr, 'the structure pick was refused');
  assert.equal(r.asks.length, 0, 'nothing is asked for a pick that was not stored');
  assert.equal(structureCalls(r).length, 0);
  assert.equal(notes(r), 'My market could not be saved.');
  metaFails.on = false;
  await choose(r, JITA);
  assert.equal(r.store.getMarket(), null, 'once meta lands the pick is stored');
  assert.equal(notes(r), '');
});

test('a structure ID is entered by hand and named "Structure <id>"', async () => {
  const r = await rig();
  await open(r);
  assert.equal(byT(r.root, 'mm-structure-pick').length, 0);
  await choose(r, 'Enter a structure ID…');
  assert.deepEqual(kids(one(r.root, 'mm-structure-pick')), ['input.in-input[mm-structure-id]', 'button.in-btn[mm-use]']);
  const input = one(r.root, 'mm-structure-id');
  assert.equal(input.getAttribute('inputmode'), 'numeric');
  assert.equal(input.getAttribute('aria-label'), 'Structure ID');
  input.value = String(KEEP);
  input.focus();
  await r.clock.advance(30_000);
  assert.ok(one(r.root, 'mm-structure-id') === input && doc.activeElement === input, 'the entry survives redraws');
  assert.equal(input.value, String(KEEP));
  assert.equal(r.store.getMarket(), null, 'nothing is stored before Use');
  one(r.root, 'mm-use').fire('click');
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'structure', structureId: KEEP, name: `Structure ${KEEP}`, characterId: CHAR });
  assert.equal(byT(r.root, 'mm-structure-pick').length, 0);
  assert.equal(chosen(r), `Structure ${KEEP}`);
  assert.equal(r.asks.length, 1);
});

test('a bad structure ID stores nothing and says so', async () => {
  const r = await rig();
  await open(r);
  await choose(r, 'Enter a structure ID…');
  one(r.root, 'mm-structure-id').value = '12a';
  one(r.root, 'mm-structure-id').fire('keydown', { key: 'Enter' });
  await land(r);
  assert.equal(r.store.getMarket(), null);
  assert.equal(notes(r), 'A structure ID is a whole number.');
});

test('a stored structure is read when a product is shown, not before', async () => {
  const r = await rig({ market: structureMarket, granted: [STRUCTURE_MARKETS_SCOPE] });
  await land(r);
  assert.equal(structureCalls(r).length, 0);
  await open(r);
  assert.equal(structureCalls(r).length, 1);
  assert.equal(mine(r, TRIT), 'M5.50 ×100k');
  assert.equal(chosen(r), 'Keepstar');
});

test('with nobody signed in a structure is not read; another market can be picked', async () => {
  const r = await rig({ market: structureMarket, granted: [STRUCTURE_MARKETS_SCOPE], chars: [] });
  await open(r);
  assert.equal(structureCalls(r).length, 0);
  assert.equal(banner(r), 'no_character: Turn on structure markets for a character in Settings > Characters.');
  assert.equal(mine(r, TRIT), 'M—');
  await choose(r, JITA);
  assert.equal(r.store.getMarket(), null);
  assert.equal(banner(r), '');
});

// ---- keyboard, replaced picks and redraws during a pick ----------------------------------------------------------------------------------

const values = (r: Rig): string[] => one(r.root, 'my-market').kids.flatMap((g) => g.kids).map((o) => o.getAttribute('value')!);
/** One arrow key on the closed select: the browser moves the selection and fires change. */

function arrow(r: Rig, value: string): void {
  const sel = one(r.root, 'my-market');
  sel.fire('keydown', { key: 'ArrowDown' });
  sel.value = value;
  sel.fire('change');
}

const universeCalls = (r: Rig): string[] => r.seen.filter((s) => s.includes('/universe/'));

const regionReads = (r: Rig): string[] => r.seen.filter((s) => /\/markets\/\d+\/orders/.test(s) && !s.includes('/markets/10000002/'));

const twoFacilities = (): FacilityProfile[] => [facility({}), facility({ id: FAC_N, label: 'Trade station', kind: 'npc', structureTypeId: undefined, structureId: undefined, stationId: STATION, source: { label: 'user', systemId: 'user' } })];

test('arrow keys over every option store nothing, read nothing and ask nothing; Enter commits the last one', async () => {
  const r = await rig({ facilities: twoFacilities() });
  await open(r);
  const sel = one(r.root, 'my-market');
  sel.focus();
  const before = universeCalls(r).length;
  const passed = values(r).filter((v) => v !== 'h:jita' && v !== 'new-structure' && v !== 'new-station' && v !== 'new-docked');
  for (const v of passed) { arrow(r, v); await land(r); }
  assert.equal(r.store.getMarket(), null, 'nothing stored while moving');
  assert.equal(r.asks.length, 0, 'no consent asked while moving');
  assert.equal(universeCalls(r).length, before, 'no region lookups while moving');
  assert.deepEqual(regionReads(r), [], 'no market reads while moving');
  assert.equal(byT(r.root, 'mm-structure-pick').length, 0);
  assert.equal(chosen(r), 'Trade station', 'the select keeps showing the moved-to option across redraws');
  sel.fire('keydown', { key: 'Enter' });
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'station', stationId: STATION, systemId: SYSTEM, regionId: REGION, name: 'Trade station' });
  assert.equal(r.asks.length, 0);
  assert.equal(universeCalls(r).length - before, 2, 'one pair of lookups, for the committed station only');
});

test('a keyboard move to a structure asks for consent only when it is committed, by Enter or by leaving the select', async () => {
  const r = await rig({ facilities: twoFacilities() });
  await open(r);
  const sel = one(r.root, 'my-market');
  sel.focus();
  arrow(r, `t:${SOTIYO}`); await land(r);
  assert.equal(r.asks.length, 0);
  sel.fire('blur');
  await land(r);
  assert.equal(r.asks.length, 1);
  assert.equal(r.store.getMarket()?.kind, 'structure');
});

test('a pointer pick still commits at once', async () => {
  const r = await rig();
  await open(r);
  const sel = one(r.root, 'my-market');
  sel.fire('keydown', { key: 'ArrowDown' });
  sel.fire('pointerdown');
  sel.value = 'h:amarr';
  sel.fire('change');
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
});

test('a structure pick replaced before its consent raises no prompt', async () => {
  const r = await rig({ facilities: [facility({})] });
  await open(r);
  const sel = one(r.root, 'my-market');
  sel.value = `t:${SOTIYO}`;
  sel.fire('change');
  sel.value = 'h:amarr';
  sel.fire('change');
  await land(r);
  assert.equal(r.asks.length, 0);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
});

test('a redraw during the region lookup keeps the pending station in the select', async () => {
  const r = await rig({ facilities: twoFacilities() });
  await open(r);
  const sel = one(r.root, 'my-market');
  sel.value = `s:${STATION}`;
  sel.fire('change');
  sel.fire('focus');
  assert.equal(chosen(r), 'Trade station');
  await land(r);
  assert.equal(chosen(r), 'Trade station');
  assert.equal(r.store.getMarket()?.kind, 'station');
});

test('an entered structure takes its name from ESI when the structure read scope is already granted, and it is never asked for', async () => {
  const r = await rig({ granted: [STRUCTURE_MARKETS_SCOPE, 'esi-universe.read_structures.v1'], structureName: 'Perimeter - Fortizar' });
  await open(r);
  await choose(r, 'Enter a structure ID…');
  one(r.root, 'mm-structure-id').value = String(KEEP);
  one(r.root, 'mm-use').fire('click');
  await land(r);
  const m = r.store.getMarket();
  assert.equal(m?.kind === 'structure' ? m.name : '', 'Perimeter - Fortizar');
  assert.equal(chosen(r), 'Perimeter - Fortizar');
  assert.deepEqual(r.asks.map((a) => a.esi), [[STRUCTURE_MARKETS_SCOPE]], 'the structure read scope is never requested');
  assert.equal(r.questions.length, 0);
});

test('the name read of an entered structure takes a slot of the shared window: a good answer gives it back, a full window sends nothing and says so', async () => {
  const GRANTED = [STRUCTURE_MARKETS_SCOPE, 'esi-universe.read_structures.v1'];
  const enter = async (r: Rig): Promise<void> => {
    await open(r);
    await choose(r, 'Enter a structure ID…');
    one(r.root, 'mm-structure-id').value = String(KEEP);
    one(r.root, 'mm-use').fire('click');
    await land(r);
  };
  resetBudgetForTests();
  try {
    // A good name read gives its slot back (the market read beside it too).
    const a = await rig({ granted: GRANTED, structureName: 'Perimeter - Fortizar' });
    await enter(a);
    assert.equal(chosen(a), 'Perimeter - Fortizar');
    assert.equal(notes(a), '');
    const held: Slot[] = [];
    for (let i = 0; i < FAILED_MAX; i++) { const t = takeSlot(monotonic()); assert.ok('open' in t, `slot ${i + 1} is free after a good name read`); held.push(t); }
    // A full window of failed answers: the name read sends nothing, the pick keeps its plain name and a note says when to try again.
    for (const t of held) closeSlot(t, monotonic());
    const b = await rig({ granted: GRANTED, structureName: 'Perimeter - Fortizar' });
    await enter(b);
    assert.equal(b.seen.filter((s) => s.includes('/universe/structures/')).length, 0, 'no name read was sent');
    const m = b.store.getMarket();
    assert.ok(m?.kind === 'structure' && m.name !== 'Perimeter - Fortizar', JSON.stringify(m));
    assert.match(notes(b), /^Too many failed ESI reads just now: the structure name was not read\. Try again in (6[0-5]|5\d) s\.$/);
    // A name read that throws closes its slot: it ages out of the window instead of staying out for good.
    resetBudgetForTests();
    const c = await rig({ granted: GRANTED, nameThrows: true });
    await enter(c);
    assert.equal(c.seen.filter((s) => s.includes('/universe/structures/')).length, 1, 'the name read was sent');
    const later = monotonic() + FAILED_WINDOW_MS + 1;
    for (let i = 0; i < FAILED_MAX; i++) assert.ok('open' in takeSlot(later), `slot ${i + 1} is free once the window has passed`);
  } finally { resetBudgetForTests(); }
});

test('a pick made while the roster is read for a structure pick is not overwritten', async () => {
  const r = await rig({ chars: [], facilities: [facility({})] });
  await open(r);
  let release!: () => void;
  r.state.refresh = () => new Promise<void>((res) => { release = () => { r.chars.push({ id: CHAR, name: 'Pilot' }); res(); }; });
  const sel = one(r.root, 'my-market');
  sel.value = `t:${SOTIYO}`;
  sel.fire('change');
  await flush();
  sel.value = 'h:amarr';
  sel.fire('change');
  await flush();
  release();
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.equal(r.asks.length, 0);
});

test('a keyboard value still held when the page goes is not committed by the blur that follows', async () => {
  const r = await rig({ facilities: [facility({})] });
  await open(r);
  const sel = one(r.root, 'my-market');
  sel.focus();
  arrow(r, `t:${SOTIYO}`);
  r.view.dispose();
  sel.fire('blur');
  await land(r);
  assert.equal(r.store.getMarket(), null);
  assert.equal(r.asks.length, 0);
});

test('a structure pick whose page goes before it is stored raises no prompt', async () => {
  const r = await rig({ facilities: [facility({})] });
  await open(r);
  const sel = one(r.root, 'my-market');
  sel.value = `t:${SOTIYO}`;
  sel.fire('change');
  r.view.dispose();
  await land(r);
  assert.equal(r.asks.length, 0);
});

// ---- other station -------------------------------------------------------------------------------------------------------------

const PICK = 'Pick a system, then a station…';

const stationLabels = (r: Rig): string[] => one(r.root, 'mm-station').kids.map((o) => o.textContent);

const entryReads = (r: Rig): string[] => universeCalls(r).map((c) => c.slice(c.indexOf(':') + 1));

function held(r: Rig, path: string): () => void {
  let open!: () => void;
  r.universe.gate.set(path, new Promise((res) => { open = res; }));
  return open;
}
/** Types a system name and commits it with Enter. */

async function system(r: Rig, text: string): Promise<void> {
  const input = one(r.root, 'mm-system');
  input.value = text;
  input.fire('keydown', { key: 'Enter' });
  await land(r);
}

async function station(r: Rig, id: number): Promise<void> {
  const sel = one(r.root, 'mm-station');
  sel.value = String(id);
  sel.fire('change');
  await land(r);
}

async function otherStation(o: Opts = {}): Promise<Rig> {
  const r = await rig(o);
  await open(r);
  await choose(r, PICK);
  return r;
}

const jita: MyMarket = { v: 1, kind: 'station', stationId: PLANT, systemId: SYSTEM, regionId: REGION, name: 'Jita IV - Plant' };

test('the other station entry is the board markup after the picker, and nothing is read or stored before a system is chosen', async () => {
  const r = await otherStation();
  assert.deepEqual(kids(one(r.root, 'product')), ['span.in-item[item]', 'span.in-sub', 'label.in-mymarket', 'span.in-mm[mm-station-pick]', 'button.in-btn[price-refresh]']);
  assert.deepEqual(kids(one(r.root, 'mm-station-pick')), ['input.in-input[mm-system]', 'select.in-input[mm-station]']);
  assert.equal(one(r.root, 'mm-system').getAttribute('aria-label'), 'System');
  assert.equal(one(r.root, 'mm-station').getAttribute('aria-label'), 'Station');
  assert.equal(chosen(r), PICK);
  assert.deepEqual(stationLabels(r), []);
  const input = one(r.root, 'mm-system');
  for (const text of ['J', 'Ji', 'Jita']) { input.value = text; input.fire('input'); input.fire('keydown', { key: text.slice(-1) }); await land(r); }
  assert.deepEqual(entryReads(r), []);
  assert.equal(r.store.getMarket(), null);
});

test('a system by name lists its stations, none of them preselected', async () => {
  const r = await otherStation();
  await system(r, '  jita ');
  assert.deepEqual(stationLabels(r), ['Jita IV - Plant', 'Jita V - Academy']);
  assert.deepEqual(one(r.root, 'mm-station').kids.map((o) => o.getAttribute('value')), [String(PLANT), String(ACADEMY)]);
  assert.equal(one(r.root, 'mm-station').value, '', 'so a change fires for any station, the first one too');
  assert.equal(one(r.root, 'mm-system').value, 'Jita');
  assert.deepEqual(entryReads(r), [`/universe/systems/${SYSTEM}`, `/universe/stations/${PLANT}`, `/universe/stations/${ACADEMY}`]);
  assert.equal(notes(r), '');
  assert.equal(r.store.getMarket(), null, 'a system alone stores nothing');
});

test('leaving the system field commits the name; the blur of a redraw that moved the focused field does not', async () => {
  const r = await otherStation();
  const input = one(r.root, 'mm-system');
  input.focus();
  input.value = 'Jita';
  input.fire('blur');
  await land(r);
  assert.deepEqual(entryReads(r), [], 'the field has the focus again: it was not left');
  doc.activeElement = null;
  input.fire('blur');
  await land(r);
  assert.deepEqual(stationLabels(r), ['Jita IV - Plant', 'Jita V - Academy']);
  input.fire('keydown', { key: 'Enter' });
  await land(r);
  assert.equal(entryReads(r).length, 3, 'one read for one name');
});

test('a name that matches no system, or more than one, says so and reads nothing', async () => {
  const r = await otherStation();
  await system(r, 'Nowhere at all');
  assert.equal(notes(r), 'No system matches Nowhere at all.');
  await system(r, 'am');
  assert.equal(notes(r), 'More than one system matches am. Type the full name.');
  assert.deepEqual(entryReads(r), []);
  assert.deepEqual(stationLabels(r), []);
});

test('a station picked in the entry is stored with its region, closes the entry and is read', async () => {
  const r = await otherStation();
  await system(r, 'Jita');
  const before = entryReads(r).length;
  await station(r, PLANT);
  assert.deepEqual(r.store.getMarket(), jita);
  assert.deepEqual(entryReads(r).slice(before), [`/universe/systems/${SYSTEM}`, `/universe/constellations/${CONSTELLATION}`]);
  assert.equal(byT(r.root, 'mm-station-pick').length, 0);
  assert.equal(chosen(r), 'Jita IV - Plant');
  assert.equal(options(r)[1], `Other station: Jita IV - Plant | ${PICK}`);
  assert.equal(r.seen.some((s) => s.includes(`/markets/${REGION}/orders`)), true);
});

test('the system and the station reads say that they run', async () => {
  const r = await otherStation();
  const let_ = held(r, `/universe/systems/${SYSTEM}`);
  await system(r, 'Jita');
  assert.equal(notes(r), 'Reading stations in Jita from ESI…');
  assert.deepEqual(stationLabels(r), []);
  one(r.root, 'mm-station').value = String(PLANT); // a browser select takes its first option by itself
  let_();
  await land(r);
  assert.equal(one(r.root, 'mm-station').value, '', 'the filled list has no selection');
  assert.equal(notes(r), '');
});

test('a station read that fails says so, and Enter reads again', async () => {
  const r = await otherStation();
  r.universe.fail.set(`/universe/systems/${SYSTEM}`, 500);
  await system(r, 'Jita');
  assert.equal(notes(r), 'Could not read the stations in Jita from ESI.');
  assert.deepEqual(stationLabels(r), []);
  assert.equal(one(r.root, 'mm-station-pick') !== undefined, true);
  r.universe.fail.clear();
  await r.clock.advance(120_000);
  await system(r, 'Jita');
  assert.deepEqual(stationLabels(r), ['Jita IV - Plant', 'Jita V - Academy']);
  assert.equal(notes(r), '');
});

test('some stations not read, no station read and a system without a station each say so', async () => {
  const some = await otherStation();
  some.universe.fail.set(`/universe/stations/${ACADEMY}`, 500);
  await system(some, 'Jita');
  assert.deepEqual(stationLabels(some), ['Jita IV - Plant']);
  assert.equal(notes(some), 'Some stations in Jita could not be read from ESI, so the list may be incomplete.');
  const all = await otherStation();
  for (const id of [PLANT, ACADEMY]) all.universe.fail.set(`/universe/stations/${id}`, 500);
  await system(all, 'Jita');
  assert.equal(notes(all), 'Could not read the stations in Jita from ESI.');
  const none = await otherStation();
  none.universe.stations.set(SYSTEM, []);
  await system(none, 'Jita');
  assert.equal(notes(none), 'Jita has no NPC station.');
});

test('a region that cannot be read keeps the entry and the market, and the station can be picked again', async () => {
  const r = await otherStation({ market: { v: 1, kind: 'hub', hub: 'amarr' } });
  await system(r, 'Jita');
  r.universe.fail.set(`/universe/constellations/${CONSTELLATION}`, 500);
  await station(r, PLANT);
  assert.equal(notes(r), `The region of this station could not be read. My market stays ${AMARR}.`);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.equal(one(r.root, 'mm-station').value, '');
  r.universe.fail.clear();
  await r.clock.advance(120_000);
  await station(r, PLANT);
  assert.deepEqual(r.store.getMarket(), jita);
});

test('the answer for an earlier system is dropped when another one was typed', async () => {
  const r = await otherStation();
  const late = held(r, `/universe/systems/${SYSTEM}`);
  await system(r, 'Jita');
  await system(r, 'Amarr');
  assert.deepEqual(stationLabels(r), ['Amarr Emperor Academy']);
  late();
  await land(r);
  assert.deepEqual(stationLabels(r), ['Amarr Emperor Academy']);
  assert.equal(notes(r), '');
});

test('clearing the system empties the list and drops the answer in flight', async () => {
  const r = await otherStation();
  const late = held(r, `/universe/systems/${SYSTEM}`);
  await system(r, 'Jita');
  await system(r, '');
  late();
  await land(r);
  assert.deepEqual(stationLabels(r), []);
  assert.equal(notes(r), '');
});

test('another market picked while a read runs closes the entry and the late answers change nothing', async () => {
  for (const path of [`/universe/systems/${SYSTEM}`, `/universe/constellations/${CONSTELLATION}`]) {
    const r = await otherStation();
    const late = held(r, path);
    await system(r, 'Jita');
    if (path.includes('constellations')) await station(r, PLANT);
    await choose(r, AMARR);
    late();
    await land(r);
    assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' }, path);
    assert.equal(byT(r.root, 'mm-station-pick').length, 0, path);
    assert.equal(notes(r), '', path);
  }
});

test('a region answer after another system was typed stores nothing', async () => {
  const r = await otherStation();
  await system(r, 'Jita');
  const late = held(r, `/universe/constellations/${CONSTELLATION}`);
  await station(r, PLANT);
  await system(r, 'Amarr');
  late();
  await land(r);
  assert.equal(r.store.getMarket(), null);
  assert.deepEqual(stationLabels(r), ['Amarr Emperor Academy']);
});

test('after dispose a late station list is dropped', async () => {
  const r = await otherStation();
  const late = held(r, `/universe/systems/${SYSTEM}`);
  await system(r, 'Jita');
  const sel = one(r.root, 'mm-station');
  const input = one(r.root, 'mm-system');
  r.view.dispose();
  late();
  await land(r);
  assert.equal(sel.kids.length, 0);
  const before = entryReads(r).length;
  input.value = 'Amarr';
  input.fire('blur'); // removing the page blurs the field
  await land(r);
  assert.equal(entryReads(r).length, before, 'nothing is read for a page that is gone');
});

test('the station entry keeps its nodes, its options, its text and the focus across a redraw', async () => {
  const r = await otherStation();
  await system(r, 'Jita');
  const input = one(r.root, 'mm-system');
  const sel = one(r.root, 'mm-station');
  const first = sel.kids[0];
  for (const node of [input, sel]) {
    node.focus();
    await r.clock.advance(30_000);
    assert.ok(doc.activeElement === node, 'focus kept');
  }
  assert.ok(one(r.root, 'mm-system') === input && one(r.root, 'mm-station') === sel, 'same nodes');
  assert.ok(sel.kids[0] === first, 'same option nodes');
  assert.equal(input.value, 'Jita');
});

test('arrow keys in the station list store nothing until Enter or leaving the list', async () => {
  for (const commit of ['keydown', 'blur']) {
    const r = await otherStation();
    await system(r, 'Jita');
    const sel = one(r.root, 'mm-station');
    sel.focus();
    for (const id of [PLANT, ACADEMY, PLANT]) {
      sel.fire('keydown', { key: 'ArrowDown' });
      sel.value = String(id);
      sel.fire('change');
      await land(r);
    }
    assert.equal(r.store.getMarket(), null);
    sel.fire('blur');
    await land(r);
    assert.equal(r.store.getMarket(), null, 'the list has the focus again: it was not left');
    if (commit === 'blur') doc.activeElement = null;
    sel.fire(commit, commit === 'keydown' ? { key: 'Enter' } : {});
    await land(r);
    assert.deepEqual(r.store.getMarket(), jita, commit);
  }
});

test('a keyboard move off the pick option is not undone by a redraw while the entry is open', async () => {
  const r = await otherStation();
  const sel = one(r.root, 'my-market');
  sel.focus();
  arrow(r, 'h:amarr');
  await r.clock.advance(30_000);
  assert.equal(chosen(r), AMARR);
  sel.fire('keydown', { key: 'Enter' });
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.equal(byT(r.root, 'mm-station-pick').length, 0);
});

test('committing the pick option again while its entry is open keeps the entry and the read in flight', async () => {
  const r = await otherStation();
  const late = held(r, `/universe/systems/${SYSTEM}`);
  await system(r, 'Jita');
  const entry = one(r.root, 'mm-station-pick');
  const sel = one(r.root, 'my-market');
  sel.focus();
  arrow(r, 'new-station');
  sel.fire('keydown', { key: 'Enter' });
  late();
  await land(r);
  assert.ok(one(r.root, 'mm-station-pick') === entry);
  assert.deepEqual(stationLabels(r), ['Jita IV - Plant', 'Jita V - Academy']);
});

test('leaving a field of a closed entry reads and stores nothing', async () => {
  const r = await otherStation();
  const input = one(r.root, 'mm-system');
  await choose(r, AMARR);
  input.value = 'Jita';
  input.fire('blur');
  await land(r);
  assert.deepEqual(entryReads(r), []);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
});

test('the other station and the structure ID entries replace each other', async () => {
  const r = await otherStation();
  await choose(r, 'Enter a structure ID…');
  assert.equal(byT(r.root, 'mm-station-pick').length, 0);
  assert.equal(byT(r.root, 'mm-structure-pick').length, 1);
  await choose(r, PICK);
  assert.equal(byT(r.root, 'mm-structure-pick').length, 0);
  assert.equal(byT(r.root, 'mm-station-pick').length, 1);
});

const orderReads = (r: Rig): string[] => r.seen.filter((s) => s.includes('/orders'));

test('F7: the idle page shows the my-market picker, and a pick writes the shared store and reads no market', async () => {
  const r = await rig();
  assert.equal(byT(r.root, 'my-market').length, 1);
  assert.equal(byT(r.root, 'product-name').length, 0);
  assert.equal(byT(r.root, 'price-refresh').length, 0);
  const sel = one(r.root, 'my-market');
  sel.value = 'h:amarr';
  sel.fire('change');
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.deepEqual(orderReads(r), []);
  assert.equal(one(r.root, 'my-market').value, 'h:amarr');
});

test('F7: the hits page keeps the my-market picker and a pick reads no market', async () => {
  const r = await rig();
  await search(r);
  assert.equal(byT(r.root, 'search-result').length, 1);
  const sel = one(r.root, 'my-market');
  sel.value = 'h:amarr';
  sel.fire('change');
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.deepEqual(orderReads(r), []);
  assert.equal(byT(r.root, 'search-result').length, 1);
});

test('F7: a market picked on the idle page is the one the opened product reads', async () => {
  const r = await rig();
  const sel = one(r.root, 'my-market');
  sel.value = 'h:amarr';
  sel.fire('change');
  await land(r);
  await open(r);
  assert.equal(one(r.root, 'my-market').value, 'h:amarr');
  assert.equal(orderReads(r).some((s) => s.includes('/markets/10000043/orders')), true, 'the Amarr region is read');
});

test('F7: the error state keeps the my-market picker, and a pick there reads no market', async () => {
  const r = await rig({ recipeFails: true });
  await open(r);
  assert.equal(byT(r.root, 'msg-error').length, 1, 'the recipe error is shown');
  const sel = one(r.root, 'my-market');
  sel.value = 'h:amarr';
  sel.fire('change');
  await land(r);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'hub', hub: 'amarr' });
  assert.equal(byT(r.root, 'msg-error').length, 1);
  assert.deepEqual(orderReads(r), []);
});

test('F7: with no product the page draws no product header and no refresh, only the picker', async () => {
  const r = await rig();
  assert.equal(byT(r.root, 'product-name').length, 0);
  assert.equal(byT(r.root, 'price-refresh').length, 0);
  assert.equal(byT(r.root, 'material-row').length, 0);
  assert.equal(byT(r.root, 'my-market').length, 1);
});

test('bound mode reports picks to its owner and never writes the market key', async () => {
  const r = await rig({ facilities: [facility({})], bound: { home: { v: 1, kind: 'hub', hub: 'amarr' } } });
  await open(r);
  const picker = one(r.root, 'my-market');
  assert.equal(picker.getAttribute('size'), '12');
  assert.equal(picker.parent!.getAttribute('data-t'), 'assume-home-picker');
  assert.equal(chosen(r), AMARR, 'the select shows the draft Home, not the stored key');
  assert.ok(options(r).some((g) => g.startsWith('My facilities: Home Sotiyo')), 'My facilities comes from the bound source');
  // a hub pick is reported; the Settings hub itself is null
  await choose(r, 'Dodixie IX - Moon 20 - Federation Navy Assembly Plant');
  await choose(r, JITA);
  assert.deepEqual(r.draft.calls.map((c) => [c.how, c.market?.kind === 'hub' ? c.market.hub : c.market]), [['pick', 'dodixie'], ['pick', null]]);
  assert.equal(r.draft.home, null);
  assert.equal(r.store.getMarket(), null, 'the market key is never written');
  // a structure pick: the draft is stored before the host is asked
  await choose(r, 'Home Sotiyo');
  assert.equal(r.draft.flushes, 1);
  assert.equal(r.asks.length, 1);
  assert.equal(r.asks[0]!.draftSavedAtAsk?.kind, 'structure', 'the draft holds the structure when consent is asked');
  assert.equal(r.store.getMarket(), null);
  assert.equal((r.draft as { home: MyMarket | null }).home?.kind, 'structure');
});

test('bound mode: a declined consent reverts through the owner, a hand-entered structure name is reported as a rename', async () => {
  const r = await rig({ answer: 'declined', bound: { home: { v: 1, kind: 'hub', hub: 'amarr' } } });
  await open(r);
  await choose(r, 'Enter a structure ID…');
  const input = one(r.root, 'mm-structure-id');
  input.value = String(KEEP);
  one(r.root, 'mm-use').fire('click');
  await land(r);
  assert.deepEqual(r.draft.calls.map((c) => c.how), ['pick', 'revert']);
  assert.deepEqual(r.draft.calls[1]!.market, { v: 1, kind: 'hub', hub: 'amarr' });
  assert.deepEqual(r.draft.home, { v: 1, kind: 'hub', hub: 'amarr' });
  assert.equal(r.store.getMarket(), null);
  assert.equal(notes(r), `Structure market access was not allowed. My market stays ${AMARR}.`);
  const g = await rig({ granted: [STRUCTURE_MARKETS_SCOPE, 'esi-universe.read_structures.v1'], structureName: 'Perimeter - Fortizar', bound: {} });
  await open(g);
  await choose(g, 'Enter a structure ID…');
  one(g.root, 'mm-structure-id').value = String(KEEP);
  one(g.root, 'mm-use').fire('click');
  await land(g);
  assert.deepEqual(g.draft.calls.map((c) => c.how), ['pick', 'rename']);
  const home = g.draft.home;
  assert.equal(home !== null && home.kind === 'structure' ? home.name : '', 'Perimeter - Fortizar');
  assert.equal(g.store.getMarket(), null);
});

test('bound mode: an owner that refuses a pick keeps the draft Home and says so', async () => {
  const r = await rig({ bound: { refuse: true } });
  await open(r);
  await choose(r, 'Dodixie IX - Moon 20 - Federation Navy Assembly Plant');
  assert.equal(r.draft.home, null);
  assert.equal(notes(r), 'My market could not be saved.');
});

test('bound mode: an owner that refuses a pick and shows why itself leaves no picker notice and keeps the old Home', async () => {
  const old: MyMarket = { v: 1, kind: 'hub', hub: 'amarr' };
  const r = await rig({ bound: { home: old, shown: true } });
  await open(r);
  await choose(r, 'Enter a structure ID…');
  one(r.root, 'mm-structure-id').value = String(KEEP);
  one(r.root, 'mm-use').fire('click');
  await land(r);
  assert.deepEqual(r.draft.calls.map((c) => c.how), ['pick'], 'the owner was asked once and nothing followed');
  assert.equal(r.asks.length, 0, 'a pick that was not applied asks for no access');
  assert.equal(JSON.stringify(r.draft.home), JSON.stringify(old), 'the draft Home is unchanged');
  assert.equal(notes(r), '', 'no notice of the picker');
  assert.equal(one(r.root, 'my-market').value, 'h:amarr', 'the picker still shows the old Home');
});

test('bound mode: a draft the store did not take stops a structure pick before the consent question and says so', async () => {
  const r = await rig({ bound: { home: { v: 1, kind: 'hub', hub: 'amarr' }, notStored: true } });
  await open(r);
  await choose(r, 'Enter a structure ID…');
  one(r.root, 'mm-structure-id').value = String(KEEP);
  one(r.root, 'mm-use').fire('click');
  await land(r);
  assert.equal(r.asks.length, 0, 'no consent question');
  assert.equal(notes(r), 'The project was not saved, so access to the structure was not asked for. Pick it again once the project saves.');
  assert.deepEqual(r.draft.calls.map((c) => c.how), ['pick'], 'the pick stays in the draft');
});

test('bound mode: drop() makes a pending structure pick stale', async () => {
  const r = await rig({ answer: 'declined', bound: { home: { v: 1, kind: 'hub', hub: 'amarr' } } });
  await open(r);
  await choose(r, 'Enter a structure ID…');
  one(r.root, 'mm-structure-id').value = String(KEEP);
  one(r.root, 'mm-use').fire('click');
  r.view.drop();
  await land(r);
  assert.deepEqual(r.draft.calls.map((c) => c.how), ['pick'], 'no revert after the owner dropped the pick');
});

test('bound mode: drop() during a station pick puts the select back on the held Home', async () => {
  const station = facility({ id: FAC_N, label: 'Trade station', kind: 'npc', structureTypeId: undefined, structureId: undefined, stationId: STATION, source: { label: 'user', systemId: 'user' } });
  const r = await rig({ facilities: [station], bound: { home: { v: 1, kind: 'hub', hub: 'amarr' } } });
  await open(r);
  const release = held(r, `/universe/systems/${SYSTEM}`);
  const sel = one(r.root, 'my-market');
  sel.value = `s:${STATION}`;
  sel.fire('change');
  await flush();
  assert.equal(r.draft.calls.length, 0, 'the pick still reads its region');
  r.view.drop();
  await flush();
  assert.equal(one(r.root, 'my-market').value, 'h:amarr', 'the select shows the held Home again');
  release();
  await land(r);
  assert.equal(one(r.root, 'my-market').value, 'h:amarr', 'and the late read does not move it');
  assert.equal(r.draft.calls.length, 0, 'no onPick');
});

test('bound mode with no Home: a declined consent and an unread region both say My market stays Not used', async () => {
  const r = await rig({ answer: 'declined', bound: {} });
  await open(r);
  await choose(r, 'Enter a structure ID…');
  one(r.root, 'mm-structure-id').value = String(KEEP);
  one(r.root, 'mm-use').fire('click');
  await land(r);
  assert.deepEqual(r.draft.calls.map((c) => c.how), ['pick', 'revert']);
  assert.equal(r.draft.home, null);
  assert.equal(notes(r), 'Structure market access was not allowed. My market stays Not used.');
  const s = await otherStation({ bound: {} });
  await system(s, 'Jita');
  s.universe.fail.set(`/universe/constellations/${CONSTELLATION}`, 500);
  await station(s, PLANT);
  assert.equal(notes(s), 'The region of this station could not be read. My market stays Not used.');
  assert.equal(s.draft.home, null);
});

test('bound mode: drop() clears the notice of the pick it drops', async () => {
  const r = await rig({ bound: { home: { v: 1, kind: 'hub', hub: 'amarr' }, notStored: true } });
  await open(r);
  await choose(r, 'Enter a structure ID…');
  one(r.root, 'mm-structure-id').value = String(KEEP);
  one(r.root, 'mm-use').fire('click');
  await land(r);
  assert.notEqual(notes(r), '');
  r.view.drop();
  await land(r);
  assert.equal(notes(r), '', 'the notice went with the pick');
});

test('the read-only mount keeps a space between the value and its pointer, and the hint span stays the bare pointer', () => {
  const prev = (globalThis as { document: unknown }).document;
  (globalThis as { document: unknown }).document = doc;
  try {
    const home: MyMarket = { v: 1, kind: 'hub', hub: 'amarr' };
    const read = (id: string, market: MyMarket | null) => {
      const control = new MyMarketControl({ cache: {}, hub: 'jita', readOnly: { id, market: () => market, pointer: 'Change in Assumptions' } } as never, () => [], () => {});
      const mountEl = control.label as unknown as El;
      return { variant: one(mountEl, 'my-market-variant'), hint: one(mountEl, 'my-market-hint') };
    };
    const a = read('draft-build', home);
    assert.equal(a.variant.textContent, `My market ${AMARR} Change in Assumptions`);
    assert.equal(a.hint.textContent, 'Change in Assumptions');
    assert.equal(read('draft-build', null).variant.textContent, 'My market Not used Change in Assumptions');
  } finally {
    (globalThis as { document: unknown }).document = prev;
  }
});


// ---- "The structure I'm docked in" ------------------------------------------------------------------------------------------
const DOCKED = "The structure I'm docked in";
const PILOTS = [{ id: CHAR, name: 'Pilot A' }, { id: CHAR + 1, name: 'Pilot B' }];
/** The question the picker puts: one request for every scope the docked path may need, location first. */
const ALL_SCOPES = [LOCATION_SCOPE, STRUCTURE_MARKETS_SCOPE, STRUCTURE_SCOPE];
const dockedLine = (r: Rig): string => { const s = byT(r.root, 'mm-docked-state'); return s.length === 0 ? '' : `${s[0]!.getAttribute('data-s')}: ${s[0]!.kids[0]!.textContent}`; };
async function dockedEntry(r: Rig): Promise<void> { await open(r); await choose(r, DOCKED); }
async function readDocked(r: Rig): Promise<void> { await dockedEntry(r); one(r.root, 'mm-docked-read').fire('click'); await land(r); }
const locationCalls = (r: Rig): string[] => r.seen.filter((s) => s.includes('/location'));

test('docked: the entry opens with the Read button and the idle line; one character shows no character select', async () => {
  const r = await rig();
  await dockedEntry(r);
  assert.deepEqual(kids(one(r.root, 'mm-docked-pick')), ['button.in-btn[mm-docked-read]']);
  assert.equal(one(r.root, 'mm-docked-read').textContent, "Read where I'm docked");
  assert.equal(dockedLine(r), `idle: Dock at the structure, then press Read. My market stays on ${JITA} until then.`);
  assert.equal(one(r.root, 'mm-docked-state').getAttribute('role'), 'status');
  assert.equal(chosen(r), DOCKED);
  assert.equal(r.store.getMarket(), null);
  assert.equal(r.asks.length, 0, 'opening the entry asks nothing');
  assert.deepEqual(locationCalls(r), []);
});

test('docked in a structure: one question for every missing scope, asked before the location read; then stored as a typed ID is and named', async () => {
  const r = await rig({ docked: { [CHAR]: { structure: KEEP } }, structureName: 'Test Keep' });
  await readDocked(r);
  assert.deepEqual(r.asks.map((a) => a.esi), [ALL_SCOPES], 'one request, exact scope list');
  assert.equal(r.asks[0]!.locationReadsAtAsk, 0, 'no network read before the question');
  assert.equal(r.asks[0]!.storedAtAsk, null);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'structure', structureId: KEEP, name: 'Test Keep', characterId: CHAR });
  assert.equal(chosen(r), 'Test Keep');
  assert.equal(byT(r.root, 'mm-docked-pick').length, 0, 'the entry closes');
  assert.equal(dockedLine(r), 'structure: Docked in Test Keep. It is now your market.');
  assert.deepEqual(locationCalls(r), [`${CHAR}:/characters/${CHAR}/location`]);
  assert.equal(structureCalls(r).length > 0, true, 'the market read follows');
  assert.equal(banner(r), '');
});

test('docked: the button shows Reading... disabled while the read is out', async () => {
  const r = await rig({ docked: { [CHAR]: { structure: KEEP } }, granted: ALL_SCOPES });
  await dockedEntry(r);
  let release: () => void = () => {};
  r.universe.gate.set(`/characters/${CHAR}/location`, new Promise<void>((res) => { release = res; }));
  one(r.root, 'mm-docked-read').fire('click');
  await flush();
  assert.equal(one(r.root, 'mm-docked-read').textContent, 'Reading…');
  assert.equal(one(r.root, 'mm-docked-read').getAttribute('disabled') !== null, true);
  assert.equal(dockedLine(r), 'reading: Reading where you are docked…');
  release();
  await land(r);
});

test('docked in an NPC station: a line with Use this station; the button stores the station market with its region', async () => {
  const r = await rig({ docked: { [CHAR]: { station: PLANT } } });
  await readDocked(r);
  assert.equal(dockedLine(r), 'station: You are docked in an NPC station: Jita IV - Plant.');
  assert.equal(r.store.getMarket(), null, 'nothing stored before Use');
  assert.equal(one(r.root, 'mm-docked-use').textContent, 'Use this station');
  assert.equal(one(r.root, 'mm-docked-use').getAttribute('data-pri'), '1');
  one(r.root, 'mm-docked-use').fire('click');
  await land(r);
  const m = r.store.getMarket();
  assert.ok(m?.kind === 'station' && m.stationId === PLANT && m.systemId === SYSTEM && m.regionId === REGION && m.name === 'Jita IV - Plant', JSON.stringify(m));
  assert.equal(byT(r.root, 'mm-docked-use').length, 0);
  assert.equal(byT(r.root, 'mm-docked-state').length, 0, 'the station line goes once the station is stored');
});

test('docked, in space: the line, nothing stored, My market unchanged', async () => {
  const r = await rig({ granted: ALL_SCOPES });
  await readDocked(r);
  assert.equal(dockedLine(r), 'in-space: You are not docked. Dock at the structure, then pick this again.');
  assert.equal(r.store.getMarket(), null);
  assert.equal(r.asks.length, 1);
  assert.equal(byT(r.root, 'mm-docked-read').length, 1, 'the entry stays so it can be read again');
});

test('docked, the question declined: the line, no location read, nothing stored', async () => {
  const r = await rig({ answer: 'declined' });
  await readDocked(r);
  assert.equal(dockedLine(r), `declined: Reading where you are docked was not allowed. My market stays ${JITA}.`);
  assert.deepEqual(locationCalls(r), []);
  assert.equal(r.store.getMarket(), null);
});

test('docked, location held but the structure scopes declined: the NPC station is still read and offered', async () => {
  const r = await rig({ answer: 'declined', granted: [LOCATION_SCOPE], docked: { [CHAR]: { station: PLANT } } });
  await readDocked(r);
  assert.equal(dockedLine(r), 'station: You are docked in an NPC station: Jita IV - Plant.');
  assert.equal(locationCalls(r).length, 1);
  assert.equal(one(r.root, 'mm-docked-use').textContent, 'Use this station');
});

test('docked, location held but the structure scopes declined: a structure shows the existing no-scope line with Allow', async () => {
  const r = await rig({ answer: 'declined', granted: [LOCATION_SCOPE], docked: { [CHAR]: { structure: KEEP } } });
  await readDocked(r);
  assert.equal(locationCalls(r).length, 1);
  assert.equal(r.store.getMarket()?.kind, 'structure');
  assert.equal(dockedLine(r), 'no-scope: The structure ID is saved. Industry does not have the read-structures permission: press Allow.');
  assert.equal(one(r.root, 'mm-docked-allow').textContent, 'Allow');
});

test('docked, the question cannot be asked (no gesture): its own line, not "declined"; pressing again asks again', async () => {
  const r = await rig({ answer: 'throws' });
  await readDocked(r);
  assert.equal(dockedLine(r), 'ask-failed: Could not ask for the permission. Press the button again.');
  assert.deepEqual(locationCalls(r), []);
  r.perm.answer = 'granted';
  one(r.root, 'mm-docked-read').fire('click');
  await land(r);
  assert.equal(r.asks.length, 2);
});

test("docked: the character's login lacks the location scope; ESI failure; both leave the market alone", async () => {
  const a = await rig({ granted: ALL_SCOPES, location: { throws: 'not_permitted' } });
  await readDocked(a);
  assert.equal(dockedLine(a), "no-token-scope: This character's login does not carry the location permission yet: sign the character in again in Settings > Characters.");
  const b = await rig({ granted: ALL_SCOPES, location: { status: 500 } });
  await readDocked(b);
  assert.equal(dockedLine(b), 'failed: Could not read where you are docked from ESI.');
  const c = await rig({ granted: ALL_SCOPES, location: { throws: 'other' } });
  await readDocked(c);
  assert.equal(dockedLine(c), 'failed: Could not read where you are docked from ESI.');
  for (const x of [a, b, c]) assert.equal(x.store.getMarket(), null);
});

test('docked: a 403 on the structure name keeps the ID and says why the name is missing', async () => {
  const q = await rig({ granted: ALL_SCOPES, docked: { [CHAR]: { structure: KEEP } }, nameStatus: 403 });
  await readDocked(q);
  assert.deepEqual(q.store.getMarket(), { v: 1, kind: 'structure', structureId: KEEP, name: `Structure ${KEEP}`, characterId: CHAR });
  assert.equal(dockedLine(q), 'name-unreadable: The structure ID is saved. Its name could not be read: you may not have docking access.');
});

test('docked: the structure read scope not held after the question: the ID is saved, the line offers Allow', async () => {
  const r = await rig({ grants: [LOCATION_SCOPE, STRUCTURE_MARKETS_SCOPE], docked: { [CHAR]: { structure: KEEP } } });
  await readDocked(r);
  assert.equal(r.store.getMarket()?.kind, 'structure');
  assert.equal(dockedLine(r), 'no-scope: The structure ID is saved. Industry does not have the read-structures permission: press Allow.');
  assert.equal(one(r.root, 'mm-docked-allow').textContent, 'Allow');
  r.perm.granted.push(STRUCTURE_SCOPE);
  one(r.root, 'mm-docked-allow').fire('click');
  await land(r);
  assert.deepEqual(r.asks.at(-1)!.esi, [STRUCTURE_SCOPE]);
});

test('docked: a name read that is out of slots says when to try again, and the ID stays', async () => {
  resetBudgetForTests();
  try {
    const held: Slot[] = [];
    for (let i = 0; i < FAILED_MAX; i++) { const t = takeSlot(monotonic()); assert.ok('open' in t); held.push(t); }
    for (const t of held) closeSlot(t, monotonic());
    const r = await rig({ granted: ALL_SCOPES, docked: { [CHAR]: { structure: KEEP } }, structureName: 'Test Keep' });
    await readDocked(r);
    assert.deepEqual(locationCalls(r), [], 'the location read sent nothing: no slot');
    assert.match(notes(r), /^Too many failed ESI reads just now: where you are docked was not read\. Try again in (6[0-5]|5\d) s\.$/);
    assert.equal(r.store.getMarket(), null);
  } finally { resetBudgetForTests(); }
});

test('docked: a market that cannot be read shows the existing state line stacked under the docked line', async () => {
  const r = await rig({ grants: [LOCATION_SCOPE, STRUCTURE_SCOPE], docked: { [CHAR]: { structure: KEEP } }, structureName: 'Test Keep' });
  await readDocked(r);
  assert.equal(dockedLine(r), 'structure: Docked in Test Keep. It is now your market.');
  assert.equal(banner(r).startsWith('no_scope: '), true, banner(r));
  const parent = one(r.root, 'mm-docked-state').parent!;
  assert.deepEqual(parent.kids.map((k) => k.getAttribute('data-t')), ['mm-docked-state', 'mm-state']);
  const denied = await rig({ granted: ALL_SCOPES, structureStatus: 403, docked: { [CHAR]: { structure: KEEP } }, structureName: 'Test Keep' });
  await readDocked(denied);
  assert.equal(banner(denied), 'no_access: No market access at this structure for Pilot.');
  assert.equal(dockedLine(denied), 'structure: Docked in Test Keep. It is now your market.');
});

test('docked, two characters: a select (default the first); the second is read, stored and named', async () => {
  const r = await rig({ chars: PILOTS, granted: ALL_SCOPES, docked: { [CHAR]: {}, [CHAR + 1]: { structure: KEEP } }, structureName: 'Test Keep' });
  await dockedEntry(r);
  assert.deepEqual(kids(one(r.root, 'mm-docked-pick')), ['select.in-input[mm-docked-character]', 'button.in-btn[mm-docked-read]']);
  const sel = one(r.root, 'mm-docked-character');
  assert.equal(sel.getAttribute('aria-label'), 'Character');
  assert.deepEqual(sel.kids.map((o) => o.textContent), ['Pilot A', 'Pilot B']);
  assert.equal(sel.value, String(CHAR));
  sel.value = String(CHAR + 1);
  sel.fire('change');
  one(r.root, 'mm-docked-read').fire('click');
  await land(r);
  assert.deepEqual(locationCalls(r), [`${CHAR + 1}:/characters/${CHAR + 1}/location`]);
  assert.deepEqual(r.store.getMarket(), { v: 1, kind: 'structure', structureId: KEEP, name: 'Test Keep', characterId: CHAR + 1 });
  assert.ok(r.seen.includes(`${CHAR + 1}:/universe/structures/${KEEP}`), 'the name was read as the chosen character');
});

test('docked, the chosen character survives a redraw', async () => {
  const r = await rig({ chars: PILOTS });
  await dockedEntry(r);
  const sel = one(r.root, 'mm-docked-character');
  sel.value = String(CHAR + 1);
  sel.fire('change');
  await r.clock.advance(30_000);
  assert.equal(one(r.root, 'mm-docked-character').value, String(CHAR + 1));
});

test('docked, bound mode: the draft is flushed before the question; a flush that fails shows the not-saved line and asks nothing', async () => {
  const r = await rig({ bound: {}, docked: { [CHAR]: { structure: KEEP } }, structureName: 'Test Keep', granted: ALL_SCOPES });
  await readDocked(r);
  assert.equal(r.asks[0]!.flushesAtAsk, 1, 'the flush came before the question');
  assert.deepEqual(r.draft.calls.map((c) => c.how), ['pick', 'rename']);
  assert.equal(r.store.getMarket(), null, 'the owner holds the pick, not the market key');
  const f = await rig({ bound: { notStored: true }, docked: { [CHAR]: { structure: KEEP } } });
  await readDocked(f);
  assert.equal(f.asks.length, 0);
  assert.deepEqual(locationCalls(f), []);
  assert.equal(notes(f), 'The project was not saved, so access to the structure was not asked for. Pick it again once the project saves.');
});

test('docked: choosing another market clears the docked line', async () => {
  const r = await rig({ granted: ALL_SCOPES });
  await readDocked(r);
  assert.equal(dockedLine(r) !== '', true);
  await choose(r, AMARR);
  assert.equal(dockedLine(r), '');
});

test('docked: closing the entry while the location read is out saves nothing and redraws no docked line', async () => {
  const r = await rig({ docked: { [CHAR]: { structure: KEEP } }, granted: ALL_SCOPES, structureName: 'Test Keep' });
  await dockedEntry(r);
  let release: () => void = () => {};
  r.universe.gate.set(`/characters/${CHAR}/location`, new Promise<void>((res) => { release = res; }));
  one(r.root, 'mm-docked-read').fire('click');
  await flush();
  r.view.cancelEntry();
  release();
  await land(r);
  assert.equal(r.store.getMarket(), null, 'nothing saved');
  assert.equal(byT(r.root, 'mm-docked-state').length, 0, 'no docked line redrawn');
});

test('cancelling the entry while a station pick waits on its region lookup leaves the select on the stored market', async () => {
  const r = await rig({ facilities: [facility({ id: FAC_N, label: 'Trade station', kind: 'npc', structureTypeId: undefined, structureId: undefined, stationId: STATION, source: { label: 'user', systemId: 'user' } })] });
  await open(r);
  const release = held(r, `/universe/systems/${SYSTEM}`);
  const sel = one(r.root, 'my-market');
  sel.value = `s:${STATION}`;
  sel.fire('change');
  await flush();
  assert.equal(sel.value, `s:${STATION}`, 'the pick shows while the lookup is out');
  r.view.cancelEntry();
  release();
  await land(r);
  assert.equal(r.store.getMarket(), null, 'nothing saved');
  assert.equal(one(r.root, 'my-market').value, 'h:jita', 'the select shows the stored market, not the stale station');
});

test('docked: a roster the refresh fills is read with the new character', async () => {
  const r = await rig({ docked: { [CHAR]: { structure: KEEP } }, granted: ALL_SCOPES, chars: [], structureName: 'Test Keep' });
  r.state.refresh = async () => { r.chars.push({ id: CHAR, name: 'Pilot' }); };
  await dockedEntry(r);
  one(r.root, 'mm-docked-read').fire('click');
  await land(r);
  assert.deepEqual(locationCalls(r), [`${CHAR}:/characters/${CHAR}/location`]);
});

test('docked: an empty roster is refreshed and, still empty, shows the no-character line without an ESI read', async () => {
  const r = await rig({ docked: { [CHAR]: { structure: KEEP } }, granted: ALL_SCOPES, chars: [] });
  await dockedEntry(r);
  one(r.root, 'mm-docked-read').fire('click');
  await land(r);
  assert.deepEqual(locationCalls(r), [], 'no location request');
  assert.equal(dockedLine(r), 'no_character: Turn on structure markets for a character in Settings > Characters.');
});

/** The owner's Retry: it can apply again, and repeats the picker's step. */
async function ownerRetry(r: Rig): Promise<void> {
  assert.ok(r.draft.again, 'the picker handed over its step');
  r.draft.down = false;
  r.draft.again!();
  await land(r);
}

test('bound mode: the owner retrying a station pick also reads its market', async () => {
  const r = await rig({ facilities: twoFacilities(), bound: { home: { v: 1, kind: 'hub', hub: 'amarr' } } });
  await open(r);
  r.draft.down = true;
  await choose(r, 'Trade station');
  const read = (): boolean => r.seen.some((s) => s.includes(`/markets/${REGION}/orders`));
  assert.equal(read(), false);
  await ownerRetry(r);
  assert.equal(r.draft.home?.kind, 'station');
  assert.equal(read(), true, 'the picked market is read');
});

test('bound mode: the owner retrying a pick of the other station entry closes the entry', async () => {
  const r = await otherStation({ bound: {} });
  await system(r, 'Jita');
  r.draft.down = true;
  await station(r, PLANT);
  assert.equal(byT(r.root, 'mm-station-pick').length, 1, 'still open: nothing was taken');
  await ownerRetry(r);
  assert.equal(r.draft.home?.kind, 'station');
  assert.equal(byT(r.root, 'mm-station-pick').length, 0);
});

test('bound mode: the owner retrying a docked structure ends with the docked line', async () => {
  const r = await rig({ docked: { [CHAR]: { structure: KEEP } }, structureName: 'Test Keep', bound: {} });
  await open(r);
  await choose(r, DOCKED);
  r.draft.down = true;
  one(r.root, 'mm-docked-read').fire('click');
  await land(r);
  assert.equal(r.draft.home, null);
  await ownerRetry(r);
  assert.equal(dockedLine(r), 'structure: Docked in Test Keep. It is now your market.');
});
