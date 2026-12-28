// The Links panel and the border marks over the stage. Glue only: the rules are in logic/borders.ts, logic/linkrows.ts and logic/nav.ts. Every name reaches the DOM as text (textContent), never as markup.
import type { MapApp } from '../app/app.js';
import { borderMarks, linkGroups } from '../logic/linkrows.js';
import type { BorderMark, LinkGroup } from '../logic/linkrows.js';
import { displaySecurity } from '../data/universe.js';
import { secKey } from '../render/style.js';
import { LINK_LEN, placeLinks } from '../logic/markplace.js';
import type { Rect } from '../logic/thumbplace.js';
import type { Views } from './tabs-view.js';

export const MARKS_MAX = 6;
const NS = 'http://www.w3.org/2000/svg';

function ico(name: string): SVGElement {
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('class', 'map-ico'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use'); use.setAttribute('href', `#map-i-${name}`); svg.append(use); return svg;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e;
}
function sec(trueSec: number): HTMLElement {
  const s = el('span', 'map-sec', displaySecurity(trueSec).toFixed(1)); s.setAttribute('data-s', secKey(trueSec)); return s;
}
/** A security already rounded for display (a LinkGroup holds display values). */
function secDisplay(v: number): HTMLElement { const s = el('span', 'map-sec', v.toFixed(1)); s.setAttribute('data-s', String(Math.max(0, Math.round(v * 10))).padStart(2, '0')); return s; }
function secRange(a: number, b: number): HTMLElement { const r = el('span'); if (a === b) r.append(secDisplay(a)); else r.append(secDisplay(a), ' to ', secDisplay(b)); return r; }
const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : one + 's'}`;

export function mountLinks(app: MapApp, root: HTMLElement, views: Views): { dispose(): void } {
  const q = <T extends HTMLElement>(t: string): T => root.querySelector<T>(`[data-t="${t}"]`)!;
  const btn = q<HTMLButtonElement>('btn-links'), side = q('links-panel'), back = q<HTMLButtonElement>('links-back'), where = q('links-where');
  const sum = q('links-sum'), ul = q<HTMLUListElement>('links-groups'), empty = q('links-empty'), stage = root.querySelector<HTMLElement>('.map-stage')!;
  const open = new Set<number>();   // expanded groups, by region id
  let marks: { m: BorderMark; node: HTMLButtonElement }[] = [], more: HTMLButtonElement | null = null;
  let settle = 0;
  let groups: LinkGroup[] = [], region: number | null = null, highlight = -1;

  function dropMarks(): void { for (const x of marks) x.node.remove(); marks = []; more?.remove(); more = null; }
  function clearMarks(): void { dropMarks(); views.setLinks([]); }

  // A region link is one label at the end of a dashed line from its border system towards the neighbour: the neighbour's name over its region's (tried 2026-11-02,
  // after the Rift map). The line is drawn by the canvas overlay as long as the label needs (logic/markplace.ts places both), the label is a live button over the stage.
  function place(): void {
    if (!marks.length) return;
    const W = stage.clientWidth, H = stage.clientHeight;
    const room = views.linkRoom();
    const boxes: Rect[] = room.boxes.map(([x, y, w, h]) => ({ x, y, w, h }));
    const sr = stage.getBoundingClientRect();
    // the map's own controls (Recenter, the distance bar, the hint) and the "+N more" mark stay reachable
    for (const c of stage.querySelectorAll<HTMLElement>('.map-recenter, .map-dist, .map-hint, .map-mk.more')) {
      if (c.hidden || c.offsetParent === null) continue;
      const r = c.getBoundingClientRect();
      boxes.push({ x: r.left - sr.left - 3, y: r.top - sr.top - 3, w: r.width + 6, h: r.height + 6 });
    }
    // While the map draws no system names (zoomed out) a label shows its region alone, on one line; the neighbour's name stays in its accessible name.
    // Writes first, then sizes, then places: one layout per frame, not one per label.
    const compact = !room.labels;
    const on = marks.map(x => {
      const p = views.screenOf(x.m.here);
      // a label stands only while its system is on the stage: one clamped to the edge would name a line that is not there
      const shown = !!p && W > 0 && H > 0 && p[0] >= 0 && p[1] >= 0 && p[0] <= W && p[1] <= H;
      if (x.node.hidden !== !shown) x.node.hidden = !shown;
      if (x.node.hasAttribute('data-compact') !== compact) x.node.toggleAttribute('data-compact', compact);
      return shown ? p : null;
    });
    const shown: { x: typeof marks[number]; p: [number, number]; w: number; h: number }[] = [];
    marks.forEach((x, k) => { const p = on[k]; if (p) shown.push({ x, p, w: x.node.offsetWidth, h: x.node.offsetHeight }); });
    const toRect = ([x, y, w, h]: [number, number, number, number]): Rect => ({ x, y, w, h });
    const placed = placeLinks(shown.map(s => ({ at: s.p, toward: s.x.m.there >= 0 ? views.screenOf(s.x.m.there) : null, w: s.w, h: s.h })), { boxes, names: room.names.map(toRect), lines: room.lines }, W, H);
    const len = new Map<BorderMark, number>();
    shown.forEach((s, k) => {
      const at = placed[k], n = s.x.node;
      len.set(s.x.m, at.len);
      n.style.left = `${Math.round(at.x)}px`; n.style.top = `${Math.round(at.y)}px`;
      // the text hugs the end dot: a label left of the dot is right-aligned, one above or below it is centred
      const side = at.x + s.w <= at.ex + 1 ? 'l' : at.x >= at.ex - 1 ? 'r' : 'c';
      if (n.dataset.side !== side) n.dataset.side = side;
      if (n.dataset.len !== String(at.len)) n.dataset.len = String(at.len);   // the line's length (the map plugin test reads it)
    });
    views.setLinks(marks.filter(x => x.m.there >= 0).map(x => ({ here: x.m.here, there: x.m.there, len: len.get(x.m) ?? LINK_LEN })));
  }

  function renderMarks(): void {
    dropMarks();
    const u = app.universe, b = app.borders;
    if (!u || !b || region === null) { views.setLinks([]); return; }
    const r = borderMarks(u, b, region, MARKS_MAX);
    for (const m of r.marks) {
      const node = el('button', 'map-mk map-lk'); node.type = 'button';
      const there = m.there >= 0 ? u.names[m.there] : '';
      const reg = el('span', 'map-lk-reg', m.name); if (m.count > 1) reg.append(' ', el('b', undefined, `x${m.count}`));
      if (there) node.append(el('span', 'map-lk-sys', there));
      node.append(reg);
      node.setAttribute('aria-label', `${there ? `${there} in ${m.name}` : m.name}, ${plural(m.count, 'gate')}. Open region`);
      if (m.there >= 0) node.dataset.gate = `${u.ids[m.here]}-${u.ids[m.there]}`;   // the gate the label names, by system ids (the map plugin test reads it)
      node.addEventListener('click', () => {
        const g = groups.find(x => x.regionId === m.regionId); if (!g) return;
        // open the gate the label names, not the region's nearest border gate
        const gate = g.gates.find(x => x.here === m.here && x.there === m.there);
        if (gate) views.openGate(gate); else views.openLink(g);
      });
      stage.append(node); marks.push({ m, node });
    }
    // the canvas keeps the static stubs while the labels are placed (no empty first pass: the labels would be placed against the stubs they own)
    views.setLinks(marks.filter(x => x.m.there >= 0).map(x => ({ here: x.m.here, there: x.m.there, len: LINK_LEN })));
    if (r.overflowRegions > 0) {
      // the board's place for it: the stage's bottom left corner
      more = el('button', 'map-mk more'); more.type = 'button';
      more.append(`+${r.overflowRegions} more ${r.overflowRegions === 1 ? 'region' : 'regions'}`, ico('next'));
      more.setAttribute('aria-label', `${r.overflowRegions} more ${r.overflowRegions === 1 ? 'region' : 'regions'}. Open the list`);
      more.style.left = '8px'; more.style.bottom = '8px';
      more.addEventListener('click', () => { btn.setAttribute('aria-pressed', 'true'); side.hidden = false; });
      stage.append(more);
    }
    place();
    // The stage may still settle after the scene change (layout, the camera's fit): one more pass a frame later, as the canvas has drawn by then.
    if (!settle) settle = requestAnimationFrame(() => { settle = 0; place(); });
  }

  function renderPanel(): void {
    const u = app.universe;
    ul.replaceChildren();
    const depth = views.backDepth();
    back.setAttribute('aria-disabled', String(depth === 0));
    back.setAttribute('aria-label', depth ? `Back, ${depth} in the stack` : 'Back, nothing to go back to');
    back.replaceChildren(ico('back'), 'Back'); if (depth) back.append(el('span', 'map-n', String(depth)));
    where.textContent = u && region !== null ? (u.regions.get(region)?.name ?? '') : '';
    highlight = views.highlight();
    sum.hidden = groups.length === 0; ul.hidden = groups.length === 0; empty.hidden = groups.length !== 0;
    if (!u || groups.length === 0) { sum.replaceChildren(); return; }
    const gates = groups.reduce((n, g) => n + g.count, 0);
    sum.replaceChildren(el('b', undefined, String(gates)), ` ${gates === 1 ? 'gate' : 'gates'} to `, el('b', undefined, String(groups.length)), ` ${groups.length === 1 ? 'region' : 'regions'}`);
    for (const g of groups) {
      const li = el('li', 'map-group'); li.setAttribute('data-t', 'link-group');
      const isOpen = open.has(g.regionId); li.setAttribute('data-open', isOpen ? '1' : '0');
      const o = el('button', 'map-group-open'); o.type = 'button'; o.setAttribute('aria-label', `Open ${g.name}`);
      const meta = el('span', 'map-group-meta');
      meta.append(secRange(g.secMin, g.secMax), el('span', undefined, plural(g.count, 'gate')));
      o.append(el('span', 'map-group-name', g.name), meta);
      o.addEventListener('click', () => views.openLink(g));
      const x = el('button', 'map-ib'); x.type = 'button'; x.setAttribute('aria-expanded', String(isOpen));
      x.setAttribute('aria-label', `${isOpen ? 'Hide' : 'Show'} gates to ${g.name}`); x.append(ico('chev'));
      x.addEventListener('click', () => { if (open.has(g.regionId)) open.delete(g.regionId); else open.add(g.regionId); renderPanel(); });
      li.append(o, x);
      if (isOpen) {
        const gl = el('ul', 'map-gates'); gl.setAttribute('aria-label', `Gates to ${g.name}`);
        for (const gate of g.gates) {
          const row = el('li'), b = el('button', 'map-gate-row'); b.type = 'button';
          const cur = u.ids[gate.there] === highlight; if (cur) b.setAttribute('aria-current', 'true');
          const t = el('span', 't'); t.append(u.names[gate.here], ' to ', el('b', undefined, u.names[gate.there]));
          b.append(t, sec(u.security[gate.there]), cur ? ico('pin') : el('span'));
          b.addEventListener('click', () => views.openGate(gate));
          row.append(b); gl.append(row);
        }
        li.append(gl);
      }
      ul.append(li);
    }
  }

  function refresh(): void {
    const u = app.universe, b = app.borders;
    region = views.region();
    groups = u && b && region !== null ? linkGroups(u, b, region) : [];
    if (!u) { clearMarks(); }
    else { renderMarks(); }
    renderPanel();
    const n = groups.reduce((s, g) => s + g.count, 0);
    btn.querySelector('.map-n')?.remove();
    if (n > 0) btn.append(el('span', 'map-n', String(n)));
    btn.disabled = region === null;
    if (region === null) { side.hidden = true; btn.setAttribute('aria-pressed', 'false'); }
  }

  btn.addEventListener('click', () => {
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(on)); side.hidden = !on;
  });
  back.addEventListener('click', () => { if (back.getAttribute('aria-disabled') !== 'true') views.back(); });
  views.onFrame(place);
  views.onScene(refresh);
  app.onChange(refresh);
  refresh();
  return { dispose(): void { if (settle) cancelAnimationFrame(settle); settle = 0; clearMarks(); } };
}
