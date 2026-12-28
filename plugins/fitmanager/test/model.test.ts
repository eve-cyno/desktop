// Plugin model: provenance survives copy, edit, draft, export and backup; derivedFrom links a draft to its base;
// an in-game (ESI) ref never sits in a NULL-owner row, the link lives in `origins`. Pure logic, no store.
// Covers src/logic/identity.ts, export.ts, backup.ts and doctrine.ts. The community half (author, source link,
// license, attribution objects) is pinned in attribution.test.ts; this suite adds the doctrine, role and file provenance of imported fits.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Draft, FitBody, Provenance, SourceRef } from '../src/logic/model.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { scanDoctrine } from '../src/logic/doctrine.js';
import { editAsDraft, originFor } from '../src/logic/identity.js';
import { exportFits } from '../src/logic/export.js';
import { buildBackup, parseBackupIndex, restoreEntries } from '../src/logic/backup.js';
import { manualClock } from './clock.js';
import { fakeFiles, recorder } from './fakes.js';
import { CHAR_A, CHARACTERS, collectionEntry, communityEntry, esiEntry, leaksCharacter, localEntry, stubEngine, type Entry } from './storefixtures.js';

const FILE_PROV: Provenance = {
  source: 'file', ref: { kind: 'file', collectionId: 'c1', block: 7 }, importedAt: '2026-11-01T10:00:00.000Z',
  doctrine: 'Shield Gila', role: 'DPS', author: 'Fixture Fleet Author', sourceName: 'https://example.invalid/doctrine/shield-gila', sourceUrl: 'https://example.invalid/doctrine/shield-gila',
};
const fileEntry = (): Entry => collectionEntry('c1', 7, { provenance: FILE_PROV, name: 'Gila One' });
const asBody = (e: Entry): FitBody => e.body;

describe('derivedFrom links a draft to its base', () => {
  const cases: Array<[string, Entry, SourceRef]> = [
    ['an imported file fit', fileEntry(), FILE_PROV.ref],
    ['a community fit', communityEntry('cf-9'), { kind: 'dataapi', fitId: 'cf-9' }],
    ['a pasted fit', localEntry('Pasted', { provenance: { source: 'paste', ref: { kind: 'paste', hash: 'abc' } } }), { kind: 'paste', hash: 'abc' }],
  ];
  for (const [name, e, ref] of cases) {
    test(`${name}: ref and base hash of the original`, () => {
      const d = editAsDraft({ row: e.row, body: asBody(e) }, '2026-11-04T11:00:00.000Z');
      assert.deepEqual((d.body as Draft).derivedFrom, { ref, baseHash: e.row.hash });
      assert.equal((d.body as Draft).reason, 'edit'); assert.equal((d.body as Draft).baseChanged, false);
      assert.equal(d.row.kind, 'draft'); assert.notEqual(d.row.id, e.row.id); assert.equal(d.body.id, d.row.id);
      assert.equal(d.row.updatedAt, '2026-11-04T11:00:00.000Z');
    });
  }
  test('name, description, fit, unresolved lines and comments come along unchanged', () => {
    const e = fileEntry(); e.body = { ...e.body, comments: ['// note: x'], unresolved: [{ line: 'Imaginary Module X' }] };
    const d = editAsDraft({ row: e.row, body: e.body }, 'n');
    assert.equal(d.body.name, e.body.name); assert.equal(d.body.description, e.body.description);
    assert.deepEqual(d.body.fit, e.body.fit); assert.deepEqual(d.body.unresolved, [{ line: 'Imaginary Module X' }]); assert.deepEqual(d.body.comments, ['// note: x']);
  });
});

describe('provenance survives copy and edit (file imports)', () => {
  test('a draft made from an imported fit keeps doctrine, role, author, source and import time', () => {
    const e = fileEntry(); const d = editAsDraft({ row: e.row, body: e.body }, 'n');
    const keep = (p: Provenance) => ({ doctrine: p.doctrine, role: p.role, author: p.author, sourceName: p.sourceName, sourceUrl: p.sourceUrl, importedAt: p.importedAt });
    assert.deepEqual(keep(d.row.provenance), keep(FILE_PROV));
    assert.deepEqual(e.row.provenance, FILE_PROV, 'the original is not touched');
  });
});

describe('provenance survives export (11.2 round trip)', () => {
  test('the doctrine, role, author and source of a file row come back from the saved text', async () => {
    const clock = manualClock(); const rec = recorder(); const files = fakeFiles(clock, rec);
    const e = fileEntry();
    const engine = createFakeEngine();
    const rifter = (await engine.parse('[Rifter, Gila One]\nGyrostabilizer II\n')).fits[0]!.fit;
    const session = await exportFits({ engine, files }, [{ name: 'Gila One', fit: rifter, provenance: e.row.provenance }], { suggestedName: 'doctrine' });
    await files.click(() => session.next());
    const back = scanDoctrine(files.saved[0]!.text);
    assert.equal(back.length, 1);
    assert.equal(back[0]!.meta.doctrine, 'Shield Gila'); assert.equal(back[0]!.meta.role, 'DPS'); assert.equal(back[0]!.meta.author, 'Fixture Fleet Author');
    assert.equal(back[0]!.meta.source, 'https://example.invalid/doctrine/shield-gila');
  });
});

describe('provenance survives backup', () => {
  test('the JSON index restores the file provenance whole, with the draft and its derivedFrom', async () => {
    const e = fileEntry(); const d = editAsDraft({ row: e.row, body: e.body }, '2026-11-04T11:00:00.000Z');
    const items: Entry[] = [e, { row: d.row, body: d.body, owner: null }];
    const out = await buildBackup(items, { engine: stubEngine(), collections: [], folders: [], createdAt: '2026-11-04T12:00:00.000Z' });
    const back = await restoreEntries(parseBackupIndex(out.index.text), out.chunks.map((c) => c.text), stubEngine());
    assert.deepEqual(back.entries.find((x) => x.row.id === e.row.id)!.row.provenance, FILE_PROV);
    const draft = back.entries.find((x) => x.row.id === d.row.id)!;
    assert.equal(draft.row.provenance.doctrine, 'Shield Gila'); assert.equal(draft.row.provenance.author, 'Fixture Fleet Author');
    assert.deepEqual((draft.body as Draft).derivedFrom, { ref: FILE_PROV.ref, baseHash: e.row.hash });
  });
});

describe('an in-game ref never sits in a NULL-owner row (9.1, 9.4)', () => {
  test('editing an in-game fit gives a draft with no esi ref and no character data; the link is an origins row owned by the character', () => {
    const e = esiEntry(CHAR_A.id, 101);
    assert.equal(e.owner, CHAR_A.id, 'the in-game row itself is owned');
    const d = editAsDraft({ row: e.row, body: e.body }, 'n');
    const text = JSON.stringify([d.row, d.body]);
    assert.ok(!text.includes('"esi"'), 'neither the source kind nor the ref kind says esi');
    assert.deepEqual(leaksCharacter([d.row, d.body], CHARACTERS), []);
    assert.equal((d.body as Draft).derivedFrom, null);
    const origin = originFor(e.row, d.row.id);
    assert.deepEqual(origin, { id: d.row.id, characterId: CHAR_A.id, fittingId: 101, baseHash: e.row.hash });
  });
  test('originFor is only for in-game rows', () => {
    const l = localEntry('Plain');
    assert.throws(() => originFor(l.row, 'd1'));
  });
});
