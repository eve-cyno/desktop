// Electron's screen as the window service needs it (displays in DIP, physical-pixel rectangles to DIP, a change signal).
import { screen } from 'electron';
import type { DisplayInfo, Rect } from '@eve-cyno/plugin-api';
import type { PxRect } from './windowsview';
import { dipToPxLinux, pxToDipLinux } from './windowsview';

const rect = (r: Electron.Rectangle): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const wholeRect = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) });

export function displays(): DisplayInfo[] {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map(d => ({ id: d.id, bounds: rect(d.bounds), workArea: rect(d.workArea), scaleFactor: d.scaleFactor, primary: d.id === primary }));
}

/** The displays with their labels (empty on a platform that gives none); the toast position setting names monitors by them. */
export function labelledDisplays(): (DisplayInfo & { label: string })[] {
  const labels = new Map(screen.getAllDisplays().map(d => [d.id, d.label ?? '']));
  return displays().map(d => ({ ...d, label: labels.get(d.id) ?? '' }));
}

// The host windows' display signal: one set of Electron listeners for every window (each open window adds a subscriber, not three listeners on `screen`).
const watchers = new Set<() => void>();
let watching = false;
const fanOut = (): void => { for (const f of [...watchers]) { try { f(); } catch { /* one window must not stop the others */ } } };
/** Runs `f` after a display is added or removed or its metrics change; returns the unsubscribe. Called only after the app is ready. */
function watchDisplays(f: () => void): () => void {
  if (!watching) {
    watching = true;
    screen.on('display-added', fanOut);
    screen.on('display-removed', fanOut);
    screen.on('display-metrics-changed', fanOut);
  }
  watchers.add(f);
  return () => { watchers.delete(f); };
}

export const electronScreen = (platform: NodeJS.Platform) => ({
  displays,
  // Windows reports physical pixels in the virtual screen and Electron converts them; Linux/X11 does the same with its own table.
  toDip: (r: PxRect, known?: DisplayInfo[]): Rect => platform === 'win32' ? rect(screen.screenToDipRect(null, r)) : pxToDipLinux(r, known ?? displays()),
  // The inverse, for windows.setBounds (API 1.29.0): Electron's dipToScreenRect on Windows (whole DIP in), dipToPxLinux on Linux.
  fromDip: (r: Rect, known?: DisplayInfo[]): PxRect => platform === 'win32' ? rect(screen.dipToScreenRect(null, wholeRect(r))) : dipToPxLinux(r, known ?? displays()),
  onChange: (f: () => void) => {
    screen.on('display-added', f);
    screen.on('display-removed', f);
    screen.on('display-metrics-changed', f);
  },
  watch: watchDisplays,
});
