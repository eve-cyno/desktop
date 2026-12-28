// A width mode change in place. The main window's pages have two boards (wide and narrow) that show the same data in a different arrangement. When the window or
// the rail changes the mode, the nodes on screen stay and only take the other board's arrangement: a node that is never rebuilt cannot lose a typed value, the
// focus, a scroll place or an open confirm, so there is nothing to save and put back.

/** Puts `node` before `ref` in `parent`. Inside one tree it is a move (`moveBefore`), which keeps the focus, the selection, scroll places and running animations; a node from another tree is inserted. */
export function place(parent: Element, node: Element, ref: Node | null = null): void {
  if (node.parentNode === parent && node.nextSibling === ref) return;
  if (node.getRootNode() === parent.getRootNode()) parent.moveBefore(node, ref); else parent.insertBefore(node, ref);
}

type Key = (el: HTMLElement) => string | undefined;
const byFocus: Key = el => el.dataset.focus;

/** The outermost elements below `root` that have a key. */
function keyed(root: Element, key: Key, out: HTMLElement[] = []): HTMLElement[] {
  for (const el of root.children) {
    if (el instanceof HTMLElement && key(el) !== undefined) out.push(el); else keyed(el, key, out);
  }
  return out;
}

/** Puts the live `controls` in the place of their counterparts (the same key and tag) below `root`. Returns the ones that were taken. */
function carry(controls: Map<string | undefined, HTMLElement>, root: Element, key: Key): Set<Node> {
  const taken = new Set<Node>();
  for (const f of keyed(root, key)) {
    const c = controls.get(key(f));
    if (!c || c === f || c.tagName !== f.tagName) continue;
    place(f.parentElement!, c, f);
    relay(c, f, key);
    f.remove();
    taken.add(c);
  }
  return taken;
}

const byKey = (root: Element, key: Key): Map<string | undefined, HTMLElement> => new Map(keyed(root, key).map(el => [key(el), el]));

/**
 * Gives `live` the arrangement of `fresh`, the same data drawn for the other width: `live` takes the class, the style and the children of `fresh`, except that a
 * control both of them have (the same `key`, by default its `data-focus`) stays the live one, with its value, focus and listeners. `fresh` is used up.
 */
export function relay(live: HTMLElement, fresh: HTMLElement, key: Key = byFocus): void {
  live.className = fresh.className;
  live.style.cssText = fresh.style.cssText;
  if (live.matches('input, textarea, select')) return;
  const old = [...live.childNodes];
  const controls = byKey(live, key);
  live.append(...fresh.childNodes);
  const taken = carry(controls, live, key);
  for (const n of old) if (!taken.has(n)) n.remove();
}

/** The same for a block that is another element in the other width: `fresh`, already in the document, takes over the controls of `live`, which goes away. */
export function supplant(live: HTMLElement, fresh: HTMLElement, key: Key = byFocus): void {
  carry(byKey(live, key), fresh, key);
  live.remove();
}
