// Random click sequences on Build or buy (job cap, price basis, Build/Buy, hauling, slots, Undo, Reset) never leave a
// You pay, "Done in" or job count that differs from a new wizard opened on the stored draft. Real engine, fake DOM. Half of the
// sequences do not wait between clicks, so changes are in flight when the next click lands. A failure prints the seed;
// UNDO_SEED=<n> runs that sequence alone.
// Undo and Reset must also go back (checked where the state before them is known, on a settled page): after Undo, the stored settings
// and the figures are those from before the change it takes back (the newest click that moved them, not yet undone); after Reset, those
// of the opened draft. That draft is on the user's defaults, where Reset puts every row; off them, Reset would go to the defaults.
// Prices move while the clicks are made: the order books are read through the real price cache and land, in part, between the clicks and at
// other prices than the hub estimate. An Undo pressed while a change is in flight (no waiting) is then compared with the settings before that
// change, and the plan and the total on screen with those of a new wizard on the stored draft, seeing the same books.
// The second set (reviewRandom) leaves the page (Next, Review, Back) between the clicks: REVIEW_SEED=<n> runs that sequence alone, REVIEW_RUNS=<n> the first n.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { doc } from '../fakedom.js';
import type { El } from '../fakedom.js';
import { FakeAssets } from './assets.js';
import { FakeStorage } from './storage.js';
import { FakeClock } from './esi.js';
import { FakeData, hubTable, order } from './data.js';
import { engineHelper } from './oracle.js';
import { Store } from '../../src/store/store.js';
import { createAssetsSource } from '../../src/assets/client.js';
import { mountWizard } from '../../src/ui/wizard.js';
import type { WizardDeps } from '../../src/ui/wizard.js';
import { wizardCreate } from '../../src/project/create.js';
import { PriceCache } from '../../src/prices/cache.js';
import type { PriceCell } from '../../src/prices/cache.js';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';

// The same generator as plugins/assets/test/helpers/rng.ts, copied: this plugin's build does not reach into another plugin.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const SEQUENCES = 200;
const CLICKS = 6;
const NOW = Date.parse('2026-12-22T12:00:00Z');
const DAY = 86_400;
const SYSTEM = 30000021;
const AZBEL = { id: '01900000-1111-7111-8111-111111111111', label: 'Azbel Yard', kind: 'structure', structureTypeId: 35826, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {} };
const TATARA = { id: '01900000-3333-7333-8333-333333333333', label: 'Tatara Reactor', kind: 'structure', structureTypeId: 35836, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {} };

interface Item { name: string; typeId: number; quantity: number; pilots: number }
const ISHTAR: Item = { name: 'Ishtar', typeId: 12005, quantity: 1, pilots: 1 };
const RIFTERS: Item = { name: 'Rifter x40', typeId: 587, quantity: 40, pilots: 1 };
const DCU: Item = { name: 'Damage Control II', typeId: 2048, quantity: 1, pilots: 2 };
const itemOf = (seed: number): Item => (seed <= 120 ? ISHTAR : seed <= 180 ? RIFTERS : DCU);

/** The hub estimate of a type, and the price its order book lands at in round `round`: another one, so a landing book moves the plan. */
const priceOf = (typeId: number, round = 0): number => (100 + (typeId * 7919) % 90_000) * (1 + round * 0.07);

/** What `open` needs of the prices: the page's source, the clock, and whether the user's defaults hold a Home. */
interface Seller { readonly clock: { now(): number }; readonly home: boolean; prices(): WizardDeps['prices'] }

/** The prices of one sequence: the real price cache over a fake ESI whose order books stay out until the test lands them. Shared by the sequence's wizards. */
class Market implements Seller {
  readonly home = false;
  readonly clock = new FakeClock(NOW);
  readonly types = new Set<number>();
  readonly out: Array<{ typeId: number; res: () => void }> = [];
  /** Books that landed so far; each landing book is priced by the round it lands in. */
  round = 0;
  landed = 0;
  readonly cache: PriceCache;
  constructor() {
    const get = (_lane: number, p: EsiGetParams): Promise<EsiResult> => new Promise((resolve) => {
      const typeId = Number(p.query?.type_id);
      this.out.push({ typeId, res: () => {
        const price = priceOf(typeId, this.round);
        resolve({ status: 200, pages: 1, expiresAt: this.clock.now() + 3_600_000, body: [order({ type_id: typeId, order_id: typeId, volume_remain: 1_000_000_000, price }),
          order({ type_id: typeId, order_id: typeId + 1e9, volume_remain: 1_000_000_000, price: price * 0.8, is_buy_order: true })] } as unknown as EsiResult);
      } });
    });
    const data = new FakeData(this.clock, {});
    const pack = data.getPack;
    data.getPack = (q) => { data.table = hubTable(Object.fromEntries([...this.types].map((t) => [t, priceOf(t)]))); return pack(q); };
    this.cache = new PriceCache({ gateway: { get, answered: () => 0 } as never, data: data as never, clock: this.clock, timer: this.clock, characterId: 90000001 });
  }
  /** Some of the books that are out land, at the prices of a new round. */
  land(rnd: () => number): string | null {
    if (this.out.length === 0) return null;
    this.round++;
    const n = rnd() < 0.3 ? this.out.length : 1 + Math.floor(rnd() * Math.min(12, this.out.length));
    for (let i = 0; i < n; i++) this.out.splice(Math.floor(rnd() * this.out.length), 1)[0]!.res();
    this.landed += n;
    return `prices: ${n} books land, ${this.out.length} left`;
  }
  prices(): WizardDeps['prices'] {
    const c = this.cache, note = (ids: readonly number[]): void => { for (const t of ids) this.types.add(t); };
    return {
      requestQuick: (ids: readonly number[]) => { note(ids); return c.requestQuick(ids); }, request: (ids: readonly number[]) => { note(ids); return c.request(ids); },
      cell: (t: number) => c.cell(t), settledCount: (ids: readonly number[]) => c.settledCount(ids), readCount: (ids: readonly number[], now?: boolean) => c.readCount(ids, now),
      on: (fn: () => void) => c.on(fn),
      requestMarket: (m: never, ids: readonly number[]) => c.requestMarket(m, ids), marketCell: (m: never, t: number) => c.marketCell(m, t),
    } as unknown as WizardDeps['prices'];
  }
}

/** The hub estimate of the sequences that leave the page: a price for every type, the same in every wizard. */
const cellOf = (typeId: number): PriceCell => {
  const unit = BigInt((100 + (typeId * 7919) % 90_000) * 100);
  return { typeId, state: 'estimate', pending: false, estimate: { unit, asOf: new Date(NOW - 240_000).toISOString(), hub: 'jita', book: { buy: (unit * 9n) / 10n, sellVolume: 1_000_000, buyVolume: 1_000_000 } } };
};

/** The market of the user's defaults in the sequences that switch Home. */
const HOME = { v: 1, kind: 'station', stationId: 60003466, systemId: 30000021, regionId: 10000001, name: 'Kuharah' } as const;
const depthOf = (unit: bigint): NonNullable<PriceCell['depth']> => ({
  ladder: [{ price: unit, qty: 1_000_000_000n }], buyLadder: [{ price: (unit * 9n) / 10n, qty: 1_000_000_000n }],
  fetchedAt: new Date(NOW - 60_000).toISOString(), expiresAt: new Date(NOW + 3_600_000).toISOString(), pages: 1,
});
/** Prices that move: a type in `read` has its order book, a tenth over the estimate; `land` reads more types and tells the page. */
interface Prices extends Seller { read: Set<number>; land: (part: number) => void }
function pricesWith(read: Iterable<number> = []): Prices {
  const known = new Set(read);
  const asked = new Set<number>();
  const heard = new Set<(types: readonly number[]) => void>();
  return {
    clock: { now: () => NOW }, home: true, read: known,
    land: (part) => { const now = [...asked].filter((t) => t % 5 === part && !known.has(t)); for (const t of now) known.add(t); for (const f of [...heard]) f(now); },
    prices: () => ({
      request: () => undefined, on: (f: (types: readonly number[]) => void) => { heard.add(f); return () => { heard.delete(f); }; },
      cell: (t: number): PriceCell => {
        asked.add(t);
        const est = cellOf(t);
        return known.has(t) ? { ...est, state: 'depth', depth: depthOf((est.estimate!.unit * 11n) / 10n) } : est;
      },
      // Home sells every other type at half the hub's price.
      requestMarket: async () => undefined,
      marketCell: (_m: unknown, t: number) => ({ typeId: t, pending: false, depth: t % 2 === 0 ? depthOf(cellOf(t).estimate!.unit / 2n) : { ...depthOf(1n), ladder: [], buyLadder: [] } }),
    }) as unknown as WizardDeps['prices'],
  };
}

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const buttons = (root: El): El[] => root.all().filter((e) => e.tag === 'button');
const off = (e: El): boolean => e.getAttribute('disabled') !== null || (e as unknown as { disabled?: boolean }).disabled === true;
const turn = (): Promise<void> => new Promise((r) => setImmediate(r));
const flush = async (n = 20): Promise<void> => { for (let i = 0; i < n; i++) await turn(); };

type Real = Awaited<ReturnType<Awaited<ReturnType<typeof engineHelper>>['realClient']>>['client'];
type Draft = Record<string, unknown>;

interface World { root: El; store: Store; busy: () => boolean; dispose: () => void }

/** A wizard on `draft`, on Build or buy, with its plan drawn. */
async function open<S extends Seller>(real: Real, draft: Draft, item: Item, market: S): Promise<World & { market: S }> {
  let inFlight = 0;
  const counted = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { inFlight++; try { return await f(...a); } finally { inFlight--; } };
  const client = {
    search: counted((p: unknown) => real.search(p as never)),
    recipe: counted((p: unknown) => real.recipe(p as never)),
    catalog: counted((p?: unknown) => real.catalog(p as never)),
    facilityTerms: counted((p: unknown) => real.facilityTerms(p as never)),
    assist: counted((p: unknown) => real.assist(p as never)),
    plan: counted((p: unknown) => real.plan(p as never)),
  };
  const store = await Store.open(new FakeStorage(), { now: () => NOW });
  await store.putFacility(AZBEL as never);
  await store.putFacility(TATARA as never);
  if (market.home) await store.setMarket(HOME);
  await store.putDraft(structuredClone(draft) as never);
  const fake = new FakeAssets();
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const ids = Array.from({ length: item.pilots }, (_, i) => 90000001 + i);
  const deps = {
    store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: market.clock, debounceMs: 0, repriceMs: 1,
    prices: market.prices(),
    volumes: async (types: readonly number[]) => new Map(types.map((t) => [t, 1 + (t % 50)] as const)),
    characters: ids.map((id, i) => ({ id, name: `Pilot ${i + 1}` })),
    esi: { skills: async () => ({ skills: [3380, 3388, 3387, 24625, 3406, 24624, 45746, 45748, 45749, 3402, 3403, 3408, 11433, 11442, 11449, 11452, 11453, 11454, 23087, 23121].map((skill_id) => ({ skill_id, active_skill_level: 5 })) }) },
    create: wizardCreate({ store, client: client as never, clock: market.clock }),
  } as unknown as WizardDeps;
  const view = mountWizard(root as unknown as HTMLElement, deps);
  const busy = (): boolean => inFlight > 0 || root.all().some((e) => e.getAttribute('aria-busy') === 'true' || (e.getAttribute('data-t') === 'busy' && e.textContent !== ''));
  await view.ready;
  byT(root, 'draft-continue')[0]!.fire('click', {});
  await settle(busy, () => byT(root, 'you-pay').length === 1);
  return { root, store, market, busy, dispose: () => view.dispose() };
}

/** Waits until nothing is being worked out: three quiet looks in a row. */
async function settle(busy: () => boolean, drawn: () => boolean): Promise<void> {
  // Only a page that hangs reaches it: a machine under load takes over 20 s for one plan of the Damage Control.
  const end = Date.now() + 120_000;
  for (let quiet = 0; quiet < 3;) {
    if (Date.now() > end) throw new Error(`the page did not settle (busy ${busy()}, drawn ${drawn()})`);
    await new Promise((r) => setTimeout(r, 2));
    await flush();
    quiet = !busy() && drawn() ? quiet + 1 : 0;
  }
}

/** What the tiles say: You pay, Done in without its "was" note (that one sits outside `.in-big`) and the job count. */
function figures(root: El): { pay: string; done: string; jobs: string } {
  const tile = (t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
  const big = (t: string): string => tile(t).all().find((e) => e.hasClass('in-big'))!.textContent;
  const under = tile('done-in').all().find((e) => e.hasClass('in-tl'))!.textContent;
  return { pay: big('you-pay'), done: big('done-in'), jobs: /^\d+ jobs?/.exec(under)?.[0] ?? under };
}
/**
 * The tiles and the plan rows. Which groups are open is of the page, so only the sequences that open none compare the rows. `bought`: the groups whose
 * Buy was pressed. Their "Finish +N d if built" is left out against a new wizard: the page knows which items that Buy set and its Build takes back
 * just those, a restored draft does not (src/ui/group-buys.ts), so the two Builds are not the same plan.
 */
const shown = (root: El, bought: ReadonlySet<string> = new Set()): ReturnType<typeof figures> & { rows: string } => ({ ...figures(root), rows: byT(root, 'decision-row').map((r) => {
  const says = r.textContent.replace(/\s+/g, ' ');
  return byT(r, 'decision-toggle').some((x) => bought.has(x.getAttribute('data-id') ?? '')) ? says.replace(/Finish \+[\d.,]+ d if built/, '') : says;
}).join(' | ') });

/** What a player can change, as stored. */
const settingsNow = (w: World): { input: unknown; picks: unknown; assume: unknown } => {
  const d = structuredClone(w.store.getDraft()) as unknown as Draft;
  return { input: d.input, picks: d.picks, assume: d.assume };
};
/** The settings and what the tiles say. */
const tilesNow = (w: World): ReturnType<typeof settingsNow> & { figures: ReturnType<typeof figures> } => ({ ...settingsNow(w), figures: figures(w.root) });
type Priced = World & { market: Market };
/** The settings and what the tiles and the plan rows say; `round` is the price round the figures were drawn in. */
const stateNow = (w: Priced): ReturnType<typeof settingsNow> & { figures: ReturnType<typeof shown>; round: number } => ({ ...settingsNow(w), figures: shown(w.root), round: w.market.round });
/** The state without the figures when the prices have moved since `then`: what a price moved is not what an Undo or Reset is judged by. */
const comparable = (s: ReturnType<typeof stateNow>, same: boolean): unknown => (same ? { ...s, round: 0 } : { input: s.input, picks: s.picks, assume: s.assume });
const sameRound = (a: ReturnType<typeof stateNow>, b: ReturnType<typeof stateNow>): boolean => a.round === b.round;

/** Lands the books that are out, and those the plan asks for meanwhile, until nothing is out and the page is at rest. */
async function landAll(w: Priced): Promise<void> {
  for (let quiet = 0; quiet < 2;) {
    await settle(w.busy, () => byT(w.root, 'you-pay').length === 1);
    quiet = w.market.out.length === 0 ? quiet + 1 : 0;
    w.market.round++;
    for (const x of w.market.out.splice(0)) x.res();
  }
}

type Kind = 'cap' | 'basis' | 'decision' | 'haul' | 'slots' | 'undo' | 'reset' | 'prices';
/** Undo and Reset weigh more than a setting: they are what the sequences are for. */
const KINDS: Kind[] = ['cap', 'basis', 'decision', 'haul', 'slots', 'undo', 'undo', 'undo', 'reset', 'reset', 'prices', 'prices'];
const HAULS: ReadonlyArray<Readonly<Record<string, string>>> = [
  { rate: '', coll: '', max: '', min: '' }, { rate: '800', coll: '1', max: '300000', min: '5' }, { rate: '1500', coll: '2', max: '60000', min: '10' },
];

/** One action of `kind` on what the page shows now: its words, or null when the page does not offer it. */
function act(root: El, kind: Kind, rnd: () => number): string | null {
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(rnd() * list.length)];
  const click = (list: readonly El[], words: (e: El) => string): string | null => {
    const b = pick(list.filter((e) => !off(e)));
    if (b === undefined) return null;
    const said = words(b);
    b.fire('click', { stopPropagation: () => undefined });
    return said;
  };
  const idle = (e: El): boolean => e.getAttribute('aria-pressed') !== 'true';
  const type = (input: El, value: string): void => { input.value = value; input.fire('input', {}); };
  /** The drawer's fields of hook `t`; with the drawer shut, the click opens it first. */
  const fields = (t: string): El[] => {
    if (byT(root, 'assume-drawer').length === 0) byT(root, 'assume-open')[0]?.fire('click', {});
    return byT(root, t).filter((e) => !off(e));
  };
  switch (kind) {
    case 'cap': return click([...byT(root, 'pace-pick'), ...byT(root, 'maxjob-pick')].filter(idle), (b) => `cap ${b.getAttribute('data-v')}`);
    case 'basis': return click(byT(root, 'basis-pick').filter(idle), (b) => `basis ${b.textContent}`);
    case 'decision': {
      const toggles = [...byT(root, 'decision-toggle'), ...byT(root, 'decision')].filter((t) => t.getAttribute('data-ro') === null);
      const all = toggles.flatMap((t) => buttons(t).filter((b) => idle(b) && /^(Build|Buy)$/.test(b.textContent)).map((b) => ({ t, b })));
      const c = pick(all.filter((x) => !off(x.b)));
      return c === undefined ? null : click([c.b], (b) => `${b.textContent} ${c.t.getAttribute('data-id') ?? ''}`);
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
      const said = `slots ${cell.getAttribute('data-p')} ${cell.getAttribute('data-v')} ${value === '' ? 'no limit' : value}`;
      type(cell, value);
      cell.fire('change', {});
      return said;
    }
    case 'undo': return click(byT(root, 'change-undo'), () => 'Undo');
    case 'reset': return click(byT(root, 'change-reset'), () => 'Reset');
    case 'prices': return null; // the books are the market's: the loop lands them
  }
}

const draftOf = (item: Item): Draft => ({
  v: 1, ord: 3, step: 6, savedAt: new Date(NOW).toISOString(), name: item.name,
  input: { targets: [{ typeId: item.typeId, quantity: item.quantity, goal: 'build' }], priceBasis: { v: 2, side: 'sell', hub: 'jita', from: { side: true, home: true, haul: true } } },
  picks: { placeIds: [], characterIds: Array.from({ length: item.pilots }, (_, i) => 90000001 + i), groupProfiles: {} },
  assume: { longestJobS: 30 * DAY, fromSlots: true },
});

/** The least each of the three parts must do, by what its seeds bring; together 150 Undo and 100 Reset pressed, 60 Undo and 50 Reset checked, 30 Undo in flight, 200 books. */
const LEAST = { pressedUndo: [46, 60, 44], pressedReset: [36, 28, 36], undo: [15, 22, 23], reset: [18, 15, 17], flight: [10, 12, 8], landed: [60, 70, 70] };

/** Part `part` of `parts` of the sequences: the seeds with seed % parts === part, so each part has all three items. */
export async function undoResetRandom(t: TestContext, part: 0 | 1 | 2, parts: 3): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const only = process.env.UNDO_SEED;
  if (only !== undefined && Number(only) % parts !== part) { t.skip('UNDO_SEED is in another part'); return; }
  const seeds = only === undefined ? Array.from({ length: SEQUENCES }, (_, i) => i + 1).filter((s) => s % parts === part) : [Number(only)];
  const pressed = { undo: 0, reset: 0 };
  const checked = { undo: 0, reset: 0, flight: 0 };
  let landed = 0;
  const from = Date.now();
  try {
    for (const seed of seeds) {
      const item = itemOf(seed);
      const wait = seed % 2 === 0;
      const rnd = mulberry32(seed);
      const done: string[] = [];
      const bought = (): Set<string> => new Set(done.flatMap((x) => /^Buy (\S+)$/.exec(x)?.[1] ?? []));
      const where = (): string => `seed ${seed} (UNDO_SEED=${seed}), ${item.name}, ${wait ? 'waiting' : 'no wait'}, actions: ${done.join(' | ')}`;
      let w: Priced | undefined, fresh: Priced | undefined;
      try {
        const market = new Market();
        w = await open(real, draftOf(item), item, market);
        const start = stateNow(w);
        /** The state before each change still to undo, the newest last. Kept only while every click is waited for. */
        const before: Array<ReturnType<typeof stateNow>> = [];
        const atRest = (): Promise<void> => settle(w!.busy, () => byT(w!.root, 'you-pay').length === 1);
        for (let n = 0, tries = 0; n < CLICKS; tries++) {
          assert.ok(tries < 100, 'the page offers no action');
          const kind = KINDS[Math.floor(rnd() * KINDS.length)]!;
          const was = wait ? stateNow(w) : undefined;
          const said = kind === 'prices' ? market.land(rnd) : act(w.root, kind, rnd);
          // A button that shows only once a plan lands: without waiting, give the page a moment before the next try.
          if (said === null) { await new Promise((r) => setTimeout(r, 1)); await flush(); continue; }
          done.push(said);
          n++;
          if (kind === 'undo' || kind === 'reset') pressed[kind]++;
          if (wait) await atRest();
          else await flush(Math.floor(rnd() * 3));
          if (!wait && kind === 'undo') {
            // An Undo pressed with changes in flight: the page is busy, so it may take nothing back. Whatever it did, once the page is at rest the
            // plan and the total on screen are those of a new wizard on the stored draft, seeing the same books.
            await atRest();
            const stored = structuredClone(w.store.getDraft()) as unknown as Draft;
            const other = await open(real, stored, item, market);
            try { assert.deepEqual(shown(w.root, bought()), shown(other.root, bought()), 'the plan on screen after an Undo over changes in flight (actual) against a new wizard on the stored draft (expected)'); } finally { other.dispose(); }
            checked.flight++;
          }
          if (was === undefined) continue;
          const now = stateNow(w);
          if (kind === 'undo') {
            assert.ok(before.length > 0, 'Undo is offered with no change to take back');
            const want = before.pop()!;
            assert.deepEqual(comparable(now, sameRound(now, want)), comparable(want, sameRound(now, want)), 'after Undo (actual) against the state before the change it takes back (expected)');
            checked.undo++;
          } else if (kind === 'reset') {
            assert.deepEqual(comparable(now, sameRound(now, start)), comparable(start, sameRound(now, start)), 'after Reset (actual) against the opened draft (expected)');
            before.length = 0;
            checked.reset++;
          } else if (kind !== 'prices' && !isDeepStrictEqual(comparable(now, sameRound(now, was)), comparable(was, sameRound(now, was)))) before.push(was);
        }
        await atRest();
        // Without waiting, only a Reset that was the last click has a known result: what was in flight when it landed is taken back too.
        if (!wait && done[done.length - 1] === 'Reset') {
          assert.deepEqual(comparable(stateNow(w), sameRound(stateNow(w), start)), comparable(start, sameRound(stateNow(w), start)), 'after a Reset over changes in flight (actual) against the opened draft (expected)');
          checked.reset++;
        }
        // Every book that is still out lands, then the wizard and a new one on the stored draft see the same prices.
        await landAll(w);
        const left = shown(w.root, bought());
        const stored = structuredClone(w.store.getDraft()) as unknown as Draft;
        fresh = await open(real, stored, item, market);
        await landAll(fresh);
        assert.deepEqual(left, shown(fresh.root, bought()), 'left by the sequence (actual) against a new wizard on the stored draft (expected)');
        assert.notEqual(left.pay, '—', 'the plan has a price');
        w.dispose(); w = undefined;
        landed += market.landed;
      } catch (e) {
        const err = e as Error;
        err.message = `${where()}\n${err.message}`;
        console.error(err.message);
        throw err;
      } finally { w?.dispose(); fresh?.dispose(); }
    }
  } finally { real.dispose(); }
  t.diagnostic(`${seeds.length} sequences, Undo pressed ${pressed.undo} times, Reset ${pressed.reset} times, gone back checked after ${checked.undo} Undo and ${checked.reset} Reset, ${checked.flight} Undo over changes in flight checked, ${landed} books landed between clicks, ${Math.round((Date.now() - from) / 1000)} s`);
  if (only === undefined) {
    assert.ok(pressed.undo >= LEAST.pressedUndo[part]!, `Undo pressed only ${pressed.undo} times`);
    assert.ok(pressed.reset >= LEAST.pressedReset[part]!, `Reset pressed only ${pressed.reset} times`);
    assert.ok(checked.undo >= LEAST.undo[part]!, `only ${checked.undo} Undo checked`);
    assert.ok(checked.reset >= LEAST.reset[part]!, `only ${checked.reset} Reset checked`);
    assert.ok(checked.flight >= LEAST.flight[part]!, `only ${checked.flight} Undo over changes in flight checked`);
    assert.ok(landed >= LEAST.landed[part]!, `only ${landed} books landed between clicks`);
  }
}

// ---- the page left and opened again: Next, Review, Back --------------------------------------------------------------------------------
const RETURNS = Number(process.env.REVIEW_RUNS ?? 18);
const STEPS = 8;
type Step = Kind | 'review' | 'split' | 'home' | 'inv' | 'prices' | 'pace' | 'missing';
const STEP_KINDS: Step[] = ['review', 'review', 'review', 'pace', 'pace', 'missing', 'cap', 'basis', 'decision', 'decision', 'split', 'haul', 'slots', 'home', 'inv', 'prices', 'undo', 'undo', 'reset'];

const homeDraft = (item: Item): Draft => {
  const d = structuredClone(draftOf(item)) as Draft & { input: { priceBasis: Record<string, unknown> } };
  d.input.priceBasis.home = { ...HOME };
  return d;
};
/** The draft Reset leaves when the line started from `at`: every setting but the Longest job on the player's defaults, also one that was off them there. */
const resetOf = (at: Draft, item: Item): Draft => {
  const d = structuredClone(at) as Draft & { input: { priceBasis: unknown }; assume: { longestJobS: number } }, opened = homeDraft(item) as typeof d;
  d.input.priceBasis = opened.input.priceBasis;
  d.assume = { ...opened.assume, longestJobS: d.assume.longestJobS };
  return d;
};
/** Which groups show their items is of the page, not of the draft: all are opened before an action that picks a row. */
const openGroups = (root: El): void => {
  for (let i = 0; i < 30; i++) {
    const shut = byT(root, 'group-expand').find((e) => e.getAttribute('aria-expanded') !== 'true');
    if (shut === undefined) return;
    shut.fire('click', { stopPropagation: () => undefined });
  }
};
/** `act`, with the settings the first test has no need of. The choice depends on the draft only, so two wizards at one draft make the same one. */
function step(w: World, kind: Exclude<Step, 'review' | 'prices' | 'missing'>, rnd: () => number): string | null {
  const root = w.root;
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(rnd() * list.length)];
  const drawer = (t: string): El[] => { if (byT(root, 'assume-drawer').length === 0) byT(root, 'assume-open')[0]?.fire('click', {}); return byT(root, t).filter((e) => !off(e)); };
  switch (kind) {
    // The Fastest pace marks what it found on its own page only, so the button is picked whether it is pressed or not.
    case 'pace': {
      const b = pick(byT(root, 'pace-pick'));
      if (b === undefined || off(b)) return null;
      b.fire('click', {});
      return `pace ${b.getAttribute('data-v')}`;
    }
    case 'cap': {
      const b = pick(byT(root, 'maxjob-pick').filter((e) => !off(e) && e.getAttribute('aria-pressed') !== 'true'));
      if (b === undefined) return null;
      b.fire('click', {});
      return `cap ${b.getAttribute('data-v')}`;
    }
    case 'split': {
      openGroups(root);
      const input = pick(byT(root, 'split-qty').filter((e) => !off(e)));
      if (input === undefined) return null;
      const most = Number((input.getAttribute('aria-label') ?? '').replace(/[,\s]/g, '').match(/to(\d+)$/)?.[1] ?? '0');
      const value = String(Math.floor(rnd() * (most + 1)));
      input.value = value; input.fire('input', {});
      return `split ${value} of ${most}`;
    }
    case 'home': {
      const use = drawer('home-use')[0] as (El & { checked: boolean }) | undefined;
      if (use === undefined) return null;
      use.checked = !use.checked; use.fire('change', {});
      return `home ${use.checked ? 'used' : 'not used'}`;
    }
    case 'inv': {
      const cell = pick(drawer('inv-set'));
      if (cell === undefined) return null;
      const value = String(Math.floor(rnd() * 6));
      cell.value = value; cell.fire('input', {}); cell.fire('change', {});
      return `invention ${cell.getAttribute('data-v')} ${value}`;
    }
    default:
      if (kind === 'decision') openGroups(root);
      return act(root, kind, rnd);
  }
}

/** Back to Blueprints, "Buy all missing" where it is offered, and on to Build or buy. */
async function buyMissing(w: World): Promise<string | null> {
  const has = (t: string): boolean => byT(w.root, t).length > 0;
  const go = async (t: 'back' | 'next', there: () => boolean): Promise<void> => {
    for (let i = 0; !there(); i++) {
      assert.ok(i < 6, `${t} does not get there`);
      byT(w.root, t)[0]!.fire('click', {});
      await settle(w.busy, () => there() || (byT(w.root, 'next').length === 1 && !off(byT(w.root, 'next')[0]!)));
    }
  };
  await go('back', () => has('bp-row'));
  const b = byT(w.root, 'buy-all-missing')[0];
  if (b !== undefined) { b.fire('click', {}); await settle(w.busy, () => true); }
  await go('next', () => has('you-pay'));
  return b === undefined ? null : 'Buy all missing';
}

/** The least each part must do; the counts follow from its seeds. Together: withChanges 15, inFlight 5, onReview 4, pace 10, missing 8, splits 5, undone 8, reset 4, atStart 8. */
const LEAST_REVIEW = { withChanges: [7, 3, 5], inFlight: [1, 2, 2], onReview: [1, 1, 2], pace: [3, 4, 3], missing: [3, 4, 1], splits: [1, 1, 3], undone: [2, 5, 1], reset: [1, 1, 2], atStart: [3, 3, 2] };

/** Part `part` of `parts` of the sequences that leave the page, six seeds in a row to a part: each part has waiting and not waiting ones. */
export async function reviewRandom(t: TestContext, part: 0 | 1 | 2, parts: 3): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const only = process.env.REVIEW_SEED;
  const mineOf = (s: number): boolean => Math.floor((s - 1) / 6) % parts === part;
  if (only !== undefined && !mineOf(Number(only))) { t.skip('REVIEW_SEED is in another part'); return; }
  const seeds = only === undefined ? Array.from({ length: RETURNS }, (_, i) => i + 1).filter(mineOf) : [Number(only)];
  // What the minimums below count follows from the seeds, not from how fast the machine is: a step's numbers are all drawn before it, a step not
  // offered yet is tried again on the settled page, and what a page left in flight shows is not counted. `busy` is for the reader only.
  const n = { visits: 0, withChanges: 0, inFlight: 0, onReview: 0, pace: 0, missing: 0, splits: 0, compared: 0, undone: 0, reset: 0, atStart: 0, merged: 0, busy: 0 };
  const from = Date.now();
  const drawnBuild = (w: World) => (): boolean => byT(w.root, 'you-pay').length === 1 && byT(w.root, 'change-line').length === 1;
  const drawnReview = (w: World) => (): boolean => byT(w.root, 'review-summary').length === 1;
  const line = (w: World): string => byT(w.root, 'change-line')[0]!.textContent;
  const undos = (w: World): El[] => byT(w.root, 'change-undo');
  try {
    for (const seed of seeds) {
      // Two of three sequences wait after each click beside a wizard that never leaves the page; the third leaves with changes in flight.
      const wait = seed % 3 !== 0;
      // The gate's few sequences keep to its time limit: beside a second wizard the large items take 15 s each, the Rifter 1 s.
      const large = only !== undefined || RETURNS > 18 || !wait || seed % 12 === 1;
      const item = !large || seed % 5 === 0 ? RIFTERS : seed % 2 === 0 ? DCU : ISHTAR;
      const rnd = mulberry32(seed + 9500);
      const done: string[] = [];
      const where = (): string => `seed ${seed} (REVIEW_SEED=${seed}), ${item.name}, ${wait ? 'waiting' : 'no wait'}, actions: ${done.join(' | ')}`;
      const open1: World[] = [];
      const begin = async (draft: Draft, prices: Prices): Promise<World> => { const w = await open(real, draft, item, prices); open1.push(w); return w; };
      try {
        const mine = pricesWith(), other = pricesWith();
        const w = await begin(homeDraft(item), mine);
        const stay = wait ? await begin(homeDraft(item), other) : null;
        const calm = async (): Promise<void> => { await settle(w.busy, drawnBuild(w)); if (stay !== null) await settle(stay.busy, drawnBuild(stay)); };
        await calm();
        let flipped = false;
        /** "Buy all missing" bought more under a line that went on: its Buys belong to no change. */
        let merged = false;
        const stored = (x: World): Draft => structuredClone(x.store.getDraft()) as unknown as Draft;
        const decisionsOf = (x: Draft): unknown => (x as { input: { decisions?: unknown } }).input.decisions;
        /** Where the line starts: the draft opened, or the one at the last "Buy all missing". */
        let start: Draft = homeDraft(item);
        /** A change was made and not waited for. */
        let loose = false;
        const seen = (x: World): unknown => ({ ...tilesNow(x), undos: undos(x).length, line: line(x), pay: byT(x.root, 'you-pay')[0]!.textContent });
        const same = (what: string): void => {
          if (stay === null) return;
          assert.deepEqual(seen(w), seen(stay), `${what}: the page that was left (actual) against the page that was not (expected)`);
          n.compared++;
        };
        interface Draws { sub: number; land: boolean; flip: boolean; part: number; gap: number; half: boolean; rest: number }
        const review = async (d: Draws): Promise<boolean> => {
          const go = byT(w.root, 'next')[0]!;
          if (off(go)) return false;
          if (wait && undos(w).length > 0) n.withChanges++;
          if (loose) n.inFlight++;
          if (w.busy()) n.busy++;
          go.fire('click', {});
          n.visits++;
          if (wait || d.flip || d.land) await settle(w.busy, drawnReview(w)); else await flush(d.gap);
          if (d.land) { mine.land(d.part); if (stay !== null) other.land(d.part); n.onReview++; await settle(w.busy, drawnReview(w)); }
          if (d.flip) { byT(w.root, 'basis-pick').find((e) => e.getAttribute('aria-pressed') !== 'true')!.fire('click', {}); flipped = true; n.onReview++; if (d.half) await settle(w.busy, drawnReview(w)); }
          byT(w.root, 'back')[0]!.fire('click', {});
          return true;
        };
        const take = async (kind: Step, d: Draws): Promise<string | null> => {
          if (kind === 'review') return await review(d) ? `Review${d.land ? ' (prices)' : ''}${d.flip ? ' (side)' : ''}, Back` : null;
          if (kind === 'prices') { mine.land(d.part); if (stay !== null) other.land(d.part); return `prices ${d.part}`; }
          const on = async (x: World): Promise<string | null> => (kind === 'missing' ? await buyMissing(x) : step(x, kind, mulberry32(d.sub)));
          const said = await on(w);
          if (stay !== null) assert.equal(await on(stay), said, `both wizards make the same step (${kind})`);
          return said;
        };
        for (let k = 0, tries = 0; k < STEPS; tries++) {
          assert.ok(tries < 200, 'the page offers no action');
          const kind = STEP_KINDS[Math.floor(rnd() * STEP_KINDS.length)]!;
          const d: Draws = { sub: Math.floor(rnd() * 2 ** 31), land: rnd() < 0.3, flip: rnd() < 0.3 && !wait, part: Math.floor(rnd() * 5), gap: Math.floor(rnd() * 12), half: rnd() < 0.5, rest: Math.floor(rnd() * 4) };
          const had = stored(w);
          let said = await take(kind, d);
          if (said === null && !wait) { await calm(); loose = false; said = await take(kind, d); }
          if (said === null) continue;
          done.push(said);
          k++;
          if (kind === 'pace' || kind === 'missing') n[kind]++;
          if (kind === 'split') n.splits++;
          loose = !wait && !['review', 'prices', 'missing'].includes(kind);
          if (wait) await calm(); else await flush(d.rest);
          if (kind === 'missing') {
            await calm();
            // The line starts anew there when it is at rest. A press that found nothing left to buy leaves the line, and where it starts, as they were.
            if (undos(w).length === 0) { start = stored(w); flipped = merged = false; }
            else if (JSON.stringify(decisionsOf(stored(w))) !== JSON.stringify(decisionsOf(had))) merged = true;
          }
          same(`after ${said}`);
        }
        await calm();
        // Once more with every change listed, then all the way back: by Undo or by Reset.
        loose = false;
        await review({ sub: 0, land: false, flip: false, part: 0, gap: Math.floor(rnd() * 12), half: false, rest: 0 });
        await calm();
        done.push('Review, Back');
        same('after the last Review');
        const left = figures(w.root);
        const again = await begin(stored(w), pricesWith(mine.read));
        assert.deepEqual(left, figures(again.root), 'left by the sequence (actual) against a new wizard on the stored draft (expected)');
        const byReset = seed % 2 === 0;
        if (byReset && undos(w).length > 0) {
          for (const x of stay === null ? [w] : [w, stay]) byT(x.root, 'change-reset')[0]!.fire('click', {});
          await calm();
          done.push('Reset'); if (wait) n.reset++;
          same('after Reset');
        } else for (let k = 0; undos(w).length > 0; k++) {
          assert.ok(k < 40, 'Undo comes to an end');
          for (const x of stay === null ? [w] : [w, stay]) undos(x)[0]!.fire('click', {});
          await calm();
          done.push('Undo'); if (wait) n.undone++;
          same('after Undo');
        }
        assert.match(line(w), /Change any row or group/, 'the line is at rest');
        // A side switched on Review with no change listed is where the line then starts, for Undo.
        const reset = done[done.length - 1] === 'Reset';
        if (merged) n.merged++;
        else if (!flipped || reset) {
          const first = await begin(reset ? resetOf(start, item) : structuredClone(start), pricesWith(mine.read));
          assert.deepEqual(tilesNow(w), tilesNow(first), 'all changes taken back (actual) against the draft the line started from at the prices now (expected)');
          if (wait) n.atStart++;
        }
      } catch (e) {
        const err = e as Error;
        err.message = `${where()}\n${err.message}`;
        console.error(err.message);
        throw err;
      } finally { for (const x of open1) x.dispose(); }
    }
  } finally { real.dispose(); }
  t.diagnostic(`${seeds.length} sequences, ${JSON.stringify(n)}, ${Math.round((Date.now() - from) / 1000)} s`);
  if (only === undefined && RETURNS >= 18) {
    assert.ok(n.withChanges >= LEAST_REVIEW.withChanges[part]!, `only ${n.withChanges} visits to Review with a change listed`);
    assert.ok(n.inFlight >= LEAST_REVIEW.inFlight[part]!, `only ${n.inFlight} visits with a change in flight`);
    assert.ok(n.onReview >= LEAST_REVIEW.onReview[part]!, `only ${n.onReview} visits with something moved on Review`);
    assert.ok(n.pace >= LEAST_REVIEW.pace[part]!, `only ${n.pace} pace buttons`);
    assert.ok(n.missing >= LEAST_REVIEW.missing[part]!, `only ${n.missing} "Buy all missing"`);
    assert.ok(n.splits >= LEAST_REVIEW.splits[part]!, `only ${n.splits} splits`);
    assert.ok(n.undone >= LEAST_REVIEW.undone[part]!, `only ${n.undone} Undo at the end`);
    assert.ok(n.reset >= LEAST_REVIEW.reset[part]!, `only ${n.reset} Reset at the end`);
    assert.ok(n.atStart >= LEAST_REVIEW.atStart[part]!, `only ${n.atStart} sequences checked at the start`);
  }
}

/** Choices still waiting behind one that is being planned count when the page is left: Review, the draft and the line have them all. */
export async function waitingChoices(t: TestContext): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const open1: World[] = [];
  const begin = async (draft: Draft): Promise<World> => { const w = await open(real, draft, ISHTAR, pricesWith()); open1.push(w); return w; };
  const cap = (w: World, d: string): void => { byT(w.root, 'maxjob-pick').find((e) => e.getAttribute('data-v') === d)!.fire('click', {}); };
  const side = (w: World): void => { byT(w.root, 'basis-pick').find((e) => e.getAttribute('aria-pressed') !== 'true')!.fire('click', {}); };
  const buy = (w: World, id: string): void => { buttons(byT(w.root, 'decision-toggle').find((e) => e.getAttribute('data-id') === id)!)[1]!.fire('click', { stopPropagation: () => undefined }); };
  const drawnBuild = (w: World) => (): boolean => byT(w.root, 'you-pay').length === 1 && byT(w.root, 'change-line').length === 1;
  const total = (w: World): string => byT(w.root, 'review-summary')[0]!.textContent;
  const toReview = async (w: World): Promise<void> => { byT(w.root, 'next')[0]!.fire('click', {}); await settle(w.busy, () => byT(w.root, 'review-summary').length === 1); };
  try {
    // The same choices with a wait after each, beside the page left at once: the first is in flight, the switches behind it wait.
    const slow = await begin(homeDraft(ISHTAR)), fast = await begin(homeDraft(ISHTAR));
    const start = tilesNow(fast);
    const steps: Array<(w: World) => void> = [(w) => cap(w, '1'), (w) => side(w), (w) => cap(w, '3'), (w) => buy(w, 'g0'), (w) => buy(w, 'g1')];
    for (const s of steps) { s(slow); await settle(slow.busy, drawnBuild(slow)); }
    for (const s of steps) s(fast);
    await toReview(slow); await toReview(fast);
    const stored = (w: World): unknown => { const d = structuredClone(w.store.getDraft()) as unknown as Draft; return { input: d.input, picks: d.picks, assume: d.assume }; };
    assert.deepEqual(stored(fast), stored(slow), 'the stored draft');
    assert.equal(total(fast), total(slow), 'Review');
    const fresh = await begin({ ...(structuredClone(fast.store.getDraft()) as unknown as Draft), step: 6 });
    byT(fast.root, 'back')[0]!.fire('click', {}); await settle(fast.busy, drawnBuild(fast));
    assert.deepEqual(figures(fast.root), figures(fresh.root), 'Build or buy against a new wizard on the draft');
    await toReview(fresh);
    assert.equal(total(slow), total(fresh), 'Review against a new wizard on the draft');
    // Every choice is on the line, and Undo takes them all back.
    let undone = 0;
    for (; byT(fast.root, 'change-undo').length > 0; undone++) { assert.ok(undone < 10); byT(fast.root, 'change-undo')[0]!.fire('click', {}); await settle(fast.busy, drawnBuild(fast)); }
    assert.deepEqual(tilesNow(fast), start, 'all taken back');
    // The second Longest job takes the place of no other: the first was in flight, not waiting.
    assert.equal(undone, 5, 'changes on the line');
  } finally { for (const x of open1) x.dispose(); real.dispose(); }
}
