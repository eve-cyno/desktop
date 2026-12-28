// The custom set store (host-store table `implant_sets`, schema v3; stand-in object store of the same name) and its logic (src/logic/implantsets.ts).
// A row holds type ids and the set's name; no owner, no character, no clone, no location. Contract on both backends, limits, migration v2 to v3, backup v3, restore of a v2 backup.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DbNamespace } from '@eve-cyno/plugin-api';
import { MAX_NAME, MAX_SETS, buildSet, createImplantSets, implantsOf, normalizeSlots, restoreSets, sanitizeSet, type ImplantSet } from '../src/logic/implantsets.js';
import { buildBackup, parseBackupIndex, restoreEntries } from '../src/logic/backup.js';
import { MIGRATIONS, OWNED_TABLES, SCHEMA_VERSION } from '../src/store/schema.js';
import { createHostStore } from '../src/store/hoststore.js';
import { createIdbStore } from '../src/store/idb.js';
import type { LibraryStore } from '../src/store/types.js';
import { backends, probe } from './harness.js';
import { createFakeHostStore } from './fakehoststore.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { fakeFiles, localEntry, stubEngine } from './storefixtures.js';

const T0 = '2026-11-10T10:00:00.000Z';
const slotsOf = (...ids: number[]): Record<string, number> => Object.fromEntries(ids.map((t, i) => [String(i + 1), t]));
const api = (s: LibraryStore, now = (() => { let n = 0; return () => new Date(Date.parse(T0) + (n++) * 1000).toISOString(); })()) => createImplantSets({ store: s.implantSets, now });
const tableOf = async (s: LibraryStore) => (await probe(s).tables()).implant_sets ?? [];

describe('validation', () => {
  const meta = { id: 'a', createdAt: T0, updatedAt: T0 };
  const build = (d: Parameters<typeof buildSet>[0], others: ImplantSet[] = []) => buildSet(d, others, meta, { isNew: true });
  test('a valid draft becomes a row with exactly the six known keys, slots sorted, the name trimmed', () => {
    const r = build({ name: '  Pod set  ', slots: { 3: 30, 1: 10, 10: 100 } });
    assert.deepEqual(r, { ok: true, set: { v: 1, id: 'a', name: 'Pod set', slots: { '1': 10, '3': 30, '10': 100 }, createdAt: T0, updatedAt: T0 } });
    assert.deepEqual(Object.keys((r as { set: ImplantSet }).set).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
  });
  test('pairs work like a map; extra keys on the draft are ignored', () => {
    const r = build({ name: 'x', slots: [[2, 20], [1, 10]], characterId: 9001, location_id: 5 } as never);
    assert.deepEqual(r.ok && r.set.slots, { '1': 10, '2': 20 });
    assert.deepEqual(Object.keys(r.ok ? r.set : {}).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
  });
  test('the name is required, at most 50 characters, unique (case does not matter)', () => {
    for (const name of ['', '   ', '\n\t', undefined, 5]) assert.deepEqual(build({ name: name as never, slots: { '1': 5 } }), { ok: false, error: 'nameRequired' }, String(name));
    assert.equal(build({ name: 'n'.repeat(MAX_NAME), slots: { '1': 5 } }).ok, true);
    assert.deepEqual(build({ name: 'n'.repeat(MAX_NAME + 1), slots: { '1': 5 } }), { ok: false, error: 'nameTooLong' });
    assert.equal(build({ name: '😀'.repeat(MAX_NAME), slots: { '1': 5 } }).ok, true, 'characters, not UTF-16 units');
    const other: ImplantSet = { v: 1, id: 'b', name: 'Pod Set', slots: { '1': 5 }, createdAt: T0, updatedAt: T0 };
    assert.deepEqual(build({ name: 'pod set ', slots: { '1': 5 } }, [other]), { ok: false, error: 'nameTaken' });
    assert.equal(build({ name: 'Pod set 2', slots: { '1': 5 } }, [other]).ok, true);
  });
  test('tab, line feed and carriage return in a name become spaces; other controls are removed', () => {
    const r = build({ name: 'a\u0000b\nc\u0085d', slots: { '1': 5 } });
    assert.equal(r.ok && r.set.name, 'ab cd');
  });
  test('names: NFC (composed and decomposed Cafe are one name), zero-width and bidi characters removed, case folded without locale', () => {
    const composed = 'Caf\u00e9'; const decomposed = 'Cafe\u0301';
    const first = build({ name: composed, slots: { '1': 5 } });
    assert.ok(first.ok);
    assert.equal(first.ok && first.set.name, composed, 'stored composed');
    assert.equal(build({ name: decomposed, slots: { '1': 5 } }, [(first as { set: ImplantSet }).set]).ok, false, 'decomposed is the same name');
    assert.deepEqual(build({ name: decomposed.toUpperCase(), slots: { '1': 5 } }, [(first as { set: ImplantSet }).set]), { ok: false, error: 'nameTaken' });
    for (const n of ['\u200b', '\u200b\u200d\ufeff', ' \u202e ', '\u2028\u2029']) assert.deepEqual(build({ name: n, slots: { '1': 5 } }), { ok: false, error: 'nameRequired' }, JSON.stringify(n));
    const r = build({ name: 'Pod\u202e set\u200b', slots: { '1': 5 } });
    assert.equal(r.ok && r.set.name, 'Pod set');
    const zw: ImplantSet = { v: 1, id: 'b', name: 'Pod set', slots: { '1': 5 }, createdAt: T0, updatedAt: T0 };
    assert.deepEqual(build({ name: 'P\u200bod set', slots: { '1': 5 } }, [zw]), { ok: false, error: 'nameTaken' }, 'a zero-width character does not make a new name');
    assert.equal(build({ name: 'n'.repeat(MAX_NAME) + '\u200b\u200b', slots: { '1': 5 } }).ok, true, 'the length counts the cleaned name');
    assert.equal(sanitizeSet({ id: 'a', name: '\u200b', slots: { '1': 5 }, createdAt: T0, updatedAt: T0 }), null);
  });
  test('a set holds at least one implant: an empty draft is refused (old empty rows are dropped on read and on restore)', () => {
    assert.deepEqual(build({ name: 'x', slots: {} }), { ok: false, error: 'empty' });
    assert.deepEqual(build({ name: 'x', slots: [] }), { ok: false, error: 'empty' });
    assert.deepEqual(buildSet({ name: 'x', slots: {} }, [], meta, { isNew: false }), { ok: false, error: 'empty' });
    assert.deepEqual(build({ name: '', slots: {} }), { ok: false, error: 'nameRequired' }, 'the name is checked first');
    assert.equal(sanitizeSet({ id: 'a', name: 'Old', slots: {}, createdAt: T0, updatedAt: T0 }), null, 'an empty old row is not a set (no Infinity range in My sets)');
    assert.deepEqual(restoreSets([], [{ id: 'a', name: 'Old', slots: {}, createdAt: T0, updatedAt: T0 }]), []);
  });
  test('time stamps: ISO-8601 UTC of at most 30 characters, else the clock; type ids at most int32; a full row stays under 1 KiB', () => {
    const base = { id: 'a', name: 'N', slots: { '1': 5 } };
    const now = () => '2026-11-10T12:00:00.000Z';
    assert.deepEqual(sanitizeSet({ ...base, createdAt: 'x'.repeat(100000), updatedAt: T0 }, now)?.createdAt, now());
    for (const bad of ['', '2026-11-10', '2026-11-10T10:00:00+01:00', '2026-13-45T10:00:00.000Z', 'yesterday', '2026-11-10T10:00:00.000Z '.padEnd(40, '0')]) assert.equal(sanitizeSet({ ...base, createdAt: bad, updatedAt: T0 }, now)?.createdAt, now(), bad);
    assert.equal(sanitizeSet({ ...base, createdAt: '2026-11-10T10:00:00Z', updatedAt: T0 }, now)?.createdAt, '2026-11-10T10:00:00Z');
    assert.equal(JSON.stringify(restoreSets([], [{ ...base, createdAt: 'x'.repeat(100000), updatedAt: 'y'.repeat(100000) }])).length < 1024, true, 'a long stamp does not survive restoreSets');
    assert.deepEqual(normalizeSlots([[1, 2147483647]]), { ok: true, pairs: [[1, 2147483647]] });
    assert.deepEqual(normalizeSlots([[1, 2147483648]]), { ok: false, error: 'badType' });
    const full = build({ name: 'n'.repeat(MAX_NAME), slots: slotsOf(...Array.from({ length: 10 }, (_, i) => 2147483000 + i)) });
    assert.ok(full.ok);
    assert.ok(JSON.stringify((full as { set: ImplantSet }).set).length < 1024, 'a full 10-slot set stays small');
  });
  test('the 100-set limit: the 101st is refused, an update of one of 100 is not', () => {
    const others = Array.from({ length: MAX_SETS }, (_, i): ImplantSet => ({ v: 1, id: `s${i}`, name: `Set ${i}`, slots: { "1": 5 }, createdAt: T0, updatedAt: T0 }));
    assert.deepEqual(build({ name: 'new', slots: { '1': 5 } }, others.slice(0, MAX_SETS - 1)).ok, true);
    assert.deepEqual(build({ name: 'new', slots: { '1': 5 } }, others), { ok: false, error: 'limit' });
    assert.equal(buildSet({ name: 'renamed', slots: { '1': 5 } }, others.slice(1), meta, { isNew: false }).ok, true);
  });
  test('slots: 1..10 integers only, once each; type ids positive integers; one implant in one slot only', () => {
    for (const bad of [0, 11, -1, 1.5, NaN]) assert.deepEqual(normalizeSlots([[bad, 5]]), { ok: false, error: 'badSlot' }, String(bad));
    assert.deepEqual(normalizeSlots({ x: 5 } as never), { ok: false, error: 'badSlot' });
    assert.deepEqual(normalizeSlots({ '01': 5, '1': 6 } as never), { ok: false, error: 'slotTwice' }, 'two spellings of one slot');
    assert.deepEqual(normalizeSlots([[1, 5], [1, 6]]), { ok: false, error: 'slotTwice' });
    for (const bad of [0, -3, 1.5, '5', null, undefined, Number.MAX_SAFE_INTEGER + 1]) assert.deepEqual(normalizeSlots([[1, bad as never]]), { ok: false, error: 'badType' }, String(bad));
    assert.deepEqual(normalizeSlots([[1, 5], [2, 5]]), { ok: false, error: 'typeTwice' });
    assert.deepEqual(normalizeSlots([]), { ok: true, pairs: [] });
    assert.equal(normalizeSlots(slotsOf(1, 2, 3, 4, 5, 6, 7, 8, 9, 10)).ok, true);
    assert.deepEqual(normalizeSlots([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 7], [8, 8], [9, 9], [10, 10], [11, 11]]), { ok: false, error: 'badSlot' });
  });
  test('sanitizeSet rebuilds a row from the known fields and rejects what is not a set', () => {
    const dirty = { id: 'a', name: 'N', slots: { '1': 5 }, createdAt: T0, updatedAt: T0, owner: 9001, characterId: 9001, cloneName: 'x', location_id: 4 };
    assert.deepEqual(sanitizeSet(dirty), { v: 1, id: 'a', name: 'N', slots: { '1': 5 }, createdAt: T0, updatedAt: T0 });
    assert.equal(sanitizeSet({ ...dirty, createdAt: 5 }, () => T0)?.createdAt, T0, 'a bad time stamp is replaced by the clock (CHANGED: it used to drop the row)');
    for (const bad of [null, 5, 'x', [], {}, { ...dirty, name: '' }, { ...dirty, id: '' }, { ...dirty, slots: { '1': 'a' } }, { ...dirty, slots: { '99': 5 } }, { ...dirty, name: 'n'.repeat(51) }]) assert.equal(sanitizeSet(bad), null, JSON.stringify(bad));
  });
  test('implantsOf lists the ids in slot order', () => assert.deepEqual(implantsOf({ slots: { '10': 100, '2': 20, '1': 10 } }), [10, 20, 100]));
});

describe('restoreSets (what a backup brings back)', () => {
  const mk = (id: string, name: string): ImplantSet => ({ v: 1, id, name, slots: { '1': 5 }, createdAt: T0, updatedAt: T0 });
  test('bad rows and known ids are left out; a clashing name gets (2), (3); a long name is cut to 50', () => {
    const out = restoreSets([mk('a', 'Pod')], [mk('a', 'Other'), mk('b', 'pod'), mk('c', 'Pod'), { junk: 1 }, mk('d', 'n'.repeat(50)), mk('e', 'n'.repeat(50))]);
    assert.deepEqual(out.map((s) => s.name), ['pod (2)', 'Pod (3)', 'n'.repeat(50), `${'n'.repeat(46)} (2)`]);
    assert.ok(out.every((s) => [...s.name].length <= MAX_NAME));
    assert.deepEqual(restoreSets([], 'nope'), []);
  });
  test('nothing goes past 100 sets in all', () => {
    const existing = Array.from({ length: 98 }, (_, i) => mk(`e${i}`, `E${i}`));
    assert.equal(restoreSets(existing, Array.from({ length: 10 }, (_, i) => mk(`n${i}`, `N${i}`))).length, 2);
  });
});

for (const [name, make] of backends) {
  describe(`implant set store contract: ${name}`, () => {
    test('a new store has no sets; create, get, list, update and remove round trip', async () => {
      const s = await make(); const a = api(s);
      assert.deepEqual(await a.list(), []);
      const c = await a.create({ name: 'Pod set', slots: slotsOf(11, 22, 33) });
      assert.ok(c.ok); const id = c.ok ? c.set.id : '';
      assert.deepEqual(await a.get(id), c.ok && c.set);
      const u = await a.update(id, { name: 'Pod set 2', slots: slotsOf(11) });
      assert.ok(u.ok && u.set.createdAt === (c.ok && c.set.createdAt) && u.set.updatedAt > (c.ok ? c.set.updatedAt : ''));
      assert.deepEqual((await a.list()).map((x) => [x.id, x.name, x.slots]), [[id, 'Pod set 2', { '1': 11 }]]);
      await a.remove(id);
      assert.deepEqual(await a.list(), []); assert.equal(await a.get(id), null);
    });
    test('list is by name; a unique name is enforced on create and on update; renaming a set to its own name works', async () => {
      const s = await make(); const a = api(s);
      const b = await a.create({ name: 'Beta', slots: { '1': 5 } }); await a.create({ name: 'Alpha', slots: { '1': 5 } });
      assert.deepEqual((await a.list()).map((x) => x.name), ['Alpha', 'Beta']);
      assert.deepEqual(await a.create({ name: 'alpha', slots: { '1': 5 } }), { ok: false, error: 'nameTaken' });
      assert.deepEqual(await a.update(b.ok ? b.set.id : '', { name: 'ALPHA', slots: { '1': 5 } }), { ok: false, error: 'nameTaken' });
      assert.ok((await a.update(b.ok ? b.set.id : '', { name: 'Beta', slots: slotsOf(7) })).ok);
      assert.deepEqual(await a.update('nope', { name: 'x', slots: { '1': 5 } }), { ok: false, error: 'notFound' });
      assert.equal((await a.list()).length, 2);
    });
    test('the 100-set limit holds in the store: set 101 is refused and nothing is written; removing one makes room', async () => {
      const s = await make(); const a = api(s);
      for (let i = 0; i < MAX_SETS; i++) assert.ok((await a.create({ name: `Set ${i}`, slots: { '1': i + 1 } })).ok, String(i));
      const before = (await tableOf(s)).length;
      assert.deepEqual(await a.create({ name: 'one too many', slots: { '1': 5 } }), { ok: false, error: 'limit' });
      assert.equal((await tableOf(s)).length, before); assert.equal(before, MAX_SETS);
      const first = (await a.list())[0]!; await a.remove(first.id);
      assert.ok((await a.create({ name: 'one more', slots: { '1': 5 } })).ok);
    });
    test('a refused draft writes nothing', async () => {
      const s = await make(); const a = api(s); const w = probe(s).writeTransactions();
      for (const d of [{ name: '', slots: { '1': 5 } }, { name: 'x', slots: { '0': 1 } }, { name: 'x', slots: { '1': -1 } }, { name: 'x', slots: [[1, 5], [2, 5]] }] as never[]) assert.equal((await a.create(d)).ok, false);
      assert.equal(probe(s).writeTransactions(), w); assert.deepEqual(await tableOf(s), []);
    });
    test('the table holds the six known fields and nothing else, whatever the draft carried; type ids stay integers', async () => {
      const s = await make(); const a = api(s);
      await a.create({ name: 'Clean', slots: slotsOf(9899, 9941), characterId: 9001, owner: 9001, cloneName: 'PvP', location_id: 60003760, home_location: { location_id: 1 }, jumpCloneId: 111 } as never);
      const rows = await tableOf(s); assert.equal(rows.length, 1);
      const value = (rows[0]!.value ?? rows[0]) as Record<string, unknown>;
      assert.deepEqual(Object.keys(value).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
      assert.ok(Object.entries(value.slots as Record<string, unknown>).every(([k, v]) => Number(k) >= 1 && Number(k) <= 10 && Number.isSafeInteger(v) && (v as number) > 0));
      const text = JSON.stringify(rows);
      for (const needle of ['9001', 'PvP', '60003760', 'location', 'owner', 'character', 'jumpClone']) assert.equal(text.includes(needle), false, needle);
      assert.ok(!('owner' in rows[0]!) || rows[0]!.owner === undefined, 'no owner column or field');
    });
    test('a put with extra fields stores the known fields only (CHANGED: it used to store the owner field and clean it on read); a value that is not a set is refused', async () => {
      const s = await make(); const a = api(s);
      await s.implantSets.put({ id: 'x1', name: 'Hand', slots: { '1': 5 }, createdAt: T0, updatedAt: T0, owner: 9001, extra: 'y' } as never, null);
      await assert.rejects(s.implantSets.put({ id: 'x2', name: '', slots: {}, createdAt: T0, updatedAt: T0 } as never, null));
      await assert.rejects(s.implantSets.put(null as never, null));
      const rows = await tableOf(s); assert.equal(rows.length, 1);
      const value = (rows[0]!.value ?? rows[0]) as Record<string, unknown>;
      assert.deepEqual(Object.keys(value).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
      assert.equal(JSON.stringify(rows).includes('9001'), false, 'the owner is not in the table');
      assert.deepEqual(await a.list(), [{ v: 1, id: 'x1', name: 'Hand', slots: { '1': 5 }, createdAt: T0, updatedAt: T0 }]);
    });
    test('a dirty row already in the table (written behind the store) reads back clean, and a row that is not a set is skipped', async () => {
      const s = await make(); const a = api(s);
      await probe(s).rawSet({ id: 'r1', name: 'Old', slots: { '1': 5 }, createdAt: T0, updatedAt: T0, owner: 9001 });
      await probe(s).rawSet({ id: 'r2', slots: { '1': 5 }, createdAt: T0, updatedAt: T0 });
      assert.deepEqual(await a.list(), [{ v: 1, id: 'r1', name: 'Old', slots: { '1': 5 }, createdAt: T0, updatedAt: T0 }]);
    });
    test('concurrent writes are serialised: "Pod" and "pod" together make one set; 99 sets and 3 concurrent creates end with 100', async () => {
      const s = await make(); const a = api(s);
      const two = await Promise.all([a.create({ name: 'Pod', slots: { '1': 5 } }), a.create({ name: 'pod', slots: { '1': 6 } })]);
      assert.deepEqual(two.map((r) => r.ok).sort(), [false, true]);
      assert.equal((await a.list()).length, 1);
      for (let i = 0; i < MAX_SETS - 2; i++) assert.ok((await a.create({ name: `Set ${i}`, slots: { '1': i + 10 } })).ok);
      assert.equal((await tableOf(s)).length, MAX_SETS - 1);
      const three = await Promise.all([1, 2, 3].map((i) => a.create({ name: `Late ${i}`, slots: { '1': 1000 + i } })));
      assert.equal(three.filter((r) => r.ok).length, 1); assert.equal(three.filter((r) => !r.ok && r.error === 'limit').length, 2);
      assert.equal((await tableOf(s)).length, MAX_SETS);
    });
    test('the queue also covers update and remove, and a second API over the same store; a refused write does not stop the queue', async () => {
      const s = await make(); const a = api(s); const b = api(s);
      const x = await a.create({ name: 'X', slots: { '1': 5 } }); const id = x.ok ? x.set.id : '';
      const r = await Promise.all([a.update(id, { name: 'Y', slots: { '1': 5 } }), b.create({ name: 'y', slots: { '1': 6 } }), a.create({ name: '', slots: {} }), b.remove('nope'), a.create({ name: 'Z', slots: { '1': 7 } })]);
      assert.deepEqual(r.map((x) => (x && 'ok' in x ? x.ok : 'void')), [true, false, false, 'void', true]);
      assert.deepEqual((await a.list()).map((v) => v.name), ['Y', 'Z']);
    });
    test('sets are no character data: a character delete and purgeAbsentOwners leave them', async () => {
      const s = await make(); const a = api(s);
      await a.create({ name: 'Mine', slots: slotsOf(5) });
      await probe(s).ownerDelete(9001); await s.purgeAbsentOwners([]);
      assert.equal((await a.list()).length, 1);
    });
    test('backup then restore brings the sets back; the library rows come back too', async () => {
      const s = await make(); const a = api(s);
      await s.put([localEntry('Rifter')]);
      await a.create({ name: 'One', slots: slotsOf(1, 2) }); await a.create({ name: 'Two', slots: slotsOf(3) });
      const before = await a.list();
      const session = await s.backup(); while ((await session.next()) !== 'done');
      for (const x of before) await a.remove(x.id);
      assert.deepEqual(await a.list(), []);
      probe(s).prepareRestore();
      assert.equal(await s.restore(), 'done');
      assert.deepEqual(await a.list(), before);
      assert.equal((await s.rows({ limit: 10 })).total, 1);
    });
    test('restoring twice adds nothing; sets made since the backup stay (stand-in) or are replaced by the file (host: the whole database is the file)', async () => {
      const s = await make(); const a = api(s);
      await a.create({ name: 'One', slots: slotsOf(1) });
      const session = await s.backup(); while ((await session.next()) !== 'done');
      probe(s).prepareRestore(); assert.equal(await s.restore(), 'done');
      probe(s).prepareRestore(); assert.equal(await s.restore(), 'done');
      assert.equal((await a.list()).length, 1);
      await a.create({ name: 'Later', slots: slotsOf(2) });
      probe(s).prepareRestore(); assert.equal(await s.restore(), 'done');
      assert.deepEqual((await a.list()).map((x) => x.name), probe(s).name === 'host' ? ['One'] : ['Later', 'One']);
    });
  });
}

describe('schema version 3', () => {
  test('v3 exists, creates implant_sets STRICT with no owner column, and declares the same owned tables as v2 (a set is not owned)', () => {
    assert.equal(SCHEMA_VERSION, 3);
    const v3 = MIGRATIONS.find((m) => m.version === 3)!;
    const ddl = v3.statements.map((x) => (typeof x === 'string' ? x : x.sql)).join('\n');
    assert.match(ddl, /CREATE TABLE implant_sets \(id TEXT PRIMARY KEY, data TEXT NOT NULL\) STRICT/);
    assert.doesNotMatch(ddl, /owner/i);
    assert.deepEqual(v3.owned, MIGRATIONS.find((m) => m.version === 2)!.owned);
    assert.equal(OWNED_TABLES.includes('implant_sets' as never), false);
  });

  test('migration v2 to v3: an existing v2 database runs only v3, keeps its rows, and the new table works', async () => {
    const h = createFakeHostStore();
    const v2 = createHostStore({ db: h.db, migrations: MIGRATIONS.slice(0, 2) }); await v2.open();
    await v2.folders.put({ id: 'fo1', parentId: null, name: 'Mine' }, null); await v2.put([localEntry('Rifter')]);
    await assert.rejects(h.db.query({ sql: 'SELECT count(*) FROM implant_sets' }), 'no table before v3');
    const ran: Array<[number, boolean]> = [];
    const spy: DbNamespace = { ...h.db, migrate: async (p) => { const r = await h.db.migrate(p); ran.push([p.version, r.ran]); return r; } };
    const v3 = createHostStore({ db: spy }); await v3.open();
    await v3.folders.list();
    assert.deepEqual(ran, [[1, false], [2, false], [3, true]]);
    assert.deepEqual((await h.db.query({ sql: 'SELECT count(*) FROM implant_sets' })).rows, [[0]]);
    assert.equal((await v3.folders.list()).length, 1); assert.equal((await v3.rows({ limit: 10 })).total, 1);
    assert.deepEqual(await createImplantSets({ store: v3.implantSets }).list(), []);
    assert.ok((await createImplantSets({ store: v3.implantSets }).create({ name: 'After', slots: { '1': 5 } })).ok);
  });

  test('migration v1 to v3: a v1 database runs v2 and v3, keeps its rows, and the sets table works', async () => {
    const h = createFakeHostStore();
    const v1 = createHostStore({ db: h.db, migrations: MIGRATIONS.slice(0, 1) }); await v1.open();
    await v1.put([localEntry('Rifter')]);
    await assert.rejects(h.db.query({ sql: 'SELECT count(*) FROM implant_sets' }), 'no table before v3');
    const ran: Array<[number, boolean]> = [];
    const spy: DbNamespace = { ...h.db, migrate: async (p) => { const r = await h.db.migrate(p); ran.push([p.version, r.ran]); return r; } };
    const v3 = createHostStore({ db: spy }); await v3.open(); await v3.folders.list();
    assert.deepEqual(ran, [[1, false], [2, true], [3, true]]);
    assert.equal((await v3.rows({ limit: 10 })).total, 1);
    const a = createImplantSets({ store: v3.implantSets });
    assert.ok((await a.create({ name: 'After', slots: { '1': 5 } })).ok);
    assert.deepEqual((await a.list()).map((x) => x.name), ['After']);
  });

  test('stand-in database version 1 opens as version 2: the old stores keep their rows, implant_sets is new and has no owner index', async () => {
    installIdbGlobals();
    const fake = fakeIdb();
    await new Promise<void>((res, rej) => {                       // a database as the first release made it: version 1, no implant_sets
      const r = fake.factory.open('fitmanager', 1) as unknown as { result: any; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void };
      r.onupgradeneeded = () => { const d = r.result; for (const n of ['fits', 'bodies', 'fits_index', 'collections', 'folders', 'esi_overlay', 'origins', 'proposals', 'runs', 'meta']) { const os = d.createObjectStore(n, { keyPath: n === 'esi_overlay' || n === 'meta' ? 'key' : 'id' }); os.createIndex('by_owner', 'owner'); } };
      r.onsuccess = () => { const tx = r.result.transaction('folders', 'readwrite'); tx.objectStore('folders').put({ id: 'fo1', parentId: null, name: 'Old', owner: null }); tx.oncomplete = () => res(); tx.onerror = () => rej(new Error('tx')); if (!tx.oncomplete) res(); };
      r.onerror = () => rej(new Error('open'));
    });
    const store = createIdbStore({ idb: fake.factory, files: fakeFiles({}), engine: stubEngine(), now: () => T0 });
    await store.open();
    assert.deepEqual((await store.folders.list()).map((f) => f.name), ['Old']);
    assert.ok((await createImplantSets({ store: store.implantSets }).create({ name: 'New', slots: { '1': 5 } })).ok);
    const rows = fake.tables().implant_sets as Array<Record<string, unknown>>;
    assert.deepEqual(Object.keys(rows[0]!).sort(), ['createdAt', 'id', 'name', 'slots', 'updatedAt', 'v']);
    assert.deepEqual(fake.indexes().implant_sets, [], 'no owner index on implant_sets');
    assert.deepEqual(fake.indexes().folders, ['by_owner'], 'an old store keeps its index, and the upgrade did not try to make it again');
  });
});

describe('the fake IndexedDB refuses a duplicate store or index like the real one (so the upgrade guard is tested)', () => {
  test('createObjectStore and createIndex on a name that exists throw ConstraintError', async () => {
    const fake = fakeIdb();
    await new Promise<void>((res, rej) => {
      const r = fake.factory.open('x', 1) as unknown as { result: any; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void };
      r.onupgradeneeded = () => {
        try {
          const os = r.result.createObjectStore('a', { keyPath: 'id' }); os.createIndex('i', 'owner');
          assert.throws(() => os.createIndex('i', 'owner'), { name: 'ConstraintError' });
          assert.throws(() => r.result.createObjectStore('a', { keyPath: 'id' }), { name: 'ConstraintError' });
        } catch (e) { rej(e); }
      };
      r.onsuccess = () => res(); r.onerror = () => rej(new Error('open'));
    });
  });
});

describe('backup v3 (the stand-in index) and a v2 backup', () => {
  const ctx = (extra: object = {}) => ({ engine: stubEngine(), collections: [], folders: [], createdAt: T0, ...extra });
  const set: ImplantSet = { v: 1, id: 'is-1', name: 'Pod', slots: { '1': 5, '2': 6 }, createdAt: T0, updatedAt: T0 };
  test('the index is version 3 and holds the sets; they come back through restoreEntries; version 1 and 2 indexes still parse', async () => {
    const out = await buildBackup([], ctx({ implantSets: [set] }));
    const index = parseBackupIndex(out.index.text);
    assert.equal(index.version, 3); assert.deepEqual(index.implantSets, [set]);
    assert.deepEqual((await restoreEntries(index, [], stubEngine())).implantSets, [set]);
    const none = parseBackupIndex((await buildBackup([], ctx())).index.text);
    assert.deepEqual(none.implantSets, []);
    for (const version of [1, 2]) {
      const old = JSON.parse(out.index.text); old.version = version; delete old.implantSets;
      const parsed = parseBackupIndex(JSON.stringify(old));
      assert.equal(parsed.version, version);
      assert.deepEqual((await restoreEntries(parsed, [], stubEngine())).implantSets, []);
    }
  });
  test('an index whose implantSets is not a list is refused; unknown versions still are', async () => {
    const o = JSON.parse((await buildBackup([], ctx())).index.text);
    assert.throws(() => parseBackupIndex(JSON.stringify({ ...o, implantSets: 'x' })), /incomplete/);
    assert.throws(() => parseBackupIndex(JSON.stringify({ ...o, version: 4 })), /unknown version/);
  });
  test('the index holds ids and names only: no owner, character or location', async () => {
    const text = (await buildBackup([], ctx({ implantSets: [set] }))).index.text;
    for (const needle of ['owner', 'character', 'location', 'clone']) assert.equal(text.includes(needle), false, needle);
  });
  test('stand-in: a dirty row stored before the put cleaned rows goes out clean in the backup index, and a row without a name does not break restore', async () => {
    const s = await backends[0]![1](); const a = api(s);
    await a.create({ name: 'Keep', slots: slotsOf(1) });
    await probe(s).rawSet({ id: 'dirty', name: 'Dirty', slots: { '1': 9 }, createdAt: T0, updatedAt: T0, owner: 9001, characterId: 9001 });
    await probe(s).rawSet({ id: 'noname', slots: { '1': 8 }, createdAt: T0, updatedAt: T0 });
    assert.ok(JSON.stringify(await tableOf(s)).includes('9001'), 'the dirty row is in the table');
    const session = await s.backup(); while ((await session.next()) !== 'done');
    const text = probe(s).files!.saved.find((f) => f.suggestedName === 'fitmanager-index.json')!.text;
    assert.equal(text.includes('9001'), false); assert.equal(text.includes('owner'), false); assert.equal(text.includes('noname'), false);
    assert.deepEqual((JSON.parse(text).implantSets as Array<{ name: string }>).map((x) => x.name).sort(), ['Dirty', 'Keep']);
    probe(s).prepareRestore();
    assert.equal(await s.restore(), 'done', 'a stored row without a name does not throw');
    assert.deepEqual((await a.list()).map((x) => x.name).sort(), ['Dirty', 'Keep']);
  });
  test('stand-in: stored rows that are not sets do not count toward the 100 of a restore', async () => {
    const s = await backends[0]![1](); const a = api(s);
    for (let i = 0; i < 99; i++) await probe(s).rawSet({ id: `junk${i}`, createdAt: T0, updatedAt: T0 });   // no name: not sets
    await a.create({ name: 'One', slots: slotsOf(1) });
    const session = await s.backup(); while ((await session.next()) !== 'done');
    await a.remove((await a.list())[0]!.id);
    probe(s).prepareRestore(); assert.equal(await s.restore(), 'done');
    assert.deepEqual((await a.list()).map((x) => x.name), ['One']);
  });
  test('stand-in: a version 2 backup (no implantSets) restores, and the sets already there stay', async () => {
    const s = await backends[0]![1](); const a = api(s);
    await s.put([localEntry('Rifter')]); await a.create({ name: 'Keep', slots: slotsOf(1) });
    const session = await s.backup(); while ((await session.next()) !== 'done');
    const files = probe(s).files!;
    const at = files.saved.findIndex((f) => f.suggestedName === 'fitmanager-index.json');
    const idx = JSON.parse(files.saved[at]!.text); idx.version = 2; delete idx.implantSets;
    files.saved[at] = { ...files.saved[at]!, text: JSON.stringify(idx) };
    await s.remove((await s.rows({ limit: 10 })).rows.map((r) => r.id));
    probe(s).prepareRestore();
    assert.equal(await s.restore(), 'done');
    assert.equal((await s.rows({ limit: 10 })).total, 1);
    assert.deepEqual((await a.list()).map((x) => x.name), ['Keep']);
  });
  test('stand-in: a restore with a clashing name or a broken set row does not break; the name gets (2)', async () => {
    const s = await backends[0]![1](); const a = api(s);
    await a.create({ name: 'Pod', slots: slotsOf(1) });
    const session = await s.backup(); while ((await session.next()) !== 'done');
    const files = probe(s).files!; const at = files.saved.findIndex((f) => f.suggestedName === 'fitmanager-index.json');
    const idx = JSON.parse(files.saved[at]!.text);
    idx.implantSets = [{ ...idx.implantSets[0], id: 'other' }, { junk: true }];
    files.saved[at] = { ...files.saved[at]!, text: JSON.stringify(idx) };
    probe(s).prepareRestore(); assert.equal(await s.restore(), 'done');
    assert.deepEqual((await a.list()).map((x) => x.name).sort(), ['Pod', 'Pod (2)']);
  });
  test('host store: a v2 database file (no implant_sets table content) restores, the store migrates again and the sets table is empty and usable', async () => {
    const h = createFakeHostStore(); await h.store.open(); const a = createImplantSets({ store: h.store.implantSets });
    await h.store.put([localEntry('Rifter')]); await a.create({ name: 'Gone', slots: { '1': 5 } });
    await (await h.store.backup()).next();
    const file = { ...h.backupFile! }; delete file.implant_sets;
    assert.ok('implant_sets' in h.backupFile!, 'a v3 backup holds the table');
    h.backupFile = file;
    assert.equal(await h.store.restore(), 'done');
    assert.deepEqual(await a.list(), []);
    assert.equal((await h.store.rows({ limit: 10 })).total, 1);
    assert.ok((await a.create({ name: 'After', slots: { '1': 5 } })).ok);
  });
  test('host store: the backup file holds the sets table', async () => {
    const h = createFakeHostStore(); await h.store.open();
    await createImplantSets({ store: h.store.implantSets }).create({ name: 'In file', slots: { '1': 5 } });
    await (await h.store.backup()).next();
    assert.equal(h.backupFile!.implant_sets!.length, 1);
  });
});
