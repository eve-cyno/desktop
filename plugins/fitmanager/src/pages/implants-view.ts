// The Implants control of the Fly as strip and the views behind it.
// The control is one small button in the strip header; it opens the implants menu (a float under the button, a bottom sheet in a narrow window). From the menu: the whole-sets
// search, the jump clone list of a character (reading clones is an optional permission), and, when the caller gives the
// hooks, My sets and New set (`onMySets`, `onNewSet`; without a hook the entry is not drawn).
// The state is logic/implantchoice.ts (the choice) and adapters/clones.ts (the clones, page memory). Nothing here keeps a clone, an implant or a set beyond the open menu.
import type { ClonesAdapter, ClonesAnswer } from '../adapters/clones.js';
import type { EngineClient, FitImplantSet } from '../engine/types.js';
import type { App } from '../app/app.js';
import type { ImplantBonuses } from '../logic/implantbonus.js';
import { implantKey, type ImplantChoiceService } from '../logic/implantchoice.js';
import type { ImplantSetsApi } from '../logic/implantsets.js';
import type { SourceChoice } from '../logic/skillsource.js';
import { t } from '../logic/strings.js';
import { openDialog, button, type Dialog } from './dialog.js';
import { el, placeFloat, replace, setStyle, type Kid } from './dom.js';
import { ANNOUNCE_MS, entriesOf, errLine, fillPane, globalTimers, makePane, paneHead, implantList, waitLine, wholeSet, type Timers } from './implantpane.js';
import { cleanLine } from './sanitize.js';
import { openBuilder, openMySets, type SetsEnv, type StartSource } from './implantsets-view.js';

export const CLASSES: readonly string[] = [
  'fm-btn', 'is-sm', 'is-pri', 'is-active', 'fm-float', 'fm-menu', 'fm-menu-h', 'fm-mi', 'fm-menu-note', 'fm-acts', 'fm-spin', 'fm-scrim', 'is-sheet', 'fm-search', 'fm-sr-only',
  'fm-sr', 'fm-srr', 'fm-nm', 'fm-empty', 'fm-msg', 'fm-impsheet', 'fm-impwrap', 'fm-imppane', 'is-up', 'is-wide',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['menu', 'menuitem', 'menuitemradio', 'listbox', 'option', 'status'], 'aria-live': [], 'aria-busy': [], 'aria-label': [], 'aria-checked': [], 'aria-expanded': [], 'aria-haspopup': ['menu', 'dialog'], 'aria-hidden': [],
  'aria-selected': [], 'tabindex': [], 'dir': ['auto'], 'type': ['button', 'search'], 'placeholder': [], 'data-tone': ['warn'],
};

/** A window narrower than this (px) is the board's bottom sheet layout (the panels are tabs below 560). */
export const SHEET_BELOW = 560;

export interface ImplantsDeps {
  choice: ImplantChoiceService;
  /** The jump clones. Without it (no esi namespace) the menu has no "Jump clone of …" entries. */
  clones?: Pick<ClonesAdapter, 'read' | 'get' | 'optionalState' | 'request'>;
  /** The granted characters, in the user's order. */
  characters(): ReadonlyArray<{ id: number; name: string }>;
  /** The pilot the numbers are for: the label says what that pilot really uses. */
  pilot?(): SourceChoice | null;
  /** The pilot or the Skills choice changed (Skills popover, Fly as): the button label is drawn again. */
  onPilotChange?(fn: () => void): () => void;
  /** Re-authorise. Without it the button is not drawn. */
  reauthorise?(characterId: number): void;
  /** Overrides of the two entries (tests); without them the entries open the dialogs of implantsets-view when `setsApi` and `engine` are given. An entry is drawn only when one of the two is there. */
  onMySets?(): void;
  onNewSet?(): void;
  /** The Back up library button of the builder (the banner's command). */
  onBackup?(): void;
  /** The custom sets (null while the store is not open). */
  setsApi?(): ImplantSetsApi | null;
  /** The slot lists of the builder (searchItems with `implantSlot`) and the implant ids of the Start from… sources. */
  engine?: Pick<EngineClient, 'searchItems' | 'itemInfo'>;
  /** After a refused write. */
  full?(): { text: string; action: string } | null;
  /** The open fit's own implant lines ("Start from… Implant lines of this fit"). */
  fitImplants?(): readonly number[];
  /** The Skills popover's Change… opens this menu: the control says it is on the page, the app asks the first one that is. */
  registerMenu?(open: (probe?: boolean) => boolean): () => void;
  /** What implants give (API 1.21.0): the preview pane of the clone list, the detail pane of the set search, and the lines of My sets and the builder. Without it none is drawn. */
  bonuses?: Pick<ImplantBonuses, 'get'>;
  /** The timers of the panes' delays (the pattern of browser-view.ts); the page's own when absent. */
  clock?: Timers;
}

export interface ImplantsControl {
  /** The small button the strip puts in its header (one node: the strip puts it in again at each drawing). */
  readonly button: HTMLButtonElement;
  /** Set while the clone choice has fallen back; null otherwise. Drawn by the strip under its messages. */
  notice(): HTMLElement | null;
  /** The notice appeared or went: the strip draws again. */
  onChange(fn: () => void): () => void;
  open(): void;
  close(): void;
  destroy(): void;
}

/** What `App` gives the control. A view that has no `implants` on its app (an old fake) draws no control. */
export function implantsDepsOf(app: Partial<Pick<App, 'implants' | 'clones' | 'reauthorise' | 'implantSets' | 'implantsMenu' | 'engine' | 'editor' | 'skills' | 'implantBonuses'>> & Pick<App, 'state'>, hooks: Pick<ImplantsDeps, 'onMySets' | 'onNewSet' | 'onBackup'> = {}): ImplantsDeps | null {
  if (app.implants === undefined) return null;
  const clones = app.clones?.();
  const engine = app.engine?.();
  return {
    choice: app.implants(), ...(app.skills === undefined ? {} : { pilot: () => effectivePilot(app.skills!()), onPilotChange: (fn: () => void) => app.skills!().onChange(fn) }), ...(clones === undefined ? {} : { clones }),
    ...(app.implantSets === undefined || engine === undefined ? {} : { setsApi: () => app.implantSets!(), engine, full: () => app.state().full, fitImplants: () => app.editor?.()?.doc()?.fit.implants ?? [] }),
    ...(app.implantsMenu === undefined ? {} : { registerMenu: (open: (probe?: boolean) => boolean) => app.implantsMenu!().register(open) }),
    ...(app.implantBonuses === undefined ? {} : { bonuses: app.implantBonuses() }),
    characters: () => { const c = app.state().characters; return c.kind === 'list' ? c.list.map((x) => ({ id: x.id, name: x.name })) : []; },
    ...(app.reauthorise === undefined ? {} : { reauthorise: (id: number) => app.reauthorise!(id) }), ...hooks,
  };
}

type CloneView = { kind: 'loading' } | { kind: 'ok'; answer: ClonesAnswer } | { kind: 'reauth' } | { kind: 'error'; retry: boolean } | { kind: 'off' } | { kind: 'refused' } | { kind: 'restart' };
type Menu = { kind: 'main' } | { kind: 'clones'; id: number };
interface Built { el: HTMLElement; items: HTMLElement[]; focusFirst(): void; move(to: number): void; byChar?: Map<number, HTMLElement>; /** The pane rows of a clone list, parallel to its items. */ rows?: PaneRow[] }
/** What the clone pane shows for one row of the list: the line naming it and its implant ids (the key tells two rows or two answers apart). */
/** `unread`: the clone's implants were never read (permission off), so the pane stays empty for the row instead of saying it holds none. */
interface PaneRow { id: string; key: string; heading: string; ids: number[]; unread?: true }

const GRADE_ORDER: Readonly<Record<string, number>> = { high: 0, mid: 1, low: 2 };
/** By family, then grade high, mid, low. */
export function sortSets(sets: readonly FitImplantSet[]): FitImplantSet[] {
  return [...sets].sort((a, b) => a.family.localeCompare(b.family) || (GRADE_ORDER[a.grade ?? ''] ?? 3) - (GRADE_ORDER[b.grade ?? ''] ?? 3) || a.id.localeCompare(b.id));
}
const setRow = (s: FitImplantSet): string => t('fm.imp.sets.row', { name: cleanLine(s.name), n: s.members.length, a: Math.min(...s.slots), b: Math.max(...s.slots) });

/**
 * The families whose set bonus changes no stat the rail shows (Ascendancy warp speed, Harvest mining, Wedge hacking, Virtue probing).
 * A list kept by hand; the engine does not report it (NOT verified against the SDE).
 */
const NO_SHOWN_STAT: ReadonlySet<string> = new Set(['Ascendancy', 'Harvest', 'Wedge', 'Virtue']);
export const noShownStat = (family: string | undefined): boolean => family !== undefined && NO_SHOWN_STAT.has(family);

/**
 * True when the choice gives the shown pilot no implants of its own: All skills V and All skills 0 carry none unless a named or custom set is chosen, and a jump clone
 * applies only to its owner's row. Without a pilot (a caller that does not know it) the choice is described as chosen.
 */
export function pilotGetsNoImplants(choice: Pick<ImplantChoiceService, 'label'>, pilot: SourceChoice | null | undefined): boolean {
  if (pilot === null || pilot === undefined || (pilot.kind !== 'allV' && pilot.kind !== 'allZero')) return false;
  const k = choice.label().kind;
  return k === 'active' || k === 'clone';
}

/** The pilot the numbers are for, with What if mapped to its base (a character, or All skills V). */
export function effectivePilot(src: { shown(): SourceChoice | null; choice(): SourceChoice; whatIf?(): { base(): number | null } | null }): SourceChoice {
  const p = src.shown() ?? src.choice();
  if (p.kind !== 'whatIf') return p;
  const b = src.whatIf?.()?.base() ?? null;
  return b === null ? { kind: 'allV' } : { kind: 'character', characterId: b };
}

/** The label of the choice ("Active clones", "none", the set, the custom set, "{clone} ({name})"), as it applies to `pilot`. */
export function implantLabelText(choice: Pick<ImplantChoiceService, 'label'>, pilot?: SourceChoice | null): string {
  const l = choice.label();
  if (pilotGetsNoImplants(choice, pilot)) return t('fm.imp.l.none');
  switch (l.kind) {
    case 'active': return t('fm.imp.l.active');
    case 'none': return t('fm.imp.l.none');
    case 'clone':
      // A jump clone of another character does not reach this pilot: it keeps its active clone.
      if (pilot !== null && pilot !== undefined && !(pilot.kind === 'character' && pilot.characterId === l.characterId)) return t('fm.imp.l.active');
      return l.pilot === undefined ? cleanLine(l.name ?? '') : t('fm.imp.l.clone', { clone: cleanLine(l.name ?? ''), name: cleanLine(l.pilot) });
    default: return cleanLine(l.name ?? '');
  }
}

export function mountImplants(doc: Document, deps: ImplantsDeps): ImplantsControl {
  const { choice } = deps;
  const btn = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': false } });
  const changed = new Set<() => void>();
  const tell = (): void => { for (const f of [...changed]) f(); };
  let menu: Menu | null = null;
  let popup: HTMLElement | null = null;                    // the float (wide window) or the scrim (sheet) that holds the open menu
  let sheet = false;
  let offDoc: (() => void) | null = null;
  let dialog: Dialog | null = null;
  let dialogStop: (() => void) | null = null;                 // stops the set search's timer and its answers (destroy() does not reach the dialog's onClose)
  const views = new Map<number, CloneView>();
  let refused = false;                                     // the user said no to the clones question on this page
  let readSeq = 0;
  let menuFocus = false;                                   // the menu had the focus when the clone list opened (the old node goes away with it)
  const timers = deps.clock ?? globalTimers;
  const bonuses = deps.bonuses;
  // Live-pane rules: ONE pane node per open, made in open(); show() and redraw() put that same node back and replace only its children.
  let pane: HTMLElement | null = null;
  let wrap: HTMLElement | null = null;                     // a bottom sheet: the menu and its pane in one scrolling box (.fm-impsheet)
  let paneTimer: number | undefined;                       // the 300 ms announce delay; rapid moves merge into one call
  let paneEpoch = 0;                                       // an answer of an older call, or after a close, is dropped
  let wantKey: string | null = null;                       // the row that is active
  let shownKey: string | null = null;                      // the row the pane shows (or is loading)
  let shownFailed = false;                                 // the pane shows the failure: it fetches again when its row becomes active again
  let current: Built | null = null;                        // the menu on screen

  const labelText = (): string => implantLabelText(choice, deps.pilot?.());
  const drawButton = (): void => {
    replace(btn, [t('fm.imp.btn', { label: labelText() }), el(doc, 'span', { attrs: { 'aria-hidden': true }, text: ' ▾' })]);
    btn.setAttribute('aria-expanded', String(menu !== null));
  };
  const rootEl = (): HTMLElement => (btn.closest('.fm') as HTMLElement | null) ?? doc.body;
  const narrow = (): boolean => { const w = rootEl().clientWidth; return w > 0 && w < SHEET_BELOW; };
  const nameOf = (id: number): string => cleanLine(deps.characters().find((c) => c.id === id)?.name ?? '');

  // ---- My sets and New set: the dialogs of implantsets-view, or the hooks of the caller ----------------------------------------------------------
  const sheetsOn = deps.setsApi !== undefined && deps.engine !== undefined;
  const kept: Dialog[] = [];
  const setsEnv = (): SetsEnv => ({
    doc, host: rootEl(), sheet: narrow(), choice,
    ui: { sets: () => deps.setsApi!(), engine: deps.engine!, ...(deps.full === undefined ? {} : { full: deps.full }), ...(deps.onBackup === undefined ? {} : { backup: deps.onBackup }), sources: startSources, ...(bonuses === undefined ? {} : { bonuses }), ...(deps.clock === undefined ? {} : { clock: deps.clock }) },
  });
  /** "Start from…": the clones held in page memory (nothing is read here), the open fit's implant lines, and the named sets. */
  async function startSources(): Promise<StartSource[]> {
    const out: StartSource[] = [];
    const ids = (a: readonly number[]): Array<{ typeId: number }> => a.map((typeId) => ({ typeId }));
    for (const c of deps.clones === undefined ? [] : deps.characters()) {
      const held = deps.clones?.get(c.id);
      if (held === null || held === undefined) continue;
      const name = cleanLine(c.name);
      if ((held.active.implants?.length ?? 0) > 0) out.push({ group: 'clone', label: t('fm.imp.b.from.active', { name }), picks: ids(held.active.implants!) });
      held.jumpClones.forEach((j, i) => {
        if (j.implants.length > 0) out.push({ group: 'clone', label: t('fm.imp.b.from.clone', { clone: j.name === undefined ? t('fm.imp.clones.unnamed', { k: i + 1 }) : cleanLine(j.name), name }), ...(j.name === undefined || cleanLine(j.name) === '' ? {} : { name: cleanLine(j.name) }), picks: ids(j.implants) });
      });
    }
    const fit = deps.fitImplants?.() ?? [];
    if (fit.length > 0) out.push({ group: 'fit', label: t('fm.imp.b.from.fit'), picks: ids(fit) });
    for (const s of sortSets(choice.sets() ?? await choice.loadSets())) out.push({ group: 'set', label: cleanLine(s.name), picks: s.members.map((m) => ({ typeId: m.typeId, slot: m.slot })) });
    return out;
  }
  const mySets: (() => void) | null = deps.onMySets !== undefined ? () => deps.onMySets?.() : sheetsOn ? () => { kept.push(openMySets(setsEnv())); } : null;
  const newSet: (() => void) | null = deps.onNewSet !== undefined ? () => deps.onNewSet?.() : sheetsOn ? () => { kept.push(openBuilder(setsEnv(), null)); } : null;

  // ---- menu plumbing -------------------------------------------------------------------------------------------------------------------------------
  function menuEl(label: string, kids: Kid[], items: HTMLElement[], o: { escape(): void; back?(): void; /** The active row changed (arrows, Home, End, hover). */ onActive?(i: number): void; /** PageUp and PageDown scroll the pane. */ page?(dir: 1 | -1): void }): Built {
    const root = el(doc, 'div', { cls: 'fm-menu', attrs: { role: 'menu', 'aria-label': label } }, ...kids);
    if (!sheet) setStyle(root, { width: o.back === undefined ? '250px' : '270px' });
    else setStyle(root, { width: '100%' });
    const mark = (target: HTMLElement | null): void => { for (const b of items) { b.setAttribute('tabindex', b === target ? '0' : '-1'); b.classList.toggle('is-active', b === target); } if (target !== null) o.onActive?.(items.indexOf(target)); };
    const move = (to: number): void => { if (items.length === 0) return; const i = (to + items.length) % items.length; mark(items[i]!); items[i]!.focus(); };
    for (const b of items) b.setAttribute('tabindex', '-1');
    // hover is the same as the arrows (the pane follows the focus only)
    if (o.onActive !== undefined) items.forEach((b, i) => b.addEventListener('mouseenter', () => move(i)));
    root.addEventListener('keydown', (e: KeyboardEvent) => {
      const at = items.indexOf(doc.activeElement as HTMLElement);
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); move(at + 1); break;
        case 'ArrowUp': e.preventDefault(); move(at < 0 ? items.length - 1 : at - 1); break;
        case 'Home': e.preventDefault(); move(0); break;
        case 'End': e.preventDefault(); move(items.length - 1); break;
        case 'Enter': case ' ': e.preventDefault(); if (at >= 0) items[at]!.click(); break;
        case 'PageUp': case 'PageDown': if (o.page !== undefined) { e.preventDefault(); o.page(e.key === 'PageDown' ? 1 : -1); } break;
        case 'ArrowLeft': if (o.back !== undefined) { e.preventDefault(); o.back(); } break;
        case 'Escape': e.preventDefault(); e.stopPropagation(); o.escape(); break;
        case 'Tab': close('tab'); break;
        default: break;
      }
    });
    if (items.length === 0) root.setAttribute('tabindex', '-1');             // a menu with no item (the loading state, a note) is the focus stand-in
    return { el: root, items, move, focusFirst: () => { if (items.length === 0) { root.focus(); return; } const c = items.findIndex((b) => b.getAttribute('aria-checked') === 'true'); move(c < 0 ? 0 : c); } };
  }
  const focusMenu = (b: Built): void => { b.focusFirst(); };

  /** A menu item. `radio`: menuitemradio with aria-checked; otherwise a menuitem (`popup`: aria-haspopup). */
  function item(items: HTMLElement[], text: string, o: { checked?: boolean; popup?: 'menu' | 'dialog'; run(): void }): HTMLElement {
    const radio = o.checked !== undefined;
    const b = el(doc, 'button', { cls: 'fm-mi', attrs: { type: 'button', role: radio ? 'menuitemradio' : 'menuitem', 'aria-checked': radio ? o.checked : undefined,
      'aria-haspopup': o.popup, 'aria-expanded': o.popup === undefined ? undefined : false } }, el(doc, 'span', { text }));
    b.addEventListener('click', () => o.run());
    items.push(b);
    return b;
  }

  function mainMenu(): Built {
    const items: HTMLElement[] = [];
    const cur = choice.current();
    const kids: Kid[] = [];
    const pick = (c: Parameters<ImplantChoiceService['choose']>[0]) => () => { choice.choose(c); close('pick'); };
    kids.push(item(items, t('fm.imp.m.active'), { checked: cur.kind === 'active', run: pick({ kind: 'active' }) }),
      item(items, t('fm.imp.m.none'), { checked: cur.kind === 'none', run: pick({ kind: 'none' }) }));
    if (cur.kind === 'set' || cur.kind === 'custom' || cur.kind === 'clone') kids.push(item(items, implantLabelText(choice), { checked: true, run: () => close('pick') }));
    const byChar = new Map<number, HTMLElement>();
    const people = deps.clones === undefined ? [] : deps.characters();
    if (people.length > 0) {
      kids.push(el(doc, 'hr'));
      for (const c of people) { const b = item(items, t('fm.imp.m.clone', { name: cleanLine(c.name) }), { popup: 'menu', run: () => showClones(c.id) }); byChar.set(c.id, b); kids.push(b); }
    }
    kids.push(el(doc, 'hr'), item(items, t('fm.imp.m.sets'), { popup: 'dialog', run: () => { close('api'); openSets(); } }));
    if (mySets !== null) kids.push(item(items, t('fm.imp.m.mine'), { popup: 'dialog', run: () => { close('api'); mySets(); } }));
    if (newSet !== null) kids.push(el(doc, 'hr'), item(items, t('fm.imp.m.new'), { popup: 'dialog', run: () => { close('api'); newSet(); } }));
    return { ...menuEl(t('fm.imp.menu'), kids, items, { escape: () => close('escape') }), byChar };
  }

  // ---- the jump clone list ---------------------------------------------------------------------------------------------------
  const countText = (id: 'active' | 'row', name: string | null, n: number): string => {
    if (n === 0) return t('fm.imp.clones.noimp', { clone: name ?? t('fm.imp.clones.activeName') });
    if (id === 'active') return n === 1 ? t('fm.imp.clones.active.one') : t('fm.imp.clones.active', { n });
    return n === 1 ? t('fm.imp.clones.row.one', { clone: name! }) : t('fm.imp.clones.row', { clone: name!, n });
  };
  function cloneMenu(id: number): Built {
    const items: HTMLElement[] = [];
    const who = nameOf(id);
    const v = views.get(id) ?? { kind: 'loading' } as CloneView;
    const kids: Kid[] = [el(doc, 'div', { cls: 'fm-menu-h', text: who })];
    const rows: PaneRow[] = [];
    const note = (text: string, action?: HTMLElement): HTMLElement => el(doc, 'div', { cls: 'fm-menu-note', attrs: action === undefined ? { role: 'status' } : {} }, text, action === undefined ? null : el(doc, 'div', { cls: 'fm-acts' }, action));
    const act = (text: string, run: () => void, pri = false): HTMLElement => { const b = button(doc, text, { sm: true, pri, on: run }); items.push(b); return b; };
    switch (v.kind) {
      case 'loading': kids.push(el(doc, 'div', { cls: 'fm-menu-note', attrs: { role: 'status' } }, el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), ` ${t('fm.imp.clones.loading')}`)); break;
      case 'off': kids.push(note(t('fm.imp.consent.off'), act(t('fm.imp.consent.allow'), () => allow(id), true))); break;                  // not granted yet
      case 'refused': kids.push(note(t('fm.imp.consent.declined'))); break;                                                                 // declined
      case 'restart': kids.push(note(t('fm.imp.consent.restart'))); break;
      case 'reauth': kids.push(note(t('fm.imp.clones.reauth', { name: who }), deps.reauthorise === undefined ? undefined : act(t('fm.imp.clones.reauth.act'), () => deps.reauthorise?.(id)))); break;   // missing scope
      case 'error': kids.push(note(t('fm.imp.clones.error', { name: who }), v.retry ? act(t('fm.imp.retry'), () => { void loadClones(id); }) : undefined)); break;                                  // read failed
      case 'ok': {
        const cur = choice.current();
        const n = v.answer.active.implants?.length ?? null;
        kids.push(item(items, n === null ? t('fm.imp.clones.activeName') : countText('active', null, n), { checked: cur.kind === 'active', run: () => { choice.choose({ kind: 'active' }); close('pick'); } }));
        rows.push({ id: 'active', key: `active:${implantKey(v.answer.active.implants ?? [])}`, heading: t('fm.imp.prev.active'), ids: [...(v.answer.active.implants ?? [])], ...(v.answer.active.implants === null ? { unread: true as const } : {}) });
        v.answer.jumpClones.forEach((j, i) => {
          const name = j.name === undefined ? t('fm.imp.clones.unnamed', { k: i + 1 }) : cleanLine(j.name);
          rows.push({ id: String(j.id), key: `${j.id}:${implantKey(j.implants)}`, heading: t('fm.imp.prev.label', { clone: name }), ids: [...j.implants] });
          kids.push(item(items, countText('row', name, j.implants.length), {
            checked: cur.kind === 'clone' && cur.characterId === id && cur.cloneId === j.id,
            run: () => { choice.choose({ kind: 'clone', characterId: id, cloneId: j.id, cloneName: name }); close('pick'); },
          }));
        });
        if (v.answer.jumpClones.length === 0) kids.push(note(t('fm.imp.clones.none', { name: who })));                                      // no jump clones
        break;
      }
    }
    const withPane = bonuses !== undefined && rows.length > 0;
    return { ...menuEl(t('fm.imp.clones.title', { name: who }), kids, items, { escape: () => showMain(id), back: () => showMain(id), ...(withPane ? { onActive: (i: number) => activate(rows[i]), page: scrollPane } : {}) }), ...(withPane ? { rows } : {}) };
  }

  // ---- the pane of the clone list: the slot list and the Whole set of the active row, announced 300 ms after the active row changes ----------------------------------
  /** Keeps the float inside the window after the pane changed its height, and the active row in view. */
  function afterPane(): void {
    if (popup === null) return;
    if (!sheet) placeFloat(popup, rootEl(), btn);
    const a = doc.activeElement as HTMLElement | null;
    if (a !== null && popup.contains(a) && typeof a.scrollIntoView === 'function') a.scrollIntoView({ block: 'nearest' });
  }
  function scrollPane(dir: 1 | -1): void {
    const box = sheet ? wrap : pane;
    if (box !== null && typeof box.scrollBy === 'function') box.scrollBy({ top: dir * Math.max(0, box.clientHeight - 24) });
  }
  function stopPane(): void {
    timers.clearTimeout(paneTimer); paneTimer = undefined;
    paneEpoch++; wantKey = null; shownKey = null; shownFailed = false;
    if (pane !== null) fillPane(pane, [], false);
  }
  function activate(row: PaneRow | undefined): void {
    if (row === undefined || pane === null || bonuses === undefined || row.key === wantKey) return;
    if (row.unread === true) { stopPane(); wantKey = row.key; return; }          // never read: no "No implants apply." for a clone that may hold some
    wantKey = row.key;
    if (row.key !== shownKey) { paneEpoch++; shownKey = null; shownFailed = false; }       // an answer still on its way for the row left behind is not drawn (it would be announced inside the 300 ms window)
    timers.clearTimeout(paneTimer);
    paneTimer = timers.setTimeout(() => { paneTimer = undefined; void commit(row); }, ANNOUNCE_MS);
  }
  async function commit(row: PaneRow): Promise<void> {
    if (pane === null || popup === null || bonuses === undefined || (row.key === shownKey && !shownFailed)) return;
    const my = ++paneEpoch;
    shownKey = row.key; shownFailed = false;
    const head = paneHead(doc, row.heading);
    if (row.ids.length === 0) { fillPane(pane, [head, el(doc, 'p', { text: t('fm.imp.pop.none') })], false); afterPane(); return; }
    fillPane(pane, [head, waitLine(doc)], true); afterPane();
    try {
      const r = await bonuses.get(row.ids);
      if (my !== paneEpoch || pane === null) return;
      fillPane(pane, [head, wholeSet(doc, r), implantList(doc, entriesOf(r), { lines: false })], false);
    } catch {
      if (my !== paneEpoch || pane === null) return;
      shownFailed = true;                                  // no Retry button (Tab closes the menu): the row fetches again when it becomes active again
      fillPane(pane, [head, errLine(doc)], false);
    }
    afterPane();
  }

  /** Reads the clones of a character (when allowed) and draws the list again. Looks at the clone choice afterwards (the app's clones wrapper). */
  async function loadClones(id: number): Promise<void> {
    const c = deps.clones;
    if (c === undefined) return;
    const seq = ++readSeq;
    if (c.optionalState() === 'declined') { views.set(id, { kind: refused ? 'refused' : 'off' }); redraw(id); return; }
    const held = c.get(id);
    views.set(id, held === null ? { kind: 'loading' } : { kind: 'ok', answer: held }); redraw(id);
    const r = await c.read(id);
    if (seq !== readSeq) return;
    switch (r.kind) {
      case 'ok': views.set(id, { kind: 'ok', answer: r.clones }); break;
      case 'declined': views.set(id, { kind: refused ? 'refused' : 'off' }); break;
      case 'reauth': views.set(id, { kind: 'reauth' }); break;
      case 'notAllowed': views.set(id, { kind: 'error', retry: false }); break;
      default: views.set(id, { kind: 'error', retry: r.retry });
    }
    redraw(id);
  }
  /** Allow: the request runs inside the click (no await before it). A yes restarts the page (the choice is lost); a no shows the declined note. */
  function allow(id: number): void {
    const p = deps.clones?.request();
    if (p === undefined) return;
    void p.then((a) => {
      if (a === 'granted') views.set(id, { kind: 'restart' }); else { refused = true; views.set(id, { kind: 'refused' }); }
      redraw(id);
    });
  }
  /** The open clone menu for `id` is built again (the focus stays inside when it was inside). */
  function redraw(id: number): void {
    if (popup === null || menu?.kind !== 'clones' || menu.id !== id) return;
    const active = doc.activeElement as Node | null;
    const focused = popup.contains(active);
    let at = current === null ? -1 : current.items.indexOf(active as HTMLElement);
    const rowId = at >= 0 ? current?.rows?.[at]?.id : undefined;                   // a row is found again by its clone, not by its place: the list may be in another order now
    const b = cloneMenu(id);
    if (rowId !== undefined && b.rows !== undefined) at = b.rows.findIndex((r) => r.id === rowId);
    show(b);
    // A browser moves the focus to the body when the focused node is removed: the menu had the focus if it did before the list opened (`menuFocus`), or still does. The active row stays active.
    if (focused || menuFocus || active === null || active === doc.body) { if (at >= 0 && at < b.items.length) b.move(at); else focusMenu(b); }
    menuFocus = false;
    afterPane();
  }

  // ---- open and close -------------------------------------------------------------------------------------------------------------------------------
  function show(b: Built): void {
    if (popup === null) return;
    current = b;
    const withPane = pane !== null && b.rows !== undefined;
    if (!withPane) { if (pane !== null) stopPane(); replace(popup, [b.el]); }
    else {
      if (pane!.childNodes.length === 0) fillPane(pane!, [waitLine(doc)], true);           // silent until the first row is announced
      if (sheet) { replace(wrap!, [b.el, pane]); replace(popup, [wrap]); } else replace(popup, [b.el, pane]);
    }
    if (!sheet) placeFloat(popup, rootEl(), btn);
  }
  function showMain(focusId?: number): void {
    timers.clearTimeout(paneTimer); paneTimer = undefined;
    menu = { kind: 'main' };
    const b = mainMenu();
    show(b);
    drawButton();
    if (focusId === undefined) focusMenu(b);
    else (b.byChar?.get(focusId) ?? b.items[0])?.focus();
  }
  function showClones(id: number): void {
    menuFocus = popup !== null && popup.contains(doc.activeElement as Node | null);
    menu = { kind: 'clones', id };
    const b = cloneMenu(id);
    show(b);
    focusMenu(b);
    void loadClones(id);
  }
  function open(): void {
    if (menu !== null) { close('api'); return; }
    sheet = narrow();
    const root = rootEl();
    popup = sheet ? el(doc, 'div', { cls: ['fm-scrim', 'is-sheet'] }) : el(doc, 'div', { cls: 'fm-float' });
    pane = bonuses === undefined ? null : makePane(doc, { live: true });
    wrap = sheet && pane !== null ? el(doc, 'div', { cls: 'fm-impsheet' }) : null;
    wantKey = null; shownKey = null; shownFailed = false;
    root.appendChild(popup);
    const away = (e: Event): void => {
      const target = e.target as Node | null;
      if (popup === null || target === null) return;
      if (sheet ? target === popup : !popup.contains(target) && !btn.contains(target)) close('away');
    };
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); if (menu?.kind === 'clones') showMain(menu.id); else close('escape'); } };       // focus is outside the menu (the button): the menu's own handler is not reached
    doc.addEventListener('mousedown', away); doc.addEventListener('keydown', esc as EventListener);
    offDoc = () => { doc.removeEventListener('mousedown', away); doc.removeEventListener('keydown', esc as EventListener); };
    showMain();
  }
  function close(why: 'pick' | 'escape' | 'tab' | 'away' | 'api' = 'api'): void {
    if (popup === null) return;
    offDoc?.(); offDoc = null;
    timers.clearTimeout(paneTimer); paneTimer = undefined; paneEpoch++;                // nothing runs after a close
    popup.remove(); popup = null; menu = null; pane = null; wrap = null; current = null;
    readSeq++;
    drawButton();
    if (why !== 'tab' && why !== 'away') btn.focus();
  }

  // ---- the whole-sets search -------------------------------------------------------------------------------------------------------------------
  function openSets(): void {
    const d = openDialog(doc, rootEl(), { title: t('fm.imp.sets.title'), label: t('fm.imp.sets.title'), sheet: narrow(), wide: bonuses !== undefined, onClose: () => { done(); } });
    dialog = d;
    d.foot.remove();
    // The detail pane of the selected row: ONE node per open, right of the list in a wide dialog (under it in the sheet), outside role="listbox". The same live-pane rules as the clone list;
    // here a failure keeps its Retry button (Tab does not close the dialog).
    const dPane = bonuses === undefined ? null : makePane(doc, { live: true });
    const dWrap = dPane === null ? null : el(doc, 'div', { cls: 'fm-impwrap' });
    let dTimer: number | undefined; let dEpoch = 0; let dWant: string | null = null; let dShown: string | null = null; let dFailed = false;
    const dStop = (): void => { timers.clearTimeout(dTimer); dTimer = undefined; dEpoch++; };
    const done = (): void => { dStop(); d.close(); if (dialog === d) { dialog = null; dialogStop = null; } btn.focus(); };
    dialogStop = dStop;
    const input = el(doc, 'input', { attrs: { type: 'search', placeholder: t('fm.imp.sets.search') } });
    const field = el(doc, 'label', { cls: 'fm-search' }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '⌕' }), el(doc, 'span', { cls: 'fm-sr-only', text: t('fm.imp.sets.search') }), input);
    let shown: FitImplantSet[] = [];
    let rows: HTMLElement[] = [];
    let sel = 0;
    const mark = (focus: boolean): void => {
      rows.forEach((r, i) => { r.setAttribute('aria-selected', String(i === sel)); r.setAttribute('tabindex', i === sel ? '0' : '-1'); });
      if (focus) rows[sel]?.focus();
      watch();
    };
    /** The selected row changed: the pane follows 300 ms later (rapid moves merge). */
    function watch(): void {
      const s = shown[sel];
      if (dPane === null || s === undefined || s.id === dWant) return;
      dWant = s.id;
      if (s.id !== dShown) { dEpoch++; dShown = null; dFailed = false; }                 // same rule as the clone list: no stale answer inside the window
      timers.clearTimeout(dTimer);
      dTimer = timers.setTimeout(() => { dTimer = undefined; void paint(s, false); }, ANNOUNCE_MS);
    }
    async function paint(s: FitImplantSet, again: boolean): Promise<void> {
      if (dPane === null || bonuses === undefined || (!again && s.id === dShown && !dFailed)) return;
      const my = ++dEpoch;
      dShown = s.id; dFailed = false;
      const head = paneHead(doc, setRow(s));
      fillPane(dPane, [head, waitLine(doc)], true);
      try {
        const r = await bonuses.get(s.members.map((m) => m.typeId), { slots: s.members.map((m) => m.slot) });
        if (my !== dEpoch) return;
        fillPane(dPane, [head, implantList(doc, entriesOf(r), { lines: true }), wholeSet(doc, r)], false);
      } catch {
        if (my !== dEpoch) return;
        dFailed = true;
        fillPane(dPane, [head, errLine(doc), el(doc, 'div', { cls: 'fm-acts' }, button(doc, t('fm.imp.retry'), { sm: true, on: () => { void paint(s, true); rows[sel]?.focus(); } }))], false);
      }
    }
    const pick = (s: FitImplantSet | undefined): void => { if (s === undefined) return; choice.choose({ kind: 'set', setId: s.id, setName: '' }); done(); };
    const draw = (): void => {
      const all = choice.sets();
      if (all === null) {
        shown = []; rows = []; dStop(); dWant = null; dShown = null;
        if (choice.failed()) replace(d.body, [field, el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'warn', role: 'status' } }, el(doc, 'p', { text: t('fm.imp.sets.failed') }),
          el(doc, 'div', { cls: 'fm-acts' }, button(doc, t('fm.imp.retry'), { sm: true, on: () => { void load(); } })))]);
        else replace(d.body, [field, el(doc, 'div', { cls: 'fm-empty' }, el(doc, 'p', { attrs: { role: 'status' }, text: t('fm.imp.sets.loading') }))]);
        return;
      }
      const tokens = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = sortSets(all).filter((s) => { const n = s.name.toLowerCase(); return tokens.every((x) => n.includes(x)); });
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      if (shown.length === 0) { rows = []; dStop(); dWant = null; dShown = null; replace(d.body, [field, el(doc, 'div', { cls: 'fm-empty' }, el(doc, 'p', { text: t('fm.imp.sets.none') }))]); return; }
      rows = shown.map((s, i) => {
        const r = el(doc, 'div', { cls: 'fm-srr', attrs: { role: 'option', 'aria-selected': i === sel, tabindex: i === sel ? 0 : -1 } }, el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto' }, text: setRow(s) }));
        r.addEventListener('click', () => pick(s));
        return r;
      });
      const list = el(doc, 'div', { cls: 'fm-sr', attrs: { role: 'listbox', 'aria-label': t('fm.imp.sets.title') } }, ...rows);
      if (dPane === null || dWrap === null) replace(d.body, [field, list]);
      else { if (dPane.childNodes.length === 0) fillPane(dPane, [waitLine(doc)], true); replace(dWrap, [list, dPane]); replace(d.body, [field, dWrap]); }
      watch();
    };
    const load = async (): Promise<void> => { await choice.loadSets(); if (dialog === d) { draw(); d.settle(); } };
    input.addEventListener('input', () => { sel = 0; const had = doc.activeElement === input; draw(); if (had) input.focus(); });
    d.body.addEventListener('keydown', (e: KeyboardEvent) => {
      if (dPane?.contains(e.target as Node)) return;                                      // Enter or Space on the pane's Retry button is the button's own, not a pick
      const onRow = rows.includes(doc.activeElement as HTMLElement);
      const go = (to: number): void => { e.preventDefault(); if (rows.length === 0) return; sel = Math.max(0, Math.min(rows.length - 1, to)); mark(onRow); };
      if (e.key === 'ArrowDown') go(sel + 1); else if (e.key === 'ArrowUp') go(sel - 1);
      else if (e.key === 'Home' && onRow) go(0); else if (e.key === 'End' && onRow) go(rows.length - 1);
      else if (e.key === 'Enter' || (e.key === ' ' && onRow)) { if (rows.length > 0) { e.preventDefault(); pick(shown[sel]); } }
    });
    draw();
    input.focus();
    if (choice.sets() === null) void load();
  }

  // ---- clone gone, and wiring -------------------------------------------------------------------------------------------------------------------------------
  const notice = (): HTMLElement | null => (choice.cloneGone()
    ? el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'warn', role: 'status' } }, el(doc, 'p', { text: t('fm.imp.gone') })) : null);
  btn.addEventListener('click', () => open());
  btn.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'ArrowDown' && menu === null) { e.preventDefault(); open(); } });
  const offChanged = choice.onChanged(() => {
    drawButton();
    if (popup !== null && menu?.kind === 'main') { const focused = popup.contains(doc.activeElement as Node | null); const b = mainMenu(); show(b); if (focused) focusMenu(b); }
    tell();
  });
  const offGone = choice.onCloneGone(() => { close('away'); tell(); });
  const offPilot = deps.onPilotChange?.(() => drawButton());
  const offMenu = deps.registerMenu?.((probe) => { if (btn.closest('.fm') === null) return false; if (probe !== true && menu === null) open(); return true; });
  drawButton();
  return {
    button: btn, notice, open, close: () => close('api'),
    onChange(fn) { changed.add(fn); return () => { changed.delete(fn); }; },
    destroy() { offChanged(); offGone(); offPilot?.(); offMenu?.(); close('away'); dialogStop?.(); dialogStop = null; dialog?.close(); dialog = null; for (const k of kept.splice(0)) k.close(); changed.clear(); btn.remove(); },
  };
}
