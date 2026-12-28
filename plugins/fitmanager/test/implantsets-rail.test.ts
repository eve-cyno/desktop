// Implant sets: the rail's implant line and notices (board #rail) and the Skills popover line with Change… (#rail, #a11y).
// The rail is the real rail over a real editor on the fake engine (test/gui/railrig.ts); the implant choice is the real service.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from './boards.js';
import { byClass, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { createSkillsAdapter } from '../src/adapters/skills.js';
import { createFakeEngine } from '../src/engine/fake.js';
import type { FitImplantSet } from '../src/engine/types.js';
import type { ClonesAdapter, ClonesAnswer } from '../src/adapters/clones.js';
import { createImplantChoice, type ImplantChoiceService } from '../src/logic/implantchoice.js';
import { createSkillSource } from '../src/logic/skillsource.js';
import { ATTRS as RAIL_ATTRS, CLASSES as RAIL_CLASSES, mount } from '../src/pages/rail-view.js';
import { pickerMenu } from '../src/pages/skills-view.js';
import { asDoc, asEl, rig, VALID } from './gui/railrig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();
const base = createFakeEngine();
const tick = (): Promise<void> => new Promise((res) => setTimeout(res, 0));
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick(); };

/** The fake engine's sets, with one extra family that changes no shown stat and one member of Mid-grade Crystal that the engine does not model. */
async function sets(): Promise<{ list: FitImplantSet[]; unmodelledId: number }> {
  const list = structuredClone((await base.implantSets()).sets);
  const crystal = list.find((s) => s.name === 'Mid-grade Crystal')!;
  crystal.members[5]!.modelled = false;
  list.push({ id: '9001:mid', family: 'Harvest', grade: 'mid', name: 'Mid-grade Harvest', slots: [7], members: [{ typeId: 70007, name: 'Mid-grade Harvest Alpha', slot: 7, modelled: true }] });
  return { list, unmodelledId: crystal.members[5]!.typeId };
}
async function choiceOf(o: { chars?: Array<{ id: number; name: string }>; clones?: Pick<ClonesAdapter, 'get' | 'optionalState' | 'onOptionalChange'> } = {}): Promise<{ choice: ImplantChoiceService; unmodelledId: number; chars: Array<{ id: number; name: string }> }> {
  const s = await sets();
  const chars = o.chars ?? [{ id: 9001, name: 'Vela Nyx' }];
  const choice = createImplantChoice({ engine: { implantSets: async () => ({ sets: s.list }) }, characters: () => chars, ...(o.clones === undefined ? {} : { clones: o.clones }) });
  await choice.loadSets();
  return { choice, unmodelledId: s.unmodelledId, chars };
}
const lineOf = (root: FakeNode): FakeNode | undefined => byClass(root, 'fm-impline')[0];
const msgs = (root: FakeNode): string[] => byClass(root, 'fm-msg').map((m) => text(m.querySelector('p')!));

describe('the rail line (IS-1)', () => {
  test('without the choice the rail draws no implant line (old callers)', async () => {
    const r = await rig(VALID());
    mount(asDoc(r.doc), asEl(r.root), r.app, {});
    assert.equal(lineOf(r.root), undefined);
  });

  test('"Implants: {label}" stands right under the header: a p.fm-impline with one span (dir auto), no button; the five labels', async () => {
    const r = await rig(VALID());
    const { choice } = await choiceOf();
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    const rail = byClass(r.root, 'fm-rail')[0]!;
    const line = lineOf(r.root)!;
    assert.equal(line.tagName, 'p');
    assert.equal(rail.children[0]!.classNames().includes('fm-rail-h'), true);
    assert.equal(rail.children[1], line, 'directly after the header');
    assert.equal(line.children.length, 1);
    assert.equal(line.children[0]!.getAttribute('dir'), 'auto');
    assert.equal(text(line), 'Implants: Active clones');
    choice.choose({ kind: 'none' }); assert.equal(text(lineOf(r.root)!), 'Implants: none');
    assert.equal(choice.choose({ kind: 'set', setId: choice.sets()![0]!.id, setName: '' }), true);
    const name = choice.label().name!;
    assert.equal(text(lineOf(r.root)!), `Implants: ${name}`);
    choice.choose({ kind: 'custom', id: 'c1', name: 'Abyss tank', slots: { '1': 5 } }); assert.equal(text(lineOf(r.root)!), 'Implants: Abyss tank');
  });

  test('a jump clone reads "Implants: {clone} ({name})"', async () => {
    const answer = { active: { implants: [] }, jumpClones: [{ id: 111, name: 'Abyss clone', implants: [5] }] } as unknown as ClonesAnswer;
    const r = await rig(VALID());
    const { choice } = await choiceOf({ clones: { get: () => answer, optionalState: () => 'granted', onOptionalChange: () => () => undefined } });
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    assert.equal(choice.choose({ kind: 'clone', characterId: 9001, cloneId: 111, cloneName: 'Abyss clone' }), true);
    assert.equal(text(lineOf(r.root)!), 'Implants: Abyss clone (Vela Nyx)');
  });

  test('H1: the line says what the shown pilot uses: All skills V and All skills 0 have no implants unless a set is chosen; a clone applies to its owner only', async () => {
    const answer = { active: { implants: [] }, jumpClones: [{ id: 111, name: 'Abyss clone', implants: [5] }] } as unknown as ClonesAnswer;
    const r = await rig(VALID());
    const chars = [{ id: 9001, name: 'Vela Nyx' }, { id: 9002, name: 'Orsa Kell' }];
    const { choice } = await choiceOf({ chars, clones: { get: () => answer, optionalState: () => 'granted', onOptionalChange: () => () => undefined } });
    const source = createSkillSource({ adapter: createSkillsAdapter({}), characters: () => chars, formatTime: () => '14:02' });
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice, source });
    const line = (): string => text(lineOf(r.root)!);
    assert.equal(source.choice().kind, 'allV');
    assert.equal(line(), 'Implants: none', 'active clones under All skills V');
    assert.equal(choice.choose({ kind: 'clone', characterId: 9001, cloneId: 111, cloneName: 'Abyss clone' }), true);
    assert.equal(line(), 'Implants: none', 'a jump clone under All skills V');
    source.setShown({ kind: 'allZero' });
    assert.equal(line(), 'Implants: none', 'a jump clone under All skills 0');
    source.setShown({ kind: 'character', characterId: 9002 });
    assert.equal(line(), 'Implants: Active clones', 'a clone of another character: this pilot keeps its active clone');
    source.setShown({ kind: 'character', characterId: 9001 });
    assert.equal(line(), 'Implants: Abyss clone (Vela Nyx)', 'the owner row uses the clone');
    choice.choose({ kind: 'custom', id: 'c1', name: 'Abyss tank', slots: { '1': 5 } });
    source.setShown({ kind: 'allV' });
    assert.equal(line(), 'Implants: Abyss tank', 'a set replaces the implants of All skills V');
    choice.reset();
    source.setShown(null);
    assert.equal(line(), 'Implants: none');
    source.setShown({ kind: 'character', characterId: 9002 });
    assert.equal(line(), 'Implants: Active clones');
  });

  test('a name with control or bidi characters is drawn clean', async () => {
    const r = await rig(VALID());
    const { choice } = await choiceOf();
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    choice.choose({ kind: 'custom', id: 'c1', name: 'Evil‮set', slots: { '1': 5 } });
    assert.equal(text(lineOf(r.root)!), 'Implants: Evilset');
  });

  test('the engine states without a fit open draw the header only', async () => {
    const r = await rig(null, 'ready');
    const { choice } = await choiceOf();
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    assert.equal(lineOf(r.root), undefined);
  });
});

describe('the rail notices (IS-11, IS-12, IS-16)', () => {
  test('IS-11 for a named set with a member the engine does not model: warn status, counts and the set name; none when all are modelled', async () => {
    const r = await rig(VALID());
    const { choice } = await choiceOf();
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    assert.deepEqual(msgs(r.root), []);
    const crystal = choice.sets()!.find((s) => s.name === 'Mid-grade Crystal')!;
    choice.choose({ kind: 'set', setId: crystal.id, setName: '' });
    assert.deepEqual(msgs(r.root), ["5 of 6 implants of Mid-grade Crystal are in the engine's data. Numbers use those 5."]);
    const m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('data-tone'), 'warn');
    assert.equal(m.getAttribute('role'), 'status');
    choice.choose({ kind: 'none' });
    assert.deepEqual(msgs(r.root), []);
  });

  test('IS-11 for a custom set that holds an implant the engine does not model', async () => {
    const r = await rig(VALID());
    const { choice, unmodelledId } = await choiceOf();
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    choice.choose({ kind: 'custom', id: 'c1', name: 'Abyss tank', slots: { '1': 5, '6': unmodelledId } });
    assert.deepEqual(msgs(r.root), ["1 of 2 implants of Abyss tank are in the engine's data. Numbers use those 1."]);
  });

  test('IS-12 for a set whose family changes no shown stat: own status; not for a family that does', async () => {
    const r = await rig(VALID());
    const { choice } = await choiceOf();
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    choice.choose({ kind: 'set', setId: '9001:mid', setName: '' });
    assert.deepEqual(msgs(r.root), ['Mid-grade Harvest changes nothing these stats show.']);
    const m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('data-tone'), 'own');
    assert.equal(m.getAttribute('role'), 'status');
    choice.choose({ kind: 'set', setId: choice.sets()!.find((s) => s.family === 'Amulet')!.id, setName: '' });
    assert.deepEqual(msgs(r.root), []);
  });

  test('IS-16 stands in the rail, warn status, when the chosen clone is gone, and goes with the next choice', async () => {
    const answer = { active: { implants: [] }, jumpClones: [{ id: 111, name: 'Abyss clone', implants: [5] }] } as unknown as ClonesAnswer;
    const r = await rig(VALID());
    const chars = [{ id: 9001, name: 'Vela Nyx' }];
    const { choice } = await choiceOf({ chars, clones: { get: () => answer, optionalState: () => 'granted', onOptionalChange: () => () => undefined } });
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    choice.choose({ kind: 'clone', characterId: 9001, cloneId: 111, cloneName: 'Abyss clone' });
    assert.deepEqual(msgs(r.root), []);
    chars.splice(0, 1);
    choice.check();
    await settle();
    assert.deepEqual(msgs(r.root), ["The clone you chose is no longer available, so implants follow each character's active clone again."]);
    assert.equal(byClass(r.root, 'fm-msg')[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(text(lineOf(r.root)!), 'Implants: Active clones');
    choice.choose({ kind: 'none' });
    assert.deepEqual(msgs(r.root), []);
  });

  test('SK-8 draws the new text from an engine flag about an implant; it stands after the implant notices', async () => {
    const r = await rig(VALID(), 'ready', { unmodelled: [{ what: 'Implant 20121', affects: ['dps'] }] });
    const { choice } = await choiceOf();
    const source = createSkillSource({ adapter: createSkillsAdapter({}), characters: () => [], formatTime: () => '14:02' });
    mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice, source });
    choice.choose({ kind: 'set', setId: '9001:mid', setName: '' });
    assert.deepEqual(msgs(r.root), ['Mid-grade Harvest changes nothing these stats show.', "Some implants are not in the engine's data. Numbers leave them out."]);
  });

  test('destroy stops following the choice', async () => {
    const r = await rig(VALID());
    const { choice } = await choiceOf();
    const view = mount(asDoc(r.doc), asEl(r.root), r.app, { implants: choice });
    view.destroy();
    choice.choose({ kind: 'none' });
    assert.equal(byClass(r.root, 'fm-impline').length, 0);
  });
});

describe('the Skills popover line (#rail, #a11y)', () => {
  const source = () => createSkillSource({ adapter: createSkillsAdapter({}), characters: () => [], formatTime: () => '14:02' });
  const open = (o: { implants?: { line(): string; change(): void; canChange?(): boolean }; close?: (why: string) => void }) => {
    const { doc } = makeDom();
    const m = pickerMenu(asDoc(doc), source(), { close: (why) => o.close?.(why), ...(o.implants === undefined ? {} : { implants: o.implants }) });
    return { menu: m.el as unknown as FakeNode, m, doc };
  };

  test('without the hook the popover is as before', () => {
    const { menu } = open({});
    assert.equal(byClass(menu, 'fm-impline').length, 0);
  });

  test('"Implants: {label}" and a ghost Change… button stand before the radios; the line is plain text', () => {
    const { menu } = open({ implants: { line: () => 'Implants: Mid-grade Crystal', change: () => undefined } });
    const line = byClass(menu, 'fm-impline')[0]!;
    assert.equal(line.tagName, 'p');
    assert.equal(line.parentNode, menu);
    assert.equal(line.getAttribute('role'), null);
    assert.equal(text(line.children[0]!), 'Implants: Mid-grade Crystal');
    assert.equal(line.children[0]!.getAttribute('dir'), 'auto');
    const change = line.querySelector('button')!;
    assert.equal(text(change), 'Change…');
    assert.ok(['fm-btn', 'is-ghost', 'is-sm'].every((c) => change.classNames().includes(c)));
    const kids = menu.children;
    assert.ok(kids.indexOf(line) < kids.indexOf(byRole(menu, 'menuitemradio')[0]!), 'before the first radio');
  });

  test('no Implants control on the page (canChange false): the line stays, Change… is not drawn', () => {
    const { menu } = open({ implants: { line: () => 'Implants: none', change: () => undefined, canChange: () => false } });
    assert.equal(text(byClass(menu, 'fm-impline')[0]!.children[0]!), 'Implants: none');
    assert.equal(byClass(menu, 'fm-impline')[0]!.querySelectorAll('button').length, 0);
    const { menu: on } = open({ implants: { line: () => 'Implants: none', change: () => undefined, canChange: () => true } });
    assert.equal(byClass(on, 'fm-impline')[0]!.querySelectorAll('button').length, 1);
  });

  test('Change… closes the popover (a pick) and then asks for the Implants menu; the keyboard reaches it first', () => {
    const calls: string[] = [];
    const { menu, m, doc } = open({ implants: { line: () => 'Implants: none', change: () => { calls.push('change'); } }, close: (why) => { calls.push(`close ${why}`); } });
    m.focusFirst();
    const first = doc.activeElement as unknown as FakeNode;
    assert.notEqual(text(first), 'Change…', 'the checked radio takes the first focus');
    menu.key('Home');
    assert.equal(text(doc.activeElement as unknown as FakeNode), 'Change…');
    menu.key('Enter');
    assert.deepEqual(calls, ['close pick', 'change']);
  });
});

// ---- the Details popover of the implant line (board #rail) -------------------------------------------------------------------------------
import type { Evaluation, ImplantBonusesResult } from '../src/engine/types.js';
import type { ImplantBonuses, ImplantDetails } from '../src/logic/implantbonus.js';
import { typeByName } from '../src/engine/faketypes.js';
import { bonusRig, CRYSTAL3, crystal } from './implantrig.js';

describe('the Details popover (IS-1: board #rail)', () => {
  const key = (n: FakeNode, k: string): void => { n.key(k); };
  interface Pop {
    r: Awaited<ReturnType<typeof rig>>; choice: ImplantChoiceService; shell: FakeNode; ids: { v: number[] }; br: ReturnType<typeof bonusRig>; hooks: Parameters<typeof mount>[3]; view: ReturnType<typeof mount>;
    /** What the evaluation without implants differs by: Max velocity and EHP (the popover's "With this fit"). */
    delta: { speed: number; ehp: number; fail: boolean; gate: Promise<void> | null; holds: Array<Promise<void> | null>; speeds: number[]; failAt: Set<number> };
  }
  async function setup(o: { fit?: boolean; ids?: number[]; width?: number; bonuses?: Pick<ImplantBonuses, 'get'> } = {}): Promise<Pop> {
    const r = await rig(o.fit === false ? null : VALID());
    const shell = r.doc.createElement('div'); shell.setAttribute('class', 'fm'); shell.clientWidth = o.width ?? 900;
    shell.appendChild(r.root);
    const { choice } = await choiceOf();
    const ids = { v: o.ids ?? CRYSTAL3() };
    const br = bonusRig();
    const delta: Pop['delta'] = { speed: 12.5, ehp: 1240, fail: false, gate: null, holds: [], speeds: [], failAt: new Set() };
    let nth = 0;
    const details: ImplantDetails = {
      ids: () => ids.v, bonuses: o.bonuses ?? br.bonuses,
      evaluateWithout: async (fit) => {
        const n = nth++; const hold = delta.holds[n] ?? null; const speed = delta.speeds[n] ?? delta.speed;       // chosen when the call is made: a race test releases the answers in its own order
        const ev: Evaluation = await r.engine.evaluate(fit, { kind: 'allV' }, undefined, 'idle');
        if (delta.gate !== null) await delta.gate;
        if (hold !== null) await hold;
        if (delta.fail || delta.failAt.has(n)) throw new Error('engine down');
        const tank = ev.stats.tank as unknown as { ehp: number }; tank.ehp -= delta.ehp;
        const nav = ev.stats.navigation as unknown as { speed: number }; nav.speed -= speed;
        return ev;
      },
    };
    const hooks = { implants: choice, implantDetails: details };
    const view = mount(asDoc(r.doc), asEl(r.root), r.app, hooks);
    return { r, choice, shell, ids, br, hooks, view, delta };
  }
  const details = (p: Pop): FakeNode => lineOf(p.r.root)!.querySelector('button')!;
  const floatOf = (p: Pop): FakeNode | undefined => byClass(p.shell, 'fm-float')[0];
  const dialogOf = (p: Pop): FakeNode | undefined => byRole(p.shell, 'dialog')[0];
  const idle = (p: Pop): number => p.r.evaluated.filter((e) => e.priority === 'idle').length;
  /** An edit of the open fit: the editor evaluates again and the rail draws the new numbers. */
  let edits = 0;
  const edit = async (p: Pop): Promise<void> => { await p.r.editor.addModule(typeByName('Gyrostabilizer II')!.typeId, { group: 'low', index: edits++ % 3 }); p.view.refresh(); await p.r.settle(); };
  const open = async (p: Pop): Promise<FakeNode> => { details(p).click(); await p.r.clock.flush(); return dialogOf(p)!; };

  test('the button: "Details" with aria-haspopup="dialog", aria-expanded, a name that starts with its visible text; none without the hook or without the choice', async () => {
    const p = await setup();
    const b = details(p);
    assert.equal(b.tagName, 'button');
    assert.equal(text(b), 'Details');
    assert.equal(b.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(b.getAttribute('aria-expanded'), 'false');
    assert.equal(b.getAttribute('aria-label'), 'Details: implants and bonuses');
    assert.ok(b.getAttribute('aria-label')!.startsWith(text(b)), 'WCAG 2.5.3: the name starts with the visible text');
    assert.deepEqual(b.classNames(), ['fm-btn', 'is-ghost', 'is-sm']);
    assert.equal(lineOf(p.r.root)!.children[1], b, 'at the end of the line');
    const q = await rig(VALID());
    const { choice } = await choiceOf();
    mount(asDoc(q.doc), asEl(q.root), q.app, { implants: choice });
    assert.equal(lineOf(q.root)!.querySelectorAll('button').length, 0);
    const none = await rig(VALID());
    mount(asDoc(none.doc), asEl(none.root), none.app, { implantDetails: p.hooks!.implantDetails! });
    assert.equal(lineOf(none.root), undefined);
  });

  test('opening: a float in the window root with role="dialog" and a label, tabindex -1, the focus moves in; aria-expanded true; no aria-controls or id anywhere', async () => {
    const p = await setup();
    const d = await open(p);
    assert.equal(d.getAttribute('role'), 'dialog');
    assert.equal(d.getAttribute('aria-label'), 'Details: implants and bonuses');
    assert.equal(d.getAttribute('tabindex'), '-1');
    assert.deepEqual(d.classNames(), ['fm-pop', 'fm-impop']);
    assert.ok(d.parentNode!.classNames().includes('fm-float'));
    assert.equal(d.parentNode!.parentNode, p.shell, 'in the window root, outside the rail host');
    assert.equal(p.r.doc.activeElement, d);
    assert.equal(details(p).getAttribute('aria-expanded'), 'true');
    for (const n of p.shell.descendants()) for (const a of ['id', 'aria-controls', 'aria-describedby', 'aria-labelledby']) assert.equal(n.hasAttribute(a), false, `${n.tagName} ${a}`);
  });

  test('Escape closes and returns the focus to the button; clicking the button again closes too; a click away closes without taking the focus', async () => {
    const p = await setup();
    const d = await open(p);
    key(d, 'Escape');
    assert.equal(dialogOf(p), undefined);
    assert.equal(p.r.doc.activeElement, details(p));
    assert.equal(details(p).getAttribute('aria-expanded'), 'false');
    await open(p);
    details(p).click();
    assert.equal(dialogOf(p), undefined);
    await open(p);
    p.r.root.dispatch('mousedown');
    assert.equal(dialogOf(p), undefined);
    const e = await open(p);
    key(e, 'Tab');
    assert.equal(dialogOf(p), undefined, 'Tab leaves the popover: back to the button');
    assert.equal(p.r.doc.activeElement, details(p));
  });

  test('order: Whole set, then "With this fit" (a status region), then the slot list with the bonus lines', async () => {
    const p = await setup();
    const d = await open(p);
    await p.r.settle();
    assert.deepEqual(d.children.map((c) => c.classNames()[0]), ['fm-impsum', 'fm-impsum', 'fm-implist']);
    assert.equal(textOf0(d.children[0]!.children[0]!), 'Whole set');
    const fit = d.children[1]!;
    assert.equal(fit.getAttribute('role'), 'status');
    assert.equal(textOf0(fit.children[0]!), 'With this fit' + 'Estimated');
    assert.equal(fit.children[0]!.children[0]!.getAttribute('data-flag'), 'est');
    assert.equal(textOf0(fit.children[1]!), 'Compared with no implants.');
    assert.deepEqual(d.children[2]!.children.map((li) => textOf0(li.children[0]!)), ['Slot 1', 'Slot 2', 'Slot 6']);
    assert.match(textOf0(d.children[2]!.children[0]!.children[2]!), /Ship Velocity Bonus \+/);
  });
  const textOf0 = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();

  test('"With this fit": one evaluation without implants at the idle priority, only while the popover is open; the rows are the rail stats', async () => {
    const p = await setup();
    await p.r.settle();
    assert.equal(idle(p), 0, 'nothing before the popover opens');
    const d = await open(p);
    await p.r.settle();
    assert.equal(idle(p), 1);
    const fit = d.children[1]!;
    assert.deepEqual(fit.children.slice(2).map(textOf0), ['EHP +1,240', 'Max velocity +12.5 m/s']);
    p.r.emit(); await p.r.settle();
    assert.equal(idle(p), 1, 'a rendering of the rail with the same evaluation asks nothing');
    key(dialogOf(p)!, 'Escape');
    await p.r.settle();
    assert.equal(idle(p), 1, 'nothing while it is closed');
    await edit(p);
    assert.equal(idle(p), 1);
    await open(p); await p.r.settle();
    assert.equal(idle(p), 2, 'one more for the next open');
  });

  test('a new rail evaluation while the popover is open reads again (one per evaluation)', async () => {
    const p = await setup();
    await open(p); await p.r.settle();
    assert.equal(idle(p), 1);
    await edit(p);
    assert.equal(idle(p), 2);
    assert.ok(dialogOf(p), 'the popover stayed open through the new rendering');
  });

  test('the status region keeps its node across states: computing, then the rows; "No stat the rail shows changes." and a failure', async () => {
    const p = await setup();
    let go!: () => void; p.delta.gate = new Promise<void>((res) => { go = res; });
    const d = await open(p);
    const region = d.children[1]!;
    const wait = byClass(region, 'fm-impwait')[0]!;
    assert.equal(textOf0(wait), 'Computing…');
    assert.equal(wait.getAttribute('aria-hidden'), null, 'in a status region the text is announced');
    go(); p.delta.gate = null; await p.r.settle();
    assert.equal(dialogOf(p)!.children[1], region, 'the same node');
    assert.equal(byClass(region, 'fm-impwait').length, 0);
    assert.equal(region.querySelectorAll('p').length, 4);
    key(dialogOf(p)!, 'Escape');
    p.delta.speed = 0; p.delta.ehp = 0;
    const d2 = await open(p); await p.r.settle();
    assert.equal(textOf0(d2.children[1]!.children[2]!), 'No stat the rail shows changes.');
    key(dialogOf(p)!, 'Escape');
    p.delta.fail = true;
    const d3 = await open(p); await p.r.settle();
    assert.equal(textOf0(byClass(d3.children[1]!, 'fm-err')[0]!), 'Could not compute the change.');
    assert.equal(d3.querySelectorAll('button').length, 0);
  });

  test('no implants for this pilot (none, All skills V or 0): "No implants apply." and no evaluation', async () => {
    const p = await setup({ ids: [] });
    const d = await open(p); await p.r.settle();
    assert.deepEqual(d.children.map(textOf0), ['No implants apply.']);
    assert.equal(idle(p), 0);
    assert.equal(p.br.calls.length, 0);
  });

  test('implant states: unknown id "Implant {id}", an implant the engine does not model (real name), one with no listed bonus', async () => {
    const alpha = typeByName('Mid-grade Amulet Alpha')!;
    const p = await setup({ ids: [crystal('Alpha'), 99999, alpha.typeId] });
    const d = await open(p); await p.r.settle();
    const lis = d.querySelector('.fm-implist')!.children.map((li) => li.children.map(textOf0));
    assert.deepEqual(lis.map((l) => l[1]), ['Mid-grade Crystal Alpha', alpha.name, 'Implant 99999']);
    assert.deepEqual(lis.slice(1).map((l) => l[2]), ["Not in the engine's data.", "Not in the engine's data."]);
    const stub: Pick<ImplantBonuses, 'get'> = { get: async (): Promise<ImplantBonusesResult> => ({ items: [{ typeId: 5, name: 'Test implant', slot: 7, modelled: true, bonuses: [] }], totals: [], sets: [], unknown: [], ignored: [] }) };
    const q = await setup({ ids: [5], bonuses: stub });
    const e = await open(q); await q.r.settle();
    assert.equal(textOf0(e.children[0]!.children[1]!), 'These implants list no bonus.');
    assert.deepEqual(e.querySelector('.fm-implist')!.children[0]!.children.map(textOf0), ['Slot 7', 'Test implant', 'No bonus listed.']);
  });

  test('its own bonus list: loading is a spinner and hidden text; a failure is one text, and closing and opening again reads again', async () => {
    const p = await setup();
    p.br.ctl.fail = true;
    let go!: () => void; p.br.ctl.gate = new Promise<void>((res) => { go = res; });
    const d = await open(p);
    assert.equal(byClass(d, 'fm-impwait')[0]!.getAttribute('aria-hidden'), 'true');
    go(); p.br.ctl.gate = null; await p.r.settle();
    assert.equal(textOf0(byClass(dialogOf(p)!, 'fm-err')[0]!), 'Implant bonuses could not be loaded.');
    assert.equal(idle(p), 0, 'L5: "With this fit" sits under the bonuses, so no second evaluation is asked for while they load or when they failed');
    key(dialogOf(p)!, 'Escape');
    p.br.ctl.fail = false;
    const d2 = await open(p); await p.r.settle();
    assert.equal(byClass(d2, 'fm-err').length, 0);
    assert.equal(byClass(d2, 'fm-implist').length, 1);
  });

  test('the choice changing while it is open draws it again: the new implants, a new read', async () => {
    const p = await setup();
    await open(p); await p.r.settle();
    p.ids.v = [crystal('Gamma')];
    p.choice.choose({ kind: 'none' });
    await p.r.settle();
    const d = dialogOf(p)!;
    assert.deepEqual(d.querySelector('.fm-implist')!.children.map((li) => textOf0(li.children[1]!)), ['Mid-grade Crystal Gamma']);
  });

  test('no fit open: the rail shows no implant line, so no popover; the popover of a fit that closes goes with the line', async () => {
    const p = await setup({ fit: false });
    assert.equal(lineOf(p.r.root), undefined);
    assert.equal(dialogOf(p), undefined);
  });

  test('a bottom sheet below 560 px: scrim.is-sheet > the dialog, a header with the name and a Close button; Close returns the focus to the button', async () => {
    const p = await setup({ width: 400 });
    const d = await open(p);
    assert.ok(d.parentNode!.classNames().includes('fm-scrim') && d.parentNode!.classNames().includes('is-sheet'));
    assert.equal(byClass(p.shell, 'fm-float').length, 0);
    const head = d.children[0]!;
    assert.ok(head.classNames().includes('fm-also-h'));
    const close = head.querySelector('button')!;
    assert.equal(close.getAttribute('aria-label'), 'Close');
    close.click();
    assert.equal(dialogOf(p), undefined);
    assert.equal(p.r.doc.activeElement, details(p));
    await open(p);
    byClass(p.shell, 'is-sheet')[0]!.dispatch('mousedown');
    assert.equal(dialogOf(p), undefined, 'a click on the scrim closes the sheet');
  });

  test('destroying the rail closes the popover and stops the evaluation', async () => {
    const p = await setup();
    await open(p); await p.r.settle();
    p.view.destroy();
    assert.equal(dialogOf(p), undefined);
    await edit(p);
    assert.equal(idle(p), 1);
  });

  test('the answers of the popover never reach storage: the service keeps them in page memory only', async () => {
    const p = await setup();
    const g = globalThis as unknown as { localStorage?: unknown; sessionStorage?: unknown };
    assert.equal(g.localStorage, undefined);
    assert.equal(g.sessionStorage, undefined);
    await open(p); await p.r.settle();
    const n = p.br.calls.length;
    key(dialogOf(p)!, 'Escape'); await open(p); await p.r.settle();
    assert.equal(p.br.calls.length, n, 'the second open is the cache\'s');
    p.br.bonuses.stop();
    key(dialogOf(p)!, 'Escape'); await open(p); await p.r.settle();
    assert.equal(p.br.calls.length, n + 1, 'stop() cleared the cache');
  });

  // ---- edge cases of the port ----
  const defer = (): { p: Promise<void>; go: () => void } => { let go!: () => void; const p = new Promise<void>((res) => { go = res; }); return { p, go }; };

  test('M2: a rendering of the rail that changes nothing leaves the nodes of the popover alone (a screen reader says nothing again)', async () => {
    const p = await setup();
    const d = await open(p); await p.r.settle();
    const kids = [...d.children]; const region = d.children[1]!; const inRegion = [...region.children];
    assert.equal(inRegion.length, 4);
    p.r.emit(); await p.r.settle();
    p.r.emit(); await p.r.settle();
    assert.equal(dialogOf(p), d);
    assert.deepEqual(d.children.map((c) => kids.indexOf(c)), [0, 1, 2], 'the same three children');
    assert.deepEqual(region.children.map((c) => inRegion.indexOf(c)), [0, 1, 2, 3], 'the same four lines in the status region');
  });
  test('M2: the region is built again when what it says changes (another evaluation)', async () => {
    const p = await setup();
    const d = await open(p); await p.r.settle();
    const inRegion = [...d.children[1]!.children];
    p.delta.speeds[1] = 3;                                                                 // the next read says 3, not 12.5
    await edit(p);
    assert.match(textOf0(dialogOf(p)!.children[1]!), /Max velocity \+3 m\/s/);
    assert.equal(dialogOf(p)!.children[1]!.children.some((c) => inRegion.includes(c)), false);
  });

  test('L2 rail bonuses: the answer for the implants left behind never replaces the answer for the current ones (success and failure)', async () => {
    for (const fail of [false, true]) {
      const asked: Array<{ ids: number[]; ok: (r: ImplantBonusesResult) => void; no: (e: Error) => void }> = [];
      const stub: Pick<ImplantBonuses, 'get'> = { get: (ids) => new Promise<ImplantBonusesResult>((ok, no) => { asked.push({ ids: [...ids], ok, no }); }) };
      const p = await setup({ bonuses: stub });
      await open(p);
      p.ids.v = [crystal('Gamma')];
      p.choice.choose({ kind: 'none' });
      await p.r.settle();
      assert.equal(asked.length, 2);
      asked[1]!.ok(await p.br.bonuses.get([crystal('Gamma')])); await p.r.settle();
      const shown = (): string[] => dialogOf(p)!.querySelector('.fm-implist')!.children.map((li) => textOf0(li.children[1]!));
      assert.deepEqual(shown(), ['Mid-grade Crystal Gamma']);
      if (fail) asked[0]!.no(new Error('engine down')); else asked[0]!.ok(await p.br.bonuses.get(CRYSTAL3()));
      await p.r.settle();
      assert.deepEqual(shown(), ['Mid-grade Crystal Gamma'], `fail=${fail}`);
      assert.equal(byClass(dialogOf(p)!, 'fm-err').length, 0, `fail=${fail}`);
    }
  });
  test('L2 rail With this fit: the answer for an evaluation left behind never replaces the rows of the current one (success and failure)', async () => {
    for (const fail of [false, true]) {
      const p = await setup();
      const h0 = defer(); const h1 = defer();
      p.delta.holds = [h0.p, h1.p]; p.delta.speeds = [7, 12.5];
      if (fail) p.delta.failAt.add(0);
      await open(p); await p.r.settle();
      await edit(p);                                                                       // a new evaluation: the second read
      h1.go(); await p.r.settle();
      const shown = textOf0(dialogOf(p)!.children[1]!);
      assert.match(shown, /Max velocity \+12\.5 m\/s/, `fail=${fail}`);
      h0.go(); await p.r.settle();
      assert.equal(textOf0(dialogOf(p)!.children[1]!), shown, `fail=${fail}`);
    }
  });
  test('L2 rail With this fit: the answer of a popover that was closed and opened again never lands in the new one (same evaluation, other open)', async () => {
    for (const fail of [false, true]) {
      const p = await setup();
      const h0 = defer(); const h1 = defer();
      p.delta.holds = [h0.p, h1.p]; p.delta.speeds = [7, 12.5];
      if (fail) p.delta.failAt.add(0);
      await open(p); await p.r.settle();
      key(dialogOf(p)!, 'Escape');
      await open(p); await p.r.settle();
      h1.go(); await p.r.settle();
      const shown = textOf0(dialogOf(p)!.children[1]!);
      assert.match(shown, /Max velocity \+12\.5 m\/s/, `fail=${fail}`);
      h0.go(); await p.r.settle();
      assert.equal(textOf0(dialogOf(p)!.children[1]!), shown, `fail=${fail}`);
    }
  });

  test('L5: when the bonuses failed no second evaluation is made, and no "With this fit" is drawn', async () => {
    const p = await setup();
    p.br.ctl.fail = true;
    const d = await open(p); await p.r.settle();
    assert.equal(byClass(d, 'fm-err').length, 1);
    assert.equal(byClass(d, 'fm-impsum').length, 0);
    assert.equal(idle(p), 0);
    p.r.emit(); await p.r.settle();
    assert.equal(idle(p), 0);
  });

  test('L6: when the Details button goes away while the focus is inside the popover, the popover closes and the focus moves to the rail', async () => {
    const p = await setup();
    const d = await open(p);
    assert.equal(p.r.doc.activeElement, d);
    p.r.setState('stopped');                                                               // the rail shows the engine state, with no implant line
    await p.r.settle();
    assert.equal(dialogOf(p), undefined);
    assert.equal(p.r.doc.activeElement, p.r.root, 'the rail host keeps the focus (it is not lost to the page)');
  });
});

describe('the declarations of the rail view', () => {
  test('ATTRS: role dialog and aria-haspopup dialog (the Details popover); CLASSES: the popover and its sheet', () => {
    assert.ok(RAIL_ATTRS['role']!.includes('dialog') && RAIL_ATTRS['role']!.includes('status'));
    assert.ok(RAIL_ATTRS['aria-haspopup']!.includes('dialog') && RAIL_ATTRS['aria-haspopup']!.includes('menu'));
    assert.ok('aria-expanded' in RAIL_ATTRS && 'tabindex' in RAIL_ATTRS);
    for (const c of ['fm-impop', 'fm-pop', 'is-ghost', 'is-up', 'is-sheet', 'fm-also-h']) assert.ok(RAIL_CLASSES.includes(c), c);
  });
});
