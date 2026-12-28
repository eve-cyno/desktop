// ThemeInfo to the --mo-* variables of the board, one to one (the radius with its unit), plus the runtime --mo-pri-ink. Pure.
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
    '--mo-window': c.window, '--mo-bg': c.background, '--mo-surface': c.surface, '--mo-raised': c.raised, '--mo-line': c.line,
    '--mo-text': c.text, '--mo-text-muted': c.textMuted, '--mo-text-dim': c.textDim, '--mo-ok': c.ok, '--mo-warn': c.warn, '--mo-bad': c.bad, '--mo-own': c.own,
    '--mo-radius': `${t.radius}px`, '--mo-font-display': t.fonts.display, '--mo-font-body': t.fonts.body, '--mo-font-mono': t.fonts.mono,
    '--mo-pri-ink': inkFor(c.own, c.background) ?? 'var(--mo-bg)',
  };
}
