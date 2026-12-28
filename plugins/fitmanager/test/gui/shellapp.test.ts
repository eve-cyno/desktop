// The four App methods the shell's hooks stand on (Compare columns, the community preview and Open as draft, delete from the tree), against a real createApp.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { daOk } from '../fakes.js';
import { GILA, RIFTER, firstLocalRow, localRows, rig, seed, tick } from './shellrig.js';

const copyOf = (eft: string) => daOk({ ok: true, tool: 'get_fits', text: '', data: { fits: [{
  fit_id: 'fx-1', ship_name: 'Rifter', name: 'Synthetic Rifter', tags: ['pve'], source: 'workbench', source_url: 'https://example.invalid/workbench/fx-1', author: 'Fixture Author',
  license: 'Test License 1.0', eft, attribution: { source: 'Fixture Workbench', source_url: 'https://example.invalid/workbench/fx-1', author: 'Fixture Author', license: 'Test License 1.0' },
}] }, attribution: [] } as never);

describe('App.loadFit and App.deleteRows', () => {
  test('loadFit answers the row and the body of a stored fit, and null for one that is gone', async () => {
    const r = await rig(); await seed(r, RIFTER);
    const row = await firstLocalRow(r);
    const got = await r.app.loadFit(row.id);
    assert.equal(got!.row.id, row.id); assert.equal(got!.body.id, row.id);
    assert.equal(await r.app.loadFit('nope'), null);
  });
  test('loadFit finds a row the tree has not loaded', async () => {
    const r = await rig(); await seed(r, RIFTER);
    const id = (await firstLocalRow(r)).id;
    const fresh = await rig({ share: r.share });
    assert.equal((await fresh.app.loadFit(id))!.row.id, id);
  });
  test('deleteRows removes the fits from the store and the tree', async () => {
    const r = await rig(); await seed(r, RIFTER, GILA);
    const [a] = await localRows(r);
    await r.app.deleteRows([a!.id]);
    assert.equal(await r.app.loadFit(a!.id), null);
    assert.equal((await localRows(r)).length, 1);
    assert.equal(r.app.state().fits, 1);
  });
});

describe('App.fetchCopy and App.openCommunityCopy', () => {
  test('fetchCopy is the data API adapter: the EFT, the name and the attribution', async () => {
    const r = await rig(); r.dataapi.script('get_fits', copyOf(RIFTER));
    const out = await r.app.fetchCopy('fx-1');
    assert.equal(out.kind, 'copy');
    if (out.kind === 'copy') { assert.equal(out.name, 'Synthetic Rifter'); assert.equal(out.eft.includes('Rifter'), true); }
  });
  test('openCommunityCopy saves a Local copy and opens it in the editor', async () => {
    const r = await rig(); r.dataapi.script('get_fits', copyOf(RIFTER));
    assert.deepEqual(await r.app.openCommunityCopy('fx-1'), { kind: 'saved' });
    await r.app.settled(); await tick();
    assert.equal(r.app.state().focus, 'editor');
    assert.equal(r.app.editorRow()!.name, 'Synthetic Rifter');
    assert.equal(r.app.editorRow()!.root, 'local');
  });
  test('openCommunityCopy opens nothing when the copy cannot be read', async () => {
    const r = await rig(); r.dataapi.script('get_fits', daOk({ ok: false, reason: 'quota', retryAfterSec: 30, message: 'quota' } as never));
    assert.deepEqual(await r.app.openCommunityCopy('fx-1'), { kind: 'failed' });
    assert.equal(r.app.editorRow(), null);
  });
});

describe('batch results reach the live tree', () => {
  test('the results folder and the LOCAL and Drafts counts show without a reload, page by page', async () => {
    const r = await rig();
    const fit = (await r.engine.parse(RIFTER)).fits[0]!.fit;
    const hulls = [{ typeId: 621, name: 'Caracal', hullClass: 'Cruiser' }, { typeId: 626, name: 'Vexor', hullClass: 'Cruiser' }];
    const run = await r.app.batchRunner().begin({
      characterId: 7, skills: { kind: 'allV' }, form: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, hulls,
      fits: [{ ref: 'fit-1', fit, name: 'Rifter Test' }, { ref: 'fit-2', fit, name: 'Rifter Two' }],
    });
    await r.app.settled();
    const key = `folder:${run.folder.id}`;
    await r.app.expand('root:local'); await r.app.settled();
    assert.ok(r.app.tree()!.node(key), 'the folder shows as soon as the run begins');
    await run.drain(); await r.app.settled();
    const drafts = run.rows().filter((x) => x.draftId !== null).length;
    assert.ok(drafts > 0);
    assert.equal(r.app.tree()!.node(key)!.count, drafts, 'the folder count');
    assert.equal(r.app.tree()!.node('folder:@drafts')!.count, 0, 'the Drafts count: batch drafts are listed in the results folder only (owner test 3 U4)');
    assert.equal(r.app.tree()!.node('root:local')!.count, drafts, 'the LOCAL count');
  });
});
