// The module browser drawer (empty result and engine deltas included; the cannot-add toast is the editor's). Opens under the editor from Modules: search field,
// filter chips (slot, meta tier, fits this hull), sort, and one row per module with CPU, PG and the engine's change of DPS and EHP for this fit with the
// module in the selected slot. Deltas run in the idle queue; a row still computing shows "…" and sorts last. Enter or a click adds the module.
import type { App } from '../app/app.js';
import type { EngineFit, ItemRow, SlotGroup } from '../engine/types.js';
import { createDeltaTable, deltaText, sortDeltas, type DeltaRow } from '../logic/explain.js';
import { formatNumber } from '../logic/format.js';
import { createIdleQueue } from '../logic/idle.js';
import { t } from '../logic/strings.js';
import { kindAt, kindName, removeLabel, removeText, type SubsystemKind } from '../logic/subsystems.js';
import { el, replace } from './dom.js';

export const CLASSES: readonly string[] = [
  'fm-mb', 'fm-mb-h', 'fm-mb-l', 'fm-mbr', 'is-cols', 'fm-meta', 'fm-d', 'fm-nm', 'fm-sli', 'fm-search', 'fm-sr-only', 'fm-ib', 'fm-filter', 'fm-fchip',
  'fm-small', 'fm-msg', 'fm-acts', 'fm-btn', 'is-sm', 'fm-bdg',
];
export const ATTRS: Readonly<Record<string, readonly string[]>> = {
  'data-tier': ['h', 'm', 'l', 'r', 'd', 's'],
  'data-dir': ['better', 'worse', 'same'],
  'data-tone': ['own'],
  'role': [],
  'type': ['search', 'button'],
  'tabindex': [],
  'aria-label': [],
  'aria-hidden': [],
  'aria-pressed': [],
  'aria-selected': [],
};

/** Board wording that has no spec text id; the texts are in strings.ts. */
export const BROWSER_LABELS = {
  region: t('fm.mb.region'),
  search: t('fm.mb.search'),
  close: t('fm.mb.close'),
  filters: t('fm.mb.filters'),
  list: t('fm.mb.list'),
  module: t('fm.mb.module'),
  slot: t('fm.mb.slot'),
  meta: t('fm.mb.meta'),
  metaT2: t('fm.mb.metaT2'),
  fits: t('fm.mb.fits'),
  sortArrow: t('fm.mb.sortArrow'),
  glyphSearch: t('fm.mb.glyphSearch'),
  glyphClose: t('fm.mb.glyphClose'),
  dps: t('fm.mb.dps'),
  ehp: t('fm.mb.ehp'),
  computing: t('fm.mb.computing'),
  unavailable: t('fm.mb.unavailable'),
  full: t('fm.mb.full'),
  better: t('fm.mb.better'),
  worse: t('fm.mb.worse'),
  tiers: {
    high: t('fm.mb.tiers.high'),
    mid: t('fm.mb.tiers.mid'),
    low: t('fm.mb.tiers.low'),
    rig: t('fm.mb.tiers.rig'),
    subsystem: t('fm.mb.tiers.subsystem'),
    service: t('fm.mb.tiers.service'),
  },
  slotNames: {
    high: t('fm.mb.slotNames.high'),
    mid: t('fm.mb.slotNames.mid'),
    low: t('fm.mb.slotNames.low'),
    rig: t('fm.mb.slotNames.rig'),
    subsystem: t('fm.mb.slotNames.subsystem'),
    service: t('fm.mb.slotNames.service'),
  },
} as const;

const TIER: Record<SlotGroup, 'h' | 'm' | 'l' | 'r' | 's'> = { high: 'h', mid: 'm', low: 'l', rig: 'r', subsystem: 's', service: 's' };
const DASH = '–';
const SORTS = ['dps', 'ehp', 'cpu', 'name'] as const;
type Sort = typeof SORTS[number];
/** The rows one search page returns. */
export const LIMIT = 60;
/** Quiet time after the last keystroke before the browser searches. */
export const DEBOUNCE_MS = 150;

// ---- SUBSYSTEM SLOT FILTER (engine searchItems parameter `subsystemSlot`, plugin API 1.20.0) ----------------------------------------------------
/** The `subsystemSlot` search parameter of a chosen subsystem slot ('core', 'defensive', 'offensive' or 'propulsion'); undefined for any other target and for an extra row (no kind), which shows every subsystem. */
export function subsystemSlotParam(target: { group: SlotGroup; index: number } | null): SubsystemKind | undefined {
  return target !== null && target.group === 'subsystem' ? kindAt(target.index) ?? undefined : undefined;
}

export interface BrowserHost {
  app: App;
  doc: Document;
  /** The slot the module goes to: the selected slot of the editor, or null (first free slot). */
  target(): { group: SlotGroup; index: number } | null;
  fit(): EngineFit | null;
  /** Timers for the input debounce; the global timers when absent. */
  clock?: { setTimeout(fn: () => void, ms: number): number; clearTimeout(handle: number | undefined): void };
  hullName(): string;
  /** Adds the module (the editor shows a toast when it cannot). */
  add(typeId: number, slot: SlotGroup | null): Promise<void>;
  /** The module fitted in the target slot (a filled subsystem slot): the drawer then names what it replaces, marks it Current and offers Remove. Absent or null for an empty slot. */
  installed?(): { typeId: number; name: string; group: SlotGroup; index: number } | null;
  /** Removes the module the Replaces row names: only if that slot still holds that module (the selection may have moved since the row was drawn). */
  remove?(slot: { group: SlotGroup; index: number; typeId: number }): Promise<void>;
  close(): void;
}
export interface Browser {
  el: HTMLElement;
  /** Searches again with the current fit and target (after an edit, or when the selected slot changed). */
  refresh(): void;
  focusSearch(): void;
  /** The selected slot changed: the slot filter comes back on and the list is searched again for the new target. */
  retarget(): void;
  destroy(): void;
}

export function createBrowser(h: BrowserHost): Browser {
  const { doc, app } = h;
  const queue = createIdleQueue();
  const table = createDeltaTable({ engine: app.engine(), queue, skills: { kind: 'allV' }, skillSource: t('fm.ed.9.allV') });
  const sortPrefix = t('fm.ed.22.sort.dps').slice(0, -t('fm.ed.22.col.dps').length);
  let query = ''; let slotOn = true; let metaOn = false; let fitsOn = true; let sort: Sort = 'ehp';
  let rows: DeltaRow[] = []; let info = new Map<number, ItemRow>();
  let token = 0; let ctl: AbortController | null = null; let wait: number | undefined; let dead = false; let active: number | null = null; let focusRow = false;

  const input = el(doc, 'input', { attrs: { type: 'search' } });
  const closeBtn = el(doc, 'button', { cls: 'fm-ib', attrs: { 'aria-label': BROWSER_LABELS.close } }, el(doc, 'span', { attrs: { 'aria-hidden': true }, text: BROWSER_LABELS.glyphClose }));
  const head = el(doc, 'div', { cls: 'fm-mb-h' },
    el(doc, 'label', { cls: 'fm-search' },
      el(doc, 'span', { attrs: { 'aria-hidden': true }, text: BROWSER_LABELS.glyphSearch }), el(doc, 'span', { cls: 'fm-sr-only', text: BROWSER_LABELS.search }), input),
    closeBtn);
  const filters = el(doc, 'div', { cls: 'fm-filter', attrs: { role: 'toolbar', 'aria-label': BROWSER_LABELS.filters } });
  const hint = el(doc, 'div', { cls: 'fm-mb-h' });
  let replaces: HTMLElement | null = null;
  const body = el(doc, 'div');
  const root = el(doc, 'section', { cls: 'fm-mb', attrs: { 'aria-label': BROWSER_LABELS.region } }, head, filters, hint, body);

  const cell = (text: string, dir: 'better' | 'worse' | 'same', sr: string): HTMLElement =>
    el(doc, 'span', { cls: ['fm-meta', 'fm-d'], attrs: { 'data-dir': dir } }, text, el(doc, 'span', { cls: 'fm-sr-only', text: sr }));
  const deltaCell = (r: DeltaRow, col: 'dps' | 'ehp'): HTMLElement => {
    const v = col === 'dps' ? r.dDps : r.dEhp;
    const word = col === 'dps' ? BROWSER_LABELS.dps : BROWSER_LABELS.ehp;
    if (r.state === 'computing') return cell(deltaText(r, col), 'same', BROWSER_LABELS.computing);
    if (r.state !== 'ready' || v === null) return cell(deltaText(r, col), 'same', r.state === 'full' ? BROWSER_LABELS.full : BROWSER_LABELS.unavailable);
    if (v > 0) return cell(`${BROWSER_LABELS.better}${deltaText(r, col)}`, 'better', `${word}, ${t('fm.cp.better')}`);
    if (v < 0) return cell(`${BROWSER_LABELS.worse}${deltaText(r, col)}`, 'worse', `${word}, ${t('fm.cp.worse')}`);
    return cell(deltaText(r, col), 'same', word);
  };

  const chip = (label: string, pressed: boolean, on: () => void): HTMLElement => {
    const b = el(doc, 'button', { cls: 'fm-fchip', attrs: { 'aria-pressed': pressed }, text: label });
    b.addEventListener('click', () => { on(); void run(); });
    return b;
  };
  function drawFilters(): void {
    const tg = h.target();
    const kids: HTMLElement[] = [];
    const kind = tg !== null && tg.group === 'subsystem' ? kindAt(tg.index) : null;       // a subsystem slot is a kind: Core, Defensive, Offensive, Propulsion
    if (tg) kids.push(chip(`${BROWSER_LABELS.slot}: ${kind !== null ? kindName(kind) : BROWSER_LABELS.slotNames[tg.group]}`, slotOn, () => { slotOn = !slotOn; }));
    kids.push(chip(`${BROWSER_LABELS.meta}: ${BROWSER_LABELS.metaT2}`, metaOn, () => { metaOn = !metaOn; }));
    kids.push(chip(`${BROWSER_LABELS.fits} ${h.hullName()}`, fitsOn, () => { fitsOn = !fitsOn; }));
    const s = sort === 'dps' ? t('fm.ed.22.sort.dps') : `${sortPrefix}${t(`fm.ed.22.sort.${sort}`)}`;
    kids.push(chip(`${s}${BROWSER_LABELS.sortArrow}`, true, () => { sort = SORTS[(SORTS.indexOf(sort) + 1) % SORTS.length]!; }));
    replace(filters, kids);
    replace(hint, tg ? [el(doc, 'span', { cls: 'fm-small', text: t('fm.ed.22.hint', { slot: kind !== null ? `${kindName(kind)} ${t('fm.ed.lbl.slotWord.subsystem')}` : `${BROWSER_LABELS.slotNames[tg.group].toLowerCase()} ${tg.index + 1}` }) })] : []);
    drawReplaces(tg !== null && slotOn ? (h.installed?.() ?? null) : null);
  }
  /** The second hint row of a filled subsystem slot: what the pick replaces, and Remove. Gone when the slot chip is off or the slot is empty. */
  function drawReplaces(cur: { typeId: number; name: string; group: SlotGroup; index: number } | null): void {
    const hadFocus = replaces !== null && replaces.contains(doc.activeElement as Node | null);   // the row is rebuilt on each draw: keep the keyboard focus on Remove
    replaces?.remove(); replaces = null;
    if (cur === null) return;
    const rm = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], attrs: { type: 'button', 'aria-label': removeLabel(cur.name) }, text: removeText() });
    rm.addEventListener('click', () => { void (async () => { await h.remove?.({ group: cur.group, index: cur.index, typeId: cur.typeId }); if (!dead) input.focus(); })(); });
    replaces = el(doc, 'div', { cls: 'fm-mb-h' }, el(doc, 'span', { cls: 'fm-small', text: t('fm.mb.replaces', { module: cur.name }) }), rm);
    root.insertBefore(replaces, body);
    if (hadFocus) rm.focus();
  }

  const optionEls = (): HTMLElement[] => [...body.querySelectorAll('.fm-mbr')].filter((n) => n.getAttribute('role') === 'option') as HTMLElement[];
  function setActive(i: number | null, focus: boolean): void {
    active = i;
    optionEls().forEach((n, k) => { n.setAttribute('tabindex', k === i ? '0' : '-1'); n.setAttribute('aria-selected', String(k === i)); if (k === i && focus) n.focus(); });
  }
  const activeType = (): number | null => (active === null ? null : (rows[active]?.typeId ?? null));

  function draw(): void {
    drawFilters();
    const keep = activeType();
    const hadFocus = focusRow || body.contains(doc.activeElement as Node | null);
    focusRow = false;
    if (rows.length === 0) {
      const clear = el(doc, 'button', { cls: ['fm-btn', 'is-sm'], text: t('fm.ed.17.act.clear') });
      clear.addEventListener('click', () => { query = ''; input.value = ''; slotOn = false; metaOn = false; fitsOn = false; void run(); });
      replace(body, [el(doc, 'div', { cls: 'fm-msg', attrs: { 'data-tone': 'own', role: 'status' } },
        el(doc, 'p', { text: t('fm.ed.17') }), el(doc, 'div', { cls: 'fm-acts' }, clear))]);
      active = null;
      return;
    }
    const cols = el(doc, 'div', { cls: ['fm-mbr', 'is-cols'], attrs: { 'aria-hidden': true } },
      el(doc, 'span'), el(doc, 'span', { text: BROWSER_LABELS.module }),
      ...(['cpu', 'pg', 'cal', 'dps', 'ehp'] as const).map((c) => el(doc, 'span', { cls: 'fm-meta', text: t(`fm.ed.22.col.${c}`) })));
    const list = el(doc, 'div', { cls: 'fm-mb-l', attrs: { role: 'listbox', 'aria-label': BROWSER_LABELS.list } });
    rows.forEach((r, i) => {
      const slot = info.get(r.typeId)?.slot ?? null; const cal = info.get(r.typeId)?.calibration;
      const sub = slot === 'subsystem';                                          // a subsystem has no CPU, PG or calibration need: the cells show the dash
      const cur = h.installed?.()?.typeId === r.typeId && slotOn && h.target() !== null;
      const row = el(doc, 'div', { cls: 'fm-mbr', attrs: { 'data-tier': slot === null ? undefined : TIER[slot], role: 'option', tabindex: -1, 'aria-selected': false } },
        el(doc, 'span', { cls: 'fm-sli', attrs: { 'aria-hidden': true }, text: slot === null ? '' : BROWSER_LABELS.tiers[slot] }),
        el(doc, 'span', { cls: 'fm-nm' }, r.name, ...(cur ? [' ', el(doc, 'span', { cls: 'fm-bdg', attrs: { 'data-tone': 'own' }, text: t('fm.mn.5.current') })] : [])),
        el(doc, 'span', { cls: 'fm-meta', text: sub ? DASH : slot === 'rig' ? '' : formatNumber(r.cpu, 'tf') }), el(doc, 'span', { cls: 'fm-meta', text: sub ? DASH : slot === 'rig' ? '' : formatNumber(r.pg, 'MW') }),
        el(doc, 'span', { cls: 'fm-meta', text: sub ? DASH : slot === 'rig' && cal !== undefined ? formatNumber(cal) : '' }),
        deltaCell(r, 'dps'), deltaCell(r, 'ehp'));
      row.addEventListener('focus', () => { if (active !== i) setActive(i, false); });
      row.addEventListener('click', () => { setActive(i, true); void h.add(r.typeId, slot); });
      list.appendChild(row);
    });
    replace(body, [cols, list]);
    const at = keep === null ? -1 : rows.findIndex((r) => r.typeId === keep);
    setActive(at >= 0 ? at : 0, hadFocus);
  }

  async function run(): Promise<void> {
    const my = ++token;
    clearWait();
    ctl?.abort(); ctl = new AbortController();
    const signal = ctl.signal;
    const fit = h.fit();
    if (fit === null) { rows = []; draw(); return; }
    const tg = h.target();
    let items: ItemRow[] = [];
    try {
      items = (await app.engine().searchItems({
        ...(query.trim() === '' ? {} : { query: query.trim() }),
        ...(tg && slotOn ? { slot: tg.group, ...(subsystemSlotParam(tg) === undefined ? {} : { subsystemSlot: subsystemSlotParam(tg)! }) } : {}), ...(metaOn ? { metaGroups: [2] } : {}), ...(fitsOn ? { fitsHull: fit.hullTypeId } : {}), limit: LIMIT,
      })).items.filter((i) => i.slot !== null);
    } catch { items = []; }
    if (my !== token || dead) return;
    info = new Map(items.map((i) => [i.typeId, i]));
    const req = table.request(fit, tg, items, signal);
    rows = sortDeltas(req.rows, sort);
    draw();
    const done = await req.done;
    if (my !== token || dead) return;
    rows = sortDeltas(done, sort);
    draw();
  }

  const timers = h.clock ?? { setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms) as unknown as number, clearTimeout: (id: number | undefined) => { if (id !== undefined) globalThis.clearTimeout(id); } };
  function clearWait(): void { if (wait !== undefined) { timers.clearTimeout(wait); wait = undefined; } }
  input.addEventListener('input', () => {
    query = input.value;
    clearWait();
    wait = timers.setTimeout(() => { wait = undefined; if (!dead) void run(); }, DEBOUNCE_MS);
  });
  closeBtn.addEventListener('click', () => h.close());
  input.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && rows.length > 0) { e.preventDefault(); setActive(active ?? 0, true); } });
  body.addEventListener('keydown', (e) => {
    const n = optionEls().length;
    if (n === 0) return;
    const at = active ?? 0;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(n - 1, at + 1), true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (at === 0) input.focus(); else setActive(at - 1, true); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0, true); }
    else if (e.key === 'End') { e.preventDefault(); setActive(n - 1, true); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const r = rows[at]; if (r) void h.add(r.typeId, info.get(r.typeId)?.slot ?? null); }
  });

  void run();
  return {
    el: root,
    refresh() { focusRow = false; void run(); },
    focusSearch() { input.focus(); },
    retarget() { slotOn = true; focusRow = false; void run(); },
    destroy() { dead = true; token++; clearWait(); ctl?.abort(); },
  };
}
