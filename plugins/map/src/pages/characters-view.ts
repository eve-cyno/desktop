// The Characters box: lists the user's characters, follows one (or the character of the active EVE window), marks its system on the map and offers Recenter. Glue only:
// the rules are in logic/follow.ts, logic/location.ts and app/characters.ts. Every name reaches the DOM as text (textContent), never as markup. A missing grant is a plain
// hint ("Allow it in Settings, Privacy"): no plugin API opens a permission prompt or a sign-in.
import type { MapApp } from '../app/app.js';
import { CharactersFeed } from '../app/characters.js';
import type { CharRow, FeedApi } from '../app/characters.js';
import { ApplyGate } from '../app/applygate.js';
import { Follow, boxOrder } from '../logic/follow.js';
import type { RouteView } from './route-view.js';
import type { Views } from './tabs-view.js';
import { mountMapThumbs } from './mapthumbs.js';
import { thumbEl } from './thumbs.js';

const NS = 'http://www.w3.org/2000/svg';
function ico(name: string): SVGElement {
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('class', 'map-ico'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use'); use.setAttribute('href', `#map-i-${name}`); svg.append(use); return svg;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e;
}
const HINT = 'Allow it in Settings, Privacy';

export interface CharactersDeps {
  api: FeedApi;
  initial: { characterId: number | null; mode: 'char' | 'active' };
  onState(f: { characterId: number | null; mode: 'char' | 'active' }): void;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => () => void;
  announce?: (text: string) => void;
}

export function mountCharacters(app: MapApp, root: HTMLElement, views: Views, route: RouteView, deps: CharactersDeps): { feed: CharactersFeed; follow: Follow; dispose(): void } {
  const q = <T extends HTMLElement>(t: string): T => root.querySelector<T>(`[data-t="${t}"]`)!;
  const btn = q<HTMLButtonElement>('btn-chars'), side = q('chars-panel'), activeBtn = q<HTMLButtonElement>('chars-active'), notes = q('chars-notes');
  const list = q<HTMLUListElement>('chars-list'), empty = q('chars-empty'), grantsUl = q<HTMLUListElement>('grants'), recenterBtn = q<HTMLButtonElement>('recenter');
  const feed = new CharactersFeed({ api: deps.api, now: deps.now ?? Date.now, universe: () => app.universe,
    schedule: deps.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }) });
  const follow = new Follow(() => app.universe);
  let restored = false, gate = new ApplyGate(), announced: number | null = null;

  const stageEl = root.querySelector<HTMLElement>('.map-stage');
  const sysNameOf = (idx: number): string => app.universe?.names[idx] ?? '';
  const mapThumbs = stageEl ? mountMapThumbs(stageEl, views, sysNameOf, { pick: id => pickChar(id), more: () => openBox() }) : null;
  const live = el('div', 'map-sr'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); root.insertBefore(live, root.querySelector('.map-legal')); // before the disclaimer footer, which stays the last child
  const say = (t: string): void => { live.textContent = t; deps.announce?.(t); };
  const persist = (): void => { const v = follow.view(); deps.onState({ characterId: v.characterId, mode: v.source?.kind === 'active' ? 'active' : 'char' }); };

  function apply(eff: { systemIdx: number; regionId: number; switchRegion: boolean } | null, ring = true): void {
    if (eff) views.showFollow(eff.systemIdx, eff.switchRegion, eff.regionId, ring);   // the camera moves first and sends its ring when it lands; the first apply after a restore has none
  }

  function pickChar(id: number): void {
    follow.pick(id); gate.reset(); feed.follow(id); persist(); refresh();   // reset first: feed.follow emits at once and a cached location would otherwise ring twice
  }
  function toggleActive(): void {
    if (follow.view().source?.kind === 'active') { const id = follow.view().characterId; if (id !== null) follow.pick(id); else { follow.clear(); feed.follow(null); } persist(); refresh(); return; }
    follow.pickActive(feed.activeCharacterId());
    gate.reset(); feed.follow(follow.view().characterId); persist(); refresh();
  }

  function line(row: CharRow, followed: boolean, paused: boolean, sysName: string): { icon: string; nodes: (string | Node)[] } | null {
    if (row.location.kind === 'reauth') return { icon: 'key', nodes: ['Sign in again to allow location'] };
    if (row.location.kind === 'retry') return { icon: 'alert', nodes: ['Location not updated. ', ...(sysName ? ['Showing ', el('b', undefined, sysName), '. '] : []), row.location.reason === 'rate' ? 'Too many requests. Trying again.' : 'The service is busy. Trying again.'] };
    if (!row.online && sysName) return { icon: 'power', nodes: ['offline. Last in ', el('b', undefined, sysName)] };
    if (!row.online) return { icon: 'power', nodes: ['offline'] };
    if (followed && paused) return { icon: 'pause', nodes: (sysName ? ['Paused. Last at ', el('b', undefined, sysName)] : ['Paused']) };
    if (followed) return { icon: 'target', nodes: sysName ? ['Following. ', el('b', undefined, sysName)] : ['Following'] };
    return sysName ? { icon: 'pin', nodes: [sysName] } : null;
  }

  let rowsSig = '';
  const uniIds = new WeakMap<object, number>(); let uniSeq = 0;   // which universe object the rows were built for (a new pack with as many systems is another one)
  const hashOf = (s: string): number => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };   // FNV-1a: a portrait of the same length but other pixels changes the signature
  function renderRows(): void {
    const g = feed.grants(), u = app.universe, fv = follow.view();
    const rows = boxOrder(feed.rows(), fv.characterId);
    // The poll emits every few seconds with nothing new for most of them: rebuild only when what a row shows changed.
    const sig = JSON.stringify([g, fv.characterId, fv.paused, u ? (uniIds.get(u) ?? (uniIds.set(u, ++uniSeq), uniSeq)) : 0, rows.map(r => [r.id, r.name, r.online, r.systemIdx, r.location, r.portrait ? hashOf(r.portrait) : r.portrait ?? 0])]);
    if (sig === rowsSig) return;
    rowsSig = sig;
    // The poll redraws every few seconds: a focused row (or its Recenter button) gets the focus back after the rebuild.
    const ae = document.activeElement, fli = ae && list.contains(ae) ? ae.closest('li') : null;
    const fid = fli?.getAttribute('data-id') ?? null, fRecenter = !!ae && ae.getAttribute('data-t') === 'recenter';
    list.replaceChildren(); empty.hidden = rows.length > 0 || !g.characters; list.hidden = rows.length === 0;
    for (const row of rows) {
      const followed = row.id === fv.characterId, paused = followed && fv.paused;
      const state = row.location.kind === 'reauth' ? 'reauth' : row.location.kind === 'retry' ? 'retry' : row.online ? 'online' : 'offline';
      const li = el('li', 'map-layer map-char'); li.setAttribute('data-state', state); li.setAttribute('data-id', String(row.id)); li.setAttribute('data-follow', followed ? '1' : '0');
      const main = el('button', 'map-char-main'); main.type = 'button'; main.setAttribute('role', 'radio'); main.setAttribute('aria-checked', String(followed)); 
      if (state === 'reauth') main.setAttribute('aria-disabled', 'true');
      const sysName = row.systemIdx !== null && u ? u.names[row.systemIdx] : '';
      const nm = el('span', 'map-char-name'); const dot = el('span', 'map-char-dot'); dot.setAttribute('aria-hidden', 'true');
      const t = el('span', undefined, row.name); t.title = row.name; nm.append(dot);
      if (state !== 'reauth') { nm.append(thumbEl(row, followed, sysName)); }   // the 22 px portrait before the name; the row button is the one tab stop
      nm.append(t); main.append(nm);
      const l = line(row, followed, paused, sysName);
      if (l) { const ln = el('span', 'map-char-line'); const txt = el('span'); txt.append(...l.nodes); ln.append(ico(l.icon), txt); main.append(ln); }
      if (state !== 'reauth') main.addEventListener('click', () => pickChar(row.id));
      li.append(main);
      if (paused) { const rc = el('button', 'map-btn sm'); rc.type = 'button'; rc.setAttribute('data-t', 'recenter'); rc.append(ico('target'), 'Recenter'); rc.addEventListener('click', doRecenter); li.append(rc); }
      list.append(li);
    }
    if (fid !== null) { const li = list.querySelector(`li[data-id="${fid}"]`); (fRecenter ? li?.querySelector<HTMLElement>('[data-t="recenter"]') : null)?.focus(); if (!fRecenter) li?.querySelector<HTMLElement>('.map-char-main')?.focus(); }
  }

  function renderNotes(): void {
    const g = feed.grants(), fv = follow.view();
    notes.replaceChildren(); grantsUl.replaceChildren();
    const note = (icon: string, bold: string, text: string): void => { const p = el('p', 'map-note'); p.setAttribute('role', 'status'); const s = el('span'); s.append(el('b', undefined, bold), ' ', text); p.append(ico(icon), s); notes.append(p); };
    const grant = (name: string, desc: string, ok: boolean): void => {
      const li = el('li', 'map-grant'); const st = el('span', ok ? 'map-st ok' : 'map-st'); st.append(ico(ok ? 'check' : 'lock'), ok ? 'Allowed' : 'Not allowed');
      li.append(el('b', undefined, name), el('span', 'd', desc), st); grantsUl.append(li);
    };
    const missing = !g.characters || !g.esi || !g.windows;
    grantsUl.hidden = !missing;
    if (missing) {
      grant('Characters', 'The names of your characters', g.characters);
      grant('Location', 'Where the followed character is', g.esi);
      grant('Windows', 'Which character is in the active EVE window', g.windows);
      note('lock', 'Not allowed.', HINT);
    }
    if (fv.note === 'active-no-character') note('window', 'Active window has no character.', 'Keeping the last one.');
    const ac = fv.source?.kind === 'active';
    activeBtn.setAttribute('aria-pressed', String(ac));
    const needs = !g.windows ? 'Needs window access' : !g.esi ? 'Needs location' : !g.characters ? 'Needs the character list' : '';
    activeBtn.setAttribute('aria-disabled', String(needs !== ''));
    const small = activeBtn.querySelector('small')!;
    const who = fv.characterId !== null ? feed.rows().find(r => r.id === fv.characterId)?.name : undefined;
    small.textContent = needs !== '' ? needs : ac ? (who ? `Following ${who}, the character of the active EVE window` : 'Follows the character of the active EVE window') : 'Follow the character of the active EVE window';
  }

  function renderMark(): void {
    const fv = follow.view();
    const row = fv.characterId !== null ? feed.rows().find(r => r.id === fv.characterId) : undefined;
    const idx = row && row.systemIdx !== null && row.drawn ? row.systemIdx : null;
    views.setFollowMark(idx, fv.paused ? 'paused' : row && !row.online ? 'offline' : 'online');
    recenterBtn.hidden = !(fv.paused && idx !== null);
    route.setFollowedFrom(follow.routeFrom());
  }

  function refresh(): void {
    const fv = follow.view();
    // Active mode: the character of the active EVE window.
    if (fv.source?.kind === 'active') {
      follow.onActive(feed.activeCharacterId(), feed.activeWithoutCharacter());
      const now = follow.view().characterId;
      if (now !== fv.characterId) { gate.reset(); feed.follow(now); persist(); }
    }
    const cur = follow.view();
    const row = cur.characterId !== null ? feed.rows().find(r => r.id === cur.characterId) : undefined;
    if (cur.characterId !== null && row) {
      const shown = views.region();
      const eff = follow.observe(cur.characterId, row.drawn ? row.systemIdx : null, shown);
      const kind = eff ? gate.observe(cur.characterId, eff.systemIdx) : 'skip';
      if (eff && kind !== 'skip') apply(eff, kind === 'ring');
      else if (!eff && row.location.kind === 'at' && app.universe) gate.answered();   // a first answer that moves nothing (an undrawn system, a paused view) still uses up the restore's quiet
      if (announced !== cur.characterId) { announced = cur.characterId; const rn = row.systemIdx !== null && app.universe ? app.universe.regions.get(app.universe.region[row.systemIdx])?.name : undefined; say(`Following ${row.name}${rn ? ` in ${rn}` : ''}`); }
    }
    // The saved choice comes back once, when the list is known.
    if (!restored && feed.rows().length > 0) {
      restored = true; gate.restore();
      const { characterId, mode } = deps.initial;
      if (mode === 'active') { follow.pickActive(feed.activeCharacterId() ?? characterId); feed.follow(follow.view().characterId); }
      else if (characterId !== null && feed.rows().some(r => r.id === characterId)) { follow.pick(characterId); feed.follow(characterId); }
    }
    for (const r of feed.rows()) if (r.location.kind !== 'reauth') feed.wantPortrait(r.id);
    renderRows(); renderNotes(); renderMark();
    views.setWhere(feed.rows(), follow.view().characterId, { pick: pickChar, more: openBox });
    mapThumbs?.update(feed.rows(), follow.view().characterId);
    const n = feed.rows().length;
    btn.querySelector('.map-n')?.remove(); if (n > 0) { const c = el('span', 'map-n', String(n)); btn.append(c); }
  }

  function doRecenter(): void { const eff = follow.recenter(); if (eff) { gate.recenter(follow.view().characterId, eff.systemIdx); apply(eff); } renderRows(); renderMark(); }

  const openBox = (): void => { if (btn.getAttribute('aria-pressed') !== 'true') btn.click(); };
  btn.addEventListener('click', () => { const open = btn.getAttribute('aria-pressed') !== 'true'; btn.setAttribute('aria-pressed', String(open)); side.hidden = !open; });
  btn.setAttribute('aria-pressed', 'false'); side.hidden = true;
  activeBtn.addEventListener('click', () => { if (activeBtn.getAttribute('aria-disabled') !== 'true') toggleActive(); });
  recenterBtn.addEventListener('click', doRecenter);
  views.onUserMove(() => { const was = follow.view().paused; follow.manualMove(); if (follow.view().paused !== was) { renderRows(); renderMark(); } }); // a drag fires this per move: redraw only when the pause flipped
  views.onLinkClick(() => { follow.linkClick(); renderRows(); renderMark(); });
  feed.onChange(refresh);
  app.onChange(refresh);
  void feed.ready().then(refresh);
  refresh();
  return { feed, follow, dispose(): void { mapThumbs?.dispose(); feed.dispose(); } };
}
