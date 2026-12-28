// The order projects run and reserve in: `settings.priority` first, in its order; then the rest by the index
// `createdAt`, then by id. Pure: the caller filters by status (only active projects reserve and run in the background).
import type { ProjectEntry, Settings } from '../store/schema.js';

export function projectOrder(index: readonly ProjectEntry[], settings: Readonly<Settings>): ProjectEntry[] {
  const byId = new Map(index.map((e) => [e.id, e]));
  const out: ProjectEntry[] = [];
  const placed = new Set<string>();
  for (const id of settings.priority ?? []) {
    const e = byId.get(id);
    if (e === undefined || placed.has(id)) continue;
    placed.add(id);
    out.push(e);
  }
  const rest = index.filter((e) => !placed.has(e.id));
  rest.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [...out, ...rest];
}
