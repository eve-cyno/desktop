// Plugin appearance from the manifest: a palette class from `color` (nearest by RGB distance) or from the id, and
// an icon from a fixed set. Pure (no Electron).
/** The `--c-pal-*` role a palette class stands for (the eighth slot, rose, has no class). */
export type PaletteSlot = 'blue' | 'orange' | 'green' | 'magenta' | 'lime' | 'violet' | 'gold';
export const PALETTE: readonly { cls: string; hex: string; slot: PaletteSlot }[] = [
  { cls: 'c-intel', hex: '#ff8c3d', slot: 'orange' }, { cls: 'c-fleets', hex: '#7d8bff', slot: 'blue' }, { cls: 'c-abyss', hex: '#5fd0a8', slot: 'green' },
  { cls: 'c-multi', hex: '#b6d957', slot: 'lime' }, { cls: 'c-jf', hex: '#e07ad0', slot: 'magenta' }, { cls: 'c-ai', hex: '#bc98f9', slot: 'violet' }, { cls: 'c-fit', hex: '#cbb94c', slot: 'gold' },
];
/** The icon names: `plugin` is the generic fallback. The manifest pattern `^[a-z]{1,24}$` lets any lower-case word through; this list decides what is drawn. */
export const ICONS = [
  'radar', 'flag', 'vortex', 'grid', 'truck', 'spark', 'cpu', 'rocket', 'wrench', 'chart', 'coin', 'map', 'crosshair', 'book', 'clock', 'box',
  'satellite', 'asteroid', 'planet', 'factory', 'compass', 'plugin',
] as const;
export type Icon = typeof ICONS[number];

const HEX = /^#[0-9a-fA-F]{6}$/;
const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** FNV-1a, 32 bits, over the UTF-8 bytes. */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (const b of Buffer.from(s, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** The palette class of a plugin: the nearest palette colour to `color`, else FNV-1a-32(id) mod 7 (ties go to the first). */
export function paletteClass(m: { id: string; color?: string }): string {
  if (m.color !== undefined && HEX.test(m.color)) {
    const c = rgb(m.color);
    let best = 0, bestD = Infinity;
    PALETTE.forEach((p, i) => {
      const q = rgb(p.hex);
      const d = (c[0] - q[0]) ** 2 + (c[1] - q[1]) ** 2 + (c[2] - q[2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    });
    return PALETTE[best].cls;
  }
  return PALETTE[fnv1a32(m.id) % PALETTE.length].cls;
}

/** The icon of a plugin; an unknown or missing name (`layers`, a host icon, included) is `plugin`. */
export function iconFor(m: { icon?: string }): Icon {
  return (ICONS as readonly string[]).includes(m.icon ?? '') ? m.icon as Icon : 'plugin';
}
