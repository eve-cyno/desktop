// The engine oracle's track-* cases (eve-cyno-data cmd/industry-wasm/testdata/requests.ndjson at the engine pin) as a plugin project:
// the case's revision and input in a real Store over FakeStorage, its stock and job rows in FakeAssets, its skills as the live source,
// and the runner over the real engine client.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeStorage } from './storage.js';
import { FakeAssets, stockRow } from './assets.js';
import { createAssetsSource } from '../../src/assets/client.js';
import type { JobRow } from '../../src/assets/types.js';
import { Store } from '../../src/store/store.js';
import type { ProjectEntry, Revision } from '../../src/store/schema.js';
import { inputsHash } from '../../src/plan/canonical.js';
import type { Skills } from '../../src/plan/skills.js';
import { createRunner } from '../../src/track/runner.js';
import type { Runner } from '../../src/track/runner.js';
import type { RebaselineClient } from '../../src/track/rebaseline.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ENGINE_HELPER = join(HERE, '..', '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Helper = any;
export const engineHelper = async (): Promise<Helper> => import(pathToFileURL(ENGINE_HELPER).href);

export const ORACLE_ID = '01900000-0000-7000-8000-0000000000e1';

type OracleJob = Omit<JobRow, 'holder' | 'licensedRuns'> & { holder: 'character' | 'corporation'; licensedRuns?: number | null };
export interface Oracle {
  input: Record<string, unknown> & { skills: Skills };
  revision: { rev: number; createdAt: number; basis: Partial<NonNullable<Revision['basis']>> | null };
  snapshots: { stock: Record<string, Record<string, number>> };
  jobs?: OracleJob[];
  facts?: unknown[];
  now: number;
  stockAsOf: number;
  jobsAsOf: number;
}

/** The request line of a case, as sent to the engine. */
export function oracleLine(h: Helper, id: string): string {
  const line = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith(`{"id":"${id}"`));
  if (line === undefined) throw new Error(`no oracle case ${id}`);
  return line;
}
export const oracle = (h: Helper, id: string): Oracle => (JSON.parse(oracleLine(h, id)) as { params: Oracle }).params;

/** The case's job rows as Assets answers them (holder `char` or `corp`, `licensedRuns` null where the case leaves it out; none when it has no jobs). */
export const jobRows = (o: Oracle): JobRow[] => (o.jobs ?? []).map((j) => ({ ...j, licensedRuns: j.licensedRuns ?? null, holder: j.holder === 'corporation' ? 'corp' : 'char' } as JobRow));

/** The case's revision and input as a stored project (status active, created at the revision's createdAt). */
export async function oracleProject(store: Store, o: Oracle, id = ORACLE_ID, over: Partial<ProjectEntry> = {}, input?: Record<string, unknown>): Promise<Revision> {
  const { skills: _skills, ...stored } = structuredClone(o.input);
  const basis = o.revision.basis === null ? null : { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} }, ...structuredClone(o.revision.basis) } as Revision['basis'];
  const inp = input ?? stored;
  const rev: Revision = {
    id, rev: o.revision.rev, baseRev: null, createdAt: o.revision.createdAt, basis, sdeBuild: '3682781_20261110', engineVersion: '2.1.0',
    inputsHash: await inputsHash(inp, basis), input: inp,
  };
  const entry: ProjectEntry = {
    id, name: id.slice(-2), status: 'active', priority: 0, headRev: rev.rev, createdAt: new Date(o.revision.createdAt).toISOString(),
    summary: { derived: true, asOf: new Date(o.revision.createdAt).toISOString(), stages: [], jobsTotal: 0 }, ...over,
  };
  await store.createProject(entry, rev);
  return rev;
}

/** The case's live rows in a FakeAssets: every stock line in a hangar, the job rows, the stock and the jobs read at the case's times. */
export function oracleAssets(o: Oracle): FakeAssets {
  const fake = new FakeAssets();
  fake.asOf = o.now;
  fake.asOfBy = { stockAt: o.stockAsOf, jobs: o.jobsAsOf };
  fake.stock = Object.entries(o.snapshots.stock).flatMap(([place, types]) =>
    Object.entries(types).map(([type, q]) => stockRow(Number(type), Number(place), q)));
  fake.jobs = jobRows(o);
  return fake;
}

/** A runner over the real client on one oracle case: the Store, the fake Assets, the runner, the case's clock. */
export async function oracleRunner(o: Oracle, client: RebaselineClient, storage = new FakeStorage()): Promise<{ store: Store; fake: FakeAssets; runner: Runner; storage: FakeStorage }> {
  const store = await Store.open(storage, { now: () => o.now });
  await oracleProject(store, o);
  const fake = oracleAssets(o);
  const runner = createRunner({
    store, client, assets: createAssetsSource({ call: fake.call }), live: () => Promise.resolve({ skills: o.input.skills }), clock: { now: () => o.now },
  });
  return { store, fake, runner, storage };
}
