// Camera: world units (y up) to css pixels (y down). Pure.
export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
export interface Camera { scale: number; tx: number; ty: number; width: number; height: number; dpr: number; fitScale: number }
export const ZOOM_MIN = 0.8, ZOOM_MAX = 64, FIT_PAD = 24;   // zoom limits are relative to fitScale

export function fit(b: Bounds, width: number, height: number, dpr: number): Camera {
  const bw = b.maxX - b.minX, bh = b.maxY - b.minY;
  const aw = width - 2 * FIT_PAD, ah = height - 2 * FIT_PAD;
  let scale = 0;
  if (width > 0 && height > 0) {
    const sx = bw > 0 ? aw / bw : Infinity, sy = bh > 0 ? ah / bh : Infinity;
    scale = Math.min(sx, sy);
    if (!Number.isFinite(scale)) scale = 1;   // one point: any scale shows it
    if (aw <= 0 || ah <= 0) scale = 0;        // a pane of 48 px or less has no room inside the padding: nothing to draw (callers check isDrawable)
    scale = Math.max(scale, 0);
  }
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  return { scale, tx: width / 2 - cx * scale, ty: height / 2 + cy * scale, width, height, dpr, fitScale: scale };
}
export function isDrawable(c: Camera): boolean { return c.scale > 0 && c.width > 0 && c.height > 0; }
export function toScreen(c: Camera, wx: number, wy: number): [number, number] { return [wx * c.scale + c.tx, -wy * c.scale + c.ty]; }
export function toWorld(c: Camera, sx: number, sy: number): [number, number] { return [(sx - c.tx) / c.scale, -(sy - c.ty) / c.scale]; }
export function zoomAt(c: Camera, sx: number, sy: number, factor: number): Camera {
  if (!(c.fitScale > 0)) return c;
  const scale = Math.min(c.fitScale * ZOOM_MAX, Math.max(c.fitScale * ZOOM_MIN, c.scale * factor));
  const [wx, wy] = toWorld(c, sx, sy);
  return { ...c, scale, tx: sx - wx * scale, ty: sy + wy * scale };
}
export function pan(c: Camera, dx: number, dy: number): Camera { return { ...c, tx: c.tx + dx, ty: c.ty + dy }; }
export function resize(c: Camera, width: number, height: number, dpr: number): Camera {
  if (!(c.scale > 0)) return { ...c, width, height, dpr };   // no centre to keep: the caller refits
  const [wx, wy] = toWorld(c, c.width / 2, c.height / 2);
  return { ...c, width, height, dpr, tx: width / 2 - wx * c.scale, ty: height / 2 + wy * c.scale };
}
