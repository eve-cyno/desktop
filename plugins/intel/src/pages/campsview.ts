// The Gate camps view (board-intel-p2-2026-12-28, part "Gate camps"): origins note and the Show on map switch, a banner, the list head, one row per gate, the footer.
// The data comes from the CampsController while this view is open or its map switch is on (on until the user turns it off); with the view off, only the markers are kept current. Every string from the files goes in through textContent.
import type { CampsController } from '../app/campsctl.js';
import type { Universe } from '../data/universe.js';
import { BEHIND_TEXT, CAMP_STATES, STATE_LABEL, STATE_WORD, campMarkers, belowCount, campRows, emptySentence, footerText, labelsOf, oldSentence, outOfDateSentence, profileText, secText, snapshotAge, trimLine, windowPhrase, type CampRow } from '../logic/camps.js';
import type { DatasetView, GateState, GatesNow } from '../logic/datasets.js';
import type { Reference } from '../logic/location.js';
import type { MapMarker } from '../logic/markers.js';
import { button, el, icon, setTail, statePicker } from './dom.js';

export const HOOKS = ['camps', 'camps-origins', 'camps-map', 'camps-states', 'camps-banner', 'camps-row', 'camps-text', 'camps-profile', 'camps-state', 'foot', 'foot-age', 'foot-delay', 'foot-caveat', 'foot-credit'];
export const CLASSES = ['in-view-body', 'in-tools', 'in-note', 'in-switch', 'in-switch-track', 'in-banner', 'in-head', 'in-camp-main', 'in-feed', 'in-row', 'in-jumps', 'in-state', 'in-where', 'in-sys', 'in-gate', 'in-sec', 'in-camp-kills', 'in-count', 'in-camp-pods', 'in-attackers', 'in-age', 'in-chev', 'in-camp-more', 'in-camp-text', 'in-camp-profile', 'in-msg', 'in-foot', 'in-foot-line', 'in-behind', 'in-attr', 'in-ico'];
export const STATES = ['loading', 'ready', 'empty', 'newer', 'not_published', 'unavailable', 'info', 'stale', 'likely_camp', 'fight', 'gank', 'kills'];

const SCOPE = 'New Eden';
/** An unchanged set goes to the Map again only this long after the last send: once a minute, which renews the markers' expiry (CAMP_TTL_MS). */
const RENEW_MS = 45_000;
const NOORIG = 'No character online and no home system: sorted by state.';
const NOMAP = 'The Map plugin is missing or off, so nothing is drawn on the map. The list keeps working.';
const MESSAGES: Record<'loading' | 'newer' | 'not_published' | 'unavailable', [string, string]> = {
  loading: ['Loading gate camps', 'Asking the data service.'],
  newer: ['Published in a newer format', 'Update the app to read it. Nothing is shown from a format this version does not know.'],
  not_published: ['Not published on this server yet', 'The data API has not published this dataset yet.'],
  unavailable: ['Not available', 'The data API is not available right now.'],
};
const HEAD = ['Jumps', 'State', 'Gate', 'Kills', 'Attackers', 'Last', ''];

/** The part of the controller this view uses. */
export type CampsPort = Pick<CampsController, 'want' | 'gatesNow' | 'profile' | 'loadProfile' | 'onChange'>;
/** The `camps` sub-layer of the map. `state()` is `missing` when the map did not answer. */
/** `set` draws (an empty set keeps the layer listed), `off` keeps it listed as off. `wake` asks the Map once (a ping); the view calls it on its first open, never at mount. */
export interface CampsLayer { set(markers: MapMarker[]): void; off(): void; wake?(): void; state(): 'ok' | 'missing' }
/** `states` is the stored Show set and `mapOn` the stored switch (both read at start-up, already parsed); `saveStates` writes the first on each change and `saveMapOn` the second on a click, fire and forget. */
export interface CampsViewDeps { ctl: CampsPort; states: readonly GateState[]; saveStates: (states: GateState[]) => void; u: Universe; now: () => number; origins: () => Reference[]; layer: CampsLayer | null; mapOn: boolean; saveMapOn: (on: boolean) => void }
export interface CampsView { el: HTMLElement; open(on: boolean): void; refresh(): void }

const keyOf = (r: CampRow): string => `${r.from}>${r.to}`;

/** The gates file as this view reads it: one place that can find it unreadable, for both the list and the markers. */
type Reading =
  | { kind: 'loading' | 'newer' | 'not_published' | 'unavailable' | 'unreadable' }
  | { kind: 'ok'; g: GatesNow; stale: boolean; stamp: string; age: ReturnType<typeof snapshotAge>; rows: CampRow[] };

function originsText(refs: Reference[]): string {
  const items = refs.map(r => (r.kind === 'home' ? `home ${r.label}` : r.label));
  if (items.length === 0) return NOORIG;
  const list = items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
  return `By jumps from ${list}`;
}

export function mountCamps(parent: HTMLElement, d: CampsViewDeps): CampsView {
  const body = el('div', { cls: 'in-view-body', t: 'camps' });
  parent.append(body);
  const opened = new Set<string>();
  const mains = new Map<string, HTMLButtonElement>();
  let wish = d.mapOn;   // the stored switch; a missing Map does not change it
  let mapOn = false;    // the switch as it works: the wish, while the Map answers
  let wanted = false;
  let sent: string | null = null, sentAt = 0;   // what the layer was last given
  let woken = false;

  const sw = (): HTMLButtonElement => {
    const b = button({ cls: 'in-switch', t: 'camps-map' });
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', mapOn ? 'true' : 'false');
    const track = el('span', { cls: 'in-switch-track' });
    track.setAttribute('aria-hidden', 'true');
    b.append(track, document.createTextNode('Show on map'));
    b.addEventListener('click', () => toggle());
    return b;
  };

  const tools = el('div', { cls: 'in-tools' });
  const origins = el('span', { cls: 'in-note', t: 'camps-origins' });
  const swEl = sw();
  tools.append(origins, swEl);
  let shown: readonly string[] = CAMP_STATES.filter(x => d.states.includes(x));
  const picker = statePicker({
    cls: 'in-tools', t: 'camps-states', lab: 'Show', aria: 'States to show', states: CAMP_STATES, label: x => STATE_LABEL[x as GateState], set: shown,
    onChange: checked => { shown = checked; d.saveStates(checked as GateState[]); refresh(); },
  });

  const banner = (state: 'info' | 'stale' | 'cut', text: string): HTMLElement => {
    const p = el('p', { cls: 'in-banner', t: 'camps-banner', state, text });
    p.setAttribute('role', 'status');
    return p;
  };

  const message = (v: [string, string]): HTMLElement => {
    const feed = el('div', { cls: 'in-feed' });
    const m = el('div', { cls: 'in-msg', t: 'camps-state' });
    m.setAttribute('role', 'status');
    m.append(el('b', { text: v[0] }), el('span', { text: v[1] }));
    feed.append(m);
    return feed;
  };

  function foot(g: GatesNow, short: boolean): HTMLElement {
    const lines = footerText(g, d.now());
    const box = el('div', { cls: 'in-foot', t: 'foot' });
    const age = el('p', { cls: 'in-foot-line', t: 'foot-age' });
    if (lines[0].endsWith(BEHIND_TEXT)) age.append(document.createTextNode(lines[0].slice(0, -BEHIND_TEXT.length)), el('span', { cls: 'in-behind', text: BEHIND_TEXT }));
    else age.textContent = lines[0];
    box.append(age);
    if (!short) {
      for (const line of lines.slice(1)) box.append(el('p', { cls: 'in-foot-line', t: line.startsWith('zKillboard') ? 'foot-delay' : 'foot-caveat', text: line }));
    }
    box.append(el('p', { cls: 'in-attr', t: 'foot-credit', text: g.credit }));
    return box;
  }

  function profileOf(r: CampRow): string | null {
    const p = d.ctl.profile();
    if (p === null || p.kind !== 'ok') return null;
    return profileText(p.data.gates.find(x => x.system_id === r.from && x.to_system_id === r.to), p.data.history_days, p.data.trimmed === true, p.data.window_end);
  }

  function rowEl(r: CampRow, now: number): HTMLElement {
    const open = opened.has(keyOf(r));
    const li = el('li', { cls: 'in-row', t: 'camps-row' });
    li.setAttribute('data-open', open ? '1' : '0');
    const main = button({ cls: 'in-camp-main' });
    main.setAttribute('aria-expanded', open ? 'true' : 'false');
    main.setAttribute('aria-label', `Show the gate ${r.fromName} to ${r.toName}`);
    const where = el('span', { cls: 'in-where' });
    const gate = el('span', { cls: 'in-gate' });
    const sec = el('span', { cls: 'in-sec', text: secText(r.sec) });
    sec.setAttribute('data-sec', r.band);
    gate.append(sec, document.createTextNode(`gate to ${r.toName}`));
    where.append(el('span', { cls: 'in-sys', text: r.fromName }), gate);
    const n = r.gate.ship_kills_60m > 0 ? r.gate.ship_kills_60m : r.gate.ship_kills_120m, p = r.gate.ship_kills_60m > 0 ? r.gate.pod_kills_60m : r.gate.pod_kills_120m;
    const kills = el('span', { cls: 'in-camp-kills' });
    kills.append(el('span', { cls: 'in-count', text: String(n) }), el('span', { cls: 'in-camp-pods', text: `${n === 1 ? 'ship' : 'ships'}${p > 0 ? `, ${p} ${p === 1 ? 'pod' : 'pods'}` : ''}` }));
    main.append(
      el('span', { cls: 'in-jumps', text: r.jumps === null ? '–' : `${r.jumps} j` }),
      el('span', { cls: 'in-state', state: r.state, text: STATE_WORD[r.state] }),
      where, kills,
      el('span', { cls: 'in-attackers', text: r.attackers }),
      el('span', { cls: 'in-age', text: `${Math.max(0, Math.floor((now - Date.parse(r.gate.last_kill)) / 60_000))}m` }),
      icon('chev', 'in-ico in-chev'),
    );
    main.addEventListener('click', () => {
      const k = keyOf(r);
      if (opened.has(k)) opened.delete(k); else { opened.add(k); void d.ctl.loadProfile(); }
      refresh(k);
    });
    mains.set(keyOf(r), main);
    li.append(main);
    if (open) {
      const more = el('div', { cls: 'in-camp-more' });
      more.append(el('p', { cls: 'in-camp-text', t: 'camps-text', text: r.text }));
      const prof = profileOf(r);
      if (prof !== null) more.append(el('p', { cls: 'in-camp-profile', t: 'camps-profile', text: prof }));
      li.append(more);
    }
    return li;
  }

  function head(): HTMLElement {
    const h = el('div', { cls: 'in-camp-main in-head' });
    h.setAttribute('aria-hidden', 'true');
    h.append(...HEAD.map(c => el('span', { text: c })));
    return h;
  }

  function toggle(): void {
    if (d.layer === null || d.layer.state() === 'missing') return;
    wish = !wish;
    d.saveMapOn(wish);
    refresh();
  }

  function read(refs: Reference[]): Reading {
    const v: DatasetView<GatesNow> | null = d.ctl.gatesNow();
    if (v === null) return { kind: 'loading' };
    if (v.kind !== 'ok') return { kind: v.kind };
    try {
      const g = v.data;
      const stamp = new Date(Date.parse(g.generated_at)).toISOString().slice(11, 16);
      const age = snapshotAge(g.generated_at, d.now(), g.window_s);
      const rows = age.kind === 'out_of_date' ? [] : campRows(g, d.u, refs.map(r => r.system)).filter(r => shown.includes(r.state));
      return { kind: 'ok', g, stale: v.stale, stamp, age, rows };
    } catch {
      return { kind: 'unreadable' };
    }
  }

  /** Gives the layer what the switch and the file say. A missing Map is left alone: its writer keeps what it had and retries. */
  function draw(missing: boolean, markers: MapMarker[]): void {
    if (d.layer === null) return;
    if (missing) { sent = null; return; }
    const sig = mapOn ? JSON.stringify(markers.map(({ expiresAt: _expiresAt, ...m }) => m)) : 'off';
    if (sig === sent && (!mapOn || markers.length === 0 || Math.abs(d.now() - sentAt) < RENEW_MS)) return;
    sent = sig; sentAt = d.now();
    if (mapOn) d.layer.set(markers); else d.layer.off();
  }

  /** `keep`: the row whose button keeps the keyboard focus across the redraw (the clicked row, or the one that had it). */
  function refresh(keep?: string): void {
    const mapMissing = d.layer === null || d.layer.state() === 'missing';
    mapOn = wish && !mapMissing;
    if (mapOn !== wanted) { wanted = mapOn; d.ctl.want('mapCamps', mapOn); }
    const refs = d.origins();
    const r = read(refs);
    // An out-of-date or unreadable file empties the layer: an old drawing must not outlive the answer.
    draw(mapMissing, r.kind === 'ok' ? campMarkers(r.rows, d.now()) : []);
    if (body.hasAttribute('data-off')) return;   // no list is built behind another tab; opening the tab refreshes
    const active = typeof document === 'undefined' ? null : document.activeElement;
    const had = keep ?? [...mains].find(([, b]) => b === active)?.[0];
    mains.clear();
    const parts: HTMLElement[] = [picker.el];
    // The tools row is built once (a rebuilt switch would lose the keyboard focus).
    const note = originsText(refs);
    if (origins.textContent !== note) origins.textContent = note;
    swEl.setAttribute('aria-checked', mapOn ? 'true' : 'false');
    if (mapMissing) swEl.setAttribute('disabled', ''); else swEl.removeAttribute('disabled');
    if (mapMissing) parts.push(banner('info', NOMAP));
    const base = parts.length;
    let state: string;
    if (r.kind !== 'ok') {
      if (r.kind === 'unreadable') console.warn('intel: gate camps could not be read');
      state = r.kind === 'unreadable' ? 'unavailable' : r.kind;
      parts.push(message(MESSAGES[state as keyof typeof MESSAGES]));
    } else try {
      const { g, stale, stamp, age, rows } = r;
      if (stale) parts.push(banner('stale', `Not refreshed since ${stamp} UTC. The data API is not available right now.`));
      if (age.kind === 'old') parts.push(banner('stale', oldSentence(age.ms)));
      // The trimmer drops only gates in state kills: with Kills unchecked and a list, nothing checked is missing. An empty answer carries the trim line whatever the Show set is (the data tool's does).
      const cut = trimLine(g);
      if (cut !== null && age.kind !== 'out_of_date' && (shown.includes('kills') || rows.length === 0)) parts.push(banner('cut', cut));
      const below = age.kind === 'out_of_date' ? 0 : belowCount(g, d.u, shown);
      if (age.kind === 'out_of_date') {
        // Past window_s: no rows and no empty answer, which would read as safe. The board's `unavailable` state keeps this change copy only.
        state = 'unavailable';
        parts.push(message(['Out of date', outOfDateSentence(age.ms)]), foot(g, true));
      } else if (shown.length === 0) {
        state = 'empty';
        parts.push(message(['No gates listed', 'No state is checked.']));
      } else if (rows.length === 0 && below > 0) {
        // Kills exist, but none in a checked state (a state this reader does not know counts as other, as in the data tool). A trimmed file adds the gates the collector dropped (all in state kills) while Kills is unchecked.
        state = 'empty';
        const lost = g.trimmed === true && !shown.includes('kills');
        const n = below + (lost && typeof g.trimmed_gates === 'number' ? g.trimmed_gates : 0);
        const count = lost && typeof g.trimmed_gates !== 'number' ? `${n} or more gates` : `${n} ${n === 1 ? 'gate' : 'gates'}`;
        parts.push(message(['No gates listed', `No gate is in the checked ${shown.length === 1 ? 'state' : 'states'} (${labelsOf(shown)}); ${count} had kills in the last ${windowPhrase(g.window_s)} in other states. Check those states to list them. That is not proof of safety: only kills that reached zKillboard count.`]), foot(g, true));
      } else if (rows.length === 0) {
        state = 'empty';
        parts.push(message(['No kills seen', emptySentence(SCOPE, g.window_s)]), foot(g, true));
      } else {
        state = 'ready';
        const list = el('ul', { cls: 'in-feed' });
        const now = d.now();
        list.append(...rows.map(r => rowEl(r, now)));
        parts.push(head(), list, foot(g, false));
      }
    } catch {
      // A file this reader cannot make sense of: the page keeps its tools and says so, instead of throwing out of a tab switch. The markers leave the map with it.
      console.warn('intel: gate camps could not be read');
      draw(mapMissing, []);
      state = 'unavailable'; parts.length = base; parts.push(message(MESSAGES.unavailable));
    }
    body.setAttribute('data-state', state);
    setTail(body, tools, parts);
    if (had !== undefined) mains.get(had)?.focus();
  }

  d.ctl.onChange(() => refresh());
  return { el: body, open: on => { body.toggleAttribute('data-off', !on); d.ctl.want('camps', on); if (on && !woken) { woken = true; d.layer?.wake?.(); } }, refresh: () => refresh() };
}
