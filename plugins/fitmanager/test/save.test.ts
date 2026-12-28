// Save to game form and outcome logic: pure, no host call. SG codes are the board's (board-save-2026-11-03).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveForm, reauthAfter, needsReread, outcomeCode, NAME_MAX, DESCRIPTION_MAX } from '../src/logic/save.js';
import { createSaveGame, GONE_MS, WRITE_SCOPE } from '../src/app/save.js';
import type { SaveOutcome, DeleteOutcome, HostError } from '../src/logic/save.js';

const base = { name: 'Kestrel Works', description: '', dropped: [], fitsCharacter: true, writeAllowed: true, reauthNeeded: false, mode: 'add' as const };

describe('save-counters', () => {
  test('limits are 50 and 500', () => { assert.equal(NAME_MAX, 50); assert.equal(DESCRIPTION_MAX, 500); });
  test('50 code points pass, 51 give SG-2', () => {
    assert.deepEqual(saveForm({ ...base, name: 'a'.repeat(50) }), { notes: [], canSave: true });
    const r = saveForm({ ...base, name: 'a'.repeat(51) });
    assert.deepEqual(r.notes, ['SG-2']); assert.equal(r.canSave, false);
  });
  test('a 50-emoji name passes (code points, not UTF-16 units)', () => {
    assert.equal(saveForm({ ...base, name: '\u{1F680}'.repeat(50) }).canSave, true);
    assert.deepEqual(saveForm({ ...base, name: '\u{1F680}'.repeat(51) }).notes, ['SG-2']);
  });
  test('a blank name disables Save with no note (SG-2 is for over 50 only)', () => {
    for (const name of ['', '   ', '\t\n', '\u00a0\u3000', '\u202e\u200f', '\u061c\u2066', '\u0000\u007f\u009f', ' \u202a \u2069 ']) {
      const r = saveForm({ ...base, name }); assert.deepEqual(r, { notes: [], canSave: false }, JSON.stringify(name));
    }
  });
  test('a name with one visible character is not blank, hidden characters around it do not count', () => {
    assert.deepEqual(saveForm({ ...base, name: '\u202ea\u202c' }), { notes: [], canSave: true });
    assert.deepEqual(saveForm({ ...base, name: ' \u200d ' }), { notes: [], canSave: false }); // the host clips U+200D when no pictograph stands beside it: nothing is left
  });
  test('hidden characters do not count toward 50', () => {
    assert.equal(saveForm({ ...base, name: 'a'.repeat(50) + '\u202e'.repeat(5) }).canSave, true);
    assert.deepEqual(saveForm({ ...base, name: 'a'.repeat(51) + '\u202e' }).notes, ['SG-2']);
  });
  test('description 500 passes, 501 gives SG-3', () => {
    assert.equal(saveForm({ ...base, description: 'd'.repeat(500) }).canSave, true);
    const r = saveForm({ ...base, description: 'd'.repeat(501) });
    assert.deepEqual(r.notes, ['SG-3']); assert.equal(r.canSave, false);
    assert.deepEqual(saveForm({ ...base, description: '\u{1F680}'.repeat(500) }).notes, []);
  });
});

describe('save-dropped', () => {
  test('SG-4 only informs', () => {
    const r = saveForm({ ...base, dropped: [{ typeId: 1, reason: 'x' }, { typeId: 2, reason: 'y' }] });
    assert.deepEqual(r, { notes: ['SG-4'], canSave: true });
  });
});

describe('save-not-fitting', () => {
  test('SG-5 only informs', () => { assert.deepEqual(saveForm({ ...base, fitsCharacter: false }), { notes: ['SG-5'], canSave: true }); });
});

describe('save-not-allowed', () => {
  test('SG-7 disables Save', () => { assert.deepEqual(saveForm({ ...base, writeAllowed: false }), { notes: ['SG-7'], canSave: false }); });
});

describe('save-reauth', () => {
  test('reauthNeeded gives SG-6 and disables Save', () => { assert.deepEqual(saveForm({ ...base, reauthNeeded: true }), { notes: ['SG-6'], canSave: false }); });
  test('notes come in code order', () => {
    const r = saveForm({ ...base, name: 'a'.repeat(51), description: 'd'.repeat(501), dropped: [{ typeId: 1, reason: '' }], fitsCharacter: false, reauthNeeded: true, writeAllowed: false });
    assert.deepEqual(r.notes, ['SG-2', 'SG-3', 'SG-4', 'SG-5', 'SG-6', 'SG-7']);
  });
});

describe('save-reauth-holds', () => {
  test('held for A until the picker changes; B clears; A again stays clear until a new SG-6', () => {
    let st = reauthAfter(null, 'SG-6', 1);
    assert.deepEqual(st, { characterId: 1 });
    assert.equal(saveForm({ ...base, reauthNeeded: st !== null }).canSave, false);
    st = reauthAfter(st, null, 1); assert.deepEqual(st, { characterId: 1 });
    st = reauthAfter(st, 'SG-13', 1); assert.deepEqual(st, { characterId: 1 });
    st = reauthAfter(st, null, 2); assert.equal(st, null);
    assert.equal(saveForm({ ...base, reauthNeeded: st !== null }).canSave, true);
    st = reauthAfter(st, null, 1); assert.equal(st, null);
    st = reauthAfter(st, 'SG-6', 1); assert.deepEqual(st, { characterId: 1 });
  });
  test('SG-6 for the picked character replaces a hold on another', () => {
    assert.deepEqual(reauthAfter({ characterId: 1 }, 'SG-6', 2), { characterId: 2 });
  });
});

describe('outcome-map', () => {
  const O = (r: SaveOutcome | DeleteOutcome, m: 'add' | 'replace' | 'delete') => outcomeCode(r, m);
  test('saved', () => {
    assert.equal(O({ status: 'saved', fittingId: 1 }, 'add'), 'SG-10');
    assert.equal(O({ status: 'saved', fittingId: 1 }, 'replace'), 'SG-16');
    for (const m of ['add', 'replace'] as const) {
      assert.equal(O({ status: 'saved', fittingId: 1, old: 'deleted' }, m), 'SG-11');
      assert.equal(O({ status: 'saved', fittingId: 1, old: 'not_deleted' }, m), 'SG-12');
      assert.equal(O({ status: 'saved', fittingId: 1, old: 'unknown' }, m), 'SG-16');
    }
  });
  test('deleted, cancelled', () => {
    assert.equal(O({ status: 'deleted' }, 'delete'), null);
    for (const m of ['add', 'replace', 'delete'] as const) assert.equal(O({ status: 'cancelled' }, m), null);
  });
  test('unknown is SG-16 in every mode, never SG-15', () => {
    for (const m of ['add', 'replace', 'delete'] as const) assert.equal(O({ status: 'unknown' }, m), 'SG-16');
  });
  test('needs_reauth', () => { for (const m of ['add', 'replace', 'delete'] as const) assert.equal(O({ status: 'needs_reauth' }, m), 'SG-6'); });
  test('refused', () => {
    for (const m of ['add', 'replace', 'delete'] as const) {
      assert.equal(O({ status: 'refused', message: 'bad thing' }, m), 'SG-13');
      assert.equal(O({ status: 'refused', message: 'Too many fittings' }, m), 'SG-14');
      assert.equal(O({ status: 'refused', message: 'over the LIMIT' }, m), 'SG-14');
      assert.equal(O({ status: 'refused', message: 'Maximum reached' }, m), 'SG-14');
    }
  });
  test('errors', () => {
    for (const m of ['add', 'replace', 'delete'] as const) {
      assert.equal(outcomeCode({ error: 'not_permitted' }, m), 'SG-8');
      for (const e of ['rate_limited', 'unavailable', 'timeout'] as const) assert.equal(outcomeCode({ error: e }, m), 'SG-15');
      for (const e of ['not_found', 'bad_params'] as const) assert.equal(outcomeCode({ error: e }, m), 'SG-13');
      for (const e of ['internal', 'too_large', 'service_conflict', 'something_new']) assert.equal(outcomeCode({ error: e } as unknown as HostError, m), 'SG-15');
    }
  });
});

describe('reread', () => {
  test('true for saved, deleted, unknown; false for the others', () => {
    assert.equal(needsReread({ status: 'saved', fittingId: 1 }), true);
    assert.equal(needsReread({ status: 'deleted' }), true);
    assert.equal(needsReread({ status: 'unknown' }), true);
    assert.equal(needsReread({ status: 'cancelled' }), false);
    assert.equal(needsReread({ status: 'needs_reauth' }), false);
    assert.equal(needsReread({ status: 'refused', message: 'x' }), false);
  });
});

describe('save-no-host-names', () => {
  test('the module source names no write route or scope', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'logic', 'save.ts'), 'utf8');
    for (const w of ['saveFitting', 'deleteFitting', 'write_fittings']) assert.equal(src.includes(w), false, w);
  });
});

describe('overlay', () => {
  const fit = (id: number) => ({ fitting_id: id, name: `f${id}`, description: '', ship_type_id: 1, items: [] }) as never;
  function rig(saved: number) {
    let t = 1000;
    const engine = { toEsi: async (_f: unknown, name: string) => ({ body: { name, description: '', ship_type_id: 1, items: [{ type_id: 1, flag: 'HiSlot0', quantity: 1 }] }, dropped: [] }), itemInfo: async () => new Map(), fromEsi: async () => ({ fit: {} }), render: async () => 'x' };
    const g = createSaveGame({ esi: () => ({ saveFitting: async () => ({ status: 'saved', fittingId: saved }), deleteFitting: async () => ({ status: 'deleted' }) }) as never, permissions: { get: async () => ({ granted: { esi: [WRITE_SCOPE] } }) }, engine: engine as never, reread: () => {}, now: () => t });
    return { g, advance: (ms: number) => { t += ms; } };
  }
  const press = { isTrusted: true } as never;
  test('hides a deleted fit, adds a made one, ends early when listed, expires at GONE_MS + 1', async () => {
    const { g, advance } = rig(9);
    await g.refreshAllowed();
    await g.remove(press, { characterId: 1, fittingId: 2 });
    const prepared = (await g.prepare({} as never, 'N', ''))!;
    await g.save(press, { characterId: 1, prepared, name: 'N', description: '', mode: 'add', fitsCharacter: true });
    const ids = (c: number, l: number[]) => g.overlay(c, l.map(fit)).map((f) => f.fitting_id);
    assert.deepEqual(ids(1, [1, 2, 3]), [1, 3, 9], 'deleted hidden, made added');
    assert.deepEqual(ids(2, [1, 2, 3]), [1, 2, 3], 'another character is untouched');
    advance(GONE_MS);
    assert.deepEqual(ids(1, [1, 2, 3]), [1, 3, 9], 'held at GONE_MS');
    advance(1);
    assert.deepEqual(ids(1, [1, 2, 3]), [1, 2, 3], 'both ended at GONE_MS + 1');
  });
  test('a read that lists the made id ends that memory', async () => {
    const { g } = rig(9);
    await g.refreshAllowed();
    const prepared = (await g.prepare({} as never, 'N', ''))!;
    await g.save(press, { characterId: 1, prepared, name: 'N', description: '', mode: 'add', fitsCharacter: true });
    assert.deepEqual(g.overlay(1, [fit(9)]).map((f) => f.fitting_id), [9]);
    assert.deepEqual(g.overlay(1, [fit(1)]).map((f) => f.fitting_id), [1], 'forgotten once listed');
  });
});
