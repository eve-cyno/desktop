// Node-only self-test of the universe pack build script (host/scripts/build-universe-pack.mjs): node dist/selftest-universe-pack.js
// A fixture SDE is built with node:sqlite in a temp dir; the script runs as a child process. Output carries ids and counts only.
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { selftest } from './selfcheck';

const suite = selftest('universe-pack');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const hostDir = path.resolve(__dirname, '..');
const script = path.join(hostDir, 'scripts', 'build-universe-pack.mjs');
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'universe-pack-'));

const RAW_X2 = -4.314377210785387e16; const RAW_Y2 = 1.7873848444682317e17;
const RAW_X = -1.29064861735e17;
const FIXTURE_EDGES = 6;
const MISSING = 5; // index of the k-space system without position2D

function buildFixture(db: string, build: boolean): void {
  const d = new DatabaseSync(db);
  d.exec(`CREATE TABLE mapRegions (regionID INTEGER PRIMARY KEY, regionName TEXT);
    CREATE TABLE mapConstellations (constellationID INTEGER PRIMARY KEY, regionID INTEGER, constellationName TEXT);
    CREATE TABLE mapSolarSystems (solarSystemID INTEGER PRIMARY KEY, regionID INTEGER, constellationID INTEGER, solarSystemName TEXT, security REAL, x TEXT, y TEXT, z TEXT, position2Dx TEXT, position2Dy TEXT);
    CREATE TABLE mapSolarSystemJumps (fromSolarSystemID INTEGER, toSolarSystemID INTEGER, PRIMARY KEY (fromSolarSystemID, toSolarSystemID));`);
  d.exec(`INSERT INTO mapRegions VALUES (10000001,'Alpha'),(10000002,'Beta'),(12000001,'Wspace');
    INSERT INTO mapConstellations VALUES (20000001,10000001,'C1'),(20000002,10000001,'C2'),(20000003,10000002,'C3'),(21000001,12000001,'CW');`);
  const ins = d.prepare('INSERT INTO mapSolarSystems VALUES (?,?,?,?,?,?,?,?,?,?)');
  const sys: [number, number, number, string][] = [
    [30000001, 10000001, 20000001, 'S1'], [30000002, 10000001, 20000001, 'S2'], [30000003, 10000001, 20000002, 'S3'],
    [30000004, 10000002, 20000003, 'S4'], [30000005, 10000002, 20000003, 'S5'], [30000006, 10000002, 20000003, 'S6'], [30000007, 10000002, 20000003, 'S7'],
  ];
  sys.forEach(([id, r, c, n], i) => {
    const x = i === 0 ? String(RAW_X) : String(i * 1e16);
    ins.run(id, r, c, n, 0.5 - i / 10, x, String(i * 2e16), String(i * -3e16),
      i === MISSING ? '' : (i === 0 ? String(RAW_X2) : String(i * 1e15)), i === MISSING ? '' : (i === 0 ? String(RAW_Y2) : String(i * 2e15)));
  });
  ins.run(31000005, 12000001, 21000001, 'Thera', -0.99, '7.2e18', '1.5e18', '-9.5e18', null, null);
  ins.run(32000001, 12000001, 21000001, 'Other', 0, '1e18', '1e18', '1e18', null, null);
  const jump = d.prepare('INSERT INTO mapSolarSystemJumps VALUES (?,?)');
  // 6 undirected edges, listed in both directions plus a J-space gate.
  const edges: [number, number][] = [[30000001, 30000002], [30000002, 30000003], [30000003, 30000004], [30000004, 30000005], [30000005, 30000006], [30000006, 30000007]];
  for (const [a, b] of edges) { jump.run(a, b); jump.run(b, a); }
  jump.run(30000007, 31000005); jump.run(31000005, 30000007);
  d.close();
  if (build) fs.writeFileSync(db + '.build', '1234567_20261001\n');
}

const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const pairs = (g: number[]): [number, number][] => { const r: [number, number][] = []; for (let i = 0; i < g.length; i += 2) r.push([g[i], g[i + 1]]); return r; };

const db = path.join(tmpRoot, 'sde.sqlite'); buildFixture(db, true);
const out = path.join(tmpRoot, 'out');
const first = run(['--sde', db, '--out', out]);
check('UP-run-ok', first.status === 0, `status ${first.status}`);
const universePath = path.join(out, 'universe.json');
const bytes = fs.existsSync(universePath) ? fs.readFileSync(universePath) : Buffer.alloc(0);
const p = bytes.length ? JSON.parse(bytes.toString('utf8')) : { systems: { id: [], x2: [], y2: [], x: [] }, gates: [] };
const m = fs.existsSync(path.join(out, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) : {};

check('UP-kspace-only', p.systems.id.length === 7 && p.systems.id.every((id: number) => id < 31000000));
check('UP-gates-undirected', pairs(p.gates).every(([a, b]) => a < b) && pairs(p.gates).length === FIXTURE_EDGES); // J-space gate dropped
check('UP-scale', p.systems.x2[0] === Math.round(RAW_X2 / 1e13) && p.systems.y2[0] === Math.round(RAW_Y2 / 1e13));
check('UP-ly', Math.abs(p.systems.x[0] - RAW_X / 9.4607304725808e15) < 0.0005);
check('UP-missing-2d-null', p.systems.x2[MISSING] === null && p.systems.y2[MISSING] === null && /1 without position2D/.test(first.stdout));
check('UP-regions', p.regions.length === 2 && p.constellations.length === 3 && p.constellations.every((c: unknown[]) => c.length === 3));
check('UP-manifest', m.size === bytes.length && m.sha256 === sha256(bytes) && m.version === '1234567_20261001' && m.format === 1 && m.file === 'universe.json' && m.id === 'sde.universe');
check('UP-stdout-line', /^universe-pack: 7 systems, 6 gates, 2 regions, 3 constellations, 1 without position2D, version 1234567_20261001\n$/.test(first.stdout));

const out2 = path.join(tmpRoot, 'out2');
run(['--sde', db, '--out', out2]);
check('UP-deterministic', fs.readFileSync(path.join(out2, 'universe.json')).equals(bytes));

const db2 = path.join(tmpRoot, 'nobuild.sqlite'); buildFixture(db2, false);
const emptyOut = path.join(tmpRoot, 'empty');
const noBuild = run(['--sde', db2, '--out', emptyOut]);
check('UP-no-build-file', noBuild.status === 1 && (!fs.existsSync(emptyOut) || fs.readdirSync(emptyOut).length === 0));

check('UP-check-ok', run(['--check', '--out', out2]).status === 0);
const tam = Buffer.from(bytes); tam[tam.length - 3] ^= 1;
fs.writeFileSync(path.join(out2, 'universe.json'), tam);
check('UP-check-tamper', run(['--check', '--out', out2]).status === 1);

check('UP-committed-current', run(['--check']).status === 0); // host/data/sde.universe
// --check reads two JSON files and must not need node:sqlite (Node 22 before 22.13 has none without a flag): run it where the module does not exist.
const noSql = (args: string[]) => spawnSync(process.execPath, ['--no-experimental-sqlite', script, ...args], { encoding: 'utf8' });
check('UP-check-no-sqlite: --check works without node:sqlite', noSql(['--check', '--out', out]).status === 0 && noSql(['--check']).status === 0 && noSql(['--check', '--out', out2]).stderr.includes('universe-pack:'));   // a good pack, the committed pack, and the tampered pack still gets the check's own message
const noSqlBuild = noSql(['--sde', db, '--out', path.join(tmpRoot, 'out3')]);
check('UP-build-no-sqlite: a build without node:sqlite fails cleanly, no stack trace, nothing written', noSqlBuild.status === 1 && /node:sqlite/.test(noSqlBuild.stderr) && !/\n\s+at /.test(noSqlBuild.stderr) && !fs.existsSync(path.join(tmpRoot, 'out3')), noSqlBuild.stderr.split('\n')[0].slice(0, 120));
check('UP-no-paths', ![first, noBuild].some(r => r.stdout.includes(tmpRoot) || r.stderr.includes(tmpRoot)));

fs.rmSync(tmpRoot, { recursive: true, force: true });
suite.end();
process.exit();
