// Typed event bus of the sync engine. The engine and the runners emit; the status line, the first-sync view and
// the list loader subscribe. Events carry codes and counts only, never a name, place, item or ISK figure.
import type { JobState } from '../logic/backoff.js';
import type { JobKind } from '../logic/scheduler.js';

export interface JobId { ownerCharId: number; kind: JobKind; subjectId: number }

export type EngineEvent =
  /** `first`: the job has never succeeded before (its row has no `last_ok_at`). Absent otherwise. */
  | { type: 'run-start'; job: JobId; first?: true }
  /** Page `k` of `n` of an asset run was read (emitted by the assets runner). */
  | { type: 'page'; job: JobId; k: number; n: number }
  /** A snapshot swap committed (emitted by the assets runner). `flags`: a histogram of `location_flag` over the swapped rows (flag names are not private). */
  | { type: 'swap'; job: JobId; rows: number; flags?: Record<string, number> }
  /**
   * `state` is the persisted state after the run (null: not changed). `upToDate`: the asset list was unchanged (a 304 or the cache). `note`: the failed run's
   * error note (a page number or a store marker, never a name). `incomplete`: the runner persisted `incomplete` (a failure after page 1; `state` may read
   * `error` because the engine classifies the call outcome). `stopped`: the failed run left the job stopped for this session, by either writer (a store
   * error, a call answer that cannot be retried): only Try again runs it, the engine does not.
   */
  | { type: 'run-end'; job: JobId; result: 'ok' | 'failed' | 'aborted'; state: JobState | null; errorCode: string | null; upToDate?: true; note?: string; /** The scrubbed text of the host's refusal (no ids, no URLs), when the runner gave no note. */ message?: string; incomplete?: true; stopped?: true }
  /**
   * One ESI call of a job answered (emitted by the engine; the sync measuring report reads it). Numbers, codes and header values only.
   * `call`: `page` an asset page, `structure` a structure lookup, `lookup` a names lookup, `get` any other read. `page`: the asset page number.
   * `rows`: length of an array body. `asked`: ids sent in a names lookup. `none`: entries of a names answer named "None". `shareWaits`: refusals by the
   * per-plugin rate share waited out before this answer (asset pages only).
   */
  | {
      type: 'call'; job: JobId; call: 'page' | 'structure' | 'lookup' | 'get'; page: number | null; status: number | null; fromCache: boolean;
      shareWaits: number; rows: number | null; asked: number | null; none: number; lastModified: number | null; etag: string | null;
    }
  /**
   * An asset run read a page past page 1's X-Pages because every page came from the broker's cache (logic/pages.ts needsCountProbe). `status`: the
   * answer's status (null: a rejection); `rows`: the rows of an array body. Emitted by the assets runner after the engine's `call` event of that page.
   */
  | { type: 'probe'; job: JobId; page: number; status: number | null; rows: number | null }
  /** An asset run read every page: the spread of their Expires (logic/pages.ts expiresSpread; null: no page had one). Emitted by the assets runner. */
  | { type: 'pages-check'; job: JobId; expiresSpreadMs: number | null }
  /** A queued structure was not asked: every asker is forbidden, scope-less or cached negative (`no_asker`), or the 5-per-minute window is full (`window`). */
  | { type: 'places-skip'; job: JobId; reason: 'no_asker' | 'window' }
  /** Ship and container names: batches done of total. */
  | { type: 'names'; job: JobId; done: number; total: number }
  /** Structure lookups: one lookup answered (places). */
  | { type: 'places'; job: JobId; structureId: number; state: string }
  /** A cycle opened: `characters` = characters with an asset job due. */
  | { type: 'cycle-start'; characters: number }
  /** A cycle closed. `updated` = swaps and unchanged confirmations; `upToDate`: every asset run of the cycle was unchanged or answered from cache. */
  | { type: 'cycle-end'; characters: number; updated: number; upToDate: boolean; nextAssetDueAt: number | null }
  /** A run ended in error, incomplete, scope_missing or reauth. */
  | { type: 'attention'; job: JobId; state: JobState; errorCode: string | null }
  /** The reader of a corporation changed after a 403 or a change of roles. `job.subjectId` is the corporation; `from` and `to` are the character ids (null: there was none). Ids, no names. */
  | { type: 'reader-change'; job: JobId; from: number | null; to: number }
  /** `not_found` from the host: run the 6.8 removal check now (sync/characters.ts listens). */
  | { type: 'characters-check'; job: JobId };

export type EngineEventType = EngineEvent['type'];
export type EventHandler = (e: EngineEvent) => void;

export class EventBus {
  private handlers: EventHandler[] = [];
  /** Subscribes; returns the unsubscribe function. */
  on(h: EventHandler): () => void {
    this.handlers.push(h);
    return () => { this.handlers = this.handlers.filter(x => x !== h); };
  }
  /** Calls every handler in subscription order. A throwing handler never stops the engine or the other handlers. */
  emit(e: EngineEvent): void {
    for (const h of [...this.handlers]) {
      try { h(e); } catch { /* a subscriber's failure is its own */ }
    }
  }
}
