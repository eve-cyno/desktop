// The Blueprints tab: the blueprints of the characters and corporations in scope in a page-side table
// (view/table.ts). A stack of originals is one row (`3 originals`), a copy is valued at 0 ISK, an original at the price basis. Read-only.
//
//   .as-main[role=tabpanel]
//     .as-banner                            First sync: <i> of <n> characters done + `Show progress`; or .as-banner[data-tone=warn] Blueprints are partly synced + `Details` + `Sync now`
//     .as-banner[data-tone=warn]            Blueprints are not read for <n> corporations (every corporation in scope is unreadable)
//     .as-banner[data-tone=warn]            <n> characters show no ME, TE or runs. + button `Allow blueprint details` (a menu when more than one character)
//     .as-menu[role=menu] > button.as-mi    one item per character (only while the button's menu is open)
//     .as-viewbar                           the count and `+ Filter` / `Load` (the page's filter bar)
//     .as-filters                           the chips (only with a filter)
//     .as-bpn[role=list] > [role=listitem]  one line for each corporation that gives no blueprints: name, state (`No role` / `No permission`), `Turn on`
//     .as-grid | .as-empty                  the table, or the empty text
//     .as-foot > span + p.as-note           Value of the shown rows, and the note
import { el, icon, clear, dismissOnLeave, type DocLike } from './dom.js';
import { createNoMatch } from './empty.js';
import type { TabFilterUi } from './filterbar.js';
import { priceValue } from './price-mark.js';
import { createTable, nextSort, sortRows, dashCell, intCell, ownerCell, tipCell, withPic, type Table, type TCell, type TCol, type TSort } from './table.js';
import { fmtInt, fmtIsk, fmtIskFull, plural, type TimeOpts } from '../logic/format.js';
import { S04, S06, S24, S36, S37, S55, S56 } from '../strings.js';

/** One blueprint row, ready to show. `copy` is a blueprint copy; `stack` is the number of originals of a stack (1 for a single). A missing value is null. */
export interface BlueprintLine {
  id: number; name: string; /** the type, for its picture (a copy shows the copy picture) */ typeId?: number; copy: boolean; stack: number;
  /** null when the reader gives no detail (the asset-row fallback) or the value is not known. */
  me: number | null; te: number | null; runs: number | null;
  /** False when ME, TE and runs are not known because the character did not allow blueprint details: the three cells are a dash with a tooltip. */
  detail: boolean;
  place: string; owner: string; ownerSince: number | null;
  /** The value of the row (a stack counts every original); null or NaN when no price. */
  value: number | null;
  /** A name of `PRICE_STATES` (fresh, stale, custom, estimated, pending, missing). */
  ps: string;
}
/** A corporation whose blueprints are not shown: the reader has no role, or has not allowed the corporation scope yet. */
export interface CorpNote { name: string; state: 'no_role' | 'no_permission'; reader: string | null; readerId: number | null }
export interface BlueprintsModel {
  rows: readonly BlueprintLine[]; time: TimeOpts;
  corpNotes: readonly CorpNote[];
  /** The corporations in scope (readable or not): the banner shows when every one of them is unreadable. */
  corpTotal: number;
  /** The characters without blueprint details. */
  noDetail: readonly { id: number; name: string }[];
  /** True while a first sync is still running: an empty list says rows appear as each character finishes. */
  firstSync: boolean;
  /** Characters whose first blueprint read is done, of the characters that read them; null when no first sync runs. */
  progress?: { done: number; total: number } | null;
  /** Characters whose blueprints were not read completely, of the characters that read them; null when every read is complete. */
  partial?: { count: number; total: number } | null;
  pass?: ReadonlySet<BlueprintLine> | null;
}
export interface BlueprintsHost {
  announce?(text: string): void;
  onCopy?(text: string, rows: number): void;
  filter?: TabFilterUi;
  /** `Allow blueprint details` or an item of its menu: opens the Characters page for the character. A promise keeps the button disabled while it works. */
  onAllow?(characterId: number): void | Promise<unknown>;
  /** `Turn on` of a corporation line: the same for the reader. */
  onTurnOn?(characterId: number): void | Promise<unknown>;
  /** `Show progress` and `Details`: the sync details. */
  onDetails?(): void;
  /** `Sync now`. */
  onSyncNow?(): void;
}
export interface BlueprintsView {
  render(m: BlueprintsModel): void;
  detach(): void;
  stop(): void;
  table: Table;
  shownLines(): readonly BlueprintLine[];
}

type ColKey = 'name' | 'kind' | 'me' | 'te' | 'runs' | 'owner' | 'place' | 'value';
const ORDER: readonly ColKey[] = ['name', 'kind', 'me', 'te', 'runs', 'owner', 'place', 'value'];
const TRACKS: Record<ColKey, string> = {
  name: 'minmax(150px,1.7fr)', kind: '112px', me: '48px', te: '48px', runs: '56px', owner: 'minmax(70px,1.1fr)', place: 'minmax(110px,2.2fr)', value: '96px',
};
const KEEP: ReadonlySet<ColKey> = new Set(['name', 'kind', 'value']);
const NUM: ReadonlySet<ColKey> = new Set(['me', 'te', 'runs', 'value']);
export const BLUEPRINT_COLUMNS: readonly TCol[] = ORDER.map((k) => ({ id: k, label: S55.columns[k], num: NUM.has(k), keep: KEEP.has(k), icon: k === 'name', track: TRACKS[k] }));
const NARROW = 'minmax(0,1fr) 96px 88px';
export const BLUEPRINTS_SORT: TSort[] = [{ col: 'name', dir: 'asc' }];

/** `Original`, `Copy` or `3 originals`. */
export const blueprintKind = (b: BlueprintLine): string => (b.copy ? S55.kind.copy : b.stack > 1 ? S55.kind.stack(fmtInt(b.stack)) : S55.kind.original);
const valueNum = (b: BlueprintLine): number | null => (b.value === null || !Number.isFinite(b.value) ? null : b.value);

function valueOf(k: ColKey, b: BlueprintLine): string | number | null {
  switch (k) {
    case 'name': return b.name; case 'kind': return blueprintKind(b); case 'me': return b.me; case 'te': return b.te; case 'runs': return b.runs; case 'owner': return b.owner;
    case 'place': return b.place; case 'value': return valueNum(b);
  }
}
export const sortBlueprints = (rows: readonly BlueprintLine[], keys: readonly TSort[]): BlueprintLine[] => sortRows(rows, keys, (c, b) => valueOf(c as ColKey, b), (a, b) => a.id - b.id);

/** ME, TE or runs: a number, a dash when ESI gives none (an original has no runs), or a dash with the tooltip when the character gave no detail. */
function detailCell(b: BlueprintLine, n: number | null): TCell {
  if (!b.detail) return { text: S06.cell.none, fill(cell, doc) { cell.appendChild(el(doc, 'span', { title: S56.dashTitle }, [S06.cell.none])); } };
  return n === null ? dashCell() : intCell(n);
}
export function valueCell(doc: DocLike, b: BlueprintLine): TCell {
  const v = valueNum(b);
  if (b.ps === 'pending') return { text: '', label: S06.cell.waiting, title: S24.pending, fill(cell) { cell.appendChild(priceValue(doc, 'pending', '')); } };
  if (b.ps === 'missing' || v === null) return { text: S06.cell.none, label: S06.cell.noPrice, title: S24.missing, fill(cell) { cell.appendChild(priceValue(doc, 'missing', S06.cell.none)); } };
  const short = fmtIsk(v);
  if (b.copy && b.ps === 'estimated') return { text: `~${short}`, label: S55.copyLabel, title: S55.copyTitle, fill(cell) { cell.appendChild(priceValue(doc, 'estimated', `~${short}`)); } };
  const suffix = (S06.cell.labelSuffix as Record<string, string>)[b.ps] ?? '';
  const text = b.ps === 'estimated' ? `~${short}` : short;
  return { text, label: `${short} ISK${suffix}`, title: fmtIskFull(v), fill(cell) { cell.appendChild(priceValue(doc, b.ps, text)); } };
}
export function cellsOf(doc: DocLike, b: BlueprintLine, t: TimeOpts): TCell[] {
  return [
    withPic(tipCell(b.name), b.typeId, b.copy ? 'bpc' : 'bp'), { text: blueprintKind(b) }, detailCell(b, b.me), detailCell(b, b.te), detailCell(b, b.runs), b.ownerSince === null ? tipCell(b.owner) : ownerCell(b.owner, b.ownerSince, t), tipCell(b.place), valueCell(doc, b),
  ];
}

export function createBlueprintsView<D extends DocLike>(doc: D, main: any, host: BlueprintsHost = {}): BlueprintsView {
  let model: BlueprintsModel | null = null;
  let sort: TSort[] = [...BLUEPRINTS_SORT];
  let shown: BlueprintLine[] = [];
  let laidOut = '';
  let noMatch = false;
  let menu: { root: any; items: any[]; stop(): void } | null = null;
  let busy = false;

  const table = createTable(doc, {
    onSort(col, additive) { sort = nextSort(sort, col, additive, NUM.has(col as ColKey)); table.setSort(sort); paintRows(); },
    onCopy: (text, rows) => host.onCopy?.(text, rows),
    announce: (t) => host.announce?.(t),
  }, { label: S55.gridLabel, columns: BLUEPRINT_COLUMNS, sort, narrowTracks: NARROW });

  const viewbar: any = host.filter ? host.filter.viewbar : el(doc, 'div', { class: 'as-viewbar' });
  const emptyText = el(doc, 'p', {}, [S55.empty]);
  const empty = el(doc, 'div', { class: 'as-empty' }, [icon(doc, 'blueprints'), emptyText]);
  const foot = el(doc, 'div', { class: 'as-foot' });
  const unreadText = el(doc, 'p', {});
  const unread = el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn' }, [icon(doc, 'lock'), unreadText]);
  const progressText = el(doc, 'p', {});
  const progress = el(doc, 'div', { class: 'as-banner' }, [icon(doc, 'sync'), progressText, el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => host.onDetails?.() }, [S04.showProgress])]);
  const partlyText = el(doc, 'p', {});
  const partly = el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn' }, [
    icon(doc, 'alert'), partlyText,
    el(doc, 'button', { type: 'button', class: 'as-link', onclick: () => host.onDetails?.() }, [S36.details]),
    el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => host.onSyncNow?.() }, [S37.syncNow]),
  ]);
  const detailText = el(doc, 'p', {});
  let allow: any = null;
  const detailBanner = el(doc, 'div', { class: 'as-banner', 'data-tone': 'warn' }, [icon(doc, 'lock'), detailText]);

  function closeMenu(focus: boolean): void {
    const m = menu;
    if (!m) return;
    menu = null;
    m.stop();
    m.root.remove?.();
    allow?.setAttribute('aria-expanded', 'false');
    if (focus) allow?.focus?.();
  }
  /** Runs a host action that may take a moment: the button stays disabled until it ends. */
  function run(action: (() => void | Promise<unknown>) | undefined): void {
    if (!action || busy) return;
    const r = action();
    if (r === undefined || typeof (r as Promise<unknown>).then !== 'function') return;
    busy = true;
    allow?.setAttribute('disabled', '');
    const done = (): void => { busy = false; allow?.removeAttribute('disabled'); };
    (r as Promise<unknown>).then(done, done);
  }
  function openMenu(people: readonly { id: number; name: string }[]): void {
    if (menu) { closeMenu(true); return; }
    const items = people.map((p, i) => el(doc, 'button', {
      type: 'button', class: 'as-mi', role: 'menuitem', tabindex: i === 0 ? '0' : '-1', onclick: () => { closeMenu(false); run(() => host.onAllow?.(p.id)); },
    }, [S56.item(p.name)]));
    const root = el(doc, 'div', { class: 'as-menu', role: 'menu', 'aria-label': S56.allow }, items);
    const pr = (main.getBoundingClientRect?.() ?? null) as { top: number; right: number; width: number } | null, br = (allow.getBoundingClientRect?.() ?? null) as { bottom: number } | null;
    if (pr && br && pr.width > 0) root.setAttribute('style', `top:${Math.round(br.bottom - pr.top)}px;right:24px`);
    const go = (i: number): void => { items.forEach((b, j) => b.setAttribute('tabindex', j === i ? '0' : '-1')); items[i].focus?.(); };
    items.forEach((b, i) => b.addEventListener('keydown', (e: any) => {
      const n = items.length;
      if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); closeMenu(true); return; }
      if (e.key === 'Tab') { closeMenu(true); return; }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); b.click?.(); return; }
      const to = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
      if (to === null) return;
      e.preventDefault?.();
      go(to);
    }));
    detailBanner.parentNode?.insertBefore(root, detailBanner.nextSibling ?? null);
    allow.setAttribute('aria-expanded', 'true');
    const stop = dismissOnLeave(doc, root, [allow], () => menu !== null, (focus) => closeMenu(focus));
    menu = { root, items, stop };
    go(0);
  }
  let detailKey = '';
  function paintDetail(m: BlueprintsModel): void {
    detailText.textContent = S56.banner(m.noDetail.length, plural(m.noDetail.length, 'character'));
    const key = m.noDetail.map((p) => p.id).join(',');
    if (key === detailKey && allow) return; // the same characters: the button (and an open menu under it) stay
    detailKey = key;
    closeMenu(false);
    allow = el(doc, 'button', { type: 'button', class: 'as-btn sm primary', ...(m.noDetail.length > 1 ? { 'aria-haspopup': 'menu', 'aria-expanded': 'false' } : {}), ...(busy ? { disabled: '' } : {}) }, [S56.allow]);
    allow.addEventListener('click', () => {
      if (m.noDetail.length === 1) run(() => host.onAllow?.(m.noDetail[0]!.id));
      else openMenu(m.noDetail);
    });
    clear(detailBanner);
    detailBanner.appendChild(icon(doc, 'lock'));
    detailBanner.appendChild(detailText);
    detailBanner.appendChild(allow);
  }
  const bpn = el(doc, 'div', { class: 'as-bpn', role: 'list', 'aria-label': S55.corpListLabel });
  function paintCorps(m: BlueprintsModel): void {
    clear(bpn);
    const lines = m.corpNotes.map((c) => {
      const role = c.state === 'no_role';
      const st = el(doc, 'span', { class: 'as-st', 'data-tone': 'warn', title: role ? S55.noRoleTitle : S55.noPermissionTitle(c.reader ?? S06.cell.none) }, [
        icon(doc, role ? 'role' : 'lock'), el(doc, 'span', {}, [role ? S55.noRole : S55.noPermission]),
      ]);
      const kids: any[] = [el(doc, 'span', { class: 'as-bpo' }, [c.name]), st];
      if (!role && c.readerId !== null) {
        const id = c.readerId;
        kids.push(el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => run(() => host.onTurnOn?.(id)) }, [S55.turnOn]));
      }
      return el(doc, 'div', { role: 'listitem' }, kids);
    });
    for (const l of lines) bpn.appendChild(l);
  }
  function paintFoot(): void {
    clear(foot);
    if (shown.length === 0) return;
    const sum = shown.reduce((s, b) => s + (valueNum(b) ?? 0), 0);
    foot.appendChild(el(doc, 'span', {}, [S55.footLead, el(doc, 'span', { title: fmtIskFull(sum) }, [fmtIsk(sum)]), S55.footEnd]));
    foot.appendChild(el(doc, 'p', { class: 'as-note' }, [S55.note]));
  }
  function paintRows(): void {
    const m = model;
    if (!m) return;
    const base = m.rows, pass = m.pass ?? null;
    shown = sortBlueprints(pass ? base.filter((b) => pass.has(b)) : base, sort);
    noMatch = pass !== null && shown.length === 0 && base.length > 0;
    host.filter?.setCount(shown.length, base.length, true);
    table.setSort(sort);
    table.setData(shown.length, (i) => cellsOf(doc, shown[i]!, m.time));
    emptyText.textContent = m.firstSync && base.length === 0 ? S55.emptyFirst : S55.empty;
    paintFoot();
    layout(m);
  }
  /** The children of the panel in board order; rebuilt only when something appears or goes (a refresh must not move the table and lose its focus). */
  function layout(m: BlueprintsModel): void {
    const chips = host.filter?.hasFilters === true;
    const allUnread = m.corpTotal > 0 && m.corpNotes.length >= m.corpTotal;
    const lead = m.progress ? 'i' : m.partial ? 'w' : '';
    const kind = `${lead}${allUnread ? 'u' : ''}${m.noDetail.length > 0 ? `d${m.noDetail.length === 1 ? 1 : 2}` : ''}${m.corpNotes.length > 0 ? 'c' : ''}${noMatch ? `n${host.filter!.activeCount}` : shown.length === 0 ? 'e' : 't'}${shown.length > 0 ? 'f' : ''}${chips ? 'F' : ''}`;
    if (kind === laidOut) return;
    laidOut = kind;
    closeMenu(false);
    clear(main);
    if (m.progress) main.appendChild(progress);
    else if (m.partial) main.appendChild(partly);
    if (allUnread) main.appendChild(unread);
    if (m.noDetail.length > 0) main.appendChild(detailBanner);
    main.appendChild(viewbar);
    if (chips) main.appendChild(host.filter!.filters);
    if (m.corpNotes.length > 0) main.appendChild(bpn);
    main.appendChild(noMatch ? createNoMatch(doc, { filters: host.filter!.activeCount, search: false, onClearFilters: () => host.filter!.clearFilters() }).root : shown.length === 0 ? empty : table.root);
    if (shown.length > 0) main.appendChild(foot);
  }
  return {
    table, detach() { laidOut = ''; closeMenu(false); }, stop() { closeMenu(false); table.stop(); },
    shownLines: () => shown,
    render(m) {
      model = m;
      unreadText.textContent = S55.notRead(plural(m.corpNotes.length, 'corporation'));
      if (m.progress) progressText.textContent = S04.banner(m.progress.done, m.progress.total);
      if (m.partial) partlyText.textContent = S55.partly(m.partial.count, m.partial.total);
      if (m.noDetail.length > 0) paintDetail(m);
      paintCorps(m);
      paintRows();
    },
  };
}
