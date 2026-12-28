// GENERATED from host/shared/theme-apply.ts by scripts/sync-shared.mjs: do not edit.
// When a host page applies an appearance event, pure and without imports: the host tests it, the page (renderer-src/theme.ts) runs it.
// The page keeps one state. An event whose stylesheet revision differs from the loaded one (an unknown loaded revision counts as stale)
// makes the page reload the sheet and apply the attributes when the new sheet is in; an event that arrives meanwhile only replaces the
// pending attributes. Only the latest load applies, and applying twice is a no-op, so a stale timer or listener never brings back an
// older theme.

export interface ApplyState {
  /** The stylesheet revision the page holds, or null when unknown (the served link carries none). */
  rev: string | null;
  loading: boolean;
  /** Attributes waiting for the sheet that is loading. */
  pending: Record<string, string> | null;
  /** Number of the latest sheet load. */
  load: number;
}
export type ApplyStep =
  | { do: 'apply'; attrs: Record<string, string> }
  | { do: 'reload'; load: number }
  | { do: 'defer' };

export const newApplyState = (rev: string | null): ApplyState => ({ rev, loading: false, pending: null, load: 0 });

/** Decides what the page does with an event; `reload` means: repoint the link, then call `onSheetDone` with the returned load number. */
export function onAppearance(s: ApplyState, e: { attrs: Record<string, string>; cssRev: number }): ApplyStep {
  const next = String(e.cssRev);
  if (next !== s.rev) {
    s.rev = next;
    s.loading = true;
    s.pending = e.attrs;
    s.load += 1;
    return { do: 'reload', load: s.load };
  }
  if (s.loading) { s.pending = e.attrs; return { do: 'defer' }; }
  return { do: 'apply', attrs: e.attrs };
}

/** The sheet of load number `load` arrived, failed or timed out: the attributes to apply now, or null (not the latest load, or already done). */
export function onSheetDone(s: ApplyState, load: number): Record<string, string> | null {
  if (!s.loading || load !== s.load) return null;
  const a = s.pending;
  s.loading = false;
  s.pending = null;
  return a;
}
