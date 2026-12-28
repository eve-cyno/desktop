// Identity and dedupe (src/logic/identity.ts).
// Already pinned by other suites: originState(draft, origin | null): 'linked' | 'gone' | 'none'; editAsDraft({row, body}, now): {row, body: Draft}.
// Pinned here:
//   originInfo(draft, origin | null): string | null      t('fm.lb.25') when originState is 'gone', else null
//   alsoInBadge(row, counts: Map<designKey, count>): Badge | null     counts come from store.designCounts and include the row itself; N = count - 1; null when N < 1
//   detectConflicts(rows: LibraryRow[]): Array<{ ownerKey: string; name: string; ids: string[] }>
//       kind 'fit' rows only; the same ownerKey and name with at least two different designKeys; ids in input order; other rows of the same name and design are not a conflict
//   needsBaseChanged(draft: Draft, origin: Origin | null, current: { hash: string } | null): boolean
//       base hash = draft.derivedFrom?.baseHash ?? origin?.baseHash; none -> false; current null (source gone) -> true; else base !== current.hash
//   resolveBaseChanged(choice: 'useTheirs' | 'keepMine' | 'keepBoth', ctx: { draft: { row; body: Draft }; origin: Origin | null; source: { row; body: FitBody }; now: string; newId: () => string })
//       -> { entries: Array<{ row: LibraryRow; body: Draft }>; origins: Origin[] }      entries[0] is always the user's draft (same id); keepBoth adds the copy as entries[1]
//   needsRehash(row, hashVersion: number): boolean
//   rehash(entries: Array<{ row; body }>, engine: Pick<EngineClient, 'hash'>, origins?: Origin[]) -> Promise<{ entries; origins: Origin[]; hashes: Map<oldHash, newHash> }>
//       new hash, hashVersion and designKey per entry (designKey as in model.ts); drafts' derivedFrom.baseHash and origins' baseHash follow the hash map when their base was rehashed in the same batch
//   originFor(row: LibraryRow, draftId: string): Origin       the origins row for a draft made from an in-game fit row (baseHash = the row's hash)
// model.ts `designKey()` already exists and is tested here against the fake engine.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Draft, FitBody, LibraryRow, Origin } from '../src/logic/model.js';
import { designKey } from '../src/logic/model.js';
import type { EngineFit } from '../src/engine/types.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { t } from '../src/logic/strings.js';
import { alsoInBadge, detectConflicts, editAsDraft, needsBaseChanged, needsRehash, originFor, originInfo, originState, rehash, resolveBaseChanged, findEsiSource } from '../src/logic/identity.js';
import { body as mkBody, esiEntry, leaksCharacter, row as mkRow, CHAR_A } from './storefixtures.js';

const engine = createFakeEngine();
const parseOne = async (text: string): Promise<EngineFit> => (await engine.parse(text)).fits[0]!.fit;
const RIFTER = ['[Rifter, X]', 'Gyrostabilizer II', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S'];

describe('hash versus designKey (plan 3.3)', () => {
  test('module state changes the hash but not the design key of a text fit', async () => {
    const a = await parseOne(RIFTER.join('\n'));
    const b = await parseOne(RIFTER.join('\n').replace('1MN Afterburner II', '1MN Afterburner II /OFFLINE'));
    assert.notEqual((await engine.hash(a)).hash, (await engine.hash(b)).hash);
    assert.equal((await engine.hash(a)).designKey, (await engine.hash(b)).designKey);
    const src = { provenance: { source: 'paste' as const } };
    assert.equal(await designKey(src, a, engine), await designKey(src, b, engine));
  });
  test('implants change the hash but not the design key (the game fit has none)', async () => {
    const a = await parseOne(RIFTER.join('\n'));
    const b = await parseOne([...RIFTER, '', 'Low-grade Snake Alpha'].join('\n'));
    assert.equal(b.implants.length, 1, 'fixture sanity: the implant line was read');
    assert.notEqual((await engine.hash(a)).hash, (await engine.hash(b)).hash);
    const src = { provenance: { source: 'file' as const } };
    assert.equal(await designKey(src, a, engine), await designKey(src, b, engine));
  });
  test('a different module changes both', async () => {
    const a = await parseOne(RIFTER.join('\n'));
    const b = await parseOne(RIFTER.join('\n').replace('1MN Afterburner II', '5MN Microwarpdrive II'));
    assert.notEqual((await engine.hash(a)).hash, (await engine.hash(b)).hash);
    assert.notEqual((await engine.hash(a)).designKey, (await engine.hash(b)).designKey);
  });
  test('an in-game row keys by the hash of the mapped fit, and equals the design key of the same fit as text', async () => {
    const text = await parseOne(RIFTER.join('\n').replace('1MN Afterburner II', '1MN Afterburner II /OFFLINE'));
    const game = await engine.toEsi(text, 'X', '');
    const mapped = (await engine.fromEsi({ fitting_id: 1, name: 'X', description: '', ship_type_id: (game.body as { ship_type_id: number }).ship_type_id, items: (game.body as { items: [] }).items })).fit;
    const esiKey = await designKey({ provenance: { source: 'esi' } }, mapped, engine);
    assert.equal(esiKey, (await engine.hash(mapped)).hash);
    assert.equal(esiKey, await designKey({ provenance: { source: 'paste' } }, text, engine), 'Also in N finds the game copy of a pasted fit');
  });
  test('community fits use HashESI like text fits', async () => {
    const f = await parseOne(RIFTER.join('\n'));
    assert.equal(await designKey({ provenance: { source: 'dataapi' } }, f, engine), (await engine.hash(f)).designKey);
  });
});

describe('Also in N (9.3)', () => {
  const r = mkRow({ id: 'a', hash: 'h1', designKey: 'd1', provenance: { source: 'local', ref: { kind: 'local', id: 'a' } } });
  test('N is the count of the design minus the row itself, with the badge text of 18.0', () => {
    const b = alsoInBadge(r, new Map([['d1', 3]]))!;
    assert.equal(b.kind, 'alsoIn');
    assert.equal(b.text, t('fm.bd.alsoIn', { n: 2 }));
    assert.ok(b.text.length <= 18);
  });
  test('no badge for a design that exists once or is unknown', () => {
    assert.equal(alsoInBadge(r, new Map([['d1', 1]])), null);
    assert.equal(alsoInBadge(r, new Map()), null);
  });
});

describe('conflicts: same name and owner, different content (9.3)', () => {
  const mk = (id: string, name: string, design: string, o: Partial<LibraryRow> = {}) =>
    mkRow({ id, name, hash: `h-${id}`, designKey: design, provenance: { source: 'local', ref: { kind: 'local', id } }, ...o });
  test('both kept, one group naming both ids so Compare can be offered', () => {
    const rows = [mk('a', 'Brawler', 'd1'), mk('b', 'Brawler', 'd2'), mk('c', 'Other', 'd3')];
    assert.deepEqual(detectConflicts(rows), [{ ownerKey: 'local', name: 'Brawler', ids: ['a', 'b'] }]);
  });
  test('same name and same design is a duplicate (Also in N), not a conflict', () => {
    assert.deepEqual(detectConflicts([mk('a', 'Brawler', 'd1'), mk('b', 'Brawler', 'd1')]), []);
  });
  test('the same name under two owners is not a conflict', () => {
    assert.deepEqual(detectConflicts([mk('a', 'Brawler', 'd1'), mk('b', 'Brawler', 'd2', { ownerKey: 'char:90000001' })]), []);
  });
  test('two in-game fits of one character with one name and different content are a conflict', () => {
    const rows = [mk('a', 'PvP', 'd1', { ownerKey: 'char:7', root: 'characters' }), mk('b', 'PvP', 'd2', { ownerKey: 'char:7', root: 'characters' })];
    assert.equal(detectConflicts(rows).length, 1);
  });
  test('drafts are not part of the rule', () => {
    assert.deepEqual(detectConflicts([mk('a', 'Brawler', 'd1'), mk('b', 'Brawler', 'd2', { kind: 'draft' })]), []);
  });
});

// ---- Base changed ---------------------------------------------------------------------------------------------------------------------

const f1: EngineFit = { hullTypeId: 587, modules: [{ group: 'low', index: 0, typeId: 1, state: 'online' }], drones: [], cargo: [], implants: [] };
const f2: EngineFit = { hullTypeId: 587, modules: [{ group: 'low', index: 0, typeId: 2, state: 'online' }], drones: [], cargo: [], implants: [] };
const FILE_REF = { kind: 'file' as const, collectionId: 'c1', block: 2 };
function fileWorld() {
  const source = { row: mkRow({ id: 'src', name: 'Doctrine fit', hash: 'h-new', designKey: 'd-new', root: 'corporation', ownerKey: 'coll:c1', provenance: { source: 'file', ref: FILE_REF, doctrine: 'D', role: 'DPS', author: 'Fixture Author' } }),
    body: mkBody('src', 'Doctrine fit', f2, { description: 'new description' }) as FitBody };
  const oldRow = mkRow({ id: 'src', name: 'Doctrine fit', hash: 'h-old', designKey: 'd-old', provenance: source.row.provenance });
  const draftBody: Draft = { ...mkBody('dr', 'My tweak', f1), derivedFrom: { ref: FILE_REF, baseHash: 'h-old' }, reason: 'edit', baseChanged: true };
  const draftRow = mkRow({ id: 'dr', name: 'My tweak', hash: 'h-mine', designKey: 'd-mine', kind: 'draft', provenance: source.row.provenance,
    badges: [{ kind: 'draft', text: t('fm.bd.draft') }, { kind: 'baseChanged', text: t('fm.bd.baseChanged') }] });
  return { source, oldRow, draft: { row: draftRow, body: draftBody } };
}
const ctx = (w: ReturnType<typeof fileWorld>, extra: Partial<Parameters<typeof resolveBaseChanged>[1]> = {}) => {
  let n = 0;
  return { draft: w.draft, origin: null, source: w.source, now: '2026-11-04T13:00:00.000Z', newId: () => `new-${++n}`, ...extra };
};

describe('Base changed: detection', () => {
  const w = fileWorld();
  test('a file or community base is compared through derivedFrom', () => {
    assert.equal(needsBaseChanged(w.draft.body, null, { hash: 'h-new' }), true);
    assert.equal(needsBaseChanged(w.draft.body, null, { hash: 'h-old' }), false);
  });
  test('a source that is gone counts as changed', () => {
    assert.equal(needsBaseChanged(w.draft.body, null, null), true);
  });
  test('an in-game base is compared through the origins row', () => {
    const d: Draft = { ...w.draft.body, derivedFrom: null };
    const origin: Origin = { id: 'dr', characterId: CHAR_A.id, fittingId: 5, baseHash: 'h-old' };
    assert.equal(needsBaseChanged(d, origin, { hash: 'h-new' }), true);
    assert.equal(needsBaseChanged(d, origin, { hash: 'h-old' }), false);
  });
  test('a draft with no base at all never shows Base changed', () => {
    assert.equal(needsBaseChanged({ ...w.draft.body, derivedFrom: null }, null, { hash: 'x' }), false);
    assert.equal(needsBaseChanged({ ...w.draft.body, derivedFrom: null }, null, null), false);
  });
});

describe('Base changed: Use theirs / Keep mine / Keep both (9.3)', () => {
  test('Use theirs replaces the body with the source and takes its hash as the new base', () => {
    const w = fileWorld(); const { entries, origins } = resolveBaseChanged('useTheirs', ctx(w));
    assert.equal(entries.length, 1); assert.deepEqual(origins, []);
    const e = entries[0]!;
    assert.equal(e.row.id, 'dr'); assert.equal(e.row.kind, 'draft');
    assert.deepEqual(e.body.fit, f2); assert.equal(e.body.description, 'new description');
    assert.equal(e.row.hash, 'h-new'); assert.equal(e.row.designKey, 'd-new');
    assert.deepEqual(e.body.derivedFrom, { ref: FILE_REF, baseHash: 'h-new' });
    assert.equal(e.body.baseChanged, false);
    assert.ok(!e.row.badges.some((b) => b.kind === 'baseChanged')); assert.ok(e.row.badges.some((b) => b.kind === 'draft'));
    assert.equal(e.row.updatedAt, '2026-11-04T13:00:00.000Z');
  });
  test('Keep mine keeps the user\'s fit and moves the base to the new hash', () => {
    const w = fileWorld(); const { entries } = resolveBaseChanged('keepMine', ctx(w));
    assert.equal(entries.length, 1);
    const e = entries[0]!;
    assert.deepEqual(e.body.fit, f1); assert.equal(e.row.hash, 'h-mine'); assert.equal(e.row.name, 'My tweak');
    assert.deepEqual(e.body.derivedFrom, { ref: FILE_REF, baseHash: 'h-new' });
    assert.equal(e.body.baseChanged, false);
    assert.ok(!e.row.badges.some((b) => b.kind === 'baseChanged'));
    assert.equal(needsBaseChanged(e.body, null, { hash: 'h-new' }), false, 'the banner does not come back');
  });
  test('Keep both keeps the draft as with Keep mine and adds a copy of the source as a second draft', () => {
    const w = fileWorld(); const { entries } = resolveBaseChanged('keepBoth', ctx(w));
    assert.equal(entries.length, 2);
    const [mine, copy] = entries as [typeof entries[0], typeof entries[0]];
    assert.equal(mine.row.id, 'dr'); assert.deepEqual(mine.body.fit, f1); assert.equal(mine.body.baseChanged, false);
    assert.equal(copy.row.id, 'new-1'); assert.equal(copy.body.id, 'new-1'); assert.equal(copy.row.kind, 'draft');
    assert.deepEqual(copy.body.fit, f2); assert.equal(copy.body.name, 'Doctrine fit');
    assert.deepEqual(copy.body.derivedFrom, { ref: FILE_REF, baseHash: 'h-new' });
    assert.equal(copy.body.reason, 'edit'); assert.equal(copy.body.baseChanged, false);
    assert.equal(copy.row.provenance.author, 'Fixture Author', 'attribution travels with the copy');
    assert.ok(copy.row.badges.some((b) => b.kind === 'draft'));
  });
  test('the inputs are not mutated', () => {
    const w = fileWorld(); const before = JSON.stringify(w);
    resolveBaseChanged('useTheirs', ctx(w)); resolveBaseChanged('keepBoth', ctx(w));
    assert.equal(JSON.stringify(w), before);
  });
  test('an in-game base moves through the origins row, and no character data enters a draft row', () => {
    const w = fileWorld();
    const src = esiEntry(CHAR_A.id, 202, { hash: 'h-new', designKey: 'd-new' });
    const draft = { row: w.draft.row, body: { ...w.draft.body, derivedFrom: null } as Draft };
    const origin: Origin = { id: 'dr', characterId: CHAR_A.id, fittingId: 101, baseHash: 'h-old' };
    const mine = resolveBaseChanged('keepMine', { draft, origin, source: { row: src.row, body: src.body as FitBody }, now: 'n', newId: () => 'c1' });
    assert.deepEqual(mine.origins, [{ id: 'dr', characterId: CHAR_A.id, fittingId: 202, baseHash: 'h-new' }], 'ids change on every in-game edit, so the link follows the new id');
    assert.equal(mine.entries[0]!.body.derivedFrom, null);
    const both = resolveBaseChanged('keepBoth', { draft, origin, source: { row: src.row, body: src.body as FitBody }, now: 'n', newId: () => 'c1' });
    assert.deepEqual(both.origins.map((o) => o.id).sort(), ['c1', 'dr']);
    assert.deepEqual(both.origins.find((o) => o.id === 'c1'), { id: 'c1', characterId: CHAR_A.id, fittingId: 202, baseHash: 'h-new' });
    assert.deepEqual(leaksCharacter(both.entries), [], 'the NULL-owner draft rows hold no character id or name');
  });
});

describe('LB-25: the origins row is gone', () => {
  const d = (over: Partial<Draft>): Draft => ({ ...mkBody('d', 'D', f1), derivedFrom: null, reason: 'edit', baseChanged: false, ...over });
  const origin: Origin = { id: 'd', characterId: CHAR_A.id, fittingId: 1, baseHash: 'h' };
  test('originState', () => {
    assert.equal(originState(d({}), origin), 'linked');
    assert.equal(originState(d({}), null), 'gone');
    assert.equal(originState(d({ reason: 'new' }), null), 'none');
    assert.equal(originState(d({ derivedFrom: { ref: FILE_REF, baseHash: 'h' } }), null), 'none', 'a file base is not an in-game base');
  });
  test('originInfo is the LB-25 info line, only for a gone origin, and the row shows no badge', () => {
    assert.equal(originInfo(d({}), null), t('fm.lb.25'));
    assert.equal(originInfo(d({}), origin), null);
    assert.equal(originInfo(d({ reason: 'new' }), null), null);
  });
});

describe('editAsDraft and originFor (provenance is whole, character data stays in origins)', () => {
  test('an in-game row becomes a draft with no esi ref, no character id, derivedFrom null; originFor builds the link', () => {
    const e = esiEntry(CHAR_A.id, 101);
    const d = editAsDraft({ row: e.row, body: e.body as FitBody }, '2026-11-04T11:00:00.000Z');
    assert.equal(d.row.kind, 'draft'); assert.equal((d.body as Draft).derivedFrom, null);
    assert.notEqual(d.row.id, e.row.id);
    assert.deepEqual(leaksCharacter([d.row, d.body]), []);
    assert.notEqual(d.row.provenance.ref.kind, 'esi');
    assert.deepEqual(originFor(e.row, d.row.id), { id: d.row.id, characterId: CHAR_A.id, fittingId: 101, baseHash: e.row.hash });
  });
  test('the copy of the body is deep: editing the draft never touches the source', () => {
    const e = esiEntry(CHAR_A.id, 101); const before = JSON.stringify(e);
    const d = editAsDraft({ row: e.row, body: e.body as FitBody }, 'n');
    d.body.fit.modules.push({ group: 'high', index: 0, typeId: 9, state: 'online' }); d.body.comments.push('x');
    assert.equal(JSON.stringify(e), before);
  });
});

describe('rehash on a hashVersion change', () => {
  const v2: Pick<typeof engine, 'hash'> = {
    hash: async (f) => { const h = await engine.hash(f); return { hash: `v2:${h.hash}`, hashVersion: 2, designKey: `v2e:${h.designKey}` }; },
  };
  async function world() {
    const fit = await parseOne(RIFTER.join('\n'));
    const text = mkRow({ id: 't', hash: 'old-t', designKey: 'old-dt', hashVersion: 1, provenance: { source: 'file', ref: FILE_REF } });
    const game = mkRow({ id: 'g', hash: 'old-g', designKey: 'old-dg', hashVersion: 1, root: 'characters', ownerKey: 'char:1', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId: 1 } } });
    const draft = mkRow({ id: 'd', hash: 'old-d', designKey: 'old-dd', hashVersion: 1, kind: 'draft', provenance: { source: 'file', ref: FILE_REF } });
    const draftBody: Draft = { ...mkBody('d', 'D', fit), derivedFrom: { ref: FILE_REF, baseHash: 'old-t' }, reason: 'edit', baseChanged: false };
    return { fit, entries: [{ row: text, body: mkBody('t', 'T', fit) }, { row: game, body: mkBody('g', 'G', fit) }, { row: draft, body: draftBody }] };
  }
  test('needsRehash compares the row\'s version with the engine\'s', () => {
    assert.equal(needsRehash(mkRow({ id: 'x', hash: 'h', hashVersion: 1, provenance: { source: 'local', ref: { kind: 'local', id: 'x' } } }), 2), true);
    assert.equal(needsRehash(mkRow({ id: 'x', hash: 'h', hashVersion: 2, provenance: { source: 'local', ref: { kind: 'local', id: 'x' } } }), 2), false);
  });
  test('every entry gets the new hash, version and design key; bodies and ids stay', async () => {
    const w = await world(); const out = await rehash(w.entries, v2);
    const [t1, g, d] = out.entries;
    assert.equal(t1!.row.hash, `v2:${(await engine.hash(w.fit)).hash}`); assert.equal(t1!.row.hashVersion, 2);
    assert.equal(t1!.row.designKey, `v2e:${(await engine.hash(w.fit)).designKey}`, 'text row: HashESI');
    assert.equal(g!.row.designKey, `v2:${(await engine.hash(w.fit)).hash}`, 'in-game row: hash of the mapped fit');
    assert.deepEqual(out.entries.map((e) => e.row.id), ['t', 'g', 'd']);
    assert.deepEqual(out.entries.map((e) => e.body.fit), w.entries.map((e) => e.body.fit));
    assert.equal(out.hashes.get('old-t'), t1!.row.hash);
    assert.equal(d!.row.hashVersion, 2);
  });
  test('a draft\'s base hash and the origins follow the rehashed source, so no draft shows Base changed because of a rule change', async () => {
    const w = await world();
    const origins: Origin[] = [{ id: 'dx', characterId: 1, fittingId: 1, baseHash: 'old-g' }];
    const out = await rehash(w.entries, v2, origins);
    assert.equal(((out.entries[2]!.body as Draft).derivedFrom!).baseHash, out.entries[0]!.row.hash);
    assert.deepEqual(out.origins, [{ id: 'dx', characterId: 1, fittingId: 1, baseHash: out.entries[1]!.row.hash }]);
  });
  test('L3 review #10: the paste ref of a pasted row and of a draft\'s derivedFrom follows the new hash, so a second paste still links', async () => {
    const fit = await parseOne(RIFTER.join('\n'));
    const pasted = mkRow({ id: 'p', hash: 'old-p', designKey: 'old-dp', hashVersion: 1, provenance: { source: 'paste', ref: { kind: 'paste', hash: 'old-p' } } });
    const other = mkRow({ id: 'q', hash: 'old-q', designKey: 'old-dq', hashVersion: 1, provenance: { source: 'paste', ref: { kind: 'paste', hash: 'old-unrelated' } } });
    const draftBody: Draft = { ...mkBody('d', 'D', fit), derivedFrom: { ref: { kind: 'paste', hash: 'old-p' }, baseHash: 'old-p' }, reason: 'edit', baseChanged: false };
    const draft = mkRow({ id: 'd', hash: 'old-d', hashVersion: 1, kind: 'draft', provenance: { source: 'local', ref: { kind: 'local', id: 'd' } } });
    const out = await rehash([{ row: pasted, body: mkBody('p', 'P', fit) }, { row: other, body: mkBody('q', 'Q', fit) }, { row: draft, body: draftBody }], v2);
    const [p, q, d] = out.entries;
    assert.deepEqual(p!.row.provenance.ref, { kind: 'paste', hash: p!.row.hash }, 'ref.hash = the row hash again (the unique key (hash, source ref))');
    assert.notEqual(p!.row.hash, 'old-p');
    assert.deepEqual(q!.row.provenance.ref, { kind: 'paste', hash: 'old-unrelated' }, 'a ref that is not its own hash stays');
    assert.deepEqual((d!.body as Draft).derivedFrom, { ref: { kind: 'paste', hash: p!.row.hash }, baseHash: p!.row.hash });
    assert.deepEqual(pasted.provenance.ref, { kind: 'paste', hash: 'old-p' }, 'inputs are not mutated');
  });
  test('after a rehash nothing needs one, and the inputs are not mutated', async () => {
    const w = await world(); const before = JSON.stringify(w.entries);
    const out = await rehash(w.entries, v2);
    assert.equal(JSON.stringify(w.entries), before);
    assert.ok(out.entries.every((e) => !needsRehash(e.row, 2)));
  });
});

describe('Round 2 D3: findEsiSource never guesses between in-game fits', () => {
  const game = (id: string, fittingId: number, over: Partial<LibraryRow> = {}): LibraryRow =>
    mkRow({ id, hash: `h-${id}`, name: 'Brawler', hullTypeId: 587, root: 'characters', ownerKey: 'char:1', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId } }, ...over });
  const origin = { id: 'd', characterId: 1, fittingId: 99, baseHash: 'old' };
  test('the id, then the content, still win', () => {
    const rows = [game('a', 1), game('b', 2)];
    assert.equal(findEsiSource(rows, { ...origin, fittingId: 2 }, { name: 'x', hullTypeId: 1 })?.id, 'b');
    assert.equal(findEsiSource(rows, { ...origin, baseHash: 'h-a' }, { name: 'x', hullTypeId: 1 })?.id, 'a');
  });
  test('the name finds the one fit of that name and hull', () => {
    assert.equal(findEsiSource([game('a', 1), game('b', 2, { name: 'Other' })], origin, { name: 'Brawler', hullTypeId: 587 })?.id, 'a');
  });
  test('two in-game fits of the same name and hull: missing, not the first', () => {
    assert.equal(findEsiSource([game('a', 1), game('b', 2)], origin, { name: 'Brawler', hullTypeId: 587 }), null);
  });
  test('the source is gone and another fit of another hull has the name: missing', () => {
    assert.equal(findEsiSource([game('a', 1, { hullTypeId: 588 })], origin, { name: 'Brawler', hullTypeId: 587 }), null);
  });
  test('two fits with the same content are not told apart by guessing either', () => {
    assert.equal(findEsiSource([game('a', 1, { hash: 'same' }), game('b', 2, { hash: 'same' })], { ...origin, baseHash: 'same' }, { name: 'zzz', hullTypeId: 1 }), null);
  });
});

describe('Round 2 D4: rehash goes on past a row the engine refuses', () => {
  test('the other rows are rehashed, the count of failures is reported', async () => {
    const fit = await parseOne(RIFTER.join('\n'));
    const bad = { ...fit, hullTypeId: 424242 };
    const eng: Pick<typeof engine, 'hash'> = {
      hash: async (f) => { if (f.hullTypeId === 424242) throw Object.assign(new Error('bad'), { code: 'bad_params' }); const h = await engine.hash(f); return { hash: `v2:${h.hash}`, hashVersion: 2, designKey: `v2e:${h.designKey}` }; },
    };
    const a = mkRow({ id: 'a', hash: 'old-a', designKey: 'k', hashVersion: 1, provenance: { source: 'local', ref: { kind: 'local', id: 'a' } } });
    const b = mkRow({ id: 'b', hash: 'old-b', designKey: 'k', hashVersion: 1, provenance: { source: 'local', ref: { kind: 'local', id: 'b' } } });
    const c = mkRow({ id: 'c', hash: 'old-c', designKey: 'k', hashVersion: 1, provenance: { source: 'local', ref: { kind: 'local', id: 'c' } } });
    const out = await rehash([{ row: a, body: mkBody('a', 'A', fit) }, { row: b, body: mkBody('b', 'B', bad) }, { row: c, body: mkBody('c', 'C', fit) }], eng);
    assert.deepEqual(out.entries.map((e) => e.row.id), ['a', 'c']);
    assert.ok(out.entries.every((e) => e.row.hashVersion === 2));
    assert.equal(out.failed, 1);
  });
});
