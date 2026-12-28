// The host theme -> the --in-* variables the plugin CSS reads (design boards: "1:1 with ThemeInfo, set on :root from eveCyno.theme;
// the plugin sets data-scheme="dark|light" on .in"). The host injects no CSS into a plugin page, so without this the page is unstyled.
//   themeVars(t)      the sixteen variables of a ThemeInfo (the radius with its unit)
//   applyTheme(t, to) variables on `to.html` (:root), data-scheme on `to.root` (.in)
//   startTheme(api, to) reads the host theme, applies it, re-applies on every change; a host with no `theme` (or a failing one) gets the
//                     dark set of the boards ([data-bd-theme="dark"]); it never throws.
import type { ThemeInfo, ThemeNamespace } from '@eve-cyno/plugin-api';

/** What the theme code touches: the :root style (variables) and the `.in` root (data-scheme). Tests pass stubs. */
export interface ThemeTarget {
  html: { style: { setProperty(name: string, value: string): void } };
  root: { setAttribute(name: string, value: string): void; removeAttribute(name: string): void };
}

/** The dark theme of the boards (`[data-bd-theme="dark"]`): the look of a host that gives no theme. */
export const FALLBACK_THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full',
  colors: {
    window: '#080b11', background: '#0b0f17', surface: '#121a28', raised: '#1b2638', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9',
    ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff',
  },
  radius: 2,
  fonts: { display: '"Space Grotesk",system-ui,sans-serif', body: '"Space Grotesk",system-ui,sans-serif', mono: '"JetBrains Mono",ui-monospace,monospace' },
};

export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--in-window': c.window, '--in-bg': c.background, '--in-surface': c.surface, '--in-raised': c.raised, '--in-line': c.line,
    '--in-text': c.text, '--in-text-muted': c.textMuted, '--in-text-dim': c.textDim, '--in-ok': c.ok, '--in-warn': c.warn, '--in-bad': c.bad, '--in-own': c.own,
    '--in-radius': `${t.radius}px`, '--in-font-display': t.fonts.display, '--in-font-body': t.fonts.body, '--in-font-mono': t.fonts.mono,
  };
}

export function applyTheme(t: ThemeInfo, to: ThemeTarget): void {
  for (const [k, v] of Object.entries(themeVars(t))) to.html.style.setProperty(k, v);
  to.html.style.setProperty('color-scheme', t.scheme);
  to.root.setAttribute('data-scheme', t.scheme === 'light' ? 'light' : 'dark');
  // The light themes that draw "bad" in Latte peach (#fe640b) read badly as text; the board's hook darkens the bad ink for them.
  if (t.scheme === 'light' && t.colors.bad.toLowerCase() === '#fe640b') to.root.setAttribute('data-bad-ink', 'peach');
  else to.root.removeAttribute('data-bad-ink');
}

/** Resolves once a theme is applied: the host's, or the fallback. Later changes apply by themselves. */
export async function startTheme(api: { theme?: ThemeNamespace }, to: ThemeTarget): Promise<void> {
  const theme = api.theme;
  if (theme === undefined) { applyTheme(FALLBACK_THEME, to); return; }
  let changed = false; // a change that arrives while `get` is pending is newer than its answer
  try { theme.onChanged((t) => { changed = true; applyTheme(t, to); }); } catch { /* the answer below still applies */ }
  try { const t = await theme.get(); if (!changed) applyTheme(t, to); } catch { if (!changed) applyTheme(FALLBACK_THEME, to); }
}
