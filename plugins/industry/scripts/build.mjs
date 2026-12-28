// Builds the plugin: tsc, the solar-systems module from the host's universe pack (scripts/systems-data.mjs), then the installable folder dist/<plugin id>/ (plugin.json, static/**, engine/**, the compiled src/**), and
// build/static/engine/ with the engine files for the tests.
//   node plugins/industry/scripts/build.mjs [--release]   (--release: also the archive, see archive.mjs; it refuses game data older
//   than production's, scripts/game-data.mjs, which asks production)
// Refuses to copy the engine when packages/industry-wasm/dist/MANIFEST.json does not match the files (scripts/engine-copy.mjs).
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyEngine } from './engine-copy.mjs';
import { engineProblems, engineStaleness, pluginTreeDirty } from './release-guard.mjs';
import { systemsModule } from './systems-data.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = join(root, '..', '..', 'packages', 'industry-wasm');
const tsc = join(root, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');

function fail(msg) { console.error(`build: ${msg}`); process.exit(1); }

// --release refuses an engine that is dirty, unverified or stale; a plain build only warns.
const release = process.argv.includes('--release');
const repoRoot = join(root, '..', '..');
if (release) { const dirty = pluginTreeDirty(repoRoot); if (dirty) fail(`--release refused: the plugin tree ${dirty}`); }
{
  let manifest = {};
  try { manifest = JSON.parse(readFileSync(join(pkg, 'dist', 'MANIFEST.json'), 'utf8')); } catch { /* copyEngine names the missing manifest below */ }
  const problems = Object.keys(manifest).length ? engineProblems(manifest, engineStaleness(repoRoot, manifest.sourceCommit)) : [];
  if (problems.length && release) fail(`--release refused: the engine ${problems.join('; ')}`);
  if (problems.length) console.warn(`build: warning: the engine ${problems.join('; ')}`);
}

if (release) {
  const d = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'game-data.mjs'), 'check', 'industry'], { stdio: 'inherit' });
  if (d.status !== 0) fail('--release refused: the bundled game data (scripts/game-data.mjs, above)');
}

rmSync(join(root, 'build'), { recursive: true, force: true });
const r = spawnSync(process.execPath, [tsc, '-p', root], { stdio: 'inherit' });
if (r.status !== 0) fail('tsc failed');

// The API types resolve to packages/plugin-api/src, so tsc roots the output at the repo: lift this plugin's part to build/.
const nested = join(root, 'build', 'plugins', 'industry');
for (const d of ['src', 'test']) cpSync(join(nested, d), join(root, 'build', d), { recursive: true });
rmSync(join(root, 'build', 'plugins'), { recursive: true, force: true });
rmSync(join(root, 'build', 'packages'), { recursive: true, force: true });

// facilities/systems.data.js goes into the build output only (its types: src/facilities/systems.data.d.ts).
try {
  const { securityClass } = await import(pathToFileURL(join(root, 'build', 'src', 'facilities', 'prefill.js')).href);
  writeFileSync(join(root, 'build', 'src', 'facilities', 'systems.data.js'), systemsModule(join(repoRoot, 'host', 'data', 'sde.universe', 'universe.json'), securityClass));
} catch (e) { fail(`the solar-systems module was not generated: ${e?.code ?? e?.message}`); } // a system error's message holds an absolute path, its code does not

try { copyEngine(join(pkg, 'dist'), pkg, join(root, 'build', 'static', 'engine')); } catch (e) { fail(e.message); }

const id = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id;
const out = join(root, 'dist', id);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'plugin.json'), join(out, 'plugin.json'));
cpSync(join(root, 'static'), out, { recursive: true });
cpSync(join(root, 'build', 'static', 'engine'), join(out, 'engine'), { recursive: true });
cpSync(join(root, 'build', 'src'), out, { recursive: true });
console.log(`build: dist/${id}/`); // relative: an output line names no absolute path

if (release) {
  const a = spawnSync(process.execPath, [join(root, 'scripts', 'archive.mjs')], { stdio: 'inherit' });
  if (a.status !== 0) fail('archive failed');
}
