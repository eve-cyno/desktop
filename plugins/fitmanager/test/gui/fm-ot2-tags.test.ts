// Tags on the real shell and app: an in-game fit shows the tag row and keeps its tags in the ESI overlay
// without a draft; a community fit says it takes no tags; a draft says where it is saved and has Show in library. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../../src/engine/fake.js';
import { t } from '../../src/logic/strings.js';
import { createIdbStore } from '../../src/store/idb.js';
import type { LibraryStore } from '../../src/store/types.js';
import { boardFacts } from '../boards.js';
import { byClass, byName, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import { CHARS, esiOk } from '../fakes.js';
import { FIT_A, btn, esiFitting, fmRig, offBoards, seedLocal, shared, type, type FmRig } from '../rig.js';
import type { Draft, FitBody, LibraryRow } from '../../src/logic/model.js';
import { collectionEntry, communityEntry, localEntry } from '../storefixtures.js';

const facts = boardFacts();
beforeEach(() => resetRecord());
after(() => { assert.deepEqual(offBoards(facts), []); });
afterEach(() => { r?.done(); r = null; });
let r: FmRig | null = null;
let store: LibraryStore | null = null;

async function start(): Promise<FmRig> {
  const sh = shared();
  const x = await fmRig({
    share: sh, esi: 'none', granted: CHARS,
    async openStore() { const s = createIdbStore({ idb: sh.idb.factory, files: sh.sf, engine: createFakeEngine(), now: () => new Date(Date.now()).toISOString() }); await s.open(); store = s; return s; },
  });
  return x;
}
const sub = (x: FmRig): FakeNode[] => byClass(x.root, 'fm-ed-sub');
const tagList = (x: FmRig): FakeNode[] => byRole(x.root, 'list').filter((n) => n.getAttribute('aria-label') === t('fm.mn.6.label'));
const chips = (x: FmRig): string[] => byClass(x.root, 'fm-chip').map((n) => n.children[0]!.textContent);
const A = CHARS[0]!;
const drafts = async (): Promise<number> => (await store!.rows({ root: 'local', limit: 100 })).rows.filter((x) => x.kind === 'draft').length;

/** The entry with a fit the fake engine resolves (the fixtures' type ids are not in its table). */
async function real<E extends { row: LibraryRow; body: FitBody | Draft }>(x: FmRig, e: E): Promise<E> {
  const p = (await x.engine.parse(FIT_A)).fits[0]!;
  const h = await x.engine.hash(p.fit);
  return { ...e, row: { ...e.row, hash: h.hash, hullTypeId: p.fit.hullTypeId }, body: { ...e.body, fit: structuredClone(p.fit) } };
}

describe('owner test 2, item 7: tags and drafts', () => {
  test('d1: an in-game fit shows the tag row; adding a tag writes the ESI overlay, makes no draft, and survives a refresh', async () => {
    r = await start();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, FIT_A)]));
    await r.app.refreshCharacter(A.id); await r.step('read');
    const ig = (await store!.rows({ root: 'characters', limit: 10 })).rows[0]!;
    await r.app.openRow(ig); await r.step('opened');
    assert.equal(r.app.editor()!.doc()!.readOnly, true);
    assert.equal(tagList(r).length, 1, 'the tag row is there for an in-game fit');
    assert.equal(byClass(r.root, 'fm-tag-add').length, 1);
    const input = byClass(r.root, 'fm-tag-add')[0]!.children[2]!;
    input.focus(); type(input, 'pve'); input.key('Enter'); await r.step('tag added');
    // Catches: setTags making a Local draft of the in-game fit (the numbers are the game's), or the tag never reaching the overlay.
    assert.equal(await drafts(), 0);
    assert.equal(r.app.editor()!.doc()!.source, 'esi');
    assert.deepEqual(chips(r), ['pve']);
    const ov = (await store!.overlays.list()).filter((o) => o.key.startsWith(`esi/${A.id}/`));
    assert.deepEqual(ov.map((o) => o.tags), [['pve']]);
    assert.deepEqual((await store!.rows({ root: 'characters', limit: 10 })).rows[0]!.tags, ['pve']);
    // Catches: the next read from the game putting the tags back to none.
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, FIT_A)], { lastModified: r.clock.now() + 1000 }));
    await r.clock.advance(10 * 60_000); await r.app.refreshCharacter(A.id); await r.step('refreshed');
    assert.deepEqual((await store!.rows({ root: 'characters', limit: 10 })).rows[0]!.tags, ['pve']);
    byName(r.root, t('fm.mn.6.remove', { tag: 'pve' }), 'button')[0]!.click(); await r.step('removed');
    assert.deepEqual((await store!.overlays.list()).filter((o) => o.key.startsWith(`esi/${A.id}/`)).map((o) => o.tags), [[]]);
    assert.equal(await drafts(), 0);
  });

  test('d2: a community fit says it takes no tags and has no tag row', async () => {
    r = await start(); await seedLocal(r, FIT_A);            // a library with a fit: an empty one draws the start page, not the editor
    const e = await real(r, communityEntry('cf-1')); await store!.put([e]); await r.app.openRow(e.row); await r.step('opened');
    assert.equal(tagList(r).length, 0);
    const note = sub(r).find((n) => n.textContent === t('fm.ed.13.notags'))!;
    assert.ok(note, sub(r).map((n) => n.textContent).join(' | '));
    assert.equal(note.children[0]!.classNames().includes('fm-muted'), true);
  });

  test('review 6: an alliance fit says the same: the note names alliance fits too', async () => {
    r = await start(); await seedLocal(r, FIT_A);
    const e = await real(r, collectionEntry('c-al', 1, { root: 'alliance' })); await store!.put([e]); await r.app.openRow(e.row); await r.step('opened');
    // Catches: a note that says "Corporation and community fits" over an alliance fit.
    const note = sub(r).find((n) => n.textContent === t('fm.ed.13.notags'))!;
    assert.ok(note, sub(r).map((n) => n.textContent).join(' | '));
    assert.ok(note.textContent.startsWith('Corporation, alliance and community fits take no tags'));
    assert.equal(tagList(r).length, 0);
  });

  test('review 1: three tags typed on an in-game fit while the first write is still running are all kept', async () => {
    r = await start();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, FIT_A)]));
    await r.app.refreshCharacter(A.id); await r.step('read');
    const ig = (await store!.rows({ root: 'characters', limit: 10 })).rows[0]!;
    await r.app.openRow(ig); await r.step('opened');
    const real = store!.put.bind(store!);
    const gates: Array<() => void> = []; let calls = 0;
    store!.put = async (entries) => { const n = calls++; if (n < 2) await new Promise<void>((res) => { gates[n] = res; }); return real(entries); };       // the first two writes end when the test says
    const add = async (tag: string, label: string): Promise<void> => { const input = byClass(r!.root, 'fm-tag-add')[0]!.children[2]!; input.focus(); type(input, tag); input.key('Enter'); await r!.step(label); };
    await add('pve', 'pve'); await add('abyss', 'abyss');
    gates[0]!(); await r.step('first write ends');                  // the second write is now the one running
    await add('t5', 't5');
    gates[1]!(); await r.app.settled(); await r.step('settled');
    // Catches: the end of the first write putting its older list [pve] back in the editor, so t5 was added to [pve] and abyss was lost.
    assert.deepEqual(chips(r), ['pve', 'abyss', 't5']);
    assert.deepEqual((await store!.rows({ root: 'characters', limit: 10 })).rows[0]!.tags, ['pve', 'abyss', 't5']);
    assert.deepEqual((await store!.overlays.list()).filter((o) => o.key.startsWith(`esi/${A.id}/`)).map((o) => o.tags), [['pve', 'abyss', 't5']]);
  });

  test('review 1: a failed tag write shows the save failure instead of an unhandled rejection', async () => {
    r = await start();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, FIT_A)]));
    await r.app.refreshCharacter(A.id); await r.step('read');
    const ig = (await store!.rows({ root: 'characters', limit: 10 })).rows[0]!;
    await r.app.openRow(ig); await r.step('opened');
    store!.put = async () => { throw new Error('disk full'); };
    const input = byClass(r.root, 'fm-tag-add')[0]!.children[2]!; input.focus(); type(input, 'pve'); input.key('Enter'); await r.step('tag');
    await r.app.settled(); await r.step('failed');
    assert.ok(byClass(r.root, 'fm-toast').some((n) => n.textContent.includes(t('fm.sr.11.saveFailed'))), byClass(r.root, 'fm-toast').map((n) => n.textContent).join('|'));
  });

  test('d3: a draft says where it is saved and Show in library selects it in the tree', async () => {
    r = await start(); await seedLocal(r, FIT_A);            // a library with a fit: an empty one draws the start page, not the editor
    const e = await real(r, localEntry('Shield Gila v3', { kind: 'draft' }));
    await store!.put([e]);
    await r.app.openRow(e.row); await r.step('opened');
    const line = sub(r).find((n) => byClass(n, 'fm-saved').length > 0)!;
    assert.equal(byClass(line, 'fm-saved')[0]!.textContent, 'Draft · saved on its own in Local');
    assert.equal(tagList(r).length, 1, 'a draft keeps its tag row');
    const show = btn(line, t('fm.ed.12.show'));
    assert.deepEqual(show.classNames().filter((c) => c !== ''), ['fm-btn', 'is-sm']);
    const selected = (): FakeNode[] => byRole(r!.root, 'treeitem').filter((n) => n.getAttribute('aria-selected') === 'true' || n.classNames().includes('is-sel'));
    // Catches: a button that does nothing (the draft opened from outside the tree is not shown in it until the button is used).
    assert.equal(selected().some((n) => n.textContent.includes('Shield Gila v3')), false, 'not in the tree before the button');
    show.click(); await r.step('revealed');
    const sel = selected();
    assert.ok(sel.some((n) => n.textContent.includes('Shield Gila v3')), `selected: ${sel.map((n) => n.textContent).join(' | ')}`);
  });
});
