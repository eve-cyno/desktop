// The shipped page is the design board's plugin part, byte for byte: the CSS block and the icon sprite are cut out of the snapshot and compared.
// The view declares every hook, class and state it writes in lists (HOOKS, CLASSES, STATES); each must be in the board's comment block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const snap = read('design', 'plugin-aichat-html-2026-11-13.html');

const STYLE_FROM = '<style>\n';
const STYLE_TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
function pluginCss(): string {
  const a = snap.indexOf(STYLE_FROM), b = snap.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the snapshot has its plugin CSS block');
  return snap.slice(a + STYLE_FROM.length, b) + '\n';
}
function sprite(): string {
  const a = snap.indexOf('<svg class="ac-sprite"'), b = snap.indexOf('</svg>', a);
  assert.ok(a >= 0 && b > a, 'the snapshot has its sprite');
  return snap.slice(a, b + '</svg>'.length);
}
const listed = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(snap);
  assert.ok(m, `the snapshot lists ${label}`);
  return m[1].trim().split(/\s+/);
};

const BOARD_CLASSES = new Set(listed('Classes used \\(ac-\\*\\)'));
const BOARD_HOOKS = new Set(listed('data-t hooks \\(tests select these\\)'));
const BOARD_STATES = new Set(listed('data-state values'));
const BOARD_CODES = new Set(listed('data-code values'));
const BOARD_NOTICES = new Set(listed('data-notice values'));

test('the snapshot is the one this port was made from (68 hooks)', () => {
  // 2026-11-13 is the Artifact file itself (it carries the Fit tools' copy rows and the export boards); line 1 is the pin line, the sha is of lines 2..end.
  const sha = createHash('sha256').update(snap.slice(snap.indexOf('\n') + 1)).digest('hex');
  assert.ok(snap.split('\n')[0].includes(`sha256 ${sha} `), 'line 1 carries the sha256 of lines 2..end');
  assert.match(snap.split('\n')[0], /^<!-- source: claude-design-artifact design-system version 1794530520-20c4 project\/eve-cyno\/project\/plugin-aichat\.html sha256 [0-9a-f]{64} -->$/);
  assert.equal(BOARD_HOOKS.size, 68);
});

// The legal footer (board-legal-footers-2026-11-10, L-AC) is a later board: its class is not in the snapshot's list and its rules follow the snapshot CSS.
const LEGAL_CLASSES = ['ac-legal'];
const legalBoard = readFileSync(join(root, '..', '..', 'docs', 'open_design_sync', 'board-legal-footers-2026-11-10.html'), 'utf8');
const legalRules = legalBoard.split('\n').filter((l) => l.startsWith('.ac-legal{') || l.startsWith('.ac-root[data-density="compact"] .ac-legal{'));

// The motion delta board (2026-11-16) is a second snapshot: its plugin CSS block follows the legal rules.
const motionSnap = read('design', 'board-aichat-motion-2026-11-16.html');
function motionCss(): string {
  const a = motionSnap.indexOf(STYLE_FROM), b = motionSnap.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the motion snapshot has its plugin CSS block');
  return motionSnap.slice(a + STYLE_FROM.length, b) + '\n';
}

test('the motion snapshot is the approved delta board (version 3543)', () => {
  const sha = createHash('sha256').update(motionSnap.slice(motionSnap.indexOf('\n') + 1)).digest('hex');
  assert.equal(sha, '02b91535b78fcb505b9402b656ab2b35741446d238bc0ef7537fdd0a5f9e84c5');
  assert.equal(motionSnap.split('\n')[0], `<!-- source: claude-design-artifact design-system version 1794793094-3543 project/eve-cyno/project/board-aichat-motion.html sha256 ${sha} -->`);
  // The delta adds no hook, no class and no state: the view's lists stay inside the base board's.
  assert.match(motionSnap, /^data-t hooks \(tests select these\): none new/m);
  for (const c of ['ac-step', 'ac-foot', 'ac-caret']) assert.ok(BOARD_CLASSES.has(c), c);
});

test('static/main.css is the snapshot plugin CSS, byte for byte, then the legal board rules, then the motion board block', () => {
  const css = read('static', 'main.css');
  const base = pluginCss();
  assert.ok(css.startsWith(base), 'the snapshot CSS comes first, unchanged');
  const legal = '\n/* ===== board: legal footers 2026-11-10 (board-legal-footers-2026-11-10.html, ported byte for byte) ===== */\n' + legalRules.join('\n') + '\n';
  assert.equal(css.slice(base.length), legal + '\n/* ===== board: motion 2026-11-16 (board-aichat-motion-2026-11-16.html, ported byte for byte) ===== */\n' + motionCss());
});

test('static/main.html carries the sprite byte for byte, links the CSS and the module, and the root is #ac-root.ac-root with a density', () => {
  const html = read('static', 'main.html');
  assert.ok(html.includes(sprite()), 'sprite');
  assert.match(html, /<link rel="stylesheet" href="main\.css">/);
  assert.match(html, /<script type="module" src="pages\/main\.js"><\/script>/);
  assert.match(html, /<div id="ac-root" class="ac-root" data-density="normal"><\/div>/);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]).filter((id) => !id.startsWith('ac-i-'));
  assert.deepEqual(ids, ['ac-root'], 'no id other than ac-root and the sprite symbols');
  assert.ok(!/\sstyle="/.test(html), 'the plugin markup has no inline style attribute');
});

const view = read('src', 'pages', 'chatview.ts');
const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const declared = (name: string): string[] => {
  const m = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(view);
  assert.ok(m, `chatview.ts declares ${name}`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
};

test('the view invents no class, no data-t hook and no data-state value', () => {
  for (const c of declared('CLASSES')) assert.ok(BOARD_CLASSES.has(c) || LEGAL_CLASSES.includes(c), `class ${c} is not on the board`);
  for (const h of declared('HOOKS')) assert.ok(BOARD_HOOKS.has(h), `hook ${h} is not on the board`);
  for (const s of declared('STATES')) assert.ok(BOARD_STATES.has(s), `state ${s} is not on the board`);
  const classes = new Set(declared('CLASSES')), hooks = new Set(declared('HOOKS')), states = new Set(declared('STATES'));
  const src = code(view).replace(/--ac-[a-z0-9-]*/g, '');
  for (const m of src.matchAll(/\bac-[a-z][a-z0-9-]*/g)) {
    if (m[0].startsWith('ac-i-')) continue; // a sprite symbol is written as `#ac-i-${name}`
    assert.ok(classes.has(m[0]) && (BOARD_CLASSES.has(m[0]) || LEGAL_CLASSES.includes(m[0])), `class ${m[0]} is used but not declared or not on the board`);
  }
  for (const m of src.matchAll(/\bt: '([^']+)'/g)) assert.ok(hooks.has(m[1]), `hook ${m[1]} is used but not declared`);
  for (const m of src.matchAll(/\bstate: '([^']+)'/g)) assert.ok(states.has(m[1]), `state ${m[1]} is used but not declared`);
  for (const m of src.matchAll(/'data-state', '([a-z_]+)'/g)) assert.ok(states.has(m[1]), `data-state ${m[1]}`);
});

test('the view draws every hook of the board and the board lists nothing the view does not know', () => {
  assert.deepEqual([...new Set(declared('HOOKS'))].sort(), [...BOARD_HOOKS].sort());
  assert.deepEqual([...new Set(declared('CLASSES'))].filter((c) => !LEGAL_CLASSES.includes(c)).sort(), [...BOARD_CLASSES].filter((c) => c !== 'ac-root' && c !== 'ac-sprite').sort());
});

test('there is no hook for a map action or a share control (D-C, D8)', () => {
  for (const h of [...BOARD_HOOKS, ...declared('HOOKS')]) assert.ok(!/map|share|action/.test(h), h);
  assert.ok(!/actionsFor|registerAction/.test(code(view)), 'the view draws no action: the board has no place for one');
});

test('the view sets only data attributes the board lists, with values from its lists', () => {
  const others = new Set(listed('Other data attributes').filter((x) => x.startsWith('data-')));
  const found = new Set([...code(view).matchAll(/['"]data-([a-z-]+)['"]|\bdata-([a-z-]+)=/g)].map((m) => `data-${m[1] ?? m[2]}`));
  for (const d of found) assert.ok(d === 'data-t' || d === 'data-state' || others.has(d), d);
  for (const c of ['no_provider', 'cap_reached', 'provider_unreachable', 'provider_rejected', 'model_unsupported', 'not_started']) assert.ok(BOARD_CODES.has(c), c);
  for (const n of ['trimmed', 'no_tools', 'quota', 'step_limit', 'max_tokens', 'fit_unavailable', 'claude_cli_refused']) assert.ok(BOARD_NOTICES.has(n), n);
});
