// pageslint (the literal lint): src/pages holds no innerHTML, no inline style and no literal label map.
//   1. No markup from strings: innerHTML, outerHTML, insertAdjacentHTML, document.write, DOMParser, createContextualFragment (everything is built with dom.ts el()).
//   2. No inline style: no `.style.x =`, cssText, setAttribute('style'); the only `style:` option is dom.ts's custom-property channel (keys start with `--`).
//   3. No literal text: every string that reaches the screen (text:, aria-label, title, placeholder, alt, textContent =, createTextNode, a string child of el())
//      comes from strings.ts through t()/pt() or a map built from t(). A string literal with letters in those positions is an offence; glyphs and punctuation are fine.
//      No `*_LABELS`, `*_TEXT` or `LABELS` map may hold a literal text, and no map in a view may pair keys with word-like literals.
// The scanner is tested against planted offences first, so a lint that cannot fail is found out.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PLUGIN_ROOT } from './boards.js';

const DIR = join(PLUGIN_ROOT, 'src', 'pages');
const SKIP_TEXT = new Set(['dom.ts', 'sanitize.ts', 'theme.ts', 'main.ts']);   // the helpers hold no screen text by design (their strings are tag names and attribute names)
const files = (): string[] => readdirSync(DIR).filter((f) => f.endsWith('.ts'));
const code = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

export function markupOffences(src: string): string[] {
  const out: string[] = [];
  for (const m of code(src).matchAll(/\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/g)) out.push(m[0]);
  return out;
}
export function styleOffences(src: string): string[] {
  const out: string[] = [];
  const c = code(src);
  for (const m of c.matchAll(/\.style\.[A-Za-z]+\s*=[^=]|\.style\[[^\]]+\]\s*=[^=]|cssText|setAttribute\(\s*['"`]style['"`]/g)) out.push(m[0]);
  // the style option of el()/setStyle(): keys must be custom properties; the one exception is `padding-left: '10px'` (any other value is an offence), which board-damage-pattern-2026-11-28 sets inline on the menu note
  for (const m of c.matchAll(/\bstyle:\s*\{([^}]*)\}/g)) for (const k of m[1]!.matchAll(/(?:^|,)\s*['"`]?([A-Za-z-][A-Za-z0-9-]*)['"`]?\s*:\s*(['"`]10px['"`])?/g)) if (!k[1]!.startsWith('--') && !(k[1] === 'padding-left' && k[2] !== undefined)) out.push(`style key ${k[1]}`);
  return out;
}
const WORD = /[A-Za-z]{2,}/;
const STRING_ID = /^fm\.[A-Za-z0-9.]+$/;                 // a strings.ts id is not text: a map of ids is fine, the text comes from t(id)
export function literalTextOffences(src: string): string[] {
  const out: string[] = [];
  const c = code(src);
  const lit = String.raw`(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|` + '`((?:[^`\\\\$]|\\\\.)*)`)';
  const check = (what: string, m: RegExpMatchArray): void => { const s = m[1] ?? m[2] ?? m[3] ?? ''; if (WORD.test(s)) out.push(`${what}: ${s}`); };
  // property forms: text: 'x', 'aria-label': 'x', placeholder: 'x', title: 'x', alt: 'x', textContent = 'x', createTextNode('x')
  for (const m of c.matchAll(new RegExp(String.raw`\btext:\s*` + lit, 'g'))) check('text', m);
  for (const m of c.matchAll(new RegExp(String.raw`['"](?:aria-label|aria-description|aria-roledescription|placeholder|title|alt)['"]\s*:\s*` + lit, 'g'))) check('attribute', m);
  for (const m of c.matchAll(new RegExp(String.raw`\.textContent\s*=\s*` + lit, 'g'))) check('textContent', m);
  for (const m of c.matchAll(new RegExp(String.raw`createTextNode\(\s*` + lit, 'g'))) check('createTextNode', m);
  // a string child of el(doc, tag, opts, 'child'): the argument after the options object
  for (const m of c.matchAll(new RegExp(String.raw`\bel\(\s*doc\s*,\s*['"][a-z0-9]+['"]\s*,\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}\s*,\s*` + lit, 'g'))) check('el child', m);
  return out;
}
export function labelMapOffences(src: string): string[] {
  const out: string[] = [];
  const c = code(src);
  for (const m of c.matchAll(/(?:[A-Z][A-Z0-9]*_)?(?:LABELS|TEXT|TEXTS)\s*(?::[^=]+)?=\s*\{[\s\S]*?\}\s*(?:as const)?;/g)) {
    for (const v of m[0]!.matchAll(/:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\$]|\\.)*)`)/g)) { const s = v[1] ?? v[2] ?? v[3] ?? ''; if (WORD.test(s) && !STRING_ID.test(s)) out.push(`${m[0]!.slice(0, 30)}: ${s}`); }
  }
  // a record or array of word-like literals standing for labels: `const X = { a: 'Some words' }` anywhere in a view
  for (const m of c.matchAll(/\bconst\s+([A-Za-z_]+)\s*(?::[^=]+)?=\s*\{([^{}]*)\}/g)) {
    const name = m[1]!;
    if (/^(CLASSES|ATTRS)$|LABELS|TEXTS?$/.test(name)) continue;       // CLASSES and ATTRS are the design lists; the label maps are checked above
    for (const v of m[2]!.matchAll(/(?:^|,)\s*['"]?[A-Za-z0-9_-]+['"]?\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)) {
      const s = v[1] ?? v[2] ?? '';
      if (/\s/.test(s.trim()) && WORD.test(s)) out.push(`${name}: ${s}`);          // several words: a sentence, not a token
    }
  }
  return out;
}

describe('pageslint: the scanner finds planted offences', () => {
  test('markup, inline style, literal text, label maps', () => {
    // Catches: a lint that passes everything (each planted offence must be found).
    assert.deepEqual(markupOffences("x.innerHTML = '<b>'; y.insertAdjacentHTML('a', 'b'); // z.innerHTML"), ['.innerHTML', 'insertAdjacentHTML']);
    assert.deepEqual(styleOffences("n.style.color = 'red'; el(doc, 'i', { style: { '--v': '3%', width: '4px' } }); el(doc, 'p', { style: { 'padding-left': '10px' } }); el(doc, 'p', { style: { 'padding-right': '10px' } }); el(doc, 'p', { style: { 'padding-left': '999px' } }); n.setAttribute('style', 'x')"), ['.style.color = ', "setAttribute('style'", 'style key width', 'style key padding-right', 'style key padding-left']);
    assert.deepEqual(literalTextOffences("el(doc, 'p', { text: 'Hello there' }); el(doc, 'b', { attrs: { 'aria-label': `Close it` } }); el(doc, 'p', {}, 'Child text'); x.textContent = 'Done';").sort(),
      ['text: Hello there', 'attribute: Close it', 'el child: Child text', 'textContent: Done'].sort());
    assert.deepEqual(literalTextOffences("el(doc, 'span', { attrs: { 'aria-hidden': true }, text: '×' }); el(doc, 'span', { text: t('fm.x') }); el(doc, 'i', { text: '↻' }); el(doc, 'span', { text: '/' })"), []);
    assert.equal(labelMapOffences("export const FOO_LABELS = { a: 'Some label' } as const;").length, 1);
    assert.equal(labelMapOffences("const KIND_TEXT = { a: 'fm.im.9.corporation' } as const;").length, 0);
    assert.equal(labelMapOffences("const WORDS = { a: t('fm.x'), b: 'tok' };").length, 0);
    assert.equal(labelMapOffences("const NAMES = { a: 'Two words' };").length, 1);
  });
});

describe('pageslint: src/pages', () => {
  const views = files().filter((f) => !SKIP_TEXT.has(f));
  test('the page files are found', () => { assert.ok(views.length >= 10, views.join()); });
  for (const f of files()) {
    const src = readFileSync(join(DIR, f), 'utf8');
    // Catches: markup built from a string (the XSS door for fit names and community text).
    test(`${f}: no innerHTML or other markup from strings`, () => { assert.deepEqual(markupOffences(src), []); });
    // Catches: an inline style written by a view; the boards own all styling and the host theme is a custom-property channel (dom.ts setStyle).
    test(`${f}: no inline style`, () => { assert.deepEqual(styleOffences(src), []); });
    if (SKIP_TEXT.has(f)) continue;
    // Catches: a label typed into a view instead of strings.ts (drift from the spec text and no test that the text equals the spec).
    test(`${f}: no literal screen text and no literal label map`, () => { assert.deepEqual([...literalTextOffences(src), ...labelMapOffences(src)], []); });
  }
});
