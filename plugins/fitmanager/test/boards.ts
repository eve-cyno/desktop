// Reads the design boards (design/*.html) for the design harness: the CSS groups of block (2), and the class names, attribute names and values, and inline
// custom properties used in the boards' markup. Test support only (node), never imported by src. design.test.ts and every page test use it.
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORD, type Recorder } from './fakedom.js';
import { ADDENDUM_APPROVED } from '../src/pages/dom.js';

export const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DESIGN_DIR = join(PLUGIN_ROOT, 'design');

/** `hash` is '' for the one group a board draws without a hash: `dp-picker` of board-damage-pattern-2026-11-28.html (header `(NEW 2026-11-28, ...; no hash yet)`, kept byte for byte). */
export interface Group { name: string; hash: string; header: string; body: string }
export const HASHLESS_GROUPS = ['dp-picker'];

/** The CSS groups of block (2): a header line `/* --- fm group: <name> (sha256/16 <hash>) --- *\/`, then the body up to the next header or the block (3) marker. */
export function parseGroups(html: string): Group[] {
  const lines = html.split('\n');
  const out: Group[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\/\* --- fm group: ([\w-]+) \(sha256\/16 ([0-9a-f]{16})\) --- \*\/$/.exec(lines[i]) ?? /^\/\* --- fm group: (dp-picker) \(NEW [^)]*no hash yet\) --- \*\/$/.exec(lines[i]);
    if (m === null) continue;
    let j = i + 1;
    while (j < lines.length && !/^\/\* (--- fm group:|===== \(3\))/.test(lines[j])) j++;
    out.push({ name: m[1], hash: m[2] ?? '', header: lines[i], body: `${lines.slice(i + 1, j).join('\n')}\n` });
  }
  return out;
}
export const hash16 = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** The addendum board (menus, folders and tags, Also in N, hull picker, Demo flag): counted (ADDENDUM_APPROVED in src/pages/dom.ts is true). */
export const ADDENDUM_BOARD = 'board-library-menus-2026-11-04.html';
export const ADDENDUM_GROUPS = ['menus'];

/** The boards that count (the damage pattern board of 2026-11-28 replaces the 2026-11-09 one as the contract; the old file stays as history): the thirteen boards (ten of 2026-11-03, the warnings board of 2026-11-06, the ring scale and hull icons boards of 2026-11-07), plus the four boards of 2026-11-09 (solver warnings, damage pattern, prices, ESI progress: no CSS group of their own), plus the addendum board (ADDENDUM_APPROVED, true). */
export function boardFiles(): string[] {
  return readdirSync(DESIGN_DIR).filter((f) => f.endsWith('.html') && f !== MOTION_BOARD && (ADDENDUM_APPROVED || f !== ADDENDUM_BOARD)).sort().map((f) => join(DESIGN_DIR, f));
}
/** The file name of a board path, on either separator (boardFiles() returns backslash paths on Windows; posix basename would keep them whole). */
export const boardName = (f: string): string => f.split(/[\\/]/).pop()!;
export const addendumFile = (): string => join(DESIGN_DIR, ADDENDUM_BOARD);

/** The motion delta board: a snapshot of its own beside the contract boards. It has no `core` group and no CSS group header: its plugin CSS block is ported as one tail of static/main.css (the `motion` section of design.test.ts), never as a group, and boardFiles() leaves it out. */
export const MOTION_BOARD = 'board-fitmanager-motion-2026-11-18.html';
export const motionFile = (): string => join(DESIGN_DIR, MOTION_BOARD);
const MOTION_FROM = '<style>\n';
const MOTION_TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
/** The plugin CSS block of the motion board: after its own `<style>` line, up to the scaffolding marker, with the closing newline main.css keeps. */
export function motionCss(html: string = readFileSync(motionFile(), 'utf8')): string {
  const a = html.indexOf(MOTION_FROM), b = html.indexOf(MOTION_TO);
  if (a < 0 || b <= a) throw new Error('the motion board has no plugin CSS block');
  return `${html.slice(a + MOTION_FROM.length, b)}\n`;
}
/** The one line of the core group the motion board deletes (main.css:137 of 2026-11-18): the blanket reduced-motion kill, which the board rescopes to a root without a level. */
export const BLANKET_KILL = '@media (prefers-reduced-motion:reduce){.fm *,.fm *::before,.fm *::after{animation:none!important;transition:none!important}}\n';

/** The markup of a board: after the head, without the board script and the comments. */
export function markupOf(html: string): string {
  const i = html.indexOf('</style></head><body>');
  return html.slice(i < 0 ? 0 : i).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
}

export interface BoardFacts {
  classes: Set<string>;                 // CSS class names of the ported groups (fm*, is-*, has-*) and every markup class that is not board chrome (bd-*)
  attrs: Map<string, Set<string>>;      // attribute name -> every value in the markup (board chrome data-bd-* left out; class and style are separate)
  styleProps: Set<string>;              // inline style property names (custom properties --x and plain ones)
  groups: Group[];                      // the groups of the board that carries the most of them
}

/** What the motion board adds to the facts: the classes and data-attribute values of its plugin CSS block (mo-move and mo-leave, the hook classes of the board), and the attributes and inline custom properties of its demo markup (from <body> on: the head and the board's own styles carry none). */
function addMotionFacts(html: string, classes: Set<string>, attrs: Map<string, Set<string>>, styleProps: Set<string>): void {
  const add = (name: string, v: string): void => { const set = attrs.get(name) ?? new Set<string>(); set.add(v); attrs.set(name, set); };
  const css = motionCss(html);
  for (const m of css.matchAll(/\.((?:fm|is|has|mo)(?:-[a-z0-9]+)*)(?![a-zA-Z0-9_-])/g)) classes.add(m[1]);
  for (const m of css.matchAll(/\[(data-[a-z-]+)="([^"]*)"\]/g)) add(m[1], m[2]);
  const body = markupOf(html.slice(html.indexOf('<body>')));
  for (const m of body.matchAll(/\sclass="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c !== '' && !c.startsWith('bd-')) classes.add(c);
  for (const tag of body.matchAll(/<[a-z0-9]+((?:\s+[a-zA-Z:-]+(?:="[^"]*")?)*)\s*\/?>/g)) {
    for (const a of tag[1].matchAll(/\s([a-zA-Z:-]+)(?:="([^"]*)")?/g)) {
      const name = a[1];
      if (name === 'class' || name.startsWith('data-bd') || name === 'data-play') continue;
      if (name === 'style') { for (const p of (a[2] ?? '').matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)) styleProps.add(p[1]); continue; }
      add(name, a[2] ?? '');
    }
  }
}

export function boardFacts(files: string[] = [...boardFiles(), motionFile()]): BoardFacts {
  const classes = new Set<string>(['fm']);
  const attrs = new Map<string, Set<string>>();
  const styleProps = new Set<string>();
  let groups: Group[] = [];
  for (const f of files) {
    const html = readFileSync(f, 'utf8');
    if (boardName(f) === MOTION_BOARD) { addMotionFacts(html, classes, attrs, styleProps); continue; }
    const g = parseGroups(html);
    if (g.length > groups.length) groups = g;
    for (const grp of g) {
      for (const m of grp.body.matchAll(/\.((?:fm|is|has)(?:-[a-z0-9]+)*)(?![a-zA-Z0-9_-])/g)) classes.add(m[1]);
      // values the CSS selects on: [data-scheme="light"], [data-density="normal"] ... (data attributes only; the markup may carry just the default)
      for (const m of grp.body.matchAll(/\[(data-[a-z-]+)="([^"]*)"\]/g)) { const set = attrs.get(m[1]) ?? new Set<string>(); set.add(m[2]); attrs.set(m[1], set); }
    }
    const t = markupOf(html);
    for (const m of t.matchAll(/\sclass="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c !== '' && !c.startsWith('bd-')) classes.add(c);
    for (const tag of t.matchAll(/<[a-z0-9]+((?:\s+[a-zA-Z:-]+(?:="[^"]*")?)*)\s*\/?>/g)) {
      for (const a of tag[1].matchAll(/\s([a-zA-Z:-]+)(?:="([^"]*)")?/g)) {
        const name = a[1];
        if (name === 'class' || name.startsWith('data-bd')) continue;
        if (name === 'style') { for (const p of (a[2] ?? '').matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)) styleProps.add(p[1]); continue; }
        const set = attrs.get(name) ?? new Set<string>();
        set.add(a[2] ?? '');
        attrs.set(name, set);
      }
    }
  }
  return { classes, attrs, styleProps, groups };
}

/** Everything the fake DOM saw drawn (classes, attributes, inline properties) is on the boards. Returns the offences; empty means fine. */
export function drawnOffBoards(facts: BoardFacts, rec: Recorder = RECORD): string[] {
  const bad: string[] = [];
  for (const c of rec.classes) if (!facts.classes.has(c)) bad.push(`class ${c}`);
  for (const [name, values] of rec.attrs) {
    const known = facts.attrs.get(name);
    if (known === undefined) { bad.push(`attribute ${name}`); continue; }
    if (name.startsWith('data-') || name === 'role' || name === 'type') for (const v of values) if (!known.has(v)) bad.push(`${name}="${v}"`);
  }
  for (const v of rec.attrs.get('id') ?? []) if (!/^(?:fa-l\d+|fm-ask-in|fm-ask-ctx|fm-ask-n|fm-ask-q|dp-err)$/.test(v)) bad.push(`id="${v}"`);
  for (const p of rec.styleProps) if (!facts.styleProps.has(p)) bad.push(`style ${p}`);
  return bad;
}
