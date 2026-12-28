// The status band, the channel filter and the feed. Rows are keyed and kept across refreshes: the age ticks once a second, so a row must never be rebuilt under a focused button.
import type { App, FeedRow } from '../app/app.js';
import type { Universe } from '../data/universe.js';
import type { ParsedLine } from '../logic/parse.js';
import { PASTED, ageText, rowCells } from '../logic/rowview.js';
import { button, el, icon } from './dom.js';
import { mountDemand, type DemandHooks, type DemandPanel } from './killsview.js';

export const HOOKS = ['intel', 'band', 'band-channels', 'band-channels-pick', 'band-references', 'band-map', 'band-clipboard', 'filter-channel', 'open-count', 'feed', 'feed-row', 'feed-line', 'feed-candidate', 'state-empty'];
export const CLASSES = ['in-ico', 'in-band', 'in-band-item', 'in-lab', 'in-val', 'in-sub', 'in-link', 'in-tools', 'in-select', 'in-open', 'in-feed', 'in-row', 'in-row-main', 'in-age', 'in-count', 'in-sys', 'in-ships', 'in-tags', 'in-tag', 'in-chan', 'in-chev', 'in-line', 'in-who', 'in-cands', 'in-cands-lab', 'in-chip', 'in-msg'];
export const STATES = ['none', 'listening', 'quiet', 'deaf', 'ok', 'problem', 'missing', 'on', 'off'];

const SHOWN_MAX = 300;   // rows in the DOM; the rest stay in memory for the filter

export interface BandItem { state: string; value: string; sub: string }
export interface BandState { channels: BandItem | null; references: BandItem | null; map: 'ok' | 'missing'; clipboard: 'on' | 'off' }
export interface FeedHooks { band(): BandState; pickChannels?(): void; demand?: DemandHooks }
export interface FeedView { refresh(): void; showSystem(system: number): void }

interface RowNode { li: HTMLLIElement; age: HTMLElement; parsed: ParsedLine; at: number; newAt?: number }

const REV_MS = 600;   // the band ring lasts 480 ms; data-rev goes after 600, so a re-attached band never replays it
const MARK_MS = 1300;   // the edge mark of a new row lasts 1200 ms; the attribute goes after 1300

export function mountFeed(root: HTMLElement, app: App, u: Universe, now: () => number, hooks: FeedHooks): FeedView {
  root.setAttribute('data-t', 'intel');
  const band = el('div', { cls: 'in-band', t: 'band' });
  const tools = el('div', { cls: 'in-tools' });
  const filter = el('select', { cls: 'in-select', t: 'filter-channel' });
  filter.setAttribute('aria-label', 'Filter by channel');
  const open = el('span', { cls: 'in-open', t: 'open-count' });
  tools.append(filter, open);
  const feed = el('ul', { cls: 'in-feed', t: 'feed' });
  root.append(band, tools, feed);

  const nodes = new Map<number, RowNode>();
  // The ids this view has seen in the rows the app holds (shown or not): only an id it has not seen, arriving after the first draw, is a new report.
  let seen = new Set<number>();
  let drawn = false;
  const opened = new Set<number>();
  const panels = new Map<number, DemandPanel>();
  const empty = el('li', { cls: 'in-msg', t: 'state-empty' });
  let bandKey = '', filterKey = '';

  // The band items are kept by their data-t and updated in place: a colour fade needs the same element, and a redraw must not take the focus from the pick button.
  interface BandNode { box: HTMLElement; revAt?: number; state: string; val: HTMLElement; sub: HTMLElement; pick: HTMLElement | null }
  const bandNodes = new Map<string, BandNode>();

  function item(t: string, state: string, label: string, value: string, sub: string, withPick = false): { t: string; state: string; label: string; value: string; sub: string; withPick: boolean } {
    return { t, state, label, value, sub, withPick };
  }

  function drawBand(): void {
    const t0 = now();
    for (const n of bandNodes.values()) if (n.revAt !== undefined && t0 - n.revAt >= REV_MS) { n.box.removeAttribute('data-rev'); n.revAt = undefined; }
    const b = hooks.band();
    const key = JSON.stringify(b);
    if (key === bandKey) return;
    bandKey = key;
    const items = [];
    if (b.channels !== null) items.push(item('band-channels', b.channels.state, 'Channels', b.channels.value, b.channels.sub, true));
    if (b.references !== null) items.push(item('band-references', b.references.state, 'References', b.references.value, b.references.sub));
    items.push(b.map === 'missing'
      ? item('band-map', 'missing', 'Map', 'Map missing', 'The feed and the alarm keep working.')
      : item('band-map', 'ok', 'Map', 'On the map', 'Layer Intel'));
    items.push(b.clipboard === 'on'
      ? item('band-clipboard', 'on', 'Clipboard', 'Watching', 'Copied intel lines are read.')
      : item('band-clipboard', 'off', 'Clipboard', 'Not watching', 'Turn it on in Settings, Privacy.'));
    const want = new Set(items.map(i => i.t));
    for (const [t, n] of bandNodes) if (!want.has(t)) { n.box.remove(); bandNodes.delete(t); }
    let cursor = band.firstChild;
    for (const i of items) {
      let n = bandNodes.get(i.t);
      if (n === undefined) {
        const box = el('div', { cls: 'in-band-item', t: i.t, state: i.state });
        const val = el('span', { cls: 'in-val', text: i.value }), sub = el('span', { cls: 'in-sub', text: i.sub });
        box.append(el('span', { cls: 'in-lab', text: i.label }), val, sub);
        let pick: HTMLElement | null = null;
        if (i.withPick) {
          pick = button({ cls: 'in-link', t: 'band-channels-pick', text: 'Pick channels' });
          pick.addEventListener('click', () => hooks.pickChannels?.());
          box.append(pick);
        }
        n = { box, state: i.state, val, sub, pick };
        bandNodes.set(i.t, n);
      } else {
        // a changed state sends one ring: data-rev flips between its two values so the twin keyframes play again; the minute line (sub) never does
        if (n.state !== i.state) {
          n.state = i.state;
          n.box.setAttribute('data-state', i.state);
          n.box.setAttribute('data-rev', n.box.getAttribute('data-rev') === 'a' ? 'b' : 'a');
          n.revAt = t0;
        }
        if (n.val.textContent !== i.value) n.val.textContent = i.value;
        if (n.sub.textContent !== i.sub) n.sub.textContent = i.sub;
      }
      if (n.box === cursor) cursor = cursor.nextSibling; else band.insertBefore(n.box, cursor);
    }
  }

  const label = (r: FeedRow): string => r.channel ?? PASTED;

  function drawFilter(rows: FeedRow[]): void {
    const names = [...new Set(rows.map(label))].sort();
    const key = JSON.stringify(names);
    if (key === filterKey) return;
    filterKey = key;
    const was = filter.value;
    const all = el('option', { text: 'All channels' });
    all.value = '';
    filter.replaceChildren(all, ...names.map(n => { const o = el('option', { text: n }); o.value = n; return o; }));
    filter.value = names.includes(was) ? was : '';
  }

  function setOpen(r: FeedRow, li: HTMLLIElement, main: HTMLButtonElement, on: boolean): void {
    if (on) opened.add(r.id); else opened.delete(r.id);
    li.setAttribute('data-open', on ? '1' : '0');
    main.setAttribute('aria-expanded', on ? 'true' : 'false');
    li.querySelector('[data-t="feed-line"]')?.remove();
    panels.get(r.id)?.remove();
    panels.delete(r.id);
    if (!on) return;
    const p = el('p', { cls: 'in-line', t: 'feed-line' });
    if (r.speaker !== '') p.append(el('span', { cls: 'in-who', text: `${r.speaker} > ` }));
    p.append(document.createTextNode(r.line));
    li.append(p);
    if (hooks.demand !== undefined && r.parsed.system >= 0 && r.parsed.confidence !== 'ambiguous') panels.set(r.id, mountDemand(li, r.parsed.system, hooks.demand, now));
  }

  function build(r: FeedRow): RowNode {
    const c = rowCells(r, u, now());
    const li = el('li', { cls: 'in-row', t: 'feed-row' });
    li.setAttribute('data-kind', c.kind);
    const main = button({ cls: 'in-row-main' });
    main.setAttribute('aria-label', `Show the line for ${c.system}`);
    const age = el('span', { cls: 'in-age', text: c.age });
    const tags = el('span', { cls: 'in-tags' });
    tags.append(...c.tags.map(t => el('span', { cls: 'in-tag', text: t })));
    main.append(age, el('span', { cls: 'in-count', text: c.count }), el('span', { cls: 'in-sys', text: c.system }), el('span', { cls: 'in-ships', text: c.ships }), tags,
      el('span', { cls: 'in-chan', text: c.channel }), icon('chev', 'in-ico in-chev'));
    main.addEventListener('click', () => setOpen(r, li, main, !opened.has(r.id)));
    li.append(main);
    if (c.candidates.length > 0) {
      const box = el('div', { cls: 'in-cands' });
      box.append(el('span', { cls: 'in-cands-lab', text: 'Which system?' }));
      for (const x of c.candidates) {
        const chip = button({ cls: 'in-chip', t: 'feed-candidate', text: x.name });
        chip.addEventListener('click', () => {
          app.pickCandidate(r.id, x.index);
          nodes.get(r.id)?.li.querySelector('button')?.focus();   // the click rebuilt the row: the focus stays on it
        });
        box.append(chip);
      }
      li.append(box);
    }
    setOpen(r, li, main, opened.has(r.id));
    return { li, age, parsed: r.parsed, at: r.at };
  }

  let pinned: FeedRow['id'] | null = null;   // the row showSystem was asked for: it is in the DOM even past SHOWN_MAX
  let unpinWanted = false;   // the user scrolled: the pin ends at the first draw that finds the focus outside the pinned row (the tick redraws every second)

  function drawFeed(rows: FeedRow[]): void {
    if (unpinWanted && !(pinned !== null && nodes.get(pinned)?.li.contains(document.activeElement))) { pinned = null; unpinWanted = false; }
    const filtered = rows.filter(r => filter.value === '' || label(r) === filter.value);
    let shown = filtered.slice(0, SHOWN_MAX);
    const pin = pinned === null ? undefined : filtered.find(r => r.id === pinned);
    if (pin !== undefined && !shown.includes(pin)) shown = [...shown, pin].sort((a, b) => filtered.indexOf(a) - filtered.indexOf(b));
    const want = new Set(shown.map(r => r.id));
    for (const [id, n] of nodes) if (!want.has(id)) { n.li.remove(); nodes.delete(id); panels.delete(id); }
    for (const id of opened) if (!rows.some(r => r.id === id)) opened.delete(id);
    if (shown.length > 0) empty.remove();
    else {
      const b = hooks.band();
      if (b.channels?.state === 'none') { empty.replaceChildren(el('b', { text: 'Pick your intel channels' }), el('span', { text: 'Intel reads only the channels you pick. Turn on Log Chat to File in the game settings, or there is nothing to read.' })); }
      else empty.replaceChildren(el('b', { text: 'No reports yet' }), el('span', { text: b.clipboard === 'on' ? 'Paste a line below, or copy it in game.' : 'Paste a line below, or turn on clipboard watching and copy it in game.' }));
      if (empty.parentNode === null) feed.append(empty);
    }
    let cursor = feed.firstChild;
    const t = now();
    for (const r of shown) {
      let n = nodes.get(r.id);
      if (n === undefined || n.parsed !== r.parsed) {
        if (n !== undefined) { if (n.li === cursor) cursor = cursor.nextSibling; n.li.remove(); }
        n = build(r);
        // new: not seen before and not the first draw (a filter round trip and a candidate pick rebuild a seen row)
        if (drawn && !seen.has(r.id)) { n.li.setAttribute('data-new', 'a'); n.newAt = t; }
        nodes.set(r.id, n);
        n.age.textContent = ageText(t - n.at);
        if (n.li === cursor) cursor = cursor.nextSibling; else feed.insertBefore(n.li, cursor);
        continue;
      }
      n.age.textContent = ageText(t - n.at);
      if (n.li === cursor) cursor = cursor.nextSibling;
      else {
        // a re-attached node restarts its animation: a row that has to move loses its mark rather than playing it again
        if (n.newAt !== undefined) { n.li.removeAttribute('data-new'); n.newAt = undefined; }
        feed.insertBefore(n.li, cursor);
      }
    }
    for (const n of nodes.values()) if (n.newAt !== undefined && t - n.newAt >= MARK_MS) { n.li.removeAttribute('data-new'); n.newAt = undefined; }
    seen = new Set(rows.map(r => r.id));
    drawn = true;
  }

  function refresh(): void {
    const rows = app.rows();
    drawBand();
    drawFilter(rows);
    open.textContent = `${app.openCount()} open`;
    drawFeed(rows);
    for (const p of panels.values()) p.refresh();
  }

  /** All channels, the newest row on the system open, in view and focused. */
  function showSystem(system: number): void {
    filter.value = '';
    const r = app.rowOf(system);
    pinned = r === undefined ? null : r.id; unpinWanted = false;
    refresh();
    const n = r === undefined ? undefined : nodes.get(r.id);
    const main = n?.li.querySelector<HTMLButtonElement>('.in-row-main');
    if (r === undefined || n === undefined || main == null) return;
    if (!opened.has(r.id)) setOpen(r, n.li, main, true);   // an open row keeps its list and any answer on its way
    n.li.scrollIntoView({ block: 'nearest' });
    main.focus();
  }

  // The user's own filter change or scroll ends the pin: the row past SHOWN_MAX leaves the DOM at the next draw (showSystem scrolls by code, which fires neither).
  const unpin = (): void => { unpinWanted = true; };   // no refresh here: the draw drops the pin once the focus has left the row
  filter.addEventListener('change', () => { pinned = null; unpinWanted = false; refresh(); });
  feed.addEventListener('wheel', unpin, { passive: true });
  feed.addEventListener('touchmove', unpin, { passive: true });
  refresh();
  return { refresh, showSystem };
}
