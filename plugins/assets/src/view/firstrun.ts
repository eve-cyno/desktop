// Welcome, No characters and First sync screens. Markup is ported from the frames of design/board-first-run-2026-11-03.html:
// classes, ids, nesting, role and aria names are the board's; test/design-first-run.test.ts compares them. Text comes from strings.ts.
//
// Each view owns its `.as` root (during the first run there is no shell). Exceptions to the board, both written down:
//  - Welcome second paragraph: the added sentence (strings.S01.p2; divergence file line);
//  - First sync `Wallet, orders, jobs, contracts: <i> of 6` is not drawn: it counts the business runners and is hidden in a build without them.
// First sync redraws only the block grid when the model changes; the heading, the estimate line and the Open Assets button are stable, so the focus survives.
import { el, icon, clear, type DocLike } from './dom.js';
import { createAnnouncer, type Announcer } from './announce.js';
import { emptyBlock } from './empty.js';
import { fmtInt } from '../logic/format.js';
import { estimateText } from '../logic/estimate.js';
import type { CharProgress, FirstSyncView } from '../logic/firstsync.js';
import { S01, S02, S03, reasonDetail } from '../strings.js';

type N<D extends DocLike> = ReturnType<D['createElement']>;

// ---- Welcome ------------------------------------------------------------------------------------------------------------------------
export interface Intro<N = any> { root: N; startBtn: N; /** Puts the focus on Start (call after the root is mounted). */ focusStart(): void }

export function createIntro<D extends DocLike>(doc: D, o: { names: readonly string[]; onStart(): void }): Intro<N<D>> {
  const startBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', onclick: () => o.onStart() }, [S01.start]);
  const section = el(doc, 'section', { class: 'as-intro', 'aria-labelledby': 'as-welcome-t' }, [
    el(doc, 'div', { class: 'as-intro-in' }, [
      el(doc, 'h2', { class: 'as-intro-t', id: 'as-welcome-t' }, [S01.title]),
      el(doc, 'p', {}, [S01.p1]), el(doc, 'p', {}, [S01.p2]), el(doc, 'p', {}, [S01.p3]), el(doc, 'p', {}, [S01.p4]),
      el(doc, 'div', { class: 'as-intro-sec' }, [
        el(doc, 'h3', { id: 'as-welcome-l' }, [S01.listHeading(o.names.length)]),
        el(doc, 'ul', { class: 'as-names', 'aria-labelledby': 'as-welcome-l' }, o.names.map((n) => el(doc, 'li', {}, [icon(doc, 'user'), n]))),
        el(doc, 'p', { class: 'as-note' }, [S01.note]),
      ]),
      el(doc, 'div', { class: 'as-intro-f' }, [startBtn]),
    ]),
  ]);
  return { root: el(doc, 'div', { class: 'as' }, [section]), startBtn, focusStart: () => startBtn.focus() };
}

// ---- No characters ------------------------------------------------------------------------------------------------------------------------
export function createNoCharacters<D extends DocLike>(doc: D): { root: N<D> } {
  const section = el(doc, 'section', { class: 'as-intro', 'aria-label': S02.title }, [emptyBlock(doc, 'user', S02.title, S02.body)]);
  return { root: el(doc, 'div', { class: 'as' }, [section]) };
}

// ---- First sync ------------------------------------------------------------------------------------------------------------------------
export interface FirstSyncUi<N = any> {
  root: N; openBtn: N; announcer: Announcer;
  /** Draws the model; `names` maps a character id to its name. */
  render(v: FirstSyncView, names: ReadonlyMap<number, string>, retryAt?: string | null): void;
}
/** Done / total as the `--as-x` of a bar, 0 to 1, three decimals. */
export const xOf = (done: number, total: number): number => (total > 0 ? Math.round(Math.min(1, Math.max(0, done / total)) * 1000) / 1000 : 0);
type Clock = { setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void };

export function createFirstSync<D extends DocLike>(doc: D, o: { clock: Clock; onOpen(): void; onRetry?(charId: number): void }): FirstSyncUi<N<D>> {
  const est = el(doc, 'p', { class: 'as-fs-est' }, [S03.estimateUnknown]);
  const openBtn = el(doc, 'button', { type: 'button', class: 'as-btn primary', disabled: true, onclick: () => o.onOpen() }, [S03.open]);
  const grid = el(doc, 'div', { class: 'as-fs-grid' });
  const usable = el(doc, 'p', { class: 'as-fs-ok' }, [S03.usable]);
  const inner = el(doc, 'div', { class: 'as-intro-in', 'data-w': 'wide' }, [
    el(doc, 'div', { class: 'as-fs-h' }, [el(doc, 'h2', { class: 'as-intro-t', id: 'as-fs-t' }, [S03.title]), est, openBtn]),
    el(doc, 'p', { class: 'as-note' }, [S03.placesNote]),
    grid,
  ]);
  const root = el(doc, 'div', { class: 'as' }, [el(doc, 'section', { class: 'as-intro', 'aria-labelledby': 'as-fs-t' }, [inner])]);
  const announcer = createAnnouncer(doc, root, o.clock);
  const pagesSeen = new Map<number, number>(); // page count a character's bar showed, for its full bar when done
  const announced = new Set<number>();
  let first = true;

  // One Try again button per character, kept across redraws (the grid is rebuilt on every engine event): a click or the focus on a fresh node would be lost.
  const retryButtons = new Map<number, N<D>>();
  const bars = new Map<number, N<D>>(); // the known-end progress bar of each character
  const barLis = new Map<number, N<D>>(); // and the <li> that holds a character's bar
  const blocks = new Map<number, { section: N<D>; ul: N<D> }>();
  /** Makes `parent` hold exactly `want`, in order, touching only what has to move: the nodes already there stay attached (the nodes that are not wanted go first, so a kept node is never moved over them). */
  function place(parent: N<D>, want: N<D>[]): void {
    const keep = new Set<unknown>(want);
    for (const k of [...parent.childNodes]) if (!keep.has(k)) parent.removeChild(k);
    want.forEach((n, i) => { if (parent.childNodes[i] !== n) parent.insertBefore(n, parent.childNodes[i] ?? null); });
  }
  function retryButton(charId: number, name: string, retrying: boolean): N<D> {
    // Not `disabled` while it retries: a disabled button cannot hold the focus. aria-disabled plus an ignored click does the same job.
    const b: N<D> = retryButtons.get(charId) ?? el(doc, 'button', { type: 'button', class: 'as-btn sm', onclick: () => { if (b.getAttribute('aria-disabled') !== 'true') o.onRetry?.(charId); } }, []);
    retryButtons.set(charId, b);
    b.setAttribute('aria-label', `${retrying ? S03.tryingAgain : S03.tryAgain}: ${name}, assets`);
    if (retrying) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
    clear(b);
    b.appendChild(doc.createTextNode(retrying ? S03.tryingAgain : S03.tryAgain));
    return b;
  }

  function block(c: CharProgress, name: string, prices: FirstSyncView['prices'], ahead: boolean): N<D> {
    const blocked = !c.done && c.problems.some((p) => p.kind === 'reauth' || (p.kind === 'not_granted' && p.data === 'Assets'));
    const failed = !c.done && !blocked && c.assets.kind === 'error';
    const st = c.done ? 'done' : blocked || failed ? 'bad' : c.assets.kind === 'page' || c.assets.kind === 'reading' ? 'run' : 'wait';
    const ico = { done: 'check', bad: 'alert', run: 'sync', wait: 'user' }[st];
    const lines: N<D>[] = [];
    if (!blocked) {
      const a = c.assets;
      if (a.kind === 'page') pagesSeen.set(c.charId, a.pages);
      const text = a.kind === 'page' ? S03.assetsPage(a.page, a.pages) : a.kind === 'done' ? S03.assetsDone(fmtInt(a.items)) : a.kind === 'nothing' ? S03.assetsNothing : a.kind === 'error' ? (a.retrying ? S03.assetsRetrying : S03.assetsError(a.code, a.note)) : a.kind === 'reading' ? S03.assetsReading : a.retry === true && !ahead ? S03.assetsRetryWait : S03.assetsWaiting;
      const pages = a.kind === 'page' ? a.pages : pagesSeen.get(c.charId) ?? 1;
      const now = a.kind === 'page' ? a.page : a.kind === 'waiting' || a.kind === 'reading' || a.kind === 'error' ? null : pages;
      lines.push(el(doc, 'li', a.kind === 'error' ? { title: reasonDetail(a.code, a.note) } : {}, [text]));
      if (a.kind === 'error' && o.onRetry) lines.push(el(doc, 'li', {}, [retryButton(c.charId, name, a.retrying === true)]));
      let bar: N<D>;
      if (now === null) {
        bars.delete(c.charId);
        bar = el(doc, 'div', { class: 'as-prog', 'data-state': a.kind === 'reading' ? 'busy' : 'wait', role: 'progressbar', 'aria-label': `${name}: assets` }, [el(doc, 'i')]);
      } else {
        // A bar with a known end is one node per character, kept across redraws: its <i> carries --as-x (done / total, 0 to 1) and the CSS scales it (board-assets-motion, "Writers")
        const had = bars.get(c.charId);
        bar = had ?? el(doc, 'div', { class: 'as-prog', role: 'progressbar', 'aria-label': `${name}: assets` }, [el(doc, 'i')]);
        bar.setAttribute('aria-label', `${name}: assets`);
        bar.setAttribute('aria-valuenow', String(now));
        bar.setAttribute('aria-valuemax', String(pages));
        bar.childNodes[0].setAttribute('style', `--as-x:${xOf(now, pages)}`);
        bars.set(c.charId, bar);
      }
      const bli: N<D> = barLis.get(c.charId) ?? el(doc, 'li', { class: 'as-fs-b' }, [bar]);
      barLis.set(c.charId, bli);
      if (bli.childNodes[0] !== bar) { clear(bli); bli.appendChild(bar); }
      lines.push(bli);
      // no "0 of 0": a counter shows once there is something to count
      if (c.names && c.names.total > 0) lines.push(el(doc, 'li', {}, [S03.names(c.names.done, c.names.total)]));
      if (c.places && c.places.total > 0) lines.push(el(doc, 'li', {}, [S03.places(c.places.done, c.places.total)]));
    }
    // The business line sits before Prices; a lost token hides it, a missing Assets grant does not
    if (!c.problems.some((p) => p.kind === 'reauth')) lines.push(el(doc, 'li', {}, [S03.business(c.business.done, c.business.total)]));
    lines.push(el(doc, 'li', {}, [S03.prices[prices]]));
    const problems = c.problems.map((p) => {
      if (p.kind === 'reauth') return { title: S03.needsReauth, note: S03.needsReauthNote(name) };
      const what = p.data.toLowerCase();
      return { title: S03.notGranted(what), note: S03.notGrantedNote(name, what) };
    });
    // The section and its list of a character stay in the page from one redraw to the next, and the bar's <li> with them: only a bar whose ancestors stay
    // attached has a computed style to transition from (a removed node loses it, so a redraw that rebuilt the block made the bar jump).
    const had = blocks.get(c.charId);
    const section = had?.section ?? el(doc, 'section', { class: 'as-fs-c' });
    const ul = had?.ul ?? el(doc, 'ul', { class: 'as-fs-l' });
    blocks.set(c.charId, { section, ul });
    section.setAttribute('data-st', st);
    section.setAttribute('aria-label', name);
    place(ul, lines);
    place(section, [
      el(doc, 'h3', { class: 'as-fs-n' }, [icon(doc, ico), name]),
      ...problems.map((p) => el(doc, 'p', { class: 'as-fs-p' }, [el(doc, 'b', {}, [icon(doc, 'alert'), p.title]), el(doc, 'span', { class: 'as-help' }, [p.note])])),
      ul,
    ]);
    return section;
  }

  /** Every character is settled or failed, and one failed character is not retrying: only the owner's Try again moves the sync on. */
  const stalled = (v: FirstSyncView): boolean => !v.over && v.chars.every((c) => c.settled || (c.assets.kind === 'error' && c.assets.retrying !== true)) && v.chars.some((c) => c.assets.kind === 'error' && !c.settled);
  function render(v: FirstSyncView, names: ReadonlyMap<number, string>, retryAt: string | null = null): void {
    const nameOf = (id: number): string => names.get(id) ?? String(id);
    clear(est);
    est.appendChild(doc.createTextNode(estimateText(v.estimate, v.over, stalled(v), { stopped: v.chars.some((c) => !c.settled && c.assets.kind === 'error' && c.assets.stopped === true), reauth: v.chars.filter((c) => !c.done && c.problems.some((p) => p.kind === 'reauth')).length, noList: v.chars.filter((c) => !c.done && c.settled && !c.problems.some((p) => p.kind === 'reauth') && c.problems.some((p) => p.kind === 'not_granted' && p.data === 'Assets')).length, retryAt })));
    const everyoneDone = v.chars.length > 0 && v.chars.every((c) => c.done);
    clear(usable);
    usable.appendChild(doc.createTextNode(everyoneDone ? S03.usableAll : S03.usable));
    if (v.canOpen) openBtn.removeAttribute('disabled'); else openBtn.setAttribute('disabled', '');
    if (v.canOpen && !usable.parentNode) inner.insertBefore(usable, grid);
    if (!v.canOpen && usable.parentNode) usable.remove();
    // clear() detaches the focused Try again button; the same node goes back in below and gets the focus again
    const focused = [...retryButtons].find(([, b]) => (doc as { activeElement?: unknown }).activeElement === b)?.[0];
    const ahead = v.chars.some((c) => c.assets.kind === 'reading' || c.assets.kind === 'page');
    place(grid, v.chars.map((c) => block(c, nameOf(c.charId), v.prices, ahead)));
    for (const id of [...blocks.keys()]) if (!v.chars.some((c) => c.charId === id)) { blocks.delete(id); bars.delete(id); barLis.delete(id); }
    if (focused !== undefined) { const b = retryButtons.get(focused); if (b && b.parentNode) b.focus(); }
    for (const c of v.chars) {
      if (c.assets.kind !== 'done' || announced.has(c.charId)) continue;
      announced.add(c.charId);
      if (!first) announcer.polite(S03.announceRead(nameOf(c.charId), fmtInt(c.assets.items)));
    }
    first = false;
  }
  return { root, openBtn, announcer, render };
}
