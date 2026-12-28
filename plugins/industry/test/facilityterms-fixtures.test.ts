// The native FacilityTerms fixtures (test/fixtures/facilityterms, made by scripts/make-facilityterms-fixtures.mjs from the engine at the pinned
// data commit) hold the four facility expectations, and native.ndjson still equals the engine's answer to requests.ndjson.
// The equality check runs without Go: the WASM module of packages/industry-wasm/dist answers byte for byte as the native runner does (the
// native oracle). Without a built dist it falls back to `make-facilityterms-fixtures.mjs --check` (Go and the data checkout), and skips only
// when the data checkout is absent too. Asserts compare booleans, never a large value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixtures = join(root, 'test', 'fixtures', 'facilityterms');
const engine = join(root, '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
const nativeText = readFileSync(join(fixtures, 'native.ndjson'), 'utf8');
const requestText = readFileSync(join(fixtures, 'requests.ndjson'), 'utf8');
const linesOf = (t: string): string[] => t.split('\n').filter((l) => l !== '');

type Warning = { code: string; severity: string; typeId?: number; detail?: string };
type Row = { groupId: number; typeId: number; canBuild: boolean; warnings: Warning[]; material: { rigs: { typeId: number }[] }; time: { rigs: { typeId: number }[] } };
type Answer = { id: string; ok: boolean; result?: { rows?: Row[] } & Record<string, unknown>; error?: { code: string } };
const answers = new Map<string, Answer>(linesOf(nativeText).map((l) => { const a = JSON.parse(l) as Answer; return [a.id, a]; }));
const rowsOf = (id: string): Row[] => {
  const a = answers.get(id);
  assert.ok(a, `no answer ${id}`);
  assert.equal(a.ok, true, `${id} answered ok:false`);
  return a.result?.rows ?? [];
};
const codes = (r: Row): string[] => r.warnings.map((w) => w.code);
// The supercapital groups of the engine's hull rule: Titan 30, Supercarrier 659.
const SUPERCAP_GROUPS = new Set([30, 659]);

test('facilityterms fixtures: one answer per request, in order, and Info names the pins', async () => {
  const pins = (await import(pathToFileURL(engine).href)) as { ENGINE_VERSION: string; SDE_BUILD: string; PACK_SHA256: string };
  const req = linesOf(requestText).map((l) => (JSON.parse(l) as { id: string }).id);
  assert.equal(req.join(',') === [...answers.keys()].join(','), true, 'native.ndjson answers requests.ndjson line by line');
  const info = answers.get('info')?.result as { engineVersion: string; sdeBuild: string; packSha256: string } | undefined;
  assert.equal(info?.engineVersion === pins.ENGINE_VERSION, true);
  assert.equal(info?.sdeBuild === pins.SDE_BUILD, true);
  assert.equal(info?.packSha256 === pins.PACK_SHA256, true);
});

test('facilityterms fixtures: Catalog knows every rig the facilities use, at the hull rig size', () => {
  const cat = answers.get('catalog-rigs')?.result as { unknown: number[]; rigs: { typeId: number; size: number }[]; structures: { typeId: number; rigSize: number }[] };
  assert.equal(cat.unknown.length === 0, true, 'no unknown rig');
  const size = new Map(cat.structures.map((s) => [s.typeId, s.rigSize]));
  for (const l of linesOf(requestText)) {
    const r = JSON.parse(l) as { op: string; params: { facility?: { structureTypeId: number; rigTypeIds: number[] } } };
    if (r.op !== 'FacilityTerms') continue;
    const f = r.params.facility!;
    for (const id of f.rigTypeIds) {
      const rig = cat.rigs.find((x) => x.typeId === id);
      assert.equal(rig !== undefined && rig.size === size.get(f.structureTypeId), true, `rig ${id} fits ${f.structureTypeId}`);
    }
  }
});

test('facilityterms 1: Raitaru in null with three manufacturing rigs, ship filter: buildable rows, every rig applied somewhere', () => {
  const rows = rowsOf('raitaru-null-ships');
  assert.equal(rows.length > 0, true);
  assert.equal(rows.some((r) => r.canBuild), true);
  const applied = new Set(rows.flatMap((r) => [...r.material.rigs, ...r.time.rigs].map((x) => x.typeId)));
  for (const id of [37146, 37153, 43732]) assert.equal(applied.has(id), true, `rig ${id} applies to a ship row`);
});

test('facilityterms 2: Tatara in low with one reaction rig, one filter per reaction group: every row buildable with the rig', () => {
  for (const id of ['tatara-low-hybrid', 'tatara-low-biochemical', 'tatara-low-composite']) {
    const rows = rowsOf(id);
    assert.equal(rows.length > 0, true, id);
    assert.equal(rows.every((r) => !codes(r).includes('reaction_highsec')), true, id);
    assert.equal(rows.some((r) => r.canBuild && r.material.rigs.some((x) => x.typeId === 46496)), true, `${id}: the rig applies`);
  }
});

test('facilityterms 3: Sotiyo with the supercapital shipyard, upgrade unconfirmed: sov_upgrade_unconfirmed, never supercap_requires_sotiyo', () => {
  const rows = rowsOf('sotiyo-supercap-unconfirmed');
  const supers = rows.filter((r) => SUPERCAP_GROUPS.has(r.groupId));
  assert.equal(supers.length === 2, true, 'a Titan row and a Supercarrier row');
  for (const r of supers) {
    assert.equal(codes(r).includes('sov_upgrade_unconfirmed'), true, `group ${r.groupId}`);
    assert.equal(codes(r).includes('service_missing'), false, `group ${r.groupId}`);
    assert.equal(r.canBuild, true, `group ${r.groupId}`);
  }
  assert.equal(rows.every((r) => !codes(r).includes('supercap_requires_sotiyo')), true);
});

test('facilityterms 4: the same Sotiyo with services [] blocks the supercapitals with service_missing', () => {
  const rows = rowsOf('sotiyo-supercap-no-services');
  const supers = rows.filter((r) => SUPERCAP_GROUPS.has(r.groupId));
  assert.equal(supers.length === 2, true);
  for (const r of supers) {
    const w = r.warnings.find((x) => x.code === 'service_missing');
    assert.equal(w !== undefined && w.severity === 'blocking', true, `group ${r.groupId}`);
    assert.equal(r.canBuild, false, `group ${r.groupId}`);
  }
  assert.equal(rows.every((r) => !codes(r).includes('supercap_requires_sotiyo')), true);
  assert.equal(rows.every((r) => !codes(r).includes('sov_upgrade_unconfirmed')), true);
});

test('facilityterms fixtures: native.ndjson equals a fresh engine run of requests.ndjson', { timeout: 900_000 }, async (t) => {
  const h = await import(pathToFileURL(engine).href);
  if (!h.missingDist()) {
    const { client } = await h.realClient();
    let fresh = '';
    try {
      for (const line of linesOf(requestText)) fresh += (await client.raw(line)) + '\n';
    } finally {
      client.dispose();
    }
    const { firstDiff } = await import(pathToFileURL(join(dirname(engine), 'json-text.mjs')).href);
    const at: number = firstDiff(fresh, nativeText);
    assert.equal(at === -1, true, `the module answers differ from native.ndjson at byte ${at}`);
    return;
  }
  if (h.missingData()) { t.skip(`no dist and no data checkout: ${h.missingData()}`); return; }
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'make-facilityterms-fixtures.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status === 0, true, `--check exit ${r.status}: ${(r.stderr || '').slice(0, 400)}`);
});

test('facilityterms fixtures: the fixture files exist', () => {
  for (const f of ['requests.ndjson', 'native.ndjson', 'README.md']) assert.equal(existsSync(join(fixtures, f)), true, f);
});
