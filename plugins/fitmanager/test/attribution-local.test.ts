// A community fit saved to Local, or drafted from a community copy, keeps source 'local' but still carries author, link, licence and
// attribution. Every attribution surface (Copy EFT offer, tree row note and tip, source badge, file export) keys on that data, not on source === 'dataapi'.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineFit } from '../src/engine/types.js';
import type { LibraryRow, Provenance } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { sourceBadge } from '../src/logic/badges.js';
import { manualClock } from './clock.js';
import { fakeClipboard, fakeFiles, recorder, stubEngine, daOk } from './fakes.js';
import { copyEft, exportFits } from '../src/logic/export.js';
import { FIT_B, byClass, communityCopy, fmRig, row as treeRow } from './rig.js';

const fit: EngineFit = { hullTypeId: 910001, modules: [{ group: 'high', index: 0, typeId: 920001, state: 'online' }], drones: [], cargo: [], implants: [] };
const localCopy: Provenance = {
  source: 'local', ref: { kind: 'local', id: 'l1' }, author: 'Fixture Author One', sourceName: 'Fixture Workbench',
  sourceUrl: 'https://example.invalid/workbench/fx-gila-001', license: 'Test License 1.0',
  attribution: [{ name: 'Fixture Workbench', url: 'https://example.invalid/workbench', license: 'Test License 1.0' }],
};

const NO_NOTE = (s: string, what: string): void => { for (const x of ['fm.cr', 'support-us', 'not affiliated']) assert.ok(!s.includes(x), `${what} must not carry "${x}"`); };

describe('#3 attribution of a Local copy or draft', () => {
  test('the source badge shows the display name of a stored community key (dataapi and local copy), never the note', () => {
    for (const [key, name] of [['workbench', 'EVE Workbench'], ['abysstracker', 'Abyss Tracker']] as const) {
      const copy = { provenance: { ...localCopy, sourceName: key }, badges: [], kind: 'fit' } as unknown as LibraryRow;
      const api = { provenance: { ...localCopy, source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f1' }, sourceName: key }, badges: [], kind: 'fit' } as unknown as LibraryRow;
      for (const r of [copy, api]) { const b = sourceBadge(r); assert.equal(b.text, name); NO_NOTE(JSON.stringify(b), 'badge'); }
    }
    const unmapped = { provenance: { ...localCopy, source: 'dataapi', sourceName: 'Other Hub' }, badges: [], kind: 'fit' } as unknown as LibraryRow;
    assert.equal(sourceBadge(unmapped).text, 'Other Hub');
  });

  test('Copy EFT of a Local copy offers Copy attribution (EX-7), plain EFT only', async () => {
    const clock = manualClock(); const rec = recorder(); const engine = stubEngine(rec); const clipboard = fakeClipboard(clock, rec);
    const out = await clipboard.click(() => copyEft({ engine, page: clipboard.page }, { name: 'Gila', fit, provenance: localCopy }));
    assert.equal(out.id, 'fm.ex.7');
    assert.equal(out.action, 'fm.ex.7.act.copyAttribution');
  });

  test('Copy EFT of a plain Local fit keeps EX-1', async () => {
    const clock = manualClock(); const rec = recorder(); const engine = stubEngine(rec); const clipboard = fakeClipboard(clock, rec);
    const out = await clipboard.click(() => copyEft({ engine, page: clipboard.page }, { name: 'Mine', fit, provenance: { source: 'local', ref: { kind: 'local', id: 'x' } } }));
    assert.equal(out.id, 'fm.ex.1');
  });

  test('the file export of a Local copy writes licence, attribution, source name and URL', async () => {
    const clock = manualClock(); const rec = recorder(); const engine = stubEngine(rec); const files = fakeFiles(clock, rec);
    const s = await exportFits({ engine, files }, [{ name: 'Gila', fit, provenance: localCopy }], { suggestedName: 'fits' });
    await files.click(() => s.next());
    const text = files.saved[0]!.text;
    assert.match(text, /^\/\/ license: Test License 1\.0$/m);
    assert.match(text, /^\/\/ attribution: Fixture Workbench · https:\/\/example\.invalid\/workbench · Test License 1\.0$/m);
    assert.match(text, /^\/\/ source: Fixture Workbench · https:\/\/example\.invalid\/workbench\/fx-gila-001$/m);
    assert.match(text, /^\/\/ author: Fixture Author One$/m);
  });

  test('the source badge of a Local copy names its community source', () => {
    const row = { provenance: localCopy, badges: [], kind: 'fit' } as unknown as LibraryRow;
    assert.equal(sourceBadge(row).text, 'Fixture Workbench');
    const plain = { provenance: { source: 'local', ref: { kind: 'local', id: 'x' } }, badges: [], kind: 'fit' } as unknown as LibraryRow;
    assert.equal(sourceBadge(plain).text, t('fm.bd.source.local'));
  });

  test('saved to Local through the app: the tree row shows author and licence/url, and Copy EFT offers the attribution', async () => {
    const x = await fmRig({ granted: [] });
    try {
      x.dataapi.script('get_fits', daOk(communityCopy('fx-gila-001', FIT_B, { name: 'Synthetic Gila Alpha' })));
      assert.deepEqual(await x.app.saveCommunity('fx-gila-001', 'local'), { kind: 'saved' });
      await x.settle();
      await x.app.expand('root:local'); await x.app.expand('folder:@unfiled'); await x.settle();
      const r = treeRow(x.root, /Synthetic Gila Alpha/);
      assert.ok(byClass(r, 'fm-note')[0]!.textContent.startsWith(t('fm.lb.12', { source: 'Fixture Workbench', author: 'Fixture Author One' })));
      r.focus(); await x.settle();
      assert.ok(byClass(treeRow(x.root, /Synthetic Gila Alpha/), 'fm-tip').some((n) => n.textContent.includes('https://example.invalid/workbench/fx-gila-001') && n.textContent.includes('Test License 1.0')));
      r.key('Enter'); await x.settle();
      const stored = await x.app.loadFit(x.app.editorRow()!.id);
      const out = await x.clipboard.click(() => x.app.copyEft({ name: stored!.row.name, fit: stored!.body.fit, provenance: stored!.row.provenance }));
      assert.equal(out.id, 'fm.ex.7');
    } finally { x.done(); }
  });
});
