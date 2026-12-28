// The pure ask logic. Context, caps, the share question, "Ask without them", the wire params and the map of askUpdate to field states.
// Synthetic ids only. State codes only: the texts are drawn by the view (gui/fm-ask.test.ts).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASK_FITS_MAX, ASK_TEXT_MAX, aqOfUpdate, askBlock, askContext, askStartParams, failKind, fieldState, isActive, joinNames, ownerOfRowId, pilotOf, selectionRefOf, unsharedCharacters, withoutThem,
  type AskFitRef, type AskSelection,
} from '../src/logic/ask.js';
import { MANY_REFS, PACK, SELECTION_OFFSET_MAX } from '../src/service/pack.js';
import { createSessionRefs } from '../src/service/refs.js';

const fit = (id: string, owner: number | null = null): AskFitRef => ({ id, owner });
const sel = (o: Partial<AskSelection> = {}): AskSelection => ({ checked: [], open: null, ...o });
const ALLV = { kind: 'allV' } as const;

describe('context', () => {
  test('checked rows win over the open fit; else the open fit; else none (AQ-2); a context has no folder', () => {
    const open = fit('o1');
    assert.deepEqual(askContext(sel({ checked: [fit('c1'), fit('c2')], open }), null, ALLV), { source: 'checked', fits: [fit('c1'), fit('c2')], count: 2, pilot: ALLV });
    const o = askContext(sel({ open }), null, ALLV);
    assert.equal(o.source, 'open'); assert.equal(o.count, 1); assert.deepEqual(o.fits, [open]);
    const n = askContext(sel(), null, ALLV);
    assert.equal(n.source, 'none'); assert.equal(n.count, 0);
  });
  test('the same row checked twice counts once', () => {
    assert.equal(askContext(sel({ checked: [fit('c1'), fit('c1'), fit('c2')] }), null, ALLV).count, 2);
  });
  test('the pilot is Fly as, else Skills; What if asks as All skills V; All skills 0 stays', () => {
    assert.deepEqual(pilotOf({ kind: 'character', characterId: 7 }, { kind: 'allZero' }), { kind: 'character', characterId: 7 });
    assert.deepEqual(pilotOf(null, { kind: 'character', characterId: 8 }), { kind: 'character', characterId: 8 });
    assert.deepEqual(pilotOf(null, { kind: 'allZero' }), { kind: 'allZero' });
    assert.deepEqual(pilotOf(null, { kind: 'whatIf' }), ALLV);
    assert.deepEqual(pilotOf({ kind: 'allV' }, { kind: 'character', characterId: 9 }), ALLV);
  });
});

describe('caps and the field state', () => {
  const ctxOf = (n: number): ReturnType<typeof askContext> => askContext(sel({ checked: Array.from({ length: n }, (_, i) => fit(`f${i}`)) }), null, ALLV);
  test('AQ-2 nothing selected; AQ-12 over 2,000 fits; AQ-13 over 2,000 characters; empty text only disables', () => {
    assert.equal(askBlock(askContext(sel(), null, ALLV), 'x'), 'no_selection');
    assert.equal(askBlock(ctxOf(ASK_FITS_MAX), 'x'), null);
    assert.equal(askBlock(ctxOf(ASK_FITS_MAX + 1), 'x'), 'too_many');
    assert.equal(askBlock(ctxOf(1), 'a'.repeat(ASK_TEXT_MAX)), null);
    assert.equal(askBlock(ctxOf(1), 'a'.repeat(ASK_TEXT_MAX + 1)), 'too_long');
    assert.equal(askBlock(ctxOf(1), '😀'.repeat(ASK_TEXT_MAX)), null, 'characters, not UTF-16 units');
    assert.equal(askBlock(ctxOf(1), '   '), 'empty_text');
  });
  test('fieldState: hidden until ready (AQ-3), then the block codes', () => {
    assert.equal(fieldState('unknown', null), 'hidden'); assert.equal(fieldState('hidden', null), 'hidden');
    assert.equal(fieldState('ready', null), 'field'); assert.equal(fieldState('ready', 'empty_text'), 'field');
    assert.equal(fieldState('ready', 'no_selection'), 'noSelection'); assert.equal(fieldState('ready', 'too_many'), 'tooMany'); assert.equal(fieldState('ready', 'too_long'), 'tooLong');
  });
});

describe('AQ-4 and Ask without them', () => {
  const mine = { kind: 'character', characterId: 11 } as const;
  test('the pilot and the owners of selected in-game fits that are not shared; ids ascending, once each', () => {
    const ctx = askContext(sel({ checked: [fit('a', 22), fit('b', 22), fit('c', 33), fit('d')] }), mine, ALLV);
    assert.deepEqual(unsharedCharacters(ctx, () => false), [11, 22, 33]);
    assert.deepEqual(unsharedCharacters(ctx, (id) => id === 22), [11, 33]);
    assert.deepEqual(unsharedCharacters(ctx, () => true), []);
    assert.deepEqual(unsharedCharacters(askContext(sel({ checked: [fit('d')] }), null, ALLV), () => false), []);
  });
  test('without them: the pilot becomes All skills V and those characters\' fits leave', () => {
    const ctx = askContext(sel({ checked: [fit('a', 22), fit('c', 33), fit('d')] }), mine, ALLV);
    const w = withoutThem(ctx, [11, 22]);
    assert.deepEqual(w.pilot, ALLV); assert.deepEqual(w.fits.map((f) => f.id), ['c', 'd']); assert.equal(w.count, 2);
    const keepPilot = withoutThem(ctx, [22]);
    assert.deepEqual(keepPilot.pilot, mine); assert.deepEqual(keepPilot.fits.map((f) => f.id), ['c', 'd']);
  });
  test('without them with every fit gone leaves nothing to ask about (AQ-2)', () => {
    const w = withoutThem(askContext(sel({ open: fit('a', 22) }), null, ALLV), [22]);
    assert.equal(w.source, 'none'); assert.equal(w.count, 0);
  });
});

describe('wire params', () => {
  test('refs are session tokens, never a row id or a character id; All V and All 0 carry no ref', () => {
    const refs = createSessionRefs();
    const row = 'esi/90000001/5555';
    const ctx = askContext(sel({ checked: [fit(row, 90000001), fit('local-1')] }), { kind: 'character', characterId: 90000001 }, ALLV);
    const p = askStartParams(ctx, 'Make it cheaper', refs);
    assert.equal(p.text, 'Make it cheaper');
    assert.ok('refs' in p.fits); assert.match(p.fits.refs[0]!, /^f_[0-9a-f]{16}$/);
    assert.ok(p.pilot.kind === 'character' && /^c_[0-9a-f]{16}$/.test(p.pilot.ref));
    const wire = JSON.stringify(p);
    assert.ok(!wire.includes('90000001') && !wire.includes('esi/') && !wire.includes('local-1'));
    assert.equal(refs.fitId(p.fits.refs[0]!), row);
    const f = askStartParams(askContext(sel({ checked: [fit('a')] }), null, { kind: 'allZero' }), 'x', refs);
    assert.ok('refs' in f.fits); assert.deepEqual(f.pilot, { kind: 'allZero' });
  });

  test('selection-over-50: 51 fits go as one s_ ref that maps back to all 51 and their owners; no id on the wire', () => {
    const refs = createSessionRefs();
    const fits = Array.from({ length: 51 }, (_, i) => (i === 7 ? fit('esi/90000001/5555', 90000001) : i === 9 ? fit('esi/90000002/6666', 90000002) : fit(`local-${i}`)));
    const p = askStartParams(askContext(sel({ checked: fits }), null, ALLV), 'x', refs);
    assert.equal(p.fits.refs.length, 1);
    assert.match(p.fits.refs[0]!, /^s_[0-9a-f]{16}$/);
    assert.equal(selectionRefOf(p), p.fits.refs[0]);
    const s = refs.selection(p.fits.refs[0]!)!;
    assert.deepEqual(s.ids, fits.map((f) => f.id));
    assert.deepEqual([...s.owners].sort(), [90000001, 90000002]);
    const wire = JSON.stringify(p);
    assert.ok(!/9000000[12]|esi\/|local-/.test(wire), wire);
  });

  test('50 fits or fewer: one f_ ref per fit, byte-identical to the params before L8-5, and no selection is made', () => {
    const fits = Array.from({ length: MANY_REFS }, (_, i) => fit(`local-${i}`));
    const made: unknown[] = [];
    const base = createSessionRefs();
    const refs = { ...base, selectionRef: (f: readonly AskFitRef[]) => { made.push(f); return base.selectionRef(f); } };
    const p = askStartParams(askContext(sel({ checked: fits }), { kind: 'character', characterId: 90000001 }, ALLV), 'Make it cheaper', refs);
    const before = { text: 'Make it cheaper', fits: { refs: fits.map((f) => base.fitRef(f.id)) }, pilot: { kind: 'character', ref: base.charRef(90000001) } };
    assert.equal(JSON.stringify(p), JSON.stringify(before));
    assert.deepEqual(made, []);
    assert.equal(selectionRefOf(p), null);
  });

  test('the threshold is the most refs one fit_evaluate_many call takes (the pack schema)', () => {
    const t = PACK.tools.find((x) => x.name === 'fit_evaluate_many')!;
    assert.equal(MANY_REFS, 50);
    assert.equal(t.inputSchema.properties!.fitRefs!.maxItems, MANY_REFS);
  });

  test('the last selection offset is the last fit of the largest ask (ASK_FITS_MAX - 1), in the constant and in the pack schema', () => {
    const t = PACK.tools.find((x) => x.name === 'fit_evaluate_many')!;
    assert.equal(SELECTION_OFFSET_MAX, ASK_FITS_MAX - 1);
    assert.equal(t.inputSchema.properties!.offset!.maximum, ASK_FITS_MAX - 1);
  });
});

describe('askUpdate to AQ state', () => {
  const u = (o: object): Parameters<typeof aqOfUpdate>[0] => ({ askId: 'ask-1', state: 'running', ...o }) as never;
  test('running is AQ-5 with its step; with a jobId it is AQ-7', () => {
    assert.deepEqual(aqOfUpdate(u({ step: 'Checking 3 fits' })), { askId: 'ask-1', state: 'running', step: 'Checking 3 fits' });
    assert.deepEqual(aqOfUpdate(u({ step: 'Converting 4 fits', jobId: 'j_1' })), { askId: 'ask-1', state: 'job', jobId: 'j_1', step: 'Converting 4 fits' });
  });
  test('question is AQ-6, done is AQ-10 with its answer', () => {
    assert.deepEqual(aqOfUpdate(u({ state: 'question', question: 'Keep DPS?' })), { askId: 'ask-1', state: 'question', question: 'Keep DPS?' });
    assert.deepEqual(aqOfUpdate(u({ state: 'done', answer: 'Fine' })), { askId: 'ask-1', state: 'done', answer: 'Fine' });
    assert.deepEqual(aqOfUpdate(u({ state: 'done' })), { askId: 'ask-1', state: 'done' });
  });
  test('failed is AQ-8 with its reason kind; cap_reached and busy have their own lines; the reasons AI Chat sends are other', () => {
    assert.equal(failKind('cap_reached'), 'cap_reached'); assert.equal(failKind(' Busy '), 'busy'); assert.equal(failKind('cancelled'), 'cancelled');
    for (const r of ['Fit manager tools are not available now', 'Stopped after too many steps', 'The request was stopped', 'The request failed', undefined, '']) assert.equal(failKind(r), 'other');
    assert.deepEqual(aqOfUpdate(u({ state: 'failed', reason: 'cap_reached' })), { askId: 'ask-1', state: 'failed', failKind: 'cap_reached', reason: 'cap_reached' });
    assert.deepEqual(aqOfUpdate(u({ state: 'failed', reason: 'The request failed' })), { askId: 'ask-1', state: 'failed', failKind: 'other', reason: 'The request failed' });
    assert.equal(aqOfUpdate(u({ state: 'failed' })).state, 'failed');
  });
  test('the forced failed of a Cancel is AQ-11, never AQ-8; after our own Cancel every update stays AQ-11', () => {
    assert.equal(aqOfUpdate(u({ state: 'failed', reason: 'cancelled', jobId: 'j_1' })).state, 'cancelled');
    assert.equal(aqOfUpdate(u({ state: 'running', step: 'x' }), { cancelledHere: true }).state, 'cancelled');
    assert.equal(aqOfUpdate(u({ state: 'failed', reason: 'The request failed' }), { cancelledHere: true }).state, 'cancelled');
  });
  test('active states are running, question and job only', () => {
    for (const s of ['running', 'question', 'job'] as const) assert.equal(isActive(s), true);
    for (const s of ['hidden', 'field', 'failed', 'done', 'cancelled', 'stopped', 'unshared'] as const) assert.equal(isActive(s), false);
  });
});

describe('T16 helpers of the view', () => {
  test('ownerOfRowId reads the character of an in-game row id and nothing else', () => {
    assert.equal(ownerOfRowId('esi/90000001/5555'), 90000001);
    for (const id of ['local-1', 'esi/x/5', 'esi/9/', 'community/1', '', 'xesi/9/5']) assert.equal(ownerOfRowId(id), null, id);
  });
  test('joinNames: one, two, three', () => {
    assert.equal(joinNames([]), '');
    assert.equal(joinNames(['A']), 'A');
    assert.equal(joinNames(['A', 'B']), 'A and B');
    assert.equal(joinNames(['A', 'B', 'C']), 'A, B and C');
  });
});
