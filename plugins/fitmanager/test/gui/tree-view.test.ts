// The library tree pane on the fake DOM. The view runs over a stub of the app view-model whose tree is the real
// tree model over a small fake store; the app wiring itself is tested in app.test.ts. Every test ends with the boards check in `after`.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Collection, CountMap, Folder, LibraryRow, Root } from '../../src/logic/model.js';
import { t } from '../../src/logic/strings.js';
import { SUPPORT_URL } from '../../src/logic/sources.js';
import { DRAFTS_ID, UNFILED_ID, createSelection, createTreeModel, type TreeModel } from '../../src/logic/tree.js';
import type { CharState } from '../../src/adapters/esi.js';
import { BOARD_TEXT, mount, type TreeApp, type TreeHooks } from '../../src/pages/tree-view.js';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, byName, byRole, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { row } from '../storefixtures.js';

const facts = boardFacts();
beforeEach(() => resetRecord());
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const NOW = new Date(Date.UTC(2026, 10, 4));
const ref = (id: string) => ({ kind: 'local' as const, id });
const lr = (id: string, o: Partial<LibraryRow> = {}): LibraryRow => row({ id, hash: `h-${id}`, name: id, provenance: { source: 'local', ref: ref(id) }, ...o });
const esiRow = (c: number, n: number, o: Partial<LibraryRow> = {}): LibraryRow => lr(`esi-${c}-${n}`, { root: 'characters', ownerKey: `char:${c}`, provenance: { source: 'esi', ref: { kind: 'esi', characterId: c, fittingId: n } }, ...o });
const collRow = (cid: string, n: number, doctrine?: string, o: Partial<LibraryRow> = {}): LibraryRow => lr(`col-${cid}-${n}`, {
  root: 'corporation', ownerKey: `coll:${cid}`, hullName: 'Gila', hullClass: 'Cruiser',
  provenance: { source: 'file', ref: { kind: 'file', collectionId: cid, block: n }, ...(doctrine ? { doctrine } : {}) }, ...o,
});
const srcRow = (name: string, n: number, o: Partial<LibraryRow> = {}): LibraryRow => lr(`src-${name}-${n}`, {
  root: 'community', ownerKey: `src:${name}`,
  provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: `${name}-${n}` }, sourceName: name, author: 'Pilot Nim', sourceUrl: 'https://example.invalid/f/1', license: 'CC BY-SA 4.0' }, ...o,
});

type Q = Parameters<Parameters<typeof createTreeModel>[0]['store']['rows']>[0];
function store(all: LibraryRow[], collections: Collection[] = [], folders: Folder[] = [], dupes: Record<string, number> = {}) {
  const select = (q: Q): LibraryRow[] => all.filter((r) => {
    if (q.root !== undefined && r.root !== q.root) return false;
    if (q.ownerKey !== undefined && r.ownerKey !== q.ownerKey) return false;
    if (q.collectionId !== undefined && !(r.provenance.ref.kind === 'file' && r.provenance.ref.collectionId === q.collectionId)) return false;
    if (q.folderId === DRAFTS_ID) return r.kind === 'draft';
    if (q.folderId === UNFILED_ID) return r.root === 'local' && r.kind === 'fit' && r.folderId === null;
    if (q.folderId !== undefined && r.folderId !== q.folderId) return false;
    return true;
  });
  const counts = (): CountMap => {
    const c: CountMap = { root: { characters: 0, corporation: 0, alliance: 0, community: 0, local: 0 }, owner: {}, collection: {}, doctrine: {}, folder: {} };
    for (const r of all) {
      c.root[r.root as Root]++;
      if (r.root !== 'local') c.owner[r.ownerKey] = (c.owner[r.ownerKey] ?? 0) + 1;
      if (r.provenance.ref.kind === 'file') c.collection[r.provenance.ref.collectionId] = (c.collection[r.provenance.ref.collectionId] ?? 0) + 1;
      if (r.root === 'local') { const k = r.kind === 'draft' ? DRAFTS_ID : r.folderId ?? UNFILED_ID; c.folder[k] = (c.folder[k] ?? 0) + 1; }
    }
    return c;
  };
  return {
    async rows(q: Q) {
      const sel = select(q); const start = q.cursor === undefined ? 0 : Number(q.cursor);
      return { rows: sel.slice(start, start + q.limit), ...(start + q.limit < sel.length ? { cursor: String(start + q.limit) } : {}), total: sel.length };
    },
    counts: async () => counts(),
    collections: { list: async () => collections, get: async () => null, put: async () => {}, remove: async () => {} },
    folders: { list: async () => folders, get: async () => null, put: async () => {}, remove: async () => {} },
    designCounts: async (keys: string[]) => new Map(keys.map((k) => [k, dupes[k] ?? 1])),
  };
}

interface Rig {
  root: FakeNode; host: FakeNode; doc: ReturnType<typeof makeDom>['doc']; model: TreeModel; app: TreeApp; calls: string[]; st: { library: { kind: string; text: string }; characters: { kind: string; text: string | null; list: Array<{ id: number; name: string; state: CharState }> }; picks: string[] };
  settle(): Promise<void>; view: { destroy(): void }; hooks: string[];
}
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

async function rig(all: LibraryRow[], o: {
  chars?: Array<{ id: number; name: string }> | null; states?: Record<number, CharState>; collections?: Collection[]; folders?: Folder[]; dupes?: Record<string, number>;
  library?: 'opening' | 'ready'; hooks?: TreeHooks; noModel?: boolean; pageSize?: number; recheck?: unknown;
} = {}): Promise<Rig> {
  const { doc, root } = makeDom();
  const host = root;
  const chars = o.chars === undefined ? [] : o.chars;
  const model = createTreeModel({ store: store(all, o.collections, o.folders, o.dupes) as never, characters: chars, now: () => NOW, ...(o.pageSize ? { pageSize: o.pageSize } : {}) });
  await model.init();
  const sel = createSelection();
  const calls: string[] = []; const hooks: string[] = []; const subs = new Set<() => void>();
  const st = {
    library: { kind: o.library ?? 'ready', text: t('fm.lb.2.sr') },
    characters: { kind: chars === null ? 'notGranted' : chars.length === 0 ? 'none' : 'list', text: chars === null ? t('fm.lb.3') : chars.length === 0 ? t('fm.lb.4') : null,
      list: (chars ?? []).map((c) => ({ id: c.id, name: c.name, state: o.states?.[c.id] ?? ({ kind: 'notRead' } as CharState) })) },
    picks: [] as string[],
  };
  const emit = (): void => { for (const f of [...subs]) f(); };
  const app = {
    state: () => ({ ...st, picks: sel.picks() }) as never,
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    tree: () => (o.noModel ? null : model),
    async expand(key: string) { calls.push(`expand ${key}`); await model.expand(key); emit(); },
    collapse(key: string) { calls.push(`collapse ${key}`); model.collapse(key); emit(); },
    togglePick(id: string) { const r = sel.toggle(id); calls.push(`pick ${id}`); emit(); return { picks: r.picks, message: r.message }; },
    clearPicks() { sel.clear(); calls.push('clearPicks'); emit(); },
    pickMany(ids: readonly string[]) { sel.addMany(ids); calls.push(`pickMany ${ids.join(',')}`); emit(); },
    async openRow(r: LibraryRow) { calls.push(`open ${r.id}`); },
    async refreshAll() { calls.push('refreshAll'); },
    async refreshCharacter(id: number) { calls.push(`refresh ${id}`); },
    reauthorise(id: number) { calls.push(`reauth ${id}`); },
    runCommand(id: string) { calls.push(`command ${id}`); },
    async recheckCommunity(id: string) { calls.push(`recheck ${id}`); return o.recheck ?? { kind: 'listed' }; },
    async useTheirs(id: string) { calls.push(`useTheirs ${id}`); return { kind: 'missing' } as never; },
    async keepMine(id: string) { calls.push(`keepMine ${id}`); return { kind: 'missing' } as never; },
    async keepBoth(id: string) { calls.push(`keepBoth ${id}`); return { kind: 'missing' } as never; },
  } as unknown as TreeApp;
  const h: TreeHooks = {
    onAlsoIn: (r) => { hooks.push(`alsoIn ${r.id}`); }, onLibraryMenu: () => { hooks.push('libraryMenu'); }, onRowMenu: (r) => { hooks.push(`rowMenu ${r.id}`); },
    onDelete: (rs) => { hooks.push(`delete ${rs.map((r) => r.id).join(',')}`); }, onReimport: (id) => { hooks.push(`reimport ${id}`); }, now: () => 0, ...o.hooks,
  };
  const view = mount(doc as unknown as Document, host as unknown as Element, app, h);
  return { root, host, doc, model, app, calls, st, settle: async () => { await tick(); await tick(); }, view, hooks };
}

const items = (r: Rig): FakeNode[] => byRole(r.root, 'treeitem');
const nm = (n: FakeNode): string => byClass(n, 'fm-nm')[0]?.textContent ?? '';
const names = (r: Rig): string[] => items(r).map(nm);
const item = (r: Rig, label: string | RegExp): FakeNode => {
  const m = items(r).filter((n) => (typeof label === 'string' ? nm(n) === label : label.test(nm(n))));
  assert.equal(m.length, 1, `${String(label)} found ${m.length}`);
  return m[0]!;
};
const expand = async (r: Rig, key: string): Promise<void> => { await r.app.expand(key); await r.settle(); };
/** The text of a badge or chip without its icon. */
const bt = (n: FakeNode): string => n.textContent.slice(n.children[0]?.textContent.length ?? 0);
const exp = (n: FakeNode): string | null => n.getAttribute('aria-expanded');
const ALICE = { id: 1, name: 'Vela Nyx' };

describe('roots and node kinds (10.2)', () => {
  test('five roots with counts, kinds and levels; one tree with aria-multiselectable', async () => {
    const r = await rig([esiRow(1, 1), lr('a')], { chars: [ALICE] });
    const tree = byRole(r.root, 'tree')[0]!;
    assert.equal(tree.getAttribute('aria-multiselectable'), 'true');
    assert.equal(tree.getAttribute('aria-label'), BOARD_TEXT.pane);
    assert.deepEqual(names(r), [t('fm.tr.characters'), t('fm.tr.corporation'), t('fm.tr.alliance'), t('fm.tr.community'), t('fm.tr.local')]);
    for (const n of items(r)) { assert.equal(n.getAttribute('data-kind'), 'root'); assert.equal(n.getAttribute('aria-level'), '1'); assert.equal(exp(n), 'false'); }
    assert.equal(byClass(items(r)[0]!, 'fm-cnt')[0]!.textContent, '1');
    assert.equal(r.root.querySelectorAll('img').length, 0);
    r.view.destroy();
  });

  test('UX-F-07: the owner node reads "1 fitting" for one fit', async () => {
    const r = await rig([esiRow(1, 1, { hullClass: 'Cruiser' })], { chars: [ALICE] });
    await expand(r, 'root:characters');
    assert.equal(item(r, 'Vela Nyx · 1 fitting').getAttribute('data-kind'), 'owner');
  });

  test('owner node: initials in fm-face, "name · n fittings", then hull class groups and fit rows with ship name', async () => {
    const r = await rig([esiRow(1, 1, { name: 'Shield Gila v3', hullName: 'Gila', hullClass: 'Cruiser' }), esiRow(1, 2, { hullName: 'Vexor', hullClass: 'Cruiser' }), esiRow(1, 3, { hullClass: 'Battleship' })], { chars: [ALICE] });
    await expand(r, 'root:characters');
    const owner = item(r, t('fm.lb.9', { name: 'Vela Nyx', count: 3 }));
    assert.equal(owner.getAttribute('data-kind'), 'owner');
    assert.equal(byClass(owner, 'fm-face')[0]!.textContent, 'VN');
    assert.equal(byClass(owner, 'fm-face')[0]!.getAttribute('aria-hidden'), 'true');
    await expand(r, 'owner:char:1');
    const groups = items(r).filter((n) => n.getAttribute('data-kind') === 'group');
    assert.deepEqual(groups.map(nm), ['Battleship', 'Cruiser']);
    await expand(r, 'grp:owner:char:1:Cruiser');
    const fit = item(r, /Shield Gila v3/);
    assert.equal(nm(fit), 'Gila · Shield Gila v3');
    assert.equal(byClass(fit, 'fm-shipn')[0]!.textContent, 'Gila');
    assert.equal(fit.getAttribute('aria-level'), '4');
    assert.equal(fit.getAttribute('aria-checked'), 'false');
    assert.equal(fit.getAttribute('aria-expanded'), null);
    r.view.destroy();
  });

  test('fit names are text: markup and bidi controls in a name are not interpreted', async () => {
    const r = await rig([lr('x', { name: 'Evil‮<img src=x onerror=1>', hullName: '' })]);
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    const fit = items(r).find((n) => n.getAttribute('aria-checked') !== null)!;
    assert.equal(nm(fit), 'Evil<img src=x onerror=1>');
    assert.equal(byClass(fit, 'fm-nm')[0]!.getAttribute('dir'), 'auto');
    assert.equal(r.root.querySelectorAll('img').length, 0);
    r.view.destroy();
  });

  test('collection with Imported and Not live, doctrines, then fits; community sources and the search action; local folders', async () => {
    const col: Collection = { id: 'c1', root: 'corporation', label: 'Kestrel Works doctrines', importedAt: '2026-10-28T10:00:00.000Z', doctrines: ['Shield Gila'] };
    const r = await rig([collRow('c1', 1, 'Shield Gila'), collRow('c1', 2, 'Shield Gila'), srcRow('EVE Workbench', 1), lr('d', { kind: 'draft' })], {
      collections: [col], folders: [{ id: 'f1', parentId: null, name: 'Abyss' }],
    });
    await expand(r, 'root:corporation'); await expand(r, 'coll:c1'); await expand(r, 'doc:coll:c1:Shield Gila');
    const c = item(r, 'Kestrel Works doctrines');
    assert.equal(c.getAttribute('data-kind'), 'collection');
    assert.deepEqual(byClass(c, 'fm-bdg').map(bt), [t('fm.bd.imported', { date: '28 Oct' }), t('fm.bd.notLive')]);
    assert.equal(item(r, 'Shield Gila').getAttribute('data-kind'), 'doctrine');
    await expand(r, 'root:community');
    assert.equal(item(r, 'EVE Workbench').getAttribute('data-kind'), 'source');
    const act = items(r).find((n) => n.getAttribute('data-kind') === 'action')!;
    assert.match(act.textContent, new RegExp(BOARD_TEXT.searchCommunity));
    assert.equal(act.getAttribute('aria-expanded'), null);
    act.key('Enter'); act.dispatch('click');
    assert.ok(r.calls.includes('command fm.search'));
    await expand(r, 'root:local');
    assert.deepEqual(items(r).filter((n) => n.getAttribute('data-kind') === 'folder').map(nm), [t('fm.tr.drafts'), 'Abyss', t('fm.tr.unfiled')]);
    r.view.destroy();
  });

  test('badges: Does not fit (bad tone), Also in N, Draft (own), Base changed (warn), No longer listed', async () => {
    const d = lr('draft1', { kind: 'draft', designKey: 'dk1', badges: [{ kind: 'baseChanged', text: t('fm.bd.baseChanged') }] });
    const g = lr('gone', { root: 'community', ownerKey: 'src:Hub', designKey: 'dk2', badges: [{ kind: 'noLongerListed', text: t('fm.bd.noLongerListed') }],
      provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'g' }, sourceName: 'Hub', author: 'A' } });
    const r = await rig([d, g, lr('plain', { designKey: 'dk3' })], { dupes: { dk3: 3 } });
    r.model.setDoesNotFit('plain', true);
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`); await expand(r, `folder:${DRAFTS_ID}`); await expand(r, 'root:community'); await expand(r, 'src:Hub');
    const bdg = (id: string): FakeNode[] => byClass(items(r).find((n) => nm(n).endsWith(id))!, 'fm-bdg');
    assert.deepEqual(bdg('plain').map((b) => [bt(b), b.getAttribute('data-tone')]), [[t('fm.bd.doesNotFit'), 'bad'], [t('fm.bd.alsoIn', { n: 2 }), null]]);
    assert.deepEqual(bdg('draft1').map((b) => [bt(b), b.getAttribute('data-tone')]), [[t('fm.bd.draft'), 'own'], [t('fm.bd.baseChanged'), 'warn']]);
    r.model.setCannotFly('plain', true); await expand(r, 'root:local');
    assert.ok(bdg('plain').some((b) => bt(b) === t('fm.bd.cannotFly') && b.getAttribute('data-tone') === 'warn'), 'Cannot fly is amber in the tree, as in the strip');
    assert.deepEqual(bdg('gone').map(bt), [t('fm.bd.noLongerListed')]);
    r.view.destroy();
  });

  test('"Also in N" hands the row to the hook; nothing else is drawn', async () => {
    const r = await rig([lr('plain', { designKey: 'dk3' })], { dupes: { dk3: 3 } });
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    const b = byClass(r.root, 'fm-bdg').find((x) => bt(x) === t('fm.bd.alsoIn', { n: 2 }))!;
    b.dispatch('click');
    assert.deepEqual(r.hooks, ['alsoIn plain']);
    assert.deepEqual(r.calls.filter((c) => c.startsWith('open')), []);
    r.view.destroy();
  });
});

describe('library and character states (LB-2 to LB-9)', () => {
  test('LB-2: loading shows the status once, counts as an ellipsis and skeleton rows', async () => {
    const r = await rig([], { library: 'opening', noModel: true });
    // The loading status is said once. The persistent sr status of Deselect all (a div.fm-sr-only[role=status] beside the list) is there too, empty.
    const all = byRole(r.root, 'status');
    const said = all.filter((n) => n.textContent !== '');
    assert.equal(said.length, 1);
    assert.equal(said[0]!.textContent, t('fm.lb.2.sr'));
    assert.equal(all.length, 2);
    assert.deepEqual(byClass(r.root, 'fm-cnt').map((c) => c.textContent), Array(5).fill(t('fm.lb.2.count')));
    assert.equal(byClass(r.root, 'fm-skel').length, 7);
    r.view.destroy();
  });

  test('LB-3 characters not granted and LB-4 none: a message on the My characters root', async () => {
    for (const [chars, id, tone] of [[null, 'fm.lb.3', 'warn'], [[], 'fm.lb.4', 'own']] as const) {
      const r = await rig([lr('a')], { chars: chars as never });
      const root = items(r)[0]!;
      const msg = byClass(root, 'fm-msg')[0]!;
      assert.equal(msg.getAttribute('data-tone'), tone);
      assert.equal(msg.getAttribute('role'), 'status');
      assert.equal(msg.textContent, t(id));
      assert.ok(root.classNames().includes('has-note'));
      assert.equal(byClass(items(r)[4]!, 'fm-msg').length, 0);
      r.view.destroy();
    }
  });

  const BOB = { id: 2, name: 'Orsa Kell' }; const ILSE = { id: 3, name: 'Ilse Varro' }; const KAI = { id: 4, name: 'Kaito Brenn' }; const TAM = { id: 5, name: 'Tamsin Rho' };
  const states: Record<number, CharState> = {
    1: { kind: 'busy', chip: 'fm.chip.esiBusy', id: 'fm.lb.6', text: t('fm.lb.6', { time: '14:02', seconds: 40 }), asOf: 1, retryAt: 9 },
    2: { kind: 'reauth', chip: 'fm.chip.reauth', id: 'fm.lb.5', text: t('fm.lb.5') },
    3: { kind: 'error', chip: 'fm.chip.notRead', status: 403, id: 'fm.lb.7', text: t('fm.lb.7', { status: 403, time: '13:58' }), asOf: 1 },
    4: { kind: 'error', chip: 'fm.chip.notRead', status: 404, id: 'fm.lb.7.nolast', text: t('fm.lb.7.nolast', { status: 404 }) },
    5: { kind: 'zero', id: 'fm.lb.8', text: t('fm.lb.8'), asOf: 1 },
  };
  test('UX-F-04: a reauth character row has a Re-authorise button', async () => {
    const r = await rig([esiRow(1, 1)], { chars: [ALICE, BOB, ILSE, KAI, TAM], states });
    await expand(r, 'root:characters');
    const note = byClass(item(r, /Orsa Kell/), 'fm-note')[0]!;
    const acts = byClass(note, 'fm-acts')[0]!;
    const btns = byName(acts, t('fm.lb.5.act'), 'button');
    assert.equal(btns.length, 1);
    assert.equal(t('fm.lb.5.act'), 'Re-authorise');
    btns[0]!.click();
    assert.deepEqual(r.calls.filter((c) => c.startsWith('reauth') || c.startsWith('refresh')), ['reauth 2']);
  });

  test('LB-5 to LB-8: the chip names the state, the note says what to do, Retry reads again; the last good list stays', async () => {
    const r = await rig([esiRow(1, 1, { name: 'Shield' }), esiRow(2, 1), esiRow(3, 1)], { chars: [ALICE, BOB, ILSE, KAI, TAM], states });
    await expand(r, 'root:characters');
    const chip = (label: string): FakeNode => byClass(item(r, new RegExp(label)), 'fm-chip')[0]!;
    const note = (label: string): FakeNode => byClass(item(r, new RegExp(label)), 'fm-note')[0]!;
    assert.deepEqual(['!' + bt(chip('Orsa Kell')), chip('Orsa Kell').getAttribute('data-tone')], ['!' + t('fm.chip.reauth'), 'warn']);
    assert.equal(note('Orsa Kell').textContent, t('fm.lb.5') + t('fm.lb.5.act'));
    assert.deepEqual(['⧗' + bt(chip('Vela Nyx')), chip('Vela Nyx').getAttribute('data-tone')], ['⧗' + t('fm.chip.esiBusy'), 'warn']);
    assert.match(note('Vela Nyx').textContent, new RegExp(t('fm.lb.6', { time: '14:02', seconds: 40 })));
    assert.equal(chip('Ilse Varro').getAttribute('data-tone'), 'bad');
    assert.match(note('Ilse Varro').textContent, /ESI 403/);
    assert.equal(note('Kaito Brenn').textContent.replace(t('fm.lb.7.act.retry'), ''), t('fm.lb.7.nolast', { status: 404 }));
    assert.equal(nm(item(r, /Kaito Brenn/)), 'Kaito Brenn');                              // no last good list: the name only
    assert.equal(note('Tamsin Rho').textContent, t('fm.lb.8'));
    assert.equal(byClass(item(r, /Tamsin Rho/), 'fm-chip').length, 0);
    byName(note('Vela Nyx'), t('fm.lb.6.act.retry'), 'button')[0]!.click();
    byName(note('Ilse Varro'), t('fm.lb.7.act.retry'), 'button')[0]!.click();
    assert.deepEqual(r.calls.filter((c) => c.startsWith('refresh')), ['refresh 1', 'refresh 3']);
    await expand(r, 'owner:char:3');
    assert.ok(names(r).includes('Frigate'));                                   // the last good list is readable
    r.view.destroy();
  });

  test('LB-9: focusing a read character shows its as-of detail with Refresh', async () => {
    const live: CharState = { kind: 'live', id: 'fm.lb.9', text: 'x', asOf: Date.UTC(2026, 10, 4, 14, 2) };
    const r = await rig([esiRow(1, 1)], { chars: [ALICE], states: { 1: live } });
    await expand(r, 'root:characters');
    const owner = item(r, /Vela Nyx/);
    owner.focus();
    const tip = byClass(item(r, /Vela Nyx/), 'fm-tip')[0]!;
    assert.equal(tip.getAttribute('role'), 'tooltip');
    assert.match(tip.textContent, new RegExp(t('fm.lb.9.tip', { time: '14:02' })));
    byName(tip, t('fm.lb.9.act.refresh'), 'button')[0]!.click();
    assert.deepEqual(r.calls.filter((c) => c.startsWith('refresh')), ['refresh 1']);
    r.view.destroy();
  });
});

describe('details LB-11 to LB-14', () => {
  test('LB-11 on a collection, LB-12 on a community row, LB-13 on a draft with its three choices, LB-14 on a delisted fit', async () => {
    const col: Collection = { id: 'c1', root: 'corporation', label: 'Corp', importedAt: '2026-10-28T10:00:00.000Z', doctrines: [] };
    const all = [collRow('c1', 1), srcRow('Hub', 1, { name: 'Sentry' }), lr('bc', { kind: 'draft', badges: [{ kind: 'baseChanged', text: 'x' }] }),
      srcRow('Hub', 2, { name: 'Cheap', badges: [{ kind: 'noLongerListed', text: 'x' }] })];
    const r = await rig(all, { collections: [col], hooks: { onCopyLink: (u) => { r2.push(u); } } });
    const r2: string[] = [];
    await expand(r, 'root:corporation'); await expand(r, 'root:community'); await expand(r, 'src:Hub'); await expand(r, 'root:local'); await expand(r, `folder:${DRAFTS_ID}`);
    item(r, 'Corp').focus();
    let tip = byClass(item(r, 'Corp'), 'fm-tip')[0]!;
    assert.match(tip.textContent, new RegExp(t('fm.lb.11.tip').slice(0, 30)));
    byName(tip, t('fm.lb.11.act.reimport'), 'button')[0]!.click();
    assert.deepEqual(r.hooks, ['reimport c1']);
    const sentry = item(r, /Sentry/);
    assert.equal(byClass(sentry, 'fm-note')[0]!.textContent.startsWith(t('fm.lb.12', { source: 'Hub', author: 'Pilot Nim' })), true);
    sentry.focus();
    tip = byClass(item(r, /Sentry/), 'fm-tip')[0]!;
    assert.equal(byClass(tip, 'fm-url')[0]!.textContent, t('fm.lb.12.tip', { url: 'https://example.invalid/f/1', license: 'CC BY-SA 4.0' }));
    assert.equal(r.root.querySelectorAll('a').length, 0);
    byName(tip, t('fm.lb.12.act.copyLink'), 'button')[0]!.click();
    assert.deepEqual(r2, ['https://example.invalid/f/1']);
    item(r, /^Rifter · bc$/).focus();
    tip = byClass(item(r, /^Rifter · bc$/), 'fm-tip')[0]!;
    assert.match(tip.textContent, new RegExp(t('fm.lb.13')));
    for (const [act, call] of [['useTheirs', 'useTheirs'], ['keepMine', 'keepMine'], ['keepBoth', 'keepBoth']] as const) byName(tip, t(`fm.lb.13.act.${act}`), 'button')[0]!.click(), assert.ok(r.calls.includes(`${call} bc`));
    item(r, /Cheap/).focus();
    assert.ok(byClass(item(r, /Cheap/), 'fm-tip').some((x) => x.textContent === t('fm.lb.14', { source: 'Hub' })));
    r.view.destroy();
  });

  test('CREDITS: LB-12 note and LB-14 tip name the source by its display name; no key says Community', async () => {
    const wb = (n: number, o: Partial<LibraryRow> = {}): LibraryRow => srcRow('workbench', n, o);
    const bare = srcRow('x', 3, { name: 'Bare', badges: [{ kind: 'noLongerListed', text: 'x' }], provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'x-3' } } });
    const r = await rig([wb(1, { name: 'Sentry' }), wb(2, { name: 'Cheap', badges: [{ kind: 'noLongerListed', text: 'x' }] }), bare]);
    await expand(r, 'root:community'); await expand(r, 'src:workbench'); await expand(r, 'src:x');
    assert.equal(byClass(item(r, /Sentry/), 'fm-note')[0]!.textContent.startsWith('From EVE Workbench · by Pilot Nim'), true);
    item(r, /Cheap/).focus();
    assert.ok(byClass(item(r, /Cheap/), 'fm-tip').some((x) => x.textContent === 'EVE Workbench no longer lists this fit. Your copy stays.'));
    item(r, /Bare/).focus();
    assert.ok(byClass(item(r, /Bare/), 'fm-tip').some((x) => x.textContent === 'Community no longer lists this fit. Your copy stays.'));
    r.view.destroy();
  });

  test('LB-13: a failed or missing result is told through onNotice; a done result says nothing', async () => {
    const notes: string[] = [];
    const r = await rig([lr('bc', { kind: 'draft', badges: [{ kind: 'baseChanged', text: 'x' }] })], { hooks: { onNotice: (x) => { notes.push(x); } } });
    await expand(r, 'root:local'); await expand(r, `folder:${DRAFTS_ID}`);
    item(r, /^Rifter · bc$/).focus();
    const tip = byClass(item(r, /^Rifter · bc$/), 'fm-tip')[0]!;
    const results: Array<{ kind: string }> = [{ kind: 'missing' }, { kind: 'failed' }, { kind: 'done' }];
    for (const [i, name] of (['useTheirs', 'keepMine', 'keepBoth'] as const).entries()) {
      (r.app as unknown as Record<string, unknown>)[name] = async () => results[i];
      byName(tip, t(`fm.lb.13.act.${name}` as const), 'button')[0]!.click(); await r.settle();
    }
    assert.deepEqual(notes, [t('fm.lb.13.missing'), t('fm.lb.13.fail')]);
  });

  test('a tip shows for the focused row only', async () => {
    const r = await rig([srcRow('Hub', 1, { name: 'A' }), srcRow('Hub', 2, { name: 'B' })]);
    await expand(r, 'root:community'); await expand(r, 'src:Hub');
    item(r, /· A$/).focus();
    assert.equal(byClass(r.root, 'fm-tip').length, 1);
    item(r, /· B$/).focus();
    assert.equal(byClass(r.root, 'fm-tip').length, 1);
    assert.equal(byClass(item(r, /· B$/), 'fm-tip').length, 1);
    r.view.destroy();
  });
});

describe('CREDITS: support note in the LB-12 details', () => {
  const LIT = {
    workbench: 'EVE Workbench shares its fit library for free. Support it: https://eveworkbench.com/support-us \u00b7 EVE-Cyno is not affiliated with EVE Workbench.',
    abysstracker: 'Abyss Tracker is run by the EVE Workbench team. Support it: https://eveworkbench.com/support-us \u00b7 EVE-Cyno is not affiliated with them.',
  } as const;
  async function open(name: string, copied: string[], withHook = true): Promise<{ r: Rig; tip: FakeNode }> {
    const r = await rig([srcRow(name, 1, { name: 'Sentry' })], withHook ? { hooks: { onCopyLink: (u) => { copied.push(u); } } } : {});
    await expand(r, 'root:community'); await expand(r, `src:${name}`);
    item(r, /Sentry/).focus();
    return { r, tip: byClass(item(r, /Sentry/), 'fm-tip')[0]! };
  }
  for (const key of ['workbench', 'abysstracker'] as const) {
    test(`${key}: a second fm-acts holds the note, the URL and the Copy support link button`, async () => {
      const copied: string[] = [];
      const { r, tip } = await open(key, copied);
      const acts = byClass(tip, 'fm-acts');
      assert.equal(acts.length, 2);
      const line = acts[1]!.querySelectorAll('span')[0]!;
      assert.equal(line.textContent, `${t(`fm.cr.${key}`)} ${SUPPORT_URL} \u00b7 ${t(`fm.cr.${key}.tail`)}`);
      assert.equal(line.textContent, LIT[key]);
      assert.equal(byClass(line, 'fm-url')[0]!.textContent, SUPPORT_URL);
      const b = byName(acts[1]!, 'Copy support link', 'button');
      assert.equal(b.length, 1);
      byName(tip, t('fm.lb.12.act.copyLink'), 'button')[0]!.click();
      b[0]!.click();
      assert.deepEqual(copied, ['https://example.invalid/f/1', 'https://eveworkbench.com/support-us']);
      assert.equal(r.root.querySelectorAll('a').length, 0);
      r.view.destroy();
    });
  }
  test('the LB-12 row note is unchanged', async () => {
    const { r } = await open('workbench', []);
    assert.equal(byClass(item(r, /Sentry/), 'fm-note')[0]!.textContent.startsWith(t('fm.lb.12', { source: 'EVE Workbench', author: 'Pilot Nim' })), true);
    r.view.destroy();
  });
  test('hidden for Hub, Fixture Workbench and when the rig has no onCopyLink', async () => {
    for (const [name, hook] of [['Hub', true], ['Fixture Workbench', true], ['workbench', false]] as const) {
      const { r, tip } = await open(name, [], hook);
      assert.equal(byClass(tip, 'fm-acts').length, 1, name);
      assert.equal(byName(tip, 'Copy support link', 'button').length, 0, name);
      r.view.destroy();
    }
  });
  test('a local row with sourceName workbench and no sourceUrl gets no tip', async () => {
    const l = lr('loc', { provenance: { source: 'local', ref: ref('loc'), sourceName: 'workbench' } });
    const r = await rig([l]);
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    item(r, /loc/).focus();
    assert.equal(byClass(r.root, 'fm-tip').length, 0);
    r.view.destroy();
  });
});

describe('keyboard (19)', () => {
  async function kb(): Promise<Rig> {
    const r = await rig([esiRow(1, 1, { name: 'Alpha', hullName: 'Gila' }), esiRow(1, 2, { name: 'Beta', hullName: 'Gila' }), lr('loc')], { chars: [ALICE], states: { 1: { kind: 'live', text: 't', asOf: 1 } } });
    await expand(r, 'root:characters'); await expand(r, 'owner:char:1'); await expand(r, 'grp:owner:char:1:Frigate');
    return r;
  }
  const tabs = (r: Rig): string[] => items(r).filter((n) => n.getAttribute('tabindex') === '0').map(nm);

  test('exactly one row has tabindex 0 (roving) and it carries aria-selected', async () => {
    const r = await kb();
    assert.deepEqual(tabs(r), [t('fm.tr.characters')]);
    assert.equal(items(r).filter((n) => n.getAttribute('tabindex') === '-1').length, items(r).length - 1);
    items(r)[0]!.focus();
    items(r)[0]!.key('ArrowDown');
    assert.equal(tabs(r).length, 1);
    assert.match(tabs(r)[0]!, /Vela Nyx/);
    assert.equal(r.doc.activeElement, items(r)[1]);
    assert.equal(items(r)[1]!.getAttribute('aria-selected'), 'true');
    r.view.destroy();
  });

  test('ArrowDown, ArrowUp, Home and End move focus; the key is handled (default prevented)', async () => {
    const r = await kb();
    items(r)[0]!.focus();
    assert.equal(items(r)[0]!.key('ArrowDown').defaultPrevented, true);
    items(r)[1]!.key('ArrowDown');
    assert.equal(r.doc.activeElement, items(r)[2]);
    (r.doc.activeElement as FakeNode).key('ArrowUp');
    assert.equal(r.doc.activeElement, items(r)[1]);
    (r.doc.activeElement as FakeNode).key('End');
    assert.equal(r.doc.activeElement, items(r).at(-1));
    (r.doc.activeElement as FakeNode).key('Home');
    assert.equal(r.doc.activeElement, items(r)[0]);
    r.view.destroy();
  });

  test('ArrowRight expands then enters the first child; ArrowLeft collapses then goes to the parent', async () => {
    const r = await kb();
    const corp = item(r, t('fm.tr.corporation'));
    corp.focus();
    corp.key('ArrowRight'); await r.settle();
    assert.ok(r.calls.includes('expand root:corporation'));
    const owner = item(r, /Vela Nyx/);
    owner.focus();
    assert.equal(exp(owner), 'true');
    owner.key('ArrowRight');
    assert.match(nm(r.doc.activeElement as FakeNode), /Frigate/);
    (r.doc.activeElement as FakeNode).key('ArrowLeft');
    assert.equal(r.calls.includes('collapse grp:owner:char:1:Frigate'), true);
    (r.doc.activeElement as FakeNode).key('ArrowLeft');
    assert.match(nm(r.doc.activeElement as FakeNode), /Vela Nyx/);
    (r.doc.activeElement as FakeNode).key('ArrowLeft');
    assert.ok(r.calls.includes('collapse owner:char:1'));
    r.view.destroy();
  });

  test('Enter opens a fit; on a node it toggles; Space checks only fit rows and Escape clears', async () => {
    const r = await kb();
    const fit = item(r, /Alpha/);
    fit.focus();
    fit.key('Enter');
    assert.deepEqual(r.calls.filter((c) => c.startsWith('open')), ['open esi-1-1']);
    fit.key(' ');
    assert.equal(item(r, /Alpha/).getAttribute('aria-checked'), 'true');
    assert.equal(r.doc.activeElement, item(r, /Alpha/));
    item(r, /Beta/).focus(); item(r, /Beta/).key(' ');
    assert.deepEqual(r.st.picks, []);
    assert.equal(r.app.state().picks.length, 2);
    item(r, /Beta/).key('Escape');
    assert.ok(r.calls.includes('clearPicks'));
    assert.equal(item(r, /Alpha/).getAttribute('aria-checked'), 'false');
    const owner = item(r, /Vela Nyx/);
    owner.focus(); owner.key(' ');
    assert.equal(r.calls.filter((c) => c.startsWith('pick')).length, 2);
    owner.key('Enter');
    assert.ok(r.calls.includes('collapse owner:char:1'));
    r.view.destroy();
  });

  test('Space past four picks keeps them all (no cap); the model decides, the view shows aria-checked', async () => {
    const all = Array.from({ length: 5 }, (_, i) => lr(`f${i}`, { name: `Fit${i}` }));
    const r = await rig(all);
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    for (let i = 0; i < 5; i++) { const f = item(r, new RegExp(`Fit${i}`)); f.focus(); f.key(' '); }
    assert.deepEqual(items(r).filter((n) => n.getAttribute('aria-checked') === 'true').map(nm), ['Rifter · Fit0', 'Rifter · Fit1', 'Rifter · Fit2', 'Rifter · Fit3', 'Rifter · Fit4']);
    r.view.destroy();
  });

  test('* expands the siblings of the focused row', async () => {
    const r = await rig([esiRow(1, 1)], { chars: [ALICE] });
    const root = items(r)[0]!;
    root.focus(); root.key('*'); await r.settle();
    assert.deepEqual(r.calls.filter((c) => c.startsWith('expand')), ['expand root:characters', 'expand root:corporation', 'expand root:alliance', 'expand root:community', 'expand root:local']);
    assert.deepEqual(items(r).filter((n) => n.getAttribute('aria-level') === '1').map(exp), Array(5).fill('true'));
    r.view.destroy();
  });

  test('type-ahead runs over the model: a letter jumps to the next label, more letters refine, a pause resets', async () => {
    let clock = 0;
    const r = await rig([lr('a')], { hooks: { now: () => clock } });
    const root = items(r)[0]!;
    root.focus();
    root.key('c'); assert.equal(nm(r.doc.activeElement as FakeNode), t('fm.tr.corporation'));
    (r.doc.activeElement as FakeNode).key('o'); assert.equal(nm(r.doc.activeElement as FakeNode), t('fm.tr.corporation'));
    (r.doc.activeElement as FakeNode).key('m'); assert.equal(nm(r.doc.activeElement as FakeNode), t('fm.tr.community'));
    clock = 5000;
    (r.doc.activeElement as FakeNode).key('l'); assert.equal(nm(r.doc.activeElement as FakeNode), t('fm.tr.local'));
    assert.equal((r.doc.activeElement as FakeNode).key('c', { ctrlKey: true }).defaultPrevented, false);
    r.view.destroy();
  });

  test('a key on a button inside a detail is left to the button; Escape returns to the row', async () => {
    const col: Collection = { id: 'c1', root: 'corporation', label: 'Corp', importedAt: '2026-10-28T10:00:00.000Z', doctrines: [] };
    const r = await rig([collRow('c1', 1)], { collections: [col] });
    await expand(r, 'root:corporation');
    const c = item(r, 'Corp'); c.focus();
    const b = byName(c, t('fm.lb.11.act.reimport'), 'button')[0]!;
    assert.equal(b.getAttribute('tabindex'), '-1');
    b.focus();
    assert.equal(b.key('Enter').defaultPrevented, false);
    assert.equal(b.key('ArrowDown').defaultPrevented, false);
    b.key('Escape');
    assert.equal(r.doc.activeElement, item(r, 'Corp'));
    r.view.destroy();
  });

  test('ContextMenu hands the row to the menu hook', async () => {
    const r = await kb();
    const fit = item(r, /Alpha/); fit.focus(); fit.key('ContextMenu');
    assert.deepEqual(r.hooks, ['rowMenu esi-1-1']);
    r.view.destroy();
  });

  test('the focused row stays the same element across a re-render (focus is never lost)', async () => {
    const r = await kb();
    const fit = item(r, /Alpha/); fit.focus();
    fit.key(' ');
    await r.settle();
    assert.equal(r.doc.activeElement, item(r, /Alpha/));
    assert.equal(item(r, /Alpha/), fit);
    r.view.destroy();
  });
});

/** Scrolls the fake: the box has no layout, so the list's top is what a browser would report (content offset minus scrollTop). */
function scrollTo(r: Rig, px: number, offset: number): void {
  const scroll = byClass(r.root, 'fm-scroll')[0]!;
  scroll.clientHeight = 330; scroll.scrollTop = px;
  const list = byClass(r.root, 'fm-vlist')[0];
  if (list) (list as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () => ({ top: offset - px, left: 0, right: 0, bottom: 0, x: 0, y: 0, width: 0, height: 0 });
  scroll.dispatch('scroll');
}

describe('the windowed list (plan 6)', () => {
  const many = (n: number): LibraryRow[] => Array.from({ length: n }, (_, i) => collRow('big', i, undefined, { name: `Fit ${String(i).padStart(5, '0')}` }));
  const bigCol: Collection = { id: 'big', root: 'corporation', label: 'Big', importedAt: '2026-10-28T10:00:00.000Z', doctrines: [] };

  test('20,000 rows: about 40 row elements, a spacer of count x row height, setsize and posinset from the counts, --i per row', async () => {
    const r = await rig(many(20000), { collections: [bigCol] });
    await expand(r, 'root:corporation'); await expand(r, 'coll:big');
    scrollTo(r, 0, 52);
    const list = byClass(r.root, 'fm-vlist')[0]!;
    assert.equal(list.getAttribute('role'), 'group');
    assert.equal(byClass(list, 'fm-vsp')[0]!.style.getPropertyValue('height'), `${20000 * 26}px`);
    const live = list.children.filter((n) => n.getAttribute('role') === 'treeitem');
    assert.ok(live.length >= 20 && live.length <= 60, `rows live: ${live.length}`);
    assert.equal(live[0]!.getAttribute('aria-setsize'), '20000');
    assert.equal(live[0]!.getAttribute('aria-posinset'), '1');
    assert.equal(live[3]!.style.getPropertyValue('--i'), '3');
    assert.ok(items(r).length < 70);
    r.view.destroy();
  });

  test('scrolling moves the window; the focused row stays mounted when it is scrolled out', async () => {
    const r = await rig(many(20000), { collections: [bigCol] });
    await expand(r, 'root:corporation'); await expand(r, 'coll:big');
    scrollTo(r, 0, 52);
    const first = items(r).find((n) => nm(n).endsWith('Fit 00002'))!;
    first.focus();
    scrollTo(r, 26 * 10000, 52);
    const labels = items(r).map(nm);
    assert.ok(labels.some((l) => l.endsWith('Fit 10000')), 'the window follows the scroll');
    assert.ok(!labels.some((l) => l.endsWith('Fit 00020')));
    assert.ok(labels.some((l) => l.endsWith('Fit 00002')), 'the focused row stays mounted');
    assert.ok(items(r).length < 70);
    assert.equal(r.doc.activeElement, items(r).find((n) => nm(n).endsWith('Fit 00002')));
    r.view.destroy();
  });

  test('children load in pages: skeleton rows stand for the unloaded part and load as the window reaches them', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => srcRow('Hub', i, { name: `S${String(i).padStart(3, '0')}` }));
    const r = await rig(rows, { pageSize: 200 });
    await expand(r, 'root:community'); await expand(r, 'src:Hub');
    scrollTo(r, 0, 130);
    assert.equal(r.model.flatten().filter((f) => f.node === null).length, 250);
    scrollTo(r, 26 * 400, 130);
    assert.ok(byClass(r.root, 'fm-skel').length > 0, 'skeleton rows show while the page loads');
    await r.settle(); await r.settle();
    assert.ok(r.model.flatten().filter((f) => f.node === null).length < 250, 'pages were loaded');
    assert.equal(byClass(r.root, 'fm-skel').length, 0, 'the window is filled');
    assert.ok(items(r).some((n) => nm(n).endsWith('S400')));
    r.view.destroy();
  });
});

describe('filters (LB-22) and delete (LB-23)', () => {
  test('the filter row has the L3 filters only; a chip opens a menu (owner test 2); Does not fit toggles', async () => {
    const r = await rig([lr('a', { hullClass: 'Cruiser', tags: ['pve'] }), lr('b', { hullClass: 'Frigate' })]);
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    const bar = byRole(r.root, 'toolbar')[0]!;
    assert.deepEqual(byClass(bar, 'fm-fchip').map((c) => c.textContent), [`${BOARD_TEXT.hull} ▾`, `${BOARD_TEXT.tag} ▾`, `${BOARD_TEXT.source} ▾`, t('fm.cp.4')]);
    const hull = byClass(bar, 'fm-fchip')[0]!;
    hull.click();
    assert.equal(hull.getAttribute('aria-expanded'), 'true');
    const menu = byRole(r.root, 'menu')[0]!;
    byName(menu, 'Cruiser', 'menuitemcheckbox')[0]!.click();
    assert.equal(hull.getAttribute('aria-pressed'), 'true');
    assert.equal(hull.textContent, `${BOARD_TEXT.hull}: 1 ▾`);
    assert.deepEqual(r.model.filter(), { hullClass: ['Cruiser'] });
    assert.equal(items(r).filter((n) => n.getAttribute('aria-checked') !== null).length, 1);
    byName(menu, t('fm.lb.filter.clear'), 'menuitem')[0]!.click();
    assert.deepEqual(r.model.filter(), {});
    assert.equal(hull.getAttribute('aria-pressed'), 'false');
    assert.equal(hull.getAttribute('aria-expanded'), 'false');
    byClass(bar, 'fm-fchip')[3]!.click();
    assert.deepEqual(r.model.filter(), { doesNotFit: true });
    r.view.destroy();
  });

  test('LB-22: nothing matches shows the message and Clear filters brings the tree back', async () => {
    const r = await rig([lr('a', { hullClass: 'Cruiser' })], { chars: [ALICE] });
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    byClass(r.root, 'fm-fchip')[3]!.click();
    const msg = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(msg.getAttribute('data-tone'), 'own');
    assert.equal(msg.getAttribute('role'), 'status');
    assert.equal(byClass(msg, 'fm-msg').length, 0);
    assert.equal(msg.querySelector('p')!.textContent, t('fm.lb.22'));
    assert.equal(items(r).length, 0);
    byName(msg, t('fm.lb.22.act.clear'), 'button')[0]!.click();
    assert.deepEqual(r.model.filter(), {});
    assert.equal(byClass(r.root, 'fm-msg').length, 0);
    assert.ok(items(r).length > 0);
    r.view.destroy();
  });

  async function del(): Promise<Rig> {
    const r = await rig([lr('a', { name: 'A' }), lr('b', { name: 'B' }), esiRow(1, 1)], { chars: [ALICE], states: { 1: { kind: 'live', text: 't', asOf: 1 } } });
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    return r;
  }
  test('LB-23: Delete on checked local fits asks first; Cancel and Escape change nothing, Delete hands the rows to the hook', async () => {
    const r = await del();
    for (const n of ['A', 'B']) { const f = item(r, new RegExp(`· ${n}$`)); f.focus(); f.key(' '); }
    const b = item(r, /· B$/); b.focus(); b.key('Delete');
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    assert.equal(dlg.getAttribute('aria-modal'), 'true');
    assert.equal(dlg.textContent.includes(t('fm.lb.del.body', { n: 2, place: t('fm.tr.local') })), true);
    assert.equal(dlg.getAttribute('aria-label'), t('fm.lb.del.title', { n: 2 }));
    assert.equal(r.doc.activeElement, byName(dlg, t('fm.lb.23.act.cancel'), 'button')[0]);
    dlg.key('Tab'); assert.equal(r.doc.activeElement, byName(dlg, t('fm.lb.del.act', { n: 2 }), 'button')[0]);
    const delBtn = byName(dlg, t('fm.lb.del.act', { n: 2 }), 'button')[0]!;
    assert.equal(delBtn.classNames().includes('is-bad'), true, 'LB-23: the tree confirmation Delete is the red outline too');
    assert.equal(delBtn.classNames().includes('is-pri'), false);
    dlg.key('Escape');
    assert.equal(byRole(r.root, 'alertdialog').length, 0);
    assert.deepEqual(r.hooks, []);
    assert.equal(r.doc.activeElement, item(r, /· B$/));
    item(r, /· B$/).key('Delete');
    byName(byRole(r.root, 'alertdialog')[0]!, t('fm.lb.del.act', { n: 2 }), 'button')[0]!.click();
    assert.deepEqual(r.hooks, ['delete a,b']);
    assert.equal(byRole(r.root, 'alertdialog').length, 0);
    r.view.destroy();
  });

  test('L1: Del with a checked in-game fit among checked local fits asks about the local ones only (the row menu says the same: Delete (2))', async () => {
    const r = await del();
    await expand(r, 'root:characters'); await expand(r, 'owner:char:1'); await expand(r, 'grp:owner:char:1:Frigate');
    for (const re of [/· A$/, /· B$/, /esi-1-1/]) { const f = item(r, re); f.focus(); f.key(' '); }
    const b = item(r, /· B$/); b.focus(); b.key('Delete');
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    assert.equal(dlg.textContent.includes(t('fm.lb.del.body', { n: 2, place: t('fm.tr.local') })), true, dlg.textContent);
    assert.equal(dlg.textContent.includes(t('fm.lb.del.stay.one', { n: 1 })), true, 'the in-game fit is named as staying');
    byName(dlg, t('fm.lb.del.act', { n: 2 }), 'button')[0]!.click();
    assert.deepEqual(r.hooks, ['delete a,b']);
    r.view.destroy();
  });
  test('a community copy is never offered for delete (coordinator 2026-11-09): Del does nothing on it, as the menu says', async () => {
    const r = await rig([srcRow('Hub', 1, { name: 'Sentry' }), lr('a', { name: 'A' })]);
    await expand(r, 'root:community'); await expand(r, 'src:Hub');
    const s = item(r, /Sentry$/); s.focus(); s.key('Delete');
    // Catches: Del deleting a row the menu disables ("Community copies cannot be deleted here.").
    assert.equal(byRole(r.root, 'alertdialog').length, 0);
    assert.deepEqual(r.hooks, []);
    r.view.destroy();
  });

  test('an in-game fit is never offered for delete', async () => {
    const r = await del();
    await expand(r, 'root:characters'); await expand(r, 'owner:char:1'); await expand(r, 'grp:owner:char:1:Frigate');
    const g = item(r, /esi-1-1/); g.focus(); g.key('Delete');
    assert.equal(byRole(r.root, 'alertdialog').length, 0);
    r.view.destroy();
  });
});

describe('chrome', () => {
  test('header buttons: Refresh reads the characters, the library menu is the hook', async () => {
    const r = await rig([lr('a')]);
    byName(r.root, BOARD_TEXT.refresh, 'button')[0]!.click();
    byName(r.root, BOARD_TEXT.menu, 'button')[0]!.click();
    assert.deepEqual(r.calls, ['refreshAll']);
    assert.deepEqual(r.hooks, ['libraryMenu']);
    r.view.destroy();
  });

  test('T11.8 ES-3: while a refresh runs the Refresh button is disabled with the title; the label stays; a click does nothing; it is enabled again after', async () => {
    const r = await rig([lr('a')]);
    const btn = (): FakeNode => byName(r.root, BOARD_TEXT.refresh, 'button')[0]!;
    assert.equal(btn().hasAttribute('disabled'), false);
    assert.equal(btn().getAttribute('title'), null);
    (r.st as { refreshing?: boolean }).refreshing = true; r.app.clearPicks(); await r.settle();
    assert.equal(btn().hasAttribute('disabled'), true);
    assert.equal(btn().getAttribute('title'), 'Reading from ESI…');
    assert.equal(btn().getAttribute('aria-label'), 'Refresh in-game fittings');
    (r.st as { refreshing?: boolean }).refreshing = false; r.app.clearPicks(); await r.settle();
    assert.equal(btn().hasAttribute('disabled'), false);
    assert.equal(btn().getAttribute('title'), null);
    r.view.destroy();
  });

  test('clicking a node toggles it, clicking a fit opens it, clicking the check box picks it', async () => {
    const r = await rig([lr('a', { name: 'A' })]);
    items(r)[4]!.dispatch('click'); await r.settle();
    assert.ok(r.calls.includes('expand root:local'));
    await expand(r, `folder:${UNFILED_ID}`);
    const f = item(r, /· A$/);
    byClass(f, 'fm-cb')[0]!.dispatch('click');
    assert.deepEqual(r.calls.filter((c) => c.startsWith('pick')), ['pick a']);
    byClass(item(r, /· A$/), 'fm-nm')[0]!.dispatch('click');
    assert.ok(r.calls.includes('open a'));
    r.view.destroy();
  });

  test('destroy removes the pane and the subscription', async () => {
    const r = await rig([lr('a')]);
    assert.equal(r.root.children.length, 1);
    r.view.destroy();
    assert.equal(r.root.children.length, 0);
  });
});

describe('LB-14 recheck is reachable (review #17)', () => {
  test('a community copy offers Refresh in its detail; it rechecks that row and shows the answer through the hook', async () => {
    const seen: string[] = [];
    const gone = { kind: 'gone', id: 'fm.lb.14', badge: 'No longer listed', text: t('fm.lb.14', { source: 'Hub' }) };
    const r = await rig([srcRow('Hub', 1)], { recheck: gone, hooks: { onNotice: (x: string) => { seen.push(x); } } as TreeHooks });
    await expand(r, 'root:community'); await expand(r, 'src:Hub');
    const row = item(r, /src-Hub-1/);
    row.focus();
    const tip = byClass(item(r, /src-Hub-1/), 'fm-tip')[0]!;
    byName(tip, t('fm.lb.9.act.refresh'), 'button')[0]!.click(); await r.settle();
    assert.deepEqual(r.calls.filter((c) => c.startsWith('recheck')), ['recheck src-Hub-1']);
    assert.deepEqual(seen, [gone.text]);
  });
  test('a Local fit without a community link has no Refresh', async () => {
    const r = await rig([lr('a')]);
    await expand(r, 'root:local'); await expand(r, 'folder:@unfiled');
    item(r, /^Rifter · a$/).focus();
    assert.equal(byClass(item(r, /^Rifter · a$/), 'fm-tip').flatMap((x) => byName(x, t('fm.lb.9.act.refresh'), 'button')).length, 0);
  });
});

describe('L3 round 2 E2: attribution only where it is third-party', () => {
  test('a corporation file row with // author and // source (no link, no licence) has no note, no tip and no EX-7 nag', async () => {
    const corp = collRow('c1', 1, undefined, { name: 'Corp Gila', provenance: { source: 'file', ref: { kind: 'file', collectionId: 'c1', block: 1 }, author: 'Corp Director', sourceName: 'Corp Wiki' } });
    const col: Collection = { id: 'c1', root: 'corporation', label: 'Corp', importedAt: '2026-10-28T10:00:00.000Z', doctrines: [] };
    const r = await rig([corp], { collections: [col] });
    await expand(r, 'root:corporation'); await expand(r, 'coll:c1');
    const it = item(r, /Corp Gila/);
    assert.equal(byClass(it, 'fm-note').length, 0);
    it.focus();
    assert.equal(byClass(item(r, /Corp Gila/), 'fm-url').length, 0);
  });
  test('the tip of a row with a link and no licence shows the link alone, never a dangling separator', async () => {
    const noLic = srcRow('Hub', 3, { name: 'Bare', provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'Hub-3' }, sourceName: 'Hub', author: 'Pilot Nim', sourceUrl: 'https://example.invalid/f/3' } });
    const r = await rig([noLic]);
    await expand(r, 'root:community'); await expand(r, 'src:Hub');
    item(r, /Bare/).focus();
    const url = byClass(item(r, /Bare/), 'fm-url')[0]!;
    assert.equal(url.textContent, 'https://example.invalid/f/3');
    assert.doesNotMatch(url.textContent, /·/);
  });
});

describe('owner test 2, item 4: Shift range, many picks, Delete {n}, one question', () => {
  const many = (n: number): LibraryRow[] => Array.from({ length: n }, (_, i) => lr(`f${String(i).padStart(2, '0')}`, { name: `Fit${String(i).padStart(2, '0')}` }));
  const opened = async (all: LibraryRow[], o: Parameters<typeof rig>[1] = {}): Promise<Rig> => {
    const r = await rig(all, o);
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    return r;
  };
  const checked = (r: Rig): string[] => items(r).filter((n) => n.getAttribute('aria-checked') === 'true').map(nm);

  test('Shift-click picks the fit rows from the last picked row to the clicked one with one pickMany; the fit does not open', async () => {
    const r = await opened(many(8));
    byClass(item(r, /Fit01$/), 'fm-cb')[0]!.click();                      // the first pick: the start of the range
    const e = item(r, /Fit05$/).dispatch('click', { shiftKey: true });
    assert.deepEqual(checked(r), ['Rifter · Fit01', 'Rifter · Fit02', 'Rifter · Fit03', 'Rifter · Fit04', 'Rifter · Fit05']);
    assert.equal(r.calls.filter((c) => c.startsWith('pickMany')).length, 1, 'one change for the whole range');
    assert.equal(r.calls.some((c) => c.startsWith('open ')), false, 'a Shift-click picks, it does not open the fit');
    assert.equal(e.defaultPrevented, false);
    // a range backwards from the new last row
    item(r, /Fit02$/).dispatch('click', { shiftKey: true });
    assert.equal(checked(r).length, 5);
    r.view.destroy();
  });
  test('the mousedown of a Shift-click is default-prevented (no text selection across the rows); a plain mousedown is not', async () => {
    const r = await opened(many(3));
    // Catches: the browser's own Shift-click selecting the page text between the two rows.
    assert.equal(item(r, /Fit00$/).dispatch('mousedown', { shiftKey: true }).defaultPrevented, true);
    assert.equal(item(r, /Fit00$/).dispatch('mousedown').defaultPrevented, false);
    assert.equal(item(r, /Fit00$/).dispatch('mousedown', { ctrlKey: true }).defaultPrevented, false);
    r.view.destroy();
  });
  test('Ctrl-click and Cmd-click toggle one row and leave the others', async () => {
    const r = await opened(many(4));
    item(r, /Fit00$/).dispatch('click', { ctrlKey: true });
    item(r, /Fit02$/).dispatch('click', { metaKey: true });
    assert.deepEqual(checked(r), ['Rifter · Fit00', 'Rifter · Fit02']);
    item(r, /Fit00$/).dispatch('click', { ctrlKey: true });
    assert.deepEqual(checked(r), ['Rifter · Fit02']);
    assert.equal(r.calls.some((c) => c.startsWith('open ')), false);
    r.view.destroy();
  });
  test('20 picks are kept (no cap)', async () => {
    const r = await opened(many(20));
    item(r, /Fit00$/).dispatch('click', { ctrlKey: true });
    item(r, /Fit19$/).dispatch('click', { shiftKey: true });
    assert.equal(r.app.state().picks.length, 20);
    r.view.destroy();
  });
  test('the header shows Delete {n} for the picks that can be deleted (C5) and no button without picks; it asks once', async () => {
    const r = await opened([...many(6), esiRow(1, 1)], { chars: [ALICE] });
    const hdr = (): FakeNode[] => byName(byClass(r.root, 'fm-ph')[0]!, /^Delete \d+$/, 'button');
    assert.equal(hdr().length, 0);
    item(r, /Fit00$/).dispatch('click', { ctrlKey: true });
    item(r, /Fit03$/).dispatch('click', { shiftKey: true });
    assert.equal(hdr().length, 1);
    assert.equal(hdr()[0]!.textContent, 'Delete 4');
    assert.equal(hdr()[0]!.classNames().join(' '), 'fm-btn is-bad is-sm');
    hdr()[0]!.click();
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    assert.equal(dlg.getAttribute('aria-label'), 'Delete 4 fits?');
    assert.equal(byClass(dlg, 'fm-hint')[0]!.textContent, 'The 4 picked fits are removed from Local. This cannot be undone.');
    assert.equal(byClass(dlg, 'fm-hint').length, 1);
    byName(dlg, 'Delete 4 fits', 'button')[0]!.click();
    assert.deepEqual(r.hooks, ['delete f00,f01,f02,f03']);
    r.view.destroy();
  });
  test('a mixed pick: the dialog counts the deletable fits and says how many stay (in-game fits)', async () => {
    const r = await opened([...many(3), esiRow(1, 1), esiRow(1, 2)], { chars: [ALICE], states: { 1: { kind: 'live', text: 't', asOf: 1 } } });
    await expand(r, 'root:characters'); await expand(r, 'owner:char:1'); await expand(r, 'grp:owner:char:1:Frigate');
    for (const re of [/Fit00$/, /Fit01$/, /Fit02$/, /esi-1-1/, /esi-1-2/]) item(r, re).dispatch('click', { ctrlKey: true });
    const hdr = byName(byClass(r.root, 'fm-ph')[0]!, /^Delete \d+$/, 'button')[0]!;
    assert.equal(hdr.textContent, 'Delete 3', 'the header counts what can be deleted');
    hdr.click();
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    assert.equal(dlg.getAttribute('aria-label'), 'Delete 3 fits?');
    assert.deepEqual(byClass(dlg, 'fm-hint').map((n) => n.textContent), ['The 3 picked fits are removed from Local. This cannot be undone.', '2 picked fits are in-game or community fits and stay.']);
    r.view.destroy();
  });
  test('one fit: singular title, body and button; one that stays: singular line', async () => {
    const r = await opened([...many(1), esiRow(1, 1)], { chars: [ALICE], states: { 1: { kind: 'live', text: 't', asOf: 1 } } });
    await expand(r, 'root:characters'); await expand(r, 'owner:char:1'); await expand(r, 'grp:owner:char:1:Frigate');
    for (const re of [/Fit00$/, /esi-1-1/]) item(r, re).dispatch('click', { ctrlKey: true });
    item(r, /Fit00$/).focus(); item(r, /Fit00$/).key('Delete');
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    assert.equal(dlg.getAttribute('aria-label'), 'Delete 1 fit?');
    assert.deepEqual(byClass(dlg, 'fm-hint').map((n) => n.textContent), ['The picked fit is removed from Local. This cannot be undone.', '1 picked fit is an in-game or community fit and stays.']);
    assert.equal(byName(dlg, 'Delete 1 fit', 'button').length, 1);
    r.view.destroy();
  });
  test('the confirmation goes to hooks.dialogHost when it is given, so the scrim is not inside the pane', async () => {
    const { root: host } = makeDom();
    const r = await opened(many(2), { hooks: { dialogHost: host as unknown as HTMLElement } });
    item(r, /Fit00$/).focus(); item(r, /Fit00$/).key('Delete');
    assert.equal(byClass(host, 'fm-scrim').length, 1);
    assert.equal(byClass(r.root, 'fm-scrim').length, 0);
    byClass(host, 'fm-scrim')[0]!.key('Escape');
    assert.equal(byClass(host, 'fm-scrim').length, 0);
    r.view.destroy();
  });
  test('review 5: picks of local, corporation and in-game fits: the stay line names the in-game fits, not "not in Local"', async () => {
    // Catches: a line that says the corporation fit is not in Local, when it is deleted along with the local ones.
    const col: Collection = { id: 'c1', root: 'corporation', label: 'Corp', importedAt: '2026-10-28T10:00:00.000Z', doctrines: [] };
    const r = await opened([...many(2), collRow('c1', 1), esiRow(1, 1)], { chars: [ALICE], collections: [col], states: { 1: { kind: 'live', text: 't', asOf: 1 } } });
    await expand(r, 'root:corporation'); await expand(r, 'coll:c1');
    await expand(r, 'root:characters'); await expand(r, 'owner:char:1'); await expand(r, 'grp:owner:char:1:Frigate');
    for (const re of [/Fit00$/, /Fit01$/, /col-c1-1/, /esi-1-1/]) item(r, re).dispatch('click', { ctrlKey: true });
    byName(byClass(r.root, 'fm-ph')[0]!, /^Delete \d+$/, 'button')[0]!.click();
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    assert.equal(dlg.getAttribute('aria-label'), 'Delete 3 fits?');
    assert.deepEqual(byClass(dlg, 'fm-hint').map((n) => n.textContent), ['The 3 picked fits are removed from Local, Corporation. This cannot be undone.', '1 picked fit is an in-game or community fit and stays.']);
    r.view.destroy();
  });
  test('review 8: Delete on a focused fit while the picks are of folders never opened asks about that fit, not "the picked fit"', async () => {
    const r = await opened(many(3));
    r.app.pickMany!(['ghost-1', 'ghost-2', 'ghost-3']);                       // picks restored from an earlier session: the tree model has loaded none of them
    const f = item(r, /Fit01$/); f.focus(); f.key('Delete');
    const dlg = byRole(r.root, 'alertdialog')[0]!;
    assert.deepEqual(byClass(dlg, 'fm-hint').map((n) => n.textContent), ['This fit is removed from Local. This cannot be undone.']);
    byName(dlg, 'Delete 1 fit', 'button')[0]!.click();
    assert.deepEqual(r.hooks, ['delete f01']);
    r.view.destroy();
  });
});

describe('owner test 2, item 2: filter chip menus (board A)', () => {
  const FITS = [
    lr('a', { name: 'A', hullClass: 'Cruiser', tags: ['abyss'] }), lr('b', { name: 'B', hullClass: 'Frigate', tags: ['pve'] }),
    lr('c', { name: 'C', hullClass: 'Battleship', tags: ['abyss', 'pve'] }), lr('d', { name: 'D', hullClass: 'Cruiser', tags: [] }),
  ];
  const opened = async (): Promise<Rig> => { const r = await rig(FITS); await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`); return r; };
  const chip = (r: Rig, i: number): FakeNode => byClass(byRole(r.root, 'toolbar')[0]!, 'fm-fchip')[i]!;
  const menus = (r: Rig): FakeNode[] => byRole(r.root, 'menu');
  const fitNames = (r: Rig): string[] => items(r).filter((n) => n.getAttribute('data-kind') === null).map(nm).sort();

  test('the markup is the board: chips closed carry aria-haspopup=menu and aria-expanded=false; Missing skills / Does not fit carries neither', async () => {
    const r = await opened();
    for (const i of [0, 1, 2]) { assert.equal(chip(r, i).getAttribute('aria-haspopup'), 'menu'); assert.equal(chip(r, i).getAttribute('aria-expanded'), 'false'); assert.equal(chip(r, i).getAttribute('aria-pressed'), 'false'); }
    assert.equal(chip(r, 3).getAttribute('aria-haspopup'), null); assert.equal(chip(r, 3).getAttribute('aria-expanded'), null);
    assert.equal(menus(r).length, 0);
    r.view.destroy();
  });
  test('a click opens .fm-float > .fm-menu: Clear, a rule, then one menuitemcheckbox per option; the chip is expanded', async () => {
    const r = await opened();
    chip(r, 0).click();
    const m = menus(r)[0]!;
    assert.equal(m.getAttribute('aria-label'), BOARD_TEXT.hull);
    assert.equal(m.parentNode!.classNames().join(' '), 'fm-float');
    assert.deepEqual(m.children.map((c) => c.tagName), ['button', 'hr', 'button', 'button', 'button']);
    assert.equal(m.children[0]!.getAttribute('role'), 'menuitem'); assert.equal(m.children[0]!.textContent, 'Clear');
    assert.deepEqual(m.children.slice(2).map((c) => [c.getAttribute('role'), c.textContent, c.getAttribute('aria-checked')]),
      [['menuitemcheckbox', 'Battleship', 'false'], ['menuitemcheckbox', 'Cruiser', 'false'], ['menuitemcheckbox', 'Frigate', 'false']]);
    assert.equal(chip(r, 0).getAttribute('aria-expanded'), 'true');
    assert.equal(r.doc.activeElement, m.children[0], 'the focus is on the first item');
    r.view.destroy();
  });
  test('two classes toggled: the label counts them, the tree shows both, the menu stays open and the checks follow', async () => {
    const r = await opened();
    chip(r, 0).click();
    const m = menus(r)[0]!;
    byName(m, 'Cruiser', 'menuitemcheckbox')[0]!.click();
    byName(m, 'Frigate', 'menuitemcheckbox')[0]!.click();
    assert.equal(chip(r, 0).textContent, `${BOARD_TEXT.hull}: 2 ▾`);
    assert.equal(chip(r, 0).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(r.model.filter(), { hullClass: ['Cruiser', 'Frigate'] });
    assert.deepEqual(fitNames(r), ['Rifter · A', 'Rifter · B', 'Rifter · D']);
    assert.equal(menus(r).length, 1, 'a toggle keeps the menu open');
    assert.deepEqual(m.children.slice(2).map((c) => c.getAttribute('aria-checked')), ['false', 'true', 'true']);
    byName(m, 'Cruiser', 'menuitemcheckbox')[0]!.click();                    // uncheck
    assert.equal(chip(r, 0).textContent, `${BOARD_TEXT.hull}: 1 ▾`);
    byName(m, 'Frigate', 'menuitemcheckbox')[0]!.click();
    assert.equal(chip(r, 0).textContent, `${BOARD_TEXT.hull} ▾`);
    assert.deepEqual(r.model.filter(), {}, 'the last check removed leaves no key');
    r.view.destroy();
  });
  test('Clear empties the filter of that chip only and closes the menu with the focus on the chip', async () => {
    const r = await opened();
    chip(r, 1).click(); byName(menus(r)[0]!, 'abyss', 'menuitemcheckbox')[0]!.click();
    chip(r, 0).click(); byName(menus(r)[0]!, 'Cruiser', 'menuitemcheckbox')[0]!.click();
    assert.deepEqual(r.model.filter(), { tag: ['abyss'], hullClass: ['Cruiser'] });
    byName(menus(r)[0]!, 'Clear', 'menuitem')[0]!.click();
    assert.deepEqual(r.model.filter(), { tag: ['abyss'] });
    assert.equal(menus(r).length, 0);
    assert.equal(r.doc.activeElement, chip(r, 0));
    assert.equal(chip(r, 0).getAttribute('aria-expanded'), 'false');
    r.view.destroy();
  });
  test('Escape closes the menu, keeps the filter and gives the focus back to the chip', async () => {
    const r = await opened();
    chip(r, 0).click(); byName(menus(r)[0]!, 'Frigate', 'menuitemcheckbox')[0]!.click();
    menus(r)[0]!.key('Escape');
    assert.equal(menus(r).length, 0);
    assert.equal(chip(r, 0).getAttribute('aria-expanded'), 'false');
    assert.deepEqual(r.model.filter(), { hullClass: ['Frigate'] });
    assert.equal(r.doc.activeElement, chip(r, 0));
    r.view.destroy();
  });
  test('a press outside closes the menu without a change; a press inside it, or on its own chip, does not', async () => {
    const r = await opened();
    chip(r, 0).click();
    const m = menus(r)[0]!;
    m.children[2]!.dispatch('mousedown');
    chip(r, 0).dispatch('mousedown');
    assert.equal(menus(r).length, 1);
    item(r, /· A$/).dispatch('mousedown');
    assert.equal(menus(r).length, 0, 'a press outside closes it');
    assert.equal(chip(r, 0).getAttribute('aria-expanded'), 'false');
    assert.deepEqual(r.model.filter(), {});
    // the chip toggles: a second click closes
    chip(r, 0).click(); chip(r, 0).click();
    assert.equal(menus(r).length, 0);
    // another chip replaces the open menu
    chip(r, 0).click(); chip(r, 1).dispatch('mousedown'); chip(r, 1).click();
    assert.equal(menus(r).length, 1); assert.equal(menus(r)[0]!.getAttribute('aria-label'), BOARD_TEXT.tag);
    assert.equal(chip(r, 0).getAttribute('aria-expanded'), 'false');
    r.view.destroy();
  });
  test('keys: arrows move over Clear and the options, Home and End jump, Enter and Space check; Clear is reachable by keyboard', async () => {
    const r = await opened();
    chip(r, 0).click();
    const m = menus(r)[0]!;
    m.key('ArrowDown'); assert.equal(nm(r.doc.activeElement as FakeNode) || (r.doc.activeElement as FakeNode).textContent, 'Battleship');
    m.key('Enter'); assert.deepEqual(r.model.filter(), { hullClass: ['Battleship'] });
    m.key('End'); assert.equal((r.doc.activeElement as FakeNode).textContent, 'Frigate');
    m.key(' '); assert.deepEqual(r.model.filter(), { hullClass: ['Battleship', 'Frigate'] });
    m.key('Home'); assert.equal((r.doc.activeElement as FakeNode).textContent, 'Clear');
    m.key('Enter'); assert.deepEqual(r.model.filter(), {});
    assert.equal(menus(r).length, 0);
    r.view.destroy();
  });
  test('the menu goes to hooks.dialogHost (the window root) when given, placed under the chip; the board classes only', async () => {
    const { root: host } = makeDom();
    const r = await rig(FITS, { hooks: { dialogHost: host as unknown as HTMLElement } });
    await expand(r, 'root:local');
    chip(r, 2).click();
    assert.equal(byClass(host, 'fm-float').length, 1);
    assert.equal(byClass(r.root, 'fm-float').length, 0);
    assert.equal(byClass(host, 'fm-float')[0]!.style.getPropertyValue('--y') !== '', true);
    r.view.destroy();
    assert.equal(byClass(host, 'fm-float').length, 0, 'destroy removes an open menu');
  });
});

describe('Deselect all (L8, board-deselect-all-2026-11-13)', () => {
  const bar = (r: Rig): FakeNode[] => byClass(r.root, 'fm-status');
  const desel = (r: Rig): FakeNode => byClass(bar(r)[0]!, 'fm-btn')[0]!;
  const srDone = (r: Rig): FakeNode => byClass(r.root, 'fm-sr-only').filter((n) => n.getAttribute('role') === 'status')[0]!;
  const many = async (n: number, tagged = n): Promise<Rig> => {
    const all = Array.from({ length: n }, (_, i) => lr(`f${i}`, { name: `Fit${i}`, tags: i < tagged ? ['keep'] : [] }));
    const r = await rig(all);
    await expand(r, 'root:local'); await expand(r, `folder:${UNFILED_ID}`);
    return r;
  };
  const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `f${i}`);

  test('no pick: no bar and no button; the sr status is empty', async () => {
    const r = await many(3);
    assert.equal(bar(r).length, 0);
    assert.equal(byClass(r.root, 'fm-btn').filter((b) => b.textContent === t('fm.lb.desel')).length, 0);
    assert.equal(srDone(r).textContent, '');
    r.view.destroy();
  });

  test('the bar is footer.fm-status[role=status] after the list: a count span, then a native button.fm-btn.is-sm at the right edge, no separator', async () => {
    const r = await many(3);
    r.app.pickMany!(['f0']); await r.settle();
    const b = bar(r)[0]!;
    assert.equal(b.tagName.toLowerCase(), 'footer');
    assert.equal(b.getAttribute('role'), 'status');
    assert.deepEqual(b.children.map((c) => c.tagName.toLowerCase()), ['span', 'button']);
    assert.equal(b.children[0]!.textContent, t('fm.lb.sel', { n: 1 }), '1-selected case');
    const btn = b.children[1]!;
    assert.deepEqual(btn.classNames().sort(), ['fm-btn', 'is-sm']);
    assert.equal(btn.getAttribute('type'), 'button');
    assert.equal(btn.textContent, 'Deselect all');
    assert.equal(btn.getAttribute('aria-label'), 'Deselect all 1 selected fits');
    const pane = byClass(r.root, 'fm-tree-pane')[0]!;
    const kids = pane.children;
    assert.equal(kids.indexOf(b), kids.indexOf(byClass(pane, 'fm-scroll')[0]!) + 2, 'after the list and its sr status');
    r.view.destroy();
  });

  test('40 selected: the button clears them all, the bar is gone, the sr status says so; the button is the next tab stop after the tree', async () => {
    const r = await many(40);
    r.app.pickMany!(ids(40)); await r.settle();
    assert.equal(bar(r).length, 1);
    assert.equal(bar(r)[0]!.children[0]!.textContent, '40 selected');
    assert.equal(desel(r).getAttribute('aria-label'), 'Deselect all 40 selected fits');
    const pane = byClass(r.root, 'fm-tree-pane')[0]!;
    const order = pane.children.map((c) => c.classNames().find((x) => x === 'fm-scroll' || x === 'fm-status'));
    assert.ok(order.indexOf('fm-scroll') < order.indexOf('fm-status'), 'Tab order: tree, then the button');
    desel(r).click(); await r.settle();
    assert.equal(r.app.state().picks.length, 0);
    assert.equal(bar(r).length, 0);
    assert.equal(srDone(r).textContent, 'Selection cleared. 0 fits selected.');
    assert.equal(byClass(r.root, 'fm-btn').filter((b) => b.textContent === t('fm.lb.desel')).length, 0);
    r.view.destroy();
  });

  test('a filter hides picks: the bar says "{n} selected · {h} not shown" and one press clears the hidden picks too', async () => {
    const r = await many(40, 3);
    r.model.setFilter({ tag: ['keep'] });
    r.app.pickMany!(ids(40)); await r.settle();
    assert.equal(bar(r)[0]!.children[0]!.textContent, '40 selected · 37 not shown');
    assert.equal(desel(r).getAttribute('aria-label'), 'Deselect all 40 selected fits');
    desel(r).click(); await r.settle();
    assert.deepEqual(r.app.state().picks, [], 'the hidden rows are cleared as well');
    assert.equal(bar(r).length, 0);
    r.model.setFilter({}); await r.settle();
    assert.equal(items(r).filter((n) => n.getAttribute('aria-checked') === 'true').length, 0);
    r.view.destroy();
  });

  test('a closed place hides picks: the model still knows the rows, the bar counts them as not shown until the place opens again', async () => {
    const r = await many(5);
    r.app.pickMany!(ids(5)); await r.settle();
    assert.equal(bar(r)[0]!.children[0]!.textContent, '5 selected');
    r.app.collapse(`folder:${UNFILED_ID}`); await r.settle();
    assert.equal(bar(r)[0]!.children[0]!.textContent, '5 selected · 5 not shown');
    await expand(r, `folder:${UNFILED_ID}`);
    assert.equal(bar(r)[0]!.children[0]!.textContent, '5 selected');
    r.view.destroy();
  });

  test('the focus is on the current row when the bar goes', async () => {
    const r = await many(5);
    const f = item(r, /Fit2/);
    f.focus(); f.key(' ');
    desel(r).focus();
    assert.equal(r.doc.activeElement, desel(r));
    desel(r).click(); await r.settle();
    assert.equal(r.doc.activeElement, item(r, /Fit2/));
    assert.equal(item(r, /Fit2/).getAttribute('aria-checked'), 'false');
    r.view.destroy();
  });

  test('Escape in the tree still clears the selection and removes the bar', async () => {
    const r = await many(4);
    const f = item(r, /Fit1/);
    f.focus(); f.key(' ');
    assert.equal(bar(r).length, 1);
    item(r, /Fit1/).key('Escape'); await r.settle();
    assert.equal(r.app.state().picks.length, 0);
    assert.equal(bar(r).length, 0);
    r.view.destroy();
  });
});
