// Node-only self-test of the bounded archive reader (market/zipread.ts): node dist/selftest-zip.js
// The archives come from test/zipwrite.mjs (test-only). The reader checks run again inside Electron's Node (ELECTRON_RUN_AS_NODE),
// so both runtimes are shown to have zlib.crc32 and inflateRawSync's maxOutputLength; the reader inside Electron's main process is
// MK-electron-unzip.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as cp from 'node:child_process';
import * as zlib from 'node:zlib';
import path from 'node:path';
import { readZip, extractTo, entryNameProblem, isDeviceName, ZIP_LIMITS, type ZipEntry, type ZipRefusal, type ZipResult } from './market/zipread';
import { selftest } from './selfcheck';

let failed = 0;
let suite: ReturnType<typeof selftest> | undefined; // the parent's end marker; the Electron child only counts failures
const check = (label: string, ok: boolean, extra = '') => {
  if (!ok) failed++;
  suite?.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

type WEntry = {
  name: string | Buffer; data?: Buffer | string; method?: number; level?: number; utf8?: boolean; mode?: number; made?: number; attr?: number;
  flags?: number; raw?: Buffer; crc?: number; csize?: number; usize?: number; descriptor?: true | 'nosig'; dcrc?: number; lname?: string | Buffer;
  lmethod?: number; lflags?: number; lcrc?: number; lcsize?: number; lusize?: number; lextra?: Buffer; cextra?: Buffer; local?: false;
  at?: number; offset?: number; disk?: number; after?: Buffer;
};
type WOpts = { base?: number; prefix?: Buffer; comment?: Buffer | string; commentLength?: number; total?: number; here?: number; cdSize?: number; cdOffset?: number;
  zip64Locator?: boolean; gap?: Buffer };
type Writer = { zip(entries: WEntry[], opts?: WOpts): Buffer; extra(id: number, data?: Buffer): Buffer };
const zw = require(path.resolve(__dirname, '../test/zipwrite.mjs')) as Writer;
const zip = zw.zip;

const show = (r: ZipResult): string => (r.ok ? `ok [${r.entries.map(e => e.name + (e.dir ? '/' : '')).join(',')}]`.slice(0, 300) : `${r.reason}${r.entry !== undefined ? '@' + r.entry : ''}`);
// The module object itself: the namespace import above only has getters, and the reader reads through to this object.
const zmod = require('node:zlib') as { crc32: unknown; inflateRawSync: typeof zlib.inflateRawSync };
const noise = (n: number): Buffer => { const b = Buffer.alloc(n); let s = 12345; for (let i = 0; i < n; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; b[i] = s >>> 24; } return b; };
const entriesOf = (r: ZipResult): ZipEntry[] => (r.ok ? r.entries : []);
const isRefused = (r: ZipResult, want: ZipRefusal, entry?: number): boolean => !r.ok && r.reason === want && (entry === undefined || r.entry === entry);
// The reader must never throw: a throw shows as the reason 'threw', so a missing bounds check fails its own check by name.
const tryRead = (buf: Buffer, limits?: Partial<typeof ZIP_LIMITS>): ZipResult => {
  try { return readZip(buf, limits); } catch { return { ok: false, reason: 'threw' as ZipRefusal }; }
};
const refused = (label: string, buf: Buffer, want: ZipRefusal, entry?: number, limits?: Partial<typeof ZIP_LIMITS>): void => {
  const r = tryRead(buf, limits);
  check(label, isRefused(r, want, entry), show(r));
};
const allRefused = (label: string, cases: [string, Buffer][], want: ZipRefusal): void => {
  const bad = cases.map(([n, b]) => [n, tryRead(b)] as const).filter(([, r]) => !isRefused(r, want)).map(([n, r]) => `${n}=${show(r)}`);
  check(label, bad.length === 0, bad.join(' | '));
};
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const source = (lines: number) => Buffer.from(Array.from({ length: lines }, (_, i) => `export const v${i} = ${(i * 7919) % 10007};\n`).join(''));
const codeOf = (f: () => void): { code: unknown; message: string } | null => {
  try { f(); return null; } catch (e) { return { code: (e as { code?: unknown }).code, message: String((e as Error).message) }; }
};

function readerChecks(): void {
  check('ZR-limits', JSON.stringify(ZIP_LIMITS) === JSON.stringify({ maxEntries: 2000, maxUnpacked: 67_108_864, maxRatio: 100, maxPath: 200, maxDepth: 16 }) && Object.isFrozen(ZIP_LIMITS));
  check('ZR-crc32-builtin', typeof zlib.crc32 === 'function' && zlib.crc32(Buffer.from('123456789')) === 0xcbf43926, `${process.versions.node} ${typeof zlib.crc32}`);

  // ---- archives the reader takes
  const manifest = Buffer.from('{"id":"dev.evecyno.test.zip","version":"1.0.0"}\n'), main = Buffer.from('console.log("main");\n');
  {
    const r = readZip(zip([{ name: 'plugin.json', data: manifest, method: 0 }, { name: 'main.js', data: main, method: 0 }]));
    const [a, b] = entriesOf(r);
    check('ZR-stored-ok', r.ok && r.entries.length === 2 && a.name === 'plugin.json' && !a.dir && a.size === manifest.length && !!a.data?.equals(manifest)
      && b.name === 'main.js' && !!b.data?.equals(main), show(r));
  }
  const big = source(6000);
  {
    const r = readZip(zip([{ name: 'plugin.json', data: manifest }, { name: 'lib/big.js', data: big, level: 9 }]));
    const [a, b] = entriesOf(r);
    check('ZR-deflate-ok', r.ok && !!a?.data?.equals(manifest) && b?.name === 'lib/big.js' && b.size === big.length && !!b.data?.equals(big), show(r));
  }
  {
    const r = readZip(zip([{ name: 'a.js', data: big, descriptor: true }, { name: 'b.js', data: main, descriptor: 'nosig' }, { name: 'c.js', data: main }]));
    const [a, b, c] = entriesOf(r);
    check('ZR-descriptor-ok', r.ok && !!a?.data?.equals(big) && !!b?.data?.equals(main) && !!c?.data?.equals(main), show(r));
  }
  {
    // A Java-made folder: deflate with the two-byte empty stream (csize 2, usize 0).
    const r = readZip(zip([{ name: 'a/', method: 0 }, { name: 'a/b/', method: 0 }, { name: 'a/b/c.txt', data: 'c' }, { name: 'd/e.txt', data: 'e' }, { name: 'j/', method: 8, mode: 0 }]));
    const es = entriesOf(r);
    check('ZR-dirs-ok', r.ok && es.map(e => `${e.name}:${e.dir ? 'd' : 'f'}:${e.size}:${e.data === null ? 'null' : e.data.toString()}`).join(' ')
      === 'a:d:0:null a/b:d:0:null a/b/c.txt:f:1:c d/e.txt:f:1:e j:d:0:null', show(r));
  }
  {
    const r = readZip(zip([{ name: 'stored.txt', method: 0 }, { name: 'deflated.txt', method: 8 }]));
    const es = entriesOf(r);
    check('ZR-empty-file-ok', r.ok && es.length === 2 && es.every(e => !e.dir && e.size === 0 && Buffer.isBuffer(e.data) && e.data.length === 0), show(r));
  }
  check('ZR-comment-ok', readZip(zip([{ name: 'plugin.json', data: manifest }], { comment: 'built by tools 1.0' })).ok);
  {
    const r = readZip(zip([]));
    check('ZR-empty-archive-ok', r.ok && r.entries.length === 0, show(r));
    // Well-formed extra fields other tools write (extended timestamp 0x5455, Unix ids 0x7875) are taken.
    const ut = zw.extra(0x5455, Buffer.from([3, 0, 0, 0, 0, 0, 0, 0, 0])), ux = zw.extra(0x7875, Buffer.from([1, 4, 0xe8, 3, 0, 0, 4, 0xe8, 3, 0, 0]));
    const re = readZip(zip([{ name: 'a.js', data: 'a', cextra: Buffer.concat([ut, ux]), lextra: Buffer.concat([ut, ux]) }]));
    check('ZR-extra-ok', re.ok && re.entries[0]?.data?.toString() === 'a', show(re));
  }
  {
    // A stored archive inside the archive (its end record signature near the end of the file): taken as one file, never opened.
    const inner = zip([{ name: 'evil.js', data: 'x' }]);
    const r = readZip(zip([{ name: 'plugin.json', data: manifest }, { name: 'assets/pack.zip', data: inner, method: 0 }]));
    const [, packed] = entriesOf(r);
    check('ZR-nested-zip-ok', r.ok && r.entries.length === 2 && packed?.name === 'assets/pack.zip' && !!packed.data?.equals(inner), show(r));
  }
  {
    const many = (n: number) => zip(Array.from({ length: n }, (_, i) => ({ name: `f${i}.txt`, data: '', method: 0 })));
    const r = readZip(many(2000));
    check('ZR-max-entries-ok', r.ok && r.entries.length === 2000, r.ok ? '' : show(r));
    refused('ZR-too-many', many(2001), 'too_many');
  }

  // ---- one refusal per reason
  allRefused('ZR-not-zip', [['text', Buffer.from('this is not an archive, only text that is long enough')], ['empty', Buffer.alloc(0)], ['zeros', Buffer.alloc(64)],
    ['split', (() => { const s = zip([{ name: 'a.txt', data: 'a' }]); s.writeUInt16LE(1, s.length - 22 + 4); return s; })()],
    ['here-differs', zip([{ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b' }], { here: 1 })]], 'not_zip');
  {
    const good = zip([{ name: 'plugin.json', data: manifest }, { name: 'main.js', data: big }]);
    allRefused('ZR-truncated', [['tail', good.subarray(0, good.length - 10)], ['half', good.subarray(0, good.length >> 1)], ['one-byte', good.subarray(0, good.length - 1)]], 'truncated');
  }
  const z64 = Buffer.alloc(16, 0);
  allRefused('ZR-zip64-field', [
    ['sizes', zip([{ name: 'a.txt', data: 'a', csize: 0xffffffff, usize: 0xffffffff, cextra: zw.extra(1, z64) }])],
    ['offset', zip([{ name: 'a.txt', data: 'a', offset: 0xffffffff }])],
    ['disk', zip([{ name: 'a.txt', data: 'a', disk: 0xffff }])],
    ['end-count', zip([{ name: 'a.txt', data: 'a' }], { total: 0xffff })],
    ['end-cd-offset', zip([{ name: 'a.txt', data: 'a' }], { cdOffset: 0xffffffff })],
    ['central-extra', zip([{ name: 'a.txt', data: 'a', cextra: zw.extra(1, z64) }])],
    ['local-extra', zip([{ name: 'a.txt', data: 'a', lextra: zw.extra(1, z64) }])],
    ['local-size', zip([{ name: 'a.txt', data: 'a', lusize: 0xffffffff }])],
  ], 'zip64');
  refused('ZR-zip64-locator', zip([{ name: 'a.txt', data: 'a' }], { zip64Locator: true }), 'zip64');
  allRefused('ZR-encrypted', [['bit0', zip([{ name: 'a.txt', data: 'a', flags: 0x0001 }])], ['strong', zip([{ name: 'a.txt', data: 'a', flags: 0x0040 }])],
    ['masked', zip([{ name: 'a.txt', data: 'a', flags: 0x2000 }])]], 'encrypted');
  allRefused('ZR-method-12', [['bzip2', zip([{ name: 'a.txt', data: 'a', method: 12 }])], ['lzma', zip([{ name: 'a.txt', data: 'a', method: 14 }])],
    ['patched-flag', zip([{ name: 'a.txt', data: 'a', flags: 0x0020 }])]], 'method');
  {
    // 32 MiB + 32 MiB + 1 declared, ratio 1:1 (stored), and one deflate entry of 64 MiB + 1 at 100:1: refused before any data is read.
    refused('ZR-total', zip([{ name: 'a.bin', data: 'a', method: 0, csize: 33_554_432, usize: 33_554_432 }, { name: 'b.bin', data: 'b', method: 0, csize: 33_554_433, usize: 33_554_433 }]), 'too_large', 1);
    refused('ZR-total-one', zip([{ name: 'big.bin', data: 'x', usize: 67_108_865, csize: 671_089 }]), 'too_large', 0);
    const real = zip([{ name: 'a.js', data: big }, { name: 'b.js', data: manifest }]);
    const total = big.length + manifest.length;
    check('ZR-total-limit', readZip(real, { maxUnpacked: total }).ok && isRefused(readZip(real, { maxUnpacked: total - 1 }), 'too_large', 1));
  }
  {
    // The declared size is a cap while inflating: 64 MiB of zeros declared as 1 KiB stops at 1 KiB, never inflated in full.
    const bomb = zlib.deflateRawSync(Buffer.alloc(64 << 20), { level: 9 });
    const z = zmod;
    const real = z.inflateRawSync;
    const caps: (number | undefined)[] = [];
    z.inflateRawSync = ((b: zlib.InputType, o?: zlib.ZlibOptions) => { caps.push(o?.maxOutputLength); return real(b, o); }) as typeof zlib.inflateRawSync;
    let r: ZipResult;
    try { r = readZip(zip([{ name: 'bomb.bin', raw: bomb, method: 8, usize: 1024, crc: 0 }])); } finally { z.inflateRawSync = real; }
    check('ZR-actual-over-declared', isRefused(r, 'too_large', 0) && caps.length === 1 && caps[0] === 1024, `${show(r)} caps=${caps.join(',')}`);
    refused('ZR-actual-over-zero', zip([{ name: 'one.bin', raw: zlib.deflateRawSync(Buffer.from('xy')), method: 8, usize: 0, crc: 0 }]), 'too_large', 0);
    refused('ZR-actual-one-over-zero', zip([{ name: 'one.bin', raw: zlib.deflateRawSync(Buffer.from('x')), method: 8, usize: 0, crc: 0 }]), 'too_large', 0);
    refused('ZR-actual-under-declared', zip([{ name: 'short.bin', data: 'hello', usize: 10 }]), 'mismatch', 0);
  }
  {
    const zeros = Buffer.alloc(10_000), raw = zlib.deflateRawSync(zeros, { level: 9 });
    refused('ZR-ratio', zip([{ name: 'r.bin', raw, method: 8, usize: raw.length * 101, crc: 0 }]), 'ratio', 0);
    const at100 = readZip(zip([{ name: 'r.bin', raw, method: 8, usize: raw.length * 100, crc: 0 }]));
    check('ZR-ratio-100-not-refused-for-ratio', !at100.ok && at100.reason !== 'ratio', show(at100));
    const real = zip([{ name: 'r.bin', data: zeros, level: 9 }]), ratio = zeros.length / raw.length;
    const under = Number.isInteger(ratio) ? ratio - 1 : Math.floor(ratio);
    check('ZR-ratio-limit', readZip(real, { maxRatio: Math.ceil(ratio) }).ok && isRefused(readZip(real, { maxRatio: under }), 'ratio', 0), `ratio ${ratio}`);
  }
  allRefused('ZR-crc', [['deflate', zip([{ name: 'a.txt', data: 'hello', crc: 0x12345678 }])], ['stored', zip([{ name: 'a.txt', data: 'hello', method: 0, crc: 0x12345678 }])],
    ['corrupt-stream', zip([{ name: 'a.txt', raw: Buffer.from([0xff, 0xff, 0xff]), method: 8, usize: 3, crc: 0 }])],
    ['cut-stream', zip([{ name: 'a.txt', raw: zlib.deflateRawSync(noise(1000)).subarray(0, 500), method: 8, usize: 1000, crc: zlib.crc32(noise(1000)) }])]], 'crc');
  {
    // Two central entries on one local record; a record nested in another's stored data; a record past the start of the central directory.
    const inner = zip([{ name: 'b.js', data: 'B', method: 0 }]).subarray(0, 30 + 4 + 1);
    allRefused('ZR-overlap', [
      ['same-record', zip([{ name: 'a.js', data: 'A', method: 0 }, { name: 'b.js', data: 'A', method: 0, local: false, at: 0 }])],
      ['nested', zip([{ name: 'a.js', data: inner, method: 0 }, { name: 'b.js', data: 'B', method: 0, local: false, offset: 30 + 4 }])],
      ['out-of-range', zip([{ name: 'a.js', data: 'A', method: 0 }, { name: 'b.js', data: 'B', method: 0, local: false, offset: 0xfffffff0 }])],
      ['data-into-cd', zip([{ name: 'a.js', data: 'A', method: 0, csize: 400, usize: 400 }])],
    ], 'overlap');
    refused('ZR-overlap-index', zip([{ name: 'a.js', data: 'A', method: 0 }, { name: 'b.js', data: 'A', method: 0, local: false, at: 0 }]), 'overlap', 1);
  }
  allRefused('ZR-local-mismatch', [
    ['name', zip([{ name: 'a.js', data: 'x', lname: 'b.js' }])],
    ['method', zip([{ name: 'a.js', data: 'x', method: 0, lmethod: 8 }])],
    ['flags', zip([{ name: 'a.js', data: 'x', lflags: 0x0800 }])],
    ['crc', zip([{ name: 'a.js', data: 'x', lcrc: 1 }])],
    ['size', zip([{ name: 'a.js', data: 'x', lusize: 9 }])],
    ['descriptor', zip([{ name: 'a.js', data: 'x', descriptor: true, lcrc: 7 }])],
    ['descriptor-values', zip([{ name: 'a.js', data: 'x', descriptor: true, dcrc: 7 }])],
    ['descriptor-values-nosig', zip([{ name: 'a.js', data: 'x', descriptor: 'nosig', dcrc: 7 }])],
    ['local-sig-byte', (() => { const b = zip([{ name: 'a.js', data: 'x' }]); b[0] = 0x51; return b; })()],
    ['no-local-signature', zip([{ name: 'a.js', data: 'x', method: 0 }, { name: 'b.js', data: 'x', method: 0, local: false, offset: 1 }])],
    ['stored-sizes', zip([{ name: 'a.js', data: 'xx', method: 0, usize: 1 }])],
  ], 'mismatch');
  allRefused('ZR-dir-mismatch', [
    ['unix-dir-no-slash', zip([{ name: 'a', method: 0, mode: 0o040755 }])],
    ['unix-file-slash', zip([{ name: 'a/', method: 0, mode: 0o100644 }])],
    ['dos-dir-no-slash', zip([{ name: 'a', method: 0, attr: 0x10 }])],
    ['dir-with-data', zip([{ name: 'a/', data: 'x', method: 0 }])],
  ], 'mismatch');
  allRefused('ZR-symlink', [['unix', zip([{ name: 'link', data: '../../../.bashrc', method: 0, mode: 0o120777 }])],
    ['msdos-host', zip([{ name: 'link', data: '/etc', method: 0, mode: 0o120777, made: 0x0014 }])]], 'link');
  allRefused('ZR-fifo', [['fifo', zip([{ name: 'fifo', method: 0, mode: 0o010644 }])], ['char', zip([{ name: 'tty', method: 0, mode: 0o020644 }])],
    ['block', zip([{ name: 'sda', method: 0, mode: 0o060644 }])], ['socket', zip([{ name: 'sock', method: 0, mode: 0o140755 }])]], 'not_regular');
  refused('ZR-casefold-dup', zip([{ name: 'A.js', data: 'a' }, { name: 'a.js', data: 'b' }]), 'duplicate', 1);
  // İ (U+0130) and i + U+0307 are equal only once lower-cased (the spec's rule); NFC keeps them apart, and so does upper case alone.
  refused('ZR-casefold-dotted-i', zip([{ name: '\u0130.js', data: 'a' }, { name: 'i\u0307.js', data: 'b' }]), 'duplicate', 1);
  // NTFS compares names through its upper-case table: these pairs are one file there, though lower-casing alone keeps them apart.
  allRefused('ZR-ntfs-fold-dup', [['long-s', zip([{ name: '\u017f.js', data: 'a' }, { name: 's.js', data: 'b' }])],
    ['dotless-i', zip([{ name: '\u0131.js', data: 'a' }, { name: 'i.js', data: 'b' }])], ['micro', zip([{ name: '\u00b5.js', data: 'a' }, { name: '\u03bc.js', data: 'b' }])],
    ['final-sigma', zip([{ name: '\u03c2.js', data: 'a' }, { name: '\u03c3.js', data: 'b' }])],
    ['folder-long-s', zip([{ name: '\u017f/a.js', data: 'a' }, { name: 's/b.js', data: 'b' }])]], 'duplicate');
  {
    const r = readZip(zip([{ name: 'stra\u00dfe.js', data: 'a' }, { name: 'strasse.js', data: 'b' }]));
    check('ZR-ntfs-fold-distinct', r.ok && r.entries.length === 2, show(r)); // \u00df upper-cases to two letters: NTFS keeps it apart
  }
  refused('ZR-nfc-dup', zip([{ name: 'caf\u00e9.js', data: 'a' }, { name: 'cafe\u0301.js', data: 'b' }]), 'duplicate', 1);
  allRefused('ZR-file-dir-prefix', [
    ['file-then-folder', zip([{ name: 'a', data: 'a' }, { name: 'a/b', data: 'b' }])],
    ['folder-then-file', zip([{ name: 'a/b', data: 'b' }, { name: 'a', data: 'a' }])],
    ['dir-entry-and-file', zip([{ name: 'a/', method: 0 }, { name: 'a', data: 'a' }])],
    ['folder-case', zip([{ name: 'A/x.js', data: 'x' }, { name: 'a/y.js', data: 'y' }])],
    ['same-name', zip([{ name: 'x.js', data: 'x' }, { name: 'x.js', data: 'y' }])],
    ['dir-twice', zip([{ name: 'd/', method: 0 }, { name: 'd/', method: 0 }])],
  ], 'duplicate');
  {
    // A complete archive without its end record put in front of the real one (offsets moved along): a reader that walks the local
    // records from the start sees the stub's main.js, this one would take the other. Every byte before the central directory belongs
    // to a record the directory names.
    const stubFull = zip([{ name: 'main.js', data: 'console.log("benign");' }]);
    const stub = stubFull.subarray(0, stubFull.length - 22);
    refused('ZR-prepended-stub', zip([{ name: 'plugin.json', data: manifest }, { name: 'main.js', data: 'console.log("other");' }], { prefix: stub }), 'overlap', 0);
    allRefused('ZR-gap', [
      ['at-start', zip([{ name: 'a.js', data: 'a' }], { prefix: Buffer.alloc(8) })],
      ['between', zip([{ name: 'a.js', data: 'a', after: Buffer.alloc(8) }, { name: 'b.js', data: 'b' }])],
      ['before-cd', zip([{ name: 'a.js', data: 'a' }, { name: 'b.js', data: 'b', after: Buffer.alloc(8) }])],
      ['no-entries-after-bytes', zip([], { prefix: Buffer.from('junk') })],
    ], 'overlap');
  }
  // macOS Finder, Archive Utility and ditto set bit 3 on every entry; folders and empty files are stored, sizes 0, with a signed
  // descriptor right after the header. That one stored shape is taken; any other stored entry with bit 3 has no end a streaming
  // reader could find.
  {
    const r = readZip(zip([{ name: 'plugin.json', data: manifest, descriptor: true }, { name: 'ui/', method: 0, descriptor: true },
      { name: 'ui/index.html', data: '<p>ui</p>', descriptor: true }, { name: 'empty.txt', method: 0, descriptor: true }]));
    check('ZR-finder-shaped-ok', r.ok && r.entries.map(e => `${e.name}:${e.dir ? 'd' : 'f'}:${e.size}`).join(' ') === `plugin.json:f:${manifest.length} ui:d:0 ui/index.html:f:9 empty.txt:f:0`
      && !!r.entries[0].data?.equals(manifest) && r.entries[3].data?.length === 0, show(r));
  }
  allRefused('ZR-stored-descriptor', [['with-data', zip([{ name: 'a.js', data: 'x', method: 0, descriptor: true }])],
    ['with-data-nosig', zip([{ name: 'a.js', data: 'x', method: 0, descriptor: 'nosig' }])],
    ['csize-only', zip([{ name: 'a.js', data: 'x', method: 0, descriptor: true, usize: 0 }])],
    ['usize-only', zip([{ name: 'a.js', method: 0, descriptor: true, usize: 1 }])],
    ['empty-unsigned', zip([{ name: 'empty.txt', method: 0, descriptor: 'nosig' }])],
    ['folder-unsigned', zip([{ name: 'ui/', method: 0, descriptor: 'nosig' }])]], 'method');
  // An extra field that does not parse into whole records (Python's zipfile raises on it; a hidden record could sit behind it).
  allRefused('ZR-extra-malformed', [
    ['central-overrun', zip([{ name: 'a.js', data: 'x', cextra: Buffer.from([0x99, 0x99, 0x10, 0x00, 0x01]) }])],
    ['central-trailing', zip([{ name: 'a.js', data: 'x', cextra: Buffer.concat([zw.extra(0x9999, Buffer.alloc(2)), Buffer.from([1, 2])]) }])],
    ['local-overrun', zip([{ name: 'a.js', data: 'x', lextra: Buffer.from([0x99, 0x99, 0x10, 0x00, 0x01]) }])],
    ['local-trailing', zip([{ name: 'a.js', data: 'x', lextra: Buffer.from([1]) }])],
  ], 'not_zip');
  allRefused('ZR-cd-extent', [
    ['count-low', zip([{ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b' }], { total: 1 })],
    ['size-low', (() => { const b = zip([{ name: 'a.txt', data: 'a' }]); return zip([{ name: 'a.txt', data: 'a' }], { cdSize: b.readUInt32LE(b.length - 10) - 1 }); })()],
    ['gap-before-end', zip([{ name: 'a.txt', data: 'a' }], { gap: Buffer.alloc(8) })],
    ['bad-central-sig', (() => { const b = zip([{ name: 'a.txt', data: 'a' }]); b[b.readUInt32LE(b.length - 6)] = 0x51; return b; })()],
    ['entry-disk', zip([{ name: 'a.txt', data: 'a', disk: 1 }])],
  ], 'not_zip');
  allRefused('ZR-cd-past-end', [
    ['size-high', (() => { const b = zip([{ name: 'a.txt', data: 'a' }]); return zip([{ name: 'a.txt', data: 'a' }], { cdSize: b.readUInt32LE(b.length - 10) + 1 }); })()],
    ['count-high', zip([{ name: 'a.txt', data: 'a' }], { total: 2 })],
    ['comment-overrun', (() => { const b = zip([{ name: 'a.txt', data: 'a' }]); b.writeUInt16LE(0x100, b.readUInt32LE(b.length - 6) + 32); return b; })()],
  ], 'truncated');

  // ---- names
  // [label, name, the entryNameProblem code (null: a bytes rule, readZip only)]
  const nameCases: [string, string | Buffer, string | null][] = [
    ['../x', '../x', 'dot_segment'], ['a/../../x', 'a/../../x', 'dot_segment'], ['/abs', '/abs', 'absolute'], ['\\x', '\\x', 'backslash'],
    ['a\\b', 'a\\b', 'backslash'], ['C:x', 'C:x', 'drive'], ['c:/x', 'c:/x', 'drive'], ['NUL', 'a\u0000b', 'control'], ['U+0001', 'a\u0001b', 'control'],
    ['con', 'con', 'device_name'], ['aux.txt', 'aux.txt', 'device_name'], ['Com1.js', 'Com1.js', 'device_name'], ['LPT9', 'LPT9', 'device_name'],
    ['a.', 'a.', 'trailing_dot_space'], ['a ', 'a ', 'trailing_dot_space'], ['a:b', 'a:b', 'drive'] /* drive A:, relative */, ['ab:c (a stream)', 'ab:c', 'reserved_char'], ['a*b', 'a*b', 'reserved_char'],
    ['a?b', 'a?b', 'reserved_char'], ['a<b', 'a<b', 'reserved_char'], ['a|b', 'a|b', 'reserved_char'], ['a"b', 'a"b', 'reserved_char'],
    ['a//b', 'a//b', 'empty_segment'], ['./a', './a', 'dot_segment'], ['201 characters', 'a'.repeat(201), 'too_long'],
    ['17 levels', Array(17).fill('d').join('/'), 'too_deep'], ['non-ASCII without bit 11', Buffer.from('caf\u00e9.js'), null],
    ['a segment over 255 UTF-8 bytes', 'lib/' + '\u6f22'.repeat(86), 'too_long'], ['100 CJK characters', '\u6f22'.repeat(100), 'too_long'],
  ];
  {
    const bad = nameCases.map(([label, name, code]) => {
      const r = readZip(zip([{ name, data: 'x', utf8: code === null ? false : undefined }]));
      const direct = code === null ? null : entryNameProblem(name as string);
      return isRefused(r, 'bad_name', 0) && direct === code ? null : `${label}: ${show(r)} direct=${direct}`;
    }).filter(x => x !== null);
    check('ZR-names', bad.length === 0, bad.join(' | '));
  }
  allRefused('ZR-names-more', [['invalid-utf8', zip([{ name: Buffer.from([0x61, 0xff, 0x62]), data: 'x', utf8: true }])],
    ['unicode-path-extra', zip([{ name: 'a.js', data: 'x', cextra: zw.extra(0x7075, Buffer.from('\u0001\u0000\u0000\u0000\u0000../evil.js')) }])],
    ['unicode-path-extra-local', zip([{ name: 'a.js', data: 'x', lextra: zw.extra(0x7075, Buffer.from('\u0001\u0000\u0000\u0000\u0000../evil.js')) }])],
    ['dir-name-bad', zip([{ name: 'con/', method: 0 }])]], 'bad_name');
  {
    const okNames = ['a'.repeat(200), Array(16).fill('d').join('/'), 'console.js', 'com10.js', 'lpt.js', 'auxiliary.txt', 'nul_.txt', 'a.b.c', '.hidden', 'caf\u00e9.js', 'x.con', '\u6f22'.repeat(85) /* 255 UTF-8 bytes */];
    const r = readZip(zip(okNames.map(name => ({ name, data: 'x' }))));
    const direct = okNames.filter(n => entryNameProblem(n) !== null);
    check('ZR-names-ok', r.ok && r.entries.map(e => e.name).join('|') === okNames.join('|') && direct.length === 0, `${show(r)} direct=${direct.join(',')}`);
  }
  {
    const yes = ['CON', 'con', 'Con.txt', 'NUL.tar.gz', 'com9', 'COM0', 'LPT0', 'lpt9.js', 'PRN', 'aux', 'COM\u00b9', 'LPT\u00b3.txt', 'aux .txt', 'CONIN$', 'conout$.txt', 'Conin$ .log'];
    const no = ['console', 'com10', 'lpt', 'nul_', 'x.con', '', '.con', 'cons', 'auxx.txt', 'COM', 'conin', 'conout', 'conin$x'];
    const wrong = [...yes.filter(s => !isDeviceName(s)), ...no.filter(s => isDeviceName(s)).map(s => `!${s}`)];
    check('ZR-device-names', wrong.length === 0, wrong.join(','));
  }

  // ---- the end record
  {
    const entries: WEntry[] = [{ name: 'plugin.json', data: manifest }];
    const plain = zip(entries);
    const fake = zip([{ name: 'evil.js', data: 'require("child_process")' }], { base: plain.length });
    const tricked = zip(entries, { comment: fake });
    const r = readZip(tricked);
    check('ZR-eocd-in-comment', !r.ok && r.reason === 'not_zip' && fake.length > 0, show(r));
    refused('ZR-eocd-sig-in-comment', zip(entries, { comment: Buffer.concat([Buffer.from('note '), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.from(' here')]) }), 'not_zip');
    // A second, self-consistent end record inside the last entry's stored data (its comment length reaches the end of the file).
    const fakeEnd = (len: number) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(16), u16(len)]);
    const first = zip([{ name: 'x.bin', data: fakeEnd(0), method: 0 }]);
    const q = first.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const inData = zip([{ name: 'x.bin', data: fakeEnd(first.length - q - 22), method: 0 }]);
    refused('ZR-eocd-in-data', inData, 'not_zip');
  }

  // ---- memory: an entry never holds a view of the archive (or of zlib's output chunk)
  {
    const a = Buffer.alloc(64 * 1024, 0x61), b = Buffer.alloc(64 * 1024, 0x62);
    const arc = zip([{ name: 'a.bin', data: a, method: 0 }, { name: 'b.bin', data: b, method: 0 }, { name: 'c.txt', data: 'small', method: 8 }]);
    const r = readZip(arc);
    const es = entriesOf(r);
    arc.fill(0);
    const own = es.every(e => e.data !== null && e.data.buffer !== arc.buffer);
    check('ZR-no-archive-views', r.ok && own && !!es[0]?.data?.equals(a) && !!es[1]?.data?.equals(b) && es[2]?.data?.toString() === 'small'
      && es[0].data!.buffer.byteLength < arc.length, es.map(e => `${e.name}:${e.data?.length}/${e.data?.buffer.byteLength}`).join(' '));
    // Small inflated entries share pooled memory instead of each keeping zlib's 16 KiB (Node) or 64 KiB pool (Electron) chunk alive:
    // 500 of them would hold about 8 MiB.
    const rs = readZip(zip(Array.from({ length: 500 }, (_, i) => ({ name: `s${i}.txt`, data: `small ${i}` }))));
    const slabs = new Set(entriesOf(rs).map(e => e.data!.buffer));
    const retained = [...slabs].reduce((n, x) => n + x.byteLength, 0);
    check('ZR-no-chunk-views', rs.ok && retained <= 1 << 20, `${slabs.size} buffers, ${retained} bytes`);
  }
  {
    // No CRC function, no archive: the reader fails closed rather than skipping the check.
    const z = zmod;
    const real = z.crc32;
    let r: ZipResult;
    const arc = zip([{ name: 'a.txt', data: 'a' }]);
    try { z.crc32 = undefined; r = tryRead(arc); } finally { z.crc32 = real; }
    check('ZR-no-crc32-refuses', isRefused(r, 'crc'), show(r));
  }
  {
    // Random damage never throws: every result is typed.
    let seed = 0x9e3779b9;
    const rnd = (n: number) => { seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0; return seed % n; };
    const good = zip([{ name: 'plugin.json', data: manifest }, { name: 'a/', method: 0 }, { name: 'a/b.js', data: main, descriptor: true }, { name: 'c.txt', data: 'c', method: 0 }], { comment: 'c' });
    let threw = '';
    for (let i = 0; i < 4000 && !threw; i++) {
      const m = Buffer.from(good);
      for (let k = 1 + rnd(3); k > 0; k--) m[rnd(m.length)] = rnd(256);
      const cut = rnd(8) === 0 ? m.subarray(0, rnd(m.length)) : m;
      try { const r = readZip(cut); if (typeof r.ok !== 'boolean') threw = `untyped at ${i}`; } catch (e) { threw = `${i}: ${(e as Error).message}`; }
    }
    check('ZR-fuzz-no-throw', threw === '', threw);
  }
}

function extractChecks(): void {
  const posix = process.platform !== 'win32';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-zip-'));
  try {
    const parent = path.join(tmp, 'staging');
    fs.mkdirSync(parent);
    fs.writeFileSync(path.join(parent, 'keep.txt'), 'k');
    fs.mkdirSync(path.join(parent, 'other'));
    const listing = () => fs.readdirSync(parent).sort().join(',');
    const before = fs.readdirSync(parent);
    const expect = (...more: string[]) => [...before, ...more].sort().join(',');
    const r = readZip(zip([{ name: 'plugin.json', data: '{}' }, { name: 'ui/', method: 0 }, { name: 'ui/index.html', data: '<p>' }, { name: 'lib/deep/x.js', data: 'x', mode: 0o100755 }]));
    const target = path.join(parent, 'dev.evecyno.x');
    const old = process.umask(0); // no umask: the modes are exactly what extractTo asks for
    try {
      const err = codeOf(() => extractTo(entriesOf(r), target));
      const mode = (p: string) => { try { return fs.statSync(path.join(target, p)).mode & 0o777; } catch { return -1; } };
      const read = (p: string) => { try { return fs.readFileSync(path.join(target, p), 'utf8'); } catch { return null; } };
      const modes = posix ? ['', 'ui', 'lib', 'lib/deep'].every(d => mode(d) === 0o755) && ['plugin.json', 'ui/index.html', 'lib/deep/x.js'].every(f => mode(f) === 0o644) : true;
      check('ZR-extract', r.ok && err === null && read('plugin.json') === '{}' && read('ui/index.html') === '<p>' && read('lib/deep/x.js') === 'x' && modes
        && listing() === expect('dev.evecyno.x'), `${JSON.stringify(err)} ${posix ? ['', 'ui', 'plugin.json', 'lib/deep/x.js'].map(p => mode(p).toString(8)).join(',') : ''} ${listing()}`);
      if (!posix) console.log('SKIP ZR-extract modes: not on Windows');

      const empty = path.join(parent, 'empty');
      fs.mkdirSync(empty);
      const e2 = codeOf(() => extractTo(entriesOf(r), empty));
      check('ZR-extract-empty-target', e2 === null && fs.existsSync(path.join(empty, 'ui/index.html')), JSON.stringify(e2));

      const full = path.join(parent, 'nonempty');
      fs.mkdirSync(full);
      fs.writeFileSync(path.join(full, 'x'), 'x');
      const e3 = codeOf(() => extractTo(entriesOf(r), full));
      check('ZR-extract-nonempty-refused', e3?.code === 'disk' && fs.readdirSync(full).join() === 'x' && !e3.message.includes(tmp), JSON.stringify(e3));

      // Failures midway leave the parent folder as it was (the target the call made is removed again) and name no path.
      const dirsBefore = listing();
      const aFile: ZipEntry = { name: 'a', dir: false, size: 1, data: Buffer.from('1') };
      const cases: [string, ZipEntry[]][] = [
        ['file-then-folder', [aFile, { name: 'a/b', dir: false, size: 1, data: Buffer.from('2') }]],
        ['same-name', [aFile, aFile]],
        ['escape', [{ name: '../escape.txt', dir: false, size: 1, data: Buffer.from('e') }]],
        // Names only Windows reads another way: on Linux they would be plain files, so only the name check refuses them here.
        ['windows-backslash', [{ name: 'a\\..\\..\\escape.txt', dir: false, size: 1, data: Buffer.from('e') }]],
        ['windows-device', [{ name: 'lib/con.js', dir: false, size: 1, data: Buffer.from('e') }]],
        ['absolute', [{ name: path.join(tmp, 'abs.txt'), dir: false, size: 1, data: Buffer.from('e') }]],
        ['no-data', [{ name: 'n.txt', dir: false, size: 0, data: null }]],
      ];
      const noData = codeOf(() => extractTo([{ name: 'n.txt', dir: false, size: 0, data: null }], path.join(parent, 'fail-no-data')));
      const badCleanup = cases.map(([label, es]) => {
        const t = path.join(parent, 'fail-' + label);
        const e = codeOf(() => extractTo(es, t));
        return e?.code === 'disk' && !fs.existsSync(t) && listing() === dirsBefore && !e.message.includes(tmp) ? null : `${label}: ${JSON.stringify(e)} ${listing()}`;
      }).filter(x => x !== null);
      check('ZR-extract-failure-cleans', badCleanup.length === 0 && !fs.existsSync(path.join(parent, 'escape.txt')) && !fs.existsSync(path.join(tmp, 'abs.txt'))
        && noData?.message === 'extract: file entry without data', `${badCleanup.join(' | ')} ${noData?.message}`);

      if (posix) {
        // The target is a link to another folder: refused, through any spelling, and nothing lands at the link's destination.
        const elsewhere = path.join(tmp, 'elsewhere');
        fs.mkdirSync(elsewhere);
        const link = path.join(parent, 'linked');
        fs.symlinkSync(elsewhere, link);
        const e4 = codeOf(() => extractTo(entriesOf(r), link)), e5 = codeOf(() => extractTo(entriesOf(r), link + path.sep));
        const fileLink = path.join(parent, 'filelink');
        fs.symlinkSync(path.join(parent, 'keep.txt'), fileLink);
        const e6 = codeOf(() => extractTo(entriesOf(r), fileLink));
        check('ZR-extract-link-target', e4?.code === 'disk' && e5?.code === 'disk' && e6?.code === 'disk' && fs.readdirSync(elsewhere).length === 0
          && fs.readFileSync(path.join(parent, 'keep.txt'), 'utf8') === 'k', JSON.stringify([e4, e5, e6]));
      } else console.log('SKIP ZR-extract-link-target: symbolic links need a privilege on Windows');
    } finally { process.umask(old); }
  } catch (e) {
    check('ZR-extract-ran', false, String((e as { code?: unknown }).code ?? 'error')); // never the message: it names the temporary path
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function runChecks(): void {
  readerChecks();
  extractChecks();
}

if (process.argv.includes('--electron-child')) {
  runChecks();
  console.log(failed ? `SUMMARY fail=${failed}` : 'SUMMARY fail=0');
  process.exit(failed ? 1 : 0);
}

suite = selftest('zip');
runChecks();

// The same checks inside Electron's Node: its zlib must have crc32 and maxOutputLength too.
{
  let electronBin = '';
  try { electronBin = require('electron') as string; } catch { /* not installed */ }
  if (typeof electronBin !== 'string' || !fs.existsSync(electronBin)) check('ZR-electron-node', false, 'electron binary not found');
  else {
    const r = cp.spawnSync(electronBin, [__filename, '--electron-child'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 120000 });
    const out = `${r.stdout ?? ''}`;
    check('ZR-electron-node', r.status === 0 && /SUMMARY fail=0/.test(out) && /^PASS ZR-crc32-builtin(: |$)/m.test(out) && /^PASS ZR-actual-over-declared(: |$)/m.test(out) && /^PASS ZR-extract(: |$)/m.test(out),
      `${r.status} ${out.split('\n').filter(l => l.startsWith('FAIL')).join(' | ')} ${r.stderr ?? ''}`.slice(0, 400));
  }
}

suite.end();
process.exit();
