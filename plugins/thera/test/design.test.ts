// The shipped CSS is the board's plugin block byte for byte; the classes, hooks and states the page uses are in the board's lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ThemeInfo } from '@eve-cyno/plugin-api';
import { themeVars } from '../src/logic/theme.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8');
const snap = read('design', 'plugin-thera-turnur.html');

test('the board is the approved file, byte for byte', () => {
  assert.equal(createHash('sha256').update(readFileSync(join(root, 'design', 'plugin-thera-turnur.html'))).digest('hex'), '39f77490f471f15ee1b23815e3623b1d72be1251aa1eda55b2a110adde587161');
});

test('static/main.css is the board plugin CSS block, byte for byte', () => {
  const FROM = '<style>\n', TO = '\n\n/* ===== board scaffolding only (bd-*): not ported ===== */';
  const a = snap.indexOf(FROM), b = snap.indexOf(TO);
  assert.ok(a >= 0 && b > a);
  assert.equal(read('static', 'main.css'), snap.slice(a + FROM.length, b) + '\n');
});

test('hub signatures and lifetimes never wrap (the board rule is in the shipped CSS)', () => {
  const css = read('static', 'main.css');
  assert.ok(css.includes('.th-root .th-sig{white-space:nowrap}'));
  assert.ok(/\.th-life\{[^}]*white-space:nowrap\}/.test(css));
});

test('the board lists the classes, hooks and states the plugin knows (30+ hooks, six states)', () => {
  const listed = (label: string): string[] => { const m = new RegExp(`^${label}: (.*)$`, 'm').exec(snap); assert.ok(m); return m[1].trim().split(/\s+/); };
  assert.ok(listed('Classes used \\(th-\\*\\)').includes('th-foot'));
  assert.equal(listed('data-t hooks \\(tests select these\\)').length, 32);
  assert.deepEqual(listed('data-state values \\(settings section: ok old nopermission\\)'), ['ok', 'stale', 'unavailable', 'quota', 'key', 'loading']);
});

const srcFiles = (d: string): string[] => readdirSync(join(root, d), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? srcFiles(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []));

test('every class name, data-t hook and icon in src/ and main.html is on the board', () => {
  // Classes: in the board CSS or markup (the header list misses th-head, which the board CSS and rows use).
  const onBoard = (n: string): boolean => new RegExp(`(?<![\\w-])${n}(?![\\w-])`).test(snap);
  // Hooks: the board's own list of data-t hooks plus every data-t="..." in its markup, not any word of its prose.
  const listLine = /^data-t hooks \(tests select these\): (.*)$/m.exec(snap);
  assert.ok(listLine);
  const newLine = /^\s*data-t hooks \(new\): (.*)$/m.exec(snap); // the settings section's hooks: some are passed to a helper in the board markup
  assert.ok(newLine);
  const boardT = new Set<string>([...listLine[1]!.trim().split(/\s+/), ...newLine[1]!.trim().split(/\s+/), ...[...snap.matchAll(/data-t=\\?"([a-z][a-z-]*)\\?"/g)].map(m => m[1]!)]);
  const boardIcons = new Set([...snap.matchAll(/<symbol id="th-i-([a-z-]+)"/g)].map(m => m[1]!));
  const usedCls = new Set<string>(), usedT = new Set<string>(), usedIcons = new Set<string>(), odd: string[] = [];
  const sources = [...srcFiles('src').map(f => read(f)), read('static', 'main.html')];
  for (const code of sources) {
    for (const m of code.matchAll(/\bcls: '([^']+)'/g)) m[1]!.split(' ').forEach(c => usedCls.add(c));
    for (const m of code.matchAll(/class="([^"]+)"/g)) m[1]!.split(' ').forEach(c => usedCls.add(c));
    // t: 'x' or t: cond ? 'x' : 'y' (only the two results are hooks, never the literals of the condition)
    for (const m of code.matchAll(/[{,]\s*t: ([^,}]+)/g)) {
      const e = m[1]!.trim();
      const one = /^'([a-z][a-z-]*)'$/.exec(e), two = /^[^?]+\?\s*'([a-z][a-z-]*)'\s*:\s*'([a-z][a-z-]*)'$/.exec(e);
      if (one) usedT.add(one[1]!); else if (two) { usedT.add(two[1]!); usedT.add(two[2]!); } else if (!/^[a-z]+$/.test(e) && !/^[A-Z]/.test(e)) odd.push(e); // a lone word is a type (t: string), a capital start a parameter type (t: ThemeInfo)
    }
    // the helpers that carry a hook as their first argument: msg(t, ...) and select(t, ...)
    for (const m of code.matchAll(/\b(?:msg|select)\('([a-z][a-z-]*)'/g)) usedT.add(m[1]!);
    for (const m of code.matchAll(/\bicon\('([a-z-]+)'/g)) usedIcons.add(m[1]!);
    for (const m of code.matchAll(/data-t="([^"]+)"/g)) usedT.add(m[1]!);
  }
  assert.deepEqual(odd, [], 'every t: value has a shape the scan reads');
  assert.ok(usedCls.size > 10 && usedT.size > 25 && usedIcons.size === 2, 'the scan found the names');
  assert.deepEqual([...usedCls].filter(c => !onBoard(c)), []);
  // settings-line is the one hook the page has beyond the board: the board's Settings frame is the host pane, the page only points to it.
  assert.deepEqual([...usedT].filter(t => !boardT.has(t) && t !== 'settings-line'), []);
  assert.deepEqual([...usedIcons].filter(i => !boardIcons.has(i)), []);
});

test('the sprite in main.html holds the board symbols', () => {
  const html = read('static', 'main.html');
  for (const id of ['th-i-refresh', 'th-i-map']) {
    const m = new RegExp(`<symbol id="${id}"[^>]*>.*?</symbol>`, 's').exec(snap);
    assert.ok(m, id);
    assert.ok(html.includes(m[0]), `${id} is the board symbol`);
  }
});

test('themeVars maps the host theme 1:1', () => {
  const t = { scheme: 'dark', density: 'comfortable', colors: { window: '#1', background: '#2', surface: '#3', raised: '#4', line: '#5', text: '#6', textMuted: '#7', textDim: '#8', ok: '#9', warn: '#a', bad: '#b', own: '#c' }, radius: 6, fonts: { display: 'D', body: 'B', mono: 'M' } } as unknown as ThemeInfo;
  const v = themeVars(t);
  assert.equal(v['--th-surface'], '#3');
  assert.equal(v['--th-radius'], '6px');
  assert.equal(v['--th-font-mono'], 'M');
  assert.equal(Object.keys(v).length, 16);
});
