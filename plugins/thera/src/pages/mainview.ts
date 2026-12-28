// The view of the board (plugin-thera-turnur): the band, the filters, the location line, the table and the states. All the host calls come in through `Ports`,
// so the page and the tests share one code path. A filter change re-cuts the loaded copy and calls nothing; the data service is asked by the Refresher only.
import type { DataApiResult } from '@eve-cyno/plugin-api';
import { fetchConnections, type Connection } from '../logic/connections.js';
import { applyFilters, countByHub, filtersFrom, isLive, type Filters, type Row } from '../logic/filters.js';
import { isEol, lifeText, MIN, SIZE_NAME, spaceLabel, spaceOf, typeLabel, updatedText, utcClock } from '../logic/format.js';
import { Jumps, jumpsOf } from '../logic/jumps.js';
import { buildMarkers, type MapMarker } from '../logic/markers.js';
import { mapState, type MapState } from '../logic/mapservice.js';
import { ConnPusher } from '../logic/connpush.js';
import { readLocation, type LocationPorts } from '../logic/location.js';
import { REFRESH_MS, Refresher, type Clock, type DataState } from '../logic/refresh.js';
import { button, el, icon } from './dom.js';

export interface Ports {
  clock: Clock;
  dataCall(p: { tool: string; arguments: Record<string, unknown> }): Promise<DataApiResult>;
  /** The Map's `route` result as it comes (the view reads the jump count from it). */
  route(from: number | string, to: number): Promise<unknown>;
  /** The canonical name of a system the pilot typed, or null when the Map does not know it. */
  mapSystem(name: string): Promise<string | null>;
  settings(): Promise<Record<string, unknown>>;
  onSettings(cb: () => void): void;
  location: LocationPorts;
  /** The installed version of the Map service, or undefined when there is none (no Map plugin, or no service layer). */
  mapVersion(): Promise<string | undefined>;
  /** Replaces the plugin's layer on the Map. */
  mapSet(markers: MapMarker[]): Promise<void>;
  mapClear(): Promise<void>;
  /** Any call on the Map service (the connection push of contract 1.3.0); a page without it never pushes connections. */
  mapCall?(method: string, params: unknown): Promise<unknown>;
  copy(text: string): boolean;
  visible(): boolean;
  onVisibility(cb: (visible: boolean) => void): void;
}
export interface View { refresher: Refresher; ready: Promise<void>; dispose(): void }

const TICK_MS = MIN;
const COPIED_MS = 2000;
const SPACES = [['all', 'All space'], ['high', 'High-sec'], ['low', 'Low-sec'], ['null', 'Null-sec'], ['wh', 'Wormhole']] as const;
const SPACE_WORD: Record<string, string> = { high: 'high-sec', low: 'low-sec', null: 'null-sec', wh: 'wormhole' };
const HEAD = ['Hub', 'Space', 'System', 'Jumps', 'Exit', 'Type', 'Hub sig', 'Lifetime', 'Updated'];
const rowKey = (c: Connection): string => `${c.hub}|${c.hubSignature}|${c.systemId}`;

function setSub(item: HTMLElement, sub: HTMLElement, text: string): void {
  sub.textContent = text;
  if (text === '') { if (sub.parentNode === item) sub.remove(); } else if (sub.parentNode !== item) item.append(sub);
}

export function createView(root: HTMLElement, ports: Ports, footerLast: () => void): View {
  const { clock } = ports;
  let filters: Filters = filtersFrom({});
  let rawSettings: Record<string, unknown> = {};
  let typed: string | null = null;
  let locKind: 'ok' | 'denied' | 'none' | 'typed' = 'none';
  let locRead = false; // no location note before the first read has answered
  let copied: { key: string; until: number } | null = null;
  let disposed = false;
  let mapOn = false;
  let mapSt: MapState = 'none';
  let mapChecked = false;
  let mapSig = '';
  let forcePush = false;
  let mapSeq = 0;
  let mapQueue: Promise<void> = Promise.resolve();
  let tickTimer: unknown = null;
  let copyTimer: unknown = null;
  let shown: Row[] = [];
  let noteKey = '';
  let note: HTMLElement | null = null;
  let suggest: HTMLElement | null = null;
  let rowRefs: { c: Connection; row: HTMLElement; life: HTMLElement; upd: HTMLElement }[] = [];

  const call = ports.mapCall;
  const pusher = call === undefined ? null : new ConnPusher({ version: ports.mapVersion, call: (m, p) => call(m, p) }, () => clock.now());
  const jumps = new Jumps(async (from, to) => jumpsOf(await ports.route(from, to)));
  const refresher = new Refresher({
    clock, visible: ports.visible,
    load: () => fetchConnections(ports.dataCall, clock.now()),
    onChange: () => { renderBand(); renderRows(); },
    // The forced push waits for the redraw (it holds the new shown rows); a refresh also looks for the Map again.
    onSnapshot: snap => { void pusher?.sync(snap, rawSettings); forcePush = true; void checkMap(); void syncLocation(); },
  });

  // ---- the static parts
  const ageLab = el('span', { cls: 'th-lab', text: 'Data' }), ageVal = el('span', { cls: 'th-val' }), ageSub = el('span', { cls: 'th-sub' });
  const age = el('div', { cls: 'th-band-item', t: 'band-age', state: 'loading' });
  age.append(ageLab, ageVal, ageSub);
  const cntVal = el('span', { cls: 'th-val' }), cntSub = el('span', { cls: 'th-sub' });
  const cnt = el('div', { cls: 'th-band-item', t: 'band-count', state: 'ok' });
  cnt.append(el('span', { cls: 'th-lab', text: 'Connections' }), cntVal, cntSub);
  const actions = el('div', { cls: 'th-band-item', t: 'band-actions' });
  actions.setAttribute('style', 'flex:0 0 auto;flex-direction:row;align-items:center;gap:8px');
  const refreshBtn = button({ cls: 'th-btn', t: 'band-refresh' });
  refreshBtn.append(icon('refresh', 'th-ico'), document.createTextNode('Refresh'));
  const mapBtn = button({ cls: 'th-btn', t: 'band-map' });
  mapBtn.append(icon('map', 'th-ico'), document.createTextNode('Show on map'));
  mapBtn.disabled = true;
  mapBtn.setAttribute('aria-pressed', 'false');
  actions.append(refreshBtn, mapBtn);
  const band = el('div', { cls: 'th-band', t: 'band' });
  band.append(age, cnt, actions);

  const select = (t: string, label: string, opts: readonly (readonly [string, string])[]): HTMLSelectElement => {
    const s = el('select', { cls: 'th-select', t });
    s.setAttribute('aria-label', label);
    for (const [v, text] of opts) { const o = el('option', { text }); o.value = v; s.append(o); }
    return s;
  };
  const hubSel = select('filter-hub', 'Hub', [['all', 'All hubs'], ['thera', 'Thera'], ['turnur', 'Turnur']]);
  const spaceSel = select('filter-space', 'Space', SPACES);
  const fitsBox = el('input', { t: 'filter-fits' });
  fitsBox.type = 'checkbox';
  const fitsLab = el('label', { cls: 'th-check' });
  // One ship size: the saved Ship size (host Settings pane) is shown in the label and drives the filter; the page has no size select.
  const fitsText = document.createTextNode('');
  fitsLab.append(fitsBox, fitsText);
  const countEl = el('span', { cls: 'th-count', t: 'shown-count' });
  const tools = el('div', { cls: 'th-tools' });
  tools.append(hubSel, spaceSel, fitsLab, countEl);

  const wrap = el('div', { cls: 'th-wrap' });

  // The four route proposal settings live only in the host Settings pane (the plugin API has no setting write); the page shows one pointer line under the table.
  root.append(band, tools, wrap, el('p', { cls: 'th-set-lead', t: 'settings-line', text: 'Route proposal settings are in Settings, under Thera and Turnur connections.' }));
  footerLast();

  const syncControls = (): void => {
    hubSel.value = filters.hub; spaceSel.value = filters.space; fitsBox.checked = filters.fits; fitsText.textContent = ` Fits my ship (${SIZE_NAME[filters.ship]})`;
  };
  const refilter = (): void => { renderRows(); };
  hubSel.addEventListener('change', () => { filters = { ...filters, hub: hubSel.value as Filters['hub'] }; refilter(); });
  spaceSel.addEventListener('change', () => { filters = { ...filters, space: spaceSel.value as Filters['space'] }; refilter(); });
  fitsBox.addEventListener('change', () => { filters = { ...filters, fits: fitsBox.checked }; syncControls(); refilter(); });
  refreshBtn.addEventListener('click', () => { void refresher.manual(); });

  // ---- band
  const minutes = (ms: number): number => Math.max(0, Math.floor(ms / MIN));
  function renderBand(): void {
    const st = refresher.state(), now = clock.now();
    age.setAttribute('data-state', st.status);
    const nextMin = st.nextAt === null ? 1 : Math.max(1, Math.ceil((st.nextAt - now) / MIN));
    const old = st.snap === null ? 0 : minutes(now - st.snap.fetchedAt);
    let val = '', sub = '';
    switch (st.status) {
      case 'loading': val = 'Loading'; sub = 'Asking the data service.'; break;
      case 'ok':
        val = old < 1 ? 'Updated just now' : `Updated ${old} min ago`;
        sub = mapChecked && mapSt === 'none' ? 'The Map plugin is not available, so no exit markers.'
          : mapChecked && mapSt === 'old' ? 'The Map plugin is too old for exit markers: it needs version 1.2.'
          : st.busy ? 'Asking the data service.' : `Next refresh in ${nextMin} min`;
        break;
      case 'stale': val = `Stale: ${old} min old`; sub = st.busy ? 'Asking the data service.' : `The last try failed. Next try in ${nextMin} min.`; break;
      case 'unavailable': val = 'Source not available'; sub = st.snap !== null ? `Showing the copy from ${utcClock(st.snap.fetchedAt)}.` : 'No copy to show yet.'; break;
      case 'quota': val = 'Out of free data calls'; sub = `Next try in ${nextMin} min.`; break;
      case 'key': val = 'Data key needed'; sub = 'The data service asked for a key.'; break;
    }
    ageVal.textContent = val;
    setSub(age, ageSub, sub);
    renderCount(st, now);
    refreshBtn.disabled = st.busy || refresher.floorActive();
    mapBtn.disabled = mapSt !== 'ok';
    mapBtn.setAttribute('aria-pressed', mapOn ? 'true' : 'false');
  }

  // ---- the exit markers (the Map layer): pushed while the toggle is on, again on every refresh, and cleared when it goes off or the page closes
  async function checkMap(): Promise<void> {
    let next: MapState, ver: string | undefined;
    try { ver = await ports.mapVersion(); next = mapState(true, ver); } catch { next = 'none'; ver = undefined; }
    if (disposed) return;
    mapSt = next; mapChecked = true;
    if (mapSt !== 'ok' && mapOn) { mapOn = false; clearLayer(); }
    renderBand();
  }
  // Map calls run one after another, so a clear is never overtaken by a set still in flight; a set that a later set or clear has superseded is skipped.
  function clearLayer(): void {
    mapSeq++; mapSig = '';
    mapQueue = mapQueue.then(() => ports.mapClear().catch(() => undefined)).catch(() => undefined);
  }
  function pushMarkers(force: boolean): void {
    if (!mapOn || mapSt !== 'ok' || disposed) return;
    const markers = buildMarkers(shown.map(r => r.c), clock.now());
    const sig = markers.map(m => m.id).sort().join('|'); // the set, not the order: a re-sort by jumps is no change
    if (!force && sig === mapSig) return;
    mapSig = sig;
    const seq = ++mapSeq;
    mapQueue = mapQueue.then(async () => {
      if (seq !== mapSeq) return;
      try { await ports.mapSet(markers); } catch {
        // Not permanent: the next visible page or refresh looks at the Map again.
        if (seq === mapSeq) { mapOn = false; mapSt = 'none'; mapSig = ''; if (!disposed) renderBand(); }
      }
    }).catch(() => undefined); // a throw outside the try must never leave the queue rejected
  }
  mapBtn.addEventListener('click', () => {
    if (mapSt !== 'ok') return;
    mapOn = !mapOn; mapSig = '';
    if (mapOn) pushMarkers(true); else clearLayer();
    renderBand();
  });
  function renderCount(st: DataState, now: number): void {
    const s = st.snap;
    if (s === null) { cntVal.textContent = '-'; setSub(cnt, cntSub, ''); return; }
    const live = s.connections.filter(c => isLive(c, now));
    cntVal.textContent = `${live.length} open`;
    const hubs = countByHub(live);
    setSub(cnt, cntSub, s.total > s.shown ? `${s.total - s.shown} more not shown` : `Thera ${hubs.thera}, Turnur ${hubs.turnur}`);
  }

  // ---- location line
  function renderNote(): void {
    const snap = refresher.state().snap;
    const hasData = locRead && snap !== null && snap.connections.some(c => isLive(c, clock.now()));
    const key = !hasData ? '' : locKind === 'typed' ? `typed:${typed ?? ''}` : locKind === 'denied' ? 'off' : locKind === 'none' ? 'none' : '';
    if (key === noteKey) return;
    noteKey = key;
    if (note !== null) { note.remove(); note = null; suggest = null; }
    if (key === '') return;
    note = el('p', { cls: 'th-note', t: 'loc-note' });
    if (locKind === 'typed') {
      note.append(document.createTextNode(`Jumps counted from ${typed ?? ''} (typed). `));
      const change = button({ cls: 'th-link', t: 'loc-type', text: 'Change' });
      change.addEventListener('click', () => { typed = null; void syncLocation(); });
      note.append(change);
    } else {
      note.append(document.createTextNode(locKind === 'none'
        ? 'Your location could not be read: select a character in Settings > Characters, or log it in again. Or type a system: '
        : 'Jumps need your location, and the location permission is off. It is optional and stays on this machine. Or type a system: '));
      const input = el('input', { cls: 'th-input', t: 'loc-input' });
      input.setAttribute('aria-label', 'From system'); input.placeholder = 'From system';
      suggest = el('span', { cls: 'th-sug', t: 'loc-suggest' });
      input.addEventListener('input', () => renderSuggest(input.value));
      input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter') void useTyped(input.value, input); });
      input.addEventListener('change', () => { void useTyped(input.value, input); });
      note.append(input, suggest);
    }
    root.insertBefore(note, wrap);
  }
  function renderSuggest(text: string): void {
    if (suggest === null) return;
    const q = text.trim().toLowerCase();
    const names: string[] = [];
    const snap = refresher.state().snap;
    if (q !== '' && snap !== null) for (const c of snap.connections) if (spaceOf(c) !== 'wh' && c.system.toLowerCase().startsWith(q) && !names.includes(c.system)) names.push(c.system);
    suggest.replaceChildren(...names.slice(0, 5).map(n => {
      const b = button({ cls: 'th-btn', text: n });
      b.addEventListener('click', () => { void useTyped(n, null); });
      return b;
    }));
  }
  async function useTyped(text: string, input: HTMLInputElement | null): Promise<void> {
    const name = text.trim();
    if (name === '') return;
    let canon: string | null = null;
    try { canon = await ports.mapSystem(name); } catch { canon = null; }
    if (disposed) return;
    if (canon === null) { input?.setAttribute('aria-invalid', 'true'); return; }
    typed = canon;
    await syncLocation();
  }

  async function syncLocation(): Promise<void> {
    let origin: number | string | null = null;
    if (typed !== null) { locKind = 'typed'; origin = typed; }
    else {
      const l = await readLocation(ports.location);
      if (disposed) return;
      if (typed !== null) return; // typed while waiting
      if (l.kind === 'none' && locKind === 'ok') return; // a failed read keeps the last good origin and its jumps
      locKind = l.kind;
      if (l.kind === 'ok') origin = l.systemId;
    }
    locRead = true;
    const changed = jumps.setOrigin(origin);
    renderNote();
    if (changed) renderRows();
    const snap = refresher.state().snap;
    if (origin !== null && snap !== null) {
      const added = await jumps.fill(snap.connections.filter(c => isLive(c, clock.now())));
      if (!disposed && added) renderRows();
    }
  }

  // ---- table and states
  const rowsOf = (): Row[] => {
    const snap = refresher.state().snap;
    if (snap === null) return [];
    return applyFilters(snap.connections.map(c => ({ c, jumps: jumps.get(c.systemId) ?? null })), filters, clock.now());
  };
  const msg = (t: string, title: string, text: string): HTMLElement => {
    const m = el('div', { cls: 'th-msg', t });
    m.append(el('b', { text: title }), el('span', { text }));
    return m;
  };
  function filteredText(): string {
    const hub = filters.hub === 'all' ? 'No hub has a' : `${filters.hub === 'thera' ? 'Thera' : 'Turnur'} has no`;
    const space = filters.space === 'all' ? '' : `${SPACE_WORD[filters.space]} `;
    const art = filters.hub === 'all' ? (filters.space === 'all' ? 'n' : '') : '';
    const fit = filters.fits ? ` that takes a ${SIZE_NAME[filters.ship]} ship` : '';
    return `${hub}${art} ${space}exit${fit} right now. Widen a filter.`;
  }

  function sigButton(c: Connection, kind: 'exit' | 'hub'): HTMLButtonElement {
    const sig = kind === 'exit' ? c.signature : c.hubSignature;
    const key = `${rowKey(c)}:${kind}`;
    const isCopied = copied !== null && copied.key === key && clock.now() < copied.until;
    const b = button({ cls: 'th-sig', t: kind === 'exit' ? 'row-exit-sig' : 'row-hub-sig', text: isCopied ? 'Copied' : sig === '' ? '-' : sig });
    if (sig === '') { b.disabled = true; return b; }
    b.setAttribute('aria-label', `Copy ${kind} signature ${sig}`);
    b.addEventListener('click', () => {
      if (!ports.copy(sig)) return;
      copied = { key, until: clock.now() + COPIED_MS };
      if (copyTimer !== null) clock.clearTimeout(copyTimer);
      copyTimer = clock.setTimeout(() => { copyTimer = null; copied = null; renderRows(); }, COPIED_MS);
      renderRows();
    });
    return b;
  }

  function renderRows(): void {
    if (disposed) return;
    drawRows();
    renderNote();
    if (refresher.state().snap === null) return;
    const force = forcePush; forcePush = false;
    pushMarkers(force);
  }
  function drawRows(): void {
    const st = refresher.state(), now = clock.now();
    shown = rowsOf();
    rowRefs = [];
    const snap = st.snap;
    const gone = snap === null ? 0 : snap.connections.filter(c => !isLive(c, now)).length;
    countEl.textContent = snap === null ? '' : `Showing ${shown.length} of ${snap.total - gone}`;
    if (snap === null) {
      wrap.removeAttribute('data-stale');
      const m = st.status === 'loading' ? msg('state-empty', 'Loading connections', 'Asking the data service.')
        : st.status === 'quota' ? msg('state-error', 'Out of free data calls for now', 'Try again in a few minutes. Add a free data key in Settings > AI to lift the limit.')
        : st.status === 'key' ? msg('state-error', 'A data key is needed', 'The data service wants a key for this call. Add a free data key in Settings > AI.')
        : msg('state-error', 'No connections to show', 'The connection list is not available right now. It is tried again every 5 minutes.');
      wrap.replaceChildren(m);
      return;
    }
    if (st.status === 'stale' || st.status === 'unavailable') wrap.setAttribute('data-stale', '1'); else wrap.removeAttribute('data-stale');
    if (snap.connections.length === gone) { wrap.replaceChildren(msg('state-empty', 'No open connections', 'EvE-Scout lists none right now. The page looks again in 5 minutes.')); return; }
    if (shown.length === 0) { wrap.replaceChildren(msg('state-filtered', 'No connection matches', filteredText())); return; }
    const table = el('ul', { cls: 'th-table', t: 'table' });
    const head = el('li', { cls: 'th-row th-head' });
    head.setAttribute('aria-hidden', 'true');
    for (const h of HEAD) { const s = el('span', { text: h }); if (h === 'Jumps') s.setAttribute('style', 'text-align:right'); head.append(s); }
    table.append(head);
    for (const { c, jumps: j } of shown) {
      const r = el('li', { cls: 'th-row', t: 'row' });
      r.setAttribute('data-space', spaceOf(c));
      if (isEol(c, now)) r.setAttribute('data-eol', '1');
      const sys = el('span', { cls: 'th-sys', t: 'row-system' });
      sys.setAttribute('title', `${c.system}, ${c.region}`);
      sys.append(document.createTextNode(`${c.system} `), el('span', { cls: 'th-reg', text: c.region }));
      const jc = el('span', { cls: 'th-jumps', t: 'row-jumps' });
      if (j === null) { jc.setAttribute('data-blank', '1'); jc.textContent = spaceOf(c) === 'wh' || jumps.hasOrigin() ? '-' : 'n/a'; } else jc.textContent = String(j);
      const life = el('span', { cls: 'th-life', t: 'row-life', text: lifeText(c, now) });
      const upd = el('span', { cls: 'th-upd', t: 'row-updated', text: updatedText(c, now) });
      r.append(el('span', { cls: 'th-hub', t: 'row-hub', text: c.hub }), el('span', { cls: 'th-sp', t: 'row-space', text: spaceLabel(c) }), sys, jc,
        sigButton(c, 'exit'), el('span', { cls: 'th-type', t: 'row-type', text: typeLabel(c) }), sigButton(c, 'hub'), life, upd);
      table.append(r);
      rowRefs.push({ c, row: r, life, upd });
    }
    const parts: HTMLElement[] = [table];
    if (snap.total > snap.shown) parts.push(el('p', { cls: 'th-cut', t: 'cut-note', text: `${snap.total - snap.shown} rows cut: the service lists the 50 shortest-lived connections.` }));
    wrap.replaceChildren(...parts);
  }

  // ---- the minute tick: countdowns and the location, no data call
  function tick(): void {
    tickTimer = null;
    if (disposed || !ports.visible()) return;
    renderBand();
    const now = clock.now();
    const next = rowsOf();
    const same = next.length === rowRefs.length && next.every((r, i) => rowKey(r.c) === rowKey(rowRefs[i]!.c));
    if (!same) renderRows();
    else for (const r of rowRefs) {
      r.life.textContent = lifeText(r.c, now); r.upd.textContent = updatedText(r.c, now);
      if (isEol(r.c, now)) r.row.setAttribute('data-eol', '1'); else r.row.removeAttribute('data-eol');
    }
    void syncLocation();
    armTick();
  }
  function armTick(): void {
    if (tickTimer !== null) clock.clearTimeout(tickTimer);
    tickTimer = disposed || !ports.visible() ? null : clock.setTimeout(tick, TICK_MS);
  }

  ports.onVisibility(v => {
    if (disposed) return;
    refresher.visibility(v);
    if (v) { void checkMap(); tick(); } else if (tickTimer !== null) { clock.clearTimeout(tickTimer); tickTimer = null; }
  });
  ports.onSettings(() => { void ports.settings().then(s => { if (!disposed) { rawSettings = s; void pusher?.settings(s); filters = filtersFrom(s); syncControls(); renderRows(); } }, () => undefined); });

  syncControls();
  renderBand();
  renderRows();
  const ready = (async () => {
    try { rawSettings = await ports.settings(); filters = filtersFrom(rawSettings); } catch { /* defaults */ }
    syncControls();
    await checkMap();
    refresher.start();
    armTick();
    await syncLocation();
  })();

  return {
    refresher, ready,
    dispose: () => {
      if (mapOn) clearLayer();
      disposed = true; refresher.stop();
      for (const t of [tickTimer, copyTimer]) if (t !== null) clock.clearTimeout(t);
    },
  };
}
