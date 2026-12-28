// Small DOM helpers. All text goes through textContent: a chat line is hostile input.
export interface ElOptions { cls?: string; t?: string; state?: string; text?: string }

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, o: ElOptions = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (o.cls !== undefined) e.className = o.cls;
  if (o.t !== undefined) e.setAttribute('data-t', o.t);
  if (o.state !== undefined) e.setAttribute('data-state', o.state);
  if (o.text !== undefined) e.textContent = o.text;
  return e;
}

export function icon(name: string, cls: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#th-i-${name}`);
  svg.append(use);
  return svg;
}

export function button(o: ElOptions): HTMLButtonElement {
  const b = el('button', o);
  b.type = 'button';
  return b;
}
