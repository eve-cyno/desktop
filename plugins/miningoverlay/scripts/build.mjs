// Builds the plugin: tsc, then the installable folder dist/<plugin id>/ (plugin.json, static/**, the compiled src/**).
//   node plugins/miningoverlay/scripts/build.mjs [--release]   (--release: also the archive, see below)
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');

function fail(msg) { console.error(`build: ${msg}`); process.exit(1); }

rmSync(join(root, 'build'), { recursive: true, force: true });

// Plugin pages run under script-src 'self' (no import map, no import of a sibling package), so the build vendors three files of
// packages/gamelog-state/src into src/vendor/gamelog-state/ (git-ignored; test/vendor.test.ts pins them byte-equal): the mining tracker,
// the lag tracker and the event types. Nothing else of the package ships. Fresh copy every build, no stale file survives.
const VENDORED = ['mining.ts', 'time.ts', 'types.ts'];
const pkgSrc = join(root, '..', '..', 'packages', 'gamelog-state', 'src');
const vendor = join(root, 'src', 'vendor', 'gamelog-state');
rmSync(vendor, { recursive: true, force: true });
mkdirSync(vendor, { recursive: true });
for (const f of VENDORED) copyFileSync(join(pkgSrc, f), join(vendor, f));

// tsconfig.json sets removeComments: the shipped JavaScript carries no source comment (the vendored comments name package test files).
const r = spawnSync(process.execPath, [tsc, '-p', root], { stdio: 'inherit' });
if (r.status !== 0) fail('tsc failed');

// The API types resolve to packages/plugin-api/src, so tsc roots the output at the repo: lift this plugin's part to build/.
const nested = join(root, 'build', 'plugins', 'miningoverlay');
for (const d of ['src', 'test']) cpSync(join(nested, d), join(root, 'build', d), { recursive: true });
rmSync(join(root, 'build', 'plugins'), { recursive: true, force: true });
rmSync(join(root, 'build', 'packages'), { recursive: true, force: true });

// The installable folder: plugin.json, static/** and the compiled src/**. design/ and test/ never ship.
const id = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id;
const out = join(root, 'dist', id);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'plugin.json'), join(out, 'plugin.json'));
cpSync(join(root, 'static'), out, { recursive: true });
cpSync(join(root, 'build', 'src'), out, { recursive: true });
console.log(`build: dist/${id}/`); // relative: an output line names no absolute path

// --release: also the marketplace archive, dist/<id>-<version>.zip (scripts/archive.mjs).
if (process.argv.includes('--release')) {
  const a = spawnSync(process.execPath, [join(root, 'scripts', 'archive.mjs')], { stdio: 'inherit' });
  if (a.status !== 0) fail('archive failed');
}
