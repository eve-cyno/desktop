// Library operations behind the library's menus: folders (create, rename), Move to folder, Rename of a Local fit, and the batch sources of
// "Convert for {character}…". Plain functions over the store; the app gives the closures. No skill, implant or per-character result passes here (privacy).
import type { BatchFit, BatchSource } from '../logic/batch.js';
import { type Folder, type FitBody, type Draft, type LibraryRow } from '../logic/model.js';
import { t } from '../logic/strings.js';
import { canAddFolder, collectionQuery, DRAFTS_ID, UNFILED_ID } from '../logic/tree.js';
import type { LibraryStore } from '../store/types.js';

const MAX_NAME = 80;

/** `gone`: the folder was deleted behind the dialog's back; there is nothing to say about it. */
export type FolderOutcome = { kind: 'ok'; folder: Folder } | { kind: 'error'; text: string } | { kind: 'gone' };

export interface LibOpsCtx {
  store(): LibraryStore;
  newId(): string;
  /** Every row a query lists (all pages). */
  rows(q: { root?: LibraryRow['root']; ownerKey?: string; collectionId?: string; folderId?: string | null }): Promise<LibraryRow[]>;
  reload(): Promise<void>;
  /** A stored fit, row and body. */
  loadFit(id: string): Promise<{ row: LibraryRow; body: FitBody | Draft } | null>;
  /** The open editor learns of a row changed behind its back. */
  rowChanged(id: string, patch: { folderId?: string | null; name?: string; tags?: readonly string[] }): void;
  ownerOf(row: LibraryRow): number | null;
  /** The clock of the page: a row changed here (moved, tagged, renamed) gets its `updatedAt`, so an older write that is still out cannot be taken for the newer one. */
  now(): Date;
}

export interface LibOps {
  folders(): Promise<Folder[]>;
  createFolder(parentId: string | null, name: string): Promise<FolderOutcome>;
  renameFolder(id: string, name: string): Promise<FolderOutcome>;
  /** Puts rows in a Local folder (null: Unfiled for a fit, Drafts for a draft). */
  moveRows(rows: readonly LibraryRow[], folderId: string | null): Promise<void>;
  /** Sets the tags of a row. An in-game fit keeps them in the ESI overlay (no draft, the numbers stay as read); a Local fit keeps them in the row. */
  setTags(row: LibraryRow, tags: readonly string[]): Promise<void>;
  /** A Local fit or draft gets a new name. False when the row is gone or not Local. */
  renameRow(row: LibraryRow, name: string): Promise<boolean>;
  /** The fits of a Convert source: one row, the checked rows (their bodies only), a folder with its sub folders, or a collection. */
  batchSource(from: { row: LibraryRow } | { rows: readonly LibraryRow[]; label: string } | { folderId: string; label: string } | { collectionId: string; label: string }): Promise<BatchSource>;
}

const clean = (name: string): string => name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

/** What a Convert source needs of a stored fit; the link back is the source reference and hash, none for an in-game fit (its link is the owned `origins` table's). */
export function batchFitOf(row: LibraryRow, body: FitBody | Draft): BatchFit {
  return { ref: row.id, fit: body.fit, name: row.name, description: body.description, origin: row.provenance.ref.kind === 'esi' ? null : { ref: row.provenance.ref, hash: row.hash } };
}

export function createLibOps(ctx: LibOpsCtx): LibOps {
  let tagTail: Promise<void> = Promise.resolve();                    // tag writes of one session go one after the other: the last one typed is the last one stored
  const taken = (list: readonly Folder[], parentId: string | null, name: string, except?: string): boolean =>
    list.some((f) => f.parentId === parentId && f.id !== except && f.name === name);

  async function fitsIn(root: Folder['id'] | null, all: readonly Folder[]): Promise<LibraryRow[]> {
    const ids = new Set<string>();
    const walk = (id: string): void => { ids.add(id); for (const f of all) if (f.parentId === id) walk(f.id); };
    if (root !== null) walk(root);
    const out: LibraryRow[] = [];
    for (const id of ids) out.push(...await ctx.rows({ root: 'local', folderId: id }));
    return out;
  }

  return {
    folders: () => ctx.store().folders.list(),
    async createFolder(parentId, raw) {
      const name = clean(raw);
      const all = await ctx.store().folders.list();
      if (!canAddFolder(all, parentId)) return { kind: 'error', text: t('fm.mn.4.deep') };
      if (taken(all, parentId, name)) return { kind: 'error', text: t('fm.mn.4.taken', { name }) };
      const folder: Folder = { id: ctx.newId(), parentId, name };
      await ctx.store().folders.put(folder, null);
      await ctx.reload();
      return { kind: 'ok', folder };
    },
    async renameFolder(id, raw) {
      const name = clean(raw);
      const all = await ctx.store().folders.list();
      const f = all.find((x) => x.id === id);
      if (f === undefined) return { kind: 'gone' };
      if (taken(all, f.parentId, name, id)) return { kind: 'error', text: t('fm.mn.4.taken', { name }) };
      const next: Folder = { ...f, name };
      await ctx.store().folders.put(next, null);
      await ctx.reload();
      return { kind: 'ok', folder: next };
    },
    async moveRows(rows, folderId) {
      const dest = folderId === DRAFTS_ID || folderId === UNFILED_ID ? null : folderId;
      for (const r of rows) {
        const got = await ctx.loadFit(r.id);
        if (got === null) continue;
        const next: LibraryRow = { ...got.row, folderId: dest, updatedAt: ctx.now().toISOString() };
        await ctx.store().put([{ row: next, body: got.body as FitBody, owner: ctx.ownerOf(next) }]);
        const ref = next.provenance.ref;
        if (ref.kind === 'esi') await ctx.store().overlays.put({ key: `esi/${ref.characterId}/${next.hash}/${next.name}`, tags: next.tags, folderId: dest }, ref.characterId);
        ctx.rowChanged(r.id, { folderId: dest });
      }
      await ctx.reload();
    },
    setTags(row, tags) {
      const run = async (): Promise<void> => {
        const got = await ctx.loadFit(row.id);
        if (got === null) return;
        const next: LibraryRow = { ...got.row, tags: [...tags], updatedAt: ctx.now().toISOString() };
        await ctx.store().put([{ row: next, body: got.body as FitBody, owner: ctx.ownerOf(next) }]);
        const ref = next.provenance.ref;
        if (ref.kind === 'esi') await ctx.store().overlays.put({ key: `esi/${ref.characterId}/${next.hash}/${next.name}`, tags: next.tags, folderId: next.folderId }, ref.characterId);
        await ctx.reload();                                          // the open editor already shows these tags (the caller set them first); an older queued write must not push its list back
      };
      const turn = tagTail.then(run, run);
      tagTail = turn.catch(() => undefined);
      return turn;
    },
    async renameRow(row, raw) {
      const name = clean(raw);
      if (row.root !== 'local' || name === '') return false;
      const got = await ctx.loadFit(row.id);
      if (got === null) return false;
      await ctx.store().put([{ row: { ...got.row, name, updatedAt: ctx.now().toISOString() }, body: { ...got.body, name } as FitBody, owner: null }]);
      ctx.rowChanged(row.id, { name });
      await ctx.reload();
      return true;
    },
    async batchSource(from) {
      let label: string; let rows: LibraryRow[];
      if ('row' in from) { label = from.row.name; rows = [from.row]; }
      else if ('rows' in from) { label = from.label; rows = [...from.rows]; }
      else if ('collectionId' in from) {                            // The query of the collection node, so Convert takes what the node lists
        label = from.label;
        const col = await ctx.store().collections.get(from.collectionId);
        rows = col === null ? [] : await ctx.rows(collectionQuery(col));
      }
      else { label = from.label; rows = await fitsIn(from.folderId, await ctx.store().folders.list()); }
      const fits: BatchFit[] = [];
      for (const r of rows) { const body = await ctx.store().body(r.id); if (body !== null) fits.push(batchFitOf(r, body)); }   // the row is in hand: one body read each, never a scan of the library
      return { label, fits };
    },
  };
}
