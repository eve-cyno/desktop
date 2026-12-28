// Writes static/main.css from the design boards: header line + body of the ported CSS groups, byte for byte, in the boards' own order.
//   node plugins/fitmanager/scripts/css-from-boards.mjs          writes static/main.css
//   node plugins/fitmanager/scripts/css-from-boards.mjs --check  exits 1 when static/main.css differs
// Source: the boards in design/, board-warnings-2026-11-06.html included (no switch; it carries the `warn` group), and board-ring-scale-2026-11-07.html (the groups `page` and `ring`) and board-hull-icons-2026-11-07.html (the group `hull`) included (the first one that carries a group; a group of one name is identical on every board, design.test.ts 1b). The `dock` group (board-proposals, identical on board-l7-ask-dock-2026-11-11) and the `l7` group (board-l7-ask-dock-2026-11-11 only) are ported last, in that order.
// The motion delta board (board-fitmanager-motion-2026-11-18.html) is not a group: its plugin CSS block is appended last, byte for byte, under one comment line, and it deletes one line of the core group, the blanket reduced-motion kill (main.css:137 of 2026-11-18), which it rescopes to a root without a level.
// The `dp-picker` group (board-damage-pattern-2026-11-28.html) is the one group with no hash in its header (`(NEW 2026-11-28, ...; no hash yet)`); it is ported last of the groups, before the motion block.
// Block (1) and (3) of a board (theme mapping, bd-*) never are. The addendum board (board-library-menus-2026-11-04.html) and its `menus` group count while
// ADDENDUM_APPROVED in src/pages/dom.ts is true (the one switch).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ADDENDUM_BOARD = 'board-library-menus-2026-11-04.html';
const approved = /export const ADDENDUM_APPROVED\s*=\s*(true|false)\s*;/.exec(readFileSync(join(root, 'src', 'pages', 'dom.ts'), 'utf8'))?.[1] === 'true';
const PORTED = ['core', 'page', 'tree', 'editor', 'ring', 'hull', 'rail', 'compare', 'table', 'form', 'search', 'flyas', 'warn', ...(approved ? ['menus'] : []), 'legal', 'ot2', 'tank', 'implants', 'ot3', 'dock', 'l7', 'dp-picker'];
const boards = readdirSync(join(root, 'design')).filter((f) => f.endsWith('.html') && f !== 'board-fitmanager-motion-2026-11-18.html' && (approved || f !== ADDENDUM_BOARD)).sort();

const bodies = new Map();
for (const f of boards) {
  const lines = readFileSync(join(root, 'design', f), 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\/\* --- fm group: ([\w-]+) \(sha256\/16 [0-9a-f]{16}\) --- \*\/$/.exec(lines[i]) ?? /^\/\* --- fm group: (dp-picker) \(NEW [^)]*no hash yet\) --- \*\/$/.exec(lines[i]);
    if (m === null || !PORTED.includes(m[1]) || bodies.has(m[1])) continue;
    let j = i + 1;
    while (j < lines.length && !/^\/\* (--- fm group:|===== \(3\))/.test(lines[j])) j++;
    bodies.set(m[1], `${lines[i]}\n${lines.slice(i + 1, j).join('\n')}\n`);
  }
}
const found = PORTED.filter((n) => bodies.has(n));
if (found.join() !== PORTED.join()) { console.error(`css-from-boards: groups found ${found.join()}, expected ${PORTED.join()}`); process.exit(1); }
let out = found.map((n) => bodies.get(n)).join('');

// The motion board: delete the old blanket kill (once), then append the board's plugin CSS block.
const BLANKET_KILL = '@media (prefers-reduced-motion:reduce){.fm *,.fm *::before,.fm *::after{animation:none!important;transition:none!important}}\n';
if (out.split(BLANKET_KILL).length !== 2) { console.error('css-from-boards: the core group no longer carries the blanket reduced-motion kill exactly once'); process.exit(1); }
const motion = readFileSync(join(root, 'design', 'board-fitmanager-motion-2026-11-18.html'), 'utf8');
const mFrom = motion.indexOf('<style>\n'), mTo = motion.indexOf('\n\n/* ===== board scaffolding only (bd-*): not ported ===== */');
if (mFrom < 0 || mTo <= mFrom) { console.error('css-from-boards: the motion board has no plugin CSS block'); process.exit(1); }
out = `${out.replace(BLANKET_KILL, '')}/* ===== board: motion 2026-11-18 (board-fitmanager-motion-2026-11-18.html, ported byte for byte) ===== */\n${motion.slice(mFrom + 8, mTo)}\n`;

const target = join(root, 'static', 'main.css');
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== out) { console.error('css-from-boards: static/main.css differs from the boards'); process.exit(1); }
  console.log('css-from-boards: static/main.css matches the boards');
} else {
  writeFileSync(target, out);
  console.log(`css-from-boards: wrote static/main.css (${out.length} chars, groups ${found.join(', ')})`);
}
