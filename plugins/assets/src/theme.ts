// The host theme -> the --as-* tokens the board CSS reads (boards: "the plugin sets them on .as from eveCyno.theme"; 1:1 ThemeInfo, the radius with its unit).
// The host injects no CSS into a plugin page, so without this the page is unstyled. The tokens go on <html>: `.as` (every screen's root) and `body` inherit them.
//   startTheme(api, doc)   reads the host theme once, applies it and re-applies it on every change; a host with no `theme` (or one that fails) gets the dark set of the boards
//   applyTheme(doc, t)     the tokens, `color-scheme`, data-scheme and data-density on <html>, and data-scheme on the `.as` roots already in the page
//   motionOf(t)            the host's resolved motion level (ThemeInfo.motion, API 1.28.0) or null; data-motion goes on <html> and on every `.as` root (the CSS keys on `.as[data-motion]`; none: prefers-reduced-motion decides)
//   markRoot(doc, root)    data-scheme and data-motion on a new `.as` root (`.as[data-scheme="light"]` rules are scoped to the root element itself)
// data-density on <html> is what the list page mirrors onto its shell (list-page.ts `build`); the host sets the same attribute from the same theme.
import type { ThemeInfo, ThemeNamespace } from '@eve-cyno/plugin-api';

/** What the theme code touches of a document (the real one, or a stub in the tests). */
export interface ThemeDoc {
  documentElement: { style: { setProperty(name: string, value: string): void }; setAttribute(name: string, value: string): void; getAttribute(name: string): string | null; removeAttribute?(name: string): void };
  querySelectorAll?(selector: string): ArrayLike<{ setAttribute(name: string, value: string): void; removeAttribute?(name: string): void }>;
}

/** The dark theme of the boards (`[data-bd-theme="dark"]`): the look of a host that gives no theme. */
export const FALLBACK_THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full',
  colors: {
    window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9',
    ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff',
  },
  radius: 2,
  fonts: { display: '"Space Grotesk",system-ui,sans-serif', body: '"Space Grotesk",system-ui,sans-serif', mono: '"JetBrains Mono",ui-monospace,"SF Mono",Consolas,monospace' },
};

export type MotionLevel = 'full' | 'reduced' | 'off';
/** The resolved motion level of the host, or null for a missing or invalid value, and for the fallback (it is no answer of the host): the CSS then follows prefers-reduced-motion. */
export function motionOf(t: ThemeInfo): MotionLevel | null {
  if (t === FALLBACK_THEME) return null;
  const m: unknown = (t as ThemeInfo & { motion?: unknown }).motion;
  return m === 'full' || m === 'reduced' || m === 'off' ? m : null;
}

export function themeVars(t: ThemeInfo): Record<string, string> {
  const c = t.colors;
  return {
    '--as-window': c.window, '--as-bg': c.background, '--as-surface': c.surface, '--as-raised': c.raised, '--as-line': c.line,
    '--as-text': c.text, '--as-text-muted': c.textMuted, '--as-text-dim': c.textDim, '--as-ok': c.ok, '--as-warn': c.warn, '--as-bad': c.bad, '--as-own': c.own,
    '--as-radius': `${t.radius}px`, '--as-font-display': t.fonts.display, '--as-font-body': t.fonts.body, '--as-font-mono': t.fonts.mono,
  };
}

export function applyTheme(doc: ThemeDoc, t: ThemeInfo): void {
  const html = doc.documentElement;
  for (const [k, v] of Object.entries(themeVars(t))) html.style.setProperty(k, v);
  html.style.setProperty('color-scheme', t.scheme);
  html.setAttribute('data-scheme', t.scheme);
  html.setAttribute('data-density', t.density);
  const motion = motionOf(t);
  if (motion === null) html.removeAttribute?.('data-motion'); else html.setAttribute('data-motion', motion);
  for (const r of Array.from(doc.querySelectorAll?.('.as') ?? [])) {
    r.setAttribute('data-scheme', t.scheme);
    if (motion === null) r.removeAttribute?.('data-motion'); else r.setAttribute('data-motion', motion);
  }
}

/** A root built after the theme was applied: it gets the scheme `applyTheme` left on <html>. */
export function markRoot(doc: object, root: { setAttribute(name: string, value: string): void }): void {
  const html = (doc as Partial<ThemeDoc>).documentElement;
  const scheme = html?.getAttribute?.('data-scheme');
  if (scheme) root.setAttribute('data-scheme', scheme);
  const motion = html?.getAttribute?.('data-motion');
  if (motion) root.setAttribute('data-motion', motion);
}

/** Resolves once a theme is applied: the host's, or the fallback when the host has no theme namespace or fails to answer. Later changes apply by themselves. */
export async function startTheme(api: { theme?: ThemeNamespace }, doc: ThemeDoc): Promise<void> {
  const theme = api.theme;
  if (theme === undefined) { applyTheme(doc, FALLBACK_THEME); return; }
  let changed = false; // a change that arrives while `get` is pending is newer than its answer
  try { theme.onChanged((t) => { changed = true; applyTheme(doc, t); }); } catch { /* the host's answer below still applies */ }
  try { const t = await theme.get(); if (!changed) applyTheme(doc, t); } catch { if (!changed) applyTheme(doc, FALLBACK_THEME); }
}
