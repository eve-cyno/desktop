// The Store's byte budget. The Store counts its own bytes: for each key, the UTF-8 length of the value's JSON
// plus the key's length. The host's quota also counts data the plugin cannot see (its own settings for the plugin), so the basis
// stays below the manifest's 20 MiB whichever unit the host uses, and a host `too_large` is the final word.
//
// The rules, all checked before the host call:
// - a value whose JSON is over 1 MiB is refused (`too_large`): the host's per-value cap;
// - a facts chunk is closed once the next fact would take it past 256 KiB; the fact opens a new chunk;
// - a write that creates a new project is refused (`store_full`) when the usage after it would reach 95 % of the basis. Every other
//   write (settings, facilities, a new revision or fact of a project that exists, deletes) goes to the host, which refuses it with
//   `too_large` only when its quota is really spent. The rule refuses "to create a project above 95 %" and no more: blocking the
//   facts of a running build would lose the user's bookkeeping, while the host quota still has room above the basis.

/** usage() reports against this budget: the manifest's 20 MB, counted in decimal bytes to stay under the host's 20 MiB. */
export const BUDGET_BASIS = 20_000_000;
/** 80 % of the basis: the Store reports `warn` and the UI offers compaction. */
export const WARN_BYTES = 16_000_000;
/** 95 % of the basis: the Store reports `full` and refuses a new project. */
export const FULL_BYTES = 19_000_000;
/** The host's per-value cap (host/src/storage.ts:32), checked by the Store before the host call. */
export const MAX_VALUE_BYTES = 1024 * 1024;
/** A facts chunk is closed once its JSON would pass this size; the next fact opens a new chunk. */
export const FACTS_CHUNK_MAX = 256 * 1024;

export type UsageLevel = 'ok' | 'warn' | 'full';
export type Usage = { bytes: number; basis: number; level: UsageLevel };

export const levelOf = (bytes: number): UsageLevel => (bytes >= FULL_BYTES ? 'full' : bytes >= WARN_BYTES ? 'warn' : 'ok');

/** The bytes the Store counts for one key. */
export const entryBytes = (key: string, valueBytes: number): number => valueBytes + key.length;

/** True when a value of this many JSON bytes fits the host's per-value cap. */
export const fitsValue = (valueBytes: number): boolean => valueBytes <= MAX_VALUE_BYTES;

/** True when a facts chunk of this many JSON bytes may stay open. */
export const fitsChunk = (chunkBytes: number): boolean => chunkBytes <= FACTS_CHUNK_MAX;

/** True when a write that creates a project may go ahead, given the Store's usage after the write. */
export const allowsNewProject = (bytesAfter: number): boolean => bytesAfter < FULL_BYTES;

/** The message of a refused new project. */
export const STORE_FULL_TEXT =
  'Industry storage is 95 % full: a new project cannot be created. Compact or delete finished projects to make room.';
