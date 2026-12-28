// The shipped overlay page is the design board's plugin part, byte for byte: the CSS block and the icon sprite are cut out of the snapshot and compared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS_SUB, HOSTGROUPS, backupLine } from '../src/logic/settingstext.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const snap = read('design', 'plugin-multiclient-overlay-html-2026-11-03.html');

const STYLE_FROM = '<style>\n';
const STYLE_TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
function pluginCss(): string {
  const a = snap.indexOf(STYLE_FROM), b = snap.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the snapshot has its plugin CSS block');
  return snap.slice(a + STYLE_FROM.length, b) + '\n';
}
function sprite(): string {
  const a = snap.indexOf('<svg class="mc-sprite"'), b = snap.indexOf('</svg>', a);
  assert.ok(a >= 0 && b > a, 'the snapshot has its sprite');
  return snap.slice(a, b + '</svg>'.length);
}
const listed = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(snap);
  assert.ok(m, `the snapshot lists ${label}`);
  return m[1].trim().split(/\s+/);
};

// ---- group A boards (2026-11-14): delta boards that append rules to the snapshot's plugin CSS block -----------------------
const ARTIFACT_VERSION = '1794615915-6048';
const GROUPA = {
  settings: { file: 'board-group-a-settings-2026-11-14.html', path: 'plugin-multiclient-group-a-settings.html', sha: '8a91d1af42d1a1a60edec1d539da1eab2a439fd52afb8ec5d82d1bae1185a3c3' },
  overlay: { file: 'board-group-a-overlay-2026-11-14.html', path: 'plugin-multiclient-group-a-overlay.html', sha: 'd496e9c6e2e088930350816ca05dcdf681f18700b4a642c613460693189a5aaa' },
};
const groupABoard = (k: keyof typeof GROUPA): string => read('design', GROUPA[k].file);
// The board's plugin CSS block must start with the base snapshot block byte for byte, so the board can only append; the appended rules are what follows.
function groupACss(k: keyof typeof GROUPA, base: string): string {
  const b = groupABoard(k);
  const from = b.indexOf(STYLE_FROM), to = b.indexOf(STYLE_TO);
  assert.ok(from >= 0 && to > from, `the ${k} group A board has its plugin CSS block`);
  const block = b.slice(from + STYLE_FROM.length, to) + '\n';
  assert.ok(block.startsWith(base), `the ${k} group A board starts with its base snapshot CSS byte for byte`);
  const added = block.slice(base.length);
  assert.ok(added.startsWith('/* ===== board: group A 2026-11-14 ('), `the ${k} board appends its group A block`);
  return added;
}
const OVERLAY_GROUPA_CSS = groupACss('overlay', pluginCss());

// ---- mc-rest boards (2026-11-17): delta boards that append one more block after the group A block --------------------------
// Line 1 carries the sha256 of the bytes after line 1 (the convention of the group A snapshots).
// The overlay board was revised (corner ticks in --mc-text with a --mc-bg under-stroke); the settings board did not change.
const MCREST = {
  settings: { file: 'board-mc-rest-settings-2026-11-17.html', path: 'plugin-multiclient-mc-rest-settings.html', version: '1794954987-9d01', sha: 'e52eccbcd1f4734e1b49e0c95854ee4c5921f03098707d66addfb14983702638' },
  overlay: { file: 'board-mc-rest-overlay-2026-11-17.html', path: 'plugin-multiclient-mc-rest-overlay.html', version: '1794956271-37cf', sha: '36a4671f49bb61506f0482c5d1ba90cb1072bbaaebf1db86f0b34399d3d7e9fd' },
};
const mcRestBoard = (k: keyof typeof MCREST): string => read('design', MCREST[k].file);
// The board's plugin CSS block must start with the base block and the group A block byte for byte (so it can only append); the mc-rest block is what follows.
function mcRestCss(k: keyof typeof MCREST, base: string): string {
  const b = mcRestBoard(k);
  const from = b.indexOf(STYLE_FROM), to = b.indexOf(STYLE_TO);
  assert.ok(from >= 0 && to > from, `the ${k} mc-rest board has its plugin CSS block`);
  const block = b.slice(from + STYLE_FROM.length, to) + '\n';
  assert.ok(block.startsWith(base), `the ${k} mc-rest board starts with its base and group A CSS byte for byte`);
  const added = block.slice(base.length);
  assert.ok(added.startsWith('/* ===== board: mc-rest 2026-11-17 ('), `the ${k} board appends its mc-rest block`);
  return added;
}
const listedMR = (k: keyof typeof MCREST, label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(mcRestBoard(k));
  assert.ok(m, `the ${k} mc-rest board lists ${label}`);
  return m[1].trim().split(/\s+/);
};
const OVERLAY_MCREST_CSS = mcRestCss('overlay', pluginCss() + OVERLAY_GROUPA_CSS);

// ---- motion board (2026-11-18). A delta board that REPLACES one rule of the base (overlay.css:54, the unconditional @media kill of the alert pulse) and appends its block ----
const MOTION = { file: 'board-motion-2026-11-18.html', path: 'board-multiclient-motion.html', version: '1795032757-8b6a', sha: '76b4a80b591237b8c183fde9d96aa25e2403611f8dac895ef2c2512a3fc3c2e5' };
const motionBoard = read('design', MOTION.file);
// overlay.css keeps its `.mc-ovb-c{...transition:opacity .12s}` and the `@media (prefers-reduced-motion:reduce){.mc-ovb-c{transition:none}}` rule (about lines 77 and 101) as the base: they are dead code, since the board's later
// rules win at every level (the token transition, and the :not([data-motion]) rule for the system setting). They stay, byte for byte, so the base is not edited.
const REPLACED = '@media (prefers-reduced-motion:reduce){.mc-ov[data-level="alert"][data-state] .mc-ov-frame{animation:none}}\n';
function motionCss(): string {
  const from = motionBoard.indexOf(STYLE_FROM), to = motionBoard.indexOf(STYLE_TO);
  assert.ok(from >= 0 && to > from, 'the motion board has its plugin CSS block');
  const block = motionBoard.slice(from + STYLE_FROM.length, to) + '\n';
  assert.ok(block.startsWith('/* ===== plugin CSS (ported byte for byte): reads only --mc-*. Delta of 2026-11-18: motion'), 'the motion board block');
  return block;
}
const listedMO = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(motionBoard);
  assert.ok(m, `the motion board lists ${label}`);
  return m[1].trim().split(/\s+/);
};
const OVERLAY_BASE = pluginCss() + OVERLAY_GROUPA_CSS + OVERLAY_MCREST_CSS;

// ---- inset frame board (2026-11-26): the highlight ring moves from the thumbnail page to the frame layer (.mc-ovb) and is drawn INSET over the picture ----
// The line-1 sha256 pins the file.
const INSET = { file: 'board-inset-frame-2026-11-26.html', path: 'board-multiclient-inset-frame.html', version: '221', sha: '9764bd17bcbfb047f636bcb2b56a19e68a672603274e7c8e1260d13fd66554d3' };
const insetBoard = read('design', INSET.file);
function insetCss(): string {
  const from = insetBoard.indexOf(STYLE_FROM), to = insetBoard.indexOf(STYLE_TO);
  assert.ok(from >= 0 && to > from, 'the inset board has its plugin CSS block');
  const block = insetBoard.slice(from + STYLE_FROM.length, to) + '\n';
  assert.ok(block.startsWith('/* ===== board: inset frame 2026-11-26 ('), 'the inset board block');
  return block;
}
const listedIN = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(insetBoard);
  assert.ok(m, `the inset board lists ${label}`);
  return m[1].trim().split(/\s+/);
};
// The edits the inset board makes to the base, each exact: a replacement must match once, a cut removes from one marker up to (not including) the next.
const INSET_EDITS: Array<['rep', string, string] | ['cut', string, string]> = [
  ['cut', '.mc-ov-frame{position:absolute;inset:0;', '.mc-ov-strip{position:absolute;left:'],
  ['rep', '.mc-ov-strip{position:absolute;left:var(--mc-hl-width,2px);right:var(--mc-hl-width,2px);', '.mc-ov-strip{position:absolute;left:0;right:0;'],
  ['rep', '{bottom:var(--mc-hl-width,2px)}', '{bottom:0}'],
  ['rep', '{top:var(--mc-hl-width,2px)}', '{top:0}'],
  ['cut', '/* The level rules come after the highlight rules', '@keyframes mc-fr-pulse'],
  ['rep', ';\n  --mc-fr-alert:var(--mc-st-alert);--mc-fr-attn:var(--mc-st-attn)}', '}'],
  ['rep', '--mc-ovb-top:var(--mc-hl-width,2px);--mc-ovb-bot:calc(var(--mc-hl-width,2px) + var(--mc-band,0px));', '--mc-ovb-top:0px;--mc-ovb-bot:var(--mc-band,0px);'],
  ['rep', '--mc-ovb-top:calc(var(--mc-hl-width,2px) + var(--mc-band,0px));--mc-ovb-bot:var(--mc-hl-width,2px)}', '--mc-ovb-top:var(--mc-band,0px);--mc-ovb-bot:0px}'],
  ['rep', 'max-width:calc(100% - 2 * var(--mc-hl-width,2px) - 8px)', 'max-width:calc(100% - 8px)'],
  ['rep', 'left:calc(var(--mc-hl-width,2px) + 4px)', 'left:4px'],
  ['rep', 'right:calc(var(--mc-hl-width,2px) + 4px)', 'right:4px'],
  ['rep', 'max-width:calc(50% - var(--mc-hl-width,2px) - 6px)', 'max-width:calc(50% - 6px)'],
  ['cut', '/* The selection cue never touches the frame border', '.mc-ov[data-selected="1"] .mc-ov-strip{box-shadow'],
  ['cut', '/* the alert frame keeps its 5 stepped pulses at Full only.', '/* overlay.css:102'],
];
function applyInsetEdits(css: string): string {
  let s = css;
  for (const [kind, a, b] of INSET_EDITS) {
    assert.equal(s.split(a).length, 2, `the inset edit start is in the base exactly once: ${a.slice(0, 50)}`);
    if (kind === 'rep') { s = s.replace(a, () => b); continue; }
    const i = s.indexOf(a), j = s.indexOf(b, i);
    assert.ok(j > i, `the inset cut end follows its start: ${b.slice(0, 50)}`);
    s = s.slice(0, i) + s.slice(j);
  }
  return s;
}
// The active-under-status board (2026-12-20): one rule after the inset frame group. Its style block also holds a copy of the rules it sits on ("as it stands"), which is not ported; only the block from its own marker to the scaffolding marker is.
const ACTIVE = { file: 'board-active-status-2026-12-20.html', path: 'board-multiclient-active-status-2026-12-20.html', version: '1797780521-4c4c', sha: '82ff68cb693a319386a51c95e17cc618f6003197bb05c5bdeba1d4cf82baee47' };
const activeBoard = read('design', ACTIVE.file);
const ACTIVE_FROM = '/* ===== board: active under status 2026-12-20 (';
function activeCss(): string {
  const from = activeBoard.indexOf(ACTIVE_FROM), to = activeBoard.indexOf(STYLE_TO);
  assert.ok(from >= 0 && to > from, 'the active board has its plugin CSS block');
  return activeBoard.slice(from, to) + '\n';
}
const OVERLAY_EXPECTED = ((): string => {
  assert.equal(OVERLAY_BASE.split(REPLACED).length, 2, 'the replaced rule is in the base exactly once');
  return applyInsetEdits(OVERLAY_BASE.replace(REPLACED, '') + motionCss()) + insetCss() + activeCss();
})();

test('the inset frame board carries the source line (Artifact version, path, sha256) and the rest still hashes to that sha256', () => {
  const nl = insetBoard.indexOf('\n');
  assert.equal(insetBoard.slice(0, nl), `<!-- source: claude-design-artifact design-system version ${INSET.version} project/eve-cyno/project/${INSET.path} sha256 ${INSET.sha} -->`);
  assert.equal(createHash('sha256').update(insetBoard.slice(nl + 1)).digest('hex'), INSET.sha);
});

test('the inset frame block: the ring covers the slot, the highlight width is only its border, nothing steps in by it and no .mc-ov-frame rule is left', () => {
  const css = read('static', 'overlay.css');
  assert.ok(css.includes('.mc-ovb-frame{--mc-fr-alert:var(--mc-st-alert);--mc-fr-attn:var(--mc-st-attn);position:absolute;inset:0;border:var(--mc-hl-width,2px) solid transparent;'));
  assert.ok(!/\.mc-ov-frame/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'no rule on the old thumbnail frame');
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[2].includes('--mc-hl-width')) assert.ok(m[1].includes('.mc-ovb-frame'), `only the ring reads --mc-hl-width: ${m[1].trim().slice(0, 80)}`);
  assert.ok(css.includes('@keyframes mc-fr-pulse'), 'the pulse keyframes stay');
});

test('the active-under-status board carries the source line (Artifact version, path, sha256) and the rest still hashes to that sha256', () => {
  const nl = activeBoard.indexOf('\n');
  assert.equal(activeBoard.slice(0, nl), `<!-- source: claude-design-artifact design-system version ${ACTIVE.version} project/eve-cyno/project/${ACTIVE.path} sha256 ${ACTIVE.sha} -->`);
  assert.equal(createHash('sha256').update(activeBoard.slice(nl + 1)).digest('hex'), ACTIVE.sha);
});

test('an active frame with the highlight on keeps the highlight colour in the gaps of its status ring: one ring, no pseudo-element, the other frames keep the ink', () => {
  const css = read('static', 'overlay.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = '.mc-ovb-frame[data-active="1"]:not([data-hl="0"])[data-level][data-state]{background:var(--mc-hl-color,#4aa3ff)}';
  assert.equal(css.split(rule).length, 2, 'the active rule is in overlay.css exactly once');
  assert.ok(css.indexOf(rule) > css.indexOf('.mc-ovb-frame[data-level][data-state]{background:var(--mc-st-ink)'), 'it comes after the ink rule, so it wins by order');
  assert.ok(css.includes('.mc-ovb-frame[data-level][data-state]{background:var(--mc-st-ink);'), 'every other frame keeps the ink');
  assert.ok(!/\.mc-ovb-frame[^{]*::before/.test(css), 'no second ring');
  assert.ok(css.includes('.mc-ovb-frame[data-level="alert"][data-state]{border-color:var(--mc-fr-alert);border-style:dashed;animation:mc-fr-pulse'), 'the dashes and the pulse are unchanged');
});

test('the motion board carries the source line (Artifact version, path, sha256) and the rest still hashes to that sha256', () => {
  const nl = motionBoard.indexOf('\n');
  assert.equal(motionBoard.slice(0, nl), `<!-- source: claude-design-artifact design-system version ${MOTION.version} project/eve-cyno/project/${MOTION.path} sha256 ${MOTION.sha} -->`);
  assert.equal(createHash('sha256').update(motionBoard.slice(nl + 1)).digest('hex'), MOTION.sha);
});

test('the mc-rest boards carry the source line (Artifact version, path, sha256) and the rest still hashes to that sha256', () => {
  for (const k of ['settings', 'overlay'] as const) {
    const b = mcRestBoard(k), nl = b.indexOf('\n');
    assert.equal(b.slice(0, nl), `<!-- source: claude-design-artifact design-system version ${MCREST[k].version} project/eve-cyno/project/${MCREST[k].path} sha256 ${MCREST[k].sha} -->`);
    assert.equal(createHash('sha256').update(b.slice(nl + 1)).digest('hex'), MCREST[k].sha);
  }
});

test('the group A boards carry the source line (Artifact version, path, sha256) and the rest still hashes to that sha256', () => {
  for (const k of ['settings', 'overlay'] as const) {
    const b = groupABoard(k), nl = b.indexOf('\n');
    assert.equal(b.slice(0, nl), `<!-- source: claude-design-artifact design-system version ${ARTIFACT_VERSION} project/eve-cyno/project/${GROUPA[k].path} sha256 ${GROUPA[k].sha} -->`);
    assert.equal(createHash('sha256').update(b.slice(nl + 1)).digest('hex'), GROUPA[k].sha);
  }
});

test('static/overlay.css is the snapshot plugin CSS, byte for byte, then the group A board rules, then the mc-rest board rules, minus the one rule the motion board replaces, then the motion board block', () => {
  assert.equal(read('static', 'overlay.css'), OVERLAY_EXPECTED);
});

test('the motion block: the levels, the two keyframes, the fades, the Full-only pulse and the corner badge on the token', () => {
  const css = read('static', 'overlay.css');
  assert.ok(!css.includes(REPLACED), 'the unconditional pulse kill is gone');
  for (const rule of ['.mc-ov,.mc-ovb{--mc-dur-1:120ms}', '.mc-ov[data-motion="off"],.mc-ovb[data-motion="off"]{--mc-dur-1:0ms}', '@keyframes mc-in{from{opacity:0}}', '@keyframes mc-out{to{opacity:0}}',
    '.mc-ov-chip,.mc-ov-seg,.mc-ovb-badge{animation:mc-in var(--mc-dur-1) linear}', '.mc-ovb-c{transition:opacity var(--mc-dur-1)}']) assert.ok(css.includes(rule), rule);
});

test('static/overlay.html carries the snapshot sprite byte for byte and links the CSS and the module', () => {
  const html = read('static', 'overlay.html');
  assert.ok(html.includes(sprite()), 'sprite');
  assert.match(html, /<link rel="stylesheet" href="overlay\.css">/);
  assert.match(html, /<script type="module" src="pages\/overlay\.js"><\/script>/);
  assert.match(html, /data-t="overlay"/);
  assert.ok(!/data-t="frame"|mc-ov-frame/.test(html), 'the ring is on the frame layer, not on the thumbnail page');
});

const listedGA = (k: keyof typeof GROUPA, label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(groupABoard(k));
  assert.ok(m, `the ${k} group A board lists ${label}`);
  return m[1].trim().split(/\s+/);
};

test('the overlay page invents no class and no data-t hook', () => {
  const classes = new Set([...listed('Classes used \\(mc-\\*\\)'), ...listedGA('overlay', 'Classes used \\(mc-\\*\\)'), ...listedMR('overlay', 'Classes used \\(mc-\\*\\)'), ...listedMO('Classes used \\(mc-\\*\\)'), ...listedIN('Classes used \\(mc-\\*\\)')]);
  const hooks = new Set([...listed('data-t hooks'), ...listedGA('overlay', 'data-t hooks'), ...listedMR('overlay', 'data-t hooks')]);
  for (const src of [read('static', 'overlay.html'), read('src', 'pages', 'overlay.ts')]) {
    const stripped = src.replace(/--mc-[a-z0-9-]*/g, ''); // CSS variables are not classes
    for (const m of stripped.matchAll(/\bmc-[a-z][a-z0-9-]*/g)) {
      if (m[0] === 'mc-sprite' || m[0].startsWith('mc-i-')) continue; // the sprite class and its symbol ids are in the snapshot too
      assert.ok(classes.has(m[0]), `class ${m[0]} is not in the snapshot`);
    }
  }
  const html = read('static', 'overlay.html');
  for (const m of html.matchAll(/data-t="([^"]+)"/g)) assert.ok(hooks.has(m[1]), `data-t ${m[1]}`);
  const page = read('src', 'pages', 'overlay.ts');
  const decl = /const HOOKS = \[([^\]]*)\]/.exec(page);
  assert.ok(decl, 'overlay.ts declares its hooks in one HOOKS list');
  for (const m of decl[1].matchAll(/'([^']+)'/g)) assert.ok(hooks.has(m[1]), `hook ${m[1]}`);
});

test('the overlay page sets only the states the snapshot knows', () => {
  const states = new Set(listed('data-state values'));
  assert.deepEqual([...states].sort(), ['closed', 'live', 'unavailable']);
  const others = new Set([...listed('Other data attributes'), ...listedMR('overlay', 'Other data attributes'), ...listedMO('Other data attributes')]);
  const page = read('src', 'pages', 'overlay.ts');
  for (const m of page.matchAll(/\bdata-([a-z-]+)/g)) assert.ok(m[1] === 't' || m[1] === 'state' || others.has(`data-${m[1]}`), `data-${m[1]}`);
});

// ---- the settings board: static/main.css and the sprite of main.html are the board's plugin part, byte for byte -------------------------------------
const snapS = read('design', 'plugin-multiclient-settings-html-2026-11-11.html');
function settingsCss(): string {
  const a = snapS.indexOf(STYLE_FROM), b = snapS.indexOf(STYLE_TO);
  assert.ok(a >= 0 && b > a, 'the settings snapshot has its plugin CSS block');
  return snapS.slice(a + STYLE_FROM.length, b) + '\n';
}
function settingsSprite(): string {
  const a = snapS.indexOf('<svg class="mc-sprite"'), b = snapS.indexOf('</svg>', a);
  assert.ok(a >= 0 && b > a, 'the settings snapshot has its sprite');
  return snapS.slice(a, b + '</svg>'.length);
}
const listedS = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(snapS);
  assert.ok(m, `the settings snapshot lists ${label}`);
  return m[1].trim().split(/\s+/);
};

// The legal footer (board-legal-footers-2026-11-10, L-MC) is a later board: its class is not in the snapshot's list and its rules follow the snapshot CSS.
// The root rule makes .mc-root a flex column, so the footer (margin:auto 0 0, sticky) sits on the bottom edge of a short page and stays there while a long one scrolls.
const LEGAL_CLASSES = ['mc-legal'];
const legalBoard = readFileSync(join(root, '..', '..', 'docs', 'open_design_sync', 'board-legal-footers-2026-11-10.html'), 'utf8');
const legalRules = ['.mc-root{display:flex;flex-direction:column}', '.mc-legal{', '.mc-root[data-density="compact"] .mc-legal{'].map((start) => {
  const found = legalBoard.split('\n').filter((l) => (start.endsWith('}') ? l === start : l.startsWith(start)));
  assert.equal(found.length, 1, start);
  return found[0]!;
});
const LEGAL_CSS = '/* ===== board: legal footers 2026-11-10 (board-legal-footers-2026-11-10.html, ported byte for byte) ===== */\n' + legalRules.join('\n') + '\n';

const SETTINGS_GROUPA_CSS = groupACss('settings', settingsCss());

const SETTINGS_MCREST_CSS = mcRestCss('settings', settingsCss() + SETTINGS_GROUPA_CSS);

test('static/main.css is the settings snapshot plugin CSS, byte for byte, then the legal board rules, then the group A board rules, then the mc-rest board rules', () => {
  assert.equal(read('static', 'main.css'), settingsCss() + LEGAL_CSS + SETTINGS_GROUPA_CSS + SETTINGS_MCREST_CSS);
});

test('static/main.html carries the settings sprite byte for byte, links the CSS and the module, and the root is #mc-root.mc-root with a density', () => {
  const html = read('static', 'main.html');
  assert.ok(html.includes(settingsSprite()), 'sprite');
  assert.match(html, /<link rel="stylesheet" href="main\.css">/);
  assert.match(html, /<script type="module" src="pages\/main\.js"><\/script>/);
  assert.match(html, /<div id="mc-root" class="mc-root" data-density="normal">/);
  assert.equal((html.match(/\bid="/g) ?? []).filter((x) => x).length - (html.match(/id="mc-i-/g) ?? []).length, 1, 'no id other than mc-root and the sprite symbols');
});

// The view declares every hook, class and state it writes in lists (HOOKS, CLASSES, STATES): each must be in the board's comment block.
// The Statuses section follows the board of 2026-11-11 (Hold times), which lists only what it draws: its lists add to the snapshot's.
const holdBoardText = read('design', 'board-copy-2026-11-26.html');
const listedH = (label: string): string[] => {
  const m = new RegExp(`^${label}: (.*)$`, 'm').exec(holdBoardText);
  assert.ok(m, `the hold board lists ${label}`);
  return m[1].trim().split(/\s+/);
};
// The Character groups section follows board-host-groups-2026-11-06 (approved). That board has no comment lists: what it draws is read from its markup.
// It was drawn on the 2026-11-03 snapshot, so it is a delta board like the hold board: its sets add to the snapshot's, the snapshot itself is not re-cut.
const hostBoardText = read('design', 'board-host-groups-2026-11-06.html');
const hostBody = hostBoardText.slice(hostBoardText.indexOf('</head><body>'));
const fromBoard = (re: RegExp, split = false): string[] => [...new Set([...hostBody.matchAll(re)].flatMap((m) => (split ? m[1].split(/\s+/) : [m[1]])).filter((x) => x !== '' && !x.startsWith('bd-')))];
const HOST_CLASSES = fromBoard(/\bclass="([^"]*)"/g, true);
const HOST_HOOKS = fromBoard(/\bdata-t="([^"]*)"/g);
const HOST_STATES = fromBoard(/\bdata-state="([^"]*)"/g);
const BOARD_CLASSES = new Set([...listedS('Classes used \\(mc-\\*\\)'), ...listedGA('settings', 'Classes used \\(mc-\\*\\)'), ...listedH('Classes used \\(mc-\\*\\)'), ...listedMR('settings', 'Classes used \\(mc-\\*\\)'), ...HOST_CLASSES]);
const BOARD_HOOKS = new Set([...listedS('data-t hooks \\(tests select these\\)'), ...listedGA('settings', 'data-t hooks \\(tests select these\\)'), ...listedH('data-t hooks \\(tests select these\\)'), ...listedMR('settings', 'data-t hooks \\(tests select these\\)'), ...HOST_HOOKS]);
const BOARD_STATES = new Set([...listedS('data-state values'), ...listedGA('settings', 'data-state values'), ...listedH('data-state values'), ...listedMR('settings', 'data-state values'), ...HOST_STATES]);
const view = read('src', 'pages', 'settings-view.ts');
const declared = (name: string): string[] => {
  const m = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(view);
  assert.ok(m, `settings-view.ts declares ${name}`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
};

test('the settings view invents no class, no data-t hook and no data-state value', () => {
  for (const c of declared('CLASSES')) assert.ok(BOARD_CLASSES.has(c) || LEGAL_CLASSES.includes(c), `class ${c} is not on the board`);
  for (const h of declared('HOOKS')) assert.ok(BOARD_HOOKS.has(h), `hook ${h} is not on the board`);
  for (const s of declared('STATES')) assert.ok(BOARD_STATES.has(s), `state ${s} is not on the board`);
  const stripped = view.replace(/--mc-[a-z0-9-]*/g, '');
  const classes = new Set(declared('CLASSES'));
  for (const m of stripped.matchAll(/\bmc-[a-z][a-z0-9-]*/g)) {
    if (m[0] === 'mc-root' || m[0].startsWith('mc-i-')) continue;
    assert.ok(classes.has(m[0]) && (BOARD_CLASSES.has(m[0]) || LEGAL_CLASSES.includes(m[0])), `class ${m[0]} is used but not declared or not on the board`);
  }
  const hooks = new Set(declared('HOOKS'));
  for (const m of view.matchAll(/data-t="([^"$]+)"/g)) assert.ok(hooks.has(m[1]), `data-t ${m[1]} is used but not declared`);
});

test('the view keeps to the pinned hook list: includeLogin has no control (the board\'s group-login row is a dead field, omitted on purpose)', () => {
  assert.ok(BOARD_HOOKS.has('group-login'), 'the board still draws it');
  assert.ok(!declared('HOOKS').includes('group-login'));
  assert.ok(!/group-login|includeLogin/.test(view.replace(/\/\/.*$/gm, '').replace('includeLogin: false', '')), 'no code path touches it, but the constant false of a new group');
});

test('the view sets only data attributes the board lists, and nothing of Node', () => {
  const others = new Set(listedS('Other data attributes').map((x) => x.replace(/\W/g, '')));
  for (const m of view.matchAll(/\bdata-([a-z-]+)/g)) assert.ok(m[1] === 't' || m[1] === 'state' || others.has(`data${m[1].replace(/-/g, '')}`) || ['density', 'anchor', 'bid', 'code', 'op'].includes(m[1]), `data-${m[1]}`);
});

test('the shipped texts that name a wrong path differ from the board on purpose (the board is resynced later)', () => {
  const words = read('src', 'logic', 'settingstext.ts');
  assert.ok(words.includes('Change in Settings → Plugins → Multi-client.'));
  assert.ok(words.includes('Reinstall or update the plugin and allow file access when asked.'));
  const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!code(view).includes('EVE-Cyno Settings') && !code(words).includes('Allow it in Settings'));
  assert.ok(snapS.includes('Change in EVE-Cyno Settings') && snapS.includes('Allow it in Settings → Plugins → Multi-client'), 'the board still has the old texts');
});

test('the badge page invents no class and no data-t hook, and its markup shares the overlay sprite', () => {
  const classes = new Set([...listed('Classes used \\(mc-\\*\\)'), ...listedIN('Classes used \\(mc-\\*\\)')]);
  const hooks = new Set([...listed('data-t hooks'), ...listedIN('data-t hooks \\(tests select these\\)')]);
  const html = read('static', 'badge.html'), page = read('src', 'pages', 'badge.ts');
  for (const src of [html, page]) {
    for (const m of src.replace(/--mc-[a-z0-9-]*/g, '').matchAll(/\bmc-[a-z][a-z0-9-]*/g)) {
      if (m[0] === 'mc-sprite' || m[0].startsWith('mc-i-')) continue;
      assert.ok(classes.has(m[0]), `class ${m[0]} is not in the snapshot`);
    }
  }
  for (const m of html.matchAll(/data-t="([^"]+)"/g)) assert.ok(hooks.has(m[1]), `data-t ${m[1]}`);
  const decl = /const HOOKS = \[([^\]]*)\]/.exec(page);
  assert.ok(decl, 'badge.ts declares its hooks in one HOOKS list');
  for (const m of decl[1].matchAll(/'([^']+)'/g)) assert.ok(hooks.has(m[1]), `hook ${m[1]}`);
  assert.ok(html.includes(sprite()), 'sprite');
});

// ---- the host groups board ----------------------------------------------------------------------------------------------------------------------
const NEW_HOOKS = ['sec-hostgroups', 'hostgroups-scope', 'hostgroups-nopermission', 'hostgroups-empty', 'hostgroups-error', 'hostgroups-retry', 'hostgroups-res', 'hostgroups-limit', 'hostgroups-full', 'hostgroup-members-note', 'hostgroup-order-reset', 'hostgroup-gone', 'hostgroup-gone-note', 'hostgroup-forget', 'hostgroup-members-unknown'];
const SNAP_HOOKS = listedS('data-t hooks \\(tests select these\\)');

test('the host groups hooks: the board draws each one and the view declares each one', () => {
  const declaredHooks = new Set(declared('HOOKS'));
  for (const h of NEW_HOOKS) {
    assert.ok(hostBody.includes(`data-t="${h}"`), `the board draws ${h}`);
    assert.ok(declaredHooks.has(h), `the view declares ${h}`);
    assert.ok(!SNAP_HOOKS.includes(h), `${h} is new to the snapshot`);
  }
  assert.deepEqual(HOST_HOOKS.filter((h) => !SNAP_HOOKS.includes(h)).sort(), [...NEW_HOOKS].sort(), 'the board adds exactly these hooks');
});

test('the host groups texts are the board texts byte for byte, and the Cycle groups subtitle is the changed copy', () => {
  const texts: string[] = [HOSTGROUPS.h2, HOSTGROUPS.scope, HOSTGROUPS.p, HOSTGROUPS.noPermission.h, HOSTGROUPS.noPermission.p, HOSTGROUPS.empty.h, HOSTGROUPS.empty.p, HOSTGROUPS.error.h, HOSTGROUPS.error.p, HOSTGROUPS.error.retry,
    HOSTGROUPS.last, HOSTGROUPS.gone, HOSTGROUPS.forget, HOSTGROUPS.goneNote, HOSTGROUPS.unknown, HOSTGROUPS.membersNote, HOSTGROUPS.orderReset, HOSTGROUPS.full, HOSTGROUPS.limit(10, 12), GROUPS_SUB];
  for (const t of texts) assert.ok(hostBody.includes(t), `the board has: ${t}`);
  assert.ok(hostBody.includes(`aria-label="${HOSTGROUPS.nameLabel}"`));
  assert.ok(!snapS.includes(GROUPS_SUB) && snapS.includes('A hotkey switches one client per press.</p>'), "the snapshot still has the old Cycle groups subtitle: the change is the board's");
  const line = 'Hotkeys and order of 1 character group from EVE-Cyno were not imported: this EVE-Cyno has no matching group.';
  assert.ok(hostBody.includes(line));
  assert.equal(backupLine({ op: 'import', ok: { profiles: 2, layouts: 12, remapped: 3, dropped: 4, linkedDropped: 1 } }).sub, `3 characters matched by name. 4 entries were left out (no matching character, invalid, or over a limit). ${line}`);
});

test('the host groups binding ids: the board writes h.<host>.f<i> / h.<host>.b<i>, the view builds them the same way', () => {
  const bids = [...new Set([...hostBody.matchAll(/data-bid="([^"]+)"/g)].map((m) => m[1]))];
  const linked = bids.filter((b) => b.startsWith('h.'));
  assert.deepEqual(linked.sort(), ['h.g2.b0', 'h.g2.f0', 'h.g4.b0', 'h.g4.f0']);
  assert.ok(linked.every((b) => /^h\.g[1-9]\d{0,8}\.[fb]\d+$/.test(b)));
  assert.ok(view.includes('`h.${v.host}.f${i}`') && view.includes('`h.${v.host}.b${i}`'));
});

// ---- copy-only board (2026-11-26): the status-frame board with the Statuses note's border sentence made conditional ----
// The line-1 sha256 pins the file.
const COPYB = { file: 'board-copy-2026-11-26.html', path: 'board-multiclient-settings-copy.html', version: '222', sha: 'bf3f5bbc2bd576ec221c74b53a7931675f0ff8423f4d21d809545ad89b66351b' };
test('the copy-only board carries the source line (Artifact version, path, sha256) and the rest still hashes to that sha256', () => {
  const text = read('design', COPYB.file);
  const nl = text.indexOf('\n');
  assert.equal(text.slice(0, nl), `<!-- source: claude-design-artifact design-system version ${COPYB.version} project/eve-cyno/project/${COPYB.path} sha256 ${COPYB.sha} -->`);
  assert.equal(createHash('sha256').update(text.slice(nl + 1)).digest('hex'), COPYB.sha);
});

test('the copy-only board is the status-frame board with the border sentence replaced in each of its 7 frames, and the header comment gained its paragraph', () => {
  const old = read('design', 'board-status-frame-2026-11-26.html'), cur = read('design', COPYB.file);
  const S_OLD = 'In every look the border shows the level: dashed red', S_NEW = 'While Show status frame is on, the border shows the level in every look: dashed red';
  assert.equal(old.split(S_OLD).length, 8);
  const body = cur.slice(cur.indexOf('\n') + 1);
  assert.equal(body.split(S_NEW).length, 9, '7 frames plus the header paragraph');
  assert.ok(!body.includes(S_OLD));
  const tail = '\nThe rest of this comment is the status-frame board\'s, unchanged.\n\n';
  const i = body.indexOf(tail), at = body.indexOf('<!--\n') + 5;
  assert.ok(i > at, 'the added paragraph precedes the old comment text');
  assert.equal((body.slice(0, at) + body.slice(i + tail.length)).replaceAll(S_NEW, S_OLD), old);
});

test('the status frame board has no source line: its whole file is pinned by sha256', () => {
  const buf = readFileSync(join(root, 'design', 'board-status-frame-2026-11-26.html'));
  assert.equal(createHash('sha256').update(buf).digest('hex'), '7901b5eed84794bd78f943ebb679ec7303af220b37123aae3001583d5e995f49');
});
