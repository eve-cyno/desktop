// The "Also in N" list: where else the same design is stored. One line per place: `{ship} · {fit name}`, under it `{root} › {owner or collection}`,
// and the source badge. Pure: the caller gives the folders, collections and characters it knows.
import { sourceBadge } from './badges.js';
import { sourceLabel } from './sources.js';
import type { Collection, Folder, LibraryRow } from './model.js';
import { t } from './strings.js';
import { DRAFTS_ID, UNFILED_ID } from './tree.js';

export const PATH_SEP = ' › ';
/** The first page of the list and the pages "Show {n} more" loads. */
export const ALSO_FIRST = 5;
export const ALSO_MORE = 50;

const SOURCE_ICON: Record<string, string> = { esi: '◎', file: '⇣', dataapi: '⦾' };

export interface AlsoInPlace {
  row: LibraryRow;
  /** The place line: root, then the owner, the collection (and doctrine) or the folders. */
  path: string;
  badge: { icon: string; text: string; tooltip?: string };
}
export interface AlsoInKnown { folders: readonly Folder[]; collections: readonly Collection[]; characters: ReadonlyArray<{ id: number; name: string }> }

const rootLabel = (r: LibraryRow): string => t(`fm.tr.${r.root}` as 'fm.tr.local');

function folderPath(row: LibraryRow, folders: readonly Folder[]): string[] {
  if (row.folderId === null) return [row.kind === 'draft' ? t('fm.tr.drafts') : t('fm.tr.unfiled')];
  const out: string[] = [];
  const seen = new Set<string>();
  for (let id: string | null = row.folderId; id !== null && !seen.has(id) && id !== DRAFTS_ID && id !== UNFILED_ID; ) {
    seen.add(id);
    const f = folders.find((x) => x.id === id);
    if (f === undefined) break;
    out.unshift(f.name); id = f.parentId;
  }
  return out;
}

export function alsoInPlace(row: LibraryRow, known: AlsoInKnown): AlsoInPlace {
  const parts: string[] = [rootLabel(row)];
  const collection = row.provenance.ref.kind === 'file' ? known.collections.find((c) => c.id === (row.provenance.ref as { collectionId: string }).collectionId) : undefined;
  switch (row.root) {
    case 'local': if (row.folderId === null && collection !== undefined) parts.push(collection.label); else parts.push(...folderPath(row, known.folders)); break;   // a Local collection fit not moved into a folder sits under its collection
    case 'characters': { const id = /^char:(\d+)$/.exec(row.ownerKey)?.[1]; const name = known.characters.find((c) => String(c.id) === id)?.name; if (name !== undefined) parts.push(name); break; }
    case 'corporation': case 'alliance': if (collection !== undefined) parts.push(collection.label); if (row.provenance.doctrine !== undefined) parts.push(row.provenance.doctrine); break;
    case 'community': { const n = sourceLabel(row.provenance.sourceName); if (n !== undefined) parts.push(n); } break;
  }
  const b = sourceBadge(row, collection === undefined ? {} : { collectionLabel: collection.label });
  return { row, path: parts.join(PATH_SEP), badge: { icon: SOURCE_ICON[row.provenance.source] ?? '▤', text: b.text, ...(b.tooltip === undefined ? {} : { tooltip: b.tooltip }) } };
}
