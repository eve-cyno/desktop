// Derives static/style.css and the sprite block of static/main.html from the approved boards.
//   node plugins/assets/scripts/port-css.mjs           write static/style.css and the sprite block in static/main.html
//   node plugins/assets/scripts/port-css.mjs --check   exit 1 when either differs from what the boards give
// Port, never design: the first <style> is the shared base (from its "plugin CSS (port byte for byte)" comment on, whole: it also
// holds two [aria-sort] rules, which the .as filter would drop); each board of the first set adds the rules of its second <style> that every
// selector of starts with ".as" (board chrome ".bd-*" and "[data-bd-theme]" stay out). Rules are kept as written, identical rule
// text is kept once, and a selector with two different bodies in two boards stops the script (a board conflict to report, not to resolve).
// The later boards (filters, scope, worth, business, data, history) follow in BOARDS; the same rule applies.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUFFIX = '2026-11-03';
export const BOARDS = ['shell', 'first-run', 'list', 'large', 'tree', 'sync', 'filters', 'scope', 'worth', 'business', 'data', 'history', 'legal', 'ot3-2', 'm4-prices', 'm4-orders', 'm4-blueprints', 'm4-reprocess', 'motion', 'assets-icons'];
// A board drawn on a later day: its own date in the file name.
const SUFFIX_OF = { legal: '2026-11-10', 'ot3-2': '2026-11-11', 'm4-prices': '2026-11-14', 'm4-orders': '2026-11-14', 'm4-blueprints': '2026-11-14', 'm4-reprocess': '2026-11-14', motion: '2026-11-19', 'assets-icons': '2026-12-27' };
// The boards board-m4-prices, board-m4-orders, board-m4-blueprints and board-m4-reprocess: the second <style> is the shared static/style.css pasted again, so only the THIRD <style> (new on that board) is a source.
const STYLE_OF = { 'm4-prices': 2, 'm4-orders': 2, 'm4-blueprints': 2, 'm4-reprocess': 2 };
// A rule a later board overrides on purpose (the board says so in its header): the clash check skips these keys for that board only.
const OVERRIDES = {
  'm4-prices': ['@container (width < 480px)|.as-sline>.as-stext'],
  // board-motion: the four selectors it redefines on purpose (its header names them)
  motion: ['.as', '.as-pend', '.as-prog[data-state="busy"]>i', '.as-chev .as-ico'],
};
// Rules of the shared base the motion board retires ("Replaces style.css:100, :168, :177"; its header says to delete them): dropped from the output, the board files stay as drawn.
export const RETIRED = [
  '.as-chev .as-ico{width:14px;height:14px;transition:transform .12s}', // the rule keeps its size, only the .12s transition goes (below: REPLACED); the board's own transition rule replaces it
  '@media (prefers-reduced-motion:reduce){.as-prog[data-state="busy"]>i{animation:none;width:40%}.as-prog[data-state="busy"]::after{content:"…";position:absolute;right:0;top:-9px;font-size:12px;line-height:1;color:var(--as-text-dim)}}',
  '@media (prefers-reduced-motion:reduce){.as *,.as *::before,.as *::after{transition:none!important;animation:none!important}}',
];
// The base's board-chrome section is not ported: the plugin CSS starts at this comment.
const PLUGIN_MARK = '/* ===== plugin CSS (port byte for byte)';
const SPRITE_FROM = '<!-- sprite: from the boards (scripts/port-css.mjs), do not edit -->\n';
const SPRITE_TO = '\n<!-- /sprite -->\n';

const boardPath = n => join(root, 'design', `board-${n}-${SUFFIX_OF[n] ?? SUFFIX}.html`);
const boardHtml = n => readFileSync(boardPath(n), 'utf8');

/** A retired rule that keeps its non-motion part (the chevron's 14 px size): what stands in its place. */
export const REPLACED = { [RETIRED[0]]: '.as-chev .as-ico{width:14px;height:14px}' };

/** The contents of every <style> element of a board, in order. */
export function styles(html) {
  const out = [];
  let i = 0;
  for (;;) {
    const a = html.indexOf('<style>', i);
    if (a < 0) return out;
    const b = html.indexOf('</style>', a);
    out.push(html.slice(a + '<style>'.length, b).replace(/^\n/, '').replace(/\n$/, ''));
    i = b + '</style>'.length;
  }
}

/** Top-level rules of a stylesheet: {prelude, body, text, inner?}. Comments between rules are dropped; braces in strings are not expected. */
export function splitRules(css) {
  const rules = [];
  let i = 0;
  const n = css.length;
  while (i < n) {
    while (i < n && /\s/.test(css[i])) i++;
    if (css.startsWith('/*', i)) { i = css.indexOf('*/', i) + 2; continue; }
    if (i >= n) break;
    const open = css.indexOf('{', i);
    const pre = css.slice(i, open);
    if (pre.includes('/*')) { i = css.indexOf('*/', i) + 2; continue; } // a comment before the next rule
    let depth = 0;
    let j = open;
    for (; j < n; j++) {
      if (css[j] === '/' && css[j + 1] === '*') { j = css.indexOf('*/', j) + 1; continue; }
      if (css[j] === '{') depth++;
      else if (css[j] === '}' && --depth === 0) break;
    }
    const prelude = pre.trim();
    const body = css.slice(open + 1, j);
    const r = { prelude, body, text: css.slice(i, j + 1) };
    if (prelude.startsWith('@') && !prelude.startsWith('@keyframes')) r.inner = splitRules(body);
    rules.push(r);
    i = j + 1;
  }
  return rules;
}

// Selector list split at top-level commas only (".as:where(button,input)" is one selector).
function splitSelectors(prelude) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < prelude.length; i++) {
    const c = prelude[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(prelude.slice(from, i)); from = i + 1; }
  }
  out.push(prelude.slice(from));
  return out;
}
const selectorsPortable = prelude => splitSelectors(prelude).every(s => s.trim().startsWith('.as'));
/** A rule is ported when every selector starts with .as; at-rules when every inner rule does (keyframes: the name starts with as-). */
export function portable(r) {
  if (r.prelude.startsWith('@keyframes')) return /^@keyframes\s+as-/.test(r.prelude);
  if (r.inner) return r.inner.length > 0 && r.inner.every(portable);
  return selectorsPortable(r.prelude);
}

const keyed = (r, ctx = '') => r.inner ? r.inner.flatMap(x => keyed(x, `${ctx}${r.prelude}|`)) : [[`${ctx}${r.prelude.replace(/\s+/g, ' ')}`, r.body.trim(), r]];

/** Merge sources [{name, css, whole?}] in order: ported rules (all of a `whole` source), identical text once; throws on a selector with two different bodies. */
export function merge(sources) {
  const seen = new Map(); // key -> {body, name}
  const text = new Set();
  const found = [];
  const parts = [];
  for (const { name, css, whole, overrides } of sources) {
    const kept = [];
    for (const r of splitRules(css)) {
      if (whole && /\.bd-|data-bd/.test(r.text)) throw new Error(`board conflict: board chrome inside the plugin CSS of ${name}: ${r.text.slice(0, 60)}`);
      const rep = REPLACED[r.text];
      if (RETIRED.includes(r.text) && rep === undefined) continue;
      if (!whole && !portable(r)) continue;
      for (const [key, body] of keyed(r)) {
        // A repeat inside one board is the cascade (the data board splits .as-sec>.as-res over two rules); only another board counts.
        const list = seen.get(key) ?? [];
        const clash = list.find(p => p.name !== name && p.body !== body && !(overrides ?? []).includes(key));
        if (clash) found.push(`${key}: ${clash.name} vs ${name}`);
        else list.push({ body, name });
        seen.set(key, list);
      }
      if (text.has(r.text)) continue;
      text.add(r.text);
      kept.push(rep ?? r.text);
    }
    parts.push(`/* board: ${name} (board-${name === 'base' ? 'shell' : name}-${SUFFIX_OF[name] ?? SUFFIX}.html, ${name === 'base' ? 'first' : STYLE_OF[name] === 2 ? 'third' : 'second'} <style>) */\n${kept.join('\n')}\n`);
  }
  if (found.length) throw new Error(`board conflict (same selector, different body):\n  ${found.join('\n  ')}`);
  return parts.join('');
}

function sources() {
  const first = styles(boardHtml(BOARDS[0]))[0];
  const base = first.slice(first.indexOf(PLUGIN_MARK));
  return [{ name: 'base', css: base, whole: true }, ...BOARDS.map(n => ({ name: n, css: styles(boardHtml(n))[STYLE_OF[n] ?? 1], ...(OVERRIDES[n] ? { overrides: OVERRIDES[n] } : {}) }))];
}

export function buildCss() { return merge(sources()); }

/** Conflicts between boards, as lines; [] when there are none. */
export function conflicts() {
  try { merge(sources()); return []; } catch (e) { return String(e.message).split('\n').slice(1).map(s => s.trim()); }
}

/** The union of the boards' <symbol> elements, byte for byte, in first-seen order; a same id with different bytes is a conflict. */
export function sprite() {
  const syms = new Map();
  for (const n of BOARDS) {
    for (const m of boardHtml(n).matchAll(/<symbol id="(as-i-[^"]+)"[^>]*>[\s\S]*?<\/symbol>/g)) {
      const prev = syms.get(m[1]);
      if (prev !== undefined && prev !== m[0]) throw new Error(`board conflict: symbol ${m[1]} differs (${n})`);
      syms.set(m[1], m[0]);
    }
  }
  return `<svg class="as-sprite" aria-hidden="true" focusable="false"><defs>\n${[...syms.values()].join('\n')}\n</defs></svg>`;
}

export function buildMain(current) {
  const block = SPRITE_FROM + sprite() + SPRITE_TO;
  let html = current;
  if (!html.includes('<link rel="stylesheet" href="style.css">')) html = html.replace('<title>Assets</title>\n', '<title>Assets</title>\n<link rel="stylesheet" href="style.css">\n');
  const a = html.indexOf(SPRITE_FROM);
  if (a >= 0) return html.slice(0, a) + block + html.slice(html.indexOf(SPRITE_TO, a) + SPRITE_TO.length);
  return html.replace('<body>\n', `<body>\n${block}`);
}

const cssFile = join(root, 'static', 'style.css');
const mainFile = join(root, 'static', 'main.html');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const css = buildCss();
    const main = buildMain(readFileSync(mainFile, 'utf8'));
    if (process.argv.includes('--check')) {
      const bad = [];
      if (readFileSync(cssFile, 'utf8') !== css) bad.push('static/style.css');
      if (readFileSync(mainFile, 'utf8') !== main) bad.push('static/main.html');
      if (bad.length) { console.error(`port-css: out of date: ${bad.join(', ')} (run node plugins/assets/scripts/port-css.mjs)`); process.exit(1); }
      console.log('port-css: up to date');
    } else {
      writeFileSync(cssFile, css);
      writeFileSync(mainFile, main);
      console.log('port-css: wrote static/style.css and static/main.html');
    }
  } catch (e) {
    console.error(`port-css: ${e.message}`);
    process.exit(2);
  }
}
