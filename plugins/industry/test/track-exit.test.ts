// The spec's Track exit scenarios through the plugin runner: the oracle's track-start-gap, track-delivered-gap,
// track-ambiguous and track-reservation-input cases, stored in a real Store over FakeStorage, read from FakeAssets and run on the real
// engine. Each answer must equal the native engine's answer to the same request line, byte for byte as JSON; every other expected
// value comes from those answers, never a constant. The privacy test runs the four again with sentinel values in the fakes and checks
// that none of them reaches storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets, stockRow } from './fakes/assets.js';
import { engineHelper, oracle, oracleAssets, oracleLine, oracleProject, ORACLE_ID } from './fakes/oracle.js';
import type { Helper, Oracle } from './fakes/oracle.js';
import { createAssetsSource } from '../src/assets/client.js';
import type { JobRow } from '../src/assets/types.js';
import { Store } from '../src/store/store.js';
import type { Fact, FactKind, StockClaim } from '../src/store/schema.js';
import { createUuid7 } from '../src/store/uuid7.js';
import { markStep } from '../src/track/facts.js';
import { createRunner } from '../src/track/runner.js';
import type { Runner, RunnerLive } from '../src/track/runner.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';
import type { TrackInput } from '../src/track/input.js';

const CASES = ['track-start-gap', 'track-delivered-gap', 'track-ambiguous', 'track-reservation-input'] as const;
type CaseId = typeof CASES[number];
/** The project that holds the reservation in track-reservation-input; it runs first. */
const HOLDER = '01900000-0000-7000-8000-0000000000b1';

interface TrackJob { id: string; state: string; reason?: string; esiJobId?: number; linkedBy?: string; short?: { typeId: number; quantity: number }[] }
interface Answer { claimsOpen: StockClaim[]; jobs: TrackJob[]; record: { kind: string; jobKey: string; esiJobId: number; at: number }[]; ask: { jobKey: string; reason: string; candidates: number[] }[] }
interface CaseRun { o: Oracle; store: Store; storage: FakeStorage; runner: Runner; sent: TrackInput[] }

/** Changes the fakes of one case before the run (the privacy test's sentinels). */
interface Seed { stock?: (place: number, type: number, q: number) => number; jobs?: (rows: JobRow[]) => JobRow[]; live?: Partial<RunnerLive> }

const recording = (client: RebaselineClient, sent: TrackInput[]): RebaselineClient => ({
  plan: (p) => client.plan(p), recipe: (p) => client.recipe(p), search: (p) => client.search(p),
  track: (params) => { sent.push(structuredClone(params) as TrackInput); return client.track(params); },
});

/** The case's own facts as stored facts (new UUIDv7 ids, `at` in ISO). */
const caseFacts = (o: Oracle): Fact[] => {
  const newId = createUuid7({ now: () => o.now });
  return (o.facts ?? []).map((f) => {
    const w = f as { at: number; kind: FactKind; jobKey?: string; esiJobId?: number };
    const fact: Fact = { id: newId(), at: new Date(w.at).toISOString(), kind: w.kind };
    if (w.jobKey !== undefined) fact.jobKey = w.jobKey;
    if (w.esiJobId !== undefined) fact.esiJobId = w.esiJobId;
    return fact;
  });
};

/**
 * One case through the runner. track-reservation-input is the case project behind a reserving project (HOLDER, first in priority)
 * whose basis claims exactly the case's `reservedElsewhere`, on a live stock of the case's snapshot plus that reservation.
 */
async function runCase(h: Helper, id: CaseId, client: RebaselineClient, seed: Seed = {}): Promise<CaseRun> {
  const o = oracle(h, id);
  const storage = new FakeStorage();
  const store = await Store.open(storage, { now: () => o.now });
  await oracleProject(store, o);
  const facts = caseFacts(o);
  if (facts.length > 0) await store.appendFacts(ORACLE_ID, facts);
  const fake: FakeAssets = oracleAssets(o);
  const reserved = (o as Oracle & { reservedElsewhere?: Record<string, Record<string, number>> }).reservedElsewhere;
  if (reserved !== undefined) {
    const claims: StockClaim[] = Object.entries(reserved).flatMap(([place, types]) =>
      Object.entries(types).map(([type, q]) => ({ place: Number(place), typeId: Number(type), quantity: q })));
    const { skills: _skills, ...stored } = structuredClone(o.input);
    const holder = { ...o, revision: { ...o.revision, basis: { ...o.revision.basis, claims } } };
    await oracleProject(store, holder, HOLDER, {}, { ...stored, reserve: { ...(stored.reserve as object | undefined), reserve: true } });
    await store.setSettings({ ...store.getSettings(), priority: [HOLDER, ORACLE_ID] });
    for (const c of claims) {
      const at = fake.stock.findIndex((r) => r.placeId === c.place && r.typeId === c.typeId);
      if (at < 0) fake.stock.push(stockRow(c.typeId, c.place, c.quantity));
      else fake.stock[at] = { ...fake.stock[at]!, quantity: fake.stock[at]!.quantity + c.quantity };
    }
  }
  if (seed.stock !== undefined) { const f = seed.stock; fake.stock = fake.stock.map((r) => ({ ...r, quantity: f(r.placeId, r.typeId, r.quantity) })); }
  if (seed.jobs !== undefined) fake.jobs = seed.jobs(fake.jobs);
  const sent: TrackInput[] = [];
  const runner = createRunner({
    store, client: recording(client, sent), assets: createAssetsSource({ call: fake.call }),
    live: () => Promise.resolve({ skills: o.input.skills, ...seed.live }), clock: { now: () => o.now },
  });
  const report = await runner.runOnce();
  for (const p of report.projects) assert.ok(p.ok, `${id}: ${JSON.stringify(p)}`);
  return { o, store, storage, runner, sent };
}

const answerOf = (run: CaseRun): Answer => {
  const p = run.runner.latest(ORACLE_ID);
  assert.ok(p?.ok, JSON.stringify(p));
  return p.result as Answer;
};

let nativeCache: Map<string, string> | null = null;
/** The native engine's answers to the four request lines, as the JSON text of each `result` (built once per file). */
function native(h: Helper): Map<string, string> {
  if (nativeCache === null) {
    const lines = CASES.map((id) => oracleLine(h, id));
    const out = h.nativeAnswers(lines) as string[];
    assert.equal(out.length, lines.length);
    nativeCache = new Map(out.map((l, i) => {
      const a = JSON.parse(l) as { ok: boolean; result: unknown };
      assert.equal(a.ok, true, `${CASES[i]}: ${l.slice(0, 200)}`);
      return [CASES[i]!, JSON.stringify(a.result)];
    }));
  }
  return nativeCache;
}

async function withEngine(t: { skip(m: string): void }, fn: (h: Helper, client: RebaselineClient) => Promise<void>): Promise<void> {
  const h = await engineHelper();
  const missing = h.missingData() || h.missingDist() || h.missingSde();
  if (missing) { t.skip(`the native engine cannot run here: ${missing}`); return; }
  const { client } = await h.realClient();
  try { await fn(h, client); } finally { client.dispose(); }
}

/** The runner's answer equals the native one; on a difference the message names the first byte that differs. */
function equalsNative(h: Helper, id: CaseId, run: CaseRun): Answer {
  const got = JSON.stringify(answerOf(run));
  const want = native(h).get(id)!;
  let at = 0;
  while (at < got.length && got[at] === want[at]) at++;
  assert.ok(got === want, `${id}: the runner's answer differs from native at byte ${at}: ${got.slice(Math.max(0, at - 80), at + 80)} | ${want.slice(Math.max(0, at - 80), at + 80)}`);
  return JSON.parse(want) as Answer;
}

const JOB = (a: Answer, key: string): TrackJob => {
  const j = a.jobs.find((x) => x.id === key);
  assert.ok(j !== undefined, `no job ${key}`);
  return j;
};

test('exit: a started gap (track-start-gap) equals native; the started job is running and, started after the read, keeps its inputs in claimsOpen', { timeout: 1_500_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    const run = await runCase(h, 'track-start-gap', client);
    const a = equalsNative(h, 'track-start-gap', run);
    const linked = run.o.facts!.map((f) => f as { jobKey: string; esiJobId: number });
    const job = JOB(a, linked[0]!.jobKey);
    assert.equal(job.state, 'running');
    assert.equal(job.esiJobId, linked[0]!.esiJobId);
    // The job's inputs: what the same job is short of in track-reservation-input, where nothing has started.
    const reserve = JSON.parse(native(h).get('track-reservation-input')!) as Answer;
    const inputs = new Set((JOB(reserve, job.id).short ?? []).map((s) => s.typeId));
    assert.ok(inputs.size > 0);
    const claimed = new Set((run.o.revision.basis?.claims ?? []).map((c) => c.typeId));
    assert.ok([...inputs].some((type) => claimed.has(type)), 'the basis claims some of its inputs');
    // Engine 2.3.0: the job started after the stock read, which still shows its inputs, so they stay open
    // claims and a lower project does not see them free. 2.2.0 dropped them from claimsOpen here.
    const open = new Set(a.claimsOpen.map((c) => c.typeId));
    assert.deepEqual([...inputs].filter((type) => claimed.has(type) && !open.has(type)), [], 'a job started after the read keeps its inputs claimed');
    assert.ok(a.claimsOpen.length > 0 && a.claimsOpen.length <= claimed.size, 'the claims stay open');
  });
});

test('exit: a delivered gap (track-delivered-gap) equals native; the job is delivered and its delivered_seen record is stored', { timeout: 1_500_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    const run = await runCase(h, 'track-delivered-gap', client);
    const a = equalsNative(h, 'track-delivered-gap', run);
    const key = (run.o.facts![0] as { jobKey: string }).jobKey;
    assert.equal(JOB(a, key).state, 'delivered');
    const seen = a.record.filter((r) => r.kind === 'delivered_seen');
    assert.equal(seen.length, 1);
    const stored = run.store.getFacts(ORACLE_ID).filter((f) => f.kind === 'delivered_seen');
    assert.deepEqual(stored.map((f) => [f.jobKey, f.esiJobId, f.at]), seen.map((r) => [r.jobKey, r.esiJobId, new Date(r.at).toISOString()]));
    assert.equal(run.store.getFacts(ORACLE_ID).length, caseFacts(run.o).length + a.record.length, 'one fact per record, nothing else');
  });
});

test('exit: an ambiguous match (track-ambiguous) equals native; one several-ask with two ascending candidates, cleared by an answer', { timeout: 1_500_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    const run = await runCase(h, 'track-ambiguous', client);
    const a = equalsNative(h, 'track-ambiguous', run);
    assert.equal(a.ask.length, 1);
    const ask = a.ask[0]!;
    assert.equal(ask.reason, 'several');
    assert.equal(ask.candidates.length, 2);
    assert.ok(ask.candidates[0]! < ask.candidates[1]!, 'ascending');
    assert.deepEqual(run.runner.asks(ORACLE_ID), a.ask);
    await run.runner.answer(ORACLE_ID, ask.jobKey, ask.candidates[0]!);
    assert.deepEqual(run.runner.asks(ORACLE_ID), []);
    await run.runner.runOnce();
    const after = answerOf(run);
    assert.deepEqual(after.ask, [], 'the engine asks no more');
    assert.equal(JOB(after, ask.jobKey).esiJobId, ask.candidates[0]);
    assert.equal(JOB(after, ask.jobKey).linkedBy, 'fact');
  });
});

test('exit: a reservation shortfall (track-reservation-input) equals native behind a reserving project', { timeout: 1_500_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    const run = await runCase(h, 'track-reservation-input', client);
    // Each project sends two Track inputs: the run's, then the one its live plan (the card's finish) reads the re-plan base from.
    assert.equal(run.sent.length, 4, 'the holder, then the case');
    assert.deepEqual(run.sent[3], run.sent[2], 'the live plan tracks the run\'s own input');
    const params = JSON.parse(oracleLine(h, 'track-reservation-input')) as { params: { reservedElsewhere: unknown; snapshots: { stock: unknown } } };
    assert.equal(JSON.stringify(run.sent[2]!.reservedElsewhere), JSON.stringify(params.params.reservedElsewhere), 'the holder\'s claims go out as reservedElsewhere');
    assert.equal(JSON.stringify(run.sent[2]!.snapshots.stock), JSON.stringify(params.params.snapshots.stock), 'the case sees the stock less the reservation');
    const a = equalsNative(h, 'track-reservation-input', run);
    assert.ok(a.jobs.some((j) => j.state === 'blocked' && j.reason === 'reserved_elsewhere'), JSON.stringify(a.jobs));
    for (const [place, types] of Object.entries(params.params.reservedElsewhere as Record<string, Record<string, number>>)) {
      for (const type of Object.keys(types)) {
        assert.deepEqual(run.runner.reservedBy(ORACLE_ID, Number(place), Number(type)), [HOLDER]);
        assert.deepEqual(run.runner.reservedBy(HOLDER, Number(place), Number(type)), [], 'the holder is not reserved against by itself');
      }
    }
  });
});

// Privacy: sentinels no plan or engine value can equal: every stock line holds a unique quantity from 912_345_001, every job row an
// owner key and an install time from the sentinel range, and the live sources an own price. After the four cases run, with the
// ambiguous ask answered, no stored value holds any of them, no stored key names a skill or a price, and every fact the runner wrote
// carries no job row field but `esiJobId`.
const STOCK_SENTINEL = 912_345_001;
const OWNER_SENTINEL = 'owner-sentinel-5c1d';
const PRICE_SENTINEL = '987654321987';
/** Keys only a Skills value or a price snapshot has (`industry`, `reactions` and `science` also name Plan options and slot pools). */
const SKILL_KEYS = ['skills', 'levels', 'advancedIndustry', 'metallurgy'];
const PRICE_KEYS = ['prices', 'ownPrices', 'adjustedPrices'];
const FACT_KEYS = new Set(['id', 'at', 'kind', 'jobKey', 'nodeKey', 'step', 'quantity', 'esiJobId', 'ref', 'note']);

function walk(v: unknown, path: string, visit: (path: string, key: string | null, v: unknown) => void, key: string | null = null): void {
  visit(path, key, v);
  if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, visit));
  else if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`, visit, k);
}

test('privacy: after the four cases no stored value holds a stock quantity, a job row field but esiJobId, a skill or a price', { timeout: 1_500_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    let next = STOCK_SENTINEL;
    const stockSeen = new Set<number>();
    const jobSeen = new Set<number>();
    const seed: Seed = {
      stock: () => { stockSeen.add(next); return next++; },
      jobs: (rows) => rows.map((r) => {
        const startAt = (r.startAt ?? 0) + 7; jobSeen.add(startAt);
        return { ...r, ownerKey: OWNER_SENTINEL, startAt };
      }),
      live: { ownPrices: { 34: PRICE_SENTINEL } },
    };
    const runs: CaseRun[] = [];
    for (const id of CASES) runs.push(await runCase(h, id, client, seed));
    const amb = runs[2]!;
    const ask = amb.runner.asks(ORACLE_ID)[0]!;
    await amb.runner.answer(ORACLE_ID, ask.jobKey, ask.candidates[1]!);
    await amb.runner.runOnce();
    assert.ok(stockSeen.size > 0 && jobSeen.size > 0);

    const leaks: string[] = [];
    for (const [i, run] of runs.entries()) {
      const before = new Set(caseFacts(run.o).map((f) => f.at));
      for (const k of await run.storage.keys()) {
        walk(run.storage.peek(k), `${CASES[i]}:${k}`, (path, key, v) => {
          if (typeof v === 'number' && (stockSeen.has(v) || jobSeen.has(v))) leaks.push(`${path} = ${v}`);
          if (typeof v === 'string' && (v.includes(OWNER_SENTINEL) || v.includes(PRICE_SENTINEL) || [...stockSeen, ...jobSeen].some((n) => v.includes(String(n))))) {
            leaks.push(`${path} holds a sentinel`);
          }
          if (key !== null && (SKILL_KEYS.includes(key) || PRICE_KEYS.includes(key))) leaks.push(`${path} is a skill or price key`);
        });
      }
      for (const f of run.store.getFacts(ORACLE_ID)) {
        const extra = Object.keys(f).filter((k) => !FACT_KEYS.has(k));
        if (extra.length > 0) leaks.push(`${CASES[i]}: a fact holds ${extra.join(',')}`);
        if (!before.has(f.at) && f.quantity !== undefined) leaks.push(`${CASES[i]}: a written fact holds a quantity`);
      }
    }
    assert.deepEqual(leaks, []);
    const written = runs.flatMap((r) => r.store.getFacts(ORACLE_ID)).length - runs.flatMap((r) => caseFacts(r.o)).length;
    assert.ok(written >= 2, 'the runner wrote facts (a delivered_seen record and an answered ask) for the check to look at');
  });
});

test('exit: an untouched buy or haul step of the real answer is in steps with its step key, so markStep accepts it the way the Build view reads it', { timeout: 1_500_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    for (const id of CASES) {
      const run = await runCase(h, id, client);
      const r = run.runner.latest(ORACLE_ID);
      assert.ok(r?.ok);
      // the Build view's own read of the known keys (src/ui/build.ts write())
      const steps = (r.result as { steps?: { kind: string; step?: unknown; state: string }[] }).steps ?? [];
      const known = steps.map((x) => x.step).filter((x): x is string => typeof x === 'string');
      const manual = steps.filter((x) => x.kind === 'buy' || x.kind === 'haul');
      assert.ok(manual.length > 0, `${id}: the answer lists its buy or haul steps`);
      assert.ok(manual.every((x) => typeof x.step === 'string' && x.state === 'planned'), `${id}: an untouched step has a key and is planned`);
      const fact = await markStep(run.store, ORACLE_ID, known, 'step_done_manual', manual[0]!.step as string, run.o.now);
      assert.equal(fact.step, manual[0]!.step);
      await assert.rejects(markStep(run.store, ORACLE_ID, known, 'step_skipped', 'buy:0', run.o.now), /not a step of the current plan/);
    }
  });
});
