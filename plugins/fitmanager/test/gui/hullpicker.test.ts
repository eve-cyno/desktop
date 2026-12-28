// The hull picker behind the Library's New fit and the empty editor's Pick ship.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { byClass, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { mount } from '../../src/pages/shell-view.js';
import { FIT_A, fmRig, offBoards, seedLocal, until, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const dlg = (x: FmRig): FakeNode | undefined => byRole(x.root, 'dialog').find((d) => d.getAttribute('aria-label') === 'Pick a ship');
const newFit = (x: FmRig): FakeNode => byClass(x.root, 'fm-ph')[0]!.querySelector('.fm-acts')!.children.find((b) => b.textContent === 'New fit')!;
const search = (d: FakeNode): FakeNode => d.querySelector('input')!;
const typeIn = (d: FakeNode, v: string): void => { const i = search(d); i.value = v; i.dispatch('input'); };
const groups = (d: FakeNode): string[] => byClass(d, 'fm-sr-g').map((g) => `${g.children[0]!.textContent} ${g.children[1]!.textContent}`);
const nameOf = (o: FakeNode): string => { const nm = byClass(o, 'fm-nm')[0]!; return nm.textContent.slice(0, nm.textContent.length - (nm.querySelector('small')?.textContent.length ?? 0)); };   // the name without its race line
const ships = (d: FakeNode): string[] => byRole(d, 'option').map((o) => `${byClass(o, 'fm-sli')[0]!.textContent} ${nameOf(o)}`);
const startBtn = (d: FakeNode): FakeNode => byClass(d, 'fm-btn').find((b) => b.textContent === 'Start fit')!;
const open = async (x: FmRig): Promise<FakeNode> => { newFit(x).click(); await until(() => dlg(x) !== undefined && byRole(dlg(x)!, 'option').length > 0); return dlg(x)!; };

describe('MN-10 the picker', () => {
  test('New fit is the first button of the Library header and opens "Pick a ship": search, Ships, keys line, Cancel and Start fit (off)', async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    assert.equal(byClass(r.root, 'fm-ph')[0]!.querySelector('.fm-acts')!.children[0]!.textContent, 'New fit');
    const d = await open(r);
    assert.equal(d.getAttribute('aria-modal'), 'true');
    assert.equal(byClass(d, 'fm-dlg-h')[0]!.querySelector('h2')!.textContent, 'Pick a ship');
    assert.equal(search(d).getAttribute('type'), 'search');
    assert.equal(search(d).getAttribute('placeholder'), 'Search ships');
    assert.equal(byClass(d, 'fm-sr-only')[0]!.textContent, 'Search ships');
    assert.equal(byRole(d, 'listbox')[0]!.getAttribute('aria-label'), 'Ships');
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, '↑ ↓ move · Enter starts the fit · Esc closes');
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Cancel', 'Start fit']);
    assert.equal(startBtn(d).hasAttribute('disabled'), true, 'nothing is highlighted yet');
    assert.equal(r.doc.activeElement, search(d), 'the search field has the focus');
  });
  test('ships are grouped by hull class, smaller to larger, each header with its count; a row is the class letters and the ship name', async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    const d = await open(r);
    const g = groups(d);
    assert.deepEqual(g.slice(0, 4).map((x) => x.split(' ')[0]), ['Frigate', 'Cruiser', 'Battlecruiser', 'Battleship'], g.join('|'));
    assert.ok(ships(d).includes('F Rifter') && ships(d).includes('C Caracal') && ships(d).includes('BC Drake') && ships(d).includes('BS Rokh'), ships(d).join('|'));
    const frigates = byRole(d, 'option').filter((o) => byClass(o, 'fm-sli')[0]!.textContent === 'F').length;
    assert.equal(groups(d)[0], `Frigate ${frigates}`);
  });
  test('11: the New fit picker drops a hull with no slot (the Convert lists do too: one filter, pickableHulls) and keeps a normal hull', async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    const d = await open(r);
    assert.ok(!ships(d).some((x) => x.endsWith(' Capsule')), ships(d).join());
    assert.ok(ships(d).includes('F Rifter'), ships(d).join());
  });
  test('a ship row carries the SDE race name in a small element after the name, as the board draws it', async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    const d = await open(r);
    const rowOf = (n: string): FakeNode => byRole(d, 'option').find((o) => nameOf(o) === n)!;
    const nm = byClass(rowOf('Rifter'), 'fm-nm')[0]!;
    assert.equal(nm.textContent, 'RifterMinmatar');
    assert.deepEqual(nm.children.map((c) => [c.tagName, c.textContent]), [['small', 'Minmatar']]);
    assert.equal(byClass(rowOf('Kestrel'), 'fm-nm')[0]!.querySelector('small')!.textContent, 'Caldari');
  });
  test('typing filters by ship name, keeps the groups with a match and highlights the first; the arrows move; Start fit comes on', async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    const d = await open(r);
    typeIn(d, 'RIF');
    assert.deepEqual(ships(d), ['F Rifter']);
    assert.deepEqual(groups(d), ['Frigate 1']);
    const sel = byRole(d, 'option').filter((o) => o.getAttribute('aria-selected') === 'true');
    assert.equal(sel.length, 1); assert.equal(sel[0]!.getAttribute('tabindex'), '0');
    assert.equal(startBtn(d).hasAttribute('disabled'), false);
    typeIn(d, 'r');
    const all = ships(d);
    search(d).key('ArrowDown');
    const names = byRole(d, 'option').map((o) => o.getAttribute('aria-selected') === 'true');
    assert.equal(names.indexOf(true), 1, `moved from the first to the second of ${all.length}`);
    assert.equal(r.doc.activeElement, byRole(d, 'option')[1], 'the highlighted row has the focus');
  });
  test('Enter starts a new empty draft of the highlighted hull in Drafts and opens it in the editor', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await r.step('start');
    const d = await open(r);
    typeIn(d, 'rifter');
    search(d).key('Enter');
    assert.equal(dlg(r), undefined, 'the picker is closed');
    await r.app.editor()!.flush();
    await until(() => r!.app.editorRow() !== null);
    const row = r.app.editorRow()!;
    assert.equal(row.kind, 'draft'); assert.equal(row.hullTypeId, 587); assert.equal(row.root, 'local');
    await r.step('opened');
    assert.equal(byClass(r.root, 'fm-ed-ship')[0]!.textContent, 'Rifter');
    await r.app.editor()!.flush(); await r.step('saved');
    const fresh = await fmRig({ share: r.share, mountShell: false });
    try { const got = await fresh.app.loadFit(row.id); assert.equal(got?.row.kind, 'draft'); assert.equal(got?.body.fit.modules.length, 0); } finally { fresh.done(); }
  });
  test('Start fit starts the highlighted hull too; Cancel and Esc start nothing', async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    let d = await open(r);
    byClass(d, 'fm-btn').find((b) => b.textContent === 'Cancel')!.click();
    assert.equal(dlg(r), undefined); assert.equal(r.app.editorRow(), null);
    d = await open(r); (r.doc.activeElement as FakeNode).key('Escape');
    assert.equal(dlg(r), undefined); assert.equal(r.app.editorRow(), null);
    d = await open(r); typeIn(d, 'slasher'); startBtn(d).click();
    await r.app.editor()!.flush();
    await until(() => r!.app.editorRow() !== null);
    assert.equal(r.app.editorRow()!.hullTypeId, 585);
  });
});

describe('MN-11 nothing matches', () => {
  test("the sentence with the query, a Clear search button, Start fit off; Clear search brings every ship back and the field has the focus", async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    const d = await open(r);
    typeIn(d, 'zzz');
    const msg = byRole(d, 'status')[0]!;
    assert.equal(msg.getAttribute('data-tone'), 'own');
    assert.equal(msg.querySelector('p')!.textContent, "No ships match 'zzz'. Clear the search to see every ship.");
    assert.equal(byRole(d, 'option').length, 0);
    assert.equal(startBtn(d).hasAttribute('disabled'), true);
    byClass(msg, 'fm-btn')[0]!.click();
    assert.equal(byClass(msg, 'fm-btn').length, 1);
    assert.equal(search(d).value, '');
    assert.ok(byRole(d, 'option').length > 5);
    assert.equal(r.doc.activeElement, search(d));
    assert.equal(byRole(d, 'status').length, 0, 'the message is gone');
  });
});

describe('ED-1 Pick ship', () => {
  test('the empty editor says what the spec says and offers Pick ship, which opens the same picker', async () => {
    r = await fmRig({ granted: [], mountShell: false }); await seedLocal(r, FIT_A);   // the shell is mounted after the import: an import in a mounted shell opens the imported fit
    mount(r.doc as never, r.root as never, r.app, { clock: r.clock, copyText: () => true, theme: r.theme }); await r.step('start');
    const empty = r.root.querySelector('.fm-ed .fm-empty')!;
    assert.equal(empty.querySelector('h3')!.textContent, t('fm.ed.lbl.ed1Title'));
    assert.equal(empty.querySelector('p')!.textContent, 'Pick a ship to start, or open a fit from the library.');
    const b = byClass(empty, 'fm-btn')[0]!;
    assert.equal(b.textContent, 'Pick ship');
    b.click(); await until(() => dlg(r!) !== undefined);
    assert.ok(dlg(r)!);
  });
});
