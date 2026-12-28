// Node-only self-test of the type icon fetcher and its disk cache (plugin API 1.34.0 `images.typeIcon`): node dist/selftest-typeicons.js
// Every bound of host/src/typeicons.ts has a case here that fails when the bound is removed: id membership, the size cap, the image
// magic, redirects and origin (through the real fetchBounded against loopback servers, test build only), 4 fetches in flight, the
// per-plugin bucket, the disk caps and the negative cache. No case makes a request off this machine: the fetcher is a fake, except in the
// loopback part. Every file the test writes or deletes is inside one mkdtemp dir, through `inRoot`, which refuses any other path.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  TypeIcons, typeIdsFromPack, TYPE_ICON_BASE, TYPE_ICON_MAX_BYTES, TYPE_ICON_TIMEOUT_MS, TYPE_ICON_TTL_MS, TYPE_ICON_NOT_FOUND_MS, TYPE_ICON_FAILURE_MS,
  TYPE_ICON_MAX_FILES, TYPE_ICON_MAX_NEGATIVE, TYPE_ICON_MAX_DISK_BYTES, TYPE_ICON_SWEEP_EVERY, TYPE_ICON_MAX_INFLIGHT, TYPE_ICON_BURST, TYPE_ICON_REFILL_PER_S, TYPE_ICON_MAX_QUEUED, type TypeIconDeps,
} from './typeicons';
import { fetchBounded, type FetchResult } from './fetchbounded';
import { TEST_BUILD } from './buildinfo';
import { selftest } from './selfcheck';

const suite = selftest('typeicons');
const check = (label: string, ok: boolean, extra = '') => { suite.count(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`); };

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'typeicons-')));
/** The path, when it is inside the test's own temp dir; anything else throws before any write or delete. */
function inRoot(...parts: string[]): string {
  const p = path.resolve(root, ...parts);
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('test path outside its temp dir');
  return p;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const HTML = Buffer.from('<!doctype html><html></html>');
const pngUrl = `data:image/png;base64,${PNG.toString('base64')}`;
const ok = (body: Buffer): FetchResult => ({ ok: true, status: 200, body, etag: null });

// 2 000 known ids: 34 (Tritanium) and 1001..2999; 35 is not one of them.
const KNOWN = new Set<number>([34, ...Array.from({ length: 1999 }, (_, i) => 1001 + i)]);

type Call = { url: string; o: Record<string, unknown> };
let t = 1_800_000_000_000;
function harness(sub: string, over: Partial<TypeIconDeps> = {}) {
  const calls: Call[] = [];
  let answer: (url: string) => FetchResult | Promise<FetchResult> = () => ok(PNG);
  let idLoads = 0, enabled = true;
  const icons = new TypeIcons({
    dir: inRoot(sub), now: () => t, userAgent: 'EVE-Cyno/test', enabled: () => enabled,
    typeIds: async () => { idLoads++; return KNOWN; },
    fetch: async (url, o) => { calls.push({ url, o: o as unknown as Record<string, unknown> }); return answer(url); },
    ...over,
  });
  return {
    icons, calls, dir: inRoot(sub),
    set answer(f: (url: string) => FetchResult | Promise<FetchResult>) { answer = f; },
    get idLoads() { return idLoads; },
    set enabled(v: boolean) { enabled = v; },
  };
}
const files = (dir: string): string[] => { try { return fs.readdirSync(dir).filter(n => /^[0-9a-f]{32}\.img$/.test(n)).sort(); } catch { return []; } };
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'resolved'; } catch (e) { return String((e as { code?: string }).code); } };
const tick = () => new Promise<void>(r => setImmediate(r));

async function main() {
  check('TI-constants', TYPE_ICON_BASE === 'https://images.evetech.net' && TYPE_ICON_MAX_BYTES === 64 * 1024 && TYPE_ICON_TIMEOUT_MS === 5000 &&
    TYPE_ICON_TTL_MS === 30 * 24 * 3600 * 1000 && TYPE_ICON_NOT_FOUND_MS === 24 * 3600 * 1000 && TYPE_ICON_FAILURE_MS === 60_000 &&
    TYPE_ICON_MAX_FILES === 4096 && TYPE_ICON_MAX_DISK_BYTES === 48 * 1024 * 1024 && TYPE_ICON_SWEEP_EVERY === 256 && TYPE_ICON_MAX_INFLIGHT === 4 &&
    TYPE_ICON_BURST === 64 && TYPE_ICON_REFILL_PER_S === 8);

  // --- the URL built, the options sent
  {
    const h = harness('url');
    const u = await h.icons.get('p', { typeId: 34 });
    const c = h.calls[0];
    check('TI-url-default', u === pngUrl && h.calls.length === 1 && c.url === 'https://images.evetech.net/types/34/icon' && c.o.query === '?size=64', `${c?.url} ${String(c?.o.query)}`);
    check('TI-fetch-bounds', c.o.maxBytes === TYPE_ICON_MAX_BYTES && c.o.timeoutMs === TYPE_ICON_TIMEOUT_MS && c.o.userAgent === 'EVE-Cyno/test' && !c.o.allowLoopbackHttp, JSON.stringify(c.o));
    await h.icons.get('p', { typeId: 1001, variant: 'bp', size: 32 });
    await h.icons.get('p', { typeId: 1001, variant: 'bpc', size: 64 });
    await h.icons.get('p', { typeId: 1001, variant: 'icon', size: 32 });
    check('TI-url-variants', h.calls.slice(1).map(x => `${x.url}${String(x.o.query)}`).join(' ') ===
      'https://images.evetech.net/types/1001/bp?size=32 https://images.evetech.net/types/1001/bpc?size=64 https://images.evetech.net/types/1001/icon?size=32',
      h.calls.slice(1).map(x => x.url).join(' '));
    check('TI-one-file-per-key-named-by-hash', files(h.dir).length === 4 && fs.readdirSync(h.dir).length === 4, fs.readdirSync(h.dir).join(','));
  }

  // --- params: bad_params for a non-integer id, a variant or size outside the enums; null (no request) for an unknown id
  {
    const h = harness('params');
    const bad = await Promise.all([
      h.icons.get('p', { typeId: '34' }), h.icons.get('p', { typeId: 1.5 }), h.icons.get('p', { typeId: NaN }), h.icons.get('p', { typeId: Infinity }),
      h.icons.get('p', { typeId: null }), h.icons.get('p', {}), h.icons.get('p', null), h.icons.get('p', 34), h.icons.get('p', [34]),
      h.icons.get('p', { typeId: 34, variant: 'render' }), h.icons.get('p', { typeId: 34, variant: 'ICON' }),
      h.icons.get('p', { typeId: 34, size: 128 }), h.icons.get('p', { typeId: 34, size: '64' }), h.icons.get('p', { typeId: 34, size: 512 }),
    ].map(p => codeOf(p)));
    check('TI-bad-params', bad.every(c => c === 'bad_params') && h.calls.length === 0, bad.join(','));
    const outOfRange = await Promise.all([0, -1, 2 ** 31, 1e300].map(id => h.icons.get('p', { typeId: id })));
    check('TI-out-of-range-null-before-id-set', outOfRange.every(r => r === null) && h.idLoads === 0 && h.calls.length === 0, String(h.idLoads));
    const unknown = await Promise.all([35, 0, -1, 2 ** 31, 2 ** 31 - 2, 1e300].map(id => h.icons.get('p', { typeId: id })));
    check('TI-unknown-id-null-no-fetch', unknown.every(r => r === null) && h.calls.length === 0, `${unknown.join(',')} calls=${h.calls.length}`);
    await h.icons.get('p', { typeId: 34 }); await h.icons.get('p', { typeId: 1002 });
    check('TI-id-set-read-once', h.idLoads === 1, String(h.idLoads));
    let loads = 0;
    const broken = harness('params-broken', { typeIds: async () => { loads++; throw new Error('pack unavailable'); } });
    const r = await broken.icons.get('p', { typeId: 34 });
    await broken.icons.get('p', { typeId: 34 });
    check('TI-no-id-set-null-no-fetch', r === null && broken.calls.length === 0 && loads === 1, String(loads));
    t += TYPE_ICON_FAILURE_MS + 1;
    await broken.icons.get('p', { typeId: 34 });
    check('TI-id-set-retried-later', loads === 2, String(loads));
  }

  // --- the id set from the sde.types pack
  {
    const enc = (o: unknown) => ({ bytes: new TextEncoder().encode(JSON.stringify(o)) });
    const s = await typeIdsFromPack(async () => enc({ format: 1, id: 'sde.types', types: { id: [34, 35, 36], name: ['a', 'b', 'c'] } }))();
    check('TI-pack-ids', s.size === 3 && s.has(34) && s.has(36) && !s.has(37));
    const bad = await Promise.all([{ types: { id: [34, '35'] } }, { types: {} }, { types: { id: [1.5] } }, {}, []].map(o => codeOf(typeIdsFromPack(async () => enc(o))())));
    check('TI-pack-ids-refuse-bad', bad.every(c => c !== 'resolved'), bad.join(','));
    const real = path.join(__dirname, '..', 'data', 'sde.types', 'types.json');
    if (fs.existsSync(real)) {
      const big = await typeIdsFromPack(async () => ({ bytes: new Uint8Array(fs.readFileSync(real)) }))();
      check('TI-pack-ids-real-pack', big.has(34) && big.size > 20_000, String(big.size));
    } else console.log('SKIP TI-pack-ids-real-pack: no data/sde.types/types.json in this checkout');
  }

  // --- image magic: PNG and JPEG only; HTML is refused and not written; the 64 KiB cap even when the fetcher returns more
  {
    const h = harness('magic');
    h.answer = () => ok(JPG);
    check('TI-jpeg', (await h.icons.get('p', { typeId: 1003 })) === `data:image/jpeg;base64,${JPG.toString('base64')}`);
    h.answer = () => ok(HTML);
    check('TI-html-refused-not-written', (await h.icons.get('p', { typeId: 1004 })) === null && files(h.dir).length === 1);
    const atCap = Buffer.concat([PNG, Buffer.alloc(TYPE_ICON_MAX_BYTES - PNG.length)]);
    const overCap = Buffer.concat([PNG, Buffer.alloc(TYPE_ICON_MAX_BYTES - PNG.length + 1)]);
    h.answer = () => ok(overCap);
    check('TI-over-cap-refused-not-written', (await h.icons.get('p', { typeId: 1005 })) === null && files(h.dir).length === 1);
    h.answer = () => ok(atCap);
    check('TI-at-cap-accepted', (await h.icons.get('p', { typeId: 1006 })) !== null && files(h.dir).length === 2);
    h.answer = () => ({ ok: false, error: 'too_large' });
    check('TI-too-large-null', (await h.icons.get('p', { typeId: 1007 })) === null);
  }

  // --- disk cache: a hit makes no fetch, survives a restart, expires after 30 days; an oversized file is deleted unread
  {
    const h = harness('cache');
    await h.icons.get('p', { typeId: 34 });
    await h.icons.get('p', { typeId: 34 });
    check('TI-cache-hit-no-fetch', h.calls.length === 1);
    const again = harness('cache');
    check('TI-cache-survives-restart', (await again.icons.get('p', { typeId: 34 })) === pngUrl && again.calls.length === 0);
    t += TYPE_ICON_TTL_MS - 1000;
    await again.icons.get('p', { typeId: 34 });
    check('TI-ttl-not-yet', again.calls.length === 0);
    t += 2000;
    again.answer = () => ok(JPG);
    const j = await again.icons.get('p', { typeId: 34 });
    check('TI-ttl-expired-refetch', again.calls.length === 1 && j !== null && j.startsWith('data:image/jpeg'));
    const [name] = files(h.dir);
    const plantBig = () => { const f = inRoot('cache', name); fs.writeFileSync(f, Buffer.concat([PNG, Buffer.alloc(TYPE_ICON_MAX_BYTES)])); fs.utimesSync(f, t / 1000, t / 1000); };
    plantBig();
    const o = harness('cache');   // the constructor's sweep sees it
    check('TI-sweep-deletes-oversized', files(o.dir).length === 0);
    plantBig();                   // planted after the sweep, fresh by the clock: the read path must refuse it
    o.answer = () => ({ ok: false, error: 'offline' });
    const reads: string[] = [];
    // The compiled namespace import reads through to the CommonJS module object, so a spy goes on that object.
    const fsModule = require('node:fs') as { readFileSync: typeof fs.readFileSync };
    const realRead = fsModule.readFileSync;
    fsModule.readFileSync = ((...a: Parameters<typeof fs.readFileSync>) => { reads.push(String(a[0])); return realRead(...a); }) as typeof fs.readFileSync;
    let r: string | null;
    try { r = await o.icons.get('p', { typeId: 34 }); } finally { fsModule.readFileSync = realRead; }
    check('TI-oversized-deleted-unread', r === null && o.calls.length === 1 && !fs.existsSync(inRoot('cache', name)) && !reads.some(p => p.endsWith(name)), reads.join(','));
  }

  // --- disk caps: 4 096 files, 48 MiB, the oldest mtime first, at startup and every 256 writes
  {
    const dir = inRoot('cap-files'); fs.mkdirSync(dir);
    const tiny = Buffer.concat([PNG, Buffer.alloc(8)]);
    const name = (i: number) => `${i.toString(16).padStart(32, '0')}.img`;
    for (let i = 0; i < TYPE_ICON_MAX_FILES + 10; i++) {
      const f = inRoot('cap-files', name(i)); fs.writeFileSync(f, tiny);
      const s = (t - 1_000_000 + i * 10) / 1000; fs.utimesSync(f, s, s);
    }
    fs.writeFileSync(inRoot('cap-files', 'keep-me.txt'), 'not ours');
    const h = harness('cap-files');
    const left = files(dir);
    check('TI-startup-file-cap', left.length === TYPE_ICON_MAX_FILES && !left.includes(name(0)) && !left.includes(name(9)) && left.includes(name(10)) && left.includes(name(TYPE_ICON_MAX_FILES + 9)), String(left.length));
    check('TI-sweep-leaves-other-files', fs.existsSync(inRoot('cap-files', 'keep-me.txt')));
    // 256 new icons: the dir grows past the cap between sweeps, and the 256th write sweeps it back.
    let id = 1001, peak = 0;
    for (let n = 0; n < TYPE_ICON_SWEEP_EVERY; n++) {
      if (n > 0 && n % TYPE_ICON_BURST === 0) t += 3600_000;   // a refilled bucket
      t += 1;
      await h.icons.get('p', { typeId: id++ });
      peak = Math.max(peak, files(dir).length);
    }
    const after = files(dir).length;
    check('TI-periodic-sweep', h.calls.length === TYPE_ICON_SWEEP_EVERY && peak > TYPE_ICON_MAX_FILES && after === TYPE_ICON_MAX_FILES, `calls=${h.calls.length} peak=${peak} after=${after}`);

    const bdir = inRoot('cap-bytes'); fs.mkdirSync(bdir);
    const chunk = Buffer.concat([PNG, Buffer.alloc(TYPE_ICON_MAX_BYTES - PNG.length)]);
    const count = TYPE_ICON_MAX_DISK_BYTES / TYPE_ICON_MAX_BYTES + 3;   // 771 files of 64 KiB: 3 over 48 MiB, far under 4 096 files
    for (let i = 0; i < count; i++) {
      const f = inRoot('cap-bytes', name(i)); fs.writeFileSync(f, chunk);
      const s = (t - 1_000_000 + i * 10) / 1000; fs.utimesSync(f, s, s);
    }
    harness('cap-bytes');
    const bl = files(bdir);
    const bytes = bl.reduce((a, n) => a + fs.statSync(path.join(bdir, n)).size, 0);
    check('TI-startup-byte-cap', bytes <= TYPE_ICON_MAX_DISK_BYTES && bl.length === count - 3 && !bl.includes(name(2)) && bl.includes(name(3)), `${bl.length} files ${bytes} bytes`);
  }

  // --- negative cache: 404 for 24 h; a network error, a 5xx and a non-image for 60 s
  {
    const h = harness('negative');
    h.answer = () => ({ ok: false, error: 'http_status', status: 404 });
    await h.icons.get('p', { typeId: 1010 });
    t += TYPE_ICON_FAILURE_MS + 1000;
    await h.icons.get('p', { typeId: 1010 });
    t += TYPE_ICON_NOT_FOUND_MS - TYPE_ICON_FAILURE_MS - 3000;
    await h.icons.get('p', { typeId: 1010 });
    check('TI-404-24h', h.calls.length === 1, String(h.calls.length));
    t += 3000;
    h.answer = () => ok(PNG);
    check('TI-404-retried-after-24h', (await h.icons.get('p', { typeId: 1010 })) === pngUrl && h.calls.length === 2);
    for (const [label, a] of [['offline', { ok: false, error: 'offline' }], ['503', { ok: false, error: 'http_status', status: 503 }], ['html', ok(HTML)]] as [string, FetchResult][]) {
      const g = harness(`negative-${label}`);
      g.answer = () => a;
      await g.icons.get('p', { typeId: 1011 });
      t += TYPE_ICON_FAILURE_MS - 1000;
      await g.icons.get('p', { typeId: 1011 });
      const held = g.calls.length === 1;
      t += 2000;
      g.answer = () => ok(PNG);
      const r = await g.icons.get('p', { typeId: 1011 });
      check(`TI-${label}-60s`, held && r === pngUrl && g.calls.length === 2, String(g.calls.length));
    }
    const k = harness('negative-key');
    k.answer = () => ({ ok: false, error: 'http_status', status: 404 });
    await k.icons.get('p', { typeId: 1012, variant: 'bp' });
    k.answer = () => ok(PNG);
    check('TI-negative-per-key', (await k.icons.get('p', { typeId: 1012, variant: 'icon' })) === pngUrl && k.calls.length === 2);
  }

  // --- in-flight dedupe, 4 in flight host-wide
  {
    const h = harness('inflight');
    const pending: ((r: FetchResult) => void)[] = [];
    h.answer = () => new Promise<FetchResult>(r => pending.push(r));
    const a = h.icons.get('p', { typeId: 1020 }), b = h.icons.get('q', { typeId: 1020 });
    await tick();
    check('TI-dedupe-one-fetch', h.calls.length === 1, String(h.calls.length));
    pending.shift()!(ok(PNG));
    const [ra, rb] = await Promise.all([a, b]);
    check('TI-dedupe-same-answer', ra === pngUrl && rb === pngUrl);

    const many = Array.from({ length: 10 }, (_, i) => h.icons.get('p', { typeId: 1030 + i }));
    for (let i = 0; i < 5; i++) await tick();
    const first = h.calls.length - 1;
    pending.shift()!(ok(PNG));
    for (let i = 0; i < 5; i++) await tick();
    const second = h.calls.length - 1;
    while (h.calls.length - 1 < 10 || pending.length) { if (pending.length) pending.shift()!(ok(PNG)); await tick(); }
    const all = await Promise.all(many);
    check('TI-four-in-flight', first === TYPE_ICON_MAX_INFLIGHT && second === TYPE_ICON_MAX_INFLIGHT + 1 && all.every(r => r === pngUrl), `first=${first} second=${second}`);
  }

  // --- the setting is read again when a queued request gets its slot: turned off meanwhile, the request never goes out
  {
    const h = harness('off-queued');
    const pending: ((r: FetchResult) => void)[] = [];
    h.answer = () => new Promise<FetchResult>(r => pending.push(r));
    const held = Array.from({ length: TYPE_ICON_MAX_INFLIGHT }, (_, i) => h.icons.get('p', { typeId: 1800 + i }));
    const queued = Array.from({ length: 4 }, (_, i) => h.icons.get('p', { typeId: 1810 + i }));
    for (let i = 0; i < 5; i++) await tick();
    const before = h.calls.length;
    h.enabled = false;
    while (pending.length) { pending.shift()!(ok(PNG)); for (let i = 0; i < 5; i++) await tick(); }
    const rq = await Promise.all(queued), rh = await Promise.all(held);
    check('TI-off-while-queued-no-fetch', before === TYPE_ICON_MAX_INFLIGHT && h.calls.length === TYPE_ICON_MAX_INFLIGHT && rq.every(r => r === null) && rh.every(r => r === pngUrl),
      `before=${before} calls=${h.calls.length}`);
    h.enabled = true;   // no negative entry was written: on again, the id is fetched at once
    h.answer = () => ok(PNG);
    check('TI-off-while-queued-no-negative', (await h.icons.get('p', { typeId: 1810 })) === pngUrl && h.calls.length === TYPE_ICON_MAX_INFLIGHT + 1, String(h.calls.length));
  }

  // --- turned off while queued, a stale file on disk is still served (files on disk are served when off, at any age)
  {
    const t0 = t;
    const h = harness('off-queued-stale');
    check('TI-off-queued-stale-setup', (await h.icons.get('p', { typeId: 1820 })) === pngUrl && h.calls.length === 1);
    t += TYPE_ICON_TTL_MS + 1000;   // the file is stale now: with the setting on, a call for it goes to the queue
    const pending: ((r: FetchResult) => void)[] = [];
    h.answer = () => new Promise<FetchResult>(r => pending.push(r));
    const held = Array.from({ length: TYPE_ICON_MAX_INFLIGHT }, (_, i) => h.icons.get('p', { typeId: 1830 + i }));
    const queued = h.icons.get('p', { typeId: 1820 });
    for (let i = 0; i < 5; i++) await tick();
    h.enabled = false;
    while (pending.length) { pending.shift()!(ok(PNG)); for (let i = 0; i < 5; i++) await tick(); }
    const rq = await queued; await Promise.all(held);
    check('TI-off-while-queued-stale-served', rq === pngUrl && h.calls.length === 1 + TYPE_ICON_MAX_INFLIGHT, `${String(rq)} calls=${h.calls.length}`);
    t = t0;
  }

  // --- enabled() throwing when a queued call gets its slot: the call answers null and the slot is not leaked
  {
    let boom = false;
    const h = harness('off-queued-throw', { enabled: () => { if (boom) throw new Error('settings gone'); return true; } });
    const pending: ((r: FetchResult) => void)[] = [];
    h.answer = () => new Promise<FetchResult>(r => pending.push(r));
    const held = Array.from({ length: TYPE_ICON_MAX_INFLIGHT }, (_, i) => h.icons.get('p', { typeId: 1840 + i }));
    const queued = Array.from({ length: TYPE_ICON_MAX_INFLIGHT }, (_, i) => h.icons.get('p', { typeId: 1850 + i }).catch(() => 'rejected'));
    for (let i = 0; i < 5; i++) await tick();
    boom = true;
    while (pending.length) { pending.shift()!(ok(PNG)); for (let i = 0; i < 5; i++) await tick(); }
    const rq = await Promise.all(queued); await Promise.all(held);
    boom = false;
    h.answer = () => ok(PNG);
    const after = Array.from({ length: TYPE_ICON_MAX_INFLIGHT }, (_, i) => h.icons.get('p', { typeId: 1860 + i }));
    let done = false; const all = Promise.all(after).then(v => { done = true; return v; });
    for (let i = 0; i < 20 && !done; i++) await tick();
    check('TI-enabled-throw-no-slot-leak', rq.every(r => r === null) && done && (await all).every(r => r === pngUrl), `${rq.join(',')} done=${done}`);
  }

  // --- the wait queue: at most TYPE_ICON_MAX_QUEUED per plugin (one burst, so a first view still queues whole), a refused call answers null
  // at once and gets its token back. The bucket refills while the fetches hang, which is how an uncapped queue would keep growing.
  {
    const h = harness('queue-cap');
    const pending: ((r: FetchResult) => void)[] = [];
    h.answer = () => new Promise<FetchResult>(r => pending.push(r));
    const held = Array.from({ length: TYPE_ICON_MAX_INFLIGHT }, (_, i) => h.icons.get('x', { typeId: 1900 + i }));
    const waiting = Array.from({ length: TYPE_ICON_MAX_QUEUED }, (_, i) => h.icons.get('a', { typeId: 1910 + i }));
    for (let i = 0; i < 5; i++) await tick();
    t += 1000;   // 8 tokens back for 'a'
    const over = h.icons.get('a', { typeId: 2990 });
    const settled = await Promise.race([over, (async () => { for (let i = 0; i < 5; i++) await tick(); return 'pending'; })()]);
    const other = h.icons.get('b', { typeId: 2995 });   // another plugin still queues
    for (let i = 0; i < 5; i++) await tick();
    check('TI-queue-cap-null-at-once', settled === null && h.calls.length === TYPE_ICON_MAX_INFLIGHT, `${String(settled)} calls=${h.calls.length}`);
    while (pending.length || h.calls.length < TYPE_ICON_MAX_INFLIGHT + TYPE_ICON_MAX_QUEUED + 1) { if (pending.length) pending.shift()!(ok(PNG)); await tick(); }
    const rs = [...await Promise.all(held), ...await Promise.all(waiting), await other];
    check('TI-queue-cap-others-served', rs.every(r => r === pngUrl) && !h.calls.some(c => c.url.endsWith('/2990/icon')), String(h.calls.length));
    // The clock has not moved since: 'a' holds the 8 refilled tokens because the refused call gave its own back; the 9th call is refused.
    h.answer = () => ok(PNG);
    const more: (string | null)[] = [];
    for (let i = 0; i <= TYPE_ICON_REFILL_PER_S; i++) more.push(await h.icons.get('a', { typeId: 2001 + i }));
    check('TI-queue-cap-token-back', more.filter(r => r === pngUrl).length === TYPE_ICON_REFILL_PER_S && more[TYPE_ICON_REFILL_PER_S] === null,
      more.map(r => r ? 1 : 0).join(''));
  }

  // --- the wait queue is served one plugin at a time in turn, not first come first served
  {
    const h = harness('queue-fair');
    const pending: ((r: FetchResult) => void)[] = [];
    h.answer = () => new Promise<FetchResult>(r => pending.push(r));
    const all = [
      ...Array.from({ length: TYPE_ICON_MAX_INFLIGHT }, (_, i) => h.icons.get('x', { typeId: 2100 + i })),
      ...Array.from({ length: 8 }, (_, i) => h.icons.get('a', { typeId: 2110 + i })),
      ...Array.from({ length: 2 }, (_, i) => h.icons.get('b', { typeId: 2120 + i })),
    ];
    for (let i = 0; i < 5; i++) await tick();
    while (pending.length) { pending.shift()!(ok(PNG)); for (let i = 0; i < 5; i++) await tick(); }
    await Promise.all(all);
    const order = h.calls.slice(TYPE_ICON_MAX_INFLIGHT).map(c => /\/types\/(\d+)\//.exec(c.url)![1]).map(id => Number(id) >= 2120 ? 'b' : 'a').join('');
    check('TI-queue-fair', order === 'ababaaaaaa', order);
  }

  // --- a hit is served from memory: no disk read
  {
    const h = harness('memo');
    await h.icons.get('p', { typeId: 34 });
    const reads: string[] = [];
    const fsModule = require('node:fs') as { readFileSync: typeof fs.readFileSync };
    const realRead = fsModule.readFileSync;
    fsModule.readFileSync = ((...a: Parameters<typeof fs.readFileSync>) => { reads.push(String(a[0])); return realRead(...a); }) as typeof fs.readFileSync;
    let r: string | null;
    try { r = await h.icons.get('p', { typeId: 34 }); } finally { fsModule.readFileSync = realRead; }
    check('TI-memory-hit-no-read', r === pngUrl && h.calls.length === 1 && reads.length === 0, reads.join(','));
  }

  // --- a cache file dated in the future is not fresh; a leftover write temp file is swept
  {
    const dir = inRoot('odd'); fs.mkdirSync(dir);
    const name = `${crypto.createHash('sha256').update('34/icon/64').digest('hex').slice(0, 32)}.img`;
    fs.writeFileSync(inRoot('odd', name), JPG);
    const future = (t + 10 * 24 * 3600_000) / 1000; fs.utimesSync(inRoot('odd', name), future, future);
    const oldTmp = `${name}.4242.a1b2c3d4e5f6.tmp`, youngTmp = `${name}.4243.0a0b0c0d0e0f.tmp`;
    fs.writeFileSync(inRoot('odd', oldTmp), PNG); fs.utimesSync(inRoot('odd', oldTmp), (t - 3600_000) / 1000, (t - 3600_000) / 1000);
    fs.writeFileSync(inRoot('odd', youngTmp), PNG); fs.utimesSync(inRoot('odd', youngTmp), t / 1000, t / 1000);
    fs.writeFileSync(inRoot('odd', 'other.tmp'), 'not ours'); fs.utimesSync(inRoot('odd', 'other.tmp'), (t - 3600_000) / 1000, (t - 3600_000) / 1000);
    const h = harness('odd');
    check('TI-sweep-old-temp-files', !fs.existsSync(inRoot('odd', oldTmp)) && fs.existsSync(inRoot('odd', youngTmp)) && fs.existsSync(inRoot('odd', 'other.tmp')));
    check('TI-future-mtime-not-fresh', (await h.icons.get('p', { typeId: 34 })) === pngUrl && h.calls.length === 1, String(h.calls.length));
  }

  // --- expired negative entries are dropped while offline (no write ever runs the sweep)
  {
    const h = harness('neg-trim');
    h.answer = () => ({ ok: false, error: 'offline' });
    for (let n = 0; n < TYPE_ICON_SWEEP_EVERY; n++) {
      if (n > 0 && n % TYPE_ICON_BURST === 0) t += 3600_000;
      await h.icons.get('p', { typeId: 2200 + n });
    }
    const size = (h.icons as unknown as { failedUntil: Map<string, number> }).failedUntil.size;
    check('TI-negative-trimmed-offline', h.calls.length === TYPE_ICON_SWEEP_EVERY && size <= TYPE_ICON_BURST, `calls=${h.calls.length} size=${size}`);
  }

  // --- the negative cache has a hard size cap: at the cap an expired entry goes first, with none expired the oldest goes
  {
    const h = harness('negative-cap');
    let offline = false, i = 0;
    h.answer = () => ({ ok: false, error: offline ? 'offline' : 'http_status', status: offline ? undefined : 404 } as FetchResult);
    const map = (h.icons as unknown as { failedUntil: Map<string, number> }).failedUntil;
    // A new key each time, and a new plugin every TYPE_ICON_BURST calls so that no bucket runs empty.
    const fail = async (): Promise<string> => {
      const n = i++;
      await h.icons.get(`cap${Math.floor(n / TYPE_ICON_BURST)}`, { typeId: 1001 + (n % 1999), variant: (['icon', 'bp', 'bpc'] as const)[Math.floor(n / 1999)] });
      return [...map.keys()].at(-1)!;
    };
    const oldest = await fail();
    for (let n = 1; n < TYPE_ICON_MAX_NEGATIVE - 1; n++) await fail();
    offline = true;
    const brief = await fail();   // 60 s, the youngest entry: the map is full
    offline = false;
    const full = map.size;
    t += TYPE_ICON_FAILURE_MS;
    await fail();
    check('TI-negative-cap-expired-first', full === TYPE_ICON_MAX_NEGATIVE && map.size === TYPE_ICON_MAX_NEGATIVE && !map.has(brief) && map.has(oldest), `full=${full} size=${map.size}`);
    const last = await fail();
    check('TI-negative-cap-then-oldest', map.size === TYPE_ICON_MAX_NEGATIVE && !map.has(oldest) && map.has(last) && h.calls.length === TYPE_ICON_MAX_NEGATIVE + 2,
      `size=${map.size} calls=${h.calls.length}`);
  }

  // --- an id set that never settles: the call answers null after the timeout, not never
  {
    const h = harness('ids-hang', { typeIds: () => new Promise<ReadonlySet<number>>(() => { /* never */ }), idsTimeoutMs: 20 });
    const r = await h.icons.get('p', { typeId: 34 });
    check('TI-id-set-timeout', r === null && h.calls.length === 0);
  }

  // --- an id set that settles after the timeout: the late value is kept, not thrown away and not read again
  {
    let loads = 0;
    const h = harness('ids-late', { typeIds: () => { loads++; return new Promise<ReadonlySet<number>>(r => setTimeout(() => r(KNOWN), 60)); }, idsTimeoutMs: 20 });
    const first = await h.icons.get('p', { typeId: 34 });
    await new Promise<void>(r => setTimeout(r, 100));
    const second = await h.icons.get('p', { typeId: 34 });
    check('TI-id-set-late-kept', first === null && second === pngUrl && loads === 1 && h.calls.length === 1, `${String(first)} ${String(second)} loads=${loads}`);
  }

  // --- the per-plugin bucket: 64, then null at once; 8 a second back; hits cost nothing; other plugins unaffected
  {
    const h = harness('bucket');
    const first = await Promise.all(Array.from({ length: TYPE_ICON_BURST + 6 }, (_, i) => h.icons.get('a', { typeId: 1100 + i })));
    check('TI-bucket-burst', first.filter(r => r === pngUrl).length === TYPE_ICON_BURST && first.slice(TYPE_ICON_BURST).every(r => r === null) && h.calls.length === TYPE_ICON_BURST, `calls=${h.calls.length}`);
    check('TI-bucket-empty-hit-free', (await h.icons.get('a', { typeId: 1100 })) === pngUrl && h.calls.length === TYPE_ICON_BURST);
    check('TI-bucket-per-plugin', (await h.icons.get('b', { typeId: 1200 })) === pngUrl && h.calls.length === TYPE_ICON_BURST + 1);
    t += 1000;
    const refill = await Promise.all(Array.from({ length: TYPE_ICON_REFILL_PER_S + 1 }, (_, i) => h.icons.get('a', { typeId: 1300 + i })));
    check('TI-bucket-refill', refill.filter(r => r === pngUrl).length === TYPE_ICON_REFILL_PER_S && refill[TYPE_ICON_REFILL_PER_S] === null, refill.map(r => r ? 1 : 0).join(''));
    t += 3600_000;
    const after = await Promise.all(Array.from({ length: TYPE_ICON_BURST + 1 }, (_, i) => h.icons.get('a', { typeId: 1400 + i })));
    check('TI-bucket-capped-after-idle', after.filter(r => r === pngUrl).length === TYPE_ICON_BURST, String(after.filter(r => r === pngUrl).length));
    const g = harness('bucket-neg');
    g.answer = () => ({ ok: false, error: 'http_status', status: 404 });
    await g.icons.get('a', { typeId: 1500 });
    for (let i = 0; i < 100; i++) await g.icons.get('a', { typeId: 1500 });
    g.answer = () => ok(PNG);
    check('TI-bucket-negative-hit-free', (await g.icons.get('a', { typeId: 1501 })) === pngUrl && g.calls.length === 2);
  }

  // --- setting off: no fetch for a new id, a cached file is still served (even past its TTL)
  {
    const h = harness('off');
    await h.icons.get('p', { typeId: 34 });
    h.enabled = false;
    check('TI-off-no-fetch', (await h.icons.get('p', { typeId: 1600 })) === null && h.calls.length === 1);
    check('TI-off-cached-served', (await h.icons.get('p', { typeId: 34 })) === pngUrl && h.calls.length === 1);
    t += TYPE_ICON_TTL_MS * 2;
    check('TI-off-expired-served', (await h.icons.get('p', { typeId: 34 })) === pngUrl && h.calls.length === 1);
    h.enabled = true;
    await h.icons.get('p', { typeId: 34 });
    check('TI-on-expired-refetched', h.calls.length === 2);
  }

  // --- no id in anything printed
  {
    const logs: string[] = []; const orig = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
    const q = harness('quiet', { fetch: async () => { throw new Error('boom 2999'); } });
    await q.icons.get('p', { typeId: 2999 });
    console.log = orig.log; console.warn = orig.warn; console.error = orig.error;
    check('TI-no-id-in-log', logs.every(l => !l.includes('2999')), logs.join('|'));
  }

  // --- through the real fetchBounded, against loopback servers (test build): same origin only, at most 3 redirects, the byte cap, the magic
  check('TI-test-build', TEST_BUILD, 'the loopback part needs a test build (npm run build:test)');
  if (TEST_BUILD) {
    let otherHits = 0;
    const other = http.createServer((_q, s) => { otherHits++; s.writeHead(200, { 'content-type': 'image/png' }); s.end(PNG); });
    await new Promise<void>(r => other.listen(0, '127.0.0.1', r));
    const otherPort = (other.address() as AddressInfo).port;
    const seen: string[] = [];
    const srv = http.createServer((q, s) => {
      seen.push(`${q.url} ${String(q.headers['user-agent'])}`);
      const m = /^\/types\/(\d+)\/icon\?size=64$/.exec(q.url ?? '');
      const id = m ? Number(m[1]) : 0;
      if (id === 34) { s.writeHead(200, { 'content-type': 'image/png' }); s.end(PNG); }
      else if (id === 1700) { s.writeHead(302, { location: `http://127.0.0.1:${otherPort}/types/1700/icon` }); s.end(); }
      else if (id >= 1710 && id < 1714) { s.writeHead(302, { location: `/types/${id + 1}/icon` }); s.end(); }   // a same-origin chain that ends at 1714
      else if (id === 1714) { s.writeHead(200, { 'content-type': 'image/png' }); s.end(PNG); }
      else if (id === 1720) { s.writeHead(200, { 'content-type': 'image/png' }); s.end(HTML); }
      else if (id === 1730) { s.writeHead(200, { 'content-type': 'image/png' }); s.end(Buffer.concat([PNG, Buffer.alloc(TYPE_ICON_MAX_BYTES)])); }
      else { s.writeHead(404); s.end(); }
    });
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const real = new TypeIcons({ dir: inRoot('loopback'), now: () => t, userAgent: 'EVE-Cyno/test', enabled: () => true, typeIds: async () => KNOWN, fetch: fetchBounded, base, allowLoopbackHttp: true });
    try {
      check('TI-loopback-png', (await real.get('p', { typeId: 34 })) === pngUrl && seen[0] === '/types/34/icon?size=64 EVE-Cyno/test', seen[0]);
      check('TI-loopback-cross-origin-redirect-refused', (await real.get('p', { typeId: 1700 })) === null && otherHits === 0, `hits=${otherHits}`);
      check('TI-loopback-three-redirects-ok', (await real.get('p', { typeId: 1711 })) === pngUrl);
      const before = seen.length;
      check('TI-loopback-redirect-limit', (await real.get('p', { typeId: 1710 })) === null && seen.length - before === 4, String(seen.length - before));
      check('TI-loopback-html-refused', (await real.get('p', { typeId: 1720 })) === null);
      check('TI-loopback-over-cap-refused', (await real.get('p', { typeId: 1730 })) === null);
      check('TI-loopback-writes-only-images', files(inRoot('loopback')).length === 2, String(files(inRoot('loopback')).length));   // 34 and 1711
    } finally { srv.close(); other.close(); }
  }

  fs.rmSync(root, { recursive: true, force: true });
  suite.end();
  process.exit();
}
// A case whose promise never settles empties the event loop; Node would then exit 0 without the summary line.
process.on('beforeExit', () => { console.log('FAIL TI-run: stalled before the summary'); process.exit(1); });
main().catch(e => { console.log('FAIL TI-run: ' + String((e as Error).message).slice(0, 200)); process.exit(1); });
