// Reports the plugin slot (the padding box of `.pv`) to the host, which places the plugin's view over it. The report is in viewport
// coordinates, which are the window's content coordinates because the host page fills the window.
import { call } from './bridge.js';

/**
 * How far the ancestors of `el` have moved it from its layout place: the sum of their transform translations. The page's `mo-rise` is a translateY of 8 px
 * in its first frames; the plugin's native view cannot rise with it, so the slot is reported without that shift and the view sits at its final box at once.
 */
export function risen(el: HTMLElement): { x: number; y: number } {
  let x = 0, y = 0;
  for (let n = el.parentElement; n; n = n.parentElement) {
    const t = getComputedStyle(n).transform;
    if (!t || t === 'none') continue;
    const m = new DOMMatrixReadOnly(t);
    x += m.e;
    y += m.f;
  }
  return { x, y };
}

/** The padding box of `el` as the host is told: in viewport coordinates, without the shift of a rising page. */
export function slotRect(el: HTMLElement): { left: number; top: number; right: number; bottom: number } {
  const r = el.getBoundingClientRect();
  // The padding box: inside the border (the view must not cover it).
  const cs = getComputedStyle(el);
  const s = risen(el);
  return {
    left: r.left - s.x + parseFloat(cs.borderLeftWidth || '0'), top: r.top - s.y + parseFloat(cs.borderTopWidth || '0'),
    right: r.right - s.x - parseFloat(cs.borderRightWidth || '0'), bottom: r.bottom - s.y - parseFloat(cs.borderBottomWidth || '0'),
  };
}

/** Watches `el` (a ResizeObserver, plus window resize) and reports its rect for `pluginId`; the returned function stops and hides it. */
export function watchSlot(el: HTMLElement, pluginId: string | null): () => void {
  let last = '';
  let stopped = false;
  const report = (): void => {
    if (stopped) return;
    const rect = slotRect(el);
    const key = JSON.stringify([pluginId, rect]);
    if (key === last) return;
    last = key;
    void call('view.slot', { pluginId, rect }).catch(() => {});
  };
  const ro = new ResizeObserver(report);
  ro.observe(el);
  window.addEventListener('resize', report);
  report();
  return () => {
    stopped = true;
    ro.disconnect();
    window.removeEventListener('resize', report);
    void call('view.slot', { pluginId: null, rect: null }).catch(() => {});
  };
}
