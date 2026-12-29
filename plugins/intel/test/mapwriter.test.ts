import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapWriter } from '../src/logic/mapwriter.js';
import type { MapMarker } from '../src/logic/markers.js';

const marker = (n: number): MapMarker => ({ id: `s${n}`, system: n, kind: 'hostile', count: 1, at: 1, expiresAt: 2 });
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function rig(answer: (method: string, params: any) => any = () => ({ epoch: 'e1', layerKnown: true })) {
  const calls: { method: string; params: any }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const w = new MapWriter({
    call: async (method, params) => { calls.push({ method, params }); return answer(method, params); },
    schedule: (fn, ms) => timers.push({ fn, ms }),
    flushMs: 500,
  });
  const fire = async (): Promise<number | undefined> => { const t = timers.shift(); if (t === undefined) return undefined; t.fn(); await settle(); return t.ms; };
  return { w, calls, timers, fire };
}

test('the first send is the whole layer, labelled Intel, in the reports sub-layer', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => [marker(1)]);
  await fire();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'setLayer');
  assert.equal(calls[0].params.label, 'Intel'); assert.equal(calls[0].params.layerId, 'reports');
  assert.equal(calls[0].params.markers.length, 1);
});
test('30 puts inside one flush make one updateMarkers', async () => {
  const { w, calls, timers, fire } = rig();
  w.setAll(() => []);
  await fire();
  calls.length = 0;
  for (let i = 1; i <= 30; i++) w.put(marker(i));
  assert.equal(timers.length, 1);
  await fire();
  assert.equal(calls.length, 1); assert.equal(calls[0].method, 'updateMarkers'); assert.equal(calls[0].params.markers.length, 30);
});
test('the same marker twice goes once, the newest', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => []); await fire(); calls.length = 0;
  w.put({ ...marker(1), count: 1 }); w.put({ ...marker(1), count: 5 });
  await fire();
  assert.deepEqual(calls[0].params.markers.map((m: MapMarker) => m.count), [5]);
});
test('remove sends removeMarkers, and a remove after a put wins', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => []); await fire(); calls.length = 0;
  w.put(marker(1)); w.remove('s1');
  await fire();
  assert.equal(calls.length, 1); assert.equal(calls[0].method, 'removeMarkers'); assert.deepEqual(calls[0].params.ids, ['s1']);
});
test('layerKnown false sends the whole layer', async () => {
  let known = true;
  const { w, calls, fire } = rig(() => ({ epoch: 'e1', layerKnown: known }));
  w.setAll(() => [marker(9)]); await fire(); calls.length = 0;
  known = false;
  w.put(marker(1)); await fire();
  known = true;
  await fire();
  assert.deepEqual(calls.map(c => c.method), ['updateMarkers', 'setLayer']);
  assert.deepEqual(calls[1].params.markers.map((m: MapMarker) => m.id), ['s9']);
});
test('Review Focus 4: a new epoch sends the whole layer, the first result does not', async () => {
  let epoch = 'e1';
  const { w, calls, fire } = rig(() => ({ epoch, layerKnown: true }));
  w.setAll(() => [marker(9)]); await fire();
  w.put(marker(1)); await fire();
  assert.deepEqual(calls.map(c => c.method), ['setLayer', 'updateMarkers']);
  epoch = 'e2';
  w.put(marker(2)); await fire(); await fire();
  assert.deepEqual(calls.map(c => c.method), ['setLayer', 'updateMarkers', 'updateMarkers', 'setLayer']);
});
test('Review Focus 4: unavailable and timeout back off, say missing, and come back', async () => {
  let fail: string | null = null;
  const { w, calls, fire, timers } = rig(() => { if (fail !== null) throw { code: fail }; return { epoch: 'e1', layerKnown: true }; });
  w.setAll(() => [marker(9)]); await fire();
  assert.equal(w.state(), 'ok');
  fail = 'unavailable';
  w.put(marker(1)); await fire();
  assert.equal(w.state(), 'missing');
  assert.equal(timers[0].ms, 2000);
  fail = 'timeout';
  await fire();
  assert.equal(timers[0].ms, 4000);
  fail = null;
  await fire();
  assert.equal(w.state(), 'ok');
  assert.equal(calls.at(-1)!.method, 'setLayer');
  assert.equal(timers.length, 0);
});
test('Review Focus 4: not_permitted says missing and backs off (the map may be reinstalled), without throwing', async () => {
  let denied = true;
  const { w, calls, fire, timers } = rig(() => { if (denied) throw { code: 'not_permitted' }; });
  w.setAll(() => [marker(9)]); await fire();
  assert.equal(w.state(), 'missing');
  assert.equal(timers.length, 1, 'a retry is armed');
  assert.ok(timers[0].ms >= 2000, 'with a backoff');
  denied = false;
  await fire();
  assert.equal(w.state(), 'ok');
  assert.equal(calls.at(-1)!.method, 'setLayer');
});
test('check asks nothing while the layer is empty: the question would wake a map the host suspended', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => []); await fire(); calls.length = 0;
  w.check(); await fire();
  assert.equal(calls.length, 0);
});
test('an empty layer, a map that restarted, then a marker: the layer is sent whole', async () => {
  let known = true;
  const { w, calls, fire } = rig(() => ({ epoch: 'e2', layerKnown: known }));
  let live: MapMarker[] = [];
  w.setAll(() => live); await fire(); calls.length = 0;
  w.check(); await fire();
  assert.equal(calls.length, 0);
  known = false; live = [marker(6)];
  w.put(marker(6)); await fire(); await fire();
  assert.ok(calls.some(c => c.method === 'setLayer' && c.params.markers.length === 1));
});
test('check asks the map with an empty update and changes nothing while it is fine', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => [marker(9)]); await fire(); calls.length = 0;
  w.check(); await fire();
  assert.deepEqual(calls.map(c => [c.method, c.params.markers.length]), [['updateMarkers', 0]]);
  w.check(); await fire();
  assert.equal(calls.length, 2);
});
test('check finds a restarted map: the layer goes again with no line said', async () => {
  let epoch = 'e1';
  const { w, calls, fire } = rig(() => ({ epoch, layerKnown: true }));
  w.setAll(() => [marker(9)]); await fire();
  w.check(); await fire();
  epoch = 'e2';
  w.check(); await fire(); await fire();
  assert.deepEqual(calls.map(c => c.method), ['setLayer', 'updateMarkers', 'updateMarkers', 'setLayer']);
});
test('check finds a map that went away, and the page says so', async () => {
  let fail = false;
  const { w, fire } = rig(() => { if (fail) throw { code: 'unavailable' }; return { epoch: 'e1', layerKnown: true }; });
  w.setAll(() => [marker(9)]); await fire();
  fail = true;
  w.check(); await fire();
  assert.equal(w.state(), 'missing');
});
test('check does nothing before the layer has a source, and adds no call to a refused one (only the backoff retry is armed)', async () => {
  const { w, calls, timers } = rig(() => { throw { code: 'not_permitted' }; });
  w.check();
  assert.equal(timers.length, 0);
  w.setAll(() => []);
  timers.shift()!.fn(); await settle();
  const n = calls.length;
  w.check();
  assert.equal(timers.length, 1); assert.equal(calls.length, n);
});
test('rate_limited retries on the next flush with nothing lost', async () => {
  let limited = true;
  const { w, calls, fire, timers } = rig(() => { if (limited) throw { code: 'rate_limited' }; return { epoch: 'e1', layerKnown: true }; });
  w.setAll(() => [marker(9)]);
  await fire();
  assert.equal(w.state(), 'ok');
  assert.equal(timers[0].ms, 500);
  limited = false;
  await fire();
  assert.equal(calls.at(-1)!.method, 'setLayer');
});
test('a bad call is dropped, never resent', async () => {
  const { w, calls, fire, timers } = rig((m) => { if (m === 'updateMarkers') throw { code: 'bad_params' }; return { epoch: 'e1' }; });
  w.setAll(() => []); await fire(); calls.length = 0;
  w.put(marker(1)); await fire();
  assert.equal(calls.length, 1); assert.equal(timers.length, 0);
});
test('one flush in flight: a change made meanwhile waits for the next', async () => {
  let release: (v: unknown) => void = () => undefined;
  const calls: string[] = []; const timers: (() => void)[] = [];
  const w = new MapWriter({ call: (m) => { calls.push(m); return new Promise(r => { release = r; }); }, schedule: fn => timers.push(fn), flushMs: 500 });
  w.setAll(() => []);
  timers.shift()!(); await settle();
  w.put(marker(1));
  assert.equal(timers.length, 0);
  release({ epoch: 'e1' }); await settle();
  assert.equal(timers.length, 1);
  timers.shift()!(); await settle();
  assert.deepEqual(calls, ['setLayer', 'updateMarkers']);
});
test('a burst over the call limit goes in pieces of 1000', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => []); await fire(); calls.length = 0;
  for (let i = 1; i <= 1500; i++) w.put(marker(i));
  await fire(); await fire();
  assert.deepEqual(calls.map(c => c.params.markers.length), [1000, 500]);
});

const fat = (n: number): MapMarker => ({ ...marker(n), text: 'x'.repeat(190), tags: ['a'.repeat(24), 'b'.repeat(24), 'c'.repeat(24)] });
test('a whole layer over the byte cap goes as a first setLayer and updates, nothing over 200 kB, nothing lost', async () => {
  const { w, calls, fire, timers } = rig();
  const all = Array.from({ length: 900 }, (_, i) => fat(i + 1));
  w.setAll(() => all); await fire();
  for (let i = 0; i < 6 && timers.length > 0; i++) await fire();
  assert.equal(calls[0].method, 'setLayer');
  assert.ok(calls.every(c => JSON.stringify(c.params).length <= 200_500), 'every call is under the cap');
  assert.equal(calls.reduce((n, c) => n + (c.params.markers?.length ?? 0), 0), 900);
  assert.ok(calls.slice(1).every(c => c.method === 'updateMarkers'));
});
test('a burst of fat puts is cut by size, not only by count', async () => {
  const { w, calls, fire, timers } = rig();
  w.setAll(() => []); await fire(); calls.length = 0;
  for (let i = 1; i <= 900; i++) w.put(fat(i));
  await fire();
  for (let i = 0; i < 6 && timers.length > 0; i++) await fire();
  assert.ok(calls.length >= 2 && calls.every(c => JSON.stringify(c.params).length <= 200_500));
  assert.equal(calls.reduce((n, c) => n + c.params.markers.length, 0), 900);
});

test('a refused update (bad_params) does not swallow the removes of the same batch', async () => {
  const { w, calls, fire } = rig((m) => { if (m === 'updateMarkers') { const e: any = new Error('x'); e.code = 'bad_params'; throw e; } return { epoch: 'e1', layerKnown: true }; });
  w.setAll(() => []);
  await fire();
  w.put(marker(1)); w.remove('s2');
  await fire();
  assert.deepEqual(calls.map(c => c.method).slice(-2), ['updateMarkers', 'removeMarkers']);
  assert.deepEqual(calls[calls.length - 1].params.ids, ['s2']);
});

test('markers cut off a full resend do not overwrite a put or remove made while the call was in flight', async () => {
  const { w, calls, fire, timers } = rig();
  const all = Array.from({ length: 900 }, (_, i) => fat(i + 1));
  w.setAll(() => all);
  const first = fire();
  w.remove('s900'); w.put({ ...fat(899), count: 9 });
  await first;
  for (let i = 0; i < 8 && timers.length > 0; i++) await fire();
  const sent = new Map<string, any>();
  for (const c of calls) for (const m of c.params.markers ?? []) sent.set(m.id, m);
  const removed = calls.filter(c => c.method === 'removeMarkers').flatMap(c => c.params.ids);
  assert.ok(removed.includes('s900'), 'the remove went out');
  assert.equal(sent.get('s899')?.count, 9, 'the newer put won');
});

test('clear() takes the sub-layer off the map with one clearLayer, and drops what was queued', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => [marker(1)]);
  await fire();
  w.put(marker(2));
  w.clear();
  await fire();
  assert.deepEqual(calls.map(c => c.method), ['setLayer', 'clearLayer']);
  assert.equal(calls[1].params.layerId, 'reports');
  w.setAll(() => [marker(3)]);
  await fire();
  assert.equal(calls.at(-1)!.method, 'setLayer');
  assert.equal(calls.at(-1)!.params.markers.length, 1);
});
test('a clearLayer the map refused is sent again, and the map counts as missing meanwhile', async () => {
  let fail = true;
  const { w, calls, fire } = rig(m => { if (m === 'clearLayer' && fail) throw { code: 'unavailable' }; return { epoch: 'e1', layerKnown: true }; });
  w.clear();
  await fire();
  assert.equal(w.state(), 'missing');
  fail = false;
  await fire();
  assert.deepEqual(calls.map(c => c.method), ['clearLayer', 'clearLayer']);
  assert.equal(w.state(), 'ok');
});

test('a clear() while setLayer is in flight does not let the overflow come back after it', async () => {
  const calls: string[] = [];
  const timers: (() => void)[] = [];
  let release: (v: unknown) => void = () => undefined;
  const w = new MapWriter({
    call: (m) => { calls.push(m); return m === 'setLayer' ? new Promise(r => { release = r; }) : Promise.resolve({ epoch: 'e1', layerKnown: true }); },
    schedule: fn => timers.push(fn), flushMs: 500,
  });
  const all = Array.from({ length: 900 }, (_, i) => ({ ...marker(i + 1), text: 'x'.repeat(190), tags: ['a'.repeat(24), 'b'.repeat(24), 'c'.repeat(24)] }));
  w.setAll(() => all);
  timers.shift()!(); await settle();
  w.clear();
  release({ epoch: 'e1' }); await settle();
  for (let i = 0; i < 6 && timers.length > 0; i++) { timers.shift()!(); await settle(); }
  assert.deepEqual(calls, ['setLayer', 'clearLayer'], 'no updateMarkers with the overflow after the clear');
});

test('ping() asks the map once with an empty update: an answer keeps it ok, a failure makes it missing and tells the page; check() asks again while missing', async () => {
  let fail = true; let told = 0;
  const calls: { method: string; params: any }[] = []; const timers: { fn: () => void; ms: number }[] = [];
  const w = new MapWriter({
    call: async (method, params) => { calls.push({ method, params }); if (fail) throw { code: 'unavailable' }; return { epoch: 'e1', layerKnown: false }; },
    schedule: (fn, ms) => timers.push({ fn, ms }), flushMs: 500, layer: 'camps', changed: () => { told++; },
  });
  w.ping();
  timers.shift()!.fn(); await settle();
  assert.deepEqual(calls.map(c => [c.method, c.params.layerId, c.params.markers.length]), [['updateMarkers', 'camps', 0]]);
  assert.equal(w.state(), 'missing');
  assert.equal(told, 1);
  assert.equal(timers.length, 0, 'nothing to resend: no retry loop');
  fail = false;
  w.check();
  timers.shift()!.fn(); await settle();
  assert.equal(w.state(), 'ok');
  assert.equal(told, 2);
  assert.equal(timers.length, 0, 'a layerKnown: false answer with no layer to send does not loop');
});

test('a changed callback that throws neither marks a working map missing nor stops the writer', async () => {
  let fail = true; let told = 0;
  const calls: string[] = []; const timers: { fn: () => void; ms: number }[] = [];
  const w = new MapWriter({
    call: async method => { calls.push(method); if (fail) throw { code: 'unavailable' }; return { epoch: 'e1', layerKnown: true }; },
    schedule: (fn, ms) => timers.push({ fn, ms }), flushMs: 500, changed: () => { told++; throw new Error('refresh failed'); },
  });
  w.ping();
  timers.shift()!.fn(); await settle();
  assert.equal(w.state(), 'missing');
  assert.equal(told, 1, 'a second throw does not escape flush');
  fail = false;
  w.check();
  assert.equal(timers.length, 1, 'busy was released: the writer arms again');
  timers.shift()!.fn(); await settle();
  assert.equal(w.state(), 'ok', 'the map answered: a throwing callback does not make it missing again');
  assert.equal(told, 2);
  w.put(marker(1));
  timers.shift()!.fn(); await settle();
  assert.equal(calls.at(-1), 'updateMarkers', 'the writer keeps working');
});

test('setAll with routes sends them in the setLayer; clear() forgets them', async () => {
  const { w, calls, fire } = rig();
  const route = { id: 'danger', type: 'gate' as const, legs: [1, 2], expiresAt: 5 };
  w.setAll(() => [marker(1)], () => [route]);
  await fire();
  assert.deepEqual(calls[0].params.routes, [route]);
  w.clear(); await fire();
  w.setAll(() => [marker(1)]);
  await fire();
  assert.equal(calls.at(-1)!.method, 'setLayer');
  assert.equal('routes' in calls.at(-1)!.params, false);
});

test('check() asks the Map for a layer that holds only routes, so a restarted Map gets it again', async () => {
  const { w, calls, fire } = rig(m => (m === 'setLayer' ? { epoch: 'e1' } : { epoch: calls.length > 2 ? 'e2' : 'e1', layerKnown: true }));
  w.setAll(() => [], () => [{ id: 'danger', type: 'gate', legs: [1, 2] }]);
  await fire();
  assert.equal(calls.length, 1);
  w.check();
  await fire();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'updateMarkers');
});
test('check() on an empty layer with no routes asks nothing', async () => {
  const { w, calls, timers, fire } = rig();
  w.setAll(() => [], () => []);
  await fire();
  w.check();
  assert.equal(timers.length, 0);
  assert.equal(calls.length, 1);
});

const AREAS = { legend: 'Roam targets: NPC kills, last ESI hour', scale: 'heat' as const, items: [{ id: 'n3', scope: 'system' as const, ids: [1], value: 3 }] };
test('areas go with the whole layer', async () => {
  const { w, calls, fire } = rig(() => ({ epoch: 'e1', ignored: { areas: 0, jumpRoutes: 0 } }));
  w.setAll(() => [], undefined, () => AREAS);
  await fire();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params.areas, AREAS);
  assert.deepEqual(calls[0].params.markers, []);
});
test('no areas fallback: a Map that answers ignored.areas > 0 is not sent the layer again as markers, and the writer has no stand-in state', async () => {
  const { w, calls, fire } = rig(() => ({ epoch: 'e1', ignored: { areas: 1, jumpRoutes: 0 } }));
  w.setAll(() => [], undefined, () => AREAS);
  await fire(); await fire();
  assert.equal(calls.length, 1, 'one setLayer, no second call without areas');
  assert.ok('areas' in calls[0].params);
  for (const gone of ['areasIgnored', 'limited']) assert.equal(gone in w, false, `${gone} is gone`);
});
test('no areas fallback: a Map that refuses areas (bad_params) is not sent the layer again without them', async () => {
  const { w, calls, fire } = rig(m => { if (m === 'setLayer') throw { code: 'bad_params' }; return { epoch: 'e1' }; });
  w.setAll(() => [marker(1)], undefined, () => AREAS);
  await fire(); await fire();
  assert.equal(calls.filter(c => c.method === 'setLayer').length, 1, 'dropped, never resent');
  assert.ok(calls.every(c => 'areas' in c.params || c.method !== 'setLayer'));
});
test('check() asks for a layer that holds only areas', async () => {
  const { w, calls, fire } = rig();
  w.setAll(() => [], undefined, () => AREAS);
  await fire();
  w.check();
  await fire();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'updateMarkers');
});

for (const [name, finish] of [
  ['answers ignored.areas 1', (res: (v: unknown) => void, _rej: (e: unknown) => void) => res({ epoch: 'e1', ignored: { areas: 1, jumpRoutes: 0 } })],
  ['throws bad_params', (_res: (v: unknown) => void, rej: (e: unknown) => void) => rej({ code: 'bad_params' })],
] as const) {
  test(`a clear() while a setLayer with areas is in flight and the Map ${name}: no timer stays armed`, async () => {
    const calls: string[] = [];
    const timers: (() => void)[] = [];
    let res: (v: unknown) => void = () => undefined, rej: (e: unknown) => void = () => undefined;
    const w = new MapWriter({
      call: (m) => { calls.push(m); return m === 'setLayer' ? new Promise((a, b) => { res = a; rej = b; }) : Promise.resolve({ epoch: 'e1', layerKnown: true }); },
      schedule: fn => timers.push(fn), flushMs: 500,
    });
    w.setAll(() => [], undefined, () => AREAS);
    timers.shift()!(); await settle();
    w.clear();
    finish(res, rej); await settle();
    for (let i = 0; i < 4 && timers.length > 0; i++) { timers.shift()!(); await settle(); }
    assert.deepEqual(calls, ['setLayer', 'clearLayer']);
    assert.equal(timers.length, 0, 'nothing re-arms after the clear call');
  });
}

test('setLabel changes the label of the next whole-layer send', async () => {
  const { w, calls, fire } = rig();
  w.setLabel('Gate camps'); w.setAll(() => []); await fire();
  w.setLabel('Gate camps (off)'); w.setAll(() => []); await fire();
  assert.deepEqual(calls.map(c => [c.method, c.params.label, c.params.markers.length]), [['setLayer', 'Gate camps', 0], ['setLayer', 'Gate camps (off)', 0]]);
});
