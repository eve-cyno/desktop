// Which picture an item gets: the host's image server has `icon` for ordinary types, `bp` for a blueprint original and `bpc` for a copy (it answers 400 for the `icon` of a blueprint).
/** `none`: the image server has no picture for the type (SKINs, relics): never asked, the placeholder stays. */
export type PicVariant = 'icon' | 'bp' | 'bpc' | 'none';
/** The SDE category of blueprints. */
export const BLUEPRINT_CATEGORY = 9;
/** `copy` is true only where the row is known to be a copy; on the market a blueprint is always an original. */
/** Categories whose types have no `icon` on the image server (SKINs 91, ancient relics 34). A relic gets its own picture with a later host API: change this one place. */
export const NO_PICTURE_CATEGORIES: ReadonlySet<number> = new Set([91, 34]);
export const picVariant = (category: number | null | undefined, copy = false): PicVariant => (copy ? 'bpc' : category === BLUEPRINT_CATEGORY ? 'bp' : category !== null && category !== undefined && NO_PICTURE_CATEGORIES.has(category) ? 'none' : 'icon');
