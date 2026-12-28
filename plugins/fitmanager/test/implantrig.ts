// A real implant bonus service over the fake engine with a call log, a failure switch and a gate, for the view tests (no character name or id from the game: the ids are the fake engine's).
import { createFakeEngine } from '../src/engine/fake.js';
import { typeByName } from '../src/engine/faketypes.js';
import { createImplantBonuses, type ImplantBonuses } from '../src/logic/implantbonus.js';

export const crystal = (name: string): number => typeByName(`Mid-grade Crystal ${name}`)!.typeId;
/** Alpha, Beta, Omega of Mid-grade Crystal: slots 1, 2 and 6. */
export const CRYSTAL3 = (): number[] => [crystal('Alpha'), crystal('Beta'), crystal('Omega')];

export interface BonusRig {
  bonuses: ImplantBonuses;
  /** The ids of each engine call. */
  calls: number[][];
  /** `fail`: the next calls reject; `gate`: a promise the calls wait for. */
  ctl: { fail: boolean; gate: Promise<void> | null; /** Chooses a gate per call, at the moment of the call (a race test releases the answers in the order it wants). */ holdFor: ((ids: number[]) => Promise<void> | null) | null; /** Makes the calls of these ids reject (after their gate). */ failWhen: ((ids: number[]) => boolean) | null };
}
export function bonusRig(): BonusRig {
  const base = createFakeEngine();
  const calls: number[][] = [];
  const ctl: BonusRig['ctl'] = { fail: false, gate: null, holdFor: null, failWhen: null };
  const bonuses = createImplantBonuses({
    onMetaChange: base.onMetaChange,
    implantBonuses: async (ids, p) => {
      calls.push([...ids]);
      const mine = ctl.holdFor?.([...ids]) ?? null;
      if (ctl.gate !== null) await ctl.gate;
      if (mine !== null) await mine;
      if (ctl.fail || ctl.failWhen?.([...ids]) === true) throw new Error('engine down');
      return base.implantBonuses(ids, p);
    },
  });
  return { bonuses, calls, ctl };
}

/** Holds every call of the rig until the test releases it by its number (0 is the first engine call), so a test can let the answers arrive in the order it wants: a race guard is tested by releasing the old answer last. */
export function holdBy(rig: BonusRig): { release(n: number): void; held(): number } {
  const gates: Array<(() => void) | null> = [];
  rig.ctl.holdFor = () => new Promise<void>((res) => { gates.push(res); });
  return { release(n) { const g = gates[n]; if (g === undefined || g === null) throw new Error(`no held call ${n}`); gates[n] = null; g(); }, held: () => gates.filter((g) => g !== null).length };
}
