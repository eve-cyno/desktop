// What a player can hold of the Caracal's blueprint, and where: the case table of the level tests (level-cases, service-blueprints).
import type { BlueprintRow } from '../../src/assets/types.js';

export const CERBERUS = 11993, CARACAL = 621, BP = 687, NEED = 10, TICKED = 60003760, AWAY = 60008494;
export const INVENTION = { enabled: true, science1: 4, science2: 4, encryption: 4, decryptorTypeId: 0 };

const at = (kind: 'original' | 'copy', me: number, te: number, runs: number | null, placeId: number): BlueprintRow =>
  ({ typeId: BP, kind, quantity: 1, me, te, runs, placeId, holder: 'char', ownerKey: '1', itemKey: `${kind}${me}-${runs}-${placeId}` }) as BlueprintRow;
type Piece = ['original' | 'copy', number, number, number | null];
const HOLD: Record<string, Piece[]> = {
  'nothing': [],
  'an original': [['original', 8, 16, null]],
  'a copy, enough': [['copy', 10, 20, 10]],
  'a copy, too few': [['copy', 10, 20, 3]],
  'two equal copies, enough': [['copy', 10, 20, 5], ['copy', 10, 20, 5]],
  'two equal copies, too few': [['copy', 10, 20, 3], ['copy', 10, 20, 3]],
  'two copies, enough': [['copy', 2, 4, 5], ['copy', 8, 16, 5]],
  'two copies, too few': [['copy', 2, 4, 3], ['copy', 8, 16, 3]],
  'a copy and an original': [['copy', 10, 20, 3], ['original', 5, 10, null]],
};
const PLACES: Record<string, (i: number) => number> = { ticked: () => TICKED, away: () => AWAY, 'split': (i) => (i === 0 ? TICKED : AWAY), 'split, other way': (i) => (i === 0 ? AWAY : TICKED) };

/** Every holding at every place it can be told apart at; nothing held is one case. */
export const HOLDINGS: ReadonlyArray<{ held: string; where: string; rows: BlueprintRow[] }> = Object.entries(HOLD).flatMap(([held, pieces]) =>
  Object.entries(PLACES).flatMap(([where, place]) => ((pieces.length === 0 ? where !== 'ticked' : pieces.length === 1 && where.startsWith('split')) ? []
    : [{ held, where, rows: pieces.map((p, i) => at(...p, place(i))) }])));
