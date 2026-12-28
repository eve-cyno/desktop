// Editor document model and violation lines. Was red until src/logic/editor.ts and src/logic/violations.ts existed.
// Red because: both modules do not exist (import fails with ERR_MODULE_NOT_FOUND).
//
// ASSUMED API
// src/logic/violations.ts
//   violationLines(violations: Violation[], ctx: { fit: EngineFit; name(typeId: number): string | undefined; group?(typeId: number): string | undefined }): ViolationLine[]
//   ViolationLine = { code: Violation['code']; severity: 'hard' | 'soft'; text: string; resource: 'cpu' | 'pg' | 'calibration' | null }      resource: the lines that get a "Why" link
//       Texts are the fm.vi.* ids with numbers through formatNumber. over = used - capacity. {slot} is the group capitalised ("High", "Mid", "Low", "Rig", "Subsystem", "Service").
//       groupLimit: {max} = use.capacity, {group} = ctx.group(subject.typeId) else the item name. alpha, notFittable: {item} = name. unknownItem: {name} = name or "#<typeId>".
//       charge: {module} = name of subject.typeId, {charge} = name of the charge on the module at subject.group/index in ctx.fit. A soft violation gets fm.vi.soft appended.
//       Order of the input is kept. The codes hullRestriction, rigSize and skill give no line under All V.
// src/logic/editor.ts
//   createEditor(deps: { engine: EngineClient; clock: { setTimeout(fn: () => void, ms: number): number; clearTimeout(h: number | undefined): void; now(): number };
//                        newId(): string; loadBody(id: string): Promise<FitBody | Draft | null>;
//                        persist(e: { row: LibraryRow; body: FitBody | Draft; origin?: Origin }): Promise<void> | void }): Editor
//   Skills are always All skills V. The coalescing window is 50 ms on deps.clock. Numbers come from engine.evaluate(fit, {kind:'allV'}, undefined, 'now') only.
//   Editor:
//     state(): 'empty' | 'opening' | 'open' | 'notEft';  message(): string | null (the empty text when empty, the not-EFT text when notEft, else null)
//     openRow(row: LibraryRow): Promise<void>        state 'opening' at once, then 'open' (body from loadBody); modules without an index are given indexes 0.. per group (compacted)
//     openText(text: string): Promise<void>          engine.parse; no fit -> 'notEft'; else 'open' as an unsaved local fit
//     newFit(hullTypeId: number, name: string): void   an empty fit, opened as a new Draft (reason 'new')
//     doc(): { rowId: string; name: string; fit: EngineFit; readOnly: boolean; source: 'esi' | 'corporation' | 'alliance' | 'community' | 'local' | 'draft';
//              draftId: string | null; unresolved: Array<{ line: string }>; comments: string[] } | null        (fit is a copy; the caller's body is never mutated)
//     banner(): string | null                        the read-only note for a read-only source not yet edited; the draft note for a draft (also right after the first edit); else null
//     unresolvedNotice(): string | null              the unresolved notice with the count, null when none
//     engineNotice(): string | null                  absent, starting, stopped, else null;  retryEngine(): Promise<void> calls engine.info()
//     slots(): Array<{ group: SlotGroup; index: number; typeId: number; name: string; state: ModuleState; chargeTypeId?: number; mutated: boolean; note: string | null; badge: Badge | null }>
//         note: the mutated note for a mutated module; badge: the Mutated badge
//     numbers(): { state: 'none' | 'computing' | 'shown' | 'unavailable'; seq: number; dimmed: boolean; evaluation: Evaluation | null; valid: boolean | null;
//                  header: string | null; violations: ViolationLine[]; tags: string[] }
//         computing keeps the old evaluation with dimmed true (never mixed); header "Does not fit" when invalid; tags "Estimated" / "Not modelled" from evaluation.flags.
//         seq: sequence number of the request whose result is shown.
//     stats(): { requested: number; dropped: number }       evaluations requested, stale results dropped
//     Edit operations, all async, all return EditResult = { ok: true } | { ok: false; message: string }, none of them touches the engine except itemInfo reads:
//       addModule(typeId: number, at?: { group: SlotGroup; index: number }): group from itemInfo.slot, index = first free one; "No free {slot} slot." when the group is full (capacity from the latest evaluation)
//       removeModule(group, index), moveModule(group, from, to) (swaps when `to` is taken; `to` must be below the group capacity), nudge(group, index, 'up' | 'down') (Ctrl+Up / Ctrl+Down; no-op at the ends)
//       chargeChoices(group, index): Promise<{ ok: true; charges: ItemInfo[] } | { ok: false; message: string }>   the no-charges message when itemInfo.chargeTypeIds is empty
//       setCharge(group, index, chargeTypeId: number | null)      refuses an id outside itemInfo.chargeTypeIds
//       setState(group, index, state)                              'overheat' on a module whose itemInfo.canOverheat is false -> the cannot-overheat message
//       setGroupOverheat(group, on)                                every module of the group that can overheat; the others unchanged
//       setDrone(typeId, patch: { quantity?: number; active?: number })   new drone: quantity from the patch, active = quantity unless given; active is clamped to quantity; quantity <= 0 removes
//       setCargo(typeId, quantity)                                 quantity <= 0 removes
//     The first edit of a read-only source (ESI, corporation, alliance, community) creates a Local draft (id from deps.newId): row kind 'draft', root 'local', ownerKey 'local',
//       name kept, provenance { source: 'local', ref: { kind: 'local', id } } plus the author, license and attribution of a community source; body Draft with reason 'edit', baseChanged false,
//       derivedFrom { ref, baseHash: source row hash } for every source except ESI, where derivedFrom is null and persist gets `origin` { id: draft id, characterId, fittingId, baseHash }.
//       Editing a Draft or a plain Local fit changes it in place (same id, no origin). persist() is called when the coalesced evaluation is requested (once per flush) with the
//       row's hash = engine.hash of the current fit and designKey = engine.hash(...).designKey, also when the engine is stopped.
//     engine.onState: 'stopped' -> numbers 'unavailable' and no evaluation; back to 'ready' -> evaluates again; 'starting' and 'absent' -> no evaluation.
//     At most one evaluation in flight per document; edits arriving meanwhile are evaluated when it returns, and the result of the older request is dropped.
//     settled(): Promise<void> resolves when nothing is scheduled or in flight;  dispose(): unsubscribes and clears the timer
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeEngine } from '../src/engine/fake.js';
import { typeByName } from '../src/engine/faketypes.js';
import type { EngineClient, EngineFit, EngineState, Evaluation, ModuleState, SkillInput, SlotGroup, Violation } from '../src/engine/types.js';
import type { Draft, FitBody, LibraryRow, Origin } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { createEditor, PENDING_HASH_VERSION } from '../src/logic/editor.js';
import { trainingList } from '../src/logic/trainlist.js';
import { missingSkillView, violationLines } from '../src/logic/violations.js';
import { body, row } from './storefixtures.js';
import { manualClock, type ManualClock } from './clock.js';

const id = (n: string): number => typeByName(n)!.typeId;
const mod = (name: string, group: SlotGroup, index: number, state: ModuleState = 'online', extra: { chargeTypeId?: number; mutated?: boolean } = {}) =>
  ({ group, index, typeId: id(name), state, ...extra });
const rifter = (...mods: ReturnType<typeof mod>[]): EngineFit => ({ hullTypeId: id('Rifter'), modules: mods, drones: [], cargo: [], implants: [] });
const baseFit = (): EngineFit => rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('1MN Afterburner II', 'mid', 0));

// ------------------------------------------------------------------------------------------------ violation lines (18.4)

describe('violation lines (18.4)', () => {
  const names = new Map<number, string>([[id('Damage Control II'), 'Damage Control II'], [id('200mm AutoCannon II'), '200mm AutoCannon II'], [id('Hail S'), 'Hail S'], [id('Heavy Neutron Blaster II'), 'Heavy Neutron Blaster II']]);
  const ctx = (fit: EngineFit = baseFit()) => ({ fit, name: (n: number) => names.get(n), group: (n: number) => (n === id('Damage Control II') ? 'Damage Control' : undefined) });
  const v = (code: Violation['code'], o: Partial<Violation> = {}): Violation => ({ code, severity: 'hard', ...o });
  const text = (x: Violation, fit?: EngineFit) => violationLines([x], ctx(fit))[0]!.text;

  test('subsystemMissing and subsystemDuplicate give a line each (engine codes of plugin-api 1.14)', () => {
    // The engine names no slot: with no subsystem fitted every kind is missing (one line each, in the game order); a duplicate whose kind is not known keeps the generic line.
    assert.deepEqual(violationLines([v('subsystemMissing')], ctx()).map((l) => l.text), ['Core subsystem missing', 'Defensive subsystem missing', 'Offensive subsystem missing', 'Propulsion subsystem missing']);
    assert.equal(text(v('subsystemDuplicate', { subject: { typeId: id('Damage Control II') } })), 'Only one subsystem of each kind may be fitted: Damage Control II');
  });
  test('resource lines carry used, capacity and the excess', () => {
    assert.equal(text(v('cpu', { use: { used: 412.5, capacity: 400 } })), 'CPU 412.5 / 400 tf: over by 12.5');
    assert.equal(text(v('pg', { use: { used: 1250, capacity: 45 } })), 'Powergrid 1,250 / 45 MW: over by 1,205');
    assert.equal(text(v('calibration', { use: { used: 450, capacity: 400 } })), 'Calibration 450 / 400: over by 50');
    assert.equal(text(v('turrets', { use: { used: 4, capacity: 3 } })), 'Turret hardpoints 4 / 3');
    assert.equal(text(v('launchers', { use: { used: 3, capacity: 2 } })), 'Launcher hardpoints 3 / 2');
    assert.equal(text(v('slots', { subject: { typeId: 1, group: 'high', index: 4 }, use: { used: 5, capacity: 4 } })), 'High slots 5 / 4');
    assert.equal(text(v('droneBandwidth', { use: { used: 25, capacity: 5 } })), 'Drone bandwidth 25 / 5 Mbit/s');
    assert.equal(text(v('droneBay', { use: { used: 50, capacity: 0 } })), 'Drone bay 50 / 0 m³');
  });

  test('item lines name the item', () => {
    const dc = id('Damage Control II');
    assert.equal(text(v('groupLimit', { subject: { typeId: dc }, use: { used: 2, capacity: 1 } })), 'Only 1 Damage Control may be fitted');
    assert.equal(text(v('alpha', { subject: { typeId: dc } })), 'Not usable on an Alpha clone: Damage Control II');
    assert.equal(text(v('notFittable', { subject: { typeId: dc } })), 'Cannot be fitted: Damage Control II');
    assert.equal(text(v('unknownItem', { subject: { typeId: 999999 } })), 'Unknown item: #999999');
    assert.equal(text(v('unknownItem', { subject: { typeId: dc } })), 'Unknown item: Damage Control II');
  });

  test('a charge line names the charge on the module at that slot', () => {
    const fit = rifter(mod('200mm AutoCannon II', 'high', 0, 'online', { chargeTypeId: id('Hail S') }));
    assert.equal(text(v('charge', { subject: { typeId: id('200mm AutoCannon II'), group: 'high', index: 0 } }), fit), 'Hail S does not fit 200mm AutoCannon II');
  });

  test('a soft violation (within 5 %) gets the suffix; hard does not', () => {
    const soft = violationLines([v('cpu', { severity: 'soft', use: { used: 205, capacity: 200 } })], ctx())[0]!;
    assert.equal(soft.text, `CPU 205 / 200 tf: over by 5${t('fm.vi.soft')}`); assert.equal(soft.severity, 'soft');
    assert.ok(soft.text.endsWith(' (within 5 %: a fitting implant may cover it; implants are not modelled)'));
    assert.ok(!violationLines([v('cpu', { use: { used: 300, capacity: 200 } })], ctx())[0]!.text.includes('within 5 %'));
  });

  test('resource lines get a Why link; order is kept; a violation without its subject or skill gives no line', () => {
    const lines = violationLines([v('pg', { use: { used: 2, capacity: 1 } }), v('turrets', { use: { used: 4, capacity: 3 } }), v('hullRestriction'), v('skill'), v('cpu', { use: { used: 2, capacity: 1 } })], ctx());
    assert.deepEqual(lines.map((l) => [l.code, l.resource]), [['pg', 'pg'], ['turrets', null], ['cpu', 'cpu']]);
  });

  // The skill and hull lines. hullRestriction and rigSize name the item; skill names the skill, the level it needs and the level the pilot has.
  test('hullRestriction: "{item} cannot be fitted to a {hull}" (18.4)', () => {
    const gila = id('Rifter');
    const fit = { ...baseFit(), hullTypeId: gila };
    const nm = new Map(names); nm.set(gila, 'Gila'); nm.set(id('Heavy Neutron Blaster II'), 'Covert Ops Cloaking Device II');
    const l = violationLines([v('hullRestriction', { subject: { typeId: id('Heavy Neutron Blaster II') } })], { fit, name: (n) => nm.get(n) })[0]!;
    assert.equal(l.text, 'Covert Ops Cloaking Device II cannot be fitted to a Gila');
    assert.equal(l.code, 'hullRestriction'); assert.equal(l.resource, null);
  });
  test('rigSize: "Rig size does not match the hull: {item}" (18.4)', () => {
    assert.equal(text(v('rigSize', { subject: { typeId: id('Damage Control II') } })), 'Rig size does not match the hull: Damage Control II');
  });
  test('skill: "Missing skill: {skill} {level} (has {has})" with roman numerals and 0 (18.4)', () => {
    const dr = id('Damage Control II');
    assert.equal(text(v('skill', { skill: { typeId: dr, needs: 5, has: 4 } })), 'Missing skill: Damage Control II V (has IV)');
    assert.equal(text(v('skill', { skill: { typeId: dr, needs: 3, has: 0 } })), 'Missing skill: Damage Control II III (has 0)');
    assert.equal(text(v('skill', { skill: { typeId: 999999, needs: 1, has: 0 } })), 'Missing skill: #999999 I (has 0)');
    assert.equal(violationLines([v('skill', { skill: { typeId: dr, needs: 5, has: 4 } })], ctx())[0]!.skillTypeId, dr);
  });
  test('the soft suffix stays on an L6 line only if the engine sends it soft', () => {
    const dr = id('Damage Control II');
    assert.ok(!text(v('skill', { skill: { typeId: dr, needs: 5, has: 4 } })).includes('within 5 %'));
    assert.ok(violationLines([v('rigSize', { severity: 'soft', subject: { typeId: dr } })], ctx())[0]!.text.endsWith(t('fm.vi.soft')));
  });

  // at most 8 Missing skill lines, the hull's skills first, then "{k} more skills missing." with Show all.
  test('missingSkillView: 8 lines, hull skills first, the rest as a count; Show all lists them all', () => {
    const lines = Array.from({ length: 12 }, (_, i) => violationLines([v('skill', { skill: { typeId: 1000 + i, needs: 3, has: 0 } })], ctx())[0]!);
    const cpu = violationLines([v('cpu', { use: { used: 2, capacity: 1 } })], ctx())[0]!;
    const mixed = [cpu, ...lines];
    const cut = missingSkillView(mixed, { hullSkills: new Set([1011, 1010]), expanded: false });
    assert.equal(cut.lines.length, 9);                                   // the CPU line and 8 skill lines
    assert.equal(cut.lines[0], cpu);
    assert.deepEqual(cut.lines.slice(1, 3).map((l) => l.skillTypeId), [1010, 1011]);   // the hull's skills first, otherwise the order kept
    assert.deepEqual(cut.lines.slice(3).map((l) => l.skillTypeId), [1000, 1001, 1002, 1003, 1004, 1005]);
    assert.equal(cut.more, 4); assert.equal(cut.moreText, '4 more skills missing.');
    const all = missingSkillView(mixed, { hullSkills: new Set([1011, 1010]), expanded: true });
    assert.equal(all.lines.length, 13); assert.equal(all.more, 0); assert.equal(all.moreText, null);
    assert.equal(missingSkillView(mixed.slice(0, 9), { hullSkills: new Set(), expanded: false }).more, 0);     // exactly 8: no remainder
    assert.equal(missingSkillView([cpu, ...lines.slice(0, 9)], { hullSkills: new Set(), expanded: false }).moreText, '1 more skill missing.');
  });

  test('B: the same skill needed by several items is one Missing skill line at its highest level; the count counts skills', () => {
    const mk = (typeId: number, needs: number) => violationLines([v('skill', { skill: { typeId, needs, has: 0 } })], ctx())[0]!;
    const pg5 = mk(2000, 5), pg2 = mk(2000, 2), other = mk(2001, 3), pg3 = mk(2000, 3);
    const view = missingSkillView([pg2, other, pg5, pg3], { hullSkills: new Set(), expanded: false });
    assert.deepEqual(view.lines.map((l) => [l.skillTypeId, l.skillNeeds]), [[2000, 5], [2001, 3]]);
    assert.equal(view.more, 0);
    const many = Array.from({ length: 20 }, (_, i) => mk(3000 + (i % 10), 1 + (i % 5)));       // 10 skills, each twice
    const cut = missingSkillView(many, { hullSkills: new Set(), expanded: false });
    assert.equal(cut.lines.length, 8); assert.equal(cut.more, 2); assert.equal(cut.moreText, '2 more skills missing.');
  });

  test('the fake engine\'s own violations turn into lines', async () => {
    const e = createFakeEngine();
    const fit = rifter(mod('425mm AutoCannon II', 'high', 0), mod('1MN Afterburner II', 'mid', 0));
    const lines = violationLines((await e.validate(fit, { kind: 'allV' })).violations, { fit, name: () => undefined });
    assert.equal(lines.length, 1); assert.equal(lines[0]!.text, 'Powergrid 125 / 45 MW: over by 80');
  });
});

// ------------------------------------------------------------------------------------------------ the editor

function rig(state: EngineState = 'ready') {
  const clock = manualClock();
  const base = createFakeEngine();
  let st = state; const listeners = new Set<(s: EngineState) => void>();
  const calls: Array<{ fit: EngineFit; priority: unknown }> = [];
  const identityCalls: string[] = [];                      // every hash call, in order (one call per save)
  const pending: Array<() => void> = [];
  let pilot: SkillInput = { kind: 'allV' };
  const requiredCalls: number[][] = [];
  let gated = false; let unmodelled = false; let infos = 0; let hashDown = false; let hashCode = 'unavailable'; let persistFails = 0; let holdNextInfo: Promise<void> | null = null;
  const engine: EngineClient = {
    ...base,
    state: () => st,
    onState: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    info: async () => { infos++; return base.info(); },
    requiredSkills: (ids, p) => { requiredCalls.push(ids); return base.requiredSkills(ids, p); },
    itemInfo: async (ids) => { const h = holdNextInfo; holdNextInfo = null; if (h) await h; return base.itemInfo(ids); },
    hash: (fit) => { identityCalls.push('hash'); return hashDown ? Promise.reject(Object.assign(new Error('stopped'), { code: hashCode })) : base.hash(fit); },
    evaluate: (fit, skills, options, p) => {
      calls.push({ fit: structuredClone(fit), priority: p });
      assert.deepEqual(skills, pilot, 'the editor evaluates for the pilot the rig names (All skills V unless a test sets another)');
      const run = async (): Promise<Evaluation> => { const e = await base.evaluate(fit, skills, options, p); if (unmodelled) e.flags.unmodelled.push({ what: 'Implants and boosters', affects: ['dps'] }); return e; };
      if (!gated) return run();
      return new Promise<Evaluation>((res) => { pending.push(() => res(run() as never)); });
    },
  };
  const persisted: Array<{ row: LibraryRow; body: FitBody | Draft; origin?: Origin }> = [];
  const bodies = new Map<string, FitBody | Draft>();
  let n = 0;
  const editor = createEditor({
    engine, clock, newId: () => `draft-${++n}`, loadBody: async (i) => bodies.get(i) ?? null, skills: () => pilot,
    persist: (e) => { if (persistFails > 0) { persistFails--; throw new Error('quota'); } persisted.push(e); },
  });
  const open = async (r: LibraryRow, b: FitBody | Draft) => { bodies.set(r.id, b); await editor.openRow(r); await clock.flush(); };
  return {
    editor, clock, base, calls, identityCalls, persisted, open, bodies,
    pilot: (s: SkillInput) => { pilot = s; }, requiredCalls,
    gate: (on: boolean) => { gated = on; }, unmodelled: (on: boolean) => { unmodelled = on; }, hashDown: (on: boolean, code = 'unavailable') => { hashDown = on; hashCode = code; }, failPersist: (n: number) => { persistFails = n; }, holdNextInfo: (p: Promise<void>) => { holdNextInfo = p; },
    release: async () => { const fns = pending.splice(0); fns.forEach((f) => f()); await clock.flush(); },
    releaseOne: async () => { pending.shift()?.(); await clock.flush(); },
    pending: () => pending.length, infos: () => infos,
    setState: (s: EngineState) => { st = s; listeners.forEach((f) => f(s)); },
  };
}
type Rig = ReturnType<typeof rig>;

const esiRow = () => row({ id: 'esi-1-7', root: 'characters', ownerKey: 'char:1', name: 'In-game fit', hullTypeId: id('Rifter'), hash: 'h-esi', provenance: { source: 'esi', ref: { kind: 'esi', characterId: 1, fittingId: 7 } } });
const comRow = () => row({ id: 'com-1', root: 'community', ownerKey: 'src:Hub', name: 'Community fit', hullTypeId: id('Rifter'), hash: 'h-com',
  provenance: { source: 'dataapi', ref: { kind: 'dataapi', fitId: 'f1' }, author: 'Zed', sourceName: 'Hub', license: 'CC-BY-SA-4.0', attribution: [{ name: 'Hub', url: 'https://example.invalid/f1', license: 'CC-BY-SA-4.0' }] } });
const corpRow = () => row({ id: 'col-1', root: 'corporation', ownerKey: 'coll:c1', name: 'Doctrine fit', hullTypeId: id('Rifter'), hash: 'h-col', provenance: { source: 'file', ref: { kind: 'file', collectionId: 'c1', block: 2 } } });
const locRow = () => row({ id: 'loc-1', name: 'My fit', hullTypeId: id('Rifter'), hash: 'h-loc', provenance: { source: 'local', ref: { kind: 'local', id: 'loc-1' } } });
const drRow = () => row({ id: 'dr-1', name: 'My draft', kind: 'draft', hullTypeId: id('Rifter'), hash: 'h-dr', provenance: { source: 'local', ref: { kind: 'local', id: 'dr-1' } } });
const bodyOf = (r: LibraryRow, f: EngineFit = baseFit()) => body(r.id, r.name, f);
const draftBody = (r: LibraryRow): Draft => ({ ...bodyOf(r), derivedFrom: { ref: { kind: 'dataapi', fitId: 'f9' }, baseHash: 'h-base' }, reason: 'edit', baseChanged: false });
const dc = id('Damage Control II');

describe('document state machine (5.2)', () => {
  test('starts empty (ED-1); openRow goes opening -> open; newFit opens a draft', async () => {
    const r = rig();
    assert.equal(r.editor.state(), 'empty'); assert.equal(r.editor.message(), 'Open a fit from the library to start.'); assert.equal(r.editor.doc(), null);
    const row1 = locRow(); r.bodies.set(row1.id, bodyOf(row1));
    const p = r.editor.openRow(row1);
    assert.equal(r.editor.state(), 'opening');
    await p;
    await r.clock.flush();
    assert.equal(r.editor.state(), 'open'); assert.equal(r.editor.doc()!.name, 'My fit');
    r.editor.newFit(id('Rifter'), 'Brand new');
    assert.equal(r.editor.state(), 'open'); assert.equal(r.editor.doc()!.source, 'draft'); assert.equal(r.editor.doc()!.fit.modules.length, 0);
    assert.equal(r.editor.banner(), t('fm.ed.12'));
  });

  test('readOnly follows the source: ESI, corporation, alliance and community are read only; Local and drafts are not', async () => {
    const cases: Array<[() => LibraryRow, boolean, string]> = [[esiRow, true, 'esi'], [corpRow, true, 'corporation'], [comRow, true, 'community'], [locRow, false, 'local'], [drRow, false, 'draft']];
    for (const [mk, ro, source] of cases) {
      const r = rig(); const rw = mk(); await r.open(rw, rw.kind === 'draft' ? draftBody(rw) : bodyOf(rw));
      assert.equal(r.editor.state(), 'open'); assert.equal(r.editor.doc()!.readOnly, ro, source); assert.equal(r.editor.doc()!.source, source);
      assert.equal(r.editor.banner(), ro ? t('fm.ed.13') : source === 'draft' ? t('fm.ed.12') : null, source);
    }
  });

  test('openText: a fit opens, unresolved lines are kept with the ED-6 notice, a non-EFT text is notEft (ED-7)', async () => {
    const r = rig();
    await r.editor.openText('[Rifter, Pasted]\n200mm AutoCannon II\nNot A Real Item\n1MN Afterburner II\n');
    assert.equal(r.editor.state(), 'open'); assert.equal(r.editor.doc()!.name, 'Pasted');
    assert.equal(r.editor.doc()!.unresolved.length, 1); assert.equal(r.editor.doc()!.unresolved[0]!.line, 'Not A Real Item');
    assert.equal(r.editor.unresolvedNotice(), '1 line could not be read. It is kept below and not used for stats.');
    await r.editor.openText('hello there, this is not a fit');
    assert.equal(r.editor.state(), 'notEft'); assert.equal(r.editor.message(), 'This text is not an EFT fit. A fit starts with a line like [Gila, My fit].');
    assert.equal(r.editor.unresolvedNotice(), null);
  });

  test('modules without an index are compacted into 0.. per group on open', async () => {
    const r = rig();
    await r.editor.openText('[Rifter, Compact]\n200mm AutoCannon II\n200mm AutoCannon II\n1MN Afterburner II\n'); await r.clock.flush();
    assert.deepEqual(r.editor.slots().map((s) => [s.group, s.index]), [['high', 0], ['high', 1], ['mid', 0]]);
  });

  test('FM-C1: a save asks the engine for the hash and the design key in one call', async () => {
    const r = rig(); const rw = locRow(); await r.open(rw, bodyOf(rw));
    r.identityCalls.length = 0;
    await r.editor.addModule(dc); await r.clock.advance(60);
    assert.equal(r.persisted.length, 1);
    assert.deepEqual(r.identityCalls, ['hash']);
    assert.equal(r.persisted[0]!.row.designKey, (await r.base.hash(r.persisted[0]!.body.fit)).designKey);
  });

  test('opening a row evaluates it once at now priority; the original body is never mutated', async () => {
    const r = rig(); const rw = locRow(); const b = bodyOf(rw); const before = structuredClone(b);
    await r.open(rw, b);
    assert.equal(r.calls.length, 1); assert.equal(r.calls[0]!.priority, 'now');
    await r.editor.addModule(dc); await r.clock.advance(60);
    assert.deepEqual(b, before);
  });
});

describe('first edit makes a Local draft (ED-12, 9.1, 9.4)', () => {
  test('an in-game fit: draft row, derivedFrom null, the link goes to an origin; the banner turns to ED-12 at once', async () => {
    const r = rig(); const src = esiRow(); await r.open(src, bodyOf(src));
    assert.equal(r.editor.banner(), t('fm.ed.13'));
    assert.deepEqual(await r.editor.addModule(dc), { ok: true });
    assert.equal(r.editor.banner(), 'Draft · saved on its own in Local'); assert.equal(r.editor.doc()!.draftId, 'draft-1'); assert.equal(r.editor.doc()!.readOnly, false);
    await r.clock.advance(60);
    assert.equal(r.persisted.length, 1);
    const p = r.persisted[0]!;
    assert.equal(p.row.id, 'draft-1'); assert.equal(p.row.kind, 'draft'); assert.equal(p.row.root, 'local'); assert.equal(p.row.ownerKey, 'local'); assert.equal(p.row.name, 'In-game fit');
    assert.deepEqual(p.row.provenance.ref, { kind: 'local', id: 'draft-1' }); assert.equal(p.row.provenance.source, 'local');
    const d = p.body as Draft;
    assert.equal(d.derivedFrom, null); assert.equal(d.reason, 'edit'); assert.equal(d.baseChanged, false);
    assert.deepEqual(p.origin, { id: 'draft-1', characterId: 1, fittingId: 7, baseHash: 'h-esi' } satisfies Origin);
    assert.equal(d.fit.modules.length, 4);
    assert.equal(p.row.hash, (await r.base.hash(d.fit)).hash); assert.equal(p.row.designKey, (await r.base.hash(d.fit)).designKey);
    assert.equal(p.row.hullClass, 'Frigate'); assert.equal(p.row.hullName, 'Rifter');
  });

  test('community and corporation sources: derivedFrom carries the source ref and its hash, no origin; community attribution is kept', async () => {
    const r = rig(); const src = comRow(); await r.open(src, bodyOf(src));
    await r.editor.addModule(dc); await r.clock.advance(60);
    const p = r.persisted[0]!; const d = p.body as Draft;
    assert.deepEqual(d.derivedFrom, { ref: { kind: 'dataapi', fitId: 'f1' }, baseHash: 'h-com' }); assert.equal(p.origin, undefined);
    assert.equal(p.row.provenance.author, 'Zed'); assert.equal(p.row.provenance.license, 'CC-BY-SA-4.0'); assert.deepEqual(p.row.provenance.attribution, src.provenance.attribution);
    const r2 = rig(); const c = corpRow(); await r2.open(c, bodyOf(c));
    await r2.editor.addModule(dc); await r2.clock.advance(60);
    assert.deepEqual((r2.persisted[0]!.body as Draft).derivedFrom, { ref: { kind: 'file', collectionId: 'c1', block: 2 }, baseHash: 'h-col' });
  });

  test('a Draft and a plain Local fit change in place: same id, no origin, derivedFrom unchanged', async () => {
    const r = rig(); const d = drRow(); await r.open(d, draftBody(d));
    await r.editor.addModule(dc); await r.clock.advance(60);
    assert.equal(r.persisted[0]!.row.id, 'dr-1'); assert.equal(r.persisted[0]!.origin, undefined);
    assert.deepEqual((r.persisted[0]!.body as Draft).derivedFrom, { ref: { kind: 'dataapi', fitId: 'f9' }, baseHash: 'h-base' });
    const r2 = rig(); const l = locRow(); await r2.open(l, bodyOf(l));
    await r2.editor.addModule(dc); await r2.clock.advance(60);
    assert.equal(r2.persisted[0]!.row.id, 'loc-1'); assert.equal(r2.persisted[0]!.row.kind, 'fit'); assert.equal(r2.editor.doc()!.draftId, null);
  });

  test('a later edit saves the same draft again with its new hash', async () => {
    const r = rig(); const src = esiRow(); await r.open(src, bodyOf(src));
    await r.editor.addModule(dc); await r.clock.advance(60);
    await r.editor.removeModule('high', 0); await r.clock.advance(60);
    assert.equal(r.persisted.length, 2); assert.equal(r.persisted[1]!.row.id, 'draft-1'); assert.notEqual(r.persisted[1]!.row.hash, r.persisted[0]!.row.hash);
    assert.equal((r.persisted[1]!.body as Draft).derivedFrom, null);
  });

  test('a refused edit (ED-16) makes no draft', async () => {
    const r = rig(); const src = esiRow(); const full = rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('200mm AutoCannon II', 'high', 2), mod('200mm AutoCannon II', 'high', 3));
    await r.open(src, bodyOf(src, full));
    assert.equal((await r.editor.addModule(id('425mm AutoCannon II'))).ok, false);
    assert.equal(r.editor.doc()!.draftId, null); assert.equal(r.editor.banner(), t('fm.ed.13'));
    await r.clock.advance(60); assert.equal(r.persisted.length, 0);
  });

  test('saving still happens when the engine is stopped', async () => {
    const r = rig('stopped'); const src = esiRow(); await r.open(src, bodyOf(src));
    await r.editor.addModule(dc); await r.clock.advance(60);
    assert.equal(r.persisted.length, 1); assert.equal(r.calls.length, 0);
  });
});

describe('module edits (19, 18.3)', () => {
  async function opened(fit: EngineFit = baseFit()) { const r = rig(); const l = locRow(); await r.open(l, bodyOf(l, fit)); await r.clock.advance(60); return r; }
  const where = (r: Rig) => r.editor.slots().map((s) => `${s.group}${s.index}:${s.name}`);

  test('add puts the module in the first free slot of its group; remove frees it', async () => {
    const r = await opened();
    assert.deepEqual(await r.editor.addModule(dc), { ok: true });
    assert.ok(where(r).includes('low0:Damage Control II'));
    assert.deepEqual(await r.editor.addModule(id('200mm AutoCannon I')), { ok: true });
    assert.ok(where(r).includes('high2:200mm AutoCannon I'));
    await r.editor.removeModule('high', 0);
    assert.ok(!where(r).includes('high0:200mm AutoCannon II'));
    await r.editor.addModule(id('200mm AutoCannon I'));
    assert.ok(where(r).includes('high0:200mm AutoCannon I'), 'the freed slot is the first free one');
  });

  test('add at a given slot', async () => {
    const r = await opened();
    await r.editor.addModule(dc, { group: 'low', index: 2 });
    assert.ok(where(r).includes('low2:Damage Control II'));
  });

  test('ED-16: a full group refuses with "No free {slot} slot."', async () => {
    const r = await opened(rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('200mm AutoCannon II', 'high', 2), mod('200mm AutoCannon II', 'high', 3)));
    assert.deepEqual(await r.editor.addModule(id('200mm AutoCannon I')), { ok: false, message: 'No free high slot.' });
    assert.equal(r.editor.slots().length, 4);
  });

  test('move swaps with a taken slot, moves into a free one, refuses past the capacity', async () => {
    const r = await opened();
    await r.editor.moveModule('high', 0, 3);
    assert.deepEqual(where(r).filter((x) => x.startsWith('high')).sort(), ['high1:200mm AutoCannon II', 'high3:200mm AutoCannon II']);
    const a = await r.editor.addModule(id('200mm AutoCannon I'), { group: 'high', index: 0 });
    assert.equal(a.ok, true);
    await r.editor.moveModule('high', 0, 1);
    assert.ok(where(r).includes('high0:200mm AutoCannon II') && where(r).includes('high1:200mm AutoCannon I'));
    assert.equal((await r.editor.moveModule('high', 0, 9)).ok, false);
  });

  test('Ctrl+Up and Ctrl+Down move one slot within the group; the ends do nothing', async () => {
    const r = await opened(rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon I', 'high', 1), mod('Light Neutron Blaster II', 'high', 2)));
    await r.editor.nudge('high', 1, 'up');
    assert.deepEqual(where(r), ['high0:200mm AutoCannon I', 'high1:200mm AutoCannon II', 'high2:Light Neutron Blaster II']);
    await r.editor.nudge('high', 0, 'up');
    assert.deepEqual(where(r), ['high0:200mm AutoCannon I', 'high1:200mm AutoCannon II', 'high2:Light Neutron Blaster II']);
    await r.editor.nudge('high', 2, 'down');
    assert.equal(where(r)[2], 'high3:Light Neutron Blaster II', 'into the free fourth slot');
    await r.editor.nudge('high', 3, 'down');
    assert.equal(where(r)[2], 'high3:Light Neutron Blaster II', 'the last slot of the hull stays');
  });
});

describe('charges, states, drones, cargo', () => {
  async function opened() { const r = rig(); const l = locRow(); await r.open(l, bodyOf(l, baseFit())); await r.clock.advance(60); return r; }

  test('charge choices come from itemInfo.chargeTypeIds; none gives ED-14', async () => {
    const r = await opened();
    const ok = await r.editor.chargeChoices('high', 0);
    assert.equal(ok.ok, true);
    const info = (await r.base.itemInfo([id('200mm AutoCannon II')])).get(id('200mm AutoCannon II'))!;
    assert.deepEqual(ok.ok && ok.charges.map((c) => c.typeId).sort(), [...info.chargeTypeIds].sort());
    await r.editor.addModule(dc);
    assert.deepEqual(await r.editor.chargeChoices('low', 0), { ok: false, message: 'No charges fit this module.' });
  });

  test('setCharge accepts a legal charge, refuses another, null empties', async () => {
    const r = await opened();
    assert.deepEqual(await r.editor.setCharge('high', 0, id('Hail S')), { ok: true });
    assert.equal(r.editor.slots().find((s) => s.group === 'high' && s.index === 0)!.chargeTypeId, id('Hail S'));
    assert.equal((await r.editor.setCharge('high', 0, id('Scourge Rocket'))).ok, false);
    assert.equal(r.editor.slots().find((s) => s.group === 'high' && s.index === 0)!.chargeTypeId, id('Hail S'));
    await r.editor.setCharge('high', 0, null);
    assert.equal(r.editor.slots().find((s) => s.group === 'high' && s.index === 0)!.chargeTypeId, undefined);
  });

  test('state online, offline, overheat; ED-15 when the module cannot overheat', async () => {
    const r = await opened();
    const st = (g: SlotGroup, i: number) => r.editor.slots().find((s) => s.group === g && s.index === i)!.state;
    assert.deepEqual(await r.editor.setState('high', 0, 'overheat'), { ok: true }); assert.equal(st('high', 0), 'overheat');
    await r.editor.setState('high', 0, 'offline'); assert.equal(st('high', 0), 'offline');
    await r.editor.setState('high', 0, 'online'); assert.equal(st('high', 0), 'online');
    await r.editor.addModule(id('Small Capacitor Control Circuit I'));
    assert.deepEqual(await r.editor.setState('rig', 0, 'overheat'), { ok: false, message: 'This module cannot overheat.' });
    assert.equal(st('rig', 0), 'online');
    assert.deepEqual(await r.editor.setState('rig', 0, 'offline'), { ok: true });
  });

  test('bulk overheat acts on one group and skips what cannot overheat', async () => {
    const r = rig(); const l = locRow();
    await r.open(l, bodyOf(l, rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('1MN Afterburner II', 'mid', 0), mod('Small Capacitor Control Circuit I', 'rig', 0))));
    await r.editor.setGroupOverheat('high', true);
    assert.deepEqual(r.editor.slots().map((s) => `${s.group}${s.index}:${s.state}`), ['high0:overheat', 'high1:overheat', 'mid0:online', 'rig0:online']);
    await r.editor.setGroupOverheat('rig', true);
    assert.equal(r.editor.slots().find((s) => s.group === 'rig')!.state, 'online', 'a rig cannot overheat');
    await r.editor.setGroupOverheat('high', false);
    assert.ok(r.editor.slots().filter((s) => s.group === 'high').every((s) => s.state === 'online'));
  });

  test('drones: active never exceeds the quantity', async () => {
    const r = await opened(); const h = id('Hobgoblin I');
    const drone = () => r.editor.doc()!.fit.drones.find((d) => d.typeId === h);
    await r.editor.setDrone(h, { quantity: 5 }); assert.deepEqual(drone(), { typeId: h, quantity: 5, active: 5 });
    await r.editor.setDrone(h, { active: 2 }); assert.equal(drone()!.active, 2);
    await r.editor.setDrone(h, { active: 9 }); assert.equal(drone()!.active, 5, 'clamped');
    await r.editor.setDrone(h, { quantity: 3 }); assert.deepEqual(drone(), { typeId: h, quantity: 3, active: 3 });
    await r.editor.setDrone(h, { quantity: 0 }); assert.equal(drone(), undefined);
  });

  test('cargo: set a quantity, zero removes', async () => {
    const r = await opened(); const p = id('Nanite Repair Paste');
    await r.editor.setCargo(p, 50); assert.deepEqual(r.editor.doc()!.fit.cargo, [{ typeId: p, quantity: 50 }]);
    await r.editor.setCargo(p, 80); assert.deepEqual(r.editor.doc()!.fit.cargo, [{ typeId: p, quantity: 80 }]);
    await r.editor.setCargo(p, 0); assert.deepEqual(r.editor.doc()!.fit.cargo, []);
  });

  test('a mutated module is tagged (ED-18) with the Mutated badge', async () => {
    const r = rig(); const l = locRow();
    await r.open(l, bodyOf(l, rifter(mod('200mm AutoCannon II', 'high', 0, 'online', { mutated: true }), mod('1MN Afterburner II', 'mid', 0))));
    const s = r.editor.slots();
    assert.equal(s[0]!.mutated, true); assert.equal(s[0]!.note, 'Mutated module: stats use the base item.'); assert.deepEqual(s[0]!.badge, { kind: 'mutated', text: 'Mutated' });
    assert.equal(s[1]!.mutated, false); assert.equal(s[1]!.note, null); assert.equal(s[1]!.badge, null);
  });
});

describe('numbers: coalescing, sequence numbers, stale results (5.2, spec 21)', () => {
  async function opened(r: Rig) { const l = locRow(); await r.open(l, bodyOf(l)); }

  test('T10.6: under a pilot who lacks skills the lines name the skills (not #ids) and the hull\'s skills are known (ED-8)', async () => {
    const r = rig(); r.pilot({ kind: 'levels', levels: [] });
    await opened(r);
    const lines = r.editor.numbers().violations.filter((l) => l.code === 'skill');
    assert.ok(lines.length > 0, 'a pilot with no skills lacks some');
    for (const l of lines) { assert.match(l.text, /^Missing skill: [^#]+ [IV]+ \(has 0\)$/); assert.notEqual(l.skillTypeId, undefined); }
    assert.deepEqual(r.requiredCalls, [[id('Small Projectile Turret')], [id('Rifter')]], 'the prerequisites of the missing skills, then the hull\'s own skills, each asked once (the fake Rifter needs none)');
    assert.equal(r.editor.hullSkills().size, 0);
  });

  // Data 102b8f3 and 6db14d1: the engine names only an item's own skills; the rail lists the training list, so its count is the Fly as count.
  const smallTurret = id('Small Projectile Turret'); const gunnery = id('Gunnery');
  const railView = (r: Rig) => missingSkillView(r.editor.numbers().violations, { hullSkills: new Set(), expanded: false });     // the rail's list: one line per skill
  const skillLines = (r: Rig) => railView(r).lines.filter((l) => l.code === 'skill');

  test('the rail lists the own skill, then its unmet prerequisite, one line each, and the count is the Fly as count', async () => {
    const r = rig(); r.pilot({ kind: 'allZero' });
    await opened(r);
    const lines = skillLines(r);
    assert.deepEqual(lines.map((l) => [l.skillTypeId, l.skillNeeds, l.text]), [[smallTurret, 5, 'Missing skill: Small Projectile Turret V (has 0)'], [gunnery, 1, 'Missing skill: Gunnery I (has 0)']]);
    assert.equal(railView(r).more, 0);
    const ids = [id('Rifter'), id('200mm AutoCannon II'), id('1MN Afterburner II')];
    const cu = await r.base.canUse({ kind: 'allZero' }, ids);
    const own = new Map(cu.items.flatMap((i) => i.missing).map((m) => [m.typeId, m]));
    assert.equal((await trainingList(r.base, { kind: 'allZero' }, [...own.values()])).length, lines.length, 'the Fly as count');
  });
  test('a pilot who trained the skill without its prerequisite has no line for the prerequisite', async () => {
    const r = rig(); r.pilot({ kind: 'levels', levels: [[smallTurret, 5]] });
    await opened(r);
    assert.deepEqual(skillLines(r).map((l) => l.skillTypeId), [], 'the turret skill is trained; Gunnery is not asked');
  });
  test('a failing requiredSkills leaves the own skills (the rail still shows)', async () => {
    const r = rig(); r.pilot({ kind: 'allZero' });
    r.base.requiredSkills = async () => { throw new Error('engine away'); };
    await opened(r);
    assert.deepEqual(skillLines(r).map((l) => l.skillTypeId), [smallTurret]);
  });

  test('a late prerequisite answer of an older evaluation never replaces the newer evaluation\'s training list', async () => {
    const r = rig(); r.pilot({ kind: 'allZero' });
    const orig = r.base.requiredSkills.bind(r.base);
    let release!: () => void; const held = new Promise<void>((res) => { release = res; });
    let calls = 0;
    r.base.requiredSkills = (ids, p) => (++calls === 1 ? held.then(() => orig(ids, p)) : orig(ids, p));     // the first (older) answer comes last
    await opened(r);                                       // evaluation A: its requiredSkills call is held
    assert.deepEqual(await r.editor.addModule(dc), { ok: true });
    await r.clock.advance(60);                             // evaluation B: its call is answered at once
    release(); await r.editor.settled();                   // A's answer arrives after B's
    assert.deepEqual(skillLines(r).map((l) => l.skillTypeId), [smallTurret, gunnery], 'the rail lists the own skill and its prerequisite, as the Fly as strip does');
  });

  // Anything under real skills is Estimated ("Real-skill numbers are not yet checked against reference numbers.") until the engine's reference numbers pass.
  test('real-skill numbers carry Estimated on every block with the spec 12 reason; All skills V and All skills 0 do not', async () => {
    const REASON = 'Real-skill numbers are not yet checked against reference numbers.';
    const real = rig(); real.pilot({ kind: 'levels', levels: [[id('CPU Management'), 5]] }); await opened(real);
    const n = real.editor.numbers();
    assert.ok(n.tags.includes('Estimated'));
    const blocks = new Set(n.evaluation!.flags.estimated.filter((f) => f.reason === REASON).map((f) => f.block));
    assert.deepEqual([...blocks].sort(), ['capacitor', 'dps', 'drones', 'navigation', 'range', 'resources', 'tank', 'targeting']);
    const v = rig(); await opened(v);
    assert.ok(!v.editor.numbers().evaluation!.flags.estimated.some((f) => f.reason === REASON), 'All skills V: the fake engine sends none and the plugin adds none');
    const zero = rig(); zero.pilot({ kind: 'allZero' }); await opened(zero);
    assert.ok(!zero.editor.numbers().evaluation!.flags.estimated.some((f) => f.block === 'resources'), 'All skills 0: only what the engine sends (the plugin adds its flag for kind levels)');
  });

  test('edits within one 50 ms window make one evaluation, at now priority', async () => {
    const r = rig(); await opened(r);
    assert.equal(r.calls.length, 1);
    await r.editor.addModule(dc); await r.editor.addModule(id('Gyrostabilizer II')); await r.editor.removeModule('high', 0);
    await r.clock.advance(49); assert.equal(r.calls.length, 1, 'nothing before the window ends');
    await r.clock.advance(1);
    assert.equal(r.calls.length, 2); assert.equal(r.calls[1]!.priority, 'now');
    assert.equal(r.calls[1]!.fit.modules.length, 4, 'the evaluation holds all three edits');
    assert.equal(r.editor.stats().requested, 2);
  });

  test('computing keeps the old numbers dimmed; shown clears it; ED-8 header and violation lines when invalid', async () => {
    const r = rig(); await opened(r);
    assert.equal(r.editor.numbers().state, 'shown'); assert.equal(r.editor.numbers().dimmed, false); assert.equal(r.editor.numbers().valid, true); assert.equal(r.editor.numbers().header, null);
    const first = r.editor.numbers().evaluation!;
    r.gate(true);
    await r.editor.addModule(id('425mm AutoCannon II')); await r.clock.advance(50);
    let n = r.editor.numbers();
    assert.equal(n.state, 'computing'); assert.equal(n.dimmed, true); assert.equal(n.evaluation, first, 'the old numbers stay, never mixed with new');
    await r.releaseOne();
    n = r.editor.numbers();
    assert.equal(n.state, 'shown'); assert.equal(n.dimmed, false); assert.notEqual(n.evaluation, first);
    assert.equal(n.valid, false); assert.equal(n.header, 'Does not fit');
    assert.ok(n.violations.some((l) => l.code === 'pg' && l.resource === 'pg' && l.text.startsWith('Powergrid ')));
  });

  test('one evaluation in flight; the result of an older request is dropped and the newest is evaluated', async () => {
    const r = rig(); await opened(r);
    const modulesNow = r.editor.doc()!.fit.modules.length;
    r.gate(true);
    await r.editor.addModule(dc); await r.clock.advance(50);                       // evaluation #2 starts and waits
    assert.equal(r.calls.length, 2); assert.equal(r.pending(), 1);
    const seqBefore = r.editor.numbers().seq;
    await r.editor.addModule(id('Gyrostabilizer II')); await r.clock.advance(50);   // the window ends while #2 is still running
    assert.equal(r.calls.length, 2, 'never two in flight');
    await r.releaseOne();                                                          // #2 returns: stale, dropped
    assert.equal(r.editor.stats().dropped, 1);
    assert.equal(r.editor.numbers().state, 'computing'); assert.equal(r.editor.numbers().seq, seqBefore, 'the stale result is not shown');
    assert.equal(r.calls.length, 3); assert.equal(r.pending(), 1);
    assert.equal(r.calls[1]!.fit.modules.length, modulesNow + 1); assert.equal(r.calls[2]!.fit.modules.length, modulesNow + 2);
    await r.releaseOne();
    const n = r.editor.numbers();
    assert.equal(n.state, 'shown'); assert.equal(n.evaluation!.perModule.length, modulesNow + 2); assert.ok(n.seq > seqBefore);
    assert.equal(r.editor.stats().dropped, 1);
  });

  test('flags become the Estimated and Not modelled tags', async () => {
    const r = rig(); const l = locRow(); r.unmodelled(true);   // the engine flags what it cannot apply (only an implant it does not know); the fit's own implant lines never do
    await r.open(l, bodyOf(l));
    assert.deepEqual(r.editor.numbers().tags, ['Estimated', 'Not modelled']);
    const r2 = rig(); await opened(r2);
    assert.deepEqual(r2.editor.numbers().tags, ['Estimated']);
  });
});

describe('engine states (ED-2, ED-4, ED-5)', () => {
  test('stopped: ED-4, editing still works, no evaluation, numbers unavailable; back to ready evaluates again', async () => {
    const r = rig(); const l = locRow(); await r.open(l, bodyOf(l));
    assert.equal(r.editor.engineNotice(), null);
    r.setState('stopped'); await r.clock.flush();
    assert.equal(r.editor.engineNotice(), 'Stats unavailable: the fitting engine stopped. Editing still works.'); assert.equal(r.editor.numbers().state, 'unavailable');
    const n = r.calls.length;
    assert.deepEqual(await r.editor.addModule(dc), { ok: true }); await r.clock.advance(60);
    assert.equal(r.calls.length, n); assert.ok(r.editor.slots().some((s) => s.name === 'Damage Control II'));
    r.setState('ready'); await r.clock.flush();
    assert.equal(r.editor.engineNotice(), null); assert.equal(r.calls.length, n + 1); assert.equal(r.editor.numbers().state, 'shown');
  });

  test('starting shows ED-2, absent shows ED-5, neither evaluates; Try again calls info()', async () => {
    const r = rig('starting'); const l = locRow(); await r.open(l, bodyOf(l));
    assert.equal(r.editor.engineNotice(), 'Starting the fitting engine…'); assert.equal(r.calls.length, 0);
    const a = rig('absent'); await a.open(l, bodyOf(l));
    assert.equal(a.editor.engineNotice(), 'Stats need the fitting engine, which this EVE-Cyno does not have. Update EVE-Cyno.'); assert.equal(a.calls.length, 0);
    r.setState('stopped'); await r.editor.retryEngine(); assert.equal(r.infos(), 1);
  });

  test('dispose clears the pending window', async () => {
    const r = rig(); const l = locRow(); await r.open(l, bodyOf(l));
    await r.editor.addModule(dc); r.editor.dispose();
    assert.equal(r.clock.pending(), 0);
  });
});

describe('review fixes (L3 #1, #5, #6, #22)', () => {
  test('#1 engine down: the edit is saved (hash pending), the origin link is kept, and the real hash follows when the engine is back', async () => {
    const r = rig(); const src = esiRow(); await r.open(src, bodyOf(src));
    r.hashDown(true); r.setState('stopped'); await r.clock.flush();
    assert.deepEqual(await r.editor.addModule(dc), { ok: true }); await r.clock.advance(60);
    assert.equal(r.persisted.length, 1, 'the store got the edit while the engine was stopped');
    const p = r.persisted[0]!;
    assert.ok(p.body.fit.modules.some((m) => m.typeId === dc), 'the stored body holds the new module');
    assert.equal(p.row.hashVersion, PENDING_HASH_VERSION, 'a pending marker, not a hash of an older fit');
    assert.ok(p.origin && p.origin.fittingId === 7, 'the in-game origin link is written');
    assert.equal(r.editor.banner(), t('fm.ed.12'));
    r.hashDown(false); r.setState('ready'); await r.clock.advance(60);
    const last = r.persisted[r.persisted.length - 1]!;
    assert.ok(last.row.hashVersion !== PENDING_HASH_VERSION && last.row.hash === (await r.base.hash(last.body.fit)).hash, 'the pending row is hashed once the engine is back');
  });

  test('#1 a failing store keeps the origin link and shows the save error (fm.sr.11.saveFailed); the next save writes it', async () => {
    const r = rig(); const src = esiRow(); await r.open(src, bodyOf(src));
    r.failPersist(1);
    await r.editor.addModule(dc); await r.clock.advance(60);
    assert.equal(r.persisted.length, 0);
    assert.equal(r.editor.banner(), t('fm.sr.11.saveFailed'));
    await r.editor.removeModule('high', 0); await r.clock.advance(60);
    assert.equal(r.persisted.length, 1);
    assert.ok(r.persisted[0]!.origin, 'the origin was not lost by the failed save');
    assert.equal(r.editor.banner(), t('fm.ed.12'));
  });

  test('#5 a slower earlier open never overwrites a later one', async () => {
    const r = rig(); const a = locRow(); const b = drRow();
    r.bodies.set(a.id, bodyOf(a)); r.bodies.set(b.id, bodyOf(b));
    let release!: () => void; r.holdNextInfo(new Promise<void>((res) => { release = res; }));
    const first = r.editor.openRow(a); await r.clock.flush();
    await r.editor.openRow(b); await r.clock.flush();
    assert.equal(r.editor.doc()!.rowId, 'dr-1');
    release(); await first; await r.clock.flush();
    assert.equal(r.editor.doc()!.rowId, 'dr-1', 'the stale open did not replace the document');
  });

  test('#6 an edit is saved for its own document when another fit opens inside the 50 ms window; the timer never saves the next row', async () => {
    const r = rig(); const a = locRow(); const b = drRow(); await r.open(a, bodyOf(a));
    await r.editor.addModule(dc);
    await r.open(b, bodyOf(b));
    await r.clock.advance(120);
    assert.equal(r.persisted.length, 1);
    assert.equal(r.persisted[0]!.row.id, 'loc-1');
    assert.ok(r.persisted[0]!.body.fit.modules.some((m) => m.typeId === dc));
    assert.equal(r.editor.doc()!.rowId, 'dr-1');
  });

  test('#6 dispose and flush() save a pending edit', async () => {
    const r = rig(); const a = locRow(); await r.open(a, bodyOf(a));
    await r.editor.addModule(dc); r.editor.dispose(); await r.clock.flush();
    assert.equal(r.persisted.length, 1);
    const q = rig(); const b = locRow(); await q.open(b, bodyOf(b));
    await q.editor.addModule(dc); await q.editor.flush();
    assert.equal(q.persisted.length, 1);
  });

  test('#22 the slot capacity of a hull is remembered: ED-16 still works after the engine stopped', async () => {
    const r = rig(); const l = locRow(); const full = rifter(mod('200mm AutoCannon II', 'high', 0), mod('200mm AutoCannon II', 'high', 1), mod('200mm AutoCannon II', 'high', 2), mod('200mm AutoCannon II', 'high', 3));
    await r.open(l, bodyOf(l, full)); await r.clock.advance(60);
    r.setState('stopped'); await r.clock.flush();
    assert.deepEqual(await r.editor.addModule(id('425mm AutoCannon II')), { ok: false, message: t('fm.ed.16', { slot: 'high' }) });
  });
});

describe('Round 2 D4: only an engine that is away creates a pending row', () => {
  for (const code of ['absent', 'unavailable', 'timeout']) {
    test(`${code}: the row is saved with a pending hash`, async () => {
      const r = rig(); const l = locRow(); await r.open(l, bodyOf(l)); r.hashDown(true, code);
      await r.editor.addModule(dc); await r.clock.advance(60); await r.editor.settled();
      assert.equal(r.persisted.length, 1); assert.equal(r.persisted[0]!.row.hashVersion, PENDING_HASH_VERSION);
    });
  }
  for (const code of ['bad_params', 'too_large', 'rate_limited']) {
    test(`${code}: nothing is stored as pending; the save error shows`, async () => {
      const r = rig(); const l = locRow(); await r.open(l, bodyOf(l)); r.hashDown(true, code);
      await r.editor.addModule(dc); await r.clock.advance(60); await r.editor.settled();
      assert.equal(r.persisted.length, 0);
      assert.equal(r.editor.banner(), t('fm.sr.11.saveFailed'));
    });
  }
});
