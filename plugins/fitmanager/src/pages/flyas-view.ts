// The Fly as strip: the toggle, the summary, the pilot rows and, in the editor, the collapsed line with the
// shown pilot. The state is logic/flyas.ts; nothing here keeps skills, results or a pilot (they live in the strip model, in page memory).
import { ROW_PX, WINDOW_FROM, windowOf, type FlyStrip, type PilotRow, type PilotResult, type Cell, type RowChip, type StripMessage } from '../logic/flyas.js';
import { button } from './dialog.js';
import { formatNumber } from '../logic/format.js';
import { t } from '../logic/strings.js';
import { el, replace, setStyle, type Kid } from './dom.js';
import type { ImplantsControl } from './implants-view.js';

export const CLASSES: readonly string[] = [
  'fm-fly', 'fm-fly-h', 'fm-fly-t', 'fm-fly-cur', 'fm-fly-b', 'fm-fly-l', 'fm-flyr', 'is-cols', 'fm-flyn', 'fm-nm', 'fm-flys', 'fm-flyns', 'fm-flyv', 'is-over', 'is-na', 'fm-flyk',
  'is-stale', 'fm-flag', 'fm-tip', 'fm-face', 'fm-bdg', 'fm-meta', 'fm-acts', 'fm-btn', 'is-sm', 'fm-sr-only', 'fm-chip', 'fm-spin', 'fm-msg', 'fm-fly-q', 'fm-search', 'fm-fchip', 'fm-fly-fit', 'fm-ib',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'role': ['listbox', 'option', 'status', 'alert', 'tooltip'], 'aria-label': [], 'aria-expanded': [], 'aria-controls': [], 'aria-selected': [], 'aria-hidden': [], 'aria-live': [],
  'tabindex': [], 'dir': ['auto'], 'type': ['button', 'search'], 'data-flag': ['est'], 'placeholder': [], 'aria-pressed': [], 'aria-setsize': [], 'aria-posinset': [], 'id': ['fa-l<n>'], 'aria-disabled': [],
  'data-tone': ['ok', 'warn', 'bad', 'own'],
};

/** The strip at the foot of the library tree: the followed fit's name, the close button and the "Pick a fit" line. */
export interface LibraryOpts {
  shown(): boolean;
  fitName(): string | null;
  onClose(): void;
  onChange(fn: () => void): () => void;
}
export interface StripOpts {
  library?: LibraryOpts;
  /** Enter, Space or a click on a pilot row. Without it rows only select. */
  onChoose?(key: string): void;
  /** The "Compare all" action; shown only with at least 2 characters that have results. */
  onCompareAll?(): void;
  /** The Implants control (implant sets): its button stands right of the toggle in the header; the clone-gone line is drawn by the rail. */
  implants?: ImplantsControl;
}

let ids = 0;

const OVER = '▲';
const CHIP_ICON: Readonly<Record<RowChip['icon'], string>> = { blocked: '⊘', warn: '!', bad: '×' };
const pct = (c: Cell): string => (c.pct === null ? t('fm.fa.7.dash') : formatNumber(c.pct, '%'));

/** "{dps} DPS · {ehp} EHP · CPU {cpu} % · PG {pg} % · {n} missing": with the glyph before a share above 100. */
export function unitsLine(r: PilotResult): string {
  const share = (c: Cell): string => (c.pct === null ? t('fm.fa.7.dash') : `${c.over ? `${OVER} ` : ''}${formatNumber(c.pct)}`);
  return t(r.missing === 0 ? 'fm.fa.2.units0' : 'fm.fa.2.units', { dps: r.dps, ehp: r.ehp, cpu: share(r.cpu), pg: share(r.pg), n: r.missing });
}

/** The units line as nodes: a part that is over capacity (the glyph before its share) is red, like the over-capacity cells of the rows. The text is the line of `unitsLine`. */
export function unitsNodes(doc: Document, r: PilotResult): Kid[] {
  const out: Kid[] = [];
  unitsLine(r).split(' · ').forEach((part, i) => {
    if (i > 0) out.push(' · ');
    out.push(part.includes(OVER) ? el(doc, 'span', { cls: ['fm-flyv', 'is-over'], text: part }) : part);
  });
  return out;
}

/** What the collapsed header says about a shown pilot that has no result yet: the row's own chip (Not read, Re-authorise, Not allowed) or the reading line, as the expanded row does; nothing while it only computes (the cells say "…"). */
function stateChip(doc: Document, row: PilotRow): HTMLElement | null {
  if (row.chip !== null) return el(doc, 'span', { cls: 'fm-chip', attrs: { 'data-tone': row.chip.tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: CHIP_ICON[row.chip.icon] }), row.chip.text);
  if (row.state === 'reading' && row.asOf !== null) return el(doc, 'span', { cls: 'fm-chip' }, el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }), row.asOf);
  return null;
}

export function badgeEl(doc: Document, b: PilotResult['badge']): HTMLElement {
  return el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': b.tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: b.icon }), b.text);
}

function cells(doc: Document, row: PilotRow): HTMLElement {
  const r = row.result;
  const na = (): HTMLElement => el(doc, 'span', { cls: ['fm-flyv', 'is-na'], attrs: { 'aria-hidden': true }, text: row.state === 'computing' || row.state === 'reading' ? t('fm.fa.5.pending') : t('fm.fa.7.dash') });
  if (r === null) return el(doc, 'span', { cls: 'fm-flyns', attrs: { 'aria-hidden': true } }, na(), na(), na(), na(), na());
  const share = (word: string, c: Cell): HTMLElement => el(doc, 'span', { cls: ['fm-flyv', c.over && 'is-over'] },
    el(doc, 'span', { cls: 'fm-flyk', text: `${word} ` }),
    el(doc, 'b', {}, c.over ? el(doc, 'span', { attrs: { 'aria-hidden': true }, text: `${OVER} ` }) : null, pct(c)),
    c.over ? el(doc, 'span', { cls: 'fm-sr-only', text: ` ${t('fm.fa.2.over')}` }) : null);
  return el(doc, 'span', { cls: 'fm-flyns' },
    el(doc, 'span', { cls: 'fm-flyv' }, el(doc, 'b', { text: r.dps }), el(doc, 'span', { cls: 'fm-flyk', text: ` ${t('fm.fa.1.col.dps')}` })),
    el(doc, 'span', { cls: 'fm-flyv' }, el(doc, 'b', { text: r.ehp }), el(doc, 'span', { cls: 'fm-flyk', text: ` ${t('fm.fa.1.col.ehp')}` })),
    share(t('fm.fa.1.col.cpu'), r.cpu), share(t('fm.fa.1.col.pg'), r.pg),
    el(doc, 'span', { cls: 'fm-flyv' }, el(doc, 'b', { text: String(r.missing) }), el(doc, 'span', { cls: 'fm-flyk', text: ` ${t('fm.fa.2.missing')}` })));
}

function rowEl(doc: Document, row: PilotRow, tabbable: boolean, place: { size: number; pos: number } | null): HTMLElement {
  const busy = row.state === 'computing' || row.state === 'reading';
  const statusCell = row.result !== null ? el(doc, 'span', { cls: 'fm-flys' }, badgeEl(doc, row.result.badge))
    : row.chip !== null ? el(doc, 'span', { cls: 'fm-flys' }, el(doc, 'span', { cls: 'fm-chip', attrs: { 'data-tone': row.chip.tone } }, el(doc, 'i', { attrs: { 'aria-hidden': true }, text: CHIP_ICON[row.chip.icon] }), row.chip.text))
    : el(doc, 'span', { cls: 'fm-flys' }, el(doc, 'span', { cls: ['fm-flyv', 'is-na'], attrs: { 'aria-hidden': true }, text: busy ? t('fm.fa.5.pending') : t('fm.fa.7.dash') }),
      el(doc, 'span', { cls: 'fm-sr-only', text: busy ? t('fm.fa.2.checking') : t('fm.fa.2.noResult') }));
  return el(doc, 'div', { cls: ['fm-flyr', row.stale === true && 'is-stale'], attrs: { role: 'option', 'aria-selected': row.shown ? true : undefined, 'aria-disabled': !row.selectable && (row.chip !== null || row.state === 'reading') ? true : undefined, 'aria-setsize': place?.size, 'aria-posinset': place?.pos, tabindex: tabbable ? 0 : -1 } },
    el(doc, 'span', { cls: 'fm-face', attrs: { 'aria-hidden': true }, text: row.face }),
    el(doc, 'span', { cls: 'fm-flyn' }, el(doc, 'span', { cls: 'fm-nm', attrs: { dir: 'auto', title: row.label }, text: row.label }),
      row.asOf === null ? null : el(doc, 'small', {}, row.state === 'reading' ? el(doc, 'span', { cls: 'fm-spin', attrs: { 'aria-hidden': true } }) : null, row.asOf)),
    statusCell, cells(doc, row));
}

/** What the view keeps between two drawings of one strip: the list's scroll position, the row that has the focus, the filter field (it keeps its caret). Not model state. */
export interface ViewState { scrollTop: number; focusKey: string | null; filterEl: HTMLInputElement | null; rows: Map<string, HTMLElement> }
export const newViewState = (): ViewState => ({ scrollTop: 0, focusKey: null, filterEl: null, rows: new Map() });

/** The strip as a node (also used by tests): the header, and when open the filter, the column heads and the pilot rows (windowed from 40). */
export function buildStrip(doc: Document, strip: FlyStrip, opts: StripOpts = {}, onToggle: () => void = () => strip.setOpen(!strip.open()), listId = `fa-l${++ids}`, vs: ViewState = newViewState(), redraw: () => void = () => undefined): HTMLElement {
  const open = strip.open();
  const summary = strip.summary();
  const all = strip.rows();
  const visible = strip.visibleRows();
  const toggle = el(doc, 'button', { cls: 'fm-fly-t', attrs: { type: 'button', 'aria-expanded': open, 'aria-controls': open && visible.length > 0 ? listId : undefined }, text: t('fm.fa.15.label') });
  toggle.addEventListener('click', () => onToggle());
  const lib = opts.library;
  const shown = strip.shown();
  const cur: Kid = open || shown === null || lib !== undefined ? null : el(doc, 'span', { cls: ['fm-fly-cur', shown.stale === true && 'is-stale'] },
    el(doc, 'span', { cls: 'fm-face', attrs: { 'aria-hidden': true }, text: shown.face }), el(doc, 'span', { attrs: { dir: 'auto', title: shown.label }, text: shown.label }),
    shown.result === null ? stateChip(doc, shown) : badgeEl(doc, shown.result.badge),
    el(doc, 'span', { cls: 'fm-meta' }, ...(shown.result === null ? [shown.state === 'computing' || shown.state === 'reading' ? t('fm.fa.5.pending') : t('fm.fa.7.dash')] : unitsNodes(doc, shown.result))));
  const compareBtn = opts.onCompareAll !== undefined && all.filter((r) => r.kind === 'character' && r.result !== null && r.stale !== true).length >= 2
    ? el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button' }, text: t('fm.fa.1.compare') }) : null;
  compareBtn?.addEventListener('click', () => opts.onCompareAll?.());
  const closeBtn = lib === undefined ? null : el(doc, 'button', { cls: 'fm-ib', attrs: { type: 'button', 'aria-label': t('fm.fa.16.close') } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }));
  closeBtn?.addEventListener('click', () => lib?.onClose());
  const fitName = lib?.fitName() ?? null;
  const noFit = lib !== undefined && fitName === null;                         // the focused row is not a fit
  const acts = compareBtn === null && closeBtn === null ? null : el(doc, 'div', { cls: 'fm-acts' }, compareBtn, closeBtn);
  // real-skill numbers carry "Estimated" in the strip header (any row of a character with a result); the reason shows on hover, focus or click like the rail's flags.
  const estimated = (summary === null && !strip.shownHasImplants()) || noFit ? null : el(doc, 'button', { cls: 'fm-flag', attrs: { type: 'button', 'data-flag': 'est', 'aria-label': t('fm.rail.flag.label', { flag: t('fm.ed.10') }) }, text: t('fm.ed.10') });
  const head = el(doc, 'div', { cls: 'fm-fly-h' }, toggle, opts.implants?.button, fitName === null ? null : el(doc, 'span', { cls: 'fm-fly-fit', attrs: { dir: 'auto' }, text: fitName }), cur,
    summary === null || noFit ? null : el(doc, 'span', { text: summary.text }), estimated, acts);
  if (estimated !== null && summary !== null) {                                // an implants-only flag has no real-skill reason to give: the flag stands alone
    const hide = (): void => { for (const x of head.querySelectorAll('.fm-tip')) x.remove(); };
    const show = (): void => { hide(); head.appendChild(el(doc, 'div', { cls: 'fm-tip', attrs: { role: 'tooltip' } }, el(doc, 'b', { text: t('fm.ed.10') }), el(doc, 'ul', {}, el(doc, 'li', { text: t('fm.ed.10.real') })))); };
    estimated.addEventListener('mouseenter', show); estimated.addEventListener('focus', show);
    estimated.addEventListener('mouseleave', hide); estimated.addEventListener('blur', hide);
    estimated.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); });
  }
  vs.rows.clear();
  let query: HTMLElement | null = null;
  let body: HTMLElement | null = null;
  let none: HTMLElement | null = null;
  if (open && !noFit && strip.filtering()) {
    let input = vs.filterEl;
    if (input === null) {
      input = el(doc, 'input', { attrs: { type: 'search', placeholder: t('fm.fa.14.filter') } });
      const field = input;
      field.addEventListener('input', () => strip.setFilter(field.value));
      vs.filterEl = input;
    }
    if (input.value !== strip.filter()) input.value = strip.filter();
    const chip = el(doc, 'button', { cls: 'fm-fchip', attrs: { type: 'button', 'aria-pressed': strip.canFlyOnly() }, text: t('fm.fa.14.chip') });
    chip.addEventListener('click', () => strip.setCanFlyOnly(!strip.canFlyOnly()));
    query = el(doc, 'div', { cls: 'fm-fly-q' },
      el(doc, 'label', { cls: 'fm-search' }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '⌕' }), el(doc, 'span', { cls: 'fm-sr-only', text: t('fm.fa.14.filter') }), input), chip);
  }
  if (open && noFit) {
    none = el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own', role: 'status' } }, el(doc, 'p', { text: t('fm.fa.16.none') }));
  } else if (open && visible.length === 0 && strip.filtering()) {
    none = el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own', role: 'status' } }, el(doc, 'p', { text: t('fm.fa.14.none') }),
      el(doc, 'div', { cls: 'fm-acts' }, button(doc, t('fm.fa.14.clear'), { sm: true, on: () => strip.clearFilter() })));
  } else if (open) {
    const cols = el(doc, 'div', { cls: ['fm-flyr', 'is-cols'], attrs: { 'aria-hidden': true } }, el(doc, 'span'),
      ...(['pilot', 'status'] as const).map((k) => el(doc, 'span', { text: t(`fm.fa.1.col.${k}` as 'fm.fa.1.col.pilot') })),
      ...(['dps', 'ehp', 'cpu', 'pg', 'missing'] as const).map((k) => el(doc, 'span', { cls: 'fm-flyv', text: t(`fm.fa.1.col.${k}` as 'fm.fa.1.col.dps') })));
    const sized = strip.filtering();                                            // the list can be long: say where each row stands
    const w = windowOf({ total: visible.length, scrollTop: vs.scrollTop, viewport: ROW_PX * 6.5, focusIndex: vs.focusKey === null ? undefined : visible.findIndex((r) => r.key === vs.focusKey) });
    const mounted = w.indices.map((i) => visible[i]!);
    const options = mounted.map((r, n) => rowEl(doc, r, n === 0, sized ? { size: visible.length, pos: w.indices[n]! + 1 } : null));
    mounted.forEach((r, n) => {
      const o = options[n]!;
      vs.rows.set(r.key, o);
      o.addEventListener('focus', () => { vs.focusKey = r.key; });
      o.addEventListener('click', () => { if (r.selectable) opts.onChoose?.(r.key); });
      o.addEventListener('keydown', (e: KeyboardEvent) => {
        const at = visible.findIndex((x) => x.key === r.key);
        const go = (to: number): void => {
          e.preventDefault();
          const target = visible[Math.max(0, Math.min(visible.length - 1, to))];
          if (target === undefined) return;
          const el2 = vs.rows.get(target.key);
          if (el2) { for (const x of options) x.setAttribute('tabindex', x === el2 ? '0' : '-1'); el2.focus(); }
          else { vs.focusKey = target.key; vs.scrollTop = Math.max(0, visible.indexOf(target) * ROW_PX); redraw(); }       // outside the window: scroll there and draw again
        };
        if (e.key === 'ArrowDown') go(at + 1); else if (e.key === 'ArrowUp') go(at - 1); else if (e.key === 'Home') go(0); else if (e.key === 'End') go(visible.length - 1);
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (r.selectable) opts.onChoose?.(r.key); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (lib) lib.onClose(); else { toggle.focus(); onToggle(); } }
      });
    });
    const gap = (px: number): HTMLElement | null => {
      if (px <= 0) return null;
      const g = el(doc, 'div', { attrs: { 'aria-hidden': true } });
      setStyle(g, { height: `${px}px` });
      return g;
    };
    const list = el(doc, 'div', { cls: 'fm-fly-l', attrs: { role: 'listbox', 'aria-label': t('fm.fa.1.pilots'), id: listId } }, gap(w.before), ...options, gap(w.after));
    list.scrollTop = vs.scrollTop;
    list.addEventListener('scroll', () => {
      vs.scrollTop = list.scrollTop;
      if (visible.length >= WINDOW_FROM) redraw();
    });
    body = el(doc, 'div', { cls: 'fm-fly-b' }, cols, list);
  }
  const live = strip.live();
  const lines = strip.messages().map((m) => messageEl(doc, m));
  return el(doc, 'section', { cls: 'fm-fly', attrs: { 'aria-label': t('fm.fa.15.label') } }, head, query, body, none, ...lines, live === '' ? null : el(doc, 'span', { cls: 'fm-sr-only', attrs: { role: 'status' }, text: live }));
}

/** A line under the rows. */
function messageEl(doc: Document, m: StripMessage): HTMLElement {
  return el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': m.tone, role: m.role } }, el(doc, 'p', { text: m.text }),
    m.action === null ? null : el(doc, 'div', { cls: 'fm-acts' }, button(doc, m.action.label, { sm: true, on: m.action.run })));
}

export interface MountedStrip { el: HTMLElement; destroy(): void }

/**
 * The strip in a host element: drawn again on every change of the model, with the focus (a toggle, a pilot row, the filter field) and the scroll position kept.
 * The host keeps its other children: the strip is one `section` in it (the library's tree pane has the strip as its last child).
 */
export function mountStrip(doc: Document, host: HTMLElement, strip: FlyStrip, opts: StripOpts = {}): MountedStrip {
  const listId = `fa-l${++ids}`;
  const vs = newViewState();
  const lib = opts.library;
  let dead = false;
  let node: HTMLElement | null = null;
  const put = (next: HTMLElement | null): void => {
    if (node !== null && next !== null) { host.insertBefore(next, node); node.remove(); }
    else if (next !== null) host.appendChild(next);
    else node?.remove();
    node = next;
  };
  const draw = (): void => {
    if (dead) return;
    const active = doc.activeElement as HTMLElement | null;
    const inList = active !== null && [...vs.rows.values()].includes(active);
    const onToggle = active !== null && active.classList?.contains('fm-fly-t');
    const inFilter = active !== null && active === vs.filterEl;
    const onImplants = active !== null && active === opts.implants?.button;
    const pending = vs.focusKey;
    if (lib !== undefined ? !lib.shown() : !strip.available()) { put(null); return; }
    const next = buildStrip(doc, strip, opts, () => strip.setOpen(!strip.open()), listId, vs, draw);
    put(next);
    if (onToggle) next.querySelector<HTMLElement>('.fm-fly-t')?.focus();
    else if (onImplants) opts.implants?.button.focus();
    else if (inFilter) vs.filterEl?.focus();
    else if (inList || pending !== null && active === null) {
      const n = pending === null ? undefined : vs.rows.get(pending);
      if (n) { for (const x of vs.rows.values()) x.setAttribute('tabindex', x === n ? '0' : '-1'); n.focus(); }
    }
  };
  const off = strip.onChange(draw);
  const offLib = lib?.onChange(draw);
  const offImp = opts.implants?.onChange(draw);
  draw();
  return { el: host, destroy() { dead = true; off(); offLib?.(); offImp?.(); put(null); } };
}
