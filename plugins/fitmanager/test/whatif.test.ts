// What if (board-skills): `whatIf.base` null means All skills V; overrides apply on the base; Reset. Skills and levels are invented test data.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createSkillsAdapter } from '../src/adapters/skills.js';
import { createFakeEngine } from '../src/engine/fake.js';
import type { EngineClient, SkillInput } from '../src/engine/types.js';
import { createEditor } from '../src/logic/editor.js';
import { createSkillSource, type CharacterRef, type SkillSource } from '../src/logic/skillsource.js';
import { mount } from '../src/pages/rail-view.js';
import { banner, whatIfTable } from '../src/pages/skills-view.js';
import { manualClock } from './clock.js';
import { byClass, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { asDoc, asEl, rig, VALID, rifter, mod, id as typeId } from './gui/railrig.js';

const VELA = 9001; const ORSA = 9002;
const CHARS: CharacterRef[] = [{ id: VELA, name: 'Vela Nyx' }, { id: ORSA, name: 'Orsa Kell' }];
const GUN = typeId('Gunnery'); const SPT = typeId('Small Projectile Turret'); const MPT = typeId('Medium Projectile Turret');
beforeEach(() => resetRecord());

const levelsInput = (i: SkillInput): Array<[number, number]> => { assert.equal(i.kind, 'levels'); return (i as { levels: Array<[number, number]> }).levels; };
function esiFor(skills: Record<number, Array<[number, number]>>, implants: number[] = []) {
  return {
    async get(p: EsiGetParams): Promise<EsiResult> {
      const body = p.path.endsWith('/skills')
        ? { skills: (skills[p.characterId] ?? []).map(([skill_id, lv]) => ({ skill_id, active_skill_level: lv, trained_skill_level: lv })), total_sp: 1, unallocated_sp: 0 }
        : implants;
      return { status: 200, body, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
}
function make(skills: Record<number, Array<[number, number]>> = { [VELA]: [[GUN, 4], [SPT, 3]] }, implants: number[] = [], engine?: EngineClient) {
  return createSkillSource({
    adapter: createSkillsAdapter({ esi: esiFor(skills, implants) }), characters: () => CHARS, formatTime: () => '14:02', engine: engine ?? createFakeEngine(),
  });
}
async function readVela(source: SkillSource): Promise<void> { source.select({ kind: 'character', characterId: VELA }); await source.settled(); }
const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();
const FIT = rifter(mod('200mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0));

describe('choosing What if', () => {
  test('from a read character the base is that character; the label is "What if ({name})" with its face', async () => {
    const source = make(); await readVela(source);
    source.select({ kind: 'whatIf' });
    assert.deepEqual(source.choice(), { kind: 'whatIf' });
    assert.equal(source.whatIf()!.base(), VELA);
    assert.deepEqual(source.label(), { text: 'What if (Vela Nyx)', face: 'VN' });
    assert.equal(source.whatIf()!.changed(), 0);
  });
  test('from All skills V, All skills 0 or an unread character the base is null (All skills V): "What if (All skills V)" with no face', async () => {
    for (const first of [{ kind: 'allV' }, { kind: 'allZero' }] as const) {
      const source = make(); source.select(first); source.select({ kind: 'whatIf' });
      assert.equal(source.whatIf()!.base(), null);
      assert.deepEqual(source.label(), { text: 'What if (All skills V)', face: null });
    }
    const failing = createSkillSource({ adapter: createSkillsAdapter({}), characters: () => CHARS, formatTime: () => '14:02' });
    failing.select({ kind: 'character', characterId: ORSA }); await failing.settled();
    failing.select({ kind: 'whatIf' });
    assert.equal(failing.whatIf()!.base(), null, 'a character that could not be read is not a base');
  });
  test('whatIf() is null while another source is chosen', async () => {
    const source = make(); assert.equal(source.whatIf(), null);
    source.select({ kind: 'whatIf' }); source.select({ kind: 'allZero' }); assert.equal(source.whatIf(), null);
  });
  test('the picker checks What if…', () => {
    const source = make(); source.select({ kind: 'whatIf' });
    assert.deepEqual(source.pickerItems().whatIf, { checked: true });
    assert.equal(source.pickerItems().allV.checked, false);
  });
});

describe('overrides apply on the base', () => {
  test('base null and no override: All skills V exactly', () => {
    const source = make(); source.select({ kind: 'whatIf' });
    assert.deepEqual(source.input(), { kind: 'allV' });
  });
  test('base null with overrides: kind levels with base allV and the overrides as pairs, an override to 0 kept', async () => {
    const source = make(); source.select({ kind: 'whatIf' });
    const rows = await rowsOf(source);
    assert.deepEqual(rows.map((r) => r.id).sort(), [GUN, SPT].sort(), 'rows: the closure of the fit');
    source.whatIf()!.set(SPT, 2); source.whatIf()!.set(GUN, 0);
    assert.deepEqual(source.input(), { kind: 'levels', levels: [[GUN, 0], [SPT, 2]].sort((a, b) => a![0]! - b![0]!), base: 'allV' });
    assert.equal(source.whatIf()!.level(GUN), 0); assert.equal(source.whatIf()!.baseLevel(GUN), 5);
  });
  test('base character: its active levels and implants, the overrides on top, an override to 0 removes the skill', async () => {
    const source = make({ [VELA]: [[GUN, 4], [SPT, 3], [MPT, 1]] }, [10, 11]);
    await readVela(source); source.select({ kind: 'whatIf' });
    const w = source.whatIf()!;
    assert.deepEqual(source.input(), { kind: 'levels', levels: [...[[GUN, 4], [SPT, 3], [MPT, 1]].sort((a, b) => a![0]! - b![0]!)], implants: [10, 11] });
    w.set(SPT, 5); w.set(MPT, 0);
    assert.deepEqual(source.input(), { kind: 'levels', levels: [[GUN, 4], [SPT, 5]].sort((a, b) => a![0]! - b![0]!), implants: [10, 11] });
    assert.equal(w.level(SPT), 5); assert.equal(w.baseLevel(SPT), 3);
  });
  test('an override equal to the base level is no change; changed() counts the others', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    const w = source.whatIf()!;
    w.set(SPT, 3); assert.equal(w.changed(), 0);
    w.set(SPT, 4); w.set(GUN, 5); assert.equal(w.changed(), 2);
    w.set(SPT, 3); assert.equal(w.changed(), 1, 'back to the base level: not a change any more');
  });
  test('Reset drops every override and the input is the base again; the source stays What if', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    const base = source.input();
    source.whatIf()!.set(SPT, 5);
    assert.notDeepEqual(source.input(), base);
    source.whatIf()!.reset();
    assert.deepEqual(source.input(), base); assert.equal(source.whatIf()!.changed(), 0); assert.deepEqual(source.choice(), { kind: 'whatIf' });
  });
  test('leaving What if forgets the overrides; choosing it again starts from the then chosen source', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    source.whatIf()!.set(SPT, 5);
    source.select({ kind: 'allV' }); source.select({ kind: 'whatIf' });
    assert.equal(source.whatIf()!.changed(), 0); assert.equal(source.whatIf()!.base(), null);
  });
  test('choosing What if again while it is chosen keeps the overrides', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    source.whatIf()!.set(SPT, 5); source.select({ kind: 'whatIf' });
    assert.equal(source.whatIf()!.changed(), 1);
  });
  test('a change notifies; so does Reset', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    let n = 0; source.onChange(() => { n++; });
    source.whatIf()!.set(SPT, 5); source.whatIf()!.reset();
    assert.equal(n, 2);
  });
  test('the SK-10 and SK-12 notices follow the base character', async () => {
    const adapter = createSkillsAdapter({ esi: { async get(p) { return { status: 200, body: p.path.endsWith('/skills') ? { skills: [{ skill_id: GUN, active_skill_level: 2, trained_skill_level: 5 }] } : [], pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }; } } });
    const source = createSkillSource({ adapter, characters: () => CHARS, formatTime: () => '14:02' });
    await readVela(source); source.select({ kind: 'whatIf' });
    assert.deepEqual(source.notices().map((n) => n.id), ['SK-10']);
  });
});

async function rowsOf(source: SkillSource, fit = FIT) {
  source.whatIfRows(fit); await source.settled();
  const rows = source.whatIfRows(fit);
  assert.ok(rows !== null, 'rows are loaded');
  return rows!;
}

describe('the rows: the skills the open fit needs', () => {
  test('null while loading, then the closure in the engine order with names, each skill once', async () => {
    const source = make(); source.select({ kind: 'whatIf' });
    assert.equal(source.whatIfRows(FIT), null);
    await source.settled();
    const rows = source.whatIfRows(FIT)!;
    assert.ok(rows.length >= 2);
    assert.deepEqual(rows.map((r) => r.name).filter((n) => n === 'Gunnery' || n === 'Small Projectile Turret').length, 2);
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  });
  test('another fit loads its own rows', async () => {
    const source = make(); source.select({ kind: 'whatIf' });
    const other = rifter(mod('425mm AutoCannon II', 'high', 0));
    const a = await rowsOf(source, FIT); const b = await rowsOf(source, other);
    assert.notDeepEqual(a.map((r) => r.id), b.map((r) => r.id));
  });
  test('an engine that fails gives no rows (the table stays empty, nothing throws)', async () => {
    const failing = { ...createFakeEngine(), requiredSkills: async () => { throw new Error('x'); } } as EngineClient;
    const source = make(undefined, [], failing); source.select({ kind: 'whatIf' });
    source.whatIfRows(FIT); await source.settled();
    assert.deepEqual(source.whatIfRows(FIT), []);
  });
});

describe('SK-9 views', () => {
  test('the banner: the changed count and the base name, with Reset', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    const { doc, root } = makeDom();
    const draw = (): FakeNode => { root.childNodes.splice(0); root.appendChild(banner(asDoc(doc), source) as never); return byClass(root, 'fm-banner')[0]!; };
    assert.equal(text(draw().querySelector('p')!), 'What if: 0 skills changed from Vela Nyx.');
    source.whatIf()!.set(SPT, 5);
    assert.equal(text(draw().querySelector('p')!), 'What if: 1 skill changed from Vela Nyx.');
    source.whatIf()!.set(GUN, 5);
    const b = draw();
    assert.equal(text(b.querySelector('p')!), 'What if: 2 skills changed from Vela Nyx.');
    assert.equal(b.getAttribute('role'), 'status');
    const reset = b.querySelector('button')!;
    assert.equal(reset.textContent, 'Reset');
    reset.click();
    assert.equal(source.whatIf()!.changed(), 0);
  });
  test('the banner of a null base names All skills V', () => {
    const source = make(); source.select({ kind: 'whatIf' });
    const { doc, root } = makeDom(); root.appendChild(banner(asDoc(doc), source) as never);
    assert.equal(text(byClass(root, 'fm-banner')[0]!.querySelector('p')!), 'What if: 0 skills changed from All skills V.');
  });
  test('the table: heads Skill, {base}, What if; a row per skill with the base level and a level field; changed rows are marked', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    const rows = await rowsOf(source);
    source.whatIf()!.set(SPT, 5);
    const { doc, root } = makeDom(); root.appendChild(whatIfTable(asDoc(doc), source, rows) as never);
    const tbl = byClass(root, 'fm-tbl')[0]!;
    assert.deepEqual(tbl.querySelectorAll('th').map(text), ['Skill', 'Vela Nyx', 'What if']);
    assert.deepEqual(tbl.querySelectorAll('th').map((h) => h.classNames()), [[], ['n'], ['n']]);
    const trs = tbl.querySelectorAll('tbody tr');
    assert.equal(trs.length, rows.length);
    const spt = trs.find((tr) => text(tr.querySelector('td')!) === 'Small Projectile Turret')!;
    assert.deepEqual(spt.querySelectorAll('td').slice(1).map((c) => c.classNames()), [['n'], ['n']]);
    assert.equal(text(spt.querySelectorAll('td')[1]!), 'III');
    const inp = spt.querySelector('input')!;
    assert.deepEqual([inp.getAttribute('aria-label'), inp.value, inp.classNames()], ['Small Projectile Turret level', 'V', ['fm-lvl']]);
    assert.ok(spt.classNames().includes('is-chg'));
    const gun = trs.find((tr) => text(tr.querySelector('td')!) === 'Gunnery')!;
    assert.ok(!gun.classNames().includes('is-chg')); assert.equal(gun.querySelector('input')!.value, 'IV');
  });
  test('editing a level field sets the override: roman or digit, 0 to V; anything else puts the old value back', async () => {
    const source = make(); await readVela(source); source.select({ kind: 'whatIf' });
    const rows = await rowsOf(source);
    const { doc, root } = makeDom(); root.appendChild(whatIfTable(asDoc(doc), source, rows) as never);
    const field = (): FakeNode => byClass(root, 'fm-tbl')[0]!.querySelectorAll('tbody tr').find((tr) => text(tr.querySelector('td')!) === 'Small Projectile Turret')!.querySelector('input')!;
    const type = (v: string): void => { const f = field(); f.value = v; f.dispatch('change'); };
    type('V'); assert.equal(source.whatIf()!.level(SPT), 5);
    type('2'); assert.equal(source.whatIf()!.level(SPT), 2);
    type('iv'); assert.equal(source.whatIf()!.level(SPT), 4);
    type('0'); assert.equal(source.whatIf()!.level(SPT), 0);
    type('9'); assert.equal(source.whatIf()!.level(SPT), 0, '9 is no level');
    assert.equal(field().value, '0', 'the field shows the kept level');
    type('x'); assert.equal(source.whatIf()!.level(SPT), 0);
  });
});

describe('the rail shows What if', () => {
  test('header "What if ({name})", the banner and the table of the open fit', async () => {
    const r = await rig(VALID());
    const source = createSkillSource({ adapter: createSkillsAdapter({ esi: esiFor({ [VELA]: [[GUN, 4], [SPT, 3]] }) }), characters: () => CHARS, formatTime: () => '14:02', engine: r.engine });
    mount(asDoc(r.doc), asEl(r.root), r.app, { source });
    await readVela(source); source.select({ kind: 'whatIf' }); await source.settled(); await r.settle();
    assert.equal(byClass(r.root, 'fm-skl')[0]!.textContent.trim(), 'VNWhat if (Vela Nyx)');
    assert.equal(byClass(r.root, 'fm-banner').length, 1);
    const names = byClass(r.root, 'fm-tbl')[0]!.querySelectorAll('tbody tr').map((tr) => text(tr.querySelector('td')!));
    assert.ok(names.includes('Gunnery') && names.includes('Small Projectile Turret'), names.join());
    source.select({ kind: 'allV' });
    assert.equal(byClass(r.root, 'fm-banner').length, 0); assert.equal(byClass(r.root, 'fm-tbl').length, 0);
  });
});

describe('the editor evaluates the what-if levels', () => {
  test('an override re-evaluates with the changed levels; Reset goes back', async () => {
    const clock = manualClock(); const base = createFakeEngine(); const seen: SkillInput[] = [];
    const engine: EngineClient = { ...base, evaluate: (f, s, o, p) => { seen.push(structuredClone(s)); return base.evaluate(f, s, o, p); } };
    const source = make(undefined, [], engine);
    const editor = createEditor({ engine, clock, newId: () => 'd', loadBody: async () => null, persist: () => undefined, skills: () => source.input() });
    const settle = async (): Promise<void> => { await clock.advance(60); await clock.flush(); await editor.settled(); };
    await editor.openText(await engine.render(VALID(), 'T')); await settle();
    await readVela(source); editor.refresh(); await settle();
    source.select({ kind: 'whatIf' }); editor.refresh(); await settle();
    const n = seen.length;
    assert.equal(n, 2, 'the same levels as the character: no second evaluation for entering What if');
    source.whatIf()!.set(SPT, 5); editor.refresh(); await settle();
    assert.deepEqual(levelsInput(seen[n]!), [[GUN, 4], [SPT, 5]].sort((a, b) => a![0]! - b![0]!));
    source.whatIf()!.reset(); editor.refresh(); await settle();
    assert.deepEqual(levelsInput(seen[n + 1]!), [[GUN, 4], [SPT, 3]].sort((a, b) => a![0]! - b![0]!));
  });
});
