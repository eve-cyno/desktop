// Random sequences on Review while its order books are out: side, hauling, slots, leaving and coming back, some books landing, some failing,
// time passing (books expire), in any order. At rest the figures are those of a new wizard on the stored draft with the same books, and the mark by the total ("Estimates
// until the order book is read") is on exactly while a book is out; Create stores the total Review shows; with ESI down Review comes to rest. Real engine, real price cache, fake ESI and DOM. Half of the sequences
// do not wait between actions; half have a Home market, whose books are read slower than the hub's. A failure prints the seed; REVIEW_SEED=<n> runs that sequence alone. In the style of fakes/undo-random.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets, blueprintRow } from './fakes/assets.js';
import { BP, CARACAL, CERBERUS, NEED, TICKED } from './fakes/holdings.js';
import { FakeStorage } from './fakes/storage.js';
import { FakeClock } from './fakes/esi.js';
import { FakeData, hubTable, order } from './fakes/data.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import { createAssetsSource } from '../src/assets/client.js';
import { cachePrices } from '../src/project/reprice-prices.js';
import type { RepricePrices } from '../src/project/reprice-prices.js';
import { createTrackSession } from '../src/track/session.js';
import type { UndoChange } from '../src/track/replan.js';
import { SKILLS, fakeTimer } from './fakes/runner.js';
import { mountWizard } from '../src/ui/wizard.js';
import type { WizardDeps } from '../src/ui/wizard.js';
import { wizardCreate } from '../src/project/create.js';
import { PriceCache } from '../src/prices/cache.js';
import type { Market } from '../src/prices/depth.js';
import { marketCellOf } from '../src/ui/wizard-plan.js';
import type { Ctx } from '../src/ui/wizard-steps.js';
import { StructureMarkets } from '../src/prices/structure.js';
import { basisOf, storedBasis } from '../src/prices/basis.js';
import type { StoredBasis } from '../src/prices/basis.js';
import { iskFull, mountPrices } from '../src/ui/prices.js';

// The same generator as plugins/assets/test/helpers/rng.ts, copied: this plugin's build does not reach into another plugin.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const SEQUENCES = 32;
const ACTIONS = 7;
/** The longest a sequence may take (it takes 1 to 3 s). */
const SEQUENCE_MS = 60_000;
const NOW = Date.parse('2026-12-22T12:00:00Z');
const AZBEL = { id: '01900000-1111-7111-8111-111111111111', label: 'Azbel Yard', kind: 'structure', structureTypeId: 35826, systemId: 30000021, security: 'null', rigTypeIds: [], source: {} };
const TATARA = { ...AZBEL, id: '01900000-3333-7333-8333-333333333333', label: 'Tatara Reactor', structureTypeId: 35836 };
const ISHTAR = 12005;
/** A station that sells every type at half the hub's price. */
const HOME = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home station' };
/** A player structure with the same prices. */
const STRUCTURE = { v: 1, kind: 'structure', structureId: 1035000007947, name: 'Home Sotiyo', characterId: 90000001 };

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const off = (e: El): boolean => e.getAttribute('disabled') !== null || (e as unknown as { disabled?: boolean }).disabled === true;
const flush = async (n = 20): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); };
const tap = (e: El): void => { e.fire('click', { stopPropagation: () => undefined }); };

/** The order books: each read stays out until the test lands or fails it. */
class Books {
  readonly clock = new FakeClock(NOW);
  /** The types the wizards priced so far; the hub estimates carry two of three of them. */
  readonly types = new Set<number>();
  readonly out: Array<{ home: boolean; typeId: number; res: () => void; rej: () => void }> = [];
  /** The type of every read so far. */
  readonly reads: number[] = [];
  /** The same for the Home market. */
  readonly homeReads: number[] = [];
  /** The real time after which this sequence is over: a price asked for later throws. */
  readonly end = Date.now() + SEQUENCE_MS;
  /** A read answers with the prices of this round. */
  round = 1;
  /** Every read answers at once, or every read of the hub. */
  instant: boolean | 'hub' = false;
  /** How long an answer says it is good (ms): 5 minutes as ESI's, or 30 as a book of the order-book file. */
  life = 300_000;
  /** Until when a book that landed at `at` is used: the end it came with, but at least 15 minutes. */
  bookEnd(at: number): number { return at + Math.max(this.life, 900_000); }
  /** Home answers only when nothing is out at the hub, and after the plan stopped waiting for it. */
  slowHome = false;
  /** The types whose book landed at least once, at the hub and at Home: what the wizard can know. A structure's read holds every type. */
  wholeHome = false;
  readonly got = { hub: new Set<number>(), home: new Set<number>() };
  /** When each book landed last; a structure's one read under type 0. */
  readonly at = { hub: new Map<number, number>(), home: new Map<number, number>() };
  /** Home reads that landed and that failed by an action of a sequence. */
  homeSeen = { land: 0, fail: 0 };
  readonly cache: PriceCache;
  /** The orders of STRUCTURE, all in one read, at the prices of HOME. */
  readonly structures = new StructureMarkets({ clock: this.clock, granted: async () => true, characters: () => [90000001], gateway: { get: () => new Promise((resolve, reject) => {
    this.homeReads.push(0);
    this.out.push({ home: true, typeId: 0, rej: () => reject(new Error('the read failed')), res: () => { this.wholeHome = true; this.at.home.set(0, this.clock.now()); resolve({ status: 200, pages: 1, expiresAt: this.clock.now() + this.life,
      body: [...this.types].map((t) => order({ type_id: t, order_id: t, volume_remain: 1_000_000_000, location_id: STRUCTURE.structureId, price: this.priceOf(t) * 0.5 * (1 + this.round / 10) })) } as unknown as EsiResult); } });
  }) } });
  constructor() {
    const get = (_lane: number, p: EsiGetParams): Promise<EsiResult> => new Promise((resolve, reject) => {
      const typeId = Number(p.query?.type_id);
      const home = p.path.includes(String(HOME.regionId));
      (home ? this.homeReads : this.reads).push(typeId);
      const price = this.priceOf(typeId) * (home ? 0.5 : 1) * (1 + this.round / 10);
      const o = { type_id: typeId, volume_remain: 1_000_000_000, ...(home ? { location_id: HOME.stationId } : {}) };
      this.out.push({ home, typeId, rej: () => reject(new Error('the read failed')), res: () => { (home ? this.got.home : this.got.hub).add(typeId); (home ? this.at.home : this.at.hub).set(typeId, this.clock.now()); resolve({
        status: 200, pages: 1, expiresAt: this.clock.now() + this.life, body: [order({ ...o, order_id: typeId, price }), order({ ...o, order_id: typeId + 1e9, price: price * 0.8, is_buy_order: true })],
      } as unknown as EsiResult); } });
      if (this.instant === true || (this.instant === 'hub' && !home)) this.out.pop()!.res();
    });
    const data = new FakeData(this.clock, {});
    const pack = data.getPack;
    data.getPack = (p) => { data.table = hubTable(Object.fromEntries([...this.types].filter((t) => t % 3 !== 0).map((t) => [t, this.priceOf(t)]))); return pack(p); };
    this.cache = new PriceCache({ gateway: { get, answered: () => 0 } as never, data: data as never, clock: this.clock, timer: this.clock, characterId: 90000001 });
  }
  private priceOf(t: number): number { return 100 + (t * 7919) % 90_000; }
  /** The types whose book is being read and is not there yet, at the hub or at Home. */
  outNow(): number[] { return [...this.types].filter((t) => { const x = this.cache.cell(t); return (x?.pending === true && x.state !== 'depth') || this.homeCell(t)?.pending === true; }); }
  homeCell(t: number): ReturnType<PriceCache['marketCell']> { return this.cache.marketCell({ region: HOME.regionId, station: HOME.stationId }, t); }
  /** The reads that answer next. */
  turn(): Books['out'] { const hub = this.out.filter((x) => !x.home); return this.slowHome && hub.length > 0 ? hub : [...this.out]; }
  /** Lands or fails what is out at one of the two markets. */
  answer(home: boolean, how: 'res' | 'rej'): void { const now = this.out.filter((x) => x.home === home); this.out.splice(0, this.out.length, ...this.out.filter((x) => x.home !== home)); for (const x of now) x[how](); }
  /** Drawing again and again without a pause lets no timer of the test run, so the wizard itself is stopped here. */
  inTime(): void { if (Date.now() > this.end) throw new Error(`the sequence did not end in ${SEQUENCE_MS / 1000} s`); }
  prices(): WizardDeps['prices'] {
    const c = this.cache, note = (ids: readonly number[]): void => { for (const t of ids) this.types.add(t); };
    return {
      requestQuick: (ids: readonly number[]) => { note(ids); return c.requestQuick(ids); }, request: (ids: readonly number[]) => { note(ids); return c.request(ids); },
      cell: (t: number) => { this.inTime(); return c.cell(t); }, settledCount: (ids: readonly number[]) => c.settledCount(ids), readCount: (ids: readonly number[], now?: boolean) => c.readCount(ids, now),
      on: (fn: () => void) => c.on(fn),
      requestMarket: (m: Market, ids: readonly number[]) => c.requestMarket(m, ids), marketCell: (m: Market, t: number) => c.marketCell(m, t),
    } as unknown as WizardDeps['prices'];
  }
}

type Real = Awaited<ReturnType<Awaited<ReturnType<typeof engineHelper>>['realClient']>>['client'];
type Draft = Record<string, unknown>;
/** What the count of the missing prices reads of an engine answer. */
interface EnginePlan { buyList: Array<{ typeId: number; quantity: number | bigint }>; jobs: Array<{ activity: number; blueprintTypeId: number }> }
/** What the fake ESI had answered at some moment. */
interface Landed { hub: ReadonlySet<number>; home: ReadonlySet<number>; hubAt: ReadonlyMap<number, number>; homeAt: ReadonlyMap<number, number>; wholeHome: boolean }
const landedNow = (b: Books): Landed => ({ hub: new Set(b.got.hub), home: new Set(b.got.home), hubAt: new Map(b.at.hub), homeAt: new Map(b.at.home), wholeHome: b.wholeHome });
interface World { root: El; store: Store; books: Books; planned: () => EnginePlan;
  /** What had landed when the plan of `planned` was made: the stored one, or without a project the last. */
  landed: () => Landed;
  busy: () => boolean; dispose: () => void }

/** `homeWaitMs`: the longest a plan waits for its Home books; past it the plan is made at the hub's price. */
async function open(real: Real, draft: Draft, books: Books, homeWaitMs?: number, more: Partial<WizardDeps> = {}): Promise<World> {
  let inFlight = 0, last: { answer: unknown; key: string } | undefined, created: typeof last;
  const pricesOf = (p: unknown): string => JSON.stringify((p as { snapshots?: { prices?: unknown } }).snapshots?.prices ?? null, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v));
  const landed = new Map<string, Landed>();
  const counted = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { inFlight++; try { return await f(...a); } finally { inFlight--; } };
  const client = {
    search: counted((p: unknown) => real.search(p as never)), recipe: counted((p: unknown) => real.recipe(p as never)), catalog: counted((p?: unknown) => real.catalog(p as never)),
    facilityTerms: counted((p: unknown) => real.facilityTerms(p as never)), assist: counted((p: unknown) => real.assist(p as never)), plan: counted(async (p: unknown) => {
      const key = pricesOf(p);
      landed.set(key, landedNow(books));
      const answer = await real.plan(p as never);
      last = { answer, key };
      return answer;
    }),
  };
  // Create gives the engine the prices of the plan it stores once more. Review may make a plan of its own beside it.
  const creator = { ...client, plan: async (p: unknown) => { const answer = await real.plan(p as never); created = { answer, key: pricesOf(p) }; return answer; } };
  const store = await Store.open(new FakeStorage(), { now: () => NOW });
  await store.putFacility(AZBEL as never);
  await store.putFacility(TATARA as never);
  await store.putDraft(structuredClone(draft) as never);
  const fake = new FakeAssets();
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const deps = {
    store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: books.clock, debounceMs: 0, repriceMs: 1, reviewFirstMs: 5, ...(homeWaitMs === undefined ? {} : { marketTimeoutMs: homeWaitMs }),
    prices: books.prices(), structures: books.structures, volumes: async (types: readonly number[]) => new Map(types.map((t) => [t, 1 + (t % 50)] as const)),
    characters: [{ id: 90000001, name: 'Pilot 1' }],
    esi: { skills: async () => ({ skills: [3380, 3388, 3387, 24625, 3406, 24624, 45746, 45748, 45749, 3402, 3403, 3408].map((skill_id) => ({ skill_id, active_skill_level: 5, trained_skill_level: 5, skillpoints_in_skill: 0 })) }) },
    create: wizardCreate({ store, client: creator as never, clock: books.clock }), ...more,
  } as unknown as WizardDeps;
  const view = mountWizard(root as unknown as HTMLElement, deps);
  const busy = (): boolean => inFlight > 0 || root.all().some((e) => e.getAttribute('aria-busy') === 'true' || (e.getAttribute('data-t') === 'busy' && e.textContent !== ''));
  await view.ready;
  tap(byT(root, 'draft-continue')[0]!);
  return { root, store, books, landed: () => landed.get((created ?? last)!.key)!, planned: () => (created ?? last)!.answer as EnginePlan, busy, dispose: () => view.dispose() };
}

/** Waits until nothing is being worked out and `t` is drawn: three quiet looks in a row. */
async function settle(w: World, t: string): Promise<void> {
  const end = Date.now() + 20_000;
  for (let quiet = 0; quiet < 3;) {
    w.books.inTime();
    if (Date.now() > end) throw new Error(`the page did not settle on ${t} (busy ${w.busy()}): ${w.root.textContent.slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 2));
    await flush();
    quiet = !w.busy() && byT(w.root, t).length === 1 ? quiet + 1 : 0;
  }
}
const toReview = async (w: World): Promise<void> => {
  await settle(w, 'you-pay');
  tap(byT(w.root, 'next')[0]!);
};
const marked = (w: World): boolean => byT(w.root, 'estimate-chip').length > 0;
/** Every tile of Review: the total, the fees, the longest chain and the hauling. */
const tiles = (w: World): string => byT(w.root, 'review-summary').map((x) => x.textContent).join();

/**
 * What the stored total misses, counted from the engine's last answer (Create's own) and from what the fake ESI had answered when the stored plan was made, never from the
 * plugin's cells: `books` is every item bought, and every formula with a price, whose book never came from the hub or from the draft's Home; `formulas` is
 * every formula with neither an estimate nor a book. No pilot owns a blueprint here, so every reaction needs its formula.
 */
function missing(w: World, own: readonly number[] = []): { books?: number; formulas?: number } | undefined {
  const { books } = w, plan = w.planned(), had = w.landed();
  const basis = (w.store.getRev(w.store.getProjectIndex()[0]!.id, 1)!.input as { priceBasis?: { home?: { kind: string } } }).priceBasis;
  const home = basis?.home, atHome = (t: number): boolean => (home?.kind === 'structure' ? had.wholeHome : had.home.has(t));
  // A book past its own end still prices its type, and it counts as not read.
  const young = (m: ReadonlyMap<number, number>, t: number): boolean => { const a = m.get(t); return a !== undefined && books.clock.now() < books.bookEnd(a); };
  const youngHome = (t: number): boolean => atHome(t) && young(had.homeAt, home?.kind === 'structure' ? 0 : t);
  const unread = (t: number): boolean => !own.includes(t) && (!(had.hub.has(t) && young(had.hubAt, t)) || (home !== undefined && !youngHome(t)));
  const formulas = new Set(plan.jobs.filter((j) => j.activity === 11).map((j) => j.blueprintTypeId));
  const unpriced = new Set([...formulas].filter((t) => t % 3 === 0 && !own.includes(t) && !had.hub.has(t) && !(home !== undefined && atHome(t))));
  const inTotal = new Set([...plan.buyList.filter((b) => Number(b.quantity) > 0).map((b) => b.typeId), ...[...formulas].filter((t) => !unpriced.has(t))]);
  const n = [...inTotal].filter(unread).length;
  return n + unpriced.size === 0 ? undefined : { ...(n > 0 ? { books: n } : {}), ...(unpriced.size > 0 ? { formulas: unpriced.size } : {}) };
}
/** The types in the total of the plan on screen whose hub or Home book did land, but is past its own end: counted like `missing`, never from the plugin's cells. */
function oldBooks(w: World, home: boolean): number[] {
  const { books } = w, plan = w.planned(), now = books.clock.now();
  const old = (m: ReadonlyMap<number, number>, t: number): boolean => { const a = m.get(t); return a !== undefined && now >= books.bookEnd(a); };
  const paid = new Set([...plan.buyList.filter((b) => Number(b.quantity) > 0).map((b) => b.typeId), ...plan.jobs.filter((j) => j.activity === 11).map((j) => j.blueprintTypeId)]);
  return [...paid].filter((t) => old(books.at.hub, t) || (home && old(books.at.home, t)));
}
/** The wizard's timers for the random sequences: the wait for a book to pass its end goes by the clock of the books, every other one by real time. */
const byBooks = (books: Books): WizardDeps['timer'] => {
  const ends = new Set<unknown>();
  return {
    set: (fn, ms) => {
      const due = books.clock.now() + ms;
      if (![...books.at.hub.values(), ...books.at.home.values()].some((at) => books.bookEnd(at) === due)) return setTimeout(fn, ms);
      const h = books.clock.set(fn, ms);
      ends.add(h);
      return h;
    },
    clear: (h) => { if (ends.delete(h)) books.clock.clear(h); else clearTimeout(h as ReturnType<typeof setTimeout>); },
  };
};
/** The mark of the project Create stored. */
const lacks = (w: World): unknown => w.store.getProjectIndex()[0]!.summary.costLacks;

/** Clicks Create project with every new read failing, and returns the total it stored, as the tile of Review writes it. */
async function createdTotal(w: World): Promise<string | null> {
  await settle(w, 'create');
  tap(byT(w.root, 'create')[0]!);
  while (w.store.getProjectIndex().length === 0) {
    w.books.inTime();
    if (byT(w.root, 'msg-error').length > 0) throw new Error(`Create failed: ${byT(w.root, 'msg-error')[0]!.textContent}`);
    fail(w.books, w.books.out.length);
    await new Promise((r) => setTimeout(r, 2));
  }
  const total = w.store.getProjectIndex()[0]!.summary?.costTotal;
  return total === undefined ? null : `${iskFull(BigInt(total))} ISK`;
}
/** The full amount behind the total of Review. */
const total = (w: World): string | null => drawn(w).all().filter((x) => x.getAttribute('title')?.endsWith(' ISK') && x.parent?.textContent.startsWith('Cost after stock'))[0]?.getAttribute('title') ?? null;

type Kind = 'side' | 'haul' | 'slots' | 'again' | 'land' | 'fail' | 'time';
const KINDS: Kind[] = ['side', 'side', 'haul', 'slots', 'again', 'land', 'land', 'land', 'fail', 'time', 'time'];
/** Seconds: inside every hold, past the hold of a failed read, most of a book's 15 minutes, past them. */
const STEPS = [20, 70, 600, 910] as const;
const HAULS: ReadonlyArray<Readonly<Record<string, string>>> = [
  { rate: '', coll: '', max: '', min: '' }, { rate: '800', coll: '1', max: '300000', min: '5' }, { rate: '1500', coll: '2', max: '60000', min: '10' },
];

/** One action: its words, or null when there is nothing to do it on now. */
async function act(w: World, books: Books, kind: Kind, rnd: () => number): Promise<string | null> {
  const { root } = w;
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(rnd() * list.length)];
  const type = (input: El, value: string): void => { input.value = value; input.fire('input', {}); };
  const fields = (t: string): El[] => {
    if (byT(root, 'assume-drawer').length === 0) { const o = byT(root, 'assume-open')[0]; if (o !== undefined) tap(o); }
    return byT(root, t).filter((e) => !off(e));
  };
  switch (kind) {
    case 'side': {
      const b = byT(root, 'basis-pick').find((x) => x.getAttribute('aria-pressed') !== 'true' && !off(x));
      if (b === undefined) return null;
      tap(b);
      return `side ${b.textContent}`;
    }
    case 'haul': {
      const inputs = fields('haul-set');
      if (inputs.length !== 4) return null;
      const haul = pick(HAULS)!;
      for (const i of inputs) type(i, haul[i.getAttribute('data-v')!]!);
      inputs[3]!.fire('change', {});
      return `haul ${haul.rate === '' ? 'off' : haul.rate}`;
    }
    case 'slots': {
      const cell = pick(fields('slots-set'));
      if (cell === undefined) return null;
      const value = pick(['', '1', '2', '3'])!;
      type(cell, value);
      cell.fire('change', {});
      return `slots ${cell.getAttribute('data-v')} ${value === '' ? 'no limit' : value}`;
    }
    case 'again': {
      const b = byT(root, 'back')[0];
      if (b === undefined || off(b)) return null;
      tap(b);
      await toReview(w);
      return 'leave and come back';
    }
    case 'time': {
      const sec = pick(STEPS)!;
      books.round++;
      await books.clock.advance(sec * 1000);
      return `${sec} s pass`;
    }
    case 'land': case 'fail': {
      if (books.out.length === 0) return null;
      const turn = books.turn();
      const n = rnd() < 0.3 ? turn.length : 1 + Math.floor(rnd() * Math.min(12, turn.length));
      for (let i = 0; i < n; i++) {
        const x = turn.splice(Math.floor(rnd() * turn.length), 1)[0]!;
        books.out.splice(books.out.indexOf(x), 1);
        if (x.home) books.homeSeen[kind]++;
        if (kind === 'land') x.res(); else x.rej();
      }
      return `${kind} ${n}, ${books.out.length} left`;
    }
  }
}

const DRAFT: Draft = {
  v: 1, ord: 3, step: 6, savedAt: new Date(NOW).toISOString(), name: 'Ishtar',
  input: { targets: [{ typeId: ISHTAR, quantity: 1, goal: 'build' }], priceBasis: { v: 2, side: 'sell', hub: 'jita', from: { side: true, home: true, haul: true } } },
  picks: { placeIds: [], characterIds: [90000001], groupProfiles: {} },
  assume: { longestJobS: 30 * 86_400, fromSlots: true },
};

const HOME_DRAFT: Draft = { ...DRAFT, input: { ...(DRAFT.input as object), priceBasis: { ...(DRAFT.input as { priceBasis: object }).priceBasis, home: HOME } } };

const STRUCTURE_DRAFT: Draft = { ...DRAFT, input: { ...(DRAFT.input as object), priceBasis: { ...(DRAFT.input as { priceBasis: object }).priceBasis, home: STRUCTURE } } };

/** Lands every read that is out, and those that start meanwhile; or fails them, so each type keeps the book it had. */
async function landAll(books: Books, w: World, t: string, how: 'res' | 'rej' = 'res', home: 'res' | 'rej' = how): Promise<void> {
  // A plan waits for its Home reads before it is drawn, so they are answered meanwhile, unless they are the slow ones.
  const pump = setInterval(() => { if (!books.slowHome) for (let i = books.out.length; i-- > 0;) if (books.out[i]!.home) books.out.splice(i, 1)[0]![home](); }, 1);
  try {
    for (let quiet = 0; quiet < 2;) {
      await settle(w, t);
      quiet = books.out.length === 0 ? quiet + 1 : 0;
      const turn = books.turn();
      books.out.splice(0, books.out.length, ...books.out.filter((x) => !turn.includes(x)));
      for (const x of turn) x[x.home ? home : how]();
    }
  } finally { clearInterval(pump); }
}

/** The summary on screen: another node after each drawing. */
const drawn = (w: World): El => byT(w.root, 'review-summary')[0]!;
const fail = (books: Books, n: number): void => { for (const x of books.out.splice(0, n)) x.rej(); };

/**
 * ESI is down: every read fails, over more than the 60 s after which a failed type may be asked again, while other books expire. Returns the
 * drawings and the most reads of one type until nothing is out; both have a limit, whatever the number of rounds.
 */
async function esiDown(books: Books, w: World): Promise<{ drawings: number; most: number }> {
  const from = books.reads.length, homeFrom = books.homeReads.length;
  let drawings = 0, last = drawn(w);
  const look = async (): Promise<void> => { await settle(w, 'review-summary'); if (drawn(w) !== last) { drawings++; last = drawn(w); } };
  for (let round = 0; books.out.length > 0; round++) {
    const reads = books.reads.slice(from);
    assert.ok(round < 6, `ESI is down and Review still reads after ${round} rounds: ${drawings} drawings, ${reads.length} reads of ${new Set(reads).size} types`);
    fail(books, Math.ceil(books.out.length / 2));
    await look();
    await books.clock.advance(61_000);
    fail(books, books.out.length);
    await look();
  }
  const times = new Map<number, number>();
  for (const t of [...books.reads.slice(from), ...books.homeReads.slice(homeFrom).map((x) => -x)]) times.set(t, (times.get(t) ?? 0) + 1);
  return { drawings, most: Math.max(0, ...times.values()) };
}

test('Review with ESI down: a type that failed is asked again after books landed, not after a drawing that only failures caused', async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const books = new Books();
  let w: World | undefined;
  try {
    w = await open(real, DRAFT, books);
    await toReview(w);
    await settle(w, 'review-summary');
    const failed = books.out.slice(0, 20).map((x) => x.typeId);
    fail(books, 20);
    await books.clock.advance(61_000);
    let from = books.reads.length, was = drawn(w);
    for (const x of books.out.splice(0)) x.res();
    await settle(w, 'review-summary');
    assert.notEqual(drawn(w), was, 'the landed books are drawn');
    const again = books.reads.slice(from);
    assert.ok(again.length > 1 && again.every((x) => failed.includes(x)), `and the failed ones that are bought are asked again: ${again.join()} of ${failed.join()}`);
    assert.ok(marked(w));
    from = books.reads.length; was = drawn(w);
    fail(books, 1);
    await books.clock.advance(61_000);
    fail(books, books.out.length);
    await settle(w, 'review-summary');
    assert.notEqual(drawn(w), was, 'the failures are drawn');
    assert.deepEqual(books.reads.slice(from), [], 'and nothing is asked again');
    assert.equal(marked(w), false);
  } finally { w?.dispose(); real.dispose(); }
});

/** One wizard on `draft`, with the real engine; skipped without its build. */
const withWizard = (name: string, draft: Draft, run: (w: World, books: Books, real: Real) => Promise<void>, homeWaitMs?: number, more?: Partial<WizardDeps>): void => {
  test(name, async (t) => {
    const h = await engineHelper();
    if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
    const { client: real } = await h.realClient();
    (globalThis as { document: unknown }).document = doc;
    const books = new Books();
    let w: World | undefined;
    try { w = await open(real, draft, books, homeWaitMs, more); await run(w, books, real); } finally { w?.dispose(); real.dispose(); }
  });
};
/** You pay on Build or buy. */
const paid = (w: World): string | undefined => /^You pay(.+? ISK|—)/.exec(byT(w.root, 'you-pay')[0]!.textContent)?.[1];
/** The total of HOME_DRAFT with every Home book of round 1. */
const HOME_TOTAL = '28,965,619,101.65 ISK';
const texts = (w: World, t: string): string[] => byT(w.root, t).map((x) => x.textContent);

withWizard('a Home book whose re-read fails keeps its price in Review and in the stored project, and Review says its age', HOME_DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  const was = total(w);
  assert.ok(was !== null);
  assert.deepEqual(texts(w, 'review-check').filter((x) => x.startsWith('Home prices')), []);
  await books.clock.advance(910_000);
  tap(byT(w.root, 'back')[0]!);
  await landAll(books, w, 'you-pay', 'res', 'rej');
  await toReview(w);
  await landAll(books, w, 'review-summary', 'res', 'rej');
  assert.equal(total(w), was, 'the Home price stays');
  assert.match(texts(w, 'review-check').filter((x) => x.startsWith('Home prices')).join(), /^Home prices: \d+ items use old Home orders, read 15 min ago\.$/);
  assert.equal(await createdTotal(w), was, 'and the project stores it');
});

withWizard('Build is planned again with the Home books that land when the player goes back to it after a failure', HOME_DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay', 'rej');
  await toReview(w);
  await landAll(books, w, 'review-summary', 'rej');
  await books.clock.advance(70_000);
  tap(byT(w.root, 'back')[0]!);
  await landAll(books, w, 'you-pay');
  await settle(w, 'you-pay');
  assert.equal(paid(w), '28.97 B ISK');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  assert.equal(total(w), HOME_TOTAL);
});

withWizard('Try again on Build reads the failed Home books too', HOME_DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay', 'rej');
  await toReview(w);
  await landAll(books, w, 'review-summary', 'rej');
  await books.clock.advance(70_000);
  tap(byT(w.root, 'back')[0]!);
  await landAll(books, w, 'you-pay', 'rej');
  await books.clock.advance(70_000);
  assert.equal(paid(w), '—');
  tap(byT(w.root, 'retry')[0]!);
  await landAll(books, w, 'you-pay');
  await settle(w, 'you-pay');
  assert.equal(paid(w), '28.97 B ISK');
});

/** The Home reads fail, on Build or buy, on Review, and on Build or buy once more, and the hub's as `hub` says; the next one may be asked. */
const allFailed = async (w: World, books: Books, hub: 'res' | 'rej'): Promise<void> => {
  await landAll(books, w, 'you-pay', hub, 'rej');
  await toReview(w);
  await landAll(books, w, 'review-summary', hub, 'rej');
  await books.clock.advance(70_000);
  tap(byT(w.root, 'back')[0]!);
  await landAll(books, w, 'you-pay', hub, 'rej');
  await books.clock.advance(70_000);
};
const sorted = (xs: Iterable<number>): number[] => [...xs].sort((a, b) => a - b);

withWizard('entering Review asks every price that failed once more', DRAFT, async (w, books) => {
  await allFailed(w, books, 'rej');
  const from = books.reads.length;
  await toReview(w);
  await settle(w, 'review-summary');
  assert.deepEqual(sorted(books.reads.slice(from)), sorted(books.types));
  await landAll(books, w, 'review-summary');
  assert.equal(books.reads.length - from, books.types.size, 'and no second time');
  assert.equal(marked(w), false);
  assert.deepEqual(texts(w, 'review-check').filter((x) => x.startsWith('Jita prices')), []);
});

withWizard('entering Review asks the Home prices that failed once more', HOME_DRAFT, async (w, books) => {
  await allFailed(w, books, 'res');
  const from = books.homeReads.length;
  await toReview(w);
  await landAll(books, w, 'review-summary', 'rej', 'res');
  assert.deepEqual(sorted(books.homeReads.slice(from)), sorted(books.types));
  assert.equal(total(w), HOME_TOTAL);
});

withWizard('Build or buy says the age of the order books it uses, expired ones and those that could not be read again too', DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  await books.clock.advance(910_000);
  tap(byT(w.root, 'back')[0]!);
  await settle(w, 'you-pay');
  assert.deepEqual(texts(w, 'price-age'), ['Jita prices read 15 min ago, now old. Opening Review reads them again.']);
  await toReview(w);
  await landAll(books, w, 'review-summary', 'rej');
  tap(byT(w.root, 'back')[0]!);
  await settle(w, 'you-pay');
  assert.match(texts(w, 'msg-error').join(), /could not be readCosts below use the order books read 15 min ago\. Next stays enabled/);
});

/** Long enough for a Home book that answers at once, short enough for one that stays out. */
const HOME_WAIT_MS = 5;
/** The longest Create waits for the markets in the tests that measure the wait. */
const LIMIT_MS = 1500;
/** To Review with the hub's books read at once and every Home book out: the mark is on. */
async function homeOut(w: World, books: Books): Promise<void> {
  books.instant = 'hub';
  books.answer(false, 'res');
  await toReview(w);
  await settle(w, 'review-summary');
  assert.ok(books.out.length > 0 && books.out.every((x) => x.home), 'only Home books are out');
  assert.ok(marked(w), 'the mark is on while they are');
}
/** How often Review is drawn while `run` works. */
async function drawings(w: World, run: () => Promise<void>): Promise<number> {
  let n = 0, last = drawn(w);
  const look = setInterval(() => { const now = byT(w.root, 'review-summary')[0]; if (now !== undefined && now !== last) { n++; last = now; } }, 0);
  try { await run(); await settle(w, 'review-summary'); } finally { clearInterval(look); }
  return n;
}
/** All but one Home book land, then the last one. */
const homeLands = async (w: World, books: Books): Promise<void> => {
  const last = books.out.pop()!, was = drawn(w);
  books.answer(true, 'res');
  await settle(w, 'review-summary');
  assert.ok(drawn(w) === was, 'nothing is drawn again before the last book');
  assert.ok(marked(w));
  last.res();
};

withWizard('Home books that land last, read again after 15 min, are drawn once, and Create stores that total', HOME_DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await books.clock.advance(910_000);
  books.round = 2;
  await homeOut(w, books);
  const was = total(w);
  assert.equal(await drawings(w, () => homeLands(w, books)), 1);
  assert.equal(marked(w), false);
  assert.deepEqual(texts(w, 'review-check').filter((x) => x.startsWith('Home prices')), []);
  assert.notEqual(total(w), was);
  const now = total(w);
  assert.equal(await createdTotal(w), now);
}, HOME_WAIT_MS);

/** The words of the mark. */
const markText = (w: World): string => texts(w, 'estimate-chip').join();
withWizard('the mark of Review counts the order books that are still out, those of Home too, and no screen reader hears it', HOME_DRAFT, async (w, books) => {
  await homeOut(w, books);
  const left = (): number => books.out.length;
  const all = books.types.size + books.homeReads.length;
  assert.ok(left() > 3 && left() < all, `${left()} of ${all} are out`);
  assert.equal(markText(w), `Estimates until the last ${left()} of ${all} order books are read`);
  const was = drawn(w);
  books.out.shift()!.res();
  books.out.shift()!.rej();
  await settle(w, 'review-summary');
  assert.equal(markText(w), `Estimates until the last ${left()} of ${all} order books are read`, 'it follows a book that landed and one that failed');
  for (const x of books.out.splice(1)) x.res();
  await settle(w, 'review-summary');
  assert.equal(markText(w), `Estimates until the last of ${all} order books is read`);
  assert.equal(drawn(w), was, 'the page itself is not drawn again');
  for (let x: El | null = byT(w.root, 'estimate-chip')[0]!; x !== null; x = x.parent) assert.ok(x.getAttribute('aria-live') === null && x.getAttribute('role') !== 'status', 'the count is in no live region');
  books.answer(true, 'res');
  await settle(w, 'review-summary');
  assert.equal(marked(w), false);
}, HOME_WAIT_MS);

withWizard('the mark of Review counts the hub books that are still out', DRAFT, async (w, books) => {
  await toReview(w);
  await settle(w, 'review-summary');
  const all = books.types.size;
  assert.equal(books.out.length, all);
  assert.equal(markText(w), `Estimates until ${all} order books are read`);
  for (const x of books.out.splice(1)) x.res();
  await settle(w, 'review-summary');
  assert.equal(markText(w), `Estimates until the last of ${all} order books is read`);
});

withWizard('the mark of Review names the item volumes beside the count while both are out', { ...DRAFT, input: { ...(DRAFT.input as object), priceBasis: { ...(DRAFT.input as { priceBasis: object }).priceBasis, haul: { rateH: 80_000, feeE4: 100, maxM3E4: 3_000_000_000, minRewardH: 500_000_000 } } } }, async (w, books) => {
  await toReview(w);
  await settle(w, 'review-summary');
  const all = books.types.size;
  for (const x of books.out.splice(5)) x.res();
  await settle(w, 'review-summary');
  assert.equal(markText(w), `Estimates until the last 5 of ${all} order books and the item volumes are read`);
  for (const x of books.out.splice(1)) x.res();
  await settle(w, 'review-summary');
  assert.equal(markText(w), `Estimates until the last of ${all} order books and the item volumes are read`);
}, undefined, { volumes: () => new Promise(() => undefined), volumeTimeoutMs: 5 });

withWizard('Home books that land last on the first visit replace the hub price, and Create stores that total', HOME_DRAFT, async (w, books) => {
  await homeOut(w, books);
  assert.equal(texts(w, 'review-summary').join().includes('57.93 B'), true, 'until then the hub price stands');
  assert.equal(await drawings(w, () => homeLands(w, books)), 1);
  assert.equal(marked(w), false);
  assert.equal(total(w), HOME_TOTAL);
  assert.equal(await createdTotal(w), HOME_TOTAL);
}, HOME_WAIT_MS);

withWizard('Home books that never land keep the mark and draw nothing; when they fail Review is drawn once and asks nothing again', HOME_DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await books.clock.advance(910_000);
  await homeOut(w, books);
  const was = total(w);
  assert.equal(await drawings(w, () => new Promise((r) => setTimeout(r, 200))), 0);
  assert.ok(marked(w));
  // The last one fails after the hold of the others, which could then be asked again at once.
  const from = books.homeReads.length;
  assert.equal(await drawings(w, async () => {
    const last = books.out.pop()!;
    books.answer(true, 'rej');
    await settle(w, 'review-summary');
    await books.clock.advance(61_000);
    last.rej();
  }), 1);
  assert.ok(books.homeReads.slice(from).length <= 1, 'the drawing asks nothing again; one failed book past its hold is asked by itself (book-retry.ts)');
  if (books.out.length > 0) { books.answer(true, 'rej'); await settle(w, 'review-summary'); }
  assert.equal(books.homeReads.slice(from).length, 1, 'it failed once more: no other is asked');
  assert.ok(marked(w), 'the Home orders are older than 15 min, and the project would keep the mark');
  assert.equal(total(w), was);
  assert.match(texts(w, 'review-check').filter((x) => x.startsWith('Home prices')).join(), /^Home prices: \d+ items use old Home orders, read 1\d min ago\.$/);
}, HOME_WAIT_MS);

withWizard('the orders of a Home structure that land last are drawn once too, and a failed read asks nothing again', STRUCTURE_DRAFT, async (w, books) => {
  await homeOut(w, books);
  assert.ok(texts(w, 'review-summary').join().includes('57.93 B'), 'until then the hub price stands');
  assert.equal(await drawings(w, async () => books.answer(true, 'res')), 1);
  assert.equal(marked(w), false);
  assert.equal(total(w), HOME_TOTAL);
  await books.clock.advance(910_000);
  tap(byT(w.root, 'back')[0]!);
  await homeOut(w, books);
  assert.equal(total(w), HOME_TOTAL);
  const from = books.homeReads.length;
  assert.equal(await drawings(w, async () => { books.answer(true, 'rej'); }), 1);
  assert.deepEqual(books.homeReads.slice(from), []);
  assert.ok(marked(w), 'the Home orders are past their age');
  const now = total(w);
  assert.equal(await createdTotal(w), now);
  assert.notEqual(lacks(w), undefined, 'as in the project');
}, HOME_WAIT_MS);

/** The line about Home prices on the step on screen. */
const homeLines = (w: World): string[] => [...texts(w, 'home-scope-note'), ...texts(w, 'review-check').filter((x) => x.startsWith('Home '))];

for (const [name, draft] of [['station', HOME_DRAFT], ['structure', STRUCTURE_DRAFT]] as const) {
  withWizard(`Home prices that were never read and fail are named, in the same words on both steps: ${name}`, draft, async (w, books) => {
    await landAll(books, w, 'you-pay', 'res', 'rej');
    const build = homeLines(w);
    assert.match(build.join(), /^Home prices: \d+ items could not be read; they use Jita prices\.$/);
    await toReview(w);
    await landAll(books, w, 'review-summary', 'res', 'rej');
    assert.deepEqual(homeLines(w), build);
    assert.equal(marked(w), false);
  });

  withWizard(`a Home whose re-read fails keeps its old orders and both steps say how old they are: ${name}`, draft, async (w, books) => {
    await landAll(books, w, 'you-pay');
    assert.deepEqual(homeLines(w), []);
    await toReview(w);
    await landAll(books, w, 'review-summary');
    const was = total(w);
    assert.equal(was, HOME_TOTAL);
    await books.clock.advance(910_000);
    books.round = 2;
    tap(byT(w.root, 'back')[0]!);
    await landAll(books, w, 'you-pay', 'rej');
    const build = homeLines(w);
    assert.match(build.join(), /^Home prices: \d+ items use old Home orders, read 15 min ago\.$/);
    await toReview(w);
    await landAll(books, w, 'review-summary', 'rej');
    assert.equal(total(w), was);
    assert.deepEqual(homeLines(w), build);
    assert.equal(await createdTotal(w), was);
    assert.deepEqual(lacks(w), missing(w), 'old orders still price and count in the mark');
    assert.ok(((missing(w) as { books?: number } | undefined)?.books ?? 0) > 5);
  });
}

withWizard('one item of a Home structure that could not be read leaves the Home prices of the others', STRUCTURE_DRAFT, async (w, books) => {
  const cell = books.structures.cell.bind(books.structures);
  books.structures.cell = (id, t) => (t === 34 ? { structureId: id, typeId: t, pending: false, state: 'failed' } : cell(id, t));
  await landAll(books, w, 'you-pay');
  const build = homeLines(w);
  assert.deepEqual(build, ['Home prices: 1 item could not be read; it uses Jita prices.']);
  await toReview(w);
  await landAll(books, w, 'review-summary');
  assert.ok((w.planned() as unknown as { buyList: { typeId: number }[] }).buyList.some((x) => x.typeId === 34), 'the plan buys it');
  assert.deepEqual(homeLines(w), build);
  const stored = await createdTotal(w);
  assert.notEqual(stored, HOME_TOTAL);
  assert.deepEqual(lacks(w), { books: 1 }, 'the mark counts that item alone');
});

/** Home is the hub of the settings while the prices come from another one: its books are the hub's own. */
const HUB_HOME_DRAFT: Draft = { ...DRAFT, input: { ...(DRAFT.input as object), priceBasis: { ...(DRAFT.input as { priceBasis: object }).priceBasis, hub: 'amarr', home: { v: 1, kind: 'hub', hub: 'jita' } } } };
withWizard('a Home that is the hub of the settings: its failed prices are asked again on Review and used when they land', HUB_HOME_DRAFT, async (w, books) => {
  await allFailed(w, books, 'rej');
  const t = [...books.types][0]!, hub = { v: 1, kind: 'hub', hub: 'jita' } as const;
  assert.ok(books.cache.cell(t)?.error !== undefined);
  assert.equal(marketCellOf({ deps: { prices: books.prices() } } as unknown as Ctx, hub, t)?.error?.code, 'esi_error', 'the Home cell says that the read failed');
  const from = books.reads.length;
  await toReview(w);
  await landAll(books, w, 'review-summary');
  assert.deepEqual(sorted(books.reads.slice(from)), sorted(books.types));
  assert.equal(total(w), '57,931,238,203.30 ISK');
});

withWizard('Home prices still being read are named as such, and the line goes when they land', HOME_DRAFT, async (w, books) => {
  await homeOut(w, books);
  assert.match(homeLines(w).join(), /^Home prices: \d+ items are not read yet; they use Jita prices\.$/);
  await drawings(w, () => homeLands(w, books));
  assert.deepEqual(homeLines(w), []);
}, HOME_WAIT_MS);

withWizard('Home orders that grow too old while Review stands are named before Create stores them', HOME_DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  assert.deepEqual(homeLines(w), []);
  const was = drawn(w);
  await books.clock.advance(910_000);
  books.cache.request([...books.types]);
  await landAll(books, w, 'review-summary', 'res', 'rej');
  assert.ok(drawn(w) === was || homeLines(w).length > 0);
  assert.match(homeLines(w).join(), /^Home prices: \d+ items use old Home orders, read 15 min ago\.$/);
});

/** Review with every price read, then 15 min go by: Create has to ask both markets again. */
async function idle(w: World, books: Books): Promise<void> {
  await landAll(books, w, 'you-pay');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  await settle(w, 'create');
  await books.clock.advance(910_000);
  books.round = 2;
  books.instant = 'hub';
}
const stored = async (w: World): Promise<string> => {
  while (w.store.getProjectIndex().length === 0) { w.books.inTime(); await new Promise((r) => setTimeout(r, 2)); }
  return `${iskFull(BigInt(w.store.getProjectIndex()[0]!.summary!.costTotal!))} ISK`;
};
for (const [name, draft] of [['station', HOME_DRAFT], ['structure', STRUCTURE_DRAFT]] as const) {
  withWizard(`Create after 15 min on Review waits for the Home orders it asks again, longer than Review would: ${name}`, draft, async (w, books, real) => {
    await idle(w, books);
    tap(byT(w.root, 'create')[0]!);
    // Many times the wait of Review's first drawing (reviewFirstMs).
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(books.out.length > 0 && books.out.every((x) => x.home), 'Home is out');
    assert.equal(w.store.getProjectIndex().length, 0, 'nothing is stored before it answers');
    books.answer(true, 'res');
    const sum = await stored(w);
    assert.equal(lacks(w), undefined);
    const w2 = await open(real, draft, books);
    try {
      await toReview(w2);
      await settle(w2, 'review-summary');
      assert.equal(sum, total(w2), 'the total of a new wizard on the same books');
    } finally { w2.dispose(); }
  });

  withWizard(`Create after 15 min on Review marks a total made with old Home orders when Home does not answer in time: ${name}`, draft, async (w, books) => {
    await idle(w, books);
    // From here on Home counts as read only when it answers again.
    books.got.home.clear(); books.wholeHome = false;
    tap(byT(w.root, 'create')[0]!);
    await stored(w);
    assert.ok(books.out.length > 0 && books.out.every((x) => x.home), 'Home is still out');
    assert.ok(missing(w)!.books! > 0);
    assert.deepEqual(lacks(w), missing(w));
  }, 100);
}

for (const [name, draft] of [['station', HOME_DRAFT], ['structure', STRUCTURE_DRAFT]] as const) {
  withWizard(`Create asks Home again when only its orders are past their age, and the hub's are not: ${name}`, draft, async (w, books, real) => {
    // The hub books come 10 min after the Home orders, so 7 min later only Home is past its age.
    await landAll(books, w, 'you-pay', 'rej', 'res');
    await toReview(w);
    await landAll(books, w, 'review-summary', 'rej', 'res');
    await books.clock.advance(600_000);
    books.cache.request([...books.types]);
    await landAll(books, w, 'review-summary');
    await settle(w, 'create');
    await books.clock.advance(400_000);
    books.round = 2;
    const hub = books.reads.length, home = books.homeReads.length;
    tap(byT(w.root, 'create')[0]!);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(books.reads.length, hub, 'the hub is not asked');
    assert.ok(books.homeReads.length > home, 'Home is asked');
    assert.equal(w.store.getProjectIndex().length, 0, 'nothing is stored before it answers');
    books.answer(true, 'res');
    const sum = await stored(w);
    assert.equal(lacks(w), undefined);
    const w2 = await open(real, draft, books);
    try {
      await toReview(w2);
      await settle(w2, 'review-summary');
      assert.equal(sum, total(w2), 'the total of a new wizard on the same books');
    } finally { w2.dispose(); }
  });
}

for (const [name, draft] of [['station', HOME_DRAFT], ['structure', STRUCTURE_DRAFT]] as const) {
  withWizard(`Create waits once for the hub and Home together, ${draft === HOME_DRAFT ? 'and marks the Home orders that did not come' : 'and uses the Home orders that came meanwhile'}: ${name}`, draft, async (w, books, real) => {
    await idle(w, books);
    books.instant = false;
    // From here on Home counts as read only when it answers again.
    books.got.home.clear(); books.wholeHome = false;
    const from = performance.now(), hub = books.reads.length, home = books.homeReads.length;
    tap(byT(w.root, 'create')[0]!);
    await new Promise((r) => setTimeout(r, LIMIT_MS / 3));
    assert.ok(books.reads.length > hub, 'the hub is asked');
    // Station books share the hub's limit, so they are asked after the hub's; a structure is one read with a limit of its own.
    assert.equal(books.homeReads.length > home, draft === STRUCTURE_DRAFT, 'Home is asked beside the hub only when it is a structure');
    if (draft === STRUCTURE_DRAFT) books.answer(true, 'res');
    const sum = await stored(w), took = performance.now() - from;
    assert.ok(took >= LIMIT_MS && took < 1.6 * LIMIT_MS, `Create took ${Math.round(took)} ms with a limit of ${LIMIT_MS} ms`);
    assert.ok(books.homeReads.length > home, 'Home is asked');
    if (draft === HOME_DRAFT) {
      assert.ok(missing(w)!.books! > 0);
      assert.deepEqual(lacks(w), missing(w));
      return;
    }
    books.instant = true;
    books.answer(false, 'res');
    const w2 = await open(real, draft, books);
    try {
      await toReview(w2);
      await settle(w2, 'review-summary');
      assert.equal(sum, total(w2), 'the Home orders that came in time are used');
    } finally { w2.dispose(); }
  }, LIMIT_MS);
}

withWizard('Create waits for the Home books that are still out after Review went on without them', HOME_DRAFT, async (w, books, real) => {
  await landAll(books, w, 'you-pay');
  await books.clock.advance(910_000);
  books.round = 2;
  await homeOut(w, books);
  const was = drawn(w);
  for (const x of books.out.splice(0, Math.floor(books.out.length / 2))) x.res();
  // Review gives up on the others, and its new plan asks Home once more for those that landed: a read that ends at once.
  const end = Date.now() + 15_000;
  while (drawn(w) === was) { assert.ok(Date.now() < end, 'Review never gives up'); await new Promise((r) => setTimeout(r, 10)); }
  await settle(w, 'create');
  assert.ok(marked(w), 'the orders of the others are past their age');
  tap(byT(w.root, 'create')[0]!);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(w.store.getProjectIndex().length, 0, 'nothing is stored while they are out');
  books.answer(true, 'res');
  const sum = await stored(w);
  assert.equal(lacks(w), undefined);
  const w2 = await open(real, HOME_DRAFT, books);
  try {
    await toReview(w2);
    await settle(w2, 'review-summary');
    assert.equal(sum, total(w2), 'the total of a new wizard on the same books');
  } finally { w2.dispose(); }
}, undefined, { lateHomeMs: 200 });

withWizard('Home books that never answer end the mark after a while; those that landed are used, the others named, and all are drawn when they land', HOME_DRAFT, async (w, books) => {
  await homeOut(w, books);
  const half = books.out.splice(0, Math.floor(books.out.length / 2)), left = books.out.length, from = books.homeReads.length;
  for (const x of half) x.res();
  const end = Date.now() + 15_000;
  while (marked(w)) { assert.ok(Date.now() < end, 'the mark never ends'); await new Promise((r) => setTimeout(r, 10)); }
  await settle(w, 'review-summary');
  assert.equal(marked(w), false);
  assert.match(homeLines(w).join(), new RegExp(`^Home prices: ${left} items are not read yet; they use Jita prices\\.$`));
  assert.notEqual(total(w), HOME_TOTAL);
  assert.equal(await drawings(w, () => new Promise((r) => setTimeout(r, 300))), 0, 'and Review rests');
  assert.deepEqual(books.homeReads.slice(from), [], 'nothing is asked again');
  books.answer(true, 'res');
  await settle(w, 'review-summary');
  await new Promise((r) => setTimeout(r, 50));
  await settle(w, 'review-summary');
  assert.equal(total(w), HOME_TOTAL);
  assert.deepEqual(homeLines(w), []);
}, HOME_WAIT_MS, { lateHomeMs: 200 });

withWizard('the other price side on Review asks the failed prices again, at the hub and at Home', HOME_DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay', 'rej');
  await toReview(w);
  await landAll(books, w, 'review-summary', 'rej');
  await books.clock.advance(70_000);
  const from = books.reads.length, homeFrom = books.homeReads.length;
  tap(byT(w.root, 'basis-pick').find((x) => x.getAttribute('aria-pressed') !== 'true')!);
  await landAll(books, w, 'review-summary');
  assert.deepEqual(sorted(books.reads.slice(from)), sorted(books.types));
  assert.deepEqual(sorted(books.homeReads.slice(homeFrom)), sorted(books.types));
  assert.deepEqual(homeLines(w), []);
});

for (const [name, draft, sum] of [['Jita', DRAFT, '57.93 B ISK'], ['Home', HOME_DRAFT, '28.97 B ISK']] as const) {
  withWizard(`books that land before the first plan is drawn are used, and a second project on them starts with its total: ${name}`, draft, async (w, books, real) => {
    // The first wizard has asked for its books: they land in one go, before anything is drawn.
    books.instant = true;
    for (const x of books.out.splice(0)) x.res();
    await settle(w, 'you-pay');
    await new Promise((r) => setTimeout(r, 200));
    await settle(w, 'you-pay');
    assert.equal(paid(w), sum);
    const w2 = await open(real, draft, books);
    try {
      await settle(w2, 'you-pay');
      await new Promise((r) => setTimeout(r, 200));
      await settle(w2, 'you-pay');
      assert.equal(paid(w2), sum);
    } finally { w2.dispose(); }
  });
}

test('random sequences on Review with books landing and failing end at the figures of a new wizard, with the mark on only while a book is out or old', async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const only = process.env.REVIEW_SEED;
  const seeds = only === undefined ? Array.from({ length: SEQUENCES }, (_, i) => i + 1) : [Number(only)];
  const seen = { down: 0, stored: 0, land: 0, fail: 0, time: 0, stale: 0, kept: 0, change: 0, again: 0, marked: 0, clear: 0, homeLand: 0, homeFail: 0, old: 0 };
  const from = Date.now();
  try {
    for (const seed of seeds) {
      const wait = seed % 2 === 0;
      const expired = seed % 4 < 2;
      const rnd = mulberry32(seed);
      const done: string[] = [];
      const where = (): string => `seed ${seed} (REVIEW_SEED=${seed}), books ${expired ? 'expired' : 'never read'}, ${wait ? 'waiting' : 'no wait'}${home ? ', Home' : ''}, actions: ${done.join(' | ')}`;
      const books = new Books();
      const home = seed % 4 === 0 || seed % 4 === 3;
      books.slowHome = home;
      const draft = home ? HOME_DRAFT : DRAFT;
      let w: World | undefined;
      const markIsRight = (when: string): void => {
        const out = books.outNow(), old = oldBooks(w!, home);
        assert.equal(marked(w!), out.length + old.length > 0, `the mark ${when} (actual) against a book still out or past its age (expected): ${out.join()} / ${old.join()}`);
        if (out.length === 0 && old.length > 0) seen.old++;
        seen[out.length + old.length > 0 ? 'marked' : 'clear']++;
        pricedStays(when);
      };
      /** A type without an estimate whose book was never read has no price, and the total is a dash; a type read once keeps a price, whatever its age. */
      const pricedStays = (when: string): void => {
        if ([...books.types].some((x) => x % 3 === 0 && books.cache.cell(x)?.depth === undefined)) return;
        assert.match(tiles(w!), /Cost after stock[^—]*\d ISK/, `the total ${when}`);
        assert.doesNotMatch(w!.root.textContent, /not priced/, `${when} every type has a price`);
        if (books.outNow().length > 0) seen.kept++;
      };
      try {
        if (expired) {
          w = await open(real, draft, books, home ? HOME_WAIT_MS : undefined, { timer: byBooks(books) });
          await landAll(books, w, 'you-pay');
          w.dispose();
          await books.clock.advance(600_000);
          books.round = 2;
        }
        w = await open(real, draft, books, home ? HOME_WAIT_MS : undefined, { timer: byBooks(books) });
        await toReview(w);
        await settle(w, 'review-summary');
        markIsRight('on the first drawing');
        for (let n = 0, tries = 0; n < ACTIONS; tries++) {
          if (tries > 200) break; // nothing is out any more and every change is refused: the sequence is over
          const kind = KINDS[Math.floor(rnd() * KINDS.length)]!;
          const said = await act(w, books, kind, rnd);
          if (said === null) { await new Promise((r) => setTimeout(r, 1)); await flush(); continue; }
          done.push(said);
          n++;
          seen[kind === 'side' || kind === 'haul' || kind === 'slots' ? 'change' : kind]++;
          if (!wait) { await flush(Math.floor(rnd() * 4)); continue; }
          await settle(w, 'review-summary');
          markIsRight(`after "${said}"`);
        }
        if (seed % 3 === 0) {
          // ESI goes down: a change asks again what is due, all of it fails, and books expire meanwhile.
          await settle(w, 'review-summary');
          await books.clock.advance((rnd() < 0.5 ? 70 : 850) * 1000);
          done.push('ESI down');
          if (await act(w, books, 'side', rnd) !== null) done.push('side');
          await settle(w, 'review-summary');
          const { drawings, most } = await esiDown(books, w);
          assert.ok(drawings <= 4 && most <= 1, `with ESI down ${drawings} drawings (at most 4) and ${most} reads of one type (at most 1)`);
          if (drawings > 0) seen.down++;
        }
        await landAll(books, w, 'review-summary');
        markIsRight('at rest');
        const left = tiles(w);
        // A book that expired since keeps its amount, so the new wizard gets no newer one: its reads fail.
        if ([...books.types].some((x) => { const cell = books.cache.cell(x); return cell?.depth !== undefined && cell.state !== 'depth'; })) seen.stale++;
        const stored = structuredClone(w.store.getDraft()) as unknown as Draft;
        const cost = total(w);
        assert.equal(await createdTotal(w), cost, 'the total Create stored (actual) against the total Review showed (expected)');
        assert.deepEqual(lacks(w), cost === null ? undefined : missing(w), 'the mark Create stored (actual) against the books that never came (expected)');
        if (cost !== null) seen.stored++;
        w.dispose();
        seen.homeLand += books.homeSeen.land;
        seen.homeFail += books.homeSeen.fail;
        w = await open(real, { ...stored, step: 6 }, books, home ? HOME_WAIT_MS : undefined, { timer: byBooks(books) });
        await landAll(books, w, 'you-pay', 'rej');
        await toReview(w);
        await landAll(books, w, 'review-summary', 'rej');
        assert.equal(left, tiles(w), 'left by the sequence (actual) against a new wizard on the stored draft (expected)');
      } catch (e) {
        const err = e as Error;
        err.message = `${where()}\n${err.message}`;
        console.error(err.message);
        throw err;
      } finally { w?.dispose(); }
    }
  } finally { real.dispose(); }
  t.diagnostic(`${seeds.length} sequences: ${JSON.stringify(seen)}, ${Math.round((Date.now() - from) / 1000)} s`);
  if (only === undefined) for (const [k, n] of Object.entries({ down: 6, stored: 20, land: 25, fail: 6, time: 45, kept: 5, change: 60, again: 25, marked: 30, clear: 60, homeLand: 100, homeFail: 20, old: 5 })) assert.ok(seen[k as keyof typeof seen] >= n, `${k} only ${seen[k as keyof typeof seen]} times`);
});

/** The types with an estimate; the others have a price only from a book. */
const estimated = (t: number): boolean => t % 3 !== 0;
/** To Review with the hub books of the types `which` picks landed, also those asked for meanwhile, and every other read out. */
async function reviewWith(w: World, books: Books, which: (t: number) => boolean): Promise<void> {
  const land = async (t: string): Promise<void> => {
    for (let quiet = 0; quiet < 2;) {
      await settle(w, t);
      const now = books.out.filter((x) => !x.home && which(x.typeId));
      books.out.splice(0, books.out.length, ...books.out.filter((x) => !now.includes(x)));
      for (const x of now) x.res();
      quiet = now.length === 0 ? quiet + 1 : 0;
    }
  };
  await land('you-pay');
  await toReview(w);
  await land('review-summary');
}

withWizard('Create with every book read stores no mark', DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  assert.ok(await createdTotal(w) !== null);
  assert.equal(missing(w), undefined);
  assert.equal(lacks(w), undefined);
  assert.equal('costLacks' in w.store.getProjectIndex()[0]!.summary, false);
});

withWizard('Create while books are out or failed stores how many the total lacks', DRAFT, async (w, books) => {
  await reviewWith(w, books, (t) => !estimated(t));
  await createdTotal(w);
  const want = missing(w);
  assert.ok((want?.books ?? 0) > 5, JSON.stringify(want));
  assert.equal(w.store.getProjectIndex()[0]!.summary.costTotal !== undefined, true);
  assert.deepEqual(lacks(w), want);
});

withWizard('Create with formulas that have no price stores how many, apart from the books', DRAFT, async (w, books, real) => {
  await landAll(books, w, 'you-pay');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  await createdTotal(w);
  const formulas = new Set(w.planned().jobs.filter((j) => j.activity === 11).map((j) => j.blueprintTypeId));
  const bare = [...formulas].filter((t) => !estimated(t));
  assert.ok(bare.length > 0 && bare.length < formulas.size, `${bare.length} of ${formulas.size} formulas without an estimate`);
  for (const [which, books2] of [[(t: number) => !bare.includes(t), undefined], [(t: number) => !estimated(t) && !bare.includes(t), 'some']] as const) {
    const again = new Books();
    const w2 = await open(real, DRAFT, again);
    try {
      await reviewWith(w2, again, which);
      await createdTotal(w2);
      const want = missing(w2);
      assert.equal(want?.formulas, bare.length);
      assert.equal((want?.books ?? 0) > 5, books2 !== undefined);
      assert.deepEqual(lacks(w2), want);
    } finally { w2.dispose(); }
  }
});

withWizard('Create with books past their age that could not be read again stores a mark: the total uses them', DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await books.clock.advance(910_000);
  await toReview(w);
  await landAll(books, w, 'review-summary', 'rej');
  assert.ok(await createdTotal(w) !== null);
  assert.deepEqual(lacks(w), missing(w));
  assert.ok(((missing(w) as { books?: number } | undefined)?.books ?? 0) > 5);
});

for (const [name, draft] of [['station', HOME_DRAFT], ['structure', STRUCTURE_DRAFT]] as const) {
  withWizard(`Create with the hub's books read and those of a Home ${name} not stores every item as missing, and none once they landed`, draft, async (w, books, real) => {
    books.instant = 'hub';
    books.answer(false, 'res');
    await toReview(w);
    await settle(w, 'review-summary');
    await createdTotal(w);
    const want = missing(w);
    assert.ok((want?.books ?? 0) > 5, JSON.stringify(want));
    assert.deepEqual(lacks(w), want);
    books.instant = true;
    await books.clock.advance(70_000);
    const w2 = await open(real, draft, books);
    try {
      await landAll(books, w2, 'you-pay');
      await toReview(w2);
      await landAll(books, w2, 'review-summary');
      assert.ok(await createdTotal(w2) !== null);
      assert.equal(missing(w2), undefined);
      assert.equal(lacks(w2), undefined);
    } finally { w2.dispose(); }
  }, HOME_WAIT_MS);
}

test('random sequences on Review end in Create while books are out: the mark is the number of prices that never came', async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const only = process.env.REVIEW_SEED;
  const seen = { none: 0, books: 0, formulas: 0, noTotal: 0, home: 0, same: 0 };
  try {
    for (const seed of only === undefined ? Array.from({ length: 24 }, (_, i) => i + 101) : [Number(only)]) {
      const rnd = mulberry32(seed), books = new Books(), done: string[] = [];
      if (seed % 4 === 1) books.life = 1_800_000;
      const draft = [DRAFT, HOME_DRAFT, STRUCTURE_DRAFT][seed % 3]!;
      let w: World | undefined;
      try {
        // Create waits until its last reads have failed (createdTotal): one still out would count as missing here with an old book too.
        w = await open(real, draft, books);
        // Most types without an estimate get their book at the hub, else there is no total to mark.
        const skip = seed % 4 === 0 ? Math.floor(rnd() * 40) : -1;
        await reviewWith(w, books, (x) => !estimated(x) && x % 40 !== skip);
        for (let n = 0, tries = 0; n < 1 + seed % 6 && tries < 100; tries++) {
          const said = await act(w, books, KINDS[Math.floor(rnd() * KINDS.length)]!, rnd);
          if (said === null) continue;
          done.push(said);
          n++;
          await settle(w, 'review-summary');
        }
        if (seed % 5 === 0) await landAll(books, w, 'review-summary');
        await settle(w, 'create');
        const aged = [...books.at.hub.values(), ...books.at.home.values()].some((at) => books.clock.now() >= books.bookEnd(at)), shown = total(w);
        const sum = await createdTotal(w);
        if (!aged) { assert.equal(sum, shown, 'the stored total is the one of Review'); seen.same++; }
        const want = sum === null ? undefined : missing(w);
        assert.deepEqual(lacks(w), want);
        if (sum === null) seen.noTotal++; else if (want === undefined) seen.none++;
        if (want?.books !== undefined) { seen.books++; if (draft !== DRAFT) seen.home++; }
        if (want?.formulas !== undefined) seen.formulas++;
      } catch (e) {
        (e as Error).message = `seed ${seed} (REVIEW_SEED=${seed}), actions: ${done.join(' | ')}\n${(e as Error).message}`;
        throw e;
      } finally { w?.dispose(); }
    }
  } finally { real.dispose(); }
  t.diagnostic(JSON.stringify(seen));
  if (only === undefined) for (const [k, n] of Object.entries({ none: 3, books: 8, home: 4, same: 5 })) assert.ok(seen[k as keyof typeof seen] >= n, `${k} only ${seen[k as keyof typeof seen]} times`);
});

// The first read of a Home market takes up to half a minute, and longer on a large plan. Neither step waits for it.
for (const [name, draft] of [['station', HOME_DRAFT], ['structure', STRUCTURE_DRAFT]] as const) {
  withWizard(`the first read of a Home market holds up neither step: hub prices and the mark, then the Home prices: ${name}`, draft, async (w, books) => {
    books.instant = 'hub';
    books.answer(false, 'res');
    await settle(w, 'you-pay');
    assert.ok(books.out.length > 0 && books.out.every((x) => x.home), 'only Home is out');
    assert.ok(marked(w), 'Build or buy says its figures are estimates');
    assert.match(texts(w, 'you-pay').join(), /57\.9/);
    assert.match(homeLines(w).join(), /^Home prices: \d+ items are not read yet; they use Jita prices\.$/);
    books.answer(true, 'res');
    await settle(w, 'you-pay');
    for (let i = 0; i < 200 && marked(w); i++) await settle(w, 'you-pay');
    assert.equal(marked(w), false);
    assert.deepEqual(homeLines(w), []);
    assert.doesNotMatch(texts(w, 'you-pay').join(), /57\.9/);
    await toReview(w);
    await settle(w, 'review-summary');
    assert.equal(total(w), HOME_TOTAL);
  });

  const slow = new FakeClock(NOW);
  withWizard(`the first load of Build or buy counts the Home prices it waits for: ${name}`, draft, async (w, books) => {
    books.instant = 'hub';
    const line = (): string => texts(w, 'price-progress').join();
    for (let i = 0; i < 2000 && !(books.out.length > 0 && books.out.every((x) => x.home)); i++) await new Promise((r) => setTimeout(r, 2));
    await slow.advance(1_000);
    const [, n, of] = /^(\d+) of (\d+) prices read$/.exec(line()) ?? [];
    assert.ok(Number(n) > 5, line());
    assert.equal(Number(of), 2 * Number(n), 'the hub is read, Home is not');
    if (draft === HOME_DRAFT) {
      for (const x of books.out.splice(0, 3)) x.res();
      await flush();
      assert.equal(line(), `${Number(n) + 3} of ${of} prices read`);
    }
    books.answer(true, 'res');
    await settle(w, 'you-pay');
    assert.equal(line(), '', 'the plan is drawn');
    assert.equal(marked(w), false);
  }, undefined, { timer: slow, reviewFirstMs: 60_000 });

  const words = new FakeClock(NOW);
  withWizard(`the count of read prices has one basis, before the first plan of Build or buy and after it: ${name}`, draft, async (w, books) => {
    const line = (): string => texts(w, 'price-progress').join();
    for (let i = 0; i < 2000 && !books.out.some((x) => x.home); i++) await new Promise((r) => setTimeout(r, 2));
    await words.advance(1_000);
    const of = Number(/^0 of (\d+) prices read$/.exec(line())?.[1]);
    assert.ok(of > 10, line());
    await settle(w, 'you-pay');
    assert.equal(line(), `Prices: 0 of ${of} read from the order book`);
    const isHome = books.out.filter((x) => x.home), landed = draft === HOME_DRAFT ? 3 : of / 2;
    for (const x of isHome.slice(0, draft === HOME_DRAFT ? 3 : isHome.length)) { books.out.splice(books.out.indexOf(x), 1); x.res(); }
    await flush();
    assert.equal(line(), `Prices: ${landed} of ${of} read from the order book`);
    if (draft === HOME_DRAFT) {
      const x = books.out.splice(books.out.findIndex((o) => o.home), 1)[0]!;
      x.rej();
      await flush();
      assert.equal(line(), `Prices: 3 of ${of} read, 1 failed`);
      assert.equal(byT(w.root, 'hub-failed').length, 0, 'no hub read failed');
    }
  }, 1_000, { timer: words });

  withWizard(`Create does not wait for Home prices that were never read: it stores the marked total of Review at once: ${name}`, draft, async (w, books) => {
    books.instant = 'hub';
    books.answer(false, 'res');
    await toReview(w);
    await settle(w, 'review-summary');
    assert.ok(marked(w));
    const shown = total(w), asked = books.homeReads.length;
    assert.match(shown!, /^57,931,/);
    const from = performance.now();
    tap(byT(w.root, 'create')[0]!);
    assert.equal(await stored(w), shown);
    assert.ok(performance.now() - from < 5_000, 'at once, not at the end of the wait of 30 s');
    assert.ok(books.out.length > 0 && books.out.every((x) => x.home), 'Home is still out');
    assert.equal(books.homeReads.length, asked, 'and nothing is asked again');
    const want = missing(w);
    assert.ok((want?.books ?? 0) > 5, JSON.stringify(want));
    assert.deepEqual(lacks(w), want);
  });

  withWizard(`books that landed after Review was drawn are not in the project Create stores, and it is marked: ${name}`, draft, async (w, books) => {
    books.instant = 'hub';
    books.answer(false, 'res');
    await toReview(w);
    await settle(w, 'review-summary');
    const shown = total(w), was = drawn(w);
    // Half of a station's books; Review is drawn again only when none is out. A structure is one read, so Review is not left the time to draw it.
    for (const x of books.out.splice(0, Math.ceil(books.out.length / 2))) x.res();
    if (draft === HOME_DRAFT) { await flush(); await settle(w, 'create'); }
    assert.equal(drawn(w), was, 'Review still shows the total without them');
    tap(byT(w.root, 'create')[0]!);
    assert.equal(await stored(w), shown);
    const want = missing(w);
    assert.ok((want?.books ?? 0) > 5, JSON.stringify(want));
    assert.deepEqual(lacks(w), want);
  });

  withWizard(`Create stores the total Review shows when Home landed and Review still waits for a hub book: ${name}`, draft, async (w, books) => {
    // One hub book stays out, so Review is not drawn again when Home lands, but a plan made now would have the Home prices.
    await settle(w, 'you-pay');
    const last = books.out.find((x) => !x.home && x.typeId % 3 !== 0)!;
    const land = async (home: boolean): Promise<void> => {
      for (let left = books.out; (left = books.out.filter((x) => x.home === home && x !== last)).length > 0; await flush()) for (const x of left) { books.out.splice(books.out.indexOf(x), 1); x.res(); }
    };
    await land(false);
    await toReview(w);
    await settle(w, 'review-summary');
    await land(true);
    await settle(w, 'create');
    const shown = total(w), was = drawn(w);
    assert.match(shown!, / ISK$/);
    assert.ok(marked(w));
    assert.equal(books.out.length, 1);
    tap(byT(w.root, 'create')[0]!);
    assert.equal(await stored(w), shown);
    assert.equal(drawn(w), was);
  }, HOME_WAIT_MS);

  withWizard(`Create says how many old order books it waits for, and the line goes when it is refused: ${name}`, draft, async (w, books) => {
    const line = (): string => texts(w, 'create-reason').join();
    await idle(w, books);
    assert.equal(line(), '');
    tap(byT(w.root, 'create')[0]!);
    for (let i = 0; i < 1000 && !(books.out.length > 0 && books.out.every((x) => x.home)); i++) await new Promise((r) => setTimeout(r, 2));
    const left = (): number => Number(/^Waiting for ([\d,]+) order books? to be read again\. The project gets the new total\.$/.exec(line())?.[1]?.replace(/,/g, '') ?? NaN);
    const all = left();
    assert.ok(all > 5, line());
    assert.ok(off(byT(w.root, 'create')[0]!));
    for (let e: El | null = byT(w.root, 'create-reason')[0]!; e !== null; e = e.parent as El | null) assert.ok(e.getAttribute('aria-live') === null && e.getAttribute('role') !== 'status' && e.getAttribute('role') !== 'alert', 'no screen reader hears each book');
    if (draft === HOME_DRAFT) {
      for (const x of books.out.splice(0, 3)) x.res();
      await flush();
      assert.equal(left(), all - 3);
    }
    books.answer(true, 'res');
    const said = new Set<string>();
    for (let i = 0; i < 20_000 && byT(w.root, 'msg-error').length === 0; i++) { said.add(line()); await new Promise((r) => setImmediate(r)); }
    assert.match(texts(w, 'msg-error').join(), /The store is full/);
    assert.ok(!said.has(''), 'the line stands until Create ends');
    assert.ok(said.has('Creating the project with the new total.'), [...said].join(' | '));
    assert.equal(line(), '');
    assert.equal(off(byT(w.root, 'create')[0]!), false, 'Create can be pressed again');
  }, undefined, { create: async () => { throw new Error('The store is full'); } });
}

withWizard('Create waits for a change on Review: the price side changed and Create clicked at once store the new total', DRAFT, async (w, books) => {
  await landAll(books, w, 'you-pay');
  await toReview(w);
  await landAll(books, w, 'review-summary');
  await settle(w, 'create');
  const was = total(w), create = (): El => byT(w.root, 'create')[0]!;
  tap(byT(w.root, 'basis-pick').find((x) => x.getAttribute('aria-pressed') !== 'true')!);
  assert.equal(off(create()), true, 'Create is off while the change is planned');
  assert.equal(create().textContent, 'Planning…', 'and says why');
  tap(create());
  await landAll(books, w, 'review-summary');
  await settle(w, 'create');
  assert.equal(w.store.getProjectIndex().length, 0, 'the click stored nothing');
  assert.equal(create().textContent, 'Create project');
  assert.equal(off(create()), false);
  const now = total(w);
  assert.notEqual(now, was);
  assert.equal(await createdTotal(w), now);
});

withWizard('the Assumptions drawer closes while a change in it is being planned, on Build or buy and on Review', HOME_DRAFT, async (w, books) => {
  books.instant = true;
  books.answer(false, 'res'); books.answer(true, 'res');
  // Home off and on again on Build or buy, and off on Review.
  for (const [i, at] of ['you-pay', 'you-pay', 'review-summary'].entries()) {
    await settle(w, at);
    tap(byT(w.root, 'assume-open')[0]!);
    const use = byT(w.root, 'home-use')[0]! as unknown as { checked: boolean; fire(e: string): void };
    use.checked = !use.checked;
    use.fire('change');
    const close = byT(w.root, 'drawer-close')[0]!;
    assert.equal(off(close), false, `${at}: Close is not locked with the rows`);
    assert.ok(byT(w.root, 'assume-drawer')[0]!.all().some((x) => off(x)), `${at}: a change is being planned`);
    tap(close);
    assert.equal(byT(w.root, 'assume-drawer').length, 0, `${at}: closed at once`);
    await settle(w, at);
    assert.equal(byT(w.root, 'assume-drawer').length, 0, `${at}: and it stays closed`);
    if (i === 1) tap(byT(w.root, 'next')[0]!);
  }
});

// Home prices that land late draw Build or buy again. A quantity the player typed before stays in its field, in the draft and on the change line, and
// Undo and Reset then give back the start at the Home prices. `planning`: Home lands while the plan of the typed quantity is still being made.
for (const [name, draft] of [['station', HOME_DRAFT], ['structure', STRUCTURE_DRAFT]] as const) for (const planning of [false, true]) for (const back of ['change-undo', 'change-reset']) {
  withWizard(`late Home prices keep a typed quantity, and ${back === 'change-undo' ? 'Undo' : 'Reset'} gives the start back: ${name}${planning ? ', landing while it is planned' : ''}`, draft, async (w, books) => {
    books.instant = 'hub';
    books.answer(false, 'res');
    await settle(w, 'you-pay');
    const pay = (): string => byT(w.root, 'you-pay')[0]!.all().find((e) => e.hasClass('in-big'))!.textContent;
    const input = (): unknown => structuredClone((w.store.getDraft() as unknown as Draft).input);
    const open = async (): Promise<void> => { for (let x; (x = byT(w.root, 'group-expand').find((e) => e.getAttribute('aria-expanded') !== 'true')) !== undefined;) { tap(x); await flush(); } };
    /** The first quantity field; its label names the item. */
    const field = (): El => byT(w.root, 'split-qty')[0]!;
    await open();
    const start = input(), hubPay = pay();
    assert.ok(marked(w), 'Home is out');
    assert.equal(field().value, '');
    field().value = '7';
    field().fire('input', {});
    if (planning) assert.ok(w.busy(), 'the quantity is being planned'); else await settle(w, 'you-pay');
    books.answer(true, 'res');
    await settle(w, 'you-pay');
    for (let i = 0; i < 200 && marked(w); i++) await settle(w, 'you-pay');
    assert.equal(marked(w), false, 'the Home prices are in');
    assert.equal(field().value, '7', 'the field');
    assert.match(JSON.stringify(input()), /"buyQuantity":7\b/, 'the draft');
    assert.match(texts(w, 'change-line').join(), /: buy 0 → 7/, 'the line');
    assert.equal(byT(w.root, 'change-undo').length, 1);
    tap(byT(w.root, back)[0]!);
    await settle(w, 'you-pay');
    assert.deepEqual(input(), start);
    assert.equal(field().value, '');
    assert.equal(byT(w.root, 'change-undo').length, 0, 'nothing is left to undo');
    assert.notEqual(pay(), hubPay, 'at the Home prices');
    await toReview(w);
    await settle(w, 'review-summary');
    assert.equal(total(w), HOME_TOTAL, 'the total of a plan without the quantity');
  });
}

/**
 * What the total of a re-price or a re-plan misses, counted from the engine's answer `plan` that priced it and from when the fake ESI answered:
 * a re-priced plan uses a book only while it is fresh at `now`, the time of the last Track run, and the mark counts one that was old at `end`, when the reads ended. `out` holds the reads of the Home station that were still out.
 */
function missingAt(books: Books, plan: EnginePlan, home: string | undefined, now: number, out: ReadonlySet<number>, end: number): { total: boolean; homeOut: boolean; lacks: { books?: number; formulas?: number } | undefined } {
  const fresh = (at: number | undefined): boolean => at !== undefined && now < books.bookEnd(at);
  const homeAt = (t: number): number | undefined => books.at.home.get(home === 'structure' ? 0 : t);
  const hub = (t: number): boolean => fresh(books.at.hub.get(t)), atHome = (t: number): boolean => fresh(homeAt(t));
  const read = (at: number | undefined): boolean => fresh(at) && end < books.bookEnd(at!);
  const priced = (t: number): boolean => estimated(t) || hub(t) || (home !== undefined && atHome(t));
  const bought = new Set(plan.buyList.filter((b) => Number(b.quantity) > 0).map((b) => b.typeId));
  const item = new Set(plan.buyList.map((b) => b.typeId));
  const formulas = [...new Set(plan.jobs.filter((j) => j.activity === 11).map((j) => j.blueprintTypeId))];
  // A formula whose Home book did not come is left out of the total by name.
  const noHome = formulas.filter((t) => home !== undefined && !item.has(t) && (homeAt(t) === undefined || (home === 'station' && out.has(t))));
  const unpriced = formulas.filter((t) => !priced(t) || noHome.includes(t));
  const n = [...new Set([...bought, ...formulas.filter((t) => !unpriced.includes(t))])].filter((t) => !read(books.at.hub.get(t)) || (home !== undefined && !read(homeAt(t)))).length;
  return { total: [...bought].every(priced), homeOut: noHome.length > 0, lacks: n + unpriced.length === 0 ? undefined : { ...(n > 0 ? { books: n } : {}), ...(unpriced.length > 0 ? { formulas: unpriced.length } : {}) } };
}

test('random orders of Create with books out, Track runs, re-prices, books landing, re-plans and their Undo: the stored mark is always what the stored total misses', async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const only = process.env.MARK_SEED;
  const seen = { create: 0, track: 0, reprice: 0, refused: 0, replan: 0, undo: 0, land: 0, books: 0, formulas: 0, cleared: 0, restored: 0, noTotal: 0, home: 0, same: 0 };
  try {
    for (const seed of only === undefined ? Array.from({ length: 30 }, (_, i) => i + 1) : [Number(only)]) {
      const rnd = mulberry32(seed + 5000), books = new Books(), done: string[] = [];
      if (seed % 4 === 1) books.life = 1_800_000;
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
      const draft = [DRAFT, HOME_DRAFT, STRUCTURE_DRAFT][seed % 3]!;
      let w: World | undefined;
      try {
        w = await open(real, draft, books, draft === DRAFT ? undefined : HOME_WAIT_MS);
        await reviewWith(w, books, (x) => !estimated(x) || x % 7 === seed % 7);
        const sum = await createdTotal(w);
        const { store } = w, id = store.getProjectIndex()[0]!.id;
        const entry = () => store.getProjectIndex()[0]!;
        /** What the stored total has to miss; `total` false: there is none. */
        let want: { total: boolean; lacks: unknown } = { total: sum !== null, lacks: sum === null ? undefined : missing(w) };
        // In every other sequence the formulas without an estimate stay out, so a total leaves them out by count.
        const held = new Set(seed % 2 === 0 ? w.planned().jobs.filter((j) => j.activity === 11 && !estimated(j.blueprintTypeId)).map((j) => j.blueprintTypeId) : []);
        w.dispose();
        const check = (): void => {
          const { summary } = entry();
          assert.deepEqual({ total: summary.costTotal !== undefined, lacks: summary.costLacks }, want, `seed ${seed} (MARK_SEED=${seed}), actions: ${done.join(' | ')}: the stored mark (actual) against what the stored total misses (expected)`);
          assert.equal('costLacks' in summary, want.lacks !== undefined);
          if (!want.total) seen.noTotal++;
        };
        check();
        seen.create++;

        // The session of Track over the same store, books and engine; the read of the prices is ended by the test.
        let priced: EnginePlan | undefined, reading = false, readEnd = 0;
        const note = (ids: readonly number[]): void => { for (const x of ids) books.types.add(x); };
        const c = books.cache;
        const inner = cachePrices({
          cache: { request: (ids) => { note(ids); return c.request(ids); }, cell: (x) => c.cell(x), requestMarket: (m, ids) => { note(ids); return c.requestMarket(m, ids); }, marketCell: (m, x) => c.marketCell(m, x) },
          structures: books.structures, hub: () => 'jita', timer: books.clock, timeoutMs: 1000, now: () => books.clock.now(), ownedBlueprints: async () => new Set<number>(),
        });
        const prices: RepricePrices = async (...a) => { reading = true; try { return await inner(...a); } finally { reading = false; readEnd = books.clock.now(); } };
        const assets = new FakeAssets();
        assets.asOf = NOW;
        const session = createTrackSession({
          store, prices, clock: books.clock, timer: fakeTimer(), assets: createAssetsSource({ call: (p) => assets.call(p) }), api: { notifications: { show: async () => ({ id: '1' }) } } as never,
          live: async () => ({ skills: { ...SKILLS, reactions: 5, science: 5, research: 5, metallurgy: 5 } }),
          client: {
            plan: async (p: unknown) => { const a = await real.plan(p as never); if ((p as { snapshots?: { prices?: object } }).snapshots?.prices !== undefined) priced = a as never; return a; },
            track: (p: unknown) => real.track(p as never), recipe: (p: unknown) => real.recipe(p as never), search: (p: unknown) => real.search(p as never),
          } as never,
        });
        const run = async (): Promise<void> => { const r = await session.runner.runOnce(); const p = r.projects.find((x) => x.id === id)!; assert.ok(p.ok, JSON.stringify(p).slice(0, 300)); assert.equal((p as { writeError?: string }).writeError, undefined); };
        /** The Home reads whose last answer was a failure. */
        const homeFailed = new Set<number>();
        /** Lands or fails some of the reads that are out; the types without an estimate land mostly, or no total is ever made. */
        const some = (how: 'res' | 'rej', share: number): void => {
          for (const x of books.out.splice(0)) {
            const chance = held.has(x.typeId) ? 0 : how === 'res' && share > 0 && x.typeId !== 0 && !estimated(x.typeId) ? 0.98 : share;
            if (rnd() >= chance) { books.out.push(x); continue; }
            x[how]();
            if (x.home) homeFailed[how === 'rej' ? 'add' : 'delete'](x.typeId);
          }
        };
        /** Runs `op`; while it reads prices some books land and the others stay out until its wait is over. */
        const withReads = async <T>(op: Promise<T>, share: number): Promise<T> => {
          let over = false;
          const end = op.finally(() => { over = true; });
          end.catch(() => undefined);
          for (let landed = false; !over;) {
            books.inTime();
            await flush();
            if (reading) { if (!landed) { landed = true; some('res', share); await flush(); if (rnd() < 0.2) some('rej', 0.3); } else await books.clock.advance(1000); } else await new Promise((r) => setTimeout(r, 1));
          }
          return end;
        };
        const homeOut = (): Set<number> => new Set(books.out.filter((x) => x.home).map((x) => x.typeId));
        const now = (): number => session.runner.context(id)!.live.now;
        const home = (): string | undefined => (store.getRev(id, entry().headRev)!.input as { priceBasis?: { home?: { kind: string } } }).priceBasis?.home?.kind;
        const counted = (l: unknown, had: unknown): void => {
          const x = l as { books?: number; formulas?: number } | undefined;
          if (x?.books !== undefined) { seen.books++; if (home() !== undefined) seen.home++; }
          if (x?.formulas !== undefined) seen.formulas++;
          if (x === undefined && had !== undefined && want.total) seen.cleared++;
        };
        let undo: { change: UndoChange; want: typeof want } | undefined;
        await run();
        done.push('Track');
        check();
        for (let n = 0; n < 8; n++) {
          const kind = pick(['track', 'track', 'reprice', 'reprice', 'land', 'replan', 'replan', 'undo'] as const);
          if (kind === 'undo' && undo === undefined) { n--; if (rnd() < 0.5) n++; continue; }
          const share = pick([0, 0.3, 0.9, 1, 1]);
          priced = undefined;
          if (kind === 'track') {
            const sec = pick([300, 300, 600, 910]);
            books.round++;
            await books.clock.advance(sec * 1000);
            assets.asOf = books.clock.now();
            done.push(`${sec} s and Track`);
            await run();
            seen.track++;
          } else if (kind === 'land') {
            done.push(`land ${share} of ${books.out.length}`);
            some('res', share);
            await flush();
            seen.land++;
          } else if (kind === 'reprice') {
            const at = now(), was = JSON.stringify([entry(), store.getRev(id, entry().headRev)]), rev = entry().headRev;
            const base = store.getRev(id, rev)!.input.priceBasis as Record<string, unknown>, { home: h0, ...bare } = base;
            const market = pick([h0, undefined, HOME, STRUCTURE] as const);
            const basis = { ...bare, side: pick(['sell', 'buy']), ...(market === undefined ? {} : { home: market }) };
            done.push(`re-price ${basis.side} ${(market as { kind?: string } | undefined)?.kind ?? 'no Home'}, ${share} land`);
            const r = await withReads(session.reprice(id, basis as never), share);
            if (!r.ok && r.message.startsWith('Nothing changed: ')) {
              // The same prices, total and missing counts as stored: no revision, and the message counts the books the stored total misses.
              const m = missingAt(books, priced!, home(), at, homeOut(), readEnd);
              assert.deepEqual({ total: m.total, lacks: m.total ? m.lacks : undefined }, want);
              assert.deepEqual(basis, base);
              assert.equal(JSON.stringify([entry(), store.getRev(id, entry().headRev)]), was);
              assert.equal(store.getRev(id, rev + 1), null);
              const out = (want.lacks as { books?: number } | undefined)?.books;
              if (want.total) assert.match(r.message, out === undefined ? /^Nothing changed: the total is the same\./ : new RegExp(`^Nothing changed: the order books? of ${out} items? could still not be read\\.`));
              seen.same++;
            } else if (!r.ok) {
              assert.match(r.message, /^The Home market prices could not be read in time/);
              assert.notEqual(market, undefined);
              assert.equal(JSON.stringify([entry(), store.getRev(id, entry().headRev)]), was);
              assert.equal(store.getRev(id, rev + 1), null);
              seen.refused++;
            } else {
              const had = want.lacks, m = missingAt(books, priced!, home(), at, homeOut(), readEnd);
              want = { total: m.total, lacks: m.total ? m.lacks : undefined };
              counted(want.lacks, had);
              undo = undefined;
              seen.reprice++;
              await run();
            }
          } else if (kind === 'replan') {
            const at = now(), before = structuredClone(entry().summary), days = pick([10, 20, 30]);
            done.push(`re-plan ${days} days, ${share} land`);
            const p = await withReads(session.replan(id).plan({ assume: { longestJobS: days * 86_400, fromSlots: true } }), share);
            assert.ok(p.ok, JSON.stringify(p).slice(0, 300));
            const s = await session.replan(id).save(p.draft);
            assert.ok(s.ok, JSON.stringify(s).slice(0, 300));
            undo = { change: { n: p.draft.rev.baseRev!, summary: before, newKeys: p.draft.newKeys, records: p.draft.records }, want };
            // Without the plan's own Home books nothing is priced, and the re-plan stores no total.
            if (priced === undefined) { assert.notEqual(home(), undefined); assert.ok(homeOut().size + homeFailed.size > 0 || (home() === 'structure' ? [0] : [...books.types]).some((x) => !books.at.home.has(x)), 'a re-plan was not priced though every Home book came'); }
            const had = want.lacks, m = priced === undefined ? undefined : missingAt(books, priced, home(), at, homeOut(), readEnd);
            // A re-plan has no place that names a formula whose Home book did not come: it stores no total then.
            const total = m !== undefined && m.total && !m.homeOut;
            want = { total, lacks: total ? m!.lacks : undefined };
            counted(want.lacks, had);
            seen.replan++;
          } else {
            done.push('Undo');
            const u = await session.replan(id).undo(undo!.change, 0);
            assert.ok(u.ok, JSON.stringify(u).slice(0, 300));
            want = undo!.want;
            if (want.lacks !== undefined) seen.restored++;
            undo = undefined;
            seen.undo++;
          }
          check();
        }
        await run();
        check();
      } catch (e) {
        (e as Error).message = `seed ${seed} (MARK_SEED=${seed}), actions: ${done.join(' | ')}\n${(e as Error).message}`;
        throw e;
      } finally { w?.dispose(); }
    }
  } finally { real.dispose(); }
  t.diagnostic(JSON.stringify(seen));
  if (only === undefined) for (const [k, n] of Object.entries({ track: 30, reprice: 20, refused: 8, replan: 30, undo: 4, land: 20, books: 20, formulas: 4, cleared: 1, restored: 2, home: 6, same: 1 })) assert.ok(seen[k as keyof typeof seen] >= n, `${k} only ${seen[k as keyof typeof seen]} times`);
});

/**
 * End to end on the Prices page: Create with every hub book out stores the mark; the books land; the Re-price button of the page (the session's own re-price behind it)
 * drops the mark, and the stored total is the one a new wizard makes on the same books. With some books still out, the mark stays with the new count.
 */
for (const landing of ['every book lands', 'some books stay out'] as const) {
  withWizard(`Prices page, Re-price after Create with books out: ${landing}`, DRAFT, async (w, books, real) => {
    await reviewWith(w, books, (x) => !estimated(x));
    await createdTotal(w);
    const { store } = w, id = store.getProjectIndex()[0]!.id, entry = () => store.getProjectIndex()[0]!;
    const before = lacks(w) as { books?: number } | undefined;
    assert.ok((before?.books ?? 0) > 1, JSON.stringify(before));
    const stored = entry().summary.costTotal!;
    w.dispose();
    let priced: EnginePlan | undefined, reading = false, readEnd = 0;
    const note = (ids: readonly number[]): void => { for (const x of ids) books.types.add(x); };
    const c = books.cache;
    const cache = { request: (ids: readonly number[]) => { note(ids); return c.request(ids); }, cell: (x: number) => c.cell(x), on: (fn: () => void) => c.on(fn), requestMarket: (m: Market, ids: readonly number[]) => { note(ids); return c.requestMarket(m, ids); }, marketCell: (m: Market, x: number) => c.marketCell(m, x) };
    const inner = cachePrices({ cache: cache as never, structures: books.structures, hub: () => 'jita', timer: books.clock, timeoutMs: 1000, now: () => books.clock.now(), ownedBlueprints: async () => new Set<number>() });
    const prices: RepricePrices = async (...a) => { reading = true; try { return await inner(...a); } finally { reading = false; readEnd = books.clock.now(); } };
    const assets = new FakeAssets();
    assets.asOf = NOW;
    const session = createTrackSession({
      store, prices, clock: books.clock, timer: fakeTimer(), assets: createAssetsSource({ call: (p) => assets.call(p) }), api: { notifications: { show: async () => ({ id: '1' }) } } as never,
      live: async () => ({ skills: { ...SKILLS, reactions: 5, science: 5, research: 5, metallurgy: 5 } }),
      client: {
        plan: async (p: unknown) => { const a = await real.plan(p as never); if ((p as { snapshots?: { prices?: object } }).snapshots?.prices !== undefined) priced = a as never; return a; },
        track: (p: unknown) => real.track(p as never), recipe: (p: unknown) => real.recipe(p as never), search: (p: unknown) => real.search(p as never),
      } as never,
    });
    await session.runner.runOnce();
    const root = doc.createElement('div');
    const input = store.getRev(id, entry().headRev)!.input as { priceBasis?: unknown };
    const page = mountPrices(root as unknown as HTMLElement, {
      engine: { search: (p: unknown) => real.search(p as never), recipe: (p: unknown) => real.recipe(p as never) } as never, cache: cache as never, nowMs: () => books.clock.now(), timer: books.clock,
      project: {
        basis: storedBasis(basisOf(input as never)), stored: input.priceBasis,
        total: () => { const t = entry().summary.costTotal; return t === undefined ? null : BigInt(t); },
        summary: () => entry().summary,
        reprice: async (basis: StoredBasis | undefined) => { const r = await session.reprice(id, basis); return r.ok ? { ok: true } : { ok: false, message: r.message }; },
      },
    } as never);
    assert.equal(byT(root, 'estimate-chip').length, 1, 'the page shows the mark');
    assert.match(byT(root, 'estimate-note')[0]!.textContent, new RegExp(`^Stored total .+ is an estimate: the order books of ${before!.books} items were not read\\.`));
    // The failed reads of Create are held for a minute; past it the page's re-price asks for them again.
    await books.clock.advance(300_000);
    assets.asOf = books.clock.now();
    if (landing === 'every book lands') books.instant = true;
    const at = books.clock.now();
    tap(byT(root, 'reprice-now')[0]!);
    for (let over = false, landed = false; !over;) {
      books.inTime();
      await flush();
      over = entry().headRev > 1;
      if (over) break;
      if (reading && landing === 'some books stay out') { if (!landed) { landed = true; for (const x of books.out.splice(0)) { if (!x.home && (x.typeId % 2 === 0 || !estimated(x.typeId))) x.res(); else books.out.push(x); } } else await books.clock.advance(1000); }
      else if (!reading) await new Promise((r) => setTimeout(r, 1));
    }
    await flush();
    assert.ok(entry().headRev > 1, 'the re-price wrote a revision');
    const now = entry().summary;
    if (landing === 'every book lands') {
      assert.equal('costLacks' in now, false, 'the mark is gone');
      assert.equal(byT(root, 'estimate-chip').length, 0);
      // A new wizard on the same books makes the same total.
      books.instant = true;
      const w2 = await open(real, DRAFT, books);
      try { await reviewWith(w2, books, () => true); assert.equal(iskFull(BigInt(now.costTotal!)), (await createdTotal(w2))!.replace(/ ISK$/, '')); } finally { w2.dispose(); }
      assert.notEqual(now.costTotal, stored, 'the total moved off the estimate');
    } else {
      const m = missingAt(books, priced!, undefined, at, new Set(), readEnd);
      assert.ok(m.total, 'a total was made');
      assert.deepEqual(now.costLacks, m.lacks);
      assert.ok((now.costLacks?.books ?? 0) > 0 && now.costLacks!.books! < before!.books!, JSON.stringify([before, now.costLacks]));
      assert.equal(byT(root, 'estimate-chip').length, 1, 'the page keeps the mark');
      assert.match(byT(root, 'estimate-note')[0]!.textContent, new RegExp(`the order books of ${now.costLacks!.books} items were not read`));
    }
    page.dispose?.();
  });
}

/**
 * The parts of 0.7.10 together: a quantity typed on Build or buy, copies of that blueprint at two ME / TE levels, and a Home market that lands after it.
 * Review, the project Create stores, a re-plan of it and a second one name one amount and one shopping list, and none carries the mark.
 */
for (const [where, home] of [['station', HOME], ['structure', STRUCTURE]] as const) for (const [copies, runs] of [['enough runs', 5], ['too few runs', 2]] as const) {
  const assets = new FakeAssets();
  assets.asOf = NOW;
  assets.blueprints = [{ me: 2, te: 4 }, { me: 8, te: 16 }].map((l, i) => blueprintRow(BP, TICKED, { kind: 'copy', runs, itemKey: `copy${i}`, ...l }));
  assets.places = [{ kind: 'station', id: TICKED, name: 'Jita 4-4' }] as never;
  const draft: Draft = {
    ...DRAFT, name: 'Cerberus', picks: { placeIds: [TICKED], characterIds: [90000001], groupProfiles: {} },
    input: { ...(DRAFT.input as object), targets: [{ typeId: CERBERUS, quantity: NEED, goal: 'build' }], stockPlaces: [TICKED], priceBasis: { ...(DRAFT.input as { priceBasis: object }).priceBasis, home } },
  };
  withWizard(`a typed quantity, copies of two levels and late Home prices give one amount from Review to the re-plan: ${where}, ${copies}`, draft, async (w, books, real) => {
    books.instant = 'hub';
    books.answer(false, 'res');
    await settle(w, 'you-pay');
    for (let x; (x = byT(w.root, 'group-expand').find((e) => e.getAttribute('aria-expanded') !== 'true')) !== undefined;) { tap(x); await flush(); }
    const row = byT(w.root, 'decision-item').find((e) => /^Caracal(?! Navy)/.test(e.textContent.trim()));
    assert.ok(row !== undefined, byT(w.root, 'decision-item').map((e) => e.textContent.slice(0, 40)).join(' | '));
    const under = row.parentNode!.kids, field = byT(under.slice(under.indexOf(row) + 1).find((e) => byT(e, 'split-qty').length === 1)!, 'split-qty')[0]!;
    assert.equal(field.getAttribute('aria-label'), `Quantity to buy, 0 to ${NEED}`);
    field.value = '4';
    field.fire('input', {});
    assert.ok(books.out.some((x) => x.home), 'Home is out');
    await settle(w, 'you-pay');
    const early = paid(w);
    books.instant = true;
    books.answer(true, 'res');
    for (let i = 0; i < 200 && marked(w); i++) await settle(w, 'you-pay');
    assert.equal(marked(w), false, 'Home landed');
    assert.notEqual(paid(w), early, 'and moved the amount');
    await toReview(w);
    await settle(w, 'review-summary');
    const review = total(w), bought = (p: EnginePlan): string => JSON.stringify(p.buyList.map((b) => [b.typeId, Number(b.quantity)]).sort((a, b) => a[0]! - b[0]!));
    assert.ok(review !== null);
    assert.equal(await createdTotal(w), review, 'Create');
    assert.equal(lacks(w), undefined);
    const list = bought(w.planned());
    const levels = (w.planned().jobs as { activity: number; blueprintTypeId: number; runs: number; me: number; te: number }[]).filter((j) => j.activity === 1 && j.blueprintTypeId === BP).map((j) => [j.runs, j.me, j.te]);
    assert.deepEqual(levels, runs === 5 ? [[5, 2, 4], [1, 8, 16]] : [[2, 2, 4], [2, 8, 16], [2, 0, 0]], 'the rest is built from both copies, and past them at 0 / 0');
    assert.ok(list.includes(`[${CARACAL},4]`), 'the typed quantity is bought');
    const { store } = w, entry = () => store.getProjectIndex()[0]!, id = entry().id;
    w.dispose();

    const c = books.cache;
    let priced: EnginePlan | undefined;
    const session = createTrackSession({
      store, clock: books.clock, timer: fakeTimer(), assets: createAssetsSource({ call: (p) => assets.call(p) }), api: { notifications: { show: async () => ({ id: '1' }) } } as never,
      prices: cachePrices({
        cache: { request: (ids) => { for (const x of ids) books.types.add(x); return c.request(ids); }, cell: (x) => c.cell(x), requestMarket: (m, ids) => c.requestMarket(m, ids), marketCell: (m, x) => c.marketCell(m, x) },
        structures: books.structures, hub: () => 'jita', timer: books.clock, timeoutMs: 1000, now: () => books.clock.now(), ownedBlueprints: async () => new Set<number>(),
      }),
      live: async () => ({ skills: { ...SKILLS, reactions: 5, science: 5, research: 5, metallurgy: 5 } }),
      client: {
        plan: async (p: unknown) => { const a = await real.plan(p as never); if ((p as { snapshots?: { prices?: object } }).snapshots?.prices !== undefined) priced = a as never; return a; },
        track: (p: unknown) => real.track(p as never), recipe: (p: unknown) => real.recipe(p as never), search: (p: unknown) => real.search(p as never),
      } as never,
    });
    await session.runner.runOnce();
    for (const n of ['the re-plan', 'the second re-plan']) {
      priced = undefined;
      const p = await session.replan(id).plan({});
      assert.ok(p.ok, JSON.stringify(p).slice(0, 300));
      const s = await session.replan(id).save(p.draft);
      assert.ok(s.ok, JSON.stringify(s).slice(0, 300));
      assert.equal(bought(priced!), list, `${n}: the shopping list`);
      assert.equal(`${iskFull(BigInt(entry().summary.costTotal!))} ISK`, review, n);
      assert.equal(entry().summary.costLacks, undefined, n);
      await session.runner.runOnce();
    }
  }, HOME_WAIT_MS, { assets: createAssetsSource({ call: (p) => assets.call(p) }) });
}
