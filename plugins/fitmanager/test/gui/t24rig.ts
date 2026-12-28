// Private helpers of the page tests: a real createApp over fake host objects, and a stub App for states a real run passes too fast to hold.
import { createApp, type App, type AppDeps, type AppState } from '../../src/app/app.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import { createIdbStore } from '../../src/store/idb.js';
import { manualClock } from '../clock.js';
import { fakeCharacters, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from '../fakes.js';
import { fakeIdb, installIdbGlobals } from '../fakeidb.js';
import { fakeFiles as storeFiles } from '../storefixtures.js';
import type { LibraryStore } from '../../src/store/types.js';
import { makeDom, type FakeNode } from '../fakedom.js';

export const asDoc = (d: unknown): Document => d as Document;
export const asEl = (n: unknown): HTMLElement => n as HTMLElement;

export async function realRig(o: { copy?: (text: string) => boolean; cancelStoreSaveAt?: number[] } = {}) {
  installIdbGlobals();
  const clock = manualClock(); const rec = recorder(); const engine = createFakeEngine();
  const idb = fakeIdb(); const sf = storeFiles({ cancelSaveAt: new Set(o.cancelStoreSaveAt ?? []) }); const files = fakeFiles(clock, rec);
  const copied: string[] = []; let n = 0; let opened: LibraryStore | null = null;
  const deps: AppDeps = {
    engine,
    async openStore() { const s = createIdbStore({ idb: idb.factory, files: sf, engine, now: () => new Date(clock.now()).toISOString() }); await s.open(); opened = s; return s; },
    characters: fakeCharacters(undefined, rec), files, storage: fakeStorage(rec), settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock,
    online: () => true, copy: o.copy ?? ((text) => { copied.push(text); return true; }), now: () => new Date(clock.now()), newId: () => `id-${++n}`,
  };
  const app = createApp(deps);
  await app.start(); await app.settled();
  const { doc, root } = makeDom();
  return { app, engine, files, clock, copied, doc, root, storeFiles: sf, store: (): LibraryStore => opened! };
}

type Calls = Array<[string, ...unknown[]]>;
const BASE: AppState = {
  library: { kind: 'ready', text: '' }, full: null, offline: false, fits: 0, backend: 'standin', refreshing: false,
  characters: { kind: 'none', text: null, list: [] }, status: { n: 0, esi: '', community: '', engine: '', text: '', demo: null },
  reminder: null, picks: [], notice: null, focus: 'tree', importDialog: { kind: 'closed' }, chip: null, lastCharacter: null,
  search: { view: { state: 'idle', query: { words: [] }, notApplied: [], groups: [], communityPrompt: null, notice: null, unchecked: 0, uncheckedText: null }, community: null },
};
/** An App whose state the test sets; every action is recorded in `calls`. Anything a view must not call throws. */
export function stubApp(over: Partial<AppState> = {}, extra: Partial<App> = {}) {
  let state: AppState = { ...BASE, ...over };
  const listeners = new Set<() => void>(); const calls: Calls = [];
  const rec = (name: string) => (...args: unknown[]): Promise<void> => { calls.push([name, ...args]); return Promise.resolve(); };
  const app = {
    state: () => state, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    importOpen: rec('importOpen'), importRead: rec('importRead'), importFile: rec('importFile'), importRun: rec('importRun'), importChip: rec('importChip'),
    importApply: rec('importApply'), importDiff: rec('importDiff'), importCancel: (): void => { calls.push(['importCancel']); }, importClose: (): void => { calls.push(['importClose']); },
    reminderLater: (): void => { calls.push(['reminderLater']); },
    ...extra,
  } as unknown as App;
  return { app, calls, set(next: Partial<AppState>) { state = { ...state, ...next }; for (const l of [...listeners]) l(); } };
}
export type { FakeNode };
