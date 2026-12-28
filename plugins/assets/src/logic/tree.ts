// Tree keys, folder totals, ordering and expand state. Pure; no I/O, no DOM.
// A node key is a path: `o:<owner>/r:<region>/s:<system>/p:<place>/f:<flag>/i:<holder>:<item id>`. `o:` appears only in the owner mode; `f:` is an index into
// the flag table (it only grows, so it is stable); `i:` names an item by its holder and item id, never by row, because the rows of a holder move when another
// holder is swapped. Only `o`, `r`, `s` and `p` keys are meant to be saved (see `persistentKeys`); no code saves them yet.
import { fmtInt, fmtIsk, fmtVolume, plural } from './format.js';
import { NODE_TEXT } from '../strings.js';

export type KeyKind = 'o' | 'r' | 's' | 'p' | 'f' | 'i';
/** `n` is the id of the part; an item part (`i`) also carries its `holder` index. */
export interface KeyPart { kind: KeyKind; n: number; holder?: number }

const KINDS: ReadonlySet<string> = new Set(['o', 'r', 's', 'p', 'f', 'i']);
const PERSISTENT: ReadonlySet<string> = new Set(['o', 'r', 's', 'p']);

const partKey = (p: KeyPart): string => (p.kind === 'i' ? `i:${p.holder}:${p.n}` : `${p.kind}:${p.n}`);
export function buildKey(parts: readonly KeyPart[]): string { return parts.map(partKey).join('/'); }
/** The key of a child; an empty `parent` is the top of the tree. An item (`i`) is named by `n` = item id and `holder`. */
export function childKey(parent: string, kind: KeyKind, n: number, holder?: number): string {
  const seg = partKey({ kind, n, holder });
  return parent === '' ? seg : `${parent}/${seg}`;
}

/** The parts of a key, or null for anything that is not a well-formed key (a message from the page is not trusted). */
export function parseKey(key: string): KeyPart[] | null {
  if (key === '') return null;
  const parts: KeyPart[] = [];
  for (const seg of key.split('/')) {
    const m = /^([a-z]):(0|[1-9][0-9]*)(?::(0|[1-9][0-9]*))?$/.exec(seg);
    if (!m || !KINDS.has(m[1]!)) return null;
    if ((m[1] === 'i') !== (m[3] !== undefined)) return null; // only an item part has a second number, and it always has one
    const n = Number(m[m[3] === undefined ? 2 : 3]);
    if (!Number.isSafeInteger(n)) return null;
    if (m[3] === undefined) { parts.push({ kind: m[1] as KeyKind, n }); continue; }
    const holder = Number(m[2]);
    if (!Number.isSafeInteger(holder)) return null;
    parts.push({ kind: 'i', n, holder });
  }
  return parts;
}

/** The levels above a place: region and system when both are known, otherwise none (the place then sits at level 1 after the regions). */
export function placeChain(root: { id: number; systemId: number | null; regionId: number | null }): KeyPart[] {
  const place: KeyPart = { kind: 'p', n: root.id };
  return root.regionId !== null && root.systemId !== null ? [{ kind: 'r', n: root.regionId }, { kind: 's', n: root.systemId }, place] : [place];
}

/** True for keys made only of owner, region, system and place parts: the keys `tree:open` keeps. */
export function isPersistentKey(key: string): boolean {
  const parts = parseKey(key);
  return parts !== null && parts.every(p => PERSISTENT.has(p.kind));
}
export function persistentKeys(keys: Iterable<string>): string[] {
  const out: string[] = [];
  for (const k of keys) if (isPersistentKey(k)) out.push(k);
  return out;
}

/** The keys of the open nodes. */
export class ExpandState {
  private readonly keys = new Set<string>();
  isOpen(key: string): boolean { return this.keys.has(key); }
  set(key: string, open: boolean): void { if (open) this.keys.add(key); else this.keys.delete(key); }
  /** Closes every node below `key` (not `key` itself). */
  closeUnder(key: string): void {
    const prefix = `${key}/`;
    for (const k of [...this.keys]) if (k.startsWith(prefix)) this.keys.delete(k);
  }
  clear(): void { this.keys.clear(); }
  load(keys: Iterable<string>): void { this.keys.clear(); for (const k of keys) this.keys.add(k); }
  all(): string[] { return [...this.keys]; }
  persistent(): string[] { return persistentKeys(this.keys); }
}

export interface Totals { items: number; value: number; unpriced: number; volume: number }
export const emptyTotals = (): Totals => ({ items: 0, value: 0, unpriced: 0, volume: 0 });
export function addTotals(into: Totals, t: Totals): void { into.items += t.items; into.value += t.value; into.unpriced += t.unpriced; into.volume += t.volume; }

/** Volume of a row: `quantity` units of the packaged volume for rows that are not single items when the pack has it, else of the full volume; 0 for a type the pack lacks. */
export function rowVolume(quantity: number, singleton: boolean, type: { volume: number | null; packaged: number | null } | undefined): number {
  if (!type) return 0;
  const v = !singleton && type.packaged !== null ? type.packaged : type.volume;
  return v === null ? 0 : quantity * v;
}

/** What the order of the children of a node compares: container or ship rows and flag folders are folders. */
export interface Orderable { folder: boolean; value: number; row: number }
/** Folders first, then by value, highest first (a missing value last), ties by row. */
export function compareChildren(a: Orderable, b: Orderable): number {
  if (a.folder !== b.folder) return a.folder ? -1 : 1;
  const av = Number.isNaN(a.value) ? -Infinity : a.value, bv = Number.isNaN(b.value) ? -Infinity : b.value;
  if (av !== bv) return av > bv ? -1 : 1;
  return a.row - b.row;
}

/** `<n> items · <isk> ISK · <v> m³` (volume omitted for an owner row); the tooltip names the rows without a price. Value is a dash when no row has a price: never 0. */
export function describeTotals(t: Totals, withVolume: boolean): { meta: string; title: string } {
  const isk = t.items - t.unpriced > 0 ? `${fmtIsk(t.value)} ISK` : fmtIsk(NaN);
  const parts = [plural(t.items, 'item'), isk];
  if (withVolume) parts.push(fmtVolume(t.volume));
  return { meta: parts.join(' · '), title: t.unpriced > 0 ? NODE_TEXT.withoutPrice(fmtInt(t.unpriced)) : '' };
}
