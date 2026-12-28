// The wizard on the real engine with the product's own answer limit: every plan call is recorded, and `fail` makes the engine
// client fail from then on.
import assert from 'node:assert/strict';
import { doc } from '../fakedom.js';
import type { El } from '../fakedom.js';
import { FakeAssets } from './assets.js';
import { FakeStorage } from './storage.js';
import { engineHelper } from './oracle.js';
import { Store } from '../../src/store/store.js';
import { createAssetsSource } from '../../src/assets/client.js';
import { wizardCreate } from '../../src/project/create.js';
import { mountWizard } from '../../src/ui/wizard.js';
import type { WizardDeps } from '../../src/ui/wizard.js';
import type { CreateRequest } from '../../src/ui/wizard-steps.js';
import type { PriceCell } from '../../src/prices/cache.js';
import type { FacilityProfile } from '../../src/store/schema.js';

export const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
export const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
export const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
export async function until(ok: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 60_000;
  while (!ok()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 25)); await flush(); }
}
export const text = (e: El): string => e.textContent.replace(/\s+/g, ' ').trim();
export const click = async (e: El): Promise<void> => { e.fire('click', {}); await flush(); };

export const NOW = Date.parse('2026-12-04T12:00:00Z');
export const LIMIT = 8 * 1024 * 1024; // src/engine.ts
const SYSTEM = 30000021;
const place = (n: string, label: string, structureTypeId: number): FacilityProfile =>
  ({ id: `01900000-${n}-7222-8222-222222222222`, label, kind: 'structure', structureTypeId, systemId: SYSTEM, security: 'null', rigTypeIds: [], source: {} });
const PLACES = [place('2222', 'Azbel Alpha', 35826), place('3333', 'Tatara Reactor', 35836)];
export const SOTIYO = place('4444', 'Sotiyo Beta', 35827);
const SKILLS = { skills: [{ skill_id: 3387, active_skill_level: 5 }, { skill_id: 45748, active_skill_level: 3 }] };
/** Every item at one flat price, read already; `thin` in the rig's options leaves one unit of an item on sale. */
const cell = (typeId: number, price = 100_000n, qty = 10n ** 15n): PriceCell => ({
  typeId, state: 'depth', pending: false,
  depth: { ladder: [{ price, qty }], bids: [{ price: price * 9n / 10n, qty: 10n ** 15n }], fetchedAt: new Date(NOW - 60_000).toISOString(), expiresAt: new Date(NOW + 300_000).toISOString() },
} as unknown as PriceCell);
const PRICED = { request: () => undefined, cell, on: () => () => undefined } as unknown as WizardDeps['prices'];
export type EngineWarning = { code: string; detail?: string };
/** `answer`: what the engine said to it; null while it runs and when it failed. */
export type Call = { p: Record<string, unknown>; jobs: number | null; answer: unknown };

export async function rig(pilots: Array<{ id: number; name: string }>, storage = new FakeStorage(), o: { create?: boolean; priced?: boolean; places?: FacilityProfile[]; fail?: Error; fees?: boolean; dear?: number[]; thin?: number[]; /** Wizard parts that replace the rig's own, such as its prices. */ more?: Partial<WizardDeps> } = {}) {
  const h = await engineHelper();
  if (h.missingDist() !== '') return null;
  const { client: real } = await h.realClient({ maxResultBytes: LIMIT });
  (globalThis as { document: unknown }).document = doc;
  const calls: Call[] = [];
  const sent: EngineWarning[] = [];
  /** With `fees`: a flat adjusted price for every type some plan answer named, and one cost index, so the engine can work out build costs. */
  const adjusted = new Map<number, bigint>();
  const read = <T>(data: T) => Promise.resolve({ ok: true as const, data, fetchedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 300_000).toISOString() });
  const fees = { adjustedPrices: () => read(new Map(adjusted)), costIndices: () => read(new Map([[SYSTEM, { 1: 500, 5: 500, 8: 500, 11: 500 }]])) };
  /** What every engine call answers from now on; null: the engine's own answer. */
  const fail: { with: Error | null } = { with: o.fail ?? null };
  const client = {
    search: (p: { text: string; kind: string; limit: number }) => (fail.with === null ? real.search(p) : Promise.reject(fail.with)),
    recipe: (p: { typeId: number }) => (fail.with === null ? real.recipe(p) : Promise.reject(fail.with)),
    catalog: (p?: unknown) => (fail.with === null ? real.catalog(p) : Promise.reject(fail.with)),
    facilityTerms: (p: unknown) => (fail.with === null ? real.facilityTerms(p) : Promise.reject(fail.with)),
    assist: (p: Record<string, unknown>) => (fail.with === null ? real.assist(p) : Promise.reject(fail.with)),
    plan: async (p: Record<string, unknown>) => {
      const c: Call = { p, jobs: null, answer: null }; calls.push(c);
      if (fail.with !== null) throw fail.with;
      const a = await real.plan(p) as { jobs: unknown[]; nodes: Array<{ typeId: number }>; warnings?: EngineWarning[] };
      sent.push(...a.warnings ?? []);
      for (const n of a.nodes) adjusted.set(n.typeId, 100_000n);
      c.jobs = a.jobs.length; c.answer = a;
      return a;
    },
  };
  const store = await Store.open(storage, { now: () => NOW });
  for (const f of [...PLACES, ...(o.places ?? [])]) await store.putFacility(f);
  const fake = new FakeAssets();
  const creates: CreateRequest[] = [];
  const make = wizardCreate({ store, client: client as unknown as Parameters<typeof wizardCreate>[0]['client'], clock: { now: () => NOW } });
  const root = doc.createElement('div'); root.setAttribute('id', 'in-root');
  const deps: WizardDeps = {
    store, client, assets: createAssetsSource({ call: (p) => fake.call(p) }), clock: { now: () => NOW }, debounceMs: 0, prices: o.priced !== true ? {} : o.dear === undefined && o.thin === undefined ? PRICED
      : { ...PRICED, cell: (id: number) => cell(id, o.dear?.includes(id) === true ? 10_000_000_000n : undefined, o.thin?.includes(id) === true ? 1n : undefined) } as unknown as WizardDeps['prices'],
    ...(o.fees === true ? { fees } : {}), characters: pilots, esi: { skills: async () => SKILLS }, create: async (r: CreateRequest) => { creates.push(r); return o.create === true ? make(r) : 'x'; }, ...o.more,
  };
  const view = mountWizard(root as unknown as HTMLElement, deps);
  await view.ready;
  const stepId = (): string | null => byT(root, 'step-body')[0]?.getAttribute('data-id') ?? null;
  const nextOn = (): boolean => byT(root, 'next').length === 1 && byT(root, 'next')[0]!.getAttribute('disabled') === null;
  const w = {
    root, deps, store, storage, client, real, fake, calls, fail, creates, stepId, nextOn,
    /** Every warning of every plan answer. */
    warnings: (): EngineWarning[] => sent,
    /** Calls that asked for the split plan: the large answer. */
    planned: (): Call[] => calls.filter((c) => (c.p.split as { thirtyDays?: boolean } | undefined)?.thirtyDays === true),
    async add(name: string, quantity: number): Promise<void> {
      const i = one(root, 'target-search'); i.value = name; i.fire('input', {}); await flush();
      await until(() => byT(root, 'target-row').some((x) => text(x).startsWith(name)), `the ${name} row`);
      await click(byT(root, 'target-row').find((x) => text(x).startsWith(name))!);
      await w.setQty(quantity);
    },
    async setQty(quantity: number): Promise<void> { const q = one(root, 'qty'); q.value = String(quantity); q.fire('input', {}); q.fire('change', {}); await flush(); },
    async to(step: number): Promise<void> {
      for (let n = Number(stepId()); n < step; n++) {
        await until(() => stepId() === String(n) && nextOn(), `step ${n} ready`);
        await click(one(root, 'next'));
      }
      await until(() => stepId() === String(step), `step ${step}`);
    },
    failed: (): Promise<void> => until(() => byT(root, 'msg-error').length > 0, 'the message'),
    dispose: (): void => { try { view.dispose(); } finally { real.dispose(); } },
  };
  return w;
}
export const PILOTS = [{ id: 90000001, name: 'Pilot A' }, { id: 90000002, name: 'Pilot B' }, { id: 90000003, name: 'Pilot C' }];
export const ONE = PILOTS.slice(0, 1);
export const PRICED_FROM_START = { priced: true, places: [SOTIYO] };
