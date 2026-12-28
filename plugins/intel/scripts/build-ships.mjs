// Builds the plugin's ship table (static/ships.json) from an SDE sqlite file.
//   node plugins/intel/scripts/build-ships.mjs --sde <sde.sqlite>   write static/ships.json
//   node plugins/intel/scripts/build-ships.mjs --check              verify the committed table is well formed
// The build id is read from "<sde>.build" (one line, ^\d+_\d{8}$). The output is deterministic: no time, fixed key order, one ship per line.
// Any failure exits 1 and writes nothing. Messages carry counts, never a path.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'static', 'ships.json');
const MIN_SHIPS = 400;
const USAGE = 'usage: build-ships.mjs --sde <sde.sqlite> | --check';

class Fail extends Error {}
const fail = (msg) => { throw new Fail(msg); };

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--check') return { check: true, sde: null };
  if (argv.length === 2 && argv[0] === '--sde') return { check: false, sde: resolve(argv[1]) };
  return fail(USAGE);
}

function readBuild(sde) {
  let text;
  try { text = readFileSync(`${sde}.build`, 'utf8'); } catch { fail('no build file next to the SDE'); }
  const line = text.replace(/\r?\n$/, '');
  if (!/^\d+_\d{8}$/.test(line)) fail('build file is not one line of the form <number>_<yyyymmdd>');
  return line;
}

function validate(t) {
  if (t === null || typeof t !== 'object' || t.format !== 1 || typeof t.build !== 'string' || !/^\d+_\d{8}$/.test(t.build) || !Array.isArray(t.ships)) fail('not a format 1 ship table');
  if (t.ships.length < MIN_SHIPS) fail(`only ${t.ships.length} ships`);
  let last = 0;
  for (const s of t.ships) {
    if (!Array.isArray(s) || s.length !== 3 || !Number.isInteger(s[0]) || s[0] <= last || typeof s[1] !== 'string' || s[1] === '' || typeof s[2] !== 'string' || s[2] === '') fail('a bad ship row');
    last = s[0];
  }
}

async function build(sde) {
  const buildId = readBuild(sde);
  const { DatabaseSync } = await import('node:sqlite');
  let db;
  try { db = new DatabaseSync(sde, { readOnly: true }); } catch { fail('cannot open the SDE'); }
  try {
    const rows = db.prepare(`SELECT t.typeID, t.typeName, g.groupName FROM invTypes t JOIN invGroups g ON g.groupID = t.groupID
      WHERE g.categoryID = 6 AND t.published = 1 AND t.typeName <> '' ORDER BY t.typeID`).all();
    return { format: 1, build: buildId, ships: rows.map((r) => [Number(r.typeID), String(r.typeName), String(r.groupName)]) };
  } finally { db.close(); }
}

function serialize(t) {
  return `{"format":1,"build":${JSON.stringify(t.build)},"ships":[\n${t.ships.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.check) {
    if (!existsSync(OUT)) fail('the ship table is missing');
    let t;
    try { t = JSON.parse(readFileSync(OUT, 'utf8')); } catch { fail('the ship table is not JSON'); }
    validate(t);
    if (serialize(t) !== readFileSync(OUT, 'utf8')) fail('the ship table is not in the generated form');
    console.log(`ships: ok, ${t.ships.length} ships, build ${t.build}`);
    return;
  }
  const t = await build(a.sde);
  validate(t);
  const tmp = `${OUT}.tmp`;
  try { writeFileSync(tmp, serialize(t)); renameSync(tmp, OUT); } catch { rmSync(tmp, { force: true }); fail('cannot write the ship table'); }
  console.log(`ships: wrote ${t.ships.length} ships, build ${t.build}`);
}

main().catch((e) => { console.error(`ships: ${e instanceof Fail ? e.message : 'failed'}`); process.exit(1); });
