// The Whole set block: one line per attribute and target set, the muted target suffix (board-implant-sets-2026-11-10, #targets). Names and numbers are invented sample data.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ImplantBonusesResult, FitImplantTotal } from '../src/engine/types.js';
import { createFakeEngine } from '../src/engine/fake.js';
import { wholeSet, wholeSetLines } from '../src/pages/implantpane.js';
import { byClass, makeDom, resetRecord } from './fakedom.js';
import { asDoc } from './gui/railrig.js';

beforeEach(() => resetRecord());
const total = (o: Partial<FitImplantTotal>): FitImplantTotal => ({ attributeId: 337, name: 'Shield Capacity Bonus', unitId: 105, unit: '%', combine: 'percent', value: 1, typeIds: [1], targets: [], ...o });
const answer = (totals: FitImplantTotal[]): ImplantBonusesResult => ({ items: [], totals, sets: [{ setKey: 9, family: 'Crystal', typeIds: [1, 2], factor: 1.5 }], unknown: [], ignored: [] });

describe('wholeSet', () => {
  test('one attribute with two target sets shows two lines, each with its muted suffix; the set line has none', () => {
    const { doc, root } = makeDom();
    const r = answer([
      total({ targets: [{ kind: 'ship' }] }),
      total({ value: 2, targets: [{ kind: 'skill', name: 'Drones' }, { kind: 'skill', name: 'Drone Interfacing' }] }),
      total({ attributeId: 5, name: 'Memory Modifier', unitId: null, unit: '', combine: 'sum', value: 3, targets: [{ kind: 'pilot' }] }),
      total({ attributeId: 6, name: 'Bare Bonus', targets: [] }),
    ]);
    const block = wholeSet(asDoc(doc), r);
    root.appendChild(block as never);
    const lines = byClass(root, 'fm-impsum')[0]!.children.filter((c) => c.tagName.toLowerCase() === 'p' && !c.classNames().includes('fm-impsum-h'));
    assert.deepEqual(lines.map((p) => p.textContent), [
      'Crystal set bonus ×1.5 on 2 implants',
      'Shield Capacity Bonus +1 % · Ship',
      'Shield Capacity Bonus +2 % · Drones, Drone Interfacing',
      'Memory Modifier +3 · Character',
      'Bare Bonus +1 %',
    ]);
    for (const p of lines) assert.equal(p.getAttribute('dir'), 'auto');
    assert.deepEqual(lines.map((p) => p.children.length), [0, 1, 1, 1, 0]);
    const span = lines[1]!.children[0]!;
    assert.equal(span.tagName.toLowerCase(), 'span');
    assert.deepEqual(span.classNames(), ['fm-impk']);
    assert.equal(span.textContent, ' · Ship');
    assert.equal(lines[1]!.childNodes[0]!.textContent, 'Shield Capacity Bonus +1 %');
  });

  test('wholeSetLines keeps the engine order and gives the target label apart from the text', () => {
    const r = answer([total({ targets: [{ kind: 'ship' }] }), total({ value: 2, targets: [{ kind: 'group', name: 'A' }, { kind: 'group', name: 'B' }, { kind: 'group', name: 'C' }] })]);
    assert.deepEqual(wholeSetLines(r).map((l) => [l.text, l.target]), [
      ['Crystal set bonus ×1.5 on 2 implants', ''], ['Shield Capacity Bonus +1 %', 'Ship'], ['Shield Capacity Bonus +2 %', 'A, B +1 more']]);
  });

  test('wholeSetLines puts the Ship line first when the engine gives the skill pair first; attributes keep their order', () => {
    const r = answer([
      total({ value: 2, targets: [{ kind: 'skill', name: 'Drones' }, { kind: 'skill', name: 'Fighters' }] }),
      total({ attributeId: 5, name: 'Memory Modifier', unitId: null, unit: '', combine: 'sum', value: 3, targets: [{ kind: 'pilot' }] }),
      total({ targets: [{ kind: 'ship' }] }),
      total({ value: 4, targets: [{ kind: 'group', name: 'Gunnery' }] }),
    ]);
    assert.deepEqual(wholeSetLines(r).map((l) => [l.text, l.target]), [
      ['Crystal set bonus ×1.5 on 2 implants', ''],
      ['Shield Capacity Bonus +1 %', 'Ship'], ['Shield Capacity Bonus +4 %', 'Gunnery'], ['Shield Capacity Bonus +2 %', 'Drones, Fighters'],
      ['Memory Modifier +3', 'Character']]);
  });

  test('the fake engine gives one attribute a ship total and a drone skill pair', async () => {
    const e = createFakeEngine();
    const { sets } = await e.implantSets();
    const ids = sets.find((s) => s.family === 'Crystal' && s.grade === 'mid' && s.members.length === 6)!.members.map((m) => m.typeId);
    const r = await e.implantBonuses(ids);
    assert.deepEqual(r.totals.map((x) => [x.attributeId, x.targets]), [
      [20, [{ kind: 'ship' }]],
      [20, [{ kind: 'skill', name: 'Drones' }, { kind: 'skill', name: 'Drone Interfacing' }]],
    ]);
    assert.equal(r.totals.reduce((n, x) => n + x.typeIds.length, 0), 5, 'the Omega carries the key only');
  });
});
