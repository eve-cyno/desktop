// The golden plan call of the builder: an Avatar (one of the five oracle targets) built at one Sotiyo, with the stock,
// blueprints, prices, fees, slots and skills the builder reads from its live sources. The Assets rows come through the fake Assets
// provider and the plugin's Assets client, so the call is the one the wizard would make. Shared by test/plan.test.ts and
// scripts/make-plan-fixtures.mjs (which writes test/fixtures/plan/requests.ndjson from it), so the fixture cannot drift from the test.
//
// Every type id is an SDE id at build 3682781_20261110: 11567 Avatar, 11568 its blueprint, 21009 Capital Propulsion Engine (an input of
// the Avatar), 21010 its blueprint, 2870 Organic Mortar Applicators (a planetary leaf of the plan), 34 Tritanium, 35 Pyerite,
// 36 Mexallon, 35827 Sotiyo, 35836 Tatara; 30000021 is Kuharah (null sec). The structure id and the character ids are made up.
import { createAssetsSource } from '../../src/assets/client.js';
import type { FacilityProfile } from '../../src/store/schema.js';
import type { PriceCell } from '../../src/prices/cache.js';
import type { Skills } from '../../src/plan/skills.js';
import { SLOT_TABLE, slotTotals } from '../../src/plan/slots.js';
import { mergeIndices } from '../../src/plan/fees.js';
import type { DraftLike } from '../../src/plan/input.js';
import type { Live } from '../../src/plan/snapshots.js';
import { FakeAssets, blueprintRow, stockRow } from './assets.js';

/** The made-up structure the plan builds at and takes stock from. */
export const PLACE = 1_035_000_007_946;
export const SYSTEM = 30000021;
export const PROFILE_ID = '0193a5b0-7e00-7000-8000-000000000001';
export const CHAR_A = 90000001;
export const CHAR_B = 90000002;
export const NOW = Date.parse('2026-12-04T12:00:00Z');
export const AVATAR = 11567;

/** The golden goldens.ndjson skills: every named skill and 26 time skills at 5. */
export const GOLDEN_SKILLS: Skills = {
  industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5,
  levels: Object.fromEntries([11433, ...Array.from({ length: 15 }, (_, i) => 11441 + i), 11529, 3395, 3396, 3397, 3398, 3400, 52307, 77725, 81050, 81896]
    .map((id) => [id, 5])),
};

export const PROFILE: FacilityProfile = {
  id: PROFILE_ID, label: 'Kuharah Sotiyo', kind: 'structure', structureTypeId: 35827, structureId: PLACE, systemId: SYSTEM, security: 'null',
  rigTypeIds: [], taxE4: 100, sovUpgradeConfirmed: true, source: {},
};

/** The draft as the wizard holds it, with `skills` in it to show that the stored input never keeps them. */
export function goldenDraft(): DraftLike {
  return {
    input: {
      targets: [{ typeId: AVATAR, quantity: 1 }],
      pi: 'bought', me: 0, te: 0,
      split: { maxProductionLimit: false, thirtyDays: false },
      manufacturing: { structureTypeId: 35827, rigTypeIds: [], security: 'null', sovUpgradeConfirmed: true },
      reactions: { structureTypeId: 35836, rigTypeIds: [], security: 'null' },
      invention: { enabled: false, science1: 0, science2: 0, encryption: 0, decryptorTypeId: 0 },
      assign: { 'activity:1': PROFILE_ID },
      stockPlaces: [PLACE],
      skills: GOLDEN_SKILLS,
      reserve: { countBuilt: true, reserve: true, priority: 2 },
      assignmentUnit: { [`${AVATAR}:1`]: { member: 'me', characterId: CHAR_A } },
      priceBasis: 'depth',
    },
    profiles: [PROFILE],
  };
}

/** The rows the fake Assets holds: a ship row and a row at another place that must not count, two owners to sum, a blueprint without ME. */
export function goldenAssets(): FakeAssets {
  const a = new FakeAssets();
  a.stock = [
    stockRow(2870, PLACE, 1000),
    stockRow(2870, PLACE, 500, { flagClass: 'ship' }),
    stockRow(2870, 60003760, 7000),
    stockRow(21009, PLACE, 30),
    stockRow(21009, PLACE, 20, { ownerKey: String(CHAR_B) }),
  ];
  a.blueprints = [
    blueprintRow(11568, PLACE),
    blueprintRow(21010, PLACE, { kind: 'copy', me: 8, te: 16, runs: 40, itemKey: 'b2' }),
    blueprintRow(21010, PLACE, { me: null, te: null, itemKey: 'b3' }),
  ];
  return a;
}

const expires = new Date(NOW + 3_600_000).toISOString();
const asOf = new Date(NOW - 60_000).toISOString();

/** Tritanium with an unexpired depth ladder, Pyerite with the hub estimate only, Mexallon with an estimate and the user's own price. */
export function goldenPrices(): PriceCell[] {
  return [
    { typeId: 34, state: 'depth', pending: false, estimate: { unit: 450n, asOf, hub: 'jita' },
      depth: { ladder: [{ price: 500n, qty: 1_000_000n, orderId: 7_000_000_001n }, { price: 600n, qty: 9_000_000_000n }], fetchedAt: asOf, expiresAt: expires, pages: 1 } },
    { typeId: 35, state: 'estimate', pending: false, estimate: { unit: 1200n, asOf, hub: 'jita' } },
    { typeId: 36, state: 'estimate', pending: false, estimate: { unit: 11000n, asOf, hub: 'jita' } },
  ];
}

/** The live sources, read the way the wizard reads them: stock and blueprints through the Assets client over the fake provider. */
export async function goldenLive(assets: FakeAssets = goldenAssets()): Promise<Live> {
  const src = createAssetsSource({ call: assets.call });
  const stock = await src.stockAt([2870, 21009], [PLACE]);
  const bps = await src.blueprints();
  if (!stock.ok || !bps.ok) throw new Error('the fake Assets refused the golden reads');
  const levels = new Map(SLOT_TABLE.map((r) => [r.skillTypeId, 5]));
  const fees = mergeIndices([{ label: PROFILE.label, systemId: SYSTEM }], new Map([[SYSTEM, { '1': 500, '11': 300 }]]));
  return {
    now: NOW,
    stock: stock.value.rows,
    blueprints: bps.value.rows,
    prices: goldenPrices(),
    ownPrices: { '36': '9000' },
    adjustedPrices: new Map([[34, 400n], [35, 1000n], [36, 8000n], [AVATAR, 1_500_000_000_000n]]),
    indices: fees.indices,
    slots: new Map([[CHAR_A, slotTotals(levels)]]),
    skills: GOLDEN_SKILLS,
    charSkills: new Map([[CHAR_A, GOLDEN_SKILLS]]),
  };
}
