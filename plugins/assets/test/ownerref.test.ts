// Owner references. A saved spec never holds an owner id; lost references are counted; container conditions are never kept. With the store side (store/ownerref.ts) below.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deserializeFilter, refRows, resolveRefs, serializeFilter, serializeScope, type OwnerRefRow } from '../src/logic/ownerref.js';
import type { FilterEntry, FilterSpec } from '../src/logic/filter.js';
import { FakeDb } from './fakes/db.js';
import { openStore } from '../src/store/store.js';
import {
  deleteFilterStatements, listSavedFilters, liveFilterRef, nextSavedFilterId, putRefs, refsOf, renameFilterStatements, saveFilterStatements, savedFilterRef, savedFilterRefs,
} from '../src/store/ownerref.js';

const C1 = 90001234, C2 = 90005678, C3 = 90009999, ITEM = 1234567890123;
const row = (ref: string, id: number): OwnerRefRow => ({ ownerCharId: id, ref, holderKind: 'char', holderId: id });
const e = (col: string | null, cond: FilterEntry['cond'], off?: boolean): FilterEntry => (off ? { col, cond, off } : { col, cond });
const nameHasTrit = e('name', { type: 'text', op: 'contains', value: 'trit' });

const SPEC: FilterSpec = {
  all: [
    nameHasTrit,
    e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C2, C1, C2] }),
    e('container', { type: 'container', op: 'is', itemId: ITEM, holder: 0 }),
  ],
  anyOf: [e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C3] }, true), e('qty', { type: 'number', op: '>', value: 5 })],
};

test('U15 refRows: one row per distinct character, ascending; resolveRefs finds them and counts what is gone', () => {
  assert.deepEqual(refRows('scope:tab:items', [3, 1, 3]), [row('scope:tab:items', 1), row('scope:tab:items', 3)]);
  assert.deepEqual(refRows('scope:tab:items', []), []);
  const rows = [row('scope:tab:items', 3), row('scope:tab:items', 1), row('scope:tab:wallet', 2), { ...row('scope:tab:items', 5), holderKind: 'corp' as never }];
  // Saved with 3 owners; 1 and 3 are still there; 2 (another ref) and 5 (a corporation) do not count: 1 lost.
  assert.deepEqual(resolveRefs('scope:tab:items', 3, rows), { ownerIds: [1, 3], lost: 1 });
  assert.deepEqual(resolveRefs('scope:tab:items', 2, rows), { ownerIds: [1, 3], lost: 0 }, 'never negative');
  assert.deepEqual(resolveRefs('scope:tab:none', 2, rows), { ownerIds: [], lost: 2 });
});

test('U15 serializeFilter: the JSON holds no owner id and no container item id; owner conditions keep a ref and a count', () => {
  const s = serializeFilter(SPEC, 'filter:saved:7');
  assert.ok(!s.json.includes(String(C1)) && !s.json.includes(String(C2)) && !s.json.includes(String(C3)), 'no owner id');
  assert.ok(!s.json.includes(String(ITEM)) && !s.json.includes('itemId') && !s.json.includes('container'), 'no container condition');
  assert.ok(!/9000\d{4}/.test(s.json));
  assert.equal(s.droppedContainers, 1);
  assert.deepEqual(JSON.parse(s.json), {
    all: [
      { col: 'name', cond: { type: 'text', op: 'contains', value: 'trit' } },
      { col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: 'filter:saved:7', n: 2 } },
    ],
    anyOf: [
      { col: 'owner', cond: { type: 'owner', op: 'oneOf', ref: 'filter:saved:7#1', n: 1 }, off: true },
      { col: 'qty', cond: { type: 'number', op: '>', value: 5 } },
    ],
  });
  // The first owner condition is under the base ref, the second under base#1; ids distinct and ascending.
  assert.deepEqual(s.refs, [row('filter:saved:7', C1), row('filter:saved:7', C2), row('filter:saved:7#1', C3)]);
});

test('U15 a filter with no owner and no container condition serialises without refs', () => {
  const s = serializeFilter({ all: [nameHasTrit] }, 'filter:live:items');
  assert.deepEqual(JSON.parse(s.json), { all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'trit' } }] });
  assert.deepEqual(s.refs, []);
  assert.equal(s.droppedContainers, 0);
});

test('U15 an any-of group that held only a container condition is dropped with it', () => {
  const spec: FilterSpec = { all: [nameHasTrit], anyOf: [e('container', { type: 'container', op: 'is', itemId: ITEM, holder: 0 })] };
  const s = serializeFilter(spec, 'filter:live:items');
  assert.deepEqual(JSON.parse(s.json), { all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'trit' } }] });
  assert.equal(s.droppedContainers, 1);
});

test('U15 an Item ID condition is memory only: dropped from the JSON in either group, on or off, any op, and counted with the container conditions (spec 5.2, 10 P3)', () => {
  const spec: FilterSpec = {
    all: [nameHasTrit, e('itemId', { type: 'number', op: '=', value: ITEM }), e('itemId', { type: 'number', op: 'between', lo: ITEM, hi: ITEM + 1 }, true)],
    anyOf: [e('itemId', { type: 'number', op: '≥', value: ITEM })],
  };
  const s = serializeFilter(spec, 'filter:live:items');
  assert.ok(!s.json.includes(String(ITEM)) && !s.json.includes(String(ITEM + 1)) && !s.json.includes('itemId'), s.json);
  assert.deepEqual(JSON.parse(s.json), { all: [{ col: 'name', cond: { type: 'text', op: 'contains', value: 'trit' } }] }, 'the any-of group left empty goes');
  assert.equal(s.droppedContainers, 3);
});

test('U15 round trip: the filter comes back with its owners (distinct, ascending) and no container condition; nothing lost', () => {
  const s = serializeFilter(SPEC, 'filter:saved:7');
  const back = deserializeFilter(s.json, s.refs);
  assert.equal(back.lost, 0);
  assert.deepEqual(back.spec, {
    all: [nameHasTrit, e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C1, C2] })],
    anyOf: [e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C3] }, true), e('qty', { type: 'number', op: '>', value: 5 })],
  });
});

test('U15 a character that goes (its owner_ref rows are deleted) is reported by count and dropped from the filter', () => {
  const s = serializeFilter(SPEC, 'filter:saved:7');
  const withoutC2 = s.refs.filter(r => r.holderId !== C2);
  const back = deserializeFilter(s.json, withoutC2);
  assert.equal(back.lost, 1);
  assert.deepEqual(back.spec.all[1], e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C1] }));
});

test('U15 a condition that lost every owner is removed; an any-of group left empty is removed; lost counts all of them', () => {
  const spec: FilterSpec = {
    all: [nameHasTrit, e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C1, C2] })],
    anyOf: [e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C3] })],
  };
  const s = serializeFilter(spec, 'filter:saved:9');
  const back = deserializeFilter(s.json, []);
  assert.equal(back.lost, 3);
  assert.deepEqual(back.spec, { all: [nameHasTrit] });
  assert.ok(!('anyOf' in back.spec));
});

test('U15 rows of another ref (a different filter, the same ids) are not mixed in', () => {
  const s = serializeFilter({ all: [e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C1] })] }, 'filter:saved:7');
  const other = [row('filter:saved:8', C1), row('filter:saved:70', C1)];
  const back = deserializeFilter(s.json, other);
  assert.equal(back.lost, 1);
  assert.deepEqual(back.spec, { all: [] });
});

test('U15 a custom scope stores the word custom, never an id; the members are owner_ref rows', () => {
  const s = serializeScope('scope:tab:items', [C2, C1]);
  assert.equal(s.value, 'custom');
  assert.ok(!JSON.stringify(s.value).includes('9000'));
  assert.deepEqual(s.refs, [row('scope:tab:items', C1), row('scope:tab:items', C2)]);
});

// ---- the store side: every read, count and delete filters by ref kind; `q20:` rows and other refs are never touched --------------------------------

const OTHER_REFS: [number, string][] = [
  [C1, 'filter:saved:10'], [C2, 'filter:saved:10#1'], [C1, 'filter:live:items'], [C1, 'scope:tab:items'], [C1, 'scope:saved:1'], [C1, 'q20:c1'], [C2, 'q20:c2'],
];
async function refsWorld() {
  const db = new FakeDb();
  const store = await openStore(db);
  const ins = db.raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, ?, 'char', ?)");
  for (const [id, ref] of [[C1, 'filter:saved:1'], [C2, 'filter:saved:1'], [C3, 'filter:saved:1#1'], ...OTHER_REFS] as [number, string][]) ins.run(id, ref, id);
  const others = (): string => JSON.stringify(db.raw.prepare("SELECT * FROM owner_ref WHERE ref NOT IN ('filter:saved:1', 'filter:saved:1#1') ORDER BY ref, owner_char_id").all());
  const before = others();
  assert.equal((JSON.parse(before) as unknown[]).length, OTHER_REFS.length, 'precondition: the other refs are there');
  return { db, store, others, before };
}

test('U15 store: refsOf reads the rows of one ref and its #k refs only (filter:saved:1 is not filter:saved:10); savedFilterRefs reads the saved-filter kind only', async () => {
  const { store } = await refsWorld();
  assert.deepEqual(await refsOf(store, savedFilterRef(1)), [row('filter:saved:1', C1), row('filter:saved:1', C2), row('filter:saved:1#1', C3)]);
  assert.deepEqual(await refsOf(store, liveFilterRef('items')), [row('filter:live:items', C1)]);
  const kind = await savedFilterRefs(store);
  assert.deepEqual(kind.map((r) => r.ref).sort(), ['filter:saved:1', 'filter:saved:1', 'filter:saved:1#1', 'filter:saved:10', 'filter:saved:10#1']);
});

test('U15 store: putRefs replaces the rows of one ref (and its #k refs) in one write; every other ref, q20: included, is untouched', async () => {
  const { db, store, others, before } = await refsWorld();
  await store.write('t', putRefs(savedFilterRef(1), [row('filter:saved:1', C3)]));
  assert.deepEqual(await refsOf(store, savedFilterRef(1)), [row('filter:saved:1', C3)], 'the #1 rows went with the old ones');
  assert.equal(others(), before);
  await store.write('t', putRefs(savedFilterRef(1), []));
  assert.deepEqual(await refsOf(store, savedFilterRef(1)), []);
  assert.equal(others(), before);
  void db;
});

test('U15 store: a ref outside the filter and scope kinds, a pattern or a row of another ref is refused before any SQL', () => {
  for (const bad of ['q20:c1', 'filter:saved:%', 'filter:saved:_', 'filter:saved:1#1', 'filter:live:', 'stockpile:1', 'filter:saved:', '']) {
    assert.throws(() => putRefs(bad, []), /owner_ref/, bad);
  }
  assert.throws(() => putRefs(savedFilterRef(1), [row('filter:saved:10', C1)]), /owner_ref/);
  assert.throws(() => putRefs(savedFilterRef(1), [row('q20:c1', C1)]), /owner_ref/);
  assert.doesNotThrow(() => putRefs(savedFilterRef(1), [row('filter:saved:1#2', C1)]));
});

test('U15 store: save, rename and delete of a saved filter keep their refs with them and leave every other ref', async () => {
  const { db, store, others, before } = await refsWorld();
  assert.equal(await nextSavedFilterId(store), 1);
  const s = serializeFilter({ all: [e('owner', { type: 'owner', op: 'oneOf', ownerIds: [C2, C1] })] }, savedFilterRef(1));
  await store.write('t', saveFilterStatements('items', 1, 'Pair', s.json, s.refs, 5));
  assert.equal(await nextSavedFilterId(store), 2);
  assert.deepEqual(await refsOf(store, savedFilterRef(1)), [row('filter:saved:1', C1), row('filter:saved:1', C2)]);
  assert.deepEqual((await listSavedFilters(store, 'items')).map((f) => [f.id, f.name, f.spec]), [[1, 'Pair', s.json]]);
  assert.deepEqual(await listSavedFilters(store, 'orders'), []);
  assert.equal(others(), before);
  await store.write('t', renameFilterStatements(1, 'Both', 6));
  assert.deepEqual((await listSavedFilters(store, 'items')).map((f) => f.name), ['Both']);
  await store.write('t', deleteFilterStatements(1));
  assert.deepEqual(await listSavedFilters(store, 'items'), []);
  assert.deepEqual(await refsOf(store, savedFilterRef(1)), []);
  assert.equal(others(), before);
  assert.ok(!JSON.stringify(db.raw.prepare('SELECT * FROM saved_filter').all()).includes(String(C1)));
});
