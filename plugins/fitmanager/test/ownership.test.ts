// Ownership: the host deletes a character's rows by the owner column; this suite simulates that (`DELETE ... WHERE owner = ?` on every
// table) on both backends and checks that nothing is left orphaned, that the NULL-owner library stays, and that no NULL-owner row holds a character id or name.
// ASSUMED (src/logic/identity.ts): originState(draft: Draft, origin: Origin | null): 'linked' | 'gone' | 'none'.
//   'gone' = the draft came from an in-game fit (derivedFrom null, reason not 'new') and its origins row is missing.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Draft } from '../src/logic/model.js';
import type { LibraryStore } from '../src/store/types.js';
import { originState } from '../src/logic/identity.js';
import { t } from '../src/logic/strings.js';
import { clean, ownerOf, type Proposal } from '../src/logic/proposals.js';
import { backends, probe } from './harness.js';
import { characterOfFolder } from '../src/logic/batchrun.js';
import { FIT, result, runnerOver, solved } from './batchrig.js';
import { CHAR_A, CHAR_B, CHARACTERS, collectionEntry, communityEntry, draftFromEsi, esiEntry, leaksCharacter, localEntry, plainDraft, body, fit, type Entry } from './storefixtures.js';

async function world(s: LibraryStore) {
  const aFits = [esiEntry(CHAR_A.id, 101), esiEntry(CHAR_A.id, 102), esiEntry(CHAR_A.id, 103)];
  const bFits = [esiEntry(CHAR_B.id, 201), esiEntry(CHAR_B.id, 202)];
  const keep: Entry[] = [localEntry('Local one'), localEntry('Local two'), collectionEntry('c1', 1), collectionEntry('c1', 2), communityEntry(), plainDraft()];
  const dA = draftFromEsi(CHAR_A.id, 101); const dB = draftFromEsi(CHAR_B.id, 201);
  await s.put([...aFits, ...bFits, ...keep, dA.entry, dB.entry]);
  await s.overlays.put({ key: `esi/${CHAR_A.id}/h-1/Name A`, tags: ['t'], folderId: null }, CHAR_A.id);
  await s.overlays.put({ key: `esi/${CHAR_B.id}/h-2/Name B`, tags: [], folderId: null }, CHAR_B.id);
  await s.origins.put(dA.origin, CHAR_A.id); await s.origins.put(dB.origin, CHAR_B.id);
  await s.folders.put({ id: 'fo1', parentId: null, name: 'My folder' }, null);
  await s.collections.put({ id: 'c1', root: 'corporation', label: 'Corp fits', importedAt: '2026-11-01T10:00:00.000Z', doctrines: ['Doctrine X'] }, null);
  return { aFits, bFits, keep, dA, dB };
}

for (const [name, make] of backends) {
  describe(`ownership: ${name}`, () => {
    test('an owner delete removes list rows, bodies, index rows, overlays and origins of that character, and nothing of the others', async () => {
      const s = await make(); const w = await world(s);
      await probe(s).ownerDelete(CHAR_A.id);
      const tb = await probe(s).tables();
      for (const [table, recs] of Object.entries(tb)) assert.equal(recs.some((r) => r.owner === CHAR_A.id), false, `${table} still has an owned row of A`);
      for (const e of w.aFits) assert.equal(await s.body(e.row.id), null, 'body of an owned fit is gone with its row');
      assert.equal((await s.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 50 })).total, 0);
      assert.deepEqual((await s.overlays.list()).map((o) => o.key), [`esi/${CHAR_B.id}/h-2/Name B`]);
      assert.deepEqual((await s.origins.list()).map((o) => o.id), [w.dB.origin.id]);
      assert.equal((await s.rows({ ownerKey: `char:${CHAR_B.id}`, limit: 50 })).total, 2);
      for (const e of w.bFits) assert.ok(await s.body(e.row.id));
    });

    test('no orphans: every body and index row has its list row and the same owner, and the other way round', async () => {
      const s = await make(); await world(s); await probe(s).ownerDelete(CHAR_A.id);
      const tb = await probe(s).tables(); const fits = new Map(tb.fits!.map((r) => [r.id, r]));
      for (const table of ['bodies', 'fits_index']) {
        for (const r of tb[table]!) { assert.ok(fits.has(r.id), `${table} ${r.id} has no list row`); assert.equal(r.owner, fits.get(r.id)!.owner, `${table} ${r.id} owner differs`); }
        assert.deepEqual(tb[table]!.map((r) => r.id).sort(), [...fits.keys()].sort(), `${table} and fits hold different ids`);
      }
      assert.equal((await s.index.query({ words: ['in-game'] }, 100)).some((h) => h.row.provenance.ref.kind === 'esi' && (h.row.provenance.ref as { characterId: number }).characterId === CHAR_A.id), false);
    });

    test('local, imported, community fits and all drafts stay when a character goes', async () => {
      const s = await make(); const w = await world(s);
      await probe(s).ownerDelete(CHAR_A.id); await probe(s).ownerDelete(CHAR_B.id);
      const keepIds = [...w.keep, w.dA.entry, w.dB.entry].map((e) => e.row.id).sort();
      assert.deepEqual((await s.rows({ limit: 100 })).rows.map((r) => r.id).sort(), keepIds);
      for (const e of [...w.keep, w.dA.entry, w.dB.entry]) assert.deepEqual(await s.body(e.row.id), e.body);
      assert.equal((await s.folders.list()).length, 1); assert.equal((await s.collections.list()).length, 1);
      assert.equal((await s.overlays.list()).length, 0); assert.equal((await s.origins.list()).length, 0);
    });

    test('LB-25: a draft made from an in-game fit shows "no longer linked" once its origins row is gone, and not before', async () => {
      const s = await make(); const w = await world(s);
      const draft = (await s.body(w.dA.entry.row.id)) as Draft;
      assert.equal(originState(draft, await s.origins.get(draft.id)), 'linked');
      await probe(s).ownerDelete(CHAR_A.id);
      assert.equal(originState((await s.body(draft.id)) as Draft, await s.origins.get(draft.id)), 'gone');
      assert.equal(t('fm.lb.25'), 'Made from an in-game fitting that is no longer linked.');
      const plain = w.keep.find((e) => e.row.kind === 'draft')!;
      assert.equal(originState((await s.body(plain.row.id)) as Draft, await s.origins.get(plain.row.id)), 'none', 'a draft that was never made from an in-game fit shows nothing');
    });

    test('the draft from a gone character stays a plain draft: no esi ref anywhere in it, its row and body unchanged', async () => {
      const s = await make(); const w = await world(s);
      await probe(s).ownerDelete(CHAR_A.id);
      const body = (await s.body(w.dA.entry.row.id)) as Draft;
      assert.equal(body.derivedFrom, null); assert.equal(body.baseChanged, false);
      const row = (await s.rows({ limit: 100 })).rows.find((r) => r.id === w.dA.entry.row.id)!;
      assert.equal(row.provenance.ref.kind, 'local');
    });

    test('scan: no NULL-owner row of any table holds a fixture character id or name, with every kind of fit and data stored', async () => {
      const s = await make(); await world(s);
      const tb = await probe(s).tables(); let scanned = 0;
      for (const [table, recs] of Object.entries(tb)) for (const r of recs) {
        if (r.owner !== null && r.owner !== undefined) continue;
        scanned++;
        assert.deepEqual(leaksCharacter(r, CHARACTERS), [], `${table} ${r.id ?? r.key} (NULL owner) names a character`);
      }
      assert.ok(scanned >= 24, 'the scan must actually see the NULL-owner rows');
    });

    test('the scan finds a planted leak (the scan itself works)', () => {
      assert.deepEqual(leaksCharacter({ note: `fit of ${CHAR_B.name}` }), [`name ${CHAR_B.name}`]);
      assert.deepEqual(leaksCharacter({ n: CHAR_A.id }), [`id ${CHAR_A.id}`]);
      assert.deepEqual(leaksCharacter({ n: 12345, s: 'plain' }), []);
    });

    test('a batch run: the folder and its drafts are NULL-owner and name no character; the run row is owned and goes with its character, the folder and drafts stay (T11.3b)', async () => {
      const s = await make(); const w = await world(s);
      const hulls = [{ typeId: 626, name: 'Vexor', hullClass: 'Cruiser' }, { typeId: 621, name: 'Caracal', hullClass: 'Cruiser' }];
      const { runner, engine } = runnerOver(s);
      const refs = w.aFits.map((e) => e.row.id);                                           // the character's own in-game fits, by library id (the ids hold the character id)
      engine.next(refs.flatMap((r) => hulls.map((h) => result(r, h.typeId, solved('ok', { changes: 1, fit: FIT() })))));
      const run = await runner.begin({
        characterId: CHAR_A.id, skills: { kind: 'allV' }, form: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, hulls,
        fits: w.aFits.map((e) => ({ ref: e.row.id, fit: e.body.fit, name: e.row.name, origin: { ref: e.row.provenance.ref, hash: e.row.hash } })),
      });
      await run.drain();
      const folderId = run.folder.id;
      const before = await probe(s).tables();
      const mine = before.runs!.filter((r) => r.owner === CHAR_A.id);
      assert.equal(mine.length, 1, 'the run row is owned by the character it ran for');
      const drafts = (await s.rows({ limit: 500 })).rows.filter((r) => r.folderId === folderId);
      assert.equal(drafts.length, 6);
      for (const d of drafts) {
        const body = (await s.body(d.id)) as Draft;
        assert.equal(body.derivedFrom, null, 'an in-game source leaves no link in the NULL-owner draft');
        assert.deepEqual(leaksCharacter({ d, body, run: run.folder }, CHARACTERS), [], 'no character id or name in a draft or its folder');
      }
      assert.equal(characterOfFolder(await s.runs.list(), folderId), CHAR_A.id);
      await probe(s).ownerDelete(CHAR_A.id);
      const after = await probe(s).tables();
      assert.equal((after.runs ?? []).some((r) => r.owner === CHAR_A.id), false, 'the run went with its character');
      assert.equal(characterOfFolder(await s.runs.list(), folderId), null, 'so the character name can no longer be joined to the folder');
      assert.equal((await s.folders.list()).some((f) => f.id === folderId), true, 'the folder stays');
      assert.equal((await s.rows({ limit: 500 })).rows.filter((r) => r.folderId === folderId).length, 6, 'and so do the drafts');
      for (const [table, recs] of Object.entries(after)) for (const r of recs) if (r.owner === null || r.owner === undefined) assert.deepEqual(leaksCharacter(r, CHARACTERS), [], `${table} ${r.id ?? r.key} (NULL owner) names a character`);
    });

    test('L7: an owner delete removes the proposals of that character and keeps the All-V ones and the other character\'s; the NULL-owner rows name no character', async () => {
      const s = await make(); await world(s);
      const mk = (id: string, skill: Proposal['skill']): Proposal => clean({ id, title: `Swap ${id}`, kind: 'edit', body: body(`b-${id}`, `Body ${id}`, fit(587, [3001])), skill, consumer: 'dev.evecyno.aichat', createdAt: 1000, askId: 'ask-1', askedAt: 900, note: 'Try a webifier' });
      for (const p of [mk('pa', { kind: 'character', characterId: CHAR_A.id }), mk('pb', { kind: 'character', characterId: CHAR_B.id }), mk('pv', { kind: 'allV' }), mk('pz', { kind: 'allZero' })]) await s.proposals.put(p, ownerOf(p));
      await probe(s).ownerDelete(CHAR_A.id);
      assert.deepEqual((await s.proposals.list()).map((p) => p.id).sort(), ['pb', 'pv', 'pz']);
      const tb = await probe(s).tables();
      for (const r of tb.proposals!) if (r.owner === null) assert.deepEqual(leaksCharacter(r, CHARACTERS), [], `proposal ${r.id} (NULL owner) names a character`);
      await probe(s).ownerDelete(CHAR_B.id);
      assert.deepEqual((await s.proposals.list()).map((p) => p.id).sort(), ['pv', 'pz']);
    });

    test('L7 R24: an All-V proposal on an in-game base of A goes with A; a B-skill proposal on an in-game base of A is B\'s, holds no id of A and survives A\'s delete', async () => {
      const s = await make(); await world(s);
      const mk = (id: string, skill: Proposal['skill']): Proposal => clean({ id, title: `Swap ${id}`, kind: 'edit', body: body(`b-${id}`, `Body ${id}`, fit(587, [3001])), skill, consumer: 'dev.evecyno.aichat', createdAt: 1000, base: { libraryId: `esi/${CHAR_A.id}/7`, hash: 'h', name: 'Their fit' } });
      const v = mk('pv', { kind: 'allV' }); const b = mk('pb', { kind: 'character', characterId: CHAR_B.id });
      assert.equal(ownerOf(v), CHAR_A.id); assert.equal(ownerOf(b), CHAR_B.id);
      assert.deepEqual(leaksCharacter(b, [CHAR_A]), [], 'clean removed the foreign base id');
      await s.proposals.put(v, ownerOf(v)); await s.proposals.put(b, ownerOf(b));
      await probe(s).ownerDelete(CHAR_A.id);
      assert.deepEqual((await s.proposals.list()).map((p) => p.id), ['pb']);
      const tb = await probe(s).tables();
      assert.deepEqual(tb.proposals!.map((r) => [r.id, r.owner]), [['pb', CHAR_B.id]]);
      assert.equal(JSON.stringify(tb.proposals).includes(String(CHAR_A.id)), false, 'no row names A after A is gone');
    });

    test('purging absent characters at start (stand-in) leaves the NULL-owner library whole', async () => {
      const s = await make(); const w = await world(s);
      await s.purgeAbsentOwners([CHAR_B.id]);
      for (const e of [...w.keep, w.dA.entry, w.dB.entry]) assert.ok(await s.body(e.row.id));
      if (probe(s).deletesAbsentOwners) assert.equal((await s.rows({ ownerKey: `char:${CHAR_A.id}`, limit: 50 })).total, 0);
    });
  });
}
