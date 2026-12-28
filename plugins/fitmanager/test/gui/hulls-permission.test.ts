// Optional image server: no evetech img until the origin is granted. Rig copied from hull-icons.test.ts.
// the hull picture in the ring centre (silhouette by default, game render on request), the module icons in the ring chips and the list rows, and
// one name tip at a time. A real createApp over fake host objects, the editor on the fake DOM (like editor-view.test.ts). Pictures are decorations: the generic star,
// the initials and the accessible names must survive every failure. The real layout (bands, tips, screenshots) is asserted in the host mode `fitmanager`.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, type App, type AppDeps } from '../../src/app/app.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import type { EngineClient } from '../../src/engine/types.js';
import type { Draft, FitBody, LibraryRow, Provenance } from '../../src/logic/model.js';
import { loadHullIndex, pictures, resetHullIndex, type HullIndex } from '../../src/logic/hulls.js';
import { EDITOR_LABELS, mount, type EditorView, type ImageGate } from '../../src/pages/editor-view.js';
import { createIdbStore } from '../../src/store/idb.js';
import type { LibraryStore } from '../../src/store/types.js';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { S } from '../../src/logic/strings.js';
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
async function rig(o: { gate?: ImageGate; copy?: boolean; storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void }; index?: HullIndex | null | Promise<HullIndex | null> } = {}): Promise<Rig> {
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
  r.view = mount(asDoc(doc), asEl(root), app, { ...(o.storage === undefined ? {} : { storage: o.storage }), hullIndex: o.index === undefined ? null : o.index, ...(o.gate === undefined ? {} : { images: o.gate }) });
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
const mem = (): { getItem(k: string): string | null; setItem(k: string, v: string): void; data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); } };
};
const hullImg = (r: Rig): FakeNode | undefined => q(r, 'fm-hull-img')[0];
const modeBtn = (r: Rig, mode: 'silhouette' | 'render'): FakeNode => q(r, 'fm-hull-mode').find((n) => n.getAttribute('data-mode') === mode)!;
const srcs = (r: Rig): string[] => {
  const out: string[] = [];
  const walk = (n: FakeNode): void => { const s = n.getAttribute?.('src'); if (typeof s === 'string') out.push(s); for (const c of n.children) walk(c); };
  walk(r.root);
  return out;
};
const gateOf = (granted: boolean, answer: 'granted' | 'declined' | 'throw' | 'hold' = 'declined') => {
  let release: (a: 'granted' | 'declined') => void = () => undefined;
  const g = { granted, requests: 0, release: (a: 'granted' | 'declined') => release(a), has: () => g.granted, request: (): Promise<'granted' | 'declined'> => {
    g.requests++;
    if (answer === 'hold') return new Promise((res) => { release = res; });
    if (answer === 'throw') return Promise.reject(new Error('rate_limited'));
    if (answer === 'granted') g.granted = true;
    return Promise.resolve(answer);
  } };
  return g;
};
const evetech = (r: Rig): string[] => srcs(r).filter((s) => s.includes('evetech'));
const tab = (r: Rig, name: string): FakeNode => byClass(r.root, 'fm-tab').find((n) => n.textContent === name)!;
const rebuild = (r: Rig): void => { tab(r, L.list).click(); tab(r, L.ring).click(); };
const NOTE = S['fm.ed.lbl.imagesNeedAllow'];

describe('the image server is optional (T2.9)', () => {
  test('declined: no img with the evetech origin anywhere (hull, chips, list rows); the silhouette stays', async () => {
    const g = gateOf(false);
    const r = await rig({ gate: g });
    await openFit(r, RIFTER);
    assert.deepEqual(evetech(r), []);
    assert.equal(hullImg(r)!.getAttribute('src'), 'hulls/587.svg');
    assert.equal(g.requests, 0, 'nothing is asked without a click');
    assert.equal(q(r, 'fm-hull-note').length, 0);
  });
  test('declined with a saved Render choice: still no evetech img, the silhouette is drawn', async () => {
    const store = mem(); store.data.set('fm.hullMode', 'render');
    const r = await rig({ gate: gateOf(false), storage: store });
    await openFit(r, RIFTER);
    assert.deepEqual(evetech(r), []);
    assert.ok(hullImg(r)!.classList.contains('is-sil'));
  });
  test('Render pressed: one request in that click; declined leaves the silhouette, the choice is not kept, and a note names the image server and Settings > Privacy', async () => {
    const g = gateOf(false, 'declined'); const store = mem();
    const r = await rig({ gate: g, storage: store });
    await openFit(r, RIFTER);
    modeBtn(r, 'render').click();
    assert.equal(g.requests, 1, 'asked synchronously inside the click');
    await settle(r);
    assert.deepEqual(evetech(r), []);
    assert.ok(hullImg(r)!.classList.contains('is-sil'));
    assert.equal(q(r, 'fm-hull-note')[0]!.textContent, NOTE);
    assert.ok(NOTE.includes('images.evetech.net') && NOTE.includes('Settings > Privacy'));
    assert.equal(store.data.get('fm.hullMode'), 'silhouette', 'what was stored before the click is back');
    modeBtn(r, 'render').click();
    assert.equal(g.requests, 2, 'one request per click');
  });
  test('a refused request (error) is handled as declined: silhouette and note, no throw', async () => {
    const g = gateOf(false, 'throw');
    const r = await rig({ gate: g });
    await openFit(r, RIFTER);
    modeBtn(r, 'render').click();
    await settle(r);
    assert.deepEqual(evetech(r), []);
    assert.equal(q(r, 'fm-hull-note')[0]!.textContent, NOTE);
  });
  test('Render pressed and granted without a restart: the render shows and the choice is saved', async () => {
    const g = gateOf(false, 'granted'); const store = mem();
    const r = await rig({ gate: g, storage: store });
    await openFit(r, RIFTER);
    modeBtn(r, 'render').click();
    await settle(r);
    assert.equal(hullImg(r)!.getAttribute('src'), 'https://images.evetech.net/types/587/render?size=512');
    assert.equal(store.data.get('fm.hullMode'), 'render');
    assert.equal(q(r, 'fm-hull-note').length, 0);
  });
  test('no gate given: closed (no evetech img), the editor default', async () => {
    const r = await rig();
    await openFit(r, RIFTER);
    assert.deepEqual(evetech(r), []);
  });
  test('the list view draws no evetech icon while declined', async () => {
    const r = await rig({ gate: gateOf(false) });
    await openFit(r, RIFTER);
    tab(r, L.list).click();
    assert.deepEqual(evetech(r), []);
  });
  test('M1: clicks while a request is open make no second request', async () => {
    const g = gateOf(false, 'hold');
    const r = await rig({ gate: g });
    await openFit(r, RIFTER);
    modeBtn(r, 'render').click(); modeBtn(r, 'render').click(); modeBtn(r, 'render').click();
    assert.equal(g.requests, 1);
    g.release('declined'); await settle(r);
    modeBtn(r, 'render').click();
    assert.equal(g.requests, 2, 'a new click after the answer asks again');
  });
  test('M1: declined puts back the value stored before the click, whichever it was', async () => {
    for (const prior of ['silhouette', 'render'] as const) {
      const store = mem(); store.data.set('fm.hullMode', prior);
      const r = await rig({ gate: gateOf(false), storage: store });
      await openFit(r, RIFTER);
      modeBtn(r, 'render').click();
      await settle(r);
      assert.equal(store.data.get('fm.hullMode'), prior, prior);
    }
  });
  test('L5: Silhouette clears the note', async () => {
    const r = await rig({ gate: gateOf(false) });
    await openFit(r, RIFTER);
    modeBtn(r, 'render').click(); await settle(r);
    assert.equal(q(r, 'fm-hull-note').length, 1);
    modeBtn(r, 'silhouette').click();
    assert.equal(q(r, 'fm-hull-note').length, 0);
  });
  test('L3: the saved-mode gate alone: closed at start with Render saved, opened later without a restart, a rebuild still shows the silhouette', async () => {
    const store = mem(); store.data.set('fm.hullMode', 'render');
    const g = gateOf(false);
    const r = await rig({ gate: g, storage: store });
    await openFit(r, RIFTER);
    g.granted = true; rebuild(r);
    assert.ok(hullImg(r)!.classList.contains('is-sil'), 'the mode was fixed at mount');
  });
  test('L3: the draw gate alone: open at start with Render saved, closed later, a rebuild draws no render', async () => {
    const store = mem(); store.data.set('fm.hullMode', 'render');
    const g = gateOf(true);
    const r = await rig({ gate: g, storage: store });
    await openFit(r, RIFTER);
    assert.ok(hullImg(r)!.classList.contains('is-render'));
    g.granted = false; rebuild(r);
    assert.deepEqual(evetech(r).filter((s) => s.includes('render')), []);
  });
  test('L3: the icon gate alone: icons drawn while open, none after a close and a rebuild', async () => {
    const g = gateOf(true);
    const r = await rig({ gate: g });
    await openFit(r, RIFTER);
    assert.ok(evetech(r).some((s) => s.includes('icon')));
    g.granted = false; rebuild(r);
    assert.deepEqual(evetech(r), []);
  });
  test('granted: renders and module icons as today, and Render makes no request', async () => {
    const g = gateOf(true);
    const r = await rig({ gate: g });
    await openFit(r, RIFTER);
    assert.ok(evetech(r).some((s) => s.includes('icon?size=64')), 'module icons');
    modeBtn(r, 'render').click();
    assert.equal(hullImg(r)!.getAttribute('src'), 'https://images.evetech.net/types/587/render?size=512');
    assert.equal(g.requests, 0);
  });
});
