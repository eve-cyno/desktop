import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_DEFAULTS } from '../src/logic/settings.js';
import { RATE_BACKOFF_MS, SETTINGS_KEY, Store, codeOf, type StorageLike } from '../src/logic/store.js';

class Fake implements StorageLike {
  readonly data = new Map<string, string>();
  readonly sets: Array<{ key: string; json: string }> = [];
  readonly deletes: string[] = [];
  private fails: Array<{ op: string; code: string; times: number }> = [];
  constructor(seed: Record<string, unknown> = {}) { for (const [k, v] of Object.entries(seed)) this.data.set(k, JSON.stringify(v)); }
  fail(op: string, code: string, times = 1): void { this.fails.push({ op, code, times }); }
  private chk(op: string): void {
    const f = this.fails.find((x) => x.op === op && x.times > 0);
    if (f) { f.times--; throw Object.assign(new Error('fake'), { code: f.code }); }
  }
  async get({ key }: { key: string }): Promise<unknown> { this.chk('get'); const t = this.data.get(key); return t === undefined ? null : JSON.parse(t); }
  async set({ key, value }: { key: string; value: unknown }): Promise<true> {
    this.chk('set');
    const json = JSON.stringify(value);
    this.sets.push({ key, json });
    this.data.set(key, json);
    return true;
  }
  async delete({ key }: { key: string }): Promise<boolean> { this.deletes.push(key); return this.data.delete(key); }
  async keys(): Promise<string[]> { this.chk('keys'); return [...this.data.keys()]; }
}
const noSleep = async (): Promise<void> => {};
const mk = (seed: Record<string, unknown> = {}): { fs: Fake; store: Store } => {
  const fs = new Fake(seed);
  return { fs, store: new Store(fs, { sleep: noSleep }) };
};

test('empty storage loads the defaults and writes nothing', async () => {
  const { fs, store } = mk();
  await store.load();
  await store.flush();
  assert.deepEqual({ ...store.settings() }, { ...SETTINGS_DEFAULTS });
  assert.equal(fs.sets.length, 0);
  assert.equal(store.error(), null);
});

test('a stored document is read, clamped', async () => {
  const { store } = mk({ [SETTINGS_KEY]: { v: 1, gapS: 500, tier: 3, weather: 'exotic' } });
  await store.load();
  assert.equal(store.settings().gapS, 60);
  assert.equal(store.settings().tier, 3);
  assert.equal(store.settings().weather, 'exotic');
});

test('an unknown v reads as the defaults', async () => {
  const { store } = mk({ [SETTINGS_KEY]: { v: 3, gapS: 40, tier: 3 } });
  await store.load();
  assert.deepEqual({ ...store.settings() }, { ...SETTINGS_DEFAULTS });
});

test('setSettings writes the one key `settings`, coalesced, last state wins', async () => {
  const { fs, store } = mk();
  await store.load();
  store.setSettings({ gapS: 20 });
  store.setSettings({ gapS: 25 });
  store.setSettings({ tier: 4 });
  await store.flush();
  assert.equal(fs.sets.length, 1);
  assert.equal(fs.sets[0]!.key, 'settings');
  const v = JSON.parse(fs.sets[0]!.json);
  assert.equal(v.gapS, 25);
  assert.equal(v.tier, 4);
  assert.equal(v.v, 2, 'the store writes v 2');
});

test('a change that changes nothing writes nothing', async () => {
  const { fs, store } = mk();
  await store.load();
  store.setSettings({ gapS: 15 });
  store.setSettings({ gapS: 'x', weather: 'rain' });
  store.setSettings(null);
  await store.flush();
  assert.equal(fs.sets.length, 0);
});

test('P6: only `settings` is ever written, with only the setting fields; no name, id or key', async () => {
  const { fs, store } = mk({ 'char:0123456789abcdef0123456789abcdef': { v: 1, hull: 1 } });
  await store.load();
  store.setSettings({ tier: 2, weather: 'dark', gapS: 30, chord: 'Ctrl+Alt+K', anchor: 'bl',
    name: 'Alice Example', characterId: 90000001, key: '0123456789abcdef0123456789abcdef', typeIds: [96, 104], counts: { 96: 5 }, rooms: [1] });
  await store.flush();
  assert.equal(fs.sets.length, 1);
  assert.deepEqual(fs.sets.map((s) => s.key), ['settings']);
  assert.deepEqual(fs.deletes, []);
  const v = JSON.parse(fs.sets[0]!.json) as Record<string, unknown>;
  assert.deepEqual(Object.keys(v).sort(), ['anchor', 'autoRooms', 'chord', 'density', 'display', 'gapS', 'offsetX', 'offsetY', 'opacity', 'tier', 'v', 'visible', 'weather', 'widthPx']);
  const text = fs.sets[0]!.json;
  for (const s of ['Alice', '90000001', '0123456789abcdef', 'typeIds', 'counts', 'rooms', 'name']) assert.ok(!text.includes(s), s);
});

test('a write during the load is kept (newer than the stored value)', async () => {
  const { store } = mk({ [SETTINGS_KEY]: { v: 1, gapS: 40 } });
  const l = store.load();
  store.setSettings({ gapS: 22 });
  await l;
  await store.flush();
  assert.equal(store.settings().gapS, 22);
});

test('rate_limited is retried with the backoff, then succeeds', async () => {
  const waits: number[] = [];
  const fs = new Fake();
  const store = new Store(fs, { sleep: async (ms) => { waits.push(ms); } });
  await store.load();
  fs.fail('set', 'rate_limited', 2);
  store.setSettings({ gapS: 30 });
  await store.flush();
  assert.deepEqual(waits, [150, 300]);
  assert.equal(fs.sets.length, 1);
  assert.equal(store.error(), null);
  assert.deepEqual([...RATE_BACKOFF_MS], [150, 300, 600, 1200, 2400]);
});

test('a failing storage keeps the defaults and only the error code, never rejects', async () => {
  const { fs, store } = mk();
  fs.fail('keys', 'storage_unavailable', 99);
  fs.fail('get', 'storage_unavailable', 99);
  await store.load();
  assert.deepEqual({ ...store.settings() }, { ...SETTINGS_DEFAULTS });
  assert.equal(store.error(), 'storage_unavailable');
  fs.fail('set', 'quota_exceeded', 99);
  store.setSettings({ gapS: 30 });
  await store.flush();
  assert.equal(store.error(), 'quota_exceeded');
  assert.equal(store.settings().gapS, 30);
});

test('codeOf keeps a plain word code only', () => {
  assert.equal(codeOf({ code: 'rate_limited' }), 'rate_limited');
  assert.equal(codeOf({ code: 'Alice Example' }), 'error');
  assert.equal(codeOf(new Error('Alice')), 'error');
  assert.equal(codeOf(null), 'error');
});

test('a stored v 1 document is written back as v 2 with its display and opacity at the next change', async () => {
  const old = { v: 1, tier: 3, weather: 'exotic', visible: true, anchor: 'bl', offsetX: 10, offsetY: 20, widthPx: 500, density: 'compact', gapS: 30, autoRooms: false, chord: 'Control+Alt+F9' };
  const { fs, store } = mk({ [SETTINGS_KEY]: old });
  await store.load();
  assert.equal(store.settings().display, null);
  assert.equal(store.settings().opacity, 100);
  assert.equal(store.settings().anchor, 'bl');
  const d = { id: 2, x: 1920, y: 0, width: 2560, height: 1440 };
  store.setSettings({ display: d, opacity: 60 });
  await store.flush();
  assert.deepEqual(JSON.parse(fs.sets.at(-1)!.json), { ...old, v: 2, display: d, opacity: 60 });
  const n = fs.sets.length;
  store.setSettings({ display: { ...d } });
  await store.flush();
  assert.equal(fs.sets.length, n, 'the same display again writes nothing');
  store.setSettings({ display: null });
  await store.flush();
  assert.deepEqual(JSON.parse(fs.sets.at(-1)!.json), { ...old, v: 2, display: null, opacity: 60 });
});

test('a hostile display carries no name into storage', async () => {
  const { fs, store } = mk();
  await store.load();
  store.setSettings({ display: { id: 2, x: 0, y: 0, width: 800, height: 600, name: 'Pilot Alpha' }, label: 'Pilot Alpha' });
  await store.flush();
  assert.ok(!fs.sets.at(-1)!.json.includes('Pilot'));
  assert.deepEqual(JSON.parse(fs.sets.at(-1)!.json).display, { id: 2, x: 0, y: 0, width: 800, height: 600 });
});
