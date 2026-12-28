// The plan-input pieces: skills, cost indices and the plan call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SKILL_LEVELS, NAMED_SKILLS, levelsOf, mergeSkills } from '../src/plan/skills.js';
import type { EsiSkills } from '../src/plan/skills.js';
import { indicesFor, mergeIndices } from '../src/plan/fees.js';
import type { CostIndices, FeeRead } from '../src/prices/fees.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { canonicalJson, inputsHash } from '../src/plan/canonical.js';
import { PlanRefusal, facilityOf, fromDraft } from '../src/plan/input.js';
import { buildSnapshots } from '../src/plan/snapshots.js';
import { CARRIED_NOTE, buildPlanCall, planOnce } from '../src/plan/run.js';
import { CARRIED_KEYS } from '../src/plan/input.js';
import { busyUntil, slotTotals } from '../src/plan/slots.js';
import { buildTrackInput } from '../src/track/input.js';
import type { Revision } from '../src/store/schema.js';
import { bareJob } from './fakes/assets.js';
import { ENGINE_HELPER } from './fakes/oracle.js';
import { basisOf } from '../src/plan/basis.js';
import { STAGES, labelNodes, nodeLabel } from '../src/plan/labels.js';
import type { LabelClient, LabelNode } from '../src/plan/labels.js';
import { MAX_HUNDREDTHS } from '../src/prices/hubs.js';
import type { PriceCell } from '../src/prices/cache.js';
import type { FacilityProfile } from '../src/store/schema.js';
import { blueprintRow, stockRow } from './fakes/assets.js';
import { PLACE, goldenDraft, goldenLive } from './fakes/plan-golden.js';

const PLAN_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'plan');

// ---- skills

const esi = (rows: [number, number][]): EsiSkills => ({ skills: rows.map(([skill_id, lvl]) => ({ skill_id, active_skill_level: lvl, trained_skill_level: 5 })) });
const IND = NAMED_SKILLS.industry.typeId;
const ADV = NAMED_SKILLS.advancedIndustry.typeId;
const REACT = NAMED_SKILLS.reactions.typeId;

test('the named skills are the SDE ids of Industry, Advanced Industry, Reactions, Science, Research and Metallurgy', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(NAMED_SKILLS).map(([k, v]) => [k, v.typeId])),
    { industry: 3380, advancedIndustry: 3388, reactions: 45746, science: 3402, research: 3403, metallurgy: 3409 });
  assert.equal(MAX_SKILL_LEVELS, 64);
});

test('the best active level per skill over the characters; every named field set, 0 when untrained', () => {
  const s = mergeSkills(new Map([
    [1, esi([[IND, 5], [ADV, 2], [11433, 3]])],
    [2, esi([[IND, 3], [ADV, 4], [REACT, 1], [11433, 4]])],
  ]));
  assert.deepEqual(s, { industry: 5, advancedIndustry: 4, reactions: 1, science: 0, research: 0, metallurgy: 0, levels: { 11433: 4 } });
});

test('active, not trained, level counts (an alpha clone caps it)', () => {
  const s = mergeSkills(new Map([[1, { skills: [{ skill_id: IND, active_skill_level: 2, trained_skill_level: 5 }] }]]));
  assert.equal(s.industry, 2);
});

test('no characters give all named skills 0 and no levels', () => {
  assert.deepEqual(mergeSkills(new Map()), { industry: 0, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0 });
});

test('levels hold only the time skills, trained above 0, never a named skill or another one', () => {
  const s = mergeSkills(new Map([[1, esi([[3388, 5], [11433, 0], [11443, 2], [3392, 5], [99999, 5]])]]));
  assert.deepEqual(s.levels, { 11443: 2 });
});

test('levelsOf ignores rows that are not a skill id and a level 0..5', () => {
  const bad = { skills: [{ skill_id: 3380, active_skill_level: 6 }, { skill_id: -1, active_skill_level: 1 }, { skill_id: 3402, active_skill_level: 1.5 }, { skill_id: 3403, active_skill_level: 2 }, null] } as unknown as EsiSkills;
  assert.deepEqual([...levelsOf(bad)], [[3403, 2]]);
  assert.deepEqual([...levelsOf({} as EsiSkills)], []);
});

// ---- cost indices

const JITA_SYS = 30000142;
const AMARR_SYS = 30002187;
const live: CostIndices = new Map([[JITA_SYS, { '1': 500, '8': 700 }], [AMARR_SYS, { '1': 300 }]]);
const prof = (label: string, systemId: number, costIndexE4?: Record<string, number>) => ({ label, systemId, ...(costIndexE4 ? { costIndexE4 } : {}) });

test('two profiles on one system whose overrides disagree for one activity are refused, naming both labels', () => {
  const r = mergeIndices([prof('Raitaru A', JITA_SYS, { '1': 100 }), prof('Azbel B', JITA_SYS, { '1': 200 })], live);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0]!, /Raitaru A/);
  assert.match(r.refused[0]!, /Azbel B/);
  assert.match(r.refused[0]!, /manufacturing/);
  assert.deepEqual(r.indices, {});
});

test('overrides for different activities on one system, or equal overrides, do not conflict', () => {
  const r = mergeIndices([prof('A', JITA_SYS, { '1': 100 }), prof('B', JITA_SYS, { '8': 900 }), prof('C', JITA_SYS, { '1': 100 })], live);
  assert.deepEqual(r.refused, []);
  assert.deepEqual(r.indices, { [JITA_SYS]: { 1: 100, 8: 900 } });
});

test('one profile per system gives one row, the live value where no override names the activity', () => {
  const r = mergeIndices([prof('A', JITA_SYS), prof('B', AMARR_SYS, { '1': 50 })], live);
  assert.deepEqual(r.refused, []);
  assert.deepEqual(r.indices, { [JITA_SYS]: { 1: 500, 8: 700 }, [AMARR_SYS]: { 1: 50 } });
});

test('an invalid override is ignored, never a conflict', () => {
  const r = mergeIndices([prof('A', JITA_SYS, { '1': 100 }), prof('B', JITA_SYS, { '1': 20000 })], live);
  assert.deepEqual(r.refused, []);
  assert.deepEqual(r.indices, { [JITA_SYS]: { 1: 100, 8: 700 } });
});

test('indicesFor reads the live indices from the fee source; a failed read keeps the overrides and names the error', async () => {
  const ok: FeeRead<CostIndices> = { ok: true, data: live, fetchedAt: '', expiresAt: '' };
  const good = await indicesFor([prof('A', AMARR_SYS)], { costIndices: () => Promise.resolve(ok) });
  assert.deepEqual(good, { indices: { [AMARR_SYS]: { 1: 300 } }, refused: [] });
  const fail: FeeRead<CostIndices> = { ok: false, error: { code: 'esi_error', at: '' } };
  const bad = await indicesFor([prof('A', AMARR_SYS, { '1': 50 }), prof('B', JITA_SYS)], { costIndices: () => Promise.resolve(fail) });
  assert.deepEqual(bad, { indices: { [AMARR_SYS]: { 1: 50 } }, refused: [], error: 'esi_error' });
});

// ---- the plan call

const P1 = 1_035_000_007_946;
const prof1: FacilityProfile = { id: '0193a5b0-7e00-7000-8000-0000000000aa', label: 'S', kind: 'structure', structureTypeId: 35827, structureId: P1,
  systemId: 30000021, security: 'null', rigTypeIds: [37146], taxE4: 100, activityTaxE4: { '1': 50 }, costIndexE4: { '1': 10 }, rigOverlap: 'sum', source: {} };
const refusal = (code: string) => (e: unknown) => e instanceof PlanRefusal && e.code === code;
const SKILLS0 = { industry: 0, advancedIndustry: 0, reactions: 0, science: 0, research: 0, metallurgy: 0 };

test('canonicalJson sorts keys by code unit, drops undefined properties, writes bigint as digits and no whitespace', () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'x'], B: { z: undefined, y: 2n ** 70n } }),
    '{"B":{"y":1180591620717411303424},"a":[true,null,"x"],"b":1}');
  assert.equal(canonicalJson('é '), JSON.stringify('é '));
});

test('canonicalJson refuses what has no single JSON text', () => {
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  for (const v of [NaN, Infinity, undefined, () => 1, Symbol('s'), [undefined], new Map(), new Set(), new Date(0), cyc, { a: [1, () => 1] }]) {
    assert.throws(() => canonicalJson(v), TypeError, String(typeof v));
  }
});

test('inputsHash is 64 lowercase hex over canonicalJson({input, basis}); key order does not change it, the basis does', async () => {
  const h1 = await inputsHash({ a: 1, b: { c: 2, d: 3 } }, null);
  const h2 = await inputsHash({ b: { d: 3, c: 2 }, a: 1 }, null);
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.equal(h1, h2);
  assert.notEqual(await inputsHash({ a: 1, b: { c: 2, d: 3 } }, { rev: 1 }), h1);
  let seen = '';
  await inputsHash({ z: 1, a: 2n }, null, (b) => { seen = new TextDecoder().decode(b); return Promise.resolve(new Uint8Array([0, 255, 16]).buffer); });
  assert.equal(seen, '{"basis":null,"input":{"a":2,"z":1}}');
  assert.equal(await inputsHash({}, null, () => Promise.resolve(new Uint8Array([0, 255, 16]).buffer)), '00ff10');
});

test('fromDraft drops skills, keeps the carried fields, maps each profile to an engine facility and clones the draft', () => {
  const draft = { input: { targets: [{ typeId: 11567, quantity: 1 }], skills: SKILLS0, reserve: { reserve: true }, priceBasis: 'depth', assign: { 'activity:1': prof1.id } }, profiles: [prof1] };
  const input = fromDraft(draft);
  assert.equal('skills' in input, false);
  assert.deepEqual(input.reserve, { reserve: true });
  assert.equal(input.priceBasis, 'depth');
  assert.deepEqual(input.facilities, { [prof1.id]: { structureTypeId: 35827, rigTypeIds: [37146], security: 'null', placeId: P1, systemId: 30000021, taxE4: 100, activityTaxE4: { '1': 50 } } });
  (input.targets as { quantity: number }[])[0]!.quantity = 9;
  (input.facilities as Record<string, { rigTypeIds: number[] }>)[prof1.id]!.rigTypeIds.push(1);
  assert.equal(draft.input.targets[0]!.quantity, 1);
  assert.deepEqual(prof1.rigTypeIds, [37146]);
});

test('facilityOf: a legacy NPC profile that holds rigs, services and tax plans with none of them (ind-ux F2)', () => {
  const npc = { id: 'n', label: 'N', kind: 'npc', stationId: 60003760, systemId: 30000142, security: 'high', rigTypeIds: [37146], services: [35877], taxE4: 100, activityTaxE4: { '1': 50 }, source: {} } as unknown as FacilityProfile;
  const out = JSON.stringify(facilityOf(npc));
  assert.ok(out.includes('"rigTypeIds":[]'));
  for (const k of ['services', 'taxE4', 'activityTaxE4', '37146']) assert.ok(!out.includes(k), k);
  assert.ok(JSON.stringify(facilityOf({ ...npc, kind: 'structure', structureTypeId: 35827 } as FacilityProfile)).includes('"rigTypeIds":[37146]'), 'a structure keeps its rigs');
});

test('facilityOf: an NPC station is the engine baseline 0 at its station; a structure without a type is refused', () => {
  const npc: FacilityProfile = { id: 'n', label: 'N', kind: 'npc', stationId: 60003760, systemId: 30000142, security: 'high', rigTypeIds: [], source: {} };
  assert.deepEqual(facilityOf(npc), { structureTypeId: 0, rigTypeIds: [], security: 'high', placeId: 60003760, systemId: 30000142 });
  const bare: FacilityProfile = { ...prof1, structureTypeId: undefined } as unknown as FacilityProfile;
  delete (bare as { structureTypeId?: number }).structureTypeId;
  assert.throws(() => facilityOf(bare), refusal('no_structure_type'));
  assert.deepEqual(facilityOf({ ...prof1, services: [35877], exordium: true, sovUpgradeConfirmed: false }).services, [35877]);
});

test('fromDraft refuses a key that is not a plan input', () => {
  assert.throws(() => fromDraft({ input: { targets: [], nodes: [] } }), (e: unknown) => refusal('not_input')(e) && /start the project again/.test((e as Error).message));
});

test('buildSnapshots: ship rows left out, owners summed per place and type; rows without ME/TE skipped; copies keep runs', () => {
  const s = buildSnapshots({ now: 0, skills: SKILLS0,
    stock: [stockRow(34, P1, 10), stockRow(34, P1, 5, { ownerKey: '2' }), stockRow(34, P1, 99, { flagClass: 'ship' }), stockRow(35, 7, 1)],
    blueprints: [blueprintRow(11568, P1), blueprintRow(21010, P1, { kind: 'copy', me: 8, te: 16, runs: 40 }), blueprintRow(21010, P1, { me: null, te: null }), blueprintRow(1, P1, { me: 11 }), blueprintRow(2, P1, { te: 21 })] });
  assert.deepEqual(s.stock, { [P1]: { 34: 15 }, 7: { 35: 1 } });
  assert.deepEqual(s.blueprints, [{ type: 11568, me: 10, te: 20, runs: 0, isCopy: false, place: P1 }, { type: 21010, me: 8, te: 16, runs: 40, isCopy: true, place: P1 }]);
});

test('buildSnapshots: prices from the cache, an own price wins with source own; empty sources give no key at all', () => {
  const now = 1000;
  const s = buildSnapshots({ now, skills: SKILLS0, ownPrices: { '35': '77' },
    prices: [
      { typeId: 34, state: 'depth', pending: false, depth: { ladder: [{ price: 5n, qty: 2n, orderId: 9n }], fetchedAt: '', expiresAt: new Date(now + 1).toISOString(), pages: 1 } },
      { typeId: 35, state: 'estimate', pending: false, estimate: { unit: 9n, asOf: '', hub: 'jita' } },
      { typeId: 36, state: 'none', pending: false },
    ] });
  assert.deepEqual(s.prices, { 34: { unit: 5n, ladder: [{ price: 5n, qty: 2n, orderId: 9n }], source: 'depth' }, 35: { unit: 77n, source: 'own' } });
  assert.deepEqual(buildSnapshots({ now, skills: SKILLS0 }), {});
  assert.deepEqual(buildSnapshots({ now, skills: SKILLS0, ownPrices: { '40': '0' } }).prices, { 40: { unit: 0n, source: 'own' } });
});

test('buildSnapshots: ISK at MAX_HUNDREDTHS passes, one hundredth more is refused naming the type, a malformed own price too', () => {
  const ok = buildSnapshots({ now: 0, skills: SKILLS0, ownPrices: { '34': String(MAX_HUNDREDTHS) }, adjustedPrices: new Map([[35, MAX_HUNDREDTHS]]) });
  assert.deepEqual(ok, { prices: { 34: { unit: MAX_HUNDREDTHS, source: 'own' } }, adjustedPrices: { 35: MAX_HUNDREDTHS } });
  const over = String(MAX_HUNDREDTHS + 1n);
  assert.throws(() => buildSnapshots({ now: 0, skills: SKILLS0, ownPrices: { '34': over } }), (e: unknown) => refusal('isk_out_of_range')(e) && /34/.test((e as Error).message));
  assert.throws(() => buildSnapshots({ now: 0, skills: SKILLS0, adjustedPrices: new Map([[35, MAX_HUNDREDTHS + 1n]]) }), (e: unknown) => refusal('isk_out_of_range')(e) && /35/.test((e as Error).message));
  for (const bad of ['1.5', '-1', '01', ' 1', '1e3']) assert.throws(() => buildSnapshots({ now: 0, skills: SKILLS0, ownPrices: { '34': bad } }), refusal('isk_out_of_range'), bad);
  const cell = (unit: bigint, qty = 1n): PriceCell => ({ typeId: 36, state: 'depth', pending: false, depth: { ladder: [{ price: unit, qty }], fetchedAt: '', expiresAt: new Date(10).toISOString(), pages: 1 } });
  assert.throws(() => buildSnapshots({ now: 0, skills: SKILLS0, prices: [cell(MAX_HUNDREDTHS + 1n)] }), refusal('isk_out_of_range'));
  assert.throws(() => buildSnapshots({ now: 0, skills: SKILLS0, prices: [cell(1n, MAX_HUNDREDTHS + 1n)] }), refusal('quantity_out_of_range'));
  assert.throws(() => buildSnapshots({ now: 0, skills: SKILLS0, prices: [cell(0n)] }), refusal('isk_out_of_range'), 'an order at price 0');
  assert.throws(() => buildSnapshots({ now: 0, skills: SKILLS0, stock: [stockRow(34, P1, 1e15), stockRow(34, P1, 1, { ownerKey: '2' })] }), refusal('quantity_out_of_range'));
});

test('buildSnapshots: fees, indices and slots go through as engine maps', () => {
  const s = buildSnapshots({ now: 0, skills: SKILLS0, adjustedPrices: new Map([[34, 400n]]), indices: { 30000021: { 1: 500 } },
    slots: new Map([[90000001, { manufacturing: 11, science: 11, reactions: 11 }]]) });
  assert.deepEqual(s, { adjustedPrices: { 34: 400n }, indices: { 30000021: { 1: 500 } }, slots: { 90000001: { manufacturing: 11, science: 11, reactions: 11 } } });
});

test('M8 T1.4: buildSnapshots sends slot totals, busyUntil per character and each character\'s skills; empty ones are left out', () => {
  const sk = { ...SKILLS0, industry: 5 };
  const s = buildSnapshots({ now: 0, skills: SKILLS0, slots: new Map([[101, { manufacturing: 2, science: 2, reactions: 2 }]]),
    busy: new Map([[101, { manufacturing: [86400, 172800] }], [102, {}]]), charSkills: new Map([[101, sk]]) });
  assert.deepEqual(s, { slots: { 101: { manufacturing: 2, science: 2, reactions: 2 } }, busyUntil: { 101: { manufacturing: [86400, 172800] } }, skills: { 101: sk } });
  assert.deepEqual(buildSnapshots({ now: 0, skills: SKILLS0, busy: new Map(), charSkills: new Map() }), {});
});

test('M8 T1.4: the Plan call sends each character\'s skills only when the input names a character (an assignment unit or an assist pin)', () => {
  const sk = { ...SKILLS0, industry: 5 };
  const live = { now: 0, skills: SKILLS0, charSkills: new Map([[101, sk]]) };
  assert.equal(buildPlanCall({ targets: [] }, live).params.snapshots, undefined, 'no character on any node: no input_not_used');
  assert.equal(buildPlanCall({ targets: [], assignmentUnit: {} }, live).params.snapshots, undefined, 'an empty unit names no character');
  assert.deepEqual(buildPlanCall({ targets: [], assignmentUnit: { components: { member: 'a', characterId: 101 } } }, live).params.snapshots, { skills: { 101: sk } });
  assert.deepEqual(buildPlanCall({ targets: [], assistPins: [{ target: '1:1', characterId: 101 }] }, live).params.snapshots, { skills: { 101: sk } });
});

test('buildPlanCall: carried fields stay out of the call with one note each, skills come from live, snapshots only when any', () => {
  const unit = { components: { member: 'alpha', characterId: 101 } };
  const pins = [{ target: '4051:1', characterId: 101, startAfter: 1 }];
  const input = { targets: [{ typeId: 11567, quantity: 1 }], reserve: { reserve: true }, assignmentUnit: unit, assistPins: pins, priceBasis: 'depth' };
  const { params, notes } = buildPlanCall({ ...input, skills: { ...SKILLS0, industry: 5 } }, { now: 0, skills: SKILLS0 });
  assert.deepEqual(params, { targets: [{ typeId: 11567, quantity: 1 }], assignmentUnit: unit, assistPins: pins, skills: SKILLS0 });
  assert.deepEqual([...CARRIED_KEYS], ['reserve', 'priceBasis']);
  assert.deepEqual(notes.map((n) => n.split(':')[0]), ['reserve']);
  assert.match(notes[0]!, /kept with the plan but not sent to engine 2\.2\.0/);
  assert.match(CARRIED_NOTE, /2\.2\.0/);
  assert.deepEqual(input.reserve, { reserve: true }, 'the input is not changed');
  assert.deepEqual(Object.keys(buildPlanCall({}, { now: 0, skills: SKILLS0, adjustedPrices: new Map([[34, 1n]]) }).params), ['skills', 'snapshots']);
});

test('planOnce: the golden call over the fake Assets is the requests.ndjson Plan line, and the stored input has no skills', async () => {
  const sent: unknown[] = [];
  const out = await planOnce({ plan: (p) => { sent.push(p); return Promise.resolve({ ok: 1 }); } }, goldenDraft(), await goldenLive());
  assert.equal(sent.length, 1);
  assert.equal('skills' in out.input, false);
  assert.equal(out.input.priceBasis, 'depth');
  assert.deepEqual(out.result, { ok: 1 });
  const line = readFileSync(join(PLAN_FIXTURES, 'requests.ndjson'), 'utf8').split('\n').find((l) => l.includes('"plan-avatar"'))!;
  assert.equal(`{"id":"plan-avatar","op":"Plan","params":${canonicalJson(sent[0])}}` === line, true, 'the fixture line is the call the builder makes');
  const snaps = (sent[0] as { snapshots: { stock: Record<number, Record<number, number>> } }).snapshots;
  assert.deepEqual(snaps.stock, { [PLACE]: { 2870: 1000, 21009: 50 } });
});

// Through the real engine: the oracle line plan-assignment-unit built from live rows (slot skill levels, running jobs, each
// character's skills) is the oracle's own request, and the engine answers it with the native answer: the first job of the assigned
// character starts when its first busy slot frees.
const SLOT_LEVEL_1 = new Map([[3387, 1], [3406, 1], [45748, 1]]);
type Line = { id: string; params: Record<string, unknown> & { skills: typeof SKILLS0; snapshots: Record<string, unknown> } };
type Jobs = { jobs: { key: string; start: number; end: number; characterId?: number; member?: string }[] };

test('M8 T1.4: live slots, running jobs and skills give the plan-assignment-unit request, and the engine answers it as the native runner does', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  const why: string = h.missingDist() || h.missingData();
  if (why) { t.skip(`needs the module and the data checkout: ${why}`); return; }
  const raw = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith('{"id":"plan-assignment-unit"'))!;
  const line = JSON.parse(raw) as Line;
  const { skills, snapshots: _s, ...input } = line.params;
  const now = Date.parse('2026-12-06T12:00:00Z');
  const rows = [bareJob(1, { ownerKey: '101', startAt: now - 1000, endAt: now + 86_400_000 }), bareJob(2, { ownerKey: '101', startAt: now - 1000, endAt: now + 172_800_000 })];
  const live = { now, skills, slots: new Map([[101, slotTotals(SLOT_LEVEL_1)]]), busy: new Map([[101, busyUntil(rows, 101, now)]]), charSkills: new Map([[101, skills]]) };
  const { params, notes } = buildPlanCall(input, live);
  assert.deepEqual(notes, []);
  assert.equal(canonicalJson(params) === canonicalJson(line.params), true, 'the built call is the oracle request');
  const { client } = await h.realClient();
  let got: Jobs;
  try { got = (await client.plan(params)) as Jobs; } finally { client.dispose(); }
  const native = (JSON.parse((h.nativeAnswers([raw]) as string[])[0]!) as { result: Jobs }).result;
  const first = (r: Jobs) => r.jobs.filter((j) => j.characterId === 101).sort((a, b) => a.start - b.start)[0]!;
  assert.deepEqual(first(got), first(native));
  assert.equal(first(got).start, 86400, 'the first job waits for the first busy slot');
  assert.equal(JSON.stringify(got.jobs) === JSON.stringify(native.jobs), true, 'every job equals the native answer');
});

// The Plan call and the Track basis plan (no basis, so Track plans the stored input) give the same jobs for an input with an
// assignment unit and an assist pin.
test('M8 T1.4 (C19 D4): planOnce and the Track basis plan give the same jobs for an input with an assignmentUnit and assistPins', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  const why: string = h.missingDist() || h.missingData();
  if (why) { t.skip(`needs the module and the data checkout: ${why}`); return; }
  const raw = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith('{"id":"plan-assist-pins"'))!;
  const line = JSON.parse(raw) as Line;
  const { skills, snapshots: _s, ...input } = line.params;
  const now = Date.parse('2026-12-06T12:00:00Z');
  const live = { now, skills, slots: new Map([[101, slotTotals(new Map())], [102, slotTotals(new Map())]]), charSkills: new Map([[101, skills], [102, skills]]) };
  const rev = { id: 'x', rev: 1, baseRev: null, createdAt: now, basis: null, sdeBuild: '3682781_20261110', engineVersion: '2.2.0', inputsHash: '', input } as unknown as Revision;
  const { client } = await h.realClient();
  let plan: Jobs; let track: { plan: Jobs };
  try {
    plan = (await planOnce(client, { input }, live)).result as Jobs;
    track = (await client.track(buildTrackInput(rev, [], { ...live, stockAsOf: null, jobsAsOf: null }))) as { plan: Jobs };
  } finally { client.dispose(); }
  assert.ok(plan.jobs.some((j) => j.characterId === 101) && plan.jobs.some((j) => j.characterId === 102), 'the plan assigns both characters');
  assert.equal(JSON.stringify(plan.jobs) === JSON.stringify(track.plan.jobs), true, 'the same jobs');
});

// The native answer to the golden call (test/fixtures/plan, scripts/make-plan-fixtures.mjs). Asserts compare booleans, never a large value.
type PlanNode = { typeId: number; kind: string; demand: number; stock?: number; runs: number; blueprint?: { typeId: number; source: string; me: number; te: number }; buyCost?: number };
type PlanAnswer = { nodes: PlanNode[]; buyList: { typeId: number; quantity: number; cost?: number }[]; warnings: { code: string; typeId?: number; detail?: string }[] };
const planText = (): string => readFileSync(join(PLAN_FIXTURES, 'native.ndjson'), 'utf8');
const planAnswer = (): PlanAnswer => {
  const a = JSON.parse(planText().split('\n')[1]!) as { id: string; ok: boolean; result: PlanAnswer };
  assert.equal(a.id === 'plan-avatar' && a.ok, true);
  return a.result;
};

test('plan fixture: the engine reads every field sent and plans from the snapshots', () => {
  const r = planAnswer();
  assert.equal(r.warnings.some((w) => w.code === 'input_not_used'), false, 'no input_not_used');
  const node = (t: number): PlanNode => r.nodes.find((n) => n.typeId === t)!;
  const av = node(11567);
  assert.equal(av.blueprint?.source === 'owned' && av.blueprint.me === 10 && av.blueprint.te === 20, true, 'the owned BPO is used');
  const eng = node(21009);
  assert.equal(eng.stock === 50 && eng.runs === eng.demand - 50, true, 'both owners count, so 50 fewer runs');
  assert.equal(eng.blueprint?.source === 'owned' && eng.blueprint.me === 8, true, 'the owned copy is used; the row without ME is not');
  const pi = node(2870);
  assert.equal(pi.stock === 1000, true, 'the ship row and the row at another place do not count');
  assert.equal(r.buyList.find((b) => b.typeId === 2870)?.quantity === pi.demand - 1000, true);
  const buy = (t: number) => r.buyList.find((b) => b.typeId === t)!;
  assert.equal(buy(36).cost === buy(36).quantity * 9000, true, 'the own price wins over the estimate');
  assert.equal(buy(35).cost === buy(35).quantity * 1200, true, 'the estimate is the top-of-book price');
  assert.equal(buy(34).cost === 1_000_000 * 500 + (buy(34).quantity - 1_000_000) * 600, true, 'Tritanium walks the depth ladder');
  assert.equal(r.warnings.some((w) => w.code === 'price_top_of_book' && w.typeId === 34), false);
  assert.equal(r.warnings.some((w) => w.code === 'index_missing' && /system 30000021/.test(w.detail ?? '')), false, 'the Sotiyo system has its index');
  assert.equal(r.warnings.some((w) => w.code === 'slots_short' && /11 slots/.test(w.detail ?? '')), true, 'the slot snapshot is read');
});

test('plan fixture: native.ndjson equals a fresh engine run of requests.ndjson', { timeout: 900_000 }, async (t) => {
  const engine = join(PLAN_FIXTURES, '..', '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
  const h = await import(pathToFileURL(engine).href);
  const lines = readFileSync(join(PLAN_FIXTURES, 'requests.ndjson'), 'utf8').split('\n').filter((l) => l !== '');
  if (!h.missingDist()) {
    const { client } = await h.realClient();
    let fresh = '';
    try {
      for (const line of lines) fresh += (await client.raw(line)) + '\n';
    } finally {
      client.dispose();
    }
    const { firstDiff } = await import(pathToFileURL(join(dirname(engine), 'json-text.mjs')).href);
    const at: number = firstDiff(fresh, planText());
    assert.equal(at === -1, true, `the module answers differ from native.ndjson at byte ${at}`);
    return;
  }
  if (h.missingData()) { t.skip(`no dist and no data checkout: ${h.missingData()}`); return; }
  const r = spawnSync(process.execPath, [join(PLAN_FIXTURES, '..', '..', '..', 'scripts', 'make-plan-fixtures.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status === 0, true, `--check exit ${r.status}: ${(r.stderr || '').slice(0, 400)}`);
});

// Labels and stages.
const node = (typeId: number, kind: string, depth = 1, stage?: string): LabelNode => ({ typeId, kind, depth, ...(stage === undefined ? {} : { stage }) });

test('M8 T1.3 (D2): labelNodes copies the engine node.stage; a node with no stage, or one this version does not know, has none', async () => {
  assert.deepEqual([...STAGES], ['invention', 'pi', 'reactions', 'components', 'capital-components', 'hull-assembly']);
  const { client } = fakeLabels({}, {});
  const nodes: LabelNode[] = [
    { ...named(11567, 'manufacturing', 'Avatar', 30, 6, 0), stage: 'hull-assembly' },
    { ...named(11399, 'manufacturing', 'Morphite Part', 334, 17) },
    { ...named(16670, 'reaction', 'Crystalline Carbonide', 429, 4), stage: 'reactions' },
    { ...named(2393, 'schematic', 'Bacteria', 1042, 43), stage: 'pi' },
    { ...named(587, 'manufacturing', 'Rifter', 25, 6, 2), stage: 'shipyard' },
  ];
  const m = await labelNodes(nodes, client);
  assert.deepEqual([...m.values()].map((l) => l.stage), ['hull-assembly', null, 'reactions', 'pi', null]);
});

interface Call { op: 'recipe' | 'search'; arg: unknown }
function fakeLabels(recipes: Record<number, unknown>, hits: Record<string, unknown>): { client: LabelClient; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    client: {
      recipe: (p) => { calls.push({ op: 'recipe', arg: p }); return p.typeId in recipes ? Promise.resolve(recipes[p.typeId]) : Promise.reject(new Error('unknown type')); },
      search: (p) => { calls.push({ op: 'search', arg: p }); return Promise.resolve(hits[p.text] ?? []); },
    },
  };
}

test('labelNodes: Recipe name, then an exact-name Search keeping the same typeId; misses warn and never guess; cached per client', async () => {
  const { client, calls } = fakeLabels(
    { 1: { typeId: 1, name: 'Alpha' }, 2: { typeId: 2, name: 'Beta' }, 3: { typeId: 3, name: '' }, 5: { typeId: 5, name: 'Gamma Blueprint', blueprint: true }, 6: { typeId: 6, name: '12345' } },
    { Alpha: [{ typeId: 1, name: 'Alpha', group: 873, category: 17 }], Beta: [{ typeId: 7, name: 'Beta', group: 334, category: 17 }, { typeId: 8, name: 'Beta II', group: 334, category: 17 }] },
  );
  const nodes = [node(1, 'manufacturing', 1, 'capital-components'), node(2, 'manufacturing'), node(3, 'manufacturing'), node(4, 'manufacturing'), node(5, 'invention', 1, 'invention'), node(6, 'manufacturing')];
  const m = await labelNodes(nodes, client);
  assert.deepEqual(m.get(1), { name: 'Alpha', groupId: 873, categoryId: 17, stage: 'capital-components' });
  assert.deepEqual(m.get(2), { name: 'Beta', groupId: null, categoryId: null, stage: null, warning: 'label-no-group' }, 'a hit of another type is never used');
  assert.deepEqual(m.get(3), { name: null, groupId: null, categoryId: null, stage: null, warning: 'label-no-name' }, 'an empty name');
  assert.deepEqual(m.get(4), { name: null, groupId: null, categoryId: null, stage: null, warning: 'label-no-name' }, 'a failed Recipe');
  assert.deepEqual(m.get(5), { name: 'Gamma Blueprint', groupId: null, categoryId: null, stage: 'invention' }, 'a blueprint node is name-only, no warning');
  assert.deepEqual(m.get(6), { name: '12345', groupId: null, categoryId: null, stage: null, warning: 'label-no-group' }, 'a numeric name is never searched');
  const texts = calls.filter((c) => c.op === 'search').map((c) => c.arg as { text: string; kind: string; limit: number });
  assert.deepEqual(texts, [{ text: 'Alpha', kind: 'any', limit: 50 }, { text: 'Beta', kind: 'any', limit: 50 }], 'no Search for a missing name, a blueprint or a numeric text');
  const before = calls.length;
  const again = await labelNodes([node(1, 'manufacturing', 0, 'hull-assembly')], client);
  assert.equal(calls.length - before, 0, 'a resolved type is not asked again; the failed Recipe of type 4 is not cached');
  assert.equal(again.get(1)?.stage, 'hull-assembly', 'the stage follows the node, the cache holds only the lookup');
  await labelNodes([node(4, 'manufacturing')], client);
  assert.equal(calls.filter((c) => c.op === 'recipe' && (c.arg as { typeId: number }).typeId === 4).length, 2, 'a failed lookup is retried');
});

test('labelNodes: every node of the five oracle targets resolves through the real WASM, no warning; blueprint nodes are name-only', { timeout: 900_000 }, async (t) => {
  const engine = join(PLAN_FIXTURES, '..', '..', '..', '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
  const h = await import(pathToFileURL(engine).href);
  const why: string = h.missingDist() || h.missingData();
  if (why) { t.skip(`labels oracle case needs the module and the data checkout: ${why}`); return; }
  const { client } = await h.realClient();
  const texts: string[] = [];
  const recipes: number[] = [];
  const spy: LabelClient = { recipe: (p) => { recipes.push(p.typeId); return client.recipe(p); }, search: (p) => { texts.push(p.text); return client.search(p); } };
  try {
    for (const g of h.GOLDENS as string[]) {
      const plan = JSON.parse(h.goldenPlan(g)) as { nodes: (LabelNode & { key: string })[] };
      const before = recipes.length;
      const m = await labelNodes(plan.nodes, spy);
      // 2.1.0 names its nodes: only a blueprint node with an empty name may ask Recipe, once per type.
      const unnamed = new Set(plan.nodes.filter((n) => n.name === '' || n.name === undefined).map((n) => n.typeId));
      assert.ok(recipes.length - before <= unnamed.size, `${g} asks Recipe only for unnamed nodes`);
      for (const t of recipes.slice(before)) assert.ok(unnamed.has(t), `${g} Recipe for the named type ${t}`);
      for (const n of plan.nodes) {
        const l = m.get(n.typeId);
        assert.ok(l, `${g} ${n.key} has a label`);
        assert.equal(l.warning, undefined, `${g} ${n.key} (type ${n.typeId}) warns ${l.warning}`);
        assert.equal(typeof l.name === 'string' && l.name !== '', true, `${g} ${n.key} has a name`);
        if (n.kind === 'invention' || n.kind === 'copy') assert.deepEqual([l.groupId, l.categoryId, l.stage], [null, null, 'invention'], `${g} ${n.key} is name-only`);
        else assert.equal(Number.isInteger(l.groupId) && Number.isInteger(l.categoryId), true, `${g} ${n.key} has a group and a category`);
      }
      const root = plan.nodes.find((n) => n.depth === 0);
      assert.equal(m.get(root!.typeId)?.stage, g === 'fermionic' ? 'reactions' : 'hull-assembly', `${g} root stage`);
    }
    assert.deepEqual(texts, [], 'the 2.1.0 answer carries group and category: no Search');
  } finally {
    client.dispose();
  }
});

test('inputsHash names a missing crypto.subtle instead of a raw TypeError', async () => {
  const d = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  try {
    await assert.rejects(() => inputsHash({}, null), (e: unknown) => e instanceof Error && !(e instanceof TypeError) && /crypto\.subtle is not available/.test(e.message));
  } finally {
    Object.defineProperty(globalThis, 'crypto', d);
  }
});

test('fromDraft stores only the profiles the plan references; an unused profile changes neither facilities nor inputsHash', async () => {
  const other: FacilityProfile = { ...prof1, id: '0193a5b0-7e00-7000-8000-0000000000bb', label: 'Unused' };
  const base = { input: { targets: [{ typeId: 11567, quantity: 1 }], assign: { 'activity:1': prof1.id } } };
  const a = fromDraft({ ...base, profiles: [prof1] });
  const b = fromDraft({ ...base, profiles: [prof1, other] });
  assert.deepEqual(Object.keys(b.facilities as object), [prof1.id]);
  assert.equal(await inputsHash(a, null), await inputsHash(b, null));
  assert.equal(fromDraft({ input: { targets: [] }, profiles: [other] }).facilities, undefined);
});

test('labelNodes: a Search that throws for one node warns for that node only, is not cached and the other nodes still get labels', async () => {
  const { client, calls } = fakeLabels({ 1: { typeId: 1, name: 'Alpha' }, 2: { typeId: 2, name: 'Beta' } }, { Beta: [{ typeId: 2, name: 'Beta', group: 334, category: 17 }] });
  let boom = true;
  const search = client.search;
  client.search = (p) => (boom && p.text === 'Alpha' ? Promise.reject(new Error('search down')) : search(p));
  const m = await labelNodes([node(1, 'manufacturing'), node(2, 'manufacturing')], client);
  assert.deepEqual(m.get(1), { name: 'Alpha', groupId: null, categoryId: null, stage: null, warning: 'label-no-group' });
  assert.equal(m.get(2)?.groupId, 334);
  boom = false;
  const n = calls.length;
  assert.equal((await labelNodes([node(1, 'manufacturing')], client)).get(1)?.stage !== undefined, true);
  assert.ok(calls.length > n, 'the failed lookup is retried');
});

// ---- the frozen basis ----

test('buildPlanCall: a revision-making call sends frozen {}; a what-if call and planOnce by default send no frozen', async () => {
  const input = { targets: [{ typeId: 11567, quantity: 1 }] };
  assert.deepEqual(buildPlanCall(input, { now: 0, skills: SKILLS0 }, { frozen: true }).params, { ...input, skills: SKILLS0, frozen: {} });
  assert.equal('frozen' in buildPlanCall(input, { now: 0, skills: SKILLS0 }).params, false);
  assert.equal('frozen' in buildPlanCall(input, { now: 0, skills: SKILLS0 }, { frozen: false }).params, false);
  // A stored input never holds frozen (the validators refuse it); one that did is not sent: the basis is the only source.
  const stray = { ...input, frozen: { attempts: { '1:8': 3 }, runCaps: {}, blueprints: {} } };
  assert.equal('frozen' in buildPlanCall(stray, { now: 0, skills: SKILLS0 }).params, false);
  assert.deepEqual(buildPlanCall(stray, { now: 0, skills: SKILLS0 }, { frozen: true }).params.frozen, {});
  const sent: Record<string, unknown>[] = [];
  const client = { plan: (p: Record<string, unknown>) => { sent.push(p); return Promise.resolve({}); } };
  await planOnce(client, { input }, { now: 0, skills: SKILLS0 });
  await planOnce(client, { input }, { now: 0, skills: SKILLS0 }, { frozen: true });
  assert.deepEqual(sent.map((p) => 'frozen' in p), [false, true]);
});

test('fromDraft: a draft input with frozen is refused as not an input (it lives in the basis)', () => {
  assert.throws(() => fromDraft({ input: { targets: [], frozen: {} } }), (e: unknown) => e instanceof PlanRefusal && e.code === 'not_input' && /Start the project again/.test(e.message));
});

test('basisOf: claims from stockTaken, carried and frozen copied verbatim; absent claims or carried are empty; no frozen is refused', () => {
  const frozen = { attempts: { '11568:8': 4 }, runCaps: { '11567:1': [1], '16670:11': [50, 50] }, blueprints: { '997': { original: { me: 10, te: 20 } }, '998': { copies: [{ runs: 3, me: 2, te: 4 }] } } };
  const result = {
    nodes: [], jobs: [{ id: '11567:1:1' }],
    stockTaken: [{ typeId: 34, place: 60003760, quantity: 5 }, { typeId: 35, place: 60003760, quantity: 12 }],
    carried: { '16670:11:1': 50, '16670:11:2': 0 }, frozen,
  };
  const b = basisOf(result);
  assert.equal(JSON.stringify(b), JSON.stringify({ claims: result.stockTaken, carried: result.carried, frozen }), 'byte for byte, in the answer\'s order');
  result.stockTaken[0]!.quantity = 9;
  assert.equal(b.claims[0]!.quantity, 5, 'a copy, not the answer itself');
  assert.deepEqual(basisOf({ frozen: { attempts: {}, runCaps: {}, blueprints: {} } }), { claims: [], carried: {}, frozen: { attempts: {}, runCaps: {}, blueprints: {} } });
  // The engine writes a nil Go map as null: it is the empty map.
  assert.deepEqual(basisOf({ frozen: { attempts: null, runCaps: null, blueprints: null } }).frozen, { attempts: {}, runCaps: {}, blueprints: {} });
  assert.throws(() => basisOf({ stockTaken: [] }), /only a part of the plan/);
  assert.throws(() => basisOf(null), /only a part of the plan/);
  // An integer above 2^53 comes back as a bigint: the Store keeps only safe integers, so it is refused with a text.
  assert.throws(() => basisOf({ stockTaken: [{ typeId: 34, place: 1, quantity: 2n ** 60n }], frozen: { attempts: {}, runCaps: {}, blueprints: {} } }), /too large to store/);
});

// ---- labels from PlanNode (engine 2.1.0) ----

const named = (typeId: number, kind: string, name: string, groupId: number, categoryId: number, depth = 1): LabelNode => ({ typeId, kind, depth, name, groupId, categoryId });

test('nodeLabel: the PlanNode name, groupId and categoryId; 0 is no group; an empty name is no name; a blueprint node with no name needs Recipe', () => {
  assert.deepEqual(nodeLabel(named(11567, 'manufacturing', 'Avatar', 30, 6, 0)), { name: 'Avatar', groupId: 30, categoryId: 6 });
  assert.deepEqual(nodeLabel(named(9, 'manufacturing', 'Odd', 0, 0)), { name: 'Odd', groupId: null, categoryId: null, warning: 'label-no-group' });
  assert.deepEqual(nodeLabel(named(9, 'manufacturing', '', 0, 0)), { name: null, groupId: null, categoryId: null, warning: 'label-no-name' });
  assert.deepEqual(nodeLabel(named(998, 'invention', 'Gamma Blueprint', 0, 0)), { name: 'Gamma Blueprint', groupId: null, categoryId: null }, 'a blueprint node is name-only, no warning');
  for (const kind of ['invention', 'copy', 'research']) assert.equal(nodeLabel(named(998, kind, '', 0, 0)), null, `${kind}: Recipe names it`);
  assert.equal(nodeLabel(node(1, 'manufacturing')), null, 'a node without the 2.1.0 fields is looked up');
});

test('labelNodes: a plan with names makes no Search and no Recipe call; stages come from the engine node.stage', async () => {
  const { client, calls } = fakeLabels({}, {});
  const st = (n: LabelNode, stage?: string): LabelNode => (stage === undefined ? n : { ...n, stage });
  const nodes = [
    st(named(11567, 'manufacturing', 'Avatar', 30, 6, 0), 'hull-assembly'), st(named(21009, 'manufacturing', 'Capital Construction Parts', 873, 17), 'capital-components'),
    st(named(11399, 'manufacturing', 'Morphite Part', 334, 17), 'components'), st(named(587, 'manufacturing', 'Rifter', 25, 6, 2), 'components'),
    st(named(16670, 'reaction', 'Crystalline Carbonide', 429, 4), 'reactions'), st(named(2393, 'schematic', 'Bacteria', 1042, 43), 'pi'), named(34, 'leaf', 'Tritanium', 18, 4),
  ];
  const m = await labelNodes(nodes, client);
  assert.equal(calls.length, 0, 'no engine call');
  assert.deepEqual([...m.values()].map((l) => l.stage), ['hull-assembly', 'capital-components', 'components', 'components', 'reactions', 'pi', null]);
  assert.deepEqual(m.get(11567), { name: 'Avatar', groupId: 30, categoryId: 6, stage: 'hull-assembly' });
});

test('labelNodes: an empty-name research node makes one Recipe call and no Search; an empty-name build node makes none and warns', async () => {
  const { client, calls } = fakeLabels({ 998: { typeId: 998, name: 'Gamma Blueprint', blueprint: true } }, {});
  const m = await labelNodes([named(998, 'research', '', 0, 0), named(777, 'manufacturing', '', 0, 0)], client);
  assert.deepEqual(calls, [{ op: 'recipe', arg: { typeId: 998 } }]);
  assert.deepEqual(m.get(998), { name: 'Gamma Blueprint', groupId: null, categoryId: null, stage: null });
  assert.deepEqual(m.get(777), { name: null, groupId: null, categoryId: null, stage: null, warning: 'label-no-name' });
});

test('buildPlanCall caps the snapshot slots with CallOptions.slotLimits', () => {
  const live = { now: 0, skills: SKILLS0, slots: new Map([[101, { manufacturing: 10, science: 4, reactions: 4 }], [102, { manufacturing: 2, science: 2, reactions: 2 }]]) };
  const slotsOf = (o?: { slotLimits?: Record<string, { manufacturing?: number }> }) => (buildPlanCall({ targets: [] }, live, o).params.snapshots as { slots: unknown }).slots;
  assert.deepEqual(slotsOf({ slotLimits: { '101': { manufacturing: 3 }, '102': { manufacturing: 0 } } }), {
    101: { manufacturing: 3, science: 4, reactions: 4 }, 102: { manufacturing: 0, science: 2, reactions: 2 },
  });
  assert.deepEqual(slotsOf(), { 101: { manufacturing: 10, science: 4, reactions: 4 }, 102: { manufacturing: 2, science: 2, reactions: 2 } }, 'no limits: the live totals');
  assert.equal(live.slots.get(101)!.manufacturing, 10, 'the live map is not changed');
});

test('buildPlanCall: 8 busy slots of other work under a cap of 3 of 11 send 3 slots and no manufacturing busy entry', () => {
  const live = {
    now: 0, skills: SKILLS0, slots: new Map([[101, { manufacturing: 11, science: 4, reactions: 4 }]]),
    busy: new Map([[101, { manufacturing: [10, 20, 30, 40, 50, 60, 70, 80], science: [5] }]]),
  };
  const snap = buildPlanCall({ targets: [] }, live, { slotLimits: { '101': { manufacturing: 3 } } }).params.snapshots as
    { slots: Record<string, { manufacturing: number }>; busyUntil?: Record<string, Record<string, number[]>> };
  assert.equal(snap.slots[101]!.manufacturing, 3);
  assert.deepEqual(snap.busyUntil, { 101: { science: [5] } });
  const open = buildPlanCall({ targets: [] }, live).params.snapshots as { busyUntil?: Record<string, Record<string, number[]>> };
  assert.equal(open.busyUntil?.[101]?.manufacturing?.length, 8, 'no limits: the busy list is kept');
});
