// A small valid PNG for the tests (the marketplace screenshot gallery): a flat colour with a lighter band, optionally padded with an ancillary
// chunk (after IDAT, before IEND, correct CRC) to an exact byte length. Test only.
import * as zlib from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer): number => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

/** `padTo`: the exact file length in bytes (a `teXt` chunk of zero bytes fills the gap); it must be at least the plain file's length plus 12. */
export function testPng(w: number, h: number, rgb: [number, number, number], padTo = 0): Buffer {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1); const band = y > h * 0.4 && y < h * 0.6;
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) raw[o + 1 + x * 3 + k] = Math.min(255, rgb[k]! + (band ? 50 : 0));
  }
  const head = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw))]);
  const end = chunk('IEND', Buffer.alloc(0));
  if (padTo <= 0) return Buffer.concat([head, end]);
  const fill = padTo - head.length - end.length - 12;
  if (fill < 0) throw new Error('testPng: padTo is smaller than the file');
  return Buffer.concat([head, chunk('teXt', Buffer.alloc(fill)), end]);
}
export const testPngUrl = (w: number, h: number, rgb: [number, number, number]): string => 'data:image/png;base64,' + testPng(w, h, rgb).toString('base64');
