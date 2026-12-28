// Builds the plugin: tsc, then the installable folder dist/<plugin id>/ (plugin.json, static/**, the compiled src/**).
//   node plugins/assets/scripts/build.mjs [--release]   (--release: the shipped variant, see below)
// The folder is the same with or without --release: the runtime only (plugin.json, main.html, style.css, the compiled src). Tests (build/test), the fakes (test/fakes),
// design/ and the test-only packages never reach it. --release (run by the host's dist:* scripts after the other plugins and just before electron-builder, PK-builtin-assets) also checks that (no test, fake, design or source file, no .html but main.html; main.html and worker/worker.js present, scripts/release-files.mjs) and writes the archive.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseProblems } from './release-files.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, '..', '..', 'host', 'node_modules', 'typescript', 'bin', 'tsc');

function fail(msg) { console.error(`build: ${msg}`); process.exit(1); }

rmSync(join(root, 'build'), { recursive: true, force: true });
const r = spawnSync(process.execPath, [tsc, '-p', root], { stdio: 'inherit' });
if (r.status !== 0) fail('tsc failed');

// The API types resolve to packages/plugin-api/src, so tsc roots the output at the repo: lift this plugin's part to build/.
const nested = join(root, 'build', 'plugins', 'assets');
for (const d of ['src', 'test']) cpSync(join(nested, d), join(root, 'build', d), { recursive: true });
// The tests run the real store engine (packages/store-core) as `@eve-cyno/store-core/*`: a package folder in build/node_modules (tests only, never in dist/).
cpSync(join(root, 'build', 'packages', 'store-core', 'src'), join(root, 'build', 'node_modules', '@eve-cyno', 'store-core'), { recursive: true });
// The host's own call limiter (host/src/tokenbucket.ts, pure) as `@eve-cyno/host/tokenbucket.js`: the rate-limit model of test/fakes/ratelimit.ts (tests only).
cpSync(join(root, 'build', 'host', 'src', 'tokenbucket.js'), join(root, 'build', 'node_modules', '@eve-cyno', 'host', 'tokenbucket.js'));
// The host's real item-picture fetcher (host/src/typeicons.ts with atomicfile and errors) as `@eve-cyno/host/typeicons.js`: the loader tests drive the real TypeIcons class (its bucket, its disk cache,
// its failure memory) with a fake network and clock. The host's relative imports have no extension (it builds to CommonJS): they get `.js` here (tests only, never in dist/).
{
  const to = join(root, 'build', 'node_modules', '@eve-cyno', 'host');
  for (const f of ['typeicons', 'atomicfile', 'errors']) {
    const js = readFileSync(join(root, 'build', 'host', 'src', `${f}.js`), 'utf8').replace(/from '(\.\/[a-z]+)'/g, "from '$1.js'");
    writeFileSync(join(to, `${f}.js`), js);
  }
}
rmSync(join(root, 'build', 'plugins'), { recursive: true, force: true });
rmSync(join(root, 'build', 'packages'), { recursive: true, force: true });
rmSync(join(root, 'build', 'host'), { recursive: true, force: true });

const id = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id;
const out = join(root, 'dist', id);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'plugin.json'), join(out, 'plugin.json'));
cpSync(join(root, 'static'), out, { recursive: true });
cpSync(join(root, 'build', 'src'), out, { recursive: true });
console.log(`build: dist/${id}/`); // relative: an output line names no absolute path

// --release (the host's dist:* scripts): also the marketplace archive, dist/<id>-<version>.zip (scripts/archive.mjs).
if (process.argv.includes('--release')) {
  const files = [];
  const walk = (dir, pre) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p, `${pre}${n}/`); else files.push(`${pre}${n}`); } };
  walk(out, '');
  const problems = releaseProblems(files);
  if (problems.length > 0) fail(`the release folder is not right: ${problems.slice(0, 5).join(', ')}`);
  const a = spawnSync(process.execPath, [join(root, 'scripts', 'archive.mjs')], { stdio: 'inherit' });
  if (a.status !== 0) fail('archive failed');
}
