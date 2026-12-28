// Source hygiene: the plugin runs on a real document, where `childNodes` and `children` are a NodeList / HTMLCollection (no Array methods), while the fake DOM
// of the tests uses an Array. A call such as `box.childNodes.find(...)` passes every fake-DOM test and throws in the browser (as once in the yield dialog's Save).
// `childNodes.forEach` stays allowed (a NodeList has it); `children` is an HTMLCollection, which has no `forEach`, `keys`, `values` or `entries` either. Wrap in `Array.from(...)` for the rest.
// src/worker/ is skipped: it has no DOM, and its `.children` are the Tree's own data arrays (worker/tree.ts). The match runs over the whole text, so a call split over lines is caught.
// Known limit: a cast (`(x.childNodes as any).find`) or an alias (`const k = x.childNodes; k.find`) is not seen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// the test runs from build/test: the plugin root is two levels up
const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
/** Every Array method a NodeList and an HTMLCollection lack (`forEach` is on the NodeList only). */
const ARRAY_ONLY = 'find|findIndex|findLast|findLastIndex|filter|map|some|every|reduce|reduceRight|includes|indexOf|lastIndexOf|slice|flatMap|sort|push|pop|shift|unshift|join|concat|at|reverse|splice|flat|fill|copyWithin|toSorted|toReversed|toSpliced|with';
const ACCESS = '\\s*[!?]?\\s*\\??\\.\\s*';
/** A property access `.childNodes` or `.children` followed (also through `?.` or `!`, also over line breaks) by an Array-only method. A bare local `children` is not a DOM property. */
export const BAD = new RegExp(`\\.(?:childNodes|children)${ACCESS}(?:${ARRAY_ONLY})\\b`, 'g');
/** `.children` only: an HTMLCollection has no `forEach`, `keys`, `values` or `entries`. */
export const BAD_CHILDREN = new RegExp(`\\.children${ACCESS}(?:forEach|keys|values|entries)\\b`, 'g');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
}
/** Line numbers of the hits in a whole text: comment lines are blanked (their line breaks stay), then both patterns run over the text, so a call split over lines is caught. */
export function hits(text: string): number[] {
  const code = text.split('\n').map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l)).join('\n');
  const at = [...code.matchAll(BAD), ...code.matchAll(BAD_CHILDREN)].map((m) => code.slice(0, m.index).split('\n').length);
  return [...new Set(at)].sort((x, y) => x - y);
}

test('the matcher catches the Array-only calls on a NodeList and an HTMLCollection and leaves the safe forms', () => {
  const array = ['find', 'findIndex', 'findLast', 'findLastIndex', 'filter', 'map', 'some', 'every', 'reduce', 'reduceRight', 'includes', 'indexOf', 'lastIndexOf', 'slice', 'flatMap', 'sort', 'push', 'join', 'concat', 'at', 'reverse', 'splice', 'flat'];
  for (const m of array) for (const prop of ['childNodes', 'children']) assert.deepEqual(hits(`x.${prop}.${m}(f)`), [1], `${prop}.${m}`);
  for (const s of ['box.childNodes.find((c) => c)', 'a.children.map(f)', 'x.childNodes!.filter(f)', 'x.childNodes?.some(f)', 'x.childNodes.indexOf(n)', 'x.children.includes(n)', 'x.children.at(-1)', 'x.childNodes.sort()', 'x.childNodes.reduce(f, 0)']) assert.deepEqual(hits(s), [1], s);
  // HTMLCollection only: no forEach, keys, values, entries
  for (const m of ['forEach', 'keys', 'values', 'entries']) assert.deepEqual(hits(`x.children.${m}(f)`), [1], `children.${m}`);
  // a call split over lines
  assert.deepEqual(hits('const a = 1;\nx.childNodes\n  .find(f)'), [2], 'break before the dot');
  assert.deepEqual(hits('const a = 1;\nx.children\n  ?.map(f)'), [2], 'break before ?.');
  for (const s of ['Array.from(box.childNodes).find((c) => c)', 'x.childNodes.forEach(f)', 'children.map(f)', 'x.childNodes.length', '[...x.children].filter(f)', '// box.childNodes.find(f)', ' * x.children.forEach(f)']) assert.deepEqual(hits(s), [], s);
});

test('src/ (the DOM code, not worker/) calls no Array-only method on childNodes or children', () => {
  const dom = files(src).filter((f) => !relative(src, f).split(sep).includes('worker'));
  assert.ok(dom.length > 50, 'the scan sees the sources');
  const found = dom.flatMap((f) => hits(readFileSync(f, 'utf8')).map((n) => `${relative(src, f)}:${n}`));
  assert.deepEqual(found, []);
});
