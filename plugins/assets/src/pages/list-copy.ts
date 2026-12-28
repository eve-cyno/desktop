// Copy of the list page: the selected rows as tab-separated lines of the cells the grid shows, asked from the Worker one window at a time, and the
// details panel's text, both put on the clipboard. The plugin session refuses every permission (host/src/plugins.ts), so `navigator.clipboard.writeText` is
// refused; the copy goes through the page first (page-copy.ts, execCommand in the gesture) and the clipboard API is the second try.
import type { Clock } from '../ports.js';
import type { CopyLine } from './export.js';
import { LIST_TEXT } from '../strings.js';
import { MAX_WINDOW, type ColId, type RowOut } from '../worker/protocol.js';
import { MAX_COPY_ROWS } from '../view/grid.js';
import { tsvCell } from '../logic/tsv.js';
import { copyInGesture, type CopyDocLike } from './page-copy.js';

/** Most the copy waits for one window of rows. */
const COPY_WAIT_MS = 10_000;

export interface CopyDeps {
  clock: Pick<Clock, 'setTimeout' | 'clearTimeout'>;
  /** Asks the Worker for rows `start .. start + count` of the current query. */
  requestWindow(gen: number, start: number, count: number, cols: ColId[]): void;
  /** The gen of the current query, and the number of rows its result has. */
  gen(): number;
  resultCount(): number;
  selectedCount(): number;
  columns(): ColId[];
  say(text: string): void;
  isDead(): boolean;
}

export interface Copier {
  /** Ctrl+C: the rows of the (inclusive) ranges. With `onCopied` (the Export menu) a copied or too-many result goes there, not to `say`. */
  copyRanges(ranges: ReadonlyArray<readonly [number, number]>, onCopied?: (line: CopyLine) => void): Promise<void>;
  /** The details panel's Copy: `text` as it is. */
  copyText(text: string): Promise<void>;
  /** A `rows` answer: settles the copy that waits for exactly these rows. */
  rows(m: { gen: number; start: number; rows: RowOut[] }): void;
  /** A new result: the rows a copy waits for are not the list any more. */
  listChanged(): void;
  stop(): void;
}

/** True when the text went to the clipboard: through the page in the gesture first, then the clipboard API; false when both fail. */
export async function writeClipboard(text: string): Promise<boolean> {
  const doc = (globalThis as { document?: CopyDocLike }).document;
  if (doc && copyInGesture(doc, text)) return true;
  const clipboard = (globalThis as { navigator?: { clipboard?: { writeText(text: string): Promise<void> } } }).navigator?.clipboard;
  if (!clipboard) return false;
  try { await clipboard.writeText(text); return true; } catch { return false; }
}

export function createCopier(d: CopyDeps): Copier {
  /** The copy waits for the rows of one window (same gen as the current query); null when the list changed or nothing came. */
  let wait: { gen: number; start: number; need: number; done(rows: RowOut[] | null): void } | null = null;
  let copying = false;

  function rowsAt(start: number, count: number, cols: ColId[]): Promise<RowOut[] | null> {
    return new Promise((resolve) => {
      const gen = d.gen();
      const timer = d.clock.setTimeout(() => finish(null), COPY_WAIT_MS);
      const finish = (rows: RowOut[] | null): void => {
        d.clock.clearTimeout(timer);
        if (wait?.done === finish) wait = null;
        resolve(rows);
      };
      // the grid asks for windows too (same gen): an answer that starts here but is shorter than what this copy needs is not this copy's
      wait = { gen, start, need: Math.min(count, d.resultCount() - start), done: finish };
      d.requestWindow(gen, start, count, cols);
    });
  }

  return {
    async copyRanges(ranges, onCopied) {
      if (copying) return;
      if (d.selectedCount() > MAX_COPY_ROWS) { if (onCopied) onCopied({ kind: 'too-many' }); else d.say(LIST_TEXT.tooManyToCopy); return; }
      copying = true;
      try {
        const cols = d.columns();
        const lines: string[] = [];
        for (const [lo, hi] of ranges) {
          for (let at = lo; at <= hi; at += MAX_WINDOW) {
            const rows = await rowsAt(at, Math.min(MAX_WINDOW, hi - at + 1), cols);
            if (rows === null || d.isDead()) return;
            for (const r of rows.slice(0, hi - at + 1)) lines.push(r.cells.map(tsvCell).join('\t'));
          }
        }
        if (lines.length === 0) return;
        const ok = await writeClipboard(lines.join('\n'));
        if (d.isDead()) return;
        if (ok && onCopied) onCopied({ kind: 'copied', rows: lines.length });
        else d.say(ok ? LIST_TEXT.copied(lines.length) : LIST_TEXT.copyFailed);
      } catch { /* the Worker did not answer: nothing was copied and nothing is announced */ } finally { copying = false; }
    },
    async copyText(text) {
      const ok = await writeClipboard(text);
      if (!d.isDead()) d.say(ok ? LIST_TEXT.copiedDetails : LIST_TEXT.copyDetailsFailed);
    },
    rows(m) {
      if (wait && m.gen === wait.gen && m.start === wait.start && m.rows.length >= wait.need) wait.done(m.rows);
    },
    listChanged() { wait?.done(null); },
    stop() { wait?.done(null); },
  };
}
