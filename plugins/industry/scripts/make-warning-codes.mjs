// Makes test/fixtures/engine/warnings.json, the engine's warning-code registry that the Review labels are checked against:
//   EVE_CYNO_DATA=<eve-cyno-data checkout> node plugins/industry/scripts/make-warning-codes.mjs [--check]
// The codes come from the engine's frozen registry industry/testdata/goldens/shapes/warnings.json (the engine's own test checks it
// against warningSeverity in industry/plan_result.go and every emit site), and the engine version from the shipped engine's
// MANIFEST.json. --check writes nothing: exit 0 when the file equals a fresh run byte for byte, 1 when any byte differs.
// Exit 2 on a missing input (named).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test', 'fixtures', 'engine', 'warnings.json');
const manifest = join(root, '..', '..', 'packages', 'industry-wasm', 'dist', 'MANIFEST.json');
const fail = (code, msg) => { console.error(`warning-codes: ${msg}`); process.exit(code); };

const data = process.env.EVE_CYNO_DATA;
if (!data) fail(2, 'EVE_CYNO_DATA is not set');
const golden = join(data, 'industry', 'testdata', 'goldens', 'shapes', 'warnings.json');
if (!existsSync(golden)) fail(2, `${golden} is missing`);
if (!existsSync(manifest)) fail(2, `${manifest} is missing`);

const codes = JSON.parse(readFileSync(golden, 'utf8'));
const { engineVersion } = JSON.parse(readFileSync(manifest, 'utf8'));
const sorted = Object.fromEntries(Object.keys(codes).sort().map((k) => [k, codes[k]]));
const text = `${JSON.stringify({ engineVersion, source: 'eve-cyno-data industry/testdata/goldens/shapes/warnings.json', codes: sorted }, null, 2)}\n`;

if (process.argv.slice(2).includes('--check')) {
  const now = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (now !== text) fail(1, `${out} differs from the engine registry; run without --check`);
  process.exit(0);
}
writeFileSync(out, text);
console.log(`warning-codes: ${Object.keys(sorted).length} codes of engine ${engineVersion} -> ${out}`);
