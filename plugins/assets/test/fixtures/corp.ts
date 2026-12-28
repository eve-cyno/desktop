// Corporation fixtures: two synthetic corporations in the ESI shape for the fake ESI. EVERYTHING HERE IS INVENTED: the ids come from a made-up range
// (9_990_000_901-904 characters, 9_990_000_001 and up corporations, 9_990_000_000_901 the office structure, 1_000_00x asset ids; all outside the ranges live ids come from) and the names are placeholders; none belongs to a real account, character or corporation.
//   CORP_A  "Testcorp Alpha": 9_990_000_901 is a Director and the reader (first in the list); 9_990_000_902 is a Director too and stands by; 9_990_000_903 is a plain member, no roles.
//   CORP_B  "Testcorp Beta": its only member 9_990_000_904 holds no corporation role, so every corporation read is `no_role`.
// Assets: an office folder in a structure that holds the hangar divisions CorpSAG1 and CorpSAG2, and a ship in space of the second division. Names: one container.
import type { EsiAssetRow, EsiDivisions, EsiJobRow, EsiOrderRow, EsiWalletDivision } from '../fakes/esi.js';
import { HOUR, iso, jobRow, NOW, orderRow } from './business.js';
import { T } from './packs.js';

export const CORP_A = 9_990_000_001;
export const CORP_B = 9_990_000_002;
export const READER_A = 9_990_000_901, STANDBY_A = 9_990_000_902, MEMBER_A = 9_990_000_903, MEMBER_B = 9_990_000_904;
/** The Director's role set as ESI's `/characters/{id}/roles` answers it. */
export const DIRECTOR_ROLES = ['Director', 'Accountant'];
export const OFFICE_STRUCTURE = 9_990_000_000_901;

/** Corporation assets: ids 1 000 001 and up. Pages of `pageSize` come from the fake. */
export function corpAssetsA(n = 5): EsiAssetRow[] {
  const rows: EsiAssetRow[] = [
    { item_id: 1_000_001, type_id: 27, quantity: 1, location_id: OFFICE_STRUCTURE, location_type: 'other', location_flag: 'OfficeFolder', is_singleton: true },
    { item_id: 1_000_002, type_id: T.tritanium, quantity: 5000, location_id: 1_000_001, location_type: 'item', location_flag: 'CorpSAG1', is_singleton: false },
    { item_id: 1_000_003, type_id: T.shieldExtender, quantity: 3, location_id: 1_000_001, location_type: 'item', location_flag: 'CorpSAG2', is_singleton: false },
    { item_id: 1_000_004, type_id: T.cargoContainer, quantity: 1, location_id: 1_000_001, location_type: 'item', location_flag: 'CorpSAG2', is_singleton: true },
    { item_id: 1_000_005, type_id: T.rifter, quantity: 1, location_id: 30000142, location_type: 'solar_system', location_flag: 'AutoFit', is_singleton: true },
  ];
  for (let i = rows.length; i < n; i++) {
    rows.push({ item_id: 1_000_001 + i, type_id: T.pyerite, quantity: 100 + i, location_id: 1_000_001, location_type: 'item', location_flag: 'CorpSAG1', is_singleton: false });
  }
  return rows.slice(0, n);
}
/** The names `POST /corporations/{id}/assets/names` answers: the container only. */
export const CORP_A_NAMES: Record<number, string> = { 1_000_004: 'Alpha Spare Parts' };

/** Seven hangar and seven wallet divisions; the third hangar one has no name (the plugin shows `Division 3`). */
export function divisionsA(): EsiDivisions {
  const hangar = Array.from({ length: 7 }, (_, i) => ({ division: i + 1, ...(i === 2 ? {} : { name: ['Main hangar', 'Ammo', '', 'Salvage', 'Loot', 'Ore', 'Reserve'][i]! }) }));
  const wallet = Array.from({ length: 7 }, (_, i) => ({ division: i + 1, name: i === 0 ? 'Master wallet' : `Wallet ${i + 1}` }));
  return { hangar, wallet };
}
export function walletsA(): EsiWalletDivision[] {
  return Array.from({ length: 7 }, (_, i) => ({ division: i + 1, balance: (i + 1) * 1_000_000.5 }));
}
/** One sell order of the corporation, issued by its Director (`is_corporation` true as ESI sets it on corporation routes). */
export function corpOrdersA(n = 3): EsiOrderRow[] {
  return Array.from({ length: n }, (_, i) => orderRow(8_000_001 + i, { is_corporation: true, wallet_division: 1 + (i % 7), issued_by: READER_A }));
}
export function corpJobsA(n = 3): EsiJobRow[] {
  return Array.from({ length: n }, (_, i) => jobRow(9_000_001 + i, { installer_id: READER_A, status: i === n - 1 ? 'delivered' : 'active', ...(i === n - 1 ? { completed_date: iso(NOW - HOUR) } : {}) }));
}

export interface CorpWorld {
  characters: { id: number; name: string }[];
  /** Per character: the token scopes, the corporation it belongs to and its roles. */
  accounts: { id: number; corporationId: number; roles: string[]; birthday: string }[];
  corporations: { id: number; name: string; assets: EsiAssetRow[]; names: Record<number, string>; divisions: EsiDivisions; wallets: EsiWalletDivision[]; orders: EsiOrderRow[]; jobs: EsiJobRow[] }[];
}
export function corpWorld(): CorpWorld {
  return {
    characters: [READER_A, STANDBY_A, MEMBER_A, MEMBER_B].map((id) => ({ id, name: `Test Pilot ${id}` })),
    accounts: [
      { id: READER_A, corporationId: CORP_A, roles: DIRECTOR_ROLES, birthday: '2019-01-01T00:00:00Z' },
      { id: STANDBY_A, corporationId: CORP_A, roles: ['Director'], birthday: '2019-02-01T00:00:00Z' },
      { id: MEMBER_A, corporationId: CORP_A, roles: [], birthday: '2019-03-01T00:00:00Z' },
      { id: MEMBER_B, corporationId: CORP_B, roles: [], birthday: '2019-04-01T00:00:00Z' },
    ],
    corporations: [
      { id: CORP_A, name: 'Testcorp Alpha', assets: corpAssetsA(), names: CORP_A_NAMES, divisions: divisionsA(), wallets: walletsA(), orders: corpOrdersA(), jobs: corpJobsA() },
      { id: CORP_B, name: 'Testcorp Beta', assets: [], names: {}, divisions: { hangar: [], wallet: [] }, wallets: [], orders: [], jobs: [] },
    ],
  };
}
