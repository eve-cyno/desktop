// Privacy of the implant bonus answers: what a clone's implants give lives in the page-memory cache of the bonus service only. It never reaches `storage`
// (ui:v1 included), the console or the host store; start() and stop() of the app clear it. Ids are the fake engine's, names are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmRig } from './rig.js';
import { CRYSTAL3 } from './implantrig.js';

test('an answer of implantBonuses is cached in page memory and nothing is written to storage, ui:v1 or the console', async () => {
  const x = await fmRig({ granted: [] });
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const m of ['log', 'warn', 'error', 'info'] as const) console[m] = (...a: unknown[]): void => { lines.push(a.map(String).join(' ')); };
  try {
    const keys = await x.storage.keys();
    const ui = JSON.stringify(await x.storage.get({ key: 'ui:v1' }));
    const writes = x.rec.of('storage', 'set').length;
    const svc = x.app.implantBonuses();
    const r = await svc.get(CRYSTAL3());
    assert.ok(r.items.length > 0 && r.totals.length > 0, 'the answer has bonus rows');
    const again = await svc.get(CRYSTAL3());
    assert.equal(again, r, 'the second read is the cache\'s: the same object');
    await x.settle();
    assert.deepEqual(await x.storage.keys(), keys, 'no key was added');
    assert.equal(JSON.stringify(await x.storage.get({ key: 'ui:v1' })), ui, 'ui:v1 is unchanged');
    assert.equal(x.rec.of('storage', 'set').length, writes, 'no storage write');
    for (const k of await x.storage.keys()) {
      const v = JSON.stringify(await x.storage.get({ key: k }));
      assert.ok(!/Crystal|Velocity|typeIds|setKey/.test(v), `${k} holds no bonus data`);
    }
    assert.equal(lines.filter((l) => /Crystal|Velocity/.test(l)).length, 0, 'nothing is logged');
    svc.stop();
    assert.notEqual(await svc.get(CRYSTAL3()), r, 'stop() clears the cache');
  } finally { for (const m of Object.keys(saved) as Array<keyof typeof saved>) console[m] = saved[m]; x.done(); }
});

test('the app\'s own start and stop clear the cache', async () => {
  const x = await fmRig({ granted: [] });
  try {
    const svc = x.app.implantBonuses();
    const r = await svc.get(CRYSTAL3());
    x.app.stop();
    assert.notEqual(await svc.get(CRYSTAL3()), r);
  } finally { x.done(); }
});
