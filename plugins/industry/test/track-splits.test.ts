// A Track re-plan keeps the revision's stored `splits` only while the longest job (the cap) is unchanged (last
// bullet). On a cap change, in either direction, the stored splits are dropped before pass 1 and derived again; a stored key whose node the
// input now buys or takes from stock is dropped too. The engine is the real one; a spy around it records each Plan call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeStorage } from './fakes/storage.js';
import { stockRow } from './fakes/assets.js';
import { Store } from '../src/store/store.js';
import type { ProjectEntry, Revision } from '../src/store/schema.js';
import { inputsHash } from '../src/plan/canonical.js';
import type { Skills } from '../src/plan/skills.js';
import type { JobRow } from '../src/assets/types.js';
import type { TrackLive } from '../src/track/input.js';
import { rebaseline } from '../src/track/rebaseline.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';
import { planLive, planReplan, replanBase } from '../src/track/replan.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Helper = any;
const helper = async (): Promise<Helper> => import(pathToFileURL(ENGINE_HELPER).href);

const ID = '01900000-0000-7000-8000-0000000000f1';
const CREATED = 1_800_000_000_000;

type OracleJob = Omit<JobRow, 'holder'> & { holder: 'character' | 'corporation' };
interface Oracle {
  input: Record<string, unknown> & { skills: Skills };
  snapshots: { stock: Record<string, Record<string, number>> };
  jobs: OracleJob[];
  now: number;
  revision: { rev: number; createdAt: number; basis?: { claims: unknown[]; carried?: Record<string, number>; frozen: Record<string, unknown> } };
}

function oracle(h: Helper, id = 'track-fermionic'): Oracle {
  const line = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith(`{"id":"${id}"`))!;
  return (JSON.parse(line) as { params: Oracle }).params;
}

/** The live sources of the oracle case, with `extra` units added per place and type. */
function liveOf(o: Oracle, extra: Record<number, Record<number, number>> = {}): TrackLive {
  const st = structuredClone(o.snapshots.stock);
  for (const [p, types] of Object.entries(extra)) for (const [k, q] of Object.entries(types)) { st[p] ??= {}; st[p][k] = (st[p][k] ?? 0) + q; }
  const stock = Object.entries(st).flatMap(([place, types]) => Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), q)));
  const jobs: JobRow[] = o.jobs.map((j) => ({ ...j, holder: j.holder === 'corporation' ? 'corp' : 'char' } as JobRow));
  return { now: o.now, skills: o.input.skills, stock, stockAsOf: o.now, jobs, jobsAsOf: o.now };
}

const entryOf = (name: string): ProjectEntry => ({
  id: ID, name, status: 'active', priority: 0, headRev: 1, createdAt: new Date(CREATED).toISOString(),
  summary: { derived: true, asOf: new Date(CREATED).toISOString(), stages: [], jobsTotal: 0 },
});

/** An early project (revision 1, no basis). */
async function m6Project(o: Oracle): Promise<{ store: Store; entry: ProjectEntry }> {
  const { skills: _skills, ...input } = structuredClone(o.input);
  const rev1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: CREATED, basis: null, sdeBuild: '3682781_20261110', engineVersion: '2.0.0',
    inputsHash: await inputsHash(input, null), input,
  };
  const store = await Store.open(new FakeStorage(), { now: () => o.now });
  const entry = entryOf('Fermionic');
  await store.createProject(entry, rev1);
  return { store, entry };
}

/** A project whose revision 1 is the oracle's own revision, basis included. */
async function basisProject(o: Oracle, name: string, extra: Partial<Revision> = {}): Promise<{ store: Store; entry: ProjectEntry; rev1: Revision }> {
  const { skills: _skills, ...input } = structuredClone(o.input);
  const b = o.revision.basis!;
  const basis = { claims: structuredClone(b.claims), carried: { ...(b.carried ?? {}) }, frozen: structuredClone(b.frozen) } as NonNullable<Revision['basis']>;
  const rev1: Revision = {
    id: ID, rev: 1, baseRev: null, createdAt: o.revision.createdAt, basis, sdeBuild: '3682781_20261110', engineVersion: '2.1.0',
    inputsHash: await inputsHash(input, basis), input, ...extra,
  };
  const store = await Store.open(new FakeStorage(), { now: () => o.now });
  const entry = { ...entryOf(name), createdAt: new Date(o.revision.createdAt).toISOString() };
  await store.createProject(entry, rev1);
  return { store, entry, rev1 };
}


const FLAGS = { thirtyDays: true, maxProductionLimit: true } as const;
const D1 = 86_400;
const D30 = 2_592_000;
/** The job limit's count before pass 1 (job-guard.ts): splitting off, no `splits` and no frozen base. It is not a pass of the plan. */
const isSizeProbe = (p: Record<string, unknown>): boolean => (p.split as { thirtyDays?: boolean } | undefined)?.thirtyDays === false && p.splits === undefined && p.frozen === undefined;
/** The real engine behind a client that records the params of every Plan call but the size probe. */
function spied(client: { plan(p: Record<string, unknown>): Promise<unknown>; track(p: unknown): Promise<unknown>; recipe: RebaselineClient["recipe"]; search: RebaselineClient["search"] }) {
  const calls: Record<string, unknown>[] = [];
  const spy: RebaselineClient = {
    plan: (p) => { if (!isSizeProbe(p)) calls.push(structuredClone(p)); return client.plan(p); },
    track: (p) => client.track(p), recipe: (p) => client.recipe(p), search: (p) => client.search(p),
  };
  return { spy, calls };
}
const splitsOf = (c: Record<string, unknown>): Record<string, { maxRuns: number }> | undefined => c.splits as Record<string, { maxRuns: number }> | undefined;
const assume = (longestJobS: number): Partial<Revision> => ({ assume: { longestJobS, fromSlots: false, slotLimits: {}, invention: { science1: 4, science2: 4, encryption: 3, fromSkills: false } } } as Partial<Revision>);

/** A basis project whose head carries `splits` and `decisions` on its input and `assume` at `capS` (none: the 30 d default). */
async function project(o: Oracle, capS: number | undefined, input: Record<string, unknown>) {
  Object.assign(o.input, input);
  return basisProject(o, 'Home', capS === undefined ? {} : assume(capS));
}
const STORED = { '17317:11': { ...FLAGS, maxRuns: 13 } };

test('a re-plan at an unchanged cap sends the stored splits in pass 1', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, D1, { splits: STORED });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: liveOf(o) });
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(splitsOf(calls[0]!)?.['17317:11']?.maxRuns, 13, 'pass 1 carries the stored split');
  } finally { client.dispose(); }
});

test('raising the longest job from 1 d to 30 d drops the stored splits', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, D1, { splits: STORED });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: liveOf(o) }, {}, { assume: { longestJobS: D30, fromSlots: false } });
    assert.ok(p.ok, JSON.stringify(p));
    assert.ok(calls.length >= 1);
    for (const c of calls) assert.equal(c.splits, undefined, 'no engine call carries splits');
    assert.equal(p.draft.rev.input.splits, undefined, 'the new revision stores none');
  } finally { client.dispose(); }
});

test('lowering the longest job from 30 d to 1 d re-derives the splits', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, undefined, { splits: { '17317:11': { ...FLAGS, maxRuns: 40 } } });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: liveOf(o) }, {}, { assume: { longestJobS: D1, fromSlots: false } });
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(calls[0]!.splits, undefined, 'pass 1 starts with none');
    assert.equal(splitsOf(calls[1]!)?.['17317:11']?.maxRuns, 13, 'pass 2 carries the maxRuns of the new cap');
    assert.deepEqual(p.draft.rev.input.splits, calls[calls.length - 1]!.splits);
  } finally { client.dispose(); }
});

for (const choice of ['buy', 'stock'] as const) {
  test(`a stored split on a node the re-plan now ${choice === 'buy' ? 'buys' : 'takes from stock'} is not sent`, { timeout: 900_000 }, async (t) => {
    const h = await helper();
    if (h.missingDist()) { t.skip('no engine dist'); return; }
    const o = oracle(h);
    const { store, entry } = await project(o, D1, {
      splits: { ...STORED, '16663:11': { ...FLAGS, maxRuns: 13 } }, decisions: { '17317:11': { choice, decidedBy: 'user' } },
    });
    const { client } = await h.realClient();
    const { spy, calls } = spied(client);
    try {
      const p = await planReplan(store, spy, entry, { ok: true, value: liveOf(o) });
      assert.ok(p.ok, JSON.stringify(p));
      assert.equal(splitsOf(calls[0]!)?.['17317:11'], undefined, 'the dropped node is not sent');
      assert.equal(splitsOf(calls[0]!)?.['16663:11']?.maxRuns, 13, 'a built node keeps its split');
      for (const c of calls) assert.equal(splitsOf(c)?.['17317:11'], undefined);
    } finally { client.dispose(); }
  });
}

test('planReplan stores the final splits in the new revision\'s input', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, D1, { splits: STORED });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: liveOf(o) });
    assert.ok(p.ok, JSON.stringify(p));
    assert.deepEqual(p.draft.rev.input.splits, calls[calls.length - 1]!.splits);
    assert.ok(p.draft.rev.input.splits !== undefined);
  } finally { client.dispose(); }
});

test('rebaseline sends the stored splits and stores the final ones in the new revision', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  Object.assign(o.input, { decisions: { '16663:11': { choice: 'buy', decidedBy: 'user' } } });
  o.input.splits = { ...STORED, '16663:11': { ...FLAGS, maxRuns: 13 } };
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const rb = await rebaseline(store, spy, entry, { ok: true, value: liveOf(o) });
    assert.ok(rb.ok && rb.rebased, JSON.stringify(rb));
    const onBase = calls.filter((c) => c.frozen !== undefined);
    assert.equal(splitsOf(onBase[0]!)?.['17317:11']?.maxRuns, 13, 'pass 1 on the base carries the stored split');
    assert.equal(splitsOf(onBase[0]!)?.['16663:11'], undefined, 'a bought node\'s split is dropped');
    assert.deepEqual(store.getRev(ID, 2)!.input.splits, onBase[onBase.length - 1]!.splits);
  } finally { client.dispose(); }
});

test('planLive sends the head\'s stored splits at an unchanged cap', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, D1, { splits: STORED });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const live = liveOf(o);
    const b = await replanBase(store, spy, entry, { ok: true, value: live });
    assert.ok(b.ok);
    calls.length = 0;
    await planLive(spy, b.base, live);
    assert.equal(splitsOf(calls[0]!)?.['17317:11']?.maxRuns, 13);
  } finally { client.dispose(); }
});

// ---- The Track spreads nodes over the pilots the head's own input names ----
const SK5: Skills = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5, levels: {} };
/** The live sources with the own skills of these characters read (signed in, skills read). */
const withChars = (o: Oracle, ids: number[]): TrackLive => ({ ...liveOf(o), charSkills: new Map(ids.map((id) => [id, SK5] as const)) });
const unitOf = (c: Record<string, unknown>): Record<string, { member: string; characterId: number }> | undefined => c.assignmentUnit as never;
/** A head that was spread over Pilot A (1) and, by a pin, Pilot B (2). */
const SPREAD = { assignmentUnit: { '17317:11': { member: 'Pilot A', characterId: 1 }, '99999:1': { member: 'Pilot B', characterId: 2 } }, assistPins: [{ target: '16663:11', characterId: 2 }] };

test('a re-plan spreads over the pilots the head names', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  // Pilot C (3) is named only by an assistPin on a target the plan does not have: no unit entry, no name.
  const { store, entry } = await project(o, undefined, { ...SPREAD, assistPins: [...SPREAD.assistPins, { target: '99998:1', characterId: 3 }] });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: withChars(o, [1, 2, 3]) });
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(unitOf(calls[0]!), undefined, 'pass 1 carries no assignmentUnit');
    assert.equal(calls.length, 2, 'the assignment alone runs pass 2');
    const sent = unitOf(calls[1]!)!;
    assert.ok(sent !== undefined && Object.keys(sent).length > 0, 'pass 2 carries the fresh assignment');
    const ids = new Set(Object.values(sent).map((u) => u.characterId));
    assert.ok([...ids].every((id) => id === 1 || id === 2 || id === 3));
    assert.ok(ids.has(1) && ids.has(2), 'Pilot A and Pilot B both get a node');
    for (const u of Object.values(sent)) assert.equal(u.member, u.characterId === 1 ? 'Pilot A' : u.characterId === 2 ? 'Pilot B' : 'Character 3', 'the stored member, else Character {id}');
    assert.deepEqual(p.draft.rev.input.assignmentUnit, sent, 'the new revision stores it');
  } finally { client.dispose(); }
});

test('a stored assignmentUnit is not sent in pass 1, and a signed-out pilot leaves the pool while two remain', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, undefined, {
    assignmentUnit: { '17317:11': { member: 'Pilot A', characterId: 1 }, '16663:11': { member: 'Pilot C', characterId: 3 }, '99999:1': { member: 'Pilot B', characterId: 2 } },
  });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: withChars(o, [1, 2]) });
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(unitOf(calls[0]!), undefined, 'pass 1 carries none');
    const stored = p.draft.rev.input.assignmentUnit as Record<string, { characterId: number }>;
    assert.ok(stored !== undefined && Object.keys(stored).length > 0);
    assert.ok(Object.values(stored).every((u) => u.characterId === 1 || u.characterId === 2), 'Pilot C left the pool');
  } finally { client.dispose(); }
});

test('with fewer than two pilots left the stored assignmentUnit is sent and kept unchanged', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, undefined, SPREAD);
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: withChars(o, [1]) });
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(calls.length, 1, 'no assignment pass runs');
    assert.deepEqual(unitOf(calls[0]!), SPREAD.assignmentUnit, 'pass 1 carries the stored assignmentUnit');
    assert.deepEqual(p.draft.rev.input.assignmentUnit, SPREAD.assignmentUnit, 'the new revision keeps it');
  } finally { client.dispose(); }
});

test('pass 1 keeps the stored split while the assignment arrives in pass 2', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, 7 * D1, { ...SPREAD, splits: STORED });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: withChars(o, [1, 2]) });
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(splitsOf(calls[0]!)?.['17317:11']?.maxRuns, 13, 'pass 1 carries the stored split');
    assert.equal(unitOf(calls[0]!), undefined, 'and no assignmentUnit');
    assert.ok(calls.length >= 2);
    assert.equal(splitsOf(calls[1]!)?.['17317:11']?.maxRuns, 13, 'pass 2 keeps the stored split');
    assert.ok(unitOf(calls[1]!) !== undefined && Object.keys(unitOf(calls[1]!)!).length > 0, 'and carries the assignmentUnit');
  } finally { client.dispose(); }
});

test('a project with no stored assignmentUnit is not spread in the Track', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  const { store, entry } = await project(o, undefined, { assistPins: [{ target: '17317:11', characterId: 1 }, { target: '16663:11', characterId: 2 }] });
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const p = await planReplan(store, spy, entry, { ok: true, value: withChars(o, [1, 2]) });
    assert.ok(p.ok, JSON.stringify(p));
    for (const c of calls) assert.equal(unitOf(c), undefined);
    assert.equal(p.draft.rev.input.assignmentUnit, undefined);
  } finally { client.dispose(); }
});

test('a spread head\'s rebaseline sends no assignmentUnit in pass 1 and stores the pass-2 one', { timeout: 900_000 }, async (t) => {
  const h = await helper();
  if (h.missingDist()) { t.skip('no engine dist'); return; }
  const o = oracle(h);
  Object.assign(o.input, SPREAD);
  o.jobs = [];
  const { store, entry } = await m6Project(o);
  const { client } = await h.realClient();
  const { spy, calls } = spied(client);
  try {
    const rb = await rebaseline(store, spy, entry, { ok: true, value: withChars(o, [1, 2]) });
    assert.ok(rb.ok && rb.rebased, JSON.stringify(rb));
    const onBase = calls.filter((c) => c.frozen !== undefined);
    assert.equal(unitOf(onBase[0]!), undefined, 'pass 1 carries no assignmentUnit');
    const sent = unitOf(onBase[onBase.length - 1]!)!;
    assert.ok(onBase.length >= 2 && sent !== undefined && Object.keys(sent).length > 0, 'pass 2 carries the fresh assignment');
    assert.deepEqual(store.getRev(ID, 2)!.input.assignmentUnit, sent, 'the new revision stores it');
  } finally { client.dispose(); }
});
