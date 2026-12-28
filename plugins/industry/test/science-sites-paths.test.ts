// The science selectors reach every engine Plan call (Create, Track) and are never stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeStorage } from './fakes/storage.js';
import { parseAnswer } from './fakes/engine.js';
import { goldenDraft, goldenLive, PROFILE_ID } from './fakes/plan-golden.js';
import { Store } from '../src/store/store.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDraft } from '../src/project/create.js';
import { liveInput, planOnBase } from '../src/track/replan.js';
import type { PlanClient } from '../src/plan/run.js';
import type { PlanInput } from '../src/plan/input.js';
import type { Snapshots } from '../src/plan/snapshots.js';
import type { LabelClient } from '../src/plan/labels.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLAN_FIXTURES = join(HERE, '..', '..', 'test', 'fixtures', 'plan');
const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
const SCI = ['activity:3', 'activity:4', 'activity:5', 'activity:8'];
const hasSci = (a: unknown): boolean => SCI.some((k) => k in ((a ?? {}) as object));

/** The wizard's draft input as the Where step leaves it: group picks only, no top-level manufacturing. */
function whereDraft(): CreateDraft {
  const g = goldenDraft();
  const input = structuredClone(g.input) as Record<string, unknown>;
  delete input.manufacturing;
  input.assign = { 'group:30': PROFILE_ID, 'group:913': PROFILE_ID };
  return { name: 'Avatar run', input, profiles: g.profiles };
}

test('Create: the engine call carries the science selectors and the stored revision 1 does not', async () => {
  const lines = readFileSync(join(PLAN_FIXTURES, 'native.ndjson'), 'utf8').split('\n').filter((l) => l !== '');
  const a = lines.map(parseAnswer).find((x) => x.id === 'plan-avatar');
  assert.ok(a?.ok === true, 'the fixture holds the plan-avatar answer');
  const calls: Record<string, unknown>[] = [];
  const client: PlanClient & LabelClient = {
    plan: (p) => { calls.push(p); const r = a.result as Record<string, unknown>; return Promise.resolve('frozen' in p ? { ...r, frozen: { attempts: {}, runCaps: {}, blueprints: {} } } : r); },
    recipe: ({ typeId }) => Promise.resolve({ name: `T${typeId}` }),
    search: () => Promise.resolve([]),
  };
  const now = Date.parse('2026-12-04T12:00:00Z');
  const store = await Store.open(new FakeStorage(), { now: () => now });
  const draft = whereDraft();
  const before = structuredClone(draft.input);
  const r = await createFromDraft(draft, { store, client, live: await goldenLive(), clock: { now: () => now } });
  assert.ok(r.ok && typeof r.id === 'string', `created: ${JSON.stringify(r)}`);
  const sent = calls[0]!.assign as Record<string, string>;
  assert.deepEqual(SCI.map((k) => sent[k]), Array(4).fill(PROFILE_ID), 'the engine call carries the science keys');
  assert.equal(hasSci(store.getRev(r.id, 1)!.input.assign), false, 'revision 1 holds no science key');
  assert.deepEqual(draft.input, before, 'the draft is not changed');
});

test('Track: planOnBase sends the science selectors; the stored head input and liveInput do not hold them', async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  if (h.missingDist() !== '') { t.skip('no engine dist'); return; }
  const line = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith('{"id":"track-fermionic"'))!;
  const o = (JSON.parse(line) as { params: { input: Record<string, unknown>; now: number } }).params;
  const input = structuredClone(o.input);
  delete input.manufacturing;
  input.assign = { 'group:1': 'Home' };
  const before = structuredClone(input);
  let params: Record<string, unknown> = {};
  const client = { plan: (p: Record<string, unknown>) => { params = p; return Promise.resolve({}); } } as unknown as PlanClient;
  const base = { stock: {}, stockPlaces: [0], wip: {}, rows: {}, facts: [] };
  const live = liveInput(input, 0, o.now) as PlanInput;
  const liveBefore = structuredClone(live);
  assert.equal(hasSci(live.assign), false, 'liveInput adds no science key');
  await planOnBase(client, live, { now: o.now, skills: o.input.skills as never }, {} as Snapshots, base);
  const sent = params.assign as Record<string, string>;
  assert.deepEqual(SCI.map((k) => sent[k]), Array(4).fill('Home'), 'the Track plan call carries the science keys');
  assert.deepEqual(input, before, 'the stored head input is not changed');
  assert.deepEqual(live, liveBefore, 'planOnBase does not change the live input it was given');
});
