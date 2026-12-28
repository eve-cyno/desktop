// The skills and implants scopes as OPTIONAL permissions: declined states of the picker and the rail (the declined states of board-skills).
// Skills and implants are TWO optional items the user switches separately. The host API 1.17.0 (`permissions.get`,
// `permissions.request`) comes from the host, so the adapter takes a seam: state() {skills, implants} and request(items), granted when absent.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createSkillsAdapter, type OptionalItems, type OptionalSeam } from '../src/adapters/skills.js';
import { createSkillSource, type CharacterRef } from '../src/logic/skillsource.js';
import { pickerMenu } from '../src/pages/skills-view.js';
import { mount } from '../src/pages/rail-view.js';
import { byClass, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { asDoc, asEl, rig, VALID } from './gui/railrig.js';

const VELA = 9001; const ORSA = 9002;
const CHARS: CharacterRef[] = [{ id: VELA, name: 'Vela Nyx' }, { id: ORSA, name: 'Orsa Kell' }];
beforeEach(() => resetRecord());

type Start = 'granted' | 'declined' | { skills: boolean; implants: boolean };
function seam(start: Start, answer: 'granted' | 'declined' = 'granted') {
  let st = typeof start === 'string' ? { skills: start === 'granted', implants: start === 'granted' } : { ...start };
  const subs = new Set<() => void>(); const o = { requests: 0, asked: [] as OptionalItems[] };
  const fire = (): void => subs.forEach((f) => f());
  const s: OptionalSeam = {
    state: () => ({ ...st }),
    request: async (items) => {
      o.requests++; o.asked.push({ ...items });
      if (answer === 'granted') st = { skills: st.skills || items.skills === true, implants: st.implants || items.implants === true };
      fire(); return { ...st };
    },
    onChange: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
  return {
    seam: s, o,
    set(v: 'granted' | 'declined' | { skills: boolean; implants: boolean }) { st = typeof v === 'string' ? { skills: v === 'granted', implants: v === 'granted' } : { ...v }; fire(); },
  };
}
function esi() {
  const calls: string[] = [];
  return {
    calls,
    async get(p: EsiGetParams): Promise<EsiResult> {
      calls.push(p.path);
      const body = p.path.endsWith('/skills') ? { skills: [{ skill_id: 3300, active_skill_level: 4, trained_skill_level: 4 }] } : [];
      return { status: 200, body, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
}
const make = (s?: OptionalSeam, e = esi()) => ({ e, source: createSkillSource({ adapter: createSkillsAdapter({ esi: e, ...(s ? { optional: s } : {}) }), characters: () => CHARS, formatTime: () => '14:02' }) });
const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();
const menuOf = (source: ReturnType<typeof make>['source']): FakeNode => pickerMenu(asDoc(makeDom().doc), source, { close: () => undefined }).el as unknown as FakeNode;

describe('the adapter', () => {
  test('declined: read answers declined and asks ESI nothing', async () => {
    const e = esi(); const s = seam('declined');
    const a = createSkillsAdapter({ esi: e, optional: s.seam });
    assert.deepEqual(await a.read(VELA), { kind: 'declined' });
    assert.deepEqual(e.calls, []);
    assert.equal(a.optionalState(), 'declined');
  });
  test('no seam (today): granted, reads as before', async () => {
    const a = createSkillsAdapter({ esi: esi() });
    assert.equal(a.optionalState(), 'granted');
    assert.equal((await a.read(VELA)).kind, 'ok');
  });
  test('request() goes to the seam; granted lets the next read through', async () => {
    const s = seam('declined', 'granted'); const a = createSkillsAdapter({ esi: esi(), optional: s.seam });
    assert.equal(await a.request(), 'granted'); assert.equal(s.o.requests, 1);
    assert.equal((await a.read(VELA)).kind, 'ok');
  });
  test('no esi namespace stays notAllowed (SK-6) even when the seam says declined', async () => {
    assert.deepEqual(await createSkillsAdapter({ optional: seam('declined').seam }).read(VELA), { kind: 'notAllowed' });
  });
});

const SK8_IMPLANTS = 'Reading implants is off. Numbers use no implants.';
const esiWithImplants = () => {
  const calls: string[] = [];
  return {
    calls,
    async get(p: EsiGetParams): Promise<EsiResult> {
      calls.push(p.path);
      const body = p.path.endsWith('/skills') ? { skills: [{ skill_id: 3300, active_skill_level: 4, trained_skill_level: 4 }] } : [9001, 9002];
      return { status: 200, body, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    },
  };
};

describe('two items: skills and implants are switched separately', () => {
  test('the adapter reports each state', () => {
    const a = createSkillsAdapter({ esi: esi(), optional: seam({ skills: true, implants: false }).seam });
    assert.equal(a.optionalState(), 'granted'); assert.equal(a.implantsState(), 'declined');
    const b = createSkillsAdapter({ esi: esi() });
    assert.equal(b.implantsState(), 'granted');
  });
  test('skills granted, implants declined: no /implants ESI call, the snapshot and its SkillInput have no implants', async () => {
    const e = esiWithImplants(); const a = createSkillsAdapter({ esi: e, optional: seam({ skills: true, implants: false }).seam });
    const r = await a.read(VELA);
    assert.equal(r.kind, 'ok');
    assert.deepEqual(e.calls, [`/characters/${VELA}/skills`]);
    if (r.kind !== 'ok') return;
    assert.deepEqual(r.snapshot.implants, []);
    const input = r.snapshot.input();
    assert.equal(input.kind, 'levels');
    assert.deepEqual(input.kind === 'levels' ? input.implants ?? [] : null, []);
  });
  test('both granted: both calls, implants in the input', async () => {
    const e = esiWithImplants(); const a = createSkillsAdapter({ esi: e, optional: seam('granted').seam });
    const r = await a.read(VELA);
    assert.deepEqual([...e.calls].sort(), [`/characters/${VELA}/implants`, `/characters/${VELA}/skills`]);
    assert.equal(r.kind === 'ok' && r.snapshot.implants.length, 2);
  });
  test('skills declined, implants granted: the skills rule wins (declined, no ESI call)', async () => {
    const e = esiWithImplants(); const a = createSkillsAdapter({ esi: e, optional: seam({ skills: false, implants: true }).seam });
    assert.deepEqual(await a.read(VELA), { kind: 'declined' }); assert.deepEqual(e.calls, []);
  });
  test('request(): skills only when implants are granted; skills and implants in ONE request when both are declined', async () => {
    const s1 = seam({ skills: false, implants: true }); await createSkillsAdapter({ esi: esi(), optional: s1.seam }).request();
    assert.deepEqual(s1.o.asked, [{ skills: true }]);
    const s2 = seam('declined'); await createSkillsAdapter({ esi: esi(), optional: s2.seam }).request();
    assert.equal(s2.o.requests, 1); assert.deepEqual(s2.o.asked, [{ skills: true, implants: true }]);
  });
  test('skills declined, implants granted (picker): same SK-D1, the Allow button asks for skills only', async () => {
    const s = seam({ skills: false, implants: true }); const { source, e } = make(s.seam);
    const menu = menuOf(source);
    assert.equal(byClass(menu, 'fm-menu-note')[0]!.childNodes[0]!.textContent, 'Reading skills is off for this plugin.');
    byClass(menu, 'fm-menu-note')[0]!.querySelector('button')!.click(); await source.settled();
    assert.deepEqual(s.o.asked, [{ skills: true }]); assert.deepEqual(e.calls, []);
  });
  test('both declined: the Allow button sends ONE request for both, then the chosen character is read with implants', async () => {
    const s = seam('declined', 'granted'); const e = esiWithImplants();
    const source = createSkillSource({ adapter: createSkillsAdapter({ esi: e, optional: s.seam }), characters: () => CHARS, formatTime: () => '14:02' });
    byClass(menuOf(source), 'fm-menu-note')[0]!.querySelector('button')!.click(); await source.settled();
    assert.equal(s.o.requests, 1); assert.deepEqual(s.o.asked, [{ skills: true, implants: true }]);
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    const i = source.input();
    assert.equal(i.kind === 'levels' && i.implants!.length, 2);
  });
  test('both declined, refused: SK-D3 and nothing is read', async () => {
    const s = seam('declined', 'declined'); const { source, e } = make(s.seam);
    await source.allow();
    assert.equal(source.access(), 'refused'); assert.deepEqual(e.calls, []);
  });
});

describe('SK-D4 implants off, skills allowed', () => {
  test('a chosen character: Fly as works with no implants; one SK-D4 line, no implants ESI call, SkillInput without implants', async () => {
    const e = esiWithImplants(); const s = seam({ skills: true, implants: false });
    const source = createSkillSource({ adapter: createSkillsAdapter({ esi: e, optional: s.seam }), characters: () => CHARS, formatTime: () => '14:02' });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.deepEqual(e.calls, [`/characters/${VELA}/skills`]);
    const i = source.input();
    assert.equal(i.kind, 'levels'); assert.deepEqual(i.kind === 'levels' ? i.implants ?? [] : null, []);
    const n = source.notices().filter((x) => x.id === 'SK-D4');
    assert.equal(n.length, 1);
    assert.deepEqual([n[0]!.tone, n[0]!.role, n[0]!.text, n[0]!.action], ['own', 'status', SK8_IMPLANTS, null]);
    assert.equal(source.access(), 'granted');
    assert.deepEqual(byRole(menuOf(source), 'menuitemradio').map((x) => x.getAttribute('aria-disabled')), [null, null, null, null, null]);
  });
  test('implants turned off after the read: the held implants are not used', async () => {
    const e = esiWithImplants(); const s = seam('granted');
    const source = createSkillSource({ adapter: createSkillsAdapter({ esi: e, optional: s.seam }), characters: () => CHARS, formatTime: () => '14:02' });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.equal(source.notices().some((x) => x.id === 'SK-D4'), false);
    s.set({ skills: true, implants: false });
    const i = source.input();
    assert.deepEqual(i.kind === 'levels' ? i.implants ?? [] : null, []);
    assert.equal(source.notices().filter((x) => x.id === 'SK-D4').length, 1);
  });
  test('no SK-D4 when All skills V is chosen, and none when implants are allowed', async () => {
    const off = seam({ skills: true, implants: false }); const { source } = make(off.seam);
    assert.deepEqual(source.notices(), []);
    const on = seam('granted'); const m = make(on.seam);
    m.source.select({ kind: 'character', characterId: VELA }); await m.source.settled();
    assert.deepEqual(m.source.notices(), []);
  });
  test('SK-D4 stands in the place of SK-8: after SK-10 and SK-12', async () => {
    const s = seam({ skills: true, implants: false });
    const e = { async get(p: EsiGetParams): Promise<EsiResult> {
      const body = p.path.endsWith('/skills') ? { skills: [{ skill_id: 3300, active_skill_level: 3, trained_skill_level: 4 }, { skill_id: 3301, active_skill_level: 5, trained_skill_level: 4 }] } : [];
      return { status: 200, body, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false };
    } };
    const source = createSkillSource({ adapter: createSkillsAdapter({ esi: e, optional: s.seam }), characters: () => CHARS, formatTime: () => '14:02' });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.deepEqual(source.notices().map((n) => n.id), ['SK-10', 'SK-12', 'SK-D4']);
  });
  test('the rail draws the line', async () => {
    const r = await rig(VALID());
    const s = seam({ skills: true, implants: false }); const { source } = make(s.seam);
    mount(asDoc(r.doc), asEl(r.root), r.app, { source });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.equal(byClass(r.root, 'fm-msg').some((m) => text(m.querySelector('p')!) === SK8_IMPLANTS), true);
  });
});

describe('SK-D1 the picker while reading is off', () => {
  test('All skills V, All skills 0 and What if… work; the characters are listed, disabled, with the sub line; the note and the button stand after them', () => {
    const { source } = make(seam('declined').seam);
    const menu = menuOf(source);
    const items = byRole(menu, 'menuitemradio');
    assert.deepEqual(items.map((i) => i.getAttribute('aria-disabled')), [null, null, 'true', 'true', null]);
    assert.deepEqual(byClass(menu, 'fm-mi-s').map((n) => n.textContent), ['Needs permission', 'Needs permission']);
    const note = byClass(menu, 'fm-menu-note')[0]!;
    assert.equal(note.childNodes[0]!.textContent, 'Reading skills is off for this plugin.');
    assert.equal(text(note.querySelector('button')!), 'Allow reading skills');
    assert.deepEqual(menu.childNodes.map((c) => c.tagName), ['div', 'button', 'button', 'hr', 'button', 'button', 'div', 'hr', 'button']);
  });
  test('a disabled character cannot be chosen', () => {
    const { source, e } = make(seam('declined').seam);
    const menu = menuOf(source);
    byRole(menu, 'menuitemradio')[2]!.click();
    assert.deepEqual(source.choice(), { kind: 'allV' }); assert.deepEqual(e.calls, []);
  });
  test('All skills 0 and What if… can still be chosen (What if starts from All skills V)', () => {
    const { source } = make(seam('declined').seam);
    byRole(menuOf(source), 'menuitemradio')[1]!.click();
    assert.deepEqual(source.input(), { kind: 'allZero' });
    byRole(menuOf(source), 'menuitemradio')[4]!.click();
    assert.equal(source.whatIf()!.base(), null);
  });
  test('the button asks (inside the click); granted: the note and the disabling go, the characters can be chosen', async () => {
    const s = seam('declined', 'granted'); const { source } = make(s.seam);
    const menu = menuOf(source);
    byClass(menu, 'fm-menu-note')[0]!.querySelector('button')!.click();
    await source.settled();
    assert.equal(s.o.requests, 1);
    const again = menuOf(source);
    assert.equal(byClass(again, 'fm-menu-note').length, 0);
    assert.deepEqual(byRole(again, 'menuitemradio').map((i) => i.getAttribute('aria-disabled')), [null, null, null, null, null]);
    assert.deepEqual(byClass(again, 'fm-mi-s').map((n) => n.textContent), ['Skills not read yet', 'Skills not read yet']);
  });
  test('refused (SK-D3): the note says where to allow it and has no button', async () => {
    const s = seam('declined', 'declined'); const { source } = make(s.seam);
    await source.allow();
    assert.equal(source.access(), 'refused');
    const note = byClass(menuOf(source), 'fm-menu-note')[0]!;
    assert.equal(note.childNodes[0]!.textContent, 'Reading skills stays off. Allow it in Settings > Privacy.');
    assert.equal(note.querySelector('button'), null);
  });
  test('granted (today, no seam): nothing of this appears', () => {
    const { source } = make();
    const menu = menuOf(source);
    assert.equal(byClass(menu, 'fm-menu-note').length, 0);
    assert.equal(byRole(menu, 'menuitemradio').every((i) => i.getAttribute('aria-disabled') === null), true);
  });
});

describe('SK-D2 and SK-D3 in the rail', () => {
  test('a chosen character whose skills were read, then turned off: All skills V, the held snapshot is not used, SK-D2 with the button', async () => {
    const s = seam('granted'); const { source } = make(s.seam);
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    assert.equal(source.input().kind, 'levels');
    s.set('declined');
    assert.deepEqual(source.input(), { kind: 'allV' });
    assert.deepEqual(source.label(), { text: 'All skills V', face: null });
    const [n] = source.notices();
    assert.deepEqual([n!.id, n!.tone, n!.role, n!.text, n!.action!.label, n!.action!.primary], ['SK-D2', 'warn', 'status', 'Reading skills is off. Using all skills V.', 'Allow reading skills', true]);
  });
  test('the action asks; granted reads the chosen character again and the notice goes', async () => {
    const s = seam('granted', 'granted'); const { source } = make(s.seam);
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    s.set('declined');
    source.notices()[0]!.action!.run(); await source.settled();
    assert.equal(s.o.requests, 1);
    assert.deepEqual(source.notices(), []); assert.equal(source.input().kind, 'levels');
  });
  test('refused: SK-D3, warn status, no action', async () => {
    const s = seam('granted', 'declined'); const { source } = make(s.seam);
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    s.set('declined');
    source.notices()[0]!.action!.run(); await source.settled();
    const [n] = source.notices();
    assert.deepEqual([n!.id, n!.tone, n!.text, n!.action], ['SK-D3', 'warn', 'Reading skills stays off. Allow it in Settings > Privacy.', null]);
  });
  test('no notice while All skills V, All skills 0 or What if is chosen', () => {
    const { source } = make(seam('declined').seam);
    for (const c of [{ kind: 'allV' }, { kind: 'allZero' }, { kind: 'whatIf' }] as const) { source.select(c); assert.deepEqual(source.notices(), []); }
  });
  test('the rail draws the notice with its button; the button works inside the click', async () => {
    const r = await rig(VALID());
    const s = seam('granted', 'granted'); const { source } = make(s.seam);
    mount(asDoc(r.doc), asEl(r.root), r.app, { source });
    source.select({ kind: 'character', characterId: VELA }); await source.settled();
    s.set('declined');
    const msg = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(msg.getAttribute('data-tone'), 'warn');
    assert.equal(text(msg.querySelector('p')!), 'Reading skills is off. Using all skills V.');
    msg.querySelector('button')!.click(); await source.settled();
    assert.equal(s.o.requests, 1);
  });
  test('page start drops what was refused: the ask may be made again', async () => {
    const s = seam('declined', 'declined'); const { source } = make(s.seam);
    await source.allow(); assert.equal(source.access(), 'refused');
    source.start();
    assert.equal(source.access(), 'declined');
  });
});
