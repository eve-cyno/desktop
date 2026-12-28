// The route row of a wormhole leg (board board-map-connections-2026-12-19) and the source line under the list. Every text is textContent, never markup:
// the signature and the credit come from a consumer. The copy button reads "Copied" for two seconds.
import type { WhInfo } from '../logic/routerows.js';

const SVG = 'http://www.w3.org/2000/svg';
const COPIED_MS = 2000;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, hook?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (hook) e.setAttribute('data-t', hook);
  return e;
}
function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'map-ico');
  const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `#map-i-${name}`); svg.appendChild(use);
  return svg;
}

export interface WhRowHooks {
  /** Puts the signature on the clipboard; a refusal (no clipboard) is the caller's to tell. */
  copy(sig: string): void;
  /** Timer for the "Copied" word; the page's own, a test's fake. */
  later(fn: () => void, ms: number): void;
}

/** One `li.map-row.map-row-wh` for wormhole leg number `n`. */
export function buildWhRow(n: number, wh: WhInfo, hooks: WhRowHooks): HTMLLIElement {
  const li = el('li', 'map-row map-row-wh', undefined, 'route-row-wh');
  const num = el('i', undefined, String(n));
  const box = el('div', 'map-wh'); box.setAttribute('data-eol', wh.eol ? '1' : '0'); box.setAttribute('data-stale', wh.stale ? '1' : '0');
  const head = el('div', 'map-wh-h');
  head.append(icon('wormhole'), el('span', 'map-wh-hub', wh.hub, 'wh-hub'), el('span', 'map-wh-size', wh.size, 'wh-size'));
  const mass = el('span', 'map-wh-mass');
  mass.append(el('span', undefined, wh.mass, 'wh-mass'), ' \u00b7 ', el('span', 'map-wh-age', wh.age, 'wh-age'));
  box.append(head, el('span', 'map-wh-life', wh.life, 'wh-life'), el('span', 'map-wh-where', wh.where, 'wh-where'), mass);
  if (wh.sig) {
    const sig = wh.sig;
    const b = el('button', 'map-wh-sig', undefined, 'wh-sig'); b.type = 'button'; b.setAttribute('aria-label', `Copy signature ${sig}`);
    const say = (text: string): void => b.replaceChildren(icon('copy'), text);
    say(sig);
    b.addEventListener('click', () => { hooks.copy(sig); say('Copied'); hooks.later(() => say(sig), COPIED_MS); });
    box.append(b);
  }
  li.append(num, box);
  return li;
}

/** "{credit} · {plugin id}" under the list: where the connection data came from. */
export function buildWhSource(credit: string, pluginId: string): HTMLParagraphElement {
  const p = el('p', 'map-wh-src', undefined, 'wh-src');
  p.append(`${credit} \u00b7 `, el('code', undefined, pluginId));
  return p;
}
