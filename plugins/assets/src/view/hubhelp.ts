// The source help of the hub line, ported from design/board-m4-prices-2026-11-14.html: a popover opened from the link `About these prices`,
//   div.as-menu.as-hlp[role=dialog aria-label="About these prices"] > p.as-menu-hint "Hub prices come from data.eve-cyno.dev as one table ..."
// It is a child of the shell root (the `.as` box is the positioning context of the board's rule). Esc, a press outside and Tab close it; the focus goes back to the link
// (the status area is drawn again now and then, so the page tells where the link is now).
import { el, dismissOnLeave, type DocLike } from './dom.js';
import { S50 } from '../strings.js';

export interface HubHelpOpts {
  /** The shell's `.as` root: the popover becomes its child. */
  host: any;
  /** Put the popover before this child (the live region, so it stays last). */
  before?: any;
  /** The link that opened it (its own click toggles); the page may redraw it, `link()` answers with the live one. */
  anchor: any;
  link(): any | null;
  onClose?(): void;
  /** The popover's name and text; the hub line's source help when absent. The outbid help passes its own. */
  label?: string;
  text?: string;
}
export interface HubHelp { root: any; isOpen: boolean; close(focus?: boolean): void }

export function openHubHelp<D extends DocLike>(doc: D, o: HubHelpOpts): HubHelp {
  const root = el(doc, 'div', { class: 'as-menu as-hlp', role: 'dialog', 'aria-label': o.label ?? S50.about }, [el(doc, 'p', { class: 'as-menu-hint' }, [o.text ?? S50.help])]);
  const api: HubHelp = { root, isOpen: true, close };
  const d = doc as any;
  const onKey = (e: any): void => { if (e.key === 'Escape' && api.isOpen) { e.preventDefault?.(); e.stopPropagation?.(); close(true); } };
  d.addEventListener?.('keydown', onKey, true);
  const stop = dismissOnLeave(doc, root, [o.anchor], () => api.isOpen, (focus) => close(focus));
  o.host.insertBefore(root, o.before ?? null);
  function close(focus = true): void {
    if (!api.isOpen) return;
    api.isOpen = false;
    stop();
    d.removeEventListener?.('keydown', onKey, true);
    root.remove();
    if (focus) o.link()?.focus?.();
    o.onClose?.();
  }
  return api;
}
