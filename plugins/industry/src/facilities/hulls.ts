// The Upwell hulls outside the engine catalog that a facility profile may name: the citadels. The share code import
// accepts a structure type only from the catalog or from this list, and the corporation import and "structures you used" create only these.
// Rig sizes use the catalog's numbers (1 S, 2 M, 3 L, 4 XL). Checked against the SDE build 3682781_20261110 (eve-cyno-data
// data/sde/sde.sqlite): group 1657 Citadel, dogma attribute 1547 rigSize.

export type RigSize = 1 | 2 | 3 | 4;
export type UpwellHull = { readonly typeId: number; readonly name: string; readonly rigSize: RigSize };

const hull = (typeId: number, name: string, rigSize: RigSize): UpwellHull => Object.freeze({ typeId, name, rigSize });

export const UPWELL_HULLS: readonly UpwellHull[] = Object.freeze([
  hull(35832, 'Astrahus', 2),
  hull(35833, 'Fortizar', 3),
  hull(35834, 'Keepstar', 4),
  hull(47512, "'Moreau' Fortizar", 3),
  hull(47513, "'Draccous' Fortizar", 3),
  hull(47514, "'Horizon' Fortizar", 3),
  hull(47515, "'Marginis' Fortizar", 3),
  hull(47516, "'Prometheus' Fortizar", 3),
  hull(40340, 'Upwell Palatine Keepstar', 4),
]);

/** The allowlisted hull of a type id, or undefined. */
export const upwellHull = (typeId: number): UpwellHull | undefined => UPWELL_HULLS.find((h) => h.typeId === typeId);
