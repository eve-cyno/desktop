// The Track pages on fakes: createTrackPages over a store with one project, a session that never runs, a price cache with every book read
// and an engine that knows one recipe. For the tests of what a page shows whichever of them is open.
import { doc } from '../fakedom.js';
import { FakeAssets } from './assets.js';
import { createAssetsSource } from '../../src/assets/client.js';
import { createTrackPages } from '../../src/ui/track-pages.js';
import type { TrackPagesDeps } from '../../src/ui/track-pages.js';

(globalThis as unknown as { document: unknown }).document = doc;
export const PID = '01900000-0000-7000-8000-00000000000a';
export const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
export const STORED = { v: 1, kind: 'hub', hub: 'amarr' };
export const HOME = { v: 1, kind: 'station', stationId: 60000001, systemId: 30000142, regionId: 10000002, name: 'Home' };
export const RUN = { id: PID, ok: true, result: { engineVersion: '2.1.0', rev: 1, jobs: [], steps: [], next: [{ kind: 'buy', typeId: 36, quantity: 100, from: 60003760, slack: 0 }] }, carried: [], asOf: 1 };

export const DEPTH = { ladder: [{ price: 900n, qty: 100000n }], fetchedAt: 0, expiresAt: 10 ** 12, pages: 1 };

export interface TrackRigOpts {
  /** What a re-price adds to the head input (a moved head with other invention levels). */
  afterReprice?: Record<string, unknown>;
  /** The head revision's assumptions (a saved project's Longest job and Slots). */
  assume?: Record<string, unknown>;
  /** With it the page gets a re-plan seam, and the session reads the pilots' invention default. */
  seam?: boolean;
  /** The refusal the fake seam plans with. */
  capJobs?: { node: string; typeId: number | null }[];
  /** What the session's runner has as the latest run; RUN without it. */
  run?: unknown;
  /** The Assets fake the pages ask; an empty one without it. */
  assets?: FakeAssets;
  characters?: { id: number; name: string }[];
  /** The names the session has learned; every type has one without it. */
  typeName?: (typeId: number) => string | undefined;
  /** Stands in for the engine's recipe read (a slow or a refused one). */
  recipe?: (p: { typeId: number }) => Promise<unknown>;
  /** What the re-plan seam's preview answers (null without it), and what the head revision holds besides its input. */
  preview?: unknown;
  rev?: Record<string, unknown>;
  /** The store has no such project (it was deleted in another window). */
  gone?: boolean;
  /** The versions of the session's recompute offer at a head revision; no offer without it. */
  offer?: (headRev: number) => string | undefined;
}
export const SUMMARY = { derived: true, asOf: '2026-01-01T00:00:00.000Z', finishAt: '2026-01-20T00:00:00.000Z', jobsTotal: 10, costTotal: '4180000000000' };
export const SUMMARY2 = { ...SUMMARY, jobsTotal: 12, costTotal: '4190000000000' };

export function trackRig(start: Record<string, unknown>, o: TrackRigOpts = {}) {
  const input: Record<string, unknown> = { ...start };
  const repriced: unknown[] = [];
  const writes: string[] = [];
  const asked: unknown[] = [];
  const revs = new Map<number, Record<string, unknown>>([[1, { ...input }]]);
  const st = { head: 1, reads: [] as number[] };
  const plans: unknown[] = [], saves: unknown[] = [], undos: { summary: unknown }[] = [];
  const seam = {
    plan: async (p: { assume?: unknown } = {}) => {
      plans.push(p.assume);
      return { ok: true, draft: { id: 'p1', rev: { rev: st.head + 1, baseRev: st.head }, summary: SUMMARY2, records: [], ignoredFacts: [], factCount: 0, started: 0, newKeys: [], capJobs: o.capJobs ?? [], cap: 259_200, assume: p.assume }, drift: [] };
    },
    save: async (draft: unknown) => { saves.push(draft); st.head += 1; revs.set(st.head, { ...input }); return { ok: true, rev: { rev: st.head } }; },
    undo: async (change: { summary: unknown }) => { undos.push({ summary: change.summary }); st.head += 1; revs.set(st.head, { ...input }); return { ok: true, rev: { rev: st.head } }; },
    preview: async () => o.preview ?? null,
  };
  const runs: (() => void)[] = [];
  const session = {
    onRun: (fn: () => void) => { runs.push(fn); return () => undefined; }, onProposals: () => () => undefined, onAiProposals: () => () => undefined,
    aiProposals: () => ({ rev: 1, list: () => [], requestedBy: () => undefined, askedWhileOff: () => false, drop: () => false }),
    acceptFlip: async () => ({ ok: false }), recompute: () => { const versions = o.offer?.(st.head); return versions === undefined ? undefined : { versions, places: [], run: async () => undefined }; }, typeName: o.typeName ?? ((t: number) => (t === 24692 ? 'Abaddon' : 'x')), placeName: () => 'p', reserved: () => [],
    reprice: async (_id: string, basis: unknown) => {
      if (basis === undefined) delete input.priceBasis; else input.priceBasis = basis;
      Object.assign(input, o.afterReprice ?? {});
      st.head += 1; revs.set(st.head, { ...input });
      repriced.push(basis);
      return { ok: true };
    },
    replan: () => (o.seam === true ? seam : undefined), replanReason: () => undefined, proposals: async () => null, accept: async () => ({ ok: false }),
    inventionDefault: async () => null,
    runner: { noticeSeen: () => undefined, latest: () => ('run' in o ? o.run : RUN), asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [], stockAsOf: null, jobsAsOf: null }), context: () => undefined },
  };
  const store = {
    getSettings: () => ({ assist: true }), setSettings: async () => undefined, appendFact: async () => undefined,
    getProjectIndex: () => (o.gone === true ? [] : [{ id: PID, name: 'Storm fleet', headRev: st.head, summary: st.head > 1 && o.seam === true ? SUMMARY2 : SUMMARY }]),
    getRev: (_id: string, n: number) => { st.reads.push(n); const i = revs.get(n); return i === undefined ? null : { input: structuredClone(i), ...structuredClone(o.rev ?? {}), ...(o.assume === undefined ? {} : { assume: structuredClone(o.assume) }) }; },
    listFacilities: () => [],
    getMarket: () => STORED, setMarket: async () => { writes.push('set'); }, clearMarket: async () => { writes.push('clear'); },
  };
  const engine = { search: async () => [], recipe: o.recipe ?? (async (p: { typeId: number }) => ({ typeId: p.typeId, name: 'Hurricane', activities: [{ activity: 1, inputs: [{ typeId: 34, quantity: 1000 }] }] })) };
  const cache = { request: async () => undefined, cell: (t: number) => ({ typeId: t, pending: false, depth: DEPTH }), on: () => () => undefined, requestMarket: async (m: unknown) => { asked.push(m); }, marketCell: (_m: unknown, t: number) => ({ typeId: t, pending: false, depth: DEPTH }) };
  const pages = createTrackPages({ session, store, engine, cache, timer: { set: () => 1, clear: () => undefined }, assets: createAssetsSource({ call: (o.assets ?? new FakeAssets()).call }), nowMs: () => 1, characters: o.characters ?? [], showPriority: () => undefined } as unknown as TrackPagesDeps);
  const root = doc.createElement('div') as unknown as HTMLElement;
  /** A head move made elsewhere (a saved change, an Undo): a new revision with `patch` on its input. */
  const moveHead = (patch: Record<string, unknown>): void => { Object.assign(input, patch); st.head += 1; revs.set(st.head, { ...input }); };
  /** Track ran: every listener of the session hears it. */
  const ran = (): void => { for (const fn of runs) fn(); };
  return { ran, pages, root, writes, asked, repriced, st, moveHead, plans, saves, undos };
}
export const targets = [{ typeId: 24692, quantity: 3, goal: 'build' }];
export const withHome = { targets, priceBasis: { v: 2, side: 'sell', hub: 'jita', home: HOME, from: { side: true, home: true, haul: true } } };
export const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await flush(); };
