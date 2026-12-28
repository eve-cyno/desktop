// Character groups: host data, the user's own named sets of vault characters. Pure (no Electron). A plugin never edits them; it reads
// them through `characters.groups`, filtered to its grant. The file is groups.json in the host's user data. Never logs a name or an id.
import { readJsonDetailed, writeFileAtomic } from './atomicfile';
import type { ReadIO } from './atomicfile';
import { coded } from './errors';
import { isDisplayText } from './manifest';

export type CharacterGroup = { id: string; name: string; characterIds: number[] };

const NAME_MAX = 40;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string => (e as { code?: unknown })?.code as string ?? 'error';
const MAX_MEMBERS = 1024;
const cleanName = (raw: unknown): string => {
  const n = typeof raw === 'string' ? raw.trim() : '';
  if (!isDisplayText(n, NAME_MAX)) throw coded('bad_params', `a group name is 1 to ${NAME_MAX} visible characters of plain text`);
  return n;
};
const cleanIds = (raw: unknown): number[] => {
  if (!Array.isArray(raw) || raw.length > MAX_MEMBERS || !raw.every(n => Number.isSafeInteger(n) && n > 0)) throw coded('bad_params', `characterIds must be at most ${MAX_MEMBERS} positive integers`);
  return [...new Set(raw as number[])];
};

export class GroupsStore {
  private groups: CharacterGroup[] = [];
  private seq = 0; // ids g1, g2, ...: never reused, even after a removal and a restart
  private locked: 'busy' | 'newer' | null = null; // read-only this session, edits answer `unavailable`: a busy read (Windows lock), or a file from a newer version
  private fns: (() => void)[] = [];

  // A busy file, or one from a newer release, is never overwritten: the store is read-only for the session. A quarantined (corrupt) file starts empty, so ids may be reused.
  constructor(private readonly file: string, io?: ReadIO) {
    const r = readJsonDetailed(file, v => isObj(v) && Array.isArray(v.groups), io);
    if (r.status === 'busy') this.locked = 'busy';
    if (r.status !== 'ok') return;
    const v = r.value as { version?: unknown; seq?: unknown; groups: unknown[] };
    if (typeof v.version === 'number' && v.version > 1) { this.locked = 'newer'; console.warn('groups: file is from a newer version, kept as it is'); return; } // never written back as version 1
    for (const g of v.groups) {
      if (!isObj(g) || typeof g.id !== 'string' || !/^g[1-9]\d{0,8}$/.test(g.id) || this.groups.some(x => x.id === g.id)) continue;
      try { this.groups.push({ id: g.id, name: cleanName(g.name), characterIds: cleanIds(g.characterIds) }); } catch { continue; }
      this.seq = Math.max(this.seq, Number(g.id.slice(1)));
    }
    if (Number.isSafeInteger(v.seq) && (v.seq as number) > 0 && (v.seq as number) < 1e9) this.seq = Math.max(this.seq, v.seq as number);
  }

  /** Why the groups are read-only this session (the list is empty then), or null. */
  lockedBy(): 'busy' | 'newer' | null { return this.locked; }

  list(): CharacterGroup[] { return this.groups.map(g => ({ id: g.id, name: g.name, characterIds: [...g.characterIds] })); }

  create(name: string): CharacterGroup {
    this.writable();
    const g: CharacterGroup = { id: `g${this.seq + 1}`, name: cleanName(name), characterIds: [] };
    this.seq++;
    this.groups.push(g);
    this.changed();
    return { ...g, characterIds: [] };
  }
  rename(id: string, name: string): void { this.writable(); this.get(id).name = cleanName(name); this.changed(); }
  remove(id: string): void { this.writable(); this.get(id); this.groups = this.groups.filter(g => g.id !== id); this.changed(); }
  setMembers(id: string, ids: number[]): void { this.writable(); const g = this.get(id); g.characterIds = cleanIds(ids); this.changed(); }

  /** Puts the character in the group (and out of every other); `null` leaves it in none. */
  moveMember(characterId: number, groupId: string | null): void {
    this.writable();
    if (groupId !== null) this.get(groupId);
    const next = this.groups.map(g => {
      const without = g.characterIds.filter(x => x !== characterId);
      return g.id === groupId ? cleanIds([...without, characterId]) : without; // every check runs before anything changes
    });
    if (next.every((ids, i) => ids.length === this.groups[i].characterIds.length && ids.every((x, j) => x === this.groups[i].characterIds[j]))) return;
    this.groups.forEach((g, i) => { g.characterIds = next[i]; });
    this.changed();
  }

  /** Drops every id that is not in `keep` from every group (a vault removal). */
  prune(keep: ReadonlySet<number>): void {
    if (this.locked) return; // read-only: the file is not ours to rewrite
    let any = false;
    for (const g of this.groups) {
      const next = g.characterIds.filter(n => keep.has(n));
      if (next.length !== g.characterIds.length) { g.characterIds = next; any = true; }
    }
    if (any) this.changed();
  }

  onChange(fn: () => void): void { this.fns.push(fn); }

  private writable(): void { if (this.locked) throw coded('unavailable', 'groups file is locked'); }
  private get(id: string): CharacterGroup {
    const g = this.groups.find(x => x.id === id);
    if (!g) throw coded('not_found', 'group');
    return g;
  }
  private changed(): void {
    this.save();
    for (const f of this.fns) try { f(); } catch { /* a listener must not stop the store */ }
  }
  private save(): void {
    try { writeFileAtomic(this.file, JSON.stringify({ version: 1, seq: this.seq, groups: this.groups })); }
    catch (e) { console.warn(`groups: not saved (${codeOf(e)})`); }
  }
}

/**
 * Prunes `store` when the vault changes. The vault list is trusted only while `vault.state` says available (or only SSO is down): while the
 * keychain is probing or locked `vault.list` fails with keychain_unavailable, and a list that cannot be read must never wipe the groups. Any failure prunes nothing.
 * Returns a promise per change for tests; production ignores it.
 */
export function pruneOnVaultChange(
  events: { on(event: string, fn: (data: unknown) => void): unknown },
  call: <T>(method: string) => Promise<T>,
  store: GroupsStore,
  onDone: () => void = () => {},
): void {
  let running = false; let again = false;
  const run = async (): Promise<void> => {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        try {
          const st = await call<{ available?: unknown; reason?: unknown }>('vault.state');
          // Relies on cynod's vault gate never closing again once open: before it opens vault.list fails with keychain_unavailable.
          // SSO down alone leaves the keychain, and so the list, readable (as in VaultService).
          if (st?.available !== true && st?.reason !== 'sso_unavailable') continue;
          const list = await call<unknown>('vault.list');
          if (!Array.isArray(list)) continue;
          store.prune(new Set(list.filter(isObj).map(c => Number(c.id))));
        } catch { /* the list is unknown: keep the groups as they are */ }
      } while (again);
    } finally { running = false; onDone(); }
  };
  events.on('vault.changed', () => void run());
}
