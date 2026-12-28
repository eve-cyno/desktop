// Library tree logic: the lazy tree model, filters, Compare selection, window maths and type-ahead.
// Pure logic: no DOM, no timers. The page renders flatten() through windowFor().
import type { Badge, Collection, CountMap, Folder, LibraryRow, Root, Run } from './model.js';
import { characterOfFolder } from './batchrun.js';
import type { LibraryStore } from '../store/types.js';
import { collectionBadges, fitBadges, sourceBadge } from './badges.js';
import { sourceLabel } from './sources.js';
import { t } from './strings.js';

export const DRAFTS_ID = '@drafts';
export const UNFILED_ID = '@unfiled';

export const MAX_FOLDER_DEPTH = 4;
/** Compare holds 2 to 4 fits; the selection itself has no cap: bulk actions work on any number. */
export const MAX_COMPARE = 4;

/** What a collection node lists, the one query for the tree and for Convert (libops). Folder only: a Local fit moved into a folder shows there only, so a Local collection lists its fits in no folder. */
export function collectionQuery(col: Pick<Collection, 'id' | 'root'>): { collectionId: string; folderId?: null } {
  return col.root === 'local' ? { collectionId: col.id, folderId: null } : { collectionId: col.id };
}
/** The folder choice of the Move dialog that holds a Local row now: its folder, Drafts or Unfiled; null for a Local collection fit with no folder (it sits in its collection node, not in a folder choice). */
export function movePlace(r: LibraryRow): string | null {
  if (r.folderId !== null) return r.folderId;
  if (r.kind === 'draft') return DRAFTS_ID;
  return r.provenance.ref.kind === 'file' ? null : UNFILED_ID;
}

export interface TreeNode {
  key: string; kind: 'root' | 'owner' | 'group' | 'collection' | 'doctrine' | 'folder' | 'source' | 'fit';
  label: string; parentKey: string | null; level: number; count: number | null; badges: Badge[];
  row?: LibraryRow; expandable: boolean; expanded: boolean;
}
export interface FlatRow { index: number; node: TreeNode | null; level: number; setsize: number; posinset: number }
/** Each of hullClass, tag and source holds the values the chip's menu has checked: a row passes when it matches any of them; an empty list is no filter. Filters together: all must pass. */
export interface TreeFilter { hullClass?: string[]; tag?: string[]; source?: string[]; doesNotFit?: boolean }

type TreeStore = Pick<LibraryStore, 'rows' | 'counts' | 'collections' | 'folders' | 'designCounts'>;
type RowsQuery = Parameters<LibraryStore['rows']>[0];

export interface TreeModel {
  /** Rebuilds the structure. `counts` are the figures the caller has just read (one read of the store, not two). */
  init(counts?: CountMap): Promise<void>;
  charactersState(): 'notGranted' | 'none' | 'list';
  /** The character list arrived late (a busy host at the start): the next init() builds the owners from it. */
  setCharacters(list: Array<{ id: number; name: string }> | null): void;
  node(key: string): TreeNode | undefined;
  /** An imported collection by id, whether or not its root is expanded (node() hides what is not revealed): the label for a source chip, the root to expand. */
  collectionInfo(id: string): { label: string; root: Collection['root'] } | undefined;
  /** The names of a folder and its parents, outermost first, as the tree labels them (the search sub-line "Local › Abyss › T5"); empty for an unknown folder. */
  folderPath(folderId: string): string[];
  roots(): TreeNode[];
  expand(key: string): Promise<void>;
  collapse(key: string): void;
  expandSiblings(key: string): Promise<void>;
  ensureLoaded(flatIndex: number): Promise<void>;
  flatten(): FlatRow[];
  setGrouping(g: 'hullClass' | 'flat'): void;
  setFilter(f: TreeFilter): void;
  filter(): TreeFilter;
  filterOptions(): { hullClasses: string[]; tags: string[]; sources: string[] };
  filterEmpty(): boolean;
  /**
   * Enter on a row of the Also in N list: opens every place above the row (root, owner, collection, folders, hull class group, doctrine), loads pages until the row is
   * held, and gives the key of its tree row (`fit:<id>`); null when the row is not in the library as stored or the filter hides it.
   */
  reveal(row: LibraryRow): Promise<string | null>;
  setDoesNotFit(rowId: string, v: boolean): void;
  /** The idle validity under the Skills choice found a missing skill: the row shows "Cannot fly" instead of "Does not fit". */
  setCannotFly(rowId: string, v: boolean): void;
  /**
   * An editor save of rows the tree already holds: swaps each row in place (label, hash, badges, Also in of the rows that share the old or new design) and
   * reads no rows. False, with nothing changed, when a row is not loaded or moved to another place (root, owner, folder, draft state): the caller reloads.
   */
  updateRows(rows: LibraryRow[]): Promise<boolean>;
}

const ROOTS: Array<[Root, string]> = [['characters', t('fm.tr.characters')], ['corporation', t('fm.tr.corporation')], ['alliance', t('fm.tr.alliance')], ['community', t('fm.tr.community')], ['local', t('fm.tr.local')]];

interface Loader { q: Omit<RowsQuery, 'cursor' | 'limit'>; all: boolean; started: boolean; rows: LibraryRow[]; cursor?: string; total: number }
type Item = TreeNode | { skel: string };

export function matchesFilter(row: LibraryRow, f: TreeFilter, o: { doesNotFit: boolean; sourceText: string }): boolean {
  if (f.hullClass !== undefined && f.hullClass.length > 0 && !f.hullClass.includes(row.hullClass)) return false;
  if (f.tag !== undefined && f.tag.length > 0 && !f.tag.some((x) => row.tags.includes(x))) return false;
  if (f.source !== undefined && f.source.length > 0 && !f.source.includes(o.sourceText)) return false;
  if (f.doesNotFit && !o.doesNotFit) return false;
  return true;
}

export function canDelete(row: LibraryRow): boolean {
  return row.root === 'local' || row.root === 'corporation' || row.root === 'alliance';   // a community row is not deleted here: neither the menu nor Del
}

export function canAddFolder(folders: Folder[], parentId: string | null): boolean {
  const byId = new Map(folders.map((f) => [f.id, f]));
  let depth = 0;
  for (let id = parentId; id !== null && depth <= MAX_FOLDER_DEPTH; id = byId.get(id)?.parentId ?? null) depth++;
  return depth < MAX_FOLDER_DEPTH;
}

export function createSelection() {
  let picks: string[] = [];
  const hint = (): string | null => (picks.length === 1 ? t('fm.cp.1') : picks.length > MAX_COMPARE ? t('fm.cp.2', { n: picks.length }) : null);
  return {
    toggle(id: string): { picks: string[]; message: string | null } {
      if (picks.includes(id)) picks = picks.filter((p) => p !== id); else picks.push(id);
      return { picks: [...picks], message: hint() };
    },
    /** Adds the ids that are not picked yet (a Shift-click range), in the order given. */
    addMany(ids: readonly string[]): { picks: string[]; message: string | null } {
      for (const id of ids) if (!picks.includes(id)) picks.push(id);
      return { picks: [...picks], message: hint() };
    },
    picks: (): string[] => [...picks],
    has: (id: string): boolean => picks.includes(id),
    clear(): void { picks = []; },
    canCompare: (): boolean => picks.length >= 2 && picks.length <= MAX_COMPARE,
    hint,
  };
}

/** Rows to mount: floor(scrollTop / rowPx) - 10 .. + ceil(viewport / rowPx) + 20, clamped to the list; a focused row outside stays mounted. */
export function windowFor(a: { scrollTop: number; viewport: number; rowPx: 26 | 21; total: number; focusIndex?: number }): { first: number; count: number; indices: number[]; spacer: number } {
  const first = Math.max(0, Math.floor(a.scrollTop / a.rowPx) - 10);
  const end = Math.min(a.total, first + Math.ceil(a.viewport / a.rowPx) + 20);
  const indices: number[] = [];
  for (let i = first; i < end; i++) indices.push(i);
  const f = a.focusIndex;
  if (f !== undefined && f >= 0 && f < a.total && (f < first || f >= end)) { if (f < first) indices.unshift(f); else indices.push(f); }
  return { first, count: indices.length, indices, spacer: a.total * a.rowPx };
}

/** Index of the next row whose label starts with the prefix; one letter starts after `from`, a longer prefix at `from`; wraps; -1 for none. */
export function typeAhead(rows: FlatRow[], prefix: string, from: number): number {
  const p = prefix.toLowerCase(); const n = rows.length;
  if (n === 0 || p === '') return -1;
  const shift = Array.from(p).length === 1 ? 1 : 0;
  for (let k = 0; k < n; k++) {
    const i = (((from + shift + k) % n) + n) % n;
    const label = rows[i]!.node?.label;
    if (label !== undefined && label.toLowerCase().startsWith(p)) return i;
  }
  return -1;
}

/**
 * `runs`: the owned batch runs, read at each init. A results folder that has a run in it shows the character's name after its own (`Conversion results 2026-11-09 · Vela Nyx`, board
 * solver, "The Conversion results folder in the tree"). The name is joined here for display only: the folder row holds no character, and with the run (and the character) gone the name goes.
 */
export function createTreeModel(deps: { store: TreeStore; characters: Array<{ id: number; name: string }> | null; runs?: () => Promise<readonly Run[]>; pageSize?: number; now?: () => Date }): TreeModel {
  const { store } = deps;
  let characters = deps.characters;
  const pageSize = deps.pageSize ?? 200;
  const now = deps.now ?? (() => new Date());
  const nodes = new Map<string, TreeNode>();
  const kids = new Map<string, string[]>();                 // structural children (owners, collections, sources, folders)
  const loaders = new Map<string, Loader>();
  const dnf = new Set<string>();
  const cnf = new Set<string>();                            // rows whose pilot lacks a skill
  const where = new Map<string, string>();                  // row id -> key of the loader that holds it (updateRows)
  const collections = new Map<string, Collection>();
  const revealed = new Set<string>();                       // structural nodes whose parent has been expanded
  const alsoIn = new Map<string, number>();                 // designKey -> copies
  let grouping: 'hullClass' | 'flat' = 'hullClass';
  let flt: TreeFilter = {};
  let skelOwners: Array<string | null> = [];
  let runs: readonly Run[] = [];                            // display only: which character a results folder was made for
  // flatten() walks every loaded row (about 8 ms at 20,000): the view asks on every scroll event, so the result is kept until a change drops it.
  // Callers read the list, never edit it.
  let flat: FlatRow[] | null = null;
  const touch = (): void => { flat = null; };

  const put = (n: Omit<TreeNode, 'expanded'>): TreeNode => {
    const old = nodes.get(n.key);
    const node: TreeNode = { ...n, expanded: old?.expanded ?? false };
    nodes.set(n.key, node);
    return node;
  };
  const filterActive = (): boolean => (flt.hullClass?.length ?? 0) > 0 || (flt.tag?.length ?? 0) > 0 || (flt.source?.length ?? 0) > 0 || flt.doesNotFit === true;
  const collLabel = (r: LibraryRow): string | undefined => (r.provenance.ref.kind === 'file' ? collections.get(r.provenance.ref.collectionId)?.label : undefined);
  const sourceText = (r: LibraryRow): string => { const l = collLabel(r); return sourceBadge(r, l === undefined ? {} : { collectionLabel: l }).text; };
  const passes = (r: LibraryRow): boolean => !filterActive() || matchesFilter(r, flt, { doesNotFit: dnf.has(r.id), sourceText: sourceText(r) });
  const badgesOf = (r: LibraryRow): Badge[] => {
    const l = collLabel(r); const n = alsoIn.get(r.designKey) ?? 1;
    return fitBadges(r, { ...(l === undefined ? {} : { collectionLabel: l }), doesNotFit: dnf.has(r.id), cannotFly: cnf.has(r.id), alsoIn: n - 1 });
  };

  function buildStructure(c: CountMap, folders: Folder[]): void {
    const cnt = (m: Record<string, number>, k: string): number => m[k] ?? 0;
    kids.clear();
    for (const [root, label] of ROOTS) {
      put({ key: `root:${root}`, kind: 'root', label, parentKey: null, level: 0, count: c.root[root], badges: [], expandable: true });
    }
    const child = (root: string, n: Pick<TreeNode, 'key' | 'kind' | 'label' | 'count'> & { badges?: Badge[] }): void => {
      put({ badges: [], ...n, parentKey: `root:${root}`, level: 1, expandable: true });
      kids.get(`root:${root}`)!.push(n.key);
    };
    for (const [root] of ROOTS) kids.set(`root:${root}`, []);
    for (const ch of (characters ?? [])) {
      const ownerKey = `char:${ch.id}`;
      child('characters', { key: `owner:${ownerKey}`, kind: 'owner', label: ch.name, count: cnt(c.owner, ownerKey) });
      loaders.set(`owner:${ownerKey}`, loaders.get(`owner:${ownerKey}`) ?? newLoader({ root: 'characters', ownerKey }, false));
    }
    const collectionNode = (col: Collection): void => {
      child(col.root, { key: `coll:${col.id}`, kind: 'collection', label: col.label, count: cnt(c.collection, col.id), badges: collectionBadges(col, now()) });
      if (!loaders.has(`coll:${col.id}`)) loaders.set(`coll:${col.id}`, newLoader(collectionQuery(col), true));
    };
    for (const col of collections.values()) if (col.root === 'corporation' || col.root === 'alliance') collectionNode(col);
    const sources = Object.keys(c.owner).filter((k) => k.startsWith('src:')).map((k) => k.slice(4)).sort((a, b) => (sourceLabel(a) ?? a).localeCompare(sourceLabel(b) ?? b));   // CREDITS: sort by the shown label; the key stays raw
    for (const name of sources) {
      child('community', { key: `src:${name}`, kind: 'source', label: sourceLabel(name) ?? name, count: cnt(c.owner, `src:${name}`) });
      if (!loaders.has(`src:${name}`)) loaders.set(`src:${name}`, newLoader({ root: 'community', ownerKey: `src:${name}` }, false));
    }
    const withPilot = (id: string, label: string): string => {
      const who = characterOfFolder(runs, id);
      const name = who === null ? undefined : (characters ?? []).find((c) => c.id === who)?.name;
      return name === undefined ? label : `${label} \u00b7 ${name}`;
    };
    const folderNode = (id: string, label: string, parentKey: string, level: number): void => {
      put({ key: `folder:${id}`, kind: 'folder', label, parentKey, level, count: cnt(c.folder, id), badges: [], expandable: true });
      if (!loaders.has(`folder:${id}`)) loaders.set(`folder:${id}`, newLoader({ root: 'local', folderId: id }, false));
    };
    folderNode(DRAFTS_ID, t('fm.tr.drafts'), 'root:local', 1);
    kids.get('root:local')!.push(`folder:${DRAFTS_ID}`);
    const byParent = (p: string | null): Folder[] => folders.filter((f) => f.parentId === p).sort((a, b) => a.name.localeCompare(b.name));
    const addFolders = (p: string | null, parentKey: string, level: number): void => {
      for (const f of byParent(p)) {
        folderNode(f.id, withPilot(f.id, f.name), parentKey, level);
        kids.get(parentKey) ?? kids.set(parentKey, []);
        kids.get(parentKey)!.push(`folder:${f.id}`);
        addFolders(f.id, `folder:${f.id}`, level + 1);
      }
    };
    addFolders(null, 'root:local', 1);
    // The order of the Local root is Drafts, folders, Local collections (by label), Unfiled; Unfiled lists no collection fit (the stores agree)
    for (const col of [...collections.values()].filter((x) => x.root === 'local').sort((a, b) => a.label.localeCompare(b.label))) collectionNode(col);
    folderNode(UNFILED_ID, t('fm.tr.unfiled'), 'root:local', 1);
    kids.get('root:local')!.push(`folder:${UNFILED_ID}`);
  }

  function newLoader(q: Loader['q'], all: boolean): Loader { return { q, all, started: false, rows: [], total: 0 }; }

  async function loadPage(key: string): Promise<void> {
    const l = loaders.get(key)!;
    const res = await store.rows({ ...l.q, ...(l.cursor === undefined ? {} : { cursor: l.cursor }), limit: pageSize });
    l.started = true; l.total = res.total;
    if (res.cursor === undefined) l.total = l.rows.length + res.rows.length;
    delete l.cursor; if (res.cursor !== undefined) l.cursor = res.cursor;
    const keys = [...new Set(res.rows.map((r) => r.designKey))];
    if (keys.length > 0) for (const [k, n] of await store.designCounts(keys)) alsoIn.set(k, n);
    for (const r of res.rows) {
      l.rows.push(r); where.set(r.id, key);
      put({ key: `fit:${r.id}`, kind: 'fit', label: r.name, parentKey: key, level: 0, count: null, badges: badgesOf(r), row: r, expandable: false });
    }
    touch();
  }
  async function loadFirst(key: string): Promise<void> {
    const l = loaders.get(key)!;
    if (l.started) return;
    await loadPage(key);
    while ((l.all || (grouping === 'hullClass' && key.startsWith('owner:'))) && l.cursor !== undefined) {
      const before = `${l.rows.length}|${l.cursor}`;
      await loadPage(key);
      if (`${l.rows.length}|${l.cursor ?? ''}` === before) return;   // a page with no rows and the same cursor: the store does not advance, stop asking (as ensureLoaded)
    }
  }

  /**
   * A draft in a real folder (a batch results folder) is listed there only; Drafts lists the drafts with no folder. The guard stays for any row that two places could still list. One flatten gives every fit row a key of its own:
   * the first place that lists a row has the node `fit:<id>`, a later place a copy of it with the key `fit:<id>@<parent key>`. The view keeps one element per key, so two places
   * with one key would pull the element from the first place into the second (rows gone from Drafts, a row nested in another, counts that do not match the rows).
   */
  let placed: Set<string> | null = null;
  const fitItems = (rows: LibraryRow[], parent: TreeNode): TreeNode[] => rows.filter(passes).map((r) => {
    const key = `fit:${r.id}`;
    const n = nodes.get(key)!;
    if (placed !== null && placed.has(key)) return { ...n, key: `${key}@${parent.key}`, parentKey: parent.key, level: parent.level + 1 };
    placed?.add(key);
    n.parentKey = parent.key; n.level = parent.level + 1; return n;
  });
  const skeletons = (key: string): Item[] => {
    const l = loaders.get(key);
    return l === undefined || !l.started ? [] : Array.from({ length: Math.max(0, l.total - l.rows.length) }, () => ({ skel: key }));
  };
  const structural = (node: TreeNode): TreeNode[] => (kids.get(node.key) ?? []).map((k) => nodes.get(k)!);

  function childrenOf(node: TreeNode): Item[] {
    const l = loaders.get(node.key);
    switch (node.kind) {
      case 'root': return structural(node);
      case 'folder': return [...structural(node), ...(l ? fitItems(l.rows, node) : []), ...skeletons(node.key)];
      case 'source': return [...(l ? fitItems(l.rows, node) : []), ...skeletons(node.key)];
      case 'owner': {
        if (!l) return [];
        if (grouping === 'flat') return [...fitItems(l.rows, node), ...skeletons(node.key)];
        const by = new Map<string, number>();
        for (const r of l.rows) if (passes(r)) by.set(r.hullClass, (by.get(r.hullClass) ?? 0) + 1);
        const groups = [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([hull, count]) => put({
          key: `grp:${node.key}:${hull}`, kind: 'group', label: hull, parentKey: node.key, level: node.level + 1, count, badges: [], expandable: true,
        }));
        return [...groups, ...skeletons(node.key)];
      }
      case 'group': {
        const owner = loaders.get(node.parentKey!);
        return fitItems((owner?.rows ?? []).filter((r) => r.hullClass === node.label), node);
      }
      case 'collection': {
        if (!l) return [];
        const by = new Map<string, number>();
        for (const r of l.rows) if (r.provenance.doctrine !== undefined && passes(r)) by.set(r.provenance.doctrine, (by.get(r.provenance.doctrine) ?? 0) + 1);
        const docs = [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([name, count]) => put({
          key: `doc:${node.key}:${name}`, kind: 'doctrine', label: name, parentKey: node.key, level: node.level + 1, count, badges: [], expandable: true,
        }));
        return [...docs, ...fitItems(l.rows.filter((r) => r.provenance.doctrine === undefined), node), ...skeletons(node.key)];
      }
      case 'doctrine': {
        const col = loaders.get(node.parentKey!);
        return fitItems((col?.rows ?? []).filter((r) => `doc:${node.parentKey}:${r.provenance.doctrine}` === node.key), node);
      }
      default: return [];
    }
  }

  function flatten(): FlatRow[] {
    if (flat !== null) return flat;
    placed = new Set();
    const out: FlatRow[] = []; skelOwners = [];
    const emit = (items: Item[], level: number): void => {
      items.forEach((it, i) => {
        const node = 'skel' in it ? null : it;
        out.push({ index: out.length, node, level, setsize: items.length, posinset: i + 1 });
        skelOwners.push('skel' in it ? it.skel : null);
        if (node !== null && node.expanded) emit(childrenOf(node), level + 1);
      });
    };
    emit(ROOTS.map(([r]) => nodes.get(`root:${r}`)!), 0);
    placed = null;
    flat = out;
    return out;
  }

  const loadedRows = (): LibraryRow[] => [...loaders.values()].flatMap((l) => l.rows);

  return {
    async init(known) {
      const [c, cols, folders, ran] = await Promise.all([known ?? store.counts(), store.collections.list(), store.folders.list(), deps.runs ? deps.runs().catch(() => []) : []]);
      runs = ran;
      touch();
      collections.clear(); for (const col of cols) collections.set(col.id, col);
      const expandedBefore = [...nodes.values()].filter((n) => n.expanded).map((n) => n.key);
      for (const l of loaders.values()) { l.started = false; l.rows = []; delete l.cursor; l.total = 0; }
      where.clear();
      for (const [k, n] of [...nodes]) if (n.kind !== 'fit' && n.kind !== 'group' && n.kind !== 'doctrine') nodes.delete(k);
      buildStructure(c, folders);
      for (const k of expandedBefore) { const n = nodes.get(k); if (n) { if (loaders.has(k)) await loadFirst(k); n.expanded = true; } }
      touch();
    },
    setCharacters(list) { characters = list; },
    charactersState: () => (characters === null ? 'notGranted' : characters.length === 0 ? 'none' : 'list'),
    collectionInfo: (id) => { const c = collections.get(id); return c === undefined ? undefined : { label: c.label, root: c.root }; },
    folderPath: (folderId) => {
      const out: string[] = [];
      for (let n = nodes.get(`folder:${folderId}`); n !== undefined && n.kind === 'folder' && out.length < 32; n = n.parentKey === null ? undefined : nodes.get(n.parentKey)) out.unshift(n.label);
      return out;
    },
    node: (key) => { const n = nodes.get(key); return n && (n.parentKey === null || n.kind === 'fit' || n.kind === 'group' || n.kind === 'doctrine' || revealed.has(key)) ? n : undefined; },
    roots: () => ROOTS.map(([r]) => nodes.get(`root:${r}`)!),
    async expand(key) {
      const n = nodes.get(key);
      if (!n || !n.expandable) return;
      if (loaders.has(key)) await loadFirst(key);
      for (const k of kids.get(key) ?? []) revealed.add(k);
      n.expanded = true;
      touch();
    },
    collapse(key) { const n = nodes.get(key); if (n) n.expanded = false; touch(); },
    async reveal(row) {
      const ref = row.provenance.ref;
      const local = row.folderId !== null ? `folder:${row.folderId}` : row.kind === 'draft' ? `folder:${DRAFTS_ID}` : ref.kind === 'file' ? `coll:${ref.collectionId}` : `folder:${UNFILED_ID}`;   // a Local collection fit sits in its collection node
      const container = row.root === 'local' ? local : row.root === 'characters' ? `owner:${row.ownerKey}` : row.ownerKey;
      if (!nodes.has(container)) return null;
      const chain: string[] = [];
      for (let k: string | null = container; k !== null; k = nodes.get(k)?.parentKey ?? null) chain.unshift(k);
      for (const k of chain) await this.expand(k);
      const l = loaders.get(container); const id = `fit:${row.id}`;
      while (l !== undefined && !nodes.has(id) && l.cursor !== undefined) {
        const before = `${l.rows.length}|${l.cursor}`;
        await loadPage(container);
        if (`${l.rows.length}|${l.cursor ?? ''}` === before) break;
      }
      if (!nodes.has(id)) return null;
      flat = null; flatten();                                             // the group and doctrine nodes are made while the list is drawn
      const inner = row.root === 'characters' && grouping === 'hullClass' ? `grp:${container}:${row.hullClass}` : row.provenance.doctrine !== undefined && container.startsWith('coll:') ? `doc:${container}:${row.provenance.doctrine}` : null;   // every collection node groups by doctrine, Local ones too
      if (inner !== null) await this.expand(inner);
      return flatten().some((r) => r.node?.key === id) ? id : null;
    },
    async expandSiblings(key) {
      const n = nodes.get(key);
      if (!n) return;
      const parent = n.parentKey === null ? null : nodes.get(n.parentKey);
      const sibs = parent ? childrenOf(parent).filter((x): x is TreeNode => !('skel' in x)) : this.roots();
      for (const s of sibs) if (s.expandable) await this.expand(s.key);
    },
    async ensureLoaded(flatIndex) {
      for (;;) {
        const rows = flatten();
        const owner = skelOwners[flatIndex];
        if (rows[flatIndex] === undefined || owner === null || owner === undefined) return;
        const l = loaders.get(owner);
        const before = l === undefined ? null : `${l.rows.length}|${l.cursor ?? ''}`;
        await loadPage(owner);
        if (l !== undefined && `${l.rows.length}|${l.cursor ?? ''}` === before) return;   // a page with no rows and the same cursor: the store does not advance, stop asking
      }
    },
    flatten,
    setGrouping(g) { grouping = g; touch(); },
    setFilter(f) { flt = { ...f }; touch(); },
    filter: () => ({ ...flt }),
    filterOptions() {
      const rows = loadedRows();
      const uniq = (xs: string[]): string[] => [...new Set(xs)].sort();
      return { hullClasses: uniq(rows.map((r) => r.hullClass)), tags: uniq(rows.flatMap((r) => r.tags)), sources: uniq(rows.map(sourceText)) };
    },
    filterEmpty() {
      if (!filterActive()) return false;
      const rows = loadedRows();
      return rows.length > 0 && !rows.some(passes);
    },
    async updateRows(rows) {
      const swaps: Array<{ l: Loader; i: number; row: LibraryRow }> = [];
      const keys = new Set<string>();
      for (const row of rows) {
        const l = loaders.get(where.get(row.id) ?? '');
        const i = l ? l.rows.findIndex((x) => x.id === row.id) : -1;
        const old = l?.rows[i];
        if (!l || !old || old.root !== row.root || old.ownerKey !== row.ownerKey || old.folderId !== row.folderId || old.kind !== row.kind) return false;
        swaps.push({ l, i, row }); keys.add(old.designKey); keys.add(row.designKey);
      }
      for (const [k, n] of await store.designCounts([...keys])) alsoIn.set(k, n);
      for (const { l, i, row } of swaps) {
        l.rows[i] = row;
        const n = nodes.get(`fit:${row.id}`);
        if (n) { n.label = row.name; n.row = row; }
      }
      for (const l of loaders.values()) for (const r of l.rows) if (keys.has(r.designKey)) { const n = nodes.get(`fit:${r.id}`); if (n) n.badges = badgesOf(r); }
      touch();
      return true;
    },
    setDoesNotFit(rowId, v) {
      if (v) dnf.add(rowId); else dnf.delete(rowId);
      touch();
      const n = nodes.get(`fit:${rowId}`);
      if (n?.row) n.badges = badgesOf(n.row);
    },
    setCannotFly(rowId, v) {
      if (v) cnf.add(rowId); else cnf.delete(rowId);
      touch();
      const n = nodes.get(`fit:${rowId}`);
      if (n?.row) n.badges = badgesOf(n.row);
    },
  };
}
