// The host methods of the `db` namespace (API 1.12.0). Same rules as methods.ts: `pick` builds a fresh object from
// type-checked fields (unknown fields are `bad_params`); plugin input never reaches the store process any other way. `pick` also copies every blob
// to an exact-size array (a view keeps its whole buffer through structured clone) and counts the call's bytes for the store host's waiting budget.
// `run` hands the call to the StoreHost and returns DIRECT: the process answers the page over its reply port, so main never copies the rows. The
// store engine checks the same shapes again (packages/store-core/src/engine.ts); this is the first look, in main, before anything is queued.
import type { Dispatcher } from './registry';
import { DIRECT, fail } from './registry';
import type { StoreHost, StoreKind } from '../storehost';
import type { DbBackup } from '../dbbackup';

const MAX_SQL = 100_000;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);

type Picked = { kind: StoreKind; value: unknown; bytes: number };
class Count { n = 0; }

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], what: string): void {
  for (const k of Object.keys(o)) if (o[k] !== undefined && !allowed.includes(k)) throw fail('bad_params', `${what}: unknown field ${k}`);
}
function value(v: unknown, c: Count): null | number | string | Uint8Array {
  if (v === null) { c.n += 4; return null; }
  if (typeof v === 'string') { c.n += v.length + 2; return v; }
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw fail('bad_params', 'params: a number is not finite');
    if (Number.isInteger(v) && !Number.isSafeInteger(v)) throw fail('bad_params', 'a value is outside the safe integer range');
    c.n += String(v).length; return v;
  }
  if (v instanceof Uint8Array) { const b = new Uint8Array(v); c.n += b.byteLength; return b; } // exact-size copy: no hidden bytes ride along
  throw fail('bad_params', 'params: a value is not null, a number, a string or a Uint8Array');
}
function params(raw: unknown, c: Count): unknown {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw)) {
    if (raw.length > 32_766) throw fail('bad_params', 'params: too many');
    c.n += raw.length + 2;
    return raw.map(v => value(v, c));
  }
  if (isObj(raw)) {
    const out: Record<string, unknown> = Object.create(null); // no prototype: a plugin-chosen key never reaches Object.prototype
    for (const k of Object.keys(raw)) {
      if (['__proto__', 'constructor', 'prototype'].includes(k.replace(/^[:@$]/, ''))) throw fail('bad_params', 'params: this name is reserved');
      if (k.replace(/^[:@$]/, '').toLowerCase().startsWith('evecyno_')) throw fail('bad_params', 'params: names beginning with evecyno_ are reserved');
      c.n += k.length + 4;
      out[k] = value(raw[k], c);
    }
    return out;
  }
  throw fail('bad_params', 'params: an array or an object is expected');
}
function sql(raw: unknown, what: string, c: Count): string {
  if (typeof raw !== 'string' || raw.length < 1 || raw.length > MAX_SQL) throw fail('bad_params', `${what}: sql must be 1-${MAX_SQL} characters`);
  if (raw.includes('\u0000')) throw fail('bad_params', `${what}: sql must not hold a NUL`);
  c.n += raw.length + 2;
  return raw;
}
function statement(raw: unknown, what: string, c: Count): { sql: string; params?: unknown } {
  if (!isObj(raw)) throw fail('bad_params', `${what}: an object is expected`);
  onlyKeys(raw, ['sql', 'params'], what);
  const p = params(raw.params, c);
  return { sql: sql(raw.sql, what, c), ...(p !== undefined ? { params: p } : {}) };
}
const name = (v: unknown, what: string): string => { if (typeof v !== 'string' || !NAME_RE.test(v)) throw fail('bad_params', `${what}: not a valid name`); return v; };
const obj = (raw: unknown, what: string): Record<string, unknown> => { if (!isObj(raw)) throw fail('bad_params', `${what}: an object is expected`); return raw; };

export function pickQuery(raw: unknown): Picked {
  const o = obj(raw, 'query');
  onlyKeys(o, ['sql', 'params', 'limit', 'keyset', 'cursor'], 'query');
  const c = new Count();
  const out: Record<string, unknown> = { sql: sql(o.sql, 'query', c) };
  const p = params(o.params, c);
  if (p !== undefined) out.params = p;
  if (o.limit !== undefined) {
    if (typeof o.limit !== 'number' || !Number.isInteger(o.limit) || o.limit < 1 || o.limit > 100_000) throw fail('bad_params', 'query: limit must be an integer from 1 to 100000');
    out.limit = o.limit; c.n += 8;
  }
  if (o.keyset !== undefined) {
    if (!Array.isArray(o.keyset) || o.keyset.length < 1 || o.keyset.length > 4) throw fail('bad_params', 'query: keyset needs 1-4 column names');
    out.keyset = o.keyset.map(k => name(k, 'query: keyset'));
    c.n += o.keyset.length * 8;
  }
  if (o.cursor !== undefined) {
    if (typeof o.cursor !== 'string' || o.cursor.length > 4096) throw fail('bad_params', 'query: cursor must be a string of at most 4096 characters');
    if (out.keyset === undefined) throw fail('bad_params', 'query: cursor needs keyset');
    out.cursor = o.cursor; c.n += o.cursor.length + 2;
  }
  return { kind: 'query', value: out, bytes: c.n };
}
export function pickWrite(raw: unknown): Picked {
  const o = obj(raw, 'write');
  onlyKeys(o, ['statements'], 'write');
  if (!Array.isArray(o.statements) || o.statements.length < 1 || o.statements.length > 10_000) throw fail('bad_params', 'write: 1-10000 statements are expected');
  const c = new Count();
  return { kind: 'write', value: { statements: o.statements.map((s, i) => statement(s, `statement ${i}`, c)) }, bytes: c.n };
}
export function pickMigrate(raw: unknown): Picked {
  const o = obj(raw, 'migrate');
  onlyKeys(o, ['version', 'statements', 'owned'], 'migrate');
  if (typeof o.version !== 'number' || !Number.isInteger(o.version) || o.version < 1 || o.version > 2 ** 31 - 1) throw fail('bad_params', 'migrate: version must be an integer from 1 to 2147483647');
  if (!Array.isArray(o.statements) || o.statements.length > 1000) throw fail('bad_params', 'migrate: at most 1000 statements');
  if (!Array.isArray(o.owned) || o.owned.length > 64) throw fail('bad_params', 'migrate: owned lists at most 64 tables');
  const c = new Count();
  const owned = o.owned.map(x => {
    const e = obj(x, 'migrate: owned');
    onlyKeys(e, ['table', 'column'], 'migrate: owned');
    c.n += 16;
    return { table: name(e.table, 'migrate: owned table'), column: name(e.column, 'migrate: owned column') };
  });
  const statements = o.statements.map((s, i) => typeof s === 'string' ? { sql: sql(s, `statement ${i}`, c) } : statement(s, `statement ${i}`, c));
  return { kind: 'migrate', value: { version: o.version, statements, owned }, bytes: c.n };
}
export function pickUsage(raw: unknown): Picked {
  if (raw !== undefined && !(isObj(raw) && Object.keys(raw).length === 0)) throw fail('bad_params', 'usage: no parameters are expected');
  return { kind: 'usage', value: {}, bytes: 0 };
}

/** Registers `db.migrate`, `db.query`, `db.write` and `db.usage`. The grant (namespace `db`: the `database` grant and the built-in rule) is the dispatcher's check. */
export function registerDbMethods(d: Dispatcher, store: StoreHost, backup?: DbBackup): void {
  const reg = (method: string, pick: (raw: unknown) => Picked): void => {
    d.register({
      name: `db.${method}`, feature: 'db', pick,
      run: async (ctx, p) => {
        if (ctx.storePage === undefined || ctx.callId === undefined) throw fail('unavailable', 'the page is not connected');
        // The plugin id and the quota come from the registry's context, never from params.
        await store.call({ pluginId: ctx.manifest.id, quotaMB: ctx.granted.databaseMB, page: ctx.storePage, id: ctx.callId, kind: p.kind, p: p.value, bytes: p.bytes });
        return DIRECT; // the process has answered the page over its reply port
      },
    });
  };
  reg('migrate', pickMigrate);
  reg('query', pickQuery);
  reg('write', pickWrite);
  reg('usage', pickUsage);
  // API 1.13.0: the user's own copy of the database and the way back. A gesture and a host dialog each (main page only); no params; `true` done, `false` the user cancelled.
  if (backup) {
    const pageOf = (ctx: { page?: { key?: string } }): 'main' | 'overlay' => ((ctx.page?.key ?? 'main') === 'main' ? 'main' : 'overlay');
    const none = (raw: unknown): undefined => { if (raw !== undefined && raw !== null && !(isObj(raw) && Object.keys(raw).length === 0)) throw fail('bad_params', 'this method takes no params'); return undefined; };
    d.register({ name: 'db.backup', feature: 'db', pick: none, run: (ctx) => backup.backup(ctx.manifest.id, pageOf(ctx)) });
    d.register({ name: 'db.restore', feature: 'db', pick: none, run: (ctx) => backup.restore(ctx.manifest.id, pageOf(ctx)) });
  }
}
