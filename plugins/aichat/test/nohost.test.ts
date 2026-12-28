import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { violations } from './nohost.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}
const sources = walk(join(root, 'src')).filter((f) => /\.[cm]?tsx?$/.test(f));

test('src imports nothing from host or electron, and only types from the API package', () => {
  const found = sources.flatMap((f) => violations(readFileSync(f, 'utf8')).map((v) => `${f}: ${v}`));
  assert.deepEqual(found, []);
});

// the broker is the only way out, so no network primitive appears in src.
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
test('src has no network primitive of its own', () => {
  const re = /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/;
  const found = sources.filter((f) => re.test(code(readFileSync(f, 'utf8'))));
  assert.deepEqual(found, []);
});

// Model text is untrusted: the page builds its DOM with createElement and textContent only, and runs no code made from a string.
const HTML_OR_CODE = /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\bdocument\s*\.\s*write(ln)?\s*\(|\beval\s*\(|\bnew\s+Function\b|(^|[^.\w])Function\s*\(|\bsetTimeout\s*\(\s*['"`]|\bsetInterval\s*\(\s*['"`]|\bDOMParser\b|\bcreateContextualFragment\b/;
test('src builds no HTML from strings and runs no code from strings', () => {
  const found = sources.filter((f) => HTML_OR_CODE.test(code(readFileSync(f, 'utf8'))));
  assert.deepEqual(found, []);
});
for (const bad of ['el.innerHTML = x;', 'el.outerHTML = x;', "el.insertAdjacentHTML('beforeend', x)", 'document.write(x)', 'document . writeln(x)', 'eval(x)', 'new Function("return 1")', 'Function("return 1")()', "setTimeout('x()', 1)", 'new DOMParser()', 'range.createContextualFragment(x)']) {
  test(`detector catches: ${bad}`, () => assert.match(code(bad), HTML_OR_CODE));
}
for (const ok of ['el.textContent = x;', 'const f = (a: Function) => 1;', 'obj.Function(1)', 'myeval(x)', "setTimeout(() => 1, 5)", '// el.innerHTML = x', '/* eval(x) */ const a = 1;']) {
  test(`detector passes: ${ok}`, () => assert.doesNotMatch(code(ok), HTML_OR_CODE));
}

const mustCatch: Record<string, string> = {
  'named import': `import { app } from "electron";`,
  'relative into host': `import { x } from '../../host/src/manifest';`,
  'value import of the API package': `import { x } from '@eve-cyno/plugin-api';`,
  'mixed inline type and value': `import { type A, B } from '@eve-cyno/plugin-api';`,
};
const mustPass: Record<string, string> = {
  'import type': `import type { EveCyno } from '@eve-cyno/plugin-api';`,
  'type-position import()': `const f: () => import('@eve-cyno/plugin-api').EveCyno = () => g;`,
};
for (const [name, src] of Object.entries(mustCatch)) test(`detector catches: ${name}`, () => assert.ok(violations(src).length > 0, src));
for (const [name, src] of Object.entries(mustPass)) test(`detector passes: ${name}`, () => assert.deepEqual(violations(src), [], src));
