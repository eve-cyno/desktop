// The proposals inbox logic. Pure functions: caps, the 7-day keep, the owner rule, the computed card state, grouping by ask.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_MS, MAX_PENDING, NOTE_MAX, TITLE_MAX, add, cardState, clean, groupByAsk, ownerOf, prune, type Proposal } from '../src/logic/proposals.js';
import { CHAR_A, CHAR_B, CHARACTERS, body, fit, leaksCharacter } from './storefixtures.js';

const NOW = Date.parse('2026-11-11T12:00:00.000Z');
let n = 0;
function prop(over: Partial<Proposal> = {}): Proposal {
  n++;
  return { id: `p-${n}`, title: `Proposal ${n}`, kind: 'refit', body: body(`b-${n}`, `Body ${n}`, fit(587, [3001])), skill: { kind: 'allV' }, consumer: 'dev.evecyno.aichat', createdAt: NOW - n, ...over };
}

describe('proposals: limits and text', () => {
  test('the constants are the spec numbers: 50 pending, 7 days, title 120, note 2,000', () => {
    assert.equal(MAX_PENDING, 50); assert.equal(KEEP_MS, 7 * 24 * 3600 * 1000); assert.equal(TITLE_MAX, 120); assert.equal(NOTE_MAX, 2000);
  });
  test('clean cuts the title to 120 and the note to 2,000 characters and sanitises both (bidi controls gone, title one line, note keeps its lines)', () => {
    const p = clean(prop({ title: `a‮b\nc ${'x'.repeat(300)}`, note: `l1\r\nl2‮ ${'y'.repeat(3000)}` }));
    assert.equal(Array.from(p.title).length, 120);
    assert.ok(!p.title.includes('‮') && !p.title.includes('\n'));
    assert.equal(Array.from(p.note!).length, 2000);
    assert.ok(p.note!.startsWith('l1\nl2 ') && !p.note!.includes('‮'));
  });
  test('clean counts characters, not UTF-16 units (an emoji at the cut is not split)', () => {
    const p = clean(prop({ title: '\u{1F600}'.repeat(200) }));
    assert.equal(Array.from(p.title).length, 120); assert.ok(!/[\uD800-\uDBFF]$/.test(p.title));
  });
  test('an empty note is dropped, a base name is one line', () => {
    const p = clean(prop({ note: '   ', base: { hash: 'h', name: 'A\nB' } }));
    assert.equal(p.note, undefined); assert.equal(p.base!.name, 'A B');
  });
  test('clean does not change its input', () => {
    const src = prop({ title: 'x'.repeat(200) }); clean(src); assert.equal(src.title.length, 200);
  });
});

describe('proposals: prune and add', () => {
  test('prune drops what is older than 7 days and keeps the rest (the boundary: exactly 7 days is gone)', () => {
    const keep = prop({ createdAt: NOW - KEEP_MS + 1 }); const gone = prop({ createdAt: NOW - KEEP_MS }); const fresh = prop({ createdAt: NOW });
    assert.deepEqual(prune([gone, keep, fresh], NOW).map((p) => p.id), [keep.id, fresh.id]);
  });
  test('add keeps 50; the 51st removes the oldest and raises the DK-11 flag; 50 do not', () => {
    let list: Proposal[] = []; let flagged = false;
    for (let i = 0; i < MAX_PENDING; i++) { const r = add(list, prop({ createdAt: NOW - 1000 + i }), NOW); list = r.list; flagged ||= r.removedOldest; }
    assert.equal(list.length, 50); assert.equal(flagged, false);
    const oldest = list.reduce((a, b) => (a.createdAt <= b.createdAt ? a : b));
    const r = add(list, prop({ createdAt: NOW }), NOW);
    assert.equal(r.list.length, 50); assert.equal(r.removedOldest, true);
    assert.equal(r.list.some((p) => p.id === oldest.id), false);
    assert.deepEqual(r.dropped, [oldest.id], 'the id that left the list is reported so the store row can go');
  });
  test('add prunes expired rows first, and an expired row going is not the DK-11 flag', () => {
    const old = prop({ createdAt: NOW - KEEP_MS - 5 });
    const r = add([old], prop({ createdAt: NOW }), NOW);
    assert.equal(r.list.length, 1); assert.equal(r.removedOldest, false);
    assert.deepEqual(r.dropped, [old.id], 'an expired row is reported as dropped too');
  });
  test('a replaced id and a plain add drop nothing', () => {
    const p = prop(); assert.deepEqual(add([], p, NOW).dropped, []);
    assert.deepEqual(add([p], { ...p, title: 'again' }, NOW).dropped, []);
  });
  test('add stores the cleaned proposal', () => {
    const r = add([], prop({ title: 'x'.repeat(500) }), NOW);
    assert.equal(Array.from(r.list[0]!.title).length, 120);
  });
  test('a second add of the same id replaces the first (no duplicate)', () => {
    const p = prop(); const r = add(add([], p, NOW).list, { ...p, title: 'again' }, NOW);
    assert.equal(r.list.length, 1); assert.equal(r.list[0]!.title, 'again');
  });
});

describe('proposals: owner rule (R24)', () => {
  test('a skill character owns the row', () => {
    assert.equal(ownerOf(prop({ skill: { kind: 'character', characterId: CHAR_A.id } })), CHAR_A.id);
  });
  test('the skill character wins over an in-game base of another character', () => {
    assert.equal(ownerOf(prop({ skill: { kind: 'character', characterId: CHAR_A.id }, base: { libraryId: `esi/${CHAR_B.id}/7`, hash: 'h', name: 'n' } })), CHAR_A.id);
  });
  test('All V or All 0 with an in-game base: the base character owns it', () => {
    for (const kind of ['allV', 'allZero'] as const) assert.equal(ownerOf(prop({ skill: { kind }, base: { libraryId: `esi/${CHAR_B.id}/7`, hash: 'h', name: 'n' } })), CHAR_B.id);
  });
  test('All V and a local base, or no base: NULL', () => {
    assert.equal(ownerOf(prop({ base: { libraryId: 'local-1', hash: 'h', name: 'n' } })), null);
    assert.equal(ownerOf(prop()), null);
    assert.equal(ownerOf(prop({ base: { hash: 'h', name: 'n' } })), null);
  });
  test('a character skill with an in-game base of another character keeps that base as hash and name only (no library id, no DK-7 check)', () => {
    const p = clean(prop({ skill: { kind: 'character', characterId: CHAR_A.id }, base: { libraryId: `esi/${CHAR_B.id}/7`, hash: 'h', name: 'n' } }));
    assert.deepEqual(p.base, { hash: 'h', name: 'n' });
    assert.equal(cardState(p, { baseNow: 'other', check: { valid: true, uncertain: false } }), 'pending', 'no stale state without a library id');
  });
  test('a character skill with the same character in-game base keeps the library id', () => {
    const p = clean(prop({ skill: { kind: 'character', characterId: CHAR_A.id }, base: { libraryId: `esi/${CHAR_A.id}/7`, hash: 'h', name: 'n' } }));
    assert.equal(p.base!.libraryId, `esi/${CHAR_A.id}/7`);
  });
  test('an All V proposal on an in-game base of A is owned by A; its base id is kept (A is the owner), so it goes with A', () => {
    const p = clean(prop({ skill: { kind: 'allV' }, base: { libraryId: `esi/${CHAR_A.id}/7`, hash: 'h', name: 'n' } }));
    assert.equal(ownerOf(p), CHAR_A.id); assert.equal(p.base!.libraryId, `esi/${CHAR_A.id}/7`);
  });
  test('B skill on an in-game base of A: owner B, and A\'s id is nowhere in the cleaned record (the R24 branch of clean)', () => {
    const p = clean(prop({ skill: { kind: 'character', characterId: CHAR_B.id }, base: { libraryId: `esi/${CHAR_A.id}/7`, hash: 'h', name: 'n' }, note: 'x' }));
    assert.equal(ownerOf(p), CHAR_B.id);
    assert.deepEqual(leaksCharacter(p, [CHAR_A]), []);
    assert.deepEqual(leaksCharacter(p, [CHAR_B]), [`id ${CHAR_B.id}`], 'the scan does see B, the owner');
  });
  test('a NULL-owner record holds no fixture character id or name, with an in-game base of a character that is not its owner dropped', () => {
    const p = clean(prop({ skill: { kind: 'allV' }, base: { libraryId: 'local-1', hash: 'h', name: 'My Rifter' }, note: 'Swap the afterburner' }));
    assert.equal(ownerOf(p), null);
    assert.deepEqual(leaksCharacter(p, CHARACTERS), []);
  });
});

describe('proposals: card state is computed', () => {
  const ok = { valid: true, uncertain: false };
  const withBase = prop({ base: { libraryId: 'local-1', hash: 'h1', name: 'n' } });
  test('no check yet: checking', () => assert.equal(cardState(prop(), {}), 'checking'));
  test('valid: pending; invalid: bad; uncertain: uncertain', () => {
    assert.equal(cardState(prop(), { check: ok }), 'pending');
    assert.equal(cardState(prop(), { check: { valid: false, uncertain: false } }), 'bad');
    assert.equal(cardState(prop(), { check: { valid: true, uncertain: true } }), 'uncertain');
  });
  test('bad wins over uncertain', () => assert.equal(cardState(prop(), { check: { valid: false, uncertain: true } }), 'bad'));
  test('the base hash changed, or the base is gone: stale (DK-7), also while checking', () => {
    assert.equal(cardState(withBase, { check: ok, baseNow: 'h2' }), 'stale');
    assert.equal(cardState(withBase, { check: ok, baseNow: null }), 'stale');
    assert.equal(cardState(withBase, { baseNow: 'h2' }), 'stale');
    assert.equal(cardState(withBase, { check: ok, baseNow: 'h1' }), 'pending');
  });
  test('a proposal without a library base is never stale', () => assert.equal(cardState(prop({ base: { hash: 'h1', name: 'n' } }), { check: ok, baseNow: 'zz' }), 'pending'));
  test('accepted wins over everything', () => assert.equal(cardState(withBase, { check: { valid: false, uncertain: false }, baseNow: 'h2', accepted: true }), 'accepted'));
  test('the state is never a field of the proposal', () => assert.equal('state' in clean(prop()), false));
});

describe('proposals: grouping by ask (DK-14)', () => {
  test('cards of one ask are one group in arrival order; groups run newest first; loose cards form one group with no ask id', () => {
    const a1 = prop({ askId: 'a', askedAt: NOW - 500, createdAt: NOW - 400 }); const a2 = prop({ askId: 'a', askedAt: NOW - 500, createdAt: NOW - 300 });
    const b1 = prop({ askId: 'b', askedAt: NOW - 200, createdAt: NOW - 100 }); const loose = prop({ createdAt: NOW - 600 });
    const g = groupByAsk([a2, loose, b1, a1]);
    assert.deepEqual(g.map((x) => x.askId), ['b', 'a', null]);
    assert.deepEqual(g[1]!.items.map((p) => p.id), [a1.id, a2.id]);
    assert.equal(g[1]!.askedAt, NOW - 500); assert.equal(g[2]!.askedAt, null);
  });
  test('no proposals: no groups', () => assert.deepEqual(groupByAsk([]), []));
});

describe('proposals: the stored SV-14 policy is checked by clean', () => {
  const good = { from: 'fallback', kind: 'refit', baseline: 'flown' } as const;
  test('the exact shape is kept; every other shape is dropped', () => {
    assert.deepEqual(clean(prop({ policy: good })).policy, good);
    for (const k of ['refit', 'downgrade', 'convert'] as const) for (const b of ['flown', 'designed'] as const) assert.deepEqual(clean(prop({ policy: { from: 'fallback', kind: k, baseline: b } })).policy, { from: 'fallback', kind: k, baseline: b });
    const odd: unknown[] = [null, 1, 'fallback', [], {}, { ...good, from: 'request' }, { ...good, kind: 'edit' }, { ...good, baseline: 'now' }, { ...good, extra: 1 }, { from: 'fallback', kind: 'refit' }, { ...good, kind: 7 }];
    for (const v of odd) assert.equal('policy' in clean(prop({ policy: v as never })), false, JSON.stringify(v));
  });
  test('a proposal without one has none, and clean does not change its input', () => {
    assert.equal('policy' in clean(prop({})), false);
    const src = prop({ policy: { ...good, extra: 1 } as never }); clean(src); assert.deepEqual(Object.keys(src.policy!).sort(), ['baseline', 'extra', 'from', 'kind']);
  });
});

// Accept writes what the card shows. Cargo and implants of the model's body are not written.
import { draftFromProposal } from '../src/logic/accept.js';
describe('M17: Accept drops cargo and implants', () => {
  test('the draft keeps the modules, charges and drones; cargo and implants are empty', () => {
    const p = prop();
    p.body.fit = { ...p.body.fit, cargo: [{ typeId: 28999, quantity: 10 }], implants: [10000] } as typeof p.body.fit;
    const a = draftFromProposal({ proposal: p, id: 'd1', now: '2026-11-14T10:00:00.000Z', hash: { hash: 'h', hashVersion: 1, designKey: 'k' }, base: null, hull: { name: 'Test hull', hullClass: 'frigate' }, runId: 'run1' });
    assert.deepEqual(a.body.fit.cargo, []); assert.deepEqual(a.body.fit.implants, []);
    assert.equal(a.body.fit.modules.length, p.body.fit.modules.length);
  });
});
