// ThemeInfo to the --ab-* variables of the board, one to one (the radius with its unit), plus the runtime --ab-pri-ink. Pure.
import type { ThemeInfo } from '@eve-cyno/plugin-api';

const HEX = /^#[0-9a-fA-F]{6}$/;
function luminance(hex: string): number {
  const ch = (i: number): number => { const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(0) + 0.7152 * ch(1) + 0.0722 * ch(2);
}
const contrast = (a: string, b: string): number => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };

/** The ink for text on the plugin colour: white or the page background, whichever contrasts more; null when a colour is not #rrggbb. */
function inkFor(own: string, background: string): string | null {
  if (!HEX.test(own) || !HEX.test(background)) return null;
  return contrast('#ffffff', own) >= contrast(background, own) ? '#ffffff' : background;
}

export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--ab-window': c.window, '--ab-bg': c.background, '--ab-surface': c.surface, '--ab-raised': c.raised, '--ab-line': c.line,
    '--ab-text': c.text, '--ab-text-muted': c.textMuted, '--ab-text-dim': c.textDim, '--ab-ok': c.ok, '--ab-warn': c.warn, '--ab-bad': c.bad, '--ab-own': c.own,
    '--ab-radius': `${t.radius}px`, '--ab-font-display': t.fonts.display, '--ab-font-body': t.fonts.body, '--ab-font-mono': t.fonts.mono,
    '--ab-pri-ink': inkFor(c.own, c.background) ?? 'var(--ab-bg)',
  };
}
