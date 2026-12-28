// Pack bytes for the data fake: sde.types in format 1 (columnar), sde.universe in host format 1.

export interface TypeDef { id: number; name: string; group: number; volume: number | null; packaged: number | null; market: number | null }

export const CATEGORIES: [number, string][] = [[6, 'Ship'], [2, 'Celestial'], [4, 'Material'], [7, 'Module'], [9, 'Blueprint']];
export const GROUPS: { id: number; name: string; category: number }[] = [
  { id: 25, name: 'Frigate', category: 6 }, { id: 28, name: 'Industrial', category: 6 }, { id: 419, name: 'Combat Battlecruiser', category: 6 },
  { id: 12, name: 'Cargo Container', category: 2 }, { id: 340, name: 'Secure Cargo Container', category: 2 }, { id: 448, name: 'Audit Log Secure Container', category: 2 },
  { id: 18, name: 'Mineral', category: 4 }, { id: 38, name: 'Shield Extender', category: 7 }, { id: 53, name: 'Energy Weapon', category: 7 },
  { id: 105, name: 'Combat Battlecruiser Blueprint', category: 9 },
];
export const CONTAINER_GROUPS = [12, 340, 448];
// Ship and container type ids, for the fixtures.
export const T = {
  tritanium: 34, pyerite: 35, mexallon: 36, isogen: 37, nocxium: 38,
  shieldExtender: 3841, laser: 2048, laser2: 2281,
  rifter: 587, mammoth: 652, drake: 24698, drakeBpc: 24699,
  cargoContainer: 3296, secureContainer: 3293, auditContainer: 17366,
  missing: 999999, // in no pack
} as const;
export const TYPES: TypeDef[] = [
  { id: 34, name: 'Tritanium', group: 18, volume: 0.01, packaged: null, market: 1 },
  { id: 35, name: 'Pyerite', group: 18, volume: 0.01, packaged: null, market: 1 },
  { id: 36, name: 'Mexallon', group: 18, volume: 0.01, packaged: null, market: 1 },
  { id: 37, name: 'Isogen', group: 18, volume: 0.01, packaged: null, market: 1 },
  { id: 38, name: 'Nocxium', group: 18, volume: 0.01, packaged: null, market: 1 },
  { id: 3841, name: 'Large Shield Extender II', group: 38, volume: 50, packaged: null, market: 2 },
  { id: 2048, name: 'Medium Pulse Laser II', group: 53, volume: 10, packaged: null, market: 2 },
  { id: 2281, name: 'Heavy Pulse Laser II', group: 53, volume: 20, packaged: null, market: 2 },
  { id: 587, name: 'Rifter', group: 25, volume: 27289, packaged: 2500, market: 3 },
  { id: 652, name: 'Mammoth', group: 28, volume: 255000, packaged: 10000, market: 3 },
  { id: 24698, name: 'Drake', group: 419, volume: 252000, packaged: 15000, market: 3 },
  { id: 24699, name: 'Drake Blueprint', group: 105, volume: 0.01, packaged: null, market: null },
  { id: 3296, name: 'Cargo Container', group: 12, volume: 1000, packaged: 1000, market: 4 },
  { id: 3293, name: 'Large Secure Container', group: 340, volume: 1000, packaged: 1000, market: 4 },
  { id: 17366, name: 'Station Container', group: 448, volume: 10000, packaged: 10000, market: null },
];

const REAL_STATIONS: [number, string, number][] = [
  [60003760, 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', 30000142],
  [60008494, 'Amarr VIII (Oris) - Emperor Family Academy', 30002187],
  [60011866, 'Dodixie IX - Moon 20 - Federation Navy Assembly Plant', 30002659],
  [60004588, 'Rens VI - Moon 8 - Brutor Tribe Treasury', 30002510],
  [60005686, 'Hek VIII - Moon 12 - Boundless Creation Factory', 30002053],
];
const SYSTEMS = [30000142, 30002187, 30002659, 30002510, 30002053];
export const STATION_IDS: number[] = [...REAL_STATIONS.map(s => s[0]), ...Array.from({ length: 35 }, (_, i) => 60010000 + i)];
const STATIONS: [number, string, number][] = [...REAL_STATIONS, ...STATION_IDS.slice(5).map((id, i): [number, string, number] => [id, `Test Station ${i + 1}`, SYSTEMS[i % SYSTEMS.length]!])];

/** Manufacturing quantities of the `manufacturing` key: [blueprint type id, product type id, units per run], ascending by blueprint. */
export const MANUFACTURING: [number, number, number][] = [[1001, 34, 100], [1002, 35, 1], [1003, 24698, 1], [1004, 3296, 5], [1005, 34, 5]];

/** Reprocessing rows of the `materials` key: [type id, material type id, quantity], ascending by type then material. */
export const MATERIALS: [number, number, number][] = [[587, 34, 1000], [587, 35, 200], [T.mammoth, 34, 300]];
/** Portion sizes of the `portion` key: [type id, size], only sizes above 1, ascending by type. */
export const PORTIONS: [number, number][] = [[T.tritanium, 100], [T.rifter, 5]];

export interface TypesPackOptions {
  dropTypes?: number[]; version?: string; /** null leaves the key out (a pack from before it). */ manufacturing?: [number, number, number][] | null;
  /** null leaves the key out. */ materials?: [number, number, number][] | null; /** null leaves the key out. */ portion?: [number, number][] | null;
  /** Extra top-level keys a newer pack may carry (the reader ignores them). */ extra?: Record<string, unknown>;
}

export function typesPackBytes(o: TypesPackOptions = {}): Uint8Array {
  const types = TYPES.filter(t => !o.dropTypes?.includes(t.id));
  const pack = {
    format: 1, id: 'sde.types', version: o.version ?? 'test',
    categories: CATEGORIES,
    groups: { id: GROUPS.map(g => g.id), name: GROUPS.map(g => g.name), category: GROUPS.map(g => g.category) },
    containerGroups: [...CONTAINER_GROUPS].sort((a, b) => a - b),
    types: { id: types.map(t => t.id), name: types.map(t => t.name), group: types.map(t => t.group), volume: types.map(t => t.volume), packaged: types.map(t => t.packaged), market: types.map(t => t.market) },
    stations: { id: STATIONS.map(s => s[0]), name: STATIONS.map(s => s[1]), system: STATIONS.map(s => s[2]) },
    ...(o.manufacturing === null ? {} : { manufacturing: { blueprint: (o.manufacturing ?? MANUFACTURING).map(m => m[0]), product: (o.manufacturing ?? MANUFACTURING).map(m => m[1]), quantity: (o.manufacturing ?? MANUFACTURING).map(m => m[2]) } }),
    ...(o.materials === null ? {} : { materials: { type: (o.materials ?? MATERIALS).map(m => m[0]), material: (o.materials ?? MATERIALS).map(m => m[1]), quantity: (o.materials ?? MATERIALS).map(m => m[2]) } }),
    ...(o.portion === null ? {} : { portion: { type: (o.portion ?? PORTIONS).map(m => m[0]), size: (o.portion ?? PORTIONS).map(m => m[1]) } }),
    ...o.extra,
  };
  return new TextEncoder().encode(JSON.stringify(pack));
}

export function universePackBytes(): Uint8Array {
  const pack = {
    format: 1, id: 'sde.universe', version: 'test',
    regions: [[10000002, 'The Forge'], [10000043, 'Domain'], [10000032, 'Sinq Laison']],
    systems: {
      id: [...SYSTEMS, 30000144, 30000001, 30000002],
      name: ['Jita', 'Amarr', 'Dodixie', 'Rens', 'Hek', 'Perimeter', 'Tanoo', 'Sist'],
      region: [10000002, 10000043, 10000032, 10000030, 10000042, 10000002, 10000002, 10000002],
    },
    gates: [[30000142, 30000144], [30000144, 30000142]],
  };
  return new TextEncoder().encode(JSON.stringify(pack));
}
