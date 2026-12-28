// Limits the real host enforces and the fake engine must enforce too (fitmethods.ts pickSearchItems limit 1..200, pickRender name <= 200), plus the engine contract's drone numbers.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../src/engine/fake.js';
import type { EngineFit } from '../src/engine/types.js';
import { renderName } from '../src/logic/format.js';
import { copyEft, exportFits } from '../src/logic/export.js';
import { buildBackup } from '../src/logic/backup.js';
import { rowsOf } from '../src/pages/rail-view.js';
import { fakeFiles } from './fakes.js';
import { manualClock } from './clock.js';
import { localEntry } from './storefixtures.js';

const LONG = 'x'.repeat(300);
const emptyFit = (hullTypeId: number): EngineFit => ({ hullTypeId, modules: [], drones: [], cargo: [], implants: [] });

describe('the fake engine refuses what the host refuses', () => {
  test('searchItems: limit 1..200', async () => {
    const e = createFakeEngine();
    await assert.rejects(e.searchItems({ slot: 'low', limit: 500 }), { code: 'bad_params' });
    await assert.rejects(e.searchItems({ slot: 'low', limit: 0 }), { code: 'bad_params' });
    assert.ok((await e.searchItems({ slot: 'low', limit: 200 })).items.length > 0);
  });
  test('render: a name over 200 characters is refused', async () => {
    const e = createFakeEngine();
    const hull = (await e.searchItems({ query: 'Rifter', limit: 5 })).items[0]!.typeId;
    await assert.rejects(e.render(emptyFit(hull), LONG), { code: 'bad_params' });
    assert.ok((await e.render(emptyFit(hull), 'x'.repeat(200))).length > 0);
  });
});

describe('a fit name over 200 characters is clamped before render', () => {
  const hullOf = async (e: ReturnType<typeof createFakeEngine>): Promise<number> => (await e.searchItems({ query: 'Rifter', limit: 5 })).items[0]!.typeId;
  test('renderName', () => {
    assert.equal(renderName(LONG).length, 200);
    assert.equal(renderName('short'), 'short');
    assert.ok(renderName('😀'.repeat(150)).length <= 200);
  });
  test('copyEft, exportFits and buildBackup do not close on the fake engine', async () => {
    const e = createFakeEngine(); const hull = await hullOf(e);
    const fit = emptyFit(hull);
    const copied = await copyEft({ engine: e, page: { copy: () => true } }, { name: LONG, fit, provenance: { source: 'local' } as never });
    assert.equal(copied.kind, 'copied');
    const session = await exportFits({ engine: e, files: fakeFiles(manualClock()) }, [{ name: LONG, fit, provenance: { source: 'local' } as never }], { suggestedName: 'x' });
    assert.equal(session.total, 1);
    const entry = localEntry(); entry.body = { ...entry.body, fit, name: LONG };
    const b = await buildBackup([entry], { engine: e, collections: [], folders: [], createdAt: '2026-11-04T12:00:00.000Z' });
    assert.equal(b.chunks.length, 1);
  });
});

describe('fake drone numbers follow the L1 engine', () => {
  test('inBay is the whole bay count, maxActive is 5', async () => {
    const e = createFakeEngine();
    const hull = (await e.searchItems({ query: 'Hawk', limit: 5 })).items[0]!.typeId;
    const drone = [...(await e.itemInfo((await e.searchItems({ category: 'Drone', limit: 5 })).items.map((i) => i.typeId))).values()][0]!.typeId;
    const ev = await e.evaluate({ ...emptyFit(hull), drones: [{ typeId: drone, quantity: 4, active: 2 }] }, { kind: 'allV' });
    const d = ev.stats.drones as { inBay: number; active: number; maxActive: number };
    assert.equal(d.inBay, 4);
    assert.equal(d.active, 2);
    assert.equal(d.maxActive, 5);
  });
});

describe('rail: the falloff row', () => {
  test('a weapon with falloff 0 (missiles) has no falloff row', () => {
    const base = { stats: { range: [{ weapon: 'Missile', optimal: 20000, falloff: 0 }] } } as never;
    const rows = rowsOf('range', base).rows;
    assert.equal(rows.length, 1);
  });
});
