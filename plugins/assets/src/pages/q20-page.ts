// The page side of the sync report: loads the summary from `ui_state` (key `q20:summary`, no schema change), feeds it the engine's events, saves it
// after every run, and answers the command `sync-report` by saving the text through the host's `files` dialog. Nothing leaves the machine. A failure here
// (a write, a parse, the dialog) is swallowed or shown in the status line and never reaches the sync.
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { EventBus } from '../sync/events.js';
import { SQ20 } from '../strings.js';
import { MAX_CHARS, PLUGIN_VERSION, Q20_KEY, Q20Collector, formatReport, reportFileName } from '../sync/q20.js';

/** The status line texts of the command (local constants: not a board string, the report is a developer tool). */
export const Q20_STATUS = {
  saved: 'Sync report saved.',
  cancelled: 'Sync report not saved.',
  failed: 'Could not save the sync report.',
} as const;
export type Q20Status = (typeof Q20_STATUS)[keyof typeof Q20_STATUS];

export const SYNC_REPORT_COMMAND = 'sync-report';

export interface GestureTarget {
  addEventListener(t: string, f: (e: any) => void, capture?: boolean): void;
  removeEventListener?(t: string, f: (e: any) => void, capture?: boolean): void;
}
const GESTURE_WINDOW_MS = 900; // the host accepts a gesture at most 1 s old; a margin for the dispatch
const PENDING_MS = 60_000; // how long the command waits for a gesture
const NON_GESTURE_KEYS = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta']);

const LOAD_SQL = 'SELECT value FROM ui_state WHERE key = ?1';
const SAVE_SQL = 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value';
// The summary in `ui_state` (local) holds no character id. Which character an index (c1, c2, ...) belongs to is one `owner_ref` row per
// character (owned: the host's per-owner delete and the removal guard take it with the character), ref `q20:c<index>`. It is rewritten whole with the
// summary, in the same write.
const REF_PREFIX = 'q20:c';
const LOAD_IDS_SQL = `SELECT ref, owner_char_id FROM owner_ref WHERE ref LIKE '${REF_PREFIX}%'`;
const CLEAR_IDS_SQL = `DELETE FROM owner_ref WHERE ref LIKE '${REF_PREFIX}%'`;
const ADD_ID_SQL = "INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?1, ?2, 'char', ?1)";

export interface Q20Page {
  collector: Q20Collector;
  /** Feeds the collector from the engine's events and saves after each run. Returns the unsubscribe function. */
  attach(events: EventBus): () => void;
  /** Removes the characters from the summary (ids, runs, last-swap fingerprints) and saves the result at once. Never throws. */
  drop(ownerCharIds: readonly number[]): void;
  /** Formats the report and asks the host to save it; resolves the status line text. Never throws. */
  saveReport(): Promise<Q20Status>;
  /**
   * The command `sync-report`: saves at once when the page had a gesture within 900 ms, else shows `SQ20.pending` (via `say`, for 60 s) and saves on the
   * next gesture the page sees (see `watchGestures`). A second command while waiting changes nothing.
   */
  requestReport(say: (m: string | null, ms?: number) => void): void;
  /** Watches the page for gestures (capture phase, never stopped or cancelled). Returns the function that removes the listeners. */
  watchGestures(target: GestureTarget): () => void;
  /** Resolves when no write is queued: the ones started so far and any queued while it waits (tests, page unload, Delete everything). Never rejects. */
  flush(): Promise<void>;
}

/**
 * `host.characters` (optional): at load, ids the host no longer lists are removed from the stored summary (nothing from a removed character's
 * token stays). The summary in `ui_state` (local) is anonymous; its index map in `owner_ref` (owned) goes with the host's per-owner delete and `owner.delete`, and the runs of an
 * index without an owner are dropped here at load. A failed or empty list removes no id the owned map already holds; the ids a v1 summary hands over
 * are stored only when the list names them (no unlisted id is ever written), the others are dropped with their runs.
 */
export async function openQ20(host: Pick<HostPort, 'clock' | 'files'> & { characters?: Pick<HostPort['characters'], 'list'> }, store: Store): Promise<Q20Page> {
  let initial: unknown = null;
  let ids: number[] | undefined; // absent: no index map row (a v1 summary then hands over its own ids once)
  let saved: string | null = null; // what the store holds (summary and index map), so a run-end that changed nothing writes nothing
  let text: string | null = null;
  try {
    const r = await store.all({ name: 'q20.load', sql: LOAD_SQL, params: [Q20_KEY] });
    const v = r.rows[0]?.[0];
    if (typeof v === 'string') { initial = JSON.parse(v); text = v; }
  } catch { /* unreadable: start empty */ }
  try {
    const r = await store.all({ name: 'q20.ids', sql: LOAD_IDS_SQL, params: [] });
    for (const [ref, owner] of r.rows) {
      const slot = typeof ref === 'string' && /^q20:c[1-9]\d{0,1}$/.test(ref) ? Number(ref.slice(REF_PREFIX.length)) : 0;
      if (slot < 1 || slot > MAX_CHARS) continue; // past the slots the collector tracks: ignored
      ids ??= [];
      while (ids.length < slot) ids.push(0);
      ids[slot - 1] = Number(owner);
    }
  } catch { ids = undefined; /* unreadable: the summary's runs then belong to nobody (v2) */ }
  const key = (summary: string, slots: readonly number[]): string => `${slots.join(',')}|${summary}`;
  if (text !== null) saved = key(text, ids ?? []);
  const collector = new Q20Collector({ now: () => host.clock.now(), version: PLUGIN_VERSION, initial, ...(ids ? { ids } : {}) });
  let chain: Promise<unknown> = Promise.resolve();
  const save = (): void => {
    chain = chain.then(async () => {
      const summary = JSON.stringify(collector.summary());
      const slots = collector.slots();
      const next = key(summary, slots);
      if (next === saved) return;
      await store.write('q20.save', [
        { sql: SAVE_SQL, params: [Q20_KEY, summary] },
        { sql: CLEAR_IDS_SQL, params: [] },
        ...slots.flatMap((id, i) => (id === 0 ? [] : [{ sql: ADD_ID_SQL, params: [id, `${REF_PREFIX}${i + 1}`] }])),
      ]);
      saved = next; // a failed write leaves `saved` as it was: the next run-end tries again
    }).catch(() => undefined);
  };
  const drop = (ids: readonly number[]): void => {
    try { if (collector.drop(ids)) save(); } catch { /* the summary keeps what it had */ }
  };
  // The ids of a v1 summary (no owned map yet) were never confirmed by the host: they reach `owner_ref` only when the host lists them now.
  const handed = ids === undefined ? collector.ownerIds() : [];
  let present: number[] | null = null;
  try {
    if (host.characters) present = (await host.characters.list()).map(c => c.id);
  } catch { present = null; /* no list: the owned map's ids wait for the removal guard */ }
  let changed = false;
  try {
    if (present !== null) changed = collector.retain(present);
    const listed = new Set(present ?? []);
    if (collector.drop(handed.filter(id => !listed.has(id)))) changed = true;
  } catch { /* the summary keeps what it had */ }
  // One write after the pruning: a run whose character the host purged (its index map row is gone), a v1 summary that still names ids, or an id the
  // list no longer names is stored in its clean form at once, and an id the host did not confirm is never stored on the way.
  if (text !== null || changed) save();
  await chain;
  // The command comes from the host's palette (another window), so the page has no gesture then. The save waits for the next one in this page.
  let lastGesture: number | null = null, pending = false, pendingTimer: unknown = null;
  let sayFn: (m: string | null, ms?: number) => void = () => {};
  const gesture = (): void => {
    lastGesture = host.clock.now();
    if (!pending) return;
    pending = false;
    if (pendingTimer !== null) host.clock.clearTimeout(pendingTimer);
    pendingTimer = null;
    const say = sayFn;
    void page.saveReport().then((m) => say(m)); // saveReport calls files.saveText before its first await: inside the handler, as the host asks
  };
  const page: Q20Page = {
    collector,
    attach: (events) => events.on((e) => {
      try {
        collector.onEvent(e);
        if (e.type === 'run-end') save();
      } catch { /* the report loses a number, the sync is not touched */ }
    }),
    drop,
    watchGestures(target) {
      const onKey = (e: { key?: string; repeat?: boolean }): void => {
        if (e.repeat === true || (e.key !== undefined && NON_GESTURE_KEYS.has(e.key))) return;
        gesture();
      };
      const onPress = (): void => gesture();
      // Capture phase, and the events are neither stopped nor cancelled: the key or the click keeps working for the page.
      target.addEventListener('keydown', onKey, true);
      target.addEventListener('pointerdown', onPress, true);
      return () => { target.removeEventListener?.('keydown', onKey, true); target.removeEventListener?.('pointerdown', onPress, true); };
    },
    requestReport(say) {
      sayFn = say;
      if (pending) return; // already waiting: one save for any number of commands
      if (lastGesture !== null && host.clock.now() - lastGesture <= GESTURE_WINDOW_MS) { void page.saveReport().then((m) => say(m)); return; }
      pending = true;
      say(SQ20.pending, PENDING_MS);
      pendingTimer = host.clock.setTimeout(() => { pendingTimer = null; pending = false; say(null); }, PENDING_MS);
    },
    async saveReport() {
      try {
        // The host asks for a user gesture in the main page (a mouse press or a key press at most 1 s before): a command fired from the host's palette may
        // arrive without one and fail with `not_permitted`. The status line then says "could not save"; the plugin has no way to ask for the gesture.
        if (!host.files) return Q20_STATUS.failed;
        const now = host.clock.now();
        const saved = await host.files.saveText({ suggestedName: reportFileName(now), text: formatReport(collector.summary(), now), extensions: ['txt'] });
        return saved ? Q20_STATUS.saved : Q20_STATUS.cancelled;
      } catch { return Q20_STATUS.failed; }
    },
    // A save queued while waiting (a run-end, a drop) extends the chain: wait for that one too. Never rejects (every link catches).
    async flush() {
      let c: Promise<unknown>;
      do { c = chain; await c; } while (c !== chain);
    },
  };
  return page;
}
