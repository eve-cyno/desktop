// Test-only zip writer for the selftests (selftest-zip, the installer tests): no package ships it (host/test is outside both
// packages' `files`; selftest-packaging checks the product). It writes stored (0) and deflate (8) entries the way common tools
// do, and each hostile shape the reader tests need by overriding one field at a time.
import zlib from 'node:zlib';

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const bytes = v => (v === undefined ? Buffer.alloc(0) : Buffer.isBuffer(v) ? v : Buffer.from(v));
const pick = (v, d) => (v === undefined ? d : v);

export const UNIX = 0x031e; // version made by: Unix, 3.0
export const S_IFREG = 0o100000, S_IFDIR = 0o040000, S_IFLNK = 0o120000, S_IFIFO = 0o010000;

/**
 * Build an archive. `entries`: {
 *   name: string | Buffer (a folder ends with '/'), data?: Buffer | string, method?: 0 | 8 | any (other methods store the bytes),
 *   level?: number, utf8?: boolean (bit 11; default: set when the name has a non-ASCII byte), mode?: number (Unix st_mode),
 *   made?: number (version made by), attr?: number (external attributes, replaces mode), flags?: number (both records),
 *   raw?: Buffer (the bytes written as the compressed data), crc?, csize?, usize? (declared, both records),
 *   descriptor?: true | 'nosig' (bit 3: zero sizes in the local header and a data descriptor after the data), dcrc? (its CRC),
 *   lname?, lmethod?, lflags?, lcrc?, lcsize?, lusize? (local header only), lextra?, cextra? (extra fields),
 *   local?: false (no local record of its own), at?: number (the entry index whose local record this central entry names),
 *   offset?: number (the central local-header offset as written), disk?: number (disk number start),
 *   after?: Buffer (bytes written after this entry's local record: a gap) }
 * `opts`: { base?: number (the file offset these bytes will sit at), prefix?: Buffer (bytes before the first record; offsets
 *   follow), comment?: Buffer | string, commentLength?: number, total?: number, here?: number (entries on this disk), cdSize?: number,
 *   cdOffset?: number (end record fields), zip64Locator?: boolean, gap?: Buffer (after the central directory, before the end record) }
 */
export function zip(entries, opts = {}) {
  const base = opts.base ?? 0;
  const parts = opts.prefix ? [opts.prefix] : [];
  let pos = base + (opts.prefix ? opts.prefix.length : 0);
  const offsets = [];
  const plan = entries.map(e => {
    const name = bytes(e.name);
    const dir = name.length > 0 && name[name.length - 1] === 0x2f;
    const data = bytes(e.data);
    const method = pick(e.method, 8);
    const raw = e.raw ?? (method === 8 ? zlib.deflateRawSync(data, { level: pick(e.level, 6) }) : data);
    const utf8 = pick(e.utf8, name.some(b => b >= 0x80));
    const desc = e.descriptor !== undefined && e.descriptor !== false;
    const flags = pick(e.flags, (utf8 ? 0x0800 : 0) | (desc ? 0x0008 : 0));
    const crc = pick(e.crc, zlib.crc32(data));
    const csize = pick(e.csize, raw.length), usize = pick(e.usize, data.length);
    const mode = pick(e.mode, dir ? S_IFDIR | 0o755 : S_IFREG | 0o644);
    const attr = pick(e.attr, ((mode << 16) >>> 0) | (dir ? 0x10 : 0));
    return { e, name, method, raw, flags, crc, csize, usize, attr, desc };
  });
  for (const p of plan) {
    if (p.e.local === false) { offsets.push(-1); continue; }
    offsets.push(pos);
    const lname = p.e.lname === undefined ? p.name : bytes(p.e.lname), lextra = bytes(p.e.lextra);
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(pick(p.e.lflags, p.flags)), u16(pick(p.e.lmethod, p.method)),
      u16(0), u16(0x21), u32(pick(p.e.lcrc, p.desc ? 0 : p.crc)), u32(pick(p.e.lcsize, p.desc ? 0 : p.csize)),
      u32(pick(p.e.lusize, p.desc ? 0 : p.usize)), u16(lname.length), u16(lextra.length), lname, lextra, p.raw]);
    const descriptor = !p.desc ? Buffer.alloc(0)
      : Buffer.concat([p.e.descriptor === 'nosig' ? Buffer.alloc(0) : u32(0x08074b50), u32(pick(p.e.dcrc, p.crc)), u32(p.csize), u32(p.usize)]);
    const after = bytes(p.e.after);
    parts.push(local, descriptor, after);
    pos += local.length + descriptor.length + after.length;
  }
  const cdStart = pos;
  const central = plan.map((p, i) => {
    const cextra = bytes(p.e.cextra);
    const offset = pick(p.e.offset, p.e.at !== undefined ? offsets[p.e.at] : offsets[i]);
    return Buffer.concat([u32(0x02014b50), u16(pick(p.e.made, UNIX)), u16(20), u16(p.flags), u16(p.method), u16(0), u16(0x21),
      u32(p.crc), u32(p.csize), u32(p.usize), u16(p.name.length), u16(cextra.length), u16(0), u16(pick(p.e.disk, 0)), u16(0),
      u32(p.attr), u32(offset), p.name, cextra]);
  });
  const cd = Buffer.concat(central);
  parts.push(cd);
  pos += cd.length;
  if (opts.gap) { parts.push(opts.gap); pos += opts.gap.length; }
  if (opts.zip64Locator) { parts.push(Buffer.concat([u32(0x07064b50), u32(0), u32(cdStart), u32(0), u32(1)])); pos += 20; }
  const comment = bytes(opts.comment);
  const total = pick(opts.total, entries.length);
  parts.push(u32(0x06054b50), u16(0), u16(0), u16(pick(opts.here, total)), u16(total), u32(pick(opts.cdSize, cd.length)),
    u32(pick(opts.cdOffset, cdStart)), u16(pick(opts.commentLength, comment.length)), comment);
  return Buffer.concat(parts);
}

/** An extra field record: header id, then its data. */
export const extra = (id, data = Buffer.alloc(0)) => Buffer.concat([u16(id), u16(data.length), data]);
