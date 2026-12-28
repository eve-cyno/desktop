// Follow state machine, box order and the route "from" default. Pure: no DOM, no timers. The views feed it what the characters feed observed and apply the effects it returns.
import type { CharRow } from '../app/characters.js';
import type { Universe } from '../data/universe.js';

export type FollowSource = { kind: 'char'; id: number } | { kind: 'active' };
export interface FollowView { source: FollowSource | null; characterId: number | null; systemIdx: number | null; paused: boolean; note: 'none' | 'active-no-character' }
export interface FollowEffect { systemIdx: number; regionId: number; switchRegion: boolean }

export class Follow {
  private source: FollowSource | null = null;
  private charId: number | null = null;
  private sys: number | null = null;
  private paused = false;
  private note: 'none' | 'active-no-character' = 'none';
  private hand: number | null = null;
  constructor(private readonly u: () => Universe | null) {}

  view(): FollowView { return { source: this.source, characterId: this.charId, systemIdx: this.sys, paused: this.paused, note: this.note }; }

  /** The user picks a character: follow it, resume, forget a hand-set route start. */
  pick(id: number): void { this.source = { kind: 'char', id }; this.charId = id; this.sys = null; this.paused = false; this.note = 'none'; this.hand = null; }
  /** The user turns Active on; `activeId` is the character of the active EVE window now, or null. */
  pickActive(activeId: number | null): void {
    const was = this.charId;
    this.source = { kind: 'active' }; this.paused = false; this.note = 'none';
    if (activeId !== null && activeId !== was) { this.charId = activeId; this.sys = null; this.hand = null; }
  }
  /** Follow ends (Active turned off with no character to keep): nothing is followed and the route start falls back to the hand-set one. */
  clear(): void { this.source = null; this.charId = null; this.sys = null; this.paused = false; this.note = 'none'; }
  /** The active window changed. `evePresent`: it is an EVE window (so `null` means "no character", not "another application"). */
  onActive(id: number | null, evePresent = false): void {
    if (this.source?.kind !== 'active') return;
    if (id !== null) { this.note = 'none'; if (id !== this.charId) { this.charId = id; this.sys = null; } return; }
    this.note = evePresent ? 'active-no-character' : 'none';   // the last character is kept either way
  }

  /** A location answer for the followed character. Returns what the views should do, or null (paused, wrong character, a system that is not drawn). */
  observe(id: number, systemIdx: number | null, shownRegion: number | null): FollowEffect | null {
    if (id !== this.charId) return null;
    this.sys = systemIdx;
    const u = this.u();
    if (systemIdx === null || !u || !u.drawn[systemIdx] || this.paused) return null;
    const regionId = u.region[systemIdx];
    return { systemIdx, regionId, switchRegion: regionId !== shownRegion };
  }

  manualMove(): void { if (this.source) this.paused = true; }
  linkClick(): void { this.manualMove(); }
  recenter(): FollowEffect | null {
    this.paused = false; this.hand = null;
    const u = this.u();
    if (this.sys === null || !u || !u.drawn[this.sys]) return null;
    return { systemIdx: this.sys, regionId: u.region[this.sys], switchRegion: true };
  }

  setFromByHand(idx: number | null): void { this.hand = idx; }
  routeFrom(): number | null { return this.hand ?? this.sys; }
}

/** The order of the Characters box: the followed row, then online rows by name, then offline rows by name, then rows that need a sign-in. A retry row counts as online. */
export function boxOrder(rows: readonly CharRow[], followedId: number | null): CharRow[] {
  const rank = (r: CharRow): number => (r.id === followedId ? 0 : r.location.kind === 'reauth' ? 3 : r.online ? 1 : 2);
  return rows.map((r, vault) => ({ r, vault })).sort((a, b) => rank(a.r) - rank(b.r) || a.r.name.localeCompare(b.r.name) || a.vault - b.vault).map(x => x.r);
}
