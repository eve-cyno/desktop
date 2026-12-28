// Keyboard focus across a redraw of the Assumptions panel (the wizard's step and a saved project's Prices page): a redraw replaces every
// control, so the control that had the focus is found again in the new panel by where it sat (its row, its data-t and data-id) and focused.

/** Where the focused control sat: its row's data-id, its key (data-t, else the nearest data-t around it in the row) and data-id, and which of
 * the row's controls with that key it was (the two buttons of a toggle share the toggle's key). */
export type FocusSpot = { row: string | null; t: string | null; id: string | null; nth: number };

const CONTROLS = ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'];
const attr = (n: Node, a: string): string | null => (n as HTMLElement).getAttribute?.(a) ?? null;
const isControl = (n: Node): boolean => CONTROLS.includes((n as HTMLElement).tagName);
const enabled = (n: HTMLElement): boolean => !n.hasAttribute('disabled');

/** The controls under `n`, in document order. */
const controls = (n: Node): HTMLElement[] => {
  const out: HTMLElement[] = [];
  const walk = (k: Node): void => { for (const c of Array.from(k.childNodes ?? [])) { if (isControl(c)) out.push(c as HTMLElement); walk(c); } };
  walk(n);
  return out;
};

/** The row around `n` inside `sec` (null: none), and the key of `n` there. */
const placeOf = (sec: Node, n: HTMLElement): { row: HTMLElement | null; t: string | null } => {
  let row: HTMLElement | null = null, t = attr(n, 'data-t');
  for (let p = n.parentNode; p !== null && p !== sec; p = p.parentNode) {
    if (attr(p, 'data-t') === 'assume-row') { row = p as HTMLElement; break; }
    t ??= attr(p, 'data-t');
  }
  return { row, t };
};

const keyOf = (sec: Node, n: HTMLElement): { row: HTMLElement | null; t: string | null; id: string | null } => ({ ...placeOf(sec, n), id: attr(n, 'data-id') });

/** The row with data-id `id` under `sec`. */
const rowIn = (sec: Node, id: string): HTMLElement | undefined => {
  for (const c of Array.from(sec.childNodes ?? [])) {
    if (attr(c, 'data-t') === 'assume-row' && attr(c, 'data-id') === id) return c as HTMLElement;
    const r = rowIn(c, id);
    if (r !== undefined) return r;
  }
  return undefined;
};

/** Where the focused control sits in `sec`, or null when the focus is on no control inside it. */
export const focusSpot = (sec: Node): FocusSpot | null => {
  const act = document.activeElement as HTMLElement | null;
  if (act === null || !isControl(act) || !sec.contains(act)) return null;
  const k = keyOf(sec, act);
  const same = controls(k.row ?? sec).filter((c) => { const o = keyOf(sec, c); return o.row === k.row && o.t === k.t && o.id === k.id; });
  return { row: k.row === null ? null : attr(k.row, 'data-id'), t: k.t, id: k.id, nth: Math.max(0, same.indexOf(act)) };
};

/** The focus is lost: on nothing, on the body, or on a node a redraw removed. */
export const focusLost = (): boolean => {
  const act = document.activeElement as HTMLElement | null;
  return act === null || act === document.body || act.isConnected === false;
};

/**
 * Puts a lost focus back in `sec` after a redraw: on the control at `spot` when it is there and enabled, else on the first enabled control
 * of its row, else (when `wide`) on the first enabled control of `sec`. A focus that is not lost is never moved. True when it focused one.
 */
export const focusBack = (sec: Node, spot: FocusSpot | null, wide = true): boolean => {
  if (spot === null || !focusLost()) return false;
  const row = spot.row === null ? undefined : rowIn(sec, spot.row);
  const pick = (): HTMLElement | undefined => {
    if (row !== undefined) {
      const same = controls(row).filter((c) => { const o = keyOf(sec, c); return o.t === spot.t && o.id === spot.id; });
      const at = same[spot.nth] ?? same[0];
      if (at !== undefined && enabled(at)) return at;
      const first = controls(row).find(enabled);
      if (first !== undefined) return first;
    }
    return wide ? controls(sec).find(enabled) : undefined;
  };
  const to = pick();
  if (to === undefined) return false;
  to.focus();
  return true;
};
