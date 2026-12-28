// What the host pages show about a plugin's private source: the address as a row prints it and the
// source a plugin is bound to, from its install record and the source store. Pure: both come in as deps; a read that fails shows nothing.
import type { PluginSourceView } from '../../shared/hostui';
import type { SourceIndex } from '../grants';
import type { InstallRecords } from '../market/records';
import type { SourceStore } from '../market/sources';

/** The official index's name where a page needs one (the "Installed from <name>" of an id the official index holds). */
export const OFFICIAL_SOURCE_NAME = 'EVE-Cyno Marketplace';

/** The host and path of an index address, as the slab and the removed rows print it: no scheme, no `/index.json`. Never throws; a value that is no URL is ''. */
export function addressOf(indexUrl: string | undefined): string {
  if (typeof indexUrl !== 'string') return '';
  try {
    const u = new URL(indexUrl);
    const dir = u.pathname.replace(/\/index\.json$/, '').replace(/\/+$/, '');
    return `${u.host}${dir}`;
  } catch { return ''; }
}

export type PluginSourceDeps = {
  records: Pick<InstallRecords, 'get'>;
  store: Pick<SourceStore, 'get' | 'bindingOf'>;
};

/**
 * The private source the installed plugin `id` is bound to: `{id, name}` while the source is in the list; `{off, address}` when it is not (`removed`:
 * the user removed it, `unknown`: no marker, a damaged or lost store; the address is the install record's); undefined for a plugin of the official
 * index, a manual copy, a source whose store is held by another process (not known yet) or a read that failed.
 */
export function pluginSourceOf(id: string, d: PluginSourceDeps): PluginSourceView | undefined {
  try {
    const rec = d.records.get(id);
    const sid = rec?.source;
    if (rec === undefined || typeof sid !== 'string') return undefined;
    const s = d.store.get(sid);
    if (s) return { id: s.id, name: s.name };
    const b = d.store.bindingOf(sid);
    return b === 'removed' || b === 'unknown' ? { off: b, address: addressOf(rec.sourceUrl) } : undefined;
  } catch { return undefined; }
}

/** The texts the install and update prompts name a private source by once it is no longer in the list: never the official index's name. */
export const REMOVED_SOURCE_TEXT = 'a removed source';
export const UNKNOWN_SOURCE_TEXT = 'an unknown source';

/**
 * The index the registry's prompts (a first start, a version change, a reconsider) name for the installed marketplace plugin `id`
 * (the registry asks only for a `market` plugin, whose install record matches its folder). A record without a source: the official index. With one: that private
 * source by the name the user gave it; when it is no longer in the list, REMOVED_SOURCE_TEXT (the user removed it) or UNKNOWN_SOURCE_TEXT (no marker, a held store,
 * no store yet, no record now, a read that throws). In doubt it is always a private source, so the prompt keeps its not-reviewed line. Never throws.
 */
export function sourceIndexOf(id: string, d: { records: Pick<InstallRecords, 'get'>; store?: Pick<SourceStore, 'get' | 'bindingOf'> }): SourceIndex {
  const unknown: SourceIndex = { kind: 'private', name: UNKNOWN_SOURCE_TEXT };
  try {
    const rec = d.records.get(id);
    if (rec === undefined) return unknown;
    if (rec.source === undefined) return { kind: 'official' };
    const s = d.store?.get(rec.source);
    if (s) return { kind: 'private', name: s.name };
    return d.store?.bindingOf(rec.source) === 'removed' ? { kind: 'private', name: REMOVED_SOURCE_TEXT } : unknown;
  } catch { return unknown; }
}

export type RowSourceDeps = PluginSourceDeps & {
  /** The registry's `sourceOf`: where the installed folder came from (market, manual copy, bundled), or undefined. */
  kind: (id: string) => 'market' | 'manual' | 'bundled' | undefined;
  /** The plugin is the one loaded from the developer folder. */
  fromFolder: (id: string) => boolean;
};

/**
 * The line under a name in Settings > Plugins, for every row. A private source is as `pluginSourceOf` has it; the other lines carry fixed ids that are no 16-hex
 * source id: `official` (the official index, named as the Marketplace is), `file` ("Installed from a file", a copy of the user's own), `folder` ("From folder", the Developer
 * folder's plugin). A bundled plugin names none, nor does a plugin bound to a source the host has no verdict on (held store): it is not called official. Never throws.
 */
export function rowSourceOf(id: string, d: RowSourceDeps): PluginSourceView | undefined {
  try {
    if (d.fromFolder(id)) return { id: 'folder', name: 'From folder' };
    const s = pluginSourceOf(id, d);
    if (s) return s;
    if (typeof d.records.get(id)?.source === 'string') return undefined;
    const k = d.kind(id);
    if (k === 'market') return { id: 'official', name: OFFICIAL_SOURCE_NAME };
    if (k === 'manual') return { id: 'file', name: 'Installed from a file' };
    return undefined;
  } catch { return undefined; }
}
