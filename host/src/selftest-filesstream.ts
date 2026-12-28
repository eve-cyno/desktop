// Node-only self-test of the stream save (API 1.13.0: files.beginSave / writeChunk / endSave / abortSave, files.ts): node dist/selftest-filesstream.js
// Real files in a temp folder, fake dialogs. Run it with ELECTRON_RUN_AS_NODE=1 electron under a memory cap (the 100 MB stream).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GestureCredits } from './gesture';
import { FILES_CHUNK_MAX_BYTES, FILES_STREAM_MAX_BYTES, FilesService, pickBegin, pickChunk, pickNone, pickSave } from './files';
import type { FileDialogs, FilesIo, StreamSink } from './files';
import { registerFilesMethods } from './hostapi/filesmethods';
import { Dispatcher } from './hostapi/registry';
import type { CallCtx } from './hostapi/registry';
import { emptyGranted } from './grants';
import type { ManifestV1 } from './manifest';
import { exceedsBytes } from './sizecap';
import { selftest } from './selfcheck';

const suite = selftest('filesstream');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const ID = 'dev.test.stream';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-fstream-'));
let clock = 10_000;
const credits = new GestureCredits(() => clock);
const logs: string[] = [];
let answer: string | null = null;
let shown = 0;
const dialogs: FileDialogs = { async save() { shown++; return answer; }, async open() { return null; } };
let sinkWrap: ((s: StreamSink) => StreamSink) | undefined;
let realIo: FilesIo | undefined;
const io: FilesIo = {
  write: () => Promise.reject(new Error('unused')), read: () => Promise.reject(new Error('unused')),
  async openSink(file) { const s = await realIo!.openSink(file); return sinkWrap ? sinkWrap(s) : s; },
};
const svc = new FilesService({
  dialogs, mainCredits: credits, overlays: { hideAll: () => {}, restoreAll: () => {} }, nameOf: () => 'Stream Test',
  log: l => { logs.push(l); }, io, ioTimeoutMs: 1500,
});
const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return ''; } catch (e) { return String((e as { code?: unknown }).code); } };
const codeSync = (f: () => unknown): string => { try { f(); return ''; } catch (e) { return String((e as { code?: unknown }).code); } };
const gesture = () => { clock += 1001; credits.grant(ID); };
const names = () => fs.readdirSync(dir).sort();
const bytes = (n: number, seed = 1) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };
const P = { suggestedName: 'big.json', extensions: ['json'] };
const open = async (name = 'out.json') => { gesture(); answer = path.join(dir, name); return svc.beginSave(ID, 'main', P); };
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

async function main() {
  // The real sink needs the real openSink: take it from a service built with the default io.
  const probe = new FilesService({ dialogs, mainCredits: credits, overlays: { hideAll: () => {}, restoreAll: () => {} }, nameOf: () => 'x', log: () => {} });
  realIo = (probe as unknown as { io: FilesIo }).io;

  // ---- success: byte-exact, replaces an older target, no temp left --------------------------------------------------------------
  fs.writeFileSync(path.join(dir, 'out.json'), 'OLD');
  check('S-begin', (await open()) === true && svc.busy(ID) && names().length === 2 && names().some(n => n.endsWith('.tmp')) && fs.readFileSync(path.join(dir, 'out.json'), 'utf8') === 'OLD');
  const parts = [bytes(FILES_CHUNK_MAX_BYTES, 1), bytes(1, 2), bytes(777, 3), new Uint8Array(0), bytes(FILES_CHUNK_MAX_BYTES, 4)];
  for (const c of parts) await svc.writeChunk(ID, 'main', { data: c });
  check('S-target-untouched-until-end', fs.readFileSync(path.join(dir, 'out.json'), 'utf8') === 'OLD');
  await svc.endSave(ID, 'main');
  const want = Buffer.concat(parts);
  check('S-byte-exact', same(fs.readFileSync(path.join(dir, 'out.json')), want) && names().join() === 'out.json' && !svc.busy(ID), `${want.length} bytes`);
  check('S-mode-and-no-stream-after-end', (await code(svc.writeChunk(ID, 'main', { data: bytes(1) }))) === 'unavailable' && (await code(svc.endSave(ID, 'main'))) === 'unavailable');

  // ---- the gesture rule, cancel, overlay ----------------------------------------------------------------------------------------
  shown = 0;
  check('S-no-gesture', (await code(svc.beginSave(ID, 'main', P))) === 'not_permitted' && shown === 0);
  gesture(); answer = null;
  check('S-cancel', (await svc.beginSave(ID, 'main', P)) === false && !svc.busy(ID) && names().join() === 'out.json');
  gesture(); answer = path.join(dir, 'x.json');
  check('S-overlay', (await code(svc.beginSave(ID, 'overlay', P))) === 'not_permitted' && names().join() === 'out.json' && credits.has(ID));
  credits.consume(ID);

  // ---- abort ----------------------------------------------------------------------------------------------------------------------
  await open('abort.json');
  await svc.writeChunk(ID, 'main', { data: bytes(100) });
  await svc.abortSave(ID, 'main');
  check('S-abort-removes-temp', names().join() === 'out.json' && !svc.busy(ID));
  check('S-abort-idempotent', (await code(svc.abortSave(ID, 'main'))) === '');
  fs.writeFileSync(path.join(dir, 'keep.json'), 'KEEP');
  await open('keep.json'); await svc.writeChunk(ID, 'main', { data: bytes(10) }); await svc.abortSave(ID, 'main');
  check('S-abort-keeps-existing-target', fs.readFileSync(path.join(dir, 'keep.json'), 'utf8') === 'KEEP' && names().join() === 'keep.json,out.json');

  // ---- one stream per plugin --------------------------------------------------------------------------------------------------------
  await open('one.json');
  gesture(); answer = path.join(dir, 'two.json');
  shown = 0;
  check('S-second-stream-refused', (await code(svc.beginSave(ID, 'main', P))) === 'rate_limited' && shown === 0 && credits.has(ID) && !names().includes('two.json'));
  credits.consume(ID);
  await svc.abortSave(ID, 'main');

  // ---- chunk over 1 MiB refused, stream stays usable ------------------------------------------------------------------------------------
  await open('chunk.json');
  const fat = bytes(FILES_CHUNK_MAX_BYTES + 1);
  check('S-chunk-over-1MiB-refused', codeSync(() => pickChunk({ data: fat })) === 'too_large' && codeSync(() => pickChunk({ data: bytes(FILES_CHUNK_MAX_BYTES) })) === '');
  check('S-chunk-types', codeSync(() => pickChunk({ data: 'abc' })) === 'bad_params' && codeSync(() => pickChunk({ data: new Uint16Array(2) })) === 'bad_params' &&
    codeSync(() => pickChunk({ data: new ArrayBuffer(4) })) === 'bad_params' && codeSync(() => pickChunk({})) === 'bad_params' && codeSync(() => pickChunk(undefined)) === 'bad_params');
  // The view is read at its own offset and length, not the whole buffer behind it.
  const backing = bytes(64, 9);
  const view = pickChunk({ data: backing.subarray(8, 16) }).data;
  check('S-chunk-view', view.byteLength === 8 && view.byteOffset === 8);
  await svc.writeChunk(ID, 'main', { data: view });
  await svc.endSave(ID, 'main');
  check('S-chunk-view-written', same(fs.readFileSync(path.join(dir, 'chunk.json')), backing.subarray(8, 16)));
  check('S-pick-none', codeSync(() => pickNone(undefined)) === '' && codeSync(() => pickNone({})) === '' && codeSync(() => pickNone({ a: 1 })) === 'bad_params');
  check('S-pick-begin', codeSync(() => pickBegin({ suggestedName: 'a.bat' })) === 'bad_params' && codeSync(() => pickBegin({ suggestedName: 'a.csv', extensions: ['csv'] })) === '' && codeSync(() => pickBegin(undefined)) === 'bad_params');

  // ---- concurrent calls: backpressure ---------------------------------------------------------------------------------------------------
  let releaseWrite: () => void = () => {};
  sinkWrap = s => ({ ...s, write: d => new Promise<void>(r => { releaseWrite = () => r(); }).then(() => s.write(d)) });
  await open('bp.json');
  sinkWrap = undefined;
  const w1 = svc.writeChunk(ID, 'main', { data: bytes(10) });
  check('S-backpressure-second-call', (await code(svc.writeChunk(ID, 'main', { data: bytes(10) }))) === 'rate_limited' && (await code(svc.endSave(ID, 'main'))) === 'rate_limited');
  releaseWrite(); await w1;
  await svc.endSave(ID, 'main');
  check('S-backpressure-first-landed', fs.statSync(path.join(dir, 'bp.json')).size === 10);

  // ---- write error (simulated) ------------------------------------------------------------------------------------------------------------
  let writes = 0;
  sinkWrap = s => ({ ...s, write: async d => { if (++writes === 2) { const e = new Error('disk full') as NodeJS.ErrnoException; e.code = 'ENOSPC'; throw e; } return s.write(d); } });
  fs.writeFileSync(path.join(dir, 'err.json'), 'BEFORE');
  await open('err.json');
  sinkWrap = undefined;
  await svc.writeChunk(ID, 'main', { data: bytes(10) });
  const werr = await code(svc.writeChunk(ID, 'main', { data: bytes(10) }));
  check('S-write-error', werr === 'unavailable' && !svc.busy(ID) && fs.readFileSync(path.join(dir, 'err.json'), 'utf8') === 'BEFORE' && !names().some(n => n.endsWith('.tmp')) &&
    logs.some(l => l === 'files: stream write failed (ENOSPC)'), logs.join('|'));
  check('S-write-error-no-detail', !logs.some(l => l.includes('disk full') || l.includes(dir)));
  check('S-after-error-no-stream', (await code(svc.endSave(ID, 'main'))) === 'unavailable');

  // commit failure (rename refused): target as it was, temp gone
  sinkWrap = s => ({ ...s, commit: async () => { await s.discard(); throw Object.assign(new Error('x'), { code: 'EXDEV' }); } });
  fs.writeFileSync(path.join(dir, 'cm.json'), 'BEFORE');
  await open('cm.json');
  sinkWrap = undefined;
  await svc.writeChunk(ID, 'main', { data: bytes(10) });
  check('S-commit-error', (await code(svc.endSave(ID, 'main'))) === 'unavailable' && fs.readFileSync(path.join(dir, 'cm.json'), 'utf8') === 'BEFORE' && !names().some(n => n.endsWith('.tmp')) && !svc.busy(ID));

  // a hung write: unavailable after the IO limit, temp removed
  sinkWrap = s => ({ ...s, write: () => new Promise<void>(() => {}) });
  await open('hang.json');
  sinkWrap = undefined;
  const t0 = Date.now();
  check('S-write-timeout', (await code(svc.writeChunk(ID, 'main', { data: bytes(10) }))) === 'unavailable' && Date.now() - t0 < 5000 && !names().some(n => n.endsWith('.tmp') || n === 'hang.json'));

  // ---- over the total cap ------------------------------------------------------------------------------------------------------------------
  check('S-cap-value', FILES_STREAM_MAX_BYTES === 512 * 1024 * 1024 && FILES_CHUNK_MAX_BYTES === 1024 * 1024);
  fs.writeFileSync(path.join(dir, 'cap.json'), 'BEFORE');
  await open('cap.json');
  // Count 512 MiB without writing 512 MiB of disk: the sink is a counting fake for the middle, the real one holds the temp file.
  const real = (svc as unknown as { streams: Map<string, { total: number }> }).streams.get(ID)!;
  real.total = FILES_STREAM_MAX_BYTES - 5;
  await svc.writeChunk(ID, 'main', { data: bytes(5) });
  check('S-cap-exactly', real.total === FILES_STREAM_MAX_BYTES && svc.busy(ID));
  check('S-cap-over', (await code(svc.writeChunk(ID, 'main', { data: bytes(1) }))) === 'too_large' && !svc.busy(ID) && fs.readFileSync(path.join(dir, 'cap.json'), 'utf8') === 'BEFORE' && !names().some(n => n.endsWith('.tmp')));
  check('S-cap-closed', (await code(svc.endSave(ID, 'main'))) === 'unavailable');

  // ---- teardown mid-stream (plugin stop / reload / page crash all run forget) ------------------------------------------------------------
  await open('td.json');
  await svc.writeChunk(ID, 'main', { data: bytes(100) });
  check('S-teardown-temp-exists', names().some(n => n.endsWith('.tmp')));
  svc.forget(ID);
  await new Promise<void>(r => setTimeout(r, 100));
  check('S-teardown', !svc.busy(ID) && !names().some(n => n.endsWith('.tmp') || n === 'td.json'));
  // a dialog still open when the plugin stops opens no stream
  gesture();
  let pick: (v: string | null) => void = () => {};
  const slow = new FilesService({ dialogs: { save: () => new Promise<string | null>(r => { pick = r; }), open: async () => null }, mainCredits: credits,
    overlays: { hideAll: () => {}, restoreAll: () => {} }, nameOf: () => 'x', log: () => {}, io, ioTimeoutMs: 1500 });
  const pending = slow.beginSave(ID, 'main', P);
  slow.forget(ID);
  pick(path.join(dir, 'late.json'));
  check('S-teardown-during-dialog', (await code(pending)) === 'unavailable' && !slow.busy(ID) && !names().some(n => n.endsWith('.tmp') || n === 'late.json'));

  // ---- dispatch: feature gate, main page, chunk through the dispatcher ----------------------------------------------------------------------
  {
    const d = new Dispatcher();
    registerFilesMethods(d, svc);
    const granted = { ...emptyGranted(), flags: { ...emptyGranted().flags, files: true } };
    const ctx = (g: ReturnType<typeof emptyGranted>, page?: CallCtx['page']): CallCtx => ({
      manifest: { id: ID, contributes: {} } as unknown as ManifestV1, granted: g, cynod: { call: () => Promise.reject(new Error('unused')) }, emit: () => {}, ...(page ? { page } : {}),
    });
    const call = (c: CallCtx, method: string, params: unknown) => d.dispatch(c, { id: 1, method, params });
    const noGrant = await call(ctx(emptyGranted()), 'files.beginSave', P);
    check('S-dispatch-needs-grant', noGrant.error?.code === 'not_permitted');
    gesture(); answer = path.join(dir, 'dp.json');
    const bad = await call(ctx(granted), 'files.beginSave', { suggestedName: '.x' });
    check('S-dispatch-pick-first', bad.error?.code === 'bad_params' && credits.has(ID));
    const b = await call(ctx(granted, { key: 'main' }), 'files.beginSave', P);
    check('S-dispatch-begin', b.result === true);
    const big = await call(ctx(granted), 'files.writeChunk', { data: bytes(FILES_CHUNK_MAX_BYTES + 1) });
    check('S-dispatch-chunk-over-1MiB', big.error?.code === 'too_large' && svc.busy(ID));
    const ov = await call(ctx(granted, { key: 'overlay:3', overlayId: 3 }), 'files.writeChunk', { data: bytes(4) });
    check('S-dispatch-overlay', ov.error?.code === 'not_permitted');
    const w = await call(ctx(granted), 'files.writeChunk', { data: bytes(4) });
    const e = await call(ctx(granted), 'files.endSave', undefined);
    check('S-dispatch-write-end', w.error === undefined && e.error === undefined && fs.statSync(path.join(dir, 'dp.json')).size === 4);
  }

  // ---- The call envelope counts strings in UTF-16 units; the files rules count bytes ------------------------------------
  // A chunk is bytes (a view counts the whole buffer behind it, in bytes), so the envelope is exact for it. A text of 2M '€' is 2M units (under
  // the 2 MiB envelope) but 6 MB as UTF-8: pickSave measures the bytes itself and refuses it.
  check('V4-chunk-envelope-in-bytes', !exceedsBytes({ data: new Uint8Array(FILES_CHUNK_MAX_BYTES) }) && exceedsBytes({ data: new Uint8Array(2 * 1024 * 1024) }) &&
    exceedsBytes({ data: new Uint8Array(new ArrayBuffer(3 * 1024 * 1024), 0, 16) })); // a small view over a big buffer is counted whole
  check('V4-text-in-bytes', !exceedsBytes({ text: '€'.repeat(2_000_000) }) && codeSync(() => pickSave({ suggestedName: 'a.json', text: '€'.repeat(2_000_000) })) === 'too_large');

  // ---- 100 MB through the stream: memory stays flat -------------------------------------------------------------------------------------------
  await open('hundred.bin'.replace('.bin', '.json'));
  const chunk = bytes(FILES_CHUNK_MAX_BYTES, 7);
  global.gc?.();
  const base = process.memoryUsage();
  let peakRss = base.rss, peakAb = base.arrayBuffers;
  const N = 100;
  for (let i = 0; i < N; i++) {
    await svc.writeChunk(ID, 'main', { data: chunk });
    const m = process.memoryUsage();
    if (m.rss > peakRss) peakRss = m.rss;
    if (m.arrayBuffers > peakAb) peakAb = m.arrayBuffers;
  }
  await svc.endSave(ID, 'main');
  const st = fs.statSync(path.join(dir, 'hundred.json'));
  const mib = (n: number) => Math.round(n / 1048576);
  check('S-100MB-size', st.size === N * FILES_CHUNK_MAX_BYTES, `${st.size}`);
  check('S-100MB-flat-memory', peakRss - base.rss < 64 * 1048576 && peakAb - base.arrayBuffers < 16 * 1048576, `rss +${mib(peakRss - base.rss)} MiB, arrayBuffers +${mib(peakAb - base.arrayBuffers)} MiB`);
  check('S-end-clean', !names().some(n => n.endsWith('.tmp')));
}

main().catch(e => { suite.count(false); console.log(`FAIL selftest-filesstream threw: ${String((e as Error)?.stack ?? e)}`); }).then(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  suite.end();
  if (process.exitCode) process.exit();
});
