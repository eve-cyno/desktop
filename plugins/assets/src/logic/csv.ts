// CSV writing (RFC 4180). Pure: no host, no files.
// test/csv.test.ts is the contract.
import { formulaMark } from './formula.js';

/** A time cell: epoch ms, written as ISO 8601 UTC (`2026-11-02T13:20:00Z`, milliseconds dropped) whatever the time basis. */
export interface CsvTime { utcMs: number }
export type CsvCell = string | number | CsvTime | null;

/** The fixed Items header, in this order. */
export const ITEMS_CSV_HEADER: readonly string[] = [
  'owner', 'owner_kind', 'item', 'custom_name', 'type_id', 'group', 'category', 'quantity', 'volume_m3', 'place', 'place_id', 'system', 'region',
  'container', 'flag', 'single_item', 'blueprint_copy', 'price_isk', 'value_isk', 'price_state', 'price_basis', 'price_as_of', 'data_as_of', 'item_id',
];

const NEEDS_QUOTES = /[",\r\n]/;

/** A chunk with a buffer of its own: the host's params limit counts the whole buffer, so a view into a bigger one is copied (`slice`). */
function own(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.byteLength ? bytes : bytes.slice();
}

/** Largest chunk handed to the host's stream save (1 MiB). */
export const CSV_CHUNK_BYTES = 1_048_576;

/** `2026-11-02T13:20:00Z`; ms floored to the second. Never local. */
export function isoUtc(ms: number): string {
  const d = new Date(Math.floor(ms / 1000) * 1000);
  return `${d.toISOString().slice(0, 19)}Z`;
}

/**
 * One cell, RFC 4180.
 *  null -> ''; NaN / Infinity -> '' (a missing value is empty, never 0); number -> String(n) with no grouping or rounding
 *  (a number is never formula-marked, so -5 stays -5); CsvTime -> isoUtc.
 *  string: a leading `'` is added when it starts with = + - @ TAB or CR (formula mark, before quoting);
 *  then the cell is wrapped in `"` with inner `"` doubled when it holds a comma, a quote, CR or LF. Nothing else is quoted.
 */
export function csvCell(v: CsvCell): string {
  if (v === null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'object') return isoUtc(v.utcMs);
  const marked = formulaMark(v);
  return NEEDS_QUOTES.test(marked) ? `"${marked.replace(/"/g, '""')}"` : marked;
}

/** Cells joined with `,`, ended by `\n` (never CRLF). */
export function csvRow(cells: readonly CsvCell[]): string {
  let line = '';
  for (let i = 0; i < cells.length; i++) line += (i === 0 ? '' : ',') + csvCell(cells[i]);
  return `${line}\n`;
}

/**
 * The whole file text: the header row, then each row. `opts` (time basis, zone) exists so callers pass what they have; it never changes
 * the output (CSV times are UTC in both bases).
 */
export function buildCsv(header: readonly string[], rows: Iterable<readonly CsvCell[]>, opts?: { basis: 'local' | 'utc'; timeZone: string }): string {
  void opts;
  let out = csvRow(header);
  for (const row of rows) out += csvRow(row);
  return out;
}

/**
 * UTF-8 bytes of `text` in chunks of at most `maxBytes` (default CSV_CHUNK_BYTES). Greedy: a chunk takes whole code points until the
 * next one would not fit, so a chunk never ends inside a multi-byte sequence (nor inside a surrogate pair), the chunks joined equal
 * the UTF-8 of `text`, and every chunk but the last is within 3 bytes of `maxBytes`. Empty text -> []. `maxBytes` >= 4.
 */
export function encodeChunks(text: string, maxBytes?: number): Uint8Array[] {
  const limit = maxBytes ?? CSV_CHUNK_BYTES;
  const enc = new TextEncoder();
  const out: Uint8Array[] = [];
  let start = 0;
  let bytes = 0;
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    // A lone surrogate encodes as U+FFFD (3 bytes); a pair is one 4-byte code point.
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
    const width = c < 0x80 ? 1 : c < 0x800 ? 2 : pair ? 4 : 3;
    if (bytes + width > limit) {
      out.push(own(enc.encode(text.slice(start, i))));
      start = i;
      bytes = 0;
    }
    bytes += width;
    i += pair ? 2 : 1;
  }
  if (start < text.length) out.push(own(enc.encode(text.slice(start))));
  return out;
}

/**
 * `assets-<tab>-<YYYY-MM-DD>.csv`; the date is `now` as a calendar day in the cell basis: UTC date for 'utc', the date in `timeZone` for 'local'.
 */
export function csvFileName(tab: string, now: number, basis: 'local' | 'utc', timeZone: string): string {
  const zone = basis === 'utc' ? 'UTC' : timeZone;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `assets-${tab}-${part('year')}-${part('month')}-${part('day')}.csv`;
}
