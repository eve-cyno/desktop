// A fake of `eveCyno.storage` that behaves as the host's (host/src/storage.ts): values are kept as JSON text (a fresh copy on every
// get, null for a missing key), a set moves the key to the end of `keys()`, a key outside the host's KEY_RE is refused. It records
// every call so a test can read what the plugin wrote; `fail` makes the next calls of one method throw a host-style coded error.
import type { StorageNamespace } from '@eve-cyno/plugin-api';

/** The host's plugin key rule (host/src/storage.ts KEY_RE, plus the reserved `__` prefix). */
export const HOST_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const hostKeyOk = (k: string): boolean => HOST_KEY_RE.test(k) && !k.startsWith('__');

export type Call =
  | { op: 'get'; key: string }
  | { op: 'set'; key: string; json: string }
  | { op: 'delete'; key: string }
  | { op: 'keys' };
type Op = Call['op'];

const coded = (code: string): Error => Object.assign(new Error(`fake ${code}`), { code });

export class FakeStorage implements Pick<StorageNamespace, 'get' | 'set' | 'delete' | 'keys'> {
  readonly data = new Map<string, string>();
  readonly calls: Call[] = [];
  private failures: Array<{ op: Op; key?: string; code: string; times: number }> = [];

  constructor(seed: Record<string, unknown> | Array<[string, unknown]> = {}) {
    for (const [k, v] of Array.isArray(seed) ? seed : Object.entries(seed)) this.data.set(k, JSON.stringify(v));
  }

  /** The next `times` calls of `op` (on `key`, when given) throw an error with `code`. */
  fail(op: Op, code: string, times = 1, key?: string): void { this.failures.push({ op, key, code, times }); }

  sets(): Array<{ key: string; json: string }> { return this.calls.flatMap((c) => (c.op === 'set' ? [{ key: c.key, json: c.json }] : [])); }
  deletes(): string[] { return this.calls.flatMap((c) => (c.op === 'delete' ? [c.key] : [])); }
  gets(): string[] { return this.calls.flatMap((c) => (c.op === 'get' ? [c.key] : [])); }
  writes(): number { return this.calls.filter((c) => c.op === 'set' || c.op === 'delete').length; }
  value(key: string): unknown { const t = this.data.get(key); return t === undefined ? undefined : JSON.parse(t); }

  private check(op: Op, key?: string): void {
    const f = this.failures.find((x) => x.op === op && x.times > 0 && (x.key === undefined || x.key === key));
    if (f) { f.times--; throw coded(f.code); }
    if (key !== undefined && !hostKeyOk(key)) throw coded('bad_params');
  }

  async get({ key }: { key: string }): Promise<unknown> {
    this.calls.push({ op: 'get', key });
    this.check('get', key);
    const t = this.data.get(key);
    return t === undefined ? null : JSON.parse(t);
  }

  async set({ key, value }: { key: string; value: unknown }): Promise<true> {
    const json = JSON.stringify(value);
    this.calls.push({ op: 'set', key, json });
    this.check('set', key);
    this.data.delete(key);
    this.data.set(key, json);
    return true;
  }

  async delete({ key }: { key: string }): Promise<boolean> {
    this.calls.push({ op: 'delete', key });
    this.check('delete', key);
    return this.data.delete(key);
  }

  async keys(): Promise<string[]> {
    this.calls.push({ op: 'keys' });
    this.check('keys');
    return [...this.data.keys()];
  }
}

/** A 32-hex key that is not a real one: `n` in hex, padded. */
export const keyN = (n: number): string => n.toString(16).padStart(32, '0');
