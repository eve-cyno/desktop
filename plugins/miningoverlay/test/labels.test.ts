// Row labels (plan "Labels and ESI ship type"): the name characters.list() gives for the event's characterId first; else the
// `character` of the client window with the same key (windows.list(); the plugin cannot send data out, so the host gives names);
// else "Client N", the Mining Ledger's wording, N the row's place. Names live in memory and the DOM only: never in storage, never in
// a console call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Labels, cleanName, fallbackLabel } from '../src/logic/labels.js';
import { Store } from '../src/logic/store.js';
import { ShipTypes } from '../src/logic/ship.js';
import { FakeStorage } from './fakestorage.js';
import { FakeHost, clientWindow, clock, consoleSpy, settle, shipAnswer } from './fakehost.js';
import { ID_A, KEY_A, KEY_B, NAME_A, RETRIEVER, VENTURE, at, noticeAt, yieldAt } from './fixtures.js';

const KEY_C = '5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';
const ID_B = 90_000_002;
const NAME_B = 'Pilot Bravo';
const WIN_A = 'Window Alpha';
const WIN_C = 'Window Charlie';

async function labelsWith(vault: unknown, windows: unknown): Promise<{ host: FakeHost; labels: Labels }> {
  const host = new FakeHost();
  host.vault = vault;
  host.windowList = windows;
  const labels = new Labels({ characters: host.characters, windows: host.windows });
  await labels.refresh();
  return { host, labels };
}

test('the fallback is the Mining Ledger wording: "Client N"', () => {
  assert.equal(fallbackLabel(1), 'Client 1');
  assert.equal(fallbackLabel(12), 'Client 12');
});

test('the vault name for the characterId comes first, before the window name of the same key', async () => {
  const { host, labels } = await labelsWith([{ id: ID_A, name: NAME_A }], [clientWindow(1, KEY_A, WIN_A)]);
  assert.equal(host.count('characters', 'list'), 1);
  assert.equal(host.count('windows', 'list'), 1);
  assert.equal(labels.name(KEY_A, ID_A), NAME_A);
  assert.deepEqual(labels.labels([{ key: KEY_A, characterId: ID_A }]), [NAME_A]);
});

test('the window name by key comes second: no characterId on the events, or an id the vault does not list', async () => {
  const { labels } = await labelsWith([{ id: ID_B, name: NAME_B }], [clientWindow(1, KEY_A, WIN_A), clientWindow(2, KEY_C, WIN_C)]);
  assert.equal(labels.name(KEY_A), WIN_A);
  assert.equal(labels.name(KEY_A, ID_A), WIN_A, 'ID_A is not in the vault');
  assert.equal(labels.name(KEY_C, ID_B), NAME_B, 'the id wins over the window, whatever the key');
  assert.equal(labels.name(KEY_B), null, 'no window with that key');
});

test('the fallback comes third, numbered by the row place as the ledger does (a named row keeps its place in the count)', async () => {
  const { labels } = await labelsWith([{ id: ID_A, name: NAME_A }], [clientWindow(1, KEY_C, WIN_C)]);
  assert.deepEqual(
    labels.labels([{ key: KEY_A, characterId: ID_A }, { key: KEY_B }, { key: '0'.repeat(32), characterId: ID_B }, { key: KEY_C }]),
    [NAME_A, 'Client 2', 'Client 3', WIN_C],
  );
});

test('only client windows name a key: login and other windows, a window of another key and a window with no name do not', async () => {
  const { labels } = await labelsWith([], [
    clientWindow(1, KEY_A, 'Login Name', 'login'), clientWindow(2, KEY_A, 'Other Name', 'other'), clientWindow(3, KEY_C, WIN_C),
    clientWindow(4, KEY_B),
  ]);
  assert.equal(labels.name(KEY_A), null);
  assert.equal(labels.name(KEY_B), null);
  assert.equal(labels.name(KEY_C), WIN_C);
});

test('names are cleaned: control, bidi and zero-width characters out, trimmed, at most 64 characters; nothing left reads as no name', () => {
  assert.equal(cleanName('  Pilot\u0007 Al\u202epha\u200b '), 'Pilot Alpha');
  assert.equal(cleanName('\u200f\u2066 \u0000'), null);
  assert.equal(cleanName(''), null);
  assert.equal(cleanName(42), null);
  assert.equal(cleanName(null), null);
  assert.equal(cleanName('x'.repeat(80)), 'x'.repeat(64));
  assert.equal(cleanName('\u{1F680}'.repeat(70))?.length, 128, '64 code points, not 64 UTF-16 units');
});

test('hostile shapes fail closed: no throw, the bad entries are left out', async () => {
  const trap = { get id(): number { throw new Error('trap'); }, name: 'Trap' };
  const { labels } = await labelsWith(
    [null, 7, { id: '90000001', name: 'Str' }, { id: 1.5, name: 'Frac' }, { id: -3, name: 'Neg' }, { id: ID_B, name: 9 }, trap, { id: ID_A, name: ' \u0001 ' }, { id: ID_B, name: NAME_B }],
    [null, { kind: 'client', key: 7, character: 'Num key' }, { kind: 'client', key: KEY_A, character: 5 }, { kind: 'client', key: 'Pilot Alpha', character: 'Not a key' }],
  );
  assert.equal(labels.name(KEY_A, ID_A), null);
  assert.equal(labels.name(KEY_A, 1.5), null);
  assert.equal(labels.name(KEY_B, -3), null, 'no negative id');
  assert.equal(labels.name('Pilot Alpha'), null, 'a window key that is no character key names nothing');
  assert.equal(labels.name(KEY_C, ID_B), NAME_B);
  assert.deepEqual(labels.labels([{ key: KEY_A, characterId: ID_A }]), ['Client 1']);
  // Not even an array.
  const r = await labelsWith({ length: 1, 0: { id: ID_A, name: NAME_A } }, 'windows');
  assert.equal(r.labels.name(KEY_A, ID_A), null);
});

test('a failed list keeps the names it had; a later list replaces them (a character that left the vault loses its name)', async () => {
  const { host, labels } = await labelsWith([{ id: ID_A, name: NAME_A }], [clientWindow(1, KEY_C, WIN_C)]);
  host.vault = { throws: 'unavailable', message: `vault of ${NAME_B} is locked` };
  host.windowList = { throws: 'internal' };
  await labels.refresh();
  assert.equal(labels.name(KEY_A, ID_A), NAME_A);
  assert.equal(labels.name(KEY_C), WIN_C);
  host.vault = [];
  host.windowList = [];
  await labels.refresh();
  assert.equal(labels.name(KEY_A, ID_A), null);
  assert.equal(labels.name(KEY_C), null);
});

test('setWindows takes the list of windows.onChanged; absent namespaces leave the fallback, no throw', async () => {
  const labels = new Labels({});
  await labels.refresh();
  assert.deepEqual(labels.labels([{ key: KEY_A, characterId: ID_A }]), ['Client 1']);
  labels.setWindows([clientWindow(9, KEY_A, WIN_A)]);
  assert.equal(labels.name(KEY_A, ID_A), WIN_A);
  labels.setWindows('not a list');
  assert.equal(labels.name(KEY_A, ID_A), WIN_A, 'a bad change event keeps the last list');
  labels.setWindows([]);
  assert.equal(labels.name(KEY_A, ID_A), null);
});

test('privacy: a session with vault and window names writes no name to storage and prints nothing', async () => {
  const fs = new FakeStorage();
  const printed = await consoleSpy(async () => {
    const host = new FakeHost();
    host.vault = [{ id: ID_A, name: NAME_A }, { id: ID_B, name: NAME_B }];
    host.windowList = [clientWindow(1, KEY_A, WIN_A), clientWindow(2, KEY_C, WIN_C)];
    host.ship.set(ID_A, [shipAnswer(RETRIEVER, { expiresAt: null })]);
    host.request = 'granted';
    const c = clock();
    const store = new Store(fs, { now: () => at(10_000), sleep: async () => {} });
    await store.load();
    const labels = new Labels({ characters: host.characters, windows: host.windows });
    const ship = new ShipTypes({ esi: host.esi, permissions: host.permissions, characters: host.characters }, store, { now: c.now, timers: c });
    await Promise.all([labels.refresh(), ship.start()]);
    for (const e of [yieldAt(at(1), 100, 'Veldspar', { key: KEY_A, characterId: ID_A }), yieldAt(at(2), 100, 'Veldspar', { key: KEY_B, characterId: ID_B }),
      yieldAt(at(3), 100, 'Veldspar', { key: KEY_C }), noticeAt(at(4), 'Undock', { key: KEY_A, characterId: ID_A })]) ship.event(e);
    const rows = [{ key: KEY_A, characterId: ID_A }, { key: KEY_B, characterId: ID_B }, { key: KEY_C }];
    assert.deepEqual(labels.labels(rows), [NAME_A, NAME_B, WIN_C]);
    assert.equal(await ship.turnOn(KEY_A), 'on');
    store.setHull(KEY_C, VENTURE);
    store.setResetT(KEY_B, at(5));
    await settle();
    await store.flush();
    assert.deepEqual(labels.labels(rows), [NAME_A, NAME_B, WIN_C], 'the labels are still there');
  });
  assert.deepEqual(printed, []);
  assert.ok(fs.writes() > 0, 'the session wrote to storage');
  const text = [...fs.sets().map((s) => `${s.key}=${s.json}`), ...fs.deletes()].join('\n');
  for (const n of [NAME_A, NAME_B, WIN_A, WIN_C, 'Pilot', 'Window', String(ID_A), String(ID_B)]) assert.ok(!text.includes(n), `storage holds "${n}"`);
});
