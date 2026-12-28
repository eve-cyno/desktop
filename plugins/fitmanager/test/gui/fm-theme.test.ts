// FM-theme: every panel of the window under both colour schemes and both densities; a theme change while the page is open; reduced motion.
// The fake DOM has no layout and no CSS, so what is testable is: the host theme reaches the root (data-scheme, data-density) and the document (the --fm-* custom
// properties, color-scheme) before anything else is drawn, the panels draw the same structure in all four combinations (a branch on the scheme in a view would show
// as a different set of elements), a change while open is followed everywhere, and the stylesheet switches every animation off for prefers-reduced-motion with no
// script-driven animation left to bypass it. No AI Chat; services present, never called (24.6).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { PLUGIN_ROOT } from '../boards.js';
import { FIT_A, FIT_B, byClass, centre, fmRig, offBoards, row, searchBox, seedLocal, type, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const COMBOS: Array<['dark' | 'light', 'normal' | 'compact']> = [['dark', 'normal'], ['dark', 'compact'], ['light', 'normal'], ['light', 'compact']];
/** The shape of everything drawn: tag.classes for every element, in order. */
const shape = (root: FakeNode): string[] => root.descendants().map((n) => `${n.tagName}.${n.classNames().join('.')}`);
const cssVar = (x: FmRig, k: string): string => x.doc.documentElement.style.getPropertyValue(k);

/** Walks the window through its panels and returns the shape of each: library, editor with rail, compare, search results, import dialog. */
async function tour(x: FmRig): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  await seedLocal(x, FIT_A, FIT_B);
  await x.app.expand('root:local'); await x.app.expand('folder:@unfiled'); await x.step('library');
  out.library = shape(x.root);
  row(x.root, /Alpha/).focus(); row(x.root, /Alpha/).key('Enter'); await x.step('editor');
  out.editor = shape(x.root);
  row(x.root, /Alpha/).key(' '); row(x.root, /Bravo/).focus(); row(x.root, /Bravo/).key(' ');
  byClass(x.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!.click(); await x.step('compare');
  out.compare = shape(centre(x.root));
  const box = searchBox(x.root); box.focus(); type(box, 'alpha'); await x.step('search');
  out.search = shape(x.root);
  box.key('Escape'); type(box, ''); await x.step('cleared');
  x.root.dispatch('paste', { clipboardData: { getData: () => FIT_B } }); await x.step('import');
  out.import = shape(x.root);
  return out;
}

describe('FM-theme', () => {
  test('both schemes and both densities: the theme is on the root and the document before the first panel, and the panels have the same shape in all four', async () => {
    const shapes: Array<Record<string, string[]>> = [];
    for (const [scheme, density] of COMBOS) {
      const x = await fmRig({ granted: [], theme: [scheme, density] });
      // Catches: the first paint without the theme (the root attributes and the --fm-* variables come from theme.get(), awaited before the panels matter).
      await x.settle();
      assert.equal(x.root.getAttribute('data-scheme'), scheme); assert.equal(x.root.getAttribute('data-density'), density);
      assert.equal(cssVar(x, 'color-scheme'), scheme);
      assert.equal(cssVar(x, '--fm-bg'), '#101010'); assert.equal(cssVar(x, '--fm-radius'), '4px');
      shapes.push(await tour(x));
      // Catches: a panel that sets its own scheme or density (an inline style or attribute on a view) instead of reading the root's.
      assert.equal(x.root.getAttribute('data-scheme'), scheme); assert.equal(x.root.getAttribute('data-density'), density);
      x.done();
    }
    // Catches: a view branching on the scheme or density in JS (the CSS is the only place the schemes differ).
    for (const panel of Object.keys(shapes[0]!)) for (let i = 1; i < shapes.length; i++) assert.deepEqual(shapes[i]![panel], shapes[0]![panel], `${panel}: ${COMBOS[i]!.join('/')} differs from ${COMBOS[0]!.join('/')}`);
    assert.equal(Object.keys(shapes[0]!).length, 5);
  });

  test('a change of scheme and density while the page is open reaches the root and the document at once, with the open fit and its rail untouched', async () => {
    r = await fmRig({ granted: [], theme: ['dark', 'normal'] }); await seedLocal(r, FIT_A);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    row(r.root, /Alpha/).focus(); row(r.root, /Alpha/).key('Enter'); await r.step('editor');
    const before = shape(r.root);
    r.theme.switchTo('light', 'compact'); await r.step('light compact');
    // Catches: a theme change that only repaints on the next reload.
    assert.equal(r.root.getAttribute('data-scheme'), 'light'); assert.equal(r.root.getAttribute('data-density'), 'compact');
    assert.equal(cssVar(r, 'color-scheme'), 'light');
    // Catches: the change rebuilding the panels (the focused row, the open editor and the rail would be lost).
    assert.deepEqual(shape(r.root), before);
    assert.equal(r.app.editorRow()!.name, 'Alpha Rifter');
    r.theme.switchTo('dark', 'normal'); await r.step('dark normal');
    assert.equal(r.root.getAttribute('data-scheme'), 'dark'); assert.equal(r.root.getAttribute('data-density'), 'normal');
  });

  test('reduced motion: the stylesheet switches off every animation and transition under .fm, and no view animates by script', () => {
    const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
    // Catches: the media rule lost or narrowed (the spinner and the skeleton shimmer would run for people who asked for none). Since the motion board it applies to a root with no level: with data-motion the tokens decide.
    assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.fm:not\(\[data-motion\]\) \*,\s*\.fm:not\(\[data-motion\]\) \*::before,\s*\.fm:not\(\[data-motion\]\) \*::after\s*\{\s*animation:\s*none\s*!important;\s*transition:\s*none\s*!important/);
    // Catches: a new animation written as a script timer that the media query cannot reach.
    for (const f of ['browser-view', 'compare-view', 'dialog', 'editor-view', 'export-view', 'import-view', 'rail-view', 'search-view', 'shell-view', 'status-view', 'tree-view', 'why-view']) {
      const src = readFileSync(join(PLUGIN_ROOT, 'src', 'pages', `${f}.ts`), 'utf8').replace(/\/\/.*$/gm, '');
      assert.doesNotMatch(src, /requestAnimationFrame|setInterval|\.animate\(|behavior:\s*['"]smooth/, f);
    }
  });
});
