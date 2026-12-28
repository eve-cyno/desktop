// The request list of the oracle, built from pinned files only. `gen(call, raw)` is driven by the native side: `call` sends one
// client-shaped request and returns its parsed `result` (undefined for an error), `raw` sends a line the client has no method for.
// Every input file is read from the data module directory pinned by cynod/go.mod (`go list -m -f {{.Dir}}`), never from a sibling checkout.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const cynod = join(repo, 'cynod');
const engineData = join(cynod, 'internal', 'engine', 'testdata');
const DATA_MODULE = 'eve-cyno.dev/go/data';

export function pinnedDataDir() {
  const dir = execFileSync('go', ['-C', cynod, 'list', '-m', '-f', '{{.Dir}}', DATA_MODULE], { encoding: 'utf8', env: { ...process.env, GOFLAGS: '-mod=readonly', GOPROXY: 'off', GOWORK: 'off' } }).trim();
  if (!dir || !existsSync(dir)) throw new Error(`oracle: the pinned data module directory is missing (${DATA_MODULE}): ${dir}`);
  return dir;
}
function readJson(path, what) {
  if (!existsSync(path)) throw new Error(`oracle: ${what} is missing: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function loadInputs() {
  const data = pinnedDataDir();
  const corpus = readJson(join(data, 'testdata', 'golden', 'gofa', 'corpus.json'), 'the corpus');
  const golden = readJson(join(data, 'fit', 'solve', 'testdata', 'fixdown-golden.json'), 'the fix-down golden (case list only)');
  const vectors = readJson(join(data, 'fit', 'solve', 'testdata', 'acceptance-vectors.json'), 'the acceptance vectors');
  const profilesFile = readJson(join(engineData, 'solve', 'profiles.json'), 'profiles.json');
  const engineFits = readdirSync(join(engineData, 'fits')).filter((f) => f.endsWith('.eft')).sort()
    .map((f) => ({ name: f, text: readFileSync(join(engineData, 'fits', f), 'utf8') }));
  const refs = [1, 2, 3, 4, 5, 6].map((n) => {
    const p = join(engineData, 'solve', `ref${n}.eft`);
    if (!existsSync(p)) throw new Error(`oracle: ref${n}.eft is missing: ${p}`);
    return { n, text: readFileSync(p, 'utf8') };
  });
  return { corpus, golden, vectors, profilesFile, engineFits, refs, dataDir: data };
}

const pairs = (skills) => Object.entries(skills).map(([k, v]) => [Number(k), v]).sort((a, b) => a[0] - b[0]);
const typeIdsOf = (fit) => [...new Set([fit.hullTypeId, ...fit.modules.flatMap((m) => [m.typeId, m.chargeTypeId].filter(Boolean)), ...fit.drones.map((d) => d.typeId), ...fit.cargo.map((c) => c.typeId), ...fit.implants])].slice(0, 512);

/** Counts per category are recorded in `counts` by name. */
export async function gen(inputs, call, raw) {
  const counts = {};
  const tally = (cat) => { counts[cat] = (counts[cat] ?? 0) + 1; };
  const C = async (cat, method, params) => { tally(cat); return call(method, params, cat); };
  const R = async (cat, line) => { tally(cat); return raw(line, cat); };
  const { corpus, golden, vectors, profilesFile, engineFits, refs } = inputs;
  const profiles = Object.fromEntries(Object.entries(profilesFile.profiles).map(([k, v]) => [k, pairs(v.skills)]));
  const lv = (name, base) => ({ kind: 'levels', levels: profiles[name], ...(base ? { base } : {}) });

  // Catalogue first: implant sets give the implants the fit requests use.
  const sets = await C('catalogue', 'implantSets');
  const members = sets.sets.map((s) => s.members.map((m) => m.typeId));
  const modelled = sets.sets.find((s) => s.members.filter((m) => m.modelled).length >= 4);
  const implants = modelled.members.filter((m) => m.modelled).slice(0, 6).map((m) => m.typeId);
  await C('catalogue', 'info');
  for (const s of members) for (let i = 0; i < s.length; i += 10) await C('catalogue', 'implantBonuses', { implants: s.slice(i, i + 10) });
  const q = async (p) => C('catalogue', 'searchItems', p);
  await q({ query: 'rifter', limit: 20 });
  const ships = await q({ category: 'ship', limit: 50 });
  if (ships?.cursor) await q({ category: 'ship', limit: 50, cursor: ships.cursor });
  await q({ category: 'module', slot: 'high', metaGroups: [1, 2], limit: 40 });
  await q({ category: 'module', slot: 'low', fitsHull: 587, limit: 40 });
  await q({ category: 'charge', query: 'scourge', limit: 30 });
  await q({ category: 'drone', limit: 30 });
  await q({ category: 'implant', implantSlot: 3, limit: 40 });
  await q({ category: 'subsystem', subsystemSlot: 'core', limit: 30 });
  await q({ subsystemSlot: 'defensive', fitsHull: 29984, limit: 30 });
  await q({ slot: 'rig', limit: 25 });

  // Fits: corpus (12), then the engine's own fit files.
  const fits = [];
  for (const entry of corpus) {
    const p = await C('corpus', 'parse', { text: entry.eft });
    fits.push({ src: 'corpus', name: entry.name, eft: entry.eft, parsed: p.fits.find((f) => f.fit && f.fit.hullTypeId) });
  }
  for (const f of engineFits) {
    const p = await C('engineFits', 'parse', { text: f.text });
    for (const one of p.fits) if (one.fit && one.fit.hullTypeId) fits.push({ src: 'engineFits', name: f.name, parsed: one });
  }
  const levelsV = lv('fitIII').levels.slice(0, 20);
  const skillSets = [
    { kind: 'allV' }, { kind: 'allZero' },
    { kind: 'levels', levels: levelsV, base: 'allV' }, lv('fitIII', 'allZero'),
  ];
  for (const f of fits) {
    const cat = f.src;
    const fit = f.parsed.fit;
    for (const s of skillSets) {
      await C(cat, 'evaluate', { fit, skills: s });
      await C(cat, 'evaluate', { fit, skills: { ...s, implants } });
    }
    await C(cat, 'validate', { fit, skills: lv('fitIII', 'allZero'), options: { train: true } });
    await C(cat, 'validate', { fit, skills: lv('fitIII', 'allZero'), options: { train: false } });
    await C(cat, 'hash', { fit });
    await C(cat, 'render', { fit, name: f.parsed.name || 'oracle', format: 'eft' });
    const esi = await C(cat, 'toEsi', { fit, name: f.parsed.name || 'oracle', description: 'oracle fit' });
    if (esi) await C(cat, 'fromEsi', { fitting: esi.body });
    const ids = typeIdsOf(fit);
    await C(cat, 'requiredSkills', { typeIds: ids });
    await C(cat, 'canUse', { skills: lv('fitIII'), typeIds: ids });
    await C(cat, 'itemInfo', { typeIds: ids });
  }

  // Profiles x reference fits.
  const refFits = [];
  for (const r of refs) {
    const p = await C('profiles', 'parse', { text: r.text });
    refFits.push(p.fits[0].fit);
  }
  for (const [i, fit] of refFits.entries()) {
    void i;
    for (const name of Object.keys(profiles)) {
      await C('profiles', 'evaluate', { fit, skills: lv(name) });
      await C('profiles', 'validate', { fit, skills: lv(name) });
    }
  }

  // Solve matrix: the golden's case list, the policy of each kind from the acceptance vectors' fallback entries.
  const policyOf = Object.fromEntries(vectors.fallback.map((f) => [f.kind, f.policy]));
  const cases = Object.keys(golden.entries).sort();
  if (cases.length !== 96) throw new Error(`oracle: the fix-down golden lists ${cases.length} cases, expected 96`);
  for (const key of cases) {
    const [kind, ref, profile] = key.split('/');
    const n = Number(ref.replace('ref', ''));
    await C('solve', 'solve', { kind, fit: refFits[n - 1], skills: lv(profile), policy: policyOf[kind] });
  }
  const target = (h) => ({ hullTypeId: h });
  // One target per reference fit, in order: Rifter->Vexor, Vexor->Rifter, Cerberus->Megathron, Tengu->Rifter, Megathron->Vexor, Myrmidon->Megathron. No pair is the fit's own hull
  // (the allV convert below covers that), and the Vexor->Rifter pair goes over the wire.
  const CONVERT_TARGETS = [626, 587, 641, 587, 626, 641];
  for (const [i, fit] of refFits.entries()) {
    // One target per reference fit: a convert costs seconds on one wasm thread, and the oracle must fit its scope.
    await C('convert', 'solve', { kind: 'convert', fit, skills: lv('fitIII'), policy: policyOf.convert, target: target(CONVERT_TARGETS[i]) });
    await C('convert', 'solve', { kind: 'convert', fit, skills: { kind: 'allV' }, policy: policyOf.convert, target: target(fit.hullTypeId) });
    if (i === 2) await C('convert', 'solve', { kind: 'convert', fit, skills: lv('missiler'), policy: policyOf.convert, target: target(587) });
  }

  // Errors: bad params per method (through the client), then lines the client has no method for.
  const first = fits[0].parsed.fit;
  const badClient = {
    parse: [{}, { text: 5 }], render: [{}, { fit: 'x', name: 'n', format: 'eft' }], hash: [{}, { fit: first, bogus: 1 }],
    searchItems: [{}, { limit: 0 }, { limit: 5, category: 'nope' }], itemInfo: [{}, { typeIds: 'x' }],
    evaluate: [{}, { fit: first, skills: { kind: 'nope' } }], validate: [{}, { fit: first, skills: { kind: 'allV' }, options: { train: true } }],
    fromEsi: [{}, { fitting: { name: 1 } }], toEsi: [{}, { fit: first, name: 'x'.repeat(100), description: '' }],
    requiredSkills: [{}, { typeIds: [] }], canUse: [{}, { skills: { kind: 'allV' }, typeIds: 'x' }],
    solve: [{}, { kind: 'convert', fit: first, skills: { kind: 'allV' }, policy: policyOf.convert }], implantBonuses: [{}, { implants: [] }],
  };
  for (const [m, list] of Object.entries(badClient)) for (const p of list) await C('errors', m, p);
  let rawId = 9_000_000;
  const line = (method, params) => `{"id":${rawId++},"method":${JSON.stringify(method)}${params === undefined ? '' : `,"params":${params}`}}`;
  await R('errors', line('info', '{"bogus":1}'));
  await R('errors', line('implantSets', '{"bogus":1}'));
  await R('errors', line('noSuchMethod'));
  await R('errors', line('noSuchMethod', '{"a":1}'));
  await R('errors', `{"id":${rawId++},"method":"parse","params":{"text":"[Rifter, x`);
  await R('errors', 'not json at all');
  await R('errors', '{"id":"str","method":"info"}');
  await R('errors', `{"id":${rawId++},"method":"parse","params":{"text":"${'a'.repeat((4 << 20) + 16)}"}}`); // over rpc.MaxLineBytes: too_large
  await R('errors', line('hash', JSON.stringify({ fit: first }))); // the engine still serves after the oversized line
  return counts;
}
