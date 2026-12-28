// Small item pictures for the tables (plugin API 1.34.0 `eveCyno.images.typeIcon`: a data: URL, or null). The host fetches, caches 30 days and rate-limits (4 at once,
// a bucket of 64 with 8 a second, null at once when it is empty, the user's setting "Item images"); this file only decides WHICH rows ask and WHEN.
//
// The grids reuse a fixed pool of row elements, so a slot (`span.as-pic`) changes its item while the user scrolls. Hence:
//   - `bind(slot, typeId, variant)` is called on every draw, costs a map lookup when nothing changed, and never calls the host;
//   - a slot asks only after it showed the same item for SETTLE_MS (a row flown past by a scroll never asks); a slot that is bound to another item meanwhile leaves the waiting list at once,
//     and a key nobody waits for any more is dropped from the queue before it is sent;
//   - an answer is painted only into slots that still show its key (a pooled row that moved on is not touched);
//   - answers are kept (KEPT, oldest out). A null can mean "the bucket is empty" or "no such picture": the host gives the same answer for both, so a null is asked again after a
//     growing pause (RETRY_MS) while a row still shows it, and never more than MAX_TRIES times in all;
//   - no port (host without `images`): `enabled` is false and the views draw no slot at all.
// The picture is decoration: `alt=""`, `aria-hidden`, no tab stop, `user-select:none`, no drag. Nothing is stored and no network is touched from here.
import type { ImagesNamespace } from '@eve-cyno/plugin-api';

import type { PicVariant } from '../logic/pictures.js';
/** What the host's image server can be asked for. */
export type IconVariant = 'icon' | 'bp' | 'bpc';
export type TypeIconCall = (p: { typeId: number; variant?: IconVariant; size?: 32 | 64 }) => Promise<string | null>;
// The build fails when TypeIconCall and the plugin API's typeIcon differ in a parameter, an optional field, a union member or the answer.
type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Holds<T extends true> = T;
export type TypeIconMatchesApi = Holds<Exact<[Parameters<TypeIconCall>[0], ReturnType<TypeIconCall>], [Parameters<ImagesNamespace['typeIcon']>[0], ReturnType<ImagesNamespace['typeIcon']>]>>;

/** The only form the API documents, and the only one that becomes an `img` source. */
const iconData = (v: unknown): string | null => (typeof v === 'string' && /^data:image\/(png|jpeg);base64,/.test(v) ? v : null);

/** API 1.34.0 `images.typeIcon`, or null on a host without it (the namespace is absent). A refusal of the host (`not_permitted`, `rate_limited`, `bad_params`) is a null answer. */
export function typeIconPort(api: unknown): TypeIconCall | null {
  let fn: unknown;
  try { fn = (api as { images?: { typeIcon?: unknown } } | null | undefined)?.images?.typeIcon; } catch { return null; }
  if (typeof fn !== 'function') return null;
  const call = fn as (p: unknown) => Promise<unknown>;
  return async (p) => {
    try { return iconData(await call(p)); } catch { return null; }
  };
}

/** A slot is held still this long before it asks. */
export const SETTLE_MS = 120;
/** At most this many questions to the host at once (the host's own limit is 4 for all plugins). */
export const IN_FLIGHT = 3;
/** Answers kept per page. */
export const KEPT = 512;
/** The pause before a null is asked again, by the number of nulls so far; after the last one it is not asked again (the page's life). */
/** The last pause is longer than the host's memory of a failure (60 s). */
export const RETRY_MS: readonly number[] = [3000, 6000, 12000, 41000, 65000];
/** The host's bucket: 64 network fetches at once, then 8 a second; a picture on its disk costs nothing. The loader asks freely until a null comes right after pictures
 *  (the bucket ran dry): that key is parked and asked again at PER_SECOND, a little below the refill, behind every other key. */
export const BURST = 64;
export const PER_SECOND = 7;
/** A null this soon after a picture is taken for "the bucket is empty" (it costs no try), at most SUSPECTS times for one key. */
export const RECENT_MS = 5000;
export const SUSPECTS = 3;
/** Keys without a picture that are remembered (their tries), apart from the pictures: more than KEPT of them must not start their tries again. */
export const MISSES = 4096;
export const MAX_TRIES = RETRY_MS.length + 1;

export interface IconClock { now(): number; setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void }
const realClock: IconClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h as never) };

/** The slot is any element: the loader needs `setAttribute`, `getAttribute`, `removeAttribute` and the `img` it holds as first child. */
export interface SlotLike { setAttribute(k: string, v: string): void; getAttribute(k: string): string | null; removeAttribute(k: string): void; firstChild: unknown; isConnected?: boolean }
type Doc = { createElement(tag: string): any };

export interface IconLoader {
  /** False without a host port: the views draw no slot. */
  readonly enabled: boolean;
  /** A new slot, `span.as-pic[data-s=wait] > img`; the views put it into a cell once and `bind` it on every draw. */
  slot(doc: Doc): any;
  /** Says which item the slot shows now (`typeId` null or 0: none). Cheap when nothing changed. */
  bind(slot: any, typeId: number | null | undefined, variant?: PicVariant): void;
  /** The page is going: timers, queue and waiting slots go, no late answer is painted. */
  dispose(): void;
  /** How many questions are queued or on their way (tests). */
  pending(): number;
}

interface Miss { tries: number; suspects: number; at: number }
interface Want { key: string; typeId: number; variant: IconVariant }

export function createIconLoader(port: TypeIconCall | null, o: { clock?: IconClock; size?: () => 32 | 64; settleMs?: number; inFlight?: number; kept?: number; retryMs?: readonly number[]; burst?: number; perSecond?: number; startTokens?: number } = {}): IconLoader {
  const clock = o.clock ?? realClock;
  const settle = o.settleMs ?? SETTLE_MS, inFlight = o.inFlight ?? IN_FLIGHT, keptMax = o.kept ?? KEPT, retry = o.retryMs ?? RETRY_MS, maxTries = retry.length + 1;
  const burst = o.burst ?? BURST, rate = o.perSecond ?? PER_SECOND;
  const sizeNow = o.size ?? ((): 32 | 64 => ((globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1) > 1 ? 64 : 32);
  if (port === null) {
    return {
      enabled: false, slot: () => { throw new Error('icons: no host port'); }, bind() {}, dispose() {}, pending: () => 0,
    };
  }
  const call: TypeIconCall = port;
  const shows = new WeakMap<object, string>(); // the key each slot is for now
  const since = new WeakMap<object, number>(); // when the slot began to show it
  const waiting = new Map<string, Set<any>>(); // key -> the slots that show it and have no picture yet
  const wants = new Map<string, Want>(); // the keys of `waiting`, with what to ask
  const queue: string[] = [];
  const queued = new Set<string>();
  const kept = new Map<string, string>(); // key -> picture, oldest first
  const misses = new Map<string, Miss>(); // key -> nulls so far, oldest first
  const parked: string[] = []; // keys whose last null looked like the host's empty bucket: asked again at the refill rate, never in front of the others
  let lastPic = -Infinity;
  let active = 0, timer: unknown = null, pumpTimer: unknown = null, disposed = false;
  let tokens = o.startTokens ?? 0, tokensAt = clock.now(); // our estimate of the host's bucket (used for the parked keys)
  const retryTimers = new Set<unknown>();

  const img = (slot: SlotLike): any => slot.firstChild;
  function blank(slot: SlotLike, state: 'wait' | 'none'): void {
    if (slot.getAttribute('data-s') === 'ready') img(slot)?.removeAttribute('src');
    slot.setAttribute('data-s', state);
  }
  function show(slot: SlotLike, url: string): void {
    img(slot)?.setAttribute('src', url);
    slot.setAttribute('data-s', 'ready');
  }
  const gone = (slot: SlotLike): boolean => slot.isConnected === false;

  function leave(slot: object): void {
    const old = shows.get(slot);
    if (old === undefined) return;
    shows.delete(slot); since.delete(slot);
    const set = waiting.get(old);
    if (set === undefined) return;
    set.delete(slot);
    if (set.size === 0) { waiting.delete(old); wants.delete(old); }
  }
  function remember(key: string, url: string): void {
    kept.delete(key);
    kept.set(key, url);
    while (kept.size > keptMax) kept.delete(kept.keys().next().value as string);
  }
  function miss(key: string, m: Miss): void {
    misses.delete(key);
    misses.set(key, m);
    while (misses.size > MISSES) misses.delete(misses.keys().next().value as string);
  }
  const askable = (m: Miss | undefined): boolean => m === undefined || m.tries === 0 || (m.tries < maxTries && clock.now() - m.at >= retry[Math.min(m.tries, retry.length) - 1]!);

  function arm(ms: number = settle): void {
    if (timer !== null || disposed) return;
    timer = clock.setTimeout(() => { timer = null; settled(); }, Math.max(1, ms));
  }
  /** The slots that stayed for SETTLE_MS go to the queue; the others are looked at again. */
  function settled(): void {
    let again = Infinity;
    const t = clock.now();
    for (const [key, set] of waiting) {
      let ready = false;
      for (const s of set) {
        if (gone(s)) { set.delete(s); shows.delete(s); since.delete(s); continue; }
        const age = t - (since.get(s) ?? 0);
        if (age >= settle) ready = true; else again = Math.min(again, settle - age);
      }
      if (set.size === 0) { waiting.delete(key); wants.delete(key); continue; }
      if (ready && !queued.has(key) && !inFlightKeys.has(key) && askable(misses.get(key))) { queued.add(key); queue.push(key); }
    }
    if (again < Infinity) arm(again);
    pump();
  }
  const inFlightKeys = new Set<string>();
  function pump(): void {
    while (active < inFlight && (queue.length > 0 || parked.length > 0)) {
      const fromQueue = queue.length > 0;
      let key: string;
      if (fromQueue) key = queue.pop()!; // the newest first: the rows on screen do not wait behind a long list
      else {
        const t = clock.now();
        tokens = Math.min(burst, tokens + ((t - tokensAt) * rate) / 1000); tokensAt = t;
        if (tokens < 1) { // the parked keys wait for the next token of our estimate of the host's bucket
          if (pumpTimer === null && !disposed) pumpTimer = clock.setTimeout(() => { pumpTimer = null; pump(); }, Math.ceil(((1 - tokens) * 1000) / rate));
          return;
        }
        key = parked.pop()!;
      }
      queued.delete(key);
      const set = waiting.get(key), w = wants.get(key);
      if (set === undefined || w === undefined) continue; // every slot of it moved on while it waited: not asked
      const live = [...set].some((s) => !gone(s));
      if (!live) { for (const s of set) { shows.delete(s); since.delete(s); } waiting.delete(key); wants.delete(key); continue; } // detached slots must be able to bind again
      if (!fromQueue) tokens -= 1;
      active++;
      inFlightKeys.add(key);
      const gen = disposed;
      void Promise.resolve().then(() => call({ typeId: w.typeId, variant: w.variant, size: sizeNow() })).then(iconData, () => null).then((url) => { if (!gen) done(key, url); });
    }
  }
  function done(key: string, url: string | null): void {
    active--;
    inFlightKeys.delete(key);
    if (disposed) return;
    const now = clock.now();
    const set = waiting.get(key);
    if (url !== null) {
      lastPic = now;
      remember(key, url);
      misses.delete(key);
      if (set !== undefined) {
        for (const s of set) { if (shows.get(s) === key) show(s, url); since.delete(s); } // painted: a slot keeps its key, but no longer waits
        waiting.delete(key); wants.delete(key);
      }
      pump();
      return;
    }
    const prev = misses.get(key) ?? { tries: 0, suspects: 0, at: 0 };
    if (set !== undefined && now - lastPic <= RECENT_MS && prev.suspects < SUSPECTS) {
      // A null right after pictures may be the host's empty bucket (no try used) or a type the image server does not have. The key waits in `parked` and is asked again at the refill rate,
      // behind every other key: a few picture-less types never hold the rows around them, and after SUSPECTS nulls it is a real miss.
      miss(key, { ...prev, suspects: prev.suspects + 1 });
      if (parked.length === 0) { tokens = 0; tokensAt = now; }
      parked.push(key); queued.add(key);
      pump();
      return;
    }
    const tries = prev.tries + 1;
    miss(key, { tries, suspects: prev.suspects, at: now });
    if (set !== undefined) {
      for (const s of set) if (shows.get(s) === key) s.setAttribute('data-s', 'none');
      if (tries < maxTries) {
        const h = clock.setTimeout(() => {
          retryTimers.delete(h);
          if (disposed) return;
          const live = waiting.get(key);
          if (live === undefined || live.size === 0) return; // nobody shows it any more: not asked
          for (const s of live) since.set(s, clock.now() - settle);
          arm();
        }, retry[tries - 1]!);
        retryTimers.add(h);
      }
    }
    pump();
  }

  return {
    enabled: true,
    slot(doc) {
      const pic = doc.createElement('span');
      pic.setAttribute('class', 'as-pic');
      pic.setAttribute('aria-hidden', 'true');
      pic.setAttribute('data-s', 'wait');
      const im = doc.createElement('img');
      im.setAttribute('alt', '');
      im.setAttribute('draggable', 'false');
      im.addEventListener('error', () => { // never a broken image
        if (pic.getAttribute('data-s') !== 'ready') return;
        im.removeAttribute('src');
        pic.setAttribute('data-s', 'none');
      });
      pic.appendChild(im);
      return pic;
    },
    bind(slot, typeId, variant: PicVariant = 'icon') {
      if (disposed) return;
      if (typeId === null || typeId === undefined || !(typeId > 0) || variant === 'none') { // no type, or one the image server has no picture for
        if (shows.has(slot)) leave(slot);
        if (slot.getAttribute('data-s') !== 'none') blank(slot, 'none');
        return;
      }
      const key = `${typeId}:${variant}`;
      if (shows.get(slot) === key) return; // the same item: nothing to do (also a painted slot)
      leave(slot);
      shows.set(slot, key);
      const e = kept.get(key);
      if (e !== undefined) { kept.delete(key); kept.set(key, e); show(slot, e); return; }
      const m = misses.get(key);
      blank(slot, m !== undefined && m.tries > 0 ? 'none' : 'wait');
      if (m !== undefined && m.tries >= maxTries) return; // a real "no picture": not asked in a loop
      since.set(slot, clock.now());
      let set = waiting.get(key);
      if (set === undefined) { set = new Set(); waiting.set(key, set); wants.set(key, { key, typeId, variant }); }
      set.add(slot);
      arm();
    },
    dispose() {
      disposed = true;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      if (pumpTimer !== null) clock.clearTimeout(pumpTimer);
      pumpTimer = null;
      for (const h of retryTimers) clock.clearTimeout(h);
      retryTimers.clear();
      queue.length = 0; parked.length = 0; queued.clear(); waiting.clear(); wants.clear(); inFlightKeys.clear();
    },
    pending: () => queue.length + active,
  };
}

// The loader of the plugin page: main.ts sets it at boot (from the host's `images`), the tables and grids take it unless a test gives its own.
let current: IconLoader | null = null;
export function setIcons(l: IconLoader | null): void { current = l; }
/** A bound slot for one item in a list that is built once (a contract's items, a ship's fit); null with no loader or no type. Pass it as the first child of the name. */
export function picFor(doc: any, typeId: number | null | undefined, variant: PicVariant = 'icon'): any {
  const l = activeIcons();
  if (!l || typeId === null || typeId === undefined) return null;
  const s = l.slot(doc);
  l.bind(s, typeId, variant);
  return s;
}
export function activeIcons(): IconLoader | null { return current !== null && current.enabled ? current : null; }
