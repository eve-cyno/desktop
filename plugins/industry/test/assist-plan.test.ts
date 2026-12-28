// The Assist call: the call built from plugin inputs, the reason and warning sentences, the startAfter
// rebase, the character cap and the assist setting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
  ASSIST_MAX_CHARACTERS, ASSIST_SOURCE, REASON_CODES, SLACK_NOTE, assistCall, assistEnabled, poolsOfPlan, reasonText, rebasePins,
  toView, warningText,
} from '../src/plan/assist.js';
import type { AssistCharacter, AssistResult } from '../src/plan/assist.js';
import { SKILL_NAMES } from '../src/plan/skill-names.js';
import { canonicalJson } from '../src/plan/canonical.js';
import { draftAssist } from '../src/ui/wizard-assist.js';
import type { Skills } from '../src/plan/skills.js';
import type { BusyLists, SlotCount } from '../src/plan/slots.js';
import { ENGINE_HELPER } from './fakes/oracle.js';

const SK: Skills = { industry: 5, advancedIndustry: 5, reactions: 5, science: 5, research: 5, metallurgy: 5, levels: {} };

test('T3.1: every reason code and assist_pins_capped has a sentence that never shows the raw code', () => {
  assert.equal(REASON_CODES.length, 12);
  for (const code of REASON_CODES) {
    const s = reasonText({ code, seconds: 7200, skillIds: [3380, 99999] });
    assert.ok(s.length > 10 && /[.]$/.test(s), `${code}: ${s}`);
    assert.ok(!s.includes(code), `${code} is shown raw: ${s}`);
  }
  assert.match(reasonText({ code: 'free_slots', seconds: 7200 }), /2 h/);
  assert.match(reasonText({ code: 'earliest_finish', seconds: 90_000 }), /1 d 1 h/);
  assert.ok(!reasonText({ code: 'free_slots' }).includes('0'), 'no wait reads as a free slot now');
  assert.ok(!reasonText({ code: 'something_new' }).includes('something_new'));
  for (const code of ['assist_pins_capped', 'assist_budget_exhausted', 'assist_req_skills_unavailable', 'assist_pin_delayed', 'other_code']) {
    const s = warningText({ code, detail: 'pin proposals dropped at the 10000-pin cap of assistPins: 3' });
    assert.ok(s.length > 10 && !s.includes(code), `${code}: ${s}`);
  }
  assert.match(warningText({ code: 'assist_pins_capped', detail: 'pin proposals dropped at the 10000-pin cap of assistPins: 3' }), /3 pin proposals/);
});

test('the skills of a reason are named; one with no known name is counted, and its number is never shown', () => {
  const text = (code: string, skillIds?: number[]): string => reasonText({ code, ...(skillIds === undefined ? {} : { skillIds }) });
  assert.equal(text('has_skills', [45746]), 'Has the required skills: Reactions.');
  assert.equal(text('has_skills', [3380, 22242]), 'Has the required skills: Industry, Capital Ship Construction.');
  assert.equal(text('no_skill', [11452, 22242]), 'Missing skills: Mechanical Engineering, Capital Ship Construction.');
  assert.equal(text('has_skills', [3380, 99999]), 'Has the required skills: Industry and 1 more.');
  assert.equal(text('no_skill', [3380, 99998, 99999]), 'Missing skills: Industry and 2 more.');
  for (const ids of [[99999], [], undefined]) {
    assert.equal(text('has_skills', ids), 'Has the required skills.');
    assert.equal(text('no_skill', ids), 'Does not have the skills this step needs.');
  }
});

test('the skill names are those of every published skill a job of the SDE asks for', async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  const why: string = h.missingSde();
  if (why) { t.skip(`needs the SDE: ${why}`); return; }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(h.sdePath() as string, { readOnly: true });
  try {
    const rows = db.prepare('SELECT DISTINCT s.skill_typeID AS id, t.typeName AS name FROM industryActivitySkills s JOIN invTypes t ON t.typeID = s.skill_typeID WHERE t.published = 1 ORDER BY 1')
      .all() as Array<{ id: number; name: string }>;
    assert.ok(rows.length > 60, `the SDE lists the skills: ${rows.length}`);
    assert.deepEqual([...SKILL_NAMES], rows.map((r) => [r.id, r.name]));
  } finally { db.close(); }
});

test('the real engine\'s Assist answers name their skills and show no number', async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  const why: string = h.missingData() || h.missingDist();
  if (why) { t.skip(`needs the engine: ${why}`); return; }
  const { client } = await h.realClient();
  try {
    const said: Record<string, string[]> = { has_skills: [], no_skill: [] };
    for (const id of ['assist-ishtar-two', 'assist-no-skill']) {
      const line = JSON.parse((h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith(`{"id":"${id}"`))!) as { params: Record<string, unknown> };
      const v = toView(await client.assist(line.params) as AssistResult);
      for (const x of [...v.proposals, ...v.unplaced]) x.codes.forEach((c, i) => said[c]?.push(x.reasons[i]!));
    }
    assert.ok(said.has_skills!.length > 0 && said.no_skill!.length > 0, JSON.stringify(said));
    for (const s of said.has_skills!) assert.match(s, /^Has the required skills: [A-Z][A-Za-z, ]+\.$/);
    for (const s of said.no_skill!) assert.match(s, /^Missing skills: [A-Z][A-Za-z, ]+\.$/);
    t.diagnostic([said.has_skills![0], said.no_skill![0]].join(' | '));
  } finally { client.dispose(); }
});

test('T3.1 (D8): rebasePins subtracts whole elapsed seconds, never goes negative and drops the field at 0', () => {
  const pins = [{ target: 'a', characterId: 1, startAfter: 100 }, { target: 'b', characterId: 2, startAfter: 5 }, { target: 'c', characterId: 3 }];
  assert.deepEqual(rebasePins(pins, 1_000, 11_999), [
    { target: 'a', characterId: 1, startAfter: 90 }, { target: 'b', characterId: 2 }, { target: 'c', characterId: 3 },
  ]);
  assert.deepEqual(rebasePins(pins, 0, 4_999)[1], { target: 'b', characterId: 2, startAfter: 1 }, 'floor of the elapsed seconds');
  assert.deepEqual(rebasePins(pins, 5_000, 1_000), pins, 'a clock that went back changes nothing');
  assert.equal(pins[0]!.startAfter, 100, 'the given pins are not changed');
  assert.deepEqual(rebasePins(undefined, 0, 1), []);
});

test('T3.1 (D6): a call is made only with Settings.assist === true', () => {
  assert.equal(assistEnabled({}), false);
  assert.equal(assistEnabled({ assist: false }), false);
  assert.equal(assistEnabled({ assist: true }), true);
});

test('T3.1 (D6, Q6): at most 200 characters go, most free slots in the needed pools first, then by id; the rest are counted', () => {
  const slots = new Map<number, SlotCount>(), busy = new Map<number, BusyLists>();
  const chars: AssistCharacter[] = [];
  for (let c = 1; c <= 205; c++) {
    slots.set(c, { manufacturing: c === 205 ? 9 : 2, science: c === 204 ? 9 : 2, reactions: 1 });
    if (c === 3) busy.set(c, { manufacturing: [100, 200] });
    if (c === 4) busy.set(c, { manufacturing: [0, 0] });
    chars.push({ characterId: c, member: `m${c}` });
  }
  const live = { now: 0, skills: SK, slots, busy };
  const { params, leftOut } = assistCall({ targets: [] } as never, live, chars, { pools: ['manufacturing'] });
  const sent = (params.characters as AssistCharacter[]).map((c) => c.characterId);
  assert.equal(ASSIST_MAX_CHARACTERS, 200);
  assert.equal(sent.length, 200);
  assert.equal(leftOut, 5);
  assert.equal(sent[0], 205, 'nine free manufacturing slots first');
  assert.ok(!sent.includes(3), 'two busy slots of two: none free, cut');
  assert.equal(sent[1], 1, 'then by id among equals');
  assert.equal(sent.indexOf(4), 3, 'two ready jobs free their slots at 0 (Q13): both slots count as free');
  assert.equal(assistCall({ targets: [] } as never, live, chars.slice(0, 3)).leftOut, 0);
  const dup = assistCall({ targets: [] } as never, live, [chars[0]!, chars[0]!]);
  assert.equal((dup.params.characters as unknown[]).length, 1, 'a character goes once');
  assert.deepEqual(poolsOfPlan({ jobs: [{ activity: 1 }, { activity: 8 }, { activity: 1 }] }), ['manufacturing', 'science']);
});

test('T3.1: the view keeps a delayed pin with its proposal, the unplaced reasons, the source and the slack label', () => {
  const r: AssistResult = {
    finish: 100, finishAll: 120, finishSingle: 200, singleCharacterId: 101, finishChange: 20,
    proposals: [
      { kind: 'assign', pin: { target: '4051:1', characterId: 101 }, member: 'alpha', finishChange: -30, reasons: [{ code: 'only_candidate' }, { code: 'free_slots', seconds: 60 }] },
      { kind: 'pin', pin: { target: '12005:1#0', characterId: 102 }, member: 'beta', finishChange: 0, reasons: [{ code: 'critical_path' }] },
    ],
    unplaced: [{ target: '3380:1', characterId: 101, reasons: [{ code: 'no_skill', skillIds: [3380] }, { code: 'no_pool' }] }],
    warnings: [
      { code: 'assist_pin_delayed', node: '4051:1', jobId: '4051:1#0', detail: 'started 5 s after its inputs and startAfter' },
      { code: 'assist_pin_delayed', node: '12005:1', jobId: '12005:1#0', detail: 'started 9 s after its inputs and startAfter' },
      { code: 'assist_budget_exhausted', detail: '' },
    ],
  };
  const v = toView(r, { leftOut: 2, names: { character: (id) => (id === 101 ? 'Alpha Char' : undefined) } });
  assert.equal(v.source, ASSIST_SOURCE);
  assert.equal(ASSIST_SOURCE, 'Industry: assist');
  assert.equal(v.slackNote, SLACK_NOTE);
  assert.equal(SLACK_NOTE, 'slack counts busy slots');
  assert.equal(v.leftOut, 2);
  assert.deepEqual([v.finish, v.finishAll, v.finishSingle, v.single], [100, 120, 200, 101]);
  assert.equal(v.proposals.length, 2);
  assert.equal(v.proposals[0]!.effect, -30);
  assert.equal(v.proposals[0]!.reasons.length, 2);
  assert.equal(v.proposals[0]!.warnings.length, 1, 'the delayed pin is kept with the assign proposal of its node');
  assert.equal(v.proposals[1]!.warnings.length, 1, 'and with the pin proposal of its job');
  assert.deepEqual(v.unplaced.map((u) => [u.target, u.character, u.reasons.length]), [['3380:1', 'Alpha Char', 2]]);
  assert.deepEqual(v.warnings.map((w) => [w.code, w.jobId, w.node]), [['assist_pin_delayed', '4051:1#0', '4051:1'], ['assist_budget_exhausted', undefined, undefined]],
    'a job-id pin delayed under a node proposal stays listed with its job id (pin-warn places it); one kept with its job proposal is not listed twice');
  assert.ok(v.warnings.every((w) => !w.text.includes(w.code)));
});

test('M8 review D: the view takes only target, characterId and startAfter from the engine pin', () => {
  const pin = { target: 'a', characterId: 1, startAfter: 5, skills: { industry: 5 }, other: 1 };
  const v = toView({ finish: 1, finishAll: 1, finishSingle: 1, finishChange: 0, proposals: [{ kind: 'pin', pin, member: 'm', finishChange: 0, reasons: [] }], unplaced: [], warnings: [] } as never);
  assert.deepEqual(v.proposals[0]!.pin, { target: 'a', characterId: 1, startAfter: 5 });
  const v2 = toView({ finish: 1, finishAll: 1, finishSingle: 1, finishChange: 0, proposals: [{ kind: 'assign', pin: { target: 'b', characterId: 2, extra: 1 }, member: 'm', finishChange: 0, reasons: [] }], unplaced: [], warnings: [] } as never);
  assert.deepEqual(v2.proposals[0]!.pin, { target: 'b', characterId: 2 });
});

// The seven oracle Assist requests, rebuilt from plugin inputs (live maps, the input, the characters). Two fields cannot come from
// the plugin's own readers and are passed in with a cast: `snapshots.skills {"101":{}}` of assist-no-skill (mergeSkills always writes
// the named levels) and `snapshots.slots {"101":{}}` of assist-no-pool (slotTotals always writes the three pools).
type Line = { id: string; params: { input: Record<string, unknown> & { skills: Skills }; snapshots: Record<string, Record<string, unknown>>; characters: AssistCharacter[] } };
const ASSIST_LINES = ['assist-ishtar-two', 'assist-no-skill', 'assist-no-pool', 'assist-busy', 'assist-bad-pins', 'assist-empty-characters', 'assist-pin-delayed'];

test('T3.1: the seven oracle Assist requests are rebuilt from plugin inputs byte for byte', async (t) => {
  const h = await import(pathToFileURL(ENGINE_HELPER).href);
  const why: string = h.missingData();
  if (why) { t.skip(`needs the data checkout: ${why}`); return; }
  for (const id of ASSIST_LINES) {
    const raw = (h.requestLines('requests.ndjson') as string[]).find((l) => l.startsWith(`{"id":"${id}"`))!;
    const line = JSON.parse(raw) as Line;
    const { skills, ...input } = line.params.input;
    const s = line.params.snapshots;
    const toMap = <V>(o: Record<string, unknown> | undefined): Map<number, V> | undefined =>
      (o === undefined ? undefined : new Map(Object.entries(o).map(([k, v]) => [Number(k), v as V])));
    const live = {
      now: 0, skills,
      ...(s.slots === undefined ? {} : { slots: toMap<SlotCount>(s.slots)! }),
      ...(s.busyUntil === undefined ? {} : { busy: toMap<BusyLists>(s.busyUntil)! }),
      ...(s.skills === undefined ? {} : { charSkills: toMap<Skills>(s.skills)! }),
    };
    const { params, leftOut } = assistCall(input, live, line.params.characters);
    assert.equal(leftOut, 0, id);
    assert.equal(canonicalJson(params) === canonicalJson(line.params), true, `${id}: the built call is the oracle request`);
  }
});

// ---- pilot assignment by load ----
import { assignByLoad, memberOf } from '../src/plan/assign-load.js';
import type { LoadPilot } from '../src/plan/assign-load.js';

const HR = 3600;
/** A pass-1 answer: `nodes` are [key, stage, [job seconds...]]; a job's id is `<key>:<ordinal>`. */
function pass1Of(nodes: Array<[string, string, number[]]>): unknown {
  const jobs: unknown[] = [];
  const outNodes = nodes.map(([key, stage, secs]) => {
    const [typeId, activity] = key.split(':').map(Number) as [number, number];
    const jobIds = secs.map((s, i) => { jobs.push({ id: `${key}:${i}`, typeId, activity, runs: 1, seconds: s }); return `${key}:${i}`; });
    return { key, activity, stage, jobIds };
  });
  return { nodes: outNodes, jobs };
}
const A: LoadPilot = { characterId: 1, member: 'Pilot A', manufacturing: true, reactions: true, science: true };
const B: LoadPilot = { characterId: 2, member: 'Pilot B', manufacturing: true, reactions: true, science: true };
const who = (u: Record<string, { member: string; characterId: number }>): Record<string, string> => Object.fromEntries(Object.entries(u).map(([k, v]) => [k, v.member]));

test('T6: assignmentUnit spreads whole nodes over ticked pilots by load', () => {
  const r = pass1Of([['10:1', 'components', [10 * HR]], ['20:1', 'components', [6 * HR]], ['30:1', 'components', [5 * HR]]]);
  const u = assignByLoad(r, {}, [A, B]);
  assert.deepEqual(who(u), { '10:1': 'Pilot A', '20:1': 'Pilot B', '30:1': 'Pilot B' });
  assert.deepEqual(u['10:1'], { member: 'Pilot A', characterId: 1 });
  assert.deepEqual(Object.keys(u), ['10:1', '20:1', '30:1'], 'nodes come out in load order');
  const again = assignByLoad(pass1Of([['30:1', 'components', [5 * HR]], ['20:1', 'components', [6 * HR]], ['10:1', 'components', [10 * HR]]]), {}, [A, B]);
  assert.deepEqual(who(again), who(u), 'the order of the nodes in the answer changes nothing');
});

test('T6: equal loads go by node key and then by character id, whatever the pool order', () => {
  const r = pass1Of([['20:1', 'components', [HR]], ['10:1', 'components', [HR]]]);
  assert.deepEqual(who(assignByLoad(r, {}, [B, A])), { '10:1': 'Pilot A', '20:1': 'Pilot B' });
  assert.deepEqual(who(assignByLoad(r, {}, [A, B])), { '10:1': 'Pilot A', '20:1': 'Pilot B' });
});

test('P3: a pool and its reverse give the same assignmentUnit (the wizard sends roster order, the Track id order)', () => {
  const C: LoadPilot = { characterId: 3, member: 'Pilot C', manufacturing: true, reactions: false, science: true };
  const r = pass1Of([['10:1', 'components', [5 * HR]], ['20:1', 'components', [5 * HR]], ['30:11', 'reactions', [4 * HR]], ['40:8', 'invention', [3 * HR]], ['50:1', 'components', [HR, HR]]]);
  const pool = [C, B, A];
  const forward = assignByLoad(r, {}, pool);
  const reverse = assignByLoad(r, {}, [...pool].reverse());
  assert.deepEqual(forward, reverse);
  assert.deepEqual(who(forward), { '10:1': 'Pilot A', '20:1': 'Pilot B', '30:11': 'Pilot A', '40:8': 'Pilot C', '50:1': 'Pilot C' });
  assert.equal(pool[0]!.characterId, 3, 'the given pool is not reordered');
});

test('T6: a pinned node keeps its pin and counts toward that pilot', () => {
  // The stage pin sends every `components` node to B and the node-key pin sends 10:1 to B: B carries 12 h before the greedy starts.
  const r = pass1Of([['10:1', 'components', [8 * HR]], ['20:1', 'final', [4 * HR]], ['30:1', 'final', [3 * HR]], ['40:1', 'components', [4 * HR]]]);
  const pins = { assistPins: [{ target: 'components', characterId: 2 }, { target: '30:1', characterId: 2 }] };
  const u = assignByLoad(r, pins, [A, B]);
  assert.deepEqual(who(u), { '20:1': 'Pilot A' }, 'pinned nodes get no entry; the free one goes to A, who has less than the pinned B');
  const more = pass1Of([['10:1', 'components', [8 * HR]], ['20:1', 'final', [4 * HR]], ['50:1', 'final', [3 * HR]]]);
  const u2 = assignByLoad(more, { assistPins: [{ target: '10:1', characterId: 2 }] }, [A, B]);
  assert.deepEqual(who(u2), { '20:1': 'Pilot A', '50:1': 'Pilot A' }, 'B holds 8 h from the pin, so A takes 4 h and then 3 h');
});

test('T6: a job-id pin moves only that job', () => {
  const r = pass1Of([['10:1', 'components', [6 * HR, 6 * HR]], ['20:1', 'components', [7 * HR]]]);
  // 10:1:0 is pinned to A (6 h). Left to assign: 10:1 with 6 h, 20:1 with 7 h. 20:1 first, to B (A holds 6 h); then 10:1 to A (6 h < 7 h).
  const u = assignByLoad(r, { assistPins: [{ target: '10:1:0', characterId: 1 }] }, [A, B]);
  assert.deepEqual(who(u), { '20:1': 'Pilot B', '10:1': 'Pilot A' });
});

test('T6: a reaction node never goes to a pilot without Reactions', () => {
  const noReact: LoadPilot = { ...A, reactions: false };
  const r = pass1Of([['10:11', 'reactions', [10 * HR]], ['20:11', 'reactions', [9 * HR]], ['30:1', 'components', [8 * HR]]]);
  const u = assignByLoad(r, {}, [noReact, B]);
  assert.deepEqual(who(u), { '10:11': 'Pilot B', '20:11': 'Pilot B', '30:1': 'Pilot A' });
  assert.deepEqual(assignByLoad(pass1Of([['10:11', 'reactions', [HR]]]), {}, [noReact, { ...B, reactions: false }]), {}, 'no pilot can run it: no entry');
});

test('T6: a pilot whose manufacturing is closed (limit 0) gets no manufacturing node, even with the least load', () => {
  const r = pass1Of([['10:1', 'components', [10 * HR]], ['20:1', 'components', [HR]], ['30:11', 'reactions', [HR]]]);
  const closed: LoadPilot = { ...B, manufacturing: false };
  assert.deepEqual(who(assignByLoad(r, {}, [A, closed])), { '10:1': 'Pilot A', '20:1': 'Pilot A', '30:11': 'Pilot B' });
  assert.deepEqual(who(assignByLoad(pass1Of([['10:1', 'components', [HR]]]), {}, [{ ...A, manufacturing: false }, closed])), {}, 'no pilot left: no entry');
});

test('T6: a pilot whose reactions are closed (limit 0) gets no reaction node, even with the least load', () => {
  const r = pass1Of([['10:11', 'reactions', [10 * HR]], ['20:11', 'reactions', [HR]], ['30:1', 'components', [2 * HR]]]);
  const closed: LoadPilot = { ...B, reactions: false };
  assert.deepEqual(who(assignByLoad(r, {}, [A, closed])), { '10:11': 'Pilot A', '20:11': 'Pilot A', '30:1': 'Pilot B' });
});

test('T6: only manufacturing, reaction and science nodes are assigned', () => {
  const r = pass1Of([['10:8', 'invention', [HR]], ['20:3', 'components', [HR]], ['30:1', 'components', [HR]], ['40:7', 'components', [HR]], ['50:11', 'reactions', [HR]]]);
  assert.deepEqual(Object.keys(assignByLoad(r, {}, [A, B])).sort(), ['10:8', '20:3', '30:1', '50:11']);
});

test('T6, KI-36: one ticked pilot gets every node, an empty pool sends no assignmentUnit', () => {
  const r = pass1Of([['10:1', 'components', [HR]], ['20:1', 'components', [2 * HR]]]);
  assert.deepEqual(assignByLoad(r, {}, [A]), { '10:1': { member: 'Pilot A', characterId: 1 }, '20:1': { member: 'Pilot A', characterId: 1 } });
  assert.deepEqual(assignByLoad(r, {}, []), {});
});

test('T6: member is the character name, else Character {id}; a long name is cut to 64 bytes', () => {
  const r = pass1Of([['10:1', 'components', [2 * HR]], ['20:1', 'components', [HR]]]);
  // Pilot A (id 1) takes the bigger node on the tie at load 0; the other pilot the second.
  const u = assignByLoad(r, {}, [{ characterId: 7, member: 'Character 7', manufacturing: true, reactions: false, science: true }, A]);
  assert.equal(u['20:1']!.member, 'Character 7');
  const long = assignByLoad(r, {}, [{ characterId: 8, member: 'é'.repeat(40), manufacturing: true, reactions: false, science: true }, A]);
  const bytes = new TextEncoder().encode(long['20:1']!.member).length;
  assert.ok(bytes >= 1 && bytes <= 64, `${bytes} bytes`);
});

test('T6 (M1): a node pinned to a pilot outside the pool gets no entry, and its seconds are charged to no pool pilot', () => {
  const r = pass1Of([['10:1', 'components', [8 * HR]], ['20:1', 'components', [4 * HR]], ['30:1', 'components', [3 * HR]]]);
  const u = assignByLoad(r, { assistPins: [{ target: '10:1', characterId: 99 }] }, [A, B]);
  assert.equal(u['10:1'], undefined, 'the engine pins it whatever the pool is');
  // Charged to A (8 h) the free nodes would both go to B; charged to nobody they split.
  assert.deepEqual(who(u), { '20:1': 'Pilot A', '30:1': 'Pilot B' });
});

test('T6 (M2): with two pins on one target the first wins, as in the engine', () => {
  const r = pass1Of([['10:1', 'components', [8 * HR]], ['20:1', 'components', [4 * HR]], ['50:1', 'components', [3 * HR]]]);
  const pins = { assistPins: [{ target: '10:1', characterId: 1 }, { target: '10:1', characterId: 2 }] };
  assert.deepEqual(who(assignByLoad(r, pins, [A, B])), { '20:1': 'Pilot B', '50:1': 'Pilot B' }, 'the 8 h count toward A');
});

test('T6 (M3): memberOf is the name, else Character {id} for no name or a blank one', () => {
  assert.equal(memberOf(5, undefined), 'Character 5');
  assert.equal(memberOf(5, '  '), 'Character 5');
  assert.equal(memberOf(5, 'Pilot A'), 'Pilot A');
});

// Slot limits: the caps reach Assist's own snapshots and its character order.
const LIM_SLOTS = new Map<number, SlotCount>([[1, { manufacturing: 9, science: 2, reactions: 2 }], [2, { manufacturing: 4, science: 2, reactions: 2 }]]);
const PILOTS: AssistCharacter[] = [{ characterId: 1, member: 'Pilot A' }, { characterId: 2, member: 'Pilot B' }];
const orderOf = (c: { params: Record<string, unknown> }): number[] => (c.params.characters as AssistCharacter[]).map((x) => x.characterId);

test('assistCall caps its own snapshots and orders characters by capped free slots', () => {
  const live = { now: 0, skills: SK, slots: LIM_SLOTS };
  const free = assistCall({ targets: [] } as never, live, PILOTS, { pools: ['manufacturing'] });
  assert.deepEqual(orderOf(free), [1, 2], 'uncapped: Pilot A has more slots');
  const capped = assistCall({ targets: [] } as never, live, PILOTS, { pools: ['manufacturing'], slotLimits: { '1': { manufacturing: 2 } } });
  assert.deepEqual(orderOf(capped), [2, 1], 'Pilot A capped below Pilot B');
  assert.deepEqual((capped.params.snapshots as { slots: unknown }).slots, { 1: { manufacturing: 2, science: 2, reactions: 2 }, 2: { manufacturing: 4, science: 2, reactions: 2 } });
});

test('assistCall keeps the project\'s own busy entries when the cap trims the busy list', () => {
  // Pilot A: 9 slots, cap 8 (1 slot of other work may be hidden), three busy: 30 and 50 are other work, 90 is the project's own job.
  const live = { now: 0, skills: SK, slots: LIM_SLOTS, busy: new Map<number, BusyLists>([[1, { manufacturing: [30, 50, 90] }]]) };
  const opts = { pools: ['manufacturing' as const], slotLimits: { '1': { manufacturing: 8 } } };
  const busyOf = (c: { params: Record<string, unknown> }): unknown => (c.params.snapshots as { busyUntil: unknown }).busyUntil;
  assert.deepEqual(busyOf(assistCall({ targets: [] } as never, live, PILOTS, { ...opts, ownBusy: new Map([[1, { manufacturing: [90] }]]) })), { 1: { manufacturing: [30, 90] } }, 'the own entry stays, one other entry is trimmed');
  assert.deepEqual(busyOf(assistCall({ targets: [] } as never, live, PILOTS, opts)), { 1: { manufacturing: [30, 50] } }, 'without own jobs the two earliest of other work stay and the latest drops');
});

test('given snapshots are sent as given while the character order uses the capped slots', () => {
  const live = { now: 0, skills: SK, slots: LIM_SLOTS };
  const given = { slots: { 1: { manufacturing: 9, science: 2, reactions: 2 } } };
  const c = assistCall({ targets: [] } as never, live, PILOTS, { pools: ['manufacturing'], snapshots: given, slotLimits: { '1': { manufacturing: 2 } } });
  assert.deepEqual((c.params.snapshots as { slots: unknown }).slots, given.slots, 'not capped again');
  assert.deepEqual(orderOf(c), [2, 1]);
});

test('draftAssist passes the draft\'s slot limits on', async () => {
  const sent: Record<string, unknown>[] = [];
  const client = { assist: (p: Record<string, unknown>) => { sent.push(p); return Promise.resolve({ finish: 1, finishAll: 1, finishSingle: 1, finishChange: 0, proposals: [], unplaced: [], warnings: [] }); } };
  const live = { now: 0, skills: SK, slots: LIM_SLOTS };
  await draftAssist(client as never, { input: { targets: [] } } as never, live, PILOTS, { pools: ['manufacturing'], slotLimits: { '1': { manufacturing: 2 } } });
  assert.deepEqual((sent[0]!.characters as AssistCharacter[]).map((x) => x.characterId), [2, 1]);
  assert.deepEqual(((sent[0]!.snapshots as { slots: Record<string, { manufacturing: number }> }).slots)['1']!.manufacturing, 2);
});

// ---- science jobs (research TE 3, research ME 4, copying 5, invention 8) go by load too ----
test('P2: an invention node and its copy node go by load to a pilot with Science', () => {
  const r = pass1Of([['10:1', 'components', [10 * HR]], ['20:8', 'invention', [2 * HR]], ['30:5', 'invention', [HR]]]);
  const u = assignByLoad(r, {}, [A, B]);
  assert.deepEqual(who(u), { '10:1': 'Pilot A', '20:8': 'Pilot B', '30:5': 'Pilot B' }, 'A carries manufacturing, B is free');
});

test('P2: a pilot without Science gets no science node', () => {
  const r = pass1Of([['20:8', 'invention', [2 * HR]], ['30:5', 'invention', [HR]]]);
  const none: LoadPilot = { ...A, science: false };
  assert.deepEqual(who(assignByLoad(r, {}, [none, B])), { '20:8': 'Pilot B', '30:5': 'Pilot B' });
  assert.deepEqual(assignByLoad(r, {}, [none, { ...B, science: false }]), {}, 'no pilot can run it: no entry');
});

test('P2: research and copy activities 3, 4 and 5 are science nodes too', () => {
  const r = pass1Of([['10:3', 'invention', [HR]], ['20:4', 'invention', [HR]], ['30:5', 'invention', [HR]]]);
  assert.deepEqual(Object.keys(assignByLoad(r, {}, [{ ...A, science: false }, B])).sort(), ['10:3', '20:4', '30:5']);
});

test('P2: a pinned science node keeps its pin and counts toward that pilot', () => {
  const r = pass1Of([['20:8', 'invention', [8 * HR]], ['30:1', 'components', [4 * HR]], ['40:1', 'components', [3 * HR]]]);
  const u = assignByLoad(r, { assistPins: [{ target: '20:8', characterId: 1 }] }, [A, B]);
  assert.equal(u['20:8'], undefined, 'the pin goes to the engine, no entry');
  assert.deepEqual(who(u), { '30:1': 'Pilot B', '40:1': 'Pilot B' }, 'the 8 h of science count toward A');
});
