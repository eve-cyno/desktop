// FM-engine-down, the STORE side: with the engine stopped (evaluate and hash reject), an edit still reaches the store, with a pending hash
// marker; when the engine is back the row gets its real hash. fm-engine-down.test.ts checks the DOM only.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetRecord } from '../fakedom.js';
import { PENDING_HASH_VERSION } from '../../src/logic/editor.js';
import { FIT_A, byClass, fmRig, row, seedLocal, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

describe('FM-engine-down store', () => {
  test('an edit made while the engine is stopped is in the store, and is hashed when the engine returns', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    row(r.root, /Alpha/).focus(); row(r.root, /Alpha/).key('Enter'); await r.step('fit open');
    const id = r.app.tree()!.flatten().flatMap((x) => (x.node?.row?.kind === 'fit' ? [x.node.row] : []))[0]!.id;
    const down = (): Promise<never> => Promise.reject(Object.assign(new Error('the engine stopped'), { code: 'unavailable' }));
    const e = r.engine as unknown as Record<string, unknown>; const real = { hash: e.hash };
    e.hash = down; r.engine.kill(); await r.step('engine killed');

    byClass(r.root, 'fm-slr').find((s) => s.textContent.includes('1MN Afterburner II'))!.key('Delete'); await r.step('edited while down');
    const stored = await r.app.loadFit(id);
    assert.ok(stored, 'the fit is in the store');
    assert.equal(stored.body.fit.modules.some((m) => m.group === 'mid'), false, 'the stored body has the edit');
    assert.equal(stored.row.hashVersion, PENDING_HASH_VERSION);

    Object.assign(e, real); r.engine.revive(); r.engine.setState('ready'); await r.step('engine back');
    const again = await r.app.loadFit(id);
    assert.notEqual(again!.row.hashVersion, PENDING_HASH_VERSION, 'the row has its real hash again');
  });
});
