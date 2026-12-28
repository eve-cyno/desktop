// scripts/refresh-game-data.mjs <build>: one command refreshes the SDE-derived packs and reports what changed. No network and no Go:
// the builders are an injected `run`, the SDE files are small made-up SQLite files in a scratch HOME.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const load = (p: string) => import(pathToFileURL(join(repoRoot, p)).href);
const { refresh } = await load('scripts/refresh-game-data.mjs');
const { diffSde, presetDifferences } = await load('scripts/sde-report.mjs');
const { sdePath } = await load('packages/industry-wasm/scripts/sde-path.mjs');
const { DatabaseSync } = await import('node:sqlite');

const scratch = mkdtempSync(join(tmpdir(), 'refresh-game-data-'));
// git writes its objects read-only, and Windows does not delete a read-only file.
after(() => {
  for (const f of readdirSync(scratch, { recursive: true, withFileTypes: true })) if (f.isFile()) chmodSync(join(f.parentPath, f.name), 0o600);
  rmSync(scratch, { recursive: true, force: true });
});
const OLD = '3682781_20261110', NEW = '3857798_20261217';
const PACK_OLD = 'a'.repeat(64), PACK_NEW = 'b'.repeat(64), COMMIT_OLD = 'c'.repeat(40);

function write(path: string, text: string): void {
  const f = resolve(path);
  assert.ok(f.startsWith(scratch + sep), 'refusing to write outside the scratch dir');
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, text);
}

const SCHEMA = `
  CREATE TABLE invTypes (typeID INTEGER PRIMARY KEY, groupID INTEGER, typeName TEXT, published INTEGER, mass REAL, volume REAL, capacity REAL, portionSize TEXT);
  CREATE TABLE invGroups (groupID INTEGER PRIMARY KEY, categoryID INTEGER, groupName TEXT);
  CREATE TABLE industryActivity (blueprint_typeID INTEGER, activityID INTEGER, time INTEGER);
  CREATE TABLE industryActivityMaterials (blueprint_typeID INTEGER, activityID INTEGER, material_typeID INTEGER, quantity INTEGER);
  CREATE TABLE industryActivityProducts (blueprint_typeID INTEGER, activityID INTEGER, product_typeID INTEGER, quantity INTEGER);
  CREATE TABLE invTypeMaterials (typeID INTEGER, materialTypeID INTEGER, quantity INTEGER);
  CREATE TABLE dgmAttributeTypes (attributeID INTEGER PRIMARY KEY, attributeName TEXT);
  CREATE TABLE dgmTypeAttributes (typeID INTEGER, attributeID INTEGER, valueInt REAL, valueFloat REAL);
  CREATE TABLE dgmEffects (effectID INTEGER PRIMARY KEY, effectName TEXT);
  CREATE TABLE dgmTypeEffects (typeID INTEGER, effectID INTEGER);
  CREATE TABLE mapSolarSystems (solarSystemID INTEGER PRIMARY KEY, solarSystemName TEXT);
  CREATE TABLE mapSolarSystemJumps (fromSolarSystemID INTEGER, toSolarSystemID INTEGER);
  CREATE TABLE staStations (stationID INTEGER PRIMARY KEY, stationName TEXT);
`;
const BASE = `
  INSERT INTO invGroups VALUES (1, 4, 'Parts'), (2, 9, 'Blueprints'), (3, 7, 'Modules');
  INSERT INTO invTypes VALUES (10, 1, 'Fluid Router', 1, 1, 1, 0, '1'), (20, 3, 'Sync', 1, 100, 5, 0, '1'), (21, 2, 'Sync Blueprint', 1, 0, 0, 0, '1');
  INSERT INTO industryActivity VALUES (21, 1, 600);
  INSERT INTO industryActivityProducts VALUES (21, 1, 20, 1);
  INSERT INTO invTypeMaterials VALUES (20, 10, 7);
  INSERT INTO dgmAttributeTypes VALUES (100, 'damage');
  INSERT INTO dgmTypeAttributes VALUES (20, 100, NULL, 5);
  INSERT INTO dgmEffects VALUES (500, 'shieldBoost');
  INSERT INTO mapSolarSystems VALUES (30000001, 'Tanoo'), (30000002, 'Lashesih');
  INSERT INTO mapSolarSystemJumps VALUES (30000001, 30000002), (30000002, 30000001);
  INSERT INTO staStations VALUES (60000001, 'Old Station');
`;
function sde(path: string, build: string, sql: string): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  db.exec(BASE);
  db.exec(sql);
  db.close();
  writeFileSync(`${path}.build`, `${build}\n`);
  return path;
}
const OLD_SQL = `INSERT INTO industryActivityMaterials VALUES (21, 1, 10, 3750);`;
const NEW_SQL = `
  INSERT INTO industryActivityMaterials VALUES (21, 1, 10, 2500);
  INSERT INTO invTypes VALUES (30, 3, 'Cryonic Widget', 1, 1, 1, 0, '1'), (31, 2, 'Cryonic Widget Blueprint', 1, 0, 0, 0, '1');
  INSERT INTO industryActivity VALUES (31, 1, 100);
  INSERT INTO industryActivityProducts VALUES (31, 1, 30, 1);
  UPDATE dgmTypeAttributes SET valueFloat = 6 WHERE typeID = 20;
  UPDATE invTypeMaterials SET quantity = 8 WHERE typeID = 20;
  INSERT INTO dgmTypeEffects VALUES (20, 500);
  INSERT INTO mapSolarSystems VALUES (30000003, 'Novum');
  INSERT INTO mapSolarSystemJumps VALUES (30000002, 30000003);
  INSERT INTO staStations VALUES (60000002, 'New Station');
`;

test('the report names the changed material, the new blueprint and the new item', () => {
  const dir = join(scratch, 'report');
  const sections: { title: string; lines: string[] }[] = diffSde(sde(join(dir, 'old.sqlite'), OLD, OLD_SQL), sde(join(dir, 'new.sqlite'), NEW, NEW_SQL));
  const of = (title: string) => sections.find((s) => s.title === title)?.lines;
  assert.deepEqual(of('New blueprints'), ['Cryonic Widget Blueprint']);
  assert.deepEqual(of('Changed blueprints and reactions'), ['Sync Blueprint (manufacturing): material Fluid Router 3750 -> 2500']);
  assert.deepEqual(of('New published items'), ['Modules: Cryonic Widget', 'Blueprints: Cryonic Widget Blueprint'].sort());
  assert.deepEqual(of('Changed reprocessing yields'), ['Sync: Fluid Router 7 -> 8']);
  assert.deepEqual(of('Items whose stats changed'), ['Sync: damage 5 -> 6']);
  assert.deepEqual(of('New dogma effects on published items'), ['shieldBoost: Sync']);
  assert.deepEqual(of('New systems'), ['Novum']);
  assert.deepEqual(of('New gates'), ['Lashesih - Novum']);
  assert.deepEqual(of('New stations'), ['New Station']);
  for (const t of ['Removed blueprints', 'New reactions', 'Removed reactions', 'Removed systems', 'Removed gates', 'Removed stations']) assert.deepEqual(of(t), [], t);
});

test('the reprocessing presets are compared with the SDE: an attribute the SDE names differently is reported', () => {
  const dir = join(scratch, 'presets');
  const file = sde(join(dir, 'sde.sqlite'), NEW, 'INSERT INTO dgmTypeAttributes VALUES (35835, 2722, NULL, 2.5), (35836, 2722, NULL, 5.5);');
  const out: string[] = presetDifferences(repoRoot, file);
  assert.ok(out.some((l) => l === 'structureBonusPct.athanor: the source says 2, the SDE says 2.5'), out.join('\n'));
  assert.ok(!out.some((l) => l.startsWith('structureBonusPct.tatara')), out.join('\n'));
  assert.ok(out.some((l) => l === 'rigMultiplier.t1: the source says 0.51, the SDE says nothing'), out.join('\n'));
});

interface Plan { pin?: boolean; reference?: boolean; headPin?: string; dirty?: boolean; cached?: boolean }
let n = 0;
/** A scratch desktop repo (packs at OLD, committed), data checkout and HOME with the two cached SDE files. */
function plant(p: Plan = {}) {
  const base = join(scratch, `w${++n}`);
  const root = join(base, 'desktop'), data = join(base, 'data'), home = join(base, 'home');
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const commit = (dir: string) => { git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'x'); };

  write(join(root, 'cynod/internal/engine/sdepack/MANIFEST'), `abc  1  subset.json.gz\nsdeVersion ${OLD}\n`);
  for (const [dir, file] of [['sde.types', 'types.json'], ['sde.universe', 'universe.json']]) {
    write(join(root, `host/data/${dir}/manifest.json`), JSON.stringify({ version: OLD }));
    write(join(root, `host/data/${dir}/${file}`), `{"format":1,"id":"${dir}","version":"${OLD}","x":[]}`);
  }
  write(join(root, 'plugins/intel/static/ships.json'), `{"format":1,"build":"${OLD}","ships":[]}`);
  write(join(root, 'packages/industry-wasm/scripts/build.mjs'),
    `const DATA_COMMIT = '${COMMIT_OLD.slice(0, 7)}';\nconst DATA_COMMIT_FULL = '${COMMIT_OLD}';\nconst ENGINE_VERSION = '1.0.0';\nconst SDE_BUILD = '${OLD}';\nconst PACK_SHA256 = '${PACK_OLD}';\n`);
  write(join(root, 'packages/industry-wasm/test/helpers/engine.mjs'),
    `export const DATA_COMMIT_FULL = '${COMMIT_OLD}';\nexport const ENGINE_VERSION = '1.0.0';\nexport const SDE_BUILD = '${OLD}';\nexport const PACK_SHA256 = '${PACK_OLD}';\nconst GOLDEN_DIR = 'industry/testdata/goldens/${OLD}';\n`);
  write(join(root, 'packages/industry-wasm/README.md'), `engine 1.0.0, commit \`${COMMIT_OLD.slice(0, 7)}\` (${COMMIT_OLD}), SDE \`${OLD}\`, pack \`${PACK_OLD}\`\n`);
  for (const f of ['make-plan-fixtures.mjs', 'make-facilityterms-fixtures.mjs']) write(join(root, 'plugins/industry/scripts', f), `const ENGINE_VERSION = '1.0.0';\n`);
  mkdirSync(join(root, 'plugins/assets/src/logic'), { recursive: true });
  copyFileSync(join(repoRoot, 'plugins/assets/src/logic/reprocess-presets.ts'), join(root, 'plugins/assets/src/logic/reprocess-presets.ts'));
  commit(root);

  const pinned = p.reference ? NEW : OLD;
  if (p.pin !== false) write(join(data, 'sde/pinned_build.txt'), `${p.headPin ?? pinned}\n`);
  write(join(data, 'industry/golden/golden.go'), `package golden\nvar PinnedSDEBuild = sde.PinnedBuild()\nconst PinnedPackSHA = "${p.reference ? PACK_NEW : PACK_OLD}"\n`);
  write(join(data, 'industry/plan_result.go'), `package industry\n\nconst EngineVersion = "2.0.0"\n`);
  for (const g of ['avatar', 'nyx', 'revelation', 'ishtar', 'fermionic']) write(join(data, `industry/testdata/goldens/${pinned}/${g}.plan.json`), '{}');
  commit(data);
  if (p.dirty) write(join(data, 'industry/new.go'), 'package industry\n');

  const cache = (build: string) => join(home, '.cache/eve-cyno-sde', build, 'sde.sqlite');
  sde(cache(OLD), OLD, OLD_SQL);
  if (p.cached !== false) sde(cache(NEW), NEW, NEW_SQL);

  const calls: string[] = [];
  const out: string[] = [];
  const go = (argv: string[], fail = false) => refresh(argv, {
    root, env: { HOME: home, EVE_CYNO_DATA: data }, log: (l: string) => out.push(l),
    // A pack builder writes the new build into its files, as the real one does.
    run: (cmd: string, args: string[]) => {
      calls.push(`${cmd} ${args.join(' ')}`.replaceAll(sep, '/')); // the checks name scripts with forward slashes
      if (fail) return false;
      const line = args.join(' ');
      const written = cmd === 'go' && line.includes('sdepack') ? ['cynod/internal/engine/sdepack/MANIFEST']
        : line.includes('build-types-pack') ? ['host/data/sde.types/manifest.json', 'host/data/sde.types/types.json']
          : line.includes('build-universe-pack') ? ['host/data/sde.universe/manifest.json', 'host/data/sde.universe/universe.json']
            : line.includes('build-ships') ? ['plugins/intel/static/ships.json'] : [];
      for (const f of written) write(join(root, f), readFileSync(join(root, f), 'utf8').replaceAll(OLD, NEW));
      return true;
    },
  }) as Promise<number>;
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  return { root, data, home, calls, out: () => out.join('\n'), go, read, head: git(data, 'rev-parse', 'HEAD') };
}

test('no pin file in the data checkout: refused before anything is rebuilt', async () => {
  const w = plant({ pin: false });
  assert.equal(await w.go([NEW]), 1);
  assert.match(w.out(), /sde\/pinned_build\.txt/);
  assert.deepEqual(w.calls, []);
});

test('an SDE that cannot be fetched: the message names the pin file, nothing moves', async () => {
  const w = plant({ cached: false });
  assert.equal(await w.go([NEW], true), 1);
  assert.match(w.out(), /sde\/pinned_build\.txt.*Fuzzwork still keeps/s);
  assert.equal(w.calls.length, 1);
  assert.match(w.calls[0]!, new RegExp(`^go run \\./cmd/sde -build ${NEW} -out `));
  assert.equal(readFileSync(join(w.data, 'sde/pinned_build.txt'), 'utf8'), `${OLD}\n`);
});

test('a bad build id or usage is refused', async () => {
  const w = plant();
  assert.equal(await w.go(['latest']), 2);
  assert.equal(await w.go([]), 2);
  assert.deepEqual(w.calls, []);
});

test('without reference results Industry is left alone and the command exits 3; the other packs are rebuilt', async () => {
  const w = plant();
  const report = join(w.root, '..', 'report.txt');
  const before = w.read('packages/industry-wasm/scripts/build.mjs');
  assert.equal(await w.go([NEW, '--report', report]), 3);
  assert.equal(readFileSync(join(w.data, 'sde/pinned_build.txt'), 'utf8'), `${NEW}\n`);
  for (const script of ['cynod/tools/sdepack', 'build-types-pack.mjs', 'build-universe-pack.mjs', 'build-ships.mjs', 'gen-sde.mjs', 'gen-ores.mjs']) {
    assert.ok(w.calls.some((c) => c.includes(script) || (script === 'cynod/tools/sdepack' && c.startsWith('go run . -sde'))), `${script}: ${w.calls.join('\n')}`);
  }
  assert.equal(w.read('packages/industry-wasm/scripts/build.mjs'), before);
  assert.match(w.out(), /reference results committed in eve-cyno-data, then run again/);
  assert.match(w.out(), new RegExp(`sde/pinned_build\\.txt at HEAD says ${OLD}`));
  assert.match(readFileSync(report, 'utf8'), /Sync Blueprint \(manufacturing\): material Fluid Router 3750 -> 2500/);
});

test('reference results in HEAD but the HEAD pin still on the old build: the pin the command writes does not count', async () => {
  const w = plant({ reference: true, headPin: OLD });
  assert.equal(await w.go([NEW]), 3, w.out());
  assert.equal(readFileSync(join(w.data, 'sde/pinned_build.txt'), 'utf8'), `${NEW}\n`);
  assert.match(w.out(), new RegExp(`sde/pinned_build\\.txt at HEAD says ${OLD}`));
});

test('an uncommitted change under industry/ also leaves Industry alone', async () => {
  const w = plant({ reference: true, dirty: true });
  assert.equal(await w.go([NEW]), 3);
  assert.match(w.out(), /not clean under industry\//);
});

test('with reference results in the data HEAD the Industry pins move to it, and a second run changes nothing', async () => {
  const w = plant({ reference: true });
  assert.equal(await w.go([NEW]), 0, w.out());
  const files = ['packages/industry-wasm/scripts/build.mjs', 'packages/industry-wasm/test/helpers/engine.mjs', 'packages/industry-wasm/README.md',
    'plugins/industry/scripts/make-plan-fixtures.mjs', 'plugins/industry/scripts/make-facilityterms-fixtures.mjs'];
  const all = files.map(w.read).join('');
  for (const gone of [OLD, PACK_OLD, COMMIT_OLD, COMMIT_OLD.slice(0, 7), '1.0.0']) assert.ok(!all.includes(gone), gone);
  const build = w.read(files[0]!);
  for (const line of [`const DATA_COMMIT = '${w.head.slice(0, 7)}';`, `const DATA_COMMIT_FULL = '${w.head}';`, `const ENGINE_VERSION = '2.0.0';`,
    `const SDE_BUILD = '${NEW}';`, `const PACK_SHA256 = '${PACK_NEW}';`]) assert.ok(build.includes(line), line);
  assert.ok(w.read(files[1]!).includes(`goldens/${NEW}'`));
  for (const script of ['industry-wasm/scripts/build.mjs', 'make-warning-codes.mjs', 'make-plan-fixtures.mjs', 'make-facilityterms-fixtures.mjs']) assert.ok(w.calls.some((c) => c.includes(script)), script);
  assert.equal(await w.go([NEW]), 0);
  assert.equal(files.map(w.read).join(''), all);
});

test('the SDE of the industry engine: the env var, then the cache of the pinned build, then the data checkout', () => {
  const home = join(scratch, 'home-order'), data = join(scratch, 'data-order');
  const cached = join(home, '.cache/eve-cyno-sde', NEW, 'sde.sqlite');
  assert.equal(sdePath(data, NEW, { HOME: home }), join(data, 'data/sde/sde.sqlite'));
  write(cached, '');
  assert.ok(existsSync(cached));
  assert.equal(sdePath(data, NEW, { HOME: home }), cached);
  assert.equal(sdePath(data, NEW, { HOME: home, EVE_CYNO_INDUSTRY_SDE: '/elsewhere.sqlite' }), '/elsewhere.sqlite');
});
