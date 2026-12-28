// Skill source picker (board-skills): the item order, the rail label per source, and the reading states per adapter state.
// Characters, ids and levels are invented test data, nobody's skills.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createFakeEngine } from '../src/engine/fake.js';
import type { EngineClient, Evaluation, FitSkillReq, SkillLevel } from '../src/engine/types.js';
import { flyResult } from '../src/logic/skillbadges.js';
import { createEditor } from '../src/logic/editor.js';
import { manualClock } from './clock.js';
import { createSkillsAdapter, type SkillsAdapter } from '../src/adapters/skills.js';
import { createSkillSource, type CharacterRef, type SkillSource } from '../src/logic/skillsource.js';
import { t } from '../src/logic/strings.js';
import { flyBadgeEl, missingListEl, noticeEls, pickerMenu } from '../src/pages/skills-view.js';
import { mount } from '../src/pages/rail-view.js';
import { byClass, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { rejection } from './fakes.js';
import { asDoc, asEl, rig, VALID } from './gui/railrig.js';

const VELA = 9001; const ORSA = 9002; const TAMSIN = 9003;
const CHARS: CharacterRef[] = [{ id: VELA, name: 'Vela Nyx' }, { id: ORSA, name: 'Orsa Kell' }, { id: TAMSIN, name: 'Tamsin Rho' }];
const skill = (skill_id: number, active_skill_level: number, trained_skill_level = active_skill_level) => ({ skill_id, active_skill_level, trained_skill_level, skillpoints_in_skill: 1 });
type Answer = { status: number; body: unknown } | { reject: string };
beforeEach(() => resetRecord());

/** An esi.get that answers per character; `gate` holds every answer until released. */
function esiFor(per: Record<number, { skills: Answer; implants?: Answer }>, gate?: { wait: Promise<void> }) {
  return {
    async get(p: EsiGetParams): Promise<EsiResult> {
      if (gate) await gate.wait;
      const route = p.path.endsWith('/skills') ? 'skills' : 'implants';
      const a = (route === 'skills' ? per[p.characterId]?.skills : per[p.characterId]?.implants ?? { status: 200, body: [] }) as Answer;
      if ('reject' in a) throw rejection(a.reject as never);
      return { status: a.status, body: structuredClone(a.body), pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
}
const okSkills = (...s: ReturnType<typeof skill>[]): Answer => ({ status: 200, body: { skills: s, total_sp: 1, unallocated_sp: 0 } });
function make(adapter: SkillsAdapter, chars: CharacterRef[] = CHARS) {
  const source = createSkillSource({ adapter, characters: () => chars, formatTime: () => '14:02' });
  return source;
}
const items = (menu: FakeNode): FakeNode[] => byRole(menu, 'menuitemradio');
const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();
const open = (source: SkillSource) => { const { doc } = makeDom(); const m = pickerMenu(asDoc(doc), source, { close: () => undefined }); return m.el as unknown as FakeNode; };
/** [face?, name, sub?] of one picker item. */
const row = (i: FakeNode): string[] => {
  const face = byClass(i, 'fm-face')[0]; const sub = byClass(i, 'fm-mi-s')[0];
  const nameSpan = i.childNodes.filter((c) => c.tagName === 'span' && !c.classNames().includes('fm-face'))[0]!;
  return [...(face ? [face.textContent] : []), nameSpan.childNodes[0]!.textContent, ...(sub ? [sub.textContent] : [])];
};
const noticeTexts = (source: SkillSource): string[] => source.notices().map((n) => n.text);

describe('SK-1 the picker', () => {
  test('item order: All skills V, All skills 0, the characters in list order, What if…; hr between the groups; menu named Skills', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({}) }));
    const menu = open(source);
    assert.equal(menu.getAttribute('role'), 'menu');
    assert.equal(menu.getAttribute('aria-label'), t('fm.sk.1.title'));
    assert.equal(byClass(menu, 'fm-menu-h')[0]!.textContent, t('fm.sk.1.title'));
    assert.deepEqual(items(menu).map(row), [
      ['All skills V'], ['All skills 0'],
      ['VN', 'Vela Nyx', 'Skills not read yet'], ['OK', 'Orsa Kell', 'Skills not read yet'], ['TR', 'Tamsin Rho', 'Skills not read yet'],
      ['What if…'],
    ]);
    const kinds = menu.childNodes.map((c) => c.tagName);
    assert.deepEqual(kinds, ['div', 'button', 'button', 'hr', 'button', 'button', 'button', 'hr', 'button']);
  });

  test('exactly one item is checked: All skills V is the default', () => {
    const menu = open(make(createSkillsAdapter({ esi: esiFor({}) })));
    assert.deepEqual(items(menu).map((i) => i.getAttribute('aria-checked')), ['true', 'false', 'false', 'false', 'false', 'false']);
  });

  test('a character shows "as of {time}" once its skills are read; the others say "Skills not read yet"', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(1, 5)) } }) }));
    source.select({ kind: 'character', characterId: VELA });
    await source.settled();
    const rows = items(open(source));
    assert.deepEqual(row(rows[2]!), ['VN', 'Vela Nyx', 'as of 14:02']);
    assert.deepEqual(row(rows[3]!), ['OK', 'Orsa Kell', 'Skills not read yet']);
    assert.equal(rows[2]!.getAttribute('aria-checked'), 'true');
    assert.equal(rows[0]!.getAttribute('aria-checked'), 'false');
  });

  test('clicking an item selects it and closes the picker', () => {
    const { doc } = makeDom(); let closed = 0;
    const source = make(createSkillsAdapter({ esi: esiFor({}) }));
    const menu = pickerMenu(asDoc(doc), source, { close: () => { closed++; } }).el as unknown as FakeNode;
    items(menu)[1]!.click();
    assert.deepEqual(source.choice(), { kind: 'allZero' });
    assert.equal(closed, 1);
  });
});

describe('ED-9 the label per source', () => {
  test('All skills V, All skills 0, a read character, reading', async () => {
    let release!: () => void;
    const gate = { wait: new Promise<void>((r) => { release = r; }) };
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(1, 5)) } }, gate) }));
    assert.deepEqual(source.label(), { text: 'All skills V', face: null });
    source.select({ kind: 'allZero' });
    assert.deepEqual(source.label(), { text: 'All skills 0', face: null });
    source.select({ kind: 'character', characterId: VELA });
    assert.deepEqual(source.label(), { text: 'Vela Nyx', face: 'VN' }, 'SK-3: the board names the character while reading');
    release(); await source.settled();
    assert.deepEqual(source.label(), { text: 'Vela Nyx · as of 14:02', face: 'VN' });
  });
});

describe('SK-2 to SK-6 per adapter state (numbers stay at All skills V and the label says so)', () => {
  const falls = (source: SkillSource): void => {
    assert.deepEqual(source.input(), { kind: 'allV' });
    assert.deepEqual(source.label(), { text: 'All skills V', face: null });
  };

  test('SK-2 not read yet: the text, a primary Read skills action; it reads when run', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [ORSA]: { skills: okSkills(skill(1, 5)) } }) }), CHARS);
    source.select({ kind: 'character', characterId: ORSA });
    await source.settled();
    source.forget(ORSA);                                     // the snapshot is gone (page restart): selected, nothing held
    const [n] = source.notices();
    assert.equal(n!.id, 'SK-2'); assert.equal(n!.tone, 'own'); assert.equal(n!.role, 'status');
    assert.equal(n!.text, 'Skills for Orsa Kell are not read yet. Using all skills V.');
    assert.deepEqual([n!.action!.label, n!.action!.primary], ['Read skills', true]);
    falls(source);
    n!.action!.run(); await source.settled();
    assert.deepEqual(source.notices(), []);
    assert.equal(source.input().kind, 'levels');
  });

  test('SK-3 reading: spinner status, no action', async () => {
    let release!: () => void;
    const gate = { wait: new Promise<void>((r) => { release = r; }) };
    const source = make(createSkillsAdapter({ esi: esiFor({ [ORSA]: { skills: okSkills(skill(1, 5)) } }, gate) }));
    source.select({ kind: 'character', characterId: ORSA });
    const [n] = source.notices();
    assert.deepEqual([n!.id, n!.tone, n!.role, n!.text, n!.spin, n!.action], ['SK-3', 'own', 'status', 'Reading skills…', true, null]);
    assert.deepEqual(source.input(), { kind: 'allV' }, 'numbers stay at all skills V until the snapshot arrives');
    release(); await source.settled();
  });

  test('SK-4 read failed: bad alert, Retry reads again', async () => {
    let n = 0;
    const esi = { async get(p: EsiGetParams): Promise<EsiResult> { n++; if (n <= 2) throw rejection('unavailable'); return { status: 200, body: p.path.endsWith('/skills') ? { skills: [skill(1, 5)] } : [], pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false }; } };
    const source = make(createSkillsAdapter({ esi }));
    source.select({ kind: 'character', characterId: ORSA }); await source.settled();
    const [note] = source.notices();
    assert.deepEqual([note!.id, note!.tone, note!.role, note!.text], ['SK-4', 'bad', 'alert', 'Could not read skills for Orsa Kell. Using all skills V.']);
    assert.deepEqual([note!.action!.label, note!.action!.primary], ['Try again', false]);
    falls(source);
    note!.action!.run(); await source.settled();
    assert.deepEqual(source.notices(), []);
  });

  test('SK-4 with an error that retrying cannot fix has no Retry', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [ORSA]: { skills: { reject: 'bad_params' } } }) }));
    source.select({ kind: 'character', characterId: ORSA }); await source.settled();
    const [note] = source.notices();
    assert.equal(note!.id, 'SK-4'); assert.equal(note!.action, null);
  });

  test('UX-F-04: SK-5 has an action', async () => {
    const opened: number[] = [];
    const source = createSkillSource({ adapter: createSkillsAdapter({ esi: esiFor({ [TAMSIN]: { skills: { reject: 'not_permitted' } } }) }), characters: () => CHARS, formatTime: () => '14:02', reauthorise: (id) => { opened.push(id); } });
    source.select({ kind: 'character', characterId: TAMSIN }); await source.settled();
    const [n] = source.notices();
    assert.equal(n!.id, 'SK-5');
    assert.deepEqual([n!.action?.label, n!.action?.primary], ['Re-authorise', false]);
    n!.action!.run();
    assert.deepEqual(opened, [TAMSIN]);
  });

  test('SK-5 token lacks the scope (the adapter says reauth): warn status naming the character, no action without a host hook', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [TAMSIN]: { skills: { reject: 'not_permitted' } } }) }));
    source.select({ kind: 'character', characterId: TAMSIN }); await source.settled();
    const [n] = source.notices();
    assert.deepEqual([n!.id, n!.tone, n!.role, n!.text, n!.action], ['SK-5', 'warn', 'status', 'Tamsin Rho must sign in again before skills can be read. Re-authorise in Settings > Characters.', null]);
    falls(source);
  });

  test('SK-6 not granted (the host gives no esi namespace, the adapter says notAllowed): warn status, no name, no action', async () => {
    const source = make(createSkillsAdapter({}));
    source.select({ kind: 'character', characterId: ORSA }); await source.settled();
    const [n] = source.notices();
    assert.deepEqual([n!.id, n!.tone, n!.role, n!.text, n!.action], ['SK-6', 'warn', 'status', 'Reading skills is not allowed for this plugin. Allow it in Settings > Privacy.', null]);
    falls(source);
  });

  test('SK-5 and SK-6 are different triggers: a denied esi call is reauth, no namespace is notAllowed', async () => {
    const denied = createSkillsAdapter({ esi: esiFor({ [ORSA]: { skills: { reject: 'not_permitted' } } }) });
    assert.equal((await denied.read(ORSA)).kind, 'reauth');
    assert.equal((await createSkillsAdapter({}).read(ORSA)).kind, 'notAllowed');
  });

  test('no notice for All skills V, All skills 0 and a read character', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(1, 5)) } }) }));
    assert.deepEqual(noticeTexts(source), []);
    source.select({ kind: 'allZero' }); assert.deepEqual(noticeTexts(source), []);
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.deepEqual(noticeTexts(source), []);
  });

  test('the notice view draws fm-msg with the tone, the role, the tag-free text and the action buttons', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [ORSA]: { skills: { reject: 'unavailable' } } }) }));
    source.select({ kind: 'character', characterId: ORSA }); await source.settled();
    const { doc, root } = makeDom();
    for (const e of noticeEls(asDoc(doc), source.notices())) root.appendChild(e as never);
    const msg = byClass(root, 'fm-msg')[0]!;
    assert.equal(msg.getAttribute('data-tone'), 'bad'); assert.equal(msg.getAttribute('role'), 'alert');
    assert.equal(text(msg.querySelector('p')!), 'Could not read skills for Orsa Kell. Using all skills V.');
    assert.equal(byClass(msg, 'fm-acts')[0]!.querySelector('button')!.textContent, 'Try again');
  });
});

describe('the engine input of a character (SkillInput) and N12', () => {
  test('a read character gives levels (active levels, zeros absent) and its implants; All skills V and 0 give no implants', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(3300, 4, 5), skill(3301, 0, 0)), implants: { status: 200, body: [10, 11] } } }) }));
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.deepEqual(source.input(), { kind: 'levels', levels: [[3300, 4]], implants: [10, 11] });
    source.select({ kind: 'allZero' });
    assert.deepEqual(source.input(), { kind: 'allZero' });
  });

  test('evaluable waits for the engine, then for the snapshot; an absent engine is down', async () => {
    let state = 'starting'; const subs = new Set<(s: string) => void>();
    const engine = { state: () => state, onState: (fn: (s: string) => void) => { subs.add(fn); return () => { subs.delete(fn); }; } };
    const adapter = createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(3300, 4)) } }), engine });
    const source = make(adapter);
    source.select({ kind: 'character', characterId: VELA });
    let got: unknown = null;
    void source.evaluable().then((r) => { got = r; });
    await source.settled();
    assert.equal(got, null, 'the snapshot is read, the engine is not ready: no evaluation yet');
    state = 'ready'; subs.forEach((f) => f('ready'));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(got, { kind: 'ready', input: { kind: 'levels', levels: [[3300, 4]], implants: [] } });
    state = 'absent';
    assert.deepEqual(await source.evaluable(), { kind: 'engineDown' });
  });

  test('a character that leaves the list falls back to All skills V', async () => {
    let chars = CHARS;
    const source = createSkillSource({ adapter: createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(1, 5)) } }) }), characters: () => chars, formatTime: () => '14:02' });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    chars = [CHARS[1]!];
    assert.deepEqual(source.choice(), { kind: 'allV' });
    assert.equal(source.input().kind, 'allV');
  });

  test('onChange fires on select, on read start and on read end; the unsubscribe stops it', async () => {
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(1, 5)) } }) }));
    let n = 0; const off = source.onChange(() => { n++; });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.ok(n >= 2, `${n}`);
    off(); const was = n;
    source.select({ kind: 'allV' });
    assert.equal(n, was);
  });
});

describe('the rail header and notices follow the source (hook RailHooks.source)', () => {
  test('the header names the source and the notice stands under it', async () => {
    const r = await rig(VALID());
    const source = make(createSkillsAdapter({ esi: esiFor({ [ORSA]: { skills: { reject: 'unavailable' } } }) }));
    mount(asDoc(r.doc), asEl(r.root), r.app, { source });
    assert.equal(byClass(r.root, 'fm-skl')[0]!.textContent.trim(), 'All skills V');
    source.select({ kind: 'allZero' });
    assert.equal(byClass(r.root, 'fm-skl')[0]!.textContent.trim(), 'All skills 0');
    source.select({ kind: 'character', characterId: ORSA }); await source.settled();
    assert.equal(byClass(r.root, 'fm-skl')[0]!.textContent.trim(), 'All skills V');
    assert.equal(byClass(r.root, 'fm-msg').length, 1);
    assert.equal(text(byClass(r.root, 'fm-msg')[0]!.querySelector('p')!), 'Could not read skills for Orsa Kell. Using all skills V.');
  });
});

describe('the editor evaluates with the chosen source', () => {
  async function editorRig(source: SkillSource) {
    const clock = manualClock();
    const base = createFakeEngine(); const seen: unknown[] = [];
    const engine: EngineClient = { ...base, evaluate: (f, skills, o, p) => { seen.push(structuredClone(skills)); return base.evaluate(f, skills, o, p); } };
    const editor = createEditor({ engine, clock, newId: () => 'draft-1', loadBody: async () => null, persist: () => undefined, skills: () => source.input() });
    await editor.openText(await engine.render(VALID(), 'Test fit'));
    const settle = async (): Promise<void> => { await clock.advance(60); await clock.flush(); await editor.settled(); };
    await settle();
    return { editor, seen, settle };
  }

  test('All skills V first; choosing a character re-evaluates once the snapshot is in (levels and implants), not while it is read', async () => {
    let release!: () => void;
    const gate = { wait: new Promise<void>((r) => { release = r; }) };
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(3300, 4, 5)), implants: { status: 200, body: [10] } } }, gate) }));
    const r = await editorRig(source);
    r.editor.numbers();
    assert.deepEqual(r.seen, [{ kind: 'allV' }]);
    source.select({ kind: 'character', characterId: VELA });
    r.editor.refresh(); await r.settle();
    assert.equal(r.seen.length, 1, 'reading: the numbers stay at All skills V and nothing is asked again');
    release(); await source.settled();
    r.editor.refresh(); await r.settle();
    assert.deepEqual(r.seen[1], { kind: 'levels', levels: [[3300, 4]], implants: [10] });
    source.select({ kind: 'allZero' });
    r.editor.refresh(); await r.settle();
    assert.deepEqual(r.seen[2], { kind: 'allZero' });
    r.editor.refresh(); await r.settle();
    assert.equal(r.seen.length, 3, 'the same pilot is not evaluated twice');
  });
});

// ---- skill badges and missing list ------------------------------------------------------------------------------------------
const NAMES: Record<number, string> = { 1: 'Heavy Assault Cruisers', 2: 'Gallente Cruiser', 3: 'Drone Interfacing' };
const nameOf = (id: number): string => NAMES[id] ?? `#${id}`;
const missing = (...m: Array<[number, number, number]>) => m.map(([typeId, needs, has]) => ({ typeId, needs: needs as SkillLevel, has: has as SkillLevel }));
const implantEntry = { what: 'Implant 77 is not in this engine\'s data', affects: ['dps' as const] };

describe('SK-7 badge and missing-skills list', () => {
  test('ok: "Can fly", tone ok, no list', () => {
    const r = flyResult({ typeId: 9, ok: true, missing: [] }, { temporary: [], nameOf });
    assert.deepEqual([r.kind, r.badge, r.list], ['can', { tone: 'ok', icon: '✓', text: 'Can fly' }, null]);
  });
  test('not ok: "Cannot fly" (warn), the count only in the list header, one line per missing skill in the engine order', () => {
    const r = flyResult({ typeId: 9, ok: false, missing: missing([1, 4, 2], [2, 5, 4], [3, 4, 3]) }, { temporary: [], nameOf });
    assert.deepEqual([r.kind, r.badge], ['cannot', { tone: 'warn', icon: '!', text: 'Cannot fly' }]);
    assert.deepEqual(r.list, {
      header: '3 skills missing',
      lines: ['Heavy Assault Cruisers: needs IV, has II', 'Gallente Cruiser: needs V, has IV', 'Drone Interfacing: needs IV, has III'],
      note: 'Training time is not computed.',
    });
    assert.ok(!r.badge.text.includes('3'));
  });
  test('one missing skill reads "1 skill missing"; a skill the pilot lacks entirely has "has 0"', () => {
    const r = flyResult({ typeId: 9, ok: false, missing: missing([1, 3, 0]) }, { temporary: [], nameOf });
    assert.equal(r.list!.header, '1 skill missing');
    assert.deepEqual(r.list!.lines, ['Heavy Assault Cruisers: needs III, has 0']);
  });
  test('SK-12: ok, but an own skill of the item comes from an expert system: "Can fly: temporary" (warn); a temporary prerequisite of a trained skill is plain Can fly', () => {
    const required = { typeId: 9, direct: [[1, 3]], all: [[1, 3], [2, 5]] } as FitSkillReq;
    const r = flyResult({ typeId: 9, ok: true, missing: [] }, { required, temporary: [1], nameOf });
    assert.deepEqual([r.kind, r.badge, r.list], ['temporary', { tone: 'warn', icon: '!', text: 'Can fly: temporary' }, null]);
    assert.equal(flyResult({ typeId: 9, ok: true, missing: [] }, { required, temporary: [2], nameOf }).kind, 'can', 'skill 2 is only a prerequisite of skill 1');
    assert.equal(flyResult({ typeId: 9, ok: true, missing: [] }, { required, temporary: [7], nameOf }).kind, 'can');
    assert.equal(flyResult({ typeId: 9, ok: true, missing: [] }, { temporary: [2], nameOf }).kind, 'can', 'no requirement list: nothing to compare');
  });
  test('Cannot fly wins over temporary', () => {
    const required = { typeId: 9, direct: [], all: [[2, 5]] } as FitSkillReq;
    assert.equal(flyResult({ typeId: 9, ok: false, missing: missing([1, 4, 2]) }, { required, temporary: [2], nameOf }).kind, 'cannot');
  });
  test('the badge text is at most 18 characters', () => {
    for (const id of ['fm.bd.canFly', 'fm.bd.cannotFly', 'fm.bd.canFlyTemp'] as const) assert.ok(t(id).length <= 18, id);
  });
  test('the view: badge span and the popover with header, list items (soft) and the hint, as on the board', () => {
    const { doc, root } = makeDom();
    const r = flyResult({ typeId: 9, ok: false, missing: missing([1, 4, 2], [2, 5, 4]) }, { temporary: [], nameOf });
    root.appendChild(flyBadgeEl(asDoc(doc), r) as never);
    const bdg = byClass(root, 'fm-bdg')[0]!;
    assert.equal(bdg.getAttribute('data-tone'), 'warn');
    assert.equal(bdg.querySelector('i')!.textContent, '!'); assert.equal(bdg.querySelector('i')!.getAttribute('aria-hidden'), 'true');
    assert.equal(text(bdg), '! Cannot fly'.replace('! ', '!'));
    const pop = missingListEl(asDoc(doc), r, 'Ishtar · Sentry Ishtar for Orsa Kell') as unknown as FakeNode;
    root.appendChild(pop as never);
    assert.deepEqual([pop.getAttribute('role'), pop.getAttribute('aria-label'), pop.classNames()], ['dialog', 'Missing skills', ['fm-pop']]);
    assert.equal(text(byClass(pop, 'fm-acts')[0]!), '!Cannot flyIshtar · Sentry Ishtar for Orsa Kell');
    assert.equal(text(pop.querySelector('b')!), '2 skills missing');
    const lis = pop.querySelectorAll('li');
    assert.deepEqual(lis.map(text), ['Heavy Assault Cruisers: needs IV, has II', 'Gallente Cruiser: needs V, has IV']);
    assert.ok(lis.every((li) => li.getAttribute('data-sev') === 'soft'));
    assert.equal(text(byClass(pop, 'fm-hint')[0]!), 'Training time is not computed.');
  });
  test('a can-fly result has no list to draw', () => {
    const { doc } = makeDom();
    assert.equal(missingListEl(asDoc(doc), flyResult({ typeId: 9, ok: true, missing: [] }, { temporary: [], nameOf }), null), null);
  });
});

describe('SK-10, SK-12 and SK-8 notices', () => {
  async function withSnapshot(...skills: ReturnType<typeof skill>[]): Promise<SkillSource> {
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(...skills) } }) }));
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    return source;
  }
  test('SK-10: skills below their trained level (Alpha), warn status with the count', async () => {
    const source = await withSnapshot(skill(1, 3, 5), skill(2, 4, 5), skill(3, 2, 4), skill(4, 1, 5), skill(5, 5, 5));
    const [n] = source.notices();
    assert.deepEqual([n!.id, n!.tone, n!.role, n!.text, n!.action], ['SK-10', 'warn', 'status', '4 skills count below their trained level, as on an Alpha clone. Numbers use the active level.', null]);
  });
  test('SK-10 with one skill', async () => {
    const source = await withSnapshot(skill(1, 3, 5));
    assert.equal(source.notices()[0]!.text, '1 skill counts below its trained level, as on an Alpha clone. Numbers use the active level.');
  });
  test('SK-12: skills above their trained level (expert system), own status with the count', async () => {
    const source = await withSnapshot(skill(1, 5, 3), skill(2, 4, 2));
    const [n] = source.notices();
    assert.deepEqual([n!.id, n!.tone, n!.role, n!.text], ['SK-12', 'own', 'status', '2 skills come from an expert system and end when it expires. Numbers use them while ESI reports them.']);
  });
  test('SK-12 with one skill', async () => {
    const source = await withSnapshot(skill(1, 5, 3));
    assert.equal(source.notices()[0]!.text, '1 skill comes from an expert system and ends when it expires. Numbers use it while ESI reports it.');
  });
  test('both at once: SK-10 then SK-12; neither when active equals trained', async () => {
    const both = await withSnapshot(skill(1, 3, 5), skill(2, 5, 3));
    assert.deepEqual(both.notices().map((n) => n.id), ['SK-10', 'SK-12']);
    const plain = await withSnapshot(skill(1, 5, 5));
    assert.deepEqual(plain.notices(), []);
  });
  test('they are about a character: none for All skills V, All skills 0, or an unread character', async () => {
    const source = await withSnapshot(skill(1, 3, 5));
    source.select({ kind: 'allV' }); assert.deepEqual(source.notices(), []);
    source.select({ kind: 'allZero' }); assert.deepEqual(source.notices(), []);
  });
  test('SK-8 only from an unmodelled entry about an implant in the evaluation: own status', async () => {
    const source = await withSnapshot(skill(1, 5));
    const ev = (what: string) => ({ flags: { estimated: [], unmodelled: [{ what, affects: ['dps'] }] } }) as unknown as Evaluation;
    assert.deepEqual(source.notices(ev('Mutated module rolls')), [], 'another unmodelled entry is not SK-8');
    assert.deepEqual(source.notices(null), []);
    const [n] = source.notices(ev(implantEntry.what));
    assert.deepEqual([n!.id, n!.tone, n!.role, n!.text, n!.action], ['SK-8', 'own', 'status', "Some implants are not in the engine's data. Numbers leave them out.", null]);
    assert.deepEqual(source.notices(ev(implantEntry.what)).map((x) => x.id), ['SK-8']);
  });
  test('SK-8 stands after SK-10 and SK-12', async () => {
    const source = await withSnapshot(skill(1, 3, 5), skill(2, 5, 3));
    const ev = { flags: { estimated: [], unmodelled: [implantEntry] } } as unknown as Evaluation;
    assert.deepEqual(source.notices(ev).map((n) => n.id), ['SK-10', 'SK-12', 'SK-8']);
  });
  test('the rail draws the notices, SK-8 from the numbers on screen', async () => {
    const r = await rig(VALID(), 'ready', { unmodelled: [implantEntry] });
    const source = make(createSkillsAdapter({ esi: esiFor({ [VELA]: { skills: okSkills(skill(1, 3, 5)) } }) }));
    mount(asDoc(r.doc), asEl(r.root), r.app, { source });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.deepEqual(byClass(r.root, 'fm-msg').map((m) => [m.getAttribute('data-tone'), text(m.querySelector('p')!)]), [
      ['warn', '1 skill counts below its trained level, as on an Alpha clone. Numbers use the active level.'],
      ['own', "Some implants are not in the engine's data. Numbers leave them out."],
    ]);
  });
});
