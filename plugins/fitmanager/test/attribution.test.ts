// Attribution: the author and the source link of a community fit survive copy, edit-as-draft, export and backup.
// Covers src/adapters/dataapi.ts, src/logic/identity.ts, export.ts, backup.ts and the stand-in store.
// ASSUMED (not pinned by an earlier test): src/logic/identity.ts exports
//   editAsDraft(entry: { row: LibraryRow; body: FitBody }, now: string): { row: LibraryRow; body: Draft }
//   (the first edit of a non-local entry: a new draft row with the provenance copied whole, body.derivedFrom = { ref: <the original ref>, baseHash: <the original hash> }, reason 'edit')
// Tree, editor and file export of a saved community fit, through the real app and shell, are the last describe; Copy EFT / Copy attribution on the screen are in FM-search.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Draft, LibraryRow, Provenance } from '../src/logic/model.js';
import { createDataApiAdapter } from '../src/adapters/dataapi.js';
import { editAsDraft } from '../src/logic/identity.js';
import { attributionLine, copyAttribution, copyEft, exportFits } from '../src/logic/export.js';
import { buildBackup, parseBackupIndex, restoreEntries } from '../src/logic/backup.js';
import { t } from '../src/logic/strings.js';
import { manualClock } from './clock.js';
import { fakeClipboard, fakeDataApi, fakeFiles, fakeSettings, recorder, stubEngine } from './fakes.js';
import { backends } from './harness.js';
import { daOk } from './fakes.js';
import { FIT_B, byClass, communityCopy, fmRig, row as treeRow } from './rig.js';
import { communityEntry, fit, stubEngine as backupEngine, type Entry } from './storefixtures.js';

const keep = (p: Provenance) => ({ author: p.author, sourceName: p.sourceName, sourceUrl: p.sourceUrl, license: p.license, attribution: p.attribution });
const full: Provenance = {
  source: 'dataapi', ref: { kind: 'dataapi', fitId: 'fx-gila-001' }, author: 'Fixture Author One', sourceName: 'Fixture Workbench',
  sourceUrl: 'https://example.invalid/workbench/fx-gila-001', license: 'Test License 1.0',
  attribution: [{ name: 'Fixture Workbench', url: 'https://example.invalid/workbench', license: 'Test License 1.0' }], fetchedAt: '2026-11-04T10:00:00.000Z',
};
const community = (): Entry => communityEntry('fx-gila-001', { provenance: full, name: 'Synthetic Gila Alpha' });

describe('attribution survives copy', () => {
  test('a copy fetched from the data API keeps author, source name, source link, license and the attribution objects', async () => {
    const clock = manualClock(); const rec = recorder();
    const adapter = createDataApiAdapter({ dataapi: fakeDataApi(rec), settings: fakeSettings({ communitySearch: true }, rec), clock, online: () => true } as any);
    const out: any = await adapter.fetchCopy('fx-gila-001');
    assert.equal(out.kind, 'copy');
    const p: Provenance = out.provenance;
    assert.equal(p.source, 'dataapi'); assert.deepEqual(p.ref, { kind: 'dataapi', fitId: 'fx-gila-001' });
    assert.equal(p.author, 'Fixture Author One'); assert.equal(p.sourceUrl, 'https://example.invalid/workbench/fx-gila-001'); assert.equal(p.license, 'Test License 1.0');
    assert.ok(p.sourceName); assert.ok(p.attribution && p.attribution.length >= 1 && p.attribution.every((a) => a.name && a.url && a.license));
  });

  for (const [name, make] of backends) {
    test(`stored in the library and read back, nothing is stripped (${name})`, async () => {
      const s = await make(); const e = community();
      await s.put([e]);
      const row = (await s.rows({ limit: 10 })).rows[0]!;
      assert.deepEqual(row.provenance, full);
      assert.equal(row.root, 'community');
    });
  }
});

describe('attribution survives edit-as-draft', () => {
  test('the draft keeps the provenance whole and records what it came from', () => {
    const e = community();
    const d = editAsDraft({ row: e.row, body: e.body }, '2026-11-04T11:00:00.000Z');
    assert.deepEqual(keep(d.row.provenance), keep(full));
    assert.equal(d.row.kind, 'draft');
    assert.deepEqual((d.body as Draft).derivedFrom, { ref: { kind: 'dataapi', fitId: 'fx-gila-001' }, baseHash: e.row.hash });
    assert.equal((d.body as Draft).reason, 'edit');
    assert.deepEqual(e.row.provenance, full, 'the original is not touched');
  });

  for (const [name, make] of backends) {
    test(`the saved draft still carries the author and the source link (${name})`, async () => {
      const s = await make(); const e = community(); await s.put([e]);
      const d = editAsDraft({ row: e.row, body: e.body }, '2026-11-04T11:00:00.000Z');
      await s.put([{ row: d.row, body: d.body, owner: null }]);
      const rows = (await s.rows({ limit: 10 })).rows;
      const draft = rows.find((r: LibraryRow) => r.kind === 'draft')!;
      assert.deepEqual(keep(draft.provenance), keep(full));
      assert.equal(rows.length, 2, 'the community copy stays beside its draft');
      assert.deepEqual(rows.find((r) => r.kind === 'fit')!.provenance, full);
    });
  }
});

describe('attribution survives export', () => {
  const rig = () => { const clock = manualClock(); const rec = recorder(); return { clock, rec, engine: stubEngine(rec), files: fakeFiles(clock, rec), clipboard: fakeClipboard(clock, rec) }; };
  const item = () => ({ name: 'Synthetic Gila Alpha', fit: fit(910001, [920001]), provenance: full });

  test('a file export writes // source: and // author: lines before the fit', async () => {
    const r = rig();
    const session = await exportFits({ engine: r.engine, files: r.files }, [item()], { suggestedName: 'fits' });
    await r.files.click(() => session.next());
    const text = r.files.saved[0]!.text; const lines = text.split('\n');
    assert.ok(lines.some((l) => l.startsWith('// author:') && l.includes('Fixture Author One')), text);
    assert.ok(lines.some((l) => l.startsWith('// source:') && l.includes('https://example.invalid/workbench/fx-gila-001')), text);
    assert.ok(text.indexOf('// source:') < text.search(/^\[/m), 'the // lines come before the header, as in the doctrine convention');
  });

  test('Copy EFT of a community fit is plain EFT and offers the attribution; Copy attribution copies one line with author, source, link and license', async () => {
    const r = rig();
    const copied = await r.clipboard.click(() => copyEft({ engine: r.engine, page: r.clipboard.page }, item()));
    assert.equal(copied.kind, 'copied'); assert.equal(copied.id, 'fm.ex.7'); assert.equal(copied.action, 'fm.ex.7.act.copyAttribution');
    assert.ok(!r.clipboard.copied[0]!.includes('Fixture Author One') && !r.clipboard.copied[0]!.split('\n').some((l) => l.startsWith('//')));
    const line = attributionLine(item());
    for (const part of ['Synthetic Gila Alpha', 'Fixture Workbench', 'by Fixture Author One', 'https://example.invalid/workbench/fx-gila-001', 'Test License 1.0']) assert.ok(line.includes(part), `${part} missing in ${line}`);
    const done = await r.clipboard.click(() => copyAttribution({ page: r.clipboard.page }, item()));
    assert.equal(done.text, line); assert.equal(done.message, t('fm.ex.7.done'));
  });

  test('an author left out by the source is not invented', () => {
    const line = attributionLine({ name: 'No author', fit: fit(1), provenance: { ...full, author: undefined } });
    assert.ok(!line.includes('by undefined') && !line.includes('by null') && !/by\s*·/.test(line), line);
  });
});

describe('attribution survives backup', () => {
  test('index and chunks restore the community fit and its draft with the provenance whole', async () => {
    const e = community(); const d = editAsDraft({ row: e.row, body: e.body }, '2026-11-04T11:00:00.000Z');
    const out = await buildBackup([e, { row: d.row, body: d.body, owner: null }], { engine: backupEngine(), collections: [], folders: [], createdAt: '2026-11-04T12:00:00.000Z' });
    const back = await restoreEntries(parseBackupIndex(out.index.text), out.chunks.map((c) => c.text), backupEngine());
    const original = back.entries.find((x) => x.row.id === e.row.id)!; const draft = back.entries.find((x) => x.row.id === d.row.id)!;
    assert.deepEqual(original.row.provenance, full);
    assert.deepEqual(keep(draft.row.provenance), keep(full));
    assert.deepEqual((draft.body as Draft).derivedFrom, { ref: { kind: 'dataapi', fitId: 'fx-gila-001' }, baseHash: e.row.hash });
    assert.ok(out.index.text.includes('Fixture Author One') && out.index.text.includes('https://example.invalid/workbench/fx-gila-001'), 'the link is in the JSON index, not the EFT text');
  });
});

describe('attribution is visible in the tree, the editor and the file export of a saved community fit (24.5)', () => {
  test('From {source} · by {author} on the tree row, the ED-19 footer with the copyable URL in the editor, // author: and // source: in the exported file', async () => {
    const x = await fmRig({ granted: [] });
    try {
      x.dataapi.script('get_fits', daOk(communityCopy('fx-gila-001', FIT_B, { name: 'Synthetic Gila Alpha' })));
      assert.deepEqual(await x.app.saveCommunity('fx-gila-001', 'community'), { kind: 'saved' });
      await x.settle();
      // The tree: Community > source > the fit, with the attribution note.
      await x.app.expand('root:community'); await x.app.expand('src:Fixture Workbench'); await x.settle();
      const fitRow = treeRow(x.root, /Synthetic Gila Alpha/);
      // Catches: the attribution dropped from the tree row (attribution is stored with every copy and shown).
      assert.equal(byClass(fitRow, 'fm-note')[0]!.textContent.startsWith(t('fm.lb.12', { source: 'Fixture Workbench', author: 'Fixture Author One' })), true);
      // The editor: opening the row shows the footer with source, author and licence, and the URL as text.
      fitRow.focus(); fitRow.key('Enter'); await x.settle();
      const foot = byClass(x.root, 'fm-attr')[0]!;
      assert.equal(foot.children[0]!.textContent, t('fm.ed.19', { source: 'Fixture Workbench', author: 'Fixture Author One', license: 'Test License 1.0' }));
      assert.equal(byClass(foot, 'fm-url')[0]!.textContent, 'https://example.invalid/workbench/fx-gila-001');
      // The file export: the lines before the fit.
      const stored = await x.app.loadFit(x.app.editorRow()!.id);
      const session = await x.app.exportFits([{ name: stored!.row.name, fit: stored!.body.fit, provenance: stored!.row.provenance }], 'fits');
      await x.files.click(() => session.next());
      const text = x.files.saved[0]!.text;
      assert.match(text, /\/\/ author:.*Fixture Author One/);
      assert.match(text, /\/\/ source:.*example\.invalid\/workbench\/fx-gila-001/);
    } finally { x.done(); }
  });
});
