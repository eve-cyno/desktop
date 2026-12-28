// The window shell (board library whole window, board states): the top bar (title, drawer button, search, Import, Compare), the panel tabs of the very narrow
// layout, the three panes of main (library, editor, stats), the status lines and banners, and the wiring of every view hook. It mounts the views, places their
// panes, and owns the keyboard of the window: F6 cycles the panes, `/` focuses the search box (search-view listens), Ctrl+V outside a text field opens Import with
// the text, Escape closes the narrow drawer. The layouts (wide, narrow, very narrow, compact) are the board's CSS: the shell only sets the board's attributes.
// The addendum board's menus are drawn by libmenus.ts; the solver and batch dialogs open from them and from the editor toolbar.
import type { ThemeNamespace } from '@eve-cyno/plugin-api';
import type { App } from '../app/app.js';
import type { Assist } from '../app/assist.js';
import type { ExportItem } from '../logic/export.js';
import type { LibraryRow } from '../logic/model.js';
import { t } from '../logic/strings.js';
import { MAX_COMPARE } from '../logic/tree.js';
import { cleanLine } from './sanitize.js';
import * as batch from './batch-view.js';
import { pickableHulls } from '../logic/batch.js';
import * as compare from './compare-view.js';
import * as askView from './ask-view.js';
import * as dockView from './dock-view.js';
import * as editor from './editor-view.js';
import * as exporter from './export-view.js';
import * as hullpicker from './hullpicker-view.js';
import * as importer from './import-view.js';
import * as libmenus from './libmenus.js';
import * as rail from './rail-view.js';
import * as saveGame from './save-view.js';
import { createSaveGame, type SaveGameDeps } from '../app/save.js';
import { effectivePilot, implantLabelText } from './implants-view.js';
import * as skills from './skills-view.js';
import { createLibraryFly } from '../logic/flyas.js';
import * as search from './search-view.js';
import * as solver from './solver-view.js';
import * as tree from './tree-view.js';
import * as why from './why-view.js';
import { addClasses, el, replace, setAttrs } from './dom.js';
import { emptyPane, failedPane, fullBanner, statusLines } from './status-view.js';
import { applyTheme, motionLevelOf } from './theme.js';

export const CLASSES: readonly string[] = [
  'fm-bar', 'fm-title', 'fm-btn', 'fm-drawer-btn', 'fm-search', 'fm-sr-only', 'fm-kbd', 'fm-n', 'is-pri', 'fm-vtabs', 'fm-tab', 'fm-main',
  'fm-pane', 'fm-tree-pane', 'fm-ed-pane', 'fm-rail-pane', 'fm-ed', 'fm-status', 'fm-dot', 'fm-legal', 'has-dock', 'fm-dock', 'fm-card',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['tablist', 'tab', 'contentinfo'], 'type': ['search'], 'placeholder': [], 'disabled': [], 'tabindex': [], 'aria-label': [], 'aria-hidden': [], 'aria-expanded': [], 'aria-haspopup': [],
  'aria-selected': [],
  'data-panel': ['editor', 'library', 'stats'], 'data-open': ['true', 'false'], 'data-tone': ['ok', 'warn', 'bad'],
};

export interface ShellEnv {
  /** The app's clock (the rate-limit countdown of the search view). */
  clock: NonNullable<search.SearchHooks['clock']>;
  /** Copy to the clipboard through the page, inside a click (Copy link). */
  copyText(text: string): boolean;
  /** The host theme: scheme and density go on the root, the colours on the document. */
  theme?: Pick<ThemeNamespace, 'get' | 'onChanged'>;
  /** The optional image server permission (absent: granted). */
  images?: editor.ImageGate;
  /** Save to game and Delete from game: the host's esi namespace and permissions (main.ts). Absent: neither is drawn (no toolbar button, no row menu entry). */
  saveGame?: Pick<SaveGameDeps, 'esi' | 'permissions'>;
}
/** Every hook object the shell hands to a view. Absent members wait for the addendum board or for later work. */
export interface ShellHooks {
  tree: tree.TreeHooks; search: search.SearchHooks; compare: compare.CompareHooks; rail: rail.RailHooks; import: importer.ImportHooks;
}
export interface ShellView { destroy(): void; hooks: ShellHooks }

type Panel = 'library' | 'editor' | 'stats';
const PANELS: ReadonlyArray<[Panel, () => string]> = [['library', () => t('fm.lb.pane')], ['editor', () => t('fm.ed.lbl.paneEditor')], ['stats', () => t('fm.ed.lbl.paneStats')]];
const TEXT_FIELDS: ReadonlySet<string> = new Set(['input', 'textarea', 'select']);
const isField = (target: EventTarget | null): boolean => {
  const e = target as HTMLElement | null;
  return e !== null && (TEXT_FIELDS.has(e.tagName?.toLowerCase() ?? '') || e.isContentEditable === true);
};

/** The picker's view of the share gate. */
function pickerShare(assist: Assist): skills.PickerShare {
  return { needed: () => assist.share.needed, isShared: (id) => assist.share.isShared(id), set: (id, on, trusted) => { assist.setShared(id, on, trusted); }, onChange: (fn) => assist.share.onChange(fn) };
}

export function mount(doc: Document, root: HTMLElement, app: App, env: ShellEnv): ShellView {
  addClasses(root, 'fm');
  setAttrs(root, { 'data-panel': 'library' });
  if (env.theme) {
    void env.theme.get().then((th) => applyTheme(doc, root, th), () => undefined);
    env.theme.onChanged((th) => applyTheme(doc, root, th));
  }

  const assist: Assist | null = typeof app.assist === 'function' ? app.assist() : null;
  const picker = skills.mountPicker(doc, app.skills(), app.implants === undefined ? undefined : { line: () => t('fm.imp.btn', { label: implantLabelText(app.implants(), effectivePilot(app.skills())) }), change: () => { app.implantsMenu?.().open(); }, canChange: () => app.implantsMenu?.().canOpen() ?? false }, assist === null ? undefined : pickerShare(assist));
  // ---- frame: bar, banners, panel tabs, main, status ----------------------------------------------------------------------------------------------------
  const box = el(doc, 'input', { attrs: { type: 'search', placeholder: t('fm.sr.field') } });
  const drawerBtn = el(doc, 'button', { cls: ['fm-btn', 'fm-drawer-btn'], attrs: { 'aria-expanded': false }, text: `☰ ${t('fm.lb.pane')}` });
  const importBtn = el(doc, 'button', { cls: 'fm-btn', attrs: { 'aria-haspopup': 'dialog' }, text: t('fm.shell.import') });
  const countEl = el(doc, 'span', { cls: 'fm-n', text: '0' });
  const compareBtn = el(doc, 'button', { cls: 'fm-btn', attrs: { disabled: true } }, t('fm.cp.title'), countEl);
  const bar = el(doc, 'header', { cls: 'fm-bar' }, el(doc, 'h1', { cls: 'fm-title', text: t('fm.shell.title') }), drawerBtn,
    el(doc, 'label', { cls: 'fm-search' }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '⌕' }), el(doc, 'span', { cls: 'fm-sr-only', text: t('fm.sr.field') }), box,
      el(doc, 'span', { cls: 'fm-kbd', attrs: { 'aria-hidden': true }, text: '/' })), importBtn, compareBtn, picker.button);
  const exportHost = el(doc, 'div');
  const fullHost = el(doc, 'div');
  const tabs = PANELS.map(([, name]) => el(doc, 'button', { cls: 'fm-tab', attrs: { role: 'tab', 'aria-selected': false }, text: name() }));
  const vtabs = el(doc, 'div', { cls: 'fm-vtabs', attrs: { role: 'tablist', 'aria-label': t('fm.shell.panels') } }, ...tabs);
  const main = el(doc, 'div', { cls: 'fm-main' });
  // The Fenris Creations disclaimer: always the last in-flow child of the root, under the status lines, in every layout (board legal); an open dialog scrim or menu float is absolute and may be appended after it.
  const legal = el(doc, 'footer', { cls: 'fm-legal', attrs: { role: 'contentinfo' }, text: t('fm.legal.fc') });
  root.append(bar, picker.host, exportHost, fullHost, vtabs, main, legal);
  const park = el(doc, 'div');                                    // panes the layout does not show, kept out of the document

  // ---- the views ----------------------------------------------------------------------------------------------------------------------------------------
  let cp1Open = false;
  let layoutReady = false;                                         // compare.mount renders once before the layout exists
  const hooks: ShellHooks = {
    tree: {}, search: {}, rail: {}, import: {},
    compare: { loadFit: (id) => app.loadFit(id), onClose: () => { cp1Open = false; }, onPane: () => { if (layoutReady) layout(); }, ...(app.prices ? { prices: app.prices() } : {}) },
  };
  const added = (mountIt: () => void): HTMLElement[] => {
    const before = new Set(Array.from(main.children));
    mountIt();
    return Array.from(main.children).filter((c) => !before.has(c)) as HTMLElement[];
  };
  let exp!: exporter.ExportView;
  let imp!: importer.ImportView;
  let pendingReimport: string | null = null;
  /** What Export fits (the library menu) saves: the picked fits, else the fit open in the editor. */
  const exportItems = async (): Promise<ExportItem[]> => {
    const ids = app.state().picks.length > 0 ? app.state().picks : app.editorRow() ? [app.editorRow()!.id] : [];
    const got = await Promise.all(ids.map((id) => app.loadFit(id)));
    return got.flatMap((g) => (g ? [{ name: g.row.name, fit: g.body.fit, description: g.body.description, provenance: g.row.provenance }] : []));
  };

  const libraryFly = createLibraryFly({
    flyas: app.flyas(), clock: env.clock,
    load: async (id) => { const g = await app.loadFit(id); return g === null ? null : { name: g.row.name, fit: g.body.fit }; },
    open: (row) => app.openRow(row),
  });
  hooks.tree = {
    fly: libraryFly,
    dialogHost: root,
    onReimport(collectionId) { pendingReimport = collectionId; void app.importOpen(); },
    onCopyLink(url) { env.copyText(url); },
    onDelete: (rows) => app.deleteRows(rows.map((r) => r.id)),
    onNotice: (text) => exp.notify(text, 'warn'),
    onLibraryMenu: () => exp.openLibraryMenu(exportItems),
    onBackup: () => { void exp.openBackup(); },
  };
  hooks.search = {
    input: box, previewHost: main, clock: env.clock,
    onDelete: (rows, back) => treeView.confirmDelete(rows, back),
    pickedRow: (id) => app.tree()?.node(`fit:${id}`)?.row,
    onClose: () => { app.runCommand('fm.open'); firstFocusable(treePane)?.focus(); },
    loadCopy: (fitId) => app.fetchCopy(fitId),
    onOpenDraft: async (fitId) => { const r = await app.openCommunityCopy(fitId); if (r.kind !== 'saved') { exp.notify(t('fm.sr.11.saveFailed'), 'warn'); return false; } return true; },
  };
  hooks.import = {
    onOpen(collectionId) {
      void (async () => {
        const info = collectionId === null ? undefined : app.tree()?.collectionInfo(collectionId);
        await app.expand(info === undefined ? 'root:local' : `root:${info.root}`);
        if (collectionId !== null) await app.expand(`coll:${collectionId}`);
        app.runCommand('fm.open');
      })();
    },
  };

  // Fix and Downgrade act for the character shown through Fly as, else the Skills choice (Convert comes with the row menus). The skills are read when a dialog opens and go to the engine only.
  const solverPilot = (): solver.SolverPilot | null => {
    const sk = app.skills(); const pick = sk.shown() ?? sk.choice();
    if (pick.kind !== 'character') return null;
    const who = app.state().characters.list.find((c) => c.id === pick.characterId);
    const input = sk.inputFor(pick);
    return who === undefined || input === null ? null : { id: who.id, name: who.name, label: sk.label().text, input };
  };
  const solverView = solver.mount(doc, root, {
    engine: app.engine(),
    fit: () => { const e = app.editor(); const d = e?.state() === 'open' ? e.doc() : null; return d === null || d === undefined ? null : { fit: d.fit, name: d.name, hullName: app.editorRow()?.hullName ?? '' }; },
    pilot: solverPilot,
    openDraft: async (fit) => (await app.editor()?.adoptFit(fit))?.ok === true,
    compare: (fit) => app.compareFound(fit),
    ...(app.prices ? { prices: app.prices() } : {}),
  });
  const hullPicker = hullpicker.mount(doc, root, { hulls: () => app.hulls().then(pickableHulls), start: (h) => { app.startFit(h); } });
  hooks.tree.onNewFit = () => { hullPicker.open(); };
  // Convert from the editor toolbar: the same picker dialog, its action is the Convert dialog for the chosen hull.
  const convertPicker = hullpicker.mount(doc, root, {
    hulls: () => app.hulls().then(pickableHulls), start: (h) => { solverView.open('convert', { hull: { typeId: h.typeId, name: h.name } }); },
    startLabel: () => t('fm.mn.convert', { name: cleanLine(solverPilot()?.name ?? '') }),
  });
  // Save to game and Delete from game. Opened only from the editor toolbar's Save to game and the in-game row menu, each on the user's own act.
  const game = env.saveGame === undefined ? null : createSaveGame({ ...env.saveGame, now: () => performance.now(), engine: app.engine(), reread: (id) => app.refreshCharacter(id) });
  if (game !== null) app.setEsiOverlay((id, body) => game.overlay(id, body));      // every fittings read of the library goes through the save memory
  const saveView = game === null ? null : saveGame.mount(doc, root, {
    game,
    characters: () => app.state().characters.list,
    count: (id) => app.tree()?.node(`owner:char:${id}`)?.count ?? null,
    canFly: (fit, id) => app.flyas().canFly(fit, id),
    preferred: () => solverPilot()?.id ?? app.state().lastCharacter,
    openCharacters: (id) => { app.openCharacters(id); },
  });
  const saveSource = async (): Promise<saveGame.SaveSource | null> => {
    const e = app.editor(); const d = e?.state() === 'open' ? e.doc() : null;
    if (d === null || d === undefined) return null;
    const stored = d.rowId === '' ? null : await app.loadFit(d.rowId).catch(() => null);
    return { fit: d.fit, name: d.name, description: stored?.body.description ?? '', replace: await app.gameSource(d.rowId) };
  };
  let treeView!: tree.TreeView; let searchView!: { destroy(): void }; let compareView!: { destroy(): void }; let editorView!: editor.EditorView;
  const [treePane] = added(() => { treeView = tree.mount(doc, main, app, hooks.tree); });
  const editorKids = added(() => { editorView = editor.mount(doc, main, app, { clock: env.clock, onBackup: () => { void exp.openBackup(); }, ...(env.images === undefined ? {} : { images: env.images }), pick: { open: () => hullPicker.open() }, ...(saveView === null ? {} : { saveGame: { open: (ev: { readonly isTrusted: boolean }) => { saveView.openSave(ev, saveSource); } } }), reveal: (row) => { void app.revealRow(row).then((key) => { if (key !== null) showLibrary(treeView, key); }); }, solver: { target: () => { const p = solverPilot(); return p === null ? null : { name: p.name }; }, open: (k) => solverView.open(k), convert: () => convertPicker.open() } }); });
  const railPane = editorView.railHost;
  const editorPane = editorKids.find((k) => k !== railPane)!;
  const [searchPane] = added(() => { searchView = search.mount(doc, main, app, hooks.search); });
  compareView = compare.mount(doc, main, app, hooks.compare);
  const whyView: why.WhyView = why.mount(doc, (editorPane.querySelector('.fm-ed') ?? editorPane) as HTMLElement, app, { openBrowser: () => { whyView.close(); editorView.openBrowser(); } });
  hooks.rail = { why: whyView, source: app.skills(), ...(app.implants === undefined ? {} : { implants: app.implants() }), ...(app.implantDetails === undefined ? {} : { implantDetails: app.implantDetails() }), flyas: app.flyas(), openSkills: () => picker.open(), damagePattern: { value: () => app.damagePattern(), set: (id) => app.setDamagePattern(id), custom: () => app.damageCustom(), setCustom: (s) => app.setDamageCustom(s) }, ...(app.prices ? { prices: app.prices() } : {}) };
  const railView = rail.mount(doc, railPane, app, hooks.rail);
  imp = importer.mount(doc, root, app, { ...hooks.import, clock: env.clock });
  exp = exporter.mount(doc, exportHost, app, { clock: env.clock });
  const openResults = (folderId: string): void => {
    void (async () => { await app.expand('root:local'); await app.expand(`folder:${folderId}`); app.runCommand('fm.open'); })();
  };
  const batchView = batch.mount(doc, root, { engine: app.engine(), runner: app.batchRunner(), pilot: solverPilot, openFolder: openResults, recoverable: app.batchRecoverable() });
  const lib = libmenus.mount(doc, root, {
    app, pilot: solverPilot, solver: solverView, batch: batchView, exp, confirmDelete: (rows) => treeView.confirmDelete(rows),
    onReimport: (id) => hooks.tree.onReimport?.(id),
    select: (row) => { void app.revealRow(row).then((key) => { if (key !== null) treeView.reveal(key); }); },
    ...(saveView === null ? {} : {
      deleteFromGame: (row: LibraryRow, ev: { readonly isTrusted: boolean }) => {
        const ref = row.provenance.ref;
        if (ref.kind === 'esi') saveView.openDelete(ev, { characterId: ref.characterId, fittingId: ref.fittingId, name: row.name });
      },
    }),
  });
  hooks.tree.onAlsoIn = (row, badge) => lib.alsoIn(row, badge);
  hooks.tree.onRowMenu = (row, rowEl, at) => lib.rowMenu(row, rowEl, at);
  hooks.search.onRowMenu = (row, rowEl, at) => lib.rowMenu(row, rowEl, at);
  hooks.search.collectionLabel = (id) => app.tree()?.collectionInfo(id)?.label;
  hooks.search.folderPath = (row) => (row.folderId === null ? [] : app.tree()?.folderPath(row.folderId) ?? []);
  hooks.tree.onNodeMenu = (n, rowEl, at) => lib.nodeMenu(n, rowEl, at);
  hooks.tree.onRename = (n, _e) => { if (n.row) lib.renameRow(n.row); else if (n.kind === 'folder' && n.key.startsWith('folder:@') === false) lib.renameFolder(n.key.slice(7)); };

  root.appendChild(legal);                                          // the views above append their hosts to the root; the disclaimer moves back to the end of the in-flow children

  // ---- layout: which pane stands where ----------------------------------------------------------------------------------------------------------------------
  const lb1 = emptyPane(doc, {
    paste: () => app.runCommand('fm.import'), open: () => { void app.importFile(); },
    search: () => { app.runCommand('fm.search'); box.focus(); }, restore: () => exp.openRestore(),
    newFit: () => { hullPicker.open(); }, pick: () => { hullPicker.open(); },
  });
  const known = new Set<Element>([treePane!, searchPane!, editorPane, railPane, lb1]);
  // The proposals dock, the fourth pane of main while its model is visible (hidden draws nothing: no element, no class). Only here is it placed, so `want` below must name it.
  /** Close takes the pane the focus was in. The tree pane takes it only while it is shown: below 900 px it is in the drawer, below 560 px it is the Library tab; else the bar's button does. */
  function closedFocus(): void {
    const w = root.clientWidth;                                    // 0 when unknown: the wide layout
    const hidden = w > 0 && ((w < 900 && !drawerOpen) || (w < 560 && panel !== 'library'));
    if (hidden) drawerBtn.focus(); else firstFocusable(treePane)?.focus();
  }
  const dockCtl = typeof app.dock === 'function' ? app.dock() : null;
  const dockV = dockCtl === null ? null : dockView.mount(doc, dockCtl, { onClosed: () => { closedFocus(); }, level: () => motionLevelOf(root), clock: env.clock });
  // The Ask field, between main and the status lines (the board's order; the disclaimer stays last). Nothing is read or drawn before the first gesture and AI Chat being listed.
  const askV = typeof app.ask === 'function' && assist !== null && typeof app.skills === 'function'
    ? askView.mount(doc, app, {
      place: (sec) => { if (sec !== null) root.insertBefore(sec, main.nextSibling); },
      showDock: () => {
        dockCtl?.open();
        const pane = main.querySelector('.fm-dock');
        const card = pane?.querySelector('.fm-card') as HTMLElement | null | undefined;
        (card ?? firstFocusable(pane))?.focus();                          // a card or the pane's first button: never a button that commits
      },
    })
    : null;
  let failed: { text: string; el: HTMLElement } | null = null;
  let previewEl: HTMLElement | null = null;
  let compareEl: HTMLElement | null = null;
  const previewLabel = t('fm.sr.11.pane');

  function adopt(): void {
    if (previewEl?.parentNode === null) previewEl = null;
    if (compareEl?.parentNode === null) compareEl = null;
    for (const c of [...Array.from(main.children), ...Array.from(park.children)]) {
      if (known.has(c) || c === previewEl || c === compareEl || !c.classList.contains('fm-ed-pane')) continue;
      if (c.getAttribute('aria-label') === previewLabel) previewEl = c as HTMLElement; else compareEl = c as HTMLElement;
    }
  }
  let lastProposalPreview: HTMLElement | null = null;
  let recoverAsked = false; let recoverFor: number | null = null;
  let lastPicks = ''; let lastFocus = app.state().focus; let wasSearching = false; let importWasDone = app.state().importDialog.kind === 'done';
  function layout(): void {
    adopt();
    const s = app.state();
    let left: HTMLElement;
    if (s.library.kind === 'failed') {
      if (failed === null || failed.text !== s.library.text) { failed = { text: s.library.text, el: failedPane(doc, s) }; known.add(failed.el); }
      left = failed.el;
    } else left = s.search.view.state !== 'idle' ? searchPane! : treePane!;
    const wantCompare = compareEl !== null && (s.focus === 'compare' || cp1Open);
    const proposalPreview = dockV?.preview() ?? null;                                  // the proposal beside its base, where the editor stands
    if (lastProposalPreview !== null && lastProposalPreview !== proposalPreview) { lastProposalPreview.remove(); known.delete(lastProposalPreview); }   // a closed preview is not kept
    if (proposalPreview !== null) known.add(proposalPreview);                          // adopt() must not take it for a community preview
    lastProposalPreview = proposalPreview;
    const centre = proposalPreview ?? previewEl ?? (wantCompare ? compareEl! : s.library.kind === 'empty' ? lb1 : editorPane);
    const dockPane = dockV?.pane() ?? null;
    const want = dockPane === null ? [left, centre, railPane] : [left, centre, railPane, dockPane];
    main.classList.toggle('has-dock', dockPane !== null);
    for (const c of Array.from(main.children)) if (!want.includes(c as HTMLElement)) park.appendChild(c);
    want.forEach((n, i) => { if (main.children[i] !== n) main.insertBefore(n, main.children[i] ?? null); });
    setAttrs(left, { 'data-open': drawerOpen });
  }

  // ---- state: bar, banners, status, tabs, drawer ---------------------------------------------------------------------------------------------------------------
  let drawerOpen = false;
  let panel: Panel = 'library';
  let fullSig: string | null = null;
  let statusSig = '';
  let footers: HTMLElement[] = [];
  function setDrawer(open: boolean): void { drawerOpen = open; setAttrs(drawerBtn, { 'aria-expanded': open }); layout(); }
  function setPanel(p: Panel): void {
    panel = p;
    setAttrs(root, { 'data-panel': p });
    PANELS.forEach(([name], i) => setAttrs(tabs[i]!, { 'aria-selected': name === p }));
  }
  /** Reveals a row in the tree: opening a fit closed the drawer and picked the editor panel, and a row of a hidden pane cannot take focus. */
  function showLibrary(view: tree.TreeView, key: string): void {
    const w = root.clientWidth;                                    // 0 when unknown; the layouts are the board's container queries: tabs below 560, drawer below 900
    if (w > 0 && w < 560 && panel !== 'library') setPanel('library');
    if (w > 0 && w < 900 && !drawerOpen) setDrawer(true);
    view.reveal(key);
  }

  const firstFocusable = (pane: Element | null | undefined): HTMLElement | null => {
    if (!pane) return null;
    const ok = (n: Element): boolean => !n.hasAttribute('disabled') && n.getAttribute('tabindex') !== '-1';
    const roving = Array.from(pane.querySelectorAll('[tabindex="0"]')).find(ok);
    return (roving ?? Array.from(pane.querySelectorAll('button, input, textarea, select')).find(ok) ?? null) as HTMLElement | null;
  };

  function onState(): void {
    const s = app.state();
    const picks = s.picks.join('|');
    if (picks !== lastPicks) cp1Open = false;
    lastPicks = picks;
    // top bar
    setAttrs(compareBtn, { disabled: s.picks.length === 0 || s.picks.length > MAX_COMPARE });
    compareBtn.classList.toggle('is-pri', s.picks.length >= 2 && s.picks.length <= MAX_COMPARE);
    countEl.textContent = String(s.picks.length);
    // library full
    const fs = s.full === null ? '' : `${s.full.text}|${s.full.action}`;
    if (fs !== fullSig) { fullSig = fs; replace(fullHost, [fullBanner(doc, s, () => { void exp.openBackup(); })]); }
    // status lines
    const lines = statusLines(doc, s, assist === null ? undefined : { names: assist.state().shared.map((c) => c.label), stop: (trusted) => { if (assist.stopSharing(trusted)) picker.button.focus(); } });   // the line (and its button) goes away: the focus goes to the Skills button

    const sig = lines.map((l) => l.textContent + (l.querySelector('.fm-dot')?.getAttribute('data-tone') ?? '')).join('\n');
    if (sig !== statusSig) {
      statusSig = sig;
      for (const f of footers) f.remove();
      footers = lines;
      for (const f of footers) root.insertBefore(f, legal);
    }
    // focus moves of the commands
    if (s.focus !== lastFocus) {
      cp1Open = false;
      if (s.focus === 'editor' || s.focus === 'compare') { setPanel('editor'); setDrawer(false); } else setPanel('library');
      lastFocus = s.focus;
      layout();
      if (s.focus === 'tree') firstFocusable(Array.from(main.children)[0])?.focus();
      if (s.focus === 'compare') firstFocusable(Array.from(main.children)[1])?.focus();
    } else layout();
    const searching = s.search.view.state !== 'idle';
    if (searching && !wasSearching && !drawerOpen) setDrawer(true);
    wasSearching = searching;
    // A batch of an earlier page is looked for once the library has opened, and again when another character is shown
    if (s.library.kind === 'ready' || s.library.kind === 'empty') {
      const sk = app.skills(); const pick = sk.shown() ?? sk.choice();
      const who = pick.kind === 'character' ? pick.characterId : null;
      if (!recoverAsked || (who !== null && who !== recoverFor)) { recoverAsked = true; recoverFor = who; void batchView.recover(); }
    }
    // an import that has just finished selects the imported fit and reveals it in the tree; with search open the tree is hidden, so the focus is not moved
    const importDone = s.importDialog.kind === 'done';
    if (importDone && !importWasDone) {
      const res = s.importDialog.result;
      const ids = res?.status === 'done' ? res.ids : [];
      if (ids.length > 0) {
        const keepFocus = searching;
        void (async () => {
          await app.settled();                              // the library reload that follows the import first, so the reveal does not load a page twice
          let got = null;
          for (const id of ids) { got = await app.loadFit(id); if (got !== null) break; }      // the first row that is still there
          if (got === null) return;
          await app.openRow(got.row);
          const key = await app.revealRow(got.row);
          if (key !== null && !keepFocus) showLibrary(treeView, key);
        })();
      }
    }
    importWasDone = importDone;
    // a re-import waits for the file to be read
    if (pendingReimport !== null) {
      if (s.importDialog.kind === 'preview') { const c = pendingReimport; pendingReimport = null; void app.importDiff(c); }
      else if (s.importDialog.kind === 'closed') pendingReimport = null;
    }
  }

  // ---- events ---------------------------------------------------------------------------------------------------------------------------------------------
  importBtn.addEventListener('click', () => { app.runCommand('fm.import'); });
  compareBtn.addEventListener('click', () => {
    app.runCommand('fm.compare');
    cp1Open = app.state().notice === t('fm.cp.1');
    layout();
  });
  drawerBtn.addEventListener('click', () => { setDrawer(!drawerOpen); layout(); });
  tabs.forEach((b, i) => b.addEventListener('click', () => setPanel(PANELS[i]![0])));

  const paneOrder = (): HTMLElement[] => [...(Array.from(main.children) as HTMLElement[]), ...(askV?.section() ? [askV.section()!] : [])];    // F6: Library, editor, rail, dock, then the ask bar
  function onKey(ev: KeyboardEvent): void {
    if (ev.key === 'F6') {
      ev.preventDefault();
      const panes = paneOrder();
      const n = panes.length;
      const dir = ev.shiftKey ? -1 : 1;
      let i = panes.findIndex((p) => p.contains(doc.activeElement));
      if (i < 0) i = ev.shiftKey ? n : -1;                       // from the top bar: forward enters the first pane, backward the last
      for (let k = 0; k < n; k++) {
        i = (i + dir + n) % n;
        const to = firstFocusable(panes[i]);
        if (to) { to.focus(); return; }
      }
    } else if (ev.key === 'Escape' && drawerOpen) {
      const active = doc.activeElement;
      if (active === drawerBtn || paneOrder()[0]?.contains(active)) { setDrawer(false); drawerBtn.focus(); }
    }
  }
  function onPaste(ev: ClipboardEvent): void {
    if (isField(ev.target)) return;
    const text = ev.clipboardData?.getData('text/plain') ?? '';
    if (text === '') return;
    ev.preventDefault();
    void imp.pasteText(text);
  }
  const relayout = (): void => { layout(); };
  // an edit in the editor changes the numbers: the rail asks for them again when the editor has settled
  const onEdit = (ev: Event): void => {
    if (!editorPane.contains(ev.target as Node)) return;
    const ed = app.editor();
    if (ed) void ed.settled().then(() => railView.refresh());
  };
  doc.addEventListener('keydown', onKey);
  doc.addEventListener('paste', onPaste);
  for (const type of ['click', 'keydown'] as const) doc.addEventListener(type, relayout);
  for (const type of ['click', 'keydown', 'input', 'change'] as const) doc.addEventListener(type, onEdit);
  const offApp = app.subscribe(onState);
  const offDock = dockCtl?.subscribe(() => { if (layoutReady) layout(); });
  const offAssist = assist?.subscribe(onState);                 // the shares and the share gate change the status lines; the picker listens to the gate itself
  const off = (): void => { offApp(); offAssist?.(); offDock?.(); };
  setPanel('library');
  setDrawer(false);
  onState();
  layoutReady = true;

  return {
    hooks,
    destroy(): void {
      off(); dockV?.destroy(); askV?.destroy();
      doc.removeEventListener('keydown', onKey); doc.removeEventListener('paste', onPaste);
      for (const type of ['click', 'keydown'] as const) doc.removeEventListener(type, relayout);
      for (const type of ['click', 'keydown', 'input', 'change'] as const) doc.removeEventListener(type, onEdit);
      saveView?.destroy(); railView.destroy(); hullPicker.destroy(); convertPicker.destroy(); lib.destroy(); batchView.destroy(); solverView.destroy(); picker.destroy(); whyView.destroy(); imp.destroy(); exp.destroy(); compareView.destroy(); searchView.destroy(); editorView.destroy(); treeView.destroy(); libraryFly.destroy();
      for (const f of footers) f.remove();
      bar.remove(); legal.remove(); exportHost.remove(); fullHost.remove(); vtabs.remove(); main.remove();
    },
  };
}
