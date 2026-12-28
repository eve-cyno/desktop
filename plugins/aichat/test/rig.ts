// A MainApp on the fakes (FakeAi, FakeData, MemoryHistory), optionally with the chat view on a fake DOM.
import type { AiProviderInfo } from '@eve-cyno/plugin-api';
import { MainApp } from '../src/app/app.js';
import { mountChat } from '../src/pages/chatview.js';
import type { ViewOptions } from '../src/pages/chatview.js';
import { MemoryHistory } from '../src/logic/history.js';
import type { HistoryStore } from '../src/logic/history.js';
import { FakeAi, FakeData } from './fakes.js';
import type { FakeFit, FakeIndustry, Rounds } from './fakes.js';
import { makeDom } from './fakedom.js';

export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Lets the event loop run until `cond` holds (events of the fake host arrive one per setImmediate). */
export async function until(cond: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 400; i++) { if (cond()) return; await tick(1); }
  throw new Error(`timed out waiting for ${what}`);
}

export type RigOptions = {
  rounds?: Rounds; providers?: AiProviderInfo[]; data?: FakeData | null; history?: HistoryStore; now?: () => number; view?: boolean; viewOptions?: ViewOptions; fit?: FakeFit | null; industry?: FakeIndustry | null;
};
export async function rig(o: RigOptions = {}) {
  const ai = new FakeAi(o.rounds ?? []);
  if (o.providers) ai.providerList = o.providers;
  const data = o.data === undefined ? new FakeData() : o.data;
  const history = o.history ?? new MemoryHistory();
  let t = 1_000;
  const now = o.now ?? (() => (t += 1000));
  let n = 0;
  const app = new MainApp({ ai, dataapi: data, storage: {}, fitService: o.fit ?? null, industryService: o.industry ?? null }, history, { now, newId: () => `c${++n}` });
  const dom = makeDom();
  const view = o.view === false ? null : mountChat(dom.root as never, app, { doc: dom.doc as never, win: dom.win as never, copyMs: 20, now, ...o.viewOptions });
  await app.start();
  return { ai, data, history, app, dom, view };
}
