// The storage keys (plan "Storage keys"): `settings` and `char:<32 hex>` (the event key, a per-plugin HMAC, never a name or an id),
// records `{ v: 1, hull?, esi?, resetT?, orca? }`, at most 64 of them with the oldest seen dropped first. Readers fail closed; nothing
// outside the record shape is ever written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_DEFAULTS } from '../src/logic/settings.js';
import {
  MAX_RECORDS, RATE_BACKOFF_MS, SETTINGS_KEY, Store, charStorageKey, isCharKey, parseCharStorageKey, readCharRecord,
} from '../src/logic/store.js';
import { FakeStorage, hostKeyOk, keyN } from './fakestorage.js';
import { ID_A, KEY_A, KEY_B, NAME_A, RETRIEVER, VENTURE, at } from './fixtures.js';

const NOW = at(100_000);
const DAY = 86_400_000;
const noSleep = async (): Promise<void> => {};
const mk = (seed: Record<string, unknown> | Array<[string, unknown]> = {}): { fs: FakeStorage; store: Store } => {
  const fs = new FakeStorage(seed);
  return { fs, store: new Store(fs, { now: () => NOW, sleep: noSleep }) };
};
const loaded = async (seed: Record<string, unknown> | Array<[string, unknown]> = {}): Promise<{ fs: FakeStorage; store: Store }> => {
  const r = mk(seed);
  await r.store.load();
  return r;
};
const ck = (k: string): string => `char:${k}`;
const full = (): Array<[string, unknown]> => Array.from({ length: MAX_RECORDS }, (_, i) => [ck(keyN(i)), { v: 1, hull: RETRIEVER }]);

// ---- key formats --------------------------------------------------------------------------------------------------------------------

test('key formats: `settings` and `char:<32 lowercase hex>`, both inside the host key rule', () => {
  assert.equal(SETTINGS_KEY, 'settings');
  assert.equal(charStorageKey(KEY_A), `char:${KEY_A}`);
  assert.equal(parseCharStorageKey(`char:${KEY_A}`), KEY_A);
  assert.ok(hostKeyOk(SETTINGS_KEY));
  assert.ok(hostKeyOk(charStorageKey(KEY_B)!));
  assert.equal(MAX_RECORDS, 64);
});

const BAD_KEYS: unknown[] = [
  KEY_A.toUpperCase(), KEY_A.slice(1), `${KEY_A}0`, `${KEY_A.slice(1)}g`, '', NAME_A, String(ID_A), ID_A, `char:${KEY_A}`, `${KEY_A} `,
  ` ${KEY_A.slice(1)}`, '__proto__', 'constructor', null, undefined, {}, [KEY_A], `${KEY_A.slice(0, 16)}\n${KEY_A.slice(17)}`,
];

test('key formats: a non-hex, upper-case or wrong-length key, a name or an id is not a character key', () => {
  for (const k of BAD_KEYS) {
    assert.equal(isCharKey(k), false, String(k));
    assert.equal(charStorageKey(k), null, String(k));
  }
  for (const k of ['settings', `char:${KEY_A.toUpperCase()}`, `char:${KEY_A}x`, `char:${KEY_A.slice(1)}`, `xchar:${KEY_A}`, `char:char:${KEY_A}`, KEY_A, 7]) {
    assert.equal(parseCharStorageKey(k), null, String(k));
  }
});

test('a non-hex or wrong-length key is never written (each setter refuses it and calls nothing)', async () => {
  const { fs, store } = await loaded();
  const before = fs.calls.length;
  for (const k of BAD_KEYS) {
    assert.equal(store.setHull(k as string, RETRIEVER), null);
    assert.equal(store.setEsi(k as string, true), null);
    assert.equal(store.setResetT(k as string, at(10)), null);
    store.seen(k as string);
  }
  await store.flush();
  assert.equal(fs.calls.length, before, 'no storage call at all');
  assert.deepEqual(store.keys(), []);
});

// ---- record reader ------------------------------------------------------------------------------------------------------------------

test('record reader: a v 1 record is read back; the fields are optional', () => {
  assert.deepEqual({ ...readCharRecord({ v: 1, hull: RETRIEVER, esi: true, resetT: at(5) }, NOW) }, { v: 1, hull: RETRIEVER, esi: true, resetT: at(5) });
  assert.deepEqual({ ...readCharRecord({ v: 1, hull: VENTURE }, NOW) }, { v: 1, hull: VENTURE });
  assert.deepEqual({ ...readCharRecord({ v: 1, esi: true }, NOW) }, { v: 1, esi: true });
  assert.deepEqual({ ...readCharRecord({ v: 1, resetT: 1 }, NOW) }, { v: 1, resetT: 1 });
  assert.deepEqual({ ...readCharRecord({ v: 1 }, NOW) }, { v: 1 });
  assert.ok(Object.isFrozen(readCharRecord({ v: 1, hull: RETRIEVER }, NOW)));
});

test('record reader fails closed: an unknown v or a value that is not a record reads as the empty record', () => {
  const good = { v: 1, hull: RETRIEVER, esi: true, resetT: at(5) };
  for (const raw of [null, undefined, 'char', 1, true, [], [good], { ...good, v: 2 }, { ...good, v: '1' }, { ...good, v: 0 }, { hull: RETRIEVER }]) {
    assert.deepEqual({ ...readCharRecord(raw, NOW) }, { v: 1 }, JSON.stringify(raw) ?? String(raw));
  }
  const evil = { v: 1, get hull(): number { throw new Error('boom'); } };
  assert.deepEqual({ ...readCharRecord(evil, NOW) }, { v: 1 });
});

test('record reader fails closed per field: a hull outside the table, esi other than true, a reset time that is not a past log time', () => {
  const r = (o: Record<string, unknown>): Record<string, unknown> => ({ ...readCharRecord({ v: 1, ...o }, NOW) });
  for (const hull of [0, -RETRIEVER, 99_999_999, RETRIEVER + 0.5, String(RETRIEVER), null, true, [RETRIEVER], { typeId: RETRIEVER }, NaN, Infinity]) {
    assert.deepEqual(r({ hull, esi: true }), { v: 1, esi: true }, `hull ${String(hull)}`);
  }
  for (const esi of [false, 1, 'true', null, {}, [true]]) assert.deepEqual(r({ esi, hull: RETRIEVER }), { v: 1, hull: RETRIEVER }, `esi ${String(esi)}`);
  for (const resetT of [0, -1, String(at(5)), null, NaN, Infinity, NOW + DAY + 1, Number.MAX_VALUE, true]) {
    assert.deepEqual(r({ resetT, hull: RETRIEVER }), { v: 1, hull: RETRIEVER }, `resetT ${String(resetT)}`);
  }
  assert.deepEqual(r({ resetT: NOW + DAY }), { v: 1, resetT: NOW + DAY }, 'a PC clock up to a day behind the log is allowed');
});

test('record reader: nothing extra is read (names, ids, ship fields, "__proto__")', () => {
  const rec = readCharRecord({ v: 1, hull: RETRIEVER, name: NAME_A, characterId: ID_A, ship_name: 'Rock Muncher', ship_item_id: 1_029_384_756_101 }, NOW);
  assert.deepEqual(Object.keys(rec).sort(), ['hull', 'v']);
  const h = readCharRecord(JSON.parse('{"v":1,"__proto__":{"esi":true,"hull":17478}}') as unknown, NOW);
  assert.deepEqual({ ...h }, { v: 1 });
  assert.equal((h as { esi?: unknown }).esi, undefined);
  const inherited = Object.assign(Object.create({ hull: RETRIEVER, esi: true, resetT: at(5) }) as Record<string, unknown>, { v: 1 });
  assert.deepEqual({ ...readCharRecord(inherited, NOW) }, { v: 1 }, 'an inherited member (a polluted prototype) is not read');
  assert.deepEqual({ ...readCharRecord(Object.assign([], { v: 1, hull: RETRIEVER }), NOW) }, { v: 1 }, 'an array is no record');
});

// ---- load ---------------------------------------------------------------------------------------------------------------------------

test('load: settings and records come back; a missing settings key reads as the defaults', async () => {
  const { store } = await loaded({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER }, [ck(KEY_B)]: { v: 1, esi: true, resetT: at(7) } });
  assert.deepEqual({ ...store.settings() }, { ...SETTINGS_DEFAULTS });
  assert.deepEqual({ ...store.char(KEY_A) }, { v: 1, hull: RETRIEVER });
  assert.deepEqual({ ...store.char(KEY_B) }, { v: 1, esi: true, resetT: at(7) });
  assert.deepEqual({ ...store.char(keyN(5)) }, { v: 1 }, 'an unknown key has the empty record');
  assert.deepEqual(store.keys(), [KEY_A, KEY_B]);
  assert.equal(store.error(), null);
  const s = await loaded({ settings: { ...SETTINGS_DEFAULTS, widthPx: 9_000, anchor: 'bl' } });
  assert.equal(s.store.settings().widthPx, 560, 'clamped on read');
  assert.equal(s.store.settings().anchor, 'bl');
});

test('load: unknown v, wrong shapes and keys of other formats read as the defaults and are never written back', async () => {
  const { fs, store } = await loaded({
    settings: { v: 3, widthPx: 500 },
    [ck(KEY_A)]: { v: 2, hull: RETRIEVER },
    [ck(KEY_B)]: 'not a record',
    [ck(keyN(1))]: { v: 1, hull: 99_999_999, esi: 'yes' },
    [`char:${KEY_A.toUpperCase()}`]: { v: 1, hull: RETRIEVER },
    [`char:${NAME_A.replace(' ', '-')}`]: { v: 1, hull: RETRIEVER },
    other: { v: 1, hull: RETRIEVER },
  });
  assert.deepEqual({ ...store.settings() }, { ...SETTINGS_DEFAULTS });
  assert.deepEqual(store.keys(), [], 'no record survives');
  assert.ok(!fs.gets().includes(`char:${KEY_A.toUpperCase()}`) && !fs.gets().includes('other'), 'keys of other formats are not even read');
  await store.flush();
  assert.equal(fs.writes(), 0, 'reading never writes');
});

test('load: a record of only unknown or invalid fields is no record (it does not count toward the cap)', async () => {
  const { store } = await loaded({ [ck(KEY_A)]: { v: 1 }, [ck(KEY_B)]: { v: 1, name: NAME_A } });
  assert.deepEqual(store.keys(), []);
});

test('load never rejects: keys() failing leaves the defaults and records the code only', async () => {
  const { fs, store } = mk({ settings: { ...SETTINGS_DEFAULTS, widthPx: 500 }, [ck(KEY_A)]: { v: 1, hull: RETRIEVER } });
  fs.fail('keys', 'unavailable');
  await store.load();
  assert.deepEqual({ ...store.settings() }, { ...SETTINGS_DEFAULTS });
  assert.deepEqual(store.keys(), []);
  assert.equal(store.error(), 'unavailable');
});

test('load: one unreadable record reads as empty, the rest load; an error code that is not a plain word is reported as "error"', async () => {
  const { fs, store } = mk({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER }, [ck(KEY_B)]: { v: 1, hull: VENTURE } });
  fs.fail('get', 'internal', 1, ck(KEY_A));
  await store.load();
  assert.deepEqual(store.keys(), [KEY_B]);
  assert.equal(store.error(), 'internal');
  const r = mk({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER } });
  r.fs.fail('get', NAME_A, 1, ck(KEY_A));
  await r.store.load();
  assert.equal(r.store.error(), 'error', 'a code is kept only when it is a plain lower-case word');
});

test('load and writes ask again while the host answers rate_limited (backoff 150, 300, 600, 1200, 2400 ms), then give up', async () => {
  assert.deepEqual([...RATE_BACKOFF_MS], [150, 300, 600, 1200, 2400]);
  const waits: number[] = [];
  const fs = new FakeStorage({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER } });
  const store = new Store(fs, { now: () => NOW, sleep: async (ms) => { waits.push(ms); } });
  fs.fail('get', 'rate_limited', 2, ck(KEY_A));
  await store.load();
  assert.deepEqual(waits, [150, 300]);
  assert.deepEqual({ ...store.char(KEY_A) }, { v: 1, hull: RETRIEVER });
  assert.equal(store.error(), null);
  waits.length = 0;
  fs.fail('set', 'rate_limited', 6);
  store.setEsi(KEY_A, true);
  await store.flush();
  assert.deepEqual(waits, [150, 300, 600, 1200, 2400]);
  assert.equal(store.error(), 'rate_limited');
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: RETRIEVER }, 'the write did not land');
});

test('load reads the storage once: a second call gets the same promise and reads nothing', async () => {
  const { fs, store } = mk({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER } });
  const first = store.load();
  const second = store.load();
  assert.equal(second, first);
  await second;
  await store.load();
  assert.equal(fs.calls.filter((c) => c.op === 'keys').length, 1);
  assert.deepEqual(fs.gets(), [SETTINGS_KEY, ck(KEY_A)]);
});

test('load: a settings read that fails leaves the default settings and still loads the records', async () => {
  const { fs, store } = mk({ settings: { ...SETTINGS_DEFAULTS, widthPx: 500 }, [ck(KEY_A)]: { v: 1, hull: RETRIEVER } });
  fs.fail('get', 'internal', 1, SETTINGS_KEY);
  await store.load();
  assert.equal(store.settings().widthPx, 440);
  assert.deepEqual(store.keys(), [KEY_A]);
  assert.equal(store.error(), 'internal');
});

test('load: a settings change made while its read is in flight is not overwritten by the stored value', async () => {
  const fs = new FakeStorage({ settings: { ...SETTINGS_DEFAULTS, widthPx: 500 } });
  let entered!: () => void;
  const inGet = new Promise<void>((r) => { entered = r; });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const slow = Object.assign(Object.create(fs) as FakeStorage, {
    get: async (p: { key: string }): Promise<unknown> => { const v = await fs.get(p); entered(); await gate; return v; },
  });
  const store = new Store(slow, { now: () => NOW, sleep: noSleep });
  const done = store.load();
  await inGet;
  store.setSettings({ widthPx: 400 });
  release();
  await done;
  await store.flush();
  assert.equal(store.settings().widthPx, 400);
  assert.equal((fs.value('settings') as { widthPx: number }).widthPx, 400);
});

test('load: a change made while the load runs is kept (memory wins) and written after it', async () => {
  const fs = new FakeStorage({ [ck(KEY_A)]: { v: 1, hull: VENTURE }, settings: { ...SETTINGS_DEFAULTS, widthPx: 500 } });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const slow = Object.assign(Object.create(fs) as FakeStorage, {
    get: async (p: { key: string }): Promise<unknown> => { await gate; return fs.get(p); },
  });
  const store = new Store(slow, { now: () => NOW, sleep: noSleep });
  const done = store.load();
  store.setHull(KEY_A, RETRIEVER);
  store.setSettings({ widthPx: 400 });
  release();
  await done;
  await store.flush();
  assert.deepEqual({ ...store.char(KEY_A) }, { v: 1, hull: RETRIEVER });
  assert.equal(store.settings().widthPx, 400);
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: RETRIEVER });
  assert.equal((fs.value('settings') as { widthPx: number }).widthPx, 400);
});

/** A store over `seed` whose first get waits until `release()`; changes made before that happen while the load runs. */
function gated(seed: Record<string, unknown> | Array<[string, unknown]>): { fs: FakeStorage; store: Store; release: () => void } {
  const fs = new FakeStorage(seed);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const slow = Object.assign(Object.create(fs) as FakeStorage, { get: async (p: { key: string }): Promise<unknown> => { await gate; return fs.get(p); } });
  return { fs, store: new Store(slow, { now: () => NOW, sleep: noSleep }), release };
}

test('load: a record emptied while the load runs stays empty (the stored one does not come back) and is deleted', async () => {
  const { fs, store, release } = gated({ [ck(KEY_A)]: { v: 1, hull: VENTURE } });
  const done = store.load();
  store.setHull(KEY_A, RETRIEVER);
  store.setHull(KEY_A, null);
  release();
  await done;
  await store.flush();
  assert.deepEqual({ ...store.char(KEY_A) }, { v: 1 });
  assert.equal(fs.value(ck(KEY_A)), undefined);
});

test('load: a record added while the load runs counts toward the cap: the oldest stored one is dropped', async () => {
  const { fs, store, release } = gated(full());
  const done = store.load();
  store.setHull(KEY_A, RETRIEVER);
  release();
  await done;
  await store.flush();
  assert.equal(store.keys().length, MAX_RECORDS);
  assert.equal(store.keys().at(-1), KEY_A);
  assert.deepEqual(fs.deletes(), [ck(keyN(0))]);
  assert.equal(fs.value(ck(keyN(0))), undefined);
});

// ---- writes -------------------------------------------------------------------------------------------------------------------------

test('writes: each setter writes the whole record, built field by field', async () => {
  const { fs, store } = await loaded();
  assert.deepEqual({ ...store.setHull(KEY_A, RETRIEVER)! }, { v: 1, hull: RETRIEVER });
  await store.flush();
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: RETRIEVER });
  store.setEsi(KEY_A, true);
  await store.flush();
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: RETRIEVER, esi: true });
  store.setResetT(KEY_A, at(42));
  await store.flush();
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: RETRIEVER, esi: true, resetT: at(42) });
  store.setEsi(KEY_A, false);
  await store.flush();
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: RETRIEVER, resetT: at(42) }, 'turning ESI off deletes the switch and keeps the pick');
  store.setHull(KEY_A, null);
  await store.flush();
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, resetT: at(42) });
  assert.equal(store.error(), null);
});

test('orca marker: off by default, round trip through storage, independent of the hull pick and the other fields', async () => {
  const { fs, store } = await loaded({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER, resetT: at(9) } });
  assert.equal(store.char(KEY_A).orca, undefined);
  assert.equal(store.char(KEY_B).orca, undefined);
  assert.deepEqual({ ...store.setOrca(KEY_A, true)! }, { v: 1, hull: RETRIEVER, resetT: at(9), orca: true });
  assert.deepEqual({ ...store.setOrca(KEY_B, true)! }, { v: 1, orca: true }, 'no hull needed');
  store.setHull(KEY_A, VENTURE);
  store.setResetT(KEY_A, at(10));
  store.setEsi(KEY_A, true);
  await store.flush();
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: VENTURE, esi: true, resetT: at(10), orca: true }, 'the other setters keep the marker');
  assert.deepEqual(fs.value(ck(KEY_B)), { v: 1, orca: true });
  const again = new Store(fs, { now: () => NOW, sleep: noSleep });
  await again.load();
  assert.equal(again.char(KEY_A).orca, true);
  assert.equal(again.char(KEY_B).orca, true);
  store.setOrca(KEY_A, false);
  store.setOrca(KEY_B, false);
  await store.flush();
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: VENTURE, esi: true, resetT: at(10) }, 'off deletes the marker, keeps the rest');
  assert.equal(fs.value(ck(KEY_B)), undefined, 'a record of only the marker is deleted when it goes off');
  for (const bad of [1, 'true', null]) assert.equal(store.setOrca(KEY_A, bad as unknown as boolean), null);
  assert.equal(store.setOrca('Pilot Alpha', true), null);
  for (const orca of [false, 1, 'true', null, {}]) assert.equal(readCharRecord({ v: 1, orca }, NOW).orca, undefined, `orca ${String(orca)}`);
  assert.deepEqual({ ...readCharRecord({ v: 1, orca: true }, NOW) }, { v: 1, orca: true });
});

test('writes: a record left with nothing in it is deleted, and nothing is written for a no-op', async () => {
  const { fs, store } = await loaded({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER } });
  store.setHull(KEY_A, RETRIEVER);
  store.setEsi(KEY_A, false);
  store.setHull(KEY_B, null);
  store.setEsi(KEY_B, false);
  await store.flush();
  assert.equal(fs.writes(), 0, 'no change, no write');
  assert.deepEqual({ ...store.setHull(KEY_A, null)! }, { v: 1 });
  await store.flush();
  assert.deepEqual(fs.deletes(), [ck(KEY_A)]);
  assert.equal(fs.value(ck(KEY_A)), undefined);
  assert.deepEqual(store.keys(), []);
});

test('writes: invalid values are refused and change nothing (a hull outside the table, a non-boolean switch, a bad reset time)', async () => {
  const { fs, store } = await loaded({ [ck(KEY_A)]: { v: 1, hull: RETRIEVER, resetT: at(9) } });
  const bad: Array<[string, () => unknown]> = [
    ['hull 99999999', () => store.setHull(KEY_A, 99_999_999)],
    ['hull string', () => store.setHull(KEY_A, String(VENTURE) as unknown as number)],
    ['hull object', () => store.setHull(KEY_A, { ship_type_id: VENTURE } as unknown as number)],
    ['hull NaN', () => store.setHull(KEY_A, NaN)],
    ['esi 1', () => store.setEsi(KEY_A, 1 as unknown as boolean)],
    ['esi string', () => store.setEsi(KEY_A, 'true' as unknown as boolean)],
    ['resetT 0', () => store.setResetT(KEY_A, 0)],
    ['resetT future', () => store.setResetT(KEY_A, NOW + DAY + 1)],
    ['resetT string', () => store.setResetT(KEY_A, String(at(10)) as unknown as number)],
    ['resetT NaN', () => store.setResetT(KEY_A, NaN)],
  ];
  for (const [name, f] of bad) assert.equal(f(), null, name);
  await store.flush();
  assert.equal(fs.writes(), 0);
  assert.deepEqual({ ...store.char(KEY_A) }, { v: 1, hull: RETRIEVER, resetT: at(9) });
});

test('writes: queued writes of one key coalesce and the last state wins', async () => {
  const { fs, store } = await loaded();
  store.setHull(KEY_A, RETRIEVER);
  store.setHull(KEY_A, VENTURE);
  store.setEsi(KEY_A, true);
  await store.flush();
  assert.deepEqual(fs.sets().filter((s) => s.key === ck(KEY_A)).map((s) => JSON.parse(s.json)), [{ v: 1, hull: VENTURE, esi: true }]);
});

test('writes: a failed write never rejects; the code is kept and the next good write clears it', async () => {
  const { fs, store } = await loaded();
  fs.fail('set', 'too_large');
  store.setHull(KEY_A, RETRIEVER);
  await store.flush();
  assert.equal(store.error(), 'too_large');
  store.setHull(KEY_B, VENTURE);
  await store.flush();
  assert.equal(store.error(), null);
});

test('settings: a change is clamped, written whole, and an unchanged patch writes nothing', async () => {
  const { fs, store } = await loaded();
  const s = store.setSettings({ widthPx: 9_999, anchor: 'bl', name: NAME_A });
  assert.equal(s.widthPx, 560);
  assert.equal(store.settings(), s);
  await store.flush();
  assert.deepEqual(fs.value(SETTINGS_KEY), { ...SETTINGS_DEFAULTS, widthPx: 560, anchor: 'bl' });
  assert.equal((fs.value(SETTINGS_KEY) as { v: number }).v, 2, 'the store writes v 2');
  const n = fs.writes();
  store.setSettings({ widthPx: 560, anchor: 'bl' });
  store.setSettings({ widthPx: 'wide' });
  await store.flush();
  assert.equal(fs.writes(), n);
});

// ---- the cap ------------------------------------------------------------------------------------------------------------------------


test('cap: at most 64 records; a new one drops the oldest seen (load order is the oldest-written first)', async () => {
  const { fs, store } = await loaded(full());
  assert.equal(store.keys().length, MAX_RECORDS);
  store.seen(keyN(0));
  store.setHull(KEY_A, VENTURE);
  await store.flush();
  assert.deepEqual(fs.deletes(), [ck(keyN(1))], 'key 0 was seen in this session, key 1 is the oldest');
  assert.equal(store.keys().length, MAX_RECORDS);
  assert.equal(store.keys().at(-1), KEY_A);
  assert.deepEqual(fs.value(ck(KEY_A)), { v: 1, hull: VENTURE });
  assert.deepEqual({ ...store.char(keyN(1)) }, { v: 1 });
});

test('cap: a write to a stored key moves it to the newest place and drops nothing', async () => {
  const { fs, store } = await loaded(full());
  store.setEsi(keyN(0), true);
  store.setHull(KEY_A, VENTURE);
  store.setHull(KEY_B, VENTURE);
  await store.flush();
  assert.deepEqual(fs.deletes(), [ck(keyN(1)), ck(keyN(2))]);
  assert.deepEqual(store.keys().slice(-3), [keyN(0), KEY_A, KEY_B]);
});

test('cap: a key that is seen but has no record is not counted, and seen() never writes', async () => {
  const { fs, store } = await loaded(full());
  for (let i = 100; i < 300; i++) store.seen(keyN(i));
  await store.flush();
  assert.equal(fs.writes(), 0);
  assert.equal(store.keys().length, MAX_RECORDS);
});

test('cap: of more than 64 stored records only the 64 newest written are read; the rest are left alone', async () => {
  const seed = Array.from({ length: 70 }, (_, i): [string, unknown] => [ck(keyN(i)), { v: 1, hull: RETRIEVER }]);
  const { fs, store } = await loaded(seed);
  assert.equal(store.keys().length, MAX_RECORDS);
  assert.deepEqual(store.keys()[0], keyN(6));
  for (let i = 0; i < 6; i++) assert.ok(!fs.gets().includes(ck(keyN(i))), `key ${i} not read`);
  await store.flush();
  assert.equal(fs.writes(), 0);
});

test('cap: the last 64 keys are counted after duplicates and foreign keys are skipped', async () => {
  const fs = new FakeStorage(full());
  const keysOf = fs.keys.bind(fs);
  fs.keys = async (): Promise<string[]> => [...(await keysOf()), ck(keyN(63)), 'other', `char:${NAME_A}`];
  const store = new Store(fs, { now: () => NOW, sleep: noSleep });
  await store.load();
  assert.equal(store.keys().length, MAX_RECORDS);
  assert.equal(store.keys()[0], keyN(0));
});

test('settings: a stored v 1 document is written back as v 2 with its display and opacity at the next change', async () => {
  const old = { v: 1, visible: true, anchor: 'bl', offsetX: 10, offsetY: 20, widthPx: 500, density: 'compact', unit: 'min', tolerancePct: 50, extraWaitS: 30 };
  const { fs, store } = await loaded({ settings: old });
  assert.equal(store.settings().display, null);
  assert.equal(store.settings().opacity, 100);
  const d = { id: 2, x: 1920, y: 0, width: 2560, height: 1440 };
  store.setSettings({ display: d, opacity: 60 });
  await store.flush();
  assert.deepEqual(fs.value(SETTINGS_KEY), { ...old, v: 2, display: d, opacity: 60, chordToggle: '', chordReset: '' });
  const n = fs.writes();
  store.setSettings({ display: { ...d } });
  await store.flush();
  assert.equal(fs.writes(), n, 'the same display again writes nothing');
  store.setSettings({ display: null });
  await store.flush();
  assert.deepEqual(fs.value(SETTINGS_KEY), { ...old, v: 2, display: null, opacity: 60, chordToggle: '', chordReset: '' });
});

test('settings: a chord set by the player is written, read back and cleared again', async () => {
  const { fs, store } = await loaded({});
  store.setSettings({ chordToggle: 'Control+Alt+Shift+O', chordReset: 'Control+Alt+Shift+H' });
  await store.flush();
  const w = fs.value(SETTINGS_KEY) as { chordToggle: string; chordReset: string };
  assert.equal(w.chordToggle, 'Control+Alt+Shift+O'); assert.equal(w.chordReset, 'Control+Alt+Shift+H');
  store.setSettings({ chordToggle: '' });
  await store.flush();
  assert.equal((fs.value(SETTINGS_KEY) as { chordToggle: string }).chordToggle, '');
});
