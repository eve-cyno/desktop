import { NPCS, type Npc } from './npcs.generated.js';

const BY_ID = new Map<number, Npc>(NPCS.map((n) => [n.typeId, n]));
const BY_NAME = new Map<string, Npc>(NPCS.map((n) => [n.name, n]));

/** The NPC with this type id, or undefined. */
export function npc(typeId: number): Npc | undefined {
  return BY_ID.get(typeId) ?? ALIAS_ANY.get(typeId);
}

/** The NPC with exactly this name (the host already splits "Name - Module - Quality"), or undefined. */
export function npcByName(name: string): Npc | undefined {
  return BY_NAME.get(name);
}

// Two NPCs the game names after a character, not after a type: "Karybdis Tyrannos" (the Drifter battleship, one SDE type per tier) and
// "Scylla Tyrannos" (a Drifter cruiser, one of three SDE types). The log carries the character name, so the table gets two rows of its own
// with synthetic ids above the SDE's (the HUD message guard wants a whole number from 1 to 0x7fffffff; test/tables.test.ts checks that none is a real type). test/tables.test.ts checks the mapping against the bundled data: the six battleships
// deal 100 to 600 dps in id order, as the six Overmind types grow with the tier.
export const KARYBDIS_ID = 2_000_000_001;
export const SCYLLA_ID = 2_000_000_002;
const KARYBDIS_NAME = 'Karybdis Tyrannos';
const SCYLLA_NAME = 'Scylla Tyrannos';
/** The Drifter battleship of tiers 1 to 6, in tier order. */
export const KARYBDIS_BY_TIER: readonly number[] = Object.freeze([47953, 47954, 47955, 47956, 47957, 56214]);
/** The three Drifter cruisers; the log name does not say which one it is. */
export const SCYLLA_TYPES: readonly number[] = Object.freeze([47958, 47959, 47960]);

const ALIAS_BY_NAME: ReadonlyMap<string, number> = new Map([[KARYBDIS_NAME, KARYBDIS_ID], [SCYLLA_NAME, SCYLLA_ID]]);

/** The two exact alias names. */
export const ALIAS_NAMES: readonly string[] = Object.freeze([KARYBDIS_NAME, SCYLLA_NAME]);

/** The synthetic id for an exact alias name, or undefined. */
export function aliasIdByName(name: string): number | undefined {
  return ALIAS_BY_NAME.get(name);
}

/** A row that keeps only what every member agrees on: a number that differs becomes NaN, a list that differs becomes empty. */
function commonOf(members: readonly Npc[], typeId: number, name: string): Npc {
  const first = members[0]!;
  const same = (f: (n: Npc) => unknown): boolean => members.every((m) => JSON.stringify(f(m)) === JSON.stringify(f(first)));
  const dmg = first.damage;
  return {
    ...first,
    typeId,
    name,
    shield: same((n) => n.shield) ? first.shield : { hp: NaN, em: NaN, thermal: NaN, kinetic: NaN, explosive: NaN },
    armor: same((n) => n.armor) ? first.armor : { hp: NaN, em: NaN, thermal: NaN, kinetic: NaN, explosive: NaN },
    hull: same((n) => n.hull) ? first.hull : { hp: NaN, em: NaN, thermal: NaN, kinetic: NaN, explosive: NaN },
    damage: same((n) => n.damage) ? dmg : { ...dmg, dps: NaN, em: same((n) => n.damage.em) ? dmg.em : NaN, thermal: same((n) => n.damage.thermal) ? dmg.thermal : NaN, kinetic: same((n) => n.damage.kinetic) ? dmg.kinetic : NaN, explosive: same((n) => n.damage.explosive) ? dmg.explosive : NaN },
    effects: same((n) => n.effects) ? first.effects : [],
    priority: {
      score: Math.min(...members.map((m) => m.priority.score)),
      band: same((n) => n.priority.band) ? first.priority.band : 'unrated',
      reasons: [],
    },
  };
}

const ALIAS_ANY: ReadonlyMap<number, Npc> = (() => {
  const bs = KARYBDIS_BY_TIER.map((id) => BY_ID.get(id)).filter((n): n is Npc => n !== undefined);
  const cr = SCYLLA_TYPES.map((id) => BY_ID.get(id)).filter((n): n is Npc => n !== undefined);
  const m = new Map<number, Npc>();
  if (bs.length === KARYBDIS_BY_TIER.length) m.set(KARYBDIS_ID, commonOf(bs, KARYBDIS_ID, KARYBDIS_NAME));
  if (cr.length === SCYLLA_TYPES.length) m.set(SCYLLA_ID, commonOf(cr, SCYLLA_ID, SCYLLA_NAME));
  return m;
})();

/**
 * The row to show for `typeId` when the player picked `tier` (0 to 6, or null). Karybdis Tyrannos with a tier 1 to 6 is that tier's
 * battleship under the name the player sees; without one it keeps only what all six share and shows no damage figure. Scylla Tyrannos is
 * always the common part of the three cruisers. Any other id is `npc(typeId)`.
 */
export function npcFor(typeId: number, tier: number | null): Npc | undefined {
  if (typeId === KARYBDIS_ID && tier !== null && tier >= 1 && tier <= 6) {
    const b = BY_ID.get(KARYBDIS_BY_TIER[tier - 1]!);
    return b === undefined ? ALIAS_ANY.get(typeId) : { ...b, typeId: KARYBDIS_ID, name: KARYBDIS_NAME };
  }
  return npc(typeId);
}

export { NPCS, type Npc };
