// Builds the bundled types data pack (host/data/sde.types) from an SDE sqlite file: published types, groups, categories, NPC stations
// and the container-group mark. The pack is a derived file of selected SDE fields, like sde.universe.
//   node host/scripts/build-types-pack.mjs --sde <sde.sqlite> [--out <dir>] [--prev <dir>]   write types.json and manifest.json
//   node host/scripts/build-types-pack.mjs --check [--out <dir>]               verify the pack in <dir> is internally consistent
// The version is the SDE build id, read from "<sde>.build" (one line, ^\d+_\d{8}$). The output is deterministic: no time, fixed key order,
// every list ordered by id. Any failure exits 1 and writes nothing. Messages carry ids and counts, never a path.
//
// The pack never drops a type (a player can own it): every type id of the previous pack (--prev, default the pack already in --out) stays. One the SDE
// no longer publishes keeps its SDE row when the row still exists (name, group, volumes), else its row carried from the previous pack (its group and
// category come along when the new SDE lost them); its id is listed in the top-level `unpublished` (ascending). Chained builds keep the whole history.
//
// Manufacturing quantities (the key `manufacturing`, columns blueprint/product/quantity, ordered by blueprint id): per blueprint, the product and the units
// one manufacturing run makes, from industryActivityProducts with activityID = 1. A blueprint with several products keeps the lowest product id; a missing
// or null quantity, or one below 1, reads as 1.
//
// Reprocessing data (the keys `materials` and `portion`): `materials` has columns type/material/quantity, one row per invTypeMaterials row
// of a published type, ordered by type then material (the material type is not restricted: like `manufacturing`, it keeps the SDE's rows as they are).
// `portion` has columns type/size from invTypes.portionSize, only sizes above 1, published types only, ordered by type.
//
// Container-group rule (the mark `containerGroups`): a group is marked when its category is Celestial (2), Deployable (22) or Starbase (23)
// and it has at least one published type with capacity > 0 and isRepackable = 1. Ships are not marked (the reader tests category Ship itself).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(HERE, '..', 'data', 'sde.types');
const ID = 'sde.types';
const FILE = 'types.json';
const CONTAINER_CATEGORIES = [2, 22, 23];
const USAGE = 'usage: build-types-pack.mjs --sde <sde.sqlite> [--out <dir>] [--prev <dir>] | --check [--out <dir>]';

class Fail extends Error {}
const fail = (msg) => { throw new Fail(msg); };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

function parseArgs(argv) {
  const a = { sde: null, out: DEFAULT_OUT, prev: null, check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') a.check = true;
    else if (argv[i] === '--sde' && i + 1 < argv.length) a.sde = resolve(argv[++i]);
    else if (argv[i] === '--out' && i + 1 < argv.length) a.out = resolve(argv[++i]);
    else if (argv[i] === '--prev' && i + 1 < argv.length) a.prev = resolve(argv[++i]);
    else fail(USAGE);
  }
  if (!a.check && !a.sde) fail(USAGE);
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

// The previous pack, or null when there is none (a first build). A pack that does not parse is an error, never silently dropped history.
function readPrevious(dir) {
  const path = join(dir, FILE);
  if (!existsSync(path)) return null;
  let p;
  try { p = JSON.parse(readFileSync(path, 'utf8')); } catch { fail('the previous pack is not JSON'); }
  if (!p || p.format !== 1 || !p.types || !p.groups || !Array.isArray(p.categories)) fail('the previous pack is not a types pack');
  return p;
}

async function build(sde, prev) {
  const version = readVersion(sde);
  // Only a build reads the SDE: node:sqlite is loaded here, so --check works on a Node without it (22 before 22.13).
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { fail('building the pack needs node:sqlite (Node 22.13 or newer)'); }
  let db;
  try { db = new DatabaseSync(sde, { readOnly: true }); } catch { fail('cannot open the SDE'); }
  try {
    const categories = db.prepare('SELECT categoryID, categoryName FROM invCategories ORDER BY categoryID').all()
      .map((r) => [Number(r.categoryID), String(r.categoryName)]);
    const groups = { id: [], name: [], category: [] };
    for (const r of db.prepare('SELECT groupID, groupName, categoryID FROM invGroups ORDER BY groupID').all()) {
      groups.id.push(Number(r.groupID)); groups.name.push(String(r.groupName)); groups.category.push(Number(r.categoryID));
    }
    const containers = new Set();
    const cats = new Map(groups.id.map((id, i) => [id, groups.category[i]]));
    const prevIds = new Set(prev ? prev.types.id : []);
    const rows = new Map(); // typeID -> [name, group, volume, packaged, market]
    const unpublished = new Set();
    for (const r of db.prepare('SELECT typeID, typeName, groupID, volume, packagedVolume, marketGroupID, capacity, isRepackable, published FROM invTypes ORDER BY typeID').all()) {
      const id = Number(r.typeID);
      const live = Number(r.published) === 1;
      if (!live && !prevIds.has(id)) continue; // an unpublished type enters only through the previous pack
      if (!cats.has(Number(r.groupID))) {
        if (live) fail(`type ${r.typeID} names an unknown group`);
        continue; // an unpublished row whose group is gone: the previous pack's row is carried below
      }
      rows.set(id, [String(r.typeName), Number(r.groupID), num(r.volume), num(r.packagedVolume), num(r.marketGroupID)]);
      if (!live) unpublished.add(id);
      else if ((num(r.capacity) ?? 0) > 0 && num(r.isRepackable) === 1 && CONTAINER_CATEGORIES.includes(cats.get(Number(r.groupID)))) containers.add(Number(r.groupID));
    }
    if (prev) { // carry what the SDE no longer has at all
      const pg = new Map(prev.groups.id.map((id, i) => [id, i]));
      const pc = new Map(prev.categories);
      prev.types.id.forEach((id, i) => {
        if (rows.has(id)) return;
        const g = prev.types.group[i];
        if (!cats.has(g)) {
          const gi = pg.get(g);
          if (gi === undefined || !pc.has(prev.groups.category[gi])) fail(`type ${id} of the previous pack has no group row to carry`);
          const cat = prev.groups.category[gi];
          if (!categories.some((c) => c[0] === cat)) categories.push([cat, pc.get(cat)]);
          groups.id.push(g); groups.name.push(prev.groups.name[gi]); groups.category.push(cat); cats.set(g, cat);
        }
        rows.set(id, [prev.types.name[i], g, prev.types.volume[i], prev.types.packaged[i], prev.types.market[i]]);
        unpublished.add(id);
      });
      const order = groups.id.map((_, i) => i).sort((p, q) => groups.id[p] - groups.id[q]); // carried group rows go back in id order
      groups.name = order.map((i) => groups.name[i]); groups.category = order.map((i) => groups.category[i]); groups.id = order.map((i) => groups.id[i]);
      categories.sort((p, q) => p[0] - q[0]);
    }
    const types = { id: [], name: [], group: [], volume: [], packaged: [], market: [] };
    for (const id of [...rows.keys()].sort((p, q) => p - q)) {
      const [name, group, volume, packaged, market] = rows.get(id);
      types.id.push(id); types.name.push(name); types.group.push(group); types.volume.push(volume); types.packaged.push(packaged); types.market.push(market);
    }
    const stations = { id: [], name: [], system: [] };
    for (const r of db.prepare('SELECT stationID, stationName, solarSystemID FROM staStations ORDER BY stationID').all()) {
      stations.id.push(Number(r.stationID)); stations.name.push(String(r.stationName)); stations.system.push(Number(r.solarSystemID));
    }
    const manufacturing = { blueprint: [], product: [], quantity: [] };
    for (const r of db.prepare('SELECT CAST(blueprint_typeID AS INTEGER) AS bp, CAST(product_typeID AS INTEGER) AS product, CAST(quantity AS INTEGER) AS qty FROM industryActivityProducts WHERE CAST(activityID AS INTEGER) = 1 ORDER BY 1, 2').all()) {
      if (manufacturing.blueprint.at(-1) === Number(r.bp)) continue; // the lowest product id came first
      manufacturing.blueprint.push(Number(r.bp)); manufacturing.product.push(Number(r.product));
      manufacturing.quantity.push(Number.isInteger(r.qty) && r.qty >= 1 ? Number(r.qty) : 1);
    }
    if (manufacturing.blueprint.length === 0) fail('the SDE has no manufacturing rows');
    const materials = { type: [], material: [], quantity: [] };
    for (const r of db.prepare('SELECT CAST(m.typeID AS INTEGER) AS t, CAST(m.materialTypeID AS INTEGER) AS mat, CAST(m.quantity AS INTEGER) AS qty FROM invTypeMaterials m JOIN invTypes i ON i.typeID = m.typeID WHERE i.published = 1 ORDER BY 1, 2').all()) {
      if (!Number.isInteger(r.qty) || r.qty < 1) fail(`type ${r.t} has a reprocessing quantity below 1`);
      materials.type.push(Number(r.t)); materials.material.push(Number(r.mat)); materials.quantity.push(Number(r.qty));
    }
    if (materials.type.length === 0) fail('the SDE has no reprocessing rows');
    const portion = { type: [], size: [] };
    for (const r of db.prepare('SELECT typeID AS t, CAST(portionSize AS INTEGER) AS size FROM invTypes WHERE published = 1 AND CAST(portionSize AS INTEGER) > 1 ORDER BY typeID').all()) {
      portion.type.push(Number(r.t)); portion.size.push(Number(r.size));
    }
    const containerGroups = [...containers].sort((p, q) => p - q);
    const pack = { format: 1, id: ID, version, categories, groups, containerGroups, types, stations, manufacturing, materials, portion, unpublished: [...unpublished].sort((p, q) => p - q) };
    const bytes = Buffer.from(JSON.stringify(pack) + '\n', 'utf8');
    const manifest = { id: ID, format: 1, version, file: FILE, size: bytes.length, sha256: sha256(bytes) };
    const line = `types-pack: ${types.id.length} types, ${groups.id.length} groups, ${categories.length} categories, ${stations.id.length} stations, ${containerGroups.length} container groups, ${manufacturing.blueprint.length} manufacturing blueprints, ${materials.type.length} material rows, ${portion.type.length} portion sizes, ${unpublished.size} unpublished, version ${version}`;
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
  const tmpU = join(out, `${FILE}.tmp`); const tmpM = join(out, 'manifest.json.tmp');
  try {
    writeFileSync(tmpU, bytes); writeFileSync(tmpM, manifestBytes);
    renameSync(tmpU, join(out, FILE)); renameSync(tmpM, join(out, 'manifest.json'));
  } catch {
    fail('could not write the pack; run --check before using the folder'); // a half-renamed pair is caught by --check (sha256 and size)
  } finally {
    rmSync(tmpU, { force: true }); rmSync(tmpM, { force: true });
  }
}

function check(out) {
  const uPath = join(out, FILE); const mPath = join(out, 'manifest.json');
  if (!existsSync(uPath) || !existsSync(mPath)) fail('pack files are missing');
  const bytes = readFileSync(uPath);
  let m; let p;
  try { m = JSON.parse(readFileSync(mPath, 'utf8')); } catch { fail('manifest is not JSON'); }
  try { p = JSON.parse(bytes.toString('utf8')); } catch { fail(`${FILE} is not JSON`); }
  if (m.id !== ID || m.format !== 1 || m.file !== FILE) fail('manifest id, format or file is wrong');
  if (m.size !== bytes.length) fail('size does not match the manifest');
  if (m.sha256 !== sha256(bytes)) fail('sha256 does not match the manifest');
  if (p.format !== 1 || p.id !== ID || p.version !== m.version || !/^\d+_\d{8}$/.test(m.version)) fail('pack header does not match the manifest');
  const keys = (o, want) => o && typeof o === 'object' && Object.keys(o).join() === want;
  if (!keys(p, 'format,id,version,categories,groups,containerGroups,types,stations,manufacturing,materials,portion,unpublished')) fail('pack has unexpected or missing top-level keys');
  if (!keys(p.groups, 'id,name,category') || !keys(p.types, 'id,name,group,volume,packaged,market') || !keys(p.stations, 'id,name,system')) fail('a column set is not the expected one');
  const asc = (a) => Array.isArray(a) && a.every((v, i) => Number.isInteger(v) && (i === 0 || v > a[i - 1]));
  if (!asc(p.types.id) || !asc(p.groups.id) || !asc(p.stations.id) || !asc(p.containerGroups) || !asc(p.unpublished)) fail('ids are not unique and ascending');
  if (!Array.isArray(p.categories) || !p.categories.every((c) => Array.isArray(c) && c.length === 2 && Number.isInteger(c[0]) && typeof c[1] === 'string') || !asc(p.categories.map((c) => c[0]))) fail('categories are not [id, name] pairs in id order');
  const n = p.types?.id?.length;
  if (!Number.isInteger(n) || n === 0) fail('pack has no types');
  for (const k of ['name', 'group', 'volume', 'packaged', 'market']) if (p.types[k]?.length !== n) fail(`types column ${k} has the wrong length`);
  const g = p.groups?.id?.length;
  if (!Number.isInteger(g) || g === 0) fail('pack has no groups');
  for (const k of ['name', 'category']) if (p.groups[k]?.length !== g) fail(`groups column ${k} has the wrong length`);
  const s = p.stations?.id?.length;
  if (!Number.isInteger(s)) fail('pack has no stations list');
  for (const k of ['name', 'system']) if (p.stations[k]?.length !== s) fail(`stations column ${k} has the wrong length`);
  if (!keys(p.manufacturing, 'blueprint,product,quantity')) fail('manufacturing columns are not the expected ones');
  const mn = p.manufacturing.blueprint.length;
  if (!asc(p.manufacturing.blueprint) || mn === 0 || p.manufacturing.product.length !== mn || p.manufacturing.quantity.length !== mn) fail('manufacturing columns are not equal in length or blueprints not ascending');
  if (!p.manufacturing.product.every((v) => Number.isInteger(v) && v > 0) || !p.manufacturing.quantity.every((v) => Number.isInteger(v) && v >= 1)) fail('manufacturing products or quantities are not positive integers');
  if (!keys(p.materials, 'type,material,quantity') || !keys(p.portion, 'type,size')) fail('materials or portion columns are not the expected ones');
  const rn = p.materials.type.length;
  if (rn === 0 || p.materials.material.length !== rn || p.materials.quantity.length !== rn) fail('materials columns are empty or not equal in length');
  if (!p.materials.type.every((v, i) => Number.isInteger(v) && Number.isInteger(p.materials.material[i]) && p.materials.material[i] > 0
    && (i === 0 || v > p.materials.type[i - 1] || (v === p.materials.type[i - 1] && p.materials.material[i] > p.materials.material[i - 1])))) fail('materials are not ordered by type then material');
  if (!p.materials.quantity.every((v) => Number.isInteger(v) && v >= 1)) fail('materials quantities are not positive integers');
  const pn = p.portion.type.length;
  if (p.portion.size.length !== pn || !asc(p.portion.type) || !p.portion.size.every((v) => Number.isInteger(v) && v > 1)) fail('portion columns are not equal in length, types not ascending or a size not above 1');
  if (!Array.isArray(p.categories) || !Array.isArray(p.containerGroups)) fail('categories or container groups are missing');
  const groupSet = new Set(p.groups.id);
  if (!p.containerGroups.every((id) => groupSet.has(id))) fail('a container group is not a group');
  if (!p.types.group.every((id) => groupSet.has(id))) fail('a type names an unknown group');
  const typeSet = new Set(p.types.id);
  if (!p.unpublished.every((id) => typeSet.has(id))) fail('an unpublished id is not a type');
  if (!p.materials.type.every((id) => typeSet.has(id)) || !p.portion.type.every((id) => typeSet.has(id))) fail('a materials or portion type is not a type');
  return `types-pack: ok, ${n} types, ${s} stations, ${p.containerGroups.length} container groups, ${mn} manufacturing blueprints, ${rn} material rows, ${pn} portion sizes, version ${m.version}`;
}

try {
  const a = parseArgs(process.argv.slice(2));
  if (a.check) {
    console.log(check(a.out));
  } else {
    const r = await build(a.sde, readPrevious(a.prev ?? a.out));
    writePack(a.out, r.bytes, r.manifestBytes);
    console.log(r.line);
  }
} catch (e) {
  console.error(`types-pack: ${e instanceof Fail ? e.message : 'unexpected failure'}`);
  process.exit(1);
}
