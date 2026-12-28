import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocationTracker, type Reference } from '../src/logic/location.js';
import { bundled } from './bundled.js';

const u = bundled();
const JITA = u.byName.get('jita')!, PERIMETER = u.byName.get('perimeter')!;

/** A fake ESI and a fake clock: `online` and `where` per character id, every call counted. */
function rig(ids: number[] = [90000001]) {
  const c = {
    t: 1_000_000, calls: [] as { id: number; path: string; at: number }[], online: new Map<number, boolean>(ids.map(i => [i, true])),
    where: new Map<number, number>(ids.map(i => [i, u.ids[JITA]])), fail: null as null | { code?: string; message?: string }, status: 200,
    moved: [] as Reference[][],
  };
  const tracker = new LocationTracker({
    u, now: () => c.t, onChange: m => c.moved.push(m),
    characters: async () => ids.map(id => ({ id, name: `Character ${id}` })),
    esiGet: async (id, path) => {
      c.calls.push({ id, path, at: c.t });
      if (c.fail) throw c.fail;
      if (c.status !== 200) return { status: c.status, body: null };
      if (path.endsWith('/online')) return { status: 200, body: { online: c.online.get(id) } };
      return { status: 200, body: { solar_system_id: c.where.get(id) } };
    },
  });
  const run = async (seconds: number): Promise<void> => { for (let s = 0; s < seconds; s++) { await tracker.poll(); c.t += 1000; } };
  return { c, tracker, run };
}
const count = (r: ReturnType<typeof rig>, part: string): number => r.c.calls.filter(x => x.path.endsWith(part)).length;

test('characters() lists the online characters with their ids, and no home', async () => {
  const r = rig([90000001, 90000002]);
  r.c.online.set(90000002, false);
  await r.run(3);
  assert.deepEqual(r.tracker.characters(), [{ id: 90000001, label: 'Character 90000001', system: JITA }]);
});

test('paths are the broker\'s', async () => {
  const r = rig();
  await r.run(1);
  assert.deepEqual(r.c.calls.map(x => x.path), ['/characters/90000001/online', '/characters/90000001/location']);
});
test('online every 60 s, location every 10 s while online', async () => {
  const r = rig();
  await r.run(120);
  assert.equal(count(r, '/online'), 2);
  assert.equal(count(r, '/location'), 12);
});
test('no location call for an offline character', async () => {
  const r = rig();
  r.c.online.set(90000001, false);
  await r.run(30);
  assert.equal(count(r, '/location'), 0);
  assert.deepEqual(r.tracker.references(), []);
  assert.deepEqual(r.tracker.problems(), [{ label: 'Character 90000001', reason: 'offline' }]);
});
test('16 characters cost at most 1.6 location calls a second', async () => {
  const r = rig(Array.from({ length: 16 }, (_, i) => 90000001 + i));
  await r.run(120);
  assert.ok(count(r, '/location') <= 1.6 * 120, String(count(r, '/location')));
  const perSecond = new Map<number, number>();
  for (const x of r.c.calls) if (x.path.endsWith('/location')) perSecond.set(x.at, (perSecond.get(x.at) ?? 0) + 1);
  assert.ok(Math.max(...perSecond.values()) <= 2, 'never a burst of all of them');
  assert.equal(r.tracker.references().length, 16);
});
test('onChange fires on logging in and on a move, listing that reference', async () => {
  const r = rig();
  await r.run(1);
  assert.deepEqual(r.c.moved, [[{ label: 'Character 90000001', system: JITA, kind: 'character' }]]);
  r.c.moved.length = 0;
  await r.run(11);
  assert.deepEqual(r.c.moved, [], 'nothing moved');
  r.c.where.set(90000001, u.ids[PERIMETER]);
  await r.run(11);
  assert.deepEqual(r.c.moved, [[{ label: 'Character 90000001', system: PERIMETER, kind: 'character' }]]);
});
test('a character going offline leaves references() at once', async () => {
  const r = rig();
  await r.run(1);
  assert.equal(r.tracker.references().length, 1);
  r.c.online.set(90000001, false);
  await r.run(61);
  assert.deepEqual(r.tracker.references(), []);
  assert.equal(r.tracker.problems()[0]?.reason, 'offline');
  r.c.online.set(90000001, true);
  r.c.moved.length = 0;
  await r.run(61);
  assert.equal(r.c.moved.length, 1, 'logging in again fires');
  assert.deepEqual(r.tracker.problems(), []);
});
test('a token the user has to renew removes the reference at once and says reauth', async () => {
  const r = rig();
  await r.run(1);
  r.c.fail = { code: 'unavailable', message: 're-authorization needed' };
  await r.run(11);
  assert.deepEqual(r.tracker.references(), []);
  assert.deepEqual(r.tracker.problems(), [{ label: 'Character 90000001', reason: 'reauth' }]);
});
test('a missing scope says reauth too', async () => {
  const r = rig();
  r.c.fail = { code: 'not_permitted', message: 'scope' };
  await r.run(1);
  assert.equal(r.tracker.problems()[0]?.reason, 'reauth');
});
test('failing for 60 s removes the reference and says stale; less than that keeps it', async () => {
  const r = rig();
  await r.run(1);
  r.c.fail = { code: 'unavailable', message: 'service unavailable' };
  await r.run(50);
  assert.equal(r.tracker.references().length, 1, 'a short outage keeps the last place');
  await r.run(15);
  assert.deepEqual(r.tracker.references(), []);
  assert.equal(r.tracker.problems()[0]?.reason, 'stale');
  r.c.fail = null;
  await r.run(70);
  assert.equal(r.tracker.references().length, 1, 'back when ESI answers');
  assert.deepEqual(r.tracker.problems(), []);
});
test('a status other than 200 counts as a failure', async () => {
  const r = rig();
  await r.run(1);
  r.c.status = 502;
  await r.run(70);
  assert.deepEqual(r.tracker.references(), []);
  assert.equal(r.tracker.problems()[0]?.reason, 'stale');
});
test('a system outside the pack leaves references(), says unknown-system and throws nothing', async () => {
  const r = rig();
  await r.run(1);
  r.c.where.set(90000001, 31000999);
  await r.run(11);
  assert.deepEqual(r.tracker.references(), []);
  assert.deepEqual(r.tracker.problems(), [{ label: 'Character 90000001', reason: 'unknown-system' }]);
});
test('a body that is not what ESI promises changes nothing and throws nothing', async () => {
  const r = rig();
  await r.run(1);
  r.c.where.set(90000001, 'x' as unknown as number);
  await r.run(70);
  assert.equal(r.tracker.problems()[0]?.reason, 'stale');
});
test('a character that left the grant leaves references()', async () => {
  let list = [{ id: 90000001, name: 'Character 90000001' }];
  let t = 0;
  const tracker = new LocationTracker({
    u, now: () => t, onChange: () => undefined, characters: async () => list,
    esiGet: async (_id, path) => ({ status: 200, body: path.endsWith('/online') ? { online: true } : { solar_system_id: u.ids[JITA] } }),
  });
  await tracker.poll();
  assert.equal(tracker.references().length, 1);
  list = [];
  t += 61_000;
  await tracker.poll();
  assert.deepEqual(tracker.references(), []);
  assert.deepEqual(tracker.problems(), []);
});
test('characters() failing keeps what is known', async () => {
  let fail = false;
  let t = 0;
  const tracker = new LocationTracker({
    u, now: () => t, onChange: () => undefined, characters: async () => { if (fail) throw new Error('x'); return [{ id: 90000001, name: 'Character 90000001' }]; },
    esiGet: async (_id, path) => ({ status: 200, body: path.endsWith('/online') ? { online: true } : { solar_system_id: u.ids[JITA] } }),
  });
  await tracker.poll();
  fail = true;
  t += 61_000;
  await tracker.poll();
  assert.equal(tracker.references().length, 1);
});
test('a poll that overlaps the running one does no work of its own', async () => {
  let open = (): void => undefined;
  let calls = 0;
  const tracker = new LocationTracker({
    u, now: () => 0, onChange: () => undefined, characters: async () => [{ id: 90000001, name: 'Character 90000001' }],
    esiGet: async () => { calls++; await new Promise<void>(r => { open = r; }); return { status: 200, body: { online: false } }; },
  });
  const a = tracker.poll();
  await new Promise(r => setImmediate(r));
  await tracker.poll();
  assert.equal(calls, 1);
  open();
  await a;
});
test('setHomes takes names in any case, reports the rest and fires nothing', () => {
  const r = rig();
  assert.deepEqual(r.tracker.setHomes('Jita\nnotasystem\n1dq1-a'), { unknown: ['notasystem'] });
  assert.deepEqual(r.tracker.references().map(x => [x.label, x.kind]), [['Jita', 'home'], ['1DQ1-A', 'home']]);
  assert.equal(r.c.moved.length, 0);
});
test('setHomes drops empty lines and doubles, and replaces the old list', () => {
  const r = rig();
  r.tracker.setHomes('  Jita  \r\n\r\nJITA\n');
  assert.equal(r.tracker.references().length, 1);
  assert.deepEqual(r.tracker.setHomes(''), { unknown: [] });
  assert.deepEqual(r.tracker.references(), []);
});
test('references() lists characters before homes', async () => {
  const r = rig();
  r.tracker.setHomes('1DQ1-A');
  await r.run(1);
  assert.deepEqual(r.tracker.references().map(x => x.kind), ['character', 'home']);
});
