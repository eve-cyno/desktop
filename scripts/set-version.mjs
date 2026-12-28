#!/usr/bin/env node
// Sets the app version: host/package.json `version`, which names the installer (EVE-Cyno-<version>-setup.exe) and is the app's
// version at run time. The lock's root version follows (as `npm version` writes it), so the lock never disagrees with package.json, and
// so do the bundled plugins' plugin.json versions (multiclient, map, aichat, fitmanager, assets; below). The Mining Ledger and Intel plugins are not among them: their versions are their own (Marketplace releases).
//   node scripts/set-version.mjs <x.y.z>
// A strict x.y.z only (no v prefix, no leading zeros, no pre-release or build part); anything else exits 2 and changes nothing.
// Both files keep npm's own layout (2-space JSON and a final newline); a file in any other layout is refused (exit 1) rather than reformatted.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'host');
const args = process.argv.slice(2);
const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
if (args.length !== 1 || !SEMVER.test(args[0])) {
  console.error('usage: node scripts/set-version.mjs <x.y.z> (for example 0.1.0)');
  process.exit(2);
}
const version = args[0];

const read = name => {
  const file = path.join(host, name);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const json = JSON.parse(text);
  if (JSON.stringify(json, null, 2) + '\n' !== text) { console.error(`set-version: host/${name} is not in npm's layout; not changed`); process.exit(1); }
  return { file, json };
};
const pkg = read('package.json');
if (!pkg) { console.error('set-version: host/package.json is missing'); process.exit(1); }
const lock = read('package-lock.json');
// The bundled multi-client plugin follows the app: plugins/multiclient/plugin.json `version`. That file keeps its own
// layout, so only the value on its one top-level `  "version": "..."` line changes; the result must parse to the same manifest with the
// new version, or nothing is written (exit 1). A tree without the plugin (it may move to its own repo) skips it.
const pluginFile = path.join(host, '..', 'plugins', 'multiclient', 'plugin.json');
const plugins = [];
const bump = (name, pluginFile) => {
  if (!fs.existsSync(pluginFile)) return;
  const text = fs.readFileSync(pluginFile, 'utf8');
  const line = /^( {2}"version": ")([^"\\\n]*)(")/gm;
  const hits = [...text.matchAll(line)];
  const next = hits.length === 1 ? text.replace(line, `$1${version}$3`) : null;
  let same = false;
  try { same = next !== null && JSON.stringify(JSON.parse(next)) === JSON.stringify({ ...JSON.parse(text), version }); } catch { /* not JSON */ }
  if (!same) { console.error(`set-version: plugins/${name}/plugin.json has no single top-level "version" line; not changed`); process.exit(1); }
  plugins.push({ file: pluginFile, text: next, name });
};
bump('multiclient', pluginFile);
// The bundled map plugin follows the app the same way.
bump('map', path.join(host, '..', 'plugins', 'map', 'plugin.json'));
// And the AI chat plugin.
bump('aichat', path.join(host, '..', 'plugins', 'aichat', 'plugin.json'));
// And the Fit manager plugin.
bump('fitmanager', path.join(host, '..', 'plugins', 'fitmanager', 'plugin.json'));
// And the Assets plugin.
bump('assets', path.join(host, '..', 'plugins', 'assets', 'plugin.json'));
// The Assets plugin's version report carries its version as a constant (plugins/assets/src/sync/q20.ts); it follows plugin.json, so it is written here
// (only the value of the one `export const PLUGIN_VERSION = '...'` line changes; no such single line means nothing is written, exit 1).
const q20File = path.join(host, '..', 'plugins', 'assets', 'src', 'sync', 'q20.ts');
if (fs.existsSync(q20File)) {
  const text = fs.readFileSync(q20File, 'utf8');
  const line = /^(export const PLUGIN_VERSION = ')([^'\\\n]*)(')/gm;
  if ([...text.matchAll(line)].length !== 1) { console.error('set-version: plugins/assets/src/sync/q20.ts has no single PLUGIN_VERSION line; not changed'); process.exit(1); }
  plugins.push({ file: q20File, text: text.replace(line, `$1${version}$3`), name: 'assets/src/sync/q20.ts' });
}
const before = pkg.json.version;
pkg.json.version = version;
if (lock) {
  lock.json.version = version;
  if (lock.json.packages?.['']) lock.json.packages[''].version = version;
}
// Each file is written whole to a temp file next to it, then renamed over it; a file that already holds the result is left alone.
for (const f of [pkg, lock].filter(Boolean).map(f => ({ file: f.file, text: JSON.stringify(f.json, null, 2) + '\n' })).concat(plugins)) {
  if (fs.readFileSync(f.file, 'utf8') === f.text) continue;
  const tmp = `${f.file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, f.text);
  fs.renameSync(tmp, f.file);
}
console.log(`version ${before} -> ${version} (host package.json${lock ? ', package-lock.json' : ''}${plugins.map(p => ` and plugins/${p.name}${p.name.includes('/') ? '' : '/plugin.json'}`).join('')})`);
