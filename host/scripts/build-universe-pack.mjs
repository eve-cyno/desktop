// Builds the bundled universe data pack (host/data/sde.universe) from an SDE sqlite file.
//   node host/scripts/build-universe-pack.mjs --sde <sde.sqlite> [--out <dir>]   write universe.json and manifest.json
//   node host/scripts/build-universe-pack.mjs --check [--out <dir>]               verify the pack in <dir> is internally consistent
// The version is the SDE build id, read from "<sde>.build" (one line, ^\d+_\d{8}$). The output is deterministic: no time, fixed key order.
// Any failure exits 1 and writes nothing. Messages carry ids and counts, never a path.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(HERE, '..', 'data', 'sde.universe');
const LY = 9.4607304725808e15;
const MAX_SYSTEM = 31000000;
const MAX_REGION = 11000000;
const ID = 'sde.universe';

class Fail extends Error {}
const fail = (msg) => { throw new Fail(msg); };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

function parseArgs(argv) {
  const a = { sde: null, out: DEFAULT_OUT, check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') a.check = true;
    else if (argv[i] === '--sde' && i + 1 < argv.length) a.sde = resolve(argv[++i]);
    else if (argv[i] === '--out' && i + 1 < argv.length) a.out = resolve(argv[++i]);
    else fail('usage: build-universe-pack.mjs --sde <sde.sqlite> [--out <dir>] | --check [--out <dir>]');
  }
  if (!a.check && !a.sde) fail('usage: build-universe-pack.mjs --sde <sde.sqlite> [--out <dir>] | --check [--out <dir>]');
  return a;
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

function readVersion(sde) {
  let text;
  try { text = readFileSync(`${sde}.build`, 'utf8'); } catch { fail('no build file next to the SDE'); }
  const line = text.replace(/\r?\n$/, '');
  if (!/^\d+_\d{8}$/.test(line)) fail('build file is not one line of the form <number>_<yyyymmdd>');
  return line;
}

async function build(sde) {
  const version = readVersion(sde);
  // Only a build reads the SDE: node:sqlite is loaded here, so --check works on a Node without it (22 before 22.13).
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { fail('building the pack needs node:sqlite (Node 22.13 or newer)'); }
  let db;
  try { db = new DatabaseSync(sde, { readOnly: true }); } catch { fail('cannot open the SDE'); }
  try {
    const regions = db.prepare('SELECT regionID, regionName FROM mapRegions WHERE regionID < ? ORDER BY regionID').all(MAX_REGION)
      .map((r) => [Number(r.regionID), String(r.regionName)]);
    const regionIds = new Set(regions.map((r) => r[0]));
    const constellations = db.prepare('SELECT constellationID, constellationName, regionID FROM mapConstellations ORDER BY constellationID').all()
      .filter((c) => regionIds.has(Number(c.regionID)))
      .map((c) => [Number(c.constellationID), String(c.constellationName), Number(c.regionID)]);
    const rows = db.prepare('SELECT solarSystemID, solarSystemName, regionID, constellationID, security, x, y, z, position2Dx, position2Dy FROM mapSolarSystems WHERE solarSystemID < ? ORDER BY solarSystemID').all(MAX_SYSTEM);
    const sys = { id: [], name: [], region: [], constellation: [], security: [], x2: [], y2: [], x: [], y: [], z: [] };
    let missing2d = 0;
    for (const r of rows) {
      const x = num(r.x); const y = num(r.y); const z = num(r.z);
      const sec = num(r.security);
      if (x === null || y === null || z === null || sec === null) fail(`system ${r.solarSystemID} lacks a 3D position or security`);
      const px = num(r.position2Dx); const py = num(r.position2Dy);
      sys.id.push(Number(r.solarSystemID)); sys.name.push(String(r.solarSystemName));
      sys.region.push(Number(r.regionID)); sys.constellation.push(Number(r.constellationID)); sys.security.push(sec);
      if (px === null || py === null) { sys.x2.push(null); sys.y2.push(null); missing2d++; }
      else { sys.x2.push(Math.round(px / 1e13)); sys.y2.push(Math.round(py / 1e13)); }
      sys.x.push(Number((x / LY).toFixed(3))); sys.y.push(Number((y / LY).toFixed(3))); sys.z.push(Number((z / LY).toFixed(3)));
    }
    const index = new Map(sys.id.map((id, i) => [id, i]));
    const seen = new Set(); const edges = [];
    for (const j of db.prepare('SELECT fromSolarSystemID AS a, toSolarSystemID AS b FROM mapSolarSystemJumps').all()) {
      const ia = index.get(Number(j.a)); const ib = index.get(Number(j.b));
      if (ia === undefined || ib === undefined || ia === ib) continue;
      const lo = Math.min(ia, ib); const hi = Math.max(ia, ib);
      const key = lo * 1048576 + hi;
      if (seen.has(key)) continue;
      seen.add(key); edges.push([lo, hi]);
    }
    edges.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const pack = { format: 1, id: ID, version, regions, constellations, systems: sys, gates: edges.flat() };
    const bytes = Buffer.from(JSON.stringify(pack) + '\n', 'utf8');
    const manifest = { id: ID, format: 1, version, file: 'universe.json', size: bytes.length, sha256: sha256(bytes) };
    const line = `universe-pack: ${sys.id.length} systems, ${edges.length} gates, ${regions.length} regions, ${constellations.length} constellations, ${missing2d} without position2D, version ${version}`;
    return { bytes, manifestBytes: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'), line };
  } catch (e) {
    if (e instanceof Fail) throw e;
    fail('the SDE does not have the expected tables and columns');
  } finally {
    db.close();
  }
}

function writePack(out, bytes, manifestBytes) {
  mkdirSync(out, { recursive: true });
  const tmpU = join(out, 'universe.json.tmp'); const tmpM = join(out, 'manifest.json.tmp');
  try {
    writeFileSync(tmpU, bytes); writeFileSync(tmpM, manifestBytes);
    renameSync(tmpU, join(out, 'universe.json')); renameSync(tmpM, join(out, 'manifest.json'));
  } finally {
    rmSync(tmpU, { force: true }); rmSync(tmpM, { force: true });
  }
}

function check(out) {
  const uPath = join(out, 'universe.json'); const mPath = join(out, 'manifest.json');
  if (!existsSync(uPath) || !existsSync(mPath)) fail('pack files are missing');
  const bytes = readFileSync(uPath);
  let m; let p;
  try { m = JSON.parse(readFileSync(mPath, 'utf8')); } catch { fail('manifest is not JSON'); }
  try { p = JSON.parse(bytes.toString('utf8')); } catch { fail('universe.json is not JSON'); }
  if (m.id !== ID || m.format !== 1 || m.file !== 'universe.json') fail('manifest id, format or file is wrong');
  if (m.size !== bytes.length) fail('size does not match the manifest');
  if (m.sha256 !== sha256(bytes)) fail('sha256 does not match the manifest');
  if (p.format !== 1 || p.id !== ID || p.version !== m.version || !/^\d+_\d{8}$/.test(m.version)) fail('pack header does not match the manifest');
  const n = p.systems?.id?.length;
  if (!Number.isInteger(n) || n === 0) fail('pack has no systems');
  for (const k of ['name', 'region', 'constellation', 'security', 'x2', 'y2', 'x', 'y', 'z']) if (p.systems[k]?.length !== n) fail(`column ${k} has the wrong length`);
  if (!Array.isArray(p.gates) || p.gates.length % 2) fail('gates are not index pairs');
  return `universe-pack: ok, ${n} systems, ${p.gates.length / 2} gates, version ${m.version}`;
}

try {
  const a = parseArgs(process.argv.slice(2));
  if (a.check) {
    console.log(check(a.out));
  } else {
    const r = await build(a.sde);
    writePack(a.out, r.bytes, r.manifestBytes);
    console.log(r.line);
  }
} catch (e) {
  console.error(`universe-pack: ${e instanceof Fail ? e.message : 'unexpected failure'}`);
  process.exit(1);
}
