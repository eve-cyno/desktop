// A synced fake host with the two synthetic corporations of fixtures/corp.ts, shared by the corporation view tests. Every id and name is invented.
import { openStore, type Store } from '../../src/store/store.js';
import { Engine } from '../../src/sync/engine.js';
import { corpRunners } from '../../src/sync/corp-run.js';
import type { Runner } from '../../src/sync/runners.js';
import { fakeHost, type FakeHost } from '../fakes/host.js';
import { SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_DIVISIONS, SCOPE_CORP_JOBS, SCOPE_CORP_ORDERS, SCOPE_CORP_ROLES, SCOPE_CORP_WALLETS } from '../fakes/esi.js';
import { CORP_A, CORP_B, MEMBER_A, MEMBER_B, READER_A, STANDBY_A, corpWorld } from '../fixtures/corp.js';
import { T0, pressStart, testPack } from './rig.js';

export { CORP_A, CORP_B, MEMBER_A, MEMBER_B, READER_A, STANDBY_A, T0 };
export const CORP_ALL = [SCOPE_ASSETS, SCOPE_CORP_ASSETS, SCOPE_CORP_ROLES, SCOPE_CORP_DIVISIONS, SCOPE_CORP_ORDERS, SCOPE_CORP_JOBS, SCOPE_CORP_WALLETS];
const FULL = ['Director', 'Accountant', 'Factory_Manager'];
export const IDS = [READER_A, STANDBY_A, MEMBER_A, MEMBER_B];
export const NPC_CORP = 1_000_125;

export interface Rig { h: FakeHost; store: Store; engine: Engine; chars: { id: number; name: string }[] }
export async function rig(over: { roles?: Record<number, string[]>; declined?: boolean; runners?: Runner[]; before?: (h: FakeHost) => void } = {}): Promise<Rig> {
  const w = corpWorld();
  const h = fakeHost({ start: T0, characters: IDS.map((id) => ({ id, name: `Test Pilot ${id}` })), esi: { pageSize: 2 }, permissions: { optional: CORP_ALL.filter((s) => s !== SCOPE_ASSETS), granted: over.declined === true ? [] : CORP_ALL.filter((s) => s !== SCOPE_ASSETS) } });
  for (const a of w.accounts) h.esi.account(a.id, { scopes: CORP_ALL, corporationId: a.corporationId, roles: over.roles?.[a.id] ?? (a.roles.includes('Director') ? FULL : a.roles), birthday: a.birthday });
  for (const c of w.corporations) h.esi.corporation(c.id, c);
  over.before?.(h);
  const store = await openStore(h.db);
  await pressStart(h);
  const engine = new Engine({ store, esi: h.esi, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand, pack: async () => testPack(), runners: [...corpRunners(), ...(over.runners ?? [])], corporations: async () => over.declined !== true });
  await engine.start();
  for (let t = 0; t < 180_000; t += 1000) await h.clock.advance(1000);
  // the names job is not among corpRunners(): the corporations' names are what it would have stored
  for (const [id, name] of [[CORP_A, 'Testcorp Alpha'], [CORP_B, 'Testcorp Beta']] as const) {
    h.db.raw.prepare(`INSERT OR IGNORE INTO entity_name (owner_char_id, entity_id, category, name, fetched_at) SELECT owner_char_id, corporation_id, 'corporation', ?, 1 FROM corp_link WHERE corporation_id = ? GROUP BY corporation_id`).run(name, id);
  }
  return { h, store, engine, chars: IDS.map((id) => ({ id, name: `Test Pilot ${id}` })) };
}
export const plain = (rows: unknown[]): unknown => JSON.parse(JSON.stringify(rows));
export const n = (r: Rig, sql: string): number => Number((r.h.db.raw.prepare(`SELECT count(*) AS n FROM ${sql}`).get() as { n: number }).n);

