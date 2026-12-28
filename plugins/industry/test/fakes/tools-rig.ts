// The tools rig of the evecyno.industry tests: the four tools over a marked store behind a spy, the echoing engine, page refs,
// AI proposals and a session whose Assist answers PROPS.
import type { ToolsDeps, ToolsSession, ToolResult } from '../../src/service/tools.js';
import { createIndustryTools } from '../../src/service/tools.js';
import { createIndustryRefs } from '../../src/service/refs.js';
import { createAiProposals } from '../../src/track/ai-proposals.js';
import type { Store } from '../../src/store/store.js';
import { A, T0 } from './runner.js';
import { markedEngine, markedStore, storeSpy, MARK_CHAR, MARK_SYSTEM, PART_KEY, TARGET_KEY } from './service.js';

type Rec = Record<string, unknown>;

/** Assist proposals as the session's Assist answers them: two, finishing two hours sooner. */
export const PROPS = {
  at: T0, headRev: 1, key: 'k1', finish: 36_000, finishAll: 28_800, finishSingle: 36_000, unplaced: [], warnings: [],
  proposals: [{ member: MARK_CHAR, target: TARGET_KEY }, { member: MARK_CHAR, target: PART_KEY }],
};

export interface Rig {
  tools: ReturnType<typeof createIndustryTools>; engine: ReturnType<typeof markedEngine>; calls: string[]; store: Store;
  storage: Awaited<ReturnType<typeof markedStore>>['storage']; refs: ReturnType<typeof createIndustryRefs>;
  ai: (id: string) => ReturnType<ReturnType<typeof createAiProposals>>; open: { id: string | null }; now: { t: number };
  call(tool: string, args?: Rec): Promise<ToolResult>;
}

export async function rig(o: {
  specs?: Parameters<typeof markedStore>[0]; assist?: boolean; engine?: ReturnType<typeof markedEngine> | null; open?: string | null;
  session?: Partial<ToolsSession> | null; prices?: ToolsDeps['prices']; priceWaitMs?: number; recipe?: ToolsDeps['recipe']; storeView?: (s: Store) => ToolsDeps['store'];
} = {}): Promise<Rig> {
  const { store, storage } = await markedStore(o.specs ?? [{ id: A, created: T0 }], { assist: o.assist ?? true });
  const spy = storeSpy(store);
  const engine = o.engine === undefined ? markedEngine() : o.engine;
  const refs = createIndustryRefs();
  const now = { t: T0 };
  const ai = createAiProposals((id) => store.getProjectIndex().find((e) => e.id === id)?.headRev ?? null, () => now.t);
  const open = { id: o.open === undefined ? A : o.open };
  const session: ToolsSession | null = o.session === null ? null : {
    proposals: () => Promise.resolve(structuredClone(PROPS) as never), aiProposals: ai, ...o.session,
  };
  const tools = createIndustryTools({
    store: o.storeView ? o.storeView(spy.store) : spy.store, engine: engine === null ? null : { plan: (p) => engine.plan(p) },
    now: () => now.t, refs, openProject: () => open.id, session: () => session, ...(o.prices ? { prices: o.prices } : {}), ...(o.recipe ? { recipe: o.recipe } : {}), ...(o.priceWaitMs === undefined ? {} : { priceWaitMs: o.priceWaitMs }),
  });
  return { tools, engine: engine ?? markedEngine(), calls: spy.calls, store, storage, refs, ai, open, now, call: (tool, args) => tools.call(args === undefined ? { tool } : { tool, args }) };
}

/** The live cost index of a system, as ESI gives it: 5% in MARK_SYSTEM, another in any other. */
export const liveIndexE4 = (systemId: number): number => 500 + (systemId - MARK_SYSTEM) * 37;

/** Public prices for the priced gross run, and (as a price reader that also carried them would) the live cost indices of the input's
 * facility systems, which the tools must not use. */
export const PRICES: ToolsDeps['prices'] = (_ids, input) => {
  const indices: Rec = {};
  for (const f of Object.values((input.facilities ?? {}) as Rec)) {
    const sys = (f as Rec).systemId;
    if (typeof sys === 'number') indices[sys] = { 1: liveIndexE4(sys), 8: liveIndexE4(sys) + 1 };
  }
  return Promise.resolve({ prices: new Map([[34, 5]]), adjustedPrices: new Map([[34, 5]]), indices } as never);
};

/** The store as seen after the user saved revision 2: the step refs of revision 1 are stale. */
export function bumpHead(s: Store): ToolsDeps['store'] {
  return {
    getSettings: () => s.getSettings(),
    getProjectIndex: () => s.getProjectIndex().map((e) => ({ ...e, headRev: 2 })),
    getRev: (id, n) => s.getRev(id, n),
  };
}

