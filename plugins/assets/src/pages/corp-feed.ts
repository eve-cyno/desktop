// What the corporation views read from the store: the corporations the scope menu lists with their state, the corporation names and the division
// names. Nothing here draws or writes; the rules are logic/corp.ts (reader, state), the SQL is store/queries-corp.ts.
import type { Store } from '../store/store.js';
import type { SqlValue } from '../ports.js';
import { corpDataQuery, corpNamesQuery, divisionNamesQuery, linksQuery, linkFromRow } from '../store/queries-corp.js';
import { chooseReader, corporationsOf, corpState, divisionLabel, enabledMembers, type CorpMember } from '../logic/corp.js';
import type { JobState } from '../logic/backoff.js';

/** One corporation of the scope menu. */
export interface CorpEntry {
  id: number; name: string;
  /** `read`: an enabled character reads it; `needs_director`: enabled characters, none with a role; `off`: no enabled character; `gone`: off, with rows kept (Clear its data). */
  state: 'read' | 'needs_director' | 'off' | 'gone';
  /** The reader (state `read`), by the character list's name. */
  reader: { id: number; name: string } | null;
  /** The enabled characters, in the host's order, the reader flagged (the submenu `Read with`). */
  enabled: { id: number; name: string; reader: boolean }[];
  /** The time of the newest good corporation read (the `gone` state and its confirm). */
  dataAt: number | null;
  /** The listed characters linked to the corporation (the owners of a scope's `owner_ref` rows). */
  members: number[];
}

export interface CorpWorld {
  entries: CorpEntry[];
  /** The corporation names by id; a corporation without a name yet is not listed. */
  names: Map<number, string>;
  /** `hangar` and `wallet` division names by corporation id, then division number. */
  hangar: Map<number, Map<number, string>>;
  wallet: Map<number, Map<number, string>>;
}

const named = (m: Map<number, Map<number, string>>, corp: number): Map<number, string> => { let x = m.get(corp); if (!x) m.set(corp, x = new Map()); return x; };

/** The names of the corporations and of their divisions. A division without a name is absent (its label is `Division <n>`). */
export async function readCorpNames(store: Pick<Store, 'all'>): Promise<Pick<CorpWorld, 'names' | 'hangar' | 'wallet'>> {
  return namesOf(await Promise.all([store.all(corpNamesQuery()), store.all(divisionNamesQuery())]));
}
function namesOf([n, d]: [{ rows: SqlValue[][] }, { rows: SqlValue[][] }]): Pick<CorpWorld, 'names' | 'hangar' | 'wallet'> {
  const names = new Map<number, string>();
  for (const r of n.rows) if (!names.has(Number(r[0]))) names.set(Number(r[0]), String(r[2]));
  const hangar = new Map<number, Map<number, string>>(), wallet = new Map<number, Map<number, string>>();
  for (const r of d.rows) {
    if (typeof r[3] !== 'string' || r[3].trim() === '') continue;
    named(r[1] === 'wallet' ? wallet : hangar, Number(r[0])).set(Number(r[2]), r[3]);
  }
  return { names, hangar, wallet };
}

/**
 * The corporations of the characters the host lists (no NPC corporation), in the order of their first member in the host's list. `declined`: the plugin does not hold the
 * corporation scopes, so every corporation reads as off (or gone, when rows are kept). A corporation without a stored name is left out until its name is read.
 */
export async function readCorporations(
  store: Pick<Store, 'all'>, chars: ReadonlyArray<{ id: number; name: string }>, isDeclined: boolean | Promise<boolean>,
): Promise<CorpWorld & { declined: boolean }> {
  const order = chars.map((c) => c.id), who = new Map(chars.map((c) => [c.id, c.name]));
  // one round of reads (the page waits for it at mount): the grant is read beside the store
  const [links, data, nameRows, divRows, declined] = await Promise.all([
    store.all(linksQuery()), store.all(corpDataQuery()), store.all(corpNamesQuery()), store.all(divisionNamesQuery()), isDeclined,
  ]);
  const names = namesOf([nameRows, divRows]);
  const members: CorpMember[] = links.rows.map(linkFromRow).filter((l) => who.has(l.ownerCharId)).map((l) => ({
    charId: l.ownerCharId, corporationId: l.corporationId, roles: l.roles, rolesState: (declined ? 'never' : l.rolesState) as JobState, isReader: l.isReader,
  }));
  const dataAt = new Map<number, number>();
  for (const r of data.rows) dataAt.set(Number(r[0]), Math.max(dataAt.get(Number(r[0])) ?? 0, Number(r[3])));
  const entries: CorpEntry[] = [];
  for (const id of corporationsOf(members, order)) {
    const name = names.names.get(id);
    if (name === undefined) continue;
    const mine = members.filter((m) => m.corporationId === id);
    const st = corpState(mine, order);
    const on = enabledMembers(mine, order);
    const reader = st.kind === 'read' ? chooseReader(mine, order) : null;
    const at = dataAt.get(id) ?? null;
    entries.push({
      id, name, state: st.kind === 'off' && at !== null ? 'gone' : st.kind === 'off' ? 'off' : st.kind,
      reader: reader === null ? null : { id: reader, name: who.get(reader)! },
      enabled: on.map((m) => ({ id: m.charId, name: who.get(m.charId)!, reader: m.charId === (reader ?? chooseReader(mine, order)) })),
      dataAt: at, members: mine.map((m) => m.charId),
    });
  }
  return { entries, declined, ...names };
}
