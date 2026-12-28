// Refreshes every bundled SDE-derived file to one SDE build and prints what changed for a player.
//   node scripts/refresh-game-data.mjs <build> [--report <file>]          (build like 3857798_20261217)
// Env: EVE_CYNO_DATA (default ../eve-cyno-data). The SDE comes from ~/.cache/eve-cyno-sde/<build>/sde.sqlite, built there with
// the data repo's cmd/sde when missing. The data checkout's sde/pinned_build.txt (the build its CI tests against) moves with
// the packs. The Industry engine pins move only when the data checkout's HEAD holds reference results for the build.
// Exit 0: done. 1: refused or a step failed. 2: usage. 3: the packs are rebuilt, the Industry engine is left as it was.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PACKS, readBuilds } from './game-data.mjs';
import { diffSde, presetDifferences } from './sde-report.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = /^(\d+)_(\d{4})(\d{2})(\d{2})$/;
const PIN = 'sde/pinned_build.txt';
const SHOWN = 15;
const GOLDENS = ['avatar', 'nyx', 'revelation', 'ishtar', 'fermionic'];
const DATA_PACKS = PACKS.filter((p) => p.name !== 'packages/industry-wasm');
// The files a data pack is named by, read from HEAD to learn the build the committed packs hold.
const PACK_FILES = [
  'cynod/internal/engine/sdepack/MANIFEST', 'host/data/sde.types/manifest.json', 'host/data/sde.types/types.json',
  'host/data/sde.universe/manifest.json', 'host/data/sde.universe/universe.json', 'plugins/intel/static/ships.json',
];
const INDUSTRY_FILES = [
  'packages/industry-wasm/scripts/build.mjs', 'packages/industry-wasm/test/helpers/engine.mjs', 'packages/industry-wasm/README.md',
  'plugins/industry/scripts/make-plan-fixtures.mjs', 'plugins/industry/scripts/make-facilityterms-fixtures.mjs',
];

class Refused extends Error {}

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 256 << 20 });
  return r.status === 0 ? r.stdout : undefined;
}

function runInherit(cmd, args, { cwd, env }) {
  return spawnSync(cmd, args, { cwd, env, stdio: 'inherit' }).status === 0;
}

const label = (file) => (existsSync(`${file}.build`) ? readFileSync(`${file}.build`, 'utf8').trim() : undefined);

/** The cached SDE of `build`, built by the data repo's cmd/sde when it is not there; throws Refused. */
function fetchSde(ctx, build) {
  const file = join(ctx.env.HOME || homedir(), '.cache', 'eve-cyno-sde', build, 'sde.sqlite');
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    ctx.run('go', ['run', './cmd/sde', '-build', build, '-out', file], { cwd: ctx.data, env: { ...ctx.env, GOWORK: 'off' } });
  }
  if (!existsSync(file) || label(file) !== build) {
    throw new Refused(`the SDE of build ${build} could not be fetched (expected ${file} labelled ${build}). `
      + `If Fuzzwork no longer keeps this build, move the pin in ${PIN} of the data checkout to a build Fuzzwork still keeps and run with that one.`);
  }
  return file;
}

/** The build the committed data packs name (the oldest, when they disagree). */
function committedBuild(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'evecyno-game-data-head-'));
  try {
    for (const path of PACK_FILES) {
      const text = git(ctx.root, 'show', `HEAD:${path}`);
      if (text === undefined) throw new Refused(`${path} is not in HEAD`);
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const ids = DATA_PACKS.flatMap((pack) => readBuilds(pack, dir).map(([, id]) => id));
    const unique = [...new Set(ids)].sort((a, b) => Number(BUILD.exec(a)[1]) - Number(BUILD.exec(b)[1]));
    if (unique.length > 1) ctx.say(`the committed packs disagree (${unique.join(', ')}); the report compares with the oldest`);
    return unique[0];
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// gen-ores.mjs reads the Fuzzwork CSV dump; these are its four tables, from the SQLite file.
function exportCsv(sde, dir) {
  const db = new DatabaseSync(sde, { readOnly: true });
  try {
    for (const [table, columns] of [
      ['invTypes', ['typeID', 'groupID', 'typeName', 'published', 'volume', 'portionSize']],
      ['invGroups', ['groupID', 'categoryID', 'groupName']],
      ['invTypeMaterials', ['typeID', 'materialTypeID', 'quantity']],
      ['dgmTypeAttributes', ['typeID', 'attributeID', 'valueInt', 'valueFloat']],
    ]) {
      const lines = [columns.join(',')];
      for (const row of db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).iterate()) {
        lines.push(columns.map((c) => (typeof row[c] === 'string' ? `"${row[c].replaceAll('"', '""')}"` : row[c] ?? '')).join(','));
      }
      writeFileSync(join(dir, `${table}.csv`), `${lines.join('\n')}\n`);
    }
  } finally { db.close(); }
}

function step(ctx, what, cmd, args, { cwd = ctx.root, env = ctx.env } = {}) {
  ctx.say(`building ${what}`);
  if (!ctx.run(cmd, args, { cwd, env })) throw new Refused(`building ${what} failed; the files may be partly rebuilt, fix the cause and run again`);
}

function rebuild(ctx, build, sde) {
  const node = (what, script, ...args) => step(ctx, what, process.execPath, [join(ctx.root, script), ...args]);
  step(ctx, 'the cynod engine pack', 'go', ['run', '.', '-sde', sde, '-out', '../../internal/engine/sdepack'],
    { cwd: join(ctx.root, 'cynod/tools/sdepack'), env: { ...ctx.env, GOWORK: 'off' } });
  node('host/data/sde.types', 'host/scripts/build-types-pack.mjs', '--sde', sde);
  node('host/data/sde.universe', 'host/scripts/build-universe-pack.mjs', '--sde', sde);
  node('the Intel ship list', 'plugins/intel/scripts/build-ships.mjs', '--sde', sde);
  node('the mining overlay tables', 'plugins/miningoverlay/scripts/gen-sde.mjs', '--sde', sde);
  const csv = mkdtempSync(join(tmpdir(), 'evecyno-game-data-csv-'));
  try {
    exportCsv(sde, csv);
    const [, , y, m, d] = BUILD.exec(build);
    node('the mining ledger ore tables', 'plugins/miningledger/scripts/gen-ores.mjs', '--in', csv, '--date', `${y}-${m}-${d}`, '--build', build);
  } finally { rmSync(csv, { recursive: true, force: true }); }
  const stale = DATA_PACKS.filter((pack) => readBuilds(pack, ctx.root).some(([, id]) => id !== build));
  if (stale.length) throw new Refused(`after the rebuild these packs do not name ${build}: ${stale.map((p) => p.name).join(', ')}`);
}

/** Moves the Industry engine pins to the data checkout's HEAD; returns what is missing instead when HEAD cannot carry them. */
function industry(ctx, build, sde) {
  const head = git(ctx.data, 'rev-parse', 'HEAD')?.trim();
  if (!head) return ['the data checkout is not a git checkout with a commit'];
  const golden = git(ctx.data, 'show', 'HEAD:industry/golden/golden.go') ?? '';
  // What HEAD holds: the pin this command has just written into the working tree does not count.
  const headPin = git(ctx.data, 'show', `HEAD:${PIN}`)?.trim();
  const packSha = /\bPinnedPackSHA\s*=\s*"([0-9a-f]{64})"/.exec(golden)?.[1];
  const version = /\bEngineVersion\s*=\s*"([^"]+)"/.exec(git(ctx.data, 'grep', '-h', '-E', '^const EngineVersion = "', 'HEAD', '--', 'industry') ?? '')?.[1];
  const listed = (git(ctx.data, 'ls-tree', '--name-only', 'HEAD', `industry/testdata/goldens/${build}/`) ?? '').split('\n');
  const absent = GOLDENS.filter((g) => !listed.includes(`industry/testdata/goldens/${build}/${g}.plan.json`));
  const dirty = (git(ctx.data, 'status', '--porcelain', '--', 'industry') ?? 'unknown').trim();
  const missing = [];
  if (headPin !== build) missing.push(`${PIN} at HEAD says ${headPin ?? 'nothing'}, it must be ${build}, committed with its goldens and PinnedPackSHA`);
  if (!packSha) missing.push('industry/golden/golden.go has no PinnedPackSHA');
  if (absent.length) missing.push(`industry/testdata/goldens/${build}/ lacks ${absent.map((g) => `${g}.plan.json`).join(', ')}`);
  if (dirty) missing.push(`the data checkout is not clean under industry/:\n${dirty}`);
  if (!version) missing.push('no EngineVersion constant under industry/');
  if (missing.length) return missing;

  const pins = readFileSync(join(ctx.root, INDUSTRY_FILES[0]), 'utf8');
  const old = (name) => {
    const v = new RegExp(`^const ${name} = '([^']+)';`, 'm').exec(pins)?.[1];
    if (!v) throw new Refused(`${INDUSTRY_FILES[0]} has no ${name}`);
    return v;
  };
  const moves = new Map([
    [old('DATA_COMMIT_FULL'), head], [old('DATA_COMMIT'), head.slice(0, 7)], [old('ENGINE_VERSION'), version],
    [old('SDE_BUILD'), build], [old('PACK_SHA256'), packSha],
  ]);
  const any = new RegExp([...moves.keys()].sort((a, b) => b.length - a.length).map((v) => v.replaceAll('.', '\\.')).join('|'), 'g');
  for (const path of INDUSTRY_FILES) {
    const file = join(ctx.root, path);
    writeFileSync(file, readFileSync(file, 'utf8').replace(any, (v) => moves.get(v)));
  }
  const env = { ...ctx.env, EVE_CYNO_DATA: ctx.data, EVE_CYNO_INDUSTRY_SDE: sde };
  for (const script of ['packages/industry-wasm/scripts/build.mjs', 'plugins/industry/scripts/make-warning-codes.mjs',
    'plugins/industry/scripts/make-plan-fixtures.mjs', 'plugins/industry/scripts/make-facilityterms-fixtures.mjs']) {
    step(ctx, script, process.execPath, [join(ctx.root, script)], { env });
  }
  return [];
}

export async function refresh(argv, { root = ROOT, env = process.env, log = console.log, run = runInherit } = {}) {
  const full = []; // the --report file: everything said, long lists in full
  const say = (line) => { full.push(line); log(line); };
  const [build, flag, report, ...rest] = argv;
  if (!BUILD.test(build ?? '') || (flag !== undefined && (flag !== '--report' || !report)) || rest.length) {
    log('usage: node scripts/refresh-game-data.mjs <build like 3857798_20261217> [--report <file>]');
    return 2;
  }
  const data = resolve(env.EVE_CYNO_DATA || join(root, '..', 'eve-cyno-data'));
  const ctx = { root, env, run, say, data };
  try {
    const pin = join(data, PIN);
    if (!existsSync(pin)) throw new Refused(`the data checkout has no ${PIN}; check out a commit of eve-cyno-data that has it (or set EVE_CYNO_DATA)`);
    const sde = fetchSde(ctx, build);
    const oldBuild = committedBuild(ctx);
    let oldSde;
    try { oldSde = fetchSde(ctx, oldBuild); } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(`!!! NO REPORT: the SDE of the committed build ${oldBuild} is neither cached nor fetchable, so nothing can be compared !!!`);
    }

    rebuild(ctx, build, sde);
    writeFileSync(pin, `${build}\n`);
    say(`${PIN} of the data checkout now says ${build}: commit it in eve-cyno-data`);

    if (oldSde && oldBuild === build) say(`the committed packs already name ${build}: nothing to compare`);
    else if (oldSde) {
      say(`Changes for a player, ${oldBuild} -> ${build}`);
      for (const { title, lines } of diffSde(oldSde, sde)) {
        const head = `== ${title} (${lines.length})`;
        full.push(head, ...lines.map((l) => `  ${l}`));
        log(head);
        for (const line of lines.slice(0, SHOWN)) log(`  ${line}`);
        if (lines.length > SHOWN) log(`  ... and ${lines.length - SHOWN} more${report ? ` (all in ${report})` : ''}`);
      }
    }

    const presets = presetDifferences(root, sde);
    say(presets.length ? '== plugins/assets reprocess-presets.ts differs from the SDE, correct it by hand' : 'plugins/assets reprocess-presets.ts matches the SDE');
    for (const line of presets) say(`  ${line}`);
    say('not rebuilt here: plugins/abyss/src/tables/npcs.generated.ts (tools/npcgen, from the data module dataset)');

    const missing = industry(ctx, build, sde);
    if (!missing.length) {
      say(`the Industry engine is pinned to eve-cyno-data HEAD for ${build}`);
      return 0;
    }
    say('!!! the Industry engine is left as it was. Missing:');
    for (const line of missing) say(`  ${line}`);
    say('Needed: reference results committed in eve-cyno-data, then run again.');
    return 3;
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    say(`REFUSED: ${e.message}`);
    return 1;
  } finally {
    if (report) writeFileSync(report, `${full.join('\n')}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await refresh(process.argv.slice(2));
