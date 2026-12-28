// Why a plugin view is invisible (pure). A view can be hidden for several reasons at once (a host layer per window, a manual hide);
// it is visible only when none is left, so one popup closing never shows a view another popup still hides.
export class HideReasons {
  private readonly map = new Map<string, Set<string>>();

  add(id: string, reason: string): void {
    let s = this.map.get(id);
    if (!s) { s = new Set(); this.map.set(id, s); }
    s.add(reason);
  }

  remove(id: string, reason: string): void {
    const s = this.map.get(id);
    if (!s) return;
    s.delete(reason);
    if (s.size === 0) this.map.delete(id);
  }

  hidden(id: string): boolean { return (this.map.get(id)?.size ?? 0) > 0; }

  /** Hidden, and only by host layers (`layer:<window>`): the user is still looking at it. */
  onlyLayers(id: string): boolean {
    const s = this.map.get(id);
    return !!s && s.size > 0 && [...s].every(r => r.startsWith('layer:'));
  }
}
