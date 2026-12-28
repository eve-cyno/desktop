// Which items the Buy of a group set. Such a Buy also hides the group's items that its own bought items are made from, so the group's Build
// cannot find them among the rows: it takes them back from here. An item the player bought on its own is never in here, so it stays bought.
// Kept beside the set of bought items, not in the draft: a restored draft, like a new target, starts without it. The changes of the page (m1.ts)
// carry it with each Buy, so Undo and Reset set back whose Buy it was, also after Review and Back.

/** Item key to the group whose Buy set it. */
const kept = new WeakMap<ReadonlySet<string>, Map<string, string>>();
const keptOf = (dec: ReadonlySet<string>): Map<string, string> => {
  let by = kept.get(dec);
  if (by === undefined) kept.set(dec, by = new Map());
  return by;
};

/** The Buy of a group: every one of `keys` is bought. One that was bought before stays the player's own (or the other group's). */
export function buyGroup(dec: Set<string>, id: string, keys: readonly string[]): void {
  const by = keptOf(dec);
  for (const k of keys) if (!dec.has(k)) { dec.add(k); by.set(k, id); }
}
/** The items the Build of a group turns to Build: those its Buy had set, hidden ones too. When none of `keys`, its items on the page, is one of them: all of `keys` as well. */
export function buildsOf(dec: ReadonlySet<string>, id: string, keys: readonly string[]): string[] {
  const mine = [...keptOf(dec)].filter(([k, g]) => g === id && dec.has(k)).map(([k]) => k);
  return keys.some((k) => mine.includes(k)) ? mine : [...new Set([...mine, ...keys])];
}
/** `key` is decided by something other than the Buy of a group. */
export const decidedAlone = (dec: ReadonlySet<string>, key: string): void => { keptOf(dec).delete(key); };
/** Which group's Buy set each bought item. */
export const ownersOf = (dec: ReadonlySet<string>): ReadonlyMap<string, string> => keptOf(dec);
/** `dec` is a new set of bought items, with the owners `by` of those it holds. */
export const setOwners = (dec: ReadonlySet<string>, by: ReadonlyMap<string, string>): void => { kept.set(dec, new Map([...by].filter(([k]) => dec.has(k)))); };
