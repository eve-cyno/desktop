// GENERATED from host/shared/monitors.ts by scripts/sync-shared.mjs: do not edit.
// The monitors as the Notifications page lists and draws them, pure and without imports: main builds the list, the page draws the layout.
// The types are structural copies of `MonitorView` in hostui.d.ts (a shared module cannot import it from both trees).

export type MonDisplay = { id: number; label?: string; bounds: { x: number; y: number; width: number; height: number }; primary: boolean };
export type MonView = {
  n: number; id: number; name: string; width: number; height: number;
  where: 'primary' | 'left' | 'right' | 'above' | 'below'; primary: boolean; bounds: { x: number; y: number; width: number; height: number };
};

/**
 * The monitors numbered left to right, then top to bottom (the left edge first, then the top edge). The name is the display's label, else
 * "Display <n>". `where` is the monitor's place against the primary's centre: the axis with the larger distance decides.
 */
export function monitorsView(displays: MonDisplay[]): MonView[] {
  const sorted = displays.map((d, i) => ({ d, i })).sort((a, b) => a.d.bounds.x - b.d.bounds.x || a.d.bounds.y - b.d.bounds.y || a.i - b.i).map(x => x.d);
  const ref = sorted.find(d => d.primary) ?? sorted[0];
  const centre = (d: MonDisplay) => ({ x: d.bounds.x + d.bounds.width / 2, y: d.bounds.y + d.bounds.height / 2 });
  const pc = ref ? centre(ref) : { x: 0, y: 0 };
  return sorted.map((d, i) => {
    const c = centre(d), dx = c.x - pc.x, dy = c.y - pc.y;
    const where: MonView['where'] = d === ref ? 'primary' : Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'above' : 'below');
    return {
      n: i + 1, id: d.id, name: d.label && d.label.trim() !== '' ? d.label : `Display ${i + 1}`, width: d.bounds.width, height: d.bounds.height,
      where, primary: d === ref, bounds: { ...d.bounds },
    };
  });
}

/**
 * The layout drawn into a `boxW` x `boxH` area: every monitor keeps its place and its aspect, the whole layout fits and is centred, and no two
 * boxes overlap (a shared edge is one pixel line for both). Whole pixels, in the order of `monitors`.
 */
export function previewBoxes(monitors: { bounds: { x: number; y: number; width: number; height: number } }[], boxW: number, boxH: number): { left: number; top: number; width: number; height: number }[] {
  if (monitors.length === 0) return [];
  const x0 = Math.min(...monitors.map(m => m.bounds.x)), y0 = Math.min(...monitors.map(m => m.bounds.y));
  const w = Math.max(...monitors.map(m => m.bounds.x + m.bounds.width)) - x0, h = Math.max(...monitors.map(m => m.bounds.y + m.bounds.height)) - y0;
  const k = w > 0 && h > 0 ? Math.min(boxW / w, boxH / h) : 0;
  const ox = (boxW - w * k) / 2, oy = (boxH - h * k) / 2;
  return monitors.map(m => {
    const left = Math.round(ox + (m.bounds.x - x0) * k), top = Math.round(oy + (m.bounds.y - y0) * k);
    const right = Math.round(ox + (m.bounds.x + m.bounds.width - x0) * k), bottom = Math.round(oy + (m.bounds.y + m.bounds.height - y0) * k);
    return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  });
}
