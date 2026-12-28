// The main page's Store against a fake storage (no host).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/app/store.js';
import { defaultProfile } from '../src/logic/profile.js';
import { defaultStatusSettings } from '../src/logic/statussettings.js';
import { K } from '../src/logic/storekeys.js';
import { KEYS } from './fixtures.js';
import { clock } from './clock.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function fake(seed: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const writes: string[] = [];
  const api = {
    get: async ({ key }: { key: string }) => (data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null),
    set: async ({ key, value }: { key: string; value: unknown }) => { writes.push(key); data.set(key, JSON.parse(JSON.stringify(value))); return true as const; },
    keys: async () => [...data.keys()],
    delete: async ({ key }: { key: string }) => { data.delete(key); return true as const; },
  };
  return { data, writes, api };
}

test('first start writes the index, the default profile and the active id', async () => {
  const f = fake();
  const s = new Store(f.api as Any);
  await s.load();
  assert.deepEqual(f.data.get(K.index), { v: 1, ids: ['p1'] });
  assert.deepEqual(f.data.get(K.profile('p1')), defaultProfile('p1', 'Default'));
  assert.equal(f.data.get(K.active), 'p1');
  assert.deepEqual(s.profile(), defaultProfile('p1', 'Default'));
  assert.deepEqual(s.status(), { profile: 'ok', index: 'ok', error: null, write: null });
});

test('a later start reads what is stored and writes nothing', async () => {
  const p = defaultProfile('pa', 'Mine'); p.opacity = 0.5;
  const f = fake({ [K.index]: { v: 1, ids: ['p1', 'pa'] }, [K.active]: 'pa', [K.profile('pa')]: p, [K.profile('p1')]: defaultProfile('p1', 'Default') });
  const s = new Store(f.api as Any);
  await s.load();
  assert.equal(s.profile().opacity, 0.5);
  assert.equal(s.activeId(), 'pa');
  assert.deepEqual(s.profileIds(), ['p1', 'pa']);
  assert.deepEqual(f.writes, []);
});

test('an active id that is not in the index falls back to the first profile', async () => {
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'zz', [K.profile('p1')]: defaultProfile('p1', 'Default') });
  const s = new Store(f.api as Any);
  await s.load();
  assert.equal(s.activeId(), 'p1');
});

test('a stored profile of a newer version is not overwritten, not even by the first-start writes', async () => {
  const newer = { ...defaultProfile('p1', 'Future'), v: 2, extra: 'x' };
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: newer });
  const s = new Store(f.api as Any);
  await s.load();
  assert.equal(s.status().profile, 'newer');
  assert.deepEqual(s.profile(), defaultProfile('p1', 'Default')); // the plugin still runs, on a default
  await assert.rejects(s.setProfile(defaultProfile('p1', 'Mine')), /newer/);
  assert.deepEqual(f.data.get(K.profile('p1')), newer);
  assert.deepEqual(f.writes, []);
  await s.setProfile(defaultProfile('p1', 'Mine'), { replaceNewer: true });
  assert.equal(s.status().profile, 'ok');
  assert.equal((f.data.get(K.profile('p1')) as Any).name, 'Mine');
});

test('an unreadable profile is kept in storage too until the user replaces it', async () => {
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: { v: 1, id: 'p1' } });
  const s = new Store(f.api as Any);
  await s.load();
  assert.equal(s.status().profile, 'invalid');
  assert.deepEqual(f.writes, []);
});

test('a repaired profile (a changed field) is written back', async () => {
  const bad = { ...defaultProfile('p1', 'Default'), opacity: 7 };
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: bad });
  const s = new Store(f.api as Any);
  await s.load();
  assert.equal(s.profile().opacity, 1);
  assert.equal((f.data.get(K.profile('p1')) as Any).opacity, 1);
});

test('an unreadable index freezes profile writes and says so', async () => {
  const f = fake({ [K.index]: { v: 9, ids: ['p1'] }, [K.profile('p1')]: defaultProfile('p1', 'Default') });
  const s = new Store(f.api as Any);
  await s.load();
  assert.equal(s.status().index, 'invalid');
  assert.deepEqual(f.writes, []);
  await assert.rejects(s.setProfile(defaultProfile('p1', 'X')), /index/);
});

test('setProfile validates, stores and tells the listeners; another id is refused', async () => {
  const f = fake();
  const s = new Store(f.api as Any);
  await s.load();
  const seen: string[] = [];
  s.onChange((w) => seen.push(w));
  const p = defaultProfile('p1', 'Renamed'); p.opacity = 0.4;
  await s.setProfile(p);
  assert.equal(s.profile().opacity, 0.4);
  assert.equal((f.data.get(K.profile('p1')) as Any).name, 'Renamed');
  assert.deepEqual(seen, ['profile']);
  await assert.rejects(s.setProfile(defaultProfile('p2', 'Other')), /active/);
  await assert.rejects(s.setProfile({ ...p, v: 2 } as Any), /invalid/);
  assert.equal(s.profile().name, 'Renamed');
});

test('layouts: loaded for the active profile only, sanitised, returned as copies', async () => {
  const r = { x: 10, y: 20, width: 300, height: 200 };
  const f = fake({
    [K.index]: { v: 1, ids: ['p1', 'pa'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Default'),
    [K.layout('p1', 'flat')]: { [KEYS[0]]: r, [KEYS[1]]: { x: 1, y: 2, width: -5, height: 10 }, 'not a key': r, 'login:1': r },
    [K.layout('p1', KEYS[2])]: { [KEYS[3]]: r },
    [K.layout('pa', 'flat')]: { [KEYS[4]]: r },
  });
  const s = new Store(f.api as Any);
  await s.load();
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: r, 'login:1': r });
  assert.deepEqual(s.layout(KEYS[2]), { [KEYS[3]]: r });
  assert.deepEqual(s.layout(KEYS[5]), {});
  s.layout('flat')[KEYS[0]].x = 999;
  assert.equal(s.layout('flat')[KEYS[0]].x, 10);
});

test('place is held in memory at once and written once, 250 ms (here 20) after the last call', async () => {
  const f = fake();
  const s = new Store(f.api as Any, { debounceMs: 20 });
  await s.load();
  f.writes.length = 0;
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 300, height: 200 });
  s.place('flat', KEYS[0], { x: 5, y: 6, width: 300, height: 200 });
  s.place('flat', KEYS[1], { x: 7, y: 8, width: 300, height: 200 });
  assert.deepEqual(s.layout('flat')[KEYS[0]], { x: 5, y: 6, width: 300, height: 200 });
  assert.deepEqual(f.writes, []);
  await sleep(80);
  assert.deepEqual(f.writes, [K.layout('p1', 'flat')]);

});

test('place refuses a bad key or rect, and flush writes what is waiting', async () => {
  const f = fake();
  const s = new Store(f.api as Any, { debounceMs: 10_000 });
  await s.load();
  f.writes.length = 0;
  s.place('flat', 'nope' as Any, { x: 1, y: 2, width: 3, height: 4 });
  s.place('flat', KEYS[0], { x: NaN, y: 2, width: 3, height: 4 });
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 0, height: 4 });
  assert.deepEqual(s.layout('flat'), {});
  s.place(KEYS[3], KEYS[0], { x: 1, y: 2, width: 30, height: 40 });
  await s.flush();
  assert.deepEqual(f.writes, [K.layout('p1', KEYS[3])]);
  await s.flush();
  assert.equal(f.writes.length, 1);
});

test('names are remembered from window lists, cut to 40 characters, and written once', async () => {
  const f = fake();
  const s = new Store(f.api as Any, { debounceMs: 10 });
  await s.load();
  f.writes.length = 0;
  const w = (key: string | null, character?: string, kind: 'client' | 'login' = 'client') => ({ id: 1, kind, key, character, active: false, minimized: false, bounds: { x: 0, y: 0, width: 1, height: 1 } });
  s.noteNames([w(KEYS[0], 'Alpha'), w(KEYS[1], 'x'.repeat(100)), w(KEYS[2]), w(null, 'Login', 'login')] as Any);
  s.noteNames([w(KEYS[0], 'Alpha')] as Any);
  assert.deepEqual(s.names(), { [KEYS[0]]: 'Alpha', [KEYS[1]]: 'x'.repeat(40) });
  await sleep(60);
  assert.deepEqual(f.writes, [K.names]);
  const s2 = new Store(f.api as Any);
  await s2.load();
  assert.equal(s2.names()[KEYS[0]], 'Alpha');
});

const unavailable = (): Error => Object.assign(new Error('locked'), { code: 'unavailable' });
const flushMicro = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('load retries on unavailable with 1, 2, 4, 8 s backoff and then works', async () => {
  const f = fake();
  let fails = 3;
  const get = f.api.get;
  f.api.get = (async (a: Any) => { if (fails > 0) { fails--; throw unavailable(); } return get(a); }) as Any;
  const c = clock();
  const s = new Store(f.api as Any, { timers: c });
  let done = false;
  const p = s.load().then(() => { done = true; });
  await flushMicro();
  c.advance(999); await flushMicro(); assert.equal(done, false);
  c.advance(1); await flushMicro();      // 1 s: second try fails
  c.advance(2000); await flushMicro();   // 2 s: third fails
  c.advance(4000); await flushMicro();   // 4 s: fourth works
  await p;
  assert.equal(done, true);
  assert.deepEqual(s.status(), { profile: 'ok', index: 'ok', error: null, write: null });
  assert.equal(f.data.get(K.active), 'p1');
});

test('load gives up after 8 s of backoff, says so in status() and writes nothing; another error is not retried', async () => {
  const f = fake();
  f.api.get = (async () => { throw unavailable(); }) as Any;
  const c = clock();
  const s = new Store(f.api as Any, { timers: c });
  const p = s.load();
  for (const ms of [1000, 2000, 4000, 8000]) { await flushMicro(); c.advance(ms); }
  await p;
  assert.equal(s.status().error, 'unavailable');
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 3, height: 4 });
  await s.flush();
  assert.deepEqual(f.writes, []);
  const g = fake();
  g.api.get = (async () => { throw Object.assign(new Error('x'), { code: 'bad_params' }); }) as Any;
  const c2 = clock();
  const s2 = new Store(g.api as Any, { timers: c2 });
  await s2.load();
  assert.equal(s2.status().error, 'bad_params');
  assert.equal(c2.pending(), 0);
});

test('a write that fails with unavailable is retried and a newer pending write is not replaced; too_large is not retried and shows in status()', async () => {
  const f = fake();
  const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  const set = f.api.set;
  let fail = 'unavailable';
  f.api.set = (async (a: Any) => { if (fail) throw Object.assign(new Error('x'), { code: fail }); return set(a); }) as Any;
  const seen: string[] = [];
  s.onChange((e) => seen.push(e));
  s.place('flat', KEYS[0], { x: 1, y: 1, width: 300, height: 200 });
  c.advance(250); await flushMicro();
  assert.equal(c.pending(), 1);                     // a retry is waiting
  s.place('flat', KEYS[0], { x: 9, y: 9, width: 300, height: 200 }); // newer value, new timer
  fail = '';
  c.advance(250); await flushMicro();
  assert.deepEqual((f.data.get(K.layout('p1', 'flat')) as Any)[KEYS[0]], { x: 9, y: 9, width: 300, height: 200 });
  assert.equal(s.status().write, null);
  assert.equal(c.pending(), 0);
  fail = 'too_large';
  s.place('flat', KEYS[1], { x: 1, y: 1, width: 300, height: 200 });
  c.advance(250); await flushMicro();
  assert.equal(c.pending(), 0); // not retried
  assert.equal(s.status().write, 'too_large');
  assert.ok(seen.includes('status'));
});

test('while the profile is newer, layouts and names are kept in memory only', async () => {
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: { ...defaultProfile('p1', 'F'), v: 2 } });
  const s = new Store(f.api as Any, { debounceMs: 5 });
  await s.load();
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 300, height: 200 });
  s.noteNames([{ id: 1, kind: 'client', key: KEYS[0], character: 'A', active: false, minimized: false, bounds: { x: 0, y: 0, width: 1, height: 1 } }] as Any);
  await sleep(30);
  await s.flush();
  assert.equal(f.writes.length, 0);
  assert.deepEqual(s.layout('flat')[KEYS[0]], { x: 1, y: 2, width: 300, height: 200 });
  await s.setProfile(defaultProfile('p1', 'Mine'), { replaceNewer: true });
  await sleep(30);
  assert.ok(f.writes.includes(K.layout('p1', 'flat')) && f.writes.includes(K.names));
});

test('names are cut to the bus limit: 40 code points and 64 UTF-16 units', async () => {
  const f = fake();
  const s = new Store(f.api as Any);
  await s.load();
  s.noteNames([{ id: 1, kind: 'client', key: KEYS[0], character: '\u{1F600}'.repeat(100), active: false, minimized: false, bounds: { x: 0, y: 0, width: 1, height: 1 } }] as Any);
  const n = s.names()[KEYS[0]];
  assert.ok(n.length <= 64 && Array.from(n).length <= 40 && n.length > 0, String(n.length));
});

test('applySizes rewrites width and height of every key in every scope of the profile and keeps the corners', async () => {
  const L = (x: number) => ({ x, y: 7, width: 500, height: 300 });
  const f = fake({
    [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Default'),
    [K.layout('p1', 'flat')]: { [KEYS[0]]: L(1), [KEYS[1]]: L(2), 'login:1': L(3) },
    [K.layout('p1', KEYS[2])]: { [KEYS[0]]: L(4) },
  });
  const s = new Store(f.api as Any, { debounceMs: 5 });
  await s.load();
  const p = defaultProfile('p1', 'Default');
  p.size = { width: 400, height: 225 };
  p.sizes = { [KEYS[1]]: { width: 256, height: 144 }, login: { width: 200, height: 112 } };
  await s.setProfile(p);
  assert.equal(s.applySizes(), true);
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: { x: 1, y: 7, width: 400, height: 225 }, [KEYS[1]]: { x: 2, y: 7, width: 256, height: 144 }, 'login:1': { x: 3, y: 7, width: 200, height: 112 } });
  assert.deepEqual(s.layout(KEYS[2]), { [KEYS[0]]: { x: 4, y: 7, width: 400, height: 225 } });
  assert.equal(s.applySizes(), false); // nothing left to change
  await sleep(40);
  assert.equal((f.data.get(K.layout('p1', 'flat')) as Any)[KEYS[1]].width, 256);
});

test('storage unavailable past the backoff: the stored profile was never read, so setProfile and every other write are refused', async () => {
  const stored = { ...defaultProfile('p1', 'Future'), v: 999 };
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: stored });
  const get = f.api.get;
  let down = true;
  f.api.get = (async (a: Any) => { if (down) throw unavailable(); return get(a); }) as Any;
  f.api.keys = (async () => { if (down) throw unavailable(); return [...f.data.keys()]; }) as Any;
  const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 5 });
  const p = s.load();
  for (const ms of [1000, 2000, 4000, 8000]) { await flushMicro(); c.advance(ms); }
  await p;
  assert.equal(s.status().error, 'unavailable');
  await assert.rejects(s.setProfile(defaultProfile('p1', 'Mine')), /not read/);
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 300, height: 200 });
  await s.flush();
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.data.get(K.profile('p1')), stored);
  // storage is back: reload reads it, finds the NEWER profile
  down = false;
  await s.reload();
  assert.equal(s.status().error, null);
  assert.equal(s.status().profile, 'newer');
  await assert.rejects(s.setProfile(defaultProfile('p1', 'Mine')), /newer/);
  assert.deepEqual(f.data.get(K.profile('p1')), stored);
});

test('reload: success clears the error; a layout placed during the outage is dropped, the stored one wins; held names only add absent keys', async () => {
  const stored = { x: 500, y: 300, width: 300, height: 200 };
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Default'), [K.layout('p1', 'flat')]: { [KEYS[1]]: stored }, [K.names]: { [KEYS[1]]: 'Stored' } });
  const get = f.api.get;
  let down = true;
  f.api.get = (async (a: Any) => { if (down) throw Object.assign(new Error('x'), { code: 'bad_params' }); return get(a); }) as Any;
  const s = new Store(f.api as Any, { debounceMs: 5 });
  await s.load();
  assert.equal(s.status().error, 'bad_params');
  s.place('flat', KEYS[1], { x: 0, y: 0, width: 300, height: 200 }); // a seeded cascade spot for a client whose real spot could not be read
  s.place('flat', KEYS[0], { x: 32, y: 32, width: 300, height: 200 });
  s.noteNames([{ id: 1, kind: 'client', key: KEYS[1], character: 'Held', active: false, minimized: false, bounds: { x: 0, y: 0, width: 1, height: 1 } }, { id: 2, kind: 'client', key: KEYS[0], character: 'New', active: false, minimized: false, bounds: { x: 0, y: 0, width: 1, height: 1 } }] as Any);
  down = false;
  await s.reload();
  assert.equal(s.status().error, null);
  assert.deepEqual(s.layout('flat'), { [KEYS[1]]: stored });
  assert.deepEqual(s.names(), { [KEYS[1]]: 'Stored', [KEYS[0]]: 'New' });
  await sleep(40);
  assert.equal(f.writes.includes(K.layout('p1', 'flat')), false);
  assert.deepEqual(f.data.get(K.layout('p1', 'flat')), { [KEYS[1]]: stored });
  await s.setProfile(defaultProfile('p1', 'Mine'));
});

test('reload on a healthy store changes nothing and reads nothing', async () => {
  const f = fake();
  const s = new Store(f.api as Any, { debounceMs: 5 });
  await s.load();
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 300, height: 200 });
  let gets = 0;
  const get = f.api.get;
  f.api.get = (async (a: Any) => { gets++; throw Object.assign(new Error('x'), { code: 'bad_params' }); void get; }) as Any;
  await s.reload();
  assert.equal(gets, 0);
  assert.equal(s.status().error, null);
  assert.deepEqual(s.layout('flat')[KEYS[0]], { x: 1, y: 2, width: 300, height: 200 });
  await sleep(40);
  assert.deepEqual((f.data.get(K.layout('p1', 'flat')) as Any)[KEYS[0]], { x: 1, y: 2, width: 300, height: 200 });
});

test('a write timer armed before the store froze writes nothing when it fires', async () => {
  const f = fake();
  const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  f.writes.length = 0;
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 300, height: 200 });
  (s as Any).st.error = 'unavailable';
  c.advance(250); await flushMicro();
  assert.equal(f.writes.length, 0);
});

test('held layouts are never written under the profile found in storage (stored active profile p2)', async () => {
  const f = fake({ [K.index]: { v: 1, ids: ['p1', 'p2'] }, [K.active]: 'p2', [K.profile('p2')]: defaultProfile('p2', 'Two'), [K.profile('p1')]: defaultProfile('p1', 'One') });
  const get = f.api.get;
  let down = true;
  f.api.get = (async (a: Any) => { if (down) throw Object.assign(new Error('x'), { code: 'bad_params' }); return get(a); }) as Any;
  const s = new Store(f.api as Any, { debounceMs: 5 });
  await s.load();
  s.place('flat', KEYS[0], { x: 1, y: 2, width: 300, height: 200 });
  down = false;
  await s.reload();
  await sleep(40);
  assert.equal(s.activeId(), 'p2');
  assert.deepEqual([...f.data.keys()].filter((k) => k.startsWith('layout:')), []);
});
test('reload while a load is running is the same run; a failed reload keeps the error', async () => {
  const f = fake();
  let gets = 0;
  const get = f.api.get;
  f.api.get = (async (a: Any) => { gets++; throw Object.assign(new Error('x'), { code: 'bad_params' }); void get; }) as Any;
  const s = new Store(f.api as Any);
  const a = s.load(), b = s.reload(), c = s.reload();
  await Promise.all([a, b, c]);
  assert.equal(gets, 1); // one read, not three
  assert.equal(s.status().error, 'bad_params');
  await s.reload();
  assert.equal(gets, 2);
  assert.equal(s.status().error, 'bad_params');
});

// The host gives a plugin 100 calls a second, and with ten clients its own pages can spend them; `rate_limited` is retried, not taken for a broken storage.
const limited = (): Error => Object.assign(new Error('rate_limited'), { code: 'rate_limited' });

test('rate_limited: a read is asked again shortly, the store is not left read only', async () => {
  const f = fake();
  let fails = 3;
  const get = f.api.get;
  f.api.get = (async (a: Any) => { if (fails > 0) { fails--; throw limited(); } return get(a); }) as Any;
  const c = clock();
  const s = new Store(f.api as Any, { timers: c });
  let done = false;
  const p = s.load().then(() => { done = true; });
  for (let i = 0; i < 6 && !done; i++) { await flushMicro(); c.advance(300); }
  await p;
  assert.deepEqual(s.status(), { profile: 'ok', index: 'ok', error: null, write: null });
});

test('rate_limited: a profile write is asked again and lands', async () => {
  const f = fake();
  const c = clock();
  const s = new Store(f.api as Any, { timers: c });
  await s.load();
  const set = f.api.set;
  let fails = 2;
  f.api.set = (async (a: Any) => { if (fails > 0) { fails--; throw limited(); } return set(a); }) as Any;
  let done = false;
  const p = s.createProfile().then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 8 && !done; i++) { await flushMicro(); c.advance(300); }
  await p;
  assert.equal(s.profileIds().length, 2);
  assert.equal(fails, 0);
});

test('rate_limited: asked again only a few times, then the failure is the caller\'s', async () => {
  const f = fake();
  const c = clock();
  const s = new Store(f.api as Any, { timers: c });
  await s.load();
  let tries = 0;
  f.api.set = (async () => { tries++; throw limited(); }) as Any;
  let err: unknown = null, done = false;
  const p = s.createProfile().then(() => { done = true; }, (e) => { err = e; done = true; });
  for (let i = 0; i < 30 && !done; i++) { await flushMicro(); c.advance(3000); }
  await p;
  assert.ok(err !== null);
  assert.ok(tries >= 2 && tries <= 8, `tries ${tries}`);
});

// A write that waits to be asked again must not land after the layout, the scope or the profile it belongs to was deleted.
function blockedSet(f: ReturnType<typeof fake>, only: 'both' | 'delete' = 'both') {
  const st = { blocked: true, landed: [] as { key: string; value: Any }[] };
  const set = f.api.set, del = f.api.delete;
  f.api.set = (async (a: Any) => { if (only === 'both' && st.blocked && String(a.key).startsWith('layout:')) throw limited(); if (String(a.key).startsWith('layout:')) st.landed.push({ key: a.key, value: JSON.parse(JSON.stringify(a.value)) }); return set(a); }) as Any;
  f.api.delete = (async (a: Any) => { if (st.blocked && String(a.key).startsWith('layout:')) throw limited(); return del(a); }) as Any;
  return st;
}
const settle = async (c: ReturnType<typeof clock>): Promise<void> => { for (let i = 0; i < 12; i++) { await flushMicro(); c.advance(3000); } await flushMicro(); };

test('I1: a retrying layout write is dropped by resetLayout', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  const st = blockedSet(f);
  s.place('flat', KEYS[0], { x: 1, y: 1, width: 300, height: 200 });
  c.advance(250); await flushMicro(); c.advance(200); await flushMicro(); // the write is waiting to be asked again
  const reset = s.resetLayout('flat');
  st.blocked = false;
  await settle(c); await reset;
  assert.equal(f.data.has(K.layout('p1', 'flat')), false);
});

test('I1: a retrying write of a per-character scope is dropped by clearPerActiveLayouts', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  const st = blockedSet(f);
  s.place(KEYS[3], KEYS[0], { x: 1, y: 1, width: 300, height: 200 });
  c.advance(250); await flushMicro(); c.advance(200); await flushMicro();
  assert.equal(await s.clearPerActiveLayouts(), 1);
  st.blocked = false;
  await settle(c);
  assert.equal(f.data.has(K.layout('p1', KEYS[3])), false);
});

test('I1: a retrying layout write of a deleted profile is dropped', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  const pr = s.createProfile(); c.advance(0); await settle(c); await pr;
  const id = s.activeId();
  assert.notEqual(id, 'p1');
  const st = blockedSet(f);
  s.place('flat', KEYS[0], { x: 1, y: 1, width: 300, height: 200 });
  c.advance(250); await flushMicro(); c.advance(200); await flushMicro();
  const del = s.deleteProfile(id);
  st.blocked = false; // before the retries run out: only the drop of the retry keeps the key away
  await settle(c); await del;
  assert.equal(f.data.has(K.layout(id, 'flat')), false);
  assert.equal(f.data.has(K.profile(id)), false);
});

test('I1: a newer write of the key replaces a retrying one', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  const st = blockedSet(f);
  s.place('flat', KEYS[0], { x: 1, y: 1, width: 300, height: 200 });
  c.advance(250); await flushMicro(); c.advance(200); await flushMicro();
  s.place('flat', KEYS[0], { x: 9, y: 9, width: 300, height: 200 });
  st.blocked = false;
  await settle(c);
  assert.deepEqual((f.data.get(K.layout('p1', 'flat')) as Any)[KEYS[0]], { x: 9, y: 9, width: 300, height: 200 });
  assert.equal(st.landed.length, 1, 'the older write never landed');
});

test('I1: a delete that waits to be asked again is dropped when a newer write of the key landed', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  s.place('flat', KEYS[0], { x: 1, y: 1, width: 300, height: 200 });
  await s.flush();
  const st = blockedSet(f, 'delete'); // writes land at once, only the delete is refused
  const reset = s.resetLayout('flat');
  await flushMicro(); c.advance(200); await flushMicro(); // the delete is in its backoff
  s.place('flat', KEYS[0], { x: 9, y: 9, width: 300, height: 200 });
  c.advance(250); await flushMicro();
  assert.deepEqual((f.data.get(K.layout('p1', 'flat')) as Any)[KEYS[0]], { x: 9, y: 9, width: 300, height: 200 }, 'the newer write landed');
  st.blocked = false;
  await settle(c); await reset;
  assert.deepEqual((f.data.get(K.layout('p1', 'flat')) as Any)[KEYS[0]], { x: 9, y: 9, width: 300, height: 200 }, 'the stale delete did not remove the newer write');
});

test('I-A: a reset layout whose delete is refused is still deleted when the profile is switched during its backoff', async () => {
  const f = fake(); const c = clock();
  const { s, A, B } = await twoProfiles(f, c);
  s.place('flat', KEYS[0], DRAG);
  await s.flush();
  assert.ok(f.data.has(K.layout(A, 'flat')));
  const st = blockedSet(f, 'delete');
  const reset = s.resetLayout('flat');
  await flushMicro(); c.advance(100); await flushMicro();
  const sw = s.switchProfile(B);
  st.blocked = false;
  await settle(c); await sw; await reset;
  assert.equal(f.data.has(K.layout(A, 'flat')), false, 'A layout is gone from storage');
});

test('I-A: a clear of the per-character layouts survives a switch the same way, and a switch waits for the delete', async () => {
  const f = fake(); const c = clock();
  const { s, A, B } = await twoProfiles(f, c);
  s.place(KEYS[3], KEYS[0], DRAG);
  await s.flush();
  const st = blockedSet(f, 'delete');
  const clear = s.clearPerActiveLayouts();
  await flushMicro(); c.advance(100); await flushMicro();
  let switched = false;
  const sw = s.switchProfile(B).then(() => { switched = true; });
  await flushMicro(); c.advance(100); await flushMicro();
  assert.equal(switched, false, 'the switch waits for the delete in flight');
  st.blocked = false;
  await settle(c); await sw; await clear;
  assert.equal(f.data.has(K.layout(A, KEYS[3])), false);
});

test('I-A: a delete in its backoff survives a read with no flush before it (Retry after a read that timed out), and the key ends up deleted', async () => {
  const f = fake(); const c = clock();
  const { s, A, B } = await twoProfiles(f, c);
  s.place('flat', KEYS[0], DRAG);
  await s.flush();
  const st = blockedSet(f, 'delete');
  const get = f.api.get;
  let hang = true;
  f.api.get = (async (a: Any) => { if (hang) { hang = false; await new Promise(() => undefined); } return get(a); }) as Any;
  void s.switchProfile(B); // its read never answers
  for (let i = 0; i < 5; i++) await flushMicro();
  assert.equal(hang, false, 'the read of the switch has started');
  c.advance(29_900);
  assert.equal(s.status().error, null, 'still healthy: the read has not timed out yet');
  const reset = s.resetLayout('flat'); // A is still the profile in force while the read hangs
  await flushMicro(); c.advance(100); await flushMicro(); // the delete is in its backoff; the read times out
  assert.equal(s.status().error, 'timeout');
  const rl = s.reload(); // Retry: a read that does not flush first
  st.blocked = false;
  await settle(c); await rl; await reset;
  assert.equal(s.status().error, null);
  assert.equal(s.activeId(), B);
  assert.equal(f.data.has(K.layout(A, 'flat')), false, 'the delete kept its claim across the read and landed');
});

// A delete that fails is its caller's failure only; flush() (a switch, a create, an import, an export) waits for it and goes on.
test('I-B: a reset whose delete is refused until the backoff runs out fails the reset only: a flush and a switch started meanwhile complete', async () => {
  const f = fake(); const c = clock();
  const { s, A, B } = await twoProfiles(f, c);
  s.place('flat', KEYS[0], DRAG);
  await s.flush();
  blockedSet(f, 'delete'); // refused for good
  let resetErr: Any = null, flushErr: Any = null, swErr: Any = null;
  const reset = s.resetLayout('flat').catch((e) => { resetErr = e; });
  await flushMicro(); c.advance(100); await flushMicro();
  const fl = s.flush().catch((e) => { flushErr = e; });
  const sw = s.switchProfile(B).catch((e) => { swErr = e; });
  await settle(c); await reset; await fl; await sw;
  assert.equal(resetErr?.code, 'rate_limited', 'the reset sees the failure');
  assert.equal(flushErr, null, 'flush did not reject');
  assert.equal(swErr, null, 'the switch did not reject');
  assert.equal(s.activeId(), B);
  assert.ok(f.data.has(K.layout(A, 'flat')), 'the refused delete removed nothing');
});

test('I-B: a delete that fails with unavailable fails the reset only: a create and a flush waiting for it complete', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  s.place('flat', KEYS[0], DRAG);
  await s.flush();
  f.api.delete = ((_a: Any) => new Promise((_r, rej) => { c.set(() => rej(unavailable()), 50); })) as Any; // answers late, with a failure
  let resetErr: Any = null, flushErr: Any = null, mkErr: Any = null;
  const reset = s.resetLayout('flat').catch((e) => { resetErr = e; });
  const fl = s.flush().catch((e) => { flushErr = e; });
  const mk = s.createProfile().catch((e) => { mkErr = e; });
  await settle(c); await reset; await fl; await mk;
  assert.equal(resetErr?.code, 'unavailable');
  assert.equal(flushErr, null, 'flush did not reject');
  assert.equal(mkErr, null, 'the create did not reject');
  assert.equal(s.profileIds().length, 2);
});

test('m1 (round 4): a delete overtaken by a newer write leaves no mark behind; two deletes of one key keep it marked until the last ended', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  s.place('flat', KEYS[0], DRAG);
  await s.flush();
  const key = K.layout('p1', 'flat');
  const st = blockedSet(f, 'delete');
  const r1 = s.resetLayout('flat');
  await flushMicro(); c.advance(100); await flushMicro();
  s.place('flat', KEYS[0], { x: 9, y: 9, width: 300, height: 200 }); // a newer write takes the key over
  await settle(c); await r1;
  assert.equal((s as Any).deleting.has(key), false, 'the overtaken delete released the key');
  const r2 = s.resetLayout('flat');
  await flushMicro(); c.advance(100); await flushMicro();
  const r3 = s.resetLayout('flat'); // overtakes r2
  await flushMicro(); c.advance(130); await flushMicro(); // r2 woke, saw it was overtaken and ended; r3 is still in its backoff
  assert.equal((s as Any).deleting.has(key), true, 'r3 is still in flight: its claim must survive a read');
  st.blocked = false;
  await settle(c); await r2; await r3;
  assert.equal((s as Any).deleting.has(key), false);
  assert.equal(f.data.has(key), false);
});

test('m2: flush drains a write that came back to waiting while it waited for the ones in flight', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  let fails = 1;
  const set = f.api.set;
  f.api.set = (async (a: Any) => { if (String(a.key).startsWith('layout:') && fails > 0) { fails--; throw Object.assign(new Error('x'), { code: 'unavailable' }); } return set(a); }) as Any;
  s.place('flat', KEYS[0], DRAG);
  const fl = s.flush(); // the write hits `unavailable` and is armed again (waiting)
  await settle(c); await fl;
  const snap = await s.snapshot();
  assert.deepEqual(snap.layouts[K.layout('p1', 'flat')]?.[KEYS[0]], DRAG);
});

// A retrying write belongs to the profile it was armed for.
async function twoProfiles(f: ReturnType<typeof fake>, c: ReturnType<typeof clock>) {
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  const mk = s.createProfile(); await settle(c); await mk;
  const B = s.activeId();
  const sw = s.switchProfile('p1'); await settle(c); await sw;
  return { s, A: 'p1', B };
}
const DRAG = { x: 7, y: 7, width: 300, height: 200 };

test('N1: a layout write retrying while the profile changes writes its own data into its own key, and nothing of B into A', async () => {
  const f = fake(); const c = clock();
  const { s, A, B } = await twoProfiles(f, c);
  const st = blockedSet(f);
  s.place('flat', KEYS[0], DRAG);
  c.advance(250); await flushMicro(); c.advance(200); await flushMicro(); // A's drag waits to be asked again
  const sw = s.switchProfile(B);
  st.blocked = false;
  await settle(c); await sw;
  assert.deepEqual((f.data.get(K.layout(A, 'flat')) as Any)?.[KEYS[0]], DRAG, 'A holds its drag');
  s.place('flat', KEYS[1], { x: 3, y: 3, width: 300, height: 200 });
  await s.flush();
  assert.equal((f.data.get(K.layout(A, 'flat')) as Any)?.[KEYS[1]], undefined, 'B data is not in A');
  assert.deepEqual((f.data.get(K.layout(B, 'flat')) as Any)?.[KEYS[1]], { x: 3, y: 3, width: 300, height: 200 });
});

test('N1: a retry that wakes after the profile was switched under it (flush skipped it) is dropped', async () => {
  const f = fake(); const c = clock();
  const { s, A, B } = await twoProfiles(f, c);
  const st = blockedSet(f);
  s.place('flat', KEYS[0], DRAG);
  c.advance(250); await flushMicro(); c.advance(200); await flushMicro();
  (s as Any).waiting.clear(); // as flush() saw it: nothing waiting
  await (s as Any).activate(B);
  st.blocked = false;
  await settle(c);
  assert.equal(st.landed.filter((l) => l.key === K.layout(A, 'flat')).every((l) => l.value[KEYS[0]] !== undefined), true, 'only A data was written to A');
  assert.equal(st.landed.some((l) => l.key === K.layout(A, 'flat') && Object.keys(l.value).length === 0), false, 'no empty or foreign record landed in A');
});

test('N1: an export (snapshot) after a retrying drag contains the drag', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  const st = blockedSet(f);
  s.place('flat', KEYS[0], DRAG);
  c.advance(250); await flushMicro(); c.advance(200); await flushMicro();
  const snap = s.snapshot();
  st.blocked = false;
  await settle(c);
  const r = await snap;
  assert.deepEqual(r.layouts[K.layout('p1', 'flat')]?.[KEYS[0]], DRAG);
});

test('M3: a snapshot reads at most 4 keys at a time', async () => {
  const seed: Record<string, unknown> = {};
  for (let i = 0; i < 12; i++) seed[K.layout('p1', i === 0 ? 'flat' : KEYS[i % KEYS.length] + (i > 3 ? '' : ''))] = { [KEYS[0]]: { x: i, y: 1, width: 300, height: 200 } };
  const f = fake(seed);
  const s = new Store(f.api as Any);
  await s.load();
  let now = 0, max = 0;
  const get = f.api.get;
  f.api.get = (async (a: Any) => { now++; max = Math.max(max, now); await sleep(2); const r = await get(a); now--; return r; }) as Any;
  await s.snapshot();
  assert.ok(max >= 2 && max <= 4, `max in flight ${max}`);
});

test('M7: pendingWrites counts a waiting and a retrying write, 0 when storage holds everything', async () => {
  const f = fake(); const c = clock();
  const s = new Store(f.api as Any, { timers: c, debounceMs: 250 });
  await s.load();
  assert.equal(s.pendingWrites(), 0);
  const st = blockedSet(f);
  s.place('flat', KEYS[0], { x: 1, y: 1, width: 300, height: 200 });
  assert.equal(s.pendingWrites(), 1);
  c.advance(250); await flushMicro();
  assert.equal(s.pendingWrites(), 1, 'asked again');
  st.blocked = false;
  await settle(c);
  assert.equal(s.pendingWrites(), 0);
});

// ---- status settings: per install, key 'status-settings' ------------------------------------------------------------------------------
const withStatus = (extra: Record<string, unknown>) => ({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Default'), ...extra });

test('status settings: the first start keeps the defaults in memory and writes nothing for them', async () => {
  const f = fake();
  const s = new Store(f.api as Any);
  await s.load();
  assert.deepEqual(s.statusSettings(), defaultStatusSettings());
  assert.equal(f.data.has(K.status), false);
  assert.equal(s.statusSettingsProblem(), null);
  s.statusSettings().tHot = 5;
  s.statusSettings().muted.push(KEYS[0]);
  assert.deepEqual(s.statusSettings(), defaultStatusSettings(), 'a copy is returned');
});

test('status settings: a stored document is read, a repaired one is written back', async () => {
  const good = { ...defaultStatusSettings(), tHot: 300, muted: [KEYS[2]] };
  const f = fake(withStatus({ [K.status]: good }));
  const s = new Store(f.api as Any);
  await s.load();
  assert.deepEqual(s.statusSettings(), good);
  assert.deepEqual(f.writes, []);
  const bad = fake(withStatus({ [K.status]: { ...defaultStatusSettings(), tHot: 99999, extra: 1 } }));
  const b = new Store(bad.api as Any);
  await b.load();
  assert.equal(b.statusSettings().tHot, 2000);
  assert.deepEqual(bad.writes, [K.status]);
  assert.equal((bad.data.get(K.status) as Any).tHot, 2000);
  assert.equal('extra' in (bad.data.get(K.status) as Any), false);
});

test('status settings: a newer or unreadable document is kept, defaults run in memory, and only an explicit replace writes', async () => {
  const newer = { ...defaultStatusSettings(), v: 2, tHot: 77 };
  const f = fake(withStatus({ [K.status]: newer }));
  const s = new Store(f.api as Any);
  await s.load();
  assert.deepEqual(s.statusSettings(), defaultStatusSettings());
  assert.equal(s.statusSettingsProblem(), 'newer');
  assert.deepEqual(f.data.get(K.status), newer);
  await assert.rejects(s.setStatusSettings({ ...defaultStatusSettings(), tHot: 60 }), (e: Any) => e.code === 'readonly');
  assert.deepEqual(f.data.get(K.status), newer, 'untouched');
  await s.setStatusSettings({ ...defaultStatusSettings(), tHot: 60 }, { replaceNewer: true });
  assert.equal((f.data.get(K.status) as Any).tHot, 60);
  assert.equal(s.statusSettingsProblem(), null);

  const junk = fake(withStatus({ [K.status]: 'nope' }));
  const j = new Store(junk.api as Any);
  await j.load();
  assert.equal(j.statusSettingsProblem(), 'invalid');
  assert.deepEqual(junk.data.get(K.status), 'nope');
});

test('status settings: setStatusSettings validates, writes at once, tells the listeners and refuses when storage was not read', async () => {
  const f = fake();
  const s = new Store(f.api as Any);
  await s.load();
  const events: string[] = [];
  s.onChange((e) => events.push(e));
  const want = { ...defaultStatusSettings(), tolerancePct: 40, unverified: true };
  await s.setStatusSettings(want);
  assert.deepEqual(f.data.get(K.status), want);
  assert.deepEqual(s.statusSettings(), want);
  assert.ok(events.includes('statusSettings'), events.join());
  await s.setStatusSettings({ ...want, tHot: 1 });
  assert.equal(s.statusSettings().tHot, 10, 'clamped like anything stored');
  await assert.rejects(s.setStatusSettings({ ...want, v: 2 } as Any), /invalid|newer/);
  await assert.rejects(s.setStatusSettings(null as Any), /invalid/);

  const down = fake(withStatus({}));
  down.api.get = async () => { throw Object.assign(new Error('x'), { code: 'denied' }); };
  const d = new Store(down.api as Any);
  await d.load();
  assert.notEqual(d.status().error, null);
  await assert.rejects(d.setStatusSettings(want), (e: Any) => e.code === 'unread');
});

test('status settings: a profile switch reads them again but they do not belong to a profile', async () => {
  const doc = { ...defaultStatusSettings(), tHot: 123 };
  const f = fake(withStatus({ [K.index]: { v: 1, ids: ['p1', 'pa'] }, [K.profile('pa')]: defaultProfile('pa', 'Other'), [K.status]: doc }));
  const s = new Store(f.api as Any);
  await s.load();
  await s.switchProfile('pa');
  assert.equal(s.statusSettings().tHot, 123);
});

test('unplace takes one key out of a scope, writes the scope again and tells the listeners; an absent key does nothing', async () => {
  const r = { x: 10, y: 20, width: 300, height: 200 };
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Default'), [K.layout('p1', 'flat')]: { [KEYS[0]]: r, [KEYS[1]]: r } });
  const s = new Store(f.api as Any, { debounceMs: 5 });
  await s.load();
  let events = 0;
  s.onChange((e) => { if (e === 'layout') events++; });
  s.unplace('flat', KEYS[2]);
  s.unplace(KEYS[3], KEYS[0]);
  assert.equal(events, 0);
  s.unplace('flat', KEYS[0]);
  assert.equal(events, 1);
  assert.deepEqual(s.layout('flat'), { [KEYS[1]]: r });
  await sleep(40);
  assert.deepEqual(f.data.get(K.layout('p1', 'flat')), { [KEYS[1]]: r });
});

test('row 2: the store keeps the layout of an other overlay and the switch, and refuses a malformed other key', async () => {
  const k = 'other:e40c292c:1';
  const p = defaultProfile('p1', 'Default'); p.other = { show: true };
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: p, [K.layout('p1', 'flat')]: { [k]: { x: 5, y: 6, width: 300, height: 170 }, 'other:bad:1': { x: 1, y: 1, width: 300, height: 170 } } });
  const s = new Store(f.api as Any);
  await s.load();
  assert.deepEqual(s.profile().other, { show: true });
  assert.deepEqual(Object.keys(s.layout('flat')), [k]);
  s.place('flat', 'other:0a1b2c3d:2', { x: 9, y: 9, width: 320, height: 180 });
  s.place('flat', 'other:nothex00:2' as Any, { x: 9, y: 9, width: 320, height: 180 });
  assert.deepEqual(Object.keys(s.layout('flat')).sort(), [k, 'other:0a1b2c3d:2'].sort());
});
