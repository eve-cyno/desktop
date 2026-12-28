// The column chooser, ported from design/board-list-2026-11-03.html. Opened from More > Columns…; the grid follows each change at once
// (`onChange` -> `grid.setColumns(visibleColumns(prefs))`).
//
//   .as-scrim > .as-dlg[role=dialog aria-modal aria-labelledby=<prefix>-t]
//     .as-dlg-h   h2 "Columns"
//     .as-dlg-b   .as-colist > .as-colrow[role=group aria-label=<column name>] x 16: label.as-check (checkbox + name), Move up, Move down (.as-ib)
//     .as-dlg-f   Reset to default, Done (.as-btn.primary)
//
// All sixteen columns are listed in the chosen order; a checkbox shows or hides one, Item cannot be hidden (its checkbox is disabled), the first row's Move up and the
// last row's Move down are disabled. No Cancel: changes apply as they are made. After a move the focus stays on the button that moved the row (on its pair when that
// button is now disabled). Esc acts as Done; Tab stays inside; the focus returns to the opener on close.
//
// Persisted as one `ui_state` row, key `columns:items`: `{ v: 1, order: [<all 16 ids>], hidden: [<ids>] }`. A value that cannot be read gives the default.
import { el, icon, type DocLike } from './dom.js';
import { COLUMNS, DEFAULT_COLUMNS } from './grid.js';
import { S06, S13 } from '../strings.js';
import type { DbPort } from '../ports.js';
import type { ColId } from '../worker/protocol.js';

// ---- the model (pure) -----------------------------------------------------------------------------------------------------------
export const COLUMNS_KEY = 'columns:items';
export const PREFS_VERSION = 1;
/** The sixteen ids in the grid's order (the order of the board's list). */
export const ALL_COLUMNS: readonly ColId[] = Object.keys(COLUMNS);
/** The column that cannot be hidden: the narrow grid and the details depend on it. */
const FIXED: ColId = 'name';

export interface ColumnPrefs { v: typeof PREFS_VERSION; /** all sixteen ids */ order: ColId[]; /** the ids that are off */ hidden: ColId[] }

export const defaultPrefs = (): ColumnPrefs => ({ v: PREFS_VERSION, order: [...ALL_COLUMNS], hidden: ALL_COLUMNS.filter((id) => !DEFAULT_COLUMNS.includes(id)) });

/** The ids the grid shows, in order. */
export const visibleColumns = (p: ColumnPrefs): ColId[] => p.order.filter((id) => !p.hidden.includes(id));

/** Reads a stored value (a JSON string or its object): unknown ids and repeats are dropped, missing ids are added at the end, Item is on. Anything else is the default. */
export function normalizePrefs(raw: unknown): ColumnPrefs {
  let x = raw;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch { return defaultPrefs(); } }
  if (typeof x !== 'object' || x === null) return defaultPrefs();
  const o = x as Record<string, unknown>;
  if (o.v !== PREFS_VERSION || !Array.isArray(o.order) || !Array.isArray(o.hidden)) return defaultPrefs();
  if (![...o.order, ...o.hidden].every((s) => typeof s === 'string')) return defaultPrefs();
  const known = (id: string): boolean => ALL_COLUMNS.includes(id);
  const order = [...new Set((o.order as string[]).filter(known))];
  for (const id of ALL_COLUMNS) if (!order.includes(id)) order.push(id);
  const hidden = [...new Set((o.hidden as string[]).filter((id) => known(id) && id !== FIXED))];
  return { v: PREFS_VERSION, order, hidden };
}

export function togglePrefs(p: ColumnPrefs, id: ColId, on: boolean): ColumnPrefs {
  if (id === FIXED || !p.order.includes(id)) return p;
  const hidden = on ? p.hidden.filter((h) => h !== id) : p.hidden.includes(id) ? p.hidden : [...p.hidden, id];
  return { ...p, hidden };
}

/** `dir` -1 moves the column one place up the list, 1 one place down. At an end nothing moves. */
export function movePrefs(p: ColumnPrefs, id: ColId, dir: -1 | 1): ColumnPrefs {
  const i = p.order.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= p.order.length) return p;
  const order = [...p.order];
  [order[i], order[j]] = [order[j]!, order[i]!];
  return { ...p, order };
}

// ---- the stored row -------------------------------------------------------------------------------------------------------------
export interface ColumnsStore {
  load(): Promise<ColumnPrefs>;
  save(p: ColumnPrefs): Promise<void>;
}
/** The prefs in `ui_state` (a local table, written in any session). A missing or unreadable row is the default. */
export function dbColumnsStore(db: Pick<DbPort, 'query' | 'write'>): ColumnsStore {
  return {
    async load() {
      const r = await db.query({ sql: 'SELECT value FROM ui_state WHERE key = ?1', params: [COLUMNS_KEY], limit: 1 });
      return r.rows.length === 0 ? defaultPrefs() : normalizePrefs(r.rows[0]![0]);
    },
    async save(p) {
      await db.write({ statements: [{ sql: 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', params: [COLUMNS_KEY, JSON.stringify(p)] }] });
    },
  };
}

// ---- the dialog -----------------------------------------------------------------------------------------------------------------
export interface ColumnsOpts {
  /** The `.as` root: the scrim becomes its child. */
  host: any;
  /** Put the scrim before this child (the live region, so it stays last). */
  before?: any;
  /** Prefix of the title id (`as-cols` gives the board's `as-cols-t`). */
  idPrefix?: string;
  prefs: ColumnPrefs;
  /** Called after every change with the new prefs; the page redraws the grid and stores them. */
  onChange(p: ColumnPrefs): void;
  /** Called after the dialog left the DOM (Done and Esc). */
  onClose?(): void;
}
export interface ColumnsDialog {
  root: any;
  isOpen: boolean;
  prefs(): ColumnPrefs;
  close(): void;
}

/** A control of the list: the checkbox or an arrow of a column, or the Reset button. */
type Ctl = { id: ColId; kind: 'cb' | 'up' | 'down' | 'reset' };

export function openColumns<D extends DocLike>(doc: D, o: ColumnsOpts): ColumnsDialog {
  const d = doc as any;
  const opener = d.activeElement ?? null;
  const titleId = `${o.idPrefix ?? 'as-cols'}-t`;
  let prefs = normalizePrefs(o.prefs);
  const label = (id: ColId): string => S06.columns[id as keyof typeof S06.columns] ?? id;

  const list = el(doc, 'div', { class: 'as-colist' });
  const resetBtn = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => change(defaultPrefs(), { id: FIXED, kind: 'reset' }) }, [S13.reset]);
  const doneBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => api.close() }, [S13.done]);
  const dlg = el(doc, 'div', { class: 'as-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, [
    el(doc, 'div', { class: 'as-dlg-h' }, [el(doc, 'h2', { id: titleId }, [S13.title])]),
    el(doc, 'div', { class: 'as-dlg-b' }, [list]),
    el(doc, 'div', { class: 'as-dlg-f' }, [resetBtn, doneBtn]),
  ]);
  const scrim = el(doc, 'div', { class: 'as-scrim' }, [dlg]);

  /** The controls of the current paint, by column and kind. */
  const controls = new Map<string, any>();
  const keyOf = (p: Ctl): string => `${p.id}:${p.kind}`;

  function paint(): void {
    while (list.childNodes.length > 0) list.removeChild(list.childNodes[list.childNodes.length - 1]);
    controls.clear();
    prefs.order.forEach((id, i) => {
      const on = !prefs.hidden.includes(id);
      const box = el(doc, 'input', { type: 'checkbox', checked: on, disabled: id === FIXED, onchange: () => change(togglePrefs(prefs, id, box.checked === true), { id, kind: 'cb' }) });
      box.checked = on;
      const mover = (name: string, dir: -1 | 1, kind: 'up' | 'down', atEnd: boolean) =>
        el(doc, 'button', { type: 'button', class: 'as-ib', 'aria-label': name, title: name, disabled: atEnd, onclick: () => change(movePrefs(prefs, id, dir), { id, kind }) }, [icon(doc, kind)]);
      const up = mover(S13.moveUp, -1, 'up', i === 0), down = mover(S13.moveDown, 1, 'down', i === prefs.order.length - 1);
      controls.set(keyOf({ id, kind: 'cb' }), box); controls.set(keyOf({ id, kind: 'up' }), up); controls.set(keyOf({ id, kind: 'down' }), down);
      list.appendChild(el(doc, 'div', { class: 'as-colrow', role: 'group', 'aria-label': label(id) }, [el(doc, 'label', { class: 'as-check' }, [box, label(id)]), up, down]));
    });
  }

  /** Applies new prefs, repaints, and puts the focus back on the control that was used (its pair when that one is now disabled). */
  function change(next: ColumnPrefs, from: Ctl): void {
    prefs = next;
    paint();
    if (from.kind === 'reset') resetBtn.focus();
    else {
      const same = controls.get(keyOf(from));
      const pair = controls.get(keyOf({ id: from.id, kind: from.kind === 'up' ? 'down' : 'up' }));
      if (same && !same.hasAttribute('disabled')) same.focus(); else if (pair && !pair.hasAttribute('disabled')) pair.focus();
    }
    o.onChange(prefs);
  }

  const focusables = (): any[] => {
    const out: any[] = [];
    const walk = (n: any): void => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        const tag = String(c.tagName).toLowerCase();
        if ((tag === 'button' || tag === 'input') && !c.hasAttribute('disabled')) out.push(c);
        walk(c);
      }
    };
    walk(dlg);
    return out;
  };
  scrim.addEventListener('keydown', (e: any) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); api.close(); return; }
    if (e.key !== 'Tab') return;
    const items = focusables();
    if (items.length === 0) return;
    const at = items.indexOf(d.activeElement);
    const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at < 0 || at === items.length - 1 ? 0 : at + 1);
    e.preventDefault?.();
    items[next].focus();
  });

  paint();
  o.host.insertBefore(scrim, o.before ?? null);
  controls.get(keyOf({ id: prefs.order.find((id) => id !== FIXED)!, kind: 'cb' }))?.focus(); // the first checkbox that can be changed

  const api: ColumnsDialog = {
    root: scrim, isOpen: true,
    prefs: () => prefs,
    close() {
      if (!api.isOpen) return;
      api.isOpen = false;
      scrim.remove();
      opener?.focus?.();
      o.onClose?.();
    },
  };
  return api;
}
