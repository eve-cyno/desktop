import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANNEL, isToBadge, isToMain, isToOverlay } from '../src/bus.js';
import { defaultProfile } from '../src/logic/profile.js';
import { v1, KEYS } from './fixtures.js';

const settings = { snap: true, zoomOnHover: false, zoomFactor: 4, hideDelayMs: 300 };
const rect = { x: 0, y: 0, width: 320, height: 180 };

test('bus guards refuse foreign messages', () => { assert.ok(!isToMain({ t: 'placed', overlayKey: 'x' })); assert.ok(isToMain({ t: 'hello', overlayKey: 'login:1' })); });
test('channel name', () => assert.equal(CHANNEL, 'dev.evecyno.multiclient/v1'));
test('isToMain accepts every shape', () => {
  assert.ok(isToMain({ t: 'placed', overlayKey: KEYS[0], bounds: rect }));
  assert.ok(isToMain({ t: 'toggleSkip', overlayKey: 'login:64' }));
  assert.ok(isToMain({ t: 'error', overlayKey: KEYS[1], code: 'no-window' }));
});
test('isToMain refuses bad fields, extras and non-plain values', () => {
  const bad: unknown[] = [null, undefined, 5, 'hello', [], [{ t: 'hello' }], {}, { t: 'nope' }, { t: 'hello' }, { t: 'hello', overlayKey: 'login:65' },
    { t: 'hello', overlayKey: 'login:1', extra: 1 },
    { t: 'placed', overlayKey: 'login:1', bounds: { ...rect, width: NaN } }, { t: 'placed', overlayKey: 'login:1', bounds: { ...rect, x: Infinity } },
    { t: 'placed', overlayKey: 'login:1', bounds: { ...rect, width: -1 } }, { t: 'placed', overlayKey: 'login:1', bounds: { ...rect, extra: 1 } }, { t: 'placed', overlayKey: 'login:1', bounds: [] },
    { t: 'error', overlayKey: 'login:1', code: 'x'.repeat(100000) }, { t: 'error', overlayKey: 'login:1', code: 5 }, { t: 'error', overlayKey: 'login:1', code: '' },
    Object.create({ t: 'hello', overlayKey: 'login:1' }), Object.assign(Object.create({ t: 'hello' }), { overlayKey: 'login:1' }),
    Object.assign(Object.create(null), { t: 'hello', overlayKey: 'login:1' }),
    JSON.parse('{"__proto__":{"t":"hello"},"overlayKey":"login:1"}'), JSON.parse('{"t":"hello","overlayKey":"login:1","__proto__":{"a":1}}')];
  for (const m of bad) assert.ok(!isToMain(m), JSON.stringify(m));
});
test('isToOverlay accepts every shape', () => {
  assert.ok(isToOverlay({ t: 'config', profile: v1(), settings, skipped: [KEYS[0]] }));
  assert.ok(isToOverlay({ t: 'config', profile: defaultProfile('p1', 'D'), settings, skipped: [] }));
  assert.ok(isToOverlay({ t: 'bind', overlayKey: 'login:2', windowId: 7, name: 'Pilot' }));
  assert.ok(isToOverlay({ t: 'bind', overlayKey: KEYS[0], windowId: null, name: null }));
  assert.ok(isToOverlay({ t: 'state', activeWindowId: null, hidden: false }));
});
test('isToOverlay refuses bad fields', () => {
  const bad: unknown[] = [null, [], { t: 'config' }, { t: 'config', profile: { ...v1(), extra: 1 }, settings, skipped: [] }, { t: 'config', profile: {}, settings, skipped: [] },
    { t: 'config', profile: v1(), settings: { ...settings, zoomFactor: 99 }, skipped: [] }, { t: 'config', profile: v1(), settings: { ...settings, hideDelayMs: NaN }, skipped: [] },
    { t: 'config', profile: v1(), settings: { ...settings, extra: 1 }, skipped: [] }, { t: 'config', profile: v1(), settings, skipped: 'x' }, { t: 'config', profile: v1(), settings, skipped: ['nope'] },
    { t: 'config', profile: v1(), settings, skipped: Array(65).fill(KEYS[0]) },
    { t: 'bind', overlayKey: 'login:0', windowId: 1, name: null }, { t: 'bind', overlayKey: 'login:1', windowId: 1.5, name: null }, { t: 'bind', overlayKey: 'login:1', windowId: -1, name: null },
    { t: 'bind', overlayKey: 'login:1', windowId: 1, name: 'x'.repeat(100000) }, { t: 'bind', overlayKey: 'login:1', windowId: 1 },
    { t: 'state', activeWindowId: 'a', hidden: false }, { t: 'state', activeWindowId: 1, hidden: 0 }, { t: 'state', activeWindowId: 1, hidden: false, x: 1 },
    Object.create({ t: 'state', activeWindowId: null, hidden: false })];
  for (const m of bad) assert.ok(!isToOverlay(m), JSON.stringify(m));
});
test('a message for one side is not accepted by the other', () => {
  assert.ok(!isToOverlay({ t: 'hello', overlayKey: 'login:1' }));
  assert.ok(!isToMain({ t: 'state', activeWindowId: null, hidden: false }));
});

test('isToOverlay accepts place and refuses its bad shapes', () => {
  const ok = { t: 'place', overlayKey: KEYS[0], bounds: rect };
  assert.ok(isToOverlay(ok));
  assert.ok(isToOverlay({ ...ok, overlayKey: 'login:3', bounds: { x: -1920, y: -200, width: 4096, height: 4096 } }));
  const bad: unknown[] = [
    { t: 'place' }, { t: 'place', overlayKey: KEYS[0] }, { t: 'place', bounds: rect }, { ...ok, overlayKey: 'login:65' }, { ...ok, overlayKey: 'nope' },
    { ...ok, extra: 1 }, { ...ok, bounds: { ...rect, extra: 1 } }, { ...ok, bounds: [] }, { ...ok, bounds: null }, { ...ok, bounds: { ...rect, width: NaN } },
    { ...ok, bounds: { ...rect, x: Infinity } }, { ...ok, bounds: { ...rect, width: 0 } }, { ...ok, bounds: { ...rect, height: -5 } },
    { ...ok, bounds: { ...rect, width: 31 } }, { ...ok, bounds: { ...rect, height: 17 } }, { ...ok, bounds: { ...rect, width: 4097 } }, { ...ok, bounds: { ...rect, height: 4097 } },
    { ...ok, bounds: { ...rect, x: '1' } }, Object.create(ok),
  ];
  for (const m of bad) assert.ok(!isToOverlay(m), JSON.stringify(m));
  assert.ok(!isToMain(ok), 'place is not a message to main');
});

// status: one per thumbnail, the chip's times are already on this PC's clock
const st = (chip: object | null, more: unknown = [], over: object = {}) => ({ t: 'status', overlayKey: KEYS[0], view: { level: 'alert', frame: 'alert', chip, more, late: false, ...over } });
const tackled = { id: 'tackled', level: 'alert', since: 1_793_000_000_000, until: 1_793_000_012_000, tackle: 'scramble' };
test('bus: status round-trips', () => {
  const ok: unknown[] = [
    st(null, [], { level: 'none', frame: 'none' }),
    st(tackled, ['attack', 'miningStopped']),
    st({ id: 'attack', level: 'alert', since: 5, dpsIn: 120 }),
    st({ id: 'attack', level: 'alert', since: 5, dpsIn: 120, repIn: 80 }),
    st({ id: 'jammed', level: 'attention', since: 5, until: 25 }, ['quiet'], { level: 'attention', frame: 'attention' }),
    st({ id: 'miningStopped', level: 'attention', since: 5, reason: 'HoldFull', lastVolley: 3 }, [], { frame: 'attention' }),
    st({ id: 'miningStopped', level: 'attention', since: 5, reason: 'TargetLost' }),
    st({ id: 'miningStalled', level: 'attention', since: 5, expectedMs: 94_000, lastVolley: -1e13 }),
    st({ id: 'miningStalled', level: 'attention', since: 5 }),
    st({ id: 'repaired', level: 'info', since: 5, repIn: 80 }),
    st({ id: 'miningActive', level: 'ok', since: 5, expectedMs: 3_600_000, lastVolley: 1e13 }, [], { late: true }),
    st({ id: 'quiet', level: 'info', since: 5 }),
    st({ id: 'unsupported', level: 'info', since: 5 }),
    st({ id: 'attack', level: 'alert', since: 5, dpsIn: 1e7, repIn: 0 }),
    st(tackled, ['attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired', 'miningActive', 'quiet', 'unsupported']),
  ];
  for (const m of ok) assert.ok(isToOverlay(m), JSON.stringify(m));
  assert.ok(!isToMain(ok[0]), 'status is not a message to main');
});
test('bus: an extra key, an unknown chip id, NaN dps or 9 ids in more are refused', () => {
  const nine = ['tackled', 'attack', 'jammed', 'miningStopped', 'miningStalled', 'repaired', 'miningActive', 'quiet', 'unsupported'];
  const att = { id: 'attack', level: 'alert', since: 5, dpsIn: 120 };
  const bad: unknown[] = [
    { ...st(tackled), extra: 1 }, { ...st(tackled), view: { ...st(tackled).view, extra: 1 } }, { ...st(tackled), overlayKey: 'nope' }, { t: 'status', overlayKey: KEYS[0] },
    { t: 'status', overlayKey: KEYS[0], view: null }, { t: 'status', overlayKey: KEYS[0], view: [] },
    st({ ...tackled, extra: 1 }), st({ ...tackled, id: 'nope' }), st({ ...tackled, id: 5 }), st({ ...tackled, level: 'info' }), st({ ...tackled, level: 'loud' }),
    st({ ...tackled, since: NaN }), st({ ...tackled, since: Infinity }), st({ ...tackled, since: 1.0001e13 }), st({ ...tackled, since: '5' }), st({ ...tackled, until: 1.1e13 }), st({ ...tackled, until: undefined }),
    st({ ...tackled, tackle: 'jam' }), st({ id: 'tackled', level: 'alert', since: 5 }),
    st({ ...att, dpsIn: NaN }), st({ ...att, dpsIn: -1 }), st({ ...att, dpsIn: 1e7 + 1 }), st({ ...att, dpsIn: Infinity }), st({ ...att, repIn: NaN }), st({ ...att, repIn: -0.5 }), st({ ...att, repIn: 1e7 + 1 }),
    st({ id: 'attack', level: 'alert', since: 5 }), st({ ...att, reason: 'HoldFull' }), st({ ...att, tackle: 'scramble' }),
    st({ id: 'jammed', level: 'attention', since: 5, dpsIn: 1 }), st({ id: 'quiet', level: 'info', since: 5, until: 6 }), st({ id: 'repaired', level: 'info', since: 5 }),
    st({ id: 'miningStalled', level: 'attention', since: 5, expectedMs: 3_600_001 }), st({ id: 'miningStalled', level: 'attention', since: 5, expectedMs: -1 }),
    st({ id: 'miningActive', level: 'ok', since: 5, expectedMs: NaN }), st({ id: 'miningStalled', level: 'attention', since: 5, lastVolley: 2e13 }),
    st({ id: 'miningStopped', level: 'attention', since: 5 }), st({ id: 'miningStopped', level: 'attention', since: 5, reason: 'Full' }), st({ id: 'miningStopped', level: 'attention', since: 5, reason: 'HoldFull', expectedMs: 1 }),
    st(tackled, nine), st(tackled, [...nine.slice(1), 'attack']), st(tackled, ['attack', 'attack']), st(tackled, ['nope']), st(tackled, [5]), st(tackled, 'attack'), st(tackled, ['tackled']),
    st(null, ['attack']), st(tackled, [], { level: 'busy' }), st(tackled, [], { frame: 'red' }), st(tackled, [], { late: 'no' }), st(tackled, [], { late: undefined }),
    Object.create(st(tackled)), { ...st(tackled), view: Object.create(st(tackled).view) },
  ];
  for (const m of bad) assert.ok(!isToOverlay(m), JSON.stringify(m));
});

// Small cases of the guard
test('bus: a sparse array is refused (a hole is not an element)', () => {
  // eslint-disable-next-line no-sparse-arrays
  const holes: unknown[] = [[,], ['attack', , 'jammed'], new Array(2)];
  for (const more of holes) assert.ok(!isToOverlay(st(tackled, more)), JSON.stringify(more));
  for (const skipped of holes) assert.ok(!isToOverlay({ t: 'config', profile: v1(), settings, skipped }), 'config skipped');
  assert.ok(isToOverlay(st(tackled, ['attack', 'jammed'])), 'a dense one still passes');
});
test('bus: an own __proto__ or constructor key is refused anywhere in a status', () => {
  const att = { id: 'attack', level: 'alert', since: 5, dpsIn: 120 };
  const withKey = (o: object, k: string): object => JSON.parse(JSON.stringify(o).slice(0, -1) + `,${JSON.stringify(k)}:{"a":1}}`);
  for (const k of ['__proto__', 'constructor']) {
    assert.ok(!isToOverlay(withKey(st(att), k)), `message ${k}`);
    assert.ok(!isToOverlay({ ...st(att), view: withKey(st(att).view, k) }), `view ${k}`);
    assert.ok(!isToOverlay(st(withKey(att, k))), `chip ${k}`);
  }
  // as ids in `more`, and as the chip id
  assert.ok(!isToOverlay(st(att, ['__proto__'])));
  assert.ok(!isToOverlay(st(att, ['constructor'])));
  assert.ok(!isToOverlay(st({ ...att, id: '__proto__' })));
  assert.ok(!isToOverlay(st({ ...att, id: 'constructor' })));
});
test('bus: until and lastVolley accept exactly +-1e13 and refuse anything beyond', () => {
  const stalled = (extra: object) => st({ id: 'miningStalled', level: 'attention', since: 5, ...extra });
  for (const v of [-1e13, 1e13, 0]) {
    assert.ok(isToOverlay(st({ ...tackled, until: v })), `until ${v}`);
    assert.ok(isToOverlay(stalled({ lastVolley: v })), `lastVolley ${v}`);
    assert.ok(isToOverlay(st({ id: 'miningStopped', level: 'attention', since: 5, reason: 'HoldFull', lastVolley: v })), `stopped lastVolley ${v}`);
    assert.ok(isToOverlay(st({ id: 'jammed', level: 'attention', since: 5, until: v })), `jammed until ${v}`);
  }
  for (const v of [1e13 + 1, -1e13 - 1, 1.0000001e13, Infinity, -Infinity, NaN]) {
    assert.ok(!isToOverlay(st({ ...tackled, until: v })), `until ${v}`);
    assert.ok(!isToOverlay(stalled({ lastVolley: v })), `lastVolley ${v}`);
    assert.ok(!isToOverlay(st({ id: 'miningStopped', level: 'attention', since: 5, reason: 'HoldFull', lastVolley: v })), `stopped lastVolley ${v}`);
  }
});
test('bus: the compact repaired chip (rate only) round-trips, with its limits', () => {
  const rep = (extra: object = {}) => st({ id: 'repaired', level: 'info', since: 5, repIn: 80, ...extra }, [], { level: 'info', frame: 'none' });
  assert.ok(isToOverlay(rep()));
  assert.ok(isToOverlay(rep({ repIn: 0 })));
  assert.ok(isToOverlay(rep({ repIn: 1e7 })));
  assert.ok(isToOverlay(st(tackled, ['repaired'])));
  assert.ok(isToOverlay(st({ id: 'attack', level: 'alert', since: 5, dpsIn: 10 }, ['repaired', 'miningActive'])));
  for (const extra of [{ repIn: 1e7 + 1 }, { repIn: -1 }, { repIn: NaN }, { repIn: undefined }, { dpsIn: 5 }, { until: 6 }, { lastVolley: 6 }, { level: 'alert' }]) {
    assert.ok(!isToOverlay(rep(extra)), JSON.stringify(extra));
  }
  assert.ok(!isToOverlay(st({ id: 'repaired', level: 'info', since: 5 })), 'repIn is required');
});

// ---- status looks: the badge overlay's messages -------------------------------------------------------------------------------------------
test('bus: bhello (badge page to main) round-trips and refuses bad shapes', () => {
  assert.ok(isToMain({ t: 'bhello', overlayId: 7 }));
  const bad: unknown[] = [{ t: 'bhello' }, { t: 'bhello', overlayId: -1 }, { t: 'bhello', overlayId: 1.5 }, { t: 'bhello', overlayId: '7' }, { t: 'bhello', overlayId: 7, extra: 1 },
    { t: 'bhello', overlayId: NaN }, { t: 'bhello', overlayId: null }, Object.create({ t: 'bhello', overlayId: 7 })];
  for (const m of bad) assert.ok(!isToMain(m), JSON.stringify(m));
  assert.ok(!isToOverlay({ t: 'bhello', overlayId: 7 }));
});
test('bus: bbind, bstatus and bhover reach the badge page only, with exact shapes', () => {
  const view = { level: 'alert', frame: 'alert', chip: tackled, more: ['attack'], late: false };
  const ok: unknown[] = [{ t: 'bbind', overlayKey: KEYS[0], overlayId: 9 }, { t: 'bbind', overlayKey: 'login:1', overlayId: 9 }, { t: 'bbind', overlayKey: KEYS[0], overlayId: null },
    { t: 'bstatus', overlayKey: KEYS[0], view }, { t: 'bhover', overlayKey: KEYS[0], hover: true }, { t: 'bhover', overlayKey: KEYS[0], hover: false },
    { t: 'config', profile: v1(), settings, skipped: [KEYS[0]] }];
  for (const m of ok) assert.ok(isToBadge(m), JSON.stringify(m));
  for (const m of ok.slice(0, 6)) { assert.ok(!isToOverlay(m), `the thumbnail page does not take ${JSON.stringify(m)}`); assert.ok(!isToMain(m)); }
  const bad: unknown[] = [null, [], 5, { t: 'bbind' }, { t: 'bbind', overlayKey: KEYS[0] }, { t: 'bbind', overlayKey: 'nope', overlayId: 9 }, { t: 'bbind', overlayKey: KEYS[0], overlayId: -2 },
    { t: 'bbind', overlayKey: KEYS[0], overlayId: 9, name: 'x' }, { t: 'bbind', overlayKey: KEYS[0], overlayId: 9.5 },
    { t: 'bstatus', overlayKey: KEYS[0] }, { t: 'bstatus', overlayKey: KEYS[0], view: { ...view, extra: 1 } }, { t: 'bstatus', overlayKey: KEYS[0], view: { ...view, chip: { id: 'tackled' } } },
    { t: 'bstatus', overlayKey: 'x', view }, { t: 'bstatus', overlayKey: KEYS[0], view, extra: 1 }, { t: 'bstatus', overlayKey: KEYS[0], view: null },
    { t: 'bhover', overlayKey: KEYS[0] }, { t: 'bhover', overlayKey: KEYS[0], hover: 1 }, { t: 'bhover', overlayKey: KEYS[0], hover: true, extra: 1 }, { t: 'bhover', overlayKey: 'x', hover: true },
    { t: 'status', overlayKey: KEYS[0], view }, { t: 'place', overlayKey: KEYS[0], bounds: rect },
    Object.create({ t: 'bhover', overlayKey: KEYS[0], hover: true }), Object.assign(Object.create(null), { t: 'bhover', overlayKey: KEYS[0], hover: true })];
  for (const m of bad) assert.ok(!isToBadge(m), JSON.stringify(m));
});

test('bus: the frame layer takes state, bind and selection with the same exact shapes as the thumbnail page', () => {
  const ok: unknown[] = [{ t: 'state', activeWindowId: 5, hidden: false }, { t: 'state', activeWindowId: null, hidden: true },
    { t: 'bind', overlayKey: KEYS[0], windowId: 5, name: 'Pilot' }, { t: 'bind', overlayKey: 'login:1', windowId: null, name: null },
    { t: 'selection', overlayKey: KEYS[0], selected: true }];
  for (const m of ok) assert.ok(isToBadge(m), JSON.stringify(m));
  const bad: unknown[] = [{ t: 'state', activeWindowId: 5 }, { t: 'state', activeWindowId: -1, hidden: false }, { t: 'state', activeWindowId: 5, hidden: 0 }, { t: 'state', activeWindowId: 5, hidden: false, extra: 1 },
    { t: 'bind', overlayKey: KEYS[0], windowId: 5 }, { t: 'bind', overlayKey: 'x', windowId: 5, name: null }, { t: 'bind', overlayKey: KEYS[0], windowId: 1.5, name: null }, { t: 'bind', overlayKey: KEYS[0], windowId: 5, name: null, extra: 1 },
    { t: 'selection', overlayKey: KEYS[0] }, { t: 'selection', overlayKey: KEYS[0], selected: 1 }, { t: 'selection', overlayKey: 'x', selected: true }, { t: 'selection', overlayKey: KEYS[0], selected: true, extra: 1 },
    Object.create({ t: 'state', activeWindowId: 5, hidden: false })];
  for (const m of bad) assert.ok(!isToBadge(m), JSON.stringify(m));
});

test('bus: bfallback goes to the thumbnail pages with an exact shape', () => {
  assert.ok(isToOverlay({ t: 'bfallback', overlayKey: KEYS[0], on: true }));
  assert.ok(isToOverlay({ t: 'bfallback', overlayKey: 'login:2', on: false }));
  const bad: unknown[] = [{ t: 'bfallback' }, { t: 'bfallback', overlayKey: KEYS[0] }, { t: 'bfallback', overlayKey: KEYS[0], on: 1 }, { t: 'bfallback', overlayKey: 'x', on: true },
    { t: 'bfallback', overlayKey: KEYS[0], on: true, extra: 1 }, Object.create({ t: 'bfallback', overlayKey: KEYS[0], on: true })];
  for (const m of bad) assert.ok(!isToOverlay(m), JSON.stringify(m));
  assert.ok(!isToMain({ t: 'bfallback', overlayKey: KEYS[0], on: true }));
  assert.ok(!isToBadge({ t: 'bfallback', overlayKey: KEYS[0], on: true }));
});

test('bus: bbound goes to the thumbnail pages with an exact shape', () => {
  assert.ok(isToOverlay({ t: 'bbound', overlayKey: KEYS[0], badgeId: 7 }));
  assert.ok(isToOverlay({ t: 'bbound', overlayKey: KEYS[0], badgeId: null }));
  const bad: unknown[] = [{ t: 'bbound' }, { t: 'bbound', overlayKey: KEYS[0] }, { t: 'bbound', overlayKey: KEYS[0], badgeId: -1 }, { t: 'bbound', overlayKey: KEYS[0], badgeId: 1.5 },
    { t: 'bbound', overlayKey: KEYS[0], badgeId: '7' }, { t: 'bbound', overlayKey: 'x', badgeId: 7 }, { t: 'bbound', overlayKey: KEYS[0], badgeId: 7, extra: 1 }, Object.create({ t: 'bbound', overlayKey: KEYS[0], badgeId: 7 })];
  for (const m of bad) assert.ok(!isToOverlay(m), JSON.stringify(m));
  assert.ok(!isToMain({ t: 'bbound', overlayKey: KEYS[0], badgeId: 7 }));
});

test('bus: bslot reaches the badge page only, with an exact shape', () => {
  for (const state of ['live', 'unavailable', 'closed']) assert.ok(isToBadge({ t: 'bslot', overlayKey: KEYS[0], state }), state);
  const bad: unknown[] = [{ t: 'bslot' }, { t: 'bslot', overlayKey: KEYS[0] }, { t: 'bslot', overlayKey: KEYS[0], state: 'open' }, { t: 'bslot', overlayKey: 'x', state: 'live' },
    { t: 'bslot', overlayKey: KEYS[0], state: 'live', extra: 1 }, Object.create({ t: 'bslot', overlayKey: KEYS[0], state: 'live' })];
  for (const m of bad) assert.ok(!isToBadge(m), JSON.stringify(m));
  assert.ok(!isToOverlay({ t: 'bslot', overlayKey: KEYS[0], state: 'live' }));
  assert.ok(!isToMain({ t: 'bslot', overlayKey: KEYS[0], state: 'live' }));
});

test('F2: bconfig is a badge-page message only: isToBadge takes it, isToOverlay does not; extras and a bad skipped list are refused', () => {
  const ok = { t: 'bconfig', profile: v1(), skipped: [KEYS[0]] };
  assert.ok(isToBadge(ok));
  assert.ok(!isToOverlay(ok), 'the thumbnail pages must not act on it');
  for (const m of [{ ...ok, extra: 1 }, { ...ok, skipped: ['nope'] }, { ...ok, profile: {} }, { t: 'bconfig', profile: v1() }]) assert.ok(!isToBadge(m), JSON.stringify(m));
});

test('bus: select (to main) and selection (to overlay) have exact shapes', () => {
  assert.ok(isToMain({ t: 'select', overlayKey: KEYS[0] }));
  assert.ok(isToMain({ t: 'select', overlayKey: 'login:2' }));
  assert.ok(isToOverlay({ t: 'selection', overlayKey: KEYS[0], selected: true }));
  assert.ok(isToOverlay({ t: 'selection', overlayKey: 'login:2', selected: false }));
  const badMain: unknown[] = [{ t: 'select' }, { t: 'select', overlayKey: 'x' }, { t: 'select', overlayKey: KEYS[0], extra: 1 }, Object.create({ t: 'select', overlayKey: KEYS[0] })];
  for (const m of badMain) assert.ok(!isToMain(m), JSON.stringify(m));
  const badOv: unknown[] = [{ t: 'selection' }, { t: 'selection', overlayKey: KEYS[0] }, { t: 'selection', overlayKey: KEYS[0], selected: 1 }, { t: 'selection', overlayKey: 'x', selected: true },
    { t: 'selection', overlayKey: KEYS[0], selected: true, extra: 1 }, Object.create({ t: 'selection', overlayKey: KEYS[0], selected: true })];
  for (const m of badOv) assert.ok(!isToOverlay(m), JSON.stringify(m));
  assert.ok(!isToOverlay({ t: 'select', overlayKey: KEYS[0] }));
  assert.ok(!isToMain({ t: 'selection', overlayKey: KEYS[0], selected: true }));
  assert.ok(isToBadge({ t: 'selection', overlayKey: KEYS[0], selected: true }), 'the frame layer draws the selection ticks');
});

test('gmove and gresize: the dragged selected tile reports steps; a non-integer delta, a huge delta or a wild factor is dropped', () => {
  const k = KEYS[0];
  assert.equal(isToMain({ t: 'gmove', overlayKey: k, dx: -12, dy: 4 }), true);
  assert.equal(isToMain({ t: 'gmove', overlayKey: k, dx: 1.5, dy: 4 }), false);
  assert.equal(isToMain({ t: 'gmove', overlayKey: k, dx: 100001, dy: 0 }), false);
  assert.equal(isToMain({ t: 'gmove', overlayKey: k, dx: 50000, dy: -3 }), true);
  assert.equal(isToMain({ t: 'gmove', overlayKey: k, dx: 1, dy: 1, extra: 1 }), false);
  assert.equal(isToMain({ t: 'gresize', overlayKey: k, factor: 1.25 }), true);
  assert.equal(isToMain({ t: 'gresize', overlayKey: k, factor: 0 }), false);
  assert.equal(isToMain({ t: 'gresize', overlayKey: k, factor: Number.NaN }), false);
  assert.equal(isToMain({ t: 'gresize', overlayKey: k, factor: 50 }), false);
});
