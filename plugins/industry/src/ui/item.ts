// The item cell of the shell board: the type icon (API 1.34.0 `images.typeIcon`, a placeholder without it), the name as text and a copy button, with
// the "Copied" toast and, when the copy is refused, the name selected in a field for Ctrl+C.
import { aging, setOld, setText } from './ages.js';
import type { ImagesNamespace } from '@eve-cyno/plugin-api';
import type { Depth, LadderStep } from '../prices/depth.js';
import type { BuyOnly, Estimate } from '../prices/hubs.js';
import { ageText, el, grp, icon } from './dom.js';
import { copyInGesture } from './m7.js';

export const HOOKS = ['item', 'item-ico', 'copy-name', 'toast', 'name-fallback', 'name-field', 'name-close', 'px', 'px-sell', 'px-buy', 'px-mine', 'px-tip', 'px-level', 'px-need', 'px-age'];
export const CLASSES = ['in-item', 'in-thumb', 'in-itx', 'in-itn', 'in-name', 'in-copy-name', 'in-ico', 'in-toast', 'in-copy', 'in-copyf', 'in-copyf-name', 'in-btn', 'in-body', 'in-pxw', 'in-px', 'in-px-v', 'in-px-tip', 'in-lvl', 'in-lvlh', 'in-need', 'in-agechip'];
export const STATES = ['wait', 'ready', 'thin', 'estimate', 'off', 'empty'];

export type IconVariant = 'icon' | 'bp' | 'bpc';
export type TypeIconCall = (p: { typeId: number; variant?: IconVariant; size?: 32 | 64 }) => Promise<string | null>;
// The build fails when TypeIconCall and the plugin API's typeIcon differ in a parameter, an optional field, a union member or the answer.
type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Holds<T extends true> = T;
export type TypeIconMatchesApi = Holds<Exact<[Parameters<TypeIconCall>[0], ReturnType<TypeIconCall>], [Parameters<ImagesNamespace['typeIcon']>[0], ReturnType<ImagesNamespace['typeIcon']>]>>;

/** The only form the API documents, and the only one that becomes an `img` source. */
const iconData = (v: unknown): string | null => (typeof v === 'string' && /^data:image\/(png|jpeg);base64,/.test(v) ? v : null);

/** API 1.34.0 `images.typeIcon`, or null on a host without it (app 0.4.0, API 1.33.0: the namespace is absent). */
export function typeIconPort(api: unknown): TypeIconCall | null {
  let fn: unknown;
  try { fn = (api as { images?: { typeIcon?: unknown } } | null | undefined)?.images?.typeIcon; } catch { return null; }
  if (typeof fn !== 'function') return null;
  const call = fn as (p: unknown) => Promise<unknown>;
  return async p => {
    try { return iconData(await call(p)); }
    catch { return null; } // any refusal (not_permitted on an older host, rate_limited, bad_params): the placeholder
  };
}

/** The picture of what an industry job makes: copying (5) and invention (8) give a copy, research (3, 4) an original. */
export const activityVariant = (activity: number): IconVariant => (activity === 5 || activity === 8 ? 'bpc' : activity === 3 || activity === 4 ? 'bp' : 'icon');
/** The same, for a plan node: the type of an invention, copy or research node is a blueprint. */
export const kindVariant = (kind: unknown): IconVariant => (kind === 'invention' || kind === 'copy' ? 'bpc' : kind === 'research' ? 'bp' : 'icon');

let detected: TypeIconCall | null = null;
/** main.ts sets the port it detected at boot; every page's IconLoader takes it from `bootIconPort`. */
export function setIconPort(port: TypeIconCall | null): void { detected = port; }
export function bootIconPort(): TypeIconCall | null { return detected; }

const IN_FLIGHT = 4, KEPT = 512, NULL_MS = 60_000, MARGIN = '200px';
interface Want { key: string; typeId: number; variant: IconVariant }

const placeholder = (variant: string): SVGSVGElement => icon(variant === 'icon' ? 'cube' : 'sheet', 'in-ico');

function blank(slot: Element, variant: string): void {
  slot.setAttribute('data-s', 'wait');
  slot.replaceChildren(placeholder(variant));
}

function paint(slot: Element, url: string, broken: () => void): void {
  const img = el('img');
  img.setAttribute('alt', '');
  img.addEventListener('error', () => { // never a broken image
    if (img.parentNode !== slot) return; // a late error of a picture the slot no longer shows
    broken();
    blank(slot, slot.getAttribute('data-v') ?? 'icon');
  });
  img.setAttribute('src', url);
  slot.setAttribute('data-s', 'ready');
  slot.replaceChildren(img);
}

/** One per page. Asks only for slots near the view, 4 at a time, and remembers 512 answers; without a port it does nothing. */
export class IconLoader {
  private readonly now: () => number;
  private readonly kept = new Map<string, { url: string | null; at: number }>(); // oldest first
  private readonly asked = new Map<string, Element[]>(); // queued or in flight: the slots waiting for each
  private readonly queue: Want[] = [];
  private unseen = new WeakMap<Element, Want>();
  private readonly shows = new WeakMap<Element, string>(); // the key each slot is for now: a late answer for another is not painted
  private readonly observer: IntersectionObserver | null = null;
  private active = 0;
  private disposed = false;

  constructor(private readonly port: TypeIconCall | null, o: { now?: () => number } = {}) {
    this.now = o.now ?? (() => Date.now());
    if (port === null || typeof IntersectionObserver !== 'function') return;
    this.observer = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.target.isConnected === false) { this.forget(e.target); continue; } // a redraw removed it before it was seen
        const w = e.isIntersecting ? this.unseen.get(e.target) : undefined;
        if (w === undefined) continue;
        this.forget(e.target);
        this.want(e.target, w);
      }
    }, { rootMargin: MARGIN });
  }

  /** Draws the picture of a type into `slot`, now if it is remembered, else when the slot comes into view. */
  load(slot: Element, typeId: number, variant: IconVariant = 'icon'): void {
    if (this.port === null || this.disposed) return;
    const w: Want = { key: `${typeId}:${variant}`, typeId, variant };
    const before = this.shows.get(slot);
    this.shows.set(slot, w.key);
    if (before !== undefined && before !== w.key) { // the slot is reused: its old picture goes
      slot.setAttribute('data-v', variant);
      blank(slot, variant);
    }
    if (this.observer === null || this.recall(w.key) !== undefined) { this.forget(slot); this.want(slot, w); return; }
    this.unseen.set(slot, w);
    this.observer.observe(slot);
  }

  /** For the page's unmount: stops watching, drops what is queued and paints nothing that is still on its way. */
  dispose(): void {
    this.disposed = true;
    this.observer?.disconnect();
    this.unseen = new WeakMap();
    this.queue.length = 0;
    this.asked.clear();
  }

  /** For a page that rebuilds its rows: lets go of every slot of the last draw. The answers, and what is on its way, are kept. */
  release(): void {
    this.observer?.disconnect();
    this.unseen = new WeakMap();
    for (const slots of this.asked.values()) slots.length = 0;
  }

  private forget(slot: Element): void {
    if (this.unseen.delete(slot)) this.observer?.unobserve(slot);
  }

  private paintIf(slot: Element, key: string, url: string): void {
    if (this.shows.get(slot) === key) paint(slot, url, () => { this.kept.delete(key); });
  }

  private recall(key: string): { url: string | null } | undefined {
    const a = this.kept.get(key);
    if (a === undefined) return undefined;
    this.kept.delete(key);
    if (a.url === null && this.now() - a.at >= NULL_MS) return undefined;
    this.kept.set(key, a);
    return a;
  }

  private want(slot: Element, w: Want): void {
    const a = this.recall(w.key);
    if (a !== undefined) { if (a.url !== null) this.paintIf(slot, w.key, a.url); return; }
    const waiting = this.asked.get(w.key);
    if (waiting !== undefined) { waiting.push(slot); return; }
    this.asked.set(w.key, [slot]);
    this.queue.push(w);
    this.pump();
  }

  private pump(): void {
    const port = this.port;
    while (port !== null && this.active < IN_FLIGHT) {
      const w = this.queue.shift();
      if (w === undefined) return;
      this.active++;
      void Promise.resolve()
        .then(() => port({ typeId: w.typeId, variant: w.variant, size: 64 }))
        .then(iconData, () => null)
        .then(url => this.done(w.key, url));
    }
  }

  private done(key: string, url: string | null): void {
    this.active--;
    this.kept.set(key, { url, at: this.now() });
    if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!);
    if (url !== null) for (const slot of this.asked.get(key) ?? []) this.paintIf(slot, key, url);
    this.asked.delete(key);
    this.pump();
  }
}

/** The icon slot alone: the placeholder, and the picture once `icons` has it. */
export function itemThumb(icons: IconLoader, typeId: number, variant: IconVariant = 'icon'): HTMLSpanElement {
  const slot = el('span', { cls: 'in-thumb', t: 'item-ico' });
  slot.setAttribute('data-s', 'wait');
  slot.setAttribute('data-v', variant);
  slot.setAttribute('aria-hidden', 'true');
  slot.append(placeholder(variant));
  icons.load(slot, typeId, variant);
  return slot;
}

// The toast and the Ctrl+C field are one message at a time. A page redraw (any of them replaces or rebuilds its body) would drop or bury it,
// so while it shows, the tree under `anchor` is watched and the message is put back at the end of a live body of the same page. The page is
// the element a redraw keeps (`pageOf`); once it is off the page root the user has left, and the message goes.
interface Shown { box: HTMLElement; anchor: Element; page: Element; panel: Element; name: string; field?: HTMLInputElement; watch?: MutationObserver }
let shown: Shown | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
function clearShown(): void {
  clearTimeout(timer);
  shown?.watch?.disconnect();
  shown?.box.remove();
  shown = null;
}

const hasClass = (e: Element, c: string): boolean => (e.getAttribute('class') ?? '').split(' ').includes(c);

/** The element ancestors of `from`, nearest first: never a Document or a fragment. */
function above(from: Element): Element[] {
  const out: Element[] = [];
  for (let n = from.parentNode; n !== null && (n.nodeType ?? 1) === 1; n = n.parentNode) out.push(n as Element);
  return out;
}

const isRoot = (e: Element): boolean => hasClass(e, 'in'); // the page root of static/main.html, the only `.in`

/** The page body that holds `from` (where the board draws the toast), else the wizard body or the page root, else its parent. */
function panelOf(from: Element): Element | null {
  const up = above(from);
  return up.find(n => hasClass(n, 'in-body')) ?? up.find(n => hasClass(n, 'in-wiz') || isRoot(n)) ?? up[0] ?? null;
}

/**
 * The page `from` is on, kept across that page's redraws: the shell tab's `.in-panel` (shell.ts keeps one per tab and moves it in and out of
 * the body), else the child of the page root it is under (the box track-pages.ts draws each page into, the wizard's `.in-wiz`), else the root.
 */
function pageOf(up: Element[], anchor: Element): Element {
  return up.find(n => hasClass(n, 'in-panel')) ?? up[up.indexOf(anchor) - 1] ?? anchor;
}

/** A copy button for `name` that is under `within`. */
const liveButton = (within: Element, name: string): HTMLElement | undefined =>
  Array.from(within.querySelectorAll<HTMLElement>('[data-t="copy-name"]')).find(b => b.getAttribute('aria-label') === `Copy ${name}`);

/** The end of `panel`; the Fenris Creations footer stays the last child of the page root. */
function put(panel: Element, box: Element): void {
  const foot = Array.from(panel.childNodes).find(n => (n as Element).getAttribute?.('class') === 'in-fc');
  if (foot === undefined) panel.appendChild(box);
  else panel.insertBefore(box, foot);
}

function inPlace(s: Shown): boolean {
  if (!s.anchor.contains(s.box)) return false;
  const next = s.box.nextSibling as Element | null;
  return next === null || next.getAttribute?.('class') === 'in-fc';
}

function keep(s: Shown): void {
  if (shown !== s) return;
  if (!s.anchor.contains(s.page)) { clearShown(); return; } // another tab, the wizard, another page of the project: never carried along
  if (inPlace(s)) return;
  if (!s.anchor.contains(s.panel)) {
    const button = liveButton(s.page, s.name);
    s.panel = (button && panelOf(button))
      ?? Array.from(s.page.querySelectorAll('[class]')).find(n => hasClass(n, 'in-body') || hasClass(n, 'in-wiz'))
      ?? s.page;
  }
  // Read before the move, which blurs: focus goes back to the field unless the user is somewhere else.
  const at = document.activeElement;
  const mayFocus = at === null || at === document.body || s.box.contains(at);
  put(s.panel, s.box);
  if (s.field && mayFocus) focusField(s.field);
}

function show(box: HTMLElement, from: HTMLElement, name: string, field?: HTMLInputElement): void {
  const panel = panelOf(from);
  if (panel === null) return;
  const up = above(from);
  const anchor = up.find(isRoot) ?? up[up.length - 1]!;
  const s: Shown = { box, anchor, page: pageOf(up, anchor), panel, name, ...(field ? { field } : {}) };
  put(panel, box);
  shown = s;
  if (typeof MutationObserver !== 'function') return;
  s.watch = new MutationObserver(() => keep(s));
  s.watch.observe(s.anchor, { childList: true, subtree: true });
}

/** Takes the "Copied" toast away (an error toast replaces it); the refused copy's field stays. */
export function dropCopied(): void {
  if (shown && !shown.field) clearShown();
}

/** Brings a refused copy's field to the player: focused where it is, scrolled into view only as far as needed, its text selected. */
export function focusField(field: HTMLInputElement | HTMLTextAreaElement): void {
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: 'nearest' });
  field.select();
}

/** Copies `name` inside the click on `from`, then says "Copied"; a refused copy leaves the name selected for Ctrl+C. */
export function copyName(name: string, from: HTMLElement, copy: (text: string) => boolean = copyInGesture): boolean {
  const ok = copy(name);
  clearShown();
  if (ok) {
    // One toast at a time: an error toast in this panel outranks "Copied".
    if (panelOf(from)?.querySelector('[data-t="toast-error"]')) return true;
    const toast = el('div', { cls: 'in-toast', t: 'toast' });
    toast.setAttribute('role', 'status');
    toast.append(icon('check', 'in-ico'), document.createTextNode('Copied'));
    show(toast, from, name);
    timer = setTimeout(clearShown, 1000);
    (timer as { unref?: () => void }).unref?.();
    return true;
  }
  const box = el('div', { cls: 'in-copy', t: 'name-fallback' });
  const field = el('input', { cls: 'in-copyf in-copyf-name', t: 'name-field' });
  field.setAttribute('readonly', '');
  field.setAttribute('value', name);
  field.value = name;
  field.setAttribute('aria-label', 'Item name, selected');
  const close = el('button', { cls: 'in-btn', t: 'name-close', text: 'Close' });
  close.addEventListener('click', () => {
    const anchor = shown?.anchor;
    clearShown();
    (anchor?.contains(from) ? from : anchor && liveButton(anchor, name))?.focus();
  });
  box.append(el('b', { text: 'Press Ctrl+C' }), field, close);
  show(box, from, name, field);
  focusField(field);
  return false;
}

export function copyNameButton(name: string, copy?: (text: string) => boolean): HTMLButtonElement {
  const b = el('button', { cls: 'in-copy-name', t: 'copy-name' });
  b.type = 'button';
  b.setAttribute('aria-label', `Copy ${name}`);
  b.setAttribute('title', 'Copy name');
  b.append(icon('copy', 'in-ico'));
  b.addEventListener('click', e => { e.stopPropagation(); copyName(name, b, copy); });
  return b;
}

export interface ItemCellOptions {
  typeId: number;
  /** The exact English item name: what is copied, and the text unless `nameEl` is given. */
  name: string;
  variant?: IconVariant;
  /** The element that shows the name, when it is not the plain `span.in-name` (a heading, a button, a name with a quantity). */
  nameEl?: Node;
  /** A second line under the name (the board's `itemSub`). */
  sub?: Node;
  copy?: (text: string) => boolean;
}

export function itemCell(icons: IconLoader, o: ItemCellOptions): HTMLSpanElement {
  const cell = el('span', { cls: 'in-item', t: 'item' });
  const thumb = itemThumb(icons, o.typeId, o.variant);
  const label = o.nameEl ?? el('span', { cls: 'in-name', text: o.name });
  const button = copyNameButton(o.name, o.copy);
  if (o.sub === undefined) { cell.append(thumb, label, button); return cell; }
  const text = el('span', { cls: 'in-itx' }), line = el('span', { cls: 'in-itn' });
  line.append(label, button);
  text.append(line, o.sub);
  cell.append(thumb, text);
  return cell;
}

// ---- the price trio (item 6): S hub sell, B hub buy, M my market, with its tooltip ----
// Pure markup from what the caller holds: nothing here asks for a price or keeps one. Money is bigint hundredths, never through a Number.

export interface MarketView {
  /** The short name of the Settings hub, e.g. "Jita". */
  hubName: string;
  /** The name of my market (settings or store). */
  marketName: string;
  /** The quantity the row needs. */
  need: bigint;
  /** Epoch ms now, read for every age. */
  now: number;
  /** The hub's PriceCell (`hubPrices`): S and B are the best orders of its order book; a side that was not read is that of its estimate or buy-only book. */
  hub?: { estimate?: Estimate; buyOnly?: BuyOnly; depth?: Depth };
  /**
   * My market's MarketCell or StructureCell. With no depth M is a dash: silent while `pending`, else "No prices from" (a failure, a
   * structure state). `depthReason` and `error` say the depth is not coming, which the estimate's title must not promise.
   */
  mine?: { depth?: Depth; pending?: boolean; depthReason?: 'depth_too_large'; error?: { code: string; at: string } };
  /** My market is the hub itself, so the hub estimate stands in for M until its depth lands. */
  mineIsHub?: boolean;
  /** No market is stored (Review): the trio is S and B only, as its column head says. */
  noMine?: boolean;
}

/** What `priceCell` shows of a hub's price cell. */
export const hubPrices = (c: MarketView['hub']): NonNullable<MarketView['hub']> =>
  ({ ...(c?.estimate ? { estimate: c.estimate } : {}), ...(c?.buyOnly ? { buyOnly: c.buyOnly } : {}), ...(c?.depth ? { depth: c.depth } : {}) });

const MAX_LEVELS = 5;
const OLD_MS = 3_600_000;
const TIP_ID = 'in-px-tip';
let tips = 0;

const div = (n: bigint, by: bigint): bigint => (n + by / 2n) / by;
const fixed2 = (hundredths: bigint): string => `${grp((hundredths / 100n).toString())}.${(hundredths % 100n).toString().padStart(2, '0')}`;
/** The board's short price, from hundredths of ISK, rounding half up. Each form starts where the one below would round up into it. */
export function pxP(h: bigint): string {
  if (h >= 99_950_000_000n) return `${fixed2(div(h, 1_000_000_000n))}B`;
  if (h >= 9_999_500_000n) return `${grp(div(h, 100_000_000n).toString())}M`;
  if (h >= 99_999_950n) return `${fixed2(div(h, 1_000_000n))}M`;
  if (h >= 100_000n) return grp(div(h, 100n).toString());
  return fixed2(h);
}
/** The board's short quantity: 999, 1.3k, 11k, 1.5M, 13M. */
function pxQ(q: bigint): string {
  if (q < 1000n) return q.toString();
  const [unit, suffix] = q >= 999_500n ? [1_000_000n, 'M'] : [1000n, 'k'];
  if (q >= unit * 10n) return `${grp(div(q, unit).toString())}${suffix}`;
  const tenths = div(q, unit / 10n);
  return `${tenths / 10n}${tenths % 10n ? `.${tenths % 10n}` : ''}${suffix}`;
}
const pxN = (q: bigint): string => grp(q.toString());

/** The cheapest levels, one per price: the ladder is one step per order, cheapest first. */
export function levelsOf(ladder: readonly LadderStep[]): { price: bigint; qty: bigint }[] {
  const out: { price: bigint; qty: bigint }[] = [];
  for (const s of ladder) {
    const last = out[out.length - 1];
    if (last && last.price === s.price) last.qty += s.qty;
    else if (out.length === MAX_LEVELS) break;
    else out.push({ price: s.price, qty: s.qty });
  }
  return out;
}

interface Age { iso: string; text: string; title: string; old: boolean }
function ageOf(iso: string, now: number): Age | null {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const full = ageText(Math.max(0, ms));
  return { iso, text: full.replace(/ ago$/, ''), title: full, old: ms > OLD_MS };
}

interface Value { price: bigint | null; age: Age | null }
interface Trio {
  sell: Value;
  buy: Value;
  state: 'depth' | 'empty' | 'estimate' | 'off';
  levels: { price: bigint; qty: bigint }[];
  age: Age | null;
  /** The levels that fill the need and what they hold. */
  used: number;
  sum: bigint;
  thin: boolean;
}

function trioOf(v: MarketView): Trio {
  const est = v.hub?.estimate;
  const booked = est ?? v.hub?.buyOnly;
  const bid = booked?.book?.buy;
  // The order book is what prices a plan, so its best order goes with its own age, never with the hub table's. A side it was
  // read without is a dash; one it does not know (no `buyLadder`) is the hub table's.
  const book = v.hub?.depth, top = book?.ladder[0], topBid = book?.buyLadder?.[0];
  const at = (price: bigint): Value => ({ price, age: ageOf(book!.fetchedAt, v.now) });
  const none: Value = { price: null, age: null };
  const sell: Value = top ? at(top.price) : book ? none : est ? { price: est.unit, age: ageOf(est.asOf, v.now) } : none;
  const buy: Value = topBid ? at(topBid.price) : book?.buyLadder ? none : booked && typeof bid === 'bigint' ? { price: bid, age: ageOf(booked.asOf, v.now) } : none;
  const depth = v.mine?.depth;
  const levels = depth ? levelsOf(depth.ladder) : [];
  const state = depth ? (levels.length ? 'depth' : 'empty') : v.mineIsHub && est ? 'estimate' : 'off';
  let used = 0;
  let sum = 0n;
  for (const l of levels) if (sum < v.need) { sum += l.qty; used++; }
  return { sell, buy, state, levels, age: depth ? ageOf(depth.fetchedAt, v.now) : null, used, sum, thin: state === 'depth' && sum < v.need };
}

function ageChip(text: string, old: boolean): HTMLElement {
  const c = el('span', { cls: 'in-agechip', t: 'px-age', text });
  if (old) c.setAttribute('data-old', '1');
  return c;
}
function tipLine(text: string, age: Age | null, now: number): HTMLElement {
  const line = el('span', { cls: 'in-lvl' });
  line.append(el('span', { text }));
  if (age) {
    const c = ageChip(age.text, age.old);
    line.append(aging(c, now, (at) => { const a = ageOf(age.iso, at)!; setText(c, a.text); setOld(c, a.old); }));
  }
  return line;
}

/** The need of each type over all the rows that show it; a quantity that is not whole (or unknown) is not priced, so it is left out. */
export function wholeSums(rows: Iterable<{ typeId: number; quantity: number | null }>): Map<number, bigint> {
  const sums = new Map<number, bigint>();
  for (const { typeId, quantity } of rows) if (quantity !== null && Number.isInteger(quantity)) sums.set(typeId, (sums.get(typeId) ?? 0n) + BigInt(quantity));
  return sums;
}

/** The tooltip of the trio: each value with its age, then my market's cheapest levels and the needed against the available. */
export function priceTip(v: MarketView, id?: string): HTMLElement {
  const x = trioOf(v);
  const tip = el('span', { cls: 'in-px-tip' });
  tip.setAttribute('role', 'tooltip');
  if (id !== undefined) tip.setAttribute('id', id);
  tip.setAttribute('data-t', 'px-tip');
  const money = (p: bigint | null): string => (p === null ? '—' : pxP(p));
  const mine = tipLine(`M · ${v.marketName}`, x.age, v.now);
  if (x.state === 'estimate') mine.append(ageChip('estimate', false));
  tip.append(tipLine(`S · ${v.hubName} sell ${money(x.sell.price)}`, x.sell.age, v.now), tipLine(`B · ${v.hubName} buy ${money(x.buy.price)}`, x.buy.age, v.now));
  if (v.noMine !== true) tip.append(mine);
  if (x.state === 'empty' && v.need > 0n && v.noMine !== true) {
    const need = el('span', { cls: 'in-need', t: 'px-need', text: `Needs ${pxN(v.need)} · No sell orders at ${v.marketName}` });
    need.setAttribute('data-s', 'empty');
    tip.append(need);
  }
  if (x.state === 'depth' && v.noMine !== true) {
    tip.append(el('span', { cls: 'in-lvlh', text: 'Cheapest levels: price, quantity' }));
    for (const l of x.levels) {
      const row = el('span', { cls: 'in-lvl', t: 'px-level' });
      row.append(el('span', { text: pxP(l.price) }), el('span', { text: pxN(l.qty) }));
      tip.append(row);
    }
  }
  if (x.state === 'depth' && v.need > 0n && v.noMine !== true) {
    const last = x.levels[x.levels.length - 1]!;
    const text = x.thin ? `${pxN(x.sum)} at or under ${pxP(last.price)} · ${pxN(v.need - x.sum)} short` : `covered within ${x.used} level${x.used > 1 ? 's' : ''}`;
    const need = el('span', { cls: 'in-need', t: 'px-need', text: `Needs ${pxN(v.need)} · ${text}` });
    if (x.thin) need.setAttribute('data-s', 'thin');
    tip.append(need);
  }
  return tip;
}

/** Names in the title of `s` how long ago its price was read. */
const ageTitle = (s: HTMLElement, label: string, age: Age, now: number): HTMLElement => aging(s, now, (at) => s.setAttribute('title', `${label}, read ${ageOf(age.iso, at)!.title}`));
function pxValue(t: string, letter: string, text: string): HTMLElement {
  const s = el('span', { cls: 'in-px-v', t });
  s.append(el('b', { text: letter }), document.createTextNode(text));
  return s;
}
function mineValue(v: MarketView, x: Trio): HTMLElement {
  const s = el('span', { cls: 'in-px-v', t: 'px-mine' });
  let text: string;
  if (x.state === 'off') {
    s.setAttribute('data-s', 'off');
    if (!v.mine?.pending) s.setAttribute('title', `No prices from ${v.marketName}`);
    text = '—';
  }
  else if (x.state === 'empty') { s.setAttribute('data-s', 'empty'); text = `No sell orders at ${v.marketName}`; }
  else if (x.state === 'estimate') {
    s.setAttribute('data-s', 'estimate');
    const final = (v.mine?.depthReason !== undefined || v.mine?.error !== undefined) && !v.mine?.pending; // the depth is not coming: no "yet"
    s.setAttribute('title', final ? 'Estimate' : 'Estimate, order depth not read yet');
    text = pxP(v.hub!.estimate!.unit);
  }
  else {
    if (x.thin) s.setAttribute('data-s', 'thin');
    if (x.age) ageTitle(s, 'My market', x.age, v.now);
    text = `${pxP(x.levels[0]!.price)} ×${pxQ(x.levels[0]!.qty)}`;
  }
  s.append(el('b', { text: 'M' }), document.createTextNode(text));
  return s;
}

/** The trio as a focusable button, described by its own tooltip. The caller puts it on its `in-pxline` or in its price column. */
export function priceCell(v: MarketView): HTMLElement {
  const x = trioOf(v);
  const wrap = el('span', { cls: 'in-pxw' });
  if (x.thin) wrap.setAttribute('data-s', 'thin');
  const id = `${TIP_ID}-${++tips}`;
  const button = el('button', { cls: 'in-px', t: 'px' });
  button.type = 'button';
  button.setAttribute('aria-describedby', id);
  const hubValue = (t: string, letter: string, side: string, val: Value): HTMLElement => {
    const s = pxValue(t, letter, val.price === null ? '—' : pxP(val.price));
    return val.age ? ageTitle(s, `${v.hubName} ${side}`, val.age, v.now) : s;
  };
  button.append(hubValue('px-sell', 'S', 'sell', x.sell), hubValue('px-buy', 'B', 'buy', x.buy), ...(v.noMine === true ? [] : [mineValue(v, x)]));
  wrap.append(button, priceTip(v, id));
  return wrap;
}
