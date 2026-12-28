// LibraryStore contract. One suite, run against every backend that exists: the stand-in over the fake IndexedDB (src/store/idb.ts)
// and the real HostLibraryStore over the store service's in-memory fake (test/fakehoststore.ts). backup() and restore() run on both: the host store through
// db.backup/db.restore (one session, one file), the stand-in through files (see test/hoststore.test.ts for the host-only rules).
// Table shape every backend honours (the suites scan it): tables named as follows (fits, bodies, fits_index, collections, folders, esi_overlay, origins,
// proposals, runs, meta), records with a top-level `owner` (number or null) on every owned table, `id` = the fit id on fits, bodies and fits_index.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryStore } from '../src/store/types.js';
import { backends, probe } from './harness.js';
import { CHAR_A, CHAR_B, body, collectionEntry, communityEntry, draftFromEsi, esiEntry, fakeFiles, fit, localEntry, plainDraft, stubEngine, type Entry } from './storefixtures.js';
import { fakeIdb, installIdbGlobals } from './fakeidb.js';
import { createFakeHostStore } from './fakehoststore.js';
import { selectStore } from '../src/store/select.js';
import type { Draft } from '../src/logic/model.js';
import { clean, ownerOf, type Proposal } from '../src/logic/proposals.js';

const ids = (es: Entry[]): string[] => es.map((e) => e.row.id).sort();
async function allRows(s: LibraryStore) { return (await s.rows({ limit: 10000 })).rows; }
const mixed = (): Entry[] => [
  ...[1, 2, 3].map((b) => collectionEntry('c1', b)), ...[1, 2].map((b) => collectionEntry('c2', b)),
  localEntry('Rifter PvP'), localEntry('Rifter PvE'), communityEntry(), plainDraft(),
];

export function contract(name: string, factory: () => Promise<LibraryStore>): void {
  describe(`LibraryStore contract: ${name}`, () => {
    test('a new store is empty and has never been backed up', async () => {
      const s = await factory();
      assert.equal((await s.rows({ limit: 10 })).total, 0);
      const st = await s.stats();
      assert.equal(st.fits, 0); assert.equal(st.lastBackup, null);
      assert.equal((await s.counts()).root.local, 0);
    });

    test('open rejects with StoreError unavailable when the database cannot be opened (LB-20)', async () => {
      const s = await factory(); probe(s).failNextOpen();
      await assert.rejects(s.open(), (e: any) => e.code === 'unavailable');
    });

    test('a bulk put of 60 fits is ONE transaction and reports added/linked', async () => {
      const s = await factory(); const before = probe(s).writeTransactions();
      const es = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? communityEntry() : i % 3 === 1 ? localEntry() : collectionEntry('c1', i)));
      const r = await s.put(es);
      assert.deepEqual(r, { added: 60, linked: 0 });
      assert.equal(probe(s).writeTransactions() - before, 1);
      assert.equal((await s.rows({ limit: 1000 })).total, 60);
    });

    test('importing the same fits twice changes nothing: unique (hash, source ref)', async () => {
      const s = await factory(); const es = mixed();
      await s.put(es);
      const snap = JSON.stringify(await probe(s).tables());
      assert.deepEqual(await s.put(es), { added: 0, linked: es.length });
      assert.equal(JSON.stringify(await probe(s).tables()), snap);
      assert.equal((await allRows(s)).length, es.length);
    });

    test('the same content under another source ref is a new entry (same hash, different ref)', async () => {
      const s = await factory(); const a = communityEntry('cf-same'); const b = communityEntry('cf-other', { hash: a.row.hash, designKey: a.row.designKey });
      assert.deepEqual(await s.put([a, b]), { added: 2, linked: 0 });
      assert.deepEqual([...(await s.designCounts([a.row.designKey])).entries()], [[a.row.designKey, 2]]);
    });

    test('bodies are lazy: rows hold no fit, body(id) returns it, an unknown id is null', async () => {
      const s = await factory(); const es = mixed(); await s.put(es);
      for (const r of await allRows(s)) assert.ok(!('fit' in r) && !('unresolved' in r) && !('description' in r), `row ${r.id} must not carry a body`);
      const e = es[0]!;
      assert.deepEqual(await s.body(e.row.id), e.body);
      assert.equal(await s.body('nope'), null);
      assert.equal((await s.body(es.find((x) => x.row.kind === 'draft')!.row.id) as Draft).reason, 'new');
    });

    test('a put that fails halfway adds nothing (one transaction)', async () => {
      const s = await factory(); const good = localEntry(); const bad = esiEntry(CHAR_A.id, 5); bad.owner = null;   // an in-game fit without its owner
      await assert.rejects(s.put([good, bad]));
      assert.equal((await allRows(s)).length, 0);
      assert.equal(await s.body(good.row.id), null);
    });

    test('a full store rejects with StoreError full, keeps everything, and recovers (LB-19)', async () => {
      const s = await factory(); await s.put([localEntry()]);
      probe(s).setFull(true);
      await assert.rejects(s.put([localEntry(), communityEntry()]), (e: any) => e.code === 'full');
      assert.equal((await allRows(s)).length, 1);
      probe(s).setFull(false);
      assert.deepEqual(await s.put([localEntry()]), { added: 1, linked: 0 });
    });

    test('saving an entry again by id replaces it in place', async () => {
      const s = await factory(); const d = plainDraft(); await s.put([d]);
      const edited = { row: { ...d.row, name: 'Edited', hash: 'h-edited', updatedAt: '2026-11-04T09:00:00.000Z' }, body: { ...d.body, name: 'Edited', fit: fit(587, [9001]) }, owner: null };
      await s.put([edited]);
      const rows = await allRows(s);
      assert.equal(rows.length, 1); assert.equal(rows[0]!.name, 'Edited');
      assert.deepEqual((await s.body(d.row.id))!.fit, fit(587, [9001]));
    });

    test('rows: filters by root, owner key, collection and folder; cursor pages cover everything once', async () => {
      const s = await factory(); const es = mixed(); const foldered = localEntry('In folder', { folderId: 'f1' });
      await s.put([...es, foldered]);
      assert.equal((await s.rows({ root: 'corporation', limit: 50 })).total, 5);
      assert.equal((await s.rows({ ownerKey: 'coll:c2', limit: 50 })).total, 2);
      assert.equal((await s.rows({ collectionId: 'c1', limit: 50 })).total, 3);
      assert.deepEqual((await s.rows({ folderId: 'f1', limit: 50 })).rows.map((r) => r.id), [foldered.row.id]);
      const seen: string[] = []; let cursor: string | undefined;
      do { const p = await s.rows({ limit: 4, cursor }); assert.ok(p.rows.length <= 4); seen.push(...p.rows.map((r) => r.id)); cursor = p.cursor; assert.equal(p.total, es.length + 1); } while (cursor);
      assert.deepEqual([...seen].sort(), ids([...es, foldered]));
    });

    test('rowsByIds: the list rows of the ids asked, in one read; ids that are gone are left out; more than a chunk of ids work', async () => {
      const s = await factory(); const es = mixed();
      await s.put(es);
      const want = [es[0]!.row.id, es[3]!.row.id, es[5]!.row.id];
      const got = await s.rowsByIds([...want, 'no-such-id', want[0]!]);
      assert.deepEqual(got.map((r) => r.id).sort(), [...want].sort());
      assert.deepEqual(got.find((r) => r.id === want[1])!, es[3]!.row);
      assert.deepEqual(await s.rowsByIds([]), []);
      const many = await s.rowsByIds([...Array.from({ length: 1200 }, (_, i) => `gone-${i}`), want[2]!]);
      assert.deepEqual(many.map((r) => r.id), [want[2]]);
    });

    test('rows: designKey lists the stored copies of one design, paged by the cursor (Also in N, MN-8)', async () => {
      const s = await factory();
      const same = [localEntry('A', { designKey: 'DK1' }), communityEntry('cf-dk', { designKey: 'DK1' }), esiEntry(CHAR_A.id, 72, { designKey: 'DK1' })];
      await s.put([...same, localEntry('B', { designKey: 'DK2' })]);
      const first = await s.rows({ designKey: 'DK1', limit: 2 });
      assert.equal(first.total, 3); assert.equal(first.rows.length, 2); assert.ok(first.cursor !== undefined);
      const rest = await s.rows({ designKey: 'DK1', limit: 2, cursor: first.cursor });
      assert.deepEqual([...first.rows, ...rest.rows].map((r) => r.id).sort(), ids(same));
      assert.equal((await s.rows({ designKey: 'none', limit: 5 })).total, 0);
    });

    test('counts come without loading rows: per root, owner, collection, doctrine, folder', async () => {
      const s = await factory();
      await s.put([...mixed(), localEntry('F', { folderId: 'f1' }), localEntry('F2', { folderId: 'f1' })]);
      const c = await s.counts();
      assert.equal(c.root.corporation, 5); assert.equal(c.root.community, 1); assert.equal(c.root.local, 5); assert.equal(c.root.characters, 0);
      assert.equal(c.root.alliance, 0);
      assert.equal(c.collection.c1, 3); assert.equal(c.collection.c2, 2); assert.equal(c.owner['coll:c1'], 3);
      assert.equal(c.doctrine['Doctrine X'], 5); assert.equal(c.folder.f1, 2);
    });

    test('counts: a draft that sits in a real folder (a batch results folder) counts in that folder only, not in Drafts; rows agree', async () => {
      const s = await factory(); const d = plainDraft(); const e = { ...d, row: { ...d.row, folderId: 'fr' } };
      await s.put([e, plainDraft(), localEntry('F', { folderId: 'fr' })]);
      const c = await s.counts();
      assert.equal(c.folder.fr, 2); assert.equal(c.folder['@drafts'], 1); assert.equal(c.folder['@unfiled'] ?? 0, 0);
      assert.equal((await s.rows({ folderId: 'fr', limit: 50 })).total, 2);
      assert.deepEqual((await s.rows({ folderId: '@drafts', limit: 50 })).rows.map((r) => r.id), [(await s.rows({ folderId: '@drafts', limit: 50 })).rows[0]!.id]);
      assert.ok(!(await s.rows({ folderId: '@drafts', limit: 50 })).rows.some((r) => r.id === e.row.id));
    });

    test('KI-12: Unfiled list and count exclude a Local collection fit; the collection lists and counts it, a real folder still holds the one moved there', async () => {
      const s = await factory(); const plain = localEntry('Plain');
      const lc = [1, 2].map((b) => collectionEntry('lc', b, { root: 'local' })); const moved = collectionEntry('lc', 3, { root: 'local', folderId: 'f1' });
      await s.put([plain, ...lc, moved]);
      const c = await s.counts();
      assert.equal(c.folder['@unfiled'], 1, 'Unfiled counts the plain Local fit only');
      assert.deepEqual((await s.rows({ folderId: '@unfiled', limit: 50 })).rows.map((r) => r.id), [plain.row.id]);
      assert.equal(c.collection.lc, 2, 'the collection count leaves out the fit moved into a folder');
      assert.deepEqual((await s.rows({ collectionId: 'lc', folderId: null, limit: 50 })).rows.map((r) => r.id).sort(), lc.map((e) => e.row.id).sort(), 'the collection node list leaves it out');
      assert.equal((await s.rows({ collectionId: 'lc', limit: 50 })).total, 3, 'membership (re-import compare) still holds every linked fit');
      assert.equal(c.folder.f1, 1); assert.deepEqual((await s.rows({ folderId: 'f1', limit: 50 })).rows.map((r) => r.id), [moved.row.id]);
      assert.equal(c.root.local, 4, 'the Local root counts every Local fit once');
    });

    test('KI-12: a corporation collection fit keeps counting in its collection (folder only applies to Local)', async () => {
      const s = await factory(); const corp = collectionEntry('cc', 1); await s.put([corp]);
      assert.equal((await s.counts()).collection.cc, 1);
      assert.equal((await s.rows({ collectionId: 'cc', folderId: null, limit: 50 })).total, 1);
    });

    test('KI-12: removeCollection keeps a Local collection fit moved into a folder (listed and counted there, gone from the collection) and returns only the deleted count', async () => {
      const s = await factory(); const plain = localEntry('Plain');
      const lc = [1, 2].map((b) => collectionEntry('lc', b, { root: 'local' })); const moved = collectionEntry('lc', 3, { root: 'local', folderId: 'f1' });
      await s.put([plain, ...lc, moved]);
      assert.equal(await s.removeCollection('lc'), 2);
      for (const g of lc) assert.equal(await s.body(g.row.id), null);
      assert.deepEqual(await s.body(moved.row.id), moved.body, 'the moved fit keeps its body');
      const c = await s.counts();
      assert.equal(c.folder.f1, 1); assert.equal(c.collection.lc ?? 0, 0); assert.equal(c.root.local, 2); assert.equal(c.folder['@unfiled'], 1);
      const inFolder = (await s.rows({ folderId: 'f1', limit: 50 })).rows;
      assert.deepEqual(inFolder.map((r) => r.id), [moved.row.id]);
      assert.notEqual(inFolder[0]!.provenance.ref.kind, 'file', 'the moved fit no longer links to the removed collection');
      assert.equal(inFolder[0]!.provenance.doctrine, 'Doctrine X', 'attribution stays');
      assert.equal((await s.rows({ collectionId: 'lc', limit: 50 })).total, 0);
      assert.deepEqual((await s.index.query({ words: ['doctrine'] }, 50)).map((h) => h.id), [moved.row.id], 'the search index still finds the moved fit, and only it');
      assert.equal(await s.removeCollection('lc'), 0, 'a second call deletes nothing');
      assert.equal((await s.rows({ folderId: 'f1', limit: 50 })).total, 1);
    });

    test('KI-12: a Local collection fit whose folderId is the empty string is not in a folder: removeCollection deletes and counts it, detach leaves it, the collection counts it', async () => {
      const s = await factory(); const blank = collectionEntry('lc', 1, { root: 'local', folderId: '' });
      await s.put([blank]);
      assert.equal((await s.counts()).collection.lc, 1, 'it counts in its collection');
      assert.equal(await s.detach([blank.row.id]), 0, 'detach leaves it');
      assert.equal((await s.rows({ collectionId: 'lc', limit: 50 })).total, 1);
      assert.equal(await s.removeCollection('lc'), 1, 'removeCollection deletes and counts it');
      assert.equal(await s.body(blank.row.id), null);
    });

    test('KI-12: removeCollection of a non-Local collection deletes its fits that carry a folder, as before', async () => {
      const s = await factory(); const foldered = collectionEntry('cc', 1, { folderId: 'f1' }); const plain = collectionEntry('cc', 2);
      await s.put([foldered, plain]);
      assert.equal(await s.removeCollection('cc'), 2);
      assert.equal(await s.body(foldered.row.id), null); assert.equal(await s.body(plain.row.id), null);
      assert.equal((await allRows(s)).length, 0);
      assert.equal((await s.index.query({ words: ['doctrine'] }, 50)).length, 0);
    });

    test('KI-12: detach cuts loose only the Local collection fits in a folder (id, folder, tags, body and index stay); other ids are left as they are', async () => {
      const s = await factory();
      const moved = collectionEntry('lc', 1, { root: 'local', folderId: 'f1', tags: ['keep'] }); const linked = collectionEntry('lc', 2, { root: 'local' });
      const corp = collectionEntry('cc', 1, { folderId: 'f1' }); const plain = localEntry('Plain', { folderId: 'f1' });
      await s.put([moved, linked, corp, plain]);
      const before = await s.rowsByIds([linked.row.id, corp.row.id, plain.row.id]);
      assert.equal(await s.detach([moved.row.id, linked.row.id, corp.row.id, plain.row.id, 'nope']), 1);
      const [row] = await s.rowsByIds([moved.row.id]);
      assert.ok(row);
      assert.equal(row.provenance.ref.kind, 'local'); assert.equal(row.ownerKey, 'local');
      assert.equal(row.folderId, 'f1'); assert.deepEqual(row.tags, ['keep']); assert.equal(row.provenance.doctrine, 'Doctrine X');
      assert.deepEqual(await s.body(moved.row.id), moved.body);
      assert.deepEqual((await s.rowsByIds([linked.row.id, corp.row.id, plain.row.id])).sort((a, b) => (a.id < b.id ? -1 : 1)), before.sort((a, b) => (a.id < b.id ? -1 : 1)));
      assert.deepEqual((await s.rows({ collectionId: 'lc', limit: 50 })).rows.map((r) => r.id), [linked.row.id]);
      assert.equal((await s.rows({ collectionId: 'cc', limit: 50 })).total, 1);
      assert.ok((await s.index.query({ words: ['doctrine'] }, 50)).some((h) => h.id === moved.row.id), 'the search index still finds it');
      assert.equal(await s.detach([moved.row.id]), 0, 'a second call changes nothing');
      assert.equal(await s.detach([]), 0);
    });

    test('owner test 3 U4: 1 ordinary draft and 6 converted drafts: Drafts 1, the results folder 6; the same after a backup and a restore', async () => {
      const s = await factory(); const plain = plainDraft();
      const conv = Array.from({ length: 6 }, () => { const d = plainDraft(); return { ...d, row: { ...d.row, folderId: 'fr' } }; });
      await s.put([plain, ...conv]);
      const check = async (what: string): Promise<void> => {
        const c = await s.counts();
        assert.equal(c.folder['@drafts'], 1, `${what}: Drafts count`); assert.equal(c.folder.fr, 6, `${what}: results folder count`);
        const dr = await s.rows({ folderId: '@drafts', limit: 50 }); const fr = await s.rows({ folderId: 'fr', limit: 50 });
        assert.deepEqual(dr.rows.map((r) => r.id), [plain.row.id], `${what}: Drafts rows`); assert.equal(dr.total, 1);
        assert.deepEqual(fr.rows.map((r) => r.id).sort(), conv.map((e) => e.row.id).sort(), `${what}: folder rows`); assert.equal(fr.total, 6);
      };
      await check('fresh');
      const session = await s.backup(); while ((await session.next()) !== 'done');
      await s.remove([plain, ...conv].map((e) => e.row.id));
      probe(s).prepareRestore();
      assert.equal(await s.restore(), 'done');
      await check('restored');
    });

    test('removeCollection deletes its fits, bodies and index rows, returns the count, and nothing else', async () => {
      const s = await factory(); const es = mixed(); await s.put(es);
      await s.collections.put({ id: 'c1', root: 'corporation', label: 'Corp doctrines', importedAt: '2026-11-01T10:00:00.000Z', doctrines: ['Doctrine X'] }, null);
      const gone = es.filter((e) => e.row.provenance.ref.kind === 'file' && e.row.provenance.ref.collectionId === 'c1');
      assert.equal(await s.removeCollection('c1'), 3);
      for (const g of gone) assert.equal(await s.body(g.row.id), null);
      const t = await probe(s).tables();
      for (const table of ['fits', 'bodies', 'fits_index']) assert.equal(t[table]!.filter((r) => gone.some((g) => g.row.id === r.id)).length, 0, `${table} still holds removed rows`);
      assert.equal((await allRows(s)).length, es.length - 3);
      assert.equal((await s.index.query({ words: ['doctrine'] }, 50)).filter((h) => gone.some((g) => g.row.id === h.id)).length, 0);
      assert.equal((await s.collections.list()).length, 1, 'the collection record is not removed by removeCollection');
      assert.equal(await s.removeCollection('nope'), 0);
    });

    test('remove deletes list row, body and index row; removing a draft removes its origin', async () => {
      const s = await factory(); const { entry, origin } = draftFromEsi(CHAR_A.id, 11); const l = localEntry();
      await s.put([entry, l]); await s.origins.put(origin, CHAR_A.id);
      await s.remove([entry.row.id]);
      assert.equal(await s.body(entry.row.id), null);
      assert.equal(await s.origins.get(entry.row.id), null);
      assert.deepEqual((await allRows(s)).map((r) => r.id), [l.row.id]);
      const t = await probe(s).tables();
      assert.equal(t.fits_index!.some((r) => r.id === entry.row.id), false);
    });

    test('index query: words, ship:, tag:, source:, owner:, limit, order by score; rebuild keeps the answers', async () => {
      const s = await factory();
      const a = localEntry('Rifter PvP', { tags: ['pvp'], hullName: 'Rifter' });
      const b = localEntry('Rifter PvE', { tags: ['pve'], hullName: 'Rifter' });
      const c = communityEntry('cf-9', { name: 'Caracal Missiles', hullName: 'Caracal', tags: ['pve'] });
      await s.put([a, b, c]);
      const q = async (x: Parameters<LibraryStore['index']['query']>[0], n = 10) => (await s.index.query(x, n)).map((h) => h.id).sort();
      assert.deepEqual(await q({ words: ['rifter'] }), [a.row.id, b.row.id].sort());
      assert.deepEqual(await q({ words: ['rifter', 'pvp'] }), [a.row.id]);
      assert.deepEqual(await q({ words: [], ship: 'Caracal' }), [c.row.id]);
      assert.deepEqual(await q({ words: [], tag: 'pve' }), [b.row.id, c.row.id].sort());
      assert.deepEqual(await q({ words: [], source: 'dataapi' }), [c.row.id]);
      assert.deepEqual(await q({ words: [], owner: 'local' }), [a.row.id, b.row.id].sort());
      assert.equal((await s.index.query({ words: ['rifter'] }, 1)).length, 1);
      assert.deepEqual(await q({ words: ['zzz-no-match'] }), []);
      const hits = await s.index.query({ words: ['rifter'] }, 10); assert.ok(hits.every((h, i) => i === 0 || hits[i - 1]!.score >= h.score)); assert.equal(hits[0]!.row.id, hits[0]!.id);
      const progress: Array<[number, number]> = [];
      await s.index.rebuild((d, t) => progress.push([d, t]));
      assert.deepEqual(progress.at(-1), [3, 3]);
      assert.deepEqual(await q({ words: ['rifter', 'pvp'] }), [a.row.id]);
      await s.remove([a.row.id]); assert.deepEqual(await q({ words: ['rifter'] }), [b.row.id]);
    });

    test('owner values per spec 9.4: in-game fits, their bodies and index rows, overlays and origins carry the character; everything else is NULL', async () => {
      const s = await factory(); const esi = esiEntry(CHAR_A.id, 21); const { entry: dr, origin } = draftFromEsi(CHAR_A.id, 21);
      const others = [...mixed(), dr];
      await s.put([esi, ...others]);
      await s.overlays.put({ key: `esi/${CHAR_A.id}/h/Name`, tags: ['x'], folderId: null }, CHAR_A.id); await s.origins.put(origin, CHAR_A.id);
      await s.folders.put({ id: 'fo1', parentId: null, name: 'Mine' }, null);
      const t = await probe(s).tables();
      for (const table of ['fits', 'bodies', 'fits_index']) {
        for (const r of t[table]!) assert.equal(r.owner, r.id === esi.row.id ? CHAR_A.id : null, `${table} ${r.id}`);
        assert.equal(t[table]!.length, others.length + 1, `${table} row count`);
      }
      assert.deepEqual(t.esi_overlay!.map((r) => r.owner), [CHAR_A.id]);
      assert.deepEqual(t.origins!.map((r) => r.owner), [CHAR_A.id]);
      for (const r of [...(t.folders ?? []), ...(t.collections ?? [])]) assert.ok(!('owner' in r) || r.owner === null);
    });

    test('put refuses an owner that breaks 9.4: an in-game fit without owner, a local fit with one, an esi ref inside a stored draft', async () => {
      const s = await factory();
      const noOwner = esiEntry(CHAR_A.id, 31); noOwner.owner = null;
      const owned = localEntry(); owned.owner = CHAR_A.id;
      const wrongChar = esiEntry(CHAR_A.id, 32); wrongChar.owner = CHAR_B.id;
      const d = plainDraft(); (d.body as Draft).derivedFrom = { ref: { kind: 'esi', characterId: CHAR_A.id, fittingId: 33 }, baseHash: 'x' };
      for (const bad of [noOwner, owned, wrongChar, d]) await assert.rejects(s.put([bad]));
      assert.equal((await allRows(s)).length, 0);
    });

    test('proposals (L7): CRUD, the owner column is the character or NULL (R24), the record round-trips whole and the table is empty in a new store', async () => {
      const s = await factory();
      assert.deepEqual(await s.proposals.list(), []);
      const mk = (id: string, over: Partial<Proposal>): Proposal => clean({ id, title: `T ${id}`, kind: 'refit', body: body(`b-${id}`, `B ${id}`, fit(587, [3001])), skill: { kind: 'allV' }, consumer: 'dev.evecyno.aichat', createdAt: 1000, askId: 'ask-1', askedAt: 900, note: 'n', ...over });
      const own = mk('p1', { skill: { kind: 'character', characterId: CHAR_A.id } }); const free = mk('p2', {});
      await s.proposals.put(own, ownerOf(own)); await s.proposals.put(free, ownerOf(free));
      assert.deepEqual((await s.proposals.list()).map((p) => p.id).sort(), ['p1', 'p2']);
      assert.deepEqual(await s.proposals.get('p1'), own); assert.deepEqual(await s.proposals.get('p2'), free);
      const t = await probe(s).tables();
      assert.deepEqual(t.proposals!.map((r) => [r.id, r.owner]).sort(), [['p1', CHAR_A.id], ['p2', null]]);
      await s.proposals.put({ ...free, title: 'changed' }, null);
      assert.equal((await s.proposals.get('p2'))!.title, 'changed'); assert.equal((await s.proposals.list()).length, 2);
      await s.proposals.remove('p1');
      assert.equal(await s.proposals.get('p1'), null); assert.deepEqual((await s.proposals.list()).map((p) => p.id), ['p2']);
    });

    test('proposals refuse an owner that is not the one the record names (R24, spec 9.4)', async () => {
      const s = await factory();
      const mk = (id: string, skill: Proposal['skill'], extra: Partial<Proposal> = {}): Proposal => clean({ id, title: 't', kind: 'edit', body: body(`b-${id}`, 'B', fit(587, [3001])), skill, consumer: 'dev.evecyno.aichat', createdAt: 1, ...extra });
      const forA = mk('p1', { kind: 'character', characterId: CHAR_A.id }); const free = mk('p2', { kind: 'allV' });
      await assert.rejects(s.proposals.put(forA, null)); await assert.rejects(s.proposals.put(forA, CHAR_B.id));
      await assert.rejects(s.proposals.put(free, CHAR_A.id));
      const onA = mk('p3', { kind: 'allZero' }, { base: { libraryId: `esi/${CHAR_A.id}/7`, hash: 'h', name: 'n' } });
      await assert.rejects(s.proposals.put(onA, null));
      assert.deepEqual(await s.proposals.list(), [], 'nothing was written');
      await s.proposals.put(onA, CHAR_A.id);
      assert.equal((await probe(s).tables()).proposals![0]!.owner, CHAR_A.id);
    });

    test('origins and overlays refuse an owner that is not their character', async () => {
      const s = await factory(); const { origin } = draftFromEsi(CHAR_A.id, 41);
      await assert.rejects(s.origins.put(origin, CHAR_B.id));
      await s.origins.put(origin, CHAR_A.id);
      assert.deepEqual(await s.origins.get(origin.id), origin); assert.deepEqual(await s.origins.list(), [origin]);
      await s.origins.remove(origin.id); assert.equal(await s.origins.get(origin.id), null);
    });

    test('collections, folders and overlays are small CRUD sets', async () => {
      const s = await factory();
      const c = { id: 'c9', root: 'alliance' as const, label: 'Alliance fits', importedAt: '2026-11-01T10:00:00.000Z', doctrines: [] };
      await s.collections.put(c, null); await s.folders.put({ id: 'fo', parentId: null, name: 'A' }, null); await s.folders.put({ id: 'fo2', parentId: 'fo', name: 'B' }, null);
      await s.overlays.put({ key: `esi/${CHAR_A.id}/h/N`, tags: ['t'], folderId: 'fo' }, CHAR_A.id);
      assert.deepEqual(await s.collections.get('c9'), c); assert.equal((await s.folders.list()).length, 2);
      assert.deepEqual((await s.overlays.get(`esi/${CHAR_A.id}/h/N`))!.tags, ['t']);
      await s.folders.remove('fo2'); assert.equal((await s.folders.list()).length, 1);
      assert.equal(await s.collections.get('missing'), null);
    });

    test('replaceCharacterList swaps the owned list in one transaction and leaves the rest alone', async () => {
      const s = await factory();
      const a1 = esiEntry(CHAR_A.id, 51); const a2 = esiEntry(CHAR_A.id, 52); const a3 = esiEntry(CHAR_A.id, 53); const b1 = esiEntry(CHAR_B.id, 61); const l = localEntry();
      await s.put([a1, a2, a3, b1, l]);
      await s.overlays.put({ key: `esi/${CHAR_A.id}/h/N`, tags: ['keep'], folderId: null }, CHAR_A.id);
      const a4 = esiEntry(CHAR_A.id, 54); const before = probe(s).writeTransactions();
      await s.replaceCharacterList(CHAR_A.id, [{ row: a1.row, body: a1.body as any }, { row: a4.row, body: a4.body as any }], '2026-11-04T08:00:00.000Z');
      // the stand-in swaps in one transaction; the host store stages the rows (one write for a small list) and swaps with one final write, so a list is never half there
      assert.equal(probe(s).writeTransactions() - before, probe(s).name === 'host' ? 2 : 1);
      assert.deepEqual((await s.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 50 })).rows.map((r) => r.id).sort(), [a1.row.id, a4.row.id].sort());
      assert.equal(await s.body(a2.row.id), null); assert.equal(await s.body(a3.row.id), null);
      assert.ok(await s.body(a4.row.id)); assert.ok(await s.body(b1.row.id)); assert.ok(await s.body(l.row.id));
      const t = await probe(s).tables();
      for (const table of ['fits', 'bodies', 'fits_index']) assert.equal(t[table]!.filter((r) => r.id === a2.row.id || r.id === a3.row.id).length, 0, `${table} kept an old row`);
      assert.equal((await s.overlays.list()).length, 1, 'an ESI refresh does not touch the overlay');
      await s.replaceCharacterList(CHAR_A.id, [], '2026-11-04T09:00:00.000Z');
      assert.equal((await s.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 50 })).total, 0);
      assert.equal((await s.rows({ ownerKey: `char:${CHAR_B.id}`, limit: 50 })).total, 1);
    });

    test('designCounts counts rows per design key (Also in N, N copies)', async () => {
      const s = await factory();
      const a = localEntry('A', { designKey: 'D1' }); const b = communityEntry('cf-d', { designKey: 'D1' }); const c = esiEntry(CHAR_A.id, 71, { designKey: 'D1' }); const d = localEntry('D', { designKey: 'D2' });
      await s.put([a, b, c, d]);
      const m = await s.designCounts(['D1', 'D2', 'D3']);
      assert.deepEqual([...m.entries()].sort(), [['D1', 3], ['D2', 1], ['D3', 0]]);
    });

    test('purgeAbsentOwners deletes the owned rows of absent characters (the host store does it until the host-side owner delete of lane A4 lands)', async () => {
      const s = await factory(); const a = esiEntry(CHAR_A.id, 81); const b = esiEntry(CHAR_B.id, 82); const l = localEntry();
      await s.put([a, b, l]);
      await s.overlays.put({ key: `esi/${CHAR_B.id}/h/N`, tags: [], folderId: null }, CHAR_B.id);
      const n = await s.purgeAbsentOwners([CHAR_A.id]);
      if (probe(s).deletesAbsentOwners) {
        assert.ok(n >= 1); assert.equal(await s.body(b.row.id), null); assert.equal((await s.overlays.list()).length, 0);
        const t = await probe(s).tables(); for (const table of ['fits', 'bodies', 'fits_index']) assert.equal(t[table]!.some((r) => r.owner === CHAR_B.id), false);
      } else { assert.equal(n, 0); assert.ok(await s.body(b.row.id)); }
      assert.ok(await s.body(a.row.id)); assert.ok(await s.body(l.row.id));
    });

    test('stats count the fits and report a backup time only after a backup finished', async () => {
      const s = await factory(); await s.put(mixed());
      const st = await s.stats(); assert.equal(st.fits, 9); assert.equal(st.lastBackup, null);
      assert.ok(st.bytes === null || st.bytes > 0); assert.ok(st.quotaBytes === null || st.quotaBytes > 0);
    });

    test('backup session: each next() is one gesture, saved until the last file, then done; cancel keeps the count and the old backup time', async () => {
      const s = await factory(); await s.put(mixed());
      const session = await s.backup();
      assert.ok(session.total >= 1); assert.equal(session.done, 0);
      assert.equal(session.kind, probe(s).name === 'host' ? 'one' : 'chunked');
      probe(s).cancelDialogs(true);
      assert.equal(await session.next(), 'cancelled'); assert.equal(session.done, 0); assert.equal((await s.stats()).lastBackup, null);
      probe(s).cancelDialogs(false);
      const answers: string[] = [];
      for (let i = 0; i < session.total + 2 && answers.at(-1) !== 'done'; i++) answers.push(await session.next());
      assert.equal(answers.at(-1), 'done'); assert.ok(answers.slice(0, -1).every((a) => a === 'saved'), answers.join());
      assert.equal(answers.length, session.total); assert.equal(session.done, session.total);
      assert.ok((await s.stats()).lastBackup);
    });

    test('restore after a backup brings the library back as a linked import and never copies twice', async () => {
      const s = await factory(); const es = mixed(); await s.put(es);
      const session = await s.backup(); while ((await session.next()) !== 'done');
      await s.remove(es.map((e) => e.row.id));
      assert.equal((await allRows(s)).length, 0);
      probe(s).prepareRestore();
      assert.equal(await s.restore(), 'done');
      const back = await allRows(s);
      assert.deepEqual(back.map((r) => r.id).sort(), ids(es));
      for (const e of es) {
        const r = back.find((x) => x.id === e.row.id)!;
        assert.deepEqual(r.provenance, e.row.provenance); assert.deepEqual(r.tags, e.row.tags); assert.equal(r.name, e.row.name);
        assert.deepEqual((await s.body(e.row.id))!.fit, e.body.fit);
      }
      probe(s).prepareRestore();
      assert.equal(await s.restore(), 'done');
      assert.equal((await allRows(s)).length, es.length, 'a second restore adds nothing');
    });

    test('a cancelled restore adds nothing', async () => {
      const s = await factory(); const es = mixed(); await s.put(es);
      const session = await s.backup(); while ((await session.next()) !== 'done');
      await s.remove(es.map((e) => e.row.id));
      probe(s).prepareRestore(); probe(s).cancelDialogs(true);
      assert.equal(await s.restore(), 'cancelled');
      assert.equal((await allRows(s)).length, 0);
    });
  });
}

for (const [name, make] of backends) contract(name, make);

describe('backend choice (select.ts)', () => {
  const deps = () => { installIdbGlobals(); return { idb: fakeIdb().factory, files: fakeFiles(), engine: stubEngine() }; };
  test('no host store and the stand-in flag off: no store, so the UI shows LB-20', async () => {
    assert.equal(await selectStore({ ...deps(), hostDb: undefined, standin: false }), null);
  });
  test('no host store and the stand-in flag on: the stand-in', async () => {
    const s = await selectStore({ ...deps(), hostDb: undefined, standin: true });
    assert.equal(s?.backend, 'standin');
  });
  test('a host store (the db namespace) wins over the stand-in flag, on or off, and comes back opened', async () => {
    for (const standin of [false, true]) {
      const h = createFakeHostStore();
      const s = await selectStore({ ...deps(), hostDb: h.db, standin });
      assert.equal(s?.backend, 'host');
      assert.equal((await s!.rows({ limit: 10 })).total, 0, 'the schema exists: a query works');
    }
  });
  test('a host store that cannot be opened rejects unavailable (LB-20) and does not fall back to the stand-in', async () => {
    const h = createFakeHostStore(); h.failNextOpen();
    await assert.rejects(selectStore({ ...deps(), hostDb: h.db, standin: true }), (e: any) => e.code === 'unavailable');
  });
});
