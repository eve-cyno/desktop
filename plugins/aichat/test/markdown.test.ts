import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown } from '../src/logic/markdown.js';
import type { MdBlock } from '../src/logic/markdown.js';

const p = (...inline: { t: 'text' | 'code'; text: string }[]): MdBlock => ({ t: 'p', inline });
const tx = (text: string) => ({ t: 'text' as const, text });
const code = (text: string) => ({ t: 'code' as const, text });

test('an HTML tag stays one text with the literal', () => {
  assert.deepEqual(parseMarkdown('<img src=x onerror=alert(1)>'), [p(tx('<img src=x onerror=alert(1)>'))]);
  assert.deepEqual(parseMarkdown('<b>bold</b> <script>x()</script>'), [p(tx('<b>bold</b> <script>x()</script>'))]);
});

test('links and images stay text, with their URL', () => {
  assert.deepEqual(parseMarkdown('[x](javascript:alert(1))'), [p(tx('[x](javascript:alert(1))'))]);
  assert.deepEqual(parseMarkdown('![pic](https://example.com/p.png) https://example.com/x'), [p(tx('![pic](https://example.com/p.png) https://example.com/x'))]);
});

test('a fenced block is a pre with its literal text; the info string is dropped; the line breaks next to the fences are not drawn', () => {
  assert.deepEqual(parseMarkdown('```html\n<script>alert(1)</script>\n```'), [{ t: 'pre', text: '<script>alert(1)</script>' }]);
  assert.deepEqual(parseMarkdown('Here is the check:\n```python\ndef f():\n    return 1\n```\nAnd after.'), [
    p(tx('Here is the check:')), { t: 'pre', text: 'def f():\n    return 1' }, p(tx('And after.')),
  ]);
  assert.deepEqual(parseMarkdown('```\nx\n```'), [{ t: 'pre', text: 'x' }]);
});

test('a half written block (a fence without its end) is a pre; a lone backtick stays a backtick', () => {
  assert.deepEqual(parseMarkdown('a\n```py\nx = 1\ny'), [p(tx('a')), { t: 'pre', text: 'x = 1\ny' }]);
  assert.deepEqual(parseMarkdown('a\n```py\n'), [p(tx('a')), { t: 'pre', text: '' }]);
  assert.deepEqual(parseMarkdown('it`s fine'), [p(tx('it`s fine'))]);
  assert.deepEqual(parseMarkdown('a ` b'), [p(tx('a ` b'))]);
});

test('inline code is between single backticks on one line', () => {
  assert.deepEqual(parseMarkdown('fits `Hammerhead II` drones, `x` and `y`'), [p(tx('fits '), code('Hammerhead II'), tx(' drones, '), code('x'), tx(' and '), code('y'))]);
  assert.deepEqual(parseMarkdown('`a\nb`'), [p(tx('`a\nb`'))]); // not across a line break
  assert.deepEqual(parseMarkdown('``'), [p(tx('``'))]); // empty
});

test('nothing else is read: bold, italic, headings and lists stay text (the board draws only text, code spans and blocks)', () => {
  const src = '**b** *i* `c`\n# head\n- one\n- two\n1. x';
  assert.deepEqual(parseMarkdown(src), [p(tx('**b** *i* '), code('c'), tx('\n# head\n- one\n- two\n1. x'))]);
});

test('a fence has to start a line and have no backtick in its info string; the closing fence is a line of three backticks only', () => {
  assert.deepEqual(parseMarkdown('a ```b``` c'), [p(tx('a ``'), code('b'), tx('`` c'))]);
  const odd = parseMarkdown('```a`b\nx');
  assert.ok(odd.every((b) => b.t === 'p'));
  assert.equal(odd.map((b) => (b.t === 'p' ? b.inline.map((i) => i.text).join('') : '')).join(''), '``ab\nx'); // the lone backticks of the fence line stay, the span `a` is code
  assert.deepEqual(parseMarkdown('```\nx\n``` y\nz\n```'), [{ t: 'pre', text: 'x\n``` y\nz' }]);
});

test('line breaks, tabs and blank lines of the text are kept', () => {
  assert.deepEqual(parseMarkdown('one\n\ntwo\n'), [p(tx('one\n\ntwo\n'))]);
  assert.deepEqual(parseMarkdown(''), []);
  assert.deepEqual(parseMarkdown('\n'), [p(tx('\n'))]);
});

test('a code block is not split by text that looks like markup', () => {
  assert.deepEqual(parseMarkdown('```\n`a` **b**\n```'), [{ t: 'pre', text: '`a` **b**' }]);
});

test('deep nesting and 1 MiB inputs neither overflow the stack nor take quadratic time', () => {
  const MiB = 1 << 20;
  const cases: Record<string, string> = {
    brackets: '['.repeat(MiB), parens: '(]'.repeat(MiB / 2), stars: '*'.repeat(MiB), quotes: '>'.repeat(MiB), tags: '<div>'.repeat(MiB / 5),
    backticks: '`'.repeat(MiB), spaced: '` '.repeat(MiB / 2), lines: '`\n'.repeat(MiB / 2), fences: '```\n'.repeat(MiB / 4), 'fence pairs': '```\nx\n```\n'.repeat(MiB / 9),
    'long line then a backtick': 'x'.repeat(MiB - 2) + ' `', 'many lone': 'a`'.repeat(MiB / 2), 'spans': '`a` '.repeat(MiB / 4),
  };
  for (const [name, src] of Object.entries(cases)) {
    const t0 = Date.now();
    const out = parseMarkdown(src);
    const ms = Date.now() - t0;
    assert.ok(out.length >= 1, name);
    assert.ok(ms < 1500, `${name}: ${ms} ms`);
  }
});
