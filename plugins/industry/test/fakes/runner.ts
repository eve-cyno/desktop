// The runner tests' fixtures: projects with a basis over one stock place, a stub engine client and a manual timer.
import assert from 'node:assert/strict';
import { FakeStorage } from './storage.js';
import { FakeAssets, stockRow } from './assets.js';
import { createAssetsSource } from '../../src/assets/client.js';
import { Store } from '../../src/store/store.js';
import type { Assume, ProjectEntry, ProjectStatus, Revision, StockClaim } from '../../src/store/schema.js';
import { inputsHash } from '../../src/plan/canonical.js';
import type { Skills } from '../../src/plan/skills.js';
import type { TrackInput } from '../../src/track/input.js';
import { createRunner } from '../../src/track/runner.js';
import type { RunnerLive, RunnerTimer } from '../../src/track/runner.js';
import type { RebaselineClient } from '../../src/track/rebaseline.js';

export const P = 1_040_000_000_001;
export const T0 = 1_764_849_600_000;
export const FAIL_TARGET = 9999;
export const SKILLS: Skills = { industry: 5, advancedIndustry: 5, reactions: 0, science: 0, research: 0, metallurgy: 0 };
export const pid = (n: number): string => `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
export const A = pid(0xa), B = pid(0xb), C = pid(0xc), D = pid(0xd);

export interface Spec { id: string; target?: number; claim?: number; status?: ProjectStatus; created: number; carried?: Record<string, number>; reserve?: boolean; place?: number; claimType?: number; input?: Record<string, unknown>; revCreated?: number; assume?: Assume }

export async function project(store: Store, s: Spec): Promise<void> {
  const input: Record<string, unknown> = { targets: [{ typeId: s.target ?? 1000, quantity: 1 }], stockPlaces: [s.place ?? P], reserve: { reserve: s.reserve ?? true }, ...s.input };
  const claims: StockClaim[] = s.claim === undefined ? [] : [{ typeId: s.claimType ?? 34, place: s.place ?? P, quantity: s.claim }];
  const rev: Revision = {
    id: s.id, rev: 1, baseRev: null, createdAt: s.revCreated ?? s.created, sdeBuild: '3682781_20261110', engineVersion: '2.1.0',
    basis: { claims, carried: s.carried ?? {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } } as Revision['basis'],
    inputsHash: await inputsHash(input, null), input,
    ...(s.assume === undefined ? {} : { assume: s.assume }),
  };
  const entry: ProjectEntry = {
    id: s.id, name: s.id.slice(-2), status: s.status ?? 'active', priority: 0, headRev: 1, createdAt: new Date(s.created).toISOString(),
    summary: { derived: true, asOf: new Date(s.created).toISOString(), stages: [], jobsTotal: 0 },
  };
  await store.createProject(entry, rev);
}

/** The stub engine: Plan names types 34 and 35, Track records its input, opens the basis claims and asks what `ask` gives; one target type fails. */
export function stub(
  records: (ti: TrackInput) => unknown[] = () => [], ask: (ti: TrackInput) => unknown[] = () => [], answer: (ti: TrackInput) => Record<string, unknown> = () => ({}),
): RebaselineClient & { tracked: Map<string, TrackInput>; plans: number; tracks: number } {
  const tracked = new Map<string, TrackInput>();
  const c = {
    tracked, plans: 0, tracks: 0,
    plan: (_p: unknown) => { c.plans++; return Promise.resolve({ nodes: [{ typeId: 34 }, { typeId: 35 }] }); },
    track: (p: unknown) => {
      c.tracks++;
      const ti = p as TrackInput;
      const target = (ti.input.targets as { typeId: number }[])[0]!.typeId;
      tracked.set(String(target), structuredClone(ti));
      if (target === FAIL_TARGET) return Promise.reject(new Error('engine said no'));
      return Promise.resolve({ claimsOpen: ti.revision.basis?.claims ?? [], plan: { jobs: [] }, jobs: [], record: records(ti), ask: ask(ti), ...answer(ti) });
    },
    recipe: () => Promise.reject(new Error('unused')),
    search: () => Promise.reject(new Error('unused')),
  };
  return c;
}

export function fakeTimer(): RunnerTimer & { pending: (() => void)[]; delays: number[]; fire(): void } {
  const t = {
    pending: [] as (() => void)[], delays: [] as number[],
    set(fn: () => void, ms: number) { t.pending.push(fn); t.delays.push(ms); return t.pending.length; },
    clear(_h: unknown) { t.pending.length = 0; },
    fire() { const fn = t.pending.shift(); assert.ok(fn !== undefined, 'a tick is pending'); fn(); },
  };
  return t;
}

export const settle = async (): Promise<void> => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };

export async function setup(specs: Spec[], o: {
  storage?: FakeStorage; records?: (ti: TrackInput) => unknown[]; ask?: (ti: TrackInput) => unknown[];
  answer?: (ti: TrackInput) => Record<string, unknown>; live?: () => Promise<RunnerLive>;
} = {}) {
  const store = await Store.open(o.storage ?? new FakeStorage(), { now: () => T0 });
  for (const s of specs) await project(store, s);
  const fake = new FakeAssets();
  fake.asOf = T0;
  fake.stock = [stockRow(34, P, 100), stockRow(35, P, 5)];
  const client = stub(o.records, o.ask, o.answer);
  const clock = { t: T0, now() { return clock.t; } };
  const timer = fakeTimer();
  const runner = createRunner({ store, client, assets: createAssetsSource({ call: fake.call }), live: o.live ?? (() => Promise.resolve({ skills: SKILLS })), clock, timer });
  return { store, fake, client, clock, timer, runner };
}

export const stockOf = (ti: TrackInput | undefined): number | undefined => (ti?.snapshots as { stock?: Record<number, Record<number, number>> } | undefined)?.stock?.[P]?.[34];
export const method = (fake: FakeAssets, m: string) => fake.calls.filter((c) => c.method === m);

