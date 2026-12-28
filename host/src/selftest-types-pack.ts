// Node-only self-test of the types pack build script (host/scripts/build-types-pack.mjs) and of the pack's allowlist: node dist/selftest-types-pack.js
// A fixture SDE is built with node:sqlite in a temp dir; the script runs as a child process. Output carries ids and counts only.
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DATA_ALLOWLIST, PACK_IDS, allowedPacks } from './dataallow';
import { MAX_PACK_BYTES } from './datapacks';
import { selftest } from './selfcheck';

const suite = selftest('types-pack');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};
const hostDir = path.resolve(__dirname, '..');
const script = path.join(hostDir, 'scripts', 'build-types-pack.mjs');
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'types-pack-'));

function buildFixture(db: string, build: boolean): void {
  const d = new DatabaseSync(db);
  d.exec(`CREATE TABLE invCategories (categoryID INTEGER PRIMARY KEY, categoryName TEXT, published INTEGER, iconID TEXT);
    CREATE TABLE invGroups (groupID INTEGER PRIMARY KEY, categoryID INTEGER, groupName TEXT, published INTEGER);
    CREATE TABLE invTypes (typeID INTEGER PRIMARY KEY, groupID INTEGER, typeName TEXT, published INTEGER, volume REAL, capacity REAL, marketGroupID TEXT, packagedVolume TEXT, isRepackable TEXT, portionSize TEXT);
    CREATE TABLE staStations (stationID INTEGER PRIMARY KEY, solarSystemID INTEGER, stationName TEXT);
    CREATE TABLE invTypeMaterials (typeID INTEGER, materialTypeID INTEGER, quantity INTEGER, PRIMARY KEY (typeID, materialTypeID));
    CREATE TABLE industryActivityProducts (blueprint_typeID TEXT, activityID TEXT, product_typeID TEXT, quantity TEXT);`);
  d.exec(`INSERT INTO invCategories VALUES (2,'Celestial',1,''),(6,'Ship',1,''),(22,'Deployable',1,''),(23,'Starbase',1,''),(4,'Material',1,'');
    INSERT INTO invGroups VALUES (12,2,'Cargo Container',1),(186,2,'Wreck',0),(836,2,'Station Improvement Platform',1),(1246,22,'Mobile Depot',1),
      (25,6,'Frigate',1),(365,23,'Control Tower',1),(18,4,'Mineral',1),(1250,22,'Mobile Tractor Unit',1);
    INSERT INTO invTypes VALUES
      (33,12,'Cargo Container',1,1000.0,780.0,'1651','100.0','1','1'),
      (3296,186,'Wreck',1,10.0,500.0,NULL,NULL,NULL,NULL),
      (3297,836,'Platform',1,10.0,7500000.0,NULL,NULL,'','1'),
      (33474,1246,'Mobile Depot',1,50.0,4000.0,'404','50.0','1','1'),
      (587,25,'Rifter',1,27289.0,130.0,'61','2500.0','1','5'),
      (16690,365,'Control Tower',1,100000.0,140000.0,'478','0','1','1'),
      (34,18,'Tritanium',1,0.01,0.0,'1857',NULL,NULL,'100'),
      (35,18,'Pyerite',0,0.01,0.0,'1857',NULL,NULL,'100'),
      (33475,1250,'Tractor (no capacity)',1,10.0,0.0,NULL,'10.0','1','0');
    INSERT INTO invTypeMaterials VALUES (587,35,200),(587,34,1000),(34,35,3),(35,34,5),(16690,34,7);
    INSERT INTO staStations VALUES (60000004,30002780,'Muvolailen 10 - Moon 3'),(60000001,30002781,'Aaa 1');`);
  // Blueprint 1000: two manufacturing products (lowest product id wins); 1001: quantity 0 reads 1; 1002: NULL quantity reads 1; 1003: 5 per run;
  // 1004 has only a copying row (activity 5) and is not a manufacturing blueprint.
  d.exec(`INSERT INTO industryActivityProducts VALUES ('1000','1','587','1'),('1000','1','34','9'),('1001','1','33','0'),('1002','1','33474',NULL),
    ('1003','1','16690','5'),('1004','5','587','1'),('1003','3','587','2');`);
  d.close();
  if (build) fs.writeFileSync(db + '.build', '1234567_20261001\n');
}

const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const db = path.join(tmpRoot, 'sde.sqlite'); buildFixture(db, true);
const out = path.join(tmpRoot, 'out');
const first = run(['--sde', db, '--out', out]);
check('TP-run-ok', first.status === 0, `status ${first.status} ${first.stderr}`);
const file = path.join(out, 'types.json');
const bytes = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0);
const p = bytes.length ? JSON.parse(bytes.toString('utf8')) : { categories: [], groups: { id: [] }, containerGroups: [], types: { id: [] }, stations: { id: [] }, manufacturing: { blueprint: [] }, materials: { type: [] }, portion: { type: [] } };
const m = fs.existsSync(path.join(out, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) : {};

check('TP-published-only', p.types.id.join() === '33,34,587,3296,3297,16690,33474,33475', p.types.id.join());
check('TP-sorted', p.groups.id.join() === '12,18,25,186,365,836,1246,1250' && p.stations.id.join() === '60000001,60000004' && p.categories.map((c: unknown[]) => c[0]).join() === '2,4,6,22,23');
check('TP-columns', ['name', 'group', 'volume', 'packaged', 'market'].every(k => p.types[k]?.length === p.types.id.length) && ['name', 'category'].every(k => p.groups[k]?.length === p.groups.id.length) && ['name', 'system'].every(k => p.stations[k]?.length === p.stations.id.length));
const ti = (id: number) => p.types.id.indexOf(id);
check('TP-null-empty', p.types.packaged[ti(34)] === null && p.types.market[ti(3296)] === null && p.types.packaged[ti(587)] === 2500 && p.types.market[ti(587)] === 61 && p.types.volume[ti(33)] === 1000);
check('TP-container-rule', p.containerGroups.join() === '12,365,1246', p.containerGroups.join()); // Celestial/Deployable/Starbase with a published repackable type that has capacity
check('TP-container-starbase', p.containerGroups.includes(365), 'a starbase group with a repackable capacity type is marked');
check('TP-container-excludes', !p.containerGroups.includes(186) && !p.containerGroups.includes(836) && !p.containerGroups.includes(25) && !p.containerGroups.includes(1250));
check('TP-manufacturing', JSON.stringify(p.manufacturing) === JSON.stringify({ blueprint: [1000, 1001, 1002, 1003], product: [34, 33, 33474, 16690], quantity: [9, 1, 1, 5] }), JSON.stringify(p.manufacturing));
// Reprocessing keys: rows of published types only (the unpublished Pyerite 35 is out), ordered by type then material; portion only above 1 (a size of 1, 0 or NULL is out).
check('TP-materials', JSON.stringify(p.materials) === JSON.stringify({ type: [34, 587, 587, 16690], material: [35, 34, 35, 34], quantity: [3, 1000, 200, 7] }), JSON.stringify(p.materials));
check('TP-portion', JSON.stringify(p.portion) === JSON.stringify({ type: [34, 587], size: [100, 5] }), JSON.stringify(p.portion));
check('TP-key-order', Object.keys(p).join() === 'format,id,version,categories,groups,containerGroups,types,stations,manufacturing,materials,portion,unpublished' && p.unpublished.length === 0);
check('TP-manifest', m.size === bytes.length && m.sha256 === sha256(bytes) && m.version === '1234567_20261001' && m.format === 1 && m.file === 'types.json' && m.id === 'sde.types');
check('TP-size-cap', bytes.length > 0 && bytes.length < MAX_PACK_BYTES);
check('TP-stdout-line', /^types-pack: 8 types, 8 groups, 5 categories, 2 stations, 3 container groups, 4 manufacturing blueprints, 4 material rows, 2 portion sizes, 0 unpublished, version 1234567_20261001\n$/.test(first.stdout), first.stdout);

const out2 = path.join(tmpRoot, 'out2');
run(['--sde', db, '--out', out2]);
check('TP-deterministic', fs.existsSync(path.join(out2, 'types.json')) && fs.readFileSync(path.join(out2, 'types.json')).equals(bytes));

const db2 = path.join(tmpRoot, 'nobuild.sqlite'); buildFixture(db2, false);
const emptyOut = path.join(tmpRoot, 'empty');
const noBuild = run(['--sde', db2, '--out', emptyOut]);
check('TP-no-build-file', noBuild.status === 1 && (!fs.existsSync(emptyOut) || fs.readdirSync(emptyOut).length === 0));

check('TP-check-ok', run(['--check', '--out', out2]).status === 0);
const tam = Buffer.from(bytes); tam[tam.length - 3] ^= 1;
fs.writeFileSync(path.join(out2, 'types.json'), tam);
check('TP-check-tamper', run(['--check', '--out', out2]).status === 1);
const extraKey = path.join(tmpRoot, 'extra'); fs.mkdirSync(extraKey);
{ const q = JSON.parse(bytes.toString('utf8')); q.types.description = []; const b = Buffer.from(JSON.stringify(q) + '\n');
  fs.writeFileSync(path.join(extraKey, 'types.json'), b); fs.writeFileSync(path.join(extraKey, 'manifest.json'), JSON.stringify({ ...m, size: b.length, sha256: sha256(b) })); }
check('TP-check-extra-key', run(['--check', '--out', extraKey]).status === 1);
const badMfg = path.join(tmpRoot, 'badmfg'); fs.mkdirSync(badMfg);
{ const q = JSON.parse(bytes.toString('utf8')); q.manufacturing.quantity.pop(); const b = Buffer.from(JSON.stringify(q) + '\n');
  fs.writeFileSync(path.join(badMfg, 'types.json'), b); fs.writeFileSync(path.join(badMfg, 'manifest.json'), JSON.stringify({ ...m, size: b.length, sha256: sha256(b) })); }
check('TP-check-manufacturing-columns', run(['--check', '--out', badMfg]).status === 1);
// The other --check rules of `manufacturing` (quantity of at least 1, a non-empty list, blueprints ascending)
const mfgCase = (name: string, edit: (q: any) => void): void => {
  const dir = path.join(tmpRoot, name); fs.mkdirSync(dir);
  const q = JSON.parse(bytes.toString('utf8')); edit(q); const b = Buffer.from(JSON.stringify(q) + '\n');
  fs.writeFileSync(path.join(dir, 'types.json'), b); fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...m, size: b.length, sha256: sha256(b) }));
  check(`TP-check-manufacturing-${name}`, run(['--check', '--out', dir]).status === 1);
};
mfgCase('qty0', (q) => { q.manufacturing.quantity[0] = 0; });
mfgCase('empty', (q) => { q.manufacturing = { blueprint: [], product: [], quantity: [] }; });
mfgCase('unsorted-bp', (q) => { q.manufacturing.blueprint.reverse(); });
const unsorted = path.join(tmpRoot, 'unsorted'); fs.mkdirSync(unsorted);
{ const q = JSON.parse(bytes.toString('utf8')); q.containerGroups.reverse(); const b = Buffer.from(JSON.stringify(q) + '\n');
  fs.writeFileSync(path.join(unsorted, 'types.json'), b); fs.writeFileSync(path.join(unsorted, 'manifest.json'), JSON.stringify({ ...m, size: b.length, sha256: sha256(b) })); }
const matCase = (name: string, edit: (q: any) => void): void => {
  const dir = path.join(tmpRoot, name); fs.mkdirSync(dir);
  const q = JSON.parse(bytes.toString('utf8')); edit(q); const b = Buffer.from(JSON.stringify(q) + '\n');
  fs.writeFileSync(path.join(dir, 'types.json'), b); fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...m, size: b.length, sha256: sha256(b) }));
  check(`TP-check-${name}`, run(['--check', '--out', dir]).status === 1);
};
matCase('materials-length', (q) => { q.materials.quantity.pop(); });
matCase('materials-qty0', (q) => { q.materials.quantity[0] = 0; });
matCase('materials-unsorted', (q) => { q.materials.type.reverse(); q.materials.material.reverse(); q.materials.quantity.reverse(); });
matCase('materials-dup', (q) => { q.materials.material[2] = q.materials.material[1]; });
matCase('materials-empty', (q) => { q.materials = { type: [], material: [], quantity: [] }; });
matCase('materials-unknown-type', (q) => { q.materials.type[3] = 99999999; });
matCase('portion-unknown-type', (q) => { q.portion.type[1] = 99999999; });
matCase('portion-size1', (q) => { q.portion.size[0] = 1; });
matCase('portion-length', (q) => { q.portion.size.pop(); });
matCase('portion-unsorted', (q) => { q.portion.type.reverse(); });
check('TP-check-unsorted', run(['--check', '--out', unsorted]).status === 1);
check('TP-committed-current', run(['--check']).status === 0); // host/data/sde.types
const noSql = (args: string[]) => spawnSync(process.execPath, ['--no-experimental-sqlite', script, ...args], { encoding: 'utf8' });
check('TP-check-no-sqlite', noSql(['--check', '--out', out]).status === 0 && noSql(['--check']).status === 0);
const nb = noSql(['--sde', db, '--out', path.join(tmpRoot, 'out3')]);
check('TP-build-no-sqlite', nb.status === 1 && /node:sqlite/.test(nb.stderr) && !/\n\s+at /.test(nb.stderr) && !fs.existsSync(path.join(tmpRoot, 'out3', 'types.json')));
check('TP-no-paths', ![first, noBuild].some(r => r.stdout.includes(tmpRoot) || r.stderr.includes(tmpRoot)));

// The pack never drops a type (a player can own it): the next SDE unpublishes Tritanium (34), deletes the Rifter (587) and its group (25) outright, and
// renames the Cargo Container. All three ids stay; 34 keeps its SDE row, 587 and its group 25 are carried from the previous pack; unpublished lists both.
const dbNext = path.join(tmpRoot, 'next.sqlite'); buildFixture(dbNext, true);
{ const d = new DatabaseSync(dbNext); d.exec(`UPDATE invTypes SET published = 0, typeName = 'Expired Tritanium' WHERE typeID = 34; DELETE FROM invTypes WHERE typeID = 587; DELETE FROM invGroups WHERE groupID = 25; DELETE FROM invCategories WHERE categoryID = 6; UPDATE invTypes SET typeName = 'Cargo Box' WHERE typeID = 33;`); d.close(); }
const outNext = path.join(tmpRoot, 'outnext'); const next = run(['--sde', dbNext, '--out', outNext, '--prev', out]);
check('TP-keep-run-ok', next.status === 0, next.stderr);
const pn = fs.existsSync(path.join(outNext, 'types.json')) ? JSON.parse(fs.readFileSync(path.join(outNext, 'types.json'), 'utf8')) : { types: { id: [] }, groups: { id: [] }, categories: [], unpublished: [] };
const tn = (id: number) => pn.types.id.indexOf(id);
check('TP-keep-every-id', p.types.id.every((id: number) => pn.types.id.includes(id)), pn.types.id.join());
check('TP-keep-flagged', pn.unpublished.join() === '34,587', pn.unpublished.join());
check('TP-keep-sde-row', pn.types.name[tn(34)] === 'Expired Tritanium' && pn.types.name[tn(33)] === 'Cargo Box');
check('TP-keep-carried-row', pn.types.name[tn(587)] === 'Rifter' && pn.types.group[tn(587)] === 25 && pn.types.volume[tn(587)] === 27289 && pn.types.packaged[tn(587)] === 2500 && pn.types.market[tn(587)] === 61);
check('TP-keep-carried-group', pn.groups.id.includes(25) && pn.groups.name[pn.groups.id.indexOf(25)] === 'Frigate' && pn.categories.some((c: unknown[]) => c[0] === 6 && c[1] === 'Ship'));
check('TP-keep-check-ok', run(['--check', '--out', outNext]).status === 0);
const chained = path.join(tmpRoot, 'chained');
run(['--sde', dbNext, '--out', chained, '--prev', outNext]);
check('TP-keep-chained', fs.existsSync(path.join(chained, 'types.json')) && fs.readFileSync(path.join(chained, 'types.json')).equals(fs.readFileSync(path.join(outNext, 'types.json'))));
const stub = path.join(tmpRoot, 'badprev'); fs.mkdirSync(stub); fs.writeFileSync(path.join(stub, 'types.json'), 'not json');
check('TP-keep-bad-prev', run(['--sde', dbNext, '--out', path.join(tmpRoot, 'outbad'), '--prev', stub]).status === 1 && !fs.existsSync(path.join(tmpRoot, 'outbad', 'types.json')));

// Allowlist: the assets plugin reads both packs, map and intel only the universe, nobody else anything.
const mf = (id: string, data: string[]) => ({ id, permissions: { data } });
check('TP-pack-ids', PACK_IDS.join() === 'sde.universe,sde.types,market.hubs'); // market.hubs (API 1.27.0): downloaded by the host
check('TP-allow-assets', allowedPacks(mf('dev.evecyno.assets', ['sde.types', 'sde.universe'])).join() === 'sde.universe,sde.types');
check('TP-allow-assets-declared-only', allowedPacks(mf('dev.evecyno.assets', ['sde.types'])).join() === 'sde.types');
check('TP-deny-map-types', allowedPacks(mf('dev.evecyno.map', ['sde.types', 'sde.universe'])).join() === 'sde.universe' && allowedPacks(mf('dev.evecyno.intel', ['sde.types'])).length === 0);
check('TP-deny-other', allowedPacks(mf('dev.example.other', ['sde.types', 'sde.universe'])).length === 0);
check('TP-allowlist-exact', [...DATA_ALLOWLIST.keys()].sort().join() === 'dev.evecyno.assets,dev.evecyno.industry,dev.evecyno.intel,dev.evecyno.map');

fs.rmSync(tmpRoot, { recursive: true, force: true });
suite.end();
process.exit();
