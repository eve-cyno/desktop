// AI Chat's proposals: the build-or-buy flips industry_propose posts, kept in page memory per project and keyed to
// the head revision they were made on. A new head drops them; nothing is stored, and nothing is applied: the Assist pane shows them
// and the user accepts or dismisses each one there. One project holds at most AI_PROPOSALS_MAX flips; the same step posted again with the
// same choice is a duplicate, with the other choice it replaces the earlier flip.
//
// `changed` hears each posted or removed flip (the session turns it into onAiProposals, for the open Assist pane).
//
// industry_run_assist marks the Assist proposals it asked for (by their cache key) as requested by AI Chat, so the pane can say so.

/** The most flips one project holds at a time. */
export const AI_PROPOSALS_MAX = 20;

export interface AiFlip {
  readonly kind: 'flip';
  /** The node key of the step in the head revision. */
  readonly stepKey: string;
  readonly choice: 'build' | 'buy';
  /** AI Chat's reason, at most 200 characters; '' when none was given. */
  readonly reason: string;
  readonly source: 'ai';
  /** When it was posted (ms). */
  readonly at: number;
}

export type AddResult = 'posted' | 'duplicate' | 'limit' | 'stale';

export interface AiProposals {
  /** The head revision the flips belong to; null when the project is gone. */
  readonly rev: number | null;
  list(): readonly AiFlip[];
  /** Posts a flip made on revision `rev`; `stale` when that is not the head. */
  add(rev: number, flip: { stepKey: string; choice: 'build' | 'buy'; reason?: string }): AddResult;
  /** Removes the flip of one step (accepted or dismissed); whether there was one. */
  drop(stepKey: string): boolean;
  /** Notes that the Assist proposals under cache key `key` were asked for by AI Chat. */
  markRequested(key: string): void;
  /** 'ai' when the Assist proposals under `key` were asked for by AI Chat; undefined otherwise. */
  requestedBy(key: string): 'ai' | undefined;
  /** Notes that AI Chat asked for suggestions while Assist was off (the pane says so); cleared with the head's slot. */
  noteAskedWhileOff(): void;
  askedWhileOff(): boolean;
}

interface Slot { rev: number; flips: AiFlip[]; requested: Set<string>; asked: boolean }

/** Per project, its AI proposals; `headRev` reads the project's head (null when there is none), `now` the clock. */
export function createAiProposals(headRev: (projectId: string) => number | null, now: () => number, changed?: (projectId: string) => void): (projectId: string) => AiProposals {
  const slots = new Map<string, Slot>();
  /** The project's slot on its current head, emptied when the head moved; null when the project has no head. */
  const slot = (id: string): Slot | null => {
    const h = headRev(id);
    if (h === null) { slots.delete(id); return null; }
    let s = slots.get(id);
    if (s === undefined || s.rev !== h) { s = { rev: h, flips: [], requested: new Set(), asked: false }; slots.set(id, s); }
    return s;
  };
  return (id) => ({
    get rev() { return slot(id)?.rev ?? null; },
    list: () => [...(slot(id)?.flips ?? [])],
    add(rev, f) {
      const s = slot(id);
      if (s === null || s.rev !== rev) return 'stale';
      const i = s.flips.findIndex((x) => x.stepKey === f.stepKey);
      if (i >= 0 && s.flips[i]!.choice === f.choice) return 'duplicate';
      if (i < 0 && s.flips.length >= AI_PROPOSALS_MAX) return 'limit';
      const flip: AiFlip = Object.freeze({ kind: 'flip', stepKey: f.stepKey, choice: f.choice, reason: f.reason ?? '', source: 'ai', at: now() });
      if (i >= 0) s.flips[i] = flip; else s.flips.push(flip);
      changed?.(id);
      return 'posted';
    },
    drop(stepKey) {
      const s = slot(id);
      if (s === null) return false;
      const i = s.flips.findIndex((x) => x.stepKey === stepKey);
      if (i < 0) return false;
      s.flips.splice(i, 1);
      changed?.(id);
      return true;
    },
    markRequested(key) { slot(id)?.requested.add(key); },
    noteAskedWhileOff() { const s = slot(id); if (s !== null && !s.asked) { s.asked = true; changed?.(id); } },
    askedWhileOff: () => slot(id)?.asked === true,
    requestedBy: (key) => (slot(id)?.requested.has(key) === true ? 'ai' : undefined),
  });
}
