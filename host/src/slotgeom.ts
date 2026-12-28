// Slot geometry (pure): the padding box a host page reports for a plugin slot, as the integer bounds of its view.
// x and y round; the far edge rounds too, so two slots that share an edge neither overlap nor leave a gap.
import type { Rect } from '../shared/hostui';

export function slotBounds(r: { left: number; top: number; right: number; bottom: number }): Rect {
  const x = Math.round(r.left);
  const y = Math.round(r.top);
  return { x, y, width: Math.round(r.right) - x, height: Math.round(r.bottom) - y };
}
