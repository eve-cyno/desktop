// The pace of the contract items reads: at most 100 contracts per 15 min per character, at most 20 per run, the ones the user
// is looking at first, then the outstanding item exchanges and auctions the owner issued (they count in worth), then the newest. Pure: the clock and the
// tries counted in the store (`contract.items_tried_at`) come in, so a restart does not reset the window.
export const PACE_MAX = 100;
export const PACE_WINDOW_MS = 900_000;
export const RUN_MAX = 20;
/**
 * A contract whose read failed (5xx, timeout, malformed answer, other 4xx) is asked again after this. It must be at least PACE_WINDOW_MS: the pacer counts
 * one try per contract (`items_tried_at` keeps the last), so a retry sooner than the window would let one contract count once and be read twice in it.
 */
export const RETRY_MS = 900_000;

export interface ContractCand {
  contractId: number; holderId: number; type: string; status: string; issuedByOwner: boolean; issuedAt: number | null;
  /** A corporation contract: read like the others, but never in Worth, so it never ranks as one that counts. */
  forCorporation?: boolean;
}

/** Counts in worth: an outstanding item exchange or auction the owner issued. */
function inWorth(c: ContractCand): boolean {
  return c.issuedByOwner && c.forCorporation !== true && c.status === 'outstanding' && (c.type === 'item_exchange' || c.type === 'auction');
}

/**
 * The contracts to read now, in call order, and when to look again. `triedAt`: the times of the tries still counted (a try older than the window is
 * ignored here too). `ids` holds at most RUN_MAX and at most what PACE_MAX leaves in the window. `nextDueAt`: now when candidates remain and the
 * window still has room (the run was cut by RUN_MAX), otherwise the time the oldest counted try leaves the window; null when no candidate remains.
 */
export function pickContracts(i: {
  candidates: readonly ContractCand[]; triedAt: readonly number[]; wanted: readonly number[]; now: number;
}): { ids: number[]; nextDueAt: number | null } {
  const live = i.triedAt.filter(t => t > i.now - PACE_WINDOW_MS).sort((a, b) => a - b);
  const room = Math.max(0, Math.min(RUN_MAX, PACE_MAX - live.length));
  const want = new Map(i.wanted.map((id, n) => [id, n] as const));
  const rank = (c: ContractCand): number => (want.has(c.contractId) ? 0 : inWorth(c) ? 1 : 2);
  const ordered = [...i.candidates].sort((a, b) => rank(a) - rank(b)
    || (rank(a) === 0 ? want.get(a.contractId)! - want.get(b.contractId)! : 0)
    || (b.issuedAt ?? -Infinity) - (a.issuedAt ?? -Infinity) || a.contractId - b.contractId);
  const ids = ordered.slice(0, room).map(c => c.contractId);
  if (ordered.length === ids.length) return { ids, nextDueAt: null };
  const counted = [...live, ...ids.map(() => i.now)];
  if (counted.length < PACE_MAX) return { ids, nextDueAt: i.now }; // the run was cut by RUN_MAX: more can follow at once
  // The window is full: a place opens when the try that is PACE_MAX places from the newest leaves it.
  return { ids, nextDueAt: counted[counted.length - PACE_MAX]! + PACE_WINDOW_MS };
}
