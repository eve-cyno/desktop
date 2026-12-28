import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { fakeHost } from './fakes/host.js';
import { makeDom, one, all, maybe, elements, classesOf, byClass, type FakeNode } from './fakes/dom.js';

test('fakeHost wires every port over one shared virtual clock', async () => {
  const h = fakeHost({ start: 5000, timeZone: 'Europe/Warsaw' });
  assert.equal(h.clock.now(), 5000);
  assert.equal(h.clock.timeZone, 'Europe/Warsaw');
  assert.deepEqual(await h.characters.list(), []);
  assert.deepEqual(await h.settings.get(), {});
  assert.equal((await h.data.getPack({ id: 'sde.types' })).id, 'sde.types');
  const r = await h.db.migrate({ version: 1, statements: ['CREATE TABLE t (o INTEGER NOT NULL, v TEXT, PRIMARY KEY (o)) STRICT'], owned: [{ table: 't', column: 'o' }] });
  assert.deepEqual(r, { ran: true, from: 0, to: 1 });
  h.esi.account(1, { scopes: ['esi-assets.read_assets.v1'], assets: [] });
  // ESI latency runs on the virtual clock: the call settles only when the test advances it.
  const p = h.esi.get({ characterId: 1, path: '/characters/1/assets', query: { page: 1 } });
  await h.clock.advance(200);
  assert.equal((await p).status, 200);
  assert.equal(h.clock.now(), 5200);
});

test('fakeHost options reach the fakes and the db reads the virtual clock', async () => {
  const h = fakeHost({ characters: [{ id: 7, name: 'A' }], settings: { timeBasis: 'utc' }, esi: { pageSize: 2 }, db: { quotaBytes: 2 ** 20 } });
  assert.deepEqual(await h.characters.list(), [{ id: 7, name: 'A' }]);
  assert.deepEqual(await h.settings.get(), { timeBasis: 'utc' });
  assert.equal((await h.db.usage()).quotaBytes, 2 ** 20);
});

test('rand is seeded: equal seeds give equal streams, different seeds differ, values in [0,1)', () => {
  const a = fakeHost({ seed: 3 }).rand, b = fakeHost({ seed: 3 }).rand, c = fakeHost({ seed: 4 }).rand;
  const sa = Array.from({ length: 20 }, () => a()), sb = Array.from({ length: 20 }, () => b()), sc = Array.from({ length: 20 }, () => c());
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, sc);
  for (const x of sa) assert.ok(x >= 0 && x < 1);
});

test('defaults: seed 1, start 0, no time zone', () => {
  const h = fakeHost();
  assert.equal(h.clock.now(), 0);
  assert.equal(h.clock.timeZone, undefined);
  assert.equal(fakeHost().rand(), h.rand());
});

test('dom: build, query by data-t and class, focus, events, no innerHTML', () => {
  const { doc, root } = makeDom();
  const a = doc.createElement('button'); a.setAttribute('data-t', 'go'); a.setAttribute('class', 'as-btn as-primary');
  const b = doc.createElement('span'); b.textContent = 'hi';
  root.appendChild(a); root.appendChild(b);
  let n = 0; a.addEventListener('click', () => { n++; });
  one(root, 'go').click();
  assert.equal(n, 1);
  assert.equal(all(root, 'go').length, 1);
  assert.equal(maybe(root, 'nope'), null);
  assert.equal(elements(root).length, 2);
  assert.deepEqual(classesOf(a), ['as-btn', 'as-primary']);
  assert.deepEqual(byClass(root, 'as-primary'), [a]);
  a.focus();
  assert.equal(doc.activeElement, a);
  assert.equal(root.textContent, 'hi');
  assert.throws(() => { b.innerHTML = '<i/>'; }, /innerHTML/);
});

function tree(depth: number, width: number): { root: FakeNode; count: number } {
  const { doc, root } = makeDom();
  let count = 1;
  const grow = (n: FakeNode, d: number): void => {
    if (d === 0) return;
    for (let i = 0; i < width; i++) { const c = doc.createElement('div'); c.setAttribute('class', `as-row as-r${i}`); n.appendChild(c); count++; grow(c, d - 1); }
  };
  grow(root, depth);
  return { root, count };
}

test('cyclic nodes: JSON and inspect are small and acyclic, however big the tree', () => {
  const { root, count } = tree(5, 4);
  assert.ok(count > 1000);
  const kid = root.firstChild as FakeNode;
  assert.ok(JSON.stringify(kid).length < 500);
  assert.ok(inspect(kid, { depth: 1000, customInspect: false }).length < 2000);
  assert.ok(inspect(kid, { depth: 1000 }).length < 200);
  assert.ok(JSON.stringify(root).length < 500);
});

test('a failing deepEqual and equal on two nodes of a big tree stays small', () => {
  const x = tree(5, 4), y = tree(5, 4);
  y.root.setAttribute('class', 'different');
  // The two assertions that must throw really do, with a small message.
  for (const fn of [assert.deepEqual, assert.equal]) {
    assert.throws(() => fn(x.root, y.root), (e: Error) => e.message.length < 5000 && inspect(e, { depth: 1000 }).length < 20000);
  }
});

test('fakeHost wires the files and services fakes (T2.2), options reach them', async () => {
  const h = fakeHost({ files: { capBytes: 10 }, services: {} });
  h.files.gesture();
  assert.equal(await h.files.beginSave({ suggestedName: 'a.csv' }), true);
  await assert.rejects(h.files.writeChunk({ data: new Uint8Array(11) }), { code: 'too_large' });
  assert.equal(h.services.iface, 'assets.owned');
  assert.ok(!h.services.has('status'));
});
