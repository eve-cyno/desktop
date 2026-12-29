// The Route danger view (board-intel-p2-2026-12-28, part "Route danger"): a form, a head sentence naming the worst hop, one row per hop, the footer, and the route on the map.
// The route is asked of the Map plugin on Check route; the gate kills come from the CampsController while this view is open or its map switch is on and has a route to draw. The route and the
// systems stay on this device: the Map call and the Map layer are the only places they go. Every string from a file or the Map goes in through textContent.
import type { CampsController } from '../app/campsctl.js';
import type { Universe } from '../data/universe.js';
import { BEHIND_TEXT, CAMP_STATES, STATE_LABEL, STATE_WORD, footerText, knownState, oldSentence, outOfDateSentence, snapshotAge } from '../logic/camps.js';
import type { DatasetView, GateState, GatesNow } from '../logic/datasets.js';
import type { Reference } from '../logic/location.js';
import type { MapMarker, MapRoute } from '../logic/markers.js';
import { AVOID_MAX, avoidList, dangerLayer, headText, hopNames, hopText, readLegs, routeDanger, systemText, worseGate, type Leg } from '../logic/routedanger.js';
import { button, el, icon, setTail, statePicker } from './dom.js';

export const HOOKS = ['route', 'route-form', 'route-from', 'route-to', 'route-bridges', 'route-avoid', 'route-avoid-states', 'route-go', 'route-map', 'route-banner', 'route-head', 'route-hop', 'route-text', 'route-state', 'foot', 'foot-age', 'foot-delay', 'foot-caveat', 'foot-credit'];
export const CLASSES = ['in-view-body', 'in-form', 'in-field', 'in-field-fit', 'in-lab', 'in-input', 'in-checks', 'in-check', 'in-btn', 'in-switch', 'in-switch-track', 'in-banner', 'in-route-head', 'in-head', 'in-hop', 'in-rank', 'in-hop-way', 'in-sys', 'in-tag', 'in-bridge', 'in-state', 'in-hop-sys', 'in-row', 'in-feed', 'in-camp-more', 'in-camp-text', 'in-msg', 'in-foot', 'in-foot-line', 'in-behind', 'in-attr', 'in-ico'];
export const STATES = ['idle', 'ready', 'not_found', 'loading', 'newer', 'not_published', 'unavailable', 'out_of_date', 'info', 'cut', 'stale', 'likely_camp', 'fight', 'gank', 'kills', 'none'];

const NOMAP = 'The Map plugin is missing or off, so nothing is drawn on the map. The list keeps working.';
const NOROUTE: [string, string] = ['Route not available', 'The Map plugin is missing or off, so no route can be asked.'];
const MESSAGES: Record<'idle' | 'loading' | 'newer' | 'not_published' | 'unavailable', [string, string]> = {
  idle: ['Route danger', 'Each hop is checked against the gate kills of the last 2 hours.'],
  loading: ['Loading gate camps', 'Asking the data service.'],
  newer: ['Published in a newer format', 'Update the app to read it. Nothing is shown from a format this version does not know.'],
  not_published: ['Not published on this server yet', 'The data API has not published this dataset yet.'],
  unavailable: ['Not available', 'The data API is not available right now.'],
};
const HEAD = ['#', 'Hop', 'Gates', 'In system, 60 min'];

/** The part of the controller this view uses. */
export type RoutePort = Pick<CampsController, 'want' | 'gatesNow' | 'onChange'>;
/** The `danger` sub-layer of the map. `state()` is `missing` when the map did not answer. */
export interface RouteLayer { set(markers: MapMarker[], routes: MapRoute[]): void; clear(): void; wake?(): void; state(): 'ok' | 'missing' }
/** The Map's `route` call; it throws when the Map cannot be reached. */
export interface RouteParams { from: string; to: string; type: 'gate'; useJumpBridges: boolean; avoid?: number[] }
/** `avoidStates` is the stored "Count as camped" set and `mapOn` the stored map switch (both read at start-up, already parsed); `saveAvoidStates` writes the first on each change and `saveMapOn` the second on a click, fire and forget. */
export interface RouteViewDeps { ctl: RoutePort; avoidStates: readonly GateState[]; saveAvoidStates: (states: GateState[]) => void; u: Universe; now: () => number; origins: () => Reference[]; route: (p: RouteParams) => Promise<unknown>; layer: RouteLayer | null; mapOn: boolean; saveMapOn: (on: boolean) => void }
export interface RouteView { el: HTMLElement; open(on: boolean): void; refresh(): void }

type Answer = { kind: 'none' } | { kind: 'wait' } | { kind: 'not_found'; from: string; to: string } | { kind: 'map' } | { kind: 'ok'; legs: Leg[]; cut: number };

export function mountRoute(parent: HTMLElement, d: RouteViewDeps): RouteView {
  const body = el('div', { cls: 'in-view-body', t: 'route' });
  parent.append(body);
  let wish = d.mapOn;   // the stored switch; a missing Map does not change it
  let mapOn = false, wanted = false;   // the switch as it works, and whether the controller keeps the gates fresh for the drawing
  let bridges = true, avoid = false, seq = 0;
  let answer: Answer = { kind: 'none' };
  let pending: { f: string; t: string } | null = null;   // Check route with Avoid on, waiting for the gates file
  let woken = false;
  let onMap = false;                                     // the danger layer holds a drawing of ours

  // The form is built once, so what the user typed and the focus survive a redraw.
  const form = el('form', { cls: 'in-form', t: 'route-form' });
  const field = (label: string, t: string, ph?: string): HTMLInputElement => {
    const lab = el('label', { cls: 'in-field' });
    const input = el('input', { cls: 'in-input', t });
    if (ph !== undefined) input.placeholder = ph;
    lab.append(el('span', { cls: 'in-lab', text: label }), input);
    form.append(lab);
    return input;
  };
  const check = (label: string, t: string, on: boolean, set: (v: boolean) => void): HTMLInputElement => {
    const lab = el('label', { cls: 'in-check' });
    const box = el('input', { t });
    box.type = 'checkbox';
    box.checked = on;
    box.addEventListener('change', () => { set(box.checked); });
    lab.append(box, document.createTextNode(label));
    form.append(lab);
    return box;
  };
  const from = field('From', 'route-from'), to = field('To', 'route-to', 'System');
  check('Use my jump bridges', 'route-bridges', bridges, v => { bridges = v; });
  const avoidBox = check('Avoid camped systems', 'route-avoid', avoid, v => { avoid = v; syncPicker(); });
  let counted: readonly string[] = CAMP_STATES.filter(x => d.avoidStates.includes(x));
  const picker = statePicker({
    cls: 'in-field in-field-fit', t: 'route-avoid-states', lab: 'Count as camped', aria: 'States that count as camped', states: CAMP_STATES, label: x => STATE_LABEL[x as GateState], set: counted,
    onChange: checked => { counted = checked; d.saveAvoidStates(checked as GateState[]); },
  });
  form.append(picker.el);
  // Out of date (set by `syncAvoid`) disables Avoid and the picker with it; their checks stay as they were.
  let oodNow = false;
  function syncPicker(): void { picker.disable(!avoid || oodNow); }
  syncPicker();
  const go = el('button', { cls: 'in-btn', t: 'route-go' });
  go.type = 'submit';
  go.append(icon('read', 'in-ico'), document.createTextNode('Check route'));
  const sw = button({ cls: 'in-switch', t: 'route-map' });
  sw.setAttribute('role', 'switch');
  const track = el('span', { cls: 'in-switch-track' });
  track.setAttribute('aria-hidden', 'true');
  sw.append(track, document.createTextNode('Show on map'));
  form.append(go, sw);
  // From starts as the first origin; the tracker may not have polled yet at mount, so open() tries again while the field is still empty.
  const fillFrom = (): void => {
    const origin = d.origins()[0];
    if (from.value === '' && origin !== undefined) from.value = d.u.names[origin.system] ?? '';
  };
  fillFrom();

  const mapMissing = (): boolean => d.layer === null || d.layer.state() === 'missing';

  function message(v: [string, string], hook = 'route-state'): HTMLElement {
    const feed = el('div', { cls: 'in-feed' });
    const m = el('div', { cls: 'in-msg', t: hook });
    m.setAttribute('role', 'status');
    m.append(el('b', { text: v[0] }), el('span', { text: v[1] }));
    feed.append(m);
    return feed;
  }
  /** The age of the gates snapshot at this redraw (the view's own clock), or null while there is no readable file. */
  function ageOf(v: DatasetView<GatesNow> | null): ReturnType<typeof snapshotAge> | null {
    return v !== null && v.kind === 'ok' ? snapshotAge(v.data.generated_at, d.now(), v.data.window_s) : null;
  }
  /** While the snapshot is out of date, Avoid is disabled with the reason as its title (the check itself stays as the user left it). The head, when drawn, is its description. */
  function syncAvoid(ood: boolean, ageMs: number, headDrawn: boolean): void {
    oodNow = ood;
    syncPicker();
    if (ood && headDrawn) picker.el.setAttribute('aria-describedby', 'in-route-head'); else picker.el.removeAttribute('aria-describedby');
    if (ood) {
      avoidBox.setAttribute('disabled', '');
      avoidBox.setAttribute('title', outOfDateSentence(ageMs));   // the age this redraw already read: a second read of the clock could say another hour than the head
    } else { avoidBox.removeAttribute('disabled'); avoidBox.removeAttribute('title'); }
    if (ood && headDrawn) avoidBox.setAttribute('aria-describedby', 'in-route-head'); else avoidBox.removeAttribute('aria-describedby');
  }
  function drawLayer(legs: Leg[], g: GatesNow, model: ReturnType<typeof routeDanger>, n: ReturnType<typeof hopNames>): boolean {
    if (!mapOn || d.layer === null) return false;
    const l = dangerLayer(legs, model, g, n, d.now());
    d.layer.set(l.markers, l.routes);
    onMap = true;
    return true;
  }
  /** Behind another tab (`data-off`): the drawing is kept current and no DOM is built; opening the tab refreshes. */
  function redrawHidden(v: DatasetView<GatesNow> | null, ood: boolean): void {
    let drawn = false;
    if (answer.kind === 'ok' && v !== null && v.kind === 'ok' && !ood) {
      try { drawn = drawLayer(answer.legs, v.data, routeDanger(answer.legs, v.data), hopNames(d.u, answer.legs)); }
      catch { console.warn('intel: route danger could not be read'); }
    }
    dropOld(drawn);
  }
  /** Nothing drawn this refresh (not found, a Map error, a file that is not ok or not readable): an old drawing must not outlive the answer. */
  function dropOld(drawn: boolean): void {
    if (mapOn && !drawn && onMap) { onMap = false; d.layer?.clear(); }
  }
  function banner(state: 'info' | 'cut' | 'stale', text: string): HTMLElement {
    const p = el('p', { cls: 'in-banner', t: 'route-banner', state, text });
    p.setAttribute('role', 'status');
    return p;
  }
  /** The collector's trim, in the Route's words (board frame 46): what is not listed, so a hop may read "No gate kills" or "none" for it. Nothing when the file is not trimmed or both counts are 0. */
  function trimBanner(g: GatesNow): string | null {
    if (g.trimmed !== true) return null;
    const lead = 'The collector trimmed this snapshot to keep it small: ';
    const tail = ' not listed; a hop may read No gate kills or none for them.';
    const t = g.trimmed_gates, s = g.trimmed_systems;
    if (typeof t !== 'number' && typeof s !== 'number') return `${lead}some gates with kills only or systems are${tail}`;
    const parts: string[] = [];
    if (typeof t === 'number' && t > 0) parts.push(`${t} ${t === 1 ? 'gate' : 'gates'} with kills only`);
    if (typeof s === 'number' && s > 0) parts.push(`${s} ${s === 1 ? 'system' : 'systems'} with the oldest kills`);
    return parts.length === 0 ? null : `${lead}${parts.join(' and ')} are${tail}`;
  }
  function foot(g: GatesNow): HTMLElement {
    const lines = footerText(g, d.now());
    const box = el('div', { cls: 'in-foot', t: 'foot' });
    const age = el('p', { cls: 'in-foot-line', t: 'foot-age' });
    if (lines[0].endsWith(BEHIND_TEXT)) age.append(document.createTextNode(lines[0].slice(0, -BEHIND_TEXT.length)), el('span', { cls: 'in-behind', text: BEHIND_TEXT }));
    else age.textContent = lines[0];
    box.append(age);
    for (const line of lines.slice(1)) box.append(el('p', { cls: 'in-foot-line', t: line.startsWith('zKillboard') ? 'foot-delay' : 'foot-caveat', text: line }));
    box.append(el('p', { cls: 'in-attr', t: 'foot-credit', text: g.credit }));
    return box;
  }

  function hopRow(h: ReturnType<typeof routeDanger>['hops'][number], worst: boolean, g: GatesNow, n: ReturnType<typeof hopNames>): HTMLElement {
    const li = el('li', { cls: 'in-row', t: 'route-hop' });
    if (worst) li.setAttribute('data-worst', '1');
    if (h.bridge) li.setAttribute('data-bridge', '1');
    const row = el('div', { cls: 'in-hop' });
    const way = el('span', { cls: 'in-hop-way' });
    way.append(el('span', { cls: 'in-sys', text: `${n.name(h.from)} > ${n.name(h.to)}` }));
    if (worst) way.append(el('span', { cls: 'in-tag', text: 'worst hop' }));
    const w = worseGate(h);
    row.append(el('span', { cls: 'in-rank', text: String(h.index + 1) }), way,
      h.bridge ? el('span', { cls: 'in-bridge', text: 'jump bridge, no gate' })
        : el('span', { cls: 'in-state', state: w === null ? 'none' : knownState(w.gate.state), text: w === null ? 'No gate kills' : STATE_WORD[knownState(w.gate.state)] }),
      el('span', { cls: 'in-hop-sys', text: systemText(h) }));
    li.append(row);
    const text = worst ? hopText(h, g, n) : null;
    if (text !== null) {
      const more = el('div', { cls: 'in-camp-more' });
      more.append(el('p', { cls: 'in-camp-text', t: 'route-text', text }));
      li.append(more);
    }
    return li;
  }

  function refresh(): void {
    const missing = mapMissing();
    mapOn = wish && !missing;
    // Data is asked for the drawing only once there is a route answer to draw.
    const drawable = mapOn && (answer.kind === 'ok' || answer.kind === 'wait');
    if (drawable !== wanted) { wanted = drawable; d.ctl.want('mapRoute', drawable); }
    if (missing && onMap) { onMap = false; d.layer?.clear(); }
    const v: DatasetView<GatesNow> | null = d.ctl.gatesNow();
    const age = ageOf(v);
    const ood = age !== null && age.kind === 'out_of_date';
    if (body.hasAttribute('data-off')) { redrawHidden(v, ood); return; }
    sw.setAttribute('aria-checked', mapOn ? 'true' : 'false');
    if (missing) sw.setAttribute('disabled', ''); else sw.removeAttribute('disabled');
    const parts: HTMLElement[] = [form];
    if (missing) parts.push(banner('info', NOMAP));
    const base = parts.length;
    let drawn = false;
    let state: string;
    let headDrawn = false;
    if (answer.kind === 'none') { state = 'idle'; parts.push(message(MESSAGES.idle)); }
    else if (answer.kind === 'wait') { state = 'loading'; parts.push(message(MESSAGES.loading)); }
    else if (answer.kind === 'map') { state = 'unavailable'; parts.push(message(NOROUTE)); }
    else if (answer.kind === 'not_found') { state = 'not_found'; parts.push(message(['No route found', `The map found no route from ${answer.from} to ${answer.to} with these settings.`])); }
    else if (v === null) { state = 'loading'; parts.push(message(MESSAGES.loading)); }
    else if (v.kind !== 'ok') { state = v.kind; parts.push(message(MESSAGES[v.kind])); }
    else {
      try {
        const g = v.data, legs = answer.legs;
        if (ood) {
          // Past window_s: the head says so in place of the sentence, so the view is never blank (a blank view reads as a safe route). No hops, nothing drawn.
          const head = el('p', { cls: 'in-route-head', t: 'route-head', text: outOfDateSentence(age.ms) });
          head.setAttribute('role', 'status');
          head.setAttribute('id', 'in-route-head');
          parts.push(head, el('ul', { cls: 'in-feed' }), foot(g));
          state = 'out_of_date'; headDrawn = true;
        } else {
          const model = routeDanger(legs, g), n = hopNames(d.u, legs);
          if (age !== null && age.kind === 'old') parts.push(banner('stale', oldSentence(age.ms)));
          const trim = trimBanner(g);
          if (trim !== null) parts.push(banner('cut', trim));
          if (answer.cut > 0) parts.push(banner('cut', `Avoiding the ${AVOID_MAX} worst camped systems; ${answer.cut} more ${answer.cut === 1 ? 'is' : 'are'} not avoided.`));
          const head = el('p', { cls: 'in-route-head', t: 'route-head', text: headText(legs, model, n, g.window_s) });
          head.setAttribute('role', 'status');
          const aria = el('div', { cls: 'in-hop in-head' });
          aria.setAttribute('aria-hidden', 'true');
          aria.append(...HEAD.map(c => el('span', { text: c })));
          const list = el('ul', { cls: 'in-feed' });
          list.append(...model.hops.map(h => hopRow(h, h === model.worst, g, n)));
          parts.push(head, aria, list, foot(g));
          state = 'ready';
          drawn = drawLayer(legs, g, model, n);
        }
      } catch {
        // A file this reader cannot make sense of: the form stays, one message follows, and the old drawing leaves the map.
        console.warn('intel: route danger could not be read');
        parts.length = base;
        state = 'unavailable'; parts.push(message(MESSAGES.unavailable));
      }
    }
    dropOld(drawn);
    syncAvoid(ood, age?.ms ?? 0, headDrawn);
    body.setAttribute('data-state', state);
    setTail(body, form, parts.slice(1));
  }

  function checkRoute(): void {
    const f = from.value.trim(), t = to.value.trim();
    if (f === '' || t === '') return;
    void ask(f, t);
  }

  async function ask(f: string, t: string): Promise<void> {
    const mine = ++seq;
    pending = null;
    const g = d.ctl.gatesNow();
    // While the snapshot is out of date the check stays as it is but counts for nothing: the route goes out without an avoid list.
    const useAvoid = avoid && ageOf(g)?.kind !== 'out_of_date';
    if (avoid && g === null) {
      // The camped systems are not known yet: the route goes out once the file is here, with its avoid list, and the view says it is loading.
      pending = { f, t };
      answer = { kind: 'wait' };
      refresh();
      return;
    }
    const params: RouteParams = { from: f, to: t, type: 'gate', useJumpBridges: bridges };
    let cut = 0;
    if (useAvoid && g !== null && g.kind === 'ok') {
      const ends = [f, t].map(x => d.u.byName.get(x.toLowerCase())).filter((i): i is number => i !== undefined).map(i => d.u.ids[i]);
      const a = avoidList(g.data, counted, ends);
      if (a.ids.length > 0) params.avoid = a.ids;
      cut = a.cut;
    }
    let next: Answer;
    try {
      const legs = readLegs(await d.route(params));
      next = legs === null ? { kind: 'not_found', from: f, to: t } : { kind: 'ok', legs, cut };
    } catch (e) {
      // The Map rejects an unknown or misspelled name with not_found and an overlong one with bad_params: that is a route not found. Anything else is a Map that cannot be asked.
      const code = (e as { code?: unknown } | null)?.code;
      next = code === 'not_found' || code === 'bad_params' ? { kind: 'not_found', from: f, to: t } : { kind: 'map' };
    }
    if (mine !== seq) return;   // a newer Check route is on its way
    answer = next;
    refresh();
  }

  function toggle(): void {
    if (mapMissing()) return;
    wish = !wish;
    d.saveMapOn(wish);
    if (!wish) { onMap = false; d.layer?.clear(); }
    refresh();
  }

  form.addEventListener('submit', e => { e.preventDefault(); checkRoute(); });
  sw.addEventListener('click', toggle);
  d.ctl.onChange(() => {
    if (pending !== null && d.ctl.gatesNow() !== null) { const p = pending; void ask(p.f, p.t); return; }
    refresh();
  });
  return { el: body, open: on => { body.toggleAttribute('data-off', !on); d.ctl.want('route', on); if (on) fillFrom(); if (on && !woken) { woken = true; d.layer?.wake?.(); } }, refresh: () => refresh() };
}
