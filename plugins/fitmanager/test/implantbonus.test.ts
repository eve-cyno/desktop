// Implant bonuses: the page-memory cache and the texts. Names and numbers are invented sample data.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineClient, FitImplantBonus, FitImplantTarget, ImplantBonusesResult } from '../src/engine/types.js';
import { bonusText, createImplantBonuses, factorText, MAX_CACHED, targetLabel, totalText } from '../src/logic/implantbonus.js';

const result = (ids: number[]): ImplantBonusesResult => ({ items: ids.map((typeId) => ({ typeId, name: `Implant ${typeId}`, slot: null, modelled: true, bonuses: [] })), totals: [], sets: [], unknown: [], ignored: [] });
function stub() {
  const calls: Array<{ ids: number[]; p?: string }> = [];
  let fail = false; let hold: Array<() => void> = []; let gate = false; const metaFns: Array<() => void> = [];
  const engine = {
    implantBonuses: (ids: number[], p?: string) => {
      calls.push({ ids: [...ids], ...(p === undefined ? {} : { p }) });
      if (gate) return new Promise<ImplantBonusesResult>((res, rej) => hold.push(() => (fail ? rej(new Error('x')) : res(result(ids)))));
      return fail ? Promise.reject(new Error('x')) : Promise.resolve(result(ids));
    },
    onMetaChange: (fn: () => void) => { metaFns.push(fn); return () => { metaFns.splice(metaFns.indexOf(fn), 1); }; },
  } as unknown as EngineClient;
  return { engine, calls, metaFns, setFail: (v: boolean) => { fail = v; }, setGate: (v: boolean) => { gate = v; }, release: () => { const h = hold; hold = []; h.forEach((f) => f()); } };
}
const b = (o: Partial<FitImplantBonus>): FitImplantBonus => ({ attributeId: 1, name: 'Test Bonus', unitId: null, unit: '', base: 0, value: 0, setKey: false, ...o });

describe('bonusText', () => {
  test('unit formats by id', () => {
    assert.equal(bonusText(b({ unitId: 105, unit: '%', value: 2.01 })), 'Test Bonus +2.01 %');
    assert.equal(bonusText(b({ unitId: 121, unit: '%', value: 4 })), 'Test Bonus +4 %');
    assert.equal(bonusText(b({ unitId: 124, unit: '%', value: 33.583 })), 'Test Bonus +33.58 %');
    assert.equal(bonusText(b({ unitId: 104, unit: 'x', value: 1.15 })), 'Test Bonus ×1.15');
    assert.equal(bonusText(b({ unitId: 120, unit: 'points', value: 3 })), 'Test Bonus +3');
    assert.equal(bonusText(b({ unitId: 139, unit: '', value: 4 })), 'Test Bonus +4');
    assert.equal(bonusText(b({ unitId: null, value: 3 })), 'Test Bonus +3');
    assert.equal(bonusText(b({ unitId: 9, unit: 'km', value: 12.5 })), 'Test Bonus +12.5 km');
  });
  test('U+2212 for a negative value, up to 2 decimals, no trailing zeros', () => {
    assert.equal(bonusText(b({ unitId: 105, unit: '%', value: -2 })), 'Test Bonus −2 %');
    assert.equal(bonusText(b({ unitId: 105, unit: '%', value: -0.056 })), 'Test Bonus −0.06 %');
    assert.equal(bonusText(b({ unitId: 105, unit: '%', value: 1.5 })), 'Test Bonus +1.5 %');
    assert.doesNotMatch(bonusText(b({ unitId: 105, unit: '%', value: -2 })), /-/);
  });
  test('a set-key row always reads as a multiplier; an unnamed key is "Set bonus"', () => {
    assert.equal(bonusText(b({ setKey: true, name: '', unitId: null, value: 2 })), 'Set bonus ×2');
    assert.equal(bonusText(b({ setKey: true, name: 'Crystal Set Bonus', unitId: 105, unit: '%', value: 1.1 })), 'Crystal Set Bonus ×1.1');
  });
  test('a figure that rounds to 0 has no sign: "0", never "+0" or "−0"', () => {
    assert.equal(bonusText(b({ unitId: 105, unit: '%', value: 0.001 })), 'Test Bonus 0 %');
    assert.equal(bonusText(b({ unitId: 105, unit: '%', value: -0.004 })), 'Test Bonus 0 %');
    assert.equal(bonusText(b({ unitId: 120, unit: 'points', value: -0 })), 'Test Bonus 0');
    assert.equal(bonusText(b({ unitId: 105, unit: '%', value: -0.006 })), 'Test Bonus −0.01 %');
    assert.equal(totalText({ attributeId: 1, name: 'Memory Modifier', unitId: null, unit: '', combine: 'sum', value: 0.0001, typeIds: [1], targets: [] }), 'Memory Modifier 0');
  });
  test('SDE names go through cleanLine', () => {
    assert.equal(bonusText(b({ name: '  Evil‮ Name\u0007 ', unitId: null, value: 1 })), 'Evil Name +1');
  });
});

describe('totalText and factorText', () => {
  test('a product total is a multiplier, a percent total a percent', () => {
    assert.equal(totalText({ attributeId: 1, name: 'Shield Boost Bonus', unitId: 105, unit: '%', combine: 'percent', value: 33.83, typeIds: [1], targets: [] }), 'Shield Boost Bonus +33.83 %');
    assert.equal(totalText({ attributeId: 1, name: 'Factor', unitId: null, unit: '', combine: 'product', value: 1.51, typeIds: [1], targets: [] }), 'Factor ×1.51');
    assert.equal(totalText({ attributeId: 1, name: 'Memory Modifier', unitId: null, unit: '', combine: 'sum', value: 3, typeIds: [1], targets: [] }), 'Memory Modifier +3');
  });
  test('the set factor line, with the one-implant form', () => {
    assert.equal(factorText({ setKey: 1, family: 'Crystal', typeIds: [1, 2, 3, 4, 5, 6], factor: 2.0123 }), 'Crystal set bonus ×2.01 on 6 implants');
    assert.equal(factorText({ setKey: 1, family: 'Crystal', typeIds: [1], factor: 1.25 }), 'Crystal set bonus ×1.25 on 1 implant');
    assert.equal(factorText({ setKey: 1, family: 'Grail', typeIds: [1, 2], factor: 2 }), 'Grail set bonus ×2 on 2 implants');
    // no family name: the line starts with the words of the set-key row ("Set bonus"), not with a space or a lower-case "set"
    assert.equal(factorText({ setKey: 1, family: '', typeIds: [1, 2], factor: 2 }), 'Set bonus ×2 on 2 implants');
    assert.equal(factorText({ setKey: 1, family: '  \u0007 ', typeIds: [1], factor: 1.25 }), 'Set bonus ×1.25 on 1 implant');
  });
});

describe('the cache', () => {
  test('dedupes by slot, keeps the first of a slot, and leaves ids of unknown slot', async () => {
    const s = stub(); const bon = createImplantBonuses(s.engine);
    await bon.get([5, 6, 7, 8], { slots: [1, 1, null, 2] });
    assert.deepEqual(s.calls.map((c) => c.ids), [[5, 7, 8]]);
  });
  test('an empty list answers without a call', async () => {
    const s = stub(); const bon = createImplantBonuses(s.engine);
    assert.deepEqual((await bon.get([])).items, []);
    assert.equal(s.calls.length, 0);
  });
  test('the key is the sorted ids; the priority goes through; a repeat is one call', async () => {
    const s = stub(); const bon = createImplantBonuses(s.engine);
    await bon.get([3, 1, 2], { priority: 'idle' }); await bon.get([2, 3, 1]);
    assert.equal(s.calls.length, 1); assert.equal(s.calls[0]!.p, 'idle');
  });
  test('a call in flight is shared', async () => {
    const s = stub(); s.setGate(true); const bon = createImplantBonuses(s.engine);
    const a = bon.get([1]); const c = bon.get([1]);
    s.release(); await Promise.all([a, c]);
    assert.equal(s.calls.length, 1);
  });
  test(`at most ${MAX_CACHED} answers; the oldest is dropped first`, async () => {
    const s = stub(); const bon = createImplantBonuses(s.engine);
    for (let i = 1; i <= MAX_CACHED + 1; i++) await bon.get([i]);
    assert.equal(s.calls.length, MAX_CACHED + 1);
    await bon.get([MAX_CACHED + 1]); assert.equal(s.calls.length, MAX_CACHED + 1);
    await bon.get([2]); assert.equal(s.calls.length, MAX_CACHED + 1);
    await bon.get([1]); assert.equal(s.calls.length, MAX_CACHED + 2);
  });
  test('a failure is not cached, and not shared after it settles', async () => {
    const s = stub(); const bon = createImplantBonuses(s.engine);
    s.setFail(true);
    await assert.rejects(bon.get([1]));
    s.setFail(false);
    assert.deepEqual((await bon.get([1])).items.map((i) => i.typeId), [1]);
    assert.equal(s.calls.length, 2);
    await bon.get([1]); assert.equal(s.calls.length, 2);
  });
  test('start and stop clear it; a meta change clears it only between start and stop', async () => {
    const s = stub(); const bon = createImplantBonuses(s.engine);
    await bon.get([1]); bon.start(); await bon.get([1]); assert.equal(s.calls.length, 2);
    await bon.get([1]); assert.equal(s.calls.length, 2);
    assert.equal(s.metaFns.length, 1);
    s.metaFns[0]!(); await bon.get([1]); assert.equal(s.calls.length, 3);
    bon.stop(); assert.equal(s.metaFns.length, 0);
    await bon.get([1]); assert.equal(s.calls.length, 4);
    bon.start(); bon.start(); assert.equal(s.metaFns.length, 1);
  });
  test('an answer that arrives after a clear is not cached', async () => {
    const s = stub(); s.setGate(true); const bon = createImplantBonuses(s.engine);
    const p = bon.get([1]); bon.start(); s.release(); await p;
    s.setGate(false); await bon.get([1]);
    assert.equal(s.calls.length, 2);
  });
});

describe('targetLabel', () => {
  const g = (name: string): FitImplantTarget => ({ kind: 'group', name });
  const sk = (name: string): FitImplantTarget => ({ kind: 'skill', name });
  test('ship, pilot, a skill pair and a group', () => {
    assert.equal(targetLabel([{ kind: 'ship' }]), 'Ship');
    assert.equal(targetLabel([{ kind: 'pilot' }]), 'Character');
    assert.equal(targetLabel([sk('Drones'), sk('Drone Interfacing')]), 'Drones, Drone Interfacing');
    assert.equal(targetLabel([g('Energy Weapon')]), 'Energy Weapon');
    assert.equal(targetLabel([{ kind: 'ship' }, g('Energy Weapon')]), 'Ship, Energy Weapon');
  });
  test('three or more names read "A, B +n more"', () => {
    assert.equal(targetLabel([g('A'), g('B'), g('C')]), 'A, B +1 more');
    assert.equal(targetLabel([{ kind: 'ship' }, { kind: 'pilot' }, g('A'), sk('B')]), 'Ship, Character +2 more');
  });
  test('names are sorted ship, pilot, group, skill before the cut, stable within a kind', () => {
    assert.equal(targetLabel([sk('Drones'), { kind: 'ship' }]), 'Ship, Drones');
    assert.equal(targetLabel([sk('Drones'), g('Gunnery'), { kind: 'pilot' }, { kind: 'ship' }]), 'Ship, Character +2 more');
    assert.equal(targetLabel([sk('B'), sk('A'), { kind: 'ship' }, { kind: 'pilot' }]), 'Ship, Character +2 more');
    assert.equal(targetLabel([sk('Z'), sk('A'), g('Y'), g('X')]), 'Y, X +2 more');
  });
  test('no targets, or only a nameless one, give the empty label; names go through cleanLine', () => {
    assert.equal(targetLabel([]), '');
    assert.equal(targetLabel([{ kind: 'group' }, g('  ')]), '');
    assert.equal(targetLabel([g(' Evil\u0007 Group ')]), 'Evil Group');
  });
});
