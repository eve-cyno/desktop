// The Stockpiles tab's page: it reads the stockpiles and the quantities from the store, counts them (logic/stockpile.ts, logic/shopping.ts)
// and shows them with view/stockpiles.ts. The view holds no counting rule; this page holds the owners, the places and the writes.
//
//   show()     the tab opened: mounts the root in the shell's panel and reads
//   read       owners: the characters the host lists now, narrowed to the stockpile's own list (`owner_ref` rows `stockpile:<id>`, an empty list is every
//              character). A character the host no longer lists is in no Have, no shopping list, no CSV: a read starts from `characters.list()` every time and
//              `refresh()` (the removal guard hid one) reads at once; until that read is drawn nothing exports.
//   removed    `stockpile-n:<id>` is the member count when the stockpile was saved; the refs that are left and still listed are the members now. The difference is
//              `(m removed)`. A stockpile whose members are all gone counts every character, says so once in the status line (the same pattern as the scope fallback,
//              "Removed characters" on the board) and counts every character and says so once per session; nothing is written (a short `characters.list()` must not turn the user's choice into `All`; the removal guard's delete does the cleanup).
//   triggers   `run-end` of `assets`, `orders` and `jobs` (ok), `refresh()`, a write of this page; a burst is one read (STOCKPILES_DEBOUNCE_MS)
//   hide()     another tab opened
//   editor     + New stockpile and Edit stockpile open the editor (view/stockpile-editor.ts); Save writes stockpileSave. Members: every ticked character gives no refs (a
//              character that appears later counts too); an empty tick is refused by the editor. The places picker searches the NPC stations, the structures the listed
//              characters know (`ok` rows with a name), the systems and the regions (logic/placesearch.ts).
//   add item   + Add item (this pane) and `addToStockpile(type)` (item details, the Items row menu) open the add dialog; stockpileTargetSet writes (an item in the
//              stockpile already gets the new target). `hooks` override the three entry points (tests).
import type { CharactersPort, Clock } from '../ports.js';
import type { Store } from '../store/store.js';
import { uiValues } from '../store/ownerref.js';
import type { EventBus } from '../sync/events.js';
import type { Shell } from '../view/shell.js';
import { el, type DocLike } from '../view/dom.js';
import { createStockpilesView, type AlsoCount, type StockLine, type StockpilesModel, type StockpilesView } from '../view/stockpiles.js';
import { countedHave, rootSet, stockRow, type PlaceRef, type PlaceWorld, type StockpileDef } from '../logic/stockpile.js';
import { shoppingList } from '../logic/shopping.js';
import {
  buyQtyQuery, defOfRow, haveQuery, jobQtyQuery, sellQtyQuery, stockpileCountsQuery, stockpileDelete, stockpileItemsQuery, stockpileMembersQuery, stockpileSave,
  stockpileTargetSet, stockpilesQuery,
} from '../store/queries-stockpile.js';
import type { NamedQuery } from '../store/queries.js';
import { loadStructureRows } from '../sync/structures-run.js';
import { S06, S34, S34_ED, LIST_TEXT } from '../strings.js';
import { openConfirm, type Dialog } from '../view/savedfilters.js';
import { openAddItem, openStockpileEditor, type EditorValue } from '../view/stockpile-editor.js';
import { picVariant } from '../logic/pictures.js';
import { buildPlaceIndex, searchTypes } from '../logic/placesearch.js';
import { copyInGesture, type CopyDocLike } from './page-copy.js';
import { writeClipboard } from './list-copy.js';
import { placeLabels } from './business-page.js';
import { packTables, type Packs } from './list-feed.js';
import { arraySource, STOCKPILE_CSV_HEADER, stockpileCsvRow, type CopyLine, type ExportView } from './export.js';

export const STOCKPILES_DEBOUNCE_MS = 150;
/** The kinds of run whose end (ok) makes the tab read again: holdings, the sell and buy orders and the industry jobs. */
const KINDS: ReadonlySet<string> = new Set(['assets', 'orders', 'jobs']);

export interface StockpilesHooks {
  /** `+ New stockpile` (the editor). */
  onNew?(): void;
  /** `Edit stockpile`. */
  onEdit?(id: number): void;
  /** `+ Add item` (the type search). */
  onAddItem?(id: number): void;
}
export interface StockpilesPageDeps {
  store: Pick<Store, 'all' | 'write'>;
  bus: Pick<EventBus, 'on'>;
  shell: Pick<Shell, 'main' | 'root' | 'announcer'>;
  doc: DocLike & CopyDocLike;
  characters: CharactersPort;
  clock: Clock;
  /** The page's shared pack loader; null (or a failed load) leaves `Unknown type <id>` and `Unknown place <id>`. */
  packs(): Promise<Packs | null>;
  /** The status line of the shell: a text or a `.as-sline` node, gone after `ms` (the default of the caller). */
  say(line: string | object | null, ms?: number): void;
  /** The in-pane Export CSV: the same export as Export > This view (the caller owns the stream and its status line). */
  exportCsv(): void;
  hooks?: StockpilesHooks;
}
export interface StockpilesPage {
  show(): void;
  hide(): void;
  /** Reads again while the tab is shown (the removal guard hid a character). */
  refresh(): void;
  /** What the Export menu offers on this tab; null before the first read after a show or a refresh is drawn. */
  exportView(): ExportView | null;
  /** An export is running (the caller's): the in-pane Export CSV is disabled until it ends. */
  setExporting(on: boolean): void;
  /** Opens the add-item dialog for one item from another tab (item details, the Items row menu): the stockpile is chosen in the dialog. */
  addToStockpile(type: { id: number; name: string }, returnFocus?: unknown): void;
  /** The delete question, the editor or the add-item dialog is open, or one is being opened (its reads are not done). */
  isDialogOpen(): boolean;
  /** Esc from outside the dialog: closes the one that is open; true when there was one. */
  closeDialog(): boolean;
  stop(): void;
}

const refsQuery = (): NamedQuery => ({
  name: 'stockpile.refs', keyset: ['ref', 'owner_char_id'], params: [],
  sql: "SELECT ref, owner_char_id FROM owner_ref WHERE ref LIKE 'stockpile:%' AND holder_kind = 'char'",
});
const REF = /^stockpile:(\d+)$/;

/** The `ui_state` key of the open stockpile (its local id). */
export const OPEN_KEY = 'stockpiles:open';

/** How long the reads of an editor or add-item dialog may take before the opening is given up. */
export const OPEN_MS = 10_000;

export function createStockpilesPage(d: StockpilesPageDeps): StockpilesPage {
  const { store, shell, doc, clock } = d;
  /** Every line this page says, noted, so leave() can tell whether the line shown is still the lost-characters one. */
  const say = (line: string | object | null, ms?: number): void => { lineNow = line; d.say(line, ms); };
  let active = false, dead = false, fresh = false;
  /** An editor or add-item dialog has started to open and awaits its reads: a second request waits, and the shell's gate already holds. */
  let opening = false;
  /** Counts the opening attempts: Esc, a tab change or a newer attempt makes a read that never settles stale, so it opens nothing and cannot hold the gate. */
  let openSeq = 0;
  let gen = 0;
  let timer: unknown = null;
  let selected: number | null = null;
  let openRead = false;
  /** Writes the open stockpile's id (the user's choice only; the default is not written). */
  function keepOpen(id: number): void {
    void store.write('stockpiles.open', [{ sql: 'INSERT INTO ui_state (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', params: [OPEN_KEY, String(id)] }]).catch(() => undefined);
  }
  let dialog: Dialog | null = null;
  let lostShown = false;
  /** The lost-characters line this page put in the status line (leave() clears the line only while it is still ours). */
  let lostLine: object | null = null;
  let lineNow: string | object | null = null;
  /** Stockpiles the lost-characters line was said for (once each, this session; the save below makes it once for good). */
  const noted = new Set<number>();
  /** Set while the Export menu's copy runs: where the table's copy hands its result. */
  let menuCopied: ((line: CopyLine) => void) | null = null;

  const view: StockpilesView = createStockpilesView(doc, {
    onSelect(id) { selected = id; keepOpen(id); request(0); },
    onNew() { if (d.hooks?.onNew) d.hooks.onNew(); else void openEditor(null).catch(() => undefined); },
    onEdit() { if (selected === null) return; if (d.hooks?.onEdit) d.hooks.onEdit(selected); else void openEditor(selected).catch(() => undefined); },
    onAddItem() { if (selected === null) return; if (d.hooks?.onAddItem) d.hooks.onAddItem(selected); else void openAdd({ stockpileId: selected, type: null }).catch(() => undefined); },
    onDelete: askDelete,
    onCopyList: copyList,
    onExportCsv() { d.exportCsv(); },
    onTarget(typeId, target) {
      const id = selected;
      if (id === null) return;
      const b = stockpileTargetSet(id, typeId, target);
      void store.write(b.name, b.statements).then(() => request(0), () => request(0));
    },
    onTargetMessage(text) {
      if (text === null) say(null);
      else say(el(doc, 'p', { class: 'as-sline', 'data-tone': 'bad' }, [text]), 60_000);
    },
    onCopy(text, rows) {
      if (!fresh) return; // Ctrl+C before the first draw after a show or refresh: the lines on screen may hold an owner the host no longer lists
      const onCopied = menuCopied;
      void writeClipboard(text).then((ok) => {
        if (dead) return;
        if (ok && onCopied) onCopied({ kind: 'copied', rows });
        else shell.announcer.polite(ok ? LIST_TEXT.copied(rows) : LIST_TEXT.copyFailed);
      });
    },
    announce: (t) => shell.announcer.polite(t),
  });

  /** Copy shopping list: runs inside the click (the clipboard needs the gesture). */
  function copyList(): void {
    if (!fresh) return; // 6.8: between a refresh and the redraw the lines on screen may hold a character the host no longer lists
    const lines = view.shownLines();
    const name = new Map(lines.map((l) => [l.typeId, l.name]));
    const { text, lines: n } = shoppingList(lines, (id) => name.get(id) ?? S06.cell.unknownType(id));
    if (n === 0) return;
    say(copyInGesture(doc, text) ? S34.copied(n) : LIST_TEXT.copyFailed);
  }
  function askDelete(): void {
    const id = selected;
    const name = lastModel?.stockpiles.find((s) => s.id === id)?.name;
    if (id === null || name === undefined || opening || dialog?.isOpen) return;
    dialog = openConfirm(doc, {
      host: shell.root, before: shell.announcer.region, text: S34.confirm(name), ok: S34.confirmOk,
      onOk() {
        const b = stockpileDelete(id);
        if (selected === id) selected = null;
        void store.write(b.name, b.statements).then(() => request(0), () => request(0));
      },
      onClose() { dialog = null; },
    });
  }

  let lastModel: StockpilesModel | null = null;

  /**
   * The reads of an opening that never settle must not hold the gate for good: after OPEN_MS the opening is dropped, so a stale read opens nothing, and the page says
   * its own line, `S34_ED.openFailed`, for the editor and the add-item dialog alike. Returns the timer, which the opening clears when it ends.
   */
  function giveUpAfter(mine: number, line: string): unknown {
    return clock.setTimeout(() => { if (mine !== openSeq || !opening || dead) return; openSeq++; opening = false; say(line, 10_000); }, OPEN_MS);
  }

  /** The editor: `id` null makes a new stockpile. Reads the stockpiles, the characters and the packs again, so it is right after a removal or a sync. */
  async function openEditor(id: number | null): Promise<void> {
    if (dead || opening || dialog?.isOpen) return;
    const mine = ++openSeq;
    opening = true;
    const giveUp = giveUpAfter(mine, S34_ED.openFailed);
    try { await openEditorNow(id, () => dead || !active || mine !== openSeq); } finally { clock.clearTimeout(giveUp); if (mine === openSeq) opening = false; }
  }
  async function openEditorNow(id: number | null, stale: () => boolean): Promise<void> {
    const [defRows, chars, packs] = await Promise.all([store.all(stockpilesQuery()), d.characters.list(), d.packs().catch(() => null)]);
    if (stale()) return;
    const defs = defRows.rows.map(defOfRow);
    const def = id === null ? null : defs.find((s) => s.id === id) ?? null;
    if (id !== null && def === null) return;
    const listedSet = new Set(chars.map((c) => c.id));
    const structures: Array<{ id: number; name: string }> = [];
    for (const r of await loadStructureRows(store)) if (r.state === 'ok' && r.name !== null && r.name !== '' && listedSet.has(r.ownerCharId)) structures.push({ id: r.structureId, name: r.name });
    const index = buildPlaceIndex(packs, structures);
    let initial = null;
    let unlisted: number[] = []; // refs of characters the host does not list now: an edit keeps them (a short list is no removal)
    if (def !== null) {
      const stored = (await store.all(stockpileMembersQuery(def.id))).rows.map((r) => Number(r[0]));
      const saved = stored.filter((c) => listedSet.has(c));
      unlisted = stored.filter((c) => !listedSet.has(c));
      const labels = await placeNames(def.places, packs, saved.length > 0 ? saved : chars.map((c) => c.id));
      initial = {
        name: def.name, places: def.places.map((p, i) => ({ ...p, name: labels[i]! })), members: saved.length > 0 ? saved : null,
        multiplier: def.multiplier, nearPct: def.nearPct, countJobs: def.countJobs, countSell: def.countSell, countBuy: def.countBuy,
      };
    }
    if (stale()) return;
    const back = (doc as { activeElement?: unknown }).activeElement ?? null;
    dialog = openStockpileEditor(doc, {
      host: shell.root, before: shell.announcer.region, initial, characters: chars, returnFocus: back,
      takenNames: () => defs.filter((s) => s.id !== id).map((s) => s.name),
      searchPlaces: (q) => index.search(q),
      async onSave(v: EditorValue) {
        const sid = id ?? defs.reduce((m, s) => Math.max(m, s.id), 0) + 1;
        const members = unlisted.length === 0 ? v.members : [...new Set([...(v.members ?? chars.map((c) => c.id)), ...unlisted])];
        // a new stockpile is an INSERT only: an id taken meanwhile fails the write instead of overwriting the other stockpile
        const b = stockpileSave({ id: sid, name: v.name, multiplier: v.multiplier, nearPct: v.nearPct, places: v.places, countJobs: v.countJobs, countSell: v.countSell, countBuy: v.countBuy }, members, clock.now(), id === null);
        await store.write(b.name, b.statements);
        noted.delete(sid);
        selected = sid;
        keepOpen(sid);
        request(0);
      },
      onClose: () => { dialog = null; },
    });
  }

  /** The add-item dialog: `stockpileId` fixed by the pane's button, `type` fixed by details and the Items row menu. */
  async function openAdd(o: { stockpileId: number | null; type: { id: number; name: string } | null; returnFocus?: unknown }): Promise<void> {
    if (dead || opening || dialog?.isOpen) return;
    const mine = ++openSeq;
    opening = true;
    const giveUp = giveUpAfter(mine, S34_ED.openFailed);
    try { await openAddNow(o, () => dead || mine !== openSeq); } finally { clock.clearTimeout(giveUp); if (mine === openSeq) opening = false; }
  }
  async function openAddNow(o: { stockpileId: number | null; type: { id: number; name: string } | null; returnFocus?: unknown }, stale: () => boolean): Promise<void> {
    const [defRows, packs] = await Promise.all([store.all(stockpilesQuery()), d.packs().catch(() => null)]);
    if (stale()) return;
    const defs = defRows.rows.map(defOfRow).sort((a, b) => a.name.localeCompare(b.name));
    dialog = openAddItem(doc, {
      host: shell.root, before: shell.announcer.region, stockpiles: defs.map((s) => ({ id: s.id, name: s.name })), stockpileId: o.stockpileId, type: o.type,
      ...(o.returnFocus !== undefined ? { returnFocus: o.returnFocus } : {}),
      searchTypes: (q) => (packs ? searchTypes(packs.types, q) : []),
      async onAdd(sid, typeId, target) {
        const b = stockpileTargetSet(sid, typeId, target);
        const changes = await store.write(b.name, b.statements);
        if (changes[0] !== 1) throw new Error('stockpile.target: the stockpile is gone'); // nothing was written: no success line, the dialog says so
        const sp = defs.find((s) => s.id === sid);
        say(S34_ED.added(packs?.types.typeName(typeId) ?? S06.cell.unknownType(typeId), sp?.name ?? ''), 10_000);
        request(0);
      },
      onClose: () => { dialog = null; },
    });
  }

  async function read(): Promise<void> {
    if (!active || dead) return;
    const mine = ++gen;
    const chars = await d.characters.list();
    const listed = chars.map((c) => c.id);
    const listedSet = new Set(listed);
    const [defRows, countRows, refRows] = await Promise.all([store.all(stockpilesQuery()), store.all(stockpileCountsQuery()), store.all(refsQuery())]);
    if (mine !== gen || !active || dead) return;
    const defs = defRows.rows.map(defOfRow);
    const counts = new Map<number, number>();
    for (const r of countRows.rows) { const m = /^stockpile-n:(\d+)$/.exec(String(r[0])); if (m) counts.set(Number(m[1]), Number(r[1])); }
    const refs = new Map<number, number[]>();
    for (const r of refRows.rows) { const m = REF.exec(String(r[0])); if (m) (refs.get(Number(m[1])) ?? refs.set(Number(m[1]), []).get(Number(m[1]))!).push(Number(r[1])); }

    // members now, per stockpile; a stockpile whose members are all gone counts every character (and says so once)
    const info = new Map<number, { owners: number[]; characters: { all: true } | { all: false; n: number; removed: number } }>();
    for (const s of defs) {
      const saved = refs.get(s.id) ?? [];
      const n = counts.get(s.id) ?? saved.length;
      const members = saved.filter((c) => listedSet.has(c));
      if (n === 0 && saved.length === 0) info.set(s.id, { owners: listed, characters: { all: true } });
      else if (members.length === 0 && listed.length > 0) {
        info.set(s.id, { owners: listed, characters: { all: true } });
        if (!noted.has(s.id)) {
          noted.add(s.id);
          lostShown = true;
          lostLine = el(doc, 'p', { class: 'as-sline', 'data-tone': 'warn' }, [S34.noCharacters(s.name)]);
          say(lostLine, 30_000);
          // nothing is written: one short characters.list() must not turn the user's choice into "All characters" for good (the removal guard's delete owns the cleanup)
        }
      } else info.set(s.id, { owners: members, characters: { all: false, n: members.length, removed: Math.max(0, n - members.length) } });
    }

    if (!openRead) { // the stockpile that was open last time (`ui_state` key `stockpiles:open`, its id only), read once; a stockpile that is gone falls back to the first
      const m = await uiValues(store as Store, [OPEN_KEY]).catch(() => new Map<string, string>());
      if (mine !== gen || !active || dead) return;
      openRead = true;
      const v = Number(m.get(OPEN_KEY));
      if (selected === null && Number.isInteger(v)) selected = v;
    }
    if (selected === null || !defs.some((s) => s.id === selected)) selected = defs[0]?.id ?? null;
    const def = defs.find((s) => s.id === selected) ?? null;
    let summary: StockpilesModel['summary'] = null;
    let lines: StockLine[] = [];
    if (def !== null) {
      const inf = info.get(def.id)!;
      const packs = await d.packs().catch(() => null);
      const items = (await store.all(stockpileItemsQuery(def.id))).rows.map((r) => ({ typeId: Number(r[0]), target: Number(r[1]) }));
      const roots = def.places.length === 0 ? null : rootSet(def.places, await worldOf(packs, listedSet));
      const typeIds = items.map((i) => i.typeId);
      const sum = async (q: (o: readonly number[], t: readonly number[], r: readonly number[] | null) => NamedQuery, on: boolean): Promise<Map<number, number>> => {
        if (!on || typeIds.length === 0 || inf.owners.length === 0) return new Map();
        return new Map((await store.all(q(inf.owners, typeIds, roots))).rows.map((r) => [Number(r[0]), Number(r[1])]));
      };
      const [base, jobs, sell, buy] = await Promise.all([sum(haveQuery, true), sum((o, t, r) => jobQtyQuery(o, t, r, packs?.types.manufacturingFor(t) ?? {}), def.countJobs), sum(sellQtyQuery, def.countSell), sum(buyQtyQuery, def.countBuy)]);
      lines = items.map((i) => {
        const have = countedHave(def, { base: base.get(i.typeId) ?? 0, jobs: jobs.get(i.typeId) ?? 0, sell: sell.get(i.typeId) ?? 0, buy: buy.get(i.typeId) ?? 0 });
        return { ...stockRow(i.target, have, def, i.typeId), name: packs?.types.typeName(i.typeId) ?? S06.cell.unknownType(i.typeId), variant: picVariant(packs?.types.type(i.typeId)?.category) };
      });
      lines.sort((x, y) => x.name.localeCompare(y.name) || x.typeId - y.typeId); // equal keys keep this order in the table
      summary = {
        places: await placeNames(def.places, packs, inf.owners), characters: inf.characters, multiplier: def.multiplier, nearPct: def.nearPct,
        also: ([def.countJobs && 'jobs', def.countSell && 'sell', def.countBuy && 'buy'].filter(Boolean) as AlsoCount[]),
      };
    }
    if (mine !== gen || !active || dead) return;
    lastModel = { stockpiles: defs.map((s) => ({ id: s.id, name: s.name })), selected: def?.id ?? null, summary, lines };
    view.setModel(lastModel);
    fresh = true;
  }

  /** The places, systems and regions of a stockpile as the roots it counts in need them. */
  async function worldOf(packs: Packs | null, listedSet: ReadonlySet<number>): Promise<PlaceWorld> {
    const structures = new Map<number, number[]>();
    for (const s of await loadStructureRows(store)) {
      if (s.state !== 'ok' || s.systemId === null || !listedSet.has(s.ownerCharId)) continue;
      (structures.get(s.systemId) ?? structures.set(s.systemId, []).get(s.systemId)!).push(s.structureId);
    }
    const t = packs ? packTables(packs) : { stations: new Map<number, number[]>(), regions: new Map<number, number[]>() };
    return { stationsBySystem: t.stations, structuresBySystem: structures, systemsByRegion: t.regions };
  }
  async function placeNames(places: readonly PlaceRef[], packs: Packs | null, owners: readonly number[]): Promise<string[]> {
    const labels = await placeLabels(store, packs, places.filter((p) => p.kind === 'place').map((p) => p.id), owners);
    return places.map((p) => (p.kind === 'place' ? labels.get(p.id) : p.kind === 'system' ? packs?.universe.system(p.id)?.name : packs?.universe.regionName(p.id)) ?? S06.cell.unknownPlace(p.id));
  }

  function request(wait = STOCKPILES_DEBOUNCE_MS): void {
    if (!active || dead) return;
    if (timer !== null) clock.clearTimeout(timer);
    timer = clock.setTimeout(() => { timer = null; void read().catch(() => undefined); }, wait);
  }

  const off = d.bus.on((e) => { if (e.type === 'run-end' && e.result === 'ok' && KINDS.has(e.job.kind)) request(); });

  function exportView(): ExportView | null {
    if (!active || dead || !fresh) return null;
    // the lines and the selection are both read when the menu opens: a redraw before the pick changes neither
    const lines = view.shownLines().slice();
    const selection = view.table.selectedRanges();
    return {
      canView: lines.length > 0,
      selected: view.table.selectedCount(),
      copy(onCopied) { menuCopied = onCopied; try { view.table.copySelected(); } finally { menuCopied = null; } },
      source(selectedOnly) {
        const ranges = selectedOnly ? selection : lines.length > 0 ? [[0, lines.length - 1] as const] : [];
        return arraySource('stockpiles', STOCKPILE_CSV_HEADER, ranges.flatMap(([lo, hi]) => lines.slice(lo, hi + 1).map(stockpileCsvRow)));
      },
    };
  }

  /** Drops an opening whose reads have not come back. */
  function dropOpening(): boolean { if (!opening) return false; openSeq++; opening = false; return true; }

  function leave(): void {
    dropOpening();
    active = false; gen++; fresh = false;
    if (timer !== null) { clock.clearTimeout(timer); timer = null; }
    if (lostShown) { lostShown = false; if (lineNow === lostLine) d.say(null); lostLine = null; }
    else if (lineNow !== null) d.say(null); // a result line (copied, added, target error) belongs to this tab: it leaves with it
    lineNow = null;
  }

  return {
    show() {
      if (dead) return;
      active = true; fresh = false;
      view.detach();
      (shell.main as { appendChild(n: unknown): unknown }).appendChild(view.root);
      if (lastModel !== null) view.setModel(lastModel);
      request(0);
    },
    hide() { dialog?.close(); leave(); },
    refresh() { fresh = false; gen++; request(0); },
    exportView,
    setExporting: (on) => view.setExporting(on),
    addToStockpile(type, returnFocus) { void openAdd({ stockpileId: null, type, returnFocus }).catch(() => undefined); },
    isDialogOpen: () => opening || dialog?.isOpen === true,
    closeDialog() { if (dropOpening()) return true; if (dialog?.isOpen !== true) return false; dialog.close(); return true; },
    stop() { dead = true; dialog?.close(); leave(); off(); view.stop(); },
  };
}
