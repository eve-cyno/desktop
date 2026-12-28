// The corporation board (design/board-m3-corp-2026-11-11.html) parses, carries every expected frame and board section, ends every
// `.as` root with the Fenris Creations footer, adds no class, and holds no real-looking character or corporation id (the names and numbers are placeholders).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBoard, parseHtml, findAll, type BNode } from './helpers/boards.js';
import { LEGAL } from '../src/strings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // build/test -> the plugin root
const html = readFileSync(join(root, 'design', 'board-m3-corp-2026-11-11.html'), 'utf8');
const css = readFileSync(join(root, 'static', 'style.css'), 'utf8');
const board = loadBoard('m3-corp');
const FRAMES = ['M3-1', 'M3-2', 'M3-3a', 'M3-3b', 'M3-4a', 'M3-4b', 'M3-5', 'M3-6a', 'M3-6b'];
const SECTIONS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'ported', 'inv'];
const raw = (n: BNode): string => (n.tag === '#text' ? n.text ?? '' : n.kids.map(raw).join(''));
const walk = (n: BNode, f: (x: BNode) => void): void => { f(n); for (const k of n.kids) walk(k, f); };
const firstStyle = (s: string): string => { const a = s.indexOf('<style>\n') + '<style>\n'.length; return s.slice(a, s.indexOf('</style>', a)); };

test('the board parses and has every frame, in the plan order, and every board section', () => {
  assert.deepEqual(board.frames.map((f) => f.caption.split(' ')[0]), FRAMES);
  const ids = new Set<string>();
  walk(parseHtml(html), (n) => { if (n.tag === 'section' && n.attrs.id) ids.add(n.attrs.id); });
  for (const id of SECTIONS) assert.ok(ids.has(id), `section #${id}`);
  assert.match(html, /Invented strings/);
});

test('every frame root is .as and ends with the Fenris Creations footer as its last child', () => {
  for (const f of board.frames) {
    assert.ok((f.root.attrs.class ?? '').split(/\s+/).includes('as'), f.caption);
    const last = f.root.kids.filter((k) => k.tag !== '#text').at(-1)!;
    assert.equal(last.tag, 'footer', f.caption);
    assert.equal(last.attrs.class, 'as-legal', f.caption);
    assert.equal(raw(last), LEGAL.fenris, f.caption);
  }
});

test('no new class: every as-* class in a frame is in static/style.css', () => {
  const used = new Set<string>();
  for (const f of board.frames) walk(f.root, (n) => { for (const c of (n.attrs.class ?? '').split(/\s+/)) if (c.startsWith('as-')) used.add(c); });
  const missing = [...used].filter((c) => !new RegExp(`\\.${c.replace(/-/g, '\\-')}(?![\\w-])`).test(css));
  assert.deepEqual(missing, []);
});

test('the first <style> is the shared board base, byte for byte', () => {
  const base = readFileSync(join(root, 'design', 'board-ot3-2-2026-11-11.html'), 'utf8');
  assert.equal(firstStyle(html), firstStyle(base));
});

test('no real-looking id: no bare run of 7 or more digits anywhere (EVE character and corporation ids have 8 to 10)', () => {
  const hits = html.match(/(?<![\d,.])\d{7,}(?![\d,])/g) ?? [];
  assert.deepEqual(hits, []);
  // the menus and tables hold only placeholder names: no frame names a corporation that is not one of the board's four
  const corps = new Set<string>();
  for (const f of board.frames) for (const m of raw(f.root).matchAll(/Corp: ([A-Z][a-z]*(?: [A-Z][a-z]*)*)/g)) corps.add(m[1]!.trim());
  assert.deepEqual([...corps].filter((c) => !['Sample Holdings', 'Placeholder Mining Co', 'Example Freight', 'Old Venture Ltd'].includes(c)), []);
});
