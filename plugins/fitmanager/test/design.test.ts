// The design harness. The boards in design/ are the contract for markup and CSS.
//  1. Every CSS group header hash is the sha256 (first 16 hex) of its body, on every board; a group of one name is byte-identical on every board.
//  2. static/main.css is, exactly, header line + body of core, page, tree, editor, ring, hull, rail, compare, table, form, search, flyas, warn (the groups of the approved boards, the warnings board of 2026-11-06 included; `menus`
//     is added while ADDENDUM_APPROVED in src/pages/dom.ts is true; `dock` and `l7` are ported), and has no bd- rule. scripts/css-from-boards.mjs writes it; `--check` compares. An addition needs a new named group on a board first.
//  3. Declaration convention for the view files: every src/pages/*.ts that is not a helper (NON_VIEWS below) exports
//        export const CLASSES: readonly string[] = ['fm-a', 'fm-b'];
//        export const ATTRS: Readonly<Record<string, readonly string[]>> = { 'data-kind': ['root', 'owner'], 'aria-expanded': [], 'id': ['fa-l<n>'] };
//     CLASSES: every class the view writes (one string literal per class; a class built from a template string cannot be scanned, so list each). ATTRS: every
//     attribute the view writes, with the values it writes; a data-* attribute needs its values (a subset of the boards'); other attributes may list none.
//     The scan of src/pages/*.ts for fm-* names (custom properties --fm-* excluded) finds nothing undeclared, and everything declared is on the boards.
//  4. ATTRS keys are attributes of the boards' markup; data-* keys and their values are a subset of the boards' set. No style, href or innerHTML in views.
//  5. static/main.html has no id and no inline style; a view writes no id except fa-l<n> (the Fly as listbox, with its aria-controls).
//  6. The fake-DOM recorder: dom.ts draws only what the boards have; drawnOffBoards() (test/boards.ts) is what every page test calls at its end.
// Plus unit tests of dom.ts, sanitize.ts and theme.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { boardFiles, boardName, boardFacts, parseGroups, HASHLESS_GROUPS, DESIGN_DIR, hash16, markupOf, PLUGIN_ROOT, drawnOffBoards, addendumFile, ADDENDUM_GROUPS, MOTION_BOARD, motionFile, motionCss, BLANKET_KILL } from './boards.js';
import { makeDom, resetRecord, RECORD, byClass, byRole, byName, focusables, type FakeNode } from './fakedom.js';
import { ADDENDUM_APPROVED, el, svg, setAttrs, ATTR_NAMES, DATA_NAMES, DATA_VALUES, STYLE_PROPS, ID_PATTERN } from '../src/pages/dom.js';
import { cleanLine, cleanText, setUntrusted } from '../src/pages/sanitize.js';
import { themeVars, applyTheme, motionOf } from '../src/pages/theme.js';
import type { ThemeInfo } from '@eve-cyno/plugin-api';

const PORTED = ['core', 'page', 'tree', 'editor', 'ring', 'hull', 'rail', 'compare', 'table', 'form', 'search', 'flyas', 'warn', ...(ADDENDUM_APPROVED ? ADDENDUM_GROUPS : []), 'legal', 'ot2', 'tank', 'implants', 'ot3', 'dock', 'l7', 'dp-picker'];
const NON_VIEWS = new Set(['dom', 'sanitize', 'theme', 'main', 'boot']);
const boards = boardFiles().map((f) => ({ file: f, name: boardName(f), groups: parseGroups(readFileSync(f, 'utf8')) }));
const DP_PICKER_HASH = '6e54e24ad15e57fa';   // sha256/16 of the dp-picker body: the board has no hash of its own yet, so the port pins the one it was ported with
const facts = boardFacts();
const asDoc = (d: unknown): Document => d as Document;
const asEl = (n: unknown): HTMLElement => n as HTMLElement;

// ---- 1 -----------------------------------------------------------------------------------------------------------------------------------------------
test('there are twenty-nine boards (the creator support note board of 2026-12-16 (board-fitmanager-credits-2026-12-16.html, Artifact version 1797457925-aa61, approved by the owner through the coordinator; it carries only the core, tree, editor and search groups, no new CSS); twenty-eight others: the damage pattern picker board of 2026-11-28, the Artifact snapshot of the five-way switch, see test 7b; twenty-seven others: the SG-6 Re-authorise board of 2026-11-14, derived from the Save board and approved by the coordinator; twenty-six others: the Keep open tooltip board of 2026-11-13, proposed to the coordinator, not yet approved; twenty-five others: the Deselect all board of 2026-11-13, approved by the coordinator under the Claude Design rule, not by the owner; twenty-four others: the L7 ask and dock board and the owner test 3 board of 2026-11-11, approved by the coordinator under the Claude Design rule, not by the owner; the Fit implant sets board of 2026-11-10, approved by the coordinator under the Claude Design rule, not by the owner; the Tank gauges board of 2026-11-10, approved by the coordinator under the Claude Design rule, not by the owner; twenty-one others: the addendum of 2026-11-04 since T11.4a, approved by the owner choice of the full hull picker; nineteen others: the owner test 2 board of 2026-11-10 (coordinator, same rule), the legal board of 2026-11-10, approved by the coordinator under the Claude Design rule, not by the owner; the four P11 boards of 2026-11-09, approved by the coordinator on 2026-11-09 under the Claude Design rule, not by the owner; ten of 2026-11-03, the warnings board of 2026-11-06, and the ring scale and hull icons boards of 2026-11-07, which the coordinator approved on 2026-11-07 under the owner rule that Claude Design is the job of Claude (CLAUDE.md Frontend gate); twenty-two with the approved menus addendum), each with a core group', () => {
  assert.equal(boards.length, 29);
  for (const b of boards) assert.ok(b.groups.some((g) => g.name === 'core'), b.name);
});
test('1a: every group hash is the sha256/16 of its body, on every board; only dp-picker has none (pinned below)', () => {
  const bad = boards.flatMap((b) => b.groups.filter((g) => !HASHLESS_GROUPS.includes(g.name) && hash16(g.body) !== g.hash).map((g) => `${b.name} ${g.name}`));
  assert.deepEqual(bad, []);
  const none = boards.flatMap((b) => b.groups.filter((g) => g.hash === '').map((g) => `${b.name} ${g.name}`));
  assert.deepEqual(none, ['board-damage-pattern-2026-11-28.html dp-picker']);
  assert.equal(hash16(boards.find((b) => b.name === 'board-damage-pattern-2026-11-28.html')!.groups.find((g) => g.name === 'dp-picker')!.body), DP_PICKER_HASH);
});
test('1b: a group of one name is byte-identical on every board that carries it', () => {
  const seen = new Map<string, { board: string; body: string }>();
  const bad: string[] = [];
  for (const b of boards) for (const g of b.groups) {
    const prev = seen.get(g.name);
    if (prev === undefined) seen.set(g.name, { board: b.name, body: g.body });
    else if (prev.body !== g.body) bad.push(`${g.name}: ${prev.board} differs from ${b.name}`);
  }
  assert.deepEqual(bad, []);
});
test('every ported group is on an approved board; the addendum board is approved (T11.4a, owner choice of the full picker) and counts', () => {
  const g = boards.flatMap((b) => b.groups.map((x) => x.name));
  for (const n of PORTED) assert.ok(g.includes(n), n);
  assert.equal(ADDENDUM_APPROVED, true);
  assert.equal(boards.some((b) => b.name.startsWith('board-library-menus')), true);
  assert.ok(PORTED.includes('menus'));
});
test('boardName strips a Windows or a posix directory (the menus board is found by name on both)', () => {
  assert.equal(boardName('a\\b\\board-library-menus-2026-11-04.html'), 'board-library-menus-2026-11-04.html');
  assert.equal(boardName('a/b/board-x.html'), 'board-x.html');
  assert.equal(boardName('board-x.html'), 'board-x.html');
});
test('the addendum is approved: its CSS group is in main.css, its classes are board classes, data-flag demo is writable', () => {
  const main = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
  assert.ok(main.includes('/* --- fm group: menus (sha256/16 '), 'main.css carries the menus group');
  const only = [...boardFacts([addendumFile()]).classes];
  for (const c of ['fm-float', 'fm-hp', 'fm-tags', 'fm-fp', 'fm-also']) assert.ok(facts.classes.has(c), `${c} is a board class`);
  assert.ok(only.length > 0);
  assert.ok(facts.attrs.get('data-flag')!.has('demo'));
  assert.deepEqual([...(DATA_VALUES['data-flag'] ?? [])].sort(), ['demo', 'est', 'nm']);
});
test('the drawn-off-boards check accepts an addendum class and data-flag demo', () => {
  resetRecord();
  const { doc } = makeDom();
  const d = doc.createElement('div');
  d.classList.add('fm-float');
  d.setAttribute('data-flag', 'demo');
  assert.deepEqual(drawnOffBoards(facts), []);
  resetRecord();
});

// ---- 2 -----------------------------------------------------------------------------------------------------------------------------------------------
const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
const MOTION_TAIL_HEAD = '/* ===== board: motion 2026-11-18 (board-fitmanager-motion-2026-11-18.html, ported byte for byte) ===== */\n';
test('2: static/main.css equals header + body of the ported groups, byte for byte, in the boards order', () => {
  const first = new Map<string, { header: string; body: string }>();
  for (const b of boards) for (const g of b.groups) if (PORTED.includes(g.name) && !first.has(g.name)) first.set(g.name, g);
  assert.deepEqual([...first.keys()].sort(), [...PORTED].sort(), 'every ported group is on an approved board');
  const groups = PORTED.map((n) => `${first.get(n)!.header}\n${first.get(n)!.body}`).join('');
  assert.equal(groups.split(BLANKET_KILL).length, 2, 'the core group carries the blanket reduced-motion kill once');
  const expected = `${groups.replace(BLANKET_KILL, '')}${MOTION_TAIL_HEAD}${motionCss()}`;       // the motion board deletes that line (main.css:137 of 2026-11-18) and adds its block last
  assert.ok(css === expected, `main.css is ${css.length} chars, expected ${expected.length}: run node plugins/fitmanager/scripts/css-from-boards.mjs`);
});
test('2: main.css has no bd- rule', () => {
  assert.equal(/\.bd-|\bbd-/.test(css), false);
  for (const n of PORTED) assert.ok(css.includes(`/* --- fm group: ${n} (${n === 'dp-picker' ? 'NEW ' : 'sha256/16 '}`), n);
});
test('2: the core group dims a disabled icon button like a disabled .fm-btn (ES-3, coordinator ruling 2026-11-09)', () => {
  const dim = (sel: string): string | undefined => new RegExp(`^${sel.replace(/[[\]().]/g, '\\$&')}\\{([^}]*)\\}$`, 'm').exec(css)?.[1];
  assert.ok(dim('.fm-ib[disabled]') !== undefined, 'a .fm-ib[disabled] rule is in main.css');
  assert.equal(dim('.fm-ib[disabled]'), dim('.fm-btn[disabled],.fm-btn[aria-disabled="true"]'));
  for (const b of boards) assert.ok(b.groups.find((g) => g.name === 'core')!.body.includes('\n.fm-ib[disabled]{'), b.name);
});
test('2: the css script exists', () => {
  assert.ok(existsSync(join(PLUGIN_ROOT, 'scripts', 'css-from-boards.mjs')));
});

// ---- 3, 4, 5: the scan of the view files ------------------------------------------------------------------------------------------------------------
const pagesDir = join(PLUGIN_ROOT, 'src', 'pages');
const pageFiles = existsSync(pagesDir) ? readdirSync(pagesDir).filter((f) => f.endsWith('.ts')).sort() : [];
/** The ids the Ask field writes (board-l7-ask-dock). */
const PORT_IDS = ['fm-ask-in', 'fm-ask-ctx', 'fm-ask-n', 'fm-ask-q', 'dp-err'];
const FM_TOKEN = /(?<![-\w])fm(?:-[a-z0-9]+)+(?![\w-])/g;

function literals(s: string): string[] { return [...s.matchAll(/'([^'\\]*)'|"([^"\\]*)"|`([^`$\\]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]); }
export function declaredClasses(src: string): string[] | null {
  const m = /export const CLASSES\s*(?::[^=]+)?=\s*\[([\s\S]*?)\]\s*(?:as const\s*)?;/.exec(src);
  return m === null ? null : literals(m[1]).flatMap((x) => x.split(/\s+/).filter(Boolean));
}
export function declaredAttrs(src: string): Map<string, string[]> | null {
  const m = /export const ATTRS\s*(?::[^=]+)?=\s*\{([\s\S]*?)\n?\}\s*(?:as const\s*)?;/.exec(src);
  if (m === null) return null;
  const out = new Map<string, string[]>();
  for (const e of m[1].matchAll(/(?:'([a-z-]+)'|"([a-z-]+)"|([a-z]+))\s*:\s*\[([^\]]*)\]/g)) out.set(e[1] ?? e[2] ?? e[3], literals(e[4]));
  return out;
}
const views = pageFiles.filter((f) => !NON_VIEWS.has(f.replace(/\.ts$/, '')));

test('3: the declaration readers understand the convention', () => {
  const src = `export const CLASSES: readonly string[] = ['fm-a', "fm-b fm-c"];\nexport const ATTRS: Readonly<Record<string, readonly string[]>> = {\n  'data-kind': ['root', 'owner'],\n  'aria-expanded': [],\n};`;
  assert.deepEqual(declaredClasses(src), ['fm-a', 'fm-b', 'fm-c']);
  assert.deepEqual([...declaredAttrs(src)!], [['data-kind', ['root', 'owner']], ['aria-expanded', []]]);
  assert.equal(declaredClasses('const x = 1;'), null);
});
test('3: the fm-* token scan sees names and skips --fm-* custom properties', () => {
  assert.deepEqual('a "fm-node" b --fm-row c var(--fm-bg) fm-x-y'.match(FM_TOKEN), ['fm-node', 'fm-x-y']);
});
for (const f of views) {
  const src = readFileSync(join(pagesDir, f), 'utf8');
  test(`3/4/5: view ${f} declares and obeys the board`, () => {
    const classes = declaredClasses(src);
    const attrs = declaredAttrs(src);
    assert.notEqual(classes, null, 'export const CLASSES missing');
    assert.notEqual(attrs, null, 'export const ATTRS missing');
    const used = [...new Set(src.match(FM_TOKEN) ?? [])];
    assert.deepEqual(used.filter((c) => !classes!.includes(c) && !(attrs!.get('id') ?? []).includes(c)), [], 'fm-* names used but not in CLASSES (or declared as ids)');
    assert.deepEqual(classes!.filter((c) => !facts.classes.has(c)), [], 'declared classes not on the boards');
    for (const [k, vals] of attrs!) {
      assert.ok(!['style', 'href'].includes(k), `${k} is not written by views`);
      assert.ok(facts.attrs.has(k), `${k} is not on the boards`);
      if (k === 'id') { assert.deepEqual(vals.filter((v) => v !== 'fa-l<n>' && !PORT_IDS.includes(v)), [], 'the ids are fa-l<n> and the four of the Ask field'); continue; }
      if (k.startsWith('data-')) {
        assert.ok(vals.length > 0, `${k} needs its values`);
        assert.deepEqual(vals.filter((v) => !facts.attrs.get(k)!.has(v) && !(k === 'data-density' && v === 'normal') /* the default: the boards style only compact */), [], `${k} values not on the boards`);
      }
    }
    const dataUsed = [...new Set(src.match(/(?<![\w-])data-[a-z]+(?:-[a-z]+)*/g) ?? [])];
    assert.deepEqual(dataUsed.filter((d) => !attrs!.has(d)), [], 'data-* names used but not in ATTRS');
    assert.equal(/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\.dataset\b/.test(src.replace(/\/\/.*$/gm, '')), false, 'markup strings and dataset are not allowed');
    assert.equal(/\.id\s*=[^=]|setAttribute\(\s*['"](id|style)['"]/.test(src), false, 'ids and style go through dom.ts');
  });
}
test('3: nothing under src/pages (helpers included) uses an fm-* name that is not on the boards', () => {
  const bad = pageFiles.flatMap((f) => (readFileSync(join(pagesDir, f), 'utf8').match(FM_TOKEN) ?? []).filter((c) => !facts.classes.has(c) && !PORT_IDS.includes(c)).map((c) => `${f}: ${c}`));
  assert.deepEqual(bad, []);
});

test('4: the dom.ts whitelists are on the boards', () => {
  assert.deepEqual([...ATTR_NAMES].filter((a) => !facts.attrs.has(a)), []);
  assert.deepEqual([...DATA_NAMES].filter((a) => !facts.attrs.has(a)), []);
  assert.deepEqual([...STYLE_PROPS].filter((p) => !facts.styleProps.has(p)), []);
  for (const [k, vals] of Object.entries(DATA_VALUES)) assert.deepEqual(vals.filter((v) => !facts.attrs.get(k)!.has(v) && !(k === 'data-density' && v === 'normal') /* the default: the boards style only compact */), [], `${k} values on the boards`);
  assert.ok(facts.attrs.has('id'));
  assert.deepEqual([...facts.attrs.keys()].filter((k) => k.startsWith('data-') && !DATA_NAMES.has(k)), [], 'every data attribute of the boards is writable');
});

// ---- 5 -----------------------------------------------------------------------------------------------------------------------------------------------
test('5: static/main.html has no id and no inline style, and a root with class fm', () => {
  const html = readFileSync(join(PLUGIN_ROOT, 'static', 'main.html'), 'utf8');
  assert.equal(/\sid\s*=/.test(html), false);
  assert.equal(/\sstyle\s*=/.test(html), false);
  assert.match(html, /<div class="fm"[^>]*>/);
});
test('5: the boards markup ids on fm elements are only fa-l<n>, aq-[fc]<n> and the L7 ask field ids and the damage picker dp-err (the fact the rule rests on)', () => {
  const ids = new Set<string>();
  for (const f of boardFiles()) for (const m of markupOf(readFileSync(f, 'utf8')).matchAll(/<[^>]*class="[^"]*\bfm[\s"-][^>]*\sid="([^"]*)"/g)) ids.add(m[1]);
  const other = [...ids].filter((i) => !/^fa-l\d+$/.test(i) && !/^aq-[fc]\d+$/.test(i) && !['fm-ask-in', 'fm-ask-ctx', 'fm-ask-n', 'fm-ask-q', 'dp-err'].includes(i));
  assert.deepEqual(other, []);
});

// ---- 6 and dom.ts ------------------------------------------------------------------------------------------------------------------------------------
test('6: the fake DOM throws on innerHTML and records classes, attributes and style properties', () => {
  resetRecord();
  const { doc, root } = makeDom();
  assert.throws(() => { root.innerHTML = '<b>x</b>'; }, /innerHTML/);
  assert.throws(() => root.innerHTML, /innerHTML/);
  assert.throws(() => root.insertAdjacentHTML(), /not allowed/);
  const d = doc.createElement('div');
  d.classList.add('fm-node', 'zz-not-on-board');
  d.setAttribute('data-kind', 'wrong');
  d.dataset.tier = 'h';
  d.style.setProperty('--i', '3');
  d.style.setProperty('color', 'red');
  assert.deepEqual([...RECORD.classes].sort(), ['fm-node', 'zz-not-on-board']);
  assert.deepEqual(drawnOffBoards(facts).sort(), ['class zz-not-on-board', 'data-kind="wrong"', 'style color'].sort());
  resetRecord();
});
test('6: the fake DOM bubbles events, tracks focus, finds by class, role and name', () => {
  resetRecord();
  const { doc, root } = makeDom();
  const seen: string[] = [];
  const btn = doc.createElement('button');
  btn.setAttribute('aria-label', 'Open');
  btn.setAttribute('role', 'treeitem');
  btn.tabIndex = 0;
  btn.classList.add('fm-btn');
  root.appendChild(btn);
  root.addEventListener('keydown', (e) => seen.push(`root ${e.key}`));
  btn.addEventListener('keydown', (e) => { seen.push(`btn ${e.key}`); e.preventDefault(); });
  const ev = btn.key('ArrowDown');
  assert.deepEqual(seen, ['btn ArrowDown', 'root ArrowDown']);
  assert.equal(ev.defaultPrevented, true);
  btn.focus();
  assert.equal(doc.activeElement, btn);
  assert.deepEqual(focusables(root), [btn]);
  assert.equal(byClass(root, 'fm-btn')[0], btn);
  assert.equal(byRole(root, 'treeitem')[0], btn);
  assert.equal(byName(root, 'Open')[0], btn);
  assert.equal(root.querySelectorAll('div > button.fm-btn[role="treeitem"]').length, 1);
  btn.remove();
  assert.equal(doc.activeElement, doc.body, 'a browser puts the focus on the body when the focused node goes');
  resetRecord();
});

test('dom.el builds with class list, whitelisted attributes, text and children, never markup', () => {
  resetRecord();
  const { doc, root } = makeDom();
  const child = el(asDoc(doc), 'span', { cls: 'fm-n', text: '<b>x</b>' });
  const node = el(asDoc(doc), 'div', { cls: ['fm-node', false, 'is-more'], attrs: { role: 'treeitem', 'data-kind': 'owner', 'aria-expanded': false, tabindex: 0, 'aria-level': 2, disabled: true, dir: undefined }, style: { '--i': '4' } }, child, 'tail', null);
  root.appendChild(node as unknown as FakeNode);
  const n = node as unknown as FakeNode;
  assert.equal(n.getAttribute('class'), 'fm-node is-more');
  assert.equal(n.getAttribute('data-kind'), 'owner');
  assert.equal(n.getAttribute('aria-expanded'), 'false');
  assert.equal(n.getAttribute('tabindex'), '0');
  assert.equal(n.getAttribute('disabled'), '');
  assert.equal(n.hasAttribute('dir'), false);
  assert.equal(n.style.getPropertyValue('--i'), '4');
  assert.equal(n.textContent, '<b>x</b>tail');
  assert.equal(n.children.length, 1);
  assert.deepEqual(drawnOffBoards(facts), []);
  resetRecord();
});
test("dom.el allows the board's right-aligned cell class `n` on td and th only", () => {
  const { doc } = makeDom();
  const d = asDoc(doc);
  assert.equal((el(d, 'td', { cls: 'n' }) as unknown as FakeNode).getAttribute('class'), 'n');
  assert.equal((el(d, 'th', { cls: ['n', 'fm-x'] }) as unknown as FakeNode).getAttribute('class'), 'n fm-x');
  assert.throws(() => el(d, 'div', { cls: 'n' }), /class/);
  assert.throws(() => el(d, 'span', { cls: 'n' }), /class/);
  assert.throws(() => el(d, 'td', { cls: 'nn' }), /class/);
  assert.throws(() => el(d, 'td', { cls: 'N' }), /class/);
});
test('dom.el refuses what the boards do not have', () => {
  const { doc } = makeDom();
  const d = asDoc(doc);
  assert.throws(() => el(d, 'div', { cls: 'my-class' }), /class/);
  assert.throws(() => el(d, 'div', { attrs: { onclick: 'x' } }), /attribute/);
  assert.throws(() => el(d, 'div', { attrs: { style: 'color:red' } }), /attribute/);
  assert.throws(() => el(d, 'a', { attrs: { href: 'javascript:1' } }), /attribute/);
  assert.throws(() => el(d, 'div', { attrs: { 'data-kind': 'nope' } }), /value/);
  assert.throws(() => el(d, 'div', { attrs: { 'data-bd-x': '1' } }), /attribute/);
  assert.throws(() => el(d, 'div', { attrs: { id: 'x1' } }), /id/);
  assert.throws(() => el(d, 'div', { style: { color: 'red' } }), /style/);
  assert.throws(() => el(d, 'script' as 'div'), /tag/);
  // padding-left is the board's one inline length: the menu note, 10px
  assert.doesNotThrow(() => el(d, 'p', { cls: 'fm-menu-note', style: { 'padding-left': '10px' } }));
  assert.throws(() => el(d, 'p', { cls: 'fm-menu-note', style: { 'padding-left': '999px' } }), /padding-left/);
  assert.throws(() => el(d, 'div', { style: { 'padding-left': '10px' } }), /padding-left/);
  assert.doesNotThrow(() => el(d, 'ul', { attrs: { id: 'fa-l3' } }));
  assert.ok(ID_PATTERN.test('fa-l12') && !ID_PATTERN.test('fa-l'));
});
test('dom.setAttrs updates and removes; svg draws with the board attributes', () => {
  resetRecord();
  const { doc } = makeDom();
  const n = el(asDoc(doc), 'div', { attrs: { 'aria-selected': true } }) as unknown as FakeNode;
  setAttrs(asEl(n), { 'aria-selected': undefined, 'aria-checked': 'mixed' as string });
  assert.equal(n.hasAttribute('aria-selected'), false);
  assert.equal(n.getAttribute('aria-checked'), 'mixed');
  const s = svg(asDoc(doc), { viewBox: '0 0 100 120' }, [{ d: 'M50 30v60', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' }]) as unknown as FakeNode;
  assert.equal(s.tagName, 'svg');
  assert.equal(s.children[0].tagName, 'path');
  assert.equal(s.getAttribute('aria-hidden'), 'true');
  resetRecord();
});

// ---- sanitize.ts -------------------------------------------------------------------------------------------------------------------------------------
test('sanitize: one-line fields lose bidi, invisible and control characters', () => {
  assert.equal(cleanLine('a‮b⁦c​d‏e﻿f'), 'abcdef');
  assert.equal(cleanLine('x\u0000y\u0007z\n\t w'), 'x y z w');
  assert.equal(cleanLine('  Rifter \u{E0041}\u{E0042} fit  '), 'Rifter fit');
  assert.equal(cleanLine('Zażółć 日本語 \u{1F680}'), 'Zażółć 日本語 \u{1F680}');
});
test('sanitize: multi-line text keeps LF, tab, ZWJ and marks; drops bidi and C0/C1; CR becomes LF', () => {
  assert.equal(cleanText('a\r\nb\rc\td‮e\u0001f\u0085g'), 'a\nb\nc\td' + 'e f g');
  assert.equal(cleanText('\u{1F468}‍\u{1F469}'), '\u{1F468}‍\u{1F469}');
  assert.equal(cleanText('l‎r'), 'l‎r');
  assert.equal(cleanText('\u{E0041}x'), 'x');
  assert.equal(cleanText('\u{1F3F4}\u{E0067}\u{E0062}\u{E007F}'), '\u{1F3F4}\u{E0067}\u{E0062}\u{E007F}');
});
test('sanitize: setUntrusted writes textContent and dir=auto', () => {
  resetRecord();
  const { doc } = makeDom();
  const n = doc.createElement('span');
  setUntrusted(asEl(n), 'Evil‮<img src=x onerror=1>');
  assert.equal(n.textContent, 'Evil<img src=x onerror=1>');
  assert.equal(n.getAttribute('dir'), 'auto');
  assert.equal(n.children.length, 0);
  setUntrusted(asEl(n), 'a\nb', { multiline: true });
  assert.equal(n.textContent, 'a\nb');
  assert.deepEqual(drawnOffBoards(facts), []);
  resetRecord();
});

// ---- theme.ts ----------------------------------------------------------------------------------------------------------------------------------------
const THEME: ThemeInfo = {
  id: 'cyno', name: 'Cyno', scheme: 'light', density: 'compact', motion: 'full', radius: 6,
  colors: { window: '#111111', background: '#222222', surface: '#333333', raised: '#444444', line: '#555555', text: '#666666', textMuted: '#777777', textDim: '#888888', ok: '#00ff00', warn: '#ffff00', bad: '#ff0000', own: '#0000ff' },
  fonts: { display: 'Disp, sans-serif', body: 'Body, sans-serif', mono: 'Mono, monospace' },
};
test('theme: ThemeInfo maps 1:1 to the --fm-* properties of the boards', () => {
  const v = themeVars(THEME);
  assert.deepEqual(v, {
    '--fm-window': '#111111', '--fm-bg': '#222222', '--fm-surface': '#333333', '--fm-raised': '#444444', '--fm-line': '#555555',
    '--fm-text': '#666666', '--fm-text-muted': '#777777', '--fm-text-dim': '#888888', '--fm-ok': '#00ff00', '--fm-warn': '#ffff00', '--fm-bad': '#ff0000', '--fm-own': '#0000ff',
    '--fm-radius': '6px', '--fm-font-display': 'Disp, sans-serif', '--fm-font-body': 'Body, sans-serif', '--fm-font-mono': 'Mono, monospace',
  });
  const html = readFileSync(boardFiles()[0], 'utf8');
  for (const k of Object.keys(v)) assert.ok(html.includes(k), `${k} is a board variable`);
});
test('theme: applyTheme writes the variables on the document element and scheme and density on the root', () => {
  const { doc, root } = makeDom();
  applyTheme(asDoc(doc), asEl(root), THEME);
  assert.equal(doc.documentElement.style.getPropertyValue('--fm-bg'), '#222222');
  assert.equal(doc.documentElement.style.getPropertyValue('color-scheme'), 'light');
  assert.equal(root.getAttribute('data-scheme'), 'light');
  assert.equal(root.getAttribute('data-density'), 'compact');
  applyTheme(asDoc(doc), asEl(root), { ...THEME, scheme: 'dark', density: 'normal' });
  assert.equal(root.getAttribute('data-scheme'), 'dark');
  assert.equal(root.getAttribute('data-density'), 'normal');
});

test('the search input draws no outline of its own: a rule that beats `.fm :focus-visible` leaves the focus ring to the .fm-search wrapper', () => {
  assert.ok(css.includes('.fm-search:focus-within{border-color:var(--fm-own)}'), 'the wrapper draws the focus');
  assert.ok(css.includes('.fm .fm-search input:focus-visible{outline:none}'));
  assert.ok(css.indexOf('.fm :focus-visible{') < css.indexOf('.fm .fm-search input:focus-visible{'), 'it follows the general rule and is more specific (0,3,1 over 0,2,0)');
});

test('the fly-as strip: every number column is as wide as its longest figure (DPS 3.8em, EHP 5.6em for 77,581.49, CPU and PG 4.6em) and a gap of 12px keeps the columns apart; Missing (4.6em) clears PG', () => {
  const m = /\.fm-flyr\{display:grid;grid-template-columns:([^;]+);align-items:center;gap:([^;]+);/.exec(css);
  assert.ok(m, 'the strip grid rule is in main.css');
  const cols = m![1]!.split(' ');
  assert.equal(cols.length, 8);
  assert.deepEqual(cols.slice(3), ['3.8em', '5.6em', '4.6em', '4.6em', '4.6em']);
  assert.equal(m![2], '2px 12px', 'at least 12px between the columns');
  assert.ok(css.includes('@container fmfly (min-width:500px) and (max-width:559px){\n  .fm-flyr{column-gap:6px}\n}'), 'the band just above the narrow layout trades the gap for the room');
  assert.ok(css.includes('@container fmfly (max-width:499px){'), 'the narrow layout (499px) is untouched');
});

test('the narrow strip row (the library panel, 499px and below) puts a dot after every figure but the last, as the units line of the header does', () => {
  assert.ok(css.includes('.fm-flyns>.fm-flyv:not(:last-child)::after{content:"\\00B7";margin-left:6px;color:var(--fm-text-muted)}'));
  assert.ok(css.includes('.fm-meta>.fm-flyv{font:inherit;text-align:inherit}'));
});

test('the sticky Clear of a filter menu keeps its hover and keyboard background, a line of its own, a scroll margin, and the item focus ring sits inside the scroll box', () => {
  const sticky = '.fm-float>.fm-menu>.fm-mi[role="menuitem"]:first-child';
  assert.ok(css.includes(`${sticky}:hover,${sticky}.is-active{background:var(--fm-surface)}`), 'hover and the active item are seen on Clear');
  assert.ok(css.includes(`${sticky}:has(+hr){border-bottom:1px solid var(--fm-line)}`) && css.includes(`${sticky}+hr{display:none}`), 'the line under Clear is its own, so it sticks');
  assert.ok(/\.fm-float>\.fm-menu\{[^}]*scroll-padding-top:\d+px/.test(css), 'an option reached with ArrowUp is scrolled clear of Clear');
  assert.ok(css.includes('.fm-float>.fm-menu .fm-mi:focus-visible{outline-offset:-2px}'), 'the ring is not clipped left and right');
});

test('a menu keeps one width: the reason tooltip hangs under it out of flow, the menu width is its own content (min 230px)', () => {
  assert.ok(css.includes('.fm-float>.fm-menu{min-width:230px;width:max-content;max-width:min(360px,100%)}'));
  assert.ok(css.includes('.fm-float>.fm-tip{position:absolute;left:0;top:calc(100% + 4px);width:100%;max-width:none}'));
});

test('a disabled menu entry and a disabled folder of the Move picker are drawn lighter than an enabled one in both schemes (opacity .55)', () => {
  assert.ok(css.includes('.fm-mi[aria-disabled="true"]{color:var(--fm-text-muted);opacity:.55;cursor:not-allowed}'));
  assert.ok(css.includes('.fm-fp .fm-node[aria-disabled="true"]{color:var(--fm-text-muted);opacity:.55;cursor:not-allowed}'));
});

test('search results: the list scrolls and its rows keep their height (flex none); a name is one line cut with an ellipsis', () => {
  assert.ok(css.includes('.fm-sr>*{flex:none}'));
  assert.ok(css.includes('.fm-srr>.fm-nm{flex:1 1 11em;min-width:min(11em,100%);white-space:nowrap}'), 'the name keeps 11em; the chips go below it when the row is too narrow for both (67)');
  assert.ok(css.includes('.fm-srr{display:flex;flex-wrap:wrap;'));
  assert.ok(/\.fm-srr \.fm-sub\{display:block;overflow:hidden;text-overflow:ellipsis;/.test(css));
});

test('the what-if table of the rail (SK-9) fits the rail: fixed layout, ellipsis on the skill column, narrow level fields, no sideways scroll of the rail', () => {
  assert.ok(css.includes('.fm-rail{display:flex;flex-direction:column;min-height:0;overflow:hidden auto;'));
  assert.ok(css.includes('.fm-rail .fm-tbl{table-layout:fixed}'));
  assert.ok(css.includes('.fm-rail .fm-tbl th,.fm-rail .fm-tbl td{overflow:hidden;text-overflow:ellipsis}'));
  assert.ok(css.includes('.fm-rail .fm-lvl{width:100%;max-width:36px;padding:2px}'));
});

test('an input inside a bordered wrapper draws no outline of its own: the wrapper border is the one focus ring (search field, tag field); a bare input keeps the general ring', () => {
  assert.ok(css.includes('.fm-tag-add:focus-within{border-color:var(--fm-own)}\n.fm .fm-tag-add input:focus-visible{outline:none}'));
  assert.ok(css.includes('.fm .fm-search input:focus-visible{outline:none}'));
  assert.ok(css.includes('.fm :focus-visible{outline:2px solid var(--fm-own);outline-offset:2px}'), 'the general ring stays for an input without a wrapper');
  // every wrapper of an input that is drawn with a ring of its own is one of the two above
  for (const f of ['browser-view', 'hullpicker-view', 'flyas-view']) {
    const src = readFileSync(join(PLUGIN_ROOT, 'src', 'pages', `${f}.ts`), 'utf8');
    assert.ok(/cls: 'fm-search'/.test(src), `${f}: its search field sits in .fm-search`);
  }
});

test('the editor tools and the rail header wrap to a second line with a Fly as pilot chosen: no pilot button and no chip is ever cut, only the pilot name of the rail header gives way', () => {
  assert.ok(css.includes('.fm-ed-tools{display:flex;flex-wrap:wrap;'));
  assert.ok(css.includes('.fm-ed-tools>.fm-btn{display:block;flex:none;max-width:100%}'));
  assert.ok(css.includes('.fm-rail-h{display:flex;align-items:center;flex-wrap:wrap;'));
  assert.ok(css.includes('.fm-rail-h>.fm-chip{display:block;flex:none;line-height:16px}'));
  assert.ok(css.includes('.fm-skl>span:last-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'), 'the name is what the ellipsis takes');
  assert.ok(css.includes('.fm-rail-h>.fm-btn{flex:none;margin-left:auto}'));
});

test('the narrow strip row of a pilot without a result shows one dash, not five dashes without units', () => {
  assert.ok(css.includes('.fm-flyns>.fm-flyv.is-na:nth-child(n+2){display:none}'));
  assert.ok(css.includes('.fm-flyns>.fm-flyv.is-na::after{content:none}'));
});

test('the mutated note under a slot name wraps instead of being cut (the badge line of the slot list)', () => {
  assert.ok(css.includes('.fm-slc:has(>.fm-bdg){overflow:visible;white-space:normal}'));
});

test('the window toast overlays the panes (absolute, above the status lines) and never takes a row of the layout', () => {
  assert.ok(css.includes('.fm>div>div:has(>.fm-toast){position:absolute;right:8px;bottom:72px;z-index:40;width:min(420px,calc(100% - 16px))}'));
});

test('case and units stay as written: a chip in a group head and the value of a slot group head are not uppercased; the saved mark has its space as a margin', () => {
  assert.ok(css.includes('.fm-sr-g>.fm-chip,.fm-sr-g>.fm-bdg{text-transform:none;letter-spacing:0}'));
  assert.ok(css.includes('.fm-slg>span:nth-child(2){text-transform:none;letter-spacing:0}'));
  assert.ok(css.includes('.fm-saved::before{content:"\\2713";margin-right:.4em;color:var(--fm-ok-ink)}'));
});

test('the Why drawer close mark stands at the right edge of the drawer header', () => {
  assert.ok(css.includes('.fm-mb-h>.fm-ib{margin-left:auto}'));
});

test('a number field inside a form field (the SV-1 tolerance) is narrow, not full width, so the sentence around it stays whole', () => {
  assert.ok(css.includes('.fm-field input.fm-lvl{width:5ch;'));
  assert.ok(css.indexOf('.fm-field input,.fm-field textarea') < css.indexOf('.fm-field input.fm-lvl{'), 'it follows the general rule and is more specific');
});

test('a tree row with a note keeps its name on one line (ellipsis) and gives it 9em before the chips wrap, so rows of one kind have one height (61, 69, 75)', () => {
  assert.ok(css.includes('.fm-node.has-note>.fm-nm{flex:1 1 9em;white-space:nowrap}'));
});

test('a column head in the rail (the What if table) wraps to two lines and is never cut with an ellipsis (106)', () => {
  assert.ok(css.includes('.fm-rail .fm-tbl th{white-space:normal;overflow-wrap:anywhere;text-overflow:clip;'));
});

test('the Add to segmented control hugs its segments instead of stretching across the dialog (08)', () => {
  assert.ok(css.includes('.fm-seg{display:inline-flex;align-self:flex-start;'));
});

test('a menu header that names a fit, a module or a folder keeps its case as typed (17)', () => {
  assert.ok(css.includes('.fm-menu-h>.fm-nm{display:block;text-transform:none;letter-spacing:0}'));
});

// ---- 7b: the damage pattern picker board ---------------------------------------------------------------------------------------------
test('7b: the damage pattern snapshot is the Artifact file (version 1795869126-3bf9) with its source line, and the old local board stays as history', () => {
  const html = readFileSync(join(DESIGN_DIR, 'board-damage-pattern-2026-11-28.html'), 'utf8');
  const sha = createHash('sha256').update(html.slice(html.indexOf('\n') + 1)).digest('hex');
  assert.equal(sha, '5053e478cab125affb903920283dff9e51e4b721c52044556dba956726941cb9');
  assert.equal(html.split('\n')[0], `<!-- source: claude-design-artifact design-system version 1795869126-3bf9 project/eve-cyno/project/board-damage-pattern.html sha256 ${sha} -->`);
  assert.ok(existsSync(join(DESIGN_DIR, 'board-damage-pattern-2026-11-09.html')));
  for (const c of ['fm-dp-tabs', 'fm-dp-tab', 'fm-dp-custom', 'fm-dp-fields', 'fm-dp-f', 'fm-dp-sum', 'fm-dp-err', 'fm-dp-prev', 'fm-dp-pvt']) assert.equal(facts.classes.has(c), true, c);
});

// ---- 7: the motion delta board -----------------------------------------------------------------------------
const motionHtml = readFileSync(motionFile(), 'utf8');
test('7: the motion snapshot is the approved delta board (Artifact version 1795032757-8b6a), not one of the 27 contract boards', () => {
  const sha = createHash('sha256').update(motionHtml.slice(motionHtml.indexOf('\n') + 1)).digest('hex');
  assert.equal(sha, 'bb5c2d59d5a3ac322d6c44b9fd726dc7d0257cc5df72e19d98c0a098c223310b');
  assert.equal(motionHtml.split('\n')[0], `<!-- source: claude-design-artifact design-system version 1795032757-8b6a project/eve-cyno/project/board-fitmanager-motion.html sha256 ${sha} -->`);
  assert.equal(boards.some((b) => b.name === MOTION_BOARD), false);
  assert.equal(boardFacts().classes.has('mo-leave'), true);
  assert.match(motionHtml, /^data-t hooks \(tests select these\): none new/m);
});
test('7: main.css ends with the motion block, its blanket kill is rescoped to a root without a level and the old one is gone', () => {
  assert.ok(css.endsWith(`${MOTION_TAIL_HEAD}${motionCss()}`));
  assert.equal(css.includes(BLANKET_KILL), false);
  assert.ok(css.includes('@media (prefers-reduced-motion:reduce){.fm:not([data-motion]) *,.fm:not([data-motion]) *::before,.fm:not([data-motion]) *::after{animation:none!important;transition:none!important}}'));
  // the meter is a scaleX bar; the rule comes after the width rule it replaces (main.css:365), the knob override after main.css:109, and .fm-gauge-bar stays on --v
  const at = (needle: string): number => { const i = css.indexOf(needle); assert.ok(i >= 0, needle); return i; };
  assert.ok(at('.fm-meter>i{width:100%;transform-origin:0 50%;transform:scaleX(var(--v-x,0));transition:transform calc(var(--fm-dur-2)*var(--fm-motion)) linear}') > at('.fm-meter>i{display:block;width:var(--v,0%)'));
  assert.ok(at('.fm-sw[aria-checked="true"]::after{left:2px;transform:translateX(12px)}') > at('.fm-sw[aria-checked="true"]::after{left:14px'));
  assert.ok(css.includes('.fm-gauge-bar>i{display:block;width:var(--v,0%)'));
});
test('7: three levels and the tokens they resolve to: Full 180 / Reduced 120 / Off 0 for the card rise', () => {
  assert.ok(css.includes('.fm{--fm-dur-1:120ms;--fm-dur-2:180ms;--fm-travel-2:8px;--fm-motion:1;--fm-loop:running;'));
  assert.ok(css.includes('.fm[data-motion="reduced"]{--fm-motion:0;--fm-dur-1:120ms;--fm-dur-2:120ms;--fm-loop:paused}'));
  assert.ok(css.includes('.fm[data-motion="off"]{--fm-motion:0;--fm-dur-1:0ms;--fm-dur-2:0ms;--fm-loop:paused}'));
  assert.ok(css.includes('.fm-card{animation:fm-rise var(--fm-dur-2) var(--fm-ease-out);transition:border-color var(--fm-dur-1) linear}'));
  assert.ok(css.includes('.fm-card.mo-leave{animation:fm-out var(--fm-dur-1) var(--fm-ease-in) forwards;pointer-events:none}'));
});
test('7: motionOf reads ThemeInfo.motion: the three levels, null for anything else', () => {
  const bare = { ...THEME } as Partial<ThemeInfo>; delete bare.motion;                        // the host sends none (before plugin API 1.28.0)
  assert.equal(motionOf(bare as ThemeInfo), null);
  for (const bad of ['fast', '', 'FULL', 1, true, null, undefined, {}]) assert.equal(motionOf({ ...THEME, motion: bad } as unknown as ThemeInfo), null, String(bad));
  for (const m of ['full', 'reduced', 'off'] as const) assert.equal(motionOf({ ...THEME, motion: m } as ThemeInfo), m);
});
test('7: applyTheme writes data-motion on the root, and removes it when the host sends no level', () => {
  const { doc, root } = makeDom();
  for (const m of ['full', 'reduced', 'off'] as const) { applyTheme(asDoc(doc), asEl(root), { ...THEME, motion: m } as ThemeInfo); assert.equal(root.getAttribute('data-motion'), m); }
  const bare = { ...THEME } as Partial<ThemeInfo>; delete bare.motion;
  applyTheme(asDoc(doc), asEl(root), bare as ThemeInfo);
  assert.equal(root.getAttribute('data-motion'), null);
});
