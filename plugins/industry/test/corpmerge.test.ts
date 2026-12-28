// The corporation structures merge: pure, so every test hands in stored profiles and read rows and
// checks the puts and the report. Asserts compare strings, numbers and plain data, never a DOM node. The catalog is the engine's real
// answer (test/fixtures/facilityterms/native.ndjson, line catalog-rigs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeStructures } from '../src/facilities/corpmerge.js';
import type { CorpMergeBatch } from '../src/facilities/corpmerge.js';
import type { CorpFitting, CorpStructureRow } from '../src/facilities/corp.js';
import { decodeCode, exportCode, standInLabel } from '../src/facilities/share.js';
import type { Catalog, FacilityProfile } from '../src/facilities/model.js';
import { validateFacility } from '../src/store/validate.js';
import { createUuid7 } from '../src/store/uuid7.js';
import { nativeLines, parseAnswer } from './fakes/engine.js';

const catalog = nativeLines().map(parseAnswer).find((a) => a.id === 'catalog-rigs')!.result as Catalog;
const rigsOf = (size: number): number[] => (catalog.rigs ?? []).filter((r) => r.size === size).map((r) => r.typeId);
const M_RIG = rigsOf(2)[0]!;
const M_RIG2 = rigsOf(2)[1]!;
const L_RIG = rigsOf(3)[0]!;
const newId = createUuid7();
const o = { catalog, newId };

const RAITARU = 35825; // catalog, M
const AZBEL = 35826; // catalog, L
const JITA = 30000142;
const AMARR = 30002187;
const SID = 1035000007946;
const SID2 = 1035000007947;
const MANUFACTURING = 35878;
const INVENTION = 35886;
const NOW = '2026-12-08T12:00:00Z';
const BEFORE = '2026-12-01T12:00:00Z';
const NAME = 'Corp Raitaru of Secrets';

/** listedServices defaults to the entries the other two counts account for (an offline entry is in neither; pass it explicitly). */
function row(over: Partial<CorpStructureRow> = {}): CorpStructureRow {
  const services = over.services ?? [MANUFACTURING];
  const unknownServices = over.unknownServices ?? 0;
  return {
    structureId: SID, structureTypeId: RAITARU, systemId: JITA, security: 'high', name: NAME, services, unknownServices,
    listedServices: services.length + unknownServices, ...over,
  };
}
const fit = (over: Partial<CorpFitting> = {}): CorpFitting => ({ rigTypeIds: [M_RIG], services: [MANUFACTURING], slotRows: 2, ...over });
const read = (rows: CorpStructureRow[], fits: Record<number, CorpFitting> = { [SID]: fit() }): CorpMergeBatch =>
  ({ rows, fittings: new Map(Object.entries(fits).map(([k, v]) => [Number(k), v])) });

/** A profile a corporation import wrote before (every ESI field 'esi'). */
function stored(over: Partial<FacilityProfile> = {}): FacilityProfile {
  return {
    id: newId(), label: NAME, kind: 'structure', systemId: JITA, security: 'high', structureTypeId: RAITARU, structureId: SID,
    rigTypeIds: [M_RIG], services: [MANUFACTURING], prefilledAt: BEFORE,
    source: { label: 'esi', structureId: 'esi', structureTypeId: 'esi', systemId: 'esi', security: 'sde', rigTypeIds: 'esi', services: 'esi' },
    ...over,
  };
}

/** The keys a put may have when the store had nothing: what an authenticated answer is allowed to leave behind. */
const NEW_KEYS = ['id', 'label', 'kind', 'structureId', 'structureTypeId', 'systemId', 'security', 'rigTypeIds', 'services', 'source', 'prefilledAt'];

test('new structure becomes a profile with the name label (esi) and esi fields', () => {
  const { puts, report } = mergeStructures([], [read([row()])], NOW, o);
  assert.deepEqual(report, { added: 1, updated: 0, unchanged: 0, skipped: 0 });
  assert.equal(puts.length, 1);
  const p = puts[0]!;
  assert.deepEqual(validateFacility(p, p.id), []);
  assert.equal(p.label, NAME);
  assert.equal(p.kind, 'structure');
  assert.equal(p.structureId, SID);
  assert.equal(p.structureTypeId, RAITARU);
  assert.equal(p.systemId, JITA);
  assert.equal(p.security, 'high');
  assert.deepEqual(p.rigTypeIds, [M_RIG]);
  assert.deepEqual(p.services, [MANUFACTURING]);
  assert.equal(p.prefilledAt, NOW);
  assert.deepEqual(p.source, {
    label: 'esi', structureId: 'esi', structureTypeId: 'esi', systemId: 'esi', security: 'sde', rigTypeIds: 'esi', services: 'esi',
  });
});

test('the security of the read row is written as given, source sde', () => {
  const { puts } = mergeStructures([], [read([row({ systemId: 31000005, security: 'null' })])], NOW, o);
  assert.equal(puts[0]!.security, 'null');
  assert.equal(puts[0]!.source.security, 'sde');
});

test('a name labelProblem refuses gives the label type in system, with no source; same for name null', () => {
  for (const name of [' padded ', 'tab\there', 'hidden​space', null]) {
    const { puts, report } = mergeStructures([], [read([row({ name })])], NOW, o);
    assert.equal(report.added, 1, String(name));
    const p = puts[0]!;
    assert.equal(p.label, 'Raitaru in Jita', String(name));
    assert.equal(p.label, standInLabel(p, catalog));
    assert.equal(p.source.label, undefined, String(name));
  }
});

test('a re-import updates the label only while its source is esi', () => {
  const esi = stored({ label: 'Old name' });
  const user = stored({ label: 'My Raitaru', source: { ...stored().source, label: 'user' } });
  const bare = stored({ label: 'Legacy label' });
  delete bare.source.label;
  const { puts, report } = mergeStructures([esi, user, bare], [read([row({ name: 'New name' })])], NOW, o);
  const byId = new Map(puts.map((p) => [p.id, p]));
  assert.equal(byId.get(esi.id)!.label, 'New name');
  assert.equal(byId.get(esi.id)!.source.label, 'esi');
  assert.equal(byId.has(user.id), false, 'nothing else changed, so the user label profile is not put');
  assert.equal(byId.has(bare.id), false);
  assert.deepEqual(report, { added: 0, updated: 1, unchanged: 2, skipped: 0 });
  // An esi label whose new name is refused takes the stand-in; a user label stays even then.
  const again = mergeStructures([esi, user], [read([row({ name: ' bad ', systemId: AMARR })])], NOW, o);
  const m = new Map(again.puts.map((p) => [p.id, p]));
  assert.equal(m.get(esi.id)!.label, 'Raitaru in Amarr');
  assert.equal(m.get(esi.id)!.source.label, undefined);
  assert.equal(m.get(user.id)!.label, 'My Raitaru');
  assert.equal(m.get(user.id)!.source.label, 'user');
});

test('two new structures with one ESI name get distinct labels, the way a share import names them', () => {
  const { puts, report } = mergeStructures([], [read([row(), row({ structureId: SID2 })], { [SID]: fit(), [SID2]: fit() })], NOW, o);
  assert.deepEqual(report, { added: 2, updated: 0, unchanged: 0, skipped: 0 });
  assert.deepEqual(puts.map((p) => [p.structureId, p.label, p.source.label]), [[SID, NAME, 'esi'], [SID2, `${NAME} (2)`, 'esi']]);
  // A stored label that looks the same (another profile, any source) takes the name too; a long name is cut to fit its suffix.
  const mine = stored({ id: newId(), label: ` ${NAME}`, structureId: 1035000007999, source: { label: 'user' } });
  const long = 'L'.repeat(100);
  const r = mergeStructures([mine], [read([row(), row({ structureId: SID2, name: long }), row({ structureId: 1035000007948, name: long })], {})], NOW, o);
  assert.deepEqual(r.puts.map((p) => p.label), [`${NAME} (2)`, long, `${'L'.repeat(96)} (2)`]);
  for (const p of r.puts) assert.deepEqual(validateFacility(p, p.id), []);
  // Over several batches (corporations) as well.
  const two = mergeStructures([], [read([row()]), read([row({ structureId: SID2 })], { [SID2]: fit() })], NOW, o);
  assert.deepEqual(two.puts.map((p) => p.label), [NAME, `${NAME} (2)`]);
});

test('a re-import keeps a suffixed esi label: it matches by structure ID and never renames', () => {
  const batch = read([row(), row({ structureId: SID2 })], { [SID]: fit(), [SID2]: fit() });
  const first = mergeStructures([], [batch], NOW, o).puts;
  for (const order of [batch, read([row({ structureId: SID2 }), row()], { [SID]: fit(), [SID2]: fit() })]) {
    const again = mergeStructures(first, [order], NOW, o);
    assert.deepEqual(again.report, { added: 0, updated: 0, unchanged: 2, skipped: 0 });
    assert.deepEqual(again.puts, []);
  }
  // Only the first structure is read again: the second keeps its label, and the first keeps the plain name.
  assert.deepEqual(mergeStructures(first, [read([row({ structureId: SID2 })], { [SID2]: fit() })], NOW, o).puts, []);
  // A renamed structure takes its new name, suffixed when another profile holds it; the old suffix goes.
  const renamed = mergeStructures(first, [read([row({ structureId: SID2, name: 'Zz New' })], { [SID2]: fit() })], NOW, o).puts;
  assert.deepEqual(renamed.map((p) => [p.structureId, p.label]), [[SID2, 'Zz New']]);
  const clash = mergeStructures(first, [read([row({ name: 'Zz Taken' })]), read([row({ structureId: SID2, name: 'Zz Taken' })], { [SID2]: fit() })], NOW, o).puts;
  assert.deepEqual(clash.map((p) => [p.structureId, p.label]), [[SID, 'Zz Taken'], [SID2, 'Zz Taken (2)']]);
  // A stored esi label that is not a suffix form of the name is a rename: "(3)" for a name whose free form is "(2)" stays, since it is one.
  const three = first.map((p) => (p.structureId === SID2 ? { ...p, label: `${NAME} (3)` } : p));
  assert.deepEqual(mergeStructures(three, [batch], NOW, o).puts, []);
  // Two stored esi labels that are both the plain name (an import before suffixes) are kept as they are: no churn.
  const twins = first.map((p) => ({ ...p, label: NAME }));
  assert.deepEqual(mergeStructures(twins, [batch], NOW, o).puts, []);
  // A name that only looks like the profile's own label (labelKey: the same text with other spacing) is no clash with itself.
  const spaced = first.map((p) => (p.structureId === SID2 ? { ...p, label: 'Zz  Two' } : p));
  const two = mergeStructures(spaced, [read([row({ structureId: SID2, name: 'Zz Two' })], { [SID2]: fit() })], NOW, o).puts;
  assert.deepEqual(two.map((p) => [p.structureId, p.label]), [[SID2, 'Zz Two']]);
});

test('a later import replaces an unsourced stand-in label, never a user label or another unsourced text', () => {
  const first = mergeStructures([], [read([row({ name: null })])], NOW, o).puts[0]!;
  assert.equal(first.label, 'Raitaru in Jita');
  const named = mergeStructures([first], [read([row({ name: 'New name' })])], NOW, o).puts[0]!;
  assert.equal(named.label, 'New name');
  assert.equal(named.source.label, 'esi');
  // still no name, another system: the stand-in follows the structure and stays unsourced
  const moved = mergeStructures([first], [read([row({ name: null, systemId: AMARR })])], NOW, o).puts[0]!;
  assert.equal(moved.label, 'Raitaru in Amarr');
  assert.equal(moved.source.label, undefined);
  const user = { ...first, source: { ...first.source, label: 'user' as const } };
  const other = { ...first, label: 'Raitaru in Perimeter' };
  for (const p of [user, other]) {
    const { puts } = mergeStructures([p], [read([row({ name: 'New name', systemId: AMARR })])], NOW, o);
    assert.equal(puts[0]!.label, p.label);
    assert.equal(puts[0]!.source.label, p.source.label);
  }
});

test('a re-import keeps user fields (user label, user rigs)', () => {
  const p = stored({
    label: 'Mine', rigTypeIds: [M_RIG2], services: [INVENTION], taxE4: 150, rigOverlap: 'sum',
    source: { ...stored().source, label: 'user', rigTypeIds: 'user', services: 'esi', taxE4: 'user', rigOverlap: 'user' },
  });
  const { puts, report } = mergeStructures([p], [read([row()])], NOW, o);
  assert.equal(report.updated, 1);
  const q = puts[0]!;
  assert.equal(q.id, p.id);
  assert.equal(q.label, 'Mine');
  assert.deepEqual(q.rigTypeIds, [M_RIG2]);
  assert.equal(q.source.rigTypeIds, 'user');
  assert.equal(q.taxE4, 150);
  assert.equal(q.rigOverlap, 'sum');
  assert.deepEqual(q.services, [MANUFACTURING], 'the esi services are updated');
});

test('esi fields are updated', () => {
  const p = stored({ structureTypeId: AZBEL, systemId: AMARR, rigTypeIds: [L_RIG], services: [INVENTION] });
  const { puts, report } = mergeStructures([p], [read([row()])], NOW, o);
  assert.deepEqual(report, { added: 0, updated: 1, unchanged: 0, skipped: 0 });
  const q = puts[0]!;
  assert.equal(q.structureTypeId, RAITARU);
  assert.equal(q.systemId, JITA);
  assert.equal(q.security, 'high');
  assert.deepEqual(q.rigTypeIds, [M_RIG]);
  assert.deepEqual(q.services, [MANUFACTURING]);
  assert.equal(q.prefilledAt, NOW);
  assert.deepEqual(validateFacility(q, q.id), []);
});

test('only fields whose source is not user are written', () => {
  const p = stored({
    structureTypeId: AZBEL, systemId: AMARR, security: 'low', rigTypeIds: [L_RIG], services: [INVENTION],
    source: { label: 'esi', structureId: 'esi', structureTypeId: 'user', systemId: 'user', security: 'user', rigTypeIds: 'user', services: 'user' },
  });
  const { puts } = mergeStructures([p], [read([row({ name: 'Renamed' })])], NOW, o);
  const q = puts[0]!;
  assert.equal(q.label, 'Renamed');
  assert.equal(q.structureTypeId, AZBEL);
  assert.equal(q.systemId, AMARR);
  assert.equal(q.security, 'low');
  assert.deepEqual(q.rigTypeIds, [L_RIG]);
  assert.deepEqual(q.services, [INVENTION]);
  for (const f of ['structureTypeId', 'systemId', 'security', 'rigTypeIds', 'services'] as const) assert.equal(q.source[f], 'user', f);
});

test('the security class follows only the system it belongs to: a user system keeps its class', () => {
  const p = stored({ systemId: AMARR, security: 'low', source: { ...stored().source, systemId: 'user', security: 'sde' } });
  const { puts } = mergeStructures([p], [read([row({ name: 'Renamed', systemId: JITA, security: 'high' })])], NOW, o);
  assert.equal(puts[0]!.systemId, AMARR);
  assert.equal(puts[0]!.security, 'low');
});

test('never deletes', () => {
  const other = stored({ structureId: SID2, label: 'Other' });
  const npc: FacilityProfile = { id: newId(), label: 'Jita 4-4', kind: 'npc', systemId: JITA, security: 'high', stationId: 60003760, rigTypeIds: [], source: {} };
  const mine = stored({ label: 'Old' });
  const out = mergeStructures([other, npc, mine], [read([row()])], NOW, o);
  assert.deepEqual(Object.keys(out).sort(), ['outcomes', 'puts', 'report']);
  assert.deepEqual(out.puts.map((p) => p.id), [mine.id], 'only the matched profile is written, under its own id');
  assert.deepEqual(out.report, { added: 0, updated: 1, unchanged: 0, skipped: 0 });
  const none = mergeStructures([other, npc, mine], [], NOW, o);
  assert.deepEqual(none.puts, []);
  assert.deepEqual(none.report, { added: 0, updated: 0, unchanged: 0, skipped: 0 });
});

test('two profiles with one structureId are both updated, in store order', () => {
  const a = stored({ label: 'A', source: { ...stored().source, label: 'user' }, services: [INVENTION] });
  const between = stored({ structureId: SID2, label: 'Between' });
  const b = stored({ label: 'B', source: { ...stored().source, label: 'user' }, services: [INVENTION] });
  const { puts, report } = mergeStructures([a, between, b], [read([row()])], NOW, o);
  assert.deepEqual(puts.map((p) => p.id), [a.id, b.id]);
  assert.deepEqual(puts.map((p) => p.label), ['A', 'B']);
  for (const p of puts) assert.deepEqual(p.services, [MANUFACTURING]);
  assert.deepEqual(report, { added: 0, updated: 2, unchanged: 0, skipped: 0 });
});

test('a validateFacility refusal is skipped and counted', () => {
  const bad = stored({ label: 'Old', taxE4: 20_000 });
  const good = stored({ label: 'Old' });
  const r1 = mergeStructures([bad, good], [read([row()])], NOW, o);
  assert.deepEqual(r1.puts.map((p) => p.id), [good.id]);
  assert.deepEqual(r1.report, { added: 0, updated: 1, unchanged: 0, skipped: 1 });
  // A new profile with a bad id, or an id the store already holds, is refused too: it would overwrite another profile.
  for (const id of ['not-a-uuid', good.id]) {
    const r2 = mergeStructures([good], [read([row({ structureId: SID2 })], { [SID2]: fit() })], NOW, { catalog, newId: () => id });
    assert.deepEqual(r2.puts, [], id);
    assert.deepEqual(r2.report, { added: 0, updated: 0, unchanged: 0, skipped: 1 }, id);
  }
  // An id this merge already gave a new profile is not free either.
  const once = newId();
  const r4 = mergeStructures([], [read([row(), row({ structureId: SID2 })])], NOW, { catalog, newId: () => once });
  assert.deepEqual(r4.puts.map((p) => [p.id, p.structureId]), [[once, SID]]);
  assert.deepEqual(r4.report, { added: 1, updated: 0, unchanged: 0, skipped: 1 });
  // A bad clock refuses every write.
  const r3 = mergeStructures([], [read([row()])], 'yesterday', o);
  assert.deepEqual(r3.report, { added: 0, updated: 0, unchanged: 0, skipped: 1 });
});

test('outcomes: each structure says what became of it; a write wins over a skip, a skip over unchanged', () => {
  const bad = stored({ label: 'Old', taxE4: 20_000 });
  const of = (existing: FacilityProfile[], rows = [row()]): [number, string][] => [...mergeStructures(existing, [read(rows)], NOW, o).outcomes];
  assert.deepEqual(of([]), [[SID, 'added']]);
  assert.deepEqual(of([stored({ label: 'Old' })]), [[SID, 'updated']]);
  const same = mergeStructures([], [read([row()])], NOW, o).puts[0]!;
  assert.deepEqual(of([same]), [[SID, 'unchanged']]);
  assert.deepEqual(of([bad]), [[SID, 'skipped']]);
  assert.deepEqual(of([bad, stored({ label: 'Old' })]), [[SID, 'updated']]);
  assert.deepEqual(of([stored({ label: 'Old' }), bad]), [[SID, 'updated']]);
  assert.deepEqual(of([bad, same]), [[SID, 'skipped']]);
  assert.deepEqual(of([same, bad]), [[SID, 'skipped']]);
  assert.deepEqual([...mergeStructures([], [read([row()])], 'yesterday', o).outcomes], [[SID, 'skipped']]);
  assert.deepEqual([...mergeStructures([], [read([row()])], NOW, { catalog, newId: () => 'not-a-uuid' }).outcomes], [[SID, 'skipped']]);
});

test('rigs absent after the partial guard keep the stored rigs and services from fittings', () => {
  const p = stored({ systemId: AMARR, rigTypeIds: [M_RIG2], services: [INVENTION] });
  const partial: CorpMergeBatch = { rows: [row()], fittings: 'partial' };
  const { puts } = mergeStructures([p], [partial], NOW, o);
  const q = puts[0]!;
  assert.equal(q.systemId, JITA, 'the structure fields are still written');
  assert.deepEqual(q.rigTypeIds, [M_RIG2]);
  assert.deepEqual(q.services, [INVENTION], 'the structure list does not stand in under the partial guard');
  // A new profile under the partial guard has no rigs and no services, and claims no source for them.
  const fresh = mergeStructures([], [partial], NOW, o).puts[0]!;
  assert.deepEqual(fresh.rigTypeIds, []);
  assert.equal('services' in fresh, false);
  assert.equal(fresh.source.rigTypeIds, undefined);
  assert.equal(fresh.source.services, undefined);
});

test('a re-import with no change counts as unchanged and puts nothing', () => {
  const first = mergeStructures([], [read([row()])], BEFORE, o);
  const second = mergeStructures(first.puts, [read([row()])], NOW, o);
  assert.deepEqual(second.puts, []);
  assert.deepEqual(second.report, { added: 0, updated: 0, unchanged: 1, skipped: 0 });
});

test('a share code of a merged profile without the structure ID does not carry the ESI structure name', () => {
  const p = mergeStructures([], [read([row()])], NOW, o).puts[0]!;
  assert.equal(p.source.label, 'esi');
  const code = exportCode([p], catalog, { omitStructureId: true });
  assert.ok(code.ok);
  const back = decodeCode(code.value, catalog);
  assert.ok(back.ok);
  assert.equal(back.value[0]!.label, 'Raitaru in Jita');
  assert.equal(JSON.stringify(back.value).includes(NAME), false);
  assert.equal(JSON.stringify(back.value).includes(String(SID)), false);
});

test('rigs are written only when each one fits the hull size', () => {
  // An L rig on a Raitaru (M): the rig write is refused, the stored rigs stay; a new profile gets none.
  const p = stored({ systemId: AMARR, rigTypeIds: [M_RIG2] });
  const big = read([row()], { [SID]: fit({ rigTypeIds: [L_RIG] }) });
  const q = mergeStructures([p], [big], NOW, o).puts[0]!;
  assert.equal(q.systemId, JITA);
  assert.deepEqual(q.rigTypeIds, [M_RIG2]);
  const fresh = mergeStructures([], [big], NOW, o).puts[0]!;
  assert.deepEqual(fresh.rigTypeIds, []);
  assert.equal(fresh.source.rigTypeIds, undefined);
  // The hull is the profile's own: a user Azbel (L) refuses M rigs read for the structure.
  const azbel = stored({ structureTypeId: AZBEL, rigTypeIds: [L_RIG], source: { ...stored().source, structureTypeId: 'user' } });
  const r = mergeStructures([azbel], [read([row({ name: 'Renamed' })])], NOW, o).puts[0]!;
  assert.deepEqual(r.rigTypeIds, [L_RIG]);
  // A rig the catalog does not know is refused the same way.
  const unknown = mergeStructures([], [read([row()], { [SID]: fit({ rigTypeIds: [999_999_999] }) })], NOW, o).puts[0]!;
  assert.deepEqual(unknown.rigTypeIds, []);
});

test('without the assets, services come from the structure list, and an empty mapped list erases nothing', () => {
  const p = stored({ rigTypeIds: [M_RIG2], services: [INVENTION] });
  const denied = (r: CorpStructureRow): CorpMergeBatch => ({ rows: [r], fittings: 'denied' });
  const listed = mergeStructures([p], [denied(row())], NOW, o).puts[0]!;
  assert.deepEqual(listed.services, [MANUFACTURING]);
  assert.deepEqual(listed.rigTypeIds, [M_RIG2], 'rigs were not read');
  // No service name maps to a type id: the stored services stay.
  const unmapped = mergeStructures([p], [denied(row({ services: [], unknownServices: 2 }))], NOW, o);
  assert.deepEqual(unmapped.puts, []);
  assert.equal(unmapped.report.unchanged, 1);
  // A new profile then has no services at all.
  const fresh = mergeStructures([], [denied(row({ services: [], unknownServices: 2 }))], NOW, o).puts[0]!;
  assert.equal('services' in fresh, false);
  assert.deepEqual(fresh.rigTypeIds, []);
});

test('the fittings win over the structure list when they were read', () => {
  const q = mergeStructures([], [read([row({ services: [INVENTION] })], { [SID]: fit({ services: [MANUFACTURING] }) })], NOW, o).puts[0]!;
  assert.deepEqual(q.services, [MANUFACTURING]);
});

test('slotRows 0 while the structure lists online services: the fittings were not read, stored rigs and services stay', () => {
  const p = stored({ rigTypeIds: [M_RIG2], services: [INVENTION] });
  const zero = fit({ rigTypeIds: [], services: [], slotRows: 0 });
  const q = mergeStructures([p], [read([row()], { [SID]: zero })], NOW, o).puts[0]!;
  assert.deepEqual(q.rigTypeIds, [M_RIG2]);
  assert.deepEqual(q.services, [MANUFACTURING], 'the structure list stands in, as when the assets were not read');
  // Only unknown online services listed: still not read, and nothing maps, so nothing changes.
  const u = mergeStructures([p], [read([row({ services: [], unknownServices: 1 })], { [SID]: zero })], NOW, o);
  assert.deepEqual(u.puts, []);
  // A structure the fittings map does not hold is not read either.
  const missing = mergeStructures([p], [read([row()], {})], NOW, o).puts[0]!;
  assert.deepEqual(missing.rigTypeIds, [M_RIG2]);
  // slotRows 0 and no service listed: nothing is fitted, so the stored esi rigs and services are cleared.
  const empty = mergeStructures([p], [read([row({ services: [], listedServices: 0 })], { [SID]: zero })], NOW, o).puts[0]!;
  assert.deepEqual(empty.rigTypeIds, []);
  assert.deepEqual(empty.services, []);
});

test('slotRows 0 while every listed service is offline: the fittings were not read, stored rigs and services stay', () => {
  const p = stored({ rigTypeIds: [M_RIG2], services: [INVENTION] });
  const zero = fit({ rigTypeIds: [], services: [], slotRows: 0 });
  const offline = row({ services: [], unknownServices: 0, listedServices: 2 });
  const { puts, report } = mergeStructures([p], [read([offline], { [SID]: zero })], NOW, o);
  assert.deepEqual(puts, []);
  assert.deepEqual(report, { added: 0, updated: 0, unchanged: 1, skipped: 0 });
});

test('an older prefill whose security source is esi becomes sde on a corporation import, and counts as updated', () => {
  const p = stored({ source: { ...stored().source, security: 'esi' } });
  const { puts, report } = mergeStructures([p], [read([row()])], NOW, o);
  assert.deepEqual(report, { added: 0, updated: 1, unchanged: 0, skipped: 0 });
  assert.equal(puts[0]!.security, 'high');
  assert.equal(puts[0]!.source.security, 'sde');
});

test('a put holds nothing of an authenticated answer but ids and the name', () => {
  const noisy = {
    ...row(), state: 'shield_vulnerable', fuel_expires: '2026-12-31T00:00:00Z', state_timer_end: '2026-12-09T00:00:00Z',
    reinforce_hour: 18, roles: ['Station_Manager'], profile_id: 7, corporation_id: 98000001,
  } as unknown as CorpStructureRow;
  const noisyFit = { ...fit(), online: true, fuel: 100, slotRows: 2 } as unknown as CorpFitting;
  const p = mergeStructures([], [read([noisy], { [SID]: noisyFit })], NOW, o).puts[0]!;
  for (const k of Object.keys(p)) assert.ok(NEW_KEYS.includes(k), `unexpected key ${k}`);
  for (const k of Object.keys(p.source)) assert.ok(NEW_KEYS.includes(k), `unexpected source key ${k}`);
  assert.equal(JSON.stringify(p).includes('shield'), false);
  assert.equal(JSON.stringify(p).includes('2026-12-31'), false);
  // An update adds no key the stored profile or that rule does not have.
  const s = stored({ label: 'Old' });
  const q = mergeStructures([s], [read([noisy], { [SID]: noisyFit })], NOW, o).puts[0]!;
  for (const k of Object.keys(q)) assert.ok(NEW_KEYS.includes(k) || k in s, `unexpected key ${k}`);
});

test('one structure listed twice is merged once', () => {
  const { puts, report } = mergeStructures([], [read([row(), row({ name: 'Second' })]), read([row({ name: 'Third' })])], NOW, o);
  assert.deepEqual(puts.map((p) => p.label), [NAME]);
  assert.deepEqual(report, { added: 1, updated: 0, unchanged: 0, skipped: 0 });
});

test('the inputs are not changed', () => {
  const s = stored({ label: 'Old', systemId: AMARR });
  const before = JSON.stringify(s);
  const r = row();
  const rb = JSON.stringify(r);
  mergeStructures([s], [read([r])], NOW, o);
  assert.equal(JSON.stringify(s), before);
  assert.equal(JSON.stringify(r), rb);
});
