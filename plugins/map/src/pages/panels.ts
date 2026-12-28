// One side panel at a time (board 2): opening Layers, Route, Links or Characters closes the other three. A delegated listener on the tool bar, run after the button's own handler.
export function exclusiveTools(root: HTMLElement): void {
  const tools = root.querySelector<HTMLElement>('.map-tools');
  const sides = [...root.querySelectorAll<HTMLElement>('.map-side')];
  const q = (t: string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-t="${t}"]`);
  const panels: [string, HTMLElement | undefined | null][] = [['btn-layers', sides[0]], ['btn-route', sides[1]], ['btn-links', q('links-panel')], ['btn-chars', q('chars-panel')]];
  tools?.addEventListener('click', e => {
    const hit = (e.target as Element).closest?.('[data-t^="btn-"]');
    if (!hit || hit.getAttribute('aria-pressed') !== 'true') return;
    for (const [name, side] of panels) {
      if (hit.getAttribute('data-t') === name) continue;
      q(name)?.setAttribute('aria-pressed', 'false');
      if (side) side.hidden = true;
    }
  });
}
