// The Data and backup page: opens view/datadialog.ts from More > Data and backup… and from the storage banner, and runs its
// four actions on the host's database port.
//
//   Back up…           db.backup() in the click (it needs the user gesture): true shows `Backup saved.`, false (the file dialog was closed) shows nothing.
//   Restore…           db.restore() in the click. The host asks first and checks the file (no confirm of the plugin's own). true: the migrations run again
//                      (the host requires it), sync stops (the data under it was replaced), `Restored.` shows, and the page starts again when the dialog
//                      closes; when the dialog was closed before the restore ended, at once. A rejection shows `The backup could not be read.`; the host
//                      changed nothing.
//   Delete my own data after its confirm, one transaction: saved filters, saved scopes, custom prices, place names, layouts (ui_state, except the measuring-run
//                      summary: it goes with its `q20:c<n>` index map, which is synced data) and the owner_ref rows of `filter:` and `scope:` refs
//                      (their holders are gone); also the meta choices the user enters: `price_basis`, `price_hub`, `outbid_on`, `reprocess_yield`,
//                      which read as their defaults again. No synced row and no other ref kind is touched. Then the page starts again.
//   Delete everything  after its confirm: sync stops first and the delete waits until no run, no retention step and no summary save is in flight (a run past
//                      its last abort check still writes: the asset swap, the price book, the names, its run summary; a write after the delete would
//                      survive it). Then one
//                      transaction empties every table of the schema, meta included, and the page starts again on the first-run screen. If sync has not stopped within
//                      STOP_WAIT_MS, or the write fails, nothing was deleted; sync stays stopped, so the page starts again when the dialog closes.
// Both deletes first close the page writers' gate (pages/write-gate.ts) and wait for the page writes already sent, so a filter persist, a column or
// Worth choice, a custom price or an owner ref set after (or during) the delete cannot write its row back; done, the gate drops them; failed, they go on.
// A failed action leaves the database as it was (each write is one transaction) and shows its failure text. The four buttons are disabled while one runs,
// also in a dialog reopened before it ended: an action outlives its dialog (a delete waits up to STOP_WAIT_MS), and a Restore or a second delete started
// meanwhile would run against the database the first one is about to change (a restored file wiped by the pending Delete everything).
import { openDataDialog, type DataAction, type DataDialog, type DataResult, type ShareState } from '../view/datadialog.js';
import type { DocLike } from '../view/dom.js';
import { openStore, type Store } from '../store/store.js';
import type { Statement } from '../store/queries.js';
import { LOCAL_TABLES, OWNED_TABLES } from '../store/schema.js';
import { OUTBID_KEY, STRUCTURE_BLOCK_PREFIX, STRUCTURE_GONE_PREFIX, STRUCTURE_STATUS_PREFIX } from '../store/stations.js';
import { BASIS_KEY, HUB_META_KEY } from '../store/hub-basis.js';
import { REPROCESS_KEY } from '../store/reprocess-yield.js';
import type { HostPort } from '../ports.js';
import { S44, S46 } from '../strings.js';
import { ITEM_ID } from './surface-feed.js';
import { Q20_KEY } from '../sync/q20.js';
import type { WriteGate } from './write-gate.js';

/** The four sharing settings: each is on only when it is the boolean true; absent (the host leaves out a stored value it could not check) is off.
 *  The services read them the same way. */
const SHARE_KEYS: readonly string[] = ['shareOwned', 'shareStock', 'shareIndustry', 'shareCorp'];
/** How long Delete everything waits for the running syncs to end before it gives up and deletes nothing. */
export const STOP_WAIT_MS = 30_000;

/** Delete my own data: the user's own tables (stockpiles included), the meta choices the user enters and the owner refs of saved and live
 *  filters, scopes and stockpiles. Prefixes are compared case-sensitively. */
export function deleteOwnStatements(): Statement[] {
  return [
    { sql: 'DELETE FROM saved_filter', params: [] },
    { sql: 'DELETE FROM saved_scope', params: [] },
    { sql: 'DELETE FROM custom_price', params: [] },
    { sql: 'DELETE FROM place_name', params: [] },
    { sql: 'DELETE FROM ui_state WHERE key <> ?1', params: [Q20_KEY] }, // the sync run summary goes with its index map in owner_ref
    // stockpiles are the user's own: the stockpile, its items and its characters (`stockpile:<id>` refs; their counts `stockpile-n:*` are ui_state, gone above)
    { sql: 'DELETE FROM stockpile_item', params: [] },
    { sql: 'DELETE FROM stockpile', params: [] },
    // the watched stations and their order book are the user's own; the hub table (hub_book, hub_price, hub_stage) is public like price and stays
    { sql: 'DELETE FROM watch_station', params: [] },
    { sql: 'DELETE FROM station_book', params: [] },
    // a watched structure's 403 blocks and status (meta keys naming a structure and a character) go with it, and its 24 h wait
    // after a 404 (`structure_gone:<structure>`), so a structure added again after the delete is asked at once
    { sql: `DELETE FROM meta WHERE key LIKE '${STRUCTURE_BLOCK_PREFIX}%' OR key LIKE '${STRUCTURE_STATUS_PREFIX}%' OR key LIKE '${STRUCTURE_GONE_PREFIX}%'`, params: [] },
    // The choices the user enters (price basis and hub, outbid marks, reprocessing yield) are own data; each reads as its default once gone.
    // The rest of meta is not the user's.
    { sql: 'DELETE FROM meta WHERE key IN (?1, ?2, ?3, ?4)', params: [BASIS_KEY, HUB_META_KEY, OUTBID_KEY, REPROCESS_KEY] },
    { sql: "DELETE FROM owner_ref WHERE substr(ref, 1, 7) = 'filter:' OR substr(ref, 1, 6) = 'scope:' OR substr(ref, 1, 10) = 'stockpile:'", params: [] },
  ];
}

/** Delete everything: every table of the schema, the local ones (meta included) and the owned ones. */
export function deleteAllStatements(): Statement[] {
  return [...LOCAL_TABLES, ...OWNED_TABLES].map((t) => ({ sql: `DELETE FROM ${t}`, params: [] }));
}

export interface DataPageOpts {
  host: Pick<HostPort, 'db' | 'settings' | 'clock'> & Partial<Pick<HostPort, 'status'>>;
  store: Store;
  doc: DocLike;
  /** The `.as` root of the shell and the child the dialog goes before (the live region). */
  root: any;
  before?: any;
  /** Stops the engine and the retention timer (both for good: the page starts again after); resolves when neither has a step in flight and the summary saves
   *  their runs queued are written. */
  stopSync(): Promise<void>;
  /** Starts the page again (location.reload in the app). */
  reload(): void;
  /** The gate of the page writers (main.ts gives the shell's pages its store and db port). Absent: no page writes to hold. */
  writes?: Pick<WriteGate, 'close' | 'open' | 'drop'>;
}
export interface DataPage {
  readonly isOpen: boolean;
  /** Opens the dialog (reads the usage and the setting first); a second call while it is open or opening does nothing. */
  open(): Promise<void>;
  /** Esc from the shell: cancels a confirm, else closes the dialog. */
  escape(): void;
  close(): void;
}

export function createDataPage(o: DataPageOpts): DataPage {
  let dlg: DataDialog | null = null;
  let opening = false;
  let busy = false;
  /** An action runs (from begin() to its end, or for good once it starts the page again). Unlike `busy`, closing the dialog does not clear it. */
  let pending = false;
  /** Set once the database or the engine changed under the page: closing the dialog starts the page again. */
  let reloadOnClose = false;

  const shareState = async (): Promise<ShareState> => {
    try {
      const s = await o.host.settings.get();
      return { owned: s.shareOwned === true, stock: s.shareStock === true, industry: s.shareIndustry === true, corp: s.shareCorp === true };
    } catch { return { owned: false, stock: false, industry: false, corp: false }; }
  };
  o.host.settings.onChanged((c) => {
    if (!SHARE_KEYS.includes(c.key) || dlg === null) return;
    void shareState().then((st) => dlg?.setShare(st));
  });

  const begin = (): DataDialog | null => {
    if (busy || pending || dlg === null) return null;
    busy = true;
    pending = true;
    dlg.setBusy(true);
    dlg.showResult('backup', null);
    return dlg;
  };
  const end = (a: DataAction, r: DataResult | null): void => {
    busy = false;
    pending = false;
    if (dlg === null) return;
    dlg.setBusy(false);
    dlg.showResult(a, r);
  };
  const failed = (a: DataAction, text: string): void => end(a, { tone: 'err', text });
  /** Sync is stopped and the action failed: its text shows, and the page starts again when the dialog closes (at once when it is already gone). */
  const failedStopped = (a: DataAction, text: string): void => {
    if (dlg === null) { pending = false; o.reload(); return; }
    reloadOnClose = true;
    failed(a, text);
  };
  /** stopSync(), then true once nothing of sync is in flight; false after STOP_WAIT_MS (a step that never ends must not keep the delete waiting). */
  const syncStopped = (): Promise<boolean> => new Promise((resolve) => {
    let timer: unknown = null;
    const done = (ok: boolean): void => { if (timer !== null) o.host.clock.clearTimeout(timer); timer = null; resolve(ok); };
    timer = o.host.clock.setTimeout(() => { timer = null; resolve(false); }, STOP_WAIT_MS);
    let p: Promise<void>;
    try { p = o.stopSync(); } catch (e) { p = Promise.reject(e); }
    p.then(() => done(true), () => done(false));
  });

  /** Back up and Restore: the port is called before any await, inside the click (the host needs the user gesture). */
  const transfer = (a: 'backup' | 'restore'): void => {
    if (begin() === null) return;
    const call = a === 'backup' ? o.host.db.backup : o.host.db.restore;
    let p: Promise<boolean>;
    try { p = call ? call.call(o.host.db) : Promise.reject(new Error(`db.${a} is not available`)); } catch (e) { p = Promise.reject(e); }
    void p.then(async (ok) => {
      if (!ok) { end(a, null); return; }
      if (a === 'backup') { end(a, { tone: 'ok', text: S44.backup.done }); return; }
      void o.stopSync().catch(() => undefined);
      // The dialog was closed before the restore ended: its onClose has run, so the page starts again here (boot migrates the restored database).
      if (dlg === null) { o.reload(); return; }
      reloadOnClose = true;
      // the host swapped the database, so a failure here (the migrations of the restored file) is not "nothing changed", yet the text is
      // the one of a refused file. The host's restore API cannot tell these apart; the page starts again on close all the same.
      try { await openStore(o.host.db); } catch { failed(a, S44.restore.failed); return; }
      end(a, { tone: 'ok', text: S44.restore.done });
    }, () => failed(a, a === 'backup' ? S44.backup.failed : S44.restore.failed));
  };

  const remove = async (a: 'deleteOwn' | 'deleteAll'): Promise<void> => {
    const d = dlg;
    if (busy || pending || d === null) return;
    busy = true;
    const ok = await d.confirm(a);
    busy = false;
    if (!ok || begin() === null) return;
    // While the delete runs, closing the dialog does not start the page again: the delete itself does, when it ends.
    // The page writers are held first, and the writes they already sent settle before the delete (nothing comes back after it).
    await o.writes?.close();
    if (a === 'deleteAll' && !(await syncStopped())) { o.writes?.open(); failedStopped(a, S44.deleteAll.failed); return; }
    try {
      await o.store.write(a === 'deleteOwn' ? 'data.deleteOwn' : 'data.deleteAll', a === 'deleteOwn' ? deleteOwnStatements() : deleteAllStatements());
    } catch {
      o.writes?.open();
      if (a === 'deleteAll') failedStopped(a, S44.deleteAll.failed);
      else failed(a, S44.deleteOwn.failed);
      return;
    }
    o.writes?.drop();
    // The host keeps the last status item text and the plugin has no call that clears it: after Delete everything `Assets: synced <time>` would stay on the top bar.
    if (a === 'deleteAll') { try { void o.host.status?.set({ id: ITEM_ID, text: S46.item.notSynced })?.catch(() => undefined); } catch { /* a text on the top bar must not stop the reload */ } }
    reloadOnClose = false;
    o.reload();
  };

  const onAction = (a: DataAction): void => {
    if (a === 'backup' || a === 'restore') transfer(a);
    else void remove(a);
  };

  const page: DataPage = {
    get isOpen() { return dlg !== null; },
    async open() {
      if (dlg !== null || opening) return;
      opening = true;
      try {
        const usage = await o.host.db.usage().then((u) => ({ bytes: u.bytes, quotaBytes: u.quotaBytes }), () => null);
        const share = await shareState();
        dlg = openDataDialog(o.doc, {
          host: o.root, before: o.before, usage, share, onAction,
          onClose: () => {
            dlg = null;
            busy = false;
            if (reloadOnClose) { reloadOnClose = false; o.reload(); }
          },
        });
        if (pending) dlg.setBusy(true); // reopened while an action still runs: its end enables the buttons again
      } finally { opening = false; }
    },
    escape() { dlg?.escape(); },
    close() { dlg?.close(); },
  };
  return page;
}
