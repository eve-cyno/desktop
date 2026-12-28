// The scrollbar drag of a list that is not natively scrollable (an inner `.in` moves, the board's list clips it): the permission review gate (prompt.ts) and
// the licence list (settings-appearance.ts) share it.

export interface ThumbDrag {
  /** The list's thumb, read at each press (it may be absent: a 32 px thumb is assumed). */
  thumb: () => HTMLElement | null;
  /** How far the list can move, read at each press and each pointer move. */
  max: () => number;
  /** Where the list is now. */
  off: () => number;
  /** Moves the list (the caller clamps and redraws). */
  to: (v: number) => void;
}

/**
 * A press in the right-hand strip grabs the thumb (on it) or jumps the thumb to the pointer (beside it), then the drag moves the list in proportion.
 */
export function dragThumb(list: HTMLElement, o: ThumbDrag): void {
  list.addEventListener('pointerdown', e => {
    const lr = list.getBoundingClientRect();
    if (e.button !== 0 || e.clientX < lr.right - 16) return;
    const thumb = o.thumb();
    const th = thumb ? thumb.getBoundingClientRect().height : 32;
    const travel = Math.max(1, lr.height - th - 8);
    const tr = thumb?.getBoundingClientRect();
    const onThumb = tr !== undefined && e.clientY >= tr.top && e.clientY <= tr.bottom;
    const grab = onThumb ? e.clientY - tr.top : th / 2;
    const at = (y: number): number => ((y - lr.top - 4 - grab) / travel) * o.max();
    e.preventDefault();
    list.focus();
    if (!onThumb) o.to(at(e.clientY));
    const base = o.off(), y0 = e.clientY;
    const move = (m: PointerEvent): void => o.to(onThumb ? base + ((m.clientY - y0) / travel) * o.max() : at(m.clientY));
    const up = (): void => { window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true); };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
  });
}
