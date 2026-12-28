// The pinned slot table: job slots per character from six skills, and the table checked against the local SDE.
// The SDE case reads the SDE that packages/industry-wasm/test/helpers/engine.mjs names (EVE_CYNO_INDUSTRY_SDE, else the data checkout next to the
// repo). Without that file the case is a named skip, never a pass; with it, the case writes a diagnostic line naming the SDE it read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BASE_SLOTS, SLOT_TABLE, busyUntil, corpSlotsUnread, poolOfActivity, slotJobsOf, slotTotals, slotsOf } from '../src/plan/slots.js';
import { NAMED_SKILLS } from '../src/plan/skills.js';
import { bareJob } from './fakes/assets.js';
import { withSlotLimits } from '../src/plan/snapshots.js';
import type { Live } from '../src/plan/snapshots.js';
import type { BusyLists, SlotCount } from '../src/plan/slots.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const engineHelpers = join(root, '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
const all5 = (): Map<number, number> => new Map(SLOT_TABLE.map((r) => [r.skillTypeId, 5]));

test('no slot skill gives one slot per pool', () => {
  assert.equal(BASE_SLOTS, 1);
  assert.deepEqual(slotsOf(new Map(), []), { manufacturing: 1, science: 1, reactions: 1 });
});

test('level 5 in each of the six slot skills gives 11 slots per pool', () => {
  assert.equal(SLOT_TABLE.length, 6);
  assert.deepEqual(slotsOf(all5(), []), { manufacturing: 11, science: 11, reactions: 11 });
});

test('each slot skill adds one slot per level to its own pool only', () => {
  for (const row of SLOT_TABLE) {
    const got = slotsOf(new Map([[row.skillTypeId, 3]]), []);
    const want = { manufacturing: 1, science: 1, reactions: 1, [row.pool]: 4 };
    assert.deepEqual(got, want, `skill ${row.skillTypeId}`);
  }
});

test('a skill outside the table, or a level outside 0..5, adds nothing', () => {
  assert.deepEqual(slotsOf(new Map([[3380, 5], [SLOT_TABLE[0]!.skillTypeId, 9]]), []), { manufacturing: 1, science: 1, reactions: 1 });
});

test('running jobs are subtracted per pool and a pool never goes below 0', () => {
  const jobs = [
    bareJob(1, { activity: 1 }), bareJob(2, { activity: 1 }), // manufacturing
    bareJob(3, { activity: 3 }), bareJob(4, { activity: 4 }), bareJob(5, { activity: 5 }), bareJob(6, { activity: 8 }), // science
    bareJob(7, { activity: 11 }), // reactions
  ];
  assert.deepEqual(slotsOf(all5(), jobs), { manufacturing: 9, science: 7, reactions: 10 });
  assert.deepEqual(slotsOf(new Map(), jobs), { manufacturing: 0, science: 0, reactions: 0 });
});

test('a paused or ready job holds its slot; a delivered or cancelled one does not; an unknown activity holds none', () => {
  const jobs = [
    bareJob(1, { status: 'paused' }), bareJob(2, { status: 'ready' }), bareJob(3, { status: 'delivered' }), bareJob(4, { status: 'cancelled' }),
    bareJob(5, { activity: 99 }),
  ];
  assert.deepEqual(slotsOf(all5(), jobs), { manufacturing: 9, science: 11, reactions: 11 });
});

test('M8 T1.4: slotTotals is BASE_SLOTS plus the slot skill levels, with no job subtracted', () => {
  assert.deepEqual(slotTotals(new Map()), { manufacturing: 1, science: 1, reactions: 1 });
  assert.deepEqual(slotTotals(all5()), { manufacturing: 11, science: 11, reactions: 11 });
  assert.deepEqual(slotTotals(new Map([[3387, 1], [3406, 1], [45748, 1], [24625, 9]])), { manufacturing: 2, science: 2, reactions: 2 });
});

const NOW_MS = Date.parse('2026-12-06T12:00:00Z');
test('M8 T1.4: busyUntil gives the seconds from now until each slot-holding job of the character frees, per pool, ascending', () => {
  const rows = [
    bareJob(1, { startAt: NOW_MS - 1000, endAt: NOW_MS + 90_500 }), // active, 90.5 s left: 91
    bareJob(2, { status: 'ready', startAt: NOW_MS - 9000, endAt: NOW_MS - 1000 }), // ready: frees now
    bareJob(3, { activity: 3, startAt: NOW_MS - 5000, endAt: NOW_MS + 3_600_000 }), // science
    bareJob(4, { activity: 11, startAt: NOW_MS, endAt: NOW_MS + 7_200_000 }), // reactions
    bareJob(5, { activity: 1, startAt: NOW_MS - 1000, endAt: NOW_MS - 500 }), // active but past its end: 0
  ];
  assert.deepEqual(busyUntil(rows, 90000001, NOW_MS), { manufacturing: [0, 0, 91], science: [3600], reactions: [7200] });
});

test('M8 T1.4: a paused job frees endAt - startAt after now; another character, a corporation, a finished job or an unknown activity hold nothing', () => {
  const rows = [
    bareJob(1, { status: 'paused', startAt: NOW_MS - 50_000_000, endAt: NOW_MS - 50_000_000 + 12_000_000 }),
    bareJob(2, { ownerKey: '90000002', endAt: NOW_MS + 60_000 }),
    bareJob(3, { holder: 'corp', ownerKey: '90000001', endAt: NOW_MS + 60_000 }),
    bareJob(4, { status: 'delivered', endAt: NOW_MS + 60_000 }),
    bareJob(5, { activity: 99, endAt: NOW_MS + 60_000 }),
  ];
  assert.deepEqual(busyUntil(rows, 90000001, NOW_MS), { manufacturing: [12000] });
  assert.deepEqual(busyUntil(rows, 90000003, NOW_MS), {});
});

test('K2.9: a corporation job a pooled character installed holds that character\'s slot; another installer\'s, or an unknown one, holds none; a job id read twice counts once', () => {
  const corp = { holder: 'corp' as const, ownerKey: '98000001' };
  const rows = [
    bareJob(1, { endAt: NOW_MS + 90_500 }),
    bareJob(1, { ...corp, installerId: 90000001, endAt: NOW_MS + 90_500 }),
    bareJob(2, { ...corp, installerId: 90000001, endAt: NOW_MS + 30_000 }),
    bareJob(3, { ...corp, installerId: 90000001, activity: 11, status: 'ready' }),
    bareJob(4, { ...corp, installerId: 90000002, endAt: NOW_MS + 60_000 }),
    bareJob(5, { ...corp, installedByCountedCharacter: false, endAt: NOW_MS + 60_000 }),
    bareJob(6, { ...corp, installerId: 90000001, status: 'delivered', endAt: NOW_MS + 60_000 }),
  ];
  assert.deepEqual(busyUntil(rows, 90000001, NOW_MS), { manufacturing: [30, 91], reactions: [0] });
  assert.deepEqual(busyUntil(rows, 90000002, NOW_MS), { manufacturing: [60] });
  assert.deepEqual(slotJobsOf(rows, 90000001).map((j) => j.jobId), [1, 2, 3, 6], 'the character\'s own and installed corporation rows, each job once');
  assert.deepEqual(slotsOf(all5(), slotJobsOf(rows, 90000001)), { manufacturing: 9, science: 11, reactions: 10 });
  assert.deepEqual(slotsOf(all5(), slotJobsOf(rows, 90000002)), { manufacturing: 10, science: 11, reactions: 11 });
});

test('K2.9: pooled slots look free when the jobs read holds no corporation rows; only a shared corporation read counts them', () => {
  assert.equal(corpSlotsUnread('shared'), false);
  for (const m of ['none', 'sharing-off', undefined] as const) assert.equal(corpSlotsUnread(m), true, String(m));
});

test('M8 T1.4: a slot-holding job with no end time frees at once (Assets has not read its times)', () => {
  assert.deepEqual(busyUntil([bareJob(1), bareJob(2, { status: 'paused' })], 90000001, NOW_MS), { manufacturing: [0, 0] });
});

test('ESI activity ids map to the three pools (9 is the old reactions id)', () => {
  assert.deepEqual([1, 3, 4, 5, 7, 8, 9, 11, 0, 2, 99].map(poolOfActivity),
    ['manufacturing', 'science', 'science', 'science', 'science', 'science', 'reactions', 'reactions', null, null, null]);
});

test('the slot table and the named skills match the local SDE', async (t) => {
  const { sdePath } = (await import(pathToFileURL(engineHelpers).href)) as { sdePath: () => string };
  const sde = sdePath();
  if (!existsSync(sde)) { t.skip(`slot table SDE check skipped: no SDE at ${sde}`); return; }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(sde, { readOnly: true });
  try {
    const SKILL_CATEGORY = 16;
    const typeOf = db.prepare('SELECT t.typeName AS name, g.categoryID AS category FROM invTypes t JOIN invGroups g USING (groupID) WHERE t.typeID = ? AND t.published = 1');
    const attr = db.prepare('SELECT COALESCE(valueInt, valueFloat) AS v FROM dgmTypeAttributes WHERE typeID = ? AND attributeID = ?');
    const attrName = db.prepare('SELECT attributeName AS name FROM dgmAttributeTypes WHERE attributeID = ?');
    const WANT_ATTR = { manufacturing: 'manufacturingSlotBonus', science: 'laboratorySlotsBonus', reactions: 'reactionSlotBonus' } as const;
    for (const row of SLOT_TABLE) {
      const ty = typeOf.get(row.skillTypeId) as { name: string; category: number } | undefined;
      assert.ok(ty, `skill ${row.skillTypeId} is a published type`);
      assert.equal(ty.category, SKILL_CATEGORY, `${row.skillTypeId} ${ty.name} is a skill`);
      assert.equal(ty.name, row.name, `${row.skillTypeId} is ${row.name}`);
      assert.equal((attrName.get(row.slotAttrId) as { name: string } | undefined)?.name, WANT_ATTR[row.pool], `attribute ${row.slotAttrId}`);
      assert.equal((attr.get(row.skillTypeId, row.slotAttrId) as { v: number } | undefined)?.v, 1, `${row.name} adds 1 slot per level`);
    }
    for (const [field, s] of Object.entries(NAMED_SKILLS)) {
      const ty = typeOf.get(s.typeId) as { name: string; category: number } | undefined;
      assert.equal(ty?.name, s.name, `skills.${field} is ${s.name}`);
      assert.equal(ty?.category, SKILL_CATEGORY);
    }
  } finally { db.close(); }
  t.diagnostic(`slot table SDE check ran against ${sde}`);
});

test('withSlotLimits caps per pilot and kind, never raises a count, and is idempotent', () => {
  const slots = new Map<number, SlotCount>([
    [1, { manufacturing: 10, science: 5, reactions: 4 }],
    [2, { manufacturing: 3, science: 3, reactions: 3 }],
  ]);
  const live: Live = { now: 7, skills: {} as Live['skills'], slots };
  const limits = { '1': { manufacturing: 4, science: 9 }, '2': { manufacturing: 0 }, '99': { manufacturing: 1 } };
  const before = JSON.stringify(limits);
  const capped = withSlotLimits(live, limits);
  assert.notEqual(capped, live);
  assert.deepEqual(capped.slots?.get(1), { manufacturing: 4, science: 5, reactions: 4 }, 'a limit above the count keeps the count; no limit keeps the count');
  assert.deepEqual(capped.slots?.get(2), { manufacturing: 0, science: 3, reactions: 3 }, '0 gives 0');
  assert.equal(capped.slots?.has(99), false, 'a limit for a pilot with no live entry adds nothing');
  assert.equal(capped.slots?.size, 2);
  assert.equal(capped.now, 7);
  assert.deepEqual(slots.get(1), { manufacturing: 10, science: 5, reactions: 4 }, 'live slots unchanged');
  assert.equal(JSON.stringify(limits), before, 'limits unchanged');
  assert.equal(withSlotLimits(live, undefined), live);
  assert.equal(withSlotLimits(live, {}), live);
  const noSlots: Live = { now: 1, skills: {} as Live['skills'] };
  assert.equal(withSlotLimits(noSlots, limits), noSlots);
  assert.deepEqual([...withSlotLimits(capped, limits).slots!], [...capped.slots!], 'twice = once');
});

// Slot limits trim the busy lists: a limit C is what the project may hold, other work does not use that budget.
const busyLive = (busy: BusyLists, total = 11): Live => ({
  now: 1, skills: {} as Live['skills'],
  slots: new Map<number, SlotCount>([[1, { manufacturing: total, science: 4, reactions: 4 }]]),
  busy: new Map<number, BusyLists>([[1, busy]]),
});
const secs = (n: number, from = 10): number[] => Array.from({ length: n }, (_, i) => from + i * 10);
const trimmed = (busy: BusyLists, c: number, own?: BusyLists, total = 11): BusyLists | undefined =>
  withSlotLimits(busyLive(busy, total), { '1': { manufacturing: c } }, own === undefined ? undefined : new Map([[1, own]])).busy?.get(1);

test('withSlotLimits: other work takes physical slots but not the project\'s budget', () => {
  assert.deepEqual(trimmed({ manufacturing: secs(8) }, 3), {}, '11 slots, 8 busy with other work, cap 3: 3 are free');
  assert.deepEqual(trimmed({ manufacturing: secs(10) }, 3), { manufacturing: [10, 20] }, 'the 2 earliest-freeing of 10 other entries');
  assert.deepEqual(trimmed({ manufacturing: [80, 10, 70, 20, 60, 30, 50, 40, 90, 100] }, 3), { manufacturing: [10, 20] }, 'unsorted input');
});

test('withSlotLimits: the project\'s own entries stay, then the rest of the pool is other work', () => {
  assert.deepEqual(trimmed({ manufacturing: [15, 35, ...[10, 20, 30, 40, 50, 60, 70, 80]].sort((a, b) => a - b) }, 3, { manufacturing: [15, 35] }), { manufacturing: [15, 35] });
  assert.deepEqual(trimmed({ manufacturing: [5, ...secs(8, 100)] }, 3, { manufacturing: [5] }), { manufacturing: [5] }, '8 other, none over the free part');
  assert.deepEqual(trimmed({ manufacturing: [5, ...secs(9, 100)] }, 3, { manufacturing: [5] }), { manufacturing: [5, 100] }, '9 other: the earliest one counts too');
  assert.deepEqual(trimmed({ manufacturing: secs(5) }, 3, { manufacturing: secs(5) }), { manufacturing: [30, 40, 50] }, 'lowered under 5 own jobs: the 3 latest-freeing');
  assert.deepEqual(trimmed({ manufacturing: secs(8) }, 3, { manufacturing: [999] }), {}, 'an own entry not in the busy list is ignored');
  assert.deepEqual(trimmed({ manufacturing: [10, 10, 20, ...secs(7, 100)] }, 3, { manufacturing: [10] }), { manufacturing: [10, 10] }, 'by value, one own entry at a time: the second 10 is other work and is the earliest of 9');
});

test('withSlotLimits: no trim at C >= T, for an unlimited kind, or a pilot with no limits entry', () => {
  const busy = { manufacturing: secs(8), science: [5, 6] };
  assert.deepEqual(trimmed(busy, 11), busy);
  assert.deepEqual(trimmed(busy, 20), busy);
  assert.deepEqual(trimmed(busy, 3)?.science, [5, 6], 'science has no limit');
  const other = withSlotLimits(busyLive(busy), { '2': { manufacturing: 1 } });
  assert.deepEqual(other.busy?.get(1), busy, 'no limits entry for pilot 1');
  const noSlots: Live = { ...busyLive(busy), slots: new Map([[2, { manufacturing: 2, science: 2, reactions: 2 }]]) };
  assert.deepEqual(withSlotLimits(noSlots, { '1': { manufacturing: 1 } }).busy?.get(1), busy, 'a busy entry with no slots entry');
});

test('withSlotLimits: busy trimming is idempotent and leaves its inputs alone', () => {
  const live = busyLive({ manufacturing: secs(10), science: [1] });
  const before = JSON.stringify([...live.busy!]);
  const own = new Map<number, BusyLists>([[1, { manufacturing: [20, 50] }]]);
  const ownBefore = JSON.stringify([...own]);
  const limits = { '1': { manufacturing: 3 } };
  for (const o of [undefined, own]) {
    const once = withSlotLimits(live, limits, o);
    const twice = withSlotLimits(once, limits, o);
    assert.deepEqual([...twice.busy!], [...once.busy!]);
    assert.deepEqual([...twice.slots!], [...once.slots!]);
  }
  assert.equal(JSON.stringify([...live.busy!]), before);
  assert.equal(JSON.stringify([...own]), ownBefore);
  assert.equal(withSlotLimits({ ...live, busy: undefined }, limits).busy, undefined);
});
