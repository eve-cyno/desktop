// The plugin's settings (storage key `settings`): the board's defaults, the driver's tolerance and extra wait, the clamps of the board
// header and its inputs (tolerance 10-100 %, extra wait 0-600 s, width 340-560 px), and a reader that fails closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRIVER_DEFAULTS } from '../src/logic/driver.js';
import { placeOverlay } from '../src/logic/geometry.js';
import { SETTINGS_DEFAULTS, SETTINGS_LIMITS, isChord, patchSettings, readSettings, type Settings } from '../src/logic/settings.js';

const FIELDS = ['anchor', 'chordReset', 'chordToggle', 'density', 'display', 'extraWaitS', 'offsetX', 'offsetY', 'opacity', 'tolerancePct', 'unit', 'v', 'visible', 'widthPx'];
const doc = (o: Record<string, unknown>): Record<string, unknown> => ({ ...SETTINGS_DEFAULTS, ...o });

test('defaults: the board values (visible, Top right, 24, 96, 440 px, Normal, m3 per hour) and the driver defaults (25 %, 150 s)', () => {
  assert.deepEqual({ ...SETTINGS_DEFAULTS }, {
    v: 2, visible: true, anchor: 'tr', offsetX: 24, offsetY: 96, widthPx: 440, density: 'normal', unit: 'h', tolerancePct: 25, extraWaitS: 150,
    display: null, opacity: 100, chordToggle: '', chordReset: '',
  });
  assert.equal(SETTINGS_DEFAULTS.tolerancePct, DRIVER_DEFAULTS.tolerancePct);
  assert.equal(SETTINGS_DEFAULTS.extraWaitS, DRIVER_DEFAULTS.extraWaitS);
  assert.ok(Object.isFrozen(SETTINGS_DEFAULTS));
});

test('limits: the ranges of the board header and inputs', () => {
  assert.deepEqual(SETTINGS_LIMITS.tolerancePct, [10, 100]);
  assert.deepEqual(SETTINGS_LIMITS.extraWaitS, [0, 600]);
  assert.deepEqual(SETTINGS_LIMITS.widthPx, [340, 560]);
  assert.deepEqual(SETTINGS_LIMITS.offsetX, [0, 8192]);
  assert.deepEqual(SETTINGS_LIMITS.offsetY, [0, 8192]);
  assert.deepEqual(SETTINGS_LIMITS.opacity, [20, 100]);
});

test('a stored v 2 document is read back as written', () => {
  const s = { v: 2, visible: false, anchor: 'bl', offsetX: 0, offsetY: 8192, widthPx: 560, density: 'compact', unit: 'min', tolerancePct: 100, extraWaitS: 0,
    display: { id: 2779098405, x: -1920, y: -120, width: 1920, height: 1080 }, opacity: 20, chordToggle: 'Control+Alt+Shift+O', chordReset: 'Control+Alt+Shift+H' };
  assert.deepEqual({ ...readSettings(s) }, s);
  assert.deepEqual({ ...readSettings({ ...s, anchor: 'tl', widthPx: 340, tolerancePct: 10, extraWaitS: 600, display: null, opacity: 100 }) },
    { ...s, anchor: 'tl', widthPx: 340, tolerancePct: 10, extraWaitS: 600, display: null, opacity: 100 });
  assert.equal(readSettings({ ...s, anchor: 'br' }).anchor, 'br');
  assert.equal(readSettings({ ...s, anchor: 'tr' }).anchor, 'tr');
  assert.ok(Object.isFrozen(readSettings(s).display), 'the display is frozen too');
});

test('migration: a stored v 1 document reads as v 2 on the primary display at full opacity, and places the overlay on the same rect', () => {
  const old = { v: 1, visible: false, anchor: 'bl', offsetX: 0, offsetY: 8192, widthPx: 560, density: 'compact', unit: 'min', tolerancePct: 100, extraWaitS: 0 };
  const s = readSettings(old);
  assert.deepEqual({ ...s }, { ...old, v: 2, display: null, opacity: 100, chordToggle: '', chordReset: '' });
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  for (const o of [old, { ...old, anchor: 'tr', offsetX: 24, offsetY: 96, widthPx: 440 }]) {
    const r = readSettings(o), place = { anchor: o.anchor as 'tr', offsetX: o.offsetX, offsetY: o.offsetY, widthPx: o.widthPx };
    assert.deepEqual(placeOverlay(r, 300, wa), placeOverlay(place, 300, wa));
  }
  // A v 1 document never carries a display or an opacity; if it does, they are read like v 2 fields.
  assert.equal(readSettings({ ...old, opacity: 50 }).opacity, 50);
});

test('opacity: whole 20-100, clamped and rounded; a wrong type reads as 100', () => {
  const r = (x: unknown): number => readSettings(doc({ opacity: x })).opacity;
  assert.equal(r(19), 20);
  assert.equal(r(101), 100);
  assert.equal(r(20.5), 21);
  assert.equal(r(60), 60);
  for (const x of ['60', NaN, Infinity, null, true, {}]) assert.equal(r(x), 100, String(x));
});

test('display: an id and whole bounds with a positive size, else null (the primary display)', () => {
  const good = { id: 7, x: -1920, y: 0, width: 1920, height: 1080 };
  const r = (x: unknown): unknown => readSettings(doc({ display: x })).display;
  assert.deepEqual(r(good), good);
  assert.deepEqual(r({ ...good, x: -1920.4, width: 1919.6 }), { ...good, x: -1920, width: 1920 });
  assert.deepEqual(r({ ...good, extra: 'Pilot Alpha' }), good, 'an unknown member is not carried');
  const bad: unknown[] = [undefined, 'display', 7, [good], { ...good, id: '7' }, { ...good, id: NaN }, { ...good, x: Infinity }, { ...good, y: null },
    { ...good, width: 0 }, { ...good, height: -1 }, { ...good, width: '1920' }, { x: 0, y: 0, width: 1, height: 1 },
    Object.assign(Object.create({ id: 7 }) as Record<string, unknown>, { x: 0, y: 0, width: 1, height: 1 })];
  for (const x of bad) assert.equal(r(x), null, JSON.stringify(x) ?? String(x));
  assert.equal(readSettings(doc({ display: { get id(): number { throw new Error('boom'); } } })).display, null);
});

test('patch: a display is set and cleared, a bad display keeps the current one', () => {
  const d = { id: 2, x: 1920, y: 0, width: 2560, height: 1440 };
  const cur = readSettings(doc({}));
  const set = patchSettings(cur, { display: d });
  assert.deepEqual(set.display, d);
  assert.deepEqual(patchSettings(set, { display: { ...d, width: 0 } }).display, d, 'a bad display keeps the current one');
  assert.deepEqual(patchSettings(set, { widthPx: 400 }).display, d, 'no display member keeps it');
  assert.equal(patchSettings(set, { display: null }).display, null, 'an explicit null is the primary display');
  assert.equal(patchSettings(set, { opacity: 19 }).opacity, 20);
  assert.equal(patchSettings(set, { opacity: 'x' }).opacity, 100);
});

test('clamped on read: tolerance 10-100, extra wait 0-600, width 340-560, offsets 0-8192; whole numbers', () => {
  const r = (o: Record<string, unknown>): Settings => readSettings(doc(o));
  assert.equal(r({ tolerancePct: 9 }).tolerancePct, 10);
  assert.equal(r({ tolerancePct: 101 }).tolerancePct, 100);
  assert.equal(r({ extraWaitS: -1 }).extraWaitS, 0);
  assert.equal(r({ extraWaitS: 601 }).extraWaitS, 600);
  assert.equal(r({ widthPx: 339 }).widthPx, 340);
  assert.equal(r({ widthPx: 561 }).widthPx, 560);
  assert.equal(r({ offsetX: -5 }).offsetX, 0);
  assert.equal(r({ offsetY: 1e300 }).offsetY, 8192);
  assert.equal(r({ offsetX: 24.6 }).offsetX, 25);
  assert.equal(r({ tolerancePct: 33.4 }).tolerancePct, 33);
  assert.equal(r({ extraWaitS: 149.5 }).extraWaitS, 150);
  assert.ok(Object.is(r({ extraWaitS: -0.4 }).extraWaitS, 0), 'never -0');
});

test('fails closed: an unknown v or a value that is not a document reads as the defaults', () => {
  const good = doc({ visible: false, widthPx: 500 });
  for (const raw of [null, undefined, 'settings', 42, true, [], [good], { ...good, v: 3 }, { ...good, v: '1' }, { ...good, v: '2' }, { ...good, v: 0 }, { ...good, v: undefined }]) {
    assert.deepEqual({ ...readSettings(raw) }, { ...SETTINGS_DEFAULTS }, JSON.stringify(raw) ?? String(raw));
  }
  const { v: _v, ...noV } = good;
  assert.deepEqual({ ...readSettings(noV) }, { ...SETTINGS_DEFAULTS });
});

test('fails closed per field: a missing or wrong-typed field reads as its default, the rest is kept', () => {
  const base = { v: 2, visible: false, anchor: 'bl', offsetX: 10, offsetY: 20, widthPx: 500, density: 'compact', unit: 'min', tolerancePct: 50, extraWaitS: 30, display: null, opacity: 60, chordToggle: 'Control+Alt+Shift+O', chordReset: 'Control+Alt+Shift+H' };
  const bad: Record<string, unknown[]> = {
    visible: ['false', 0, 1, null, {}],
    anchor: ['TL', 'top-left', '', 1, null, ['tl']],
    offsetX: ['24', null, NaN, Infinity, -Infinity, {}],
    offsetY: ['96', true],
    widthPx: ['440', NaN, Infinity],
    density: ['Normal', 'dense', 0],
    unit: ['H', 'hour', 'sec', null],
    tolerancePct: ['25', NaN, null],
    extraWaitS: ['150', Infinity, [150]],
    opacity: ['60', NaN, false],
    chordToggle: [7, null, 'Ctrl+H+', 'Control', {}],
  };
  for (const [k, values] of Object.entries(bad)) {
    for (const x of values) {
      const s = readSettings({ ...base, [k]: x });
      assert.deepEqual({ ...s }, { ...base, [k]: (SETTINGS_DEFAULTS as unknown as Record<string, unknown>)[k] }, `${k} = ${String(x)}`);
    }
    const { [k]: _gone, ...without } = base as Record<string, unknown>;
    assert.equal((readSettings(without) as unknown as Record<string, unknown>)[k], (SETTINGS_DEFAULTS as unknown as Record<string, unknown>)[k], `${k} missing`);
  }
});

test('nothing extra is read: unknown fields never reach the result, and a "__proto__" member changes nothing', () => {
  const s = readSettings({ ...doc({}), name: 'Pilot Alpha', characterId: 90_000_001, ship_name: 'Rock Muncher' });
  assert.deepEqual(Object.keys(s).sort(), FIELDS);
  const hostile = JSON.parse('{"v":1,"widthPx":500,"__proto__":{"visible":false,"polluted":1}}') as unknown;
  const h = readSettings(hostile);
  assert.equal(h.visible, true);
  assert.equal(h.widthPx, 500);
  assert.deepEqual(Object.keys(h).sort(), FIELDS);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.ok(Object.isFrozen(h));
});

test('only own members count: an inherited field (a polluted prototype) and an array with members are not read', () => {
  const inherited = Object.assign(Object.create({ widthPx: 500, visible: false, anchor: 'bl' }) as Record<string, unknown>, { v: 1 });
  assert.deepEqual({ ...readSettings(inherited) }, { ...SETTINGS_DEFAULTS });
  const cur = readSettings(doc({ widthPx: 400 }));
  assert.equal(patchSettings(cur, Object.create({ widthPx: 500 })).widthPx, 400);
  const arr = Object.assign([], { v: 1, widthPx: 500, visible: false });
  assert.deepEqual({ ...readSettings(arr) }, { ...SETTINGS_DEFAULTS });
  assert.equal(patchSettings(cur, Object.assign([], { widthPx: 500 })).widthPx, 400);
});

test('a getter that throws reads as the defaults (no throw)', () => {
  const evil = { v: 1, get widthPx(): number { throw new Error('boom'); } };
  assert.deepEqual({ ...readSettings(evil) }, { ...SETTINGS_DEFAULTS });
  const evilV = { get v(): number { throw new Error('boom'); } };
  assert.deepEqual({ ...readSettings(evilV) }, { ...SETTINGS_DEFAULTS });
});

test('patch: a valid field replaces, an invalid one keeps the current value, an unknown one is ignored, out of range is clamped', () => {
  const cur = readSettings(doc({ widthPx: 500, anchor: 'bl', tolerancePct: 40 }));
  const p = patchSettings(cur, { widthPx: 9999, anchor: 'nowhere', tolerancePct: NaN, extraWaitS: 75.2, unit: 'min', name: 'Pilot Alpha', v: 7 });
  assert.equal(p.widthPx, 560);
  assert.equal(p.anchor, 'bl');
  assert.equal(p.tolerancePct, 40);
  assert.equal(p.extraWaitS, 75);
  assert.equal(p.unit, 'min');
  assert.equal(p.v, 2, 'v is never patched');
  assert.deepEqual(Object.keys(p).sort(), FIELDS);
  assert.ok(Object.isFrozen(p));
  assert.equal(cur.widthPx, 500, 'the current settings are not changed');
  for (const junk of [null, undefined, 'x', 3, [], [['widthPx', 400]]]) assert.deepEqual({ ...patchSettings(cur, junk) }, { ...cur }, String(junk));
});

test('hotkey chords: none by default, an empty or valid chord is kept, an invalid one reads as its default', () => {
  assert.equal(SETTINGS_DEFAULTS.chordToggle, ''); assert.equal(SETTINGS_DEFAULTS.chordReset, '');
  const s = readSettings({ v: 2, chordToggle: 'Control+Alt+Shift+O', chordReset: 'Ctrl+H+' });
  assert.equal(s.chordToggle, 'Control+Alt+Shift+O');
  assert.equal(s.chordReset, '');
  assert.equal(readSettings({ v: 2, chordToggle: 7 }).chordToggle, '');
  assert.equal(readSettings({ v: 2, chordToggle: '' }).chordToggle, '');
  assert.equal(patchSettings(readSettings({ v: 2, chordToggle: 'Control+Alt+Shift+O' }), { chordToggle: 'nope' }).chordToggle, 'Control+Alt+Shift+O');
  assert.equal(patchSettings(readSettings({ v: 2, chordToggle: 'Control+Alt+Shift+O' }), { chordToggle: '' }).chordToggle, '');
});

test('a bare F is not a chord (the host wants F1-F24 for a key with no modifier)', () => {
  assert.equal(isChord('F'), false);
  assert.equal(isChord('F1'), true);
  assert.equal(isChord('Num5'), true);
  assert.equal(isChord('Control+F'), true, 'the letter F with a modifier is a letter key');
  assert.equal(patchSettings(readSettings({ v: 2, chordToggle: 'Control+Alt+Shift+O' }), { chordToggle: 'F' }).chordToggle, 'Control+Alt+Shift+O');
});
