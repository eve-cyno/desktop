// The ship table (static/ships.json, generated from the SDE) and the reviewed alias list (static/ship-aliases.json: only words seen in real logs).
// An alias maps a word to a ship name, or with "group:<name>" to a whole group: `shuttles` names no one ship.
export interface Ship { typeId: number; name: string; group: string }
export interface ShipTable { byWord: Map<string, Ship>; longest: number /* the most words in one key */ }

const TABLE_ERROR = 'ship table';
const ALIAS_ERROR = 'ship alias';
const GROUP = 'group:';

export function loadShips(table: unknown, aliases: unknown): ShipTable {
  const t = table as { format?: unknown; ships?: unknown } | null;
  if (t === null || typeof t !== 'object' || t.format !== 1 || !Array.isArray(t.ships)) throw new Error(TABLE_ERROR);
  const a = aliases as { format?: unknown; aliases?: unknown } | null;
  if (a === null || typeof a !== 'object' || a.format !== 1 || a.aliases === null || typeof a.aliases !== 'object') throw new Error(ALIAS_ERROR);

  const byWord = new Map<string, Ship>(); const byName = new Map<string, Ship>(); const groups = new Map<string, Ship>();
  for (const row of t.ships) {
    if (!Array.isArray(row) || typeof row[0] !== 'number' || typeof row[1] !== 'string' || typeof row[2] !== 'string') throw new Error(TABLE_ERROR);
    const s: Ship = { typeId: row[0], name: row[1], group: row[2] };
    byWord.set(s.name.toLowerCase(), s);
    byName.set(s.name, s);
    if (!groups.has(s.group)) groups.set(s.group, { typeId: -1 - groups.size, name: s.group, group: s.group }); // a stand-in: no real ship has a negative id
  }
  for (const [word, to] of Object.entries(a.aliases as Record<string, unknown>)) {
    if (typeof to !== 'string') throw new Error(ALIAS_ERROR);
    const s = to.startsWith(GROUP) ? groups.get(to.slice(GROUP.length)) : byName.get(to);
    if (s === undefined) throw new Error(ALIAS_ERROR);
    byWord.set(word.toLowerCase(), s);
  }
  let longest = 1;
  for (const k of byWord.keys()) longest = Math.max(longest, k.split(' ').length);
  return { byWord, longest };
}
