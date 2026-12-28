// The hull picture in the ring centre (silhouette by default, game render on request), the module icons in the ring chips and the list rows, and
// one name tip at a time. A real createApp over fake host objects, the editor on the fake DOM (like editor-view.test.ts). Pictures are decorations: the generic star,
// the initials and the accessible names must survive every failure. The real layout (bands, tips, screenshots) is asserted in the host mode `fitmanager`.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, type App, type AppDeps } from '../../src/app/app.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import type { EngineClient } from '../../src/engine/types.js';
import type { Draft, FitBody, LibraryRow, Provenance } from '../../src/logic/model.js';
import { loadHullIndex, pictures, resetHullIndex, type HullIndex } from '../../src/logic/hulls.js';
import { EDITOR_LABELS, mount, type EditorView } from '../../src/pages/editor-view.js';
import { createIdbStore } from '../../src/store/idb.js';
import type { LibraryStore } from '../../src/store/types.js';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { manualClock } from '../clock.js';
import { byClass, byRole, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { fakeCharacters, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, recorder } from '../fakes.js';
import { fakeIdb, installIdbGlobals } from '../fakeidb.js';
import { body, fakeFiles as storeFiles, row } from '../storefixtures.js';

const facts = boardFacts();
beforeEach(() => { resetRecord(); for (const s of Object.values(pictures)) s.clear(); });
afterEach(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const asDoc = (d: unknown): Document => d as Document;
const asEl = (n: unknown): HTMLElement => n as HTMLElement;
const L = EDITOR_LABELS;

const RIFTER = ['[Rifter, Test Rifter]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');

interface Rig {
  app: App; engine: EngineClient; clock: ReturnType<typeof manualClock>; store: () => LibraryStore; copied: string[]; doc: ReturnType<typeof makeDom>['doc']; root: FakeNode;
  view: EditorView | null; picks: number;
}
async function rig(o: { copy?: boolean; storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void }; index?: HullIndex | null | Promise<HullIndex | null>; images?: boolean } = {}): Promise<Rig> {
  installIdbGlobals();
  const clock = manualClock(); const rec = recorder(); const engine = createFakeEngine();
  const idb = fakeIdb(); const sf = storeFiles(); const files = fakeFiles(clock, rec);
  const copied: string[] = []; let n = 0; let opened: LibraryStore | null = null;
  const deps: AppDeps = {
    engine,
    async openStore() { const s = createIdbStore({ idb: idb.factory, files: sf, engine, now: () => new Date(clock.now()).toISOString() }); await s.open(); opened = s; return s; },
    characters: fakeCharacters(undefined, rec), files, storage: fakeStorage(rec), settings: fakeSettings({}, rec), visibility: fakeVisibility('visible'), clock,
    online: () => true, copy: (text) => { copied.push(text); return o.copy !== false; }, now: () => new Date(clock.now()), newId: () => `id-${++n}`,
  };
  const app = createApp(deps);
  await app.start(); await app.settled();
  const { doc, root } = makeDom();
  const r: Rig = { app, engine, clock, store: () => opened!, copied, doc, root, view: null, picks: 0 };
  r.view = mount(asDoc(doc), asEl(root), app, { ...(o.storage === undefined ? {} : { storage: o.storage }), hullIndex: o.index === undefined ? null : o.index, images: { has: () => o.images !== false, request: async () => 'granted' } });
  return r;
}
/** Lets the 50 ms coalescing window pass and every started task finish. */
async function settle(r: Rig): Promise<void> {
  for (let i = 0; i < 3; i++) { await r.clock.advance(60); await r.clock.flush(); }   // an edit started in a flush sets its timer after the advance: go round again
  await r.app.editor()?.settled(); await r.app.settled(); await r.clock.flush();
}
const local = (id: string): Provenance => ({ source: 'local', ref: { kind: 'local', id } });
const community: Provenance = {
  source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f1' }, author: 'Pilot Nim', sourceName: 'EVE Workbench', sourceUrl: 'https://eveworkbench.example/fitting/48213', license: 'CC BY-SA 4.0',
};
async function openFit(r: Rig, eft: string, o: { id?: string; kind?: 'fit' | 'draft'; community?: boolean; badges?: LibraryRow['badges']; mutate?: boolean; extra?: Partial<Draft> } = {}): Promise<LibraryRow> {
  const parsed = (await r.engine.parse(eft)).fits[0]!;
  const id = o.id ?? 'fit-1';
  const h = await r.engine.hash(parsed.fit);
  const fit = structuredClone(parsed.fit);
  if (o.mutate) fit.modules.find((m) => m.group === 'high')!.mutated = true;
  const rw = row({
    id, hash: h.hash, name: parsed.name, kind: o.kind ?? 'fit', hullTypeId: 587,
    ...(o.community ? { root: 'community' as const, ownerKey: 'src:EVE Workbench' } : {}),
    provenance: o.community ? community : local(id), ...(o.badges ? { badges: o.badges } : {}),
  });
  const b: FitBody | Draft = { ...body(id, parsed.name, fit), ...(o.extra ?? {}) } as FitBody;
  await r.store().put([{ row: rw, body: b, owner: null }]);
  await r.app.openRow(rw);
  await settle(r);
  return rw;
}

const q = (r: Rig, cls: string): FakeNode[] => byClass(r.root, cls);
const ICON = /^https:\/\/images\.evetech\.net\/types\/[1-9]\d*\/icon\?size=64$/;
const mem = (): { getItem(k: string): string | null; setItem(k: string, v: string): void; data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); } };
};
const hullImg = (r: Rig): FakeNode | undefined => q(r, 'fm-hull-img')[0];
const modeBtn = (r: Rig, mode: 'silhouette' | 'render'): FakeNode => q(r, 'fm-hull-mode').find((n) => n.getAttribute('data-mode') === mode)!;
const toggle = (r: Rig): FakeNode => modeBtn(r, 'render');
const ringSlots = (r: Rig): FakeNode[] => q(r, 'fm-slot').filter((n) => !n.classList.contains('is-empty'));
const next = (r: Rig): Promise<void> => settle(r);

describe('the hull picture of the ring centre', () => {
  test('the faction silhouette of the fit hull is the default: an img of the plugin hulls folder, not the star, and a toggle that is not pressed', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const img = hullImg(r)!;
    assert.equal(img.getAttribute('src'), 'hulls/587.svg');                 // the Rifter
    assert.ok(img.classList.contains('is-sil'));
    assert.equal(img.getAttribute('alt'), '');
    assert.equal(q(r, 'fm-hullsvg').length, 0, 'no generic star while a silhouette is drawn');
    assert.equal(toggle(r).getAttribute('aria-pressed'), 'false');
    assert.equal(modeBtn(r, 'silhouette').getAttribute('aria-pressed'), 'true');
    assert.equal(toggle(r).textContent, L.hullRender);
    assert.equal(modeBtn(r, 'silhouette').textContent, L.hullSil);
    assert.equal(toggle(r).getAttribute('type'), 'button');
    assert.equal(q(r, 'fm-hull-seg')[0]!.getAttribute('role'), 'group');
    assert.equal(q(r, 'fm-hull-seg')[0]!.getAttribute('aria-label'), L.hullPick);
  });
  test('a silhouette file that is missing (404) leaves the generic star, once, and the view is not rebuilt in a loop', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    hullImg(r)!.dispatch('error', { bubbles: false });
    assert.equal(hullImg(r), undefined);
    assert.equal(q(r, 'fm-hullsvg').length, 1, 'the star');
    assert.ok(pictures.silhouetteDown.has(587));
    assert.ok(toggle(r), 'the toggle stays: the render may still be there');
  });
  test('the toggle shows the game render of the hull (512 px, the image server), saves the choice, and a new view starts with it', async () => {
    const store = mem();
    const r = await rig({ storage: store });
    await openFit(r, RIFTER);
    toggle(r).click();
    const img = hullImg(r)!;
    assert.equal(img.getAttribute('src'), 'https://images.evetech.net/types/587/render?size=512');
    assert.ok(img.classList.contains('is-render'));
    assert.equal(toggle(r).getAttribute('aria-pressed'), 'true');
    assert.equal(store.data.get('fm.hullMode'), 'render');
    const r2 = await rig({ storage: store });
    await openFit(r2, RIFTER);
    assert.ok(hullImg(r2)!.classList.contains('is-render'), 'the saved choice survives a new page');
    modeBtn(r2, 'silhouette').click();
    assert.equal(store.data.get('fm.hullMode'), 'silhouette');
    assert.ok(hullImg(r2)!.classList.contains('is-sil'));
  });
  test('storage that is missing or throws leaves the default and never an error', async () => {
    const r = await rig({ storage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } });
    await openFit(r, RIFTER);
    assert.ok(hullImg(r)!.classList.contains('is-sil'));
    toggle(r).click();                                                      // saving fails quietly, the toggle still works for this page
    assert.ok(hullImg(r)!.classList.contains('is-render'));
  });
  test('a render that fails (offline, grant denied, 404) falls back to the silhouette with a quiet status line, no broken image; the toggle asks again', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    toggle(r).click();
    hullImg(r)!.dispatch('error', { bubbles: false });
    const img = hullImg(r)!;
    assert.ok(img.classList.contains('is-sil'), 'the silhouette is back');
    const note = q(r, 'fm-hull-note')[0]!;
    assert.equal(note.textContent, L.hullRenderDown);
    assert.ok(modeBtn(r, 'render').classList.contains('is-down') && !modeBtn(r, 'silhouette').classList.contains('is-down'), 'the Render part shows it is not available');
    assert.equal(note.getAttribute('role'), null, 'the note is plain text: the announcement is made in the existing status region');
    assert.equal(byRole(r.root, 'status').filter((n) => n.classList.contains('fm-sr-only'))[0]!.textContent, L.hullRenderDown, 'announced in the live region');
    assert.equal(toggle(r).getAttribute('aria-pressed'), 'true', 'the choice stays, the picture is the silhouette');
    modeBtn(r, 'silhouette').click(); toggle(r).click();                      // off, then on again: the render is asked for again
    assert.ok(hullImg(r)!.classList.contains('is-render'));
    assert.equal(q(r, 'fm-hull-note').length, 0);
  });
  test('clicking the pressed Render after a failed render asks again in place; a second failure changes the live text so it is announced again', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    toggle(r).click();
    hullImg(r)!.dispatch('error', { bubbles: false });
    const live = (): string => byRole(r.root, 'status').filter((n) => n.classList.contains('fm-sr-only'))[0]!.textContent;
    const first = live();
    toggle(r).click();                                                         // Render is already pressed: it tries the picture again
    assert.ok(hullImg(r)!.classList.contains('is-render'), 'asked again in place');
    assert.equal(q(r, 'fm-hull-note').length, 0);
    hullImg(r)!.dispatch('error', { bubbles: false });
    assert.notEqual(live(), first, 'the region text changed');
    assert.equal(live().trim(), L.hullRenderDown);
  });
  test('the hull sits in the ring before the slots (they paint above it); the picture switch is inside the ring (it moves with the ring), the stage holds the ring and the overheat bar', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const ring = q(r, 'fm-ring')[0]!;
    const kids = ring.children.map((c) => c.classNames().join(' '));
    assert.ok(kids.findIndex((c) => c.includes('fm-hull ')) < kids.findIndex((c) => c.includes('fm-slot')));
    assert.ok(kids.some((c) => c.includes('fm-hull-pick')), 'the switch is in the ring');
    const stage = q(r, 'fm-stage')[0]!;
    assert.deepEqual(stage.children.map((c) => c.classNames()[0]), ['fm-ring', 'fm-ohbar']);
  });
  test('the focus stays on the picture switch when a failed render rebuilds the view', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    toggle(r).focus();
    toggle(r).click();
    assert.equal(r.doc.activeElement, toggle(r) as unknown, 'on the new render button');
    hullImg(r)!.dispatch('error', { bubbles: false });             // the render fails: the view is rebuilt, the switch is a new element
    assert.equal(r.doc.activeElement, toggle(r) as unknown, 'the focus followed to the rebuilt button');
  });
  test('the hull index (hulls/index.json): a hull with no entry goes straight to the star with no image request; one with an entry gets its faction; an unread index tries the file; while it is read nothing is drawn', async () => {
    const r = await rig({ index: { '587': 'minmatar' } });
    await openFit(r, RIFTER);
    assert.equal(hullImg(r)!.getAttribute('data-faction'), 'minmatar');
    const r2 = await rig({ index: { '11379': 'caldari' } });
    await openFit(r2, RIFTER);
    assert.equal(hullImg(r2), undefined, 'no file for this hull: no request that can only fail');
    assert.equal(q(r2, 'fm-hullsvg').length, 1);
    assert.equal(pictures.silhouetteDown.size, 0);
    let release: (i: HullIndex | null) => void = () => undefined;
    const r3 = await rig({ index: new Promise<HullIndex | null>((done) => { release = done; }) });
    await openFit(r3, RIFTER);
    assert.equal(hullImg(r3), undefined); assert.equal(q(r3, 'fm-hullsvg').length, 0, 'neither a picture nor the star while the index is read');
    release({ '587': 'minmatar' });
    await settle(r3);
    assert.equal(hullImg(r3)!.getAttribute('src'), 'hulls/587.svg');
    const r4 = await rig({ index: null });
    await openFit(r4, RIFTER);
    assert.equal(hullImg(r4)!.getAttribute('src'), 'hulls/587.svg');
    assert.equal(hullImg(r4)!.getAttribute('data-faction'), null);
  });
  test('loadHullIndex reads the index once and keeps only well-formed entries; a failed or odd answer is null', async () => {
    resetHullIndex();
    let calls = 0;
    const ok = async (): Promise<{ ok: boolean; json(): Promise<unknown> }> => { calls++; return { ok: true, json: async () => ({ '587': 'minmatar', 'x': 'caldari', '5': 'Bad Faction', '6': 7 }) }; };
    assert.deepEqual(await loadHullIndex(ok), { '587': 'minmatar' });
    assert.deepEqual(await loadHullIndex(ok), { '587': 'minmatar' });
    assert.equal(calls, 1);
    resetHullIndex();
    assert.equal(await loadHullIndex(async () => ({ ok: false, json: async () => ({}) })), null);
    resetHullIndex();
    assert.equal(await loadHullIndex(async () => { throw new Error('offline'); }), null);
    resetHullIndex();
    assert.equal(await loadHullIndex(async () => ({ ok: true, json: async () => [1, 2] })), null);
    resetHullIndex();
    assert.equal(await loadHullIndex(undefined), null);
    resetHullIndex();
  });
});

describe('module icons in the slot chips', () => {
  test('every fitted ring slot and list row chip has the 64 px icon of its module over the initials; the marker and the accessible name stay', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const slots = ringSlots(r);
    assert.equal(slots.length, 3);
    for (const s of slots) {
      const img = byClass(s, 'fm-mico')[0]!;
      assert.match(img.getAttribute('src')!, ICON);
      assert.equal(img.getAttribute('alt'), '');
      assert.equal(img.getAttribute('referrerpolicy'), 'no-referrer');
      assert.ok(!img.classList.contains('is-pic'), 'invisible until loaded: no layout shift, the initials show meanwhile');
      assert.ok(s.firstChild!.textContent.length >= 1 && s.firstChild!.textContent.length <= 4, 'the marker text is still there');
      assert.ok(s.getAttribute('aria-label')!.length > 3);
    }
    const rows = q(r, 'fm-slr').filter((n) => !n.classList.contains('is-empty'));
    for (const rw of rows) assert.match(byClass(rw, 'fm-mico')[0]!.getAttribute('src')!, ICON);
    assert.equal(rows.filter((n) => byClass(n, 'fm-mico')[0]!.getAttribute('loading') === 'lazy').length, rows.length, 'list rows load lazily');
  });
  test('a loaded icon marks its img and its chip (is-pic); an icon that fails is removed and the initials stay, and it is not asked for again', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const s = ringSlots(r)[0]!;
    const img = byClass(s, 'fm-mico')[0]!;
    const marker = s.firstChild!.textContent, name = s.getAttribute('aria-label');
    img.dispatch('load', { bubbles: false });
    assert.ok(img.classList.contains('is-pic') && s.classList.contains('is-pic'));
    const s1 = ringSlots(r)[1]!;
    const bad = byClass(s1, 'fm-mico')[0]!;
    const badMarker = s1.firstChild!.textContent, badName = s1.getAttribute('aria-label');
    bad.dispatch('error', { bubbles: false });
    assert.equal(byClass(s1, 'fm-mico').length, 0, 'the failed icon is gone');
    assert.ok(!s1.classList.contains('is-pic'));
    assert.equal(s1.firstChild!.textContent, badMarker);
    assert.equal(s1.getAttribute('aria-label'), badName);
    assert.equal(s.firstChild!.textContent, marker);
    assert.equal(s.getAttribute('aria-label'), name);
    assert.equal(pictures.iconDown.size, 1);
    // a rebuilt view: the loaded one shows at once, the failed one is not requested again
    r.view!.destroy();
    const r2 = await rig();
    await openFit(r2, RIFTER);
    const all = ringSlots(r2);
    assert.ok(all.some((x) => byClass(x, 'fm-mico').length === 0), 'a failed module has no img this session');
    assert.ok(all.some((x) => byClass(x, 'fm-mico')[0]?.classList.contains('is-pic') === true), 'a module seen loading shows its icon at once');
  });
  test('a list row chip that fails keeps the initials', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const rw = q(r, 'fm-slr').find((n) => !n.classList.contains('is-empty'))!;
    const chip = byClass(rw, 'fm-sli')[0]!;
    const initials = chip.firstChild!.textContent;
    byClass(chip, 'fm-mico')[0]!.dispatch('error', { bubbles: false });
    assert.equal(byClass(chip, 'fm-mico').length, 0);
    assert.equal(chip.firstChild!.textContent, initials);
    assert.ok(initials.length >= 1);
  });
  test('no host but the image server and the plugin own folder is ever drawn', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    toggle(r).click();
    const srcs = r.root.descendants().filter((n) => n.tagName === 'img').map((n) => n.getAttribute('src')!);
    assert.ok(srcs.length > 6);
    for (const u of srcs) assert.ok(/^hulls\/\d+\.svg$/.test(u) || /^https:\/\/images\.evetech\.net\/types\/\d+\/(icon\?size=64|render\?size=512)$/.test(u), u);
  });
});

describe('one name tip at a time', () => {
  test('hovering or focusing a ring slot shows the tip of that slot only; leaving falls back to the other, then to none', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const [a, b] = ringSlots(r) as [FakeNode, FakeNode];
    const tips = (): number => q(r, 'fm-slot').filter((n) => n.classList.contains('is-tip')).length;
    assert.equal(tips(), 0);
    a.dispatch('mouseenter', { bubbles: false });
    assert.ok(a.classList.contains('is-tip') && tips() === 1);
    b.focus();
    assert.ok(b.classList.contains('is-tip') && !a.classList.contains('is-tip') && tips() === 1, 'the one entered or focused last');
    b.blur();
    assert.ok(a.classList.contains('is-tip') && tips() === 1, 'back to the hovered one');
    a.dispatch('mouseleave', { bubbles: false });
    assert.equal(tips(), 0);
  });
});

describe('the charge box of a slot (owner test 3 U1)', () => {
  const NAKED = ['[Rifter, Naked]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II', '', '', ''].join('\n');
  const chgOf = (n: FakeNode): FakeNode | undefined => byClass(n, 'fm-chg')[0];
  const ringWeapon = (r: Rig): FakeNode => q(r, 'fm-slot').find((n) => /AutoCannon/.test(n.getAttribute('aria-label') ?? ''))!;
  const listWeapon = (r: Rig): FakeNode => q(r, 'fm-slr').find((n) => /AutoCannon/.test(n.textContent))!;
  test('a loaded charge: a solid box on the ring slot with the charge icon inside, the name in the tip and the accessible name', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const slot = ringWeapon(r); const box = chgOf(slot)!;
    assert.deepEqual(box.classNames().filter((c) => c !== 'is-pic'), ['fm-chg']);
    const img = byClass(box, 'fm-mico');
    assert.equal(img.length, 1);
    assert.match(img[0]!.getAttribute('src')!, ICON);
    assert.equal(slot.getAttribute('aria-label'), '200mm AutoCannon II, Barrage S');
    assert.equal(byClass(slot, 'fm-slot-nm')[0]!.textContent, '200mm AutoCannon II, Barrage S', 'the tip names the charge');
    assert.deepEqual(q(r, 'fm-slot').filter((n) => n.classList.contains('is-empty') && chgOf(n) !== undefined), [], 'an empty slot has no box');
  });
  test('images not granted: the box is fill only, no img', async () => {
    const r = await rig({ images: false });
    await openFit(r, RIFTER);
    const box = chgOf(ringWeapon(r))!;
    assert.deepEqual(box.classNames(), ['fm-chg']);
    assert.equal(byClass(box, 'fm-mico').length, 0);
  });
  test('no charge: the dashed box stays .is-none, never with an img', async () => {
    const r = await rig();
    await openFit(r, NAKED);
    const box = chgOf(ringWeapon(r))!;
    assert.deepEqual(box.classNames(), ['fm-chg', 'is-none']);
    assert.equal(byClass(box, 'fm-mico').length, 0);
  });
  test('the list chip carries a fill-only box: loaded, none, and nothing for a module that takes no charge or an empty row', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    const chip = byClass(listWeapon(r), 'fm-sli')[0]!;
    const box = chgOf(chip)!;
    assert.deepEqual(box.classNames(), ['fm-chg']);
    assert.equal(byClass(box, 'fm-mico').length, 0, 'the list never requests the charge icon');
    assert.equal(byClass(chip, 'fm-chg').length, 1);
    const stab = q(r, 'fm-slr').find((n) => /Gyrostabilizer/.test(n.textContent))!;
    assert.equal(chgOf(stab), undefined);
    const empty = q(r, 'fm-slr').find((n) => n.classList.contains('is-empty'))!;
    assert.equal(chgOf(empty), undefined);
    const srcs = q(r, 'fm-mico').map((n) => n.getAttribute('src'));
    assert.ok(srcs.length > 0);
    const none = await rig();
    await openFit(none, NAKED);
    assert.deepEqual(chgOf(byClass(listWeapon(none), 'fm-sli')[0]!)!.classNames(), ['fm-chg', 'is-none']);
  });
  test('a dense ring does not request the charge icon: the box is fill only', async () => {
    const r = await rig();
    const parsed = (await r.engine.parse(RIFTER)).fits[0]!;
    const fit = structuredClone(parsed.fit);
    const weapon = fit.modules.find((m) => m.group === 'high')!;
    for (const g of ['high', 'mid', 'low'] as const) fit.modules.push({ ...weapon, group: g, index: 7 });
    const h = await r.engine.hash(fit);
    const rw = row({ id: 'fit-d', hash: h.hash, name: 'Dense', hullTypeId: 587, provenance: local('fit-d') });
    await r.store().put([{ row: rw, body: body('fit-d', 'Dense', fit), owner: null }]);
    await r.app.openRow(rw); await settle(r);
    assert.equal(q(r, 'fm-ring')[0]!.classList.contains('is-dense'), true, 'the ring is dense');
    const boxes = q(r, 'fm-slot').map((n) => chgOf(n)).filter((n): n is FakeNode => n !== undefined);
    assert.ok(boxes.length >= 4);
    for (const b of boxes) assert.equal(byClass(b, 'fm-mico').length, 0);
  });
});
