// The character share gate: which characters the user shared with the service in this page session. Page memory only:
// nothing here is persisted anywhere (no plugin key, table or setting), so a restart of the page shares nothing and `needed` is false again.
import type { SessionRefs } from './refs.js';
import type { SharedCharacter } from './types.js';

export interface ShareGate {
  /** True once a consumer asked for a character or a proposal, or the user asked through the field with a character. Set only by markNeeded(). */
  readonly needed: boolean;
  markNeeded(): void;
  share(characterId: number): void;
  unshare(characterId: number): void;
  stopAll(): void;
  isShared(characterId: number): boolean;
  /** Shared characters in the order they were shared: the session ref and the display name, never the id. */
  list(): SharedCharacter[];
  /** Returns the function that removes the handler. */
  onChange(handler: () => void): () => void;
}

export interface ShareGateDeps {
  refs: SessionRefs;
  /** The display name of a character, or null when none is known (the label is then empty). */
  labelOf(characterId: number): string | null;
}

export function createShareGate(deps: ShareGateDeps): ShareGate {
  const shared = new Set<number>();
  const handlers = new Set<() => void>();
  let needed = false;
  const changed = (): void => { for (const h of [...handlers]) h(); };
  return {
    get needed() { return needed; },
    markNeeded() { if (needed) return; needed = true; changed(); },
    share(id) { if (shared.has(id)) return; shared.add(id); changed(); },
    unshare(id) { if (shared.delete(id)) changed(); },
    stopAll() { if (shared.size === 0) return; shared.clear(); changed(); },
    isShared: (id) => shared.has(id),
    list: () => [...shared].map((id) => ({ ref: deps.refs.charRef(id), label: deps.labelOf(id) ?? '' })),
    onChange(h) { handlers.add(h); return () => { handlers.delete(h); }; },
  };
}
