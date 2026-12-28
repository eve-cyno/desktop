// The export -> import -> export chain keeps source name and link, licence and attribution objects separate and byte-stable;
// hasAttribution is third-party attribution only.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Collection, FitBody, LibraryRow, Provenance } from '../src/logic/model.js';
import type { LibraryStore } from '../src/store/types.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { createImporter } from '../src/logic/importer.js';
import { exportFits, copyEft } from '../src/logic/export.js';
import { hasAttribution } from '../src/logic/badges.js';
import { parseAttribution, parseSource } from '../src/logic/doctrine.js';
import { manualClock } from './clock.js';
import { fakeClipboard, fakeFiles, recorder } from './fakes.js';

const NOW = '2026-11-04T12:00:00.000Z';
const prov: Provenance = {
  source: 'local', ref: { kind: 'local', id: 'l1' }, author: 'Fixture Author One', sourceName: 'EVE Workbench', sourceUrl: 'https://example.invalid/workbench/fx-gila-001',
  license: 'CC BY-SA 4.0', attribution: [{ name: 'EVE Workbench', url: 'https://example.invalid/workbench', license: 'CC BY-SA 4.0' }, { name: 'Second Source', url: 'https://example.invalid/two', license: 'MIT' }],
};
const EFT = '[Rifter, Round Trip]\nGyrostabilizer II\n\nNanite Repair Paste x1\n';

function memStore() {
  const rows: Array<{ row: LibraryRow; body: FitBody }> = [];
  const store = {
    async put(es: Array<{ row: LibraryRow; body: FitBody }>) { rows.push(...es); return { added: es.length, linked: 0 }; },
    async designCounts() { return new Map<string, number>(); },
    async rows() { return { rows: [], total: 0 }; },
    async counts() { return { root: {}, owner: {}, collection: {}, doctrine: {}, folder: {} }; },
    collections: { async list() { return []; }, async get() { return null; }, async put(_c: Collection) {}, async remove() {} },
    async remove() {},
  };
  return { rows, store: store as unknown as LibraryStore };
}

async function exportText(engine: ReturnType<typeof createFakeEngine>, fit: Awaited<ReturnType<typeof engine.parse>>['fits'][0], p: Provenance): Promise<string> {
  const clock = manualClock(); const rec = recorder(); const files = fakeFiles(clock, rec);
  const s = await exportFits({ engine, files }, [{ name: 'Round Trip', fit: fit.fit, provenance: p }], { suggestedName: 'x' });
  await files.click(() => s.next());
  return files.saved[0]!.text;
}

describe('E1 export -> import -> export', () => {
  test('source name and link stay separate, licence and attribution are read, the second export is byte-identical', async () => {
    const engine = createFakeEngine();
    const fit = (await engine.parse(EFT)).fits[0]!;
    const first = await exportText(engine, fit, prov);
    const m = memStore(); let n = 0;
    const importer = createImporter({ engine, store: m.store, now: () => NOW, newId: () => `id-${++n}` });
    const read = await importer.read(first);
    assert.ok(read.ok);
    await importer.run(read.plan, { kind: 'local' }, {});
    const p = m.rows[0]!.row.provenance;
    assert.equal(p.sourceName, 'EVE Workbench'); assert.equal(p.sourceUrl, 'https://example.invalid/workbench/fx-gila-001');
    assert.equal(p.license, 'CC BY-SA 4.0'); assert.deepEqual(p.attribution, prov.attribution); assert.equal(p.author, 'Fixture Author One');
    assert.deepEqual(m.rows[0]!.body.comments, [], 'licence and attribution are no longer loose comments');
    const second = await exportText(engine, fit, p);
    const lines = (t: string): string[] => t.split('\n').filter((l) => /^\/\/ (author|source|license|attribution):/.test(l));
    assert.deepEqual(lines(second), lines(first));
    assert.equal(lines(first).length, 5);
    assert.equal(second, first);
  });
  test('the EFT for the game has no // lines', async () => {
    const engine = createFakeEngine(); const clock = manualClock(); const rec = recorder(); const cb = fakeClipboard(clock, rec);
    const fit = (await engine.parse(EFT)).fits[0]!;
    const out = await cb.click(() => copyEft({ engine, page: cb.page }, { name: 'Round Trip', fit: fit.fit, provenance: prov }));
    assert.ok(out.kind === 'copied'); assert.doesNotMatch(out.text, /^\/\//m);
  });
  test('parseSource and parseAttribution', () => {
    assert.deepEqual(parseSource('A · B · https://x.invalid/y'), { name: 'A · B', url: 'https://x.invalid/y' });
    assert.deepEqual(parseSource('https://x.invalid/y'), { name: 'https://x.invalid/y', url: 'https://x.invalid/y' });
    assert.deepEqual(parseSource('Corp Wiki'), { name: 'Corp Wiki' });
    assert.deepEqual(parseAttribution('N · https://u.invalid · L · M'), { name: 'N', url: 'https://u.invalid', license: 'L · M' });
    assert.deepEqual(parseAttribution('Only Name'), { name: 'Only Name', url: '', license: '' });
  });
});

describe('E2 hasAttribution', () => {
  const file = (o: Partial<Provenance>): Provenance => ({ source: 'file', ref: { kind: 'file', collectionId: 'c', block: 1 }, ...o });
  test('corporation file with author and/or a link-less source is not attribution', () => {
    assert.equal(hasAttribution(file({ author: 'Director' })), false);
    assert.equal(hasAttribution(file({ author: 'Director', sourceName: 'Corp Wiki' })), false);
    assert.equal(hasAttribution(file({ sourceUrl: 'https://corp.invalid/doc' })), false);
  });
  test('community origin, licence, attribution object, or author with a link is', () => {
    assert.equal(hasAttribution({ source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f' } }), true);
    assert.equal(hasAttribution(file({ license: 'MIT' })), true);
    assert.equal(hasAttribution(file({ attribution: [{ name: 'a', url: 'u', license: 'l' }] })), true);
    assert.equal(hasAttribution(file({ author: 'A', sourceUrl: 'https://x.invalid' })), true);
    assert.equal(hasAttribution({ source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId: 1 }, author: 'A', license: 'L' }), false);
  });
  test('Copy EFT of a corporation fit with // author keeps EX-1', async () => {
    const engine = createFakeEngine(); const clock = manualClock(); const rec = recorder(); const cb = fakeClipboard(clock, rec);
    const fit = (await engine.parse(EFT)).fits[0]!;
    const out = await cb.click(() => copyEft({ engine, page: cb.page }, { name: 'Round Trip', fit: fit.fit, provenance: file({ author: 'Director', sourceName: 'Corp Wiki' }) }));
    assert.equal(out.id, 'fm.ex.1');
  });
});
