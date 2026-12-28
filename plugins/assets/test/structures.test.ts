// Structure lookups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOUR_MS, LookupWindow, answerEffect, applyTryAgain, candidates, chooseAsker, forbidKey, type RootHeld, type StructureRow,
} from '../src/logic/structures.js';

const NOW = 1_800_000_000_000;
const row = (ownerCharId: number, structureId: number, state: StructureRow['state'], retryAt: number): StructureRow =>
  ({ ownerCharId, structureId, state, name: state === 'ok' ? 'Fortizar' : null, systemId: null, typeId: null, fetchedAt: retryAt - 24 * HOUR_MS, retryAt });

test('candidates: item and other roots only, not stations or systems, most items first, ok rows with a wait are skipped', () => {
  const roots: RootHeld[] = [
    { rootId: 101, rootType: 'item', items: 5 },
    { rootId: 102, rootType: 'other', items: 50 },
    { rootId: 60003760, rootType: 'item', items: 900 },     // an NPC station id
    { rootId: 30000142, rootType: 'other', items: 800 },    // a system id
    { rootId: 103, rootType: 'station', items: 700 },       // root type station
    { rootId: 104, rootType: 'solar_system', items: 600 },
    { rootId: 105, rootType: 'unknown', items: 500 },
    { rootId: 106, rootType: 'item', items: 5 },            // ties by id
    { rootId: 107, rootType: 'item', items: 70 },           // another character knows it (ok, wait not over)
    { rootId: 108, rootType: 'item', items: 60 },           // ok row, wait over -> asked again
    { rootId: 109, rootType: 'item', items: 40 },           // forbidden row: the asker choice decides, still a candidate
  ];
  const rows = [row(2, 107, 'ok', NOW + HOUR_MS), row(1, 108, 'ok', NOW - 1), row(1, 109, 'forbidden', NOW + HOUR_MS)];
  const out = candidates({ roots, npcStations: new Set([60003760]), systems: new Set([30000142]), rows, now: NOW });
  assert.deepEqual(out, [108, 102, 109, 101, 106]);
});

test('30 candidates: at most 5 lookups in any rolling 60 s window, all 30 done in about 6 minutes', () => {
  const w = new LookupWindow();
  const at: number[] = [];
  let todo = 30;
  for (let t = NOW; todo > 0 && t < NOW + 10 * 60_000; t += 1000) {
    while (todo > 0 && w.canAsk(t)) { w.record(t); at.push(t); todo--; }
  }
  assert.equal(at.length, 30);
  for (const t of at) assert.ok(at.filter(x => x > t - 60_000 && x <= t).length <= 5, `window ending ${t - NOW}`);
  assert.ok(at[29]! - NOW <= 6 * 60_000, `last lookup at +${at[29]! - NOW} ms`);
});

test('the window reports when the next lookup is allowed', () => {
  const w = new LookupWindow(5, 60_000);
  for (let i = 0; i < 5; i++) { assert.equal(w.canAsk(NOW + i * 1000), true); w.record(NOW + i * 1000); }
  assert.equal(w.canAsk(NOW + 5000), false);
  assert.equal(w.nextAt(NOW + 5000), NOW + 60_000, 'when the oldest leaves the window');
  assert.equal(w.canAsk(NOW + 59_999), false);
  assert.equal(w.canAsk(NOW + 60_000), true);
  assert.equal(new LookupWindow().nextAt(NOW), NOW);
});

const base = { structureId: 900, holderCharId: 1, charOrder: [1, 2, 3], rows: [] as StructureRow[], scopeMissing: new Set<number>(), forbiddenSession: new Set<string>(), now: NOW };

test('asker: the holder first, then the other characters in list order', () => {
  assert.equal(chooseAsker(base), 1);
  assert.equal(chooseAsker({ ...base, holderCharId: 3 }), 3);
  assert.equal(chooseAsker({ ...base, holderCharId: 2, rows: [row(2, 900, 'gone', NOW + HOUR_MS)] }), 1, 'holder waits: the first other character in order');
});

test('403 -> forbidden +6 h; the next character is tried; nobody left -> null', () => {
  const fx = answerEffect({ asker: 1, structureId: 900, answer: { kind: 'http', status: 403 }, now: NOW });
  assert.deepEqual(fx.row, { ownerCharId: 1, structureId: 900, state: 'forbidden', name: null, systemId: null, typeId: null, fetchedAt: NOW, retryAt: NOW + 6 * HOUR_MS });
  assert.equal(fx.forbidInSession, true);
  assert.equal(fx.scopeMissing, false);
  const session = new Set([forbidKey(1, 900)]);
  const rows = [fx.row!];
  assert.equal(chooseAsker({ ...base, rows, forbiddenSession: session }), 2);
  const rows2 = [...rows, row(2, 900, 'forbidden', NOW + 6 * HOUR_MS)];
  const session2 = new Set([forbidKey(1, 900), forbidKey(2, 900)]);
  assert.equal(chooseAsker({ ...base, rows: rows2, forbiddenSession: session2 }), 3);
  const session3 = new Set([forbidKey(1, 900), forbidKey(2, 900), forbidKey(3, 900)]);
  assert.equal(chooseAsker({ ...base, rows: rows2, forbiddenSession: session3 }), null);
});

test('a 403 is not asked again in the session even after 6 h; a new session past 6 h asks again', () => {
  const rows = [row(1, 900, 'forbidden', NOW + 6 * HOUR_MS)];
  const session = new Set([forbidKey(1, 900)]);
  const later = NOW + 7 * HOUR_MS;
  assert.equal(chooseAsker({ ...base, holderCharId: 1, charOrder: [1], rows, forbiddenSession: session, now: later }), null, 'same session');
  assert.equal(chooseAsker({ ...base, holderCharId: 1, charOrder: [1], rows, forbiddenSession: new Set(), now: later }), 1, 'new session');
  assert.equal(chooseAsker({ ...base, holderCharId: 1, charOrder: [1], rows, forbiddenSession: new Set(), now: NOW + 6 * HOUR_MS - 1 }), null, 'new session before 6 h: still waiting');
});

test('asker choice skips characters without the structures scope', () => {
  assert.equal(chooseAsker({ ...base, scopeMissing: new Set([1]) }), 2);
  assert.equal(chooseAsker({ ...base, scopeMissing: new Set([1, 2, 3]) }), null);
});

test('404 -> gone +24 h; 200 -> ok +24 h with name, system and type; 5xx and timeout -> error +15 min', () => {
  const gone = answerEffect({ asker: 2, structureId: 900, answer: { kind: 'http', status: 404 }, now: NOW });
  assert.deepEqual(gone.row, { ownerCharId: 2, structureId: 900, state: 'gone', name: null, systemId: null, typeId: null, fetchedAt: NOW, retryAt: NOW + 24 * HOUR_MS });
  assert.equal(gone.forbidInSession, false);
  const ok = answerEffect({ asker: 2, structureId: 900, answer: { kind: 'http', status: 200, body: { name: 'Jita - Fortizar', solar_system_id: 30000142, type_id: 35833 } }, now: NOW });
  assert.deepEqual(ok.row, { ownerCharId: 2, structureId: 900, state: 'ok', name: 'Jita - Fortizar', systemId: 30000142, typeId: 35833, fetchedAt: NOW, retryAt: NOW + 24 * HOUR_MS });
  assert.equal(ok.forbidInSession, false);
  for (const answer of [{ kind: 'http' as const, status: 503 }, { kind: 'reject' as const, code: 'timeout' }]) {
    const e = answerEffect({ asker: 2, structureId: 900, answer, now: NOW });
    assert.deepEqual(e.row, { ownerCharId: 2, structureId: 900, state: 'error', name: null, systemId: null, typeId: null, fetchedAt: NOW, retryAt: NOW + 15 * 60_000 });
  }
});

test('not_permitted "has not granted": no row, the asker is scope_missing for structures', () => {
  const fx = answerEffect({ asker: 2, structureId: 900, answer: { kind: 'reject', code: 'not_permitted', message: 'character 2 has not granted esi-universe.read_structures.v1; re-authorise it' }, now: NOW });
  assert.deepEqual(fx, { row: null, scopeMissing: true, forbidInSession: false });
});

test('Try again clears the wait: forbidden rows of that structure get retryAt = now, nothing is deleted, the session forgets it', () => {
  const rows = [row(1, 900, 'forbidden', NOW + 5 * HOUR_MS), row(2, 900, 'forbidden', NOW + 5 * HOUR_MS), row(1, 901, 'forbidden', NOW + 5 * HOUR_MS), row(3, 900, 'ok', NOW + HOUR_MS)];
  const session = new Set([forbidKey(1, 900), forbidKey(2, 900), forbidKey(1, 901)]);
  const out = applyTryAgain(rows, 900, NOW, session);
  assert.equal(out.length, 4);
  assert.deepEqual(out.map(r => [r.ownerCharId, r.structureId, r.state, r.retryAt]), [
    [1, 900, 'forbidden', NOW], [2, 900, 'forbidden', NOW], [1, 901, 'forbidden', NOW + 5 * HOUR_MS], [3, 900, 'ok', NOW + HOUR_MS],
  ]);
  assert.deepEqual([...session], [forbidKey(1, 901)]);
  assert.equal(chooseAsker({ ...base, rows: out, forbiddenSession: session, now: NOW }), 1, 'asked again at once');
});
