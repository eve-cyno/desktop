// The Also in N list. A click on the badge opens it; Enter shows the row in the tree; Show {n} more loads the next page.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { byClass, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import type { Draft, FitBody, LibraryRow } from '../../src/logic/model.js';
import { t } from '../../src/logic/strings.js';
import { createIdbStore } from '../../src/store/idb.js';
import type { LibraryStore } from '../../src/store/types.js';
import { FIT_A, fmRig, offBoards, row, seedLocal, shared, until, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const pop = (x: FmRig): FakeNode | undefined => byRole(x.root, 'dialog').find((d) => d.classList.contains('fm-also'));
const places = (p: FakeNode): FakeNode[] => byRole(p, 'option');
const badgeOf = (x: FmRig): FakeNode => byClass(x.root, 'fm-bdg').find((b) => /^.?Also in \d/.test(b.textContent))!;

async function rig(extra: (base: { row: LibraryRow; body: FitBody | Draft }, st: LibraryStore) => Array<{ row: LibraryRow; body: FitBody | Draft }>): Promise<LibraryStore> {
  const sh = shared(); let st!: LibraryStore;
  r = await fmRig({ granted: [], share: sh, openStore: async () => { st = createIdbStore({ idb: sh.idb.factory, files: sh.sf, engine: createFakeEngine(), now: () => new Date().toISOString() }); await st.open(); return st; } });
  await seedLocal(r, FIT_A);
  await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
  const row = r.app.tree()!.flatten().flatMap((n) => (n.node?.row ? [n.node.row] : []))[0]!;
  const base = (await r.app.loadFit(row.id))!;
  await st.put(extra(base, st).map((e) => ({ ...e, owner: null })));
  await r.app.ops().createFolder(null, 'Abyss');                // reloads the tree, which now counts the other copies
  await r.step('copies');
  return st;
}
const copy = (b: { row: LibraryRow; body: FitBody | Draft }, id: string, o: Partial<LibraryRow>): { row: LibraryRow; body: FitBody | Draft } =>
  ({ row: { ...b.row, id, hash: `hash-${id}`, ...o }, body: { ...b.body, id } as FitBody });

describe('MN-8 the list', () => {
  test('the badge is a button that opens a dialog: title, hint with Enter, "Other places", one line per place with its path and source badge', async () => {
    await rig((b) => [
      copy(b, 'c-comm', { root: 'community', ownerKey: 'src:EVE Workbench', name: 'Sentry Gila', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f9' }, sourceName: 'EVE Workbench' } }),
      copy(b, 'c-loc', { name: 'Gila abyss', folderId: null, kind: 'draft' }),
    ]);
    const badge = badgeOf(r!);
    assert.equal(badge.tagName, 'button'); assert.equal(badge.getAttribute('aria-haspopup'), 'dialog');
    badge.click(); await until(() => pop(r!) !== undefined);
    const p = pop(r!)!;
    assert.equal(p.getAttribute('aria-label'), 'Also in 2');
    assert.equal(byClass(p, 'fm-also-h')[0]!.textContent.startsWith('Also in 2'), true);
    assert.equal(byClass(p, 'fm-hint')[0]!.textContent, 'The same design is also in these places. Enter selects the row.');
    assert.equal(byClass(p, 'fm-kbd')[0]!.textContent, 'Enter');
    const list = byRole(p, 'listbox')[0]!;
    assert.equal(list.getAttribute('aria-label'), 'Other places');
    const rows = places(p);
    assert.equal(rows.length, 2);
    const text = rows.map((x) => [byClass(x, 'fm-shipn')[0]!.textContent, byClass(x, 'fm-sub')[0]!.textContent, byClass(x, 'fm-bdg')[0]!.textContent]);
    assert.deepEqual(text.sort(), [['Rifter', 'Community › EVE Workbench', '⦾EVE Workbench'], ['Rifter', 'Local › Drafts', '▤Local']].sort());
    assert.equal(rows.filter((x) => x.getAttribute('aria-selected') === 'true').length, 1, 'one highlighted row');
    assert.equal(rows.filter((x) => x.hasAttribute('tabindex')).length, 1, 'one tab stop');
    assert.ok(!rows.some((x) => x.textContent.includes('Alpha Rifter') && byClass(x, 'fm-sub')[0]!.textContent === 'Local › Unfiled'), 'the row itself is not listed');
  });
  test('Escape closes it and gives the focus back to the badge', async () => {
    await rig((b) => [copy(b, 'c1', { name: 'Other', kind: 'draft' })]);
    const badge = badgeOf(r!); badge.click(); await until(() => pop(r!) !== undefined);
    (r!.doc.activeElement as FakeNode).key('Escape');
    assert.equal(pop(r!), undefined);
    assert.equal(r!.doc.activeElement, badge);
  });
  test('Enter selects the row in the tree: the places above it open, the row has the focus, the list is gone', async () => {
    await rig((b) => [copy(b, 'c-draft', { name: 'Drafty', kind: 'draft', folderId: null })]);
    r!.app.collapse('folder:@drafts'); await r!.step('collapsed');
    badgeOf(r!).click(); await until(() => pop(r!) !== undefined);
    (r!.doc.activeElement as FakeNode).key('Enter');
    await until(() => pop(r!) === undefined && (r!.doc.activeElement as FakeNode | null)?.getAttribute?.('aria-level') !== null && r!.app.tree()!.node('folder:@drafts')!.expanded);
    assert.equal(r!.app.tree()!.node('folder:@drafts')!.expanded, true);
    const active = r!.doc.activeElement as FakeNode;
    assert.equal(active.getAttribute('role'), 'treeitem');
    assert.ok(active.textContent.includes('Drafty'), active.textContent);
  });
});

describe('M8 a keyboard path to the list', () => {
  const menuOf = (x: FmRig): FakeNode | undefined => byRole(x.root, 'menu')[0];
  const itemOf = (m: FakeNode, label: string): FakeNode | undefined => byRole(m, 'menuitem').find((b) => b.children[0]!.textContent === label);
  test('the row menu of a row with the badge has "Also in N…", which opens the same list; Enter in it shows the row, all by keys', async () => {
    await rig((b) => [copy(b, 'c-draft', { name: 'Drafty', kind: 'draft', folderId: null })]);
    r!.app.collapse('folder:@drafts'); await r!.step('collapsed');
    const rw = row(r!.root, /Alpha/); rw.focus();
    rw.key('ContextMenu');
    const m = menuOf(r!)!;
    const entry = itemOf(m, 'Also in 1…');
    assert.ok(entry, byRole(m, 'menuitem').map((b) => b.children[0]!.textContent).join('|'));
    assert.equal(entry.getAttribute('aria-disabled'), null);
    entry.click(); await until(() => pop(r!) !== undefined);
    assert.equal(pop(r!)!.getAttribute('aria-label'), 'Also in 1');
    (r!.doc.activeElement as FakeNode).key('Enter');
    await until(() => pop(r!) === undefined && r!.app.tree()!.node('folder:@drafts')!.expanded);
    assert.ok((r!.doc.activeElement as FakeNode).textContent.includes('Drafty'));
  });
  test('a row without the badge has no such entry', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    const rw = row(r.root, /Alpha/); rw.focus(); rw.key('ContextMenu');
    assert.ok(menuOf(r));
    assert.equal(byRole(menuOf(r)!, 'menuitem').some((b) => /^Also in/.test(b.children[0]!.textContent)), false);
  });
});

describe('MN-9 many places', () => {
  test('five rows first, then "Show {n} more"; Enter on it loads the next page and the row goes with the last place', async () => {
    await rig((b) => Array.from({ length: 60 }, (_, i) => copy(b, `m${String(i).padStart(2, '0')}`, { name: `Copy ${i}`, kind: 'draft', folderId: null })));
    badgeOf(r!).click(); await until(() => pop(r!) !== undefined);
    let p = pop(r!)!;
    assert.equal(p.getAttribute('aria-label'), 'Also in 60');
    assert.equal(places(p).length, 6, 'five places and the more row');
    const more = places(p).at(-1)!;
    assert.ok(more.classList.contains('is-more'));
    assert.equal(more.textContent, 'Show 55 more');
    more.click(); await until(() => places(pop(r!)!).length === 56);
    p = pop(r!)!;
    assert.equal(places(p).at(-1)!.textContent, 'Show 5 more', '50 more were loaded, five are left');
    places(p).at(-1)!.click(); await until(() => places(pop(r!)!).length === 60);
    assert.equal(places(pop(r!)!).some((x) => x.classList.contains('is-more')), false);
  });
});
