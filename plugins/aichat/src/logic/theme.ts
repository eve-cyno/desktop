// ThemeInfo -> the --ac-* variables, 1:1 (the radius with its unit), plus the runtime --ac-pri-ink: the text colour on the plugin's colour (primary button).
import type { ThemeInfo } from '@eve-cyno/plugin-api';

const HEX = /^#[0-9a-fA-F]{6}$/;
function luminance(hex: string): number {
  const ch = (i: number): number => { const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(0) + 0.7152 * ch(1) + 0.0722 * ch(2);
}
const contrast = (a: string, b: string): number => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

/** White or the page background, whichever contrasts more with `own`. null when a colour is not #rrggbb. */
export function inkFor(own: string, background: string): string | null {
  if (!HEX.test(own) || !HEX.test(background)) return null;
  return contrast('#ffffff', own) >= contrast(background, own) ? '#ffffff' : background;
}

export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--ac-window': c.window, '--ac-bg': c.background, '--ac-surface': c.surface, '--ac-raised': c.raised, '--ac-line': c.line,
    '--ac-text': c.text, '--ac-text-muted': c.textMuted, '--ac-text-dim': c.textDim, '--ac-ok': c.ok, '--ac-warn': c.warn, '--ac-bad': c.bad, '--ac-own': c.own,
    '--ac-radius': `${t.radius}px`, '--ac-font-display': t.fonts.display, '--ac-font-body': t.fonts.body, '--ac-font-mono': t.fonts.mono,
    '--ac-pri-ink': inkFor(c.own, c.background) ?? 'var(--ac-bg)',
  };
}

export type MotionLevel = 'full' | 'reduced' | 'off';
/**
 * The resolved motion level of the host (`ThemeInfo.motion`, plugin API 1.28.0), or null for a value that is none of the three
 * (the attribute is then removed and the CSS follows prefers-reduced-motion).
 */
export function motionOf(t: ThemeInfo): MotionLevel | null {
  const m: unknown = t.motion;
  return m === 'full' || m === 'reduced' || m === 'off' ? m : null;
}
