import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { S, t } from '../src/logic/strings.js';
import { badgeDate, cut, formatNumber } from '../src/logic/format.js';

// build/test/ -> the plugin root; the table is read from the source tree (tsc does not copy JSON)
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const table = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'spec-texts.json'), 'utf8')) as {
  texts: Record<string, string>; plan: Record<string, string>; board: Record<string, string>; badges: string[]; chips: string[];
};
const expected: Record<string, string> = { ...table.texts, ...table.plan, ...table.board };
const strings = S as Record<string, string>;
const placeholders = (text: string): string[] => [...text.matchAll(/\{([A-Za-z][A-Za-z ]*)\}/g)].map((m) => m[1]);

test('the spec table is not empty and every id follows fm.<group>.<name>', () => {
  assert.ok(Object.keys(table.texts).length > 150);
  for (const id of Object.keys(expected)) assert.match(id, /^fm\.[a-z]+\.[A-Za-z0-9]+(\.[A-Za-z0-9]+)*$/, id);
});

test('every L3 id exists in strings.ts and no other id does', () => {
  assert.deepEqual(Object.keys(strings).sort(), Object.keys(expected).sort());
});

for (const [id, text] of Object.entries(expected)) {
  test(`text of ${id} equals the spec`, () => assert.equal(strings[id], text));
}

test('every placeholder is filled by its caller; a missing one throws', () => {
  for (const [id, text] of Object.entries(expected)) {
    const names = placeholders(text);
    const params = Object.fromEntries(names.map((n) => [n, `<${n}>`]));
    const out = (t as (id: string, p?: Record<string, string | number>) => string)(id, params);
    assert.doesNotMatch(out, /[{}]/, id);
    for (const n of names) {
      assert.ok(out.includes(`<${n}>`), `${id}: ${n} not placed`);
      const rest = Object.fromEntries(Object.entries(params).filter(([k]) => k !== n));
      assert.throws(() => (t as (id: string, p?: Record<string, string | number>) => string)(id, rest), new RegExp(`${id}.*${n}`), `${id}: missing ${n} must throw`);
    }
  }
});

test('placeholder values are inserted literally (no $ patterns, no re-expansion)', () => {
  assert.equal(t('fm.sr.1', { query: "$& {query} $1" }), "Search community fits for '$& {query} $1'");
});

test('badge texts are at most 18 characters at the longest placeholder', () => {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const now = new Date(Date.UTC(2026, 10, 4));
  let longestDate = 0;
  for (let m = 0; m < 12; m++) {
    for (const [y, d] of [[2026, 28], [2026, 31], [2025, 28]] as const) {
      longestDate = Math.max(longestDate, badgeDate(new Date(Date.UTC(y, m, d)), now).length);
    }
  }
  assert.ok(longestDate <= 8, `date width ${longestDate}`);
  assert.equal(months.length, 12);
  const worst: Record<string, Record<string, string | number>> = {
    'fm.bd.alsoIn': { n: formatNumber(9999) },
    'fm.bd.imported': { date: 'Sep 2025' },
  };
  assert.equal(formatNumber(9999), '9,999');
  for (const id of table.badges) {
    const text = t(id as never, worst[id] ?? {});
    assert.ok(text.length <= 18, `${id}: "${text}" is ${text.length}`);
  }
  assert.equal(t('fm.bd.imported', { date: 'Sep 2025' }).length, 17);
});

test('a source badge (collection label or community source name) is cut to 18 characters with an ellipsis', () => {
  const long = 'Alliance doctrine fits of the year 2026';
  const c = cut(long, 18);
  assert.equal(c.length, 18);
  assert.ok(c.endsWith('…'));
  assert.equal(cut('Local', 18), 'Local');
});

test('chip texts are at most 24 characters at the longest placeholder', () => {
  for (const id of table.chips) {
    const text = t(id as never, id === 'fm.chip.communityPaused' ? { seconds: 3600 } : {});
    assert.ok(text.length <= 24, `${id}: "${text}" is ${text.length}`);
  }
  assert.equal(t('fm.chip.communityPaused', { seconds: 3600 }).length, 23);
});

test('board wording lives in strings.ts only: no view holds a PENDING, *_LABELS or BOARD_TEXT literal map', () => {
  const dir = join(root, 'src', 'pages');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
    const src = readFileSync(join(dir, f), 'utf8');
    assert.doesNotMatch(src, /\bPENDING\b/, `${f}: PENDING`);
    for (const m of src.matchAll(/(?:_LABELS|BOARD_TEXT)\s*=\s*\{[\s\S]*?\} as const;/g)) assert.doesNotMatch(m[0], /:\s*['"`]/, `${f}: a label map holds a literal text`);
  }
});

test('UX-X-01: no shown text says pilot (the placeholder names are not shown)', () => {
  for (const [id, text] of Object.entries(strings)) assert.doesNotMatch(text.replace(/\{[^}]*\}/g, ''), /\bpilots?\b/i, id);
});

test('UX-X-02: no text is the bare word Retry (it reads Try again)', () => {
  for (const [id, text] of Object.entries(strings)) assert.notEqual(text.toLowerCase(), 'retry', id);
});

test('UX-F-07: fm.lb.9.one is the singular of fm.lb.9', () => {
  assert.equal(t('fm.lb.9.one', { name: 'Vela Nyx', count: 1 }), 'Vela Nyx · 1 fitting');
  assert.equal(t('fm.lb.9', { name: 'Vela Nyx', count: 2 }), 'Vela Nyx · 2 fittings');
});
