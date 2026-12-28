// Reads the plugin's marketplace archive and prints its sha256 and size; optionally adds the version block to a Marketplace entry file.
//   node plugins/miningoverlay/scripts/entry.mjs [--src <folder>] [--out <folder>]
//     [--entry <file> --url-prefix <https prefix> --released <YYYY-MM-DD> --changes <text> [--shots <manifest.json>]]
// Defaults: --src dist/<id>/ and --out dist/ (scripts/build.mjs and scripts/archive.mjs write them). The id and version come from the folder's
// plugin.json; the archive is <out>/<id>-<version>.zip. With --entry the version block goes at the top of the file's `versions`: version, released,
// changes, engines (the manifest's eve-cyno-api range) and permissions (copied as they are), url (prefix + archive name), sha256, size. The entry file's type, name and author must agree with plugin.json. A version
// --shots <manifest.json> (with --entry; scripts/market-shots.sh writes it) adds `screenshots` to the version block: each manifest item's path, caption, width, height, size and sha256, the path as `shots/<file>`
// (the files go next to the archive on downloads.eve-cyno.dev). A manifest that is not 1 to 5 items of exactly those fields exits 1. A version
// already in the file, a size over 33554432, a prefix that is not https or a date that is not a day exits 1 and the file stays as it was.
// Output lines name no path.
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_SIZE = 33554432;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
function fail(msg) { console.error(`entry: ${msg}`); process.exit(1); }

const KNOWN = ['--src', '--out', '--entry', '--url-prefix', '--released', '--changes', '--shots'];
const args = process.argv.slice(2), given = {};
for (let i = 0; i < args.length; i += 2) {
  if (!KNOWN.includes(args[i])) fail(`usage: entry.mjs [--src <folder>] [--out <folder>] [--entry <file> --url-prefix <https prefix> --released <YYYY-MM-DD> --changes <text> [--shots <manifest.json>]]`);
  if (i + 1 >= args.length) fail(`${args[i]} needs a value`);
  given[args[i]] = args[i + 1];
}
const adding = ['--entry', '--url-prefix', '--released', '--changes'].filter(k => k in given);
if (adding.length !== 0 && adding.length !== 4) fail('--entry, --url-prefix, --released and --changes go together');
if ('--shots' in given && adding.length === 0) fail('--shots goes with --entry');

const src = given['--src'] ?? join(root, 'dist', JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id);
const out = given['--out'] ?? join(root, 'dist');
let manifest;
try { manifest = JSON.parse(readFileSync(join(src, 'plugin.json'), 'utf8')); } catch { fail('the folder has no readable plugin.json (build first: scripts/build.mjs)'); }
const { id, version } = manifest ?? {};
if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,}$/.test(id) || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) fail('plugin.json has no plain id and x.y.z version');
const engines = manifest.engines?.['eve-cyno-api'];
if (typeof engines !== 'string' || manifest.permissions === null || typeof manifest.permissions !== 'object') fail('plugin.json has no engines range or permissions');

const zipName = `${id}-${version}.zip`;
let bytes;
try { bytes = readFileSync(join(out, zipName)); } catch { fail(`no ${zipName} in the out folder (build first: scripts/archive.mjs)`); }
const sha256 = createHash('sha256').update(bytes).digest('hex'), size = bytes.length;
console.log(`entry: ${zipName}, sha256 ${sha256}, size ${size}`);
if (adding.length === 0) process.exit(0);

if (size < 1 || size > MAX_SIZE) fail(`the archive is ${size} bytes; the limit is ${MAX_SIZE}`);
const prefix = given['--url-prefix'], released = given['--released'], changes = given['--changes'];
if (!/^https:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(prefix)) fail('--url-prefix must be an https URL without a query or fragment');
if (!/^\d{4}-\d{2}-\d{2}$/.test(released) || Number.isNaN(Date.parse(`${released}T00:00:00Z`)) || new Date(`${released}T00:00:00Z`).toISOString().slice(0, 10) !== released) fail('--released must be a day, YYYY-MM-DD');
if (changes.trim() === '') fail('--changes must not be empty');

let screenshots;
if ('--shots' in given) {
  let list;
  try { list = JSON.parse(readFileSync(given['--shots'], 'utf8')); } catch { fail('the shots manifest is missing or is not JSON'); }
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) fail('the shots manifest must list 1 to 5 shots');
  const FIELDS = ['path', 'caption', 'width', 'height', 'size', 'sha256'];
  screenshots = list.map((s, i) => {
    if (s === null || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).sort().join() !== [...FIELDS].sort().join()) fail(`shot ${i + 1} does not have exactly ${FIELDS.join(', ')}`);
    if (typeof s.path !== 'string' || !/^[a-z0-9][a-z0-9-]{0,60}\.(png|webp)$/.test(s.path)) fail(`shot ${i + 1} has a path that is not a plain <name>.png or <name>.webp`);
    if (typeof s.caption !== 'string' || s.caption.length < 1 || s.caption.length > 120) fail(`shot ${i + 1} has a caption that is not 1 to 120 characters`);
    for (const k of ['width', 'height', 'size']) if (!Number.isInteger(s[k]) || s[k] < 1) fail(`shot ${i + 1} has a bad ${k}`);
    if (typeof s.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(s.sha256)) fail(`shot ${i + 1} has a bad sha256`);
    return { path: `shots/${s.path}`, caption: s.caption, width: s.width, height: s.height, size: s.size, sha256: s.sha256 };
  });
}
const file = given['--entry'];
let doc;
try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch { fail('the entry file is missing or is not JSON'); }
if (doc === null || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.versions)) fail('the entry file has no versions list');
if (doc.id !== id) fail('the entry file is for another id');
for (const k of ['type', 'name', 'author']) {
  const want = k === 'type' ? 'plugin' : manifest[k];
  if (want !== undefined && doc[k] !== want) fail(`the entry file's ${k} is missing or disagrees with plugin.json`);
}
if (doc.versions.some(v => v?.version === version)) fail(`version ${version} is already in the entry file`);
doc.versions.unshift({
  version, released, changes, engines, permissions: manifest.permissions,
  url: `${prefix.endsWith('/') ? prefix : `${prefix}/`}${zipName}`, sha256, size,
  ...(screenshots === undefined ? {} : { screenshots }),
});
const tmp = `${file}.tmp-${process.pid}`;
try { writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`); renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); fail(`could not write the entry file (${e?.code ?? 'error'})`); }
console.log(`entry: added ${version} to the entry file`);
