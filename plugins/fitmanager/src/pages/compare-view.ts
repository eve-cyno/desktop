// The compare view: 2 to 4 picked fits side by side. The first pick is the reference; two columns get the
// delta column, three and four get inline changes and a Range column; better and worse follow the direction table in logic/compare.ts. Also the before and
// after layout (buildBeforeAfter) that the solver and the proposal preview reuse. Ported from design/board-compare-2026-11-03.html.
// Compare all (one fit across characters) has its own layout, further down. Markup through dom.ts only; fit names are untrusted text.
import type { App, CrossCompare } from '../app/app.js';
import type { EngineClient, EngineFit, Evaluation } from '../engine/types.js';
import { sourceBadge } from '../logic/badges.js';
import { badgeEl } from './flyas-view.js';
import { buildCompare, capsOf, compareHeader, statsFromEvaluation, type Change, type CompareTable, type StatKey } from '../logic/compare.js';
import { fmtIsk, fmtIskFull, formatNumber, plural } from '../logic/format.js';
import type { Prices } from '../logic/prices.js';
import type { Draft, FitBody, LibraryRow } from '../logic/model.js';
import { t, type StringId } from '../logic/strings.js';
import { MAX_COMPARE } from '../logic/tree.js';
import { append, el, replace, setAttrs, type Kid } from './dom.js';
import { setUntrusted } from './sanitize.js';

export const CLASSES: readonly string[] = [
  'fm-pane', 'fm-ed-pane', 'fm-cmp', 'fm-cmp-h', 'fm-acts', 'fm-btn', 'is-sm', 'fm-msg', 'fm-cmp-w', 'fm-cmp-t', 'fm-colh', 'fm-bdg', 'is-delta', 'is-badcol', 'is-sec',
  'fm-d', 'fm-sr-only', 'fm-ba', 'fm-hint', 'fm-diff', 'fm-meta', 'fm-flag', 'fm-tip', 'fm-face', 'fm-small',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['tooltip'], 'dir': [], 'colspan': [], 'tabindex': [], 'type': [], 'aria-label': [], 'aria-hidden': [], 'aria-busy': [], 'title': [],
  'data-tone': ['bad', 'own', 'ok', 'warn'], 'data-flag': ['est'],
  'data-dir': ['better', 'worse', 'same'],
  'data-op': ['in', 'out'],
};

/** Board wording without a spec id is in strings.ts under its proposed id; a view reads it through pt(). */
type PendingId = StringId;
const pt = (id: PendingId, p: Readonly<Record<string, string | number>> = {}): string => t(id, p);

type Section = 'resources' | 'damage' | 'tank' | 'capacitor' | 'navigation' | 'targeting' | 'price';
const SECTIONS: Section[] = ['resources', 'damage', 'tank', 'capacitor', 'navigation', 'targeting', 'price'];
const SECTION_OF: Record<StatKey, Section> = {
  cpuUsed: 'resources', pgUsed: 'resources', calibrationUsed: 'resources', droneBandwidthUsed: 'resources', droneBayUsed: 'resources', droneBandwidthCapacity: 'resources',
  droneBayCapacity: 'resources', turretsUsed: 'resources', launchersUsed: 'resources', highSlots: 'resources', midSlots: 'resources', lowSlots: 'resources', rigSlots: 'resources',
  dps: 'damage', volley: 'damage', ehp: 'tank', capacitor: 'capacitor', speed: 'navigation', alignTime: 'navigation', signatureRadius: 'navigation', lockRange: 'targeting', price: 'price',
};
const SEP = ' · ';

/** What the table draws besides the logic's table: the line under each column name, and the capacity shown after a "used" value ("412.6 / 450"). */
export interface CompareDisplay {
  table: CompareTable;
  subs: string[];
  caps?: Array<Partial<Record<StatKey, number>>>;
}

const dirOf = (c: Change): 'better' | 'worse' | 'same' => (c.verdict === 'better' || c.verdict === 'worse' ? c.verdict : 'same');

/** The fm-cmp-w wrapper with the table of the board: a header row, one section row per group, one row per stat. */
export function compareTable(doc: Document, d: CompareDisplay): HTMLElement {
  const tbl = d.table;
  const head = el(doc, 'tr', {}, el(doc, 'th'));
  tbl.columns.forEach((c, i) => {
    const name = el(doc, 'span'); setUntrusted(name, c.name);
    const sub = el(doc, 'small'); setUntrusted(sub, d.subs[i] ?? '');
    const kids: Kid[] = [name, sub];
    if (c.invalidTag !== null) kids.push(el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': 'bad' } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: '×' }), c.invalidTag));
    head.appendChild(el(doc, 'th', { cls: [c.invalidTag !== null && 'is-badcol'] }, el(doc, 'span', { cls: 'fm-colh' }, ...kids)));
  });
  head.appendChild(el(doc, 'th', { cls: 'is-delta' }, el(doc, 'span', { cls: 'fm-colh' }, tbl.extra.head, el(doc, 'small', { text: tbl.extra.hint }))));

  // hardpoints and slots have no direction ("–" stands where better or worse would): the signed change stays, without an arrow and without colour, "0" when equal.
  const change = (c: Change, key?: StatKey): HTMLElement => el(doc, 'span', { cls: 'fm-d', attrs: { 'data-dir': dirOf(c), title: key === 'price' && c.abs !== 0 ? fmtIskFull(c.abs) : undefined } },
    c.verdict === 'none' ? c.text.replace(/^[▲▼] /, '') : c.text,
    c.verdict === 'better' || c.verdict === 'worse' ? el(doc, 'span', { cls: 'fm-sr-only', text: ` ${c.word}` }) : null);
  const body = el(doc, 'tbody');
  const span = tbl.columns.length + 2;
  for (const sec of SECTIONS) {
    const rows = tbl.rows.filter((r) => SECTION_OF[r.key] === sec);
    if (rows.length === 0) continue;
    body.appendChild(el(doc, 'tr', { cls: 'is-sec' }, el(doc, 'td', { attrs: { colspan: span }, text: pt(`fm.cp.sec.${sec}`) })));
    for (const r of rows) {
      const tr = el(doc, 'tr', {}, el(doc, 'td', { text: pt(`fm.cp.row.${r.key}`) }));
      r.cells.forEach((cell, i) => {
        const cap = d.caps?.[i]?.[r.key];
        const isPrice = r.key === 'price' && cell.value !== null;                                    // "≈ 412.6 M", the full value in the title
        const text = cell.value === null ? t('fm.fa.7.dash') : isPrice ? t('fm.pr.value', { isk: fmtIsk(cell.value) }) : cap === undefined ? formatNumber(cell.value) : `${formatNumber(cell.value)} / ${formatNumber(cap)}`;
        const td = el(doc, 'td', { cls: [tbl.columns[i]!.invalidTag !== null && 'is-badcol'], attrs: { title: isPrice ? fmtIskFull(cell.value!) : undefined } }, text);
        if (cell.change !== null) td.append(el(doc, 'br'), change(cell.change, r.key));
        tr.appendChild(td);
      });
      tr.appendChild(el(doc, 'td', { cls: 'is-delta' }, r.delta !== null ? change(r.delta, r.key) : r.range !== null ? el(doc, 'span', { cls: 'fm-d', attrs: { 'data-dir': 'same', title: r.key === 'price' ? fmtIskFull(r.range) : undefined }, text: r.key === 'price' ? fmtIsk(r.range) : formatNumber(r.range) }) : null));
      body.appendChild(tr);
    }
  }
  return el(doc, 'div', { cls: 'fm-cmp-w', attrs: { tabindex: 0 } }, el(doc, 'table', { cls: 'fm-cmp-t' }, el(doc, 'thead', {}, head), body));
}

export interface BeforeAfterData extends CompareDisplay {
  title: string;
  skillLabel: string;
  /** Null: there is no base to put it beside (the proposal alone). */
  before: { title: string; sub: string } | null;
  after: { title: string; sub: string };
  changes: Array<{ op: 'in' | 'out'; name: string; slot: string }>;
  /** The count in the header when it is not the number of lines (the card's count, drones included). */
  count?: number;
  /** Real-skill numbers: the Estimated flag stands in the header. */
  estimated?: boolean;
}

/** The one layout for "what changed" (the solver report and the proposal preview use it as it is): module lines out (−) and in (+) with their slot, then the table. */
export function beforeAfterBody(doc: Document, d: BeforeAfterData): HTMLElement {
  const side = (s: { title: string; sub: string }): HTMLElement => {
    const h = el(doc, 'h4'); setUntrusted(h, s.title);
    if (s.sub === '') return el(doc, 'section', {}, h);                  // the proposal preview board draws the title alone
    const p = el(doc, 'p', { cls: 'fm-hint' }); setUntrusted(p, s.sub);
    return el(doc, 'section', {}, h, p);
  };
  const li = (c: BeforeAfterData['changes'][number]): HTMLElement => {
    const n = el(doc, 'span'); setUntrusted(n, c.name);
    return el(doc, 'li', { attrs: { 'data-op': c.op } }, n, el(doc, 'span', { cls: 'fm-meta', text: c.slot }));
  };
  const n = d.count ?? d.changes.length;
  const header = el(doc, 'div', { cls: 'fm-cmp-h' }, el(doc, 'b', { text: d.title }), el(doc, 'span', { text: pt(n === 1 ? 'fm.cp.ba.changes.one' : 'fm.cp.ba.changes.other', { n }) }),
    el(doc, 'span', { text: compareHeader(d.skillLabel) }));
  if (d.estimated === true) addEstimatedFlag(doc, header);
  return el(doc, 'div', { cls: 'fm-cmp' },
    header,
    el(doc, 'div', { cls: 'fm-ba' }, ...(d.before === null ? [] : [side(d.before)]), side(d.after)),
    el(doc, 'ul', { cls: 'fm-diff', attrs: { 'aria-label': pt('fm.cp.ba.list') } }, ...d.changes.map(li)),
    compareTable(doc, d));
}
export function buildBeforeAfter(doc: Document, d: BeforeAfterData): HTMLElement {
  return el(doc, 'section', { cls: ['fm-pane', 'fm-ed-pane'], attrs: { 'aria-label': d.title } }, beforeAfterBody(doc, d));
}

/**
 * Compare all: one fit across the characters that have results, in strip order, from the Fly as cache. The header is "{fit} for {n} characters" with the
 * Estimated flag (real-skill numbers); a column per character with its "as of" label; the Fits row uses the skill badges; a column that does not fit says why. No reference
 * column and no Δ: the columns are different pilots of one fit. Markup through dom.ts only; names are untrusted text.
 */
/** The Estimated flag of a header (real-skill numbers) with its tooltip; shared by Compare all and the proposal Preview. */
function addEstimatedFlag(doc: Document, header: HTMLElement): void {
  const flag = el(doc, 'button', { cls: 'fm-flag', attrs: { type: 'button', 'data-flag': 'est', 'aria-label': t('fm.rail.flag.label', { flag: t('fm.ed.10') }) }, text: t('fm.ed.10') });
  header.appendChild(flag);
  const hide = (): void => { for (const x of header.querySelectorAll('.fm-tip')) x.remove(); };
  const show = (): void => { hide(); header.appendChild(el(doc, 'div', { cls: 'fm-tip', attrs: { role: 'tooltip' } }, el(doc, 'b', { text: t('fm.ed.10') }), el(doc, 'ul', {}, el(doc, 'li', { text: t('fm.ed.10.real') })))); };
  flag.addEventListener('mouseenter', show); flag.addEventListener('focus', show); flag.addEventListener('mouseleave', hide); flag.addEventListener('blur', hide);
  flag.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); });
}
export function crossTable(doc: Document, c: CrossCompare, onClose: (() => void) | null): HTMLElement {
  const n = c.columns.length;
  const title = el(doc, 'b'); setUntrusted(title, t('fm.cp.5', { fit: c.fitName, n }));
  const header = el(doc, 'div', { cls: 'fm-cmp-h' }, title);
  addEstimatedFlag(doc, header);
  if (onClose !== null) {
    const close = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.ed.21.act.close') });
    close.addEventListener('click', onClose);
    header.appendChild(el(doc, 'span', { cls: 'fm-acts' }, close));
  }
  const head = el(doc, 'tr', {}, el(doc, 'th', {}, c.fitName));
  setUntrusted(head.firstChild as HTMLElement, c.fitName);
  for (const col of c.columns) {
    const name = el(doc, 'span'); setUntrusted(name, col.label);
    const sub = el(doc, 'small'); setUntrusted(sub, col.sub);
    const kids: Kid[] = [el(doc, 'span', { cls: 'fm-face', attrs: { 'aria-hidden': true }, text: col.face }), name, sub];
    const bad = col.result.kind === 'doesNotFit';
    if (bad) kids.push(el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': 'bad' } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: '×' }), t('fm.cp.4')));
    head.appendChild(el(doc, 'th', { cls: [bad && 'is-badcol'] }, el(doc, 'span', { cls: 'fm-colh' }, ...kids)));
  }
  const cell = (col: CrossCompare['columns'][number], ...kids: Kid[]): HTMLElement => el(doc, 'td', { cls: [col.result.kind === 'doesNotFit' && 'is-badcol'] }, ...kids);
  const row = (label: string, f: (col: CrossCompare['columns'][number]) => Kid[]): HTMLElement => el(doc, 'tr', {}, el(doc, 'td', { text: label }), ...c.columns.map((col) => cell(col, ...f(col))));
  const sec = (label: string): HTMLElement => el(doc, 'tr', { cls: 'is-sec' }, el(doc, 'td', { attrs: { colspan: n + 1 }, text: label }));
  // The rows are the compare table model's: the same sections, labels and order as the normal compare; one value per character, no reference column, no change lines.
  const model = buildCompare(c.columns.map((col) => ({ id: col.key, name: col.label, valid: col.result.kind !== 'doesNotFit', stats: statsFromEvaluation(col.evaluation) })));
  const caps = c.columns.map((col) => capsOf(col.evaluation));
  const body = el(doc, 'tbody', {},
    row(t('fm.cp.5.fits'), (col) => [badgeEl(doc, col.result.badge), col.result.missing > 0 ? el(doc, 'br') : null,
      col.result.missing > 0 ? el(doc, 'span', { cls: 'fm-small', text: t(plural(col.result.missing, { one: 'fm.sk.7.missing.one', other: 'fm.sk.7.missing.other' }) as 'fm.sk.7.missing.one', { n: col.result.missing }) }) : null]));
  for (const section of SECTIONS) {
    const rows = model.rows.filter((r) => SECTION_OF[r.key] === section);
    if (rows.length === 0) continue;
    body.appendChild(sec(pt(`fm.cp.sec.${section}`)));
    for (const r of rows) {
      body.appendChild(row(pt(`fm.cp.row.${r.key}`), (col) => {
        const i = c.columns.indexOf(col); const v = r.cells[i]?.value ?? null; const cap = caps[i]?.[r.key];
        return [v === null ? t('fm.fa.7.dash') : cap === undefined ? formatNumber(v) : `${formatNumber(v)} / ${formatNumber(cap)}`];
      }));
    }
  }
  return el(doc, 'div', { cls: 'fm-cmp' }, header, el(doc, 'div', { cls: 'fm-cmp-w', attrs: { tabindex: 0 } }, el(doc, 'table', { cls: 'fm-cmp-t' }, el(doc, 'thead', {}, head), body)));
}

// ---- the view -------------------------------------------------------------------------------------------------------------------------------------

export interface CompareHooks {
  /** The row and the body of a picked fit (the store). */
  loadFit(id: string): Promise<{ row: LibraryRow; body: FitBody | Draft } | null>;
  /** Close pressed (after the app was told to give the tree the focus). */
  onClose?(): void;
  /** The pane was (re)attached to the host after an asynchronous render (a column loaded later): the shell parks it again unless it shows the compare. */
  onPane?(): void;
  /** The skill source named in the header and under each column; "All skills V" when none is given. */
  skillLabel?: string;
  /** The price of a column's fit; the row appears when the setting is on and a column has a price. Absent: no price row. */
  prices?: Pick<Prices, 'get' | 'onChange'>;
}
export type CompareApp = Pick<App, 'state' | 'subscribe' | 'engine' | 'runCommand' | 'tree'> & Partial<Pick<App, 'closeCross'>>;

interface Column { ver: string; fit: EngineFit; input: { id: string; name: string; valid: boolean; stats: Partial<Record<StatKey, number>> }; sub: string; caps: Partial<Record<StatKey, number>> }


export function mount(doc: Document, host: Element, app: CompareApp, hooks: CompareHooks): { destroy(): void } {
  const hostEl = host as HTMLElement;
  const skill = hooks.skillLabel ?? t('fm.ed.9.allV');
  const cache = new Map<string, Column | 'gone' | 'loading'>();
  let order: string[] | null = null;
  let orderFor = '';
  let closed = false;
  let closedFor = '';
  let dead = false;
  let wasFocus = app.state().focus;
  const pane = el(doc, 'section', { cls: ['fm-pane', 'fm-ed-pane'], attrs: { 'aria-label': pt('fm.cp.title') } });
  let engine: EngineClient = app.engine();
  const priced = new Map<string, number>();                 // a column's price, page memory; the row shows only for the columns that have one
  const askedPrice = new Set<string>();

  function subOf(row: LibraryRow): string {
    const parts: string[] = [];
    if (row.kind === 'draft') parts.push(`${t('fm.bd.source.local')} ${t('fm.bd.draft').toLowerCase()}`);
    else {
      parts.push(sourceBadge(row).text);
      if (row.provenance.source === 'esi') {
        const id = /^char:(\d+)$/.exec(row.ownerKey)?.[1];
        const who = app.state().characters.list.find((c) => String(c.id) === id)?.name;
        if (who !== undefined) parts.push(who);
      }
    }
    parts.push(skill);
    return parts.join(SEP);
  }

  /** What changes when a stored fit is edited or re-read: a column loaded under another version is stale. */
  const verOf = (row: LibraryRow): string => `${row.hash}|${row.updatedAt}`;
  /** The version of the pick as the library shows it now; null when the tree does not hold it (a test stub, a fit not loaded into the tree). */
  const treeVer = (id: string): string | null => { const row = app.tree?.()?.node(`fit:${id}`)?.row; return row ? verOf(row) : null; };

  function askPrice(id: string, fit: EngineFit): void {
    if (hooks.prices === undefined || askedPrice.has(id)) return;
    askedPrice.add(id);
    void hooks.prices.get(fit).then((p) => { if (dead) return; if (p.kind === 'ready') priced.set(id, p.total); else priced.delete(id); render(); });
  }

  async function load(id: string): Promise<void> {
    cache.set(id, 'loading'); askedPrice.delete(id); priced.delete(id);
    const seen = treeVer(id);                                // the version the library showed when the load started: what render compares with, so a tree row that differs in shape from the stored row cannot reload for ever
    let col: Column | 'gone' = 'gone';
    try {
      const got = await hooks.loadFit(id);
      if (got !== null) {
        let stats: Column['input']['stats'] = {}; let caps: Column['caps'] = {}; let valid = true;
        try {
          const ev = await engine.evaluate(got.body.fit, { kind: 'allV' });
          stats = statsFromEvaluation(ev); caps = capsOf(ev); valid = !ev.violations.some((v) => v.severity === 'hard');
        } catch { /* the engine is stopped: the column stays, empty */ }
        col = { ver: seen ?? verOf(got.row), fit: got.body.fit, input: { id, name: got.row.name, valid, stats }, sub: subOf(got.row), caps };
      }
    } catch { /* the fit is gone */ }
    if (dead) return;
    cache.set(id, col);
    render();
  }

  function render(): void {
    if (dead) return;
    const st = app.state();
    if (st.cross) {                                                         // Compare all replaces the picked fits' table while it is open
      replace(pane, [crossTable(doc, st.cross, () => { app.closeCross?.(); hooks.onClose?.(); })]);
      setAttrs(pane, { 'aria-busy': undefined });
      if (pane.parentNode === null) { append(hostEl, [pane]); hooks.onPane?.(); }
      return;
    }
    const picks = st.picks.length > MAX_COMPARE ? [] : st.picks;      // more than 4 picked: the window says so in the status line and Compare is off; nothing is loaded
    const sig = picks.join('|');
    if (sig !== closedFor) closed = false;
    if (st.focus === 'compare' && wasFocus !== 'compare') closed = false;
    wasFocus = st.focus;
    if (sig !== orderFor) { order = null; orderFor = sig; }
    for (const id of [...cache.keys()]) if (!picks.includes(id)) cache.delete(id);
    for (const id of picks) {
      const c = cache.get(id); const v = typeof c === 'object' ? treeVer(id) : null;
      if (typeof c === 'object' && v !== null && v !== c.ver) cache.delete(id);              // edited since it was loaded: load it again
      if (!cache.has(id)) void load(id);
    }
    if (picks.length === 0 || closed) { pane.remove(); return; }

    const ids = order ?? picks;
    const cols = ids.map((id) => cache.get(id)).filter((c): c is Column => typeof c === 'object');
    const loading = picks.some((id) => cache.get(id) === 'loading');
    const count = loading ? picks.length : cols.length;

    const kids: Kid[] = [];
    const label = pt(count === 1 ? 'fm.cp.count.one' : 'fm.cp.count.other', { n: count });
    if (picks.length < 2) {
      kids.push(el(doc, 'div', { cls: 'fm-cmp-h' }, el(doc, 'b', { text: pt('fm.cp.title') }), el(doc, 'span', { text: label })),
        el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own', role: 'status' } }, el(doc, 'p', { text: t('fm.cp.1') })));
    } else {
      const swap = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: pt('fm.cp.act.swap') });
      swap.addEventListener('click', () => {
        const cur = [...(order ?? picks)];
        [cur[0], cur[1]] = [cur[1]!, cur[0]!];
        order = cur; render();
      });
      const close = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.ed.21.act.close') });
      close.addEventListener('click', () => { closed = true; closedFor = sig; app.runCommand('fm.open'); hooks.onClose?.(); render(); });
      kids.push(el(doc, 'div', { cls: 'fm-cmp-h' }, el(doc, 'b', { text: compareHeader(skill) }), el(doc, 'span', { text: label }), el(doc, 'span', { cls: 'fm-acts' }, swap, close)));
      if (!loading && cols.length >= 2) {
        for (const c of cols) askPrice(c.input.id, c.fit);
        kids.push(compareTable(doc, { table: buildCompare(cols.map((c) => (priced.has(c.input.id) ? { ...c.input, stats: { ...c.input.stats, price: priced.get(c.input.id)! } } : c.input))), subs: cols.map((c) => c.sub), caps: cols.map((c) => c.caps) }));
      }
    }
    setAttrs(pane, { 'aria-busy': loading && picks.length >= 2 ? true : undefined });
    replace(pane, [el(doc, 'div', { cls: 'fm-cmp' }, ...kids)]);
    if (pane.parentNode === null) { append(hostEl, [pane]); hooks.onPane?.(); }
  }

  const offState = engine.onState?.(() => { cache.clear(); render(); });
  const off = app.subscribe(render);
  const offPrices = hooks.prices?.onChange(() => { askedPrice.clear(); priced.clear(); render(); });
  render();
  return {
    destroy(): void { dead = true; off(); offPrices?.(); offState?.(); pane.remove(); },
  };
}
