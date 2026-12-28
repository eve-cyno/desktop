// Implant sets: the implant choice (page memory), its wiring into the skill source and the Fly as cache key. Characters, clones and ids are invented test data.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createClonesAdapter, type ClonesAdapter } from '../src/adapters/clones.js';
import { createSkillsAdapter } from '../src/adapters/skills.js';
import { createFakeEngine } from '../src/engine/fake.js';
import type { EngineClient, FitImplantSet, SkillInput } from '../src/engine/types.js';
import { createFlyAs } from '../src/logic/flyas.js';
import { createImplantChoice, implantKey, type ImplantChoiceService } from '../src/logic/implantchoice.js';
import { createSkillSource, type CharacterRef, type SkillSource } from '../src/logic/skillsource.js';
import { PLUGIN_ROOT } from './boards.js';
import { VALID } from './gui/railrig.js';

const VELA = 9001; const ORSA = 9002;
const CHARS: CharacterRef[] = [{ id: VELA, name: 'Vela Nyx' }, { id: ORSA, name: 'Orsa Kell' }];
const ACTIVE_VELA = [20121, 20122]; const ACTIVE_ORSA = [20131];
const CLONE_A = 111; const CLONE_B = 222;

interface Rig { engine: EngineClient; evaluated: SkillInput[]; choice: ImplantChoiceService; source: SkillSource; clones: ClonesAdapter; setOf: Map<string, FitImplantSet>; sets: FitImplantSet[]; fly: ReturnType<typeof createFlyAs>; calls: string[]; jump: { current: Array<{ jump_clone_id: number; name?: string; implants: number[]; location_id: number }> } }

async function rig(o: { clonesAllowed?: boolean; chars?: CharacterRef[] } = {}): Promise<Rig> {
  const base = createFakeEngine();
  const evaluated: SkillInput[] = [];
  const engine: EngineClient = { ...base, evaluate: (f, s, op, p) => { evaluated.push(structuredClone(s)); return base.evaluate(f, s, op, p); } };
  const calls: string[] = [];
  const jump = { current: [{ jump_clone_id: CLONE_A, name: 'PvP', implants: [30001, 30002], location_id: 60003760 }, { jump_clone_id: CLONE_B, implants: [30003], location_id: 60003761 }] };
  const esi = {
    async get(p: EsiGetParams): Promise<EsiResult> {
      calls.push(p.path);
      const body = p.path.endsWith('/skills') ? { skills: [], total_sp: 1, unallocated_sp: 0 }
        : p.path.endsWith('/implants') ? (p.characterId === VELA ? ACTIVE_VELA : ACTIVE_ORSA)
        : { jump_clones: jump.current, home_location: { location_id: 1, location_type: 'station' } };
      return { status: 200, body: structuredClone(body), pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
  const allowed = o.clonesAllowed ?? true;
  const optional = { state: () => ({ skills: true, implants: true, clones: allowed }), request: async () => ({ skills: true, implants: true, clones: allowed }) };
  const chars = o.chars ?? CHARS;
  const clones = createClonesAdapter({ esi, optional });
  const adapter = createSkillsAdapter({ esi, engine, optional });
  const choice = createImplantChoice({ engine, clones, characters: () => chars });
  const source = createSkillSource({ adapter, characters: () => chars, formatTime: () => '14:02', engine, implants: choice });
  const fly = createFlyAs({ engine, source, characters: () => chars, formatTime: () => '14:02' });
  for (const c of chars) await source.read(c.id);
  const sets = await choice.loadSets();
  return { engine, evaluated, choice, source, clones, setOf: new Map(sets.map((s) => [s.id, s])), sets, fly, calls, jump };
}
const ids = (i: SkillInput | null): number[] => i?.implants ?? [];
const setChoice = (s: FitImplantSet) => ({ kind: 'set', setId: s.id, setName: s.name }) as const;

describe('resolution per kind and per pilot', () => {
  test('active: a character keeps its active-clone implants, All skills V and 0 carry none; the input is as it was', async () => {
    const r = await rig();
    assert.deepEqual(ids(r.source.inputFor({ kind: 'character', characterId: VELA })), ACTIVE_VELA);
    assert.deepEqual(ids(r.source.inputFor({ kind: 'character', characterId: ORSA })), ACTIVE_ORSA);
    assert.deepEqual(r.source.inputFor({ kind: 'allV' }), { kind: 'allV' });
    assert.deepEqual(r.source.inputFor({ kind: 'allZero' }), { kind: 'allZero' });
    assert.deepEqual(r.choice.label(), { kind: 'active' });
  });
  test('none: no implants for a character; All skills V and 0 are unchanged (the key is left out, not an empty list)', async () => {
    const r = await rig(); r.choice.choose({ kind: 'none' });
    const v = r.source.inputFor({ kind: 'character', characterId: VELA })!;
    assert.equal('implants' in v, false);
    assert.deepEqual(r.source.inputFor({ kind: 'allV' }), { kind: 'allV' });
    assert.deepEqual(r.choice.label(), { kind: 'none' });
  });
  test('named set: the same member ids for every pilot, All skills V and 0 included; the whole set replaces the clone', async () => {
    const r = await rig(); const s = r.sets[0]!;
    assert.equal(r.choice.choose(setChoice(s)), true);
    const want = s.members.filter((m) => m.modelled).map((m) => m.typeId);
    assert.ok(want.length >= 2);
    for (const p of [{ kind: 'allV' }, { kind: 'allZero' }, { kind: 'character', characterId: VELA }, { kind: 'character', characterId: ORSA }] as const) assert.deepEqual(ids(r.source.inputFor(p)), want, p.kind);
    assert.equal(r.source.inputFor({ kind: 'allV' })!.kind, 'allV');
    assert.equal(r.source.inputFor({ kind: 'character', characterId: VELA })!.kind, 'levels');
    assert.deepEqual(r.choice.label(), { kind: 'set', name: s.name });
  });
  test('custom set: its slot ids in slot order for every pilot; a bad one is refused and the choice stays', async () => {
    const r = await rig();
    assert.equal(r.choice.choose({ kind: 'custom', id: 'is-1', name: 'Mine', slots: { 3: 500, 1: 400 } }), true);
    assert.deepEqual(ids(r.source.inputFor({ kind: 'allZero' })), [400, 500]);
    assert.deepEqual(r.choice.label(), { kind: 'custom', name: 'Mine' });
    assert.equal(r.choice.choose({ kind: 'custom', id: 'is-2', name: 'Bad', slots: { 11: 5 } }), false);
    assert.equal(r.choice.choose({ kind: 'custom', id: 'is-3', name: 'Empty', slots: {} }), false);
    assert.equal(r.choice.current().kind, 'custom');
  });
  test('jump clone: its ids for the owner row only; other characters, All skills V and 0 keep their active clone (IS-2); the label names the clone and the pilot', async () => {
    const r = await rig(); await r.clones.read(VELA);
    assert.equal(r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'PvP' }), true);
    assert.deepEqual(ids(r.source.inputFor({ kind: 'character', characterId: VELA })), [30001, 30002]);
    assert.deepEqual(ids(r.source.inputFor({ kind: 'character', characterId: ORSA })), ACTIVE_ORSA);
    assert.deepEqual(r.source.inputFor({ kind: 'allV' }), { kind: 'allV' });
    assert.deepEqual(r.source.inputFor({ kind: 'allZero' }), { kind: 'allZero' });
    assert.deepEqual(r.choice.label(), { kind: 'clone', name: 'PvP', pilot: 'Vela Nyx', characterId: VELA });
  });
  test('jump clone and the what-if: the what-if follows its base character', async () => {
    const r = await rig(); await r.clones.read(VELA);
    r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'PvP' });
    r.source.select({ kind: 'character', characterId: ORSA }); await r.source.settled();
    r.source.select({ kind: 'whatIf' }); r.source.whatIf()!.set(5000, 3);
    assert.deepEqual(ids(r.source.input()), ACTIVE_ORSA, 'base Orsa keeps her active clone');
    r.source.select({ kind: 'character', characterId: VELA }); r.source.select({ kind: 'whatIf' }); r.source.whatIf()!.set(5000, 3);
    assert.deepEqual(ids(r.source.input()), [30001, 30002], 'base Vela, the owner');
    r.source.select({ kind: 'allV' }); r.source.select({ kind: 'whatIf' }); r.source.whatIf()!.set(5000, 3);
    assert.deepEqual(ids(r.source.input()), [], 'base All skills V carries none');
  });
  test('a clone that is not in the answer held, or a character that is not granted, cannot be chosen', async () => {
    const r = await rig();
    assert.equal(r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'x' }), false, 'no answer read yet');
    await r.clones.read(VELA);
    assert.equal(r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: 999, cloneName: 'x' }), false);
    assert.equal(r.choice.choose({ kind: 'clone', characterId: 4242, cloneId: CLONE_A, cloneName: 'x' }), false);
    assert.deepEqual(r.choice.current(), { kind: 'active' });
  });
  test('a named set that the engine does not list is refused; choosing before loadSets() is refused', async () => {
    const r = await rig();
    assert.equal(r.choice.choose({ kind: 'set', setId: '0:none', setName: 'x' }), false);
    const fresh = createImplantChoice({ engine: r.engine, characters: () => CHARS });
    assert.equal(fresh.choose(setChoice(r.sets[0]!)), false);
    assert.equal(fresh.sets(), null);
  });
  test('current() returns a copy: changing what current() returned changes nothing', async () => {
    const r = await rig(); r.choice.choose({ kind: 'custom', id: 'is-1', name: 'Mine', slots: { 1: 400 } });
    const c = r.choice.current() as { slots: Record<string, number> }; c.slots['2'] = 9;
    assert.deepEqual(ids(r.source.inputFor({ kind: 'allV' })), [400]);
  });
});

describe('unmodelledCount (IS-11)', () => {
  test('unmodelled members of a named set are left out of the ids and counted', async () => {
    const r = await rig();
    const s = structuredClone(r.sets[0]!); s.members[0]!.modelled = false;
    const svc = createImplantChoice({ engine: { implantSets: async () => ({ sets: [s] }) }, characters: () => CHARS });
    await svc.loadSets();
    assert.equal(svc.choose(setChoice(s)), true);
    assert.equal(svc.unmodelledCount(), 1);
    assert.equal(svc.implantsFor({ kind: 'allV' }).includes(s.members[0]!.typeId), false);
    assert.equal(svc.implantsFor({ kind: 'allV' }).length, s.members.length - 1);
  });
  test('a custom set counts its implants the catalogue flags unmodelled; none and active count 0', async () => {
    const r = await rig();
    const s = structuredClone(r.sets[0]!); s.members[1]!.modelled = false;
    const svc = createImplantChoice({ engine: { implantSets: async () => ({ sets: [s] }) }, characters: () => CHARS });
    assert.equal(svc.unmodelledCount(), 0);
    await svc.loadSets();
    svc.choose({ kind: 'custom', id: 'c', name: 'c', slots: { 1: s.members[0]!.typeId, 2: s.members[1]!.typeId } });
    assert.equal(svc.unmodelledCount(), 1);
    assert.deepEqual(svc.implantsFor({ kind: 'allV' }).length, 2, 'custom ids all go to the engine, which flags them');
    svc.choose({ kind: 'none' }); assert.equal(svc.unmodelledCount(), 0);
  });
  test('a set whose members are all modelled counts 0', async () => {
    const r = await rig(); r.choice.choose(setChoice(r.sets[0]!));
    assert.equal(r.choice.unmodelledCount(), 0);
  });
});

describe('the skill source: All skills V, All skills 0, the what-if, the badges', () => {
  test('All skills V and 0 default (active, none) are exactly today: no implants key', async () => {
    const r = await rig();
    for (const k of ['active', 'none'] as const) {
      r.choice.choose({ kind: k });
      assert.deepEqual(r.source.inputFor({ kind: 'allV' }), { kind: 'allV' }, k);
      assert.deepEqual(r.source.inputFor({ kind: 'allZero' }), { kind: 'allZero' }, k);
    }
  });
  test('an explicit set is applied to All skills V and All skills 0, and to the what-if', async () => {
    const r = await rig(); const s = r.sets[1]!; r.choice.choose(setChoice(s));
    const want = s.members.map((m) => m.typeId);
    assert.deepEqual(ids(r.source.inputFor({ kind: 'allV' })), want);
    assert.deepEqual(ids(r.source.inputFor({ kind: 'allZero' })), want);
    r.source.select({ kind: 'whatIf' });
    r.source.whatIf()!.set(5000, 3);
    assert.deepEqual(ids(r.source.input()), want);
    assert.equal(r.source.input().kind, 'levels');
  });
  test('the what-if of a character with a choice of none carries no implants; with active it keeps the character\'s', async () => {
    const r = await rig();
    r.source.select({ kind: 'character', characterId: VELA }); await r.source.settled();
    r.source.select({ kind: 'whatIf' }); r.source.whatIf()!.set(5000, 3);
    assert.deepEqual(ids(r.source.input()), ACTIVE_VELA);
    r.choice.choose({ kind: 'none' });
    assert.deepEqual(ids(r.source.input()), []);
  });
  test('the tree badges keep the Skills choice with the active clone: choiceInput() does not follow the implant choice', async () => {
    const r = await rig();
    r.source.select({ kind: 'character', characterId: VELA }); await r.source.settled();
    const before = JSON.stringify(r.source.choiceInput());
    r.choice.choose(setChoice(r.sets[0]!));
    assert.equal(JSON.stringify(r.source.choiceInput()), before);
    assert.deepEqual(ids(r.source.choiceInput()), ACTIVE_VELA);
    r.choice.choose({ kind: 'none' });
    assert.equal(JSON.stringify(r.source.choiceInput()), before);
    r.source.select({ kind: 'allV' });
    r.choice.choose(setChoice(r.sets[0]!));
    assert.deepEqual(r.source.choiceInput(), { kind: 'allV' });
    assert.notDeepEqual(r.source.input(), { kind: 'allV' }, 'the rail input does follow it');
  });
  test('named and custom sets need no ESI: skills and implants declined, a set still reaches All skills V', async () => {
    const base = createFakeEngine();
    const off = { state: () => ({ skills: false, implants: false, clones: false }), request: async () => ({ skills: false, implants: false, clones: false }) };
    const adapter = createSkillsAdapter({ engine: base, optional: off });
    const choice = createImplantChoice({ engine: base, characters: () => CHARS });
    const source = createSkillSource({ adapter, characters: () => CHARS, formatTime: () => '', engine: base, implants: choice });
    const sets = await choice.loadSets();
    choice.choose(setChoice(sets[0]!));
    assert.deepEqual(ids(source.inputFor({ kind: 'allV' })), sets[0]!.members.map((m) => m.typeId));
  });
  test('without an implant choice object the source is exactly as before', async () => {
    const base = createFakeEngine();
    const adapter = createSkillsAdapter({ engine: base });
    const source = createSkillSource({ adapter, characters: () => CHARS, formatTime: () => '', engine: base });
    assert.deepEqual(source.inputFor({ kind: 'allV' }), { kind: 'allV' });
  });
});

describe('the Fly as cache key', () => {
  test('implantKey is the sorted ids: order does not matter, the count alone is no key', () => {
    assert.equal(implantKey([3, 1, 2]), implantKey([2, 3, 1]));
    assert.notEqual(implantKey([1, 2, 3, 4, 5, 6]), implantKey([1, 2, 3, 4, 5, 7]));
    assert.equal(implantKey([]), '');
  });
  test('two different sets of six are two cached results; the same set again is a cache hit', async () => {
    const r = await rig(); const fit = VALID();
    const six = (s: FitImplantSet) => s.members.map((m) => m.typeId);
    const [a, b] = [r.sets[0]!, r.sets[1]!];
    assert.equal(six(a).length, 6); assert.equal(six(b).length, 6); assert.notDeepEqual(six(a), six(b));
    const strip = r.fly.strip(); strip.setFit(fit); strip.setOpen(true); await strip.settled();
    const forSet = (s: FitImplantSet) => r.evaluated.filter((i) => implantKey(ids(i)) === implantKey(six(s)));
    r.choice.choose(setChoice(a)); await strip.settled();
    const na = forSet(a).length; assert.ok(na >= 3, `computed for A: ${na}`);
    r.choice.choose(setChoice(b)); await strip.settled();
    assert.equal(forSet(a).length, na, 'B did not recompute A');
    assert.equal(forSet(b).length, na, 'B computed again for every pilot: it did not reuse the result of A');
    r.choice.choose(setChoice(a)); await strip.settled();
    assert.equal(forSet(a).length, na, 'A again is a cache hit');
    assert.equal(forSet(b).length, na);
  });
  test('the same ids in a different slot order are one key', async () => {
    const r = await rig(); const fit = VALID();
    const strip = r.fly.strip(); strip.setFit(fit); strip.setOpen(true);
    r.choice.choose({ kind: 'custom', id: 'a', name: 'A', slots: { 1: 400, 2: 500 } }); await strip.settled();
    const n = r.evaluated.length;
    r.choice.choose({ kind: 'custom', id: 'b', name: 'B', slots: { 1: 500, 2: 400 } }); await strip.settled();
    assert.equal(r.evaluated.length, n);
  });
  test('a character with different active clones of the same count is a different result (no count key)', async () => {
    const r = await rig(); const fit = VALID();
    r.choice.choose({ kind: 'custom', id: 'a', name: 'A', slots: { 1: 400 } });
    const strip = r.fly.strip(); strip.setFit(fit); strip.setOpen(true); await strip.settled();
    const n = r.evaluated.length;
    r.choice.choose({ kind: 'custom', id: 'b', name: 'B', slots: { 1: 401 } }); await strip.settled();
    assert.ok(r.evaluated.length > n);
  });
  test('a change of the choice is a change of the source: the rows go stale and compute again (FA-5), like a skills change', async () => {
    const r = await rig(); const fit = VALID();
    const strip = r.fly.strip(); strip.setFit(fit); strip.setOpen(true); await strip.settled();
    assert.ok(strip.rows().every((x) => x.state === 'ready'));
    let heard = 0; r.source.onChange(() => { heard++; });
    r.choice.choose({ kind: 'custom', id: 'a', name: 'A', slots: { 1: 400 } });
    assert.equal(heard >= 1, true, 'the source announced it');
    const during = strip.rows();
    assert.ok(during.some((x) => x.state === 'computing' && x.stale === true), 'the old numbers stay, dimmed, while the new compute');
    await strip.settled();
    assert.ok(strip.rows().every((x) => x.state === 'ready' && x.stale !== true));
  });
  test('choosing the same thing again changes nothing and announces nothing', async () => {
    const r = await rig(); let n = 0; r.choice.onChanged(() => { n++; });
    r.choice.choose({ kind: 'none' }); r.choice.choose({ kind: 'none' }); r.choice.reset(); r.choice.reset();
    assert.equal(n, 2);   // active -> none, none -> active
  });
});

describe('IS-16: a clone or character that is gone', () => {
  const pick = async (r: Rig): Promise<void> => { await r.clones.read(VELA); assert.equal(r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'PvP' }), true); };
  test('after a read without the clone the choice is active again, cloneGone is raised once, and the inputs are the active ones', async () => {
    const r = await rig(); await pick(r);
    let gone = 0; r.choice.onCloneGone(() => { gone++; });
    r.jump.current = r.jump.current.filter((j) => j.jump_clone_id !== CLONE_A);
    await r.clones.read(VELA);
    assert.deepEqual(ids(r.source.inputFor({ kind: 'character', characterId: VELA })), ACTIVE_VELA, 'already the active ones before check()');
    r.choice.check(); r.choice.check(); r.choice.check();
    await Promise.resolve();
    assert.deepEqual(r.choice.current(), { kind: 'active' });
    assert.equal(r.choice.cloneGone(), true);
    assert.equal(gone, 1);
    r.choice.choose({ kind: 'none' });
    assert.equal(r.choice.cloneGone(), false, 'the next choice clears the flag');
  });
  test('the character leaving the list ends the choice', async () => {
    const roster = [...CHARS];
    const r = await rig({ chars: roster }); await pick(r);
    roster.splice(0, 1);
    let gone = 0; r.choice.onCloneGone(() => { gone++; });
    r.choice.check(); r.choice.check();
    assert.equal(r.choice.current().kind, 'active'); assert.equal(gone, 1);
  });
  test('the clones permission switched off ends the choice', async () => {
    let on = true; const fns = new Set<() => void>();
    const optional = { state: () => ({ skills: true, implants: true, clones: on }), request: async () => ({ skills: true, implants: true, clones: on }), onChange: (f: () => void) => { fns.add(f); return () => { fns.delete(f); }; } };
    const esi = { async get(p: EsiGetParams): Promise<EsiResult> { return { status: 200, body: p.path.endsWith('/implants') ? [] : { jump_clones: [{ jump_clone_id: 1, implants: [5] }] }, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }; } };
    const clones = createClonesAdapter({ esi, optional });
    const svc = createImplantChoice({ clones, characters: () => CHARS });
    await clones.read(VELA);
    assert.equal(svc.choose({ kind: 'clone', characterId: VELA, cloneId: 1, cloneName: 'c' }), true);
    on = false; fns.forEach((f) => f());
    assert.equal(svc.current().kind, 'active'); assert.equal(svc.cloneGone(), true);
  });
  test('an answer that was dropped (forget) does not end the choice: the ids chosen stay', async () => {
    const r = await rig(); await pick(r);
    r.clones.forget(VELA); r.choice.check();
    assert.equal(r.choice.current().kind, 'clone');
    assert.deepEqual(ids(r.source.inputFor({ kind: 'character', characterId: VELA })), [30001, 30002]);
  });
  test('the clone\'s implants changed at ESI: the numbers follow after check()', async () => {
    const r = await rig(); await pick(r);
    r.jump.current[0]!.implants = [30009];
    await r.clones.read(VELA); let n = 0; r.choice.onChanged(() => { n++; });
    r.choice.check();
    assert.deepEqual(ids(r.source.inputFor({ kind: 'character', characterId: VELA })), [30009]); assert.equal(n, 1);
  });
});

describe('review round', () => {
  const pick = async (r: Rig): Promise<void> => { await r.clones.read(VELA); assert.equal(r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'PvP' }), true); };
  test('SK-D4 only while the choice is active', async () => {
    const off = { state: () => ({ skills: true, implants: false, clones: true }), request: async () => ({ skills: true, implants: false, clones: true }) };
    const base = createFakeEngine();
    const esi = { async get(p: EsiGetParams): Promise<EsiResult> { return { status: 200, body: p.path.endsWith('/skills') ? { skills: [], total_sp: 1, unallocated_sp: 0 } : [], pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }; } };
    const adapter = createSkillsAdapter({ esi, engine: base, optional: off });
    const choice = createImplantChoice({ engine: base, characters: () => CHARS });
    const source = createSkillSource({ adapter, characters: () => CHARS, formatTime: () => '', engine: base, implants: choice });
    await source.read(VELA); source.select({ kind: 'character', characterId: VELA });
    const has = (): boolean => source.notices().some((n) => n.id === 'SK-D4');
    assert.equal(has(), true);
    choice.choose({ kind: 'custom', id: 'a', name: 'A', slots: { 1: 400 } });
    assert.equal(has(), false);
    choice.reset(); assert.equal(has(), true);
  });
  test('canFly does not follow the implant choice', async () => {
    const r = await rig(); const fit = VALID();
    assert.equal(await r.fly.canFly(fit, VELA) !== undefined, true);
    const n = r.evaluated.length;
    r.choice.choose(setChoice(r.sets[0]!));
    await r.fly.canFly(fit, VELA);
    assert.equal(r.evaluated.length, n, 'same answer from the cache, no compute for the set');
    assert.equal(r.evaluated.some((i) => implantKey(ids(i)) === implantKey(r.sets[0]!.members.map((m) => m.typeId))), false);
  });
  test('roster drops the owner: label() is active at once and changed and cloneGone fire', async () => {
    const roster = [...CHARS]; const r = await rig({ chars: roster }); await pick(r);
    let ch = 0; let gone = 0; r.choice.onChanged(() => { ch++; }); r.choice.onCloneGone(() => { gone++; });
    roster.splice(0, 1);
    assert.deepEqual(r.choice.label(), { kind: 'active' });
    assert.equal(ch, 1); assert.equal(gone, 1); assert.equal(r.choice.cloneGone(), true);
  });
  test('choose() keeps the gone flag until a choice is applied, and announces the flip', async () => {
    const r = await rig(); await pick(r);
    r.jump.current = r.jump.current.filter((j) => j.jump_clone_id !== CLONE_A); await r.clones.read(VELA); r.choice.check();
    assert.equal(r.choice.cloneGone(), true);
    assert.equal(r.choice.choose({ kind: 'custom', id: 'b', name: 'B', slots: { 11: 1 } }), false);
    assert.equal(r.choice.cloneGone(), true, 'a refused choice keeps it');
    let n = 0; r.choice.onChanged(() => { n++; });
    r.choice.reset();
    assert.equal(r.choice.cloneGone(), false); assert.equal(n, 1, 'active -> active still announces the flag flip');
  });
  test('stop() unsubscribes the clones permission listener and start() subscribes it again', async () => {
    let on = true; const fns = new Set<() => void>();
    const optional = { state: () => ({ skills: true, implants: true, clones: on }), request: async () => ({ skills: true, implants: true, clones: on }), onChange: (f: () => void) => { fns.add(f); return () => { fns.delete(f); }; } };
    const clones = createClonesAdapter({ optional });
    const svc = createImplantChoice({ clones, characters: () => CHARS });
    assert.equal(fns.size, 1); svc.stop(); assert.equal(fns.size, 0); svc.start(); assert.equal(fns.size, 1);
  });
  test('the source stop() stops the implant choice', async () => {
    const r = await rig(); r.choice.choose({ kind: 'none' }); r.source.stop();
    assert.equal(r.choice.current().kind, 'active');
  });
  test('loadSets failure is exposed by failed(); a retry works; a new sdeVersion drops the held sets', async () => {
    let fail = true; let calls = 0; let metaFn: ((m: { sdeVersion: string }, p: { sdeVersion: string }) => void) | undefined;
    const base = createFakeEngine();
    const svc = createImplantChoice({
      engine: { implantSets: async () => { calls++; if (fail) throw new Error('x'); return base.implantSets(); }, onMetaChange: ((f: never) => { metaFn = f; return () => undefined; }) as never },
      characters: () => CHARS,
    });
    assert.deepEqual(await svc.loadSets(), []); assert.equal(svc.failed(), true); assert.equal(svc.sets(), null);
    fail = false; assert.ok((await svc.loadSets()).length > 0); assert.equal(svc.failed(), false);
    await svc.loadSets(); assert.equal(calls, 2);
    metaFn!({ sdeVersion: 'b' }, { sdeVersion: 'a' }); assert.equal(svc.sets(), null);
    await svc.loadSets(); assert.equal(calls, 3);
  });
});

describe('permission and memory', () => {
  test('clones declined: a jump clone cannot be chosen, the choice stays active, and no clones call is made', async () => {
    const r = await rig({ clonesAllowed: false });
    assert.equal((await r.clones.read(VELA)).kind, 'declined');
    assert.equal(r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'PvP' }), false);
    assert.deepEqual(r.choice.current(), { kind: 'active' });
    assert.equal(r.calls.some((c) => c.endsWith('/clones')), false);
    assert.equal(r.choice.choose({ kind: 'none' }), true, 'the other choices work');
  });
  test('start() and stop() put the choice back to active, silently', async () => {
    const r = await rig(); r.choice.choose({ kind: 'none' });
    let n = 0; r.choice.onChanged(() => { n++; });
    r.choice.start(); assert.equal(r.choice.current().kind, 'active'); assert.equal(n, 0);
    r.choice.choose({ kind: 'none' }); r.choice.stop(); assert.equal(r.choice.current().kind, 'active');
  });
  test('nothing is written: no localStorage, sessionStorage or IndexedDB access, and the module imports no store', async () => {
    const touched: string[] = [];
    const trap = (name: string): void => { Object.defineProperty(globalThis, name, { configurable: true, get() { touched.push(name); throw new Error(name); } }); };
    const saved = ['localStorage', 'sessionStorage', 'indexedDB'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
    for (const [k] of saved) trap(k);
    try {
      const r = await rig(); await r.clones.read(VELA);
      r.choice.choose(setChoice(r.sets[0]!));
      r.choice.choose({ kind: 'custom', id: 'a', name: 'A', slots: { 1: 400 } });
      r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'PvP' });
      const strip = r.fly.strip(); strip.setFit(VALID()); strip.setOpen(true); await strip.settled();
      r.choice.reset(); r.choice.stop();
    } finally {
      for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k]; }
    }
    assert.deepEqual(touched, []);
    const src = readFileSync(join(PLUGIN_ROOT, 'src', 'logic', 'implantchoice.ts'), 'utf8');
    const code = src.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
    assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|\bstorage\b|\bstore\b|console\./);
    assert.doesNotMatch(code, /from '\.\.\/store|from '\.\/strings/);
  });
  test('the clone choice keeps no location: the choice, the label and the inputs carry none', async () => {
    const r = await rig(); await r.clones.read(VELA);
    r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: CLONE_A, cloneName: 'PvP' });
    const all = JSON.stringify([r.choice.current(), r.choice.label(), r.source.inputFor({ kind: 'allV' })]);
    assert.doesNotMatch(all, /60003760|location/);
  });
});
