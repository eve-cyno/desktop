// The library's menus and dialogs of the addendum board (board-library-menus-2026-11-04: the row menu). One menu or popover is open at a time, drawn in a
// .fm-float on the window root and placed from the row's rectangle (--x, --y). Escape and the action close it and give the focus back to the row. The actions go to the
// app and to the views that own them (export, solver, batch, the tree's delete confirmation); this file keeps no library state.
import type { App } from '../app/app.js';
import { hasAttribution } from '../logic/badges.js';
import { ALSO_FIRST, ALSO_MORE, type AlsoInPlace } from '../logic/alsoin.js';
import type { ExportItem } from '../logic/export.js';
import { formatNumber, plural } from '../logic/format.js';
import type { Folder, LibraryRow } from '../logic/model.js';
import { t } from '../logic/strings.js';
import { canDelete, DRAFTS_ID, movePlace, UNFILED_ID, type TreeNode } from '../logic/tree.js';
import type { BatchView } from './batch-view.js';
import { button, openDialog, type Dialog } from './dialog.js';
import { el, placeFloat, replace, setAttrs } from './dom.js';
import type { ExportView } from './export-view.js';
import { entryMenu, type MenuEntry, type MenuItem } from './menus.js';
import { cleanLine } from './sanitize.js';
import type { SolverPilot, SolverView } from './solver-view.js';

export const CLASSES: readonly string[] = ['fm-pop', 'fm-also', 'fm-also-h', 'fm-also-l', 'fm-ib', 'fm-sr', 'fm-srr', 'is-more', 'fm-shipn', 'fm-sub', 'fm-float', 'fm-status', 'fm-field', 'fm-lbl', 'fm-err', 'is-bad', 'fm-hint', 'fm-fp', 'fm-tree', 'fm-node', 'fm-tw', 'fm-nm', 'fm-cnt', 'fm-bdgs', 'fm-bdg', 'fm-kbd'];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'maxlength': [], 'spellcheck': [], 'role': ['alert', 'tree', 'treeitem', 'dialog', 'listbox', 'option'], 'title': [], 'type': ['text', 'button'], 'aria-label': [], 'aria-level': [], 'aria-expanded': [], 'aria-selected': [], 'aria-disabled': [],
  'aria-multiselectable': [], 'aria-hidden': [], 'tabindex': [], 'disabled': [], 'dir': ['auto'], 'data-kind': ['root', 'folder'],
};

export interface LibMenusDeps {
  app: Pick<App, 'ops' | 'loadFit' | 'openRow' | 'state' | 'tree' | 'copyAttribution' | 'alsoInList'>;
  /** The shown character, or null (then the entries that act for a character are left out). */
  pilot(): SolverPilot | null;
  solver: Pick<SolverView, 'open'>;
  batch: Pick<BatchView, 'open'>;
  exp: Pick<ExportView, 'copyFit' | 'copyFits' | 'saveFits' | 'notify'>;
  /** Delete for these rows (the tree owns the confirmation). */
  confirmDelete(rows: readonly LibraryRow[]): void;
  onReimport(collectionId: string): void;
  /** Enter on a place of the Also in N list: show that row in the tree. */
  select(row: LibraryRow): void;
  /** Opens the Delete from game confirmation for an in-game row; `ev` is the user's trusted act. Absent: the row menu has no such entry. */
  deleteFromGame?(row: LibraryRow, ev: { readonly isTrusted: boolean }): void;
}
export interface LibMenus {
  rowMenu(row: LibraryRow, anchor: HTMLElement, at?: { x: number; y: number }): void;
  /** The menu of the Local root, a folder or a collection; nothing opens when it would have no entry. */
  nodeMenu(node: TreeNode, anchor: HTMLElement, at?: { x: number; y: number }): void;
  /** F2 on a folder. */
  renameFolder(id: string): void;
  /** F2 on a Local fit: the Rename dialog. */
  renameRow(row: LibraryRow): void;
  /** The Also in N list of a row, drawn from its badge. */
  alsoIn(row: LibraryRow, badge: HTMLElement): void;
  close(): void;
  destroy(): void;
}

export function mount(doc: Document, host: HTMLElement, deps: LibMenusDeps): LibMenus {
  const { app } = deps;
  let open: { float: HTMLElement; anchor: HTMLElement; off(): void } | null = null;
  let dialog: Dialog | null = null;

  function close(restore: boolean): void {
    if (open === null) return;
    const o = open; open = null;
    o.off(); o.float.remove();
    if (restore) o.anchor.focus();
  }
  /** Shows a menu; resolves nothing. Any press outside it closes it. */
  function show(m: { el: HTMLElement; focusFirst(): void }, anchor: HTMLElement, at?: { x: number; y: number }): void {
    close(false);
    host.appendChild(m.el);
    placeFloat(m.el, host, anchor, at);
    const away = (ev: Event): void => { if (!m.el.contains(ev.target as Node)) close(false); };
    doc.addEventListener('mousedown', away);
    open = { float: m.el, anchor, off: () => doc.removeEventListener('mousedown', away) };
    m.focusFirst();
  }

  // ---- the row menu  -------------------------------------------------------------------------------------------------------------------------
  const itemOf = async (r: LibraryRow): Promise<ExportItem | null> => {
    const got = await app.loadFit(r.id);
    return got === null ? null : { name: got.row.name, fit: got.body.fit, description: got.body.description, provenance: got.row.provenance };
  };
  /** The rows the menu acts on: the checked rows when the menu is opened on one of them, else the row alone. */
  const targetsOf = (row: LibraryRow): LibraryRow[] => {
    const picks = app.state().picks;
    if (picks.length < 2 || !picks.includes(row.id)) return [row];
    const model = app.tree();
    return picks.flatMap((id) => { const x = model?.node(`fit:${id}`)?.row; return x === undefined ? [] : [x]; });
  };
  const collectionOf = (r: LibraryRow): string | null => (r.provenance.ref.kind === 'file' && r.ownerKey.startsWith('coll:') ? r.provenance.ref.collectionId : null);

  function rowItems(row: LibraryRow, shut: () => void, anchor: HTMLElement): MenuItem[] {
    const targets = targetsOf(row);
    const entry = (label: string, run: () => void, o: Partial<Pick<MenuEntry, 'key' | 'disabled' | 'reason'>> = {}): MenuEntry => ({ label, run: () => { shut(); run(); }, ...o });
    const reimportId = collectionOf(row);
    const pilot = deps.pilot();
    const many = targets.length > 1;
    const n = targets.length;
    const deletable = targets.filter(canDelete);                     // Del acts on these, so does the menu; the count in its label is theirs
    const movable = targets.every((r) => r.root === 'local');   // the folder loader asks { root: 'local', folderId }: a row of another root would move to a folder that never shows it
    const out: MenuItem[] = [
      entry(many ? t('fm.mn.copyN', { n }) : t('fm.ed.lbl.copyEft'), () => {
        void Promise.all(targets.map(itemOf)).then((list) => {
          const items = list.filter((i): i is ExportItem => i !== null);
          if (items.length === 1) return deps.exp.copyFit(items[0]!);
          if (items.length > 1) return deps.exp.copyFits(items);
          return undefined;
        });
      }),
      entry(many ? t('fm.mn.saveN', { n }) : t('fm.mn.saveEft'), () => {
        void Promise.all(targets.map(itemOf)).then((list) => {
          const items = list.filter((i): i is ExportItem => i !== null);
          if (items.length > 0) return deps.exp.saveFits(items, items.length === 1 ? items[0]!.name : 'fits');
          return undefined;
        });
      }),
      entry(t('fm.ex.7.act.copyAttribution'), () => {
        void itemOf(row).then(async (i) => {
          if (i === null) return;
          const o = await app.copyAttribution(i);
          deps.exp.notify(o.kind === 'copied' ? o.message : t('fm.ex.fail.copy'), o.kind === 'copied' ? 'own' : 'warn');
        });
      }, { disabled: many || !hasAttribution(row.provenance), ...(many || hasAttribution(row.provenance) ? {} : { reason: t('fm.mn.2.attribution') }) }),
      entry(t('fm.lb.11.act.reimport'), () => { if (reimportId !== null) deps.onReimport(reimportId); }, { disabled: many || reimportId === null, ...(many ? {} : { reason: t('fm.mn.2.reimport') }) }),
      entry(t('fm.mn.rename'), () => { renameRow(row); }, { key: t('fm.mn.key.rename'), disabled: many || row.root !== 'local', ...(many ? {} : { reason: t('fm.mn.2.rename') }) }),
      entry(many ? t('fm.mn.moveN', { n }) : t('fm.mn.move'), () => { void openMove(targets); }, { disabled: !movable, ...(movable ? {} : { reason: t('fm.mn.2.move') }) }),
    ];
    // The "Also in N" badge is a mouse target (a button with tabindex -1); a key reaches the same list from here.
    const also = many ? undefined : app.tree()?.node(`fit:${row.id}`)?.badges.find((b) => b.kind === 'alsoIn');
    if (also !== undefined) out.push(entry(`${also.text}…`, () => { alsoIn(row, anchor); }));
    if (pilot !== null) {
      const name = cleanLine(pilot.name);
      out.push('sep',
        entry(t('fm.sv.title.fix', { name }), () => { void app.openRow(row).then(() => deps.solver.open('refit')); }),
        entry(t('fm.sv.title.downgrade', { name }), () => { void app.openRow(row).then(() => deps.solver.open('downgrade')); }),
        // Several rows checked: Convert takes all of them; Fix and Downgrade stay on the right-clicked row.
        entry(many ? t('fm.mn.convert.n', { n, name }) : t('fm.mn.convert', { name }), () => {
          void app.ops().batchSource(many ? { rows: targets, label: t('fm.mn.convert.checked') } : { row }).then((source) => deps.batch.open(source));
        }));
    }
    const bad = deletable.length === 0 ? targets.find((r) => !canDelete(r)) : undefined;
    const why = bad === undefined ? undefined : t(bad.root === 'characters' ? 'fm.mn.2.game' : 'fm.mn.2.community');
    out.push('sep', entry(many ? t('fm.mn.deleteN', { n: deletable.length === 0 ? n : deletable.length }) : t('fm.mn.delete'), () => { deps.confirmDelete(deletable); }, { key: t('fm.mn.key.delete'), disabled: deletable.length === 0, ...(why === undefined ? {} : { reason: why }) }));
    // Delete from game, on an in-game fit's row only (one row, never for checked rows), and only on the user's own act (a gesture entry: a synthetic click opens nothing).
    const fromGame = deps.deleteFromGame;
    if (fromGame !== undefined && !many && row.root === 'characters' && row.provenance.ref.kind === 'esi') {
      out.push({ label: t('fm.lb.24.title'), gesture: true, run: (ev) => { if (ev?.isTrusted !== true) return; shut(); fromGame(row, ev); } });
    }
    return out;
  }

  function rowMenu(row: LibraryRow, anchor: HTMLElement, at?: { x: number; y: number }): void {
    const picked = targetsOf(row).length;
    const title = picked > 1 ? t(plural(picked, { one: 'fm.cp.count.one', other: 'fm.cp.count.other' }) as 'fm.cp.count.one', { n: picked }) : cleanLine(row.name);   // several rows checked: the menu is about all of them, not about the one under the pointer
    const m = entryMenu(doc, { title, items: rowItems(row, () => close(true), anchor) }, (why) => close(why === 'escape'));
    show(m, anchor, at);
  }

  // ---- Rename (a Local fit) -----------------------------------------------------------------------------------------------------------------------------
  function renameRow(row: LibraryRow): void {
    if (row.root !== 'local') return;
    dialog?.close();
    const input = el(doc, 'input', { attrs: { type: 'text', maxlength: 80, spellcheck: false } });
    input.value = row.name;
    const d: Dialog = openDialog(doc, host, { title: t('fm.mn.rename'), label: t('fm.mn.rename'), onClose: () => { d.close(); if (dialog === d) dialog = null; } });
    dialog = d;
    const go = button(doc, t('fm.mn.rename'), { pri: true, on: () => {
      void app.ops().renameRow(row, input.value).then(() => { d.close(); if (dialog === d) dialog = null; });
    } });
    d.body.append(el(doc, 'label', { cls: 'fm-field' }, el(doc, 'span', { cls: 'fm-lbl' }, el(doc, 'span', { text: t('fm.mn.rename.field') })), input));
    d.foot.append(button(doc, t('fm.lb.23.act.cancel'), { on: () => { d.close(); if (dialog === d) dialog = null; } }), go);
    input.addEventListener('keydown', (ev) => { if ((ev as KeyboardEvent).key === 'Enter') { ev.preventDefault(); go.click(); } });
    input.focus();
  }

  // ---- folders  ------------------------------------------------------------------------------------------------------------------------
  const pathOf = (folders: readonly Folder[], id: string | null): string => {
    const names: string[] = [];
    for (let k = id; k !== null; k = folders.find((f) => f.id === k)?.parentId ?? null) names.unshift(folders.find((f) => f.id === k)?.name ?? '');
    return [t('fm.tr.local'), ...names].map(cleanLine).join(' / ');
  };

  /** New folder (parent given) or Rename folder (folder given). `done` gets the folder once it is stored. */
  async function folderDialog(o: { parentId: string | null } | { folder: Folder }, done?: (f: Folder) => void): Promise<void> {
    const folders = await app.ops().folders();
    const rename = 'folder' in o;
    const title = t(rename ? 'fm.mn.4.renameTitle' : 'fm.mn.4.title');
    const input = el(doc, 'input', { attrs: { type: 'text', maxlength: 80, spellcheck: false } });
    input.value = rename ? o.folder.name : '';
    const err = el(doc, 'span', { cls: 'fm-err', attrs: { role: 'alert' } });
    const field = el(doc, 'label', { cls: 'fm-field' }, el(doc, 'span', { cls: 'fm-lbl' }, el(doc, 'span', { text: t('fm.mn.4.field') })), input);
    const d: Dialog = openDialog(doc, host, { title, label: title, onClose: () => { d.close(); } });
    const hint = rename ? t('fm.mn.4.renamed', { name: cleanLine(o.folder.name) }) : t('fm.mn.4.in', { path: pathOf(folders, o.parentId) });
    d.body.append(el(doc, 'p', { cls: 'fm-hint', text: hint }), field);
    let saving = false;                                     // the check for a taken name reads before the first write lands, so a second press would store the folder twice
    const go = button(doc, t(rename ? 'fm.mn.rename' : 'fm.mn.4.create'), { pri: true, disabled: input.value.trim() === '', on: () => {
      if (saving) return;
      saving = true;
      void (async () => {
        try {
          const out = rename ? await app.ops().renameFolder(o.folder.id, input.value) : await app.ops().createFolder(o.parentId, input.value);
          if (out.kind === 'error') { err.textContent = out.text; field.classList.add('is-bad'); if (err.parentNode === null) field.appendChild(err); setAttrs(go, { disabled: true }); input.focus(); return; }   // board: with the error shown, Create/Rename is off until the name changes
          d.close();
          if (out.kind === 'ok') done?.(out.folder);
        } finally { saving = false; }
      })();
    } });
    d.foot.append(button(doc, t('fm.lb.23.act.cancel'), { on: () => { d.close(); } }), go);
    input.addEventListener('input', () => { setAttrs(go, { disabled: input.value.trim() === '' }); field.classList.remove('is-bad'); err.remove(); });
    input.addEventListener('keydown', (ev) => { if ((ev as KeyboardEvent).key === 'Enter' && input.value.trim() !== '') { ev.preventDefault(); go.click(); } });
    input.focus();
  }

  function nodeMenu(node: TreeNode, anchor: HTMLElement, at?: { x: number; y: number }): void {
    const pilot = deps.pilot();
    const entry = (label: string, run: () => void, key?: string): MenuEntry => ({ label, run: () => { close(true); run(); }, ...(key === undefined ? {} : { key }) });
    const items: MenuItem[] = [];
    const isFolder = node.kind === 'folder' && node.key.startsWith('folder:');
    const id = isFolder ? node.key.slice(7) : null;
    const virtual = id === DRAFTS_ID || id === UNFILED_ID;
    if (node.key === 'root:local') items.push(entry(t('fm.mn.3.new'), () => { void folderDialog({ parentId: null }); }));
    else if (isFolder && !virtual) {
      items.push(entry(t('fm.mn.3.new'), () => { void folderDialog({ parentId: id }); }));
      items.push(entry(t('fm.mn.3.rename'), () => { renameFolder(id!); }, t('fm.mn.key.rename')));
    }
    const label = cleanLine(node.label);
    if (pilot !== null && (isFolder || node.kind === 'collection')) {
      if (items.length > 0) items.push('sep');
      items.push(entry(t('fm.mn.convert', { name: cleanLine(pilot.name) }), () => {
        const from = isFolder ? { folderId: id!, label } : { collectionId: node.key.slice(5), label };
        void app.ops().batchSource(from).then((source) => deps.batch.open(source));
      }));
    }
    if (items.length === 0) { close(false); anchor.querySelector('button')?.focus(); return; }
    show(entryMenu(doc, { title: label, items }, (why) => close(why === 'escape')), anchor, at);
  }

  function renameFolder(id: string): void {
    void app.ops().folders().then((all) => { const f = all.find((x) => x.id === id); if (f !== undefined) return folderDialog({ folder: f }); return undefined; });
  }

  // ---- Move to folder  --------------------------------------------------------------------------------------------------------------------------
  async function openMove(rows: readonly LibraryRow[]): Promise<void> {
    if (rows.length === 0) return;
    let folders = await app.ops().folders();
    const places = new Set(rows.map(movePlace));
    const [only] = places; const current = places.size === 1 ? only ?? null : null;
    const allDrafts = rows.every((r) => r.kind === 'draft'); const noDrafts = rows.every((r) => r.kind !== 'draft');
    const title = rows.length > 1 ? t('fm.mn.5.titleN', { n: rows.length }) : t('fm.mn.5.title');
    const hint = rows.length > 1 ? t('fm.mn.5.hintN', { n: rows.length }) : t('fm.mn.5.hint', { name: cleanLine(rows[0]!.name) });
    const expanded = new Set<string>();
    const openPath = (id: string | null): void => { for (let k = id; k !== null; k = folders.find((f) => f.id === k)?.parentId ?? null) expanded.add(k); };
    if (current !== null) openPath(folders.find((f) => f.id === current)?.parentId ?? null);
    let selected: string | null = current;
    interface Line { id: string | null; level: number; label: string; count: number | null; disabled: boolean; expandable: boolean; parent: string | null }
    const lines = (): Line[] => {
      const model = app.tree();
      const out: Line[] = [{ id: null, level: 1, label: t('fm.tr.local'), count: model?.node('root:local')?.count ?? null, disabled: true, expandable: false, parent: null }];
      const cnt = (id: string): number | null => model?.node(`folder:${id}`)?.count ?? null;
      out.push({ id: DRAFTS_ID, level: 2, label: t('fm.tr.drafts'), count: cnt(DRAFTS_ID), disabled: !allDrafts, expandable: false, parent: null });
      const walk = (parent: string | null, level: number): void => {
        for (const f of folders.filter((x) => x.parentId === parent).sort((a, b) => a.name.localeCompare(b.name))) {
          const kids = folders.some((x) => x.parentId === f.id);
          out.push({ id: f.id, level, label: f.name, count: cnt(f.id), disabled: false, expandable: kids, parent });
          if (kids && expanded.has(f.id)) walk(f.id, level + 1);
        }
      };
      walk(null, 2);
      out.push({ id: UNFILED_ID, level: 2, label: t('fm.tr.unfiled'), count: cnt(UNFILED_ID), disabled: !noDrafts, expandable: false, parent: null });
      return out;
    };
    const d: Dialog = openDialog(doc, host, { title, label: title, onClose: () => { d.close(); } });
    const list = el(doc, 'div', { cls: 'fm-tree', attrs: { role: 'tree', 'aria-label': t('fm.lb.pane'), 'aria-multiselectable': true } });
    const keys = el(doc, 'p', { cls: 'fm-hint' },
      el(doc, 'span', { cls: 'fm-kbd', text: '↑ ' }), el(doc, 'span', { cls: 'fm-kbd', text: '↓' }), t('fm.mn.5.keys.move'), el(doc, 'span', { cls: 'fm-kbd', text: '→' }), t('fm.mn.5.keys.open'),
      el(doc, 'span', { cls: 'fm-kbd', text: t('fm.mn.5.key.enter') }), t('fm.mn.5.keys.enter'), el(doc, 'span', { cls: 'fm-kbd', text: t('fm.mn.5.key.esc') }), t('fm.mn.5.keys.esc'));
    d.body.append(el(doc, 'p', { cls: 'fm-hint', text: hint }), el(doc, 'div', { cls: 'fm-fp' }, list), keys);
    const folderOf = (id: string): string | null => (id === DRAFTS_ID || id === UNFILED_ID ? null : id);
    // a move that changes no fit (the current folder, or Unfiled for fits with no folder) cannot be picked
    const canMove = (): boolean => { const s = selected; return s !== null && !rows.every((r) => r.folderId === folderOf(s)) && !lines().find((l) => l.id === s)?.disabled; };
    const move = button(doc, t('fm.mn.5.act'), { pri: true, disabled: true, on: () => { void go(); } });
    async function go(): Promise<void> {
      const dest = selected;
      if (dest === null || !canMove()) return;
      d.close();
      await app.ops().moveRows(rows, folderOf(dest));
    }
    function draw(focus: boolean): void {
      const ls = lines();
      replace(list, ls.map((l) => {
        const badge = l.id !== null && l.id === current ? el(doc, 'span', { cls: 'fm-bdgs' }, el(doc, 'span', { cls: 'fm-bdg' }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: '●' }), t('fm.mn.5.current'))) : null;
        const n = el(doc, 'div', {
          cls: 'fm-node',
          attrs: { role: 'treeitem', 'data-kind': l.id === null ? 'root' : 'folder', 'aria-level': l.level, 'aria-expanded': l.expandable ? expanded.has(l.id!) : undefined,
            'aria-selected': l.id !== null && l.id === selected ? true : undefined, 'aria-disabled': l.disabled && l.id !== null ? true : undefined, tabindex: l.id === selected ? 0 : -1 },
        }, el(doc, 'span', { cls: 'fm-tw', attrs: { 'aria-hidden': true } }), el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' }, text: cleanLine(l.label) }),
          l.count === null ? null : el(doc, 'span', { cls: 'fm-cnt', text: String(l.count) }), badge);
        n.addEventListener('click', () => { if (l.id === null) return; selected = l.id; draw(true); });
        return n;
      }));
      setAttrs(move, { disabled: !canMove() });
      if (focus) (Array.from(list.children).find((c) => (c as HTMLElement).getAttribute('aria-selected') === 'true') as HTMLElement | undefined)?.focus();
    }
    list.addEventListener('keydown', (ev) => {
      const k = (ev as KeyboardEvent).key; const ls = lines().filter((l) => l.id !== null);
      const at = ls.findIndex((l) => l.id === selected);
      const to = (i: number): void => { ev.preventDefault(); const l = ls[Math.max(0, Math.min(ls.length - 1, i))]; if (l !== undefined) { selected = l.id; draw(true); } };
      if (k === 'ArrowDown') to(at + 1);
      else if (k === 'ArrowUp') to(at < 0 ? 0 : at - 1);
      else if (k === 'ArrowRight') { ev.preventDefault(); const l = ls[at]; if (l?.expandable === true) { if (!expanded.has(l.id!)) { expanded.add(l.id!); draw(true); } else to(at + 1); } }
      else if (k === 'ArrowLeft') { ev.preventDefault(); const l = ls[at]; if (l !== undefined && l.expandable && expanded.has(l.id!)) { expanded.delete(l.id!); draw(true); } else if (l?.parent != null) { selected = l.parent; draw(true); } }
      else if (k === 'Enter') { ev.preventDefault(); void go(); }
    });
    d.foot.append(
      button(doc, t('fm.mn.3.new'), { on: () => {
        const parent = selected !== null && selected !== DRAFTS_ID && selected !== UNFILED_ID ? selected : null;
        void folderDialog({ parentId: parent }, (f) => { void app.ops().folders().then((all) => { folders = all; openPath(parent); selected = f.id; draw(true); }); });
      } }),
      button(doc, t('fm.lb.23.act.cancel'), { on: () => { d.close(); } }), move);
    draw(true);
  }

  // ---- Also in N  ---------------------------------------------------------------------------------------------------------------------------
  function alsoIn(row: LibraryRow, badge: HTMLElement): void {
    if (open !== null && open.anchor === badge) { close(true); return; }
    void app.alsoInList(row, { limit: ALSO_FIRST }).then((first) => {
      const places: AlsoInPlace[] = [...first.places]; let cursor = first.cursor; let at = 0; let busy = false;
      if (places.length === 0) return;
      const title = t('fm.bd.alsoIn', { n: formatNumber(first.total) });
      const list = el(doc, 'div', { cls: ['fm-sr', 'fm-also-l'], attrs: { role: 'listbox', 'aria-label': t('fm.mn.8.list') } });
      const closeBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': t('fm.ed.21.act.close') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
      closeBtn.addEventListener('click', () => { close(true); });
      const pop = el(doc, 'div', { cls: ['fm-pop', 'fm-also'], attrs: { role: 'dialog', 'aria-label': title } },
        el(doc, 'div', { cls: 'fm-also-h' }, title, closeBtn),
        el(doc, 'p', { cls: 'fm-hint' }, t('fm.mn.8.hint'), el(doc, 'span', { cls: 'fm-kbd', text: t('fm.mn.5.key.enter') }), t('fm.mn.8.sel')), list);
      const float = el(doc, 'div', { cls: 'fm-float' }, pop);
      const left = (): number => Math.max(0, first.total - places.length);
      const rowsCount = (): number => places.length + (cursor !== undefined && left() > 0 ? 1 : 0);
      const choose = (i: number): void => {
        const p = places[i];
        if (p !== undefined) { close(false); deps.select(p.row); return; }
        if (busy || cursor === undefined) return;
        busy = true;
        void app.alsoInList(row, { limit: ALSO_MORE, cursor }).then((more) => { places.push(...more.places); cursor = more.cursor; busy = false; at = Math.min(places.length - 1, i); draw(true); }, () => { busy = false; });
      };
      function draw(focus: boolean): void {
        const kids = places.map((p, i) => {
          const r = el(doc, 'div', { cls: 'fm-srr', attrs: { role: 'option', 'aria-selected': i === at ? true : undefined, tabindex: i === at ? 0 : undefined } },
            el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' } }, ...(p.row.hullName === '' ? [] : [el(doc, 'span', { cls: 'fm-shipn', text: cleanLine(p.row.hullName) }), ' · ']),
              cleanLine(p.row.name), el(doc, 'span', { cls: 'fm-sub', text: cleanLine(p.path) })),
            el(doc, 'span', { cls: 'fm-bdg', attrs: { title: p.badge.tooltip } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: p.badge.icon }), cleanLine(p.badge.text)));
          r.addEventListener('click', () => { choose(i); });
          return r;
        });
        if (cursor !== undefined && left() > 0) {
          const i = places.length;
          const more = el(doc, 'div', { cls: ['fm-srr', 'is-more'], attrs: { role: 'option', 'aria-selected': i === at ? true : undefined, tabindex: i === at ? 0 : undefined } }, el(doc, 'span', { cls: 'fm-nm', text: t('fm.mn.9', { n: formatNumber(left()) }) }));
          more.addEventListener('click', () => { choose(i); });
          kids.push(more);
        }
        replace(list, kids);
        if (focus) (list.children[at] as HTMLElement | undefined)?.focus();
      }
      float.addEventListener('keydown', (ev) => {
        const k = (ev as KeyboardEvent).key; const n = rowsCount();
        if (k === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(true); }
        else if (k === 'ArrowDown') { ev.preventDefault(); at = Math.min(n - 1, at + 1); draw(true); }
        else if (k === 'ArrowUp') { ev.preventDefault(); at = Math.max(0, at - 1); draw(true); }
        else if (k === 'Enter') { ev.preventDefault(); choose(at); }
      });
      draw(false);
      show({ el: float, focusFirst: () => { draw(true); } }, badge);
    }, () => undefined);
  }

  return {
    rowMenu, nodeMenu, renameFolder, renameRow, alsoIn, close: () => close(false),
    destroy(): void { close(false); dialog?.close(); dialog = null; },
  };
}
