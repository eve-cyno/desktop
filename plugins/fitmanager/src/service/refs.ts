// Session refs: every id that crosses the evecyno.fit service (fit, folder or collection, character) is a random token of this page.
// A library row id of an in-game fit holds the character id, so a token is never derived from an id; it is drawn, kept in page memory and mapped back here.
// A new page draws new tokens. An unknown token, or one of another kind, maps to null.
// A selection ref (`s_`) names the fits of one ask over 50 fits: a new token per call, never the same token for the same fits, so a ref of one ask is never the
// ref of another. The table keeps the last SELECTIONS_MAX of them; the service drops a selection when its ask ends (handlers.ts), so a ref lives at most as long as its ask.

/** The most selections a page keeps; the ninth drops the oldest. */
export const SELECTIONS_MAX = 8;

/** One selection: the library ids in the order the ask sent them, and the characters that own the in-game fits among them. Page memory; never crosses the service. */
export interface Selection { ids: readonly string[]; owners: ReadonlySet<number> }

export interface SessionRefs {
  fitRef(id: string): string;
  fitId(ref: string): string | null;
  groupRef(id: string): string;
  groupId(ref: string): string | null;
  charRef(id: number): string;
  charId(ref: string): number | null;
  /** A new `s_` token for these fits (a copy: a later change to the array changes nothing). */
  selectionRef(fits: readonly { id: string; owner: number | null }[]): string;
  /** The selection of a token, or null for an unknown, dropped or evicted one, or a token of another kind. */
  selection(ref: string): Selection | null;
  /** Forgets a selection at once (its ask ended, or its askStart failed). Unknown tokens are ignored. */
  dropSelection(ref: string): void;
  /** Forgets every selection (the assist stops: the service and its ask bindings go, so no ref of it may outlive them as a pending one). */
  clearSelections(): void;
}

/** Fills the array with random bytes; `crypto.getRandomValues` by default (injectable for tests). */
export type RandomBytes = (bytes: Uint8Array<ArrayBuffer>) => void;

const defaultRandom: RandomBytes = (b) => { globalThis.crypto.getRandomValues(b); };

interface Table<T> { to: Map<T, string>; from: Map<string, T> }

export function createSessionRefs(random: RandomBytes = defaultRandom): SessionRefs {
  const used = new Set<string>();
  const draw = (prefix: string): string => {
    for (;;) {
      const b = new Uint8Array(8);
      random(b);
      let hex = '';
      for (const x of b) hex += x.toString(16).padStart(2, '0');
      const token = `${prefix}_${hex}`;
      if (!used.has(token)) { used.add(token); return token; }
    }
  };
  const table = <T>(): Table<T> => ({ to: new Map(), from: new Map() });
  const ref = <T>(t: Table<T>, prefix: string, id: T): string => {
    let r = t.to.get(id);
    if (r === undefined) { r = draw(prefix); t.to.set(id, r); t.from.set(r, id); }
    return r;
  };
  const fits = table<string>(); const groups = table<string>(); const chars = table<number>();
  /** In insertion order, so the first key is the oldest. Owners kept as an array: `selection` hands out a fresh Set, so no caller can change the table. */
  const selections = new Map<string, { ids: readonly string[]; owners: readonly number[] }>();
  return {
    fitRef: (id) => ref(fits, 'f', id),
    fitId: (r) => fits.from.get(r) ?? null,
    groupRef: (id) => ref(groups, 'g', id),
    groupId: (r) => groups.from.get(r) ?? null,
    charRef: (id) => ref(chars, 'c', id),
    charId: (r) => chars.from.get(r) ?? null,
    selectionRef(list) {
      const token = draw('s');
      const owners = [...new Set(list.map((f) => f.owner).filter((o): o is number => o !== null))];
      selections.set(token, { ids: Object.freeze(list.map((f) => f.id)), owners: Object.freeze(owners) });
      while (selections.size > SELECTIONS_MAX) selections.delete(selections.keys().next().value as string);
      return token;
    },
    selection(r) {
      const s = selections.get(r);
      return s === undefined ? null : { ids: s.ids, owners: new Set(s.owners) };
    },
    dropSelection(r) { selections.delete(r); },
    clearSelections() { selections.clear(); },
  };
}
