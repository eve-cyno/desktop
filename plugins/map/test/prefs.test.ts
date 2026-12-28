import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIDDEN_MAX, PREFS_KEY, Prefs, defaultPrefs, mergeLate, parsePrefs } from '../src/app/prefs.js';
import { LIMITS } from '../src/logic/limits.js';
import { clock } from './clock.js';

test('parsePrefs fills defaults for missing or malformed fields and drops unknown keys', () => {
  const d = defaultPrefs();
  for (const bad of [null, undefined, 5, 'x', [], {}, { v: 2 }]) assert.deepEqual(parsePrefs(bad), d);
  const p = parsePrefs({ v: 1, view: 'sideways', regionId: -4, distance: { center: 'x', jumps: 99, extra: 1 }, hidden: 'no', kinds: ['hostile', 'bogus'], tags: [3, 'Fleet', ''],
    route: { from: 30000142, to: 1.5, mode: 'weird', avoid: [30000144, 'a', 30000144], more: true }, extra: 'drop' });
  assert.deepEqual(p, { ...d, kinds: ['hostile'], tags: ['Fleet'], route: { from: 30000142, to: null, mode: 'fastest', avoid: [30000144], useJb: true, throughZarzakh: false } });
  assert.ok(!('extra' in p) && !('extra' in p.distance) && !('more' in p.route));
  // A good record is kept as it is.
  const good = { v: 1, view: 'distance', regionId: 10000002, distance: { center: 30000142, jumps: 3 }, regionsMode: 'graph', hidden: ['["a.b","x"]'], kinds: ['report', 'ping'], tags: ['No visual'],
    route: { from: 30000142, to: 30002187, mode: 'safest', avoid: [30000144], useJb: false, throughZarzakh: true }, follow: { characterId: 90000101, mode: 'active' }, send: { characterIds: [90000101, 90000102], every: true } };
  assert.deepEqual(parsePrefs(good), good);
  // A region view without a region is New Eden.
  assert.equal(parsePrefs({ v: 1, view: 'region' }).view, 'universe');
});

test('parsePrefs caps hidden at 256 and avoid at the limit', () => {
  const hidden = Array.from({ length: 300 }, (_, i) => `k${i}`), avoid = Array.from({ length: 400 }, (_, i) => 30000000 + i);
  const p = parsePrefs({ v: 1, hidden, route: { avoid } });
  assert.equal(p.hidden.length, 256); assert.equal(p.hidden[255], 'k299'); assert.equal(p.hidden[0], 'k44');   // the newest 256, as in the panel
  assert.equal(p.route.avoid.length, LIMITS.avoid);
});

test('save is debounced to one write per 500 ms', async () => {
  const writes: unknown[] = []; const cl = clock();
  const storage = { get: async () => null, set: async (a: { key: string; value: unknown }) => { writes.push(a); return true as const; } };
  const p = new Prefs(storage, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  const a = defaultPrefs();
  await p.load();
  p.save(a); cl.advance(300); p.save({ ...a, view: 'regions' }); cl.advance(300); p.save({ ...a, view: 'distance' });
  cl.advance(499); await Promise.resolve();
  assert.equal(writes.length, 0);
  cl.advance(1); await p.flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], { key: PREFS_KEY, value: { ...a, view: 'distance' } });
  // Nothing pending: flush writes nothing.
  await p.flush(); assert.equal(writes.length, 1);
  p.save(a); cl.advance(500); await p.flush();
  assert.equal(writes.length, 2);
});

test('load gives the defaults when storage fails or holds rubbish, and flush writes at once', async () => {
  const bad = { get: async () => { throw { code: 'unavailable' }; }, set: async () => true as const };
  assert.deepEqual(await new Prefs(bad).load(), defaultPrefs());
  const writes: unknown[] = []; const cl = clock();
  const p = new Prefs({ get: async () => ({ v: 1, view: 'regions' }), set: async a => { writes.push(a); return true as const; } }, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  assert.equal((await p.load()).view, 'regions');
  p.save(defaultPrefs()); await p.flush();
  assert.equal(writes.length, 1); assert.equal(cl.pending(), 0);
});

test('a slow load: nothing is written before it ends, and the stored hidden layers survive', async () => {
  const stored = { v: 1, hidden: ['["a.b","x"]'], kinds: ['hostile'] };
  const writes: unknown[] = []; let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const cl = clock();
  const p = new Prefs({ get: async () => { await gate; return stored; }, set: async a => { writes.push(a); return true as const; } }, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  const loading = p.load();
  p.save(defaultPrefs()); cl.advance(600); await p.flush();   // the page's first report, made on defaults
  assert.equal(writes.length, 0); assert.equal(p.loaded, false);
  release();
  const late = await loading;
  assert.deepEqual(late.hidden, stored.hidden); assert.equal(p.loaded, true);
  p.save({ ...late, view: 'regions' }); await p.flush();
  assert.equal(writes.length, 1);
  assert.deepEqual((writes[0] as { value: { hidden: string[] } }).value.hidden, stored.hidden);
});

test('saveNow writes at once and leaves no timer behind (a quit inside the 500 ms delay must not lose it)', async () => {
  const writes: unknown[] = []; const cl = clock();
  const storage = { get: async () => null, set: async (a: { key: string; value: unknown }) => { writes.push(a); return true as const; } };
  const p = new Prefs(storage, (fn, ms) => { const id = cl.set(fn, ms); return () => cl.clear(id); });
  await p.load();
  p.saveNow({ ...defaultPrefs(), hidden: ['k'] });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(writes.length, 1, 'written without the 500 ms wait');
  assert.deepEqual((writes[0] as { value: { hidden: string[] } }).value.hidden, ['k']);
  assert.equal(cl.pending(), 0, 'the debounce timer is cancelled');
  const q = new Prefs({ get: async () => null, set: async () => true as const }, (fn, ms) => { cl.set(fn, ms); return () => undefined; });
  q.saveNow(defaultPrefs());   // before load: dropped like save(), no write
  assert.equal(writes.length, 1);
});

test('route.useJb defaults to true: for the defaults, for prefs stored before the switch existed, and for a value that is not a boolean', () => {
  assert.equal(defaultPrefs().route.useJb, true);
  assert.equal(parsePrefs({ v: 1, route: { from: 30000142, to: 30002187, mode: 'safest', avoid: [] } }).route.useJb, true, 'an old stored record');
  assert.equal(parsePrefs({ v: 1, route: { useJb: 'no' } }).route.useJb, true); assert.equal(parsePrefs({ v: 1, route: { useJb: 0 } }).route.useJb, true);
  assert.equal(parsePrefs({ v: 1, route: { useJb: false } }).route.useJb, false); assert.equal(parsePrefs({ v: 1, route: { useJb: true } }).route.useJb, true);
});

const none = { hidden: false, kinds: false, tags: false };
const f = (hidden: string[], kinds: ('hostile' | 'info')[] | null = null, tags: string[] | null = null) => ({ hidden, kinds, tags });

test('PREFS-late-keeps-hide: a layer hidden before the load stays hidden next to the stored ones', () => {
  const m = mergeLate(f(['L']), f(['A', 'B']), { ...none, hidden: true });
  assert.deepEqual(m.hidden, ['A', 'B', 'L']);
});
test('PREFS-late-keeps-kind-touch: a touched kind filter survives, an untouched tag filter takes the stored value', () => {
  const m = mergeLate(f([], ['hostile'], null), f([], ['info'], ['red']), { ...none, kinds: true });
  assert.deepEqual(m.kinds, ['hostile']); assert.deepEqual(m.tags, ['red']);
});
test('PREFS-late-untouched: nothing touched gives the stored state', () => {
  const late = f(['A'], ['info'], ['red']);
  assert.deepEqual(mergeLate(f(['Z'], ['hostile'], ['x']), late, none), late);
});
test('PREFS-late-cap: the union is capped at 256, the newest kept', () => {
  const late = f(Array.from({ length: HIDDEN_MAX }, (_, i) => `s${i}`));
  const m = mergeLate(f(['mine']), late, { ...none, hidden: true });
  assert.equal(m.hidden.length, HIDDEN_MAX); assert.equal(m.hidden[HIDDEN_MAX - 1], 'mine'); assert.equal(m.hidden.includes('s0'), false);
});

test('PREFS-follow: the followed character key survives, anything wrong falls back to none / char', () => {
  const d = defaultPrefs();
  assert.deepEqual(d.follow, { characterId: null, mode: 'char' });
  assert.deepEqual(parsePrefs({ ...d, follow: { characterId: 90000101, mode: 'active' } }).follow, { characterId: 90000101, mode: 'active' });
  for (const bad of [{ characterId: '9', mode: 'x' }, { characterId: -1 }, { characterId: 1.5 }, { characterId: 2 ** 60 }, null, 'x', []]) {
    assert.deepEqual(parsePrefs({ ...d, follow: bad }).follow, { characterId: null, mode: 'char' }, JSON.stringify(bad));
  }
  assert.deepEqual(parsePrefs({ v: 1 }).follow, { characterId: null, mode: 'char' });
});

test('PREFS-regions-mode: the Regions tab opens on the list by default; graph survives a round trip, anything else is the list', () => {
  const d = defaultPrefs();
  assert.equal(d.regionsMode, 'list');
  assert.equal(parsePrefs(JSON.parse(JSON.stringify({ ...d, regionsMode: 'graph' }))).regionsMode, 'graph');
  for (const bad of ['Graph', 'map', '', 1, null, ['graph'], { graph: true }]) assert.equal(parsePrefs({ ...d, regionsMode: bad }).regionsMode, 'list', JSON.stringify(bad));
  assert.equal(parsePrefs({ v: 1 }).regionsMode, 'list', 'a record from before the switch');
});

test('PREFS-send: the targets and the every-jump switch survive, anything wrong falls back', () => {
  const d = defaultPrefs();
  assert.deepEqual(d.send, { characterIds: [], every: false });
  assert.deepEqual(parsePrefs({ ...d, send: { characterIds: [90000101, 90000101, 5], every: true } }).send, { characterIds: [90000101, 5], every: true });
  for (const bad of [null, 'x', [], { characterIds: 'a', every: 'yes' }, { characterIds: [0, -1, 1.5, '3', null], every: 1 }]) {
    assert.deepEqual(parsePrefs({ ...d, send: bad }).send, { characterIds: [], every: false }, JSON.stringify(bad));
  }
  assert.equal(parsePrefs({ ...d, send: { characterIds: Array.from({ length: 30 }, (_, i) => i + 1) } }).send.characterIds.length, 20, 'at most 20 targets');
  assert.deepEqual(parsePrefs({ v: 1 }).send, { characterIds: [], every: false });
});

test('Zarzakh transit is off by default and only the boolean true turns it on', () => {
  assert.equal(defaultPrefs().route.throughZarzakh, false);
  for (const bad of [undefined, 1, 'true', {}]) assert.equal(parsePrefs({ v: 1, route: { throughZarzakh: bad } }).route.throughZarzakh, false);
  assert.equal(parsePrefs({ v: 1, route: { throughZarzakh: true } }).route.throughZarzakh, true);
});
