// The filter of one business view (Orders, Jobs, Wallet Journal, Wallet Transactions), kept by the business page.
// The filter runs on the page over the lines the tab already read, through `filterRows` of logic/filter.ts (the same conditions and the
// 200 ms pattern cap as the Items list); no Worker. What is kept is the Items list's: `ui_state` `filter:<view>` without an owner id, the owners as `owner_ref`
// `filter:live:<view>` (rows for the characters the host still lists), saved filters as `saved_filter` rows with `view` = the view id and `owner_ref`
// `filter:saved:<id>` (store/ownerref.ts; the BASE_RE rules are the same). Place is a text condition here: the lines carry the place's name.
//
//   pass(lines, row)   the set of lines that pass (null: nothing is on), and the chips drawn; the view takes it as `model.pass`
//   ui                 what the view takes: the view bar with the count, the chips, setCount, clearFilters (view/filterbar.ts TabFilterUi)
//   changed()          the dialogs call it after the filter changed: the page draws the tab again from the lines it holds, without a read
import type { HostPort } from '../ports.js';
import type { Store } from '../store/store.js';
import type { DocLike } from '../view/dom.js';
import { el, clear } from '../view/dom.js';
import {
  activeCount, addSavedFilter, copyEntry, createFilterBar, dropEntry, dropGroup, entryAt, flipEntry, hasEntries, keepOwners, parseStored, putEntry, type EntryRef, type FilterBar, type StoredFilter,
  type TabFilterUi,
} from '../view/filterbar.js';
import { openFilterEntry, type EntryDialog } from '../view/filterentry.js';
import { openConfirm, openSaveFilter, openSavedMenu, type Dialog, type SavedMenu } from '../view/savedfilters.js';
import { serializeFilter, type OwnerRefRow } from '../logic/ownerref.js';
import {
  deleteFilterStatements, filterKey, listSavedFilters, liveFilterRef, liveFilterStatements, nextSavedFilterId, refsOf, renameFilterStatements, saveFilterStatements, savedFilterRef,
  savedFilterRefs, type SavedFilter,
} from '../store/ownerref.js';
import { fillDateTo, filterRows, formatDateValue, type FilterEntry, type FilterRow, type FilterRun, type FilterSpec } from '../logic/filter.js';
import { businessFields, lineOwner, type BusinessView } from '../logic/business-cols.js';
import { fmtInt, writtenOut, type TimeOpts } from '../logic/format.js';
import { S08, S09_BIZ, S11, S30, S31 } from '../strings.js';
import type { OrderLine } from '../view/orders.js';
import { endsOf, statusNow, type JobLine } from '../view/jobs.js';
import { blueprintKind, type BlueprintLine } from '../view/blueprints.js';
import type { JournalLine, TxnLine } from '../view/wallet.js';

// ---- the lines as filter rows -------------------------------------------------------------------------------------------------------
// The values are what the cells show (a kind is `Buy`, a journal type is written out, a job's status is the label), so `contains Buy` finds what the user sees.
const own = (l: object): number | null => lineOwner.get(l) ?? null;
export const orderRow = (o: OrderLine): FilterRow => ({
  item: o.item, kind: o.buy ? S30.kind.buy : S30.kind.sell, place: o.place, region: o.region, price: o.price, remaining: o.remain, of: o.total, escrow: o.escrow,
  issued: o.issuedAt, expires: o.expiresAt, owner: own(o),
});
export const jobRow = (j: JobLine, now: number): FilterRow => {
  const status = statusNow(j, now);
  return {
    activity: j.activity, blueprint: j.blueprint, product: j.product, place: j.place, status: (S31.status as Record<string, string>)[status] ?? status, runs: j.runs,
    ends: endsOf({ ...j, status }), owner: own(j),
  };
};
export const blueprintRow = (b: BlueprintLine): FilterRow => ({
  name: b.name, kind: blueprintKind(b), me: b.me, te: b.te, runs: b.runs, owner: own(b), place: b.place, value: b.value === null || !Number.isFinite(b.value) ? null : b.value,
});
export const journalRow = (j: JournalLine): FilterRow => ({
  time: j.at, character: own(j), type: writtenOut(j.refType), description: j.description, reason: j.reason, amount: j.amount, balance: j.balance,
});
export const txnRow = (x: TxnLine): FilterRow => ({
  time: x.at, character: own(x), item: x.item, kind: x.buy ? S30.kind.buy : S30.kind.sell, place: x.place, client: x.client, quantity: x.quantity, unitPrice: x.unitPrice,
  total: x.quantity * x.unitPrice,
});

// ---- the controller -----------------------------------------------------------------------------------------------------------------
export interface TabFilterDeps {
  doc: DocLike;
  store: Store;
  clock: Pick<HostPort['clock'], 'now'>;
  view: BusinessView;
  /** The tab's name for the save dialog's help line (`Orders`). */
  tab: string;
  /** The `.as` root the dialogs become children of, and the child they go before (the live region). */
  root(): any;
  before(): any;
  announce(text: string): void;
  isDead(): boolean;
  /** The filter changed: draw the tab again. */
  changed(): void;
}
export interface TabFilter {
  readonly ui: TabFilterUi;
  /** Reads the kept filter once; later calls wait for the same read. */
  load(): Promise<void>;
  /** The characters the host lists now and the time basis: a removed owner leaves the filter, the date fields follow the basis. `scope` (the ids the tab reads): when it changes between reads, the next count is announced. */
  sync(owners: readonly { id: number; name: string }[], time: TimeOpts, scope?: readonly number[], corps?: readonly { id: number; name: string }[]): void;
  /** The lines that pass the filter, or null when it holds no entry that is on. Draws the chips. */
  pass<L extends object>(lines: readonly L[], row: (l: L) => FilterRow): ReadonlySet<L> | null;
  /** True while a dialog or the Load menu of this filter is open. */
  isBusy(): boolean;
  /** Closes the topmost dialog or menu of this filter (Esc from outside it); true when one was open. */
  closeDialog(): boolean;
  stop(): void;
}

const isPattern = (e: FilterEntry): boolean => e.cond.type === 'text' && e.cond.op === 'matches' && e.off !== true;
/** Every active `matches pattern` entry turned off (a pattern the cap stopped, or the engine refused). */
function patternsOff(s: FilterSpec): FilterSpec {
  const off = (es: FilterEntry[]): FilterEntry[] => es.map((e) => (isPattern(e) ? { ...e, off: true } : e));
  return s.anyOf ? { all: off(s.all), anyOf: off(s.anyOf) } : { all: off(s.all) };
}

export function createTabFilter(d: TabFilterDeps): TabFilter {
  const { doc, store, view } = d;
  const key = filterKey(view);
  const live = liveFilterRef(view);
  const fields = businessFields(view);
  let spec: FilterSpec = { all: [] }, lastSaved = '';
  let listed = new Set<number>();
  /** The characters only: the owner_ref rows a filter writes (a corporation id of the `Corp: <name>` choices stays in memory). */
  let persistable = new Set<number>();
  let owners: { id: number; name: string }[] = [];
  let time: TimeOpts = { basis: 'local', now: 0, timeZone: 'UTC' };
  let saved: Pick<SavedFilter, 'id' | 'name'>[] = [];
  let loaded: { name: string; key: string } | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  let loading: Promise<void> | null = null;
  let announceNext = false, lastCount = '', scopeKey: string | null = null;
  let dead = false;
  let menu: SavedMenu | null = null, saveDlg: Dialog | null = null, confirmDlg: Dialog | null = null, entryDlg: EntryDialog | null = null;
  /** The lines of the last `pass`, as filter rows (made when a filter first needs them), to check an entry before it is kept. */
  let current: { lines: readonly object[]; row: (l: any) => FilterRow; rows: FilterRow[] | null } | null = null;

  const countEl: any = el(doc, 'span', { class: 'as-count' });
  const bar: FilterBar = createFilterBar(doc, {
    count: countEl,
    labels: {
      col: (c) => (c === null ? S08.anyColumn : (fields.find((f) => f.id === c)?.label ?? c)),
      place: () => '',
      date: (ms) => formatDateValue(ms, time.basis, time.timeZone),
    },
    onAdd: () => openEntry(null), onAddAny: () => openEntry(null, true), onClear: () => clearFilters(), onEdit: (ref) => openEntry(ref), onRemove: (ref) => removeChip(ref),
    onSave: () => openSave(), onLoad: () => { void toggleLoadMenu(); },
  });

  const queue = (f: () => Promise<unknown>): Promise<void> => { const p = writes.then(f).then(() => undefined, () => undefined); writes = p; return p; };
  const listedRefs = (refs: readonly OwnerRefRow[]): OwnerRefRow[] => refs.filter((r) => persistable.has(r.ownerCharId));
  const anyDialogOpen = (): boolean => entryDlg?.isOpen === true || menu?.isOpen === true || saveDlg?.isOpen === true || confirmDlg?.isOpen === true;

  function persist(): void {
    const k = JSON.stringify(spec);
    if (k === lastSaved) return;
    lastSaved = k;
    const s = serializeFilter(spec, live);
    void queue(() => store.write('filter.live', liveFilterStatements(key, view, s.json, listedRefs(s.refs))));
  }
  function paintBar(): void {
    if (!hasEntries(spec)) loaded = null;
    bar.setSaved(loaded?.name ?? null, loaded !== null && JSON.stringify(spec) !== loaded.key);
    bar.set(fillDateTo(spec, time.basis, time.timeZone));
  }
  /** The filter on the rows now held: ok, or the sentence of the engine (a pattern it refused, a pattern that took too long). */
  function run(s: FilterSpec): FilterRun {
    if (!current) return { ok: true, rows: [] };
    current.rows ??= current.lines.map((l) => current!.row(l));
    return filterRows(fillDateTo(s, time.basis, time.timeZone), current.rows, { now: time.now });
  }
  /** Asks for this filter; null once it is kept and drawn, or the sentence to show when the engine refuses it (the old filter stays). */
  function trySpec(next: FilterSpec): string | null {
    const kept = keepOwners(next, listed);
    const r = run(kept);
    if (!r.ok) return r.text;
    spec = kept;
    announceNext = true;
    paintBar();
    persist();
    d.changed();
    return null;
  }

  // ---- reading what was kept
  async function readKept(): Promise<void> {
    try {
      const r = await store.all({ name: 'filter.live.load', sql: 'SELECT value FROM ui_state WHERE key = ?1', params: [key] });
      if (r.rows.length > 0) {
        const got = parseStored(r.rows[0]![0], live, await refsOf(store, live));
        spec = got.spec;
        lastSaved = JSON.stringify(got.spec); // read back as it was kept: nothing to write until it changes
        if (got.lost > 0) d.announce(S11.removed(got.lost).trim()); // an owner the kept filter lost (a removed character, or a corporation: never stored) is said, not dropped silently
      }
    } catch { /* no filter */ }
    try { saved = (await listSavedFilters(store, view)).map((f) => ({ id: f.id, name: f.name })); } catch { /* none */ }
  }

  // ---- saved filters
  const savedRefOk = (f: SavedFilter, rows: readonly OwnerRefRow[]): StoredFilter => parseStored(f.spec, savedFilterRef(f.id), rows);
  async function readSaved(): Promise<SavedFilter[]> {
    const list = await listSavedFilters(store, view);
    if (!dead) saved = list.map((f) => ({ id: f.id, name: f.name }));
    return list;
  }
  async function toggleLoadMenu(): Promise<void> {
    if (menu?.isOpen) { menu.close(); return; }
    let list: SavedFilter[], rows: OwnerRefRow[];
    try { [list, rows] = await Promise.all([readSaved(), savedFilterRefs(store)]); } catch { return; }
    if (dead || menu?.isOpen || anyDialogOpen()) return;
    menu = openSavedMenu(doc, {
      host: d.root(), before: d.before(), anchor: bar.loadButton,
      entries: list.map((f) => ({ id: f.id, name: f.name, lost: savedRefOk(f, rows).lost })),
      onLoad: (id, add) => { const f = list.find((x) => x.id === id); if (f) void loadSaved(f, add); },
      onRename: (id) => { const f = list.find((x) => x.id === id); if (f) openRename(f); },
      onDelete: (id) => { const f = list.find((x) => x.id === id); if (f) askDelete(f); },
      onClose: () => { menu = null; bar.setLoadOpen(false); },
    });
    bar.setLoadOpen(true);
  }
  async function loadSaved(f: SavedFilter, add: boolean): Promise<void> {
    let got: StoredFilter;
    try { got = savedRefOk(f, await refsOf(store, savedFilterRef(f.id))); } catch { return; }
    if (dead || got.refused) return;
    const next = add ? addSavedFilter(spec, got.spec) : got.spec;
    if (next === null) return;
    const before = loaded;
    loaded = { name: f.name, key: JSON.stringify(keepOwners(next, listed)) };
    const err = trySpec(next);
    if (err !== null) { loaded = before; paintBar(); d.announce(err); } // the old filter is back, with its own name
  }
  function openSave(): void {
    if (anyDialogOpen() || !hasEntries(spec)) return;
    const what = keepOwners(spec, listed);
    let savedNow = false;
    saveDlg = openSaveFilter(doc, {
      host: d.root(), before: d.before(), tab: d.tab, returnFocus: bar.saveButton,
      taken: (name) => saved.some((f) => f.name === name),
      onSave: (name) => {
        saved = [...saved.filter((f) => f.name !== name), { id: -1, name }];
        loaded = { name, key: JSON.stringify(what) };
        savedNow = true;
        void queue(async () => {
          const old = (await listSavedFilters(store, view)).find((f) => f.name === name);
          const id = old?.id ?? await nextSavedFilterId(store);
          const s = serializeFilter(what, savedFilterRef(id));
          await store.write('filter.save', saveFilterStatements(view, id, name, s.json, listedRefs(s.refs), d.clock.now()));
        }).then(() => readSaved()).catch(() => undefined);
      },
      onClose: () => { saveDlg = null; if (savedNow && !dead) { paintBar(); bar.saveButton?.focus(); } },
    });
  }
  function openRename(f: SavedFilter): void {
    if (dead || anyDialogOpen()) return;
    saveDlg = openSaveFilter(doc, {
      host: d.root(), before: d.before(), tab: d.tab, name: f.name, returnFocus: bar.loadButton,
      taken: (name) => saved.some((x) => x.name === name && x.id !== f.id),
      onSave: (name) => {
        if (name === f.name) return;
        saved = [...saved.filter((x) => x.name !== name && x.id !== f.id), { id: f.id, name }];
        if (loaded?.name === f.name) { loaded = { ...loaded, name }; paintBar(); }
        else if (loaded?.name === name) { loaded = null; paintBar(); }
        void queue(async () => {
          const other = (await listSavedFilters(store, view)).find((x) => x.name === name && x.id !== f.id);
          await store.write('filter.rename', renameFilterStatements(f.id, name, d.clock.now(), other?.id));
        }).then(() => readSaved()).catch(() => undefined);
      },
      onClose: () => { saveDlg = null; },
    });
  }
  function askDelete(f: SavedFilter): void {
    if (dead || anyDialogOpen()) return;
    confirmDlg = openConfirm(doc, {
      host: d.root(), before: d.before(), text: S11.confirmDelete(f.name), ok: S11.delete, returnFocus: bar.loadButton,
      onOk: () => {
        saved = saved.filter((x) => x.id !== f.id);
        if (loaded?.name === f.name) { loaded = null; paintBar(); }
        void queue(() => store.write('filter.delete', deleteFilterStatements(f.id))).then(() => readSaved()).catch(() => undefined);
      },
      onClose: () => { confirmDlg = null; },
    });
  }

  // ---- the entry dialog
  function openEntry(ref: EntryRef | null, toAny = false): void {
    if (dead || anyDialogOpen()) return;
    const entry = ref ? entryAt(spec, ref) : null;
    if (ref && entry === null) return;
    const target: EntryRef = ref ?? { group: toAny ? 'any' : 'all', index: -1 };
    const settled = (next: FilterSpec, focus: EntryRef): string | null => {
      const err = trySpec(next);
      if (err === null && !dead) bar.focusChip(focus);
      return err;
    };
    const say = (err: string | null): void => { if (err !== null && !dead) d.announce(err); };
    entryDlg = openFilterEntry(doc, {
      host: d.root(), before: d.before(), fields, owners: [...owners].sort((a, b) => a.name.localeCompare(b.name)), resolvePlace: () => null, placeText: () => '', entry,
      anyOf: target.group === 'any', date: { basis: time.basis, timeZone: time.timeZone },
      onApply: (e) => settled(putEntry(spec, target, e), target.index < 0 ? { group: target.group, index: (target.group === 'all' ? spec.all : spec.anyOf ?? []).length } : target),
      onRemove: () => { say(settled(dropEntry(spec, target), { group: target.group, index: Math.max(0, target.index - 1) })); },
      onDuplicate: () => { say(settled(copyEntry(spec, target), { group: target.group, index: target.index + 1 })); },
      onToggle: () => { say(settled(flipEntry(spec, target), target)); },
      onClose: () => { entryDlg = null; queueMicrotask(() => { if (!dead && !entryDlg?.isOpen && keepOwners(spec, listed) !== spec) trySpec(spec); }); },
    });
  }
  /** A chip goes off at once, without the dialog. Focus stays on the chip before it, else on + Filter. */
  function removeChip(ref: EntryRef): void {
    if (dead || anyDialogOpen()) return;
    const err = trySpec(ref.group === 'any' ? dropGroup(spec, 'any') : dropEntry(spec, ref));
    if (err !== null) { d.announce(err); return; }
    bar.focusChip({ group: ref.group, index: Math.max(0, ref.index - 1) });
  }
  function clearFilters(): void {
    loaded = null;
    trySpec({ all: [] });
    if (!dead) bar.focusChip();
  }

  const ui: TabFilterUi = {
    viewbar: bar.viewbar, filters: bar.filters,
    get hasFilters() { return bar.hasFilters; },
    get activeCount() { return activeCount(spec); },
    setLead: (node) => bar.setLead(node),
    setPrefs: (node) => bar.setPrefs(node),
    clearFilters,
    setCount(shown, total, always = false) {
      clear(countEl);
      const [one, many] = S09_BIZ.noun[view];
      if (!hasEntries(spec)) {
        lastCount = ''; announceNext = false;
        // a tab that always shows its count (Blueprints): `<b>236</b> blueprints`
        if (always) { countEl.appendChild(el(doc, 'b', {}, [fmtInt(total)])); countEl.appendChild(doc.createTextNode(` ${total === 1 ? one : many}`)); }
        return;
      }
      const tail = ` of ${fmtInt(total)} ${total === 1 ? one : many}`;
      countEl.appendChild(el(doc, 'b', {}, [fmtInt(shown)]));
      countEl.appendChild(doc.createTextNode(tail));
      const text = `${fmtInt(shown)}${tail}`;
      if (announceNext && text !== lastCount) d.announce(text);
      announceNext = false;
      lastCount = text;
    },
  };

  return {
    ui,
    load: () => (loading ??= readKept().then(() => { paintBar(); })),
    sync(list, t, scope, corps = []) {
      if (scope !== undefined) { const k = scope.join(','); if (scopeKey !== null && k !== scopeKey) announceNext = true; scopeKey = k; }
      owners = [...list, ...corps];
      persistable = new Set(list.map((o) => o.id));
      listed = new Set([...persistable, ...corps.map((o) => o.id)]);
      time = t;
      // a character the host no longer lists leaves the filter on screen and in owner_ref; under an open entry dialog its target is an index into `spec` (its close prunes)
      if (!entryDlg?.isOpen) { const kept = keepOwners(spec, listed); if (kept !== spec) { spec = kept; persist(); } }
    },
    pass<L extends object>(lines: readonly L[], row: (l: L) => FilterRow): ReadonlySet<L> | null {
      current = { lines, row, rows: null };
      paintBar();
      if (activeCount(spec) === 0) return null;
      let r = run(spec);
      if (!r.ok) {
        // a pattern the engine refuses or stops now (rows arrived since): the patterns go off, the sentence is announced, the rest of the filter holds
        d.announce(r.text);
        spec = patternsOff(spec);
        persist();
        paintBar();
        r = run(spec);
      }
      const rows = r.ok ? r.rows : [];
      return new Set(rows.map((i) => lines[i]!));
    },
    isBusy: anyDialogOpen,
    closeDialog() {
      const top = confirmDlg?.isOpen ? confirmDlg : saveDlg?.isOpen ? saveDlg : entryDlg?.isOpen ? entryDlg : menu?.isOpen ? menu : null;
      if (top === null) return false;
      top.close();
      return true;
    },
    stop() { dead = true; menu?.close(); saveDlg?.close(); confirmDlg?.close(); entryDlg?.close(); },
  };
}
