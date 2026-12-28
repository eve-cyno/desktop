import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { StoreError, openEngine, reasonCode } from '@eve-cyno/store-core/engine.js';
import type { Engine } from '@eve-cyno/store-core/engine.js';
import { runAs } from '@eve-cyno/store-core/guard.js';
import type { DbPort, DbUsage } from '../../src/ports.js';

// Store fake, now an adapter over the REAL store engine of packages/store-core (the same guard, caps, keyset cursor, STRICT/owned
// checks and error prefixes the host runs), over `:memory:`. The adapter adds what the plugin tests need and the engine does not have:
//   raw             the engine's connection, for seeding and for reading state; every call runs in host mode, so the guard does not apply to it
//   writes          the log of write calls (name and SQL), also of the ones a fault refused; the name is write's second argument
// Every request (migrate, query, write) reaches the engine exactly as the plugin sent it, so a field the host does not know is refused here too.
//   failNext        a fault on the next write (or migrate) that matches by name or SQL text; it fires before the engine runs, so nothing is applied
//   down            every call fails `unavailable` while true
//   deleteOwner     the owner delete of the host (foreign keys off, all owned tables), then a `reload` event
export type DbCode = 'too_large' | 'unavailable' | 'bad_params' | 'timeout' | 'internal' | 'rate_limited';
export interface FakeDbOptions {
  quotaBytes?: number;
  paramsCapBytes?: number; // the host's IPC cap on the params of one write
  now?: () => number;
}
/** The request of one write: `statements` only, the one field the host accepts. The write's name is the second argument of `write`. */
export type WriteParams = Parameters<DbPort['write']>[0];

const fail = (code: string, message: string): Error => Object.assign(new Error(message), { code });

/** Runs every method of `target` in host mode; `prepare` returns a statement that does the same. */
function hostMode<T extends object>(target: T, wrapPrepare: boolean): T {
  return new Proxy(target, {
    get(t, p) {
      const v = Reflect.get(t, p, t) as unknown;
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => {
        const r = runAs('host', () => (v as (...x: unknown[]) => unknown).apply(t, a));
        return wrapPrepare && p === 'prepare' ? hostMode(r as object, false) : r;
      };
    },
  });
}

export class FakeDb extends EventEmitter implements DbPort {
  readonly raw: DatabaseSync;
  down = false;
  readonly writes: { name: string; sql: string[] }[] = [];
  private readonly eng: Engine;
  private readonly paramsCapBytes: number;
  private faults: { match: string | RegExp; code: DbCode }[] = [];

  constructor(o: FakeDbOptions = {}) {
    super();
    this.paramsCapBytes = o.paramsCapBytes ?? 2 * 1024 * 1024;
    // The engine opens its single connection first; the ones it opens later are throwaway probes.
    const made: DatabaseSync[] = [];
    class Capturing extends DatabaseSync { constructor(...a: ConstructorParameters<typeof DatabaseSync>) { super(...a); made.push(this); } }
    this.eng = openEngine({
      DatabaseSync: Capturing, file: ':memory:', pluginId: 'dev.evecyno.assets', quotaPages: Math.ceil((o.quotaBytes ?? 1024 * 1024 * 1024) / 4096),
      firstInSession: false, ...(o.now ? { now: o.now } : {}),
    });
    this.raw = hostMode(made[0], true);
  }

  private takeFault(name: string, sql: string[]): { match: string | RegExp; code: DbCode } | undefined {
    const fi = this.faults.findIndex((f) => typeof f.match === 'string' ? name === f.match || sql.some((s) => s.includes(f.match as string)) : f.match.test(name) || sql.some((s) => (f.match as RegExp).test(s)));
    return fi >= 0 ? this.faults.splice(fi, 1)[0] : undefined;
  }

  private up(): void { if (this.down) throw fail('unavailable', 'database is down'); }

  private async call<T>(fn: () => Promise<T> | T): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof StoreError) throw fail(reasonCode(e.reason), e.detail ?? e.reason);
      throw e;
    }
  }

  async migrate(p: Parameters<DbPort['migrate']>[0]): Promise<Awaited<ReturnType<DbPort['migrate']>>> {
    this.up();
    const current = Number((this.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    if (p.version > current) {
      const fault = this.takeFault('', p.statements);
      if (fault) throw fail(fault.code, 'injected fault');
    }
    return this.call(() => this.eng.migrate(p));
  }

  async query(p: Parameters<DbPort['query']>[0]): Promise<Awaited<ReturnType<DbPort['query']>>> {
    this.up();
    return await this.call(() => this.eng.query(p)) as Awaited<ReturnType<DbPort['query']>>;
  }

  /** `name` is the store's label of the write (the log and failNext use it); like the real adapter (src/host.ts) the fake never passes it on. */
  async write(p: WriteParams, name = ''): Promise<{ changes: number[] }> {
    this.up();
    const statements = Array.isArray(p?.statements) ? p.statements : [];
    this.writes.push({ name, sql: statements.map((s) => s.sql) });
    if (JSON.stringify(statements.map((s) => s.params ?? [])).length > this.paramsCapBytes) throw fail('bad_params', 'params are over the cap');
    const fault = this.takeFault(name, statements.map((s) => s.sql));
    if (fault) throw fail(fault.code, 'injected fault');
    // The request as received: the engine refuses a field the host does not know (`write: unknown field ...`), exactly as the host does.
    const r = await this.call(() => this.eng.write(p));
    return { changes: r.changes };
  }

  /** A full DbUsage: the file is the whole database here, and nothing is quarantined. */
  async usage(): Promise<DbUsage> {
    this.up();
    const u = await this.call(() => this.eng.usage());
    return { bytes: u.bytes, quotaBytes: u.quotaBytes, fileBytes: u.bytes, quarantinedAt: null };
  }

  // ---- test hooks
  deleteOwner(charId: number): void {
    this.eng.ownerDelete([charId]);
    this.emit('reload');
  }
  failNext(f: { match: string | RegExp; code: DbCode }): void { this.faults.push(f); }
  /** Drops the faults that no write has consumed yet. */
  clearFaults(): void { this.faults = []; }
}
