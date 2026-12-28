// The Items CSV of 100 000 rows leaves through the stream save of API 1.13. Rows come out of the list engine in windows of raw
// values (`export-rows`), the text goes in chunks of at most 1 MiB, each cut on a UTF-8 boundary and owning its buffer (`slice`, not `subarray`), each
// `writeChunk` awaited (the fake answers a second call in flight with `rate_limited`). The file holds every row. A cancel at chunk 3 aborts the stream
// and leaves no file; a failure maps to one of the three export failure reasons; an export with no user gesture shows the failure and writes nothing.
// The peak RSS of the 100 000-row run is printed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ListEngine } from '../src/worker/engine.js';
import { parseMessage as parse, type ExportRowsReply, type HolderChunkMsg } from '../src/worker/protocol.js';
import { ITEMS_CSV_HEADER, CSV_CHUNK_BYTES, csvRow, type CsvCell } from '../src/logic/csv.js';
import { failReason, streamCsv, windowedSource, type ExportSource } from '../src/pages/export.js';
import { FakeFiles } from './fakes/files.js';
import { STATION_IDS, T, typesPackBytes, universePackBytes } from './fixtures/packs.js';

const ROWS = 100_000, PAGE = 5000, NOW = Date.parse('2026-11-03T22:30:00Z');
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const TYPE_IDS = [T.tritanium, T.pyerite, T.mexallon, T.isogen, T.nocxium, T.shieldExtender, T.laser, T.laser2, T.rifter, T.mammoth, T.drake];
/** Custom names with 2-, 3- and 4-byte UTF-8 (a chunk boundary inside one of them would break the text). */
const NAMES = ['Ŝkipper’s “Rifter”', 'Ящик ✓ ammo', '🚀 Bythlak, the "fast"', '=SUM(A1)'];

/** The length of each test engine's list (the `listCount` an export names). */
const sizes = new WeakMap<ListEngine, number>();

function loadedEngine(rows: number): ListEngine {
  const e = new ListEngine();
  sizes.set(e, rows);
  e.run({ type: 'init', types: buf(typesPackBytes()), universe: buf(universePackBytes()), timeZone: 'UTC', timeBasis: 'utc', now: NOW });
  e.run({ type: 'places', roots: STATION_IDS.map((id, i) => ({ id, kind: 'station' as const, label: `Station ${String(i).padStart(2, '0')}`, systemId: null })) });
  e.run({ type: 'holders', holders: [{ idx: 0, ownerId: 9001, name: 'Alpha', attention: false, dataAsOf: NOW }] });
  e.run({ type: 'load-begin', gen: 1, total: rows });
  for (let from = 0; from < rows; from += PAGE) {
    const n = Math.min(PAGE, rows - from);
    const m: HolderChunkMsg = {
      type: 'holder-chunk', gen: 1, holder: 0,
      itemId: new Float64Array(n), typeId: new Int32Array(n), quantity: new Float64Array(n), locationId: new Float64Array(n),
      rootId: new Float64Array(n), rootType: new Uint8Array(n), flag: new Uint16Array(n), flagNames: from === 0 ? ['Hangar'] : [],
      bits: new Uint8Array(n), depth: new Uint8Array(n), names: [],
    };
    for (let i = 0; i < n; i++) {
      const k = from + i;
      m.itemId[i] = 1_000_000_000 + k; m.typeId[i] = TYPE_IDS[k % TYPE_IDS.length]!; m.quantity[i] = 1 + ((k * 7919) % 5000);
      m.rootId[i] = STATION_IDS[k % STATION_IDS.length]!; m.locationId[i] = m.rootId[i]!; m.bits[i] = k % 7 === 0 ? 1 : 0;
      if (k % 97 === 0) m.names.push([i, NAMES[k % NAMES.length]!]);
    }
    e.run(m);
  }
  e.run({ type: 'load-end', gen: 1 });
  const r = e.run({ type: 'query', gen: 2, sort: [{ col: 'itemId', dir: 'asc' }] })[0]!;
  assert.equal(r.type, 'result');
  return e;
}

/** The list Worker's `export-rows` as a source; every message goes through `parse` as it would on the wire. */
function engineSource(e: ListEngine, gen: number, ranges: ReadonlyArray<readonly [number, number]>, listCount = sizes.get(e)!): ExportSource {
  return windowedSource({
    tab: 'items', header: ITEMS_CSV_HEADER, ranges, listCount,
    rowsAt: async (start, count) => {
      const m = parse({ type: 'export-rows', gen, start, count });
      assert.ok(m, `export-rows ${start}+${count} parses`);
      const r = e.run(m)[0] as ExportRowsReply;
      assert.equal(r.type, 'export-rows');
      return r;
    },
  });
}

interface Watch { chunks: number; max: number; newlines: number; owned: boolean; utf8: boolean; inFlight: number; maxInFlight: number; aborts: number; hash: ReturnType<typeof createHash> }
/** Wraps the fake's stream calls: chunk sizes, buffer ownership, UTF-8 validity of each chunk alone, calls in flight, aborts. */
function watch(f: FakeFiles, onChunk?: (n: number) => void): Watch {
  const w: Watch = { chunks: 0, max: 0, newlines: 0, owned: true, utf8: true, inFlight: 0, maxInFlight: 0, aborts: 0, hash: createHash('sha256') };
  const write = f.writeChunk.bind(f), abort = f.abortSave.bind(f);
  const dec = new TextDecoder('utf-8', { fatal: true });
  f.writeChunk = async (p) => {
    w.chunks++;
    onChunk?.(w.chunks);
    const d = p.data;
    w.max = Math.max(w.max, d.byteLength);
    if (d.byteOffset !== 0 || d.buffer.byteLength !== d.byteLength) w.owned = false;
    try { dec.decode(d); } catch { w.utf8 = false; }
    for (let i = 0; i < d.length; i++) if (d[i] === 0x0a) w.newlines++;
    w.hash.update(d);
    w.inFlight++; w.maxInFlight = Math.max(w.maxInFlight, w.inFlight);
    try { await write(p); } finally { w.inFlight--; }
  };
  f.abortSave = async () => { w.aborts++; await abort(); };
  return w;
}

test('I13: 100 000 rows leave in chunks of at most 1 MiB, every row in the file (peak RSS printed)', async () => {
  let peak = process.memoryUsage().rss;
  const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  try {
    const e = loadedEngine(ROWS);
    const files = new FakeFiles({ retain: false });
    const w = watch(files, () => { peak = Math.max(peak, process.memoryUsage().rss); });
    files.gesture();
    let progress = 0;
    const job = streamCsv({ files, source: engineSource(e, 2, [[0, ROWS - 1]]), now: NOW, basis: 'local', timeZone: 'Europe/Warsaw', onProgress: (n) => { progress = n; } });
    const r = await job.done;
    assert.deepEqual(r, { kind: 'saved', rows: ROWS });
    assert.equal(progress, ROWS);
    assert.equal(files.files.length, 1);
    assert.equal(files.files[0]!.name, 'assets-items-2026-11-03.csv', 'the date of the time basis (22:30 UTC is 23:30 in Warsaw, the same day)');
    assert.equal(files.files[0]!.sha256, w.hash.digest('hex'), 'the file is the chunks, in order');
    assert.ok(w.chunks > 3, `${w.chunks} chunks`);
    assert.ok(w.max <= CSV_CHUNK_BYTES, `largest chunk ${w.max} bytes`);
    assert.ok(w.owned, 'every chunk owns its buffer (slice, not subarray)');
    assert.ok(w.utf8, 'every chunk is valid UTF-8 on its own (cut on a code point boundary)');
    assert.equal(w.maxInFlight, 1, 'each writeChunk is awaited before the next');
    assert.equal(w.newlines, ROWS + 1, 'the header and every row');
    assert.equal(w.aborts, 0);
    assert.equal(files.streamOpen, false);
    peak = Math.max(peak, process.memoryUsage().rss);
    console.log(`I13 ${ROWS} rows: ${w.chunks} chunks, ${files.files[0]!.size} bytes, peak RSS ${(peak / 1048576).toFixed(0)} MiB`);
  } finally { clearInterval(sample); }
});

test('I13: the file is the header and the rows, byte for byte (a small list, every chunk boundary inside multi-byte text)', async () => {
  const e = loadedEngine(3000);
  const rows: CsvCell[][] = [];
  for (let s = 0; s < 3000; s += 1000) rows.push(...(e.run({ type: 'export-rows', gen: 2, start: s, count: 1000 })[0] as ExportRowsReply).rows);
  const expected = csvRow(ITEMS_CSV_HEADER) + rows.map((r) => csvRow(r)).join('');
  assert.ok(expected.includes('🚀 Bythlak, the ""fast""') && expected.includes("'=SUM(A1)"), 'quoted and formula-marked names');
  for (const chunkBytes of [7, 64, 4099]) {
    const files = new FakeFiles();
    const w = watch(files);
    files.gesture();
    const r = await streamCsv({ files, source: engineSource(e, 2, [[0, 2999]]), now: NOW, basis: 'utc', timeZone: 'UTC', chunkBytes }).done;
    assert.deepEqual(r, { kind: 'saved', rows: 3000 });
    assert.ok(w.max <= chunkBytes && w.utf8 && w.owned, `chunkBytes ${chunkBytes}: max ${w.max}, utf8 ${w.utf8}, owned ${w.owned}`);
    const text = files.files[0]!.text();
    assert.equal(text.length, expected.length, `chunkBytes ${chunkBytes}: length`);
    assert.ok(text === expected, `chunkBytes ${chunkBytes}: the same text`);
  }
});

test('I13: a selection exports only its rows, in order', async () => {
  const e = loadedEngine(3000);
  const files = new FakeFiles();
  files.gesture();
  const r = await streamCsv({ files, source: engineSource(e, 2, [[5, 6], [2500, 2999]]), now: NOW, basis: 'utc', timeZone: 'UTC' }).done;
  assert.deepEqual(r, { kind: 'saved', rows: 502 });
  const lines = files.files[0]!.text().split('\n').filter((l) => l !== '');
  assert.equal(lines.length, 503);
  const id = (l: string): string => l.slice(l.lastIndexOf(',') + 1);
  assert.deepEqual([id(lines[1]!), id(lines[2]!), id(lines[3]!), id(lines[502]!)], ['1000000005', '1000000006', '1000002500', '1000002999']);
});

test('I13: a cancel at chunk 3 aborts the stream and leaves no file', async () => {
  const e = loadedEngine(20_000);
  const files = new FakeFiles();
  let job: ReturnType<typeof streamCsv> | null = null;
  const w = watch(files, (n) => { if (n === 3) job!.cancel(); });
  files.gesture();
  job = streamCsv({ files, source: engineSource(e, 2, [[0, 19_999]]), now: NOW, basis: 'utc', timeZone: 'UTC', chunkBytes: 64 * 1024 });
  assert.deepEqual(await job.done, { kind: 'cancelled' });
  assert.equal(w.chunks, 3, 'nothing is written after the cancel');
  assert.equal(w.aborts, 1, 'Cancel calls abortSave');
  assert.equal(files.streamOpen, false);
  assert.equal(files.files.length, 0);
});

test('I13: a cancel before the first chunk and a dialog the user cancels write no file', async () => {
  const e = loadedEngine(500);
  const files = new FakeFiles();
  const w = watch(files);
  files.gesture();
  const job = streamCsv({ files, source: engineSource(e, 2, [[0, 499]]), now: NOW, basis: 'utc', timeZone: 'UTC' });
  assert.equal(files.dialogs.length, 1, 'beginSave ran before streamCsv returned (the user gesture is still there)');
  job.cancel();
  assert.deepEqual(await job.done, { kind: 'cancelled' });
  assert.equal(w.chunks, 0);
  assert.equal(w.aborts, 1);
  assert.equal(files.streamOpen, false);
  files.gesture();
  files.answer = null;
  assert.deepEqual(await streamCsv({ files, source: engineSource(e, 2, [[0, 499]]), now: NOW, basis: 'utc', timeZone: 'UTC' }).done, { kind: 'cancelled' });
  assert.equal(files.files.length, 0);
  assert.equal(files.dialogs.length, 2);
});

test('P5: an export with no user gesture fails (the file could not be written) and writes no file', async () => {
  const e = loadedEngine(500);
  const files = new FakeFiles();
  const r = await streamCsv({ files, source: engineSource(e, 2, [[0, 499]]), now: NOW, basis: 'utc', timeZone: 'UTC' }).done;
  assert.deepEqual(r, { kind: 'failed', reason: 'write' });
  assert.equal(files.files.length, 0);
  assert.equal(files.dialogs.length, 0);
  assert.equal(files.streamOpen, false);
});

test('I13: a failing write or end maps to an S43 reason; the stream is aborted and no file is written', async () => {
  const e = loadedEngine(3000);
  for (const at of ['write', 'end'] as const) {
    const files = new FakeFiles();
    files.gesture();
    files.failAt(at, at === 'write' ? 2 : 1);
    const r = await streamCsv({ files, source: engineSource(e, 2, [[0, 2999]]), now: NOW, basis: 'utc', timeZone: 'UTC', chunkBytes: 4096 }).done;
    assert.deepEqual(r, { kind: 'failed', reason: 'write' }, at);
    assert.equal(files.files.length, 0, at);
    assert.equal(files.streamOpen, false, at);
  }
  // A stream over its cap: `too_large` from the host is the size reason.
  const small = new FakeFiles({ capBytes: 10_000 });
  small.gesture();
  assert.deepEqual(await streamCsv({ files: small, source: engineSource(e, 2, [[0, 2999]]), now: NOW, basis: 'utc', timeZone: 'UTC', chunkBytes: 4096 }).done, { kind: 'failed', reason: 'size' });
  assert.equal(small.files.length, 0);
  // A host that passes the system's text through: a full disk.
  const full = new FakeFiles();
  full.gesture();
  const write = full.writeChunk.bind(full);
  let n = 0;
  full.writeChunk = async (p) => { if (++n === 2) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'unavailable' }); return write(p); };
  assert.deepEqual(await streamCsv({ files: full, source: engineSource(e, 2, [[0, 2999]]), now: NOW, basis: 'utc', timeZone: 'UTC', chunkBytes: 4096 }).done, { kind: 'failed', reason: 'disk' });
  assert.equal(full.files.length, 0);
  // A host with no stream save.
  assert.deepEqual(await streamCsv({ files: { saveText: async () => true }, source: engineSource(e, 2, [[0, 1]]), now: NOW, basis: 'utc', timeZone: 'UTC' }).done, { kind: 'failed', reason: 'write' });
});

test('I13: the reasons of S43', () => {
  assert.equal(failReason(Object.assign(new Error('chunk larger than 1 MiB'), { code: 'too_large' })), 'size');
  assert.equal(failReason(new Error('ENOSPC: no space left on device')), 'disk');
  assert.equal(failReason(new Error('The disk is full')), 'disk');
  assert.equal(failReason(Object.assign(new Error('the file could not be written'), { code: 'unavailable' })), 'write');
  assert.equal(failReason(Object.assign(new Error('no user gesture'), { code: 'not_permitted' })), 'write');
  assert.equal(failReason(null), 'write');
});

test('I13: a list that changes during the export fails it (no file mixing two lists)', async () => {
  const e = loadedEngine(3000);
  const files = new FakeFiles();
  files.gesture();
  let calls = 0;
  const source = windowedSource({
    tab: 'items', header: ITEMS_CSV_HEADER, ranges: [[0, 2999]], listCount: 3000,
    rowsAt: async (start, count) => {
      if (++calls === 2) e.run({ type: 'query', gen: 3, sort: [{ col: 'itemId', dir: 'desc' }] });
      return e.run({ type: 'export-rows', gen: 2, start, count })[0] as ExportRowsReply;
    },
  });
  assert.deepEqual(await streamCsv({ files, source, now: NOW, basis: 'utc', timeZone: 'UTC' }).done, { kind: 'failed', reason: 'write' });
  assert.equal(files.files.length, 0);
  assert.equal(files.streamOpen, false);
});

test('I13: a window from a list of another length fails the export (the menu named a shorter list; the file would hold its first rows only)', async () => {
  const e = loadedEngine(3000);
  const files = new FakeFiles();
  files.gesture();
  // The menu was opened on a result of 2000 rows; the Worker now answers a list of 3000 under the same version: the windows fill, the count tells.
  const r = await streamCsv({ files, source: engineSource(e, 2, [[0, 1999]], 2000), now: NOW, basis: 'utc', timeZone: 'UTC' }).done;
  assert.deepEqual(r, { kind: 'failed', reason: 'write' });
  assert.equal(files.files.length, 0);
  assert.equal(files.streamOpen, false);
});

test('I13: nothing to write (no rows named) fails at once: no dialog, no file, never a header-only file', async () => {
  const e = loadedEngine(10);
  const files = new FakeFiles();
  files.gesture();
  const r = await streamCsv({ files, source: engineSource(e, 2, []), now: NOW, basis: 'utc', timeZone: 'UTC' }).done;
  assert.deepEqual(r, { kind: 'failed', reason: 'write' });
  assert.equal(files.dialogs.length, 0, 'no save dialog for nothing');
  assert.equal(files.files.length, 0);
});

test('I13: a U+FEFF that starts the text kept back for the next chunk stays in the file', async () => {
  const header = ['n', 'custom_name'];
  const rows: CsvCell[][] = Array.from({ length: 60 }, (_, i) => [i, `\uFEFF${'y'.repeat(i % 7)}\uFEFFz`]);
  const want = createHash('sha256').update(Buffer.from(csvRow(header) + rows.map((r) => csvRow(r)).join(''), 'utf8')).digest('hex');
  // one row per window: every window ends in a flush, so the bytes after each cut go back through the decoder
  const source: ExportSource = { tab: 'items', header, count: rows.length, async *windows() { for (const r of rows) yield [r]; } };
  for (let chunkBytes = 4; chunkBytes <= 24; chunkBytes++) {
    const files = new FakeFiles();
    files.gesture();
    const r = await streamCsv({ files, source, now: NOW, basis: 'utc', timeZone: 'UTC', chunkBytes }).done;
    assert.deepEqual(r, { kind: 'saved', rows: rows.length });
    assert.equal(files.files[0]!.sha256, want, `chunkBytes ${chunkBytes}: the file is the text, every U+FEFF kept`);
  }
});

test('I13: export-rows answers raw cells for the query it names, and nothing for another', () => {
  const e = loadedEngine(200);
  const r = e.run({ type: 'export-rows', gen: 2, start: 7, count: 2 })[0] as ExportRowsReply;
  assert.equal(r.count, 200);
  assert.equal(r.rows.length, 2);
  const row = r.rows[0]!;
  assert.equal(row.length, ITEMS_CSV_HEADER.length);
  assert.equal(row[ITEMS_CSV_HEADER.indexOf('item_id')], 1_000_000_007);
  assert.equal(row[ITEMS_CSV_HEADER.indexOf('owner')], 'Alpha');
  assert.equal(typeof row[ITEMS_CSV_HEADER.indexOf('quantity')], 'number');
  assert.deepEqual(row[ITEMS_CSV_HEADER.indexOf('data_as_of')], { utcMs: NOW });
  const other = e.run({ type: 'export-rows', gen: 9, start: 0, count: 2 })[0] as ExportRowsReply;
  assert.equal(other.rows.length, 0);
  assert.equal(parse({ type: 'export-rows', gen: 2, start: 0, count: 1001 }), null, 'a window is at most 1000 rows');
});
