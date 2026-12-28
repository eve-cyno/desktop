// Profile management, layout reset and the per-active clear in the Store (fake storage, no host).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/app/store.js';
import { defaultProfile } from '../src/logic/profile.js';
import { K } from '../src/logic/storekeys.js';
import { KEYS } from './fixtures.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = (x: number) => ({ x, y: 10, width: 320, height: 180 });

function fake(seed: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const log: string[] = [];
  const api = {
    get: async ({ key }: { key: string }) => (data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null),
    set: async ({ key, value }: { key: string; value: unknown }) => { log.push(`set ${key}`); data.set(key, JSON.parse(JSON.stringify(value))); return true as const; },
    delete: async ({ key }: { key: string }) => { log.push(`delete ${key}`); return data.delete(key); },
    keys: async () => [...data.keys()],
  };
  return { data, log, api };
}
const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;
const two = () => fake({
  [K.index]: { v: 1, ids: ['p1', 'pa'] }, [K.active]: 'p1',
  [K.profile('p1')]: defaultProfile('p1', 'Main'), [K.profile('pa')]: { ...defaultProfile('pa', 'Mining'), accent: '#ff8c3d' },
  [K.layout('p1', 'flat')]: { [KEYS[0]]: R(1) }, [K.layout('p1', KEYS[0])]: { [KEYS[0]]: R(2) }, [K.layout('pa', 'flat')]: { [KEYS[0]]: R(3) },
});

test('profiles() lists id, name and accent of every profile in index order', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  assert.deepEqual(s.profiles(), [{ id: 'p1', name: 'Main', accent: '#4aa3ff' }, { id: 'pa', name: 'Mining', accent: '#ff8c3d' }]);
});

test('createProfile makes a default profile, adds it to the index and makes it the active one', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  const id = await s.createProfile({});
  assert.equal(s.activeId(), id);
  assert.deepEqual(s.profileIds(), ['p1', 'pa', id]);
  assert.deepEqual(f.data.get(K.index), { v: 1, ids: ['p1', 'pa', id] });
  assert.equal(f.data.get(K.active), id);
  assert.equal((f.data.get(K.profile(id)) as { name: string }).name, s.profile().name);
  assert.deepEqual(s.layout('flat'), {}); // a new profile starts with no layout
  assert.deepEqual(f.data.get(K.layout('p1', 'flat')), { [KEYS[0]]: R(1) }); // the old profile is untouched
  assert.equal(s.profiles().length, 3);
});

test('createProfile names are unique and at most 40 code points', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  await s.createProfile({});
  await s.createProfile({});
  const names = s.profiles().map((p) => p.name.toLowerCase());
  assert.equal(new Set(names).size, names.length);
  assert.ok(s.profiles().every((p) => Array.from(p.name).length <= 40));
});

test('cloneProfile copies the profile and every layout of the active profile under a new id', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  const p = { ...s.profile(), opacity: 0.4 };
  await s.setProfile(p);
  const id = await s.createProfile({ clone: true });
  assert.notEqual(id, 'p1');
  assert.equal(s.profile().opacity, 0.4);
  assert.match(s.profile().name, /Main/);
  assert.notEqual(s.profile().name, 'Main');
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: R(1) });
  assert.deepEqual(s.layout(KEYS[0]), { [KEYS[0]]: R(2) });
  assert.deepEqual(f.data.get(K.layout(id, 'flat')), { [KEYS[0]]: R(1) });
  assert.deepEqual(f.data.get(K.layout(id, KEYS[0])), { [KEYS[0]]: R(2) });
  assert.deepEqual(f.data.get(K.layout('p1', 'flat')), { [KEYS[0]]: R(1) }); // the source stays
});

test('createProfile is refused at 16 profiles (code limit) and writes nothing', async () => {
  const ids = Array.from({ length: 16 }, (_, i) => `p${i + 1}`);
  const seed: Record<string, unknown> = { [K.index]: { v: 1, ids }, [K.active]: 'p1' };
  for (const id of ids) seed[K.profile(id)] = defaultProfile(id, `P ${id}`);
  const f = fake(seed);
  const s = new Store(f.api as Any);
  await s.load();
  f.log.length = 0;
  await assert.rejects(s.createProfile({}), code('limit'));
  await assert.rejects(s.createProfile({ clone: true }), code('limit'));
  assert.deepEqual(f.log, []);
  assert.equal(s.profileIds().length, 16);
});

test('renameProfile trims, rejects an empty name (name_empty) and a duplicate (name_dup, any case)', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  await assert.rejects(s.renameProfile('   '), code('name_empty'));
  await assert.rejects(s.renameProfile('mining'), code('name_dup'));
  assert.equal(s.profile().name, 'Main');
  await s.renameProfile('  Main  '); // its own name again is fine
  await s.renameProfile('Scouting');
  assert.equal(s.profile().name, 'Scouting');
  assert.equal((f.data.get(K.profile('p1')) as { name: string }).name, 'Scouting');
  assert.equal(s.profiles()[0].name, 'Scouting');
  assert.equal(s.nameProblem('Mining'), 'name_dup');
  assert.equal(s.nameProblem(''), 'name_empty');
  assert.equal(s.nameProblem('Fresh'), null);
});

test('a name is cut to 40 code points', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  await s.renameProfile('x'.repeat(60));
  assert.equal(Array.from(s.profile().name).length, 40);
});

test('deleteProfile removes the profile, its layouts and its index entry, and switches to a remaining profile', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  await s.deleteProfile('p1');
  assert.equal(s.activeId(), 'pa');
  assert.deepEqual(s.profileIds(), ['pa']);
  assert.deepEqual(f.data.get(K.index), { v: 1, ids: ['pa'] });
  assert.equal(f.data.get(K.active), 'pa');
  assert.equal(f.data.has(K.profile('p1')), false);
  assert.equal(f.data.has(K.layout('p1', 'flat')), false);
  assert.equal(f.data.has(K.layout('p1', KEYS[0])), false);
  assert.deepEqual(f.data.get(K.layout('pa', 'flat')), { [KEYS[0]]: R(3) }); // the other profile keeps its layouts
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: R(3) });
});

test('the last profile cannot be deleted (code last)', async () => {
  const f = fake();
  const s = new Store(f.api as Any);
  await s.load();
  await assert.rejects(s.deleteProfile('p1'), code('last'));
  assert.deepEqual(s.profileIds(), ['p1']);
});

test('switchProfile writes the layout that is waiting first, then loads the other profile with its layouts', async () => {
  const f = two();
  const s = new Store(f.api as Any, { debounceMs: 60_000 });
  await s.load();
  s.place('flat', KEYS[1], R(9)); // waiting (the debounce is long)
  const seen: string[] = [];
  s.onChange((e) => seen.push(e));
  await s.switchProfile('pa');
  assert.deepEqual(f.data.get(K.layout('p1', 'flat')), { [KEYS[0]]: R(1), [KEYS[1]]: R(9) });
  assert.equal(s.activeId(), 'pa');
  assert.equal(s.profile().name, 'Mining');
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: R(3) });
  assert.deepEqual(s.layout(KEYS[0]), {});
  assert.equal(f.data.get(K.active), 'pa');
  assert.ok(seen.includes('profile') && seen.includes('layout'));
  await assert.rejects(s.switchProfile('zz'), /unknown/);
});

test('a place after the switch goes to the new profile, never the old one', async () => {
  const f = two();
  const s = new Store(f.api as Any, { debounceMs: 1 });
  await s.load();
  await s.switchProfile('pa');
  s.place('flat', KEYS[2], R(5));
  await s.flush();
  assert.deepEqual(f.data.get(K.layout('pa', 'flat')), { [KEYS[0]]: R(3), [KEYS[2]]: R(5) });
  assert.deepEqual(f.data.get(K.layout('p1', 'flat')), { [KEYS[0]]: R(1) });
});

test('clearPerActiveLayouts deletes every per-character scope, keeps flat, and returns how many it removed', async () => {
  const f = two();
  const s = new Store(f.api as Any, { debounceMs: 60_000 });
  await s.load();
  s.place(KEYS[1], KEYS[0], R(7)); // a waiting write of a scope that is about to go
  assert.equal(s.perActiveCount(), 2);
  assert.equal(await s.clearPerActiveLayouts(), 2);
  assert.deepEqual(s.layout(KEYS[0]), {});
  assert.deepEqual(s.layout(KEYS[1]), {});
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: R(1) });
  assert.equal(f.data.has(K.layout('p1', KEYS[0])), false);
  await s.flush();
  assert.equal(f.data.has(K.layout('p1', KEYS[1])), false); // the waiting write did not come back
  assert.equal(f.data.has(K.layout('p1', 'flat')), true);
  assert.equal(f.data.has(K.layout('pa', 'flat')), true); // another profile is not touched
});

test('resetLayout deletes one scope only', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  await s.resetLayout(KEYS[0]);
  assert.deepEqual(s.layout(KEYS[0]), {});
  assert.equal(f.data.has(K.layout('p1', KEYS[0])), false);
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: R(1) });
});

test('importProfiles stores the profiles and their layouts, appends to the index, and activates the first', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  const a = defaultProfile('pn1', 'In A'), b = defaultProfile('pn2', 'In B');
  const res = await s.importProfiles([a, b], { [K.layout('pn1', 'flat')]: { [KEYS[0]]: R(4) }, [K.layout('pn2', KEYS[1])]: { [KEYS[0]]: R(6) } });
  assert.deepEqual(res, { ids: ['pn1', 'pn2'], layouts: 2, dropped: 0 });
  assert.deepEqual(s.profileIds(), ['p1', 'pa', 'pn1', 'pn2']);
  assert.deepEqual(f.data.get(K.index), { v: 1, ids: ['p1', 'pa', 'pn1', 'pn2'] });
  assert.equal(s.activeId(), 'pn1');
  assert.deepEqual(s.layout('flat'), { [KEYS[0]]: R(4) });
  assert.deepEqual(f.data.get(K.layout('pn2', KEYS[1])), { [KEYS[0]]: R(6) });
  assert.equal(s.profiles().length, 4);
});

test('importProfiles refuses more than 16 profiles in total (code limit) and writes nothing', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  f.log.length = 0;
  const many = Array.from({ length: 15 }, (_, i) => defaultProfile(`pi${i}`, `I${i}`));
  await assert.rejects(s.importProfiles(many, {}), code('limit'));
  assert.deepEqual(f.log, []);
  assert.deepEqual(s.profileIds(), ['p1', 'pa']);
});

test('importProfiles keeps at most 65 layout scopes per profile and ignores layouts of profiles it was not given', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  const lay: Record<string, unknown> = { [K.layout('pzz', 'flat')]: { [KEYS[0]]: R(1) } };
  for (let i = 0; i < 80; i++) lay[K.layout('pn1', i.toString(16).padStart(32, 'a'))] = { [KEYS[0]]: R(i + 1) };
  lay[K.layout('pn1', 'flat')] = { [KEYS[0]]: R(1) }; // after 80 others: the flat layout is kept all the same
  lay[K.layout('pn1', KEYS[2])] = { bad: R(1) }; // nothing valid in it
  const res = await s.importProfiles([defaultProfile('pn1', 'In')], lay as Any);
  const mine = [...f.data.keys()].filter((k) => k.startsWith('layout:pn1:'));
  assert.equal(mine.length, 65);
  assert.ok(mine.includes(K.layout('pn1', 'flat')));
  assert.equal(f.data.has(K.layout('pzz', 'flat')), false);
  // The result says what was stored and what was left out (16 over the cap, 1 of another profile, 1 empty), so the view's line is true
  assert.deepEqual(res, { ids: ['pn1'], layouts: 65, dropped: 18 });
});

test('every profile operation but switching is refused while the stored profile is newer; all are refused when storage was not read', async () => {
  const newer = { ...defaultProfile('p1', 'Future'), v: 2 };
  const f = fake({ [K.index]: { v: 1, ids: ['p1', 'pa'] }, [K.active]: 'p1', [K.profile('p1')]: newer, [K.profile('pa')]: defaultProfile('pa', 'Other') });
  const s = new Store(f.api as Any);
  await s.load();
  f.log.length = 0;
  await assert.rejects(s.createProfile({ clone: true }), /newer/); // a plain New is allowed (the way out), see the test below
  await assert.rejects(s.renameProfile('X'), /newer/);
  await assert.rejects(s.deleteProfile('p1'), /newer/);
  await assert.rejects(s.clearPerActiveLayouts(), /newer/);
  await assert.rejects(s.resetLayout('flat'), /newer/);
  await assert.rejects(s.importProfiles([defaultProfile('pn', 'N')], {}), /newer/);
  assert.deepEqual(f.log, []);
  await s.switchProfile('pa'); // leaving the newer profile is safe: it is read, not written
  assert.equal(s.status().profile, 'ok');
  assert.equal(s.profile().name, 'Other');
  const g = fake();
  const bad = new Store({ ...g.api, keys: async () => { throw Object.assign(new Error('x'), { code: 'denied' }); } } as Any);
  await bad.load();
  assert.notEqual(bad.status().error, null);
  await assert.rejects(bad.createProfile({}), /not read/);
});

test('snapshot returns every profile and every layout of every profile (what an export needs), the waiting writes included', async () => {
  const f = two();
  const s = new Store(f.api as Any, { debounceMs: 60_000 });
  await s.load();
  s.place('flat', KEYS[2], R(8));
  const snap = await s.snapshot();
  assert.deepEqual(snap.profiles.map((p) => p.id), ['p1', 'pa']);
  assert.deepEqual(Object.keys(snap.layouts).sort(), [K.layout('p1', 'flat'), K.layout('p1', KEYS[0]), K.layout('pa', 'flat')].sort());
  assert.deepEqual(snap.layouts[K.layout('p1', 'flat')], { [KEYS[0]]: R(1), [KEYS[2]]: R(8) });
  assert.deepEqual(snap.names, {});
});

// ---- more cases --------------------------------------------------------------------------------------------------------------------------------------------
test('New (not Clone) works when the only profile is corrupt or newer; the corrupt one stays untouched', async () => {
  for (const bad of [{ ...defaultProfile('p1', 'Future'), v: 2 }, 'garbage']) {
    const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: bad });
    const s = new Store(f.api as Any);
    await s.load();
    assert.notEqual(s.status().profile, 'ok');
    await assert.rejects(s.createProfile({ clone: true }), code('readonly'));
    const id = await s.createProfile({});
    assert.equal(s.activeId(), id);
    assert.equal(s.status().profile, 'ok');
    assert.deepEqual(f.data.get(K.profile('p1')), JSON.parse(JSON.stringify(bad)));
    assert.deepEqual(s.profileIds(), ['p1', id]);
  }
});

test('deleteProfile(id) deletes only the active profile: another id (a stale click) is refused and changes nothing', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  f.log.length = 0;
  await assert.rejects(s.deleteProfile('pa'), code('unknown'));
  assert.deepEqual(f.log, []);
  await s.deleteProfile('p1');
  assert.deepEqual(s.profileIds(), ['pa']);
  await assert.rejects(s.deleteProfile('p1'), code('unknown')); // the double click
  assert.deepEqual(s.profileIds(), ['pa']);
});

test('profile operations run one after the other: two New at once make two distinct profiles and a complete index', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await s.load();
  const [a, b] = await Promise.all([s.createProfile({}), s.createProfile({})]);
  assert.notEqual(a, b);
  assert.deepEqual(f.data.get(K.index), { v: 1, ids: ['p1', 'pa', a, b] });
  assert.equal(s.activeId(), b);
});

test('nothing is allowed before the first read has finished', async () => {
  const f = two();
  const s = new Store(f.api as Any);
  await assert.rejects(s.createProfile({}), /not read/);
  await assert.rejects(s.switchProfile('pa'), /not read/);
});

test('snapshot says how many profiles it could not include', async () => {
  const f = fake({ [K.index]: { v: 1, ids: ['p1', 'pa'] }, [K.active]: 'p1', [K.profile('p1')]: defaultProfile('p1', 'Main'), [K.profile('pa')]: { ...defaultProfile('pa', 'X'), v: 2 } });
  const s = new Store(f.api as Any);
  await s.load();
  const snap = await s.snapshot();
  assert.equal(snap.profiles.length, 1);
  assert.equal(snap.left, 1);
});

// ---- more cases --------------------------------------------------------------------------------------------------------------------------------------------
import { clock } from './clock.js';
test('a first read that hangs becomes the error "timeout" after 30 s, and Retry (reload) then works', async () => {
  const f = two();
  let hang = true;
  const api = { ...f.api, get: async (a: { key: string }) => { if (hang) await new Promise(() => undefined); return f.api.get(a); } };
  const c = clock();
  const s = new Store(api as Any, { timers: c });
  void s.load();
  assert.equal(s.isLoaded(), false);
  assert.equal(s.status().error, null);
  c.advance(29_000);
  assert.equal(s.status().error, null);
  c.advance(2_000);
  assert.equal(s.status().error, 'timeout');
  hang = false;
  await s.reload();
  assert.equal(s.status().error, null);
  assert.equal(s.isLoaded(), true);
  assert.equal(s.profile().name, 'Main');
});

test('a stored profile without look reads as chip and is not rewritten; a stored look survives a reload', async () => {
  const old = JSON.parse(JSON.stringify(defaultProfile('p1', 'Main'))); delete old.look;
  const f = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: old });
  const s = new Store(f.api as Any);
  await s.load();
  assert.equal(s.profile().look, 'chip');
  assert.deepEqual(f.log, []); // an absent key is no change, so nothing is written back
  const g = fake({ [K.index]: { v: 1, ids: ['p1'] }, [K.active]: 'p1', [K.profile('p1')]: { ...defaultProfile('p1', 'Main'), look: 'badges' } });
  const s2 = new Store(g.api as Any);
  await s2.load();
  assert.equal(s2.profile().look, 'badges');
});
