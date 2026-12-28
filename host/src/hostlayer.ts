// The host layer: a host popup (menu, badge list, palette, dialog) can never sit under a plugin view, because the view is a
// sibling above the host page. So before a popup opens the page shows a snapshot of the view inside its slot and the live view is hidden;
// the last popup to close shows it again. Popups are counted per window. A hidden view is "layered": invisible (reason `layer:<window>`), but still the plugin the
// user is looking at, so idle and memory suspension skip it.
import type { WindowId } from '../shared/hostui';
import type { PluginHost } from './plugins';
import type { HostUiServer } from './hostui/server';

export type HostLayerDeps = {
  host: Pick<PluginHost, 'isViewShown' | 'capture' | 'hideView' | 'unhideView'>;
  /** The plugin whose view the window currently shows in its slot (null: none). */
  shownIn: (win: WindowId) => string | null;
};

export class HostLayer {
  private readonly refs = new Map<WindowId, number>();
  private readonly candidate = new Map<WindowId, string>();         // the plugin shown when the layer rose: the one the snapshot shows
  private readonly hiding = new Map<WindowId, Set<string>>();       // the views this layer hides in the window (reason `layer:<window>`)
  private readonly snap = new Map<WindowId, Promise<string | null>>(); // the first raise's snapshot, shared by the nested raises

  constructor(private readonly d: HostLayerDeps) {}

  private reason = (win: WindowId): string => `layer:${win}`;

  private hideOne(win: WindowId, id: string): void {
    let set = this.hiding.get(win);
    if (!set) { set = new Set(); this.hiding.set(win, set); }
    set.add(id);
    this.d.host.hideView(id, this.reason(win));
  }

  /** Counts a popup in. The first one captures the shown view; nested ones get the same snapshot. */
  async raise(win: WindowId): Promise<{ snapshot: string | null }> {
    const n = (this.refs.get(win) ?? 0) + 1;
    this.refs.set(win, n);
    if (n > 1) return { snapshot: (await this.snap.get(win)) ?? null };
    const id = this.d.shownIn(win);
    if (id === null || !this.d.host.isViewShown(id)) {
      this.snap.set(win, Promise.resolve(null));
      return { snapshot: null };
    }
    this.candidate.set(win, id);
    const shot = this.d.host.capture(id);
    this.snap.set(win, shot);
    return { snapshot: await shot };
  }

  /** The page has painted the snapshot: hides the live view. */
  hide(win: WindowId): void {
    if ((this.refs.get(win) ?? 0) === 0) return;
    const id = this.candidate.get(win);
    if (id !== undefined) this.hideOne(win, id);
  }

  /** The window's slot now shows `id` (a view newly reported or re-placed): under a raised layer it comes up hidden, never over the popup. */
  onSlot(win: WindowId, id: string): void {
    if ((this.refs.get(win) ?? 0) > 0) this.hideOne(win, id);
  }

  /** Counts a popup out; the last one shows the window's current view again. */
  lower(win: WindowId): void {
    const n = (this.refs.get(win) ?? 0) - 1;
    if (n > 0) { this.refs.set(win, n); return; }
    this.reset(win);
  }

  /** Forgets the window's popups (it closed, or its page reloaded) and removes this layer's reason from every view it hid, and from the window's current plugin. */
  reset(win: WindowId): void {
    this.refs.delete(win);
    this.snap.delete(win);
    this.candidate.delete(win);
    const ids = new Set(this.hiding.get(win) ?? []);
    this.hiding.delete(win);
    const cur = this.d.shownIn(win);
    if (cur !== null) ids.add(cur);
    for (const id of ids) this.d.host.unhideView(id, this.reason(win));
  }

  /** Whether a popup is open over the window. */
  isRaised(win: WindowId): boolean { return (this.refs.get(win) ?? 0) > 0; }
}

/** Registers `layer.raise`, `layer.hide` and `layer.lower`; the window is the sender's. `focusHost` gives the host page keyboard focus once a popup is up. */
export function registerLayer(
  server: HostUiServer, layer: HostLayer, focusHost: (win: WindowId) => void = () => {}, afterLastLower: (win: WindowId, refocus: boolean) => void = () => {},
  /** Called before the first popup of a window is counted in: the caller notes who has the keyboard (hiding a view drops its focus; the last lower gives it back). */
  beforeFirstRaise: (win: WindowId) => void = () => {},
): void {
  server.register('layer.raise', (_p, from) => { if (!layer.isRaised(from)) beforeFirstRaise(from); return layer.raise(from); });
  // `focus: false`: a popup nobody asked for (the hover card) must not take the keyboard from the plugin view the user is typing in.
  server.register('layer.hide', (p, from) => { layer.hide(from); if (!(typeof p === 'object' && p !== null && (p as { focus?: unknown }).focus === false)) focusHost(from); });
  server.register('layer.lower', (p, from) => {
    const refocus = !(typeof p === 'object' && p !== null && (p as { refocus?: unknown }).refocus === false);
    layer.lower(from);
    if (!layer.isRaised(from)) afterLastLower(from, refocus);
  });
}
