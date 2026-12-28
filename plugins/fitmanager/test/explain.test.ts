// "Why it does not fit", module browser deltas and the idle queue.
// Was red until src/logic/idle.ts and src/logic/explain.ts existed.
// Red because: both modules do not exist (import fails with ERR_MODULE_NOT_FOUND).
//
// ASSUMED API
// src/logic/idle.ts
//   createIdleQueue(o?: { maxInFlight?: number }): IdleQueue                      maxInFlight default 4 (at most 4 engine calls in flight)
//   IdleQueue = { run<T>(task: () => Promise<T>, priority: 'now' | 'idle'): Promise<T>; inFlight(): number; pending(): number; peak(): number }
//       A task starts when fewer than maxInFlight run; when a slot frees, the oldest waiting 'now' task goes first, else the oldest 'idle' one. A rejection frees the slot and
//       rejects that run() only. The cap holds for 'now' too: priority decides the order, not the limit.
//   batchesOf<T>(items: T[], size = 5): T[][]                                     row badges are validated 5 at a time
// src/logic/explain.ts
//   signedPercent(pct: number | null): string        "+0.9 %", "−1.6 %" (U+2212), "±0.0 %" for 0; null (no base to compare with) -> "–"
//   explainResource(deps: { engine: EngineClient; queue: IdleQueue; skills: SkillInput }, fit: EngineFit, violation: Violation): Promise<{ initial: WhyModel; done: Promise<WhyModel> }>
//       violation.code must be 'cpu' | 'pg' | 'calibration' (otherwise rejects). Resolves once names are read (itemInfo); `done` resolves when all candidates are evaluated.
//       Candidates: for each module that is a consumer in violation.consumers, removing it (to = "empty slot") and same-group variants (ItemInfo.group equal, found with
//       engine.searchItems, resource cost below the current module's). Each is evaluated with priority 'idle' through the queue; only those that bring the resource within
//       capacity stay; the best 5 are kept ordered by DPS change, then EHP change (both descending), then the `to` name.
//   WhyModel = { resource: 'cpu' | 'pg' | 'calibration'; resourceLabel: string /* CPU, Powergrid, Calibration */; unit: string /* tf, MW, '' */;
//                over: number; overText: string /* line 1 of the why text */;
//                consumers: Array<{ typeId: number; name: string; amount: number; share: number /* 0..1 of violation.use.used */; shareText: string /* "96 %" */ }>;
//                checking: boolean; checkingText: string | null /* "Checking changes…" while checking */;
//                changes: Array<{ from: string; to: string; saved: number; dps: number | null; ehp: number | null /* percent change vs the open fit */; text: string }>;
//                none: boolean; noneText: string | null }
//   createDeltaCache(): DeltaCache
//   createDeltaTable(deps: { engine: EngineClient; queue: IdleQueue; skills: SkillInput; skillSource: string; cache?: DeltaCache }): DeltaTable
//   DeltaTable.request(fit: EngineFit, selected: { group: SlotGroup; index: number } | null, candidates: ItemRow[]): { rows: DeltaRow[]; done: Promise<DeltaRow[]> }
//       Each candidate is put in the selected slot (replacing what is there) when its slot group is the selected group, else in the first free slot of its group (free index below the
//       group capacity from the engine's resources). A group without a free slot gives state 'full' and the "no free slot" note. Results are cached by (hash of the resulting fit, skillSource);
//       the open fit's own evaluation is cached too. Engine stopped (state() 'stopped'): every row 'unavailable' at once and no engine call. The rows returned first are 'computing'.
//   DeltaRow = { typeId: number; name: string; cpu: number; pg: number; state: 'computing' | 'ready' | 'unavailable' | 'full'; dDps: number | null; dEhp: number | null; note: string | null }
//       dDps and dEhp: percent change against the open fit (null when the open fit's value is 0).
//   deltaText(row: DeltaRow, col: 'dps' | 'ehp'): string      computing "…", unavailable or full or null "–", else signedPercent
//   sortDeltas(rows: DeltaRow[], by: 'dps' | 'ehp' | 'cpu' | 'name'): DeltaRow[]     dps, ehp: descending; cpu: ascending; name: ascending; rows that are not ready last; ties by name; a new array
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../src/engine/fake.js';
import { typeByName } from '../src/engine/faketypes.js';
import type { EngineClient, EngineFit, EngineState, ItemRow, ModuleState, Priority, SkillInput, SlotGroup, Violation } from '../src/engine/types.js';
import { formatNumber } from '../src/logic/format.js';
import { t } from '../src/logic/strings.js';
import { batchesOf, createIdleQueue } from '../src/logic/idle.js';
import { createDeltaCache, createDeltaTable, deltaText, explainResource, signedPercent, sortDeltas, type DeltaRow } from '../src/logic/explain.js';

const ALLV: SkillInput = { kind: 'allV' };
const id = (n: string): number => typeByName(n)!.typeId;
const mod = (name: string, group: SlotGroup, index: number, state: ModuleState = 'online') => ({ group, index, typeId: id(name), state });
const rifter = (...mods: ReturnType<typeof mod>[]): EngineFit => ({ hullTypeId: id('Rifter'), modules: mods, drones: [], cargo: [], implants: [] });

interface Deferred { promise: Promise<void>; resolve(): void }
function defer(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}
const tick = () => new Promise<void>((r) => setImmediate(r));

/** the fake engine with a log of validate and evaluate calls (with priority) and a count of calls running at once */
function spy(over: Partial<EngineClient> = {}, state: EngineState = 'ready') {
  const base = createFakeEngine();
  const log: Array<{ method: 'validate' | 'evaluate'; priority: Priority | undefined; options?: unknown }> = [];
  let running = 0; let peak = 0;
  const track = async <R>(method: 'validate' | 'evaluate', priority: Priority | undefined, run: () => Promise<R>, options?: unknown): Promise<R> => {
    log.push({ method, priority, ...(options === undefined ? {} : { options }) }); running++; peak = Math.max(peak, running);
    try { await tick(); return await run(); } finally { running--; }
  };
  const engine: EngineClient = {
    ...base, state: () => state,
    validate: (fit, skills, p, options) => track('validate', p, () => base.validate(fit, skills, p, options), options),
    evaluate: (fit, skills, options, p) => track('evaluate', p, () => base.evaluate(fit, skills, options, p)),
    ...over,
  };
  return { engine, log, calls: log, peak: () => peak, evaluations: () => log.filter((l) => l.method === 'evaluate').length, base };
}

describe('idle queue (spec 6.1, 21)', () => {
  test('at most 4 run at once; the rest wait and start as slots free', async () => {
    const q = createIdleQueue(); const started: number[] = []; const gates = Array.from({ length: 10 }, () => defer());
    const runs = gates.map((g, i) => q.run(async () => { started.push(i); await g.promise; return i; }, 'idle'));
    await tick();
    assert.deepEqual(started, [0, 1, 2, 3]); assert.equal(q.inFlight(), 4); assert.equal(q.pending(), 6);
    gates[1]!.resolve(); await tick();
    assert.deepEqual(started, [0, 1, 2, 3, 4]); assert.equal(q.inFlight(), 4);
    for (const g of gates) g.resolve();
    assert.deepEqual(await Promise.all(runs), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(q.peak(), 4); assert.equal(q.inFlight(), 0); assert.equal(q.pending(), 0);
  });

  test('a waiting now task goes before waiting idle tasks, but not above the cap', async () => {
    const q = createIdleQueue(); const started: string[] = []; const gates: Deferred[] = [];
    const go = (name: string, p: Priority) => { const g = defer(); gates.push(g); return q.run(async () => { started.push(name); await g.promise; }, p); };
    for (let i = 0; i < 4; i++) go(`idle${i}`, 'idle');
    go('idle4', 'idle'); go('idle5', 'idle'); go('now', 'now');
    await tick();
    assert.deepEqual(started, ['idle0', 'idle1', 'idle2', 'idle3'], 'the cap holds for now as well');
    gates[0]!.resolve(); await tick();
    assert.deepEqual(started.slice(4), ['now'], 'now beats the idle tasks that were waiting before it');
    gates[1]!.resolve(); await tick();
    assert.deepEqual(started.slice(4), ['now', 'idle4'], 'idle stays first come first served');
    for (const g of gates) g.resolve();
  });

  test('a failing task rejects its own run and frees the slot', async () => {
    const q = createIdleQueue({ maxInFlight: 1 });
    const bad = q.run(async () => { throw new Error('boom'); }, 'idle');
    const good = q.run(async () => 7, 'idle');
    await assert.rejects(bad, /boom/); assert.equal(await good, 7); assert.equal(q.inFlight(), 0);
  });

  test('the cap is configurable', async () => {
    const q = createIdleQueue({ maxInFlight: 2 }); const gates = Array.from({ length: 5 }, () => defer());
    const runs = gates.map((g) => q.run(() => g.promise, 'idle')); await tick();
    assert.equal(q.inFlight(), 2); gates.forEach((g) => g.resolve()); await Promise.all(runs); assert.equal(q.peak(), 2);
  });

  test('row badges are validated 5 at a time', () => {
    assert.deepEqual(batchesOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11]]);
    assert.deepEqual(batchesOf([], 5), []); assert.deepEqual(batchesOf([1, 2, 3], 2), [[1, 2], [3]]);
  });
});

describe('signed changes as in 13.2', () => {
  test('one decimal, a real minus sign, plus-minus for zero, a dash when there is no base', () => {
    assert.equal(signedPercent(0.9), '+0.9 %'); assert.equal(signedPercent(-1.6), '−1.6 %'); assert.equal(signedPercent(0), '±0.0 %');
    assert.equal(signedPercent(0.04), '±0.0 %', 'rounds to zero at one decimal'); assert.equal(signedPercent(12.345), '+12.3 %');
    assert.equal(signedPercent(null), '–');
  });
});

describe('ED-21 Why it does not fit', () => {
  // Rifter: PG 45. One 425mm AutoCannon II (PG 120) and a 1MN Afterburner II (PG 5): 125 / 45, over by 80.
  const pgFit = rifter(mod('425mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0));
  async function violationOf(e: EngineClient, fit: EngineFit, code: 'cpu' | 'pg'): Promise<Violation> {
    const v = (await e.validate(fit, ALLV)).violations.find((x) => x.code === code);
    assert.ok(v, `fixture must violate ${code}`); return v;
  }

  test('C: the table lists every consumer of the evaluation, not only the few the violation names, and the shares are of the real total', async () => {
    const s = spy(); const queue = createIdleQueue();
    const v = await violationOf(s.base, pgFit, 'pg');
    const ev = await s.base.evaluate(pgFit, ALLV);
    assert.ok(ev.perModule.length >= 2);
    const top1: Violation = { ...v, consumers: v.consumers!.slice(0, 1) };           // the engine lists its heaviest few single modules only
    const { initial } = await explainResource({ engine: s.engine, queue, skills: ALLV }, pgFit, top1, ev.perModule);
    assert.deepEqual(initial.consumers.map((c) => [c.name, c.amount, c.shareText]), [['425mm AutoCannon II', 120, '96 %'], ['1MN Afterburner II', 5, '4 %']]);
    const without = await explainResource({ engine: s.engine, queue, skills: ALLV }, pgFit, top1);
    assert.equal(without.initial.consumers.length, 1, 'no per-module loads: the violation list is what there is');
  });

  test('top consumers with their share of the total, the over line, and "Checking changes…" before the evaluations finish', async () => {
    const s = spy(); const queue = createIdleQueue();
    const v = await violationOf(s.base, pgFit, 'pg');
    const { initial, done } = await explainResource({ engine: s.engine, queue, skills: ALLV }, pgFit, v);
    assert.equal(initial.resource, 'pg'); assert.equal(initial.resourceLabel, 'Powergrid'); assert.equal(initial.unit, 'MW');
    assert.equal(initial.over, 80); assert.equal(initial.overText, 'Powergrid is over by 80 MW.');
    assert.deepEqual(initial.consumers.map((c) => [c.name, c.amount, c.shareText]), [['425mm AutoCannon II', 120, '96 %'], ['1MN Afterburner II', 5, '4 %']]);
    assert.equal(initial.consumers[0]!.share, 0.96);
    assert.equal(initial.checking, true); assert.equal(initial.checkingText, 'Checking changes…'); assert.deepEqual(initial.changes, []);
    const final = await done;
    assert.equal(final.checking, false); assert.equal(final.checkingText, null);
  });

  test('single changes that bring the resource within capacity: removal and lighter same-group variants, best DPS first, text per ED-21', async () => {
    const s = spy(); const queue = createIdleQueue();
    const v = await violationOf(s.base, pgFit, 'pg');
    const { done } = await explainResource({ engine: s.engine, queue, skills: ALLV }, pgFit, v);
    const final = await done;
    assert.deepEqual(final.changes.map((c) => c.to), ['200mm AutoCannon II', '200mm AutoCannon I', t('fm.ed.21.emptySlot')]);
    assert.ok(final.changes.every((c) => c.from === '425mm AutoCannon II'));
    assert.equal(final.none, false); assert.equal(final.noneText, null);
    const base = await s.base.evaluate(pgFit, ALLV);
    const swapped = await s.base.evaluate(rifter(mod('200mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0)), ALLV);
    const pct = (a: number, b: number) => (a === 0 ? null : ((b - a) / a) * 100);
    const dps = pct((base.stats.dps as { total: number }).total, (swapped.stats.dps as { total: number }).total);
    const ehp = pct((base.stats.tank as { ehp: number }).ehp, (swapped.stats.tank as { ehp: number }).ehp);
    const first = final.changes[0]!;
    assert.equal(first.saved, 115); assert.equal(first.dps, dps); assert.equal(first.ehp, ehp);
    assert.equal(first.text, t('fm.ed.21.change', { from: '425mm AutoCannon II', to: '200mm AutoCannon II', resource: 'Powergrid', saved: formatNumber(115), unit: 'MW', d: signedPercent(dps), e: signedPercent(ehp) }));
    const removal = final.changes[2]!;
    assert.equal(removal.saved, 120); assert.equal(removal.dps, -100);
  });

  test('every evaluation runs through the idle queue at idle priority, at most 4 at once', async () => {
    const s = spy(); const queue = createIdleQueue();
    const v = await violationOf(s.base, pgFit, 'pg');
    await (await explainResource({ engine: s.engine, queue, skills: ALLV }, pgFit, v)).done;
    assert.ok(s.log.length > 0);
    assert.ok(s.log.every((l) => l.priority === 'idle'), JSON.stringify(s.log));
    assert.ok(s.peak() <= 4); assert.ok(queue.peak() <= 4);
  });

  test('at most 5 changes even when more candidates work', async () => {
    const fit = rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('200mm AutoCannon II', 'high', 2), mod('10MN Afterburner II', 'mid', 0));   // PG 15 + 55 = 70 / 45
    const light = ['Warp Scrambler II', 'Warp Disruptor II', 'Stasis Webifier II', 'Sensor Booster II', 'Cap Recharger II', 'Small Shield Extender II', 'Damage Control II', 'Gyrostabilizer II'];
    const s0 = spy();
    const rows = (): ItemRow[] => light.map((n) => ({ typeId: id(n), name: n, group: 'Propulsion Module', slot: 'mid', metaTier: 2, cpu: 1, pg: 1 }));
    const s = spy({ searchItems: async () => ({ items: rows() }) });
    const v = await violationOf(s0.base, fit, 'pg');
    const final = await (await explainResource({ engine: s.engine, queue: createIdleQueue(), skills: ALLV }, fit, v)).done;
    assert.equal(final.changes.length, 5);
    const keys = final.changes.map((c) => [c.dps ?? -Infinity, c.ehp ?? -Infinity]);
    assert.deepEqual(keys, [...keys].sort((a, b) => b[0]! - a[0]! || b[1]! - a[1]!), 'best first');
  });

  test('no single change helps: the none line names the resource', async () => {
    // Heavy Neutron Blaster II (PG 150) and Medium Armor Repairer II (PG 100) on a PG 45 hull: removing either leaves more than 45
    const fit = rifter(mod('Heavy Neutron Blaster II', 'high', 0), mod('Medium Armor Repairer II', 'low', 0));
    const s = spy(); const v = await violationOf(s.base, fit, 'pg');
    const final = await (await explainResource({ engine: s.engine, queue: createIdleQueue(), skills: ALLV }, fit, v)).done;
    assert.deepEqual(final.changes, []); assert.equal(final.none, true);
    assert.equal(final.noneText, 'No single change brings Powergrid within capacity.');
  });

  test('a CPU violation uses tf', async () => {
    const fit = rifter(mod('Heavy Missile Launcher II', 'high', 0), mod('Heavy Missile Launcher II', 'high', 1), mod('Heavy Missile Launcher II', 'high', 2), mod('Heavy Missile Launcher II', 'high', 3),
      mod('Sensor Booster II', 'mid', 0), mod('Sensor Booster II', 'mid', 1), mod('Sensor Booster II', 'mid', 2), mod('Damage Control II', 'low', 0), mod('Damage Control II', 'low', 1), mod('Damage Control II', 'low', 2));
    const s = spy(); const e = await s.base.validate(fit, ALLV);
    const v = e.violations.find((x) => x.code === 'cpu');
    if (!v) return assert.fail('fixture must violate cpu: adjust the fit if the fake table changed');
    const { initial } = await explainResource({ engine: s.engine, queue: createIdleQueue(), skills: ALLV }, fit, v);
    assert.equal(initial.resourceLabel, 'CPU'); assert.equal(initial.unit, 'tf'); assert.match(initial.overText, /^CPU is over by [\d,.]+ tf\.$/);
  });
});

describe('ED-21 Train lines (L6, T10.5)', () => {
  const find = (n: string): number => id(n);
  // 175 cpu on a Rifter: over at CPU Management I (168), clear at II (176): the engine's `train` names CPU Management II.
  const lifted = (): EngineFit => rifter(mod('Damage Control II', 'low', 0), mod('Gyrostabilizer II', 'low', 1), mod('Sensor Booster II', 'mid', 0), mod('Sensor Booster II', 'mid', 1), mod('Sensor Booster II', 'mid', 2));
  const pilot = (): SkillInput => ({ kind: 'levels', levels: [[find('CPU Management'), 1]] });
  async function run(skills: SkillInput, fit = lifted()) {
    const s = spy(); const queue = createIdleQueue();
    const v = (await s.base.validate(fit, skills)).violations.find((x) => x.code === 'cpu');
    assert.ok(v, 'fixture must be over on CPU');
    const { initial, done } = await explainResource({ engine: s.engine, queue, skills }, fit, v);
    return { s, initial, final: await done };
  }

  test('under a character: "Train {skill} to {level}: {resource} +{gain} {unit}." from validate with options.train', async () => {
    const { s, initial, final } = await run(pilot());
    assert.deepEqual(initial.train, [], 'nothing before the engine answered');
    assert.equal(final.train.length, 1);
    assert.match(final.train[0]!.text, /^Train CPU Management to II: CPU \+[\d.,]+ tf\.$/);
    assert.equal(final.train[0]!.skill, 'CPU Management'); assert.equal(final.train[0]!.level, 2);
    const call = s.log.find((c) => c.method === 'validate' && (c.options as { train?: boolean } | undefined)?.train === true);
    assert.ok(call, 'validate was asked with options.train'); assert.equal(call.priority, 'idle');
  });
  // 205 cpu on a 200 cpu hull: soft at All skills V, hard at All skills 0 and at CPU Management V; no skill level lifts it at V.
  const tight = (): EngineFit => rifter(mod('Damage Control II', 'low', 0), mod('Gyrostabilizer II', 'low', 1), mod('Gyrostabilizer II', 'low', 2), mod('Sensor Booster II', 'mid', 0), mod('Sensor Booster II', 'mid', 1),
    mod('Sensor Booster II', 'mid', 2), mod('Rocket Launcher II', 'high', 0));
  test('under All skills V or All skills 0 there are no Train lines and validate is not asked for them', async () => {
    for (const skills of [ALLV, { kind: 'allZero' } as SkillInput]) {
      const { s, final } = await run(skills, tight());
      assert.deepEqual(final.train, []);
      assert.ok(!s.log.some((c) => c.method === 'validate' && (c.options as { train?: boolean } | undefined)?.train === true));
    }
  });
  test('a fit that no skill level lifts has no Train line', async () => {
    const { final } = await run({ kind: 'levels', levels: [[find('CPU Management'), 5]] }, tight());
    assert.deepEqual(final.train, []);
  });
  test('a failed train call leaves the rest of the panel', async () => {
    const s = spy({ validate: (fit, skills, p, o) => (o?.train === true ? Promise.reject(new Error('boom')) : createFakeEngine().validate(fit, skills, p, o)) });
    const fit = lifted(); const v = (await s.base.validate(fit, pilot())).violations.find((x) => x.code === 'cpu')!;
    const { done } = await explainResource({ engine: s.engine, queue: createIdleQueue(), skills: pilot() }, fit, v);
    const final = await done;
    assert.deepEqual(final.train, []); assert.equal(final.checking, false); assert.ok(final.consumers.length > 0);
  });
});

describe('ED-22 module browser deltas', () => {
  const base = rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('1MN Afterburner II', 'mid', 0));
  async function rowsFor(...names: string[]): Promise<ItemRow[]> {
    const e = createFakeEngine(); const out: ItemRow[] = [];
    for (const n of names) out.push((await e.searchItems({ query: n, limit: 20 })).items.find((r) => r.name === n)!);
    return out;
  }
  const dpsOf = async (f: EngineFit) => ((await createFakeEngine().evaluate(f, ALLV)).stats.dps as { total: number }).total;
  const hpOf = async (f: EngineFit) => ((await createFakeEngine().evaluate(f, ALLV)).stats.tank as { ehp: number }).ehp;
  const pct = (a: number, b: number) => (a === 0 ? null : ((b - a) / a) * 100);

  test('rows come back computing ("…") and finish with the percent change of the fit with the candidate in the selected slot', async () => {
    const s = spy(); const table = createDeltaTable({ engine: s.engine, queue: createIdleQueue(), skills: ALLV, skillSource: 'allV' });
    const cands = await rowsFor('425mm AutoCannon II', 'Light Neutron Blaster II');
    const { rows, done } = table.request(base, { group: 'high', index: 1 }, cands);
    assert.deepEqual(rows.map((r) => [r.state, deltaText(r, 'dps'), deltaText(r, 'ehp')]), [['computing', '…', '…'], ['computing', '…', '…']]);
    assert.deepEqual(rows.map((r) => [r.name, r.cpu, r.pg]), cands.map((c) => [c.name, c.cpu, c.pg]));
    const fin = await done;
    const swap = (n: string) => rifter(mod('200mm AutoCannon II', 'high', 0), mod(n, 'high', 1), mod('1MN Afterburner II', 'mid', 0));
    for (const [i, n] of ['425mm AutoCannon II', 'Light Neutron Blaster II'].entries()) {
      assert.equal(fin[i]!.state, 'ready');
      assert.equal(fin[i]!.dDps, pct(await dpsOf(base), await dpsOf(swap(n))), n);
      assert.equal(fin[i]!.dEhp, pct(await hpOf(base), await hpOf(swap(n))), n);
      assert.equal(deltaText(fin[i]!, 'dps'), signedPercent(fin[i]!.dDps));
    }
  });

  test('without a selected slot, or for another group, the candidate goes into the first free slot of its group', async () => {
    const s = spy(); const table = createDeltaTable({ engine: s.engine, queue: createIdleQueue(), skills: ALLV, skillSource: 'allV' });
    const [shield] = await rowsFor('Medium Shield Extender II');
    const expected = rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('1MN Afterburner II', 'mid', 0), mod('Medium Shield Extender II', 'mid', 1));
    const want = pct(await hpOf(base), await hpOf(expected));
    assert.ok(want !== null && want > 0);
    const a = await table.request(base, null, [shield!]).done;
    assert.equal(a[0]!.dEhp, want);
    const b = await table.request(base, { group: 'high', index: 0 }, [shield!]).done;
    assert.equal(b[0]!.dEhp, want, 'the selected slot is in another group');
  });

  test('a group with no free slot gives state full and ED-16, shown as a dash', async () => {
    const full = rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('200mm AutoCannon II', 'high', 2), mod('200mm AutoCannon II', 'high', 3));
    const s = spy(); const table = createDeltaTable({ engine: s.engine, queue: createIdleQueue(), skills: ALLV, skillSource: 'allV' });
    const fin = await table.request(full, null, await rowsFor('425mm AutoCannon II')).done;
    assert.equal(fin[0]!.state, 'full'); assert.equal(fin[0]!.note, 'No free high slot.'); assert.equal(deltaText(fin[0]!, 'dps'), '–');
  });

  test('results are cached by the fit and the skill source: a second request calls the engine no more; another skill source does', async () => {
    const s = spy(); const queue = createIdleQueue(); const cache = createDeltaCache();
    const cands = await rowsFor('425mm AutoCannon II', 'Light Neutron Blaster II');
    const t1 = createDeltaTable({ engine: s.engine, queue, skills: ALLV, skillSource: 'allV', cache });
    await t1.request(base, { group: 'high', index: 1 }, cands).done;
    const n = s.evaluations(); assert.ok(n >= 2);
    await t1.request(base, { group: 'high', index: 1 }, cands).done;
    assert.equal(s.evaluations(), n, 'cache hit');
    const t2 = createDeltaTable({ engine: s.engine, queue, skills: ALLV, skillSource: 'char:1', cache });
    await t2.request(base, { group: 'high', index: 1 }, cands).done;
    assert.ok(s.evaluations() > n, 'another skill source is another key');
    const again = t1.request(base, { group: 'high', index: 1 }, cands);
    assert.ok(again.rows.every((r) => r.state === 'ready'), 'cached rows are ready at once');
  });

  test('evaluations go through the idle queue at idle priority, at most 4 in flight', async () => {
    const s = spy(); const queue = createIdleQueue();
    const table = createDeltaTable({ engine: s.engine, queue, skills: ALLV, skillSource: 'allV' });
    const cands = await rowsFor('425mm AutoCannon II', 'Light Neutron Blaster II', 'Heavy Neutron Blaster II', 'Dual Light Pulse Laser II', '720mm Howitzer Artillery II', '200mm AutoCannon I');
    await table.request(base, { group: 'high', index: 1 }, cands).done;
    assert.ok(s.log.every((l) => l.priority === 'idle'), JSON.stringify(s.log)); assert.ok(s.peak() <= 4);
  });

  test('engine stopped: every row is unavailable at once ("–") and the engine is not called', async () => {
    const s = spy({}, 'stopped'); const table = createDeltaTable({ engine: s.engine, queue: createIdleQueue(), skills: ALLV, skillSource: 'allV' });
    const { rows, done } = table.request(base, null, await rowsFor('425mm AutoCannon II'));
    assert.equal(rows[0]!.state, 'unavailable'); assert.equal(deltaText(rows[0]!, 'dps'), '–'); assert.equal(deltaText(rows[0]!, 'ehp'), '–');
    await done; assert.equal(s.log.length, 0);
  });

  test('sort: ΔDPS and ΔEHP descending, CPU and Name ascending, rows not ready last', () => {
    const r = (name: string, cpu: number, dDps: number | null, dEhp: number | null, state: DeltaRow['state'] = 'ready'): DeltaRow => ({ typeId: 1, name, cpu, pg: 0, state, dDps, dEhp, note: null });
    const rows = [r('B', 30, 5, 1), r('A', 20, 5, 9), r('C', 10, 12, -2), r('D', 5, null, null, 'computing'), r('E', 1, -4, 3)];
    assert.deepEqual(sortDeltas(rows, 'dps').map((x) => x.name), ['C', 'A', 'B', 'E', 'D']);
    assert.deepEqual(sortDeltas(rows, 'ehp').map((x) => x.name), ['A', 'E', 'B', 'C', 'D']);
    assert.deepEqual(sortDeltas(rows, 'cpu').map((x) => x.name), ['E', 'C', 'A', 'B', 'D']);
    assert.deepEqual(sortDeltas(rows, 'name').map((x) => x.name), ['A', 'B', 'C', 'D', 'E']);
    assert.deepEqual(rows.map((x) => x.name), ['B', 'A', 'C', 'D', 'E'], 'the input is not changed');
  });

  test('sort labels exist in strings', () => {
    assert.deepEqual([t('fm.ed.22.sort.dps'), t('fm.ed.22.sort.ehp'), t('fm.ed.22.sort.cpu'), t('fm.ed.22.sort.name')], ['Sort: ΔDPS', 'ΔEHP', 'CPU', 'Name']);
  });
});

describe('GP-I2 a superseded request never calls the engine', () => {
  const fit = rifter(mod('200mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0));
  const cands = (from: number): ItemRow[] => Array.from({ length: 60 }, (_, i) => ({ typeId: from + i, name: `m${from + i}`, group: 'g', slot: 'high' as const, metaTier: 2, cpu: 1, pg: 1 }));

  /** an engine whose evaluate calls wait until the test lets them go */
  function gated() {
    const base = createFakeEngine(); const waiting: Array<() => void> = []; let calls = 0;
    const canned = base.evaluate(fit, ALLV);
    const engine: EngineClient = { ...base, state: () => 'ready', evaluate: () => { calls++; return new Promise((res) => { waiting.push(() => res(canned)); }); } };
    return { engine, calls: () => calls, release: () => { const w = waiting.splice(0); w.forEach((f) => f()); return w.length; } };
  }

  test('with the first request cancelled, the second settles at once and the cancelled tasks do not reach the engine', async () => {
    const g = gated(); const table = createDeltaTable({ engine: g.engine, queue: createIdleQueue(), skills: ALLV, skillSource: 'allV' });
    const a = new AbortController();
    const first = table.request(fit, { group: 'high', index: 0 }, cands(1000), a.signal);
    await tick(); g.release(); await tick();            // the base answers, the first 4 candidates are in the engine
    assert.equal(g.calls(), 5);
    a.abort();
    const second = table.request(fit, { group: 'high', index: 0 }, cands(2000));
    let settled = false; void second.done.then(() => { settled = true; });
    for (let i = 0; i < 80 && !settled; i++) { g.release(); await tick(); }
    assert.ok(settled, 'the second request settles');
    assert.equal(g.calls(), 5 + 60, 'only the 4 already running and the 60 of the second request reached the engine');
    assert.deepEqual((await second.done).map((r) => r.state), Array(60).fill('ready'));
    assert.deepEqual((await first.done).slice(5).map((r) => r.state), Array(55).fill('unavailable'));
  });

  test('explainResource with an aborted signal rejects and calls the engine no more', async () => {
    const s = spy(); const a = new AbortController();
    const pgFit = rifter(mod('425mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0));
    const v = (await s.base.validate(pgFit, ALLV)).violations.find((x) => x.code === 'pg')!;
    a.abort();   // superseded while the item names were still loading
    const { done } = await explainResource({ engine: s.engine, queue: createIdleQueue(), skills: ALLV, signal: a.signal }, pgFit, v);
    await assert.rejects(done, /superseded/);
    assert.equal(s.evaluations(), 0);
  });
});
