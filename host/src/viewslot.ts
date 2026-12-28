// `view.slot`: the host page reports where the plugin it shows sits; the plugin's view follows (placed in that window above its
// host view). A new plugin in the same window parks the previous one; `null` hides the current one (parks it).
import type { BaseWindow } from 'electron';
import type { WindowId } from '../shared/hostui';
import { coded } from './errors';
import type { HostUiServer } from './hostui/server';
import type { PluginHost } from './plugins';
import { slotBounds } from './slotgeom';
import { scaleRect } from './textsize';
import { textZoom } from './textzoom';

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100_000;

export function registerViewSlot(server: HostUiServer, host: Pick<PluginHost, 'placeView' | 'setViewVisible' | 'placedWindow'>,
                                 windowOf: (id: WindowId) => BaseWindow | undefined,
                                 layer?: { onSlot(win: WindowId, pluginId: string): void; onChange?(win: WindowId): void }): ViewSlots {
  const current = new Map<WindowId, string>(); // the plugin each window shows
  // The last slot rect each window's page reported (CSS px): the page reports a rect only when it changes, so a text size change places the view again from it.
  const lastRect = new Map<WindowId, { pluginId: string; rect: CssRect }>();
  textZoom.onChange(() => {
    for (const [from, last] of lastRect) {
      const win = windowOf(from);
      if (!win || current.get(from) !== last.pluginId || host.placedWindow(last.pluginId) !== win) continue; // gone, switched, or placed in another window
      host.placeView(last.pluginId, { win, bounds: slotBounds(scaleRect(last.rect, textZoom.factor())) });
    }
  });
  server.register('view.slot', (p, from) => {
    if (p === null || typeof p !== 'object') throw coded('bad_params', 'params');
    const { pluginId, rect } = p;
    if (pluginId !== null && (typeof pluginId !== 'string' || pluginId.length === 0 || pluginId.length > 200)) throw coded('bad_params', 'pluginId');
    if (rect !== null && (typeof rect !== 'object' || rect === null || !finite(rect.left) || !finite(rect.top) || !finite(rect.right) || !finite(rect.bottom)
      || rect.right < rect.left || rect.bottom < rect.top)) throw coded('bad_params', 'rect');
    // A pop-out shows its own plugin and no other: it cannot move another plugin's view.
    if (from.startsWith('popout:') && pluginId !== null && pluginId !== from.slice('popout:'.length)) throw coded('bad_params', 'pluginId');
    const win = windowOf(from);
    const prev = current.get(from);
    const before = prev ?? null;
    try { place(from, pluginId, rect, win, prev); }
    finally { if ((current.get(from) ?? null) !== before) layer?.onChange?.(from); }
  });
  const place = (from: WindowId, pluginId: string | null, rect: CssRect | null, win: BaseWindow | undefined, prev: string | undefined): void => {
    lastRect.delete(from);
    // Park the previous plugin only while it is still placed in this page's window (a pop-out may have taken it).
    if (prev !== undefined && prev !== pluginId) {
      if (win && host.placedWindow(prev) === win) host.placeView(prev, null);
      current.delete(from);
    }
    if (pluginId === null) return;
    if (rect === null || !win) {
      if (win && host.placedWindow(pluginId) === win) host.placeView(pluginId, null);
      current.delete(from);
      return;
    }
    const where = host.placedWindow(pluginId);
    if (where !== undefined && where !== win) return; // the view lives in another window: this page does not move it
    // The host page is zoomed: its CSS px are `factor` DIP each (the plugin's own view is placed in window DIP).
    host.placeView(pluginId, { win, bounds: slotBounds(scaleRect(rect, textZoom.factor())) });
    lastRect.set(from, { pluginId, rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } });
    // Under a raised host layer the view comes up hidden: a popup is never covered. The layer asks first, then the view is shown.
    layer?.onSlot(from, pluginId);
    // A hidden view stays hidden through resizes and reflows (host popups hide it); it is shown when the window starts showing it.
    if (prev !== pluginId) host.setViewVisible(pluginId, true);
    current.set(from, pluginId);
  };
  return {
    currentIn: id => current.get(id) ?? null,
    forget: id => { lastRect.delete(id); if (current.delete(id)) layer?.onChange?.(id); },
  };
}

type CssRect = { left: number; top: number; right: number; bottom: number };

export type ViewSlots = {
  /** The plugin the window's page currently reports in its slot (null: none). */
  currentIn(win: WindowId): string | null;
  /** Forgets the window's slot (it closed, or its page reloaded): the next report of the same plugin counts as a change. */
  forget(win: WindowId): void;
};
