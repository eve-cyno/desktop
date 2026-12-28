// The Layers panel's source row for wormhole connections (board map-connections-2026-12-19, frames 5a and 5b): the source name, its plugin id as attribution, its credit,
// the count and the hide switch. DOM builders only, so tests can run them on the fake DOM; layers-view.ts wires the click.
import type { SourceView } from '../logic/connections.js';

const SVG = 'http://www.w3.org/2000/svg';
export const SOURCE_NAME = 'Thera and Turnur connections';
export const SOURCE_NOTE = 'Hidden: no connection lines, no markers and no route proposals from this source.';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'map-ico');
  const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `#map-i-${name}`); svg.appendChild(use);
  return svg;
}
function meta(count: number, hidden: boolean): HTMLElement {
  const m = el('span', 'map-layer-meta', `${count} connection${count === 1 ? '' : 's'}`);
  if (hidden) { m.append(' ', el('span', 'map-layer-hidden', 'hidden')); }
  return m;
}

/** The row of one connections source; `onToggle` runs when the eye is pressed. */
export function buildSourceRow(s: SourceView, hidden: boolean, onToggle: () => void): HTMLLIElement {
  const li = el('li', 'map-layer'); li.setAttribute('data-t', 'layer-row layer-source'); li.setAttribute('data-hidden', hidden ? '1' : '0'); li.setAttribute('data-owner', s.consumer);
  const main = el('div', 'map-layer-main');
  const id = el('code', 'map-layer-id', s.consumer); id.setAttribute('data-t', 'layer-source-id');
  const credit = el('span', 'map-layer-credit', s.credit); credit.setAttribute('data-t', 'layer-source-credit');
  main.append(el('span', 'map-layer-name', SOURCE_NAME), id, credit, meta(s.count, hidden));
  const b = el('button', 'map-ib'); b.setAttribute('type', 'button'); b.setAttribute('data-t', 'layer-source-hide');
  b.setAttribute('aria-pressed', String(hidden)); b.setAttribute('aria-label', hidden ? 'Show layer' : 'Hide layer'); b.append(icon(hidden ? 'eye-off' : 'eye'));
  b.addEventListener('click', onToggle);
  li.append(main, b);
  return li;
}

/** Brings an existing source row up to date in place (no element is replaced but the count line and, when the state flips, the icon), so a focused eye button keeps its focus. */
export function patchSourceRow(li: HTMLLIElement, s: SourceView, hidden: boolean): void {
  li.setAttribute('data-hidden', hidden ? '1' : '0');
  const main = li.firstElementChild as HTMLElement, b = li.children[1] as HTMLButtonElement;
  const credit = main.children[2] as HTMLElement; if (credit.textContent !== s.credit) credit.textContent = s.credit;
  main.children[3].replaceWith(meta(s.count, hidden));
  const was = b.getAttribute('aria-pressed') === 'true';
  b.setAttribute('aria-pressed', String(hidden)); b.setAttribute('aria-label', hidden ? 'Show layer' : 'Hide layer');
  if (was !== hidden || !b.firstElementChild) b.replaceChildren(icon(hidden ? 'eye-off' : 'eye'));
}

/** The note under the list while a source is hidden. */
export function buildSourceNote(): HTMLElement { const p = el('p', 'map-layer-note', SOURCE_NOTE); p.setAttribute('data-t', 'layer-note'); return p; }
