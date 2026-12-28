// Generates host/themes/dev.evecyno.theme.catppuccin/theme.json (checked in) from the official Catppuccin palette v1.8.0
// (github.com/catppuccin/palette) and the role mapping of the design's package sample. Run `npm run build:themes`.
// The script lives outside the package folder on purpose: a theme package is values only (theme.json and LICENSE).
// `--stdout` prints the JSON instead of writing it (the selftest compares the two).
import { realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PALETTES = {
  latte: {
    rosewater: '#dc8a78', flamingo: '#dd7878', pink: '#ea76cb', mauve: '#8839ef', red: '#d20f39', maroon: '#e64553', peach: '#fe640b', yellow: '#df8e1d',
    green: '#40a02b', teal: '#179299', sky: '#04a5e5', sapphire: '#209fb5', blue: '#1e66f5', lavender: '#7287fd',
    text: '#4c4f69', subtext1: '#5c5f77', subtext0: '#6c6f85', overlay2: '#7c7f93', overlay1: '#8c8fa1', overlay0: '#9ca0b0',
    surface2: '#acb0be', surface1: '#bcc0cc', surface0: '#ccd0da', base: '#eff1f5', mantle: '#e6e9ef', crust: '#dce0e8',
  },
  frappe: {
    rosewater: '#f2d5cf', flamingo: '#eebebe', pink: '#f4b8e4', mauve: '#ca9ee6', red: '#e78284', maroon: '#ea999c', peach: '#ef9f76', yellow: '#e5c890',
    green: '#a6d189', teal: '#81c8be', sky: '#99d1db', sapphire: '#85c1dc', blue: '#8caaee', lavender: '#babbf1',
    text: '#c6d0f5', subtext1: '#b5bfe2', subtext0: '#a5adce', overlay2: '#949cbb', overlay1: '#838ba7', overlay0: '#737994',
    surface2: '#626880', surface1: '#51576d', surface0: '#414559', base: '#303446', mantle: '#292c3c', crust: '#232634',
  },
  macchiato: {
    rosewater: '#f4dbd6', flamingo: '#f0c6c6', pink: '#f5bde6', mauve: '#c6a0f6', red: '#ed8796', maroon: '#ee99a0', peach: '#f5a97f', yellow: '#eed49f',
    green: '#a6da95', teal: '#8bd5ca', sky: '#91d7e3', sapphire: '#7dc4e4', blue: '#8aadf4', lavender: '#b7bdf8',
    text: '#cad3f5', subtext1: '#b8c0e0', subtext0: '#a5adcb', overlay2: '#939ab7', overlay1: '#8087a2', overlay0: '#6e738d',
    surface2: '#5b6078', surface1: '#494d64', surface0: '#363a4f', base: '#24273a', mantle: '#1e2030', crust: '#181926',
  },
  mocha: {
    rosewater: '#f5e0dc', flamingo: '#f2cdcd', pink: '#f5c2e7', mauve: '#cba6f7', red: '#f38ba8', maroon: '#eba0ac', peach: '#fab387', yellow: '#f9e2af',
    green: '#a6e3a1', teal: '#94e2d5', sky: '#89dceb', sapphire: '#74c7ec', blue: '#89b4fa', lavender: '#b4befe',
    text: '#cdd6f4', subtext1: '#bac2de', subtext0: '#a6adc8', overlay2: '#9399b2', overlay1: '#7f849c', overlay0: '#6c7086',
    surface2: '#585b70', surface1: '#45475a', surface0: '#313244', base: '#1e1e2e', mantle: '#181825', crust: '#11111b',
  },
};
const NAMES = { latte: 'Latte', frappe: 'Frappé', macchiato: 'Macchiato', mocha: 'Mocha' };
const ACCENTS = ['rosewater', 'flamingo', 'pink', 'mauve', 'red', 'maroon', 'peach', 'yellow', 'green', 'teal', 'sky', 'sapphire', 'blue', 'lavender'];

/** `color-mix(in srgb, X p%, transparent)` as `#rrggbbaa`: alpha = round(p * 255 / 100). */
const mixed = (hex, pct) => hex + Math.round((pct * 255) / 100).toString(16).padStart(2, '0');

/** The shared role mapping, in the role table's order. */
function sharedRoles(c) {
  return {
    '--c-void': c.base, '--c-void-2': c.mantle, '--c-nebula': c.surface0, '--c-nebula-2': c.surface1, '--c-line': c.surface1, '--c-line-soft': c.surface0,
    '--c-fg': c.text, '--c-fg-muted': c.subtext0, '--c-fg-dim': c.overlay1,
    '--c-ice': c.sky, '--c-ice-2': c.sapphire,
    '--c-red': c.peach, '--c-red-2': c.yellow, '--c-red-glow': mixed(c.peach, 55),
    '--c-blue': c.blue, '--c-blue-2': c.lavender, '--c-blue-glow': mixed(c.blue, 55),
    '--c-green': c.teal, '--c-green-glow': mixed(c.teal, 50),
    '--c-white-hot': c.rosewater, '--c-ok': c.green, '--c-warn': c.yellow, '--c-bad': c.red, '--c-focus': c.lavender,
    '--c-window': c.crust, '--c-frame': c.mantle, '--c-map': c.crust, '--c-stripe-a': c.crust, '--c-stripe-b': c.mantle,
    '--c-glass': mixed(c.mantle, 78), '--c-glass-head': mixed(c.mantle, 80), '--c-glass-panel': mixed(c.mantle, 70), '--c-glass-chip': mixed(c.surface0, 60),
    '--c-well': mixed(c.crust, 60), '--c-well-soft': mixed(c.crust, 40), '--c-scrim': mixed(c.crust, 74), '--c-scrim-strong': mixed(c.crust, 82),
    '--c-scrim-soft': mixed(c.crust, 55), '--c-shadow': mixed(c.crust, 70),
    '--c-pal-blue': c.blue, '--c-pal-orange': c.peach, '--c-pal-green': c.teal, '--c-pal-magenta': c.pink, '--c-pal-lime': c.green, '--c-pal-violet': c.mauve,
    '--c-pal-rose': c.maroon, '--c-pal-gold': c.yellow,
    '--k-glow': 30,
  };
}

/**
 * Latte's muted text (contrast, 2026-11-09): subtext1 (#5c5f77) is 4.05:1 on surface0 and 3.4:1 on surface1, and dim text takes subtext1 now, so muted text goes one step darker
 * than the palette has: OKLCH lightness .46 (subtext1 is .49), hue and chroma of subtext1. 4.5:1 or more on every ground muted text sits on (4.65 on surface0). The Artifact
 * sample (catppuccin-themes.package-draft.css, version 1794298176-da68) says the same.
 */
const LATTE_MUTED = '#53566e';
// Latte's dim text (2026-11-09): subtext1 darkened a step, as the Artifact's package draft has it; subtext1 itself is 4.46:1 on a chip
const LATTE_DIM = '#595c74';

/** The per-flavour changes the contrast checks need. */
function flavourRoles(id, c) {
  const r = sharedRoles(c);
  if (id === 'latte') {
    Object.assign(r, {
      '--c-line': c.surface2, '--c-fg-muted': LATTE_MUTED, '--c-fg-dim': LATTE_DIM, '--c-white-hot': c.base, '--c-focus': c.blue,
      '--c-well': mixed(c.crust, 70), '--c-scrim': mixed(c.text, 40), '--c-scrim-strong': mixed(c.text, 55), '--c-scrim-soft': mixed(c.text, 30),
      '--c-shadow': mixed(c.text, 22), '--k-glow': 22,
    });
  }
  if (id === 'frappe') r['--c-fg-dim'] = c.overlay2;
  return r;
}

/**
 * An accent takes its colour; the palette slot or status colour it would equal moves to sky (green: ok to teal, yellow: warn to peach).
 * Red and maroon move the alert (bad) from red to peach: maroon is Catppuccin's second red, CIEDE2000 4.5 to 9.2 from red, so an alert
 * in either red would not stand out from a red or maroon accent; peach keeps every accent 10 or more from its alert (selftest ALERT-*).
 * The orange plugin slot (Intel), peach in every flavour, then moves to sky, so no plugin colour equals the alert (selftest ALERT-slot-*).
 */
function variantRoles(c, a) {
  const moves = {
    pink: { '--c-pal-magenta': c.sky }, mauve: { '--c-pal-violet': c.sky }, red: { '--c-bad': c.peach, '--c-pal-orange': c.sky }, maroon: { '--c-pal-rose': c.sky, '--c-bad': c.peach, '--c-pal-orange': c.sky },
    peach: { '--c-pal-orange': c.sky }, yellow: { '--c-warn': c.peach, '--c-pal-gold': c.sky }, green: { '--c-ok': c.teal, '--c-pal-lime': c.sky },
    teal: { '--c-pal-green': c.sky }, blue: { '--c-pal-blue': c.sky },
  };
  return { '--c-ice': c[a], ...moves[a] };
}

export function build() {
  const themes = Object.entries(PALETTES).map(([id, c]) => ({
    id, name: NAMES[id], scheme: id === 'latte' ? 'light' : 'dark',
    fonts: { display: 'Figtree', body: 'Figtree', mono: 'JetBrains Mono' },
    radius: { base: 6, sm: 4, md: 6, lg: 8 },
    roles: flavourRoles(id, c),
    accents: { default: id === 'latte' ? 'mauve' : 'sky', variants: Object.fromEntries(ACCENTS.map(a => [a, variantRoles(c, a)])) },
  }));
  const pkg = { schema: 1, id: 'dev.evecyno.theme.catppuccin', name: 'Catppuccin themes', author: 'Catppuccin', version: '1.0.0', license: 'MIT', themes };
  return JSON.stringify(pkg, null, 2) + '\n';
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const json = build();
  if (process.argv.includes('--stdout')) process.stdout.write(json);
  else writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'themes', 'dev.evecyno.theme.catppuccin', 'theme.json'), json);
}
