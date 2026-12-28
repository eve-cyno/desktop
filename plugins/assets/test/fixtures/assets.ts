// Asset rows in the ESI shape, the hand fixture and the seeded generator.
import { STATION_IDS, T } from './packs.js';

export interface AssetRow {
  item_id: number; type_id: number; quantity: number; location_id: number;
  location_type: 'station' | 'solar_system' | 'item' | 'other'; location_flag: string;
  is_singleton: boolean; is_blueprint_copy?: boolean;
}

const JITA = 60003760;
const STRUCTURE = 1020000000001; // a structure id: never in the list, so its contents have an unknown root
const row = (item_id: number, type_id: number, quantity: number, location_id: number, location_type: AssetRow['location_type'], location_flag: string, is_singleton = false, copy = false): AssetRow =>
  ({ item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, ...(copy ? { is_blueprint_copy: true } : {}) });

export function characterA(): AssetRow[] {
  const r: AssetRow[] = [];
  // hangar stacks at an NPC station
  r.push(row(1, T.tritanium, 120000, JITA, 'station', 'Hangar'), row(2, T.pyerite, 5000, JITA, 'station', 'Hangar'), row(3, T.nocxium, 12, JITA, 'station', 'Hangar'));
  // Mammoth with cargo (named by the names engine later)
  r.push(row(1001, T.mammoth, 1, JITA, 'station', 'Hangar', true), row(1011, T.tritanium, 40000, 1001, 'item', 'Cargo'), row(1012, T.isogen, 900, 1001, 'item', 'Cargo'));
  // Drake with a fitted module
  r.push(row(1002, T.drake, 1, JITA, 'station', 'Hangar', true), row(1021, T.shieldExtender, 1, 1002, 'item', 'MedSlot1', true));
  // container in container in container (depth 3) with items
  r.push(row(1003, T.cargoContainer, 1, JITA, 'station', 'Hangar', true), row(1004, T.secureContainer, 1, 1003, 'item', 'Unlocked', true), row(1005, T.auditContainer, 1, 1004, 'item', 'Unlocked', true), row(1006, T.mexallon, 300, 1005, 'item', 'Unlocked'));
  // asset safety, a blueprint copy, a type missing from the pack
  r.push(row(1030, T.tritanium, 77, JITA, 'station', 'AssetSafety'), row(1031, T.drakeBpc, 1, JITA, 'station', 'Hangar', true, true), row(1032, T.missing, 3, JITA, 'station', 'Hangar'));
  // items in a structure root (the structure is not in the list) and one in space
  r.push(row(1040, T.pyerite, 10, STRUCTURE, 'item', 'Hangar'), row(1041, T.laser, 4, STRUCTURE, 'item', 'Hangar'), row(1050, T.rifter, 1, 30000142, 'solar_system', 'Unlocked', true));
  // a two-row cycle
  r.push(row(1100, T.tritanium, 1, 1101, 'item', 'Unlocked'), row(1101, T.pyerite, 1, 1100, 'item', 'Unlocked'));
  // a chain 18 deep: 1200 in the station, 1218 is 18 containers down
  for (let i = 0; i <= 18; i++) r.push(i === 0 ? row(1200, T.cargoContainer, 1, JITA, 'station', 'Hangar', true) : row(1200 + i, T.cargoContainer, 1, 1199 + i, 'item', 'Unlocked', true));
  return r;
}

// Character B has `pages` pages at `pageSize`; C owns nothing.
export function handFixture(pageSize = 20, pages = 64): { A: AssetRow[]; B: AssetRow[]; C: AssetRow[]; missingTypeId: number } {
  return { A: characterA(), B: generate(pages * pageSize - Math.floor(pageSize / 2), 64), C: [], missingTypeId: T.missing };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const STACK_TYPES = [T.tritanium, T.pyerite, T.mexallon, T.isogen, T.nocxium, T.shieldExtender, T.laser, T.laser2];
const SHIP_TYPES = [T.rifter, T.mammoth, T.drake];
const CONTAINER_TYPES = [T.cargoContainer, T.secureContainer, T.auditContainer];
const SLOTS = ['HiSlot0', 'HiSlot1', 'MedSlot0', 'MedSlot1', 'LoSlot0', 'Cargo', 'DroneBay'];

// Deterministic rows, about 70-85 % of the rows are hangar stacks across 40 stations, ships (5-30 contents) and containers
// (10-200 items, some nested up to depth 4) hold the rest, as event rates of 0.25 % and 0.07 %. Parents come before children, so a cut at n keeps them reachable.
export function generate(n: number, seed: number): AssetRow[] {
  const rnd = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <X>(a: readonly X[]): X => a[int(0, a.length - 1)]!;
  const rows: AssetRow[] = [];
  let id = 10_000_000_000 + seed * 1_000_000_000;
  const push = (r: AssetRow) => { if (rows.length < n) rows.push(r); };
  const fill = (parent: number, depth: number, count: number, flags: readonly string[]) => {
    for (let i = 0; i < count && rows.length < n; i++) {
      if (depth < 4 && rnd() < 0.08) {
        const cid = ++id;
        push(row(cid, pick(CONTAINER_TYPES), 1, parent, 'item', 'Unlocked', true));
        fill(cid, depth + 1, int(3, 15), ['Unlocked']);
      } else push(row(++id, pick(STACK_TYPES), int(1, 50000), parent, 'item', pick(flags)));
    }
  };
  while (rows.length < n) {
    const x = rnd();
    const station = pick(STATION_IDS);
    if (x < 0.8) push(row(++id, pick(STACK_TYPES), int(1, 100000), station, 'station', 'Hangar'));
    else if (x < 0.8025) { const sid = ++id; push(row(sid, pick(SHIP_TYPES), 1, station, 'station', 'Hangar', true)); fill(sid, 1, int(5, 30), SLOTS); }
    else if (x < 0.8032) { const cid = ++id; push(row(cid, pick(CONTAINER_TYPES), 1, station, 'station', 'Hangar', true)); fill(cid, 1, int(10, 200), ['Unlocked']); }
    else push(row(++id, pick(STACK_TYPES), int(1, 1000), station, 'station', rnd() < 0.8 ? 'Hangar' : 'Deliveries'));
  }
  return rows;
}
