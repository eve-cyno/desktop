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
  use.setAttribute('href', `#in-i-${name}`);
  svg.append(use);
  return svg;
}

export function button(o: ElOptions): HTMLButtonElement {
  const b = el('button', o);
  b.type = 'button';
  return b;
}

/** Make `body` hold `head` followed by `tail`, moving as little as possible: a node that is already in place is not touched. A move or a removal drops the focus
 *  (and a list's scroll position), so the form and a kept list stay put while the rest changes. */
export function setTail(body: HTMLElement, head: HTMLElement, tail: HTMLElement[]): void {
  for (const n of [...body.childNodes]) if (n !== head && !tail.includes(n as HTMLElement)) n.remove();
  tail.forEach((want, i) => { const cur = body.childNodes[i + 1] ?? null; if (cur !== want) body.insertBefore(want, cur); });
  if (body.childNodes[0] !== head) body.insertBefore(head, body.childNodes[0] ?? null);
}

/** A state picker as the board draws it: `div[role=group][aria-label][data-t]` holding `span.in-lab` and `span.in-checks` with one `label.in-check > input[type=checkbox][value]` per state.
 *  Built once; `checked()` reads the boxes in picker order, `set()` and `disable()` change them in place (a rebuilt box would lose the focus). */
export interface StatePicker { el: HTMLElement; checked(): string[]; set(states: readonly string[]): void; disable(off: boolean): void }
export function statePicker(o: { cls: string; t: string; lab: string; aria: string; states: readonly string[]; label: (s: string) => string; set: readonly string[]; onChange: (checked: string[]) => void }): StatePicker {
  const group = el('div', { cls: o.cls, t: o.t });
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', o.aria);
  const checks = el('span', { cls: 'in-checks' });
  const boxes: HTMLInputElement[] = [];
  const checked = (): string[] => boxes.filter(b => b.checked).map(b => b.getAttribute('value')!);
  for (const s of o.states) {
    const lab = el('label', { cls: 'in-check' });
    const box = el('input');
    box.type = 'checkbox';
    box.setAttribute('value', s);
    box.checked = o.set.includes(s);
    box.addEventListener('change', () => o.onChange(checked()));
    boxes.push(box);
    lab.append(box, document.createTextNode(o.label(s)));
    checks.append(lab);
  }
  group.append(el('span', { cls: 'in-lab', text: o.lab }), checks);
  return {
    el: group, checked,
    set: states => { for (const b of boxes) b.checked = states.includes(b.getAttribute('value')!); },
    disable: off => { for (const b of boxes) { if (off) b.setAttribute('disabled', ''); else b.removeAttribute('disabled'); } },
  };
}
