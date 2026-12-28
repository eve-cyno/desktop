// Pacing of the page's host calls. The host gives each plugin one bucket of 100 calls, refilled at 100 a second and shared by every call of every
// page (host/src/hostapi/registry.ts RATE_PER_SECOND; docs/platform-notes.md "the host's 100 calls a second per plugin"). A call past it is refused before it
// runs: `rate_limited`, the method's name as the message. The database process also refuses a call while 32 wait or 8 MiB of params wait (`too many database calls`, STORE_MAX_WAITING and STORE_MAX_WAITING_BYTES of host/src/storehost.ts). The engine,
// the first-sync screen, the status line, the list and the business tabs call the host on their own, so together they passed 100 in a second during a first sync
// and the refusals lost writes. `pacedHost` puts every call of the HostPort through one pacer:
//   - its own token bucket, under the host's (PACE_PER_SECOND, burst PACE_BURST), first come first served: a call waits for its token instead of being refused;
//     with a token free and nobody waiting the call goes out in the same synchronous step (a save dialog keeps its user gesture);
//   - at most DB_IN_FLIGHT database calls sent and not yet answered (a gesture call, backup or restore, is exempt), so the host's database queue never fills
//     from this page: one write may be 1.5 MB, so 4 in flight stay under the 8 MiB byte cap (other calls pass them);
//   - a refusal of the host's own limits (logic/backoff.ts isHostLimit: nothing ran) is sent again after RETRY_WAITS_MS (plus up to half of it at random),
//     a write too. Every job has a sequence number from call(); a refused job goes back into the queue at its place by that number, so two jobs refused
//     together are sent again in the order they were called. Calls not yet sent are held until the wait ends: all of them after a refusal that names the
//     method (the host's call limit), only the database jobs after `too many database calls` (a gesture call may still go ahead). The order holds for calls
//     sent after the refusal is seen; a call already sent when the refusal came is beyond the pacer, and a caller that needs strict order must await its
//     call. After the last wait the refusal is thrown as it came and the caller's own handling applies (the engine waits a second and runs the job again).
// The hub table port's calls (`get`, `retryAt`, `refresh`) are paced and sent again the same way: the port (host.ts hostHubTablePort) throws a refusal of the host's
// own limits from `getPack`, `packVersion`, `refreshPack` and `capabilities()` as it came, and turns every other rejection of `get` and `retryAt` into an answer;
// a `refresh` rejection passes through. After the last wait the runner's own handling applies (src/sync/hubpack-run.ts: `unavailable`, its schedule asks again).
// Every other rejection, `rate_limited` of ESI and of the dialogs included, passes through untouched. Subscriptions (settings.onChanged, commands.onCommand) and
// the service registration are not calls and are not paced.
import { DB_QUEUE_FULL_MESSAGE, isHostLimit } from './logic/backoff.js';
import type { Clock, HostPort } from './ports.js';

/** The page's budget, under the host's 100 a second: the host's bucket keeps at least 100 - PACE_BURST tokens from this page alone. */
export const PACE_PER_SECOND = 80;
export const PACE_BURST = 40;
/** Database calls of this page in flight at once (the host runs one and lets 32 wait, at most 8 MiB: a write may be 1.5 MB). */
export const DB_IN_FLIGHT = 4;
/** The waits before each new try of a refused call (ms). About 6.5 s in all, plus the random part. */
export const RETRY_WAITS_MS: readonly number[] = [50, 100, 200, 400, 800, 1000, 1000, 1000, 1000, 1000];

/** True when the host refused the call before running it (its call limit or the full database queue). The rejection is a plain `{ code, message }`. */
export function isHostRefusal(e: unknown): boolean {
  const x = e as { code?: unknown; message?: unknown } | null;
  return x?.code === 'rate_limited' && typeof x.message === 'string' && isHostLimit(x.message);
}

/** `db`: a database call (counted in flight). `first`: a call made on a user gesture (a save or backup dialog): it goes ahead of the waiting calls. */
export interface CallKind { db?: boolean; first?: boolean }
interface Job { seq: number; db: boolean; first: boolean; tries: number; run(): void }

/** One bucket and one queue for the whole page. */
export class Pacer {
  private tokens: number;
  private at: number;
  private readonly queue: Job[] = [];
  private dbInFlight = 0;
  private seq = 0;
  /** Refused calls waiting to be sent again, by what they hold: `all` (a refusal that names the method) holds every job, `db` (the full database queue) the database jobs; gesture calls go ahead. */
  private holds = { all: 0, db: 0 };
  private timer: unknown = null;

  constructor(private readonly clock: Clock, private readonly rand: () => number,
    private readonly o: { perSecond?: number; burst?: number; dbInFlight?: number; retryWaitsMs?: readonly number[] } = {}) {
    this.tokens = this.burst;
    this.at = clock.now();
  }

  private get perSecond(): number { return this.o.perSecond ?? PACE_PER_SECOND; }
  private get burst(): number { return this.o.burst ?? PACE_BURST; }

  /** Runs `f` when the pacer allows it; a host refusal of it is retried. */
  call<T>(kind: CallKind, f: () => Promise<T>): Promise<T> {
    const db = kind.db === true;
    return new Promise<T>((resolve, reject) => {
      const waits = this.o.retryWaitsMs ?? RETRY_WAITS_MS;
      const job: Job = {
        seq: this.seq++, db, first: kind.first === true, tries: 0,
        run: () => {
          if (db) this.dbInFlight++;
          let p: Promise<T>;
          try { p = f(); } catch (e) { p = Promise.reject(e); } // the preload throws some refusals synchronously (too_large)
          p.then(
            (v) => { this.done(db); resolve(v); },
            (e) => {
              this.done(db);
              const wait = waits[job.tries];
              if (!isHostRefusal(e) || wait === undefined) { reject(e); return; }
              job.tries++;
              const scope = (e as { message?: unknown }).message === DB_QUEUE_FULL_MESSAGE ? 'db' : 'all';
              this.holds[scope]++;
              this.clock.setTimeout(() => {
                this.holds[scope]--;
                // a gesture call goes back to the front; the others at their place by sequence number
                const at = job.first ? 0 : this.queue.findIndex((j) => j.seq > job.seq && !j.first);
                this.queue.splice(at < 0 ? this.queue.length : at, 0, job);
                this.drain();
              }, wait + Math.floor(this.rand() * wait / 2));
            },
          );
        },
      };
      this.add(job);
    });
  }

  private done(db: boolean): void {
    if (!db) return;
    this.dbInFlight--;
    if (this.queue.length > 0) this.drain();
  }

  private add(job: Job): void {
    if (job.first) this.queue.unshift(job); else this.queue.push(job);
    this.drain();
  }

  private blocked(j: Job, dbCap: number): boolean {
    if (j.first) return false;
    return this.holds.all > 0 || (j.db && (this.holds.db > 0 || this.dbInFlight >= dbCap));
  }

  /** Starts the waiting calls in order while tokens last; a database call waits while DB_IN_FLIGHT are out, the calls after it do not. */
  private drain(): void {
    const now = this.clock.now();
    this.tokens = Math.min(this.burst, this.tokens + Math.max(0, now - this.at) * this.perSecond / 1000);
    this.at = now;
    const dbCap = this.o.dbInFlight ?? DB_IN_FLIGHT;
    for (let i = 0; i < this.queue.length && this.tokens >= 1;) {
      const job = this.queue[i]!;
      if (this.blocked(job, dbCap)) { i++; continue; }
      this.queue.splice(i, 1);
      this.tokens -= 1;
      job.run();
    }
    const runnable = this.queue.some((j) => !this.blocked(j, dbCap));
    if (runnable && this.tokens < 1 && this.timer === null) {
      this.timer = this.clock.setTimeout(() => { this.timer = null; this.drain(); }, Math.ceil((1 - this.tokens) * 1000 / this.perSecond));
    }
  }
}

/** `h` with every host call paced (see the file header). The clock and the random source are `h`'s. */
export function pacedHost(h: HostPort, o: ConstructorParameters<typeof Pacer>[2] = {}): HostPort {
  const pacer = new Pacer(h.clock, h.rand, o);
  const call = <A extends unknown[], R>(f: (...a: A) => Promise<R>, kind: CallKind = {}) => (...a: A): Promise<R> => pacer.call(kind, () => f(...a));
  const DB = { db: true }, GESTURE = { first: true };
  const { db, files, tile, status, characters, permissions } = h;
  return {
    ...h,
    esi: { get: call((p) => h.esi.get(p)), lookup: call((p) => h.esi.lookup(p)) },
    db: {
      migrate: call((p) => db.migrate(p), DB),
      query: call((p) => db.query(p), DB),
      write: call((p, name?: string) => db.write(p, name), DB),
      usage: call(() => db.usage(), DB),
      ...(db.backup ? { backup: call(() => db.backup!(), { ...DB, ...GESTURE }) } : {}),
      ...(db.restore ? { restore: call(() => db.restore!(), { ...DB, ...GESTURE }) } : {}),
    },
    data: { getPack: call((p) => h.data.getPack(p)) },
    // the hub table port: its three calls take a token like any other; the port throws the host's own refusals, so they are sent again like any other call's
    ...(h.hubTable ? { hubTable: {
      get: call(() => h.hubTable!.get()),
      ...(h.hubTable.retryAt ? { retryAt: call(() => h.hubTable!.retryAt!()) } : {}),
      ...(h.hubTable.refresh ? { refresh: call(() => h.hubTable!.refresh!()) } : {}),
    } } : {}),
    characters: {
      list: call(() => characters.list()), ...(characters.groups ? { groups: call(() => characters.groups!()) } : {}),
      ...(characters.open ? { open: call((p?: { characterId?: number; reauth?: boolean }) => characters.open!(p), GESTURE) } : {}),
    },
    settings: { get: call(() => h.settings.get()), onChanged: (f) => h.settings.onChanged(f) },
    ...(files ? {
      files: {
        saveText: call((p) => files.saveText(p), GESTURE),
        ...(files.beginSave ? { beginSave: call((p) => files.beginSave!(p), GESTURE) } : {}),
        ...(files.writeChunk ? { writeChunk: call((p) => files.writeChunk!(p)) } : {}),
        ...(files.endSave ? { endSave: call(() => files.endSave!()) } : {}),
        ...(files.abortSave ? { abortSave: call(() => files.abortSave!()) } : {}),
      },
    } : {}),
    ...(tile ? { tile: { setSummary: call((p) => tile.setSummary(p)) } } : {}),
    ...(status ? { status: { set: call((p) => status.set(p)) } } : {}),
    ...(permissions ? { permissions: { get: call(() => permissions.get()), request: call((p) => permissions.request(p), GESTURE) } } : {}),
  };
}
