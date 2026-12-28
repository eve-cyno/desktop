// First-sync estimate text from the raw numbers of logic/firstsync.ts `estimateOf`. Pure.
//   - every character settled (`over`): `Every asset list is in.`, no time
//   - until 3 pages are timed: `Working out how long this takes…`
//   - then the remaining time in whole minutes, rounded up: `About <n> more minutes.`, or `About a minute more.` for one minute or less
import type { Estimate } from './firstsync.js';
import { S03 } from '../strings.js';

export function estimateMinutes(e: Estimate): number | null {
  if (!e.ready || e.remainingMs === null) return null;
  return Math.max(1, Math.ceil(e.remainingMs / 60_000));
}

/** `retryAt`: the retry time as the status line words it (the first-sync screen names it when the engine retries by itself). `stopped`: a failed character's job is stopped for the session (only Try again runs it). `reauth`: characters that need re-authorising and have no list. `noList`: characters settled by Assets not granted (no list either; counted only when no one needs re-authorising). */
export function estimateText(e: Estimate, over = false, stalled = false, o: { stopped?: boolean; reauth?: number; noList?: number; retryAt?: string | null } = {}): string {
  if (over) return o.reauth ? S03.estimateReauth(o.reauth) : o.noList ? S03.estimateNoList(o.noList) : S03.estimateDone;
  if (stalled) return o.stopped === false ? (o.retryAt ? S03.estimateTroubleAt(o.retryAt) : S03.estimateTrouble) : S03.estimateStalled;
  const n = estimateMinutes(e);
  if (n === null) return S03.estimateUnknown;
  return n <= 1 ? S03.estimateOneMinute : S03.estimateMinutes(n);
}
