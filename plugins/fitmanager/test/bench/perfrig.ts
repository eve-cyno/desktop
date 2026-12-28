// Shared helpers for the performance checks. Test code only: the fast DOM-count test (test/gui/treeperf.test.ts) and the manual bench (scripts/bench.mjs)
// both use them. Everything is deterministic (no Math.random, no clock in the data).
import type { Collection, CountMap, Folder, LibraryRow, Root } from '../../src/logic/model.js';
import type { EngineFit } from '../../src/engine/types.js';
import { DRAFTS_ID, UNFILED_ID, createSelection, createTreeModel, type TreeModel } from '../../src/logic/tree.js';
import { mount, type TreeApp } from '../../src/pages/tree-view.js';
import { byClass, makeDom, type FakeNode } from '../fakedom.js';
import { fit, row, body, type Entry } from '../storefixtures.js';

const HULLS: Array<[number, string, string]> = [[587, 'Rifter', 'Frigate'], [602, 'Kestrel', 'Frigate'], [621, 'Caracal', 'Cruiser'], [626, 'Vexor', 'Cruiser'], [638, 'Raven', 'Battleship'], [24690, 'Drake', 'Battlecruiser']];
const TAGS = ['pvp', 'pve', 'fleet', 'solo', 'mining', 'cheap'];
const WORDS = ['shield', 'armor', 'kite', 'brawl', 'alpha', 'beta', 'gank', 'stealth'];

export const BIG_COLLECTION: Collection = { id: 'big', root: 'corporation', label: 'Big', importedAt: '2026-10-28T10:00:00.000Z', doctrines: [] };

/** n deterministic local-library entries (rows, bodies) for the store; names repeat words so a search has real work. */
export function syntheticEntries(n: number, o: { root?: 'local' | 'corporation'; prefix?: string } = {}): Entry[] {
  const out: Entry[] = [];
  for (let i = 0; i < n; i++) {
    const [hullId, hullName, hullClass] = HULLS[i % HULLS.length]!;
    const id = `${o.prefix ?? 'syn'}-${i}`;
    const name = `${WORDS[i % WORDS.length]} ${hullName} ${WORDS[(i * 7 + 3) % WORDS.length]} ${String(i).padStart(5, '0')}`;
    const f: EngineFit = fit(hullId, [3001 + (i % 40), 3101 + ((i * 3) % 40), 3201 + ((i * 5) % 40), 3301 + (i % 7)]);
    const root = o.root ?? 'local';
    const ref = root === 'local' ? { kind: 'local' as const, id } : { kind: 'file' as const, collectionId: 'big', block: i };
    out.push({
      owner: null, body: body(id, name, f),
      row: row({
        id, name, hullTypeId: hullId, hullName, hullClass, tags: [TAGS[i % TAGS.length]!], hash: `h-${id}`, designKey: `d-${i}`,
        provenance: { source: root === 'local' ? 'local' : 'file', ref, importedAt: '2026-11-01T10:00:00.000Z' },
        ...(root === 'local' ? {} : { root, ownerKey: 'coll:big' }),
      }),
    });
  }
  return out;
}
export const syntheticRows = (n: number, o: { root?: 'local' | 'corporation'; prefix?: string } = {}): LibraryRow[] => syntheticEntries(n, o).map((e) => e.row);

type Q = Parameters<Parameters<typeof createTreeModel>[0]['store']['rows']>[0];

/** A plain in-memory tree store over rows (no IndexedDB): the logic layer's cost only. */
export function memoryTreeStore(all: LibraryRow[], collections: Collection[] = [], folders: Folder[] = []) {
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
    designCounts: async (keys: string[]) => new Map(keys.map((k) => [k, 1])),
  };
}

export interface TreeRig { root: FakeNode; doc: ReturnType<typeof makeDom>['doc']; model: TreeModel; view: { destroy(): void }; scrollTo(px: number): void; settle(): Promise<void>; expand(key: string): Promise<void> }
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

/** The tree view over the real tree model and an in-memory store, with `n` fits in one corporation collection. */
export async function treeRig(n: number): Promise<TreeRig> {
  const { doc, root } = makeDom();
  const model = createTreeModel({ store: memoryTreeStore(syntheticRows(n, { root: 'corporation' }), [BIG_COLLECTION]) as never, characters: [], now: () => new Date(Date.UTC(2026, 10, 4)) });
  await model.init();
  const sel = createSelection(); const subs = new Set<() => void>();
  const emit = (): void => { for (const f of [...subs]) f(); };
  const st = { library: { kind: 'ready', text: '' }, characters: { kind: 'none', text: null, list: [] }, picks: [] as string[] };
  const app = {
    state: () => ({ ...st, picks: sel.picks() }) as never,
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    tree: () => model,
    async expand(key: string) { await model.expand(key); emit(); },
    collapse(key: string) { model.collapse(key); emit(); },
    togglePick(id: string) { const r = sel.toggle(id); emit(); return { picks: r.picks, message: r.message }; },
    clearPicks() { sel.clear(); emit(); },
    async openRow() {}, async refreshAll() {}, async refreshCharacter() {}, runCommand() {},
    async useTheirs() { return { kind: 'missing' } as never; }, async keepMine() { return { kind: 'missing' } as never; }, async keepBoth() { return { kind: 'missing' } as never; },
  } as unknown as TreeApp;
  const view = mount(doc as unknown as Document, root as unknown as Element, app, { onAlsoIn() {}, onLibraryMenu() {}, onRowMenu() {}, onDelete() {}, onReimport() {}, now: () => 0 });
  const settle = async (): Promise<void> => { await tick(); await tick(); };
  const expand = async (key: string): Promise<void> => { await app.expand(key); await settle(); };
  /** The fake box has no layout: the list's top is what a browser would report (content offset minus scrollTop). */
  const scrollTo = (px: number): void => {
    const scroll = byClass(root, 'fm-scroll')[0]!;
    scroll.clientHeight = 330; scroll.scrollTop = px;
    const list = byClass(root, 'fm-vlist')[0];
    if (list) (list as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () => ({ top: 52 - px, left: 0, right: 0, bottom: 0, x: 0, y: 0, width: 0, height: 0 });
    scroll.dispatch('scroll');
  };
  return { root, doc, model, view, scrollTo, settle, expand };
}
