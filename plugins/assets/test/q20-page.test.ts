// The command `sync-report` on the page: the summary is kept in `ui_state` (key `q20:summary`) after every run, the command saves the report
// as a text file through the host's `files` namespace, and the status line says how it went. A failure of either never touches the sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { Q20_STATUS, openQ20 } from '../src/pages/q20-page.js';
import { EventBus } from '../src/sync/events.js';
import type { HostPort } from '../src/ports.js';
import { fakeHost, type FakeHost } from './fakes/host.js';
import { SCOPE_ASSETS, SCOPE_STRUCTURES, type EsiAssetRow } from './fakes/esi.js';
import { makeDom, byClass, type FakeNode } from './fakes/dom.js';
import { textsOf } from './helpers/boards.js';
import { SQ20 } from '../src/strings.js';
import { openStore, type Store } from '../src/store/store.js';
import type { Statement } from '../src/store/queries.js';
import { Q20Collector } from '../src/sync/q20.js';
import { T0, pressStart } from './helpers/rig.js';

const ROW = (id: number): EsiAssetRow => ({ item_id: id, type_id: 34, quantity: 1, location_id: 60003760, location_flag: 'Hangar', location_type: 'station', is_singleton: false });
const status = (root: FakeNode): string => textsOf(byClass(root, 'as-status')[0]!).join(' | ');
const settle = async (h: FakeHost, ms = 300_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };

interface Saved { suggestedName: string; text: string; extensions?: string[] }
interface Rig {
  h: FakeHost; host: HostPort; fire(id: string): void; saved: Saved[]; dom: ReturnType<typeof makeDom>;
  /** A user gesture in the page: a key press (`repeat`, `key` as the DOM has them) or a mouse press. The listeners are called the way the browser does. */
  key(init?: { key?: string; repeat?: boolean }): void; press(): void;
}

async function rig(o: { save?: () => Promise<boolean>; failSummaryWrite?: boolean; withFiles?: boolean; h?: FakeHost } = {}): Promise<Rig & { app: Awaited<ReturnType<typeof boot>> }> {
  const h = o.h ?? fakeHost({ start: T0, characters: [{ id: 90000001, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  if (!o.h) {
    h.esi.account(90000001, { scopes: [SCOPE_ASSETS, SCOPE_STRUCTURES], assets: [ROW(1), ROW(2), ROW(3)] });
    h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
    await openStore(h.db);
    await pressStart(h);
  }
  const saved: Saved[] = [];
  let handler: ((c: { id: string }) => void) | null = null;
  const db: HostPort['db'] = {
    migrate: (p) => h.db.migrate(p),
    query: (p) => h.db.query(p),
    write: (p, name) => (o.failSummaryWrite && p.statements.some((s) => s.params?.includes('q20:summary')) ? Promise.reject(Object.assign(new Error('disk full'), { code: 'unavailable' })) : h.db.write(p, name)),
    usage: () => h.db.usage(),
  };
  const host: HostPort = {
    esi: h.esi, db, data: h.data, characters: h.characters, settings: h.settings, clock: h.clock, rand: h.rand,
    commands: { onCommand: (f) => { handler = f; } },
    ...(o.withFiles === false ? {} : { files: { saveText: async (p) => { saved.push(p); return (o.save ?? (async () => true))(); } } }),
  };
  const dom = makeDom();
  const app = await boot(host, dom.doc, dom.root);
  const emit = (type: string, init: object): void => { for (const f of dom.doc.listeners.get(type) ?? []) f({ type, target: dom.root, defaultPrevented: false, preventDefault() { throw new Error('the gesture must not be cancelled'); }, ...init }); };
  return {
    h, host, saved, dom, app, fire: (id) => handler?.({ id }),
    key: (init = {}) => emit('keydown', { key: 'a', repeat: false, ...init }),
    press: () => emit('pointerdown', {}),
  };
}

const pending = (r: Rig): boolean => status(r.dom.root).includes(SQ20.pending);

test('sync-report saves the report as assets-sync-report-<date>.txt and says so in the status line', async () => {
  const r = await rig();
  await settle(r.h);
  r.fire('sync-report');
  r.key();
  await settle(r.h, 2000);
  assert.equal(r.saved.length, 1);
  const s = r.saved[0]!;
  assert.match(s.suggestedName, /^assets-sync-report-\d{4}-\d{2}-\d{2}\.txt$/);
  assert.deepEqual(s.extensions, ['txt']);
  assert.match(s.text, /^c1$/m);
  assert.match(s.text, /Hangar 3/);
  assert.ok(!s.text.includes('Dask Morrow') && !s.text.includes('90000001'));
  assert.ok(status(r.dom.root).includes(Q20_STATUS.saved), status(r.dom.root));
  r.app.stop();
});

test('the status message goes away after a while; the sync lines stay', async () => {
  const r = await rig();
  await settle(r.h);
  r.fire('sync-report');
  r.key();
  await settle(r.h, 2000);
  assert.ok(status(r.dom.root).includes(Q20_STATUS.saved));
  await settle(r.h, 20_000);
  assert.ok(!status(r.dom.root).includes(Q20_STATUS.saved), status(r.dom.root));
  assert.match(status(r.dom.root), /Synced at/);
  r.app.stop();
});

test('the user cancels the dialog: a quiet message, no failure', async () => {
  const r = await rig({ save: async () => false });
  await settle(r.h);
  r.fire('sync-report');
  r.key();
  await settle(r.h, 2000);
  assert.ok(status(r.dom.root).includes(Q20_STATUS.cancelled), status(r.dom.root));
  r.app.stop();
});

test('the host refuses the save (no gesture): the failure message, and the sync goes on', async () => {
  const r = await rig({ save: async () => { throw Object.assign(new Error('no user gesture'), { code: 'not_permitted' }); } });
  await settle(r.h);
  r.fire('sync-report');
  r.key();
  await settle(r.h, 2000);
  assert.ok(status(r.dom.root).includes(Q20_STATUS.failed), status(r.dom.root));
  assert.equal(r.app.screen(), 'shell');
  r.app.stop();
});

test('no files namespace on the host: the failure message', async () => {
  const r = await rig({ withFiles: false });
  await settle(r.h);
  r.fire('sync-report');
  r.key();
  await settle(r.h, 2000);
  assert.ok(status(r.dom.root).includes(Q20_STATUS.failed), status(r.dom.root));
  r.app.stop();
});

test('another command id does not save a report (sync-now has its own tests: sync-now-command.test.ts)', async () => {
  const r = await rig();
  await settle(r.h);
  r.fire('some-other-command');
  await settle(r.h, 2000);
  assert.equal(r.saved.length, 0);
  r.app.stop();
});

// The palette is another window, so the page has no gesture when the command arrives; the save waits for the next gesture in the page.
test('F6: the command shows the message and does not save; the next key press saves once with the report and the default name', async () => {
  const r = await rig();
  await settle(r.h);
  r.fire('sync-report');
  await settle(r.h, 2000);
  assert.equal(r.saved.length, 0);
  assert.ok(pending(r), status(r.dom.root));
  r.key();
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1);
  assert.match(r.saved[0]!.suggestedName, /^assets-sync-report-\d{4}-\d{2}-\d{2}\.txt$/);
  assert.match(r.saved[0]!.text, /Hangar 3/);
  assert.ok(status(r.dom.root).includes(Q20_STATUS.saved) && !pending(r), status(r.dom.root));
  r.key();
  r.press();
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1, 'the pending state is cleared: no second save');
  r.app.stop();
});

test('F6: an auto-repeat key press and a lone modifier or Tab do not save; a mouse press does', async () => {
  const r = await rig();
  await settle(r.h);
  r.fire('sync-report');
  r.key({ repeat: true });
  for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'Tab']) r.key({ key });
  await settle(r.h, 100);
  assert.equal(r.saved.length, 0);
  assert.ok(pending(r));
  r.press();
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1);
  r.app.stop();
});

test('F6: the pending save expires after 60 s and the message goes with it', async () => {
  const r = await rig();
  await settle(r.h);
  r.fire('sync-report');
  await settle(r.h, 30_000);
  assert.ok(pending(r), 'still shown after 30 s (longer than the usual 10 s note)');
  await settle(r.h, 31_000);
  assert.ok(!pending(r), status(r.dom.root));
  r.key();
  await settle(r.h, 100);
  assert.equal(r.saved.length, 0);
  r.app.stop();
});

test('F6: a second command while pending does not save twice', async () => {
  const r = await rig();
  await settle(r.h);
  r.fire('sync-report');
  r.fire('sync-report');
  r.key();
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1);
  r.key();
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1);
  r.app.stop();
});

test('F6: a gesture within the last 900 ms lets the command save at once', async () => {
  const r = await rig();
  await settle(r.h);
  r.press();
  await r.h.clock.advance(500);
  r.fire('sync-report');
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1);
  assert.ok(!pending(r));
  await r.h.clock.advance(1000);
  r.fire('sync-report');
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1, 'a gesture 1 s old is too old: waits');
  assert.ok(pending(r));
  r.app.stop();
});

test('F6: a failing save after the gesture shows the failed text and clears the pending state', async () => {
  const r = await rig({ save: async () => { throw Object.assign(new Error('no user gesture'), { code: 'not_permitted' }); } });
  await settle(r.h);
  r.fire('sync-report');
  r.key();
  await settle(r.h, 100);
  assert.ok(status(r.dom.root).includes(Q20_STATUS.failed) && !pending(r), status(r.dom.root));
  r.key();
  await settle(r.h, 100);
  assert.equal(r.saved.length, 1);
  r.app.stop();
});

test('F4: the summary is rewritten only when it changed (a run-end that changes nothing writes nothing)', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 5, name: 'A' }] });
  const store = await openStore(h.db);
  const q = await openQ20(h, store);
  const bus = new EventBus();
  q.attach(bus);
  const job = { ownerCharId: 5, kind: 'assets', subjectId: 5 } as const;
  const writes = (): number => h.db.writes.filter((w) => w.name === 'q20.save').length;
  bus.emit({ type: 'run-start', job });
  bus.emit({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  await q.flush();
  assert.equal(writes(), 1);
  for (const kind of ['prices', 'asset_names', 'structures'] as const) bus.emit({ type: 'run-end', job: { ownerCharId: kind === 'prices' ? 0 : 5, kind, subjectId: 0 }, result: 'ok', state: 'ok', errorCode: null });
  await q.flush();
  assert.equal(writes(), 1, 'nothing changed: no rewrite');
  bus.emit({ type: 'run-start', job });
  bus.emit({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  await q.flush();
  assert.equal(writes(), 2, 'a new run changed it');
});

test('F4: a failed save is tried again at the next run-end', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 5, name: 'A' }] });
  const store = await openStore(h.db);
  const q = await openQ20(h, store);
  const bus = new EventBus();
  q.attach(bus);
  const job = { ownerCharId: 5, kind: 'assets', subjectId: 5 } as const;
  const stored = (): number => (h.db.raw.prepare("SELECT COUNT(*) c FROM ui_state WHERE key = 'q20:summary'").get() as { c: number }).c;
  h.db.failNext({ match: 'q20.save', code: 'unavailable' });
  bus.emit({ type: 'run-start', job });
  bus.emit({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  await q.flush();
  assert.equal(stored(), 0);
  bus.emit({ type: 'run-end', job: { ownerCharId: 5, kind: 'structures', subjectId: 0 }, result: 'ok', state: 'ok', errorCode: null });
  await q.flush();
  assert.equal(stored(), 1, 'the unsaved state is written by the next run-end');
});

test('the summary is written to ui_state after a run; a new session starts from it', async () => {
  const r = await rig();
  await settle(r.h);
  r.app.stop();
  const row = r.h.db.raw.prepare("SELECT value FROM ui_state WHERE key = 'q20:summary'").get() as { value: string } | undefined;
  assert.ok(row, 'the row exists');
  const summary = JSON.parse(row.value) as { v: number; runs: { outcome: string; totalRows: number }[] };
  assert.equal(summary.v, 2);
  assert.ok(!row.value.includes('90000001'), 'P3: the local row holds no character id');
  assert.deepEqual(r.h.db.raw.prepare("SELECT owner_char_id, ref, holder_kind, holder_id FROM owner_ref WHERE ref LIKE 'q20:%'").all().map((x) => ({ ...(x as object) })),
    [{ owner_char_id: 90000001, ref: 'q20:c1', holder_kind: 'char', holder_id: 90000001 }], 'the index map is an owned row of the character');
  assert.equal(summary.runs[0]!.outcome, 'ok');
  assert.equal(summary.runs[0]!.totalRows, 3);
  const r2 = await rig({ h: r.h });
  r2.fire('sync-report');
  r2.key();
  await settle(r2.h, 2000);
  assert.match(r2.saved[0]!.text, /3 rows/);
  r2.app.stop();
});

test('a failing summary write never affects the sync', async () => {
  const r = await rig({ failSummaryWrite: true });
  await settle(r.h);
  assert.match(status(r.dom.root), /Synced at/);
  const n = r.h.db.raw.prepare("SELECT count(*) AS n FROM asset").get() as { n: number };
  assert.equal(n.n, 3);
  const u = r.h.db.raw.prepare("SELECT count(*) AS n FROM ui_state WHERE key = 'q20:summary'").get() as { n: number };
  assert.equal(u.n, 0);
  r.app.stop();
});

test('P3 / 9.2: the host purges a character (owner_ref included): the next session drops its runs and rewrites the summary', async () => {
  const h = fakeHost({ start: T0, characters: [{ id: 5, name: 'A' }, { id: 6, name: 'B' }] });
  const store = await openStore(h.db);
  const q = await openQ20(h, store);
  const bus = new EventBus();
  q.attach(bus);
  for (const id of [5, 6]) {
    const job = { ownerCharId: id, kind: 'assets', subjectId: id } as const;
    bus.emit({ type: 'run-start', job });
    bus.emit({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  }
  await q.flush();
  const summary = (): { runs: { char: number }[] } => JSON.parse((h.db.raw.prepare("SELECT value FROM ui_state WHERE key = 'q20:summary'").get() as { value: string }).value);
  assert.deepEqual(summary().runs.map((r) => r.char), [1, 2]);
  h.db.raw.prepare('DELETE FROM owner_ref WHERE owner_char_id = 5').run(); // the host's per-owner delete; the page is not told
  const q2 = await openQ20(h, store); // the host still lists both characters: only the owned map says who is gone
  await q2.flush();
  assert.deepEqual(q2.collector.slots(), [0, 6], 'c2 keeps its index');
  assert.deepEqual(summary().runs.map((r) => r.char), [2], 'the stored summary lost the runs of the purged character at once');
  const q3 = await openQ20(h, store);
  assert.deepEqual(q3.collector.ownerIds(), [6]);
  assert.equal(q3.collector.summary().runs.length, 1);
});

// A v1 summary named its character ids inside `ui_state`. Its migration to v2 and the pruning against the host's list go in one write,
// and an id the host does not list (or a list that cannot be read) never reaches the owned index map.
const v1Row = (ids: number[]): string => {
  const col = new Q20Collector({ now: () => T0, version: '1' });
  for (const id of ids) {
    const job = { ownerCharId: id, kind: 'assets', subjectId: id } as const;
    col.onEvent({ type: 'run-start', job });
    col.onEvent({ type: 'run-end', job, result: 'ok', state: 'ok', errorCode: null });
  }
  return JSON.stringify({ ...JSON.parse(JSON.stringify(col.summary())), v: 1, ids });
};
async function v1Rig(ids: number[], characters: { id: number; name: string }[]): Promise<{ h: FakeHost; store: Store; saves: Statement[][] }> {
  const h = fakeHost({ start: T0, characters });
  const inner = await openStore(h.db);
  h.db.raw.prepare('INSERT INTO ui_state (key, value) VALUES (?, ?)').run('q20:summary', v1Row(ids));
  const saves: Statement[][] = [];
  const store: Store = { all: (q) => inner.all(q), pages: (q) => inner.pages(q), write: (name, st) => { if (name === 'q20.save') saves.push(st); return inner.write(name, st); } };
  return { h, store, saves };
}
const stored = (h: FakeHost): { raw: string; s: { v: number; runs: { char: number }[] } } => {
  const raw = (h.db.raw.prepare("SELECT value FROM ui_state WHERE key = 'q20:summary'").get() as { value: string }).value;
  return { raw, s: JSON.parse(raw) };
};
const mapRows = (h: FakeHost): string[] => h.db.raw.prepare("SELECT owner_char_id, ref FROM owner_ref WHERE ref LIKE 'q20:%' ORDER BY ref").all().map((x) => { const r = x as { owner_char_id: number; ref: string }; return `${r.owner_char_id}@${r.ref}`; });
const mapIds = (saves: Statement[][]): number[] => saves.flatMap((st) => st.filter((x) => x.sql.startsWith('INSERT INTO owner_ref')).map((x) => Number(x.params[0])));

test('P3: openQ20 migrates a v1 summary in one q20.save write: v2 without ids in ui_state, the index map in owner_ref', async () => {
  const { h, store, saves } = await v1Rig([5, 6], [{ id: 5, name: 'A' }, { id: 6, name: 'B' }]);
  const q = await openQ20(h, store);
  await q.flush();
  assert.equal(saves.length, 1, 'one write');
  assert.ok(saves[0]!.some((x) => x.params[0] === 'q20:summary'), 'the summary is in that write');
  assert.deepEqual(mapIds(saves), [5, 6], 'the index map is in the same write');
  const { raw, s } = stored(h);
  assert.equal(s.v, 2);
  assert.ok(!('ids' in s), raw);
  assert.deepEqual(s.runs.map((r) => r.char), [1, 2]);
  assert.deepEqual(mapRows(h), ['5@q20:c1', '6@q20:c2']);
});

test('P3 / 9.2: a v1 id the host no longer lists is pruned before the first write and never reaches owner_ref', async () => {
  const { h, store, saves } = await v1Rig([5, 7], [{ id: 5, name: 'A' }]);
  const q = await openQ20(h, store);
  await q.flush();
  assert.equal(saves.length, 1, 'the migration and the pruning are one write');
  assert.deepEqual(mapIds(saves), [5], 'no write ever named the unlisted id');
  assert.deepEqual(mapRows(h), ['5@q20:c1']);
  assert.deepEqual(stored(h).s.runs.map((r) => r.char), [1], 'the runs of the unlisted character went with it');
});

test('P3 / 9.2: characters.list() fails during a v1 migration: no unconfirmed id is stored, their runs are dropped', async () => {
  const { h, store, saves } = await v1Rig([5, 7], [{ id: 5, name: 'A' }]);
  const host = { clock: h.clock, files: h.files, characters: { list: async (): Promise<{ id: number; name: string }[]> => { throw Object.assign(new Error('host busy'), { code: 'unavailable' }); } } };
  const q = await openQ20(host, store);
  await q.flush();
  assert.deepEqual(mapIds(saves), [], 'no owner_ref row for an id the host did not confirm');
  assert.deepEqual(mapRows(h), []);
  assert.deepEqual(q.collector.ownerIds(), []);
  const { raw, s } = stored(h);
  assert.equal(s.v, 2);
  assert.equal(s.runs.length, 0, raw);
});

test('P3: characters.list() fails with a v2 summary and its owned map: the stored ids stay and nothing is rewritten', async () => {
  const { h, store, saves } = await v1Rig([5, 6], [{ id: 5, name: 'A' }, { id: 6, name: 'B' }]);
  await (await openQ20(h, store)).flush();
  assert.equal(saves.length, 1);
  const host = { clock: h.clock, files: h.files, characters: { list: async (): Promise<{ id: number; name: string }[]> => { throw new Error('host busy'); } } };
  const q = await openQ20(host, store);
  await q.flush();
  assert.deepEqual(q.collector.slots(), [5, 6]);
  assert.equal(saves.length, 1, 'no rewrite');
  assert.deepEqual(mapRows(h), ['5@q20:c1', '6@q20:c2']);
});

test('9.2: at load, an id of the owned map the host no longer lists is dropped with its runs in one write', async () => {
  const { h, store, saves } = await v1Rig([5, 6], [{ id: 5, name: 'A' }, { id: 6, name: 'B' }]);
  await (await openQ20(h, store)).flush();
  h.characters.set([{ id: 6, name: 'B' }]);
  const q = await openQ20(h, store);
  await q.flush();
  assert.deepEqual(q.collector.slots(), [0, 6], 'c2 keeps its index');
  assert.equal(saves.length, 2, 'one write for the migration, one for the pruning');
  assert.deepEqual(mapRows(h), ['6@q20:c2']);
  assert.deepEqual(stored(h).s.runs.map((r) => r.char), [2]);
});
