// The Roam targets view (board-intel-p2-2026-12-28, part "Roam targets"): a form (start system, jumps, security), a count line, EVERY system within the jumps in the checked bands
// with the raw numbers of the last ESI hour (sortable columns, no score, no top-N), the footer, and a heat area per listed system on the map. The hour and gate files come from the
// CampsController while this view is open or its map switch is on and has a search to draw; the start system and the list stay on this device (the Map layer is the only place they go). The bands,
// the jumps and the sort are remembered in plugin storage. Every string from a file goes in through textContent.
import type { CampsController } from '../app/campsctl.js';
import type { Universe } from '../data/universe.js';
import { BEHIND_TEXT, CAMP_STATES, STATE_LABEL, clean, footerText, labelsOf, oldSentence, outOfDateSentence, secBand, secText, snapshotAge, type Band } from '../logic/camps.js';
import type { DatasetView, GateState, GatesNow, SystemsHour } from '../logic/datasets.js';
import type { Reference } from '../logic/location.js';
import type { MapAreas } from '../logic/markers.js';
import { BANDS as ALL_BANDS, firstDir, hourCollected, parseJumps, roamAreas, roamTargets, sortRoam, type RoamRow, type SortKey, type SortPref } from '../logic/roam.js';
import { button, el, icon, setTail, statePicker } from './dom.js';

export const HOOKS = ['roam', 'roam-form', 'roam-start', 'roam-jumps', 'roam-sec', 'roam-avoid-states', 'roam-go', 'roam-map', 'roam-banner', 'roam-count', 'roam-sort', 'roam-row', 'roam-state', 'foot', 'foot-hour', 'foot-age', 'foot-delay', 'foot-caveat', 'foot-credit'];
export const CLASSES = ['in-view-body', 'in-form', 'in-field', 'in-field-fit', 'in-lab', 'in-input', 'in-checks', 'in-check', 'in-btn', 'in-switch', 'in-switch-track', 'in-banner', 'in-route-head', 'in-head', 'in-roam', 'in-hc', 'in-sys', 'in-sec', 'in-jumps', 'in-row', 'in-feed', 'in-msg', 'in-foot', 'in-foot-line', 'in-behind', 'in-attr', 'in-ico'];
export const STATES = ['idle', 'ready', 'empty', 'not_collected', 'not_found', 'bad_jumps', 'loading', 'newer', 'not_published', 'unavailable', 'info', 'stale', 'cut'];

const NOMAP = 'The Map plugin is missing or off, so nothing is drawn on the map. The list keeps working.';
const MESSAGES: Record<'idle' | 'loading' | 'newer' | 'not_published' | 'unavailable', [string, string]> = {
  idle: ['Roam targets', 'Every system within the jumps of a start system, with its NPC kills, ship and pod kills and jumps of the last ESI hour.'],
  loading: ['Loading roam targets', 'Asking the data service.'],
  newer: ['Published in a newer format', 'Update the app to read it. Nothing is shown from a format this version does not know.'],
  not_published: ['Not published on this server yet', 'The data API has not published this dataset yet.'],
  unavailable: ['Not available', 'The data API is not available right now.'],
};
const BAD_JUMPS: [string, string] = ['Jumps needed', 'Enter a whole number of jumps, 1 or more.'];
const BAD_JUMPS_ID = 'in-roam-msg';
/** The six columns: the sort key, the head label (the plus breaks before "pod"), and whether the cells are numbers. */
const COLUMNS: { key: SortKey; label: string; num: boolean }[] = [
  { key: 'name', label: 'System', num: false }, { key: 'sec', label: 'Sec', num: false }, { key: 'away', label: 'Away', num: true },
  { key: 'npc', label: 'NPC kills', num: true }, { key: 'kills', label: 'Ship+pod kills', num: true }, { key: 'jumps', label: 'Jumps', num: true },
];
const BANDS: [Band, string][] = [['high', 'High-sec'], ['low', 'Low-sec'], ['null', 'Null-sec']];

/** The part of the controller this view uses. */
export type RoamPort = Pick<CampsController, 'want' | 'gatesNow' | 'systemsHour' | 'onChange'>;
/** The `roam` sub-layer of the map: the heat areas, nothing else (there is no marker stand-in; a Map older than 1.2.0 reads as missing, see logic/mapservice.ts). `state()` is `missing` when the map did not answer. */
/** `wake` asks the Map once (a ping), after the first open has cleared the sub-layer. */
export interface RoamLayer { set(areas: MapAreas): void; clear(): void; wake?(): void; state(): 'ok' | 'missing' }
export interface RoamViewDeps {
  ctl: RoamPort; u: Universe; now: () => number; origins: () => Reference[]; layer: RoamLayer | null; mapOn: boolean; saveMapOn: (on: boolean) => void;
  /** What storage held at start (already read and checked), and where each change goes (fire and forget). */
  bands: Band[]; saveBands(b: Band[]): void; avoidStates: readonly GateState[]; saveAvoidStates(s: GateState[]): void; jumps: string; saveJumps(j: string): void; sort: SortPref; saveSort(s: SortPref): void;
  /** The universe-wide computation; the tests count its calls. Default: `roamTargets`. */
  targets?: typeof roamTargets;
}
export interface RoamView { el: HTMLElement; open(on: boolean): void; refresh(): void }

/** What Find targets asked: the start as a universe index (null: no such system), the jumps (null: not a whole number from 1) and the bands. */
interface Asked { start: number | null; jumps: number | null; bands: Band[] }

const hh = (iso: string): string => new Date(Date.parse(iso)).toISOString().slice(11, 13);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function mountRoam(parent: HTMLElement, d: RoamViewDeps): RoamView {
  const body = el('div', { cls: 'in-view-body', t: 'roam' });
  parent.append(body);
  let wish = d.mapOn;   // the stored switch; a missing Map does not change it
  let mapOn = false, wanted = false;   // the switch as it works, and whether the controller keeps the files fresh for the drawing
  let asked: Asked | null = null;
  let onMap = false;   // the roam layer holds a drawing of ours
  let sent = '';       // what the layer was last given: an unchanged answer is not sent again (each send rebuilds the Map's static cache)
  let woken = false;
  let sort: SortPref = { ...d.sort };
  let pendingFocus: SortKey | null = null, fresh = true;   // `fresh`: the next list starts at the top (a new Find targets)

  // The form is built once and is the fixed first child of the body: a redraw replaces only the nodes after it, so what the user typed and the focus survive
  // (Chromium moves focus to the body when the focused node leaves the tree).
  const form = el('form', { cls: 'in-form', t: 'roam-form' });
  form.setAttribute('novalidate', '');
  const field = (label: string, t: string, fit: boolean): HTMLInputElement => {
    const lab = el('label', { cls: fit ? 'in-field in-field-fit' : 'in-field' });
    const input = el('input', { cls: 'in-input', t });
    lab.append(el('span', { cls: 'in-lab', text: label }), input);
    form.append(lab);
    return input;
  };
  const start = field('Start system', 'roam-start', false);
  const jumps = field('Jumps', 'roam-jumps', true);
  jumps.type = 'number'; jumps.setAttribute('min', '1'); jumps.setAttribute('step', '1'); jumps.value = d.jumps;
  const group = el('div', { cls: 'in-field in-field-fit', t: 'roam-sec' });
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Security');
  const checks = el('span', { cls: 'in-checks' });
  const boxes = new Map<Band, HTMLInputElement>();
  const checked = (): Band[] => ALL_BANDS.filter(b => boxes.get(b)!.checked);
  for (const [band, label] of BANDS) {
    const lab = el('label', { cls: 'in-check' });
    const box = el('input');
    box.type = 'checkbox';
    box.checked = d.bands.includes(band);
    box.addEventListener('change', () => { d.saveBands(checked()); });
    boxes.set(band, box);
    lab.append(box, document.createTextNode(label));
    checks.append(lab);
  }
  group.append(el('span', { cls: 'in-lab', text: 'Security' }), checks);
  form.append(group);
  // "Leave out systems with": the gate states that take a system out of the list. It applies live (a change saves the set and redraws), unlike the bands, which apply at Find targets.
  let leaveOut: readonly string[] = CAMP_STATES.filter(x => d.avoidStates.includes(x));
  const leavePicker = statePicker({
    cls: 'in-field in-field-fit', t: 'roam-avoid-states', lab: 'Leave out systems with', aria: 'Leave out systems with a gate in these states', states: CAMP_STATES, label: x => STATE_LABEL[x as GateState], set: leaveOut,
    onChange: checked => { leaveOut = checked; d.saveAvoidStates(checked as GateState[]); refresh(); },
  });
  form.append(leavePicker.el);
  const go = el('button', { cls: 'in-btn', t: 'roam-go' });
  go.type = 'submit';
  go.append(icon('read', 'in-ico'), document.createTextNode('Find targets'));
  const sw = button({ cls: 'in-switch', t: 'roam-map' });
  sw.setAttribute('role', 'switch');
  const track = el('span', { cls: 'in-switch-track' });
  track.setAttribute('aria-hidden', 'true');
  sw.append(track, document.createTextNode('Show on map'));
  form.append(go, sw);
  let savedJumps = d.jumps;
  const saveJumps = (): void => { const v = jumps.value.trim(); if (v !== savedJumps) { savedJumps = v; d.saveJumps(v); } };
  jumps.addEventListener('change', saveJumps);
  // Start begins as the first origin; the tracker may not have polled yet at mount, so open() tries again while the field is still empty.
  const fillStart = (): void => {
    const origin = d.origins()[0];
    if (start.value === '' && origin !== undefined) start.value = d.u.names[origin.system] ?? '';
  };
  fillStart();

  // The count line is one node for the life of the view: a refresh that leaves its text unchanged keeps it, so a screen reader does not announce it again.
  const count = el('p', { cls: 'in-route-head', t: 'roam-count' });
  count.setAttribute('role', 'status');
  let listEl: HTMLElement | null = null;
  let listSig = '';     // what the kept list was built from (the rows and the sort): an equal answer keeps the list, a redraw every minute would rebuild thousands of rows
  let listTop = 0;      // the list's scrollTop as of its last scroll event: a list rebuilt for a changed answer starts where the old one was

  const mapMissing = (): boolean => d.layer === null || d.layer.state() === 'missing';

  function message(v: [string, string], id?: string): HTMLElement {
    const feed = el('div', { cls: 'in-feed' });
    const m = el('div', { cls: 'in-msg', t: 'roam-state' });
    m.setAttribute('role', 'status');
    if (id !== undefined) m.setAttribute('id', id);
    m.append(el('b', { text: v[0] }), el('span', { text: v[1] }));
    feed.append(m);
    return feed;
  }
  function banner(text: string, state: 'info' | 'stale' | 'cut' = 'info'): HTMLElement {
    const p = el('p', { cls: 'in-banner', t: 'roam-banner', state, text });
    p.setAttribute('role', 'status');
    return p;
  }
  /** The ESI hour line first (when the hour was collected), then lines 1 to 3 of the gates footer, then the credit of each file. */
  function foot(h: SystemsHour, g: GatesNow, collected: boolean): HTMLElement {
    const lines = footerText(g, d.now());
    const box = el('div', { cls: 'in-foot', t: 'foot' });
    if (collected) box.append(el('p', { cls: 'in-foot-line', t: 'foot-hour', text: `ESI hour ${hh(h.hour_start)}:00-${hh(new Date(Date.parse(h.hour_start) + 3_600_000).toISOString())}:00 UTC.` }));
    const age = el('p', { cls: 'in-foot-line', t: 'foot-age' });
    if (lines[0].endsWith(BEHIND_TEXT)) age.append(document.createTextNode(lines[0].slice(0, -BEHIND_TEXT.length)), el('span', { cls: 'in-behind', text: BEHIND_TEXT }));
    else age.textContent = lines[0];
    box.append(age);
    for (const line of lines.slice(1)) box.append(el('p', { cls: 'in-foot-line', t: line.startsWith('zKillboard') ? 'foot-delay' : 'foot-caveat', text: line }));
    box.append(el('p', { cls: 'in-attr', t: 'foot-credit', text: h.credit }), el('p', { cls: 'in-attr', t: 'foot-credit', text: g.credit }));
    return box;
  }

  function press(key: SortKey): void {
    sort = sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: firstDir(key) };
    d.saveSort({ ...sort });
    pendingFocus = key;
    refresh();
  }
  /** The list's first row: one sort button per column; only the active column carries aria-sort. */
  function headRow(): HTMLElement {
    const li = el('li', { cls: 'in-roam in-head' });
    li.setAttribute('role', 'row');
    for (const c of COLUMNS) {
      const cell = el('span');
      cell.setAttribute('role', 'columnheader');
      if (c.num) cell.setAttribute('data-num', '');
      if (c.key === sort.key) cell.setAttribute('aria-sort', sort.dir === 'asc' ? 'ascending' : 'descending');
      const b = el('button', { cls: 'in-hc', t: 'roam-sort' });
      b.setAttribute('type', 'button'); b.setAttribute('data-key', c.key);
      if (c.key === 'kills') b.append(document.createTextNode('Ship+'), document.createElement('wbr'), document.createTextNode('pod kills'));
      else b.append(document.createTextNode(c.label));
      b.append(icon('down', 'in-ico'));
      b.addEventListener('click', () => press(c.key));
      cell.append(b);
      li.append(cell);
    }
    return li;
  }
  function rowEl(r: RoamRow): HTMLElement {
    const li = el('li', { cls: 'in-row', t: 'roam-row' });
    li.setAttribute('role', 'row');
    const row = el('div', { cls: 'in-roam' });
    row.setAttribute('role', 'none');
    const sys = el('span', { cls: 'in-sys', text: r.name });
    sys.setAttribute('role', 'cell'); sys.setAttribute('title', r.name);
    const sec = el('span', { cls: 'in-sec', text: secText(r.sec) });
    sec.setAttribute('role', 'cell'); sec.setAttribute('data-sec', secBand(r.sec));
    row.append(sys, sec);
    for (const text of [`${r.away} j`, String(r.npc), String(r.kills), String(r.jumps)]) {
      const c = el('span', { cls: 'in-jumps', text });
      c.setAttribute('role', 'cell'); c.setAttribute('data-num', '');
      row.append(c);
    }
    li.append(row);
    return li;
  }

  function refresh(): void {
    const missing = mapMissing();
    mapOn = wish && !missing;
    // Data is asked for the drawing only once there is a search to draw.
    const drawable = mapOn && asked !== null && asked.start !== null && asked.jumps !== null && asked.bands.length > 0;
    if (drawable !== wanted) { wanted = drawable; d.ctl.want('mapRoam', drawable); }
    if (missing && onMap) { onMap = false; d.layer?.clear(); }
    sw.setAttribute('aria-checked', mapOn ? 'true' : 'false');
    if (missing) sw.setAttribute('disabled', ''); else sw.removeAttribute('disabled');
    // What a redraw keeps: the list's scroll position, and the focus on a sort button (after a press, or when it was there already).
    const wasFresh = fresh;
    if (fresh) listTop = 0;
    fresh = false;
    // A view that is off (`data-off`, the tab is on another view) or not in the tree builds no DOM; the tab switch calls refresh() again when the view is back. A switched-off body stays attached,
    // so the list keeps its scroll position by itself.
    const connected = body.isConnected && !body.hasAttribute('data-off');
    const active = document.activeElement as HTMLElement | null;
    const focusKey: SortKey | null = pendingFocus ?? (active !== null && body.contains(active) && active.getAttribute('data-t') === 'roam-sort' ? (active.getAttribute('data-key') as SortKey) : null);
    pendingFocus = null;
    const parts: HTMLElement[] = [form];
    if (missing) parts.push(banner(NOMAP));
    const base = parts.length;
    let drawn = false, list: HTMLElement | null = null;
    let state: string;
    const hv: DatasetView<SystemsHour> | null = d.ctl.systemsHour();
    const gv: DatasetView<GatesNow> | null = d.ctl.gatesNow();
    const gates = (): GatesNow | null => (gv !== null && gv.kind === 'ok' ? gv.data : null);
    if (asked === null) { state = 'idle'; parts.push(message(MESSAGES.idle)); }
    else if (asked.jumps === null) { state = 'bad_jumps'; parts.push(message(BAD_JUMPS, BAD_JUMPS_ID)); }
    else if (asked.start === null) { state = 'not_found'; parts.push(message(['Unknown start system', 'No system of that name is known.'])); }
    else if (asked.bands.length === 0) { state = 'empty'; parts.push(message(['No targets', 'No security band is checked.'])); }
    else if (hv === null) { state = 'loading'; parts.push(message(MESSAGES.loading)); }
    else if (hv.kind !== 'ok') { state = hv.kind; parts.push(message(MESSAGES[hv.kind])); }
    // An off view whose map switch is off uses no result: it skips the universe-wide computation (the tab switch refreshes again when the view is back).
    else if (!connected && !mapOn) state = body.getAttribute('data-state') ?? 'idle';
    else try {
      const h = hv.data, g = gates(), n = asked.jumps, from = clean(d.u.names[asked.start]);
      if (!hourCollected(h)) {
        state = 'not_collected';
        parts.push(message(['Hour not collected', `The last ESI hour (${hh(h.hour_start)}:00 UTC) was not collected, so nothing is listed.`]));
        if (g !== null) parts.push(foot(h, g, false));
      } else if (gv === null) { state = 'loading'; parts.push(message(MESSAGES.loading)); }
      else if (g === null) { const k = gv.kind as 'newer' | 'not_published' | 'unavailable'; state = k; parts.push(message(MESSAGES[k])); }
      else {
        // The age of the gates snapshot at this redraw. Over 4 minutes a banner says so; past window_s the camps no longer exclude a system (the hour file is current, the camps are not).
        const age = snapshotAge(g.generated_at, d.now(), g.window_s);
        const rows = (d.targets ?? roamTargets)(d.u, asked.start, n, asked.bands, h, g, age.kind === 'out_of_date' ? [] : leaveOut);
        if (age.kind === 'old') parts.push(banner(oldSentence(age.ms), 'stale'));
        if (rows.length === 0) {
          state = 'empty';
          if (age.kind === 'out_of_date') parts.push(banner(outOfDateSentence(age.ms), 'stale'));
          parts.push(message(['No targets', `Nothing within ${plural(n, 'jump', 'jumps')} of ${from} is in the checked security bands, or every system there has a gate in a left-out state.`]), foot(h, g, true));
        } else {
          state = 'ready';
          if (age.kind === 'out_of_date') parts.push(banner(outOfDateSentence(age.ms), 'stale'));
          else {
            if (leaveOut.length > 0) parts.push(banner(`Left out: systems with a gate in these states: ${labelsOf(leaveOut)}.`));
            // The trimmer drops only gates in state kills: a system with such a gate may still be listed, but only matters while Kills is left out.
            const dropped = g.trimmed === true && leaveOut.includes('kills') ? (typeof g.trimmed_gates === 'number' ? g.trimmed_gates : -1) : 0;
            if (dropped !== 0) parts.push(banner(`The collector trimmed the snapshot to keep it small: ${dropped < 0 ? 'some gates with kills only are not in it, so systems with those gates' : dropped === 1 ? '1 more gate with kills only is not in it, so a system with that gate' : `${dropped} more gates with kills only are not in it, so systems with those gates`} may still be listed.`, 'cut'));
          }
          // The heat goes in the default order (highest NPC kills first); past the Map's 256 items the rest is not drawn, and the banner says how many systems that is.
          if (mapOn && d.layer !== null) {
            const { areas, sent: ids } = roamAreas(rows);
            if (ids < rows.length) parts.push(banner(`The map draws ${ids} of ${rows.length} systems; the ${rows.length - ids} with the fewest NPC kills are not drawn (the Map takes at most 256 heat areas). The list has them all.`, 'cut'));
            const sig = JSON.stringify(areas);
            if (!onMap || sig !== sent) { d.layer.set(areas); sent = sig; }
            drawn = true; onMap = true;
          }
          const text = `${plural(rows.length, 'system', 'systems')} within ${plural(n, 'jump', 'jumps')} of ${from} in the checked bands; kills and jumps of the last ESI hour.`;
          if (count.textContent !== text) count.textContent = text;
          if (connected) {
            const sig = `${sort.key}:${sort.dir}|${rows.map(r => `${r.system},${r.npc},${r.kills},${r.jumps},${r.away}`).join(';')}`;
            if (listEl !== null && sig === listSig) list = listEl;
            else {
              list = el('ul', { cls: 'in-feed' });
              list.setAttribute('role', 'table'); list.setAttribute('aria-label', 'Roam targets');
              list.append(headRow(), ...sortRoam(rows, sort.key, sort.dir).map(rowEl));
              const made = list;
              made.addEventListener('scroll', () => { if (listEl === made) listTop = made.scrollTop; });
              listSig = sig;
            }
            parts.push(count, list, foot(h, g, true));
          }
        }
      }
    } catch {
      // A file this reader cannot make sense of: the form stays and one message follows.
      console.warn('intel: roam targets could not be read');
      parts.length = base; list = null; drawn = false;
      state = 'unavailable'; parts.push(message(MESSAGES.unavailable));
    }
    // Nothing drawn this refresh: an old drawing must not outlive the answer.
    if (mapOn && !drawn && onMap) { onMap = false; d.layer?.clear(); }
    // The Jumps field names its message while the answer is "Jumps needed".
    if (state === 'bad_jumps') { jumps.setAttribute('aria-invalid', 'true'); jumps.setAttribute('aria-describedby', BAD_JUMPS_ID); }
    else { jumps.removeAttribute('aria-invalid'); jumps.removeAttribute('aria-describedby'); }
    body.setAttribute('data-state', state);
    if (!connected) return;
    // Only the nodes after the form change; the form and a list that is kept are not moved (a move would drop focus and scroll position).
    setTail(body, form, parts.slice(1));
    const rebuilt = list !== listEl;
    listEl = list;
    if (list !== null) {
      if (rebuilt || wasFresh) list.scrollTop = listTop;
      if (rebuilt && focusKey !== null) list.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus({ preventScroll: true });
    }
  }

  function findTargets(): void {
    saveJumps();
    const i = d.u.byName.get(start.value.trim().toLowerCase());
    asked = { start: i === undefined ? null : i, jumps: parseJumps(jumps.value), bands: checked() };
    fresh = true;
    refresh();
  }

  function toggle(): void {
    if (mapMissing()) return;
    wish = !wish;
    d.saveMapOn(wish);
    if (!wish) { onMap = false; d.layer?.clear(); }
    refresh();
  }

  form.addEventListener('submit', e => { e.preventDefault(); findTargets(); });
  sw.addEventListener('click', toggle);
  d.ctl.onChange(() => refresh());
  return { el: body, open: on => {
      d.ctl.want('roam', on);
      body.toggleAttribute('data-off', !on);
      if (on) fillStart();
      // Roam areas carry no expiry and the Map keeps a consumer's layers: after a restart, crash or disable of Intel, old heat would stay. The first open of a lifetime clears it, then asks.
      if (on && !woken) { woken = true; d.layer?.clear(); d.layer?.wake?.(); }
    }, refresh: () => refresh() };
}
