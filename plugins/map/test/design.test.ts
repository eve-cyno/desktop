// The port is byte for byte: static/main.css, the sprite and the markup of static/main.html come from the design snapshot in design/ (Artifact design-system).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { CANVAS_TOKENS, LABEL_MIN, LABEL_SIZE, NODE_R, RING_W, GATE_W } from '../src/render/style.js';

const here = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const snap = here('design/plugin-map-html-2026-10-29.html');
const follow = here('design/board-follow-2026-10-31.html') + here('design/board-follow-2026-10-31.js');
const followCss = here('design/board-follow-2026-10-31.css');
const html = here('static/main.html');
const css = here('static/main.css');
const MARKER = '/* ===== board scaffolding only (bd-*): not ported ===== */';
const EXT = '/* ===== after the first demo (not in the board): typeahead dropdowns on the route boxes, jump bridges ===== */';   // the plugin's own CSS after the board's

// The hooks this page wires: the shell, tabs, regions list, distance bar, card, the two states, and the Layers panel. Search and the route panel add theirs.
const HOOKS = ['map', 'canvas', 'tab-universe', 'tab-regions', 'tab-distance', 'tab-region', 'region-list', 'region-item', 'card', 'state-loading', 'state-error', 'distance-jumps', 'distance-centre',
  'btn-layers', 'search', 'search-option', 'btn-route', 'route-from', 'route-to', 'route-swap', 'route-mode', 'route-avoid', 'route-avoid-add', 'route-avoid-chip', 'route-avoid-remove',
  'route-go', 'route-jumps', 'route-rows', 'route-row', 'route-none', 'layers', 'layer-row', 'layer-hide', 'layer-clear', 'layer-hidden-note', 'filter-kind', 'filter-tag'];
const DYNAMIC = new Set(['region-item', 'layer-row', 'layer-hide', 'layer-clear', 'layer-hidden-note', 'filter-tag', 'search-option', 'route-avoid-chip', 'route-avoid-remove', 'route-row']);   // built by the page from the board's row markup

const NAMED = ('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' ');
/** The named CSS colours used as a value of a colour-bearing property (color, background*, border*, outline*, fill, stroke, shadows, custom properties); `white-space` and the like are not colours. */
export function namedColours(css: string): string[] {
  const out: string[] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/gi)) {
    const prop = m[1].toLowerCase();
    if (!/^(?:color|background[a-z-]*|border[a-z-]*|outline[a-z-]*|fill|stroke|box-shadow|text-shadow|text-decoration[a-z-]*|caret-color|accent-color|--[a-z-]+)$/.test(prop)) continue;
    const value = m[2].replace(/var\([^)]*\)/g, ' ');
    for (const w of value.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? []) if (NAMED.includes(w)) out.push(`${prop}:${w}`);
  }
  return out;
}
test('namedColours finds a named colour value and not white-space or a var()', () => {
  assert.deepEqual(namedColours('.x{white-space:pre-line}.y{color:var(--map-text)}.z{border:1px solid var(--map-line)}'), []);
  assert.deepEqual(namedColours('.x{color:navy}.y{ border-top: 1px solid white }.z{--q:teal}'), ['color:navy', 'border-top:white', '--q:teal']);
});

test('static/main.css is the snapshot plugin CSS, byte for byte, then the plugin extension', () => {
  const from = snap.indexOf('<style>\n') + '<style>\n'.length;
  const to = snap.indexOf(MARKER);
  assert.ok(from > 8 && to > from);
  const board = snap.slice(from, to);
  assert.equal(css.slice(0, board.length), board, 'main.css starts with the snapshot style block up to the scaffolding marker');
  assert.ok(css.slice(board.length).startsWith(EXT), 'what follows the board is the marked extension');
  assert.ok(!css.includes('bd-'), 'no board scaffolding');
  const ext = css.slice(board.length, css.indexOf('/* ===== follow-up port A')).replace(/--map-jb:#[0-9a-f]{6}/gi, '');
  assert.ok(!/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i.test(ext), 'the extension takes its colours from tokens (--map-jb is the one new colour)');
  assert.deepEqual(namedColours(ext), [], 'no named colours in the extension');
});

test('main.html carries the snapshot sprite and every data-t hook', () => {
  const s = snap.indexOf('<svg class="map-sprite" aria-hidden'), e = snap.indexOf('</defs></svg>', s) + '</defs></svg>'.length;
  assert.ok(s > 0 && e > s);
  assert.ok(html.includes(snap.slice(s, e)), 'the sprite is in main.html byte for byte');
  for (const h of HOOKS) {
    assert.ok(snap.includes(`data-t="${h}"`), `${h} is a board hook`);
    if (!DYNAMIC.has(h)) assert.ok(html.includes(`data-t="${h}"`), `main.html has ${h}`);
  }
  assert.ok(html.includes('href="main.css"') && html.includes('src="pages/main.js"'));
  assert.ok(!/https?:\/\//.test(html) && !html.includes('<style') && !html.includes('style='), 'no remote font, no inline style');
});

// The page's own lines: the board's markup with the state hooks and `hidden` added, the dynamic parts left empty, and the document frame.
const SHELL = new Set([
  '<div class="map-tools"><button class="map-btn" aria-pressed="false" data-t="btn-links"><svg class="map-ico" aria-hidden="true"><use href="#map-i-links"/></svg>Links</button><button class="map-btn" aria-pressed="false" data-t="btn-layers"><svg class="map-ico"><use href="#map-i-layers"/></svg>Layers</button><button class="map-btn" aria-pressed="false" data-t="btn-route"><svg class="map-ico"><use href="#map-i-route"/></svg>Route</button><button class="map-btn" aria-pressed="false" data-t="btn-chars"><svg class="map-ico" aria-hidden="true"><use href="#map-i-user"/></svg>Characters</button></div>',
  '<button class="map-btn sm map-recenter" data-t="recenter"><svg class="map-ico" aria-hidden="true"><use href="#map-i-target"/></svg>Recenter</button>',
  '<aside class="map-side" aria-label="Characters" data-t="chars-panel">',
  '<button class="map-active" data-t="chars-active" aria-pressed="false"><svg class="map-ico" aria-hidden="true"><use href="#map-i-window"/></svg><b>Active</b><small>Follow the character of the active EVE window</small></button>',
  '<div data-t="chars-notes"></div>',
  '<ul class="map-layers" role="radiogroup" aria-label="Follow a character" data-t="chars-list"></ul>',
  '<p class="map-empty" role="status" data-t="chars-empty">No characters to follow</p>',
  '<ul class="map-grants" data-t="grants"></ul>',
  '<symbol id="map-i-links" viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/></symbol>',
  '<div class="map-tools"><button class="map-btn" aria-pressed="false" data-t="btn-links"><svg class="map-ico" aria-hidden="true"><use href="#map-i-links"/></svg>Links</button><button class="map-btn" aria-pressed="false" data-t="btn-layers"><svg class="map-ico"><use href="#map-i-layers"/></svg>Layers</button><button class="map-btn" aria-pressed="false" data-t="btn-route"><svg class="map-ico"><use href="#map-i-route"/></svg>Route</button></div>',
  '<aside class="map-side" aria-label="Region links" data-t="links-panel">',
  '<div class="map-nav"><button class="map-back" data-t="links-back" aria-disabled="true" aria-label="Back, nothing to go back to"><svg class="map-ico" aria-hidden="true"><use href="#map-i-back"/></svg>Back</button><span class="map-where" data-t="links-where"></span></div>',
  '<div class="map-h">Region links</div>',
  '<div class="map-sum" data-t="links-sum"></div>',
  '<ul class="map-groups" data-t="links-groups"></ul>',
  '<p class="map-empty" role="status" data-t="links-empty"><svg class="map-ico" aria-hidden="true"><use href="#map-i-spiral"/></svg><b>No gate leaves this region</b>Systems here have no gate to another region. The map shows gates only.</p>',
  '<button class="map-tab" role="tab" aria-selected="false" data-t="tab-region"></button>',
  '<canvas data-t="canvas" aria-label="Map of New Eden"></canvas>',
  '<ul class="map-regions" data-t="region-list"></ul>',
  // the Regions tab's List | Graph switch and the graph's box (not in the board; added 2026-11-02, pages/regiongraph-view.ts)
  '<div class="map-rmode" data-t="regions-mode"><div class="map-seg" role="radiogroup" aria-label="Regions view"><button role="radio" data-mode="list" aria-checked="true">List</button><button role="radio" data-mode="graph" aria-checked="false">Graph</button></div><span class="map-rleg" aria-hidden="true" title="The kind of space most of a region\'s systems are in"><i data-type="high"></i>High-sec<i data-type="low"></i>Low-sec<i data-type="null"></i>Null-sec</span></div>',
  '<div class="map-rgraph" data-t="region-graph"></div>',
  '<div class="map-msg" data-t="state-error" role="alert"><svg class="map-ico"><use href="#map-i-alert"/></svg><b>Map data unavailable</b><code></code></div>',
  '<div class="map-card" data-t="card"></div>',
  '<div class="map-dist">',
  '<div class="map-tools"><button class="map-btn" aria-pressed="false" data-t="btn-layers"><svg class="map-ico"><use href="#map-i-layers"/></svg>Layers</button><button class="map-btn" aria-pressed="false" data-t="btn-route"><svg class="map-ico"><use href="#map-i-route"/></svg>Route</button></div>',
  '<div class="map-search"><svg class="map-ico"><use href="#map-i-search"/></svg><input id="map-q" type="search" placeholder="Find a system" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="map-q-list" aria-label="Find a system" data-t="search">',
  '<ul class="map-opts" id="map-q-list" role="listbox"></ul></div>',
  '<div class="map-sum"><b data-t="route-jumps">0</b> jumps<span data-t="route-bridges"></span></div>',
  '<button class="map-btn" data-t="route-clear">Clear route</button>',
  '<div class="map-jbrow"><button class="map-tgl" role="switch" aria-checked="true" data-t="route-jb"><span class="map-sw"></span>Use jump bridges</button><span class="map-jbn" data-t="route-jb-count"></span></div>',
  '<p class="map-jbnote" data-t="route-jb-hint"></p>',
  '<button class="map-jbnote map-jbskip" data-t="route-jb-skipped" aria-expanded="false"></button>',
  '<p class="map-jbnote map-jbdetail" data-t="route-jb-detail" role="status"></p>',
  '<ol class="map-rows" data-t="route-rows"></ol>',
  '<p class="map-none" data-t="route-none" role="status"><svg class="map-ico"><use href="#map-i-alert"/></svg><b>No route</b><span></span></p>',
  '<aside class="map-side"><div class="map-h">Layers</div>',
  '<ul class="map-layers" data-t="layers"></ul>',
  '<p class="map-empty" data-t="layers"><b>No layers yet</b>Plugins that use the map add theirs here.</p>',
  '</aside>',
  '<div class="map-sub">Kind</div><div class="map-chips">',
  '<div class="map-bar"><div class="map-tabs" role="tablist">',
  '<div class="map-main"><div class="map-stage">',
  '<div class="map" data-t="map" data-scheme="dark" data-view="loading">',
  // Send to EVE (board-route-esi-2026-11-03.html): the Route header's "Use route of" button and menu, and the empty container the send view fills (its rows come from the board's script).
  '<aside class="map-side"><div class="map-h map-hrow">Route<button class="map-btn sm" data-t="route-used" aria-expanded="false">Use route of ▾</button></div><div class="map-menu" data-t="route-used-menu"></div>',
  '<div class="map-send" data-t="send"></div>',
  // FC disclaimer footer (board-legal-footers-2026-11-10.html, L-MAP): the last child of div.map, below .map-main.
  '<footer class="map-legal" role="contentinfo">EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.</footer>',
]);
test('every markup line of main.html is a board line or a listed shell line', () => {
  const strip = (l: string): string => l.replace(/ hidden(?=[ >])/g, '').replace(/ data-state="[a-z]*"/, '').trim();
  const body = html.slice(html.indexOf('</defs></svg>') + '</defs></svg>'.length, html.indexOf('<script'));
  const lines = body.split('\n').map(strip).filter(l => l && !/^<\/?(div|body)>$/.test(l));
  const missing = lines.filter(l => !SHELL.has(l) && !snap.includes(l) && !follow.includes(l) && !connBoard.includes(l) && !zzBoard.includes(l));
  assert.deepEqual(missing, []);
  assert.ok(lines.length > 8);
});

test('CANVAS_TOKENS equals the snapshot list and the numbers match', () => {
  const m = /<b>canvas tokens:<\/b>([^<]*)<br>/.exec(snap) ?? /^canvas tokens:(.*)$/m.exec(snap);
  assert.ok(m);
  assert.deepEqual([...m[1].trim().split(/\s+/), '--map-text-muted', '--map-text-dim', '--map-jb'], [...CANVAS_TOKENS], 'the board list plus the follow mark greys and the jump bridge colour');
  const n = /^canvas numbers: (.*)$/m.exec(snap);
  assert.ok(n);
  assert.ok(n[1].startsWith(`node-r=${NODE_R} ring-w=${RING_W} gate-w=${GATE_W} label-size=${LABEL_SIZE} label-min=${LABEL_MIN}`), n[1]);
});

test('every canvas token is defined by the snapshot CSS or the theme variables', () => {
  const theme = new Set(['--map-window', '--map-text', '--map-text-muted', '--map-text-dim']);   // set from the host theme by pages/theme-view.ts
  for (const t of CANVAS_TOKENS) assert.ok(new RegExp(`${t}:`).test(css) || theme.has(t), t);
});

// ---- follow-up port A: region links -----------------------------------------------------------------------------------------------------------------------------
const START_A = '/* ===== follow-up port A (board-follow-2026-10-31.css lines 148-152 and 165-211), byte for byte ===== */\n';
const END_A = '\n/* ===== end follow-up port A ===== */\n';
test('follow block 1 is the board CSS byte for byte', () => {
  const lines = followCss.split('\n');
  const want = lines.slice(147, 152).join('\n') + '\n' + lines.slice(164, 211).join('\n');
  const i = css.indexOf(START_A), j = css.indexOf(END_A);
  assert.ok(i > 0 && j > i, 'the markers are in main.css');
  assert.equal(css.slice(i + START_A.length, j), want);
  assert.ok(css.indexOf(EXT) < i, 'the block sits after the existing extension');
  assert.ok(want.includes('.map[data-scheme="light"]{--map-gate:#8b95ad;--map-ring:#c85208;--map-badge:#c85208}'), 'light gate, ring and badge');
});

test('the follow hooks of board 1 are in the board and in main.html', () => {
  for (const h of ['link-group', 'links-empty']) assert.ok(follow.includes(`data-t="${h}"`), `${h} is a board hook`);
  for (const h of ['btn-links', 'links-panel', 'links-back', 'links-where', 'links-sum', 'links-groups', 'links-empty']) assert.ok(html.includes(`data-t="${h}"`), `main.html has ${h}`);
  for (const sym of ['links', 'back', 'chev', 'next', 'spiral']) {
    const m = new RegExp(`<symbol id="map-i-${sym}".*?</symbol>`).exec(follow);
    assert.ok(m && html.includes(m[0]), `the ${sym} symbol is in main.html byte for byte`);
  }
});

const START_B = '/* ===== follow-up port B (board-follow-2026-10-31.css lines 212-248), byte for byte ===== */\n';
const END_B = '\n/* ===== end follow-up port B ===== */\n';
test('follow block 2 is the board CSS byte for byte', () => {
  const want = followCss.split('\n').slice(211, 248).join('\n');
  const i = css.indexOf(START_B), j = css.indexOf(END_B);
  assert.ok(i > 0 && j > i, 'the markers are in main.css');
  assert.equal(css.slice(i + START_B.length, j), want);
  assert.ok(css.indexOf(END_A) < i, 'block 2 follows block 1');
});

test('the follow hooks of board 2 are in the board (ask-again is not built: owner decision 2) and in main.html', () => {
  for (const h of ['grants', 'recenter']) { assert.ok(follow.includes(`data-t="${h}"`), `${h} is a board hook`); assert.ok(html.includes(`data-t="${h}"`), `main.html has ${h}`); }
  for (const h of ['btn-chars', 'chars-panel', 'chars-active', 'chars-list', 'chars-empty']) assert.ok(html.includes(`data-t="${h}"`), `main.html has ${h}`);
  assert.ok(!html.includes('data-t="ask-again"'), 'no ask-again button');
  for (const sym of ['user', 'target', 'window', 'power', 'pause', 'key', 'lock', 'check']) {
    const m = new RegExp(`<symbol id="map-i-${sym}".*?</symbol>`).exec(follow);
    assert.ok(m && html.includes(m[0]), `the ${sym} symbol is in main.html byte for byte`);
  }
});

const START_C = '/* ===== follow-up port C (board-follow-2026-10-31.css lines 330-360), byte for byte ===== */\n';
const END_C = '\n/* ===== end follow-up port C ===== */\n';
test('follow block 3 is the board CSS byte for byte', () => {
  const want = followCss.split('\n').slice(329, 360).join('\n');
  const i = css.indexOf(START_C), j = css.indexOf(END_C);
  assert.ok(i > 0 && j > i, 'the markers are in main.css');
  assert.equal(css.slice(i + START_C.length, j), want);
  assert.ok(css.indexOf(END_B) < i, 'block 3 follows block 2');
});

// ---- follow-up port D: the route menu (board-route-menu-2026-11-03.html, section "(2) NEW plugin CSS to port", the menu part) -----------------------------------
const menuBoard = here('design/board-route-menu-2026-11-03.html');
const START_D = '/* ===== follow-up port D (board-route-menu-2026-11-03.html lines 105-130), byte for byte ===== */\n';
const END_D = '\n/* ===== end follow-up port D ===== */\n';
test('follow block 4 (the route menu) is the board CSS byte for byte, after the Send to EVE rules it overrides', () => {
  const lines = menuBoard.split('\n');
  const want = lines.slice(104, 130).join('\n');
  assert.ok(want.startsWith('.map-stage{user-select:none}') && want.endsWith('.map-cm button.map-cm-back{grid-template-columns:16px 1fr;color:var(--map-text-muted);border-bottom:1px solid var(--map-line)}'), 'lines 105-130 of the board');
  const i = css.indexOf(START_D), j = css.indexOf(END_D);
  assert.ok(i > 0 && j > i, 'the markers are in main.css');
  assert.equal(css.slice(i + START_D.length, j), want);
  assert.ok(css.indexOf(END_C) < i, 'block 4 follows block 3');
  assert.ok(css.indexOf('.map-menu button+button{border-top:1px solid var(--map-line)}') < i, 'it comes after the .map-menu rules it overrides (same specificity: the later wins)');
  assert.ok(!/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i.test(want), 'tokens only');
  assert.deepEqual(namedColours(want), [], 'no named colours');
  assert.ok(css.indexOf(START_D) === css.lastIndexOf(START_D), 'ported once');
});
test('port D styles every menu class the view builds', () => {
  const block = menuBoard.split('\n').slice(104, 130).join('\n');
  for (const c of ['map-cm', 'map-cm-h', 'map-cm-name', 'map-cm-reg', 'map-cm-sub', 'map-cm-body', 'map-cm-why', 'map-key', 'map-cm-more', 'map-cm-sep', 'map-cm-ch', 'map-cm-back']) assert.ok(block.includes(`.${c}`), `.${c} is in port D`);
  assert.ok(css.includes(block), 'main.css holds the block');
});

// ---- follow-up port E: the result toast (board-route-menu-2026-11-03.html, section "(2) NEW plugin CSS to port", the toast part) -------------------------------
const START_E = '/* ===== follow-up port E (board-route-menu-2026-11-03.html lines 131-140), byte for byte ===== */\n';
const END_E = '\n/* ===== end follow-up port E ===== */\n';
test('follow block 5 (the toast) is the board CSS byte for byte, after port D', () => {
  const lines = menuBoard.split('\n');
  const want = lines.slice(130, 140).join('\n');
  assert.ok(want.startsWith('.map-toast{position:absolute') && want.endsWith('.map-toast-acts{display:flex;flex-wrap:wrap;gap:6px;padding-left:24px}'), 'lines 131-140 of the board');
  const i = css.indexOf(START_E), j = css.indexOf(END_E);
  assert.ok(i > 0 && j > i, 'the markers are in main.css');
  assert.equal(css.slice(i + START_E.length, j), want);
  assert.ok(css.indexOf(END_D) < i, 'block 5 follows block 4');
  assert.ok(!/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i.test(want.replace('rgba(0,0,0,.35)', '')), 'tokens only; the board shadow rgba(0,0,0,.35) is the one the menu and card already use');
  assert.deepEqual(namedColours(want), [], 'no named colours');
  assert.ok(css.indexOf(START_E) === css.lastIndexOf(START_E), 'ported once');
});
test('port E styles every toast class the view builds', () => {
  const block = menuBoard.split('\n').slice(130, 140).join('\n');
  for (const c of ['map-toast', 'map-toast-row', 'map-toast-acts', 'map-ib', 'map-res']) assert.ok(block.includes(`.${c}`), `.${c} is in port E`);
  assert.ok(css.includes(block), 'main.css holds the block');
});

// ---- follow-up port G: system areas (board-map-areas-2026-11-14b.html, the block "areas CSS") ---------------------------------------------------------------------
const areasBoard = here('design/board-map-areas-2026-11-14b.html');
const START_G = '/* ===== follow-up port G (board-map-areas-2026-11-14b.html, "areas CSS"), byte for byte ===== */\n';
const END_G = '/* ===== end follow-up port G ===== */\n';
test('port G is the board\'s areas CSS, byte for byte, once, with no board scaffolding', () => {
  const lines = areasBoard.split('\n');
  const from = lines.findIndex(l => l.startsWith('/* ===== areas CSS')), to = lines.findIndex(l => l.startsWith('/* ===== board scaffolding'));
  assert.ok(from > 0 && to > from);
  const want = lines.slice(from + 1, to).filter(l => l.trim() !== '').join('\n') + '\n';
  assert.ok(want.startsWith('.map{\n  --map-heat-1:') && want.includes('.map-card-row .map-sw{'), 'the block is the board\'s');
  const i = css.indexOf(START_G), j = css.indexOf(END_G);
  assert.ok(i > 0 && j > i && css.slice(i + START_G.length, j) === want, 'the ported block equals the board\'s');
  assert.equal(css.split(START_G).length - 1, 1, 'ported once');
  assert.ok(css.indexOf('/* ===== end follow-up port E') < i, 'after port E');
  assert.ok(!want.includes('bd-'));
});
test('port G defines every area token the canvas reads, and styles every class the views build', () => {
  const block = css.slice(css.indexOf(START_G), css.indexOf(END_G));
  for (const k of ['heat', 'cool', 'div']) for (let n = 1; n <= 5; n++) assert.ok(new RegExp(`--map-${k}-${n}:#`).test(block), `--map-${k}-${n}`);
  for (const c of ['map-legend', 'map-legend-name', 'map-scale', 'map-sw', 'map-scale-ends', 'map-layer-skip']) assert.ok(block.includes(`.${c}`), c);
});

// ---- follow-up port H: connections (board-map-connections-2026-12-19.html) ----------------------------------------------
const connBoard = here('design/board-map-connections-2026-12-19.html');
const zzBoard = here('design/board-map-zarzakh-2026-12-22.html');
const START_H = '/* ===== follow-up port H (board-map-connections-2026-12-19.html, "connections CSS"), byte for byte ===== */\n';
const END_H = '/* ===== end follow-up port H ===== */\n';
test('the board copy matches its pin', () => {
  assert.equal(createHash('sha256').update(readFileSync(new URL('../../design/board-map-connections-2026-12-19.html', import.meta.url))).digest('hex'),
    '82d7cb47f9568bfd212ad27d346a290c2fd9b26caa82ac4fabe66f7c4266d216');
});
test('the Zarzakh board copy matches its pin', () => {
  assert.equal(createHash('sha256').update(readFileSync(new URL('../../design/board-map-zarzakh-2026-12-22.html', import.meta.url))).digest('hex'),
    'cf7980a792495def6275ef3d9c7aad351f744dbc7e99cad60d1920e8b3d76c06');
});
test('port H is the board\'s connections CSS, byte for byte, once, with no board scaffolding', () => {
  const lines = connBoard.split('\n');
  const from = lines.findIndex(l => l.startsWith('/* ===== connections CSS')), to = lines.findIndex(l => l.startsWith('/* ===== board scaffolding'));
  assert.ok(from > 0 && to > from);
  const want = lines.slice(from + 1, to).filter(l => l.trim() !== '').join('\n') + '\n';
  assert.ok(want.startsWith('.map{--map-conn:') && want.includes('.map-layer-hidden{'), 'the block is the board\'s');
  const i = css.indexOf(START_H), j = css.indexOf(END_H);
  assert.ok(i > 0 && j > i && css.slice(i + START_H.length, j) === want, 'the ported block equals the board\'s');
  assert.equal(css.split(START_H).length - 1, 1, 'ported once');
  assert.ok(css.indexOf('/* ===== end follow-up port G') < i, 'after port G');
  assert.ok(!want.includes('bd-'));
});
test('the .map-go colour rule is the board\'s: dark text on the accent, white on light, a disabled state', () => {
  const block = css.slice(css.indexOf(START_H), css.indexOf(END_H));
  for (const r of ['.map button.map-go{color:var(--map-bg)}', '.map[data-scheme="light"] button.map-go{color:#fff}', '.map button.map-go:hover{filter:none;box-shadow:inset 0 0 0 2px var(--map-bg)}',
    '.map button.map-go:disabled{background:var(--map-surface);border-color:var(--map-line);color:var(--map-text-muted);cursor:default;box-shadow:none}']) assert.ok(block.includes(r), r);
});
test('the wormhole and copy symbols are in main.html byte for byte', () => {
  for (const sym of ['wormhole', 'copy']) {
    const m = new RegExp(`<symbol id="map-i-${sym}".*?</symbol>`).exec(connBoard);
    assert.ok(m && html.includes(m[0]), `the ${sym} symbol is in main.html byte for byte`);
  }
});

test('the Fly through Zarzakh row and its hint are in main.html between the bridge note and the avoid list', () => {
  const at = (s: string): number => { const i = html.indexOf(s); assert.ok(i >= 0, s); return i; };
  const row = at('data-t="route-zarzakh"');
  assert.ok(at('data-t="route-jb-detail"') < row && row < at('id="r0-zarzakh-hint"') && at('id="r0-zarzakh-hint"') < at('data-t="route-avoid"'));
});
