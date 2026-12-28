// The one line about Home prices that are not Home prices, the same on Build or buy and on Review: how many items have none and why, and the age of
// the Home orders used past their time. It follows the reads and the clock without a new plan. What it calls unread is what `totalLacks` counts (homeUnread).
import { counted } from '../plural.js';
import { HUB_LABEL, homeIsHub, homeUnread } from '../prices/basis.js';
import { freshUntil } from '../prices/cache.js';
import type { Timer } from '../prices/gateway.js';
import type { MyMarket } from '../store/schema.js';
import type { Live } from '../plan/snapshots.js';
import { nameOf } from './market.js';
import { ageText } from './dom.js';
import { homeBooks, pricedFrom } from './wizard-plan.js';
import type { FPlan, HomeBook } from './wizard-plan.js';
import type { Ctx } from './wizard-steps.js';

const SIGN_IN = 'Home is a structure market: sign in with market access to use its orders.';
/** How often the age in the line moves on (ms). */
const AGE_MS = 60_000;

/**
 * What the Home market lacks for `ids` in a plan made with `live`: books that failed, that are not read yet and that have too many orders; and the
 * orders used past their age. `failed` and `waiting` together are the types `totalLacks` counts for Home. `taken`: the books as the plan was made with them.
 */
export function homeCounts(ids: readonly number[], live: Pick<Live, 'home' | 'now'>, books: ReadonlyMap<number, HomeBook>, now: number, taken: ReadonlyMap<number, HomeBook> = books): { failed: number; waiting: number; large: number; aged: number; oldest: number; nextAt: number } {
  const n = { failed: 0, waiting: 0, large: 0, aged: 0, oldest: Infinity, nextAt: Infinity };
  for (const t of ids) {
    const used = live.home?.get(t), book = books.get(t);
    if (homeUnread(used, live.now)) { if (book?.bad !== undefined && !book.pending) n.failed++; else n.waiting++; continue; }
    if (used?.depth === undefined) { n.large++; continue; }
    // The plan may hold the book under a later end (homeCells): its own end is on the cell it came from, or on what the plan took when a newer book is there.
    const until = [book, taken.get(t)].find((x) => x?.at === used.depth!.fetchedAt)?.until ?? freshUntil({ ...used.depth, expiresAt: used.depth.fetchedAt });
    if (now < until) n.nextAt = Math.min(n.nextAt, until);
    else { n.aged++; n.oldest = Math.min(n.oldest, Date.parse(used.depth.fetchedAt)); }
  }
  return n;
}

/** The Home market of the draft when it is not the hub the plan prices at; undefined when there is nothing to say about Home prices. */
function secondHome(c: Ctx): MyMarket | undefined {
  const basis = c.s.basis, home = basis?.home;
  return basis === null || home === undefined || homeIsHub(home, basis.hub) || (home.kind === 'hub' && home.hub === (c.deps.hub ?? 'jita')) ? undefined : home;
}

/** A Home market of its own that can be read here. */
const readsHome = (c: Ctx): boolean => { const home = secondHome(c); return home !== undefined && (home.kind === 'structure' ? c.deps.structures : c.deps.prices.requestMarket) !== undefined; };

/** How many Home books of `ids` the first plan does not wait for any more: read and young, or failed. Nothing to count without a Home market of its own. */
export function homeProgress(c: Ctx, ids: Iterable<number>): { n: number; m: number } {
  const all = [...new Set(ids)];
  if (!readsHome(c)) return { n: 0, m: 0 };
  const now = c.deps.clock.now();
  return { n: [...homeBooks(c, all).values()].filter((x) => !x.pending && (x.bad !== undefined || (x.until !== undefined && now < x.until))).length, m: all.length };
}

/** The Home books of a drawn plan: how many were read or failed, of how many. One read before counts, also when it is read again; an item with an own price needs none. */
export function homeRead(c: Ctx, plan: FPlan): { n: number; m: number; failed: number } {
  const pin = pricedFrom(plan)?.pin;
  // A refused market prices no item: nothing is waited for, and the line about Home prices says so.
  if (!readsHome(c) || pin?.refused === true) return { n: 0, m: 0, failed: 0 };
  const own = pin?.live.ownPrices ?? {};
  const books = [...homeBooks(c, plan.typeIds.filter((t) => !Object.hasOwn(own, String(t)))).values()];
  const settled = books.filter((x) => x.at !== undefined || !x.pending);
  return { n: settled.length, m: books.length, failed: settled.filter((x) => x.at === undefined && x.bad !== undefined && x.bad !== 'depth_too_large').length };
}

/** The line for `plan`, or null when every Home price is one; `nextAt` is when the time alone changes it. */
export function homeLine(c: Ctx, plan: FPlan): { readonly text: string | null; readonly nextAt: number | null } {
  const none = { text: null, nextAt: null };
  const home = secondHome(c), pin = pricedFrom(plan)?.pin, hubKey = c.deps.hub ?? 'jita';
  if (home === undefined || pin === undefined) return none;
  const hub = HUB_LABEL[hubKey];
  if (pin.refused) {
    const name = nameOf(home);
    const why = pin.why === 'no_access' ? `no market access at ${name}` : pin.why === 'gone' ? `${name} was not found` : pin.why === 'too_large' ? `${name} has too many orders to read` : null;
    return { text: why === null ? SIGN_IN : `Home prices: ${why}; all items use ${hub} prices.`, nextAt: null };
  }
  const now = c.deps.clock.now();
  const ids = plan.typeIds.filter((t) => !Object.hasOwn(pin.live.ownPrices ?? {}, String(t)));
  const { failed, waiting, large, aged, oldest, ...at } = homeCounts(ids, pin.live, homeBooks(c, ids), now, pin.homeSeen);
  let nextAt = at.nextAt;
  const parts = ([[failed, 'could not be read', 'could not be read'], [waiting, 'is not read yet', 'are not read yet'], [large, 'has too many orders to read', 'have too many orders to read']] as const)
    .filter(([n]) => n > 0).map(([n, one, many], i) => `${i === 0 ? counted(n, 'item') : String(n)} ${n === 1 ? one : many}`);
  const said: string[] = [];
  if (parts.length > 0) said.push(`${parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`}; ${failed + waiting + large === 1 ? 'it uses' : 'they use'} ${hub} prices.`);
  if (aged > 0) { said.push(`${counted(aged, 'item')} ${aged === 1 ? 'uses' : 'use'} old Home orders, read ${ageText(Math.max(0, now - oldest))}.`); nextAt = Math.min(nextAt, now + AGE_MS); }
  return { text: said.length === 0 ? null : `Home prices: ${said.join(' ')}`, nextAt: Number.isFinite(nextAt) ? nextAt : null };
}

const timerDefault: Timer = { set: (fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?: () => void }).unref?.(); return h; }, clear: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>); } };

/** Keeps the line of the plan on screen up to date; `make` draws it and `place` puts it on the page when it appears after the drawing. */
export function homeNote(c: Ctx, make: (text: string) => HTMLElement, place: (note: HTMLElement) => void): { draw(plan: FPlan): HTMLElement[]; stop(): void } {
  const timer = c.deps.timer ?? timerDefault;
  let plan: FPlan | null = null, node: HTMLElement | null = null, text: string | null = null, handle: unknown = null, stopped = false;
  const hold = (): void => { if (handle !== null) timer.clear(handle); handle = null; };
  const sync = (put: boolean): void => {
    hold();
    if (stopped || plan === null) return;
    const line = homeLine(c, plan);
    if (!put || line.text !== text) {
      if (put) node?.remove();
      text = line.text;
      node = text === null ? null : make(text);
      if (put && node !== null) place(node);
    }
    if (line.nextAt !== null) handle = timer.set(() => { handle = null; sync(true); }, Math.max(1_000, line.nextAt - c.deps.clock.now()));
  };
  // Listens only while the draft has a Home market of its own.
  let offs: ((() => void) | undefined)[] | null = null;
  const listen = (on: boolean): void => {
    if (on === (offs !== null)) return;
    if (on) offs = [c.deps.prices.on?.call(c.deps.prices, () => sync(true)), c.deps.structures?.on(() => sync(true))];
    else { for (const off of offs!) off?.(); offs = null; }
  };
  return {
    draw: (p) => { plan = p; sync(false); listen(!stopped && secondHome(c) !== undefined); return node === null ? [] : [node]; },
    stop: () => { stopped = true; hold(); listen(false); },
  };
}
