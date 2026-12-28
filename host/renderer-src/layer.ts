// The host layer on the page side: before a popup opens over the plugin's slot, the page asks the host to raise the layer, paints
// the snapshot it gets inside `.pv`, waits two frames so it is on screen, and only then lets the host hide the live view. The last popup
// to close lowers the layer, which shows the live view again; the snapshot goes one frame later. Popups are kept in a stack here: Escape
// closes the top one.
import { call } from './bridge.js';

let blocker: () => boolean = () => false;
/** The prompt page registers how it knows a consent is on screen or covering the window. */
export function setBlocker(fn: () => boolean): void { blocker = fn; }
const blocked = (): boolean => blocker();

let depth = 0; // popups opened through withLayer and not yet released
let img: HTMLImageElement | undefined;

const frames = (n: number): Promise<void> => new Promise(r => { const step = (k: number): void => { if (k === 0) r(); else requestAnimationFrame(() => step(k - 1)); }; step(n); });

async function paint(pv: HTMLElement, snapshot: string): Promise<void> {
  img?.remove();
  const el = document.createElement('img');
  el.setAttribute('data-repo-only', 'true');
  el.alt = '';
  el.draggable = false;
  el.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block';
  el.src = snapshot;
  pv.append(el);
  img = el;
  await el.decode().catch(() => {}); // painted from the first frame: the live view must not go before the picture is ready
}

/**
 * Raises the layer, shows the snapshot, hides the live view, then runs `open` (which puts the popup on screen). When the host refuses
 * the raise nothing opens and nothing was counted (a popup the live view could cover is not allowed to open).
 */
export async function withLayer<T>(open: () => Promise<T> | T, own = false, focus = true): Promise<T> {
  // While a permission prompt shows (or covers this window) no other popup opens: it would sit over, or be mistaken for, the consent.
  if (!own && blocked()) throw new Error('blocked by a permission prompt');
  const { snapshot } = await call('layer.raise', {});
  depth++;
  try {
    const pv = document.querySelector<HTMLElement>('.pv');
    if (snapshot && pv) await paint(pv, snapshot);
    await frames(2);
    await call('layer.hide', focus ? {} : { focus: false }).catch(() => {});
    // A permission prompt may have come on screen while the layer was rising: nothing opens beside it (the layer is released below).
    if (!own && blocked()) throw new Error('blocked by a permission prompt');
    return await open();
  } catch (e) {
    releaseLayer();
    throw e;
  }
}

/** Lowers the layer (the host shows the live view when it was the last popup) and removes the snapshot one frame later. `refocus` false: the page is about to show another view, so the old one does not get the keyboard back. */
export function releaseLayer(refocus = true): void {
  if (depth === 0) return;
  depth--;
  void call('layer.lower', refocus ? {} : { refocus: false }).catch(() => {}).then(() => requestAnimationFrame(() => {
    if (depth === 0) { img?.remove(); img = undefined; } // a popup opened meanwhile keeps its snapshot
  }));
}

// ---- the popup stack ------------------------------------------------------------------------------------------------------------

/** `floating`: the popup hangs at no point of the page (the palette, the notification panel), so a redraw of the page leaves it open. */
export type Popup = { close(): void; floating?: boolean };
const stack: Popup[] = [];

/** Registers an open popup; Escape closes the topmost one. */
export function pushPopup(p: Popup): void { stack.push(p); }
export function dropPopup(p: Popup): void { const i = stack.indexOf(p); if (i >= 0) stack.splice(i, 1); }
export const topPopup = (): Popup | undefined => stack[stack.length - 1];

document.addEventListener('keydown', e => {
  const top = topPopup();
  if (e.key !== 'Escape' || !top) return;
  e.preventDefault();
  e.stopPropagation();
  top.close();
}, true);

/** Closes every open popup, topmost first: the page is about to show another view, which no popup may stay over. */
export function closeAllPopups(): void {
  for (const p of [...stack].reverse()) p.close();
}

/** Closes the popups anchored to the page (menus, hover cards), topmost first: the page is about to be drawn anew under them. */
export function closeAnchored(): void {
  for (const p of [...stack].reverse()) if (!p.floating) p.close();
}
