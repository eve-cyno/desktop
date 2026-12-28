// GENERATED from host/shared/characters-fit.ts by scripts/sync-shared.mjs: do not edit.
// Chip fitting for the top bar, pure and without imports: the host tests it, the page runs it with widths it measured.

/** The collapsed chip's text: `<name> · <n> offline` when nobody is online, else `<name> · <k> online` (`on`). */
export function collapsedText(name: string, members: readonly { online: boolean | null }[]): { text: string; on: boolean } {
  const k = members.filter(m => m.online === true).length;
  return k === 0 ? { text: `${name} · ${members.length} offline`, on: false } : { text: `${name} · ${k} online`, on: true };
}

export type FitGroup = { id: string; expanded: boolean; chipIds: number[] };
export type FitWidths = {
  /** The space between two chips, and between two groups. */
  gap: number;
  /** The width of the `.gl` label of a group. */
  label: Readonly<Record<string, number>>;
  /** The width of a group's collapsed chip. */
  coll: Readonly<Record<string, number>>;
  /** The width of each character chip. */
  chip: Readonly<Record<number, number>>;
  /** The width of the `+n` chip. */
  more: number;
};
export type FitGroupResult = { id: string; expanded: boolean; shown: number; more: number };
/** `overflow`: the groups, even collapsed, are wider than the space; `fit` is how many groups (from the first) fit beside the `+N` chip then. Without overflow `fit` is all of them. */
export type FitResult = { groups: FitGroupResult[]; overflow: boolean; fit: number };

/**
 * Which chips fit left of the search box. Expanded groups collapse from the last one until everything fits. When the
 * one group still expanded overflows on its own, the chips that fit are shown and the rest become one `+n` chip (`more`). A group that cannot
 * show a single chip collapses too.
 */
export function fitChips(groups: readonly FitGroup[], w: FitWidths, avail: number): FitResult {
  const state = groups.map(g => ({ id: g.id, expanded: g.expanded, shown: g.chipIds.length, more: 0 }));
  const width = (i: number): number => {
    const s = state[i], g = groups[i];
    if (!s.expanded) return w.coll[s.id] ?? 0;
    const items = [w.label[s.id] ?? 0, ...g.chipIds.slice(0, s.shown).map(id => w.chip[id] ?? 0), ...(s.more > 0 ? [w.more] : [])]; // the label, the chips, the `+n` chip
    return items.reduce((a, x) => a + x, 0) + (items.length - 1) * w.gap;
  };
  const total = (): number => state.reduce((a, _s, i) => a + width(i), 0) + Math.max(0, state.length - 1) * w.gap;
  const expandedIdx = (): number[] => state.flatMap((s, i) => (s.expanded ? [i] : []));
  while (total() > avail && expandedIdx().length > 1) state[expandedIdx().pop()!].expanded = false;
  const left = expandedIdx();
  if (total() > avail && left.length === 1) {
    const i = left[0], n = groups[i].chipIds.length;
    let fit = 0;
    for (let k = n - 1; k >= 1; k--) {
      state[i].shown = k; state[i].more = n - k;
      if (total() <= avail) { fit = k; break; }
    }
    if (fit === 0) { state[i].expanded = false; state[i].shown = n; state[i].more = 0; }
  }
  const groupsOut = state.map(s => ({ id: s.id, expanded: s.expanded, shown: s.expanded ? s.shown : 0, more: s.expanded ? s.more : 0 }));
  if (total() <= avail) return { groups: groupsOut, overflow: false, fit: state.length };
  // Even the collapsed chips are too wide: the first groups that fit beside the `+N` chip stay, the page shows "+N" for the rest.
  let used = w.more, fit = 0;
  for (let i = 0; i < state.length; i++) {
    used += width(i) + w.gap;
    if (used > avail) break;
    fit++;
  }
  return { groups: groupsOut, overflow: true, fit };
}
