// Writes the plugin's marketplace archive: <out>/<id>-<version>.zip of the installable folder, plugin.json at the archive root.
//   node plugins/miningoverlay/scripts/archive.mjs [--src <folder>] [--out <folder>]
// Defaults: --src dist/<id>/ (scripts/build.mjs writes it), --out dist/. The id and version come from the folder's own plugin.json.
// Stored entries in name order with a fixed time (zip.mjs), so the same files give the same archive. A folder that would not make a plain
// archive (no plugin.json, a link or anything but files and folders, an empty folder, an unsafe name, more than 2000 files) exits 1 and
// writes nothing. Output lines name no path.
import { lstatSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_ENTRIES, nameProblem, zipStored } from './zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
function fail(msg) { console.error(`archive: ${msg}`); process.exit(1); }

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); if (i < 0) return undefined; if (i + 1 >= args.length) fail(`${name} needs a folder`); return args[i + 1]; };
for (let i = 0; i < args.length; i += 2) if (args[i] !== '--src' && args[i] !== '--out') fail('usage: archive.mjs [--src <folder>] [--out <folder>]');

let src = opt('--src');
if (src === undefined) src = join(root, 'dist', JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')).id);
const out = opt('--out') ?? join(root, 'dist');

let manifest;
try { manifest = JSON.parse(readFileSync(join(src, 'plugin.json'), 'utf8')); } catch { fail('the folder has no readable plugin.json (build first: scripts/build.mjs)'); }
const { id, version } = manifest ?? {};
if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,}$/.test(id) || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) fail('plugin.json has no plain id and x.y.z version');

// Every regular file under src, by its archive name ('/'-separated). lstat: a link is refused, never followed.
const names = [];
const walk = (dir, pre) => {
  const list = readdirSync(dir);
  if (list.length === 0 && pre !== '') fail('an empty folder cannot be kept in the archive');
  for (const e of list) {
    const p = join(dir, e), st = lstatSync(p), name = pre + e;
    if (st.isSymbolicLink()) fail('a link in the folder');
    if (st.isDirectory()) { walk(p, `${name}/`); continue; }
    if (!st.isFile()) fail('something other than a file or a folder in the folder');
    const problem = nameProblem(name);
    if (problem !== null) fail(`a file name that is not plain (${problem})`);
    names.push(name);
    if (names.length > MAX_ENTRIES) fail(`more than ${MAX_ENTRIES} files`);
  }
};
walk(src, '');
names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // code unit order (ASCII): the same on every machine

let bytes;
try { bytes = zipStored(names.map(name => ({ name, data: readFileSync(join(src, ...name.split('/'))) }))); } catch (e) { fail(String(e?.message ?? 'zip failed').replace(/^zip: /, '')); }
const file = `${id}-${version}.zip`, target = join(out, file), tmp = `${target}.tmp-${process.pid}`;
try { writeFileSync(tmp, bytes); renameSync(tmp, target); } catch (e) { rmSync(tmp, { force: true }); fail(`could not write the archive (${e?.code ?? 'error'})`); }
console.log(`archive: ${file}, ${names.length} files, ${bytes.length} bytes`);
