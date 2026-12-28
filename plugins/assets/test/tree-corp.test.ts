// Corporation rows in the Items list and the tree. The holders (readHolders), the loader's per-corporation
// flags and division labels, and the tree the Worker builds (office and division folders, the raw flag fallback, `Corp: <name>` first in .as-tmeta in the tree by place,
// the corporation owner row after the characters), end to end from a synced fake host. The board ports are design-tree-corp.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHolders, readPlaces, type HolderInfo } from '../src/pages/list-feed.js';
import { ListLoader } from '../src/pages/list-loader.js';
import { ColumnSet } from '../src/worker/columns.js';
import { TreeRunner, type TreeContext, type TreeWindow } from '../src/worker/tree.js';
import { containerPath } from '../src/worker/format-rows.js';
import { MAX_WINDOW, type HolderChunkMsg, type Msg } from '../src/worker/protocol.js';
import { CORP_A, CORP_B, READER_A, STANDBY_A, rig, type Rig } from './helpers/corp-rig.js';
import { OFFICE_STRUCTURE } from './fixtures/corp.js';

const SYSTEM = 30000142, REGION = 10000002;
const ctx: TreeContext = { regionName: () => 'Sample Region', systemName: () => 'Kessra', time: { basis: 'utc', now: Date.UTC(2026, 10, 4, 12), timeZone: 'UTC' } };
const drain = <T>(g: Generator<void, T>): T => { for (;;) { const r = g.next(); if (r.done) return r.value; } };
const win = (t: TreeRunner): TreeWindow => drain(t.window(0, MAX_WINDOW));
const expandAll = (t: TreeRunner): void => drain(t.expandAll());

/** The holders the page would read, one personal holder of the reader beside the corporations. */
async function world(): Promise<{ r: Rig; holders: HolderInfo[] }> {
  const r = await rig();
  r.h.db.raw.prepare("INSERT INTO sync_state (owner_char_id, kind, subject_id, state, next_due_at, last_ok_at, data_as_of) VALUES (?, 'assets', ?, 'ok', 1, 1, 1)").run(READER_A, READER_A);
  return { r, holders: await readHolders(r.store, r.chars) };
}
/** Loader chunks -> a ColumnSet and its holders, as the Worker receives them. */
async function columns(r: Rig, holders: readonly HolderInfo[]): Promise<{ cols: ColumnSet; chunks: HolderChunkMsg[] }> {
  const sent: Msg[] = [];
  const loader = new ListLoader({ store: r.store, send: (m) => sent.push(m) });
  await loader.loadAll(holders.map((h) => ({ idx: h.idx, ownerCharId: h.ownerCharId, holderId: h.holderId, ...(h.corp ? { corp: h.corp } : {}) })));
  const chunks = sent.filter((m): m is HolderChunkMsg => m.type === 'holder-chunk');
  const cols = new ColumnSet(64);
  cols.setTypes(new Map([[27, { name: 'Office', group: null, category: null, volume: 1, packaged: null, rank: 0 }]]));
  for (const h of holders) cols.setHolder({ idx: h.idx, ownerId: h.ownerId, name: h.name, attention: h.attention, dataAsOf: h.dataAsOf, ...(h.corpRank === undefined ? {} : { corpRank: h.corpRank }) });
  for (const c of chunks) assert.ok(cols.appendChunk(c));
  for (const h of holders) cols.finishHolder(h.idx);
  cols.setRoot({ id: OFFICE_STRUCTURE, kind: 'structure' as never, label: 'Test Office Structure', systemId: SYSTEM, regionId: REGION, rank: 0 });
  cols.setRoot({ id: SYSTEM, kind: 'system', label: 'In space', systemId: SYSTEM, regionId: REGION, rank: 0 });
  for (let i = 0; i < cols.length; i++) cols.value[i] = cols.quantity[i]! * 10;
  return { cols, chunks };
}

test('holders: the personal holder, then a corporation holder named Corp: <name> with the corporation as its owner id, its reader as the data owner, and its rank in the menu order', async () => {
  const { r, holders } = await world();
  assert.deepEqual(holders.map((h) => [h.name, h.ownerId, h.ownerCharId, h.holderId, h.corpRank ?? null]), [
    ['Test Pilot 9990000901', READER_A, READER_A, READER_A, null],
    ['Corp: Testcorp Alpha', CORP_A, READER_A, CORP_A, 0],
  ]);
  assert.ok(!holders.some((h) => h.holderId === CORP_B), 'a corporation that read nothing is no holder');
  assert.equal(holders[1]!.attention, false);
  // a known holder keeps its index; a hidden reader takes its corporation with it; a corporation without a name waits
  const again = await readHolders(r.store, r.chars, [...holders].reverse());
  assert.deepEqual(again.map((h) => h.idx), holders.map((h) => h.idx));
  assert.deepEqual((await readHolders(r.store, r.chars.filter((c) => c.id !== READER_A))).map((h) => h.holderId), []);
  r.h.db.raw.prepare('DELETE FROM entity_name WHERE entity_id = ?').run(CORP_A);
  assert.deepEqual((await readHolders(r.store, r.chars)).map((h) => h.holderId), [READER_A]);
});

test('places: a corporation\'s office root is classified like any root (readPlaces is no longer character-only)', async () => {
  const { r } = await world();
  const roots = await readPlaces(r.store, { types: { station: () => null }, universe: { systemIds: () => [], system: () => undefined } } as never, r.chars.map((c) => c.id));
  assert.ok(roots.some((p) => p.id === OFFICE_STRUCTURE), 'the office structure is a root');
});

test('loader: a corporation holder has flag entries of its own, with its division names as labels and the raw OfficeFolder name kept', async () => {
  const { r, holders } = await world();
  const { chunks } = await columns(r, holders);
  const corpChunks = chunks.filter((c) => c.holder === holders[1]!.idx);
  const names = corpChunks.flatMap((c) => c.flagNames), labels = corpChunks.flatMap((c) => c.flagLabels ?? []);
  assert.ok(names.includes('OfficeFolder') && names.includes('CorpSAG1') && names.includes('CorpSAG2'));
  assert.equal(labels[names.indexOf('CorpSAG1')], 'Main hangar');
  assert.equal(labels[names.indexOf('CorpSAG2')], 'Ammo');
  assert.equal(labels[names.indexOf('OfficeFolder')], '');
  assert.equal(chunks.filter((c) => c.holder === holders[0]!.idx).every((c) => c.flagLabels === undefined), true, 'a character\'s chunks carry no labels');
});

test('tree by place: the office is the folder Office with Corp: <name> first in .as-tmeta and the title Office of Corp: <name>; its divisions are its folders, named or Division <n>; the raw flag falls back with the prefix', async () => {
  const { r, holders } = await world();
  const { cols } = await columns(r, holders);
  const t = new TreeRunner(cols, ctx);
  expandAll(t);
  const w = win(t);
  const labels = w.rows.map((x) => `${'  '.repeat(x.level - 1)}${x.label}`);
  const office = w.rows.find((x) => x.label === 'Office')!;
  assert.ok(office.folder);
  assert.match(office.meta, /^Corp: Testcorp Alpha · \d+ items? · /);
  assert.equal(office.tip, 'Office of Corp: Testcorp Alpha');
  const lvl = office.level;
  const kids = w.rows.slice(w.rows.indexOf(office) + 1).filter((x) => x.level === lvl + 1);
  assert.deepEqual(kids.map((x) => x.label).slice(0, 2), ['Ammo', 'Main hangar'], labels.join('\n'));
  assert.ok(!w.rows.some((x) => x.label === 'Office' && x !== office), 'no second Office row around the office item');
  // the divisions hold the items; the raw flag AutoFit stays a folder of the corporation at the flag level
  const autofit = w.rows.find((x) => x.label === 'Auto fit')!;
  assert.match(autofit.meta, /^Corp: Testcorp Alpha · /);
  assert.equal(autofit.tip, undefined);
  for (const x of w.rows.filter((q) => q.label === 'Ammo' || q.label === 'Main hangar')) assert.doesNotMatch(x.meta, /^Corp:/, 'a division carries no prefix: the Office above it says whose it is');
});

test('tree by owner: the characters first, then the corporation; its levels are the same and nothing repeats Corp: <name> below the owner row', async () => {
  const { r } = await world();
  r.h.db.raw.prepare("INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, root_id, root_type, depth, is_copy) VALUES (?, 'char', ?, 5, 587, 1, ?, 'solar_system', 'AutoFit', 1, ?, 'solar_system', 0, 0)")
    .run(READER_A, READER_A, SYSTEM, SYSTEM);
  const { cols } = await columns(r, await readHolders(r.store, r.chars));
  const t = new TreeRunner(cols, ctx);
  t.setMode('owner');
  expandAll(t);
  const w = win(t);
  const owners = w.rows.filter((x) => x.level === 1);
  assert.deepEqual(owners.map((x) => x.label), ['Test Pilot 9990000901', 'Corp: Testcorp Alpha']);
  assert.doesNotMatch(owners[1]!.meta, / m³/, 'an owner row has no volume');
  const below = w.rows.slice(w.rows.indexOf(owners[1]!) + 1);
  assert.ok(below.every((x) => !x.meta.startsWith('Corp:')), 'no prefix under the owner row');
  assert.ok(below.every((x) => x.tip === undefined));
  assert.ok(below.some((x) => x.label === 'Office'));
});

test('the Items list: Container reads Office › Division; the office item is not named a second time', async () => {
  const { r, holders } = await world();
  const { cols } = await columns(r, holders);
  const row = (id: number): number => cols.findRow(holders[1]!.idx, id);
  const env = { types: undefined, timeBasis: 'utc', now: 0, timeZone: 'UTC' } as never;
  assert.equal(containerPath(cols, row(1_000_002), env), 'Office › Main hangar');
  assert.equal(containerPath(cols, row(1_000_003), env), 'Office › Ammo');
  assert.equal(containerPath(cols, row(1_000_001), env), 'Office');
});

test('a corporation\'s Deliveries is not a character\'s: two holders with the same ESI flag in one place stay two folders', async () => {
  const { r, holders } = await world();
  // the reader also holds an item flagged AutoFit in the same system
  r.h.db.raw.prepare("INSERT INTO asset (owner_char_id, holder_kind, holder_id, item_id, type_id, quantity, location_id, location_type, location_flag, is_singleton, root_id, root_type, depth, is_copy) VALUES (?, 'char', ?, 5, 587, 1, ?, 'solar_system', 'AutoFit', 1, ?, 'solar_system', 0, 0)")
    .run(READER_A, READER_A, SYSTEM, SYSTEM);
  const { cols } = await columns(r, await readHolders(r.store, r.chars));
  const t = new TreeRunner(cols, ctx);
  expandAll(t);
  const folders = win(t).rows.filter((x) => x.label === 'Auto fit');
  assert.equal(folders.length, 2);
  assert.deepEqual(folders.map((x) => x.meta.startsWith('Corp: Testcorp Alpha · ')).sort(), [false, true]);
});

void STANDBY_A;

// The divisions of a corporation are read after its assets, so its holder is reloaded with the names it now has; the Worker's flag table takes the new labels.
test('loader: a corporation holder reloaded with division names sends the labels the first load did not have', async () => {
  const { r, holders } = await world();
  const corp = holders.find((h) => h.corpRank !== undefined)!;
  const bare = { ...corp, corp: { flagLabels: new Map<string, string>() } };
  const sent: Msg[] = [];
  const loader = new ListLoader({ store: r.store, send: (m) => sent.push(m) });
  const lh = (h: HolderInfo): { idx: number; ownerCharId: number; holderId: number; corp?: HolderInfo['corp'] } => ({ idx: h.idx, ownerCharId: h.ownerCharId, holderId: h.holderId, ...(h.corp ? { corp: h.corp } : {}) });
  await loader.loadAll([lh(bare)]);
  const labelsOf = (): string[] => sent.filter((m): m is HolderChunkMsg => m.type === 'holder-chunk').flatMap((c) => c.flagLabels ?? []);
  assert.deepEqual(labelsOf().filter((l) => l !== ''), [], 'no division names yet');
  sent.length = 0;
  await loader.reloadHolder(corp.ownerCharId, corp.holderId, lh({ ...corp, corp: { flagLabels: new Map([['CorpSAG1', 'Alpha Hangar One']]) } }));
  assert.ok(labelsOf().includes('Alpha Hangar One'), labelsOf().join());
});

test('V3b tree-contents: the office node holds the items of its divisions and not the office item itself', async () => {
  const { r, holders } = await world();
  const { cols } = await columns(r, holders);
  const t = new TreeRunner(cols, ctx);
  expandAll(t);
  const w = win(t);
  const office = w.rows.find((x) => x.label === 'Office')!;
  const inside = drain(t.stacksInside(office.key))!;
  const shown = Number(/ (\d[\d,]*) items?/.exec(office.meta)![1]!.replace(/,/g, ''));
  assert.equal(inside.items, shown, 'the count of the office node\'s own totals');
  assert.ok(inside.items > 0);
  assert.ok(!inside.stacks.some(([type]) => type === 27), 'the Office item (type 27) is not inside itself');
  assert.equal(drain(t.stacksInside('p:999999')), null, 'a key that names no node');
});
