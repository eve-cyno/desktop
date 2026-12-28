// Computed text contrast for the GUI test modes (a visual pass in Latte, 2026-11-09): a script run in a host page that reads every text drawn inside a root and
// measures it against what is painted under it, as WCAG 2 measures it. Test code only: the product never runs it.
//
// How a ratio is found: the ink is the element's computed `color`; the ground is the computed `background-color` of each ancestor down to the element,
// composited from the document root over the window colour (`--c-window`), each layer with its alpha. The ink is then composited over that ground with its own
// alpha times the opacity of the element and of every ancestor (a row drawn at opacity .75 draws its text at .75). A colour is read through a 1x1 canvas, so
// `color-mix()`, `oklch(from ...)`, `light-dark()` and `#rrggbbaa` all come back as 8-bit RGBA. A layer with a background image is not composited; a text
// under one comes back with `image: true`, so a check can name it instead of trusting the number. A text drawn at opacity 0 (a Revoke shown only on hover or
// focus) is not measured.
//
// What each text must reach:
// - WCAG 2.1 AA: 4.5:1, or 3:1 for large text (24 px and up, or 18.66 px and up at weight 700 and up). A text that misses it is in `low`. A text in a theme role is held to
//   it like any other (2026-11-09: the bundled Latte reaches 4.5:1 in every role; the 3:1 "policy" the theme package checks give a third-party theme, host/src/themes/contrast.ts,
//   is the floor for a package, not for the host's own pages).
// - A text inside a control the user cannot use now (`.dis`, `[aria-disabled="true"]`, `:disabled`) is exempt (WCAG 1.4.3: an inactive user interface component)
//   and comes back in `exempt` with its ratio.
//
// `TEXT_PAIRS` below is the other half: every ink role the theme draws text with against every ground the host paints under text, read from the live page
// (`tokenPairsJs`), so a token that moves cannot fall under 4.5:1 unseen in Latte or in Cyno.

/** One text the audit measured: its first 40 characters, the ratio (2 decimals), the minimum it was held to, ink and ground as `#rrggbb`, its font size in px, the role of its ink ('' for none). */
export interface ContrastHit { text: string; ratio: number; min: number; ink: string; ground: string; px: number; image: boolean; sel: string; role: string }
export interface ContrastReport { n: number; low: ContrastHit[]; exempt: ContrastHit[]; worst: ContrastHit | null }

/** The roles a text may be drawn in (named in a hit's `role`, for the report). */
export const ROLES = ['--c-fg', '--c-fg-muted', '--c-fg-dim', '--c-ice', '--c-ice-text', '--c-bad', '--c-bad-text', '--c-warn', '--c-warn-text', '--c-ok', '--c-ok-text'] as const;

/** The colour helpers every script below shares (page side). */
const HELPERS = `
  const k = document.createElement('canvas'); k.width = k.height = 1; const g = k.getContext('2d', { willReadFrequently: true });
  const rgba = c => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (top, under, a) => top.slice(0, 3).map((v, i) => a * v + (1 - a) * under[i]);
  const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; };
  const hex = c => '#' + c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const base = rgba(getComputedStyle(document.documentElement).getPropertyValue('--c-window').trim() || '#ffffff').slice(0, 3);
  /** The ground under an element (its own background included when \`self\`) and the opacity it is drawn at. */
  const groundOf = (el, self) => { const chain = []; for (let e = self ? el : el.parentElement; e && e.nodeType === 1; e = e.parentElement) chain.unshift(e);
    let ground = base, op = 1, image = false;
    for (const e of chain) { const cs = getComputedStyle(e); op *= Number(cs.opacity); if (cs.backgroundImage && cs.backgroundImage !== 'none') image = true; const b = rgba(cs.backgroundColor); if (b[3] > 0) ground = over(b, ground, b[3]); }
    if (!self) op *= Number(getComputedStyle(el).opacity);
    return { ground, op, image }; };
`;

/**
 * A page script (an expression) that audits every element under `root` (a selector, every match) with text of its own and returns a ContrastReport. `skip`: a
 * selector whose elements (and what is inside them) are left out, for a part a check measures on its own terms.
 */
export function contrastJs(root: string, skip = ''): string {
  return `(() => {
  ${HELPERS}
  const roots = [...document.querySelectorAll(${JSON.stringify(root)})];
  const SKIP = ${JSON.stringify(skip)}, ROLES = ${JSON.stringify(ROLES)};
  const roleOf = el => { const p = document.createElement('span'); el.append(p); let out = ''; const c = getComputedStyle(el).color;
    for (const r of ROLES) { p.style.color = 'var(' + r + ')'; if (getComputedStyle(p).color === c) { out = r; break; } } p.remove(); return out; };
  const shown = el => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const cs = getComputedStyle(el); return cs.visibility === 'visible' && cs.display !== 'none'; };
  const ownText = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').replace(/\\s+/g, ' ').trim();
  const out = { n: 0, low: [], exempt: [], worst: null };
  const seen = new Set();
  for (const r of roots) for (const el of [r, ...r.querySelectorAll('*')]) {
    if (seen.has(el)) continue; seen.add(el);
    if (SKIP && el.closest(SKIP)) continue;
    const text = ownText(el);
    if (!text || !shown(el)) continue;
    const { ground, op, image } = groundOf(el, true);
    if (op === 0) continue;
    const cs = getComputedStyle(el), c = rgba(cs.color);
    const ink = over(c, ground, c[3] * op);
    const px = parseFloat(cs.fontSize), w = Number(cs.fontWeight) || 400;
    const aa = px >= 24 || (px >= 18.66 && w >= 700) ? 3 : 4.5, role = roleOf(el), x = ratio(ink, ground);
    const hit = { text: text.slice(0, 40), ratio: x, min: aa, ink: hex(ink), ground: hex(ground), px, image, role,
      sel: el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).join('.') : '') };
    out.n++;
    if (el.closest('.dis, [aria-disabled="true"], :disabled')) { out.exempt.push(hit); continue; }
    if (!out.worst || x / aa < out.worst.ratio / out.worst.min) out.worst = hit;
    if (x < aa) out.low.push(hit);
  }
  return out;
})()`;
}

/** The short form of a report's hits for a check's detail: [text, ratio, min, ink, ground, selector, role]. */
export const hits = (xs: ContrastHit[]): string => JSON.stringify(xs.map(x => [x.text, x.ratio, x.min, x.ink, x.ground, x.sel, x.role]));

// ---- the token pairs --------------------------------------------------------------------------------------------------------------------------------------
/**
 * A ground the host paints under text, as layers from the bottom: the first is opaque, each next one is composited over the result with its own alpha. A layer is a CSS colour
 * (`var(--c-*)`, `color-mix()`), read in the page, so the pair follows the live theme.
 */
const GROUNDS: Record<string, string[]> = {
  'window': ['var(--c-window)'],
  'void': ['var(--c-void)'],
  'void-2': ['var(--c-void-2)'],
  'nebula': ['var(--c-nebula)'],
  'tile': ['var(--c-void)', 'var(--c-glass)'],
  'tile-on-window': ['var(--c-window)', 'var(--c-glass)'],
  'slab': ['var(--c-void)', 'var(--c-glass-panel)'],
  'chip': ['var(--c-void-2)', 'var(--c-glass-chip)'],
  'well': ['var(--c-void)', 'var(--c-glass-panel)', 'var(--c-well)'],
  'dialog-head': ['var(--c-void-2)', 'color-mix(in srgb, var(--c-ice) 8%, transparent)'],
  'request-bar': ['var(--c-void-2)', 'color-mix(in srgb, var(--c-ice) 16%, transparent)'],
  'monitor-on': ['var(--c-nebula)', 'color-mix(in srgb, var(--c-ice) 12%, transparent)'],
  'ice-box': ['var(--c-void)', 'var(--c-glass)', 'color-mix(in srgb, var(--c-ice) 8%, transparent)'],
  'warn-box': ['var(--c-void)', 'var(--c-glass)', 'color-mix(in srgb, var(--c-warn) 8%, transparent)'],
  'bad-box': ['var(--c-void)', 'var(--c-glass)', 'color-mix(in srgb, var(--c-bad) 8%, transparent)'],
  'ok-box': ['var(--c-void)', 'var(--c-glass)', 'color-mix(in srgb, var(--c-ok) 8%, transparent)'],
  'bad-sum': ['var(--c-void-2)', 'color-mix(in srgb, var(--c-bad) 6%, transparent)'],
  'ice': ['var(--c-ice)'],
};
/**
 * The ink roles and where each is drawn: [ink, minimum, grounds]. Text 4.5:1; the switch edge (`--c-line-ctl`, WCAG 1.4.11) 3:1. Large text may be 3:1; none of these pairs is large.
 * Every pair is held in both schemes (2026-11-10: the dark exemption for the switch edge is gone). The dark pairs that moved, Cyno, before -> after (Artifact 1794301063-eda0):
 *
 *   pair                              window  void   void-2  tile   slab   chip   request-bar
 *   --c-line-ctl  before (--c-line)   1.78    1.75   1.68    1.69   1.69   1.58   -
 *   --c-line-ctl  after (#5c687d)     3.63    3.56   3.41    3.44   3.45   3.22   -
 *   --c-dim-bar   before (--c-fg-dim #7e8da9)  4.20 on the request bar -> after (--c-fg-muted #8595b0)  4.64
 *
 * (measured in the page by UI-pairs-cyno, 2026-11-10; its detail prints the same ratios.) Latte, measured: the switch edge is 3.37 to 4.18 (it was the same before), the request bar's dim words 4.5 or more (muted before and after).
 */
export const TEXT_PAIRS: readonly (readonly [ink: string, min: number, grounds: readonly string[]])[] = [
  ['--c-fg', 4.5, ['window', 'void', 'void-2', 'nebula', 'tile', 'slab', 'chip', 'well', 'dialog-head', 'request-bar']],
  ['--c-fg-muted', 4.5, ['window', 'void', 'void-2', 'nebula', 'tile', 'slab', 'chip', 'well', 'dialog-head', 'request-bar']],
  ['--c-fg-dim', 4.5, ['window', 'void', 'void-2', 'tile', 'tile-on-window', 'slab', 'chip', 'well', 'dialog-head']], // not the request bar: `.tb.rqs .ctx` draws --c-dim-bar there (dim is 4.2:1 on it in Cyno, 4.1:1 in Latte)
  ['--c-dim-bar', 4.5, ['request-bar']], // the dim words of the pop-out title bar while a request shows; the role is for that bar only
  ['--c-ice-text', 4.5, ['window', 'void', 'void-2', 'tile', 'slab', 'chip', 'dialog-head', 'request-bar', 'monitor-on', 'ice-box']],
  ['--c-ok-text', 4.5, ['window', 'void', 'void-2', 'tile', 'slab', 'chip', 'ok-box']],
  ['--c-warn-text', 4.5, ['window', 'void', 'void-2', 'tile', 'slab', 'chip', 'warn-box']],
  ['--c-bad-text', 4.5, ['window', 'void', 'void-2', 'tile', 'slab', 'chip', 'bad-box', 'bad-sum']],
  ['--c-void', 4.5, ['ice']], // the primary button's text on the accent fill
  ['--c-line-ctl', 3, ['window', 'void', 'void-2', 'tile', 'slab', 'chip']], // the edge of a switch that is off
];
export interface PairHit { ink: string; ground: string; ratio: number; min: number; inkHex: string; groundHex: string }
export interface PairReport { theme: string; n: number; low: PairHit[]; all: PairHit[] }

/** A page script (an expression) that measures every `TEXT_PAIRS` pair under the page's live theme and returns a PairReport; `low` holds those under their minimum. */
export function tokenPairsJs(): string {
  return `(() => {
  ${HELPERS}
  const probe = document.createElement('span'); probe.style.cssText = 'position:fixed;left:-99px;top:0'; document.body.append(probe);
  const col = expr => { probe.style.color = ''; probe.style.color = expr; return rgba(getComputedStyle(probe).color); };
  const GROUNDS = ${JSON.stringify(GROUNDS)}, PAIRS = ${JSON.stringify(TEXT_PAIRS)};
  const groundOf2 = layers => { let g = null; for (const l of layers) { const c = col(l); g = g === null ? c.slice(0, 3) : over(c, g, c[3]); } return g; };
  const all = [];
  for (const [ink, min, grounds] of PAIRS) {
    const c = col('var(' + ink + ')');
    for (const name of grounds) { const g = groundOf2(GROUNDS[name]); const x = ratio(over(c, g, c[3]), g); all.push({ ink, ground: name, ratio: x, min, inkHex: hex(c), groundHex: hex(g) }); }
  }
  probe.remove();
  return { theme: document.documentElement.getAttribute('data-theme') || '', n: all.length, low: all.filter(x => x.ratio < x.min), all };
})()`;
}
/** The short form of a pair report for a check's detail. */
export const pairHits = (xs: PairHit[]): string => JSON.stringify(xs.map(x => [x.ink, x.ground, x.ratio, x.min, x.inkHex, x.groundHex]));

