// Privacy of log parsing: storage holds per-character settings keyed by the event key (a per-plugin HMAC),
// never a name or a character id. A session of invented characters (names, ids, a fake ESI ship answer with a ship name and an item
// id) drives the main page's logic (store, settings, drivers); every storage write is recorded and none carries a name, an id, the
// ship name, the item id, a number of units or a fill. Nothing goes to the console either.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent } from '@eve-cyno/plugin-api';
import { Driver } from '../src/logic/driver.js';
import { HULLS } from '../src/tables/tables.js';
import { SETTINGS_KEY, Store } from '../src/logic/store.js';
import { FakeStorage } from './fakestorage.js';
import { ID_A, KEY_A, KEY_B, NAME_A, RETRIEVER, VENTURE, at, critAt, noticeAt, residueAt, run, stopAt, yieldAt } from './fixtures.js';

const KEY_C = '5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';
const NAME_B = 'Pilot Bravo';
const NAME_C = 'Pilot Charlie';
const ID_B = 90_000_002;
/** Units chosen so they cannot hide in another stored number (no reset time or setting holds these digits). */
const UNITS = 7919;
const RESIDUE = 6131;
const SHIP_NAME = 'Rock Muncher of Pilot Alpha';
const SHIP_ITEM_ID = 1_029_384_756_101;
/** A fake answer of GET /characters/{id}/ship (the edge reduces it to ship_type_id at the edge; here it is thrown at the store as is). */
const ESI_ANSWER = { ship_type_id: RETRIEVER, ship_name: SHIP_NAME, ship_item_id: SHIP_ITEM_ID };

const FIELDS = new Set(['v', 'visible', 'anchor', 'offsetX', 'offsetY', 'widthPx', 'density', 'unit', 'tolerancePct', 'extraWaitS', 'display', 'id', 'x', 'y', 'width', 'height', 'opacity', 'chordToggle', 'chordReset', 'hull', 'esi', 'resetT']);
// '' is an unset hotkey chord (a chord the player types is a key combination, never a name or an id).
const WORDS = new Set(['', 'tl', 'tr', 'bl', 'br', 'normal', 'compact', 'h', 'min']);

/** Every string, number and object key inside a written value. */
function atoms(x: unknown, out: { strings: string[]; numbers: number[]; keys: string[] } = { strings: [], numbers: [], keys: [] }): typeof out {
  if (typeof x === 'string') out.strings.push(x);
  else if (typeof x === 'number') out.numbers.push(x);
  else if (Array.isArray(x)) for (const y of x) atoms(y, out);
  else if (typeof x === 'object' && x !== null) for (const [k, y] of Object.entries(x)) { out.keys.push(k); atoms(y, out); }
  return out;
}

const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const;

test('P6: a mining session with names, character ids and an ESI ship answer writes none of them, and no units, to storage', async () => {
  const spied: string[] = [];
  const saved = CONSOLE.map((m) => [m, console[m]] as const);
  for (const m of CONSOLE) (console as unknown as Record<string, unknown>)[m] = (...a: unknown[]): void => { spied.push(`${m}:${a.length}`); };
  const fs = new FakeStorage();
  try {
    const now = at(10_000);
    const store = new Store(fs, { now: () => now, sleep: async () => {} });
    await store.load();

    // What the main page holds in memory only: the labels (read from characters.list() and windows.list()).
    const names = new Map<string, string>([[KEY_A, NAME_A], [KEY_B, NAME_B], [KEY_C, NAME_C]]);
    const ids = new Map<string, number>([[KEY_A, ID_A], [KEY_B, ID_B]]);
    const drivers = new Map<string, Driver>();
    const driverOf = (key: string): Driver => {
      let d = drivers.get(key);
      if (!d) {
        const s = store.settings(), r = store.char(key);
        d = new Driver(key, { tolerancePct: s.tolerancePct, extraWaitS: s.extraWaitS, resetT: r.resetT ?? null, hullTypeId: r.hull ?? null });
        drivers.set(key, d);
      }
      return d;
    };
    const batch = (events: GameEvent[]): void => {
      for (const e of events) { store.seen(e.key); driverOf(e.key).feed([e]); }
    };

    const withId = (key: string): { key: string; characterId?: number } => (ids.has(key) ? { key, characterId: ids.get(key)! } : { key });
    for (const key of [KEY_A, KEY_B, KEY_C]) {
      batch(run(0, 4, 60).map((s) => yieldAt(at(s), UNITS, 'Veldspar', { ...withId(key), replay: true })));
      batch([critAt(at(200), UNITS, 'Veldspar', withId(key)), residueAt(at(205), RESIDUE, withId(key))]);
      batch(run(240, 3, 60).map((s) => yieldAt(at(s), UNITS, 'Veldspar', withId(key))));
    }
    batch([stopAt(at(361), 'HoldFull', withId(KEY_A)), noticeAt(at(400), 'Undock', withId(KEY_B)), noticeAt(at(401), 'Jump', withId(KEY_C))]);
    batch([yieldAt(at(420), UNITS, 'Veldspar', withId(KEY_A))]);

    // The user changes settings (a hostile patch carries a name and an id; neither may be kept).
    store.setSettings({ widthPx: 480, extraWaitS: 120, tolerancePct: 30, density: 'compact', anchor: 'bl', unit: 'min' });
    store.setSettings({ name: NAME_A, characterId: ID_A, label: NAME_B, widthPx: 500 });
    // A drag to a second display: its id and bounds are kept (they name a monitor, not a character); a name smuggled into it is not.
    store.setSettings({ display: { id: 2_779_098_405, x: -1920, y: -120, width: 1920, height: 1080, name: NAME_C }, opacity: 60 });
    for (const d of drivers.values()) { d.setTolerance(store.settings().tolerancePct); d.setExtraWait(store.settings().extraWaitS); }

    // A hull pick for the character without an id, ESI for the one with an id (the type stays in memory: the pick is not used).
    store.setHull(KEY_C, VENTURE);
    driverOf(KEY_C).setHull(store.char(KEY_C).hull ?? null);
    store.setEsi(KEY_B, true);
    driverOf(KEY_B).setHull(ESI_ANSWER.ship_type_id);
    // Misuse a later task must not be able to turn into a leak: the whole answer, a name or an id where a key or a hull goes.
    assert.equal(store.setHull(KEY_B, ESI_ANSWER as unknown as number), null);
    assert.equal(store.setHull(NAME_B, VENTURE), null);
    assert.equal(store.setEsi(String(ID_B), true), null);
    assert.equal(store.setResetT(String(ID_A), at(1)), null);

    // Reset hold for one character: the driver's log "now".
    const t = driverOf(KEY_A).resetHold();
    assert.ok(t !== null);
    store.setResetT(KEY_A, t);
    batch([yieldAt(at(480), UNITS, 'Veldspar', withId(KEY_A))]);
    await store.flush();

    // The session did mine: the drivers hold fill and volleys (the numbers storage must not see).
    const fills = [...drivers.values()].map((d) => d.view(at(500) + 800).hold.fill);
    assert.ok(fills.some((f) => f > 0), 'the session filled a hold');
    assert.equal(names.size, 3, 'the labels existed in memory throughout');

    // Keys: `settings` and char:<the event key> only.
    const keysWritten = [...fs.sets().map((s) => s.key), ...fs.deletes()];
    assert.ok(keysWritten.length > 0, 'the session wrote something');
    for (const k of keysWritten) assert.ok(k === SETTINGS_KEY || /^char:[0-9a-f]{32}$/.test(k), k);
    assert.deepEqual([...new Set(keysWritten)].sort(), [SETTINGS_KEY, `char:${KEY_A}`, `char:${KEY_B}`, `char:${KEY_C}`].sort());

    // The serialized writes (and the file the host would write from them) hold no name, id, ship name, item id, units or fill.
    const text = [...fs.sets().map((s) => `${s.key}=${s.json}`), ...fs.deletes(), JSON.stringify(Object.fromEntries(fs.data))].join('\n');
    const forbidden = [NAME_A, NAME_B, NAME_C, 'Pilot', 'Alpha', String(ID_A), String(ID_B), SHIP_NAME, 'Rock', String(SHIP_ITEM_ID),
      'ship', 'name', 'characterId', 'Veldspar', String(UNITS), String(RESIDUE), ...fills.filter((f) => f > 0).map(String)];
    for (const f of forbidden) assert.ok(!text.includes(f), `storage holds "${f}"`);

    // Structure: only the record and settings fields, only the settings words, numbers only where the shapes allow them.
    const hullIds = new Set(HULLS.map((h) => h.typeId));
    const settingsNumbers = new Set(atoms(store.settings()).numbers);
    assert.deepEqual(store.settings().display, { id: 2_779_098_405, x: -1920, y: -120, width: 1920, height: 1080 });
    for (const s of fs.sets()) {
      const a = atoms(JSON.parse(s.json));
      for (const k of a.keys) assert.ok(FIELDS.has(k), `${s.key}: field ${k}`);
      for (const w of a.strings) assert.ok(WORDS.has(w), `${s.key}: string ${w}`);
      for (const n of a.numbers) {
        const ok: boolean = s.key === SETTINGS_KEY ? n === 2 || settingsNumbers.has(n) || [24, 96, 440, 480, 25, 150, 100].includes(n) : n === 1 || hullIds.has(n) || n === t;
        assert.ok(ok, `${s.key}: number ${n}`);
        assert.ok(![ID_A, ID_B, SHIP_ITEM_ID, UNITS, RESIDUE].includes(n), `${s.key}: number ${n}`);
      }
    }
    assert.deepEqual(fs.value(`char:${KEY_A}`), { v: 1, resetT: t });
    assert.deepEqual(fs.value(`char:${KEY_B}`), { v: 1, esi: true });
    assert.deepEqual(fs.value(`char:${KEY_C}`), { v: 1, hull: VENTURE });
  } finally {
    for (const [m, f] of saved) (console as unknown as Record<string, unknown>)[m] = f;
  }
  assert.deepEqual(spied, [], 'no console call');
});
