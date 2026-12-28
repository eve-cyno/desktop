// Node-only self-test of the marketplace screenshot header sniffer (market/shotimage.ts) and of the screenshot
// fetch and cache (market/shots.ts): node dist/selftest-market-shots.js
// The fixtures under test/fixtures/shots are 320x320 plain fills and gradients drawn with ImageMagick (each under 4 KiB); every broken form
// (truncated, a RIFF size that lies, a zero side, an unknown first chunk, an inserted acTL) is made here from their bytes.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { sniffShot } from './market/shotimage';
import type { ShotSniff } from './market/shotimage';
import { MarketShots, SHOT_TMP_RE, touchCached, type ShotReply } from './market/shots';
import { MARKET_URL_PREFIX, type Catalog, type Listing, type ListingShot, type ListingVersion } from './market/indexformat';
import type { FetchResult, fetchBounded } from './fetchbounded';
import { selftest } from './selfcheck';

const suite = selftest('market-shots');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
// Windows without developer mode refuses fs.symlinkSync with EPERM: such a case reports SKIP (never PASS, never FAIL) and the caller does not run its check.
// Returns true when the link exists. Off win32, or on any other error, nothing changes (the error throws).
const symlinkOrSkip = (name: string, target: string, linkPath: string, symlink: (t: string, p: string) => void = fs.symlinkSync, platform: string = process.platform): boolean => {
  try { symlink(target, linkPath); return true; } catch (e) {
    if (platform === 'win32' && (e as { code?: string })?.code === 'EPERM') { console.log(`SKIP ${name}: symlinks need developer mode on Windows`); return false; }
    throw e;
  }
};
{
  const eperm = () => { throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' }); };
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  let made: boolean, other: string;
  try {
    made = symlinkOrSkip('MS-x', 't', 'l', eperm, 'win32');
    try { symlinkOrSkip('MS-x', 't', 'l', eperm, 'linux'); other = 'no throw'; } catch (e) { other = (e as { code?: string }).code ?? 'throw'; }
  } finally { console.log = log; }
  check('MS-symlink-skip: an EPERM symlink on win32 reports a SKIP line, returns false and prints no PASS; off win32 the error still throws',
    made === false && lines.length === 1 && lines[0] === 'SKIP MS-x: symlinks need developer mode on Windows' && other === 'EPERM', JSON.stringify({ lines, other }));
}
const show = (s: ShotSniff | null): string => (s === null ? 'null' : `${s.type} ${s.width}x${s.height}`);
const same = (s: ShotSniff | null, want: ShotSniff | null): boolean => show(s) === show(want);
// The sniffer never throws: a throw is reported as its own value so the check fails with a readable reason.
const sniff = (b: Buffer): ShotSniff | null | 'threw' => { try { return sniffShot(b); } catch { return 'threw'; } };
const showAny = (s: ShotSniff | null | 'threw'): string => (s === 'threw' ? 'threw' : show(s));

const DIR = path.resolve(__dirname, '../test/fixtures/shots');
const read = (name: string): Buffer => fs.readFileSync(path.join(DIR, name));
const fourcc = (b: Buffer, at: number): string => b.toString('latin1', at, at + 4);

// ---- PNG helpers: chunks are length (BE) + type + data + CRC-32 of type and data --------------------------------------------------------
const pngChunk = (type: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
};
const IHDR_END = 8 + 12 + 13; // signature, IHDR header and CRC, IHDR data
/** A copy of a PNG with new IHDR sides and a correct IHDR CRC, so only the side value is wrong. */
const withPngSides = (b: Buffer, w: number, h: number): Buffer => {
  const c = Buffer.from(b);
  c.writeUInt32BE(w, 16);
  c.writeUInt32BE(h, 20);
  c.writeUInt32BE(zlib.crc32(c.subarray(12, 29)), 29);
  return c;
};
const afterIhdr = (b: Buffer, chunk: Buffer): Buffer => Buffer.concat([b.subarray(0, IHDR_END), chunk, b.subarray(IHDR_END)]);
/** A one-chunk WebP file with consistent RIFF and chunk sizes (no pad byte: the payloads used here are what the test needs). */
const webpOf = (fcc: string, payload: Buffer): Buffer => {
  const head = Buffer.alloc(20);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(12 + payload.length, 4);
  head.write('WEBP', 8, 'latin1');
  head.write(fcc, 12, 'latin1');
  head.writeUInt32LE(payload.length, 16);
  return Buffer.concat([head, payload]);
};
// acTL: number of frames, number of plays (APNG spec).
const ACTL = pngChunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]));

function fixtures(): void {
  const png = read('valid.png');
  check('SH-png', same(sniff(png) as ShotSniff | null, { type: 'png', width: 320, height: 320 }), showAny(sniff(png)));
  const lossy = read('lossy.webp'), lossless = read('lossless.webp'), extended = read('extended.webp');
  check('SH-fixture-forms', fourcc(lossy, 12) === 'VP8 ' && fourcc(lossless, 12) === 'VP8L' && fourcc(extended, 12) === 'VP8X',
    `${fourcc(lossy, 12)}|${fourcc(lossless, 12)}|${fourcc(extended, 12)}`);
  for (const [name, b] of [['lossy', lossy], ['lossless', lossless], ['extended', extended]] as const) {
    check(`SH-webp-${name}`, same(sniff(b) as ShotSniff | null, { type: 'webp', width: 320, height: 320 }), showAny(sniff(b)));
  }
  for (const name of ['valid.png', 'lossy.webp', 'lossless.webp', 'extended.webp', 'animated.png', 'animated.webp', 'png-named.webp']) {
    check(`SH-fixture-small ${name}`, read(name).length < 4096, String(read(name).length));
  }
  // A PNG saved with the .webp extension sniffs as PNG; the caller compares the type with the extension.
  check('SH-png-named-webp', same(sniff(read('png-named.webp')) as ShotSniff | null, { type: 'png', width: 320, height: 320 }));
}

function animated(): void {
  const apng = read('animated.png');
  check('SH-apng-fixture-has-acTL', apng.includes(Buffer.from('acTL', 'latin1')) && fourcc(apng, IHDR_END + 4) !== 'acTL', 'acTL after another chunk');
  check('SH-apng', sniff(apng) === null, showAny(sniff(apng)));
  check('SH-apng-made-here', sniff(afterIhdr(read('valid.png'), ACTL)) === null);
  // An ancillary chunk before IDAT that is not acTL is walked over.
  const text = afterIhdr(read('valid.png'), pngChunk('tEXt', Buffer.from('Comment\0plain fill', 'latin1')));
  check('SH-png-ancillary-walked', same(sniff(text) as ShotSniff | null, { type: 'png', width: 320, height: 320 }), showAny(sniff(text)));
  const awebp = read('animated.webp');
  check('SH-animated-webp-fixture-flag', fourcc(awebp, 12) === 'VP8X' && (awebp[20] & 0x02) !== 0);
  check('SH-animated-webp', sniff(awebp) === null, showAny(sniff(awebp)));
  const flagged = Buffer.from(read('extended.webp'));
  flagged[20] |= 0x02;
  check('SH-animated-webp-made-here', sniff(flagged) === null, showAny(sniff(flagged)));
}

function truncated(): void {
  for (const name of ['valid.png', 'lossy.webp', 'lossless.webp', 'extended.webp', 'animated.png', 'animated.webp']) {
    const b = read(name);
    const bad: string[] = [];
    for (let n = 0; n < Math.min(40, b.length); n++) {
      const r = sniff(b.subarray(0, n));
      if (r !== null) bad.push(`${n}:${showAny(r)}`);
    }
    check(`SH-truncated-first-40 ${name}`, bad.length === 0, bad.slice(0, 3).join(' '));
    // Every other cut: never a throw (a PNG cut after IDAT may still sniff; the SHA-256 is the integrity check).
    const threw: number[] = [];
    for (let n = 40; n < b.length; n++) if (sniff(b.subarray(0, n)) === 'threw') threw.push(n);
    check(`SH-truncated-no-throw ${name}`, threw.length === 0, threw.slice(0, 3).join(' '));
  }
  // A WebP cut anywhere breaks its RIFF size; a PNG cut inside the IHDR..IDAT range ends the walk early.
  for (const name of ['lossy.webp', 'lossless.webp', 'extended.webp']) {
    const b = read(name);
    let all = true;
    for (let n = 0; n < b.length; n++) if (sniff(b.subarray(0, n)) !== null) all = false;
    check(`SH-webp-any-cut ${name}`, all);
  }
  const png = read('valid.png');
  const idat = png.indexOf(Buffer.from('IDAT', 'latin1')) - 4;
  let allPng = true;
  for (let n = 0; n < idat + 8 + png.readUInt32BE(idat) + 4; n++) if (sniff(png.subarray(0, n)) !== null) allPng = false;
  check('SH-png-cut-before-idat-end', allPng);
}

function riffSize(): void {
  for (const name of ['lossy.webp', 'lossless.webp', 'extended.webp']) {
    const b = read(name);
    for (const delta of [-2, -1, 1, 2]) {
      const c = Buffer.from(b);
      c.writeUInt32LE(b.length - 8 + delta, 4);
      check(`SH-riff-size-lies ${name} ${delta}`, sniff(c) === null, showAny(sniff(c)));
    }
    const huge = Buffer.from(b);
    huge.writeUInt32LE(0xffffffff, 4);
    check(`SH-riff-size-huge ${name}`, sniff(huge) === null);
    check(`SH-riff-trailing-byte ${name}`, sniff(Buffer.concat([b, Buffer.from([0])])) === null);
  }
  // The first chunk's own size must fit inside the file.
  const lossy = Buffer.from(read('lossy.webp'));
  lossy.writeUInt32LE(lossy.length, 16);
  check('SH-webp-chunk-size-past-end', sniff(lossy) === null, showAny(sniff(lossy)));
  // A VP8 frame tag with bit 0 set is an inter frame, not a key frame.
  const inter = Buffer.from(read('lossy.webp'));
  inter[20] |= 1;
  check('SH-vp8-not-key-frame', sniff(inter) === null, showAny(sniff(inter)));
}

function zeroSide(): void {
  const png = read('valid.png');
  check('SH-png-sides-patched', same(sniff(withPngSides(png, 640, 400)) as ShotSniff | null, { type: 'png', width: 640, height: 400 }));
  check('SH-png-width-0', sniff(withPngSides(png, 0, 320)) === null);
  check('SH-png-height-0', sniff(withPngSides(png, 320, 0)) === null);
  check('SH-png-width-top-bit', sniff(withPngSides(png, 0x80000000, 320)) === null); // PNG sides are at most 2^31 - 1
  check('SH-png-height-top-bit', sniff(withPngSides(png, 320, 0x80000000)) === null);
  // VP8: the 14-bit sides follow the start code (bytes 26..29 of the file); the top two bits are the scale.
  const lossy = read('lossy.webp');
  const w0 = Buffer.from(lossy); w0.writeUInt16LE(0, 26);
  check('SH-vp8-width-0', sniff(w0) === null, showAny(sniff(w0)));
  const h0 = Buffer.from(lossy); h0.writeUInt16LE(0, 28);
  check('SH-vp8-height-0', sniff(h0) === null, showAny(sniff(h0)));
  const scaled = Buffer.from(lossy); scaled.writeUInt16LE(0xc000 | 320, 26); scaled.writeUInt16LE(0x4000 | 320, 28);
  check('SH-vp8-scale-bits-ignored', same(sniff(scaled) as ShotSniff | null, { type: 'webp', width: 320, height: 320 }), showAny(sniff(scaled)));
  // VP8L and VP8X store each side minus one: the smallest is 1, and the largest is 16384 (VP8L) or 2^24 (VP8X).
  const vp8l = Buffer.from(read('lossless.webp'));
  vp8l.writeUInt32LE((vp8l.readUInt32LE(21) & ~0x0fffffff) >>> 0, 21);
  check('SH-vp8l-sides-plus-one', same(sniff(vp8l) as ShotSniff | null, { type: 'webp', width: 1, height: 1 }), showAny(sniff(vp8l)));
  const vp8x = Buffer.from(read('extended.webp'));
  vp8x.writeUIntLE(0xffffff, 24, 3);
  check('SH-vp8x-sides-plus-one', same(sniff(vp8x) as ShotSniff | null, { type: 'webp', width: 16_777_216, height: 320 }), showAny(sniff(vp8x)));
}

function wrongMagic(): void {
  const png = read('valid.png');
  const sig = Buffer.from(png); sig[1] = 0x51;
  check('SH-png-bad-signature', sniff(sig) === null);
  const firstUnknown = Buffer.from(png); firstUnknown.write('IHDX', 12, 'latin1');
  check('SH-png-first-chunk-not-ihdr', sniff(firstUnknown) === null);
  check('SH-png-first-chunk-other', sniff(Buffer.concat([png.subarray(0, 8), pngChunk('tEXt', Buffer.from('a\0b', 'latin1')), png.subarray(8)])) === null);
  const ihdrLen = Buffer.from(png); ihdrLen.writeUInt32BE(14, 8);
  check('SH-png-ihdr-length-14', sniff(ihdrLen) === null);
  const noIdat = Buffer.concat([png.subarray(0, IHDR_END), pngChunk('IEND', Buffer.alloc(0))]);
  check('SH-png-no-idat', sniff(noIdat) === null);
  const hugeChunk = afterIhdr(png, Buffer.from([0xff, 0xff, 0xff, 0xff, 0x74, 0x45, 0x58, 0x74]));
  check('SH-png-chunk-length-huge', sniff(hugeChunk) === null, showAny(sniff(hugeChunk)));
  const webp = read('lossy.webp');
  const riff = Buffer.from(webp); riff.write('RIFX', 0, 'latin1');
  check('SH-webp-bad-riff', sniff(riff) === null);
  const form = Buffer.from(webp); form.write('WEBQ', 8, 'latin1');
  check('SH-webp-bad-form', sniff(form) === null);
  for (const fcc of ['VP8Y', 'ALPH', 'ANIM', 'vp8 ']) {
    const c = Buffer.from(read('extended.webp')); c.write(fcc, 12, 'latin1');
    check(`SH-webp-first-chunk ${fcc.trim()}`, sniff(c) === null);
  }
  for (const at of [23, 24, 25]) {
    const start = Buffer.from(webp); start[at] ^= 0x40;
    check(`SH-vp8-bad-start-code byte ${at}`, sniff(start) === null);
  }
  const lsig = Buffer.from(read('lossless.webp')); lsig[20] = 0x2e;
  check('SH-vp8l-bad-signature', sniff(lsig) === null);
  const lver = Buffer.from(read('lossless.webp')); lver[24] |= 0x20; // the lowest version bit
  check('SH-vp8l-version-not-0', sniff(lver) === null, showAny(sniff(lver)));
  // A first chunk too short for its header, in a file whose RIFF and chunk sizes are both consistent: null, never a read past the end.
  for (const name of ['lossy.webp', 'lossless.webp', 'extended.webp']) { // the control: the same builder with the whole first chunk sniffs
    const b = read(name), whole = webpOf(fourcc(b, 12), b.subarray(20, 20 + b.readUInt32LE(16)));
    check(`SH-webp-builder-control ${name}`, same(sniff(whole) as ShotSniff | null, { type: 'webp', width: 320, height: 320 }), showAny(sniff(whole)));
  }
  for (const [name, fcc, keep] of [['lossy.webp', 'VP8 ', 9], ['lossless.webp', 'VP8L', 4], ['extended.webp', 'VP8X', 9]] as const) {
    const short = webpOf(fcc, read(name).subarray(20, 20 + keep));
    check(`SH-webp-short-chunk ${fcc.trim()}`, sniff(short) === null, showAny(sniff(short)));
  }
  const longX = webpOf('VP8X', Buffer.concat([read('extended.webp').subarray(20, 30), Buffer.alloc(2)]));
  check('SH-vp8x-size-not-10', sniff(longX) === null, showAny(sniff(longX)));
  check('SH-empty', sniff(Buffer.alloc(0)) === null);
  check('SH-zeros', sniff(Buffer.alloc(64)) === null);
}

// ---- MarketShots (market/shots.ts): fetch and cache with the hash, type and side checks --------------------------
// A fake fetch (the bounded helper's contract: the cap is enforced as fetchBounded enforces it) and a temp folder; no network.
type Call = { url: string; o: { maxBytes: number; timeoutMs: number; userAgent: string; query?: string; allowLoopbackHttp?: boolean } };
type Served = Buffer | FetchResult | 'throw' | Promise<Buffer>;
const hex = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
const SIDE = 320;
const shotOf = (bytes: Buffer, ext: 'png' | 'webp', o: { sha?: string; url?: string; size?: number; width?: number; height?: number } = {}): ListingShot => {
  const sha = o.sha ?? hex(bytes);
  return { url: o.url ?? `${MARKET_URL_PREFIX}shots/${sha}.${ext}`, sha256: sha, size: o.size ?? bytes.length, width: o.width ?? SIDE, height: o.height ?? SIDE, caption: 'The main window' };
};
const versionOf = (version: string, shots?: ListingShot[]): ListingVersion => ({
  version, released: '2026-12-01', changes: 'Changes.', archive: { url: `${MARKET_URL_PREFIX}archives/${'0'.repeat(64)}.zip`, sha256: '0'.repeat(64), size: 1000 },
  ...(shots ? { screenshots: shots } : {}),
});
const listingOf = (id: string, versions: ListingVersion[], source: string | null = null): Listing => ({
  id, type: 'plugin', name: 'A plugin', author: 'Someone', firstParty: false, summary: 'Summary.', description: 'Description.', categories: ['tools'], source, versions,
});
const catalogOf = (plugins: Listing[]): Catalog => ({ schema: 1, generated: '2026-12-01T00:00:00Z', plugins, revoked: [], dropped: 0, shotsDropped: 0 });

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-selftest-shots-'));
let rigs = 0;
const allLogs: string[] = [];
const allPaths: string[] = [];
const T0 = 1_800_000_000_000;

function rig(o: { catalog: Catalog | null; serve?: Map<string, Served>; checkOn?: boolean; dir?: string; prefix?: string; allowLoopbackHttp?: boolean }) {
  const dir = o.dir ?? path.join(ROOT, `r${++rigs}`);
  allPaths.push(dir);
  const calls: Call[] = [], logs: string[] = [];
  const st = { now: T0, check: o.checkOn ?? true, catalog: o.catalog };
  const serve = o.serve ?? new Map<string, Served>();
  const fetch = (async (url: string, opts: Call['o']): Promise<FetchResult> => {
    calls.push({ url, o: opts });
    const s = serve.get(url);
    if (s === undefined) return { ok: false, error: 'http_status', status: 404 };
    if (s === 'throw') throw new Error('boom');
    const v = s instanceof Promise ? await s : s;
    if (!Buffer.isBuffer(v)) return v;
    if (v.length > opts.maxBytes) return { ok: false, error: 'too_large' };
    return { ok: true, status: 200, body: Buffer.from(v), etag: null };
  }) as unknown as typeof fetchBounded;
  const s = new MarketShots({ fetch, dir, now: () => st.now, userAgent: 'EVE-Cyno/0.0.0-test', allowLoopbackHttp: o.allowLoopbackHttp ?? false, checkOn: () => st.check, catalog: () => st.catalog,
    ...(o.prefix !== undefined ? { prefix: o.prefix } : {}),
    log: (line: string) => { logs.push(line); allLogs.push(line); } });
  const file = (sh: ListingShot): string => path.join(dir, `${sh.sha256}.${sh.url.endsWith('.png') ? 'png' : 'webp'}`);
  return { s, calls, logs, dir, st, serve, file };
}
const okUrl = (r: ShotReply, mime: string, bytes: Buffer): boolean => r.state === 'ok' && r.url === `data:${mime};base64,${bytes.toString('base64')}`;
const showR = (r: ShotReply): string => (r.state === 'ok' ? `ok ${r.url.slice(0, 22)}` : r.state);
const exists = (f: string): boolean => fs.existsSync(f);
const mtimeOf = (f: string): number => { try { return fs.statSync(f).mtimeMs; } catch { return -1; } };
const readOr = (f: string): Buffer => { try { return fs.readFileSync(f); } catch { return Buffer.alloc(0); } };
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'resolved'; } catch (e) { return String((e as { code?: string }).code); } };

/** A valid PNG of exactly `total` bytes: an ancillary private chunk (`zzZz`) between IHDR and IDAT fills it out. */
const pngOfSize = (total: number): Buffer => {
  const png = read('valid.png');
  const data = Buffer.alloc(total - png.length - 12, 0x41);
  const b = afterIhdr(png, pngChunk('zzZz', data));
  if (b.length !== total) throw new Error('pngOfSize');
  return b;
};

async function shotsCache(): Promise<void> {
  const png = read('valid.png'), webp = read('lossy.webp'), pngAsWebp = read('png-named.webp');

  // Fetched, verified, written, then served from the cache with no second fetch; the MIME type comes from the bytes.
  {
    const sh = shotOf(png, 'png'), sw = shotOf(webp, 'webp');
    const r = rig({ catalog: catalogOf([listingOf('p.one', [versionOf('1.0.0', [sh, sw])])]), serve: new Map<string, Served>([[sh.url, png], [sw.url, webp]]) });
    const a = await r.s.get('p.one', 0, false);
    check('MS-fetch-ok png', okUrl(a, 'image/png', png), showR(a));
    check('MS-fetch-written', readOr(r.file(sh)).equals(png));
    const c = r.calls[0];
    check('MS-fetch-opts', r.calls.length === 1 && c.url === sh.url && c.o.maxBytes === png.length && c.o.timeoutMs === 15_000 && c.o.userAgent === 'EVE-Cyno/0.0.0-test'
      && c.o.query === undefined && !c.o.allowLoopbackHttp, JSON.stringify(c?.o));
    r.st.now = T0 + 5000;
    const b = await r.s.get('p.one', 0, false);
    check('MS-cache-hit', okUrl(b, 'image/png', png) && r.calls.length === 1, showR(b));
    check('MS-cache-hit-touches-mtime', Math.abs(mtimeOf(r.file(sh)) - (T0 + 5000)) < 2000, String(mtimeOf(r.file(sh))));
    const w = await r.s.get('p.one', 1, false);
    check('MS-fetch-ok webp', okUrl(w, 'image/webp', webp), showR(w));
    check('MS-log-ok', r.logs.filter(l => l === 'MARKET shot-ok').length === 2, r.logs.join('|'));
  }

  // An official listing that carries a source link (Listing.source, the link market.openSource opens) gets its shots like any other:
  // the link does not mark a private source (the real dev.evecyno.industry entry carries one).
  {
    const sh = shotOf(png, 'png');
    const link = 'https://github.com/eve-cyno/eve-cyno-data';
    const r = rig({ catalog: catalogOf([listingOf('p.link', [versionOf('1.0.0', [sh])], link)]), serve: new Map<string, Served>([[sh.url, png]]) });
    const a = await r.s.get('p.link', 0, false);
    check('MS-official-with-source-link ok', okUrl(a, 'image/png', png), showR(a));
    check('MS-official-with-source-link allow', r.s.allow('p.link') === true);
  }

  // Only the newest version (by semver, not by position) is read.
  {
    const old = shotOf(webp, 'webp'), newest = shotOf(png, 'png'), mid = shotOf(pngOfSize(4000), 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.ver', [versionOf('1.0.0', [old]), versionOf('1.2.0', [newest]), versionOf('1.1.0', [mid])])]), serve: new Map<string, Served>([[newest.url, png]]) });
    const a = await r.s.get('p.ver', 0, false);
    check('MS-newest-version', okUrl(a, 'image/png', png) && r.calls.length === 1 && r.calls[0].url === newest.url, showR(a));
  }

  // Wrong sha from the network: failed, nothing written.
  {
    const other = Buffer.from(png); other[100] ^= 1;
    const sh = shotOf(png, 'png', { sha: hex(other) });
    const r = rig({ catalog: catalogOf([listingOf('p.hash', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    const a = await r.s.get('p.hash', 0, false);
    check('MS-net-wrong-sha failed', a.state === 'failed' && r.calls.length === 1, showR(a));
    check('MS-net-wrong-sha nothing written', !exists(r.file(sh)) && (!fs.existsSync(r.dir) || fs.readdirSync(r.dir).length === 0));
    check('MS-net-wrong-sha log', r.logs.includes('MARKET shot-failed hash'), r.logs.join('|'));
  }

  // A cached file with one byte flipped: deleted and fetched again.
  {
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.flip', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    const bad = Buffer.from(png); bad[200] ^= 0x01;
    fs.mkdirSync(r.dir, { recursive: true }); fs.writeFileSync(r.file(sh), bad);
    const a = await r.s.get('p.flip', 0, false);
    check('MS-cache-flipped refetched', okUrl(a, 'image/png', png) && r.calls.length === 1, showR(a));
    check('MS-cache-flipped replaced', readOr(r.file(sh)).equals(png));
    // Checks off and not allowed: the bad file is still deleted, and nothing is fetched.
    const r2 = rig({ catalog: catalogOf([listingOf('p.flip', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]), checkOn: false });
    fs.mkdirSync(r2.dir, { recursive: true }); fs.writeFileSync(r2.file(sh), bad);
    const b = await r2.s.get('p.flip', 0, false);
    check('MS-cache-flipped off deleted', b.state === 'off' && !exists(r2.file(sh)) && r2.calls.length === 0, showR(b));
    // A symlink in the cache is never followed: deleted, then fetched again.
    const r4 = rig({ catalog: catalogOf([listingOf('p.flip', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    fs.mkdirSync(r4.dir, { recursive: true });
    const real = path.join(ROOT, `link-target-${rigs}`); fs.writeFileSync(real, png);
    if (symlinkOrSkip('MS-cache-symlink', real, r4.file(sh))) {
      const d4 = await r4.s.get('p.flip', 0, false);
      check('MS-cache-symlink refetched', okUrl(d4, 'image/png', png) && r4.calls.length === 1 && !fs.lstatSync(r4.file(sh)).isSymbolicLink(), showR(d4));
    }
    // A cached file larger than declared is deleted unread.
    const r3 = rig({ catalog: catalogOf([listingOf('p.flip', [versionOf('1.0.0', [sh])])]), checkOn: false });
    fs.mkdirSync(r3.dir, { recursive: true }); fs.writeFileSync(r3.file(sh), Buffer.concat([png, Buffer.alloc(1)]));
    const c = await r3.s.get('p.flip', 0, false);
    check('MS-cache-oversize deleted', c.state === 'off' && !exists(r3.file(sh)), showR(c));
  }

  // The file is swapped after the cache's lstat (the race the descriptor read closes); the swap is made from inside lstatSync. POSIX only:
  // without O_NOFOLLOW (Windows) the cache keeps the lstat check alone.
  if (fs.constants.O_NOFOLLOW !== undefined) {
    const raw = require('node:fs') as { lstatSync: typeof fs.lstatSync }; // the module itself (the import is a read-only view of it)
    const orig = raw.lstatSync;
    const swapAfterLstat = async (id: string, swap: (f: string) => void) => {
      const sh = shotOf(png, 'png');
      const r = rig({ catalog: catalogOf([listingOf(id, [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
      fs.mkdirSync(r.dir, { recursive: true });
      const f = r.file(sh);
      fs.writeFileSync(f, png);
      let swapped = false;
      raw.lstatSync = ((p: fs.PathLike, o?: fs.StatOptions) => {
        const st = orig(p, o);
        if (!swapped && p === f) { swapped = true; fs.rmSync(f); swap(f); }
        return st;
      }) as typeof fs.lstatSync;
      try { return { a: await r.s.get(id, 0, false), r, f, swapped }; } finally { raw.lstatSync = orig; }
    };
    // A symlink to a correct file: never read through, deleted and fetched again (the open refuses the link).
    const real = path.join(ROOT, 'race-target'); fs.writeFileSync(real, png);
    const probe = path.join(ROOT, 'race-probe'), canLink = symlinkOrSkip('MS-cache-swapped-link', real, probe);
    if (canLink) {
      fs.rmSync(probe);
      const l = await swapAfterLstat('p.race', f => { fs.symlinkSync(real, f); });
      check('MS-cache-swapped-link refetched', l.swapped && okUrl(l.a, 'image/png', png) && l.r.calls.length === 1 && !fs.lstatSync(l.f).isSymbolicLink()
        && readOr(l.f).equals(png), `${showR(l.a)} calls=${l.r.calls.length}`);
      check('MS-cache-swapped-link target untouched', readOr(real).equals(png));
      check('MS-cache-swapped-link refused as a cache failure', l.r.logs[0] === 'MARKET shot-failed cache', l.r.logs.join('|'));
    }
    // A larger regular file whose first bytes are the shot: the descriptor's size is checked, so it is deleted and fetched again.
    const g = await swapAfterLstat('p.race2', f => { fs.writeFileSync(f, Buffer.concat([png, Buffer.alloc(7)])); });
    check('MS-cache-swapped-larger refetched', g.swapped && okUrl(g.a, 'image/png', png) && g.r.calls.length === 1 && readOr(g.f).equals(png),
      `${showR(g.a)} calls=${g.r.calls.length}`);
  }

  // The cache file is swapped for a link to an outside file after its bytes were read (the swap is made from inside the last readSync): the
  // hit's mtime touch goes through the descriptor, so the outside file's mtime stays as it was. The read bytes are still served. POSIX only:
  // on Windows the touch is by path after the checks (the descriptor cannot set times there), which follows the link like the open does.
  if (fs.constants.O_NOFOLLOW !== undefined && symlinkOrSkip('MS-cache-touch-by-fd', 't', path.join(ROOT, 'touch-probe'))) {
    fs.rmSync(path.join(ROOT, 'touch-probe'), { force: true });
    const raw = require('node:fs') as { readSync: typeof fs.readSync };
    const orig = raw.readSync;
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.touch', [versionOf('1.0.0', [sh])])]), checkOn: false });
    fs.mkdirSync(r.dir, { recursive: true });
    const f = r.file(sh);
    fs.writeFileSync(f, png);
    const outside = path.join(ROOT, 'touch-outside'), old = (T0 - 86_400_000) / 1000;
    fs.writeFileSync(outside, 'outside'); fs.utimesSync(outside, old, old);
    let swapped = false;
    raw.readSync = ((...a: Parameters<typeof fs.readSync>) => {
      const k = (orig as (...x: unknown[]) => number)(...a);
      if (!swapped && k > 0) { swapped = true; fs.rmSync(f); fs.symlinkSync(outside, f); }
      return k;
    }) as typeof fs.readSync;
    r.st.now = T0 + 5000;
    let a: ShotReply;
    try { a = await r.s.get('p.touch', 0, false); } finally { raw.readSync = orig; }
    check('MS-cache-touch-by-fd served', swapped && okUrl(a, 'image/png', png), showR(a));
    check('MS-cache-touch-by-fd outside mtime kept', Math.abs(mtimeOf(outside) - old * 1000) < 2000, `${mtimeOf(outside)} want ${old * 1000}`);
  }

  // The touch where the descriptor cannot set times (libuv's Windows O_RDONLY handle lacks FILE_WRITE_ATTRIBUTES, so futimes fails with
  // EPERM). futimesSync is patched to throw EPERM; utimesSync is spied on. Windows mode (no O_NOFOLLOW) falls back to a touch by path;
  // POSIX mode never touches by path (a link swapped in after the read must not get its target touched) and the bytes are still served.
  {
    const raw = require('node:fs') as { futimesSync: typeof fs.futimesSync; utimesSync: typeof fs.utimesSync };
    const origF = raw.futimesSync, origU = raw.utimesSync;
    const old = (T0 - 86_400_000) / 1000, t = (T0 + 5000) / 1000;
    const byPath: string[] = [];
    let futimesFails = true;
    raw.futimesSync = ((fd: number, a: fs.TimeLike, m: fs.TimeLike) => {
      if (futimesFails) throw Object.assign(new Error('EPERM: operation not permitted, futime'), { code: 'EPERM' });
      origF(fd, a, m);
    }) as typeof fs.futimesSync;
    raw.utimesSync = ((p: fs.PathLike, a: fs.TimeLike, m: fs.TimeLike) => { byPath.push(String(p)); origU(p, a, m); }) as typeof fs.utimesSync;
    const touched = (f: string, noFollow: boolean): void => {
      // The helper opens 'r+' because on Windows a read-only handle cannot set times (futimes fails with EPERM there), so 'MS-cache-touch-windows fd first' needs a handle that can.
      const fd = fs.openSync(f, 'r+');
      try { touchCached(fd, f, t, noFollow); } finally { fs.closeSync(fd); }
    };
    try {
      fs.mkdirSync(ROOT, { recursive: true });
      const fw = path.join(ROOT, 'touch-windows');
      fs.writeFileSync(fw, 'x'); origU(fw, old, old); byPath.length = 0;
      touched(fw, false);
      check('MS-cache-touch-windows by path', Math.abs(mtimeOf(fw) - t * 1000) < 2000 && byPath.length === 1 && byPath[0] === fw,
        `${mtimeOf(fw)} want ${t * 1000} byPath=${byPath.length}`);
      // When the descriptor can set times, Windows mode uses it and makes no by-path call.
      futimesFails = false; origU(fw, old, old); byPath.length = 0;
      touched(fw, false);
      check('MS-cache-touch-windows fd first', Math.abs(mtimeOf(fw) - t * 1000) < 2000 && byPath.length === 0, `${mtimeOf(fw)} byPath=${byPath.length}`);
      futimesFails = true;
      const fp = path.join(ROOT, 'touch-posix');
      fs.writeFileSync(fp, 'x'); origU(fp, old, old); byPath.length = 0;
      touched(fp, true);
      check('MS-cache-touch-posix never by path', Math.abs(mtimeOf(fp) - old * 1000) < 2000 && byPath.length === 0, `${mtimeOf(fp)} byPath=${byPath.length}`);
      // Through get() on this platform (POSIX only: on Windows the default is the by-path mode checked above).
      if (fs.constants.O_NOFOLLOW !== undefined) {
        const sh = shotOf(png, 'png');
        const r = rig({ catalog: catalogOf([listingOf('p.touchfail', [versionOf('1.0.0', [sh])])]), checkOn: false });
        fs.mkdirSync(r.dir, { recursive: true });
        const f = r.file(sh);
        fs.writeFileSync(f, png); origU(f, old, old); byPath.length = 0;
        r.st.now = T0 + 5000;
        const a = await r.s.get('p.touchfail', 0, false);
        check('MS-cache-touch-posix failed touch still served', okUrl(a, 'image/png', png) && r.calls.length === 0, showR(a));
        check('MS-cache-touch-posix failed touch not by path', Math.abs(mtimeOf(f) - old * 1000) < 2000 && byPath.length === 0,
          `${mtimeOf(f)} byPath=${byPath.length}`);
      }
    } finally { raw.futimesSync = origF; raw.utimesSync = origU; }
  }

  // A temp name writeFileAtomic really makes for a shot matches SHOT_TMP_RE (the trim's stale-temp pattern); the shot's own name does not.
  {
    const raw = require('node:fs') as { renameSync: typeof fs.renameSync };
    const orig = raw.renameSync;
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.tmpname', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    const temps: string[] = [];
    raw.renameSync = ((from: fs.PathLike, to: fs.PathLike) => { temps.push(path.basename(String(from))); orig(from, to); }) as typeof fs.renameSync;
    try { await r.s.get('p.tmpname', 0, false); } finally { raw.renameSync = orig; }
    check('MS-tmp-name real temp matches', temps.length === 1 && SHOT_TMP_RE.test(temps[0]) && !SHOT_TMP_RE.test(path.basename(r.file(sh))), temps.join('|'));
  }

  // The same for the height alone.
  {
    const sh = shotOf(png, 'png', { height: sniffShot(png)!.height + 1 });
    const r = rig({ catalog: catalogOf([listingOf('p.tall', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    const a = await r.s.get('p.tall', 0, false);
    check('MS-net-height-differs', a.state === 'failed' && r.logs.includes('MARKET shot-failed sides'), showR(a));
  }
  // The right sha but a header whose width differs from the declared width: failed (from the network and from the cache).
  {
    const sh = shotOf(png, 'png', { width: 640 });
    const r = rig({ catalog: catalogOf([listingOf('p.side', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    const a = await r.s.get('p.side', 0, false);
    check('MS-net-width-differs failed', a.state === 'failed' && !exists(r.file(sh)), showR(a));
    check('MS-net-width-differs log', r.logs.includes('MARKET shot-failed sides'), r.logs.join('|'));
    const r2 = rig({ catalog: catalogOf([listingOf('p.side', [versionOf('1.0.0', [sh])])]), checkOn: false });
    fs.mkdirSync(r2.dir, { recursive: true }); fs.writeFileSync(r2.file(sh), png);
    const b = await r2.s.get('p.side', 0, true);
    check('MS-cache-width-differs failed', b.state === 'failed' && !exists(r2.file(sh)), showR(b));
  }

  // PNG bytes under a `.webp` catalog item, from the network and from the cache: failed.
  {
    const sh = shotOf(pngAsWebp, 'webp');
    const r = rig({ catalog: catalogOf([listingOf('p.type', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, pngAsWebp]]) });
    const a = await r.s.get('p.type', 0, false);
    check('MS-net-png-as-webp failed', a.state === 'failed' && !exists(r.file(sh)) && r.calls.length === 1, showR(a));
    check('MS-net-png-as-webp log', r.logs.includes('MARKET shot-failed type'), r.logs.join('|'));
    const r2 = rig({ catalog: catalogOf([listingOf('p.type', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, pngAsWebp]]) });
    fs.mkdirSync(r2.dir, { recursive: true }); fs.writeFileSync(r2.file(sh), pngAsWebp);
    const b = await r2.s.get('p.type', 0, false);
    check('MS-cache-png-as-webp failed', b.state === 'failed' && !exists(r2.file(sh)) && r2.calls.length === 1, showR(b));
    check('MS-cache-png-as-webp logged', r2.logs.includes('MARKET shot-failed cache'), r2.logs.join('|'));
  }

  // An oversize reply: refused by the byte cap (the declared size), nothing written; a short reply is refused too.
  {
    const big = Buffer.concat([png, Buffer.alloc(10)]);
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.big', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, big]]) });
    const a = await r.s.get('p.big', 0, false);
    check('MS-oversize failed', a.state === 'failed' && r.calls[0]?.o.maxBytes === png.length && !exists(r.file(sh)), showR(a));
    check('MS-oversize log', r.logs.includes('MARKET shot-failed too_large'), r.logs.join('|'));
    const short = shotOf(png, 'png', { size: png.length + 5 });
    const r2 = rig({ catalog: catalogOf([listingOf('p.short', [versionOf('1.0.0', [short])])]), serve: new Map<string, Served>([[short.url, png]]) });
    const b = await r2.s.get('p.short', 0, false);
    check('MS-short-reply failed', b.state === 'failed' && !exists(r2.file(short)), showR(b));
  }

  // Checks off and not allowed: `off`, zero fetch calls. A cached shot is still served.
  {
    const sh = shotOf(png, 'png'), sw = shotOf(webp, 'webp');
    const r = rig({ catalog: catalogOf([listingOf('p.off', [versionOf('1.0.0', [sh, sw])])]), serve: new Map<string, Served>([[sh.url, png], [sw.url, webp]]), checkOn: false });
    const a = await r.s.get('p.off', 0, false);
    check('MS-off', a.state === 'off' && r.calls.length === 0, showR(a));
    fs.mkdirSync(r.dir, { recursive: true }); fs.writeFileSync(r.file(sw), webp);
    const c = await r.s.get('p.off', 1, false);
    check('MS-off-cached-served', okUrl(c, 'image/webp', webp) && r.calls.length === 0, showR(c));
    // Allowed by the call's own flag with checks off: fetches.
    const b = await r.s.get('p.off', 0, true);
    check('MS-allowed-param fetches', okUrl(b, 'image/png', png) && r.calls.length === 1, showR(b));
  }

  // allow(id) with checks off fetches; a change of the switch value clears the allow set (by the explicit call and by the read on get).
  for (const how of ['checkChanged', 'polled'] as const) {
    const sh = shotOf(png, 'png'), sw = shotOf(webp, 'webp');
    const r = rig({ catalog: catalogOf([listingOf('p.allow', [versionOf('1.0.0', [sh, sw])]), listingOf('p.other', [versionOf('1.0.0', [shotOf(pngOfSize(5000), 'png')])])]),
      serve: new Map<string, Served>([[sh.url, png], [sw.url, webp]]), checkOn: false });
    check(`MS-allow-known ${how}`, r.s.allow('p.allow') === true && r.s.allow('p.nope') === false);
    const a = await r.s.get('p.allow', 0, false);
    check(`MS-allow fetches ${how}`, okUrl(a, 'image/png', png) && r.calls.length === 1, showR(a));
    r.st.check = true;
    if (how === 'checkChanged') r.s.checkChanged(); else await r.s.get('p.allow', 0, false);
    r.st.check = false;
    if (how === 'checkChanged') r.s.checkChanged();
    const b = await r.s.get('p.allow', 1, false);
    check(`MS-switch-clears-allow ${how}`, b.state === 'off' && r.calls.length === 1, showR(b));
  }
  {
    const sh = shotOf(png, 'png');
    // A private source's listing lives in its own catalog and never reaches this one: an id the official catalog does not hold.
    const r = rig({ catalog: catalogOf([listingOf('p.held', [versionOf('1.0.0', [sh])])]), checkOn: false });
    check('MS-allow-not-in-official-catalog refused', r.s.allow('p.priv') === false);
  }

  // The trim at 32 MiB: the oldest mtime goes first, the newest is kept, other files are never touched.
  {
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.trim', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    fs.mkdirSync(r.dir, { recursive: true });
    const MiB = Buffer.alloc(1_048_576, 7);
    const names: string[] = [];
    for (let i = 0; i < 32; i++) {
      const n = `${hex(Buffer.from(`filler ${i}`))}.${i % 2 ? 'png' : 'webp'}`;
      names.push(n);
      const f = path.join(r.dir, n);
      fs.writeFileSync(f, MiB);
      const t = (T0 - 1_000_000 + (i === 0 ? 5 : i === 1 ? 0 : i * 1000)) / 1000; // names[1] is the oldest, names[0] the second oldest
      fs.utimesSync(f, t, t);
    }
    fs.writeFileSync(path.join(r.dir, 'notes.txt'), MiB);
    const a = await r.s.get('p.trim', 0, false);
    check('MS-trim fetched', okUrl(a, 'image/png', png), showR(a));
    check('MS-trim oldest removed', !exists(path.join(r.dir, names[1])));
    check('MS-trim second oldest kept', exists(path.join(r.dir, names[0])));
    check('MS-trim newest kept', exists(r.file(sh)) && exists(path.join(r.dir, names[31])));
    check('MS-trim other files kept', exists(path.join(r.dir, 'notes.txt')));
    const total = fs.readdirSync(r.dir).filter(n => /^[0-9a-f]{64}\.(png|webp)$/.test(n)).reduce((s, n) => s + fs.statSync(path.join(r.dir, n)).size, 0);
    check('MS-trim under cap', total <= 33_554_432, String(total));
    for (const n of names) fs.rmSync(path.join(r.dir, n), { force: true });
    fs.rmSync(path.join(r.dir, 'notes.txt'), { force: true });
  }
  // A clock behind the cache (the shot just written has the oldest mtime): the just-written shot is still kept, the next oldest goes.
  {
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.trim2', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    fs.mkdirSync(r.dir, { recursive: true });
    const MiB = Buffer.alloc(1_048_576, 7), names: string[] = [];
    for (let i = 0; i < 32; i++) {
      const n = `${hex(Buffer.from(`late ${i}`))}.png`, f = path.join(r.dir, n), t = (T0 + 1_000_000 + i * 1000) / 1000;
      names.push(n); fs.writeFileSync(f, MiB); fs.utimesSync(f, t, t);
    }
    const a = await r.s.get('p.trim2', 0, false);
    check('MS-trim keeps the new shot', okUrl(a, 'image/png', png) && exists(r.file(sh)) && !exists(path.join(r.dir, names[0])) && exists(path.join(r.dir, names[1])), showR(a));
    for (const n of names) fs.rmSync(path.join(r.dir, n), { force: true });
  }
  // Temp files a crashed write left (writeFileAtomic's <shot>.<pid>.<12 hex>.tmp): the next write's trim removes one older than 60 s by the
  // host clock; a younger one (a write may be in flight), one dated ahead of the clock, a link and any other name are left alone.
  {
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.tmp', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]) });
    fs.mkdirSync(r.dir, { recursive: true });
    const base = `${hex(Buffer.from('tmp base'))}.png`;
    const at = (n: string, ms: number): string => { const f = path.join(r.dir, n); fs.writeFileSync(f, 'x'); fs.utimesSync(f, ms / 1000, ms / 1000); return f; };
    const stale = at(`${base}.4242.0123456789ab.tmp`, T0 - 61_000), staleWebp = at(`${hex(Buffer.from('tmp webp'))}.webp.7.abcdefabcdef.tmp`, T0 - 3_600_000);
    const fresh = at(`${base}.4243.0123456789ab.tmp`, T0 - 30_000), ahead = at(`${base}.4244.0123456789ab.tmp`, T0 + 600_000);
    const others = [`${base}.4245.0123456789a.tmp`, `${base}.x.0123456789ab.tmp`, `notes.txt.4246.0123456789ab.tmp`, `${base}.4247.0123456789AB.tmp`,
      `${base}.4248.0123456789ab.tmp.bak`, `${'a'.repeat(63)}.png.4249.0123456789ab.tmp`, `${base}.gif.4250.0123456789ab.tmp`].map(n => at(n, T0 - 3_600_000));
    const target = at('link-target.bin', T0 - 3_600_000), link = path.join(r.dir, `${base}.4251.0123456789ab.tmp`);
    const linked = symlinkOrSkip('MS-tmp link kept', target, link);
    const a = await r.s.get('p.tmp', 0, false);
    check('MS-tmp fetched', okUrl(a, 'image/png', png), showR(a));
    check('MS-tmp stale removed', !exists(stale) && !exists(staleWebp), `${exists(stale)} ${exists(staleWebp)}`);
    check('MS-tmp fresh kept', exists(fresh) && exists(ahead), `${exists(fresh)} ${exists(ahead)}`);
    check('MS-tmp other names kept', others.every(exists), others.filter(f => !exists(f)).map(f => path.basename(f)).join('|'));
    if (linked) check('MS-tmp link kept', fs.lstatSync(link).isSymbolicLink() && exists(target));
  }

  // A URL outside MARKET_URL_PREFIX (or outside its shots/ folder, or not named by the item's sha) is never fetched.
  {
    const sha = hex(png);
    const urls = [`https://evil.example/v1/shots/${sha}.png`, `http://plugins.eve-cyno.dev/v1/shots/${sha}.png`, `${MARKET_URL_PREFIX}archives/${sha}.png`,
      `${MARKET_URL_PREFIX}shots/${'a'.repeat(64)}.png`, `http://127.0.0.1:9/v1/shots/${sha}.png`, `${MARKET_URL_PREFIX}shots/${sha}.gif`,
      `https://plugins.eve-cyno.dex/v1/shots/${sha}.png`];
    for (const [i, url] of urls.entries()) {
      const sh = shotOf(png, 'png', { url });
      const r = rig({ catalog: catalogOf([listingOf('p.url', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[url, png]]) });
      const a = await r.s.get('p.url', 0, true);
      check(`MS-url-outside-prefix ${i}`, a.state === 'failed' && r.calls.length === 0, showR(a));
    }
  }

  // A test build that allows loopback http (marketConfig with a test index) fetches from its own index folder; without the allowance
  // the given prefix is ignored and MARKET_URL_PREFIX stands.
  {
    const sha = hex(png), pre = 'http://127.0.0.1:9/v1/', url = `${pre}shots/${sha}.png`;
    const sh = shotOf(png, 'png', { url });
    const on = rig({ catalog: catalogOf([listingOf('p.pre', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[url, png]]), prefix: pre, allowLoopbackHttp: true });
    const a = await on.s.get('p.pre', 0, true);
    check('MS-test-prefix', okUrl(a, 'image/png', png) && on.calls.length === 1 && on.calls[0]?.o.allowLoopbackHttp === true, showR(a));
    const off = rig({ catalog: catalogOf([listingOf('p.pre', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[url, png]]), prefix: pre });
    const b = await off.s.get('p.pre', 0, true);
    check('MS-test-prefix-needs-loopback', b.state === 'failed' && off.calls.length === 0, showR(b));
  }

  // A 1 MiB shot is fetched and returned whole.
  {
    const big = pngOfSize(1_048_576);
    const sh = shotOf(big, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.mib', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, big]]) });
    const a = await r.s.get('p.mib', 0, false);
    check('MS-1mib', okUrl(a, 'image/png', big) && r.calls[0]?.o.maxBytes === 1_048_576, showR(a));
    r.st.now += 1000;
    const b = await r.s.get('p.mib', 0, false);
    check('MS-1mib cached', okUrl(b, 'image/png', big) && r.calls.length === 1, showR(b));
  }

  // In-flight dedupe: two concurrent gets, one fetch.
  {
    const sh = shotOf(png, 'png');
    let release: (b: Buffer) => void = () => undefined;
    const later = new Promise<Buffer>(res => { release = res; });
    const r = rig({ catalog: catalogOf([listingOf('p.dup', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, later]]) });
    const p1 = r.s.get('p.dup', 0, false), p2 = r.s.get('p.dup', 0, false);
    await new Promise(res => setImmediate(res));
    release(png);
    const [a, b] = await Promise.all([p1, p2]);
    check('MS-inflight-dedupe', okUrl(a, 'image/png', png) && okUrl(b, 'image/png', png) && r.calls.length === 1, `${r.calls.length} ${showR(a)} ${showR(b)}`);
  }

  // Negative cache: a failure within 60 s does not refetch; after 60 s it does (the injected clock).
  {
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.neg', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, { ok: false, error: 'offline' }]]) });
    const a = await r.s.get('p.neg', 0, false);
    r.st.now = T0 + 59_999;
    const b = await r.s.get('p.neg', 0, false);
    check('MS-negative-within-60s', a.state === 'failed' && b.state === 'failed' && r.calls.length === 1, `${r.calls.length}`);
    r.serve.set(sh.url, png);
    r.st.now = T0 + 60_000;
    const c = await r.s.get('p.neg', 0, false);
    check('MS-negative-after-60s', okUrl(c, 'image/png', png) && r.calls.length === 2, `${r.calls.length} ${showR(c)}`);
    check('MS-log-offline', r.logs.includes('MARKET shot-failed offline'), r.logs.join('|'));
  }

  // Never throws for a network or file problem: a throwing fetch and an unwritable folder.
  {
    const sh = shotOf(png, 'png');
    const r = rig({ catalog: catalogOf([listingOf('p.throw', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, 'throw']]) });
    const a = await r.s.get('p.throw', 0, false).catch(() => 'threw' as const);
    check('MS-fetch-throws failed', a !== 'threw' && a.state === 'failed', a === 'threw' ? a : showR(a));
    const blocker = path.join(ROOT, 'blocker'); fs.writeFileSync(blocker, 'x');
    const r2 = rig({ catalog: catalogOf([listingOf('p.disk', [versionOf('1.0.0', [sh])])]), serve: new Map<string, Served>([[sh.url, png]]), dir: path.join(blocker, 'shots') });
    const b = await r2.s.get('p.disk', 0, false).catch(() => 'threw' as const);
    check('MS-unwritable-dir served', b !== 'threw' && okUrl(b, 'image/png', png), b === 'threw' ? b : showR(b));
  }

  // Unknown id or index: rejected with the `not_found` code (the RPC error of 4B.2), never a state value.
  {
    const sh = shotOf(png, 'png');
    const cat = catalogOf([listingOf('p.nf', [versionOf('1.0.0', [sh])]), listingOf('p.noshots', [versionOf('1.0.0')])]);
    const r = rig({ catalog: cat, serve: new Map<string, Served>([[sh.url, png]]) });
    check('MS-nf unknown id', await codeOf(r.s.get('p.zz', 0, true)) === 'not_found');
    check('MS-nf index past end', await codeOf(r.s.get('p.nf', 1, true)) === 'not_found');
    check('MS-nf index negative', await codeOf(r.s.get('p.nf', -1, true)) === 'not_found');
    check('MS-nf index fraction', await codeOf(r.s.get('p.nf', 0.5, true)) === 'not_found');
    check('MS-nf no shots', await codeOf(r.s.get('p.noshots', 0, true)) === 'not_found');
    // A private source's listing is never in the official catalog, so its id is one the catalog does not hold.
    check('MS-nf not in official catalog', await codeOf(r.s.get('p.priv', 0, true)) === 'not_found');
    r.st.catalog = null;
    check('MS-nf no catalog', await codeOf(r.s.get('p.nf', 0, true)) === 'not_found');
    check('MS-nf no fetch', r.calls.length === 0);
  }

  // Log lines: only the two forms, never a URL, sha, path, id or time.
  const forms = allLogs.every(l => /^MARKET shot-(ok|failed [a-z_]+)$/.test(l));
  const leaks = allLogs.filter(l => /[0-9a-f]{16}|https?:|\/|\\|p\.[a-z]|\d{4}/.test(l) || allPaths.some(p => l.includes(p)));
  check('MS-log-forms', allLogs.length > 10 && forms, allLogs.filter(l => !/^MARKET shot-(ok|failed [a-z_]+)$/.test(l)).join('|'));
  check('MS-log-no-leak', leaks.length === 0, leaks.join('|'));
}

async function main(): Promise<void> {
  fixtures();
  animated();
  truncated();
  riffSize();
  zeroSide();
  wrongMagic();
  try { await shotsCache(); }
  catch (e) { check('MS-no-throw', false, (e as Error)?.stack?.split('\n').slice(0, 3).join(' ') ?? String(e)); }
  finally { fs.rmSync(ROOT, { recursive: true, force: true }); }
  suite.end();
  process.exit();
}
void main();
