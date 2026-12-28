// Strategic cruisers: the sub-slot model, the one-subsystem-per-slot rule of the editor, the violation lines that name the missing and the extra kind, the ring layout with the
// left arc, and the client-side list filter. Board: board-ring-scale-2026-11-07.html section "Strategic cruisers". Fake engine data, no host.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../src/engine/fake.js';
import { typeByName } from '../src/engine/faketypes.js';
import type { EngineFit, Violation } from '../src/engine/types.js';
import { createEditor } from '../src/logic/editor.js';
import { ringLayout } from '../src/logic/ringlayout.js';
import { SUBSYSTEM_KINDS, kindAt, placeSubsystems, subsystemGroup, subsystemIndex, subsystemKind, subsystemSet, type SubsystemKind } from '../src/logic/subsystems.js';
import { violationLines } from '../src/logic/violations.js';
import { subsystemSlotParam } from '../src/pages/browser-view.js';
import { manualClock } from './clock.js';
import { body, row } from './storefixtures.js';

const id = (n: string): number => typeByName(n)!.typeId;
const HULLS = ['Tengu', 'Legion', 'Loki', 'Proteus'] as const;

function rig() {
  const clock = manualClock();
  const engine = createFakeEngine();
  const bodies = new Map<string, ReturnType<typeof body>>();
  const editor = createEditor({ engine, clock, newId: () => 'draft-1', loadBody: async (i) => bodies.get(i) ?? null, persist: () => undefined });
  return { editor, engine, clock, bodies };
}
type Rig = ReturnType<typeof rig>;
const subs = (r: Rig) => r.editor.slots().filter((m) => m.group === 'subsystem');
/** Lets the 50 ms coalescing window pass and the evaluation and the save finish. */
const settle = async (r: Rig): Promise<void> => { for (let i = 0; i < 3; i++) { await r.clock.advance(60); await r.clock.flush(); } await r.editor.settled(); };
const place = async (r: Rig, name: string) => { const x = await r.editor.addModule(id(name)); await settle(r); return x; };

describe('the sub-slot model (logic/subsystems.ts)', () => {
  test('the kind comes from the item group; anything else is null', () => {
    assert.equal(subsystemKind('Core Subsystem'), 'core');
    assert.equal(subsystemKind('Defensive Subsystem'), 'defensive');
    assert.equal(subsystemKind('Offensive Subsystem'), 'offensive');
    assert.equal(subsystemKind('Propulsion Subsystem'), 'propulsion');
    for (const g of ['Damage Control', 'Subsystem', 'core subsystem', '', undefined, null]) assert.equal(subsystemKind(g as string), null, String(g));
  });
  test('the order is Core, Defensive, Offensive, Propulsion and the fixed indexes are 0 to 3', () => {
    assert.deepEqual([...SUBSYSTEM_KINDS], ['core', 'defensive', 'offensive', 'propulsion']);
    assert.deepEqual(SUBSYSTEM_KINDS.map(subsystemIndex), [0, 1, 2, 3]);
    assert.deepEqual([0, 1, 2, 3, 4].map(kindAt), ['core', 'defensive', 'offensive', 'propulsion', null]);
    assert.deepEqual(SUBSYSTEM_KINDS.map(subsystemGroup), ['Core Subsystem', 'Defensive Subsystem', 'Offensive Subsystem', 'Propulsion Subsystem']);
    for (const k of SUBSYSTEM_KINDS) assert.equal(subsystemKind(subsystemGroup(k)), k);
  });
  test('placeSubsystems puts each kind in its slot and a second of a kind past the four, keeping every module', () => {
    const kinds = new Map<number, SubsystemKind>([[1, 'defensive'], [2, 'defensive'], [3, 'offensive']]);
    const mods = [{ group: 'subsystem', index: null as number | null, typeId: 1 }, { group: 'subsystem', index: null as number | null, typeId: 2 }, { group: 'subsystem', index: null as number | null, typeId: 3 }, { group: 'high', index: 0, typeId: 9 }];
    placeSubsystems(mods, (n) => kinds.get(n) ?? null);
    assert.deepEqual(mods.map((m) => [m.typeId, m.index]), [[1, 1], [2, 4], [3, 2], [9, 0]]);
  });
  test('subsystemSet: the module of a kind at its index, extras and the missing kinds', () => {
    const kinds = new Map<number, SubsystemKind>([[1, 'defensive'], [2, 'defensive'], [3, 'offensive']]);
    const set = subsystemSet([{ index: 1, typeId: 1 }, { index: 4, typeId: 2 }, { index: 2, typeId: 3 }], (n) => kinds.get(n) ?? null);
    assert.deepEqual(set.slots.map((s) => [s.kind, s.module?.typeId ?? null]), [['core', null], ['defensive', 1], ['offensive', 3], ['propulsion', null]]);
    assert.deepEqual(set.extras.map((m) => m.typeId), [2]);
    assert.deepEqual(set.missing, ['core', 'propulsion']);
    assert.deepEqual(set.duplicated, ['defensive']);
  });
});

describe('the fake engine knows the four strategic cruisers with three subsystems per group', () => {
  for (const hull of HULLS) {
    test(`${hull}: 12 subsystems of the hull, three per group, the group string is the SDE one`, async () => {
      const { engine } = rig();
      const out = await engine.searchItems({ slot: 'subsystem', fitsHull: id(hull), limit: 200 });
      assert.equal(out.items.length >= 12, true, `${hull} has ${out.items.length}`);
      for (const k of SUBSYSTEM_KINDS) assert.ok(out.items.filter((i) => i.group === subsystemGroup(k) && i.name.startsWith(`${hull} `)).length >= 3, `${hull} ${k}`);
    });
  }
});

describe('the editor puts a subsystem in the slot of its kind and replaces what is there', () => {
  for (const hull of HULLS) {
    test(`${hull}: each kind goes to its own index; a second Defensive replaces, the count stays; the replaced one is nowhere (no cargo)`, async () => {
      const r = rig();
      r.editor.newFit(id(hull), 'T3');
      await settle(r);
      const want = await modulesOf(r, hull);
      // placed in reverse order: the index depends on the kind, not on the order of placement
      for (const k of [...SUBSYSTEM_KINDS].reverse()) assert.deepEqual(await place(r, want[k][0]!), { ok: true });
      assert.deepEqual(subs(r).map((m) => [m.index, m.subKind, m.name]), SUBSYSTEM_KINDS.map((k, i) => [i, k, want[k][0]]));
      assert.deepEqual(await place(r, want.defensive[1]!), { ok: true });
      assert.equal(subs(r).length, 4, 'the count stays four');
      assert.deepEqual(subs(r).filter((m) => m.subKind === 'defensive').map((m) => [m.index, m.name]), [[1, want.defensive[1]]]);
      assert.equal(r.editor.doc()!.fit.cargo.length, 0, 'the replaced module is not put in the cargo');
      assert.equal(r.editor.doc()!.fit.modules.some((m) => m.typeId === id(want.defensive[0]!)), false);
      // an explicit target index that is not the kind's slot goes to the kind's own slot
      assert.deepEqual(await r.editor.addModule(id(want.propulsion[1]!), { group: 'subsystem', index: 0 }), { ok: true });
      await settle(r);
      assert.deepEqual(subs(r).map((m) => [m.index, m.name]), [[0, want.core[0]], [1, want.defensive[1]], [2, want.offensive[0]], [3, want.propulsion[1]]]);
      const ev = r.editor.numbers();
      assert.equal(ev.violations.length, 0, `a complete fit has no violation: ${ev.violations.map((v) => v.text)}`);
    });
  }
  test('Defensive twice and no Core cannot be reached by placing', async () => {
    const r = rig();
    r.editor.newFit(id('Tengu'), 'T3');
    await settle(r);
    await place(r, 'Tengu Defensive - Amplification Node');
    await place(r, 'Tengu Defensive - Covert Reconfiguration');
    assert.equal(subs(r).length, 1);
    await r.editor.settled();
    assert.deepEqual(r.editor.numbers().violations.map((l) => l.text).filter((x) => /Core|second/.test(x)), ['Core subsystem missing']);
  });
  test('a hull without subsystem slots is unchanged: a module in a normal group still takes the next free index', async () => {
    const r = rig();
    r.editor.newFit(id('Rifter'), 'F');
    await settle(r);
    await place(r, 'Damage Control II'); await place(r, 'Damage Control II');
    assert.deepEqual(r.editor.slots().map((m) => [m.group, m.index]), [['low', 0], ['low', 1]]);
    assert.equal(r.editor.subsystems(), null);
  });
  test('move and nudge leave a subsystem where its kind is; undo of a replace is the place of the old one (remove then place again)', async () => {
    const r = rig();
    r.editor.newFit(id('Tengu'), 'T3');
    await settle(r);
    await place(r, 'Tengu Core - Electronic Efficiency Gate');
    assert.deepEqual(await r.editor.moveModule('subsystem', 0, 2), { ok: true });
    assert.deepEqual(await r.editor.nudge('subsystem', 0, 'down'), { ok: true });
    assert.deepEqual(subs(r).map((m) => m.index), [0]);
    assert.deepEqual(await r.editor.removeModule('subsystem', 0), { ok: true });
    assert.equal(subs(r).length, 0);
  });
});

/** The three names per kind of a hull, read from the fake catalogue through the engine. */
async function modulesOf(r: Rig, hull: string): Promise<Record<SubsystemKind, string[]>> {
  const out = { core: [], defensive: [], offensive: [], propulsion: [] } as Record<SubsystemKind, string[]>;
  const items = (await r.engine.searchItems({ slot: 'subsystem', fitsHull: id(hull), limit: 200 })).items;
  for (const k of SUBSYSTEM_KINDS) out[k] = items.filter((i) => i.group === subsystemGroup(k) && i.name.startsWith(`${hull} `)).map((i) => i.name);
  return out;
}

describe('an imported fit with a second Defensive and no Core is loaded as it is and flagged (item 5)', () => {
  const EFT = ['[Tengu, Two Defensive]', '', '', '', '', 'Tengu Defensive - Amplification Node', 'Tengu Defensive - Covert Reconfiguration', 'Tengu Offensive - Accelerated Ejection Bay', 'Tengu Propulsion - Fuel Catalyst', ''].join('\n');
  test('both subsystems of one kind stay in the model, the first in its slot, the second past the four; the lines name both problems', async () => {
    const r = rig();
    await r.editor.openText(EFT);
    await settle(r);
    assert.deepEqual(subs(r).map((m) => [m.index, m.subKind, m.name]), [
      [1, 'defensive', 'Tengu Defensive - Amplification Node'], [2, 'offensive', 'Tengu Offensive - Accelerated Ejection Bay'], [3, 'propulsion', 'Tengu Propulsion - Fuel Catalyst'],
      [4, 'defensive', 'Tengu Defensive - Covert Reconfiguration'],
    ]);
    const set = r.editor.subsystems()!;
    assert.deepEqual(set.missing, ['core']);
    assert.deepEqual(set.extras.map((m) => m.name), ['Tengu Defensive - Covert Reconfiguration']);
    const n = r.editor.numbers();
    assert.equal(n.valid, false, 'the fit status is invalid');
    assert.equal(n.header, 'Does not fit');
    const texts = n.violations.map((l) => l.text);
    assert.ok(texts.includes('Core subsystem missing'), texts.join(' | '));
    assert.ok(texts.includes('A second Defensive subsystem has no slot: the game has one slot per group'), texts.join(' | '));
    assert.deepEqual(n.violations.filter((l) => l.subsystem !== undefined).map((l) => [l.subsystem!.kind, l.subsystem!.role, l.severity]).sort(), [['core', 'missing', 'hard'], ['defensive', 'extra', 'hard']]);
  });
  test('placing a Defensive on the filled slot replaces the first and leaves the extra (flagged still)', async () => {
    const r = rig();
    await r.editor.openText(EFT);
    await settle(r);
    await place(r, 'Tengu Defensive - Supplemental Screening');
    assert.deepEqual(subs(r).filter((m) => m.subKind === 'defensive').map((m) => [m.index, m.name]), [[1, 'Tengu Defensive - Supplemental Screening'], [4, 'Tengu Defensive - Covert Reconfiguration']]);
  });
  test('the order of the EFT lines does not matter: Propulsion first, then two Offensive', async () => {
    const r = rig();
    await r.editor.openText(['[Tengu, Odd order]', '', '', '', '', 'Tengu Propulsion - Fuel Catalyst', 'Tengu Offensive - Support Processor', 'Tengu Offensive - Accelerated Ejection Bay', ''].join('\n'));
    await settle(r);
    assert.deepEqual(subs(r).map((m) => [m.index, m.name]), [[2, 'Tengu Offensive - Support Processor'], [3, 'Tengu Propulsion - Fuel Catalyst'], [4, 'Tengu Offensive - Accelerated Ejection Bay']]);
  });
  test('a saved fit that carries the two Defensive at indexes 0 and 1 is put right when it opens, nothing is dropped', async () => {
    const r = rig();
    const fit: EngineFit = { hullTypeId: id('Tengu'), drones: [], cargo: [], implants: [], modules: [
      { group: 'subsystem', index: 0, typeId: id('Tengu Defensive - Amplification Node'), state: 'online' }, { group: 'subsystem', index: 1, typeId: id('Tengu Defensive - Covert Reconfiguration'), state: 'online' } ] };
    const rw = row({ id: 'f1', name: 'Saved', hullTypeId: id('Tengu'), hash: 'h', provenance: { source: 'local', ref: { kind: 'local', id: 'f1' } } });
    r.bodies.set('f1', body('f1', 'Saved', fit));
    await r.editor.openRow(rw);
    await settle(r);
    assert.deepEqual(subs(r).map((m) => [m.index, m.name]), [[1, 'Tengu Defensive - Amplification Node'], [4, 'Tengu Defensive - Covert Reconfiguration']]);
  });
});

describe('violation lines name the kind (the engine gives no slot)', () => {
  const group = (n: number): string | undefined => ({ [id('Tengu Defensive - Amplification Node')]: 'Defensive Subsystem', [id('Tengu Offensive - Support Processor')]: 'Offensive Subsystem' })[n];
  const fit = (...names: string[]): EngineFit => ({ hullTypeId: id('Tengu'), drones: [], cargo: [], implants: [], modules: names.map((n, i) => ({ group: 'subsystem' as const, index: i, typeId: id(n), state: 'online' as const })) });
  const v = (code: Violation['code'], o: Partial<Violation> = {}): Violation => ({ code, severity: 'hard', ...o });
  test('missing: the four kinds minus the fitted ones, one line each, in the game order', () => {
    const lines = violationLines([v('subsystemMissing')], { fit: fit('Tengu Defensive - Amplification Node'), name: () => undefined, group });
    assert.deepEqual(lines.map((l) => l.text), ['Core subsystem missing', 'Offensive subsystem missing', 'Propulsion subsystem missing']);
    assert.ok(lines.every((l) => l.code === 'subsystemMissing' && l.severity === 'hard' && l.resource === null));
  });
  test('duplicate: the kind of the subject, the extra text', () => {
    const lines = violationLines([v('subsystemDuplicate', { subject: { typeId: id('Tengu Offensive - Support Processor') } })], { fit: fit(), name: () => undefined, group });
    assert.deepEqual(lines.map((l) => l.text), ['A second Offensive subsystem has no slot: the game has one slot per group']);
  });
  test('a subsystem whose group is not known keeps the generic engine line', () => {
    const lines = violationLines([v('subsystemMissing')], { fit: fit('Tengu Defensive - Amplification Node'), name: () => undefined, group: () => undefined });
    assert.deepEqual(lines.map((l) => l.text), ['A strategic cruiser needs one subsystem of each kind']);
  });
  test('a soft line carries the soft suffix', () => {
    const lines = violationLines([v('subsystemMissing', { severity: 'soft' })], { fit: fit('Tengu Defensive - Amplification Node'), name: () => undefined, group });
    assert.ok(lines[0]!.text.endsWith(' (within 5 %: a fitting implant may cover it; implants are not modelled)'));
  });
});

describe('the ring layout (board RG-S1)', () => {
  const N = { high: 5, mid: 5, low: 4, rig: 3 };
  test('four subsystem slots at 303, 281, 259 and 237 degrees, Core on top, SUB label at 270', () => {
    const lay = ringLayout(N, 4);
    assert.deepEqual(lay.sub, [303, 281, 259, 237]);
    assert.equal(lay.subLabel, 270);
  });
  test('high, mid and low share the rest of the circle with equal gaps: the board angles', () => {
    const lay = ringLayout(N, 4);
    assert.deepEqual(lay.angles.high.map((a) => Math.round(a)), [330, 346, 3, 19, 35]);
    assert.deepEqual(lay.angles.mid.map((a) => Math.round(a)), [66, 82, 98, 114, 131]);
    assert.deepEqual(lay.angles.low.map((a) => Math.round(a)), [161, 177, 194, 210]);
    assert.deepEqual(lay.angles.rig, [226, 252, 278]);
    // equal steps inside the groups, equal gaps between the groups, and clear of the subsystem block (226..314)
    const step = lay.angles.high[1]! - lay.angles.high[0]!;
    const gap = (a: number, b: number): number => b - a - step;
    const g1 = gap(lay.angles.high.at(-1)!, lay.angles.mid[0]!), g2 = gap(lay.angles.mid.at(-1)!, lay.angles.low[0]!);
    assert.ok(Math.abs(g1 - g2) < 0.3, `${g1} vs ${g2}`);
    assert.ok(lay.angles.high[0]! - step / 2 >= 314 + 7.9 && lay.angles.low.at(-1)! + step / 2 <= 226 - 7.9, 'clear of the block');
    // 14 chips plus the block: the tightest pair (mid, 114 and 131 degrees) is closer than a full chip, so the existing chipFit rule shrinks the chips a little (the board draws them full size)
    assert.ok(lay.main < 0.092 && lay.main > 0.075, `chip ${lay.main}`);
  });
  test('no two chips on the main band overlap (subsystems included)', () => {
    const lay = ringLayout({ high: 8, mid: 8, low: 8, rig: 3 }, 4);
    const all = [...lay.angles.high, ...lay.angles.mid, ...lay.angles.low, ...lay.sub!].sort((a, b) => a - b);
    for (let i = 0; i < all.length; i++) {
      const a = all[i]!, b = all[(i + 1) % all.length]! + (i + 1 === all.length ? 360 : 0);
      const ax = Math.sin(a * Math.PI / 180), ay = -Math.cos(a * Math.PI / 180), bx = Math.sin(b * Math.PI / 180), by = -Math.cos(b * Math.PI / 180);
      assert.ok(0.385 * Math.max(Math.abs(ax - bx), Math.abs(ay - by)) >= lay.main - 1e-9, `${a} / ${b}`);
    }
  });
  // Golden values taken from logic/ringlayout.ts as it was before the subsystem arc existed (git b15042d6): a hull without subsystem slots draws exactly as it did.
  const GOLD: Array<[Record<'high' | 'mid' | 'low' | 'rig', number>, unknown]> = [
    [{ high: 3, mid: 3, low: 3, rig: 3 }, { angles: { high: [-30, 0, 30], mid: [90, 120, 150], low: [210, 240, 270], rig: [226, 252, 278] }, labels: { high: 0, mid: 120, low: 240, rig: 297 }, main: 0.092 }],
    [{ high: 8, mid: 8, low: 8, rig: 3 }, { angles: { high: [-46.4, -33.1, -19.9, -6.6, 6.6, 19.9, 33.1, 46.4], mid: [73.6, 86.9, 100.1, 113.4, 126.6, 139.9, 153.1, 166.4], low: [193.6, 206.9, 220.1, 233.4, 246.6, 259.9, 273.1, 286.4], rig: [226, 252, 278] }, labels: { high: 0, mid: 120, low: 240, rig: 297 }, main: 0.05585541974297731 }],
    [{ high: 5, mid: 5, low: 4, rig: 3 }, { angles: { high: [-45.4, -22.7, 0, 22.7, 45.4], mid: [82.1, 104.9, 127.6, 150.3, 173], low: [209.7, 232.4, 255.1, 277.9], rig: [226, 252, 278] }, labels: { high: 0, mid: 127.6, low: 243.8, rig: 218 }, main: 0.092 }],
    [{ high: 0, mid: 0, low: 0, rig: 0 }, { angles: { high: [], mid: [], low: [], rig: [] }, labels: {}, main: 0.092 }],
    [{ high: 4, mid: 0, low: 2, rig: 1 }, { angles: { high: [-45, -15, 15, 45], mid: [], low: [165, 195], rig: [252] }, labels: { high: 0, low: 180, rig: 289 }, main: 0.092 }],
    [{ high: 7, mid: 7, low: 7, rig: 3 }, { angles: { high: [-45.4, -30.3, -15.1, 0, 15.1, 30.3, 45.4], mid: [74.6, 89.7, 104.9, 120, 135.1, 150.3, 165.4], low: [194.6, 209.7, 224.9, 240, 255.1, 270.3, 285.4], rig: [226, 252, 278] }, labels: { high: 0, mid: 120, low: 240, rig: 297 }, main: 0.06870272758246602 }],
  ];
  test('a hull without subsystem slots draws exactly as before: the layout equals the earlier output (no sub field, no label)', () => {
    for (const [n, gold] of GOLD) {
      for (const lay of [ringLayout(n), ringLayout(n, 0)]) {
        // `main` comes from sin/cos/sqrt: platforms differ in the last ulp (Windows: ...728, Linux: ...731), so it is compared with a tolerance; everything else stays exact.
        const { main, ...rest } = lay as unknown as { main: number };
        const { main: goldMain, ...goldRest } = gold as { main: number };
        assert.deepEqual(rest, goldRest);
        assert.ok(Math.abs(main - goldMain) < 1e-12, `main ${main} vs ${goldMain}`);
      }
    }
  });
});

describe('the list of a chosen subsystem slot (engine subsystemSlot parameter)', () => {
  test('subsystemSlotParam gives the kind of a subsystem slot; undefined for other slots, no target and an extra row', () => {
    assert.deepEqual([0, 1, 2, 3].map((index) => subsystemSlotParam({ group: 'subsystem', index })), ['core', 'defensive', 'offensive', 'propulsion']);
    assert.equal(subsystemSlotParam({ group: 'low', index: 0 }), undefined);
    assert.equal(subsystemSlotParam(null), undefined);
    assert.equal(subsystemSlotParam({ group: 'subsystem', index: 4 }), undefined);
  });
  test('the fake engine answers a subsystemSlot search with that group only', async () => {
    const { engine } = rig();
    for (const kind of SUBSYSTEM_KINDS) {
      const { items } = await engine.searchItems({ subsystemSlot: kind, limit: 60 });
      assert.ok(items.length > 0 && items.every((x) => x.slot === 'subsystem' && x.group === subsystemGroup(kind)), kind);
    }
  });
});

describe('review fixes (logic)', () => {
  const TWO = ['[Tengu, Two Defensive]', '', '', '', '', 'Tengu Defensive - Amplification Node', 'Tengu Defensive - Covert Reconfiguration', 'Tengu Offensive - Accelerated Ejection Bay', 'Tengu Propulsion - Fuel Catalyst', ''].join('\n');
  test('M2: removing the module in its slot lets the extra of its kind move into the freed slot', async () => {
    const r = rig();
    await r.editor.openText(TWO);
    await settle(r);
    assert.deepEqual(subs(r).map((m) => m.index), [1, 2, 3, 4]);
    assert.deepEqual(await r.editor.removeModule('subsystem', 1), { ok: true });
    await settle(r);
    assert.deepEqual(subs(r).map((m) => [m.index, m.name]), [[1, 'Tengu Defensive - Covert Reconfiguration'], [2, 'Tengu Offensive - Accelerated Ejection Bay'], [3, 'Tengu Propulsion - Fuel Catalyst']]);
    assert.deepEqual(r.editor.subsystems()!.extras, []);
  });
  test('M3: with the item info unavailable the indexes stay as they are, nothing is claimed missing; when it arrives the subsystems are put right', async () => {
    const clock = manualClock(); const base = createFakeEngine();
    let down = true; let ready: ((s: 'ready') => void) | null = null;
    const engine = { ...base, itemInfo: (ids: number[]) => (down ? Promise.reject(new Error('away')) : base.itemInfo(ids)), onState: (fn: (s: never) => void) => { ready = fn as never; return () => undefined; } } as unknown as typeof base;
    const saved: Array<number | null> = [];
    const bodies = new Map<string, ReturnType<typeof body>>();
    const editor = createEditor({ engine, clock, newId: () => 'd', loadBody: async (i) => bodies.get(i) ?? null, persist: (e) => { saved.push(...(e.body.fit.modules.filter((m) => m.group === 'subsystem').map((m) => m.index))); } });
    const names = ['Tengu Core - Electronic Efficiency Gate', 'Tengu Defensive - Amplification Node', 'Tengu Offensive - Accelerated Ejection Bay', 'Tengu Propulsion - Fuel Catalyst'];
    // stored with Defensive at 0 and Core at 1: only the kinds can tell they are in the wrong slots
    const fit: EngineFit = { hullTypeId: id('Tengu'), drones: [], cargo: [], implants: [], modules: [names[1]!, names[0]!, names[2]!, names[3]!].map((n, i) => ({ group: 'subsystem' as const, index: i, typeId: id(n), state: 'online' as const })) };
    bodies.set('f', body('f', 'Saved', fit));
    await editor.openRow(row({ id: 'f', name: 'Saved', hullTypeId: id('Tengu'), hash: 'h', provenance: { source: 'local', ref: { kind: 'local', id: 'f' } } }));
    for (let i = 0; i < 3; i++) { await clock.advance(60); await clock.flush(); }
    const idx = (): number[] => editor.slots().filter((m) => m.group === 'subsystem').map((m) => m.index);
    assert.deepEqual(idx(), [0, 1, 2, 3], 'unchanged while the kinds are unknown');
    assert.equal(editor.subsystems(), null, 'no slot is claimed empty or missing');
    assert.equal(editor.numbers().violations.some((l) => l.subsystem?.role === 'missing'), false);
    assert.deepEqual(saved, [], 'nothing was saved');
    down = false;
    ready!('ready');
    for (let i = 0; i < 3; i++) { await clock.advance(60); await clock.flush(); }
    await editor.settled();
    assert.deepEqual(editor.slots().filter((m) => m.group === 'subsystem').map((m) => [m.index, m.subKind]), [[0, 'core'], [1, 'defensive'], [2, 'offensive'], [3, 'propulsion']]);
    assert.notEqual(editor.subsystems(), null);
  });
  test('M4 and L8: the fake says nothing of an empty hull; a kind fitted three times gives one duplicate line', async () => {
    const { engine } = rig();
    const fit = (names: string[]): EngineFit => ({ hullTypeId: id('Tengu'), drones: [], cargo: [], implants: [], modules: names.map((n, i) => ({ group: 'subsystem' as const, index: i, typeId: id(n), state: 'online' as const })) });
    const codes = async (f: EngineFit): Promise<string[]> => (await engine.evaluate(f, { kind: 'allV' }, undefined, 'now')).violations.map((v) => v.code);
    assert.deepEqual(await codes(fit([])), []);
    assert.deepEqual(await codes(fit(['Tengu Defensive - Amplification Node'])), ['subsystemMissing', 'subsystemMissing', 'subsystemMissing']);      // one per empty slot (Core, Offensive, Propulsion), like the data engine
    const three = await codes(fit(['Tengu Defensive - Amplification Node', 'Tengu Defensive - Covert Reconfiguration', 'Tengu Defensive - Supplemental Screening']));
    assert.equal(three.filter((c) => c === 'subsystemDuplicate').length, 1);
  });
  test('the owner case still reads right when the hull has nothing else: a bare T3 hull has no violation line', async () => {
    const r = rig();
    r.editor.newFit(id('Tengu'), 'Bare');
    await settle(r);
    assert.deepEqual(r.editor.numbers().violations, []);
  });
});

describe('one subsystem_missing per empty slot (the data engine) is one line per missing kind, not one list per violation', () => {
  const amp = 'Tengu Defensive - Amplification Node';
  const fit = (): EngineFit => ({ hullTypeId: id('Tengu'), drones: [], cargo: [], implants: [], modules: [{ group: 'subsystem', index: 1, typeId: id(amp), state: 'online' }] });
  test('three subsystem_missing violations on a Tengu with only a Defensive give the three lines once', () => {
    const m: Violation = { code: 'subsystemMissing', severity: 'hard' };
    const lines = violationLines([m, m, m], { fit: fit(), name: () => undefined, group: (n) => (n === id(amp) ? 'Defensive Subsystem' : undefined) });
    assert.deepEqual(lines.map((l) => l.text), ['Core subsystem missing', 'Offensive subsystem missing', 'Propulsion subsystem missing']);
  });
  test('the fake engine sends one violation per empty slot, like the data engine', async () => {
    const { engine } = rig();
    const res = await engine.evaluate(fit(), { kind: 'allV' }, undefined, 'now');
    assert.equal(res.violations.filter((x) => x.code === 'subsystemMissing').length, 3);
  });
});
