// The filter bar of the Items list, ported from design/board-filters-2026-11-03.html.
//
//   .as-viewbar    .as-count, and with no filter `span.as-vb-r` > `+ Filter`, `Load`
//   .as-filters    [role=group aria-label=Filter] when there are entries: the any-of chip first, then one chip per entry, then `+ Filter`, `+ Any of`,
//                  `Save…`, `Load`, `Clear`
//   Load           button.as-btn.sm[aria-haspopup=menu aria-expanded]: one node that moves between the two places, so the menu state survives a redraw
//   chip           button.as-chip[aria-haspopup=dialog]; the any-of chip has data-any="1"; a switched-off entry is .as-chipf[data-off="1"] with .as-chip-t and .as-chip-s ` (off)`
//
// Also here: how a kept filter is read back (`parseStored`). `ui_state` `filter:items` and `saved_filter.spec` hold no owner id (an owner
// condition keeps a ref to its `owner_ref` rows), no container condition and no Item ID condition; logic/ownerref.ts writes them.
import { el, clear, type DocLike } from './dom.js';
import { CHIP_TEXT, S08, S09, S09_BIZ } from '../strings.js';
import { MAX_ENTRIES, parseMessage } from '../worker/protocol.js';
import { dateTo, type FilterCond, type FilterEntry, type FilterSpec } from '../logic/filter.js';
import { ITEM_ID_COL, deserializeFilter, type OwnerRefRow } from '../logic/ownerref.js';

export const FILTER_KEY = 'filter:items';
export type EntryRef = { group: 'all' | 'any'; index: number };

export interface BarLabels {
  /** The column's name (`null`: Any column). */
  col(col: string | null): string;
  /** The label of a place condition's ids. */
  place(ids: readonly number[]): string;
  /** The label of the container the condition points at (the in-memory Container chip). */
  container?(c: Extract<FilterCond, { type: 'container' }>): string;
  /** A date condition's instant as the date field shows it, in the cell basis (the business tabs); the default is the UTC date. */
  date?(ms: number): string;
}

const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
/** A number as the chips and the dialog show it: `1,000`. */
export const fmtNum = (n: number): string => nf.format(n);

const OPS: Record<string, string> = {
  contains: S09.ops.contains, notContains: S09.ops.notContains, is: S09.ops.is, isNot: S09.ops.isNot, matches: S09.ops.matches,
};

/** The text of one entry's chip, without ` (off)`. */
export function entryText(e: FilterEntry, l: BarLabels): string {
  const c = e.cond;
  if (c.type === 'container') return CHIP_TEXT.container(l.container?.(c) ?? String(c.itemId));
  const col = l.col(e.col);
  switch (c.type) {
    case 'text': return `${col} ${OPS[c.op]} ${c.value}`;
    case 'number': return c.op === 'between' ? `${col} ${S08.between(fmtNum(c.lo), fmtNum(c.hi))}` : `${col} ${c.op} ${fmtNum(c.value)}`;
    case 'owner': return `${col} ${S08.oneOf(fmtNum(c.ownerIds.length), c.ownerIds.length)}`;
    case 'place': return `${col} ${S09.ops.placeIn} ${l.place(c.placeIds)}`;
    case 'yesno': return `${col} ${c.op === 'yes' ? S09.ops.yes : S09.ops.no}`;
    case 'date': {
      const day = (ms: number): string => l.date?.(ms) ?? new Date(ms).toISOString().slice(0, 10);
      switch (c.op) {
        case 'before': return `${col} ${S09_BIZ.chip.before(day(c.value))}`;
        case 'after': return `${col} ${S09_BIZ.chip.after(day(c.value))}`;
        case 'lastDays': return `${col} ${S09_BIZ.chip.lastDays(fmtNum(c.n), c.n)}`;
        case 'lastHours': return `${col} ${S09_BIZ.chip.lastHours(fmtNum(c.n), c.n)}`;
      }
    }
  }
}

/** The tooltip of a before / after chip: what the condition takes, in the cell basis (`after 2026-11-09 = from 2026-11-10 00:00`, `before 2026-11-09 = up to 2026-11-08 23:59`); null for any other chip. */
export function entryTitle(e: FilterEntry, l: BarLabels): string | null {
  const c = e.cond;
  if (c.type === 'text' && c.op === 'matches') return S09.patternHint; // what a pattern is tested on
  if (c.type !== 'date' || (c.op !== 'before' && c.op !== 'after')) return null;
  const day = (ms: number): string => l.date?.(ms) ?? new Date(ms).toISOString().slice(0, 10);
  const full = (ms: number): string => { const d = day(ms); return d.length === 10 ? `${d} 00:00` : d; };
  // the last minute that `before` still takes: one minute before the typed instant
  const last = (ms: number): string => { const d = day(ms - 60_000); return d.length === 10 ? `${d} 23:59` : d; };
  return c.op === 'after' ? S09_BIZ.chip.afterTip(day(c.value), full(dateTo(c))) : S09_BIZ.chip.beforeTip(day(c.value), last(c.value));
}

export const hasEntries = (s: FilterSpec): boolean => s.all.length > 0 || (s.anyOf?.length ?? 0) > 0;
/** Entries that are on: the number `<n> filters are on.` counts; the any-of group is one filter. */
export function activeCount(s: FilterSpec): number {
  return s.all.filter((e) => e.off !== true).length + ((s.anyOf ?? []).some((e) => e.off !== true) ? 1 : 0);
}

export interface FilterBarOpts {
  /** The grid's `.as-count` (the bar owns the view bar around it). */
  count: any;
  labels: BarLabels;
  onAdd(): void;
  onAddAny(): void;
  onClear(): void;
  onEdit(ref: EntryRef): void;
  /** Takes the filter of the chip off at once (Ctrl or Cmd + click, Delete or Backspace on the focused chip); the any-of chip takes off its whole group. */
  onRemove(ref: EntryRef): void;
  /** `Save…`. */
  onSave(): void;
  /** `Load`: the page opens the menu under `loadButton`. */
  onLoad(): void;
}
export interface FilterBar {
  readonly viewbar: any;
  readonly filters: any;
  readonly hasFilters: boolean;
  /** Redraws the chips for this filter. */
  set(spec: FilterSpec): void;
  /** Puts the focus on the chip of this entry (the any-of chip for a group entry), else on `+ Filter`; true when something took it. */
  focusChip(ref?: EntryRef): void;
  /** The `Load` button (the anchor of the saved-filters menu). */
  readonly loadButton: any;
  /** Shows whether the menu of `Load` is open (`aria-expanded`). */
  setLoadOpen(open: boolean): void;
  /** The saved filter on screen (its name; `modified`: edited since it was loaded), or null for none. Shown in front of the chips. */
  setSaved(name: string | null, modified: boolean): void;
  /** The `Save…` button while there are entries, else null. */
  readonly saveButton: any;
  /** Puts `node` first in the view bar, before the count (a business tab's `Show` group or toggle). */
  setLead(node: any): void;
  /** puts the price basis controls (`.as-prefs`) in the view bar, right after the count and before `+ Filter`. */
  setPrefs(node: any): void;
  /** `Reprocess…` first in the right group of the view bar (before `+ Filter`), or null to take it out; the page gives it while rows are selected. */
  setReprocess(node: any | null): void;
}

/** What a business view takes from the page's filter of its tab: the bar's nodes, the entry count, and the two things the view tells back. */
export interface TabFilterUi {
  /** `.as-viewbar`: the count, and with no filter `+ Filter` and `Load`. The view puts its own control first with `setLead`. */
  readonly viewbar: any;
  /** The row of chips; the view puts it under the view bar while `hasFilters`. */
  readonly filters: any;
  readonly hasFilters: boolean;
  /** Filters that are on (`<n> filters are on.` of the no-match block). */
  readonly activeCount: number;
  setLead(node: any): void;
  /** puts the outbid switch (`.as-prefs`) in the view bar, before `+ Filter`. */
  setPrefs(node: any): void;
  /** The rows the view shows after the filter, and the rows it would show without it. */
  setCount(shown: number, total: number, always?: boolean): void;
  clearFilters(): void;
}

export function createFilterBar<D extends DocLike>(doc: D, o: FilterBarOpts): FilterBar {
  const viewbar: any = el(doc, 'div', { class: 'as-viewbar' }, [o.count]);
  const filters: any = el(doc, 'div', { class: 'as-filters', role: 'group', 'aria-label': S08.group });
  let spec: FilterSpec = { all: [] };
  let chips: { ref: EntryRef; node: any }[] = [];
  let addBtn: any = null, saveBtn: any = null, right: any = null, reprocessBtn: any = null;
  let savedName: string | null = null, savedModified = false;

  const text = (e: FilterEntry): string => entryText(e, o.labels) + (e.off === true ? S08.off : '');
  /** The events of a chip: a click edits it, Ctrl or Cmd + click and Delete / Backspace take it off. */
  const chipEvents = (ref: EntryRef): Record<string, (ev: any) => void> => ({
    onclick: (ev) => { if (ev?.ctrlKey === true || ev?.metaKey === true) { ev.preventDefault?.(); o.onRemove(ref); } else o.onEdit(ref); },
    onkeydown: (ev) => { if ((ev?.key === 'Delete' || ev?.key === 'Backspace') && ev.repeat !== true) { ev.preventDefault?.(); o.onRemove(ref); } },
  });
  const chipTitle = (tip: string | null): string => (tip === null ? S08.removeHint : `${tip} ${S08.removeHint}`);
  const chip = (e: FilterEntry, ref: EntryRef): any => {
    const off = e.off === true, title = chipTitle(entryTitle(e, o.labels));
    return off
      ? el(doc, 'button', { type: 'button', class: 'as-chip as-chipf', 'aria-haspopup': 'dialog', 'data-off': '1', title, ...chipEvents(ref) }, [
        el(doc, 'span', { class: 'as-chip-t' }, [entryText(e, o.labels)]), el(doc, 'span', { class: 'as-chip-s' }, [S08.off]),
      ])
      : el(doc, 'button', { type: 'button', class: 'as-chip', 'aria-haspopup': 'dialog', title, ...chipEvents(ref) }, [entryText(e, o.labels)]);
  };
  const small = (label: string, onclick: () => void, extra: Record<string, string> = {}): any => el(doc, 'button', { type: 'button', class: 'as-btn sm', ...extra, onclick }, [label]);
  const loadBtn = small(S08.load, () => o.onLoad(), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });

  /** Redraws the chips. A redraw takes the buttons out and puts new ones in: the control that had the focus (a chip by its place, a button by its label) gets it back. */
  function set(next: FilterSpec): void {
    const act = (doc as any).activeElement;
    const inBar = act != null && (filters.contains?.(act) === true || viewbar.contains?.(act) === true);
    const chipAt = inBar ? chips.findIndex((c) => c.node === act) : -1;
    const label: string = inBar ? String(act.textContent ?? '') : '';
    build(next);
    if (!inBar || (doc as any).activeElement != null) return;
    const again = chipAt >= 0 ? chips[chipAt]?.node : undefined;
    const buttons = [...Array.from(filters.childNodes as ArrayLike<any>), ...Array.from(viewbar.childNodes as ArrayLike<any>), ...(right ? Array.from(right.childNodes as ArrayLike<any>) : [])];
    (again ?? buttons.find((b) => String(b.tagName).toLowerCase() === 'button' && b.textContent === label))?.focus?.();
  }
  function build(next: FilterSpec): void {
    spec = next;
    chips = [];
    clear(filters);
    if (right?.parentNode === viewbar) viewbar.removeChild(right);
    right = null;
    loadBtn.parentNode?.removeChild(loadBtn);
    saveBtn = null;
    if (!hasEntries(spec)) {
      addBtn = small(S08.addFilter, o.onAdd);
      right = el(doc, 'span', { class: 'as-vb-r' }, [reprocessBtn, addBtn, loadBtn]);
      viewbar.appendChild(right);
      return;
    }
    if (reprocessBtn !== null) { right = el(doc, 'span', { class: 'as-vb-r' }, [reprocessBtn]); viewbar.appendChild(right); }
    if (savedName !== null) filters.appendChild(el(doc, 'span', { class: 'as-fname' }, [S08.savedName(savedName, savedModified)]));
    const any = spec.anyOf ?? [];
    if (any.length > 0) {
      const ref: EntryRef = { group: 'any', index: 0 };
      const node = el(doc, 'button', { type: 'button', class: 'as-chip', 'aria-haspopup': 'dialog', 'data-any': '1', title: chipTitle(null), ...chipEvents(ref) }, [S08.anyOf + any.map(text).join(S08.or)]);
      chips.push({ ref, node });
      filters.appendChild(node);
    }
    spec.all.forEach((e, index) => { const ref: EntryRef = { group: 'all', index }; const node = chip(e, ref); chips.push({ ref, node }); filters.appendChild(node); });
    addBtn = small(S08.addFilter, o.onAdd);
    saveBtn = small(S08.save, () => o.onSave());
    for (const b of [addBtn, small(S08.addAny, o.onAddAny), saveBtn, loadBtn, small(S08.clear, o.onClear)]) filters.appendChild(b);
  }
  set(spec);

  return {
    viewbar, filters,
    get hasFilters() { return hasEntries(spec); },
    set,
    focusChip(ref) {
      const hit = ref ? (chips.find((c) => c.ref.group === ref.group && (ref.group === 'any' || c.ref.index === ref.index)) ?? chips.find((c) => c.ref.group === ref.group)) : undefined;
      (hit?.node ?? addBtn)?.focus?.();
    },
    loadButton: loadBtn,
    setLoadOpen(open) { loadBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); },
    setSaved(name, modified) { if (name === savedName && modified === savedModified) return; savedName = name; savedModified = modified; set(spec); },
    get saveButton() { return saveBtn; },
    setLead(node) { viewbar.insertBefore(node, viewbar.childNodes[0] ?? null); },
    setPrefs(node) { viewbar.insertBefore(node, right?.parentNode === viewbar ? right : null); },
    setReprocess(node) { if (node === reprocessBtn) return; reprocessBtn = node; set(spec); },
  };
}

// ---- what is kept ---------------------------------------------------------------------------------------------------------------
/** A kept filter as read back; `refused`: it was not taken (the caller keeps what it has, or starts with no filter). */
export interface StoredFilter { spec: FilterSpec; lost: number; refused?: true }
const NONE = (): StoredFilter => ({ spec: { all: [] }, lost: 0, refused: true });
/** A canonical text of any JSON value: object keys sorted, recursively. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object' && v !== null) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
/** The identity of an entry by content (column and condition), whatever the key order of its condition. */
export const entryKey = (e: FilterEntry): string => canonical([e.col, e.cond]);

/** One entry as the Worker would take it in a query (its message check), or null. */
function workerEntry(e: unknown): FilterEntry | null {
  const m = parseMessage({ type: 'query', gen: 1, sort: [{ col: 'name', dir: 'asc' }], conds: [{ k: 'filter', spec: { all: [e] } }] });
  const c = m && m.type === 'query' ? m.conds?.[0] : undefined;
  return c && c.k === 'filter' ? (c.spec.all[0] ?? null) : null;
}
const isNat = (n: unknown): boolean => typeof n === 'number' && Number.isInteger(n) && n >= 0;
/**
 * A kept filter (`ui_state` `filter:<view>` or `saved_filter.spec`, the JSON text or its object) read back with the owner refs under `base`.
 * Every owner condition must be the stored form `{type:'owner', op:'oneOf', ref, n}` with `ref` = `base` or `base#k`, and every other entry one the Worker
 * accepts; a container condition, an Item ID condition, an owner id, a ref of another holder or an entry the Worker refuses leaves no filter (half a filter
 * would mislead) and sets `refused`.
 * `lost`: how many owners of the kept filter have no `owner_ref` row any more (their character was removed); a condition that lost them all is dropped.
 */
export function parseStored(raw: unknown, base: string, rows: readonly OwnerRefRow[]): StoredFilter {
  let x = raw;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch { return NONE(); } }
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return NONE();
  const o = x as { all?: unknown; anyOf?: unknown };
  const mine = (ref: unknown): boolean => typeof ref === 'string' && (ref === base || (ref.startsWith(`${base}#`) && /^[1-9]\d{0,3}$/.test(ref.slice(base.length + 1))));
  const checked = (v: unknown): unknown[] | null => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) return null;
    for (const e of v) {
      const c = (e as { cond?: Record<string, unknown> } | null)?.cond;
      if (c?.type === 'owner') {
        if (c.op !== 'oneOf' || !mine(c.ref) || !isNat(c.n) || 'ownerIds' in c || Object.keys(c).length !== 4) return null;
        const { cond: _c, ...rest } = e as Record<string, unknown>;
        if (workerEntry({ ...rest, cond: { type: 'owner', op: 'oneOf', ownerIds: [1] } }) === null) return null;
      } else if (workerEntry(e) === null || c?.type === 'container' || (e as { col?: unknown }).col === ITEM_ID_COL) return null;
    }
    return v;
  };
  const all = checked(o.all), anyOf = checked(o.anyOf);
  if (all === null || anyOf === null) return NONE();
  const back = deserializeFilter(JSON.stringify(anyOf.length > 0 ? { all, anyOf } : { all }), rows.filter((r) => mine(r.ref)));
  const norm = (l: readonly FilterEntry[]): FilterEntry[] | null => { const got = l.map(workerEntry); return got.every((e) => e !== null) ? (got as FilterEntry[]) : null; };
  const nAll = norm(back.spec.all), nAny = norm(back.spec.anyOf ?? []);
  if (nAll === null || nAny === null) return NONE();
  return { spec: nAny.length > 0 ? { all: nAll, anyOf: nAny } : { all: nAll }, lost: back.lost };
}

// ---- editing the list of entries (pure) -----------------------------------------------------------------------------------------
const groupOf = (s: FilterSpec, g: EntryRef['group']): readonly FilterEntry[] => (g === 'all' ? s.all : (s.anyOf ?? []));
function withGroup(s: FilterSpec, g: EntryRef['group'], list: FilterEntry[]): FilterSpec {
  if (g === 'all') return s.anyOf ? { all: list, anyOf: s.anyOf } : { all: list };
  return list.length > 0 ? { all: s.all, anyOf: list } : { all: s.all };
}
/** The entry at `ref`, or null. */
export const entryAt = (s: FilterSpec, ref: EntryRef): FilterEntry | null => groupOf(s, ref.group)[ref.index] ?? null;
/** Replaces the entry at `ref`; an index outside the group (a new entry is -1) adds at the end. */
export function putEntry(s: FilterSpec, ref: EntryRef, e: FilterEntry): FilterSpec {
  const list = [...groupOf(s, ref.group)];
  if (ref.index < 0 || ref.index >= list.length) list.push(e); else list[ref.index] = e;
  return withGroup(s, ref.group, list);
}
/** The whole group without entries (the any-of chip stands for its group). */
export function dropGroup(s: FilterSpec, group: EntryRef['group']): FilterSpec { return withGroup(s, group, []); }
export function dropEntry(s: FilterSpec, ref: EntryRef): FilterSpec {
  return withGroup(s, ref.group, groupOf(s, ref.group).filter((_, i) => i !== ref.index));
}
/** A copy of the entry right after it. */
export function copyEntry(s: FilterSpec, ref: EntryRef): FilterSpec {
  const list = [...groupOf(s, ref.group)];
  const e = list[ref.index];
  if (!e) return s;
  list.splice(ref.index + 1, 0, structuredClone(e));
  return withGroup(s, ref.group, list);
}
/** Switches the entry off, or on again. */
export function flipEntry(s: FilterSpec, ref: EntryRef): FilterSpec {
  const e = entryAt(s, ref);
  if (!e) return s;
  const { off, ...rest } = e;
  return putEntry(s, ref, off === true ? rest : { ...rest, off: true });
}
/**
 * The current filter with a saved one added after it (Load with Ctrl), or null when a group would pass the Worker's `MAX_ENTRIES` (the filter stays).
 * Adding must not widen the filter: when both have an any-of group, a group of one entry is a condition of its own and joins `all` first; two groups of two
 * or more entries merge into one (no exact form in one any-of group; docs/open_design_sync/divergence.md).
 */
export function addSavedFilter(cur: FilterSpec, got: FilterSpec): FilterSpec | null {
  const both = (cur.anyOf?.length ?? 0) > 0 && (got.anyOf?.length ?? 0) > 0;
  const lift = (s: FilterSpec): { all: FilterEntry[]; anyOf: FilterEntry[] } =>
    (both && s.anyOf!.length === 1 ? { all: [...s.all, s.anyOf![0]!], anyOf: [] } : { all: [...s.all], anyOf: [...(s.anyOf ?? [])] });
  const a = lift(cur), b = lift(got);
  const all = [...a.all, ...b.all], anyOf = [...a.anyOf, ...b.anyOf];
  if (all.length > MAX_ENTRIES || anyOf.length > MAX_ENTRIES) return null;
  return anyOf.length > 0 ? { all, anyOf } : { all };
}
/** The filter with only the owners in `keep` (the characters the host lists): an owner condition left empty goes; the same object when nothing changed. */
export function keepOwners(s: FilterSpec, keep: ReadonlySet<number>): FilterSpec {
  let changed = false;
  const prune = (l: readonly FilterEntry[]): FilterEntry[] => l.flatMap((e): FilterEntry[] => {
    if (e.cond.type !== 'owner') return [e];
    const ids = e.cond.ownerIds.filter((id) => keep.has(id));
    if (ids.length === e.cond.ownerIds.length) return [e];
    changed = true;
    return ids.length === 0 ? [] : [{ ...e, cond: { ...e.cond, ownerIds: ids } }];
  });
  const all = prune(s.all), anyOf = prune(s.anyOf ?? []);
  if (!changed) return s;
  return anyOf.length > 0 ? { all, anyOf } : { all };
}
