// The search view: the search box, filter chips, results grouped by root with source badges, copies of one design,
// the community states, the syntax help, and the community preview with its attribution footer.
// Ported from design/board-search-2026-11-03.html. Markup through dom.ts only; untrusted text (fit names, authors, sources, URLs) through sanitize.ts.
// What the app does not offer yet is a hook (SearchHooks): the copy of a community fit for the preview, Open as draft, and the clock for the rate-limit countdown.
import type { App } from '../app/app.js';
import type { CopyOutcome, ErrorOutcome } from '../adapters/dataapi.js';
import type { EngineFit, ItemInfo, SlotGroup } from '../engine/types.js';
import { chip as chipText, sourceBadge } from '../logic/badges.js';
import type { ExportItem } from '../logic/export.js';
import type { LibraryRow, Root } from '../logic/model.js';
import { PATH_SEP } from '../logic/alsoin.js';
import { canDelete } from '../logic/tree.js';
import { noResultsText, type ResultItem, type SearchView } from '../logic/search.js';
import { t, type StringId } from '../logic/strings.js';
import { SUPPORT_ACTION, SUPPORT_URL, sourceLabel, supportNote, supportSourceOf } from '../logic/sources.js';
import { append, el, replace, selBar, setAttrs, type Kid } from './dom.js';
import { cleanLine, setUntrusted } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-bar', 'fm-search', 'fm-sr-only', 'fm-kbd', 'fm-pane', 'fm-tree-pane', 'fm-ph', 'fm-acts', 'fm-ib', 'fm-filter', 'fm-fchip', 'fm-sr', 'fm-sr-g', 'fm-cnt',
  'fm-srr', 'is-more', 'is-copy', 'fm-nm', 'fm-shipn', 'fm-sub', 'fm-bdg', 'fm-chip', 'fm-btn', 'is-sm', 'is-pri', 'fm-msg', 'fm-spin', 'fm-tip', 'fm-toast',
  'fm-ed-pane', 'fm-ed', 'fm-ed-h', 'fm-ed-ship', 'fm-ed-tools', 'fm-ed-sub', 'fm-ed-b', 'is-list', 'fm-sl', 'fm-slg', 'fm-slr', 'fm-sli', 'fm-slb', 'fm-sln', 'fm-slc',
  'fm-sls', 'fm-attr', 'fm-url', 'fm-scrim', 'fm-cb', 'is-bad', 'fm-status',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': [], 'type': [], 'placeholder': [], 'dir': [], 'title': [], 'disabled': [], 'tabindex': [],
  'aria-label': [], 'aria-hidden': [], 'aria-pressed': [], 'aria-expanded': [], 'aria-selected': [], 'aria-checked': [], 'aria-multiselectable': [],
  'data-tone': ['ok', 'warn', 'bad', 'own'],
  'data-tier': ['h', 'm', 'l', 'r', 's'],
  'data-state': ['online', 'overheat'],
};

/** Board wording without a state number is in strings.ts under its proposed id; a view reads it through pt(). */
type PendingId = StringId;
const pt = (id: PendingId, p: Readonly<Record<string, string | number>> = {}): string => t(id, p);

export interface SearchHooks {
  /** The shell's search box. Without it the view draws the board's bar with its own box. */
  input?: HTMLInputElement;
  /** Where the preview goes (the editor pane); default: after the results in the host. */
  previewHost?: HTMLElement;
  /** The copy of a community fit (the data API adapter's fetchCopy); without it the preview shows the attribution only. */
  loadCopy?(fitId: string): Promise<CopyOutcome>;
  /** Open as draft: makes a Local draft of the community fit and opens it. */
  onOpenDraft?(fitId: string): void | boolean | Promise<void | boolean>;
  /** The app's clock, for the rate-limit countdown. Without it the adapter's text shows as it is. */
  /** The row menu of a local result row (right click, Menu key, Shift+F10), the same menu as the tree's. `at` is the pointer position of a right click. Community hits have none. */
  onRowMenu?(row: LibraryRow, rowEl: HTMLElement, at?: { x: number; y: number }): void;
  /** The label of the collection a file row belongs to: its source badge names the collection, not Local. */
  collectionLabel?(collectionId: string): string | undefined;
  /** The folder names of a filed Local row, outermost first (the sub-line "Local › Abyss › T5"). */
  folderPath?(row: LibraryRow): string[];
  /** Delete / the Delete {n} button: the confirmation for these rows (the tree's; it counts what can be deleted and says what stays). */
  onDelete?(rows: LibraryRow[], back: () => void): void;
  /** A picked fit that is not among the results (picked in the tree before the search): its row, from the tree model. */
  pickedRow?(id: string): LibraryRow | undefined;
  /** The close button (x) ended the search: the shell puts the focus in the tree. */
  onClose?(): void;
  clock?: { now(): number; setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void };
}
export type SearchApp = Pick<App, 'state' | 'subscribe' | 'engine' | 'openRow' | 'togglePick' | 'pickMany' | 'clearPicks' | 'searchType' | 'searchSubmit' | 'saveCommunity' | 'copyEft' | 'copyAttribution'>;

const ROOT_LABEL: Record<Root, 'fm.tr.characters' | 'fm.tr.corporation' | 'fm.tr.alliance' | 'fm.tr.community' | 'fm.tr.local'> = {
  characters: 'fm.tr.characters', corporation: 'fm.tr.corporation', alliance: 'fm.tr.alliance', community: 'fm.tr.community', local: 'fm.tr.local',
};
const SOURCE_ICON: Record<string, string> = { esi: '◎', file: '⇣', dataapi: '⦾', local: '▤' };
const TIER: Partial<Record<SlotGroup, 'h' | 'm' | 'l' | 'r' | 's'>> = { high: 'h', mid: 'm', low: 'l', rig: 'r', subsystem: 's', service: 's' };
const LETTER: Record<SlotGroup, string> = { high: 'H', mid: 'M', low: 'L', rig: 'R', subsystem: 'S', service: 'S' };
const GROUPS: SlotGroup[] = ['high', 'mid', 'low', 'rig', 'subsystem', 'service'];
const FILTER_TOKEN = /(?:^|\s)((?:ship|tag|source|owner|fits):(?:"[^"]*"|\S+))/gi;
const SEP = ' · ';

type Entry = { kind: 'more' } | { kind: 'row'; row: LibraryRow };
interface Preview {
  row: LibraryRow; fitId: string; openerKey: string; token: number;
  /** The row the editor had when the preview opened: the preview gives way when the editor shows another one (it covers the editor while it is open). */
  editorAtOpen: string | null;
  copy: CopyOutcome | null; fit: EngineFit | null; names: Map<number, ItemInfo>; cap: Partial<Record<SlotGroup, number>>;
  toast: { tone: 'ok' | 'own' | 'warn'; text: string; action?: { label: string; on(): void } } | null;
}

export function mount(doc: Document, host: Element, app: SearchApp, hooks: SearchHooks = {}): { destroy(): void } {
  const hostEl = host as HTMLElement;
  const entries = new Map<string, Entry>();
  const rowEls = new Map<string, HTMLElement>();
  const expandBtns = new Map<string, HTMLElement>();
  const expanded = new Set<string>();
  let order: string[] = [];
  let activeKey = '';
  let tipOpen = false;
  let timer: number | undefined;
  let pv: Preview | null = null;
  let previewEl: HTMLElement | null = null;
  let previewToken = 0;
  let lastFocus: string | null = null;
  let pickAnchor: string | null = null;                                // the fit id a Shift-click range starts from: the last row picked by a click or Space
  let dead = false;

  // ---- frame ---------------------------------------------------------------------------------------------------------------------------------------
  let box: HTMLInputElement;
  let bar: HTMLElement | null = null;
  if (hooks.input) box = hooks.input;
  else {
    box = el(doc, 'input', { attrs: { type: 'search', placeholder: pt('fm.sr.field') } });
    bar = el(doc, 'header', { cls: 'fm-bar' }, el(doc, 'label', { cls: 'fm-search' },
      el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '⌕' }), el(doc, 'span', { cls: 'fm-sr-only', text: pt('fm.sr.field') }), box,
      el(doc, 'span', { cls: 'fm-kbd', attrs: { 'aria-hidden': true }, text: '/' })));
  }
  const syntaxBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': pt('fm.sr.syntax') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '?' }));
  const closeBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': pt('fm.sr.close') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
  const deleteBtn = el(doc, 'button', { cls: ['fm-btn', 'is-bad', 'is-sm'], attrs: { type: 'button' } });
  const actsEl = el(doc, 'div', { cls: 'fm-acts' }, syntaxBtn, closeBtn);
  const filterBar = el(doc, 'div', { cls: 'fm-filter', attrs: { role: 'toolbar', 'aria-label': pt('fm.sr.filters') } });
  const list = el(doc, 'div', { cls: 'fm-sr', attrs: { role: 'listbox', 'aria-label': pt('fm.sr.results'), 'aria-multiselectable': true } });
  const pane = el(doc, 'section', { cls: ['fm-pane', 'fm-tree-pane'], attrs: { 'aria-label': pt('fm.sr.pane') } },
    el(doc, 'div', { cls: 'fm-ph', text: pt('fm.sr.results') }, actsEl), filterBar, list);
  // The selection bar (board-deselect-all-2026-11-13): the pane's last child, there while a fit is picked. The button hands the focus to the active row first; Escape does not clear here.
  const sel = selBar(doc, () => { (rowEls.get(activeKey) ?? box).focus(); app.clearPicks(); });
  pane.appendChild(sel.done);
  append(hostEl, [bar, pane]);

  // ---- helpers -------------------------------------------------------------------------------------------------------------------------------------
  const btn = (text: string, o: { pri?: boolean; sm?: boolean; disabled?: boolean; on(): void }): HTMLElement => {
    const b = el(doc, 'button', { cls: ['fm-btn', o.sm !== false && 'is-sm', o.pri === true && 'is-pri'], attrs: { type: 'button', disabled: o.disabled === true ? true : undefined }, text });
    b.addEventListener('click', () => o.on());
    return b;
  };
  const badge = (icon: string, text: string, tone?: 'own', title?: string): HTMLElement => {
    const b = el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': tone, title } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: icon }));
    b.appendChild(doc.createTextNode(cleanLine(text)));
    return b;
  };
  const fitIdOf = (r: LibraryRow): string => (r.provenance.ref.kind === 'dataapi' ? r.provenance.ref.fitId : r.id);
  const isCommunity = (r: LibraryRow): boolean => r.root === 'community' && r.provenance.source === 'dataapi';

  /** Corporation, Alliance and Local rows say where they stand: "{root} › {collection}" (then the doctrine), "{root} › Drafts", "{root} › Unfiled" or "{root} › {folders}". */
  function subOf(r: LibraryRow): string {
    const p = r.provenance;
    if (r.root === 'community') return p.author ? pt('fm.sr.by', { author: p.author }) : '';
    if (r.root === 'characters') {
      const id = /^char:(\d+)$/.exec(r.ownerKey)?.[1];
      return app.state().characters.list.find((c) => String(c.id) === id)?.name ?? '';
    }
    const parts: string[] = [t(ROOT_LABEL[r.root])];
    if (r.root === 'local') parts.push(...(r.folderId === null ? [t(r.kind === 'draft' ? 'fm.tr.drafts' : 'fm.tr.unfiled')] : hooks.folderPath?.(r) ?? []));
    else {
      const label = r.provenance.ref.kind === 'file' ? hooks.collectionLabel?.(r.provenance.ref.collectionId) : undefined;
      if (label !== undefined) parts.push(label);
      if (p.doctrine) parts.push(p.doctrine);
    }
    return parts.join(PATH_SEP);
  }

  // ---- results -------------------------------------------------------------------------------------------------------------------------------------
  function resultRow(key: string, r: LibraryRow, o: { item?: ResultItem; copy?: boolean }): HTMLElement {
    const sub = subOf(r);
    const nm = el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto', title: cleanLine(`${r.hullName === '' ? '' : `${r.hullName}${SEP}`}${r.name}${sub === '' ? '' : ` (${sub})`}`) } });   // the line is cut with an ellipsis: the whole name is the tooltip
    append(nm, [
      r.hullName === '' ? null : el(doc, 'span', { cls: 'fm-shipn', text: cleanLine(r.hullName) }),
      `${r.hullName === '' ? '' : SEP}${cleanLine(r.name)}`,
      sub === '' ? null : el(doc, 'span', { cls: 'fm-sub', text: cleanLine(sub) }),
    ]);
    const label = r.provenance.ref.kind === 'file' ? hooks.collectionLabel?.(r.provenance.ref.collectionId) : undefined;
    const b = sourceBadge(r, label === undefined ? {} : { collectionLabel: label });
    const kids: Kid[] = [nm];
    if (o.item !== undefined && o.item.copies > 1) {
      const dk = `${r.root}|${r.designKey}`;
      const open = expanded.has(dk);
      const x = el(doc, 'button', {
        cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-expanded': open, title: open ? undefined : t('fm.sr.9.act.expand') },
        text: `${o.item.copiesText ?? ''} ${open ? '▾' : '▸'}`,
      });
      x.addEventListener('click', (ev) => { ev.stopPropagation(); if (open) expanded.delete(dk); else expanded.add(dk); expandBtns.delete(dk); lastFocus = `btn:${dk}`; renderResults(); });
      expandBtns.set(dk, x);
      kids.push(x);
    }
    kids.push(badge(SOURCE_ICON[r.provenance.source] ?? SOURCE_ICON.local!, b.text, undefined, b.tooltip));
    if (r.kind === 'draft') kids.push(badge('◆', t('fm.bd.draft'), 'own'));
    const pickable = !isCommunity(r);                                                  // a community hit is not in the library: it has no check box and no pick
    if (pickable) kids.unshift(el(doc, 'span', { cls: 'fm-cb', attrs: { 'aria-hidden': true }, text: '✓' }));
    const e = el(doc, 'div', { cls: ['fm-srr', o.copy === true && 'is-copy'], attrs: { role: 'option', tabindex: -1, 'aria-checked': pickable ? app.state().picks.includes(r.id) : undefined } }, ...kids);
    e.addEventListener('click', (ev) => {
      const m = ev as MouseEvent;
      if (pickable && m.shiftKey === true) { pickRange(key); return; }
      if (pickable && ((ev.target as HTMLElement).closest?.('.fm-cb') != null || m.ctrlKey === true || m.metaKey === true)) { lastFocus = key; pick(r.id); return; }
      activate(key);
    });
    e.addEventListener('focus', () => { activeKey = key; applyRoving(); });
    return e;
  }

  function groupHead(label: string, count: string, extra: Kid = null): HTMLElement {
    return el(doc, 'div', { cls: 'fm-sr-g', attrs: { role: 'presentation' } }, el(doc, 'span', { text: label }), extra, el(doc, 'span', { cls: 'fm-cnt', text: count }));
  }
  function msg(tone: 'own' | 'warn' | 'bad', role: 'status' | 'alert', paragraphs: string[], action?: Kid): HTMLElement {
    return el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': tone, role } }, ...paragraphs.map((p) => el(doc, 'p', { text: p })), action);
  }
  const iconChip = (icon: string, text: string, tone?: 'warn'): HTMLElement =>
    el(doc, 'span', { cls: 'fm-chip', attrs: { 'data-tone': tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: icon }), text);

  /** The community outcome as it shows now; a quota with the app clock counts down and ends. */
  function communityNow(c: ErrorOutcome | null): { c: ErrorOutcome; seconds: number | null } | null {
    if (c === null) return null;
    if (c.kind !== 'quota') return { c, seconds: null };
    if (hooks.clock === undefined || c.retryAt === undefined) return { c, seconds: c.seconds ?? null };
    const left = Math.ceil((c.retryAt - hooks.clock.now()) / 1000);
    return left > 0 ? { c, seconds: left } : null;
  }

  function communityBlock(cn: { c: ErrorOutcome; seconds: number | null }): Kid[] {
    const { c, seconds } = cn;
    const head = (chipEl: Kid): HTMLElement => groupHead(t('fm.tr.community'), '', chipEl);
    switch (c.kind) {
      case 'quota': {
        const text = seconds === null ? c.text : t(c.id === 'fm.sr.4.keyed' ? 'fm.sr.4.keyed' : 'fm.sr.4', { seconds });
        const label = seconds === null ? (c.chip ?? '') : chipText('communityPaused', { seconds });
        return [head(iconChip('⧗', label, 'warn')), msg('warn', 'status', [text])];
      }
      case 'rateLimited': return [head(null), msg('warn', 'status', [c.text])];
      case 'keyRequired': return [head(null), msg('own', 'status', [c.text])];
      case 'keyRejected': return [head(null), msg('bad', 'alert', [c.text])];
      case 'offline': {
        const retry = btn(t('fm.sr.8.act.retry'), { on: () => { void app.searchSubmit(); } });
        return [head(iconChip('⌀', c.chip ?? t('fm.chip.offline'))), msg('warn', 'status', [c.text], el(doc, 'div', { cls: 'fm-acts' }, retry))];
      }
      default: return [head(null), msg('own', 'status', [c.text])];
    }
  }

  function renderResults(): void {
    if (dead) return;
    if (timer !== undefined) { hooks.clock?.clearTimeout(timer); timer = undefined; }
    const st = app.state();
    const v: SearchView = st.search.view;
    const cn = communityNow(st.search.community);
    const active = doc.activeElement;
    let keep: string | null = lastFocus;
    lastFocus = null;
    if (keep === null && active !== null) for (const [k, e] of rowEls) if (e === active) keep = k;

    entries.clear(); rowEls.clear(); order = [];
    const kids: Kid[] = [];
    if (tipOpen) kids.push(el(doc, 'div', {}, el(doc, 'div', { cls: 'fm-tip', attrs: { role: 'tooltip' }, text: t('fm.sr.10') })));
    const add = (key: string, e: Entry, node: HTMLElement): void => { entries.set(key, e); rowEls.set(key, node); order.push(key); kids.push(node); };

    const sr12 = v.notice === t('fm.sr.12');
    // One order for every state, the tree's and that of the searched-places note (My characters, Corporation, Alliance, Community, Local): Community stands in its slot with its results or its notice.
    const showGroup = (g: (typeof v.groups)[number]): void => {
      kids.push(groupHead(t(ROOT_LABEL[g.root]), String(g.items.length)));
      for (const item of g.items) {
        const key = `r:${g.root}:${item.row.id}`;
        add(key, { kind: 'row', row: item.row }, resultRow(key, item.row, { item }));
        if (item.copies > 1 && expanded.has(`${g.root}|${item.row.designKey}`)) {
          for (const m of item.members) { const ck = `c:${g.root}:${m.id}`; add(ck, { kind: 'row', row: m }, resultRow(ck, m, { copy: true })); }
        }
      }
    };
    for (const g of v.groups) if (g.root !== 'community' && g.root !== 'local') showGroup(g);
    const communityGroup = v.groups.find((g) => g.root === 'community');
    const localGroup = v.groups.find((g) => g.root === 'local');
    if (communityGroup !== undefined) showGroup(communityGroup);
    const hasCommunity = communityGroup !== undefined;
    if (v.state === 'searching') {
      if (!hasCommunity) kids.push(groupHead(t('fm.tr.community'), '…'));
      // The status row stands first, where it is seen; at the end of a long list it was out of view
      kids.splice(tipOpen ? 1 : 0, 0, el(doc, 'div', { cls: 'fm-srr', attrs: { role: 'status' } }, el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), el(doc, 'span', { cls: 'fm-nm', text: t('fm.sr.2') })));
    } else if (cn !== null) {
      const block = communityBlock(cn);
      kids.push(...(hasCommunity ? block.slice(1) : block));
    } else if (sr12) {
      kids.push(groupHead(t('fm.tr.community'), ''), msg('own', 'status', [t('fm.sr.12')]));
    }
    if (localGroup !== undefined) showGroup(localGroup);
    else if (v.groups.length === 0 && (cn !== null || sr12) && v.state !== 'searching') kids.push(groupHead(t('fm.tr.local'), '0'));   // Local stays, empty
    if (v.groups.length === 0 && v.state === 'results' && v.notice !== null && cn === null && !sr12) {
      const searched = v.notice === noResultsText(['Local', 'Community'], true);
      if (searched || v.notice === noResultsText(['Local'], false)) {
        const places = [t('fm.tr.characters'), t('fm.tr.corporation'), t('fm.tr.alliance'), ...(searched ? [t('fm.tr.community')] : []), t('fm.tr.local')];
        kids.push(msg('own', 'status', [noResultsText(places, true), ...(searched ? [] : [t('fm.sr.3.notSearched')])]));
      }
    }
    if (v.uncheckedText !== null) kids.push(msg('own', 'status', [v.uncheckedText]));   // the count line (board-search, fits: count line)
    if (v.communityPrompt !== null) {
      const e = el(doc, 'div', { cls: ['fm-srr', 'is-more'], attrs: { role: 'option', tabindex: -1 } },
        el(doc, 'span', { cls: 'fm-nm', text: `⌕ ${cleanLine(v.communityPrompt)}` }), el(doc, 'span', { cls: 'fm-kbd', text: pt('fm.sr.enter') }));
      e.addEventListener('click', () => activate('more'));
      e.addEventListener('focus', () => { activeKey = 'more'; applyRoving(); });
      add('more', { kind: 'more' }, e);
    }
    const top = list.scrollTop;                                  // a refresh after a library change keeps the scroll position
    replace(list, kids);
    if (top > 0) list.scrollTop = top;
    if (!entries.has(activeKey)) activeKey = order[0] ?? '';
    applyRoving();
    patchDelete();
    patchSel();
    if (keep !== null) (rowEls.get(keep) ?? (keep.startsWith('btn:') ? expandBtns.get(keep.slice(4)) : undefined))?.focus();
    renderChips();
    if (cn !== null && cn.c.kind === 'quota' && cn.seconds !== null && hooks.clock !== undefined && cn.c.retryAt !== undefined) {
      timer = hooks.clock.setTimeout(() => { timer = undefined; renderResults(); }, 1000);
    }
    if (pv !== null && !rowEls.has(pv.openerKey) && !v.groups.some((g) => g.items.some((i) => i.members.some((m) => m.id === pv!.row.id)))) closePreview(false);
  }

  /** The picked fits among the results: Delete in search acts on what the list shows, never on a pick made in the tree and out of sight. */
  function pickedRows(): LibraryRow[] {
    const here = new Map<string, LibraryRow>();
    for (const e of entries.values()) if (e.kind === 'row') here.set(e.row.id, e.row);
    return app.state().picks.flatMap((id) => { const x = here.get(id); return x === undefined ? [] : [x]; });
  }
  function patchDelete(): void {
    const n = pickedRows().filter(canDelete).length;
    if (n === 0) { deleteBtn.remove(); return; }
    deleteBtn.textContent = pt('fm.lb.deleteN', { n });
    if (actsEl.firstChild !== deleteBtn) actsEl.insertBefore(deleteBtn, actsEl.firstChild);
  }

  /** The selection bar counts the whole selection; picks that are not among the results (picked in the tree, hidden by this search) are "not shown". */
  function patchSel(): void {
    const n = app.state().picks.length;
    if (!sel.patch(n, pickedRows().length)) { sel.bar.remove(); return; }
    if (sel.bar.parentNode !== pane) pane.insertBefore(sel.bar, sel.done.nextSibling);
  }

  /** After the delete dialog: the rows were drawn again meanwhile, so the focus goes to the row with this key, else the first row, else the box. */
  function backTo(key: string | undefined): void { (rowEls.get(key ?? '') ?? rowEls.get(order[0] ?? '') ?? box).focus(); }

  function applyRoving(): void {
    for (const [k, e] of rowEls) setAttrs(e, { tabindex: k === activeKey ? 0 : -1, 'aria-selected': k === activeKey ? true : undefined });
  }

  function renderChips(): void {
    const tokens = [...box.value.matchAll(FILTER_TOKEN)].map((m) => m[1]!);
    replace(filterBar, tokens.map((tok, n) => {
      const c = el(doc, 'button', { cls: 'fm-fchip', attrs: { type: 'button', 'aria-pressed': true, title: /^fits:/i.test(tok) ? pt('fm.sr.fits.notApplied') : undefined }, text: `${cleanLine(tok)} ×` });
      c.addEventListener('click', () => {
        // the n-th filter token of the box as it is now, not the first substring that equals this chip's text
        const at = [...box.value.matchAll(FILTER_TOKEN)][n];
        if (at !== undefined) {
          const from = at.index + at[0].length - at[1]!.length;
          box.value = `${box.value.slice(0, from)} ${box.value.slice(from + at[1]!.length)}`.replace(/\s{2,}/g, ' ').trim();
        }
        renderChips();
        void app.searchType(box.value);
      });
      return c;
    }));
  }

  /** Toggles one pick; a row that becomes picked is the start of the next Shift-click range. */
  function pick(id: string): void {
    app.togglePick(id);
    if (app.state().picks.includes(id)) pickAnchor = id;
  }
  /** Shift-click: picks the result rows from the anchor (else the last pick, if it is among the results) to this row, both included, in display order; with no start among the results, this row alone. */
  function pickRange(key: string): void {
    const e = entries.get(key);
    if (e?.kind !== 'row') return;
    const idAt = (k: string): string | undefined => { const x = entries.get(k); return x?.kind === 'row' && !isCommunity(x.row) ? x.row.id : undefined; };
    const inResults = (id: string | null): id is string => id !== null && order.some((k) => idAt(k) === id);
    const from = [pickAnchor, app.state().picks.at(-1) ?? null].find(inResults) ?? null;
    const b = order.indexOf(key);
    const a = from === null ? b : order.findIndex((k) => idAt(k) === from);
    const ids = [...new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1).flatMap((k) => { const id = idAt(k); return id === undefined ? [] : [id]; }))];
    lastFocus = key;
    app.pickMany(ids);
    pickAnchor = e.row.id;
  }
  /** A Shift-mousedown on a result row (or the "more" row) would start a text selection across the rows (the browser's own Shift-click range): it is a pick range here. */
  const onListMouseDown = (ev: Event): void => {
    if ((ev as MouseEvent).shiftKey !== true) return;
    const key = keyOfRow(ev.target as HTMLElement);
    const e = key === undefined ? undefined : entries.get(key);
    if (e !== undefined) ev.preventDefault();               // community rows and the "more" row too: no text selection across them
  };

  function activate(key: string): void {
    const e = entries.get(key);
    if (e === undefined) return;
    if (e.kind === 'more') { void app.searchSubmit(); return; }
    if (isCommunity(e.row)) openPreview(e.row, key);
    else void app.openRow(e.row);
  }

  // ---- keys ----------------------------------------------------------------------------------------------------------------------------------------
  /** The row menu of the local result row `key`; a community hit, a "more" row or a missing hook does nothing and returns false. */
  function openRowMenu(key: string | undefined, at?: { x: number; y: number }): boolean {
    const e = key === undefined ? undefined : entries.get(key);
    const rowEl = key === undefined ? undefined : rowEls.get(key);
    if (e === undefined || rowEl === undefined || e.kind !== 'row' || isCommunity(e.row) || hooks.onRowMenu === undefined) return false;
    hooks.onRowMenu(e.row, rowEl, at);
    return true;
  }
  const keyOfRow = (target: HTMLElement | null | undefined): string | undefined => {
    const rowEl = target?.closest?.('.fm-srr') ?? null;
    return [...rowEls].find(([, e]) => e === rowEl)?.[0];
  };
  const onListContext = (ev: Event): void => {
    const key = keyOfRow(ev.target as HTMLElement);
    const m = ev as MouseEvent;
    if (openRowMenu(key, typeof m.clientX === 'number' ? { x: m.clientX, y: m.clientY } : undefined)) ev.preventDefault();
  };
  function move(to: string | undefined): void { if (to !== undefined) rowEls.get(to)?.focus(); }
  const onListKey = (ev: KeyboardEvent): void => {
    const target = ev.target as HTMLElement;
    const rowEl = target.closest?.('.fm-srr') ?? null;
    const key = [...rowEls].find(([, e]) => e === rowEl)?.[0];
    const i = key === undefined ? -1 : order.indexOf(key);
    switch (ev.key) {
      case 'ArrowDown': ev.preventDefault(); move(order[Math.min(order.length - 1, i + 1)]); break;
      case 'ArrowUp': ev.preventDefault(); move(order[Math.max(0, i - 1)]); break;
      case 'Home': ev.preventDefault(); move(order[0]); break;
      case 'End': ev.preventDefault(); move(order[order.length - 1]); break;
      case 'Enter': if (key !== undefined && target.tagName.toLowerCase() !== 'button') { ev.preventDefault(); closeTip(); activate(key); } break;
      case 'Escape': if (tipOpen) { tipOpen = false; renderResults(); } break;
      case ' ': {
        const e = key === undefined ? undefined : entries.get(key);
        if (e?.kind === 'row' && !isCommunity(e.row) && target.tagName.toLowerCase() !== 'button') { ev.preventDefault(); lastFocus = key ?? null; pick(e.row.id); }
        break;
      }
      case 'Delete': {
        const e = key === undefined ? undefined : entries.get(key);
        const picked = pickedRows();
        const rows = picked.length > 0 ? picked : e?.kind === 'row' && !isCommunity(e.row) ? [e.row] : [];
        if (rows.length > 0) { ev.preventDefault(); hooks.onDelete?.(rows, () => backTo(key)); }
        break;
      }
      case 'ContextMenu': if (openRowMenu(key)) ev.preventDefault(); break;
      case 'F10': if (ev.shiftKey && openRowMenu(key)) ev.preventDefault(); break;
      default:
    }
  };
  const onBoxInput = (): void => { renderChips(); void app.searchType(box.value); };
  const onBoxKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Enter') { ev.preventDefault(); closeTip(); void app.searchSubmit(); }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); move(order[0]); }
    else if (ev.key === 'Escape' && tipOpen) { tipOpen = false; renderResults(); }
  };
  const onDocKey = (ev: KeyboardEvent): void => {
    if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = (ev.target as HTMLElement | null)?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (ev.target as HTMLElement | null)?.isContentEditable === true) return;
    if (doc.querySelector('.fm-scrim') !== null) return;   // a modal dialog is open: its focus trap stays (gaps suspicion search-view.ts)
    ev.preventDefault();
    box.focus();
  };
  /** The help closes on a click anywhere but the ? button and the help itself (a row, Save to Local, Open as draft, the page), on Enter in the box or on a row, and on Escape. */
  function closeTip(): void { if (tipOpen) { tipOpen = false; renderResults(); } }
  const onDocClick = (ev: MouseEvent): void => {
    if (!tipOpen) return;
    const at = ev.target as Node | null;
    if (at !== null && (syntaxBtn === at || syntaxBtn.contains(at) || (at as HTMLElement).closest?.('.fm-tip') != null)) return;
    closeTip();
  };
  syntaxBtn.addEventListener('click', () => { tipOpen = !tipOpen; renderResults(); });
  deleteBtn.addEventListener('click', () => { const rows = pickedRows(); if (rows.length > 0) hooks.onDelete?.(rows, () => backTo(undefined)); });
  /** x is the same as emptying the box: the search ends and the tree comes back. */
  closeBtn.addEventListener('click', () => { box.value = ''; renderChips(); void app.searchType('').then(() => { if (!dead) hooks.onClose?.(); }); });
  doc.addEventListener('click', onDocClick);
  list.addEventListener('keydown', onListKey);
  list.addEventListener('mousedown', onListMouseDown);
  list.addEventListener('contextmenu', onListContext);
  box.addEventListener('input', onBoxInput);
  box.addEventListener('keydown', onBoxKey);
  doc.addEventListener('keydown', onDocKey);

  // ---- preview -------------------------------------------------------------------------------------------------------------------------------
  const editorId = (): string | null => (app as Partial<SearchApp & { editorRow(): LibraryRow | null }>).editorRow?.()?.id ?? null;
  function openPreview(row: LibraryRow, openerKey: string): void {
    const token = ++previewToken;
    pv = { row, fitId: fitIdOf(row), openerKey, token, editorAtOpen: editorId(), copy: null, fit: null, names: new Map(), cap: {}, toast: null };
    renderPreview();
    focusPreview();
    if (hooks.loadCopy === undefined) return;
    void hooks.loadCopy(pv.fitId).then(async (out) => {
      if (pv === null || pv.token !== token || dead) return;
      pv.copy = out;
      if (out.kind === 'copy') await prepare(pv, out.eft);
      if (pv !== null && pv.token === token && !dead) renderPreview();
    }, () => undefined);
  }
  async function prepare(p: Preview, eft: string): Promise<void> {
    const engine = app.engine();
    try {
      const fit = (await engine.parse(eft)).fits[0]?.fit;
      if (fit === undefined) return;
      p.fit = fit;
      const ids = [fit.hullTypeId, ...fit.modules.flatMap((m) => (m.chargeTypeId === undefined ? [m.typeId] : [m.typeId, m.chargeTypeId]))];
      p.names = await engine.itemInfo([...new Set(ids)]);
      const ev = await engine.evaluate(fit, { kind: 'allV' }, undefined, 'idle');
      for (const g of GROUPS) { const c = ev.resources.slots[g]?.capacity; if (c !== undefined) p.cap[g] = c; }
    } catch { /* the engine is stopped or does not know an item: the list shows what it has */ }
  }
  function closePreview(refocus: boolean): void {
    const key = pv?.openerKey;
    pv = null; previewToken++;
    previewEl?.remove(); previewEl = null;
    if (refocus) (key === undefined ? box : (rowEls.get(key) ?? box)).focus();
  }
  const focusPreview = (): void => { previewEl?.querySelector<HTMLElement>('.fm-ed-tools button')?.focus(); };

  function itemOf(p: Preview): ExportItem | null {
    return p.copy?.kind === 'copy' && p.fit !== null ? { name: p.copy.name || p.row.name, fit: p.fit, provenance: p.copy.provenance } : null;
  }
  function toast(tone: 'ok' | 'own' | 'warn', text: string, action?: { label: string; on(): void }): void {
    if (pv === null) return;
    pv.toast = action === undefined ? { tone, text } : { tone, text, action };
    renderPreview();
  }
  function copyEft(): void {
    const p = pv; const item = p === null ? null : itemOf(p);
    if (p === null || item === null) return;
    void app.copyEft(item).then((out) => {
      if (!out.copied) { toast('warn', t('fm.ex.fail.copy')); return; }
      toast(out.action ? 'own' : 'ok', out.message, out.action ? { label: t('fm.ex.7.act.copyAttribution'), on: () => { void app.copyAttribution(item).then((r) => { if (r.copied) toast('ok', r.message); }); } } : undefined);
    });
  }
  function save(): void {
    const p = pv;
    if (p === null) return;
    void app.saveCommunity(p.fitId, 'local').then((r) => toast(r.kind === 'saved' ? 'ok' : 'warn', r.kind === 'saved' ? pt('fm.sr.11.saved') : pt('fm.sr.11.saveFailed')));
  }
  function copyLink(p: Preview): void {
    const url = p.copy?.kind === 'copy' ? (p.copy.provenance.sourceUrl ?? p.row.provenance.sourceUrl) : p.row.provenance.sourceUrl;
    if (url === undefined) return;
    void app.copyAttribution({ name: '', fit: p.fit ?? { hullTypeId: 0, modules: [], drones: [], cargo: [], implants: [] }, provenance: { source: 'local', ref: { kind: 'local', id: '' }, sourceUrl: url } });
  }

  function copySupport(p: Preview): void {
    void app.copyAttribution({ name: '', fit: p.fit ?? { hullTypeId: 0, modules: [], drones: [], cargo: [], implants: [] }, provenance: { source: 'local', ref: { kind: 'local', id: '' }, sourceUrl: SUPPORT_URL } });
  }

  /** "Source: X · by A · L" with the parts the source left out dropped. */
  function attributionText(p: Preview): string {
    const prov = p.copy?.kind === 'copy' ? p.copy.provenance : p.row.provenance;
    const empty = new Set(t('fm.ed.19', { source: '', author: '', license: '' }).split(SEP).map((x) => x.trim()));
    return t('fm.ed.19', { source: sourceLabel(prov.sourceName) ?? prov.sourceUrl ?? '', author: prov.author ?? '', license: prov.license ?? '' })
      .split(SEP).map((x) => x.trim()).filter((x) => !empty.has(x)).join(SEP);
  }

  function slotList(p: Preview): HTMLElement {
    const fit = p.fit!;
    const kids: HTMLElement[] = [];
    const nameOf = (id: number): string => p.names.get(id)?.name ?? `#${id}`;
    for (const g of GROUPS) {
      const mods = fit.modules.filter((m) => m.group === g).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
      if (mods.length === 0) continue;
      const tier = TIER[g];
      const cap = p.cap[g];
      kids.push(el(doc, 'div', { cls: 'fm-slg', attrs: { 'data-tier': tier, role: 'presentation' } },
        el(doc, 'span', { text: pt(`fm.sr.11.${g}`) }), el(doc, 'span', { text: cap === undefined ? String(mods.length) : `${mods.length} / ${cap}` })));
      for (const m of mods) {
        const state = m.state === 'online' ? 'fm.sr.11.online' : m.state === 'overheat' ? 'fm.sr.11.overheat' : 'fm.sr.11.offline';
        const glyph = m.state === 'online' ? '●' : m.state === 'overheat' ? '▲' : '○';
        const body = el(doc, 'div', { cls: 'fm-slb' }, el(doc, 'div', { cls: 'fm-sln', text: cleanLine(nameOf(m.typeId)) }),
          m.chargeTypeId === undefined ? null : el(doc, 'div', { cls: 'fm-slc', text: `↳ ${cleanLine(nameOf(m.chargeTypeId))}` }));
        kids.push(el(doc, 'div', { cls: 'fm-slr', attrs: { 'data-tier': tier, role: 'option' } },
          el(doc, 'span', { cls: 'fm-sli', attrs: { 'aria-hidden': true }, text: LETTER[g] }), body,
          el(doc, 'span', { cls: 'fm-sls', attrs: { 'data-state': m.state === 'offline' ? undefined : m.state } },
            el(doc, 'span', { attrs: { 'aria-hidden': true }, text: glyph }), el(doc, 'span', { cls: 'fm-sr-only', text: pt(state) }))));
      }
    }
    return el(doc, 'div', { cls: 'fm-sl', attrs: { role: 'listbox', 'aria-label': pt('fm.sr.11.slots'), tabindex: 0 } }, ...kids);
  }

  function renderPreview(): void {
    if (dead) return;
    const p = pv;
    if (p === null) return;
    const focused = doc.activeElement as HTMLElement | null;
    const refocus = previewEl !== null && focused !== null && previewEl.contains(focused) ? focused.textContent : null;
    const copy = p.copy;
    const ship = copy?.kind === 'copy' && copy.ship !== '' ? copy.ship : p.row.hullName;
    const name = copy?.kind === 'copy' && copy.name !== '' ? copy.name : p.row.name;
    const prov = copy?.kind === 'copy' ? copy.provenance : p.row.provenance;
    const url = prov.sourceUrl;

    const shipEl = el(doc, 'span', { cls: 'fm-shipn' }); setUntrusted(shipEl, ship);
    const nameEl = el(doc, 'span'); setUntrusted(nameEl, name);
    const b = sourceBadge(p.row);
    const sub = el(doc, 'div', { cls: 'fm-ed-sub' }, shipEl, nameEl, badge(SOURCE_ICON.dataapi!, b.text, undefined, b.tooltip));

    const tools = el(doc, 'div', { cls: 'fm-ed-tools' },
      btn(t('fm.sr.11.act.saveLocal'), { pri: true, on: save }),
      btn(t('fm.sr.11.act.openDraft'), { on: () => { void Promise.resolve(hooks.onOpenDraft?.(p.fitId)).then((ok) => { if (ok !== false && pv === p) closePreview(false); }); } }),
      btn(t('fm.sr.11.act.copyEft'), { disabled: itemOf(p) === null, on: copyEft }));
    const toastEl = p.toast === null ? null : el(doc, 'div', { cls: 'fm-toast', attrs: { 'data-tone': p.toast.tone, role: 'status' } },
      el(doc, 'p', { text: p.toast.text }), p.toast.action ? btn(p.toast.action.label, { on: p.toast.action.on }) : null);

    let body: HTMLElement | null = null;
    if (p.fit !== null) body = el(doc, 'div', { cls: ['fm-ed-b', 'is-list'] }, slotList(p));
    else if (copy !== null && copy.kind !== 'copy') body = msg('warn', 'status', [copy.text]);

    const attr = el(doc, 'span'); setUntrusted(attr, attributionText(p));
    const foot = el(doc, 'footer', { cls: 'fm-attr' }, attr);
    if (url !== undefined) {
      const u = el(doc, 'span', { cls: 'fm-url' }); setUntrusted(u, url);
      foot.append(u, btn(t('fm.ed.19.act.copyLink'), { on: () => copyLink(p) }));
    }
    const supportKey = supportSourceOf(p.copy?.kind === 'copy' ? p.copy.provenance : p.row.provenance);
    let support: HTMLElement | null = null;
    if (supportKey !== null) {
      const n = supportNote(supportKey);
      const u = el(doc, 'span', { cls: 'fm-url', text: SUPPORT_URL });
      support = el(doc, 'footer', { cls: 'fm-attr' }, el(doc, 'span', { text: t(n.lead) }), u, el(doc, 'span', { text: t(n.tail) }), btn(t(SUPPORT_ACTION), { on: () => copySupport(p) }));
    }
    if (previewEl === null) {
      previewEl = el(doc, 'section', { cls: ['fm-pane', 'fm-ed-pane'], attrs: { 'aria-label': pt('fm.sr.11.pane') } });
      previewEl.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); closePreview(true); } });
      (hooks.previewHost ?? hostEl).appendChild(previewEl);
    }
    replace(previewEl, [el(doc, 'div', { cls: 'fm-ed' },
      el(doc, 'header', { cls: 'fm-ed-h' }, el(doc, 'span', { cls: 'fm-ed-ship', text: t('fm.sr.11.header') }), tools),
      toastEl, sub, body, foot, support)]);
    if (refocus !== null) [...previewEl.querySelectorAll<HTMLElement>('button')].find((x) => x.textContent === refocus)?.focus();
  }

  // ---- go ------------------------------------------------------------------------------------------------------------------------------------------
  let focusWas = app.state().focus;
  renderResults();
  if (focusWas === 'search') box.focus();
  const off = app.subscribe(() => {
    renderResults();
    const f = app.state().focus;
    if (f === 'search' && focusWas !== 'search') box.focus();
    focusWas = f;
    if (pv !== null && editorId() !== pv.editorAtOpen) closePreview(false);       // another fit is open in the editor now: the preview would hide it
    if (pv !== null) renderPreview();
  });

  return {
    destroy(): void {
      dead = true;
      off();
      if (timer !== undefined) hooks.clock?.clearTimeout(timer);
      doc.removeEventListener?.('keydown', onDocKey); doc.removeEventListener?.('click', onDocClick);
      list.removeEventListener('mousedown', onListMouseDown);
      box.removeEventListener('input', onBoxInput); box.removeEventListener('keydown', onBoxKey);
      bar?.remove(); pane.remove(); previewEl?.remove();
    },
  };
}
