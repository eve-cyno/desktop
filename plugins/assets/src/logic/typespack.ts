// Decoder of the sde.types pack, format 1 (the `manufacturing`, `materials` and `portion` keys are optional). Throws Error('pack format') on anything else.
export const SHIP_CATEGORY = 6; // the pack has no ship flag; checked against the categories name at decode
export interface TypeInfo {
  id: number; name: string; group: number; groupName: string | null; category: number | null; categoryName: string | null;
  volume: number | null; packaged: number | null; market: number | null;
}
export interface StationInfo { name: string; systemId: number }
/** What one manufacturing run of a blueprint makes: the product and the units per run (at least 1). */
export interface ManufacturingInfo { productTypeId: number; quantity: number }
/** One reprocessing output of a type: the material and the units made per batch (one portion). */
export interface MaterialInfo { materialTypeId: number; quantity: number }
export interface TypesPack {
  version: string;
  typeCount: number;
  stationCount: number;
  type(id: number): TypeInfo | undefined;
  /** The type name, or `Unknown type <id>` for an id in no pack. */
  typeName(id: number): string;
  isShip(id: number): boolean;
  isContainer(id: number): boolean;
  /** Type ids of ships and containers (the name candidates). */
  shipOrContainerIds(): Set<number>;
  /** Volume per unit; singletons use `volume`, stacks the packaged volume when the pack has one. Null for an unknown type. */
  unitVolume(id: number, isSingleton: boolean): number | null;
  station(id: number): StationInfo | undefined;
  /** Ids of the NPC stations (the root ids the Places count skips). */
  stationIds(): Set<number>;
  /** Every type id of the pack, in pack order (the type search of the stockpile editor reads it). */
  typeIds(): number[];
  /** Product and units per run of a manufacturing blueprint (public decoder API; the stockpile page reads `manufacturingFor`); undefined for a blueprint in no pack (or a pack from before the `manufacturing` key). */
  manufacturingOf(blueprintTypeId: number): ManufacturingInfo | undefined;
  /** Blueprint type id to `[product, units per run]`, for the blueprints whose pack product is one of `productTypeIds` (the map a job count query takes; it matches the product too). */
  manufacturingFor(productTypeIds: readonly number[]): Record<number, [number, number]>;
  /** Reprocessing outputs per batch of a type, in material id order; undefined for a type with none (or a pack from before the `materials` key). */
  materialsOf(typeId: number): MaterialInfo[] | undefined;
  /** True when some type reprocesses into this one (its id is in the `material` column of the pack's materials table): a mineral, an isotope, a moon material. */
  isMaterial(typeId: number): boolean;
  /** Units one reprocessing batch takes: the pack's portion size above 1, else 1 (also for a pack from before the `portion` key). */
  portionOf(typeId: number): number;
}

const FORMAT_ERROR = 'pack format';
const bad = (): never => { throw new Error(FORMAT_ERROR); };

function column(v: unknown, n: number, kind: 'number' | 'string', nullable = false): any[] {
  if (!Array.isArray(v) || v.length !== n) return bad();
  for (const e of v) {
    if (nullable && e === null) continue;
    if (kind === 'string' ? typeof e !== 'string' : typeof e !== 'number' || !Number.isFinite(e)) return bad();
  }
  return v;
}
const columns = (o: any, keys: string[]): number => {
  if (!o || typeof o !== 'object' || !Array.isArray(o[keys[0]!])) return bad();
  return o[keys[0]!].length;
};

export function decodeTypes(bytes: Uint8Array, version?: string): TypesPack {
  let p: any;
  try { p = JSON.parse(new TextDecoder().decode(bytes)); } catch { return bad(); }
  if (!p || typeof p !== 'object' || p.format !== 1 || !Array.isArray(p.categories) || !Array.isArray(p.containerGroups)) return bad();

  const categoryName = new Map<number, string>();
  for (const c of p.categories) {
    if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'string') return bad();
    categoryName.set(c[0], c[1]);
  }
  if (categoryName.get(SHIP_CATEGORY) !== 'Ship') return bad();
  const containerGroups = new Set<number>(column(p.containerGroups, p.containerGroups.length, 'number'));

  const gn = columns(p.groups, ['id']);
  const gId = column(p.groups.id, gn, 'number'), gName = column(p.groups.name, gn, 'string'), gCat = column(p.groups.category, gn, 'number');
  const groupIndex = new Map<number, number>();
  for (let i = 0; i < gn; i++) groupIndex.set(gId[i], i);

  const tn = columns(p.types, ['id']);
  const tId = column(p.types.id, tn, 'number'), tName = column(p.types.name, tn, 'string'), tGroup = column(p.types.group, tn, 'number');
  const tVolume = column(p.types.volume, tn, 'number', true), tPackaged = column(p.types.packaged, tn, 'number', true), tMarket = column(p.types.market, tn, 'number', true);
  const typeIndex = new Map<number, number>();
  for (let i = 0; i < tn; i++) typeIndex.set(tId[i], i);

  const sn = columns(p.stations, ['id']);
  const sId = column(p.stations.id, sn, 'number'), sName = column(p.stations.name, sn, 'string'), sSys = column(p.stations.system, sn, 'number');
  const stationIndex = new Map<number, number>();
  for (let i = 0; i < sn; i++) stationIndex.set(sId[i], i);

  // `manufacturing` is optional: a pack from before it reads as no blueprint known. When present it must be well formed.
  const mfgBp: number[] = [], mfgProduct: number[] = [], mfgQty: number[] = [];
  if (p.manufacturing !== undefined) {
    const mn = columns(p.manufacturing, ['blueprint']);
    mfgBp.push(...column(p.manufacturing.blueprint, mn, 'number'));
    mfgProduct.push(...column(p.manufacturing.product, mn, 'number'));
    mfgQty.push(...column(p.manufacturing.quantity, mn, 'number'));
    if (!mfgQty.every((q) => Number.isInteger(q) && q >= 1)) bad();
  }
  // `materials` and `portion` are optional the same way (no data: nothing is reprocessable, every portion reads 1).
  const materialsByType = new Map<number, MaterialInfo[]>();
  const materialIds = new Set<number>();
  if (p.materials !== undefined) {
    const rn = columns(p.materials, ['type']);
    const rType = column(p.materials.type, rn, 'number'), rMat = column(p.materials.material, rn, 'number'), rQty = column(p.materials.quantity, rn, 'number');
    for (let i = 0; i < rn; i++) {
      if (!Number.isInteger(rQty[i]) || rQty[i] < 1) bad();
      materialIds.add(rMat[i]);
      const l = materialsByType.get(rType[i]);
      if (l) l.push({ materialTypeId: rMat[i], quantity: rQty[i] }); else materialsByType.set(rType[i], [{ materialTypeId: rMat[i], quantity: rQty[i] }]);
    }
  }
  const portionByType = new Map<number, number>();
  if (p.portion !== undefined) {
    const pn = columns(p.portion, ['type']);
    const pType = column(p.portion.type, pn, 'number'), pSize = column(p.portion.size, pn, 'number');
    for (let i = 0; i < pn; i++) {
      if (!Number.isInteger(pSize[i]) || pSize[i] <= 1) bad();
      portionByType.set(pType[i], pSize[i]);
    }
  }
  const mfgIndex = new Map<number, number>();
  mfgBp.forEach((b, i) => mfgIndex.set(b, i));
  let mfgByProduct: Map<number, number[]> | undefined;

  const categoryOf = (i: number): number | null => { const g = groupIndex.get(tGroup[i]); return g === undefined ? null : gCat[g]; };
  const ships = (): number[] => { const out: number[] = []; for (let i = 0; i < tn; i++) if (categoryOf(i) === SHIP_CATEGORY) out.push(tId[i]); return out; };

  return {
    version: version ?? (typeof p.version === 'string' ? p.version : ''),
    typeCount: tn,
    stationCount: sn,
    type(id) {
      const i = typeIndex.get(id);
      if (i === undefined) return undefined;
      const g = groupIndex.get(tGroup[i]);
      const cat = categoryOf(i);
      return {
        id, name: tName[i], group: tGroup[i], groupName: g === undefined ? null : gName[g],
        category: cat, categoryName: cat === null ? null : categoryName.get(cat) ?? null,
        volume: tVolume[i], packaged: tPackaged[i], market: tMarket[i],
      };
    },
    typeName(id) { const i = typeIndex.get(id); return i === undefined ? `Unknown type ${id}` : tName[i]; },
    isShip(id) { const i = typeIndex.get(id); return i !== undefined && categoryOf(i) === SHIP_CATEGORY; },
    isContainer(id) { const i = typeIndex.get(id); return i !== undefined && containerGroups.has(tGroup[i]); },
    shipOrContainerIds() {
      const out = new Set<number>(ships());
      for (let i = 0; i < tn; i++) if (containerGroups.has(tGroup[i])) out.add(tId[i]);
      return out;
    },
    unitVolume(id, isSingleton) {
      const i = typeIndex.get(id);
      if (i === undefined) return null;
      return isSingleton ? tVolume[i] : tPackaged[i] ?? tVolume[i];
    },
    stationIds() { return new Set<number>(sId); },
    typeIds() { return [...tId]; },
    manufacturingOf(bp) { const i = mfgIndex.get(bp); return i === undefined ? undefined : { productTypeId: mfgProduct[i], quantity: mfgQty[i] }; },
    materialsOf(typeId) { return materialsByType.get(typeId)?.map(x => ({ ...x })); },
    isMaterial(typeId) { return materialIds.has(typeId); },
    portionOf(typeId) { return portionByType.get(typeId) ?? 1; },
    manufacturingFor(productTypeIds) {
      if (mfgByProduct === undefined) {
        mfgByProduct = new Map();
        mfgProduct.forEach((prod, i) => { const l = mfgByProduct!.get(prod); if (l) l.push(i); else mfgByProduct!.set(prod, [i]); });
      }
      const out: Record<number, [number, number]> = {};
      for (const prod of productTypeIds) for (const i of mfgByProduct.get(prod) ?? []) out[mfgBp[i]!] = [prod, mfgQty[i]!];
      return out;
    },
    station(id) { const i = stationIndex.get(id); return i === undefined ? undefined : { name: sName[i], systemId: sSys[i] }; },
  };
}
