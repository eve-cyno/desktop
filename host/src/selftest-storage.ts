// Node-only self-test of per-plugin storage (no Electron): node dist/selftest-storage.js
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PluginStorage, WRITE_DELAY_MS, disposeStorage, flushAll, forgetStorage, onFlushAll, onStorageQuarantined, storageFor } from './storage';
import { storageDamagedNotice, storageDamagedPoster } from './hostnotices';
import type { StorageIO } from './storage';
import { emptyGranted } from './grants';
import type { ManifestV1 } from './manifest';
import { checkJson, jsonWidth } from './jsonvalue';
import { selftest } from './selfcheck';

const suite = selftest('storage');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const codeOf = (fn: () => unknown): string => { try { fn(); return 'ok'; } catch (e) { return (e as { code?: string }).code ?? 'uncoded'; } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-'));
const mf = (id: string): ManifestV1 => ({ id } as unknown as ManifestV1);
const grant = (storageMB: number) => ({ ...emptyGranted(), storageMB });
const fileOf = (id: string) => path.join(root, 'plugins', id, 'storage.json');
let n = 0;
const fresh = (quota = 1024 * 1024, io: StorageIO = {}) => new PluginStorage(path.join(root, `s${n++}`, 'storage.json'), quota, io);
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

{ // ST-roundtrip
  const s = fresh();
  s.set('a', { x: [1, 'two', null, true] });
  s.set('b:c.d_e-f', 'v');
  check('ST-roundtrip', JSON.stringify(s.get('a')) === '{"x":[1,"two",null,true]}' && s.get('b:c.d_e-f') === 'v' && s.get('missing') === null &&
    s.keys().sort().join() === 'a,b:c.d_e-f' && s.delete('a') === true && s.delete('a') === false && s.keys().join() === 'b:c.d_e-f');
  s.flush();
  const again = new PluginStorage((s as unknown as { file: string }).file, 1024 * 1024);
  check('ST-persist', again.get('b:c.d_e-f') === 'v' && again.get('a') === null);
  const o = { k: 1 }; s.set('o', o); o.k = 2;
  check('ST-no-alias', JSON.stringify(s.get('o')) === '{"k":1}');
}

{ // ST-json-rules: the shared JSON rules (jsonvalue.ts): no own __proto__, no holes, plain objects only, depth and size
  const s = fresh();
  const hole = [1, , 3]; // eslint-disable-line no-sparse-arrays
  check('ST-json-proto-key', codeOf(() => s.set('p', JSON.parse('{"__proto__":{"x":1}}'))) === 'bad_params' && codeOf(() => s.set('p', JSON.parse('{"a":{"__proto__":1}}'))) === 'bad_params');
  check('ST-json-hole', codeOf(() => s.set('h', hole)) === 'bad_params');
  check('ST-json-not-plain', ['d', 'm', 'f', 'u'].every((k, i) => codeOf(() => s.set(k, [new Date(), new Map(), () => 1, undefined][i])) === 'bad_params') && codeOf(() => s.set('n', NaN)) === 'bad_params' && codeOf(() => s.set('b', 1n)) === 'bad_params');
  let deep: unknown = 1;
  for (let i = 0; i < 70; i++) deep = [deep];
  check('ST-json-deep', codeOf(() => s.set('deep', deep)) === 'bad_params');
  const nulls = Object.assign(Object.create(null), { a: 1 });
  check('ST-json-null-proto-ok', codeOf(() => s.set('np', nulls)) === 'ok' && s.get('np') !== null);
  check('ST-json-size-first', codeOf(() => s.set('big', 'x'.repeat(1024 * 1024 + 1))) === 'too_large' && codeOf(() => s.set('big', new Array(5_000_000).fill(0))) === 'too_large' && s.get('big') === null);
}

{ // ST-key
  const s = fresh();
  check('ST-key', codeOf(() => s.set('../x', 1)) === 'bad_params' && codeOf(() => s.get('a'.repeat(129))) === 'bad_params' &&
    codeOf(() => s.set('', 1)) === 'bad_params' && codeOf(() => s.delete('a b')) === 'bad_params' && codeOf(() => s.set('a'.repeat(128), 1)) === 'ok');
  check('ST-key-reserved', codeOf(() => s.set('__settings', 1)) === 'bad_params' && codeOf(() => s.get('__settings')) === 'bad_params');
}

{ // ST-quota
  const s = fresh(1024);
  s.set('k', 'small');
  check('ST-quota', codeOf(() => s.set('k', 'x'.repeat(2048))) === 'too_large' && s.get('k') === 'small' && s.keys().join() === 'k' &&
    (s.flush(), fs.readFileSync((s as unknown as { file: string }).file, 'utf8')) === '{"k":"small"}');
  const wide = fresh(20); // 3 bytes of UTF-8 per char: bytes, not characters
  check('ST-quota-bytes', codeOf(() => wide.set('k', '€'.repeat(7))) === 'too_large' && codeOf(() => wide.set('k', '€'.repeat(3))) === 'ok');
}

{ // ST-isolation
  const a = storageFor(root, mf('dev.test.alpha'), grant(1));
  const b = storageFor(root, mf('dev.test.beta'), grant(1));
  a.set('only-a', 1);
  a.flush();
  check('ST-isolation', b.get('only-a') === null && b.keys().length === 0 && a.keys().join() === 'only-a' && storageFor(root, mf('dev.test.alpha'), grant(1)) === a &&
    fs.existsSync(fileOf('dev.test.alpha')) && !fs.existsSync(fileOf('dev.test.beta')));
  const chunk = 'x'.repeat(600_000);
  check('ST-quota-from-grant', codeOf(() => a.set('b1', chunk)) === 'ok' && codeOf(() => a.set('b2', chunk)) === 'too_large' && storageFor(root, mf('dev.test.alpha'), grant(2)) === a && codeOf(() => a.set('b2', chunk)) === 'ok');
  const gm = storageFor(root, mf('dev.test.gamma'), grant(0));
  check('ST-quota-default', [0, 1, 2, 3].every(i => codeOf(() => gm.set(`k${i}`, 'x'.repeat(1_000_000))) === 'ok') && codeOf(() => gm.set('k4', 'x'.repeat(1_000_000))) === 'ok' && codeOf(() => gm.set('k5', 'x'.repeat(500_000))) === 'too_large');
  check('ST-bad-id', ['../evil', 'Dev.Test.x', 'dev.test', 'a/b.c.d', ''].every(id => codeOf(() => storageFor(root, mf(id), grant(1))) === 'bad_params'));
}

{ // ST-corrupt
  const f = fileOf('dev.test.corrupt');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{"a": "half');
  const s = storageFor(root, mf('dev.test.corrupt'), grant(1));
  check('ST-corrupt', s.keys().length === 0 && s.get('a') === null && fs.readdirSync(path.dirname(f)).some(x => x.startsWith('storage.json.corrupt-')));
  s.set('fresh', 1);
  s.flush();
  check('ST-corrupt recovers', JSON.parse(fs.readFileSync(f, 'utf8')).fresh === 1);
  const g = fileOf('dev.test.notobject');
  fs.mkdirSync(path.dirname(g), { recursive: true });
  fs.writeFileSync(g, '[1,2]');
  const t = storageFor(root, mf('dev.test.notobject'), grant(1));
  check('ST-corrupt shape', t.keys().length === 0 && fs.readdirSync(path.dirname(g)).some(x => x.startsWith('storage.json.corrupt-')));
}

{ // ST-nonjson
  const s = fresh();
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  check('ST-nonjson', ['fn', 'big', 'nested', 'undef', 'nan', 'sym', 'date', 'cycle'].every(k => codeOf(() => s.set('k', ({
    fn: () => 1, big: BigInt(1), nested: { a: [{ f() { return 1; } }] }, undef: undefined, nan: NaN, sym: Symbol('x'), date: new Date(), cycle: cyc,
  } as Record<string, unknown>)[k])) === 'bad_params') && s.keys().length === 0);
}

{ // ST-internal: hidden from the plugin, counted by the quota
  const s = fresh(200);
  s.setInternal('__settings', { theme: 'dark' });
  s.set('k', 1);
  check('ST-internal', s.keys().join() === 'k' && JSON.stringify(s.getInternal('__settings')) === '{"theme":"dark"}' && s.usage() === '{"k":1}'.length &&
    codeOf(() => s.setInternal('k', 1)) === 'bad_params' && codeOf(() => s.getInternal('k')) === 'bad_params');
  check('ST-internal-quota', codeOf(() => s.setInternal('__big', 'x'.repeat(300))) === 'too_large' && codeOf(() => s.set('p', 'x'.repeat(190))) === 'too_large');
}

async function later() {
  { // ST-coalesce: 100 sets inside the window are one file write; a later set is another
    const writes: string[] = [];
    const s = fresh(1024 * 1024, { write: (f, d) => { writes.push(d); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d); } });
    for (let i = 0; i < 100; i++) s.set(`k${i % 10}`, i);
    check('ST-coalesce pending', writes.length === 0);
    await sleep(WRITE_DELAY_MS + 150);
    check('ST-coalesce', writes.length === 1 && JSON.parse(writes[0]).k9 === 99, String(writes.length));
    s.set('late', 1); s.flush(); s.flush();
    check('ST-flush', writes.length === 2 && JSON.parse(writes[1]).late === 1);
    await sleep(WRITE_DELAY_MS + 100);
    check('ST-flush cancels timer', writes.length === 2);
  }

  { // ST-forget: forgetStorage flushes, then the next storageFor reads the file
    const m = mf('dev.test.forget');
    storageFor(root, m, grant(1)).set('x', 'y');
    forgetStorage(root, 'dev.test.forget');
    check('ST-forget', JSON.parse(fs.readFileSync(fileOf('dev.test.forget'), 'utf8')).x === 'y' && storageFor(root, m, grant(1)).get('x') === 'y');
    storageFor(root, m, grant(1)).set('z', 1);
    flushAll();
    check('ST-flushAll', JSON.parse(fs.readFileSync(fileOf('dev.test.forget'), 'utf8')).z === 1);
    // a host service that buffers a change for a store writes it first (and a throwing hook does not stop the stores)
    onFlushAll(() => { throw new Error('hook'); });
    onFlushAll(() => storageFor(root, m, grant(1)).set('hooked', 7));
    flushAll();
    check('ST-flushAll-hook', JSON.parse(fs.readFileSync(fileOf('dev.test.forget'), 'utf8')).hooked === 7);
    forgetStorage(root, '../bad'); // never throws
  }

  { // ST-forget-failed: a failed flush keeps the instance, so no second instance can overwrite it with an older snapshot
    const m = mf('dev.test.ffail');
    const dir = path.dirname(fileOf('dev.test.ffail'));
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.writeFileSync(dir, 'a file where the directory should be'); // the write fails (ENOTDIR / EEXIST)
    const a = storageFor(root, m, grant(1));
    a.set('a', 1);
    const w = console.warn; console.warn = () => {};
    forgetStorage(root, 'dev.test.ffail');
    console.warn = w;
    const b = storageFor(root, m, grant(1));
    check('ST-forget-failed', b === a && b.get('a') === 1 && codeOf(() => b.set('a', 2)) === 'unavailable');
    fs.rmSync(dir);
    forgetStorage(root, 'dev.test.ffail'); // the disk works again: flushed, then evicted
    const c = storageFor(root, m, grant(1));
    check('ST-forget-failed recovers', c !== a && c.get('a') === 1 && JSON.parse(fs.readFileSync(fileOf('dev.test.ffail'), 'utf8')).a === 1);
  }

  { // ST-flush-failing: after a failed write set/delete/setInternal are unavailable (reads still work) until a retry succeeds
    let failWrites = true;
    const writes: string[] = [];
    const timers: (() => void)[] = [];
    const s = fresh(1024 * 1024, {
      write: (_f, d) => { if (failWrites) throw Object.assign(new Error('disk'), { code: 'EIO' }); writes.push(d); },
      setTimer: fn => { timers.push(fn); return timers.length; }, clearTimer: () => {},
    });
    const w = console.warn; console.warn = () => {};
    s.set('a', 1);
    timers.shift()!(); // the coalesced flush fails
    check('ST-flush-failing', codeOf(() => s.set('b', 2)) === 'unavailable' && codeOf(() => s.delete('a')) === 'unavailable' &&
      codeOf(() => s.setInternal('__x', 1)) === 'unavailable' && s.get('a') === 1 && s.keys().join() === 'a' && timers.length === 1);
    failWrites = false;
    timers.shift()!(); // the retry succeeds
    console.warn = w;
    check('ST-flush-failing recovers', writes.length === 1 && writes[0] === '{"a":1}' && codeOf(() => s.set('b', 2)) === 'ok' && s.delete('a') === true);
  }

  { // ST-dispose: a removed plugin's store never writes again, not from the coalesced timer, the retry timer or a flush
    const writes: string[] = [];
    const timers = new Map<number, () => void>();
    let h = 0, failWrites = false;
    const io: StorageIO = {
      write: (_f, d) => { if (failWrites) throw Object.assign(new Error('disk'), { code: 'EIO' }); writes.push(d); },
      setTimer: fn => { timers.set(++h, fn); return h; }, clearTimer: t => { timers.delete(t as number); },
    };
    const a = fresh(1024 * 1024, io);
    a.set('k', 1);
    a.dispose(); // the pending coalesced write is cancelled, not run
    const left = timers.size;
    a.flush();
    check('ST-dispose pending write', left === 0 && writes.length === 0 && codeOf(() => a.set('k', 2)) === 'unavailable' && codeOf(() => a.delete('k')) === 'unavailable' && a.get('k') === 1);
    const b = fresh(1024 * 1024, io);
    b.set('k', 1);
    const w = console.warn; console.warn = () => {};
    failWrites = true;
    const [k0, fn0] = [...timers][0]!; timers.delete(k0); fn0(); // the write fails: a retry timer is pending
    console.warn = w;
    const retry = timers.size;
    b.dispose();
    failWrites = false;
    check('ST-dispose retry timer', retry === 1 && timers.size === 0 && writes.length === 0 && b.flush() === true && writes.length === 0);
    // flush first, then dispose: the final state is on disk and nothing is written afterwards (real files)
    const f1 = path.join(root, 'gone1', 'storage.json');
    const c = new PluginStorage(f1, 1024 * 1024);
    c.set('k', 'v'); c.flush(); c.dispose(); fs.rmSync(path.dirname(f1), { recursive: true });
    await sleep(WRITE_DELAY_MS + 150);
    check('ST-dispose keeps the dir removed', !fs.existsSync(path.dirname(f1)));
    // the cached instance: disposeStorage drops it, a later storageFor makes a new one that works
    const m = mf('dev.test.disp');
    const x = storageFor(root, m, grant(1));
    x.set('a', 1);
    disposeStorage(root, m.id);
    fs.rmSync(path.dirname(fileOf(m.id)), { recursive: true, force: true });
    await sleep(WRITE_DELAY_MS + 150);
    check('ST-dispose cache', !fs.existsSync(path.dirname(fileOf(m.id))) && codeOf(() => x.set('a', 2)) === 'unavailable' && storageFor(root, m, grant(1)) !== x);
    disposeStorage(root, m.id);
  }

  { // ST-value-cap: 1 MiB per value, refused before the quota is looked at
    const s = fresh(20 * 1024 * 1024);
    check('ST-value-cap', codeOf(() => s.set('k', 'x'.repeat(1024 * 1024))) === 'too_large' && codeOf(() => s.set('k', 'x'.repeat(1024 * 1024 - 2))) === 'ok');
    check('ST-neg-zero', JSON.stringify(s.get('k')) !== undefined && (s.set('z', -0), Object.is(s.get('z'), 0)));
  }

  { // ST-accounting: running totals equal the real file size after a mix of sets, overwrites and deletes
    const s = fresh(1024 * 1024);
    s.set('a', 'x'.repeat(100)); s.set('b', { n: [1, 2, 3], s: '\u20ac\u00e9' }); s.setInternal('__i', 'v'); s.set('a', 'short'); s.delete('b'); s.set('c', 'z');
    s.flush();
    const f = (s as unknown as { file: string }).file;
    const own = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(f, 'utf8'))).filter(([k]) => !k.startsWith('__'))));
    check('ST-accounting', s.usage() === Buffer.byteLength(own) && fs.statSync(f).size === Buffer.byteLength(fs.readFileSync(f, 'utf8')), `${s.usage()} vs ${Buffer.byteLength(own)}`);
    // the quota is exact: a file of exactly the quota is fine, one byte more is not
    const exact = fresh(Buffer.byteLength('{"k":"vv"}'));
    check('ST-quota-exact', codeOf(() => exact.set('k', 'vv')) === 'ok' && codeOf(() => exact.set('k2', 1)) === 'too_large');
  }

  { // ST-busy: a locked file is "unavailable", never an empty store; the result is cached for a second
    const f = path.join(root, 'busy', 'storage.json');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{"keep":1}');
    let reads = 0, slept = 0, clock = 1000, locked = true;
    const read = {
      win32: true, sleep: () => { slept++; },
      readFileSync: (file: string, enc: 'utf8') => {
        reads++;
        if (locked) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return fs.readFileSync(file, enc);
      },
    };
    const s = new PluginStorage(f, 1024 * 1024, { read, now: () => clock });
    const first = codeOf(() => s.get('keep'));
    const readsAfterFirst = reads, sleptAfterFirst = slept;
    const second = codeOf(() => s.set('x', 1));
    check('ST-busy', first === 'unavailable' && second === 'unavailable' && readsAfterFirst === 10 && sleptAfterFirst === 9 && reads === 10 && slept === 9 &&
      fs.readFileSync(f, 'utf8') === '{"keep":1}' && fs.readdirSync(path.dirname(f)).length === 1, `reads=${reads} slept=${slept}`);
    locked = false; clock += 1001;
    check('ST-busy recovers', s.get('keep') === 1);
  }

  { // ST-badkeys: keys that are neither plugin keys nor internal keys are dropped on load, and the file is rewritten
    const f = path.join(root, 'badkeys', 'storage.json');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ good: 1, '../evil': 2, 'a b': 3, __settings: { t: 1 }, ['k'.repeat(129)]: 4 }));
    const warns: string[] = [];
    const w = console.warn; console.warn = (...a: unknown[]) => { warns.push(a.join(' ')); };
    const s = new PluginStorage(f, 1024 * 1024);
    const keys = s.keys().join();
    console.warn = w;
    s.flush();
    check('ST-badkeys', keys === 'good' && JSON.stringify(s.getInternal('__settings')) === '{"t":1}' && Object.keys(JSON.parse(fs.readFileSync(f, 'utf8'))).sort().join() === '__settings,good' &&
      warns.length === 1 && warns[0].includes('3') && !warns.join().includes('evil'), warns.join());
  }

  { // ST-perf-set: a small set into a full 5 MiB store costs no re-serialise (the coalesced flush is not part of it)
    const s = fresh(5 * 1024 * 1024, { write: () => {} });
    for (let i = 0; i < 5; i++) s.set(`big${i}`, 'x'.repeat(1_000_000));
    const ms: number[] = [];
    for (let i = 0; i < 21; i++) { const t0 = process.hrtime.bigint(); s.set('small', i); ms.push(Number(process.hrtime.bigint() - t0) / 1e6); }
    ms.sort((a, b) => a - b);
    console.log(`ST-perf-set median ${ms[10].toFixed(3)} ms, max ${ms[20].toFixed(3)} ms`);
    check('ST-perf-set', ms[10] < 2 && s.usage() > 5_000_000);
  }
}

{ // J-width-exact / J-early-exit / J-control-cheap: the exact escaped-UTF-8 width counter
  const table: unknown[] = ['', '"\\', '\u0001\b\t\n\f\r\u001f\u007f', 'é€😀', '\ud800', 'a\udc00b', '\u2028',
    -0, 1e21, 5e-324, 0.1, [undefined, () => 1, null], { a: undefined, b: 1, 'k"': [true, false] }, [[[{ x: 'y' }]]]];
  const bad = table.filter(v => jsonWidth(v, 1e9) !== Buffer.byteLength(JSON.stringify(v), 'utf8')).map(v => String(JSON.stringify(v)));
  check('J-width-exact', bad.length === 0, bad.join('|'));
  check('J-early-exit', jsonWidth('\u0001'.repeat(10 * 2 ** 20), 2 ** 20) === 2 ** 20 + 1);
  const ctl = '\u0001'.repeat(2 * 2 ** 20);
  const t0 = Date.now();
  let all = true;
  for (let i = 0; i < 100; i++) { const r = checkJson(ctl, 2 ** 20); if (r.ok || r.reason !== 'too_large') all = false; }
  const ms = Date.now() - t0;
  check('J-control-cheap', all && ms < 500, `${ms} ms`);
}

{ // ST-nodes-1mib / ST-deep-65: every value within 1 MiB passes the node rule; depth stays capped
  const s = fresh(2 * 1024 * 1024);
  let code = 'ok';
  try { s.set('k', new Array(524287).fill(0)); } catch (e) { code = (e as { code?: string }).code ?? 'uncoded'; }
  const back = s.get('k') as number[] | null;
  check('ST-nodes-1mib', code === 'ok' && back !== null && back.length === 524287, code);
  let deep: unknown = 1;
  for (let i = 0; i < 65; i++) deep = [deep];
  check('ST-deep-65', codeOf(() => s.set('deep', deep)) === 'bad_params');
  let ok64: unknown = 1;
  for (let i = 0; i < 64; i++) ok64 = [ok64];
  check('ST-deep-64', codeOf(() => s.set('deep64', ok64)) === 'ok');
  const t1 = Date.now();
  const views = codeOf(() => s.set('u8', new Uint8Array(2 * 2 ** 20))), box = codeOf(() => s.set('box', new String('x')));
  check('J-typed-array-refused', views === 'bad_params' && box === 'bad_params' && Date.now() - t1 < 200, `${views} ${box} ${Date.now() - t1} ms`);
}

{ // ST-snapshot-replace-all (the permission wipe): everything readable, a subset written back at once, quota sums follow
  const s = fresh(1024 * 1024);
  s.set('layout', { a: 1 });
  s.setInternal('__settings', { t: 1 });
  s.setInternal('__overlays', [['k1', 1]]);
  const snap = s.snapshot();
  check('ST-snapshot', Object.keys(snap).sort().join() === '__overlays,__settings,layout' && JSON.stringify(snap.__settings) === '{"t":1}');
  s.replaceAll({ __settings: snap.__settings, __overlays: [['k1', 1]] });
  const file = (s as unknown as { file: string }).file;
  check('ST-replace-all', s.keys().length === 0 && s.get('layout') === null && JSON.stringify(s.getInternal('__settings')) === '{"t":1}' && JSON.parse(fs.readFileSync(file, 'utf8')).layout === undefined, 'written at once');
  s.set('again', 1);
  check('ST-replace-all-usable', s.get('again') === 1 && s.usage() > 0);
}

{ // ST-delete-internal: removes a host-internal key, frees its quota bytes, leaves plugin keys alone
  const s = fresh(Buffer.byteLength('{"k":1,"__m":"xxxx"}'));
  s.set('k', 1);
  s.setInternal('__m', 'xxxx');
  const full = codeOf(() => s.set('k2', 2));
  const removed = s.deleteInternal('__m');
  const again = s.deleteInternal('__m');
  const fits = codeOf(() => s.set('k2', 2));
  check('ST-delete-internal', full === 'too_large' && removed === true && again === false && s.getInternal('__m') === null &&
    fits === 'ok' && s.get('k') === 1 && s.keys().sort().join() === 'k,k2', `${full} ${removed} ${again} ${fits}`);
  check('ST-delete-internal-plugin-key-refused', codeOf(() => s.deleteInternal('k')) === 'bad_params' && s.get('k') === 1);
}

{ // ST-take-quarantined: true exactly once after a corrupt file; false for a missing file and for a busy read
  const corrupt = path.join(root, 'tq-corrupt', 'storage.json');
  fs.mkdirSync(path.dirname(corrupt), { recursive: true });
  fs.writeFileSync(corrupt, '{not json');
  const q = new PluginStorage(corrupt, 1024 * 1024);
  const before = q.takeQuarantined(); // nothing is read before the first access
  q.getInternal('__settings');
  const first = q.takeQuarantined(), second = q.takeQuarantined();
  check('ST-take-quarantined', before === false && first === true && second === false, `${before} ${first} ${second}`);
  const missing = new PluginStorage(path.join(root, 'tq-missing', 'storage.json'), 1024 * 1024);
  missing.getInternal('__settings');
  check('ST-take-quarantined-missing', missing.takeQuarantined() === false);
  const busyFile = path.join(root, 'tq-busy', 'storage.json');
  fs.mkdirSync(path.dirname(busyFile), { recursive: true });
  fs.writeFileSync(busyFile, '{not json');
  const busy = new PluginStorage(busyFile, 1024 * 1024, {
    now: () => 0, read: { win32: true, sleep: () => {}, readFileSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } },
  });
  check('ST-take-quarantined-busy', codeOf(() => busy.getInternal('__settings')) === 'unavailable' && busy.takeQuarantined() === false &&
    fs.readFileSync(busyFile, 'utf8') === '{not json');
}

{ // ST-quarantine-hook: a quarantined plugin store tells the host, which posts one notice per plugin per session
  const calls: [string, string | undefined][] = [];
  onStorageQuarantined((id, kept) => calls.push([id, kept]));
  const posted: { title: string; body: string }[] = [];
  const sources: unknown[] = [];
  onStorageQuarantined(storageDamagedPoster(id => (id === 'dev.test.qhook' ? { name: 'Industry' } : undefined), (src, n) => { sources.push(src); posted.push({ title: n.title, body: n.body }); }));
  const id = 'dev.test.qhook', m = mf(id), f = fileOf(id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{"broken": ');
  const s = storageFor(root, m, grant(1));
  check('ST-quarantine-hook quiet before a read', calls.length === 0);
  s.get('a');
  s.get('b'); // loaded once: no second call
  const mine = calls.filter(c => c[0] === id);
  const kept = mine[0]?.[1] ?? '';
  check('ST-quarantine-hook', mine.length === 1 && /^storage\.json\.corrupt-\d+(-\d+)?$/.test(kept) && fs.existsSync(path.join(path.dirname(f), kept)),
    JSON.stringify(mine));
  check('ST-quarantine-hook take-quarantined', s.takeQuarantined() === true && s.takeQuarantined() === false);
  const want = { title: "Industry's saved data was damaged and set aside", body: `The old file is kept as ${kept} in its folder. Industry started with empty saved data.` };
  check('ST-quarantine-notice', posted.length === 1 && JSON.stringify(posted[0]) === JSON.stringify(want), JSON.stringify(posted));
  check('ST-quarantine-notice no path', posted.every(n => !`${n.title} ${n.body}`.includes(root) && !/[\\/]/.test(`${n.title} ${n.body}`)));
  // A second open in the same session (the plugin was unloaded and its file is damaged again): the hook fires again, the notice does not.
  forgetStorage(root, id);
  fs.writeFileSync(f, '[not an object]');
  storageFor(root, m, grant(1)).get('a');
  check('ST-quarantine-notice once per session', calls.filter(c => c[0] === id).length === 2 && posted.length === 1, `${posted.length}`);
  // A missing file is a fresh install, not a quarantine: no hook, no notice.
  storageFor(root, mf('dev.test.qfresh'), grant(1)).get('a');
  check('ST-quarantine-hook missing file', !calls.some(c => c[0] === 'dev.test.qfresh') && posted.length === 1);
  // A file the host could not move aside: the notice says so and names no file.
  const lost = storageDamagedNotice('Industry', undefined);
  check('ST-quarantine-notice not kept', lost.title === "Industry's saved data was damaged" && !/corrupt|[\\/]/.test(lost.body) &&
    lost.body === 'It could not be set aside, so Industry started with empty saved data and will replace it on its next save.', JSON.stringify(lost));
  // The name is shortened like every notice's; a path handed in by mistake is cut to its file name.
  const long = storageDamagedNotice('A very long plugin name that goes on and on', '/home/someone/x/storage.json.corrupt-1');
  check('ST-quarantine-notice short name', long.title.startsWith('A very long plugin name…') && long.body === 'The old file is kept as storage.json.corrupt-1 in its folder. A very long plugin name… started with empty saved data.', JSON.stringify(long));
  // The poster: one notice per plugin per session, display name used, "A plugin" for an unknown id, both cases, host source and attention severity.
  {
    const got: { src: unknown; n: { title: string; body: string; severity: string } }[] = [];
    const poster = storageDamagedPoster(pid => (pid === 'p.one' ? { name: 'Industry' } : undefined), (src, n) => { got.push({ src, n }); });
    poster('p.one', 'storage.json.corrupt-5'); poster('p.one', undefined); poster('p.two', undefined); poster('p.two', 'storage.json.corrupt-6');
    check('ST-quarantine-poster once per plugin', got.length === 2, `${got.length}`);
    check('ST-quarantine-poster kept', JSON.stringify(got[0]?.n) === JSON.stringify({ title: "Industry's saved data was damaged and set aside",
      body: 'The old file is kept as storage.json.corrupt-5 in its folder. Industry started with empty saved data.', severity: 'attention' }), JSON.stringify(got[0]));
    check('ST-quarantine-poster not kept', JSON.stringify(got[1]?.n) === JSON.stringify({ title: "A plugin's saved data was damaged",
      body: 'It could not be set aside, so A plugin started with empty saved data and will replace it on its next save.', severity: 'attention' }), JSON.stringify(got[1]));
    check('ST-quarantine-poster source', got.every(g => JSON.stringify(g.src) === '{"kind":"host"}'));
  }
  // A hook that throws does not stop the store from loading, nor the hooks registered after it.
  const after: string[] = [];
  onStorageQuarantined(() => { throw new Error('hook failed'); });
  onStorageQuarantined(id => { after.push(id); });
  const g = fileOf('dev.test.qthrow');
  fs.mkdirSync(path.dirname(g), { recursive: true });
  fs.writeFileSync(g, '{');
  check('ST-quarantine-hook throws', codeOf(() => storageFor(root, mf('dev.test.qthrow'), grant(1)).get('a')) === 'ok' && calls.some(c => c[0] === 'dev.test.qthrow') && after.includes('dev.test.qthrow'), after.join());
  // The real fallback: the damaged file cannot be moved (its folder is read-only), the hook gets kept === undefined and the store still starts empty.
  {
    const fid = 'dev.test.qfail', ff = fileOf(fid), fdir = path.dirname(ff);
    fs.mkdirSync(fdir, { recursive: true });
    fs.writeFileSync(ff, '{ broken');
    fs.chmodSync(fdir, 0o555);
    const w = console.warn;
    let val: string;
    try {
      console.warn = () => {};
      val = codeOf(() => storageFor(root, mf(fid), grant(1)).get('a'));
    } finally {
      console.warn = w;
      fs.chmodSync(fdir, 0o755);
    }
    const mineF = calls.filter(c => c[0] === fid);
    const moved = fs.readdirSync(fdir).some(x => x.includes('.corrupt-'));
    if (moved) {
      // The rename went through, so the folder was not read-only. On Linux a normal user must be blocked; only root (or a non-Linux host) may skip.
      const normalLinuxUser = process.platform === 'linux' && process.getuid?.() !== 0;
      if (normalLinuxUser) check('ST-quarantine-fallback', false, 'the read-only folder did not stop the rename for a normal user');
      else check('ST-quarantine-fallback (skipped: running as root, the folder cannot be made read-only)', val === 'ok' && mineF.length === 1 && typeof mineF[0][1] === 'string', JSON.stringify(mineF));
    }
    else check('ST-quarantine-fallback', val === 'ok' && mineF.length === 1 && mineF[0][1] === undefined && fs.readFileSync(ff, 'utf8') === '{ broken', JSON.stringify(mineF));
  }
}

later().then(() => {
  flushAll();
  fs.rmSync(root, { recursive: true, force: true });
  suite.end();
});
