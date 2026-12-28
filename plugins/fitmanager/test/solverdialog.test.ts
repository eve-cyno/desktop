// The Fix, Downgrade and Convert dialogs, the policy each one sends, the T2 to T1 option rule, and the warning lines
// (officer, capacitor with its train lines, both, none; engine text as text only), on the fake DOM over a stub engine that records the solve call.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards, PLUGIN_ROOT } from './boards.js';
import { byClass, byName, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import type { EngineFit, Evaluation, FitSolveResult, FitSolveWarning, SolveParams } from '../src/engine/types.js';
import { initialForm, limitedBy, nofitHint, policyOf, toleranceOf, warningLines } from '../src/logic/solver.js';
import { t } from '../src/logic/strings.js';
import { mount, PRICES_WAIT_MS, warningList, type SolverHooks, type SolverView } from '../src/pages/solver-view.js';
import { mount as mountEditor } from '../src/pages/editor-view.js';
import { realRig } from './gui/t24rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const asDoc = (d: unknown): Document => d as Document;
const asEl = (n: unknown): HTMLElement => n as HTMLElement;
const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r)); };
const dialog = (root: FakeNode): FakeNode | undefined => byRole(root, 'dialog')[0] ?? byRole(root, 'alertdialog')[0];
const btn = (root: FakeNode, name: string): FakeNode => { const b = byName(root, name).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, name); return b[0]!; };
const hasBtn = (root: FakeNode, name: string): boolean => byName(root, name).some((n) => n.tagName === 'button');
const texts = (root: FakeNode, tag: string): string[] => root.descendants().filter((n) => n.tagName === tag).map((n) => n.textContent);
const labels = (root: FakeNode): string[] => byClass(root, 'fm-opt').map((n) => n.textContent);

const FIT: EngineFit = { hullTypeId: 1, modules: [], drones: [], cargo: [], implants: [] };
const OUT: EngineFit = { hullTypeId: 1, modules: [{ group: 'low', index: 0, typeId: 11, state: 'online' }], drones: [], cargo: [], implants: [] } as unknown as EngineFit;
const NAMES = new Map<number, string>([[11, 'Drone Damage Amplifier II'], [12, 'Drone Damage Amplifier I'], [21, 'Capacitor Management'], [22, 'Capacitor Systems Operation'], [23, 'Advanced Weapon Upgrades'], [24, 'Spaceship Command'],
  [31, 'Multispectrum Shield Hardener II'], [32, 'Compact Multispectrum Shield Hardener']]);
const nums = (dps: number, ehp: number) => ({ dps, ehp, capStable: true, valid: true });

function result(over: Partial<FitSolveResult> = {}): FitSolveResult {
  return {
    status: 'ok', fit: OUT, changes: [{ group: 'low', index: 0, from: 11, to: 12, downgrade: false }, { group: 'mid', index: 2, from: 31, to: 32, downgrade: false }, { group: 'mid', index: 3, from: 31, to: 32, downgrade: false }],
    baseline: { designed: nums(512, 68400), flown: nums(489, 66900), used: 'flown' }, result: nums(481, 67500), warnings: [], capped: false, evaluations: 10, skillsIgnored: 0,
    policy: { gates: [{ stat: 'dps', atLeast: 98 }, { stat: 'ehp', atLeast: 98 }], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' },
    engine: { version: 'x', sdeVersion: 'x', hashVersion: 1 }, ...over,
  };
}
const officer = (name = "Hakim's Modified Heavy Missile Launcher"): FitSolveWarning =>
  ({ code: 'officer', group: 'high', index: 0, typeId: 99, message: `${name} is an Officer module. Officer modules cost far more than the other variants.` });
const cap = (train: Array<[number, number]>, message = 'The capacitor is stable at 62 %. The original fit is stable at 71 %.'): FitSolveWarning =>
  ({ code: 'capacitor', message, train: train.map(([skillTypeId, level]) => ({ skillTypeId, level: level as 5 })) });

function evaluation(): Evaluation {
  return { stats: { dps: { total: 489 }, tank: { ehp: 66900 } }, violations: [{ code: 'pg', severity: 'hard', use: { used: 1078, capacity: 1061 } }] } as unknown as Evaluation;
}
function evaluationV(): Evaluation { return { stats: { dps: { total: 512 }, tank: { ehp: 68400 } }, violations: [] } as unknown as Evaluation; }

function rig(res: FitSolveResult | (() => Promise<FitSolveResult>), o: { pilot?: boolean; hold?: boolean; prices?: () => Promise<Array<[number, number]>>; compare?: boolean; clock?: SolverHooks['clock'] } = {}) {
  const { doc, root } = makeDom();
  const calls: SolveParams[] = []; const drafts: EngineFit[] = []; const compared: EngineFit[] = [];
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const hooks: SolverHooks = {
    engine: {
      evaluate: async (_fit, skills) => (skills.kind === 'allV' ? evaluationV() : evaluation()),
      solve: async (p) => { calls.push(p); if (o.hold === true) await hold; return typeof res === 'function' ? res() : res; },
      itemInfo: async (ids) => new Map(ids.flatMap((id) => (NAMES.has(id) ? [[id, { typeId: id, name: NAMES.get(id)! }]] : []))) as never,
    },
    fit: () => ({ fit: FIT, name: 'Shield Gila v3', hullName: 'Gila' }),
    pilot: () => (o.pilot === false ? null : { id: 7, name: 'Vela Nyx', label: 'Vela Nyx · as of 14:02', input: { kind: 'levels', levels: [[3300, 4]] } }),
    openDraft: async (f) => { drafts.push(f); return true; },
    ...(o.prices ? { prices: { pairs: o.prices } } : {}),
    ...(o.clock ? { clock: o.clock } : {}),
    ...(o.compare === true ? { compare: async (f: EngineFit) => { compared.push(f); return true; } } : {}),
  };
  const view: SolverView = mount(asDoc(doc), asEl(root), hooks);
  return { doc, root, view, calls, drafts, compared, release };
}

describe('the request (policy)', () => {
  test('SV-1 is prefilled with the fallback every time: DPS and EHP 98 %, as flown, rig changes off', () => {
    const f = initialForm('refit');
    assert.deepEqual(f, { baseline: 'flown', tolerance: 98, allowT2toT1: true, allowRigChanges: false });
    assert.deepEqual(initialForm('refit'), initialForm('refit'));
  });
  test('Fix gates both stats at the tolerance; Downgrade and Convert gate nothing; the dialog is the request', () => {
    const f = { baseline: 'designed' as const, tolerance: 95, allowT2toT1: false, allowRigChanges: true };
    assert.deepEqual(policyOf('refit', f), { gates: [{ stat: 'dps', atLeast: 95 }, { stat: 'ehp', atLeast: 95 }], baseline: 'designed', allowT2toT1: true, allowRigChanges: true, from: 'request' });
    assert.deepEqual(policyOf('downgrade', f), { gates: [], baseline: 'designed', allowT2toT1: true, allowRigChanges: true, from: 'request' });
    assert.deepEqual(policyOf('convert', f), { gates: [], baseline: 'designed', allowT2toT1: false, allowRigChanges: true, from: 'request' });
    for (const k of ['refit', 'downgrade', 'convert'] as const) assert.equal(policyOf(k, f).from, 'request', 'L6 never sends fallback');
  });
  test('the tolerance field offers 90 to 100', () => {
    assert.equal(toleranceOf('98'), 98); assert.equal(toleranceOf(' 90 '), 90); assert.equal(toleranceOf('100'), 100);
    for (const bad of ['89', '101', '', 'abc', '9.5', '-95']) assert.equal(toleranceOf(bad), null, bad);
  });
});

describe('SV-3 Compare (L7e)', () => {
  test('Found: Close, Compare, Open draft (the board order); Compare hands the found fit over and closes the dialog; two quick presses compare once', async () => {
    const r = rig(result(), { compare: true });
    r.view.open('refit'); await tick(); btn(r.root, 'Find').dispatch('click'); await tick();
    assert.deepEqual(byClass(dialog(r.root)!, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Close', 'Compare', 'Open draft']);
    const c = btn(r.root, 'Compare'); c.dispatch('click'); c.dispatch('click'); await tick();
    assert.equal(r.compared.length, 1);
    assert.deepEqual(r.compared[0], OUT);
    assert.equal(r.drafts.length, 0, 'Compare is not Open draft');
    assert.equal(dialog(r.root), undefined, 'the dialog closed');
  });
  test('15a: the Fix, Downgrade and Convert dialogs stand at a fixed top, so a phase that changes their height does not re-centre them (coordinator 2026-11-10)', async () => {
    const r = rig(result());
    r.view.open('refit'); await tick();
    const top = (): boolean => byClass(r.root, 'fm-scrim').every((x) => x.classNames().includes('is-top'));
    assert.equal(byClass(r.root, 'fm-scrim').length, 1);
    assert.equal(top(), true, 'request');
    btn(r.root, 'Find').dispatch('click'); await tick();
    assert.equal(byClass(r.root, 'fm-scrim').length, 1);
    assert.equal(top(), true, 'result');
    const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
    assert.ok(css.includes('.fm-scrim.is-top{place-items:start center;padding-top:40px}'));
  });
  test('without the hook, and on "No candidate", there is no Compare', async () => {
    const r = rig(result());
    r.view.open('refit'); await tick(); btn(r.root, 'Find').dispatch('click'); await tick();
    assert.equal(hasBtn(r.root, 'Compare'), false);
    const none = rig(result({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, closest: [{ fit: OUT, changes: [], result: nums(470, 66240) }] }), { compare: true });
    none.view.open('refit'); await tick(); btn(none.root, 'Find').dispatch('click'); await tick();
    assert.equal(hasBtn(none.root, 'Compare'), false);
  });
});

describe('Open draft (M7)', () => {
  test('two quick presses make one draft', async () => {
    const r = rig(result());
    r.view.open('refit'); await tick(); btn(r.root, 'Find').dispatch('click'); await tick();
    const open = btn(r.root, 'Open draft');
    open.dispatch('click'); open.dispatch('click'); await tick();
    assert.equal(r.drafts.length, 1);
  });
  test('a draft that could not be made leaves the button usable again', async () => {
    let ok = false;
    const { doc, root } = makeDom();
    const drafts: EngineFit[] = [];
    const hooks: SolverHooks = {
      engine: { evaluate: async () => evaluation(), solve: async () => result(), itemInfo: async () => new Map() as never },
      fit: () => ({ fit: FIT, name: 'x', hullName: 'Gila' }), pilot: () => ({ id: 7, name: 'Vela Nyx', label: 'l', input: { kind: 'allV' } }),
      openDraft: async (f) => { drafts.push(f); return ok; },
    };
    const view = mount(asDoc(doc), asEl(root), hooks);
    view.open('refit'); await tick(); btn(root, 'Find').dispatch('click'); await tick();
    btn(root, 'Open draft').dispatch('click'); await tick();
    ok = true;
    btn(root, 'Open draft').dispatch('click'); await tick();
    assert.equal(drafts.length, 2, 'the first press failed, so the second one is allowed');
  });
});

describe('the prices of the open fit go to solve (M2, spec 15)', () => {
  test('the pairs of the open fit ride in options.prices; none (setting off, no price) sends no options', async () => {
    const r = rig(result(), { prices: async () => [[11, 100], [12, 50]] });
    r.view.open('refit'); await tick(); btn(r.root, 'Find').dispatch('click'); await tick();
    assert.deepEqual(r.calls[0]!.options, { prices: [[11, 100], [12, 50]] });
    const off = rig(result(), { prices: async () => [] });
    off.view.open('refit'); await tick(); btn(off.root, 'Find').dispatch('click'); await tick();
    assert.equal(off.calls[0]!.options, undefined);
    const none = rig(result());
    none.view.open('refit'); await tick(); btn(none.root, 'Find').dispatch('click'); await tick();
    assert.equal(none.calls[0]!.options, undefined);
  });
  test('L8: a price lookup that does not answer within the wait is dropped: the solve starts without prices; one that answers in time still rides', async () => {
    let fire: (() => void) | null = null; let waited = -1; let cleared = 0;
    const clock = { setTimeout: (fn: () => void, ms: number) => { fire = fn; waited = ms; return 1; }, clearTimeout: () => { cleared++; } };
    const slow = rig(result(), { prices: () => new Promise<Array<[number, number]>>(() => undefined), clock });   // an appraise that waits for the data API and its pace
    slow.view.open('refit'); await tick(); btn(slow.root, 'Find').dispatch('click'); await tick();
    assert.equal(slow.calls.length, 0, 'the solve waits for the lookup, but only for the wait');
    assert.equal(waited, PRICES_WAIT_MS);
    fire!(); await tick();
    assert.equal(slow.calls.length, 1); assert.equal(slow.calls[0]!.options, undefined, 'no prices on a timeout');
    const quick = rig(result(), { prices: async () => [[11, 100]], clock });
    quick.view.open('refit'); await tick(); btn(quick.root, 'Find').dispatch('click'); await tick();
    assert.deepEqual(quick.calls[0]!.options, { prices: [[11, 100]] });
    assert.ok(cleared >= 1, 'the timer is cleared when the lookup answers');
  });
  test('a price lookup that fails does not stop the solve', async () => {
    const r = rig(result(), { prices: async () => { throw new Error('x'); } });
    r.view.open('refit'); await tick(); btn(r.root, 'Find').dispatch('click'); await tick();
    assert.equal(r.calls.length, 1); assert.equal(r.calls[0]!.options, undefined);
  });
});

describe('SV-1 and SV-2 (Fix)', () => {
  test('SV-1 text, both baselines with their numbers and the does-not-fit hint; no "Allow T2 to T1 swaps" (SW-6b)', async () => {
    const r = rig(result());
    r.view.open('refit'); await tick();
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('aria-label'), 'Fix for Vela Nyx');
    assert.equal(texts(d, 'h2')[0], 'Fix for Vela Nyx');
    assert.equal(byClass(d, 'fm-small')[0]!.textContent, 'Gila · Shield Gila v3 · skills Vela Nyx · as of 14:02');
    assert.equal(byClass(d, 'fm-field')[0]!.textContent, 'Keep DPS and EHP at least  % of:');
    const tol = byClass(d, 'fm-lvl')[0]!;
    assert.equal(tol.getAttribute('value'), '98'); assert.equal(tol.getAttribute('aria-label'), 'Tolerance in percent');
    assert.equal(texts(d, 'legend').join('|'), 'Baseline|Options');
    assert.deepEqual(labels(d), ['As Vela Nyx flies it now', 'As designed (all skills V)', 'Allow rig changes']);
    const rows = d.descendants().filter((n) => n.tagName === 'tr').map((n) => n.textContent);
    assert.deepEqual(rows, ['BaselineDPSEHP', 'As Vela Nyx flies it now · does not fit (powergrid 1,078 / 1,061 MW)489' + '66,900', 'As designed (all skills V)51268,400']);
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Cancel', 'Find']);
    assert.equal(r.calls.length, 0, 'nothing is sent before Find');
  });
  test('a second open is prefilled again: nothing was remembered', async () => {
    const r = rig(result());
    r.view.open('refit'); await tick();
    const tol = byClass(r.root, 'fm-lvl')[0]!; tol.value = '92'; tol.dispatch('input');
    byClass(r.root, 'fm-opt').find((n) => n.textContent === 'As designed (all skills V)')!.querySelector('input')!.click();
    r.view.close();
    r.view.open('refit'); await tick();
    assert.equal(byClass(r.root, 'fm-lvl')[0]!.getAttribute('value'), '98');
    btn(r.root, 'Find').click(); await tick();
    assert.deepEqual(r.calls[0]!.policy, { gates: [{ stat: 'dps', atLeast: 98 }, { stat: 'ehp', atLeast: 98 }], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' });
  });
  test('Find sends kind, fit, the character skills and the policy of the form', async () => {
    const r = rig(result());
    r.view.open('refit'); await tick();
    const tol = byClass(r.root, 'fm-lvl')[0]!; tol.value = '93'; tol.dispatch('input');
    byClass(r.root, 'fm-opt').find((n) => n.textContent === 'As designed (all skills V)')!.querySelector('input')!.click();
    byClass(r.root, 'fm-opt').find((n) => n.textContent === 'Allow rig changes')!.querySelector('input')!.click();
    btn(r.root, 'Find').click(); await tick();
    assert.equal(r.calls.length, 1);
    const p = r.calls[0]!;
    assert.equal(p.kind, 'refit'); assert.deepEqual(p.fit, FIT); assert.deepEqual(p.skills, { kind: 'levels', levels: [[3300, 4]] }); assert.equal(p.target, undefined);
    assert.deepEqual(p.policy, { gates: [{ stat: 'dps', atLeast: 93 }, { stat: 'ehp', atLeast: 93 }], baseline: 'designed', allowT2toT1: true, allowRigChanges: true, from: 'request' });
  });
  test('an out-of-range tolerance disables Find', async () => {
    const r = rig(result());
    r.view.open('refit'); await tick();
    const tol = byClass(r.root, 'fm-lvl')[0]!; tol.value = '50'; tol.dispatch('input');
    assert.equal(btn(r.root, 'Find').hasAttribute('disabled'), true);
    tol.value = '97'; tol.dispatch('input');
    assert.equal(btn(r.root, 'Find').hasAttribute('disabled'), false);
  });
  test('SV-2: while the engine searches the dialog says so and offers Cancel; Cancel closes and the late answer draws nothing', async () => {
    const r = rig(result(), { hold: true });
    r.view.open('refit'); await tick();
    btn(r.root, 'Find').click(); await tick();
    const d = dialog(r.root)!;
    const prog = byClass(d, 'fm-prog')[0]!;
    assert.equal(prog.getAttribute('role'), 'status'); assert.equal(prog.textContent.trim(), 'Searching…');
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Cancel']);
    btn(d, 'Cancel').click();
    assert.equal(dialog(r.root), undefined);
    r.release(); await tick();
    assert.equal(dialog(r.root), undefined);
  });
  test('no shown character, no dialog', async () => {
    const r = rig(result(), { pilot: false });
    r.view.open('refit'); await tick();
    assert.equal(dialog(r.root), undefined);
  });
});

describe('SV-3, SV-4, SV-5, SV-6, SV-14', () => {
  const find = async (r: ReturnType<typeof rig>, kind: 'refit' | 'downgrade' | 'convert' = 'refit', o?: { hull: { typeId: number; name: string } }): Promise<FakeNode> => {
    r.view.open(kind, o); await tick(); btn(r.root, 'Find').click(); await tick(); return dialog(r.root)!;
  };
  test('SV-3: the summary names the baseline, the signed changes, the diff and both baselines; Close and Open draft', async () => {
    const r = rig(result());
    const d = await find(r);
    const status = byRole(d, 'status');
    assert.equal(status.length, 1, 'the summary is the only status');
    assert.equal(status[0]!.textContent, 'Found a fit for Vela Nyx: 3 changes. Against as flown: DPS 489 → 481 (−1.6 %), EHP 66,900 → 67,500 (+0.9 %).');
    assert.equal(byClass(d, 'fm-diff')[0]!.children.map((li) => `${li.getAttribute('data-op')}:${li.textContent}`).join('|'),
      'out:Drone Damage Amplifier IIlow 1|in:Drone Damage Amplifier Ilow 1|out:Multispectrum Shield Hardener IImid 3|in:Compact Multispectrum Shield Hardenermid 3|out:Multispectrum Shield Hardener IImid 4|in:Compact Multispectrum Shield Hardenermid 4');
    assert.equal(d.descendants().filter((n) => n.tagName === 'tr').length, 3);
    assert.equal(byClass(d, 'fm-warns').length, 0, 'no warnings, no list');
    assert.equal(byClass(d, 'fm-small').length, 0, 'no SV-14 for a rule from the request');
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Close', 'Open draft']);
  });
  test('SV-3 against as designed names it', async () => {
    const r = rig(result({ baseline: { designed: nums(512, 68400), flown: nums(489, 66900), used: 'designed' }, result: nums(512, 68400), changes: [] }));
    const d = await find(r);
    assert.equal(byRole(d, 'status')[0]!.textContent, 'Found a fit for Vela Nyx: 0 changes. Against as designed: DPS 512 → 512 (±0.0 %), EHP 68,400 → 68,400 (±0.0 %).');
  });
  test('SV-4 is removed (the engine never emits ok_with_downgrades, ruling 4b): a downgrade result has the summary and no swapped-modules line', async () => {
    const r = rig(result({ status: 'ok_with_downgrades', changes: [{ group: 'low', index: 0, from: 11, to: 12, downgrade: true }, { group: 'mid', index: 2, from: 31, to: 32, downgrade: true }] }));
    const d = await find(r, 'downgrade');
    assert.equal(texts(d, 'h2')[0], 'Downgrade to what Vela Nyx can use');
    const ps = d.descendants().filter((n) => n.tagName === 'p').map((n) => n.textContent);
    assert.equal(ps.some((x) => /swapped to versions/.test(x)), false);
    assert.match(ps[0]!, /^Found a fit for Vela Nyx: 2 changes\./);
  });
  test('I: a result with 0 changes offers neither Open draft nor Compare (nothing to make a draft of); Close stays', async () => {
    const r = rig(result({ changes: [] }));
    const d = await find(r);
    assert.match(d.textContent, /0 changes/);
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Close']);
  });
  test('Open draft sends a copy of the result fit to the editor hook and closes the dialog', async () => {
    const r = rig(result());
    const d = await find(r);
    btn(d, 'Open draft').click(); await tick();
    assert.deepEqual(r.drafts, [OUT]); assert.notEqual(r.drafts[0], OUT);
    assert.equal(dialog(r.root), undefined);
  });
  test('SV-5 Fix: the gate, the binding, the closest two, the train line, the time hint; Lower the bar returns to SV-1', async () => {
    const r = rig(result({
      status: 'no_candidate', fit: undefined, changes: [], result: undefined, warnings: [],
      binding: { code: 'pg', use: { used: 1078, capacity: 1061 }, unit: 'MW' },
      closest: [{ fit: OUT, changes: [{ group: 'low', index: 0, from: 11, to: 12, downgrade: false }, { group: 'low', index: 1, from: 11, to: 12, downgrade: false }], result: nums(470, 66240) },
        { fit: FIT, changes: [{ group: 'low', index: 0, from: 11, to: 12, downgrade: false }], result: nums(485, 62500) }],
      train: [{ skillTypeId: 23, level: 5, lifts: 'binding' }],
    }));
    const d = await find(r);
    assert.equal(d.getAttribute('role'), 'alertdialog');
    assert.deepEqual(byClass(d, 'fm-msg')[0]!.children.map((p) => p.textContent), [
      'No fit keeps DPS and EHP at 98 % of as flown for Vela Nyx.', 'Limited by powergrid.',
      'Closest: DPS −3.9 %, EHP −1.0 % with 2 changes; DPS −0.8 %, EHP −6.6 % with 1 change.', 'Train Advanced Weapon Upgrades to V to lift it.']);
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, 'Training time: not computed.');
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Close', 'Open closest as draft', 'Lower the bar']);
    btn(d, 'Open closest as draft').click(); await tick();
    assert.deepEqual(r.drafts, [OUT]);
    // F: the same module set twice is listed once, and the next distinct candidate takes its place
    const lowChange = (index: number) => ({ group: 'low' as const, index, from: 11, to: 12, downgrade: false });
    const twin = { fit: { ...OUT, modules: [...OUT.modules] } as EngineFit, changes: [lowChange(0), lowChange(1)], result: nums(470, 66240) };
    const r3 = rig(result({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, warnings: [], closest: [twin, { ...twin }, { fit: FIT, changes: [lowChange(0)], result: nums(485, 62500) }] }));
    const d3 = await find(r3);
    assert.equal(byClass(d3, 'fm-msg')[0]!.children.map((p) => p.textContent).filter((x) => x!.startsWith('Closest'))[0], 'Closest: DPS −3.9 %, EHP −1.0 % with 2 changes; DPS −0.8 %, EHP −6.6 % with 1 change.');
    // 122: two candidates with different modules but the same printed line are listed once
    const other = { fit: { ...OUT, modules: [{ group: 'low', index: 5, typeId: 99, state: 'online' }] } as unknown as EngineFit, changes: [lowChange(2), lowChange(3)], result: nums(470, 66240) };
    const r4 = rig(result({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, warnings: [], closest: [twin, other, { fit: FIT, changes: [lowChange(0)], result: nums(485, 62500) }] }));
    const d4 = await find(r4);
    assert.equal(byClass(d4, 'fm-msg')[0]!.children.map((p) => p.textContent).filter((x) => x!.startsWith('Closest'))[0], 'Closest: DPS −3.9 %, EHP −1.0 % with 2 changes; DPS −0.8 %, EHP −6.6 % with 1 change.');
    // Lower the bar: back to the request form as a plain dialog
    const r2 = rig(result({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, closest: [] }));
    const d2 = await find(r2);
    assert.equal(hasBtn(d2, 'Open closest as draft'), false);
    btn(d2, 'Lower the bar').click(); await tick();
    assert.equal(dialog(r2.root)!.getAttribute('role'), 'dialog');
    assert.equal(byClass(r2.root, 'fm-lvl').length, 1);
  });
  test('SV-5 Downgrade: no valid fit on the hull, no Lower the bar; a capacitor binding (no longer emitted) adds no "Limited by" line', async () => {
    const r = rig(result({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, binding: { code: 'capacitor' }, policy: { gates: [], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' } }));
    const d = await find(r, 'downgrade');
    assert.deepEqual(byClass(d, 'fm-msg')[0]!.children.map((p) => p.textContent), ['No valid fit for Vela Nyx on Gila.']);
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Close']);
  });
  test('SV-6: uncertain shows the effect the engine names as text, the diff and Open draft', async () => {
    const r = rig(result({ status: 'uncertain', uncertain: [{ what: 'ancillary repairer charge use' }, { what: '<b>x</b>' }] }));
    const d = await find(r);
    assert.deepEqual(byClass(d, 'fm-msg')[0]!.children.map((p) => p.textContent), [
      'Uncertain: this fit relies on ancillary repairer charge use, which is not modelled.', 'Uncertain: this fit relies on <b>x</b>, which is not modelled.']);
    assert.equal(d.descendants().some((n) => n.tagName === 'b'), false);
    assert.equal(byClass(d, 'fm-diff').length, 1);
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Close', 'Open draft']);
  });
  test('SV-14: a result whose rule came from the fallback says so (Fix); one from the request does not', async () => {
    const fb = (gates: SolveParams['policy']['gates']) => result({ policy: { gates, baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'fallback' } });
    const r = rig(fb([{ stat: 'dps', atLeast: 98 }, { stat: 'ehp', atLeast: 98 }]));
    const d = await find(r);
    assert.equal(byClass(d, 'fm-small')[0]!.textContent, 'No rule was given, so Fix kept DPS and EHP at 98 % of as flown.');
    const r2 = rig(fb([]));
    const d2 = await find(r2, 'convert', { hull: { typeId: 2, name: 'Vexor' } });
    assert.equal(byClass(d2, 'fm-small')[0]!.textContent, 'No rule was given, so the change is reported and a loss does not stop it.');
  });
});

describe('SW-6: the option "Allow T2 to T1 swaps"', () => {
  test('Fix and Downgrade have no such box and send allowT2toT1: true', async () => {
    for (const kind of ['refit', 'downgrade'] as const) {
      const r = rig(result());
      r.view.open(kind); await tick();
      assert.equal(labels(dialog(r.root)!).includes('Allow T2 to T1 swaps'), false, kind);
      assert.equal(labels(dialog(r.root)!).includes('Allow rig changes'), true, kind);
      btn(r.root, 'Find').click(); await tick();
      assert.equal(r.calls[0]!.policy.allowT2toT1, true, kind);
    }
  });
  test('Downgrade has the options of Fix and no tolerance field; it gates nothing', async () => {
    const r = rig(result());
    r.view.open('downgrade'); await tick();
    assert.equal(byClass(r.root, 'fm-lvl').length, 0);
    btn(r.root, 'Find').click(); await tick();
    assert.deepEqual(r.calls[0]!.policy.gates, []);
  });
  test('Convert keeps the box with the hint, sends its value and the target hull', async () => {
    const r = rig(result());
    r.view.open('convert', { hull: { typeId: 2, name: 'Vexor' } }); await tick();
    const d = dialog(r.root)!;
    assert.equal(texts(d, 'h2')[0], 'Convert for Vela Nyx');
    assert.equal(byClass(d, 'fm-small')[0]!.textContent, 'Vexor · Shield Gila v3 · skills Vela Nyx · as of 14:02');
    assert.deepEqual(labels(d), ['As Vela Nyx flies it now', 'As designed (all skills V)', 'Allow T2 to T1 swaps', 'Allow rig changes']);
    assert.equal(texts(d, 'legend').join('|'), 'Report against|Options');
    const hints = byClass(d, 'fm-hint').map((n) => n.textContent);
    assert.ok(hints.includes('Each draft reports its change against as flown; a loss does not stop a conversion.'));
    assert.ok(hints.includes('Off: Convert tries to keep Tech II modules first. It may still swap to Tech I when that gives a better fit.'));
    const off = byClass(d, 'fm-hint').find((n) => n.textContent.startsWith('Off:'))!;
    assert.equal(off.hidden, true, 'the box is checked by default: the "Off:" hint is not shown (126)');
    byClass(d, 'fm-opt').find((n) => n.textContent === 'Allow T2 to T1 swaps')!.querySelector('input')!.click();
    assert.equal(off.hidden, false, 'unchecked: the hint describes it');
    byClass(d, 'fm-opt').find((n) => n.textContent === 'As designed (all skills V)')!.querySelector('input')!.click();
    assert.ok(byClass(d, 'fm-hint').map((n) => n.textContent).includes('Each draft reports its change against as designed; a loss does not stop a conversion.'));
    btn(d, 'Find').click(); await tick();
    assert.equal(r.calls[0]!.kind, 'convert'); assert.deepEqual(r.calls[0]!.target, { hullTypeId: 2 });
    assert.deepEqual(r.calls[0]!.policy, { gates: [], baseline: 'designed', allowT2toT1: false, allowRigChanges: false, from: 'request' });
  });
  test('Convert without a target hull does not open', async () => {
    const r = rig(result());
    r.view.open('convert'); await tick();
    assert.equal(dialog(r.root), undefined);
  });
});

describe('SV-5 "Limited by" lines, one per binding code (T11.2b)', () => {
  const name = (id: number): string | undefined => NAMES.get(id);
  const B = (b: unknown): FitSolveResult['binding'] => b as FitSolveResult['binding'];
  const cases: Array<[string, unknown, string | null]> = [
    ['skill', { code: 'skill', skill: { typeId: 24, needs: 5, has: 3 } }, 'Limited by Spaceship Command not trained.'],
    ['pg', { code: 'pg', use: { used: 1078, capacity: 1061 }, unit: 'MW' }, 'Limited by powergrid.'],
    ['cpu', { code: 'cpu', use: { used: 400, capacity: 380 }, unit: 'tf' }, 'Limited by CPU.'],
    ['calibration', { code: 'calibration', use: { used: 450, capacity: 400 }, unit: 'points' }, 'Limited by calibration.'],
    ['slots', { code: 'slots', use: { used: 9, capacity: 8 } }, "Limited by the hull's slots."],
    ['turrets', { code: 'turrets', use: { used: 5, capacity: 4 } }, 'Limited by turret and launcher hardpoints.'],
    ['launchers', { code: 'launchers', use: { used: 5, capacity: 4 } }, 'Limited by turret and launcher hardpoints.'],
    ['droneBay', { code: 'droneBay', use: { used: 30, capacity: 25 }, unit: 'm3' }, 'Limited by the drone bay.'],
    ['droneBandwidth', { code: 'droneBandwidth', use: { used: 50, capacity: 25 }, unit: 'Mbit/s' }, 'Limited by drone bandwidth.'],
    ['gate dps', { code: 'gate', stat: 'dps', reached: 90, atLeast: 98 }, 'Limited by the DPS you asked to keep. The best fit keeps 90 % of the original. You asked for 98 %.'],
    ['gate ehp, decimals', { code: 'gate', stat: 'ehp', reached: 96.54, atLeast: 98 }, 'Limited by the EHP you asked to keep. The best fit keeps 96.5 % of the original. You asked for 98 %.'],
    ['subsystems', { code: 'subsystems' }, 'Limited by the subsystems. Convert does not choose subsystems for a Tech 3 hull.'],
    ['hullRestriction', { code: 'hullRestriction' }, 'Limited by a fitting rule: this hull cannot use one of the modules.'],
    ['rigSize', { code: 'rigSize' }, 'Limited by a fitting rule: a rig does not match the hull size.'],
    ['groupLimit', { code: 'groupLimit', use: { used: 3, capacity: 2 } }, 'Limited by a fitting rule: too many modules of one kind are fitted.'],
    ['subsystemMissing', { code: 'subsystemMissing' }, 'Limited by a fitting rule: a subsystem slot is empty.'],
    ['subsystemDuplicate', { code: 'subsystemDuplicate' }, 'Limited by a fitting rule: two subsystems of the same kind are fitted.'],
    ['alpha', { code: 'alpha' }, 'Limited by a fitting rule: an Alpha clone cannot use one of the modules.'],
    ['unknownItem', { code: 'unknownItem' }, 'Limited by a fitting rule: an item is not in the current game data.'],
    ['notFittable', { code: 'notFittable' }, 'Limited by a fitting rule: an item cannot go in that slot.'],
    ['charge', { code: 'charge' }, 'Limited by a fitting rule: a charge does not fit its module.'],
    ['engine report word slot', { code: 'slot' }, "Limited by the hull's slots."],
    ['engine report word hardpoint', { code: 'hardpoint' }, 'Limited by turret and launcher hardpoints.'],
    ['engine report word drone_bay', { code: 'drone_bay' }, 'Limited by the drone bay.'],
    ['engine report word drone_bandwidth', { code: 'drone_bandwidth' }, 'Limited by drone bandwidth.'],
    ['an unknown future code', { code: 'warpCore' }, 'Limited by a fitting rule.'],
    ['an unknown code is text, never markup', { code: '<b>x</b>' }, 'Limited by a fitting rule.'],
    ['none', { code: 'none' }, null],
    ['capacitor (removed)', { code: 'capacitor' }, null],
    ['no binding', undefined, null],
    ['skill without a known name', { code: 'skill', skill: { typeId: 999, needs: 5, has: 3 } }, null],
    ['skill without a skill', { code: 'skill' }, null],
    ['gate without figures', { code: 'gate', stat: 'dps' }, null],
    ['gate with an unknown stat', { code: 'gate', stat: 'speed', reached: 1, atLeast: 2 }, null],
    ['not an object', 'pg', null],
  ];
  for (const [label, binding, line] of cases) {
    test(`${label}: ${line ?? 'no line'}`, async () => {
      assert.equal(limitedBy(B(binding), name), line);
      const r = rig(result({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, binding: B(binding) }));
      r.view.open('refit'); await tick(); btn(r.root, 'Find').click(); await tick();
      const ps = byClass(dialog(r.root)!, 'fm-msg')[0]!.children.map((p) => p.textContent);
      assert.deepEqual(ps.filter((x) => x.startsWith('Limited by')), line === null ? [] : [line]);
      assert.equal(ps[0], 'No fit keeps DPS and EHP at 98 % of as flown for Vela Nyx.');
    });
  }
  test('the skill name is resolved by the one itemInfo call of the result', async () => {
    const r = rig(result({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, binding: B({ code: 'skill', skill: { typeId: 24, needs: 5, has: 3 } }) }));
    r.view.open('refit'); await tick(); btn(r.root, 'Find').click(); await tick();
    assert.ok(byClass(dialog(r.root)!, 'fm-msg')[0]!.children.some((p) => p.textContent === 'Limited by Spaceship Command not trained.'));
  });
});

describe('SV-1 does-not-fit hint (T11.2b)', () => {
  const ev = (violations: unknown[]): Pick<Evaluation, 'violations'> => ({ violations }) as unknown as Pick<Evaluation, 'violations'>;
  test('a resource violation with figures names them, even behind another hard violation', () => {
    assert.equal(nofitHint(ev([{ code: 'slots', severity: 'hard' }, { code: 'cpu', severity: 'hard', use: { used: 400.04, capacity: 380 } }])), '· does not fit (CPU 400 / 380 tf)');
  });
  test('"· does not fit" alone is the last fallback: a hard violation with no figures', () => {
    assert.equal(nofitHint(ev([{ code: 'slots', severity: 'hard' }])), '· does not fit');
    assert.equal(nofitHint(ev([{ code: 'pg', severity: 'hard' }])), '· does not fit');
  });
  test('a soft violation, none, or no evaluation gives no hint', () => {
    assert.equal(nofitHint(ev([{ code: 'pg', severity: 'soft', use: { used: 2, capacity: 1 } }])), null);
    assert.equal(nofitHint(ev([])), null);
    assert.equal(nofitHint(null), null);
  });
});

describe('a solve that could not run (T11.2b)', () => {
  const failing = (e: unknown) => rig(async () => { throw e; });
  test('SV-1 returns with the request as it was and the line where the result would be; Find asks again', async () => {
    const r = failing(Object.assign(new Error('x'), { code: 'timeout' }));
    r.view.open('refit'); await tick();
    const tol = byClass(r.root, 'fm-lvl')[0]!; tol.value = '93'; tol.dispatch('input');
    btn(r.root, 'Find').click(); await tick();
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('role'), 'dialog');
    const msg = byClass(d, 'fm-msg');
    assert.equal(msg.length, 1);
    assert.deepEqual(msg[0]!.children.map((p) => p.textContent), ['The solver could not run (timeout). Try again.']);
    assert.equal(msg[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(byClass(d, 'fm-dlg-b')[0]!.children[0], msg[0]);
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Cancel', 'Find']);
    assert.equal(byClass(d, 'fm-lvl')[0]!.getAttribute('value'), '93');
    btn(d, 'Find').click(); await tick();
    assert.equal(r.calls.length, 2);
    assert.equal(byClass(dialog(r.root)!, 'fm-msg').length, 1);
  });
  test('an error with no code reads unavailable; the code is text only', async () => {
    const r = failing(new Error('boom'));
    r.view.open('downgrade'); await tick(); btn(r.root, 'Find').click(); await tick();
    assert.equal(byClass(dialog(r.root)!, 'fm-msg')[0]!.children[0]!.textContent, 'The solver could not run (unavailable). Try again.');
    const r2 = failing({ code: '<b>x</b>' });
    r2.view.open('refit'); await tick(); btn(r2.root, 'Find').click(); await tick();
    assert.equal(r2.root.descendants().some((n) => n.tagName === 'b'), false);
  });
  test('Convert shows it too, and a success after a failure shows no error line', async () => {
    let n = 0;
    const r = rig(async () => { if (n++ === 0) throw Object.assign(new Error('x'), { code: 'unavailable' }); return result(); });
    r.view.open('convert', { hull: { typeId: 2, name: 'Vexor' } }); await tick(); btn(r.root, 'Find').click(); await tick();
    assert.equal(byClass(dialog(r.root)!, 'fm-msg')[0]!.children[0]!.textContent, 'The solver could not run (unavailable). Try again.');
    btn(r.root, 'Find').click(); await tick();
    assert.equal(byClass(dialog(r.root)!, 'fm-msg').length, 0);
    assert.ok(byClass(dialog(r.root)!, 'fm-diff').length === 1);
  });
  test('Cancel during the search, then a late failure draws nothing', async () => {
    let fail!: () => void;
    const r = rig(() => new Promise<FitSolveResult>((_ok, no) => { fail = () => no(new Error('late')); }));
    r.view.open('refit'); await tick(); btn(r.root, 'Find').click(); await tick();
    btn(dialog(r.root)!, 'Cancel').click(); fail(); await tick();
    assert.equal(dialog(r.root), undefined);
  });
});

describe('Downgrade SV-1 as drawn on board SW-7a (T11.2b)', () => {
  test('title, first line, baseline choice, both baselines, only the rig option, Cancel and Find', async () => {
    const r = rig(result());
    r.view.open('downgrade'); await tick();
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('aria-label'), 'Downgrade to what Vela Nyx can use');
    assert.equal(byClass(d, 'fm-small')[0]!.textContent, 'Gila · Shield Gila v3 · skills Vela Nyx · as of 14:02');
    assert.equal(texts(d, 'legend').join('|'), 'Baseline|Options');
    assert.deepEqual(labels(d), ['As Vela Nyx flies it now', 'As designed (all skills V)', 'Allow rig changes']);
    assert.equal(byClass(d, 'fm-hint').length, 1);
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Cancel', 'Find']);
  });
});

describe('T11.2a warning lines', () => {
  const name = (id: number): string | undefined => NAMES.get(id);
  const lineTexts = (ws: FitSolveWarning[]): string[] => warningLines(ws, name).map((l) => `${l.mark} ${l.text}`);
  const OFF = "! Hakim's Modified Heavy Missile Launcher is an Officer module. Officer modules cost far more than the other variants.";
  const CAP = '! The capacitor is stable at 62 %. The original fit is stable at 71 %.';

  test('none: no lines, and the result draws no list element', async () => {
    assert.deepEqual(lineTexts([]), []);
    const r = rig(result({ warnings: [] }));
    r.view.open('refit'); await tick(); btn(r.root, 'Find').click(); await tick();
    assert.equal(byClass(r.root, 'fm-warns').length, 0);
    assert.equal(r.root.descendants().filter((n) => n.tagName === 'ul').filter((n) => n.classNames().includes('fm-lines')).length, 0);
  });
  test('officer: one line per warning, in order, the engine sentence verbatim', () => {
    assert.deepEqual(lineTexts([officer(), officer('Amarr Navy Ship Officer')]), [OFF, '! Amarr Navy Ship Officer is an Officer module. Officer modules cost far more than the other variants.']);
  });
  test('capacitor: 0, 1 and 3 train lines; the level is a Roman numeral; the skill name comes from the type id', () => {
    assert.deepEqual(lineTexts([cap([])]), [CAP]);
    assert.deepEqual(lineTexts([cap([[21, 5]])]), [CAP, '→ Train Capacitor Management to V to improve the capacitor.']);
    assert.deepEqual(lineTexts([cap([[21, 5], [22, 4], [23, 3]])]), [CAP, '→ Train Capacitor Management to V to improve the capacitor.', '→ Train Capacitor Systems Operation to IV to improve the capacitor.', '→ Train Advanced Weapon Upgrades to III to improve the capacitor.']);
  });
  test('capacitor: at most 3 train lines; a skill with no known name is dropped, never shown as an id', () => {
    assert.equal(warningLines([cap([[21, 5], [22, 5], [23, 5], [24, 5]])], name).length, 4);       // the warning + 3
    const lines = lineTexts([cap([[999, 5], [21, 2]])]);
    assert.deepEqual(lines, [CAP, '→ Train Capacitor Management to II to improve the capacitor.']);
    assert.equal(lines.some((l) => l.includes('999')), false);
  });
  test('both together: Officer lines first, the capacitor line, then its train lines, in the engine order', () => {
    assert.deepEqual(lineTexts([officer(), cap([[21, 5], [23, 5]])]), [OFF, CAP, '→ Train Capacitor Management to V to improve the capacitor.', '→ Train Advanced Weapon Upgrades to V to improve the capacitor.']);
  });
  test('unknown codes and entries without a sentence are skipped', () => {
    assert.deepEqual(lineTexts([{ code: 'other', message: 'x' } as never, { code: 'officer', message: '' } as never, null as never]), []);
    assert.deepEqual(warningLines(undefined, name), []);
  });
  test('the result dialog draws the list between the summary and the diff, in plain content after the only status', async () => {
    const r = rig(result({ warnings: [officer(), cap([[21, 5]])] }));
    r.view.open('refit'); await tick(); btn(r.root, 'Find').click(); await tick();
    const d = dialog(r.root)!;
    assert.equal(byRole(d, 'status').length, 1);
    const list = byClass(d, 'fm-warns')[0]!;
    assert.equal(list.classNames().includes('fm-lines'), true);
    assert.deepEqual(list.children.map((li) => `${li.children[0]!.textContent} ${li.children[1]!.textContent}`), [OFF, CAP, '→ Train Capacitor Management to V to improve the capacitor.']);
    assert.ok(list.children.every((li) => li.children[0]!.getAttribute('aria-hidden') === 'true' && li.children[1]!.getAttribute('dir') === 'auto'));
    const kids = byClass(d, 'fm-dlg-b')[0]!.children;
    const at = (n: FakeNode): number => kids.indexOf(n);
    assert.ok(at(byRole(d, 'status')[0]!) < at(list) && at(list) < at(byClass(d, 'fm-diff')[0]!));
  });
  test('Downgrade and Convert show the same block under their own titles', async () => {
    const r = rig(result({ warnings: [officer()] }));
    r.view.open('convert', { hull: { typeId: 2, name: 'Vexor' } }); await tick(); btn(r.root, 'Find').click(); await tick();
    assert.equal(byClass(dialog(r.root)!, 'fm-warns')[0]!.children.length, 1);
  });
  test('a no-candidate result still lists its warnings', async () => {
    const r = rig(result({ status: 'no_candidate', fit: undefined, result: undefined, changes: [], warnings: [cap([[21, 5]])] }));
    r.view.open('refit'); await tick(); btn(r.root, 'Find').click(); await tick();
    assert.equal(byClass(dialog(r.root)!, 'fm-warns')[0]!.children.length, 2);
  });
  test('engine text is text only: no markup, no element from it, bidi controls gone', async () => {
    const evil = '<img src=x onerror=alert(1)><b>bold</b> ‮evil';
    const r = rig(result({ warnings: [{ code: 'officer', group: 'high', index: 0, typeId: 1, message: evil }, cap([[21, 5]], `<script>alert(1)</script>${evil}`)] }));
    r.view.open('refit'); await tick(); btn(r.root, 'Find').click(); await tick();
    const d = dialog(r.root)!;
    const list = byClass(d, 'fm-warns')[0]!;
    assert.equal(list.descendants().some((n) => ['img', 'b', 'script'].includes(n.tagName)), false);
    const first = list.children[0]!.children[1]!;
    assert.equal(first.textContent, '<img src=x onerror=alert(1)><b>bold</b> evil');
    assert.equal(first.getAttribute('dir'), 'auto');
    assert.equal(list.children[1]!.children[1]!.textContent.startsWith('<script>alert(1)</script><img'), true);
    assert.equal(d.descendants().some((n) => ['img', 'script'].includes(n.tagName)), false);
  });
  test('warningList (the DK-3 card block) draws the marks and sentences as text', () => {
    const { doc } = makeDom();
    const ul = warningList(asDoc(doc), [{ mark: '!', text: '<i>x</i>' }, { mark: '→', text: 'Train A to V to improve the capacitor.' }]) as unknown as FakeNode;
    assert.deepEqual(ul.children.map((li) => li.textContent), ['!<i>x</i>', '→Train A to V to improve the capacitor.']);
    assert.equal(ul.descendants().filter((n) => n.tagName === 'i').length, 2);
  });
});

describe('entry points on the editor toolbar (13.1)', () => {
  test('the shown character gives "Fix for {name}" and "Downgrade to what {name} can use"; none gives neither; a click opens that dialog', async () => {
    const r = await realRig();
    await r.app.editor()!.openText('[Rifter, Test]\nGyrostabilizer II\n\n\n\n\n\n');
    const opened: string[] = []; let who: { name: string } | null = null;
    const v = mountEditor(asDoc(r.doc), asEl(r.root), r.app, { solver: { target: () => who, open: (k) => { opened.push(k); } } });
    await tick();
    const tools = (): string[] => byClass(r.root, 'fm-ed-tools')[0]!.children.map((b) => b.textContent);
    assert.equal(tools().some((x) => /^Fix|^Downgrade/.test(x)), false);
    v.destroy();
    who = { name: 'Vela Nyx' };
    const v2 = mountEditor(asDoc(r.doc), asEl(r.root), r.app, { solver: { target: () => who, open: (k) => { opened.push(k); } } });
    await tick();
    assert.deepEqual(tools().slice(0, 2), [t('fm.sv.title.fix', { name: 'Vela Nyx' }), t('fm.sv.title.downgrade', { name: 'Vela Nyx' })]);
    byClass(r.root, 'fm-ed-tools')[0]!.children[0]!.click(); byClass(r.root, 'fm-ed-tools')[0]!.children[1]!.click();
    assert.deepEqual(opened, ['refit', 'downgrade']);
    v2.destroy();
  });
  test('Editor.adoptFit makes a new draft from the open fit and leaves the source as it was', async () => {
    const r = await realRig();
    const e = r.app.editor()!;
    await e.openText('[Rifter, Test]\nGyrostabilizer II\n\n\n\n\n\n');
    const before = e.doc()!;
    const swapped = { ...before.fit, modules: [] } as EngineFit;
    const res = await e.adoptFit(swapped);
    assert.equal(res.ok, true);
    await e.flush(); await e.settled();
    assert.deepEqual(e.doc()!.fit.modules, []);
    // a stored fit: a NEW draft row, the source row stays
    e.newFit(1, 'Source');
    const srcId = e.doc()!.rowId;
    await e.settled();
    const res2 = await e.adoptFit(swapped);
    assert.equal(res2.ok, true);
    await e.flush(); await e.settled();
    assert.notEqual(e.doc()!.rowId, srcId);
    assert.equal(e.doc()!.source, 'draft');
  });
  test('adoptFit on another hull: the stored row and its body both name the target hull (FM-I2, Fable review 2026-11-10)', async () => {
    const r = await realRig();
    const e = r.app.editor()!;
    await e.openText('[Rifter, Test]\nGyrostabilizer II\n\n\n\n\n\n');
    e.newFit(587, 'Source');
    await e.settled();
    const srcId = e.doc()!.rowId;
    const res = await e.adoptFit({ hullTypeId: 670, modules: [], drones: [], cargo: [], implants: [] } as unknown as EngineFit);
    assert.equal(res.ok, true);
    await e.flush(); await e.settled();
    const id = e.doc()!.rowId;
    assert.notEqual(id, srcId);
    const stored = (await r.store().rows({ root: 'local', limit: 100 })).rows.find((x) => x.id === id)!;
    const body = (await r.store().body(id))!;
    assert.equal(body.fit.hullTypeId, 670);
    assert.equal(stored.hullTypeId, 670);
    assert.equal(stored.hullName, 'Capsule');
  });
});
