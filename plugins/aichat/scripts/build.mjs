// Builds the plugin: tsc, then the installable folder dist/<plugin id>/ (plugin.json, static/**, the compiled src/**).
//   node plugins/aichat/scripts/build.mjs [--release] [--out <folder>]   (--release: also the archive, see below)
//   --out <folder>: write build/ and dist/ under that folder instead of the plugin root (the tests build into a temp folder and keep build/ intact).
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');

function fail(msg) { console.error(`build: ${msg}`); process.exit(1); }

const outIx = process.argv.indexOf('--out');
if (outIx >= 0 && (outIx + 1 >= process.argv.length || process.argv[outIx + 1].startsWith('--'))) fail('--out needs a folder');
const base = outIx >= 0 ? resolve(process.argv[outIx + 1]) : root;
const buildDir = join(base, 'build'), distDir = join(base, 'dist');

rmSync(buildDir, { recursive: true, force: true });
const r = spawnSync(process.execPath, [tsc, '-p', root, '--outDir', buildDir], { stdio: 'inherit' });
if (r.status !== 0) fail('tsc failed');

// The API types resolve to packages/plugin-api/src, so tsc roots the output at the repo: lift this plugin's part to build/.
const nested = join(buildDir, 'plugins', 'aichat');
for (const d of ['src', 'test']) cpSync(join(nested, d), join(buildDir, d), { recursive: true });
rmSync(join(buildDir, 'plugins'), { recursive: true, force: true });
rmSync(join(buildDir, 'packages'), { recursive: true, force: true });

const id = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id;
const out = join(distDir, id);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'plugin.json'), join(out, 'plugin.json'));
cpSync(join(root, 'static'), out, { recursive: true });
cpSync(join(buildDir, 'src'), out, { recursive: true });
// The shipped copy alone stops throwing on a name no design board draws (src/pages/chatview.ts); build/, which the tests run, keeps the source value.
const flagsFile = join(out, 'buildflags.js');
const strict = readFileSync(flagsFile, 'utf8'), shipped = strict.replace('strictBoards: true', 'strictBoards: false');
if (shipped === strict) fail('buildflags.js has no strictBoards flag to turn off');
writeFileSync(flagsFile, shipped);
console.log(`build: dist/${id}/`); // relative: an output line names no absolute path

// --release (the host's dist:* scripts): also the marketplace archive, dist/<id>-<version>.zip (scripts/archive.mjs).
if (process.argv.includes('--release')) {
  const a = spawnSync(process.execPath, [join(root, 'scripts', 'archive.mjs'), '--src', out, '--out', distDir], { stdio: 'inherit' });
  if (a.status !== 0) fail('archive failed');
}
