// Facilities model, terms and formatting. The expected strings come from an INDEPENDENT formatter written below from the definition of
// the rule (a percent with one decimal, half away from zero, from the factors of native.ndjson); it imports nothing from src/facilities/format.
// Asserts compare strings and booleans, never a large or cyclic object.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { WarningNote } from '../src/facilities/format.js';
import { storeMessageText } from '../src/facilities/format.js';
import { bonus, bonusCells, costCell, divRoundHalfAway, ratioBonus, rowNotes, warningNote, blocks, HANDLED_CODES } from '../src/facilities/format.js';
import { forProfile, termsFor } from '../src/facilities/terms.js';
import { mergeStructures } from '../src/facilities/corpmerge.js';
import { resetReadersForTests } from '../src/facilities/corp.js';
import { FAILED_MAX, FAILED_WINDOW_MS, closeSlot, monotonic, takeSlot } from '../src/facilities/budget.js';
import type { Slot } from '../src/facilities/budget.js';

// The failed-answer window (budget.ts) and the security cache are module state: each test starts with them empty, whatever ran before.
beforeEach(resetReadersForTests);
import { big } from '../src/facilities/model.js';
import type { Catalog, FacilityProfile, TermsResult, TermsRow, TermsWarning } from '../src/facilities/model.js';
import { fakeEngine, nativeLines, parseAnswer, requestLines } from './fakes/engine.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const engineHelper = join(root, '..', '..', 'packages', 'industry-wasm', 'test', 'helpers', 'engine.mjs');
const natives = new Map(nativeLines().map((l) => { const a = parseAnswer(l); return [a.id, a]; }));
const termsIds = ['raitaru-null-ships', 'tatara-low-hybrid', 'tatara-low-biochemical', 'tatara-low-composite', 'sotiyo-supercap-unconfirmed', 'sotiyo-supercap-no-services'];
const rowsOf = (id: string): TermsRow[] => (natives.get(id)!.result as TermsResult).rows;
type RigCat = { typeId: number; highE4: number; lowE4: number; nullE4: number; sources: { activity: number; kind: string; bonusE4: number }[] };
const catalog = natives.get('catalog-rigs')!.result as Omit<Catalog, 'rigs'> & { rigs: RigCat[] };

// ---- the independent formatter -------------------------------------------------------------------------------------------------------------
// bonus % = (structureE4/1e4 * prod(rigFactorsE10_i/1e10) - 1) * 100. Computed on the exact rational n/d with d = 1e4 * 1e10^k, as a decimal
// string: the magnitude |n-d|*1000/d is rounded to the nearest integer tenth, a tie going up in magnitude (half away from zero), by comparing
// the doubled remainder, and the sign is kept apart. Zero shows no sign.
function refPct(structure: bigint, factors: bigint[]): string {
  let n = structure, d = 10n ** 4n;
  for (const f of factors) { n = n * f; d = d * 10n ** 10n; }
  const diff = n - d;
  const mag = diff < 0n ? d - n : diff;
  const scaled = mag * 1000n;
  let t = scaled / d;
  if (2n * (scaled - t * d) >= d) t = t + 1n;
  const sign = diff < 0n && t !== 0n ? '−' : '';
  return sign + String(t / 10n) + '.' + String(t % 10n) + '%';
}
const ref = (b: { structureE4: number | bigint; rigFactorsE10: (number | bigint)[] }): string => refPct(BigInt(b.structureE4), b.rigFactorsE10.map((f) => BigInt(f)));

test('the independent formatter agrees with the board on hand values', () => {
  assert.equal(refPct(9900n, []), '−1.0%');
  assert.equal(refPct(7000n, []), '−30.0%');
  assert.equal(refPct(7500n, [8000000000n]), '−40.0%');
  assert.equal(refPct(10000n, []), '0.0%');
});

// ---- fixture facilities --------------------------------------------------------------------------------------------------------------------
for (const id of termsIds) {
  test(`facilities ${id}: every row's Material and Time cell equals the independent formatter on native.ndjson`, () => {
    const rows = rowsOf(id);
    assert.equal(rows.length > 0, true);
    let rigged = 0;
    for (const r of rows) {
      assert.equal(bonus(r.material), ref(r.material), `${id} ${r.typeId} material`);
      assert.equal(bonus(r.time), ref(r.time), `${id} ${r.typeId} time`);
      if (r.material.rigFactorsE10.length + r.time.rigFactorsE10.length > 0) rigged++;
      const cells = bonusCells(r);
      assert.equal(cells.material === (r.canBuild ? ref(r.material) : '—'), true);
      assert.equal(cells.time === (r.canBuild ? ref(r.time) : '—'), true);
    }
    if (id.startsWith('tatara') || id === 'raitaru-null-ships') assert.equal(rigged > 0, true, 'some row carries a rig factor');
  });
}

test('facilities: pinned cells of the fixtures (hand-computed from the factors, so a wrong formula cannot agree with itself)', () => {
  const sotiyo = rowsOf('sotiyo-supercap-unconfirmed')[0]!;
  assert.equal(bonus(sotiyo.material), '−1.0%');
  assert.equal(bonus(sotiyo.time), '−30.0%');
  const tatara = rowsOf('tatara-low-hybrid')[0]!;
  assert.equal(bonus(tatara.material), '−2.0%');
  assert.equal(bonus(tatara.time), '−40.0%');
  // Raitaru, null, the medium-ship rig rows: 0.99 * 0.958 and 0.85 * 0.496
  const rg = rowsOf('raitaru-null-ships').filter((r) => r.material.rigFactorsE10.length === 1);
  assert.equal(rg.length > 0, true);
  assert.equal(rg.every((r) => bonus(r.material) === '−5.2%'), true);
  const rt = rowsOf('raitaru-null-ships').filter((r) => r.time.rigFactorsE10.length === 1);
  assert.equal(rt.length > 0 && rt.every((r) => bonus(r.time) === '−57.8%'), true);
});

test('facilities: the rig goldens 37146, 37153, 43732, 46496 in null, low and high security', () => {
  const sec = { high: 'highE4', low: 'lowE4', null: 'nullE4' } as const;
  const structure: Record<number, bigint> = { 37146: 9900n, 37153: 8500n, 43732: 9900n, 46496: 10000n };
  const want: Record<string, string> = {};
  for (const id of [37146, 37153, 43732, 46496]) {
    const rig = catalog.rigs.find((r) => r.typeId === id)!;
    for (const [s, key] of Object.entries(sec)) {
      const mult = BigInt(rig[key]); // ten-thousandths
      for (const src of rig.sources.filter((x) => x.kind === 'material' || x.kind === 'time')) {
        // an engine rig factor is 1e10 plus the bonus (percent * 1e4) times the security multiplier: -20000 * 21000 = -4.2e8 of 1e10
        const f = 10n ** 10n + BigInt(src.bonusE4) * mult;
        const st = src.kind === 'time' ? (id === 46496 ? 7500n : 8500n) : structure[id]!;
        const cell = bonus({ structureE4: st, rigFactorsE10: [f] });
        want[`${id}/${s}/${src.kind}`] = cell;
        assert.equal(cell, refPct(st, [f]), `${id} ${s} ${src.kind}`);
      }
    }
  }
  // null security: the engine's own factors in the fixture must give the same strings as the definition above
  for (const r of rowsOf('raitaru-null-ships')) for (const k of ['material', 'time'] as const) {
    const b = r[k];
    if (b.rigFactorsE10.length === 1) assert.equal(bonus(b) === ref(b), true);
  }
  assert.equal(want['37146/null/material'], '−5.2%');
  assert.equal(want['37146/low/material'], '−4.8%');
  assert.equal(want['37146/high/material'], '−3.0%');
  assert.equal(want['37153/null/time'], '−57.8%');
  assert.equal(want['46496/low/time'] !== undefined && want['46496/null/material'] !== undefined, true);
});

test('facilities: rig factors of the fixtures match the definition (1e10 plus the bonus times the security multiplier)', () => {
  for (const r of rowsOf('raitaru-null-ships')) for (const k of ['material', 'time'] as const) {
    for (let i = 0; i < r[k].rigs.length && r[k].rigFactorsE10.length === r[k].rigs.length; i++) {
      const f = BigInt(r[k].rigFactorsE10[i]!), b = BigInt(r[k].rigs[i]!.bonusE4), sec = BigInt(r[k].securityE4);
      assert.equal(f === 10n ** 10n + b * sec, true);
    }
  }
});

// ---- bigint -------------------------------------------------------------------------------------------------------------------------------
test('facilities: an int64 above 2^53 reaches the rendered string unchanged (bigint, never Number)', () => {
  assert.equal(9007199254740993n === 2n ** 53n + 1n, true);
  assert.equal(Number(9007199254740993n) === 9007199254740992, true, 'a Number would have lost the last digit');
  // structureE4 = 2^53 + 1 alone: bonus = ((2^53+1) - 1e4) / 1e4 * 100 percent = 90071992547309.9% (digits worked by hand from 9007199254740993)
  const s = bonus({ structureE4: 9007199254740993n, rigFactorsE10: [] });
  assert.equal(s, '90071992547309.9%');
  assert.equal(s, refPct(9007199254740993n, []));
  // a rig factor of fixture size: E10 above 2^53 survives the client's reviver as a bigint and stays exact in the string
  const line = '{"id":"x","ok":true,"result":{"b":{"structureE4":9900,"rigFactorsE10":[9007199254740993]}}}';
  const a = parseAnswer(line).result as { b: { structureE4: number; rigFactorsE10: (number | bigint)[] } };
  assert.equal(typeof a.b.rigFactorsE10[0] === 'bigint', true);
  assert.equal(String(a.b.rigFactorsE10[0]), '9007199254740993');
  const cell = bonus(a.b);
  assert.equal(cell, refPct(9900n, [9007199254740993n]));
  // 0.99 * 900719.9254740993 - 1 = 891711.7262193583 -> *100 = 89171172.62193583 % -> 89171172.6%
  assert.equal(cell, '89171172.6%');
  // the last digit decides the rounding here: (9007199254741505 - 1e4) / 10 ends in exactly .5 of a tenth (a tie, away from zero: up), while the double
  // nearest to it, ...1504, ends in .4 (down)
  const edge = 9007199254741505n;
  assert.equal(BigInt(Number(edge)) === 9007199254741504n, true);
  assert.equal(bonus({ structureE4: edge, rigFactorsE10: [] }), '90071992547315.1%');
  assert.equal(bonus({ structureE4: BigInt(Number(edge)), rigFactorsE10: [] }), '90071992547315.0%');
  assert.equal(big(9007199254740993n) === 9007199254740993n, true);
  assert.throws(() => big(9007199254740992 + 2), RangeError);
  assert.throws(() => big(1.5), RangeError);
});

// ---- rounding ------------------------------------------------------------------------------------------------------------------------------
test('facilities: rounding is half away from zero to one decimal, at the .05 boundaries, both signs', () => {
  const E10 = 10n ** 10n;
  const at = (diffE18: bigint): string => ratioBonus(10n ** 18n + diffE18, 10n ** 18n);
  // factor = 1e8 * rigFactor/1e18 with structure 10000: a rig factor of E10 + k moves the bonus by k * 1e-8 percent... use ratioBonus directly
  assert.equal(at(5n * 10n ** 14n), '0.1%');        // +0.05% -> +0.1%
  assert.equal(at(5n * 10n ** 14n - 1n), '0.0%');   // just under +0.05%
  assert.equal(at(-5n * 10n ** 14n), '−0.1%'); // -0.05% -> -0.1% (half up would give 0.0)
  assert.equal(at(-5n * 10n ** 14n + 1n), '0.0%');  // just above -0.05%: zero has no sign
  assert.equal(at(15n * 10n ** 14n), '0.2%');
  assert.equal(at(-15n * 10n ** 14n), '−0.2%');
  assert.equal(at(25n * 10n ** 14n), '0.3%');
  assert.equal(at(-25n * 10n ** 14n), '−0.3%');
  // through bonus(): structure 10000, one rig factor E10 + 5e6 (= +0.05%) and E10 - 5e6
  assert.equal(bonus({ structureE4: 10000n, rigFactorsE10: [E10 + 5_000_000n] }), '0.1%');
  assert.equal(bonus({ structureE4: 10000n, rigFactorsE10: [E10 - 5_000_000n] }), '−0.1%');
  assert.equal(bonus({ structureE4: 10000n, rigFactorsE10: [E10 - 4_999_999n] }), '0.0%');
  // the reference agrees
  assert.equal(refPct(10000n, [E10 - 5_000_000n]), '−0.1%');
  assert.equal(refPct(10000n, [E10 + 5_000_000n]), '0.1%');
  assert.equal(divRoundHalfAway(-5n, 10n), -1n);
  assert.equal(divRoundHalfAway(5n, 10n), 1n);
  assert.equal(divRoundHalfAway(-4n, 10n), 0n);
});

// ---- warnings ------------------------------------------------------------------------------------------------------------------------------
const codesOf = (r: TermsRow): string[] => r.warnings.map((w) => w.code);

test('facilities: sov_upgrade_unconfirmed warns and does not block; service_missing blocks', () => {
  const supers = rowsOf('sotiyo-supercap-unconfirmed').filter((r) => r.groupId === 30 || r.groupId === 659);
  assert.equal(supers.length, 2);
  for (const r of supers) {
    const w = r.warnings.find((x) => x.code === 'sov_upgrade_unconfirmed')!;
    assert.equal(blocks(w), false);
    assert.equal(r.canBuild, true);
    assert.equal(rowNotes(r).some((n) => n.code === 'sov_upgrade_unconfirmed' && n.kind === 'warn' && n.hook === 'result-warn'), true);
    assert.equal(rowNotes(r).some((n) => n.kind === 'bad'), false);
  }
  const blocked = rowsOf('sotiyo-supercap-no-services').filter((r) => r.groupId === 30 || r.groupId === 659);
  for (const r of blocked) {
    const w = r.warnings.find((x) => x.code === 'service_missing')!;
    assert.equal(blocks(w), true);
    assert.equal(r.canBuild, false);
    assert.equal(bonusCells(r).material, '—');
    assert.equal(rowNotes(r)[0]!.kind, 'bad');
  }
});

test('facilities: every warning code in native.ndjson maps to a message, with the board\'s exact strings for the board\'s codes', () => {
  const seen = new Map<string, TermsWarning>();
  for (const id of termsIds) for (const r of rowsOf(id)) for (const w of r.warnings) seen.set(w.code, w);
  assert.equal([...seen.keys()].sort().join(','), 'capital_requires_35881,rig_filter_excludes,rule_unverified,service_missing,sov_upgrade_unconfirmed,supercap_requires_sotiyo,time_skills_unset');
  for (const w of seen.values()) { const n = warningNote(w); assert.equal(n.title.length > 0 && n.code === w.code, true, w.code); }
  assert.equal(warningNote(seen.get('supercap_requires_sotiyo')!).title, 'No facility can build the hull');
  assert.equal(warningNote(seen.get('supercap_requires_sotiyo')!).hook, 'rule-supercap');
  assert.equal(warningNote(seen.get('supercap_requires_sotiyo')!).text.startsWith('A titan or supercarrier needs a Sotiyo with Standup Supercapital Shipyard I (35877), in a system with the Supercapital Construction Facilities upgrade (81623).'), true);
  assert.equal(warningNote(seen.get('sov_upgrade_unconfirmed')!).title, 'Sovereignty upgrade not confirmed');
  assert.equal(warningNote(seen.get('rule_unverified')!).title, 'Not yet confirmed in game');
  assert.equal(warningNote(seen.get('rule_unverified')!).hook, 'result-unverified');
  assert.equal(warningNote(seen.get('capital_requires_35881')!).title, 'Cannot build');
  const ov = warningNote({ code: 'rig_overlap', severity: 'warn' });
  assert.equal(ov.title, 'Two rigs apply to the same product group');
  assert.equal(ov.hook, 'rule-rig-overlap');
  assert.equal(ov.text.includes('Not verified in game yet'), true);
  // the engine default is multiply, the board's "adds" is a known divergence
  assert.equal(ov.text.includes('multiply by default') && !/\badds\b|\bsum\b/.test(ov.text), true);
  // an unknown code keeps its code and the engine's detail, and never gets an info state (the board has bad and warn only)
  const other = warningNote({ code: 'brand_new_code', severity: 'info', detail: 'd' });
  assert.equal(other.kind === 'warn' && other.title === 'A check on this facility needs a look' && other.text === 'd' && other.code === 'brand_new_code', true);
  assert.equal(warningNote({ code: 'brand_new_code', severity: 'warn' }).title.includes('brand_new_code'), false);
  assert.equal(warningNote({ code: 'time_skills_unset', severity: 'warn' }).title, 'Some skill levels are not set');
  assert.equal(warningNote({ code: 'brand_new_code', severity: 'blocking' }).kind, 'bad');
});

test('facilities: every code in native.ndjson is decided explicitly; time_skills_unset is not shown; rig_filter_excludes is a warn chip', () => {
  const codes = new Set<string>();
  const notes: WarningNote[] = [];
  for (const id of termsIds) for (const r of rowsOf(id)) { for (const w of r.warnings) codes.add(w.code); notes.push(...rowNotes(r)); }
  for (const c of codes) assert.equal(HANDLED_CODES.has(c), true, `${c} has no explicit mapping`);
  assert.equal(codes.has('time_skills_unset'), true);
  assert.equal(notes.some((n) => n.code === 'time_skills_unset'), false);
  assert.equal(notes.every((n) => n.kind === 'bad' || n.kind === 'warn'), true);
  const rf = notes.find((n) => n.code === 'rig_filter_excludes')!;
  assert.equal(rf.kind === 'warn' && rf.hook === 'result-warn' && rf.title === 'No installed rig covers this product' && rf.text.includes('no installed rig applies'), true);
});

test('facilities: chip titles are the board\'s ("Cannot build: needs a Sotiyo", "no reactor service", "no manufacturing service")', () => {
  const html = readFileSync(join(root, 'design', 'plugin-industry-facilities.html'), 'utf8');
  for (const s of ["why='needs a Sotiyo'", "why='no reactor service'", "why='no manufacturing service'"]) assert.equal(html.includes(s), true, s);
  const w = (code: string, detail: string): TermsWarning => ({ code, severity: 'blocking', detail });
  assert.equal(warningNote(w('service_missing', 'the facility lacks the service module Manufacturing Plant (type 35878)')).title, 'Cannot build: no manufacturing service');
  assert.equal(warningNote(w('service_missing', 'the facility lacks the service module Composite Reactor (type 45537)')).title, 'Cannot build: no reactor service');
  assert.equal(warningNote(w('reaction_highsec', 'x')).title, 'Cannot build');
  const sup = rowNotes({ warnings: [w('supercap_requires_sotiyo', 'd')] })[0]!;
  assert.equal(sup.title === 'Cannot build: needs a Sotiyo' && sup.hook === 'result-can' && sup.kind === 'bad', true);
});

test('facilities: the board\'s messages are still the board\'s strings (snapshot cross-check)', () => {
  const html = readFileSync(join(root, 'design', 'plugin-industry-facilities.html'), 'utf8');
  for (const s of ['No facility can build the hull', 'rig_overlap: two rigs apply to the same product group', 'Not yet confirmed in game', 'sov_upgrade_unconfirmed',
    'A titan or supercarrier needs a Sotiyo with Standup Supercapital Shipyard I (35877), in a system with the Supercapital Construction Facilities upgrade (81623).']) {
    assert.equal(html.includes(s), true, s);
  }
});

// ---- cost column ---------------------------------------------------------------------------------------------------------------------------
test('facilities: the Job cost cell reads the Catalog structures[].costE4', () => {
  assert.equal(costCell(catalog, 35825), '−3.0%');
  assert.equal(costCell(catalog, 35826), '−4.0%');
  assert.equal(costCell(catalog, 35827), '−5.0%');
  assert.equal(costCell(catalog, 35836), '0.0%');
  assert.equal(costCell(catalog, 35827, false), '—');
  assert.equal(costCell(catalog, 1), '—');
  for (const s of catalog.structures) assert.equal(costCell(catalog, s.typeId) === (BigInt(s.costE4) === 0n ? '0.0%' : refPct(BigInt(s.costE4), [])), true);
});

// ---- terms.forProfile ----------------------------------------------------------------------------------------------------------------------
const profile = (o: Partial<FacilityProfile> = {}): FacilityProfile => ({
  id: 'p1', label: 'x', kind: 'structure', structureTypeId: 35825, systemId: 1, security: 'null', rigTypeIds: [37146], source: {}, ...o,
} as FacilityProfile);

test('terms.forProfile: one request per product filter, me 0, te 0, no skills, rigOverlap default multiply', () => {
  const reqs = forProfile(profile(), 1, [3, 7]);
  assert.equal(reqs.length, 2);
  assert.equal(reqs.map((r) => r.filterId).join(','), '3,7');
  for (const r of reqs) {
    assert.equal(r.me === 0 && r.te === 0 && r.activity === 1 && r.rigOverlap === 'multiply', true);
    assert.equal('skills' in r, false);
    assert.equal(JSON.stringify(r.facility), '{"structureTypeId":35825,"rigTypeIds":[37146],"security":"null"}');
  }
  const r2 = forProfile(profile({ rigOverlap: 'sum', services: [35877], sovUpgradeConfirmed: false }), 11, [16])[0]!;
  assert.equal(r2.rigOverlap, 'sum');
  assert.equal(JSON.stringify(r2.facility), '{"structureTypeId":35825,"rigTypeIds":[37146],"security":"null","services":[35877],"sovUpgradeConfirmed":false}');
  assert.throws(() => forProfile(profile({ structureTypeId: undefined }), 1, [3]), /no structure type/);
});

test('terms.forProfile: the built request objects carry me 0, te 0, no skills, the profile rigOverlap and one filterId per filter', () => {
  for (const overlap of ['multiply', 'sum', 'strongest'] as const) {
    const filters = [3, 7, 9];
    const reqs = forProfile(profile({ rigOverlap: overlap }), 1, filters);
    assert.equal(reqs.length, filters.length);
    assert.equal(reqs.map((r) => r.filterId).join(','), filters.join(','));
    for (const r of reqs) {
      assert.equal(r.me === 0 && r.te === 0 && r.rigOverlap === overlap, true);
      assert.equal(Object.keys(r).includes('skills'), false);
    }
  }
});

test('terms.termsFor over the fake engine: one call per filter, answers in order, the body is not compared', async () => {
  const eng = fakeEngine();
  const out = await termsFor(eng, profile(), 1, [3, 7]);
  assert.equal(out.length, 2);
  assert.equal(eng.calls.map((c) => c.id).join(','), 'raitaru-null-ships,tatara-low-hybrid');
  assert.equal(bonus(out[0]!.rows[0]!.material), ref(out[0]!.rows[0]!.material));
  eng.answerWith('sotiyo-supercap-no-services');
  const again = await termsFor(eng, profile(), 1, [3]);
  assert.equal(again[0]!.rows.some((r) => codesOf(r).includes('service_missing')), true);
  const cat = (await eng.catalog()) as Catalog;
  assert.equal(costCell(cat, 35827), '−5.0%');
  assert.equal(requestLines().length, natives.size, 'one fixture answer per request');
});

// ---- the real WASM client ------------------------------------------------------------------------------------------------------------------
test('facilities: the real WASM client answers the fixture requests byte for byte, and its rows format as the independent formatter says', { timeout: 900_000 }, async (t) => {
  if (!existsSync(engineHelper)) { t.skip(`packages/industry-wasm test helper is absent: ${engineHelper}`); return; }
  const h = await import(pathToFileURL(engineHelper).href);
  if (h.missingDist()) { t.skip(`packages/industry-wasm/dist is absent (${h.missingDist()}); build it, then this test compares the engine to native.ndjson`); return; }
  const { client } = await h.realClient();
  try {
    let fresh = '';
    for (const line of requestLines()) fresh += (await client.raw(line)) + '\n';
    const want = nativeLines().join('\n') + '\n';
    assert.equal(fresh === want, true, 'the module lines equal native.ndjson byte for byte');
    // terms.forProfile requests (me 0, te 0, no skills) through the real engine: same bonus cells as the independent formatter
    const res = await client.facilityTerms(forProfile(profile({ rigTypeIds: [37146, 37153, 43732] }), 1, [3])[0]);
    const rows = (res as TermsResult).rows;
    assert.equal(rows.length > 0, true);
    for (const r of rows) {
      assert.equal(bonus(r.material), ref(r.material));
      assert.equal(bonus(r.time), ref(r.time));
    }
    const nat = rowsOf('raitaru-null-ships');
    assert.equal(rows.length === nat.length && rows.every((r, i) => bonus(r.material) === bonus(nat[i]!.material) && bonus(r.time) === bonus(nat[i]!.time)), true, 'the bonus cells do not depend on me, te or skills');
  } finally {
    client.dispose();
  }
});

// ---- security class, prefill, editor ---------------------------------------------------------------------------------------------------
import { securityClass, readSystem } from '../src/facilities/prefill.js';
import type { EsiLane } from '../src/facilities/prefill.js';
import { applyPrefill, blankProfile, setActivityField, setField, isDirty } from '../src/facilities/editor.js';
import { NPC_TAX_E4 } from '../src/facilities/model.js';

test('securityClass: one decimal, half up; >=0.5 high, >0.0 low, else null (ruling Q2)', () => {
  const cases: [number, string][] = [[0.45, 'high'], [0.44999998807907104, 'high'], [0.04999999, 'low'], [0.5, 'high'], [0.949, 'high'], [0.449, 'low'], [0.05, 'low'], [0.04, 'low'], [0.034555, 'low'], [0.000001, 'low'], [1e-9, 'low'], [0.0, 'null'], [-0, 'null'], [-0.04, 'null'], [-0.1, 'null'], [-1, 'null'], [1, 'high']];
  for (const [s, want] of cases) assert.equal(securityClass(30000142, s), want, String(s));
  // wormhole systems (>= 31000000) are class null whatever ESI says (UNVERIFIED: ESI gives their security_status as -0.99)
  assert.equal(securityClass(31000005, 0.9), 'null');
});

const okBody = (body: unknown) => ({ status: 200, body, pages: null, lastModified: null, etag: null, expiresAt: null, fromCache: false });
function lane(log: { lane: number; path: string }[], answers: Record<string, unknown>): EsiLane {
  return { async get(l, p) { log.push({ lane: l, path: p.path }); const a = answers[p.path]; if (a === undefined) return { ...okBody(null), status: 404 }; return okBody(a); } };
}

test('readSystem reads the system then each NPC station on lane 1, public data only', async () => {
  const log: { lane: number; path: string }[] = [];
  const g = lane(log, { '/universe/systems/30000142': { security_status: 0.9459, stations: [60003760, 60003761] }, '/universe/stations/60003760': { name: 'Jita IV - Moon 4' }, '/universe/stations/60003761': { name: 'Jita IV - Moon 5' } });
  const info = await readSystem(g, 1, 30000142, { stations: true });
  assert.equal(info.security, 'high');
  assert.equal(info.stations.map((s) => `${s.stationId}:${s.name}`).join('|'), '60003760:Jita IV - Moon 4|60003761:Jita IV - Moon 5');
  assert.equal(log.map((l) => `${l.lane}${l.path}`).join('|'), '1/universe/systems/30000142|1/universe/stations/60003760|1/universe/stations/60003761');
  await assert.rejects(readSystem(lane([], {}), 1, 5, { stations: true }), /30000005|system 5/);
});

const ID = '01930000-0000-7000-8000-000000000001';
test('setField marks a field user; a kind change drops the fields the other kind forbids', () => {
  let p = blankProfile(ID);
  p = setField(p, 'structureTypeId', 35827);
  assert.equal(p.source.structureTypeId, 'user');
  p = setField(p, 'kind', 'npc');
  assert.equal(p.structureTypeId, undefined);
  assert.equal(p.source.structureTypeId, undefined);
  p = setField(p, 'stationId', 60003760);
  p = setField(p, 'kind', 'structure');
  assert.equal(p.stationId, undefined);
});

test('setField kind npc drops rigs, services and taxes with their sources: an NPC station has none of them (F2)', () => {
  let p = setField(setField(setField(blankProfile(ID), 'rigTypeIds', [37146, 37153]), 'services', [45]), 'taxE4', 100);
  p = setActivityField(p, 'activityTaxE4', '1', 50);
  p = setField(p, 'kind', 'npc');
  assert.equal(JSON.stringify(p.rigTypeIds), '[]');
  for (const f of ['services', 'taxE4', 'activityTaxE4'] as const) { assert.equal(p[f], undefined, f); assert.equal(p.source[f], undefined, f); }
  assert.equal(p.source.rigTypeIds, undefined);
  assert.equal(NPC_TAX_E4, 25, 'the game sets 0.25%');
});

test('a user edit turns an esi label, rigs or services into user', () => {
  const imported: FacilityProfile = { ...blankProfile(ID), label: 'Home - Keepstar', rigTypeIds: [37180], services: [35892],
    source: { label: 'esi', rigTypeIds: 'esi', services: 'esi', structureTypeId: 'esi' } };
  let p = setField(imported, 'label', 'Home yard');
  assert.equal(p.label, 'Home yard'); assert.equal(p.source.label, 'user');
  assert.equal(imported.source.label, 'esi', 'the profile before the edit is not changed');
  p = setField(p, 'rigTypeIds', []);
  assert.equal(p.source.rigTypeIds, 'user');
  p = setField(p, 'services', [35892, 35878]);
  assert.equal(p.source.services, 'user');
  assert.equal(p.source.structureTypeId, 'esi', 'a field the user did not edit keeps its source');
  // A prefill after the edit leaves the user's label alone.
  const q = applyPrefill(p, { systemId: 30000142, security: 'null', stations: [], skipped: [] }, 'x');
  assert.equal(q.label, 'Home yard'); assert.equal(q.source.label, 'user');
});

test('applyPrefill writes ESI fields with source esi and never a user field', () => {
  let p = setField(blankProfile(ID), 'systemId', 30000142);
  const info = { systemId: 30000142, security: 'high' as const, stations: [{ stationId: 60003760, name: 'x' }], skipped: [] };
  const a = applyPrefill(p, info, '2026-12-04T10:00:00Z');
  assert.equal(a.security, 'high'); assert.equal(a.source.security, 'esi'); assert.equal(a.prefilledAt, '2026-12-04T10:00:00Z');
  p = setField(a, 'security', 'low');
  const b = applyPrefill(p, info, '2026-12-04T11:00:00Z');
  assert.equal(b.security, 'low'); assert.equal(b.source.security, 'user');
  const n = applyPrefill(setField(setField(blankProfile(ID), 'kind', 'npc'), 'systemId', 30000142), info, 'x');
  assert.equal(n.stationId, 60003760); assert.equal(n.source.stationId, 'esi');
  assert.equal(isDirty(p, p), false); assert.equal(isDirty(p, b), true);
});

// ---- The screen, on the fake DOM ------------------------------------------------------------------------------------------------------
// Asserts compare strings and attribute values only: never a DOM node with deepEqual (cyclic nodes, the 2026-10-30 OOM).
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { Store } from '../src/store/store.js';
import { FakeStorage } from './fakes/storage.js';
import { mountFacilities } from '../src/ui/facilities.js';
import { setIconPort } from '../src/ui/item.js';
import type { UsedAssets } from '../src/facilities/used.js';

const BIG = 9223372036854775795n; // 2^63 - 13: Number() rounds it to 2^63 (2^63-1 would print the same tenth), so Number arithmetic shows on the screen
const blk = (s: bigint) => ({ structureE4: s, securityE4: 10000, rigs: [], rigOverlap: 'multiply', rigFactorsE10: [] });
function stubEngine(calls: unknown[]): { facilityTerms(p: unknown): Promise<unknown>; catalog(): Promise<unknown> } {
  return {
    async catalog() {
      return { structures: [{ typeId: 35827, name: 'Sotiyo', group: 1404, rigSize: 4, materialE4: 9900, costE4: 9500, timeE4: 7000, reactionTimeE4: 10000 }],
        filters: [{ id: 3, name: 'Ships', groups: [], categories: [] }, { id: 7, name: 'Medium', groups: [], categories: [] }, { id: 11, name: 'Capital', groups: [], categories: [] }, { id: 14, name: 'Components', groups: [], categories: [] }, { id: 16, name: 'Reactions', groups: [], categories: [] }] };
    },
    async facilityTerms(p: unknown) {
      calls.push(p);
      const req = p as { filterId: number; facility: { sovUpgradeConfirmed?: boolean } };
      const row = (groupId: number, warnings: unknown[] = []) => ({ groupId, typeId: groupId, material: blk(BIG), time: blk(7000n), canBuild: true, warnings });
      if (req.filterId === 3) return { rows: [row(25), row(659, req.facility.sovUpgradeConfirmed === true ? [] : [{ code: 'sov_upgrade_unconfirmed', severity: 'warn' }])] };
      return { rows: [row(25)] };
    },
  };
}
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const fieldEl = (root: El, id: string): El => byT(root, 'field').find((f) => f.getAttribute('data-id') === id)!;
const input = (root: El, id: string): El => fieldEl(root, id).all().find((k) => k.tag === 'input')!;
const srcOf = (root: El, id: string): string => fieldEl(root, id).all().find((k) => k.getAttribute('data-t') === 'field-source')!.getAttribute('data-s')!;
const type = (root: El, id: string, v: string): void => { const i = input(root, id); i.value = v; i.fire('change'); };
const click = (root: El, t: string): void => { one(root, t).fire('click'); };
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
// The pickers of the editor: Kind is two buttons, the system is searched by name, the station and the structure type are selects.
const pickKind = (root: El, kind: 'structure' | 'npc'): void => { byT(root, 'kind-option').find((b) => b.getAttribute('data-id') === kind)!.fire('click'); };
const search = (root: El, q: string): void => { const i = one(root, 'system-search'); i.value = q; i.fire('input'); };
const hits = (root: El): string => byT(root, 'system-option').map((o) => o.kids.slice(0, 2).map((k) => k.textContent).join(' / ')).join('|');
const pickSys = (root: El, id: number, q: string): void => {
  search(root, q);
  byT(root, 'system-option').find((o) => o.getAttribute('data-id') === String(id))!.all().find((k) => k.getAttribute('data-t') === 'system-pick')!.fire('click');
};
const choose = (root: El, t: string, v: string): void => { const s = one(root, t); s.value = v; s.fire('change'); };
const optionsOf = (root: El, t: string): El[] => one(root, t).all().filter((k) => k.tag === 'option');
const labels = (root: El, t: string): string => optionsOf(root, t).map((o) => o.textContent).join('|');
const selectedOf = (root: El, t: string): string => optionsOf(root, t).filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value')).join(',');
const typeOf = (root: El): string => selectedOf(root, 'structure-type-select');

test('facilities-gui-modes: empty, manual, prefilled, manual again; a user field survives a refresh; sov dialog; delete', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  const calls: unknown[] = [];
  const esiLog: string[] = [];
  const gateway: EsiLane = { async get(_l, p) { esiLog.push(p.path); return okBody({ security_status: 0.9, stations: [] }); } };
  const root = mount(doc.createElement('div')); root.setAttribute('id', 'in-root');
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: stubEngine(calls), gateway, characterId: 1, now: () => '2026-12-04T10:00:00Z' });
  assert.equal(byT(root, 'msg-loading').length, 1, 'loading shows first');
  await view.ready;
  assert.equal(byT(root, 'msg-empty').length, 1, 'empty');
  assert.equal(root.kids[root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer', 'the legal footer is the last child');

  click(root, 'new-profile');                                   // manual
  assert.equal(byT(root, 'editor').length, 1);
  assert.equal(byT(root, 'unsaved-chip').length, 1);
  type(root, 'label', 'Yard'); choose(root, 'structure-type-select', '35827'); pickSys(root, 30000142, 'Jita');
  assert.deepEqual(['label', 'type', 'system'].map((f) => srcOf(root, f)), ['manual', 'manual', 'manual']);
  assert.equal(typeOf(root), '35827');

  click(root, 'refresh');                                       // prefilled
  await flush();
  assert.equal(esiLog.join('|'), '/universe/systems/30000142');
  assert.equal(srcOf(root, 'security'), 'esi'); assert.equal(input(root, 'security').value, 'High-sec');

  type(root, 'security', 'low');                                // back to manual, by hand
  assert.equal(srcOf(root, 'security'), 'manual');
  click(root, 'refresh'); await flush();
  assert.equal(input(root, 'security').value, 'Low-sec', 'a user field survives a prefill refresh');
  assert.equal(srcOf(root, 'security'), 'manual');
  assert.equal(esiLog.length, 2);
  assert.ok(['label', 'type', 'system', 'security'].every((f) => srcOf(root, f) !== 'esi'), 'manual again');

  // results: one row per group, a value above 2^53 survives to the screen text (the bigint formatters)
  const wantMe = refPct(BIG, []);
  assert.ok(wantMe !== refPct(BigInt(Number(BIG)), []), 'the value is one a Number would get wrong');
  assert.ok(byT(root, 'result-me').some((r) => r.textContent.includes(wantMe)), 'the 2^63-13 bonus reaches the screen');
  assert.equal(byT(root, 'result-row').length, 6);

  // sov: the check opens a dialog; Cancel keeps it off, "It is active" confirms, asks the engine again and the warning goes
  assert.equal(byT(root, 'result-warn').length, 1);
  click(root, 'sov-confirm'); assert.equal(byT(root, 'sov-dialog').length, 1);
  click(root, 'sov-cancel'); assert.equal(byT(root, 'sov-dialog').length, 0);
  assert.equal(one(root, 'sov-confirm').getAttribute('aria-checked'), 'false');
  assert.equal(byT(root, 'result-warn').length, 1, 'a warning, never a block: the rows stay');
  const before = calls.length;
  click(root, 'sov-confirm'); click(root, 'sov-accept'); await flush();
  assert.equal(byT(root, 'sov-dialog').length, 0);
  assert.equal(one(root, 'sov-confirm').getAttribute('aria-checked'), 'true');
  assert.ok(calls.length > before, 'the engine was asked again');
  assert.equal((calls[calls.length - 1] as { facility: { sovUpgradeConfirmed: boolean } }).facility.sovUpgradeConfirmed, true);
  assert.equal(byT(root, 'result-warn').length, 0);

  click(root, 'save'); await flush();                           // save, list, delete
  assert.equal(store.listFacilities().length, 1);
  assert.equal(byT(root, 'unsaved-chip').length, 0);
  assert.equal(byT(root, 'profile-row').length, 1);
  click(root, 'delete-profile'); assert.equal(byT(root, 'delete-dialog').length, 1);
  assert.equal(root.querySelectorAll('[inert]').length, 1, 'the content under the open dialog is inert');
  click(root, 'delete-cancel'); assert.equal(store.listFacilities().length, 1);
  assert.equal(root.querySelectorAll('[inert]').length, 0, 'no inert layer once the dialog is closed');
  click(root, 'delete-profile'); click(root, 'delete-confirm'); await flush();
  assert.equal(store.listFacilities().length, 0);
  assert.equal(byT(root, 'msg-empty').length, 1);
  assert.equal(root.kids[root.kids.length - 1]!.getAttribute('data-t'), 'fc-disclaimer');
});

test('facilities-gui-modes: the engine failing shows the error state with a retry', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  const engine = { async catalog(): Promise<unknown> { throw new Error('boom'); }, async facilityTerms(): Promise<unknown> { return { rows: [] }; } };
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine, gateway: { async get() { return okBody({}); } }, characterId: 1, now: () => 'x' });
  await view.ready;
  assert.equal(byT(root, 'msg-error').length, 1);
  assert.equal(byT(root, 'refresh').length >= 1, true);
});

// ---- security class, prefill, editor: more cases -------------------------------------------------------------------------------------------------------------------------
const IDA = '01930000-0000-7000-8000-00000000000a', IDB = '01930000-0000-7000-8000-00000000000b';
const saved = (id: string, label: string, o: Partial<FacilityProfile> = {}): FacilityProfile =>
  ({ id, label, kind: 'structure', structureTypeId: 35827, systemId: 30000142, security: 'null', rigTypeIds: [], source: {}, ...o } as FacilityProfile);
const rowOf = (root: El, id: string): El => byT(root, 'profile-row').find((r) => r.getAttribute('data-id') === id)!;
const settle = async (n = 4): Promise<void> => { for (let i = 0; i < n; i++) await flush(); };
function deferred<T>(): { promise: Promise<T>; resolve(v: T): void } { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
async function mountTwo(o: { engine?: ReturnType<typeof stubEngine>; gateway?: EsiLane; store?: Store } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const store = o.store ?? await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Alpha')); await store.putFacility(saved(IDB, 'Bravo'));
  const root = mount(doc.createElement('div'));
  const gateway = o.gateway ?? { async get() { return okBody({ security_status: 0.9, stations: [] }); } };
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: o.engine ?? stubEngine([]), gateway, characterId: 1, now: () => 't' });
  await view.ready;
  return { root, store, view };
}

test('facilities: saving a profile that is already an NPC station clears the rigs, services and tax it stored before (ind-ux F2)', async () => {
  const IDC = '01930000-0000-7000-8000-00000000000c';
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDC, 'Old NPC', { kind: 'npc', structureTypeId: undefined, stationId: 60003760, rigTypeIds: [37146], services: [45], taxE4: 100, source: { rigTypeIds: 'user', taxE4: 'user' } } as Partial<FacilityProfile>));
  const { root } = await mountTwo({ store });
  rowOf(root, IDC).fire('click'); await settle();
  type(root, 'label', 'New NPC'); await settle();
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((f) => f.id === IDC)!;
  assert.equal(p.label, 'New NPC');
  const out = JSON.stringify(p);
  assert.ok(out.includes('"rigTypeIds":[]') && !out.includes('services') && !out.includes('taxE4'), out);
  assert.equal(byT(root, 'unsaved-chip').length, 0, 'the saved profile is the open draft');
});

test('facilities: the NPC editor shows no rigs, services, results or tax fields, keeps the cost index override, and says what the game sets (ind-ux F2)', async () => {
  const IDN = '01930000-0000-7000-8000-00000000000d';
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDN, 'An NPC', { kind: 'npc', structureTypeId: undefined, stationId: 60003760, source: { stationId: 'user' } }));
  const { root } = await mountTwo({ store });
  rowOf(root, IDN).fire('click'); await settle();
  for (const t of ['rig-slot', 'service-toggle', 'result-row', 'tax-field']) assert.equal(byT(root, t).length, 0, `${t} is not drawn for an NPC station`);
  assert.equal(byT(root, 'index-field').length, 1, 'the cost index override stays on an NPC station');
  const ids = byT(root, 'field').map((f) => f.getAttribute('data-id'));
  assert.ok(!ids.includes('tax') && !ids.includes('acttax') && ids.includes('index'), ids.join(','));
  assert.ok(ids.includes('label'), 'the label stays');
  assert.equal(one(root, 'npc-facts').textContent.includes('NPC station: no rigs, no structure bonus, facility tax 0.25% (set by the game). The system cost index still applies; set an override above if you need one.'), true, one(root, 'npc-facts').textContent);
  rowOf(root, IDA).fire('click'); await settle();
  assert.equal(byT(root, 'npc-facts').length, 0, 'a structure keeps its fields and has no NPC facts');
  assert.ok(byT(root, 'rig-slot').length > 0 && byT(root, 'tax-field').length === 1);
});

test('facilities: the NPC editor saves the cost index override and clearing it removes costIndexE4', async () => {
  const IDN = '01930000-0000-7000-8000-00000000000e';
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDN, 'An NPC', { kind: 'npc', structureTypeId: undefined, stationId: 60003760, source: { stationId: 'user' } }));
  const { root } = await mountTwo({ store });
  rowOf(root, IDN).fire('click'); await settle();
  type(root, 'index', '2.5'); await settle();
  click(root, 'save'); await settle();
  let p = store.listFacilities().find((x) => x.id === IDN)!;
  assert.deepEqual(p.costIndexE4, { '1': 250 });
  assert.ok(!JSON.stringify(p).includes('taxE4') && !JSON.stringify(p).includes('services'), 'still no tax or services on an NPC profile');
  type(root, 'index', ''); await settle();
  click(root, 'save'); await settle();
  p = store.listFacilities().find((x) => x.id === IDN)!;
  assert.ok(!JSON.stringify(p).includes('costIndexE4'), JSON.stringify(p));
});

test('facilities: an unsaved edit survives a switch to another profile and back; save, discard and delete drop it', async () => {
  const { root, store } = await mountTwo();
  type(root, 'label', 'Edited');
  rowOf(root, IDB).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'Bravo');
  rowOf(root, IDA).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'Edited', 'the draft came back');
  assert.equal(byT(root, 'unsaved-chip').length, 1);
  click(root, 'discard'); await settle();
  rowOf(root, IDB).fire('click'); rowOf(root, IDA).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'Alpha', 'discard dropped the draft');
  type(root, 'label', 'Saved'); rowOf(root, IDB).fire('click'); rowOf(root, IDA).fire('click'); await settle();
  click(root, 'save'); await settle();
  rowOf(root, IDB).fire('click'); rowOf(root, IDA).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'Saved' && byT(root, 'unsaved-chip').length === 0, 'save dropped the draft');
  assert.equal(store.listFacilities().find((f) => f.id === IDA)!.label, 'Saved');
  type(root, 'label', 'Gone'); rowOf(root, IDB).fire('click'); rowOf(root, IDA).fire('click'); await settle();
  click(root, 'delete-profile'); click(root, 'delete-confirm'); await settle();
  assert.equal(store.listFacilities().length, 1);
  assert.ok(input(root, 'label').value === 'Bravo');
  assert.equal(byT(root, 'profile-row').length, 1, 'the deleted profile is gone from the list, with its draft');
});

test('facilities: a late prefill is ignored after a profile switch or a system change', async () => {
  const gate = deferred<void>();
  const gateway: EsiLane = { async get() { await gate.promise; return okBody({ security_status: 0.9, stations: [] }); } };
  const { root, store } = await mountTwo({ gateway });
  click(root, 'refresh'); await settle();                 // A: prefill pending
  rowOf(root, IDB).fire('click'); await settle();
  gate.resolve(); await settle();
  assert.ok(input(root, 'security').value === 'Null-sec', 'B was not touched by the answer for A');
  rowOf(root, IDA).fire('click'); await settle();
  assert.ok(input(root, 'security').value === 'Null-sec', 'A did not take its own answer after the switch');
  assert.equal(store.listFacilities().length, 2);
  // a system change while the read is pending
  const gate2 = deferred<void>();
  const g2: EsiLane = { async get() { await gate2.promise; return okBody({ security_status: 0.9, stations: [] }); } };
  const two = await mountTwo({ gateway: g2 });
  click(two.root, 'refresh'); await settle();
  pickSys(two.root, 30000157, 'Otela'); await settle();
  gate2.resolve(); await settle();
  assert.ok(input(two.root, 'security').value === 'Null-sec' && input(two.root, 'system').value === 'Otela', 'the answer for the old system is dropped');
});

/** A store whose putFacility / deleteFacility wait for the test once armed. */
function heldStore(real: Store): { store: Store; arm(): ReturnType<typeof deferred<void>> } {
  const store = Object.create(real) as Store;
  let gate: ReturnType<typeof deferred<void>> | null = null;
  (store as unknown as { putFacility: Store['putFacility'] }).putFacility = async (p) => { if (gate) await gate.promise; return real.putFacility(p); };
  (store as unknown as { deleteFacility: Store['deleteFacility'] }).deleteFacility = async (id) => { if (gate) await gate.promise; return real.deleteFacility(id); };
  return { store, arm: () => { gate = deferred<void>(); return gate; } };
}

test('facilities: a save that finishes after a switch keeps the other profile\'s parked draft unsaved', async () => {
  const h = heldStore(await Store.open(new FakeStorage()));
  const { root, store } = await mountTwo({ store: h.store });
  rowOf(root, IDB).fire('click'); await settle();
  type(root, 'label', 'b1');
  rowOf(root, IDA).fire('click'); await settle();
  type(root, 'label', 'a1');
  const gate = h.arm();
  click(root, 'save'); await settle();
  rowOf(root, IDB).fire('click'); await settle();         // the user switches while the store works
  assert.ok(input(root, 'label').value === 'b1');
  gate.resolve(); await settle();
  assert.ok(input(root, 'label').value === 'b1', 'B still shows its draft');
  assert.equal(byT(root, 'unsaved-chip').length, 1, 'b1 is still unsaved');
  rowOf(root, IDA).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'a1' && byT(root, 'unsaved-chip').length === 0, 'A is saved');
  rowOf(root, IDB).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'b1' && byT(root, 'unsaved-chip').length === 1, 'b1 survives a further switch');
  assert.equal(store.listFacilities().find((f) => f.id === IDB)!.label, 'Bravo', 'b1 was never written');
});

test('facilities: an edit typed while the save runs stays unsaved', async () => {
  const h = heldStore(await Store.open(new FakeStorage()));
  const { root, store } = await mountTwo({ store: h.store });
  type(root, 'label', 'a1');
  const gate = h.arm();
  click(root, 'save'); await settle();
  type(root, 'label', 'a2'); await settle();
  gate.resolve(); await settle();
  assert.ok(input(root, 'label').value === 'a2');
  assert.equal(byT(root, 'unsaved-chip').length, 1, 'a2 is not marked saved');
  rowOf(root, IDB).fire('click'); rowOf(root, IDA).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'a2' && byT(root, 'unsaved-chip').length === 1, 'a2 survives a switch');
  assert.equal(store.listFacilities().find((f) => f.id === IDA)!.label, 'a1');
  // the same when the switch happens during the save
  type(root, 'label', 'a3');
  const g2 = h.arm();
  click(root, 'save'); await settle();
  type(root, 'label', 'a4');
  rowOf(root, IDB).fire('click'); await settle();
  g2.resolve(); await settle();
  rowOf(root, IDA).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'a4' && byT(root, 'unsaved-chip').length === 1, 'a4 parked during the save is kept');
});

test('facilities: a delete that finishes after a switch and an edit leaves the edited profile open and unsaved', async () => {
  const h = heldStore(await Store.open(new FakeStorage()));
  const { root, store } = await mountTwo({ store: h.store });
  const gate = h.arm();
  click(root, 'delete-profile'); click(root, 'delete-confirm'); await settle();
  rowOf(root, IDB).fire('click'); await settle();
  type(root, 'label', 'b1');
  gate.resolve(); await settle();
  assert.equal(store.listFacilities().length, 1);
  assert.ok(input(root, 'label').value === 'b1' && byT(root, 'unsaved-chip').length === 1, 'B keeps its open edit');
  assert.equal(byT(root, 'profile-row').length, 1);
});

test('facilities: an ESI failure is dropped after a profile switch or a system change, like the success path', async () => {
  const gate = deferred<void>();
  const gateway: EsiLane = { async get() { await gate.promise; throw new Error('esi down'); } };
  const a = await mountTwo({ gateway });
  click(a.root, 'refresh'); await settle();
  pickSys(a.root, 30000143, 'Niyabainen'); await settle();
  gate.resolve(); await settle();
  assert.equal(byT(a.root, 'msg-error').length, 0, 'no error for a read of the old system');
  const gate2 = deferred<void>();
  const g2: EsiLane = { async get() { await gate2.promise; throw new Error('esi down'); } };
  const b = await mountTwo({ gateway: g2 });
  click(b.root, 'refresh'); await settle();
  gate2.resolve(); await settle();
  assert.equal(byT(b.root, 'msg-error').length, 1, 'the current read still reports its failure');
});

test('UXF2: the ESI read-error notice is a fixed text with no part of the thrown error', async () => {
  const gateway: EsiLane = { async get() { throw new Error('ECONNRESET zq7-distinct-boom 500'); } };
  const a = await mountTwo({ gateway });
  click(a.root, 'refresh'); await settle();
  const n = one(a.root, 'msg-error').textContent;
  assert.ok(!n.includes('zq7') && !n.includes('ECONNRESET') && !n.includes('500'), n);
  assert.ok(n.includes('Could not read the system from ESI'), n);
  assert.ok(n.includes('Your profile stays as it is; edit it by hand. EVE\'s server did not answer.'), n);
});

test('facilities: the results area is cleared while the engine answers after a switch and after an edit', async () => {
  let hold: ReturnType<typeof deferred<void>> | null = null;
  const base = stubEngine([]);
  const engine = { catalog: base.catalog, async facilityTerms(p: unknown) { if (hold) await hold.promise; return base.facilityTerms(p); } };
  const { root } = await mountTwo({ engine });
  assert.equal(byT(root, 'result-row').length, 6);
  hold = deferred<void>();
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(byT(root, 'result-row').length, 0, 'no rows of the old profile while the engine works');
  assert.equal(byT(root, 'msg-loading').length, 1, 'the board\'s loading skeleton stands in');
  assert.ok(one(root, 'msg-loading').getAttribute('aria-busy') === 'true');
  hold.resolve(); await settle();
  assert.equal(byT(root, 'result-row').length, 6);
  assert.equal(byT(root, 'msg-loading').length, 0, 'the skeleton is gone with the answer');
  hold = deferred<void>();
  pickSys(root, 30000143, 'Niyabainen'); await settle();
  assert.equal(byT(root, 'result-row').length, 0, 'no rows of the old values after an edit');
  hold.resolve(); await settle();
  assert.equal(byT(root, 'result-row').length, 6);
});

test('facilities: a delete the store refuses shows the error and keeps the profile and the dialog state consistent', async () => {
  const real = await Store.open(new FakeStorage());
  const store = Object.create(real) as Store;
  (store as unknown as { deleteFacility: () => Promise<boolean> }).deleteFacility = async () => { throw new Error('disk full'); };
  const { root } = await mountTwo({ store });
  click(root, 'delete-profile'); click(root, 'delete-confirm'); await settle();
  assert.equal(byT(root, 'delete-dialog').length, 0);
  assert.equal(byT(root, 'msg-error').length, 1);
  assert.ok(one(root, 'msg-error').textContent.includes('disk full'));
  assert.equal(byT(root, 'profile-row').length, 2, 'both profiles are still listed');
  assert.ok(input(root, 'label').value === 'Alpha');
});

test('facilities: a label that export would refuse is not saved and the editor says why; an older stored one still loads', async () => {
  const store = await Store.open(new FakeStorage());
  const IDC = '01930000-0000-7000-8000-00000000000c';
  await store.putFacility(saved(IDC, 'Old\u200BYard'));
  const { root } = await mountTwo({ store });
  type(root, 'label', 'Fort\u2060Home');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((f) => f.id === IDA)!.label, 'Alpha', 'the refused label was not written');
  assert.ok(one(root, 'msg-error').textContent.includes('The label holds an invisible or control character. Retype the label.'));
  // A direction mark beyond the end hides no white space from Save: the label is still padded.
  type(root, 'label', 'Fort \u200E');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((f) => f.id === IDA)!.label, 'Alpha', 'the padded label was not written');
  assert.ok(one(root, 'msg-error').textContent.includes('The label starts or ends with white space.'));
  assert.ok(!one(root, 'msg-error').textContent.includes('Retype'), 'only the invisible-character notice asks for a retype');
  assert.equal(input(root, 'label').getAttribute('aria-invalid'), 'true');
  assert.equal(byT(root, 'unsaved-chip').length, 1, 'the edit stays in the draft');
  type(root, 'label', '\u{1F3F4}\u200D☠\uFE0F Fort');
  assert.equal(byT(root, 'msg-error').length, 0, 'an edit takes the error away');
  assert.equal(input(root, 'label').hasAttribute('aria-invalid'), false);
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((f) => f.id === IDA)!.label, '\u{1F3F4}\u200D☠\uFE0F Fort');
  assert.equal(one(root, 'export-profile').hasAttribute('disabled'), false, 'what the editor saves, export takes');
  // A profile stored before the rule loads and opens; export is off and says why.
  rowOf(root, IDC).fire('click'); await settle();
  assert.ok(input(root, 'label').value === 'Old\u200BYard');
  assert.equal(one(root, 'export-profile').hasAttribute('disabled'), true);
  assert.ok(root.textContent.includes('label holds an invisible or control character'));
});

test('readSystem: a structure profile asks for no station; one station that ESI cannot give is recorded and the rest goes on', async () => {
  const log: { lane: number; path: string }[] = [];
  const g = lane(log, { '/universe/systems/30000142': { security_status: 0.9, stations: [60003760, 60003761] }, '/universe/stations/60003761': { name: 'Jita IV - Moon 5' } });
  const none = await readSystem(g, 1, 30000142, { stations: false });
  assert.equal(none.stations.length, 0);
  assert.equal(log.map((l) => l.path).join('|'), '/universe/systems/30000142');
  log.length = 0;
  const info = await readSystem(g, 1, 30000142, { stations: true });
  assert.equal(info.stations.map((s) => `${s.stationId}:${s.name}`).join('|'), '60003761:Jita IV - Moon 5');
  assert.equal(info.skipped.join(','), '60003760');
  assert.equal(log.length, 3);
});

test('facilities: a refresh of a structure profile reads the system only, an NPC profile reads its stations too', async () => {
  const paths: string[] = [];
  const gateway: EsiLane = { async get(_l, p) { paths.push(p.path); return okBody(p.path.includes('stations') ? { name: 'S' } : { security_status: 0.9, stations: [60003760, 60003761] }); } };
  const { root } = await mountTwo({ gateway });
  click(root, 'refresh'); await settle();
  assert.equal(paths.join('|'), '/universe/systems/30000142');
  paths.length = 0; pickKind(root, 'npc'); await settle();
  assert.equal(paths.join('|'), '/universe/systems/30000142|/universe/stations/60003760|/universe/stations/60003761', 'the pick of the kind reads the stations to choose from');
  paths.length = 0;
  click(root, 'refresh'); await settle();
  assert.equal(paths.join('|'), '/universe/systems/30000142|/universe/stations/60003760|/universe/stations/60003761');
  assert.equal(selectedOf(root, 'station-select'), '60003760');
});

// ---- one GUI case per item ---------------------------------------------------------------------------------------------------------
const RIGS = [
  { typeId: 43716, name: 'Standup L-Set Basic Medium Ship Manufacturing Efficiency I', size: 3, highE4: 10000, lowE4: 19000, nullE4: 21000, sources: [] },
  { typeId: 37174, name: 'Standup XL-Set Structure Component Manufacturing Efficiency I', size: 4, highE4: 10000, lowE4: 19000, nullE4: 21000, sources: [] },
  { typeId: 37146, name: 'Standup M-Set Basic Medium Ship Manufacturing Material Efficiency I', size: 2, highE4: 10000, lowE4: 19000, nullE4: 21000, sources: [] },
  { typeId: 43709, name: 'Standup XL-Set Advanced Medium Ship Manufacturing Efficiency I', size: 4, highE4: 10000, lowE4: 19000, nullE4: 21000, sources: [] },
];
function carryEngine() {
  const base = stubEngine([]);
  return { ...base, async catalog() { const c = await base.catalog() as { structures: unknown[] }; return { ...c, structures: [...c.structures, { typeId: 35826, name: 'Azbel', group: 1404, rigSize: 3, materialE4: 9900, costE4: 9600, timeE4: 8000, reactionTimeE4: 0 }, { typeId: 35836, name: 'Tatara', group: 1406, rigSize: 3, materialE4: 0, costE4: 0, timeE4: 0, reactionTimeE4: 7500 }], rigs: RIGS }; } };
}
const slotEl = (root: El, n: number): El => byT(root, 'rig-slot').find((s) => s.getAttribute('data-id') === String(n))!;
/** The slot's own button (Add rig or Change): a direct child, never the copy button inside the item cell. */
const slotBtn = (root: El, n: number): El => slotEl(root, n).kids.find((k) => k.tag === 'button')!;
/** One input event per character, then the change event on blur: what a person typing does (type() fires only change). */
const typeKeys = (root: El, id: string, v: string): void => { const i = input(root, id); for (let k = 1; k <= v.length; k++) { i.value = v.slice(0, k); i.fire('input'); } i.fire('change'); };
const textOf = (root: El): string => root.textContent;
const footer = (root: El): string => one(root, 'save').parent!.kids[0]!.textContent;

test('T5.1 rig picker: built from Catalog.rigs, only the hull rig size, Fit puts the rig in the slot as a manual change', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  assert.equal(slotBtn(root, 1).textContent, 'Add rig');
  assert.equal(slotEl(root, 2).all().some((k) => k.tag === 'button'), false, 'Add rig only on the first empty slot');
  assert.equal(byT(root, 'rig-picker').length, 0);
  slotBtn(root, 1).fire('click');
  assert.equal(one(root, 'rig-picker').getAttribute('data-id'), '1');
  const opts = byT(root, 'rig-option');
  assert.deepEqual(opts.map((o) => o.getAttribute('data-id')).sort(), ['37174', '43709'], 'Sotiyo is size 4: only XL rigs');
  assert.ok(textOf(one(root, 'rig-picker')).includes('Sotiyo takes XL-set rigs only, so only XL-set rigs are listed. Rigs are picked by hand, not read from ESI.'));
  opts.find((o) => o.getAttribute('data-id') === '37174')!.all().find((k) => k.getAttribute('data-t') === 'rig-pick')!.fire('click'); await settle();
  assert.equal(byT(root, 'rig-picker').length, 0, 'the picker closes after Fit');
  assert.ok(slotEl(root, 1).textContent.includes('Standup XL-Set Structure Component Manufacturing Efficiency I') && slotEl(root, 1).textContent.includes('37174'));
  assert.equal(slotBtn(root, 1).textContent, 'Change');
  assert.equal(slotBtn(root, 2).textContent, 'Add rig');
  assert.equal(slotEl(root, 3).all().some((k) => k.tag === 'button'), false);
  assert.equal(byT(root, 'unsaved-chip').length, 1);
  assert.ok(textOf(root).includes('Rigs (1 of 3 slots)'));
  click(root, 'save'); await settle();
  assert.deepEqual(store.listFacilities().find((p) => p.id === IDA)!.rigTypeIds, [37174]);
  assert.equal(store.listFacilities().find((p) => p.id === IDA)!.source.rigTypeIds, 'user');
  // an Azbel (size 3) lists L rigs only
  choose(root, 'structure-type-select', '35826'); await settle();
  slotBtn(root, 2).fire('click');
  assert.deepEqual(byT(root, 'rig-option').map((o) => o.getAttribute('data-id')), ['43716']);
});

test('T5.5 rig remove: Remove asks first, Keep and Esc put focus back, Remove empties the slot as an unsaved change that Save writes', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  slotBtn(root, 1).fire('click');
  byT(root, 'rig-option').find((o) => o.getAttribute('data-id') === '37174')!.all().find((k) => k.getAttribute('data-t') === 'rig-pick')!.fire('click'); await settle();
  click(root, 'save'); await settle();
  assert.equal(byT(root, 'unsaved-chip').length, 0);
  const rm = one(root, 'rig-remove');
  assert.equal(rm.getAttribute('data-id'), '1'); assert.equal(rm.getAttribute('data-bad'), '1');
  assert.equal(rm.getAttribute('aria-label'), 'Remove the rig in slot 1'); assert.equal(rm.textContent, 'Remove');
  assert.equal(byT(root, 'rig-remove-confirm').length, 0);
  rm.focus(); rm.fire('click');
  const ask = one(root, 'rig-remove-confirm');
  assert.equal(ask.getAttribute('role'), 'group'); assert.equal(ask.getAttribute('aria-label'), 'Remove the rig in slot 1?'); assert.equal(ask.getAttribute('data-id'), '1');
  assert.ok(ask.textContent.startsWith('Remove this rig?'));
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'rig-remove-yes', 'the question takes focus on its Remove');
  assert.equal(byT(root, 'rig-remove').length, 0, 'the question replaces the Remove button');
  click(root, 'rig-remove-keep');
  assert.equal(byT(root, 'rig-remove-confirm').length, 0);
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'rig-remove', 'Keep returns focus to Remove');
  assert.equal(byT(root, 'unsaved-chip').length, 0, 'Keep changes nothing');
  one(root, 'rig-remove').fire('click');
  root.fire('keydown', { key: 'Escape' });
  assert.equal(byT(root, 'rig-remove-confirm').length, 0, 'Esc closes the question');
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'rig-remove');
  assert.equal(byT(root, 'rig-removed').length, 0);
  one(root, 'rig-remove').fire('click'); click(root, 'rig-remove-yes'); await settle();
  assert.equal(slotEl(root, 1).getAttribute('data-empty'), '1');
  assert.equal(slotBtn(root, 1).textContent, 'Add rig');
  assert.equal(byT(root, 'rig-remove').length, 0, 'an empty slot has no Remove');
  assert.equal(byT(root, 'unsaved-chip').length, 1);
  assert.equal(one(root, 'rig-removed').textContent, 'Removed from slot 1: Standup XL-Set Structure Component Manufacturing Efficiency I. Save to keep the change.');
  assert.equal(one(root, 'rig-removed').getAttribute('role'), 'status');
  assert.deepEqual(store.listFacilities().find((p) => p.id === IDA)!.rigTypeIds, [37174], 'nothing is written before Save');
  click(root, 'save'); await settle();
  const w = store.listFacilities().find((p) => p.id === IDA)!;
  assert.deepEqual(w.rigTypeIds, []); assert.equal(w.source.rigTypeIds, 'user');
});

test('T5.5 rig remove: Discard puts the removed rig back', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  slotBtn(root, 1).fire('click');
  byT(root, 'rig-option')[0]!.all().find((k) => k.getAttribute('data-t') === 'rig-pick')!.fire('click'); await settle();
  click(root, 'save'); await settle();
  const before = store.listFacilities().find((p) => p.id === IDA)!.rigTypeIds;
  assert.equal(before.length, 1);
  one(root, 'rig-remove').fire('click'); click(root, 'rig-remove-yes'); await settle();
  click(root, 'discard'); await settle();
  assert.equal(byT(root, 'rig-removed').length, 0);
  assert.equal(byT(root, 'rig-remove').length, 1);
  assert.deepEqual(store.listFacilities().find((p) => p.id === IDA)!.rigTypeIds, before);
});

test('T5.1 tax fields: facility tax, activity tax and cost index override are percents on screen and E4 in the profile', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  assert.equal(one(root, 'tax-field').getAttribute('aria-label'), 'Facility tax, manufacturing');
  assert.equal(one(root, 'index-field').getAttribute('aria-label'), 'Cost index override (optional)');
  type(root, 'tax', '1.5%'); await settle();
  type(root, 'acttax', '0.25'); await settle();
  type(root, 'index', '3.6'); await settle();
  assert.equal(input(root, 'tax').value, '1.5%');
  assert.equal(input(root, 'acttax').value, '0.25%');
  assert.equal(input(root, 'index').value, '3.6%');
  assert.equal(one(root, 'index-field').getAttribute('aria-label'), 'Cost index override, manufacturing (optional)');
  assert.ok(textOf(root).includes('A system has one cost index per activity. The override applies to every profile in Jita for manufacturing'));
  assert.equal(srcOf(root, 'tax'), 'manual');
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.equal(p.taxE4, 150); assert.deepEqual(p.activityTaxE4, { '1': 25 }); assert.deepEqual(p.costIndexE4, { '1': 360 });
  type(root, 'tax', '150'); await settle();
  assert.equal(input(root, 'tax').getAttribute('aria-invalid'), 'true', 'above 100% is refused');
  type(root, 'index', ''); await settle();
  assert.equal(byT(root, 'unsaved-chip').length, 1, 'clearing the override is an edit');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((x) => x.id === IDA)!.costIndexE4, undefined);
});

test('T5.1 age-esi: shown only for a profile whose structure ESI read, not after a plain system refresh', async () => {
  let clock = '2026-12-05T10:06:30Z';
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Alpha'));
  await store.putFacility(saved(IDB, 'Bravo', { source: { structureTypeId: 'esi' }, prefilledAt: '2026-12-05T10:00:00Z' }));
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: { async get() { return okBody({ security_status: 0.9, stations: [] }); } }, characterId: 1, now: () => clock });
  await view.ready;
  assert.equal(byT(root, 'age-esi').length, 0);
  click(root, 'refresh'); await settle();
  assert.equal(input(root, 'security').value, 'High-sec');
  assert.equal(byT(root, 'age-esi').length, 0, 'the system refresh read the security class, not a structure');
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(one(root, 'age-esi').textContent, 'Structures read 6 min ago');
  assert.equal(one(root, 'age-esi').tag, 'p');
  clock = '2026-12-05T10:00:10Z';
  type(root, 'label', 'Bravo 2'); await settle();
  assert.equal(one(root, 'age-esi').textContent, 'Structures read just now');
});

test('T5.1 list chips: ME and TE of the structure, beside the source chip', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  const chips = rowOf(root, IDA).all().find((k) => k.className === 'in-wchips')!;
  assert.equal(chips.kids[0]!.getAttribute('data-t'), 'profile-select'); // the board puts the checkbox first
  assert.equal(chips.kids[1]!.getAttribute('data-t'), 'field-source');
  assert.equal(chips.kids[2]!.textContent, 'ME −1.0% · TE −30.0%');
});

const pick = (root: El, id: string): void => { byT(root, 'profile-select').find((b) => b.getAttribute('data-id') === id)!.fire('click'); };
const disabled = (e: El): boolean => e.getAttribute('disabled') !== null;

test('ind-ux F1: every row has a checkbox and a Delete icon button, and the toolbar counts the ticked profiles', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  assert.equal(byT(root, 'profile-select').length, 2);
  assert.equal(byT(root, 'profile-delete').length, 2);
  const a = byT(root, 'profile-select').find((b) => b.getAttribute('data-id') === IDA)!;
  assert.equal(a.getAttribute('role'), 'checkbox'); assert.equal(a.getAttribute('tabindex'), '0');
  assert.equal(a.getAttribute('aria-label'), 'Select Alpha'); assert.equal(a.getAttribute('aria-checked'), 'false');
  const del = byT(root, 'profile-delete').find((b) => b.getAttribute('data-id') === IDA)!;
  assert.equal(del.getAttribute('aria-label'), 'Delete Alpha'); assert.equal(del.textContent, '', 'an icon button has no label text');
  assert.equal(one(root, 'delete-selected').textContent, 'Delete selected (0)'); assert.ok(disabled(one(root, 'delete-selected')));
  assert.equal(one(root, 'delete-corp').textContent, 'Delete imported structures (0)'); assert.ok(disabled(one(root, 'delete-corp')));
  assert.ok(one(root, 'delete-help').textContent.startsWith('Delete removes profiles from this computer.'));
  pick(root, IDA);
  assert.equal(one(root, 'delete-selected').textContent, 'Delete selected (1)'); assert.ok(!disabled(one(root, 'delete-selected')));
  assert.equal(byT(root, 'profile-select').find((b) => b.getAttribute('data-id') === IDA)!.getAttribute('aria-checked'), 'true');
  assert.equal(byT(root, 'delete-dialog').length, 0, 'ticking opens nothing');
});

test('ind-ux F1: Delete selected confirms with the names, Keep it deletes nothing, Delete removes them and Undo puts them back byte-equal', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  const before = JSON.stringify(store.listFacilities());
  pick(root, IDA); pick(root, IDB);
  click(root, 'delete-selected');
  assert.equal(one(root, 'delete-dialog').getAttribute('aria-label'), 'Delete 2 profiles');
  assert.equal(byT(root, 'delete-name').map((n) => n.textContent).join('|'), 'Alpha|Bravo');
  assert.ok(one(root, 'delete-count').textContent.startsWith('2 of 2 profiles will be removed from this computer.'));
  assert.equal(one(root, 'delete-confirm').textContent, 'Delete 2 profiles');
  click(root, 'delete-cancel');
  assert.equal(byT(root, 'delete-dialog').length, 0); assert.equal(store.listFacilities().length, 2);
  click(root, 'delete-selected'); click(root, 'delete-confirm'); await settle();
  assert.equal(store.listFacilities().length, 0);
  assert.equal(one(root, 'delete-notice').textContent.includes('Alpha and Bravo were removed from this computer.'), true);
  click(root, 'delete-undo'); await settle();
  assert.equal(JSON.stringify(store.listFacilities()), before, 'the restored profiles are the stored ones, byte for byte');
  assert.equal(byT(root, 'delete-notice').length, 0);
  assert.equal(byT(root, 'profile-row').length, 2);
});

test('ind-ux F1: a bulk delete that fails on the second profile keeps the first one deleted, Undo restores only that one and the notice names the error', async () => {
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Alpha')); await store.putFacility(saved(IDB, 'Bravo'));
  const before = JSON.stringify(store.listFacilities().find((f) => f.id === IDA));
  const del = store.deleteFacility.bind(store);
  store.deleteFacility = async (id: string) => { if (id === IDB) throw new Error('the disk said no'); return del(id); };
  const { root } = await mountTwo({ engine: carryEngine(), store });
  pick(root, IDA); pick(root, IDB);
  click(root, 'delete-selected'); click(root, 'delete-confirm'); await settle();
  assert.deepEqual(store.listFacilities().map((f) => f.id), [IDB], 'only the first was deleted');
  assert.ok(one(root, 'delete-notice').textContent.includes('Alpha'), one(root, 'delete-notice').textContent);
  assert.ok(!one(root, 'delete-notice').textContent.includes('Bravo were'), 'the failed one is not reported removed');
  assert.ok(root.textContent.includes('the disk said no'), 'the first error is named');
  store.deleteFacility = del;
  click(root, 'delete-undo'); await settle();
  assert.deepEqual(store.listFacilities().map((f) => f.id).sort(), [IDA, IDB].sort());
  assert.equal(JSON.stringify(store.listFacilities().find((f) => f.id === IDA)), before, 'restored byte for byte');
});

test('ind-ux F1: the row Delete asks about that one profile without opening it, and a save drops the Undo offer', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  byT(root, 'profile-delete').find((b) => b.getAttribute('data-id') === IDB)!.fire('click');
  assert.equal(one(root, 'delete-dialog').getAttribute('aria-label'), 'Delete 1 profile');
  assert.equal(byT(root, 'delete-name').map((n) => n.textContent).join('|'), 'Bravo');
  assert.equal(input(root, 'label').value, 'Alpha', 'the editor still shows the profile that was open');
  click(root, 'delete-confirm'); await settle();
  assert.equal(store.listFacilities().length, 1); assert.equal(byT(root, 'delete-undo').length, 1);
  type(root, 'label', 'Alpha 2'); await settle();
  assert.equal(byT(root, 'delete-undo').length, 0, 'an edit ends the Undo offer');
});

test('ind-ux F1: a delete from the dialog puts focus on Undo, and a double click on Delete removes once', async () => {
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Alpha')); await store.putFacility(saved(IDB, 'Bravo'));
  const calls: string[] = [];
  const del = store.deleteFacility.bind(store);
  store.deleteFacility = async (id: string) => { calls.push(id); return del(id); };
  const { root } = await mountTwo({ engine: carryEngine(), store });
  one(root, 'delete-profile').focus();
  click(root, 'delete-profile');
  const confirm = one(root, 'delete-confirm');
  confirm.fire('click'); confirm.fire('click'); await settle();
  assert.equal(calls.length, 1, calls.join(','));
  assert.equal(byT(root, 'delete-undo').length, 1);
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-undo', 'focus is not lost with the dialog');
});

test('ind-ux F1: Delete imported structures counts and deletes the profiles whose structure id came from ESI, nothing else', async () => {
  const store = await Store.open(new FakeStorage());
  const X = '01930000-0000-7000-8000-0000000000c1', Y = '01930000-0000-7000-8000-0000000000c2';
  await store.putFacility(saved(X, 'Corp one', { structureId: 1000000000001, source: { structureId: 'esi' } } as Partial<FacilityProfile>));
  await store.putFacility(saved(Y, 'Refreshed', { structureId: 1000000000002, source: { structureTypeId: 'esi' } } as Partial<FacilityProfile>));
  const { root } = await mountTwo({ engine: carryEngine(), store });
  assert.equal(one(root, 'delete-corp').textContent, 'Delete imported structures (1)');
  click(root, 'delete-corp');
  assert.equal(byT(root, 'delete-name').map((n) => n.textContent).join('|'), 'Corp one');
  click(root, 'delete-confirm'); await settle();
  assert.equal(store.listFacilities().map((f) => f.id).sort().join('|'), [IDA, IDB, Y].sort().join('|'));
});

test('T5.1 security: named High-sec, Low-sec or Null-sec, never the literal null, and a new profile needs one before it is saved', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  assert.ok(fieldEl(root, 'security').textContent.includes('Security'));
  assert.equal(fieldEl(root, 'security').textContent.includes('SDE'), false, 'the class is not read from the SDE, so the label does not say so');
  assert.equal(input(root, 'security').value, 'Null-sec');
  assert.ok(rowOf(root, IDA).textContent.includes('Null-sec'));
  assert.equal(/\bnull\b/.test(rowOf(root, IDA).textContent), false, 'the list row never says null');
  click(root, 'new-profile');
  assert.equal(input(root, 'security').value, '', 'a profile with no security read shows nothing, not "null"');
  assert.equal(srcOf(root, 'security'), 'manual');
  type(root, 'label', 'Fresh'); choose(root, 'structure-type-select', '35827'); await settle();
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().length, 2, 'nothing stored without a security class');
  assert.ok(one(root, 'msg-error').textContent.includes('security class'));
  pickSys(root, 30000142, 'Jita'); await settle();
  assert.equal(input(root, 'security').value, 'High-sec');
  type(root, 'security', 'Low-sec'); await settle();
  assert.equal(input(root, 'security').value, 'Low-sec');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((x) => x.label === 'Fresh')!.security, 'low');
  assert.ok(rowOf(root, store.listFacilities().find((x) => x.label === 'Fresh')!.id).textContent.includes('Low-sec'));
});

test('T5.1 unsaved text: typing shows "1 unsaved change" at once, before the field loses focus', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  assert.equal(footer(root), 'No unsaved changes');
  const i = input(root, 'label'); i.value = 'Typing'; i.fire('input');
  assert.equal(footer(root), '1 unsaved change');
  assert.equal(byT(root, 'unsaved-chip').length, 1);
  assert.equal(one(root, 'save').hasAttribute('disabled'), false);
  assert.equal(one(root, 'discard').hasAttribute('disabled'), false);
  i.value = 'Typing'; i.fire('input'); i.fire('change'); await settle();
  assert.equal(footer(root), '1 unsaved change');
  click(root, 'save'); await settle();
  assert.equal(footer(root), 'No unsaved changes');
});

test('T5.1 dialogs: focus moves into the dialog on open, Escape closes it', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  click(root, 'delete-profile');
  const dlg = one(root, 'delete-dialog');
  assert.ok(dlg.contains(doc.activeElement), 'focus is inside the delete dialog');
  doc.activeElement!.fire('keydown', { key: 'Escape' }); root.fire('keydown', { key: 'Escape' });
  assert.equal(byT(root, 'delete-dialog').length, 0);
  assert.equal(root.querySelectorAll('[inert]').length, 0);
  click(root, 'sov-confirm');
  assert.ok(one(root, 'sov-dialog').contains(doc.activeElement), 'focus is inside the sov dialog');
  root.fire('keydown', { key: 'Escape' });
  assert.equal(byT(root, 'sov-dialog').length, 0);
  assert.equal(one(root, 'sov-confirm').getAttribute('aria-checked'), 'false', 'Escape cancels, it never confirms');
  root.fire('keydown', { key: 'Escape' });
  assert.equal(byT(root, 'editor').length, 1, 'Escape with no dialog does nothing');
});

test('T5.1 parked: saving a new structure profile with no structure type shows a message and stores nothing', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  click(root, 'new-profile');
  type(root, 'label', 'No type'); pickSys(root, 30000142, 'Jita');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().length, 2);
  const m = one(root, 'msg-error');
  assert.equal(m.getAttribute('data-k'), 'error');
  assert.ok(m.textContent.includes('structure type'), m.textContent);
  choose(root, 'structure-type-select', '35827'); await settle();
  assert.equal(byT(root, 'msg-error').length, 0);
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().length, 3);
});

test('T5.1 parked: leaving a never-saved profile asks first; Keep keeps it, Discard moves on', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  click(root, 'new-profile');
  click(root, 'new-profile');                                    // untouched: nothing to lose, no question
  assert.equal(byT(root, 'delete-dialog').length, 0);
  type(root, 'label', 'Draft'); await settle();
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(one(root, 'delete-dialog').textContent.includes('never saved'), true);
  assert.equal(input(root, 'label').value, 'Draft', 'the draft is still there under the question');
  click(root, 'delete-cancel'); await settle();
  assert.equal(byT(root, 'delete-dialog').length, 0);
  assert.equal(input(root, 'label').value, 'Draft');
  rowOf(root, IDB).fire('click'); await settle();
  click(root, 'delete-confirm'); await settle();
  assert.equal(input(root, 'label').value, 'Bravo');
  assert.equal(store.listFacilities().length, 2, 'nothing was deleted from the store');
  click(root, 'new-profile'); type(root, 'label', 'Again'); await settle();
  click(root, 'new-profile'); await settle();
  assert.equal(byT(root, 'delete-dialog').length, 1, 'New over a typed new profile asks too');
});

test('T5.1 typing: a half-typed value that ends invalid never reaches the draft (150% tax; text in the system search with no pick)', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  typeKeys(root, 'tax', '150'); await settle();
  assert.equal(input(root, 'tax').getAttribute('aria-invalid'), 'true');
  assert.equal(footer(root), 'No unsaved changes', 'the valid prefix "15" (15%) was taken back');
  assert.equal(one(root, 'save').hasAttribute('disabled'), true);
  search(root, '3000014x'); await settle();
  assert.equal(footer(root), 'No unsaved changes');
  assert.equal(store.listFacilities().find((p) => p.id === IDA)!.taxE4, undefined);
  typeKeys(root, 'tax', '1.5'); await settle();
  assert.equal(footer(root), '1 unsaved change');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((p) => p.id === IDA)!.taxE4, 150);
});

test('T5.1 reactions: a refinery hull asks the tax and the index for activity 11', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  choose(root, 'structure-type-select', '35836'); await settle();
  assert.equal(one(root, 'tax-field').getAttribute('aria-label'), 'Facility tax, reactions');
  assert.equal(input(root, 'acttax').getAttribute('aria-label'), 'Activity tax, reactions');
  type(root, 'index', '2'); type(root, 'acttax', '0.5'); await settle();
  assert.ok(textOf(root).includes('for reactions'));
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.deepEqual(p.costIndexE4, { '11': 200 }); assert.deepEqual(p.activityTaxE4, { '11': 50 });
});

test('T5.1 dialog focus: Escape and Cancel give focus back to the opener; a redraw keeps focus inside the dialog; Escape closes the rig picker', async () => {
  const gate = deferred<void>();
  const { root } = await mountTwo({ engine: carryEngine(), gateway: { async get() { await gate.promise; return okBody({ security_status: 0.9, stations: [] }); } } });
  click(root, 'refresh'); await settle();                         // a system read held until the dialog is open
  one(root, 'delete-profile').focus();
  click(root, 'delete-profile');
  root.fire('keydown', { key: 'Escape' });
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-profile', 'focus is back on the opener');
  click(root, 'delete-profile');
  one(root, 'delete-confirm').focus();
  gate.resolve(); await settle();                                 // a late redraw while the dialog is open
  assert.equal(input(root, 'security').value, 'High-sec', 'the late answer did redraw');
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-confirm', 'the redraw did not move focus out of where the user is');
  click(root, 'delete-cancel');
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-profile');
  slotBtn(root, 1).fire('click');
  assert.equal(byT(root, 'rig-picker').length, 1);
  root.fire('keydown', { key: 'Escape' });
  assert.equal(byT(root, 'rig-picker').length, 0, 'Escape closes the picker');
});

test('T6.1 dialog focus trap: Tab and Shift+Tab cycle inside the open dialog, and Tab from outside it goes back in', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  one(root, 'delete-profile').focus();
  click(root, 'delete-profile');
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-cancel', 'the dialog opens on its safe button');
  let ev = root.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-confirm', 'Shift+Tab on the first button wraps to the last');
  assert.equal(ev.defaultPrevented, true);
  ev = root.fire('keydown', { key: 'Tab' });
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-cancel', 'Tab on the last button wraps to the first');
  assert.equal(ev.defaultPrevented, true);
  ev = root.fire('keydown', { key: 'Tab' });
  assert.equal(ev.defaultPrevented, false, 'Tab between two buttons inside the dialog is left to the browser');
  one(root, 'new-profile').focus();                               // focus that got out (a click on the list behind the dialog)
  ev = root.fire('keydown', { key: 'Tab' });
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-cancel', 'Tab from outside the dialog goes back into it');
  assert.equal(ev.defaultPrevented, true);
  root.fire('keydown', { key: 'Escape' });
  ev = root.fire('keydown', { key: 'Tab' });
  assert.equal(ev.defaultPrevented, false, 'with no dialog Tab is not trapped');
});

test('T6.1 dialog focus: the opener keeps focus after Escape even when a late answer redraws the editor', async () => {
  const gate = deferred<void>();
  const { root } = await mountTwo({ engine: carryEngine(), gateway: { async get() { await gate.promise; return okBody({ security_status: 0.9, stations: [] }); } } });
  click(root, 'refresh'); await settle();                         // a system read still in flight when the dialog closes
  one(root, 'delete-profile').focus();
  click(root, 'delete-profile');
  root.fire('keydown', { key: 'Escape' });
  assert.equal(doc.activeElement!.getAttribute('data-t'), 'delete-profile');
  gate.resolve(); await settle();
  assert.equal(input(root, 'security').value, 'High-sec', 'the late answer did redraw');
  assert.equal(doc.activeElement?.getAttribute('data-t'), 'delete-profile', 'the redraw kept focus on the opener, not the body');
  input(root, 'label').focus();
  click(root, 'refresh'); await settle();
  assert.equal(doc.activeElement === input(root, 'label'), true, 'a redraw keeps focus in a field too');
});

// ---- The structure prefill, with the optional scope -------------------------------------------------------------------------------------
import { prefillStructure, STRUCTURE_SCOPE } from '../src/facilities/prefill.js';
import type { StructureEsi } from '../src/facilities/prefill.js';
import type { PermissionsNamespace, OptionalSet } from '@eve-cyno/plugin-api';

const SID = 1_035_000_007_946;
// A made-up structure name and owner: they reach the screen only, never the store (the recording storage below proves it).
const SNAME = 'Zz Hidden Keepstar Name';
const SOWNER = 98765432;
const structBody = { name: SNAME, owner_id: SOWNER, solar_system_id: 30000157, type_id: 35834, position: { x: 1, y: 2, z: 3 } };
const esiAt = (status: number, body: unknown = null) => ({ ...okBody(body), status });

test('T5.2 prefillStructure: no-scope without the grant (no ESI call), 403 is forbidden, a good answer gives type, system and the live name, anything else failed', async () => {
  const paths: string[] = [];
  const port = (granted: boolean, answer: () => Promise<ReturnType<typeof okBody>>): StructureEsi => ({ async granted() { return granted; }, async get(path) { paths.push(path); return answer(); } });
  assert.deepEqual(await prefillStructure(SID, port(false, async () => okBody(structBody))), { state: 'no-scope' });
  assert.equal(paths.length, 0, 'no ESI call without the scope');
  assert.deepEqual(await prefillStructure(SID, port(true, async () => esiAt(403))), { state: 'forbidden' });
  assert.equal(paths.join('|'), `/universe/structures/${SID}`);
  assert.deepEqual(await prefillStructure(SID, port(true, async () => okBody(structBody))), { structureTypeId: 35834, systemId: 30000157, name: SNAME });
  for (const bad of [async () => esiAt(404), async () => esiAt(500), async () => okBody({ name: SNAME }), async () => okBody({ type_id: 'x', solar_system_id: 30000157 }),
    async () => okBody(null), async (): Promise<ReturnType<typeof okBody>> => { throw Object.assign(new Error('nope'), { code: 'rate_limited' }); }]) {
    assert.deepEqual(await prefillStructure(SID, port(true, bad)), { state: 'failed' });
  }
  // the scope is granted to the plugin but the character's token lacks it: its own state, the user re-authorises the character
  const noToken = async (): Promise<ReturnType<typeof okBody>> => { throw Object.assign(new Error('the character has not granted the scope'), { code: 'not_permitted' }); };
  assert.deepEqual(await prefillStructure(SID, port(true, noToken)), { state: 'no-token-scope' });
  const noName = await prefillStructure(SID, port(true, async () => okBody({ ...structBody, name: 7 })));
  assert.deepEqual(noName, { structureTypeId: 35834, systemId: 30000157, name: '' });
  assert.equal(STRUCTURE_SCOPE, 'esi-universe.read_structures.v1');
});

/** A storage that records every value written to it, as JSON, so a test can prove what never reached it. */
class RecordingStorage extends FakeStorage {
  readonly seen: string[] = [];
  override set(params: { key: string; value: unknown }): Promise<true> { this.seen.push(`${params.key}=${JSON.stringify(params.value)}`); return super.set(params); }
}
/** The host's permissions namespace: the scope starts granted or not; request answers `answer` and, on granted, grants it. */
function fakePerms(granted: boolean, answer: 'granted' | 'declined' | 'error' = 'declined'): { ns: PermissionsNamespace; asked: OptionalSet[] } {
  const asked: OptionalSet[] = [];
  let on = granted;
  return { asked, ns: {
    async get() { return on ? { granted: { esi: [STRUCTURE_SCOPE] }, declined: {} } : { granted: {}, declined: { esi: [STRUCTURE_SCOPE] } }; },
    async request(items) { asked.push(items); if (answer === 'error') throw Object.assign(new Error('busy'), { code: 'rate_limited' }); if (answer === 'granted') on = true; return answer; },
  } };
}
function structGateway(paths: string[], structure: () => Promise<ReturnType<typeof okBody>> = async () => okBody(structBody)): EsiLane {
  return { async get(l, p) { paths.push(`${l}${p.path}`); if (p.path.startsWith('/universe/structures/')) return structure(); return okBody({ security_status: -0.4, stations: [] }); } };
}
async function mountStruct(o: { perms?: PermissionsNamespace; gateway: EsiLane; storage?: FakeStorage; clock?: () => string; bravoOnSid?: boolean }) {
  (globalThis as { document: unknown }).document = doc;
  const storage = o.storage ?? new FakeStorage();
  const store = await Store.open(storage);
  await store.putFacility(saved(IDA, 'Alpha', { structureId: SID, source: { structureId: 'user' } }));
  await store.putFacility(o.bravoOnSid ? saved(IDB, 'Bravo', { structureId: SID, source: { structureId: 'user' } }) : saved(IDB, 'Bravo'));
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: o.gateway, characterId: 1, now: o.clock ?? (() => '2026-12-05T10:00:00Z'), ...(o.perms ? { permissions: o.perms } : {}) });
  await view.ready;
  return { root, store, view, storage };
}

test('T5.2 structure ID: a structure profile has the field, an NPC profile does not; a typed id is a manual field', async () => {
  const { root } = await mountStruct({ gateway: structGateway([]) });
  assert.equal(input(root, 'structure').value, String(SID));
  assert.equal(srcOf(root, 'structure'), 'manual');
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(input(root, 'structure').value, '');
  type(root, 'structure', '1035000007947'); await settle();
  assert.equal(input(root, 'structure').value, '1035000007947', 'a 13-digit structure id is taken');
  type(root, 'structure', '12x'); await settle();
  assert.equal(input(root, 'structure').getAttribute('aria-invalid'), 'true');
  pickKind(root, 'npc'); await settle();
  assert.equal(fieldEl(root, 'structure') === undefined, true);
});

test('T5.2 no grant: Refresh shows the scope prompt and reads no structure; Fill by hand leaves the warning note and manual entry', async () => {
  const paths: string[] = [];
  const p = fakePerms(false);
  const { root, store } = await mountStruct({ perms: p.ns, gateway: structGateway(paths) });
  assert.equal(byT(root, 'prefill-prompt').length, 0, 'nothing before a refresh');
  click(root, 'refresh'); await settle();
  assert.equal(paths.some((x) => x.includes('/universe/structures/')), false, 'no structure read without the scope');
  const ask = one(root, 'prefill-prompt');
  assert.equal(ask.className, 'in-ask2'); assert.equal(ask.getAttribute('data-k'), 'warn');
  assert.ok(ask.textContent.startsWith('Read the structure name and type from ESI?'));
  assert.ok(ask.textContent.includes('to read the name, type and system of structures you can dock at. It is optional. The name is shown live and never stored.'));
  assert.equal(one(root, 'prefill-allow').getAttribute('data-pri'), '1');
  assert.equal(one(root, 'prefill-allow').textContent, 'Allow');
  assert.equal(one(root, 'prefill-manual').textContent, 'Fill by hand');
  assert.equal(byT(root, 'prefill-note').length, 0);
  click(root, 'prefill-manual'); await settle();
  assert.equal(byT(root, 'prefill-prompt').length, 0);
  assert.equal(one(root, 'prefill-note').getAttribute('data-k'), 'warn');
  assert.ok(one(root, 'prefill-note').textContent.startsWith('ESI forbade reading this structure'));
  assert.ok(one(root, 'prefill-note').textContent.includes('Choose the structure type and system yourself'));
  assert.equal(p.asked.length, 0, 'Fill by hand asks the host nothing');
  choose(root, 'structure-type-select', '35826'); await settle();      // manual entry still works
  assert.equal(srcOf(root, 'type'), 'manual');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((x) => x.id === IDA)!.structureTypeId, 35826);
  assert.equal(byT(root, 'age-esi').length, 0, 'no structure was read');
});

test('T5.2 no grant: Allow asks for exactly the optional scope; Not now leaves the warning note; Allow on a scope already granted reads the structure', async () => {
  const declined = fakePerms(false, 'declined');
  const a = await mountStruct({ perms: declined.ns, gateway: structGateway([]) });
  click(a.root, 'refresh'); await settle();
  click(a.root, 'prefill-allow'); await settle();
  assert.equal(JSON.stringify(declined.asked), JSON.stringify([{ esi: [STRUCTURE_SCOPE] }]));
  assert.equal(byT(a.root, 'prefill-prompt').length, 0);
  assert.equal(one(a.root, 'prefill-note').getAttribute('data-k'), 'warn');
  const paths: string[] = [];
  const granted = fakePerms(false, 'granted');
  const b = await mountStruct({ perms: granted.ns, gateway: structGateway(paths) });
  click(b.root, 'refresh'); await settle();
  click(b.root, 'prefill-allow'); await settle(8);
  assert.ok(paths.includes(`1/universe/structures/${SID}`), 'the read ran on lane 1 after the grant');
  assert.equal(one(b.root, 'prefill-note').getAttribute('data-k'), null);
  const failing = fakePerms(false, 'error');
  const c = await mountStruct({ perms: failing.ns, gateway: structGateway([]) });
  click(c.root, 'refresh'); await settle();
  click(c.root, 'prefill-allow'); await settle();
  assert.ok(one(c.root, 'msg-error').textContent.includes('Could not ask for the permission'));
  // a host without the permissions namespace: the prompt still draws, Allow leaves manual entry
  const d = await mountStruct({ gateway: structGateway([]) });
  click(d.root, 'refresh'); await settle();
  click(d.root, 'prefill-allow'); await settle();
  assert.equal(one(d.root, 'prefill-note').getAttribute('data-k'), 'warn');
});

test('T5.2 granted: type and system come from ESI, the name is shown live only; the store holds the listed fields and never sees the name or owner', async () => {
  const storage = new RecordingStorage();
  const paths: string[] = [];
  const { root, store } = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway(paths), storage });
  storage.seen.length = 0;
  click(root, 'refresh'); await settle(8);
  assert.equal(paths.join('|'), `1/universe/structures/${SID}|1/universe/systems/30000157`);
  assert.equal(typeOf(root), '35834'); assert.equal(srcOf(root, 'type'), 'esi');
  assert.equal(input(root, 'system').value, 'Otela'); assert.equal(srcOf(root, 'system'), 'esi');
  assert.equal(input(root, 'security').value, 'Null-sec');
  const note = one(root, 'prefill-note');
  assert.ok(note.textContent.includes(SNAME), 'the name is shown live');
  assert.ok(note.textContent.endsWith('Structure type and system were read from ESI. The structure name is shown live and never stored.'));
  assert.equal(one(root, 'age-esi').textContent, 'Structures read just now');
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.deepEqual(Object.keys(p).sort(), ['id', 'kind', 'label', 'prefilledAt', 'rigTypeIds', 'security', 'source', 'structureId', 'structureTypeId', 'systemId']);
  assert.equal(p.structureId, SID); assert.equal(p.structureTypeId, 35834); assert.equal(p.systemId, 30000157); assert.equal(p.prefilledAt, '2026-12-05T10:00:00Z');
  assert.deepEqual({ ...p.source }, { structureId: 'user', structureTypeId: 'esi', systemId: 'esi', security: 'esi' });
  assert.ok(storage.seen.length > 0, 'the save reached the storage');
  for (const w of storage.seen) {
    assert.equal(w.includes(SNAME), false, 'the structure name never reaches the storage');
    assert.equal(w.includes(String(SOWNER)), false, 'nor the owner');
    assert.equal(w.includes('position'), false);
  }
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(byT(root, 'prefill-note').length, 0, 'the note clears on a switch');
  rowOf(root, IDA).fire('click'); await settle();
  assert.equal(byT(root, 'prefill-note').length, 0);
  assert.equal(root.textContent.includes(SNAME), false, 'the live name is gone after the switch');
});

test('T5.2 granted: a user-set structure type is never overwritten by the structure read', async () => {
  const { root } = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([]) });
  choose(root, 'structure-type-select', '35826'); await settle();
  click(root, 'refresh'); await settle(8);
  assert.equal(typeOf(root), '35826'); assert.equal(srcOf(root, 'type'), 'manual');
  assert.equal(input(root, 'system').value, 'Otela');
});

test('T5.2 states: a 403 draws the warning note, a failed read the error message, and neither writes the profile', async () => {
  const f = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([], async () => esiAt(403)) });
  click(f.root, 'refresh'); await settle(8);
  assert.equal(one(f.root, 'prefill-note').getAttribute('data-k'), 'warn');
  assert.ok(one(f.root, 'prefill-note').textContent.startsWith('ESI forbade reading this structure'));
  assert.equal(byT(f.root, 'msg-error').length, 0, 'a 403 is a state, not an error');
  assert.equal(typeOf(f.root), '35827');
  const x = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([], async () => esiAt(502)) });
  click(x.root, 'refresh'); await settle(8);
  assert.equal(byT(x.root, 'prefill-note').length, 0);
  assert.equal(one(x.root, 'msg-error').textContent.includes('Could not read the structure from ESI'), true);
  assert.equal(typeOf(x.root), '35827');
  assert.equal(byT(x.root, 'age-esi').length, 0);
});

test('T5.2 a late structure answer for a profile the user left draws nothing and writes nothing', async () => {
  const gate = deferred<void>();
  const { root, store } = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([], async () => { await gate.promise; return okBody(structBody); }) });
  click(root, 'refresh'); await settle();
  rowOf(root, IDB).fire('click'); await settle();
  gate.resolve(); await settle(8);
  assert.equal(byT(root, 'prefill-note').length, 0, 'no note on the other profile');
  assert.equal(typeOf(root), '35827');
  assert.equal(root.textContent.includes(SNAME), false);
  rowOf(root, IDA).fire('click'); await settle();
  assert.equal(typeOf(root), '35827', 'the profile the read was for was not written');
  assert.equal(byT(root, 'unsaved-chip').length, 0);
  assert.equal(store.listFacilities().find((x) => x.id === IDA)!.structureTypeId, 35827);
  // a structure id changed while the read runs drops the answer too
  const g2 = deferred<void>();
  const two = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([], async () => { await g2.promise; return okBody(structBody); }) });
  click(two.root, 'refresh'); await settle();
  type(two.root, 'structure', '1035000007947'); await settle();
  g2.resolve(); await settle(8);
  assert.equal(typeOf(two.root), '35827');
  assert.equal(two.root.textContent.includes(SNAME), false);
});

test('T5.2 the done note names only the structure it read: editing the structure id hides the name', async () => {
  const { root } = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([]) });
  click(root, 'refresh'); await settle(8);
  assert.ok(root.textContent.includes(SNAME));
  type(root, 'structure', '1035000007947'); await settle();
  assert.equal(root.textContent.includes(SNAME), false);
});

test('T5.2 an Allow answer that comes after the user left the profile draws nothing there', async () => {
  const gate = deferred<'declined'>();
  const asked: OptionalSet[] = [];
  const perms: PermissionsNamespace = { async get() { return { granted: {}, declined: { esi: [STRUCTURE_SCOPE] } }; }, request(items) { asked.push(items); return gate.promise; } };
  const { root } = await mountStruct({ perms, gateway: structGateway([]) });
  click(root, 'refresh'); await settle();
  click(root, 'prefill-allow'); await settle();
  assert.equal(asked.length, 1);
  rowOf(root, IDB).fire('click'); await settle();
  gate.resolve('declined'); await settle();
  assert.equal(byT(root, 'prefill-note').length, 0, 'the answer belongs to the profile it was asked on');
});

const RELOAD = 'Allow reloads Industry, so your unsaved edits are lost; save them first.';

test('T5.2 the prompt asks the permission for Industry, in the board words', async () => {
  const { root } = await mountStruct({ perms: fakePerms(false).ns, gateway: structGateway([]) });
  click(root, 'refresh'); await settle();
  const said = one(root, 'prefill-prompt').all().find((k) => k.tag === 'span')!.textContent;
  assert.equal(said, 'Prefilling a structure needs one more permission for Industry: to read the name, type and system of structures you can dock at. It is optional. The name is shown live and never stored. You can fill the profile by hand instead.');
});

test('T5.2 Allow reloads the plugin: with unsaved edits the prompt says so; a request that never settles leaves no wrong state', async () => {
  const clean = await mountStruct({ perms: fakePerms(false).ns, gateway: structGateway([]) });
  click(clean.root, 'refresh'); await settle();
  assert.equal(one(clean.root, 'prefill-prompt').textContent.includes(RELOAD), false, 'no warning without unsaved edits');
  const asked: OptionalSet[] = [];
  const storage = new RecordingStorage();
  const perms: PermissionsNamespace = { async get() { return { granted: {}, declined: { esi: [STRUCTURE_SCOPE] } }; }, request(items) { asked.push(items); return new Promise(() => undefined); } };
  const { root, store } = await mountStruct({ perms, gateway: structGateway([]), storage });
  type(root, 'label', 'Alpha 2'); await settle();
  click(root, 'refresh'); await settle();
  assert.ok(one(root, 'prefill-prompt').textContent.includes(RELOAD), 'the prompt warns that Allow loses the unsaved edits');
  storage.seen.length = 0;
  click(root, 'prefill-allow'); await settle(8);
  assert.equal(asked.length, 1);
  assert.equal(byT(root, 'prefill-note').length, 0, 'no note while the host restarts the page');
  assert.equal(byT(root, 'msg-error').length, 0);
  assert.equal(storage.seen.length, 0, 'nothing written');
  assert.equal(typeOf(root), '35827');
  choose(root, 'structure-type-select', '35826'); await settle();      // manual entry still works
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((x) => x.id === IDA)!.structureTypeId, 35826);
});

test('T5.2 a token without the scope draws the re-authorise note, not the generic failure, and writes nothing', async () => {
  const gw = structGateway([], async () => { throw Object.assign(new Error('the character has not granted the scope'), { code: 'not_permitted' }); });
  const { root } = await mountStruct({ perms: fakePerms(true).ns, gateway: gw });
  click(root, 'refresh'); await settle(8);
  const n = one(root, 'prefill-note');
  assert.equal(n.getAttribute('data-k'), 'warn');
  assert.ok(n.textContent.includes('sign the character in again in Settings > Characters'));
  assert.ok(n.textContent.includes('choose the structure type and system yourself'));
  assert.equal(byT(root, 'msg-error').length, 0, 'not the generic failed message');
  assert.equal(root.textContent.includes('Could not read the structure from ESI'), false);
  assert.equal(byT(root, 'prefill-allow').length, 0, 'no new button');
  assert.equal(typeOf(root), '35827');
});

test('T5.2 a late structure answer is dropped after a switch to another profile on the same structure id', async () => {
  const gate = deferred<void>();
  const { root, store } = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([], async () => { await gate.promise; return okBody(structBody); }), bravoOnSid: true });
  click(root, 'refresh'); await settle();
  rowOf(root, IDB).fire('click'); await settle();
  gate.resolve(); await settle(8);
  assert.equal(byT(root, 'prefill-note').length, 0);
  assert.equal(root.textContent.includes(SNAME), false);
  assert.equal(byT(root, 'unsaved-chip').length, 0, 'Bravo was not written');
  assert.equal(store.listFacilities().find((x) => x.id === IDB)!.structureTypeId, 35827);
});

test('T5.2 granted: a user-set system is never overwritten by the structure read', async () => {
  const { root } = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([]) });
  pickSys(root, 30000142, 'Jita'); await settle();
  click(root, 'refresh'); await settle(8);
  assert.equal(input(root, 'system').value, 'Jita'); assert.equal(srcOf(root, 'system'), 'manual');
  assert.equal(typeOf(root), '35834'); assert.equal(srcOf(root, 'type'), 'esi');
});

test('T5.2 Fill by hand and a declined Allow are remembered for the session: Refresh does not ask again, and nothing is stored', async () => {
  for (const how of ['manual', 'declined'] as const) {
    const p = fakePerms(false, 'declined');
    const storage = new RecordingStorage();
    const { root } = await mountStruct({ perms: p.ns, gateway: structGateway([]), storage });
    storage.seen.length = 0;
    click(root, 'refresh'); await settle();
    click(root, how === 'manual' ? 'prefill-manual' : 'prefill-allow'); await settle();
    rowOf(root, IDB).fire('click'); await settle();
    rowOf(root, IDA).fire('click'); await settle();
    click(root, 'refresh'); await settle();
    assert.equal(byT(root, 'prefill-prompt').length, 0, `${how}: no second prompt`);
    assert.equal(one(root, 'prefill-note').getAttribute('data-k'), 'warn');
    assert.equal(p.asked.length, how === 'manual' ? 0 : 1, `${how}: the host is not asked again`);
    assert.equal(storage.seen.length, 0, `${how}: the answer is kept in memory only`);
  }
});

// ---- pickers by name, and a Refresh that says why it does nothing ----------------------------------------------------------------
const hasText = (e: El, x: string): boolean => e.textContent.includes(x);
const toolBtn = (root: El): El => one(root, 'refresh');
const NO_SYSTEM = 'Cannot refresh: this profile has no system';
/** A gateway for one system: its security status and its stations; a name of null fails that station's read. */
function stationGateway(paths: string[], names: Record<number, string | null>, hold?: () => Promise<unknown> | null): EsiLane {
  return { async get(_l, p) {
    paths.push(p.path);
    const wait = hold?.(); if (wait) await wait;
    const m = /^\/universe\/stations\/(\d+)$/.exec(p.path);
    if (!m) return okBody({ security_status: 0.9, stations: Object.keys(names).map(Number) });
    const name = names[Number(m[1])];
    if (name === null || name === undefined) throw new Error('station down');
    return okBody({ name });
  } };
}
const JITA = { 60003760: 'Jita IV - Moon 4', 60003761: 'Jita IV - Moon 5' };

test('T3.1 refresh with no profile open: off, and a visible line says why', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  const paths: string[] = [];
  const root = mount(doc.createElement('div'));
  await mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: stationGateway(paths, {}), characterId: 1, now: () => 't' }).ready;
  assert.equal(toolBtn(root).hasAttribute('disabled'), true);
  const why = one(root, 'refresh-why');
  assert.equal(why.textContent, 'Open or create a profile first.');
  assert.equal(why.getAttribute('id'), 'in-refresh-why');
  assert.equal(toolBtn(root).getAttribute('aria-describedby'), 'in-refresh-why');
  click(root, 'new-profile');
  assert.equal(byT(root, 'refresh-why').length, 0);
  assert.equal(toolBtn(root).hasAttribute('disabled'), false);
  assert.equal(toolBtn(root).getAttribute('aria-describedby'), null);
  // a list with nothing open (a new profile discarded)
  const two = await mountTwo();
  click(two.root, 'new-profile'); click(two.root, 'discard'); await settle();
  assert.equal(byT(two.root, 'editor').length, 0);
  assert.equal(toolBtn(two.root).hasAttribute('disabled'), true);
  assert.equal(byT(two.root, 'refresh-why').length, 1);
  assert.equal(paths.length, 0);
});

test('T3.1 refresh with no system and no structure ID: an alert under the title names it, and ESI is not asked', async () => {
  const paths: string[] = [];
  const { root } = await mountTwo({ engine: carryEngine(), gateway: stationGateway(paths, {}) });
  click(root, 'new-profile');
  click(root, 'refresh'); await settle();
  const m = one(root, 'msg-error');
  assert.equal(m.getAttribute('role'), 'alert');
  assert.equal(m.getAttribute('data-k'), 'error');
  assert.ok(hasText(m, NO_SYSTEM) && hasText(m, 'Choose a system, then press Refresh from ESI. Nothing was read.'), m.textContent);
  const kids = one(root, 'editor').kids;
  const at = kids.findIndex((k) => k.getAttribute('data-t') === 'msg-error');
  assert.ok(at >= 0 && at <= 2 && at < kids.findIndex((k) => k.className === 'in-fgrid'), `directly under the title, not at the bottom (index ${at})`);
  assert.equal(paths.length, 0, 'no ESI call');
  assert.equal(toolBtn(root).hasAttribute('disabled'), false);
  pickSys(root, 30000142, 'Jita'); await settle();
  assert.equal(byT(root, 'msg-error').length, 0, 'the alert goes once a system is chosen');
  click(root, 'new-profile'); click(root, 'delete-confirm'); await settle();
  assert.equal(byT(root, 'msg-error').length, 0, 'a new profile starts with no alert');
});

test('T3.1 refresh with a structure ID and no system reads the structure first; the alert comes only if the system is still unset', async () => {
  const paths: string[] = [];
  const a = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway(paths) });
  click(a.root, 'new-profile'); type(a.root, 'structure', String(SID)); await settle();
  click(a.root, 'refresh'); await settle(8);
  assert.equal(paths.join('|'), `1/universe/structures/${SID}|1/universe/systems/30000157`);
  assert.equal(byT(a.root, 'msg-error').length, 0, 'the structure read gave the system');
  assert.equal(input(a.root, 'system').value, 'Otela');
  const p2: string[] = [];
  const b = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway(p2, async () => esiAt(403)) });
  click(b.root, 'new-profile'); type(b.root, 'structure', String(SID)); await settle();
  click(b.root, 'refresh'); await settle(8);
  assert.equal(p2.join('|'), `1/universe/structures/${SID}`, 'the structure was asked, no system was');
  assert.ok(hasText(one(b.root, 'msg-error'), NO_SYSTEM));
  assert.equal(byT(b.root, 'prefill-note').length, 1);
  // The failed structure read counts in the shared window of failed answers: with FAILED_MAX - 1 more, no reader may send.
  for (let i = 1; i < FAILED_MAX; i++) { const t = takeSlot(monotonic()); assert.ok('open' in t); closeSlot(t, monotonic()); }
  assert.ok('waitMs' in takeSlot(monotonic()), 'the editor read filled one slot of the window');
});

test('T3.1 the editor structure read takes a slot of the shared window: a full window sends nothing and says when to try again', async () => {
  // A good read gives its slot back: the window stays empty.
  const a = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([]) });
  click(a.root, 'new-profile'); type(a.root, 'structure', String(SID)); await settle();
  click(a.root, 'refresh'); await settle(8);
  const held: Slot[] = [];
  for (let i = 0; i < FAILED_MAX; i++) { const t = takeSlot(monotonic()); assert.ok('open' in t, `slot ${i + 1} is free after a good read`); held.push(t); }
  for (const t of held) closeSlot(t, monotonic());
  // Full of failed answers: the editor asks nothing and tells the user how long to wait.
  const paths: string[] = [];
  const b = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway(paths) });
  click(b.root, 'new-profile'); type(b.root, 'structure', String(SID)); await settle();
  click(b.root, 'refresh'); await settle(8);
  assert.equal(paths.length, 0, 'nothing was sent');
  const m = one(b.root, 'msg-error');
  assert.ok(/try again in (6[0-5]|5\d) s/i.test(m.textContent), m.textContent);
  assert.ok(hasText(m, 'Too many failed ESI reads'), m.textContent);
});

test('T3.1 an editor structure read that throws closes its slot: it ages out of the window instead of staying out for good', async () => {
  const a = await mountStruct({ perms: fakePerms(true).ns, gateway: structGateway([], async () => { throw new Error('rpc lost'); }) });
  click(a.root, 'new-profile'); type(a.root, 'structure', String(SID)); await settle();
  click(a.root, 'refresh'); await settle(8);
  // An open slot never leaves the window; a closed one leaves it once the window has passed.
  const later = monotonic() + FAILED_WINDOW_MS + 1;
  for (let i = 0; i < FAILED_MAX; i++) assert.ok('open' in takeSlot(later), `slot ${i + 1} is free once the window has passed`);
});

test('T3.1 each editor structure read has its own slot wait: a later refused read of another profile does not drop a good answer', async () => {
  const gate = deferred<void>();
  const paths: string[] = [];
  const { root } = await mountStruct({ perms: fakePerms(true).ns, bravoOnSid: true, gateway: structGateway(paths, async () => { await gate.promise; return okBody(structBody); }) });
  // Alpha's read is out (it holds one slot); the rest of the window fills with failed answers.
  click(root, 'refresh'); await settle(4);
  assert.equal(paths.join('|'), `1/universe/structures/${SID}`);
  for (let i = 1; i < FAILED_MAX; i++) { const t = takeSlot(monotonic()); assert.ok('open' in t); closeSlot(t, monotonic()); }
  // Bravo's read finds no slot: it sends nothing and says so.
  rowOf(root, IDB).fire('click'); await settle();
  click(root, 'refresh'); await settle(4);
  assert.equal(paths.length, 1, 'Bravo sent nothing');
  assert.ok(hasText(one(root, 'msg-error'), 'Too many failed ESI reads'));
  // Back on Alpha, its good answer lands and fills the profile.
  rowOf(root, IDA).fire('click'); await settle();
  gate.resolve(); await settle(8);
  assert.equal(byT(root, 'msg-error').length, 0, 'no refusal on Alpha');
  assert.equal(input(root, 'system').value, 'Otela', 'the structure read gave the system');
});

test('T3.1 refresh while a read runs: the button says it is reading and is off', async () => {
  const gate = deferred<void>();
  const paths: string[] = [];
  const { root } = await mountTwo({ gateway: stationGateway(paths, {}, () => gate.promise) });
  assert.equal(toolBtn(root).textContent, 'Refresh from ESI');
  click(root, 'refresh'); await settle();
  assert.equal(toolBtn(root).textContent, 'Reading from ESI…');
  assert.equal(toolBtn(root).hasAttribute('disabled'), true);
  click(root, 'refresh'); await settle();
  assert.equal(paths.length, 1, 'no second read');
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(toolBtn(root).textContent, 'Refresh from ESI', 'the other profile is not being read');
  rowOf(root, IDA).fire('click'); await settle();
  assert.equal(toolBtn(root).textContent, 'Reading from ESI…');
  gate.resolve(); await settle();
  assert.equal(toolBtn(root).textContent, 'Refresh from ESI');
  assert.equal(toolBtn(root).hasAttribute('disabled'), false);
});

test('T3.2 kind: two choices, Structure and NPC station, with the setField rules', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine(), gateway: stationGateway([], JITA) });
  const group = fieldEl(root, 'kind').all().find((k) => k.getAttribute('role') === 'group')!;
  assert.equal(group.getAttribute('aria-label'), 'Kind');
  assert.equal(group.className, 'in-seg');
  assert.equal(fieldEl(root, 'kind').all().some((k) => k.tag === 'input'), false, 'no free text');
  const pressed = (): string => byT(root, 'kind-option').map((b) => `${b.getAttribute('data-id')}:${b.textContent}:${b.getAttribute('aria-pressed')}`).join('|');
  assert.equal(pressed(), 'structure:Structure:true|npc:NPC station:false');
  type(root, 'structure', '1035000007947'); await settle();
  pickKind(root, 'npc'); await settle();
  assert.equal(pressed(), 'structure:Structure:false|npc:NPC station:true');
  assert.equal(byT(root, 'structure-type-select').length + byT(root, 'structure-id').length, 0);
  assert.equal(srcOf(root, 'kind'), 'manual');
  choose(root, 'station-select', '60003761'); await settle();
  click(root, 'save'); await settle();
  let p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.equal(`${p.kind} ${p.stationId} ${p.structureTypeId} ${p.structureId}`, 'npc 60003761 undefined undefined');
  pickKind(root, 'structure'); await settle();
  choose(root, 'structure-type-select', '35826'); await settle();
  click(root, 'save'); await settle();
  p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.equal(`${p.kind} ${p.stationId} ${p.structureTypeId}`, 'structure undefined 35826');
});

test('T3.3 system by name: "Jita" and a pick set 30000142 and High-sec; the list shows the name', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  click(root, 'new-profile');
  const box = one(root, 'system-search');
  assert.equal(`${box.type} ${box.getAttribute('id')} ${box.placeholder} ${box.getAttribute('autocomplete')}`, 'search in-f-system Search by name off');
  assert.equal(box.getAttribute('aria-describedby'), null);
  assert.equal(byT(root, 'system-help').length, 0, 'the idle field has no wormhole note');
  assert.equal(byT(root, 'system-results').length, 0);
  type(root, 'label', 'Hub'); choose(root, 'structure-type-select', '35827'); await settle();
  box.focus();
  search(root, 'jita');
  assert.equal(one(root, 'system-results').getAttribute('aria-label'), 'Systems that match');
  assert.ok(hits(root).startsWith('Jita / High-sec'), hits(root));
  const btn = byT(root, 'system-pick')[0]!;
  assert.equal(btn.getAttribute('aria-label'), 'Choose Jita, High-sec'); assert.equal(btn.textContent, 'Choose');
  search(root, 'zzzzqq');
  assert.equal(one(root, 'system-none').textContent, 'No system matches zzzzqq.');
  assert.equal(one(root, 'system-none').getAttribute('role'), 'status');
  assert.equal(byT(root, 'system-results').length, 0);
  search(root, '');
  assert.equal(byT(root, 'system-none').length + byT(root, 'system-results').length, 0);
  search(root, 'a');
  const n = byT(root, 'system-option').length;
  assert.equal(n, 20, 'the hit list is capped');
  pickSys(root, 30000142, 'Jita'); await settle();
  assert.equal(input(root, 'system').value, 'Jita');
  assert.equal(input(root, 'security').value, 'High-sec');
  assert.equal(byT(root, 'system-results').length, 0, 'the hits close');
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.label === 'Hub')!;
  assert.equal(`${p.systemId} ${p.security} ${p.source.systemId} ${p.source.security}`, '30000142 high user sde');
  assert.ok(hasText(rowOf(root, p.id), 'Jita · High-sec'), rowOf(root, p.id).textContent);
  assert.equal(hasText(rowOf(root, p.id), '30000142'), false);
});

test('A1 the wormhole note shows only for a search with no hits, digits, or J followed by digits; aria-describedby follows it', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  click(root, 'new-profile');
  const box = one(root, 'system-search');
  box.focus();
  const state = (q: string): string => {
    search(root, q);
    return `${byT(root, 'system-help').length} ${box.getAttribute('aria-describedby')}`;
  };
  const on = '1 in-f-system-help', off = '0 null';
  assert.equal(state('jit'), off, 'a name with hits');
  assert.equal(state('zzzzqq'), on, 'no hits');
  assert.equal(one(root, 'system-help').textContent, 'A wormhole system is not in the name list yet. For now, type its system ID (31000000 to 31999999).');
  assert.equal(state('a'), off, 'the note goes again');
  assert.equal(state('31000123'), on, 'a typed wormhole ID, with its hit');
  assert.equal(byT(root, 'system-option').length, 1);
  assert.equal(state(' J123456 '), on, 'J followed by digits');
  assert.equal(state('30'), on, 'digits');
  assert.equal(state(''), off, 'the search cleared');
  assert.equal(state('   '), off, 'blank');
  state('zzzzqq'); state('zzzzq');
  assert.equal(byT(root, 'system-help').length, 1, 'typing on does not repeat the note');
});

test('T3.3 a wormhole system takes its typed ID, Null-sec; outside 31000000 to 31999999 nothing is offered', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  for (const q of ['30999999', '32000000', '3100000', '310000050']) { search(root, q); assert.equal(byT(root, 'system-option').length, 0, q); }
  search(root, '31000000'); assert.equal(hits(root), 'Wormhole system 31000000 / Null-sec');
  search(root, '31999999'); assert.equal(hits(root), 'Wormhole system 31999999 / Null-sec');
  pickSys(root, 31000005, ' 31000005 '); await settle();
  assert.equal(input(root, 'system').value, 'Wormhole system 31000005');
  assert.equal(input(root, 'security').value, 'Null-sec');
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.equal(`${p.systemId} ${p.security}`, '31000005 null');
  assert.ok(hasText(rowOf(root, IDA), 'Wormhole system 31000005 · Null-sec'));
});

test('T3.3 a changed system clears the station; the same system again keeps it; a pick replaces a typed security class', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Npc', { kind: 'npc', structureTypeId: undefined, stationId: 60003760, security: 'high', source: { stationId: 'user' } }));
  const root = mount(doc.createElement('div'));
  await mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: stationGateway([], JITA), characterId: 1, now: () => 't' }).ready;
  await settle();
  assert.equal(selectedOf(root, 'station-select'), '60003760');
  pickSys(root, 30000142, 'Jita'); await settle();
  assert.equal(selectedOf(root, 'station-select'), '60003760');
  type(root, 'security', 'Low-sec'); await settle();
  pickSys(root, 30000157, 'Otela'); await settle();
  assert.equal(selectedOf(root, 'station-select'), '');
  assert.equal(input(root, 'security').value, 'Null-sec');
});

test('T3.4 NPC station by name: picking the system reads its stations, the pick sets stationId', async () => {
  const paths: string[] = [];
  const gate = deferred<void>();
  let held = true;
  const { root, store } = await mountTwo({ engine: carryEngine(), gateway: stationGateway(paths, JITA, () => (held ? gate.promise : null)) });
  click(root, 'new-profile'); type(root, 'label', 'NPC'); pickKind(root, 'npc'); await settle();
  assert.equal(one(root, 'station-select').hasAttribute('disabled'), true);
  assert.equal(labels(root, 'station-select'), 'Choose a system first');
  assert.equal(paths.length, 0);
  pickSys(root, 30000142, 'Jita'); await settle();
  assert.equal(labels(root, 'station-select'), 'Reading stations…');
  assert.equal(one(root, 'station-select').hasAttribute('disabled'), true);
  assert.equal(one(root, 'station-reading').textContent, 'Reading stations in Jita from ESI…');
  assert.equal(one(root, 'station-reading').getAttribute('role'), 'status');
  assert.equal(toolBtn(root).textContent, 'Reading from ESI…');
  assert.equal(toolBtn(root).hasAttribute('disabled'), true);
  held = false; gate.resolve(); await settle();
  assert.equal(paths.join('|'), '/universe/systems/30000142|/universe/stations/60003760|/universe/stations/60003761');
  assert.equal(labels(root, 'station-select'), 'Choose a station|Jita IV - Moon 4|Jita IV - Moon 5');
  assert.equal(one(root, 'station-select').hasAttribute('disabled'), false);
  assert.equal(byT(root, 'station-reading').length + byT(root, 'station-partial').length, 0);
  assert.equal(selectedOf(root, 'station-select'), '', 'no station is chosen for the user');
  choose(root, 'station-select', '60003761'); await settle();
  assert.equal(selectedOf(root, 'station-select'), '60003761');
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.label === 'NPC')!;
  assert.equal(`${p.stationId} ${p.source.stationId}`, '60003761 user');
  assert.ok(hasText(rowOf(root, p.id), 'NPC station · Jita · High-sec'));
});

test('T3.4 station states: all reads failing is the error with a retry, not "no NPC station"; none and partial say so', async () => {
  const names: Record<number, string | null> = { 60003760: null, 60003761: null };
  const a = await mountTwo({ engine: carryEngine(), gateway: stationGateway([], names) });
  pickKind(a.root, 'npc'); await settle();
  const err = one(a.root, 'station-error');
  assert.equal(err.textContent, 'Could not read the stations in Jita from ESI.');
  assert.equal(`${err.getAttribute('data-k')} ${err.getAttribute('role')}`, 'bad alert');
  assert.equal(byT(a.root, 'station-none').length, 0);
  assert.equal(labels(a.root, 'station-select'), 'No station to choose');
  assert.equal(one(a.root, 'station-select').hasAttribute('disabled'), true);
  names[60003760] = 'Jita IV - Moon 4';
  assert.equal(one(a.root, 'station-retry').textContent, 'Try again');
  click(a.root, 'station-retry'); await settle();
  assert.equal(byT(a.root, 'station-error').length, 0);
  assert.equal(labels(a.root, 'station-select'), 'Choose a station|Jita IV - Moon 4');
  const part = one(a.root, 'station-partial');
  assert.equal(part.textContent, 'Some stations in Jita could not be read from ESI, so the list may be incomplete.');
  assert.equal(`${part.getAttribute('data-k')} ${part.getAttribute('role')}`, 'warn status');
  const none = await mountTwo({ engine: carryEngine(), gateway: stationGateway([], {}) });
  pickKind(none.root, 'npc'); await settle();
  assert.equal(one(none.root, 'station-none').textContent, 'Jita has no NPC station.');
  assert.equal(byT(none.root, 'station-error').length, 0);
  assert.equal(labels(none.root, 'station-select'), 'No station to choose');
  const down = await mountTwo({ engine: carryEngine(), gateway: { async get() { throw new Error('esi down'); } } });
  pickKind(down.root, 'npc'); await settle();
  assert.equal(byT(down.root, 'station-error').length, 1, 'a failed system read is the same error');
});

test('T3.4 a stored station the list does not hold stays selected', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Npc', { kind: 'npc', structureTypeId: undefined, stationId: 60000001, source: { stationId: 'user' } }));
  const root = mount(doc.createElement('div'));
  await mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: stationGateway([], JITA), characterId: 1, now: () => 't' }).ready;
  await settle();
  assert.equal(selectedOf(root, 'station-select'), '60000001');
  assert.equal(labels(root, 'station-select'), 'Choose a station|Jita IV - Moon 4|Jita IV - Moon 5|Station 60000001');
  assert.equal(byT(root, 'unsaved-chip').length, 0);
});

test('T3.5 structure type by name from the engine catalog; a stored type outside it is one extra selected option', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  assert.equal(labels(root, 'structure-type-select'), 'Choose a structure type|Sotiyo|Azbel|Tatara');
  assert.equal(one(root, 'structure-type-select').getAttribute('id'), 'in-f-type');
  assert.equal(byT(root, 'structure-type-other').length, 0);
  choose(root, 'structure-type-select', '35836'); await settle();
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.equal(`${p.structureTypeId} ${p.source.structureTypeId}`, '35836 user');
  assert.ok(hasText(rowOf(root, IDA), 'Tatara · Jita'));
  await store.putFacility(saved(IDB, 'Keep', { structureTypeId: 35834 }));
  const second = mount(doc.createElement('div'));
  await mountFacilities(second as unknown as HTMLElement, { store, engine: carryEngine(), gateway: stationGateway([], {}), characterId: 1, now: () => 't' }).ready;
  rowOf(second, IDB).fire('click'); await settle();
  assert.equal(labels(second, 'structure-type-select'), 'Choose a structure type|Sotiyo|Azbel|Tatara|Keepstar (no bonuses in Industry)');
  assert.equal(selectedOf(second, 'structure-type-select'), '35834');
  assert.equal(one(second, 'structure-type-other').hasAttribute('selected'), true);
  assert.ok(hasText(one(second, 'editor'), 'Industry has no bonuses for this structure type, so none are shown.'));
  type(second, 'label', 'Kept'); await settle();
  click(second, 'save'); await settle();
  assert.equal(store.listFacilities().find((x) => x.id === IDB)!.structureTypeId, 35834, 'never silently replaced');
});

test('T3.6 structure ID: a numeric text field with a help line; long ids stay exact', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  const i = one(root, 'structure-id');
  assert.equal(`${i.type} ${i.getAttribute('inputmode')} ${i.getAttribute('id')} ${i.getAttribute('aria-describedby')}`, 'text numeric in-f-sid in-f-sid-help');
  assert.equal(one(root, 'structure-id-help').textContent, 'Optional. With it, Refresh from ESI reads the structure and fills its type and system, but not a field you set yourself. That needs the optional read-structures access and a place on the structure\'s access list.');
  for (const v of ['1035000007947', '9007199254740991']) {
    type(root, 'structure', v); await settle();
    click(root, 'save'); await settle();
    assert.equal(String(store.listFacilities().find((x) => x.id === IDA)!.structureId), v);
  }
  type(root, 'structure', '9007199254740993'); await settle();
  assert.equal(one(root, 'structure-id').getAttribute('aria-invalid'), 'true', 'a number that would be rounded is refused');
  // Below the first Upwell id (an NPC station id, a typo): the share code would refuse it, so Save does too.
  for (const v of ['60003760', '999999999999']) {
    type(root, 'structure', v); await settle();
    assert.equal(one(root, 'structure-id').getAttribute('aria-invalid'), 'true', v);
  }
  type(root, 'structure', '1000000000000'); await settle();
  assert.equal(one(root, 'structure-id').getAttribute('aria-invalid'), null);
});

test('T3.3 the same system picked again keeps a typed security class; another system replaces it', async () => {
  const { root, store } = await mountTwo({ engine: carryEngine() });
  type(root, 'security', 'Low-sec'); await settle();
  pickSys(root, 30000142, 'Jita'); await settle();
  assert.equal(input(root, 'security').value, 'Low-sec');
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.id === IDA)!;
  assert.equal(`${p.security} ${p.source.security}`, 'low user');
  pickSys(root, 30000157, 'Otela'); await settle();
  assert.equal(input(root, 'security').value, 'Null-sec');
});

test('T3.4 a saved station is an option in the reading, error and none states too', async () => {
  const gate = deferred<void>();
  let held = true;
  const names: Record<number, string | null> = { 60003760: null };
  const mountNpc = async (gateway: EsiLane): Promise<El> => {
    (globalThis as { document: unknown }).document = doc;
    const store = await Store.open(new FakeStorage());
    await store.putFacility(saved(IDA, 'Npc', { kind: 'npc', structureTypeId: undefined, stationId: 60000001, source: { stationId: 'user' } }));
    const root = mount(doc.createElement('div'));
    await mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway, characterId: 1, now: () => 't' }).ready;
    await settle();
    return root;
  };
  const check = (root: El, placeholder: string, state: string): void => {
    assert.equal(labels(root, 'station-select'), `${placeholder}|Station 60000001`, state);
    assert.equal(selectedOf(root, 'station-select'), '60000001', state);
    assert.equal(one(root, 'station-select').hasAttribute('disabled'), true, state);
  };
  const a = await mountNpc(stationGateway([], names, () => (held ? gate.promise : null)));
  check(a, 'Reading stations…', 'reading');
  held = false; gate.resolve(); await settle();
  assert.equal(byT(a, 'station-error').length, 1);
  check(a, 'No station to choose', 'error');
  const b = await mountNpc(stationGateway([], {}));
  assert.equal(byT(b, 'station-none').length, 1);
  check(b, 'No station to choose', 'none');
});

/** A gateway whose reads of one system each wait for their own answer: `answer(i, ok)` settles the i-th system read, with its one station readable or not. */
function queuedStations(): { gateway: EsiLane; answer(i: number, ok: boolean): void; asked(): number } {
  const waiting: ((ok: boolean) => void)[] = [];
  let ok = true;
  return {
    gateway: { async get(_l, p) {
      if (p.path.startsWith('/universe/stations/')) { if (!ok) throw new Error('station down'); return okBody({ name: 'Jita IV - Moon 4' }); }
      ok = await new Promise<boolean>((r) => { waiting.push(r); });
      return okBody({ security_status: 0.9, stations: [60003760] });
    } },
    answer: (i, good) => { waiting[i]!(good); },
    asked: () => waiting.length,
  };
}

test('T3.4 an older station read that fails late does not overwrite a newer good one', async () => {
  const q = queuedStations();
  const { root } = await mountTwo({ engine: carryEngine(), gateway: q.gateway });
  pickKind(root, 'npc'); await settle();
  q.answer(0, false); await settle();
  assert.equal(byT(root, 'station-error').length, 1);
  click(root, 'refresh'); await settle();          // read 1: the older one
  click(root, 'station-retry'); await settle();    // read 2: the newer one
  assert.equal(q.asked(), 3);
  q.answer(2, true); await settle();
  assert.equal(labels(root, 'station-select'), 'Choose a station|Jita IV - Moon 4');
  q.answer(1, false); await settle(8);
  assert.equal(byT(root, 'station-error').length, 0, 'the older failure is dropped');
  assert.equal(labels(root, 'station-select'), 'Choose a station|Jita IV - Moon 4');
});

test('T3.4 a newer read that writes nothing leaves the older read its answer: the list never stays on reading', async () => {
  const waiting: { resolve(): void; reject(e: Error): void }[] = [];
  const gateway: EsiLane = { async get(_l, p) {
    if (p.path.startsWith('/universe/stations/')) return okBody({ name: 'Jita IV - Moon 4' });
    await new Promise<void>((resolve, reject) => { waiting.push({ resolve, reject }); });
    return okBody({ security_status: 0.9, stations: [60003760] });
  } };
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Npc', { kind: 'npc', structureTypeId: undefined, stationId: 60003760, source: {} }));
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway, characterId: 1, now: () => 't' });
  await view.ready; await settle();
  void view.refresh(); await settle();             // a second, newer read of the same system
  assert.equal(waiting.length, 2);
  waiting[1]!.reject(new Error('esi down')); await settle();
  waiting[0]!.resolve(); await settle(8);
  assert.equal(labels(root, 'station-select'), 'Choose a station|Jita IV - Moon 4');
});

test('T3.3 a redraw while the user types in the system search keeps the caret', async () => {
  const gate = deferred<void>();
  const { root } = await mountTwo({ engine: carryEngine(), gateway: stationGateway([], JITA, () => gate.promise) });
  pickKind(root, 'npc'); await settle();
  const before = one(root, 'system-search');
  before.focus();
  search(root, 'Jita');
  before.setSelectionRange(1, 3);
  gate.resolve(); await settle();
  const after = one(root, 'system-search');
  assert.ok(after !== before, 'the late station answer redrew the editor');
  assert.ok(doc.activeElement === after, 'focus stays in the box');
  assert.equal(after.value, 'Jita');
  assert.equal(`${after.selectionStart} ${after.selectionEnd}`, '1 3');
});

// ---- share views: export and import ------------------------------------------------------------------------------------------------------------
// Codes are built and read here with Buffer, apart from share.ts, from the wire form `evecyno-facilities:1:<base64url JSON {"profiles":[...]}>`.
const PREFIX = 'evecyno-facilities:1:';
const codeFor = (profiles: unknown[]): string => PREFIX + Buffer.from(JSON.stringify({ profiles })).toString('base64url');
const readCode = (c: string): Record<string, unknown>[] => (JSON.parse(Buffer.from(c.slice(PREFIX.length), 'base64url').toString('utf8')) as { profiles: Record<string, unknown>[] }).profiles;
const shared = (label: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ label, kind: 'structure', systemId: 30000142, security: 'high', structureTypeId: 35827, rigTypeIds: [], ...o });
const paste = (root: El, v: string): void => { const t = one(root, 'import-code'); t.value = v; t.fire('input'); };
const labelsIn = (store: Store): string => store.listFacilities().map((p) => p.label).sort().join('|');
const whyText = (root: El): string => byT(root, 'refresh-why').map((e) => e.textContent).join('');
const off = (root: El, t: string): boolean => one(root, t).hasAttribute('disabled');
const mountShare = () => mountTwo({ engine: carryEngine() });
const NOTE_WITH_ID = 'The structure ID and the label are included. Anyone who has the code can read them.';
const NOTE_LEFT_OUT = 'The structure ID is left out of this code.';
const NOTE_ESI_REPLACED = 'The structure ID is left out of this code. The structure name read from ESI is replaced by its type and system.';

test('the export view says the label is included', async () => {
  const { store } = await mountShare();
  await store.putFacility(saved(IDA, 'Corp Secret Keep', { structureId: 1035000007946, source: { label: 'esi', structureId: 'esi' } }));
  const root = mount(doc.createElement('div'));
  await mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: { async get() { return okBody({ security_status: 0.9, stations: [] }); } }, characterId: 1, now: () => 't' }).ready;
  click(root, 'export-profile');
  assert.equal(one(root, 'export-note').textContent, NOTE_WITH_ID);
  assert.deepEqual(readCode(one(root, 'export-code').value).map((p) => [p.label, p.structureId]), [['Corp Secret Keep', 1035000007946]]);
  const box = one(root, 'export-id'); box.checked = false; box.fire('change');
  const code = one(root, 'export-code').value;
  assert.deepEqual(readCode(code).map((p) => [p.label, p.structureId]), [['Sotiyo in Jita', undefined]]);
  assert.equal(Buffer.from(code.slice(PREFIX.length), 'base64url').toString('utf8').includes('Secret'), false);
  assert.equal(one(root, 'export-note').textContent, NOTE_ESI_REPLACED);
  assert.equal(store.getFacility(IDA)!.label, 'Corp Secret Keep', 'the stored profile keeps its label');
  // The import preview line names the same type and system the label carries.
  click(root, 'export-done');
  click(root, 'import-open');
  paste(root, code); await settle();
  const row = one(root, 'import-row');
  assert.equal(row.all().filter((k) => k.hasClass('in-name'))[0]!.textContent, 'Sotiyo in Jita');
  const line = row.all().filter((k) => k.hasClass('in-ms'))[0]!.textContent;
  assert.ok(line.startsWith('Jita · ') && line.includes(' · Sotiyo · '), line);
});

test('T5 export: the code of the saved profile is in a read-only field, with Select all and the structure ID said and optional', async () => {
  const { store } = await mountShare();
  await store.putFacility(saved(IDA, 'Alpha', { structureId: 1035000007946 }));
  const root = mount(doc.createElement('div')); // a second view reads the structure id that was just stored
  await mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: { async get() { return okBody({ security_status: 0.9, stations: [] }); } }, characterId: 1, now: () => 't' }).ready;
  click(root, 'export-profile');
  assert.equal(one(root, 'export-panel').getAttribute('data-id'), IDA);
  assert.equal(byT(root, 'editor').length, 0, 'the export view takes the editor pane');
  assert.equal(rowOf(root, IDA).getAttribute('aria-selected'), 'true');
  const field = one(root, 'export-code');
  assert.equal(field.tag, 'textarea');
  assert.equal(field.hasAttribute('readonly'), true);
  assert.equal(field.value.startsWith(PREFIX), true);
  assert.deepEqual(readCode(field.value).map((p) => [p.label, p.structureId]), [['Alpha', 1035000007946]]);
  assert.ok(one(root, 'export-panel').textContent.includes('Press Select all, then Ctrl+C to copy the code.'));
  assert.equal(one(root, 'export-saved').textContent, 'The code holds the saved profile. Unsaved changes are not in it.');
  assert.equal(one(root, 'export-note').textContent, NOTE_WITH_ID);
  assert.equal(whyText(root), 'Close the export first.');
  assert.equal(off(root, 'refresh'), true);
  const shows: unknown[] = [];
  Object.assign(one(root, 'export-code'), { scrollIntoView: (o: unknown): void => { shows.push(o); } });
  click(root, 'export-select');
  assert.deepEqual(shows, [{ block: 'nearest' }], 'the field is brought into view');
  const f = one(root, 'export-code');
  assert.equal(`${f.selectionStart} ${f.selectionEnd}`, `0 ${f.value.length}`);
  assert.ok(doc.activeElement === f, 'Select all focuses the field');
  const box = one(root, 'export-id');
  assert.equal(box.checked, true);
  box.checked = false; box.fire('change');
  assert.equal(readCode(one(root, 'export-code').value)[0]!.structureId, undefined);
  assert.equal(one(root, 'export-note').textContent, NOTE_LEFT_OUT, 'a user label is not replaced, so the note says nothing of it');
  const box2 = one(root, 'export-id'); box2.checked = true; box2.fire('change');
  assert.equal(readCode(one(root, 'export-code').value)[0]!.structureId, 1035000007946);
  click(root, 'export-done');
  assert.equal(byT(root, 'export-panel').length, 0);
  assert.equal(input(root, 'label').value, 'Alpha');
  assert.equal(whyText(root), '');
});

test('T5 export: unsaved edits are not in the code and survive the export view', async () => {
  const { root } = await mountShare();
  type(root, 'label', 'Edited'); await settle();
  click(root, 'export-profile');
  assert.equal(readCode(one(root, 'export-code').value)[0]!.label, 'Alpha');
  click(root, 'export-done');
  assert.equal(input(root, 'label').value, 'Edited');
  assert.equal(byT(root, 'unsaved-chip').length, 1);
  click(root, 'export-all');
  assert.equal(one(root, 'export-panel').getAttribute('data-id'), 'all');
  assert.deepEqual(readCode(one(root, 'export-code').value).map((p) => p.label), ['Alpha', 'Bravo']);
  assert.ok(one(root, 'export-panel').textContent.includes('Export all 2 profiles'));
  assert.equal(one(root, 'export-saved').textContent, 'The code holds the saved profiles. Unsaved changes are not in it.');
  assert.equal(byT(root, 'profile-row').every((r) => r.getAttribute('aria-selected') === 'false'), true);
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(byT(root, 'export-panel').length, 0, 'a profile row closes the view');
  assert.equal(input(root, 'label').value, 'Bravo');
  rowOf(root, IDA).fire('click'); await settle();
  assert.equal(input(root, 'label').value, 'Edited');
});

test('T5 views: a never-saved profile is not lost by export-all or import, and leaving it from a view still asks', async () => {
  const { root } = await mountShare();
  click(root, 'new-profile'); await settle();
  type(root, 'label', 'Fresh'); await settle();
  assert.equal(off(root, 'export-profile'), true, 'a never-saved profile has no code');
  click(root, 'export-all'); click(root, 'export-done');
  assert.equal(input(root, 'label').value, 'Fresh');
  click(root, 'import-open'); click(root, 'import-cancel');
  assert.equal(input(root, 'label').value, 'Fresh');
  click(root, 'import-open');
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(byT(root, 'import-panel').length, 0);
  assert.equal(byT(root, 'delete-dialog').length, 1, 'the discard question');
  click(root, 'delete-cancel');
  assert.equal(input(root, 'label').value, 'Fresh');
});

test('T5 export: off above 50 profiles with the reason, and off for a profile that cannot travel', async () => {
  const store = await Store.open(new FakeStorage());
  for (let i = 0; i < 49; i++) await store.putFacility(saved(`01930000-0000-7000-8000-0000000001${String(i).padStart(2, '0')}`, `P${i}`));
  const many = await mountTwo({ store, engine: carryEngine() });
  assert.equal(off(many.root, 'export-all'), true);
  assert.equal(one(many.root, 'export-all-why').textContent, 'You have 51 profiles. A code holds at most 50, so Export all is off. Export profiles one at a time.');
  assert.equal(one(many.root, 'export-all').getAttribute('aria-describedby'), one(many.root, 'export-all-why').getAttribute('id'));
  click(many.root, 'export-all');
  assert.equal(byT(many.root, 'export-panel').length, 0);

  const { root, store: two } = await mountShare();
  assert.equal(off(root, 'export-all'), false);
  assert.equal(byT(root, 'export-all-why').length, 0);
  await two.putFacility(saved(IDA, 'Alpha', { systemId: 5 }));
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(off(root, 'export-profile'), false);
  assert.equal(off(root, 'export-all'), false, 'the list still holds the old profile until it reloads');
  type(root, 'label', 'Bravo 2'); click(root, 'save'); await settle();
  assert.equal(off(root, 'export-all'), true);
  assert.ok(one(root, 'export-all-why').textContent.startsWith('"Alpha": system 5 is not a known solar system.'));
  rowOf(root, IDA).fire('click'); await settle();
  assert.equal(off(root, 'export-profile'), true);
  assert.ok(textOf(root).includes('"Alpha": system 5 is not a known solar system.'));
  click(root, 'export-profile');
  assert.equal(byT(root, 'export-panel').length, 0);
});

test('T5 import: paste shows a preview and writes nothing until Import; then the profiles are added', async () => {
  const gets: string[] = [];
  const { root, store, view } = await mountTwo({ engine: carryEngine(), gateway: { async get(_l, p) { gets.push(p.path); return okBody({ security_status: 0.9, stations: [] }); } } });
  click(root, 'import-open');
  assert.equal(whyText(root), 'Close the import first.');
  assert.equal(off(root, 'refresh'), true);
  await view.refresh(); await settle();
  assert.equal(gets.length, 0, 'Refresh is off while the import is open');
  assert.equal(off(root, 'import-confirm'), true);
  assert.ok(one(root, 'import-panel').textContent.includes('Nothing is saved until you press Import.'));
  assert.equal(byT(root, 'profile-row').every((r) => r.getAttribute('aria-selected') === 'false'), true);

  paste(root, codeFor([shared('Alpha', { rigTypeIds: [37174, 43709] }), shared('Hole', { systemId: 31000123, security: 'null' })]));
  const rows = byT(root, 'import-row');
  assert.deepEqual(rows.map((r) => r.getAttribute('data-id')), ['1', '2']);
  assert.deepEqual(rows.map((r) => r.all().filter((k) => k.hasClass('in-name') || k.hasClass('in-ms')).map((k) => k.textContent).join(' / ')), [
    'Alpha / Jita · High-sec · Sotiyo · Rigs: Standup XL-Set Structure Component Manufacturing Efficiency I, Standup XL-Set Advanced Medium Ship Manufacturing Efficiency I',
    'Hole / Wormhole system 31000123 · Null-sec · Sotiyo · Rigs: no rigs',
  ]);
  assert.ok(one(root, 'import-preview').textContent.includes('2 profiles in this code'));
  assert.equal(labelsIn(store), 'Alpha|Bravo', 'the preview writes nothing');
  assert.equal(off(root, 'import-confirm'), false);
  click(root, 'import-confirm'); await settle();
  assert.equal(labelsIn(store), 'Alpha|Alpha (2)|Bravo|Hole');
  assert.equal(byT(root, 'import-panel').length, 0);
  assert.equal(byT(root, 'profile-row').length, 4);
  assert.equal(input(root, 'label').value, 'Alpha', 'the open profile stays open');
});

test('T5 import: the preview keeps the code\'s security class and says so where the systems list gives another', async () => {
  const { root, store } = await mountShare();
  click(root, 'import-open');
  paste(root, codeFor([shared('Claimed low', { security: 'low' }), shared('Claimed null', { security: 'null' }), shared('Right')]));
  const lines = byT(root, 'import-row').map((r) => r.all().filter((k) => k.hasClass('in-ms'))[0]!.textContent);
  assert.deepEqual(lines, [
    'Jita · Low-sec as the code says; the systems list gives High-sec · Sotiyo · Rigs: no rigs',
    'Jita · Null-sec as the code says; the systems list gives High-sec · Sotiyo · Rigs: no rigs',
    'Jita · High-sec · Sotiyo · Rigs: no rigs',
  ]);
  click(root, 'import-confirm'); await settle();
  assert.deepEqual(store.listFacilities().filter((p) => p.label.startsWith('Claimed')).map((p) => p.security).sort(), ['low', 'null'], 'the code\'s class is kept');
});

test('T5 editor: a label is stored trimmed, so a saved label never has white space at either end', async () => {
  const { root, store } = await mountShare();
  type(root, 'label', '  Padded name \u3000');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().some((p) => p.label === 'Padded name'), true);
  assert.equal(off(root, 'export-profile'), false);
});

test('T5 import: a refused code shows one reason and writes nothing', async () => {
  const { root, store } = await mountShare();
  click(root, 'import-open');
  const cases: [string, string, string][] = [
    ['not-facilities', 'hello', 'This is not a facilities code, so nothing was changed.'],
    ['other-version', 'evecyno-facilities:2:abcd', 'This code was made by another version of Industry, so nothing was changed.'],
    ['too-long', PREFIX + 'A'.repeat(66000), 'This code is longer than 64 KiB, so nothing was changed.'],
    ['too-many', codeFor(Array.from({ length: 51 }, (_, i) => shared(`N${i}`))), 'This code holds more than 50 profiles, so nothing was changed.'],
    ['damaged', PREFIX + 'W3sibGFiZWwiOiJTb3Rp', 'This code cannot be read because it is damaged, so nothing was changed.'],
    ['bad-value', codeFor([shared('Good'), shared('Bad', { taxE4: -1 })]), 'A profile in this code has a value that is not allowed, so nothing was changed.'],
    ['bad-value', codeFor([{ ...shared('Bad'), 'rig 5 ': 1 }]), 'A profile in this code has a value that is not allowed, so nothing was changed.'],
    ['bad-value', codeFor([shared('Bad', { services: [35878, 1] })]), 'A profile in this code has a value that is not allowed, so nothing was changed.'],
    ['bad-value', codeFor([shared(' Bad')]), 'A profile in this code has a value that is not allowed, so nothing was changed.'],
    ['bad-value', codeFor([{ label: 'Bad', kind: 'npc', systemId: 30000142, security: 'high', stationId: 1035000007946, rigTypeIds: [] }]), 'A profile in this code has a value that is not allowed, so nothing was changed.'],
    ['unknown-system', codeFor([shared('Bad', { systemId: 5 })]), 'A profile in this code names an unknown system, so nothing was changed.'],
    ['unknown-structure', codeFor([shared('Bad', { structureTypeId: 999999 })]), 'A profile in this code names an unknown structure type, so nothing was changed.'],
    ['unknown-rig', codeFor([shared('Bad', { rigTypeIds: [37146] })]), 'A profile in this code has an unknown rig, or a rig that does not fit its structure, so nothing was changed.'],
  ];
  for (const [reason, code, sentence] of cases) {
    paste(root, code);
    const err = one(root, 'import-error');
    assert.equal(`${err.getAttribute('data-id')} ${err.getAttribute('data-k')} ${err.getAttribute('role')}`, `${reason} bad alert`);
    assert.equal(err.textContent, sentence);
    assert.equal(one(root, 'import-code').getAttribute('aria-invalid'), 'true');
    assert.equal(byT(root, 'import-preview').length, 0);
    assert.equal(off(root, 'import-confirm'), true);
    click(root, 'import-confirm'); await settle();
    assert.equal(labelsIn(store), 'Alpha|Bravo', reason);
  }
  paste(root, '');
  assert.equal(byT(root, 'import-error').length, 0);
  assert.equal(one(root, 'import-code').hasAttribute('aria-invalid'), false);
});

test('T5 import: an edit of the pasted text replaces the preview, so Import writes exactly what is shown; the caret stays', async () => {
  const { root, store } = await mountShare();
  click(root, 'import-open');
  const good = codeFor([shared('First')]);
  paste(root, good);
  assert.equal(byT(root, 'import-row').length, 1);
  paste(root, good.slice(0, -3));
  assert.equal(byT(root, 'import-preview').length, 0, 'the old preview is gone');
  assert.equal(off(root, 'import-confirm'), true);
  const box = one(root, 'import-code');
  box.focus(); box.value = codeFor([shared('Second')]); box.setSelectionRange(2, 5); box.fire('input');
  const after = one(root, 'import-code');
  assert.ok(doc.activeElement === after, 'focus stays in the box');
  assert.equal(`${after.selectionStart} ${after.selectionEnd}`, '2 5');
  assert.equal(after.value, codeFor([shared('Second')]));
  click(root, 'import-confirm'); await settle();
  assert.equal(labelsIn(store), 'Alpha|Bravo|Second');
});

test('T5 import: a double click imports once, and the view cannot be left while it writes', async () => {
  const real = await Store.open(new FakeStorage());
  const { root, store } = await mountTwo({ engine: carryEngine(), store: real });
  const gate = deferred<void>();
  const put = store.putFacility.bind(store);
  store.putFacility = async (p) => { await gate.promise; await put(p); };
  click(root, 'import-open');
  paste(root, codeFor([shared('Once')]));
  const button = one(root, 'import-confirm');
  button.fire('click'); button.fire('click');
  assert.equal(off(root, 'import-confirm'), true);
  assert.equal(off(root, 'import-cancel'), true);
  assert.equal(one(root, 'import-code').hasAttribute('readonly'), true);
  rowOf(root, IDB).fire('click'); click(root, 'new-profile'); click(root, 'export-all');
  assert.equal(byT(root, 'import-panel').length, 1);
  gate.resolve(); await settle(8);
  assert.equal(labelsIn(store), 'Alpha|Bravo|Once');
  assert.equal(byT(root, 'import-panel').length, 0);
});

test('T5 import: storage full says so and leaves the profiles as they were; another store failure is told as it is', async () => {
  const { root, store } = await mountShare();
  const put = store.putFacility.bind(store);
  let n = 0, code = 'store_full';
  store.putFacility = async (p) => { if (++n % 2 === 0) throw Object.assign(new Error('storage quota exceeded'), { code }); await put(p); };
  click(root, 'import-open');
  paste(root, codeFor([shared('One'), shared('Two')]));
  click(root, 'import-confirm'); await settle(8);
  assert.equal(one(root, 'import-error').getAttribute('data-id'), 'storage-full');
  assert.equal(one(root, 'import-error').textContent, 'Storage is full, so nothing was changed.');
  assert.equal(labelsIn(store), 'Alpha|Bravo');
  assert.equal(byT(root, 'profile-row').length, 2);
  assert.equal(off(root, 'import-cancel'), false);
  code = 'unavailable';
  click(root, 'import-confirm'); await settle(8);
  assert.equal(one(root, 'import-error').textContent, 'Import failed: storage quota exceeded. Nothing was imported.');
  assert.equal(one(root, 'import-error').hasAttribute('data-id'), false);
  // a roll back that fails must not claim that nothing was changed
  code = 'store_full';
  store.deleteFacility = async () => { throw new Error('no'); };
  click(root, 'import-confirm'); await settle(8);
  assert.ok(one(root, 'import-error').textContent.endsWith('1 imported profile could not be removed; delete it by hand.'));
  assert.equal(byT(root, 'profile-row').length, 3, 'the list shows what is really stored');
});

test('T5 import: a label with markup reaches the page as text only', async () => {
  const { root } = await mountShare();
  click(root, 'import-open');
  const evil = '<img src=x onerror=alert(1)>';
  paste(root, codeFor([shared(evil)]));
  assert.equal(one(root, 'import-row').all().filter((k) => k.hasClass('in-name'))[0]!.textContent, evil);
  assert.equal(root.all().some((k) => k.tag === 'img'), false);
  click(root, 'import-confirm'); await settle();
  assert.equal(byT(root, 'profile-row').some((r) => r.textContent.includes(evil)), true);
  assert.equal(root.all().some((k) => k.tag === 'img'), false);
});

test('T5 import from the empty state: the panel stands alone and the first imported profile opens', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: { async get() { return okBody({}); } }, characterId: 1, now: () => 't' });
  await view.ready;
  assert.equal(byT(root, 'msg-empty').length, 1);
  click(root, 'import-open');
  assert.equal(byT(root, 'msg-empty').length, 0);
  assert.equal(byT(root, 'profile-list').length, 0);
  assert.equal(byT(root, 'import-panel').length, 1);
  assert.equal(whyText(root), 'Close the import first.');
  click(root, 'import-cancel');
  assert.equal(byT(root, 'msg-empty').length, 1);
  click(root, 'import-open');
  paste(root, codeFor([shared('Brought')]));
  assert.ok(one(root, 'import-preview').textContent.includes('1 profile in this code'));
  click(root, 'import-confirm'); await settle();
  assert.equal(input(root, 'label').value, 'Brought');
  assert.equal(whyText(root), '');
});

test('T5 import stays off when the engine catalog has no rigs', async () => {
  const { root } = await mountTwo();
  assert.equal(off(root, 'import-open'), true);
  click(root, 'import-open');
  assert.equal(byT(root, 'import-panel').length, 0);
});

const NOCAT = 'Import is off: this version of Industry has no list of rigs. Update Industry.';

test('T5 import off says why, as the board draws it: the line under the list buttons, and in the empty state', async () => {
  const why = (root: El): El => {
    const line = one(root, 'import-why');
    assert.equal(line.textContent, NOCAT);
    assert.equal(line.getAttribute('id'), 'in-import-why');
    assert.equal(line.getAttribute('class'), 'in-note');
    assert.equal(one(root, 'import-open').getAttribute('aria-describedby'), 'in-import-why');
    return line;
  };
  const { root } = await mountTwo();
  const actions = one(root, 'import-open').parent!;
  assert.equal(actions.getAttribute('class'), 'in-flact');
  assert.equal(actions.kids[actions.kids.length - 1] === why(root), true, 'the last child of the list buttons');

  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  const empty = mount(doc.createElement('div'));
  await mountFacilities(empty as unknown as HTMLElement, { store, engine: stubEngine([]), gateway: { async get() { return okBody({}); } }, characterId: 1, now: () => 't' }).ready;
  const line = why(empty), box = one(empty, 'msg-empty'), row = one(empty, 'import-open').parent!;
  assert.equal(row.getAttribute('class'), 'in-wchips');
  assert.equal(line.parent === box, true, 'beside the buttons row, not inside it');
  assert.equal(box.kids.indexOf(line), box.kids.indexOf(row) + 1, 'directly after the buttons row');

  const ready = await mountShare();
  assert.equal(byT(ready.root, 'import-why').length, 0, 'no line when the catalog lists rigs');
  assert.equal(one(ready.root, 'import-open').getAttribute('aria-describedby'), null);
});

test('T5 views: focus moves into a share view and back to the button that opened it', async () => {
  const { root } = await mountShare();
  const focused = (t: string): boolean => doc.activeElement === one(root, t);
  for (const [open, inside, close] of [['export-profile', 'export-select', 'export-done'], ['export-all', 'export-select', 'export-done'], ['import-open', 'import-code', 'import-cancel']] as const) {
    one(root, open).focus();
    click(root, open);
    assert.equal(focused(inside), true, `${open}: focus on ${inside}`);
    one(root, close).focus();
    click(root, close);
    assert.equal(focused(open), true, `${close}: focus back on ${open}`);
  }
});

test('T5 import: when the write ends, focus goes to Import in the list, or back to the code field after a failure', async () => {
  const { root, store } = await mountShare();
  const focused = (t: string): boolean => doc.activeElement === one(root, t);
  const put = store.putFacility.bind(store);
  let gate = deferred<void>(), fail = true;
  store.putFacility = async (p) => { await gate.promise; if (fail) throw new Error('no'); await put(p); };
  click(root, 'import-open');
  paste(root, codeFor([shared('Once')]));
  for (const target of ['import-code', 'import-open']) {
    one(root, 'import-confirm').focus();
    click(root, 'import-confirm');
    doc.activeElement = null; // a real browser refuses focus on the disabled buttons of the busy redraw, so it is on the body
    gate.resolve(); await settle(8);
    assert.equal(focused(target), true, `focus on ${target}`);
    gate = deferred<void>(); fail = false;
  }
  assert.equal(labelsIn(store), 'Alpha|Bravo|Once');
});

test('T5 views: pressing the button of the view that is already open keeps what it holds', async () => {
  const { root } = await mountShare();
  click(root, 'import-open');
  const code = codeFor([shared('Kept')]);
  paste(root, code);
  click(root, 'import-open');
  assert.equal(one(root, 'import-code').value, code);
  assert.equal(byT(root, 'import-row').length, 1);
  assert.equal(off(root, 'import-confirm'), false);
  assert.equal(doc.activeElement === one(root, 'import-code'), true, 'focus goes into the open view');
  click(root, 'export-all');
  const box = one(root, 'export-id'); box.checked = false; box.fire('change');
  click(root, 'export-all');
  assert.equal(one(root, 'export-id').checked, false);
});

// ---- Import from corporation -------------------------------------------------------------------------------------------------------

const CS = 'esi-corporations.read_structures.v1';
const AS = 'esi-assets.read_corporation_assets.v1';
const US = 'esi-universe.read_structures.v1';
const C1 = 98_100_001, C2 = 98_100_002;
const Y1 = 1_035_000_000_001, Y2 = 1_035_000_000_002;
/** Made-up fields of an authenticated answer: none of them may reach the store. */
const PRIVATE = ['zz-fuel-2027', 'zz_shield_vulnerable', 'zz-offline-state'];

type Ans = { status?: number; body?: unknown; pages?: number | null; lastModified?: number | null; fromCache?: boolean; throw?: string; message?: string; wait?: Promise<unknown> };
function corpEsi(answers: Record<string, Ans>) {
  const calls: string[] = [];
  const gateway: EsiLane = { async get(_l, p) {
    const page = (p as { query?: { page?: number } }).query?.page;
    const key = `${p.characterId} ${p.path}${page === undefined ? '' : ` ${page}`}`;
    calls.push(key);
    const a = answers[key];
    if (a === undefined) return { ...okBody(null), status: 404 };
    if (a.wait) await a.wait;
    if (a.throw) throw Object.assign(new Error(a.message ?? a.throw), { code: a.throw });
    return { status: a.status ?? 200, body: a.body ?? null, pages: a.pages === undefined ? 1 : a.pages, lastModified: a.lastModified === undefined ? 1000 : a.lastModified, etag: null, expiresAt: null, fromCache: a.fromCache ?? false };
  } };
  return { calls, gateway, answers };
}
const member = (c: number, corp: number): Record<string, Ans> => ({ [`${c} /characters/${c}`]: { body: { corporation_id: corp } } });
const listOf = (c: number, corp: number, a: Ans): Record<string, Ans> => ({ [`${c} /corporations/${corp}/structures`]: a });
const assetsAt = (c: number, corp: number, page: number, a: Ans): Record<string, Ans> => ({ [`${c} /corporations/${corp}/assets ${page}`]: a });
const yard = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ structure_id: Y1, type_id: 35826, system_id: 30000142, name: 'Zz Corp Yard',
  fuel_expires: PRIVATE[0], state: PRIVATE[1], services: [{ name: 'Manufacturing (Standard)', state: 'online' }, { name: 'Clone Bay', state: PRIVATE[2] }], ...over });
const slot = (loc: number, flag: string, typeId: number): Record<string, unknown> => ({ item_id: loc + typeId, location_id: loc, location_flag: flag, type_id: typeId, quantity: 1 });
const fitted = [slot(Y1, 'RigSlot0', 43716), slot(Y1, 'ServiceSlot0', 35881)];
/** One character in one corporation with one structure and one asset page. */
const oneYard = (assets: Ans = { body: fitted }, list: Ans = { body: [yard()] }): Record<string, Ans> => ({ ...member(1, C1), ...listOf(1, C1, list), ...assetsAt(1, C1, 1, assets) });

/** Several optional scopes: request answers `answer` and grants `gives` (by default every scope asked, when the answer is granted). */
function scopePerms(granted: string[], answer: 'granted' | 'declined' | 'error' | 'throws' | 'never' = 'granted', gives?: string[]) {
  const on = new Set(granted);
  const asked: string[] = [];
  const ns: PermissionsNamespace = {
    async get() { return { granted: { esi: [...on] as never }, declined: {} }; },
    request(items) {
      asked.push((items.esi ?? []).join(','));
      if (answer === 'throws') throw new Error('sync');
      if (answer === 'never') return new Promise(() => {});
      if (answer === 'error') return Promise.reject(new Error('busy'));
      for (const s of gives ?? (answer === 'granted' ? items.esi ?? [] : [])) on.add(s);
      return Promise.resolve(answer);
    },
  };
  return { ns, asked, on };
}

async function mountCorp(o: { esi?: ReturnType<typeof corpEsi>; perms?: PermissionsNamespace; characters?: number[]; seed?: FacilityProfile[]; storage?: FakeStorage; refuse?: (p: FacilityProfile) => boolean; engine?: ReturnType<typeof carryEngine>; now?: () => string; listFails?: (s: Store) => boolean } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(o.storage ?? new FakeStorage());
  for (const p of o.seed ?? []) await store.putFacility(p);
  const esi = o.esi ?? corpEsi(oneYard());
  const port = { listFacilities: () => { if (o.listFails?.(store)) throw new Error('store closed'); return store.listFacilities(); }, deleteFacility: (id: string) => store.deleteFacility(id),
    putFacility: (p: FacilityProfile) => (o.refuse?.(p) ? Promise.reject(Object.assign(new Error('full'), { code: 'store_full' })) : store.putFacility(p)) };
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store: port, engine: o.engine ?? carryEngine(), gateway: esi.gateway, characterId: 1, now: o.now ?? (() => '2026-12-09T10:00:00Z'),
    characters: (o.characters ?? [1]).map((id) => ({ id, name: `Pilot ${id}` })), permissions: o.perms ?? scopePerms([CS, AS]).ns });
  await view.ready;
  return { root, store, esi, view };
}
const importCorp = async (root: El): Promise<void> => { click(root, 'corp-import'); await settle(12); };
const panelId = (root: El): string | null => one(root, 'corp-panel').getAttribute('data-id');
const lineOf = (root: El, t: string): string => byT(root, t).map((n) => n.textContent).join('|');
const kindOf = (root: El, t: string): string => `${one(root, t).getAttribute('data-k')}/${one(root, t).getAttribute('role')}`;
const askText = (root: El): string => one(root, 'corp-prompt').all().find((k) => k.tag === 'span')!.textContent;
const corpRows = (root: El): string => byT(root, 'corp-row').map((r) => `${r.getAttribute('data-id')}:${r.all().filter((k) => k.tag === 'span').slice(1).map((k) => k.textContent).join('/')}`).join('|');
const RESULT = (a: number, u: number, n: number, s: number): string => `Added ${a}, Updated ${u}, Unchanged ${n}, Skipped ${s}.`;

test('T11 prompt: both scopes missing; Allow asks once in the click and then imports', async () => {
  const perms = scopePerms([]);
  const { root, store, esi } = await mountCorp({ perms: perms.ns });
  assert.equal(byT(root, 'msg-empty').length, 1);
  await importCorp(root);
  assert.equal(panelId(root), 'ask');
  assert.equal(esi.calls.length, 0, 'no ESI call before the answer');
  assert.equal(askText(root), `Importing needs two more permissions for Industry: to read the structure list of your corporation, and to read the assets of your corporation. Both are optional and asked only now. The structure list also needs the in-game Station Manager role; rigs need the Director role. Each structure name is saved as the profile label on this computer. Allow reloads Industry; then press Import from corporation again.`);
  assert.equal(one(root, 'corp-prompt').getAttribute('data-k'), 'warn');
  assert.equal(byT(root, 'corp-done').length, 0);
  assert.equal(one(root, 'refresh-why').textContent, 'Close the corporation import first.');
  click(root, 'corp-allow');
  assert.deepEqual(perms.asked, [`${CS},${AS}`], 'asked synchronously in the click');
  await settle(12);
  assert.equal(lineOf(root, 'corp-result'), RESULT(1, 0, 0, 0));
  assert.equal(store.listFacilities().length, 1);
});

test('T11 prompt: one scope missing asks for that one; unsaved edits warn to press Not now and save first', async () => {
  const perms = scopePerms([CS]);
  const { root } = await mountCorp({ perms: perms.ns, seed: [saved(IDA, 'Alpha')] });
  type(root, 'label', 'Edited'); await settle();
  await importCorp(root);
  assert.ok(askText(root).startsWith(`Importing needs one more permission for Industry: to read the assets of your corporation. It is optional and asked only now. `), askText(root));
  assert.ok(askText(root).endsWith(' Allow reloads Industry, so your unsaved edits are lost: press Not now, save them, then import again.'));
  // Not now closes the prompt and marks nothing, so the advice "save them, then import again" holds
  click(root, 'corp-decline'); await settle();
  assert.equal(byT(root, 'corp-panel').length, 0);
  assert.equal(input(root, 'label').value, 'Edited');
  await importCorp(root);
  assert.equal(panelId(root), 'ask');
  assert.equal(perms.asked.length, 0);
});

test('T11 declined: the refused line, nothing read, and no second prompt this session', async () => {
  const perms = scopePerms([], 'declined');
  const { root, store, esi } = await mountCorp({ perms: perms.ns });
  await importCorp(root);
  click(root, 'corp-allow'); await settle(12);
  assert.equal(panelId(root), 'refused');
  const want = 'You declined the extra permissions, so nothing was imported. Your profiles stay as they are. The permissions are not asked for again until Industry restarts.';
  assert.equal(lineOf(root, 'corp-refused'), want);
  assert.equal(kindOf(root, 'corp-refused'), 'warn/status');
  click(root, 'corp-done'); await settle();
  await importCorp(root);
  assert.equal(byT(root, 'corp-prompt').length, 0);
  assert.equal(lineOf(root, 'corp-refused'), want);
  assert.equal(perms.asked.length, 1);
  assert.equal(esi.calls.length, 0);
  assert.equal(store.listFacilities().length, 0);
});

test('T11 declined with the structure scope held: imports without rigs, says so, and does not ask again', async () => {
  const perms = scopePerms([CS], 'declined');
  const { root, store, esi } = await mountCorp({ perms: perms.ns });
  await importCorp(root);
  click(root, 'corp-allow'); await settle(12);
  assert.equal(panelId(root), 'noassets');
  assert.equal(lineOf(root, 'corp-assets-declined'), 'You declined the assets permission, so rigs were not read. The profiles were made; services come from the structure list. The assets permission is not asked for again until Industry restarts.');
  assert.ok(!esi.calls.some((c) => c.includes('/assets')));
  assert.equal(store.listFacilities()[0]!.services!.join(','), '35878');
  assert.equal(store.listFacilities()[0]!.rigTypeIds.length, 0);
  click(root, 'corp-done'); await settle();
  await importCorp(root);
  assert.equal(byT(root, 'corp-prompt').length, 0);
  assert.equal(lineOf(root, 'corp-result'), RESULT(0, 0, 1, 0));
  assert.equal(perms.asked.length, 1);
});

test('T11 a request that throws or rejects says it could not ask and imports nothing', async () => {
  for (const how of ['error', 'throws'] as const) {
    const { root, esi } = await mountCorp({ perms: scopePerms([], how).ns });
    await importCorp(root);
    click(root, 'corp-allow'); await settle(12);
    assert.equal(panelId(root), 'askfail', how);
    assert.equal(lineOf(root, 'corp-ask-failed'), 'Could not ask for the permission. Try again later; nothing was imported.');
    assert.equal(kindOf(root, 'corp-ask-failed'), 'bad/alert');
    assert.equal(esi.calls.length, 0);
  }
});

test('T11 Allow reads permissions.get again after a restart, and after a mixed answer', async () => {
  // the host restarts the page: request never settles; the new page reads the grant and does not prompt
  const perms = scopePerms([], 'never');
  const first = await mountCorp({ perms: perms.ns });
  await importCorp(first.root);
  click(first.root, 'corp-allow'); click(first.root, 'corp-allow'); await settle();
  assert.equal(perms.asked.length, 1, 'one request while it is open');
  assert.equal(panelId(first.root), 'ask');
  perms.on.add(CS); perms.on.add(AS);
  const second = await mountCorp({ perms: perms.ns });
  await importCorp(second.root);
  assert.equal(byT(second.root, 'corp-prompt').length, 0);
  assert.equal(lineOf(second.root, 'corp-result'), RESULT(1, 0, 0, 0));
  // 'granted' for only one of the two: get() decides, so no asset page is asked for
  const mixed = scopePerms([], 'granted', [CS]);
  const third = await mountCorp({ perms: mixed.ns });
  await importCorp(third.root);
  click(third.root, 'corp-allow'); await settle(12);
  assert.ok(!third.esi.calls.some((c) => c.includes('/assets')));
  assert.equal(byT(third.root, 'corp-assets-declined').length, 1);
  // the line says it is not asked again, so a scope the answer did not give is not asked for a second time
  click(third.root, 'corp-done'); await settle();
  await importCorp(third.root);
  assert.equal(byT(third.root, 'corp-prompt').length, 0);
  assert.equal(mixed.asked.length, 1);
});

test('T11 progress: the page text and bar; nothing else opens while the import runs', async () => {
  const gate = deferred<void>();
  const esi = corpEsi({ ...oneYard({ body: fitted, pages: 2 }), ...assetsAt(1, C1, 2, { body: [], pages: 2, wait: gate.promise }) });
  const { root, store } = await mountCorp({ esi, seed: [saved(IDA, 'Alpha')] });
  await importCorp(root);
  assert.equal(panelId(root), 'reading');
  assert.equal(lineOf(root, 'corp-reading'), 'Reading corporation assets, page 1 of 2…');
  const bar = one(root, 'corp-panel').all().find((k) => k.getAttribute('role') === 'progressbar')!;
  assert.equal(bar.getAttribute('class'), 'in-prog');
  assert.equal(['aria-label', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map((a) => bar.getAttribute(a)).join('|'), 'Reading corporation assets, page 1 of 2…|0|2|1');
  assert.equal(bar.kids[0]!.getAttribute('style'), 'width:50%');
  assert.equal(byT(root, 'corp-done').length, 0);
  assert.equal(off(root, 'corp-import'), true);
  rowOf(root, IDA).fire('click'); click(root, 'new-profile'); click(root, 'export-all'); await settle();
  assert.equal(panelId(root), 'reading');
  assert.equal(rowOf(root, IDA).getAttribute('aria-selected'), 'false');
  gate.resolve(); await settle(12);
  assert.equal(lineOf(root, 'corp-result'), RESULT(1, 0, 0, 0));
  assert.equal(off(root, 'corp-import'), false);
  assert.equal(store.listFacilities().length, 2);
});

test('T11 report: the result line, the rows, what is stored and nothing more; a re-import is unchanged', async () => {
  const storage = new RecordingStorage();
  const { root, store } = await mountCorp({ storage });
  await importCorp(root);
  assert.equal(panelId(root), 'done');
  assert.equal(lineOf(root, 'corp-result'), RESULT(1, 0, 0, 0));
  assert.ok(textOf(root).includes('A re-import keeps the fields you typed. Nothing is deleted.'));
  assert.equal(corpRows(root), `${Y1}:Zz Corp Yard/Jita · Azbel/Added`);
  const p = store.listFacilities()[0]!;
  assert.equal([p.label, p.structureId, p.structureTypeId, p.systemId, p.rigTypeIds.join(','), p.services!.join(',')].join('|'), `Zz Corp Yard|${Y1}|35826|30000142|43716|35881`);
  const written = storage.seen.join('\n');
  for (const secret of [...PRIVATE, 'Clone Bay']) assert.ok(!written.includes(secret) && !textOf(root).includes(secret), secret);
  assert.equal(byT(root, 'corp-skipped').length, 0);
  click(root, 'corp-done'); await settle(8);
  assert.equal(byT(root, 'corp-panel').length, 0);
  assert.equal(input(root, 'label').value, 'Zz Corp Yard', 'the editor opens on the imported profile');
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-result'), RESULT(0, 0, 1, 0));
  assert.equal(corpRows(root), `${Y1}:Zz Corp Yard/Jita · Azbel/Unchanged`);
});

test('T11 structure list states: each is its own line, with its panel state', async () => {
  const noRole = 'ESI refused the structure list: reading it needs the Station Manager role in your corporation. Nothing was imported.';
  const failed = 'ESI did not give the structure list. Nothing was imported.';
  const cases: [Record<string, Ans>, string, string, string, string][] = [
    [{ ...member(1, C1), ...listOf(1, C1, { throw: 'not_permitted', message: 'the character has not granted the scope' }) }, 'reauth', 'corp-reauth', `This character's login does not yet allow Industry to read the structure list of your corporation: sign the character in again in Settings > Characters, then press Import from corporation again. Nothing was imported.`, 'warn/status'],
    [{ ...member(1, C1), ...listOf(1, C1, { throw: 'not_permitted', message: 'the manifest does not list the scope' }) }, 'reauth', 'corp-reauth', 'Industry does not have the permission to read the structure list of your corporation. Nothing was imported. Press Import from corporation again.', 'warn/status'],
    [{ ...member(1, C1), ...listOf(1, C1, { status: 403 }) }, 'norole', 'corp-no-role', noRole, 'bad/alert'],
    [{ ...member(1, C1), ...listOf(1, C1, { status: 502 }) }, 'failed', 'corp-failed', failed, 'bad/alert'],
    [{ ...member(1, C1), ...listOf(1, C1, { body: [] }) }, 'none', 'corp-none', 'Your corporation owns no structures, so nothing was imported.', 'null/status'],
    [member(1, 1_000_001), 'npc', 'corp-npc', 'Your character is in an NPC corporation, which owns no structures. Nothing was imported.', 'null/status'],
    [{}, 'failed', 'corp-failed', "ESI did not give your character's corporation. Nothing was imported.", 'bad/alert'],
  ];
  for (const [answers, id, hook, text, kind] of cases) {
    const { root, store } = await mountCorp({ esi: corpEsi(answers) });
    await importCorp(root);
    assert.equal(panelId(root), id, hook);
    assert.equal(lineOf(root, hook), text);
    assert.equal(kindOf(root, hook), kind, hook);
    assert.equal(byT(root, 'corp-result').length, 0);
    assert.equal(byT(root, 'corp-done').length, 1);
    assert.equal(byT(root, 'corp-retry').length, hook === 'corp-failed' ? 1 : 0);
    assert.equal(store.listFacilities().length, 0);
  }
  // signed out: no prompt either
  const perms = scopePerms([]);
  const out = await mountCorp({ characters: [], perms: perms.ns });
  await importCorp(out.root);
  assert.equal(panelId(out.root), 'signedout');
  assert.equal(lineOf(out.root, 'corp-signed-out'), 'No character is signed in. Add one in Settings > Characters, then press Import from corporation. Nothing was imported.');
  // a sign-in-again answer followed by a 500 is a failed read; Try again reads again
  const esi = corpEsi({ ...member(1, C1), ...member(2, C1), ...listOf(1, C1, { throw: 'unavailable', message: 're-authorisation needed' }), ...listOf(2, C1, { status: 500 }) });
  const retry = await mountCorp({ esi, characters: [1, 2] });
  await importCorp(retry.root);
  assert.equal(lineOf(retry.root, 'corp-failed'), failed);
  Object.assign(esi.answers, listOf(2, C1, { body: [yard()] }), assetsAt(1, C1, 1, { body: fitted }));
  click(retry.root, 'corp-retry'); await settle(12);
  assert.equal(lineOf(retry.root, 'corp-result'), RESULT(1, 0, 0, 0));
});

test('T11 assets states: rigs not read, with the reason; a permission state keeps the structure services, a partial read writes neither', async () => {
  const made = ' The profiles were made; services come from the structure list.';
  const part = (why: string): string => `Rigs and services were not read: ${why}, so no rigs or services were changed.`;
  const cases: [Record<string, Ans>, string, string, string, string][] = [
    [oneYard({ status: 403 }), 'nodirector', 'corp-no-director', `Rigs were not read: reading corporation assets needs the Director role.${made}`, '35878'],
    [oneYard({ throw: 'not_permitted', message: 'the character has not granted the scope' }), 'dataoff', 'corp-data-off', `Rigs were not read: turn on corporation data for a character in Settings > Characters, then import again.${made}`, '35878'],
    [oneYard({ throw: 'unavailable', message: 're-authorisation needed' }), 'pagefail', 'corp-rigs-not-read', `Rigs were not read: sign the character in again in Settings > Characters, then import again.${made}`, '35878'],
    [oneYard({ throw: 'not_permitted', message: 'the manifest does not list the scope' }), 'pagefail', 'corp-rigs-not-read', `Rigs were not read: Industry does not have the permission to read the assets of your corporation.${made}`, '35878'],
    [oneYard({ status: 500 }), 'pagefail', 'corp-rigs-not-read', part('ESI did not give the corporation assets'), ''],
    [{ ...oneYard({ body: fitted, pages: 2 }), ...assetsAt(1, C1, 2, { status: 500 }) }, 'pagefail', 'corp-rigs-not-read', part('ESI stopped at page 2 of 2'), ''],
    [oneYard({ body: fitted, pages: 0 }), 'pagefail', 'corp-rigs-not-read', part('ESI gave no usable page count'), ''],
    [oneYard({ body: fitted, lastModified: null }), 'pagefail', 'corp-rigs-not-read', part('the pages may have been read at different times'), ''],
    [{ ...oneYard({ body: fitted, pages: 2 }), ...assetsAt(1, C1, 2, { body: [], pages: 3 }) }, 'pagefail', 'corp-rigs-not-read', part('the page count changed while reading'), ''],
    [oneYard({ body: fitted, pages: 501 }), 'pagefail', 'corp-rigs-not-read', part('the assets have more than 500 pages, more than Industry reads'), ''],
  ];
  for (const [answers, id, hook, text, services] of cases) {
    const { root, store } = await mountCorp({ esi: corpEsi(answers) });
    await importCorp(root);
    assert.equal(panelId(root), id, text);
    assert.equal(lineOf(root, hook), text);
    assert.equal(kindOf(root, hook), 'warn/status');
    assert.equal(lineOf(root, 'corp-result'), RESULT(1, 0, 0, 0));
    const p = store.listFacilities()[0]!;
    assert.equal((p.services ?? []).join(','), services, text);
    assert.equal(p.rigTypeIds.length, 0);
    assert.equal(p.structureTypeId, 35826);
  }
});

test('T11 count lines: page 1 only, skipped rows, left-out rigs and services, NPC corporations', async () => {
  const esi = corpEsi({ ...member(1, C1), ...member(2, 1_000_001),
    ...listOf(1, C1, { body: [yard(), yard({ structure_id: Y2 + 1, type_id: 35841 }), yard({ structure_id: Y2 + 2, type_id: 35840 }), yard({ structure_id: 5 })], pages: 3 }),
    ...assetsAt(1, C1, 1, { body: [slot(Y1, 'RigSlot0', 99999), slot(Y1, 'ServiceSlot0', 35892)] }) });
  const { root } = await mountCorp({ esi, characters: [1, 2] });
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-partial'), 'Showing the first 1 structure; ESI has more pages and Industry reads only the first.');
  assert.equal(lineOf(root, 'corp-skipped'), 'Skipped 2 structures of types Industry does not use (gates, beacons, jammers, Metenox) and 1 row with a value that is not valid.|Left out 1 rig Industry does not use and 1 service Industry does not use.');
  assert.equal(byT(root, 'corp-skipped').map((n) => n.getAttribute('data-k')).join('|'), 'warn|');
  assert.equal(lineOf(root, 'corp-npc-skipped'), '1 NPC corporation skipped: it owns no structures.');
  assert.equal(panelId(root), 'partial');
});

test('T11 two corporations: each gets only its own structure ids, and lines and rows name the corporation', async () => {
  // corporation 1's assets also hold a rig Industry does not use in corporation 2's structure: counted only if that id were passed
  const esi = corpEsi({ ...member(1, C1), ...member(2, C2), ...listOf(1, C1, { body: [yard()] }), ...listOf(2, C2, { body: [yard({ structure_id: Y2, name: 'Zz Other Yard', services: [{ name: 'Manufacturing (Standard)', state: 'online' }] })] }),
    ...assetsAt(1, C1, 1, { body: [...fitted, slot(Y2, 'RigSlot0', 99999)] }), ...assetsAt(2, C2, 1, { status: 403 }) });
  const { root, store } = await mountCorp({ esi, characters: [1, 2] });
  await importCorp(root);
  assert.equal(panelId(root), 'multi');
  assert.equal(byT(root, 'corp-skipped').length, 0);
  assert.ok(lineOf(root, 'corp-no-director').startsWith(`Corporation ${C2}: Rigs were not read`));
  assert.equal(corpRows(root), `${Y1}:Zz Corp Yard/Corporation ${C1} · Jita · Azbel/Added|${Y2}:Zz Other Yard/Corporation ${C2} · Jita · Azbel/Added`);
  assert.equal(lineOf(root, 'corp-result'), RESULT(2, 0, 0, 0));
  assert.equal(store.listFacilities().length, 2);
  // one corporation refused, the other imported
  const half = await mountCorp({ characters: [1, 2], esi: corpEsi({ ...oneYard(), ...member(2, C2), ...listOf(2, C2, { status: 403 }) }) });
  await importCorp(half.root);
  assert.equal(lineOf(half.root, 'corp-no-role'), `Corporation ${C2}: ESI refused the structure list: reading it needs the Station Manager role in your corporation. Nothing was imported from it.`);
  assert.equal(lineOf(half.root, 'corp-result'), RESULT(1, 0, 0, 0));
});

test('T11 a rate limit or pause stops the whole import and keeps what was merged', async () => {
  const kept = 'The import stopped: ESI rate limit or pause. What was imported before the stop is kept.';
  const two = (c2: Ans, a2: Ans) => corpEsi({ ...oneYard(), ...member(2, C2), ...member(3, 98_100_003), ...listOf(2, C2, c2), ...assetsAt(2, C2, 1, a2),
    ...listOf(3, 98_100_003, { body: [yard({ structure_id: Y2 + 9 })] }), ...assetsAt(3, 98_100_003, 1, { body: [] }) });
  const esi = two({ body: [yard({ structure_id: Y2 })] }, { throw: 'rate_limited' });
  const a = await mountCorp({ esi, characters: [1, 2, 3] });
  await importCorp(a.root);
  assert.equal(panelId(a.root), 'stopped');
  assert.equal(lineOf(a.root, 'corp-stopped'), kept);
  assert.equal(lineOf(a.root, 'corp-result'), RESULT(1, 0, 0, 0));
  assert.equal(a.store.listFacilities().map((p) => p.structureId).join(','), String(Y1));
  assert.equal(esi.calls[esi.calls.length - 1], `2 /corporations/${C2}/assets 1`, 'no ESI call after the stop');
  // the structure list stops: nothing was merged yet, so nothing is claimed kept and no count line shows
  for (const [code, text] of [['esi_paused', 'The import stopped: ESI rate limit or pause. Nothing was imported.'], ['gateway_disposed', 'The import stopped: Industry closed its ESI connection. Nothing was imported.']] as const) {
    const b = await mountCorp({ esi: two({ throw: code }, {}), characters: [1, 2, 3] });
    await importCorp(b.root);
    assert.equal(panelId(b.root), 'stopped');
    assert.equal(lineOf(b.root, 'corp-stopped'), text);
    assert.equal(byT(b.root, 'corp-result').length, 0);
    assert.equal(b.store.listFacilities().length, 0);
    assert.ok(!b.esi.calls.some((c) => c.includes('/assets')));
  }
});

test('T11 nine corporations whose reads fail, imported again and again: ESI sees at most FAILED_MAX failed answers in the window', async (t) => {
  // A fixed clock: no slot frees while this test runs (budget.ts). cynod pauses the plugin at 30 failed answers in 60 s.
  t.mock.method(performance, 'now', () => 2e12);
  const bad = Array.from({ length: 8 }, (_, i) => 98_200_000 + i);
  const answers: Record<string, Ans> = { ...oneYard(), [`1 /corporations/${C1}`]: { body: { name: 'Zz Yard Corp' } } };
  bad.forEach((corp, i) => Object.assign(answers, member(i + 2, corp), listOf(i + 2, corp, { status: 403 }), { [`${i + 2} /corporations/${corp}`]: { status: 403 } }));
  const esi = corpEsi(answers);
  const failed = (): number => esi.calls.filter((k) => { const a = esi.answers[k]; return a === undefined || (a.status ?? 200) >= 300; }).length;
  const { root, store } = await mountCorp({ esi, characters: [1, ...bad.map((_, i) => i + 2)] });
  await importCorp(root);
  // The first import reads the good corporation and merges it, then the failures fill the window: no request past FAILED_MAX leaves.
  assert.equal(failed(), FAILED_MAX);
  assert.equal(store.listFacilities().map((p) => p.structureId).join(','), String(Y1));
  const wait = 'The import stopped: Industry pauses ESI reads after too many failed answers; wait about 65 seconds or less, then press Import from corporation again.';
  const calls = esi.calls.length;
  for (let i = 0; i < 4; i++) {
    click(root, 'corp-done'); await settle(8);
    await importCorp(root);
    assert.equal(panelId(root), 'stopped');
    assert.equal(lineOf(root, 'corp-stopped'), `${wait} Nothing was imported.`);
  }
  assert.equal(esi.calls.length, calls, 'a full window sends nothing');
  assert.equal(failed(), FAILED_MAX);
  assert.equal(store.listFacilities().map((p) => p.structureId).join(','), String(Y1));
});

test('T11 the window fills while the structure lists are read: the import stops there and merges what it read', async (t) => {
  t.mock.method(performance, 'now', () => 3e12);
  const bad = Array.from({ length: FAILED_MAX + 2 }, (_, i) => 98_300_000 + i);
  const answers: Record<string, Ans> = { ...oneYard() };
  bad.forEach((corp, i) => Object.assign(answers, member(i + 2, corp), listOf(i + 2, corp, { status: 403 })));
  const esi = corpEsi(answers);
  const { root, store } = await mountCorp({ esi, characters: [1, ...bad.map((_, i) => i + 2)] });
  await importCorp(root);
  assert.equal(panelId(root), 'stopped');
  assert.equal(lineOf(root, 'corp-stopped'), 'The import stopped: Industry pauses ESI reads after too many failed answers; wait about 65 seconds or less, then press Import from corporation again. What was imported before the stop is kept.');
  assert.equal(lineOf(root, 'corp-result'), RESULT(1, 0, 0, 0));
  assert.equal(store.listFacilities().map((p) => p.structureId).join(','), String(Y1));
  assert.equal(esi.calls.filter((k) => k.endsWith('/structures')).length, 1 + FAILED_MAX);
  // The window is full: the assets are not read, the line says why, and the structure services are kept.
  assert.ok(!esi.calls.some((k) => k.includes('/assets')));
  assert.equal(lineOf(root, 'corp-rigs-not-read'), `Corporation ${C1}: Rigs were not read: the import paused before it read them. The profiles were made; services come from the structure list.`);
});

test('T11 a put the store refuses counts as skipped and the others are still written', async () => {
  const esi = corpEsi(oneYard({ body: [] }, { body: [yard({ name: 'Zz Refused', services: [] }), yard({ structure_id: Y2, name: 'Zz Kept', services: [] })] }));
  const { root, store } = await mountCorp({ esi, refuse: (p) => p.label === 'Zz Refused' });
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-result'), RESULT(1, 0, 0, 1));
  assert.equal(corpRows(root), `${Y1}:Zz Refused/Jita · Azbel/Skipped|${Y2}:Zz Kept/Jita · Azbel/Added`);
  assert.equal(store.listFacilities().map((p) => p.label).join(','), 'Zz Kept');
});

test('T11 a stop after a write the store refused claims nothing was kept, and the counts show', async () => {
  const esi = corpEsi({ ...oneYard(), ...member(2, C2), ...listOf(2, C2, { body: [yard({ structure_id: Y2 })] }), ...assetsAt(2, C2, 1, { throw: 'rate_limited' }) });
  const { root } = await mountCorp({ esi, characters: [1, 2], refuse: () => true });
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-stopped'), 'The import stopped: ESI rate limit or pause. Nothing was imported.');
  assert.equal(lineOf(root, 'corp-result'), RESULT(0, 0, 0, 1));
});

test('T11 a stop after an import that changed nothing says nothing was imported', async () => {
  const esi = corpEsi({ ...oneYard(), ...member(2, C2), ...listOf(2, C2, { body: [yard({ structure_id: Y2 })] }), ...assetsAt(2, C2, 1, { body: [] }) });
  const { root } = await mountCorp({ esi, characters: [1, 2] });
  await importCorp(root);
  click(root, 'corp-done'); await settle(8);
  Object.assign(esi.answers, assetsAt(2, C2, 1, { throw: 'rate_limited' }));
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-result'), RESULT(0, 0, 1, 0));
  assert.equal(lineOf(root, 'corp-stopped'), 'The import stopped: ESI rate limit or pause. Nothing was imported.');
});

test('T11 an update the merge refuses shows Skipped, not Unchanged', async () => {
  const stored = saved(IDA, 'Alpha', { structureId: Y1, structureTypeId: 35826, source: { structureId: 'user', label: 'user' } });
  // a clock the profile check refuses: the merge rejects the update
  const { root } = await mountCorp({ seed: [stored], now: () => 'yesterday' });
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-result'), RESULT(0, 0, 0, 1));
  assert.equal(corpRows(root), `${Y1}:Alpha/Jita · Azbel/Skipped`);
});

test('T11 structures refused earlier: assets alone are never asked for', async () => {
  // the user answers the structures-only question without granting; later the assets grant is gone too
  const perms = scopePerms([AS], 'granted', []);
  const { root, esi } = await mountCorp({ perms: perms.ns });
  await importCorp(root);
  click(root, 'corp-allow'); await settle(12);
  assert.equal(panelId(root), 'refused');
  click(root, 'corp-done'); await settle(8);
  perms.on.delete(AS);
  await importCorp(root);
  assert.equal(panelId(root), 'refused');
  assert.equal(byT(root, 'corp-prompt').length, 0);
  assert.equal(perms.asked.join('|'), CS);
  assert.equal(esi.calls.length, 0);
});

test('T11 a store that fails after the writes ends the import: not left reading, Done works', async () => {
  const { root } = await mountCorp({ listFails: (s) => s.listFacilities().length > 0 });
  await importCorp(root);
  assert.equal(panelId(root), 'failed');
  assert.equal(lineOf(root, 'corp-failed'), 'The import failed. What was imported before the failure is kept.');
  assert.equal(byT(root, 'corp-reading').length, 0);
  assert.equal(byT(root, 'corp-done').length, 1);
});

const nameOf = (c: number, corp: number, a: Ans): Record<string, Ans> => ({ [`${c} /corporations/${corp}`]: a });
const twoCorps = (n1: Ans, n2: Ans) => corpEsi({ ...member(1, C1), ...member(2, C2), ...nameOf(1, C1, n1), ...nameOf(2, C2, n2), ...listOf(1, C1, { body: [yard()] }),
  ...listOf(2, C2, { status: 403 }), ...assetsAt(1, C1, 1, { body: fitted }) });

test('T11 corporation names: lines and rows show them, read once each, never stored; one corporation reads none', async () => {
  const esi = twoCorps({ body: { name: 'Zz Works' } }, { body: { name: 'Zz <b>Logistics</b>' } });
  const { root, store } = await mountCorp({ esi, characters: [1, 2] });
  await importCorp(root);
  assert.equal(corpRows(root), `${Y1}:Zz Corp Yard/Zz Works · Jita · Azbel/Added`);
  assert.ok(lineOf(root, 'corp-no-role').startsWith('Zz <b>Logistics</b>: ESI refused the structure list'));
  assert.equal(esi.calls.filter((c) => /\/corporations\/\d+$/.test(c)).join('|'), `1 /corporations/${C1}|2 /corporations/${C2}`);
  assert.ok(!JSON.stringify(store.listFacilities()).includes('Zz Works'));
  const one1 = await mountCorp();
  await importCorp(one1.root);
  assert.ok(!one1.esi.calls.some((c) => /\/corporations\/\d+$/.test(c)));
});

test('T11 corporation names: a bad name or a failed read falls back to the id and changes nothing else', async () => {
  const bads: Ans[] = [{ status: 500, body: { name: 'Zz Error' } }, { throw: 'rate_limited' }, { throw: 'esi_paused' }, { body: { name: 'Zz\u202eevil' } }, { body: { name: 'x'.repeat(101) } },
    { body: { name: 7 } }, { body: { name: '   ' } }, { body: null }];
  for (const bad of bads) {
    const esi = twoCorps(bad, bad);
    const { root, store } = await mountCorp({ esi, characters: [1, 2] });
    await importCorp(root);
    const at = JSON.stringify(bad);
    assert.equal(corpRows(root), `${Y1}:Zz Corp Yard/Corporation ${C1} · Jita · Azbel/Added`, at);
    assert.ok(lineOf(root, 'corp-no-role').startsWith(`Corporation ${C2}: `), at);
    assert.equal(panelId(root), 'multi', at);
    assert.equal(byT(root, 'corp-stopped').length, 0, at);
    assert.equal(lineOf(root, 'corp-result'), RESULT(1, 0, 0, 0), at);
    assert.equal(store.listFacilities().length, 1, at);
    assert.equal(esi.calls.filter((c) => c.endsWith(`/corporations/${C1}`)).length, 1, at);
  }
});

test('T11 editing an esi label makes its source user, and a re-import keeps it', async () => {
  const { root, store } = await mountCorp();
  await importCorp(root);
  click(root, 'corp-done'); await settle(8);
  assert.equal(srcOf(root, 'label'), 'esi');
  type(root, 'label', 'My yard'); await settle();
  assert.equal(srcOf(root, 'label'), 'manual');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities()[0]!.source.label, 'user');
  await importCorp(root);
  assert.equal(store.listFacilities()[0]!.label, 'My yard');
});

test('T11 editor of an imported profile: rig chip and note, services without "online", and the label wording', async () => {
  const rigChip = (root: El): string => root.all().find((k) => k.getAttribute('class') === 'in-lab' && k.textContent.startsWith('Rigs ('))!.kids.find((k) => k.getAttribute('data-t') === 'field-source')!.getAttribute('data-s')!;
  const labs = (root: El): string[] => root.all().filter((k) => k.getAttribute('class') === 'in-lab').map((k) => k.textContent);
  const read = await mountCorp();
  await importCorp(read.root);
  click(read.root, 'corp-done'); await settle(8);
  assert.equal(rigChip(read.root), 'esi');
  assert.ok(textOf(read.root).includes('Rigs were read from the assets of your corporation.'));
  assert.ok(!textOf(read.root).includes('Rigs are picked by hand'));
  assert.ok(labs(read.root).includes('Services') && !labs(read.root).includes('Services online'));
  slotBtn(read.root, 1).fire('click');
  assert.ok(!one(read.root, 'rig-picker').textContent.includes('picked by hand'));
  const denied = await mountCorp({ esi: corpEsi(oneYard({ status: 403 })) });
  await importCorp(denied.root);
  click(denied.root, 'corp-done'); await settle(8);
  assert.equal(rigChip(denied.root), 'manual');
  assert.equal(lineOf(denied.root, 'rigs-not-given'), 'Rigs were not read from ESI: reading them needs the Director role, the assets permission and corporation data turned on in Settings > Characters. Services come from the structure list.');
  // the prompt of the structure read must not claim the name is never stored: the label holds it
  click(denied.root, 'refresh'); await settle(8);
  const prompt = one(denied.root, 'prefill-prompt').textContent;
  assert.ok(!prompt.includes('never stored'), prompt);
  assert.ok(prompt.includes('This read does not store the name; the profile label holds the name saved when the structure was imported or added.'));
  const granted = await mountCorp({ perms: scopePerms([CS, AS, US]).ns });
  await importCorp(granted.root);
  click(granted.root, 'corp-done'); await settle(8);
  Object.assign(granted.esi.answers, { [`1 /universe/structures/${Y1}`]: { body: { name: 'Zz Live', solar_system_id: 30000142, type_id: 35826 } }, '1 /universe/systems/30000142': { body: { security_status: 0.9, stations: [] } } });
  click(granted.root, 'refresh'); await settle(12);
  assert.equal(lineOf(granted.root, 'prefill-note'), 'Zz Live: Structure type and system were read from ESI. This read does not store the name; the profile label holds the name saved when the structure was imported or added.');
});

test('T11 an import over an open unsaved profile keeps the typed field and takes the imported ones', async () => {
  const stored = saved(IDA, 'Alpha', { structureId: Y1, structureTypeId: 35826, source: { structureId: 'user', label: 'user' } });
  const other = saved(IDB, 'Bravo', { structureId: Y2, structureTypeId: 35826, source: { structureId: 'user', label: 'user' } });
  const esi = corpEsi(oneYard({ body: [...fitted, slot(Y2, 'RigSlot0', 43716)] }, { body: [yard(), yard({ structure_id: Y2 })] }));
  const { root, store } = await mountCorp({ esi, seed: [stored, other] });
  rowOf(root, IDB).fire('click'); await settle();
  type(root, 'label', 'Bravo typed'); await settle();
  rowOf(root, IDA).fire('click'); await settle();
  type(root, 'label', 'Alpha typed'); await settle();
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-result'), RESULT(0, 2, 0, 0));
  click(root, 'corp-done'); await settle(8);
  assert.equal(input(root, 'label').value, 'Alpha typed');
  assert.ok(slotEl(root, 1).textContent.includes('43716'), 'the imported rig shows in the open draft');
  click(root, 'save'); await settle();
  rowOf(root, IDB).fire('click'); await settle();
  assert.equal(input(root, 'label').value, 'Bravo typed');
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().map((p) => `${p.label}:${p.rigTypeIds.join(',')}`).sort().join('|'), 'Alpha typed:43716|Bravo typed:43716');
});

test('T11 a catalog without rigs: assets are not read and stored rigs stay', async () => {
  const base = carryEngine();
  const engine = { ...base, catalog: async () => ({ ...(await base.catalog()), rigs: undefined }) } as unknown as ReturnType<typeof carryEngine>;
  const stored = saved(IDA, 'Alpha', { structureId: Y1, structureTypeId: 35826, rigTypeIds: [43716], source: { structureId: 'user', rigTypeIds: 'esi' } });
  const { root, store, esi } = await mountCorp({ engine, seed: [stored] });
  await importCorp(root);
  assert.equal(lineOf(root, 'corp-rigs-not-read'), 'Rigs were not read: game data lists no rigs. The profiles were made; services come from the structure list.');
  assert.ok(!esi.calls.some((c) => c.includes('/assets')));
  assert.equal(store.listFacilities()[0]!.rigTypeIds.join(','), '43716');
});

test('T11 an unexpected failure says so and leaves the view usable', async () => {
  const { root } = await mountCorp({ now: () => { throw new Error('zz-clock'); } });
  await importCorp(root);
  assert.equal(panelId(root), 'failed');
  assert.equal(lineOf(root, 'corp-failed'), 'The import failed. What was imported before the failure is kept.');
  assert.ok(!textOf(root).includes('zz-clock'));
  click(root, 'corp-done'); await settle();
  assert.equal(byT(root, 'corp-panel').length, 0);
  assert.equal(off(root, 'corp-import'), false);
});

test('T11 a declined answer that comes after the prompt was left is still remembered', async () => {
  let answer: (a: 'declined') => void = () => {};
  const ns: PermissionsNamespace = { ...scopePerms([]).ns, request: () => new Promise((r) => { answer = r; }) };
  const { root } = await mountCorp({ perms: ns });
  await importCorp(root);
  click(root, 'corp-allow'); click(root, 'corp-decline'); await settle();
  answer('declined'); await settle(12);
  assert.equal(byT(root, 'corp-panel').length, 0);
  await importCorp(root);
  assert.equal(byT(root, 'corp-prompt').length, 0);
  assert.equal(byT(root, 'corp-refused').length, 1);
});

// ---- Add structures you used, and the profile lines -----------------------------------------------------------------------------------
// The window of failed ESI reads (budget.ts) is module state, shared with the corporation import; beforeEach at the top of the file
// empties it, so no test here depends on the order of the others.

const NOT_OWNED = 'ESI does not give the rigs of a structure your corporation does not own.';
const U = (i: number): number => 1_036_000_000_000 + i;
const structAt = (id: number, over: Record<string, unknown> = {}): Record<string, Ans> =>
  ({ [`1 /universe/structures/${id}`]: { body: { name: `Zz Used ${id % 1000}`, type_id: 35827, solar_system_id: 30000142, owner_id: 98_999_999, ...over } } });
const failAt = (id: number, a: Ans): Record<string, Ans> => ({ [`1 /universe/structures/${id}`]: a });
function jobsAt(ids: number[]) {
  const calls: number[] = [];
  const assets: UsedAssets = { async jobs() { calls.push(1); return { ok: true, value: { asOf: 1, rows: ids.map((facilityId) => ({ facilityId, holder: 'char' })) } } as never; } };
  return { assets, calls };
}
const assetsOff = (state: string, message = 'zz'): UsedAssets => ({ async jobs() { return { ok: false, state, message } as never; } });

async function mountUsed(o: { esi?: Record<string, Ans>; ids?: number[]; assets?: UsedAssets; perms?: PermissionsNamespace; seed?: FacilityProfile[]; refuse?: () => boolean; gate?: Promise<unknown>; broken?: () => boolean } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  for (const p of o.seed ?? []) await store.putFacility(p);
  const esi = corpEsi(o.esi ?? structAt(U(1)));
  const jobs = jobsAt(o.ids ?? [U(1)]);
  let puts = 0;
  const port = { listFacilities: () => { if (o.broken?.()) throw new Error('zz-list'); return store.listFacilities(); }, deleteFacility: (id: string) => store.deleteFacility(id),
    putFacility: async (p: FacilityProfile) => { puts++; if (o.gate) await o.gate; if (o.refuse?.()) throw Object.assign(new Error('zz-full'), { code: 'store_full' }); await store.putFacility(p); } };
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store: port, engine: carryEngine(), gateway: esi.gateway, characterId: 1, now: () => '2026-12-09T10:00:00Z',
    permissions: o.perms ?? scopePerms([US]).ns, assets: o.assets ?? jobs.assets });
  await view.ready;
  return { root, store, esi, jobs, puts: () => puts };
}
const openUsed = async (root: El): Promise<void> => { click(root, 'used-open'); await settle(60); };
const usedId = (root: El): string | null => one(root, 'used-panel').getAttribute('data-id');
const usedRows = (root: El): string => byT(root, 'used-row').map((r) => r.all().filter((k) => k.tag === 'span').slice(1).map((k) => k.textContent).join('/')).join('|');
const addButtons = (root: El): El[] => byT(root, 'used-add');
const unavailable = (root: El): string => byT(root, 'used-unavailable').map((n) => `${n.getAttribute('data-id')}: ${n.textContent}`).join('|');
const times = (root: El, text: string): number => textOf(root).split(text).length - 1;

test('T13 Add makes a profile and turns off', async () => {
  const { root, store, puts } = await mountUsed();
  assert.equal(byT(root, 'msg-empty').length, 1);
  await openUsed(root);
  assert.equal(usedId(root), 'list');
  assert.equal(byT(root, 'msg-empty').length, 0);
  assert.equal(one(root, 'refresh-why').textContent, 'Close the list of used structures first.');
  assert.ok(textOf(one(root, 'used-panel')).startsWith('Add structures you usedThe list is built from the structures your industry jobs ran in.'));
  assert.equal(usedRows(root), 'Zz Used 1/Jita · Sotiyo');
  assert.equal(`${one(root, 'used-list').getAttribute('role')} ${one(root, 'used-row').getAttribute('role')} ${one(root, 'used-row').getAttribute('data-id')}`, `list listitem ${U(1)}`);
  assert.equal(one(root, 'used-add').getAttribute('aria-label'), 'Add Zz Used 1');
  assert.ok(textOf(one(root, 'used-panel')).includes('Add makes a profile with the structure name as its label, saved on this computer.'));
  assert.equal(off(root, 'used-add'), false);
  const button = one(root, 'used-add');
  button.fire('click'); button.fire('click'); await settle(20);
  assert.equal(puts(), 1, 'a double click writes once');
  assert.equal(store.listFacilities().length, 1);
  const p = store.listFacilities()[0]!;
  assert.equal(p.label, 'Zz Used 1');
  assert.equal(`${p.kind} ${p.structureId} ${p.structureTypeId} ${p.systemId} ${p.security} ${p.rigTypeIds.length}`, `structure ${U(1)} 35827 30000142 high 0`);
  assert.equal(Object.entries(p.source).map(([k, v]) => `${k}:${v}`).sort().join(' '), 'label:esi security:sde structureId:esi structureTypeId:esi systemId:esi');
  assert.equal(Object.keys(p).sort().join(' '), 'id kind label prefilledAt rigTypeIds security source structureId structureTypeId systemId', 'nothing else of the answer is stored');
  assert.equal(JSON.stringify(p).includes('98999999'), false);
  assert.equal(off(root, 'used-add'), true);
  assert.equal(usedRows(root), 'Zz Used 1/Jita · Sotiyo · already a profile');
  one(root, 'used-add').fire('click'); await settle();
  assert.equal(puts(), 1);
  assert.equal(byT(root, 'profile-row').length, 1);
  click(root, 'used-done'); await settle(8);
  assert.equal(byT(root, 'used-panel').length, 0);
  assert.equal(input(root, 'label').value, 'Zz Used 1', 'the editor opens on the first profile');
});

test('T13 the not-owned rigs text shows once in the used panel, never in the editor', async () => {
  const { root } = await mountUsed({ ids: [U(1), U(2)], esi: { ...structAt(U(1)), ...structAt(U(2)) } });
  await openUsed(root);
  assert.equal(times(root, NOT_OWNED), 1);
  assert.equal(lineOf(root, 'rigs-not-given'), NOT_OWNED);
  addButtons(root)[0]!.fire('click'); await settle(20);
  assert.equal(times(root, NOT_OWNED), 1);
  click(root, 'used-done'); await settle(8);
  assert.equal(byT(root, 'editor').length, 1);
  assert.equal(times(root, NOT_OWNED), 0);
});

test('T13 a structure a profile already holds is listed, off, and not read', async () => {
  const { root, esi, puts } = await mountUsed({ seed: [saved(IDA, 'Mine', { structureId: U(1), structureTypeId: 35826 })] });
  await openUsed(root);
  assert.equal(usedRows(root), 'Mine/Jita · Azbel · already a profile');
  assert.equal(off(root, 'used-add'), true);
  assert.equal(esi.calls.length, 0);
  assert.equal(puts(), 0);
});

test('T13 label fallback: a missing, bad or too long name gives "<type> in <system>", not marked as from ESI', async () => {
  const names: unknown[] = ['', 'zz\u202Ebad', 'z'.repeat(101)];
  for (const name of names) {
    const { root, store } = await mountUsed({ esi: structAt(U(1), { name }) });
    await openUsed(root);
    assert.equal(usedRows(root), 'Sotiyo in Jita/Jita · Sotiyo');
    click(root, 'used-add'); await settle(20);
    const p = store.listFacilities()[0]!;
    assert.equal(p.label, 'Sotiyo in Jita');
    assert.equal(p.source.label, undefined);
    assert.equal(p.source.structureTypeId, 'esi');
  }
  const worm = await mountUsed({ esi: structAt(U(1), { name: '', type_id: 35832, solar_system_id: 31000123 }) });
  await openUsed(worm.root);
  click(worm.root, 'used-add'); await settle(20);
  assert.equal(worm.store.listFacilities()[0]!.label, 'Astrahus in Wormhole system 31000123');
  assert.equal(worm.store.listFacilities()[0]!.security, 'null');
});

test('T13 a corporation import later replaces the stand-in label Add wrote', async () => {
  const { root, store } = await mountUsed({ esi: structAt(U(1), { name: '' }) });
  await openUsed(root);
  click(root, 'used-add'); await settle(20);
  const added = store.listFacilities()[0]!;
  const row = { structureId: U(1), structureTypeId: 35827, systemId: 30000142, security: 'high' as const, name: 'Zz Corp Name', services: [], unknownServices: 0, listedServices: 0 };
  const p = mergeStructures([added], [{ rows: [row], fittings: 'denied' }], '2026-12-09T11:00:00Z', { catalog: await carryEngine().catalog() as never, newId: () => IDB }).puts[0]!;
  assert.equal(p.label, 'Zz Corp Name');
  assert.equal(p.source.label, 'esi');
});

test('T13 a refused store write says so and leaves Add on', async () => {
  let full = true;
  const { root, store } = await mountUsed({ refuse: () => full });
  await openUsed(root);
  click(root, 'used-add'); await settle(20);
  assert.equal(unavailable(root), 'add-failed: The profile for Zz Used 1 could not be saved. Press Add to try again.');
  assert.equal(kindOf(root, 'used-unavailable'), 'bad/alert');
  assert.equal(off(root, 'used-add'), false);
  assert.equal(store.listFacilities().length, 0);
  assert.equal(textOf(root).includes('zz-full'), false);
  full = false;
  click(root, 'used-add'); await settle(20);
  assert.equal(store.listFacilities().length, 1);
  assert.equal(byT(root, 'used-unavailable').length, 0);
});

test('T13 prompt: asked only on the press, request in the click and once; then permissions are read again', async () => {
  const perms = scopePerms([]);
  const { root, esi, jobs } = await mountUsed({ perms: perms.ns });
  assert.equal(perms.asked.length, 0);
  await openUsed(root);
  assert.equal(usedId(root), 'ask');
  assert.equal(one(root, 'used-prompt').getAttribute('data-k'), 'warn');
  assert.equal(textOf(one(root, 'used-prompt')), `Read the structures your jobs ran in?Reading them needs one more permission for Industry: to read the name, type and system of structures you can dock at. It is optional and asked only now. Allow reloads Industry; then press Add structures you used again.AllowNot now`);
  assert.equal(byT(root, 'used-done').length, 0);
  assert.equal(`${esi.calls.length} ${jobs.calls.length} ${perms.asked.length}`, '0 0 0');
  const allowButton = one(root, 'used-allow');
  allowButton.fire('click'); allowButton.fire('click');
  assert.deepEqual(perms.asked, [US], 'asked synchronously, once');
  await settle(60);
  assert.equal(usedId(root), 'list');
});

test('T13 prompt: unsaved edits warn, Not now marks nothing refused, a request that never settles stays', async () => {
  const perms = scopePerms([], 'never');
  const { root } = await mountUsed({ perms: perms.ns, seed: [saved(IDA, 'Alpha')] });
  type(root, 'label', 'Edited'); await settle();
  await openUsed(root);
  assert.ok(textOf(one(root, 'used-prompt')).includes(' Allow reloads Industry, so your unsaved edits are lost: press Not now, save them, then press Add structures you used again.'));
  click(root, 'used-allow'); await settle(20);
  assert.equal(usedId(root), 'ask');
  click(root, 'used-decline'); await settle();
  assert.equal(byT(root, 'used-panel').length, 0);
  assert.equal(input(root, 'label').value, 'Edited');
  await openUsed(root);
  assert.equal(usedId(root), 'ask');
});

test('T13 refused: remembered until restart; a granted answer without the permission counts as refused', async () => {
  const want = 'You declined the extra permission, so no structure was read. Your profiles stay as they are. The permission is not asked for again until Industry restarts.';
  for (const perms of [scopePerms([], 'declined'), scopePerms([], 'granted', [])]) {
    const { root, esi, jobs } = await mountUsed({ perms: perms.ns });
    await openUsed(root);
    click(root, 'used-allow'); await settle(20);
    assert.equal(usedId(root), 'refused');
    assert.equal(lineOf(root, 'used-refused'), want);
    assert.equal(kindOf(root, 'used-refused'), 'warn/status');
    click(root, 'used-done'); await settle();
    await openUsed(root);
    assert.equal(lineOf(root, 'used-refused'), want);
    assert.equal(byT(root, 'used-prompt').length, 0);
    assert.equal(`${perms.asked.length} ${esi.calls.length} ${jobs.calls.length}`, '1 0 0');
  }
});

test('T13 Fill by hand on Refresh is not a decline: the used list still asks; a declined Allow on Refresh is one', async () => {
  const seed = [saved(IDA, 'Alpha', { structureId: U(9), source: { structureId: 'user' } })];
  for (const how of ['manual', 'declined'] as const) {
    const perms = scopePerms([], 'declined');
    const { root } = await mountUsed({ perms: perms.ns, seed });
    click(root, 'refresh'); await settle(12);
    click(root, how === 'manual' ? 'prefill-manual' : 'prefill-allow'); await settle(20);
    click(root, 'refresh'); await settle(12);
    assert.equal(byT(root, 'prefill-prompt').length, 0, `${how}: Refresh does not ask again`);
    await openUsed(root);
    assert.equal(usedId(root), how === 'manual' ? 'ask' : 'refused', how);
    assert.equal(byT(root, 'used-refused').length, how === 'manual' ? 0 : 1, how);
  }
});

test('T13 an unexpected throw in the read never leaves the panel reading', async () => {
  const text = 'failed: Your industry jobs could not be read: the read failed.';
  let broken = false;
  const direct = await mountUsed({ broken: () => broken });
  broken = true;
  await openUsed(direct.root);
  assert.equal(usedId(direct.root), 'failed');
  assert.equal(unavailable(direct.root), text);
  assert.equal(byT(direct.root, 'used-reading').length, 0);
  assert.equal(byT(direct.root, 'used-done').length, 1);
  assert.ok(!textOf(direct.root).includes('zz-list'));
  // after Allow: the draw of the reading state throws once
  const allowed = await mountUsed({ perms: scopePerms([]).ns });
  await openUsed(allowed.root);
  click(allowed.root, 'used-allow');
  const make = doc.createElement;
  let thrown = 0;
  doc.createElement = function (this: unknown, ...a: Parameters<typeof make>) { if (thrown++ === 0) throw new Error('zz-draw'); return make.apply(doc, a); } as typeof make;
  try { await settle(60); } finally { doc.createElement = make; }
  assert.ok(thrown > 0);
  assert.equal(usedId(allowed.root), 'failed');
  assert.equal(unavailable(allowed.root), text);
  assert.equal(byT(allowed.root, 'used-done').length, 1);
});

test('T13 a declined answer after the prompt was left is remembered; a failed request says so', async () => {
  let answer: (a: 'declined') => void = () => {};
  const ns: PermissionsNamespace = { ...scopePerms([]).ns, request: () => new Promise((r) => { answer = r; }) };
  const left = await mountUsed({ perms: ns });
  await openUsed(left.root);
  click(left.root, 'used-allow'); click(left.root, 'used-decline'); await settle();
  answer('declined'); await settle(20);
  assert.equal(byT(left.root, 'used-panel').length, 0);
  await openUsed(left.root);
  assert.equal(usedId(left.root), 'refused');
  for (const mode of ['error', 'throws'] as const) {
    const { root } = await mountUsed({ perms: scopePerms([], mode).ns });
    await openUsed(root);
    click(root, 'used-allow'); await settle(20);
    assert.equal(usedId(root), 'askfail', mode);
    assert.equal(lineOf(root, 'used-ask-failed'), 'Could not ask for the permission. Try again later; no structure was read.');
    assert.equal(kindOf(root, 'used-ask-failed'), 'bad/alert');
  }
});

test('T13 the view left mid-read drops the answer and keeps the draft', async () => {
  const gate = deferred<void>();
  const assets: UsedAssets = { async jobs() { await gate.promise; return { ok: true, value: { asOf: 1, rows: [] } } as never; } };
  const { root } = await mountUsed({ assets, seed: [saved(IDA, 'Alpha')] });
  type(root, 'label', 'Edited'); await settle();
  await openUsed(root);
  assert.equal(usedId(root), 'reading');
  assert.equal(lineOf(root, 'used-reading'), 'Reading structures…');
  assert.equal(byT(root, 'used-done').length, 0);
  assert.equal(off(root, 'used-open'), true);
  rowOf(root, IDA).fire('click'); await settle();
  assert.equal(byT(root, 'used-panel').length, 0);
  gate.resolve(); await settle(20);
  assert.equal(byT(root, 'used-panel').length, 0);
  assert.equal(input(root, 'label').value, 'Edited');
  assert.equal(off(root, 'used-open'), false);
});

test('T13 Read 15 more appends rows, sums the counts of each call and keeps the totals', async () => {
  const ids = Array.from({ length: 17 }, (_, i) => U(i + 1));
  const esi: Record<string, Ans> = {};
  for (const id of ids) Object.assign(esi, structAt(id));
  Object.assign(esi, failAt(U(2), { status: 403 }), failAt(U(16), { status: 403 }));
  const m = await mountUsed({ ids: [...ids, 60003760, 60008494, 5], esi });
  await openUsed(m.root);
  assert.equal(usedId(m.root), 'more');
  assert.equal(byT(m.root, 'used-row').length, 14);
  assert.ok(textOf(m.root).includes('14 structures listed so far, more are not read yet.'));
  assert.equal(lineOf(m.root, 'used-no-access'), '1 structure not readable (no docking access).');
  assert.equal(one(m.root, 'used-more').textContent, 'Read 15 more');
  const more = one(m.root, 'used-more');
  more.fire('click'); more.fire('click'); await settle(60);
  assert.equal(m.jobs.calls.length, 2, 'a double click reads once');
  assert.equal(usedId(m.root), 'some');
  assert.equal(byT(m.root, 'used-row').length, 15);
  assert.equal(byT(m.root, 'used-row')[14]!.getAttribute('data-id'), String(U(17)));
  assert.equal(lineOf(m.root, 'used-no-access'), '2 structures not readable (no docking access).');
  assert.equal(lineOf(m.root, 'used-npc'), '2 NPC stations; add those with Kind NPC station.');
  assert.equal(unavailable(m.root), 'skipped: Skipped 1 job location that is neither a station nor a structure.');
  assert.equal(byT(m.root, 'used-more').length, 0);
  assert.equal(textOf(m.root).includes('more are not read yet'), false);
});

test('T13 failed and unused types have their own lines', async () => {
  const { root } = await mountUsed({ ids: [U(1), U(2)], esi: { ...failAt(U(1), { status: 404 }), ...structAt(U(2), { type_id: 35841 }) } });
  await openUsed(root);
  assert.equal(usedId(root), 'some');
  assert.equal(lineOf(root, 'used-unreadable'), '1 structure could not be read from ESI: it may be gone, or ESI did not answer. Press Add structures you used to try again.');
  assert.equal(unavailable(root), 'not-industry: 1 structure of a type Industry does not use is not listed.');
  assert.equal(byT(root, 'used-none').length, 0);
});

test('T13 no structure in the jobs: the none line', async () => {
  const { root } = await mountUsed({ ids: [60003760] });
  await openUsed(root);
  assert.equal(usedId(root), 'none');
  assert.equal(lineOf(root, 'used-none'), 'None of the industry jobs Industry has read ran in a structure.');
  assert.equal(lineOf(root, 'used-npc'), '1 NPC station; add it with Kind NPC station.');
  assert.equal(byT(root, 'used-list').length, 0);
  assert.equal(times(root, NOT_OWNED), 0);
});

test('T13 the four Assets-unavailable lines', async () => {
  const lines: [string, string][] = [
    ['sharing-off', 'Turn on sharing in Assets.'],
    ['not-official', 'Needs the official install: Assets does not answer this copy of EVE-Cyno, so your industry jobs cannot be read.'],
    ['no-data', 'Assets has not read your jobs yet; open Assets and refresh.'],
    ['failed', 'Your industry jobs could not be read: Zz said so.'],
  ];
  for (const [state, text] of lines) {
    const { root } = await mountUsed({ assets: assetsOff(state, 'Zz said so.') });
    await openUsed(root);
    assert.equal(usedId(root), state);
    assert.equal(unavailable(root), `${state}: ${text}`);
    assert.equal(kindOf(root, 'used-unavailable'), 'warn/status');
    assert.equal(byT(root, 'used-more').length + byT(root, 'used-list').length + byT(root, 'used-none').length, 0);
  }
});

test('T13 every reader stop has its own line; a stop before the first structure still offers the next read where it can help', async () => {
  const stops: [string, Ans, string, boolean][] = [
    ['no-token-scope', { throw: 'not_permitted', message: 'the character has not granted the scope' }, `This character's login does not yet allow Industry to read the name, type and system of structures you can dock at: sign the character in again in Settings > Characters, then press Add structures you used.`, false],
    ['no-grant', { throw: 'not_permitted', message: 'the manifest does not list the scope' }, `This copy of Industry cannot ask for the permission to read the name, type and system of structures you can dock at. Update Industry.`, false],
    ['reauth', { throw: 'unavailable', message: 're-authorization needed' }, "This character's login has expired: sign the character in again in Settings > Characters, then press Add structures you used.", false],
    ['rate_limited', { throw: 'rate_limited' }, 'ESI is rate limiting Industry, so the read stopped. Wait a minute, then press Read 15 more.', true],
    ['esi_paused', { throw: 'esi_paused' }, 'ESI requests are paused, so the read stopped. Press Read 15 more later.', true],
    ['gateway_disposed', { throw: 'gateway_disposed' }, 'The ESI connection of Industry closed, so the read stopped. Open Industry again.', false],
  ];
  for (const [state, ans, text, again] of stops) {
    const { root } = await mountUsed({ esi: failAt(U(1), ans) });
    await openUsed(root);
    assert.equal(unavailable(root), `${state}: ${text}`);
    assert.equal(byT(root, 'used-more').length, again ? 1 : 0, `${state}: the cursor is 0, which is not null`);
    assert.equal(byT(root, 'used-none').length, 0, state);
  }
});

test('T13 a permission taken away between two reads says so', async () => {
  const perms = scopePerms([US]);
  const ids = Array.from({ length: 16 }, (_, i) => U(i + 1));
  const esi: Record<string, Ans> = {};
  for (const id of ids) Object.assign(esi, structAt(id));
  const { root } = await mountUsed({ ids, esi, perms: perms.ns });
  await openUsed(root);
  perms.on.delete(US);
  click(root, 'used-more'); await settle(40);
  assert.equal(unavailable(root), 'no-scope: Industry does not have the structure permission now, so no more structures were read. Press Add structures you used again.');
  assert.equal(byT(root, 'used-row').length, 15, 'the rows read before stay');
});

test('T13 the tax line', async () => {
  const line = 'Tax: not from ESI, 0% assumed.';
  const { root } = await mountUsed({ seed: [saved(IDA, 'Alpha'), saved(IDB, 'Bravo', { taxE4: 0 })] });
  assert.equal(lineOf(root, 'tax-assumed'), line);
  assert.equal(one(root, 'tax-assumed').getAttribute('class'), 'in-note');
  rowOf(root, IDB).fire('click'); await settle(8);
  assert.equal(byT(root, 'tax-assumed').length, 0, 'a typed 0 is a value');
  const npc = await mountUsed({ seed: [saved(IDA, 'Npc', { kind: 'npc', structureTypeId: undefined, stationId: 60003760, security: 'high', source: {} })] });
  assert.equal(byT(npc.root, 'tax-assumed').length, 0);
});

test('T13 export-all note is plural for several profiles', async () => {
  const { root } = await mountUsed({ seed: [saved(IDA, 'Alpha', { source: { label: 'esi' }, structureId: U(1) }), saved(IDB, 'Bravo', { source: { label: 'esi' }, structureId: U(2) })] });
  click(root, 'export-all');
  assert.equal(one(root, 'export-note').textContent, 'The structure IDs and the labels are included. Anyone who has the code can read them.');
  const box = one(root, 'export-id'); box.checked = false; box.fire('change');
  assert.equal(one(root, 'export-note').textContent, 'The structure IDs are left out of this code. Structure names read from ESI are replaced by their types and systems.');
});

test('T13 a later read without jobs keeps the rows, the totals and Read 15 more', async () => {
  const ids = [...Array.from({ length: 16 }, (_, i) => U(i + 1)), 60003760];
  const esi: Record<string, Ans> = {};
  for (const id of ids) Object.assign(esi, structAt(id));
  const first = jobsAt(ids);
  let off2 = false;
  const assets: UsedAssets = { jobs: (...a) => (off2 ? assetsOff('sharing-off').jobs(...a) : first.assets.jobs(...a)) };
  const { root } = await mountUsed({ esi, assets });
  await openUsed(root);
  off2 = true;
  click(root, 'used-more'); await settle(60);
  assert.equal(unavailable(root), 'sharing-off: Turn on sharing in Assets.');
  assert.equal(usedId(root), 'some');
  assert.equal(byT(root, 'used-row').length, 15);
  assert.equal(lineOf(root, 'used-npc'), '1 NPC station; add it with Kind NPC station.');
  assert.equal(byT(root, 'used-more').length, 1);
});

test('T13 wait: roughly how long, and the rows already read stay', async (t) => {
  // a fixed clock: no slot frees while this test runs
  t.mock.method(performance, 'now', () => 1e12);
  const ids = Array.from({ length: 17 }, (_, i) => U(i + 1));
  const esi: Record<string, Ans> = { ...structAt(U(1)) };
  for (const id of ids.slice(1)) Object.assign(esi, failAt(id, { status: 404 }));
  const { root } = await mountUsed({ ids, esi });
  await openUsed(root);
  assert.equal(usedRows(root), 'Zz Used 1/Jita · Sotiyo');
  click(root, 'used-more'); await settle(60);
  assert.equal(unavailable(root), 'wait: Industry pauses structure reads after too many failures. Wait about 65 seconds or less, then press Read 15 more.');
  assert.equal(usedRows(root), 'Zz Used 1/Jita · Sotiyo');
  assert.equal(usedId(root), 'some');
  assert.equal(byT(root, 'used-more').length, 1);
});

// ---- item cells ------------------------------------------------------------------------------------------------------------------------
const shapeOf = (e: El): string => e.tag + (e.className ? `.${e.className.split(' ')[0]}` : '') + (e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : '');
const shapes = (e: El): string => e.kids.map(shapeOf).join(' ');
const CELL_SHAPE = 'span.in-thumb[item-ico] span.in-name button.in-copy-name[copy-name]';
const XL = 'Standup XL-Set Structure Component Manufacturing Efficiency I';
const SOV_NAME = 'Supercapital Construction Facilities';
const optionOf = (root: El, id: string): El => byT(root, 'rig-option').find((o) => o.getAttribute('data-id') === id)!;
const fit = async (root: El, slot: number, id: string): Promise<void> => {
  slotBtn(root, slot).fire('click');
  optionOf(root, id).kids.find((k) => k.getAttribute('data-t') === 'rig-pick')!.fire('click'); await settle();
};
const serviceBoxes = (root: El): El[] => byT(root, 'service-toggle');
const copyBeside = (check: El): El => check.parent!.kids.find((k) => k.getAttribute('data-t') === 'copy-name')!;

/** Records what the copy buttons put on the clipboard. */
function clipboard(): { copied: string[]; restore: () => void } {
  const d = doc as unknown as { execCommand?: (c: string) => boolean; body?: El };
  const proto = Object.getPrototypeOf(doc.createElement('textarea')) as { select?: () => void };
  const saved = { exec: d.execCommand, body: d.body, select: proto.select };
  const copied: string[] = [];
  d.body = doc.createElement('body');
  proto.select = function (this: { value: string }): void { copied.push(this.value); };
  d.execCommand = () => true;
  return { copied, restore: () => { d.execCommand = saved.exec; d.body = saved.body; proto.select = saved.select; } };
}

test('T-U9 a filled rig slot draws the item cell in place of the name, before the type id; an empty slot draws none; a picker option has copy before Fit', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  assert.equal(shapes(slotEl(root, 1)), 'span.in-dim span.in-name button.in-btn');
  slotBtn(root, 1).fire('click');
  const option = optionOf(root, '37174');
  assert.equal(shapes(option), 'span.in-item[item] span.in-dim button.in-btn[rig-pick]');
  assert.equal(shapes(option.kids[0]!), CELL_SHAPE);
  assert.equal(option.kids[0]!.kids[2]!.getAttribute('aria-label'), `Copy ${XL}`);
  option.kids[2]!.fire('click'); await settle();
  const slot = slotEl(root, 1);
  assert.equal(shapes(slot), 'span.in-dim span.in-item[item] span.in-dim button.in-btn button.in-btn[rig-remove]');
  assert.equal(shapes(slot.kids[1]!), CELL_SHAPE);
  assert.equal(slot.kids[1]!.kids[1]!.textContent, XL);
  assert.equal(slot.kids[1]!.kids[2]!.getAttribute('aria-label'), `Copy ${XL}`);
  assert.equal(byT(slotEl(root, 2), 'item').length, 0, 'an empty slot has no item cell');
  assert.equal(byT(root, 'px').length, 0, 'no price cells on this page');
});

test('T-U9 a rig the catalog does not have reads Unknown rig with the icon and no copy button', async () => {
  const store = await Store.open(new FakeStorage());
  (globalThis as { document: unknown }).document = doc;
  const root = mount(doc.createElement('div'));
  await store.putFacility(saved(IDA, 'Alpha', { rigTypeIds: [99999] }));
  await mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: { async get() { return okBody({ security_status: 0.9, stations: [] }); } }, characterId: 1, now: () => 't' }).ready;
  rowOf(root, IDA).fire('click'); await settle();
  const cell = slotEl(root, 1).kids[1]!;
  assert.equal(shapeOf(cell), 'span.in-item[item]');
  assert.equal(shapes(cell), 'span.in-thumb[item-ico] span.in-name');
  assert.equal(cell.kids[1]!.textContent, 'Unknown rig');
});

test('T-U9 with the item cell in the slot, Esc in the picker, Remove and a redraw still leave focus on Change or Add rig', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  await fit(root, 1, '37174');
  slotBtn(root, 1).fire('click');
  root.fire('keydown', { key: 'Escape' });
  assert.ok(doc.activeElement === slotBtn(root, 1) as never, 'Esc returns to the slot button');
  assert.equal(doc.activeElement!.textContent, 'Change');
  const before = slotBtn(root, 1);
  serviceBoxes(root)[0]!.fire('click'); await settle();
  assert.ok(slotBtn(root, 1) !== before, 'redrawn');
  assert.ok(doc.activeElement === slotBtn(root, 1) as never, 'a redraw keeps Change, not the copy button before it');
  one(root, 'rig-remove').fire('click'); click(root, 'rig-remove-yes'); await settle();
  assert.ok(doc.activeElement === slotBtn(root, 1) as never);
  assert.equal(doc.activeElement!.textContent, 'Add rig');
});

test('T-U9 services and the sov check sit in an item wrapper: icon inside the checkbox, label unchanged, copy button beside it', async () => {
  const { root } = await mountTwo({ engine: carryEngine() });
  const boxes = [...serviceBoxes(root), one(root, 'sov-confirm')];
  assert.ok(boxes.length > 2);
  for (const box of boxes) {
    assert.equal(box.getAttribute('role'), 'checkbox');
    assert.equal(shapeOf(box.parent!), 'span.in-item[item]');
    assert.equal(shapes(box.parent!), `span.in-check[${box.getAttribute('data-t')}] button.in-copy-name[copy-name]`);
    assert.equal(box.all().filter((k) => k.tag === 'button').length, 0, 'never a button inside the checkbox');
    assert.equal(box.kids[1]!.getAttribute('data-t'), 'item-ico');
    assert.equal(box.kids[1]!.getAttribute('aria-hidden'), 'true');
  }
  for (const box of serviceBoxes(root)) assert.equal(copyBeside(box).getAttribute('aria-label'), `Copy ${box.textContent}`);
  const sov = one(root, 'sov-confirm');
  assert.equal(sov.textContent, `${SOV_NAME} upgrade is active in the system`);
  assert.equal(copyBeside(sov).getAttribute('aria-label'), `Copy ${SOV_NAME}`);
});

test('T-U9 a copy click copies the name and neither toggles the service nor opens the sov dialog', async () => {
  const c = clipboard();
  try {
    const { root } = await mountTwo({ engine: carryEngine() });
    const service = serviceBoxes(root)[0]!;
    const name = service.textContent;
    copyBeside(service).dispatch('click'); await settle();
    assert.equal(serviceBoxes(root)[0]!.getAttribute('aria-checked'), 'false');
    assert.equal(byT(root, 'unsaved-chip').length, 0);
    copyBeside(one(root, 'sov-confirm')).dispatch('click'); await settle();
    assert.equal(byT(root, 'sov-dialog').length, 0);
    assert.equal(c.copied.join('|'), `${name}|${SOV_NAME}`);
  } finally { c.restore(); }
});

test('T-U9 a redraw keeps focus on the checkbox, and on the same copy button, not the first one', async () => {
  const { root, view } = await mountTwo({ engine: carryEngine() });
  serviceBoxes(root)[1]!.focus(); serviceBoxes(root)[1]!.fire('click'); await settle();
  assert.ok(doc.activeElement === serviceBoxes(root)[1] as never);
  await fit(root, 1, '37174');
  await fit(root, 2, '37174');
  const second = (): El => byT(slotEl(root, 2), 'copy-name')[0]!;
  const third = (): El => copyBeside(serviceBoxes(root)[2]!);
  for (const get of [third, second]) {
    get().focus();
    const old = get();
    await view.refresh(); await settle();
    assert.ok(get() !== old, 'redrawn');
    assert.ok(doc.activeElement === get() as never, 'the same copy button has the focus');
  }
});

test('T-U9 each redraw releases the slots of the last one and keeps the icons already read', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  let gone = 0;
  const asked: number[] = [];
  g['IntersectionObserver'] = class {
    constructor(private readonly seen: (e: unknown[]) => void) {}
    observe(target: unknown): void { this.seen([{ target, isIntersecting: true }]); }
    unobserve(): void {}
    disconnect(): void { gone++; }
  };
  setIconPort(async (p) => { asked.push(p.typeId); return 'data:image/png;base64,AA=='; });
  try {
    const { root } = await mountTwo({ engine: carryEngine() });
    await settle(8);
    const first = asked.length;
    assert.ok(first > 0);
    const was = gone;
    serviceBoxes(root)[0]!.fire('click'); await settle(8);
    assert.ok(gone > was, 'the old slots are no longer watched');
    assert.equal(asked.length, first, 'nothing is asked twice');
    for (const box of serviceBoxes(root)) assert.equal(box.kids[1]!.getAttribute('data-s'), 'ready');
  } finally { delete g['IntersectionObserver']; setIconPort(null); }
});


// ---- no raw code or id reaches the player ---------------------------------------------------------------------------------------
const CODE = /\b[a-z]+_[a-z_]+\b/;
test('UX-I-06: sov copy has no code', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Alpha'));
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: stubEngine([]), gateway: { async get() { return okBody({ security_status: 0.9, stations: [] }); } }, characterId: 1, now: () => 't' });
  await view.ready; await settle();
  assert.equal(byT(root, 'result-warn').length, 1, 'the sov chip is drawn');
  assert.equal(CODE.test(root.textContent), false, 'no snake_case code on the page');
  assert.equal(root.textContent.includes('81623'), false, 'no type id on the page');
  assert.equal(one(root, 'sov-confirm').textContent.includes('Supercapital Construction Facilities upgrade'), true);
  click(root, 'sov-confirm');
  const dlg = one(root, 'sov-dialog').textContent;
  assert.equal(CODE.test(dlg), false); assert.equal(dlg.includes('81623'), false);
  assert.equal(dlg.includes('Supercapital Construction Facilities'), true);
});

test('UX-I-06: an unknown rig reads "Unknown rig", never its id', async () => {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Alpha', { rigTypeIds: [99999] }));
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: stubEngine([]), gateway: { async get() { return okBody({}); } }, characterId: 1, now: () => 't' });
  await view.ready; await settle();
  const slot = byT(root, 'rig-slot')[0]!.textContent;
  assert.equal(slot.includes('Unknown rig'), true, slot);
  assert.equal(slot.includes('99999'), false, slot);
});

test('UX-I-06 a store validation message reads as player text with no id', () => {
  const inv = (message: string, problems?: { path: string; reason: string }[]): unknown => Object.assign(new Error(message), { code: 'invalid', problems });
  assert.equal(storeMessageText(inv('invalid value: $.rigTypeIds[0] a whole number', [{ path: '$.rigTypeIds[0]', reason: 'x' }])), 'This profile cannot be saved: a rig is not valid. Change it and try again.');
  assert.equal(storeMessageText(inv('facility id must be a UUIDv7')), 'This profile cannot be saved: a value in it is not valid. Check it and try again.');
  assert.equal(storeMessageText(Object.assign(new Error('x'), { code: 'store_full' })), 'Storage is full.');
  assert.equal(storeMessageText(new Error('rig 99999 is not a rig Industry knows')), 'A rig in this profile is not one Industry knows. Choose another rig.');
  assert.equal(storeMessageText(new Error('rig 99999 is size Large, but the hull takes size Medium')), 'A rig in this profile does not fit its structure.');
  assert.equal(storeMessageText(new Error('Storage is slow')), 'Storage is slow');
  assert.equal(/\d{3,}/.test(storeMessageText(new Error('job 8841207 broke'))), false);
  assert.equal(storeMessageText('nope'), 'EVE-Cyno could not store the change. Try again. If it stays, restart EVE-Cyno.');
});

// ---- The docked button in the profile editor (board frames 14-31) ----
const LOC = 'esi-location.read_location.v1';
const IDN = '01930000-0000-7000-8000-0000000000d1';
const DOCK_SYS = 30000157, STATION = 60003760, STATION_NAME = 'Zz Test Station Name';
type DockedAsk = 'granted' | 'declined' | 'error';
/** The host's permissions: `held` scopes are granted now; request records the items and, on granted, grants them. */
function dockedPerms(held: string[], answer: DockedAsk = 'granted') {
  const have = new Set(held);
  const asked: OptionalSet[] = [];
  const ns: PermissionsNamespace = {
    async get() { return { granted: { esi: [...have] }, declined: {} }; },
    async request(items) { asked.push(items); if (answer === 'error') throw Object.assign(new Error('busy'), { code: 'rate_limited' }); if (answer === 'granted') for (const s of items.esi ?? []) have.add(s); return answer; },
  };
  return { ns, asked, have };
}
type Loc = unknown | 'no-token';
function dockedGateway(log: string[], o: { location?: Loc; structure?: 'ok' | 403 | 'no-token'; sysSecurity?: number } = {}): EsiLane {
  return { async get(_l, p) {
    log.push(`c${p.characterId} ${p.path}`);
    if (p.path.endsWith('/location')) {
      if (o.location === 'no-token') throw Object.assign(new Error('x'), { code: 'not_permitted' });
      return okBody(o.location ?? { solar_system_id: DOCK_SYS, structure_id: SID });
    }
    if (p.path.startsWith('/universe/structures/')) {
      if (o.structure === 403) return esiAt(403);
      if (o.structure === 'no-token') throw Object.assign(new Error('x'), { code: 'not_permitted' });
      return okBody(structBody);
    }
    if (p.path.startsWith('/universe/stations/')) return okBody({ name: STATION_NAME });
    if (p.path.startsWith('/universe/systems/')) return okBody({ security_status: o.sysSecurity ?? 0.9, stations: [STATION] });
    return okBody(null);
  } };
}
async function mountDocked(o: { perms: PermissionsNamespace; gateway: EsiLane; characters?: { id: number; name: string }[]; structure?: Partial<FacilityProfile> }) {
  (globalThis as { document: unknown }).document = doc;
  const store = await Store.open(new FakeStorage());
  await store.putFacility(saved(IDA, 'Alpha', { systemId: 30000142, security: 'high', ...(o.structure ?? {}) } as Partial<FacilityProfile>));
  await store.putFacility(saved(IDN, 'Npc', { kind: 'npc', structureTypeId: undefined, stationId: 60003761, systemId: 30000142, security: 'high' } as Partial<FacilityProfile>));
  const root = mount(doc.createElement('div'));
  const view = mountFacilities(root as unknown as HTMLElement, { store, engine: carryEngine(), gateway: o.gateway, characterId: 1, now: () => '2026-12-23T10:00:00Z', permissions: o.perms,
    ...(o.characters ? { characters: o.characters } : {}) });
  await view.ready;
  rowOf(root, IDA).fire('click'); await settle();
  return { root, store };
}
const noteOf = (root: El, which: 'structure' | 'station'): El => one(root, `${which}-docked-note`);

test('IND-DOCKED 2a editor: a structure profile shows the block and the button, and none of the NPC button or a note before the press', async () => {
  const { root } = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([]) });
  const block = one(root, 'docked-block');
  assert.equal(block.className, 'in-docked');
  assert.equal(one(root, 'structure-docked').textContent, "Use the structure I'm docked in");
  assert.equal(one(root, 'structure-docked').className, 'in-btn');
  assert.equal(byT(root, 'station-docked').length, 0);
  assert.equal(byT(root, 'structure-docked-note').length, 0);
  assert.equal(byT(root, 'docked-character').length, 0, 'one character: no select');
  assert.ok(block.parent!.getAttribute('data-id') === 'structure', 'the block sits in the Structure ID field');
});

test('IND-DOCKED 2a editor: docked in a structure fills the ID, type and system (ESI), names it, and saves nothing until Save', async () => {
  const log: string[] = [];
  const perms = dockedPerms([LOC, STRUCTURE_SCOPE]);
  const { root, store } = await mountDocked({ perms: perms.ns, gateway: dockedGateway(log) });
  click(root, 'structure-docked'); await settle(10);
  assert.equal(input(root, 'structure').value, String(SID));
  assert.equal(srcOf(root, 'structure'), 'manual');
  assert.equal(typeOf(root), '35834'); assert.equal(srcOf(root, 'type'), 'esi');
  assert.equal(srcOf(root, 'system'), 'esi');
  const n = noteOf(root, 'structure');
  assert.equal(n.className, 'in-ask2'); assert.equal(n.getAttribute('data-k'), 'ok');
  assert.equal(n.kids[0]!.textContent, 'Filled from where you are docked');
  assert.equal(n.kids[1]!.textContent, `Docked in ${SNAME}. The structure ID, type and system are now in this profile. Nothing is saved until you press Save.`);
  assert.equal(store.listFacilities().find((x) => x.id === IDA)!.structureId, undefined, 'not stored before Save');
  assert.equal(log.filter((x) => x.endsWith('/location')).length, 1);
  click(root, 'save'); await settle();
  assert.equal(store.listFacilities().find((x) => x.id === IDA)!.structureId, SID);
  assert.equal(JSON.stringify(store.listFacilities()).includes(SNAME), false, 'the name is never stored');
});

test('IND-DOCKED 2a editor: one combined request for the missing scopes, asked before any ESI call; a held grant is not asked again', async () => {
  const log: string[] = [];
  const perms = dockedPerms([]);
  const { root } = await mountDocked({ perms: perms.ns, gateway: dockedGateway(log) });
  const before = log.length;
  one(root, 'structure-docked').fire('click');
  assert.equal(JSON.stringify(perms.asked), JSON.stringify([{ esi: [LOC, STRUCTURE_SCOPE] }]), 'asked in the click, with no await before it');
  assert.equal(log.length, before, 'no ESI call before the answer');
  await settle(10);
  assert.equal(log.some((x) => x.endsWith('/location')), true);
  assert.equal(one(root, 'structure-docked').textContent, "Use the structure I'm docked in");
  const held = dockedPerms([LOC, STRUCTURE_SCOPE]);
  const b = await mountDocked({ perms: held.ns, gateway: dockedGateway([]) });
  click(b.root, 'structure-docked'); await settle(10);
  assert.equal(held.asked.length, 1, 'the question is the same held-grant request the host answers at once');
});

test('IND-DOCKED 2a editor: while reading the button says Reading... and is disabled', async () => {
  const gate = deferred<void>();
  const gw = dockedGateway([]);
  const slow: EsiLane = { async get(l, p) { if (p.path.endsWith('/location')) await gate.promise; return gw.get(l, p); } };
  const { root } = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: slow });
  click(root, 'structure-docked'); await settle();
  assert.equal(one(root, 'structure-docked').textContent, 'Reading…');
  assert.equal(disabled(one(root, 'structure-docked')), true);
  gate.resolve(); await settle(10);
  assert.equal(one(root, 'structure-docked').textContent, "Use the structure I'm docked in");
  assert.equal(disabled(one(root, 'structure-docked')), false);
});

test('IND-DOCKED 2a editor: not docked, no login scope and an unreadable name each give their warn note and change nothing', async () => {
  const space = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([], { location: { solar_system_id: DOCK_SYS } }) });
  click(space.root, 'structure-docked'); await settle(10);
  let n = noteOf(space.root, 'structure');
  assert.equal(n.getAttribute('data-k'), 'warn'); assert.equal(n.kids[0]!.textContent, 'Not docked');
  assert.equal(n.kids[1]!.textContent, 'You are not docked. Dock at the structure, then press the button again.');
  assert.equal(input(space.root, 'structure').value, '');
  const tok = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([], { location: 'no-token' }) });
  click(tok.root, 'structure-docked'); await settle(10);
  n = noteOf(tok.root, 'structure');
  assert.equal(n.kids[0]!.textContent, 'Permission missing');
  assert.equal(n.kids[1]!.textContent, "This character's login does not carry the location permission yet: sign the character in again in Settings > Characters.");
  const hidden = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([], { structure: 403 }) });
  click(hidden.root, 'structure-docked'); await settle(10);
  n = noteOf(hidden.root, 'structure');
  assert.equal(n.getAttribute('data-k'), 'warn'); assert.equal(n.kids[0]!.textContent, 'The structure ID is kept when you press Save');
  assert.equal(n.kids[1]!.textContent, 'Its name could not be read: you may not have docking access. Choose the structure type and system yourself.');
  assert.equal(input(hidden.root, 'structure').value, String(SID), 'the ID is in the profile');
  assert.equal(typeOf(hidden.root), '35827', 'no type was read: the stored one stays');
  const nameToken = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([], { structure: 'no-token' }) });
  click(nameToken.root, 'structure-docked'); await settle(10);
  assert.equal(noteOf(nameToken.root, 'structure').kids[0]!.textContent, 'The structure ID is kept when you press Save');
});

test('IND-DOCKED 2a editor: a declined question and a failed question leave the profile as it is', async () => {
  const log: string[] = [];
  const no = await mountDocked({ perms: dockedPerms([], 'declined').ns, gateway: dockedGateway(log) });
  click(no.root, 'structure-docked'); await settle(10);
  assert.equal(noteOf(no.root, 'structure').getAttribute('data-k'), 'warn');
  assert.equal(log.some((x) => x.endsWith('/location')), false, 'no read after a decline');
  assert.equal(input(no.root, 'structure').value, '');
  const err = await mountDocked({ perms: dockedPerms([], 'error').ns, gateway: dockedGateway(log) });
  click(err.root, 'structure-docked'); await settle(10);
  assert.equal(noteOf(err.root, 'structure').getAttribute('data-k'), 'warn');
  assert.equal(log.some((x) => x.endsWith('/location')), false);
});

test('IND-DOCKED 2a editor: a hand-set system stays, and the note says so', async () => {
  const { root } = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([]), structure: { systemId: 30000142, source: { systemId: 'user' } } });
  click(root, 'structure-docked'); await settle(10);
  assert.equal(srcOf(root, 'system'), 'manual');
  const n = noteOf(root, 'structure');
  assert.equal(n.getAttribute('data-k'), 'ok');
  assert.ok(n.kids[1]!.textContent.includes('Your own system choice stays.'), n.kids[1]!.textContent);
  assert.equal(typeOf(root), '35834');
});

test('IND-DOCKED 2a editor: a new profile with no type gets ID, type and system from the read', async () => {
  const perms = dockedPerms([LOC, STRUCTURE_SCOPE]);
  const { root } = await mountDocked({ perms: perms.ns, gateway: dockedGateway([]) });
  click(root, 'new-profile'); await settle();
  assert.equal(byT(root, 'structure-docked').length, 1, 'the button is there for a profile with no type');
  click(root, 'structure-docked'); await settle(10);
  assert.equal(input(root, 'structure').value, String(SID));
  assert.equal(typeOf(root), '35834');
});

test('IND-DOCKED 2a editor: an NPC profile has the station button; docked in a station chooses it and its system', async () => {
  const log: string[] = [];
  const perms = dockedPerms([LOC], 'granted');
  const { root, store } = await mountDocked({ perms: perms.ns, gateway: dockedGateway(log, { location: { solar_system_id: DOCK_SYS, station_id: STATION } }) });
  rowOf(root, IDN).fire('click'); await settle();
  assert.equal(one(root, 'station-docked').textContent, 'Use the station I\'m docked in');
  assert.equal(byT(root, 'structure-docked').length, 0);
  assert.equal(one(root, 'docked-block').parent!.getAttribute('data-id'), 'station');
  click(root, 'station-docked'); await settle(10);
  assert.equal(JSON.stringify(perms.asked), JSON.stringify([{ esi: [LOC] }]));
  assert.equal(selectedOf(root, 'station-select'), String(STATION));
  assert.equal(selectedOf(root, 'station-select').includes('60003761'), false, 'the old station is no longer selected');
  const n = noteOf(root, 'station');
  assert.equal(n.getAttribute('data-k'), 'ok');
  assert.equal(n.kids[0]!.textContent, 'Filled from where you are docked');
  assert.equal(n.kids[1]!.textContent, `Docked in ${STATION_NAME}. The station is now chosen. Nothing is saved until you press Save.`);
  assert.equal(store.listFacilities().find((x) => x.id === IDN)!.stationId, 60003761);
  click(root, 'save'); await settle();
  const p = store.listFacilities().find((x) => x.id === IDN)!;
  assert.equal(p.stationId, STATION); assert.equal(p.systemId, DOCK_SYS);
  assert.equal(JSON.stringify(p).includes(STATION_NAME), false, 'the station name is never stored');
});

test('IND-DOCKED 2a editor: the kind that does not fit says so and changes nothing', async () => {
  // an NPC profile, docked in a structure
  const a = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([]) });
  rowOf(a.root, IDN).fire('click'); await settle();
  click(a.root, 'station-docked'); await settle(10);
  let n = noteOf(a.root, 'station');
  assert.equal(n.getAttribute('data-k'), 'warn'); assert.equal(n.kids[0]!.textContent, 'You are docked in a structure');
  assert.equal(n.kids[1]!.textContent, `This profile is an NPC station. Add a structure profile to use ${SNAME}.`);
  assert.equal(selectedOf(a.root, 'station-select'), '60003761', 'the station stays');
  // a structure profile, docked in a station
  const b = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([], { location: { solar_system_id: DOCK_SYS, station_id: STATION } }) });
  click(b.root, 'structure-docked'); await settle(10);
  n = noteOf(b.root, 'structure');
  assert.equal(n.kids[0]!.textContent, 'You are docked in an NPC station');
  assert.equal(n.kids[1]!.textContent, `This profile is a structure. To use ${STATION_NAME}, add a profile of kind NPC station.`);
  assert.equal(input(b.root, 'structure').value, '');
});

test('IND-DOCKED 2a editor: the character select appears with two characters; the chosen one is read for the location and the name', async () => {
  const log: string[] = [];
  const { root } = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway(log), characters: [{ id: 1, name: 'Pilot A' }, { id: 2, name: 'Pilot B' }] });
  const sel = one(root, 'docked-character');
  assert.equal(sel.getAttribute('aria-label'), 'Character');
  assert.equal(optionsOf(root, 'docked-character').map((o) => o.textContent).join('|'), 'Pilot A|Pilot B');
  choose(root, 'docked-character', '2'); await settle();
  assert.equal(one(root, 'docked-character').value, '2', 'the choice survives the redraw');
  click(root, 'structure-docked'); await settle(10);
  assert.ok(log.includes('c2 /characters/2/location'), log.join(','));
  assert.ok(log.includes(`c2 /universe/structures/${SID}`));
  assert.equal(log.some((x) => x.startsWith('c1 ')), false, 'the other character is not read');
});

test('IND-DOCKED 2a editor: a dirty draft with every scope held reads at once, on a host that answers only held grants without a fresh gesture', async () => {
  const held = new Set([LOC, STRUCTURE_SCOPE]);
  const asked: OptionalSet[] = [];
  const ns: PermissionsNamespace = {
    async get() { return { granted: { esi: [...held] }, declined: {} }; },
    async request(items) {
      asked.push(items);
      if (!(items.esi ?? []).every((s) => held.has(s))) throw Object.assign(new Error('no user gesture'), { code: 'not_permitted' });
      return 'granted';
    },
  };
  const { root } = await mountDocked({ perms: ns, gateway: dockedGateway([]) });
  type(root, 'label', 'Edited'); await settle();
  click(root, 'structure-docked'); await settle(10);
  assert.equal(byT(root, 'docked-allow').length, 0, 'no warning');
  assert.equal(byT(root, 'structure-docked-note').length > 0 && noteOf(root, 'structure').getAttribute('data-k') === 'warn', false, 'no warn note');
  assert.equal(input(root, 'structure').value, String(SID));
});

test('IND-DOCKED 2a editor: an unsaved draft is warned before the host reloads Industry; Not now closes it, Allow asks once', async () => {
  const perms = dockedPerms([]);
  const log: string[] = [];
  const { root } = await mountDocked({ perms: perms.ns, gateway: dockedGateway(log) });
  type(root, 'label', 'Edited'); await settle();
  click(root, 'structure-docked'); await settle();
  assert.equal(perms.asked.length, 0, 'nothing is asked before the user agrees');
  const n = noteOf(root, 'structure');
  assert.equal(n.getAttribute('data-k'), 'warn'); assert.equal(n.kids[0]!.textContent, 'Allow reloads Industry');
  assert.equal(n.kids[1]!.textContent, 'Reading where you are docked needs the location permission, and the host reloads Industry when you allow it. Your unsaved edits are lost; save them first.');
  assert.equal(one(root, 'docked-allow').getAttribute('data-pri'), '1');
  assert.equal(one(root, 'docked-allow').textContent, 'Allow'); assert.equal(one(root, 'docked-cancel').textContent, 'Not now');
  click(root, 'docked-cancel'); await settle();
  assert.equal(byT(root, 'structure-docked-note').length, 0);
  click(root, 'structure-docked'); await settle();
  click(root, 'docked-allow'); await settle(10);
  assert.equal(JSON.stringify(perms.asked), JSON.stringify([{ esi: [LOC, STRUCTURE_SCOPE] }]));
  assert.equal(input(root, 'structure').value, String(SID));
  // with every scope held the draft is not warned about
  const held = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: dockedGateway([]) });
  type(held.root, 'label', 'Edited'); await settle();
  click(held.root, 'structure-docked'); await settle(10);
  assert.equal(byT(held.root, 'docked-allow').length, 0);
  assert.equal(input(held.root, 'structure').value, String(SID));
});

test('IND-DOCKED 2a editor: switching the kind while the location read is out drops the read; the other kind gets no structure ID', async () => {
  const gate = deferred<void>();
  const gw = dockedGateway([]);
  const slow: EsiLane = { async get(l, p) { if (p.path.endsWith('/location')) await gate.promise; return gw.get(l, p); } };
  const { root } = await mountDocked({ perms: dockedPerms([LOC, STRUCTURE_SCOPE]).ns, gateway: slow, structure: { structureId: 1234 } });
  click(root, 'structure-docked'); await settle();
  pickKind(root, 'npc'); await settle();
  gate.resolve(); await settle(10);
  pickKind(root, 'structure'); await settle();
  assert.notEqual(input(root, 'structure').value, String(SID), 'the stale read did not write its structure ID');
  assert.equal(byT(root, 'structure-docked-note').length, 0, 'no note from the dropped read');
});
