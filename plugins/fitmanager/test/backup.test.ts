// Backup: stand-in chunking, JSON index round trip, restore as a linked import. It was red until src/logic/backup.ts and the stand-in store existed.
// ASSUMED API of src/logic/backup.ts (the engine is passed in; the stand-in store calls these):
//   MAX_FILE_BYTES = 1048576
//   buildBackup(items: Array<{ row; body }>, ctx: { engine: { render }; collections: Collection[]; folders: Folder[]; createdAt: string })
//       : Promise<{ chunks: Array<{ name: string; text: string }>; index: { name: 'fitmanager-index.json'; text: string } }>   (owned rows are skipped; a fit over 1 MiB rejects with code 'too_large')
//   parseBackupIndex(text: string): BackupIndex        (throws on bad JSON or an unknown version)
//   restoreEntries(index: BackupIndex, chunkTexts: string[], engine: { parse }): Promise<{ entries: Array<{ row; body; owner: null }>; collections: Collection[]; folders: Folder[] }>
//   backupDue(lastBackup: string | null, now: Date, reminderDays: number): { due: boolean; days: number | null }     (the backup reminder)
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Collection, Draft, Folder } from '../src/logic/model.js';
import { MAX_FILE_BYTES, backupDue, buildBackup, parseBackupIndex, restoreEntries } from '../src/logic/backup.js';
import { backends, probe, makeIdbStore } from './harness.js';
import { createFakeHostStore } from './fakehoststore.js';
import { CHARACTERS, collectionEntry, communityEntry, draftFromEsi, esiEntry, fit, leaksCharacter, localEntry, plainDraft, stubEngine, CHAR_A, CHAR_B, type Entry } from './storefixtures.js';

const bytes = (s: string): number => new TextEncoder().encode(s).length;
const bigFit = (n: number) => fit(587, [3001], Array.from({ length: n }, (_, i) => ({ typeId: 1000 + (i % 9000), quantity: 1 })));   // about 28 bytes per cargo line in the stub text
const big = (n: number, mk: () => Entry = () => localEntry()): Entry => { const e = mk(); e.body = { ...e.body, fit: bigFit(n) }; return e; };
const ctx = (engine = stubEngine()) => ({ engine, collections: [] as Collection[], folders: [] as Folder[], createdAt: '2026-11-04T12:00:00.000Z' });

describe('backup: chunking', () => {
  test('the limit is 1 MiB', () => assert.equal(MAX_FILE_BYTES, 1048576));

  test('about 4 MB of fits go into chunks of at most 1 MiB each, every fit exactly once, names unique', async () => {
    const items = Array.from({ length: 14 }, () => big(10000));
    const out = await buildBackup(items, ctx());
    assert.ok(out.chunks.length >= 4, `expected at least 4 chunks, got ${out.chunks.length}`);
    for (const c of out.chunks) assert.ok(bytes(c.text) <= MAX_FILE_BYTES, `${c.name} is ${bytes(c.text)} bytes`);
    assert.ok(bytes(out.index.text) <= MAX_FILE_BYTES);
    assert.equal(new Set([...out.chunks.map((c) => c.name), out.index.name]).size, out.chunks.length + 1);
    assert.equal(out.index.name, 'fitmanager-index.json'); assert.ok(out.chunks.every((c) => c.name.endsWith('.txt')));
    const engine = stubEngine(); const names: string[] = [];
    for (const c of out.chunks) names.push(...(await engine.parse(c.text)).fits.map((f) => f.name));
    assert.deepEqual(names.sort(), items.map((i) => i.body.name).sort());
  });

  test('size is counted in UTF-8 bytes, not characters', async () => {
    const body = '日'.repeat(100_000);                                     // 300,000 bytes per rendered fit (names are clamped to 200 characters before render)
    const items = Array.from({ length: 4 }, () => localEntry());
    const out = await buildBackup(items, ctx({ ...stubEngine(), render: async (f: { hullTypeId: number }, name: string) => `[Hull ${f.hullTypeId}, ${name}]\n${body}\n` } as never));
    assert.ok(out.chunks.length >= 2, 'four 300 KB fits cannot share one 1 MiB file');
    for (const c of out.chunks) assert.ok(bytes(c.text) <= MAX_FILE_BYTES);
  });

  test('a fit name with a C0 control survives a backup round trip (the host parse refuses C0 text)', async () => {
    const strict = (): ReturnType<typeof stubEngine> => { const e = stubEngine(); const parse = e.parse.bind(e); e.parse = async (t: string) => { if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(t)) throw new Error('bad_params'); return parse(t); }; return e; };
    const it = localEntry(); it.body = { ...it.body, name: 'Ab\u0001c\td' };
    const out = await buildBackup([it], ctx(strict()));
    const names = (await strict().parse(out.chunks[0]!.text)).fits.map((f) => f.name);
    assert.deepEqual(names, ['Ab c d']);
  });

  test('a small library is one chunk plus the index', async () => {
    const out = await buildBackup([localEntry(), communityEntry(), collectionEntry('c1', 1)], ctx());
    assert.equal(out.chunks.length, 1);
  });

  test('one fit over 1 MiB cannot be saved: rejects with too_large and writes nothing', async () => {
    await assert.rejects(buildBackup([big(60000)], ctx()), (e: any) => e.code === 'too_large');
  });

  test('in-game (owned) lists, overlays and origins are not in the backup, and no character id or name is', async () => {
    const { entry } = draftFromEsi(CHAR_A.id, 5);
    const out = await buildBackup([localEntry(), esiEntry(CHAR_A.id, 1), esiEntry(CHAR_A.id, 2), entry], ctx());
    const engine = stubEngine(); let n = 0;
    for (const c of out.chunks) n += (await engine.parse(c.text)).fits.length;
    assert.equal(n, 2, 'the local fit and the draft only');
    assert.deepEqual(leaksCharacter([out.index.text, ...out.chunks.map((c) => c.text)], CHARACTERS), []);
  });
});

describe('backup: JSON index round trip', () => {
  test('rows, bodies, drafts, collections and folders come back equal', async () => {
    const draft = plainDraft(); (draft.body as Draft).derivedFrom = { ref: { kind: 'dataapi', fitId: 'cf-1' }, baseHash: 'h-base' }; (draft.body as Draft).reason = 'edit';
    const withText = localEntry('Has text', { tags: ['pvp', 'solo'], folderId: 'fo1' }); withText.body = { ...withText.body, comments: ['// role: tackle'], unresolved: [{ line: 'Mystery Module II' }] };
    const items = [withText, communityEntry(), collectionEntry('c1', 3), draft];
    const collections: Collection[] = [{ id: 'c1', root: 'corporation', label: 'Corp', importedAt: '2026-11-01T10:00:00.000Z', doctrines: ['Doctrine X'] }];
    const folders: Folder[] = [{ id: 'fo1', parentId: null, name: 'Mine' }, { id: 'fo2', parentId: 'fo1', name: 'Sub' }];
    const out = await buildBackup(items, { ...ctx(), collections, folders });
    const index = parseBackupIndex(out.index.text);
    const back = await restoreEntries(index, out.chunks.map((c) => c.text), stubEngine());
    assert.deepEqual(back.collections, collections); assert.deepEqual(back.folders, folders);
    assert.deepEqual([...back.entries].sort((a, b) => (a.row.id < b.row.id ? -1 : 1)), items.map((i) => ({ row: i.row, body: i.body, owner: null })).sort((a, b) => (a.row.id < b.row.id ? -1 : 1)));
  });

  test('a bad or unknown index is refused', () => {
    assert.throws(() => parseBackupIndex('not json'));
    assert.throws(() => parseBackupIndex(JSON.stringify({ version: 999, entries: [] })));
    assert.throws(() => parseBackupIndex('{}'));
  });

  test('#15 chunk files are found by their digest: any order restores correctly; a foreign or repeated file is refused', async () => {
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((n) => big(10000, () => localEntry(n)));
    const out = await buildBackup(items, ctx());
    assert.ok(out.chunks.length >= 2);
    const index = parseBackupIndex(out.index.text);
    assert.ok(index.chunks.every((c) => typeof c.sha256 === 'string'), 'the index records a digest per chunk');
    const texts = out.chunks.map((c) => c.text);
    const inOrder = await restoreEntries(index, texts, stubEngine());
    const reversed = await restoreEntries(index, [...texts].reverse(), stubEngine());
    assert.deepEqual(reversed.entries, inOrder.entries);
    const wrong = [...texts]; wrong[0] = texts[1]!;                 // the same file twice, the first one missing
    await assert.rejects(restoreEntries(index, wrong, stubEngine()), /twice|missing/);
    const foreign = [...texts]; foreign[0] = texts[0]!.replace('Alpha', 'Zulu');
    await assert.rejects(restoreEntries(index, foreign, stubEngine()), /not the file of this backup|missing/);
  });

  test('#15 a version 1 index (no digests) is still read; swapped files of equal size are refused by the fit names', async () => {
    const items = ['Alpha', 'Bravo'].map((n) => big(4000, () => localEntry(n)));
    const out = await buildBackup(items, { ...ctx() });
    const v2 = parseBackupIndex(out.index.text);
    const v1 = parseBackupIndex(JSON.stringify({ ...v2, version: 1, chunks: v2.chunks.map(({ name, count }) => ({ name, count })) }));
    assert.equal(out.chunks.length, 1, 'both small fits share one chunk; make two chunks by hand');
    const a = await buildBackup([items[0]!], ctx()); const b = await buildBackup([items[1]!], ctx());
    const both = parseBackupIndex(JSON.stringify({ ...v1, chunks: [{ name: 'a.txt', count: 1 }, { name: 'b.txt', count: 1 }], entries: v1.entries.map((e, i) => ({ ...e, chunk: i, pos: 0 })) }));
    const ok = await restoreEntries(both, [a.chunks[0]!.text, b.chunks[0]!.text], stubEngine());
    assert.deepEqual(ok.entries.map((e) => e.row.name), ['Alpha', 'Bravo']);
    await assert.rejects(restoreEntries(both, [b.chunks[0]!.text, a.chunks[0]!.text], stubEngine()), /not the one the index expects/);
  });

  test('KI-12: a folderId of \'\' or a missing folderId in the index restores as null (no folder); a real folder id survives', async () => {
    const items = [localEntry('Empty'), localEntry('Missing'), localEntry('Filed', { folderId: 'fo1' })];
    const out = await buildBackup(items, ctx());
    const raw = JSON.parse(out.index.text) as { entries: Array<{ row: Record<string, unknown> }> };
    for (const e of raw.entries) {
      if (e.row['name'] === 'Empty') e.row['folderId'] = '';
      if (e.row['name'] === 'Missing') delete e.row['folderId'];
    }
    const back = await restoreEntries(parseBackupIndex(JSON.stringify(raw)), out.chunks.map((c) => c.text), stubEngine());
    const byName = new Map(back.entries.map((e) => [e.row.name, e.row]));
    assert.ok(Object.hasOwn(byName.get('Missing')!, 'folderId'), 'the restored row has a folderId field');
    assert.deepEqual(['Empty', 'Missing', 'Filed'].map((n) => byName.get(n)!.folderId), [null, null, 'fo1']);
  });

  test('restore with a missing chunk fails and returns no entries', async () => {
    const out = await buildBackup(Array.from({ length: 6 }, () => big(10000)), ctx());
    assert.ok(out.chunks.length >= 2);
    await assert.rejects(restoreEntries(parseBackupIndex(out.index.text), out.chunks.slice(0, -1).map((c) => c.text), stubEngine()));
  });
});

for (const [name, make] of backends) {
  describe(`backup: restore links, never copies twice (${name})`, () => {
    test('restored entries go through put: the first time added, the second linked, always the same ids', async () => {
      const items = [localEntry(), communityEntry(), collectionEntry('c1', 1), plainDraft()];
      const out = await buildBackup(items, ctx());
      const { entries } = await restoreEntries(parseBackupIndex(out.index.text), out.chunks.map((c) => c.text), stubEngine());
      const s = await make();
      assert.deepEqual(await s.put(entries), { added: 4, linked: 0 });
      assert.deepEqual(await s.put(entries), { added: 0, linked: 4 });
      assert.equal((await s.rows({ limit: 100 })).total, 4);
      const again = await restoreEntries(parseBackupIndex(out.index.text), out.chunks.map((c) => c.text), stubEngine());
      assert.deepEqual(await s.put(again.entries), { added: 0, linked: 4 });
      assert.equal((await s.rows({ limit: 100 })).total, 4);
    });

    test('a library that already holds some of the fits gets only the missing ones', async () => {
      const items = [localEntry(), communityEntry(), collectionEntry('c1', 1)];
      const s = await make(); await s.put([items[0]!, items[1]!]);
      const out = await buildBackup(items, ctx());
      const { entries } = await restoreEntries(parseBackupIndex(out.index.text), out.chunks.map((c) => c.text), stubEngine());
      assert.deepEqual(await s.put(entries), { added: 1, linked: 2 });
    });
  });
}

// The host store's restore is db.restore (API 1.13.0): rows of characters the plugin may not see are left out ("Fits of characters no longer in EVE-Cyno are left out").
// The host does that (the grant cut by the vault) and the fake host store does the same; the NULL-owner library is restored whole.
describe('backup: host store restore leaves out owned rows of absent characters', () => {
  test('a character that is gone is not restored; the NULL-owner library is', async () => {
    const h = createFakeHostStore(); await h.store.open();
    const mine = [localEntry('One'), communityEntry(), collectionEntry('c1', 1), plainDraft()];
    const a = esiEntry(CHAR_A.id, 1); const b = esiEntry(CHAR_B.id, 2);
    await h.store.put([...mine, a, b]);
    await (await h.store.backup()).next();
    await h.store.remove([...mine, a, b].map((e) => e.row.id));
    h.setVisibleOwners([CHAR_A.id]);
    assert.equal(await h.store.restore(), 'done');
    const back = (await h.store.rows({ limit: 100 })).rows.map((r) => r.id).sort();
    assert.deepEqual(back, [...mine, a].map((e) => e.row.id).sort());
    assert.equal(await h.store.body(b.row.id), null);
  });
});
