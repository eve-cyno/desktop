// The Implants control (board-implant-sets-2026-11-10: #strip, #menu, #sets, #clones, #consent, #a11y, the sheet of #narrow). Characters, clones and ids are
// invented test data. The engine is the fake engine, the clones adapter is the real one over a fake esi.get.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EsiGetParams, EsiResult } from '@eve-cyno/plugin-api';
import { createClonesAdapter, type ClonesAdapter } from '../src/adapters/clones.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { createFlyAs, type FlyAs } from '../src/logic/flyas.js';
import { createImplantChoice, type ImplantChoiceService } from '../src/logic/implantchoice.js';
import { createSkillSource, type CharacterRef } from '../src/logic/skillsource.js';
import { createSkillsAdapter } from '../src/adapters/skills.js';
import { t } from '../src/logic/strings.js';
import { buildStrip } from '../src/pages/flyas-view.js';
import { ATTRS as IMPLANTS_ATTRS, CLASSES as IMPLANTS_CLASSES, effectivePilot, implantLabelText, mountImplants, sortSets, type ImplantsControl, type ImplantsDeps } from '../src/pages/implants-view.js';
import { boardFacts, drawnOffBoards } from './boards.js';
import { FakeNode as FakeNodeClass, byClass, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { asDoc } from './gui/railrig.js';
import { manualClock, type ManualClock } from './clock.js';
import { bonusRig, CRYSTAL3, crystal, holdBy, type BonusRig } from './implantrig.js';

const VELA = 9001; const ORSA = 9002; const TAMSIN = 9003;
const ALL: CharacterRef[] = [{ id: VELA, name: 'Vela Nyx' }, { id: ORSA, name: 'Orsa Kell' }, { id: TAMSIN, name: 'Tamsin Rho' }];
const facts = boardFacts();
beforeEach(() => resetRecord());
afterEach(() => { assert.deepEqual(drawnOffBoards(facts), []); });

type Reply = { status: number; body: unknown } | { reject: string };
interface Rig {
  doc: ReturnType<typeof makeDom>['doc']; root: FakeNode; choice: ImplantChoiceService; clones: ClonesAdapter; ctl: ImplantsControl; fly: FlyAs;
  chars: CharacterRef[]; calls: string[]; reauth: number[]; asks: number; hooks: string[]; replies: Record<number, Reply>;
  allow: { state: boolean; answer: boolean; asked: number }; source: ReturnType<typeof createSkillSource>;
  /** The bonus service, its call log and the injected clock (only with `bonus`). */
  bonus: BonusRig; clock: ManualClock;
}

async function rig(o: { width?: number; withClones?: boolean; hooks?: boolean; allowed?: boolean; sets?: boolean; pilot?: boolean; bonus?: boolean; jump?: unknown[]; active?: number[]; implantsOff?: boolean } = {}): Promise<Rig> {
  const { doc, root } = makeDom();
  root.setAttribute('class', 'fm');
  root.clientWidth = o.width ?? 900;
  const engine = createFakeEngine();
  const chars = [...ALL];
  const calls: string[] = [];
  const replies: Record<number, Reply> = {
    [VELA]: { status: 200, body: { jump_clones: o.jump ?? [{ jump_clone_id: 111, name: 'Abyss clone', implants: [30001, 30002, 30003, 30004], location_id: 60003760 }, { jump_clone_id: 222, implants: [] }, { jump_clone_id: 333, implants: [30005] }] } },
    [ORSA]: { status: 200, body: { jump_clones: [] } },
  };
  const allow = { state: o.allowed ?? true, answer: true, asked: 0 };
  const esi = {
    async get(p: EsiGetParams): Promise<EsiResult> {
      calls.push(`${p.characterId}${p.path.replace(`/characters/${p.characterId}`, '')}`);
      const ok = (body: unknown): EsiResult => ({ status: 200, body: structuredClone(body), pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false });
      if (p.path.endsWith('/skills')) return ok({ skills: [], total_sp: 1, unallocated_sp: 0 });
      if (p.path.endsWith('/implants')) return ok(p.characterId === VELA ? o.active ?? [20121, 20122, 20123, 20124, 20125, 20126] : []);
      const r = replies[p.characterId] ?? { reject: 'not_found' };
      if ('reject' in r) { const e = new Error(r.reject) as Error & { code: string }; e.code = r.reject; throw e; }
      return { ...ok(r.body), status: r.status };
    },
  };
  const optional = {
    state: () => ({ skills: true, implants: !o.implantsOff, clones: allow.state }),
    request: async () => { allow.asked++; return { skills: true, implants: true, clones: allow.answer }; },
  };
  const clones = createClonesAdapter({ esi, optional });
  const choice = createImplantChoice({ engine, clones, characters: () => chars });
  const source = createSkillSource({ adapter: createSkillsAdapter({ esi, engine, optional }), characters: () => chars, formatTime: () => '14:02', engine, implants: choice });
  const fly = createFlyAs({ engine, source, characters: () => chars, formatTime: () => '14:02' });
  if (o.sets !== false) await choice.loadSets();
  const reauth: number[] = []; const hooks: string[] = [];
  const bonus = bonusRig(); const clock = manualClock();
  const deps: ImplantsDeps = {
    ...(o.bonus === true ? { bonuses: bonus.bonuses, clock } : {}), choice, ...(o.pilot === true ? { pilot: () => effectivePilot(source), onPilotChange: (fn: () => void) => source.onChange(fn) } : {}), ...(o.withClones === false ? {} : { clones }), characters: () => chars, reauthorise: (id) => { reauth.push(id); },
    ...(o.hooks === true ? { onMySets: () => { hooks.push('mine'); }, onNewSet: () => { hooks.push('new'); } } : {}),
  };
  const ctl = mountImplants(asDoc(doc), deps);
  el(root, ctl);
  return { doc, root, choice, clones, ctl, fly, chars, calls, reauth, get asks() { return allow.asked; }, hooks, replies, allow, source, bonus, clock };
}
/** The control's button stands in a window root (class fm), like the strip's header does. */
function el(root: FakeNode, ctl: ImplantsControl): FakeNode { const b = ctl.button as unknown as FakeNode; root.appendChild(b); return b; }
const btn = (r: Rig): FakeNode => r.ctl.button as unknown as FakeNode;
const menus = (r: Rig): FakeNode[] => byRole(r.root, 'menu');
const menu = (r: Rig): FakeNode => { const m = menus(r); assert.equal(m.length, 1, 'one open menu'); return m[0]!; };
const itemsOf = (m: FakeNode): FakeNode[] => m.descendants().filter((n) => (n.getAttribute('role') ?? '').startsWith('menuitem'));
const textOf = (n: FakeNode): string => n.textContent.trim();
const itemText = (m: FakeNode): string[] => itemsOf(m).map(textOf);
const dialog = (r: Rig): FakeNode | undefined => byRole(r.root, 'dialog')[0];
const tick = (): Promise<void> => new Promise((res) => setTimeout(res, 0));
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick(); };

describe('the control (strip, IS-1, a11y)', () => {
  test('a small button with the IS-1 label, aria-haspopup="menu", aria-expanded, the arrow hidden from readers', async () => {
    const r = await rig();
    const b = btn(r);
    assert.equal(b.tagName, 'button');
    assert.ok(b.classNames().includes('fm-btn') && b.classNames().includes('is-sm'));
    assert.equal(b.getAttribute('aria-haspopup'), 'menu');
    assert.equal(b.getAttribute('aria-expanded'), 'false');
    assert.equal(textOf(b), 'Implants: Active clones ▾');
    const arrow = b.descendants().find((n) => n.getAttribute('aria-hidden') === 'true');
    assert.equal(arrow?.textContent, ' ▾');
    b.click();
    assert.equal(b.getAttribute('aria-expanded'), 'true');
  });

  test('the strip puts the control in the header right of the toggle, and its IS-16 notice under the messages', async () => {
    const r = await rig();
    const node = buildStrip(asDoc(r.doc), r.fly.strip(), { implants: r.ctl }) as unknown as FakeNode;
    const head = byClass(node, 'fm-fly-h')[0]!;
    const kids = head.childNodes;
    assert.ok(kids[0]!.classNames().includes('fm-fly-t'));
    assert.equal(kids[1], btn(r));
    assert.equal(byClass(node, 'fm-msg').length, 0);
  });

  test('the strip without the control draws no button (unchanged strips)', async () => {
    const r = await rig();
    const node = buildStrip(asDoc(r.doc), r.fly.strip(), {}) as unknown as FakeNode;
    assert.equal(node.descendants().filter((n) => n.getAttribute('aria-haspopup') === 'menu').length, 0);
  });
});

describe('the menu (IS-2)', () => {
  test('rows, roles and names as the board: two radios, the jump clone entries, Implant sets…; no My sets or New set without the part 2 hooks', async () => {
    const r = await rig();
    btn(r).click();
    const m = menu(r);
    assert.equal(m.getAttribute('aria-label'), 'Implants');
    assert.deepEqual(itemText(m), ["Each character's active clone", 'No implants', 'Jump clone of Vela Nyx…', 'Jump clone of Orsa Kell…', 'Jump clone of Tamsin Rho…', 'Implant sets…']);
    const roles = itemsOf(m).map((n) => n.getAttribute('role'));
    assert.deepEqual(roles, ['menuitemradio', 'menuitemradio', 'menuitem', 'menuitem', 'menuitem', 'menuitem']);
    assert.deepEqual(itemsOf(m).slice(0, 2).map((n) => n.getAttribute('aria-checked')), ['true', 'false']);
    const pop = itemsOf(m).slice(2).map((n) => [n.getAttribute('aria-haspopup'), n.getAttribute('aria-expanded')]);
    assert.deepEqual(pop, [['menu', 'false'], ['menu', 'false'], ['menu', 'false'], ['dialog', 'false']]);
    assert.equal(m.parentNode!.classNames().includes('fm-float'), true);
  });

  test('part 2 hooks: My sets and New set… are drawn when the hooks are given and call them', async () => {
    const r = await rig({ hooks: true });
    btn(r).click();
    assert.deepEqual(itemText(menu(r)).slice(-2), ['My sets', 'New set…']);
    itemsOf(menu(r)).find((n) => textOf(n) === 'My sets')!.click();
    assert.equal(menus(r).length, 0);
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'New set…')!.click();
    assert.deepEqual(r.hooks, ['mine', 'new']);
  });

  test('no clones adapter: no jump clone entries', async () => {
    const r = await rig({ withClones: false });
    btn(r).click();
    assert.deepEqual(itemText(menu(r)), ["Each character's active clone", 'No implants', 'Implant sets…']);
  });

  test('Escape in the menu closes it and the focus returns to the button', async () => {
    const r = await rig();
    btn(r).click();
    assert.ok(menu(r).contains(r.doc.activeElement));
    r.doc.activeElement!.key('Escape');
    assert.equal(menus(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
    assert.equal(btn(r).getAttribute('aria-expanded'), 'false');
  });

  test('Escape with the focus on the button (opened by the mouse) closes it too', async () => {
    const r = await rig();
    btn(r).click();
    btn(r).focus();
    btn(r).key('Escape');
    assert.equal(menus(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
  });

  test('a click outside closes the menu; a click inside does not; Tab closes without taking the focus', async () => {
    const r = await rig();
    btn(r).click();
    menu(r).dispatch('mousedown');
    assert.equal(menus(r).length, 1);
    const outside = r.root.appendChild(r.doc.createElement('div'));
    outside.dispatch('mousedown');
    assert.equal(menus(r).length, 0);
    btn(r).click();
    r.doc.activeElement!.key('Tab');
    assert.equal(menus(r).length, 0);
    assert.notEqual(r.doc.activeElement, btn(r));
  });

  test('a second click on the button closes the menu', async () => {
    const r = await rig();
    btn(r).click(); btn(r).click();
    assert.equal(menus(r).length, 0);
  });

  test('keys: ArrowDown and ArrowUp wrap, Home and End jump, the roving tabindex follows; Enter chooses', async () => {
    const r = await rig();
    btn(r).click();
    const items = itemsOf(menu(r));
    assert.equal(r.doc.activeElement, items[0]);
    assert.deepEqual(items.map((n) => n.getAttribute('tabindex')), ['0', '-1', '-1', '-1', '-1', '-1']);
    items[0]!.key('ArrowDown');
    assert.equal(r.doc.activeElement, items[1]);
    items[1]!.key('End');
    assert.equal(r.doc.activeElement, items[5]);
    items[5]!.key('ArrowDown');
    assert.equal(r.doc.activeElement, items[0]);
    items[0]!.key('ArrowUp');
    assert.equal(r.doc.activeElement, items[5]);
    items[5]!.key('Home');
    assert.equal(r.doc.activeElement, items[0]);
    items[0]!.key('ArrowDown');
    items[1]!.key('Enter');
    assert.equal(r.choice.current().kind, 'none');
    assert.equal(menus(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
  });

  test('choosing No implants and Each pilot\'s active clone changes the label and calls choose', async () => {
    const r = await rig();
    const seen: string[] = [];
    const orig = r.choice.choose.bind(r.choice);
    r.choice.choose = (c) => { seen.push(c.kind); return orig(c); };
    btn(r).click();
    itemsOf(menu(r))[1]!.click();
    assert.equal(textOf(btn(r)), 'Implants: none ▾');
    btn(r).click();
    assert.deepEqual(itemsOf(menu(r)).slice(0, 2).map((n) => n.getAttribute('aria-checked')), ['false', 'true']);
    itemsOf(menu(r))[0]!.click();
    assert.equal(textOf(btn(r)), 'Implants: Active clones ▾');
    assert.deepEqual(seen, ['none', 'active']);
  });
});

describe('implant sets (IS-3)', () => {
  const open = async (r: Rig): Promise<FakeNode> => { btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click(); await settle(); return dialog(r)!; };
  const rows = (d: FakeNode): FakeNode[] => byRole(d, 'option');

  test('the dialog: name, close, search field, listbox; rows read "{name} · {n} implants · slots {a}–{b}", by family, then high, mid, low', async () => {
    const r = await rig();
    const d = await open(r);
    assert.equal(d.getAttribute('aria-label'), 'Implant sets');
    assert.equal(d.getAttribute('role'), 'dialog');
    assert.equal(byRole(d, 'listbox')[0]!.getAttribute('aria-label'), 'Implant sets');
    const input = d.querySelector('input')!;
    assert.equal(input.getAttribute('placeholder'), 'Search implant sets');
    assert.equal(r.doc.activeElement, input);
    const names = rows(d).map(textOf);
    const sets = sortSets(r.choice.sets()!);
    assert.equal(names.length, sets.length);
    assert.match(names[0]!, /^High-grade Amulet · \d+ implants · slots \d+–\d+$/);
    assert.deepEqual(names.slice(0, 6).map((x) => x.split(' · ')[0]), ['High-grade Amulet', 'Mid-grade Amulet', 'Low-grade Amulet', 'High-grade Crystal', 'Mid-grade Crystal', 'Low-grade Crystal']);
    assert.equal(rows(d)[0]!.getAttribute('aria-selected'), 'true');
    assert.equal(rows(d)[1]!.getAttribute('aria-selected'), 'false');
    assert.equal(rows(d)[0]!.getAttribute('tabindex'), '0');
  });

  test('typing filters; nothing matching shows "No implant sets match."', async () => {
    const r = await rig();
    const d = await open(r);
    const input = d.querySelector('input')!;
    input.value = 'crystal'; input.dispatch('input');
    assert.deepEqual(rows(d).map((n) => textOf(n).split(' · ')[0]), ['High-grade Crystal', 'Mid-grade Crystal', 'Low-grade Crystal']);
    assert.equal(r.doc.activeElement, input);
    input.value = 'slave'; input.dispatch('input');
    assert.equal(rows(d).length, 0);
    assert.equal(textOf(byClass(d, 'fm-empty')[0]!), 'No implant sets match.');
  });

  test('Enter chooses the selected set for every row, closes the dialog and gives the focus back; the menu then shows it checked', async () => {
    const r = await rig();
    const d = await open(r);
    const input = d.querySelector('input')!;
    input.value = 'mid crystal'; input.dispatch('input');
    input.key('Enter');
    assert.equal(dialog(r), undefined);
    assert.equal(r.choice.current().kind, 'set');
    assert.equal(textOf(btn(r)), 'Implants: Mid-grade Crystal ▾');
    assert.equal(r.doc.activeElement, btn(r));
    btn(r).click();
    const checked = itemsOf(menu(r)).filter((n) => n.getAttribute('aria-checked') === 'true');
    assert.deepEqual(checked.map(textOf), ['Mid-grade Crystal']);
    assert.deepEqual(itemText(menu(r)).slice(0, 3), ["Each character's active clone", 'No implants', 'Mid-grade Crystal']);
  });

  test('arrow keys move the selection (aria-selected and the roving tabindex), a click chooses', async () => {
    const r = await rig();
    const d = await open(r);
    const input = d.querySelector('input')!;
    input.key('ArrowDown'); input.key('ArrowDown');
    assert.deepEqual(rows(d).map((n) => n.getAttribute('aria-selected')).slice(0, 3), ['false', 'false', 'true']);
    assert.equal(rows(d)[2]!.getAttribute('tabindex'), '0');
    input.key('ArrowUp');
    assert.equal(rows(d)[1]!.getAttribute('aria-selected'), 'true');
    rows(d)[3]!.click();
    assert.equal(textOf(btn(r)), 'Implants: High-grade Crystal ▾');
  });

  test('Escape and the close button close the dialog and the focus returns to the Implants button', async () => {
    const r = await rig();
    let d = await open(r);
    d.querySelector('input')!.key('Escape');
    assert.equal(dialog(r), undefined);
    assert.equal(r.doc.activeElement, btn(r));
    assert.equal(r.choice.current().kind, 'active');
    d = await open(r);
    d.querySelector('button')!.click();
    assert.equal(dialog(r), undefined);
    assert.equal(r.doc.activeElement, btn(r));
  });

  test('the sets are loading: a status line, then the rows when they arrive', async () => {
    const r = await rig({ sets: false });
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click();
    assert.equal(textOf(byClass(dialog(r)!, 'fm-empty')[0]!), 'Loading implant sets…');
    await settle();
    assert.ok(rows(dialog(r)!).length > 0);
  });

  test('the engine cannot answer: a message with Retry; Retry loads again', async () => {
    const r = await rig({ sets: false });
    let fail = true;
    const real = createFakeEngine();
    const choice = createImplantChoice({ engine: { implantSets: async () => { if (fail) throw new Error('down'); return real.implantSets(); } }, characters: () => r.chars });
    const ctl = mountImplants(asDoc(r.doc), { choice, characters: () => r.chars });
    r.root.appendChild(ctl.button as unknown as FakeNode);
    (ctl.button as unknown as FakeNode).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click();
    await settle();
    const d = dialog(r)!;
    assert.equal(textOf(byClass(d, 'fm-msg')[0]!.querySelector('p')!), 'Implant sets could not be loaded.');
    fail = false;
    d.querySelectorAll('button').find((b) => textOf(b) === 'Try again')!.click();
    await settle();
    assert.ok(rows(dialog(r)!).length > 0);
  });
});

describe('jump clones (IS-4, IS-7 to IS-10)', () => {
  const openClones = async (r: Rig, name: string): Promise<FakeNode> => { btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === `Jump clone of ${name}…`)!.click(); await settle(); return menu(r); };

  test('reading: the loading note first, then the list: the active clone, then each jump clone with its count; unnamed clones are "Jump clone {k}"', async () => {
    const r = await rig();
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click();
    assert.equal(menu(r).getAttribute('aria-label'), 'Jump clones of Vela Nyx');
    assert.equal(textOf(byClass(menu(r), 'fm-menu-note')[0]!), 'Reading clones…');
    await settle();
    const m = menu(r);
    assert.equal(textOf(byClass(m, 'fm-menu-h')[0]!), 'Vela Nyx');
    assert.deepEqual(itemText(m), ['Active clone · 6 implants', 'Abyss clone · 4 implants', 'Jump clone 2 · no implants', 'Jump clone 3 · 1 implant']);
    assert.ok(itemsOf(m).every((n) => n.getAttribute('role') === 'menuitemradio'));
    assert.deepEqual(itemsOf(m).map((n) => n.getAttribute('aria-checked')), ['true', 'false', 'false', 'false']);
    assert.deepEqual(r.calls.filter((c) => c.startsWith(`${VELA}/clones`)).length, 1);
  });

  test('the focus stays in the menu when the clone list opens and when it fills (a browser puts the focus on the body when the focused entry goes)', async () => {
    const r = await rig();
    btn(r).click();
    const vela = itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!;
    vela.focus();
    vela.click();                                                   // loading: no entry yet, the menu itself stands in
    assert.ok(menu(r).contains(r.doc.activeElement as FakeNode | null) , 'loading: the focus is in the menu');
    assert.notEqual(r.doc.activeElement, r.doc.body);
    await settle();
    assert.ok(menu(r).contains(r.doc.activeElement as FakeNode | null), 'loaded: the focus is in the menu');
    assert.equal(r.doc.activeElement, itemsOf(menu(r))[0], 'the first entry (the checked one) has it');
  });

  test('choosing a jump clone: the label names it and its pilot, choose gets the ids; the menu closes and the focus returns', async () => {
    const r = await rig();
    const m = await openClones(r, 'Vela Nyx');
    itemsOf(m)[1]!.click();
    assert.deepEqual(r.choice.current(), { kind: 'clone', characterId: VELA, cloneId: 111, cloneName: 'Abyss clone' });
    assert.equal(textOf(btn(r)), 'Implants: Abyss clone (Vela Nyx) ▾');
    assert.equal(menus(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
    const again = await openClones(r, 'Vela Nyx');
    assert.deepEqual(itemsOf(again).map((n) => n.getAttribute('aria-checked')), ['false', 'true', 'false', 'false']);
    itemsOf(again)[2]!.click();
    assert.equal(textOf(btn(r)), 'Implants: Jump clone 2 (Vela Nyx) ▾');
    assert.deepEqual(r.choice.implantsFor({ kind: 'character', characterId: VELA }, [1]), []);
  });

  test('the chosen clone also shows in the main menu as a checked item', async () => {
    const r = await rig();
    itemsOf(await openClones(r, 'Vela Nyx'))[1]!.click();
    btn(r).click();
    assert.deepEqual(itemsOf(menu(r)).filter((n) => n.getAttribute('aria-checked') === 'true').map(textOf), ['Abyss clone (Vela Nyx)']);
  });

  test('the active clone row chooses "Each pilot\'s active clone" again', async () => {
    const r = await rig();
    itemsOf(await openClones(r, 'Vela Nyx'))[1]!.click();
    itemsOf(await openClones(r, 'Vela Nyx'))[0]!.click();
    assert.equal(r.choice.current().kind, 'active');
  });

  test('IS-9: no jump clones, the active clone stays', async () => {
    const r = await rig();
    const m = await openClones(r, 'Orsa Kell');
    assert.deepEqual(itemText(m), ['Active clone · no implants']);
    assert.equal(textOf(byClass(m, 'fm-menu-note')[0]!), 'Orsa Kell has no jump clones.');
  });

  test('IS-7: a token without the scope names the pilot and offers Re-authorise, which asks the app', async () => {
    const r = await rig();
    r.replies[TAMSIN] = { status: 403, body: {} };
    const m = await openClones(r, 'Tamsin Rho');
    assert.equal(textOf(byClass(m, 'fm-menu-note')[0]!).startsWith('Tamsin Rho must sign in again before clones can be read.'), true);
    m.querySelectorAll('button').find((b) => textOf(b) === 'Re-authorise')!.click();
    assert.deepEqual(r.reauth, [TAMSIN]);
  });

  test('IS-8: a failed read says so and Retry reads again; the other pilots are not blocked', async () => {
    const r = await rig();
    r.replies[TAMSIN] = { status: 500, body: {} };
    const m = await openClones(r, 'Tamsin Rho');
    assert.equal(textOf(byClass(m, 'fm-menu-note')[0]!).startsWith('Could not read clones for Tamsin Rho.'), true);
    r.replies[TAMSIN] = { status: 200, body: { jump_clones: [{ jump_clone_id: 9, name: 'Home', implants: [30001] }] } };
    menu(r).querySelectorAll('button').find((b) => textOf(b) === 'Try again')!.click();
    await settle();
    assert.deepEqual(itemText(menu(r)), ['Active clone · no implants', 'Home · 1 implant']);
  });

  test('Escape or ArrowLeft in the clone list returns to the Implants menu with the focus on its entry; Escape there closes', async () => {
    const r = await rig();
    await openClones(r, 'Orsa Kell');
    r.doc.activeElement!.key('Escape');
    assert.equal(menu(r).getAttribute('aria-label'), 'Implants');
    assert.equal(textOf(r.doc.activeElement!), 'Jump clone of Orsa Kell…');
    r.doc.activeElement!.click();
    await settle();
    r.doc.activeElement!.key('ArrowLeft');
    assert.equal(menu(r).getAttribute('aria-label'), 'Implants');
    r.doc.activeElement!.key('Escape');
    assert.equal(menus(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
  });
});

describe('the clones consent (IS-5, IS-6)', () => {
  const openClones = async (r: Rig): Promise<FakeNode> => { btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click(); await settle(); return menu(r); };

  test('IS-5: not granted, no ESI call; the note and the Allow button; the other menu entries still work', async () => {
    const r = await rig({ allowed: false });
    const m = await openClones(r);
    assert.equal(textOf(byClass(m, 'fm-menu-note')[0]!).startsWith('Reading jump clones is off for this plugin.'), true);
    assert.deepEqual(itemsOf(m), []);
    assert.deepEqual(r.calls.filter((c) => c.includes('/clones')), []);
    assert.equal(m.querySelectorAll('button').filter((b) => b.classNames().includes('is-pri')).map(textOf)[0], 'Allow reading clones');
  });

  test('Allow asks inside the click (the adapter is called before any await); a yes says the plugin restarts', async () => {
    const r = await rig({ allowed: false });
    const m = await openClones(r);
    r.allow.answer = true;
    m.querySelectorAll('button').find((b) => textOf(b) === 'Allow reading clones')!.click();
    assert.equal(r.asks, 1, 'the request ran synchronously inside the click');
    await settle();
    assert.equal(textOf(byClass(menu(r), 'fm-menu-note')[0]!), 'Fit manager restarts to use it.');
  });

  test('a no gives IS-6 with no button, and the next open of the list says IS-6 too', async () => {
    const r = await rig({ allowed: false });
    const m = await openClones(r);
    r.allow.answer = false;
    m.querySelectorAll('button').find((b) => textOf(b) === 'Allow reading clones')!.click();
    await settle();
    assert.equal(textOf(byClass(menu(r), 'fm-menu-note')[0]!), 'Reading jump clones stays off. Allow it in Settings > Privacy.');
    assert.equal(menu(r).querySelectorAll('button').filter((b) => textOf(b) === 'Allow reading clones').length, 0);
    menu(r).key('Escape');
    r.doc.activeElement!.click();
    await settle();
    assert.equal(textOf(byClass(menu(r), 'fm-menu-note')[0]!), 'Reading jump clones stays off. Allow it in Settings > Privacy.');
    assert.equal(r.asks, 1);
  });
});

describe('the clone is gone (IS-16)', () => {
  test('the pilot leaves the list: the choice falls back, the notice is the control\'s, the control tells the strip, and the next choice clears it', async () => {
    const r = await rig();
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click();
    await settle();
    itemsOf(menu(r))[1]!.click();
    assert.equal(r.choice.current().kind, 'clone');
    assert.equal(r.ctl.notice(), null);
    let told = 0;
    r.ctl.onChange(() => { told++; });
    r.chars.splice(0, 1);                                  // Vela Nyx is gone from the roster
    r.choice.check();
    assert.equal(r.choice.current().kind, 'active');
    assert.equal(textOf(btn(r)), 'Implants: Active clones ▾');
    assert.ok(told >= 1);
    const n = r.ctl.notice() as unknown as FakeNode;
    assert.equal(n.getAttribute('role'), 'status');
    assert.equal(n.getAttribute('data-tone'), 'warn');
    assert.equal(textOf(n), "The clone you chose is no longer available, so implants follow each character's active clone again.");
    const strip = buildStrip(asDoc(r.doc), r.fly.strip(), { implants: r.ctl }) as unknown as FakeNode;
    assert.equal(byClass(strip, 'fm-msg').length, 0, 'the board draws IS-16 in the rail only (implantsets-rail.test.ts)');
    r.choice.choose({ kind: 'none' });
    assert.equal(r.ctl.notice(), null);
  });

  test('a clone read that no longer lists the clone ends the choice (the app wrapper checks after each read)', async () => {
    const r = await rig();
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click();
    await settle();
    itemsOf(menu(r))[1]!.click();
    r.replies[VELA] = { status: 200, body: { jump_clones: [] } };
    await r.clones.read(VELA);
    r.choice.check();
    assert.equal(r.choice.cloneGone(), true);
    assert.notEqual(r.ctl.notice(), null);
  });
});

describe('the narrow window (#narrow: the bottom sheet)', () => {
  test('under 560 px the menu stands in a scrim.is-sheet (no float), full width; the sets dialog is a sheet too', async () => {
    const r = await rig({ width: 400 });
    btn(r).click();
    const m = menu(r);
    assert.equal(m.parentNode!.classNames().includes('fm-scrim'), true);
    assert.equal(m.parentNode!.classNames().includes('is-sheet'), true);
    assert.equal(byClass(r.root, 'fm-float').length, 0);
    assert.equal(m.style.getPropertyValue('width'), '100%');
    menu(r).parentNode!.dispatch('mousedown');          // a click on the scrim closes the sheet
    assert.equal(menus(r).length, 0);
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click();
    assert.ok(dialog(r)!.parentNode!.classNames().includes('is-sheet'));
  });

  test('560 px and wider: a float, no sheet class', async () => {
    const r = await rig({ width: 560 });
    btn(r).click();
    assert.equal(menu(r).parentNode!.classNames().includes('fm-float'), true);
    assert.equal(byClass(r.root, 'is-sheet').length, 0);
    itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click();
    assert.equal(dialog(r)!.parentNode!.classNames().includes('is-sheet'), false);
  });

  test('Escape closes the sheet and the focus returns to the button', async () => {
    const r = await rig({ width: 400 });
    btn(r).click();
    r.doc.activeElement!.key('Escape');
    assert.equal(menus(r).length, 0);
    assert.equal(r.doc.activeElement, btn(r));
  });
});

describe('texts', () => {
  test('every id of the block exists', () => {
    assert.equal(t('fm.imp.btn', { label: 'x' }), 'Implants: x');
    assert.equal(t('fm.imp.sets.row', { name: 'Mid-grade Crystal', n: 6, a: 1, b: 6 }), 'Mid-grade Crystal · 6 implants · slots 1–6');
  });
});

describe('H1: the label for the shown pilot (strip button, rail line, Skills popover use the same function)', () => {
  const choiceWith = (kind: 'active' | 'none' | 'clone' | 'custom'): Pick<ImplantChoiceService, 'label'> => ({
    label: () => (kind === 'clone' ? { kind, name: 'Abyss', pilot: 'Vela Nyx', characterId: VELA } : kind === 'custom' ? { kind, name: 'Mine' } : { kind }),
  });
  test('All skills V and All skills 0 read none under active clones and a jump clone; a set stays; a character keeps its label unless the clone is another character\'s', () => {
    const allV = { kind: 'allV' } as const; const zero = { kind: 'allZero' } as const;
    assert.equal(implantLabelText(choiceWith('active'), allV), 'none');
    assert.equal(implantLabelText(choiceWith('clone'), zero), 'none');
    assert.equal(implantLabelText(choiceWith('custom'), allV), 'Mine');
    assert.equal(implantLabelText(choiceWith('none'), allV), 'none');
    assert.equal(implantLabelText(choiceWith('active'), { kind: 'character', characterId: VELA }), 'Active clones');
    assert.equal(implantLabelText(choiceWith('clone'), { kind: 'character', characterId: VELA }), 'Abyss (Vela Nyx)');
    assert.equal(implantLabelText(choiceWith('clone'), { kind: 'character', characterId: ORSA }), 'Active clones');
    assert.equal(implantLabelText(choiceWith('active')), 'Active clones', 'a caller without a pilot gets the choice as chosen');
  });
});

describe('H-1, M-2: the button follows the Skills choice and the Fly as pilot', () => {
  test('All skills V -> Gamma-like character -> Fly as pilot -> What if: the button text follows without a choice change', async () => {
    const r = await rig({ pilot: true });
    r.source.select({ kind: 'allV' });
    assert.equal(textOf(btn(r)), 'Implants: none ▾');
    r.source.select({ kind: 'character', characterId: VELA });
    assert.equal(textOf(btn(r)), 'Implants: Active clones ▾');
    r.source.setShown({ kind: 'allZero' });
    assert.equal(textOf(btn(r)), 'Implants: none ▾');
    r.source.setShown(null);
    assert.equal(textOf(btn(r)), 'Implants: Active clones ▾');
    r.ctl.destroy();
    r.source.select({ kind: 'allV' });
    assert.equal(textOf(btn(r)), 'Implants: Active clones ▾', 'destroyed: no more redraws');
  });

  test('M-2: What if maps to its base: All skills V base reads none, a character base reads its label', async () => {
    const r = await rig({ pilot: true });
    r.source.select({ kind: 'whatIf' });
    assert.deepEqual(effectivePilot(r.source), { kind: 'allV' });
    assert.equal(textOf(btn(r)), 'Implants: none ▾');
    r.source.select({ kind: 'character', characterId: VELA });
    await r.source.settled();
    r.source.select({ kind: 'whatIf' });
    await r.source.settled();
    assert.deepEqual(effectivePilot(r.source), { kind: 'character', characterId: VELA });
    assert.equal(textOf(btn(r)), 'Implants: Active clones ▾');
  });

  test('M-1: the checked menu item names the choice itself, not the pilot label', async () => {
    const r = await rig({ pilot: true });
    r.source.select({ kind: 'allV' });
    await r.clones.read(VELA); await settle();
    r.choice.choose({ kind: 'clone', characterId: VELA, cloneId: 111, cloneName: 'Abyss clone' });
    btn(r).click();
    const checked = itemsOf(menu(r)).filter((n) => n.getAttribute('aria-checked') === 'true').map(textOf);
    assert.deepEqual(checked, ['Abyss clone (Vela Nyx)']);
    assert.equal(textOf(btn(r)), 'Implants: none ▾');
  });
});

// ---- the preview pane of the clone list and the detail pane of the set search -------------------------------------------------------------------------
describe('the clone pane (IS-4, plan section 7: the live-pane rules)', () => {
  const JUMP = (): unknown[] => [{ jump_clone_id: 111, name: 'Abyss clone', implants: CRYSTAL3(), location_id: 1 }, { jump_clone_id: 222, implants: [] }, { jump_clone_id: 333, implants: [30005, crystal('Gamma')] }];
  const open = async (r: Rig): Promise<FakeNode> => { btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click(); await settle(); return menu(r); };
  const paneOf = (r: Rig): FakeNode => byClass(r.root, 'fm-imppane')[0]!;
  const paneText = (r: Rig): string => paneOf(r).descendants().filter((n) => n.tagName === 'p' || n.tagName === 'span').map(textOf).join('|');
  const key = (r: Rig, k: string): void => { (r.doc.activeElement as FakeNode).key(k); };
  const active = (r: Rig): FakeNode => r.doc.activeElement as FakeNode;

  test('shape: the pane is a sibling of the menu inside the float, role="status" and aria-live="polite", outside role="menu"; it opens with the line naming the row', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), active: [crystal('Alpha')] });
    const m = await open(r);
    const pane = paneOf(r);
    assert.equal(pane.getAttribute('role'), 'status');
    assert.equal(pane.getAttribute('aria-live'), 'polite');
    assert.equal(pane.closest('[role="menu"]'), null);
    assert.equal(pane.parentNode, m.parentNode);
    assert.ok(pane.parentNode!.classNames().includes('fm-float'));
    assert.deepEqual(pane.parentNode!.children.map((c) => c.classNames()[0]), ['fm-menu', 'fm-imppane']);
    await r.clock.advance(300);
    assert.equal(textOf(pane.children[0]!), 'Implants of active clone');
    assert.ok(pane.children[0]!.classNames().includes('fm-imppane-h'));
    key(r, 'ArrowDown');
    await r.clock.advance(300);
    assert.equal(textOf(pane.children[0]!), 'Implants of Abyss clone');
  });

  test('contents: Whole set first, then the slots in order with names (compact: no bonus lines); a row with no implants says so and makes no call', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r);
    key(r, 'ArrowDown'); await r.clock.advance(300);
    const pane = paneOf(r);
    assert.deepEqual(pane.children.map((c) => c.classNames()[0]), ['fm-imppane-h', 'fm-impsum', 'fm-implist']);
    const sum = pane.children[1]!;
    assert.equal(textOf(sum.children[0]!), 'Whole set');
    assert.match(textOf(sum.children[1]!), /^Crystal set bonus ×\d/);
    const slots = pane.children[2]!.children.map((li) => li.children.map(textOf));
    assert.deepEqual(slots.map((s) => s[0]), ['Slot 1', 'Slot 2', 'Slot 6']);
    assert.deepEqual(slots.map((s) => s[1]), ['Mid-grade Crystal Alpha', 'Mid-grade Crystal Beta', 'Mid-grade Crystal Omega']);
    assert.equal(slots.every((s) => s.length === 2), true, 'no bonus lines in the compact pane');
    const calls = r.bonus.calls.length;
    key(r, 'ArrowDown'); await r.clock.advance(300);                         // Jump clone 2 holds no implant
    assert.equal(textOf(paneOf(r).children[0]!), 'Implants of Jump clone 2');
    assert.equal(textOf(paneOf(r).children[1]!), 'No implants apply.');
    assert.equal(r.bonus.calls.length, calls);
  });

  test('the active clone whose implants were never read (implants off) gets an empty pane, not "No implants apply."', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), implantsOff: true });
    await open(r);
    await r.clock.advance(300);
    assert.equal(paneOf(r).children.length, 0, 'active row: nothing drawn');
    assert.ok(!paneText(r).includes('No implants apply.'));
    key(r, 'ArrowDown'); await r.clock.advance(300);
    assert.equal(textOf(paneOf(r).children[0]!), 'Implants of Abyss clone');
    key(r, 'ArrowUp'); await r.clock.advance(300);
    assert.equal(paneOf(r).children.length, 0, 'back on the active row: still nothing');
  });

  test('an implant the engine does not know reads "Implant {id}" in the list', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r);
    key(r, 'ArrowDown'); key(r, 'ArrowDown'); key(r, 'ArrowDown'); await r.clock.advance(300);
    assert.equal(textOf(paneOf(r).children[0]!), 'Implants of Jump clone 3');
    assert.match(paneText(r), /Implant 30005/);
    assert.match(paneText(r), /Mid-grade Crystal Gamma/);
  });

  test('loading: the pane is aria-busy with a spinner and text hidden from the reader; the answer replaces it', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    let go!: () => void; r.bonus.ctl.gate = new Promise<void>((res) => { go = res; });
    await open(r);
    key(r, 'ArrowDown');
    assert.equal(paneOf(r).getAttribute('aria-busy'), 'true', 'silent wait before the first row is announced');
    await r.clock.advance(300);
    const pane = paneOf(r);
    assert.equal(pane.getAttribute('aria-busy'), 'true');
    const wait = byClass(pane, 'fm-impwait')[0]!;
    assert.equal(wait.getAttribute('aria-hidden'), 'true');
    assert.ok(wait.querySelector('.fm-spin'));
    assert.equal(textOf(wait), 'Reading implant bonuses…');
    go(); r.bonus.ctl.gate = null; await r.clock.flush();
    assert.equal(pane.getAttribute('aria-busy'), null);
    assert.equal(byClass(pane, 'fm-impwait').length, 0);
    assert.equal(byClass(pane, 'fm-impsum').length, 1);
  });

  test('the same pane node survives show(), redraw() (the clones read), the delayed redraw and an answer; a new open makes a new node', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r);
    const first = paneOf(r);
    key(r, 'ArrowDown'); await r.clock.advance(300);                                        // the answer
    key(r, 'ArrowDown'); await r.clock.advance(300);
    r.ctl.close(); btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click();         // the held answer: drawn at once (show), then the read ends (redraw)
    const second = paneOf(r);
    key(r, 'ArrowDown');
    await settle();
    assert.equal(paneOf(r), second);
    assert.equal(byClass(r.root, 'fm-imppane').length, 1);
    assert.notEqual(second, first);
  });

  test('focus stays on the active menuitem after the delayed redraw, an answer and a clones-load redraw (the active row is kept, and scrolled into view)', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r); r.ctl.close();                                                           // the clones are held now
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click();         // drawn at once from the held answer; a read is on its way
    key(r, 'ArrowDown');
    assert.equal(textOf(active(r)), 'Abyss clone · 3 implants');
    await settle();                                                                          // the read ends: the list is drawn again
    assert.equal(textOf(active(r)), 'Abyss clone · 3 implants', 'the redraw keeps the active row, not the first checked one');
    assert.ok(menu(r).contains(active(r)));
    await r.clock.advance(300);                                                              // the pane is drawn and the float placed again
    assert.equal(textOf(active(r)), 'Abyss clone · 3 implants');
    assert.ok(menu(r).contains(active(r)));
    assert.ok(r.doc.scrolled.some((x) => x.node === active(r) && JSON.stringify(x.opts) === '{"block":"nearest"}'), 'the active row is scrolled into view');
  });

  test('rapid moves merge into one call, 300 ms after the last; nothing runs after close, Escape or Tab', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r);
    await r.clock.advance(300);
    const before = r.bonus.calls.length;                                                    // the first row (the active clone)
    for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) { key(r, k); await r.clock.advance(100); }
    assert.equal(textOf(active(r)), 'Abyss clone · 3 implants');
    await r.clock.advance(199);
    assert.equal(r.bonus.calls.length, before, 'not yet');
    await r.clock.advance(1);
    assert.equal(r.bonus.calls.length, before + 1, 'one call for the five moves');
    key(r, 'ArrowDown');
    assert.equal(r.clock.pending(), 1);
    r.ctl.close();
    assert.equal(r.clock.pending(), 0, 'close clears the timer');
    await r.clock.advance(1000);
    assert.equal(r.bonus.calls.length, before + 1);
    await open(r); key(r, 'ArrowDown');
    assert.equal(r.clock.pending(), 1);
    key(r, 'Escape');
    assert.equal(r.clock.pending(), 0, 'showMain clears the timer');
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click(); await settle(); key(r, 'ArrowDown');
    key(r, 'Tab');
    assert.equal(r.clock.pending(), 0);
  });

  test('hover is the same as the arrows: it moves the active row (and the focus), and the pane follows 300 ms later', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    const m = await open(r);
    await r.clock.advance(300);
    const calls = r.bonus.calls.length;
    const row = itemsOf(m)[3]!;
    row.dispatch('mouseenter');
    assert.equal(r.doc.activeElement, row);
    assert.ok(row.classNames().includes('is-active'));
    assert.equal(r.bonus.calls.length, calls);
    await r.clock.advance(300);
    assert.equal(textOf(paneOf(r).children[0]!), 'Implants of Jump clone 3');
    assert.equal(r.bonus.calls.length, calls + 1);
  });

  test('a failure shows the text and no button; the row fetches again when it becomes active again', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r);
    r.bonus.ctl.fail = true;
    key(r, 'ArrowDown'); await r.clock.advance(300);
    const pane = paneOf(r);
    assert.equal(textOf(byClass(pane, 'fm-err')[0]!), 'Implant bonuses could not be loaded.');
    assert.equal(pane.querySelectorAll('button').length, 0, 'no Retry in the menu: Tab closes it');
    assert.equal(pane.getAttribute('aria-busy'), null);
    const calls = r.bonus.calls.length;
    r.bonus.ctl.fail = false;
    key(r, 'ArrowDown'); await r.clock.advance(300);                                         // another row
    key(r, 'ArrowUp'); await r.clock.advance(300);                                           // back: it reads again
    assert.equal(r.bonus.calls.length, calls + 1);
    assert.equal(byClass(paneOf(r), 'fm-err').length, 0);
    assert.equal(byClass(paneOf(r), 'fm-impsum').length, 1);
  });

  test('a read is cached in page memory: coming back to a row does not ask the engine again, and stop() clears it', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r);
    key(r, 'ArrowDown'); await r.clock.advance(300);
    const n = r.bonus.calls.length;
    key(r, 'ArrowDown'); await r.clock.advance(300); key(r, 'ArrowUp'); await r.clock.advance(300);
    assert.equal(r.bonus.calls.length, n, 'the cached answer is reused');
    r.bonus.bonuses.stop();
    key(r, 'ArrowDown'); await r.clock.advance(300); key(r, 'ArrowUp'); await r.clock.advance(300);
    assert.equal(r.bonus.calls.length, n + 1);
  });

  test('PageDown and PageUp scroll the pane by its height minus 24; in a sheet they scroll the .fm-impsheet', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    await open(r);
    paneOf(r).clientHeight = 200;
    key(r, 'PageDown');
    assert.deepEqual(r.doc.scrollBys.map((x) => [x.node, x.dy]), [[paneOf(r), 176]]);
    key(r, 'PageUp');
    assert.equal(r.doc.scrollBys.at(-1)!.dy, -176);
    assert.equal(paneOf(r).scrollTop, 0);
    const s = await rig({ bonus: true, jump: JUMP(), width: 400 });
    await open(s);
    const sheet = byClass(s.root, 'fm-impsheet')[0]!;
    sheet.clientHeight = 300;
    key(s, 'PageDown');
    assert.deepEqual(s.doc.scrollBys.map((x) => [x.node, x.dy]), [[sheet, 276]]);
  });

  test('a sheet: scrim.is-sheet > .fm-impsheet > the menu and the pane (the pane outside the menu); Escape goes back to the main menu without a pane', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), width: 400 });
    const m = await open(r);
    const sheet = m.parentNode!;
    assert.ok(sheet.classNames().includes('fm-impsheet'));
    assert.ok(sheet.parentNode!.classNames().includes('is-sheet'));
    assert.deepEqual(sheet.children.map((c) => c.classNames()[0]), ['fm-menu', 'fm-imppane']);
    await r.clock.advance(300);
    assert.equal(textOf(paneOf(r).children[0]!), 'Implants of active clone');
    key(r, 'Escape');
    assert.equal(byClass(r.root, 'fm-imppane').length, 0);
  });

  test('without the bonus service the menu is as before: no pane, no hover handler', async () => {
    const r = await rig({ jump: JUMP() });
    const m = await open(r);
    assert.equal(byClass(r.root, 'fm-imppane').length, 0);
    assert.equal(m.parentNode!.children.length, 1);
    const row = itemsOf(m)[1]!;
    row.dispatch('mouseenter');
    assert.notEqual(r.doc.activeElement, row);
  });

  test('no id, aria-describedby or aria-controls is written anywhere in the menu, the pane or the dialog', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    const bad = ['id', 'aria-describedby', 'aria-controls', 'aria-labelledby'];
    await open(r); key(r, 'ArrowDown'); await r.clock.advance(300);
    for (const n of r.root.descendants()) for (const a of bad) assert.equal(n.hasAttribute(a), false, `${n.tagName} ${a}`);
    r.ctl.close(); btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click(); await settle(); await r.clock.advance(300);
    assert.ok(byClass(r.root, 'fm-imppane').length > 0);
    for (const n of r.root.descendants()) for (const a of bad) assert.equal(n.hasAttribute(a), false, `${n.tagName} ${a}`);
  });
});

describe('the set search pane (IS-3, plan section 7)', () => {
  const open = async (r: Rig): Promise<FakeNode> => { btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click(); await settle(); return dialog(r)!; };
  const paneOf = (d: FakeNode): FakeNode => byClass(d, 'fm-imppane')[0]!;
  const type = (d: FakeNode, text: string): void => { const input = d.querySelector('input')!; input.value = text; input.dispatch('input'); };
  const key = (r: Rig, k: string): void => { (r.doc.activeElement as FakeNode).key(k); };

  test('a wide dialog: .fm-dlg.is-wide, the list and the pane side by side in .fm-impwrap, the pane outside role="listbox", a live status region', async () => {
    const r = await rig({ bonus: true });
    const d = await open(r);
    assert.ok(d.classNames().includes('is-wide'));
    const wrap = byClass(d, 'fm-impwrap')[0]!;
    assert.deepEqual(wrap.children.map((c) => c.getAttribute('role') ?? c.classNames()[0]), ['listbox', 'status']);
    const pane = paneOf(d);
    assert.equal(pane.getAttribute('aria-live'), 'polite');
    assert.equal(pane.closest('[role="listbox"]'), null);
    assert.equal(r.doc.activeElement, d.querySelector('input'), 'focus stays on the search field');
  });

  test('the pane opens with the row text, then the slots with their bonus lines, then Whole set; 300 ms after the selection changes', async () => {
    const r = await rig({ bonus: true });
    const d = await open(r);
    type(d, 'mid-grade crystal');
    assert.equal(byRole(d, 'option').length, 1);
    await r.clock.advance(299);
    assert.equal(byClass(paneOf(d), 'fm-implist').length, 0, 'not yet');
    await r.clock.advance(1);
    const pane = paneOf(d);
    assert.match(textOf(pane.children[0]!), /^Mid-grade Crystal · 6 implants · slots 1–6$/);
    assert.deepEqual(pane.children.map((c) => c.classNames()[0]), ['fm-imppane-h', 'fm-implist', 'fm-impsum']);
    const first = pane.children[1]!.children[0]!;
    assert.deepEqual(first.children.map((c) => c.classNames()[0]), ['fm-impk', 'fm-impn', 'fm-impb']);
    assert.equal(textOf(first.children[0]!), 'Slot 1');
    assert.match(textOf(first.children[2]!), /Ship Velocity Bonus \+/);
    assert.equal(textOf(pane.children[2]!.children[0]!), 'Whole set');
    assert.equal(r.doc.activeElement, d.querySelector('input'));
  });

  test('rapid arrow moves merge; the same pane node survives draw(); nothing runs after the dialog closes', async () => {
    const r = await rig({ bonus: true });
    const d = await open(r);
    const pane0 = paneOf(d);
    await r.clock.advance(300);
    const calls = r.bonus.calls.length;
    key(r, 'ArrowDown'); key(r, 'ArrowDown'); key(r, 'ArrowDown');
    await r.clock.advance(300);
    assert.equal(r.bonus.calls.length, calls + 1, 'three moves, one call');
    type(d, 'crystal');
    assert.equal(paneOf(d), pane0);
    type(d, '');
    assert.equal(r.clock.pending(), 1);
    d.querySelector('button')!.click();                                                       // the close button: done()
    assert.equal(r.clock.pending(), 0);
    await r.clock.advance(1000);
    assert.equal(r.bonus.calls.length, calls + 1);
  });

  test('loading shows a spinner and aria-hidden text; a failure keeps its Retry button (the dialog can reach it), which reads again and keeps the focus in the dialog', async () => {
    const r = await rig({ bonus: true });
    const d = await open(r);
    type(d, 'mid-grade crystal');
    r.bonus.ctl.fail = true;
    await r.clock.advance(300);
    const pane = paneOf(d);
    assert.equal(textOf(byClass(pane, 'fm-err')[0]!), 'Implant bonuses could not be loaded.');
    const retry = pane.querySelectorAll('button')[0]!;
    assert.equal(textOf(retry), 'Try again');
    r.bonus.ctl.fail = false;
    let go!: () => void; r.bonus.ctl.gate = new Promise<void>((res) => { go = res; });
    retry.click();
    assert.equal(pane.getAttribute('aria-busy'), 'true');
    assert.equal(byClass(pane, 'fm-impwait')[0]!.getAttribute('aria-hidden'), 'true');
    assert.ok(dialog(r)!.contains(r.doc.activeElement as FakeNode), 'the focus is not lost to the page');
    go(); r.bonus.ctl.gate = null; await r.clock.flush();
    assert.equal(byClass(pane, 'fm-impsum').length, 1);
    assert.equal(pane.querySelectorAll('button').length, 0);
  });

  test('a set the fake engine does not model reads "Not in the engine\'s data." per implant', async () => {
    const r = await rig({ bonus: true });
    const d = await open(r);
    type(d, 'mid-grade amulet');
    await r.clock.advance(300);
    assert.match(textOf(paneOf(d)), /Not in the engine's data\./);
  });

  test('in a sheet the dialog is a sheet and the pane stands in the same wrap (stacked by the CSS)', async () => {
    const r = await rig({ bonus: true, width: 400 });
    const d = await open(r);
    assert.ok(d.parentNode!.classNames().includes('is-sheet'));
    assert.equal(byClass(d, 'fm-impwrap').length, 1);
  });

  test('without the bonus service the dialog is as before (no wrap, no pane, not wide)', async () => {
    const r = await rig();
    const d = await open(r);
    assert.equal(byClass(d, 'fm-impwrap').length, 0);
    assert.equal(byClass(d, 'fm-imppane').length, 0);
    assert.equal(d.classNames().includes('is-wide'), false);
  });
});

describe('the float with a pane is placed by the board rule (placeFloat: side once per open, --h, is-up)', () => {
  const proto = FakeNodeClass.prototype as unknown as { getBoundingClientRect(): unknown };
  const real = proto.getBoundingClientRect;
  afterEach(() => { proto.getBoundingClientRect = real; });
  const box = (left: number, top: number, w: number, h: number) => ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h });
  const JUMP = (): unknown[] => [{ jump_clone_id: 111, name: 'Abyss clone', implants: CRYSTAL3(), location_id: 1 }];
  const key = (r: Rig, k: string): void => { (r.doc.activeElement as FakeNode).key(k); };

  test('near the bottom the float opens upwards (is-up); with a pane too tall for either side --h is written, the side is kept when the answer redraws, and the scroll position of the pane survives', async () => {
    const r = await rig({ bonus: true, jump: JUMP() });
    let natural = 300;
    proto.getBoundingClientRect = function (this: FakeNode) {
      if (this === r.root) return box(0, 0, 1280, 800);
      if (this === btn(r)) return box(20, 540, 120, 24);
      if (this.classNames().includes('fm-float')) return box(0, 0, 300, Math.min(natural, Number(this.style.props.get('--h') ?? Infinity)));
      return box(0, 0, 0, 0);
    };
    btn(r).click();
    const float = byClass(r.root, 'fm-float')[0]!;
    assert.equal(float.classNames().includes('is-up'), false, 'the main menu has no pane: placed as a plain menu');
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click();
    await settle();
    // below: 796 - 564 = 232 < 300; above: 540 - 4 = 536 >= 300: upwards
    assert.equal(float.classNames().includes('is-up'), true);
    assert.equal(float.style.props.has('--h'), false);
    natural = 900; await r.clock.advance(300);                                   // the pane arrives and is taller than either side: the larger side (above), --h = 536
    assert.equal(float.classNames().includes('is-up'), true);
    assert.equal(float.style.props.get('--h'), '536');
    natural = 100; key(r, 'ArrowDown'); await r.clock.advance(300);
    assert.equal(float.classNames().includes('is-up'), true, 'the side is kept for the whole open');
    assert.equal(float.style.props.has('--h'), false);
    assert.equal(byClass(r.root, 'fm-float')[0], float, 'one float for the whole open');
  });
});

describe('Opus review of the port (M1, L1 to L4)', () => {
  const JUMP = (): unknown[] => [{ jump_clone_id: 111, name: 'Abyss clone', implants: CRYSTAL3(), location_id: 1 }, { jump_clone_id: 222, name: 'Bulk clone', implants: [crystal('Gamma')] }, { jump_clone_id: 333, name: 'Cargo clone', implants: [] }];
  const ACTIVE = (): number[] => [crystal('Alpha')];
  const key = (r: Rig, k: string): void => { (r.doc.activeElement as FakeNode).key(k); };
  const active = (r: Rig): FakeNode => r.doc.activeElement as FakeNode;
  const openClones = async (r: Rig): Promise<FakeNode> => { btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click(); await settle(); return menu(r); };
  const clonePane = (r: Rig): FakeNode => byClass(r.root, 'fm-imppane')[0]!;
  const slotsIn = (pane: FakeNode): number => byClass(pane, 'fm-implist')[0]?.children.length ?? 0;
  const openSets = async (r: Rig): Promise<FakeNode> => { btn(r).click(); itemsOf(menu(r)).find((n) => textOf(n) === 'Implant sets…')!.click(); await settle(); return dialog(r)!; };
  const setPane = (d: FakeNode): FakeNode => byClass(d, 'fm-imppane')[0]!;

  // ----
  test('M1: Enter on the Retry button of the set pane is the button\'s own: the dialog stays open, the choice stays; the button\'s click reads again', async () => {
    const r = await rig({ bonus: true });
    const d = await openSets(r);
    d.querySelector('input')!.value = 'mid-grade crystal'; d.querySelector('input')!.dispatch('input');
    r.bonus.ctl.fail = true;
    await r.clock.advance(300);
    const retry = setPane(d).querySelectorAll('button')[0]!;
    assert.equal(textOf(retry), 'Try again');
    r.bonus.ctl.fail = false;
    retry.focus();
    const calls = r.bonus.calls.length;
    const before = JSON.stringify(r.choice.current());
    retry.key('Enter');
    retry.key(' ');
    assert.ok(dialog(r), 'the dialog is still open');
    assert.equal(JSON.stringify(r.choice.current()), before, 'nothing was picked');
    assert.equal(r.bonus.calls.length, calls);
    retry.click();                                                                       // what the browser does with Enter on a button
    await r.clock.flush();
    assert.equal(r.bonus.calls.length, calls + 1);
    assert.ok(dialog(r));
    assert.equal(byClass(setPane(d), 'fm-impsum').length, 1);
  });

  // ----
  test('L1: an answer on its way for the row left behind is not drawn inside the 300 ms window (clone list)', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), active: ACTIVE() });
    const hold = holdBy(r.bonus);
    await openClones(r);
    await r.clock.advance(300);                                                           // the active clone is asked for, held
    assert.equal(r.bonus.calls.length, 1);
    key(r, 'ArrowDown');                                                                  // inside the next window
    hold.release(0); await r.clock.flush();
    assert.equal(clonePane(r).getAttribute('aria-busy'), 'true', 'the old answer was not announced');
    assert.equal(byClass(clonePane(r), 'fm-impsum').length, 0);
    await r.clock.advance(300); hold.release(1); await r.clock.flush();
    assert.equal(textOf(clonePane(r).children[0]!), 'Implants of Abyss clone');
    assert.equal(slotsIn(clonePane(r)), 3);
  });
  test('L1: A, B, A inside the windows draws A (no answer of B), and A is read from the cache', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), active: ACTIVE() });
    await openClones(r);
    await r.clock.advance(300);
    key(r, 'ArrowDown'); key(r, 'ArrowUp');
    await r.clock.advance(300);
    assert.equal(textOf(clonePane(r).children[0]!), 'Implants of active clone');
    assert.equal(slotsIn(clonePane(r)), 1);
    assert.equal(clonePane(r).getAttribute('aria-busy'), null);
  });
  test('L1: the same rule in the set search', async () => {
    const r = await rig({ bonus: true });
    const hold = holdBy(r.bonus);
    const d = await openSets(r);
    await r.clock.advance(300);
    assert.equal(r.bonus.calls.length, 1);
    key(r, 'ArrowDown');
    hold.release(0); await r.clock.flush();
    assert.equal(setPane(d).getAttribute('aria-busy'), 'true');
    assert.equal(byClass(setPane(d), 'fm-impsum').length, 0);
    await r.clock.advance(300); hold.release(1); await r.clock.flush();
    assert.equal(setPane(d).getAttribute('aria-busy'), null);
    assert.equal(byClass(setPane(d), 'fm-impsum').length, 1);
  });

  // ---- one test per race guard (the old answer is released last) ----
  test('L2 clone pane, success: the answer of a row left behind never replaces the pane of the active row', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), active: ACTIVE() });
    const hold = holdBy(r.bonus);
    await openClones(r);
    await r.clock.advance(300); key(r, 'ArrowDown'); await r.clock.advance(300);
    assert.equal(r.bonus.calls.length, 2);
    hold.release(1); await r.clock.flush();
    const shown = clonePane(r).textContent;
    assert.equal(slotsIn(clonePane(r)), 3);
    hold.release(0); await r.clock.flush();
    assert.equal(clonePane(r).textContent, shown);
  });
  test('L2 clone pane, failure: the failure of a row left behind never replaces the pane of the active row', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), active: ACTIVE() });
    const hold = holdBy(r.bonus);
    r.bonus.ctl.failWhen = (ids) => ids.length === 1;                                    // the active clone's call fails
    await openClones(r);
    await r.clock.advance(300); key(r, 'ArrowDown'); await r.clock.advance(300);
    hold.release(1); await r.clock.flush();
    const shown = clonePane(r).textContent;
    hold.release(0); await r.clock.flush();
    assert.equal(byClass(clonePane(r), 'fm-err').length, 0);
    assert.equal(clonePane(r).textContent, shown);
  });
  test('L2 set search, success and failure: a set left behind never replaces the pane of the selected set', async () => {
    for (const fail of [false, true]) {
      const r = await rig({ bonus: true });
      const hold = holdBy(r.bonus);
      const d = await openSets(r);
      const names = byRole(d, 'option').map(textOf);
      await r.clock.advance(300);
      const first = r.bonus.calls[0]!.join();
      if (fail) r.bonus.ctl.failWhen = (ids) => ids.join() === first;                  // the answer of the first set is a failure, and arrives last
      key(r, 'ArrowDown'); await r.clock.advance(300);
      assert.equal(r.bonus.calls.length, 2);
      hold.release(1); await r.clock.flush();
      const shown = setPane(d).textContent;
      assert.ok(shown.startsWith(names[1]!), `fail=${fail}: ${shown.slice(0, 60)}`);
      hold.release(0); await r.clock.flush();
      assert.equal(setPane(d).textContent, shown, `fail=${fail}`);
      assert.equal(byClass(setPane(d), 'fm-err').length, 0, `fail=${fail}`);
    }
  });

  // ----
  test('L3: destroy() stops the set search\'s timer and its answers (Dialog.close() does not call onClose)', async () => {
    const r = await rig({ bonus: true });
    await openSets(r);
    assert.equal(r.clock.pending() > 0, true, 'the announce timer is set');
    r.ctl.destroy();
    assert.equal(r.clock.pending(), 0);
    await r.clock.advance(1000);
    assert.equal(r.bonus.calls.length, 0);
  });

  // ----
  test('L4: after a clones-load redraw the focus stands on the same clone, found by its id, when the list came in another order', async () => {
    const r = await rig({ bonus: true, jump: JUMP(), active: ACTIVE() });
    await openClones(r); r.ctl.close();                                                  // the clones are held now
    r.replies[VELA] = { status: 200, body: { jump_clones: [...JUMP()].reverse() } };      // the next read brings them in the other order
    btn(r).click();
    itemsOf(menu(r)).find((n) => textOf(n) === 'Jump clone of Vela Nyx…')!.click();       // the held answer is drawn at once
    key(r, 'ArrowDown');                                                                  // Abyss clone: row 1 of the held list
    assert.match(textOf(active(r)), /^Abyss clone/);
    await settle();                                                                       // the read ends: the list is drawn again, now Cargo, Bulk, Abyss
    assert.deepEqual(itemsOf(menu(r)).slice(1).map((n) => textOf(n).split(' ·')[0]), ['Cargo clone', 'Bulk clone', 'Abyss clone']);
    assert.match(textOf(active(r)), /^Abyss clone/, 'the focus followed the clone, not the index');
    assert.ok(menu(r).contains(active(r)));
  });
});

describe('the declarations of the view (design.test.ts enforces them against the boards)', () => {
  test('ATTRS names aria-live and aria-busy; CLASSES names is-up (placeFloat), the sheet box and the wrap', () => {
    assert.ok('aria-live' in IMPLANTS_ATTRS && 'aria-busy' in IMPLANTS_ATTRS);
    assert.ok(IMPLANTS_ATTRS['role']!.includes('status'));
    for (const c of ['is-up', 'fm-impsheet', 'fm-impwrap', 'fm-imppane']) assert.ok(IMPLANTS_CLASSES.includes(c), c);
  });
});
