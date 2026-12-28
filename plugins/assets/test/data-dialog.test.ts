// The Data and backup page (pages/data-page.ts) on the fake host: what each action reads and writes, and what it leaves alone.
//  - Delete my own data: saved filters, saved scopes, custom prices, place names, layouts (ui_state, except the paging summary (`q20`)) and the owner_ref rows of
//    `filter:` and `scope:` refs. Never a synced (owned) row, never an owner_ref row of another kind (`q20:c<n>`, the paging summary's index map). The `stockpile:` refs, stockpiles, their items and `stockpile-n:*` go with the own data.
//    The meta keys the user enters (`price_basis`, `price_hub`, `outbid_on`, `reprocess_yield`) go too; each reads as its default again.
//  - Delete everything: every table the schema has (read from sqlite_master, not from a hand list), meta included; the page starts again (the welcome).
//  - A failed backup, restore or delete leaves the database as it was and shows its failure text.
// Never pass a FakeNode or a big array to assert.deepEqual: compare strings, counts and small records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { createDataPage, deleteAllStatements, deleteOwnStatements, type DataPage, type DataPageOpts } from '../src/pages/data-page.js';
import { openStore, type Store } from '../src/store/store.js';
import { LOCAL_TABLES, OWNED_TABLES } from '../src/store/schema.js';
import { S29, S41, S44, S46 } from '../src/strings.js';
import { ITEM_ID } from '../src/pages/surface-feed.js';
import { BASIS_KEY, HUB_META_KEY, basisOf, basisQuery, setBasisBatch } from '../src/store/hub-basis.js';
import { OUTBID_KEY, outbidOn, setOutbidBatch } from '../src/store/stations.js';
import { DEFAULT_PRESET, REPROCESS_KEY, parseYield, setYieldBatch, yieldQuery } from '../src/store/reprocess-yield.js';
import { DEFAULT_YIELDS } from '../src/logic/reprocess-presets.js';
import { DEFAULT_BASIS, DEFAULT_HUB } from '../src/logic/prices.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { makeDom, byClass, elements, type FakeDocument, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { A, B, allTables, fillOwned, ownedLeft, rowsOf, seedLocal } from './helpers/removal-world.js';
import { pressStart, T0 } from './helpers/rig.js';
import { SCOPE_ASSETS, type EsiAssetRow } from './fakes/esi.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';

const MB = 1_048_576;
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

interface Rig { h: FakeHost; store: Store; page: DataPage; root: FakeNode; doc: ReturnType<typeof makeDom>['doc']; calls: string[]; dbCalls: string[] }
/** The host serves a declared setting's schema default (true for the three service switches, false for shareCorp) unless the stored value could not be checked. */
const HOST_DEFAULTS = { shareOwned: true, shareStock: true, shareIndustry: true, shareCorp: false };
async function rig(o: { share?: boolean; settings?: Record<string, unknown>; backup?: () => Promise<boolean>; restore?: () => Promise<boolean>; stopSync?: () => Promise<void>; writes?: DataPageOpts['writes'] } = {}): Promise<Rig> {
  const settings = o.settings ?? (o.share === undefined ? HOST_DEFAULTS : { ...HOST_DEFAULTS, shareOwned: o.share });
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Aria Vex' }, { id: B, name: 'Borin Kade' }], settings });
  const store = await openStore(h.db);
  const dbCalls: string[] = [];
  const db = h.db as unknown as Record<string, unknown>;
  db.backup = () => { dbCalls.push('backup'); return (o.backup ?? (async () => true))(); };
  db.restore = () => { dbCalls.push('restore'); return (o.restore ?? (async () => true))(); };
  db.usage = async () => ({ bytes: 212 * MB, quotaBytes: 1024 * MB });
  const migrate = h.db.migrate.bind(h.db);
  db.migrate = (p: Parameters<typeof migrate>[0]) => { dbCalls.push(`migrate:${p.version}`); return migrate(p); };
  const dom = makeDom();
  const root = dom.doc.createElement('div');
  const live = dom.doc.createElement('div');
  root.appendChild(live);
  const calls: string[] = [];
  const page = createDataPage({
    host: h, store, doc: dom.doc, root, before: live, stopSync: () => { calls.push('stopSync'); return o.stopSync ? o.stopSync() : Promise.resolve(); }, reload: () => calls.push('reload'),
    ...(o.writes ? { writes: o.writes } : {}),
  });
  return { h, store, page, root, doc: dom.doc, calls, dbCalls };
}
/** Seeds every kind of row the deletes care about: synced rows of A and B in every owned table, the user's own rows, a paging summary and its index map,
 *  a stockpile ref, the price book, the price list and meta. */
function seedAll(h: FakeHost): void {
  for (const id of [A, B]) fillOwned(h, id);
  seedLocal(h);
  const raw = h.db.raw;
  raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('columns:items', '[\"name\"]')").run();
  raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('q20:summary', '{\"runs\":[]}')").run();
  const ref = raw.prepare("INSERT INTO owner_ref (owner_char_id, ref, holder_kind, holder_id) VALUES (?, ?, 'char', ?)");
  ref.run(A, 'q20:c1', A); ref.run(B, 'q20:c2', B); ref.run(A, 'stockpile:4', A); ref.run(B, 'filters-old', B); ref.run(A, 'FILTER:saved:9', A);
  raw.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('first_run_done_at', '1')").run();
  raw.prepare("INSERT OR REPLACE INTO price_book (id, source, next_due_at) VALUES (1, 'esi', 1)").run();
  raw.prepare('INSERT OR REPLACE INTO price (type_id, average, adjusted) VALUES (34, 5, 5.5)').run();
  raw.prepare('INSERT OR REPLACE INTO price_stage (type_id, average, adjusted) VALUES (34, 5, 5.5)').run(); // a run that died mid-stage
  raw.prepare("INSERT OR REPLACE INTO stockpile (id, name, places, updated_at) VALUES (4, 'Ammo', '[]', 1)").run(); // v5, local
  raw.prepare('INSERT OR REPLACE INTO stockpile_item (stockpile_id, type_id, target) VALUES (4, 34, 100)').run();
  raw.prepare("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('stockpile-n:4', '1')").run();
  // schema v7, local: the hub table (invented prices), a watched station and its book
  raw.prepare("INSERT OR REPLACE INTO hub_book (id, version, built_at, next_build_at, fetched_at) VALUES (1, 'v1', 1, 2, 3)").run();
  raw.prepare("INSERT OR REPLACE INTO hub_price VALUES ('jita', 34, 5.5, 5.1, 10, 20, 1)").run();
  raw.prepare("INSERT OR REPLACE INTO hub_stage VALUES ('jita', 34, 5.5, 5.1, 10, 20, 1)").run(); // a swap that died mid-stage
  raw.prepare("INSERT OR REPLACE INTO watch_station VALUES (60000001, 'station', 10000001, 1)").run();
  raw.prepare('INSERT OR REPLACE INTO station_book VALUES (60000001, 34, 5.5, 5.1, 10, 20, 1, 2)').run();
  // local meta: a watched structure's 403 block and status, and the 24 h wait after its 404 (invented structure id)
  raw.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('structure_block:9990000000501:${A}', '1'), ('structure_status:9990000000501', 'no_access'),
    ('structure_gone:9990000000501', '1')`).run();
}
/** Every row of every table, as one string (a snapshot to compare before and after). */
const dump = (h: FakeHost): string => JSON.stringify(allTables(h).map((t) => [t, rowsOf(h, t, 'ORDER BY 1, 2')]), (_k, v: unknown) => (typeof v === 'bigint' ? Number(v) : v));
const refs = (h: FakeHost): string[] => rowsOf(h, 'owner_ref').map((r) => `${String(r.ref)}@${String(r.owner_char_id)}`).sort();
const count = (h: FakeHost, t: string): number => rowsOf(h, t).length;
const scrims = (r: Rig): FakeNode[] => byClass(r.root, 'as-scrim');
const button = (n: FakeNode, text: string): FakeNode => {
  const b = elements(n).find((x) => x.tagName === 'button' && textsOf(x).join('') === text);
  if (!b) throw new Error(`no button ${text}`);
  return b;
};
const result = (r: Rig): { role: string | null; text: string } | null => {
  const p = byClass(r.root, 'as-res').find((x) => x.getAttribute('role') !== null);
  return p ? { role: p.getAttribute('role'), text: textsOf(p).join(' ') } : null;
};
async function confirmed(r: Rig, action: string, ok: string): Promise<void> {
  button(scrims(r)[0]!, action).click();
  await flush();
  button(scrims(r)[1]!, ok).click();
  await flush();
}

// ---- the statements -------------------------------------------------------------------------------------------------------------
test('statements: Delete my own data names the own tables (the five of M1 and the two stockpile tables) and the filter:/scope:/stockpile: refs only; Delete everything is one DELETE per schema table', () => {
  const own = deleteOwnStatements().map((s) => s.sql).join('\n');
  for (const t of ['saved_filter', 'saved_scope', 'custom_price', 'place_name', 'ui_state', 'owner_ref']) assert.match(own, new RegExp(`DELETE FROM ${t}\\b`));
  for (const t of ['stockpile', 'stockpile_item', 'watch_station', 'station_book']) assert.match(own, new RegExp(`DELETE FROM ${t}\\b`));
  for (const t of OWNED_TABLES.filter((x) => x !== 'owner_ref')) assert.doesNotMatch(own, new RegExp(`\\b${t}\\b`), `${t} is synced data`);
  for (const t of ['price_book', 'price', 'hub_book', 'hub_price', 'hub_stage']) assert.doesNotMatch(own, new RegExp(`DELETE FROM ${t}\\b`));
  // meta is mostly not the user's: the structure-book keys (block and status rows name a structure and a character; the 24 h wait after a 404
  // names a structure) go with the watched stations, and the four choices the user enters (price basis, hub, outbid marks, reprocessing yield) go by
  // name; every other meta key stays
  const meta = deleteOwnStatements().filter((s) => /DELETE FROM meta\b/.test(s.sql));
  assert.deepEqual(meta.map((s) => s.sql), [
    "DELETE FROM meta WHERE key LIKE 'structure_block:%' OR key LIKE 'structure_status:%' OR key LIKE 'structure_gone:%'",
    'DELETE FROM meta WHERE key IN (?1, ?2, ?3, ?4)',
  ]);
  assert.deepEqual([...meta[1]!.params].sort(), [BASIS_KEY, HUB_META_KEY, OUTBID_KEY, REPROCESS_KEY].sort());
  const all = deleteAllStatements().map((s) => s.sql);
  assert.equal(all.length, LOCAL_TABLES.length + OWNED_TABLES.length);
});

// ---- Delete my own data ---------------------------------------------------------------------------------------------------------
test('Delete my own data: the own rows (stockpiles too) and the filter:, scope: and stockpile: refs go; every synced row, every other ref (q20:c<n>) and the Q20 summary stay; then the page reloads', async () => {
  const r = await rig();
  seedAll(r.h);
  const owned = { a: ownedLeft(r.h, A), b: ownedLeft(r.h, B) };
  const ownedRows = OWNED_TABLES.filter((t) => t !== 'owner_ref').map((t) => `${t}:${count(r.h, t)}`).join(',');
  await r.page.open();
  await confirmed(r, 'Delete my own data', 'Delete');
  for (const t of ['saved_filter', 'saved_scope', 'custom_price', 'place_name', 'stockpile', 'stockpile_item', 'watch_station', 'station_book']) assert.equal(count(r.h, t), 0, t);
  assert.equal(rowsOf(r.h, 'ui_state').some((x) => String(x.key).startsWith('stockpile-n:')), false, 'the member counts go with the stockpiles');
  assert.deepEqual(rowsOf(r.h, 'ui_state').map((x) => String(x.key)), ['q20:summary'], 'layouts go; the Q20 sync summary is not a layout');
  assert.deepEqual(refs(r.h), [`FILTER:saved:9@${A}`, `filters-old@${B}`, `q20:c1@${A}`, `q20:c2@${B}`, `x@${A}`, `x@${B}`],
    'only the filter:, scope: and stockpile: refs go (case and the colon matter); fillOwned\'s placeholder ref `x` stays');
  assert.equal(OWNED_TABLES.filter((t) => t !== 'owner_ref').map((t) => `${t}:${count(r.h, t)}`).join(','), ownedRows, 'no synced row is touched');
  assert.equal(Object.keys(ownedLeft(r.h, A)).length, Object.keys(owned.a).length);
  assert.equal(Object.keys(ownedLeft(r.h, B)).length, Object.keys(owned.b).length);
  for (const t of ['meta', 'price_book', 'price', 'hub_book', 'hub_price', 'hub_stage']) assert.equal(count(r.h, t), 1, `${t} is not the user's own data`);
  assert.deepEqual(rowsOf(r.h, 'meta').map((x) => String(x.key)), ['first_run_done_at'], 'the structure block, status and 24 h wait rows go with the watched stations');
  assert.deepEqual(r.calls, ['reload'], 'no sync stop; the page reloads');
});

test('Delete my own data: Cancel (and Esc) delete nothing and write nothing', async () => {
  const r = await rig();
  seedAll(r.h);
  const before = dump(r.h), writes = r.h.db.writes.length;
  await r.page.open();
  button(scrims(r)[0]!, 'Delete my own data').click();
  button(scrims(r)[1]!, 'Cancel').click();
  await flush();
  button(scrims(r)[0]!, 'Delete my own data').click();
  r.page.escape();
  await flush();
  assert.equal(scrims(r).length, 1, 'the dialog stays');
  assert.equal(r.page.isOpen, true);
  assert.equal(r.h.db.writes.length, writes);
  assert.equal(dump(r.h) === before, true);
  assert.deepEqual(r.calls, []);
});

test('Delete my own data: a failed write leaves the database as it was, shows the failure text (alert), does not reload', async () => {
  const r = await rig();
  seedAll(r.h);
  const before = dump(r.h);
  r.h.db.failNext({ match: 'data.deleteOwn', code: 'internal' });
  await r.page.open();
  await confirmed(r, 'Delete my own data', 'Delete');
  assert.equal(dump(r.h) === before, true, 'nothing changed');
  assert.deepEqual(result(r), { role: 'alert', text: S44.deleteOwn.failed });
  assert.deepEqual(r.calls, []);
  assert.equal(button(scrims(r)[0]!, 'Delete my own data').hasAttribute('disabled'), false, 'the button is back');
});

// ---- the choices the user enters in meta are own data ---------------------------------------------------------------
// `price_basis`, `price_hub`, `outbid_on` and `reprocess_yield` are entered by the user, not synced from ESI: Delete my own data deletes them, and each
// reads as its default again (as layouts do). Each key has its own test, so a delete that leaves one key out fails that key's test by name.
/** Stores a choice that is not the default for each of the four keys, through the batches the pages write (price-basis, business, reprocess pages). */
async function seedChoices(store: Store): Promise<void> {
  for (const b of [setBasisBatch('hub_sell', 'amarr'), setOutbidBatch(true), setYieldBatch({ yields: { ore: 80, gas: 90, other: 60, tax: 5 }, preset: null })]) {
    await store.write(b.name, b.statements);
  }
}
const metaKeys = (h: FakeHost): string[] => rowsOf(h, 'meta').map((x) => String(x.key)).sort();
const yieldOf = async (s: Store): Promise<{ saved: boolean; yields: string; preset: string }> => {
  const y = parseYield((await s.all(yieldQuery)).rows[0]?.[0]);
  return { saved: y.saved, yields: JSON.stringify(y.yields), preset: JSON.stringify(y.preset) };
};
const R2_KEYS: readonly { key: string; read: (s: Store) => Promise<unknown>; chosen: unknown; dflt: unknown }[] = [
  { key: BASIS_KEY, read: async (s) => basisOf((await s.all(basisQuery)).rows).basis, chosen: 'hub_sell', dflt: DEFAULT_BASIS },
  { key: HUB_META_KEY, read: async (s) => basisOf((await s.all(basisQuery)).rows).hub, chosen: 'amarr', dflt: DEFAULT_HUB },
  { key: OUTBID_KEY, read: (s) => outbidOn(s), chosen: true, dflt: false },
  { key: REPROCESS_KEY, read: yieldOf,
    chosen: { saved: true, yields: JSON.stringify({ ore: 80, gas: 90, other: 60, tax: 5 }), preset: 'null' },
    dflt: { saved: false, yields: JSON.stringify(DEFAULT_YIELDS), preset: JSON.stringify(DEFAULT_PRESET) } },
];
for (const k of R2_KEYS) {
  test(`R2 Delete my own data: meta ${k.key} goes and its default is in use again; the other meta keys stay`, async () => {
    const r = await rig();
    seedAll(r.h);
    await seedChoices(r.store);
    assert.deepEqual(await k.read(r.store), k.chosen, 'precondition: a stored choice that is not the default');
    await r.page.open();
    await confirmed(r, 'Delete my own data', 'Delete');
    assert.equal(metaKeys(r.h).includes(k.key), false, `${k.key} is gone`);
    assert.deepEqual(await k.read(r.store), k.dflt, `${k.key} reads as its default`);
    assert.equal(metaKeys(r.h).includes('first_run_done_at'), true, 'a meta key the user did not enter stays');
    assert.deepEqual(r.calls, ['reload']);
  });
}

test('R2 Delete everything: none of the four choices survives and each reads as its default (meta is emptied with every other table)', async () => {
  const r = await rig();
  seedAll(r.h);
  await seedChoices(r.store);
  for (const k of R2_KEYS) assert.deepEqual(await k.read(r.store), k.chosen, `precondition: ${k.key}`);
  await r.page.open();
  await confirmed(r, 'Delete everything', 'Delete everything');
  assert.deepEqual(metaKeys(r.h), [], 'meta is empty');
  for (const k of R2_KEYS) assert.deepEqual(await k.read(r.store), k.dflt, `${k.key} reads as its default`);
});

// ---- Delete everything ----------------------------------------------------------------------------------------------------------
test('the page writers\' gate: each delete closes it before its write; done, it drops the held writes; failed, it opens them again', async () => {
  for (const [a, label, ok, name] of [['deleteOwn', 'Delete my own data', 'Delete', 'data.deleteOwn'], ['deleteAll', 'Delete everything', 'Delete everything', 'data.deleteAll']] as const) {
    for (const fail of [false, true]) {
      const log: string[] = [];
      const r = await rig({ writes: { close: async () => { log.push('close'); }, open: () => log.push('open'), drop: () => log.push('drop') } });
      const write = r.h.db.write.bind(r.h.db);
      r.h.db.write = async (p, n) => { if (n === name) log.push('write'); return write(p, n); };
      if (fail) r.h.db.failNext({ match: name, code: 'internal' });
      await r.page.open();
      await confirmed(r, label, ok);
      assert.equal(log.join(','), fail ? 'close,write,open' : 'close,write,drop', `${a}${fail ? ' failed' : ''}`);
    }
  }
});

test('Delete everything: every table of the schema (sqlite_master) is empty, meta included; sync stops before the write; the page reloads to S01', async () => {
  const r = await rig();
  seedAll(r.h);
  const tables = allTables(r.h);
  assert.deepEqual([...tables].sort(), [...LOCAL_TABLES, ...OWNED_TABLES].sort(), 'precondition: the schema lists every table');
  for (const t of tables) assert.equal(count(r.h, t) > 0, true, `precondition: ${t} has a row`);
  await r.page.open();
  r.h.db.writes.length = 0;
  let stoppedBeforeWrite = false;
  const write = r.h.db.write.bind(r.h.db);
  r.h.db.write = async (p, name) => { if (name === 'data.deleteAll') stoppedBeforeWrite = r.calls.includes('stopSync'); return write(p, name); };
  await confirmed(r, 'Delete everything', 'Delete everything');
  for (const t of tables) assert.equal(count(r.h, t), 0, `${t} is empty`);
  assert.equal(stoppedBeforeWrite, true, 'the engine is stopped before the delete');
  assert.deepEqual(r.calls, ['stopSync', 'reload']);
  assert.equal(r.h.db.writes.filter((w) => w.name === 'data.deleteAll').length, 1, 'one transaction');
  // the next start finds no first_run_done_at: the welcome
  const dom = makeDom();
  const app = await boot(r.h, dom.doc, dom.root);
  assert.equal(app.screen(), 'intro');
  app.stop();
});

// The host holds the last status item text; the plugin has no call to clear it, so a deleted database must not leave `Assets: synced <time>` on the top bar.
test('Delete everything: the status item says Assets: not synced after the delete; Delete my own data and a failed delete leave it alone', async () => {
  type Set = { id: string; text: string; tooltip?: string; command?: string };
  const withStatus = async (): Promise<{ r: Rig; sets: Set[] }> => {
    const r = await rig();
    const sets: Set[] = [];
    (r.h as unknown as { status: unknown }).status = { set: async (p: Set) => { sets.push(p); return true; } };
    seedAll(r.h);
    return { r, sets };
  };
  const own = await withStatus();
  await own.r.page.open();
  await confirmed(own.r, 'Delete my own data', 'Delete');
  assert.deepEqual(own.sets, [], 'the synced data stays, so the text stays true');
  const failed = await withStatus();
  failed.r.h.db.failNext({ match: 'data.deleteAll', code: 'internal' });
  await failed.r.page.open();
  await confirmed(failed.r, 'Delete everything', 'Delete everything');
  assert.deepEqual(failed.sets, [], 'nothing was deleted');
  const all = await withStatus();
  await all.r.page.open();
  await confirmed(all.r, 'Delete everything', 'Delete everything');
  assert.deepEqual(all.sets, [{ id: ITEM_ID, text: S46.item.notSynced }], 'one text on the plugin\'s status item; no tooltip (it would name characters) and no command');
  assert.equal(S46.item.notSynced, 'Assets: not synced');
});

test('Delete everything: a failed write leaves the database as it was and shows the failure text; the page reloads only when the dialog closes', async () => {
  const r = await rig();
  seedAll(r.h);
  const before = dump(r.h);
  r.h.db.failNext({ match: 'data.deleteAll', code: 'timeout' });
  await r.page.open();
  await confirmed(r, 'Delete everything', 'Delete everything');
  assert.equal(dump(r.h) === before, true, 'nothing changed');
  assert.deepEqual(result(r), { role: 'alert', text: S44.deleteAll.failed });
  assert.deepEqual(r.calls, ['stopSync'], 'sync stopped; no reload yet');
  r.page.close();
  assert.deepEqual(r.calls, ['stopSync', 'reload'], 'closing starts the page again (sync was stopped)');
});

test('Delete everything: sync that does not stop within 30 s deletes nothing, shows the failure text, and the page starts again when the dialog closes', async () => {
  const r = await rig({ stopSync: () => new Promise<void>(() => {}) });
  seedAll(r.h);
  const before = dump(r.h);
  await r.page.open();
  await confirmed(r, 'Delete everything', 'Delete everything');
  await r.h.clock.advance(29_000);
  assert.equal(result(r), null, 'still waiting for the running jobs');
  await r.h.clock.advance(1_000);
  await flush();
  assert.equal(r.h.db.writes.some((w) => w.name === 'data.deleteAll'), false, 'no delete was sent');
  assert.equal(dump(r.h) === before, true, 'nothing changed');
  assert.deepEqual(result(r), { role: 'alert', text: S44.deleteAll.failed });
  assert.deepEqual(r.calls, ['stopSync']);
  r.page.close();
  assert.deepEqual(r.calls, ['stopSync', 'reload'], 'sync was stopped: closing starts the page again');
});

test('Delete everything: closing and reopening the dialog while it waits for sync starts nothing else; the reopened dialog is busy; one delete runs', async () => {
  let stopped: () => void = () => {};
  const r = await rig({ stopSync: () => new Promise<void>((res) => { stopped = res; }) });
  seedAll(r.h);
  await r.page.open();
  await confirmed(r, 'Delete everything', 'Delete everything');
  assert.deepEqual(r.calls, ['stopSync'], 'precondition: the delete waits for sync');
  r.page.close();
  await r.page.open();
  const dlg = scrims(r)[0]!;
  const actions = ['Back up…', 'Restore…', 'Delete my own data', 'Delete everything'];
  for (const a of actions) assert.equal(button(dlg, a).hasAttribute('disabled'), true, `${a} is disabled while the delete is pending`);
  // the guard is the page's, not only the disabled buttons: with them enabled, a click still starts nothing
  for (const a of actions) button(dlg, a).removeAttribute('disabled');
  button(dlg, 'Restore…').click();
  button(dlg, 'Delete my own data').click();
  await flush();
  assert.deepEqual(r.dbCalls, [], 'no restore (it would swap the database under the pending delete)');
  assert.equal(scrims(r).length, 1, 'no confirm opens');
  assert.equal(r.h.db.writes.some((w) => w.name.startsWith('data.')), false, 'nothing is deleted yet');
  stopped();
  await flush();
  assert.deepEqual(r.h.db.writes.filter((w) => w.name.startsWith('data.')).map((w) => w.name), ['data.deleteAll'], 'exactly one delete');
  for (const t of allTables(r.h)) assert.equal(count(r.h, t), 0, `${t} is empty`);
  assert.deepEqual(r.calls, ['stopSync', 'reload']);
});

// ---- Back up and Restore --------------------------------------------------------------------------------------------------------
test('Back up…: db.backup() runs in the click (one user gesture), then Backup saved.; a closed dialog shows nothing; a failure shows its text; nothing is written', async () => {
  const outcomes: Array<() => Promise<boolean>> = [async () => true, async () => false, async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); }];
  const want = [{ role: 'status', text: S44.backup.done }, null, { role: 'alert', text: S44.backup.failed }];
  for (let i = 0; i < outcomes.length; i++) {
    const r = await rig({ backup: outcomes[i] });
    seedAll(r.h);
    const before = dump(r.h);
    await r.page.open();
    button(scrims(r)[0]!, 'Back up…').click();
    assert.deepEqual(r.dbCalls.filter((c) => c === 'backup'), ['backup'], 'called synchronously in the click handler');
    await flush();
    assert.deepEqual(result(r), want[i]);
    assert.equal(dump(r.h) === before, true);
    assert.deepEqual(r.calls, []);
  }
});

test('Restore…: db.restore() runs in the click; then sync stops, migrate runs again (every version) and Restored. shows; the page reloads when the dialog closes', async () => {
  const r = await rig();
  await r.page.open();
  button(scrims(r)[0]!, 'Restore…').click();
  assert.deepEqual(r.dbCalls, ['restore'], 'called synchronously in the click handler');
  await flush();
  assert.deepEqual(r.dbCalls, ['restore', 'migrate:1', 'migrate:2', 'migrate:3', 'migrate:4', 'migrate:5', 'migrate:6', 'migrate:7']);
  assert.deepEqual(result(r), { role: 'status', text: S44.restore.done });
  assert.deepEqual(r.calls, ['stopSync'], 'the data under the engine was replaced: sync stops');
  r.page.close();
  assert.deepEqual(r.calls, ['stopSync', 'reload']);
});

test('Restore…: a dialog closed before db.restore() resolves true starts the page again at once (sync stopped over a replaced database)', async () => {
  let release: (v: boolean) => void = () => {};
  const r = await rig({ restore: () => new Promise<boolean>((res) => { release = res; }) });
  await r.page.open();
  button(scrims(r)[0]!, 'Restore…').click();
  r.page.close();
  assert.deepEqual(r.calls, [], 'nothing replaced yet: no reload on close');
  release(true);
  await flush();
  assert.deepEqual(r.calls, ['stopSync', 'reload']);
});

test('Restore…: a refused file (unavailable, too_large) shows The backup could not be read. (A4), migrates nothing, keeps the data; a closed dialog shows nothing', async () => {
  for (const code of ['unavailable', 'too_large']) {
    const r = await rig({ restore: async () => { throw Object.assign(new Error('x'), { code }); } });
    seedAll(r.h);
    const before = dump(r.h);
    await r.page.open();
    button(scrims(r)[0]!, 'Restore…').click();
    await flush();
    assert.deepEqual(result(r), { role: 'alert', text: S44.restore.failed });
    assert.deepEqual(r.dbCalls, ['restore']);
    assert.equal(dump(r.h) === before, true);
    r.page.close();
    assert.deepEqual(r.calls, [], 'nothing changed: no reload');
  }
  const r = await rig({ restore: async () => false });
  await r.page.open();
  button(scrims(r)[0]!, 'Restore…').click();
  await flush();
  assert.equal(result(r), null);
  r.page.close();
  assert.deepEqual(r.calls, []);
});

test('busy: while an action runs, a second click starts nothing', async () => {
  let release: (v: boolean) => void = () => {};
  const r = await rig({ backup: () => new Promise<boolean>((res) => { release = res; }) });
  await r.page.open();
  button(scrims(r)[0]!, 'Back up…').click();
  button(scrims(r)[0]!, 'Restore…').click();
  button(scrims(r)[0]!, 'Back up…').click();
  assert.deepEqual(r.dbCalls, ['backup']);
  release(true);
  await flush();
  button(scrims(r)[0]!, 'Restore…').click();
  assert.deepEqual(r.dbCalls, ['backup', 'restore']);
  await flush();
});

// ---- usage and Other plugins ----------------------------------------------------------------------------------------------------
test('usage line from db.usage(); Other plugins follows the four sharing settings (host defaults: totals, stock, jobs on; corporation off) and their change while open', async () => {
  const on = await rig();
  await on.page.open();
  const sec = (r: Rig): string[] => textsOf(byClass(r.root, 'as-sec').find((s) => textsOf(s)[0] === S44.share.title)!);
  const states = (r: Rig): string[] => sec(r).filter((t) => /^[A-Za-z ]+: (on|off)\.$/.test(t));
  assert.equal(textsOf(byClass(on.root, 'as-usage')[0]!)[0], 'Assets uses 212 MB of 1,024 MB on this computer.');
  assert.deepEqual(states(on), ['Totals: on.', 'Stock at places: on.', 'Blueprints and jobs: on.', 'Corporation data: off.']);
  assert.equal(sec(on)[1], S44.share.lead);
  on.h.settings.set('shareOwned', false);
  await flush();
  assert.deepEqual(states(on), ['Totals: off.', 'Stock at places: on.', 'Blueprints and jobs: on.', 'Corporation data: off.']);
  on.h.settings.set('shareStock', false);
  on.h.settings.set('shareIndustry', false);
  await flush();
  assert.deepEqual(states(on), ['Totals: off.', 'Stock at places: off.', 'Blueprints and jobs: off.', 'Corporation data: off.']);
  assert.equal(sec(on)[1], S44.share.leadOff);
  on.h.settings.set('shareCorp', true);
  await flush();
  assert.deepEqual(states(on), ['Totals: off.', 'Stock at places: off.', 'Blueprints and jobs: off.', 'Corporation data: on.']);
  assert.equal(sec(on)[1], S44.share.lead, 'corporation data on is shared: not the all-off lead');
  const off = await rig({ share: false });
  await off.page.open();
  assert.equal(states(off)[0], 'Totals: off.');
  const yes = await rig({ share: true });
  await yes.page.open();
  assert.equal(states(yes)[0], 'Totals: on.');
});

test('S1 Other plugins shows a switch on only for the boolean true: absent (an unchecked stored value) or a non-boolean reads off, as the services refuse; a failing settings.get reads all off', async () => {
  const sec = (r: Rig): string[] => textsOf(byClass(r.root, 'as-sec').find((s) => textsOf(s)[0] === S44.share.title)!);
  const states = (r: Rig): string[] => sec(r).filter((t) => /^[A-Za-z ]+: (on|off)\.$/.test(t));
  const allOff = ['Totals: off.', 'Stock at places: off.', 'Blueprints and jobs: off.', 'Corporation data: off.'];
  const absent = await rig({ settings: {} });
  await absent.page.open();
  assert.deepEqual(states(absent), allOff);
  assert.equal(sec(absent)[1], S44.share.leadOff);
  const odd = await rig({ settings: { shareOwned: 'yes', shareStock: 1, shareIndustry: 'true' } });
  await odd.page.open();
  assert.deepEqual(states(odd), allOff);
  odd.h.settings.set('shareStock', true);
  await flush();
  assert.deepEqual(states(odd), ['Totals: off.', 'Stock at places: on.', 'Blueprints and jobs: off.', 'Corporation data: off.']);
  const failing = await rig();
  failing.h.settings.get = async () => { throw new Error('settings unavailable'); };
  await failing.page.open();
  assert.deepEqual(states(failing), allOff);
});

test('open twice keeps one dialog; close removes it; Esc closes it', async () => {
  const r = await rig();
  await Promise.all([r.page.open(), r.page.open()]);
  assert.equal(scrims(r).length, 1);
  r.page.escape();
  assert.equal(r.page.isOpen, false);
  assert.equal(scrims(r).length, 0);
  await r.page.open();
  r.page.close();
  assert.equal(scrims(r).length, 0);
});

// ---- wiring in main.ts ----------------------------------------------------------------------------------------------------------
/** keydown on the focused element, bubbling through its ancestors and then the document (as test/keyboard.test.ts dispatches it). */
function press(doc: FakeDocument, key: string, mods: { shiftKey?: boolean; ctrlKey?: boolean } = {}): void {
  let stopped = false;
  const target = doc.activeElement!;
  const ev = { type: 'keydown', key, target, defaultPrevented: false, ...mods, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
  for (let n: FakeNode | null = target; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of doc.listeners.get('keydown') ?? []) f(ev as never);
}
async function shellRig(full = false) {
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Aria Vex' }], settings: { hourlyDays: 90, syncPaused: true } });
  const db = h.db as unknown as Record<string, unknown>;
  db.usage = async () => ({ bytes: (full ? 1024 : 212) * MB, quotaBytes: 1024 * MB });
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  let reloads = 0;
  const app = await boot(h, dom.doc, dom.root, { reload: () => { reloads++; } });
  await flush();
  return { h, dom, app, reloads: () => reloads };
}
const dataDlg = (root: FakeNode): FakeNode | undefined => byClass(root, 'as-dlg').find((d) => textsOf(d)[0] === S44.title);

test('wiring: More > Data and backup… opens S44 with the focus on Back up…; Esc closes it and the focus goes back to More; ? does not open S47 over it', async () => {
  const r = await shellRig();
  const more = button(r.dom.root, 'More');
  more.focus();
  more.click();
  button(r.dom.root, 'Data and backup…').click();
  await flush();
  assert.equal(dataDlg(r.dom.root) !== undefined, true, 'More > Data and backup… opens S44');
  assert.equal(textsOf(r.dom.doc.activeElement!).join(''), 'Back up…');
  press(r.dom.doc, '?');
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 1, 'one dialog at a time');
  press(r.dom.doc, 'Escape');
  assert.equal(dataDlg(r.dom.root) === undefined, true, 'Esc closes it');
  assert.equal(r.dom.doc.activeElement === more, true, 'the focus goes back to More');
  r.app.stop();
  assert.equal(r.reloads(), 0);
});

const exportMenus = (root: FakeNode): FakeNode[] => byClass(root, 'as-menu').filter((m) => m.getAttribute('aria-label') === 'Export');

test('wiring: the Export menu and the dialogs are never open together: Ctrl+E over S44 does nothing; ? and More > Data and backup… over the menu do nothing', async () => {
  const r = await shellRig();
  const more = button(r.dom.root, 'More');
  more.focus();
  more.click();
  button(r.dom.root, 'Data and backup…').click();
  await flush();
  assert.equal(dataDlg(r.dom.root) !== undefined, true);
  press(r.dom.doc, 'e', { ctrlKey: true });
  assert.equal(exportMenus(r.dom.root).length, 0, 'Ctrl+E does not open the Export menu over the modal S44');
  press(r.dom.doc, 'Escape');
  assert.equal(dataDlg(r.dom.root) === undefined, true);
  press(r.dom.doc, 'e', { ctrlKey: true });
  assert.equal(exportMenus(r.dom.root).length, 1, 'Ctrl+E opens the menu');
  press(r.dom.doc, '?');
  assert.equal(byClass(r.dom.root, 'as-dlg').length, 0, '? does not open S47 over the menu');
  more.click();
  button(r.dom.root, 'Data and backup…').click();
  await flush();
  assert.equal(dataDlg(r.dom.root) === undefined, true, 'More > Data and backup… does not open S44 over the menu');
  assert.equal(exportMenus(r.dom.root).length, 1);
  r.app.stop();
});

test('wiring: the S41 banner button (database full) opens S44; Delete everything stops sync and reloads through boot', async () => {
  const r = await shellRig(true);
  const banners = byClass(r.dom.root, 'as-banner');
  assert.ok(banners.some((b) => textsOf(b).join(' ').includes(S29.uses('1,024', '1,024'))), 'S29 prune banner shows at 100 %');
  const banner = banners.find((b) => textsOf(b).includes('Data and backup'));
  assert.ok(banner, 'S41 full banner');
  assert.ok(textsOf(banner).join(' ').includes(S41.full('1,024')), 'it is the S41 full text');
  button(banner, 'Data and backup').click();
  await flush();
  const dlg = dataDlg(r.dom.root)!;
  assert.ok(dlg);
  button(dlg, 'Delete everything').click();
  const confirm = byClass(r.dom.root, 'as-dlg').find((d) => d.getAttribute('role') === 'alertdialog')!;
  button(confirm, 'Delete everything').click();
  await flush();
  for (const t of allTables(r.h)) assert.equal(count(r.h, t), 0, `${t} is empty`);
  assert.equal(r.reloads(), 1);
  r.app.stop();
});

/** A running shell (sync on) whose next read matching `stallOn` (once `stall` is set) waits until `release()`. */
async function syncRig() {
  const ROW = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 1, location_id: 60003760, location_flag: 'Hangar', location_type: 'station', is_singleton: false });
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Aria Vex' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(A, { scopes: [SCOPE_ASSETS], assets: [ROW(1000), ROW(1001)] });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const db = h.db as unknown as Record<string, unknown>;
  db.usage = async () => ({ bytes: 212 * MB, quotaBytes: 1024 * MB });
  let stallOn: RegExp | null = null, stalled = false, release: () => void = () => {};
  const held = new Promise<void>((res) => { release = res; });
  const query = h.db.query.bind(h.db);
  h.db.query = async (p) => {
    if (stallOn !== null && stallOn.test(p.sql)) { stalled = true; await held; }
    return query(p);
  };
  // a write named `holdName` (once set) waits until `releaseWrite()`; the log (h.db.writes) records it when it goes on
  let holdName: string | null = null, writeHeld = false, releaseWrite: () => void = () => {};
  const writeGate = new Promise<void>((res) => { releaseWrite = res; });
  const write = h.db.write.bind(h.db);
  h.db.write = async (p, name) => {
    if (holdName !== null && name === holdName) { writeHeld = true; await writeGate; }
    return write(p, name);
  };
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  let reloads = 0;
  const app = await boot(h, dom.doc, dom.root, { reload: () => { reloads++; } });
  for (let t = 0; t < 300_000; t += 1000) await h.clock.advance(1000); // the first sync ends; the shell opens
  assert.equal(app.screen(), 'shell', 'precondition: the shell is open');
  return {
    h, dom, app, ROW, reloads: () => reloads, release: () => release(),
    async stallAt(re: RegExp, kick: () => Promise<unknown>): Promise<void> {
      stallOn = re;
      await kick();
      for (let t = 0; t < 60_000 && !stalled; t += 1000) await h.clock.advance(1000);
      assert.equal(stalled, true, `precondition: a run is stalled at ${String(re)}`);
    },
    releaseWrite: () => releaseWrite(),
    async holdWrite(name: string, kick: () => unknown): Promise<void> {
      holdName = name;
      await kick();
      for (let t = 0; t < 60_000 && !writeHeld; t += 1000) await h.clock.advance(1000);
      assert.equal(writeHeld, true, `precondition: a ${name} write is held`);
    },
    async confirmDeleteAll(): Promise<void> {
      button(dom.root, 'More').click();
      button(dom.root, 'Data and backup…').click();
      await flush();
      button(dataDlg(dom.root)!, 'Delete everything').click();
      await flush();
      button(byClass(dom.root, 'as-dlg').find((d) => d.getAttribute('role') === 'alertdialog')!, 'Delete everything').click();
      await flush();
    },
  };
}

test('wiring: Delete everything waits for an asset run stalled between its count check and its swap; once the run settles every table is empty', async () => {
  const r = await syncRig();
  // the next run sees a changed list: it stages it and stalls at the count check, before its swap
  r.h.esi.account(A, { scopes: [SCOPE_ASSETS], assets: [r.ROW(1000), r.ROW(1001), r.ROW(1002)] });
  await r.stallAt(/count\(\*\) FROM asset_stage/, () => r.app.engine!.syncNow());
  await r.confirmDeleteAll();
  assert.equal(r.h.db.writes.some((w) => w.name === 'data.deleteAll'), false, 'no delete while a run can still write');
  r.release();
  await flush();
  await r.h.clock.advance(1000);
  await flush();
  for (const t of allTables(r.h)) assert.equal(count(r.h, t), 0, `${t} is empty`);
  assert.equal(r.h.db.writes.filter((w) => w.name === 'data.deleteAll').length, 1, 'one delete');
  assert.equal(r.reloads(), 1);
  r.app.stop();
});

test('wiring: a prices run stalled before its prices.replace writes before Delete everything, never after it: no price row survives', async () => {
  const r = await syncRig();
  r.h.esi.prices([{ type_id: 34, average_price: 6, adjusted_price: 6.5 }, { type_id: 35, average_price: 7, adjusted_price: 7.5 }]);
  r.h.clock.jump(2 * 3_600_000); // past the cached book's expiry: the run gets the new book (200, not from the cache)
  await r.stallAt(/SELECT fetched_at FROM price_book/, () => r.app.engine!.tryAgain({ ownerCharId: 0, kind: 'prices', subjectId: 0 }));
  await r.confirmDeleteAll();
  r.release();
  await flush();
  await r.h.clock.advance(1000);
  await flush();
  for (const t of allTables(r.h)) assert.equal(count(r.h, t), 0, `${t} is empty`);
  const names = r.h.db.writes.map((w) => w.name);
  assert.equal(names.lastIndexOf('prices.replace') < names.indexOf('data.deleteAll'), true, 'the run\'s write comes first');
  assert.equal(r.reloads(), 1);
  r.app.stop();
});

test('wiring: Delete everything waits for a retention step held on its write; the delete is sent only after that step settles', async () => {
  const r = await syncRig();
  // a change of hourlyDays while the page is open: one retention step that writes `retention.changed`, then decides
  await r.holdWrite('retention.changed', () => r.h.settings.set('hourlyDays', 30));
  await r.confirmDeleteAll();
  await r.h.clock.advance(1000);
  await flush();
  assert.equal(r.h.db.writes.some((w) => w.name === 'data.deleteAll'), false, 'no delete while the retention step can still write');
  r.releaseWrite();
  await flush();
  await r.h.clock.advance(1000);
  await flush();
  const names = r.h.db.writes.map((w) => w.name);
  assert.equal(names.indexOf('retention.changed') >= 0 && names.indexOf('retention.changed') < names.indexOf('data.deleteAll'), true, names.join(','));
  for (const t of allTables(r.h)) assert.equal(count(r.h, t), 0, `${t} is empty`);
  assert.equal(r.reloads(), 1);
  r.app.stop();
});

test('wiring: Delete everything waits for the Q20 save of the last run-end; no q20:summary or q20:c<n> row survives', async () => {
  const r = await syncRig();
  // a Sync now run ends: its run-end queues the paging summary save, held here after the engine itself is idle
  await r.holdWrite('q20.save', () => r.app.engine!.syncNow());
  await r.confirmDeleteAll();
  await r.h.clock.advance(1000);
  await flush();
  assert.equal(r.h.db.writes.some((w) => w.name === 'data.deleteAll'), false, 'no delete while the Q20 save can still write');
  r.releaseWrite();
  await flush();
  await r.h.clock.advance(1000);
  await flush();
  const names = r.h.db.writes.map((w) => w.name);
  assert.equal(names.lastIndexOf('q20.save') < names.indexOf('data.deleteAll'), true, names.join(','));
  assert.equal(rowsOf(r.h, 'ui_state').length, 0, 'no Q20 summary');
  assert.equal(rowsOf(r.h, 'owner_ref').length, 0, 'no q20:c<n> ref');
  assert.equal(r.reloads(), 1);
  r.app.stop();
});

// ---- the page writers cannot bring back what a delete took ------------------------------------------------------------------
/** A shell with the list's Worker, items in the grid, sync on; writes named `hold` (once set) wait for `release()`. */
async function writerRig() {
  const h = fakeHost({ start: T0, characters: [{ id: A, name: 'Aria Vex' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(A, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  const db = h.db as unknown as Record<string, unknown>;
  db.usage = async () => ({ bytes: 212 * MB, quotaBytes: 1024 * MB });
  let hold: string | null = null, held = false, release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const write = h.db.write.bind(h.db);
  h.db.write = async (p, name) => {
    if (hold !== null && name === hold) { held = true; await gate; }
    return write(p, name);
  };
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  let reloads = 0;
  const app = await boot(h, dom.doc, dom.root, { reload: () => { reloads++; }, list: { createWorker: () => new FakeWorker() } });
  const settle = async (ms = 120_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
  await settle();
  assert.equal(app.screen(), 'shell', 'precondition: the shell is open');
  const btn = (text: string): FakeNode => {
    const b = byClass(dom.root, 'as-btn').find((x) => x.textContent === text);
    if (!b) throw new Error(`no button ${text}`);
    return b;
  };
  return {
    h, dom, app, settle, reloads: () => reloads, held: () => held, release: () => release(),
    holdWrites(name: string): void { hold = name; },
    /** F2 on the grid's row, a price, Save: a `prices.custom.set` write (the store path of the pages). */
    async setCustomPrice(isk: string): Promise<void> {
      byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'F2' });
      await settle(2000);
      elements(byClass(dom.root, 'as-dlg')[0]!).find((e) => e.tagName === 'input')!.value = isk;
      btn('Save').click();
      await settle(2000);
    },
    /** Delete my own data from More > Data and backup…, confirmed. */
    async deleteOwn(): Promise<void> {
      button(dom.root, 'More').click();
      button(dom.root, 'Data and backup…').click();
      await flush();
      button(dataDlg(dom.root)!, S44.deleteOwn.button).click();
      await flush();
      button(byClass(dom.root, 'as-dlg').find((d) => d.getAttribute('role') === 'alertdialog')!, S44.deleteOwn.ok).click();
      await flush();
    },
  };
}

test('wiring: page writers that fire after Delete my own data write nothing back (a custom price through the store, a Worth line through db.write)', async () => {
  const r = await writerRig();
  await r.setCustomPrice('7');
  assert.equal(count(r.h, 'custom_price'), 1, 'precondition: the store path writes');
  await r.deleteOwn();
  assert.equal(r.reloads(), 1);
  assert.equal(count(r.h, 'custom_price'), 0, 'the delete took the price');
  // the page has not started again yet (the host reloads it): its writers still fire
  press(r.dom.doc, 'Escape');
  assert.equal(dataDlg(r.dom.root), undefined, 'precondition: S44 is closed');
  await r.setCustomPrice('9');
  byClass(r.dom.root, 'as-tab')[2]!.click(); // Worth
  await r.settle(2000);
  const wallet = byClass(r.dom.root, 'as-btn').find((b) => b.textContent.startsWith('Wallet'));
  assert.ok(wallet, 'precondition: the Worth line buttons are drawn');
  wallet.click();
  await r.settle(2000);
  assert.equal(count(r.h, 'custom_price'), 0, 'no custom price comes back');
  const kept = rowsOf(r.h, 'ui_state').map((x) => String(x.key)).filter((k) => k !== 'q20:summary');
  assert.equal(kept.join(','), '', 'no layout row comes back (the Q20 summary may stay)');
  r.app.stop();
});

test('wiring: Delete my own data waits for a page write already sent; once it settles the delete takes its row', async () => {
  const r = await writerRig();
  r.holdWrites('prices.custom.set');
  await r.setCustomPrice('7');
  assert.equal(r.held(), true, 'precondition: the custom price write is in flight');
  await r.deleteOwn();
  await r.settle(2000);
  assert.equal(r.h.db.writes.some((w) => w.name === 'data.deleteOwn'), false, 'no delete while the page write can still land');
  r.release();
  await flush();
  await r.settle(2000);
  assert.equal(count(r.h, 'custom_price'), 0, 'the delete ran after the write and took its row');
  assert.equal(r.reloads(), 1);
  r.app.stop();
});
