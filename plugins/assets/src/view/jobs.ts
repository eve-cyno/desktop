// The Jobs tab: the industry jobs of the characters in scope in a page-side table (view/table.ts), a
// `Show finished` toggle (off: active and ready jobs; on: all six statuses) and the 90-day note. The view owns the toggle and the sort; the page gives it the rows
// and the time basis. Read-only. A job's Ends: `in 3 h 12 min` (active), `ready since <time>` (ready), the finish time (delivered, cancelled, reverted), a dash (paused).
//
//   .as-main[role=tabpanel]
//     .as-viewbar > button.as-btn.sm[aria-pressed]     Show finished
//     .as-grid | .as-empty                              the table, or the empty text when no job passes the filter
//     .as-foot > p.as-note                              the 90-day note
import { el, icon, clear, type DocLike } from './dom.js';
import { createNoMatch } from './empty.js';
import type { TabFilterUi } from './filterbar.js';
import type { PicVariant } from '../logic/pictures.js';
import { createTable, nextSort, sortRows, dashCell, intCell, ownerCell, relCell, textCell, timeCell, tipCell, withPic, type Table, type TCell, type TCol, type TSort } from './table.js';
import { fmtIn, type TimeOpts } from '../logic/format.js';
import { S31 } from '../strings.js';

export type JobStatus = 'active' | 'ready' | 'paused' | 'delivered' | 'cancelled' | 'reverted';
/** One industry job, ready to show. A missing value is null. `status` is ESI's word; one this view does not know is shown as sent. */
export interface JobLine {
  id: number; activity: string; blueprint: string; product: string | null; runs: number | null; place: string; status: string;
  endAt: number | null; completedAt: number | null; owner: string;
  /** When the owner's data is from, for a character that needs re-authorising; null for a healthy one. */
  ownerSince: number | null;
  /** The pictures of the blueprint and of the product (type and kind of picture); absent: a quiet slot. */
  blueprintPic?: { typeId: number; variant: PicVariant }; productPic?: { typeId: number; variant: PicVariant };
}
export interface JobsModel {
  rows: readonly JobLine[]; time: TimeOpts;
  /** The lines that pass the page's filter; null or absent: no filter. */
  pass?: ReadonlySet<JobLine> | null;
}
export interface JobsHost {
  announce?(text: string): void;
  onCopy?(text: string, rows: number): void;
  onFinished?(on: boolean): void;
  /** The page's filter bar: without it the view has no filter bar. */
  filter?: TabFilterUi;
}
export interface JobsView {
  render(m: JobsModel): void;
  showFinished(): boolean;
  setShowFinished(on: boolean): void;
  /** The panel's contents were cleared by the shell (another tab opened): the next render puts the view back. */
  detach(): void;
  /** The page is torn down: the table stops watching its viewport. */
  stop(): void;
  table: Table;
  /** The rows the table shows, in its order (the CSV of This view). */
  shownLines(): readonly JobLine[];
}

type ColKey = 'activity' | 'blueprint' | 'product' | 'runs' | 'place' | 'status' | 'ends' | 'owner';
const ORDER: readonly ColKey[] = ['activity', 'blueprint', 'product', 'runs', 'place', 'status', 'ends', 'owner'];
const TRACKS: Record<ColKey, string> = {
  activity: 'minmax(100px,1.4fr)', blueprint: 'minmax(110px,1.6fr)', product: 'minmax(100px,1.4fr)', runs: '56px', place: 'minmax(110px,1.7fr)', status: '108px', ends: '168px', owner: 'minmax(70px,.9fr)',
};
const KEEP: ReadonlySet<ColKey> = new Set(['activity', 'product', 'status']);
export const JOB_COLUMNS: readonly TCol[] = ORDER.map((k) => ({ id: k, label: S31.columns[k], num: k === 'runs', keep: KEEP.has(k), icon: k === 'blueprint' || k === 'product', track: TRACKS[k] }));
/** The default sort: soonest end first, jobs without an end last. */
export const JOBS_SORT: TSort[] = [{ col: 'ends', dir: 'asc' }];

/** The tone and the icon of a status mark. */
const MARK: Readonly<Record<JobStatus, { tone: string | null; icon: string }>> = {
  ready: { tone: 'ok', icon: 'check' }, active: { tone: 'own', icon: 'clock' }, paused: { tone: 'warn', icon: 'pause' },
  delivered: { tone: null, icon: 'box' }, cancelled: { tone: null, icon: 'err' }, reverted: { tone: 'bad', icon: 'alert' },
};
const isStatus = (s: string): s is JobStatus => Object.prototype.hasOwnProperty.call(MARK, s);
const LIVE: ReadonlySet<string> = new Set(['active', 'ready']);
/** ESI keeps a job `active` until its end is delivered; one whose end has passed is Ready (the game's word). The status the table shows and a filter reads. */
export const statusNow = (j: JobLine, now: number): string => (j.status === 'active' && j.endAt !== null && j.endAt <= now ? 'ready' : j.status);

/** The moment the Ends column shows and sorts by: the end of an active or ready job, the finish of a finished one, none for a paused one. */
export function endsOf(j: JobLine): number | null {
  if (j.status === 'paused') return null;
  if (j.status === 'active' || j.status === 'ready') return j.endAt;
  return j.completedAt ?? j.endAt;
}
function valueOf(k: ColKey, j: JobLine): string | number | null {
  switch (k) {
    case 'activity': return j.activity; case 'blueprint': return j.blueprint; case 'product': return j.product; case 'runs': return j.runs; case 'place': return j.place;
    case 'status': return j.status; case 'ends': return endsOf(j); case 'owner': return j.owner;
  }
}
export const sortJobs = (rows: readonly JobLine[], keys: readonly TSort[]): JobLine[] => sortRows(rows, keys, (c, j) => valueOf(c as ColKey, j), (a, b) => a.id - b.id);

export function statusCell(doc: DocLike, status: string): TCell {
  if (!isStatus(status)) return textCell(status);
  const m = MARK[status], label = S31.status[status];
  return { text: label, fill(cell) { cell.appendChild(el(doc, 'span', { class: 'as-st', 'data-tone': m.tone }, [icon(doc, m.icon), label])); } };
}
export function cellsOf(doc: DocLike, j: JobLine, t: TimeOpts): TCell[] {
  const end = endsOf(j);
  const ends: TCell = end === null ? dashCell() : j.status === 'active' ? relCell(fmtIn(end, t.now), end, t) : j.status === 'ready' ? timeCell(end, t, { before: S31.readySince, sentence: true }) : timeCell(end, t);
  return [
    tipCell(j.activity), withPic(tipCell(j.blueprint), j.blueprintPic?.typeId, j.blueprintPic?.variant), j.product === null ? dashCell() : withPic(tipCell(j.product), j.productPic?.typeId, j.productPic?.variant), intCell(j.runs), tipCell(j.place), statusCell(doc, j.status), ends,
    ownerCell(j.owner, j.ownerSince, t),
  ];
}

export function createJobsView<D extends DocLike>(doc: D, main: any, host: JobsHost = {}): JobsView {
  let model: JobsModel | null = null;
  let finished = false;
  let sort: TSort[] = [...JOBS_SORT];
  let shown: JobLine[] = [];
  let laidOut = '';

  const table = createTable(doc, {
    onSort(col, additive) { sort = nextSort(sort, col, additive, col === 'runs' || col === 'ends'); table.setSort(sort); paintRows(); },
    onCopy: (text, rows) => host.onCopy?.(text, rows),
    announce: (t) => host.announce?.(t),
  }, { label: S31.gridLabel, columns: JOB_COLUMNS, sort });

  const toggle = el(doc, 'button', { type: 'button', class: 'as-btn sm', 'aria-pressed': 'false', onclick: () => setShowFinished(!finished, true) }, [S31.showFinished]);
  let viewbar: any;
  if (host.filter) { viewbar = host.filter.viewbar; host.filter.setLead(toggle); } else viewbar = el(doc, 'div', { class: 'as-viewbar' }, [toggle]);
  let noMatch = false;
  const empty = el(doc, 'div', { class: 'as-empty' }, [icon(doc, 'jobs'), el(doc, 'p', {}, [S31.empty])]);
  const foot = el(doc, 'div', { class: 'as-foot' }, [el(doc, 'p', { class: 'as-note' }, [S31.note])]);

  function paintRows(): void {
    const m = model;
    if (!m) return;
    // a line whose end has passed shows as Ready; `origin` maps that copy to the line the page filtered
    const origin = new Map<JobLine, JobLine>();
    const rows = m.rows.map((j) => { const st = statusNow(j, m.time.now); if (st === j.status) return j; const c = { ...j, status: st }; origin.set(c, j); return c; });
    const base = rows.filter((j) => finished || LIVE.has(j.status)), pass = m.pass ?? null;
    shown = sortJobs(pass ? base.filter((j) => pass.has(origin.get(j) ?? j)) : base, sort);
    noMatch = pass !== null && shown.length === 0 && base.length > 0;
    host.filter?.setCount(shown.length, base.length);
    table.setSort(sort);
    table.setData(shown.length, (i) => cellsOf(doc, shown[i]!, m.time));
    const chips = host.filter?.hasFilters === true;
    const kind = `${noMatch ? `n${host.filter!.activeCount}` : shown.length === 0 ? 'e' : 't'}${chips ? 'F' : ''}`;
    if (kind === laidOut) return;
    laidOut = kind;
    clear(main);
    main.appendChild(viewbar);
    if (chips) main.appendChild(host.filter!.filters);
    main.appendChild(noMatch ? createNoMatch(doc, { filters: host.filter!.activeCount, search: false, onClearFilters: () => host.filter!.clearFilters() }).root : shown.length === 0 ? empty : table.root);
    main.appendChild(foot);
  }
  function setShowFinished(on: boolean, user = false): void {
    if (on === finished && !user) return;
    finished = on;
    toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    paintRows();
    if (user) host.onFinished?.(on);
  }
  return { table, detach() { laidOut = ''; }, stop() { table.stop(); }, render(m) { model = m; paintRows(); }, showFinished: () => finished, setShowFinished: (on) => setShowFinished(on), shownLines: () => shown };
}
