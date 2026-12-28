// The holder audit. With a corporation's rows in every holder table, every personal read answers exactly what it
// answered without them: worth, the Items list's holders, Stockpiles Have/Sell/Buy/Jobs, the History series and span, the business tabs, the tile's latest
// points, the first-sync roots, and every `assets.owned` method. Corporation rows are written by hand here, in the shapes corp-run.ts writes them
// (holder_kind 'corp' and holder_id = the corporation id where the table has a kind, holder_id <> owner_char_id where it has none). All ids are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NamedQuery } from '../src/store/queries.js';
import { historyQuery, historySpanQuery } from '../src/store/queries-history.js';
import { jobsPageQuery, ordersPageQuery, walletBalancesQuery } from '../src/store/queries-business.js';
import { latestPointsQuery as tilePointsQuery } from '../src/store/queries-worth.js';
import { blueprintsFallbackQuery, blueprintsPersonalQuery } from '../src/store/queries-blueprints.js';
import { buyQtyQuery, haveQuery, jobQtyQuery, sellQtyQuery } from '../src/store/queries-stockpile.js';
import { latestPointsQuery as ownedPointsQuery, ownedSumsQuery, syncedOwnersQuery } from '../src/store/queries-owned.js';
import { readHolders, readPlaces, packsLoader } from '../src/pages/list-feed.js';
import { loadRoots } from '../src/sync/structures-run.js';
import { fakeHost } from './fakes/host.js';
import { call, ctxOf, seedAssets, seedExpectPoints, seedPoint, simplePoint, world, type World } from './helpers/owned.js';
import { CHAR_A, CHAR_B, HOUR, JITA, T0, TYPE } from './fixtures/worth.js';
import { CORP_A, OFFICE_STRUCTURE } from './fixtures/corp.js';

const OFFICE = OFFICE_STRUCTURE;

/** Every query a personal view or the service runs, with the owners of the fixture; the answer is the rows as JSON. */
function queries(): NamedQuery[] {
  const owners = [CHAR_A, CHAR_B];
  const types = [TYPE.tritanium, TYPE.moduleX, TYPE.shipS, TYPE.typeJ, TYPE.bpc];
  return [
    ordersPageQuery(owners), jobsPageQuery(owners), walletBalancesQuery(owners),
    historyQuery(owners, 0, 0, false), historyQuery(owners, 0, 0, true), historySpanQuery(owners),
    tilePointsQuery(), ownedPointsQuery(owners), ownedSumsQuery(owners, types), syncedOwnersQuery(),
    haveQuery(owners, types, null), sellQtyQuery(owners, types, null), buyQtyQuery(owners, types, null), jobQtyQuery(owners, types, null),
    blueprintsPersonalQuery(owners), blueprintsFallbackQuery(owners, types), // the corporation's blueprint rows change no personal read
  ];
}
async function answers(w: World): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const q of queries()) out[`${q.name}#${JSON.stringify(q.params).length}`] = (await w.store.all(q)).rows;
  const chars = [{ id: CHAR_A, name: 'A' }, { id: CHAR_B, name: 'B' }];
  out.holders = (await readHolders(w.store, chars)).map((h) => [h.ownerCharId, h.holderId]);
  const h = fakeHost();
  out.places = await readPlaces(w.store, await packsLoader(h.data)(), [CHAR_A, CHAR_B]);
  out.service = {
    status: await call(w, 'status'), owned: await call(w, 'owned', { typeIds: [TYPE.tritanium, TYPE.moduleX, TYPE.shipS, TYPE.typeJ] }),
    ownedBy: await call(w, 'owned', { typeIds: [TYPE.tritanium, TYPE.moduleX], by: 'owner' }), worth: await call(w, 'worth'), worthBy: await call(w, 'worth', { by: 'owner' }),
    onlyA: await call(w, 'worth', { characterIds: [CHAR_A] }, { ctx: ctxOf([CHAR_A]) }),
  };
  return out;
}

/** The corporation's rows, owned by character A (its reader), in every holder table and the sync and link rows around them. */
function seedCorporation(w: World): void {
  const db = w.db.raw;
  db.prepare(`INSERT INTO corp_link (owner_char_id, corporation_id, is_reader, roles, roles_checked_at) VALUES (?, ?, 1, '["Director"]', ?)`).run(CHAR_A, CORP_A, T0);
  for (const kind of ['corp_assets', 'corp_blueprints', 'corp_divisions', 'corp_orders', 'corp_jobs', 'corp_wallets']) {
    db.prepare(`INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, last_try_at, data_as_of, fails) VALUES (?, ?, ?, 'ok', ?, ?, ?, ?, 0)`)
      .run(CHAR_A, kind, CORP_A, T0 + HOUR, T0, T0, T0);
  }
  seedAssets(w.db, CHAR_A, [
    { item_id: 7_000_001, type_id: TYPE.tritanium, quantity: 123_456, location_id: OFFICE, location_type: 'other', location_flag: 'CorpSAG1' },
    { item_id: 7_000_002, type_id: TYPE.shipS, quantity: 4, location_id: OFFICE, location_type: 'other', location_flag: 'CorpSAG2' },
    { item_id: 7_000_003, type_id: TYPE.moduleX, quantity: 99, location_id: OFFICE, location_type: 'other', location_flag: 'CorpSAG2' },
  ], { kind: 'corp', id: CORP_A });
  db.prepare(`INSERT INTO item_name (owner_char_id, holder_id, item_id, name, fetched_at) VALUES (?, ?, 7000002, 'Spare hull', ?)`).run(CHAR_A, CORP_A, T0);
  db.prepare(`INSERT INTO node_total (owner_char_id, holder_id, node_kind, node_id, items, value_isk, unpriced, volume_m3) VALUES (?, ?, 'root', ?, 3, 9999999, 0, 1)`).run(CHAR_A, CORP_A, OFFICE);
  for (const [item, flag] of [[7_100_001, 'CorpSAG1'], [7_100_002, 'CorpSAG2']] as const) {
    db.prepare(`INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs) VALUES (?, 'corp', ?, ?, ?, ?, ?, -1, 10, 20, -1)`)
      .run(CHAR_A, CORP_A, item, TYPE.bpc, OFFICE, flag);
  }
  for (let d = 1; d <= 7; d++) db.prepare('INSERT INTO wallet (owner_char_id, holder_id, division, balance, as_of) VALUES (?, ?, ?, ?, ?)').run(CHAR_A, CORP_A, d, d * 1_000_000, T0);
  db.prepare(`INSERT INTO corp_division (owner_char_id, corporation_id, kind, division, name) VALUES (?, ?, 'hangar', 1, 'Main hangar')`).run(CHAR_A, CORP_A);
  db.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total, min_volume, order_range,
    duration, issued_at, escrow, state, first_seen_at, last_seen_at, is_corporation) VALUES (?, ?, 8000001, ?, ?, 10000002, 110, 0, 50, 50, 1, 'station', 90, ?, NULL, 'open', ?, ?, 1)`)
    .run(CHAR_A, CORP_A, TYPE.moduleX, JITA, T0 - HOUR, T0 - HOUR, T0);
  db.prepare(`INSERT INTO market_order (owner_char_id, holder_id, order_id, type_id, location_id, region_id, price, is_buy, volume_remain, volume_total, min_volume, order_range,
    duration, issued_at, escrow, state, first_seen_at, last_seen_at, is_corporation) VALUES (?, ?, 8000002, ?, ?, 10000002, 4, 1, 800, 1000, 1, 'station', 90, ?, 5000, 'open', ?, ?, 1)`)
    .run(CHAR_A, CORP_A, TYPE.tritanium, JITA, T0 - HOUR, T0 - HOUR, T0);
  db.prepare(`INSERT INTO industry_job (owner_char_id, holder_id, job_id, activity_id, status, blueprint_type_id, product_type_id, runs, output_location_id, station_id, start_at, end_at)
    VALUES (?, ?, 9000001, 1, 'active', ?, ?, 7, ?, ?, ?, ?)`).run(CHAR_A, CORP_A, TYPE.bpc, TYPE.moduleX, JITA, JITA, T0 - HOUR, T0 + HOUR);
  for (const [at, tier] of [[T0 + 10 * 60_000, 'hour'], [T0 + 2 * HOUR, 'day']] as const) {
    seedPoint(w.db, { ...simplePoint(CHAR_A, at, 888_888_888, 3, 3), holderKind: 'corp', holderId: CORP_A, tier });
  }
}

test('SV3 / D13: corporation rows in every holder table change no personal answer', async () => {
  const w = await world();
  seedExpectPoints(w.db);
  seedAssets(w.db, CHAR_A, [{ item_id: 1_100_001, type_id: TYPE.tritanium, quantity: 10, location_id: OFFICE, location_type: 'other' }]); // a personal item at the office location too
  w.db.raw.prepare(`INSERT INTO blueprint (owner_char_id, holder_kind, holder_id, item_id, type_id, location_id, location_flag, quantity, me, te, runs) VALUES (?, 'char', ?, 6100001, ?, ?, 'Hangar', -1, 8, 16, -1)`)
    .run(CHAR_A, CHAR_A, TYPE.bpc, JITA); // a personal blueprint, so the blueprint reads answer a row
  const before = await answers(w);
  assert.ok(JSON.stringify(before).length > 500, 'the baseline is not empty');
  seedCorporation(w);
  assert.deepEqual(await answers(w), before);
});

test('SV3 / D13: the same holds when the corporation is the only thing the owner has (a corporation row never makes a character count)', async () => {
  const w = await world({ worth: false, chars: [CHAR_A] });
  const before = await answers(w);
  seedCorporation(w);
  const after = await answers(w);
  // the places are the one read widened on purpose: the corporation's office location is a root of the tree by place
  const { places: placesBefore, ...restBefore } = before, { places: placesAfter, ...restAfter } = after;
  assert.deepEqual(restAfter, restBefore);
  assert.deepEqual((placesAfter as { id: number }[]).filter((p) => !(placesBefore as { id: number }[]).some((q) => q.id === p.id)).map((p) => p.id), [OFFICE]);
});

test('the corporation rows are really in the store (the test is not vacuous)', async () => {
  const w = await world();
  seedCorporation(w);
  const n = (sql: string): number => Number((w.db.raw.prepare(sql).get() as { n: number }).n);
  assert.equal(n("SELECT count(*) AS n FROM asset WHERE holder_kind = 'corp'"), 3);
  assert.equal(n('SELECT count(*) AS n FROM market_order WHERE holder_id <> owner_char_id'), 2);
  assert.equal(n('SELECT count(*) AS n FROM industry_job WHERE holder_id <> owner_char_id'), 1);
  assert.equal(n("SELECT count(*) AS n FROM value_point WHERE holder_kind = 'corp'"), 2);
  assert.equal(n('SELECT count(*) AS n FROM wallet WHERE holder_id <> owner_char_id'), 7);
  assert.equal(n("SELECT count(*) AS n FROM blueprint WHERE holder_kind = 'corp'"), 2);
});

test('6.5: the corporation holdings are name-lookup candidates (an office location), the personal queries above are not widened by it', async () => {
  const w = await world();
  seedCorporation(w);
  const roots = await loadRoots(w.store);
  assert.ok(roots.some((x) => x.rootId === OFFICE && x.rootType === 'other'), 'the office location is a candidate');
});
