// S22, the corporation scope. Reads the world a synced fake host leaves (corpWorld: two synthetic corporations, ids 9_990_000_001 and up,
// placeholder names) through pages/corp-feed.ts and drives the scope controller: the menu entries and their states, a corporation as a tab's scope (and what is stored),
// the fallback with the S20 line, Read with, Clear its data after the confirm, and Allow corporation data (one request, exactly the six scopes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORP_A, CORP_B, MEMBER_A, MEMBER_B, READER_A, STANDBY_A, T0 } from './helpers/corp-rig.js';
import { SCOPE_ASSETS } from './fakes/esi.js';
import { createScopeController, parseScopeValue, resolveScope, scopeLabel, scopeValue, type ScopeController } from '../src/pages/scope-state.js';
import { readCorporations } from '../src/pages/corp-feed.js';
import { CORP_SCOPES } from '../src/logic/corp.js';
import { createShell } from '../src/view/shell.js';
import { S20, S22 } from '../src/strings.js';
import { byClass, elements, makeDom, type FakeNode } from './fakes/dom.js';

import { CORP_ALL as ALL, IDS, NPC_CORP, n, plain, rig, type Rig } from './helpers/corp-rig.js';

function controller(r: Rig, over: Partial<Parameters<typeof createScopeController>[0]> = {}) {
  const { doc } = makeDom();
  const shell = createShell(doc, { clock: r.h.clock });
  const queue: Promise<unknown>[] = [];
  const notes: (string | null)[] = [];
  const changed: string[][] = [];
  let refreshed = 0;
  const c: ScopeController = createScopeController({
    doc, store: r.store, characters: r.h.characters, clock: r.h.clock, shell, holders: () => [], isDead: () => false, busy: () => false,
    queue: (f) => { const p = Promise.resolve().then(f).then(() => undefined, () => undefined); queue.push(p); return p; },
    changed: (v) => changed.push([...v]), note: (t) => notes.push(t), permissions: r.h.permissions, dataChanged: () => { refreshed++; }, ...over,
  });
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.all(queue.splice(0)); };
  return { doc, shell, c, notes, changed, settle, refreshed: () => refreshed };
}
const items = (node: FakeNode): FakeNode[] => elements(node).filter((x) => ['menuitemradio', 'menuitem'].includes(x.getAttribute('role') ?? ''));
const entry = (menu: FakeNode, text: string): FakeNode => items(menu).find((x) => x.textContent.startsWith(text))!;
const openMenu = async (t: ReturnType<typeof controller>): Promise<FakeNode> => { await t.c.openMenu('items'); return byClass(t.shell.root, 'as-menu')[0]!; };

test('the world: the reader, a corporation with no role, the standby order; an NPC corporation and a corporation without a name are never listed', async () => {
  const r = await rig();
  const w = await readCorporations(r.store, r.chars, false);
  assert.deepEqual(w.entries.map((e) => [e.id, e.name, e.state, e.reader?.id ?? null]), [[CORP_A, 'Testcorp Alpha', 'read', READER_A], [CORP_B, 'Testcorp Beta', 'needs_director', null]]);
  assert.deepEqual(w.entries[0]!.enabled.map((e) => [e.id, e.reader]), [[READER_A, true], [STANDBY_A, false], [MEMBER_A, false]]);
  // an NPC corporation and a corporation with no stored name
  r.h.db.raw.prepare(`UPDATE corp_link SET corporation_id = ? WHERE owner_char_id = ?`).run(NPC_CORP, MEMBER_B);
  assert.deepEqual((await readCorporations(r.store, r.chars, false)).entries.map((e) => e.id), [CORP_A]);
  r.h.db.raw.prepare(`DELETE FROM entity_name WHERE entity_id = ?`).run(CORP_A);
  assert.deepEqual((await readCorporations(r.store, r.chars, false)).entries.map((e) => e.id), []);
});

test('states: off without data, gone with rows kept, and declined reads every corporation as off (or gone) whatever the roles say', async () => {
  const r = await rig();
  // nobody of CORP_B is enabled: its roles job is not `ok`
  r.h.db.raw.prepare(`UPDATE sync_state SET state = 'scope_missing' WHERE kind = 'roles' AND owner_char_id = ?`).run(MEMBER_B);
  const off = (await readCorporations(r.store, r.chars, false)).entries.find((e) => e.id === CORP_B)!;
  assert.deepEqual([off.state, off.dataAt], ['off', null]);
  // CORP_A has rows (read at some time): with nobody enabled it is gone, with the time of the newest read
  r.h.db.raw.prepare(`UPDATE sync_state SET state = 'scope_missing' WHERE kind = 'roles'`).run();
  const gone = (await readCorporations(r.store, r.chars, false)).entries.find((e) => e.id === CORP_A)!;
  assert.equal(gone.state, 'gone');
  assert.ok(gone.dataAt !== null && gone.dataAt >= T0);
  r.h.db.raw.prepare(`UPDATE sync_state SET state = 'ok' WHERE kind = 'roles'`).run();
  const dec = await readCorporations(r.store, r.chars, true);
  assert.deepEqual(dec.entries.map((e) => [e.id, e.state]), [[CORP_A, 'gone'], [CORP_B, 'off']]);
});

test('the menu lists the corporations; All reads All characters and corporations; a corporation as the scope is stored as a corp ref, never an id in ui_state', async () => {
  const r = await rig();
  const t = controller(r);
  await t.c.load(r.chars);
  assert.equal(t.c.label('items'), S22.all);
  const menu = await openMenu(t);
  assert.equal(entry(menu, 'Corp: Testcorp Alpha').textContent, 'Corp: Testcorp Alpha · read by Test Pilot 9990000901');
  assert.equal(entry(menu, 'Corp: Testcorp Beta').getAttribute('aria-disabled'), 'true');
  entry(menu, 'Corp: Testcorp Alpha').click();
  await t.settle();
  assert.equal(t.c.label('items'), 'Corp: Testcorp Alpha');
  assert.deepEqual(t.c.members('items'), [CORP_A]);
  assert.deepEqual(t.changed.at(-1), ['items']);
  const ui = r.h.db.raw.prepare(`SELECT value FROM ui_state WHERE key = 'scope:items'`).get() as { value: string };
  assert.equal(ui.value, 'corp');
  const refs = r.h.db.raw.prepare(`SELECT owner_char_id, holder_kind, holder_id FROM owner_ref WHERE ref = 'scope:tab:items' ORDER BY owner_char_id`).all();
  assert.deepEqual(plain(refs), [READER_A, STANDBY_A, MEMBER_A].map((o) => ({ owner_char_id: o, holder_kind: 'corp', holder_id: CORP_A })));
  assert.ok(!JSON.stringify(r.h.db.raw.prepare(`SELECT * FROM ui_state`).all()).includes(String(CORP_A)), 'P3: the corporation id is in owner_ref only');
  // a new controller (the next session) reads it back
  const t2 = controller(r);
  await t2.c.load(r.chars);
  assert.equal(t2.c.label('items'), 'Corp: Testcorp Alpha');
  assert.deepEqual(t2.c.members('items'), [CORP_A]);
  assert.equal(t2.c.label('tree'), S22.all, 'the other tabs keep their own scope');
});

test('a corporation scope whose corporation lost its reader and rows falls back to All once, with the S20 line; with a reader again it is back to what was stored', async () => {
  const r = await rig();
  const t = controller(r);
  await t.c.load(r.chars);
  entry(await openMenu(t), 'Corp: Testcorp Alpha').click();
  await t.settle();
  // nobody is enabled and the rows are gone
  r.h.db.raw.prepare(`UPDATE sync_state SET state = 'scope_missing' WHERE kind = 'roles'`).run();
  r.h.db.raw.prepare(`DELETE FROM sync_state WHERE kind LIKE 'corp\\_%' ESCAPE '\\'`).run();
  const t2 = controller(r);
  await t2.c.load(r.chars);
  await t2.settle();
  assert.equal(t2.c.members('items'), null);
  assert.deepEqual(t2.notes, [S20.fallback('Corp: Testcorp Alpha')]);
  assert.equal(r.h.db.raw.prepare(`SELECT value FROM ui_state WHERE key = 'scope:items'`).get()?.value, 'all');
  assert.equal(n(r, `owner_ref WHERE ref = 'scope:tab:items'`), 0);
});

test('Read with: the choice sets the reader flag and the reader gets its jobs; a character that cannot read is kept out by the next reader choice, as the engine decides', async () => {
  const r = await rig();
  const t = controller(r);
  await t.c.load(r.chars);
  const menu = await openMenu(t);
  entry(menu, 'Corp: Testcorp Alpha').focus();
  entry(menu, 'Corp: Testcorp Alpha').fire('keydown', { key: 'ArrowRight' } as never);
  const sub = byClass(t.shell.root, 'as-menu')[1]!;
  assert.deepEqual(items(sub).map((x) => [x.textContent, x.getAttribute('aria-checked')]), [['Test Pilot 9990000901', 'true'], ['Test Pilot 9990000902', 'false'], ['Test Pilot 9990000903', 'false']]);
  items(sub)[1]!.click();
  await t.settle();
  const readers = r.h.db.raw.prepare(`SELECT owner_char_id FROM corp_link WHERE corporation_id = ? AND is_reader = 1`).all(CORP_A);
  assert.deepEqual(plain(readers), [{ owner_char_id: STANDBY_A }]);
  assert.ok(n(r, `sync_state WHERE owner_char_id = ${STANDBY_A} AND kind = 'corp_assets' AND subject_id = ${CORP_A}`) === 1);
  assert.equal(t.refreshed(), 1);
  assert.equal((await readCorporations(r.store, r.chars, false)).entries[0]!.reader!.id, STANDBY_A);
});

test('Clear its data: nothing before the yes, Cancel deletes nothing, Clear data deletes only that corporation and the page hears of it', async () => {
  const r = await rig();
  r.h.db.raw.prepare(`UPDATE sync_state SET state = 'scope_missing' WHERE kind = 'roles'`).run(); // nobody enabled: CORP_A is gone, with its rows
  const rows = (): number => n(r, `asset WHERE holder_kind = 'corp' AND holder_id = ${CORP_A}`);
  const before = rows();
  assert.ok(before > 0);
  const t = controller(r, { settle: () => r.engine.idle() });
  await t.c.load(r.chars);
  let menu = await openMenu(t);
  assert.match(entry(menu, 'Corp: Testcorp Alpha').textContent, /no longer readable, data from /);
  items(menu).find((x) => x.textContent === S22.clear)!.click();
  await t.settle();
  const dlg = byClass(t.shell.root, 'as-dlg')[0]!;
  assert.equal(elements(dlg).find((x) => x.tagName === 'h2')!.textContent, S22.confirm('Corp: Testcorp Alpha'));
  assert.match(byClass(dlg, 'as-help')[0]!.textContent, /^Its assets, orders, jobs and wallets, read until .+, are deleted from this computer\.$/);
  assert.equal(rows(), before, 'nothing is deleted while the dialog is open');
  elements(dlg).find((x) => x.textContent === 'Cancel')!.click();
  await t.settle();
  assert.equal(rows(), before, 'Cancel deletes nothing');
  menu = await openMenu(t);
  items(menu).find((x) => x.textContent === S22.clear)!.click();
  await t.settle();
  elements(byClass(t.shell.root, 'as-dlg')[0]!).find((x) => x.textContent === S22.clearData)!.click();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await t.settle();
  assert.equal(rows(), 0);
  assert.equal(n(r, `sync_state WHERE kind LIKE 'corp\\_%' ESCAPE '\\' AND subject_id = ${CORP_A}`), 0);
  assert.equal(t.refreshed(), 1);
  assert.ok(n(r, `corp_link WHERE corporation_id = ${CORP_A}`) > 0, 'the links stay');
});

test('declined: the entries read as off without help, the action Allow corporation data makes exactly one request with exactly the six scopes; granted, the action is gone', async () => {
  const r = await rig();
  r.h.permissions.decline(...ALL.filter((s) => s !== SCOPE_ASSETS));
  const t = controller(r);
  await t.c.load(r.chars);
  const menu = await openMenu(t);
  assert.equal(byClass(menu, 'as-mhelp').length, 0, 'no help text');
  assert.ok(entry(menu, 'Corp: Testcorp Beta').textContent.endsWith('corporation data is off for its characters'));
  assert.match(entry(menu, 'Corp: Testcorp Alpha').textContent, /no longer readable, data from /, 'rows kept from before: Clear its data stays on offer');
  items(menu).find((x) => x.textContent === S22.allow)!.click();
  await t.settle();
  assert.equal(r.h.permissions.requests.length, 1);
  assert.deepEqual([...r.h.permissions.requests[0]!].sort(), [...CORP_SCOPES].sort());
  // granted now: the next menu has no action and no `declined` text
  const menu2 = await openMenu(t);
  assert.equal(items(menu2).filter((x) => x.textContent === S22.allow).length, 0);
  assert.ok(!entry(menu2, 'Corp: Testcorp Beta').textContent.includes('data is off'));
});

test('no corporation at all: the section is hidden and All reads All characters', async () => {
  const r = await rig();
  r.h.db.raw.prepare(`DELETE FROM entity_name`).run();
  const t = controller(r);
  await t.c.load(r.chars);
  assert.equal(t.c.label('items'), S20.all);
  const menu = await openMenu(t);
  assert.equal(byClass(menu, 'as-menu-h').filter((x) => x.textContent === S22.corporations).length, 0);
});

test('stored value: corp round-trips; resolve names the corporation and checks it', () => {
  assert.equal(scopeValue(parseScopeValue('corp')), 'corp');
  const w = { chars: [], groups: [], saved: [], tab: { ids: [], n: 0, corp: 5 }, corps: [{ id: 5, name: 'Sample Holdings', state: 'read' as const }] };
  const x = resolveScope({ kind: 'corp' }, w);
  assert.deepEqual([x.members, x.label, x.checked, x.fallback], [[5], 'Corp: Sample Holdings', 'corp:5', null]);
  assert.equal(scopeLabel({ kind: 'corp', name: 'Sample Holdings' }), 'Corp: Sample Holdings');
  const lost = resolveScope({ kind: 'corp' }, { ...w, corps: [{ id: 5, name: 'Sample Holdings', state: 'off' as const }] });
  assert.equal(lost.members, null);
  assert.equal(lost.fallback, S20.fallback('Corp: Sample Holdings'));
  assert.equal(resolveScope({ kind: 'corp' }, { ...w, corps: [] }).fallback, S20.fallback('1 character'));
});

// ---- the failover line (S22 frame 2): between the sync line and the prices line, worded with the names, gone when the next cycle begins
import { statusModel, type StatusInput } from '../src/logic/statusline.js';
import { statusFeed } from '../src/pages/status-feed.js';
import type { EngineEvent } from '../src/sync/events.js';

test('the status model puts the failover line between the sync line and the prices line, and nowhere else', () => {
  const i: StatusInput = {
    rows: [{ ownerCharId: 1, kind: 'assets', subjectId: 1, state: 'ok', nextDueAt: T0 + 3_600_000, lastOkAt: T0, lastTryAt: T0, errorCode: null, errorNote: null }],
    price: { fetchedAt: T0, nextDueAt: T0 + 1, errorCode: null }, names: new Map([[1, 'Aster Quill']]), now: T0 + 60_000, basis: 'utc', timeZone: 'UTC', staleHours: 6,
    syncPaused: false, cycle: null, running: new Set(), upToDate: null,
    failover: { corporation: 'Sample Holdings', now: 'Brennik Sol', old: 'Aster Quill' },
  };
  assert.deepEqual(statusModel(i).lines.map((l) => l.id), ['sync', 'failover', 'prices']);
  assert.equal(statusModel(i).lines[1]!.text, 'Corp: Sample Holdings is now read by Brennik Sol: Aster Quill lost the role.');
  assert.deepEqual(statusModel({ ...i, failover: null }).lines.map((l) => l.id), ['sync', 'prices']);
});

test('the feed keeps the last reader change by name until the next cycle begins', async () => {
  const r = await rig();
  const eng = { snapshot: () => ({ cycle: null, pluginPausedUntil: null, guardUntil: null }) } as never;
  const feed = statusFeed(r.h, r.store, eng);
  const ev = (e: EngineEvent): void => { feed.onEvent(e, false); };
  assert.equal((await feed.input()).failover, null);
  ev({ type: 'reader-change', job: { ownerCharId: STANDBY_A, kind: 'corp_assets', subjectId: CORP_A }, from: READER_A, to: STANDBY_A });
  assert.deepEqual((await feed.input()).failover, { corporation: 'Testcorp Alpha', now: 'Test Pilot 9990000902', old: 'Test Pilot 9990000901' });
  ev({ type: 'cycle-start', characters: 4 });
  assert.equal((await feed.input()).failover, null);
});
