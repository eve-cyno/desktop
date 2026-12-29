#!/usr/bin/env node
// Assembles a release folder: node scripts/release-assemble.mjs <x.y.z> <linux-AppImage|-> <windows-installer|-> [--notes <file>] [--out <dir>]
// - Copies the product artifacts into <out>/<version>/ (default release/<version>/, git-ignored) under their published names
//   (EVE-Cyno.AppImage, EVE-Cyno-<version>-setup.exe), hashes the copies and writes latest.json (schema 1) for them. `-` leaves a platform
//   out (its users get a "new version" notice instead of an update).
// - The manifest is parsed back with the app's own parser before it is written: what this writes is what the app accepts.
// - Then it prints the signing command (scripts/release-sign.sh, which asks the signing workflow of eve-cyno/desktop for the signature,
//   whose key waits for a person's approval on GitHub), the verify command and the upload commands in their order, each path relative to
//   the repository root and quoted for the shell. It never signs and never uploads; it reads no credential.
// Refuses (exit 1): a version other than host/package.json's, a test package or a file that is not the named product artifact, an
// existing release folder, one on another drive than this repository (Windows), a minisign secret key in the repository, the release
// folder or this machine's minisign folder. Usage: exit 2.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, PLATFORMS, MANIFEST, SIGNATURE, artifactName, hashFile, loadHost, refuseSecretKeys, relToRoot, shown, shq } from './release-lib.mjs';

const usage = () => {
  console.error('usage: node scripts/release-assemble.mjs <x.y.z> <linux AppImage | -> <windows installer | -> [--notes <file>] [--out <dir>]');
  process.exit(2);
};
const args = process.argv.slice(2);
const pos = [];
const opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--notes' || a === '--out') { if (i + 1 >= args.length || opt[a]) usage(); opt[a] = args[++i]; }
  else if (a.startsWith('--')) usage();
  else pos.push(a);
}
if (pos.length !== 3) usage();
const [version, linuxIn, windowsIn] = pos;
const { manifest: M } = loadHost();
if (!M.isVersion(version)) { console.error(`not a release version: use a strict x.y.z (for example 0.1.0)`); process.exit(2); }

const fail = (msg) => { console.error(`REFUSED: ${msg}`); process.exit(1); };
const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'host', 'package.json'), 'utf8')).version;
if (pkgVersion !== version) fail(`host/package.json says ${pkgVersion}: build and assemble the same version (scripts/release-build.sh ${version})`);

const outRoot = path.resolve(opt['--out'] ?? path.join(ROOT, 'release'));
const dir = path.join(outRoot, version);
const dirRel = relToRoot(dir);
if (dirRel === null) fail(`${shown(dir, outRoot)}: the release folder must be on the drive of this repository (the printed commands name it from the repository root)`);
refuseSecretKeys([dir]);
if (fs.existsSync(dir)) fail(`${shown(dir, outRoot)} exists: remove it to assemble ${version} again (an old signature there would no longer match)`);

// What each platform's product artifact must be: its published name and its first bytes (an AppImage is a type 2 AppImage ELF, the
// installer a PE file). A test package (EVE-Cyno-test.*) or another version's installer is refused by its name.
const magic = {
  'linux-x64': (b) => b.length >= 11 && b.toString('latin1', 0, 4) === '\x7fELF' && b.toString('latin1', 8, 11) === 'AI\x02',
  'win32-x64': (b) => b.length >= 2 && b.toString('latin1', 0, 2) === 'MZ',
};
const inputs = { 'linux-x64': linuxIn, 'win32-x64': windowsIn };
const chosen = M.PLATFORM_KEYS.filter(p => PLATFORMS.includes(p) && inputs[p] !== '-'); // the parser's order
if (chosen.length === 0) fail('no artifact given: name the AppImage, the installer or both');
for (const p of chosen) {
  const src = path.resolve(inputs[p]), want = artifactName(p, version);
  if (path.basename(src) !== want) fail(`the ${p} artifact must be the product's ${want} (got ${path.basename(src)}; test packages are never released)`);
  let st;
  try { st = fs.lstatSync(src); } catch { fail(`${want}: not found`); }
  if (!st.isFile()) fail(`${want}: not a regular file (a link or a folder)`);
  if (st.size < 1 || st.size > M.MAX_FILE_BYTES) fail(`${want}: ${st.size} bytes is outside 1..${M.MAX_FILE_BYTES}`);
  const head = Buffer.alloc(16);
  const fd = fs.openSync(src, 'r');
  try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (!magic[p](head)) fail(`${want}: its content is not ${p === 'linux-x64' ? 'an AppImage' : 'a Windows executable'}`);
}

let notes = `EVE-Cyno ${version}`;
if (opt['--notes']) {
  try { notes = fs.readFileSync(opt['--notes'], 'utf8').replace(/\r\n/g, '\n').trimEnd(); } catch { fail('the notes file cannot be read'); }
}

fs.mkdirSync(dir, { recursive: true });
const files = {};
for (const p of chosen) {
  const name = artifactName(p, version), dest = path.join(dir, name);
  fs.copyFileSync(path.resolve(inputs[p]), dest, fs.constants.COPYFILE_EXCL);
  const { sha256, size } = await hashFile(dest); // the copy is what gets uploaded: its bytes are the ones signed for
  files[p] = { url: `${M.RELEASE_URL_PREFIX}${version}/${name}`, sha256, size };
}
const manifest = {
  schema: 1, channel: 'stable', version, released: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), notes, files,
};
const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
let parsed;
try { parsed = M.parseReleaseManifest(bytes, M.RELEASE_URL_PREFIX); }
catch (e) { fs.rmSync(dir, { recursive: true, force: true }); fail(`the app would not accept this manifest (${e?.message ?? 'bad_manifest'}); nothing was kept`); }
const canon = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
if (JSON.stringify(canon(parsed)) !== JSON.stringify(canon(manifest))) { fs.rmSync(dir, { recursive: true, force: true }); fail('the app reads this manifest differently; nothing was kept'); }
fs.writeFileSync(path.join(dir, MANIFEST), bytes, { flag: 'wx' });

// The printed commands run from the repository root: every path in them is relative to it (never absolute) and one shell word.
const rel = (name) => shq(name ? (dirRel === '.' ? name : `${dirRel}/${name}`) : dirRel);
const verifyScript = 'scripts/release-verify.mjs';
const comment = M.releaseComment('stable', version);
const out = (s = '') => console.log(s);
out(`ASSEMBLED ${version} in ${shown(dir, outRoot)}`);
for (const p of chosen) out(`  ${p}  ${artifactName(p, version)}  ${files[p].size} bytes  sha256 ${files[p].sha256}`);
out(`  ${MANIFEST}  released ${manifest.released}`);
out();
out('Run the commands below from the repository root.');
out();
out('SIGN through the signing workflow (docs/release-checklist.md, step 4): read latest.json first, then');
out(`  scripts/release-sign.sh ${rel(MANIFEST)} release "${comment}"`);
out('It waits for the approval on the phone (4 hours at most). Approve only a request with the version, the first 16 characters of the');
out('SHA-256 and the request id of its APPROVE ON THE PHONE line; reject any other.');
out(`It writes ${SIGNATURE} next to latest.json once the signature verifies (latest.json must not change any more).`);
out();
out('VERIFY before any upload');
out(`  node ${verifyScript} ${rel('')}`);
out();
out('UPLOAD in this order (nothing here uploads; needs `npx wrangler login` and EVECYNO_RELEASE_BUCKET set to the downloads bucket):');
const put = (key, name, type, cache) => out(`  npx wrangler r2 object put "$EVECYNO_RELEASE_BUCKET/${key}" --file=${rel(name)} --content-type=${type}${cache ? ' --cache-control=no-cache' : ''} --remote`);
for (const p of chosen) put(`desktop/${version}/${artifactName(p, version)}`, artifactName(p, version), 'application/octet-stream', false);
put('desktop/stable/latest.json.minisig', SIGNATURE, 'text/plain', true);
put('desktop/stable/latest.json', MANIFEST, 'application/json', true);
out('The files first, the signature next and latest.json last: a reader between two uploads sees a manifest that does not verify (no');
out('notice; the app checks again later), never one that names a file not there yet.');
out();
out('THEN');
out(`  node ${verifyScript} --live ${version}`);
