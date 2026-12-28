// The shipped page is the design board's plugin part, byte for byte: the CSS block and the icon sprite are cut out of the snapshot and compared.
// The views declare every hook, class and state they write (HOOKS, CLASSES, STATES); each must be in the board's comment block, and the board lists nothing they do not know.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { themeVars } from '../src/logic/theme.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const snap = read('design', 'plugin-intel-html-2026-11-01.html');

const STYLE_FROM = '<style>\n';
const STYLE_TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
function pluginCss(): string {
  const a = snap.indexOf(STYLE_FROM), b = snap.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the snapshot has its plugin CSS block');
  return snap.slice(a + STYLE_FROM.length, b) + '\n';
}
// The sprite is the views board's (the plugin snapshot's symbols plus in-i-down for the Roam sort buttons).
function sprite(): string {
  const a = p2.indexOf('<svg class="in-sprite"'), b = p2.indexOf('</svg>', a);
  assert.ok(a >= 0 && b > a, 'the P2 board has its sprite');
  assert.ok(p2.slice(a, b).includes('<symbol id="in-i-down" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></symbol>'));
  return p2.slice(a, b + '</svg>'.length);
}
const listed = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(snap);
  assert.ok(m, `the snapshot lists ${label}`);
  return m[1].trim().split(/\s+/);
};
const BOARD_CLASSES = new Set(listed('Classes used \\(in-\\*\\)'));
const BOARD_HOOKS = new Set(listed('data-t hooks \\(tests select these\\)'));
const BOARD_STATES = new Set(listed('data-state values'));

// The views board (board-intel-p2-2026-11-14e): the plugin CSS above is repeated in it unchanged; its own block is new. All four tabs are ported.
const p2 = read('design', 'board-intel-p2-2026-11-14e.html');
const p2listed = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(p2);
  assert.ok(m, `the P2 board lists ${label}`);
  return m[1].trim().split(/\s+/);
};
const P2_CLASSES = new Set([...p2listed('Classes added \\(in-\\*\\)'), ...p2listed('Classes reused from plugin-intel.html')]);
// The ids the board lists (id="..." in its comment block): they are ids, not classes.
const P2_IDS = new Set([...p2.slice(0, p2.indexOf('<html')).matchAll(/\bid="(in-[a-z-]+)"/g)].map(m => m[1]));
const P2_HOOKS = new Set(p2listed('data-t hooks \\(tests select these\\)'));
// The board's own parenthetical ("(cut on camps-banner, ...)") says where a value is used; it is not a list of values.
const P2_STATES = new Set(p2listed('data-state values').join(' ').replace(/\([^)]*\)/g, '').trim().split(/\s+/).map(x => x.replace(/;$/, '')).filter(x => x !== 'on' && !x.startsWith('.')));
const P2_FROM = '/* ===== views CSS (new, ported byte for byte): reads only --in-* ===== */';
const P2_TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
const p2Css = (): string => { const a = p2.indexOf(P2_FROM), b = p2.indexOf(P2_TO); assert.ok(a >= 0 && b > a, 'the P2 board has its CSS block'); return p2.slice(a, b); };

test('the P2 board is the Artifact version this port was made from: version 1794682686-c858, with the state pickers, the trimmed banners and the four-state ladder', () => {
  assert.match(p2.split('\n')[0], /^<!-- source: claude-design-artifact design-system version 1794682686-c858 project\/eve-cyno\/project\/board-intel-p2\.html sha256 73dccc421db054eb191449dc58ad309a7ba322a15afe08f5bde19d2078aebc03 -->$/);
  assert.equal(createHash('sha256').update(p2.slice(p2.indexOf('\n') + 1)).digest('hex'), '73dccc421db054eb191449dc58ad309a7ba322a15afe08f5bde19d2078aebc03', 'the snapshot holds the Artifact file byte for byte after line 1');
  assert.ok(P2_STATES.has('bad_jumps'), 'the board lists the bad_jumps state');
  assert.ok(P2_STATES.has('out_of_date'), 'the board lists the out_of_date state');
  assert.ok(!P2_STATES.has('possible_camp') && P2_STATES.has('gank'), 'the board has four camp states');
  assert.ok(!p2Css().includes('possible_camp'));
  assert.ok(p2Css().includes('.in-check:has(input:disabled){opacity:.45;cursor:default}'));
});

test('the snapshot is the one this port was made from (30 hooks)', () => {
  assert.match(snap.split('\n')[0], /version 1793562992-b8a9 /);
  assert.equal(BOARD_HOOKS.size, 30);
});

// The legal footer (board-legal-footers-2026-11-10, L-IN) is a later board: its rule follows the snapshot CSS.
const legalBoard = readFileSync(join(root, '..', '..', 'docs', 'open_design_sync', 'board-legal-footers-2026-11-10.html'), 'utf8');
const legalRules = legalBoard.split('\n').filter(l => l.startsWith('.in-legal{'));

// The motion board (board-intel-motion): its plugin block is the delta, ported after the views block; it repeats plugin-intel.html rules only in its board-only `bd-base` block.
const motion = read('design', 'board-intel-motion-2026-11-16.html');
const MOTION_SHA = 'c77222c33f47dac51e6404acc6c23c2a0fccca09d8b6a0598627964e7e6f2ab9';
const motionCss = (): string => {
  const a = motion.indexOf(STYLE_FROM), b = motion.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the motion board has its plugin CSS block');
  return motion.slice(a + STYLE_FROM.length, b);
};
const motionListed = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(motion);
  assert.ok(m, `the motion board lists ${label}`);
  return m[1].trim().split(/\s+/);
};

test('the motion board is the Artifact version this port was made from: version 1794793094-3543', () => {
  assert.match(motion.split('\n')[0], /^<!-- source: claude-design-artifact design-system version 1794793094-3543 project\/eve-cyno\/project\/board-intel-motion\.html sha256 c77222c33f47dac51e6404acc6c23c2a0fccca09d8b6a0598627964e7e6f2ab9 -->$/);
  assert.equal(createHash('sha256').update(motion.slice(motion.indexOf('\n') + 1)).digest('hex'), MOTION_SHA, 'the snapshot holds the Artifact file byte for byte after line 1');
  const css = motionCss();
  for (const k of ['in-in', 'in-mark', 'in-ring', 'in-ring-b']) assert.ok(css.includes(`@keyframes ${k}{`), k);
  assert.ok(css.includes('.in-row[data-new]{animation:in-in var(--in-dur-1) linear}'));
  assert.ok(css.includes('@media (prefers-reduced-motion:reduce){.in-root:not([data-motion])'), 'the system setting decides while no level is written');
  assert.deepEqual(motionListed('data-t hooks \\(tests select these\\)').slice(0, 1), ['none']);
});

test('the views write only the data attributes the motion board lists (data-motion, data-new, data-rev)', () => {
  const others = new Set(motionListed('Other data attributes').filter(x => x.startsWith('data-')));
  for (const d of ['data-motion', 'data-new', 'data-rev']) assert.ok(others.has(d), d);
  const found = new Set([...code(views).matchAll(/['"]data-([a-z-]+)['"]/g)].map(m => `data-${m[1]}`));
  assert.ok(found.has('data-new') && found.has('data-rev'), 'the feed writes both marks');
  assert.deepEqual([...found].filter(d => d === 'data-motion'), [], 'data-motion is the page root\'s, written by main.ts through applyMotion');
});

test('static/main.css is the snapshot plugin CSS, byte for byte, then the legal board rule, then the P2 views block, then the motion block', () => {
  const css = read('static', 'main.css');
  const base = pluginCss();
  assert.ok(css.startsWith(base), 'the snapshot CSS comes first, unchanged');
  assert.equal(legalRules.length, 1);
  assert.equal(css.slice(base.length), '\n/* ===== board: legal footers 2026-11-10 (board-legal-footers-2026-11-10.html, ported byte for byte) ===== */\n' + legalRules.join('\n') + '\n' + '\n' + p2Css() + '\n' + '\n/* ===== board: motion 2026-11-16 (board-intel-motion-2026-11-16.html, ported byte for byte) ===== */\n' + motionCss() + '\n');
});

test('static/main.html carries the sprite byte for byte, links the CSS and the module, and the root is #in-root.in-root', () => {
  const html = read('static', 'main.html');
  assert.ok(html.includes(sprite()), 'sprite');
  assert.match(html, /<link rel="stylesheet" href="main\.css">/);
  assert.match(html, /<script type="module" src="pages\/main\.js"><\/script>/);
  assert.match(html, /<div id="in-root" class="in-root"><\/div>/);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]).filter(id => !id.startsWith('in-i-'));
  assert.deepEqual(ids, ['in-root'], 'no id other than in-root and the sprite symbols');
  assert.ok(!/\sstyle="/.test(html), 'the plugin markup has no inline style attribute');
});

const views = ['feedview.ts', 'bandview.ts', 'pasteview.ts', 'killsview.ts', 'campsview.ts', 'routeview.ts', 'roamview.ts', 'tabs.ts', 'dom.ts'].map(f => read('src', 'pages', f)).join('\n');
test('the legal footer file invents no class beyond the one of the legal board', () => {
  const legalSrc = read('src', 'pages', 'legal.ts').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const used = new Set([...legalSrc.matchAll(/\bin-[a-z][a-z0-9-]*/g)].map(m => m[0]));
  assert.deepEqual([...used], ['in-legal']);
  const clsValues = [...legalSrc.matchAll(/cls:\s*'([^']+)'/g)].flatMap(m => m[1]!.split(/\s+/));
  assert.deepEqual(clsValues, ['in-legal'], 'the footer element carries only the board class');
  assert.equal(legalRules.length, 1);
  assert.ok(legalRules[0]!.startsWith('.in-legal{'), 'the class is the one the legal board draws');
});

const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const declared = (name: string): string[] => [...views.matchAll(new RegExp(`const ${name} = \\[([^\\]]*)\\]`, 'g'))].flatMap(m => [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]));

test('the views invent no class, no data-t hook and no data-state value', () => {
  for (const c of declared('CLASSES')) assert.ok(BOARD_CLASSES.has(c) || P2_CLASSES.has(c), `class ${c} is not on a board`);
  for (const h of declared('HOOKS')) assert.ok(BOARD_HOOKS.has(h) || P2_HOOKS.has(h), `hook ${h} is not on a board`);
  for (const s of declared('STATES')) assert.ok(BOARD_STATES.has(s) || P2_STATES.has(s), `state ${s} is not on a board`);
  const classes = new Set(declared('CLASSES')), hooks = new Set(declared('HOOKS')), states = new Set(declared('STATES'));
  const src = code(views).replace(/--in-[a-z0-9-]*/g, '').replace(/const (HOOKS|CLASSES|STATES) = \[[^\]]*\];/g, '');
  for (const m of src.matchAll(/\bin-[a-z][a-z0-9-]*/g)) {
    if (m[0].startsWith('in-i-') || P2_IDS.has(m[0])) continue;
    assert.ok(classes.has(m[0]), `class ${m[0]} is used but not declared`);
  }
  for (const m of src.matchAll(/\bt: '([^']+)'/g)) assert.ok(hooks.has(m[1]), `hook ${m[1]} is used but not declared`);
  for (const m of src.matchAll(/\bstate: '([^']+)'/g)) assert.ok(states.has(m[1]), `state ${m[1]} is used but not declared`);
  for (const m of src.matchAll(/'data-state', '([a-z-]+)'/g)) assert.ok(states.has(m[1]), `data-state ${m[1]}`);
});

test('the views draw every hook of the board and the board lists nothing they do not know', () => {
  // Everything of plugin-intel.html is drawn; whatever else is declared is from the views board (all four tabs are ported).
  const hooks = new Set(declared('HOOKS')), classes = new Set(declared('CLASSES')), states = new Set(declared('STATES'));
  for (const h of BOARD_HOOKS) assert.ok(hooks.has(h), `hook ${h} is never drawn`);
  for (const c of BOARD_CLASSES) if (c !== 'in-root' && c !== 'in-sprite') assert.ok(classes.has(c), `class ${c} is never used`);
  for (const s of BOARD_STATES) assert.ok(states.has(s), `state ${s} is never set`);
});

test('every hook, class and state of the P2 board is drawn (all four tabs exist)', () => {
  const hooks = new Set(declared('HOOKS')), classes = new Set(declared('CLASSES')), states = new Set(declared('STATES'));
  assert.equal(P2_HOOKS.size, 47, 'the board lists 47 hooks');
  for (const h of ['camps-states', 'route-avoid-states', 'roam-avoid-states']) assert.ok(P2_HOOKS.has(h), h);
  for (const h of P2_HOOKS) assert.ok(hooks.has(h), `hook ${h} is never drawn`);
  for (const c of p2listed('Classes added \\(in-\\*\\)')) assert.ok(classes.has(c), `class ${c} is never used`);
  for (const s of P2_STATES) assert.ok(states.has(s), `state ${s} is never set`);
});

test('the views set only data attributes the board lists', () => {
  const others = new Set(listed('Other data attributes').filter(x => x.startsWith('data-')));
  const found = new Set([...code(views).matchAll(/['"]data-([a-z-]+)['"]|\bdata-([a-z-]+)=/g)].map(m => `data-${m[1] ?? m[2]}`));
  const p2others = new Set(p2listed('Other data attributes').filter(x => x.startsWith('data-')));
  // data-off is in the board's Keep-attached block (spec and CSS rule), not in its attribute list.
  const specified = new Set(p2.includes('The inactive ones carry data-off (no value)') ? ['data-off'] : []);
  const motionOthers = new Set(motionListed('Other data attributes').filter(x => x.startsWith('data-')));
  for (const d of found) assert.ok(d === 'data-t' || d === 'data-state' || others.has(d) || p2others.has(d) || motionOthers.has(d) || specified.has(d), d);
});

test('chat text only ever goes through textContent', () => {
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(code(views)));
});

test('themeVars sets each variable the plugin CSS reads', () => {
  const t = { colors: { window: 'a', background: 'b', surface: 'c', raised: 'd', line: 'e', text: 'f', textMuted: 'g', textDim: 'h', ok: 'i', warn: 'j', bad: 'k', own: 'l' }, radius: 2, fonts: { display: 'm', body: 'n', mono: 'o' }, scheme: 'dark', density: 'normal' } as unknown as ThemeInfo;
  const vars = themeVars(t);
  assert.equal(vars['--in-radius'], '2px');
  const read = new Set([...pluginCss().matchAll(/var\((--in-[a-z-]+)/g)].map(m => m[1]));
  read.delete('--in-dot');   // set by the CSS itself
  for (const v of read) assert.ok(v in vars, v);
});
