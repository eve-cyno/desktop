// plugin-api-pack: @eve-cyno/plugin-api ships built JS. Builds the package, then checks that
//   - `npm pack --dry-run --json` lists exactly dist/index.js, dist/index.d.ts, LICENSE, README.md and package.json,
//   - `require` of the package exits 0 (a plain Node process, no TypeScript loader) and package.json names main,
//   - `tsc -p packages/plugin-api --noEmit` passes (the public types and their surface test).
// Prints PASS or one FAIL line per broken check; exit 1 on any. Uses the local compiler (host/node_modules).
// Node and tsc run without a shell (a path with a space survives on Windows); only npm needs one, as a single command string:
// with `shell: true` Node joins an argument array unquoted (DEP0190). The last check reads this file to keep it so.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = path.join(root, 'packages', 'plugin-api');
const tscJs = path.join(root, 'host', 'node_modules', 'typescript', 'bin', 'tsc');
const fails = [];
// A failed spawn (ENOENT) has no output: the first line of what there is, plus the error code.
const why = r => `${r.error?.code ?? ''} ${((r.stdout ?? '') + (r.stderr ?? '')).trim().split('\n')[0]}`.trim();
// No shell: node and tsc are run as `node <args>`, so no quoting is involved.
const node = (args, cwd) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
const tsc = (args) => node([tscJs, ...args], root);
// The one shell use: npm is npm.cmd on Windows. A single command string, never an argument array.
const npmPack = cwd => spawnSync(`${process.platform === 'win32' ? 'npm.cmd' : 'npm'} pack --dry-run --json`, { cwd, encoding: 'utf8', shell: true });

const build = tsc(['-p', path.join(pkg, 'tsconfig.build.json')]);
if (build.status !== 0) fails.push(`build: tsc -p tsconfig.build.json exit ${build.status} ${why(build)}`);

const pack = npmPack(pkg);
if (pack.status !== 0) fails.push(`pack: npm pack exit ${pack.status} ${why(pack)}`);
else {
  try {
    const got = JSON.parse(pack.stdout)[0].files.map(f => f.path).sort();
    const want = ['LICENSE', 'README.md', 'dist/index.d.ts', 'dist/index.js', 'package.json'];
    if (got.join('|') !== want.join('|')) fails.push(`pack: files are [${got.join(', ')}], want [${want.join(', ')}]`);
  } catch { fails.push('pack: npm pack --json is not JSON'); }
}

// By package name from host/ (the file: link in host/node_modules), so `exports` is what resolves, not a directory lookup.
const req = node(['-e', "if (typeof require('@eve-cyno/plugin-api').getEveCyno !== 'function') process.exit(3)"], path.join(root, 'host'));
if (req.status !== 0) fails.push(`require: exit ${req.status} ${why(req)}`);
// `main` too, for a tool that ignores `exports`.
try {
  const j = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
  if (j.main !== 'dist/index.js') fails.push(`package.json: main is ${JSON.stringify(j.main)}, want "dist/index.js"`);
} catch (e) { fails.push(`package.json: ${e.code ?? 'unreadable'}`); }

const types = tsc(['-p', pkg, '--noEmit']);
if (types.status !== 0) fails.push(`tsc: noEmit exit ${types.status} ${why(types)}`);

// Self-check: a spawn with `shell: true` takes a command string only (no argument array before the options).
const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter(l => !l.trimStart().startsWith('//'));
const code = src.join('\n');
if ((code.match(/shell:\s*true/g) ?? []).length !== 1 || !/spawnSync\(`[^`]*`, \{[^}]*shell:\s*true/.test(code)) fails.push('self-check: the only spawn with a shell must take a command string and no argument array');

if (fails.length) { for (const f of fails) console.log(`FAIL: ${f}`); process.exit(1); }
console.log('PASS');
