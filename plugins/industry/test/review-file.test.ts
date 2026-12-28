// The wizard over the public order-book file, with the real engine, the real price cache and the real gateway against a fake broker: a cold plan costs no
// order call, its total is the one ESI's orders give, and a newer file is taken when Review is entered and at no other moment before Create.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { doc } from './fakedom.js';
import { iskShort } from '../src/ui/dom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { FakeStorage } from './fakes/storage.js';
import { FakeBroker, FakeClock } from './fakes/esi.js';
import { FakeData, HUB_ROWS, codedError, depthFile, hubTable, order } from './fakes/data.js';
import type { Order } from './fakes/data.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountWizard } from '../src/ui/wizard.js';
import type { WizardDeps } from '../src/ui/wizard.js';
import { wizardCreate } from '../src/project/create.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { PriceCache } from '../src/prices/cache.js';
import { iskFull } from '../src/ui/prices.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MIN = 60_000;
const AZBEL = { id: '01900000-1111-7111-8111-111111111111', label: 'Azbel Yard', kind: 'structure', structureTypeId: 35826, systemId: 30000021, security: 'null', rigTypeIds: [], source: {} };
const TATARA = { ...AZBEL, id: '01900000-3333-7333-8333-333333333333', label: 'Tatara Reactor', structureTypeId: 35836 };
const AVATAR = 11567, ISHTAR = 12005;
const STATION = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home station' };
const HAUL = { rateH: 80_000, feeE4: 100, maxM3E4: 3_000_000_000, minRewardH: 500_000_000 };

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const off = (e: El): boolean => e.getAttribute('disabled') !== null || (e as unknown as { disabled?: boolean }).disabled === true;
const flush = async (n = 20): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); };
const tap = (e: El): void => { e.fire('click', { stopPropagation: () => undefined }); };

/** The orders of one type at one station: three sell steps, one of two orders, of which the first two cover little, and two buy orders. */
function ordersOf(typeId: number, station: number, round: number): Order[] {
  const at = HUB_ROWS.findIndex((h) => h.station === station), base = (100 + (typeId * 7919) % 90_000) * (at === 0 ? 1 : at > 0 ? 0.8 : 0.9) * (1 + round / 10);
  const isk = (x: number): number => Math.round(base * x * 100) / 100;
  const o = { type_id: typeId, location_id: station };
  return [
    order({ ...o, order_id: typeId * 10, price: isk(1), volume_remain: 3 + (typeId % 40) }), order({ ...o, order_id: typeId * 10 + 1, price: isk(1), volume_remain: 7 }),
    order({ ...o, order_id: typeId * 10 + 2, price: isk(1.017), volume_remain: 900 + (typeId % 700) }), order({ ...o, order_id: typeId * 10 + 3, price: isk(1.09), volume_remain: 2_000_000_000 }),
    order({ ...o, order_id: typeId * 10 + 4, price: isk(0.8), volume_remain: 60, is_buy_order: true }), order({ ...o, order_id: typeId * 10 + 5, price: isk(0.7), volume_remain: 9, is_buy_order: true }),
  ];
}

type Host = 'file' | 'older host' | 'no file' | 'damaged' | 'old file';
interface Setup { target?: number; home?: object; haul?: object; types?: ReadonlySet<number>; volumes?: 'fail' | 'late'; /** The station holds a few units of each type only. */ few?: boolean }

/** One wizard on Build or buy with nothing read yet. `types`: what the file holds; the types a plan asks are collected in `asked`. */
async function open(host: Host, o: Setup = {}) {
  const h = await engineHelper();
  if (h.missingDist() !== '') return null;
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const clock = new FakeClock(NOW), broker = new FakeBroker(clock, 100, { orderShare: host !== 'older host' });
  const asked = new Set<number>();
  /** The prices ESI has now; a file is written with a round of its own. */
  const esiNow = { round: 1, homeDown: false };
  const esi = { get: async (p: EsiGetParams): Promise<EsiResult> => {
    const r = await broker.get(p), region = Number(/^\/markets\/(\d+)\/orders$/.exec(p.path)?.[1]), typeId = Number(p.query?.type_id);
    if (!Number.isFinite(region)) return r;
    const station = HUB_ROWS.find((x) => x.region === region)?.station ?? STATION.stationId;
    if (esiNow.homeDown && station === STATION.stationId) throw FakeBroker.error('not_found');
    const few = o.few === true && station === STATION.stationId;
    return { ...r, body: ordersOf(typeId, station, esiNow.round).slice(...(few ? [0, 2] : [0])), expiresAt: clock.now() + 5 * MIN };
  } };
  const gateway = new EsiGateway({ esi, clock, timer: clock, orderShare: host !== 'older host' });
  const data = new FakeData(clock, {});
  const pack = data.getPack;
  data.getPack = (p) => { data.table = hubTable(Object.fromEntries([...asked].map((t) => [t, 5 + t % 1000]))); return pack(p); };
  const file = (round: number, asOf: number, nextBuildAt?: number): unknown => depthFile(
    [...o.types ?? []].flatMap((t) => HUB_ROWS.slice(0, 2).flatMap((x) => ordersOf(t, x.station, round))), { asOf, hubs: ['jita', 'amarr'], ...(nextBuildAt === undefined ? {} : { nextBuildAt }) });
  // The next one is due already, so whether a newer file is taken is up to the plugin alone.
  if (host === 'file') data.depth = file(1, NOW - 5 * MIN, NOW - 1_000);
  if (host === 'old file') data.depth = file(3, NOW - 31 * MIN);
  if (host === 'damaged') data.depth = '{"format":"hub-depth","version":1';
  if (host === 'no file') data.depthReject = codedError('not_found');
  const cache = new PriceCache({ gateway, data, clock, timer: clock, characterId: 90000001 });
  for (const m of ['request', 'requestQuick'] as const) { const f = cache[m].bind(cache); cache[m] = (ids, x) => { for (const t of ids) asked.add(t); return f(ids, x); }; }
  let inFlight = 0, plans = 0;
  const counted = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { inFlight++; try { return await f(...a); } finally { inFlight--; } };
  const client = {
    search: counted((p: unknown) => real.search(p as never)), recipe: counted((p: unknown) => real.recipe(p as never)), catalog: counted((p?: unknown) => real.catalog(p as never)),
    facilityTerms: counted((p: unknown) => real.facilityTerms(p as never)), assist: counted((p: unknown) => real.assist(p as never)), plan: counted((p: unknown) => { plans++; return real.plan(p as never); }),
  };
  const store = await Store.open(new FakeStorage(), { now: () => NOW });
  await store.putFacility(AZBEL as never);
  await store.putFacility(TATARA as never);
  await store.putDraft({
    v: 1, ord: 3, step: 6, savedAt: new Date(NOW).toISOString(), name: 'Build',
    input: { targets: [{ typeId: o.target ?? AVATAR, quantity: 1, goal: 'build' }], priceBasis: { v: 2, side: 'sell', hub: 'jita', ...(o.home ? { home: o.home } : {}), ...(o.haul ? { haul: o.haul } : {}), from: { side: true, home: true, haul: true } } },
    picks: { placeIds: [], characterIds: [90000001], groupProfiles: {} }, assume: { longestJobS: 30 * 86_400, fromSlots: true },
  } as never);
  const fake = new FakeAssets();
  const make = wizardCreate({ store, client: client as never, clock });
  /** What Create told the page it goes back to, beside the project. */
  const told: (string | undefined)[] = [];
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  /** The packaged volumes: read at once, failing, or held until `land`. */
  const volumes = { how: o.volumes ?? 'now', held: [] as Array<() => void>, land: (): void => { volumes.how = 'now'; for (const go of volumes.held.splice(0)) go(); } };
  const deps = {
    volumeTimeoutMs: 1_000, store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock, debounceMs: 0, repriceMs: 1, timer: clock, ageTimer: clock,
    prices: cache, volumes: async (types: readonly number[]) => {
      if (volumes.how === 'fail') throw new Error('no volumes');
      if (volumes.how === 'late') await new Promise<void>((go) => { volumes.held.push(go); });
      const a = (await real.volumes({ typeIds: [...types] })) as { volumes: Array<{ typeId: number; volumeE4: number }> };
      return new Map(a.volumes.map((v) => [v.typeId, v.volumeE4 / 10000] as const));
    }, characters: [{ id: 90000001, name: 'Pilot 1' }],
    esi: { skills: async () => ({ skills: [3380, 3388, 3387, 24625, 3406, 24624, 45746, 45748, 45749, 3402, 3403, 3408].map((skill_id) => ({ skill_id, active_skill_level: 5, trained_skill_level: 5, skillpoints_in_skill: 0 })) }) },
    create: (request: never, news?: string) => { told.push(news); return make(request); },
  } as unknown as WizardDeps;
  const view = mountWizard(root as unknown as HTMLElement, deps);
  await view.ready;
  tap(byT(root, 'draft-continue')[0]!);
  /** Whether the mark of an estimate was seen at any look. */
  const seen = { mark: false };
  /** Waits until `t` is drawn, nothing is being worked out and nothing is being read; the clock goes on meanwhile. */
  const rest = async (t: string): Promise<void> => {
    const end = Date.now() + 60_000;
    for (let quiet = 0; quiet < 4;) {
      if (Date.now() > end) throw new Error(`the page did not come to rest on ${t}: ${root.textContent.slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 2));
      await flush();
      const reading = [...asked].some((x) => cache.cell(x)?.pending === true || [{ region: STATION.regionId, station: STATION.stationId }, HUB_ROWS[1]].some((m) => cache.marketCell(m, x)?.pending === true));
      if (reading || volumes.held.length > 0) await clock.advance(200);
      if (byT(root, 'estimate-chip').length > 0) seen.mark = true;
      const busy = inFlight > 0 || root.all().some((e) => e.getAttribute('aria-busy') === 'true' || (e.getAttribute('data-t') === 'busy' && e.textContent !== ''));
      quiet = !busy && !reading && byT(root, t).length === 1 ? quiet + 1 : 0;
    }
  };
  const review = async (): Promise<string> => {
    await rest('you-pay');
    tap(byT(root, 'next')[0]!);
    await rest('review-summary');
    return total();
  };
  /** The full amount of Review's total. */
  const total = (): string => {
    const x = byT(root, 'review-summary')[0]!.all().filter((e) => e.getAttribute('title')?.endsWith(' ISK') && e.parent?.textContent.startsWith('Cost after stock'))[0];
    assert.ok(x, `Review shows a total: ${root.textContent.slice(0, 600)}`);
    return x.getAttribute('title')!;
  };
  const create = async (): Promise<{ total: string; lacks: unknown }> => {
    const b = byT(root, 'create')[0]!;
    assert.equal(off(b), false, 'Create is on');
    tap(b);
    const end = Date.now() + 60_000;
    while (store.getProjectIndex().length === 0) {
      if (Date.now() > end || byT(root, 'msg-error').length > 0) throw new Error(`Create did not end: ${root.textContent.slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 2));
      await clock.advance(200);
    }
    const s = store.getProjectIndex()[0]!.summary;
    return { total: `${iskFull(BigInt(s.costTotal ?? '-1'))} ISK`, lacks: s.costLacks };
  };
  const orderCalls = (): number => broker.calls.filter((x) => x.path.endsWith('/orders')).length;
  return { clock, told, volumes, broker, data, cache, store, root, asked, esiNow, file, seen, rest, review, total, create, orderCalls, plans: () => plans, close: () => { view.dispose(); }, leave: async () => { tap(byT(root, 'back')[0]!); await rest('you-pay'); }, dispose: () => { try { view.dispose(); } finally { real.dispose(); } } };
}
type World = NonNullable<Awaited<ReturnType<typeof open>>>;

/** What the orders of ESI give on an older host, and the types that were priced: worked out once for each setup. */
const known = new Map<string, { total: string; types: ReadonlySet<number>; calls: number }>();
async function fromEsi(o: Setup, round = 1): Promise<{ total: string; types: ReadonlySet<number>; calls: number } | null> {
  const key = JSON.stringify([o, round]);
  if (!known.has(key)) {
    const w = await open('older host', o);
    if (w === null) return null;
    try {
      w.esiNow.round = round;
      const total = await w.review();
      assert.equal(byT(w.root, 'estimate-chip').length, 0, 'every book was read');
      assert.equal(w.broker.refusals, 0);
      known.set(key, { total, types: new Set(w.asked), calls: w.orderCalls() });
    } finally { w.dispose(); }
  }
  return known.get(key)!;
}
/** One test over the wizard on a host; skipped without the engine build. */
const over = (name: string, host: Host, o: Setup, run: (w: World, esi: { total: string; calls: number }) => Promise<void>): void => {
  test(name, { timeout: 300_000 }, async (t) => {
    const { volumes: _volumes, ...read } = o;
    const esi = await fromEsi(read);
    if (esi === null) { t.skip('no industry-wasm dist'); return; }
    const w = await open(host, { ...o, types: esi.types });
    try { await run(w!, esi); } finally { w!.dispose(); }
  });
};

over('a cold Avatar with the file makes no order call, shows no mark and has the total of the same orders from ESI', 'file', {}, async (w, esi) => {
  assert.ok(esi.calls > 100, `ESI alone takes ${esi.calls} order calls`);
  assert.equal(await w.review(), esi.total);
  assert.equal(w.orderCalls(), 0);
  assert.equal(w.seen.mark, false, 'no Estimate mark at any look');
  assert.deepEqual(await w.create(), { total: esi.total, lacks: undefined });
  assert.equal(w.orderCalls(), 0, 'and Create reads none');
});

for (const host of ['older host', 'no file', 'damaged', 'old file'] as const) {
  over(`a cold Avatar with ${host === 'older host' ? 'an older host' : host === 'no file' ? 'no file (404)' : host === 'damaged' ? 'a damaged file' : 'a file over 30 minutes old'} is read from ESI, with the same total`, host, {}, async (w, esi) => {
    assert.equal(await w.review(), esi.total);
    assert.equal(w.orderCalls(), esi.calls);
    assert.equal(w.broker.refusals, 0);
    assert.deepEqual(await w.create(), { total: esi.total, lacks: undefined });
  });
}

for (const [name, o] of [
  ['a station Home', { home: STATION }],
  ['hauling on', { haul: HAUL }],
  ['a station Home and hauling on', { home: STATION, haul: HAUL }],
  ['Home at another trade hub', { home: { v: 1, kind: 'hub', hub: 'amarr' } }],
] as const) {
  over(`an Avatar with ${name}: the total from the file is the total from ESI`, 'file', o, async (w, esi) => {
    assert.equal(await w.review(), esi.total);
    assert.deepEqual(await w.create(), { total: esi.total, lacks: undefined });
    assert.equal(w.broker.calls.filter((x) => x.path.endsWith('/orders') && !x.path.includes(String(STATION.regionId))).length, 0, 'no hub is read from ESI');
  });
}

for (const [name, o] of [['', {}], [', with Home at another trade hub', { home: { v: 1, kind: 'hub', hub: 'amarr' } }]] as const) {
  over(`entering Review takes a newer file, and one that comes between Review and Create changes nothing${name}`, 'file', { target: ISHTAR, ...o }, async (w, esi) => {
    const second = await fromEsi({ target: ISHTAR, ...o }, 2), third = await fromEsi({ target: ISHTAR, ...o }, 3);
    assert.equal(new Set([esi.total, second!.total, third!.total]).size, 3);
    await w.rest('you-pay');
    const paid = byT(w.root, 'you-pay')[0]!.textContent;
    w.data.depth = w.file(2, NOW - 1 * MIN, NOW - 1_000);
    await w.clock.advance(1_000);
    await w.rest('you-pay');
    assert.equal(byT(w.root, 'you-pay')[0]!.textContent, paid, 'Build or buy keeps its books');
    assert.equal(await w.review(), second!.total, 'entering Review takes the newer file');
    w.data.depth = w.file(3, NOW, NOW - 1_000);
    assert.deepEqual(await w.create(), { total: second!.total, lacks: undefined }, 'Create stores what Review shows');
    assert.equal(w.orderCalls(), 0);
  });
}

over('Review entered again takes the file that came meanwhile', 'file', { target: ISHTAR }, async (w, esi) => {
  const second = await fromEsi({ target: ISHTAR }, 2);
  assert.equal(await w.review(), esi.total);
  w.data.depth = w.file(2, NOW - MIN, NOW - 1_000);
  await w.leave();
  assert.equal(await w.review(), second!.total);
  assert.equal(w.seen.mark, false);
});

over('Review waits for a file that never answers no longer than for a first drawing, then shows the books it has', 'file', { target: ISHTAR }, async (w, esi) => {
  await w.rest('you-pay');
  w.data.depthDelayMs = Infinity;
  tap(byT(w.root, 'next')[0]!);
  const from = Date.now();
  await w.rest('review-summary');
  assert.ok(Date.now() - from < 15_000, `drawn after ${Date.now() - from} ms`);
  assert.equal(w.total(), esi.total);
});

const CHIP = 'Estimates until the order book or volume is read';
const chips = (w: World): string[] => byT(w.root, 'estimate-chip').map((x) => x.textContent);
/** What the plan costs when nothing is hauled: too low. */
const unhauled = async (): Promise<string> => (await fromEsi({ target: ISHTAR }))!.total;

over('hauling with volumes that could not be read: Build or buy and Review say the total is an estimate, and Create stores it as one', 'file', { target: ISHTAR, haul: HAUL, volumes: 'fail' }, async (w, esi) => {
  await w.rest('you-pay');
  assert.deepEqual(chips(w), [CHIP], 'Build or buy');
  const low = await w.review();
  assert.notEqual(low, esi.total);
  assert.equal(low, await unhauled());
  assert.deepEqual(chips(w), [CHIP], 'Review');
  const made = await w.create();
  assert.equal(made.total, low);
  assert.notEqual(made.lacks, undefined, 'the project keeps the mark');
});

over('hauling with volumes that land after the page is drawn: Build or buy makes its plan again and drops the mark', 'file', { target: ISHTAR, haul: HAUL, volumes: 'late' }, async (w, esi) => {
  await w.rest('you-pay');
  assert.deepEqual(chips(w), [CHIP]);
  const low = byT(w.root, 'you-pay')[0]!.textContent;
  w.volumes.land();
  await w.rest('you-pay');
  assert.deepEqual(chips(w), []);
  assert.notEqual(byT(w.root, 'you-pay')[0]!.textContent, low);
  assert.equal(await w.review(), esi.total);
});

over('hauling with volumes that land while Review is open: Review shows the total Create then stores', 'file', { target: ISHTAR, haul: HAUL, volumes: 'late' }, async (w, esi) => {
  assert.equal(await w.review(), await unhauled());
  assert.deepEqual(chips(w), [CHIP]);
  w.volumes.land();
  await w.rest('review-summary');
  assert.equal(w.total(), esi.total);
  assert.deepEqual(chips(w), []);
  assert.deepEqual(await w.create(), { total: esi.total, lacks: undefined });
  assert.equal(w.orderCalls(), 0);
});

const OLD_MARK = 'Estimate: some order books are old';
const OLD_BUILD = 'Some order books are old now. Opening Review reads them again.', OLD_REVIEW = 'Some order books are old now. Go Back, then open Review again to read them.';
const line = (w: World, t: string): string => byT(w.root, t).map((x) => x.textContent).join();
/** What a page asked of anyone so far: order books, files, plans. */
const asks = (w: World): string => JSON.stringify([w.orderCalls(), w.data.calls, w.plans()]);

for (const [page, enter, there, title, where, says] of [
  ['Build or buy', async (w: World): Promise<void> => { await w.rest('you-pay'); }, 'you-pay', OLD_BUILD, 'price-age', 'Jita prices read 30 min ago, now old. Opening Review reads them again.'],
  ['Review', async (w: World): Promise<void> => { await w.review(); }, 'review-summary', OLD_REVIEW, 'price-basis-line', 'Priced at Jita sell, read 30 min ago, now old. Go Back, then open Review again.'],
] as const) {
  over(`${page} left open says its total is an estimate once the books are 30 minutes old, without a click and without a read`, 'file', { target: ISHTAR }, async (w, esi) => {
    await enter(w);
    const before = asks(w), shown = byT(w.root, there)[0]!.textContent;
    // The file was made five minutes before the page was opened.
    await w.clock.advance(NOW + 25 * MIN - 1 - w.clock.now());
    await w.rest(there);
    assert.deepEqual(chips(w), [], 'not before');
    assert.doesNotMatch(line(w, where), /old/);
    await w.clock.advance(1);
    await flush();
    assert.deepEqual(chips(w), [OLD_MARK], 'nothing is being read, and the mark does not say so');
    assert.equal(byT(w.root, 'estimate-chip')[0]!.getAttribute('title'), title);
    assert.equal(byT(w.root, there)[0]!.textContent, shown, 'the figures stay');
    assert.equal(line(w, where), says, 'the line that names the age says it at once');
    await w.clock.advance(60 * MIN);
    await w.rest(there);
    assert.equal(chips(w).length, 1);
    assert.equal(line(w, where), says.replace('30 min', '1 h'));
    assert.equal(asks(w), before, 'nothing is read or planned again');
    // The next step, or the same one again, reads the books and the mark goes.
    const second = await fromEsi({ target: ISHTAR }, 2);
    w.data.depth = w.file(2, w.clock.now() - MIN);
    if (page === 'Review') await w.leave();
    assert.equal(await w.review(), second!.total);
    assert.deepEqual(chips(w), []);
    assert.doesNotMatch(line(w, 'price-basis-line'), /old/);
    assert.notEqual(second!.total, esi.total);
  });
  over(`${page} closed leaves no timer for the age of its books`, 'file', { target: ISHTAR }, async (w) => {
    await enter(w);
    const ends = (): number => w.clock.due().filter((at) => at === NOW + 25 * MIN).length;
    assert.equal(ends(), 1);
    w.close();
    assert.equal(ends(), 0);
  });
}

over('the age of the prices on Build or buy follows the clock on a page left open, before and after the mark of old books', 'file', { target: ISHTAR }, async (w) => {
  await w.rest('you-pay');
  const age = (): string => line(w, 'price-age');
  assert.equal(age(), 'Jita prices read 5 min ago');
  await w.clock.advance(10 * MIN);
  assert.equal(age(), 'Jita prices read 15 min ago');
  await w.clock.advance(30 * MIN);
  assert.deepEqual(chips(w), [OLD_MARK]);
  assert.equal(age(), 'Jita prices read 45 min ago, now old. Opening Review reads them again.');
});

over('the line of Review says the age of the order books it used and follows the clock, and so do the titles of the prices on its rows', 'file', { target: ISHTAR }, async (w) => {
  await w.review();
  const titles = (): string[] => [...new Set(byT(w.root, 'px-sell').map((x) => x.getAttribute('title')!))];
  assert.equal(line(w, 'price-basis-line'), 'Priced at Jita sell, read 5 min ago.');
  assert.deepEqual(titles(), ['Jita sell, read 5 min ago'], 'the book of the row, not the hub table');
  await w.clock.advance(10 * MIN);
  assert.equal(line(w, 'price-basis-line'), 'Priced at Jita sell, read 15 min ago.');
  assert.deepEqual(titles(), ['Jita sell, read 15 min ago']);
});

/** The total on screen, as short as the page writes it: of Build or buy, or of Review. */
const short = (w: World): string => {
  const x = byT(w.root, 'review-summary')[0]?.all().find((e) => e.parent?.textContent.startsWith('Cost after stock') && e.getAttribute('title')?.endsWith(' ISK'));
  const text = (x ?? byT(w.root, 'you-pay')[0]!).textContent;
  return / ?([\d.]+ [KMBT]?) ?ISK/.exec(text.replace(/^You pay/, ''))![1]!;
};
const READ = 'Priced at Jita sell, read 5 min ago.', READ_4 = 'Priced at Jita sell, read 4 min ago.';

over('Review says by how much newer prices moved the total of Build or buy, and nothing when it reads none', 'file', { target: ISHTAR }, async (w) => {
  await w.rest('you-pay');
  const before = short(w);
  assert.equal(w.seen.mark, false);
  assert.notEqual(await w.review(), '');
  assert.equal(line(w, 'price-basis-line'), READ, 'the same file');
  await w.leave();
  w.data.depth = w.file(2, NOW - 5 * MIN + 1_000, NOW - 1_000);
  await w.review();
  const after = short(w);
  assert.notEqual(after, before);
  assert.equal(line(w, 'price-basis-line'), `${READ_4} Newer prices: ${before} \u2192 ${after} ISK.`);
  await w.leave();
  await w.review();
  assert.equal(line(w, 'price-basis-line'), READ_4, 'Build or buy has shown the new total meanwhile');
});

over('Review says nothing of a newer file that leaves the total as it was', 'file', { target: ISHTAR }, async (w, esi) => {
  await w.rest('you-pay');
  w.data.depth = w.file(1, NOW - 4 * MIN, NOW - 1_000);
  assert.equal(await w.review(), esi.total);
  assert.equal(line(w, 'price-basis-line'), 'Priced at Jita sell, read 4 min ago.');
});

over('newer prices after a total that was an estimate: Review names it as one', 'file', { target: ISHTAR, haul: HAUL, volumes: 'fail' }, async (w) => {
  await w.rest('you-pay');
  const before = short(w);
  w.volumes.how = 'now';
  w.data.depth = w.file(2, NOW - 4 * MIN, NOW - 1_000);
  await w.review();
  assert.deepEqual(chips(w), []);
  assert.equal(line(w, 'price-basis-line'), `Priced at Jita sell, with hauling from Jita. Order books read 4 min ago. Newer prices: ${before} (an estimate) \u2192 ${short(w)} ISK.`);
});

over('newer prices with a total that is still an estimate: Review says only that they were read', 'file', { target: ISHTAR, haul: HAUL, volumes: 'fail' }, async (w) => {
  await w.rest('you-pay');
  w.data.depth = w.file(2, NOW - 4 * MIN, NOW - 1_000);
  await w.review();
  assert.deepEqual(chips(w), [CHIP]);
  assert.equal(line(w, 'price-basis-line'), 'Priced at Jita sell, read 4 min ago. Newer prices were read.');
});

over('Review takes back what it says of newer prices once they are old', 'file', { target: ISHTAR }, async (w) => {
  await w.rest('you-pay');
  w.data.depth = w.file(2, NOW - 4 * MIN, NOW - 1_000);
  await w.review();
  assert.match(line(w, 'price-basis-line'), /Newer prices: /);
  await w.clock.advance(40 * MIN);
  await flush();
  assert.match(line(w, 'price-basis-line'), /now old\. Go Back, then open Review again\.$/);
});

over('Create that read old books again passes on by how much the new prices moved the total of Review', 'file', { target: ISHTAR }, async (w) => {
  const second = await fromEsi({ target: ISHTAR }, 2);
  await w.review();
  const before = short(w);
  await w.clock.advance(40 * MIN);
  w.data.depth = w.file(2, w.clock.now() - MIN);
  assert.equal((await w.create()).total, second!.total);
  const after = iskShort(Number(second!.total.replace(/[^\d.]/g, '')));
  assert.notEqual(`${before} ISK`, after);
  assert.deepEqual(w.told, [`with newer prices: ${before} \u2192 ${after}`]);
});

over('Create that read nothing again, or the same prices again, has nothing to pass on', 'file', { target: ISHTAR }, async (w, esi) => {
  await w.review();
  await w.clock.advance(40 * MIN);
  w.data.depth = w.file(1, w.clock.now() - MIN);
  assert.equal((await w.create()).total, esi.total);
  assert.deepEqual(w.told, [undefined]);
});

over('Create of the plan on screen has nothing to pass on', 'file', { target: ISHTAR }, async (w) => {
  await w.review();
  w.data.depth = w.file(2, NOW - MIN, NOW - 1_000);
  await w.create();
  assert.deepEqual(w.told, [undefined]);
});

over('Create that read old books again for a total that is an estimate passes on the fact without figures', 'file', { target: ISHTAR, haul: HAUL, volumes: 'fail' }, async (w) => {
  await w.review();
  await w.clock.advance(40 * MIN);
  w.data.depth = w.file(2, w.clock.now() - MIN);
  await w.create();
  assert.deepEqual(w.told, ['with newer prices']);
});

over('Create that read the hub again and not the old Home orders passes on the fact without figures', 'file', { target: ISHTAR, home: STATION, few: true }, async (w) => {
  await w.review();
  await w.clock.advance(40 * MIN);
  w.data.depth = w.file(2, w.clock.now() - MIN);
  w.esiNow.homeDown = true;
  assert.notEqual((await w.create()).lacks, undefined, 'old Home orders are in the total');
  assert.deepEqual(w.told, ['with newer prices']);
});

over('newer prices after a total with old Home orders in it: Review names it as an estimate', 'file', { target: ISHTAR, home: STATION }, async (w) => {
  await w.review();
  await w.clock.advance(40 * MIN);
  w.data.depth = w.file(1, w.clock.now() - MIN, w.clock.now() - 1_000);
  w.esiNow.homeDown = true;
  await w.leave();
  await w.review();
  await w.leave();
  const before = short(w);
  // A read that failed is not asked again for a minute.
  await w.clock.advance(1.5 * MIN);
  w.esiNow.homeDown = false; w.esiNow.round = 2;
  w.data.depth = w.file(2, w.clock.now() - MIN, w.clock.now() - 1_000);
  await w.review();
  assert.match(line(w, 'price-basis-line'), new RegExp(`Newer prices: ${before} \\(an estimate\\) \u2192 `));
});

over('a Home whose orders get old sooner than the file is marked at its own age', 'file', { target: ISHTAR, home: STATION }, async (w) => {
  await w.rest('you-pay');
  const from = w.clock.now();
  await w.clock.advance(14 * MIN);
  assert.deepEqual(chips(w), []);
  await w.clock.advance(MIN);
  assert.ok(w.clock.now() < from + 25 * MIN);
  await flush();
  assert.deepEqual(chips(w), [OLD_MARK]);
  assert.equal(line(w, 'price-age'), 'Jita prices read 20 min ago. Some Home orders are old now. Opening Review reads them again.', 'the prices of Jita are not the old ones');
});

over('a Home whose orders get old while Review is open: the line of Review says which age is the old one', 'file', { target: ISHTAR, home: STATION, few: true }, async (w) => {
  await w.review();
  await w.clock.advance(15 * MIN);
  await flush();
  assert.deepEqual(chips(w), [OLD_MARK]);
  assert.match(line(w, 'price-basis-line'), /^Priced at .*Home station.*\. Some order books, read 15 min ago, are old now\. Go Back, then open Review again\.$/);
});


over('a Home that sells everything the plan buys: the line of Review gives its own age', 'file', { target: ISHTAR, home: STATION }, async (w) => {
  await w.review();
  await w.clock.advance(15 * MIN);
  await flush();
  assert.equal(line(w, 'price-basis-line'), 'Priced at Home station sell, read 15 min ago, now old. Go Back, then open Review again.');
});
