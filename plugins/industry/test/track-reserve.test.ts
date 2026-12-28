// Reservations across projects on the real engine: two copies of the oracle's track-reservation-input
// project (one Fermionic job) on one stock that holds exactly the basis claims. A reserving project takes its open claims out of the
// stock every later project sees; the later one is blocked with the engine's `reserved_elsewhere`, and `reservedBy` names who holds
// the line. Every expected number comes from the engine's own answer, never a constant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeStorage } from './fakes/storage.js';
import { FakeAssets, stockRow } from './fakes/assets.js';
import { engineHelper, jobRows, oracle, oracleProject } from './fakes/oracle.js';
import type { Helper, Oracle } from './fakes/oracle.js';
import { createAssetsSource } from '../src/assets/client.js';
import { Store } from '../src/store/store.js';
import type { StockClaim } from '../src/store/schema.js';
import { createRunner } from '../src/track/runner.js';
import type { Runner } from '../src/track/runner.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';
import type { TrackInput } from '../src/track/input.js';
import { addClaims, emptyReserved, reservedBy } from '../src/track/reserve.js';

const ONE = '01900000-0000-7000-8000-0000000000a1';
const TWO = '01900000-0000-7000-8000-0000000000a2';

interface TrackJob { id: string; state: string; reason?: string; short?: { typeId: number; quantity: number }[] }
interface Answer { claimsOpen: StockClaim[]; jobs: TrackJob[] }

/** Two projects of the case, `reserve` set per project, the stock holding every basis claim once, and the engine's inputs by call. */
async function twoProjects(o: Oracle, client: RebaselineClient, reserve: Record<string, boolean>, priority?: string[]): Promise<{ runner: Runner; fake: FakeAssets; sent: TrackInput[]; live: Record<number, Record<number, number>> }> {
  const store = await Store.open(new FakeStorage(), { now: () => o.now });
  const { skills: _skills, ...stored } = structuredClone(o.input);
  for (const id of [ONE, TWO]) {
    await oracleProject(store, o, id, {}, { ...stored, reserve: { ...(stored.reserve as object | undefined), reserve: reserve[id] === true } });
  }
  if (priority !== undefined) await store.setSettings({ ...store.getSettings(), priority });
  const live: Record<number, Record<number, number>> = {};
  for (const c of o.revision.basis?.claims ?? []) (live[c.place] ??= {})[c.typeId] = (live[c.place]?.[c.typeId] ?? 0) + c.quantity;
  const fake = new FakeAssets();
  fake.asOf = o.now;
  fake.stock = Object.entries(live).flatMap(([place, types]) => Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), q)));
  fake.jobs = jobRows(o);
  const sent: TrackInput[] = [];
  const recording: RebaselineClient = {
    plan: (p) => client.plan(p), recipe: (p) => client.recipe(p), search: (p) => client.search(p),
    track: (params) => { sent.push(structuredClone(params) as TrackInput); return client.track(params); },
  };
  const runner = createRunner({
    store, client: recording, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: o.input.skills }), clock: { now: () => o.now },
  });
  return { runner, fake, sent, live };
}

async function withEngine(t: { skip(m: string): void }, fn: (h: Helper, client: RebaselineClient) => Promise<void>): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try { await fn(h, client); } finally { client.dispose(); }
}

const answerOf = async (runner: Runner, id: string): Promise<Answer> => {
  const p = runner.latest(id);
  assert.ok(p?.ok, JSON.stringify(p));
  return p.result as Answer;
};
const stockOf = (input: TrackInput): Record<number, Record<number, number>> => structuredClone(input.snapshots.stock ?? {});
/** The jobs the engine blocks because an earlier project reserved their inputs. */
const heldElsewhere = (a: Answer): string[] => a.jobs.filter((j) => j.state === 'blocked' && j.reason === 'reserved_elsewhere').map((j) => j.id);
const jobsText = (a: Answer): string => JSON.stringify(a.jobs);

test('reserve: the first project reserves its open claims; the second sees the stock less them and is blocked as reserved elsewhere', { timeout: 900_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    const o = oracle(h, 'track-reservation-input');
    const { runner, fake, sent, live } = await twoProjects(o, client, { [ONE]: true }, [ONE, TWO]);
    const report = await runner.runOnce();
    assert.deepEqual(report.projects.map((p) => [p.id, p.ok]), [[ONE, true], [TWO, true]]);
    // Each project sends two Track inputs: the run's, then the one its live plan (the card's finish) reads the re-plan base from.
    assert.equal(sent.length, 4);
    assert.deepEqual(sent[1], sent[0], 'the live plan of the first tracks the run\'s own input');
    assert.deepEqual(sent[3], sent[2], 'and so does the second one\'s, less the same reservations');
    const one = await answerOf(runner, ONE);
    const two = await answerOf(runner, TWO);
    assert.ok(one.claimsOpen.length > 0, 'the first project has open claims');

    assert.deepEqual(stockOf(sent[0]!), live, 'the first project sees the whole stock');
    assert.equal(sent[0]!.reservedElsewhere, undefined, 'nothing is reserved before the first project');
    const expected = structuredClone(live);
    for (const c of one.claimsOpen) expected[c.place]![c.typeId] = Math.max(0, live[c.place]![c.typeId]! - c.quantity);
    assert.deepEqual(stockOf(sent[2]!), expected, 'the second sees the stock less the first one\'s open claims');
    const wire: Record<number, Record<number, number>> = {};
    for (const c of one.claimsOpen) (wire[c.place] ??= {})[c.typeId] = (wire[c.place]?.[c.typeId] ?? 0) + c.quantity;
    assert.deepEqual(sent[2]!.reservedElsewhere, wire, 'the engine is told what the first one reserved');

    assert.deepEqual(heldElsewhere(one), [], 'the first project is not held by a reservation');
    assert.ok(heldElsewhere(two).length > 0, jobsText(two));
    for (const c of one.claimsOpen) assert.deepEqual(runner.reservedBy(TWO, c.place, c.typeId), [ONE]);
    for (const c of one.claimsOpen) assert.deepEqual(runner.reservedBy(ONE, c.place, c.typeId), [], 'a project is never reserved against by itself');
    assert.deepEqual(runner.reservedBy(TWO, 1, 34), [], 'an unreserved line names nobody');

    fake.readFails = true;
    await runner.runOnce();
    const c = one.claimsOpen[0]!;
    assert.deepEqual(runner.reservedBy(TWO, c.place, c.typeId), [ONE], 'a failed read keeps the last run\'s reservations, as its answers are kept stale');
  });
});

test('reserve: with reserve off nobody reserves; swapping settings.priority swaps who is short; each names only the projects above it', { timeout: 900_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    const o = oracle(h, 'track-reservation-input');

    const off = await twoProjects(o, client, {}, [ONE, TWO]);
    await off.runner.runOnce();
    assert.deepEqual(stockOf(off.sent[2]!), off.live, 'reserve off: the second sees the whole stock');
    assert.equal(off.sent[2]!.reservedElsewhere, undefined);
    assert.equal(jobsText(await answerOf(off.runner, TWO)), jobsText(await answerOf(off.runner, ONE)), 'both see the same stock and get the same jobs');
    assert.deepEqual(heldElsewhere(await answerOf(off.runner, TWO)), []);
    const claim = (await answerOf(off.runner, ONE)).claimsOpen[0]!;
    assert.deepEqual(off.runner.reservedBy(TWO, claim.place, claim.typeId), []);

    const swapped = await twoProjects(o, client, { [ONE]: true, [TWO]: true }, [TWO, ONE]);
    await swapped.runner.runOnce();
    assert.deepEqual(heldElsewhere(await answerOf(swapped.runner, TWO)), [], 'first in priority: not short');
    assert.ok(heldElsewhere(await answerOf(swapped.runner, ONE)).length > 0, 'second in priority: short');
    assert.deepEqual(swapped.runner.reservedBy(ONE, claim.place, claim.typeId), [TWO], 'the project above, the one its Track saw');
    assert.deepEqual(swapped.runner.reservedBy(TWO, claim.place, claim.typeId), [], 'never itself or a lower project');
  });
});

test('reserve: reservedBy lists each reserving project once, in the order they reserved', () => {
  const P = 1040000000001;
  let r = emptyReserved();
  r = addClaims(r, [{ place: P, typeId: 34, quantity: 5 }, { place: P, typeId: 34, quantity: 2 }], 'a');
  r = addClaims(r, [{ place: P, typeId: 34, quantity: 1 }, { place: P, typeId: 35, quantity: 0 }], 'b');
  assert.deepEqual(reservedBy(r, P, 34), ['a', 'b']);
  assert.deepEqual(reservedBy(r, P, 35), [], 'a zero claim reserves nothing');
  assert.deepEqual(reservedBy(r, P + 1, 34), []);
});
