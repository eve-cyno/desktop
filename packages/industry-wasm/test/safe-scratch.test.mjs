// The scratch helper of the build (scripts/safe-scratch.mjs): remove() deletes only inside the root it created.
// Every case runs inside an outer scratch made for this test run (its own mktemp -d), and the outer one is removed through
// the helper as well, so a bug in the helper can only reach files this test made.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createScratch } from '../scripts/safe-scratch.mjs';

let outer;
before(() => { outer = createScratch({ parent: tmpdir(), prefix: 'industry-wasm-safe-scratch-test-' }); });
after(() => { outer.dispose(); assert.equal(existsSync(outer.root), false); });

function setup() {
  const base = outer.join(`case-${Math.random().toString(36).slice(2)}`);
  mkdirSync(base);
  const keep = join(base, 'keep.txt');
  writeFileSync(keep, 'keep');
  const s = createScratch({ parent: base, prefix: 'inner-' });
  return { base, keep, s };
}

test('the root is a fresh directory under the given parent', () => {
  const { base, s } = setup();
  assert.ok(existsSync(s.root));
  assert.equal(relative(base, s.root).startsWith('inner-'), true);
  s.dispose();
});

test('remove() deletes a file and a directory inside the root', () => {
  const { s } = setup();
  const f = s.join('a.txt');
  writeFileSync(f, 'x');
  mkdirSync(s.join('d', 'e'), { recursive: true });
  writeFileSync(s.join('d', 'e', 'f.txt'), 'y');
  s.remove(f);
  s.remove(s.join('d'));
  assert.equal(existsSync(f), false);
  assert.equal(existsSync(s.join('d')), false);
  s.dispose();
});

test('remove() of the scratch root parent throws and deletes nothing', () => {
  const { base, keep, s } = setup();
  assert.throws(() => s.remove(base), /: outside the scratch root/); // the lexical check, before any real path
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
  assert.ok(existsSync(s.root));
  s.dispose();
});

test('remove() of / throws', () => {
  const { s } = setup();
  assert.throws(() => s.remove('/'), /: outside the scratch root/);
  s.dispose();
});

test('remove() of a symlink inside the root that points outside throws and leaves the target', () => {
  const { base, keep, s } = setup();
  const link = s.join('escape');
  symlinkSync(base, link);
  assert.throws(() => s.remove(link), /outside the scratch root/);
  const fileLink = s.join('escape-file');
  symlinkSync(keep, fileLink);
  assert.throws(() => s.remove(fileLink), /outside the scratch root/);
  // Through a symlinked directory: the lexical path is inside, the real path is not.
  assert.throws(() => s.remove(join(link, 'keep.txt')), /outside the scratch root/);
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
  s.dispose();
});

test('remove() of a path with a .. segment throws, even one that resolves inside', () => {
  const { keep, s } = setup();
  mkdirSync(s.join('d'));
  assert.throws(() => s.remove(`${s.root}/../keep.txt`), /\.\./); // path.join would normalise the '..' away
  assert.throws(() => s.remove(`${s.root}/d/..`), /\.\./);
  assert.throws(() => s.remove('../keep.txt'), /absolute|\.\./);
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
  s.dispose();
});

test('remove() of a relative path throws', () => {
  const { s } = setup();
  writeFileSync(s.join('a.txt'), 'x');
  assert.throws(() => s.remove('a.txt'), /absolute/);
  assert.ok(existsSync(s.join('a.txt')));
  s.dispose();
});

test('remove() of a sibling whose name starts with the root name throws', () => {
  const { s } = setup();
  const sibling = `${s.root}-sibling`;
  mkdirSync(sibling);
  assert.throws(() => s.remove(sibling), /: outside the scratch root/);
  assert.ok(existsSync(sibling));
  s.dispose();
});

test('join() refuses to leave the root', () => {
  const { s } = setup();
  assert.throws(() => s.join('..', 'x'), /\.\./);
  assert.throws(() => s.join('/etc'), /absolute/);
  s.dispose();
});

test('dispose() removes the root only, and the helper refuses every call after it', () => {
  const { keep, s } = setup();
  writeFileSync(s.join('a.txt'), 'x');
  s.dispose();
  assert.equal(existsSync(s.root), false);
  assert.equal(readFileSync(keep, 'utf8'), 'keep');
  assert.throws(() => s.remove(s.root), /disposed/);
  assert.throws(() => s.join('x'), /disposed/);
  s.dispose(); // a second dispose is a no-op
});

test('a non-string target throws', () => {
  const { s } = setup();
  assert.throws(() => s.remove(undefined), /path/);
  assert.throws(() => s.remove(''), /path/);
  s.dispose();
});
