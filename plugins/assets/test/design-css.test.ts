import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// build/test/ -> the plugin root
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = join(root, 'scripts', 'port-css.mjs');
const P1 = ['shell', 'first-run', 'list', 'large', 'tree', 'sync'];
const P2 = ['filters', 'scope', 'worth', 'business', 'data', 'history'];
const P3 = ['legal', 'ot3-2', 'm4-prices', 'm4-orders', 'm4-blueprints', 'm4-reprocess']; // the later boards (of m4-*, the third <style> only is new)
const ALL = [...P1, ...P2, ...P3];
// The motion delta board: its first <style> is board-only (a copy of the base rules it moves), only its second one is ported: it is not in ALL, whose tests read every board's base.
const MOTION = 'motion';
const board = (n: string) => readFileSync(join(root, 'design', `board-${n}-${n === 'legal' ? '2026-11-10' : n === 'ot3-2' ? '2026-11-11' : n === 'm4-prices' || n === 'm4-orders' || n === 'm4-blueprints' || n === 'm4-reprocess' ? '2026-11-14' : n === 'motion' ? '2026-11-19' : n === 'assets-icons' ? '2026-12-27' : '2026-11-03'}.html`), 'utf8');
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');
const squash = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, '');
const port: any = await import(pathToFileURL(script).href);

function firstStyle(html: string): string {
  const a = html.indexOf('<style>\n') + '<style>\n'.length;
  return html.slice(a, html.indexOf('\n</style>', a));
}

test('the first <style> is the same shared base in every P1 board, and the plugin CSS part of it in every P2 board', () => {
  const base = firstStyle(board('shell'));
  for (const n of P1) assert.equal(firstStyle(board(n)), base, n);
  const mark = '/* ===== plugin CSS (port byte for byte)';
  for (const n of P2) assert.equal(firstStyle(board(n)).slice(firstStyle(board(n)).indexOf(mark)), base.slice(base.indexOf(mark)), n);
});

test('static/style.css is what port-css derives from the boards (--check passes)', () => {
  assert.equal(read('static', 'style.css'), port.buildCss());
  const r = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('the ported base is the boards plugin CSS, byte for byte apart from comments and blank space', () => {
  const css = read('static', 'style.css');
  const from = css.indexOf('/* board: base');
  const to = css.indexOf('/* board: shell');
  assert.ok(from >= 0 && to > from);
  const b = firstStyle(board('tree'));
  let plugin = b.slice(b.indexOf('/* ===== plugin CSS (port byte for byte)'));
  // the three rules the motion board retires are not ported (the chevron keeps its size, loses its .12s transition)
  for (const r of port.RETIRED) plugin = plugin.replace(r, port.REPLACED[r] ?? '');
  assert.equal(squash(css.slice(from, to)), squash(plugin));
});

test('one comment line per source board, in the order base, then the P1 boards, then filters, scope, worth, business, data, history, legal, the M4 boards, motion, assets-icons', () => {
  const heads = [...read('static', 'style.css').matchAll(/^\/\* board: ([\w-]+)/gm)].map(m => m[1]);
  assert.deepEqual(heads, ['base', ...ALL, MOTION, 'assets-icons']);
});

test('every ported rule selects .as-* only; no board chrome', () => {
  const css = read('static', 'style.css');
  assert.ok(!/\.bd-|data-bd-theme/.test(css));
  // the base is whole (it has two [aria-sort] rules); every later board section is .as-* only
  const rest = css.slice(css.indexOf('/* board: shell'));
  for (const r of port.splitRules(rest)) assert.ok(port.portable(r), r.text.slice(0, 80));
});

test('every rule of every board that selects .as-* is in static/style.css', () => {
  const out = squash(read('static', 'style.css'));
  for (const n of ALL) {
    const html = board(n);
    for (const st of port.styles(html)) {
      for (const r of port.splitRules(st)) if (port.portable(r) && !port.RETIRED.includes(r.text)) assert.ok(out.includes(squash(r.text)), `${n}: ${r.text.slice(0, 80)}`);
    }
  }
});

test('every rule of the motion board\'s second <style> that selects .as-* is in static/style.css', () => {
  const out = squash(read('static', 'style.css'));
  const rules = port.splitRules(port.styles(board(MOTION))[1]!).filter((r: any) => port.portable(r));
  assert.ok(rules.length > 15);
  for (const r of rules) assert.ok(out.includes(squash(r.text)), r.text.slice(0, 80));
});

test('the boards have no conflicting rules (same selector, different body)', () => {
  assert.doesNotThrow(() => port.buildCss());
  assert.deepEqual(port.conflicts(), []);
});

test('the conflict check fires on a synthetic conflict', () => {
  const a = '.as-x{color:red}';
  const b = '.as-x{color:blue}';
  assert.throws(() => port.merge([{ name: 'a', css: a }, { name: 'b', css: b }]), /conflict/i);
  assert.doesNotThrow(() => port.merge([{ name: 'a', css: a }, { name: 'b', css: a }]));
});

test('static/main.html carries the style link and every as-i-* symbol of all boards, byte for byte', () => {
  const html = read('static', 'main.html');
  assert.match(html, /<link rel="stylesheet" href="style\.css">/);
  const ids = new Set<string>();
  for (const n of ALL) for (const m of board(n).matchAll(/<symbol id="(as-i-[^"]+)"[^>]*>[\s\S]*?<\/symbol>/g)) {
    ids.add(m[1]!);
    assert.ok(html.includes(m[0]), `${n}: ${m[1]}`);
  }
  assert.ok(ids.size >= 10);
  for (const n of ALL) for (const m of board(n).matchAll(/href="#(as-i-[^"]+)"/g)) assert.ok(ids.has(m[1]!), `${n} uses ${m[1]}`);
  assert.equal([...html.matchAll(/<symbol id="/g)].length, ids.size);
  assert.match(html, /<main id="app"><\/main>/);
});

test('every .as-vp rule has overflow-anchor:none (browser scroll anchoring fights the virtual list: wheel ran to the end)', () => {
  const css = read('static', 'style.css');
  const rules = [...css.matchAll(/(^|\})\s*([^{}]*\.as-vp[^{}]*)\{([^{}]*)\}/g)].filter(m => /(^|[\s,>+~])\.as-vp(?![\w-])/.test(m[2]));
  assert.ok(rules.length > 0);
  for (const m of rules) assert.match(m[3]!, /overflow-anchor:\s*none/, `rule "${m[2]!.trim()}" does not set overflow-anchor:none`);
  for (const n of ALL) assert.match(squash(board(n)), /\.as-vp\{[^}]*overflow-anchor:none/, n);
});

test('polish: the native search cancel button is hidden (the box draws its own ×), and an export line is an overlay that takes no flow space', () => {
  const css = read('static', 'style.css');
  assert.match(squash(css), /\.as-searchinput::-webkit-search-cancel-button\{[^}]*display:none/);
  assert.match(squash(css), /\.as-status\{[^}]*position:relative/);
  assert.match(squash(css), /\.as-sline\[data-x="overlay"\]\{[^}]*position:absolute/);
  for (const n of ALL) assert.match(squash(board(n)), /\.as-searchinput::-webkit-search-cancel-button\{[^}]*display:none/, n);
});

test('round 4: a focused search box draws one ring (the box), not a second one on the input; reduced motion shows a static partial busy bar with a text cue', () => {
  const css = squash(read('static', 'style.css'));
  assert.match(css, /\.as-searchinput:focus-visible\{[^}]*outline:none/);
  // The motion board: the same two rules, keyed on the level (and on a root with no level for the system setting); the unscoped base rule is retired
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.as:not\(\[data-motion\]\)\.as-prog\[data-state="busy"\]>i\{[^}]*animation:none[^}]*width:40%/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[^@]*\.as:not\(\[data-motion\]\)\.as-prog\[data-state="busy"\]::after\{[^}]*content:"…"/);
  assert.match(css, /\.as\[data-motion="reduced"\]\.as-prog\[data-state="busy"\]>i,\.as\[data-motion="off"\]\.as-prog\[data-state="busy"\]>i\{width:40%\}/);
  for (const n of ALL) {
    assert.match(squash(board(n)), /\.as-searchinput:focus-visible\{[^}]*outline:none/, n);
    assert.match(squash(board(n)), /\.as-prog\[data-state="busy"\]::after\{[^}]*content:"…"/, n);
  }
});

test('r2 L-8: below 480 px the Stockpiles and Wallet split stacks (list above the pane) in the business board and in style.css, after the wide rules so it wins', () => {
  const rule = squash('@container (width < 480px){.as-split{flex-direction:column}.as-side{width:auto;max-height:40%;border-right:0;border-bottom:1px solid var(--as-line)}}');
  for (const [name, text] of [['style.css', squash(read('static', 'style.css'))], ['business board', squash(board('business'))]] as const) {
    const at = text.indexOf(rule);
    assert.ok(at > 0, `${name} holds the narrow split rule`);
    assert.ok(at > text.indexOf('.as-side{display:flex'), `${name}: after the wide .as-side rule`);
  }
});

test('r3: below 480 px the Contracts table stops scrolling sideways (its minimum width goes) in the business board and in style.css, after the wide rule', () => {
  const wide = '.as-hs .as-row{min-width:var(--as-minw)}', rule = squash('@container (width < 480px){.as-hs .as-row{min-width:0}}');
  for (const [name, text] of [['style.css', squash(read('static', 'style.css'))], ['business board', squash(board('business'))]] as const) {
    const at = text.indexOf(rule);
    assert.ok(at > 0, `${name} holds the narrow rule`);
    assert.ok(at > text.indexOf(squash(wide)), `${name}: after the wide rule, so it wins`);
  }
});

test('r3: below 480 px a leaf row is two lines of 40 px and a folder row three lines in 78 px (name, totals flush left in 11 px that wrap to a second line, then its buttons whole) in the tree board and in style.css, and the totals do not clip', () => {
  const block = squash(`@container (width < 480px){
  .as-tree{--as-row-h:40px}
  .as-tree .as-tcell{flex-wrap:wrap;align-content:center;gap:0 4px;padding-left:0}
  .as-tree .as-tcell>:first-child{margin-left:calc((var(--as-lvl,1) - 1) * 8px)}
  .as-tree .as-tname{flex:1 1 0}
  .as-tree .as-tmeta{order:2;flex:1 0 100%;min-width:0;margin-left:0;font-size:11px;overflow:hidden;text-overflow:ellipsis}
  .as-tree .as-row[data-folder="1"]{height:78px}
  .as-tree .as-row[data-folder="1"] .as-tmeta{white-space:normal;overflow-wrap:anywhere}
  .as-tree .as-ract{display:inline-flex;order:3;flex:1 0 100%;flex-wrap:wrap;gap:4px;margin:2px 0 0;padding:0}
  .as-tree .as-ract .as-btn{height:22px;padding:0 6px}
}`);
  for (const [name, text] of [['style.css', squash(read('static', 'style.css'))], ['tree board', squash(board('tree'))]] as const) {
    assert.ok(text.includes(block), `${name} holds the narrow tree block`);
    assert.ok(text.indexOf(block) > text.indexOf('.as-tmeta{margin-left:8px'), `${name}: after the wide .as-tmeta rule`);
  }
});

// ---- motion (board-assets-motion) ------------------------------------------------------------------------------------------------
const MOTION_SHA = 'ba1482adc837d5d10ffb9542e6bfd82fa3a37782fb39860412ba5700da8bb947';
test('M11: the delta board is the pinned snapshot, byte for byte', async () => {
  const { createHash } = await import('node:crypto');
  assert.equal(createHash('sha256').update(readFileSync(join(root, 'design', 'board-motion-2026-11-19.html'))).digest('hex'), MOTION_SHA);
});

test('M11: the three base lines the board retires are gone from style.css (:100 transition, :168 and :177 unscoped), the board rules are in', () => {
  const css = squash(read('static', 'style.css'));
  assert.ok(!css.includes('transition:transform.12s'), 'the chevron .12s transition');
  assert.ok(css.includes(squash('.as-chev .as-ico{width:14px;height:14px}')), 'the chevron keeps its size');
  assert.ok(!css.includes(squash('@media (prefers-reduced-motion:reduce){.as *,.as *::before,.as *::after{transition:none!important;animation:none!important}}')), 'unscoped blanket kill');
  assert.ok(!css.includes(squash('@media (prefers-reduced-motion:reduce){.as-prog[data-state="busy"]>i{animation:none')), 'unscoped busy bar rule');
  assert.ok(css.includes(squash('@media (prefers-reduced-motion:reduce){.as:not([data-motion]) *,.as:not([data-motion]) *::before,.as:not([data-motion]) *::after{transition:none!important;animation:none!important}}')), 'the rescoped kill');
});

test('M11: the tokens at the three levels; Off has the zero tokens (no mark, no fade, bar at once, loops paused)', () => {
  const css = read('static', 'style.css');
  assert.match(css, /\.as\{--as-dur-1:120ms;--as-dur-2:180ms;--as-dur-mark:1200ms;--as-motion:1;--as-loop:running\}/);
  assert.match(css, /\.as\[data-motion="reduced"\]\{--as-motion:0;--as-dur-1:120ms;--as-dur-2:120ms;--as-dur-mark:1200ms;--as-loop:paused\}/);
  assert.match(css, /\.as\[data-motion="off"\]\{--as-motion:0;--as-dur-1:0ms;--as-dur-2:0ms;--as-dur-mark:0ms;--as-loop:paused\}/);
  const c = squash(css);
  assert.ok(c.includes('.as-row[data-new]{position:relative;animation:as-in var(--as-dur-1) linear}'.replace(/\s+/g, '')));
  assert.ok(c.includes('animation:as-mark var(--as-dur-mark) linear'.replace(/\s+/g, '')));
  assert.ok(c.includes('transition:transform calc(var(--as-dur-2)*var(--as-motion)) linear'.replace(/\s+/g, '')));
  assert.ok(c.includes('.as-pend{animation-play-state:var(--as-loop)}'));
});

test('M11: the five overrides are listed and the motion board joins BOARDS after the M4 boards', () => {
  assert.equal(port.BOARDS.at(-1), 'assets-icons');
  assert.deepEqual(port.conflicts(), []);
  // without the OVERRIDES entry the script stops: the board really redefines those selectors
  const base = '.as-pend{display:inline-block}';
  assert.throws(() => port.merge([{ name: 'a', css: base }, { name: 'b', css: '.as-pend{animation-play-state:var(--as-loop)}' }]), /conflict/i);
  assert.doesNotThrow(() => port.merge([{ name: 'a', css: base }, { name: 'b', css: '.as-pend{animation-play-state:var(--as-loop)}', overrides: ['.as-pend'] }]));
});

test('M11: no bare .as-row{position:...} follows .as-head (it would drop the sticky header); the mark anchor is on .as-row[data-new]', () => {
  const css = read('static', 'style.css');
  const head = css.indexOf('.as-head');
  assert.ok(head > 0);
  const after = css.slice(head);
  assert.ok(!/(^|\n|\})\.as-row\{[^}]*position:/.test(after.replace(/\.as-row\.as-head\{[^}]*\}/g, '')), 'a bare .as-row rule sets position after .as-head');
  assert.match(squash(css), /\.as-row\[data-new\]\{[^}]*position:relative/);
});
