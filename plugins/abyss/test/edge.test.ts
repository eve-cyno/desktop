// The event edge: the only code that sees a GameEvent. Every kind and direction maps as stated here; privacy
// (the entity string never leaves toInput: not in a returned value, a counter or an error) and no console call, on the fixture with
// invented players.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameEvent, GameEventBatch, GameEventKind } from '@eve-cyno/plugin-api';
import { fromBatch, markerOf, newCounters, toInput, type BatchInputs, type Counters, type Input } from '../src/logic/edge.js';
import { NPCS } from '../src/tables/npcs.generated.js';
import { aliasIdByName, npcByName } from '../src/tables/tables.js';
import { BASE_MS, FIXTURE_KEY, NON_NPC_OBJECT, fixtureEvents, withPlayers } from './fixtures/run-2026-11-23.js';

const T = BASE_MS + 737_000;
const NPC = 'Sparkneedle Tessella';
const NPC_ID = npcByName(NPC)!.typeId;
const ev = (o: Partial<GameEvent> = {}): GameEvent => ({ key: FIXTURE_KEY, t: T, rx: T, kind: 'MissIn', entity: NPC, entityIsPlayer: false, ...o });

const ALL_KINDS: readonly GameEventKind[] = [
  'DamageIn', 'DamageOut', 'MissIn', 'MissOut', 'RepIn', 'RepOut', 'NeutIn', 'NeutOut', 'NosIn', 'NosOut',
  'Ewar', 'MiningYield', 'MiningResidue', 'MiningStop', 'Notice',
];
const PRESENCE_KINDS: readonly GameEventKind[] = ['DamageOut', 'MissOut', 'NeutIn', 'NeutOut', 'NosIn', 'NosOut', 'Ewar'];
/** Invented strings that must never come out of the edge (privacy). */
const SECRETS = ['Pilot Alpha', 'INV1', 'Pilot Bravo', NON_NPC_OBJECT, 'Fixture Weapon'];

/** Runs `f` with every console method replaced by a counter; returns the number of calls. */
function consoleCalls(f: () => void): number {
  const con = console as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  let calls = 0;
  for (const k of Object.keys(con)) {
    if (typeof con[k] !== 'function') continue;
    saved.set(k, con[k]);
    con[k] = () => { calls++; };
  }
  try { f(); } finally { for (const [k, v] of saved) con[k] = v; }
  return calls;
}

/** The fixture with invented players, through the edge one event at a time. */
function runFixture(): { events: GameEvent[]; out: Array<Input | null>; c: Counters } {
  const events = withPlayers(fixtureEvents());
  const c = newCounters();
  return { events, out: events.map((e) => toInput(e, c)), c };
}

test('DamageIn and MissIn with an NPC give a weapon line: key, t, type id, nothing else', () => {
  for (const kind of ['DamageIn', 'MissIn'] as const) {
    const c = newCounters();
    assert.deepEqual(toInput(ev({ kind, amount: 120, weapon: 'Fixture Weapon', quality: 'Hits' }), c),
      { kind: 'line', key: FIXTURE_KEY, t: T, typeId: NPC_ID, weapon: true }, kind);
    assert.deepEqual(c, { players: 0, other: 0, unknownNpc: 0 });
  }
});

test('out lines, neut, nos and Ewar with an NPC give presence lines (weapon false), in either direction', () => {
  for (const kind of PRESENCE_KINDS) {
    for (const direction of [undefined, 'in', 'out'] as const) {
      const c = newCounters();
      const e = ev({ kind, ...(direction ? { direction } : {}), ...(kind === 'Ewar' ? { ewar: 'scramble' as const } : {}) });
      assert.deepEqual(toInput(e, c), { kind: 'line', key: FIXTURE_KEY, t: T, typeId: NPC_ID, weapon: false }, `${kind} ${String(direction)}`);
      assert.deepEqual(c, { players: 0, other: 0, unknownNpc: 0 });
    }
  }
});

test('weapon is true for DamageIn and MissIn only', () => {
  const weaponKinds = ALL_KINDS.filter((kind) => {
    const r = toInput(ev({ kind }), newCounters());
    return r !== null && r.kind === 'line' && r.weapon;
  });
  assert.deepEqual(weaponKinds, ['DamageIn', 'MissIn']);
});

test('RepIn and RepOut give null even with an NPC name; so do the mining kinds and an unknown kind', () => {
  for (const kind of ['RepIn', 'RepOut', 'MiningYield', 'MiningResidue', 'MiningStop', 'Explode'] as unknown as GameEventKind[]) {
    const c = newCounters();
    assert.equal(toInput(ev({ kind, amount: 150, resource: 'armor' }), c), null, kind);
    assert.deepEqual(c, { players: 0, other: 1, unknownNpc: 0 }, kind);
  }
});

test('Jump, Dock and Undock give the run end', () => {
  for (const notice of ['Jump', 'Dock', 'Undock'] as const) {
    const c = newCounters();
    assert.deepEqual(toInput({ key: FIXTURE_KEY, t: T, rx: T, kind: 'Notice', notice }, c), { kind: 'end', key: FIXTURE_KEY, t: T });
    assert.deepEqual(c, { players: 0, other: 0, unknownNpc: 0 });
  }
});

test('markerOf is null in v1 (the A2 seam: the marker\'s t, or null) for any notice other than Jump, Dock, Undock; an unknown value never throws', () => {
  const odd: unknown[] = ['Warp', 'Marker', 'N', 'jump', 'JUMP', '', ' Jump', undefined, null, 0, 1, NaN, true, {}, [], ['Jump'], Symbol('x'), () => 'Jump'];
  for (const notice of odd) {
    const e = { key: FIXTURE_KEY, t: T, rx: T, kind: 'Notice', notice } as unknown as GameEvent;
    assert.equal(markerOf(e), null, String(notice));
    const c = newCounters();
    assert.doesNotThrow(() => toInput(e, c));
    assert.equal(toInput(e, newCounters()), null, String(notice));
    assert.deepEqual(c, { players: 0, other: 1, unknownNpc: 0 }, String(notice));
  }
  for (const e of withPlayers(fixtureEvents())) assert.equal(markerOf(e), null);
  for (const kind of ALL_KINDS) assert.equal(markerOf(ev({ kind })), null, kind);
});

test('a player gives null and counts players only, whatever the kind or the name', () => {
  for (const kind of ALL_KINDS) {
    for (const entity of ['Pilot Alpha[INV1]', 'Pilot Bravo', NPC]) {
      const c = newCounters();
      assert.equal(toInput(ev({ kind, entity, entityIsPlayer: true }), c), null, `${kind} ${entity}`);
      assert.deepEqual(c, { players: 1, other: 0, unknownNpc: 0 }, `${kind} ${entity}`);
    }
  }
});

test('a missing, empty or non-string entity gives null and counts other', () => {
  for (const entity of [undefined, '', null, 47847, {}, [NPC], { toString: () => NPC }]) {
    const c = newCounters();
    const e = ev({ entity: entity as string });
    if (entity === undefined) delete e.entity;
    assert.equal(toInput(e, c), null, String(entity));
    assert.deepEqual(c, { players: 0, other: 1, unknownNpc: 0 }, String(entity));
  }
});

test('the NPC table is matched by exact equality only; a miss counts other', () => {
  for (const entity of [NON_NPC_OBJECT, 'Pilot Bravo', `${NPC} `, ` ${NPC}`, NPC.toLowerCase(), NPC.toUpperCase(), `${NPC} - Light Missile - Hits`, 'Sparkneedle', '__proto__', 'constructor']) {
    const c = newCounters();
    assert.equal(toInput(ev({ entity }), c), null, entity);
    assert.deepEqual(c, { players: 0, other: 1, unknownNpc: 1 }, entity); // incoming fire from an unknown name: counted, never named
  }
  for (const n of NPCS) {
    const r = toInput(ev({ entity: n.name }), newCounters());
    assert.ok(r !== null && r.kind === 'line' && r.typeId === n.typeId, n.name);
  }
});

test('a malformed event never throws, gives null and counts other', () => {
  const bad: unknown[] = [
    null, undefined, 42, 'MissIn', [], {},
    { kind: 'MissIn', entity: NPC, t: T },
    { key: '', kind: 'MissIn', entity: NPC, t: T },
    { key: 7, kind: 'MissIn', entity: NPC, t: T },
    { key: FIXTURE_KEY, kind: 'MissIn', entity: NPC },
    { key: FIXTURE_KEY, kind: 'MissIn', entity: NPC, t: NaN },
    { key: FIXTURE_KEY, kind: 'MissIn', entity: NPC, t: Infinity },
    { key: FIXTURE_KEY, kind: 'MissIn', entity: NPC, t: String(T) },
    { key: FIXTURE_KEY, kind: 'Notice', notice: 'Jump' },
    { key: FIXTURE_KEY, t: T, entity: NPC },
  ];
  for (const e of bad) {
    const c = newCounters();
    let r: Input | null = { kind: 'end', key: 'x', t: 0 };
    assert.doesNotThrow(() => { r = toInput(e as GameEvent, c); }, JSON.stringify(e));
    assert.equal(r, null, JSON.stringify(e));
    assert.deepEqual(c, { players: 0, other: 1, unknownNpc: 0 }, JSON.stringify(e));
  }
});

test('an event that throws while it is read gives null and other; the error, which quotes a name, does not escape', () => {
  const hostile = new Proxy(ev(), {
    get(target, p, r) {
      if (p === 'entity') throw new Error('entity Pilot Alpha[INV1]');
      return Reflect.get(target, p, r);
    },
  });
  const c = newCounters();
  let r: Input | null = null;
  const calls = consoleCalls(() => { r = toInput(hostile, c); });
  assert.equal(r, null);
  assert.deepEqual(c, { players: 0, other: 1, unknownNpc: 0 });
  assert.equal(calls, 0);
});

test('it reads key, t, kind, entity, entityIsPlayer and notice only: never weapon, quality, amount, resource or characterId', () => {
  const read = new Set<string>();
  const spy = (e: GameEvent): GameEvent => new Proxy(e, {
    get(target, p, r) { read.add(String(p)); return Reflect.get(target, p, r); },
    has(target, p) { read.add(String(p)); return Reflect.has(target, p); },
    ownKeys(target) { read.add('<ownKeys>'); return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor(target, p) { read.add(String(p)); return Reflect.getOwnPropertyDescriptor(target, p); },
  });
  const full = { characterId: 90000001, amount: 100, resource: 'armor' as const, weapon: 'Fixture Weapon', quality: 'Smashes', crit: true, ore: 'x', direction: 'in' as const, replay: true as const };
  const c = newCounters();
  for (const kind of ALL_KINDS) {
    for (const entityIsPlayer of [false, true]) {
      toInput(spy(ev({ ...full, kind, entityIsPlayer })), c);
      toInput(spy(ev({ ...full, kind, entityIsPlayer, entity: NON_NPC_OBJECT })), c);
    }
  }
  for (const notice of ['Jump', 'Dock', 'Undock', 'Warp']) toInput(spy({ key: FIXTURE_KEY, t: T, rx: T, kind: 'Notice', notice } as unknown as GameEvent), c);
  for (const e of withPlayers(fixtureEvents())) toInput(spy(e), c);
  assert.ok(read.has('entity') && read.has('notice'), 'the spy sees the reads');
  for (const p of read) assert.ok(['key', 't', 'kind', 'entity', 'entityIsPlayer', 'notice'].includes(p), `read ${p}`);
});

test('fixture: Jump notices end the run, every NPC line carries its type id, weapon only on MissIn and DamageIn', () => {
  const { events, out } = runFixture();
  let lines = 0;
  events.forEach((e, i) => {
    const r = out[i]!;
    if (e.kind === 'Notice') { assert.deepEqual(r, { kind: 'end', key: FIXTURE_KEY, t: e.t }); return; }
    const n = e.entityIsPlayer === true ? undefined : npcByName(e.entity!);
    if (n === undefined) { assert.equal(r, null, `line ${i}`); return; }
    lines++;
    assert.deepEqual(r, { kind: 'line', key: FIXTURE_KEY, t: e.t, typeId: n.typeId, weapon: e.kind === 'MissIn' || e.kind === 'DamageIn' });
  });
  assert.equal(lines, 870);
  const ids = new Set(out.flatMap((r) => (r !== null && r.kind === 'line' ? [r.typeId] : [])));
  assert.deepEqual([...ids].sort((a, b) => a - b), [47847, 47849, 47853, 47854, 47878, 48122, 48127, 56148, 56162, 56165]);
});

test('fixture counters: 12 player lines, 4 lines at the non-NPC object, numbers only; every null is counted once', () => {
  const { events, out, c } = runFixture();
  assert.deepEqual(Object.keys(c).sort(), ['other', 'players', 'unknownNpc']);
  assert.ok(Object.values(c).every((v) => Number.isSafeInteger(v) && v >= 0));
  assert.equal(c.players, 12);
  assert.equal(c.other, 4);
  assert.equal(out.filter((r) => r === null).length, c.players + c.other);
  assert.equal(out.filter((r) => r !== null && r.kind === 'end').length, 3);
  assert.equal(events.length, out.length);
});

test('P2: the fixture with invented players: no name, no object name, no weapon text in any returned value or counter', () => {
  const { out, c } = runFixture();
  assert.ok(out.some((r) => r !== null && r.kind === 'line') && c.players > 0 && c.other > 0, 'the fixture reaches every branch');
  const text = JSON.stringify(out) + JSON.stringify(c);
  for (const s of SECRETS) assert.ok(!text.includes(s), s);
  for (const n of NPCS) assert.ok(!text.includes(n.name), n.name);
  for (const r of out) {
    if (r === null) continue;
    assert.deepEqual(Object.keys(r).sort(), r.kind === 'line' ? ['key', 'kind', 't', 'typeId', 'weapon'] : ['key', 'kind', 't']);
    for (const v of Object.values(r)) assert.ok(typeof v !== 'string' || v === r.kind || v === FIXTURE_KEY, String(v));
  }
});

test('P4: a console spy sees no call while the fixture, garbage and batches go through the edge', () => {
  assert.equal(consoleCalls(() => { console.info('probe'); }), 1, 'the spy counts a call');
  let lines = 0;
  const calls = consoleCalls(() => {
    lines = runFixture().out.filter((r) => r !== null).length;
    const c = newCounters();
    for (const e of [null, {}, 42, ev({ entity: 'Pilot Alpha[INV1]', entityIsPlayer: true }), ev({ kind: 'Notice', notice: 'Warp' as unknown as 'Jump' })]) toInput(e as GameEvent, c);
    fromBatch({ events: withPlayers(fixtureEvents()), dropped: 7 }, c);
    fromBatch(null as unknown as GameEventBatch, c);
  });
  assert.equal(calls, 0);
  assert.ok(lines > 0, 'the edge ran');
});

test('a batch maps its events in order and drops the nulls; dropped > 0 sets partial', () => {
  const events = withPlayers(fixtureEvents());
  const one = newCounters();
  const expected = events.map((e) => toInput(e, one)).filter((r) => r !== null);
  const c = newCounters();
  const got: Input[] = [];
  for (let i = 0; i < events.length; i += 500) {
    const b = fromBatch({ events: events.slice(i, i + 500), dropped: 0 }, c);
    assert.equal(b.partial, false);
    got.push(...b.inputs);
  }
  assert.deepEqual(got, expected);
  assert.deepEqual(c, one);
  assert.equal(fromBatch({ events: [], dropped: 1 }, newCounters()).partial, true);
  assert.equal(fromBatch({ events: events.slice(0, 10), dropped: 250, replayEnd: true }, newCounters()).partial, true);
});

test('a malformed batch never throws: no events reads as empty, only a number above 0 sets partial', () => {
  for (const b of [null, undefined, {}, { events: null, dropped: 0 }, { events: 'x', dropped: 0 }, { events: {}, dropped: 0 }]) {
    const c = newCounters();
    assert.deepEqual(fromBatch(b as unknown as GameEventBatch, c), { inputs: [], partial: false }, JSON.stringify(b));
    assert.deepEqual(c, { players: 0, other: 0, unknownNpc: 0 });
  }
  for (const dropped of [0, -1, NaN, Infinity, -Infinity, '5', null, undefined, true]) {
    assert.equal(fromBatch({ events: [], dropped } as unknown as GameEventBatch, newCounters()).partial, false, String(dropped));
  }
  const c = newCounters();
  const b = fromBatch({ events: [null, ev(), ev({ entityIsPlayer: true })], dropped: 0 } as unknown as GameEventBatch, c);
  assert.equal(b.inputs.length, 1);
  assert.deepEqual(c, { players: 1, other: 1, unknownNpc: 0 });
});

test('a hostile batch never throws and its error text does not escape: a throwing element counts once as other', () => {
  const boom = (): never => { throw new Error('entity Pilot Alpha[INV1]'); };
  const withGetter: unknown[] = [ev(), ev()];
  Object.defineProperty(withGetter, 1, { get: boom, enumerable: true });
  const throwingLength = new Proxy([ev()], { get(t, p, r) { if (p === 'length') boom(); return Reflect.get(t, p, r); } });
  const throwingIter = new Proxy([ev(), ev()], { get(t, p, r) { if (p === Symbol.iterator) boom(); return Reflect.get(t, p, r); } });
  const badProxy = new Proxy([ev(), ev(), ev()], { get(t, p, r) { if (p === '1') boom(); return Reflect.get(t, p, r); } });
  for (const events of [withGetter, throwingLength, throwingIter, badProxy]) {
    const c = newCounters();
    let b: BatchInputs | undefined;
    const calls = consoleCalls(() => { assert.doesNotThrow(() => { b = fromBatch({ events, dropped: 0 } as unknown as GameEventBatch, c); }); });
    assert.equal(calls, 0);
    assert.ok(!JSON.stringify([b, c]).includes('Pilot Alpha'));
  }
  const c = newCounters();
  const b = fromBatch({ events: withGetter, dropped: 0 } as unknown as GameEventBatch, c);
  assert.equal(b.inputs.length, 1);
  assert.deepEqual(c, { players: 0, other: 1, unknownNpc: 0 });
});

// The Drifter names arrive plain (entityIsPlayer false) or with the marker form (entityIsPlayer true); only these two names.
test('Drifter names: plain and marker forms are NPC lines, every other player name stays dropped', () => {
  const K = aliasIdByName('Karybdis Tyrannos')!, S = aliasIdByName('Scylla Tyrannos')!;
  for (const [entity, isPlayer, want] of [
    ['Karybdis Tyrannos', false, K], ['Karybdis Tyrannos[ABC]', true, K], ['Scylla Tyrannos', false, S], ['Scylla Tyrannos[ABC]', true, S],
    ['Karybdis Tyrannos[ABC](Ship)', true, K], ['Karybdis Tyrannos(Ship)', true, K], ['Scylla Tyrannos(Some Ship)', true, S],
  ] as const) {
    for (const kind of ['DamageIn', 'MissIn', 'Ewar'] as const) {
      const c = newCounters();
      const i = toInput(ev({ kind, entity, entityIsPlayer: isPlayer }), c);
      assert.ok(i !== null && i.kind === 'line' && i.typeId === want, `${kind} ${entity}`);
      assert.deepEqual(c, { players: 0, other: 0, unknownNpc: 0 });
    }
  }
  for (const entity of ['Karybdis Tyrannos Fan[AB]', 'Bob[X](Karybdis Tyrannos)', 'Bob[X]', 'Scylla Tyrannoss[ABC]', 'karybdis tyrannos[ABC]', 'Bob(Karybdis Tyrannos)', 'Karybdis Tyrannos (Ship)', 'Karybdis Tyrannos[ABC](x', 'Karybdis Tyrannos[A][B]', 'Karybdis Tyrannos\n(Ship)', 'Karybdis Tyrannos(Ship)Fan', 'Bob(Ship)']) {
    const c = newCounters();
    assert.equal(toInput(ev({ kind: 'DamageIn', entity, entityIsPlayer: true }), c), null, entity);
    assert.deepEqual(c, { players: 1, other: 0, unknownNpc: 0 }, entity);
  }
});

test('Drifter names: a long or hostile suffix is rejected fast (no backtracking)', () => {
  for (const h of ['Karybdis Tyrannos' + '[a]('.repeat(20000), 'Karybdis Tyrannos' + '['.repeat(80000), '['.repeat(80000)]) {
    const t0 = performance.now();
    assert.equal(toInput(ev({ kind: 'DamageIn', entity: h, entityIsPlayer: true }), newCounters()), null);
    assert.ok(performance.now() - t0 < 50);
  }
});

test('unknown NPC name in a fight: counted as a number, the name never kept (P2)', () => {
  const c = newCounters();
  assert.equal(toInput(ev({ kind: 'DamageIn', entity: 'Unheard Of Tessella' }), c), null);
  assert.equal(toInput(ev({ kind: 'MissIn', entity: 'Other Unknown' }), c), null);
  assert.equal(toInput(ev({ kind: 'RepIn', entity: 'Rep Source' }), c), null);
  assert.deepEqual(c, { players: 0, other: 3, unknownNpc: 2 });
  assert.ok(!JSON.stringify(c).includes('Unheard'));
});
