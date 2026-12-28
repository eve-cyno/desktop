// The generated theme stylesheet and the attributes that select a theme on a host page. Pure, no Electron.
// Everything written here is a validated id or a validated value (roles.ts, package.ts); no text of a package is copied
// through. The selectors and declarations match fixed patterns, which the selftest pins (CSS-no-injection).
import { ROLE_KEYS } from './roles';
import type { FontKey, FontRole } from './roles';
import type { ResolvedTheme } from './package';

const HEADER = '/* EVE-Cyno themes: generated from validated theme packages */';

/** The CSS custom property a font key stands for. Mono's system default is the monospace stack. */
const fontVar = (key: FontKey, role: FontRole): string =>
  key === 'system' ? (role === 'mono' ? 'var(--font-system-mono)' : 'var(--font-system)') : `var(--font-${key})`;

/** The only selector and declaration shapes the sheet may hold (CSS-no-injection pins the same patterns). */
const SELECTOR = /^\[data-theme="pkg:[a-z0-9.-]+\/[a-z0-9-]+"\](\[data-accent="[a-z0-9-]+"\])?$/;
/** A variant reached below its theme's scope root, never through another theme's scope: `@scope ([data-theme="P"]) to ([data-theme])`. */
const SCOPE_HEAD = /^@scope \(\[data-theme="pkg:[a-z0-9.-]+\/[a-z0-9-]+"\]\) to \(\[data-theme\]\) \{$/;
const SCOPE_INNER = /^\[data-accent="[a-z0-9-]+"\]$/;
const DECLARATION = /^(--[a-z0-9-]+|color-scheme): (#[0-9a-f]{6}([0-9a-f]{2})?|\d{1,3}%|\d{1,2}px|var\(--font-[a-z-]+\)|dark|light)$/;

const packageOf = (key: string): string => key.slice(4, key.indexOf('/'));

/** One stylesheet for the themes of every active package: a block per theme, then a block per accepted variant. */
export function themesCss(themes: ResolvedTheme[]): string {
  // Ordered by package id, then by the order the package declares its themes (Array.sort is stable).
  const ordered = [...themes].sort((a, b) => { const pa = packageOf(a.key), pb = packageOf(b.key); return pa < pb ? -1 : pa > pb ? 1 : 0; });
  const out: string[] = [HEADER];
  for (const t of ordered) {
    const lines: string[] = [];
    const v = t.values;
    const decl = [`--scheme: ${v.scheme}`, `color-scheme: ${v.scheme}`, ...ROLE_KEYS.map(k => `${k}: ${v.roles[k]}`), `--k-glow: ${v.glow}%`,
      `--f-display-theme: ${fontVar(v.fonts.display, 'display')}`, `--f-body-theme: ${fontVar(v.fonts.body, 'body')}`, `--f-mono-theme: ${fontVar(v.fonts.mono, 'mono')}`,
      `--radius: ${v.radius.base}px`, `--radius-sm: ${v.radius.sm}px`, `--radius-md: ${v.radius.md}px`, `--radius-lg: ${v.radius.lg}px`];
    // `scope` marks a rule written inside `@scope ([data-theme="key"]) to ([data-theme])`: a nested scope of another theme (and
    // everything below it) is outside, so the outer theme's variant values never reach it, whatever the sheet order.
    const rules: { sel: string[]; decl: string[]; scope?: string }[] = [{ sel: [`[data-theme="${t.key}"]`], decl }];
    // A variant block sets every key that any variant of the theme touches, so a swatch or a nested scope never keeps another variant's slot.
    const glowMoves = t.variants.some(x => x.values.glow !== v.glow);
    for (const x of t.variants) {
      const d = t.touched.map(k => `${k}: ${x.values.roles[k]}`);
      if (glowMoves) d.push(`--k-glow: ${x.values.glow}%`);
      if (d.length === 0) continue;
      rules.push({ sel: [`[data-theme="${t.key}"][data-accent="${x.id}"]`], decl: d });
      rules.push({ sel: [`[data-accent="${x.id}"]`], decl: d, scope: `@scope ([data-theme="${t.key}"]) to ([data-theme]) {` });
    }
    // Nothing reaches the sheet that does not match the fixed patterns, whoever built the theme: a theme with any odd part is dropped whole.
    if (!rules.every(r => (r.scope === undefined ? r.sel.every(x => SELECTOR.test(x)) : SCOPE_HEAD.test(r.scope) && r.sel.every(x => SCOPE_INNER.test(x))) && r.decl.every(x => DECLARATION.test(x)))) continue;
    for (const r of rules) {
      const line = `${r.sel.join(', ')} { ${r.decl.join('; ')}; }`;
      if (r.scope === undefined) lines.push(line); else lines.push(r.scope, line, '}');
    }
    out.push(...lines);
  }
  return out.join('\n') + '\n';
}

/** What the user's appearance state puts on `<html>`: the seven managed attributes, in this order, only those that apply (`data-motion` is always there). */
export function attrsFor(e: { key: string; accent: string | null; density: 'normal' | 'compact'; motion: 'full' | 'reduced' | 'off'; userFonts: Record<FontRole, FontKey | null> }): Record<string, string> {
  const a: Record<string, string> = { 'data-theme': e.key };
  if (e.accent !== null) a['data-accent'] = e.accent;
  a['data-density'] = e.density;
  a['data-motion'] = e.motion;
  for (const r of ['display', 'body', 'mono'] as const) { const f = e.userFonts[r]; if (f !== null) a[`data-font-${r}`] = f; }
  return a;
}
