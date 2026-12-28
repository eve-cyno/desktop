// ThemeInfo -> the --in-* variables, 1:1 (the radius with its unit).
import type { ThemeInfo } from '@eve-cyno/plugin-api';

export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--in-window': c.window, '--in-bg': c.background, '--in-surface': c.surface, '--in-raised': c.raised, '--in-line': c.line,
    '--in-text': c.text, '--in-text-muted': c.textMuted, '--in-text-dim': c.textDim, '--in-ok': c.ok, '--in-warn': c.warn, '--in-bad': c.bad, '--in-own': c.own,
    '--in-radius': `${t.radius}px`, '--in-font-display': t.fonts.display, '--in-font-body': t.fonts.body, '--in-font-mono': t.fonts.mono,
  };
}

/** The motion level the page writes as `data-motion` on its root: `ThemeInfo.motion` (plugin API 1.28.0) when it is one of the three levels, otherwise null (the attribute is removed and the CSS follows `prefers-reduced-motion`). */
export type Level = 'full' | 'reduced' | 'off';
export function motionOf(t: ThemeInfo): Level | null {
  const v: unknown = t.motion;
  return v === 'full' || v === 'reduced' || v === 'off' ? v : null;
}

/** `data-motion` on the page root from the theme: set for a level, removed for null. */
export function applyMotion(root: { setAttribute(k: string, v: string): void; removeAttribute(k: string): void } | null, t: ThemeInfo): void {
  const level = motionOf(t);
  if (level === null) root?.removeAttribute('data-motion'); else root?.setAttribute('data-motion', level);
}
