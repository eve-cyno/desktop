// The price basis as the pages share it: the chosen basis and hub, each hub's table time (the ages of the Hub menu), the hub line's input, and
// the Refresh button with its two refusals. One controller serves the Worth header, the Items toolbar and the status area, so the three never disagree.
//
//   choose(basis, hub)  writes meta (`setBasisBatch`), reads again, calls `onChanged` (the list page re-sends `prices`: the Worker prices with the new basis)
//   refresh()           the `Refresh` of the hub line: asks the port (the runner pulls and stores the new copy), reads again, or keeps the refusal line
//   notify()            tells the subscribers without reading the store (a `getPack` started: the line may now say `loading`)
//   refusal             a plain line that replaces the hub line until the next state change (a new table, another basis or hub, the next press) or until the
//                       user leaves the tab; NO timer
// A host without the hub pack gets the port that answers `unavailable` without a host call, so the line stays at "hub prices are not available yet".
import type { HubKey, PriceBasis } from '../logic/prices.js';
import { DEFAULT_BASIS, DEFAULT_HUB, HUB_KEYS, sideOf } from '../logic/prices.js';
import { basisOf, basisQuery, setBasisBatch } from '../store/hub-basis.js';
import type { Store } from '../store/store.js';
import type { HubLineInput } from '../logic/statusline.js';
import type { HubRefreshAnswer } from '../ports.js';
export type { HubRefreshAnswer };

export interface PriceBasisState { basis: PriceBasis; hub: HubKey; ages: Readonly<Record<HubKey, number | null>> }

export interface PriceBasisCtl {
  state(): PriceBasisState;
  /** Reads the choice and the ages from the store. */
  load(): Promise<void>;
  choose(basis: PriceBasis, hub: HubKey): Promise<void>;
  /** The hub line's input, or null for the ESI basis. */
  line(now: number): HubLineInput | null;
  refresh(): Promise<void>;
  /** Tells the subscribers to draw again; reads nothing. */
  notify(): void;
  /** The user left the tab: a refusal line goes. */
  leave(): void;
  subscribe(fn: () => void): () => void;
}

export interface PriceBasisDeps {
  store: Pick<Store, 'all' | 'write'>;
  /** Called after the basis or the hub changed: re-send `prices`. */
  onChanged(): Promise<void> | void;
  /** The Refresh button's call. Absent: unavailable. */
  refresh?: () => Promise<HubRefreshAnswer>;
  /** The retry time while the last download failed, read without a download (`data.packVersion`); null when none. Read with each `load()` under a hub basis. */
  retryAt?: () => Promise<number | null>;
  /** True while the runner's `getPack` runs: with no table held, the line says `loading` (a `packVersion` rejection without `retryAt`). */
  loading?: () => boolean;
}

const NONE_AGES = (): Record<HubKey, number | null> => ({ jita: null, amarr: null, dodixie: null, rens: null, hek: null });

export function createPriceBasis(d: PriceBasisDeps): PriceBasisCtl {
  let basis: PriceBasis = DEFAULT_BASIS, hub: HubKey = DEFAULT_HUB;
  let ages = NONE_AGES();
  let phase: HubLineInput['phase'] = 'idle', retryAt: number | null = null;
  let refusal: { kind: 'fresh' | 'retry'; at: number; asOf: number | null } | null = null;
  const subs = new Set<() => void>();
  const tell = (): void => { for (const f of [...subs]) f(); };

  async function load(): Promise<void> {
    const b = basisOf((await d.store.all(basisQuery)).rows);
    const a = NONE_AGES();
    if (b.basis !== 'esi_average') {
      const r = await d.store.all({ name: 'basis.ages', sql: 'SELECT hub, MAX(as_of) FROM hub_price GROUP BY hub', params: [] });
      for (const [k, v] of r.rows) if ((HUB_KEYS as readonly unknown[]).includes(k) && v !== null) a[k as HubKey] = Number(v) * 1000;
    }
    basis = b.basis; hub = b.hub; ages = a;
    // "trying again at": the host's own retry time, read through `packVersion` (no download); not while a Refresh runs
    if (b.basis !== 'esi_average' && d.retryAt && phase !== 'loading') {
      const at = await d.retryAt().catch(() => null);
      retryAt = at; phase = at === null ? 'idle' : 'failed';
    }
    // a new table is a state change: the refusal goes
    if (refusal !== null && refusal.asOf !== ages[hub]) refusal = null;
    tell();
  }
  return {
    state: () => ({ basis, hub, ages }),
    load,
    async choose(nextBasis, nextHub) {
      if (nextBasis === basis && nextHub === hub) return;
      refusal = null; phase = 'idle'; retryAt = null;
      const b = setBasisBatch(nextBasis, nextHub);
      await d.store.write(b.name, b.statements);
      await load();
      await d.onChanged();
    },
    line(now) {
      const side = sideOf(basis);
      if (side === null) return null;
      // a retry time already passed is never shown (the host downloads again at its next `getPack`); no table and a `getPack` running is `loading`
      const past = phase === 'failed' && retryAt !== null && retryAt <= now;
      const ph: HubLineInput['phase'] = past ? 'idle' : phase === 'idle' && ages[hub] === null && d.loading?.() ? 'loading' : phase;
      return {
        key: hub, side, asOf: ages[hub], phase: ph, retryAt: past ? null : retryAt, now,
        refusal: refusal === null ? null : { kind: refusal.kind, at: refusal.at },
      };
    },
    async refresh() {
      refusal = null;
      phase = 'loading'; retryAt = null;
      tell();
      let a: HubRefreshAnswer;
      try { a = d.refresh ? await d.refresh() : { ok: false, reason: 'unavailable' }; } catch { a = { ok: false, reason: 'unavailable' }; }
      phase = 'idle';
      if (a.ok) {
        // the runner's `onChanged(tableChanged)` re-prices exactly when a new table was written: no second call here
        await load();
        return;
      }
      if (a.reason === 'fresh') refusal = { kind: 'fresh', at: a.nextAt, asOf: ages[hub] };
      else if (a.reason === 'retry_later') refusal = { kind: 'retry', at: a.retryAt, asOf: ages[hub] };
      else if (a.retryAt !== undefined) { phase = 'failed'; retryAt = a.retryAt; }
      tell();
    },
    notify: tell,
    leave() { if (refusal !== null) { refusal = null; tell(); } },
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
  };
}
