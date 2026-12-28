// Scratch drafts of the evecyno.fit service: fits a tool made or copied for the model to check. Page memory only, at most 200 (the oldest is dropped),
// gone with the page. A scratch draft is never a library row: only the submit method moves one into the inbox. `fromLibrary` reads a stored body and copies it; nothing here writes.
import type { EngineFit } from '../engine/types.js';
import type { LibraryStore } from '../store/types.js';
import type { ProposalPolicy } from '../logic/proposals.js';
import type { RandomBytes } from './refs.js';

export const MAX_SCRATCH = 200;

/** The library fit a draft came from. `libraryId` is the store id: it stays inside the plugin and never crosses the service (refs.ts maps it). */
export interface ScratchBase { libraryId?: string; hash?: string; name?: string }
/** `characterHeld`: the fit, or the fit it was made from, is held by a character (an in-game fit) or came out of a character's skills; reads of it are class `character`. Set by the tools, inherited by every copy. */
export interface ScratchSeed { name: string; description: string; fit: EngineFit; comments: string[]; base: ScratchBase | null; characterHeld?: boolean;
  /** The characters whose data the draft came from (the owner of the fit it copies, the pilot a solver ran under). Page memory; a use of the draft needs every one of them shared. */
  heldBy?: number[];
  /** The solver tool that made this draft ran under the fallback rule. Never copied by an edit (draft_create) and never taken from tool args. */
  policy?: ProposalPolicy }
export interface ScratchDraft extends ScratchSeed { id: string; createdAt: number }

export interface Scratch {
  /** Keeps the draft under a new `d_` id; the 201st draft drops the oldest. */
  add(seed: ScratchSeed): ScratchDraft;
  get(id: string): ScratchDraft | null;
  /** A detached copy of a stored fit (never the stored object), or null when the id is gone. Not added: the caller edits the copy and adds it. */
  fromLibrary(libraryId: string): Promise<ScratchSeed | null>;
  size(): number;
  clear(): void;
}

export interface ScratchDeps {
  store: Pick<LibraryStore, 'body' | 'rowsByIds'>;
  random?: RandomBytes;
  now?: () => number;
}

const defaultRandom: RandomBytes = (b) => { globalThis.crypto.getRandomValues(b); };
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function createScratch(deps: ScratchDeps): Scratch {
  const random = deps.random ?? defaultRandom;
  const now = deps.now ?? ((): number => Date.now());
  const drafts = new Map<string, ScratchDraft>();                  // insertion order is age
  const draw = (): string => {
    for (;;) {
      const b = new Uint8Array(8);
      random(b);
      let hex = '';
      for (const x of b) hex += x.toString(16).padStart(2, '0');
      const id = `d_${hex}`;
      if (!drafts.has(id)) return id;
    }
  };
  return {
    add(seed) {
      const d: ScratchDraft = { ...copy(seed), id: draw(), createdAt: now() };
      drafts.set(d.id, d);
      while (drafts.size > MAX_SCRATCH) drafts.delete(drafts.keys().next().value as string);
      return d;
    },
    get: (id) => drafts.get(id) ?? null,
    async fromLibrary(libraryId) {
      const body = await deps.store.body(libraryId);
      if (body === null) return null;
      const row = (await deps.store.rowsByIds([libraryId]))[0];
      const owner = row ? /^char:(\d+)$/.exec(row.ownerKey) : null;
      return copy({
        name: body.name, description: body.description, fit: body.fit, comments: body.comments,
        base: { libraryId, ...(row ? { hash: row.hash } : {}), name: body.name },
        ...(row && (row.root === 'characters' || /^char:/.test(row.ownerKey)) ? { characterHeld: true } : {}),
        ...(owner ? { heldBy: [Number(owner[1])] } : {}),
      });
    },
    size: () => drafts.size,
    clear: () => drafts.clear(),
  };
}
