// Node-only self-test of the host data packs (API 1.3.0: datapacks.ts, hostapi/datamethods.ts): node dist/selftest-datapacks.js
// Real files in temp pack folders; `read` is a counting fake where a check needs it. No output line names a path: the temp folder's
// name is checked against every error message, result and log line instead (DP-no-path).
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MAX_PACK_BYTES, DYNAMIC_PACKS, DataPacks, readCapped, type DynamicPack } from './datapacks';
import { DATA_ALLOWLIST, PACK_IDS } from './dataallow';
import { registerDataMethods } from './hostapi/datamethods';
import { Dispatcher, unavailableUntil } from './hostapi/registry';
import type { CallCtx } from './hostapi/registry';
import { emptyGranted } from './grants';
import { bundledDataDir } from './paths';
import type { PathCtx } from './paths';
import type { ManifestV1 } from './manifest';
import { installNameGuard } from './nameguard';
import { selftest } from './selfcheck';

const nameLeaks = installNameGuard();
const suite = selftest('datapacks');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-datapacks-'));
const TMP_NAME = path.basename(tmpRoot);
const messages: string[] = [];
const logLines: string[] = [];
const origWarn = console.warn;
console.warn = (...a: unknown[]) => { logLines.push(a.map(String).join(' ')); };

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const fileBytes = Buffer.from(JSON.stringify({ systems: [1, 2, 3], note: 'x'.repeat(2000) }), 'utf8');
type M = { id: string; format: number; version: string; file: string; size: number; sha256: string };
const goodManifest = (over: Partial<M> = {}): M => ({ id: 'sde.universe', format: 1, version: 'T_1', file: 'universe.json', size: fileBytes.length, sha256: sha(fileBytes), ...over });
let n = 0;
/** A pack folder: <root>/sde.universe/manifest.json plus the data file (unless `data` is null). */
function pack(over: Partial<M> = {}, data: Buffer | null = fileBytes, rawManifest?: string): string {
  const root = path.join(tmpRoot, `p${n++}`);
  fs.mkdirSync(path.join(root, 'sde.universe'), { recursive: true });
  if (rawManifest !== undefined) fs.writeFileSync(path.join(root, 'sde.universe', 'manifest.json'), rawManifest);
  else fs.writeFileSync(path.join(root, 'sde.universe', 'manifest.json'), JSON.stringify(goodManifest(over)));
  if (data !== null) fs.writeFileSync(path.join(root, 'sde.universe', 'universe.json'), data);
  return root;
}
const code = async (p: Promise<unknown>): Promise<string> => {
  try { await p; return 'ok'; } catch (e) {
    messages.push(String((e as Error).message));
    return String((e as { code?: string }).code ?? 'uncoded');
  }
};
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(a, b) === 0;
const diskRead = async (file: string, max: number): Promise<Buffer> => fs.readFileSync(file).subarray(0, max);

(async () => {
  // ---- get: ok, shape, cached -------------------------------------------------------------------------------------------------
  let reads = 0, maxRequested = 0;
  const counting = async (file: string, max: number): Promise<Buffer> => { reads++; maxRequested = Math.max(maxRequested, max); return diskRead(file, max); };
  const m = goodManifest();
  const good = new DataPacks(pack(), counting);
  const got = await good.get('sde.universe');
  const again = await good.get('sde.universe');
  check('DP-get-ok', eq(got.bytes, fileBytes) && got.version === m.version && got.sha256 === m.sha256 && got.size === m.size && got.id === 'sde.universe');
  // The spike's result: `bytes` is an exact, un-pooled Uint8Array, with exactly these keys.
  check('DP-shape', Object.keys(got).sort().join() === 'bytes,id,sha256,size,version' && got.bytes instanceof Uint8Array && !Buffer.isBuffer(got.bytes) &&
    got.bytes.byteOffset === 0 && got.bytes.buffer.byteLength === got.bytes.length && got.bytes.length === got.size && sha(Buffer.from(got.bytes)) === got.sha256);
  check('DP-cached', reads === 1 && eq(again.bytes, fileBytes));
  check('DP-fresh-copy', got.bytes !== again.bytes && got.bytes.buffer !== again.bytes.buffer);
  got.bytes[0] ^= 0xff; // a caller's change never reaches the cache
  const third = await good.get('sde.universe');
  check('DP-fresh-copy-after-mutation', eq(third.bytes, fileBytes) && reads === 1);
  const info = await good.info('sde.universe');
  check('DP-info', JSON.stringify(info) === JSON.stringify({ id: 'sde.universe', version: m.version, sha256: m.sha256, size: m.size }) && !('bytes' in info));

  // ---- refusals: one code, one message, a log line with a reason --------------------------------------------------------------
  const sizeBad = new DataPacks(pack({ size: fileBytes.length + 1 }), diskRead).get('sde.universe');
  const shaBad = new DataPacks(pack({ sha256: '0'.repeat(64) }), diskRead).get('sde.universe');
  const reasonsBefore = logLines.length;
  check('DP-size-mismatch', await code(sizeBad) === 'unavailable');
  check('DP-sha-mismatch', await code(shaBad) === 'unavailable');
  const hugeCode = await code(new DataPacks(pack({ size: MAX_PACK_BYTES + 1 }), counting).get('sde.universe'));
  // The cap lives in the real read (readCapped), so these two exercise it: a sparse file larger than the bound, and a fake that returns more than it was asked for.
  const big = path.join(tmpRoot, 'big.bin'); fs.writeFileSync(big, ''); fs.truncateSync(big, MAX_PACK_BYTES + 1000);
  const capped = await readCapped(big, MAX_PACK_BYTES + 1);
  const overCode = await code(new DataPacks(pack(), async () => Buffer.alloc(MAX_PACK_BYTES + 10)).get('sde.universe'));
  check('DP-oversize', capped.length === MAX_PACK_BYTES + 1 && overCode === 'unavailable' && hugeCode === 'unavailable' && maxRequested <= MAX_PACK_BYTES + 1,
    `capped read ${capped.length - MAX_PACK_BYTES} over the limit`);
  // A file that grows between the manifest check and the read: the real read is bounded by the size it finds (plus one byte), and the size check refuses the result.
  const grown = pack(); const dpGrown = new DataPacks(grown);
  await dpGrown.info('sde.universe'); // the manifest and lstat pass now
  fs.appendFileSync(path.join(grown, 'sde.universe', 'universe.json'), Buffer.alloc(5000, 0x78));
  const exact = path.join(tmpRoot, 'exact.bin'); fs.writeFileSync(exact, Buffer.alloc(1000, 1));
  const grownCode = await code(dpGrown.get('sde.universe'));
  check('DP-file-grown', grownCode === 'unavailable' && (await readCapped(exact, 1 << 20)).length === 1000 && (await readCapped(exact, 10)).length === 10);
  const withFile = (f: string) => new DataPacks(pack({ file: f }), diskRead).get('sde.universe');
  check('DP-file-traversal', await code(withFile('../x.json')) === 'unavailable');
  check('DP-file-traversal-abs', await code(withFile('/etc/passwd')) === 'unavailable');
  check('DP-file-traversal-backslash', await code(withFile('..\\x.json')) === 'unavailable');
  check('DP-file-subdir', await code(withFile('a/universe.json')) === 'unavailable');
  check('DP-file-extension', await code(withFile('universe.txt')) === 'unavailable');
  check('DP-file-uppercase', await code(withFile('Universe.json')) === 'unavailable');
  check('DP-file-not-string', await code(new DataPacks(pack({ file: 5 as unknown as string }), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-format', await code(new DataPacks(pack({ format: 2 }), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-id-mismatch', await code(new DataPacks(pack({ id: 'sde.other' }), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-bad-sha-shape', await code(new DataPacks(pack({ sha256: 'ABC' }), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-manifest-not-json', await code(new DataPacks(pack({}, fileBytes, '{nope'), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-manifest-array', await code(new DataPacks(pack({}, fileBytes, '[]'), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-missing', await code(new DataPacks(path.join(tmpRoot, 'empty'), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-missing-file', await code(new DataPacks(pack({}, null), diskRead).get('sde.universe')) === 'unavailable');
  check('DP-info-missing', await code(new DataPacks(path.join(tmpRoot, 'empty'), diskRead).info('sde.universe')) === 'unavailable');
  if (process.platform !== 'win32') {
    const link = pack({}, null);
    fs.writeFileSync(path.join(tmpRoot, 'outside.json'), fileBytes);
    fs.symlinkSync(path.join(tmpRoot, 'outside.json'), path.join(link, 'sde.universe', 'universe.json'));
    check('DP-file-symlink', await code(new DataPacks(link, diskRead).get('sde.universe')) === 'unavailable');
    const dirAsFile = pack({}, null); fs.mkdirSync(path.join(dirAsFile, 'sde.universe', 'universe.json'));
    check('DP-file-not-regular', await code(new DataPacks(dirAsFile, diskRead).get('sde.universe')) === 'unavailable');
  }
  // A failure is not cached: the file is repaired and the next get works.
  const repair = pack({}, Buffer.from('broken'));
  const rp = new DataPacks(repair, diskRead);
  const firstFail = await code(rp.get('sde.universe'));
  fs.writeFileSync(path.join(repair, 'sde.universe', 'universe.json'), fileBytes);
  check('DP-failure-not-cached', firstFail === 'unavailable' && eq((await rp.get('sde.universe')).bytes, fileBytes));
  const reasonLines = logLines.slice(reasonsBefore).filter(l => l.startsWith('DATAPACK_UNAVAILABLE '));
  check('DP-log-reasons', reasonLines.length > 0 && reasonLines.every(l => /^DATAPACK_UNAVAILABLE sde\.universe (manifest|file|size|sha256|format)$/.test(l)) &&
    new Set(reasonLines.map(l => l.split(' ')[2])).size === 5, [...new Set(reasonLines.map(l => l.split(' ')[2]))].sort().join());
  check('DP-one-message', messages.length > 0 && messages.every(s => s === 'data pack unavailable'));

  // ---- through the dispatcher -------------------------------------------------------------------------------------------------
  const MAP = 'dev.evecyno.map';
  const mapManifest = { id: MAP, contributes: {}, permissions: { data: ['sde.universe'] } } as unknown as ManifestV1;
  const mapWithoutData = { id: MAP, contributes: {}, permissions: {} } as unknown as ManifestV1;
  const otherWithData = { id: 'dev.example.other', contributes: {}, permissions: { data: ['sde.universe'] } } as unknown as ManifestV1;
  const dispatcher = new Dispatcher({ builtIn: id => id === MAP || id === 'dev.example.other' });
  const dp = new DataPacks(pack(), diskRead);
  registerDataMethods(dispatcher, dp);
  const call = (manifest: ManifestV1, method: string, params: unknown, d: Dispatcher = dispatcher) => {
    const ctx: CallCtx = { manifest, granted: emptyGranted(), cynod: { call: () => Promise.reject(new Error('unused')) }, emit: () => {} };
    return d.dispatch(ctx, { id: 1, method, params });
  };
  const mapReply = await call(mapManifest, 'data.getPack', { id: 'sde.universe' });
  const res = mapReply.result as { bytes: Uint8Array; id: string; size: number; sha256: string; version: string };
  check('DP-dispatch-map', res.bytes.length === m.size && res.size === m.size && res.sha256 === m.sha256 && res.id === 'sde.universe');
  const ver = await call(mapManifest, 'data.packVersion', { id: 'sde.universe' });
  check('DP-dispatch-version', JSON.stringify(ver.result) === JSON.stringify({ id: 'sde.universe', version: m.version, sha256: m.sha256, size: m.size }));
  // Another id that declares `data` (manifest parsing refuses it for real; the host's namespace rule is the second lock): the reply is
  // the one an unknown method gets.
  const strip = (r: { id: number; result?: unknown; error?: { code: string; message: string } }) => JSON.stringify({ id: r.id, code: r.error?.code, res: r.result });
  const other = await call(otherWithData, 'data.getPack', { id: 'sde.universe' });
  const nope = await call(otherWithData, 'nope.method', {});
  check('DP-dispatch-other', other.error?.code === 'not_permitted' && strip(other) === strip(nope));
  const otherVer = await call(otherWithData, 'data.packVersion', { id: 'sde.universe' });
  check('DP-dispatch-other-version', otherVer.error?.code === 'not_permitted');
  check('DP-dispatch-undeclared', (await call(mapWithoutData, 'data.getPack', { id: 'sde.universe' })).error?.code === 'not_permitted');
  check('DP-bad-id', (await call(mapManifest, 'data.getPack', { id: 'sde.other' })).error?.code === 'bad_params');
  check('DP-bad-params', (await call(mapManifest, 'data.getPack', null)).error?.code === 'bad_params' && (await call(mapManifest, 'data.getPack', { id: 5 })).error?.code === 'bad_params' &&
    (await call(mapManifest, 'data.packVersion', {})).error?.code === 'bad_params' && (await call(mapManifest, 'data.getPack', [])).error?.code === 'bad_params');
  // API 1.27.0: market.hubs is a downloaded pack. The Assets id is allowlisted for it; getPack, packVersion and refreshPack go to its source after
  // the method's own checks (allowed(): an allowlisted built-in id that declares the pack). A fake source records the calls.
  {
    const ASSETS = 'dev.evecyno.assets';
    const assetsHubs = { id: ASSETS, contributes: {}, permissions: { data: ['sde.types', 'market.hubs'] } } as unknown as ManifestV1;
    const assetsNoHubs = { id: ASSETS, contributes: {}, permissions: { data: ['sde.types'] } } as unknown as ManifestV1;
    const mapHubs = { id: MAP, contributes: {}, permissions: { data: ['sde.universe', 'market.hubs'] } } as unknown as ManifestV1;
    const seen: string[] = [];
    const hubBytes = Buffer.from('{"format":"market-hubs"}');
    const info = { id: 'market.hubs' as const, version: '2027-01-15T08:00:00Z', sha256: sha(hubBytes), size: hubBytes.length };
    let infoFails = false;
    const src: DynamicPack = {
      get: async () => { seen.push('get'); return { ...info, retryAt: 1_800_000_600_000, bytes: new Uint8Array(hubBytes) }; },
      info: async () => { seen.push('info'); if (infoFails) throw unavailableUntil('data pack unavailable', 1_800_000_900_000); return info; },
      refresh: async () => { seen.push('refresh'); return { ok: false, reason: 'fresh', nextAt: 1_800_000_900_000 }; },
    };
    let staticReads = 0;
    const dHubs = new Dispatcher({ builtIn: id => id === ASSETS || id === MAP });
    registerDataMethods(dHubs, new DataPacks(pack(), async (f, max) => { staticReads++; return diskRead(f, max); }, { 'market.hubs': src }));
    const g = await call(assetsHubs, 'data.getPack', { id: 'market.hubs', url: 'https://evil.example', headers: { a: 1 } }, dHubs);
    const v = await call(assetsHubs, 'data.packVersion', { id: 'market.hubs' }, dHubs);
    const r = await call(assetsHubs, 'data.refreshPack', { id: 'market.hubs' }, dHubs);
    infoFails = true;
    const vFail = await call(assetsHubs, 'data.packVersion', { id: 'market.hubs' }, dHubs);
    const gr = g.result as { bytes: Uint8Array; retryAt?: number } | undefined;
    check('DP-hubs-served: for the Assets id that declares market.hubs, getPack, packVersion and refreshPack answer what the source answers (retryAt kept), extra params never reach it, no shipped pack folder is read',
      !!gr && Buffer.from(gr.bytes).equals(hubBytes) && gr.retryAt === 1_800_000_600_000 && JSON.stringify(v.result) === JSON.stringify(info)
      && JSON.stringify(r.result) === '{"ok":false,"reason":"fresh","nextAt":1800000900000}' && seen.join() === 'get,info,refresh,info' && staticReads === 0, JSON.stringify({ g: g.error, v, r, seen }));
    check('DP-hubs-retry-at-reply: a source rejection made by unavailableUntil reaches the plugin as { unavailable, message, retryAt }',
      JSON.stringify(vFail.error) === '{"code":"unavailable","message":"data pack unavailable","retryAt":1800000900000}', JSON.stringify(vFail));
    const n = seen.length;
    const refused = await Promise.all([
      call(assetsNoHubs, 'data.getPack', { id: 'market.hubs' }, dHubs), call(assetsNoHubs, 'data.packVersion', { id: 'market.hubs' }, dHubs), call(assetsNoHubs, 'data.refreshPack', { id: 'market.hubs' }, dHubs),
      call(mapHubs, 'data.getPack', { id: 'market.hubs' }, dHubs), call(mapHubs, 'data.packVersion', { id: 'market.hubs' }, dHubs), call(mapHubs, 'data.refreshPack', { id: 'market.hubs' }, dHubs),
    ]);
    check('DP-hubs-not-permitted: Assets without market.hubs in permissions.data, and the map (not allowlisted for it), get not_permitted from all three methods, refreshPack included, and the source is never called',
      refused.every(x => x.error?.code === 'not_permitted' && x.result === undefined) && seen.length === n, JSON.stringify(refused.map(x => x.error)));
    const badIds = await Promise.all([call(assetsHubs, 'data.refreshPack', { id: 'sde.types' }, dHubs), call(assetsHubs, 'data.refreshPack', null, dHubs), call(assetsHubs, 'data.refreshPack', {}, dHubs)]);
    check('DP-hubs-refresh-bad-params: refreshPack of a shipped pack, or with no id, is bad_params', badIds.every(x => x.error?.code === 'bad_params') && seen.length === n, JSON.stringify(badIds.map(x => x.error)));
    const dNone = new Dispatcher({ builtIn: id => id === ASSETS });
    let noneReads = 0;
    registerDataMethods(dNone, new DataPacks(pack(), async (f, max) => { noneReads++; return diskRead(f, max); }));
    const none = await Promise.all([call(assetsHubs, 'data.getPack', { id: 'market.hubs' }, dNone), call(assetsHubs, 'data.packVersion', { id: 'market.hubs' }, dNone), call(assetsHubs, 'data.refreshPack', { id: 'market.hubs' }, dNone)]);
    check('DP-hubs-no-source: without a source (no dataset fetcher) market.hubs is unavailable with the one message, and no folder is read for it',
      none.every(x => x.error?.code === 'unavailable' && x.error.message === 'data pack unavailable' && x.error.retryAt === undefined) && noneReads === 0, JSON.stringify(none.map(x => x.error)));
    check('DP-hubs-allowlist: PACK_IDS and the Assets entry of DATA_ALLOWLIST hold market.hubs (and DYNAMIC_PACKS only it); the map and Intel are not allowed it',
      (PACK_IDS as readonly string[]).includes('market.hubs') && DATA_ALLOWLIST.get(ASSETS)?.join() === 'sde.universe,sde.types,market.hubs' && DYNAMIC_PACKS.join() === 'market.hubs'
      && !DATA_ALLOWLIST.get(MAP)?.includes('market.hubs') && !DATA_ALLOWLIST.get('dev.evecyno.intel')?.includes('market.hubs')
      && DATA_ALLOWLIST.get('dev.evecyno.industry')?.join() === 'market.hubs');

    // The Industry id reads market.hubs only as the first-party exempt install (never built-in), and
    // refreshPack goes through the same allowed() as getPack. A fresh fake source records the calls of this block alone.
    const INDUSTRY = 'dev.evecyno.industry';
    const industryHubs = { id: INDUSTRY, contributes: {}, permissions: { data: ['market.hubs'] } } as unknown as ManifestV1;
    const industryAll = { id: INDUSTRY, contributes: {}, permissions: { data: ['sde.universe', 'sde.types', 'market.hubs'] } } as unknown as ManifestV1;
    const iSeen: string[] = [];
    const iSrc: DynamicPack = {
      get: async () => { iSeen.push('get'); return { ...info, bytes: new Uint8Array(hubBytes) }; },
      info: async () => { iSeen.push('info'); return info; },
      refresh: async () => { iSeen.push('refresh'); return { ok: false, reason: 'fresh', nextAt: 1_800_000_900_000 }; },
    };
    let iStaticReads = 0;
    const iPacks = new DataPacks(pack(), async (f, max) => { iStaticReads++; return diskRead(f, max); }, { 'market.hubs': iSrc });
    const three = (mf: ManifestV1, d: Dispatcher) => Promise.all([
      call(mf, 'data.getPack', { id: 'market.hubs' }, d), call(mf, 'data.packVersion', { id: 'market.hubs' }, d), call(mf, 'data.refreshPack', { id: 'market.hubs' }, d)]);
    const dExempt = new Dispatcher({ firstPartyExempt: id => id === INDUSTRY });
    registerDataMethods(dExempt, iPacks);
    const served = await three(industryHubs, dExempt);
    const sg = served[0].result as { bytes: Uint8Array } | undefined;
    check('DP-hubs-industry-exempt: the first-party exempt Industry install (not built-in) that declares market.hubs is served getPack, packVersion and refreshPack, and the source sees each call',
      !!sg && Buffer.from(sg.bytes).equals(hubBytes) && JSON.stringify(served[1].result) === JSON.stringify(info)
      && JSON.stringify(served[2].result) === '{"ok":false,"reason":"fresh","nextAt":1800000900000}' && iSeen.join() === 'get,info,refresh' && iStaticReads === 0,
      JSON.stringify({ errors: served.map(x => x.error), iSeen }));
    const iN = iSeen.length;
    const dNoHook = new Dispatcher();
    registerDataMethods(dNoHook, iPacks);
    const dFalse = new Dispatcher({ firstPartyExempt: () => false });
    registerDataMethods(dFalse, iPacks);
    const notExempt = [...await three(industryHubs, dNoHook), ...await three(industryHubs, dFalse)];
    const iNope = await call(industryHubs, 'nope.method', {}, dFalse);
    check('DP-hubs-industry-not-exempt: Industry without the exemption (no hook, or a hook that answers false) gets not_permitted from getPack, packVersion and refreshPack, the reply of an unknown method, and the source is never called',
      notExempt.length === 6 && notExempt.every(x => x.error?.code === 'not_permitted' && x.result === undefined && strip(x) === strip(iNope)) && iSeen.length === iN, JSON.stringify(notExempt.map(x => x.error)));
    const otherPacks = await Promise.all([
      call(industryAll, 'data.getPack', { id: 'sde.universe' }, dExempt), call(industryAll, 'data.getPack', { id: 'sde.types' }, dExempt),
      call(industryAll, 'data.packVersion', { id: 'sde.universe' }, dExempt), call(industryAll, 'data.packVersion', { id: 'sde.types' }, dExempt),
    ]);
    check('DP-hubs-industry-other-pack: the exempt Industry install asking for a pack other than market.hubs, even one it declares, is not_permitted and nothing is read',
      otherPacks.every(x => x.error?.code === 'not_permitted' && x.result === undefined) && iSeen.length === iN && iStaticReads === 0, JSON.stringify(otherPacks.map(x => x.error)));

    // API 1.37.0: market.depth comes with market.hubs for the Industry id; no manifest declares it.
    const dSeen: string[] = [];
    const depthInfo = { ...info, id: 'market.depth' as const };
    const dSrc: DynamicPack = {
      get: async () => { dSeen.push('get'); return { ...depthInfo, bytes: new Uint8Array(hubBytes) }; },
      info: async () => { dSeen.push('info'); return depthInfo; },
      refresh: async () => { dSeen.push('refresh'); return { ok: true, version: depthInfo.version }; },
    };
    let dReads = 0;
    const dPacks = new DataPacks(pack(), async (f, max) => { dReads++; return diskRead(f, max); }, { 'market.hubs': iSrc });
    dPacks.setSource('market.depth', dSrc);
    const depth = (mf: ManifestV1, d: Dispatcher) => Promise.all([
      call(mf, 'data.getPack', { id: 'market.depth', hub: 'jita', type: 34 }, d), call(mf, 'data.packVersion', { id: 'market.depth' }, d), call(mf, 'data.refreshPack', { id: 'market.depth' }, d)]);
    const dIndustry = new Dispatcher({ firstPartyExempt: id => id === INDUSTRY });
    registerDataMethods(dIndustry, dPacks);
    const read = await depth(industryHubs, dIndustry);
    const rg = read[0].result as { id: string; bytes: Uint8Array } | undefined;
    check('DP-depth-industry: the exempt Industry install that declares market.hubs reads market.depth by getPack, packVersion and refreshPack; each call reaches the depth source once and the hub source never',
      rg?.id === 'market.depth' && Buffer.from(rg.bytes).equals(hubBytes) && JSON.stringify(read[1].result) === JSON.stringify(depthInfo) && JSON.stringify(read[2].result) === JSON.stringify({ ok: true, version: info.version })
      && dSeen.join() === 'get,info,refresh' && iSeen.length === iN && dReads === 0, JSON.stringify({ errors: read.map(x => x.error), dSeen }));
    const INTEL = 'dev.evecyno.intel';
    const dBuiltIn = new Dispatcher({ builtIn: () => true });
    registerDataMethods(dBuiltIn, dPacks);
    const m = (id: string, data?: string[]): ManifestV1 => ({ id, contributes: {}, permissions: data ? { data } : {} } as unknown as ManifestV1);
    const denied = (await Promise.all([assetsHubs, mapHubs, m(MAP, ['sde.universe']), m(INTEL, ['sde.universe', 'market.hubs']), m('dev.example.other', ['market.hubs']), m(INDUSTRY), m(ASSETS, ['market.depth', 'market.hubs'])]
      .map(mf => depth(mf, dBuiltIn)))).flat().concat(await depth(industryHubs, dFalse));
    check('DP-depth-not-permitted: Assets with market.hubs, the map, Intel, any other id, Industry without market.hubs and Industry without the exemption get not_permitted from all three methods, and no source is called',
      denied.length === 24 && denied.every(x => x.error?.code === 'not_permitted' && x.result === undefined) && dSeen.length === 3, JSON.stringify(denied.map(x => x.error?.code)));
    const bare = await depth(industryHubs, dExempt);
    check('DP-depth-no-source: without a source market.depth is unavailable with the one message, and no folder is read for it',
      bare.every(x => x.error?.code === 'unavailable' && x.error.message === 'data pack unavailable') && iStaticReads === 0, JSON.stringify(bare.map(x => x.error)));
  }
  // The same manifest id from a source that is not built-in gets nothing, whatever it declares.
  const sideloaded = new Dispatcher({ builtIn: () => false });
  registerDataMethods(sideloaded, dp);
  const side = await call(mapManifest, 'data.getPack', { id: 'sde.universe' }, sideloaded);
  const sideNope = await call(mapManifest, 'nope.method', {}, sideloaded);
  check('DP-dispatch-not-builtin', side.error?.code === 'not_permitted' && strip(side) === strip(sideNope) && side.result === undefined);
  const noOpt = new Dispatcher();
  registerDataMethods(noOpt, dp);
  check('DP-dispatch-default-denies', (await call(mapManifest, 'data.getPack', { id: 'sde.universe' }, noOpt)).error?.code === 'not_permitted');
  // A pack that cannot be served reaches the plugin as `unavailable` with the one message.
  const dBroken = new Dispatcher({ builtIn: () => true });
  registerDataMethods(dBroken, new DataPacks(path.join(tmpRoot, 'empty'), diskRead));
  const broken = await call(mapManifest, 'data.getPack', { id: 'sde.universe' }, dBroken);
  check('DP-dispatch-unavailable', broken.error?.code === 'unavailable' && broken.error.message === 'data pack unavailable');

  // ---- the bundled pack -------------------------------------------------------------------------------------------------------
  const devCtx: PathCtx = { isPackaged: false, resourcesPath: '/nonexistent/resources', dirname: path.resolve(__dirname), platform: process.platform, env: {}, userData: tmpRoot, testBuild: true };
  const bundled = new DataPacks(bundledDataDir(devCtx));
  const committed = JSON.parse(fs.readFileSync(path.join(bundledDataDir(devCtx), 'sde.universe', 'manifest.json'), 'utf8')) as { version: string };
  check('DP-bundled', (await bundled.info('sde.universe')).version === committed.version);
  const bundledGot = await bundled.get('sde.universe');
  check('DP-bundled-verified', bundledGot.bytes.length === bundledGot.size && bundledGot.bytes.byteOffset === 0 && sha(Buffer.from(bundledGot.bytes)) === bundledGot.sha256);
  const pk: PathCtx = { ...devCtx, isPackaged: true, resourcesPath: path.join(tmpRoot, 'res') };
  check('DP-bundled-packaged-path', bundledDataDir(pk) === path.join(tmpRoot, 'res', 'app-resources', 'data'));

  // ---- no path anywhere -------------------------------------------------------------------------------------------------------
  console.warn = origWarn;
  const seen = JSON.stringify([...messages, ...logLines, mapReply.error ?? null, broken.error ?? null]);
  check('DP-no-path', ![...messages, ...logLines].some(s => s.includes(tmpRoot) || s.includes(TMP_NAME)) && !seen.includes(TMP_NAME));
  check('DP-name-guard', nameLeaks().length === 0, nameLeaks().join(' | '));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  suite.end();
  process.exit();
})().catch(e => { console.warn = origWarn; console.log('FAIL selftest crashed:', String((e as Error)?.message ?? e).replaceAll(tmpRoot, '<tmp>')); process.exit(1); });
