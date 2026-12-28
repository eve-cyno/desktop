// The shipped page is the Facilities board's plugin part, byte for byte: the CSS block is cut out of the snapshot and compared, the sprite is built from the board's icon table.
// The page and the views declare every hook, class and state they write (HOOKS, CLASSES, STATES); each must be in the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CSS_FROM = '<style>\n';
const CSS_TO = '\n</style>';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const BOARDS = [
  { name: 'facilities', ver: '1797792900-aac9', sha: '0a7fc0bea052ac66f05065fd54f16754febd94a9ba2bd47dd77c962888890319' },
  { name: 'shell', ver: '1797459008-ed6c', sha: 'ca50e54866b51db40b423d8d1ae2c301e82c4bf2757f45b8b04aea29adf91395' },
  { name: 'prices', ver: '1798376795-700b', sha: '4aa3f264493ef0134c0221fccd8c8d9e16e3389dd68ac948c4204e5a3c9f2974' },
  { name: 'wizard', ver: '1797938742-d72d', sha: '80ab6c4509b43859eba41efb709d917faef7ba3035904c6f04f26724d73bcff7' },
  { name: 'projects', ver: '1798376795-700b', sha: 'eef270a526bbb2ac5e138707eac1baf0631d303ef11e85373047c27c323578fa' },
  { name: 'build', ver: '1797792900-aac9', sha: 'dadaeb882e8a778ab0cafd34f6c62a7cefc05ac7efcf6f81abaca634cb31c727' },
  { name: 'jobs', ver: '1797792900-aac9', sha: 'e748a107e5b439bc13961c75d9e7bcd18082335cb4aadcd884f682e3211b719e' },
  { name: 'tree', ver: '1797792900-aac9', sha: '88dcafdef473b673cec3a22452a61b5870bb40b7caef69440ddb3e63179f11af' },
  { name: 'materials', ver: '1797792900-aac9', sha: '9856a7d3fbe8a792078f153e08b093d666d38c2ffa84548b7034043b2f8b88f6' },
].map((b) => {
  const snap = read('design', `plugin-industry-${b.name}.html`);
  const head = snap.slice(0, snap.indexOf('<html'));
  const a = snap.indexOf(CSS_FROM), z = snap.indexOf(CSS_TO, a);
  assert.ok(a >= 0 && z > a, `the ${b.name} snapshot has its plugin CSS block`);
  // The hook list names a hook, then its attributes in parentheses ("(+data-id)", "(data-s esi|sde|manual)").
  const hookLine = /^data-t hooks: (.*)$/m.exec(head);
  // Some boards add a second hooks line for the states drawn on them later.
  const m7Line = /^M7 hooks[^:\n]*: (.*)$/m.exec(head);
  // Later boards add a third one, whose parentheses carry the attributes; its "State keys:" tail is not hooks.
  const m8Line = /^M8 hooks[^:\n]*: (.*?)(?: State keys:.*)?$/m.exec(head);
  // Each line may end in a full stop; strip it per line, or the first line's last hook keeps it once the second line follows.
  const hooks = [hookLine?.[1] ?? '', m7Line?.[1] ?? '', m8Line?.[1] ?? ''].map((l) => l.replace(/\([^)]*\)/g, '').trim().replace(/\.$/, '')).join(' ').split(/\s+/).filter(Boolean);
  // The Projects board writes its third line as prose, "... New hooks: a b (+data-id), c, d (the dialog, +data-id) e f. ...":
  // the hooks are the hyphenated words of that sentence once the parentheses are gone.
  const m8Prose = /^M8 \([^)]*\)[^\n]*? New hooks: (.*?)\.(?: |$)/m.exec(head);
  hooks.push(...(m8Prose?.[1] ?? '').replace(/\([^)]*\)/g, '').split(/[\s,]+/).filter((w) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(w)));
  // The wizard board writes its new hooks as one prose sentence, "... New hooks: where-warning (...), blocked-step (...), ... assumed-list (...).":
  // the hooks are the hyphenated words of that sentence outside the parentheses. px-legend is named in a line of its own, matched last.
  // Every line of that kind that names new hooks counts (one of them adds outside-more and outside-list).
  for (const irProse of head.matchAll(/^IND-REVIEW \([^)]*\)[^\n]*? New hooks: (.*?)\.(?: |$)/gm)) hooks.push(...(irProse[1] ?? '').replace(/\([^)]*\)/g, '').split(/[\s,]+/).filter((w) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(w)));
  // The board batch of 2026-12-21 names its new hooks in one prose line, "... board batch (...): New hooks: slots-edit (...), ..., defaults-rate, defaults-fee (...). Also drawn: ...":
  // the hooks are the hyphenated words of that sentence outside the parentheses (defaults-rate and its siblings are built from an id on the board, so only this line names them).
  for (const st of head.matchAll(/^IND-STEP0 board batch \([^)]*\)[^\n]*? New hooks: (.*?)\. (?:Also drawn|No new)/gm)) hooks.push(...(st[1] ?? '').replace(/\([^)]*\)/g, '').split(/[\s,]+/).filter((w) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(w)));
  // The hooks line of 2026-12-21 names its new hooks in one prose sentence, "... hooks (...): New hooks: time-lane lane-bar ... pilot-total. Also drawn: ...": the hyphenated words before "Also drawn".
  for (const m1 of head.matchAll(/^IND-M1 hooks \([^)]*\): New hooks: (.*?)\. Also drawn/gm)) hooks.push(...(m1[1] ?? '').replace(/\([^)]*\)/g, '').split(/[\s,]+/).filter((w) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(w)));
  if (/^T-B2:[^\n]*\(px-legend, IND-REVIEW/m.test(head)) hooks.push('px-legend');
  return { ...b, snap, css: snap.slice(a + CSS_FROM.length, z) + '\n', hooks, line1: `<!-- source: claude-design-artifact design-system version ${b.ver} project/eve-cyno/project/plugin-industry-${b.name}.html sha256 ${b.sha} -->` };
});
const snap = BOARDS.map((b) => b.snap).join('\n');
// The docked board (2026-12-23) is not one of the nine screen boards: its plugin CSS is the five docked rules below, written once before the ind-m1 group.
const DOCKED = { ver: '1797985321-fdfc', sha: '27e347f946a2173cf7eac310eb985cc6db75c238750fc1f4f5b40aad0f7417ae', file: 'board-ind-docked-2026-12-23.html' };
const dockedSnap = read('design', DOCKED.file);
const dockedLines = dockedSnap.split('\n');
const dockedAt = dockedLines.findIndex((l) => l.startsWith('.in-mmstate[data-s="reading"]'));
const dockedCss = dockedLines.slice(dockedAt, dockedLines.findIndex((l) => l.startsWith('.in-ask2[data-k="ok"]')) + 1);
// Wizard step 3 and 5 rules of the same board: the Blueprints table width, the Who builds header, order line and grid (contiguous after the docked rules), and the narrow fall-back of the w12 table.
const wizAt = dockedLines.findIndex((l) => l.startsWith('.in-cols.in-w12{grid-template-columns'));
const wizCss = dockedLines.slice(wizAt, dockedLines.findIndex((l) => l.startsWith('.in-m1 .in-pilots .in-pick:first-of-type')) + 1);
// Build or buy rules of the same board: the finish effect, the market bracket, the w13 table and the hint; contiguous after the Who builds rules, closed by the w13 narrow fall-back.
const bbAt = dockedLines.findIndex((l) => l.startsWith('.in-bbfin{display:block'));
const bbCss = dockedLines.slice(bbAt, dockedLines.findIndex((l, i) => i > bbAt && l.startsWith('.in-cols.in-w13.in-head{display:none}')) + 2);
const narrowAt = dockedLines.findIndex((l, i) => l.startsWith('.in-cols.in-w12{display:flex') && dockedLines[i - 1] === '@container (max-width:480px){');
const narrowCss = dockedLines.slice(narrowAt - 1, narrowAt + 2);
// The item row (icon slot, copy button, price trio, my market) is one CSS group that closes every board that draws items.
const ITEM_GROUP = '/* --- in group: item ';
const itemAt = (css: string): number => { const at = css.split('\n').findIndex((l) => l.startsWith(ITEM_GROUP)); return at < 0 ? css.split('\n').length : at; };
// A board may carry the Industry UX batch group  inside the item block; it ends with its own @container rule, closed by a line "}".
// The item group is what is left once that group is cut out; the group itself is written once, after the item group.
const BATCH_GROUP = '/* --- Industry UX batch';
const batchAt = (css: string): number => { const at = css.split('\n').findIndex((l) => l.startsWith(BATCH_GROUP)); return at < 0 ? css.split('\n').length : at; };
const batchEnd = (css: string): number => { const ls = css.split('\n'), at = batchAt(css); if (at >= ls.length) return at; const end = ls.findIndex((l, i) => i > at && l === '}'); return end < 0 ? ls.length : end + 1; };
// The Prices board closes with the re-price rules (dialog overlay, box, price basis row), after its item group; the other boards hold the overlay and box rules in their screen groups and the wizard batch holds .in-basis, so they are written once, where first met.
const F10_FROM = '.in-ovl{display:grid}';
const f10At = (css: string): number => { const ls = css.split('\n'); const at = ls.findIndex((l, i) => i > itemAt(css) && l === F10_FROM); return at < 0 ? ls.length : at; };
// The ind-step0 group (2026-12-20) is identical on the prices, wizard and projects boards and ends their first style block; it is written once, last, so no other block takes it along.
const STEP0_GROUP = '/* --- in group: ind-step0 ';
const step0At = (css: string): number => { const at = css.split('\n').findIndex((l) => l.startsWith(STEP0_GROUP)); return at < 0 ? css.split('\n').length : at; };
const step0End = (css: string): number => { const ls = css.split('\n'), at = step0At(css); const next = ls.findIndex((l, i) => i > at && l.startsWith('/* --- in group: ')); return next < 0 ? ls.length : next; };
const step0Block = (css: string): string[] => css.split('\n').slice(step0At(css), step0End(css)).filter((l) => l !== '');
// The ind-m1 group (2026-12-21) follows the ind-step0 group on the wizard board only and runs to the end of its first style block; it is written once, last.
const M1_GROUP = '/* --- in group: ind-m1 ';
const m1At = (css: string): number => { const at = css.split('\n').findIndex((l) => l.startsWith(M1_GROUP)); return at < 0 ? css.split('\n').length : at; };
const m1Block = (css: string): string[] => css.split('\n').slice(m1At(css)).filter((l) => l !== '');
const f10Block = (css: string): string[] => css.split('\n').slice(f10At(css), step0At(css)).filter((l) => l !== '');
const itemBlock = (css: string): string => { const ls = css.split('\n').slice(0, Math.min(f10At(css), step0At(css))); return [...ls.slice(itemAt(css), batchAt(css)), ...ls.slice(batchEnd(css))].join('\n').trimEnd(); };
const batchBlock = (css: string): string[] => css.split('\n').slice(batchAt(css), Math.min(batchEnd(css), step0At(css)));
const board = (n: string) => BOARDS.find((b) => b.name === n)!;

/**
 * The plugin CSS is the boards' blocks in board order: the first block whole, then every later block from its screen group on (the core is
 * identical on every board; a later group's one-line rule that an earlier block already holds, such as the .in-sk skeleton rules every board
 * copies, is written once). A group whose header an earlier block already wrote (the states group several boards repeat) is written once.
 * The two rules that the states group and then the shell group define (.in-notice and .in-panel) is written once, where
 * the later group puts it, with the later group's declarations first and the earlier group's other declarations after them: the cascade
 * the duplicated rules gave. The item group closes every board that has it, so it is written once, after every screen group, as on the boards.
 */
// The views 2 block of the pinned states board (board-ind-views-states-2026-12-23.html, revision 4) carries the rules for the blocked note and the narrow By stage rule; they are ported to main.css before the ind-m1 group, which stays last. The board's own copy of .in-link after it is board-only.
function viewsCss(): string[] {
  const css = read('design', 'board-ind-views-states-2026-12-23.html');
  const from = css.indexOf('/* --- views 2');
  assert.ok(from >= 0, 'the board marks its CSS block');
  const to = css.indexOf('/* board copy of the plugin main.css rule', from);
  assert.ok(to > from, 'the board closes the block with its own .in-link copy');
  return css.slice(from, to).split('\n').filter((l) => l !== '');
}

// The views 4 block of the same board (revision 4, frame 79) carries the By stage table widths, the name cell rules, the From stock wrap rule and the
// labelled wrap up to a 1169px pane. It runs from its header to the end of the style block and is ported verbatim right after the views 2 block:
// its container-query rules repeat lines the 480px block already holds, so it bypasses the one-line dedupe that would otherwise empty the query.
function views4Css(): string[] {
  const css = read('design', 'board-ind-views-states-2026-12-23.html');
  const from = css.indexOf('/* --- views 4');
  assert.ok(from >= 0, 'the board marks its views 4 block');
  const to = css.indexOf('</style>', from);
  assert.ok(to > from, 'the block ends the style block');
  return css.slice(from, to).split('\n').filter((l) => l !== '');
}

// The clarity board (2026-12-24). Its blocks clarity 1 (busy slot, finish placeholder), 2 (row lines), 3 (best price),
// 4 (the plugin root fills the view) and 5 (sticky view bar, busy line, re-plan error toast) are ported to main.css before the ind-m1 group.
const CLARITY = { ver: '1798128734-90cd', sha: 'b26b6c1653a56bbb2f0cf6a31a072381e5284625b3e80d914a927eb73d8917d8', file: 'board-ind-clarity-2026-12-24.html' };
const claritySnap = read('design', CLARITY.file);
function shortPageCss(): string[] {
  const from = claritySnap.indexOf('/* --- clarity 4');
  assert.ok(from >= 0, 'the board marks its clarity 4 block');
  const to = claritySnap.indexOf('/* footer, copied from static/main.css */', from);
  assert.ok(to > from, 'the board closes the block with its own footer copy');
  return claritySnap.slice(from, to).split('\n').filter((l) => l !== '');
}

function busyCss(): string[] {
  const from = claritySnap.indexOf('/* --- clarity 1');
  assert.ok(from >= 0, 'the board marks its clarity 1 block');
  const to = claritySnap.indexOf('/* --- clarity 2', from);
  assert.ok(to > from, 'the board starts its clarity 2 block after it');
  return claritySnap.slice(from, to).split('\n').filter((l) => l !== '');
}

function rowLinesCss(): string[] {
  const from = claritySnap.indexOf('/* --- clarity 2');
  assert.ok(from >= 0, 'the board marks its clarity 2 block');
  const to = claritySnap.indexOf('/* --- clarity 3', from);
  assert.ok(to > from, 'the board starts its clarity 3 block after it');
  return claritySnap.slice(from, to).split('\n').filter((l) => l !== '');
}

function bestCss(): string[] {
  const from = claritySnap.indexOf('/* --- clarity 3');
  assert.ok(from >= 0, 'the board marks its clarity 3 block');
  const to = claritySnap.indexOf('/* board only: a frozen hover */', from);
  assert.ok(to > from, 'the board closes the block before its frozen hover');
  return claritySnap.slice(from, to).split('\n').filter((l) => l !== '');
}

function longPageCss(): string[] {
  const from = claritySnap.indexOf('/* --- clarity 5');
  assert.ok(from >= 0, 'the board marks its clarity 5 block');
  const to = claritySnap.indexOf('/* board only: rules copied from static/main.css', from);
  assert.ok(to > from, 'the board closes the block with its own main.css copies');
  return claritySnap.slice(from, to).split('\n').filter((l) => l !== '');
}

// The layout board (2026-12-27, from the one of 2026-12-26 with block 3 changed and block 6 added). Its blocks layout 1 (names stay readable), 2 (Jobs, the structure profile and the Build or buy head), 3 (lane bars do
// not cover each other), 4 (closed lane groups) and 5 (project card, Split total, tables that stack) are ported to main.css before the ind-m1 group, in this order; block 6 (names that wrap, the timeline and the stepper on a narrow window, the Split's "N more") is the last block of the file.
const LAYOUT = { ver: '1798376795-700b', sha: '5c9bc171ccd19d5291a6b2cabe1ae9a4f908dbad451e22d4482274575c1777ea', file: 'board-ind-0710-layout2-2026-12-27.html' };
const layoutSnap = read('design', LAYOUT.file);
const LAYOUT_BLOCKS = [['/* --- layout 1', '/* --- end of layout 1 --- */'], ['/* --- layout 2', '/* --- layout 2 end --- */'],
  ['/* --- layout 3', '/* --- layout 3 end --- */'], ['/* --- layout 4', '/* --- layout 4 end --- */'],
  ['/* --- layout 5', '/* --- layout 5 end --- */']] as const;
const LAYOUT_LAST = ['/* --- layout 6', '/* --- layout 6 end --- */'] as const;
function layoutCss([start, end]: readonly [string, string]): string[] {
  const from = layoutSnap.indexOf(start);
  assert.ok(from >= 0, `the board has ${start}`);
  const to = layoutSnap.indexOf(end, from);
  assert.ok(to > from, `the board closes ${start}`);
  return layoutSnap.slice(from, to + end.length).split('\n').filter((l) => l !== '');
}

test('static/main.css carries the layout 1 to 5 rules verbatim, from the pinned board, in this order before the ind-m1 group', () => {
  assert.equal(createHash('sha256').update(layoutSnap).digest('hex'), LAYOUT.sha, 'the board is the pinned file byte for byte');
  const blocks = LAYOUT_BLOCKS.map((b) => layoutCss(b).join('\n') + '\n');
  const css = read('static', 'main.css');
  for (const block of blocks) assert.equal(css.split(block).length - 1, 1, 'main.css holds the block once, verbatim');
  assert.ok(css.includes(blocks.join('')), 'each block follows the one before it');
  assert.ok(css.indexOf(blocks.at(-1)!) < css.indexOf(M1_GROUP), 'the blocks sit before ind-m1');
  const six = layoutCss(LAYOUT_LAST).join('\n') + '\n';
  assert.equal(css.split(six).length - 1, 1, 'main.css holds layout 6 once, verbatim');
  assert.ok(css.endsWith(six), 'layout 6 is the last block of the file: it overrides the groups before it');
});

test('the stuck view bar stays under the open You pay popover (z 4) and a focused control is never scrolled under the bar or the toast (WCAG 2.4.11)', () => {
  assert.equal(createHash('sha256').update(claritySnap).digest('hex'), CLARITY.sha, 'the board is the pinned file byte for byte');
  const main = read('static', 'main.css');
  for (const css of [longPageCss().join('\n'), main]) {
    assert.match(css, /^\.in-wiz>\.in-viewbar\{position:sticky;top:0;z-index:3;/m);
    assert.ok(css.split('\n').includes('.in-wiz :is(button,input,select,textarea,a,[tabindex]):not(.in-viewbar *,.in-toast *){scroll-margin:64px 0 60px}'));
    assert.ok(!/^\.in\{[^}]*scroll-padding/m.test(css), 'scroll-padding on .in makes focusing a chip in the stuck bar jump the scroll');
  }
  assert.match(main, /^\.in-m1 \.in-sum\{[^}]*z-index:4\}/m, 'the popover context the bar must stay under');
});

function pluginCss(): string {
  const f = BOARDS[0]!.css.split('\n');
  const firstCore = f.slice(0, f.findIndex((l) => l.startsWith('/* --- in group: ') && !l.includes('core'))).join('\n');
  const out: string[] = [];
  const seen = new Set<string>();
  const groups = new Set<string>();
  const write = (lines: string[]): void => {
    let skip = false;
    for (const l of lines) {
      if (l.startsWith('/* --- in group: ')) {
        skip = groups.has(l);
        groups.add(l);
        if (skip) { while (out[out.length - 1] === '') out.pop(); }
      }
      if (skip) continue;
      if (/^\.[^\n]*\}$/.test(l) && seen.has(l)) continue;
      seen.add(l);
      out.push(l);
    }
  };
  const gap = (): void => { while (out[out.length - 1] === '') out.pop(); out.push(''); };
  BOARDS.forEach((b, i) => {
    const lines = b.css.split('\n').slice(0, Math.min(itemAt(b.css), step0At(b.css)));
    const group = lines.findIndex((l) => l.startsWith('/* --- in group: ') && !l.includes('core'));
    const from = i === 0 ? 0 : group;
    if (i > 0) assert.equal(lines.slice(0, group).join('\n').trimEnd(), firstCore.trimEnd(), `the ${b.name} core is the facilities core`);
    if (i > 0) gap();
    write(lines.slice(from));
  });
  gap();
  write(itemBlock(board('shell').css).split('\n'));
  for (const b of BOARDS) if (batchAt(b.css) < b.css.split('\n').length) { gap(); write(batchBlock(b.css)); }
  for (const b of BOARDS) if (f10At(b.css) < b.css.split('\n').length) { gap(); write(f10Block(b.css)); }
  gap();
  write(step0Block(board('prices').css));
  gap();
  write(dockedCss);
  write(wizCss);
  write(bbCss);
  write(narrowCss);
  write(viewsCss());
  for (const l of views4Css()) { out.push(l); if (/^\.[^\n]*\}$/.test(l)) seen.add(l); }
  write(busyCss());
  write(rowLinesCss());
  write(bestCss());
  write(shortPageCss());
  write(longPageCss());
  for (const b of LAYOUT_BLOCKS) write(layoutCss(b));
  write(m1Block(board('wizard').css));
  write(layoutCss(LAYOUT_LAST));
  // Merge the two rules the states group and the shell group both define; other repeated selectors (.in-stages on the build and tree boards) are
  // per-screen overrides that stay as the boards write them.
  const rule = /^(\.in-notice|\.in-panel)\{([^}]*)\}$/;
  const at = new Map<string, number>();
  out.forEach((l, n) => {
    const m = rule.exec(l);
    if (!m) return;
    const prev = at.get(m[1]!);
    if (prev !== undefined) {
      const decl = (s: string): [string, string][] => s.split(';').filter(Boolean).map((d) => [d.slice(0, d.indexOf(':')), d] as [string, string]);
      const later = decl(m[2]!), names = new Set(later.map(([k]) => k));
      const earlier = decl(rule.exec(out[prev]!)![2]!).filter(([k]) => !names.has(k));
      out[n] = `${m[1]}{${[...later, ...earlier].map(([, d]) => d).join(';')}}`;
      out[prev] = '\0';
    }
    at.set(m[1]!, n);
  });
  return out.filter((l) => l !== '\0').join('\n').replace(/\n+$/, '') + '\n';
}
// The header lines name the hooks; the later lines name theirs in prose, so the hooks drawn in the markup count too (the markup is the truth).
// The Industry UX batch line is prose with nested parentheses, so its hooks are named here and the test below checks the line names each.
const D1_HOOKS = ['profile-select', 'profile-delete', 'delete-tools', 'delete-selected', 'delete-corp', 'delete-help', 'delete-dialog', 'delete-cancel', 'delete-confirm', 'delete-count', 'delete-names', 'delete-name', 'delete-notice', 'delete-undo', 'npc-facts'];
// The wizard board names its price basis, shortfall and stock cover hooks in a prose line; several are drawn by a script helper, so the markup scan alone misses them.
const WIZARD_D1 = ((/^D1 hooks: (.*?)\. New classes:/m.exec(BOARDS.find((b) => b.name === 'wizard')!.snap)?.[1] ?? '').replace(/"[^"]*"/g, ' ').replace(/\([^)]*\)/g, ' ').split(/\s+/).filter((h) => /^[a-z0-9-]+$/.test(h)));
const BOARD_HOOKS = new Set(BOARDS.flatMap((b) => [...b.hooks, ...(b.name === 'facilities' ? D1_HOOKS : []), ...(b.name === 'wizard' ? WIZARD_D1 : []), ...[...b.snap.matchAll(/data-t="([a-z0-9-]+)"/g)].map((m) => m[1]!),
  // The draft helpers draw their buttons through btn(label, hook, ...): the hook is a literal of the board script, not a data-t attribute.
  ...[...b.snap.matchAll(/\bbtn\('[^']*','([a-z0-9-]+)'/g)].map((m) => m[1]!), ...[...b.snap.matchAll(/\bindNote\('([a-z0-9-]+)'/g)].map((m) => m[1]!),
  // indSeg(hook, labels, on) draws the Prices row toggle (assume-side) through a literal argument.
  ...[...b.snap.matchAll(/\bindSeg\('([a-z0-9-]+)'/g)].map((m) => m[1]!),
  // indAsk(kind, hook, ...) draws the re-plan and Undo questions (undo-ask) through a literal argument.
  ...[...b.snap.matchAll(/\bindAsk\('[a-z]+','([a-z0-9-]+)'/g)].map((m) => m[1]!),
  // msg(kind, hook, ...) and wchip(label, kind, hook) draw their hook through a literal argument too.
  ...[...b.snap.matchAll(/\bmsg\('[a-z]+','([a-z0-9-]+)'/g)].map((m) => m[1]!), ...[...b.snap.matchAll(/\bwchip\('[^']*','[a-z]+','([a-z0-9-]+)'/g)].map((m) => m[1]!)]));
for (const m of dockedSnap.matchAll(/data-t="([a-z0-9-]+)"/g)) BOARD_HOOKS.add(m[1]!);

// The views states board (2026-12-23, revision 4, frames 64-79): the Tree and Raw materials states the docked board does not draw, the blocked-note states (74-78) and the By stage table with large values and long group names (79). It adds the views 2 and views 4 CSS blocks and no class; its hooks and data-s values count with the other boards.
const VIEWS = { ver: '1798051195-2abf', sha: '18e0872b4887f7ec5d1d0eecfdfaa2166111a734ba88bb6e244bc08bb1332d55', file: 'board-ind-views-states-2026-12-23.html' };
const viewsSnap = read('design', VIEWS.file);
for (const m of viewsSnap.matchAll(/data-t="([a-z0-9-]+)"/g)) BOARD_HOOKS.add(m[1]!);
// The layout board of 2026-12-27 draws the "N more" button of the Split.
for (const m of layoutSnap.matchAll(/data-t="([a-z0-9-]+)"/g)) BOARD_HOOKS.add(m[1]!);
// The clarity board (frames 108-111) draws the error toast and its Retry.
for (const m of claritySnap.matchAll(/data-t="([a-z0-9-]+)"/g)) BOARD_HOOKS.add(m[1]!);
// The reads board draws what a plan lacks on Build or buy.
for (const m of read('design', 'board-ind-0710-reads-2026-12-27.html').matchAll(/data-t="([a-z0-9-]+)"/g)) BOARD_HOOKS.add(m[1]!);

const BOARD_CLASSES = new Set([...pluginCss().matchAll(/\.(ind?(?:-[a-z0-9]+)*)\b/g)].map(m => m[1]!));
const BOARD_STATES = new Set([...pluginCss().matchAll(/\[data-s="([^"]+)"\]/g)].map(m => m[1]!));
for (const m of dockedSnap.matchAll(/data-s="([a-z0-9_-]+)"/g)) BOARD_STATES.add(m[1]!);
for (const m of viewsSnap.matchAll(/data-s="([a-z0-9_-]+)"/g)) BOARD_STATES.add(m[1]!);
for (const m of claritySnap.matchAll(/data-s="([a-z0-9_-]+)"/g)) BOARD_STATES.add(m[1]!);

test('the IND-VIEWS states board is the Artifact version this port was checked against (1798051195-2abf), and what only it draws is accepted', () => {
  assert.equal(createHash('sha256').update(viewsSnap).digest('hex'), VIEWS.sha, 'the board is the Artifact file byte for byte');
  assert.match(VIEWS.ver, /^\d{10}-[0-9a-f]{4}$/);
  assert.equal(VIEWS.ver, '1798051195-2abf');
  assert.ok(viewsSnap.includes('2026-12-23') && VIEWS.file.includes('2026-12-23'));
  for (const h of ['raw-note', 'mat-count', 'cost-total', 'decision-off']) assert.ok(BOARD_HOOKS.has(h), `${h} is on the states board`);
  assert.ok(BOARD_STATES.has('ghost'), 'data-s ghost is drawn by the states board');
  assert.ok(!dockedSnap.includes('data-t="decision-off"') && !dockedSnap.includes('data-s="ghost"'), 'the two are drawn only by the states board');
  assert.ok(/^New classes: none\./m.test(viewsSnap), 'the board adds no class');
});

test('the IND-DOCKED board is the Artifact version this port was checked against (1797985321-fdfc), and its five CSS rules are the docked rules', () => {
  assert.equal(createHash('sha256').update(dockedSnap).digest('hex'), DOCKED.sha, 'the board is the Artifact file byte for byte');
  // The board file does not carry its Artifact version (the other boards name theirs in a source line), so the file's own date and the pinned version are what can be checked.
  assert.match(DOCKED.ver, /^\d{10}-[0-9a-f]{4}$/, 'the pinned Artifact version has the version shape');
  assert.equal(DOCKED.ver, '1797985321-fdfc', 'the pin is the version this port was checked against');
  assert.ok(dockedSnap.includes('2026-12-23') && DOCKED.file.includes('2026-12-23'), 'the board file is the 2026-12-23 board');
  assert.equal(dockedCss.length, 5, 'five docked rules');
  assert.equal(wizCss.length, 7, 'the Blueprints width rule and the six Who builds rules');
  assert.deepEqual(narrowCss, ['@container (max-width:480px){', dockedLines[narrowAt]!, '}']);
  assert.equal(dockedLines[dockedAt + 5], wizCss[0], 'the wizard rules follow the docked rules on the board');
  for (const h of ['mm-docked-pick', 'mm-docked-character', 'mm-docked-read', 'mm-docked-state', 'mm-docked-use', 'mm-docked-allow', 'docked-block', 'structure-docked', 'station-docked', 'structure-docked-note', 'station-docked-note', 'docked-character', 'docked-allow', 'docked-cancel']) assert.ok(BOARD_HOOKS.has(h), `${h} is on the docked board`);
  assert.ok(BOARD_CLASSES.has('in-docked'));
  for (const st of ['idle', 'reading', 'structure', 'station', 'in-space', 'name-unreadable', 'no-scope', 'no-token-scope', 'declined', 'failed', 'ask-failed']) assert.ok(dockedSnap.includes(`data-s="${st}"`), `state ${st} is on the board`);
});

test('the Prices product row (IND-DOCKED 2b) declares the board hooks of frames 32-39 and writes them', () => {
  const hooks = new Set(declared('HOOKS'));
  const priceViews = read('src', 'ui', 'prices.ts');
  for (const h of ['product-rows', 'product-row', 'prod-name', 'prod-qty', 'prod-unit', 'prod-total', 'prod-state', 'prod-source', 'prod-age', 'prod-error', 'product-compare']) {
    assert.ok(hooks.has(h), `${h} is declared`);
    assert.ok(BOARD_HOOKS.has(h), `${h} is on the board`);
  }
  for (const h of ['product-rows', 'product-row', 'product-compare']) assert.ok(priceViews.includes(`'${h}'`), `${h} is written by prices.ts`);
  assert.ok(priceViews.includes("'prod'") && /\$\{pre\}-name/.test(priceViews), 'the row writes prod-* through one prefix');
});

test('the snapshots are the Artifact version this port was checked against (shell at 1797459008-ed6c, wizard at 1797938742-d72d, projects at 1797813001-d059, the other six at 1797792900-aac9)', () => {
  for (const b of BOARDS) {
    assert.equal(b.snap.split('\n')[0], b.line1, b.name);
    assert.equal(createHash('sha256').update(b.snap.slice(b.snap.indexOf('\n') + 1)).digest('hex'), b.sha, `${b.name}: the rest is the Artifact file byte for byte`);
  }
  // The wizard board declares its new hooks in a prose line, and px-legend in a line of its own.
  for (const h of ['where-warning', 'blocked-step', 'edit-places', 'blocked-note', 'not-planned', 'stage-state', 'cost-buy-b', 'cost-buy-m', 'total-market', 'partial-plan', 'create-reason', 'blocked-amounts', 'old-basis-line', 'assumed-more', 'assumed-list', 'outside-more', 'outside-list', 'px-legend']) assert.ok(board('wizard').hooks.includes(h), `IND-REVIEW ${h}`);
  assert.ok(board('facilities').hooks.length === 133, 'the facilities board lists its 133 hooks');
  const d1 = /^D1 hooks.*$/m.exec(board('facilities').snap)?.[0] ?? '';
  for (const h of D1_HOOKS) assert.ok(d1.includes(h), `the D1 line names ${h}`);
  // Facilities fix: pickers by name, Refresh reasons, and profile export and import.
  for (const h of ['kind-option', 'system-search', 'system-results', 'system-option', 'system-pick', 'system-none', 'station-select', 'station-reading', 'station-error', 'station-retry', 'station-none', 'structure-type-select', 'structure-id', 'structure-id-help', 'refresh-why',
    'export-profile', 'export-all', 'export-panel', 'export-code', 'export-select', 'export-id', 'export-note', 'export-done', 'import-open', 'import-panel', 'import-code', 'import-preview', 'import-row', 'import-error', 'import-confirm', 'import-cancel']) assert.ok(board('facilities').hooks.includes(h), `ind-fac ${h}`);
  // Facilities: small fixes, the corporation import and the structures-you-used list.
  for (const h of ['structure-type-other', 'system-help', 'station-partial', 'export-saved', 'export-all-why', 'corp-import', 'corp-panel', 'corp-prompt', 'corp-allow', 'corp-decline', 'corp-refused', 'corp-reading', 'corp-result', 'corp-row', 'corp-no-role', 'corp-no-director', 'corp-none', 'corp-partial', 'corp-done',
    'used-open', 'used-panel', 'used-prompt', 'used-allow', 'used-decline', 'used-refused', 'used-reading', 'used-list', 'used-row', 'used-add', 'used-none', 'used-unreadable', 'used-done', 'rigs-not-given', 'tax-assumed']) assert.ok(board('facilities').hooks.includes(h), `ind-fac round 2 ${h}`);
  // Facilities: the corporation and used-structure states that were still missing.
  for (const h of ['corp-reauth', 'corp-ask-failed', 'corp-npc', 'corp-npc-skipped', 'corp-signed-out', 'corp-failed', 'corp-retry', 'corp-data-off', 'corp-rigs-not-read', 'corp-stopped', 'corp-skipped',
    'used-ask-failed', 'used-no-access', 'used-npc', 'used-more', 'used-unavailable']) assert.ok(board('facilities').hooks.includes(h), `ind-fac round 3 ${h}`);
  for (const h of ['profile-list', 'rig-slot', 'sov-confirm', 'result-row', 'fc-disclaimer', 'rig-picker', 'rig-option', 'rig-pick', 'tax-field', 'index-field', 'prefill-note', 'age-esi', 'rig-remove', 'rig-removed', 'rig-remove-confirm', 'rig-remove-yes', 'rig-remove-keep']) assert.ok(board('facilities').hooks.includes(h), h);
  for (const h of ['nav', 'nav-facilities', 'nav-prices', 'nav-projects', 'panel', 'storage-banner', 'storage-text', 'storage-meter', 'reset-notice', 'reset-dismiss', 'retry']) assert.ok(board('shell').hooks.includes(h), h);
  for (const h of ['price-search', 'price-search-go', 'search-results', 'search-result', 'product-name', 'price-line', 'price-progress', 'material-row', 'mat-state', 'mat-age', 'price-retry', 'total-amount', 'total-note']) assert.ok(board('prices').hooks.includes(h), h);
  for (const h of ['card-actions', 'project-pause', 'project-resume', 'project-done', 'project-delete', 'card-paused-note', 'card-done-note', 'delete-confirm', 'delete-confirm-yes', 'delete-cancel']) assert.ok(board('projects').hooks.includes(h), `M8 ${h}`);
  for (const h of ['project-card', 'card-title', 'card-qty', 'card-state', 'card-stages', 'card-stage', 'card-progress', 'card-finish', 'card-cost', 'tab-active', 'tab-planned', 'tab-done', 'new-project', 'open-planned', 'card-created', 'notify-toggle', 'notify-permission', 'notify-event']) assert.ok(board('projects').hooks.includes(h), h);
  for (const h of ['build-head', 'counter-todo', 'step-row', 'step-verb', 'step-copy', 'step-looks-done', 'job-ask', 'job-confirm', 'job-reject', 'age-jobs', 'age-stock', 'copy-fallback', 'copy-field', 'copy-close', 'rebaseline-notice', 'recompute-offer', 'recompute-versions', 'official-install', 'official-scope', 'age-combined', 'age-src']) assert.ok(board('build').hooks.includes(h), h);
  for (const h of ['job-head', 'job-row', 'job-match', 'job-unmatched', 'ask-dialog', 'ask-reason', 'ask-reason-code', 'ask-candidate', 'ask-later', 'carried-list', 'carried-row', 'carried-job-state', 'carried-missing', 'carried-delivered', 'carried-cancelled', 'official-install', 'age-combined', 'age-src']) assert.ok(board('jobs').hooks.includes(h), h);
  // The AI Chat states of the Assist pane, drawn on the existing proposal markup.
  const jobsMarkup = new Set([...board('jobs').snap.matchAll(/data-t="([a-z0-9-]+)"/g)].map(m => m[1]!));
  for (const h of ['ai-assist-header', 'ai-assist-off', 'proposal-stale']) assert.ok(board('jobs').hooks.includes(h) || jobsMarkup.has(h), `M9 ${h}`);
  assert.ok(board('jobs').snap.includes('data-kind="flip"') && board('jobs').snap.includes('.in-prop[data-stale="1"]{opacity:.6}'), 'M9 flip row and its stale rule');
  for (const h of ['tree-head', 'tree-count', 'filter-bar', 'scope-toggle', 'filter-chip', 'stage-chips', 'tree-search', 'tree-list', 'tree-header', 'tree-row', 'row-toggle', 'row-below', 'row-need', 'row-stock', 'row-make', 'decision', 'row-state', 'row-more', 'tree-footer', 'tree-detail', 'detail-recipe', 'detail-explain', 'detail-actions', 'detail-close', 'detail-materials', 'large-tree-note', 'msg-noshare', 'official-install', 'official-scope', 'age-combined', 'age-src']) assert.ok(board('tree').hooks.includes(h), h);
  for (const h of ['mat-head', 'mat-count', 'age-stock', 'age-depth', 'copy-multibuy', 'toast', 'section-buy', 'section-stock', 'section-running', 'group-row', 'group-subtotal', 'mat-header', 'mat-row', 'mat-name', 'mat-qty', 'mat-price', 'mat-total', 'surplus-list', 'surplus-row', 'surplus-value', 'estimate-chip', 'mat-estimate', 'running-note', 'cost-total', 'msg-noshare', 'official-install', 'copy-fallback', 'copy-field', 'copy-close', 'age-combined', 'age-src']) assert.ok(board('materials').hooks.includes(h), h);
  for (const h of ['stepper', 'step-body', 'target-search', 'target-row', 'paste-input', 'qty', 'goal-toggle', 'rule-note', 'facility-pick', 'facility-form', 'can-build', 'bp-row', 'bp-source', 'bp-me', 'bp-te', 'assumed-chip', 'index-clash', 'scope-state', 'official-state', 'draft-restored', 'assist-source', 'assist-left-out']) assert.ok(board('wizard').hooks.includes(h), h);
});

test('the facilities board says what round 2 settled: five catalog structures, one sentence per import refusal, the ESI limits', () => {
  const f = board('facilities').snap;
  assert.ok(f.includes("var STYPES=['Raitaru','Azbel','Sotiyo','Athanor','Tatara'];"), 'only the engine catalog structures are offered');
  assert.ok(f.includes('not in the catalog: no bonuses computed'), 'a stored type outside the catalog is marked');
  assert.ok(f.includes('id="in-f-sid" type="text" inputmode="numeric"'), 'the structure ID is a numeric text field');
  assert.ok(f.includes("btn('Select all','export-select')") && f.includes('Ctrl+C'), 'Select all has no copy icon and names Ctrl+C');
  assert.ok(f.includes('31000000 to 31999999'), 'the system help line covers wormholes');
  const reasons = ['not-facilities', 'other-version', 'too-long', 'too-many', 'damaged', 'bad-value', 'unknown-system', 'unknown-structure', 'unknown-rig', 'storage-full'];
  for (const r of reasons) assert.match(f, new RegExp(`\\['${r}','[^']*nothing was changed\\.'\\]`), r);
  for (const s of ['esi-corporations.read_structures.v1', 'esi-assets.read_corporation_assets.v1', 'esi-universe.read_structures.v1', 'ESI has more pages and Industry reads only the first.', 'ESI does not give the rigs of a structure your corporation does not own.', 'Tax: not from ESI, 0% assumed.']) assert.ok(f.includes(s), s);
  assert.ok(!f.includes('esi-search'), 'the structure search by name is not drawn');
});

test('the facilities board says what round 3 settled: every corporation and used-list outcome has its own line', () => {
  const f = board('facilities').snap;
  for (const s of [
    'Allow reloads Industry, so your unsaved edits are lost: press Not now, save them, then import again.',
    'rigs need the Director role.',
    're-authorise the character in Settings &gt; Characters, then press Import from corporation again.',
    'turn on corporation data for a character in Settings &gt; Characters',
    'Could not ask for the permission',
    'Your character is in an NPC corporation, which owns no structures. Nothing was imported.',
    'No character is signed in.',
    'Rigs and services were not read: ESI stopped at page 7 of 12, so no rigs or services were changed.',
    'Added 2, Updated 1, Unchanged 1, Skipped 3.',
    'Rigs and service modules were not read from ESI: that needs the Director role in the corporation that owns the structure.',
    '2 structures could not be read from ESI: they may be gone, or ESI did not answer. Press Add structures you used to try again.',
    'not readable (no docking access)',
    'NPC stations; add those with Kind NPC station.',
    'Read 15 more',
    'Turn on sharing in Assets.',
    'Assets has not read your jobs yet; open Assets and refresh.',
    'None of the industry jobs Industry has read ran in a structure.',
    'Close the import first.',
    'Wormhole system 31000123',
  ]) assert.ok(f.includes(s), s);
  assert.match(f, /f6:\{id:'f6',name:'[^']+',type:'Raitaru'[^}]*sid:'1000000000004'[^}]*sys:'Home'[^}]*sysid:'30000001'[^}]*svc:\[\]/, 'the not-owned sample has its own id and name and no service');
});

test('the facilities board says what round 4 settled: declined assets, the services fallback, no stored ownership, the export and import failures', () => {
  const f = board('facilities').snap;
  const body = f.slice(f.indexOf('<html'));
  // This round's hooks are drawn, not only named in the header line.
  for (const h of ['corp-assets-declined', 'import-why', 'corp-refused', 'corp-no-director', 'corp-data-off', 'corp-stopped', 'used-unreadable', 'rigs-not-given', 'export-all-why', 'import-error']) {
    assert.ok(body.includes(`'${h}'`) || body.includes(`data-t="${h}"`), `round 4 ${h} is drawn`);
  }
  for (const h of ['corp-assets-declined', 'import-why']) assert.ok(board('facilities').hooks.includes(h), `round 4 ${h} is listed`);
  for (const s of [
    'You declined the extra permissions, so nothing was imported. Your profiles stay as they are. The permissions are not asked for again until Industry restarts.',
    'You declined the assets permission, so rigs were not read. The profiles were made; services come from the structure list. The assets permission is not asked for again until Industry restarts.',
    'Rigs were not read: reading corporation assets needs the Director role. The profiles were made; services come from the structure list.',
    'Rigs were not read: turn on corporation data for a character in Settings &gt; Characters, then import again. The profiles were made; services come from the structure list.',
    'press Not now, save them, then press Add structures you used again.',
    'Importing needs two more permissions for Industry: ',
    'Importing needs one more permission for Industry: ',
    'The import stopped: ESI rate limit or pause. What was imported before the stop is kept.',
    "a sample of Assets' own message",
    '"Ansiblex Home Gate": structure type 35841 cannot be shared: it is neither in the engine catalog nor an Upwell citadel.',
    ' Export all is off. Export profiles one at a time.',
    'These profiles make a share code over 64 KiB. Share fewer at once.',
    'Import is off until the engine catalog lists its rigs.',
    'Import failed: the store refused a write. Nothing was imported.',
    'Import failed: the store refused a write. 1 imported profile could not be removed; delete it by hand.',
    'Low-sec as the code says; the systems list gives Null-sec',
  ]) assert.ok(body.includes(s), s);
  for (const s of ['to be asked again', 'rigs and services need the Director role', 'ESI paused Industry', 'permissions for this character', 'permission for this character: \'+need', 'notOwned', 'access lists, they may be gone']) assert.ok(!body.includes(s), `gone: ${s}`);
  assert.ok(body.includes('(o.mismatch&&i==1?MISMATCH:r[4])'), 'the mismatch row shows the differing class in place of the code one');
  assert.equal(body.split('ESI does not give the rigs of a structure your corporation does not own.').length - 1, 1, 'the not-owned line is in one place, the used list');
  assert.match(body, /function usedView\(o\)\{[\s\S]*?data-t="rigs-not-given">ESI does not give the rigs[\s\S]*?function RENDER/, 'and that place is the used list');
  // Frames for the new states.
  for (const s of ["{corp:'noassets'}", 'nocat:1', "imp:'writefail'", "imp:'writeleft'", 'mismatch:1', 'expFail:1', 'unshare:1', 'badShare:1', "rigSrc:'user'"]) assert.ok(body.includes(s), `frame ${s}`);
});

test('the facilities board says what round 5 settled: who a permission is for, when it is asked again, the fallback rigs line, refused Save', () => {
  const body = board('facilities').snap.slice(board('facilities').snap.indexOf('<html'));
  for (const s of [
    'Rigs were not read from ESI: reading them needs the Director role, the assets permission and corporation data turned on in Settings &gt; Characters. Services come from the structure list.',
    'Rigs and service modules were not read from ESI: that needs the Director role in the corporation that owns the structure.',
    'Prefilling a structure needs one more permission for Industry: esi-universe.read_structures.v1. It is optional. The name is shown live and never stored. You can fill the profile by hand instead.',
    'Reading them needs one more permission for Industry: esi-universe.read_structures.v1. It is optional and asked only now.',
    'You declined the extra permission, so no structure was read. Your profiles stay as they are. The permission is not asked for again until Industry restarts.',
    'Could not save the profile',
    'The label holds an invisible or control character.',
    'The label is blank.',
    'The label must be text of 1 to 100 characters.',
    'The label starts or ends with white space.',
  ]) assert.ok(body.includes(s), s);
  for (const s of ['permission for this character', 'It is not asked for again', 'They are not asked for again', 'that owns the structure. Services come from the structure list.']) assert.ok(!body.includes(s), `gone: ${s}`);
  assert.ok(body.includes("fld('label','Label',o.saveErr?SAVEBAD[o.saveErr][0]:p.name,'manual',{inv:!!o.saveErr})"), 'a refused Save marks the label field invalid');
  for (const s of ["{sel:'f1',src:'esi',rigSrc:'user'}", "saveErr:'invisible'", "saveErr:'blank'", "saveErr:'length'", "saveErr:'padded'"]) assert.ok(body.includes(s), `frame ${s}`);
});

test('the item group is one block, last on each of the nine boards that draw items', () => {
  const block = itemBlock(board('shell').css);
  assert.ok(block.startsWith(ITEM_GROUP) && block.includes('.in-thumb{') && block.includes('.in-copy-name{'), 'the shell board has the item group');
  for (const b of BOARDS) {
    assert.ok(itemBlock(b.css) === block, `${b.name}: the item group is the shell one, with nothing after it`);
    // the Facilities board names its item hooks in the "Item cells" note, not in a "data-t hooks:" line
    const named = b.name === 'facilities' ? read('design', 'plugin-industry-facilities.html') : b.hooks.join(' ');
    for (const h of ['item', 'item-ico', 'copy-name']) assert.ok(named.includes(h), `${b.name}: ${h}`);
  }
  assert.ok(board('facilities').css.includes('.in-rig .in-item{flex:1 1 200px}'), 'a long rig name wraps its row, not the page');
});

test('the five project boards carry the same project sub-nav hooks, and the shell no longer says Jobs and Materials are for later milestones', () => {
  const nav = ['proj-nav', 'proj-nav-build', 'proj-nav-jobs', 'proj-nav-tree', 'proj-nav-materials', 'proj-nav-prices'];
  for (const n of ['build', 'jobs', 'tree', 'materials', 'prices']) {
    for (const h of nav) assert.ok(board(n).hooks.includes(h), `${n}: ${h}`);
    const html = read('design', `plugin-industry-${n}.html`);
    assert.ok(html.includes(`data-t="proj-nav-\'+t[0]+\'" aria-selected="\'+(sel==t[0])+\'"`), `${n}: the strip marks the current item with aria-selected`);
    assert.ok(html.includes(`pnav('${n}')`), `${n}: the board draws the strip for itself`);
    assert.ok(html.includes("['materials','Materials'],['prices','Prices']"), `${n}: the strip lists Prices after Materials`);
  }
  assert.ok(!board('shell').hooks.includes('proj-nav'), 'the shell nav stays as it was');
});

test('the ind-step0 CSS group is identical on the prices, wizard and projects boards and is written once, verbatim, at the end of the plugin CSS', () => {
  const group = step0Block(board('prices').css).join('\n');
  assert.ok(group.startsWith(STEP0_GROUP) && group.includes('.ind-assume{') && group.includes('.ind-slots{'), 'the prices board has the group');
  for (const n of ['wizard', 'projects']) assert.equal(step0Block(board(n).css).join('\n'), group, `${n}: the ind-step0 group is the prices one`);
  for (const b of BOARDS) if (!['prices', 'wizard', 'projects'].includes(b.name)) assert.ok(!b.css.includes(STEP0_GROUP), `${b.name} has no ind-step0 group`);
  const css = pluginCss();
  assert.equal(css.split('\n').filter((l) => l.startsWith(STEP0_GROUP)).length, 1, 'the group header is written once');
  assert.equal(css.split(group).length - 1, 1, 'the group is written once, verbatim');
  assert.ok(css.indexOf(group) < css.indexOf(M1_GROUP), 'the group comes before the ind-m1 group');
});

test('ind-m1 is written once and comes last (layout 6 follows it)', () => {
  const group = m1Block(board('wizard').css).join('\n');
  assert.ok(group.startsWith(M1_GROUP) && group.includes('.in-m1{') && group.includes('.in-pick'), 'the wizard board has the group');
  for (const b of BOARDS) if (b.name !== 'wizard') assert.ok(!b.css.includes(M1_GROUP), `${b.name} has no ind-m1 group`);
  const css = pluginCss();
  assert.equal(css.split('\n').filter((l) => l.startsWith(M1_GROUP)).length, 1, 'the group header is written once');
  assert.equal(css.split(group).length - 1, 1, 'the group is written once, verbatim');
  assert.ok(css.endsWith(group + '\n' + layoutCss(LAYOUT_LAST).join('\n') + '\n'), 'the group is the last thing in the plugin CSS (after ind-step0), followed only by layout 6, which overrides it');
  assert.equal(read('static', 'main.css'), css, 'static/main.css carries it');
});

test('the board head parser reads the IND-M1 hook line', () => {
  for (const h of ['time-lane', 'lane-bar', 'change-line', 'pilot-pick', 'pilot-total', 'start-copy', 'slots-by-pilot', 'inv-set']) assert.ok(board('wizard').hooks.includes(h), h);
  assert.ok(!board('wizard').hooks.includes('Also'), 'the parser stops at the sentence end');
});

test('every class a board header names under "Classes used" is a class of the plugin CSS (ind-* included)', () => {
  let named = 0;
  for (const b of BOARDS) {
    const head = b.snap.slice(0, b.snap.indexOf('<html'));
    for (const m of head.matchAll(/\b[Cc]lasses used(?: here)?: ((?:ind?-[a-z0-9-]+(?: |(?=\.)|$))+)/gm)) {
      for (const c of m[1]!.split(/\s+/).filter(Boolean)) { named++; assert.ok(BOARD_CLASSES.has(c), `${b.name}: ${c} is named in the header and is not in the CSS`); }
    }
  }
  const wiz = board('wizard').snap.slice(0, board('wizard').snap.indexOf('<html'));
  const wl = /Classes used: ((?:ind-[a-z0-9-]+ ?)+)\./.exec(wiz)?.[1]?.trim().split(' ') ?? [];
  assert.ok(wl.includes('ind-assume') && wl.includes('ind-th') && wl.length >= 14, 'the wizard header names its ind-* classes');
  assert.ok(named >= 40, `the headers name their classes (${named})`);
});

test('static/main.css carries the views 4 By stage rules verbatim, after the views 2 block and before ind-m1', () => {
  const block = views4Css();
  const rules = ['.in-cols.in-w13{grid-template-columns:minmax(0,1.4fr) 120px 120px 120px 120px 160px 88px minmax(0,1fr)}',
    '.in-cols.in-w13>.in-wchips>.in-xp{flex:none}',
    '.in-cols.in-w13>.in-wchips>.in-name{flex:0 1 auto;min-width:0;max-width:calc(100% - 24px)}',
    '.in-cols.in-w13>.in-mono:nth-child(6){white-space:normal}',
    '@container (max-width:1169px){',
    '.in-cols.in-w13>:first-child{flex:1 0 100%;min-width:0}',
    '.in-cols.in-w13>[data-l]:not(:first-child)::before{content:attr(data-l) ": ";color:var(--in-text-dim)}'];
  for (const r of rules) assert.ok(block.includes(r), `the board block has ${r}`);
  const css = read('static', 'main.css');
  const text = block.join('\n') + '\n';
  assert.equal(css.split(text).length - 1, 1, 'main.css holds the block once, verbatim, with its container query whole');
  assert.ok(css.indexOf('/* --- views 2') < css.indexOf(text) && css.indexOf(text) < css.indexOf(M1_GROUP), 'the block sits after views 2 and before ind-m1');
  assert.ok(css.indexOf(text) > css.indexOf('.in-cols.in-w13{grid-template-columns:minmax(0,1.1fr)'), 'the new tracks come after the old ones, so they win');
});

test('static/main.css carries the IND-CLARITY board rule that lets the plugin root fill the view (frame 106), from the pinned board', () => {
  assert.equal(createHash('sha256').update(claritySnap).digest('hex'), CLARITY.sha, `the board is the Artifact file of version ${CLARITY.ver} byte for byte`);
  const block = shortPageCss();
  assert.equal(block.at(-1), 'body>.in>*{flex-shrink:0}');
  const css = read('static', 'main.css');
  assert.equal(css.split(block.join('\n') + '\n').length - 1, 1, 'main.css holds the block once, verbatim');
  assert.ok(!css.includes('body>.in{min-height:100vh}'), 'the min-height rule is replaced');
});

test('static/main.css carries the clarity 1 rules verbatim: the busy slot of the view bar and the waiting finish cell', () => {
  const block = busyCss();
  for (const r of ['@keyframes in-busy-turn{to{transform:rotate(360deg)}}', '.in-bbfin[data-s="wait"]{color:var(--in-text-dim)}']) assert.ok(block.includes(r), `the board block has ${r}`);
  // An empty live region stays rendered, or screen readers miss the text put into it: it leaves the flow (no gap) and drops its ring instead.
  assert.ok(block.includes('.in-busy>span:empty{position:absolute}'), 'an empty region takes no room');
  assert.ok(block.includes('.in-busy>span:empty::before{content:none}'), 'an empty region shows no ring');
  assert.ok(!block.some((l) => l.includes(':empty') && /display:none|visibility:hidden/.test(l)), 'an empty region stays in the accessibility tree');
  const css = read('static', 'main.css');
  assert.equal(css.split(block.join('\n') + '\n').length - 1, 1, 'main.css holds the block once, verbatim');
});

test('static/main.css carries the clarity 5 long-page rules verbatim: sticky view bar, busy line, re-plan error toast', () => {
  const block = longPageCss();
  for (const r of ['@keyframes in-busy-line{from{background-position:0 0}to{background-position:100% 0}}', '.in-toast[data-k="error"] .in-ico{color:var(--in-bad)}']) assert.ok(block.includes(r), `the board block has ${r}`);
  const css = read('static', 'main.css');
  assert.equal(css.split(block.join('\n') + '\n').length - 1, 1, 'main.css holds the block once, verbatim');
});

test('static/main.css is the boards plugin CSS, byte for byte (core once, then the facilities, shell, prices, wizard, projects, build, jobs, tree, materials and item groups)', () => {
  assert.ok(read('static', 'main.css') === pluginCss());
});

test('static/main.html links the CSS, carries the board sprite, the root .in and the footer', () => {
  const html = read('static', 'main.html');
  assert.match(html, /<link rel="stylesheet" href="main\.css">/);
  // the legal footer is the LAST child of #in-root (the board: .in-fc{margin:auto 0 0} needs the flex column), and nothing follows the root but the script
  assert.match(html, /<div id="in-root" class="in" data-t="in"><footer class="in-fc" role="contentinfo" data-t="fc-disclaimer">[^<]*<\/footer><\/div>\s*<script/);
  assert.equal(html.split('data-t="fc-disclaimer"').length - 1, 1, 'one footer');
  // every symbol of the sprite is an icon of the board's table, with the same path markup (whitespace normalized)
  const norm = (t: string): string => t.replace(/\s+/g, ' ').trim();
  const icons = new Map<string, string>();
  for (const b of BOARDS) for (const m of b.snap.matchAll(/^var ICONS=\{(.*)\};$/gm)) for (const x of m[1]!.matchAll(/(?:^|,)([a-z-]+):'((?:[^'\\]|\\.)*)'/g)) {
    assert.ok(!icons.has(x[1]!) || icons.get(x[1]!) === norm(x[2]!), `icon ${x[1]} is the same on every board`);
    icons.set(x[1]!, norm(x[2]!));
  }
  const symbols = [...html.matchAll(/<symbol id="in-i-([a-z-]+)"[^>]*>([\s\S]*?)<\/symbol>/g)].map(m => [m[1]!, norm(m[2]!)] as const);
  assert.ok(symbols.length > 0 && symbols.length === icons.size, 'one symbol per board icon');
  for (const [name, body] of symbols) { assert.ok(icons.has(name), `icon ${name}`); assert.ok(icons.get(name) === body, `icon ${name} has the board's markup`); }
  assert.ok(!/\sstyle="/.test(html), 'no inline style attribute');
});

const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const page = code(read('static', 'main.html'));
// The views are src/ui/*.ts (later tasks); each declares const HOOKS / CLASSES / STATES arrays.
const uiDir = join(root, 'src', 'ui');
const views = existsSync(uiDir) ? readdirSync(uiDir).filter(f => f.endsWith('.ts')).map(f => code(read('src', 'ui', f))).join('\n') : '';
// data-s values the code sets that no board CSS rule styles: the source tags of a field (esi, sde, manual) and the wizard's blueprint sources
// (owned, missing, unknown), which the board writes as plain attributes on a span (design/plugin-industry-wizard.html step 3).
const UNSTYLED = ['esi', 'sde', 'manual', 'owned', 'missing', 'unknown', 'to-buy', 'in-stock', 'none',
  // notify-permission (Projects board): the five permission states are plain data-s values; only data-k=warn is styled.
  'off', 'requesting', 'on', 'declined', 'unavailable',
  // facility (Wizard board, step 5): marks a stock-place check that comes from the plan's facilities; no CSS rule styles it.
  'facility',
  // The Prices row marker of the Wizard board writes data-s="default" beside "changed"; no CSS rule styles it.
  'default'];
const declared = (name: string): string[] => [...views.matchAll(new RegExp(`const ${name} = \\[([^\\]]*)\\]`, 'g'))].flatMap(m => [...m[1]!.matchAll(/'([^']+)'/g)].map(x => x[1]!));

test('the page invents no class and no data-t hook', () => {
  for (const m of page.matchAll(/\bclass="([^"]*)"/g)) for (const c of m[1]!.split(/\s+/)) if (c) assert.ok(BOARD_CLASSES.has(c), `class ${c} is not on the board`);
  for (const m of page.matchAll(/\bdata-t="([^"]+)"/g)) assert.ok(BOARD_HOOKS.has(m[1]!), `hook ${m[1]} is not on the board`);
});


test('the views invent no class, no data-t hook and no data-s value', () => {
  for (const c of declared('CLASSES')) assert.ok(BOARD_CLASSES.has(c), `class ${c} is not on the board`);
  for (const h of declared('HOOKS')) assert.ok(BOARD_HOOKS.has(h), `hook ${h} is not on the board`);
  for (const s of declared('STATES')) assert.ok(BOARD_STATES.has(s) || UNSTYLED.includes(s), `state ${s} is not on the board`);
  const classes = new Set(declared('CLASSES')), hooks = new Set(declared('HOOKS'));
  // IDS are element ids (a label's for, aria-describedby), not classes: each one is an id the boards write.
  for (const id of declared('IDS')) assert.ok(snap.includes(`id="${id}"`) || snap.includes(`'${id}'`), `id ${id} is not on the board`);
  // "in-game" is an English word of the board's copy, not a class; "in-space" is the docked picker's data-s value (the state check above covers it)
  const src = views.replace(/--in-[a-z0-9-]*/g, '').replace(/\bin-(?:game|space)\b/g, '').replace(/const (HOOKS|CLASSES|STATES|IDS) = \[[^\]]*\](?: as const)?;/g, '');
  for (const m of src.matchAll(/\bin-[a-z][a-z0-9-]*/g)) if (!m[0].startsWith('in-i-')) assert.ok(classes.has(m[0]), `class ${m[0]} is used but not declared`);
  // a hook is written as `t: 'x'` (a props object), setAttribute('data-t', 'x'), dataset.t = 'x', dataset['t'] = 'x' or a data-t="x" literal
  const hookWrites = [/\bt: '([^']+)'/g, /setAttribute\(\s*['"]data-t['"]\s*,\s*['"]([^'"]+)['"]/g, /dataset(?:\.t|\[\s*['"]t['"]\s*\])\s*=\s*['"]([^'"]+)['"]/g, /data-t=["']([^"']+)["']/g];
  for (const re of hookWrites) for (const m of src.matchAll(re)) assert.ok(hooks.has(m[1]!), `hook ${m[1]} is used but not declared`);
});

test('every positional hook and every data-s / data-k value the views write is on the board', () => {
  const fmt = code(read('src', 'facilities', 'format.ts'));
  const hooks = new Set(declared('HOOKS'));
  const boardK = new Set([...snap.matchAll(/data-k="([a-z]+)"/g), ...dockedSnap.matchAll(/data-k="([a-z]+)"/g)].map(m => m[1]!));
  const src = views.replace(/const (HOOKS|CLASSES|STATES) = \[[^\]]*\];/g, '');
  // btn(t, ...), chip(t, s, ...), check(t, ...), dlgShell(t, ...), cell(t, ...): the first argument is the hook; msg(kind, t, ...): the second
  const first = [...src.matchAll(/\b(?:btn|chip|check|dlgShell|cell)\(\s*'([^']+)'/g)].map(m => m[1]!);
  const msgs = [...src.matchAll(/\bmsg\(\s*'([^']+)'\s*,\s*'([^']+)'/g)];
  const written = [...first, ...msgs.map(m => m[2]!), ...[...fmt.matchAll(/\bhook: '([^']+)'/g)].map(m => m[1]!)];
  assert.ok(first.length >= 15 && msgs.length >= 2, 'the scan finds the positional writes');
  for (const h of written) { assert.ok(BOARD_HOOKS.has(h), `hook ${h} is not on the board`); assert.ok(hooks.has(h), `hook ${h} is not declared`); }
  const states = [...src.matchAll(/\bchip\(\s*'[^']+'\s*,\s*'([^']+)'/g)].map(m => m[1]!)
    .concat([...src.matchAll(/setAttribute\(\s*'data-s'\s*,\s*'([^']+)'/g)].map(m => m[1]!), [...fmt.matchAll(/\bkind: '([^']+)'/g)].map(m => m[1]!));
  assert.ok(states.length >= 4, 'the scan finds the data-s writes');
  for (const s of states) assert.ok(BOARD_STATES.has(s) || UNSTYLED.includes(s), `data-s ${s} is not on the board`);
  const kinds = [...msgs.map(m => m[1]!), ...[...src.matchAll(/setAttribute\(\s*'data-k'\s*,\s*'([^']+)'/g)].map(m => m[1]!), ...[...fmt.matchAll(/\bkind: '([^']+)'/g)].map(m => m[1]!)]; // ruleBox writes n.kind
  assert.ok(kinds.length >= 3, 'the scan finds the data-k writes');
  for (const k of kinds) assert.ok(boardK.has(k), `data-k ${k} is not on the board`);
});

test('the views really exist and declare the board hooks they write (the checks above are not vacuous)', () => {
  const hooks = new Set(declared('HOOKS'));
  for (const h of ['bar', 'editor', 'profile-list', 'profile-row', 'new-profile', 'field', 'field-source', 'service-toggle', 'result-row', 'result-me', 'result-te', 'result-cost', 'result-can',
    'sov-confirm', 'sov-dialog', 'sov-cancel', 'sov-accept', 'save', 'discard', 'delete-profile', 'delete-dialog', 'delete-confirm', 'delete-cancel', 'msg-empty', 'msg-loading', 'msg-error', 'fc-disclaimer', 'unsaved-chip']) assert.ok(hooks.has(h), `${h} is declared`);
  for (const c of ['in-fsplit', 'in-flist', 'in-fed', 'in-fgrid', 'in-dlg', 'in-fc']) assert.ok(declared('CLASSES').includes(c), `${c} is declared`);
  for (const s of ['esi', 'manual', 'ok', 'bad', 'warn']) assert.ok(declared('STATES').includes(s), `${s} is declared`);
});

test('the views write no HTML strings from data', () => {
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(views));
});

test('each M7 view declares only hooks its own board has (build.ts in the Build board, jobs.ts in the Jobs board, not in the union of the boards)', () => {
  const own = (file: string): string[] => [...code(read('src', 'ui', file)).matchAll(/export const HOOKS = \[([^\]]*)\]/g)].flatMap(m => [...m[1]!.matchAll(/'([^']+)'/g)].map(x => x[1]!));
  const m7 = own('m7.ts');
  assert.ok(m7.length > 5, 'the scan finds the M7 hooks');
  // Tree and Materials list the shared view hooks their boards have inside their own HOOKS (m7.HOOKS holds hooks these boards lack, such as recompute-offer).
  for (const [file, name, spread] of [['build.ts', 'build', true], ['jobs.ts', 'jobs', true], ['tree.ts', 'tree', false], ['materials.ts', 'materials', false]] as const) {
    // The header lists the hooks the board's author named; the markup is the truth. mat-estimate, estimate-chip and reserved-by are in the board header; the relaxation exists only for age-jobs and official-scope, which the board draws but does not list.
    const have = new Set([...board(name).hooks, ...[...board(name).snap.matchAll(/data-t="([a-z0-9-]+)"/g)].map((m) => m[1]!)]);
    const hooks = spread ? [...own(file), ...m7] : own(file);
    assert.ok(hooks.length > 20, `${file}: the scan finds its hooks`);
    // No gaps: every hook a view writes is drawn on its own board (the Jobs board gained the ask buttons and the recompute offer in 1796475025-aeaf).
    assert.deepEqual(hooks.filter(h => !have.has(h)).sort(), [], `${file}: hooks missing from the ${name} board`);
  }
  // The Slots view draws into the Jobs board.
  const jobsHave = new Set([...board('jobs').hooks, ...[...board('jobs').snap.matchAll(/data-t="([a-z0-9-]+)"/g)].map((m) => m[1]!)]);
  const slots = own('slots.ts');
  assert.ok(slots.length > 8, 'slots.ts: the scan finds its hooks');
  assert.deepEqual(slots.filter(h => !jobsHave.has(h)).sort(), [], 'slots.ts: hooks missing from the jobs board');
  // So does the Timeline view.
  const tl = own('timeline.ts');
  assert.ok(tl.length > 8, 'timeline.ts: the scan finds its hooks');
  assert.deepEqual(tl.filter(h => !jobsHave.has(h)).sort(), [], 'timeline.ts: hooks missing from the jobs board');
});

test('Review stage table (D4): a right-aligned number cell of a w7 row keeps 6px clear of the cell after it, in the board and the shipped CSS', () => {
  const rule = '.in-cols.in-w7>.in-num{padding-right:6px}';
  assert.ok(board('wizard').css.includes(rule), 'the wizard board carries the rule');
  assert.ok(read('static', 'main.css').includes(rule), 'the shipped CSS carries the rule');
  // After the head rule, so the head keeps its font while its number cell gets the same gap.
  const css = read('static', 'main.css');
  assert.ok(css.indexOf('.in-cols.in-w7.in-head>.in-num{font:inherit}') < css.indexOf(rule), 'the rule follows the head rule');
});

test('the board head parser reads the IND-STEP0 batch hook line', () => {
  const common = ['slots-error', 'defaults-rate', 'defaults-fee', 'defaults-maxvol', 'defaults-minreward'];
  for (const [n, own] of [['wizard', ['slots-edit', 'inv-edit']], ['projects', []]] as const) {
    for (const h of [...common, ...own]) assert.ok(board(n).hooks.includes(h), `${n}: ${h}`);
    assert.ok(!board(n).hooks.includes('Also'), `${n}: the parser stops at the sentence end`);
  }
});
