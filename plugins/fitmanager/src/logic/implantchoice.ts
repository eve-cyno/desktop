// The implant choice: which implants every Fly as pilot is computed with. ONE choice per page, like the Fly as pilot.
// PRIVACY: PAGE MEMORY ONLY. Nothing here reaches the store, `storage`, IndexedDB, a log or a message; it is not in `ui:v1`; the choice ends with the page. A
// jump clone is copied in as type ids and its own name (the clone's location is never read); the choice keeps no link to the clone's row except its id.
// No view texts here: `label()` returns a structure and the view gives it words.
import type { ClonesAdapter } from '../adapters/clones.js';
import type { EngineClient, FitImplantSet } from '../engine/types.js';
import { implantsOf, normalizeSlots } from './implantsets.js';
import type { SourceChoice } from './skillsource.js';

/**
 * `active`: each character's active clone (today); All skills V and All skills 0 carry none. `none`: no implants for every pilot. `set`: a named set of the SDE.
 * `custom`: a saved set (its slots as `"1".."10"` -> type id). `clone`: a jump clone of one character. A named or custom set REPLACES the pilot's clone for every
 * pilot flown, All skills V and All skills 0 included. A jump clone applies only to its owner's row; the other pilots keep their active clone.
 */
export type ImplantChoice =
  | { kind: 'active' }
  | { kind: 'none' }
  | { kind: 'set'; setId: string; setName: string }
  | { kind: 'custom'; id: string; name: string; slots: Record<string, number> }
  | { kind: 'clone'; characterId: number; cloneId: number; cloneName: string };

/** What the view puts into words: "Active clones", "none", "{set}", "{custom}", "{clone} ({name})". `pilot` is the clone's character, or null when it left the list. */
export interface ImplantLabel { kind: ImplantChoice['kind']; name?: string; pilot?: string; /** A jump clone's character (the only row it applies to). */ characterId?: number }

export interface ImplantChoiceDeps {
  /** The engine's `implantSets` (1.20.0). Without it no named set can be chosen. */
  engine?: Pick<EngineClient, 'implantSets'> & Partial<Pick<EngineClient, 'onMetaChange'>>;
  /** The clones adapter (jump clones of a character, held in memory). Without it, or with the permission declined, no jump clone can be chosen. */
  clones?: Pick<ClonesAdapter, 'get' | 'optionalState' | 'onOptionalChange'>;
  /** The granted characters; a clone's character that leaves the list ends the choice. */
  characters(): ReadonlyArray<{ id: number; name: string }>;
}

export interface ImplantChoiceService {
  current(): ImplantChoice;
  /**
   * Chooses. False (the choice stays) when it cannot be resolved: a set the engine does not list (or `loadSets()` has not finished), a custom set that is empty or
   * has a bad slot or type, a clone that is not in the answer held, a character that is not granted, or clones not allowed. Choosing the same thing again is true and silent.
   */
  choose(c: ImplantChoice): boolean;
  /** Back to `active`. Silent when it already is. */
  reset(): void;
  onChanged(fn: () => void): () => void;
  label(): ImplantLabel;
  /**
   * The type ids a pilot is computed with. `activeIds` are that pilot's active-clone implants as the skills adapter gives them (what `active` returns, empty for
   * All skills V and All skills 0). A set or custom set gives the SAME ids for every pilot; a set leaves out its unmodelled members (see `unmodelledCount`). A jump
   * clone gives its ids to its owner's row only (`pilot` is that character); every other pilot keeps `activeIds`.
   */
  implantsFor(pilot: SourceChoice, activeIds?: readonly number[]): number[];
  /** How many implants of the choice the engine does not model (members flagged `modelled: false` of a named set; for the other kinds, the implants found unmodelled in the set catalogue once it is loaded). */
  unmodelledCount(): number;
  /** Loads the named sets once (memory only). Resolves to the sets, or [] when the engine cannot answer (then `failed()` is true). Never rejects. */
  loadSets(): Promise<FitImplantSet[]>;
  /** The sets loaded so far, or null before `loadSets()` succeeded (also null after a failure: see `failed()`). */
  sets(): readonly FitImplantSet[] | null;
  /** True when the last `loadSets()` could not get the sets (the view stops showing "loading"); a new `loadSets()` tries again. */
  failed(): boolean;
  /** Looks again at a clone choice (call after a clones read): a clone or character that is gone falls back to `active` and raises `cloneGone` once. */
  check(): void;
  /** True once the choice fell back because its clone or character was gone; cleared by the next `choose` or `reset`. */
  cloneGone(): boolean;
  onCloneGone(fn: () => void): () => void;
  /** Page start: back to `active`, silently. */
  start(): void;
  stop(): void;
}

/** The stable cache key of a set of implants: the sorted type ids joined (the order of the slots does not matter, the count alone is no key). */
export const implantKey = (ids: readonly number[]): string => [...ids].sort((a, b) => a - b).join(',');

export function createImplantChoice(deps: ImplantChoiceDeps): ImplantChoiceService {
  let choice: ImplantChoice = { kind: 'active' };
  let ids: number[] = [];                       // the resolved ids of `set`, `custom` and `clone` (captured at choose time, refreshed by check())
  let unmodelled = 0;                           // members of a chosen named set left out because the engine does not model them
  let held: FitImplantSet[] | null = null;
  let loading: Promise<FitImplantSet[]> | null = null;
  let gone = false;
  let loadFailed = false;
  let emitted = 0;
  const changed = new Set<() => void>();
  const goneFns = new Set<() => void>();
  const emit = (): void => { emitted++; for (const f of [...changed]) f(); };

  function set(next: ImplantChoice, nextIds: number[], nextUnmodelled: number): void {
    const same = JSON.stringify(next) === JSON.stringify(choice) && implantKey(nextIds) === implantKey(ids) && unmodelled === nextUnmodelled;
    choice = next; ids = nextIds; unmodelled = nextUnmodelled;
    if (!same) emit();
  }

  /** The jump clone's ids now, or 'gone' (clones not allowed, character not granted, answer held without it), or 'unknown' (no answer held: the captured ids stay). */
  function cloneNow(c: Extract<ImplantChoice, { kind: 'clone' }>): number[] | 'gone' | 'unknown' {
    if (deps.clones === undefined || deps.clones.optionalState() !== 'granted') return 'gone';
    if (!deps.characters().some((x) => x.id === c.characterId)) return 'gone';
    const answer = deps.clones.get(c.characterId);
    if (answer === null) return 'unknown';
    const row = answer.jumpClones.find((j) => j.id === c.cloneId);
    return row === undefined ? 'gone' : [...row.implants];
  }
  /** The state changes at once; `defer` moves the notices to a microtask (a getter must not re-enter a compute that is running). */
  function fallBack(defer = false): void {
    choice = { kind: 'active' }; ids = []; unmodelled = 0; gone = true;
    const tell = (): void => { emit(); for (const f of [...goneFns]) f(); };
    if (defer) queueMicrotask(tell); else tell();
  }
  /** A clone choice whose clone or character is gone (roster drop, permission off, a read without it) falls back at the first look, so label() and the events agree with the numbers. */
  function sync(defer = false): void {
    if (choice.kind === 'clone' && cloneNow(choice) === 'gone') fallBack(defer);
  }

  let offOptional: (() => void) | undefined;
  let offMeta: (() => void) | undefined;
  const watch = (): void => {
    offOptional ??= deps.clones?.onOptionalChange(() => { if (choice.kind === 'clone') api.check(); });
    offMeta ??= deps.engine?.onMetaChange?.((m, prev) => { if (m.sdeVersion !== prev.sdeVersion) { held = null; loading = null; loadFailed = false; } });
  };
  watch();

  const modelledMap = (): Map<number, boolean> => new Map((held ?? []).flatMap((s) => s.members.map((m): [number, boolean] => [m.typeId, m.modelled])));

  const api: ImplantChoiceService = {
    current() { sync(true); return structuredClone(choice); },
    choose(c) {
      const wasGone = gone; const before = emitted;
      if (wasGone) gone = false;                                               // the flag is down before the change is announced, so a view that draws on it (the rail's clone-gone line) sees it gone
      const ok = apply(c);
      if (!ok && wasGone) gone = true;                                         // a choice that could not be applied leaves the notice
      else if (ok && wasGone && emitted === before) emit();                    // the flag flips only when a choice is applied; the view hears it
      return ok;
    },
    reset() { api.choose({ kind: 'active' }); },
    onChanged(fn) { changed.add(fn); return () => { changed.delete(fn); }; },
    label() {
      sync();
      switch (choice.kind) {
        case 'set': return { kind: 'set', name: choice.setName };
        case 'custom': return { kind: 'custom', name: choice.name };
        case 'clone': {
          const who = deps.characters().find((x) => x.id === (choice as { characterId: number }).characterId);
          return { kind: 'clone', name: choice.cloneName, characterId: choice.characterId, ...(who === undefined ? {} : { pilot: who.name }) };
        }
        default: return { kind: choice.kind };
      }
    },
    implantsFor(pilot, activeIds = []) {
      sync(true);
      if (choice.kind === 'active') return [...activeIds];
      if (choice.kind === 'none') return [];
      if (choice.kind === 'clone' && !(pilot.kind === 'character' && pilot.characterId === choice.characterId)) return [...activeIds];
      return [...ids];
    },
    unmodelledCount() {
      if (choice.kind === 'set') return unmodelled;
      if (choice.kind === 'none' || choice.kind === 'active') return 0;
      const m = modelledMap();
      return ids.filter((id) => m.get(id) === false).length;
    },
    loadSets() {
      if (held !== null) return Promise.resolve(held);
      if (deps.engine === undefined) { loadFailed = false; return Promise.resolve([]); }
      loading ??= deps.engine.implantSets().then((r) => { held = r.sets; loadFailed = false; return held; }, () => { loading = null; loadFailed = true; return []; });
      return loading;
    },
    sets: () => held,
    failed: () => loadFailed,
    check() {
      if (choice.kind !== 'clone') return;
      const r = cloneNow(choice);
      if (r === 'gone') { fallBack(); return; }
      if (r !== 'unknown' && implantKey(r) !== implantKey(ids)) { ids = r; emit(); }   // the clone's implants changed at ESI: the numbers follow
    },
    cloneGone: () => { sync(); return gone; },
    onCloneGone(fn) { goneFns.add(fn); return () => { goneFns.delete(fn); }; },
    start() { choice = { kind: 'active' }; ids = []; unmodelled = 0; gone = false; watch(); },
    stop() { offOptional?.(); offOptional = undefined; offMeta?.(); offMeta = undefined; choice = { kind: 'active' }; ids = []; unmodelled = 0; gone = false; changed.clear(); goneFns.clear(); },
  };
  function apply(c: ImplantChoice): boolean {
      switch (c.kind) {
        case 'active': case 'none': set({ kind: c.kind }, [], 0); return true;
        case 'set': {
          const s = held?.find((x) => x.id === c.setId);
          if (s === undefined) return false;
          const kept = s.members.filter((m) => m.modelled).map((m) => m.typeId);
          set({ kind: 'set', setId: s.id, setName: c.setName === '' ? s.name : c.setName }, kept, s.members.length - kept.length);
          return true;
        }
        case 'custom': {
          const n = normalizeSlots(c.slots);
          if (!n.ok || n.pairs.length === 0 || typeof c.id !== 'string' || c.id === '') return false;
          const slots = Object.fromEntries(n.pairs.map(([slot, t]) => [String(slot), t]));
          set({ kind: 'custom', id: c.id, name: c.name, slots }, implantsOf({ slots }), 0);
          return true;
        }
        case 'clone': {
          const next = { kind: 'clone', characterId: c.characterId, cloneId: c.cloneId, cloneName: c.cloneName } as const;
          const r = cloneNow(next);
          if (r === 'gone' || r === 'unknown') return false;     // a clone is chosen from an answer that is held
          set(next, r, 0);
          return true;
        }
        default: return false;
      }
  }
  return api;
}
