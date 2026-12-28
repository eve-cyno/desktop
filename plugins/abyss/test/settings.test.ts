import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeOverlay } from '../src/logic/geometry.js';
import { SETTINGS_DEFAULTS, SETTINGS_LIMITS, WEATHERS, isChord, patchSettings, readSettings } from '../src/logic/settings.js';

const D = SETTINGS_DEFAULTS;
const plain = (s: object): object => ({ ...s });

test('defaults: gap 15 s, no chord (it is recorded by pressing keys), auto rooms on, tier and weather unpicked', () => {
  assert.equal(D.v, 2);
  assert.equal(D.anchor, 'tl');
  assert.equal(D.offsetX, 24);
  assert.equal(D.offsetY, 96);
  assert.equal(D.display, null);
  assert.equal(D.opacity, 100);
  assert.equal(D.gapS, 15);
  assert.equal(D.chord, '');
  assert.equal(D.autoRooms, true);
  assert.equal(D.tier, null);
  assert.equal(D.weather, null);
  assert.equal(D.visible, true);
  assert.equal(D.widthPx, 520);
  assert.ok(D.widthPx >= SETTINGS_LIMITS.widthPx[0] && D.widthPx <= SETTINGS_LIMITS.widthPx[1]);
  assert.deepEqual(WEATHERS, ['electrical', 'dark', 'exotic', 'firestorm', 'gamma']);
  assert.ok(Object.isFrozen(D));
});

test('read: defaults for anything that is not a v 1 or v 2 object', () => {
  for (const raw of [null, undefined, 'x', 3, true, [], [{ v: 1 }], {}, { v: 3, gapS: 30 }, { v: '1', gapS: 30 }, { v: '2', gapS: 30 }]) {
    assert.deepEqual(plain(readSettings(raw)), plain(D), JSON.stringify(raw) ?? String(raw));
  }
  const evil = { v: 1, get gapS(): number { throw new Error('boom'); } };
  assert.deepEqual(plain(readSettings(evil)), plain(D));
});

test('read: a valid document is read back', () => {
  const doc = { v: 2, tier: 4, weather: 'dark', visible: false, anchor: 'bl', offsetX: 10, offsetY: 20, widthPx: 400, density: 'compact', gapS: 30, autoRooms: false, chord: 'Ctrl+Alt+K',
    display: { id: 2779098405, x: -1920, y: -120, width: 1920, height: 1080 }, opacity: 20 };
  assert.deepEqual(plain(readSettings(doc)), doc);
});

test('gapS: whole seconds, clamped to 6-60, garbage reads as 15', () => {
  assert.deepEqual(SETTINGS_LIMITS.gapS, [6, 60]);
  const g = (x: unknown): number => readSettings({ v: 1, gapS: x }).gapS;
  assert.equal(g(6), 6);
  assert.equal(g(60), 60);
  assert.equal(g(5), 6);
  assert.equal(g(0), 6);
  assert.equal(g(-9), 6);
  assert.equal(g(61), 60);
  assert.equal(g(1e9), 60);
  assert.equal(g(20.6), 21);
  for (const bad of ['30', null, NaN, Infinity, -Infinity, {}, [], true, undefined]) assert.equal(g(bad), 15, String(bad));
});

test('tier: 0-6 whole, clamped; null or garbage is unpicked', () => {
  const t = (x: unknown): unknown => readSettings({ v: 1, tier: x }).tier;
  for (let i = 0; i <= 6; i++) assert.equal(t(i), i);
  assert.equal(t(7), 6);
  assert.equal(t(-1), 0);
  assert.equal(t(2.6), 3);
  assert.equal(t(null), null);
  for (const bad of ['3', NaN, Infinity, {}, [], true, undefined]) assert.equal(t(bad), null, String(bad));
});

test('weather: one of the five, else unpicked', () => {
  for (const w of WEATHERS) assert.equal(readSettings({ v: 1, weather: w }).weather, w);
  for (const bad of ['Dark', 'rain', '', 3, null, {}, undefined, '__proto__']) assert.equal(readSettings({ v: 1, weather: bad }).weather, null, String(bad));
});

test('chord: the host grammar, else none', () => {
  for (const ok of ['Control+Alt+Shift+N', 'ctrl+alt+k', 'F5', 'Num5', 'Alt+7', 'Shift+F24']) assert.ok(isChord(ok), ok);
  for (const bad of ['', 'N', '5', 'Super+N', 'Ctrl+Ctrl+N', 'Ctrl+N+M', 'Ctrl', 'Ctrl+F25', `Ctrl+${'A'.repeat(70)}`, 3, null, {}]) {
    assert.equal(isChord(bad), false, String(bad));
    assert.equal(readSettings({ v: 1, chord: bad }).chord, '', String(bad));
  }
});

test('chord: an empty chord is the removed state; a document without a chord field has no chord (there is no default)', () => {
  assert.equal(readSettings({ v: 2, chord: '' }).chord, '');
  assert.equal(readSettings({ v: 2, chord: 'Alt+K' }).chord, 'Alt+K');
  assert.equal(readSettings({ v: 2, tier: 3 }).chord, '');
  assert.equal(readSettings({ v: 1, gapS: 20 }).chord, '');
  assert.equal(readSettings({ v: 2, chord: 'Control+Alt+Shift+N' }).chord, 'Control+Alt+Shift+N', 'a stored chord is kept');
  assert.equal(readSettings(null).chord, '', 'no document at all is a fresh install');
  assert.equal(readSettings({ v: 9, tier: 3 }).chord, '', 'a stranger document is a fresh install');
  const cur = readSettings({ v: 2, chord: 'Alt+K' });
  assert.equal(patchSettings(cur, { chord: '' }).chord, '', 'a patch can remove it');
  assert.equal(patchSettings(cur, { chord: 'Super+N' }).chord, 'Alt+K', 'a bad patch keeps it');
  assert.equal(patchSettings(readSettings(null), { tier: 2 }).chord, '', 'a patch without a chord field does not bring the old default back');
});

test('chord: a bare F is not a free key (the host wants F1-F24 or Num0-Num9)', () => {
  for (const bad of ['F', 'f', 'Num', 'NUM', 'F0', 'F25']) {
    assert.equal(isChord(bad), false, bad);
    assert.equal(readSettings({ v: 1, chord: bad }).chord, '', bad);
  }
  for (const ok of ['F5', 'f12', 'F24', 'Num5', 'num0', 'NUM9', 'Control+F', 'Alt+F']) assert.ok(isChord(ok), ok);
});

test('other fields: clamped, unknown values default, unknown members never carried', () => {
  const r = readSettings({ v: 1, anchor: 'zz', density: 'x', visible: 'yes', autoRooms: 1, widthPx: 9999, offsetX: -5, offsetY: 99999, name: 'Alice', characterId: 7, key: 'abc' });
  assert.deepEqual(plain(r), { ...plain(D), widthPx: SETTINGS_LIMITS.widthPx[1], offsetX: 0, offsetY: SETTINGS_LIMITS.offsetY[1] });
  assert.deepEqual(Object.keys(r).sort(), Object.keys(D).sort());
});

test('patch: valid fields apply, invalid change nothing, v never patched, non-objects change nothing', () => {
  const cur = patchSettings(D, { gapS: 30, tier: 5, weather: 'gamma' });
  assert.equal(cur.gapS, 30);
  assert.equal(cur.tier, 5);
  assert.equal(cur.weather, 'gamma');
  const n = patchSettings(cur, { gapS: 'x', weather: 'rain', chord: 'Super+N', v: 9, name: 'Bob' });
  assert.deepEqual(plain(n), plain(cur));
  assert.equal(patchSettings(cur, { tier: null }).tier, null);
  assert.equal(patchSettings(cur, { gapS: 2 }).gapS, 6);
  for (const junk of [null, undefined, 'x', 3, [], [['gapS', 40]]]) assert.deepEqual(plain(patchSettings(cur, junk)), plain(cur));
});

test('migration: a stored v 1 document reads as v 2 on the primary display at full opacity, and places the overlay on the same rect', () => {
  const old = { v: 1, tier: 4, weather: 'dark', visible: false, anchor: 'tr', offsetX: 24, offsetY: 96, widthPx: 520, density: 'compact', gapS: 30, autoRooms: false, chord: 'Ctrl+Alt+K' };
  const s = readSettings(old);
  assert.deepEqual(plain(s), { ...old, v: 2, display: null, opacity: 100 });
  assert.equal(s.anchor, 'tr', 'a stored overlay keeps its corner (the new default is tl)');
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  for (const o of [old, { ...old, anchor: 'bl', offsetX: 0, offsetY: 8192, widthPx: 560 }]) {
    const r = readSettings(o), place = { anchor: o.anchor as 'tr', offsetX: o.offsetX, offsetY: o.offsetY, widthPx: o.widthPx };
    assert.deepEqual(placeOverlay(r, 300, wa), placeOverlay(place, 300, wa));
  }
  assert.equal(readSettings({ ...old, opacity: 50 }).opacity, 50);
});

test('opacity: whole 20-100, clamped and rounded; a wrong type reads as 100', () => {
  assert.deepEqual(SETTINGS_LIMITS.opacity, [20, 100]);
  const r = (x: unknown): number => readSettings({ v: 2, opacity: x }).opacity;
  assert.equal(r(19), 20);
  assert.equal(r(101), 100);
  assert.equal(r(20.5), 21);
  assert.equal(r(60), 60);
  for (const x of ['60', NaN, Infinity, null, true, {}]) assert.equal(r(x), 100, String(x));
});

test('display: an id and whole bounds with a positive size, else null (the primary display)', () => {
  const good = { id: 7, x: -1920, y: 0, width: 1920, height: 1080 };
  const r = (x: unknown): unknown => readSettings({ v: 2, display: x }).display;
  assert.deepEqual(r(good), good);
  assert.ok(Object.isFrozen(r(good)));
  assert.deepEqual(r({ ...good, x: -1920.4, width: 1919.6 }), { ...good, x: -1920, width: 1920 });
  assert.deepEqual(r({ ...good, extra: 'Pilot Alpha' }), good, 'an unknown member is not carried');
  const bad: unknown[] = [undefined, 'display', 7, [good], { ...good, id: '7' }, { ...good, id: NaN }, { ...good, x: Infinity }, { ...good, y: null },
    { ...good, width: 0 }, { ...good, height: -1 }, { ...good, width: '1920' }, { x: 0, y: 0, width: 1, height: 1 }];
  for (const x of bad) assert.equal(r(x), null, JSON.stringify(x) ?? String(x));
  assert.equal(readSettings({ v: 2, display: { get id(): number { throw new Error('boom'); } } }).display, null);
});

test('patch: a display is set and cleared, a bad display keeps the current one', () => {
  const d = { id: 2, x: 1920, y: 0, width: 2560, height: 1440 };
  const set = patchSettings(D, { display: d });
  assert.deepEqual(set.display, d);
  assert.deepEqual(patchSettings(set, { display: { ...d, width: 0 } }).display, d);
  assert.deepEqual(patchSettings(set, { widthPx: 400 }).display, d);
  assert.equal(patchSettings(set, { display: null }).display, null);
  assert.equal(patchSettings(set, { opacity: 19 }).opacity, 20);
  assert.equal(patchSettings(set, { opacity: 'x' }).opacity, 100);
  assert.equal(patchSettings(set, { v: 7 }).v, 2, 'v is never patched');
});
