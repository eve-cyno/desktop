// The invention skills a plan assumes: the lowest level among the ticked pilots.
// The engine takes one Science, Science and Encryption level for the whole plan, so a pilot who cannot invent pulls the default down.

/** The Science skills (the ones the Tech II datacore skills of the engine's invention formula can use): Science and the racial/other science skills. */
export const SCIENCE_IDS: readonly number[] = [11433, 11441, 11442, 11443, 11444, 11445, 11446, 11447, 11448, 11449, 11450, 11451, 11452, 11453, 11454, 11455, 11529, 52307, 81050];
/** The Encryption Methods skills. */
export const ENCRYPTION_IDS: readonly number[] = [21790, 21791, 23087, 23121, 52308, 55025];

export interface InventionTriple { science1: number; science2: number; encryption: number }

/** Lowest level of `ids` for one pilot; a skill the pilot lacks, or a pilot that was not read, counts 0. */
function lowest(ids: readonly number[], levels: ReadonlyMap<number, number> | undefined): number {
  let low = Infinity;
  for (const id of ids) low = Math.min(low, levels?.get(id) ?? 0);
  return low === Infinity ? 0 : low;
}

/** The lowest Science and Encryption level over every pilot in `pilots`; no pilot gives 0/0/0. */
export function defaultTriple(pilots: readonly number[], charSkills: ReadonlyMap<number, ReadonlyMap<number, number>>): InventionTriple {
  if (pilots.length === 0) return { science1: 0, science2: 0, encryption: 0 };
  let sci = Infinity, enc = Infinity;
  for (const p of pilots) {
    sci = Math.min(sci, lowest(SCIENCE_IDS, charSkills.get(p)));
    enc = Math.min(enc, lowest(ENCRYPTION_IDS, charSkills.get(p)));
  }
  return { science1: sci, science2: sci, encryption: enc };
}
