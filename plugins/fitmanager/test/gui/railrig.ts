// Private helpers of the rail page tests (rail and Why drawer): a real editor over the fake engine with a settable engine state and a gate on evaluate, and a
// minimal App around it (state, subscribe, editor, engine, editorRow: the only members these views read).
import { createFakeEngine } from '../../src/engine/fake.js';
import { typeByName } from '../../src/engine/faketypes.js';
import type { App } from '../../src/app/app.js';
import type { EngineClient, EngineFit, EngineState, Evaluation, ModuleState, SlotGroup } from '../../src/engine/types.js';
import { createEditor, type Editor } from '../../src/logic/editor.js';
import { manualClock } from '../clock.js';
import { makeDom } from '../fakedom.js';

export const id = (n: string): number => typeByName(n)!.typeId;
export const mod = (name: string, group: SlotGroup, index: number, state: ModuleState = 'online') => ({ group, index, typeId: id(name), state });
export const rifter = (...mods: ReturnType<typeof mod>[]): EngineFit => ({ hullTypeId: id('Rifter'), modules: mods, drones: [], cargo: [], implants: [] });
export const asDoc = (d: unknown): Document => d as Document;
export const asEl = (n: unknown): HTMLElement => n as HTMLElement;

/** Valid Rifter: PG 11 / 45. */
export const VALID = (): EngineFit => rifter(mod('200mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0));
/** PG 125 / 45 (hard). */
export const OVER_PG = (): EngineFit => rifter(mod('425mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0));
/** PG 46 / 45 (soft: within 5 %). */
export const SOFT_PG = (): EngineFit => rifter(mod('Small Shield Extender II', 'mid', 0), mod('1MN Afterburner II', 'mid', 1), mod('Small Armor Repairer II', 'low', 0), mod('Gyrostabilizer II', 'low', 1));

export async function rig(fit: EngineFit | null, state: EngineState = 'ready', o: { unmodelled?: Evaluation['flags']['unmodelled'] } = {}) {
  const clock = manualClock();
  const base = createFakeEngine();
  let st = state; const listeners = new Set<(s: EngineState) => void>();
  const pending: Array<() => void> = []; let gated = false; let infos = 0;
  const evaluated: Array<{ fit: EngineFit; priority: unknown }> = [];
  const engine: EngineClient = {
    ...base,
    state: () => st,
    onState: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    info: async () => { infos++; return base.info(); },
    evaluate: (f, skills, options, p) => {
      evaluated.push({ fit: structuredClone(f), priority: p });
      const run = async (): Promise<Evaluation> => { const e = await base.evaluate(f, skills, options, p); e.flags.unmodelled.push(...(o.unmodelled ?? [])); return e; };
      if (!gated || p === 'idle') return run();
      return new Promise<Evaluation>((res) => { pending.push(() => res(run() as never)); });
    },
  };
  const editor: Editor = createEditor({ engine, clock, newId: () => 'draft-1', loadBody: async () => null, persist: () => undefined });
  const subs = new Set<() => void>();
  const app = {
    state: () => ({}), subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    editor: () => editor, engine: () => engine, editorRow: () => null,
  } as unknown as App;
  const settle = async (): Promise<void> => { await clock.advance(60); await clock.flush(); };
  if (fit !== null) {
    const text = await engine.render(fit, 'Test fit');
    await editor.openText(text); await settle();
  }
  const { doc, root } = makeDom();
  return {
    app, editor, engine, clock, doc, root, evaluated, settle,
    gate: (on: boolean) => { gated = on; },
    release: async () => { const fns = pending.splice(0); fns.forEach((f) => f()); await clock.flush(); },
    setState: (s: EngineState) => { st = s; listeners.forEach((f) => f(s)); },
    emit: () => subs.forEach((f) => f()),
    infos: () => infos,
  };
}
export type Rig = Awaited<ReturnType<typeof rig>>;
