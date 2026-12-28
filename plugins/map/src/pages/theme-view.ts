// The host theme as the design's --map-* variables (board header: "set on :root from eveCyno.theme"). Glue only.
import type { ThemeInfo } from '@eve-cyno/plugin-api';

/** The dark theme of the board, used when the host answers no theme (a bare page, a test host without an appearance service). */
export const FALLBACK_THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', radius: 2,
  colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9',
    ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  fonts: { display: 'system-ui, sans-serif', body: 'system-ui, sans-serif', mono: 'ui-monospace, Consolas, monospace' },
  motion: 'full',
};

export function applyTheme(doc: Document, mapRoot: HTMLElement, t: ThemeInfo): void {
  const s = doc.documentElement.style, c = t.colors;
  const set: Record<string, string> = {
    '--map-window': c.window, '--map-bg': c.background, '--map-surface': c.surface, '--map-raised': c.raised, '--map-line': c.line,
    '--map-text': c.text, '--map-text-muted': c.textMuted, '--map-text-dim': c.textDim, '--map-ok': c.ok, '--map-warn': c.warn, '--map-bad': c.bad, '--map-own': c.own,
    '--map-radius': `${t.radius}px`, '--map-font-display': t.fonts.display, '--map-font-body': t.fonts.body, '--map-font-mono': t.fonts.mono,
  };
  for (const [k, v] of Object.entries(set)) s.setProperty(k, v);
  s.colorScheme = t.scheme;
  mapRoot.setAttribute('data-scheme', t.scheme);
}

/**
 * Applies the host theme. The page waits `ms` for `theme.get` (the app's start must not hang on a slow appearance service); after that the fallback is applied and
 * the answer, if it comes later, is applied when it arrives unless `superseded()` says a newer theme (theme.changed) has been applied since. Resolves once the first theme (real or fallback) is on.
 */
export function loadTheme(get: (() => Promise<ThemeInfo>) | undefined, apply: (t: ThemeInfo) => void, ms: number,
  schedule: (fn: () => void, ms: number) => unknown = setTimeout, superseded: () => boolean = () => false): Promise<void> {
  if (!get) { apply(FALLBACK_THEME); return Promise.resolve(); }
  return new Promise<void>(resolve => {
    let settled = false;
    const first = (t: ThemeInfo): void => { settled = true; if (!superseded()) apply(t); resolve(); };   // a theme.changed that already arrived is newer than anything this function holds, the fallback included
    schedule(() => { if (!settled) first(FALLBACK_THEME); }, ms);
    get().then(t => { if (!settled) first(t); else if (!superseded()) apply(t); }, () => { if (!settled) first(FALLBACK_THEME); });
  });
}

export type MotionLevel = 'full' | 'reduced' | 'off';
/**
 * The resolved motion level of the host (`ThemeInfo.motion`, plugin API 1.28.0), or null for a missing or invalid value; then the page follows prefers-reduced-motion.
 * The fallback theme is no answer of the host (its `motion` only fills the type): until a real theme arrives the map does not animate ('off').
 */
export function motionOf(t: ThemeInfo): MotionLevel | null {
  if (t === FALLBACK_THEME) return 'off';
  const m: unknown = t.motion;
  return m === 'full' || m === 'reduced' || m === 'off' ? m : null;
}
