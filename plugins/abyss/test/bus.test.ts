import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANNEL, MAX_ROWS, MAX_SCREEN, isToMain, isToOverlay } from '../src/logic/bus.js';
import type { HudModel, HudRow } from '../src/logic/view.js';

const row = (o: Partial<HudRow> = {}): HudRow => ({
  typeId: 47847, name: 'Sparkneedle Tessella', state: 'active', band: { key: 'last', word: 'Kill last' },
  count: { shown: 4, max: 5, text: 'x4 of 5' }, chips: [{ k: 'rr', label: 'RR', title: 'Remote repair' }],
  damage: 'deals EM, 25 dps', weak: { text: 'weak: explosive', type: 'explosive' }, ramp: null, ...o,
});
const model = (o: Partial<HudModel> = {}): HudModel => ({
  state: 'room', room: { n: 1, mode: 'auto' }, tierChip: { text: 'T4 Raging, Firestorm', set: true },
  weatherLine: 'Firestorm: thermal resist -50 or 70 % for everyone. Deal thermal damage.', partial: null, empty: null, rows: [row()], ...o,
});
const hud = (m: unknown): unknown => ({ t: 'hud', model: m });

test('the channel name is versioned', () => assert.equal(CHANNEL, 'dev.evecyno.abyss/v1'));

test('toOverlay: config, hud and state accept the exact shapes only', () => {
  assert.ok(isToOverlay({ t: 'config', density: 'compact', scheme: 'light', opacity: 60 }));
  assert.ok(isToOverlay(hud(model())));
  assert.ok(isToOverlay({ t: 'state', hidden: true }));
  for (const bad of [
    null, 5, 'x', [], {}, { t: 'nope' }, { t: 'rows', rows: [] },
    { t: 'config', density: 'compact', opacity: 100 }, { t: 'config', density: 'compact', scheme: 'dark' },
    { t: 'config', density: 'wide', scheme: 'dark', opacity: 100 }, { t: 'config', density: 'compact', scheme: 'blue', opacity: 100 },
    { t: 'config', density: 'compact', scheme: 'dark', opacity: 100, extra: 1 }, { t: 'config', density: 'compact', scheme: 'dark', opacity: 100, unit: 'h' },
    { t: 'config', density: 'compact', scheme: 'dark', opacity: 19 }, { t: 'config', density: 'compact', scheme: 'dark', opacity: 101 },
    { t: 'config', density: 'compact', scheme: 'dark', opacity: 50.5 }, { t: 'config', density: 'compact', scheme: 'dark', opacity: '60' },
    { t: 'state', hidden: 'yes' }, { t: 'state' }, { t: 'state', hidden: true, x: 1 },
    { t: 'hud' }, { t: 'hud', model: null }, { t: 'hud', model: model(), extra: 1 },
  ]) assert.equal(isToOverlay(bad), false, JSON.stringify(bad));
});

test('toOverlay: a prototype other than Object.prototype is refused', () => {
  const o = Object.create({ t: 'state' }) as Record<string, unknown>;
  o.hidden = true;
  assert.equal(isToOverlay(o), false);
  assert.equal(isToOverlay(Object.assign(Object.create(null), { t: 'state', hidden: true })), false);
  assert.equal(isToOverlay(hud(Object.assign(Object.create(null), model()))), false);
});

test('hud: every state of the model passes', () => {
  assert.ok(isToOverlay(hud(model({ state: 'nolog', room: null, weatherLine: null, rows: [], empty: { title: 'No game log found', body: 'x' } }))));
  assert.ok(isToOverlay(hud(model({ state: 'norun', room: null, rows: [], empty: { title: 'No Abyssal run yet', body: 'x' } }))));
  assert.ok(isToOverlay(hud(model({ state: 'waiting', room: { n: 3, mode: 'manual' }, rows: [], empty: { title: 'Waiting', body: 'x' }, partial: 'Some log lines were dropped. Counts may be low.' }))));
  assert.ok(isToOverlay(hud(model({ tierChip: { text: 'Tier and weather not set', set: false }, weatherLine: null }))));
});

test('hud: a model field that is missing, extra, wrong-typed or out of range fails', () => {
  const bad: unknown[] = [
    model({ state: 'busy' as never }), { ...model(), extra: 1 }, (({ partial: _p, ...r }) => r)(model()),
    model({ room: { n: 0, mode: 'auto' } }), model({ room: { n: 1.5, mode: 'auto' } }), model({ room: { n: 1, mode: 'x' as never } }),
    model({ room: { n: 1, mode: 'auto', extra: 1 } as never }), model({ room: null }),
    model({ state: 'nolog', room: { n: 1, mode: 'auto' }, rows: [], empty: { title: 't', body: 'b' } }),
    model({ tierChip: { text: 'x'.repeat(65), set: true } }), model({ tierChip: { text: 'x', set: 1 as never } }),
    model({ weatherLine: 5 as never }), model({ weatherLine: 'x'.repeat(301) }), model({ partial: 5 as never }),
    model({ empty: { title: 't', body: 'b' } }), model({ empty: { title: 't' } as never }), model({ empty: { title: 't', body: 'b', x: 1 } as never }),
    model({ state: 'waiting', rows: [], empty: null }), model({ state: 'waiting', rows: [row()], empty: { title: 't', body: 'b' } }),
    model({ state: 'norun', room: null, rows: [row()], empty: { title: 't', body: 'b' } }), model({ state: 'nolog', room: null, rows: [], empty: null }),
    model({ state: 'nolog', room: null, rows: [], partial: 'p', empty: { title: 't', body: 'b' } }), model({ state: 'room', rows: [] }),
    model({ rows: 'x' as never }), model({ rows: {} as never }),
  ];
  for (const b of bad) assert.equal(isToOverlay(hud(b)), false, JSON.stringify(b));
});

test('hud: every row field is checked, an extra or a missing field fails', () => {
  const bad: unknown[] = [
    row({ typeId: 0 }), row({ typeId: 1.5 }), row({ typeId: '1' as never }), row({ name: '' }), row({ name: 'x'.repeat(81) }), row({ name: 5 as never }),
    row({ state: 'busy' as never }), row({ band: { key: 'x' as never, word: 'w' } }), row({ band: { key: 'first', word: 'x'.repeat(33) } }),
    row({ band: { key: 'first', word: 'w', x: 1 } as never }),
    row({ count: { shown: -1, max: 5, text: 'x' } }), row({ count: { shown: 1.5, max: 5, text: 'x' } }), row({ count: { shown: 6, max: 5, text: 'x' } }),
    row({ count: { shown: 1, max: 100000, text: 'x' } }), row({ count: { shown: 1, max: 5, text: 'x'.repeat(33) } }),
    row({ chips: 'x' as never }), row({ chips: [{ k: 'zap' as never, label: 'Z', title: 't' }] }), row({ chips: [{ k: 'rr', label: 'RR', title: 'x'.repeat(41) }] }),
    row({ chips: [{ k: 'rr', label: 'RR', title: 't', x: 1 } as never] }), row({ chips: [{ k: 'rr', label: 'RR', title: 't' }, { k: 'rr', label: 'RR', title: 't' }] }),
    row({ damage: 5 as never }), row({ damage: 'x'.repeat(65) }), row({ weak: { text: 'w', type: 'plasma' as never } }), row({ weak: { text: 'x'.repeat(65), type: null } }),
    row({ ramp: 5 as never }), row({ ramp: 'x'.repeat(65) }),
    { ...row(), extra: 1 }, (({ ramp: _r, ...r }) => r)(row()), null, 7, [],
  ];
  for (const b of bad) assert.equal(isToOverlay(hud(model({ rows: [b as HudRow] }))), false, JSON.stringify(b));
  assert.ok(isToOverlay(hud(model({ rows: [row({ ramp: 'ramps to +50 %', weak: { text: 'even resists', type: null }, state: 'quiet' })] }))));
  assert.ok(isToOverlay(hud(model({ rows: [row({ band: { key: 'unrated', word: 'Unrated' }, chips: [] })] }))));
});

test('hud: no duplicate type id, at most MAX_ROWS rows, no hole in the array', () => {
  assert.equal(isToOverlay(hud(model({ rows: [row(), row()] }))), false);
  const many = (n: number): HudRow[] => Array.from({ length: n }, (_, i) => row({ typeId: 1000 + i }));
  assert.ok(isToOverlay(hud(model({ rows: many(MAX_ROWS) }))));
  assert.equal(isToOverlay(hud(model({ rows: many(MAX_ROWS + 1) }))), false);
  // eslint-disable-next-line no-sparse-arrays
  assert.equal(isToOverlay(hud(model({ rows: [, row()] as never }))), false);
});

test('toMain: hello and size only', () => {
  assert.ok(isToMain({ t: 'hello' }));
  assert.ok(isToMain({ t: 'size', height: 240 }));
  for (const bad of [null, [], {}, { t: 'hello', x: 1 }, { t: 'size' }, { t: 'size', height: 0 }, { t: 'size', height: 1.5 }, { t: 'size', height: -3 }, { t: 'size', height: 1e9 }, { t: 'size', height: '9' }, { t: 'size', height: 9, x: 1 }, { t: 'bye' }])
    assert.equal(isToMain(bad), false, JSON.stringify(bad));
});

test('toOverlay: move carries on and the free edge of the width grip, nothing else', () => {
  assert.ok(isToOverlay({ t: 'move', on: true, grip: 'left' }));
  assert.ok(isToOverlay({ t: 'move', on: false, grip: 'right' }));
  assert.ok(isToOverlay({ t: 'config', density: 'normal', scheme: 'dark', opacity: 20 }));
  for (const bad of [
    { t: 'move' }, { t: 'move', on: true }, { t: 'move', grip: 'left' }, { t: 'move', on: 1, grip: 'left' }, { t: 'move', on: true, grip: 'top' },
    { t: 'move', on: true, grip: 'left', extra: 1 },
  ]) assert.equal(isToOverlay(bad), false, JSON.stringify(bad));
});

test('toMain: drag carries the phase, what is dragged and a whole screen point within 1e6; done is bare', () => {
  assert.equal(MAX_SCREEN, 1_000_000);
  for (const phase of ['start', 'move', 'end']) for (const what of ['move', 'width']) assert.ok(isToMain({ t: 'drag', phase, what, sx: -1920, sy: 1080 }));
  assert.ok(isToMain({ t: 'drag', phase: 'move', what: 'move', sx: 1e6, sy: -1e6 }));
  assert.ok(isToMain({ t: 'done' }));
  const d = { t: 'drag', phase: 'move', what: 'move', sx: 10, sy: 20 };
  for (const bad of [
    { ...d, sx: 1e6 + 1 }, { ...d, sy: -1e6 - 1 }, { ...d, sx: 1.5 }, { ...d, sy: Number.NaN }, { ...d, sx: Infinity }, { ...d, sx: '10' },
    { ...d, phase: 'over' }, { ...d, what: 'height' }, { ...d, extra: 1 }, (({ sy: _y, ...r }) => r)(d), (({ what: _w, ...r }) => r)(d),
    { ...d, rect: { x: 0, y: 0, width: 400, height: 200 } }, { t: 'done', x: 1 }, { t: 'done', on: false },
  ]) assert.equal(isToMain(bad), false, JSON.stringify(bad));
});
