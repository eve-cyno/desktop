// A minimal zip writer for the plugin archive: stored entries only (method 0), files only (folders are implied by the names), no extra
// fields, no comment, no data descriptors, no zip64. Every record carries the same fixed time (1980-01-01 00:00, the earliest DOS time)
// and a regular 0644 file mode, so the same files always give the same bytes. Names must be plain (see nameProblem): the archive is meant
// for the app's reader (host/src/market/zipread.ts), which refuses far more, and for any other unzip tool on Windows or Linux.
import zlib from 'node:zlib';

/** The app reader's cap (ZIP_LIMITS.maxEntries). */
export const MAX_ENTRIES = 2000;
/** The fixed DOS time and date of every record: 00:00:00 on 1980-01-01. */
export const DOS_TIME = 0x0000;
export const DOS_DATE = 0x0021;
const MAX_PATH = 200, MAX_DEPTH = 16;
const MADE_BY_UNIX = 0x031e, NEEDED = 10; // version made by: Unix, 3.0; version needed: 1.0 (stored)
const MODE = 0o100644;
const MAX_U32 = 0xffffffff;

// A plain segment: ASCII letters, digits, '_', '-' and '.', starting with a letter, digit or '_', not ending with '.'.
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9]|lpt[0-9])$/i;

/** Why `name` is not a plain archive file name (a short code), or null. */
export function nameProblem(name) {
  if (typeof name !== 'string' || name === '') return 'empty';
  if (name.length > MAX_PATH) return 'too_long';
  const segments = name.split('/');
  if (segments.length > MAX_DEPTH) return 'too_deep';
  for (const s of segments) {
    if (s === '') return 'empty_segment'; // also a leading '/', a trailing '/' (a folder) and '//'
    if (s === '.' || s === '..') return 'dot_segment';
    if (!SEGMENT.test(s)) return 'not_plain';
    if (s.endsWith('.')) return 'trailing_dot';
    if (DEVICE.test(s.split('.')[0])) return 'device_name';
  }
  return null;
}

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

/**
 * The zip archive of `files` ({ name, data: Buffer }), in the order given. Throws (a message without the name) on an unsafe name, a name
 * given twice or spelt twice (case aside, as Windows sees it), a name that is both a file and a folder, more than MAX_ENTRIES files, or
 * sizes beyond what a zip without zip64 can hold.
 */
export function zipStored(files) {
  if (!Array.isArray(files)) throw new Error('zip: no file list');
  if (files.length > MAX_ENTRIES) throw new Error(`zip: ${files.length} files, at most ${MAX_ENTRIES}`);
  // One node per path, folded to lower case as Windows sees it: a file named twice, a file that is also a folder, or one folder spelt
  // two ways (a/x and A/y) is refused.
  const seen = new Map(); // folded path -> { dir, spelling }
  const parts = [], central = [];
  let pos = 0;
  for (const [i, f] of files.entries()) {
    const problem = nameProblem(f?.name);
    if (problem !== null) throw new Error(`zip: file ${i}: unsafe name (${problem})`);
    if (!Buffer.isBuffer(f.data)) throw new Error(`zip: file ${i}: no data`);
    const segments = f.name.split('/');
    for (let k = 1; k <= segments.length; k++) {
      const spelling = segments.slice(0, k).join('/'), dir = k < segments.length, had = seen.get(spelling.toLowerCase());
      if (had !== undefined && (!had.dir || !dir || had.spelling !== spelling)) throw new Error(`zip: file ${i}: a name given twice, spelt twice, or both a file and a folder`);
      seen.set(spelling.toLowerCase(), { dir, spelling });
    }
    const name = Buffer.from(f.name, 'ascii'), data = f.data, crc = zlib.crc32(data) >>> 0;
    if (data.length >= MAX_U32 || pos >= MAX_U32) throw new Error(`zip: file ${i}: too large for a zip without zip64`);
    const head = [u16(NEEDED), u16(0), u16(0), u16(DOS_TIME), u16(DOS_DATE), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0)];
    const local = Buffer.concat([u32(0x04034b50), ...head, name]);
    central.push(Buffer.concat([u32(0x02014b50), u16(MADE_BY_UNIX), ...head, u16(0), u16(0), u16(0), u32((MODE << 16) >>> 0), u32(pos), name]));
    parts.push(local, data);
    pos += local.length + data.length;
  }
  const cd = Buffer.concat(central);
  if (pos + cd.length >= MAX_U32) throw new Error('zip: too large for a zip without zip64');
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(pos), u16(0)]);
  return Buffer.concat([...parts, cd, end]);
}
