// CSV export through the host's stream save. Rows come from an `ExportSource` in windows (the list Worker's
// `export-rows`, or the rows a business tab shows), are turned into CSV text (logic/csv.ts) and leave in chunks of at most 1 MiB, cut on UTF-8
// boundaries, each a `slice` with a buffer of its own (the host's 2 MiB params limit counts the whole buffer), each `writeChunk` awaited before the next.
//
//   streamCsv   beginSave first and at once (the user gesture is the click or Ctrl+E that called it), then windows -> text -> chunks -> endSave;
//               a source of no rows (a selection of a list that is gone) fails at once, with no dialog: never a header-only file
//               cancel  -> abortSave, `cancelled`; any failure -> abortSave (best effort), `failed` with one of the three reasons; nothing is at the
//               picked path unless endSave succeeded (the host's rule)
//   reasons     `too_large` or more than 512 MiB -> size; a message that names a full disk (ENOSPC, `disk full`, `no space`) -> disk; anything else, a
//               refused gesture included -> write. The host reports every write failure as `unavailable` "the file could not be written", so `disk`
//               shows only where a host passes the system's text through.
import type { FilesPort } from '../ports.js';
import { CSV_CHUNK_BYTES, csvFileName, csvRow, encodeChunks, type CsvCell } from '../logic/csv.js';
import type { ExportReason } from '../strings.js';
import { MAX_EXPORT_WINDOW } from '../worker/protocol.js';

/** The host's limit for one stream (API 1.13). */
export const STREAM_MAX_BYTES = 512 * 1024 * 1024;

export type ExportResult = { kind: 'saved'; rows: number } | { kind: 'cancelled' } | { kind: 'failed'; reason: ExportReason };

/** What one export writes: the tab of the file name, the header row, the number of rows, and the rows in windows (in file order). */
export interface ExportSource {
  tab: string;
  header: readonly string[];
  count: number;
  windows(): AsyncIterable<ReadonlyArray<readonly CsvCell[]>>;
}

export interface ExportJob {
  /** Stops the export at the next step: the stream is aborted and no file is written. */
  cancel(): void;
  readonly done: Promise<ExportResult>;
}

export interface StreamOptions {
  files: FilesPort | undefined;
  source: ExportSource;
  /** Now, for the file name's date, in the cell basis. */
  now: number;
  basis: 'local' | 'utc';
  timeZone: string;
  /** Rows written so far, of `source.count`. */
  onProgress?(rows: number, total: number): void;
  /** Largest chunk (tests); default CSV_CHUNK_BYTES. */
  chunkBytes?: number;
}

/** What the Export menu offers on the tab that is shown: This view (`canView`), the selection (`selected` rows), and the copy of the selection. */
export interface ExportView {
  canView: boolean;
  selected: number;
  /** The rows to write: the whole view, or only the selection. Read when the user picks the entry. */
  source(selectedOnly: boolean): ExportSource;
  /**
   * Copy selected rows: the same as Ctrl+C in the view, but its result (1.4's copy lines) is handed to `onCopied` for the status line instead of being
   * announced; a copy that failed has no 1.4 line and is announced only.
   */
  copy(onCopied: (line: CopyLine) => void): void;
}
/** The result of Copy selected rows: the rows copied, or more than MAX_COPY_ROWS selected (nothing copied). */
export type CopyLine = { kind: 'copied'; rows: number } | { kind: 'too-many' };

/** An ExportSource over rows the page already holds (the business tabs), in windows of MAX_EXPORT_WINDOW. */
export function arraySource(tab: string, header: readonly string[], rows: ReadonlyArray<readonly CsvCell[]>): ExportSource {
  return {
    tab, header, count: rows.length,
    async *windows() { for (let i = 0; i < rows.length; i += MAX_EXPORT_WINDOW) yield rows.slice(i, i + MAX_EXPORT_WINDOW); },
  };
}

/** One answer of the row source (the Worker's `export-rows`): the rows asked for, the length of the list they come from, and its version. */
export interface RowsWindow { version: number; count: number; rows: ReadonlyArray<readonly CsvCell[]> }

/**
 * An ExportSource over a list that lives elsewhere (the list Worker): `ranges` are the rows to write, inclusive `[lo, hi]` index pairs in file order
 * (the whole list, or the selection), of a list of `listCount` rows (the result the menu named). Each window is fetched when the previous one was
 * written. A window from another version of the list, from a list of another length, or shorter than asked fails the export (reason `write`): the file
 * would mix two lists, or hold the first rows of a longer one.
 */
export function windowedSource(o: {
  tab: string; header: readonly string[]; ranges: ReadonlyArray<readonly [number, number]>; listCount: number;
  rowsAt(start: number, count: number): Promise<RowsWindow>; window?: number;
}): ExportSource {
  const size = Math.max(1, Math.min(o.window ?? MAX_EXPORT_WINDOW, MAX_EXPORT_WINDOW));
  const count = o.ranges.reduce((n, r) => n + Math.max(0, r[1] - r[0] + 1), 0);
  return {
    tab: o.tab, header: o.header, count,
    async *windows() {
      let version: number | null = null;
      for (const [lo, hi] of o.ranges) {
        for (let start = lo; start <= hi; start += size) {
          const n = Math.min(size, hi - start + 1);
          const w = await o.rowsAt(start, n);
          if (version === null) version = w.version;
          if (w.version !== version || w.count !== o.listCount || w.rows.length !== n) throw new Error('the list changed during the export');
          yield w.rows;
        }
      }
    },
  };
}

/** The Stockpiles CSV: one row per item of the shown stockpile, in the table's order; `state` is `below`, `near` or `at`. */
export const STOCKPILE_CSV_HEADER: readonly string[] = ['item', 'type_id', 'target', 'have', 'missing', 'state'];
export const stockpileCsvRow = (l: { name: string; typeId: number; target: number; have: number; missing: number; state: string }): CsvCell[] => [l.name, l.typeId, l.target, l.have, l.missing, l.state];

const DISK_FULL = /ENOSPC|disk (is )?full|no space/i;

/** The reason of a failure. */
export function failReason(e: unknown): ExportReason {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'too_large') return 'size';
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  return DISK_FULL.test(message) ? 'disk' : 'write';
}

class SizeError extends Error { readonly code = 'too_large'; }
class Cancelled extends Error {}

/**
 * Starts an export. `files.beginSave` is called before this returns (synchronously), so the caller's user gesture is still there; a source of no rows
 * never opens the dialog.
 */
export function streamCsv(o: StreamOptions): ExportJob {
  let cancelled = false;
  const files = o.files;
  const max = o.chunkBytes ?? CSV_CHUNK_BYTES;
  const begin = o.source.count <= 0 ? Promise.reject(new Error('no rows to export'))
    : files?.beginSave && files.writeChunk && files.endSave && files.abortSave
    ? files.beginSave({ suggestedName: csvFileName(o.source.tab, o.now, o.basis, o.timeZone), extensions: ['csv'] })
    : Promise.reject(new Error('this host has no stream save'));

  async function run(): Promise<ExportResult> {
    let open = false;
    try {
      if (!(await begin)) return { kind: 'cancelled' };
      open = true;
      const check = (): void => { if (cancelled) throw new Cancelled(); };
      check();
      let bytes = 0, rows = 0;
      const write = async (chunk: Uint8Array): Promise<void> => {
        bytes += chunk.byteLength;
        if (bytes > STREAM_MAX_BYTES) throw new SizeError('the export is larger than 512 MiB');
        await files!.writeChunk!({ data: chunk });
        check();
      };
      // Text waits in `pending` until it may fill a chunk (a UTF-16 unit is at most 3 UTF-8 bytes); the last, partial chunk goes back to `pending`
      // (decoded with ignoreBOM: a U+FEFF of a cell that starts that chunk is text, not a byte order mark to drop).
      let pending = csvRow(o.source.header);
      const flush = async (all: boolean): Promise<void> => {
        const chunks = encodeChunks(pending, max);
        const keep = all ? chunks.length : chunks.length - 1;
        for (let i = 0; i < keep; i++) await write(chunks[i]!);
        pending = all || chunks.length === 0 ? '' : new TextDecoder('utf-8', { ignoreBOM: true }).decode(chunks[chunks.length - 1]);
      };
      o.onProgress?.(0, o.source.count);
      for await (const win of o.source.windows()) {
        check();
        for (const r of win) pending += csvRow(r);
        rows += win.length;
        if (pending.length * 3 >= max) await flush(false);
        o.onProgress?.(rows, o.source.count);
      }
      check();
      await flush(true);
      check();
      await files!.endSave!();
      open = false;
      return { kind: 'saved', rows };
    } catch (e) {
      if (open) await files!.abortSave!().catch(() => undefined);
      return e instanceof Cancelled ? { kind: 'cancelled' } : { kind: 'failed', reason: failReason(e) };
    }
  }
  const done = run();
  return { cancel() { cancelled = true; }, done };
}
