// The input of the status line behind the shell: the persisted sync rows and the price book, plus what only the engine's events know (the run in
// progress, its page, and the Sync-now "up to date" result).
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { Engine } from '../sync/engine.js';
import type { EngineEvent } from '../sync/events.js';
import { jobKey, type HubLineInput, type StatusInput, type StatusRow } from '../logic/statusline.js';
import { historySkips } from '../sync/valuepoint.js';
import type { TimeBasis } from '../logic/format.js';
import { PRUNE_AT } from '../logic/prune.js';
import { readCorpNames } from './corp-feed.js';

const SYNC_ROWS_SQL = 'SELECT owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, error_code, error_note FROM sync_state';
const PRICE_SQL = 'SELECT fetched_at, next_due_at, error_code FROM price_book WHERE id = 1';
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** What the status line and the sync details need beyond the persisted rows: the run in progress (character and page) and the Sync-now "up to date" result, from the engine's events. */
export function statusFeed(host: HostPort, store: Store, engine: Engine, hubLine?: (now: number) => HubLineInput | null): { input(): Promise<StatusInput>; onEvent(e: EngineEvent, userSync: boolean): void } {
  // the database usage is read after each swap and at most every USAGE_EVERY_MS otherwise (a call costs a round trip to the host)
  let usage: { bytes: number; quotaBytes: number } | null = null, usageAt = -Infinity, usageStale = true;
  const running = new Set<string>();
  // Progress per job (the engine runs up to four jobs at once, a blueprints run beside an asset run): a page event is its own job's, the line shows the latest started tracked job.
  const progress = new Map<string, { whoId: number; page: number; pages: number; data: 'assets' | 'blueprints' }>();
  let upToDate: StatusInput['upToDate'] = null;
  let names = new Map<number, string>();
  /** The last reader change of a corporation (ids); it is worded with the names at the next input() and stays until the next cycle begins. */
  let failover: { corp: number; from: number | null; to: number } | null = null;
  return {
    onEvent(e, userSync) {
      switch (e.type) {
        case 'cycle-start': upToDate = null; failover = null; break;
        case 'reader-change': failover = { corp: e.job.subjectId, from: e.from, to: e.to }; break;
        case 'swap': usageStale = true; break;
        case 'run-start': {
          const k = jobKey(e.job);
          running.add(k);
          if (e.job.kind === 'assets' || e.job.kind === 'blueprints') { progress.delete(k); progress.set(k, { whoId: e.job.ownerCharId, page: 1, pages: 1, data: e.job.kind }); } // re-inserted: the last entry is the newest
          break;
        }
        case 'page': { const p = progress.get(jobKey(e.job)); if (p) { p.page = e.k; p.pages = e.n; } break; }
        case 'run-end': running.delete(jobKey(e.job)); progress.delete(jobKey(e.job)); break;
        case 'cycle-end': upToDate = userSync && e.upToDate && e.nextAssetDueAt !== null ? { nextAssetDueAt: e.nextAssetDueAt } : null; break;
      }
    },
    async input() {
      const [chars, rows, price, settings] = await Promise.all([
        host.characters.list(),
        store.all({ name: 'status.rows', sql: SYNC_ROWS_SQL, params: [] }),
        store.all({ name: 'status.price', sql: PRICE_SQL, params: [] }),
        host.settings.get(),
      ]);
      names = new Map(chars.map((c) => [c.id, c.name]));
      const snap = engine.snapshot();
      const now = host.clock.now();
      if (host.db?.usage && (usageStale || now - usageAt >= USAGE_EVERY_MS)) {
        usageStale = false; usageAt = now;
        try { const u = await host.db.usage(); usage = { bytes: u.bytes, quotaBytes: u.quotaBytes }; } catch { /* keep the last reading */ }
      }
      const skips = historySkips(store);
      let said: StatusInput['failover'] = null;
      if (failover !== null) {
        const corpName = (await readCorpNames(store).catch(() => null))?.names.get(failover.corp);
        const old = failover.from === null ? undefined : names.get(failover.from), now = names.get(failover.to);
        if (corpName !== undefined && old !== undefined && now !== undefined) said = { corporation: corpName, now, old };
      }
      const p = price.rows[0];
      const cur = [...progress.values()].pop() ?? null; // the newest tracked running job
      return {
        rows: rows.rows.map((r): StatusRow => ({
          ownerCharId: Number(r[0]), kind: r[1] as StatusRow['kind'], subjectId: Number(r[2]), state: r[3] as StatusRow['state'], nextDueAt: Number(r[4]),
          lastOkAt: numOrNull(r[5]), lastTryAt: numOrNull(r[6]), errorCode: (r[7] as string | null) ?? null, errorNote: (r[8] as string | null) ?? null,
        })).filter((r) => names.has(r.ownerCharId) && r.kind !== 'station_book'), // an owner the host no longer lists is hidden at once; a station-book stop is the marks' own state (meta `station_book_stop`), never the sync line's
        price: p ? { fetchedAt: numOrNull(p[0]), nextDueAt: Number(p[1]), errorCode: (p[2] as string | null) ?? null } : null,
        names, now,
        ...(hubLine ? { hub: hubLine(now) } : {}),
        basis: (settings.timeBasis === 'utc' ? 'utc' : 'local') as TimeBasis,
        timeZone: host.clock.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        staleHours: Number(settings.priceStaleHours ?? 6),
        syncPaused: settings.syncPaused === true,
        // The name is looked up here, after `names` is loaded: a run can start (Start path) before the first input() has filled it.
        cycle: snap.cycle ? { characters: snap.cycle.characters, finished: snap.cycle.finished, who: cur === null ? null : names.get(cur.whoId) ?? null, page: cur?.page ?? 1, pages: cur?.pages ?? 1, ...(cur?.data === 'blueprints' ? { data: cur.data } : {}) } : null,
        running: new Set(running), upToDate, failover: said,
        // the later of the two ESI blocks: the plugin's own pause and the host guard
        pausedUntil: Math.max(snap.pluginPausedUntil ?? 0, snap.guardUntil ?? 0),
        // The prune banner owns the 80 % to 99 % range (it asks); the near-full text gives way, the full banner stays
        storage: { usage: usage !== null && usage.quotaBytes > 0 && usage.bytes < usage.quotaBytes && usage.bytes >= usage.quotaBytes * PRUNE_AT ? null : usage, fullAt: skips.fullAt },
        // the jobs stopped for this session. The station book is the marks' own state (as for its rows above); an owner the host no longer lists is hidden;
        // the prices job belongs to no character. `?? []`: an engine without the field (an older stub) stopped nothing.
        stopped: (snap.stopped ?? [])
          .filter((s) => s.job.kind !== 'station_book' && (s.job.kind === 'prices' || names.has(s.job.ownerCharId)))
          .map((s) => ({ ownerCharId: s.job.ownerCharId, kind: s.job.kind, subjectId: s.job.subjectId, by: s.by, code: s.code, note: s.note })),
      };
    },
  };
}

/** How long a `db.usage()` reading is reused when no swap happened (the storage refresh period). */
export const USAGE_EVERY_MS = 10 * 60_000;

/** The settings keys that change what the status line shows. */
export const STATUS_SETTINGS = ['timeBasis', 'syncPaused', 'priceStaleHours'];
