// The facility share code: export, decode and import of `evecyno-facilities:1:<base64url of JSON>`. The code is
// untrusted input from a stranger, so most tests feed it garbage and prove that nothing is written. The catalog is the engine's real answer
// (test/fixtures/facilityterms/native.ndjson, line catalog-rigs). Asserts compare strings, numbers and plain data, never a DOM node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYSTEMS } from '../src/facilities/systems.data.js';
import { UPWELL_HULLS, upwellHull } from '../src/facilities/hulls.js';
import {
  SHARE_CODE_MAX, SHARE_PREFIX, SHARE_PROFILES_MAX, STRUCTURE_ID_MIN, decodeCode, exportCode, importCode, planImport, shareProblem, writeImport,
} from '../src/facilities/share.js';
import { SERVICES } from '../src/facilities/services.js';
import { labelKey, labelProblem } from '../src/facilities/label.js';
import type { ShareStore, SharedProfile } from '../src/facilities/share.js';
import type { Catalog, FacilityProfile } from '../src/facilities/model.js';
import { Store } from '../src/store/store.js';
import { validateFacility } from '../src/store/validate.js';
import { createUuid7, isUuid7 } from '../src/store/uuid7.js';
import { FakeStorage } from './fakes/storage.js';
import { nativeLines, parseAnswer } from './fakes/engine.js';

const catalog = nativeLines().map(parseAnswer).find((a) => a.id === 'catalog-rigs')!.result as Catalog;
const rigsOf = (size: number): number[] => (catalog.rigs ?? []).filter((r) => r.size === size).map((r) => r.typeId);
const M_RIG = rigsOf(2)[0]!;
const M_RIG2 = rigsOf(2)[1]!;
const L_RIG = rigsOf(3)[0]!;
const newId = createUuid7();

const RAITARU = 35825; // catalog, M
const AZBEL = 35826; // catalog, L
const ASTRAHUS = 35832; // UPWELL_HULLS, M
const FORTIZAR = 35833; // UPWELL_HULLS, L
const ANSIBLEX = 35841; // an Upwell structure in neither list
const JITA = 30000142;

function structure(over: Partial<FacilityProfile> = {}): FacilityProfile {
  return {
    id: newId(), label: 'Raitaru home', kind: 'structure', systemId: JITA, security: 'high', structureTypeId: RAITARU,
    structureId: 1035000007946, rigTypeIds: [M_RIG], source: { label: 'user', systemId: 'esi', structureTypeId: 'esi' }, ...over,
  };
}
function npc(over: Partial<FacilityProfile> = {}): FacilityProfile {
  return { id: newId(), label: 'Jita 4-4', kind: 'npc', systemId: JITA, security: 'high', stationId: 60003760, rigTypeIds: [], source: {}, ...over };
}
/** A full profile: every shareable field set. */
function full(): FacilityProfile {
  return structure({
    label: 'Full Azbel', structureTypeId: AZBEL, rigTypeIds: [L_RIG], services: [35878, 35881], taxE4: 250,
    activityTaxE4: { '1': 100, '8': 300 }, costIndexE4: { '1': 512 }, sovUpgradeConfirmed: true, exordium: false, rigOverlap: 'sum',
    prefilledAt: '2026-12-08T10:00:00Z',
  });
}

/** The profile without what a share code never carries. */
function shared(p: FacilityProfile): Record<string, unknown> {
  const o: Record<string, unknown> = { ...p };
  delete o.id; delete o.source; delete o.prefilledAt;
  return o;
}

const b64url = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
const codeOf = (json: string): string => `${SHARE_PREFIX}1:${b64url(json)}`;
const codeWith = (profiles: unknown[]): string => codeOf(JSON.stringify({ profiles }));
const raw = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ label: 'Raw', kind: 'structure', systemId: JITA, security: 'high', structureTypeId: RAITARU, rigTypeIds: [M_RIG], ...over });

function refused(code: unknown, pattern?: RegExp): string {
  const r = decodeCode(code, catalog);
  assert.equal(r.ok, false, `expected a refusal of ${String(code).slice(0, 80)}`);
  if (!r.ok) {
    assert.equal(typeof r.error, 'string');
    if (pattern) assert.match(r.error, pattern);
    return r.error;
  }
  return '';
}
function accepted(code: string): SharedProfile[] {
  const r = decodeCode(code, catalog);
  if (!r.ok) assert.fail(`refused: ${r.error}`);
  return r.value;
}

// ---- hulls ----

test('hulls: the nine Upwell hulls of D3 with their rig sizes, none of them in the catalog', () => {
  const rows = UPWELL_HULLS.map((h) => `${h.typeId}:${h.rigSize}`).join(',');
  assert.equal(rows, '35832:2,35833:3,35834:4,47512:3,47513:3,47514:3,47515:3,47516:3,40340:4');
  for (const h of UPWELL_HULLS) assert.equal(catalog.structures.some((s) => s.typeId === h.typeId), false, String(h.typeId));
  assert.equal(upwellHull(ASTRAHUS)?.name, 'Astrahus');
  assert.equal(upwellHull(ANSIBLEX), undefined);
  assert.equal(Object.isFrozen(UPWELL_HULLS), true);
});

// ---- round trip ----

test('round trip: export then import gives equal profiles with new ids, all fields typed by the user', async () => {
  const originals = [full(), structure(), npc()];
  const out = exportCode(originals, catalog);
  if (!out.ok) assert.fail(out.error);
  assert.ok(out.value.startsWith('evecyno-facilities:1:'));
  assert.match(out.value.slice('evecyno-facilities:1:'.length), /^[A-Za-z0-9_-]+$/);
  const store = await Store.open(new FakeStorage());
  const r = await importCode(out.value, { store, catalog, newId });
  if (!r.ok) assert.fail(r.error);
  const got = store.listFacilities();
  assert.equal(got.length, 3);
  for (const o of originals) {
    const g = got.find((x) => x.label === o.label)!;
    assert.ok(g, o.label);
    assert.notEqual(g.id, o.id);
    assert.ok(isUuid7(g.id));
    assert.deepEqual(shared(g), shared(o));
    assert.equal(g.prefilledAt, undefined);
    const fields = Object.keys(shared(o)).sort().join(',');
    assert.equal(Object.keys(g.source).sort().join(','), fields);
    assert.ok(Object.values(g.source).every((s) => s === 'user'));
  }
});

test('export: the code holds only profile fields, never an id, a source or a prefill time', () => {
  const p = full();
  const out = exportCode([p], catalog);
  if (!out.ok) assert.fail(out.error);
  const json = Buffer.from(out.value.split(':')[2]!, 'base64url').toString('utf8');
  assert.equal(json.includes(p.id), false);
  assert.equal(json.includes('source'), false);
  assert.equal(json.includes('prefilledAt'), false);
  assert.equal(json.includes('2026-12-08'), false);
  assert.deepEqual(Object.keys(JSON.parse(json) as object), ['profiles']);
});

test('export without the structure ID: the code leaves it out and the import has none', () => {
  const p = structure();
  const out = exportCode([p], catalog, { omitStructureId: true });
  if (!out.ok) assert.fail(out.error);
  const [got] = accepted(out.value);
  assert.equal(got!.structureId, undefined);
  assert.equal(Object.hasOwn(got!, 'structureId'), false);
  assert.equal(got!.structureTypeId, RAITARU);
  const withId = exportCode([p], catalog);
  if (!withId.ok) assert.fail(withId.error);
  assert.equal(accepted(withId.value)[0]!.structureId, 1035000007946);
});

// ---- label privacy: an esi label is a corporation structure's name ----

const SECRET = 'Corp Secret Keep';
const labelsOf = (code: string): string[] => accepted(code).map((p) => p.label);
const codeText = (code: string): string => Buffer.from(code.slice(SHARE_PREFIX.length + 2), 'base64url').toString('utf8');

test('leaving out the structure ID replaces an esi label with type in system', () => {
  const p = structure({ label: SECRET, source: { label: 'esi', systemId: 'esi', structureTypeId: 'esi' } });
  const before = JSON.stringify(p);
  const out = exportCode([p], catalog, { omitStructureId: true });
  if (!out.ok) assert.fail(out.error);
  assert.deepEqual(labelsOf(out.value), ['Raitaru in Jita']);
  assert.equal(codeText(out.value).includes('Secret'), false, 'no other field or key of the code carries the name');
  assert.equal(JSON.stringify(p), before, 'the stored profile is not changed');
  // The names the import preview shows: a citadel outside the catalog, an NPC station, a wormhole system.
  const esi = { label: 'esi' } as const;
  const more = exportCode([
    structure({ label: SECRET, structureTypeId: ASTRAHUS, source: esi }),
    npc({ label: SECRET, source: esi }),
    structure({ label: SECRET, systemId: 31000005, security: 'null', source: esi }),
  ], catalog, { omitStructureId: true });
  if (!more.ok) assert.fail(more.error);
  assert.deepEqual(labelsOf(more.value), ['Astrahus in Jita', 'NPC station in Jita', 'Raitaru in Wormhole system 31000005']);
  assert.equal(codeText(more.value).includes('Secret'), false);
});

test('a user label is kept when the structure ID is left out', () => {
  const p = structure({ label: SECRET, source: { label: 'user', systemId: 'esi' } });
  const out = exportCode([p, structure({ label: 'No source', source: {} })], catalog, { omitStructureId: true });
  if (!out.ok) assert.fail(out.error);
  assert.deepEqual(labelsOf(out.value), [SECRET, 'No source']);
});

test('an esi label is kept when the structure ID is included', () => {
  const p = structure({ label: SECRET, source: { label: 'esi' } });
  for (const o of [{}, { omitStructureId: false }]) {
    const out = exportCode([p], catalog, o);
    if (!out.ok) assert.fail(out.error);
    assert.deepEqual(labelsOf(out.value), [SECRET]);
    assert.equal(accepted(out.value)[0]!.structureId, 1035000007946);
  }
});

test('the type-in-system label passes the label rule even when a catalog name would not, and two equal ones import with a suffix', () => {
  const esi = { label: 'esi' } as const;
  // A catalog name too long for a label, or holding a control character, gives the type id instead of the name.
  for (const name of ['R'.repeat(120), 'Bad\u0007name']) {
    const odd = { ...catalog, structures: catalog.structures.map((s) => (s.typeId === RAITARU ? { ...s, name } : s)) };
    const out = exportCode([structure({ label: SECRET, source: esi })], odd, { omitStructureId: true });
    if (!out.ok) assert.fail(out.error);
    const [label] = labelsOf(out.value);
    assert.equal(label, `Structure type ${RAITARU} in Jita`);
    assert.equal(labelProblem(label), null);
  }
  const two = exportCode([structure({ label: SECRET, source: esi }), structure({ label: `${SECRET} 2`, source: esi })], catalog, { omitStructureId: true });
  if (!two.ok) assert.fail(two.error);
  const plan = planImport(accepted(two.value), [structure({ label: 'Raitaru in Jita' })], newId);
  if (!plan.ok) assert.fail(plan.error);
  assert.deepEqual(plan.value.map((p) => p.label), ['Raitaru in Jita (2)', 'Raitaru in Jita (3)']);
});

test('export: a profile the share rule refuses, more than 50 profiles, or none, gives an error and no code', () => {
  const bad = exportCode([structure({ structureTypeId: ANSIBLEX, rigTypeIds: [] })], catalog);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /Raitaru home/);
  const many = exportCode(Array.from({ length: SHARE_PROFILES_MAX + 1 }, () => npc()), catalog);
  assert.equal(many.ok, false);
  assert.equal(exportCode([], catalog).ok, false);
  assert.equal(shareProblem(structure({ structureTypeId: ANSIBLEX, rigTypeIds: [] }), catalog) !== null, true);
  assert.equal(shareProblem(structure(), catalog), null);
});

// ---- the frame: prefix, version, size, encoding ----

test('decode: a wrong prefix or a wrong version is refused', () => {
  const good = codeWith([raw()]);
  accepted(good);
  refused(good.replace('evecyno-facilities', 'evecyno-projects'), /not a facilities share code/i);
  refused(good.replace('evecyno-facilities:1:', 'evecyno-facilities:2:'), /version 2/);
  refused(good.replace('evecyno-facilities:1:', 'evecyno-facilities:01:'));
  refused(good.replace('evecyno-facilities:1:', 'evecyno-facilities:x:'));
  refused(good.replace('evecyno-facilities:1:', 'evecyno-facilities:'));
  refused('');
  refused(42);
  refused(null);
});

test('decode: surrounding white space from a chat paste is accepted, inner white space is not', () => {
  const good = codeWith([raw()]);
  accepted(`  \n${good}\n `);
  refused(`${good.slice(0, 30)} ${good.slice(30)}`);
});

test('decode: a code over 64 KiB is refused before it is decoded', () => {
  const big = `${SHARE_PREFIX}1:${'A'.repeat(SHARE_CODE_MAX)}`;
  assert.ok(big.length > SHARE_CODE_MAX);
  refused(big, /too long/i);
  assert.equal(SHARE_CODE_MAX, 65536);
});

test('decode: invalid base64url is refused', () => {
  refused(`${SHARE_PREFIX}1:abc+def/`, /damaged/i);
  refused(`${SHARE_PREFIX}1:abc=`, /damaged/i);
  refused(`${SHARE_PREFIX}1:A`, /damaged/i); // one char left over is never a whole byte
  refused(`${SHARE_PREFIX}1:`, /damaged|empty/i);
  // A stray character is refused as such, never skipped: a lenient reader would decode the rest and blame the JSON.
  const body = codeWith([raw()]).slice(`${SHARE_PREFIX}1:`.length);
  refused(`${SHARE_PREFIX}1:${body.slice(0, 8)}!!!!${body.slice(8)}`, /base64/i);
  refused(`${SHARE_PREFIX}1:${body.slice(0, 8)}++++${body.slice(8)}`, /base64/i);
  refused(`${SHARE_PREFIX}1:AB`, /base64/i); // trailing bits that are not zero
});

test('export: the heaviest 50 profiles the share rule allows still fit in one code of at most 64 KiB', () => {
  // 50 profiles at the share bounds: 100 three-byte characters, the six known services, both activity records full, a 16-digit structure ID.
  const rec = { '1': 10000, '3': 10000, '4': 10000, '5': 10000, '8': 10000, '11': 10000 };
  const heavy = Array.from({ length: SHARE_PROFILES_MAX }, (_, i) => structure({
    label: `${i}`.padEnd(100, '€'), structureId: 9_007_199_254_740_991, services: SERVICES.map(([id]) => id), taxE4: 10000,
    activityTaxE4: rec, costIndexE4: rec, sovUpgradeConfirmed: false, exordium: false, rigOverlap: 'strongest',
  }));
  const out = exportCode(heavy, catalog);
  if (!out.ok) assert.fail(out.error);
  assert.ok(out.value.length <= SHARE_CODE_MAX);
  assert.equal(accepted(out.value).length, SHARE_PROFILES_MAX);
});

test('decode: invalid UTF-8 is refused', () => {
  const bytes = Buffer.from([0x7b, 0x22, 0xc3, 0x28, 0x22, 0x7d]); // {"\xc3(" } : a broken two-byte sequence
  refused(`${SHARE_PREFIX}1:${bytes.toString('base64url')}`, /damaged/i);
  const overlong = Buffer.from([0x7b, 0x22, 0xc0, 0xaf, 0x22, 0x3a, 0x31, 0x7d]);
  refused(`${SHARE_PREFIX}1:${overlong.toString('base64url')}`, /damaged/i);
});

test('decode: JSON that is not JSON, or not an object with profiles, is refused', () => {
  refused(codeOf('{"profiles": ['), /damaged/i);
  refused(codeOf('[1,2,3]'));
  refused(codeOf('"profiles"'));
  refused(codeOf('null'));
  refused(codeOf('42'));
  refused(codeOf('{}'));
  refused(codeOf('{"profiles": {}}'));
  refused(codeOf('{"profiles": []}'), /no profiles/i);
  refused(codeOf(JSON.stringify({ profiles: [raw()], extra: 1 })));
  refused(codeOf(JSON.stringify({ profiles: [1] })));
  refused(codeOf(JSON.stringify({ profiles: [null] })));
  refused(codeOf(JSON.stringify({ profiles: [[raw()]] })));
});

test('decode: deeply nested input is refused without a stack overflow', () => {
  const depth = 20_000;
  refused(codeOf(`${'['.repeat(depth)}${']'.repeat(depth)}`));
  refused(codeOf(`{"profiles":[{"label":${'['.repeat(depth)}${']'.repeat(depth)}}]}`));
  const nested = `{"profiles":[${JSON.stringify(raw()).slice(0, -1)},"activityTaxE4":${'{"1":'.repeat(5000)}1${'}'.repeat(5000)}}]}`;
  refused(codeOf(nested));
});

test('decode: more than 50 profiles is refused', () => {
  accepted(codeWith(Array.from({ length: SHARE_PROFILES_MAX }, (_, i) => raw({ label: `P${i}` }))));
  refused(codeWith(Array.from({ length: SHARE_PROFILES_MAX + 1 }, (_, i) => raw({ label: `P${i}` }))), /50/);
});

// ---- the fields ----

test('decode: the structure ID has the bound the editor and the ESI reads use; the lowest Upwell id is taken', () => {
  assert.equal(STRUCTURE_ID_MIN, 1_000_000_000_000);
  assert.match(refused(codeWith([raw({ structureId: STRUCTURE_ID_MIN - 1 })])), /structureId/);
  assert.equal(accepted(codeWith([raw({ structureId: STRUCTURE_ID_MIN })]))[0]!.structureId, STRUCTURE_ID_MIN);
});

test('decode: a bad field is refused with the profile and the field named', () => {
  const e = refused(codeWith([raw(), raw({ taxE4: 10_001 })]));
  assert.match(e, /2/);
  assert.match(e, /taxE4/);
  const cases: Record<string, unknown>[] = [
    { label: '' }, { label: 'x'.repeat(101) }, { label: 7 }, { label: 'a\u0000b' }, { label: 'a\u202Eb' }, { label: 'a\ud800b' },
    { kind: 'citadel' }, { systemId: '30000142' }, { systemId: 30000142.5 }, { systemId: -1 },
    { security: 'HIGH' }, { structureTypeId: '35825' }, { structureId: 0 }, { structureId: STRUCTURE_ID_MIN - 1 }, { structureId: 60_003_760 }, { structureId: 2 ** 53 },
    { rigTypeIds: [M_RIG, M_RIG, M_RIG, M_RIG] }, { rigTypeIds: 'x' }, { rigTypeIds: [String(M_RIG)] },
    { services: Array.from({ length: 51 }, () => 35878) }, { services: [0] }, { services: [true] },
    { taxE4: -1 }, { taxE4: '5' }, { activityTaxE4: { '2': 5 } }, { activityTaxE4: { '1': 10_001 } }, { activityTaxE4: [5] },
    { costIndexE4: { '1': -1 } }, { sovUpgradeConfirmed: 1 }, { exordium: 'yes' }, { rigOverlap: 'max' },
    { id: '0190f0e0-0000-7000-8000-000000000000' }, { source: { label: 'esi' } }, { prefilledAt: '2026-12-08T10:00:00Z' }, { name: 'x' },
  ];
  for (const c of cases) refused(codeWith([raw(c)]));
  // A field left out that the store needs.
  for (const k of ['label', 'kind', 'systemId', 'security', 'rigTypeIds']) {
    const p = raw();
    delete p[k];
    refused(codeWith([p]), new RegExp(k));
  }
  refused(codeWith([raw({ structureTypeId: undefined })]), /structureTypeId/);
  refused(codeWith([{ label: 'N', kind: 'npc', systemId: JITA, security: 'high', rigTypeIds: [] }]), /stationId/);
  refused(codeWith([{ label: 'N', kind: 'npc', systemId: JITA, security: 'high', stationId: 60003760, structureTypeId: RAITARU, rigTypeIds: [] }]));
  refused(codeWith([raw({ stationId: 60003760 })]), /stationId/);
});

test('decode: services are the six known ids, each at most once', () => {
  assert.deepEqual(SERVICES.map(([id]) => id), [35878, 35881, 35877, 35886, 45537, 45538]);
  const [all] = accepted(codeWith([raw({ services: SERVICES.map(([id]) => id) })]));
  assert.deepEqual(all!.services, [35878, 35881, 35877, 35886, 45537, 45538]);
  accepted(codeWith([raw({ services: [] })]));
  for (const bad of [[1], [35878, 2_000_000_000], [35825], [99999999]]) refused(codeWith([raw({ services: bad })]), /services/);
  refused(codeWith([raw({ services: [35878, 35878] })]), /services.*twice|twice/);
  refused(codeWith([raw({ services: [...SERVICES.map(([id]) => id), 35878] })]), /services/);
  // A stored profile with another service id cannot be exported, and says why.
  assert.match(shareProblem(structure({ services: [12345] }), catalog) ?? '', /services/);
});

test('decode: a label that is blank or has white space at either end, or holds an invisible mark, is refused', () => {
  for (const label of [' ', '   ', ' Home', 'Home ', '\tHome', 'Home\n', '\u00A0Home', 'Home\u3000', '\uFEFFHome']) {
    refused(codeWith([raw({ label })]), /label/);
  }
  for (const c of ['\u200b', '\u2028', '\u2029', '\ufeff']) {
    refused(codeWith([raw({ label: `a${c}b` })]), /label/);
  }
  accepted(codeWith([raw({ label: 'Home base 2' })]));
  // The editor stores a label trimmed, but an older stored label can carry spaces: export says why in plain words.
  assert.match(shareProblem(structure({ label: ' Padded ' }), catalog) ?? '', /label starts or ends with white space/);
  assert.match(shareProblem(structure({ label: '   ' }), catalog) ?? '', /label is blank/);
  // Permitted between two visible characters: the joiners and the direction marks (they are text, not tricks).
  for (const c of ['\u200C', '\u200D', '\u200E', '\u200F', '\u061C']) accepted(codeWith([raw({ label: `a${c}b` })]));
  assert.match(shareProblem(structure({ label: 'a\u200Bb' }), catalog) ?? '', /label holds an invisible or control character/);
});

// Invisible, look-alike and control characters: each one is refused inside a label, by the code reader, by export and by the predicate.
const INVISIBLE = [
  '\u2060', '\u00AD', '\u3164', '\u115F', '\u1160', '\uFFA0', '\u2800', '\u180E', '\u034F', '\u{E0041}', '\u{E0001}', '\u{E007F}', '\u{E0100}',
  '\u200B', '\u2061', '\uFEFF', '\u2028', '\u2029', '\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069',
  '\u0000', '\u0007', '\u007f', '\u0085', '\u009f', '\ud800', '\udc00',
  // format characters that are not default-ignorable (interlinear annotation, Egyptian hieroglyph format, prepended concatenation marks)
  '\uFFF9', '\uFFFA', '\uFFFB', '\u{13430}', '\u{1343F}', '\u0600', '\u06DD', '\u070F', '\u08E2', '\u{110BD}',
  // private-use, unassigned and noncharacter code points: no agreed glyph, so two of them can look the same
  '\uE000', '\u{F0000}', '\u{10FFFD}', '\u0378', '\uFDD0', '\uFFFF',
];
const hex = (s: string): string => Array.from(s, (c) => c.codePointAt(0)!.toString(16)).join(' ');

test('label: an invisible, look-alike or control character is refused in a code, at export and by the predicate', () => {
  for (const c of INVISIBLE) {
    const label = `Fort${c}Home`;
    refused(codeWith([raw({ label })]), /label holds an invisible or control character/);
    assert.match(shareProblem(structure({ label }), catalog) ?? '', /label holds an invisible or control character/, hex(c));
    assert.equal(exportCode([structure({ label })], catalog).ok, false, hex(c));
    assert.equal(labelProblem(label), 'invisible', hex(c));
  }
  // A label made only of a blank filler, or a filler beside text, is refused: it looks blank or like a space.
  for (const label of ['\u3164', '\u2800', '\u115F', '\u1160', '\uFFA0', 'Home\u3164', '\u2800Home', 'Ho\u3164me']) {
    refused(codeWith([raw({ label })]), /label/);
    assert.notEqual(labelProblem(label), null, hex(label));
  }
  // A label of permitted invisible characters only holds nothing visible.
  for (const label of ['\u200E', '\u200F', '\u061C', '\uFE0F', '\u200E\u200F']) {
    refused(codeWith([raw({ label })]), /label/);
    assert.notEqual(labelProblem(label), null, hex(label));
  }
  // A joiner that does not stand between two visible characters.
  for (const label of ['Home\u200D', '\u200DHome', 'Ho\u200D\u200Dme', 'Home \u200Dbase', 'Home\u200C base', '\u200C', 'Ho\u200C\u200Eme']) {
    refused(codeWith([raw({ label })]), /label holds an invisible or control character/);
    assert.equal(labelProblem(label), 'invisible', hex(label));
  }
});

test('label: a permitted invisible character never hides white space at either end, and a variation selector follows a visible character', () => {
  // White space at an end stays white space when a direction mark, joiner or variation selector stands beyond it.
  for (const label of ['Alpha \u200E', '\u200E Alpha', 'Alpha \u200F\u061C', '\u061C\u00A0Alpha', '\uFE0F Alpha', 'Alpha \uFE0F', 'Alpha\u3000\u200F', ' \u200E ']) {
    refused(codeWith([raw({ label })]), /label starts or ends with white space/);
    assert.match(shareProblem(structure({ label }), catalog) ?? '', /label starts or ends with white space/, hex(label));
    assert.equal(labelProblem(label), 'padded', hex(label));
  }
  // A variation selector at the start, after white space, a mark, a joiner or another selector selects nothing.
  for (const label of ['\uFE0FAlpha', 'Alpha \uFE0FBravo', 'Al\u200E\uFE0Fpha', '\u2764\uFE0F\uFE0F Forge', 'A\u200D\uFE0FB', '\uFE0E', 'A\uFE00\uFE01']) {
    refused(codeWith([raw({ label })]), /label holds an invisible or control character/);
    assert.equal(labelProblem(label), 'invisible', hex(label));
  }
  // Right after a visible character it is text: an emoji presentation, a keycap, a text-style selector.
  for (const label of ['A\uFE0F', '1\uFE0F\u20E3 Keycap', '\u2764\uFE0E Forge', '\u200EAlpha', 'Alpha\u200F']) {
    assert.equal(labelProblem(label), null, hex(label));
    assert.equal(accepted(codeWith([raw({ label })]))[0]!.label, label);
  }
});

test('label: a stored profile with a label the rule now refuses still loads; only Save and share refuse it', async () => {
  for (const label of ['Alpha \u200E', '\uFE0F Alpha', 'Fort\uFFF9Home', 'Fort\uE000Home']) {
    const p = npc({ label });
    assert.deepEqual(validateFacility(p, p.id), [], hex(label));
    assert.notEqual(labelProblem(label), null, hex(label));
    const store = await Store.open(new FakeStorage());
    await store.putFacility(p);
    assert.equal(store.listFacilities().find((f) => f.id === p.id)?.label, label, hex(label));
  }
});

// The rule's own sources hold no raw invisible, control or bidi character (Trojan Source): every one is written as a \u escape.
test('source: the label rule, the share code and their tests hold no raw invisible, control or bidi character', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const raw = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Co}\p{Cn}\u115F\u1160\u2800\u3164\uFFA0]|[^\P{Cc}\t\n\r]|[^\P{Zs} ]/u;
  for (const f of ['src/facilities/label.ts', 'src/facilities/share.ts', 'src/ui/facilities.ts', 'test/share.test.ts', 'test/facilities.test.ts']) {
    const lines = readFileSync(join(root, f), 'utf8').split('\n');
    const at = lines.findIndex((l) => raw.test(l));
    assert.equal(at, -1, `${f}:${at + 1} holds U+${hex(lines[at]?.match(raw)?.[0] ?? '')}`);
  }
  // The check itself catches a raw character of each kind.
  for (const c of ['\u202E', '\u2066', '\u200E', '\u061C', '\u200B', '\uFE0F', '\u00A0', '\u0007', '\u2028', '\u3164', '\uE000']) assert.ok(raw.test(`'a${c}b'`), hex(c));
  for (const c of [' ', '\t', '\n', '\r', '\u00E9', '\u20AC', '\u{1F680}']) assert.ok(!raw.test(`'a${c}b'`), hex(c));
});

test('label: emoji sequences, Persian ZWNJ, RTL marks, accented and CJK labels are shared as they are', () => {
  const good = [
    '\u{1F3F4}\u200D☠\uFE0F Fort', // pirate flag: black flag, ZWJ, skull and crossbones, VS16
    '❤\uFE0F\u200D\u{1F525} Forge', // heart on fire: an emoji with its variation selector, ZWJ, fire
    '\u{1F469}\u{1F3FD}\u200D\u{1F4BB} Lab', // woman technologist with a skin tone
    '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} Home', // family: two joiners
    'می\u200Cخانه', // Persian "mey-khaneh" with a ZWNJ
    'قلعه \u200F2', // Persian "fort" and an RLM before a digit
    'Fort \u200Eמבצר', // an LRM before Hebrew
    'قلعة\u061C 3', // Arabic letter mark
    'Forteresse Élysée', 'Zażółć gęślą', '要塞 ジタ', '한국 요새', '☠\uFE0F', '\u{1F3ED}',
  ];
  for (const label of good) {
    assert.equal(labelProblem(label), null, hex(label));
    const [p] = accepted(codeWith([raw({ label })]));
    assert.equal(p!.label, label);
    assert.equal(shareProblem(structure({ label }), catalog), null, hex(label));
    const out = exportCode([structure({ label })], catalog);
    if (!out.ok) assert.fail(out.error);
    assert.equal(accepted(out.value)[0]!.label, label);
  }
});

test('decode: an NPC station id is in 60000000-63999999', () => {
  const st = (stationId: number): Record<string, unknown> => ({ label: 'N', kind: 'npc', systemId: JITA, security: 'high', stationId, rigTypeIds: [] });
  for (const id of [60000000, 60003760, 60015260, 63999999]) accepted(codeWith([st(id)]));
  for (const id of [1, 59999999, 64000000, 1035000007946]) refused(codeWith([st(id)]), /stationId/);
});

test('decode and export: every refusal carries a reason code', () => {
  const reasonOf = (code: unknown): string | undefined => { const r = decodeCode(code, catalog); return r.ok ? 'ok' : r.reason; };
  assert.equal(reasonOf('hello'), 'not-facilities');
  assert.equal(reasonOf(`${SHARE_PREFIX}1:${'A'.repeat(SHARE_CODE_MAX)}`), 'too-long');
  assert.equal(reasonOf(`${SHARE_PREFIX}2:abcd`), 'other-version');
  assert.equal(reasonOf(codeWith(Array.from({ length: 51 }, () => raw()))), 'too-many');
  assert.equal(reasonOf(`${SHARE_PREFIX}1:abc=`), 'damaged');
  assert.equal(reasonOf(codeOf('{"profiles": []}')), 'damaged');
  assert.equal(reasonOf(codeWith([raw({ taxE4: -1 })])), 'bad-value');
  assert.equal(reasonOf(codeWith([raw({ systemId: 31000005, security: 'high' })])), 'bad-value');
  assert.equal(reasonOf(codeWith([raw({ systemId: 5 })])), 'unknown-system');
  assert.equal(reasonOf(codeWith([raw({ structureTypeId: ANSIBLEX, rigTypeIds: [] })])), 'unknown-structure');
  assert.equal(reasonOf(codeWith([raw({ rigTypeIds: [12345] })])), 'unknown-rig');
  assert.equal(reasonOf(codeWith([raw({ structureTypeId: FORTIZAR, rigTypeIds: [M_RIG] })])), 'unknown-rig');
  assert.equal(reasonOf(codeWith([{ label: 'N', kind: 'npc', systemId: JITA, security: 'high', stationId: 60003760, rigTypeIds: [M_RIG] }])), 'unknown-rig');
  const none = exportCode([], catalog);
  assert.equal(none.ok ? 'ok' : none.reason, 'none-chosen');
});

test('decode: non-finite numbers are refused', () => {
  for (const v of ['1e999', '-1e999', '1e400']) {
    refused(codeOf(`{"profiles":[${JSON.stringify(raw()).slice(0, -1)},"taxE4":${v}}]}`));
    refused(codeOf(`{"profiles":[${JSON.stringify(raw({ systemId: 0 })).replace('"systemId":0', `"systemId":${v}`)}]}`));
  }
});

test('decode: prototype keys are refused and never reach an object', () => {
  const proto = Object.prototype as Record<string, unknown>;
  for (const k of ['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString']) {
    const p = `${JSON.stringify(raw()).slice(0, -1)},"${k}":{"polluted":true}}`;
    refused(codeOf(`{"profiles":[${p}]}`));
    refused(codeOf(`{"profiles":[${JSON.stringify(raw()).slice(0, -1)},"activityTaxE4":{"${k}":5}}]}`));
    refused(codeOf(`{"${k}":{"polluted":true},"profiles":[${JSON.stringify(raw())}]}`));
  }
  assert.equal(proto.polluted, undefined);
  // An accepted profile has exactly the shareable keys, with plain prototypes.
  const [got] = accepted(codeWith([raw({ activityTaxE4: { '1': 5 } })]));
  assert.equal(Object.getPrototypeOf(got), Object.prototype);
  assert.equal(Object.getPrototypeOf(got!.activityTaxE4), Object.prototype);
  assert.deepEqual(Object.keys(got!.activityTaxE4!), ['1']);
});

test('decode: an accepted profile is a fresh copy, never the parsed object', () => {
  const [a] = accepted(codeWith([raw()]));
  const [b] = accepted(codeWith([raw()]));
  a!.rigTypeIds.push(1);
  assert.equal(b!.rigTypeIds.length, 1);
});

// ---- the label cut ----

test('D3: wormhole 31000005 is accepted with the security forced to null; with high or low it is refused', () => {
  const [wh] = accepted(codeWith([raw({ systemId: 31000005, security: 'null' })]));
  assert.equal(wh!.systemId, 31000005);
  assert.equal(wh!.security, 'null');
  refused(codeWith([raw({ systemId: 31000005, security: 'high' })]), /wormhole/i);
  refused(codeWith([raw({ systemId: 31000005, security: 'low' })]), /wormhole/i);
  accepted(codeWith([raw({ systemId: 31000000, security: 'null' })]));
  accepted(codeWith([raw({ systemId: 31999999, security: 'null' })]));
});

test('D3: a system id in neither SYSTEMS nor 31000000-31999999 is refused', () => {
  const known = new Set(SYSTEMS.map((s) => s[0]));
  assert.ok(known.has(JITA));
  for (const id of [1, 30999999, 30000000 - 1, 32000000, 31000000 - 1, 40000000]) {
    assert.equal(known.has(id), false, String(id));
    refused(codeWith([raw({ systemId: id, security: 'null' })]), /system/i);
  }
  const lowSec = SYSTEMS.find((s) => s[2] === 'low')!;
  accepted(codeWith([raw({ systemId: lowSec[0], security: 'low' })]));
});

test('D3: Astrahus 35832 with an M rig is accepted, Fortizar 35833 with an M rig is refused', () => {
  const [a] = accepted(codeWith([raw({ structureTypeId: ASTRAHUS, rigTypeIds: [M_RIG, M_RIG2] })]));
  assert.equal(a!.structureTypeId, ASTRAHUS);
  refused(codeWith([raw({ structureTypeId: FORTIZAR, rigTypeIds: [M_RIG] })]), /size/i);
  accepted(codeWith([raw({ structureTypeId: FORTIZAR, rigTypeIds: [L_RIG] })]));
  accepted(codeWith([raw({ structureTypeId: 47512, rigTypeIds: [] })]));
});

test('D3: type 35841 is refused; catalog hulls check their own rig size', () => {
  refused(codeWith([raw({ structureTypeId: ANSIBLEX, rigTypeIds: [] })]), /structure type/i);
  refused(codeWith([raw({ structureTypeId: 99999999, rigTypeIds: [] })]), /structure type/i);
  refused(codeWith([raw({ structureTypeId: AZBEL, rigTypeIds: [M_RIG] })]), /size/i);
  accepted(codeWith([raw({ structureTypeId: RAITARU, rigTypeIds: [M_RIG] })]));
});

test('D3: an unknown rig is refused, and an NPC station takes no rigs', () => {
  refused(codeWith([raw({ rigTypeIds: [12345] })]), /rig/i);
  refused(codeWith([raw({ rigTypeIds: [M_RIG, 99999999] })]), /rig/i);
  refused(codeWith([{ label: 'N', kind: 'npc', systemId: JITA, security: 'high', stationId: 60003760, rigTypeIds: [M_RIG] }]), /rig/i);
  // Without the engine's rig list every rig is unknown.
  const r = decodeCode(codeWith([raw()]), { structures: catalog.structures });
  assert.equal(r.ok, false);
});

// ---- import ----

test('import: a clashing label gets a suffix, also among the imported ones, within 100 characters', () => {
  const long = 'L'.repeat(100);
  const existing = [npc({ label: 'Home' }), npc({ label: 'Home (2)' }), npc({ label: long })];
  const incoming = [raw({ label: 'Home' }), raw({ label: 'Home' }), raw({ label: 'Other' }), raw({ label: 'Other' }), raw({ label: long })];
  const shares = accepted(codeWith(incoming));
  const r = planImport(shares, existing, newId);
  if (!r.ok) assert.fail(r.error);
  assert.deepEqual(r.value.map((p) => p.label), ['Home (3)', 'Home (4)', 'Other', 'Other (2)', `${'L'.repeat(96)} (2)`]);
  for (const p of r.value) assert.ok(p.label.length <= 100);
  for (const p of r.value) assert.deepEqual(validateFacility(p, p.id), []);
});

test('import: a suffix never splits a surrogate pair', () => {
  const label = `${'a'.repeat(95)}\u{1F680}xxx`; // 100 UTF-16 units, the rocket at 95-96
  assert.equal(label.length, 100);
  const r = planImport(accepted(codeWith([raw({ label })])), [npc({ label })], newId);
  if (!r.ok) assert.fail(r.error);
  assert.equal(r.value[0]!.label, `${'a'.repeat(95)} (2)`);
});

test('import: labels that differ only in permitted invisible characters clash and get a suffix', () => {
  const existing = [npc({ label: 'Home' }), npc({ label: '❤\uFE0F Forge' })];
  const incoming = [raw({ label: 'Ho\u200Dme' }), raw({ label: 'Home\u200E' }), raw({ label: '❤ Forge' }), raw({ label: 'Ho\u200Cme' }), raw({ label: '\u200FHome' })];
  const r = planImport(accepted(codeWith(incoming)), existing, newId);
  if (!r.ok) assert.fail(r.error);
  assert.deepEqual(r.value.map((p) => hex(p.label)), ['Ho\u200Dme (2)', 'Home\u200E (3)', '❤ Forge (2)', 'Ho\u200Cme (4)', '\u200FHome (5)'].map(hex));
  for (const p of r.value) assert.equal(labelProblem(p.label), null, hex(p.label));
  assert.equal(labelKey('Ho\u200Dme\u200E\uFE0F'), 'Home');
});

test('import: labels that render the same clash: runs of white space, NBSP, composed and decomposed letters; the label keeps its own form', () => {
  const existing = [npc({ label: 'Alpha Bravo' }), npc({ label: 'Caf\u00E9' }), npc({ label: 'Re\u0301sume\u0301' })];
  const incoming = ['Alpha  Bravo', 'Alpha\u00A0Bravo', 'Alpha\u2003\u3000Bravo', 'Alpha \u200E Bravo', 'Cafe\u0301', 'R\u00E9sum\u00E9', 'Alpha Charlie'];
  const r = planImport(accepted(codeWith(incoming.map((label) => raw({ label })))), existing, newId);
  if (!r.ok) assert.fail(r.error);
  const want = ['Alpha  Bravo (2)', 'Alpha\u00A0Bravo (3)', 'Alpha\u2003\u3000Bravo (4)', 'Alpha \u200E Bravo (5)', 'Cafe\u0301 (2)', 'R\u00E9sum\u00E9 (2)', 'Alpha Charlie'];
  assert.deepEqual(r.value.map((p) => hex(p.label)), want.map(hex));
  for (const p of r.value) assert.equal(labelProblem(p.label), null, hex(p.label));
  assert.equal(labelKey('Alpha\u00A0\u00A0Bravo'), 'Alpha Bravo');
  assert.equal(labelKey('Cafe\u0301'), 'Caf\u00E9');
  assert.equal(labelKey('Ho\u200Dme\u200E\uFE0F'), 'Home');
});

test('import: a stored label the rule now refuses still clashes with the label it looks like', () => {
  const existing = [npc({ label: 'Alpha ' }), npc({ label: 'Old\u200BYard' }), npc({ label: 'Bravo\t\tCharlie' }), npc({ label: 'Del\u0007ta' })];
  const incoming = ['Alpha', 'OldYard', 'Bravo Charlie', 'Delta'];
  const r = planImport(accepted(codeWith(incoming.map((label) => raw({ label })))), existing, newId);
  if (!r.ok) assert.fail(r.error);
  assert.deepEqual(r.value.map((p) => p.label), ['Alpha (2)', 'OldYard (2)', 'Bravo Charlie (2)', 'Delta (2)']);
});

test('import: a suffix never leaves only direction marks before it', () => {
  const label = `${'\u200E'.repeat(96)}abcd`; // 100 UTF-16 units: the cut to 96 keeps marks only
  assert.equal(label.length, 100);
  assert.equal(labelProblem(label), null);
  const r = planImport(accepted(codeWith([raw({ label })])), [npc({ label: 'abcd' })], newId);
  if (!r.ok) assert.fail(r.error);
  assert.equal(r.value[0]!.label, 'abcd (2)');
  assert.equal(labelProblem(r.value[0]!.label), null);
});

test('import: a suffix cut never leaves a joiner without a character after it', () => {
  const label = `${'a'.repeat(95)}\u200Dbbbb`; // 100 UTF-16 units, the joiner at 95: the cut to 96 ends on it
  assert.equal(label.length, 100);
  assert.equal(labelProblem(label), null);
  const r = planImport(accepted(codeWith([raw({ label })])), [npc({ label })], newId);
  if (!r.ok) assert.fail(r.error);
  assert.equal(r.value[0]!.label, `${'a'.repeat(95)} (2)`);
  assert.equal(labelProblem(r.value[0]!.label), null);
});

test('import: new ids never overwrite an existing profile', async () => {
  const storage = new FakeStorage();
  const store = await Store.open(storage);
  const mine = structure({ label: 'Mine' });
  await store.putFacility(mine);
  const out = exportCode([mine], catalog);
  if (!out.ok) assert.fail(out.error);
  const r = await importCode(out.value, { store, catalog, newId });
  if (!r.ok) assert.fail(r.error);
  const all = store.listFacilities();
  assert.equal(all.length, 2);
  assert.deepEqual(store.getFacility(mine.id), mine);
  assert.equal(all.find((p) => p.id !== mine.id)!.label, 'Mine (2)');
  // An id source that repeats an existing id is refused before any write.
  const before = storage.writes().length;
  const clash = await importCode(out.value, { store, catalog, newId: () => mine.id });
  assert.equal(clash.ok, false);
  const twice = await importCode(codeWith([raw(), raw()]), { store, catalog, newId: (() => { const id = newId(); return () => id; })() });
  assert.equal(twice.ok, false);
  const notUuid = await importCode(out.value, { store, catalog, newId: () => 'nope' });
  assert.equal(notUuid.ok, false);
  assert.equal(storage.writes().length, before);
});

test('import: a bad code writes nothing and gives one error', async () => {
  const storage = new FakeStorage();
  const store = await Store.open(storage);
  const before = storage.writes().length;
  for (const code of [
    'hello', `${SHARE_PREFIX}2:e30`, `${SHARE_PREFIX}1:${'A'.repeat(SHARE_CODE_MAX)}`,
    codeWith([raw(), raw({ taxE4: -5 })]), codeWith([raw(), raw({ rigTypeIds: [12345] })]),
    codeWith(Array.from({ length: 51 }, () => raw())),
  ]) {
    const r = await importCode(code, { store, catalog, newId });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(typeof r.error, 'string');
  }
  assert.equal(storage.writes().length, before);
  assert.equal(store.listFacilities().length, 0);
});

test('import: a write that fails halfway removes the profiles already written', async () => {
  const storage = new FakeStorage();
  const real = await Store.open(storage);
  await real.putFacility(npc({ label: 'Kept' }));
  let puts = 0;
  const store: ShareStore = {
    listFacilities: () => real.listFacilities(),
    putFacility: (f) => (++puts === 3 ? Promise.reject(new Error('disk full')) : real.putFacility(f)),
    deleteFacility: (id) => real.deleteFacility(id),
  };
  const r = await importCode(codeWith([raw({ label: 'A' }), raw({ label: 'B' }), raw({ label: 'C' }), raw({ label: 'D' })]), { store, catalog, newId });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /nothing was imported/i);
  assert.deepEqual(real.listFacilities().map((p) => p.label), ['Kept']);
  assert.equal(puts, 3);
});

test('import: a rollback that cannot remove a profile says so', async () => {
  const real = await Store.open(new FakeStorage());
  let puts = 0;
  const store: ShareStore = {
    listFacilities: () => real.listFacilities(),
    putFacility: (f) => (++puts === 2 ? Promise.reject(new Error('disk full')) : real.putFacility(f)),
    deleteFacility: () => Promise.reject(new Error('locked')),
  };
  const r = await importCode(codeWith([raw({ label: 'A' }), raw({ label: 'B' })]), { store, catalog, newId });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /1 imported profile could not be removed/i);
});

test('import: a write that fails with a cause that says nothing to a player reads as a plain sentence', async () => {
  const real = await Store.open(new FakeStorage());
  const store: ShareStore = { listFacilities: () => real.listFacilities(), putFacility: async () => { throw new Error('write 8841207 failed'); }, deleteFacility: (id) => real.deleteFacility(id) };
  const r = await importCode(codeWith([raw({ label: 'A' })]), { store, catalog, newId });
  assert.equal(r.ok ? 'ok' : r.error, 'Import failed: EVE-Cyno could not store a profile. Nothing was imported.');
});

test('import: a write that stores the profile and then fails is rolled back too', async () => {
  const real = await Store.open(new FakeStorage());
  await real.putFacility(npc({ label: 'Kept' }));
  let puts = 0;
  const store: ShareStore = {
    listFacilities: () => real.listFacilities(),
    // the third write lands, then reports a failure (a lost answer): its id is fresh, so the rollback removes it as well
    putFacility: async (f) => { await real.putFacility(f); if (++puts === 3) throw new Error('timeout'); },
    deleteFacility: (id) => real.deleteFacility(id),
  };
  const r = await importCode(codeWith([raw({ label: 'A' }), raw({ label: 'B' }), raw({ label: 'C' })]), { store, catalog, newId });
  assert.equal(r.ok ? 'ok' : `${r.reason} ${r.error}`, 'write-failed Import failed: timeout. Nothing was imported.');
  assert.deepEqual(real.listFacilities().map((p) => p.label), ['Kept']);
});

test('import: the rollback deletes the failed id; a refused delete of a never-saved profile asks no one to delete it by hand', async () => {
  const real = await Store.open(new FakeStorage());
  const deleted: string[] = [];
  const plan = planImport(accepted(codeWith([raw({ label: 'A' }), raw({ label: 'B' })])), [], newId);
  if (!plan.ok) assert.fail(plan.error);
  const [a, b] = plan.value;
  const store: ShareStore = {
    listFacilities: () => real.listFacilities(),
    putFacility: (f) => (f.id === b!.id ? Promise.reject(new Error('disk full')) : real.putFacility(f)),
    deleteFacility: (id) => { deleted.push(id); return id === b!.id ? Promise.reject(new Error('locked')) : real.deleteFacility(id); },
  };
  const r = await writeImport(plan.value, store);
  assert.equal(r.ok ? 'ok' : `${r.reason} ${r.error}`, 'write-failed Import failed: disk full. Nothing was imported.');
  assert.deepEqual(deleted, [b!.id, a!.id]);
  assert.equal(real.listFacilities().length, 0);
  // A delete of the failed id against a real store that never held it is harmless.
  const plain: ShareStore = {
    listFacilities: () => real.listFacilities(),
    putFacility: (f) => (f.id === b!.id ? Promise.reject(new Error('disk full')) : real.putFacility(f)),
    deleteFacility: (id) => real.deleteFacility(id),
  };
  const again = await writeImport(plan.value, plain);
  assert.equal(again.ok ? 'ok' : again.error, 'Import failed: disk full. Nothing was imported.');
  assert.equal(real.listFacilities().length, 0);
});

test('import: a failed write that did land and cannot be deleted is counted for deletion by hand', async () => {
  const real = await Store.open(new FakeStorage());
  const store: ShareStore = {
    listFacilities: () => real.listFacilities(),
    putFacility: async (f) => { await real.putFacility(f); throw new Error('timeout'); },
    deleteFacility: () => Promise.reject(new Error('locked')),
  };
  const r = await importCode(codeWith([raw({ label: 'A' })]), { store, catalog, newId });
  assert.equal(r.ok ? 'ok' : `${r.reason} ${r.error}`, 'write-left Import failed: timeout. 1 imported profile could not be removed; delete it by hand.');
});

test('import: decodeCode never throws on hostile input', () => {
  const inputs: unknown[] = [undefined, {}, [], Symbol('x'), 1n, `${SHARE_PREFIX}1:${'_'.repeat(4000)}`, `${SHARE_PREFIX}1:${b64url('\u0000')}`];
  for (const v of inputs) assert.doesNotThrow(() => decodeCode(v, catalog));
});
