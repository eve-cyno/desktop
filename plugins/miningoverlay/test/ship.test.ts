// ESI ship type (labels and ship type): the host asks the optional scope
// esi-location.read_ship_type.v1 once for the plugin; the plugin reads GET /characters/<id>/ship only for a character whose record has
// the switch on and whose events carry a characterId: on the first event, after each Undock, on turn-on, and never before the last
// answer's expiresAt. The answer is reduced at the edge to ship_type_id; the ship name and the item id are never kept, stored or
// printed. A fake host stands in for the broker: no live ESI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent } from '@eve-cyno/plugin-api';
import { SHIP_SCOPE, ShipTypes, shipPath, shipTypeOf, type ShipPorts } from '../src/logic/ship.js';
import { Store } from '../src/logic/store.js';
import { Driver } from '../src/logic/driver.js';
import { rowView } from '../src/logic/rows.js';
import { FakeStorage } from './fakestorage.js';
import { FakeHost, SCOPE, SHIP_ITEM_ID, SHIP_NAME, clock, consoleSpy, reachable, settle, shipAnswer } from './fakehost.js';
import { ID_A, KEY_A, KEY_B, NAME_A, RETRIEVER, VENTURE, at, noticeAt, run, stopAt, yieldAt } from './fixtures.js';

const KEY_C = '5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a';
const ID_B = 90_000_002;
/** A type outside the hull table (the Capsule). */
const CAPSULE = 670;
/** Another hull of the table (build 3687575). */
const COVETOR = 17476;
const MAX_TIMER = 2 ** 31 - 1;

type Seed = Record<string, unknown>;
interface Setup { host: FakeHost; fs: FakeStorage; c: ReturnType<typeof clock>; store: Store; ship: ShipTypes; changes: string[] }

async function setup(o: { seed?: Seed; host?: FakeHost; fs?: FakeStorage; ports?: (h: FakeHost) => ShipPorts; start?: boolean } = {}): Promise<Setup> {
  const host = o.host ?? new FakeHost();
  const fs = o.fs ?? new FakeStorage(o.seed ?? {});
  const c = clock();
  const store = new Store(fs, { now: () => at(100_000), sleep: async () => {} });
  await store.load();
  const changes: string[] = [];
  const ports = o.ports ? o.ports(host) : { esi: host.esi, permissions: host.permissions, characters: host.characters };
  const ship = new ShipTypes(ports, store, { now: c.now, timers: c, onChange: (k) => changes.push(k) });
  if (o.start !== false) await ship.start();
  return { host, fs, c, store, ship, changes };
}

const ON: Seed = { [`char:${KEY_A}`]: { v: 1, esi: true } };
const y = (s: number, key: string, characterId?: number, replay = false): GameEvent =>
  yieldAt(at(s), 100, 'Veldspar', { key, ...(characterId === undefined ? {} : { characterId }), replay });
const undock = (s: number, key = KEY_A, characterId: number | undefined = ID_A, replay = false): GameEvent =>
  noticeAt(at(s), 'Undock', { key, ...(characterId === undefined ? {} : { characterId }), replay });
async function feed(ship: ShipTypes, ...events: GameEvent[]): Promise<void> { for (const e of events) ship.event(e); await settle(); }

test('the scope and the route are the broker table row: GET /characters/{character_id}/ship, esi-location.read_ship_type.v1', () => {
  assert.equal(SHIP_SCOPE, 'esi-location.read_ship_type.v1');
  assert.equal(SHIP_SCOPE, SCOPE);
  assert.equal(shipPath(ID_A), '/characters/90000001/ship');
});

// ---- when it is called --------------------------------------------------------------------------------------------------------------

test('called only for a record with the switch on and events that carry a characterId', async () => {
  const { host, ship } = await setup({ seed: { ...ON, [`char:${KEY_B}`]: { v: 1, hull: VENTURE }, [`char:${KEY_C}`]: { v: 1, esi: true } } });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  host.ship.set(ID_B, [shipAnswer(VENTURE)]);
  await feed(ship, y(1, KEY_A, ID_A, true), y(2, KEY_B, ID_B, true), y(3, KEY_C));
  assert.deepEqual(host.esiCalls(), [{ characterId: ID_A, path: '/characters/90000001/ship' }]);
  assert.deepEqual(ship.view(KEY_A), { status: 'ok', hull: RETRIEVER, code: null });
  assert.equal(ship.hullFor(KEY_A), RETRIEVER);
  assert.deepEqual(ship.view(KEY_B), { status: 'off', hull: null, code: null });
  assert.equal(ship.hullFor(KEY_B), VENTURE, 'switch off: the pick');
  assert.deepEqual(ship.view(KEY_C), { status: 'off', hull: null, code: null });
  assert.equal(ship.hasCharacter(KEY_C), false, 'no characterId: the pick only');
  assert.equal(ship.hasCharacter(KEY_A), true);
});

test('a characterId that is not a positive whole number, or a key that is not one, is no character', async () => {
  const { host, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  for (const id of [0, -1, 1.5, Number.NaN, 2 ** 53, '90000001' as unknown as number]) ship.event({ ...y(1, KEY_A), characterId: id });
  ship.event({ ...y(1, KEY_A, ID_A), key: NAME_A });
  ship.event({ ...y(1, KEY_A, ID_A), key: KEY_A.toUpperCase() });
  await settle();
  assert.equal(ship.hasCharacter(KEY_A), false);
  assert.equal(ship.hasCharacter(NAME_A), false, 'a key that is not 32 lower-case hex is no row');
  assert.deepEqual(host.esiCalls(), []);
});

test('on the first event of the key only: later events, replayed or live, stops, jumps and docks are no trigger', async () => {
  const { host, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER, { expiresAt: null })]);
  await feed(ship, ...run(0, 3, 60).map((s) => y(s, KEY_A, ID_A, true)), y(200, KEY_A, ID_A), y(260, KEY_A, ID_A),
    stopAt(at(300), 'HoldFull', { key: KEY_A, characterId: ID_A }), noticeAt(at(320), 'Jump', { key: KEY_A, characterId: ID_A }),
    noticeAt(at(340), 'Dock', { key: KEY_A, characterId: ID_A }));
  assert.equal(host.esiCalls().length, 1);
});

test('after each live Undock; a replayed Undock is history and no trigger', async () => {
  const { host, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER, { expiresAt: null })]);
  await feed(ship, y(1, KEY_A, ID_A, true));
  assert.equal(host.esiCalls().length, 1);
  await feed(ship, undock(2, KEY_A, ID_A, true));
  assert.equal(host.esiCalls().length, 1, 'replayed Undock');
  await feed(ship, undock(3));
  assert.equal(host.esiCalls().length, 2);
  await feed(ship, undock(4));
  assert.equal(host.esiCalls().length, 3);
  await feed(ship, undock(5, KEY_B, ID_B));
  assert.equal(host.esiCalls().length, 3, 'another character with the switch off');
});

test('on turn-on with the item granted: the switch is written, the ship is read, nothing is asked', async () => {
  const { host, fs, store, ship } = await setup();
  host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  await feed(ship, y(1, KEY_A, ID_A));
  assert.deepEqual(host.esiCalls(), [], 'switch off');
  assert.equal(await ship.turnOn(KEY_A), 'on');
  await settle();
  await store.flush();
  assert.deepEqual(fs.value(`char:${KEY_A}`), { v: 1, esi: true });
  assert.equal(host.esiCalls().length, 1);
  assert.equal(host.count('permissions', 'request'), 0);
  assert.deepEqual(ship.view(KEY_A), { status: 'ok', hull: RETRIEVER, code: null });
});

test('never before the answer expires: triggers before expiresAt wait for it and make one call', async () => {
  const { host, c, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER, { expiresAt: c.now() + 5000 })]);
  await feed(ship, y(1, KEY_A, ID_A, true));
  assert.equal(host.esiCalls().length, 1);
  c.advance(1000);
  await feed(ship, undock(2), undock(3));
  assert.equal(host.esiCalls().length, 1);
  assert.equal(c.pending(), 1, 'one waiting read');
  assert.equal(ship.view(KEY_A).status, 'reading');
  assert.equal(ship.hullFor(KEY_A), RETRIEVER, 'the last answer holds meanwhile');
  c.advance(3999);
  await settle();
  assert.equal(host.esiCalls().length, 1);
  c.advance(1);
  await settle();
  assert.equal(host.esiCalls().length, 2);
  assert.equal(ship.view(KEY_A).status, 'ok');
});

test('an expiresAt in the past or none: the next trigger reads at once', async () => {
  const { host, c, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER, { expiresAt: c.now() - 1 }), shipAnswer(RETRIEVER, { expiresAt: null }), shipAnswer(RETRIEVER, { expiresAt: Number.POSITIVE_INFINITY })]);
  await feed(ship, y(1, KEY_A, ID_A));
  await feed(ship, undock(2));
  await feed(ship, undock(3));
  await feed(ship, undock(4));
  assert.equal(host.esiCalls().length, 4, 'an infinite expiresAt is no expiry');
  assert.equal(c.pending(), 0);
});

test('a trigger while the call is out reads again after the answer, and not before its expiresAt', async () => {
  const { host, c, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, ['hold', shipAnswer(RETRIEVER, { expiresAt: null })]);
  await feed(ship, y(1, KEY_A, ID_A));
  assert.equal(host.esiCalls().length, 1);
  await feed(ship, undock(2), undock(3));
  assert.equal(host.esiCalls().length, 1, 'one call at a time');
  host.held[0]!.resolve(shipAnswer(VENTURE, { expiresAt: c.now() + 2000 }));
  await settle();
  assert.equal(ship.hullFor(KEY_A), VENTURE);
  assert.equal(host.esiCalls().length, 1, 'the answer expires in 2 s');
  c.advance(2000);
  await settle();
  assert.equal(host.esiCalls().length, 2);
  assert.equal(ship.hullFor(KEY_A), RETRIEVER);
  assert.equal(c.pending(), 0);
});

test('a far expiry: the wait is armed in steps a timer can take, and no call comes before it', async () => {
  const { host, c, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER, { expiresAt: c.now() + 2 ** 31 + 5000 }), shipAnswer(RETRIEVER, { expiresAt: null })]);
  await feed(ship, y(1, KEY_A, ID_A), undock(2));
  assert.equal(host.esiCalls().length, 1);
  c.advance(MAX_TIMER);
  await settle();
  assert.equal(host.esiCalls().length, 1);
  assert.equal(c.pending(), 1, 'armed again');
  c.advance(5000);
  await settle();
  assert.equal(host.esiCalls().length, 1);
  c.advance(1);
  await settle();
  assert.equal(host.esiCalls().length, 2);
  assert.ok(c.delays.length >= 2 && c.delays.every((d) => d > 0 && d <= MAX_TIMER), String(c.delays));
});

// ---- the answer ---------------------------------------------------------------------------------------------------------------------

test('the answer is reduced at the edge: the type id is kept, the ship name and the item id are not reachable', async () => {
  const { host, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  await feed(ship, y(1, KEY_A, ID_A));
  assert.deepEqual(ship.view(KEY_A), { status: 'ok', hull: RETRIEVER, code: null });
  const r = reachable(ship);
  assert.ok(!r.strings.has(SHIP_NAME), 'the ship name is kept');
  assert.ok(![...r.strings].some((s) => s.includes('Rock')), 'part of the ship name is kept');
  assert.ok(!r.numbers.has(SHIP_ITEM_ID), 'the item id is kept');
  assert.deepEqual(shipTypeOf(shipAnswer(RETRIEVER)), { typeId: RETRIEVER });
  assert.deepEqual(Object.keys(shipTypeOf(shipAnswer(RETRIEVER))), ['typeId']);
});

const throwing = { get ship_type_id(): number { throw new Error('trap'); } };
const trapProxy = new Proxy({}, { ownKeys(): never { throw new Error('trap'); } });
const BAD: Array<[string, unknown, 'failed' | 'bad_answer']> = [
  ['an extra field', shipAnswer(null, { body: { ship_type_id: RETRIEVER, ship_name: SHIP_NAME, ship_item_id: SHIP_ITEM_ID, extra: 1 } }), 'bad_answer'],
  ['a type id as text', shipAnswer('17478'), 'bad_answer'],
  ['a fractional type id', shipAnswer(17478.5), 'bad_answer'],
  ['type id 0', shipAnswer(0), 'bad_answer'],
  ['a negative type id', shipAnswer(-RETRIEVER), 'bad_answer'],
  ['a non-finite type id', shipAnswer(Number.POSITIVE_INFINITY), 'bad_answer'],
  ['an unsafe type id', shipAnswer(2 ** 53), 'bad_answer'],
  ['a null type id', shipAnswer(null), 'bad_answer'],
  ['no type id', shipAnswer(null, { body: { ship_name: SHIP_NAME, ship_item_id: SHIP_ITEM_ID } }), 'bad_answer'],
  ['an inherited type id', shipAnswer(null, { body: Object.create({ ship_type_id: RETRIEVER }) }), 'bad_answer'],
  ['a ship name that is a number', shipAnswer(null, { body: { ship_type_id: RETRIEVER, ship_name: 5, ship_item_id: SHIP_ITEM_ID } }), 'bad_answer'],
  ['an item id as text', shipAnswer(null, { body: { ship_type_id: RETRIEVER, ship_name: SHIP_NAME, ship_item_id: String(SHIP_ITEM_ID) } }), 'bad_answer'],
  ['a fractional item id', shipAnswer(null, { body: { ship_type_id: RETRIEVER, ship_name: SHIP_NAME, ship_item_id: 1.5 } }), 'bad_answer'],
  ['a body that is null', shipAnswer(null, { body: null }), 'bad_answer'],
  ['a body that is an array', shipAnswer(null, { body: [{ ship_type_id: RETRIEVER }] }), 'bad_answer'],
  ['a body that is a number', shipAnswer(null, { body: RETRIEVER }), 'bad_answer'],
  ['a body that is text', shipAnswer(null, { body: '{"ship_type_id":17478}' }), 'bad_answer'],
  ['a getter that throws', shipAnswer(null, { body: throwing }), 'bad_answer'],
  ['a proxy that throws', shipAnswer(null, { body: trapProxy }), 'bad_answer'],
  ['status 201', shipAnswer(RETRIEVER, { status: 201 }), 'failed'],
  ['status 404', shipAnswer(RETRIEVER, { status: 404 }), 'failed'],
  ['status 503', shipAnswer(RETRIEVER, { status: 503 }), 'failed'],
  ['status as text', shipAnswer(RETRIEVER, { status: '200' }), 'failed'],
  ['a result that is null', null, 'bad_answer'],
  ['a result that is text', 'ok', 'bad_answer'],
  ['a result that is an array', [shipAnswer(RETRIEVER)], 'bad_answer'],
  ['a result whose status throws', { get status(): number { throw new Error('trap'); }, body: { ship_type_id: RETRIEVER } }, 'bad_answer'],
];

for (const [name, answer, code] of BAD) {
  test(`a bad answer gives no hull and no throw: ${name}`, async () => {
    assert.deepEqual(shipTypeOf(answer), { code });
    const { host, ship } = await setup({ seed: ON });
    host.ship.set(ID_A, [answer]);
    await feed(ship, y(1, KEY_A, ID_A));
    assert.equal(host.esiCalls().length, 1);
    assert.deepEqual(ship.view(KEY_A), { status: 'error', hull: null, code });
    assert.equal(ship.hullFor(KEY_A), null);
  });
}

test('after a good answer, a failed call or a non-200 status keeps the hull; a bad body clears it', async () => {
  const { host, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER), { throws: 'unavailable' }, shipAnswer(RETRIEVER, { status: 503 }), shipAnswer('x'), shipAnswer(VENTURE)]);
  await feed(ship, y(1, KEY_A, ID_A));
  assert.equal(ship.hullFor(KEY_A), RETRIEVER);
  await feed(ship, undock(2));
  assert.deepEqual(ship.view(KEY_A), { status: 'error', hull: RETRIEVER, code: 'unavailable' });
  await feed(ship, undock(3));
  assert.deepEqual(ship.view(KEY_A), { status: 'error', hull: RETRIEVER, code: 'failed' });
  await feed(ship, undock(4));
  assert.deepEqual(ship.view(KEY_A), { status: 'error', hull: null, code: 'bad_answer' });
  await feed(ship, undock(5));
  assert.deepEqual(ship.view(KEY_A), { status: 'ok', hull: VENTURE, code: null });
});

test('a type outside the hull table gives "Hull not set", and the pick is not used while ESI is on', async () => {
  const { host, ship } = await setup({ seed: { [`char:${KEY_A}`]: { v: 1, hull: VENTURE, esi: true } } });
  host.ship.set(ID_A, [shipAnswer(CAPSULE)]);
  await feed(ship, y(1, KEY_A, ID_A));
  assert.deepEqual(ship.view(KEY_A), { status: 'ok', hull: null, code: null });
  assert.equal(ship.hullFor(KEY_A), null);
  const draw = (hullTypeId: number | null): ReturnType<typeof rowView> => {
    const d = new Driver(KEY_A, { hullTypeId });
    d.feed(run(0, 4, 60).map((s) => y(s, KEY_A, ID_A)));
    return rowView(KEY_A, d.view(at(200) + 800), 'h');
  };
  const row = draw(ship.hullFor(KEY_A));
  assert.equal(row.holdNote, 'Hull not set');
  assert.equal(row.hull, false);
  assert.notEqual(draw(RETRIEVER).holdNote, 'Hull not set', 'control: a table hull shows the hold');
});

test('not_permitted gives the re-authorise state (the code only, never the message); reauthorise opens the host dialog', async () => {
  const { host, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [{ throws: 'not_permitted', message: `character ${ID_A} (${NAME_A}) has not granted ${SCOPE}; re-authorise it` }]);
  await feed(ship, y(1, KEY_A, ID_A));
  assert.deepEqual(ship.view(KEY_A), { status: 'reauth', hull: null, code: 'not_permitted' });
  assert.ok(![...reachable(ship).strings].some((s) => s.includes(NAME_A) || s.includes('re-authorise')), 'the message is kept');
  assert.equal(await ship.reauthorise(KEY_A), null);
  assert.deepEqual(host.calls.filter((x) => x.ns === 'characters'), [{ ns: 'characters', m: 'open', p: { characterId: ID_A, reauth: true } }]);
  host.open = { throws: 'not_permitted', message: 'no user gesture' };
  assert.equal(await ship.reauthorise(KEY_A), 'not_permitted');
  assert.equal(await ship.reauthorise(KEY_C), 'not_found', 'no characterId known');
  assert.equal(host.count('characters', 'open'), 2);
});

test('an error code that is not a plain word is kept as "error"', async () => {
  const { host, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [{ throws: NAME_A }]);
  await feed(ship, y(1, KEY_A, ID_A));
  assert.deepEqual(ship.view(KEY_A), { status: 'error', hull: null, code: 'error' });
});

// ---- the permission -----------------------------------------------------------------------------------------------------------------

const NOT_GRANTED: Array<[string, (h: FakeHost) => void, ((h: FakeHost) => ShipPorts) | undefined]> = [
  ['declined in permissions.get', (h) => { h.grant = { granted: {}, declined: { esi: [SCOPE] } }; }, undefined],
  ['another scope granted only', (h) => { h.grant = { granted: { esi: ['esi-ui.write_waypoint.v1'] }, declined: { esi: [SCOPE] } }; }, undefined],
  ['a granted list that is no array', (h) => { h.grant = { granted: { esi: SCOPE as unknown as string[] }, declined: {} }; }, undefined],
  ['permissions.get fails', (h) => { h.grant = { throws: 'internal' }; }, undefined],
  ['no esi namespace (the declined item takes it away)', () => {}, (h) => ({ permissions: h.permissions, characters: h.characters })],
  ['no permissions namespace', () => {}, (h) => ({ esi: h.esi, characters: h.characters })],
];

for (const [name, arrange, ports] of NOT_GRANTED) {
  test(`a declined optional item makes no call at all: ${name}`, async () => {
    const host = new FakeHost();
    arrange(host);
    host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
    const { ship } = await setup({ host, ports, seed: { [`char:${KEY_A}`]: { v: 1, hull: VENTURE, esi: true } } });
    await feed(ship, y(1, KEY_A, ID_A, true), undock(2), undock(3));
    assert.equal(ship.granted(), false);
    assert.deepEqual(host.esiCalls(), []);
    assert.deepEqual(ship.view(KEY_A), { status: 'declined', hull: null, code: null });
    assert.equal(ship.hullFor(KEY_A), VENTURE, 'the pick applies');
  });
}

test('turn-on without the item: the switch is in storage before permissions.request; Not now takes it back, no ESI call', async () => {
  const host = new FakeHost();
  host.grant = { granted: {}, declined: { esi: [SCOPE] } };
  host.request = 'declined';
  const { fs, store, ship } = await setup({ host, seed: { [`char:${KEY_A}`]: { v: 1, hull: VENTURE } } });
  let atRequest: unknown = 'not asked';
  host.onRequest = (): void => { atRequest = fs.value(`char:${KEY_A}`); };
  await feed(ship, y(1, KEY_A, ID_A));
  assert.equal(await ship.turnOn(KEY_A), 'declined');
  assert.deepEqual(atRequest, { v: 1, hull: VENTURE, esi: true });
  assert.deepEqual(host.calls.filter((x) => x.ns === 'permissions' && x.m === 'request'), [{ ns: 'permissions', m: 'request', p: { esi: [SCOPE] } }]);
  await store.flush();
  assert.deepEqual(fs.value(`char:${KEY_A}`), { v: 1, hull: VENTURE });
  assert.deepEqual(host.esiCalls(), []);
  assert.equal(ship.hullFor(KEY_A), VENTURE);
});

test('turn-on without the item: a refused request takes the switch back and gives its code', async () => {
  const host = new FakeHost();
  host.grant = { granted: {}, declined: { esi: [SCOPE] } };
  host.request = { throws: 'rate_limited' };
  const { fs, store, ship } = await setup({ host });
  await feed(ship, y(1, KEY_A, ID_A));
  assert.equal(await ship.turnOn(KEY_A), 'rate_limited');
  await store.flush();
  assert.equal(fs.value(`char:${KEY_A}`), undefined);
  assert.deepEqual(host.esiCalls(), []);
});

test('turn-on without the item: an Allow restarts the page, which reads the stored switch and then the ship', async () => {
  const host = new FakeHost();
  host.grant = { granted: {}, declined: { esi: [SCOPE] } };
  host.request = 'hold';
  const first = await setup({ host });
  await feed(first.ship, y(1, KEY_A, ID_A));
  void first.ship.turnOn(KEY_A);
  await settle();
  assert.equal(host.count('permissions', 'request'), 1);
  assert.deepEqual(first.fs.value(`char:${KEY_A}`), { v: 1, esi: true });
  assert.deepEqual(host.esiCalls(), []);
  // The restarted page: same storage, the item granted now.
  const after = new FakeHost();
  after.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  const second = await setup({ host: after, fs: first.fs });
  await feed(second.ship, y(1, KEY_A, ID_A, true));
  assert.deepEqual(after.esiCalls(), [{ characterId: ID_A, path: shipPath(ID_A) }]);
  assert.equal(second.ship.hullFor(KEY_A), RETRIEVER);
});

test('turn-on without the item: "granted" with no question (granted meanwhile) reads at once', async () => {
  const host = new FakeHost();
  host.grant = { granted: {}, declined: { esi: [SCOPE] } };
  host.request = 'granted';
  host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  const { ship } = await setup({ host });
  await feed(ship, y(1, KEY_A, ID_A));
  assert.equal(await ship.turnOn(KEY_A), 'on');
  await settle();
  assert.equal(ship.granted(), true);
  assert.equal(host.esiCalls().length, 1);
  assert.equal(ship.hullFor(KEY_A), RETRIEVER);
});

test('turn-on refuses a character without a characterId and any key that is not one: nothing written, nothing asked', async () => {
  const host = new FakeHost();
  host.grant = { granted: {}, declined: { esi: [SCOPE] } };
  const { fs, store, ship } = await setup({ host });
  await feed(ship, y(1, KEY_C));
  for (const k of [KEY_C, NAME_A, String(ID_A), '']) assert.equal(await ship.turnOn(k), 'no_character', k);
  await store.flush();
  assert.equal(fs.writes(), 0);
  assert.equal(host.count('permissions', 'request'), 0);
});

test('turn-off deletes the switch and keeps the pick; a waiting read is dropped, an answer that comes later is not used', async () => {
  const { host, fs, c, store, ship } = await setup({ seed: { [`char:${KEY_A}`]: { v: 1, hull: VENTURE, esi: true } } });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER, { expiresAt: c.now() + 5000 }), 'hold', 'hold']);
  await feed(ship, y(1, KEY_A, ID_A), undock(2));
  assert.equal(ship.hullFor(KEY_A), RETRIEVER);
  assert.equal(c.pending(), 1);
  ship.turnOff(KEY_A);
  assert.equal(c.pending(), 0, 'the waiting read is dropped');
  await store.flush();
  assert.deepEqual(fs.value(`char:${KEY_A}`), { v: 1, hull: VENTURE });
  assert.deepEqual(ship.view(KEY_A), { status: 'off', hull: null, code: null });
  assert.equal(ship.hullFor(KEY_A), VENTURE);
  c.advance(10_000);
  await settle();
  assert.equal(host.esiCalls().length, 1);
  // On again (expired): a read that is still out when the user turns it off again is not used.
  assert.equal(await ship.turnOn(KEY_A), 'on');
  await settle();
  assert.equal(host.esiCalls().length, 2);
  assert.deepEqual(ship.view(KEY_A), { status: 'reading', hull: null, code: null }, 'the ESI hull of before the turn-off is forgotten');
  ship.turnOff(KEY_A);
  host.held[0]!.resolve(shipAnswer(COVETOR, { expiresAt: null }));
  await settle();
  assert.deepEqual(ship.view(KEY_A), { status: 'off', hull: null, code: null });
  assert.equal(ship.hullFor(KEY_A), VENTURE);
  assert.equal(await ship.turnOn(KEY_A), 'on');
  await settle();
  assert.equal(host.esiCalls().length, 3);
  assert.deepEqual(ship.view(KEY_A), { status: 'reading', hull: null, code: null }, 'the answer that came while off was not used');
  host.held[1]!.resolve(shipAnswer(RETRIEVER, { expiresAt: null }));
  await settle();
  assert.deepEqual(ship.view(KEY_A), { status: 'ok', hull: RETRIEVER, code: null });
});

test('events before the permission read are kept: the first-event read follows once the grant is known', async () => {
  const host = new FakeHost();
  host.grant = 'hold';
  host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  const { ship } = await setup({ host, seed: ON, start: false });
  const started = ship.start();
  await feed(ship, y(1, KEY_A, ID_A, true));
  assert.equal(ship.granted(), null);
  assert.deepEqual(host.esiCalls(), []);
  host.held[0]!.resolve({ granted: { esi: [SCOPE] }, declined: {} });
  await started;
  await settle();
  assert.equal(host.esiCalls().length, 1);
  assert.equal(ship.start(), started, 'start runs once');
  assert.equal(host.count('permissions', 'get'), 1);
});

test('onChange names the key whose view changed', async () => {
  const { host, changes, ship } = await setup({ seed: ON });
  host.ship.set(ID_A, [shipAnswer(RETRIEVER)]);
  await feed(ship, y(1, KEY_A, ID_A), y(2, KEY_B, ID_B));
  assert.ok(changes.length > 0 && changes.every((k) => k === KEY_A), changes.join(','));
});

// ---- privacy -------------------------------------------------------------------------------------------------------------------------

test('privacy: no ship name, item id, character id or error message in storage or the console; the view is status, hull, code', async () => {
  const fs = new FakeStorage({ [`char:${KEY_B}`]: { v: 1, esi: true } });
  let views: unknown[] = [];
  const printed = await consoleSpy(async () => {
    const host = new FakeHost();
    host.request = 'granted';
    host.ship.set(ID_A, [shipAnswer(RETRIEVER), shipAnswer(CAPSULE), { throws: 'unavailable', message: `ESI down for ${NAME_A}` }]);
    host.ship.set(ID_B, [{ throws: 'not_permitted', message: `character ${ID_B} has not granted ${SCOPE}` }]);
    const { store, ship } = await setup({ host, fs });
    await feed(ship, y(1, KEY_A, ID_A), y(2, KEY_B, ID_B));
    assert.equal(await ship.turnOn(KEY_A), 'on');
    await feed(ship, undock(3), undock(4));
    store.setHull(KEY_A, VENTURE);
    ship.turnOff(KEY_B);
    await settle();
    await store.flush();
    views = [ship.view(KEY_A), ship.view(KEY_B)];
  });
  assert.deepEqual(printed, []);
  for (const v of views) assert.deepEqual(Object.keys(v as object).sort(), ['code', 'hull', 'status']);
  assert.ok(fs.writes() > 0, 'the session wrote to storage');
  const text = [...fs.sets().map((s) => `${s.key}=${s.json}`), ...fs.deletes(), JSON.stringify(Object.fromEntries(fs.data))].join('\n');
  for (const n of [SHIP_NAME, 'Rock', String(SHIP_ITEM_ID), String(ID_A), String(ID_B), String(CAPSULE), 'ship', NAME_A, 'not_permitted', 'unavailable', 'ESI'])
    assert.ok(!text.includes(n), `storage holds "${n}"`);
});
