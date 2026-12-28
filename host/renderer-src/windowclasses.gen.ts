// GENERATED from host/shared/windowclasses.ts by scripts/sync-shared.mjs: do not edit.
// The rules for the extra window classes of Settings > Hotkeys and thumbnails, pure and without imports: the host checks a saved list with
// them (ossettings.ts) and the page names the refusal before it asks. The sidecar's own rule (cynod x11.ValidExtra) is the third copy; keep them in step.

export const MAX_EXTRA_CLASSES = 8;
export const EXTRA_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/** The EVE client's own classes are always recognised, so they are not valid extras. */
export const EVE_CLASSES = ['steam_app_8500', 'exefile.exe'];
export type ClassRefusal = 'pattern' | 'eve' | 'limit';

/** Why `value` cannot join `list` (null: it can). The order is the page's: the shape, then an EVE class, then the limit. */
export function classRefusal(list: readonly string[], value: string): ClassRefusal | null {
  if (!EXTRA_PATTERN.test(value)) return 'pattern';
  if (EVE_CLASSES.includes(value.toLowerCase())) return 'eve';
  if (list.length >= MAX_EXTRA_CLASSES) return 'limit';
  return null;
}
