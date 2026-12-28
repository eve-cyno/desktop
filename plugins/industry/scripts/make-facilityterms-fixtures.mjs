// Makes the native FacilityTerms fixtures of the Facilities screen from the engine at the pinned data commit:
//   node plugins/industry/scripts/make-facilityterms-fixtures.mjs [--check]
// Reads test/fixtures/facilityterms/requests.ndjson, answers it with the native runner (built from a `git archive` export of the pinned
// eve-cyno-data commit with the pack from the SDE: nativeAnswers of packages/industry-wasm/test/helpers/engine.mjs, the native export code),
// checks the answers (the Info pins; every rig a facility names is a rig of the Catalog answer, at the hull's rig size, with a bonus row for
// the request's activity; every line ok), then writes native.ndjson and README.md next to it.
// --check writes nothing: exit 0 when both files equal the fresh run byte for byte, 1 when any byte differs.
// Env: EVE_CYNO_DATA, EVE_CYNO_INDUSTRY_SDE (as build.mjs). Exit 2 on a missing input (named), 1 on a failed check or step.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = join(root, 'test', 'fixtures', 'facilityterms');
const helpers = join(root, '..', '..', 'packages', 'industry-wasm', 'test', 'helpers');
const ENGINE_VERSION = '2.7.0';

const fail = (code, msg) => { console.error(`facilityterms-fixtures: ${msg}`); process.exit(code); };

const { DATA_COMMIT_FULL, SDE_BUILD, PACK_SHA256, missingData, missingSde, nativeAnswers, sdePath } = await import(pathToFileURL(join(helpers, 'engine.mjs')).href);
const { firstDiff } = await import(pathToFileURL(join(helpers, 'json-text.mjs')).href);

const check = process.argv.slice(2).includes('--check');
const why = missingData() || missingSde();
if (why) fail(2, `${why} (set EVE_CYNO_DATA and EVE_CYNO_INDUSTRY_SDE)`);
const requestFile = join(fixtures, 'requests.ndjson');
if (!existsSync(requestFile)) fail(2, `${requestFile} is missing`);

const lines = readFileSync(requestFile, 'utf8').split('\n').filter((l) => l !== '');
const requests = lines.map((l) => JSON.parse(l));
let answers;
try { answers = nativeAnswers(lines); } catch (e) { fail(1, `the native run failed: ${e.message}`); }
if (answers.length !== lines.length) fail(1, `${lines.length} requests, ${answers.length} answers`);
const parsed = answers.map((a) => JSON.parse(a)); // FacilityTerms values feed only row counts here; native.ndjson keeps the exact text
for (const [i, a] of parsed.entries()) {
  if (a.id !== requests[i].id || a.ok !== true) fail(1, `line ${i + 1} (${requests[i].id}) did not answer ok: ${answers[i].slice(0, 300)}`);
}
// The README prints small Catalog numbers only (ids, sizes, E4 bonuses): each must be a safe integer, so the parse cannot round it.
const safe = (v, what) => { if (v !== undefined && !Number.isSafeInteger(v)) fail(1, `${what} is not a safe integer: the README would print a rounded value`); };

const byId = new Map(parsed.map((a) => [a.id, a.result]));
const info = byId.get('info');
if (!info) fail(1, 'requests.ndjson has no "info" line');
if (info.engineVersion !== ENGINE_VERSION || info.sdeBuild !== SDE_BUILD || info.packSha256 !== PACK_SHA256) {
  fail(1, `Info ${info.engineVersion} ${info.sdeBuild} ${info.packSha256} is not the pin ${ENGINE_VERSION} ${SDE_BUILD} ${PACK_SHA256}`);
}
const catalog = byId.get('catalog-rigs');
if (!catalog) fail(1, 'requests.ndjson has no "catalog-rigs" line');
if (catalog.unknown.length) fail(1, `Catalog does not know the rigs ${catalog.unknown.join(', ')}`);
for (const s of catalog.structures) { safe(s.typeId, 'a structure typeId'); safe(s.rigSize, `rigSize of ${s.typeId}`); }
for (const r of catalog.rigs) {
  for (const k of ['typeId', 'size', 'highE4', 'lowE4', 'nullE4']) safe(r[k], `${k} of rig ${r.typeId}`);
  for (const s of r.sources) for (const k of ['activity', 'filterId', 'bonusE4']) safe(s[k], `${k} of a rig ${r.typeId} source`);
}
for (const x of catalog.filters) for (const v of [x.id, ...x.groups, ...x.categories]) safe(v, `a value of filter ${x.id}`);
for (const m of catalog.serviceModules) safe(m.typeId, 'a service module typeId');
const structures = new Map(catalog.structures.map((s) => [s.typeId, s]));
const rigs = new Map(catalog.rigs.map((r) => [r.typeId, r]));
const terms = requests.filter((r) => r.op === 'FacilityTerms');
const asked = new Set(requests.find((r) => r.id === 'catalog-rigs').params.rigTypeIds);
for (const r of terms) {
  const f = r.params.facility;
  const hull = structures.get(f.structureTypeId);
  if (!hull) fail(1, `${r.id}: structure ${f.structureTypeId} is not a Catalog structure`);
  for (const id of f.rigTypeIds) {
    const rig = rigs.get(id);
    if (!asked.has(id) || !rig) fail(1, `${r.id}: rig ${id} is not in the Catalog answer (add it to the catalog-rigs line)`);
    if (rig.size !== hull.rigSize) fail(1, `${r.id}: rig ${id} is size ${rig.size}, ${hull.name} takes size ${hull.rigSize}`);
    if (!rig.sources.some((s) => s.activity === r.params.activity)) fail(1, `${r.id}: rig ${id} has no bonus row for activity ${r.params.activity}`);
  }
}

// README.md: generated, so --check holds it to the same run.
const filters = new Map(catalog.filters.map((x) => [x.id, x]));
const md = [];
md.push('# FacilityTerms native fixtures', '');
md.push('Generated by `plugins/industry/scripts/make-facilityterms-fixtures.mjs`; do not edit by hand. `native.ndjson` is the native',
  "runner's answer to `requests.ndjson`, one line per request, in order. The Facilities screen tests read the expected terms from it;",
  '`test/facilityterms-fixtures.test.ts` asserts the four facility expectations and that the file still equals a fresh engine run.', '');
md.push('Regenerate: `node plugins/industry/scripts/make-facilityterms-fixtures.mjs`; verify: the same with `--check` (exit 0 equal, 1 changed,',
  '2 missing input). It needs the eve-cyno-data checkout (`EVE_CYNO_DATA`), the SDE of the pinned build (`EVE_CYNO_INDUSTRY_SDE`) and Go.', '');
md.push('## Pins', '');
md.push(`- Data commit: \`${DATA_COMMIT_FULL}\` (eve-cyno-data, exported with \`git archive\`, never built in place)`);
md.push(`- Engine version: \`${info.engineVersion}\``);
md.push(`- SDE build: \`${info.sdeBuild}\``);
md.push(`- Pack hash (SHA-256 of the uncompressed pack JSON, from Info): \`${info.packSha256}\``, '');
md.push('## Facilities', '');
md.push('| Request | Structure | Security | Rigs | Activity | Filter | Services | sovUpgradeConfirmed | Rows |', '|---|---|---|---|---|---|---|---|---|');
for (const r of terms) {
  const f = r.params.facility;
  const flt = filters.get(r.params.filterId);
  md.push(`| \`${r.id}\` | ${f.structureTypeId} ${structures.get(f.structureTypeId).name} | ${f.security} | ${f.rigTypeIds.join(', ') || 'none'} | ${r.params.activity} | ` +
    `${r.params.filterId} ${flt ? flt.name : '?'} | ${f.services === undefined ? 'not judged' : `[${f.services.join(', ')}]`} | ${f.sovUpgradeConfirmed === undefined ? 'unset' : f.sovUpgradeConfirmed} | ${byId.get(r.id).rows.length} |`);
}
md.push('');
md.push('Expectations (asserted by the test): the Raitaru applies each of its three rigs to some ship row; the Tatara applies its rig to',
  'every reaction filter and no row is `reaction_highsec`; the Sotiyo with `services: [35877]` and the upgrade unconfirmed gives the Titan',
  '(group 30) and Supercarrier (group 659) rows `sov_upgrade_unconfirmed` and no `service_missing`, buildable, and no row has',
  '`supercap_requires_sotiyo`; the same Sotiyo with `services: []` blocks those rows with `service_missing`. The Catalog has no',
  'supercapital filter: the supercapital requests use filter 3 (Ships), whose rows include groups 30 and 659.', '');
md.push('## Catalog answers (the `catalog-rigs` line)', '');
md.push(`Requested rig ids: ${[...asked].join(', ')}; unknown: ${catalog.unknown.length ? catalog.unknown.join(', ') : 'none'}.`, '');
md.push('| Rig | Name | Size | highE4 | lowE4 | nullE4 | Bonus rows (activity kind filter bonusE4) |', '|---|---|---|---|---|---|---|');
for (const rig of catalog.rigs) {
  md.push(`| ${rig.typeId} | ${rig.name} | ${rig.size} | ${rig.highE4 ?? ''} | ${rig.lowE4 ?? ''} | ${rig.nullE4 ?? ''} | ${rig.sources.map((s) => `${s.activity} ${s.kind} ${s.filterId} ${s.bonusE4}`).join('; ')} |`);
}
md.push('');
md.push('| Structure | Name | Rig size |', '|---|---|---|');
for (const s of catalog.structures) md.push(`| ${s.typeId} | ${s.name} | ${s.rigSize} |`);
md.push('');
md.push('| Filter | Name | Groups | Categories |', '|---|---|---|---|');
for (const id of [...new Set(terms.map((r) => r.params.filterId))].sort((a, b) => a - b)) {
  const x = filters.get(id);
  md.push(`| ${id} | ${x.name} | ${x.groups.join(', ')} | ${x.categories.join(', ')} |`);
}
md.push('');
md.push('| Service module | Name | Role |', '|---|---|---|');
for (const m of catalog.serviceModules) md.push(`| ${m.typeId} | ${m.name} | ${m.role} |`);
md.push('');

const files = { 'native.ndjson': answers.map((a) => `${a}\n`).join(''), 'README.md': md.join('\n') };
if (check) {
  let bad = 0;
  for (const [name, fresh] of Object.entries(files)) {
    const p = join(fixtures, name);
    const old = existsSync(p) ? readFileSync(p, 'utf8') : null;
    const at = old === null ? 0 : firstDiff(old, fresh);
    if (at !== -1) { bad++; console.error(`facilityterms-fixtures: ${name} differs from a fresh run at byte ${at}`); }
  }
  if (bad) process.exit(1);
  console.log(`facilityterms-fixtures: --check ok (${lines.length} lines, ${DATA_COMMIT_FULL.slice(0, 7)}, ${SDE_BUILD}, SDE ${sdePath()})`);
} else {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(fixtures, name), text);
  console.log(`facilityterms-fixtures: wrote native.ndjson and README.md (${lines.length} lines)`);
}
