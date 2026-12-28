// The hull picture of the ring centre and the module icons of the slot chips. Silhouettes are the plugin's own files (static/hulls/<typeId>.svg, made by
// scripts/gen-hulls.mjs, listed in hulls/index.json: typeId -> faction); the game render and the module icons come from the FC image server (images.evetech.net, the manifest's network grant).
// A picture is only ever a decoration: when it is missing, offline, refused or broken, the generic star and the initials stay.
export type HullMode = 'silhouette' | 'render';
export const HULL_MODE_KEY = 'fm.hullMode';
export const IMAGE_HOST = 'https://images.evetech.net';

export const validTypeId = (id: unknown): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= 2 ** 31;
/** The silhouette file of a hull, relative to the page (a hull without a file answers 404 and the view falls back to the star), or null for a bad id. */
export const silhouetteUrl = (id: unknown): string | null => (validTypeId(id) ? `hulls/${id}.svg` : null);
/** The game render of a hull, 512 px. */
export const renderUrl = (id: unknown): string | null => (validTypeId(id) ? `${IMAGE_HOST}/types/${id}/render?size=512` : null);
/** The 64 px icon of a module. */
export const iconUrl = (id: unknown): string | null => (validTypeId(id) ? `${IMAGE_HOST}/types/${id}/icon?size=64` : null);

type Store = Pick<Storage, 'getItem' | 'setItem'>;
/** The saved mode; the default (and every unreadable or odd value) is the silhouette. Storage may be absent or throw (a private window, blocked site data). */
export function readHullMode(storage: Store | undefined): HullMode {
  try { return storage?.getItem(HULL_MODE_KEY) === 'render' ? 'render' : 'silhouette'; } catch { return 'silhouette'; }
}
export function saveHullMode(storage: Store | undefined, mode: HullMode): void {
  try { storage?.setItem(HULL_MODE_KEY, mode); } catch { /* the choice lasts until the page closes */ }
}

/** What went wrong with a picture earlier in this session, so a rebuilt view does not ask again (and flash) for one that is known to fail, and shows a known good one at once. */
export const pictures = {
  silhouetteDown: new Set<number>(), renderDown: new Set<number>(), iconDown: new Set<number>(), iconOk: new Set<number>(),
};

/** hulls/index.json: typeId -> faction of every hull that has a silhouette file. Read once; `null` means it could not be read (no fetch, a failed read), and then a file is simply tried. */
export type HullIndex = Readonly<Record<string, string>>;
let indexAsked: Promise<HullIndex | null> | null = null;
type Fetcher = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
export function loadHullIndex(fetcher: Fetcher | undefined = (globalThis as unknown as { fetch?: Fetcher }).fetch?.bind(globalThis)): Promise<HullIndex | null> {
  indexAsked ??= (async () => {
    if (typeof fetcher !== 'function') return null;
    try {
      const r = await fetcher('hulls/index.json');
      if (!r.ok) return null;
      const j = await r.json();
      if (typeof j !== 'object' || j === null || Array.isArray(j)) return null;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(j)) if (/^\d+$/.test(k) && typeof v === 'string' && /^[a-z]{1,16}$/.test(v)) out[k] = v;
      return out;
    } catch { return null; }
  })();
  return indexAsked;
}
/** For tests: forget the index read. */
export const resetHullIndex = (): void => { indexAsked = null; };
