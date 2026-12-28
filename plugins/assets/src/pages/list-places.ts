// Place names of the list page: the system suggestions of the Name this place dialog, and the dialog itself. It writes `place_name` through the store, then the
// page sends the places to the Worker again (`refresh`).
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { Universe } from '../logic/universepack.js';
import { openPlaceName, type PlaceNameDialog, type SystemOption } from '../view/placename.js';
import type { DocLike } from '../view/dom.js';
import type { PlaceRootMsg } from '../worker/protocol.js';

const MAX_SUGGESTIONS = 8;

/** Systems whose name starts with `query` (case-insensitive), in name order, with their region: the Name this place suggestions. */
export function suggestSystems(universe: Universe, query: string): SystemOption[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  const out: SystemOption[] = [];
  for (const id of universe.systemIds()) {
    const s = universe.system(id);
    if (s && s.name.toLowerCase().startsWith(q)) out.push({ id, name: s.name, region: universe.regionName(s.regionId) ?? '' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SUGGESTIONS);
}

export interface PlaceNamerDeps {
  doc: DocLike;
  host: HostPort;
  store: Store;
  /** The `.as` root the dialog goes into, and the live region it goes before. */
  root: any;
  before: any;
  roots: ReadonlyMap<number, PlaceRootMsg>;
  /** The decoded universe, or null before the packs are read. */
  universe(): Universe | null;
  isDead(): boolean;
  /** The places changed: read them again and send them to the Worker. */
  refresh(): Promise<void>;
}

export interface PlaceNamer {
  readonly isOpen: boolean;
  /** Opens the dialog for the place with this root id (nothing for an unknown root, a missing universe or a dialog that is open already). */
  open(rootId: number): Promise<void>;
  close(): void;
}

export function createPlaceNamer(d: PlaceNamerDeps): PlaceNamer {
  let dlg: PlaceNameDialog | null = null;
  return {
    get isOpen() { return dlg?.isOpen === true; },
    close() { dlg?.close(); },
    async open(rootId) {
      const root = d.roots.get(rootId);
      const universe = d.universe();
      if (!root || !universe || d.isDead() || dlg?.isOpen) return;
      const have = (await d.store.all({ name: 'list.placeName', sql: 'SELECT name, system_id FROM place_name WHERE location_id = ?1', params: [rootId] })).rows[0];
      if (d.isDead()) return;
      const systemText = have && have[1] !== null ? universe.system(Number(have[1]))?.name : undefined;
      const changed = (write: Promise<unknown>): void => { void write.then(() => d.refresh()).catch(() => undefined); };
      dlg = openPlaceName(d.doc, {
        host: d.root, before: d.before, label: root.label, removable: have !== undefined,
        ...(have ? { name: String(have[0]) } : {}), ...(systemText ? { systemText } : {}),
        suggest: (q) => suggestSystems(universe, q),
        resolve: (text) => universe.systemByName(text.trim())?.id ?? null,
        onSave: (v) => changed(d.store.write('places.name', [{
          sql: 'INSERT OR REPLACE INTO place_name (location_id, name, system_id, set_at) VALUES (?1, ?2, ?3, ?4)', params: [rootId, v.name, v.systemId, d.host.clock.now()],
        }])),
        onRemove: () => changed(d.store.write('places.name', [{ sql: 'DELETE FROM place_name WHERE location_id = ?1', params: [rootId] }])),
        onClose: () => { dlg = null; },
      });
      // Esc is the dialog's own (it closes and returns the focus); the shell must not also move the focus to the grid
      dlg?.root.addEventListener('keydown', (e: any) => { if (e.key === 'Escape') e.stopPropagation?.(); });
    },
  };
}
