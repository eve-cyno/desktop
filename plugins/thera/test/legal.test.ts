// The footer of the board: the credit, the donation hint and the Fenris Creations line, byte for byte, plain text, last child of the view root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

class N {
  className = ''; textContent = ''; attrs = new Map<string, string>(); kids: N[] = [];
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string): void { this.attrs.set(k, v); }
  append(...n: N[]): void { for (const x of n) { this.kids = this.kids.filter(k => k !== x); this.kids.push(x); } }
  replaceChildren(...n: N[]): void { this.kids = []; this.append(...n); }
}
(globalThis as any).document = { createElement: (t: string) => new N(t) };
const { footer, withFooter, CREDIT, DONATE, LEGAL } = await import('../src/pages/legal.js');

const board = readFileSync(join(root, 'design', 'plugin-thera-turnur.html'), 'utf8');

test('the three lines are the board text byte for byte', () => {
  for (const [name, text] of [['CREDIT', CREDIT], ['DONATE', DONATE], ['FC', LEGAL]] as const) {
    const m = new RegExp(`(?:var|const) ${name}\\s*=\\s*'((?:[^'\\\\]|\\\\.)*)'`).exec(board);
    assert.ok(m, `the board defines ${name}`);
    assert.equal(text, m[1].replace(/\\'/g, "'"));
  }
  assert.equal(LEGAL, 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.');
  assert.ok(CREDIT.includes('EvE-Scout / Signal Cartel'));
});

test('the footer is div.th-foot[data-t=foot] with three paragraphs, FC last, no link', () => {
  const f = footer() as unknown as N;
  assert.equal(f.tag, 'div');
  assert.equal(f.className, 'th-foot');
  assert.equal(f.attrs.get('data-t'), 'foot');
  assert.deepEqual(f.kids.map(k => [k.tag, k.className, k.attrs.get('data-t'), k.textContent]), [
    ['p', 'th-credit', 'foot-credit', CREDIT], ['p', '', 'foot-donate', DONATE], ['p', '', 'foot-fc', LEGAL]]);
});

test('withFooter keeps the footer last, once, however the view appends', async () => {
  const r = new N('div');
  await withFooter(r as never, async (last) => { r.append(new N('div'), new N('div')); last(); r.append(new N('p')); last(); }, () => { throw new Error('no'); });
  assert.deepEqual(r.kids.map(k => k.tag), ['div', 'div', 'p', 'div']);
  assert.equal(r.kids.at(-1)!.attrs.get('data-t'), 'foot');
  assert.equal(r.kids.filter(k => k.attrs.get('data-t') === 'foot').length, 1);
});

test('a failed start leaves the message, then the footer', async () => {
  const r = new N('div');
  await withFooter(r as never, async () => { throw new Error('boom'); }, () => new N('section') as never);
  assert.deepEqual(r.kids.map(k => k.tag), ['section', 'div']);
  assert.equal(r.kids.at(-1)!.attrs.get('data-t'), 'foot');
});

test('only legal.ts holds the footer texts; no external origin or font in static/ ; the addresses are text', () => {
  const src = join(root, 'src');
  const files: string[] = [];
  const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
  walk(src);
  for (const f of files) if (!f.endsWith('legal.ts')) assert.ok(!readFileSync(f, 'utf8').includes('Fenris Creations'), f);
  for (const f of ['main.html', 'main.css']) {
    const t = readFileSync(join(root, 'static', f), 'utf8');
    assert.ok(!/https?:\/\//.test(t.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), `${f} loads nothing external`);
    assert.ok(!/@import|fonts\.googleapis|<a\s/i.test(t), f);
  }
});
