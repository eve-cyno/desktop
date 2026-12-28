import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANNEL, MAX_LABEL, MAX_ROWS, isToMain, isToOverlay, toBusRow, type OverlayRow } from '../src/logic/bus.js';
import { cleanName } from '../src/logic/labels.js';
import type { RowView } from '../src/logic/rows.js';

const row = (o: Partial<OverlayRow> = {}): OverlayRow => ({
  key: 'a'.repeat(32), label: 'Client 1', state: 'mining', word: 'Mining', cycle: '38 s / 61 s', cycleP: 62, late: false, rate: '1,240',
  holdPct: '~88%', holdNote: '~2 h 08 min', holdP: 88, hull: true, est: true, ...o,
});
const rows = (r: unknown[] = [row()], logFound: unknown = true): unknown => ({ t: 'rows', logFound, rows: r });

test('the channel name is versioned', () => assert.equal(CHANNEL, 'dev.evecyno.miningoverlay/v1'));

test('toOverlay: config, rows and state accept the exact shapes only', () => {
  assert.ok(isToOverlay({ t: 'config', density: 'compact', unit: 'min', scheme: 'light', opacity: 60 }));
  assert.ok(isToOverlay(rows()));
  assert.ok(isToOverlay(rows([], false)));
  assert.ok(isToOverlay({ t: 'state', hidden: true }));
  for (const bad of [
    null, 5, 'x', [], {}, { t: 'nope' },
    { t: 'config', density: 'compact', unit: 'min', opacity: 100 },
    { t: 'config', density: 'compact', unit: 'min', scheme: 'dark' },
    { t: 'config', density: 'wide', unit: 'min', scheme: 'dark', opacity: 100 },
    { t: 'config', density: 'compact', unit: 'sec', scheme: 'dark', opacity: 100 },
    { t: 'config', density: 'compact', unit: 'min', scheme: 'blue', opacity: 100 },
    { t: 'config', density: 'compact', unit: 'min', scheme: 'dark', opacity: 100, extra: 1 },
    { t: 'config', density: 'compact', unit: 'min', scheme: 'dark', opacity: 19 },
    { t: 'config', density: 'compact', unit: 'min', scheme: 'dark', opacity: 101 },
    { t: 'config', density: 'compact', unit: 'min', scheme: 'dark', opacity: 50.5 },
    { t: 'config', density: 'compact', unit: 'min', scheme: 'dark', opacity: '60' },
    { t: 'state', hidden: 'yes' }, { t: 'state' }, { t: 'state', hidden: true, x: 1 },
    { t: 'rows', rows: [] }, { t: 'rows', logFound: 1, rows: [] }, { t: 'rows', logFound: true, rows: {} }, { t: 'rows', logFound: true, rows: [], extra: 1 },
  ]) assert.equal(isToOverlay(bad), false, JSON.stringify(bad));
});

test('toOverlay: move carries on and the free edge of the width grip, nothing else', () => {
  assert.ok(isToOverlay({ t: 'move', on: true, grip: 'left' }));
  assert.ok(isToOverlay({ t: 'move', on: false, grip: 'right' }));
  assert.ok(isToOverlay({ t: 'config', density: 'normal', unit: 'h', scheme: 'dark', opacity: 20 }));
  for (const bad of [
    { t: 'move' }, { t: 'move', on: true }, { t: 'move', grip: 'left' }, { t: 'move', on: 1, grip: 'left' }, { t: 'move', on: true, grip: 'top' },
    { t: 'move', on: true, grip: 'left', extra: 1 }, { t: 'move', on: true, grip: 'left', x: 5 },
  ]) assert.equal(isToOverlay(bad), false, JSON.stringify(bad));
});

test('toOverlay: a prototype other than Object.prototype is refused', () => {
  const o = Object.create({ t: 'state' }) as Record<string, unknown>;
  o.hidden = true;
  assert.equal(isToOverlay(o), false);
  assert.equal(isToOverlay(Object.assign(Object.create(null), { t: 'state', hidden: true })), false);
});

test('toOverlay: every row field is checked, an extra or a missing field fails', () => {
  assert.ok(isToOverlay(rows([row({ state: 'full' }), row({ key: 'b'.repeat(32), hull: false, holdPct: '', holdNote: 'Hull not set', holdP: 0 })])));
  const bad: unknown[] = [
    row({ key: '' }), row({ key: 'k'.repeat(129) }), row({ state: 'busy' as never }), row({ cycleP: 101 }), row({ cycleP: -1 }), row({ cycleP: 1.5 }),
    row({ holdP: Number.NaN }), row({ holdP: 101 }), row({ late: 1 as never }), row({ hull: 'y' as never }), row({ est: 0 as never }),
    row({ label: 'x'.repeat(65) }), row({ cycle: 'x'.repeat(65) }), row({ word: 5 as never }), row({ rate: 'x'.repeat(33) }),
    { ...row(), extra: 1 }, (({ est: _e, ...r }) => r)(row()), null, 7, [],
  ];
  for (const b of bad) assert.equal(isToOverlay(rows([b])), false, JSON.stringify(b));
  assert.equal(isToOverlay(rows([row(), row()])), false, 'a duplicate key');
  assert.equal(isToOverlay(rows(Array.from({ length: MAX_ROWS + 1 }, (_, i) => row({ key: `k${i}` })))), false);
  assert.ok(isToOverlay(rows(Array.from({ length: MAX_ROWS }, (_, i) => row({ key: `k${i}` })))));
  // eslint-disable-next-line no-sparse-arrays
  assert.equal(isToOverlay(rows([, row()])), false, 'a hole in the array');
});

test('the label is capped in code points, as the labels module cuts a name: 64 astral characters pass, 65 do not', () => {
  const astral = '\u{1D538}';   // two UTF-16 units each
  assert.equal(MAX_LABEL, 64);
  const name = cleanName(astral.repeat(MAX_LABEL + 6));
  assert.equal(name, astral.repeat(MAX_LABEL), 'the labels module cuts at 64 code points');
  assert.ok(isToOverlay(rows([row({ label: name! })])), 'what the labels module gives passes the bus');
  assert.equal(isToOverlay(rows([row({ label: astral.repeat(MAX_LABEL + 1) })])), false);
  assert.ok(isToOverlay(rows([row({ label: 'x'.repeat(MAX_LABEL) })])));
});

test('toMain: drag carries the phase, what is dragged and a whole screen point within 1e6; done is bare', () => {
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

test('toMain: hello and size', () => {
  assert.ok(isToMain({ t: 'hello' }));
  assert.ok(isToMain({ t: 'size', height: 240 }));
  for (const bad of [null, [], {}, { t: 'hello', x: 1 }, { t: 'size' }, { t: 'size', height: 0 }, { t: 'size', height: 1.5 }, { t: 'size', height: -3 }, { t: 'size', height: 1e9 }, { t: 'size', height: '9' }, { t: 'size', height: 9, x: 1 }, { t: 'bye' }])
    assert.equal(isToMain(bad), false, JSON.stringify(bad));
});

test('toBusRow: a RowView plus its label, the estimate flag on, nothing else carried', () => {
  const v: RowView = { key: 'k1', state: 'stalled', word: 'Stalled', cycle: '2 m 40 s / 61 s', cycleP: 100, late: false, rate: '410', holdPct: '~31%', holdNote: 'paused', holdP: 31, hull: true, unknownOre: true };
  const b = toBusRow(v, 'Aldra');
  assert.deepEqual(b, { key: 'k1', label: 'Aldra', state: 'stalled', word: 'Stalled', cycle: '2 m 40 s / 61 s', cycleP: 100, late: false, rate: '410', holdPct: '~31%', holdNote: 'paused', holdP: 31, hull: true, est: true });
  assert.ok(isToOverlay(rows([b])));
});
