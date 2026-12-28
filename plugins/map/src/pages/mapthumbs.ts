// The character thumbnails on the map: each group of characters stands at its system, joined to it by a thin stem, placed by logic/thumbplace.ts.
// Glue only. Layout runs on every frame the engine reports (pan, zoom, resize) and whenever the rows change; a layout is cheap (a handful of groups). Names reach the
// DOM as text or attribute values, never as markup. A character without a drawable system, outside the scene or off screen has no thumbnail here.
import type { CharRow } from '../app/characters.js';
import { charactersBySystem } from '../logic/whereabouts.js';
import { placeThumbs, STEP, type PlaceIn, type Rect } from '../logic/thumbplace.js';
import type { Views } from './tabs-view.js';
import { thumbEl } from './thumbs.js';

const NS = 'http://www.w3.org/2000/svg';

export interface MapThumbHandlers { pick(id: number): void; more(): void }

export function mountMapThumbs(stage: HTMLElement, views: Views, sysName: (idx: number) => string, h: MapThumbHandlers): { update(rows: readonly CharRow[], followedId: number | null): void; dispose(): void } {
  const layer = document.createElement('div');
  layer.className = 'map-pts';
  layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:3';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'map-svg'); svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  layer.append(svg);
  stage.append(layer);
  let rows: readonly CharRow[] = [], followedId: number | null = null, tip: HTMLElement | null = null, raf = 0, disposed = false, sig = '', lastOrder = '';
  let tipFor: { row: CharRow; idx: number } | null = null;   // the thumbnail the pointer or the focus is on: its tip comes back after a layout
  // The buttons are built when the rows change and only moved by a layout (a pan fires one per frame; the images are not rebuilt).
  const thumbs = new Map<number, HTMLElement>(), mores = new Map<number, HTMLElement>();

  const hideTip = (): void => { tip?.remove(); tip = null; };
  const leave = (): void => { tipFor = null; hideTip(); };
  function showTip(row: CharRow, idx: number, thumb: HTMLElement): void {
    hideTip(); tipFor = { row, idx };
    const t = document.createElement('div');
    t.className = 'map-tip'; t.setAttribute('aria-hidden', 'true');
    const b = document.createElement('b'); b.textContent = row.name;
    const w = document.createElement('span'); w.textContent = `${row.online ? 'In ' : 'Offline. Last in '}${sysName(idx)}`;
    const f = document.createElement('span'); f.textContent = row.id === followedId ? 'Followed' : 'Click to follow';
    t.append(b, w, f);
    const sw = stage.clientWidth;
    const left = Math.max(4, Math.min(sw - 244, (parseFloat(thumb.style.left) || 0) - 40));
    t.style.left = `${left}px`; t.style.top = `${(parseFloat(thumb.style.top) || 0) + 30}px`; t.style.pointerEvents = 'none';
    layer.append(t); tip = t;
  }

  function build(): void {
    hideTip();
    for (const n of [...layer.childNodes]) if (n !== svg) n.remove();
    thumbs.clear(); mores.clear(); lastOrder = '';
    const groups = charactersBySystem(rows, followedId);
    for (const [idx, list] of groups) {
      list.slice(0, 3).forEach((row, i) => {
        const t = thumbEl(row, row.id === followedId, sysName(idx), h.pick);
        t.classList.add('m'); t.hidden = true;
        t.style.zIndex = String(row.id === followedId ? 12 : 10 - i); t.style.pointerEvents = 'auto';
        t.addEventListener('pointerenter', () => showTip(row, idx, t));
        t.addEventListener('pointerleave', leave);
        t.addEventListener('focus', () => showTip(row, idx, t));
        t.addEventListener('blur', leave);
        t.addEventListener('keydown', e => { if (e.key === 'Escape') leave(); });
        // the wheel zooms the map even with the pointer on a thumbnail
        t.addEventListener('wheel', e => {
          const c = stage.querySelector('canvas'); if (!c) return;
          e.preventDefault();
          c.dispatchEvent(new WheelEvent('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, bubbles: true, cancelable: true }));
        }, { passive: false });
        thumbs.set(row.id, t);
      });
      if (list.length > 3) {
        const rest = list.length - 3, more = document.createElement('button');
        more.type = 'button'; more.className = 'map-more m'; more.textContent = `+${rest}`; more.hidden = true;
        more.setAttribute('aria-label', `${rest} more ${rest === 1 ? 'character' : 'characters'} in ${sysName(idx)}. Open the Characters list`);
        more.style.zIndex = '5'; more.style.pointerEvents = 'auto';
        more.addEventListener('click', e => { e.stopPropagation(); h.more(); });
        mores.set(idx, more);
      }
    }
  }

  function layout(): void {
    raf = 0;
    if (disposed) return;
    hideTip();
    svg.replaceChildren();
    for (const t of thumbs.values()) t.hidden = true;
    for (const m of mores.values()) m.hidden = true;
    const W = stage.clientWidth, H = stage.clientHeight;
    if (W <= 0 || H <= 0 || rows.length === 0) return;
    const groups = charactersBySystem(rows, followedId);
    const items: PlaceIn[] = [], at = new Map<number, CharRow[]>();
    for (const [idx, list] of groups) {
      if (!views.inScene(idx)) continue;
      const p = views.screenOf(idx);
      if (!p || p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) continue;
      items.push({ key: idx, x: p[0], y: p[1], count: list.length, follow: list.some(r => r.id === followedId) });
      at.set(idx, list);
    }
    if (items.length === 0) return;
    const taken: Rect[] = views.nameBoxes().map(([x, y, w, hh]) => ({ x, y, w, h: hh }));
    const sr = stage.getBoundingClientRect();
    for (const m of stage.querySelectorAll<HTMLElement>('.map-mk')) {
      if (m.hidden) continue;
      const r = m.getBoundingClientRect();
      taken.push({ x: r.left - sr.left - 3, y: r.top - sr.top - 3, w: r.width + 6, h: r.height + 6 });
    }
    // the map's own controls (Recenter, the distance bar, the hint) stay reachable
    for (const c of stage.querySelectorAll<HTMLElement>('.map-recenter, .map-dist, .map-hint')) {
      if (c.hidden || c.offsetParent === null) continue;
      const r = c.getBoundingClientRect();
      taken.push({ x: r.left - sr.left - 3, y: r.top - sr.top - 3, w: r.width + 6, h: r.height + 6 });
    }
    // node dots: a thumbnail never covers the node it belongs to, nor another one
    for (const it of items) taken.push({ x: it.x - 6, y: it.y - 6, w: 12, h: 12 });
    const placed = placeThumbs(items, taken, W, H);
    for (const pl of placed) {
      const list = at.get(pl.key)!;
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('class', `pst${pl.shown === 1 && !list[0].online ? ' o' : ''}`); path.setAttribute('d', pl.stem);
      svg.append(path);
      list.slice(0, pl.shown).forEach((row, i) => {
        const t = thumbs.get(row.id); if (!t) return;
        t.hidden = false; t.style.left = `${pl.rc.x + i * STEP}px`; t.style.top = `${pl.rc.y}px`;
      });
      const more = mores.get(pl.key);
      if (more && pl.rest > 0) { more.hidden = false; more.style.left = `${pl.rc.x + (pl.shown - 1) * STEP + 28}px`; more.style.top = `${pl.rc.y}px`; }
    }
    // the keyboard order is the document order: followed first, then top to bottom, left to right. Nodes are moved only when the order changed (a moved node loses the focus).
    const order = placed.map(p => p.key).join(',');
    if (order !== lastOrder) {
      lastOrder = order;
      for (const p of placed) { for (const r of at.get(p.key)!.slice(0, 3)) { const t = thumbs.get(r.id); if (t) layer.append(t); } const m = mores.get(p.key); if (m) layer.append(m); }
    }
  }
  /** The row whose thumbnail has the keyboard focus (a rebuilt or moved button loses it: it is given back by id). */
  const focusedId = (): number | null => {
    const a = document.activeElement;
    return a instanceof HTMLElement && layer.contains(a) && a.dataset.id !== undefined ? Number(a.dataset.id) : null;
  };
  function run(): void {
    const fid = focusedId();
    layout();
    if (fid !== null && focusedId() === null) {
      const t = thumbs.get(fid);
      if (t && !t.hidden) t.focus({ preventScroll: true });
    }
    // the tip of the thumbnail still under the pointer or focus comes back
    if (tipFor) { const t = thumbs.get(tipFor.row.id); if (t && !t.hidden) showTip(tipFor.row, tipFor.idx, t); else tipFor = null; }
  }
  const schedule = (): void => { if (!raf && !disposed) raf = requestAnimationFrame(run); };
  views.onFrame(schedule);
  views.onScene(schedule);
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  ro?.observe(stage);
  return {
    update(r, f): void {
      rows = r; followedId = f;
      const next = JSON.stringify([f, r.map(x => [x.id, x.online, x.systemIdx, x.drawn, typeof x.portrait === 'string' ? x.portrait.length : x.portrait])]);
      const fid = focusedId();
      if (next !== sig) { sig = next; build(); }
      layout();
      if (fid !== null && focusedId() === null) { const t = thumbs.get(fid); if (t && !t.hidden) t.focus({ preventScroll: true }); }
      if (tipFor) { const t = thumbs.get(tipFor.row.id); if (t && !t.hidden) showTip(tipFor.row, tipFor.idx, t); else tipFor = null; }
    },
    dispose(): void { disposed = true; if (raf) cancelAnimationFrame(raf); ro?.disconnect(); layer.remove(); },
  };
}
