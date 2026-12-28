// The Materials view of one project, as the board plugin-industry-materials.html draws it: the plan's buy list as rows (item, To buy, unit
// price, line total, where the price came from), the cost total, Copy multibuy for the game's multibuy window, and the notices. The page shows what the
// plan holds: the Stock, Running and To move sections fill from the claims, the unmatched running jobs and the haul list of the result, with "—" where
// the result has no figure (in stock, matched-job inputs); Reserved by names the higher-priority projects that hold the type (the
// runner's reserve, as on Tree) and a reserved type the plan still buys gets the shortfall warning. Every item name is an item cell (icon, copy); the
// buy list has the "prices from" header with My market and Refresh, a price line per row, and the head the savings hint. Prices are read when the page is
// shown and on Refresh, never from a price event, and nothing of them is stored. The price basis, haul plan, build-or-buy, surplus and the other-projects
// toggle are not ported (their data is not in the result, or they are kept off on purpose). Copy runs inside the click: `document.execCommand('copy')` on a hidden textarea; when the page refuses, a read-only field is selected and
// the user presses Ctrl+C. Every hook, class and state is declared below; test/design.test.ts holds them against the board. No HTML strings.
import type { AssetsSource } from '../assets/client.js';
import type { UnavailableState } from '../assets/types.js';
import { basisOf, entryOf, formulaBasis, marketReady } from '../prices/basis.js';
import type { Basis } from '../prices/basis.js';
import type { MarketCell, PriceCache, RequestOptions } from '../prices/cache.js';
import type { LadderStep, Market } from '../prices/depth.js';
import { lineCost } from '../prices/linecost.js';
import { hubOf } from '../prices/hubs.js';
import type { HubKey } from '../prices/hubs.js';
import type { StructureLane, StructureMarkets } from '../prices/structure.js';
import { formulasOf } from '../project/total.js';
import { FORMULAS_OFF_NOTE } from './formulas.js';
import type { Store } from '../store/store.js';
import type { PermissionsNamespace } from '@eve-cyno/plugin-api';
import { MyMarketControl } from './market.js';
import type { MarketDeps, Roster } from './market.js';
import { HUB_NAMES, iskFull } from './prices.js';
import type { Runner } from '../track/runner.js';
import { el, icon, iskShort } from './dom.js';
import { projNav } from './proj-nav.js';
import type { ProjPage } from './proj-nav.js';
import { legalFooter } from './legal.js';
import { IconLoader, bootIconPort, focusField, hubPrices, itemCell, levelsOf, priceCell, pxP, wholeSums } from './item.js';
import { agesBlock, copyInGesture, fmtInt, list, num, officialNotice, pageNotice, rebaselineNotice, rec } from './m7.js';
import { btn, chip, msg, plainError, savedErrText as errText } from './wizard-steps.js';
import { counted } from '../plural.js';

export const HOOKS = ['bar', 'back', 'mat-head', 'mat-count', 'section-buy', 'copy-multibuy', 'toast', 'mat-header', 'mat-row', 'mat-name', 'mat-qty', 'mat-price', 'mat-total', 'mat-source',
  'mat-vol', 'cost-total', 'section-stock', 'section-running', 'section-move', 'reserved-by', 'reserved-chip', 'shortfall-warn', 'change-priority', 'mat-estimate', 'estimate-chip', 'running-note', 'haul-total', 'msg-loading', 'msg-empty', 'msg-error', 'msg-noshare', 'open-assets', 'retry', 'new-project', 'copy-fallback', 'copy-field', 'copy-close',
  'price-refresh', 'savings-hint', 'age-jobs', 'age-stock', 'age-combined', 'age-src', 'rebaseline-notice', 'rebaseline-dismiss', 'official-install', 'official-help', 'official-scope'];
export const CLASSES = ['in-bar', 'in-title', 'in-sub', 'in-tools', 'in-btn', 'in-body', 'in-mh', 'in-mh-row', 'in-sec', 'in-rows', 'in-cols', 'in-mt', 'in-head', 'in-row', 'in-row-main',
  'in-name', 'in-num', 'in-dim', 'in-chip', 'in-tot', 'in-toast', 'in-copy', 'in-copyf', 'in-bact', 'in-msg', 'in-sk', 'in-skel', 'in-ages', 'in-age', 'in-agesum', 'in-agesrc',
  'in-notice', 'in-nact', 'in-ms', 'in-mst', 'in-mr', 'in-mv', 'in-note', 'in-mat-sub', 'in-ico', 'in-ctl', 'in-grow', 'in-pxline', 'in-save'];
export const STATES = ['esi', 'warn', 'blocked', 'manual'];

type Runs = Pick<Runner, 'latest' | 'asks' | 'answer' | 'runOnce' | 'noticeSeen'>;
export interface MaterialsDeps {
  runner: Runs & Partial<Pick<Runner, 'context'>>;
  store: Pick<Store, 'getProjectIndex' | 'getRev'>;
  projectId: string;
  nowMs: () => number;
  typeName?: (typeId: number) => string | undefined;
  /** Read once to learn whether stock can be read at all: "sharing-off" and "not-official" change what the view says. */
  assets: Pick<AssetsSource, 'places'>;
  /** Copies `text` inside the click; false when the page refused. Default: a hidden textarea and `execCommand('copy')`. */
  copy?: (text: string) => boolean;
  onBack?: () => void;
  /** The project sub-nav: open another page of the same project. */
  onNav?: (to: ProjPage) => void;
  onNewProject?: () => void;
  onOpenAssets?: () => void;
  onHelp?: () => void;
  /** The units of a type that higher-priority projects reserve, and their names in priority order; null when none (Tree's dependency). */
  reserved?: (typeId: number) => { units: number; by: readonly string[] } | null;
  /** Which of these reaction formulas nobody owns, with their names: the plan has to buy them, and the project total counts them. Null when nobody can be asked. */
  formulasToBuy?: (typeIds: readonly number[]) => Promise<ReadonlyMap<number, string> | null>;
  /** opens the priority editor for this project. Absent: the shortfall warning has no Change priority button. */
  onChangePriority?: (projectId: string) => void;
  /** The price reads. Absent: no price line, no market picker, no Refresh. */
  cache?: Pick<PriceCache, 'request' | 'cell' | 'on' | 'requestMarket' | 'marketCell'>;
  /** The Settings hub. */
  hub?: HubKey;
  /** The project's Home, read only: named beside Refresh; changed in Assumptions, never here. */
  readOnly?: MarketDeps['readOnly'];
  structures?: Pick<StructureMarkets, 'on' | 'request' | 'cell'>;
  permissions?: Pick<PermissionsNamespace, 'get' | 'request'>;
  characters?: Roster;
  gateway?: StructureLane;
}
export interface MaterialsView { ready: Promise<void>; refresh(): Promise<void>; dispose(): void }

interface Line { typeId: number; name: string; quantity: number; cost: number | null; warn: boolean; /** The price read is still running: no cost yet, and no chip. */ pending?: boolean }

/** The multibuy text for the game: one "Name quantity" line per row. */
export function multibuyText(steps: ReadonlyArray<{ typeId: number; quantity: number }>, names: ReadonlyMap<number, string>): string {
  return steps.map((s) => `${names.get(s.typeId) ?? `Type ${s.typeId}`} ${s.quantity}`).join('\n');
}

/** The unit price as the board writes it: millions as "25 M" or "1.5 M" (three digits, whole from 100 M), from a thousand whole, below that two decimals. */
export function priceStr(p: number): string {
  const m = p / 1e6;
  return Math.round(p) >= 1e6 ? (m >= 99.95 ? `${fmtInt(Math.round(m))} M` : `${Number(m.toPrecision(3))} M`) : Number(p.toFixed(2)) >= 1000 ? fmtInt(Math.round(p)) : p.toFixed(2);
}
/** What `need` units cost in hundredths of ISK, cheapest first; null when the steps hold less. */
function fillCost(steps: ReadonlyArray<LadderStep>, need: bigint): bigint | null {
  let left = need;
  let cost = 0n;
  for (const s of steps) {
    const take = s.qty < left ? s.qty : left;
    cost += take * s.price;
    left -= take;
    if (left === 0n) return cost;
  }
  return null;
}

/** Where the focus is, in words that survive a redraw: the hook, its row, its section and its label. */
export function placeOf(root: HTMLElement, node: Element): string {
  const hook = node.getAttribute('data-t') ?? '';
  const parts = [hook, hook === 'row-toggle' ? '' : node.getAttribute('aria-label') ?? ''];   // the fold toggle's label flips with its state
  for (let n: Node | null = node; n !== null && n !== root; n = n.parentNode) {
    const e = n as Element;
    const id = e.getAttribute('data-id');
    if (id !== null) parts.push(id);
    const t = e.getAttribute('data-t');
    if (t?.startsWith('section-') || t === 'mat-head' || t === 'tree-detail' || t === 'carried-list') parts.push(t);
  }
  return parts.join('|');
}

const TOAST_MS = 4000;
const GAME = ['in', 'game'].join('-');   // written joined so it is not read as a class name

export function mountMaterials(root: HTMLElement, d: MaterialsDeps): MaterialsView {
  const foot = legalFooter(root);
  const copy = d.copy ?? copyInGesture;
  const st = { error: null as string | null, loaded: false, dismissed: false, notice: undefined as string | undefined, stock: 'ok' as 'ok' | UnavailableState, fallback: null as string | null, toast: null as string | null };
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const icons = new IconLoader(bootIconPort());
  const item = (typeId: number, name: string, nameEl?: Node): HTMLElement =>
    itemCell(icons, { typeId, name, ...(nameEl === undefined ? {} : { nameEl }), ...(d.copy === undefined ? {} : { copy: d.copy }) });

  // The formulas to buy of the plan last read; none until the answer is there, and none when it cannot be had.
  let toBuy: ReadonlyMap<number, string> = new Map();
  /** The plan runs reactions and nobody could say who owns their formulas: the list holds none, and a note says so. */
  let formulasOff = false;
  /** The run whose formulas were asked for last, and the number of that read: an older answer that comes later does not count. */
  let formulasFor = '', formulasSeq = 0;
  // The price reads: only with a cache. `shown` is what the buy list shows now, the types asked for.
  const hub: HubKey = d.hub ?? 'jita';
  let shown: number[] = [];
  // The units each priced type needs over all the lines that show it.
  let needs = new Map<number, bigint>();
  const market = d.cache === undefined ? null : new MyMarketControl({
    cache: d.cache, hub,
    ...(d.readOnly === undefined ? {} : { readOnly: d.readOnly }), ...(d.structures === undefined ? {} : { structures: d.structures }),
    ...(d.permissions === undefined ? {} : { permissions: d.permissions }), ...(d.characters === undefined ? {} : { characters: d.characters }),
    ...(d.gateway === undefined ? {} : { gateway: d.gateway }),
  }, () => shown, () => draw());
  const offs = [d.cache?.on(() => draw()), d.structures?.on(() => draw())];
  let refreshBtn: HTMLElement | undefined;
  // The plan's price basis is the head revision's (B-PRICE). It is read once per head revision: the store hands out a deep copy.
  interface Priced {
    basis: Basis;
    /** `hub`: the basis market is the Settings hub, so the hub's cells are its cells; `read`: a station market asked for here; `none`: no market (a structure, which Materials cannot read, or no market basis). */
    market: { how: 'hub' } | { how: 'read'; ref: Market } | { how: 'none' };
  }
  let basisFor: { id: string; head: number; priced: Priced } | undefined;
  function basisNow(): Priced {
    const entry = d.store.getProjectIndex().find((e) => e.id === d.projectId);
    const head = entry?.headRev ?? -1;
    if (basisFor !== undefined && basisFor.id === d.projectId && basisFor.head === head) return basisFor.priced;
    const rev = entry === undefined ? null : d.store.getRev(d.projectId, entry.headRev);
    const basis = basisOf(rev?.input ?? {});
    const m = basis.side === 'market' ? basis.market : undefined;
    const priced: Priced = { basis, market: m === undefined || m.kind === 'structure' ? { how: 'none' }
      : m.kind === 'hub' && m.hub === hub ? { how: 'hub' }
      : { how: 'read', ref: m.kind === 'hub' ? hubOf(m.hub) : { region: m.regionId, station: m.stationId } } };
    if (rev !== null) basisFor = { id: d.projectId, head, priced };
    return priced;
  }

  /** Asks for what is shown. The readers refuse what is not due yet; `newer` (the Refresh button) also takes a newer order-book file. */
  function ask(o: RequestOptions = {}): void {
    if (disposed || d.cache === undefined || shown.length === 0) return;
    void d.cache.request(shown, o).then(() => draw(), () => draw());
    const m = basisNow().market;
    if (m.how === 'read') void d.cache.requestMarket(m.ref, shown, o).then(() => draw(), () => draw());
    void market?.demand(o).catch(() => undefined);
  }

  function controls(): HTMLElement[] {
    if (market === null) return [];
    market.sync();
    if (refreshBtn === undefined) {
      const b = el('button', { cls: 'in-btn', t: 'price-refresh', text: 'Refresh' });
      b.type = 'button';
      b.setAttribute('title', 'Asks again only for values past expiry');
      b.addEventListener('click', () => ask({ newer: true }));
      refreshBtn = b;
    }
    const ctl = el('div', { cls: 'in-ctl' });
    ctl.append(el('span', { cls: 'in-sub', text: `prices from ${HUB_NAMES[hub]}` }));
    if (market.label !== null) ctl.append(market.label);
    const entry = market.entryEl();
    if (entry !== null) ctl.append(entry);
    ctl.append(refreshBtn, el('span', { cls: 'in-grow' }));
    const out: HTMLElement[] = [ctl];
    if (market.notice !== '') {
      const note = el('p', { cls: 'in-note', text: market.notice });
      note.setAttribute('role', 'status');
      out.push(note);
    }
    const banner = market.bannerEl();
    if (banner !== null) out.push(banner);
    return out;
  }

  function priceLine(l: Line): HTMLElement | null {
    if (d.cache === undefined || market === null || !Number.isInteger(l.quantity)) return null;
    const c = d.cache.cell(l.typeId);
    const mine = market.view(l.typeId);
    if (!(c?.estimate || c?.buyOnly || c?.depth || mine.mine?.depth)) return null;
    const px = el('div', { cls: 'in-pxline' });
    px.append(priceCell({ hubName: HUB_NAMES[hub].split(' ')[0]!, need: needs.get(l.typeId)!, now: d.nowMs(), hub: hubPrices(c), ...mine }));
    return px;
  }

  /**
   * "Save X ISK at <market>": over the types my market covers within 5 price levels, what the hub's orders would ask less what mine
   * ask. A type split over lines is filled once, over their sum. A type the hub's orders cannot fill is not counted, nor is a line whose
   * quantity is not whole. Nothing while a read is missing or the market is in a structure state.
   */
  function savings(): HTMLElement | null {
    if (d.cache === undefined || market === null || !market.marketReadable()) return null;
    let total = 0n;
    let name = '';
    for (const [typeId, need] of needs) {
      const view = market.view(typeId);
      const theirs = view.mine?.depth;
      const base = d.cache.cell(typeId)?.depth;
      if (view.mineIsHub || !theirs || !base) return null;
      name = view.marketName;
      const mine = fillCost(levelsOf(theirs.ladder), need);
      const atHub = fillCost(base.ladder, need);
      if (mine !== null && atHub !== null) total += atHub - mine;
    }
    return total > 0n ? el('p', { cls: 'in-save', t: 'savings-hint', text: `Save ${pxP(total)} ISK at ${name}` }) : null;
  }

  function linesOf(res: Record<string, unknown>): { lines: Line[]; names: Map<number, string>; hasNodes: boolean } {
    const plan = rec(res.plan);
    const names = new Map<number, string>();
    const nodes = list(plan.nodes).map(rec);
    for (const n of nodes) { const id = num(n.typeId); const nm = typeof n.name === 'string' ? n.name : null; if (id !== null && nm !== null) names.set(id, nm); }
    const top = new Set(list(plan.warnings).map(rec).filter((w) => w.code === 'price_top_of_book').map((w) => num(w.typeId)));
    // Units of buy steps marked done or skipped on Build are no longer to buy. A buy step covers its whole type, so when the
    // plan splits a type over several lines the done units are used up line by line, never taken from each line in full.
    const gone = new Map<number, number>();
    for (const s of list(res.steps).map(rec)) {
      if (s.kind !== 'buy' || (s.state !== 'done' && s.state !== 'skipped')) continue;
      const id = num(s.typeId); const q = num(s.quantity);
      if (id !== null && q !== null && q > 0) gone.set(id, (gone.get(id) ?? 0) + q);
    }
    // B-PRICE: Track's runner sends no prices, so a line has no cost of its own; it is priced from the cache under the head revision's stored
    // basis, for display only (nothing priced is stored). A cost the result carries stays.
    const { basis, market: bmk } = basisNow();
    const lines: Line[] = [];
    // A formula to buy is one more line: one blueprint, priced as every other, except that a hub buy basis prices it at sell (formulaBasis).
    const formulas = toBuy.size === 0 ? [] : (formulasOf(plan) ?? []).filter((f) => toBuy.has(f.typeId));
    for (const f of formulas) if (!names.has(f.typeId)) names.set(f.typeId, toBuy.get(f.typeId)!);
    for (const b of [...list(plan.buyList).map(rec), ...formulas.map((f) => ({ typeId: f.typeId, quantity: 1, cost: undefined, formula: true }))]) {
      const typeId = num(b.typeId); const planned = num(b.quantity);
      const lineBasis = 'formula' in b ? formulaBasis(basis) : basis;
      if (typeId === null || planned === null || planned <= 0) continue;
      const used = Math.min(planned, gone.get(typeId) ?? 0);
      if (used > 0) gone.set(typeId, (gone.get(typeId) ?? 0) - used);
      const quantity = planned - used;
      if (quantity <= 0) continue;
      const c = num(b.cost);
      let cost = c === null || quantity === planned ? c : Math.round((c * quantity) / planned);
      let warn = top.has(typeId);
      let pending = false;
      if (c === null && d.cache !== undefined && Number.isInteger(quantity)) {
        const cell = d.cache.cell(typeId);
        // Under a market basis a hub number never stands in for a market that is not read: no entry until the market read lands. A basis
        // market that is the Settings hub is the hub's own cell; a structure is not read here: No price, never pending.
        const mc: MarketCell | undefined = bmk.how === 'read' ? d.cache.marketCell(bmk.ref, typeId)
          : bmk.how === 'hub' ? (cell === undefined ? undefined : { typeId, pending: cell.pending || (cell.estimate !== undefined && cell.depth === undefined && cell.error === undefined && cell.depthReason === undefined), ...(cell.depth ? { depth: cell.depth } : {}) }) : undefined;
        const e = basis.side === 'market' && !marketReady(mc, d.nowMs()) ? null : entryOf(lineBasis, cell, mc, d.nowMs());
        if (e === null) pending = bmk.how === 'none' && basis.side === 'market' ? false : basis.side === 'market' ? mc === undefined || mc.pending : cell === undefined || cell.pending;
        else {
          const lc = lineCost(e.entry, BigInt(quantity));
          if (lc.cost !== null) { cost = Number(lc.cost); warn = lc.warn === 'top'; }
        }
      }
      lines.push({ typeId, name: names.get(typeId) ?? d.typeName?.(typeId) ?? `Type ${typeId}`, quantity, cost, warn, ...(pending ? { pending } : {}) });
    }
    lines.sort((a, b) => a.name.localeCompare(b.name));
    return { lines, names, hasNodes: nodes.length > 0 };
  }

  const bar = (): HTMLElement => {
    const b = el('div', { cls: 'in-bar', t: 'bar' });
    const tools = el('div', { cls: 'in-tools' });
    tools.append(btn('back', 'Projects', { ico: 'back', on: () => d.onBack?.() }));
    b.append(el('span', { cls: 'in-title', text: 'Industry' }), el('span', { cls: 'in-sub', text: 'Materials' }), tools);
    return b;
  };
  const loading = (): HTMLElement => {
    const sk = el('div', { cls: 'in-sk', t: 'msg-loading' });
    sk.setAttribute('aria-busy', 'true');
    for (let i = 0; i < 5; i++) sk.append(el('div', { cls: 'in-skel' }));
    return sk;
  };
  const retry = (): HTMLElement => btn('retry', 'Try again', { on: () => { void refresh(); } });

  function head(res: Record<string, unknown>, count: number, hint: HTMLElement | null = null): HTMLElement {
    const entry = d.store.getProjectIndex().find((e) => e.id === d.projectId);
    const h = el('div', { cls: 'in-mh', t: 'mat-head' });
    const title = el('h3', { text: `${entry?.name ?? 'Project'}${entry?.summary.qty === undefined ? '' : ` × ${entry.summary.qty}`} · revision ${entry?.headRev ?? num(res.rev) ?? 0}` });
    const product = list(rec(res.plan).nodes).map(rec).find((n) => n.depth === 0);
    const typeId = num(product?.typeId);
    h.append(typeId === null ? title : item(typeId, typeof product?.name === 'string' ? product.name : nameOf(typeId, new Map()), title));
    const row = el('div', { cls: 'in-mh-row' });
    row.append(el('span', { cls: 'in-sub', t: 'mat-count', text: `${count} line${count === 1 ? '' : 's'} to buy` }));
    row.append(agesBlock(num(res.jobsAsOf) ?? 0, st.stock === 'ok' || st.stock === 'sharing-off' ? num(res.stockAsOf) ?? 0 : 0, d.nowMs()));
    h.append(row);
    if (hint !== null) h.append(hint);
    return h;
  }

  function sourceChip(l: Line): HTMLElement {
    if (l.cost === null) return l.pending === true ? el('span', { t: 'mat-source' }) : chip('mat-source', 'blocked', 'No price');
    return l.warn ? chip('mat-source', 'warn', 'Top of book') : chip('mat-source', 'esi', 'Priced');
  }

  function mrow(l: Line): HTMLElement {
    const r = el('div', { cls: 'in-row', t: 'mat-row' });
    r.setAttribute('data-id', String(l.typeId));
    const main = el('div', { cls: 'in-cols in-mt in-row-main' });
    const cell = (t: string, label: string, v: string, dim = false): HTMLElement => {
      const c = el('span', { cls: dim ? 'in-num in-dim' : 'in-num', t, text: v });
      c.setAttribute('data-l', label);
      return c;
    };
    const gap = l.pending === true ? '…' : '—';
    const name = el('span', { cls: 'in-name', t: 'mat-name', text: l.name });
    name.setAttribute('title', l.name);
    const src = el('span');
    src.setAttribute('data-l', 'Source');
    src.append(sourceChip(l));
    main.append(item(l.typeId, l.name, name), cell('mat-qty', 'To buy', fmtInt(l.quantity)),
      cell('mat-price', 'Unit price', l.cost === null ? gap : priceStr(l.cost / 100 / l.quantity), l.cost === null),
      cell('mat-total', 'Line total', l.cost === null ? gap : fmtInt(Math.round(l.cost / 100)), l.cost === null), src, cell('mat-vol', 'm³', '—', true));
    r.append(main);
    const px = priceLine(l);
    if (px !== null) r.append(px);
    return r;
  }

  function fallback(text: string): HTMLElement {
    const box = el('div', { cls: 'in-copy', t: 'copy-fallback' });
    box.setAttribute('role', 'status');
    const ta = el('textarea', { cls: 'in-copyf', t: 'copy-field' });
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.setAttribute('rows', '6');
    ta.setAttribute('aria-label', 'Multibuy list, selected for copying');
    const acts = el('span', { cls: 'in-bact' });
    acts.append(btn('copy-close', 'Close', { on: () => { st.fallback = null; draw(); } }));
    box.append(el('b', { text: 'Copy did not go through.' }), el('span', { text: 'The multibuy list below is selected. Press Ctrl+C to copy it, then paste it into the ' + GAME + ' multibuy.' }), ta, acts);
    return box;
  }

  function onCopy(text: string, n: number): void {
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    if (copy(text)) {
      st.fallback = null;
      st.toast = `Copied ${n} line${n === 1 ? '' : 's'} for the ${GAME} multibuy`;
      toastTimer = setTimeout(() => { st.toast = null; draw(); }, TOAST_MS);
      (toastTimer as { unref?: () => void }).unref?.();
    } else { st.toast = null; st.fallback = text; }
    draw();
    // Focus and select the field on the click that needed it, not on a later redraw.
    if (st.fallback !== null) {
      queueMicrotask(() => {
        const ta = root.querySelectorAll('[data-t="copy-field"]')[0] as HTMLTextAreaElement | undefined;
        try { if (ta) focusField(ta); } catch { /* the field is still selectable by hand */ }
      });
    }
  }

  function buy(res: Record<string, unknown>, lines: Line[]): HTMLElement[] {
    const kids: HTMLElement[] = [head(res, lines.length, savings())];
    const sec = el('section', { t: 'section-buy' });
    const h = el('div', { cls: 'in-sec' });
    h.append(el('h3', { text: 'Still to buy' }), el('span', { cls: 'in-sub', text: `${lines.length} line${lines.length === 1 ? '' : 's'}` }));
    const text = multibuyText(lines, new Map(lines.map((l) => [l.typeId, l.name])));
    h.append(btn('copy-multibuy', 'Copy multibuy', { ico: 'copy', on: () => onCopy(text, lines.length) }));
    sec.append(h);
    if (st.fallback !== null) sec.append(fallback(st.fallback));
    sec.append(...controls());
    const rows = el('div', { cls: 'in-rows' });
    const hd = el('div', { cls: 'in-cols in-mt in-head', t: 'mat-header' });
    for (const [label, n] of [['Item', false], ['To buy', true], ['Unit price', true], ['Line total', true], ['Source', false], ['m³', true]] as const) hd.append(el('span', { cls: n ? 'in-num' : undefined, text: label }));
    rows.append(hd);
    for (const l of lines) rows.append(mrow(l));
    sec.append(rows);
    const priced = lines.filter((l) => l.cost !== null);
    const unpriced = lines.length - priced.length;
    const sumH = priced.reduce((s, l) => s + (l.cost ?? 0), 0);   // cost is in hundredths of ISK
    const total = sumH / 100;
    const tot = el('div', { cls: 'in-tot', t: 'cost-total' });
    const bill = priced.length === 0 ? '—' : unpriced > 0 ? `at least ${iskShort(total)} · ${counted(unpriced, 'line')} without a price` : iskShort(total);
    const billEl = el('b', { text: bill });
    if (priced.length > 0) billEl.setAttribute('title', `${unpriced > 0 ? 'at least ' : ''}${iskFull(BigInt(Math.round(sumH)))} ISK`);
    tot.append(el('span', { text: 'Still to buy' }), billEl);
    sec.append(tot);
    kids.push(sec);
    return kids;
  }

  const nameOf = (id: number, names: Map<number, string>): string => names.get(id) ?? d.typeName?.(id) ?? `Type ${id}`;
  const sec = (t: string, title: string, sub: string, subT?: string): { s: HTMLElement; rows: HTMLElement } => {
    const s = el('section', { t });
    const h = el('div', { cls: 'in-sec' });
    h.append(el('h3', { text: title }), el('span', { cls: 'in-sub', t: subT, text: sub }));
    const rows = el('div', { cls: 'in-rows' });
    s.append(h, rows);
    return { s, rows };
  };
  const headRow = (kind: string, labels: ReadonlyArray<readonly [string, boolean]>): HTMLElement => {
    const hd = el('div', { cls: `in-cols ${kind} in-head` });
    for (const [label, n] of labels) hd.append(el('span', { cls: n ? 'in-num' : undefined, text: label }));
    return hd;
  };
  /** One row of a section: the name, then cells ("—" and dim where the result has no figure). */
  const secRow = (kind: string, id: number, name: string, cells: HTMLElement[]): HTMLElement => {
    const r = el('div', { cls: 'in-row', t: 'mat-row' });
    r.setAttribute('data-id', String(id));
    const main = el('div', { cls: `in-cols ${kind} in-row-main` });
    main.append(item(id, name), ...cells);
    r.append(main);
    return r;
  };
  const numCell = (label: string, v: string | null, dim = false, t?: string): HTMLElement => {
    const c = el('span', { cls: 'in-num', t, text: v ?? '—' });
    c.setAttribute('data-l', label);
    if (v === null || dim) c.setAttribute('data-dim', '1');
    return c;
  };
  const sumBy = (rows: ReadonlyArray<{ typeId: number | null; q: number | null }>): Map<number, number> => {
    const m = new Map<number, number>();
    for (const x of rows) if (x.typeId !== null && x.q !== null) m.set(x.typeId, (m.get(x.typeId) ?? 0) + x.q);
    return m;
  };

  /** Stock, Running and To move from the result: only figures it holds; the rest reads "—". A section with no rows is left out. */
  function extraSections(res: Record<string, unknown>, names: Map<number, string>): HTMLElement[] {
    const out: HTMLElement[] = [];
    const byName = (a: number, b: number): number => nameOf(a, names).localeCompare(nameOf(b, names));
    // In stock: the live stock of the revision's places, summed per type (display only); null before Track has a live read. No stock places, no stock (Track reads no place for an empty list).
    const liveStock = ((): Map<number, number> | null => {
      const live = d.runner.context?.(d.projectId)?.live;
      if (live === undefined) return null;
      const entry = d.store.getProjectIndex().find((e) => e.id === d.projectId);
      const rev = entry === undefined ? null : d.store.getRev(d.projectId, entry.headRev);
      const places = list(rec(rev?.input).stockPlaces).map(num).filter((p): p is number => p !== null);
      const m = new Map<number, number>();
      for (const r of live.stock ?? []) if (places.includes(r.placeId)) m.set(r.typeId, (m.get(r.typeId) ?? 0) + r.quantity);
      return m;
    })();
    // Stock: what this plan holds of each type (the open claims); in stock and reserved by are not in the result.
    const claims = sumBy(list(res.claimsOpen).map(rec).map((c) => ({ typeId: num(c.typeId), q: num(c.quantity) })));
    if (claims.size > 0) {
      const need = sumBy(list(rec(res.plan).nodes).map(rec).map((n) => ({ typeId: num(n.typeId), q: num(n.demand) })));
      const buy = sumBy(list(rec(res.plan).buyList).map(rec).map((b) => ({ typeId: num(b.typeId), q: num(b.quantity) })));
      const { s, rows } = sec('section-stock', 'In stock for this plan', 'Set aside by projects, counted before anything is bought');
      rows.append(headRow('in-mst', [['Item', false], ['In stock', true], ['Set aside for', false], ['For this plan', true], ['Need', true]]));
      for (const id of [...claims.keys()].sort(byName)) {
        const rsv = el('span', { t: 'reserved-by' });
        rsv.setAttribute('data-l', 'Set aside for');
        const held = d.reserved === undefined ? undefined : d.reserved(id);
        if (held !== undefined && held !== null && held.units > 0 && held.by.length > 0) {
          const c = chip('reserved-chip', 'warn', held.by.join(', '));
          c.setAttribute('title', 'Set aside for a project with a higher priority');
          rsv.append(c);
        } else rsv.append(el('span', { cls: 'in-dim', text: held === undefined ? '—' : 'none' }));
        const row = secRow('in-mst', id, nameOf(id, names), [numCell('In stock', liveStock === null ? null : fmtInt(liveStock.get(id) ?? 0)), rsv, numCell('For this plan', fmtInt(claims.get(id) ?? 0)), numCell('Need', need.has(id) ? fmtInt(need.get(id) ?? 0) : null, true)]);
        const buys = buy.get(id) ?? 0;
        if (held !== undefined && held !== null && held.units > 0 && held.by.length > 0 && buys > 0) {
          const w = el('p', { cls: 'in-note in-mat-sub', t: 'shortfall-warn',
            text: `${nameOf(id, names)}: ${held.by.join(', ')} (higher priority) has ${fmtInt(held.units)} set aside. This plan has ${fmtInt(claims.get(id) ?? 0)} and buys ${fmtInt(buys)}. ` });
          w.setAttribute('data-k', 'warn');
          if (d.onChangePriority !== undefined) w.append(btn('change-priority', 'Change priority', { on: () => d.onChangePriority?.(d.projectId) }));
          row.append(w);
        }
        rows.append(row);
      }
      out.push(s);
    }
    // Running: matched jobs' inputs are exact and come from the plan's own jobs (the engine's insideJobs holds only unmatched jobs, every entry an estimate).
    // Only types this plan needs are listed: the engine nets nothing else.
    const needed = new Set(list(rec(res.plan).nodes).map(rec).map((n) => num(n.typeId)));
    const live = new Set(list(res.jobs).map(rec).filter((j) => j.state === 'running' || j.state === 'ready').map((j) => String(j.id)));
    const matched = list(rec(res.plan).jobs).map(rec).filter((j) => live.has(String(j.id)));
    const inputsOf = (jobs: Array<Record<string, unknown>>): Map<number, number> => sumBy(jobs.flatMap((j) => list(j.inputs).map(rec).map((i) => ({ typeId: num(i.typeId), q: num(i.quantity) }))).filter((i) => needed.has(i.typeId)));
    const inside = list(res.insideJobs).map(rec);
    const exact = inputsOf(matched); const estim = inputsOf(inside);
    const ids = new Set([...exact.keys(), ...estim.keys()]);
    if (ids.size > 0) {
      const own = `${d.store.getProjectIndex().find((e) => e.id === d.projectId)?.name ?? 'Matched'} jobs, exact`;
      const nEst = inside.length;
      const { s, rows } = sec('section-running', 'Inside running jobs', `${counted(matched.length, 'matched job')} (exact), ${counted(nEst, 'job')} not in a plan (estimate)`);
      rows.append(headRow('in-mr', [['Item', false], [own, true], ['Jobs not in a plan, est.', true], ['Total', true]]));
      for (const id of [...ids].sort(byName)) {
        const e = exact.get(id); const t = estim.get(id);
        const cell = el('span', { cls: 'in-num' });
        cell.setAttribute('data-l', 'Jobs not in a plan, est.');
        cell.append(el('span', { t: 'mat-estimate', text: t === undefined ? '—' : fmtInt(t) }));
        if (t !== undefined) cell.append(document.createTextNode(' '), chip('estimate-chip', 'manual', 'est.'));
        rows.append(secRow('in-mr', id, nameOf(id, names), [numCell(own, e === undefined ? null : fmtInt(e)), cell, numCell('Total', fmtInt((e ?? 0) + (t ?? 0)))]));
      }
      if (nEst > 0) rows.append(el('p', { cls: 'in-note in-mat-sub', t: 'running-note', text: `The estimate covers the ${counted(nEst, 'running job')} that no pin links to a plan; it uses the ME of each blueprint, or ME 0 when the blueprint is not known, and counts only inputs this plan also needs.` }));
      out.push(s);
    }
    // To move: the haul list, m³ from the volume the engine gives (hundredths of a thousandth: m³ x 10,000).
    const hauls = list(rec(res.plan).haulList).map(rec);
    // Every haul line is its own units: the engine draws a line only from a stock place or a producer to the consumer's place and never
    // relays units through a middle place (eve-cyno-data industry/plan_stock.go addLine), so a type's legs sum.
    const legs = new Map<number, { q: number; v: number }>();
    for (const h of hauls) {
      const id = num(h.typeId); const q = num(h.quantity);
      if (id === null || q === null) continue;
      const was = legs.get(id) ?? { q: 0, v: 0 };
      legs.set(id, { q: was.q + q, v: was.v + (num(h.volumeE4) ?? 0) });
    }
    const units = new Map([...legs].map(([id, l]) => [id, l.q] as const));
    const vol = new Map([...legs].map(([id, l]) => [id, l.v] as const));
    if (units.size > 0) {
      const total = [...vol.values()].reduce((a, b) => a + b, 0) / 1e4;
      const { s, rows } = sec('section-move', 'To move', `${fmtInt(Math.round(total))} m³`, 'haul-total');
      rows.append(headRow('in-mv', [['Item', false], ['Units', true], ['m³ each', true], ['m³', true]]));
      for (const id of [...units.keys()].sort((a, b) => (vol.get(b) ?? 0) - (vol.get(a) ?? 0) || byName(a, b))) {
        const q = units.get(id) ?? 0; const v = vol.get(id) ?? 0;
        const each = v > 0 && q > 0 ? Number((v / 1e4 / q).toFixed(2)).toLocaleString('en-US', { maximumFractionDigits: 2 }) : null;
        rows.append(secRow('in-mv', id, nameOf(id, names), [numCell('Units', fmtInt(q)), numCell('m³ each', each), numCell('m³', v > 0 ? fmtInt(Math.round(v / 1e4)) : null)]));
      }
      out.push(s);
    }
    return out;
  }

  function draw(): void {
    if (disposed) return;
    // The tracker runs in the background: a draw after a new run shows its plan, so who owns the formulas is asked again, once per run.
    if (st.loaded && d.formulasToBuy !== undefined && formulasNow().key !== formulasFor) void readFormulas().then(() => { draw(); ask(); });
    // A redraw (a price landing, the toast leaving) keeps the focus: the same node when it stays, else the one in its place. Read before
    // building: the kept nodes (My market, Refresh) move into the new header, which blurs them.
    const held = document.activeElement as HTMLElement | null;
    const at = held !== null && root.contains(held) ? placeOf(root, held) : null;
    const run = d.runner.latest(d.projectId);
    const page: HTMLElement[] = [bar(), projNav('materials', d.onNav)];
    const notes: HTMLElement[] = [];
    const res = run !== undefined && run.ok ? rec(run.result) : {};
    const { lines, names, hasNodes } = linesOf(res);
    needs = wholeSums(lines);
    shown = [...needs.keys()];
    const body = (...x: HTMLElement[]): void => { const b = el('div', { cls: 'in-body' }); b.append(...x); page.push(b); };
    if (!st.loaded) page.push(loading());
    else if (run !== undefined && !run.ok) body(msg('error', 'msg-error', 'Could not read the plan', plainError(run.error), retry()));
    else if (run === undefined && st.error !== null) body(msg('error', 'msg-error', 'Could not read the plan', plainError(st.error), retry()));
    else if (run === undefined || !hasNodes) {
      body(msg('empty', 'msg-empty', 'No plan yet', 'Create a project and what is left to buy appears here.', btn('new-project', 'New project', { pri: true, on: () => d.onNewProject?.() })));
    } else {
      if (st.error !== null) notes.push(msg('error', 'msg-error', 'That did not work', plainError(st.error), retry()));
      if (st.stock === 'not-official') {
        notes.push(officialNotice('Materials: no stock is counted, so the list would buy every need in full. Install the signed build to read stock.', () => d.onHelp?.()));
      }
      { const rn = pageNotice(st, run, d.runner, d.projectId); if (rn !== undefined) notes.push(rebaselineNotice(rn, () => { st.dismissed = true; draw(); })); }
      if (st.stock === 'sharing-off') {
        notes.push(msg('warn', 'msg-noshare', 'Sharing is off in Assets', 'Industry sees quantities only at the places you tick. Nothing is ticked, so no stock is counted and the list buys every need in full.',
          btn('open-assets', 'Open Assets', { on: () => d.onOpenAssets?.() })));
      }
      if (formulasOff) notes.push(el('p', { cls: 'in-note', text: FORMULAS_OFF_NOTE }));
      if (notes.length > 0) body(...notes);
      if (lines.length === 0) {
        const sec = el('section', { t: 'section-buy' });
        const h = el('div', { cls: 'in-sec' });
        h.append(el('h3', { text: 'Still to buy' }));
        sec.append(h, msg('empty', 'msg-empty', 'Nothing to buy', 'Stock and running jobs cover every need of this plan. If a decision changes in Tree, this list fills again.'));
        page.push(head(res, 0), sec);
      } else page.push(...buy(res, lines));
      page.push(...extraSections(res, names));
    }
    if (st.toast !== null) {
      const t = el('div', { cls: 'in-toast', t: 'toast' });
      t.setAttribute('role', 'status');
      t.append(icon('check', 'in-ico'), document.createTextNode(st.toast));
      page.push(t);
    }
    root.replaceChildren(...page, foot);
    if (at === null) return;
    if (root.contains(held)) held!.focus();
    else (Array.from(root.querySelectorAll('[data-t]')) as HTMLElement[]).find((n) => placeOf(root, n) === at)?.focus();
  }

  async function readStock(): Promise<void> {
    try { const a = await d.assets.places(); st.stock = a.ok ? 'ok' : a.state; } catch { st.stock = 'failed'; }
  }
  /** The formulas of the reactions the latest run needs, and the key of that run. */
  function formulasNow(): { ids: number[]; key: string } {
    const run = d.runner.latest(d.projectId);
    const ids = run !== undefined && run.ok ? (formulasOf(rec(run.result).plan) ?? []).map((f) => f.typeId) : [];
    return { ids, key: `${run !== undefined && run.ok ? run.asOf : ''}|${ids.join()}` };
  }
  /** Asks who owns the formulas of the reactions the plan runs. A failed read lists none, and the page says so. */
  async function readFormulas(): Promise<void> {
    const { ids, key } = formulasNow();
    formulasFor = key;
    const seq = ++formulasSeq;
    const got = ids.length === 0 || d.formulasToBuy === undefined ? new Map<number, string>() : await d.formulasToBuy(ids).catch(() => null);
    if (seq !== formulasSeq) return;
    toBuy = got ?? new Map();
    formulasOff = got === null;
  }
  /** Reads the plan and the stock again. A failed read keeps its message across the next draw. */
  async function refresh(): Promise<void> {
    st.fallback = null;   // the field holds the list of the data it was built from
    try { await d.runner.runOnce({ also: [d.projectId] }); st.error = null; } catch (e) { st.error = errText(e); }
    await Promise.all([readStock(), readFormulas()]);
    st.loaded = true;
    draw();
    ask();
  }

  draw();
  const ready = (async (): Promise<void> => {
    await Promise.all([readStock(), readFormulas()]);
    st.loaded = true;
    if (d.runner.latest(d.projectId) === undefined) await refresh(); else { draw(); ask(); }
  })();
  return {
    ready, refresh,
    dispose(): void {
      disposed = true;
      market?.dispose();
      for (const off of offs) off?.();
      if (toastTimer !== undefined) clearTimeout(toastTimer);
      icons.dispose();
    },
  };
}
