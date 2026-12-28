// The library tree pane: five roots, owner nodes, group/collection/doctrine/folder/source/fit rows, badges and chips, per-character states
// the filter row, multi-select with Space, the windowed list (about 40 rows live), row details and the delete confirmation.
// Ported from design/board-library-2026-11-03.html. Markup through dom.ts only. The WAI-ARIA tree: roving tabindex, arrows, Home, End, Enter,
// Space, `*` and type-ahead over the model. The row menu, the "Also in N" list and the library menu are not drawn here:
// they are the TreeHooks below.
import type { App } from '../app/app.js';
import type { LibraryRow } from '../logic/model.js';
import { hasAttribution } from '../logic/badges.js';
import { formatNumber, plural } from '../logic/format.js';
import { t } from '../logic/strings.js';
import { SUPPORT_ACTION, SUPPORT_URL, sourceLabel, supportNote, supportSourceOf } from '../logic/sources.js';
import { canDelete, typeAhead, windowFor, type FlatRow, type TreeFilter, type TreeNode } from '../logic/tree.js';
import type { LibraryFly } from '../logic/flyas.js';
import { el, placeFloat, selBar, setAttrs, setStyle, type Kid } from './dom.js';
import { mountStrip } from './flyas-view.js';
import { implantsDepsOf, mountImplants } from './implants-view.js';
import { checkMenu, type CheckMenu } from './menus.js';
import { cleanLine } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-pane', 'fm-tree-pane', 'fm-fly', 'fm-ph', 'fm-acts', 'fm-ib', 'fm-filter', 'fm-fchip', 'fm-scroll', 'fm-tree', 'fm-node', 'fm-tw', 'fm-face', 'fm-nm', 'fm-cnt',
  'fm-bdgs', 'fm-bdg', 'fm-chip', 'fm-cb', 'fm-shipn', 'fm-note', 'fm-msg', 'fm-btn', 'is-sm', 'is-pri', 'has-note', 'fm-sr-only', 'fm-skel', 'fm-vlist', 'fm-vsp',
  'fm-status', 'fm-tip', 'fm-url', 'fm-scrim', 'fm-dlg', 'fm-dlg-h', 'fm-dlg-b', 'fm-dlg-f', 'fm-muted', 'fm-hint', 'is-bad',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': [], 'aria-label': [], 'aria-level': [], 'aria-expanded': [], 'aria-checked': [], 'aria-selected': [], 'aria-multiselectable': [], 'aria-setsize': [],
  'aria-posinset': [], 'aria-hidden': [], 'aria-haspopup': ['dialog', 'menu'], 'type': ['button'], 'aria-pressed': [], 'aria-busy': [], 'aria-modal': [], 'tabindex': [], 'dir': [], 'title': [], 'disabled': [],
  'data-kind': ['root', 'owner', 'folder', 'group', 'collection', 'doctrine', 'source', 'action'],
  'data-tone': ['warn', 'bad', 'own'],
};

/** Board wording that has no spec text id; the texts are in strings.ts. */
export const BOARD_TEXT = {
  pane: t('fm.lb.pane'),
  refresh: t('fm.lb.refresh'),
  menu: t('fm.lb.menu'),
  filters: t('fm.lb.filters'),
  hull: t('fm.lb.hull'),
  tag: t('fm.lb.tag'),
  source: t('fm.lb.source'),
  searchCommunity: t('fm.lb.searchCommunity'),
} as const;

export type TreeApp = Partial<Pick<App, 'compareAcross' | 'pickMany' | 'implants' | 'clones' | 'reauthorise' | 'implantSets' | 'implantsMenu' | 'engine' | 'editor' | 'implantBonuses'>> & Pick<App, 'state' | 'subscribe' | 'tree' | 'expand' | 'collapse' | 'togglePick' | 'clearPicks' | 'openRow' | 'refreshAll' | 'refreshCharacter'
  | 'runCommand' | 'useTheirs' | 'keepMine' | 'keepBoth' | 'recheckCommunity'>;

/** Actions of elements that live on the addendum board (menus, Also in N list) or need the host (clipboard, delete); every one is optional. */
export interface TreeHooks {
  onAlsoIn?(row: LibraryRow, badge: HTMLElement): void;
  /** The Library header's New fit button opens the hull picker. */
  onNewFit?(button: HTMLElement): void;
  /** The row menu of a fit row (Menu key, Shift+F10, right click). `at` is the pointer position of a right click. */
  onRowMenu?(row: LibraryRow, rowEl: HTMLElement, at?: { x: number; y: number }): void;
  /** The menu of a node that is not a fit (the Local root, a folder, a collection). */
  onNodeMenu?(node: TreeNode, rowEl: HTMLElement, at?: { x: number; y: number }): void;
  /** F2 on a row: rename it (a Local fit, or a folder). */
  onRename?(node: TreeNode, rowEl: HTMLElement): void;
  onLibraryMenu?(button: HTMLElement): void;
  /** In the implant set builder: the same Back up library command as the banner. */
  onBackup?(): void;
  onDelete?(rows: LibraryRow[]): Promise<void> | void;
  /** Where the delete confirmation and the filter menus go: the window root, so a scrim covers the whole window and stays in the page while the search layer replaces this pane. Default: the pane (dialogs), the host (menus). */
  dialogHost?: HTMLElement;
  onReimport?(collectionId: string): void;
  onCopyLink?(url: string): void;
  /** A line the tree has no place for (the answer of a recheck, a failed Base changed choice); the shell shows it as a toast. */
  onNotice?(text: string): void;
  formatTime?(ms: number): string;
  now?(): number;
  /** Fly as in the library: the pane header's button and the strip at the foot of the pane, which follows the focused fit row. */
  fly?: LibraryFly;
}

interface VRow extends FlatRow { key: string; mi: number }
const WINDOW_MIN = 40;           // a run of fit rows longer than this is windowed
const ACTION_KEY = 'action:search';
const TYPE_RESET_MS = 700;
const ICON: Record<string, string> = { draft: '◆', doesNotFit: '×', cannotFly: '!', baseChanged: '⇄', noLongerListed: '∅', alsoIn: '⧉', imported: '⇣', notLive: '◌', mutated: '≈', canFly: '✓' };
const TONE: Record<string, 'own' | 'bad' | 'warn' | undefined> = { draft: 'own', doesNotFit: 'bad', cannotFly: 'warn', baseChanged: 'warn' };
const CHIP: Record<string, { icon: string; tone: 'warn' | 'bad' }> = { 'fm.chip.reauth': { icon: '!', tone: 'warn' }, 'fm.chip.esiBusy': { icon: '⧗', tone: 'warn' }, 'fm.chip.notRead': { icon: '×', tone: 'bad' } };
const PLACE: Record<string, 'fm.tr.local' | 'fm.tr.corporation' | 'fm.tr.alliance' | 'fm.tr.community'> = { local: 'fm.tr.local', corporation: 'fm.tr.corporation', alliance: 'fm.tr.alliance', community: 'fm.tr.community' };

const actionNode: TreeNode = {
  key: ACTION_KEY, kind: 'source', label: BOARD_TEXT.searchCommunity, parentKey: 'root:community', level: 1, count: null, badges: [], expandable: false, expanded: false,
};
const initials = (name: string): string => Array.from(cleanLine(name).split(' ').filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0] ?? '').join('').toUpperCase()).slice(0, 2).join('');

export interface TreeView {
  destroy(): void;
  /** `back` puts the focus back when the dialog closes (the search layer, whose rows are drawn again by then); default: the tree row, else what had the focus. */
  confirmDelete(rows: readonly LibraryRow[], back?: () => void): void;
  /** Puts the focus on the row with this tree key (after the model opened the places above it). */
  reveal(key: string): void;
}
export function mount(doc: Document, host: Element, app: TreeApp, hooks: TreeHooks = {}): TreeView {
  const now = hooks.now ?? ((): number => Date.now());
  const fmtTime = hooks.formatTime ?? ((ms: number): string => new Date(ms).toISOString().slice(11, 16));
  const cache = new Map<string, { el: HTMLElement; sig: string; tipSig: string; tip: HTMLElement | null; hasNote: boolean }>();
  const vlists = new Map<string, HTMLElement>();
  let rows: VRow[] = [];
  let cur = '';
  let typed = ''; let typedAt = 0;
  let loadBusy = false;
  let dialog: { el: HTMLElement; opener: HTMLElement | null } | null = null;
  let anchor: string | null = null;                                     // the fit row a Shift-click range starts from: the last row picked by a click or Space

  // ---- static frame -------------------------------------------------------------------------------------------------------------------------------
  const refreshBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { 'aria-label': BOARD_TEXT.refresh } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '↻' }));
  const menuBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { 'aria-label': BOARD_TEXT.menu } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '⋯' }));
  const flyBtn = hooks.fly === undefined ? null : el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-expanded': hooks.fly.shown() }, text: t('fm.fa.15.label') });
  const newBtn = hooks.onNewFit === undefined ? null : el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.mn.10.new') });
  const deleteBtn = el(doc, 'button', { cls: ['fm-btn', 'is-bad', 'is-sm'], attrs: { type: 'button' } });
  const acts = el(doc, 'div', { cls: 'fm-acts' }, newBtn, flyBtn, refreshBtn, menuBtn);
  const header = el(doc, 'div', { cls: 'fm-ph', text: BOARD_TEXT.pane }, acts);
  const FILTERS = [
    { key: 'hullClass', label: BOARD_TEXT.hull, opts: 'hullClasses' }, { key: 'tag', label: BOARD_TEXT.tag, opts: 'tags' }, { key: 'source', label: BOARD_TEXT.source, opts: 'sources' },
    { key: 'doesNotFit', label: t('fm.cp.4'), opts: null },
  ] as const;
  const chips = FILTERS.map((f) => el(doc, 'button', { cls: 'fm-fchip', attrs: f.opts === null ? { 'aria-pressed': false } : { 'aria-pressed': false, 'aria-haspopup': 'menu', 'aria-expanded': false } }));
  const toolbar = el(doc, 'div', { cls: 'fm-filter', attrs: { role: 'toolbar', 'aria-label': BOARD_TEXT.filters } }, ...chips);
  const treeEl = el(doc, 'div', { cls: 'fm-tree', attrs: { role: 'tree', 'aria-label': BOARD_TEXT.pane, 'aria-multiselectable': true } });
  const scrollEl = el(doc, 'div', { cls: 'fm-scroll' }, treeEl);
  const pane = el(doc, 'section', { cls: ['fm-pane', 'fm-tree-pane'], attrs: { 'aria-label': BOARD_TEXT.pane } }, header, toolbar, scrollEl);
  // The selection bar (board-deselect-all-2026-11-13): after the list, before the Fly strip; there while a fit is picked. The button hands the focus to the current row first.
  const sel = selBar(doc, () => { cache.get(cur)?.el.focus(); app.clearPicks(); });
  pane.appendChild(sel.done);
  host.appendChild(pane);
  // the strip is the last child of the pane (the board's CSS: .fm-tree-pane > .fm-fly). Esc and Close give the focus back to the tree row.
  const fly = hooks.fly;
  const refocus = (): void => { cache.get(cur)?.el.focus(); };
  const implantsDeps = fly === undefined ? null : implantsDepsOf(app, hooks.onBackup === undefined ? {} : { onBackup: hooks.onBackup });
  const implantsCtl = implantsDeps === null ? undefined : mountImplants(doc, implantsDeps);
  const flyView = fly === undefined ? null : mountStrip(doc, pane, fly.strip, {
    ...(implantsCtl === undefined ? {} : { implants: implantsCtl }),
    library: { shown: () => fly.shown(), fitName: () => fly.fitName(), onClose: () => { fly.setShown(false); refocus(); }, onChange: (fn) => fly.onChange(fn) },
    onChoose: (key) => { void fly.openAs(key); },
    onCompareAll: () => app.compareAcross?.(fly.strip, fly.fitName() ?? ''),
  });
  newBtn?.addEventListener('click', () => { hooks.onNewFit?.(newBtn); });
  flyBtn?.addEventListener('click', () => { fly?.setShown(!fly.shown()); });
  const offFly = fly?.onChange(() => { flyBtn?.setAttribute('aria-expanded', String(fly.shown())); });
  let flyKey: string | null = null;

  // ---- helpers ------------------------------------------------------------------------------------------------------------------------------------
  const rowPx = (): 26 | 21 => {
    const view = doc.defaultView;
    const v = view ? parseInt(view.getComputedStyle(pane).getPropertyValue('--fm-row'), 10) : NaN;
    return v === 21 ? 21 : 26;
  };
  function reconcile(parent: HTMLElement, want: readonly Node[]): void {
    want.forEach((n, i) => { if (parent.childNodes[i] !== n) parent.insertBefore(n, parent.childNodes[i] ?? null); });
    while (parent.childNodes.length > want.length) parent.removeChild(parent.lastChild!);
  }
  const text = (s: string): HTMLElement => el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' }, text: cleanLine(s) });
  const button = (label: string, run: () => void, extra?: string): HTMLElement => {
    const b = el(doc, 'button', { cls: ['fm-btn', 'is-sm', extra], attrs: { tabindex: -1 }, text: label });
    b.addEventListener('click', (ev) => { ev.stopPropagation(); run(); });
    return b;
  };
  const charOf = (key: string): number | null => { const m = /^owner:char:(\d+)$/.exec(key); return m ? Number(m[1]) : null; };
  const badgeEl = (b: { kind: string; text: string; tooltip?: string }, row: LibraryRow | undefined): HTMLElement => {
    const tone = TONE[b.kind];
    const popup = b.kind === 'alsoIn' && row !== undefined;                          // the badge is a button that opens the list
    const e = el(doc, popup ? 'button' : 'span', { cls: 'fm-bdg', attrs: { 'data-tone': tone, title: b.tooltip, ...(popup ? { type: 'button', 'aria-haspopup': 'dialog', tabindex: -1 } : {}) } },
      el(doc, 'i', { attrs: { 'aria-hidden': true }, text: ICON[b.kind] ?? '' }), b.text);
    if (b.kind === 'alsoIn' && row) e.addEventListener('click', (ev) => { ev.stopPropagation(); hooks.onAlsoIn?.(row, e); });
    return e;
  };

  function tips(node: TreeNode): HTMLElement[] {
    const out: HTMLElement[] = []; const row = node.row;
    const tip = (...kids: Kid[]): HTMLElement => el(doc, 'div', { cls: 'fm-tip', attrs: { role: 'tooltip' } }, ...kids);
    const acts = (...b: HTMLElement[]): HTMLElement => el(doc, 'div', { cls: 'fm-acts' }, ...b);
    const id = charOf(node.key);
    if (id !== null) {
      const s = app.state().characters.list.find((c) => c.id === id)?.state;
      if (s && (s.kind === 'live' || s.kind === 'zero') && s.asOf !== undefined) out.push(tip(t('fm.lb.9.tip', { time: fmtTime(s.asOf) }), acts(button(t('fm.lb.9.act.refresh'), () => { void app.refreshCharacter(id); }))));
    }
    if (node.kind === 'collection') {
      const cid = node.key.slice(5);
      out.push(tip(t('fm.lb.11.tip'), acts(button(t('fm.lb.11.act.reimport'), () => { if (hooks.onReimport) hooks.onReimport(cid); else app.runCommand('fm.import'); }))));
    }
    if (row) {
      const p = row.provenance;
      const community = p.ref.kind === 'dataapi';                                      // a stored community copy can be asked again; the answer is a notice
      if ((hasAttribution(p) && p.sourceUrl !== undefined) || community) {
        const url = p.sourceUrl;
        const src = supportSourceOf(p); const supportKey = src !== null ? supportNote(src) : null;
        const recheck = community ? button(t('fm.lb.9.act.refresh'), () => {
          void app.recheckCommunity(row.id).then((o) => { if (o.kind !== 'listed' && o.kind !== 'missing' && o.text) hooks.onNotice?.(o.text); });
        }) : null;
        const copy = url !== undefined && hooks.onCopyLink ? button(t('fm.lb.12.act.copyLink'), () => hooks.onCopyLink!(url)) : null;
        out.push(tip(url !== undefined ? el(doc, 'span', { cls: 'fm-url', attrs: { dir: 'auto' }, text: cleanLine(p.license ? t('fm.lb.12.tip', { url, license: p.license }) : url) }) : null,
          recheck !== null || copy !== null ? acts(...[copy, recheck].filter((b): b is HTMLElement => b !== null)) : null,
          supportKey !== null && hooks.onCopyLink ? acts(el(doc, 'span', {}, t(supportKey.lead), ' ', el(doc, 'span', { cls: 'fm-url', text: SUPPORT_URL }), ' \u00b7 ', t(supportKey.tail)),
            button(t(SUPPORT_ACTION), () => hooks.onCopyLink!(SUPPORT_URL))) : null));
      }
      if (row.badges.some((b) => b.kind === 'baseChanged')) {
        const resolve = (run: (id: string) => ReturnType<TreeApp['useTheirs']>) => (): void => {
          void run(row.id).then((o) => { if (o.kind !== 'done') hooks.onNotice?.(t(o.kind === 'missing' ? 'fm.lb.13.missing' : 'fm.lb.13.fail')); });
        };
        out.push(tip(t('fm.lb.13'), acts(
          button(t('fm.lb.13.act.useTheirs'), resolve((id) => app.useTheirs(id))), button(t('fm.lb.13.act.keepMine'), resolve((id) => app.keepMine(id))),
          button(t('fm.lb.13.act.keepBoth'), resolve((id) => app.keepBoth(id))))));
      }
      if (row.badges.some((b) => b.kind === 'noLongerListed')) out.push(tip(cleanLine(t('fm.lb.14', { source: sourceLabel(p.sourceName) ?? t('fm.tr.community') }))));
    }
    return out;
  }

  /** The content of one row (rebuilt only when `sig` changes); the roving state, the position and the detail (tips) are patched in place. */
  function contentOf(r: VRow): { sig: string; build(): HTMLElement } {
    const n = r.node; const st = app.state(); const model = app.tree();
    if (n === null) return { sig: 'skel', build: () => el(doc, 'div', { cls: 'fm-node', attrs: { role: 'treeitem', 'aria-busy': true } }, el(doc, 'div', { cls: 'fm-skel' })) };
    if (r.key === ACTION_KEY) {
      return { sig: 'action', build: () => el(doc, 'div', { cls: 'fm-node', attrs: { role: 'treeitem', 'data-kind': 'action' } }, el(doc, 'span', { cls: 'fm-tw', attrs: { 'aria-hidden': true } }),
        el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' } }, el(doc, 'span', { cls: 'fm-muted', text: '⌕' }), ` ${BOARD_TEXT.searchCommunity}`)) };
    }
    const id = charOf(n.key);
    const cs = id === null ? undefined : st.characters.list.find((c) => c.id === id)?.state;
    const charNote = n.key === 'root:characters' && model && model.charactersState() !== 'list' ? model.charactersState() : null;
    const sig = JSON.stringify([n.kind, n.label, n.count, n.badges, n.row?.hullName, n.row?.provenance.sourceName, n.row?.provenance.author, n.row?.provenance.sourceUrl, n.row?.provenance.license, cs, charNote, st.characters.text]);
    return { sig, build: () => buildRow(n, cs, charNote) };
  }

  function buildRow(n: TreeNode, cs: { kind: string; chip?: string; text?: string; asOf?: number; status?: number } | undefined, charNote: string | null): HTMLElement {
    const st = app.state();
    const kids: Kid[] = [el(doc, 'span', { cls: 'fm-tw', attrs: { 'aria-hidden': true } })];
    const bdgs: HTMLElement[] = []; let note: Kid[] = [];
    const kind = n.kind;
    const count = n.count === null ? null : formatNumber(n.count);
    let label = n.label;
    if (kind === 'fit') {
      const r = n.row!;
      kids.push(el(doc, 'span', { cls: 'fm-cb', attrs: { 'aria-hidden': true }, text: '✓' }));
      kids.push(el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' }, text: undefined }, r.hullName === '' ? null : el(doc, 'span', { cls: 'fm-shipn', text: cleanLine(r.hullName) }),
        `${r.hullName === '' ? '' : ' · '}${cleanLine(n.label)}`));
      for (const b of n.badges) if (b.kind !== 'source') bdgs.push(badgeEl(b, r));
      const p = r.provenance;
      if (hasAttribution(p) && p.sourceName !== undefined && p.author !== undefined) note.push(cleanLine(t('fm.lb.12', { source: sourceLabel(p.sourceName) ?? p.sourceName, author: p.author })));
    } else {
      if (kind === 'owner') {
        const name = cs?.kind === 'error' && cs.asOf === undefined ? n.label : (n.count !== null && (n.count > 0 || cs?.kind === 'live' || cs?.kind === 'zero') ? t(plural(n.count, { one: 'fm.lb.9.one', other: 'fm.lb.9' }) as 'fm.lb.9', { name: n.label, count: n.count }) : n.label);
        label = name;
        kids.push(el(doc, 'span', { cls: 'fm-face', attrs: { 'aria-hidden': true }, text: initials(n.label) }));
      }
      kids.push(text(label));
      if (count !== null && kind !== 'owner' && charNote === null) kids.push(el(doc, 'span', { cls: 'fm-cnt', text: count }));
      if (kind === 'collection') for (const b of n.badges) bdgs.push(badgeEl(b, undefined));
      if (kind === 'owner' && cs) {
        const c = cs.chip ? CHIP[cs.chip] : undefined;
        if (c) bdgs.push(el(doc, 'span', { cls: 'fm-chip', attrs: { 'data-tone': c.tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: c.icon }), t(cs.chip as 'fm.chip.reauth')));
        const id = charOf(n.key)!;
        if (cs.kind === 'reauth' || cs.kind === 'busy' || cs.kind === 'error' || cs.kind === 'engine') {
          note.push(cs.text ?? '');
          if (cs.kind === 'reauth') note.push(el(doc, 'div', { cls: 'fm-acts' }, button(t('fm.lb.5.act'), () => { app.reauthorise?.(id); })));
          else note.push(el(doc, 'div', { cls: 'fm-acts' }, button(t(cs.kind === 'busy' ? 'fm.lb.6.act.retry' : 'fm.lb.7.act.retry'), () => { void app.refreshCharacter(id); })));
        } else if (cs.kind === 'starting') note.push(cs.text ?? '');
        else if (cs.kind === 'zero') note.push(t('fm.lb.8'));
      }
      if (charNote !== null) note.push(el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': charNote === 'notGranted' ? 'warn' : 'own', role: 'status' } }, el(doc, 'p', { text: st.characters.text ?? '' })));
    }
    if (bdgs.length > 0) kids.push(el(doc, 'span', { cls: 'fm-bdgs' }, ...bdgs));
    if (note.length > 0) kids.push(el(doc, 'div', { cls: 'fm-note' }, ...note));
    const dk = kind === 'fit' ? undefined : kind;
    return el(doc, 'div', { cls: ['fm-node', note.length > 0 && 'has-note'], attrs: { role: 'treeitem', 'data-kind': dk } }, ...kids);
  }

  /** Position, expansion, check and roving state: patched in place so a focused element is never replaced for them. */
  function patch(e: HTMLElement, r: VRow, rel: number | null): void {
    const n = r.node; const st = app.state();
    setAttrs(e, {
      'aria-level': r.level + 1, 'aria-setsize': r.setsize, 'aria-posinset': r.posinset,
      'aria-expanded': n !== null && n.expandable && r.key !== ACTION_KEY ? n.expanded : undefined,
      'aria-checked': n?.kind === 'fit' ? st.picks.includes(n.row!.id) : undefined,
      'aria-selected': r.key === cur ? true : undefined, tabindex: r.key === cur ? 0 : -1,
    });
    if (rel !== null) setStyle(e, { '--i': String(rel) });
  }

  // ---- model rows -------------------------------------------------------------------------------------------------------------------------------
  let viewMemo: { flat: FlatRow[]; rows: VRow[] } | null = null;   // the model keeps its flat list until a change, so a scroll event reuses the rows built from it
  function viewRows(): VRow[] {
    const model = app.tree();
    if (!model) return [];
    const flat = model.flatten();
    if (viewMemo !== null && viewMemo.flat === flat) return viewMemo.rows;
    const out: VRow[] = flat.map((f) => ({ ...f, key: f.node?.key ?? `skel:${f.index}`, mi: f.index }));
    const ci = out.findIndex((r) => r.key === 'root:community');
    if (ci >= 0 && out[ci]!.node!.expanded) {
      let end = ci + 1;
      while (end < out.length && out[end]!.level > 0) end++;
      const size = out.slice(ci + 1, end).filter((r) => r.level === 1).length + 1;
      out.splice(end, 0, { index: 0, node: actionNode, level: 1, setsize: size, posinset: size, key: ACTION_KEY, mi: -1 });
    }
    out.forEach((r, i) => { r.index = i; });
    viewMemo = { flat, rows: out };
    return out;
  }

  // ---- render -----------------------------------------------------------------------------------------------------------------------------------
  function render(): void {
    const st = app.state(); const model = app.tree();
    setAttrs(refreshBtn, { disabled: st.refreshing === true, title: st.refreshing === true ? t('fm.lb.refresh.busy') : null });    // the label stays, the title says why
    const hadFocus = doc.activeElement !== null && treeEl.contains(doc.activeElement);
    chipsPatch();
    deletePatch();
    selPatch();
    if (model === null || st.library.kind === 'opening') { renderLoading(st.library.text); return; }
    if (model.filterEmpty()) { renderEmpty(); return; }
    rows = viewRows();
    if (!rows.some((r) => r.key === cur)) cur = rows[0]?.key ?? '';
    const used = new Set<string>(); const want: Node[] = [];
    const px = rowPx();
    let skelToLoad = -1;
    for (let i = 0; i < rows.length;) {
      const r = rows[i]!;
      let j = i;
      const leaf = (x: VRow): boolean => x.node === null || x.node.kind === 'fit';
      if (leaf(r)) { while (j < rows.length && leaf(rows[j]!) && rows[j]!.level === r.level) j++; } else j = i + 1;
      if (leaf(r) && j - i > WINDOW_MIN) {
        const run = rows.slice(i, j);
        const vkey = `v:${r.key}`;
        let vl = vlists.get(vkey);
        const vsp = vl?.firstChild as HTMLElement | undefined;
        if (!vl || !vsp) {
          const sp = el(doc, 'div', { cls: 'fm-vsp' });
          vl = el(doc, 'div', { cls: 'fm-vlist', attrs: { role: 'group' } }, sp); vlists.set(vkey, vl);
        }
        const top = vl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
        const w = windowFor({ scrollTop: Math.max(0, scrollEl.scrollTop - top), viewport: scrollEl.clientHeight || 600, rowPx: px, total: run.length, focusIndex: run.findIndex((x) => x.key === cur) });
        setStyle(vl.firstChild as HTMLElement, { height: `${w.spacer}px` });
        const kids: Node[] = [vl.firstChild!];
        for (const rel of w.indices) { const rr = run[rel]!; used.add(rr.key); kids.push(rowEl(rr, rel)); if (rr.node === null && skelToLoad < 0) skelToLoad = rr.mi; }
        reconcile(vl, kids);
        want.push(vl);
      } else {
        for (let k = i; k < j; k++) { const rr = rows[k]!; used.add(rr.key); want.push(rowEl(rr, null)); if (rr.node === null && skelToLoad < 0) skelToLoad = rr.mi; }
      }
      i = j;
    }
    for (const k of [...cache.keys()]) if (!used.has(k)) cache.delete(k);
    for (const k of [...vlists.keys()]) if (!want.includes(vlists.get(k)!)) vlists.delete(k);
    reconcile(treeEl, want);
    reconcile(scrollEl, [treeEl]);
    if (hadFocus) {
      const c = cache.get(cur)?.el;
      if (c && !c.contains(doc.activeElement)) c.focus();
    }
    if (skelToLoad >= 0 && !loadBusy) {
      loadBusy = true;
      model.ensureLoaded(skelToLoad).then(() => { loadBusy = false; render(); }, () => { loadBusy = false; });
    }
    syncFly();
  }
  /** The strip follows the focused row; only a fit row is followed. */
  function syncFly(): void {
    if (fly === undefined || cur === flyKey) return;
    flyKey = cur;
    const n = rows.find((x) => x.key === cur)?.node;
    fly.focus(n?.kind === 'fit' && n.row ? n.row : null);
  }

  function rowEl(r: VRow, rel: number | null): HTMLElement {
    const c = contentOf(r);
    let entry = cache.get(r.key);
    if (!entry || entry.sig !== c.sig) {
      const e = c.build();
      entry = { el: e, sig: c.sig, tipSig: '', tip: null, hasNote: e.classList.contains('has-note') };
      cache.set(r.key, entry);
      e.addEventListener('focus', () => { if (cur !== r.key) { cur = r.key; render(); } });
    }
    patch(entry.el, r, rel);
    patchTips(entry, r);
    return entry.el;
  }
  /** The details belong to the roving row only; built when it becomes the roving row, kept while it stays. */
  function patchTips(entry: { el: HTMLElement; tipSig: string; tip: HTMLElement | null; hasNote: boolean }, r: VRow): void {
    const want = r.key === cur && r.node ? tips(r.node) : [];
    const sig = r.key === cur && r.node ? `${r.key}:${want.length}:${JSON.stringify(r.node.row?.badges ?? null)}:${JSON.stringify(app.state().characters.list.find((c) => c.id === charOf(r.key))?.state ?? null)}` : '';
    if (sig === entry.tipSig) return;
    entry.tipSig = sig;
    if (entry.tip) { entry.tip.remove(); entry.tip = null; }
    if (want.length > 0) { entry.tip = el(doc, 'div', { cls: 'fm-note' }, ...want); entry.el.appendChild(entry.tip); }
    if (want.length > 0 || entry.hasNote) entry.el.classList.add('has-note'); else entry.el.classList.remove('has-note');
  }

  function renderLoading(sr: string): void {
    const roots = (['characters', 'corporation', 'alliance', 'community', 'local'] as const).map((k) => el(doc, 'div', { cls: 'fm-node', attrs: { role: 'treeitem', 'data-kind': 'root', 'aria-level': 1, 'aria-expanded': k === 'characters' || k === 'local' } },
      el(doc, 'span', { cls: 'fm-tw', attrs: { 'aria-hidden': true } }), text(t(`fm.tr.${k}`)), el(doc, 'span', { cls: 'fm-cnt', text: t('fm.lb.2.count') })));
    const skels = el(doc, 'div', { attrs: { 'aria-hidden': true } }, ...Array.from({ length: 7 }, () => el(doc, 'div', { cls: 'fm-skel' })));
    reconcile(scrollEl, [el(doc, 'div', { cls: 'fm-sr-only', attrs: { role: 'status' }, text: sr }), ...roots, skels]);
  }
  function renderEmpty(): void {
    const model = app.tree()!;
    const clear = button(t('fm.lb.22.act.clear'), () => { model.setFilter({}); render(); });
    clear.setAttribute('tabindex', '0');
    reconcile(scrollEl, [el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own', role: 'status' } }, el(doc, 'p', { text: t('fm.lb.22') }), el(doc, 'div', { cls: 'fm-acts' }, clear))]);
  }
  /** The picked fits as library rows (those the tree model knows). */
  const pickedRows = (): LibraryRow[] => {
    const model = app.tree();
    return app.state().picks.flatMap((id) => { const x = model?.node(`fit:${id}`)?.row; return x ? [x] : []; });
  };
  /** The picks the tree draws now: a fit row in its flat list. The model knows more nodes than it draws (a filter, a closed place), so model.node() cannot say this. */
  function shownPicks(): number {
    const model = app.tree();
    if (model === null || app.state().library.kind === 'opening' || model.filterEmpty()) return 0;
    const drawn = new Set<string>();
    for (const r of viewRows()) if (r.node?.kind === 'fit') drawn.add(r.key);
    return app.state().picks.filter((id) => drawn.has(`fit:${id}`)).length;
  }
  /** With fits picked the header shows Delete {n}; n counts the picks that can be deleted. */
  function deletePatch(): void {
    const n = pickedRows().filter(canDelete).length;
    if (n === 0) { deleteBtn.remove(); return; }
    deleteBtn.textContent = t('fm.lb.deleteN', { n });
    if (acts.firstChild !== deleteBtn) acts.insertBefore(deleteBtn, acts.firstChild);
  }
  /** The selection bar: shown with one pick or more; the count says how many picks the tree does not draw now (a filter or a closed place hides them). */
  function selPatch(): void {
    const n = app.state().picks.length;
    if (!sel.patch(n, n > 0 ? shownPicks() : 0)) { sel.bar.remove(); return; }
    if (sel.bar.parentNode !== pane) pane.insertBefore(sel.bar, sel.done.nextSibling);
  }
  function chipsPatch(): void {
    const model = app.tree();
    const f: TreeFilter = model ? model.filter() : {};
    FILTERS.forEach((d, i) => {
      if (d.opts === null) { const on = f.doesNotFit === true; chips[i]!.textContent = d.label; chips[i]!.setAttribute('aria-pressed', String(on)); return; }
      const n = f[d.key]?.length ?? 0;
      chips[i]!.textContent = n > 0 ? t('fm.lb.filter.count', { label: d.label, n }) : t('fm.lb.filter.plain', { label: d.label });
      chips[i]!.setAttribute('aria-pressed', String(n > 0));
    });
  }

  // ---- actions ----------------------------------------------------------------------------------------------------------------------------------
  const rowOf = (e: Node | null): VRow | undefined => {
    const item = e && (e as Element).closest ? (e as Element).closest('[role="treeitem"]') : null;
    for (const [k, v] of cache) if (v.el === item) return rows.find((r) => r.key === k);
    return undefined;
  };
  function focusRow(i: number): void {
    const r = rows[i]; if (!r) return;
    cur = r.key; render();
    const e = cache.get(cur)?.el; e?.focus(); e?.scrollIntoView?.({ block: 'nearest' });
  }
  function toggle(r: VRow): void {
    const n = r.node;
    if (!n || !n.expandable) return;
    if (n.expanded) app.collapse(n.key); else void app.expand(n.key);
  }
  function activate(r: VRow): void {
    if (r.key === ACTION_KEY) { app.runCommand('fm.search'); return; }
    const n = r.node;
    if (!n) return;
    if (n.kind === 'fit') void app.openRow(n.row!); else toggle(r);
  }
  async function expandSiblings(r: VRow): Promise<void> {
    const n = r.node; if (!n) return;
    for (const s of rows.filter((x) => x.node && x.node.parentKey === n.parentKey && x.level === r.level && x.node.expandable && !x.node.expanded && x.key !== ACTION_KEY)) await app.expand(s.key);
  }

  function openDelete(r: VRow | undefined): void {
    const picked = pickedRows();
    confirmDelete((picked.length > 0 ? picked : r?.node?.row ? [r.node.row] : []), undefined, picked.length === 0);
  }
  /** The delete confirmation for these rows (those that can be deleted); the row menu's Delete, the Delete key and the search layer open the same confirmation. One question for any number. */
  function confirmDelete(rowsIn: readonly LibraryRow[], back?: () => void, focusedOnly = false): void {
    if (!hooks.onDelete) return;
    const target = rowsIn.filter(canDelete);
    if (target.length === 0) return;
    dialog?.el.remove();
    const n = target.length; const stay = rowsIn.length - n;
    const place = [...new Set(target.map((x) => t(PLACE[x.root]!)))].join(', ');
    const title = t(plural(n, { one: 'fm.lb.del.title.one', other: 'fm.lb.del.title' }) as 'fm.lb.del.title', { n });
    const cancel = el(doc, 'button', { cls: 'fm-btn', text: t('fm.lb.23.act.cancel') });
    const ok = el(doc, 'button', { cls: ['fm-btn', 'is-bad'], text: t(plural(n, { one: 'fm.lb.del.act.one', other: 'fm.lb.del.act' }) as 'fm.lb.del.act', { n }) });
    const close = el(doc, 'button', { cls: 'fm-ib', attrs: { 'aria-label': t('fm.ed.21.act.close') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
    const dlg = el(doc, 'div', { cls: 'fm-dlg', attrs: { role: 'alertdialog', 'aria-modal': true, 'aria-label': title } },
      el(doc, 'header', { cls: 'fm-dlg-h' }, el(doc, 'h2', { text: title }), close),
      el(doc, 'div', { cls: 'fm-dlg-b' },
        el(doc, 'p', { cls: 'fm-hint', text: t((focusedOnly && n === 1 ? 'fm.lb.del.body.row' : plural(n, { one: 'fm.lb.del.body.one', other: 'fm.lb.del.body' })) as 'fm.lb.del.body', { n, place }) }),
        stay > 0 ? el(doc, 'p', { cls: 'fm-hint', text: t(plural(stay, { one: 'fm.lb.del.stay.one', other: 'fm.lb.del.stay' }) as 'fm.lb.del.stay', { n: stay }) }) : null),
      el(doc, 'footer', { cls: 'fm-dlg-f' }, cancel, ok));
    const scrim = el(doc, 'div', { cls: 'fm-scrim' }, dlg);
    const opener = doc.activeElement as HTMLElement | null;
    const inPage = (e: HTMLElement | null | undefined): e is HTMLElement => e != null && doc.documentElement.contains(e);
    // the focus goes back to the tree row; while the search layer has taken the tree out of the page, to what opened the dialog
    const shut = (): void => {
      scrim.remove(); dialog = null;
      const row = cache.get(cur)?.el;
      if (inPage(row)) row.focus(); else if (back) back(); else if (inPage(opener)) opener.focus();
    };
    cancel.addEventListener('click', shut); close.addEventListener('click', shut);
    ok.addEventListener('click', () => { shut(); void hooks.onDelete!(target); });
    scrim.addEventListener('keydown', (ev) => {
      const k = ev as KeyboardEvent;
      if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); shut(); return; }          // the window's own Escape (the narrow drawer) must not also run
      if (k.key !== 'Tab') return;
      const order: HTMLElement[] = [close, cancel, ok]; const at = order.indexOf(doc.activeElement as HTMLElement);
      k.preventDefault(); order[(at + (k.shiftKey ? order.length - 1 : 1)) % order.length]!.focus();
    });
    (hooks.dialogHost ?? pane).appendChild(scrim); dialog = { el: scrim, opener };
    cancel.focus();
  }

  /** The menu of a row: a fit's row menu, else the node menu; with neither hook the row's own button (a detail) takes the focus. */
  function openMenu(r: VRow, at?: { x: number; y: number }): void {
    const n = r.node; const e = cache.get(r.key)?.el;
    if (n === null || e === undefined) return;
    if (n.row && hooks.onRowMenu) hooks.onRowMenu(n.row, e, at);
    else if (!n.row && n.kind !== 'owner' && r.key !== ACTION_KEY && hooks.onNodeMenu) hooks.onNodeMenu(n, e, at);
    else e.querySelector('button')?.focus();
  }
  function onContext(ev: Event): void {
    const r = rowOf(ev.target as HTMLElement);
    if (!r || (!hooks.onRowMenu && !hooks.onNodeMenu)) return;
    ev.preventDefault();
    cur = r.key; render();
    const m = ev as MouseEvent;
    openMenu(r, typeof m.clientX === 'number' ? { x: m.clientX, y: m.clientY } : undefined);
  }

  function onKey(ev: Event): void {
    const k = ev as KeyboardEvent;
    const target = k.target as HTMLElement;
    const r = rowOf(target);
    if (!r) return;
    if (target.tagName.toLowerCase() === 'button') {                              // a button in a detail: its own Enter and Space; Escape goes back to the row
      if (k.key === 'Escape') { k.preventDefault(); cache.get(r.key)?.el.focus(); }
      return;
    }
    const i = r.index; const n = r.node;
    const go = (to: number): void => { k.preventDefault(); focusRow(Math.max(0, Math.min(rows.length - 1, to))); };
    switch (k.key) {
      case 'ArrowDown': go(i + 1); return;
      case 'ArrowUp': go(i - 1); return;
      case 'Home': go(0); return;
      case 'End': go(rows.length - 1); return;
      case 'ArrowRight':
        k.preventDefault();
        if (n?.expandable && r.key !== ACTION_KEY) { if (!n.expanded) void app.expand(n.key); else if (rows[i + 1] && rows[i + 1]!.level > r.level) focusRow(i + 1); }
        return;
      case 'ArrowLeft': {
        k.preventDefault();
        if (n?.expandable && n.expanded && r.key !== ACTION_KEY) { app.collapse(n.key); return; }
        const parent = rows.findIndex((x) => x.key === n?.parentKey);
        if (parent >= 0) focusRow(parent);
        return;
      }
      case 'Enter': k.preventDefault(); activate(r); return;
      case ' ': k.preventDefault(); if (n?.kind === 'fit') pick(n.row!.id); return;
      case '*': k.preventDefault(); void expandSiblings(r); return;
      case 'Escape': if (app.state().picks.length > 0) { k.preventDefault(); app.clearPicks(); } return;
      case 'Delete': k.preventDefault(); openDelete(r); return;
      case 'ContextMenu': k.preventDefault(); openMenu(r); return;
      case 'F10': if (k.shiftKey) { k.preventDefault(); openMenu(r); } return;
      case 'F2': if (n !== null && hooks.onRename) { k.preventDefault(); hooks.onRename(n, cache.get(r.key)!.el); } return;
      default:
        if (k.key.length === 1 && !k.ctrlKey && !k.metaKey && !k.altKey) {
          const t0 = now();
          typed = t0 - typedAt > TYPE_RESET_MS ? k.key : typed + k.key; typedAt = t0;
          const hit = typeAhead(rows, typed, i);
          if (hit >= 0) go(hit);
        }
    }
  }
  /** Toggles one pick; the row becomes the start of the next Shift-click range. */
  function pick(id: string): void {
    app.togglePick(id);
    if (app.state().picks.includes(id)) anchor = id;
  }
  /** Shift-click: picks the fit rows from the last picked row to this one (both included); with no row to start from, this row alone. */
  function pickRange(r: VRow): void {
    const id = r.node!.row!.id;
    const from = anchor ?? app.state().picks.at(-1) ?? null;
    const a = from === null ? -1 : rows.findIndex((x) => x.node?.row?.id === from);
    const ids = a < 0 ? [id] : rows.slice(Math.min(a, r.index), Math.max(a, r.index) + 1).flatMap((x) => (x.node?.kind === 'fit' ? [x.node.row!.id] : []));
    if (app.pickMany) app.pickMany(ids); else for (const x of ids) if (!app.state().picks.includes(x)) app.togglePick(x);
    anchor = id;
  }
  /** A Shift-mousedown would start a text selection across the rows (the browser's own Shift-click range): it is a pick range here. */
  function onMouseDown(ev: Event): void {
    if ((ev as MouseEvent).shiftKey === true && rowOf(ev.target as HTMLElement)?.node?.kind === 'fit') ev.preventDefault();
  }
  function onClick(ev: Event): void {
    const target = ev.target as HTMLElement;
    const r = rowOf(target);
    if (!r || target.closest('button')) return;
    cur = r.key;
    const n = r.node;
    const m = ev as MouseEvent;
    if (n?.kind === 'fit' && m.shiftKey === true) { render(); pickRange(r); return; }
    if (n?.kind === 'fit' && (m.ctrlKey === true || m.metaKey === true)) { render(); pick(n.row!.id); return; }
    if (n?.kind === 'fit') { if (target.closest('.fm-cb')) pick(n.row!.id); else { render(); void app.openRow(n.row!); } return; }
    render();
    if (r.key === ACTION_KEY) activate(r); else toggle(r);
  }

  treeEl.addEventListener('keydown', onKey);
  treeEl.addEventListener('click', onClick);
  treeEl.addEventListener('mousedown', onMouseDown);
  treeEl.addEventListener('contextmenu', onContext);
  const onScroll = (): void => { render(); };
  scrollEl.addEventListener('scroll', onScroll);
  refreshBtn.addEventListener('click', () => { if (app.state().refreshing === true) return; void app.refreshAll(); });
  menuBtn.addEventListener('click', () => hooks.onLibraryMenu?.(menuBtn));
  deleteBtn.addEventListener('click', () => { confirmDelete(pickedRows()); });
  // ---- filter menus: a chip opens a menu of check items; Esc and a press outside close it -------------------------------------------------
  let fmenu: { chip: HTMLElement; menu: CheckMenu; off(): void } | null = null;
  function closeFilterMenu(restore: boolean): void {
    if (fmenu === null) return;
    const o = fmenu; fmenu = null;
    o.off(); o.menu.el.remove(); o.chip.setAttribute('aria-expanded', 'false');
    if (restore) o.chip.focus();
  }
  function openFilterMenu(i: number): void {
    const d = FILTERS[i]!; const model = app.tree();
    if (d.opts === null || !model) return;
    const chip = chips[i]!;
    closeFilterMenu(false);
    const key = d.key as 'hullClass' | 'tag' | 'source';
    const picked = (): readonly string[] => model.filter()[key] ?? [];
    const options = [...new Set([...model.filterOptions()[d.opts], ...picked()])];
    const menu = checkMenu(doc, {
      title: d.label, options, checked: picked, clearLabel: t('fm.lb.filter.clear'),
      toggle: (v) => {
        const now = picked(); const list = options.filter((o) => (o === v ? !now.includes(o) : now.includes(o)));
        const next: TreeFilter = { ...model.filter() };
        if (list.length === 0) delete next[key]; else next[key] = list;
        model.setFilter(next); render();
      },
      clear: () => { const next: TreeFilter = { ...model.filter() }; delete next[key]; model.setFilter(next); render(); },
    }, () => closeFilterMenu(true));
    const overlay = hooks.dialogHost ?? (host as HTMLElement);
    overlay.appendChild(menu.el);
    placeFloat(menu.el, overlay, chip);
    chip.setAttribute('aria-expanded', 'true');
    const away = (ev: Event): void => { const at = ev.target as Node | null; if (at !== null && !menu.el.contains(at) && !chip.contains(at)) closeFilterMenu(false); };
    doc.addEventListener('mousedown', away);
    fmenu = { chip, menu, off: () => doc.removeEventListener('mousedown', away) };
    menu.focusFirst();
  }
  FILTERS.forEach((d, i) => {
    chips[i]!.addEventListener('click', () => {
      const model = app.tree(); if (!model) return;
      if (d.opts !== null) { if (fmenu?.chip === chips[i]) closeFilterMenu(false); else openFilterMenu(i); return; }
      const next: TreeFilter = { ...model.filter() };
      if (next.doesNotFit) delete next.doesNotFit; else next.doesNotFit = true;
      model.setFilter(next); render();
    });
    chips[i]!.addEventListener('keydown', (ev) => { if ((ev as KeyboardEvent).key === 'Escape' && fmenu?.chip === chips[i]) { ev.preventDefault(); ev.stopPropagation(); closeFilterMenu(true); } });
  });
  const unsub = app.subscribe(render);
  render();
  syncFly();

  return {
    confirmDelete,
    reveal(key: string): void {
      const i = rows.findIndex((r) => r.key === key);
      if (i >= 0) focusRow(i);
    },
    destroy(): void {
      unsub(); offFly?.(); flyView?.destroy(); implantsCtl?.destroy(); dialog?.el.remove(); dialog = null; closeFilterMenu(false);
      treeEl.removeEventListener('keydown', onKey); treeEl.removeEventListener('click', onClick); treeEl.removeEventListener('mousedown', onMouseDown); treeEl.removeEventListener('contextmenu', onContext); scrollEl.removeEventListener('scroll', onScroll);
      pane.remove(); cache.clear(); vlists.clear();
    },
  };
}
