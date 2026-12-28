// The host ThemeInfo -> the --fm-* custom properties of the boards, 1:1 (the radius with its unit), on the document element; data-scheme and data-density
// on the root (.fm). The derived tokens (--fm-ok-ink, --fm-pri-ink, tier colours) come from the core CSS group per scheme, not from here.
import type { ThemeInfo } from '@eve-cyno/plugin-api';

export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--fm-window': c.window, '--fm-bg': c.background, '--fm-surface': c.surface, '--fm-raised': c.raised, '--fm-line': c.line,
    '--fm-text': c.text, '--fm-text-muted': c.textMuted, '--fm-text-dim': c.textDim, '--fm-ok': c.ok, '--fm-warn': c.warn, '--fm-bad': c.bad, '--fm-own': c.own,
    '--fm-radius': `${t.radius}px`, '--fm-font-display': t.fonts.display, '--fm-font-body': t.fonts.body, '--fm-font-mono': t.fonts.mono,
  };
}

export type MotionLevel = 'full' | 'reduced' | 'off';
/** The resolved motion level of the host (ThemeInfo.motion, plugin API 1.28.0), or null when the host sends none or anything else: the attribute is then removed and the CSS follows prefers-reduced-motion. */
export function motionOf(t: ThemeInfo): MotionLevel | null {
  const m = (t as ThemeInfo & { motion?: unknown }).motion;
  return m === 'full' || m === 'reduced' || m === 'off' ? m : null;
}

/** The level the root carries now (applyTheme wrote it from ThemeInfo.motion), null when it has none. */
export function motionLevelOf(root: HTMLElement): MotionLevel | null {
  const m = root.getAttribute('data-motion');
  return m === 'full' || m === 'reduced' || m === 'off' ? m : null;
}

/** Writes the theme: variables and color-scheme on the document element (the page background behind the root reads them too), scheme and density on the root. */
export function applyTheme(doc: Document, root: HTMLElement, t: ThemeInfo): void {
  const style = doc.documentElement.style;
  for (const [k, v] of Object.entries(themeVars(t))) style.setProperty(k, v);
  style.setProperty('color-scheme', t.scheme);
  root.setAttribute('data-scheme', t.scheme === 'light' ? 'light' : 'dark');
  root.setAttribute('data-density', t.density === 'compact' ? 'compact' : 'normal');
  const motion = motionOf(t);
  if (motion === null) root.removeAttribute('data-motion'); else root.setAttribute('data-motion', motion);
}
