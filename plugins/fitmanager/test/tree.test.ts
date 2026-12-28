// Library tree logic (src/logic/tree.ts and badges.ts, the virtualised tree).
//
//
// ASSUMED API (the code follows this header; change it only together with this file):
//
// src/logic/badges.ts
//   sourceBadge(row: LibraryRow, o?: { collectionLabel?: string }): Badge
//       kind 'source'. text: esi -> "In game"; local/solver/batch/assistant/paste -> "Local"; file -> o.collectionLabel; dataapi -> provenance.sourceName.
//       Cut to 18 characters (format.cut); when cut, tooltip is the full name.
//   fitBadges(row, o?: { collectionLabel?: string; doesNotFit?: boolean; alsoIn?: number }): Badge[]
//       order: source, Draft (row.kind === 'draft'), Does not fit (o.doesNotFit), then the stored kinds baseChanged, noLongerListed of row.badges
//       (kept as they are), Also in {n} (o.alsoIn >= 1; n printed without a thousands separator: "Also in 9999" is 12 characters), then stored mutated.
//   collectionBadges(c: Collection, now?: Date): Badge[]   [Imported {date} (format.badgeDate, tooltip = full date and time), Not live (tooltip fm.lb.11.tip)]
//   chip(kind: 'reauth' | 'esiBusy' | 'notRead' | 'offline' | 'communityPaused', o?: { seconds?: number }): string
//
// src/logic/tree.ts
//   DRAFTS_ID = '@drafts', UNFILED_ID = '@unfiled', MAX_FOLDER_DEPTH = 4
//       Virtual folder ids. The model asks the store for them as `folderId` and finds their counts in CountMap.folder under the same keys
//       (the store must answer them: Drafts = kind 'draft', Unfiled = local rows with folderId null and kind 'fit').
//   createTreeModel(deps: { store: Pick<LibraryStore, 'rows' | 'counts' | 'collections' | 'folders' | 'designCounts'>;
//                           characters: Array<{ id: number; name: string }> | null;      // null: the namespace is not granted
//                           pageSize?: number; now?: () => Date }): TreeModel                // pageSize default 200
//   TreeModel:
//     init(): Promise<void>                    reads counts(); builds the five root nodes. Call again to refresh counts.
//     charactersState(): 'notGranted' | 'none' | 'list'
//     node(key): TreeNode | undefined;  roots(): TreeNode[]
//     expand(key): Promise<void>               loads the first page of children through store.rows (cursor) the first time; collapse(key): void
//     expandSiblings(key): Promise<void>       the `*` key
//     ensureLoaded(flatIndex: number): Promise<void>   walks the cursor of the expanded flat node that holds the flat index until that index is loaded
//     flatten(): FlatRow[]                     expanded nodes flattened; a node with count N and fewer loaded children shows N - loaded skeleton rows (node null)
//     setGrouping('hullClass' | 'flat')        for owner nodes; default 'hullClass'. In hullClass mode expand(owner) loads every page and builds group nodes.
//     setFilter(f: TreeFilter), filter(), filterOptions(), filterEmpty() (a filter is active and no loaded fit passes)
//     setDoesNotFit(rowId: string, v: boolean)  result of the idle validity badge; adds/removes the "Does not fit" badge on the fit node
//   TreeNode  { key; kind: 'root' | 'owner' | 'group' | 'collection' | 'doctrine' | 'folder' | 'source' | 'fit'; label; parentKey: string | null; level: number;
//               count: number | null; badges: Badge[]; row?: LibraryRow; expandable: boolean; expanded: boolean }
//   FlatRow   { index: number; node: TreeNode | null; level: number; setsize: number; posinset: number }
//   keys: root 'root:<root>', owner 'owner:<ownerKey>', collection 'coll:<id>', folder 'folder:<id>', source 'src:<name>' (ownerKey without prefix is not used), fit 'fit:<rowId>'.
//   TreeFilter { hullClass?: string[]; tag?: string[]; source?: string[]; doesNotFit?: boolean }   a list is OR within the filter, AND between filters
//   matchesFilter(row: LibraryRow, f: TreeFilter, o: { doesNotFit: boolean; sourceText: string }): boolean
//   createSelection(): { toggle(id): { picks: string[]; message: string | null }; addMany(ids): { picks: string[]; message: string | null }; picks(): string[]; has(id): boolean; clear(): void; canCompare(): boolean; hint(): string | null }
//   canDelete(row: LibraryRow): boolean         local, imported (corporation, alliance) and community yes; an in-game (characters) row no (community added 2026-11-04)
//   canAddFolder(folders: Folder[], parentId: string | null): boolean   false when the parent already sits at level 4
//   windowFor(a: { scrollTop; viewport; rowPx: 26 | 21; total; focusIndex?: number }): { first; count; indices: number[]; spacer: number }
//   typeAhead(rows: FlatRow[], prefix: string, from: number): number    index or -1
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Badge, Collection, CountMap, Folder, LibraryRow, Root } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { cut } from '../src/logic/format.js';
import { chip, collectionBadges, fitBadges, sourceBadge } from '../src/logic/badges.js';
import {
  DRAFTS_ID, UNFILED_ID, canAddFolder, canDelete, createSelection, createTreeModel, matchesFilter, movePlace, typeAhead, windowFor,
  type FlatRow, type TreeModel,
} from '../src/logic/tree.js';
import { row } from './storefixtures.js';

const NOW = new Date(Date.UTC(2026, 10, 4));
const REF = (id: string) => ({ kind: 'local' as const, id });

function lr(id: string, o: Partial<LibraryRow> = {}): LibraryRow {
  return row({ id, hash: `h-${id}`, name: id, provenance: { source: 'local', ref: REF(id) }, ...o });
}
function esiRow(charId: number, n: number, o: Partial<LibraryRow> = {}): LibraryRow {
  return lr(`esi-${charId}-${n}`, { root: 'characters', ownerKey: `char:${charId}`, provenance: { source: 'esi', ref: { kind: 'esi', characterId: charId, fittingId: n } }, ...o });
}
function collRow(collId: string, n: number, doctrine: string | undefined, root: Root = 'corporation'): LibraryRow {
  return lr(`col-${collId}-${n}`, { root, ownerKey: `coll:${collId}`, provenance: { source: 'file', ref: { kind: 'file', collectionId: collId, block: n }, ...(doctrine ? { doctrine } : {}) } });
}
function srcRow(name: string, n: number): LibraryRow {
  return lr(`src-${name}-${n}`, { root: 'community', ownerKey: `src:${name}`, provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: `${name}-${n}` }, sourceName: name, author: 'A' } });
}

type RowsQ = Parameters<TreeModelStore['rows']>[0];
interface TreeModelStore { rows: (q: { root?: Root; ownerKey?: string; folderId?: string | null; collectionId?: string; cursor?: string; limit: number }) => Promise<{ rows: LibraryRow[]; cursor?: string; total: number }> }

function fakeStore(all: LibraryRow[], o: { collections?: Collection[]; folders?: Folder[]; dupes?: Record<string, number> } = {}) {
  const calls: RowsQ[] = [];
  const select = (q: RowsQ): LibraryRow[] => all.filter((r) => {
    if (q.root !== undefined && r.root !== q.root) return false;
    if (q.ownerKey !== undefined && r.ownerKey !== q.ownerKey) return false;
    if (q.collectionId !== undefined && !(r.provenance.ref.kind === 'file' && r.provenance.ref.collectionId === q.collectionId)) return false;
    if (q.folderId === DRAFTS_ID) return r.kind === 'draft';
    if (q.folderId === UNFILED_ID) return r.root === 'local' && r.kind === 'fit' && r.folderId === null && r.provenance.ref.kind !== 'file';   // a Local collection fit has its collection node
    if (q.folderId !== undefined && r.folderId !== q.folderId) return false;
    return true;
  });
  const counts = (): CountMap => {
    const c: CountMap = { root: { characters: 0, corporation: 0, alliance: 0, community: 0, local: 0 }, owner: {}, collection: {}, doctrine: {}, folder: {} };
    for (const r of all) {
      c.root[r.root]++;
      if (r.root !== 'local') c.owner[r.ownerKey] = (c.owner[r.ownerKey] ?? 0) + 1;
      if (r.provenance.ref.kind === 'file' && !(r.root === 'local' && r.folderId !== null)) c.collection[r.provenance.ref.collectionId] = (c.collection[r.provenance.ref.collectionId] ?? 0) + 1;   // folder only, as both stores
      if (r.provenance.doctrine) c.doctrine[r.provenance.doctrine] = (c.doctrine[r.provenance.doctrine] ?? 0) + 1;
      if (r.root === 'local') {
        const k = r.kind === 'draft' ? DRAFTS_ID : r.folderId ?? (r.provenance.ref.kind === 'file' ? null : UNFILED_ID);
        if (k !== null) c.folder[k] = (c.folder[k] ?? 0) + 1;
      }
    }
    return c;
  };
  return {
    calls,
    store: {
      async rows(q: RowsQ) {
        calls.push(q);
        const sel = select(q); const start = q.cursor === undefined ? 0 : Number(q.cursor);
        const page = sel.slice(start, start + q.limit);
        return { rows: page, ...(start + q.limit < sel.length ? { cursor: String(start + q.limit) } : {}), total: sel.length };
      },
      async counts() { return counts(); },
      collections: { async list() { return o.collections ?? []; }, async get() { return null; }, async put() {}, async remove() {} },
      folders: { async list() { return o.folders ?? []; }, async get() { return null; }, async put() {}, async remove() {} },
      async designCounts(keys: string[]) { return new Map(keys.map((k) => [k, o.dupes?.[k] ?? 1])); },
    },
  };
}

const CHARS = [{ id: 90000001, name: 'Alice Fixture' }, { id: 90000002, name: 'Bob Fixture' }];

async function make(all: LibraryRow[], o: Parameters<typeof fakeStore>[1] = {}, characters: Array<{ id: number; name: string }> | null = CHARS, pageSize?: number) {
  const fs = fakeStore(all, o);
  const model = createTreeModel({ store: fs.store as never, characters, now: () => NOW, ...(pageSize ? { pageSize } : {}) });
  await model.init();
  return { model, ...fs };
}
const labels = (m: TreeModel) => m.flatten().map((r) => r.node?.label ?? '<skel>');

describe('badges and chips (18.0)', () => {
  test('source badge texts: In game, Local, collection label, community source name', () => {
    assert.deepEqual(sourceBadge(esiRow(1, 1)), { kind: 'source', text: t('fm.bd.source.game') } satisfies Badge);
    assert.equal(sourceBadge(lr('a')).text, t('fm.bd.source.local'));
    assert.equal(sourceBadge(collRow('c1', 1, undefined), { collectionLabel: 'Corp doctrines' }).text, 'Corp doctrines');
    assert.equal(sourceBadge(srcRow('EVE Workbench', 1)).text, 'EVE Workbench');
  });

  test('a source name over 18 characters is cut with an ellipsis and the full name is the tooltip', () => {
    const name = 'Very Long Community Source Name';
    const b = sourceBadge(srcRow(name, 1));
    assert.equal(b.text, cut(name, 18)); assert.equal(Array.from(b.text).length, 18); assert.ok(b.text.endsWith('…'));
    assert.equal(b.tooltip, name);
    assert.equal(sourceBadge(srcRow('Short', 1)).tooltip, undefined);
  });

  test('GP-M3: the tooltip of an untrusted source name has no bidi or control characters', () => {
    const name = 'Evil\u202Eelif\nCommunity Source With A Long Name';
    const b = sourceBadge(srcRow(name, 1));
    assert.ok(b.tooltip !== undefined);
    assert.doesNotMatch(b.tooltip, /[\u202A-\u202E\u2066-\u2069\u0000-\u001F]/);
    assert.equal(b.tooltip, 'Evilelif Community Source With A Long Name');
  });

  test('fit badges come in the order source, Draft, Does not fit, stored Base changed / No longer listed, Also in, stored Mutated', () => {
    const stored: Badge[] = [{ kind: 'mutated', text: t('fm.bd.mutated') }, { kind: 'noLongerListed', text: t('fm.bd.noLongerListed') }, { kind: 'baseChanged', text: t('fm.bd.baseChanged') }];
    const r = lr('d1', { kind: 'draft', badges: stored });
    assert.deepEqual(fitBadges(r, { doesNotFit: true, alsoIn: 3 }).map((b) => b.text),
      ['Local', 'Draft', 'Does not fit', 'Base changed', 'No longer listed', 'Also in 3', 'Mutated']);
    assert.deepEqual(fitBadges(lr('plain')).map((b) => b.kind), ['source']);
    assert.ok(!fitBadges(lr('plain'), { alsoIn: 0 }).some((b) => b.kind === 'alsoIn'));
  });

  test('every badge text is at most 18 characters, also at the longest placeholder', () => {
    const r = lr('x', { kind: 'draft', badges: [{ kind: 'noLongerListed', text: t('fm.bd.noLongerListed') }] });
    const all = [...fitBadges(r, { doesNotFit: true, alsoIn: 9999 }), ...collectionBadges({ id: 'c', root: 'corporation', label: 'L', importedAt: '2025-10-01T00:00:00Z', doctrines: [] }, NOW)];
    for (const b of all) assert.ok(Array.from(b.text).length <= 18, `${b.text} is too long`);
    assert.equal(fitBadges(r, { alsoIn: 9999 }).find((b) => b.kind === 'alsoIn')!.text, 'Also in 9999');
  });

  test('collection badges: Imported with the fixed date form, Not live with its tooltip', () => {
    const c: Collection = { id: 'c1', root: 'corporation', label: 'Corp', importedAt: '2026-10-28T10:30:00Z', doctrines: [] };
    const [imp, live] = collectionBadges(c, NOW);
    assert.equal(imp!.text, 'Imported 28 Oct'); assert.ok(imp!.tooltip && imp!.tooltip.includes('2026'));
    assert.deepEqual(live, { kind: 'notLive', text: 'Not live', tooltip: t('fm.lb.11.tip') });
    assert.equal(collectionBadges({ ...c, importedAt: '2025-10-01T00:00:00Z' }, NOW)[0]!.text, 'Imported Oct 2025');
  });

  test('chips: texts from strings, at most 24 characters even at 3,600 s', () => {
    assert.equal(chip('reauth'), 'Re-authorise'); assert.equal(chip('esiBusy'), 'ESI busy'); assert.equal(chip('notRead'), 'Not read'); assert.equal(chip('offline'), 'Offline');
    const p = chip('communityPaused', { seconds: 3600 });
    assert.equal(p, 'Community paused 3600 s'); assert.ok(Array.from(p).length <= 24);
  });
});

describe('tree roots and nodes (10.2)', () => {
  test('five roots in the order My characters, Corporation, Alliance, Community, Local, kind root, counts from counts()', async () => {
    const { model, calls } = await make([esiRow(90000001, 1), esiRow(90000001, 2), collRow('c1', 1, 'D'), srcRow('Hub', 1), lr('l1'), lr('l2'), lr('l3')]);
    const roots = model.roots();
    assert.deepEqual(roots.map((r) => r.label), ['My characters', 'Corporation', 'Alliance', 'Community', 'Local']);
    assert.ok(roots.every((r) => r.kind === 'root' && r.level === 0 && r.parentKey === null));
    assert.deepEqual(roots.map((r) => r.count), [2, 1, 0, 1, 3]);
    assert.equal(calls.length, 0, 'init reads counts only, never rows');
    assert.equal(model.flatten().length, 5);
  });

  test('characters root: not granted, none, list', async () => {
    assert.equal((await make([], {}, null)).model.charactersState(), 'notGranted');
    assert.equal((await make([], {}, [])).model.charactersState(), 'none');
    assert.equal((await make([], {}, CHARS)).model.charactersState(), 'list');
  });

  test('one owner node per granted character with its count, all of them (the 18 is the badge length limit, not a cap on characters)', async () => {
    const { model } = await make([esiRow(90000001, 1), esiRow(90000001, 2)]);
    await model.expand('root:characters');
    const owners = model.flatten().filter((r) => r.node?.kind === 'owner');
    assert.deepEqual(owners.map((r) => r.node!.label), ['Alice Fixture', 'Bob Fixture']);
    assert.deepEqual(owners.map((r) => r.node!.count), [2, 0]);
    assert.ok(owners.every((r) => r.node!.level === 1 && r.node!.parentKey === 'root:characters'));
    const many = Array.from({ length: 25 }, (_, i) => ({ id: 80000000 + i, name: `Pilot ${i}` }));
    const big = await make([], {}, many); await big.model.expand('root:characters');
    assert.equal(big.model.flatten().filter((r) => r.node?.kind === 'owner').length, 25);
    assert.equal(big.model.node('owner:char:80000024')?.label, 'Pilot 24', 'character 25 is reachable');   // the old test pinned the cap
  });

  test('children are lazy: rows() is called per expanded node, with the owner key and the page size', async () => {
    const { model, calls } = await make([esiRow(90000001, 1), esiRow(90000002, 1)]);
    await model.expand('root:characters');
    assert.equal(calls.length, 0, 'owner nodes come from the character list, not from rows');
    await model.expand('owner:char:90000001');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.ownerKey, 'char:90000001'); assert.equal(calls[0]!.limit, 200);
    await model.expand('owner:char:90000001');   // already loaded
    assert.equal(calls.length, 1);
  });

  test('owner children group by hull class (default) with counts, or flat', async () => {
    const rows = [esiRow(90000001, 1, { hullClass: 'Frigate' }), esiRow(90000001, 2, { hullClass: 'Frigate' }), esiRow(90000001, 3, { hullClass: 'Cruiser' })];
    const { model } = await make(rows);
    await model.expand('root:characters'); await model.expand('owner:char:90000001');
    const groups = model.flatten().filter((r) => r.node?.kind === 'group');
    assert.deepEqual(groups.map((g) => [g.node!.label, g.node!.count]), [['Cruiser', 1], ['Frigate', 2]]);
    await model.expand(groups[1]!.node!.key);
    assert.equal(model.flatten().filter((r) => r.node?.kind === 'fit').length, 2);
    model.setGrouping('flat');
    assert.equal(model.flatten().filter((r) => r.node?.kind === 'group').length, 0);
    assert.equal(model.flatten().filter((r) => r.node?.kind === 'fit').length, 3);
  });

  test('owner children in pages: a second page loads through the cursor only when the index is reached', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => esiRow(90000001, i, { name: `Fit ${String(i).padStart(3, '0')}`, hullClass: 'Frigate' }));
    const { model, calls } = await make(rows);
    model.setGrouping('flat');
    await model.expand('root:characters'); await model.expand('owner:char:90000001');
    assert.equal(calls.length, 1);
    const flat = model.flatten();
    assert.equal(flat.length, 5 + 2 + 450, 'two owners plus all 450 children (loaded or skeleton)');
    assert.equal(flat.filter((r) => r.node === null).length, 250);
    const idx = flat.findIndex((r) => r.node?.label === 'Fit 000') + 250;
    await model.ensureLoaded(idx);
    assert.equal(calls.length, 2); assert.equal(calls[1]!.cursor, '200');
    assert.equal(model.flatten()[idx]!.node!.label, 'Fit 250');
    await model.ensureLoaded(idx);
    assert.equal(calls.length, 2, 'already loaded');
  });

  test('gaps suspicion tree.ts: a store page with a cursor and no rows ends ensureLoaded instead of spinning', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => esiRow(90000001, i, { name: `Fit ${String(i).padStart(3, '0')}`, hullClass: 'Frigate' }));
    const fs = fakeStore(rows); let calls = 0; let stuck = false;
    const real = fs.store.rows.bind(fs.store);
    fs.store.rows = async (q: RowsQ) => { calls++; if (calls > 50) throw new Error('spinning'); return stuck ? { rows: [], cursor: '200', total: 450 } : real(q); };
    const model = createTreeModel({ store: fs.store as never, characters: CHARS, now: () => NOW });
    await model.init(); model.setGrouping('flat');
    await model.expand('root:characters'); await model.expand('owner:char:90000001');
    const idx = model.flatten().findIndex((r) => r.node === null);
    stuck = true;
    await model.ensureLoaded(idx);
    assert.ok(calls <= 5, `asked the store ${calls} times`);
  });

  test('Opus review of the fit manager package, Minor 4: a store that answers {rows: [], cursor: same} forever ends the load-all loop of hullClass grouping', async () => {
    const fs = fakeStore([esiRow(90000001, 1, { hullClass: 'Frigate' })]); let calls = 0; let stuck = false;
    const real = fs.store.rows.bind(fs.store);
    fs.store.rows = async (q: RowsQ) => { if (!stuck) return real(q); calls++; if (calls > 50) throw new Error('spinning'); return { rows: [], cursor: '200', total: 450 }; };
    const model = createTreeModel({ store: fs.store as never, characters: CHARS, now: () => NOW });
    await model.init();
    await model.expand('root:characters'); stuck = true;
    await model.expand('owner:char:90000001');
    assert.ok(calls <= 5, `asked the store ${calls} times`);
  });

  test('aria-setsize comes from counts, aria-posinset from the position, not from the loaded children', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => esiRow(90000001, i, { name: `Fit ${i}` }));
    const { model } = await make(rows);
    model.setGrouping('flat');
    await model.expand('root:characters'); await model.expand('owner:char:90000001');
    const flat = model.flatten();
    const first = flat.find((r) => r.node?.kind === 'fit')!;
    assert.equal(first.setsize, 450); assert.equal(first.posinset, 1); assert.equal(first.level, 2);
    const skel = flat.filter((r) => r.node === null)[0]!;
    assert.equal(skel.setsize, 450); assert.equal(skel.posinset, 201);
    const local = flat.find((r) => r.node?.key === 'root:local')!;
    assert.equal(local.setsize, 5); assert.equal(local.posinset, 5);
    assert.ok(flat.every((r, i) => r.index === i));
  });

  test('Corporation and Alliance: collections with badges, then doctrines, then fits', async () => {
    const collections: Collection[] = [{ id: 'c1', root: 'corporation', label: 'Corp doctrines', importedAt: '2026-10-28T10:00:00Z', doctrines: ['Armor Cruisers', 'Shield Frigates'] },
      { id: 'a1', root: 'alliance', label: 'Alliance set', importedAt: '2025-10-01T10:00:00Z', doctrines: [] }];
    const rows = [collRow('c1', 1, 'Armor Cruisers'), collRow('c1', 2, 'Armor Cruisers'), collRow('c1', 3, 'Shield Frigates'), collRow('a1', 1, undefined, 'alliance')];
    const { model, calls } = await make(rows, { collections });
    await model.expand('root:corporation');
    const c = model.node('coll:c1')!;
    assert.equal(c.kind, 'collection'); assert.equal(c.label, 'Corp doctrines'); assert.equal(c.count, 3);
    assert.deepEqual(c.badges.map((b) => b.text), ['Imported 28 Oct', 'Not live']);
    assert.equal(model.node('coll:a1'), undefined, 'the alliance collection is under Alliance');
    await model.expand('coll:c1');
    assert.equal(calls.at(-1)!.collectionId, 'c1');
    const docs = model.flatten().filter((r) => r.node?.kind === 'doctrine');
    assert.deepEqual(docs.map((d) => [d.node!.label, d.node!.count]), [['Armor Cruisers', 2], ['Shield Frigates', 1]]);
    await model.expand(docs[0]!.node!.key);
    assert.equal(model.flatten().filter((r) => r.node?.kind === 'fit').length, 2);
    await model.expand('root:alliance');
    assert.equal(model.node('coll:a1')!.badges[0]!.text, 'Imported Oct 2025');
  });

  test('Community: source nodes from the owner counts (src:), fits carry the source badge', async () => {
    const { model, calls } = await make([srcRow('EVE Workbench', 1), srcRow('EVE Workbench', 2), srcRow('Abysstracker', 1)]);
    await model.expand('root:community');
    assert.deepEqual(model.flatten().filter((r) => r.node?.kind === 'source').map((r) => [r.node!.label, r.node!.count]), [['Abysstracker', 1], ['EVE Workbench', 2]]);
    await model.expand('src:EVE Workbench');
    assert.equal(calls.at(-1)!.ownerKey, 'src:EVE Workbench'); assert.equal(calls.at(-1)!.root, 'community');
    const fit = model.flatten().find((r) => r.node?.kind === 'fit')!.node!;
    assert.equal(fit.badges[0]!.text, 'EVE Workbench');
  });

  test('Community: a stored source key shows its display name, the key stays raw (CREDITS)', async () => {
    const { model, calls } = await make([srcRow('workbench', 1), srcRow('workbench', 2), srcRow('Fixture Workbench', 1)]);
    await model.expand('root:community');
    const wb = model.node('src:workbench')!;
    assert.equal(wb.key, 'src:workbench'); assert.equal(wb.label, 'EVE Workbench'); assert.equal(wb.count, 2);
    const fw = model.node('src:Fixture Workbench')!;
    assert.equal(fw.key, 'src:Fixture Workbench'); assert.equal(fw.label, 'Fixture Workbench');
    await model.expand('src:workbench');
    assert.equal(calls.at(-1)!.ownerKey, 'src:workbench');
  });

  test('Community: folders sort by the shown label, not the raw key (CREDITS)', async () => {
    // raw-key order is abysstracker, Fixture Hub, workbench; label order is Abyss Tracker, EVE Workbench, Fixture Hub
    const { model } = await make([srcRow('workbench', 1), srcRow('abysstracker', 1), srcRow('Fixture Hub', 1)]);
    await model.expand('root:community');
    assert.deepEqual(model.flatten().filter((r) => r.node?.kind === 'source').map((r) => r.node!.label), ['Abyss Tracker', 'EVE Workbench', 'Fixture Hub']);
  });

  test('Community: the source filter lists the display name once and still selects the rows (CREDITS)', async () => {
    const { model } = await make([srcRow('workbench', 1), srcRow('workbench', 2)]);
    await model.expand('root:community'); await model.expand('src:workbench');
    const fitIds = () => model.flatten().filter((r) => r.node?.kind === 'fit').map((r) => r.node!.row!.id).sort();
    assert.deepEqual(model.filterOptions().sources, ['EVE Workbench']);
    model.setFilter({ source: ['EVE Workbench'] }); assert.deepEqual(fitIds(), ['src-workbench-1', 'src-workbench-2']);
    model.setFilter({ source: ['workbench'] }); assert.deepEqual(fitIds(), []);
  });

  test('Local children: Drafts, folders, Unfiled; folders nest, Draft rows carry the Draft badge', async () => {
    const folders: Folder[] = [{ id: 'f1', parentId: null, name: 'PvP' }, { id: 'f2', parentId: 'f1', name: 'Frigates' }];
    const rows = [lr('d1', { kind: 'draft' }), lr('a', { folderId: 'f1' }), lr('b', { folderId: 'f2' }), lr('c'), lr('d')];
    const { model, calls } = await make(rows, { folders });
    await model.expand('root:local');
    const kids = model.flatten().filter((r) => r.node?.parentKey === 'root:local').map((r) => [r.node!.kind, r.node!.label, r.node!.count]);
    assert.deepEqual(kids, [['folder', 'Drafts', 1], ['folder', 'PvP', 1], ['folder', 'Unfiled', 2]]);
    await model.expand('folder:@drafts');
    assert.equal(calls.at(-1)!.folderId, DRAFTS_ID);
    assert.ok(model.node('fit:d1')!.badges.some((b) => b.text === 'Draft'));
    await model.expand('folder:f1');
    assert.equal(calls.at(-1)!.folderId, 'f1');
    const inner = model.flatten().filter((r) => r.node?.parentKey === 'folder:f1').map((r) => [r.node!.kind, r.node!.label]);
    assert.deepEqual(inner, [['folder', 'Frigates'], ['fit', 'a']], 'sub-folders first, then the fits of the folder');
    await model.expand('folder:@unfiled');
    assert.equal(calls.at(-1)!.folderId, UNFILED_ID);
  });

  test('KI-12: a Local collection is a collection node under Local and holds its fits; Unfiled does not list them', async () => {
    const folders: Folder[] = [{ id: 'f1', parentId: null, name: 'PvP' }];
    const collections: Collection[] = [{ id: 'lz', root: 'local', label: 'Zeta set', importedAt: '2026-12-01T10:00:00Z', doctrines: [] },
      { id: 'la', root: 'local', label: 'Alpha set', importedAt: '2026-12-02T10:00:00Z', doctrines: [] },
      { id: 'c1', root: 'corporation', label: 'Corp doctrines', importedAt: '2026-10-28T10:00:00Z', doctrines: [] }];
    const rows = [lr('d1', { kind: 'draft' }), lr('a', { folderId: 'f1' }), lr('plain'), collRow('lz', 1, undefined, 'local'), collRow('lz', 2, undefined, 'local'), collRow('la', 1, undefined, 'local'), collRow('c1', 1, undefined)];
    const { model, calls } = await make(rows, { folders, collections });
    await model.expand('root:local');
    const kids = model.flatten().filter((r) => r.node?.parentKey === 'root:local').map((r) => [r.node!.kind, r.node!.label, r.node!.count]);
    assert.deepEqual(kids, [['folder', 'Drafts', 1], ['folder', 'PvP', 1], ['collection', 'Alpha set', 1], ['collection', 'Zeta set', 2], ['folder', 'Unfiled', 1]],
      'Drafts, folders, Local collections by label, Unfiled last');
    assert.equal(model.node('coll:lz')!.key, 'coll:lz'); assert.ok(model.node('coll:lz')!.badges.length > 0, 'the collection badges of corporation and alliance');
    assert.equal(model.node('coll:c1'), undefined, 'a corporation collection stays under Corporation');
    await model.expand('coll:lz');
    assert.equal(calls.at(-1)!.collectionId, 'lz');
    assert.deepEqual(model.flatten().filter((r) => r.node?.parentKey === 'coll:lz').map((r) => r.node!.key), ['fit:col-lz-1', 'fit:col-lz-2']);
    await model.expand('folder:@unfiled');
    assert.deepEqual(model.flatten().filter((r) => r.node?.parentKey === 'folder:@unfiled').map((r) => r.node!.key), ['fit:plain']);
  });

  test('A: a draft that is listed in Drafts and in its results folder has a key of its own in each place, so the view never moves one element between them', async () => {
    const folders: Folder[] = [{ id: 'res', parentId: null, name: 'Conversion results' }];
    const rows = [lr('d1', { kind: 'draft', folderId: 'res' }), lr('d2', { kind: 'draft', folderId: 'res' }), lr('d3', { kind: 'draft' })];
    const { model } = await make(rows, { folders });
    await model.expand('root:local'); await model.expand('folder:@drafts'); await model.expand('folder:res');
    const keys = model.flatten().map((r) => r.node?.key ?? '<skel>');
    assert.equal(new Set(keys).size, keys.length, `unique keys: ${keys.join(' ')}`);
    const under = (p: string) => model.flatten().filter((r) => r.node?.parentKey === p && r.node.kind === 'fit').map((r) => r.node!.label);
    assert.deepEqual(under('folder:@drafts'), ['d1', 'd2', 'd3']);
    assert.deepEqual(under('folder:res'), ['d1', 'd2']);
    assert.equal(model.node('fit:d1')!.parentKey, 'folder:@drafts', 'the node of the id is the first place');
  });

  test('folders go at most 4 levels deep: a fifth level is refused', () => {
    const f = (id: string, parentId: string | null): Folder => ({ id, parentId, name: id });
    const chain = [f('l1', null), f('l2', 'l1'), f('l3', 'l2'), f('l4', 'l3')];
    assert.equal(canAddFolder([], null), true);
    assert.equal(canAddFolder(chain, 'l3'), true, 'a fourth level may be added under level 3');
    assert.equal(canAddFolder(chain, 'l4'), false, 'a fifth level may not');
  });

  test('delete is allowed for local and imported rows; an in-game row and a community row never', () => {
    assert.equal(canDelete(lr('a')), true);
    assert.equal(canDelete(collRow('c1', 1, undefined)), true);
    assert.equal(canDelete(collRow('a1', 1, undefined, 'alliance')), true);
    assert.equal(canDelete(esiRow(1, 1)), false);
  });

  test('a community row cannot be deleted (coordinator 2026-11-09, over the owner note of 2026-11-04): Del and the menu agree', () => {
    assert.equal(canDelete(lr('s', { root: 'community', ownerKey: 'src:Hub' })), false);
  });

  test('Also in N from designCounts: three copies of a design show "Also in 2"; a fit alone shows none', async () => {
    const a = lr('a', { designKey: 'dk-shared' }); const b = lr('b', { designKey: 'dk-alone' });
    const { model } = await make([a, b], { dupes: { 'dk-shared': 3 } });
    await model.expand('root:local'); await model.expand('folder:@unfiled');
    assert.ok(model.node('fit:a')!.badges.some((x) => x.text === 'Also in 2'));
    assert.ok(!model.node('fit:b')!.badges.some((x) => x.kind === 'alsoIn'));
  });
});

describe('filters (10.2)', () => {
  const rows = [
    lr('a', { hullClass: 'Frigate', tags: ['pvp'] }), lr('b', { hullClass: 'Cruiser', tags: ['pve', 'pvp'] }),
    lr('c', { hullClass: 'Cruiser', tags: [] }), lr('d', { hullClass: 'Frigate', tags: ['pve'] }),
  ];

  test('matchesFilter: hull class, tag, source and Does not fit combine with AND', () => {
    const a = rows[0]!;
    assert.equal(matchesFilter(a, {}, { doesNotFit: false, sourceText: 'Local' }), true);
    assert.equal(matchesFilter(a, { hullClass: ['Frigate'] }, { doesNotFit: false, sourceText: 'Local' }), true);
    assert.equal(matchesFilter(a, { hullClass: ['Cruiser'] }, { doesNotFit: false, sourceText: 'Local' }), false);
    assert.equal(matchesFilter(a, { tag: ['pvp'] }, { doesNotFit: false, sourceText: 'Local' }), true);
    assert.equal(matchesFilter(a, { tag: ['pve'] }, { doesNotFit: false, sourceText: 'Local' }), false);
    assert.equal(matchesFilter(a, { source: ['In game'] }, { doesNotFit: false, sourceText: 'Local' }), false);
    assert.equal(matchesFilter(a, { source: ['Local'] }, { doesNotFit: false, sourceText: 'Local' }), true);
    assert.equal(matchesFilter(a, { doesNotFit: true }, { doesNotFit: false, sourceText: 'Local' }), false);
    assert.equal(matchesFilter(a, { doesNotFit: true, tag: ['pvp'] }, { doesNotFit: true, sourceText: 'Local' }), true);
  });

  test('the model hides non-matching fits, counts what remains, and reports an empty result (LB-22)', async () => {
    const { model } = await make(rows);
    await model.expand('root:local'); await model.expand('folder:@unfiled');
    const fitIds = () => model.flatten().filter((r) => r.node?.kind === 'fit').map((r) => r.node!.row!.id).sort();
    assert.deepEqual(fitIds(), ['a', 'b', 'c', 'd']);
    model.setFilter({ hullClass: ['Cruiser'] }); assert.deepEqual(fitIds(), ['b', 'c']);
    model.setFilter({ hullClass: ['Cruiser'], tag: ['pvp'] }); assert.deepEqual(fitIds(), ['b']);
    assert.equal(model.filterEmpty(), false);
    model.setFilter({ tag: ['nothing'] }); assert.deepEqual(fitIds(), []); assert.equal(model.filterEmpty(), true);
    model.setFilter({}); assert.equal(model.filterEmpty(), false); assert.equal(fitIds().length, 4);
  });
  test('owner test 2: a filter holds several values (any of them passes); filters together all must pass; an empty list is no filter', async () => {
    const { model } = await make(rows);
    await model.expand('root:local'); await model.expand('folder:@unfiled');
    const fitIds = () => model.flatten().filter((r) => r.node?.kind === 'fit').map((r) => r.node!.row!.id).sort();
    model.setFilter({ hullClass: ['Cruiser', 'Frigate'] }); assert.deepEqual(fitIds(), ['a', 'b', 'c', 'd']);
    model.setFilter({ hullClass: ['Frigate'], tag: ['pve', 'pvp'] }); assert.deepEqual(fitIds(), ['a', 'd']);
    model.setFilter({ tag: ['pve'] }); assert.deepEqual(fitIds(), ['b', 'd']);
    model.setFilter({ tag: ['pve', 'pvp'], hullClass: ['Cruiser'] }); assert.deepEqual(fitIds(), ['b']);
    model.setFilter({ hullClass: [], tag: [], source: [] }); assert.deepEqual(fitIds(), ['a', 'b', 'c', 'd']);
    assert.equal(model.filterEmpty(), false, 'empty lists are not an active filter');
    model.setFilter({ hullClass: ['Cruiser'], tag: ['nothing', 'nowhere'] }); assert.equal(model.filterEmpty(), true);
    const a = rows[0]!;
    assert.equal(matchesFilter(a, { source: ['In game', 'Local'] }, { doesNotFit: false, sourceText: 'Local' }), true);
    assert.equal(matchesFilter(a, { hullClass: [] }, { doesNotFit: false, sourceText: 'Local' }), true);
  });

  test('Does not fit filter follows setDoesNotFit; the badge appears and goes', async () => {
    const { model } = await make(rows);
    await model.expand('root:local'); await model.expand('folder:@unfiled');
    model.setDoesNotFit('b', true);
    assert.ok(model.node('fit:b')!.badges.some((x) => x.text === 'Does not fit'));
    model.setFilter({ doesNotFit: true });
    assert.deepEqual(model.flatten().filter((r) => r.node?.kind === 'fit').map((r) => r.node!.row!.id), ['b']);
    model.setDoesNotFit('b', false);
    assert.equal(model.filterEmpty(), true);
  });

  test('LB-16: setCannotFly puts the badge "Cannot fly" after Draft, instead of "Does not fit"; both are cleared by their own setter', async () => {
    const { model } = await make(rows);
    await model.expand('root:local'); await model.expand('folder:@unfiled');
    const texts = (id: string): string[] => model.node(`fit:${id}`)!.badges.map((x) => x.text);
    model.setCannotFly('b', true);
    assert.ok(texts('b').includes('Cannot fly')); assert.ok(!texts('b').includes('Does not fit'));
    model.setDoesNotFit('b', true);
    assert.ok(texts('b').includes('Cannot fly') && !texts('b').includes('Does not fit'), 'a missing skill is the reason that counts');
    model.setCannotFly('b', false);
    assert.ok(texts('b').includes('Does not fit') && !texts('b').includes('Cannot fly'));
    assert.equal(model.node('fit:b')!.badges.find((x) => x.text === 'Does not fit')!.kind, 'doesNotFit');
    model.setCannotFly('b', true);
    assert.equal(model.node('fit:b')!.badges.find((x) => x.text === 'Cannot fly')!.kind, 'cannotFly');
  });

  test('filterOptions lists the hull classes, tags and sources of the loaded rows, sorted', async () => {
    const { model } = await make(rows);
    await model.expand('root:local'); await model.expand('folder:@unfiled');
    assert.deepEqual(model.filterOptions(), { hullClasses: ['Cruiser', 'Frigate'], tags: ['pve', 'pvp'], sources: ['Local'] });
  });
});

describe('selection (Compare 2-4)', () => {
  test('Space toggles; one pick shows CP-1; two to four can compare', () => {
    const s = createSelection();
    assert.equal(s.canCompare(), false); assert.equal(s.hint(), null);
    assert.deepEqual(s.toggle('a'), { picks: ['a'], message: t('fm.cp.1') });
    assert.equal(s.hint(), 'Pick one more fit to compare (up to 4).'); assert.equal(s.canCompare(), false);
    assert.equal(s.toggle('b').message, null); assert.equal(s.canCompare(), true); assert.equal(s.hint(), null);
    s.toggle('c'); s.toggle('d');
    assert.deepEqual(s.picks(), ['a', 'b', 'c', 'd']); assert.equal(s.canCompare(), true);
  });

  test('the selection has no cap; above 4 the message says how many are picked and Compare is off', () => {
    const s = createSelection(); for (const id of ['a', 'b', 'c', 'd']) s.toggle(id);
    const r = s.toggle('e');
    assert.deepEqual(r, { picks: ['a', 'b', 'c', 'd', 'e'], message: 'Compare holds up to 4 fits. 5 picked.' });
    assert.equal(s.has('a'), true); assert.equal(s.has('e'), true); assert.equal(s.canCompare(), false);
    for (let i = 0; i < 15; i++) s.toggle(`x${i}`);
    assert.equal(s.picks().length, 20); assert.equal(s.hint(), 'Compare holds up to 4 fits. 20 picked.');
    for (const id of s.picks().slice(4)) s.toggle(id);
    assert.equal(s.canCompare(), true); assert.equal(s.hint(), null);
  });
  test('addMany adds only the ids not picked yet, in order, and reports like toggle', () => {
    const s = createSelection(); s.toggle('b');
    assert.deepEqual(s.addMany(['a', 'b', 'c']), { picks: ['b', 'a', 'c'], message: null });
    assert.equal(s.addMany(['d', 'e']).message, 'Compare holds up to 4 fits. 5 picked.');
  });

  test('toggling a picked fit unpicks it; clear (Escape) empties', () => {
    const s = createSelection(); s.toggle('a'); s.toggle('b'); s.toggle('a');
    assert.deepEqual(s.picks(), ['b']); assert.equal(s.hint(), t('fm.cp.1'));
    s.clear(); assert.deepEqual(s.picks(), []);
  });
});

describe('window maths for the virtualised tree (plan 6)', () => {
  test('first = floor(scrollTop / rowPx) - 10 (not below 0), count = ceil(viewport / rowPx) + 20', () => {
    const w = windowFor({ scrollTop: 26 * 1000, viewport: 520, rowPx: 26, total: 20000 });
    assert.equal(w.first, 990); assert.equal(w.count, 40);
    assert.deepEqual(w.indices, Array.from({ length: 40 }, (_, i) => 990 + i));
    const top = windowFor({ scrollTop: 0, viewport: 520, rowPx: 26, total: 20000 });
    assert.equal(top.first, 0); assert.equal(top.count, 40); assert.equal(top.indices.length, 40);
    const compact = windowFor({ scrollTop: 21 * 500 + 5, viewport: 420, rowPx: 21, total: 20000 });
    assert.equal(compact.first, 490); assert.equal(compact.count, 40);
    const odd = windowFor({ scrollTop: 100, viewport: 521, rowPx: 26, total: 20000 });
    assert.equal(odd.first, 3 - 10 < 0 ? 0 : 3 - 10); assert.equal(odd.count, 21 + 20);
  });

  test('the spacer is total x rowPx; the window never reaches past the last row', () => {
    assert.equal(windowFor({ scrollTop: 0, viewport: 520, rowPx: 26, total: 20000 }).spacer, 520000);
    assert.equal(windowFor({ scrollTop: 0, viewport: 420, rowPx: 21, total: 20000 }).spacer, 420000);
    const end = windowFor({ scrollTop: 20000 * 26 - 520, viewport: 520, rowPx: 26, total: 20000 });
    assert.equal(end.first, 19970); assert.equal(end.indices.at(-1), 19999); assert.equal(end.indices.length, 30);
    assert.deepEqual(windowFor({ scrollTop: 0, viewport: 520, rowPx: 26, total: 3 }).indices, [0, 1, 2]);
  });

  test('about 40 rows are mounted at 20,000 rows; the focused row stays mounted when scrolled away', () => {
    const w = windowFor({ scrollTop: 26 * 10000, viewport: 520, rowPx: 26, total: 20000 });
    assert.ok(w.indices.length >= 40 && w.indices.length <= 41);
    const kept = windowFor({ scrollTop: 26 * 10000, viewport: 520, rowPx: 26, total: 20000, focusIndex: 5 });
    assert.equal(kept.indices.length, w.indices.length + 1);
    assert.ok(kept.indices.includes(5));
    assert.deepEqual([...kept.indices], [...kept.indices].sort((a, b) => a - b));
    const inside = windowFor({ scrollTop: 26 * 10000, viewport: 520, rowPx: 26, total: 20000, focusIndex: 10005 });
    assert.equal(inside.indices.length, w.indices.length);
  });

  test('the model flattens 20,000 rows by counts; only the pages the window reaches are read', async () => {
    const rows = Array.from({ length: 20000 }, (_, i) => lr(`f${String(i).padStart(5, '0')}`, { name: `Fit ${String(i).padStart(5, '0')}` }));
    const { model, calls } = await make(rows);
    await model.expand('root:local'); await model.expand('folder:@unfiled');
    assert.equal(calls.length, 1);
    const flat = model.flatten();
    assert.equal(flat.length, 5 + 2 + 20000);   // five roots, Drafts, Unfiled, the fits
    assert.equal(flat.filter((r) => r.node === null).length, 20000 - 200);
    const w = windowFor({ scrollTop: 26 * 7, viewport: 520, rowPx: 26, total: flat.length });
    await model.ensureLoaded(w.indices.at(-1)!);
    assert.equal(calls.length, 1, 'the first page covers the top window');
    const last = flat.length - 1;
    await model.ensureLoaded(last);
    assert.equal(calls.length, 100, '20,000 rows in pages of 200');
    const after = model.flatten();
    assert.equal(after.filter((r) => r.node === null).length, 0);
    assert.equal(after[last]!.posinset, 20000); assert.equal(after[last]!.setsize, 20000);
  });
});

describe('type-ahead over the model (19)', () => {
  const frow = (i: number, label: string | null): FlatRow => ({ index: i, node: label === null ? null : ({ key: `k${i}`, kind: 'fit', label, parentKey: null, level: 1, count: null, badges: [], expandable: false, expanded: false } as never), level: 1, setsize: 4, posinset: i + 1 });
  const rows = [frow(0, 'Alpha'), frow(1, 'Beta'), frow(2, 'Bravo'), frow(3, null), frow(4, 'Charlie')];

  test('one letter moves to the next match after the focused row and wraps', () => {
    assert.equal(typeAhead(rows, 'b', 0), 1);
    assert.equal(typeAhead(rows, 'B', 1), 2);
    assert.equal(typeAhead(rows, 'b', 2), 1);
  });

  test('a longer prefix refines from the focused row itself; no match gives -1; skeletons never match', () => {
    assert.equal(typeAhead(rows, 'br', 1), 2);
    assert.equal(typeAhead(rows, 'br', 2), 2);
    assert.equal(typeAhead(rows, 'zz', 0), -1);
    assert.equal(typeAhead(rows, 'c', 0), 4);
  });

  test('it searches rows outside any DOM window: 2,000 loaded rows', async () => {
    const rows2 = Array.from({ length: 2000 }, (_, i) => lr(`f${i}`, { name: i === 1500 ? 'Zeta target' : `Fit ${i}` }));
    const { model } = await make(rows2);
    await model.expand('root:local'); await model.expand('folder:@unfiled'); await model.ensureLoaded(2000);
    const flat = model.flatten();
    assert.equal(typeAhead(flat, 'zeta', 0), flat.findIndex((r) => r.node?.label === 'Zeta target'));
  });
});

describe('keys', () => {
  test('* expands all siblings of a node', async () => {
    const { model } = await make([lr('a')]);
    await model.expandSiblings('root:local');
    assert.equal(model.node('root:local')!.expanded, true);
    assert.equal(model.node('root:characters')!.expanded, true);
    assert.equal(model.node('root:community')!.expanded, true);
  });
});

describe('L3 review #21: updateRows', () => {
  test('swaps a loaded row in place without reading rows; refuses a row that is not loaded or moved', async () => {
    const a = lr('a', { name: 'Alpha', designKey: 'dk-a' }); const b = lr('b', { name: 'Beta', designKey: 'dk-a' });
    const { model, calls } = await make([a, b]);
    await model.expand('root:local'); await model.expand(`folder:${UNFILED_ID}`);
    const before = calls.length;
    assert.equal(await model.updateRows([{ ...a, name: 'Alpha 2', hash: 'h2', designKey: 'dk-new' }]), true);
    assert.equal(calls.length, before, 'no rows read');
    assert.ok(labels(model).includes('Alpha 2') && !labels(model).includes('Alpha'));
    assert.equal(model.node('fit:a')!.row!.hash, 'h2');
    assert.equal(await model.updateRows([lr('zz')]), false, 'not loaded');
    assert.equal(await model.updateRows([{ ...a, folderId: 'f9' }]), false, 'moved to another folder');
    assert.equal(model.node('fit:a')!.row!.hash, 'h2', 'a refusal changes nothing');
  });
});

describe('reveal (MN-8: Enter on a place of the Also in N list)', () => {
  const cols: Collection[] = [{ id: 'c1', root: 'corporation', label: 'Doctrines', importedAt: '2026-11-01T00:00:00Z', doctrines: ['Shield Gila'] }];
  test('opens root, collection and doctrine of a collapsed place and gives the row key', async () => {
    const target = collRow('c1', 7, 'Shield Gila');
    const { model } = await make([collRow('c1', 1, undefined), target], { collections: cols });
    assert.equal(await model.reveal(target), `fit:${target.id}`);
    assert.ok(model.flatten().some((r) => r.node?.key === `fit:${target.id}`));
    assert.equal(model.node('root:corporation')!.expanded, true);
  });
  test('a nested folder opens its ancestors; Drafts and Unfiled open too', async () => {
    const folders: Folder[] = [{ id: 'f1', parentId: null, name: 'PvE' }, { id: 'f2', parentId: 'f1', name: 'Abyss' }];
    const deep = lr('deep', { folderId: 'f2' }); const draft = lr('dr', { kind: 'draft' });
    const { model } = await make([deep, draft, lr('plain')], { folders });
    assert.equal(await model.reveal(deep), 'fit:deep');
    assert.equal(model.node('folder:f1')!.expanded, true);
    assert.equal(await model.reveal(draft), 'fit:dr');
    assert.equal(await model.reveal(lr('plain')), 'fit:plain');
  });
  test('KI-12: a fit imported into Local with a collection label is revealed under its collection node, not Unfiled', async () => {
    const collections: Collection[] = [{ id: 'lc', root: 'local', label: 'FMR ki12 set', importedAt: '2026-12-16T10:00:00Z', doctrines: [] }];
    const target = collRow('lc', 1, undefined, 'local');
    const { model } = await make([lr('plain'), target], { collections });
    assert.equal(await model.reveal(target), `fit:${target.id}`);
    assert.equal(model.node(`fit:${target.id}`)!.parentKey, 'coll:lc');
    assert.equal(model.node('coll:lc')!.expanded, true); assert.equal(model.node('root:local')!.expanded, true);
    assert.equal(model.node('folder:@unfiled')!.expanded, false, 'Unfiled is not the place of a collection fit');
  });
  test('KI-12: a Local collection fit with a doctrine is revealed under its doctrine node; a corporation doctrine fit still is', async () => {
    const collections: Collection[] = [
      { id: 'lc', root: 'local', label: 'Local set', importedAt: '2026-12-16T10:00:00Z', doctrines: ['Shield'] },
      { id: 'cc', root: 'corporation', label: 'Corp set', importedAt: '2026-12-16T10:00:00Z', doctrines: ['Shield'] },
    ];
    const local = collRow('lc', 1, 'Shield', 'local'); const corp = collRow('cc', 2, 'Shield');
    const { model } = await make([lr('plain'), local, corp], { collections });
    assert.equal(await model.reveal(local), `fit:${local.id}`);
    assert.equal(model.node('doc:coll:lc:Shield')!.expanded, true);
    assert.equal(await model.reveal(corp), `fit:${corp.id}`);
  });
  test('KI-12 folder only: a Local collection fit moved into a folder leaves the collection node (count and children) and is revealed in its folder', async () => {
    const folders: Folder[] = [{ id: 'f1', parentId: null, name: 'PvP' }];
    const collections: Collection[] = [{ id: 'lc', root: 'local', label: 'Local set', importedAt: '2026-12-16T10:00:00Z', doctrines: ['Shield'] },
      { id: 'cc', root: 'corporation', label: 'Corp set', importedAt: '2026-12-16T10:00:00Z', doctrines: [] }];
    const stay = collRow('lc', 1, undefined, 'local'); const stayDoc = collRow('lc', 2, 'Shield', 'local');
    const moved = { ...collRow('lc', 3, 'Shield', 'local'), folderId: 'f1' }; const corp = collRow('cc', 1, undefined);
    const { model, calls } = await make([stay, stayDoc, moved, corp], { folders, collections });
    await model.expand('root:local');
    assert.equal(model.node('coll:lc')!.count, 2, 'the collection count leaves out the moved fit');
    assert.equal(model.node('folder:f1')!.count, 1, 'the folder counts it');
    await model.expand('coll:lc');
    assert.deepEqual({ collectionId: calls.at(-1)!.collectionId, folderId: calls.at(-1)!.folderId }, { collectionId: 'lc', folderId: null });
    const under = model.flatten().filter((r) => r.node?.parentKey === 'coll:lc').map((r) => [r.node!.kind, r.node!.label, r.node!.count]);
    assert.deepEqual(under, [['doctrine', 'Shield', 1], ['fit', stay.name, null]], 'the doctrine node counts the fit that stayed only');
    await model.expand('doc:coll:lc:Shield');
    assert.deepEqual(model.flatten().filter((r) => r.node?.parentKey === 'doc:coll:lc:Shield').map((r) => r.node!.key), [`fit:${stayDoc.id}`]);
    assert.equal(await model.reveal(moved), `fit:${moved.id}`);
    assert.equal(model.node(`fit:${moved.id}`)!.parentKey, 'folder:f1');
    await model.expand('root:corporation'); await model.expand('coll:cc');
    assert.equal(model.node('coll:cc')!.count, 1); assert.equal(calls.at(-1)!.folderId, undefined, 'a corporation collection loads as before');
  });
  test('KI-12: the Move dialog place of a Local collection fit with no folder is none, not Unfiled', () => {
    assert.equal(movePlace(collRow('lc', 1, undefined, 'local')), null);
    assert.equal(movePlace(lr('plain')), UNFILED_ID);
    assert.equal(movePlace(lr('dr', { kind: 'draft' })), DRAFTS_ID);
    assert.equal(movePlace(lr('in', { folderId: 'f1' })), 'f1');
  });
  test('loads pages until a row far down the owner is held, and opens its hull class group', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => esiRow(90000001, i, { hullClass: i === 11 ? 'Cruiser' : 'Frigate' }));
    const { model } = await make(rows, {}, CHARS, 5);
    assert.equal(await model.reveal(rows[11]!), 'fit:esi-90000001-11');
    assert.equal(model.node('grp:owner:char:90000001:Cruiser')!.expanded, true);
  });
  test('a row the filter hides, or one the tree does not hold, gives null', async () => {
    const a = lr('a', { tags: ['x'] }); const { model } = await make([a, lr('b')]);
    model.setFilter({ tag: ['x'] });
    assert.equal(await model.reveal(lr('b')), null);
    assert.equal(await model.reveal(lr('nowhere', { folderId: 'missing' })), null);
  });
});
