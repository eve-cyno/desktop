// App wiring: the app, prefs and settings.
// API pinned here (src/app/app.ts):
//   createApp(deps: AppDeps): App       AppDeps: engine, openStore(), characters?, esi?, dataapi?, files?, clipboard?, storage?, settings, commands?, visibility, clock, online(), copy(), now?, newId?
//   App: start(), stop(), settled(), state(): AppState, subscribe(fn) -> unsubscribe, tree(), editor(), runCommand(id)
//        expand(key), collapse(key), togglePick(id), clearPicks(), openRow(row), newFit(hull, name), refreshCharacter(id), alsoIn(row)
//        searchType(text), searchSubmit(), saveCommunity(fitId, 'community' | 'local')
//        importOpen(), importRead(text), importFile(), importRun(target), importCancel(), importClose(), importChip()
//        refreshAll(), refreshKeyed(), importDiff(collectionId), importApply()
//        copyEft(item), exportFits(items, name), backup(), restore(), reminderLater()
//   AppState: library { kind: opening | ready | empty | failed, text }, full, offline, fits, characters { kind, text, list }, status (the status line), reminder, picks, notice,
//             focus, newFitRequested, importDialog { kind }, chip, lastCharacter, search { view, community }, backend
//   prefs.ts: loadPrefs(storage), savePrefs(storage, prefs) for `ui:v1`; settings.ts: readSettings(settings) -> { communitySearch, autoRefreshEsi, backupReminderDays }
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineClient, EngineState, EsiFitting } from '../src/engine/types.js';
import type { DataApiResult } from '@eve-cyno/plugin-api';
import { createFakeEngine, type FakeEngine } from '../src/engine/fake.js';
import { createIdbStore } from '../src/store/idb.js';
import type { LibraryStore } from '../src/store/types.js';
import type { Draft, LibraryRow } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { createTreeModel } from '../src/logic/tree.js';
import { createApp, pageCopy, type App, type AppDeps } from '../src/app/app.js';
import { FakeDocument } from './fakedom.js';
import { PENDING_HASH_VERSION } from '../src/logic/editor.js';
import { loadPrefs, savePrefs } from '../src/app/prefs.js';
import { readSettings } from '../src/app/settings.js';
import { manualClock, T0 } from './clock.js';
import { daOk, fakeCharacters, fakeClipboard, fakeCommands, fakeDataApi, fakeEsi, fakeFiles, fakeSettings, fakeStorage, fakeVisibility, esiOk, esiRejects, recorder, CHARS } from './fakes.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { backends } from './harness.js';
import { fakeFiles as storeFiles, localEntry, esiEntry, collectionEntry } from './storefixtures.js';

const RIFTER = ['[Rifter, Rifter Test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
const PLAIN = ['[Rifter, Plain Rifter]', '', '1MN Afterburner II', ''].join('\n');
const A = CHARS[0]!;

interface Rig {
  app: App; engine: EngineClient; clock: ReturnType<typeof manualClock>; esi: ReturnType<typeof fakeEsi>; characters: ReturnType<typeof fakeCharacters>;
  settings: ReturnType<typeof fakeSettings>; visibility: ReturnType<typeof fakeVisibility>; storage: ReturnType<typeof fakeStorage>; commands: ReturnType<typeof fakeCommands>;
  files: ReturnType<typeof fakeFiles>; dataapi: ReturnType<typeof fakeDataApi>; clipboard: ReturnType<typeof fakeClipboard>; idb: ReturnType<typeof fakeIdb>;
  rec: ReturnType<typeof recorder>; store: () => LibraryStore; copied: string[]; online: { v: boolean }; storeFiles: ReturnType<typeof storeFiles>;
}

async function esiFitting(engine: EngineClient, id: number, eft: string): Promise<EsiFitting> {
  const p = (await engine.parse(eft)).fits[0]!;
  const e = await engine.toEsi(p.fit, p.name, '');
  return { fitting_id: id, ...(e.body as object) } as EsiFitting;
}

interface Opts {
  engine?: EngineClient; noCharacters?: boolean; granted?: typeof CHARS; settings?: Record<string, unknown>; openFails?: boolean; noStore?: boolean; visible?: 'visible' | 'hidden';
  noEsi?: boolean; noDataApi?: boolean; noStorage?: boolean; budget?: AppDeps['budget']; backend?: 'standin'; listFails?: boolean; putFails?: string; charactersOpen?: (a: unknown) => Promise<unknown>;
}
async function rig(o: Opts = {}): Promise<Rig> {
  installIdbGlobals();
  const clock = manualClock(); const rec = recorder();
  const engine = o.engine ?? createFakeEngine();
  const idb = fakeIdb(); const sf = storeFiles();
  let opened: LibraryStore | null = null;
  const esi = fakeEsi(rec); const characters = fakeCharacters(o.granted ?? CHARS, rec); const settings = fakeSettings(o.settings ?? {}, rec);
  const visibility = fakeVisibility(o.visible ?? 'visible'); const storage = fakeStorage(rec); const commands = fakeCommands(rec);
  const files = fakeFiles(clock, rec); const dataapi = fakeDataApi(rec); const clipboard = fakeClipboard(clock, rec);
  const online = { v: true }; const copied: string[] = [];
  let n = 0;
  const deps: AppDeps = {
    engine,
    async openStore() {
      if (o.noStore) return null;
      if (o.openFails) idb.failOpen({ name: 'UnknownError' });
      const s = createIdbStore({ idb: idb.factory, files: sf, engine, now: () => new Date(clock.now()).toISOString() });
      await s.open(); opened = s;
      if (o.putFails) s.put = async () => { throw Object.assign(new Error(`put: ${o.putFails}`), { code: o.putFails }); };   // every write is refused with this code
      return s;
    },
    ...(o.noCharacters ? {} : { characters: o.charactersOpen ? { ...characters, open: o.charactersOpen } as never : o.listFails ? { ...characters, list: async () => { throw Object.assign(new Error('down'), { code: 'internal' }); } } : characters }), ...(o.noEsi ? {} : { esi }), ...(o.noDataApi ? {} : { dataapi }), files, clipboard, ...(o.noStorage ? {} : { storage }),
    settings, commands, visibility, clock, online: () => online.v, copy: (text) => { copied.push(text); return true; },
    now: () => new Date(clock.now()), newId: () => `id-${++n}`, ...(o.budget ? { budget: o.budget } : {}),
  };
  const app = createApp(deps);
  return { app, engine, clock, esi, characters, settings, visibility, storage, commands, files, dataapi, clipboard, idb, rec, store: () => opened!, copied, online, storeFiles: sf };
}

async function ready(o: Opts = {}): Promise<Rig> { const r = await rig(o); await r.app.start(); await r.app.settled(); return r; }
async function importLocal(r: Rig, text = RIFTER): Promise<void> {
  await r.app.importOpen();
  await r.app.importRead(text);
  await r.app.importRun({ kind: 'local' });
  await r.app.settled();
}
const kinds = (r: Rig): string[] => r.app.tree()!.flatten().map((x) => `${x.node?.kind}:${x.node?.label}`);
async function localRows(r: Rig): Promise<LibraryRow[]> { return (await r.store().rows({ root: 'local', limit: 100 })).rows; }

describe('library machine (5.1)', () => {
  test('opening, then empty (LB-1) when there are no rows', async () => {
    const r = await rig();
    const seen: string[] = [];
    r.app.subscribe(() => seen.push(r.app.state().library.kind));
    assert.equal(r.app.state().library.kind, 'opening');
    assert.equal(r.app.state().library.text, t('fm.lb.2.sr'));
    assert.ok(r.app.state().status.text.startsWith('… fits'), 'N: no "0 fits" while the library is read');
    await r.app.start(); await r.app.settled();
    assert.equal(r.app.state().library.kind, 'empty');
    assert.ok(seen.includes('empty'));
    assert.equal(r.app.state().fits, 0);
  });
  test('the first put leaves empty', async () => {
    const r = await ready();
    await importLocal(r);
    assert.equal(r.app.state().library.kind, 'ready');
    assert.equal(r.app.state().fits, 1);
  });
  test('a store that cannot be opened -> failed (LB-20)', async () => {
    const r = await rig({ openFails: true }); await r.app.start();
    assert.deepEqual([r.app.state().library.kind, r.app.state().library.text], ['failed', t('fm.lb.20')]);
  });
  test('no store at all -> failed (LB-20)', async () => {
    const r = await rig({ noStore: true }); await r.app.start();
    assert.equal(r.app.state().library.kind, 'failed');
    assert.equal(r.app.state().backend, null);
  });
  test('root and folder labels come from strings.ts (fm.tr.*)', async () => {
    const r = await ready();
    const labels = r.app.tree()!.roots().map((n) => n.label);
    assert.deepEqual(labels, ['characters', 'corporation', 'alliance', 'community', 'local'].map((k) => t(`fm.tr.${k}` as 'fm.tr.local')));
    await r.app.expand('root:local');
    assert.ok(kinds(r).includes(`folder:${t('fm.tr.drafts')}`) && kinds(r).includes(`folder:${t('fm.tr.unfiled')}`));
  });
  test('LB-19: a full store shows a banner, the library stays ready, the next good write clears it', async () => {
    const r = await ready();
    await importLocal(r);
    r.idb.setQuota('commit');
    await r.app.importOpen(); await r.app.importRead(PLAIN); await r.app.importRun({ kind: 'local' });
    assert.ok(r.app.state().full);
    assert.match(r.app.state().full!.text, /library is full/);
    assert.equal(r.app.state().library.kind, 'ready');
    r.idb.setQuota(false);
    await r.app.importOpen(); await r.app.importRead(PLAIN); await r.app.importRun({ kind: 'local' });
    assert.equal(r.app.state().full, null);
  });
});

describe('characters root and the ESI refresh (5.1)', () => {
  test('LB-3 not granted, LB-4 none, else one owner per character', async () => {
    assert.equal((await ready({ noCharacters: true })).app.state().characters.kind, 'notGranted');
    assert.equal((await ready({ noCharacters: true })).app.state().characters.text, t('fm.lb.3'));
    const none = await ready({ granted: [] });
    assert.deepEqual([none.app.state().characters.kind, none.app.state().characters.text], ['none', t('fm.lb.4')]);
    const some = await ready();
    assert.equal(some.app.state().characters.kind, 'list');
    assert.deepEqual(some.app.state().characters.list.map((c) => [c.id, c.state.kind]), CHARS.map((c) => [c.id, 'notRead']));
  });
  test('the first expand of an owner reads ESI once; a second expand does not', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.expand('root:characters');
    await r.app.expand(`owner:char:${A.id}`);
    await r.app.settled();
    assert.equal(r.app.state().characters.list[0]!.state.kind, 'live');
    assert.equal(r.rec.calls.filter((c) => c.ns === 'esi').length, 1);
    r.app.collapse(`owner:char:${A.id}`); await r.app.expand(`owner:char:${A.id}`);
    assert.equal(r.rec.calls.filter((c) => c.ns === 'esi').length, 1);
    assert.equal(r.app.state().fits, 1);
  });
  test('carry 2: ESI rows get hullName and hullClass through engine.itemInfo', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    const row = (await r.store().rows({ root: 'characters', limit: 10 })).rows[0]!;
    assert.deepEqual([row.hullName, row.hullClass], ['Rifter', 'Frigate']);
  });
  test('carry 3: module names reach the index, so local search by module name finds ESI and imported fits', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    await importLocal(r, PLAIN);
    await r.app.searchType('afterburner');
    const names = r.app.state().search.view.groups.flatMap((g) => g.items.map((i) => `${g.root}:${i.row.name}`)).sort();
    assert.deepEqual(names, ['characters:Rifter Test', 'local:Plain Rifter']);
    await r.app.searchType('autocannon');
    assert.deepEqual(r.app.state().search.view.groups.flatMap((g) => g.items.map((i) => i.row.name)), ['Rifter Test']);
  });
  test('7: the search results follow the library: an import after the query adds its match without typing again', async () => {
    const r = await ready();
    await r.app.searchType('afterburner');
    assert.deepEqual(r.app.state().search.view.groups, []);
    await importLocal(r, PLAIN); await r.app.settled();
    assert.deepEqual(r.app.state().search.view.groups.flatMap((g) => g.items.map((i) => `${g.root}:${i.row.name}`)), ['local:Plain Rifter']);
    assert.equal(r.app.state().search.view.state, 'local', 'the state of the search stays');
  });
  test('GP-M5: owner:<character name> finds that character\'s fits, in any case', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    await importLocal(r, PLAIN);
    await r.app.searchType(`owner:${A.name.toUpperCase()}`);
    assert.deepEqual(r.app.state().search.view.groups.flatMap((g) => g.items.map((i) => `${g.root}:${i.row.name}`)), ['characters:Rifter Test']);
    await r.app.searchType('owner:Nobody Atall');
    assert.deepEqual(r.app.state().search.view.groups.flatMap((g) => g.items.map((i) => i.row.name)), []);
  });
  test('LB-6 busy and LB-5 reauth come through; the last good list is kept', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id);
    r.esi.scriptAll(esiRejects('not_permitted'));
    await r.app.refreshCharacter(A.id);
    assert.equal(r.app.state().characters.list[0]!.state.kind, 'reauth');
    assert.equal(r.app.state().fits, 1);
  });
  test('carry 1: after a refresh reaches live, drafts made from a changed in-game fit get Base changed; unchanged ones do not', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER), await esiFitting(r.engine, 12, PLAIN)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    await r.app.expand('root:characters'); await r.app.expand(`owner:char:${A.id}`);
    const rows = (await r.store().rows({ root: 'characters', limit: 10 })).rows;
    const changing = rows.find((x) => x.name === 'Rifter Test')!; const steady = rows.find((x) => x.name === 'Plain Rifter')!;
    const burner = (await r.engine.searchItems({ query: '1MN Afterburner II', limit: 1 })).items[0]!.typeId;
    for (const row of [changing, steady]) {
      await r.app.openRow(row);
      assert.deepEqual(await r.app.editor()!.addModule(burner), { ok: true });
      await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    }
    assert.equal((await r.store().origins.list()).length, 2);
    assert.equal((await localRows(r)).filter((x) => x.kind === 'draft').length, 2);
    assert.ok((await localRows(r)).every((x) => !x.badges.some((b) => b.kind === 'baseChanged')));
    const edited = await esiFitting(r.engine, 11, RIFTER.replace('1MN Afterburner II', 'Warp Scrambler II'));
    r.esi.scriptAll(esiOk([edited, await esiFitting(r.engine, 12, PLAIN)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    const drafts = (await localRows(r)).filter((x) => x.kind === 'draft');
    const flagged = drafts.filter((d) => d.badges.some((b) => b.kind === 'baseChanged')).map((d) => d.name);
    assert.deepEqual(flagged, ['Rifter Test']);
    const body = await r.store().body(drafts.find((d) => d.name === 'Rifter Test')!.id) as { baseChanged: boolean };
    assert.equal(body.baseChanged, true);
  });
  test('carry 5: the refresh timer obeys visibility and the autoRefreshEsi setting', async () => {
    const r = await ready({ settings: { autoRefreshEsi: 10 } });
    r.esi.scriptAll(esiOk([]));
    const calls = (): number => r.rec.calls.filter((c) => c.ns === 'esi').length;
    r.visibility.set('hidden'); await r.clock.advance(10 * 60_000);
    assert.equal(calls(), 0);
    r.visibility.set('visible'); await r.clock.advance(10 * 60_000);
    assert.equal(calls(), CHARS.length);
    r.settings.set('autoRefreshEsi', 0); await r.clock.flush();
    await r.clock.advance(60 * 60_000);
    assert.equal(calls(), CHARS.length);
  });
  test('LB-10: offline when ESI answers unavailable for everyone, the data API has not answered, and the browser is offline', async () => {
    const r = await ready();
    r.online.v = false;
    r.esi.scriptAll(esiRejects('unavailable'));
    await r.app.refreshAll(); await r.app.settled();
    assert.equal(r.app.state().offline, true);
    r.online.v = true; await r.app.refreshAll(); await r.app.settled();
    assert.equal(r.app.state().offline, false);
  });
  test('LB-10 is not shown when the data API answered with results', async () => {
    const r = await ready();
    await importLocal(r);
    await r.app.searchType('rifter'); await r.app.searchSubmit();
    r.online.v = false; r.esi.scriptAll(esiRejects('unavailable'));
    await r.app.refreshAll(); await r.app.settled();
    assert.equal(r.app.state().offline, false);
  });
});

describe('import dialog machine (5.1)', () => {
  test('edit -> preview -> importing -> done', async () => {
    const r = await ready();
    assert.equal(r.app.state().importDialog.kind, 'closed');
    await r.app.importOpen(); assert.equal(r.app.state().importDialog.kind, 'edit');
    await r.app.importRead(RIFTER);
    assert.equal(r.app.state().importDialog.kind, 'preview');
    const run = r.app.importRun({ kind: 'local' });
    assert.equal(r.app.state().importDialog.kind, 'importing');
    await run;
    assert.equal(r.app.state().importDialog.kind, 'done');
    r.app.importClose(); assert.equal(r.app.state().importDialog.kind, 'closed');
  });
  test('IM-7 and IM-4 keep the dialog in edit with the message', async () => {
    const r = await ready(); await r.app.importOpen();
    await r.app.importRead('this is not a fit');
    assert.deepEqual([r.app.state().importDialog.kind, r.app.state().importDialog.error], ['edit', t('fm.im.7')]);
    await r.app.importRead('x'.repeat(1048577));
    assert.equal(r.app.state().importDialog.error, t('fm.im.4'));
  });
  test('IM-13: Cancel while importing rolls back and ends in cancelled', async () => {
    const r = await ready(); await r.app.importOpen(); await r.app.importRead(RIFTER);
    const run = r.app.importRun({ kind: 'local' });
    r.app.importCancel(); await run;
    assert.equal(r.app.state().importDialog.kind, 'cancelled');
    assert.equal(r.app.state().fits, 0);
  });
  test('FM-M5: Cancel while reading aborts the read: the dialog closes and the engine gets no further call', async () => {
    const base = createFakeEngine(); let open!: () => void; const gate = new Promise<void>((res) => { open = res; }); let infoCalls = 0;
    const engine: FakeEngine = { ...base, parse: async (text) => { const r = await base.parse(text); await gate; return r; }, itemInfo: async (ids) => { infoCalls++; return base.itemInfo(ids); } };
    const r = await ready({ engine }); const before = infoCalls;
    await r.app.importOpen();
    const read = r.app.importRead(RIFTER);
    assert.equal(r.app.state().importDialog.kind, 'reading');
    r.app.importCancel();
    assert.equal(r.app.state().importDialog.kind, 'closed');
    open(); await read;
    assert.equal(r.app.state().importDialog.kind, 'closed', 'the aborted read does not reopen the dialog');
    assert.equal(infoCalls, before);
  });
  test('FM-M3: a failed run says why: full -> LB-19, unavailable -> LB-20, too_large and any other code -> IM-14', async () => {
    const said = async (code: string): Promise<string | undefined> => {
      const r = await ready({ putFails: code }); await r.app.importOpen(); await r.app.importRead(RIFTER);
      await r.app.importRun({ kind: 'local' });
      const d = r.app.state().importDialog; assert.equal(d.kind, 'preview', `${code}: the dialog stays on the preview`);
      if (code === 'full') assert.equal(d.error, r.app.state().full?.text, 'full: the text the library bar shows');
      return d.error;
    };
    assert.match((await said('full'))!, /^Cannot save: the library is full/);
    assert.equal(await said('unavailable'), t('fm.lb.20'));
    assert.equal(await said('too_large'), t('fm.im.14'));
    assert.equal(await said('timeout'), t('fm.im.14'));
    assert.equal(t('fm.im.14'), 'The fits could not be saved. Nothing was added.');
  });
  test('Opus review: a failed Apply says why (full -> LB-19, unavailable -> LB-20, else IM-14), reloads the tree and rejects nothing', async () => {
    const said = async (code: string) => {
      const r = await ready();
      await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'corporation', label: 'Doctrines' });
      const col = (await r.store().collections.list())[0]!;
      await r.app.importOpen(); await r.app.importRead(`${RIFTER}\n\n${PLAIN}`);
      await r.app.importDiff(col.id);
      const s = r.store(); let counts = 0; const real = s.counts.bind(s);
      s.counts = async () => { counts++; return real(); };
      s.put = async () => { throw Object.assign(new Error(`put: ${code}`), { code }); };
      await r.app.importApply();                                                  // must not reject
      await r.app.settled();
      const d = r.app.state().importDialog;
      assert.equal(d.kind, 'diff', `${code}: the dialog stays on the diff`);
      assert.ok(counts >= 1, `${code}: the tree was reloaded`);
      if (code === 'full') assert.equal(d.error, r.app.state().full?.text);
      return d.error;
    };
    assert.match((await said('full'))!, /^Cannot save: the library is full/);
    assert.equal(await said('unavailable'), t('fm.lb.20'));
    assert.equal(await said('timeout'), t('fm.im.14'));
  });
  test('Opus review of the fit manager package, Minor 5: an Apply error with no code says IM-14, not "could not be opened"', async () => {
    const r = await ready();
    await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'corporation', label: 'Doctrines' });
    const col = (await r.store().collections.list())[0]!;
    await r.app.importOpen(); await r.app.importRead(`${RIFTER}\n\n${PLAIN}`);
    await r.app.importDiff(col.id);
    r.store().put = async () => { throw new Error('put failed with no code'); };
    await r.app.importApply(); await r.app.settled();
    assert.equal(r.app.state().importDialog.error, t('fm.im.14'));
  });
  test('Opus review follow-up: an import error with no code during the read-and-save run says IM-14, not "could not be opened"', async () => {
    const r = await ready();
    await r.app.importOpen(); await r.app.importRead(RIFTER);
    r.store().put = async () => { throw new Error('put failed with no code'); };
    await r.app.importRun({ kind: 'corporation', label: 'Doctrines' }); await r.app.settled();
    assert.equal(r.app.state().importDialog.error, t('fm.im.14'));
  });
  test('an invalid target (Corporation without a label) stays in preview', async () => {
    const r = await ready(); await r.app.importOpen(); await r.app.importRead(RIFTER);
    await r.app.importRun({ kind: 'corporation' });
    assert.equal(r.app.state().importDialog.kind, 'preview');
  });
  test('Open file reads inside the click; IM-5 and IM-6 keep edit; cancel changes nothing', async () => {
    const r = await ready(); await r.app.importOpen();
    r.files.queueOpen(RIFTER);
    await r.files.click(() => r.app.importFile());
    assert.equal(r.app.state().importDialog.kind, 'preview');
    await r.app.importOpen();
    r.files.queueOpen({ reject: 'too_large' });
    await r.files.click(() => r.app.importFile());
    assert.deepEqual([r.app.state().importDialog.kind, r.app.state().importDialog.error], ['edit', t('fm.im.5')]);
    r.files.queueOpen(null);
    await r.files.click(() => r.app.importFile());
    assert.equal(r.app.state().importDialog.kind, 'edit');
  });
  test('Open file without a click credit (not_permitted) says so, not IM-6', async () => {
    const r = await ready(); await r.app.importOpen();
    await r.app.importFile();                                                    // outside r.files.click: the host refuses
    assert.deepEqual([r.app.state().importDialog.kind, r.app.state().importDialog.error], ['edit', t('fm.im.file.notPermitted')]);
  });
  test('the clipboard chip opens the dialog with its text', async () => {
    const r = await ready();
    r.clipboard.setEnabled(true); await r.app.start();
    r.clipboard.emit(RIFTER);
    assert.equal(r.app.state().chip?.name, 'Rifter Test');
    await r.app.importChip();
    assert.equal(r.app.state().importDialog.kind, 'preview');
  });
  test('Re-import into a collection shows the diff and Apply marks it done', async () => {
    const r = await ready();
    await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'corporation', label: 'Doctrines' });
    const col = (await r.store().collections.list())[0]!;
    await r.app.importOpen(); await r.app.importRead(RIFTER.replace('1MN Afterburner II', 'Warp Scrambler II').replace('Rifter Test', 'Rifter Test'));
    await r.app.importDiff(col.id);
    assert.equal(r.app.state().importDialog.kind, 'diff');
    assert.equal(r.app.state().importDialog.diff?.changed, 1);
    await r.app.importApply();
    assert.equal(r.app.state().importDialog.kind, 'done');
  });
});

describe('carry 4 and search session', () => {
  test('"Also in N": the same design in two places shows the badge in the tree and app.alsoIn', async () => {
    const r = await ready();
    await importLocal(r);
    await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'corporation', label: 'Fleet' });
    await r.app.settled();
    await r.app.expand('root:local'); await r.app.expand('root:corporation'); await r.app.expand(`folder:@unfiled`);
    const fleet = (await r.store().collections.list())[0]!;
    await r.app.expand(`coll:${fleet.id}`);
    const fitNodes = r.app.tree()!.flatten().filter((x) => x.node?.kind === 'fit');
    assert.equal(fitNodes.length, 2);
    for (const f of fitNodes) assert.ok(f.node!.badges.some((b) => b.kind === 'alsoIn'), 'badge on ' + f.node!.label);
    const row = (await localRows(r))[0]!;
    assert.equal((await r.app.alsoIn(row))?.text, t('fm.bd.alsoIn', { n: 1 }));
  });
  test('community search runs only on Enter, maps hits to community rows and keeps the local ones', async () => {
    const r = await ready();
    await importLocal(r);
    await r.app.searchType('gila');
    assert.equal(r.rec.calls.filter((c) => c.ns === 'dataapi' && c.method === 'call').length, 0);
    await r.app.searchSubmit();
    const groups = r.app.state().search.view.groups;
    assert.deepEqual(groups.map((g) => g.root), ['community']);
    assert.equal(groups[0]!.items.length, 3);
    assert.equal(r.app.state().search.community, null);
  });
  test('SR-12: community search off -> no data API call, notice', async () => {
    const r = await ready({ settings: { communitySearch: false } });
    await importLocal(r);
    await r.app.searchType('rifter'); await r.app.searchSubmit();
    assert.equal(r.rec.calls.filter((c) => c.ns === 'dataapi' && c.method === 'call').length, 0);
    assert.equal(r.app.state().search.view.notice, t('fm.sr.12'));
    assert.equal(r.app.state().status.community, t('fm.st.1.community.off'));
    r.settings.set('communitySearch', true); await r.clock.flush();
    await r.app.searchSubmit();
    assert.equal(r.rec.calls.filter((c) => c.ns === 'dataapi' && c.method === 'call').length, 1);
  });
  test('SR-4 quota is kept as the community outcome (countdown) and nothing is listed', async () => {
    const r = await ready();
    r.dataapi.script('list_fits', daOk({ ok: false, reason: 'quota', retryAfterSec: 30, message: 'quota' } as never));
    await r.app.searchType('gila'); await r.app.searchSubmit();
    assert.equal(r.app.state().search.community?.kind, 'quota');
    assert.match(r.app.state().status.community, /paused/);
  });
  test('FM-C1: Save of a community fit asks the engine for its hashes in one call', async () => {
    const base = createFakeEngine(); const calls: string[] = [];
    const engine: EngineClient = { ...base, hash: async (f, p) => { calls.push('hash'); return base.hash(f, p); } };
    const r = await ready({ engine });
    r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-gila-001', ship_name: 'Rifter', name: 'Synthetic Gila Alpha', tags: ['pve'], source: 'workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0', eft: PLAIN, attribution: { source: 'Fixture Workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0' } }] }, attribution: [] } as never));
    calls.length = 0;
    await r.app.saveCommunity('fx-gila-001', 'community');
    assert.deepEqual(calls, ['hash']);
    const row = (await r.store().rows({ root: 'community', limit: 10 })).rows[0]!;
    assert.equal(row.designKey, (await base.hash((await base.parse(PLAIN)).fits[0]!.fit)).designKey);
  });
  test('SR-11: Save copies a community fit into the library; attribution stays', async () => {
    const r = await ready();
    r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-gila-001', ship_name: 'Rifter', name: 'Synthetic Gila Alpha', tags: ['pve'], source: 'workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0', eft: PLAIN, attribution: { source: 'Fixture Workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0' } }] }, attribution: [] } as never));
    await r.app.saveCommunity('fx-gila-001', 'community');
    const row = (await r.store().rows({ root: 'community', limit: 10 })).rows[0]!;
    assert.deepEqual([row.provenance.author, row.provenance.license, row.provenance.ref], ['Fixture Author One', 'Test License 1.0', { kind: 'dataapi', fitId: 'fx-gila-001' }]);
    await r.app.saveCommunity('fx-gila-001', 'local');
    assert.equal((await localRows(r)).length, 1);
  });
});

describe('ST-1 status line', () => {
  test('counts, ESI, community, engine', async () => {
    const r = await ready();
    await importLocal(r);
    let s = r.app.state().status;
    assert.equal(s.n, 1);
    assert.equal(s.esi, t('fm.st.1.esi', { ok: 0 }));
    assert.equal(s.community, t('fm.st.1.community.trial'));
    assert.equal(s.engine, t('fm.st.1.engine.ready'));
    assert.equal(s.text, t('fm.st.1', { n: 1, esi: s.esi, community: s.community, engine: s.engine }));
    r.esi.script(A.id, esiOk([])); r.esi.script(CHARS[1]!.id, esiRejects('not_permitted')); r.esi.script(CHARS[2]!.id, esiOk([]));
    await r.app.refreshAll(); await r.app.settled();
    s = r.app.state().status;
    assert.equal(s.esi, t('fm.st.1.esi.reauth.one', { ok: 2, r: 1 }));
    assert.equal(s.esi, '2 read, 1 needs re-authorisation');   // 76: the singular, as the status line shows it
    r.dataapi.setKeyed(true); await r.app.refreshKeyed();
    assert.equal(r.app.state().status.community, t('fm.st.1.community.key'));
  });
  test('T11.8 ES-1/ES-3: "reading {done} of {total}" while the refresh runs, coalesced to about one a second; the button state follows; "{ok} read" after', async () => {
    const r = await ready();
    r.esi.script(A.id, esiOk([])); r.esi.script(CHARS[1]!.id, esiRejects('not_permitted')); r.esi.script(CHARS[2]!.id, esiOk([]));
    assert.equal(r.app.state().refreshing, false);
    const seen: Array<{ esi: string; text: string; refreshing: boolean }> = [];
    r.app.subscribe(() => { const s = r.app.state(); seen.push({ esi: s.status.esi, text: s.status.text, refreshing: s.refreshing }); });
    await r.app.refreshAll(); await r.app.settled();
    const reading = seen.filter((x) => x.refreshing);
    assert.ok(reading.length > 0, 'the refresh was visible');
    assert.equal(reading[0]!.esi, t('fm.st.1.esi.reading', { done: 0, total: 3 }));
    assert.equal(reading[0]!.text, t('fm.st.1', { n: 0, esi: reading[0]!.esi, community: t('fm.st.1.community.trial'), engine: t('fm.st.1.engine.ready') }));
    const counts = new Set(reading.map((x) => /^reading (\d+) of/.exec(x.esi)![1]));
    assert.ok(counts.size <= 2, `coalesced: ${[...counts].join(', ')}`);
    for (const x of reading) assert.match(x.esi, /^reading \d of 3/);
    const end = seen.at(-1)!;
    assert.equal(end.refreshing, false);
    assert.equal(end.esi, t('fm.st.1.esi.reauth.one', { ok: 2, r: 1 }));
    assert.equal(r.app.state().refreshing, false);
  });
  test('T11.8: a coalesced figure catches up after a second and counts the characters that need re-authorisation', async () => {
    const r = await ready();
    r.esi.script(A.id, esiOk([])); r.esi.script(CHARS[1]!.id, esiRejects('not_permitted')); r.esi.script(CHARS[2]!.id, esiOk([]));
    const seen: string[] = [];
    r.app.subscribe(() => { const s = r.app.state(); if (s.refreshing) seen.push(s.status.esi); });
    const run = r.app.refreshAll();
    await run;
    // the refresh is over in microtasks; the trailing timer must not fire after the end (a stale "reading" never appears once idle)
    await r.clock.advance(2000);
    assert.equal(r.app.state().refreshing, false);
    assert.doesNotMatch(r.app.state().status.esi, /reading/);
    assert.ok(seen.length > 0);
  });
  test('engine word: starting, stopped, and stopped when there is no engine (ED-5); demo text for the fake', async () => {
    let state: EngineState = 'starting'; const fns: Array<(s: EngineState) => void> = [];
    const base = createFakeEngine();
    const engine: EngineClient = { ...base, state: () => state, onState: (fn) => { fns.push(fn); return () => undefined; } };
    const r = await ready({ engine });
    assert.equal(r.app.state().status.engine, t('fm.st.1.engine.starting'));
    state = 'ready'; fns.forEach((f) => f('ready'));
    assert.equal(r.app.state().status.engine, t('fm.st.1.engine.ready'));
    state = 'stopped'; fns.forEach((f) => f('stopped'));
    assert.equal(r.app.state().status.engine, t('fm.st.1.engine.stopped'));
    state = 'absent'; fns.forEach((f) => f('absent'));
    assert.equal(r.app.state().status.engine, t('fm.st.1.engine.stopped'));
    assert.equal(r.app.state().status.demo, t('fm.st.demo'));
  });
});

describe('LB-21 backup reminder (development store only)', () => {
  test('never backed up -> the never text; Later hides it; a backup clears it', async () => {
    const r = await ready({ settings: { backupReminderDays: 14 } });
    await importLocal(r);
    assert.equal(r.app.state().reminder?.text, t('fm.lb.21.never'));
    r.app.reminderLater();
    assert.equal(r.app.state().reminder, null);
    r.settings.set('backupReminderDays', 7); await r.clock.flush(); await r.app.settled();
    assert.ok(r.app.state().reminder);
    const session = await r.app.backup();
    while ((await session.next()) !== 'done') { /* each step is a gesture; the fake store needs none */ }
    await r.app.settled();
    assert.equal(r.app.state().reminder, null);
  });
  test('due again after the reminder days; 0 and an absent setting mean never', async () => {
    const r = await ready({ settings: { backupReminderDays: 14 } });
    await importLocal(r);
    const session = await r.app.backup();
    while ((await session.next()) !== 'done') { /* */ }
    await r.app.settled();
    await r.clock.advance(15 * 86400_000); r.settings.set('backupReminderDays', 14); await r.clock.flush(); await r.app.settled();
    assert.equal(r.app.state().reminder?.text, t('fm.lb.21', { days: 15 }));
    r.settings.set('backupReminderDays', 0); await r.clock.flush(); await r.app.settled();
    assert.equal(r.app.state().reminder, null);
    assert.equal((await ready()).app.state().reminder, null);
  });
});

describe('PL-1 prefs (ui:v1)', () => {
  test('prefs round trip; garbage loads as defaults', async () => {
    const st = fakeStorage();
    assert.deepEqual(await loadPrefs(st), { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', damageCustom: [25, 25, 25, 25] });
    await savePrefs(st, { lastFit: 'a', expanded: ['root:local'], picks: ['a', 'b'], lastCharacter: 5, damagePattern: 'kinetic', damageCustom: [25, 25, 25, 25] }, { pattern: true });
    assert.deepEqual(await loadPrefs(st), { lastFit: 'a', expanded: ['root:local'], picks: ['a', 'b'], lastCharacter: 5, damagePattern: 'kinetic', damageCustom: [25, 25, 25, 25] });
    await st.set({ key: 'ui:v1', value: { lastFit: 3, expanded: 'x', picks: [1], lastCharacter: 'z', damagePattern: 'npc' } });
    assert.deepEqual(await loadPrefs(st), { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', damageCustom: [25, 25, 25, 25] });
    assert.deepEqual(await loadPrefs(undefined), { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'uniform', damageCustom: [25, 25, 25, 25] });
    // 1.31.0: the six NPC faction ids round-trip; an id the list does not hold (or a wrong case) is still 'uniform'
    for (const id of ['angel', 'blood', 'guristas', 'sansha', 'serpentis', 'rogueDrones'] as const) {
      await savePrefs(st, { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: id, damageCustom: [25, 25, 25, 25] }, { pattern: true });
      assert.equal((await loadPrefs(st)).damagePattern, id, id);
    }
    for (const bad of ['roguedrones', 'Guristas', 'drifters']) {
      await st.set({ key: 'ui:v1', value: { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: bad } });
      assert.equal((await loadPrefs(st)).damagePattern, 'uniform', bad);
    }
  });
  test('the app restores tree expansion, the last open fit and compare picks', async () => {
    const r = await ready();
    await importLocal(r); await importLocal(r, PLAIN);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled');
    const rows = await localRows(r);
    await r.app.openRow(rows[0]!);
    r.app.togglePick(rows[0]!.id); r.app.togglePick(rows[1]!.id);
    await r.app.settled();
    const stored = await r.storage.get({ key: 'ui:v1' }) as { lastFit: string; expanded: string[]; picks: string[] };
    assert.equal(stored.lastFit, rows[0]!.id);
    assert.deepEqual(stored.picks, [rows[0]!.id, rows[1]!.id]);
    assert.ok(stored.expanded.includes('root:local'));
    // a second app instance over the same data
    const again = await rigOver(r);
    await again.app.start(); await again.app.settled();
    assert.deepEqual(again.app.state().picks, [rows[0]!.id, rows[1]!.id]);
    assert.equal(again.app.editor()!.doc()?.rowId, rows[0]!.id);
    assert.ok(again.app.tree()!.node('root:local')!.expanded);
    assert.equal(again.app.state().focus, 'tree');
  });
  test('a last character id that characters.list() no longer returns is dropped', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([]));
    await r.app.refreshCharacter(CHARS[1]!.id); await r.app.settled();
    assert.equal(r.app.state().lastCharacter, CHARS[1]!.id);
    assert.equal(((await r.storage.get({ key: 'ui:v1' })) as { lastCharacter: number }).lastCharacter, CHARS[1]!.id);
    const gone = await rigOver(r, { granted: [CHARS[0]!] });
    await gone.app.start(); await gone.app.settled();
    assert.equal(gone.app.state().lastCharacter, null);
  });
  test('no storage namespace: the app still runs', async () => {
    const r = await ready({ noStorage: true });
    await r.app.expand('root:local');
    assert.equal(r.app.state().library.kind, 'empty');
  });
});

/** A second app over the first rig's store, storage and fakes (a restart of the plugin page). */
async function rigOver(r: Rig, o: { granted?: typeof CHARS; engine?: EngineClient } = {}): Promise<Rig> {
  const clock = r.clock; const rec = r.rec; const visibility = fakeVisibility();
  const deps: AppDeps = {
    engine: o.engine ?? r.engine, async openStore() { return r.store(); },
    characters: fakeCharacters(o.granted ?? CHARS, rec), esi: r.esi, dataapi: r.dataapi, files: r.files, clipboard: fakeClipboard(clock, rec), storage: r.storage,
    settings: fakeSettings({}, rec), commands: fakeCommands(rec), visibility, clock, online: () => true, copy: () => true, now: () => new Date(clock.now()), newId: () => `id2-${Math.random()}`,
  };
  return { ...r, engine: deps.engine, visibility, app: createApp(deps) };
}

describe('settings', () => {
  test('readSettings keeps only known keys with valid types and defaults', async () => {
    assert.deepEqual(await readSettings({ get: async () => ({ communitySearch: false, autoRefreshEsi: 5, backupReminderDays: 3, extra: 1 }) }), { communitySearch: false, autoRefreshEsi: 5, backupReminderDays: 3, defaultSkills: 'allV', showPrices: false });
    assert.deepEqual(await readSettings({ get: async () => ({ communitySearch: 'x', autoRefreshEsi: -1 }) }), { communitySearch: true, autoRefreshEsi: 30, backupReminderDays: null, defaultSkills: 'allV', showPrices: false });
  });
});

describe('commands', () => {
  test('fm.open, fm.import, fm.search and fm.compare; fm.newFit is gone (Pick ship / New fit descoped from L3)', async () => {
    const r = await ready();
    r.commands.run('fm.import'); await r.app.settled();
    assert.equal(r.app.state().importDialog.kind, 'edit');
    r.app.runCommand('fm.newFit');
    assert.equal(r.app.state().focus, 'tree', 'an unknown command changes nothing');
    assert.equal('newFitRequested' in r.app.state(), false);
    assert.equal('newFit' in r.app, false);
    r.commands.run('fm.search'); assert.equal(r.app.state().focus, 'search');
    r.commands.run('fm.open'); assert.equal(r.app.state().focus, 'tree');
    r.commands.run('fm.compare');
    assert.equal(r.app.state().focus, 'tree');
    assert.equal(r.app.state().notice, t('fm.cp.1'));
    await importLocal(r); await importLocal(r, PLAIN);
    for (const x of await localRows(r)) r.app.togglePick(x.id);
    r.commands.run('fm.compare');
    assert.equal(r.app.state().focus, 'compare');
    r.app.clearPicks(); assert.deepEqual(r.app.state().picks, []);
  });
  test('picks have no cap (owner test 2, CP-2 changed): 20 picks are kept, Compare is refused above 4 and the notice says how many are picked', async () => {
    const r = await ready();
    const ids = Array.from({ length: 20 }, (_, i) => `f${i}`);
    for (const id of ids) r.app.togglePick(id);
    assert.deepEqual(r.app.state().picks, ids);
    assert.equal(r.app.state().notice, t('fm.cp.2', { n: 20 }));
    assert.equal(t('fm.cp.2', { n: 20 }), 'Compare holds up to 4 fits. 20 picked.');
    r.commands.run('fm.compare');
    assert.notEqual(r.app.state().focus, 'compare');                     // 20 picks do not open Compare
    assert.deepEqual(r.app.state().picks.length, 20);
    for (const id of ids.slice(4)) r.app.togglePick(id);
    assert.equal(r.app.state().notice, null);
  });
  test('pickMany adds the ids that are not picked yet with one notification and one write (a Shift-click range)', async () => {
    const r = await ready();
    r.app.togglePick('a');
    let emits = 0; const off = r.app.subscribe(() => { emits++; });
    r.app.pickMany(['a', 'b', 'c', 'd', 'e']);
    off();
    assert.equal(emits, 1);
    assert.deepEqual(r.app.state().picks, ['a', 'b', 'c', 'd', 'e']);
    assert.equal(r.app.state().notice, t('fm.cp.2', { n: 5 }));
  });
});

describe('idle queue and row badges (LB-15)', () => {
  test('expanding a node validates its rows at idle priority, at most 4 in flight, and flags Does not fit', async () => {
    let inFlight = 0; let peak = 0; const prios: Array<string | undefined> = [];
    const base = createFakeEngine();
    const engine: EngineClient = {
      ...base,
      validate: async (fit, skills, p) => {
        prios.push(p); inFlight++; peak = Math.max(peak, inFlight);
        await new Promise((res) => setImmediate(res)); inFlight--;
        const bad = fit.modules.length % 2 === 1;
        const v = await base.validate(fit, skills, p);
        return bad ? { ...v, violations: [{ code: 'cpu', severity: 'hard' }] } : { ...v, violations: [] };
      },
    };
    const r = await ready({ engine });
    await importLocal(r, readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'eft', 'doctrine-40.eft'), 'utf8'));
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.app.settled();
    const nodes = r.app.tree()!.flatten().filter((x) => x.node?.kind === 'fit').map((x) => x.node!);
    assert.equal(nodes.length, 40);
    assert.equal(prios.length, 40);
    assert.ok(prios.every((p) => p === 'idle'));
    assert.ok(peak >= 2 && peak <= 4, `peak ${peak}`);
    const expected: string[] = [];
    for (const n of nodes) if ((await r.store().body(n.row!.id))!.fit.modules.length % 2 === 1) expected.push(n.label);
    assert.ok(expected.length > 0 && expected.length < 40);
    assert.deepEqual(nodes.filter((n) => n.badges.some((b) => b.kind === 'doesNotFit')).map((n) => n.label).sort(), expected.sort());
  });
});

describe('15c tree badges after a Skills change', () => {
  test('the Does not fit badges are back on the same rows once the new Skills choice is checked (state 209)', async () => {
    const base = createFakeEngine();
    const engine: EngineClient = {
      ...base,
      validate: async (fit, skills, p) => {
        await new Promise((res) => setImmediate(res));
        const v = await base.validate(fit, skills, p);
        return fit.modules.length % 2 === 1 ? { ...v, violations: [{ code: 'cpu', severity: 'hard' }] } : { ...v, violations: [] };
      },
    };
    const r = await ready({ engine });
    await importLocal(r, readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'eft', 'doctrine-40.eft'), 'utf8'));
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.app.settled();
    const dnf = (): string[] => r.app.tree()!.flatten().filter((x) => x.node?.kind === 'fit' && x.node.badges.some((b) => b.kind === 'doesNotFit')).map((x) => x.node!.label).sort();
    const before = dnf();
    assert.ok(before.length > 0 && before.length < 40);
    r.app.skills().select({ kind: 'allZero' }); await r.app.skills().settled(); await r.app.settled();
    assert.deepEqual(dnf(), before);
    r.app.skills().select({ kind: 'allV' }); await r.app.skills().settled(); await r.app.settled();
    assert.deepEqual(dnf(), before);
  });
});

describe('export and copy', () => {
  test('copy EFT goes through the page copy; export saves a file', async () => {
    const r = await ready();
    await importLocal(r);
    const row = (await localRows(r))[0]!; const body = (await r.store().body(row.id))!;
    const item = { name: row.name, fit: body.fit, provenance: row.provenance };
    const out = await r.app.copyEft(item);
    assert.equal(out.copied, true);
    assert.match(r.copied[0]!, /^\[Rifter, Rifter Test\]/);
    const session = await r.app.exportFits([item], 'rifters');
    const step = await r.files.click(() => session.next());
    assert.equal(step.status, 'saved');
    assert.equal(r.files.saved[0]!.suggestedName, 'rifters.txt');
  });
});

describe('purge at start', () => {
  test('owned rows of a character that characters.list() no longer returns are deleted', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    assert.equal(r.app.state().fits, 1);
    const gone = await rigOver(r, { granted: [CHARS[1]!] });
    await gone.app.start(); await gone.app.settled();
    assert.equal(gone.app.state().fits, 0);
    assert.equal(gone.app.state().library.kind, 'empty');
  });
});

describe('LibraryStore seam: names for the index (carry 3)', () => {
  for (const [label, make] of backends) {
    test(`${label}: names on put and replaceCharacterList are searchable and survive a rebuild`, async () => {
      const s = await make();
      const a = localEntry('Alpha'); const b = esiEntry(90000001, 7);
      await s.put([{ ...a, names: ['Zorbulator Prime'] }]);
      await s.replaceCharacterList(90000001, [{ row: b.row, body: b.body as never, names: ['Quuxifier Mk9'] }], '2026-11-04T12:00:00.000Z');
      const q = async (w: string): Promise<string[]> => (await s.index.query({ words: [w] }, 10)).map((h) => h.row.id);
      assert.deepEqual(await q('zorbulator'), [a.row.id]);
      assert.deepEqual(await q('quuxifier'), [b.row.id]);
      await s.index.rebuild();
      assert.deepEqual(await q('zorbulator'), [a.row.id]);
      assert.deepEqual(await q('quuxifier'), [b.row.id]);
      assert.deepEqual(await q('nothinglikethis'), []);
    });
  }
});

describe('bootApp', () => {
  test('without a store backend the page boots into failed (LB-20); the engine is absent, so ST-1 says stopped', async () => {
    const { bootApp } = await import('../src/app/app.js');
    const g = globalThis as unknown as { eveCyno?: unknown };
    const before = g.eveCyno;
    g.eveCyno = { settings: { get: async () => ({}), onChanged: () => undefined } };
    try {
      const app = await bootApp();
      await app.start();
      assert.equal(app.state().library.kind, 'failed');
      assert.equal(app.state().status.engine, t('fm.st.1.engine.stopped'));
      app.stop();
    } finally { g.eveCyno = before; }
  });
});

// ---- rehash on an engine version change, the no-longer-listed recheck, Base changed choices ----------------------------------------------------

/** An engine whose hash carries a settable hashVersion; changeMeta on the base announces the change. */
function versionedEngine(): { engine: FakeEngine; setVersion(v: number): void; validates: () => number } {
  const base = createFakeEngine(); let v = 0; let validates = 0;
  const engine: FakeEngine = {
    ...base,
    hash: async (fit) => { const h = await base.hash(fit); return { hash: `v${v}:${h.hash}`, hashVersion: v, designKey: `v${v}:${h.designKey}` }; },
    parse: async (text) => ({ fits: (await base.parse(text)).fits.map((f) => (f.hash === undefined ? f : { ...f, hash: `v${v}:${f.hash}`, hashVersion: v, designKey: `v${v}:${f.designKey}` })) }),   // an import takes its hashes from the parse
    validate: async (f, s, p) => { validates++; return base.validate(f, s, p); },
  };
  return { engine, setVersion: (x) => { v = x; base.changeMeta({ hashVersion: x }); }, validates: () => validates };
}

/** Two drafts of an in-game fit (one changed at the source), one changed; returns the flagged draft. */
async function flaggedDraft(r: Rig, o: { changeSource?: boolean } = {}): Promise<LibraryRow> {
  r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
  await r.app.refreshCharacter(A.id); await r.app.settled();
  await r.app.expand('root:characters'); await r.app.expand(`owner:char:${A.id}`);
  const row = (await r.store().rows({ root: 'characters', limit: 10 })).rows[0]!;
  const burner = (await r.engine.searchItems({ query: '1MN Afterburner II', limit: 1 })).items[0]!.typeId;
  await r.app.openRow(row);
  await r.app.editor()!.addModule(burner);
  await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
  if (o.changeSource === false) return (await localRows(r)).find((x) => x.kind === 'draft')!;
  r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER.replace('1MN Afterburner II', 'Warp Scrambler II'))]));
  await r.app.refreshCharacter(A.id); await r.app.settled();
  const d = (await localRows(r)).find((x) => x.kind === 'draft')!;
  assert.ok(d.badges.some((b) => b.kind === 'baseChanged'));
  return d;
}

describe('T18b: rehash on an engine version change (spec 6.1)', () => {
  test('a new hashVersion rehashes stored rows, follows origins and derivedFrom, drops badges and re-validates at idle', async () => {
    const v = versionedEngine();
    const r = await ready({ engine: v.engine });
    const draft = await flaggedDraft(r, { changeSource: false });
    const before = (await r.store().rows({ limit: 100 })).rows;
    assert.ok(before.every((x) => x.hashVersion === 0));
    const oldOrigin = (await r.store().origins.list())[0]!;
    r.esi.script(CHARS[1]!.id, esiOk([])); r.esi.script(CHARS[2]!.id, esiOk([]));
    const openAll = async (): Promise<void> => { for (let i = 0; i < 3; i++) for (const f of r.app.tree()!.flatten()) if (f.node && f.node.kind !== 'fit') await r.app.expand(f.node.key); await r.app.settled(); };
    await openAll();
    const seen = v.validates();
    assert.ok(seen > 0, 'rows were validated once');
    v.setVersion(1); await r.app.settled();
    const after = (await r.store().rows({ limit: 100 })).rows;
    assert.equal(after.length, before.length);
    assert.ok(after.every((x) => x.hashVersion === 1 && x.hash.startsWith('v1:')));
    const origin = (await r.store().origins.list())[0]!;
    const esiRow = after.find((x) => x.root === 'characters')!;
    assert.notEqual(origin.baseHash, oldOrigin.baseHash);
    assert.equal(origin.baseHash, esiRow.hash);
    assert.equal(((await r.store().body(draft.id)) as Draft).derivedFrom, null);
    await openAll();
    assert.ok(v.validates() > seen, 'badges are computed again once the node is shown');
  });
  test('the fake never changes its meta on its own', async () => {
    const e = createFakeEngine(); const seen: number[] = [];
    e.onMetaChange((m) => seen.push(m.hashVersion));
    assert.equal(e.meta()!.hashVersion, 0); assert.deepEqual(seen, []);
    e.changeMeta({ hashVersion: 2 });
    assert.deepEqual(seen, [2]);
  });
});

describe('T18b: LB-14 community recheck', () => {
  const gone = { ok: true, tool: 'get_fits', text: '', data: { total: 0, fits: [] }, attribution: [] };
  async function saved(): Promise<{ r: Rig; id: string }> {
    const r = await ready();
    r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-gila-001', ship_name: 'Rifter', name: 'Synthetic Gila Alpha', tags: ['pve'], source: 'workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0', eft: PLAIN, attribution: { source: 'workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0' } }] }, attribution: [] } as never));
    assert.deepEqual(await r.app.saveCommunity('fx-gila-001', 'community'), { kind: 'saved' });
    return { r, id: (await r.store().rows({ root: 'community', limit: 10 })).rows[0]!.id };
  }
  test('a successful recheck that says gone marks the row No longer listed; a listed answer keeps it quiet', async () => {
    const { r, id } = await saved();
    const listed = await r.app.recheckCommunity(id);
    assert.equal(listed.kind, 'listed');
    assert.ok(!(await r.store().rows({ root: 'community', limit: 10 })).rows[0]!.badges.some((b) => b.kind === 'noLongerListed'));
    r.dataapi.script('get_fits', daOk(gone as never));
    const out = await r.app.recheckCommunity(id);
    assert.equal(out.kind, 'gone');
    const badge = (await r.store().rows({ root: 'community', limit: 10 })).rows[0]!.badges.find((b) => b.kind === 'noLongerListed');
    assert.equal(badge?.text, t('fm.bd.noLongerListed'));
    assert.equal(r.app.state().notice, 'EVE Workbench no longer lists this fit. Your copy stays.');
  });
  test('a community fit without any source rechecks to the Community string, not a literal', async () => {
    const r = await ready();
    r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-gila-002', ship_name: 'Rifter', name: 'Synthetic Gila Beta', tags: ['pve'], eft: PLAIN, attribution: {} }] }, attribution: [] } as never));
    assert.deepEqual(await r.app.saveCommunity('fx-gila-002', 'community'), { kind: 'saved' });
    const row = (await r.store().rows({ root: 'community', limit: 10 })).rows[0]!;
    assert.equal(row.provenance.sourceName, undefined);
    r.dataapi.script('get_fits', daOk(gone as never));
    const out = await r.app.recheckCommunity(row.id);
    assert.equal(out.kind, 'gone');
    assert.equal(r.app.state().notice, t('fm.lb.14', { source: t('fm.tr.community') }));
    assert.equal(r.app.state().notice, 'Community no longer lists this fit. Your copy stays.');
  });
  test('a failed recheck is never gone and changes nothing', async () => {
    const { r, id } = await saved();
    r.dataapi.script('get_fits', daOk({ ok: false, reason: 'quota', retryAfterSec: 30, message: 'quota' } as never));
    const out = await r.app.recheckCommunity(id);
    assert.notEqual(out.kind, 'gone'); assert.notEqual(out.kind, 'listed');
    assert.ok(!(await r.store().rows({ root: 'community', limit: 10 })).rows[0]!.badges.some((b) => b.kind === 'noLongerListed'));
  });
  test('an unknown row, or one without a community source, is missing', async () => {
    const r = await ready(); await importLocal(r);
    assert.deepEqual(await r.app.recheckCommunity('nope'), { kind: 'missing' });
    assert.deepEqual(await r.app.recheckCommunity((await localRows(r))[0]!.id), { kind: 'missing' });
  });
});

describe('LB-25: originGone(draftId)', () => {
  test('false while the origins row exists, true once it is gone, false for a plain fit, a draft with a file or community base, or an unknown id', async () => {
    const r = await ready(); const d = await flaggedDraft(r);
    assert.equal(await r.app.originGone(d.id), false);
    await r.store().origins.remove(d.id);
    assert.equal(await r.app.originGone(d.id), true);
    assert.equal(await r.app.originGone('nope'), false);
    await importLocal(r);
    assert.equal(await r.app.originGone((await localRows(r)).find((x) => x.kind === 'fit')!.id), false);
    const body = (await r.store().body(d.id)) as Draft;
    await r.store().put([{ row: (await localRows(r)).find((x) => x.id === d.id)!, body: { ...body, derivedFrom: { ref: { kind: 'dataapi', fitId: 'f1' }, baseHash: 'h' } }, owner: null }]);
    assert.equal(await r.app.originGone(d.id), false);
  });
});

describe('deleting a saved community copy (owner 2026-11-04)', () => {
  async function world() {
    const r = await ready();
    r.dataapi.script('get_fits', daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-gila-001', ship_name: 'Rifter', name: 'Synthetic Gila Alpha', tags: ['pve'], source: 'workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author', license: 'Test License 1.0', eft: RIFTER, attribution: { source: 'Fixture Workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author', license: 'Test License 1.0' } }] }, attribution: [] } as never));
    assert.deepEqual(await r.app.saveCommunity('fx-gila-001', 'community'), { kind: 'saved' });
    const copy = (await r.store().rows({ root: 'community', limit: 10 })).rows[0]!;
    await importLocal(r);
    const local = (await localRows(r))[0]!;
    const body = (await r.store().body(local.id))!;
    const draft: LibraryRow = { ...local, id: 'draft-c', kind: 'draft', name: 'Mine from community', provenance: { source: 'local', ref: { kind: 'local', id: 'draft-c' } } };
    await r.store().put([{ row: draft, body: { ...body, id: 'draft-c', name: 'Mine from community', derivedFrom: { ref: copy.provenance.ref, baseHash: copy.hash }, reason: 'edit', baseChanged: false } as Draft, owner: null }]);
    return { r, copy, draft, local };
  }
  test('only the stored copy goes: its body and index row too; the other rows, the draft and the origins table stay', async () => {
    const { r, copy, draft, local } = await world();
    assert.deepEqual((await r.store().index.query({ words: ['synthetic'] }, 10)).map((h) => h.id), [copy.id], 'indexed before');
    await r.app.deleteRows([copy.id]);
    assert.equal((await r.store().rows({ root: 'community', limit: 10 })).rows.length, 0);
    assert.equal(await r.store().body(copy.id), null);
    assert.deepEqual((await r.store().index.query({ words: ['synthetic'] }, 10)).map((h) => h.id), []);
    assert.ok((await localRows(r)).some((x) => x.id === local.id), 'the Local fit stays');
    assert.ok((await r.store().rows({ root: 'local', limit: 100 })).rows.some((x) => x.id === draft.id), 'the draft stays');
    assert.equal(((await r.store().body(draft.id)) as Draft).derivedFrom!.baseHash, copy.hash, 'the draft keeps its base link as it was');
    assert.deepEqual(await r.store().origins.list(), [], 'no origin row was created or left behind');
  });
  test('a draft made from the deleted copy opens, edits and saves; Base changed answers missing and changes nothing', async () => {
    const { r, copy, draft } = await world();
    await r.app.deleteRows([copy.id]);
    const row = (await r.store().rows({ root: 'local', limit: 100 })).rows.find((x) => x.id === draft.id)!;
    await r.app.openRow(row); await r.app.settled();
    assert.equal(r.app.editor()!.state(), 'open');
    assert.equal(r.app.editor()!.doc()!.name, 'Mine from community');
    assert.deepEqual(await r.app.useTheirs(draft.id), { kind: 'missing' });
    assert.deepEqual(await r.app.keepBoth(draft.id), { kind: 'missing' });
    assert.equal(await r.app.originGone(draft.id), false, 'a community base is not an in-game link');
    assert.equal(((await r.store().body(draft.id)) as Draft).name, 'Mine from community');
  });
});

describe('T18b: LB-13 Base changed choices', () => {
  const current = async (r: Rig): Promise<LibraryRow> => (await r.store().rows({ root: 'characters', limit: 10 })).rows[0]!;
  test('Use theirs: the draft takes the new in-game fit, the flag clears, the origins row moves to the new base', async () => {
    const r = await ready(); const d = await flaggedDraft(r); const esiRow = await current(r);
    const out = await r.app.useTheirs(d.id);
    assert.deepEqual(out, { kind: 'done', ids: [d.id] });
    const row = (await localRows(r)).find((x) => x.id === d.id)!;
    assert.ok(!row.badges.some((b) => b.kind === 'baseChanged'));
    assert.equal(row.hash, esiRow.hash);
    const body = (await r.store().body(d.id)) as Draft;
    assert.equal(body.baseChanged, false);
    assert.deepEqual(body.fit, (await r.store().body(esiRow.id))!.fit);
    const origin = (await r.store().origins.list()).find((o) => o.id === d.id)!;
    assert.equal(origin.baseHash, esiRow.hash);
  });
  test('Keep mine: the draft stays as edited, the flag clears, the origins row moves to the new base', async () => {
    const r = await ready(); const d = await flaggedDraft(r); const esiRow = await current(r);
    const mineFit = (await r.store().body(d.id))!.fit;
    assert.deepEqual(await r.app.keepMine(d.id), { kind: 'done', ids: [d.id] });
    const row = (await localRows(r)).find((x) => x.id === d.id)!;
    assert.ok(!row.badges.some((b) => b.kind === 'baseChanged'));
    assert.deepEqual((await r.store().body(d.id))!.fit, mineFit);
    assert.equal(((await r.store().body(d.id)) as Draft).baseChanged, false);
    assert.equal((await r.store().origins.list()).find((o) => o.id === d.id)!.baseHash, esiRow.hash);
  });
  test('Keep both: the draft stays and a second draft of the new in-game fit gets its own origins row', async () => {
    const r = await ready(); const d = await flaggedDraft(r); const esiRow = await current(r);
    const out = await r.app.keepBoth(d.id);
    assert.equal(out.kind, 'done');
    const ids = out.kind === 'done' ? out.ids : [];
    assert.equal(ids.length, 2); assert.equal(ids[0], d.id);
    const drafts = (await localRows(r)).filter((x) => x.kind === 'draft');
    assert.equal(drafts.length, 2);
    assert.ok(drafts.every((x) => !x.badges.some((b) => b.kind === 'baseChanged')));
    assert.deepEqual((await r.store().body(ids[1]!))!.fit, (await r.store().body(esiRow.id))!.fit);
    const origins = await r.store().origins.list();
    assert.deepEqual(origins.map((o) => o.id).sort(), [...ids].sort());
    assert.ok(origins.every((o) => o.baseHash === esiRow.hash && o.fittingId === 11 && o.characterId === A.id));
  });
  test('an unknown draft, or one whose base is gone, is missing and nothing changes', async () => {
    const r = await ready(); const d = await flaggedDraft(r);
    assert.deepEqual(await r.app.keepMine('nope'), { kind: 'missing' });
    r.esi.scriptAll(esiOk([])); await r.app.refreshCharacter(A.id); await r.app.settled();
    assert.deepEqual(await r.app.useTheirs(d.id), { kind: 'missing' });
    assert.equal(((await r.store().body(d.id)) as Draft).baseChanged, true);
  });
});

// ---- regressions --------------------------------------------------------------------------------------

const GILA = (eft = PLAIN): never => daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{ fit_id: 'fx-gila-001', ship_name: 'Rifter', name: 'Synthetic Gila Alpha', tags: ['pve'], source: 'workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0', eft, attribution: { source: 'Fixture Workbench', source_url: 'https://example.invalid/workbench/fx-gila-001', author: 'Fixture Author One', license: 'Test License 1.0' } }] }, attribution: [] } as never) as never;
const tick = (): Promise<void> => new Promise<void>((res) => setImmediate(res));
const burnerOf = async (r: Rig): Promise<number> => (await r.engine.searchItems({ query: '1MN Afterburner II', limit: 1 })).items[0]!.typeId;

describe('L3 review #2: LB-13 resolution when the source moved (ESI ids change on every in-game edit)', () => {
  /** A draft of the in-game fit "Rifter Test" (id 11), then the character edits it in game: id 12 and other content. */
  async function movedDraft(): Promise<{ r: Rig; draft: LibraryRow }> {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    await r.app.expand('root:characters'); await r.app.expand(`owner:char:${A.id}`);
    const row = (await r.store().rows({ root: 'characters', limit: 10 })).rows[0]!;
    await r.app.openRow(row);
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 12, RIFTER.replace('1MN Afterburner II', 'Warp Scrambler II'))]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    const draft = (await localRows(r)).find((x) => x.kind === 'draft')!;
    assert.ok(draft.badges.some((b) => b.kind === 'baseChanged'));
    return { r, draft };
  }
  const gameRow = async (r: Rig): Promise<LibraryRow> => (await r.store().rows({ root: 'characters', limit: 10 })).rows[0]!;
  test('Use theirs finds the new in-game fit by character and name, and moves the origins row to fitting 12', async () => {
    const { r, draft } = await movedDraft(); const g = await gameRow(r);
    assert.deepEqual(await r.app.useTheirs(draft.id), { kind: 'done', ids: [draft.id] });
    assert.deepEqual((await r.store().body(draft.id))!.fit, (await r.store().body(g.id))!.fit);
    const o = (await r.store().origins.list()).find((x) => x.id === draft.id)!;
    assert.deepEqual([o.fittingId, o.baseHash], [12, g.hash]);
  });
  test('Keep mine and Keep both resolve too', async () => {
    const a = await movedDraft();
    assert.deepEqual(await a.r.app.keepMine(a.draft.id), { kind: 'done', ids: [a.draft.id] });
    assert.equal((await a.r.store().origins.list())[0]!.fittingId, 12);
    const b = await movedDraft(); const g = await gameRow(b.r);
    const out = await b.r.app.keepBoth(b.draft.id);
    assert.equal(out.kind, 'done');
    const origins = await b.r.store().origins.list();
    assert.equal(origins.length, 2); assert.ok(origins.every((o) => o.fittingId === 12 && o.baseHash === g.hash));
  });
  test('Keep mine needs no source: the in-game fit is gone, the choice still works, the draft detaches and is not flagged again', async () => {
    const { r, draft } = await movedDraft();
    r.esi.scriptAll(esiOk([])); await r.app.refreshCharacter(A.id); await r.app.settled();
    assert.deepEqual(await r.app.useTheirs(draft.id), { kind: 'missing' }, 'Use theirs and Keep both need the source content');
    assert.deepEqual(await r.app.keepBoth(draft.id), { kind: 'missing' });
    assert.deepEqual(await r.app.keepMine(draft.id), { kind: 'done', ids: [draft.id] });
    const row = (await localRows(r)).find((x) => x.id === draft.id)!;
    assert.ok(!row.badges.some((b) => b.kind === 'baseChanged'));
    assert.equal(((await r.store().body(draft.id)) as Draft).baseChanged, false);
    assert.deepEqual(await r.store().origins.list(), [], 'no link to a fit that is gone, so the next refresh does not flag it again');
    await r.app.refreshCharacter(A.id); await r.app.settled();
    assert.ok(!(await localRows(r)).find((x) => x.id === draft.id)!.badges.some((b) => b.kind === 'baseChanged'));
  });
  test('a draft of a Corporation fit: the re-import moves the block; Use theirs still finds the changed fit (all roots are searched)', async () => {
    const r = await ready();
    const edit = RIFTER.replace('1MN Afterburner II', 'Warp Scrambler II');
    await r.app.importOpen(); await r.app.importRead(`${RIFTER}\n\n${PLAIN}`); await r.app.importRun({ kind: 'corporation', label: 'Corp A' }); await r.app.settled();
    const collectionId = r.app.state().importDialog.result && 'collectionId' in r.app.state().importDialog.result! ? (r.app.state().importDialog.result as { collectionId: string }).collectionId : '';
    await r.app.expand('root:corporation'); await r.app.expand(`coll:${collectionId}`);
    const src = (await r.store().rows({ root: 'corporation', limit: 10 })).rows.find((x) => x.name === 'Rifter Test')!;
    await r.app.openRow(src);
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    const draft = (await localRows(r)).find((x) => x.kind === 'draft')!;
    assert.equal(((await r.store().body(draft.id)) as Draft).derivedFrom?.ref.kind, 'file');
    await r.app.importOpen(); await r.app.importRead(`${PLAIN}\n\n${edit}`);        // the changed fit is block 2 now
    await r.app.importDiff(collectionId); await r.app.importApply(); await r.app.settled();
    const flagged = (await localRows(r)).find((x) => x.id === draft.id)!;
    assert.ok(flagged.badges.some((b) => b.kind === 'baseChanged'), 'the import marked the draft');
    const now = (await r.store().rows({ root: 'corporation', limit: 10 })).rows.find((x) => x.name === 'Rifter Test')!;
    assert.deepEqual(await r.app.useTheirs(draft.id), { kind: 'done', ids: [draft.id] });
    assert.deepEqual((await r.store().body(draft.id))!.fit, (await r.store().body(now.id))!.fit);
  });
});

describe('E: LB-13 reaches the open draft', () => {
  test('a re-import that changes the source of the open draft marks the open document (banner state) and an edit afterwards keeps the mark', async () => {
    const r = await ready();
    const edit = RIFTER.replace('1MN Afterburner II', 'Warp Scrambler II');
    await r.app.importOpen(); await r.app.importRead(`${RIFTER}\n\n${PLAIN}`); await r.app.importRun({ kind: 'corporation', label: 'Corp A' }); await r.app.settled();
    const collectionId = (r.app.state().importDialog.result as { collectionId: string }).collectionId;
    await r.app.expand('root:corporation'); await r.app.expand(`coll:${collectionId}`);
    const src = (await r.store().rows({ root: 'corporation', limit: 10 })).rows.find((x) => x.name === 'Rifter Test')!;
    await r.app.openRow(src);
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    const draft = (await localRows(r)).find((x) => x.kind === 'draft')!;
    assert.equal(r.app.editorRow()!.id, draft.id, 'the draft is the open document');
    assert.ok(!r.app.editorRow()!.badges.some((b) => b.kind === 'baseChanged'));
    await r.app.importOpen(); await r.app.importRead(`${PLAIN}\n\n${edit}`);
    await r.app.importDiff(collectionId); await r.app.importApply(); await r.app.settled();
    assert.ok(r.app.editorRow()!.badges.some((b) => b.kind === 'baseChanged'), 'the open row carries Base changed, so the editor shows LB-13');
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    assert.equal(((await r.store().body(draft.id)) as Draft).baseChanged, true, 'a later save does not drop the mark');
  });
});

describe('L3 review #3: Open as draft makes a real draft', () => {
  test('a Draft with derivedFrom the community fit and its hash; attribution stays; Save to Local stays a plain fit', async () => {
    const r = await ready();
    r.dataapi.script('get_fits', GILA());
    assert.deepEqual(await r.app.saveCommunity('fx-gila-001', 'community'), { kind: 'saved' });
    assert.deepEqual(await r.app.openCommunityCopy('fx-gila-001'), { kind: 'saved' });
    const draft = (await localRows(r)).find((x) => x.kind === 'draft')!;
    assert.ok(draft, 'a draft row in Local');
    assert.ok(draft.badges.some((b) => b.kind === 'draft'));
    const body = (await r.store().body(draft.id)) as Draft;
    const community = (await r.store().rows({ root: 'community', limit: 10 })).rows[0]!;
    assert.deepEqual(body.derivedFrom, { ref: { kind: 'dataapi', fitId: 'fx-gila-001' }, baseHash: community.hash });
    assert.equal(body.reason, 'edit'); assert.equal(body.baseChanged, false);
    assert.equal(draft.provenance.author, 'Fixture Author One'); assert.equal(draft.provenance.sourceName, 'Fixture Workbench');
    assert.equal(draft.provenance.license, 'Test License 1.0');
    assert.deepEqual(draft.provenance.attribution, community.provenance.attribution); assert.equal(draft.provenance.sourceUrl, community.provenance.sourceUrl);
    assert.equal(r.app.editorRow()!.id, draft.id);
    // the choices work on it: the source is the community copy
    assert.deepEqual(await r.app.keepMine(draft.id), { kind: 'done', ids: [draft.id] });
    assert.deepEqual(await r.app.useTheirs(draft.id), { kind: 'done', ids: [draft.id] });
    r.dataapi.script('get_fits', GILA());
    assert.deepEqual(await r.app.saveCommunity('fx-gila-001', 'local'), { kind: 'saved' });
    const plain = (await localRows(r)).filter((x) => x.kind === 'fit');
    assert.equal(plain.length, 1); assert.equal(((await r.store().body(plain[0]!.id)) as Draft).derivedFrom, undefined);
  });
});

describe('L3 review #4: a rejecting engine or store leaves no dead dialog or silent save', () => {
  const broken = (fail: 'parse' | 'itemInfo' | 'hash'): FakeEngine => {
    const base = createFakeEngine();
    const boom = async (): Promise<never> => { throw Object.assign(new Error('engine down'), { code: 'unavailable' }); };
    return { ...base, ...(fail === 'parse' ? { parse: boom } : {}), ...(fail === 'itemInfo' ? { itemInfo: boom } : {}), ...(fail === 'hash' ? { hash: boom } : {}) } as FakeEngine;
  };
  for (const fail of ['parse', 'itemInfo'] as const) {
    test(`import: engine.${fail} rejecting moves the dialog to edit and says the engine is missing (F4), from the text box and from a file`, async () => {
      const r = await ready({ engine: broken(fail) });
      await r.app.importOpen(); await r.app.importRead(RIFTER);
      assert.deepEqual([r.app.state().importDialog.kind, r.app.state().importDialog.error], ['edit', t('fm.ed.5.lists')]);
      r.files.queueOpen(RIFTER);
      await r.files.click(() => r.app.importFile());
      assert.deepEqual([r.app.state().importDialog.kind, r.app.state().importDialog.error], ['edit', t('fm.ed.5.lists')]);
    });
  }
  test('import: an engine that is absent (no fit namespace) says so, and a reject that is not an engine refusal stays IM-7', async () => {
    const base = createFakeEngine();
    const absent = { ...base, parse: async () => { throw Object.assign(new Error('There is no fitting engine in this host.'), { code: 'absent' }); } } as FakeEngine;
    const r = await ready({ engine: absent });
    await r.app.importOpen(); await r.app.importRead(RIFTER);
    assert.deepEqual([r.app.state().importDialog.kind, r.app.state().importDialog.error], ['edit', t('fm.ed.5.lists')]);
    const odd = { ...base, parse: async () => { throw Object.assign(new Error('bad'), { code: 'bad_params' }); } } as FakeEngine;
    const r2 = await ready({ engine: odd });
    await r2.app.importOpen(); await r2.app.importRead(RIFTER);
    assert.deepEqual([r2.app.state().importDialog.kind, r2.app.state().importDialog.error], ['edit', t('fm.im.7')]);
  });
  test('saveCommunity and openCommunityCopy answer failed when the engine rejects', async () => {
    const r = await ready({ engine: broken('parse') });
    r.dataapi.script('get_fits', GILA());
    assert.deepEqual(await r.app.saveCommunity('fx-gila-001', 'local'), { kind: 'failed' });
    r.dataapi.script('get_fits', GILA());
    assert.deepEqual(await r.app.openCommunityCopy('fx-gila-001'), { kind: 'failed' });
    assert.equal((await localRows(r)).length, 0);
  });
});

describe('L3 review #19: ui:v1 drops every character id the list no longer returns', () => {
  const stale = { lastFit: null, expanded: ['root:local', `owner:char:${A.id}`, 'owner:char:777', 'grp:owner:char:777:Frigate'], picks: [], lastCharacter: 777, damagePattern: 'uniform' as const, damageCustom: [25, 25, 25, 25] as const };
  test('dropAbsentCharacters', async () => {
    const { dropAbsentCharacters } = await import('../src/app/prefs.js');
    assert.deepEqual(dropAbsentCharacters(stale, [A.id]), { lastFit: null, expanded: ['root:local', `owner:char:${A.id}`], picks: [], lastCharacter: null, damagePattern: 'uniform', damageCustom: [25, 25, 25, 25] });
    assert.deepEqual(dropAbsentCharacters({ ...stale, lastCharacter: A.id }, [A.id]).lastCharacter, A.id);
    assert.deepEqual(dropAbsentCharacters(stale, []).expanded, ['root:local']);
  });
  test('a start that ends in LB-20 still cleans the stored ids', async () => {
    const r = await rig({ openFails: true }); await r.storage.set({ key: 'ui:v1', value: stale });
    await r.app.start(); await r.app.settled();
    assert.equal(r.app.state().library.kind, 'failed');
    assert.deepEqual(await r.storage.get({ key: 'ui:v1' }), { lastFit: null, expanded: ['root:local', `owner:char:${A.id}`], picks: [], lastCharacter: null, damagePattern: 'uniform' });
  });
  test('a normal start keeps only ids of present characters', async () => {
    const r = await rig(); await r.storage.set({ key: 'ui:v1', value: stale });
    await r.app.start(); await r.app.settled();
    const saved = (await r.storage.get({ key: 'ui:v1' })) as { expanded: string[]; lastCharacter: number | null };
    assert.ok(saved.expanded.every((k) => !k.includes('777'))); assert.equal(saved.lastCharacter, null);
  });
});

describe('L3 review #10: a second paste after a hashVersion change still links', () => {
  test('Local paste, engine hashVersion 0 -> 1, the same text again: one row, linked', async () => {
    const v = versionedEngine(); const r = await ready({ engine: v.engine });
    await importLocal(r, PLAIN);
    v.setVersion(1); await r.app.settled();
    const before = await localRows(r);
    assert.deepEqual([before.length, before[0]!.hashVersion], [1, 1]);
    await importLocal(r, PLAIN);
    assert.equal((await localRows(r)).length, 1, 'linked, not copied');
    const d = r.app.state().importDialog;
    assert.ok(d.kind === 'done' && d.result && 'linked' in d.result && d.result.linked === 1);
  });
});

describe('L3 review #16: the rehash writes only what is still the snapshot', () => {
  /** An engine that holds its hash calls while `gate` is set. */
  function gated(): { engine: FakeEngine; hold(): void; release(): void; bump(v: number): void; calls: () => number } {
    const base = createFakeEngine(); let v = 0; let gate: Promise<void> | null = null; let open: (() => void) | null = null; let calls = 0;
    const engine: FakeEngine = { ...base, hash: async (fit) => { calls++; if (gate) await gate; const h = await base.hash(fit); return { hash: `v${v}:${h.hash}`, hashVersion: v, designKey: `v${v}:${h.designKey}` }; } };
    return { engine, calls: () => calls, hold: () => { gate = new Promise((res) => { open = res; }); }, release: () => { gate = null; open?.(); }, bump: (x) => { v = x; base.changeMeta({ hashVersion: x }); } };
  }
  async function world() {
    const g = gated(); const r = await ready({ engine: g.engine });
    await flaggedDraft(r, { changeSource: false });
    await importLocal(r, PLAIN);
    const plain = (await localRows(r)).find((x) => x.kind === 'fit')!;
    return { g, r, plain };
  }
  test('an edit that lands while the hashes are being computed is kept (and the row is rehashed again from the edited content)', async () => {
    const { g, r, plain } = await world();
    g.hold(); const c0 = g.calls(); g.bump(1);
    for (let i = 0; i < 50 && g.calls() === c0; i++) await tick();
    const body = (await r.store().body(plain.id))!;
    await r.store().put([{ row: { ...plain, name: 'Edited meanwhile', updatedAt: '2026-11-05T00:00:00.000Z' }, body: { ...body, name: 'Edited meanwhile' }, owner: null }]);
    g.release(); await r.app.settled();
    const after = (await localRows(r)).find((x) => x.id === plain.id)!;
    assert.equal(after.name, 'Edited meanwhile'); assert.equal((await r.store().body(plain.id))!.name, 'Edited meanwhile');
    assert.equal(after.hashVersion, 1, 'rehashed on a second pass');
  });
  test('an in-game fit dropped while the hashes are being computed is not written back', async () => {
    const { g, r } = await world();
    assert.equal((await r.store().rows({ root: 'characters', limit: 10 })).rows.length, 1);
    g.hold(); const c0 = g.calls(); g.bump(1);
    for (let i = 0; i < 50 && g.calls() === c0; i++) await tick();
    await r.store().replaceCharacterList(A.id, [], '2026-11-05T00:00:00.000Z');
    g.release(); await r.app.settled();
    assert.equal((await r.store().rows({ root: 'characters', limit: 10 })).rows.length, 0, 'not resurrected');
  });
});

describe('L3 review #21: an editor save updates its row in the open tree without reloading it', () => {
  test('an edit of a stored Local fit: the row of its node (hash, time) changes; store.rows is not called; counts stay', async () => {
    const r = await ready();
    await importLocal(r); await importLocal(r, PLAIN);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled');
    const target = (await localRows(r)).find((x) => x.name === 'Rifter Test')!;
    await r.app.openRow(target);
    const raw = r.store() as unknown as { rows: LibraryStore['rows'] }; const orig = raw.rows.bind(raw); let reads = 0;
    raw.rows = (q) => { reads++; return orig(q); };
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    assert.equal(reads, 0, 'no node was reloaded');
    const node = r.app.tree()!.node(`fit:${target.id}`)!;
    const stored = (await localRows(r)).find((x) => x.id === target.id)!;
    assert.notEqual(stored.hash, target.hash, 'the edit was stored');
    assert.equal(node.row!.hash, stored.hash); assert.equal(node.row!.updatedAt, stored.updatedAt);
    assert.equal(r.app.state().fits, 2);
  });
  test('the first edit of a read-only fit makes a draft: a new row, so the tree reloads', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    await r.app.expand('root:local'); await r.app.expand('folder:@drafts');
    const row = (await r.store().rows({ root: 'characters', limit: 10 })).rows[0]!;
    await r.app.openRow(row);
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    const d = (await localRows(r)).find((x) => x.kind === 'draft')!;
    assert.ok(r.app.tree()!.node(`fit:${d.id}`), 'the draft is in the open Drafts folder');
    assert.equal(r.app.state().fits, 2);
  });
});

describe('L3 review (agentA wiring): visibility flush, stored as-of, rehash of rows saved without a hash', () => {
  test('the app hands the stored read time to the ESI adapter: a restart shows the list as read earlier', async () => {
    const r = await ready();
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, RIFTER)]));
    await r.app.refreshCharacter(A.id); await r.app.settled();
    const again = await rigOver(r);
    await again.app.start(); await again.app.settled();
    const s = again.app.state().characters.list.find((c) => c.id === A.id)!.state;
    assert.equal(s.kind, 'notRead'); assert.ok(typeof s.asOf === 'number');
  });
  test('rows saved while the engine had no hash (hashVersion -1) are hashed at start', async () => {
    const r = await ready();
    await importLocal(r, PLAIN);
    const row = (await localRows(r))[0]!; const body = (await r.store().body(row.id))!;
    await r.store().put([{ row: { ...row, hash: `pending:${row.id}`, designKey: `pending:${row.id}`, hashVersion: PENDING_HASH_VERSION, updatedAt: '2026-11-06T00:00:00.000Z' }, body, owner: null }]);
    const again = await rigOver(r);
    await again.app.start(); await again.app.settled();
    const after = (await localRows(r))[0]!;
    assert.equal(after.hashVersion, 0); assert.equal(after.hash, row.hash); assert.equal(after.designKey, row.designKey);
  });
});

// ---- Further regressions -------------------------------------------------------------------------------------------------------------------------

/** The fake engine behind a settable state and a hash that can be switched off, like a host engine that stops and comes back. */
function switchable(): { engine: FakeEngine; setState(s: EngineState): void; hashDown(on: boolean): void } {
  const base = createFakeEngine(); let st: EngineState = 'ready'; let down = false; const fns = new Set<(s: EngineState) => void>();
  const refuse = (): Promise<never> => Promise.reject(Object.assign(new Error('stopped'), { code: 'unavailable' }));
  const engine: FakeEngine = {
    ...base, state: () => st, onState: (fn) => { fns.add(fn); return () => { fns.delete(fn); }; },
    hash: (fit) => (down ? refuse() : base.hash(fit)),
  };
  return { engine, setState: (s) => { st = s; for (const f of [...fns]) f(s); }, hashDown: (on) => { down = on; } };
}

describe('Round 2 D1: only the open document names the editor row', () => {
  test('open A, edit, open B inside the window: the flush of A does not replace B as the editor row', async () => {
    const r = await ready();
    await importLocal(r); await importLocal(r, PLAIN);
    const [a, b] = (await localRows(r));
    await r.app.openRow(a!);
    await r.app.editor()!.addModule(await burnerOf(r));          // pending inside the 50 ms window
    await r.app.openRow(b!);                                       // flushes A while B opens
    await r.app.editor()!.settled(); await r.app.settled();
    assert.equal(r.app.editor()!.doc()!.rowId, b!.id);
    assert.equal(r.app.editorRow()!.id, b!.id);
  });
  test('the re-save of a document saved without a hash, when the engine comes back, does not replace the open document', async () => {
    const sw = switchable(); const r = await ready({ engine: sw.engine });
    await importLocal(r); await importLocal(r, PLAIN);
    const [a, b] = (await localRows(r));
    sw.hashDown(true);
    await r.app.openRow(a!);
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    assert.equal((await localRows(r)).find((x) => x.id === a!.id)!.hashVersion, PENDING_HASH_VERSION, 'A is stored with a pending hash');
    await r.app.openRow(b!);
    sw.hashDown(false); sw.setState('ready');                       // the revive path re-saves A
    await r.app.editor()!.settled(); await r.app.settled();
    assert.equal((await localRows(r)).find((x) => x.id === a!.id)!.hashVersion, 0, 'A got its real hash');
    assert.equal(r.app.editor()!.doc()!.rowId, b!.id);
    assert.equal(r.app.editorRow()!.id, b!.id);
  });
  test('an edit of the open document still updates the editor row', async () => {
    const r = await ready(); await importLocal(r);
    const a = (await localRows(r))[0]!;
    await r.app.openRow(a);
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    assert.notEqual(r.app.editorRow()!.hash, a.hash);
    assert.equal(r.app.editorRow()!.id, a.id);
  });
});

/** The `fit` namespace of the host, answered by the fake engine: the REAL client (createEngineClient) runs over it, so meta is only known after info() or a validate/evaluate. */
function fitNamespace(base: EngineClient): Record<string, (p?: never) => Promise<unknown>> {
  type P = { fit: Parameters<EngineClient['hash']>[0]; [k: string]: unknown };
  return {
    info: () => base.info(), parse: (p: { text: string }) => base.parse(p.text), render: (p: P & { name: string }) => base.render(p.fit, p.name).then((text) => ({ text })),
    hash: (p: P) => base.hash(p.fit), toEsi: (p: P & { name: string; description: string }) => base.toEsi(p.fit, p.name, p.description),
    fromEsi: (p: { fitting: Parameters<EngineClient['fromEsi']>[0] }) => base.fromEsi(p.fitting),
    validate: (p: P & { skills: never }) => base.validate(p.fit, p.skills), evaluate: (p: P & { skills: never }) => base.evaluate(p.fit, p.skills),
    searchItems: (p: never) => base.searchItems(p), itemInfo: (p: { typeIds: number[] }) => base.itemInfo(p.typeIds).then((m) => ({ items: [...m.values()], unknown: [], engine: { name: 'fake' } })),
  } as never;
}

describe('Round 2 D2: the real engine client has its meta by the time rows are rehashed', () => {
  test('rows saved with a pending hash get their hash at the next start, over a real createEngineClient', async () => {
    const { createEngineClient } = await import('../src/engine/client.js');
    const r = await ready();
    await importLocal(r, PLAIN);
    const row = (await localRows(r))[0]!; const body = (await r.store().body(row.id))!;
    await r.store().put([{ row: { ...row, hash: `pending:${row.id}`, designKey: `pending:${row.id}`, hashVersion: PENDING_HASH_VERSION, updatedAt: '2026-11-06T00:00:00.000Z' }, body, owner: null }]);
    const ns = fitNamespace(r.engine);
    const real = createEngineClient({ namespace: () => ns });
    assert.equal(real.meta(), null, 'a fresh real client knows no meta');
    const again = await rigOver(r, { engine: real });
    await again.app.start(); await again.app.settled();
    const after = (await localRows(r))[0]!;
    assert.equal(after.hashVersion, 0); assert.equal(after.hash, row.hash); assert.equal(after.designKey, row.designKey);
  });
});

describe('Round 2 D5: a failed characters.list never cleans ui:v1', () => {
  test('the stored character ids and expanded keys stay', async () => {
    const stale = { lastFit: null, expanded: ['root:local', `owner:char:${A.id}`, 'owner:char:777'], picks: [], lastCharacter: 777, damagePattern: 'uniform' as const };
    const r = await rig({ listFails: true }); await r.storage.set({ key: 'ui:v1', value: stale });
    await r.app.start(); await r.app.settled();
    assert.deepEqual(await r.storage.get({ key: 'ui:v1' }), stale);
  });
  test('the same with a store that does not open', async () => {
    const stale = { lastFit: null, expanded: ['owner:char:777'], picks: [], lastCharacter: 777, damagePattern: 'uniform' as const };
    const r = await rig({ listFails: true, openFails: true }); await r.storage.set({ key: 'ui:v1', value: stale });
    await r.app.start(); await r.app.settled();
    assert.deepEqual(await r.storage.get({ key: 'ui:v1' }), stale);
  });
});

describe('Round 2 D6: bootApp caps the engine at 4 calls in flight', () => {
  test('ten concurrent calls on the booted app reach the host namespace four at a time', async () => {
    const { bootApp } = await import('../src/app/app.js');
    const g = globalThis as unknown as { eveCyno?: unknown };
    const before = g.eveCyno;
    let live = 0; let peak = 0;
    const slow = async (): Promise<unknown> => { live++; peak = Math.max(peak, live); await new Promise((res) => setTimeout(res, 5)); live--; return []; };
    g.eveCyno = { settings: { get: async () => ({}), onChanged: () => undefined }, fit: { info: slow, itemInfo: slow, parse: slow, hash: slow } };
    try {
      const app = await bootApp();
      await Promise.all(Array.from({ length: 10 }, (_, i) => app.engine().itemInfo([i + 1])));
      assert.equal(peak, 4);
      app.stop();
    } finally { g.eveCyno = before; }
  });
});

describe('Round 2 D7: a ready transition with nothing stale reads and reloads nothing', () => {
  test('rows at the current hash version: no store.rows call, no tree reload', async () => {
    const sw = switchable(); const r = await ready({ engine: sw.engine });
    await importLocal(r); await importLocal(r, PLAIN);
    await r.app.expand('root:local'); await r.app.settled();
    const raw = r.store() as unknown as { rows: LibraryStore['rows']; counts: LibraryStore['counts'] };
    const rows = raw.rows.bind(raw); const counts = raw.counts.bind(raw); let reads = 0;
    raw.rows = (q) => { reads++; return rows(q); }; raw.counts = () => { reads++; return counts(); };
    sw.setState('stopped'); sw.setState('ready'); await r.app.settled();
    assert.equal(reads, 0);
  });
  test('a row saved without a hash is rehashed on the next ready transition (the editor save clears the "nothing stale" mark)', async () => {
    const sw = switchable(); const r = await ready({ engine: sw.engine });
    await importLocal(r); await importLocal(r, PLAIN);
    await r.app.settled();                                           // a pass at start found nothing stale
    const [a, b] = await localRows(r);
    sw.hashDown(true);
    await r.app.openRow(a!);
    await r.app.editor()!.addModule(await burnerOf(r));
    await r.clock.advance(60); await r.app.editor()!.settled(); await r.app.settled();
    await r.app.openRow(b!);                                         // A is no longer open; only the app pass can still help it
    assert.equal((await localRows(r)).find((x) => x.id === a!.id)!.hashVersion, PENDING_HASH_VERSION);
    r.app.editor()!.dispose();                                      // the editor no longer re-saves on ready
    sw.hashDown(false); sw.setState('stopped'); sw.setState('ready'); await r.app.settled();
    assert.equal((await localRows(r)).find((x) => x.id === a!.id)!.hashVersion, 0);
  });
});

describe('F4: no engine means no ESI polling and an honest text on My characters', () => {
  function engineWith(initial: string) {
    const base = createFakeEngine(); let st = initial; const fns = new Set<(s: any) => void>();
    const engine = { ...base, state: () => st, onState: (f: (s: any) => void) => { fns.add(f); return () => { fns.delete(f); }; },
      fromEsi: (f: any) => (st === 'ready' ? base.fromEsi(f) : Promise.reject(Object.assign(new Error('There is no fitting engine in this host.'), { code: 'absent' }))) } as unknown as FakeEngine;
    return { engine, base, set: (s: string) => { st = s; for (const f of [...fns]) f(s); } };
  }
  test('starting engine: waiting text, no Not read chip; ready brings the list without a refresh', async () => {
    const e = engineWith('starting'); const r = await ready({ engine: e.engine });
    r.esi.scriptAll(esiOk([await esiFitting(e.base, 11, RIFTER)]));
    await r.app.expand('root:characters'); await r.app.refreshCharacter(A.id); await r.app.settled();
    const st = r.app.state().characters.list[0]!.state;
    assert.deepEqual([st.kind, st.text, st.chip], ['starting', t('fm.ed.5.starting'), undefined]);
    assert.equal(r.rec.of('esi', 'get').length, 0);
    e.set('ready'); await r.clock.advance(0); await r.app.settled();
    assert.equal(r.app.state().characters.list[0]!.state.kind, 'live'); assert.equal(r.app.state().fits, 1);
  });
  test('the real race: saved prefs expand the character and open a fit, the engine is starting and turns ready on the first itemInfo (during start()): the character is live after settled(), no refresh', async () => {
    const e = engineWith('starting');
    let flipped = false;   // ready is announced once, the way the real client does it: a second event would hide the lost first one
    const engine = { ...e.engine, itemInfo: async (ids: number[]) => { const out = await e.base.itemInfo(ids); if (!flipped) { flipped = true; e.set('ready'); } return out; } } as unknown as FakeEngine;
    const r = await rig({ engine });
    const seed = createIdbStore({ idb: r.idb.factory, files: r.storeFiles, engine: e.base, now: () => new Date(r.clock.now()).toISOString() });
    await seed.open();
    const local = localEntry('Seed fit'); local.body = { ...local.body, fit: (await e.base.parse(RIFTER)).fits[0]!.fit } as never;
    await seed.put([local]);
    await savePrefs(r.storage, { lastFit: local.row.id, expanded: ['root:characters', `owner:char:${A.id}`, 'root:local', 'folder:@unfiled'], picks: [], lastCharacter: A.id, damagePattern: 'uniform', damageCustom: [25, 25, 25, 25] });
    r.esi.scriptAll(esiOk([await esiFitting(e.base, 11, RIFTER)]));
    await r.app.start(); await r.app.settled(); await r.clock.advance(0); await r.app.settled();
    const st = r.app.state().characters.list[0]!.state;
    assert.equal(st.kind, 'live', `character state ${st.kind}`); assert.notEqual(st.text, t('fm.ed.5.lists')); assert.equal(r.app.state().fits, 2, 'the seeded Local fit and the ESI fit');
  });
  test('absent engine: the character shows the engine text, ESI is not asked, a quarter of an hour of timers asks nothing; ready brings the list', async () => {
    const e = engineWith('absent'); const r = await ready({ engine: e.engine });
    r.esi.scriptAll(esiOk([await esiFitting(e.base, 11, RIFTER)]));
    await r.app.expand('root:characters'); await r.app.refreshCharacter(A.id); await r.app.settled();
    const st = r.app.state().characters.list[0]!.state;
    assert.deepEqual([st.kind, st.text], ['engine', t('fm.ed.5.lists')]);
    assert.equal(r.rec.of('esi', 'get').length, 0);
    await r.clock.advance(15 * 60_000); await r.app.settled();
    assert.equal(r.rec.of('esi', 'get').length, 0, 'no timer polls ESI');
    e.set('ready'); await r.clock.advance(0); await r.app.settled();
    assert.equal(r.app.state().characters.list[0]!.state.kind, 'live'); assert.equal(r.app.state().fits, 1);
  });
});

describe('FM-M4: the page copy keeps the keyboard position', () => {
  test('the element that had the focus has it again after the copy', () => {
    const doc = new FakeDocument();
    const make = doc.createElement.bind(doc);
    doc.createElement = (tag: string) => { const n = make(tag); if (tag === 'textarea') n.select = () => { n.focus(); }; return n; };   // a real textarea takes the focus on select()
    (doc as any).execCommand = (cmd: string) => cmd === 'copy';
    const button = doc.body.appendChild(doc.createElement('button')); button.focus();
    assert.equal(pageCopy(doc as unknown as Document)('x'), true);
    assert.ok(doc.activeElement === button, 'the button is focused again');
    assert.ok(doc.body.childNodes.every((n) => n.tagName?.toLowerCase() !== 'textarea'), 'the hidden textarea is gone');
  });
});

// The damage pattern is plugin-owned (ui:v1, no host setting). It reaches the engine in evaluate (options.damagePattern), one value for
// every caller; uniform is the engine's default and is not sent.
describe('damagePattern reaches evaluate (T11.5)', () => {
  function recording(): { engine: EngineClient; options: unknown[] } {
    const base = createFakeEngine(); const options: unknown[] = [];
    return { options, engine: { ...base, evaluate: async (fit, skills, o, p) => { options.push(o); return base.evaluate(fit, skills, o, p); } } };
  }
  const ask = async (r: Rig) => { const row = (await localRows(r))[0]!; const body = await r.store().body(row.id); return r.app.engine().evaluate((body as { fit: Parameters<EngineClient['evaluate']>[0] }).fit, { kind: 'allV' }); };
  const later = async (e: { engine: EngineClient }, stored: unknown): Promise<Rig> => {       // a start with ui:v1 already holding a pick (a restart, or another window)
    const r = await rig({ engine: e.engine }); await r.storage.set({ key: 'ui:v1', value: stored }); await r.app.start(); await r.app.settled(); return r;
  };
  test('the default (uniform) sends no damagePattern', async () => {
    const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
    await ask(r);
    assert.equal(r.app.damagePattern(), 'uniform');
    assert.ok(e.options.length > 0);
    assert.ok(e.options.every((o) => (o as { damagePattern?: string } | undefined)?.damagePattern === undefined));
  });
  test('a host setting named damagePattern is not read any more', async () => {
    const e = recording(); const r = await ready({ engine: e.engine, settings: { damagePattern: 'thermal' } }); await importLocal(r);
    await ask(r);
    assert.equal(r.app.damagePattern(), 'uniform');
    assert.ok(e.options.every((o) => (o as { damagePattern?: string } | undefined)?.damagePattern === undefined));
  });
  test('thermal in ui:v1 at the start: every evaluate carries it, whoever asks, and keeps the other options', async () => {
    const e = recording();
    const r = await later(e, { lastFit: null, expanded: [], picks: [], lastCharacter: null, damagePattern: 'thermal' }); await importLocal(r);
    e.options.length = 0;
    await ask(r);
    await r.app.engine().evaluate((await r.store().body((await localRows(r))[0]!.id) as never as { fit: never }).fit, { kind: 'allV' }, { defaultAmmo: false });
    assert.equal(r.app.damagePattern(), 'thermal');
    assert.deepEqual(e.options, [{ damagePattern: 'thermal' }, { defaultAmmo: false, damagePattern: 'thermal' }]);
  });
  test('setDamagePattern applies to the next evaluate, and the open editor computes again with it', async () => {
    const e = recording(); const r = await ready({ engine: e.engine });
    await importLocal(r);
    await r.app.openRow((await localRows(r))[0]!); await r.app.editor()!.settled(); await r.app.settled();
    e.options.length = 0;
    r.app.setDamagePattern('kinetic'); await r.clock.flush(); await r.app.editor()!.settled(); await r.app.settled();
    assert.ok(e.options.length >= 1, 'the editor evaluated again');
    assert.ok(e.options.every((o) => (o as { damagePattern?: string }).damagePattern === 'kinetic'));
  });
  test('the pick is stored in ui:v1 beside the other keys, and a new start holds it (one value across windows and restarts)', async () => {
    const r = await ready();
    await importLocal(r);
    r.app.setDamagePattern('explosive'); await r.app.settled();
    const v = (await r.storage.get({ key: 'ui:v1' })) as Record<string, unknown>;
    assert.equal(v.damagePattern, 'explosive');
    assert.deepEqual(Object.keys(v).sort(), ['damagePattern', 'expanded', 'lastCharacter', 'lastFit', 'picks']);
    const e = recording(); const again = await later(e, v); await importLocal(again);
    assert.equal(again.app.damagePattern(), 'explosive');
    e.options.length = 0; await ask(again);
    assert.deepEqual(e.options, [{ damagePattern: 'explosive' }]);
  });
  // One value for every window: a second window shows the pick of the first once it is shown or focused again (ui:v1 is re-read; there is no storage event). No write comes back.
  describe('across windows', () => {
    async function two() {
      const e = recording(); const w1 = await ready({ engine: e.engine }); await importLocal(w1);
      const w2 = await rigOver(w1); await w2.app.start(); await w2.app.settled();
      await w2.app.openRow((await localRows(w2))[0]!); await w2.app.editor()!.settled(); await w2.app.settled();
      return { e, w1, w2 };
    }
    const sets = (r: Rig) => r.rec.of('storage', 'set').length;
    test('a pick in window 1 reaches window 2 when it becomes visible again: the value, the recompute of its editor, and no write', async () => {
      const { e, w1, w2 } = await two();
      w1.app.setDamagePattern('thermal'); await w1.app.settled();
      assert.equal(w2.app.damagePattern(), 'uniform', 'nothing arrives before the window is shown again');
      w2.visibility.set('hidden'); w2.visibility.set('visible'); await w2.app.settled(); await w2.clock.flush(); await w2.app.editor()!.settled(); await w2.app.settled();
      assert.equal(w2.app.damagePattern(), 'thermal');
      assert.equal((e.options.at(-1) as { damagePattern?: string }).damagePattern, 'thermal', 'the open editor of window 2 computed again with it');
      const n = sets(w1);
      w2.visibility.set('hidden'); w2.visibility.set('visible'); await w2.app.settled(); await w2.clock.flush();
      assert.equal(sets(w1), n, 'a window that only reads writes nothing: no loop');
    });
    test('a pick in window 1 reaches window 2 when it gains focus; and back again from window 2', async () => {
      const { w1, w2 } = await two();
      w1.app.setDamagePattern('em'); await w1.app.settled();
      w2.visibility.focus(); await w2.app.settled(); await w2.clock.flush();
      assert.equal(w2.app.damagePattern(), 'em');
      w2.app.setDamagePattern('kinetic'); await w2.app.settled();
      w1.visibility.focus(); await w1.app.settled(); await w1.clock.flush();
      assert.equal(w1.app.damagePattern(), 'kinetic');
      const n = sets(w1); let told = 0; w1.app.subscribe(() => { told++; });
      w1.visibility.focus(); await w1.app.settled(); await w1.clock.flush();
      assert.equal(sets(w1), n); assert.equal(told, 0, 'the same value again changes nothing');
    });
    test('a stale window never writes the pattern back: window 2 persists other ui:v1 keys after window 1 picked, and the pick stays', async () => {
      const { w1, w2 } = await two();
      w1.app.setDamagePattern('thermal'); await w1.app.settled();
      assert.equal(w2.app.damagePattern(), 'uniform', 'window 2 still holds the old value in memory');
      w2.app.collapse('root:local'); await w2.app.expand('root:local'); await w2.app.openRow((await localRows(w2))[0]!); await w2.app.settled();
      // Catches: ui:v1 saved as one whole object, so a window that never picked wrote its older pattern over the newer pick.
      assert.equal(((await w1.storage.get({ key: 'ui:v1' })) as Record<string, unknown>).damagePattern, 'thermal');
      w2.app.setDamagePattern('em'); await w2.app.settled();
      assert.equal(((await w1.storage.get({ key: 'ui:v1' })) as Record<string, unknown>).damagePattern, 'em', 'an explicit pick does write');
    });
    // the pick of this window is in flight (its write has not landed); a focus must not read the old stored value back over it.
    test('a focus while the pick is still being written keeps the pick (the sync waits for the write)', async () => {
      const { w1 } = await two();
      let release!: () => void; const gate = new Promise<void>((res) => { release = res; });
      const set = w1.storage.set.bind(w1.storage);
      w1.storage.set = async (a: Parameters<typeof set>[0]) => { await gate; return set(a); };
      w1.app.setDamagePattern('thermal');
      w1.visibility.focus(); w1.visibility.set('hidden'); w1.visibility.set('visible');
      for (let i = 0; i < 30; i++) await Promise.resolve();
      assert.equal(w1.app.damagePattern(), 'thermal', 'the stored value is still the old one: it is not read back over the pick');
      release(); await w1.app.settled(); await w1.clock.flush();
      assert.equal(w1.app.damagePattern(), 'thermal');
      assert.equal(((await w1.storage.get({ key: 'ui:v1' })) as Record<string, unknown>).damagePattern, 'thermal');
    });
    test('the pick writes its own key only: what another window stored under the other keys stays', async () => {
      const { w2 } = await two();
      const stored = (await w2.storage.get({ key: 'ui:v1' })) as Record<string, unknown>;
      await w2.storage.set({ key: 'ui:v1', value: { ...stored, expanded: ['root:local', 'folder:@unfiled'], lastFit: 'from-window-1', picks: ['p'] } });
      w2.app.setDamagePattern('em'); await w2.app.settled();
      const after = (await w2.storage.get({ key: 'ui:v1' })) as Record<string, unknown>;
      assert.equal(after.damagePattern, 'em');
      assert.deepEqual([after.expanded, after.lastFit, after.picks], [['root:local', 'folder:@unfiled'], 'from-window-1', ['p']]);
    });
    test('an odd stored value on focus reads as the default, as at the start', async () => {
      const { w1, w2 } = await two();
      w1.app.setDamagePattern('explosive'); await w1.app.settled();
      w2.visibility.focus(); await w2.app.settled();
      await w1.storage.set({ key: 'ui:v1', value: { damagePattern: 'npc' } });
      w2.visibility.focus(); await w2.app.settled();
      assert.equal(w2.app.damagePattern(), 'uniform', 'an odd stored value reads as the default, as at the start');
    });
  });
  test('an unknown pick is refused; the same pick again does nothing; a change tells the subscribers', async () => {
    const r = await ready(); let n = 0; r.app.subscribe(() => { n++; });
    r.app.setDamagePattern('npc' as never); assert.equal(r.app.damagePattern(), 'uniform'); assert.equal(n, 0);
    r.app.setDamagePattern('em'); assert.equal(r.app.damagePattern(), 'em'); assert.equal(n, 1);
    r.app.setDamagePattern('em'); assert.equal(n, 1);
  });
  test('an explicit pattern from a caller is kept', async () => {
    const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r); r.app.setDamagePattern('em');
    e.options.length = 0;
    await r.app.engine().evaluate((await r.store().body((await localRows(r))[0]!.id) as never as { fit: never }).fit, { kind: 'allV' }, { damagePattern: 'explosive' });
    assert.deepEqual(e.options, [{ damagePattern: 'explosive' }]);
  });
  // API 1.31.0: the picker has 29 presets and a custom split; custom goes out as damageWeights, never together with damagePattern.
  describe('custom split and the 29 presets (API 1.31.0)', () => {
    const body = async (r: Rig) => (await r.store().body((await localRows(r))[0]!.id) as never as { fit: Parameters<EngineClient['evaluate']>[0] }).fit;
    test('a preset of the new families is sent by id', async () => {
      const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
      r.app.setDamagePattern('abyssTriglavian'); e.options.length = 0; await ask(r);
      assert.deepEqual(e.options, [{ damagePattern: 'abyssTriglavian' }]);
      assert.equal(r.app.damagePattern(), 'abyssTriglavian');
    });
    test('setDamageCustom stores the split, picks custom, and the engine gets damageWeights and no damagePattern', async () => {
      const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
      r.app.setDamageCustom([40, 30, 20, 10]); await r.app.settled();
      assert.equal(r.app.damagePattern(), 'custom'); assert.deepEqual(r.app.damageCustom(), [40, 30, 20, 10]);
      e.options.length = 0; await ask(r);
      assert.deepEqual(e.options, [{ damageWeights: { em: 40, thermal: 30, kinetic: 20, explosive: 10 } }]);
      const v = (await r.storage.get({ key: 'ui:v1' })) as Record<string, unknown>;
      assert.equal(v.damagePattern, 'custom'); assert.deepEqual(v.damageCustom, [40, 30, 20, 10]);
    });
    test('an invalid split is ignored: no pick, no write, no notice', async () => {
      const r = await ready(); let n = 0; r.app.subscribe(() => { n++; });
      for (const bad of [[40, 30, 20, 20], [0, 0, 0, 0], [-10, 60, 25, 25], [25.5, 24.5, 25, 25], [Number.NaN, 25, 25, 50], [50, 50, 0]] as unknown as Array<[number, number, number, number]>) r.app.setDamageCustom(bad);
      assert.equal(r.app.damagePattern(), 'uniform'); assert.deepEqual(r.app.damageCustom(), [25, 25, 25, 25]); assert.equal(n, 0);
    });
    test('a custom pick survives a restart; a preset pick keeps the stored split for the Custom tab', async () => {
      const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
      r.app.setDamageCustom([10, 20, 30, 40]); await r.app.settled();
      r.app.setDamagePattern('em'); await r.app.settled();
      const v = (await r.storage.get({ key: 'ui:v1' })) as Record<string, unknown>;
      assert.equal(v.damagePattern, 'em'); assert.deepEqual(v.damageCustom, [10, 20, 30, 40], 'the split stays after a preset pick');
      const again = await later(e, { ...v, damagePattern: 'custom' }); await importLocal(again);
      assert.equal(again.app.damagePattern(), 'custom'); assert.deepEqual(again.app.damageCustom(), [10, 20, 30, 40]);
      e.options.length = 0; await ask(again);
      assert.deepEqual(e.options, [{ damageWeights: { em: 10, thermal: 20, kinetic: 30, explosive: 40 } }]);
    });
    test('custom picked with no stored split reads as the uniform split; an odd stored split reads as the default', async () => {
      const e = recording();
      const r = await later(e, { damagePattern: 'custom', damageCustom: [90, 90, 1, 1] }); await importLocal(r);
      assert.equal(r.app.damagePattern(), 'custom'); assert.deepEqual(r.app.damageCustom(), [25, 25, 25, 25]);
    });
    test('the open editor computes again on a custom edit', async () => {
      const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
      await r.app.openRow((await localRows(r))[0]!); await r.app.editor()!.settled(); await r.app.settled();
      e.options.length = 0;
      r.app.setDamageCustom([70, 10, 10, 10]); await r.clock.flush(); await r.app.editor()!.settled(); await r.app.settled();
      assert.ok(e.options.length >= 1);
      assert.ok(e.options.every((o) => JSON.stringify(o) === JSON.stringify({ damageWeights: { em: 70, thermal: 10, kinetic: 10, explosive: 10 } })));
    });
    test('the custom split changes the numbers the table shows; the uniform split does not change them', async () => {
      const r = await ready(); await importLocal(r);
      const fit = await body(r);
      const uniform = (await r.app.engine().evaluate(fit, { kind: 'allV' })).stats.tank.ehp;
      r.app.setDamageCustom([0, 0, 0, 100]); await r.app.settled();
      const custom = (await r.app.engine().evaluate(fit, { kind: 'allV' })).stats.tank.ehp;
      assert.notEqual(custom, uniform);
      r.app.setDamageCustom([25, 25, 25, 25]); await r.app.settled();
      assert.equal((await r.app.engine().evaluate(fit, { kind: 'allV' })).stats.tank.ehp, uniform);
    });
    test('a caller\'s own damagePattern or damageWeights wins and the pick adds nothing', async () => {
      const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
      r.app.setDamageCustom([40, 30, 20, 10]); e.options.length = 0;
      const fit = await body(r);
      await r.app.engine().evaluate(fit, { kind: 'allV' }, { damagePattern: 'explosive' });
      await r.app.engine().evaluate(fit, { kind: 'allV' }, { damageWeights: { em: 1, thermal: 0, kinetic: 0, explosive: 0 } });
      assert.deepEqual(e.options, [{ damagePattern: 'explosive' }, { damageWeights: { em: 1, thermal: 0, kinetic: 0, explosive: 0 } }]);
    });
    test('solve and jobStart carry the weights, with the other options kept and no damagePattern', async () => {
      const base = createFakeEngine(); const solves: unknown[] = []; const jobs: unknown[] = [];
      const engine: EngineClient = { ...base,
        solve: async (p, pr) => { solves.push(p.options); return base.solve(p, pr); },
        jobStart: async (s) => { jobs.push(s.options); return base.jobStart(s); } };
      const r = await ready({ engine }); await importLocal(r);
      const fit = await body(r);
      const policy: Parameters<EngineClient['solve']>[0]['policy'] = { gates: [], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' };
      r.app.setDamageCustom([40, 30, 20, 10]);
      await r.app.engine().solve({ kind: 'downgrade', fit, skills: { kind: 'allV' }, policy, options: { prices: [[1, 2]] } });
      await r.app.engine().jobStart({ kind: 'convert', fits: [{ ref: 'a', fit }], hulls: [fit.hullTypeId], skills: { kind: 'allV' }, policy });
      const w = { em: 40, thermal: 30, kinetic: 20, explosive: 10 };
      assert.deepEqual([solves.pop(), jobs.pop()], [{ prices: [[1, 2]], damageWeights: w }, { damageWeights: w }]);
    });
    test('the editor stamp separates two custom splits and a custom split from the preset', async () => {
      const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
      await r.app.openRow((await localRows(r))[0]!); await r.app.editor()!.settled(); await r.app.settled();
      const n = e.options.length;
      r.app.setDamageCustom([40, 30, 20, 10]); await r.clock.flush(); await r.app.editor()!.settled(); await r.app.settled();
      const a = e.options.length; assert.ok(a > n, 'a custom split recomputes');
      r.app.setDamageCustom([40, 30, 10, 20]); await r.clock.flush(); await r.app.editor()!.settled(); await r.app.settled();
      assert.ok(e.options.length > a, 'another custom split recomputes');
    });
  });
  // "as flown" EHP of a solve and the compare baseline must use the pattern of the table evaluates. solve and jobStart go through the same engine the evaluates do.
  test('solve and jobStart carry the pattern too; uniform sends none; a caller\'s own pattern wins', async () => {
    const base = createFakeEngine(); const solves: unknown[] = []; const jobs: unknown[] = [];
    const engine: EngineClient = { ...base,
      solve: async (p, pr) => { solves.push(p.options); return base.solve(p, pr); },
      jobStart: async (s) => { jobs.push(s.options); return base.jobStart(s); } };
    const r = await ready({ engine }); await importLocal(r);
    const fit = (await r.store().body((await localRows(r))[0]!.id) as never as { fit: Parameters<EngineClient['evaluate']>[0] }).fit;
    const policy: Parameters<EngineClient['solve']>[0]['policy'] = { gates: [], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' };
    const ask = async (options?: { damagePattern?: 'em' | 'explosive'; prices?: Array<[number, number]> }) => {
      await r.app.engine().solve({ kind: 'downgrade', fit, skills: { kind: 'allV' }, policy, ...(options ? { options } : {}) });
      await r.app.engine().jobStart({ kind: 'convert', fits: [{ ref: 'a', fit }], hulls: [fit.hullTypeId], skills: { kind: 'allV' }, policy, ...(options ? { options } : {}) });
    };
    await ask();
    assert.deepEqual([solves.pop(), jobs.pop()], [undefined, undefined], 'uniform is the engine default and is not sent');
    r.app.setDamagePattern('thermal');
    await ask();
    assert.deepEqual([solves.pop(), jobs.pop()], [{ damagePattern: 'thermal' }, { damagePattern: 'thermal' }]);
    await ask({ prices: [[1, 2]] });
    assert.deepEqual([solves.pop(), jobs.pop()], [{ prices: [[1, 2]], damagePattern: 'thermal' }, { prices: [[1, 2]], damagePattern: 'thermal' }], 'the other options are kept');
    await ask({ damagePattern: 'explosive' });
    assert.deepEqual([solves.pop(), jobs.pop()], [{ damagePattern: 'explosive' }, { damagePattern: 'explosive' }]);
  });
});

// "Compare" on a solver result: the found fit becomes a Local draft, as Open draft makes it, and the compare view opens with the original first and the draft second.
describe('compareFound (SV-3 Compare)', () => {
  test('the found fit is stored as a new draft, the two are the Compare picks (original first), the compare view is up', async () => {
    const r = await ready(); await importLocal(r);
    const orig = (await localRows(r))[0]!;
    await r.app.openRow(orig); await r.app.editor()!.settled(); await r.app.settled();
    const found = structuredClone((await r.store().body(orig.id) as never as { fit: Parameters<EngineClient['evaluate']>[0] }).fit);
    found.modules = found.modules.slice(1);
    const before = (await localRows(r)).length;
    let ok: boolean | null = null; void r.app.compareFound(found).then((v) => { ok = v; });
    for (let i = 0; i < 200 && ok === null; i++) { await r.clock.advance(100); await new Promise<void>((res) => setImmediate(res)); }       // the editor's save waits for the manual clock
    assert.equal(ok, true);
    await r.app.settled();
    const draft = r.app.editorRow()!;
    assert.notEqual(draft.id, orig.id);
    assert.equal((await localRows(r)).length, before + 1, 'one new draft');
    assert.deepEqual(r.app.state().picks, [orig.id, draft.id]);
    assert.equal(r.app.state().focus, 'compare');
    assert.deepEqual(((await r.store().body(draft.id)) as unknown as { fit: { modules: unknown[] } }).fit.modules.length, found.modules.length);
    assert.equal(((await r.store().body(orig.id)) as unknown as { fit: { modules: unknown[] } }).fit.modules.length, found.modules.length + 1, 'the original is as it was');
  });
  /** Asks compareFound and runs the manual clock until it answers (the editor's save waits for the clock). */
  async function ask(r: Rig, found: Parameters<EngineClient['evaluate']>[0]): Promise<boolean | null> {
    let ok: boolean | null = null; void r.app.compareFound(found).then((v) => { ok = v; });
    for (let i = 0; i < 200 && ok === null; i++) { await r.clock.advance(100); await new Promise<void>((res) => setImmediate(res)); }
    return ok;
  }
  const foundOf = async (r: Rig, id: string) => { const f = structuredClone((await r.store().body(id) as never as { fit: Parameters<EngineClient['evaluate']>[0] }).fit); f.modules = f.modules.slice(1); return f; };
  test('L6: a Compare all view that was up is gone when the compare of the draft opens', async () => {
    const r = await ready(); await importLocal(r);
    const orig = (await localRows(r))[0]!;
    await r.app.openRow(orig); await r.app.editor()!.settled(); await r.app.settled();
    r.app.compareAcross({ comparison: () => [{}, {}] } as never, 'Rifter');
    assert.notEqual(r.app.state().cross, null, 'the cross compare is up');
    assert.equal(await ask(r, await foundOf(r, orig.id)), true);
    assert.equal(r.app.state().cross, null, 'the two-fit compare shows, not the cross view');
    assert.equal(r.app.state().focus, 'compare');
  });
  test('L6: a new fit started and not yet saved is the open document: nothing is adopted, nothing compared', async () => {
    const r = await ready(); await importLocal(r);
    const orig = (await localRows(r))[0]!;
    await r.app.openRow(orig); await r.app.editor()!.settled(); await r.app.settled();
    const found = await foundOf(r, orig.id);
    r.app.startFit({ typeId: orig.hullTypeId, name: orig.hullName });                                         // shownRow is still the previous fit; the first save has not landed
    const before = JSON.stringify(r.app.editor()!.doc()!.fit);
    assert.notEqual(r.app.editor()!.doc()!.rowId, r.app.editorRow()!.id, 'the open document is not the shown row');
    assert.equal(await ask(r, found), false);
    assert.equal(JSON.stringify(r.app.editor()!.doc()!.fit), before, 'the started fit was not replaced');
    assert.deepEqual(r.app.state().picks, []);
    assert.notEqual(r.app.state().focus, 'compare');
  });
  test('L6: a pasted document has no row: it is not replaced silently, nothing is compared', async () => {
    const r = await ready(); await importLocal(r);
    const orig = (await localRows(r))[0]!;
    await r.app.openRow(orig); await r.app.editor()!.settled(); await r.app.settled();
    const found = await foundOf(r, orig.id);
    await r.app.editor()!.openText(RIFTER); await r.app.editor()!.settled();
    assert.equal(r.app.editor()!.doc()!.rowId, '', 'a pasted document has no row');
    const before = JSON.stringify(r.app.editor()!.doc()!.fit);
    assert.equal(await ask(r, found), false);
    assert.equal(JSON.stringify(r.app.editor()!.doc()!.fit), before, 'the pasted fit was not replaced');
    assert.deepEqual(r.app.state().picks, []);
  });
  test('without an open stored fit nothing happens', async () => {
    const r = await ready();
    assert.equal(await r.app.compareFound({ hullTypeId: 1, modules: [], drones: [], cargo: [], implants: [] } as never), false);
    assert.deepEqual(r.app.state().picks, []);
  });
});

// The prices request. Only the open fit's items, as `Name xN` lines; no fit name, no other fit, no character data. The setting gates everything.
describe('prices (T11.6)', () => {
  const SECRET_TITLE = '[Rifter, Secret Fit Title]';
  const FIT_A = [SECRET_TITLE, 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');
  const FIT_B = ['[Merlin, Other Fit]', 'Medium Shield Extender II', '', '', '', '', '', ''].join('\n');
  const priced: DataApiResult = { ok: true, tool: 'appraise_items', data: null, attribution: [], text: '**Estimated value (ESI average prices): 412,600,000.00 ISK**\n  Rifter x1 @ 1,000,000.00 = 1,000,000.00 ISK' };
  const calls = (r: Rig) => r.rec.of('dataapi', 'call').filter((c) => (c.args as { tool: string }).tool === 'appraise_items').map((c) => (c.args as { arguments: Record<string, unknown> }).arguments);
  async function open(settings: Record<string, unknown>) {
    const r = await ready({ settings });
    r.dataapi.script('appraise_items', daOk(priced));
    await importLocal(r, FIT_A); await importLocal(r, FIT_B);
    const row = (await localRows(r)).find((x) => x.name === 'Secret Fit Title')!;
    await r.app.openRow(row); await r.app.editor()!.settled(); await r.app.settled();
    return { r, fit: r.app.editor()!.doc()!.fit };
  }
  test('off (the default): no appraise_items call, whatever is open or picked; the state is off', async () => {
    const { r, fit } = await open({});
    assert.deepEqual(r.app.prices().state(fit), { kind: 'off' });
    await r.clock.advance(30_000);
    assert.equal(calls(r).length, 0);
  });
  test('on: one call after the debounce, argument `items` only, lines `Name xN` of the open fit only', async () => {
    const { r, fit } = await open({ showPrices: true });
    assert.deepEqual(r.app.prices().state(fit), { kind: 'loading' });
    await r.clock.advance(5_000); await r.app.settled();
    const sent = calls(r);
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]!), ['items']);
    const lines = String(sent[0]!.items).split('\n');
    assert.ok(lines.length >= 4);
    for (const l of lines) assert.match(l, /^[^\n]+ x\d+$/);
    const text = lines.join('\n');
    for (const forbidden of ['Secret Fit Title', 'Other Fit', 'Merlin', 'Medium Shield Extender II', A.name, String(A.id), 'Fixture Pilot', 'allV', 'skill']) assert.equal(text.includes(forbidden), false, forbidden);
    for (const wanted of ['Rifter x1', 'Gyrostabilizer II x1', '1MN Afterburner II x1', '200mm AutoCannon II x1', 'Barrage S x1']) assert.ok(lines.includes(wanted), wanted);
    assert.equal(r.app.prices().state(fit).kind, 'ready');
  });
  test('the privacy recorder: no other call of the dataapi carries an item of another fit or a character, and nothing is stored', async () => {
    const { r, fit } = await open({ showPrices: true });
    r.app.prices().state(fit); await r.clock.advance(5_000); await r.app.settled();
    const all = JSON.stringify(r.rec.of('dataapi', 'call'));
    for (const forbidden of ['Secret Fit Title', 'Other Fit', 'Fixture Pilot', String(A.id)]) assert.equal(all.includes(forbidden), false, forbidden);
    const stored = JSON.stringify(await r.storage.get({ key: 'ui:v1' }));
    assert.equal(/ISK|price|412/i.test(stored), false);
  });
  test('turning the setting on later shows the price; off again drops it', async () => {
    const { r, fit } = await open({});
    r.settings.set('showPrices', true); await r.clock.flush();
    assert.deepEqual(r.app.prices().state(fit), { kind: 'loading' });
    await r.clock.advance(5_000); await r.app.settled();
    assert.equal(r.app.prices().state(fit).kind, 'ready');
    r.settings.set('showPrices', false); await r.clock.flush();
    assert.deepEqual(r.app.prices().state(fit), { kind: 'off' });
  });
  test('the price request waits for the host budget (bulk room) before its call, and the note source is read from the answer', async () => {
    const order: string[] = [];
    const budget = { note: () => undefined, tokens: () => 100, room: async () => { order.push('room'); } };
    const r = await ready({ settings: { showPrices: true }, budget });
    r.dataapi.script('appraise_items', daOk(priced));
    const real = r.dataapi.call; r.dataapi.call = async (p) => { if (p.tool === 'appraise_items') order.push('call'); return real(p); };
    await importLocal(r, FIT_A);
    await r.app.openRow((await localRows(r))[0]!); await r.app.editor()!.settled(); await r.app.settled();
    const fit = r.app.editor()!.doc()!.fit;
    r.app.prices().state(fit); await r.clock.advance(5_000); await r.app.settled();
    const i = order.indexOf('call');
    assert.ok(i > 0 && order[i - 1] === 'room', `room before the call: ${order.join(',')}`);
    const s = r.app.prices().state(fit);
    assert.equal(s.kind === 'ready' && s.source, 'ESI average prices');
  });
  test('the pairs for solve: [typeId, price] of the open fit\'s priced items', async () => {
    const { r, fit } = await open({ showPrices: true });
    const pairs = await r.app.prices().pairs(fit);
    assert.deepEqual(pairs, [[fit.hullTypeId, 1_000_000]]);
  });
});


describe('batch sources and recovered runs read the store a bounded number of times (M4)', () => {
  /** Counts the reads the app makes of the store from now on. */
  function counting(st: LibraryStore): Record<string, number> {
    const n: Record<string, number> = { rows: 0, body: 0, rowsByIds: 0 };
    const any = st as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const k of Object.keys(n)) { const orig = any[k]?.bind(st); if (orig !== undefined) any[k] = (...a: unknown[]) => { n[k]!++; return orig(...a); }; }
    return n;
  }
  const FITS = 12;
  async function library(r: Rig): Promise<LibraryRow[]> {
    const es = Array.from({ length: FITS }, (_, i) => localEntry(`Fit ${i}`, { folderId: 'f1' }));
    await r.store().put(es);
    return es.map((e) => e.row);
  }
  test('Convert for a folder: one listing, then one body per fit, no scan of the roots', async () => {
    const r = await ready(); const rows = await library(r);
    const n = counting(r.store());
    const src = await r.app.ops().batchSource({ folderId: 'f1', label: 'F' });
    assert.equal(src.fits.length, rows.length);
    assert.ok(n.rows! <= 1, `rows() was called ${n.rows} times`);
    assert.equal(n.body, FITS);
  });
  test('Convert for one row: one body read, no listing', async () => {
    const r = await ready(); const rows = await library(r);
    const n = counting(r.store());
    const src = await r.app.ops().batchSource({ row: rows[0]! });
    assert.equal(src.fits.length, 1);
    assert.deepEqual([n.rows, n.body], [0, 1]);
  });
  test('Convert for three checked rows: one body read each, no listing, no scan of the roots', async () => {
    const r = await ready(); const rows = await library(r);
    const n = counting(r.store());
    const src = await r.app.ops().batchSource({ rows: rows.slice(0, 3), label: 'Checked' });
    assert.deepEqual(src.fits.map((f) => f.ref), rows.slice(0, 3).map((x) => x.id));
    assert.equal(src.label, 'Checked');
    assert.deepEqual([n.rows, n.rowsByIds, n.body], [0, 0, 3]);
  });
  test('KI-12: Convert for a collection takes exactly the fits its node lists (Local: not one moved into a folder, not an old \'\' row the node does not show)', async () => {
    const r = await ready();
    const lc = [1, 2].map((b) => collectionEntry('lc', b, { root: 'local', ownerKey: 'local' })); const moved = collectionEntry('lc', 3, { root: 'local', ownerKey: 'local', folderId: 'f1' });
    const blank = collectionEntry('lc', 4, { root: 'local', ownerKey: 'local', folderId: '' });
    const cc = [1, 2].map((b) => collectionEntry('cc', b));
    await r.store().put([...lc, moved, blank, ...cc]);
    await r.store().folders.put({ id: 'f1', parentId: null, name: 'Mine' }, null);
    await r.store().collections.put({ id: 'lc', root: 'local', label: 'Local set', importedAt: '2026-11-01T10:00:00.000Z', doctrines: [] }, null);
    await r.store().collections.put({ id: 'cc', root: 'corporation', label: 'Corp set', importedAt: '2026-11-01T10:00:00.000Z', doctrines: [] }, null);
    const tree = createTreeModel({ store: r.store(), characters: [] });
    await tree.init(await r.store().counts());
    const listed = async (root: string, id: string): Promise<string[]> => {
      await tree.expand(`root:${root}`); await tree.expand(`coll:${id}`);
      const nodes = tree.flatten().flatMap((x) => (x.node ? [x.node] : []));
      const parent = new Map(nodes.map((n) => [n.key, n.parentKey]));
      const under = (k: string | null | undefined): boolean => k !== null && k !== undefined && (k === `coll:${id}` || under(parent.get(k)));
      for (const n of nodes.filter((x) => x.kind !== 'fit' && under(x.key) && x.expandable && !x.expanded)) await tree.expand(n.key);   // doctrine groups, if any
      return tree.flatten().flatMap((x) => (x.node?.kind === 'fit' && under(x.node.parentKey) ? [x.node.row!.id] : [])).sort();
    };
    const local = await listed('local', 'lc');
    assert.deepEqual(local, lc.map((e) => e.row.id).sort(), 'the Local node lists the two fits in no folder');
    assert.deepEqual((await r.app.ops().batchSource({ collectionId: 'lc', label: 'Local set' })).fits.map((f) => f.ref).sort(), local);
    const corp = await listed('corporation', 'cc');
    assert.equal(corp.length, 2);
    assert.deepEqual((await r.app.ops().batchSource({ collectionId: 'cc', label: 'Corp set' })).fits.map((f) => f.ref).sort(), corp);
  });
  test('a recovered run: the rows by id in one read, one body each, no scan of the roots', async () => {
    const r = await ready(); const rows = await library(r);
    const run = { id: 'run-1', jobId: 'job-1', characterId: A.id, folderId: 'f1', refs: rows.map((x) => x.id), hulls: [587], policy: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, read: [] } as never;
    await r.store().folders.put({ id: 'f1', parentId: null, name: 'Conversion results' }, null);
    const n = counting(r.store());
    const data = await r.app.batchRecoverable().attach(run);
    assert.equal(data!.fits.length, FITS);
    assert.equal(n.rows, 0, `rows() was called ${n.rows} times`);
    assert.equal(n.rowsByIds, 1);
    assert.equal(n.body, FITS);
  });
});

describe('deleting the fit that is open in the editor (FM-I1, Fable review 2026-11-10)', () => {
  async function openOne() {
    const r = await ready();
    await importLocal(r);
    const row = (await localRows(r))[0]!;
    await r.app.openRow(row); await r.app.settled();
    assert.equal(r.app.editor()!.state(), 'open');
    return { r, row };
  }
  test('after the delete the editor is closed and a later edit, save window or engine-ready re-save stores nothing', async () => {
    const { r, row } = await openOne();
    await r.app.deleteRows([row.id]);
    assert.equal(r.app.editor()!.state(), 'empty', 'the session is closed');
    assert.equal(r.app.editorRow(), null);
    r.app.editor()!.setTags(['x']);
    await r.app.editor()!.flush(); await r.app.settled();
    await r.clock.advance(60_000); await r.app.settled();
    assert.equal(await r.store().body(row.id), null);
    assert.equal((await localRows(r)).length, 0);
    assert.equal(r.app.state().fits, 0);
  });
  test('an edit made just before the delete is never saved: its timer is cancelled', async () => {
    const { r, row } = await openOne();
    assert.equal(r.app.editor()!.setTags(['x']).ok, true);        // the save window is open
    await r.app.deleteRows([row.id]);
    await r.clock.advance(60_000); await r.app.settled();
    assert.equal(await r.store().body(row.id), null);
    assert.equal((await localRows(r)).length, 0);
  });
  test('a save that already waits on engine.hash when the delete runs never writes the fit back', async () => {
    const base = createFakeEngine(); let gate: Promise<void> | null = null; let waiting = false; let release: () => void = () => undefined;
    const engine: EngineClient = { ...base, hash: async (f, p) => { if (gate) { waiting = true; await gate; } return base.hash(f, p); } };
    const r = await ready({ engine });
    await importLocal(r);
    const row = (await localRows(r))[0]!;
    await r.app.openRow(row); await r.app.settled();
    gate = new Promise<void>((res) => { release = res; });
    assert.equal(r.app.editor()!.setTags(['x']).ok, true);
    await r.clock.advance(60_000);                                // the save window ends: the save starts and waits on the hash
    assert.equal(waiting, true, 'the save waits on the hash');
    const del = r.app.deleteRows([row.id]);
    for (let i = 0; i < 50; i++) await new Promise<void>((res) => setImmediate(res));   // the remove commits (when it does not wait for the save)
    release(); await del;
    for (let i = 0; i < 100; i++) await new Promise<void>((res) => setImmediate(res));   // a save that was not stopped writes by now
    await r.app.settled();
    assert.equal(await r.store().body(row.id), null);
    assert.equal((await localRows(r)).length, 0);
  });
  test('a remove that throws takes the ids out of discarded: the row reopens and its edits are saved', async () => {
    const { r, row } = await openOne();
    const store = r.store(); const remove = store.remove.bind(store);
    store.remove = async () => { throw new Error('remove failed'); };
    await assert.rejects(r.app.deleteRows([row.id]));
    store.remove = remove;
    assert.equal((await localRows(r)).length, 1, 'the row is still in the library');
    await r.app.openRow(row); await r.app.settled();
    assert.equal(r.app.editor()!.setTags(['kept']).ok, true);
    await r.app.editor()!.flush(); await r.app.settled();
    assert.deepEqual((await localRows(r))[0]!.tags, ['kept'], 'the edit was written');
  });
  test('deleting a row that is not open leaves the open fit alone', async () => {
    const { r, row } = await openOne();
    await r.app.deleteRows(['no-such-row']);
    assert.equal(r.app.editor()!.state(), 'open');
    assert.equal(r.app.editor()!.doc()!.rowId, row.id);
  });
});

// The rail's Details popover reads its implants and its second evaluation through the app.
describe('implantDetails (T10: the Details popover of the rail)', () => {
  function recording(): { engine: EngineClient; calls: Array<{ skills: unknown; options: unknown; priority: unknown }> } {
    const base = createFakeEngine(); const calls: Array<{ skills: unknown; options: unknown; priority: unknown }> = [];
    return { calls, engine: { ...base, evaluate: async (fit, skills, o, p) => { calls.push({ skills, options: o, priority: p }); return base.evaluate(fit, skills, o, p); } } };
  }
  const fitOf = async (r: Rig): Promise<Parameters<EngineClient['evaluate']>[0]> => ((await r.store().body((await localRows(r))[0]!.id)) as { fit: Parameters<EngineClient['evaluate']>[0] }).fit;

  test('ids() are the implants of the skill source input (none without a choice); evaluateWithout asks idle with that input minus its implants', async () => {
    const e = recording(); const r = await ready({ engine: e.engine }); await importLocal(r);
    const details = r.app.implantDetails();
    assert.deepEqual(details.ids(), []);
    await r.app.implants().loadSets();
    const set = r.app.implants().sets()!.find((s) => s.members.length > 1)!;
    r.app.implants().choose({ kind: 'set', setId: set.id, setName: set.name });
    assert.deepEqual(details.ids(), r.app.skills().input().implants, 'the same list the rail is computed with');
    assert.ok(details.ids().length > 0);
    e.calls.length = 0;
    await details.evaluateWithout(await fitOf(r));
    assert.equal(e.calls.length, 1);
    assert.equal(e.calls[0]!.priority, 'idle');
    assert.equal((e.calls[0]!.skills as { implants?: unknown }).implants, undefined, 'the skills of the call hold no implants');
    const { implants: _drop, ...rest } = r.app.skills().input() as unknown as Record<string, unknown>;
    assert.deepEqual(e.calls[0]!.skills, rest, 'everything else of the input is kept');
  });
  test('the bonus service is one object, started with the app and stopped with it', async () => {
    const r = await ready(); await importLocal(r);
    assert.equal(r.app.implantBonuses(), r.app.implantBonuses());
    assert.equal(r.app.implantDetails().bonuses, r.app.implantBonuses());
  });
});

describe('implant sets and the Implants menu opener (T12b-2)', () => {
  const draft = { name: 'Abyss tank', slots: { '1': 20121 } };
  test('implantSets() is null while the store is not open (LB-20) and after a store that cannot be opened', async () => {
    const r = await rig({ noStore: true });
    assert.equal(r.app.implantSets(), null);
    await r.app.start();
    assert.equal(r.app.implantSets(), null);
  });
  test('with the store open it is one api over the host store seam: create, list, update, remove; the same object each call', async () => {
    const r = await ready();
    const api = r.app.implantSets()!;
    assert.equal(r.app.implantSets(), api);
    const made = await api.create(draft);
    assert.equal(made.ok, true);
    assert.deepEqual((await r.store().implantSets.list()).map((s) => s.name), ['Abyss tank']);
    assert.deepEqual(await api.create(draft), { ok: false, error: 'nameTaken' });
    await api.remove((made as { set: { id: string } }).set.id);
    assert.deepEqual(await api.list(), []);
  });
  test('LB-19: a set write refused for space raises the same banner state as a fit write, and the next good write clears it', async () => {
    const r = await ready();
    const api = r.app.implantSets()!;
    r.idb.setQuota('commit');
    await assert.rejects(api.create(draft), (e: { code?: string }) => e.code === 'full');
    assert.match(r.app.state().full!.text, /library is full/);
    r.idb.setQuota(false);
    assert.equal((await api.create(draft)).ok, true);
    assert.equal(r.app.state().full, null);
  });
  test('implantsMenu(): open() asks the registered controls in turn and stops at the first that is on the page; none gives false', async () => {
    const r = await rig();
    const seen: string[] = [];
    const m = r.app.implantsMenu();
    assert.equal(m.open(), false);
    const offA = m.register(() => { seen.push('a'); return false; });
    m.register(() => { seen.push('b'); return true; });
    m.register(() => { seen.push('c'); return true; });
    assert.equal(m.open(), true);
    assert.deepEqual(seen, ['a', 'b']);
    offA();
    seen.length = 0;
    m.open();
    assert.deepEqual(seen, ['b']);
  });
  test('implantsMenu().canOpen(): asks with the probe flag (nothing opens) and is true only while a control is on the page', async () => {
    const r = await rig();
    const m = r.app.implantsMenu();
    assert.equal(m.canOpen(), false);
    const probes: Array<boolean | undefined> = [];
    let on = false;
    const off = m.register((probe) => { probes.push(probe); return on; });
    assert.equal(m.canOpen(), false);
    on = true;
    assert.equal(m.canOpen(), true);
    assert.deepEqual(probes, [true, true]);
    off();
    assert.equal(m.canOpen(), false);
  });
});

describe('openCharacters (SG-6 Open Characters, close-out C3) and reauthorise (IS-7)', () => {
  test('openCharacters calls characters.open with exactly { characterId } (no reauth key); reauthorise keeps reauth: true', async () => {
    const calls: unknown[] = [];
    const r = await rig({ charactersOpen: async (a) => { calls.push(a); } });
    r.app.openCharacters(7); r.app.reauthorise(8);
    assert.deepEqual(calls, [{ characterId: 7 }, { characterId: 8, reauth: true }]);
    assert.equal(Object.hasOwn(calls[0] as object, 'reauth'), false);
  });
  test('UX-F-04b: a character in SK-5 gets Re-authorise in the real app and it opens Characters with reauth: true', async () => {
    const calls: unknown[] = [];
    const r = await ready({ charactersOpen: async (a) => { calls.push(a); } });
    r.esi.scriptAll(esiRejects('not_permitted'));
    r.app.skills().select({ kind: 'character', characterId: A.id }); await r.app.skills().settled();
    const n = r.app.skills().notices().find((x) => x.id === 'SK-5');
    assert.ok(n, 'SK-5 shown');
    assert.equal(n!.action?.label, t('fm.sk.5.act'));
    n!.action!.run();
    assert.deepEqual(calls, [{ characterId: A.id, reauth: true }]);
  });
  test('a host that throws or rejects is swallowed; without the namespace nothing happens', async () => {
    const r = await rig({ charactersOpen: () => Promise.reject(new Error('gone')) });
    r.app.openCharacters(7); await Promise.resolve();
    const q = await rig({ charactersOpen: () => { throw new Error('sync'); } });
    q.app.openCharacters(7);
    const n = await rig({ noCharacters: true });
    n.app.openCharacters(7);
  });
});
