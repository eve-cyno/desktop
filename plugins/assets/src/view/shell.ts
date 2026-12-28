// The shell: toolbar, tab strip, main area, status-line host, banner slot, More menu and the live regions.
// Markup is ported from the layout frames of design/board-shell-2026-11-03.html (classes, ids, nesting, role and aria names); test/design-shell.test.ts compares them.
//
//   .as
//     .as-bar           title, scope button, search box, search-open button (narrow), tools (Sync now, Export, More)
//     .as-status        role=status; filled through setStatus(lines)
//     .as-banner        the banner slot, only while setBanner(node) holds one; the first-sync and needs-attention banners are drawn into it
//     .as-body          .as-tabs (vertical tablist) and .as-main (the tab panel: the views mount into `main`)
//     .as-menu          the More menu, only while open
//     .as-sr            polite live region (the assertive one is added on first use), see announce.ts
//
// Not here: the scope menu, the Export menu, the search box content (view/search.ts), the grid, the detail panel, dialogs. They get callbacks or mount in `main`.
// Compact (container narrower than 480 px, CSS container query): the tab labels are hidden by CSS, so the tabs then carry aria-label and title.
import { dismissOnLeave, el, icon, clear, type DocLike } from './dom.js';
import { createAnnouncer, type Announcer } from './announce.js';
import { resolveKey, rovingIndex, type EscTarget, type KeyEventLike } from './keys.js';
import { SHELL } from '../strings.js';

export const TAB_IDS = ['items', 'tree', 'worth', 'history', 'orders', 'jobs', 'blueprints', 'wallet', 'contracts', 'stockpiles'] as const;
export type TabId = (typeof TAB_IDS)[number];
export type MoreItem = 'columns' | 'data' | 'shortcuts';
const MORE_ITEMS: readonly MoreItem[] = ['columns', 'data', 'shortcuts'];
/** Tab icons are the sprite names `as-i-<name>`; they equal the tab ids. */

export interface ShellOpts {
  clock: { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
  onTab?(tab: TabId): void;
  onSync?(): void;
  onExport?(): void;
  onScope?(): void;
  onMore?(item: MoreItem): void;
  /** Search text changed (typing or Esc clear). */
  onSearchChange?(text: string): void;
  /** Esc reached a part the host owns: close the dialog, close the detail panel, or move focus to the grid. */
  onEscape?(target: Exclude<EscTarget, 'menu' | 'search'> ): void;
  /** What the host has open; the answer to Esc depends on it. */
  state?(): { dialogOpen: boolean; detailOpen: boolean; exportOpen?: boolean };
}

export interface Shell<N = any> {
  root: N; bar: N; scopeBtn: N; searchBox: N; searchInput: N; searchOpenBtn: N; syncBtn: N; exportBtn: N; moreBtn: N;
  status: N; tabs: N; main: N;
  /** The open More menu, or null. */
  menu: N | null;
  activeTab: TabId;
  announcer: Announcer;
  setActiveTab(tab: TabId): void;
  setCompact(on: boolean): void;
  setScopeLabel(text: string): void;
  /** Replaces the status lines: strings become `p.as-sline`; nodes are used as they are. */
  setStatus(lines: ReadonlyArray<string | N>): void;
  /** Puts `node` (a `.as-banner`) between the status line and the body, replacing the previous one; null removes it. */
  setBanner(node: N | null): void;
  setSearchOpen(open: boolean): void;
  openMore(): void;
  closeMore(): void;
  /** Runs the shell part of the key map for a keydown; true when the key was consumed (preventDefault was called). */
  handleKey(e: KeyEventLike & { preventDefault(): void }): boolean;
  /** Listens for keydown on `target` (the document) and runs handleKey. */
  bindKeys(target: { addEventListener(t: string, f: (e: any) => void): void }): void;
}

export function createShell<D extends DocLike>(doc: D, opts: ShellOpts): Shell<ReturnType<D['createElement']>> {
  const d = doc as any;
  const tabLabel = (t: TabId): string => SHELL.tabs[t];
  let compact = false, active: TabId = 'items', searchOpen = false, banner: any = null, menu: any = null;

  // ---- bar
  const scopeText = el(doc, 'span', {}, [SHELL.scopeAll]);
  const scopeBtn = el(doc, 'button', { type: 'button', class: 'as-btn as-scope', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => opts.onScope?.() }, [scopeText, icon(doc, 'down')]);
  const searchInput = el(doc, 'input', { type: 'search', placeholder: SHELL.searchPlaceholder, 'aria-label': SHELL.searchPlaceholder, oninput: () => opts.onSearchChange?.(searchInput.value) });
  const searchBox = el(doc, 'div', { class: 'as-search' }, [icon(doc, 'search'), searchInput]);
  const searchOpenBtn = el(doc, 'button', { type: 'button', class: 'as-ib as-search-open', 'aria-label': SHELL.searchOpen, title: SHELL.searchOpen, onclick: () => { setSearchOpen(!searchOpen); if (searchOpen) searchInput.focus(); } }, [icon(doc, 'search')]);
  const syncBtn = el(doc, 'button', { type: 'button', class: 'as-btn', onclick: () => opts.onSync?.() }, [icon(doc, 'sync'), SHELL.syncNow]);
  const exportBtn = el(doc, 'button', { type: 'button', class: 'as-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => opts.onExport?.() }, [icon(doc, 'export'), SHELL.exportLabel]);
  const moreBtn = el(doc, 'button', { type: 'button', class: 'as-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => (menu ? closeMore() : openMore()) }, [SHELL.more, icon(doc, 'down')]);
  const bar = el(doc, 'div', { class: 'as-bar' }, [
    el(doc, 'span', { class: 'as-title' }, [SHELL.title]), scopeBtn, searchBox, searchOpenBtn,
    el(doc, 'div', { class: 'as-tools' }, [syncBtn, exportBtn, moreBtn]),
  ]);

  // ---- status, tabs, main
  const status = el(doc, 'div', { class: 'as-status', role: 'status' });
  const tabBtns = TAB_IDS.map((t) => el(doc, 'button', { type: 'button', class: 'as-tab', role: 'tab', onclick: () => select(t) }, [icon(doc, t), el(doc, 'span', { class: 'as-tab-l' }, [tabLabel(t)])]));
  const tabs = el(doc, 'div', { class: 'as-tabs', role: 'tablist', 'aria-orientation': 'vertical' }, tabBtns);
  const main = el(doc, 'div', { class: 'as-main', role: 'tabpanel' });
  const body = el(doc, 'div', { class: 'as-body' }, [tabs, main]);
  const root = el(doc, 'div', { class: 'as' }, [bar, status, body]);
  const announcer = createAnnouncer(doc, root, opts.clock);

  function paintTabs(): void {
    TAB_IDS.forEach((t, i) => {
      const b = tabBtns[i], on = t === active;
      b.setAttribute('id', `as-tab-${t}`);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.setAttribute('tabindex', on ? '0' : '-1');
      if (on) b.setAttribute('aria-controls', `as-panel-${t}`); else b.removeAttribute('aria-controls');
      if (compact) { b.setAttribute('aria-label', tabLabel(t)); b.setAttribute('title', tabLabel(t)); } else { b.removeAttribute('aria-label'); b.removeAttribute('title'); }
    });
    main.setAttribute('id', `as-panel-${active}`);
    main.setAttribute('aria-labelledby', `as-tab-${active}`);
  }
  paintTabs();

  function setActiveTab(t: TabId): void { active = t; shell.activeTab = t; paintTabs(); }
  function select(t: TabId): void { setActiveTab(t); opts.onTab?.(t); }

  function setSearchOpen(open: boolean): void {
    searchOpen = open;
    if (open) { bar.setAttribute('data-search', 'open'); searchOpenBtn.setAttribute('aria-expanded', 'true'); }
    else { bar.removeAttribute('data-search'); searchOpenBtn.removeAttribute('aria-expanded'); }
  }

  function openMore(): void {
    if (menu) return;
    const items = MORE_ITEMS.map((id, i) => el(doc, 'button', { type: 'button', class: 'as-mi', role: 'menuitem', tabindex: i === 0 ? '0' : '-1', onclick: () => { closeMore(); opts.onMore?.(id); } },
      id === 'shortcuts' ? [SHELL.menu.shortcuts, el(doc, 'kbd', { class: 'as-kbd', 'aria-hidden': 'true' }, [SHELL.menu.shortcutsKey])] : [SHELL.menu[id]]));
    menu = el(doc, 'div', { class: 'as-menu', role: 'menu', 'aria-label': SHELL.more, style: 'top:42px;right:12px' }, items);
    root.insertBefore(menu, announcer.region);
    moreBtn.setAttribute('aria-expanded', 'true');
    shell.menu = menu;
    stopMenuDismiss = dismissOnLeave(doc, menu, [moreBtn], () => menu !== null, (focusOpener) => closeMore(focusOpener));
    items[0].focus();
  }
  let stopMenuDismiss: () => void = () => undefined;
  function closeMore(focusButton = true): void {
    if (!menu) return;
    stopMenuDismiss();
    menu.remove();
    menu = null; shell.menu = null;
    moreBtn.setAttribute('aria-expanded', 'false');
    if (focusButton) moreBtn.focus();
  }

  const within = (box: any, n: any): boolean => !!n && !!box.contains?.(n);
  const rove = (list: any[], from: number, key: string, activate: (i: number) => void): boolean => {
    const next = rovingIndex(key, from, list.length);
    if (next === null) return false;
    activate(next);
    return true;
  };

  function handleKey(e: KeyEventLike & { preventDefault(): void }): boolean {
    const t = e.target as any;
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      if (menu && within(menu, t)) {
        const items = [...menu.childNodes] as any[];
        const from = Math.max(0, items.indexOf(t));
        if (rove(items, from, e.key, (i) => { items.forEach((b, j) => b.setAttribute('tabindex', j === i ? '0' : '-1')); items[i].focus(); })) { e.preventDefault(); return true; }
      } else if (within(tabs, t)) {
        const from = Math.max(0, tabBtns.indexOf(t));
        if (rove(tabBtns, from, e.key, (i) => { select(TAB_IDS[i]); tabBtns[i].focus(); })) { e.preventDefault(); return true; }
      }
    }
    const host = opts.state?.() ?? { dialogOpen: false, detailOpen: false };
    const searchActive = searchOpen || searchInput.value !== '' || d.activeElement === searchInput;
    const a = resolveKey(e, { dialogOpen: host.dialogOpen, menuOpen: !!menu, detailOpen: host.detailOpen, searchActive, exportOpen: host.exportOpen === true });
    if (!a) return false;
    if (a.type === 'tab' && a.index >= TAB_IDS.length) return false; // Ctrl+<digit> past the last tab is nobody's
    e.preventDefault();
    if (a.type === 'focus-search') { if (compact) setSearchOpen(true); searchInput.focus(); return true; }
    if (a.type === 'tab') { select(TAB_IDS[a.index]); return true; }
    if (a.type === 'shortcuts') { opts.onMore?.('shortcuts'); return true; }
    if (a.type === 'export') { opts.onExport?.(); return true; }
    if (a.target === 'menu') closeMore();
    else if (a.target === 'search') {
      if (searchInput.value !== '') { searchInput.value = ''; opts.onSearchChange?.(''); }
      setSearchOpen(false);
      opts.onEscape?.('grid');
    } else opts.onEscape?.(a.target);
    return true;
  }

  const shell: Shell = {
    root, bar, scopeBtn, searchBox, searchInput, searchOpenBtn, syncBtn, exportBtn, moreBtn, status, tabs, main, menu: null, activeTab: active, announcer,
    setActiveTab, setCompact(on) { compact = on; paintTabs(); }, setScopeLabel(text) { clear(scopeText); scopeText.appendChild(doc.createTextNode(text)); },
    // A node that is already in place stays where it is (taking a node out and putting it back replays its CSS animation, so the fade of
    // `.as-sline[data-rev]` would run on every redraw); only the nodes that moved, are new or are gone are touched.
    setStatus(lines) {
      const want = lines.map((l) => (typeof l === 'string' ? el(doc, 'p', { class: 'as-sline' }, [l]) : l));
      want.forEach((n, i) => { if (status.childNodes[i] !== n) status.insertBefore(n, status.childNodes[i] ?? null); });
      while (status.childNodes.length > want.length) status.removeChild(status.childNodes[status.childNodes.length - 1]);
    },
    setBanner(node) {
      if (banner) banner.remove();
      banner = node;
      if (node) root.insertBefore(node, body);
    },
    setSearchOpen, openMore, closeMore, handleKey,
    bindKeys(target) { target.addEventListener('keydown', (e) => handleKey(e)); },
  };
  return shell;
}
