#!/usr/bin/env node
// Verifies a release, before and after the upload:
//   node scripts/release-verify.mjs <release folder> [--test-key]   the folder release-assemble.mjs wrote (release/<x.y.z>), signature back
//   node scripts/release-verify.mjs --live <x.y.z> [--test-key]     what https://downloads.eve-cyno.dev/desktop/ serves now (reads only)
// The checks, in the app's own order and with the app's own code (host/dist):
//  1. the minisign signature of latest.json with the RELEASE keys only, never an index key: the product's keys pinned in trustkeys.ts, or
//     with --test-key the committed TEST release key and nothing else;
//  2. the app's manifest parser (schema 1, file URLs under RELEASE_URL_PREFIX);
//  3. the trusted comment `eve-cyno-desktop release stable <version>` of the parsed manifest, and that version is the one asked for;
//  4. per file: the URL is RELEASE_URL_PREFIX + <version>/<published name>, the size and the SHA-256 match (the local copy; with --live the
//     published bytes, streamed and hashed, never saved);
//  5. --live only: latest.json and latest.json.minisig are served with `Cache-Control: no-cache`.
// Every check prints PASS or FAIL naming its file. Exit 0 only when every check passed; 1 when one failed (or a secret key was found);
// 2 for usage. --live writes nothing. EVECYNO_TEST_RELEASE_BASE (an http://127.0.0.1:<port>/desktop/ URL) serves --live from a local test
// server and is accepted only together with --live and --test-key.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PLATFORMS, MANIFEST, SIGNATURE, TEST_RELEASE_PUB, artifactName, fetchCapped, hashFile, loadHost, noCache, refuseSecretKeys } from './release-lib.mjs';

const usage = (why) => {
  if (why) console.error(why);
  console.error('usage: node scripts/release-verify.mjs <release folder> [--test-key]\n       node scripts/release-verify.mjs --live <x.y.z> [--test-key]');
  process.exit(2);
};
const args = process.argv.slice(2);
let testKey = false, live = null, dirArg = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--test-key') { if (testKey) usage(); testKey = true; }
  else if (a === '--live') { if (live !== null || i + 1 >= args.length) usage(); live = args[++i]; }
  else if (a.startsWith('--') || dirArg !== null) usage();
  else dirArg = a;
}
if ((live === null) === (dirArg === null)) usage();
const testBase = process.env.EVECYNO_TEST_RELEASE_BASE;
if (testBase !== undefined && !(live !== null && testKey)) usage('EVECYNO_TEST_RELEASE_BASE works only with --live and --test-key');

const { manifest: M, minisign: S, trustkeys: T } = loadHost();
const version = live ?? path.basename(path.resolve(dirArg));
if (!M.isVersion(version)) usage(live !== null ? 'not a release version: use a strict x.y.z' : 'the release folder is named after its version (release/<x.y.z>)');
if (testBase !== undefined) {
  let u = null;
  try { u = new URL(testBase); } catch { /* checked below */ }
  if (!u || u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || !u.port || u.pathname !== '/desktop/' || u.search || u.hash || u.username || u.password || u.href !== testBase) {
    usage('EVECYNO_TEST_RELEASE_BASE must be http://127.0.0.1:<port>/desktop/');
  }
}
refuseSecretKeys(dirArg !== null ? [path.resolve(dirArg)] : []);

let failed = 0;
const pass = (what) => console.log(`PASS ${what}`);
const bad = (what, why) => { failed++; console.log(`FAIL ${what}: ${why}`); };
const finish = () => {
  console.log(failed ? `VERIFY FAILED ${failed} (${version})` : `VERIFY OK ${version}`);
  process.exit(failed ? 1 : 0);
};

let keys;
if (testKey) {
  keys = [S.parsePublicKey(fs.readFileSync(TEST_RELEASE_PUB, 'utf8'))];
  console.log(`NOTE --test-key: verifying with the committed TEST release key ${keys[0].keyId} only; no product build trusts it`);
} else {
  keys = T.trustedKeys('release', false);
  if (keys.length === 0) { bad('release keys', 'no release key is pinned in this build (PRODUCT_KEYS.release in host/src/trustkeys.ts is empty)'); finish(); }
}

// ---- reading the files: the local release folder, or the published ones -------------------------------------------------------------
const SIG_MAX = M.MAX_MANIFEST_BYTES;
const toServer = (url) => (testBase !== undefined ? testBase + url.slice(M.RELEASE_URL_PREFIX.length) : url);
/** GETs a published file and streams it to `onChunk`; never more than `max` bytes; no redirects. */
const get = (url, max, onChunk, timeoutMs) => fetchCapped(toServer(url), max, onChunk, timeoutMs, 'EVE-Cyno-release-verify');

async function readSmall(name) {
  if (live !== null) {
    const chunks = [];
    const r = await get(`${M.RELEASE_URL_PREFIX}stable/${name}`, name === MANIFEST ? M.MAX_MANIFEST_BYTES : SIG_MAX, c => chunks.push(c), 30_000);
    if (!r.ok) { bad(name, r.why); return null; }
    if (noCache(r.cacheControl)) pass(`${name} is served with Cache-Control: no-cache`);
    else bad(name, `served with Cache-Control "${r.cacheControl}", not no-cache (upload it again with --cache-control=no-cache)`);
    return Buffer.concat(chunks);
  }
  const f = path.join(path.resolve(dirArg), name);
  let st;
  try { st = fs.lstatSync(f); } catch { bad(name, 'missing'); return null; }
  if (!st.isFile()) { bad(name, 'not a regular file'); return null; }
  if (st.size > (name === MANIFEST ? M.MAX_MANIFEST_BYTES : SIG_MAX)) { bad(name, 'too large'); return null; }
  return fs.readFileSync(f);
}

async function fileDigest(name, url, size) {
  if (live !== null) {
    const h = crypto.createHash('sha256');
    const r = await get(url, size, c => h.update(c), 30 * 60_000);
    if (!r.ok) return { why: r.why };
    return { size: r.size, sha256: h.digest('hex') };
  }
  const f = path.join(path.resolve(dirArg), name);
  let st;
  try { st = fs.lstatSync(f); } catch { return { why: 'missing from the release folder' }; }
  if (!st.isFile()) return { why: 'not a regular file' };
  return hashFile(f);
}

// ---- the checks ----------------------------------------------------------------------------------------------------------------------
const json = await readSmall(MANIFEST);
const sig = await readSmall(SIGNATURE);
if (!json || !sig) finish();
const WHY = {
  unknown_key: 'signed with a key that is not a release key here (an index key, the test key or an unknown key)',
  bad_signature: 'the signature does not match latest.json (was it changed after signing?)',
  bad_trusted_comment: 'the trusted comment was changed after signing',
  legacy_algorithm: 'a legacy signature: sign again without -l (minisign signs prehashed by default)',
  malformed: 'not a minisign signature',
};
const v = S.verifyMinisign(json, sig.toString('utf8'), keys);
if (!v.ok) { bad(`signature of ${MANIFEST}`, WHY[v.reason] ?? v.reason); finish(); }
pass(`signature of ${MANIFEST} (release key ${v.keyId})`);
let m;
try { m = M.parseReleaseManifest(json, M.RELEASE_URL_PREFIX); }
catch (e) { bad(MANIFEST, `the app refuses it (${e?.message ?? 'bad_manifest'})`); finish(); }
pass(`${MANIFEST} parses (schema 1)`);
// The comment binds purpose, channel and version to the signature; with the version check it is exactly `releaseComment('stable', version)`.
if (v.trusted === M.releaseComment(m.channel, m.version)) pass(`trusted comment "${v.trusted}"`);
else bad('trusted comment', `"${v.trusted}" does not name this manifest ("${M.releaseComment(m.channel, m.version)}")`);
if (m.version === version) pass(`version ${version}`);
else bad('version', `the manifest is ${m.version}, not ${version}`);

const present = PLATFORMS.filter(p => m.files[p]);
if (present.length === 0) bad('files', 'the manifest names no file');
for (const p of PLATFORMS) {
  const f = m.files[p];
  if (!f) { console.log(`NOTE ${p}: no file in this release (its users get a "new version" notice, not an update)`); continue; }
  const name = artifactName(p, version), url = `${M.RELEASE_URL_PREFIX}${version}/${name}`;
  if (f.url !== url) { bad(`url of ${p}`, `${f.url} is not ${url}`); continue; }
  const d = await fileDigest(name, url, f.size);
  if (d.why) { bad(name, d.why); continue; }
  if (d.size !== f.size) bad(name, `${d.size} bytes; the signed manifest says ${f.size}`);
  else if (d.sha256 !== f.sha256) bad(name, 'its SHA-256 does not match the signed manifest');
  else pass(`${name} (${f.size} bytes, sha256 ${f.sha256})`);
}
finish();
