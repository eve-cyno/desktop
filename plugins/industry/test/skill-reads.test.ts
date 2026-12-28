// The skill reads of one visit to the wizard, with 22 pilots: the broker pauses the whole plugin at 30 failed answers in 60 s
// (cynod/internal/broker/budget.go), so ESI refusing every skill read must stay well under that on the way from Build or buy to Create, and the
// skills come back by themselves, or on Try again, and are the same on every step. Real engine, price cache and skill reader; fake ESI and DOM.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { FakeStorage } from './fakes/storage.js';
import { FakeClock } from './fakes/esi.js';
import { FakeData, hubTable, order } from './fakes/data.js';
import { engineHelper } from './fakes/oracle.js';
import { Store } from '../src/store/store.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountWizard } from '../src/ui/wizard.js';
import type { CreateRequest, WizardDeps } from '../src/ui/wizard-steps.js';
import { PriceCache } from '../src/prices/cache.js';
import type { Market } from '../src/prices/depth.js';
import { FeeSource } from '../src/prices/fees.js';
import { EsiGateway } from '../src/prices/gateway.js';
import { StructureMarkets } from '../src/prices/structure.js';
import { esiSkillsReader } from '../src/plan/esi-skills.js';
import { createCharLive } from '../src/track/char-live.js';
import { RETRY_GAP_MS, SKILLS_RETRY_MS, SKILLS_WAIT_MS, SkillShare } from '../src/ui/skill-share.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const PILOTS = Array.from({ length: 22 }, (_, i) => ({ id: 90000001 + i, name: `Pilot ${String(i + 1).padStart(2, '0')}` }));
const AZBEL = { id: '01900000-1111-7111-8111-111111111111', label: 'Azbel Yard', kind: 'structure', structureTypeId: 35826, systemId: 30000021, security: 'null', rigTypeIds: [], source: {} };
const TATARA = { ...AZBEL, id: '01900000-3333-7333-8333-333333333333', label: 'Tatara Reactor', structureTypeId: 35836 };
const DRAFT = {
  v: 1, ord: 3, step: 6, savedAt: new Date(NOW).toISOString(), name: 'Ishtar',
  input: { targets: [{ typeId: 12005, quantity: 1, goal: 'build' }], priceBasis: { v: 2, side: 'sell', hub: 'jita', from: { side: true, home: true, haul: true } } },
  picks: { placeIds: [], characterIds: PILOTS.map((p) => p.id), groupProfiles: {} },
  assume: { longestJobS: 30 * 86_400, fromSlots: true },
};
const SKILLS = [3380, 3388, 3387, 24625, 3406, 24624, 45746, 45748, 45749, 3402, 3403, 3408];
/** Two Home markets that sell every type at half the hub's price. */
const STATION = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home station' };
const STRUCTURE = { v: 1, kind: 'structure', structureId: 1035000007947, name: 'Home Sotiyo', characterId: 90000001 };
/** The names of the steps this file walks. */
const WHO = 'pilot-total', BUILD = 'you-pay', REVIEW = 'review-summary';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const off = (e: El): boolean => e.getAttribute('disabled') !== null || (e as unknown as { disabled?: boolean }).disabled === true;
const flush = async (n = 20): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); };
const tap = (e: El): void => { e.fire('click', { stopPropagation: () => undefined }); };

type Real = Awaited<ReturnType<Awaited<ReturnType<typeof engineHelper>>['realClient']>>['client'];

/** One visit to the wizard on Build or buy, its order books out until `land`. */
class Visit {
  readonly clock = new FakeClock(NOW);
  /** The status a pilot's skill read gets: 200 with level 5 in every skill, or a refusal. */
  status: (id: number) => number = () => 200;
  level = 5;
  /** Every skill read that reached ESI, with its time and answer. */
  readonly reads: Array<{ at: number; id: number; status: number }> = [];
  readonly root = doc.createElement('div') as El;
  readonly created: CreateRequest[] = [];
  readonly signIns: number[] = [];
  /** Every read of the plugin goes through the real gateway to one ESI, which answers at once: skills with `status`, the rest with `esi`. */
  whole = false;
  esi: (path: string, typeId: number) => number = () => 200;
  /** Every call of a `whole` visit that reached ESI. */
  readonly calls: Array<{ at: number; path: string; typeId: number; status: number }> = [];
  home: typeof STATION | typeof STRUCTURE | null = null;
  /** The pages of the structure market, and how long each call of a `whole` visit but a skill read is out (ms). */
  pages = 1; ms = 0;
  private readonly types = new Set<number>();
  private readonly books: Array<() => void> = [];
  private inFlight = 0;
  private view: { dispose(): void } | null = null;

  async open(real: Real): Promise<this> {
    const { clock, root } = this;
    root.setAttribute('id', 'in-root');
    const price = (t: number): number => 100 + (t * 7919) % 90_000;
    const answer = (p: EsiGetParams): unknown => {
      if (p.path === '/markets/prices') return [...this.types].map((type_id) => ({ type_id, adjusted_price: price(type_id) }));
      if (p.path === '/industry/systems') return [{ solar_system_id: AZBEL.systemId, cost_indices: [{ activity: 'manufacturing', cost_index: 0.05 }, { activity: 'reaction', cost_index: 0.05 }] }];
      if (p.path.includes('structures')) return [...this.types].filter((_, i) => i % this.pages === Number(p.query?.page ?? 1) - 1).map((t) => order({ type_id: t, order_id: t, location_id: STRUCTURE.structureId, price: price(t) / 2, volume_remain: 1_000_000_000 }));
      const t = Number(p.query?.type_id), atHome = p.path.includes(String(STATION.regionId));
      return [order({ type_id: t, order_id: t, price: price(t) / (atHome ? 2 : 1), volume_remain: 1_000_000_000, ...(atHome ? { location_id: STATION.stationId } : {}) })];
    };
    const gateway = new EsiGateway({ clock, timer: clock, esi: { get: async (p) => {
      if (p.path.includes('/skills')) return skillLane.get(1, p);
      await Promise.resolve();
      const typeId = Number(p.query?.type_id ?? 0), status = this.esi(p.path, typeId);
      this.calls.push({ at: clock.now(), path: p.path, typeId, status });
      if (this.ms > 0) await new Promise<void>((r) => { clock.set(r, this.ms); });
      return { status, pages: p.path.includes('structures') ? this.pages : 1, expiresAt: clock.now() + 900_000, body: status === 200 ? answer(p) : { error: 'down' } } as unknown as EsiResult;
    } } });
    const get = (_lane: number, p: EsiGetParams): Promise<EsiResult> => new Promise((resolve) => {
      const type_id = Number(p.query?.type_id);
      this.books.push(() => resolve({ status: 200, pages: 1, expiresAt: clock.now() + 900_000, body: [order({ type_id, order_id: type_id, price: price(type_id), volume_remain: 1_000_000_000 })] } as unknown as EsiResult));
    });
    const data = new FakeData(clock, {});
    const pack = data.getPack;
    data.getPack = (p) => { data.table = hubTable(Object.fromEntries([...this.types].map((t) => [t, price(t)]))); return pack(p); };
    const cache = new PriceCache({ gateway: this.whole ? gateway : { get, answered: () => 0 } as never, data: data as never, clock, timer: clock, characterId: PILOTS[0]!.id });
    const note = (ids: readonly number[]): void => { for (const t of ids) this.types.add(t); };
    const skillLane = { get: async (_lane: 1, p: EsiGetParams): Promise<EsiResult> => {
      const id = p.characterId as number, status = this.status(id);
      this.reads.push({ at: clock.now(), id, status });
      await Promise.resolve();
      return { status, body: status === 200 ? { skills: SKILLS.map((skill_id) => ({ skill_id, active_skill_level: this.level, trained_skill_level: this.level })) } : { error: 'refused' } } as unknown as EsiResult;
    } };
    const counted = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { this.inFlight++; try { return await f(...a); } finally { this.inFlight--; } };
    const client = {
      search: counted((p: unknown) => real.search(p as never)), recipe: counted((p: unknown) => real.recipe(p as never)), catalog: counted((p?: unknown) => real.catalog(p as never)),
      facilityTerms: counted((p: unknown) => real.facilityTerms(p as never)), assist: counted((p: unknown) => real.assist(p as never)), plan: counted((p: unknown) => real.plan(p as never)),
    };
    const store = await Store.open(new FakeStorage(), { now: () => NOW });
    await store.putFacility(AZBEL as never);
    await store.putFacility(TATARA as never);
    const draft = structuredClone(DRAFT);
    if (this.home !== null) Object.assign(draft.input.priceBasis, { home: this.home });
    await store.putDraft(draft as never);
    const fake = new FakeAssets();
    const view = mountWizard(root as unknown as HTMLElement, {
      store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock, timer: clock, debounceMs: 0, repriceMs: 1, reviewFirstMs: 5,
      prices: {
        requestQuick: (ids: readonly number[]) => { note(ids); return cache.requestQuick(ids); }, request: (ids: readonly number[]) => { note(ids); return cache.request(ids); },
        cell: (t: number) => cache.cell(t), settledCount: (ids: readonly number[]) => cache.settledCount(ids), readCount: (ids: readonly number[], now?: boolean) => cache.readCount(ids, now), on: (fn: () => void) => cache.on(fn),
        ...(this.whole ? { requestMarket: (m: Market, ids: readonly number[]) => cache.requestMarket(m, ids), marketCell: (m: Market, t: number) => cache.marketCell(m, t) } : {}),
      },
      ...(this.whole ? { fees: new FeeSource({ gateway, clock, characterId: PILOTS[0]!.id }), structures: new StructureMarkets({ gateway, clock, granted: async () => true, characters: () => PILOTS.map((x) => x.id) }) } : {}),
      characters: PILOTS, esi: esiSkillsReader(this.whole ? gateway : skillLane, clock), signIn: (id?: number) => { this.signIns.push(id ?? 0); },
      create: async (r: CreateRequest) => { this.created.push(r); },
    } as unknown as WizardDeps);
    this.view = view;
    await view.ready;
    tap(byT(root, 'draft-continue')[0]!);
    return this;
  }
  dispose(): void { this.view?.dispose(); }
  /** Waits until `t` is drawn and nothing is being worked out: three quiet looks in a row. */
  async settle(t: string): Promise<void> {
    const end = Date.now() + 120_000;
    for (let quiet = 0; quiet < 3;) {
      if (Date.now() > end) throw new Error(`the page did not settle on ${t}: ${this.root.textContent.slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 3));
      await flush();
      const busy = this.inFlight > 0 || this.root.all().some((e) => e.getAttribute('aria-busy') === 'true' || (e.getAttribute('data-t') === 'busy' && e.textContent !== ''));
      quiet = !busy && byT(this.root, t).length === 1 ? quiet + 1 : 0;
    }
  }
  /** Lands every order book that is out, and those that start meanwhile. */
  async land(t: string): Promise<void> {
    for (let quiet = 0; quiet < 2;) {
      await this.settle(t);
      quiet = this.books.length === 0 ? quiet + 1 : 0;
      for (const x of this.books.splice(0)) x();
    }
  }
  /** Lets `seconds` go by on `t`; the reads are sent as the gateway lets them. */
  async pass(seconds: number, t: string): Promise<void> {
    for (let i = 0; i < seconds; i++) {
      await this.clock.advance(1_000);
      do { await new Promise((r) => setTimeout(r, 2)); await flush(5); } while (this.inFlight > 0);
    }
    await this.settle(t);
  }
  /** Without the skills of the pilots, ESI refuses everything, or nothing. */
  down(is: boolean): void { this.status = () => (is ? 502 : 200); this.esi = () => (is ? 502 : 200); }
  async press(t: string, then: string): Promise<void> { tap(byT(this.root, t)[0]!); await this.settle(then); }
  async create(): Promise<CreateRequest> {
    tap(byT(this.root, 'create')[0]!);
    for (const end = Date.now() + 120_000; this.created.length === 0;) {
      if (Date.now() > end) throw new Error(`Create did not end: ${this.root.textContent.slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 3));
    }
    return this.created[0]!;
  }
  /** The time of every failed answer of a `whole` visit. */
  errors(): number[] { return [...this.reads, ...this.calls].filter((x) => x.status !== 200).map((x) => x.at).sort((a, b) => a - b); }
  /** What the step says the plan lacks, and what Home lacks. */
  says(t: string): string[] { return byT(this.root, t).map((e) => e.textContent); }
  failed(): number { return this.reads.filter((x) => x.status !== 200).length; }
  /** The most failed reads in any 60 s, as the broker counts them. */
  worst(): number { const f = this.reads.filter((x) => x.status !== 200); return Math.max(0, ...f.map((a) => f.filter((b) => b.at >= a.at && b.at < a.at + 60_000).length)); }
  /** How many pilots Who shows without skills. */
  unread(): number { return byT(this.root, 'pilots')[0]!.textContent.split('Skills not read').length - 1; }
  /** The tiles of Review. */
  tiles(): string { return byT(this.root, REVIEW)[0]!.textContent; }
  /** All that Build or buy draws: every amount, day and hint, without the age of the prices. */
  pay(): string { return this.root.textContent.replace(/read (just now|\d+ min ago)/, ''); }
}

const withVisits = async (t: TestContext, f: (open: (set?: (v: Visit) => void) => Promise<Visit>) => Promise<void>): Promise<void> => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client: real } = await h.realClient();
  (globalThis as { document: unknown }).document = doc;
  const all: Visit[] = [];
  try { await f(async (set) => { const v = new Visit(); all.push(v); set?.(v); return v.open(real); }); } finally { for (const v of all) v.dispose(); real.dispose(); }
};
const pilotsWithSkills = (r: CreateRequest): number => r.live.charSkills?.size ?? 0;

/** Build or buy, its books, Review, Who and back, Create: the reads so far at each stop. */
async function walk(v: Visit): Promise<string> {
  const at: string[] = [];
  const stop = (name: string): void => { at.push(`${name} ${v.reads.length}`); };
  await v.settle(BUILD); stop('Build or buy');
  await v.land(BUILD); stop('books landed');
  await v.press('next', REVIEW); stop('Review');
  await v.press('back', BUILD); await v.press('back', WHO); stop('Who');
  await v.press('next', BUILD); await v.press('next', REVIEW); stop('Review again');
  await v.create(); stop('Create');
  return at.join(', ');
}

test('22 pilots, every skill read failing: a walk from Build or buy to Create reads each pilot once', async (t) => withVisits(t, async (open) => {
  const v = await open((x) => { x.status = () => 502; });
  const line = await walk(v);
  t.diagnostic(`failing: ${line}`);
  assert.equal(v.failed(), 22, line);
}));

test('22 pilots, every skill read answered: the reads are as fresh as before', async (t) => withVisits(t, async (open) => {
  const v = await open();
  const line = await walk(v);
  t.diagnostic(`answered: ${line}`);
  assert.ok(v.reads.length > 22 * 4, `each step and price change asks again: ${line}`);
}));

test('ESI comes back: each step picks the skills up by itself within a minute, and plans as if they had been read at once', async (t) => withVisits(t, async (open) => {
  const good = await open();
  await good.land(BUILD);
  const pay = good.pay();
  await good.press('next', REVIEW); await good.land(REVIEW);
  const tiles = good.tiles();
  for (const step of [BUILD, WHO, REVIEW]) {
    const v = await open((x) => { x.status = () => 502; });
    await v.land(BUILD);
    assert.notEqual(v.pay(), pay, 'the plan without skills has other amounts');
    if (step === WHO) { await v.press('back', WHO); assert.equal(v.unread(), 22); }
    if (step === REVIEW) { await v.press('next', REVIEW); await v.land(REVIEW); assert.notEqual(v.tiles(), tiles); }
    v.status = () => 200;
    await v.clock.advance(SKILLS_RETRY_MS);
    await v.settle(step);
    if (step === WHO) { assert.equal(v.unread(), 0); assert.equal(byT(v.root, 'skills-state').length, 0); await v.press('next', BUILD); }
    if (step !== REVIEW) { assert.equal(v.pay(), pay, step); await v.press('next', REVIEW); }
    assert.equal(v.tiles(), tiles, step);
    assert.equal(pilotsWithSkills(await v.create()), 22, step);
    assert.equal(v.worst(), 22, step);
  }
}));

test('ESI down for ten minutes: one failed read a minute after the first round', async (t) => withVisits(t, async (open) => {
  const v = await open((x) => { x.status = () => 502; });
  await v.settle(BUILD);
  await v.clock.advance(10 * SKILLS_RETRY_MS);
  await v.settle(BUILD);
  assert.equal(v.failed(), 32);
  assert.ok(v.worst() <= 23, `${v.worst()} in a minute`);
}));

test('Who: Try again asks one pilot while ESI is down, is off until it is answered, and brings the skills when ESI is back', async (t) => withVisits(t, async (open) => {
  const v = await open((x) => { x.status = () => 502; });
  await v.settle(BUILD); await v.press('back', WHO);
  const retry = (): El[] => byT(v.root, 'retry');
  assert.equal(retry().length, 22);
  assert.match(byT(v.root, 'skills-state')[0]!.textContent, /It tries again every minute\./);
  tap(retry()[3]!);
  assert.ok(retry().every(off), 'one retry asks for all, so every button waits');
  await flush();
  assert.equal(v.failed(), 23);
  assert.ok(!retry().some(off));
  // Pressed again at once: the next retry waits until RETRY_GAP_MS after the last one.
  tap(retry()[0]!); await flush();
  assert.equal(v.failed(), 23);
  v.status = () => 200;
  await v.clock.advance(RETRY_GAP_MS);
  await v.settle(WHO);
  assert.equal(v.failed(), 23);
  assert.equal(v.unread(), 0);
  assert.equal(retry().length, 0);
}));

test('ESI goes down between Build or buy and Create: every step keeps the skills it had', async (t) => withVisits(t, async (open) => {
  const good = await open();
  await good.land(BUILD); await good.press('next', REVIEW); await good.land(REVIEW);
  const v = await open();
  await v.land(BUILD);
  const pay = v.pay();
  v.status = () => 502;
  await v.press('next', REVIEW); await v.land(REVIEW);
  assert.equal(v.tiles(), good.tiles());
  await v.press('back', BUILD);
  assert.equal(v.pay(), pay);
  await v.press('next', REVIEW);
  assert.equal(pilotsWithSkills(await v.create()), 22);
  assert.equal(v.failed(), 22);
}));

/** The most errors in any 60 s, as the broker counts them. */
const inMinute = (at: readonly number[]): number => Math.max(0, ...at.map((a) => at.filter((b) => b >= a && b < a + 60_000).length));

test('ESI down: Build or buy says in the words of Review that job fees and skills are not counted', async (t) => withVisits(t, async (open) => {
  const v = await open((x) => { x.whole = true; x.down(true); });
  await v.pass(150, BUILD);
  const gaps = v.says('plan-gap');
  assert.ok(gaps.some((x) => /^Skills of 22 pilots could not be read \([^)]+\): the plan counts no skill bonuses for them\.$/.test(x)), gaps.join('|'));
  assert.ok(gaps.some((x) => /^Adjusted prices could not be read \([^)]+\): job fees are not counted\.$/.test(x)), gaps.join('|'));
  assert.match(byT(v.root, 'msg-error')[0]!.textContent, /It tries again/);
  await v.press('next', REVIEW);
  const checks = v.says('review-check');
  for (const g of v.says('review-check').filter((x) => /^(Skills|Adjusted|Cost)/.test(x))) assert.ok(gaps.some((x) => x.replace(/\([^)]+\)/, '') === g.replace(/\([^)]+\)/, '')), `${g} is not on Build or buy: ${gaps.join('|')}`);
  assert.ok(checks.some((x) => x.startsWith('Adjusted prices')));
  v.dispose();
  const good = await open((x) => { x.whole = true; });
  await good.pass(5, BUILD);
  assert.deepEqual(good.says('plan-gap'), []);
}));

for (const [name, home] of [['the hub', null], ['a Home station', STATION], ['a Home structure', STRUCTURE]] as const) test(`ESI comes back, prices from ${name}: every price, fee and skill is read by itself, on Build or buy and on Review`, async (t) => withVisits(t, async (open) => {
  const good = await open((x) => { x.whole = true; x.home = home; });
  await good.pass(300, BUILD);
  const pay = good.pay();
  tap(byT(good.root, 'next')[0]!); await good.pass(35, REVIEW);
  const tiles = good.tiles();
  good.dispose();
  for (const step of [BUILD, REVIEW]) {
    const v = await open((x) => { x.whole = true; x.home = home; x.down(true); });
    await v.pass(35, BUILD);
    if (step === REVIEW) tap(byT(v.root, 'next')[0]!);
    await v.pass(150, step);
    assert.notEqual(step === BUILD ? v.pay() : v.tiles(), step === BUILD ? pay : tiles);
    v.down(false);
    const back = v.clock.now();
    await v.pass(300, step);
    t.diagnostic(`${step}: ${v.errors().length} errors, at most ${inMinute(v.errors())} in a minute; the last read ${Math.round((Math.max(...v.calls.map((x) => x.at)) - back) / 1000)} s after ESI came back`);
    assert.deepEqual(v.says('hub-failed'), []);
    if (step === BUILD) { assert.equal(v.pay(), pay); tap(byT(v.root, 'next')[0]!); await v.pass(35, REVIEW); }
    assert.equal(v.tiles(), tiles, step);
    assert.ok(inMinute(v.errors()) < 30, `${inMinute(v.errors())} errors in a minute`);
    v.dispose();
    assert.equal(v.clock.pending(), 0, 'no timer is left');
  }
}));

test('a structure as Home is asked before the hub books that wait, and costs no more calls', async (t) => withVisits(t, async (open) => {
  const read = async (home: typeof STATION | typeof STRUCTURE | null): Promise<{ all: string[]; at: number; ahead: number }> => {
    const v = await open((x) => { x.whole = true; x.home = home; });
    await v.pass(300, BUILD);
    assert.deepEqual(v.says('plan-gap'), []);
    const i = v.calls.findIndex((x) => x.path.includes('/structures/'));
    const got = { all: v.calls.map((x) => `${x.path} ${x.typeId}`).sort(), at: i < 0 ? -1 : (v.calls[i]!.at - NOW) / 1000, ahead: i };
    v.dispose();
    return got;
  };
  const hub = await read(null), own = await read(STRUCTURE);
  t.diagnostic(`the structure is asked after ${own.ahead} other calls, at ${own.at} s; ${own.all.length} calls, ${hub.all.length} without a Home`);
  assert.deepEqual(own.all, [...hub.all, `/markets/structures/${STRUCTURE.structureId} 0`].sort(), 'one call more than without a Home');
  assert.ok(own.at <= 2, `first asked at ${own.at} s`);
}));

test('a structure of 30 pages as Home: the step is drawn with the hub prices after 3 s and names the Home prices it waits for, and they count when the last page lands', async (t) => withVisits(t, async (open) => {
  const good = await open((x) => { x.whole = true; x.home = STRUCTURE; });
  await good.pass(300, BUILD);
  const pay = good.pay();
  const v = await open((x) => { x.whole = true; x.home = STRUCTURE; x.pages = 30; x.ms = 300; });
  await v.pass(3, BUILD);
  assert.match(v.pay(), /Home prices: \d+ items are not read yet; they use Jita prices\./);
  await v.pass(300, BUILD);
  const pages = v.calls.filter((x) => x.path.includes('/structures/'));
  t.diagnostic(`the last page is asked at ${(pages.at(-1)!.at - NOW) / 1000} s`);
  assert.equal(pages.length, 30);
  assert.equal(v.pay(), pay);
}));

test('a structure over 30 pages as Home: the step says it has too many orders to read, after one page, and reads the hub books as ever', async (t) => withVisits(t, async (open) => {
  const hub = await open((x) => { x.whole = true; x.ms = 300; });
  await hub.pass(300, BUILD);
  const v = await open((x) => { x.whole = true; x.home = STRUCTURE; x.pages = 31; x.ms = 300; });
  await v.pass(300, BUILD);
  assert.match(v.pay(), /Home Sotiyo has too many orders to read/);
  assert.equal(v.calls.filter((x) => x.path.includes('/structures/')).length, 1);
  const last = (x: Visit): number => Math.max(...x.calls.filter((c) => c.typeId > 0).map((c) => c.at));
  assert.ok(last(v) <= last(hub), `the last hub book is asked at ${last(v) - NOW} ms, ${last(hub) - NOW} ms without a Home`);
}));

test('ESI down for twenty minutes: all reads of the plugin together stay under the 30 errors of the broker, and then cost a few a minute', async (t) => withVisits(t, async (open) => {
  for (const step of [BUILD, REVIEW]) {
    const v = await open((x) => { x.whole = true; x.home = STATION; x.down(true); });
    await v.pass(35, BUILD);
    if (step === REVIEW) tap(byT(v.root, 'next')[0]!);
    await v.pass(1200, step);
    const at = v.errors(), end = v.clock.now();
    t.diagnostic(`${step}: ${at.length} errors, at most ${inMinute(at)} in a minute, ${at.filter((x) => x > end - 120_000).length} in the last two`);
    assert.ok(inMinute(at) < 30);
    assert.ok(at.filter((x) => x > end - 120_000).length <= 6, 'a round of retries stops at its first failure');
  }
}));

test('a book that never answers does not keep the others from being read again', async (t) => withVisits(t, async (open) => {
  const v = await open((x) => { x.whole = true; x.down(true); });
  await v.pass(150, BUILD);
  const bad = v.calls.find((x) => x.typeId > 0)!.typeId;
  v.down(false);
  v.esi = (_path, typeId) => (typeId === bad ? 502 : 200);
  await v.pass(420, BUILD);
  assert.equal(v.says('hub-failed').length, 1);
  assert.deepEqual([...new Set(v.calls.filter((x) => x.typeId > 0 && !v.calls.some((y) => y.typeId === x.typeId && y.status === 200)).map((x) => x.typeId))], [bad]);
  assert.ok(v.calls.filter((x) => x.typeId === bad).length <= 10, 'asked once a minute at most');
  assert.deepEqual(v.says('plan-gap'), []);
}));

test('SkillShare: answered reads are asked afresh, overlapping ones shared, a sign-in lets the next call ask again', async () => {
  const clock = new FakeClock(NOW), asked: number[] = [];
  const row = { skills: [{ skill_id: 3380, active_skill_level: 5 }] };
  let refuse: string | null = null;
  const port = { skills: async (id: number) => { asked.push(id); await Promise.resolve(); if (refuse !== null) throw Object.assign(new Error('refused'), { code: refuse }); return row; } };
  const share = new SkillShare(port, clock, clock);
  let news = 0;
  share.onNew(() => { news++; });
  await Promise.all([share.skills(1), share.skills(1)]);
  await share.skills(1);
  assert.deepEqual(asked, [1, 1]);
  refuse = 'http_403';
  await assert.rejects(share.skills(1), /refused/, 'a sign-in that ended is said, whatever was read before');
  await assert.rejects(share.skills(1), /refused/);
  assert.equal(asked.length, 3);
  refuse = null;
  share.signIn(1);
  assert.deepEqual(await share.skills(1), row);
  assert.equal(asked.length, 4);
  assert.equal(news, 1);
  share.dispose();
});

test('SkillShare: a retry asks one pilot, then four at a time, stops at a failure, and changes nothing while a project is being created', async () => {
  const clock = new FakeClock(NOW);
  let asked: number[] = [], down = true, creating = false, bad = 0, news = 0;
  const port = { skills: async (id: number) => { asked.push(id); await Promise.resolve(); if (down || id === bad) throw Object.assign(new Error('refused'), { code: 'http_502' }); return { skills: [] }; } };
  const share = new SkillShare(port, clock, clock, () => creating);
  share.onNew(() => { news++; });
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const readable = async (): Promise<number> => (await Promise.allSettled(ids.map((id) => share.skills(id)))).filter((x) => x.status === 'fulfilled').length;
  assert.equal(await readable(), 0);
  down = false; bad = 3; asked = [];
  await share.again();
  assert.deepEqual(asked, [1, 2, 3, 4, 5]);
  assert.equal(news, 1);
  bad = 0; asked = []; creating = true;
  await clock.advance(SKILLS_RETRY_MS);
  assert.equal(asked.length, 6);
  assert.equal(news, 1, 'not used while creating');
  creating = false;
  await clock.advance(SKILLS_RETRY_MS);
  assert.equal(news, 2);
  assert.equal(await readable(), 10);
  assert.equal(clock.pending(), 0, 'nothing failed, so nothing is asked again');
  share.dispose();
});

test('SkillShare: skill reads that hang hold a step up for 20 s, not for a call timeout per four pilots, and count when they land', async () => {
  const clock = new FakeClock(NOW);
  const asked: number[] = [];
  let hangs = true;
  const answers = new Map<number, (r: { skills: [] }) => void>();
  const port = { skills: (id: number) => { asked.push(id); return !hangs ? Promise.resolve({ skills: [] as [] }) : new Promise<{ skills: [] }>((resolve) => { answers.set(id, resolve); }); } };
  const share = new SkillShare(port, clock, clock);
  let news = 0;
  share.onNew(() => { news++; });
  const ids = PILOTS.map((p) => p.id);
  let codes: string[] = [];
  void Promise.allSettled(ids.map((id) => share.skills(id))).then((all) => { codes = all.map((x) => x.status === 'rejected' ? (x.reason as { code: string }).code : 'read'); });
  await clock.advance(SKILLS_WAIT_MS);
  await flush();
  assert.deepEqual(codes, ids.map(() => 'esi_timeout'));
  assert.equal(asked.length, 22);
  hangs = false;
  answers.get(ids[0]!)!({ skills: [] });
  await flush();
  assert.equal(news, 1, 'an answer after the wait counts');
  assert.deepEqual((await Promise.allSettled(ids.map((id) => share.skills(id)))).filter((x) => x.status === 'fulfilled').length, 1);
  share.dispose();
});

test('45 pilots, every read failing: Track, the wizard and the wizard opened again within a minute stay under the 30 errors of the broker', async () => {
  const clock = new FakeClock(NOW);
  const at: number[] = [];
  const gateway = new EsiGateway({ clock, timer: clock, esi: { get: async () => { await Promise.resolve(); at.push(clock.now()); return { status: 502, pages: 1, body: {} } as unknown as EsiResult; } } });
  const esi = esiSkillsReader(gateway, clock);
  const list = Array.from({ length: 45 }, (_, i) => ({ id: 90000001 + i }));
  const track = createCharLive({ list, esi, zero: () => ({}) as never });
  for (let round = 0; round < 5; round++) {
    const share = new SkillShare(esi, clock, clock);
    const wizard = Promise.allSettled(list.map((c) => share.skills(c.id)));
    const live = track();
    await clock.advance(10_000);
    assert.equal((await wizard).filter((x) => x.status === 'fulfilled').length, 0);
    assert.equal((await live).skillsFailed, true);
    share.dispose();
  }
  await clock.advance(120_000);
  assert.ok(inMinute(at) < 30, `${inMinute(at)} errors in a minute`);
  gateway.dispose();
});
