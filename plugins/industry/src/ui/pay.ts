// The three tiles of Build or buy, as the board draws them: "You pay" (the plan total with the haul, and its Split table), "Done in"
// (the end of the last job with its date, the job count and the longest job) and "Buying it instead" (the whole item bought, or Not sold). Every
// figure comes from the engine's own plan; the Split rows are the plan total taken apart (materials, job fees, taxes, hauling) and sum to it.
import { el, iskShort } from './dom.js';
import { formulaNotes } from './formulas.js';
import { endOf, totalWithHaul } from './wizard-plan.js';
import type { FNode, FPlan } from './wizard-plan.js';
import { shortfallOf } from '../prices/basis.js';
import type { Shortfall } from '../prices/basis.js';
import type { PriceCell } from '../prices/cache.js';
import { dateText, lengthText } from './lane.js';
import type { Totals } from './change.js';
import type { NoEntryWhy } from '../prices/entry.js';

export const HOOKS = ['you-pay', 'done-in', 'buy-instead', 'pay-split', 'split-more'];
export const CLASSES = ['in-sum', 'in-tile', 'in-th', 'in-lab', 'in-big', 'in-n', 'in-was', 'in-tl', 'in-link', 'in-split', 'in-tbl', 'in-r', 'in-tot', 'in-dim'];
export const STATES: string[] = [];

export interface SplitRow { label: string; h: bigint }

/** HalfUp(x * t / d). */
const halfUp = (x: bigint, t: bigint, d: bigint): bigint => (2n * x * t + d) / (2n * d);

/**
 * The plan total taken apart. Taxes are what the engine's fee rates charge on each job's EIV (tax, SCC and alpha), job fees the rest of the
 * fees, materials the rest of the cost after the hauling the plan holds, hauling the packaged cost the plan carries plus its top-up, formulas the
 * priced reaction formulas the plan buys. The rows sum to the plan total with the haul. A plan with no cost has no rows.
 */
export function splitRows(plan: FPlan): SplitRow[] {
  if (plan.cost === null) return [];
  const fees = plan.cost.fees;
  const withFee = plan.jobs.filter((j) => j.fee !== undefined);
  const taxes = withFee.reduce((a, j) => a + halfUp(j.fee!.eiv, j.fee!.tax + j.fee!.scc + j.fee!.alpha, 10_000n), 0n);
  const builtIn = plan.haul?.builtIn ?? 0n;
  const rows: SplitRow[] = [{ label: 'Materials', h: plan.cost.total - (fees ?? 0n) - builtIn }];
  if (fees !== null) rows.push({ label: 'Job fees', h: fees - taxes });
  if (withFee.length > 0) rows.push({ label: 'Taxes', h: taxes });
  if (plan.haul !== null) rows.push({ label: 'Hauling', h: builtIn + plan.haul.topUp });
  const formulas = plan.formulas?.total ?? 0n;
  if (formulas > 0n) rows.push({ label: 'Formulas', h: formulas });
  return rows;
}

export const iskH = (h: bigint | null): string => iskShort(h === null ? null : Number(h) / 100);

/** One reason the total is missing: a price (`why`), or another reason in words (`reason`), which buying at another price does not fix. */
export interface NotPriced { name: string; why: NoEntryWhy | null; reason?: string }

export interface TilesOpts {
  plan: FPlan;
  names: ReadonlyMap<number, string>;
  /** Now in milliseconds: the date of the end. */
  now: number;
  /** The plan before the first change (shown as "was ..."), or null. */
  was: Totals | null;
  /** Whether the Split table is open. */
  open: boolean;
  onToggle: () => void;
  /** Buying the whole item instead: its cost, or why it has no price. */
  /** What keeps You pay a dash (names and why); the tile names up to three. */
  notPriced?: ReadonlyArray<NotPriced>;
  /** The price of a used stock on the plan's side, as the From stock column has it; absent, "Your stock covers" is not drawn. */
  stockPrice?: (l: StockLine) => bigint | null;
  /** Marks the plan's ghost nodes (inputs below a bought item): their stock is not counted. */
  isGhost?: (key: string) => boolean;
  /** The Split lists every formula without a price, not the first few. */
  all?: boolean;
  onAll?: () => void;
  instead: { cost: bigint | null; why: NoEntryWhy | null; name: string; hub: string; /** The price is still being read: a dash, not Not sold. */ loading?: boolean };
}

const tx = (s: string): Text => document.createTextNode(s);
const nspan = (s: string): HTMLElement => el('span', { cls: 'in-n', text: s });
const tile = (t: string, label: string, big: HTMLElement | string): { root: HTMLElement; th: HTMLElement; big: HTMLElement } => {
  const root = el('div', { cls: 'in-tile', t });
  const th = el('div', { cls: 'in-th' });
  const b = el('span', { cls: 'in-big' });
  th.append(el('span', { cls: 'in-lab', text: label }), b);
  if (typeof big === 'string') b.textContent = big; else b.append(big);
  root.append(th);
  return { root, th, big: b };
};
const NOT_PRICED: Record<NoEntryWhy, string> = { no_sell_orders: 'no sell orders', stale: 'the price read is out of date', unread: 'the order book could not be read' };

/** How many formulas without a price the Split lists before "N more". */
const SPLIT_BARE = 3;

function splitDialog(o: TilesOpts, total: bigint | null): HTMLElement {
  const dlg = el('div', { cls: 'in-split' });
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-label', 'You pay, split');
  const body = el('tbody');
  const row = (cls: string, label: string, value: string): void => {
    const tr = el('tr', cls === '' ? {} : { cls });
    tr.append(el('td', { text: label }), el('td', { cls: 'in-r in-n', text: value }));
    body.append(tr);
  };
  for (const r of splitRows(o.plan)) row('', r.label, iskH(r.h));
  row('in-tot', 'You pay', iskH(total));
  // The list of formulas without a price is short until "N more" opens the rest: no list that scrolls inside the dialog.
  const bare = (o.plan.formulas?.lines ?? []).filter((l) => l.cost === null);
  const shown = o.all === true ? bare : bare.slice(0, SPLIT_BARE);
  for (const l of shown) row('in-dim', `${l.name}: ${NOT_PRICED[l.why ?? 'unread']}, not counted`, '—');
  if (bare.length > SPLIT_BARE) {
    // One button opens the rest and closes it again, so the focus has a place to stay on when the page is drawn again.
    const hidden = bare.length - shown.length;
    const more = el('button', { cls: 'in-link', t: 'split-more', text: o.all === true ? 'Show fewer' : `${hidden} more ${hidden === 1 ? 'formula' : 'formulas'}` });
    more.type = 'button';
    more.addEventListener('click', () => { o.onAll?.(); });
    const tr = el('tr', { cls: 'in-dim' });
    const td = el('td', {});
    td.setAttribute('colspan', '2');
    td.append(more);
    tr.append(td);
    body.append(tr);
  }
  const tbl = el('table', { cls: 'in-tbl' });
  tbl.append(body);
  dlg.append(tbl);
  return dlg;
}

/** A stock the plan uses of one type: the quantity of the node's demand its stock covers. */
export interface StockLine { typeId: number; qty: number }

/**
 * The stock the plan uses, per node: the stock up to the demand, whole units. The one list the tile's "Your stock covers" line and the From stock
 * column's "(market ...)" amount (wizard-late brkOf) are both made from.
 */
export function stockLines(nodes: readonly Pick<FNode, 'typeId' | 'stock' | 'demand'>[]): StockLine[] {
  return nodes.map((n) => ({ typeId: n.typeId, qty: Math.min(n.stock, n.demand) })).filter((l) => l.qty > 0 && Number.isSafeInteger(l.qty));
}

/**
 * The price the From stock column puts on a used stock (shortfallOf: the hub's sell ladder walked for the quantity, or its bid): the one source of
 * both figures. It is the hub's own price; the column's other prices carry no hauling here either.
 */
export const hubStockPrice = (cell: (typeId: number) => PriceCell | undefined, now: number) => (l: StockLine): Shortfall => shortfallOf(l, { hub: cell(l.typeId), market: undefined }, now);

/** The sum of the amounts, null when there is none or one is unknown (an unpriced used type is never counted as 0). */
export const sumAll = (xs: ReadonlyArray<bigint | null>): bigint | null => (xs.length > 0 && xs.every((x) => x !== null) ? xs.reduce<bigint>((a, x) => a + (x ?? 0n), 0n) : null);

/**
 * What the stock covers, at the hub's own price on the plan's side, hauling not included (hundredths of ISK): the used quantity of each stocked node at `price`.
 * A node's buyCost is not used: the engine gives it for the part the stock does not cover (the whole demand with no stock, 0 or null when the stock
 * covers all of it), so no share of it is the value of the stock. Null when nothing is used or a used type has no price (the line is then not drawn).
 */
export function stockValue(plan: Pick<FPlan, 'nodes'>, price: (l: StockLine) => bigint | null, isGhost: (key: string) => boolean = () => false): bigint | null {
  // A ghost node (an input below a bought item) is not in the plan's cost: its stock is not used.
  const v = sumAll(stockLines(plan.nodes.filter((n) => !isGhost(n.key))).map(price));
  return v !== null && v > 0n ? v : null;
}

/** The three tiles in one `in-sum` section. */
export function tilesView(o: TilesOpts): HTMLElement {
  const { plan } = o;
  const total = totalWithHaul(plan);
  const sum = el('section', { cls: 'in-sum' });

  // You pay. A "was" that would read the same as the figure beside it is left out, here and at Done in.
  const pay = tile('you-pay', 'You pay', nspan(iskH(total)));
  if (o.was !== null && o.was.total !== null && iskH(o.was.total) !== iskH(total)) pay.th.append(el('span', { cls: 'in-was', text: `was ${iskH(o.was.total)}` }));
  const tl = el('div', { cls: 'in-tl' });
  const split = el('button', { cls: 'in-link', t: 'pay-split', text: o.open ? 'Hide split' : 'Split' });
  split.type = 'button';
  split.setAttribute('aria-expanded', o.open ? 'true' : 'false');
  split.addEventListener('click', () => { o.onToggle(); });
  tl.append(tx('Cost after stock '), nspan(iskH(total)), tx(' · '), split);
  pay.root.append(tl);
  for (const note of formulaNotes(plan)) pay.root.append(el('div', { cls: 'in-tl', text: note }));
  // A dash always says why: what has no price, or that the reads still run (an empty list). The wrapper keeps the line out of the CSS rule that
  // cuts a tile's own `.in-tl` to one line with an ellipsis.
  if (total === null && o.notPriced !== undefined) {
    const why = (w: NoEntryWhy | null): string => (w === null || w === 'no_sell_orders' ? `no sell orders in ${o.instead.hub}` : NOT_PRICED[w]);
    const shown = o.notPriced.slice(0, 3).map((x) => `${x.name} (${x.reason ?? why(x.why)})`);
    const advice = o.notPriced.some((x) => x.reason === undefined) ? ' Build it, or switch Prices to Jita buy.' : '';
    const more = o.notPriced.length - 3;
    const line = o.notPriced.length === 0 ? `Reading ${o.instead.hub} prices; the total follows.` : `Not priced: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.${advice}`;
    const wrap = el('div');
    wrap.append(el('div', { cls: 'in-tl', text: line }));
    pay.root.append(wrap);
  }
  const covered = o.stockPrice === undefined ? null : stockValue(plan, o.stockPrice, o.isGhost);
  if (covered !== null) {
    const sl = el('div', { cls: 'in-tl' });
    sl.append(tx('Your stock covers '), nspan(iskH(covered)), tx(' of it (counted free)'));
    pay.root.append(sl);
  }
  if (o.open) pay.root.append(splitDialog(o, total));

  // Done in
  const end = endOf(plan);
  const done = tile('done-in', 'Done in', end > 0 ? nspan(lengthText(end)) : '—');
  if (end > 0) {
    done.big.appendChild(tx(` · ${dateText(o.now + end * 1000, o.now)}`));
    if (o.was !== null && o.was.end > 0 && lengthText(o.was.end) !== lengthText(end)) done.th.append(el('span', { cls: 'in-was', text: `was ${lengthText(o.was.end)}` }));
    const longest = plan.jobs.reduce((m, j) => (j.seconds > m.seconds ? j : m), plan.jobs[0]!);
    const dl = el('div', { cls: 'in-tl' });
    dl.append(nspan(String(plan.jobs.length)), tx(` ${plan.jobs.length === 1 ? 'job' : 'jobs'} · longest job ${lengthText(longest.seconds)}, the ${o.names.get(longest.typeId) ?? `Type ${longest.typeId}`}`));
    done.root.append(dl);
  } else {
    done.root.append(el('div', { cls: 'in-tl', text: 'The plan has no job.' }));
  }

  // Buying it instead
  const i = o.instead;
  const buy = tile('buy-instead', 'Buying it instead', i.loading === true ? '—' : i.cost === null ? 'Not sold' : nspan(iskH(i.cost)));
  const bl = el('div', { cls: 'in-tl' });
  if (i.loading === true) bl.textContent = `Reading the ${i.name} price in ${i.hub}.`;
  else if (i.cost === null) bl.textContent = i.why === 'no_sell_orders' || i.why === null ? `No ${i.name} sell orders in ${i.hub}.` : `${i.name} in ${i.hub}: ${NOT_PRICED[i.why]}.`;
  else if (total !== null) bl.textContent = i.cost > total ? `Building saves ${iskH(i.cost - total)}` : i.cost < total ? `Buying saves ${iskH(total - i.cost)}` : 'Building and buying cost the same';
  buy.root.append(bl);

  sum.append(pay.root, done.root, buy.root);
  return sum;
}

