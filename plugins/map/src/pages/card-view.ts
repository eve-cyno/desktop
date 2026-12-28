// The hover card (board: `.map-card`): fills the card element from a Card model with the board's row markup, and places it beside a point of the stage. Glue only.
import { safeKind } from '../logic/card.js';
import type { Card } from '../logic/card.js';
import { secKey } from '../render/style.js';

const SVG = 'http://www.w3.org/2000/svg';
const GAP = 14, EDGE = 8;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function icon(raw: string): SVGSVGElement {
  const kind = safeKind(raw);
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'map-ico'); svg.setAttribute('data-kind', kind);
  const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `#map-i-${kind}`); svg.appendChild(use);
  return svg;
}
const title = (raw: string): string => { const kind = safeKind(raw); return kind.charAt(0).toUpperCase() + kind.slice(1); };

export function renderCard(card: HTMLElement, m: Card): void {
  const head = el('div', 'map-card-h');
  const sec = el('span', 'map-sec', m.security);
  sec.setAttribute('data-s', secKey(parseFloat(m.security)));   // the board reads the chip colour from the display security the card shows
  head.append(el('span', 'map-card-name', m.name), sec, el('span', 'map-card-reg', m.region));
  const parts: Node[] = [head];
  if (m.markers.length === 0 && m.areas.length === 0) parts.push(el('p', 'map-card-none', 'No markers'));
  else {
    const list = el('ul', 'map-card-list');
    for (const a of m.areas) {
      const row = el('li', 'map-card-row'), body = el('div'), sw = el('i', 'map-sw');
      row.setAttribute('data-t', 'card-area'); sw.setAttribute('data-scale', a.scale); sw.setAttribute('data-step', String(a.step));
      body.append(el('b', undefined, a.legend), el('span', 'map-age', a.value));
      if (a.text) body.append(el('p', undefined, a.text));
      row.append(sw, body); list.append(row);
    }
    for (const k of m.markers) {
      const row = el('li', 'map-card-row'), body = el('div');
      body.append(el('b', undefined, k.label || title(k.kind)), el('span', 'map-age', k.age));
      if (k.text) body.append(el('p', undefined, k.text));
      if (k.text2) body.append(el('p', undefined, k.text2));
      if (k.tags.length) { const tags = el('div', 'map-tags'); for (const t of k.tags) tags.append(el('span', 'map-tag', t)); body.append(tags); }
      row.append(icon(k.kind), body); list.append(row);
    }
    parts.push(list);
  }
  if (m.more > 0) parts.push(el('div', 'map-card-more', `+${m.more} more`));
  card.replaceChildren(...parts);
  card.setAttribute('data-at', m.name);
}

/** Beside the point (sx, sy) of the stage, flipped to the other side when it would leave the stage; the card never leaves the stage. */
export function placeCard(card: HTMLElement, stage: { width: number; height: number }, sx: number, sy: number): void {
  const w = card.offsetWidth, h = card.offsetHeight;
  let x = sx + GAP, y = sy + GAP;
  if (x + w > stage.width - EDGE) x = sx - GAP - w;
  if (y + h > stage.height - EDGE) y = sy - GAP - h;
  card.style.left = `${Math.max(EDGE, x)}px`; card.style.top = `${Math.max(EDGE, y)}px`;
}
