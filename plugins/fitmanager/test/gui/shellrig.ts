// Private helpers of the shell page tests (shell and states): a real createApp over fake host objects whose idb, storage and files can be shared by a second app
// the shell environment, and a wrapper that overrides what app.state() says (states a real run passes too fast to hold).
import { createApp, type App, type AppDeps, type AppState } from '../../src/app/app.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import { createIdbStore } from '../../src/store/idb.js';
import type { ShellEnv } from '../../src/pages/shell-view.js';
import { manualClock } from '../clock.js';
import { fakeCharacters, fakeDataApi, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from '../fakes.js';
import { fakeIdb, installIdbGlobals } from '../fakeidb.js';
import { fakeFiles as storeFiles } from '../storefixtures.js';
import { makeDom, type FakeNode } from '../fakedom.js';

export const asDoc = (d: unknown): Document => d as Document;
export const asEl = (n: unknown): HTMLElement => n as HTMLElement;
export const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
/** Waits until `cond` holds, by real time (up to 8 s): the store and the engine answer after a few turns, and the fake engine digests on a worker thread, so a fixed number of turns flakes on a loaded machine. */
export async function until(cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise<void>((r) => setTimeout(r, 2));
}
export const RIFTER = ['[Rifter, Rifter Test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
export const GILA = ['[Rifter, Rifter Two]', 'Small Armor Repairer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');

export interface Shared { idb: ReturnType<typeof fakeIdb>; storage: ReturnType<typeof fakeStorage>; sf: ReturnType<typeof storeFiles> }
export const shared = (): Shared => { installIdbGlobals(); return { idb: fakeIdb(), storage: fakeStorage(), sf: storeFiles({}) }; };

export async function rig(o: { share?: Shared; start?: boolean } = {}) {
  const sh = o.share ?? shared();
  const clock = manualClock(); const rec = recorder(); const engine = createFakeEngine();
  const files = fakeFiles(clock, rec); const dataapi = fakeDataApi(rec); const copied: string[] = []; let n = 0;
  const deps: AppDeps = {
    engine,
    async openStore() { const s = createIdbStore({ idb: sh.idb.factory, files: sh.sf, engine, now: () => new Date(clock.now()).toISOString() }); await s.open(); return s; },
    characters: fakeCharacters(undefined, rec), dataapi, files, storage: sh.storage, settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock,
    online: () => true, copy: (text) => { copied.push(text); return true; }, now: () => new Date(clock.now()), newId: () => `id-${++n}`,
  };
  const app = createApp(deps);
  if (o.start !== false) { await app.start(); await app.settled(); }
  const { doc, root } = makeDom();
  const env: ShellEnv = { clock, copyText: (text) => { copied.push(text); return true; } };
  return { app, engine, files, dataapi, clock, copied, doc, root, env, share: sh, rec };
}
export type Rig = Awaited<ReturnType<typeof rig>>;

export async function seed(r: Rig, ...texts: string[]): Promise<void> {
  for (const text of texts) { await r.app.importOpen(); await r.app.importRead(text); await r.app.importRun({ kind: 'local' }); }
  await r.app.settled();
}
/** The fit rows of Local (expands the root and the Unfiled folder first). */
export async function localRows(r: Rig) {
  await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.app.settled();
  return r.app.tree()!.flatten().flatMap((x) => (x.node?.row?.kind === 'fit' ? [x.node.row] : []));
}
export const firstLocalRow = async (r: Rig) => (await localRows(r))[0]!;

/** The real app with state() patched; the patch can change later (set), which notifies the subscribers. */
export function override(app: App, first: Partial<AppState>): App & { set(next: Partial<AppState>): void } {
  let patch = first; const mine = new Set<() => void>();
  const wrapped = {
    ...app,
    state: (): AppState => ({ ...app.state(), ...patch }),
    subscribe: (fn: () => void) => { mine.add(fn); const off = app.subscribe(fn); return () => { mine.delete(fn); off(); }; },
    set(next: Partial<AppState>) { patch = { ...patch, ...next }; for (const f of [...mine]) f(); },
  };
  return wrapped as App & { set(next: Partial<AppState>): void };
}
export type { FakeNode };
