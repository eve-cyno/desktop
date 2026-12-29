import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapWriter } from '../src/logic/mapwriter.js';
import { MAP_SWITCHES, campsLayer, parseSwitch } from '../src/logic/mapswitch.js';
import type { MapMarker } from '../src/logic/markers.js';

const marker: MapMarker = { id: 'c1', system: 1, kind: 'info', count: 0, label: 'camp', text: 't', at: 1, expiresAt: 2 };
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function rig(answer: () => any = () => ({ epoch: 'e1', layerKnown: true })) {
  const calls: { method: string; params: any }[] = [];
  const timers: (() => void)[] = [];
  let changes = 0;
  const writer = new MapWriter({
    layer: 'camps', label: 'Gate camps', flushMs: 500, changed: () => { changes++; },
    call: async (method, params) => { calls.push({ method, params }); return answer(); },
    schedule: fn => { timers.push(fn); },
  });
  const fire = async (): Promise<void> => { timers.shift()?.(); await settle(); };
  return { writer, calls, fire, changes: () => changes };
}

test('first start, nothing stored: Gate camps is on, Route danger and Roam targets are off', () => {
  assert.deepEqual(Object.values(MAP_SWITCHES).map(s => [s.key, parseSwitch(undefined, s.def)]), [['map-camps', true], ['map-route', false], ['map-roam', false]]);
});

test('a stored boolean wins; anything else reads as the default', () => {
  assert.equal(parseSwitch(false, true), false);
  assert.equal(parseSwitch(true, false), true);
  for (const v of [null, 0, 1, 'false', 'true', {}, []]) {
    assert.equal(parseSwitch(v, true), true, JSON.stringify(v));
    assert.equal(parseSwitch(v, false), false, JSON.stringify(v));
  }
});

test('the camps layer is always listed: on draws under "Gate camps" (also when empty), off keeps an empty one labelled as off, never clearLayer', async () => {
  const r = rig();
  const layer = campsLayer(r.writer, () => true);
  layer.set([marker]); await r.fire();
  layer.set([]); await r.fire();
  layer.off(); await r.fire();
  layer.set([marker]); await r.fire();
  assert.deepEqual(r.calls.map(c => [c.method, c.params.label, c.params.markers.length]), [
    ['setLayer', 'Gate camps', 1], ['setLayer', 'Gate camps', 0], ['setLayer', 'Gate camps (off in Intel)', 0], ['setLayer', 'Gate camps', 1],
  ]);
});

test('a Map that fails the very first call: missing, then the writer retries by itself with what was wanted and says it is back', async () => {
  let fail = true;
  const r = rig(() => { if (fail) throw { code: 'timeout' }; return { epoch: 'e1', layerKnown: true }; });
  const layer = campsLayer(r.writer, () => true);
  layer.set([]); await r.fire();
  assert.equal(layer.state(), 'missing');
  assert.equal(r.changes(), 1);
  fail = false; await r.fire();
  assert.equal(layer.state(), 'ok');
  assert.equal(r.changes(), 2, 'the page redraws and applies the stored switch');
  assert.equal(r.calls.at(-1)!.method, 'setLayer');
});

test('a Map whose first answer is the ping: check() asks again while it is missing and it comes back', async () => {
  let fail = true;
  const r = rig(() => { if (fail) throw { code: 'unavailable' }; return { epoch: 'e1', layerKnown: true }; });
  const layer = campsLayer(r.writer, () => true);
  layer.wake(); await r.fire();
  assert.equal(layer.state(), 'missing');
  fail = false;
  r.writer.check(); await r.fire();
  assert.equal(layer.state(), 'ok');
});

test('a host without services reads as a missing Map', () => {
  assert.equal(campsLayer(rig().writer, () => false).state(), 'missing');
});
