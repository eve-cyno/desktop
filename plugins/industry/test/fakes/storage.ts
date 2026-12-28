// A fake of the host's plugin storage (`eveCyno.storage`), mirroring host/src/storage.ts and host/src/jsonvalue.ts at the
// desktop commit this plugin builds on. Every rule cites the host line it copies; when the host changes, this file follows it.
// Switches for tests: `failWrites` (the host's `failing` state), `busy` (a locked file), `corruptFile()` (a quarantined file),
// and a call log so a test can tell whether a call reached the host at all.
import type { StorageNamespace } from '@eve-cyno/plugin-api';

// host/src/storage.ts:26 KEY_RE (its :27 INTERNAL_RE names host-internal keys, which a plugin never reaches).
export const KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
// host/src/storage.ts:28-29: the regex allows `_`, so the reserved `__` prefix is refused separately.
const isPluginKey = (k: string): boolean => KEY_RE.test(k) && !k.startsWith('__');
// host/src/storage.ts:31-32: a value is at most 1 MiB as JSON.
const MiB = 1024 * 1024;
export const MAX_VALUE_BYTES = MiB;
// host/src/jsonvalue.ts:9: every node lies at most 64 levels below the root.
export const MAX_JSON_DEPTH = 64;

const enc = new TextEncoder();
const bytes = (s: string): number => enc.encode(s).length; // host/src/storage.ts:37 (Buffer.byteLength utf8)

export type HostCode = 'bad_params' | 'too_large' | 'unavailable';
// host/src/errors.ts:14-17 `coded`: an Error with a `code`; the plugin sees {code, message} (packages/plugin-api/src/index.ts:14-16).
const coded = (code: HostCode, message: string): Error & { code: HostCode } => Object.assign(new Error(message), { code });

// host/src/jsonvalue.ts:11-37 walk: null, booleans, finite numbers, strings, arrays without holes and plain objects
// (Object.prototype or null prototype) without an own `__proto__` key, at most MAX_JSON_DEPTH deep.
function walk(root: unknown): 'ok' | 'not_json' | 'too_deep' {
  const go = (x: unknown, depth: number): 'ok' | 'not_json' | 'too_deep' => {
    if (depth > MAX_JSON_DEPTH) return 'too_deep';                                     // jsonvalue.ts:14
    if (x === null || typeof x === 'string' || typeof x === 'boolean') return 'ok';    // jsonvalue.ts:16
    if (typeof x === 'number') return Number.isFinite(x) ? 'ok' : 'not_json';          // jsonvalue.ts:17
    if (Array.isArray(x)) {
      for (let i = 0; i < x.length; i++) {
        if (!(i in x)) return 'not_json';                                              // jsonvalue.ts:20 (a hole)
        const r = go(x[i], depth + 1);
        if (r !== 'ok') return r;
      }
      return 'ok';
    }
    if (typeof x !== 'object') return 'not_json';                                      // jsonvalue.ts:26
    const proto = Object.getPrototypeOf(x);
    if (proto !== Object.prototype && proto !== null) return 'not_json';               // jsonvalue.ts:27-28
    if (Object.hasOwn(x, '__proto__')) return 'not_json';                              // jsonvalue.ts:29
    for (const v of Object.values(x)) {
      const r = go(v, depth + 1);
      if (r !== 'ok') return r;
    }
    return 'ok';
  };
  return go(root, 0);
}

// host/src/jsonvalue.ts:107-123 checkJson, simplified only in how the size is found (the host counts it before serialising, with
// an early exit; the result is the same for every value a test builds): too large → the walk tells a deep value from a big one
// (:111-115); a value JSON.stringify refuses or turns into undefined is not JSON (:117-118); then the walk (:121-122).
function checkJson(value: unknown): { ok: true; text: string; bytes: number } | { ok: false; reason: 'not_json' | 'too_large' | 'too_deep' } {
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch {
    const w = walk(value); // a cycle: the host's size count runs past the cap and its walk answers too_deep (:111-115)
    return { ok: false, reason: w === 'ok' ? 'not_json' : w };
  }
  if (text === undefined) return { ok: false, reason: 'not_json' };
  const n = bytes(text);
  if (n > MAX_VALUE_BYTES) return { ok: false, reason: walk(value) === 'too_deep' ? 'too_deep' : 'too_large' };
  const r = walk(value);
  return r === 'ok' ? { ok: true, text, bytes: n } : { ok: false, reason: r };
}

type Entry = { text: string; size: number; own: boolean }; // host/src/storage.ts:48: size is the bytes of "key":value

export type FakeStorageOptions = {
  /** `permissions.storage.quotaMB`; the host multiplies by MiB (host/src/storage.ts:241). Default 20, the Industry manifest. */
  quotaMB?: number;
  /** The host's own data for this plugin, kept under the internal key `__settings` (host/src/contributions.ts:22) and counted
   *  against the same quota (host/src/storage.ts:9-10). Default: a small settings object. `null` stores none. */
  hostSettings?: unknown;
  /** Plugin keys already in the file, as the host would load them (host/src/storage.ts:86-91). */
  initial?: Record<string, unknown>;
};

export type FakeCall = { op: 'get' | 'set' | 'delete' | 'keys'; key?: string; ok: boolean; code?: string };

export class FakeStorage implements StorageNamespace {
  private entries = new Map<string, Entry>();
  private sum = 0;
  private quotaBytes: number;
  /** host/src/storage.ts:59,162-165: after a failed disk write, set and delete are `unavailable`; reads keep working. */
  failWrites = false;
  /** host/src/storage.ts:81-83: a locked file makes every call, reads included, `unavailable`. */
  busy = false;
  readonly calls: FakeCall[] = [];

  constructor(o: FakeStorageOptions = {}) {
    this.quotaBytes = (o.quotaMB ?? 20) * MiB;
    const hs = o.hostSettings === undefined ? { theme: 'default' } : o.hostSettings;
    if (hs !== null) this.add('__settings', JSON.stringify(hs));
    for (const [k, v] of Object.entries(o.initial ?? {})) {
      const text = JSON.stringify(v);
      if (text !== undefined && isPluginKey(k)) this.add(k, text); // host/src/storage.ts:89: invalid keys are dropped on load
    }
  }

  // host/src/storage.ts:75: braces, plus a comma between entries.
  private static total(sum: number, n: number): number { return 2 + sum + Math.max(n - 1, 0); }

  private add(key: string, text: string): void {
    const e: Entry = { text, size: bytes(JSON.stringify(key)) + 1 + bytes(text), own: isPluginKey(key) }; // storage.ts:99
    this.entries.set(key, e);
    this.sum += e.size;
  }

  private remove(key: string): void {
    const e = this.entries.get(key)!;
    this.entries.delete(key);
    this.sum -= e.size;
  }

  private log(c: FakeCall): void { this.calls.push(c); }

  private run<T>(op: FakeCall['op'], key: string | undefined, f: () => T): Promise<T> {
    try {
      if (this.busy) throw coded('unavailable', 'storage is busy'); // storage.ts:81,83
      const r = f();
      this.log({ op, key, ok: true });
      return Promise.resolve(r);
    } catch (e) {
      this.log({ op, key, ok: false, code: (e as { code?: string }).code });
      return Promise.reject(e);
    }
  }

  private checkKey(key: unknown): asserts key is string {
    if (typeof key !== 'string') throw coded('bad_params', 'key must be a string'); // host/src/hostapi/methods.ts:494
    if (!isPluginKey(key)) throw coded('bad_params', 'invalid key');                // storage.ts:174,179,184
  }

  // storage.ts:162-165
  private writable(): void { if (this.failWrites) throw coded('unavailable', 'storage is not writable'); }

  get(params: { key: string }): Promise<unknown> {
    return this.run('get', params.key, () => {
      this.checkKey(params.key);
      const e = this.entries.get(params.key);
      return e ? JSON.parse(e.text) : null; // storage.ts:169: a fresh copy every time; a missing key is null
    });
  }

  set(params: { key: string; value: unknown }): Promise<true> {
    return this.run('set', params.key, () => {
      this.checkKey(params.key);
      this.writable();                                                               // storage.ts:143
      const c = checkJson(params.value);                                             // storage.ts:145
      if (!c.ok) {
        if (c.reason === 'too_large') throw coded('too_large', 'value is larger than 1 MiB');                       // storage.ts:147
        throw coded('bad_params', c.reason === 'too_deep' ? 'value is nested too deeply' : 'value must be JSON'); // storage.ts:148
      }
      const old = this.entries.get(params.key);
      const size = bytes(JSON.stringify(params.key)) + 1 + c.bytes;                  // storage.ts:153
      const n = this.entries.size + (old ? 0 : 1);                                   // storage.ts:154 (internal keys count)
      if (FakeStorage.total(this.sum - (old?.size ?? 0) + size, n) > this.quotaBytes) throw coded('too_large', 'storage quota exceeded'); // :155
      if (old) this.remove(params.key);
      this.add(params.key, c.text);
      return true as const;
    });
  }

  delete(params: { key: string }): Promise<boolean> {
    return this.run('delete', params.key, () => {
      this.checkKey(params.key);
      this.writable();                                                               // storage.ts:185
      if (!this.entries.has(params.key)) return false;                               // storage.ts:186
      this.remove(params.key);
      return true;
    });
  }

  // storage.ts:193: the plugin's own keys only.
  keys(): Promise<string[]> {
    return this.run('keys', undefined, () => [...this.entries].filter(([, e]) => e.own).map(([k]) => k));
  }

  // ---- test helpers (not part of the host API) ----

  /** host/src/storage.ts:2-3, 82-86 and host/src/atomicfile.ts:114-121: a corrupt file is quarantined and the store starts empty
   *  (the whole file goes, the host's own `__settings` with it). */
  corruptFile(): void { this.entries.clear(); this.sum = 0; }

  /** Writes a value as the file would hold it, bypassing the plugin API (a value written by an older or broken plugin). */
  poke(key: string, value: unknown): void {
    if (this.entries.has(key)) this.remove(key);
    this.add(key, JSON.stringify(value));
  }

  /** The stored value, parsed, or undefined when absent (no call is logged). */
  peek(key: string): unknown { const e = this.entries.get(key); return e ? JSON.parse(e.text) : undefined; }

  /** Plugin keys, sorted (no call is logged). */
  ownKeys(): string[] { return [...this.entries].filter(([, e]) => e.own).map(([k]) => k).sort(); }

  /** host/src/storage.ts:196 usage(): bytes of the plugin's own keys as one JSON object. */
  usage(): number {
    let s = 0, n = 0;
    for (const e of this.entries.values()) if (e.own) { s += e.size; n++; }
    return FakeStorage.total(s, n);
  }

  writes(): FakeCall[] { return this.calls.filter(c => c.op === 'set' || c.op === 'delete'); }
}
