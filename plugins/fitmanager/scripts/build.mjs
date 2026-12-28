// Builds the plugin: tsc, then the installable folder dist/<plugin id>/ (plugin.json, static/**, the compiled src/**).
//   node plugins/fitmanager/scripts/build.mjs [--release | --dev] [--out <folder>]
//   The default build (no flag) and --release are the shipped variant: buildflags { standin: false, fakeEngine: false, strictBoards: false }, the repo plugin.json, and a folder
//   without the development-only files (engine/fake.js, engine/faketypes.js, store/idb.js). --release also writes the archive (scripts/archive.mjs).
//   --dev: development build, never shipped: those files stay, the compiled buildflags.js gets { standin: true, fakeEngine: true, strictBoards: true } and the dev-only
//   setting backupReminderDays is merged into dist plugin.json (the repo file never holds it). --release --dev is refused.
//   --out <folder>: write build/ and dist/ under that folder instead of the plugin root (the tests build into a temp folder and keep build/ intact).
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');

function fail(msg) { console.error(`build: ${msg}`); process.exit(1); }

const release = process.argv.includes('--release');
const dev = process.argv.includes('--dev');
if (release && dev) fail('--release and --dev cannot be combined: a development build is never shipped');

const outIx = process.argv.indexOf('--out');
if (outIx >= 0 && (outIx + 1 >= process.argv.length || process.argv[outIx + 1].startsWith('--'))) fail('--out needs a folder');
const base = outIx >= 0 ? resolve(process.argv[outIx + 1]) : root;
const buildDir = join(base, 'build'), distDir = join(base, 'dist');

rmSync(buildDir, { recursive: true, force: true });
const r = spawnSync(process.execPath, [tsc, '-p', root, '--outDir', buildDir], { stdio: 'inherit' });
if (r.status !== 0) fail('tsc failed');

// The API types resolve to packages/plugin-api/src, so tsc roots the output at the repo: lift this plugin's part to build/.
const nested = join(buildDir, 'plugins', 'fitmanager');
for (const d of ['src', 'test']) cpSync(join(nested, d), join(buildDir, d), { recursive: true });
rmSync(join(buildDir, 'plugins'), { recursive: true, force: true });
// The store suites run the store service's engine in memory (packages/store-core, test/fakehoststore.ts), so its compiled copy stays in build/packages; the rest goes.
for (const d of readdirSync(join(buildDir, 'packages'))) if (d !== 'store-core') rmSync(join(buildDir, 'packages', d), { recursive: true, force: true });

const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const id = manifest.id;
const out = join(distDir, id);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'static'), out, { recursive: true });
cpSync(join(buildDir, 'src'), out, { recursive: true });
// The shipped folder holds no development-only file. The code that can load one does so behind a build flag and a dynamic import, with a safe path when the file is absent.
const DEV_ONLY = ['engine/fake.js', 'engine/faketypes.js', 'store/idb.js'];
if (!dev) for (const f of DEV_ONLY) rmSync(join(out, f), { force: true });
// The shipped copy alone stops throwing on a name no design board draws (src/pages/dom.ts); build/, which the tests run, keeps the source value.
if (!dev) {
  const file = join(out, 'buildflags.js');
  const strict = readFileSync(file, 'utf8'), shipped = strict.replace('strictBoards: true', 'strictBoards: false');
  if (shipped === strict) fail('buildflags.js has no strictBoards flag to turn off');
  writeFileSync(file, shipped);
}

if (dev) {
  manifest.contributes.settings.properties.backupReminderDays = {
    type: 'integer', minimum: 0, maximum: 90, 'x-unit': 'days', default: 14,
    title: 'Remind me to back up every', description: 'Development stand-in store only. 0: never remind.',
  };
  const flags = 'export const buildflags = { standin: true, fakeEngine: true, strictBoards: true };\n';
  writeFileSync(join(out, 'buildflags.js'), flags);
  writeFileSync(join(buildDir, 'src', 'buildflags.js'), flags);
}
writeFileSync(join(out, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`build: dist/${id}/${dev ? ' (dev)' : ''}`); // relative: an output line names no absolute path

if (release) {
  const a = spawnSync(process.execPath, [join(root, 'scripts', 'archive.mjs'), '--src', out, '--out', distDir], { stdio: 'inherit' });
  if (a.status !== 0) fail('archive failed');
}
