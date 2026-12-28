// node --test scripts/test-comments-check.mjs
// comments-check in a scratch repository: a change of a comment alone is green, any change of code is red. Each case is one file, committed as `before` and
// changed to `after`; all cases of one table go through a single run of the script, so the expected verdict is read per file from its output.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { bashReads } from './lib/comments.mjs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'comments-check.mjs');
const dirs = [];
after(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

const put = (dir, files) => {
  for (const [f, text] of Object.entries(files)) {
    if (text === null) { fs.rmSync(path.join(dir, f)); continue; }
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};
// No hook, signature or config of the machine reaches the scratch repository.
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (dir, ...a) => execFileSync('git', a, { cwd: dir, env: gitEnv, encoding: 'utf8' });
function repo(before, changed = {}, { commit = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-comments-check-'));
  dirs.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, before);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-q', '-b', 'work');
  put(dir, changed);
  if (commit) { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'work'); }
  return dir;
}
const run = (dir, ...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env: gitEnv, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, red: [...r.stdout.matchAll(/^DIFFERS (\S+):/gm)].map(m => m[1]) };
};

// table(name, ext, cases): every case is [title, before, after, 'same' | 'differs'].
function table(name, ext, cases) {
  test(name, async t => {
    const file = i => `c${i}.${ext}`;
    const dir = repo(Object.fromEntries(cases.map((c, i) => [file(i), c[1]])), Object.fromEntries(cases.map((c, i) => [file(i), c[2]])));
    const r = run(dir);
    for (const [i, c] of cases.entries()) {
      await t.test(`${c[3]}: ${c[0]}`, () => {
        assert.notEqual(c[1], c[2], 'the case changes nothing');
        assert.equal(r.red.includes(file(i)) ? 'differs' : 'same', c[3], r.out + r.err);
      });
    }
    assert.equal(r.code, cases.some(c => c[3] === 'differs') ? 1 : 0, r.err);
  });
}

const D = '$'; // keeps `${` out of this file's own templates
table('TypeScript', 'ts', [
  ['a reworded line comment', 'const a = 1; // old\n', 'const a = 1; // new text\n', 'same'],
  ['a removed comment line', 'f();\n// gone\ng();\n', 'f();\ng();\n', 'same'],
  ['a removed comment line and its blank line', 'f();\n\n// gone\ng();\n', 'f();\ng();\n', 'same'],
  ['a removed trailing comment', 'f(a, // gone\n  b);\n', 'f(a,\n  b);\n', 'same'],
  ['a removed inline comment', 'f(a /* gone */, b);\n', 'f(a, b);\n', 'same'],
  ['a comment removed from an empty block', 'try { f(); } catch { /* gone */ }\n', 'try { f(); } catch { }\n', 'same'],
  ['a reworded block comment with another number of lines', '/**\n * a\n * b\n */\nexport const x = 1;\n', '/** a */\nexport const x = 1;\n', 'same'],
  ['a comment inside a template substitution', `const a = \`x${D}{ /* old */ b }y\`;\n`, `const a = \`x${D}{ /* new */ b }y\`;\n`, 'same'],
  ['a comment after characters outside the BMP', "const a = '\u{1F680}é'; // old\n", "const a = '\u{1F680}é'; // new\n", 'same'],
  ['the reason behind a ts directive', '// @ts-expect-error old reason\nf(1);\n', '// @ts-expect-error new reason\nf(1);\n', 'same'],
  ['a string', "const a = 'one';\n", "const a = 'two';\n", 'differs'],
  ['a string that looks like a comment', "const a = 'x // one';\n", "const a = 'x // two';\n", 'differs'],
  ['an operator', 'if (a < b) f();\n', 'if (a <= b) f();\n', 'differs'],
  ['an operator before a comment', 'x = a + /* c */ b;\n', 'x = a - /* c */ b;\n', 'differs'],
  ['operators that a comment kept apart', 'x = a +/* c */+b;\n', 'x = a ++b;\n', 'differs'],
  ['words that a comment kept apart', 'const/* c */a = 1;\n', 'consta = 1;\n', 'differs'],
  ['text in a template literal', 'const a = `one // x`;\n', 'const a = `one // y`;\n', 'differs'],
  ['white space in a template literal', 'const a = `\n  // x\n`;\n', 'const a = `\n// x\n`;\n', 'differs'],
  ['text in a template tail', `const a = \`${D}{b} // x\`;\n`, `const a = \`${D}{b} // y\`;\n`, 'differs'],
  ['a nested template', `const a = \`${D}{b ? \`/* x */\` : ''}\`;\n`, `const a = \`${D}{b ? \`/* y */\` : ''}\`;\n`, 'differs'],
  ['a regular expression', "const a = s.replace(/[/*]x/g, '');\n", "const a = s.replace(/[/*]y/g, '');\n", 'differs'],
  ['a regular expression with two slashes', 'const a = /[//]x/.test(s);\n', 'const a = /[//]y/.test(s);\n', 'differs'],
  ['a regular expression after a parenthesis', 'if (a) /[//]x/.test(s);\n', 'if (a) /[//]y/.test(s);\n', 'differs'],
  ['a line break that ends a return', 'return_: { }\nfunction f() { return a; }\n', 'return_: { }\nfunction f() { return\na; }\n', 'differs'],
  ['a comment whose line break ended a statement', 'function f() { return /*\n*/ a; }\n', 'function f() { return a; }\n', 'differs'],
  ['code turned into a comment', 'f();\ng();\n', 'f();\n// g();\n', 'differs'],
  ['code taken out of a comment', 'f();\n// g();\n', 'f();\ng();\n', 'differs'],
  ['a removed ts directive', '// @ts-expect-error\nf(1);\n', 'f(1);\n', 'differs'],
  ['another ts directive', '// @ts-expect-error\nf(1);\n', '// @ts-ignore\nf(1);\n', 'differs'],
  ['an eslint rule name', '// eslint-disable-next-line no-eval -- why\nf(1);\n', '// eslint-disable-next-line no-new -- why\nf(1);\n', 'differs'],
  ['an eslint rule on a later line', '/* eslint-disable\n   no-eval */\nf(1);\n', '/* eslint-disable\n   no-new */\nf(1);\n', 'differs'],
  ['a kept line comment', '//! A\nf(1);\n', '//! B\nf(1);\n', 'differs'],
  ['a licence comment', '/*! Copyright A */\nf(1);\n', '/*! Copyright B */\nf(1);\n', 'differs'],
  ['an SPDX comment', '// SPDX-License-Identifier: MIT\nf(1);\n', 'f(1);\n', 'differs'],
  ['a pure mark', 'const a = /* @__PURE__ */ f(1);\n', 'const a = f(1);\n', 'differs'],
  ['a source map address', 'f(1);\n//# sourceMappingURL=a.map\n', 'f(1);\n//# sourceMappingURL=b.map\n', 'differs'],
  ['a coverage mark', '/* c8 ignore next */\nf(1);\n', 'f(1);\n', 'differs'],
  ['a reference directive', '/// <reference types="node" />\nf(1);\n', 'f(1);\n', 'differs'],
]);
table('JavaScript', 'mjs', [
  ['a reworded comment under a hashbang', '#!/usr/bin/env node\n// old\nf();\n', '#!/usr/bin/env node\n// new\nf();\n', 'same'],
  ['the text beside a JSDoc type', '/** @param {string} a old */\nfunction f(a) {}\n', '/** @param {string} a new */\nfunction f(a) {}\n', 'same'],
  ['a hashbang', '#!/usr/bin/env node\nf();\n', '#!/usr/bin/env -S node\nf();\n', 'differs'],
  ['a JSDoc type', '/** @param {string} a */\nfunction f(a) {}\n', '/** @param {number} a */\nfunction f(a) {}\n', 'differs'],
  ['a quoted JSDoc type', "/** @type {'a'|'b'} */\nlet x;\n", "/** @type {'a'|'c'} */\nlet x;\n", 'differs'],
  ['a string beside a less-than sign', "const a = b < c > ('x');\n", "const a = b < c > ('y');\n", 'differs'],
]);
table('Go', 'go', [
  ['a reworded comment', 'package p\n\n// F old\nfunc F() {}\n', 'package p\n\n// F new\nfunc F() {}\n', 'same'],
  ['a removed comment line', 'package p\n\nvar a = 1 // gone\n// gone\nvar b = 2\n', 'package p\n\nvar a = 1\nvar b = 2\n', 'same'],
  ['a comment after characters outside the BMP', 'package p\n\nvar a = "\u{1F680}é" // old\n', 'package p\n\nvar a = "\u{1F680}é" // new\n', 'same'],
  ['the reason behind nolint', 'package p\n\nvar a = 1 //nolint:x // old\n', 'package p\n\nvar a = 1 //nolint:x // new\n', 'same'],
  ['a string', 'package p\n\nvar a = "x // 1"\n', 'package p\n\nvar a = "x // 2"\n', 'differs'],
  ['a raw string', 'package p\n\nvar a = `\n// one\n`\n', 'package p\n\nvar a = `\n// two\n`\n', 'differs'],
  ['a line removed from a raw string', 'package p\n\nvar a = `\n\n// one\n`\n', 'package p\n\nvar a = `\n// one\n`\n', 'differs'],
  ['a rune', "package p\n\nvar a = '\"' // c\n", "package p\n\nvar a = '`' // c\n", 'differs'],
  ['an operator', 'package p\n\nvar a = 1 &^ 2\n', 'package p\n\nvar a = 1 & 2\n', 'differs'],
  ['a build line', '//go:build linux\n\npackage p\n', '//go:build windows\n\npackage p\n', 'differs'],
  ['an old build line', '// +build linux\n\npackage p\n', 'package p\n', 'differs'],
  ['an embed line', 'package p\n\n//go:embed a\nvar a string\n', 'package p\n\n//go:embed b\nvar a string\n', 'differs'],
  ['an export line', 'package p\n\n//export F\nfunc F() {}\n', 'package p\n\nfunc F() {}\n', 'differs'],
  ['the C code above import "C"', 'package p\n\n// int a;\nimport "C"\n', 'package p\n\n// int b;\nimport "C"\n', 'differs'],
  ['the C code above import ( "C" )', 'package p\n\n// int a;\nimport ( "C" )\n', 'package p\n\n// int b;\nimport ( "C" )\n', 'differs'],
  ['the output an example expects', 'package p\n\nfunc ExampleF() {\n\tF()\n\t// Output: 1\n}\n', 'package p\n\nfunc ExampleF() {\n\tF()\n\t// Output: 2\n}\n', 'differs'],
  ['the generated-code mark', '// Code generated by x. DO NOT EDIT.\n\npackage p\n', 'package p\n', 'differs'],
]);
table('CSS', 'css', [
  ['a reworded comment', '/* old */\na { color: red; /* x */ }\n', '/* new\n text */\na { color: red; }\n', 'same'],
  ['a removed comment line', 'a { color: red; }\n/* gone */\nb { top: 0; }\n', 'a { color: red; }\nb { top: 0; }\n', 'same'],
  ['a value', 'a { color: red; }\n', 'a { color: blue; }\n', 'differs'],
  ['a string', 'a::after { content: "/* x */"; }\n', 'a::after { content: "/* y */"; }\n', 'differs'],
  ['an unquoted url', 'a { background: url(data:x/*a*/b); }\n', 'a { background: url(data:x/*c*/b); }\n', 'differs'],
  ['a descendant space', 'a .b { top: 0; }\n', 'a.b { top: 0; }\n', 'differs'],
  ['words that a comment kept apart', 'a { margin: 1px/* c */2px; }\n', 'a { margin: 1px2px; }\n', 'differs'],
  ['a descendant space between escaped quotes', '.a\\" .b { top: 0; } .c\\" { top: 0; }\n', '.a\\"  .b { top: 0; } .c\\" { top: 0; }\n', 'same'],
  ['a string after an escaped quote', '.a\\" { content: "x  y"; }\n', '.a\\" { content: "x y"; }\n', 'differs'],
  ['a licence comment', '/*! A */\na { top: 0; }\n', 'a { top: 0; }\n', 'differs'],
  ['a comment that opens later', 'a { top: 0; } /* x */ b { top: 1px; } /* y */\n', 'a { top: 0; } /* x  b { top: 1px; } y */\n', 'differs'],
]);
table('shell', 'sh', [
  ['a reworded comment', '#!/bin/sh\n# old\necho a # b\n', '#!/bin/sh\n# new\necho a\n', 'same'],
  ['a removed comment line in a block', 'if a; then\n  # gone\n  b\nfi\n', 'if a; then\n  b\nfi\n', 'same'],
  ['a comment inside a command substitution', 'a="$(\n  # old\n  b "x" # c\n)"\n', 'a="$(\n  # new\n  b "x"\n)"\n', 'same'],
  ['the reason behind shellcheck', '# shellcheck disable=SC2086 # old\na $b\n', '# shellcheck disable=SC2086 # new\na $b\n', 'same'],
  ['a comment after a here-document', 'cat <<A\nx\nA\n# old\nb\n', 'cat <<A\nx\nA\n# new\nb\n', 'same'],
  ['a string', 'echo "a # b"\n', 'echo "a # c"\n', 'differs'],
  ['a string of several lines', "echo 'a\n# b\n'\n", "echo 'a\n# c\n'\n", 'differs'],
  ['a here-document', 'cat <<EOF\n# one\nEOF\n', 'cat <<EOF\n# two\nEOF\n', 'differs'],
  ['a quoted here-document', "cat <<'EOF' >a\nit's\n# one\nEOF\n", "cat <<'EOF' >a\nit's\n# two\nEOF\n", 'differs'],
  ['the second of two here-documents', 'cat <<A <<-B\n# 1\nA\n\t# 2\n\tB\n', 'cat <<A <<-B\n# 1\nA\n\t# 3\n\tB\n', 'differs'],
  ['a here-document in a command substitution', 'a=$(cat <<EOF\n# one)\nEOF\n)\n', 'a=$(cat <<EOF\n# two)\nEOF\n)\n', 'differs'],
  ['a parameter expansion', 'a=${b#x}; c=${#d}; e=$#\n', 'a=${b#y}; c=${#d}; e=$#\n', 'differs'],
  ['a pattern after a space in an expansion', 'a=${b/ #x/}\n', 'a=${b/ #y/}\n', 'differs'],
  ['a hash inside a word', 'echo a#b\n', 'echo a#c\n', 'differs'],
  ['an escaped hash', 'echo \\# b\n', 'echo \\# c\n', 'differs'],
  ['an operator', '[ $a -lt 1 ] && b\n', '[ $a -lt 1 ] || b\n', 'differs'],
  ['a comment that ended a continued line', 'a \\\n# c\nb\n', 'a \\\nb\n', 'differs'],
  ['a blank line that ended a continued line', 'a \\\n\nb # c\n', 'a \\\nb # d\n', 'differs'],
  ['a case pattern in a command substitution', 'a=$(case b in b) echo "# 1";; esac)\n', 'a=$(case b in b) echo "# 2";; esac)\n', 'differs'],
  ['a shellcheck directive', '# shellcheck disable=SC2086\na $b\n', '# shellcheck disable=SC2034\na $b\n', 'differs'],
  ['a hashbang', '#!/bin/sh\na\n', '#!/bin/bash\na\n', 'differs'],
  ['a comment of a script that bash cannot read', 'a @(b|c) # old\n', 'a @(b|c) # new\n', 'differs'],
]);
table('PowerShell', 'ps1', [
  ['a reworded comment', '# old\n$a = 1 # b\n<# c\n d #>\n$b = 2\n', '# new\n$a = 1\n$b = 2\n', 'same'],
  ['a string', '$a = "x # 1"\n', '$a = "x # 2"\n', 'differs'],
  ['a string with a nested string', '$a = "x $(f "# 1") y"\n', '$a = "x $(f "# 2") y"\n', 'differs'],
  ['a single-quoted string', "$a = 'it''s # 1'\n", "$a = 'it''s # 2'\n", 'differs'],
  ['a here-string', "$a = @'\n# 1\n'@\n", "$a = @'\n# 2\n'@\n", 'differs'],
  ['an operator', 'if ($a -lt 1) { b }\n', 'if ($a -le 1) { b }\n', 'differs'],
  ['a hash inside a word', 'f a#b\n', 'f a#c\n', 'differs'],
  ['a requires line', '#Requires -Version 7\nf\n', '#Requires -Version 5\nf\n', 'differs'],
  ['a blank line that ends a continued line', '# x\nf `\n  -a 1\n', '# y\nf `\n\n  -a 1\n', 'differs'],
]);
table('NSIS', 'nsh', [
  ['a reworded comment', '; old\nPush $0 ; a\n/* b */\nPop $0\n', '; new\nPush $0\nPop $0\n', 'same'],
  ['a string', 'DetailPrint "a ; b"\n', 'DetailPrint "a ; c"\n', 'differs'],
  ['an escaped quote', 'DetailPrint "a $\\" ; b"\n', 'DetailPrint "a $\\" ; c"\n', 'differs'],
  ['a comment that continues over a line', '; a \\\nPush $0\nPop $0\n', '; a\nPush $0\nPop $0\n', 'differs'],
]);
table('YAML', 'yml', [
  ['a reworded comment', '# old\na: 1 # b\n', '# new\na: 1\n', 'same'],
  ['a comment of a shell step', 'a:\n  - run: |\n      # old\n      f "x" # y\n    b: 1\n', 'a:\n  - run: |\n      # new\n      f "x"\n    b: 1\n', 'same'],
  ['a string', 'a: "x # 1"\n', 'a: "x # 2"\n', 'differs'],
  ['a hash inside a word', "a: don't#1\n", "a: don't#2\n", 'differs'],
  ['a block of text', 'a: |\n  # 1\nb: 1\n', 'a: |\n  # 2\nb: 1\n', 'differs'],
  ['a block of text under an anchor', 'a: &x |\n  # one\nb: 1\n', 'a: &x |\n  # two\nb: 1\n', 'differs'],
  ['a block of text under a tag', 'a: !!str >-\n  # one\nb: 1\n', 'a: !!str >-\n  # two\nb: 1\n', 'differs'],
  ['a block of text under a quoted key', '"a b": |\n  # one\nb: 1\n', '"a b": |\n  # two\nb: 1\n', 'differs'],
  ['a block of text under a key of two words', 'a b: |\n  # one\nb: 1\n', 'a b: |\n  # two\nb: 1\n', 'differs'],
  ['a string in a shell step', 'a:\n  - run: |\n      f "# 1"\n', 'a:\n  - run: |\n      f "# 2"\n', 'differs'],
]);
table('HTML', 'html', [
  ['a reworded comment', '<!-- old -->\n<p>a</p> <!-- b -->\n', '<!-- new\n text -->\n<p>a</p>\n', 'same'],
  ['a comment in an inline script and style', '<style>\n/* old */\na{top:0}\n</style>\n<script>\n// old\nf("x");\n</script>\n', '<style>\n/* new */\na{top:0}\n</style>\n<script>\nf("x");\n</script>\n', 'same'],
  ['text', '<p>a</p><!-- x -->\n', '<p>b</p><!-- x -->\n', 'differs'],
  ['an attribute', '<p title="<!-- 1 -->">a</p>\n', '<p title="<!-- 2 -->">a</p>\n', 'differs'],
  ['a string in an inline script', '<script>\nf("<!-- 1 -->");\n</script>\n', '<script>\nf("<!-- 2 -->");\n</script>\n', 'differs'],
  ['an operator in an inline script', '<script>if (a<b) f()</script>\n', '<script>if (a>b) f()</script>\n', 'differs'],
  ['a value in an inline style', '<style>a{top:0}</style>\n', '<style>a{top:1px}</style>\n', 'differs'],
  ['a blank line in pre', '<pre>a\n\nb</pre>\n', '<pre>a\nb</pre>\n', 'differs'],
  ['text after plaintext', '<plaintext>\n<!-- 1 -->\n', '<plaintext>\n<!-- 2 -->\n', 'differs'],
  ['a script that is data', '<script type="text/plain">\n// 1\n</script>\n', '<script type="text/plain">\n// 2\n</script>\n', 'differs'],
]);
table('SVG', 'svg', [
  ['a reworded comment', '<svg><!-- old --><path d="M0 0"/></svg>\n', '<svg><!-- new --><path d="M0 0"/></svg>\n', 'same'],
  ['a path', '<svg><path d="M0 0"/></svg>\n', '<svg><path d="M0 1"/></svg>\n', 'differs'],
]);
table('go.mod', 'mod', [
  ['a reworded comment', 'module m\n\n// old\ngo 1.27\n', 'module m\n\n// new\ngo 1.27\n', 'same'],
  ['a version', 'require a v1.0.0 // indirect\n', 'require a v1.0.1 // indirect\n', 'differs'],
  ['an indirect mark', 'require a v1.0.0 // indirect\n', 'require a v1.0.0\n', 'differs'],
]);
table('Go assembly', 's', [
  ['a reworded comment', '//go:build amd64\n\n// old\nTEXT a(SB), 0, $0\n\tRET // b\n', '//go:build amd64\n\n// new\nTEXT a(SB), 0, $0\n\tRET\n', 'same'],
  ['an instruction', 'TEXT a(SB), 0, $0\n\tRET\n', 'TEXT a(SB), 0, $0\n\tNOP\n', 'differs'],
  ['a build line', '//go:build amd64\nTEXT a(SB), 0, $0\n', '//go:build arm64\nTEXT a(SB), 0, $0\n', 'differs'],
]);

test('.gitignore: a comment is free, a pattern and a hash inside a pattern are not', () => {
  const dir = repo({ '.gitignore': '# old\ntmp\n', 'a/.gitignore': 'x #1\n' }, { '.gitignore': '# new\ntmp\n', 'a/.gitignore': 'x #2\n' });
  assert.deepEqual(run(dir).red, ['a/.gitignore']);
});

test('nothing changed is green', () => {
  const r = run(repo({ 'a.ts': 'f();\n' }));
  assert.equal(r.code, 0, r.err);
});

test('committed, staged, unstaged and untracked changes all count', () => {
  const dir = repo({ 'a.ts': 'f(1);\n', 'b.ts': 'f(1);\n', 'c.ts': 'f(1);\n' }, { 'a.ts': 'f(2);\n' }, { commit: true });
  put(dir, { 'b.ts': 'f(2);\n' }); git(dir, 'add', 'b.ts');
  put(dir, { 'c.ts': 'f(2);\n', 'd.ts': 'f(2);\n' });
  const r = run(dir);
  assert.deepEqual(r.red, ['a.ts', 'b.ts', 'c.ts', 'd.ts']);
  assert.equal(r.code, 1);
});

// The same faults, each in one place only: a clean worktree must not hide what HEAD or the index holds.
test('a change that only HEAD or only the index holds is red', () => {
  const head = repo({ 'a.ts': 'f(1);\n', 'b.ts': 'f(1);\n' }, { 'a.ts': 'f(2);\n' }, { commit: true });
  put(head, { 'a.ts': 'f(1);\n' });
  assert.deepEqual([run(head).code, run(head).red], [1, ['a.ts']]);
  git(head, 'add', '-A');
  assert.deepEqual(run(head).red, ['a.ts']);
  assert.match(run(head).out, /^DIFFERS a\.ts: in HEAD, /m);
  const index = repo({ 'a.ts': 'f(1);\n', 'c.ts': 'f(1);\n' }, { 'a.ts': 'f(2);\n', 'b.ts': 'f(1);\n', 'c.ts': null });
  git(index, 'add', '-A'); put(index, { 'a.ts': 'f(1);\n', 'b.ts': null, 'c.ts': 'f(1);\n' });
  assert.deepEqual([run(index).code, run(index).red], [1, ['a.ts', 'b.ts', 'c.ts']]);
  assert.match(run(index).out, /^DIFFERS a\.ts: in the index, /m);
  const mode = repo({ 'a.sh': 'a\n' }, {}); fs.chmodSync(path.join(mode, 'a.sh'), 0o755); git(mode, 'add', '-A'); fs.chmodSync(path.join(mode, 'a.sh'), 0o644);
  assert.deepEqual(run(mode).red, ['a.sh']);
});

test('comment changes in HEAD, in the index and in the worktree are green, each file counted once', () => {
  const dir = repo({ 'a.ts': 'f(1); // 0\n' }, { 'a.ts': 'f(1); // 1\n' }, { commit: true });
  put(dir, { 'a.ts': 'f(1); // 2\n' }); git(dir, 'add', '-A'); put(dir, { 'a.ts': 'f(1); // 3\n' });
  const r = run(dir);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /: 1 changed files .*: 1 with only comments changed, 0 documents, 0 differ$/m);
});

test('a change on main after the branch point is not a change of the branch', () => {
  const dir = repo({ 'a.ts': 'f(1);\n', 'b.ts': 'f(1);\n' }, { 'a.ts': 'f(1); // c\n' }, { commit: true });
  git(dir, 'checkout', '-q', 'main'); put(dir, { 'b.ts': 'f(2);\n' }); git(dir, 'commit', '-qam', 'later'); git(dir, 'checkout', '-q', 'work');
  assert.equal(run(dir).code, 0);
});

test('a file that cannot be compared is red: other type, removed, added, renamed, new mode', () => {
  const dir = repo({ 'a.json': '{}\n', 'b.ts': '// c\n', 'd.ts': 'f();\n', 'e.sh': 'a\n' }, { 'a.json': '{ }\n', 'b.ts': null, 'c.ts': '// c\n', 'd.ts': null, 'd2.ts': 'f();\n' });
  fs.chmodSync(path.join(dir, 'e.sh'), 0o755);
  const r = run(dir);
  assert.deepEqual(r.red, ['a.json', 'b.ts', 'c.ts', 'd.ts', 'd2.ts', 'e.sh'], r.out);
});

test('documents are listed, whatever happens to them, and are not red', () => {
  const r = run(repo({ 'docs/a.md': 'a\n', 'docs/b.txt': 'b\n' }, { 'docs/a.md': 'c\n', 'docs/b.txt': null, 'x/c.md': 'd\n' }));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([...r.out.matchAll(/^DOCUMENT (.*)$/gm)].map(m => m[1]), ['changed: docs/a.md', 'removed: docs/b.txt', 'added: x/c.md']);
});

test('a .txt file outside docs is data, and a document with another mode or type is red', () => {
  const dir = repo({ 'x/testdata/log.txt': 'a\n', 'x/main.go.txt': 'a\n', 'gone.txt': 'a\n', 'docs/a.md': 'a\n', 'docs/b.md': 'a\n', 'docs/c.md': 'a\n' }, { 'x/testdata/log.txt': 'b\n', 'x/main.go.txt': 'b\n', 'gone.txt': null, 'docs/a.md': null, 'docs/c.md': 'b\n' });
  fs.symlinkSync('b.md', path.join(dir, 'docs/a.md')); fs.symlinkSync('b.md', path.join(dir, 'docs/new.md')); fs.chmodSync(path.join(dir, 'docs/b.md'), 0o755);
  const want = ['docs/a.md', 'docs/b.md', 'docs/new.md', 'gone.txt', 'x/main.go.txt', 'x/testdata/log.txt'];
  assert.deepEqual(run(dir).red, want);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'work');
  assert.deepEqual(run(dir).red, want);
});

test('a source it cannot read is red, not skipped', () => {
  const dir = repo({ 'a.ts': 'f(`x`); // a\n', 'b.css': 'a{} /* a */\n', 'c.go': 'package p // a\n', 'd.sh': 'a "b" # a\n' }, { 'a.ts': 'f(`x); // b\n', 'b.css': 'a{} /* b\n', 'c.go': 'package p "\n', 'd.sh': 'a "b # b\n' });
  assert.deepEqual(run(dir).red, ['a.ts', 'b.css', 'c.go', 'd.sh']);
  const bin = repo({ 'a.ts': Buffer.from('f("\xff"); // a\n', 'latin1') }, { 'a.ts': Buffer.from('f("\xfe"); // a\n', 'latin1') });
  assert.deepEqual(run(bin).red, ['a.ts']);
});

test('paths narrow the check, and a path that does not exist is an error', () => {
  const dir = repo({ 'x/a.ts': 'f(1);\n', 'y/b.ts': 'f(1);\n', 'z/c.ts': 'f(1);\n' }, { 'x/a.ts': 'f(2);\n', 'y/b.ts': 'f(1); // c\n' });
  assert.equal(run(dir, 'y', 'z/c.ts').code, 0);
  assert.deepEqual(run(dir, 'x').red, ['x/a.ts']);
  assert.equal(run(dir, 'nope.ts').code, 2);
  assert.equal(run(dir, '--base', 'nope').code, 2);
  assert.equal(run(dir, '--nope').code, 2);
});

test('bash gives its own reading of a script, without the comments, and runs nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-bashreads-'));
  try {
    const read = bashReads(`touch ${dir}/ran # note\necho "$(touch ${dir}/ran)" '# kept'\n`);
    assert.match(read, /touch/);
    assert.match(read, /# kept/);
    assert.doesNotMatch(read, /note/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
