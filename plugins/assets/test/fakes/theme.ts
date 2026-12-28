import type { ThemeInfo, ThemeNamespace } from '@eve-cyno/plugin-api';
import type { ThemeDoc } from '../../src/theme.js';

const FONTS = { display: '"Figtree",system-ui,sans-serif', body: '"Figtree",system-ui,sans-serif', mono: '"JetBrains Mono",ui-monospace,monospace' };

/** A dark host theme as `eveCyno.theme.get()` answers it (opaque #rrggbb, radius in px, resolved font stacks). Not the plugin's fallback: other colours, so a test sees whose it is. */
export const HOST_DARK: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'dark', density: 'normal', motion: 'full',
  colors: { window: '#0a0c10', background: '#10131a', surface: '#161a23', raised: '#1e2430', line: '#303a4c', text: '#e1e7f0', textMuted: '#93a0b6', textDim: '#7a879c', ok: '#5fd16b', warn: '#f0b050', bad: '#f0606e', own: '#8d7dff' },
  radius: 4, fonts: FONTS,
};

/** The host theme of the headless harness: the dark set of the boards, as a host would give it (the harness injects no CSS; the page must style itself from this). */
export const BOARD_DARK: ThemeInfo = {
  ...HOST_DARK,
  colors: { window: '#030507', background: '#06080c', surface: '#0b0f17', raised: '#121a28', line: '#2a3a55', text: '#e8eef7', textMuted: '#8595b0', textDim: '#7e8da9', ok: '#6ed878', warn: '#ffb84d', bad: '#ff5b6a', own: '#7d8bff' },
  radius: 2, fonts: { display: 'system-ui,sans-serif', body: 'system-ui,sans-serif', mono: 'ui-monospace,monospace' },
};

/** A light host theme, compact. */
export const HOST_LIGHT: ThemeInfo = {
  id: 'pkg:dev.example/paper', name: 'Paper', scheme: 'light', density: 'compact', motion: 'full',
  colors: { window: '#dce0e8', background: '#eff1f5', surface: '#e6e9ef', raised: '#ccd0da', line: '#acb0be', text: '#4c4f69', textMuted: '#5c5f77', textDim: '#6c6f85', ok: '#40a02b', warn: '#df8e1d', bad: '#d20f39', own: '#1e66f5' },
  radius: 6, fonts: FONTS,
};

/** The host's `theme` namespace: `get` answers the current theme, `set` is the user switching theme (every handler runs). `fail`: `get` rejects. */
export class FakeTheme implements ThemeNamespace {
  private handlers: ((t: ThemeInfo) => void)[] = [];
  fail = false;
  constructor(public current: ThemeInfo = HOST_DARK) {}
  async get(): Promise<ThemeInfo> { if (this.fail) throw new Error('theme: unavailable'); return this.current; }
  onChanged(h: (t: ThemeInfo) => void): void { this.handlers.push(h); }
  set(t: ThemeInfo): void { this.current = t; for (const h of this.handlers) h(t); }
}

export type FakeRoot = { attrs: Map<string, string>; setAttribute(k: string, v: string): void };
/** A document stub for the theme code: <html> with a style and attributes, and the `.as` roots `querySelectorAll('.as')` finds. */
export interface FakeThemeDoc extends ThemeDoc {
  props: Map<string, string>;
  attrs: Map<string, string>;
  roots: FakeRoot[];
  addRoot(): FakeRoot;
}
export function fakeThemeDoc(): FakeThemeDoc {
  const props = new Map<string, string>(), attrs = new Map<string, string>(), roots: FakeRoot[] = [];
  return {
    props, attrs, roots,
    documentElement: { style: { setProperty: (k, v) => { props.set(k, v); } }, setAttribute: (k, v) => { attrs.set(k, v); }, getAttribute: (k) => attrs.get(k) ?? null },
    querySelectorAll: (sel) => (sel === '.as' ? roots : []),
    addRoot() { const r = mkRoot(); roots.push(r); return r; },
  };
}
/** A bare `.as` root: only its attributes. */
export function mkRoot(): FakeRoot { const a = new Map<string, string>(); return { attrs: a, setAttribute: (k, v) => { a.set(k, v); } }; }
