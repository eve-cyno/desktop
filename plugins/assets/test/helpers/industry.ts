// Shared by the `assets.industry` tests: a service world over the real store engine, the broker fake with the manifest's
// `assets.industry` schemas and the blueprint type list of the fixture packs; blueprint and job seeding; the industry log line.
import { openStore, type Store } from '../../src/store/store.js';
import { createIndustryService, type IndustryService } from '../../src/service/industry.js';
import { FakeCharacters } from '../fakes/characters.js';
import { FakeClock } from '../fakes/clock.js';
import { FakeDb } from '../fakes/db.js';
import { FakeServices, type ServiceCtx } from '../fakes/services.js';
import { FakeSettings } from '../fakes/settings.js';
import type { PermissionsPort } from '../../src/ports.js';
import { T } from '../fixtures/packs.js';
import { CHAR_A, CHAR_B } from '../fixtures/worth.js';
import { CONSUMER, NOW, ctxOf, nameOf, seedSync } from './owned.js';
import { corpPermissions } from './stock.js';

/** The log line every `assets.industry` call writes. */
export const INDUSTRY_LOG_LINE = /^assets\.industry\.(blueprints|jobs) [a-z_]+$/;
/** The blueprint types (category 9) of the fixture packs. */
export const BLUEPRINT_TYPES: readonly number[] = [T.drakeBpc];

export interface IndustryWorld {
  clock: FakeClock; db: FakeDb; store: Store; characters: FakeCharacters; settings: FakeSettings; services: FakeServices; svc: IndustryService; logs: string[];
}
export interface IndustryWorldOptions {
  /** The ids `characters.list()` answers. Default A and B. */
  chars?: number[];
  /** Owners with a `blueprints` and a `jobs` sync_state row (state ok at T0). Default A and B. */
  synced?: number[];
  /** The `permissions` namespace the service reads for the corporation scopes. Default: every corporation scope granted (CORP_GRANTED); `null`: no namespace. */
  permissions?: Pick<PermissionsPort, 'get'> | null;
  /** The settings. Default `{ shareIndustry: true }`; given, it replaces the default (so `{}` is the absent setting). */
  settings?: Record<string, unknown>;
  /** The allowlist. Default `[CONSUMER]`; `null` leaves it out (the module's ALLOWED_CONSUMERS). */
  allowed?: readonly string[] | null;
  /** 'none': the blueprint type list is not known (no packs); 'fail': it rejects. Default: BLUEPRINT_TYPES. */
  blueprintTypes?: 'none' | 'fail';
}

export async function industryWorld(o: IndustryWorldOptions = {}): Promise<IndustryWorld> {
  const clock = new FakeClock(NOW);
  const db = new FakeDb({ now: () => clock.now() });
  const store = await openStore(db);
  for (const id of o.synced ?? [CHAR_A, CHAR_B]) { seedSync(db, id, { kind: 'blueprints' }); seedSync(db, id, { kind: 'jobs' }); }
  const characters = new FakeCharacters((o.chars ?? [CHAR_A, CHAR_B]).map((id) => ({ id, name: nameOf(id) })));
  const settings = new FakeSettings(o.settings ?? { shareIndustry: true });
  const services = new FakeServices({ iface: 'assets.industry' });
  const logs: string[] = [];
  const svc = createIndustryService({
    storeReady: Promise.resolve(store), characters, settings, clock,
    ...(o.permissions === null ? {} : { permissions: o.permissions ?? corpPermissions() }),
    ...(o.allowed === null ? {} : { allowed: o.allowed ?? [CONSUMER] }),
    log: (l: string) => { logs.push(l); },
    blueprintTypes: () => (o.blueprintTypes === 'none' ? Promise.resolve(null)
      : o.blueprintTypes === 'fail' ? Promise.reject(new Error('pack unavailable')) : Promise.resolve([...BLUEPRINT_TYPES])),
  });
  svc.register(services);
  return { clock, db, store, characters, settings, services, svc, logs };
}

export type IndustryMethod = 'blueprints' | 'jobs';
/** A consumer's call through the broker fake. `ctx: null` = the host attested nothing. Default ctx: A and B, built in. */
export function industryCall(w: Pick<IndustryWorld, 'services'>, method: IndustryMethod, params: unknown = {}, o: { consumer?: string; ctx?: ServiceCtx | null } = {}): Promise<any> {
  return w.services.call({ consumer: o.consumer ?? CONSUMER, ctx: o.ctx === undefined ? ctxOf([CHAR_A, CHAR_B]) : o.ctx, method, params });
}

// ---- seeding

export interface BlueprintSeed {
  item: number; type: number;
  /** ESI's quantity: -1 an original, -2 a copy, n a packaged stack of n originals. */
  qty: number;
  /** ESI's location_id: a station, or the item id of the container or ship the blueprint sits in. */
  loc: number;
  me?: number; te?: number;
  /** ESI's runs: -1 for an original. */
  runs?: number;
  flag?: string; holderKind?: 'char' | 'corp'; holderId?: number;
}
/** `blueprint` rows of one owner (the table the `blueprints` scope fills). */
export function seedBlueprints(db: FakeDb, owner: number, rows: readonly BlueprintSeed[]): void {
  const ins = db.raw.prepare(`INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const r of rows) {
    ins.run(owner, r.holderKind ?? 'char', r.holderId ?? owner, r.item, r.type, r.loc, r.flag ?? 'Hangar', r.qty, r.me ?? 0, r.te ?? 0, r.runs ?? (r.qty === -2 ? 10 : -1));
  }
}

export interface JobSeed {
  job: number; activity: number; status: string;
  holderId?: number; installer?: number | null; bpType?: number | null; product?: number | null; runs?: number | null; licensed?: number | null;
  facility?: number | null; station?: number | null;
  start?: number | null; end?: number | null; completed?: number | null; successful?: number | null; cost?: number | null; probability?: number | null;
}
/** `industry_job` rows of one owner (holder = owner: personal jobs). Times are ms. */
export function seedJobs(db: FakeDb, owner: number, rows: readonly JobSeed[]): void {
  const ins = db.raw.prepare(`INSERT INTO industry_job (owner_char_id, holder_id, job_id, activity_id, status, blueprint_id, blueprint_type_id, blueprint_location_id,
    output_location_id, facility_id, station_id, installer_id, runs, licensed_runs, product_type_id, cost, probability, start_at, end_at, pause_at, completed_at,
    successful_runs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`);
  for (const r of rows) {
    const v = <K extends keyof JobSeed>(k: K, d: JobSeed[K]): JobSeed[K] => (k in r ? r[k] : d);
    const vals: (number | string | null)[] = [owner, r.holderId ?? owner, r.job, r.activity, r.status, 7_000_000_000 + r.job, v('bpType', T.drakeBpc), 7_100_000_000 + r.job, 7_200_000_000 + r.job,
      v('facility', 60003760), v('station', 60003760), v('installer', owner), v('runs', 1), v('licensed', 1), v('product', T.drake), v('cost', 1234.5),
      v('probability', null), v('start', 1_000), v('end', 2_000), v('completed', null), v('successful', null)].map((x) => x ?? null);
    ins.run(...vals);
  }
}
