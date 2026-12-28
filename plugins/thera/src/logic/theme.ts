// ThemeInfo -> the --th-* variables of the board, 1:1 (the radius with its unit), and data-motion on the root.
import type { ThemeInfo } from '@eve-cyno/plugin-api';

export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--th-window': c.window, '--th-bg': c.background, '--th-surface': c.surface, '--th-raised': c.raised, '--th-line': c.line,
    '--th-text': c.text, '--th-text-muted': c.textMuted, '--th-text-dim': c.textDim, '--th-ok': c.ok, '--th-warn': c.warn, '--th-bad': c.bad, '--th-own': c.own,
    '--th-radius': `${t.radius}px`, '--th-font-display': t.fonts.display, '--th-font-body': t.fonts.body, '--th-font-mono': t.fonts.mono,
  };
}

export type Level = 'full' | 'reduced' | 'off';
export function motionOf(t: ThemeInfo): Level | null {
  const v: unknown = t.motion;
  return v === 'full' || v === 'reduced' || v === 'off' ? v : null;
}

export function applyMotion(root: { setAttribute(k: string, v: string): void; removeAttribute(k: string): void } | null, t: ThemeInfo): void {
  const level = motionOf(t);
  if (level === null) root?.removeAttribute('data-motion'); else root?.setAttribute('data-motion', level);
}
