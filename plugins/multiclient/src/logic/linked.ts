// Linked host groups: the host's character groups as cycle groups. The host owns the name and the members; the plugin keeps, per profile and
// by host group id, the cycle order and the hotkeys (Profile.linked). Pure; no I/O. The cached host answer is data passed in, never read here.
import type { CharKey, LinkedOverride, WindowLite } from './types.js';
import { LIMITS } from './limits.js';
import { cleanText } from './transfer.js';

export const HOST_ID = /^g[1-9]\d{0,8}$/;

export type HostMember = { id: number; name: string };
export type HostGroup = { id: string; name: string; members: HostMember[] };
/** The last good answer of characters.groups() plus characters.list(), joined. */
export type HostAnswer = { groups: HostGroup[] };
type Res<T> = { ok: true; value: T } | { ok: false };

/** A read succeeds only when both calls do. A failed read keeps the previous answer (`prev`): nothing goes dormant because of an error. */
export function applyRead(
  prev: HostAnswer | null,
  groups: Res<readonly { id: string; name: string; characterIds: readonly number[] }[]>,
  list: Res<readonly { id: number; name: string }[]>,
): { answer: HostAnswer | null; failed: boolean } {
  if (!groups.ok || !list.ok) return { answer: prev, failed: true };
  const names = new Map<number, string>();
  for (const c of list.value) names.set(c.id, c.name);
  const out: HostGroup[] = [];
  for (const g of groups.value) {
    if (!HOST_ID.test(g.id) || out.some((x) => x.id === g.id)) continue;
    const members: HostMember[] = [];
    for (const id of g.characterIds) {
      const name = names.get(id);
      if (name !== undefined && !members.some((m) => m.id === id)) members.push({ id, name });
    }
    out.push({ id: g.id, name: cleanText(g.name, LIMITS.nameChars), members }); // the name as the plugin stores and exports it: no zero-width or bidi characters, 40 UTF-16 units, no split pair
  }
  return { answer: { groups: out }, failed: false };
}

/** The CharKey of a host member: a listed client window with its characterId, else a remembered name equal to the member's name
 *  (a key with a client window first, then the lowest key). Null when neither: the member is shown, not cycled. */
export function resolveMember(m: HostMember, windows: readonly WindowLite[], names: Readonly<Record<CharKey, string>>): CharKey | null {
  for (const w of windows) if (w.kind === 'client' && w.key !== null && w.characterId === m.id) return w.key;
  const named = Object.keys(names).filter((k) => Object.hasOwn(names, k) && names[k] === m.name).sort();
  const open = named.find((k) => windows.some((w) => w.kind === 'client' && w.key === k));
  return open ?? named[0] ?? null;
}

export type Row = { id: number; name: string; key: CharKey | null };
export function rowsOf(g: HostGroup, windows: readonly WindowLite[], names: Readonly<Record<CharKey, string>>): Row[] {
  return g.members.map((m) => ({ id: m.id, name: m.name, key: resolveMember(m, windows, names) }));
}
/** The resolved keys of a group in host order, each once. */
export function hostKeysOf(g: HostGroup, windows: readonly WindowLite[], names: Readonly<Record<CharKey, string>>): CharKey[] {
  const out: CharKey[] = [];
  for (const r of rowsOf(g, windows, names)) if (r.key !== null && !out.includes(r.key)) out.push(r.key);
  return out;
}

/** The override order filtered to the current members, then the members not in it in host order; a key once, at most LIMITS.members rows.
 *  The override is not changed: a key that left keeps its place there until the next save of the entry. */
export function effectiveOrder<R extends { key: CharKey | null }>(rows: readonly R[], entry: LinkedOverride | undefined): R[] {
  const out: R[] = [];
  const seen = new Set<CharKey>();
  const take = (r: R): void => { if (out.length >= LIMITS.members) return; if (r.key !== null) { if (seen.has(r.key)) return; seen.add(r.key); } out.push(r); };
  for (const k of entry?.order ?? []) { const r = rows.find((x) => x.key === k); if (r !== undefined) take(r); }
  for (const r of rows) if (r.key === null || !seen.has(r.key)) take(r);
  return out;
}

export type LinkedItem = { host: string; name: string; state: 'live' | 'dormant' | 'unread'; entry?: LinkedOverride; group?: HostGroup };
/** What the settings view lists, in order: live groups in host order (the first LIMITS.groups, plus any later one that has an entry), then the entries
 *  with no live group in stored order. Before any good read (`answer` null) every entry is listed, `unread`. */
export function shownList(answer: HostAnswer | null, entries: readonly LinkedOverride[]): { items: LinkedItem[]; liveTotal: number; shownLive: number; hidden: number } {
  const entryOf = (host: string): LinkedOverride | undefined => entries.find((e) => e.host === host);
  if (answer === null) return { items: entries.map((e) => ({ host: e.host, name: e.name, state: 'unread', entry: e })), liveTotal: 0, shownLive: 0, hidden: 0 };
  const items: LinkedItem[] = [];
  answer.groups.forEach((g, i) => {
    const entry = entryOf(g.id);
    if (i < LIMITS.groups || entry !== undefined) items.push({ host: g.id, name: g.name, state: 'live', group: g, ...(entry ? { entry } : {}) });
  });
  const shownLive = items.length;
  for (const e of entries) if (!answer.groups.some((g) => g.id === e.host)) items.push({ host: e.host, name: e.name, state: 'dormant', entry: e });
  return { items, liveTotal: answer.groups.length, shownLive, hidden: answer.groups.length - shownLive };
}

/** The entries with each stored name set to the host's current name. The same array when nothing changes (no profile write). */
export function syncNames(entries: LinkedOverride[], answer: HostAnswer | null): LinkedOverride[] {
  if (answer === null) return entries;
  let changed = false;
  const out = entries.map((e) => {
    const g = answer.groups.find((x) => x.id === e.host);
    if (g === undefined || g.name === e.name) return e;
    changed = true;
    return { ...e, name: g.name };
  });
  return changed ? out : entries;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
/** An entry that holds nothing: no chord and the host order. It is deleted rather than stored. */
export function entryIsDefault(e: LinkedOverride, hostKeys: readonly CharKey[]): boolean {
  return e.forward.length === 0 && e.backward.length === 0 && (e.order.length === 0 || same(e.order, hostKeys));
}

function put(list: LinkedOverride[], host: string, name: string, patch: Partial<LinkedOverride>, hostKeys: readonly CharKey[]): LinkedOverride[] | null {
  const at = list.findIndex((e) => e.host === host);
  const base: LinkedOverride = at >= 0 ? list[at] : { host, name, order: [], forward: [], backward: [] };
  const next: LinkedOverride = { ...base, ...patch, name };
  if (entryIsDefault(next, hostKeys)) return at >= 0 ? list.filter((_, i) => i !== at) : list;
  if (at < 0) return list.length >= LIMITS.linked ? null : [...list, next];
  return list.map((e, i) => (i === at ? next : e));
}
/** The chords of one direction (1 next, -1 previous) set; the entry is created, or deleted when it is left empty. Null: a new entry would pass LIMITS.linked. */
export function setChords(list: LinkedOverride[], host: string, name: string, dir: 1 | -1, chords: string[], hostKeys: readonly CharKey[]): LinkedOverride[] | null {
  return put(list, host, name, dir === 1 ? { forward: chords } : { backward: chords }, hostKeys);
}
/** The cycle order set (the full effective order as shown). Null: a new entry would pass LIMITS.linked. */
export function setOrder(list: LinkedOverride[], host: string, name: string, order: CharKey[], hostKeys: readonly CharKey[]): LinkedOverride[] | null {
  return put(list, host, name, { order: order.slice(0, LIMITS.members) }, hostKeys);
}
/** "Use the EVE-Cyno order": the order cleared; an entry left with no chord is deleted. */
export function resetOrder(list: LinkedOverride[], host: string, hostKeys: readonly CharKey[]): LinkedOverride[] {
  const e = list.find((x) => x.host === host);
  return e === undefined ? list : (put(list, host, e.name, { order: [] }, hostKeys) as LinkedOverride[]);
}
/** "Forget group": the entry and its chords gone. The same array when there is none. */
export function forget(list: LinkedOverride[], host: string): LinkedOverride[] {
  return list.some((e) => e.host === host) ? list.filter((e) => e.host !== host) : list;
}
