// CSV quoting, formula mark, ISO UTC, fixed header, chunks, UTC in both bases, the file name date in the basis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCsv, csvCell, csvFileName, csvRow, encodeChunks, isoUtc, CSV_CHUNK_BYTES, ITEMS_CSV_HEADER } from '../src/logic/csv.js';

const T = Date.UTC(2026, 10, 2, 13, 20, 0);
const dec = new TextDecoder('utf-8', { fatal: true });
const join = (chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
};

test('U13 quoting: RFC 4180 on comma, quote, CR and LF only; quotes are doubled', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(''), '');
  assert.equal(csvCell(' padded '), ' padded ');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('a\rb'), '"a\rb"');
  assert.equal(csvCell('Ångström ✓'), 'Ångström ✓');
  assert.equal(csvCell('a;b'), 'a;b');
});

test('U13 numbers and empty cells: no formatting; a missing value is empty, never 0; a number is never formula-marked', () => {
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(Number.NaN), '');
  assert.equal(csvCell(Number.POSITIVE_INFINITY), '');
  assert.equal(csvCell(1234567.5), '1234567.5');
  assert.equal(csvCell(0), '0');
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell(9_007_199_254_740_991), '9007199254740991');
});

test("U13 the formula mark: a string that starts with = + - @ TAB or CR gets a leading ', before quoting", () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@x'), "'@x");
  assert.equal(csvCell('\tx'), "'\tx");
  assert.equal(csvCell('\rx'), '"\'\rx"');
  assert.equal(csvCell('=SUM(A1,A2)'), '"\'=SUM(A1,A2)"');
  assert.equal(csvCell("'=x"), "'=x", 'already starts with a quote mark: not a formula start');
  assert.equal(csvCell('a=b'), 'a=b');
  assert.equal(csvCell('x-y'), 'x-y');
});

test('U13 times: ISO 8601 UTC to the second, no milliseconds, never local', () => {
  assert.equal(isoUtc(T), '2026-11-02T13:20:00Z');
  assert.equal(isoUtc(T + 999), '2026-11-02T13:20:00Z');
  assert.equal(isoUtc(Date.UTC(2026, 0, 1)), '2026-01-01T00:00:00Z');
  assert.equal(csvCell({ utcMs: T }), '2026-11-02T13:20:00Z');
});

test('U13 rows end with \\n, never CRLF; the file is the header row then the rows', () => {
  assert.equal(csvRow(['a', 'b,c', 1, null, { utcMs: T }]), 'a,"b,c",1,,2026-11-02T13:20:00Z\n');
  assert.equal(buildCsv(['h1', 'h2'], [['x', 1], ['y', null]]), 'h1,h2\nx,1\ny,\n');
  assert.equal(buildCsv(['h1', 'h2'], []), 'h1,h2\n');
  assert.ok(!buildCsv(['h'], [['a']]).includes('\r'));
  assert.ok(!buildCsv(['h'], [['a']]).startsWith('﻿'), 'no BOM');
});

test('U13 the Items header is the fixed list of S43, in this order, in snake case', () => {
  const header = 'owner,owner_kind,item,custom_name,type_id,group,category,quantity,volume_m3,place,place_id,system,region,container,flag,single_item,blueprint_copy,price_isk,value_isk,price_state,price_basis,price_as_of,data_as_of,item_id';
  assert.equal(buildCsv(ITEMS_CSV_HEADER, []), `${header}\n`);
  assert.equal(ITEMS_CSV_HEADER.length, 24);
  assert.ok(ITEMS_CSV_HEADER.every(h => /^[a-z0-9]+(_[a-z0-9]+)*$/.test(h)));
});

test('U13 chunks: 1 MiB is the default; a chunk holds whole code points, so it never ends inside a multi-byte character', () => {
  assert.equal(CSV_CHUNK_BYTES, 1_048_576);
  // 'ab' (2 bytes) + 4 x '€' (3 bytes each = 12): 14 bytes. maxBytes 10 -> a b € € = 8 bytes (a third € would make 11), then € € = 6.
  const euro = encodeChunks('ab€€€€', 10);
  assert.deepEqual(euro.map(c => c.length), [8, 6]);
  assert.equal(dec.decode(euro[0]), 'ab€€');
  assert.equal(dec.decode(euro[1]), '€€');
  // 3 x 😀 (4 bytes, a surrogate pair): maxBytes 10 -> 8 bytes (two), then 4. Never half a pair.
  const emoji = encodeChunks('😀😀😀', 10);
  assert.deepEqual(emoji.map(c => c.length), [8, 4]);
  assert.deepEqual(emoji.map(c => dec.decode(c)), ['😀😀', '😀']);
  assert.deepEqual(encodeChunks('', 10), []);
  assert.deepEqual(encodeChunks('abc', 10).map(c => dec.decode(c)), ['abc']);
  assert.deepEqual(encodeChunks('abcdefghij', 10).map(c => c.length), [10], 'exactly maxBytes fits one chunk');
  assert.deepEqual(encodeChunks('abcdefghijk', 10).map(c => c.length), [10, 1]);
});

test('U13 chunks at the default size: 1 000 000 x "€" (3 000 000 bytes) -> 1 048 575, 1 048 575, 902 850; joined bytes equal the UTF-8', () => {
  // floor(1 048 576 / 3) = 349 525 characters = 1 048 575 bytes per full chunk; 3 000 000 - 2 x 1 048 575 = 902 850.
  const text = '€'.repeat(1_000_000);
  const chunks = encodeChunks(text);
  assert.deepEqual(chunks.map(c => c.length), [1_048_575, 1_048_575, 902_850]);
  assert.ok(chunks.every(c => c.length <= CSV_CHUNK_BYTES));
  assert.deepEqual(join(chunks), new TextEncoder().encode(text));
  // Mixed widths: every chunk decodes on its own (fatal decoder), every non-last chunk is within 3 bytes of the limit.
  const mixed = 'a€😀é'.repeat(300_000);
  const parts = encodeChunks(mixed, 100_000);
  for (const [i, c] of parts.entries()) {
    assert.ok(c.length <= 100_000);
    if (i < parts.length - 1) assert.ok(c.length >= 100_000 - 3);
    dec.decode(c);
  }
  assert.equal(dec.decode(join(parts)), mixed);
});

test('U19 the CSV is UTC in both bases: the same rows give the same bytes whatever the basis', () => {
  const rows = [['Tritanium', { utcMs: T }, { utcMs: T + 60_000 }]];
  const utc = buildCsv(['item', 'price_as_of', 'data_as_of'], rows, { basis: 'utc', timeZone: 'Europe/Warsaw' });
  const local = buildCsv(['item', 'price_as_of', 'data_as_of'], rows, { basis: 'local', timeZone: 'Europe/Warsaw' });
  assert.equal(utc, local);
  assert.equal(utc, 'item,price_as_of,data_as_of\nTritanium,2026-11-02T13:20:00Z,2026-11-02T13:21:00Z\n');
  assert.ok(!utc.includes(' UTC') && !utc.includes('(UTC)'), 'no markers in a CSV');
});

test('U19 the file name date is today in the cell basis: UTC or the zone, across midnight', () => {
  const late = Date.UTC(2026, 10, 2, 23, 30, 0); // 2 Nov 23:30 UTC = 3 Nov 00:30 in Warsaw (UTC+1), 2 Nov 18:30 in New York (UTC-5)
  assert.equal(csvFileName('items', late, 'utc', 'Europe/Warsaw'), 'assets-items-2026-11-02.csv');
  assert.equal(csvFileName('items', late, 'local', 'Europe/Warsaw'), 'assets-items-2026-11-03.csv');
  assert.equal(csvFileName('items', late, 'local', 'America/New_York'), 'assets-items-2026-11-02.csv');
  assert.equal(csvFileName('items', Date.UTC(2026, 0, 5, 0, 0, 0), 'utc', 'Pacific/Auckland'), 'assets-items-2026-01-05.csv');
  assert.equal(csvFileName('items', Date.UTC(2026, 0, 5, 0, 0, 0), 'local', 'Pacific/Auckland'), 'assets-items-2026-01-05.csv', 'Auckland is UTC+13 in January: 13:00 on the 5th');
  assert.equal(csvFileName('wallet', late, 'utc', 'UTC'), 'assets-wallet-2026-11-02.csv');
});
