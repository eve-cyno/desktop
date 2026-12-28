// The Fenris Creations disclaimer (board-legal-footers-2026-11-10, frame L-IN): footer.in-legal, the last child of #in-root, once, with the exact text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEXT = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');

// A minimal document: the page code only needs createElement, className, setAttribute, textContent, append and replaceChildren.
class N {
  className = ''; textContent = ''; attrs = new Map<string, string>(); kids: N[] = [];
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string): void { this.attrs.set(k, v); }
  append(...n: N[]): void { for (const x of n) { this.kids = this.kids.filter(k => k !== x); this.kids.push(x); } }
  replaceChildren(...n: N[]): void { this.kids = []; this.append(...n); }
}
(globalThis as any).document = { createElement: (t: string) => new N(t) };
const { legalFooter, withLegal, LEGAL } = await import('../src/pages/legal.js');

test('legal: the footer is footer.in-legal, role contentinfo, with the exact text', () => {
  assert.equal(LEGAL, TEXT);
  const f = legalFooter() as unknown as N;
  assert.equal(f.tag, 'footer');
  assert.equal(f.className, 'in-legal');
  assert.equal(f.attrs.get('role'), 'contentinfo');
  assert.equal(f.textContent, TEXT);
});

const lastIsLegalOnce = (rootEl: N): void => {
  const feet = rootEl.kids.filter(k => k.tag === 'footer');
  assert.equal(feet.length, 1, 'exactly one footer');
  assert.equal(rootEl.kids.at(-1), feet[0], 'the footer is the last child');
  assert.equal((feet[0] as N).textContent, TEXT);
};

test('legal: withLegal puts the footer first (the loading state), and keeps it last however the views append their parts', async () => {
  const rootEl = new N('div');
  let sawLoading = false;
  await withLegal(rootEl as never, async (legalLast) => {
    sawLoading = rootEl.kids.length === 1 && rootEl.kids[0]!.tag === 'footer'; // before the views: the footer alone, once
    rootEl.append(new N('div'), new N('div'), new N('div'));
    legalLast();
    rootEl.append(new N('form')); // the paste form is mounted after
    legalLast();
  }, () => { throw new Error('the failure path must not run'); });
  assert.ok(sawLoading);
  lastIsLegalOnce(rootEl);
  assert.deepEqual(rootEl.kids.map(k => k.tag), ['div', 'div', 'div', 'form', 'footer']);
});

test('legal: withLegal on a failed start leaves the message, then the footer, once', async () => {
  const rootEl = new N('div');
  let got: unknown;
  await withLegal(rootEl as never, async () => { rootEl.append(new N('section')); throw new Error('no data'); }, (e) => { got = e; return new N('div') as never; });
  assert.equal((got as Error).message, 'no data');
  assert.deepEqual(rootEl.kids.map(k => k.tag), ['div', 'footer']);
  lastIsLegalOnce(rootEl);
});

test('legal: main.ts starts the page through withLegal, once, and no other file builds the footer or holds the text', () => {
  const main = read('src', 'pages', 'main.ts').replace(/\/\/.*$/gm, '');
  assert.equal(main.split('withLegal(').length - 1, 1);
  assert.ok(!main.includes('legalFooter('));
  assert.ok(/mountPaste\(page, app, universe, now\);\s*legalLast\(\);/.test(main), 'the paste form is mounted last and the footer is moved below it');
  for (const f of readdirSync(join(root, 'src', 'pages')).filter(n => n.endsWith('.ts') && n !== 'legal.ts')) {
    assert.ok(!read('src', 'pages', f).includes(TEXT), `${f} holds the legal text`);
  }
  assert.equal(read('src', 'pages', 'legal.ts').split(TEXT).length - 1, 1);
});

test('legal: the plugin CSS carries the board rule for .in-legal byte for byte', () => {
  const board = readFileSync(join(root, '..', '..', 'docs', 'open_design_sync', 'board-legal-footers-2026-11-10.html'), 'utf8');
  const rules = board.split('\n').filter(l => l.startsWith('.in-legal{'));
  assert.equal(rules.length, 1);
  assert.ok(read('static', 'main.css').includes(rules[0] + '\n'));
});
