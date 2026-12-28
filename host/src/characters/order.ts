// The user's order of the characters: <userData>/character-order.json ({version: 1, ids}), written atomically like the other
// host settings. Pure (no Electron). The order is applied, never trusted: an id the vault does not hold is ignored, a character the order
// does not list keeps its own place after the listed ones (a new character joins the end of its group), and a corrupt file is moved
// aside so the lists fall back to the vault order; the character list itself never comes from here. A file from a newer version is
// read-only (never rewritten or moved aside): the session's order stays in memory. Never logs an id.
import { readJsonDetailed, writeFileAtomic } from '../atomicfile';
import type { ReadIO } from '../atomicfile';

const MAX_IDS = 1024;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string => (e as { code?: unknown })?.code as string ?? 'error';
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** Positive safe integers in their order, without duplicates, at most MAX_IDS; anything else is dropped. */
function clean(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const n of v) {
    if (out.length >= MAX_IDS) break;
    if (isId(n) && !seen.has(n)) { seen.add(n); out.push(n); }
  }
  return out;
}

/** `items` sorted by `order`: the listed ones first, in the order's sequence; the others after, in their own order. A new array. */
export function byOrder<T>(items: readonly T[], idOf: (t: T) => number, order: readonly number[]): T[] {
  if (order.length === 0) return items.slice();
  const rank = new Map<number, number>();
  order.forEach((id, i) => { if (!rank.has(id)) rank.set(id, i); });
  return items.map((t, i) => ({ t, i, r: rank.get(idOf(t)) ?? Infinity }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r < b.r ? -1 : 1))
    .map(x => x.t);
}

/** `ids` sorted by `order` (see byOrder). */
export function idsByOrder(ids: readonly number[], order: readonly number[]): number[] { return byOrder(ids, id => id, order); }

export class CharacterOrder {
  private list: number[] = [];
  private locked = false;
  private fns: (() => void)[] = [];

  constructor(private readonly file: string, io?: ReadIO) {
    const r = readJsonDetailed(file, v => isObj(v) && typeof v.version === 'number' && Number.isInteger(v.version) && v.version >= 1, io);
    if (r.status === 'busy') { this.locked = true; console.warn('character order: file busy, changes stay in memory this session'); return; }
    if (r.status !== 'ok') return; // missing, or set aside as corrupt: no order, the vault's
    const v = r.value as Record<string, unknown>;
    if (v.version !== 1) { this.locked = true; console.warn('character order: file is from a newer version, kept as it is'); return; }
    this.list = clean(v.ids);
  }

  /** The stored order, first to last (may name ids the vault no longer holds: the lists ignore them). */
  ids(): number[] { return this.list.slice(); }

  /** Replaces the order (cleaned); a change is written and announced. */
  set(ids: readonly number[]): void {
    const next = clean(ids);
    if (next.length === this.list.length && next.every((n, i) => n === this.list[i])) return;
    this.list = next;
    this.changed();
  }

  /** Forgets the ids that are not in `keep` (characters that left the vault); written when something went. */
  keep(keep: ReadonlySet<number>): void {
    const next = this.list.filter(n => keep.has(n));
    if (next.length !== this.list.length) { this.list = next; this.changed(); }
  }

  onChange(fn: () => void): void { this.fns.push(fn); }

  private changed(): void {
    this.save();
    for (const f of this.fns) try { f(); } catch { /* a listener must not stop the store */ }
  }
  private save(): void {
    if (this.locked) return;
    try { writeFileAtomic(this.file, JSON.stringify({ version: 1, ids: this.list })); }
    catch (e) { console.warn(`character order: not saved (${codeOf(e)})`); }
  }
}
