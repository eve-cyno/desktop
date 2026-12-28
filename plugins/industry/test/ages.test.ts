// "N min ago" stood still on an idle page. Every age of a page moves on with the clock: only its text, title or old mark changes, with no plan,
// no read and no redraw (the same nodes stay), and the tick ends with the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { FakeClock } from './fakes/esi.js';
import { createAssetsSource } from '../src/assets/client.js';
import { AGES_MS, agedAt, agedText, ageless, aging, setText, tickAges } from '../src/ui/ages.js';
import { agesBlock } from '../src/ui/m7.js';
import { slotsView } from '../src/ui/slots.js';
import type { SlotsDeps } from '../src/ui/slots.js';
import { priceCell } from '../src/ui/item.js';
import type { MarketView } from '../src/ui/item.js';
import { createTrackPages } from '../src/ui/track-pages.js';
import type { TrackPagesDeps } from '../src/ui/track-pages.js';

(globalThis as unknown as { document: unknown }).document = doc;
const T0 = Date.parse('2026-12-04T12:00:00Z'), MIN = 60_000, HOUR = 60 * MIN;
const PID = '01900000-0000-7000-8000-00000000000a';
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
const box = (...kids: unknown[]): El => { const b = doc.createElement('div'); b.append(...(kids as El[])); return b; };
const tick = (root: El, clock: FakeClock): (() => void) => tickAges(root as unknown as Element, clock.now, clock);

test('tickAges: an age moves on by itself, one that is dropped does not, and the stop leaves no timer', async () => {
  const clock = new FakeClock(T0);
  const mk = (): El => { const e = doc.createElement('p'); e.className = 'in-age'; return e; };
  const a = mk(), b = mk();
  for (const e of [a, b]) aging(e as unknown as Element, T0, (now) => setText(e as unknown as Node, `${(now - T0) / MIN} min`));
  const stop = tick(box(a, b), clock);
  assert.equal(a.textContent, '0 min', 'drawn at once');
  ageless(b as unknown as Element);
  await clock.advance(3 * MIN);
  assert.equal(a.textContent, '3 min');
  assert.equal(b.textContent, '0 min');
  assert.equal(clock.pending(), 1, 'one timer for the page, not one per age');
  stop();
  assert.equal(clock.pending(), 0);
  await clock.advance(5 * MIN);
  assert.equal(a.textContent, '3 min', 'nothing runs after the stop');
});

test('one age that cannot be drawn stops neither the others nor the next tick, and a stop inside a draw holds', async () => {
  const clock = new FakeClock(T0);
  const mk = (): El => { const e = doc.createElement('p'); e.className = 'in-age'; return e; };
  const bad = mk(), good = mk(), was = console.error, log: unknown[][] = [];
  let broken = false, stop = (): void => undefined, end = false;
  aging(bad as unknown as Element, T0, () => { if (broken) throw new Error('no such unit'); });
  aging(good as unknown as Element, T0, (now) => { setText(good as unknown as Node, `${(now - T0) / MIN} min`); if (end) stop(); });
  stop = tick(box(bad, good), clock);
  broken = true;
  console.error = (...a: unknown[]) => { log.push(a); };
  try {
    await clock.advance(MIN);
    assert.equal(good.textContent, '1 min');
    await clock.advance(MIN);
    assert.equal(good.textContent, '2 min');
    assert.equal(log.length, 1, 'told once, not on each tick');
    assert.ok(String(log[0]![0]).startsWith('industry: '), String(log));
    end = true;
    await clock.advance(MIN);
    assert.equal(clock.pending(), 0);
  } finally { console.error = was; }
});

test('a check keeps the time of its age, so its words are the age at the moment it is read', () => {
  const line = `Jita prices: the order book from ${agedAt(T0)} is used.`;
  const words = (ms: number): string => `${ms / MIN} min ago`;
  assert.equal(agedText(line, T0 + 2 * MIN, words), 'Jita prices: the order book from 2 min ago is used.');
  assert.equal(agedText(line, T0 - MIN, words), 'Jita prices: the order book from 0 min ago is used.', 'a clock behind the read is no negative age');
  assert.equal(agedText('No age here.', T0, words), 'No age here.');
});

test('the ages of the two sources move on, and turn into the combined mark when one gets old', async () => {
  const clock = new FakeClock(T0);
  const block = agesBlock(T0 - 2 * MIN, T0 - 12 * MIN, T0) as unknown as El;
  const stop = tick(box(block), clock);
  const jobs = one(block, 'age-jobs');
  assert.deepEqual([text(jobs), text(one(block, 'age-stock'))], ['Jobs read 2 min ago', 'Stock read 12 min ago']);
  await clock.advance(3 * MIN);
  assert.deepEqual([text(jobs), text(one(block, 'age-stock'))], ['Jobs read 5 min ago', 'Stock read 15 min ago']);
  assert.ok(one(block, 'age-jobs') === jobs, 'the same line, not a new one');
  await clock.advance(5 * HOUR);
  assert.equal(byT(block, 'age-jobs').length, 0);
  assert.match(text(block), /^Some data is oldJobs 5 h ago \(read every \d+ min\)Stock 5 h ago \(read every \d+ min\)$/);
  assert.equal(block.className, 'in-agesum');
  assert.equal(block.getAttribute('data-old'), '1');
  await clock.advance(2 * HOUR);
  assert.match(text(block), /Jobs 7 h ago .*Stock 7 h ago /, 'the combined mark moves on too');
  stop();
  // what the tick turned it into is what a fresh draw at that time shows
  const fresh = agesBlock(T0 - 2 * MIN, T0 - 12 * MIN, clock.now()) as unknown as El;
  assert.equal(text(block), text(fresh));
  assert.equal(block.className, fresh.className);
});

test('the price cell: the ages of its tooltip and titles move on, and are marked old past an hour', async () => {
  const clock = new FakeClock(T0);
  const at = new Date(T0 - 6 * MIN).toISOString();
  const v = { hubName: 'Jita', marketName: 'Home', need: 100n, now: T0, hub: { estimate: { unit: 412n, asOf: at, hub: 'jita', book: { buy: 398n, sellVolume: 1, buyVolume: 1 } } },
    mine: { depth: { ladder: [{ price: 420n, qty: 5000n, cumQty: 5000n, cumCost: 2_100_000n }], fetchedAt: at, expiresAt: at, pages: 1 } } } as unknown as MarketView;
  const cell = priceCell(v) as unknown as El;
  const stop = tick(box(cell), clock);
  const chips = (): string => byT(cell, 'px-age').map((c) => `${c.textContent}:${c.getAttribute('data-old')}`).join(' ');
  const titles = (): string => ['px-sell', 'px-buy', 'px-mine'].map((t) => one(cell, t).getAttribute('title')).filter((x) => x !== null && x.includes('read ')).join(' | ');
  assert.match(chips(), /^6 min:null/);
  assert.match(titles(), /, read 6 min ago/);
  const n = byT(cell, 'px-age').length;
  await clock.advance(4 * MIN);
  assert.equal(chips(), Array(n).fill('10 min:null').join(' '));
  assert.doesNotMatch(titles(), /read 6 min ago/);
  assert.match(titles(), /, read 10 min ago/);
  await clock.advance(2 * HOUR);
  assert.equal(chips(), Array(n).fill('2 h:1').join(' '));
  stop();
});

const NODE = { key: '1:1', activity: 1, typeId: 1, name: 'Avatar', groupId: 30, categoryId: 6, kind: 'manufacturing', depth: 0, demand: 1, stock: 0, runs: 1, unitsPerRun: 1, produced: 1, surplus: 0, jobIds: ['j1'] };
function pagesRig(o: { carried?: unknown[]; ask?: unknown[]; jobs?: unknown[] } = {}) {
  const clock = new FakeClock(T0);
  const fake = new FakeAssets();
  fake.shareIndustry = true; fake.asOf = T0 - 2 * MIN;
  fake.jobs = [{ jobId: 8841207, activity: 1, blueprintTypeId: 100, productTypeId: 1, runs: 40, licensedRuns: 40, status: 'active', startAt: T0 - HOUR, endAt: T0 + 90 * MIN,
    facilityId: 1, placeId: 1000, holder: 'char', ownerKey: 'c91', installedByCountedCharacter: true }, ...(o.jobs ?? [])] as never;
  const asked = { runs: 0, assets: 0, seam: 0 };
  const result = { engineVersion: '2.2.0', rev: 2, jobs: [{ id: 'j1', state: 'running', esiJobId: 8841207 }, { id: 'j7', state: 'planned' }], steps: [], next: [], ask: o.ask ?? [], insideJobs: [], drift: [], claimsOpen: [], warnings: [], plan: { nodes: [NODE], jobs: [] },
    jobsAsOf: T0 - 2 * MIN, stockAsOf: T0 - 12 * MIN };
  const latest = { id: PID, ok: true, result, carried: o.carried ?? [], asOf: T0 };
  const off = () => () => undefined;
  const session = {
    onRun: off, onProposals: off, onAiProposals: off,
    aiProposals: () => ({ rev: 1, list: () => [], requestedBy: () => undefined, askedWhileOff: () => false, drop: () => false }),
    acceptFlip: async () => ({ ok: false }), recompute: () => undefined, typeName: () => 'x', placeName: () => 'p', reserved: () => () => null,
    replan: () => { asked.seam++; return undefined; }, replanReason: () => undefined, proposals: async () => null, livePlan: async () => null, slotLimits: () => undefined, accept: async () => ({ ok: false }),
    runner: { noticeSeen: () => undefined, latest: () => latest, asks: () => o.ask ?? [], answer: async () => undefined, runOnce: async () => { asked.runs++; return { projects: [latest], stockAsOf: null, jobsAsOf: null }; }, context: () => undefined },
  };
  const store = { getSettings: () => ({ assist: true }), setSettings: async () => undefined, getFacts: () => [], appendFact: async () => undefined, getRev: () => undefined, getMarket: () => null, listFacilities: () => [],
    getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 1, qty: 1 } }] };
  const pages = createTrackPages({ session, store, assets: createAssetsSource({ call: (p) => { asked.assets++; return fake.call(p); } }), nowMs: clock.now, timer: clock, characters: [], showPriority: () => undefined } as unknown as TrackPagesDeps);
  return { clock, pages, asked, root: mount(doc.createElement('div')) };
}
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
type Pages = ReturnType<typeof createTrackPages>;
const OPEN: Record<string, (p: Pages, root: HTMLElement, back: () => void) => void> = {
  Build: (p, r, b) => p.openBuild(r as never, PID, b), Jobs: (p, r, b) => p.openJobs(r as never, PID, b), Tree: (p, r, b) => p.openTree(r as never, PID, b), Materials: (p, r, b) => p.openMaterials(r as never, PID, b),
};

for (const [name, open] of Object.entries(OPEN)) {
  test(`${name}: an idle page tells the ages of now, reads and plans nothing, keeps its nodes, and leaves no timer behind`, async () => {
    const r = pagesRig();
    const root = r.root as unknown as HTMLElement;
    let back = 0;
    open(r.pages, root, () => { back++; });
    await settle();
    assert.deepEqual([text(one(r.root, 'age-jobs')), text(one(r.root, 'age-stock'))], ['Jobs read 2 min ago', 'Stock read 12 min ago']);
    const line = one(r.root, 'age-jobs'), nodes = r.root.all(), before = { ...r.asked };
    one(r.root, 'back').focus();
    const focused = doc.activeElement;
    await r.clock.advance(2 * MIN);
    assert.deepEqual([text(one(r.root, 'age-jobs')), text(one(r.root, 'age-stock'))], ['Jobs read 4 min ago', 'Stock read 14 min ago']);
    assert.ok(one(r.root, 'age-jobs') === line);
    const now = r.root.all();
    assert.ok(now.length === nodes.length && now.every((n, i) => n === nodes[i]), 'no node was drawn again, so scroll and focus stay');
    assert.ok(doc.activeElement === focused && focused !== null);
    assert.deepEqual(r.asked, before, 'no run, no Assets read, no plan');
    for (const again of Object.values(OPEN)) { again(r.pages, root, () => { back++; }); await settle(); assert.equal(r.clock.pending(), 1, 'the next page has the only timer'); }
    one(r.root, 'back').fire('click', {});
    assert.equal(back, 1);
    assert.equal(r.clock.pending(), 0, 'Back ends the tick');
  });
}

test('Jobs: the time a job has left counts down and the job turns ready, without a read', async () => {
  const r = pagesRig();
  r.pages.openJobs(r.root as unknown as HTMLElement as never, PID, () => undefined);
  await settle();
  byT(r.root, 'view-tab').find((t) => text(t).startsWith('Jobs'))!.fire('click', {}); await settle();
  const ends = byT(r.root, 'job-ends')[0]!, state = byT(r.root, 'job-state')[0]!, before = { ...r.asked };
  const first = text(ends);
  assert.match(first, /^in /);
  assert.equal(state.getAttribute('data-s'), 'running');
  await r.clock.advance(30 * MIN);
  assert.match(text(ends), /^in /);
  assert.notEqual(text(ends), first);
  await r.clock.advance(70 * MIN);
  assert.match(text(ends), /^done 10 min ago$/);
  assert.equal(state.getAttribute('data-s'), 'ready');
  assert.deepEqual(r.asked, before);
});

test('Jobs: a carried job and the jobs to choose from count down too', async () => {
  const free = (jobId: number, endAt: number): unknown => ({ jobId, activity: 1, blueprintTypeId: 100, productTypeId: 1, runs: 40, licensedRuns: 40, status: 'active', startAt: T0 - HOUR, endAt,
    facilityId: 1, placeId: 1000, holder: 'char', ownerKey: 'c91', installedByCountedCharacter: true });
  const r = pagesRig({ carried: [{ jobKey: '1:1:4', units: 40, esiJobId: 8841300, status: 'active', endAt: T0 + 40 * MIN, missing: false }],
    ask: [{ jobKey: 'j7', reason: 'several', candidates: [9000001, 9000002] }], jobs: [free(9000001, T0 + 50 * MIN), free(9000002, T0 + 20 * MIN)] });
  r.pages.openJobs(r.root as unknown as HTMLElement as never, PID, () => undefined);
  await settle();
  byT(r.root, 'view-tab').find((t) => text(t).startsWith('Jobs'))!.fire('click', {}); await settle();
  byT(r.root, 'job-ask')[0]!.fire('click', {}); await settle();
  const row = one(r.root, 'carried-row'), state = one(r.root, 'carried-job-state'), before = { ...r.asked };
  const cands = (): string[] => byT(r.root, 'ask-candidate').slice(0, 2).map((c) => /ends .*?(?= ?This one)/.exec(text(c))![0]);
  assert.match(text(row), /in 40 min/);
  assert.deepEqual(cands(), ['ends in 50 min', 'ends in 20 min']);
  await r.clock.advance(30 * MIN);
  assert.match(text(row), /in 10 min/);
  assert.deepEqual([state.getAttribute('data-s'), text(state)], ['running', 'Running']);
  assert.deepEqual(cands(), ['ends in 20 min', 'ends now']);
  await r.clock.advance(15 * MIN);
  assert.match(text(row), /—/);
  assert.equal(state.getAttribute('data-s'), 'ready');
  assert.notEqual(text(state), 'Running');
  assert.ok(one(r.root, 'carried-row') === row, 'the same row');
  assert.deepEqual(r.asked, before);
});

test('Slots: the time to the next free slot counts down and turns into the next state by itself', async () => {
  const clock = new FakeClock(T0);
  const job = (jobId: number, endAt: number): unknown => ({ jobId, activity: 1, blueprintTypeId: 100, productTypeId: 1, runs: 1, status: 'active', startAt: T0 - HOUR, endAt, installerId: 91,
    facilityId: 1, placeId: 1000, holder: 'char', ownerKey: '91', installedByCountedCharacter: true });
  const view = slotsView({ characters: [{ id: 91, name: 'Pilot' }], slots: undefined, rows: [job(1, T0 + 90 * MIN), job(2, T0 + 30 * MIN)], nowMs: T0 } as unknown as SlotsDeps) as unknown as El[];
  const root = box(...view);
  const stop = tick(root, clock);
  const next = byT(root, 'slot-next').find((e) => text(e).startsWith('next job'))!;
  assert.equal(text(next), 'next job ends in 30 min');
  await clock.advance(10 * MIN);
  assert.equal(text(next), 'next job ends in 20 min');
  await clock.advance(30 * MIN);
  assert.equal(text(next), 'next job ends in 50 min', 'the first job ended: the next one counts');
  await clock.advance(HOUR);
  assert.equal(text(next), 'Ready to deliver');
  stop();
});

test('the tick is under a minute, so no age is behind by more than the unit it is told in', () => { assert.ok(AGES_MS < MIN); });
