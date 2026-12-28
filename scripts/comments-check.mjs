#!/usr/bin/env node
// comments-check: proves that a branch changed comments and documents only.
//   node scripts/comments-check.mjs [--base main] [paths...]
// Every file that differs from the base (its merge base with HEAD), or only those under the given paths, is compared with its old version after the comments
// are taken out of both (scripts/lib/comments.mjs). HEAD, the index and the worktree with its untracked files are compared each on its own, so a clean
// worktree hides no commit. Output, one line per file:
//   DIFFERS <path>: <why>     its code changed, or nobody can tell: another file type, a removed, added or renamed file, a new mode, a source it cannot read
//   DOCUMENT <what>: <path>   a .md file, or a .txt file under docs/: its text is never compared. Any other .txt file is data and DIFFERS.
// Exit 0: no DIFFERS line. Exit 1: at least one. Exit 2: wrong arguments, or the check itself failed.
// Comments that a tool reads count as code (//go:, @ts-, eslint, shellcheck, licences and so on: `directive` in the module).
// Known limits: these changes are not seen, and no file here has such a form today. Go: the blank line that makes a `// +build` line count. YAML: a block
// scalar under a key that holds a colon or a quote, or on the `---` line. HTML: spaces beside a comment in <pre>, and text after a nested <pre>.
// CSS: spaces in an unquoted url. PowerShell: arguments after `--%`. A shell script that bash cannot print (extglob, bash before 5.0) is always red.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { analyse, bashReads, closeParser, kindOf, loadParser } from './lib/comments.mjs';

const fail = msg => { console.error(`comments-check: ${msg}`); process.exit(2); };
const args = process.argv.slice(2), paths = [];
let base = 'main';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base' && args[i + 1]) base = args[++i];
  else if (args[i].startsWith('-')) fail(`unknown option ${args[i]}; usage: node scripts/comments-check.mjs [--base main] [paths...]`);
  else paths.push(args[i]);
}
const git = (a, input) => execFileSync('git', ['--literal-pathspecs', ...a], { input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'] });
const list = buf => buf.toString('utf8').split('\0').filter(Boolean);

// decode(buffer) -> the text, or null when the bytes are not UTF-8 (two versions could then read the same)
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const decode = b => { try { return utf8.decode(b); } catch { return null; } };

// readBlobs(ids) -> Map id -> Buffer, through one git process
function readBlobs(ids) {
  const out = new Map();
  if (!ids.length) return out;
  const buf = git(['cat-file', '--batch'], ids.join('\n') + '\n');
  let at = 0;
  for (const id of ids) {
    const eol = buf.indexOf(10, at), [, type, size] = buf.toString('latin1', at, eol).split(' ');
    if (type !== 'blob') throw new Error(`git cat-file: ${buf.toString('latin1', at, eol)}`);
    out.set(id, buf.subarray(eol + 1, eol + 1 + Number(size)));
    at = eol + 2 + Number(size);
  }
  return out;
}

async function main() {
  const top = git(['rev-parse', '--show-toplevel']).toString().trim();
  const named = paths.map(p => path.relative(top, path.resolve(p)).split(path.sep).join('/') || '.');
  process.chdir(top);
  let from;
  try { from = git(['merge-base', base, 'HEAD']).toString().trim(); } catch { fail(`no common commit with '${base}'`); }
  const pick = named.length ? ['--', ...named] : [];
  for (const p of named) {
    if (!fs.existsSync(p) && !list(git(['ls-tree', '-r', '-z', '--name-only', from, '--', p])).length) fail(`no such path: ${p}`);
  }

  // The three states to compare. A record: :<old mode> <new mode> <old id> <new id> <status> \0 <path> \0
  const states = [['', []], ['in the index, ', ['--cached']], ['in HEAD, ', null]], changes = [];
  for (const [state, options] of states) {
    const raw = list(git(['diff', ...options ?? [], '--raw', '--no-renames', '--no-abbrev', '--no-ext-diff', '--ignore-submodules=none', '-z', from, ...options ? [] : ['HEAD'], ...pick]));
    for (let i = 0; i < raw.length; i += 2) {
      const [oldMode, mode, id, newId, status] = raw[i].slice(1).split(' ');
      changes.push({ p: raw[i + 1], state, oldMode, mode, id, newId, status: status[0] });
    }
  }
  for (const p of list(git(['ls-files', '-z', '--others', '--exclude-standard', ...pick]))) {
    if (!changes.some(c => c.p === p && !c.state && c.status !== 'D')) changes.push({ p, state: '', status: 'A', mode: fs.lstatSync(p).isFile() ? fs.statSync(p).mode & 0o111 ? '100755' : '100644' : '120000' });
  }

  // One line per path; the worktree speaks first, then the index, then HEAD.
  const red = new Map(), documents = new Map(), pairs = [];
  const differs = (c, why) => { if (!red.has(c.p)) red.set(c.p, c.state + why); };
  for (const c of changes) {
    const isDoc = /\.md$/i.test(c.p) || /^docs\/.*\.txt$/i.test(c.p), kind = kindOf(c.p);
    const status = { A: 'added', D: 'removed', T: 'its type changed' }[c.status] ?? (c.status === 'M' ? null : `git status ${c.status}`);
    if (status && !(isDoc && 'AD'.includes(c.status))) differs(c, status);
    else if (c.status === 'M' && c.oldMode !== c.mode) differs(c, `its mode changed from ${c.oldMode} to ${c.mode}`);
    else if (isDoc && c.status === 'A' && c.mode !== '100644') differs(c, `added with mode ${c.mode}`);
    else if (isDoc && (c.status !== 'M' || c.mode.startsWith('100'))) { if (!documents.has(c.p)) documents.set(c.p, status ?? 'changed'); }
    else if (!kind || kind === 'doc' || !c.mode.startsWith('100')) differs(c, 'changed, and its type has no comments this check can read');
    else pairs.push(c);
  }

  const blobs = readBlobs([...new Set(pairs.flatMap(c => (c.state ? [c.id, c.newId] : [c.id])))]), files = [], compared = [], seen = new Set();
  for (const c of pairs) {
    const before = decode(blobs.get(c.id)), now = decode(c.state ? blobs.get(c.newId) : fs.readFileSync(c.p));
    if (before === null || now === null) { differs(c, 'not UTF-8'); continue; }
    if (seen.has(`${c.p}\0${now}`)) continue; // the same text as in a state before
    seen.add(`${c.p}\0${now}`);
    compared.push(c); files.push({ path: c.p, text: before }, { path: c.p, text: now });
  }
  await loadParser();
  const read = analyse(files);
  closeParser();
  for (const [k, c] of compared.entries()) {
    const [a, b] = [read[2 * k], read[2 * k + 1]], shell = kindOf(c.p) === 'sh' ? [files[2 * k], files[2 * k + 1]].map(f => bashReads(f.text)) : [];
    if (a.error || b.error) differs(c, `cannot read ${a.error ? 'the old version' : 'it'}: ${a.error ?? b.error}`);
    else if (a.code !== b.code) differs(c, `the code changed${where(a.code, b.code)}`);
    else if (shell.includes(null)) differs(c, 'bash cannot read it, so nobody can tell');
    else if (shell[0] !== shell[1]) differs(c, 'the code changed, as bash reads it');
  }

  const byPath = (x, y) => (x[0] < y[0] ? -1 : 1), all = new Set(changes.map(c => c.p));
  for (const p of red.keys()) documents.delete(p);
  for (const [p, what] of [...documents].sort(byPath)) console.log(`DOCUMENT ${what}: ${p}`);
  for (const [p, why] of [...red].sort(byPath)) console.log(`DIFFERS ${p}: ${why}`);
  console.log(`comments-check: ${all.size} changed files against ${from.slice(0, 9)}: ${all.size - red.size - documents.size} with only comments changed, ${documents.size} documents, ${red.size} differ`);
  process.exitCode = red.size ? 1 : 0;
}

// where(a, b): the first place where two normal forms part, shortened
function where(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const cut = s => JSON.stringify(s.slice(Math.max(0, i - 25), i + 35).replace(/[\x00-\x03]/g, ' '));
  return `: ${cut(a)} is now ${cut(b)}`;
}

main().catch(e => { console.error(e); process.exit(2); });
