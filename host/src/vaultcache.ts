// The host's cache of the vault's characters (ids and names), shared by every consumer that must not tell a plugin about a
// character the user has not added (`logs`, and the window list's `characterId`). Pure (no Electron).
// Fail closed: the cache is unknown (null) at the start, after a vault change, after a sidecar restart and after a failed refresh,
// and a consumer drops what it cannot check. One refresh runs at a time; a refresh that started before a vault change never
// installs its result (generation counter). Only ids and names are kept: no owner hash, no scopes.
type VaultChar = { id: number; name: string };
type Source = { call<T>(method: string, params?: unknown): Promise<T> };

const RETRY_MS = 2000;

export class VaultCache {
  private byId: Set<number> | null = null;
  private byName: Map<string, number> | null = null;
  private refreshing = false;
  private again = false;
  private lastTry = 0;
  private generation = 0; // bumped on every vault change: a refresh that started earlier must not install its result
  private waiters: (() => void)[] = [];

  /**
   * `events` delivers `vault.changed` and `cynod.started`. `source` is where `vault.list` is asked; undefined means no consumer
   * is waiting for an answer, so a change only makes the cache unknown (the next consumer refreshes it).
   */
  constructor(events: { on(event: string, fn: (data: unknown) => void): unknown }, private source: () => Source | undefined, private now: () => number = Date.now) {
    events.on('vault.changed', () => this.changed());
    events.on('cynod.started', () => this.changed()); // a restarted sidecar may have another vault
  }

  /** The vault's character ids, or null while unknown. */
  ids(): ReadonlySet<number> | null { return this.byId; }

  /** The vault's characters by name, or null while unknown. */
  idByName(): ReadonlyMap<string, number> | null { return this.byName; }

  /** Starts a refresh when the cache is unknown and none ran in the last 2 s (so a failing sidecar is not asked in a loop). */
  ensure(): void {
    if (this.byId) return;
    if (!this.refreshing && this.now() - this.lastTry > RETRY_MS) this.refresh();
  }

  /** Refreshes now (one at a time; a request during a refresh runs once more afterwards). */
  refresh(): void {
    const src = this.source();
    if (!src) { const w = this.waiters; this.waiters = []; w.forEach(f => f()); return; }
    if (this.refreshing) { this.again = true; return; }
    this.refreshing = true;
    this.lastTry = this.now();
    const gen = this.generation;
    src.call<VaultChar[]>('vault.list').then(
      list => { if (gen === this.generation) this.install(list); },
      () => { if (gen === this.generation) this.install(null); }, // fail closed until a refresh succeeds
    ).finally(() => {
      this.refreshing = false;
      if (this.again) { this.again = false; this.refresh(); return; }
      const w = this.waiters; this.waiters = [];
      w.forEach(f => f());
    });
  }

  /** Resolves when no refresh is running; starts one first when the cache is unknown. The cache may still be null (fail closed). */
  settled(): Promise<void> {
    this.ensure();
    if (!this.refreshing) return Promise.resolve();
    return new Promise<void>(r => this.waiters.push(r));
  }

  private install(list: VaultChar[] | null): void {
    this.byId = list ? new Set(list.map(c => c.id)) : null;
    this.byName = list ? new Map(list.map(c => [c.name, c.id])) : null;
  }

  // The vault changed (or the sidecar restarted): nothing is trusted until a fresh answer arrives.
  private changed(): void {
    this.generation++;
    this.install(null);
    if (this.refreshing) this.again = true; else this.refresh();
  }
}
