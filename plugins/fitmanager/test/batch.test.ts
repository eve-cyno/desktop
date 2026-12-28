// Batch Convert. Start: the target hulls (picked, or every hull the character can fly, by class), the estimate from info(), the job spec, the
// progress counts by outcome from jobStatus, and Cancel. Results: the results folder, drafts made page by page, the `runs` keys written before each page is
// acknowledged, the expired / lost / not_found mapping, and the warning rows. Fake DOM; a stub engine for the exact figures and a scripted engine for the jobs.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from './boards.js';
import { byClass, byName, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import type { EngineFit, FitJobResult, FitJobState, FitSolveWarning, SkillInput } from '../src/engine/types.js';
import {
  batchPolicy, byClass as classesOf, pickableHulls, durationText, estimateMs, flyableHulls, jobSpec, loadHulls, progressPct, progressText, setupModel, targetsOf, warningFlags, type BatchSource, type HullRef,
} from '../src/logic/batch.js';
import { characterOfFolder, createRunner, dayOf, openRuns } from '../src/logic/batchrun.js';
import type { Run } from '../src/logic/model.js';
import { t } from '../src/logic/strings.js';
import { mount, POLL_MS, sortRows, type BatchHooks, type BatchView } from '../src/pages/batch-view.js';
import { SKILL } from '../src/engine/faketypes.js';
import { FIT, NOW, counterId, result, runnerOver, solved, type Scripted } from './batchrig.js';
import { backends, makeHostStore } from './harness.js';
import type { LibraryStore } from '../src/store/types.js';
import { createTreeModel } from '../src/logic/tree.js';
import { createFakeEngine, fakeDigestsInFlight } from '../src/engine/fake.js';
import { digestsInFlight } from '../src/logic/inflight.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const asDoc = (d: unknown): Document => d as Document;
const asEl = (n: unknown): HTMLElement => n as HTMLElement;
/** Lets the chain of promises settle. A digest finishes on a worker thread (subtle.digest), so under load a fixed count of turns ends before it does: wait on the in-flight counters, and stop only after two quiet rounds in a row (a continuation can start the next digest). */
const turns = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r)); };
const tick = async (): Promise<void> => {
  await turns(30); await new Promise<void>((r) => setTimeout(r, 20));
  for (let quiet = 0; quiet < 2;) { await turns(30); while (fakeDigestsInFlight() + digestsInFlight() > 0) await turns(1); quiet = fakeDigestsInFlight() + digestsInFlight() === 0 ? quiet + 1 : 0; }
};
const dialog = (root: FakeNode): FakeNode | undefined => byRole(root, 'dialog')[0] ?? byRole(root, 'alertdialog')[0];
const btn = (root: FakeNode, name: string): FakeNode => { const b = byName(root, name).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, name); return b[0]!; };
const chip = (root: FakeNode, name: string): FakeNode => byClass(root, 'fm-fchip').find((n) => n.textContent === name)!;
const pressed = (root: FakeNode): string[] => byClass(root, 'fm-fchip').filter((n) => n.getAttribute('aria-pressed') === 'true').map((n) => n.textContent);
const status = (root: FakeNode): string => byRole(root, 'status').map((n) => n.textContent).join(' | ');

// ---------------------------------------------------------------- the pure side
const HULLS: HullRef[] = [
  { typeId: 626, name: 'Vexor', hullClass: 'Cruiser' }, { typeId: 621, name: 'Caracal', hullClass: 'Cruiser' }, { typeId: 24698, name: 'Drake', hullClass: 'Battlecruiser' },
  { typeId: 24702, name: 'Hurricane', hullClass: 'Battlecruiser' }, { typeId: 24688, name: 'Rokh', hullClass: 'Battleship' }, { typeId: 587, name: 'Rifter', hullClass: 'Frigate' },
];   // real type ids of the fake engine, so a job over them is accepted
const [VEXOR, CARACAL, DRAKE, HURRICANE, ROKH] = HULLS.map((h) => h.typeId) as [number, number, number, number, number];
const INFO = { evalMs: 50, workers: 8, evaluationsPerSolve: { refit: 40, downgrade: 60, convert: 150 }, maxJobMs: 30 * 60_000 };
const stubEngine = (canFly: ReadonlySet<number>, onCall?: (ids: number[]) => void): Pick<BatchHooks['engine'], 'searchItems' | 'canUse'> => ({
  searchItems: async (q) => {
    const from = q.cursor === undefined ? 0 : Number(q.cursor);
    const items = HULLS.slice(from, from + 2).map((h) => ({ typeId: h.typeId, name: h.name, group: h.hullClass, slot: null, metaTier: 1, cpu: 0, pg: 0 }));
    return from + 2 < HULLS.length ? { items, cursor: String(from + 2) } : { items };
  },
  canUse: async (_s, ids) => { onCall?.(ids); return { items: ids.map((typeId) => ({ typeId, ok: canFly.has(typeId), missing: [] })), unknown: [], skillsIgnored: 0 }; },
});

describe('target hulls (13.3)', () => {
  test('the hull list is read page by page', async () => {
    const all = await loadHulls(stubEngine(new Set()));
    assert.deepEqual(all.map((h) => h.name), HULLS.map((h) => h.name));
  });
  test('"every hull {name} can fly": the hulls canUse says ok for, grouped by class, in class order', async () => {
    let asked: number[] = [];
    const flyable = await flyableHulls(stubEngine(new Set([VEXOR, DRAKE, HURRICANE, ROKH]), (ids) => { asked = ids; }), { kind: 'allV' }, HULLS);
    assert.deepEqual(asked, HULLS.map((h) => h.typeId), 'one canUse over the whole list');
    assert.deepEqual(flyable.map((h) => h.name), ['Hurricane', 'Drake', 'Rokh', 'Vexor'].sort((a, b) => {
      const ca = HULLS.find((h) => h.name === a)!.hullClass, cb = HULLS.find((h) => h.name === b)!.hullClass; return ca.localeCompare(cb) || a.localeCompare(b);
    }));
    const groups = classesOf(flyable);
    assert.deepEqual(groups.map((g) => [g.hullClass, g.hulls.map((h) => h.name)]), [['Battlecruiser', ['Drake', 'Hurricane']], ['Battleship', ['Rokh']], ['Cruiser', ['Vexor']]]);
    assert.deepEqual(targetsOf(flyable, new Set(['Battleship', 'Cruiser'])).map((h) => h.name), ['Rokh', 'Vexor']);
    assert.deepEqual(targetsOf(flyable, new Set()), []);
  });
  test('no hull list, no canUse call', async () => {
    let calls = 0;
    assert.deepEqual(await flyableHulls(stubEngine(new Set(), () => { calls++; }), { kind: 'allV' }, []), []);
    assert.equal(calls, 0);
  });
});

describe('the estimate (13.3, SV-7, SV-12)', () => {
  test('pairs x evaluations per solve x evalMs / workers, from info()', () => {
    assert.equal(estimateMs(240, INFO), Math.ceil(240 * 150 * 50 / 8));
    assert.equal(estimateMs(1, { evalMs: 3, workers: 2, evaluationsPerSolve: { refit: 1, downgrade: 1, convert: 5 } }), 8);   // ceil(7.5)
  });
  test('without any of the three figures there is no estimate', () => {
    assert.equal(estimateMs(240, null), null);
    assert.equal(estimateMs(240, { workers: 8, evaluationsPerSolve: INFO.evaluationsPerSolve }), null);
    assert.equal(estimateMs(240, { evalMs: 50, evaluationsPerSolve: INFO.evaluationsPerSolve }), null);
    assert.equal(estimateMs(240, { evalMs: 50, workers: 8 }), null);
    assert.equal(estimateMs(240, { evalMs: 50, workers: 0, evaluationsPerSolve: INFO.evaluationsPerSolve }), null);
  });
  test('the figure is whole minutes up to an hour, at least one, then whole hours', () => {
    assert.equal(durationText(1), '1 min');
    assert.equal(durationText(225_000), '4 min');
    assert.equal(durationText(30 * 60_000), '30 min');
    assert.equal(durationText(330 * 60_000), '6 h');
  });
  test('SV-7 text: 40 fits to 6 hulls is 240 pairs, about 4 min', () => {
    const m = setupModel({ name: 'Vela Nyx', fits: 40, hulls: 6, info: INFO });
    assert.equal(m.text, 'Convert 40 fits for Vela Nyx to 6 hulls: 240 pairs, about 4 min.');
    assert.deepEqual([m.pairs, m.tooLong, m.canStart], [240, false, true]);
  });
  test('singular nouns and thousands separators', () => {
    assert.equal(setupModel({ name: 'V', fits: 1, hulls: 1, info: INFO }).text, 'Convert 1 fit for V to 1 hull: 1 pair, about 1 min.');
    assert.match(setupModel({ name: 'V', fits: 20, hulls: 60, info: { ...INFO, evalMs: 1 } }).text, /: 1,200 pairs, about \d+ min\.$/);
  });
  test('the engine reports no figures: the line has no time, Start is open', () => {
    const m = setupModel({ name: 'V', fits: 2, hulls: 3, info: null });
    assert.equal(m.text, 'Convert 2 fits for V to 3 hulls: 6 pairs.');
    assert.equal(m.canStart, true);
  });
  test('SV-12: over the limit, the text names the estimate and the limit, and Start is closed', () => {
    const m = setupModel({ name: 'V', fits: 26400, hulls: 1, info: { ...INFO, evalMs: 40 } });
    assert.equal(m.tooLong, true); assert.equal(m.canStart, false);
    assert.equal(m.text, `This batch would take about ${durationText(Math.ceil(26400 * 150 * 40 / 8))}; the limit is 30 min. Pick fewer fits or hulls.`);
    assert.match(m.text, /about 6 h; the limit is 30 min\./);
  });
  test('the limit comes from info().maxJobMs, 30 min when absent; exactly the limit still starts', () => {
    const { maxJobMs: _m, ...noMax } = INFO;
    assert.equal(setupModel({ name: 'V', fits: 1, hulls: 1, info: { ...noMax, evalMs: 1000 * 60 * 8 / 150 } }).tooLong, false);
    assert.equal(setupModel({ name: 'V', fits: 1, hulls: 2, info: { ...INFO, evalMs: 60_000 * 8 / 150, maxJobMs: 2 * 60_000 } }).tooLong, false);
    assert.equal(setupModel({ name: 'V', fits: 1, hulls: 3, info: { ...INFO, evalMs: 60_000 * 8 / 150, maxJobMs: 2 * 60_000 } }).tooLong, true);
    assert.match(setupModel({ name: 'V', fits: 1, hulls: 3, info: { ...INFO, evalMs: 60_000 * 8 / 150, maxJobMs: 2 * 60_000 } }).text, /the limit is 2 min/);
  });
});

describe('the request a job starts with', () => {
  const FIT = (hullTypeId: number): EngineFit => ({ hullTypeId, modules: [], drones: [], cargo: [], implants: [] });
  test('Convert gates nothing; the form is the request', () => {
    assert.deepEqual(batchPolicy({ baseline: 'designed', allowT2toT1: false, allowRigChanges: true }), { gates: [], baseline: 'designed', allowT2toT1: false, allowRigChanges: true, from: 'request' });
  });
  test('fits outer, hulls inner; a ref the host would refuse (empty, over 128 bytes, a repeat) is left out', () => {
    const skills: SkillInput = { kind: 'allV' };
    const spec = jobSpec({
      fits: [{ ref: 'a', fit: FIT(1), name: 'A' }, { ref: 'a', fit: FIT(2), name: 'A again' }, { ref: '', fit: FIT(3), name: 'none' }, { ref: 'x'.repeat(129), fit: FIT(3), name: 'long' }, { ref: 'b', fit: FIT(4), name: 'B' }],
      hulls: [10, 11], skills, policy: batchPolicy({ baseline: 'flown', allowT2toT1: true, allowRigChanges: false }),
    });
    assert.equal(spec.kind, 'convert');
    assert.deepEqual(spec.fits.map((f) => f.ref), ['a', 'b']);
    assert.deepEqual(spec.hulls, [10, 11]);
    assert.equal(spec.skills, skills);
  });
});

describe('progress by outcome (SV-8)', () => {
  const counts = { ok: 70, ok_with_downgrades: 11, no_candidate: 15, uncertain: 0 };
  test('"Converting… {done} of {p}. {ok} found, {nc} without a fit."; found counts ok and ok_with_downgrades', () => {
    assert.equal(progressText({ done: 96, total: 240, counts }), 'Converting… 96 of 240. 81 found, 15 without a fit.');
  });
  test('the meter is the whole percent done, 0 to 100', () => {
    assert.equal(progressPct({ done: 96, total: 240 }), 40);
    assert.equal(progressPct({ done: 0, total: 0 }), 0);
    assert.equal(progressPct({ done: 300, total: 240 }), 100);
  });
});


describe('warning flags (SW-4)', () => {
  const off = (m = 'Hakim is an Officer module.'): FitSolveWarning => ({ code: 'officer', group: 'high', index: 0, typeId: 99, message: m });
  const cap = (m = 'The capacitor is stable at 62 %.'): FitSolveWarning => ({ code: 'capacitor', message: m, train: [] });
  test('Officer first, then capacitor, whatever the engine order; none for none', () => {
    assert.deepEqual(warningFlags([cap(), off()]), ['officer', 'capacitor']);
    assert.deepEqual(warningFlags([off(), off()]), ['officer']);
    assert.deepEqual(warningFlags([]), []);
    assert.deepEqual(warningFlags(undefined), []);
  });
  test('an entry without a sentence, an unknown code and a non-object raise no flag', () => {
    assert.deepEqual(warningFlags([off(''), cap('  '), { code: 'other', message: 'x' } as never, null as never]), []);
  });
});

// ---------------------------------------------------------------- the dialog
const FIT_A = FIT(1);   // a hull in no list of the rig: no class of the source is known, so every class starts checked
const SOURCE: BatchSource = { label: 'Kestrel Works doctrines', fits: [{ ref: 'fit-1', fit: FIT_A, name: 'Drake one' }, { ref: 'fit-2', fit: FIT_A, name: 'Drake two' }] };
const ALL = new Set([VEXOR, CARACAL, DRAKE, HURRICANE, ROKH]);

/** The results a job over `SOURCE` x [Caracal, Vexor] would hand out (fits outer, hulls inner), with the status per pair. */
const pairs = (status: (i: number) => FitJobResult['solve']['status'] | FitJobResult['solve'], fits = ['fit-1', 'fit-2'], hulls = [CARACAL, VEXOR]): FitJobResult[] =>
  fits.flatMap((f, fi) => hulls.map((h, hi) => { const i = fi * hulls.length + hi; const s = status(i); return result(f, h, typeof s === 'string' ? solved(s, { changes: i }) : s); }));

async function rig(o: { capsule?: boolean; canFly?: ReadonlySet<number>; info?: Partial<typeof INFO> | null; pilotId?: number; noRecover?: boolean; store?: LibraryStore; fitsGone?: boolean; attachGate?: Promise<void>; pageGate?: Promise<void> } = {}) {
  const { doc, root } = makeDom();
  const store = o.store ?? await makeHostStore();
  const { runner, engine } = runnerOver(store);
  if (o.pageGate !== undefined) { const pages = engine.engine.jobPage; engine.engine.jobPage = async (...a) => { await o.pageGate; return pages(...a); }; }   // the pages come late: a slow store or a long drain
  const stub = stubEngine(o.canFly ?? ALL);
  if (o.capsule === true) {                                // a hull with no slot at all (hullSlots 0) and one that does not say (an engine of an older build)
    const rows = stub.searchItems; const can = stub.canUse;
    stub.searchItems = async (q) => { const r = await rows(q); return q.cursor === undefined ? { ...r, items: [...r.items, { typeId: 670, name: 'Capsule', group: 'Capsule', slot: null, metaTier: 1, cpu: 0, pg: 0, hullSlots: 0 } as never, { typeId: 671, name: 'Odd hull', group: 'Oddball', slot: null, metaTier: 1, cpu: 0, pg: 0 }] } : r; };
    stub.canUse = async (sk, ids, p) => { const r = await can(sk, ids, p); return { ...r, items: r.items.map((i) => (i.typeId === 670 || i.typeId === 671 ? { ...i, ok: true } : i)) }; };
  }
  let tickFn: (() => void) | null = null; let timers = 0;
  const opened: string[] = [];
  const info = async () => ({ version: 'x', sdeVersion: 'x', hashVersion: 0, state: 'ready' as const, engine: { version: 'x', sdeVersion: 'x', hashVersion: 0 }, ...(o.info === null ? {} : { ...INFO, ...o.info }) });
  const hooks: BatchHooks = {
    engine: { info: info as never, searchItems: stub.searchItems, canUse: stub.canUse },
    runner,
    pilot: () => ({ id: o.pilotId ?? 7, name: 'Vela Nyx', label: 'Vela Nyx · as of 14:02', input: { kind: 'allV' } }),
    clock: { setTimeout: (fn) => { timers++; tickFn = fn; return timers; }, clearTimeout: () => { tickFn = null; } },
    openFolder: (id) => { opened.push(id); },
    ...(o.noRecover === true ? {} : {
      recoverable: {
        runs: () => store.runs.list(),
        attach: async (run: Run) => {
          await o.attachGate;
          const folder = (await store.folders.list()).find((f) => f.id === run.folderId);
          return folder === undefined ? null : { folder, fits: o.fitsGone === true ? [] : SOURCE.fits.filter((f) => run.refs.includes(f.ref)), hulls: HULLS };
        },
      },
    }),
  };
  const view: BatchView = mount(asDoc(doc), asEl(root), hooks);
  return {
    root, view, store, engine, opened, hooks,
    fire: async () => { const f = tickFn; tickFn = null; f?.(); await tick(); },
    pending: () => tickFn !== null,
    /** Opens the setup, keeps only the Cruiser class, and presses Start: the hulls are [Caracal, Vexor], so 4 pairs. */
    async startCruisers() {
      view.open(SOURCE); await tick();
      chip(root, 'Every hull Vela Nyx can fly').click(); chip(root, 'Cruiser').click();
      btn(root, 'Start').click(); await tick();
    },
  };
}

describe('11 Convert hull lists drop hulls with no slot (coordinator 2026-11-10)', () => {
  test('loadHulls reads the slot count; pickableHulls drops 0 high+mid+low+rig and keeps hulls that do not say', async () => {
    const eng = { searchItems: async () => ({ items: [
      { typeId: 1, name: 'Capsule', group: 'Capsule', slot: null, metaTier: 1, cpu: 0, pg: 0, hullSlots: 0 }, { typeId: 2, name: 'Rifter', group: 'Frigate', slot: null, metaTier: 1, cpu: 0, pg: 0, hullSlots: 13 },
      { typeId: 3, name: 'Old', group: 'Frigate', slot: null, metaTier: 1, cpu: 0, pg: 0 }] as never }) };
    const all = await loadHulls(eng);
    assert.deepEqual(all.map((h) => [h.name, h.slots]), [['Capsule', 0], ['Rifter', 13], ['Old', undefined]]);
    assert.deepEqual(pickableHulls(all).map((h) => h.name), ['Rifter', 'Old']);
  });
  test('the batch dialog offers no class of slotless hulls and counts none of them', async () => {
    const r = await rig({ capsule: true });
    r.view.open(SOURCE); await tick();
    assert.deepEqual(byClass(r.root, 'fm-fchip').map((n) => n.textContent), ['Every hull Vela Nyx can fly', 'Battlecruiser', 'Battleship', 'Cruiser', 'Oddball']);
    assert.ok(status(r.root).includes('to 6 hulls: 12 pairs'), status(r.root));
  });
});

describe('SV-7 the setup', () => {
  test('opens with the From line, the class chips of the flyable hulls, the report baseline, the options and the estimate', async () => {
    const r = await rig();
    r.view.open(SOURCE); await tick();
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('aria-label'), 'Convert for Vela Nyx');
    assert.ok(d.textContent.includes('From: Kestrel Works doctrines · 2 fits'));
    assert.deepEqual(byClass(d, 'fm-fchip').map((n) => n.textContent), ['Every hull Vela Nyx can fly', 'Battlecruiser', 'Battleship', 'Cruiser']);
    assert.deepEqual(pressed(d), ['Every hull Vela Nyx can fly', 'Battlecruiser', 'Battleship', 'Cruiser'], 'all classes are chosen at first');
    assert.ok(d.textContent.includes('Report against'));
    assert.ok(d.textContent.includes('Each draft reports its change against as flown; a loss does not stop a conversion.'));
    assert.ok(d.textContent.includes('Allow T2 to T1 swaps') && d.textContent.includes('Allow rig changes'));
    assert.ok(status(d).includes('Convert 2 fits for Vela Nyx to 5 hulls: 10 pairs, about 1 min.'), status(d));
    assert.equal(btn(d, 'Start').hasAttribute('disabled'), false);
  });
  test('Convert for many starts with the class of the source fits checked (owner test 2, B3)', async () => {
    const own: BatchSource = { label: 'Vexors', fits: [{ ref: 'fit-1', fit: FIT(VEXOR), name: 'Vexor one' }] };
    const r = await rig();
    r.view.open(own); await tick();
    assert.deepEqual(pressed(r.root), ['Cruiser'], 'Cruiser only; Battlecruiser, Battleship and All are not pressed');
    assert.ok(status(r.root).includes('to 2 hulls: 2 pairs'), status(r.root));
  });
  test('the source class is not flyable: every flyable class starts checked, as before', async () => {
    const r = await rig({ canFly: new Set([DRAKE, ROKH]) });
    r.view.open({ label: 'Vexors', fits: [{ ref: 'fit-1', fit: FIT(VEXOR), name: 'Vexor one' }] }); await tick();
    assert.deepEqual(pressed(r.root), ['Every hull Vela Nyx can fly', 'Battlecruiser', 'Battleship']);
  });
  test('a hull the character cannot fly is not offered; a class with none has no chip', async () => {
    const r = await rig({ canFly: new Set([VEXOR, ROKH]) });
    r.view.open(SOURCE); await tick();
    assert.deepEqual(byClass(r.root, 'fm-fchip').map((n) => n.textContent), ['Every hull Vela Nyx can fly', 'Battleship', 'Cruiser']);
    assert.ok(status(r.root).includes('to 2 hulls: 4 pairs'));
  });
  test('class chips change the target count and the estimate; "every hull" selects or clears them all', async () => {
    const r = await rig();
    r.view.open(SOURCE); await tick();
    chip(r.root, 'Battlecruiser').click();
    assert.deepEqual(pressed(r.root), ['Battleship', 'Cruiser']);
    assert.ok(status(r.root).includes('to 3 hulls: 6 pairs'), status(r.root));
    chip(r.root, 'Every hull Vela Nyx can fly').click();
    assert.deepEqual(pressed(r.root), ['Every hull Vela Nyx can fly', 'Battlecruiser', 'Battleship', 'Cruiser'], 'a partial choice is completed');
    chip(r.root, 'Every hull Vela Nyx can fly').click();
    assert.deepEqual(pressed(r.root), [], 'all chosen is cleared');
    assert.equal(btn(r.root, 'Start').hasAttribute('disabled'), true, 'no hull, no Start');
  });
  test('picked hulls: the targets are exactly those, no canUse filter, one chip each', async () => {
    const r = await rig({ canFly: new Set() });
    r.view.open(SOURCE, { hulls: [HULLS[2]!, HULLS[5]!] }); await tick();
    assert.deepEqual(byClass(r.root, 'fm-fchip').map((n) => n.textContent), ['Drake', 'Rifter']);
    assert.ok(status(r.root).includes('to 2 hulls: 4 pairs'));
    chip(r.root, 'Rifter').click();
    btn(r.root, 'Start').click(); await tick();
    assert.deepEqual(r.engine.starts[0]!.hulls, [DRAKE]);
  });
  test('SV-12: over the limit the alert shows, Start is closed, and no job starts', async () => {
    const r = await rig({ info: { evalMs: 20_000 } });
    r.view.open(SOURCE); await tick();
    const alert = byRole(r.root, 'alert')[0]!;
    assert.match(alert.textContent, /^This batch would take about \d+ (min|h); the limit is 30 min\. Pick fewer fits or hulls\.$/);
    assert.equal(btn(r.root, 'Start').hasAttribute('disabled'), true);
    btn(r.root, 'Start').click(); await tick();
    assert.equal(r.engine.starts.length, 0);
    chip(r.root, 'Every hull Vela Nyx can fly').click();
    chip(r.root, 'Cruiser').click();                       // two hulls, four pairs: under the limit again
    assert.equal(byRole(r.root, 'alert').length, 0, 'fewer hulls under the limit: back to SV-7');
  });
  test('the engine reports no figures: no time in the line, Start still works', async () => {
    const r = await rig({ info: null });
    r.view.open(SOURCE); await tick();
    assert.ok(status(r.root).includes('Convert 2 fits for Vela Nyx to 5 hulls: 10 pairs.'), status(r.root));
    assert.equal(btn(r.root, 'Start').hasAttribute('disabled'), false);
  });
  test('without a shown character the dialog does not open', async () => {
    const r = await rig();
    const { doc, root } = makeDom();
    const view = mount(asDoc(doc), asEl(root), { ...r.hooks, pilot: () => null });
    view.open(SOURCE); await tick();
    assert.equal(dialog(root), undefined);
  });
  test('texts: the dialog writes the label of the source as text only', async () => {
    const r = await rig();
    r.view.open({ ...SOURCE, label: '<b>bold</b> doctrine' }); await tick();
    assert.ok(dialog(r.root)!.textContent.includes('From: <b>bold</b> doctrine'));
    assert.equal(r.root.descendants().filter((n) => n.tagName === 'b').length, 0);
  });
});

describe('start, SV-8 progress and Cancel', () => {
  test('Start sends the convert job: refs, the chosen hulls, the policy of the form; the dialog shows SV-8', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 0);
    r.view.open(SOURCE); await tick();
    chip(r.root, 'Battlecruiser').click(); chip(r.root, 'Battleship').click();
    byClass(r.root, 'fm-opt').find((n) => n.textContent === 'As designed (all skills V)')!.querySelector('input')!.click();
    byClass(r.root, 'fm-opt').find((n) => n.textContent === 'Allow rig changes')!.querySelector('input')!.click();
    btn(r.root, 'Start').click(); await tick();
    const spec = r.engine.starts[0]!;
    assert.equal(spec.kind, 'convert');
    assert.deepEqual(spec.fits.map((f) => f.ref), ['fit-1', 'fit-2']);
    assert.deepEqual(spec.hulls, [CARACAL, VEXOR], 'Cruiser only: Caracal and Vexor, by name');
    assert.deepEqual(spec.policy, { gates: [], baseline: 'designed', allowT2toT1: true, allowRigChanges: true, from: 'request' });
    assert.deepEqual(spec.skills, { kind: 'allV' });
    assert.ok(status(dialog(r.root)!).startsWith('Converting… 0 of 4.'), status(r.root));
    assert.deepEqual(byClass(dialog(r.root)!, 'fm-btn').map((n) => n.textContent), ['Cancel']);
  });
  test('progress follows jobStatus on a timer: the counts by outcome, the meter; the report shows when the job is done', async () => {
    const r = await rig();
    r.engine.next(pairs((i) => (i === 1 ? 'no_candidate' : 'ok')), 'running', 2);
    await r.startCruisers();
    const meter = (): string => byClass(r.root, 'fm-meter')[0]!.querySelector('i')!.style.getPropertyValue('--v-x');
    assert.ok(r.pending(), 'a poll is waiting');
    assert.equal(status(r.root), 'Converting… 2 of 4. 1 found, 1 without a fit.');
    assert.equal(meter(), '0.5');
    assert.equal(byClass(r.root, 'fm-meter')[0]!.querySelector('i')!.style.getPropertyValue('--v'), '', 'the meter is a scaleX bar: no width in percent');
    const bar = byClass(r.root, 'fm-meter')[0]!.querySelector('i')!;
    r.engine.set('job-1', { state: 'running', done: 3 }); await r.fire();
    assert.equal(byClass(r.root, 'fm-meter')[0]!.querySelector('i'), bar, 'the same <i> after the next poll: the bar grows, a rebuilt one would jump');
    assert.equal(bar.style.getPropertyValue('--v-x'), '0.75');
    r.engine.set('job-1', { state: 'done', done: 4 }); await r.fire();
    assert.equal(r.pending(), false, 'the job is done: no more asking');
    assert.ok(status(dialog(r.root)!).startsWith('Done: 3 drafts in \'Conversion results 2026-11-09\', 1 without a fit, 0 uncertain.'), status(r.root));
    assert.equal(POLL_MS, 1000);
  });
  test('FM-batch flake: the progress shows as soon as the status is in, before the pages are read; a Cancel pressed meanwhile ends in the cancelled line and no stale poll draws over it', async () => {
    let open!: () => void; const gate = new Promise<void>((res) => { open = res; });
    const r = await rig({ pageGate: gate });
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    assert.equal(status(r.root), 'Converting… 2 of 4. 2 found, 0 without a fit.', 'the pages are still being read, the counts are already on screen');
    btn(r.root, 'Cancel').click(); await tick();
    open(); await tick();
    assert.equal(r.pending(), false, 'the poll that was reading pages did not start another');
    assert.ok(dialog(r.root)!.textContent.includes('Cancelled after 2 of 4. 2 drafts kept.'), dialog(r.root)!.textContent);
  });
  test('Cancel asks the engine to cancel, stops the poll, keeps the drafts already made and says so (SV-10)', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 3);
    await r.startCruisers();
    btn(r.root, 'Cancel').click(); await tick();
    assert.deepEqual(r.engine.cancels, ['job-1']);
    assert.equal(r.pending(), false, 'the poll timer was cleared');
    assert.ok(dialog(r.root)!.textContent.includes('Cancelled after 3 of 4. 3 drafts kept.'), dialog(r.root)!.textContent);
    const folder = (await r.store.folders.list())[0]!;
    const drafts = (await r.store.rows({ limit: 100 })).rows.filter((x) => x.folderId === folder.id);
    assert.equal(drafts.length, 3, 'the finished pairs stay as drafts');
  });
  test('Cancel in the setup only closes; no job existed', async () => {
    const r = await rig();
    r.view.open(SOURCE); await tick();
    btn(r.root, 'Cancel').click(); await tick();
    assert.equal(dialog(r.root), undefined);
    assert.deepEqual([r.engine.starts.length, r.engine.cancels.length, (await r.store.runs.list()).length], [0, 0, 0]);
  });
  test('a start the engine refuses goes back to the setup with the code (a second job at once is rate_limited)', async () => {
    const r = await rig();
    const orig = r.engine.engine.jobStart;
    r.engine.engine.jobStart = async () => { throw Object.assign(new Error('one job at a time'), { code: 'rate_limited' }); };
    r.view.open(SOURCE); await tick();
    btn(r.root, 'Start').click(); await tick();
    assert.ok(dialog(r.root)!.textContent.includes('The solver could not run (rate_limited). Try again.'));
    assert.equal(btn(r.root, 'Start').hasAttribute('disabled'), false);
    assert.deepEqual([(await r.store.runs.list()).length, (await r.store.folders.list()).length], [0, 0], 'a refused start leaves no run and no folder');
    r.engine.engine.jobStart = orig;
  });
  test('closing the dialog while the start is still in flight cancels the job that comes back', async () => {
    const r = await rig();
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    const orig = r.engine.engine.jobStart;
    r.engine.engine.jobStart = async (spec) => { await gate; return orig(spec); };
    r.view.open(SOURCE); await tick();
    btn(r.root, 'Start').click(); await tick();
    r.view.close();
    release(); await tick();
    assert.deepEqual(r.engine.cancels, ['job-1']);
  });
  test('a status that cannot be read lets the job go and shows the code', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 1);
    await r.startCruisers();
    r.engine.failStatus('unavailable');
    await r.fire();
    assert.ok(dialog(r.root)!.textContent.includes('The solver could not run (unavailable). Try again.'));
    assert.deepEqual(r.engine.cancels, ['job-1']);
  });
});

// ---------------------------------------------------------------- the results side
describe('SV-9 the report, with the warning rows of SW-4', () => {
  const officer = (n = "Hakim's Modified Heavy Missile Launcher"): FitSolveWarning =>
    ({ code: 'officer', group: 'high', index: 0, typeId: 99, message: `${n} is an Officer module. Officer modules cost far more than the other variants.` });
  const cap = (train: Array<[number, number]>, message = 'The capacitor is stable at 62 %. The original fit is stable at 71 %.'): FitSolveWarning =>
    ({ code: 'capacitor', message, train: train.map(([skillTypeId, level]) => ({ skillTypeId, level: level as 5 })) });
  // Skills the fake engine knows by id are looked up through itemInfo; 3314 and 3318 are in its table (see faketypes)
  async function done(results: FitJobResult[]) {
    const r = await rig();
    r.engine.next(results, 'done');
    await r.startCruisers();
    return r;
  }
  const cells = (tr: FakeNode): string[] => tr.descendants().filter((n) => n.tagName === 'td').map((n) => n.textContent);
  const bodyRows = (root: FakeNode): FakeNode[] => root.descendants().filter((n) => n.tagName === 'tr' && n.parentNode?.tagName === 'tbody');

  test('the line, the note naming the baseline, and one row per pair with the outcome badges of 18.0', async () => {
    const r = await done(pairs((i) => [solved('ok', { dps: 500, ehp: 65000 }), solved('ok_with_downgrades', { dps: 458, ehp: 64000, changes: 3 }), solved('uncertain', { dps: 495, ehp: 63000, changes: 2 }), 'no_candidate' as const][i]!));
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('aria-label'), 'Conversion results', 'the dialog is named for the report');
    assert.ok(d.textContent.includes("Done: 2 drafts in 'Conversion results 2026-11-09', 1 without a fit, 1 uncertain."), d.textContent);
    assert.ok(d.textContent.includes('ΔDPS and ΔEHP compare each result with the fit as flown.'));
    const head = d.descendants().filter((n) => n.tagName === 'th').map((n) => n.textContent);
    assert.deepEqual(head, ['Fit', 'Hull', 'Outcome', 'Changes', 'ΔDPS', 'ΔEHP']);
    const rows = bodyRows(d).map(cells);
    assert.equal(rows.length, 4);
    const byFit = new Map(rows.map((c) => [`${c[0]}|${c[1]}`, c]));
    assert.deepEqual(byFit.get('Drake one|Caracal'), ['Drake one', 'Caracal', '✓Found', '0', '±0.0 %', '±0.0 %']);
    assert.equal(byFit.get('Drake one|Vexor')![2], '✓Found', 'SV-4 is removed: the engine never says ok_with_downgrades (ruling 4b); a status that still came would read Found');
    assert.equal(byFit.get('Drake two|Caracal')![2], '!Uncertain');
    assert.deepEqual(byFit.get('Drake two|Vexor'), ['Drake two', 'Vexor', '×No fit', '3', '–', '–']);
  });
  test('ΔDPS and ΔEHP are signed against the baseline of the result, with the real minus', async () => {
    const r = await done(pairs((i) => (i === 0 ? solved('ok', { dps: 450, ehp: 65650 }) : i === 1 ? solved('ok', { dps: 505, ehp: 64350 }) : 'no_candidate')));
    const rows = bodyRows(dialog(r.root)!).map(cells);
    const row = (hull: string): string[] => rows.find((c) => c[1] === hull && c[0] === 'Drake one')!;
    assert.deepEqual(row('Caracal').slice(4), ['−10.0 %', '+1.0 %']);
    assert.deepEqual(row('Vexor').slice(4), ['+1.0 %', '−1.0 %']);
  });
  test('default order is ΔDPS descending, no figure last; a click on a header sorts by it, and again reverses', async () => {
    const r = await done(pairs((i) => [solved('ok', { dps: 450 }), solved('ok', { dps: 520 }), 'no_candidate' as const, solved('ok', { dps: 500 })][i]!));
    const order = (): string[] => bodyRows(dialog(r.root)!).map((tr) => `${cells(tr)[0]}/${cells(tr)[1]}`);
    assert.deepEqual(order(), ['Drake one/Vexor', 'Drake two/Vexor', 'Drake one/Caracal', 'Drake two/Caracal']);
    btn(r.root, 'ΔDPS').click();                                                    // the active column reverses
    assert.deepEqual(order(), ['Drake one/Caracal', 'Drake two/Vexor', 'Drake one/Vexor', 'Drake two/Caracal'], 'ascending, no figure still last');
    assert.equal(btn(r.root, 'ΔDPS').getAttribute('aria-sort'), 'ascending');
    btn(r.root, 'Changes').click();
    assert.equal(btn(r.root, 'Changes').getAttribute('aria-sort'), 'descending');
    assert.equal(btn(r.root, 'ΔDPS').hasAttribute('aria-sort'), false);
  });
  test('sortRows: no figure last either way', () => {
    const row = (changes: number, dpsPct: number | null) => ({ changes, dpsPct, ehpPct: null }) as never;
    const rows = [row(1, null), row(2, -3), row(3, 4)];
    assert.deepEqual(sortRows(rows, { col: 'dps', desc: true }).map((x) => (x as { changes: number }).changes), [3, 2, 1]);
    assert.deepEqual(sortRows(rows, { col: 'dps', desc: false }).map((x) => (x as { changes: number }).changes), [2, 3, 1]);
  });

  test('a result with warnings gets flags in its Outcome cell, Officer first, and a row under it with the lines; a train list is cut at 3', async () => {
    const w = [cap([[SKILL.capacitorManagement, 5], [SKILL.cpuManagement, 5], [SKILL.powerGridManagement, 5], [SKILL.weaponUpgrades, 5]]), officer(), officer("Brokara's Modified Large Shield Extender")];
    const r = await done(pairs((i) => (i === 0 ? solved('ok_with_downgrades', { dps: 458, changes: 3, warnings: w }) : solved('ok', { dps: 470 - i }))));
    const tbody = dialog(r.root)!.descendants().find((n) => n.tagName === 'tbody')!;
    const kids = tbody.childNodes.filter((n) => n.tagName === 'tr');
    const at = kids.findIndex((tr) => cells(tr)[0] === 'Drake one' && cells(tr)[1] === 'Caracal');
    assert.equal(cells(kids[at]!)[2], '✓Found !Officer module !Weaker capacitor');
    const warnRow = kids[at + 1]!;
    assert.ok(warnRow.classNames().includes('is-warns'));
    assert.equal(warnRow.querySelector('td')!.getAttribute('colspan'), '6');
    const lines = warnRow.descendants().filter((n) => n.tagName === 'li').map((n) => n.textContent);
    assert.deepEqual(lines, [                                                          // the engine's order: the capacitor line with its (at most 3) train lines, then the officers
      '!The capacitor is stable at 62 %. The original fit is stable at 71 %.',
      '\u2192Train Capacitor Management to V to improve the capacitor.',
      '\u2192Train CPU Management to V to improve the capacitor.',
      '\u2192Train Power Grid Management to V to improve the capacitor.',
      "!Hakim's Modified Heavy Missile Launcher is an Officer module. Officer modules cost far more than the other variants.",
      "!Brokara's Modified Large Shield Extender is an Officer module. Officer modules cost far more than the other variants.",
    ]);
  });
  test('a result with an empty warning list gets no flag and no row; a no-fit pair never has either', async () => {
    const r = await done(pairs((i) => (i === 0 ? solved('ok', { warnings: [] }) : 'no_candidate')));
    const d = dialog(r.root)!;
    assert.equal(d.descendants().filter((n) => n.classNames().includes('is-warns')).length, 0);
    assert.ok(!d.textContent.includes('Officer module') && !d.textContent.includes('Weaker capacitor'));
  });
  test('a no-fit pair that carries warnings still shows none', async () => {
    const bad = solved('no_candidate', { warnings: [officer()] });
    const r = await done(pairs((i) => (i === 0 ? bad : solved('ok'))));
    const d = dialog(r.root)!;
    assert.equal(d.descendants().filter((n) => n.classNames().includes('is-warns')).length, 0);
  });
  test('sorting moves a row and its warning row together', async () => {
    const r = await done(pairs((i) => (i === 3 ? solved('ok', { dps: 600, warnings: [officer()] }) : solved('ok', { dps: 450 + i }))));
    const tbody = dialog(r.root)!.descendants().find((n) => n.tagName === 'tbody')!;
    const kids = (): FakeNode[] => tbody.childNodes.filter((n) => n.tagName === 'tr');
    const first = kids()[0]!;
    assert.equal(cells(first)[0], 'Drake two'); assert.equal(cells(first)[1], 'Vexor');
    assert.ok(kids()[1]!.classNames().includes('is-warns'), 'the warning row follows the top row');
    btn(r.root, 'ΔDPS').click();
    const k = kids();
    const i = k.findIndex((tr) => cells(tr)[0] === 'Drake two' && cells(tr)[1] === 'Vexor');
    assert.ok(k[i + 1]!.classNames().includes('is-warns'), 'and still follows it after the sort');
    assert.equal(k.filter((tr) => tr.classNames().includes('is-warns')).length, 1);
  });
  test('engine words are text only: a sentence with markup draws no element', async () => {
    const r = await done(pairs((i) => (i === 0 ? solved('ok', { warnings: [officer('<img src=x onerror=1>')] }) : 'no_candidate')));
    const d = dialog(r.root)!;
    assert.ok(d.textContent.includes('<img src=x onerror=1> is an Officer module.'));
    assert.equal(d.descendants().filter((n) => n.tagName === 'img').length, 0);
  });
  test('Open results shows the folder and closes; Close only closes', async () => {
    const r = await done(pairs(() => 'ok'));
    btn(r.root, 'Open results').click(); await tick();
    const folder = (await r.store.folders.list())[0]!;
    assert.deepEqual(r.opened, [folder.id]);
    assert.equal(dialog(r.root), undefined);
    const r2 = await done(pairs(() => 'ok'));
    byClass(r2.root, 'fm-btn').find((n) => n.textContent === 'Close')!.click(); await tick();
    assert.deepEqual(r2.opened, []);
    assert.equal(dialog(r2.root), undefined);
  });
  test('singular: one draft says "1 draft"', async () => {
    const r = await rig();
    r.engine.next([result('fit-1', CARACAL, solved('ok'))], 'done');
    r.view.open({ ...SOURCE, fits: [SOURCE.fits[0]!] }, { hulls: [HULLS[1]!] }); await tick();
    btn(r.root, 'Start').click(); await tick();
    assert.ok(dialog(r.root)!.textContent.includes("Done: 1 draft in 'Conversion results 2026-11-09', 0 without a fit, 0 uncertain."), dialog(r.root)!.textContent);
  });
});

// ---------------------------------------------------------------- the runner: folder, drafts, runs keys, the mapping
const CARACAL_REF = HULLS[1]!; const VEXOR_REF = HULLS[0]!;
const refsOf = (n: number): string[] => Array.from({ length: n }, (_v, i) => `fit-${i + 1}`);
const fitsOf = (refs: string[]) => refs.map((ref) => ({ ref, fit: FIT_A, name: `Name of ${ref}` }));
const FORM = { baseline: 'flown' as const, allowT2toT1: true, allowRigChanges: false };
const draftsIn = async (s: LibraryStore, folderId: string) => (await s.rows({ limit: 500 })).rows.filter((r) => r.folderId === folderId);
/** A new runner object over the stored run (the page restarted) and the same engine. */
async function reattach(s: LibraryStore, engine: Scripted, refs: string[]) {
  const runner = createRunner({ engine: engine.engine, store: s, now: () => NOW, newId: counterId });
  const row = (await s.runs.get('job-1'))!; const folder = (await s.folders.list())[0]!;
  return runner.attach(row, folder, fitsOf(refs), [CARACAL_REF, VEXOR_REF]);
}

for (const [name, make] of backends) {
  describe(`batch runs: ${name}`, () => {
    async function started(s: LibraryStore, refs: string[], results: FitJobResult[], state: FitJobState = 'done') {
      const { runner, engine } = runnerOver(s);
      engine.next(results, state);
      const run = await runner.begin({ characterId: 7, skills: { kind: 'allV' }, form: FORM, fits: fitsOf(refs), hulls: [CARACAL_REF, VEXOR_REF] });
      return { runner, engine, run };
    }
    const all = (refs: string[], status: Parameters<typeof solved>[0] = 'ok'): FitJobResult[] => refs.flatMap((r) => [CARACAL, VEXOR].map((h) => result(r, h, solved(status, { changes: 1 }))));

    test('A: closing a run that put no draft in its results folder removes the empty folder; a folder with drafts stays', async () => {
      const s = await make(); const refs = refsOf(2);
      const none = await started(s, refs, all(refs, 'no_candidate'), 'cancelled');
      await none.run.drain(); assert.equal((await s.folders.list()).length, 1);
      await none.run.close();
      assert.deepEqual(await s.folders.list(), [], 'no draft landed: the folder is gone');
      const some = await started(s, refs, all(refs));
      await some.run.drain(); await some.run.close();
      assert.equal((await s.folders.list()).length, 1, 'drafts are in it: it stays');
    });
    test('a second run on the same day and the same name gets "(2)", a third "(3)"; an existing folder is never reused, across runs (coordinator 2026-11-10)', async () => {
      const s = await make(); const refs = refsOf(2);
      const a = await started(s, refs, all(refs)); await a.run.drain();
      const b = await started(s, refs, all(refs));
      assert.equal(a.run.folder.name, 'Conversion results 2026-11-09');
      assert.equal(b.run.folder.name, 'Conversion results 2026-11-09 (2)');
      const c = await started(s, refs, all(refs));
      assert.equal(c.run.folder.name, 'Conversion results 2026-11-09 (3)');
      assert.equal(new Set([a.run.folder.id, b.run.folder.id, c.run.folder.id]).size, 3);
      assert.deepEqual((await s.folders.list()).map((f) => f.name).sort(), ['Conversion results 2026-11-09', 'Conversion results 2026-11-09 (2)', 'Conversion results 2026-11-09 (3)']);
    });
    test('begin: the job starts, a NULL-owner folder "Conversion results {date}" and the owned run row are written', async () => {
      const s = await make(); const refs = refsOf(2);
      const { run, engine } = await started(s, refs, all(refs));
      assert.equal(engine.starts.length, 1);
      assert.equal(run.folder.name, `Conversion results ${dayOf(NOW)}`);
      assert.equal(run.folder.name, 'Conversion results 2026-11-09');
      assert.deepEqual((await s.folders.list()).map((f) => f.name), ['Conversion results 2026-11-09']);
      const row = (await s.runs.get('job-1'))!;
      assert.deepEqual(Object.keys(row).sort(), ['characterId', 'folderId', 'hulls', 'id', 'jobId', 'policy', 'read', 'refs']);
      assert.deepEqual([row.characterId, row.folderId, row.refs, row.hulls, row.read], [7, run.folder.id, refs, [CARACAL, VEXOR], []]);
      assert.deepEqual(row.policy, FORM);
    });
    test('pages become drafts as they are read; each key is in `runs` before the page is acknowledged', async () => {
      const s = await make(); const refs = refsOf(60);                           // 120 pairs: pages of 50, 50, 20
      const { run, engine } = await started(s, refs, all(refs));
      assert.equal(await run.drain(), 120);
      assert.deepEqual(engine.pages.map((p) => p.cursor), [undefined, 'c50', 'c100', 'c120']);
      for (const p of engine.pages) { const n = p.cursor === undefined ? 0 : Number(p.cursor.slice(1)); assert.ok(p.readKeys >= n, `cursor ${p.cursor} named with only ${p.readKeys} keys written`); }
      const drafts = await draftsIn(s, run.folder.id);
      assert.equal(drafts.length, 120);
      assert.equal(new Set(drafts.map((d) => d.id)).size, 120);
      for (const d of drafts.slice(0, 5)) {
        assert.equal(d.kind, 'draft'); assert.equal(d.root, 'local'); assert.equal(d.provenance.source, 'batch');
        const body = (await s.body(d.id))!;
        assert.deepEqual(Object.keys(body).sort(), ['baseChanged', 'comments', 'derivedFrom', 'description', 'fit', 'id', 'name', 'reason', 'unresolved']);
        assert.equal((body as { reason: string }).reason, 'batch');
      }
      assert.equal((await s.runs.get('job-1'))!.read.length, 120);
      assert.equal(run.tally().drafts, 120);
    });
    test('pairs with no draft (no_candidate, uncertain without a fit) are recorded as read all the same', async () => {
      const s = await make(); const refs = refsOf(2);
      const res = [result('fit-1', CARACAL, solved('ok')), result('fit-1', VEXOR, solved('no_candidate')), result('fit-2', CARACAL, { ...solved('uncertain'), fit: undefined, result: undefined } as never), result('fit-2', VEXOR, solved('uncertain'))];
      const { run } = await started(s, refs, res);
      await run.drain();
      assert.equal((await s.runs.get('job-1'))!.read.length, 4);
      assert.deepEqual(run.unread(), []);
      assert.equal((await draftsIn(s, run.folder.id)).length, 1, 'only an ok pair has a draft');
      assert.deepEqual(run.tally(), { drafts: 1, noFit: 1, uncertain: 2 });
    });
    test('an unacknowledged page served again makes no second draft (the keys were written, the acknowledgement was lost)', async () => {
      const s = await make(); const refs = refsOf(30);                           // 60 pairs: pages of 50 and 10
      const { run, engine } = await started(s, refs, all(refs));
      const real = engine.engine.jobPage; let calls = 0;
      engine.engine.jobPage = async (...a) => { if (++calls === 2) throw Object.assign(new Error('engine gone'), { code: 'unavailable' }); return real(...a); };
      await assert.rejects(run.drain(), /engine gone/);
      assert.equal((await draftsIn(s, run.folder.id)).length, 50, 'page 1 became drafts');
      assert.equal((await s.runs.get('job-1'))!.read.length, 50, 'and its keys are in runs');
      engine.engine.jobPage = real;                                               // the page restarted; the engine serves page 1 again: it was never acknowledged
      const puts: number[] = []; const realPut = s.put.bind(s);
      s.put = async (entries) => { puts.push(entries.length); return realPut(entries); };
      await (await reattach(s, engine, refs)).drain();
      assert.deepEqual(puts, [10], 'only the ten pairs of page 2 were put; page 1 was skipped by its keys');
      const drafts = await draftsIn(s, run.folder.id);
      assert.equal(drafts.length, 60, 'every pair once');
      assert.equal(new Set(drafts.map((d) => (d.provenance.ref as { runId: string }).runId)).size, 60);
    });
    test('a key write that failed after the drafts were made: served again, the store links the draft it has (no second one)', async () => {
      const s = await make(); const refs = refsOf(3);
      const { run } = await started(s, refs, all(refs));
      const real = s.runs.put.bind(s.runs); let fail = true;
      s.runs.put = async (v, o) => { if (fail) { fail = false; throw new Error('store busy'); } return real(v, o); };
      await assert.rejects(run.drain(), /store busy/);
      assert.equal((await s.runs.get('job-1'))!.read.length, 0, 'no key was written');
      await run.drain();
      assert.equal((await draftsIn(s, run.folder.id)).length, 6, 'one draft per pair, not twelve');
      assert.equal((await s.runs.get('job-1'))!.read.length, 6);
    });
    test('endedAt is written once seen, and never an outcome, status, number or count', async () => {
      const s = await make(); const refs = refsOf(2);
      const { run } = await started(s, refs, all(refs));
      assert.equal((await run.standing()).kind, 'done');
      const row = (await s.runs.get('job-1'))!;
      assert.equal(row.endedAt, NOW.getTime());
      assert.deepEqual(Object.keys(row).sort(), ['characterId', 'endedAt', 'folderId', 'hulls', 'id', 'jobId', 'policy', 'read', 'refs']);
      assert.ok(row.read.every((k) => Array.isArray(k) && k.length === 2 && typeof k[0] === 'string' && typeof k[1] === 'number'));
    });

    // ---- the answer mapping: expired, lost, not_found
    async function twoOfFour(s: LibraryStore) {
      const refs = refsOf(2);
      const res = all(refs);
      const { runner, engine, run } = await started(s, refs, res, 'running');
      engine.set('job-1', { done: 2 });
      await run.drain();                                                              // pairs 1 and 2 read, 3 and 4 not
      return { runner, engine, run, refs, res };
    }
    test('expired: SV-13 with the tombstone\'s unread count; Run them again re-runs only the pairs not read', async () => {
      const s = await make(); const { engine, run, refs } = await twoOfFour(s);
      engine.set('job-1', { state: 'expired', unread: 2, endedAt: NOW.getTime() });
      assert.deepEqual(await run.standing(), { kind: 'expired', unread: 2 });
      engine.next(all(refs).slice(2), 'done');
      await run.again({ kind: 'allV' }, fitsOf(refs));
      const spec = engine.starts[1]!;
      assert.deepEqual(spec.fits.map((f) => f.ref), ['fit-2'], 'fit-1 had both pairs read');
      assert.deepEqual(spec.hulls, [CARACAL, VEXOR]);
      assert.equal((await s.runs.get('job-1'))!.jobId, 'job-2', 'the run row follows the new job and keeps its id');
      assert.equal((await s.runs.get('job-1'))!.endedAt, undefined);
    });
    test('lost: SV-11 with the pairs read so far; Resume re-runs the pairs not read, and the ones read make no second draft', async () => {
      const s = await make(); const { engine, run, refs, res } = await twoOfFour(s);
      engine.set('job-1', { state: 'lost' });
      assert.deepEqual(await run.standing(), { kind: 'lost', done: 2, total: 4 });
      engine.next(res, 'done');                                                       // a sloppy engine that serves every pair again
      await run.again({ kind: 'allV' }, fitsOf(refs));
      await run.drain();
      assert.equal((await draftsIn(s, run.folder.id)).length, 4, 'four pairs, four drafts');
      assert.equal((await s.runs.get('job-1'))!.read.length, 4);
    });
    test('a rectangle is not assumed: the pairs not read are covered by the fits and hulls that still have one', async () => {
      const s = await make(); const refs = refsOf(2);
      const res = [result('fit-1', CARACAL, solved('ok')), result('fit-2', VEXOR, solved('ok'))];
      const { engine, run } = await started(s, refs, res, 'running');
      engine.set('job-1', { done: 2 }); await run.drain();
      engine.set('job-1', { state: 'lost' });
      engine.next([], 'done');
      await run.again({ kind: 'allV' }, fitsOf(refs));
      assert.deepEqual(engine.starts[1]!.fits.map((f) => f.ref), ['fit-1', 'fit-2']);
      assert.deepEqual([...engine.starts[1]!.hulls].sort(), [CARACAL, VEXOR].sort());
      assert.deepEqual(run.unread().map(([r, h]) => `${r}/${h}`).sort(), [`fit-1/${VEXOR}`, `fit-2/${CARACAL}`].sort());
    });
    test('not_found with endedAt unset (the app restarted, the engine is new): SV-11', async () => {
      const s = await make(); const { engine, run } = await twoOfFour(s);
      engine.forgetAll();
      assert.deepEqual(await run.standing(), { kind: 'lost', done: 2, total: 4 });
    });
    test('not_found with endedAt set: SV-13 with the pairs minus the ones read', async () => {
      const s = await make(); const refs = refsOf(3);
      const { engine, run } = await started(s, refs, all(refs).slice(0, 4), 'done');
      assert.equal((await run.standing()).kind, 'done');                              // drains 4 of 6 and records endedAt
      assert.notEqual((await s.runs.get('job-1'))!.endedAt, undefined);
      engine.forgetAll();
      assert.deepEqual(await run.standing(), { kind: 'expired', unread: 2 });
    });
    test('a status error that is not not_found is thrown, not mapped', async () => {
      const s = await make(); const { engine, run } = await twoOfFour(s);
      engine.failStatus('unavailable');
      await assert.rejects(run.standing(), /status failed/);
    });
    test('openRuns lists the runs that still have pairs to read; a finished run is not offered again', async () => {
      const s = await make(); const { run, engine } = await twoOfFour(s);
      assert.deepEqual(openRuns(await s.runs.list()).map((r) => r.id), ['job-1']);
      engine.set('job-1', { done: 4 });
      await run.drain();
      assert.deepEqual(openRuns(await s.runs.list()), [], 'every pair read: nothing to offer');
    });
    test('T11.3 (1) (2): the tree shows "Conversion results {date} · {character}" with the count of its drafts; the name is joined at display time and never stored', async () => {
      const s = await make(); const refs = refsOf(2);
      const { run } = await started(s, refs, all(refs));
      await run.drain();
      const tree = async (): Promise<ReturnType<typeof createTreeModel>> => {
        const m = createTreeModel({ store: s, characters: [{ id: 7, name: 'Vela Nyx' }], runs: () => s.runs.list(), now: () => NOW });
        await m.init(); return m;
      };
      let m = await tree();
      const key = `folder:${run.folder.id}`;
      assert.equal(m.node(key)?.label, undefined, 'not revealed before Local is opened');
      await m.expand('root:local');
      assert.equal(m.node(key)!.label, 'Conversion results 2026-11-09 · Vela Nyx');
      assert.equal(m.node(key)!.count, 4, 'the drafts of the folder are counted (2 fits x 2 hulls)');
      assert.equal(m.node('folder:@drafts')!.count, 0, 'and do not sit in Drafts too (owner test 3 U4)');
      const draft = (await draftsIn(s, run.folder.id))[0]!;
      assert.equal(await m.reveal(draft), `fit:${draft.id}`, 'Show in library of a batch draft opens its results folder');
      assert.equal(m.node(`fit:${draft.id}`)!.parentKey, key);
      assert.equal(m.node('folder:@drafts')!.count, 0);
      assert.equal((await s.folders.get(run.folder.id))!.name, 'Conversion results 2026-11-09', 'the stored folder name has no character');
      await s.runs.remove('job-1');                                                   // the character (and its run) is gone
      m = await tree(); await m.expand('root:local');
      assert.equal(m.node(key)!.label, 'Conversion results 2026-11-09', 'no run, no name');
      assert.equal(m.node(key)!.count, 4);
    });
    test('T11.3 (3): drafts made by a batch are found by the names of their modules', async () => {
      const s = await make(); const refs = refsOf(1);
      const parsed = (await createFakeEngine().parse(['[Rifter, X]', '', '1MN Afterburner II', '', '', '', '', ''].join('\n'))).fits[0]!.fit;
      const { run } = await started(s, refs, all(refs).map((r) => result(r.ref, r.hullTypeId, solved('ok', { changes: 1, fit: parsed as EngineFit }))));
      await run.drain();
      const hits = await s.index.query({ words: ['afterburner'] }, 50);
      assert.deepEqual(hits.map((h) => h.id).sort(), (await draftsIn(s, run.folder.id)).map((d) => d.id).sort());
      assert.equal(hits.length, 2);
    });
    test('the character of a results folder is joined from runs at display time and is gone with the run', async () => {
      const s = await make(); const { run } = await started(s, refsOf(1), all(refsOf(1)));
      assert.equal(characterOfFolder(await s.runs.list(), run.folder.id), 7);
      await s.runs.remove('job-1');                                                   // what the host's owner delete does to the owned row
      assert.equal(characterOfFolder(await s.runs.list(), run.folder.id), null);
      assert.equal((await s.folders.list()).length, 1, 'the folder stays');
    });
  });
}

// ---------------------------------------------------------------- cancelled, engine stopped and expired in the dialog, and a page that comes back
describe('the dialog after the job: SV-11 Resume, SV-13 Run them again, a page that comes back', () => {
  test('lost while open: SV-11 with the pairs read, drafts kept; Resume starts a new job for the pairs not read', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    r.engine.set('job-1', { state: 'lost' }); await r.fire();
    assert.ok(dialog(r.root)!.textContent.includes('The engine stopped during the batch. 2 of 4 done; drafts so far are kept.'), dialog(r.root)!.textContent);
    r.engine.next(pairs(() => 'ok').slice(2), 'running', 0);
    btn(r.root, 'Resume').click(); await tick();
    assert.deepEqual(r.engine.starts[1]!.fits.map((f) => f.ref), ['fit-2']);
    assert.ok(status(dialog(r.root)!).startsWith('Converting… 0 of '), status(r.root));
    assert.equal((await r.store.runs.list())[0]!.jobId, 'job-2');
  });
  test('expired while open: SV-13 with the count from the tombstone; one result says "result"', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 3);
    await r.startCruisers();
    r.engine.set('job-1', { state: 'expired', unread: 1 }); await r.fire();
    assert.ok(dialog(r.root)!.textContent.includes('1 result finished while Fit manager was closed and expired before it read it.'), dialog(r.root)!.textContent);
    assert.equal(byClass(dialog(r.root)!, 'fm-toast').length, 1);
    btn(r.root, 'Run them again');
  });
  test('failed while open: its own line (fm.sv.15) beside Run them again, never the solver error with the code "failed"', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    r.engine.set('job-1', { state: 'failed' }); await r.fire();
    const text = dialog(r.root)!.textContent;
    assert.ok(text.includes('The batch stopped with an error.'), text);
    assert.ok(!text.includes('could not run') && !text.includes('(failed)'), text);
    assert.equal(byClass(dialog(r.root)!, 'fm-toast').length, 1);
    btn(r.root, 'Run them again');
  });
  test('a page that comes back: the stored run of the shown character, the engine new (not_found, endedAt unset) gives SV-11', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 2);
    await first.startCruisers();
    first.view.close();                                                              // the page goes away with 2 pairs read
    const back = await rig({ store: first.store });                                  // a new page: new engine, same store
    assert.equal(await back.view.recover(), true); await tick();
    assert.ok(dialog(back.root)!.textContent.includes('The engine stopped during the batch. 2 of 4 done; drafts so far are kept.'), dialog(back.root)!.textContent);
    back.engine.next(pairs(() => 'ok').slice(2), 'done');
    btn(back.root, 'Resume').click(); await tick();
    assert.ok(dialog(back.root)!.textContent.includes("Done: 2 drafts in 'Conversion results 2026-11-09'"), dialog(back.root)!.textContent);
    const folder = (await back.store.folders.list())[0]!;
    assert.equal((await draftsIn(back.store, folder.id)).length, 4);
  });
  test('a page that comes back after the job ended: endedAt set, the pairs not read are SV-13', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'done', 3);
    await first.startCruisers();                                                     // the first poll ends the job: 3 of 4 results exist, all read
    first.view.close();
    const back = await rig({ store: first.store });
    assert.equal(await back.view.recover(), true); await tick();
    assert.ok(dialog(back.root)!.textContent.includes('1 result finished while Fit manager was closed and expired before it read it.'), dialog(back.root)!.textContent);
  });
  test('nothing to recover: no run, a finished run, another character, or no recoverable hook', async () => {
    const none = await rig();
    assert.equal(await none.view.recover(), false);
    const done = await rig();
    done.engine.next(pairs(() => 'ok'), 'done'); await done.startCruisers(); done.view.close();
    assert.equal(await (await rig({ store: done.store })).view.recover(), false, 'all pairs read');
    const part = await rig();
    part.engine.next(pairs(() => 'ok'), 'running', 1); await part.startCruisers(); part.view.close();
    assert.equal(await (await rig({ store: part.store, pilotId: 8 })).view.recover(), false, 'the run belongs to another character');
    assert.equal(await (await rig({ store: part.store, noRecover: true })).view.recover(), false);
  });
});

// ---------------------------------------------------------------- late writes, teardown and resume
/** A store whose `runs.put` of a row with endedAt waits `ms` before it lands: a write that was computed early lands late. */
const slowEndedPut = (store: LibraryStore, ms: number): LibraryStore => {
  const runs = new Proxy(store.runs, { get: (t, k) => (k === 'put' ? async (v: Run, o: number) => { if (v.endedAt !== undefined) await new Promise<void>((r) => setTimeout(r, ms)); await t.put(v, o); } : (t as never)[k]) });
  return new Proxy(store, { get: (t, k) => (k === 'runs' ? runs : (t as never)[k]) });
};

describe('M1: every write of the runs row goes through one queue', () => {
  test('a poll that sees endedAt and a page that is read at the same time keep every key and endedAt', async () => {
    const base = await makeHostStore();
    const store = slowEndedPut(base, 40);
    const { runner, engine } = runnerOver(store);
    const hulls = HULLS.slice(0, 2);
    engine.next(pairs(() => 'ok'), 'done');
    const run = await runner.begin({ characterId: 7, skills: { kind: 'allV' }, form: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, fits: SOURCE.fits, hulls: [hulls[1]!, hulls[0]!] });
    await Promise.all([run.standing(), run.drain()]);
    const row = (await store.runs.list())[0]!;
    assert.equal(row.read.length, 4, 'every key survives');
    assert.equal(row.endedAt, NOW.getTime(), 'endedAt survives');
  });
});

describe('H1: a run the user is done with is not offered again', () => {
  const noDialog = (r: { root: FakeNode }): boolean => dialog(r.root) === undefined;
  test('Cancel (SV-10), then a page that comes back: nothing to recover, no dialog', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 3);
    await first.startCruisers();
    btn(first.root, 'Cancel').click(); await tick();
    assert.ok(dialog(first.root)!.textContent.includes('Cancelled after 3 of 4.'), dialog(first.root)!.textContent);
    first.view.close();
    const back = await rig({ store: first.store });
    assert.equal(await back.view.recover(), false);
    assert.ok(noDialog(back));
  });
  test('Close on SV-13 (expired), then a page that comes back: nothing to recover', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 3);
    await first.startCruisers();
    first.engine.set('job-1', { state: 'expired', unread: 1 }); await first.fire();
    byClass(first.root, 'fm-btn').find((n) => n.textContent === 'Close')!.click(); await tick();
    const back = await rig({ store: first.store });
    assert.equal(await back.view.recover(), false);
    assert.ok(noDialog(back));
  });
  test('Close on SV-15 (failed), then a page that comes back: nothing to recover', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 2);
    await first.startCruisers();
    first.engine.set('job-1', { state: 'failed' }); await first.fire();
    byClass(first.root, 'fm-btn').find((n) => n.textContent === 'Close')!.click(); await tick();
    const back = await rig({ store: first.store });
    assert.equal(await back.view.recover(), false);
  });
  test('a run that was lost (SV-11) is offered again until Resume or Close: a page that goes away with SV-11 showing does not end it, Close does', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 2);
    await first.startCruisers();
    first.view.close();
    const back = await rig({ store: first.store });
    assert.equal(await back.view.recover(), true); await tick();
    assert.ok(dialog(back.root)!.textContent.includes('The engine stopped during the batch.'), 'SV-11 shows');
    back.view.destroy();                                                             // the page is torn down with the engine-stopped view on screen: the user never dismissed it
    const again = await rig({ store: first.store });
    assert.equal(await again.view.recover(), true); await tick();
    assert.ok(dialog(again.root)!.textContent.includes('The engine stopped during the batch.'), 'offered again');
    byClass(again.root, 'fm-btn').find((n) => n.textContent === 'Close')!.click(); await tick();   // the user dismisses it by hand
    assert.equal((await first.store.runs.list())[0]!.closed, true);
    const last = await rig({ store: first.store });
    assert.equal(await last.view.recover(), false, 'closed by hand: not offered again');
  });
  test('a run whose engine is new (lost) and whose source fits are gone is closed when a page comes back: nothing to resume, never offered again', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 2);
    await first.startCruisers();
    first.view.close();
    const back = await rig({ store: first.store, fitsGone: true });
    assert.equal(await back.view.recover(), false);
    assert.ok(noDialog(back));
    const again = await rig({ store: first.store });
    assert.equal(await again.view.recover(), false, 'the run stays closed');
  });
  test('M1: the job still runs in the engine and the source fits are gone: the dialog shows, Cancel lets the job go, and the next Start works (one job at a time)', async () => {
    const r = await rig({ fitsGone: true });
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    r.view.close();                                                                  // the dialog closes, the job keeps running
    const start = r.engine.engine.jobStart;
    r.engine.engine.jobStart = async (spec) => { if (r.engine.cancels.length === 0) throw Object.assign(new Error('fit: one job at a time'), { code: 'rate_limited' }); return start(spec); };
    assert.equal(await r.view.recover(), true); await tick();
    assert.ok(status(dialog(r.root)!).startsWith('Converting…'), status(r.root));
    btn(r.root, 'Cancel').click(); await tick();
    assert.deepEqual(r.engine.cancels, ['job-1'], 'the orphan job is cancelled');
    assert.ok(dialog(r.root)!.textContent.includes('Cancelled after'), dialog(r.root)!.textContent);
    byClass(r.root, 'fm-btn').find((n) => n.textContent === 'Close')!.click(); await tick();
    assert.equal((await r.store.runs.list())[0]!.closed, true);
    r.engine.next(pairs(() => 'ok'), 'running', 0);
    await r.startCruisers();
    assert.equal(r.engine.starts.length, 2, 'the new Convert starts');
    assert.ok(status(dialog(r.root)!).startsWith('Converting…'), status(r.root));
  });
  test('M1: the job is done with pages not read and the source fits are gone: the pages are read into drafts and the report shows (the report counts what this page read)', async () => {
    const r = await rig({ fitsGone: true });
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    r.view.close();
    r.engine.set('job-1', { state: 'done', done: 4 });
    assert.equal(await r.view.recover(), true); await tick();
    assert.ok(dialog(r.root)!.textContent.includes('Done: 2 drafts'), dialog(r.root)!.textContent);
    const folder = (await r.store.folders.list())[0]!;
    assert.equal((await draftsIn(r.store, folder.id)).length, 4, 'no draft is lost');
  });
  test('M1: the results folder is gone while the job runs: the job is cancelled and the run closed, no dialog', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    r.view.close();
    await r.store.folders.remove((await r.store.folders.list())[0]!.id);
    assert.equal(await r.view.recover(), false);
    assert.ok(noDialog(r));
    assert.deepEqual(r.engine.cancels, ['job-1']);
    assert.equal((await r.store.runs.list())[0]!.closed, true);
  });
});

describe('FM-I3: X or Esc on the running dialog does what Cancel does (coordinator 2026-11-10; SV-8 names Cancel only)', () => {
  for (const how of ['Escape', 'X'] as const) {
    test(`${how} during SV-8: the job is cancelled, the run is closed, the dialog goes, a new Convert is accepted`, async () => {
      const r = await rig();
      r.engine.next(pairs(() => 'ok'), 'running', 2);
      await r.startCruisers();
      assert.ok(status(dialog(r.root)!).startsWith('Converting…'), status(r.root));
      const start = r.engine.engine.jobStart;
      r.engine.engine.jobStart = async (spec) => { if (r.engine.cancels.length === 0) throw Object.assign(new Error('fit: one job at a time'), { code: 'rate_limited' }); return start(spec); };
      if (how === 'Escape') dialog(r.root)!.parentNode!.key('Escape'); else byClass(dialog(r.root)!, 'fm-ib').find((n) => n.getAttribute('aria-label') === 'Close')!.click();
      await tick();
      assert.equal(dialog(r.root), undefined, 'the dialog is gone');
      assert.deepEqual(r.engine.cancels, ['job-1'], 'the job is cancelled');
      assert.equal((await r.store.runs.list())[0]!.closed, true, 'the run is closed');
      assert.equal(r.pending(), false, 'no poll is left');
      r.engine.next(pairs(() => 'ok'), 'running', 0);
      await r.startCruisers();
      assert.equal(r.engine.starts.length, 2, 'the new Convert starts');
      assert.ok(status(dialog(r.root)!).startsWith('Converting…'), status(r.root));
    });
  }
  test('the pairs that finished before the close were drained as Cancel drains them: their drafts stay', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    dialog(r.root)!.parentNode!.key('Escape'); await tick();
    const runs = await r.store.runs.list();
    assert.equal(runs[0]!.read.length, 2, 'the two pairs the job had read are kept');
  });
});

describe('FM-I3 follow-up: X or Esc while Run them again is in flight cancels the job that call starts', () => {
  for (const how of ['Escape', 'X'] as const) {
    test(`${how} while the again call waits on jobStart: the new job is cancelled and the run closed`, async () => {
      const r = await rig();
      r.engine.next(pairs(() => 'ok'), 'running', 2);
      await r.startCruisers();
      r.engine.set('job-1', { state: 'lost' }); await r.fire();
      let release: () => void = () => undefined; const gate = new Promise<void>((res) => { release = res; });
      const start = r.engine.engine.jobStart;
      r.engine.engine.jobStart = async (spec) => { await gate; return start(spec); };
      r.engine.next(pairs(() => 'ok').slice(2), 'running', 0);
      btn(r.root, 'Resume').click(); await tick();
      if (how === 'Escape') dialog(r.root)!.parentNode!.key('Escape'); else byClass(dialog(r.root)!, 'fm-ib').find((n) => n.getAttribute('aria-label') === 'Close')!.click();
      await tick();
      assert.equal(dialog(r.root), undefined, 'the dialog is gone');
      release(); await tick();
      assert.equal(r.engine.starts.length, 2, 'the again call started a job');
      assert.ok(r.engine.cancels.includes('job-2'), `the new job is cancelled: ${JSON.stringify(r.engine.cancels)}`);
      assert.equal((await r.store.runs.list())[0]!.closed, true, 'the run is closed');
    });
  }
});

describe('M2: the paths that cancel the job also close the run', () => {
  test('Cancel pressed while begin() is in flight: the job is cancelled, the run is closed, a restart offers nothing', async () => {
    const r = await rig();
    let release!: () => void; const gate = new Promise<void>((res) => { release = res; });
    const start = r.engine.engine.jobStart;
    r.engine.engine.jobStart = async (spec) => { await gate; return start(spec); };
    r.engine.next(pairs(() => 'ok'), 'running', 0);
    r.view.open(SOURCE); await tick();
    btn(r.root, 'Start').click(); await tick();                                         // jobStart waits
    btn(r.root, 'Cancel').click(); await tick();
    release(); await tick();
    assert.deepEqual(r.engine.cancels, ['job-1']);
    assert.equal((await r.store.runs.list())[0]!.closed, true, 'the run is closed');
    const back = await rig({ store: r.store });                                          // the app restarts: a new engine
    assert.equal(await back.view.recover(), false);
    assert.equal(dialog(back.root), undefined);
  });
  test('a status read that fails in the poll: the job is cancelled, the run is closed, the code shows, a restart offers nothing', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 1);
    r.engine.failStatus('unavailable');
    await r.startCruisers();
    assert.ok(dialog(r.root)!.textContent.includes('unavailable'), dialog(r.root)!.textContent);
    assert.deepEqual(r.engine.cancels, ['job-1']);
    assert.equal((await r.store.runs.list())[0]!.closed, true);
    const back = await rig({ store: r.store });
    assert.equal(await back.view.recover(), false);
    assert.equal(dialog(back.root), undefined);
  });
  test('the same session: after the poll error a recover pass does not show SV-10 for the run it cancelled', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 1);
    r.engine.failStatus('unavailable');
    await r.startCruisers();
    r.view.close();
    assert.equal(await r.view.recover(), false);
  });
});

describe('L3: tearing the page down does not dismiss the run it shows', () => {
  test('SV-13 on screen, destroy(): the run is still offered; Close by hand ends it', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'done', 3);
    await first.startCruisers();
    first.view.close();
    const back = await rig({ store: first.store });
    assert.equal(await back.view.recover(), true); await tick();
    assert.ok(dialog(back.root)!.textContent.includes('expired before it read it'), dialog(back.root)!.textContent);
    back.view.destroy();
    assert.equal(dialog(back.root), undefined, 'the dialog is gone');
    const again = await rig({ store: first.store });
    assert.equal(await again.view.recover(), true, 'still offered'); await tick();
    byClass(again.root, 'fm-btn').find((n) => n.textContent === 'Close')!.click(); await tick();
    assert.equal(await (await rig({ store: first.store })).view.recover(), false, 'Close ended it');
  });
});

describe('L4: a store write that fails on Close of SV-10 does not replace the line', () => {
  test('Cancel with a runs.put of the closed flag that fails: SV-10 still shows, not fm.sv.err', async () => {
    const base = await makeHostStore();
    const runs = new Proxy(base.runs, { get: (t, k) => (k === 'put' ? async (v: Run, o: number) => { if (v.closed === true) throw new Error('disk full'); await t.put(v, o); } : (t as never)[k]) });
    const store = new Proxy(base, { get: (t, k) => (k === 'runs' ? runs : (t as never)[k]) });
    const r = await rig({ store });
    r.engine.next(pairs(() => 'ok'), 'running', 3);
    await r.startCruisers();
    btn(r.root, 'Cancel').click(); await tick();
    const text = dialog(r.root)!.textContent;
    assert.ok(text.includes('Cancelled after 3 of 4.'), text);
    assert.ok(!text.includes('could not run') && !text.includes('disk full'), text);
  });
});

describe('L5: a recover pass for a pilot who is no longer shown bails, and the new pilot is recovered', () => {
  test('recover for A pending, B shown: A launches nothing, B gets its run', async () => {
    const a = await rig({ pilotId: 7 });
    a.engine.next(pairs(() => 'ok'), 'running', 2);
    await a.startCruisers(); a.view.close();
    const b = await rig({ store: a.store, pilotId: 8 });
    await b.engine.engine.jobStart({ kind: 'convert', fits: [], hulls: [] } as never).catch(() => undefined);   // job-1 is taken: the next job of B is job-2
    b.engine.next(pairs(() => 'ok'), 'running', 2);
    await b.startCruisers(); b.view.close();
    let release!: () => void;
    const back = await rig({ store: a.store, pilotId: 7, attachGate: new Promise<void>((r) => { release = r; }) });
    let shown = 7; back.hooks.pilot = () => ({ id: shown, name: 'Pilot ' + shown, label: 'x', input: { kind: 'allV' } });
    const forA = back.view.recover();
    await tick();
    shown = 8;
    const forB = back.view.recover();
    await tick();
    release();
    assert.equal(await forA, false, 'the pass for A is stale');
    assert.equal(await forB, true, 'the pass for B shows its run');
    await tick();
    assert.equal(byRole(back.root, 'dialog').length + byRole(back.root, 'alertdialog').length, 1);
    assert.ok(dialog(back.root)!.getAttribute('aria-label')!.includes('Pilot 8'), dialog(back.root)!.getAttribute('aria-label')!);
  });
});

describe('H1: the closed flag on the run row', () => {
  const form = { baseline: 'flown', allowT2toT1: true, allowRigChanges: false } as const;
  test('again() with no fit left starts nothing and closes the run; close() writes only the flag', async () => {
    const store = await makeHostStore();
    const { runner, engine } = runnerOver(store);
    engine.next(pairs(() => 'ok'), 'running', 2);
    const run = await runner.begin({ characterId: 7, skills: { kind: 'allV' }, form, fits: SOURCE.fits, hulls: [HULLS[1]!, HULLS[0]!] });
    assert.equal(await run.again({ kind: 'allV' }, []), false);
    assert.equal(engine.starts.length, 1, 'no second job');
    const row = (await store.runs.list())[0]!;
    assert.equal(row.closed, true);
    assert.deepEqual(openRuns([row]), []);
    await run.close();                                                              // already closed: still one flag
    assert.equal((await store.runs.list())[0]!.closed, true);
  });
  test('openRuns skips a closed run', () => {
    const r: Run = { id: 'a', jobId: 'a', characterId: 7, folderId: 'f', refs: ['x'], hulls: [1], policy: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, read: [] };
    assert.equal(openRuns([r]).length, 1);
    assert.equal(openRuns([{ ...r, closed: true }]).length, 0);
  });
});

describe('M3: a recover pass never takes over a dialog the user opened', () => {
  test('a slow recover and a user Start in between: the user dialog stays, the job they start is not cancelled', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 2);
    await first.startCruisers();
    first.view.close();
    let release!: () => void;
    const back = await rig({ store: first.store, attachGate: new Promise<void>((r) => { release = r; }) });
    const recovering = back.view.recover();
    await tick();                                                                      // the stored run is read; attach waits
    back.engine.next(pairs(() => 'ok'), 'running', 1);
    await back.startCruisers();                                                        // the user opens Convert and presses Start
    assert.ok(status(dialog(back.root)!).startsWith('Converting…'), status(back.root));
    release();
    assert.equal(await recovering, false);
    await tick();
    assert.ok(status(dialog(back.root)!).startsWith('Converting…'), 'the user dialog was not replaced');
    assert.deepEqual(back.engine.cancels, [], 'the job the user started was not cancelled');
    assert.equal(byRole(back.root, 'dialog').length + byRole(back.root, 'alertdialog').length, 1);
  });
  test('a dialog already open when recover is asked: nothing is read, nothing launched', async () => {
    const first = await rig();
    first.engine.next(pairs(() => 'ok'), 'running', 2);
    await first.startCruisers();
    first.view.close();
    const back = await rig({ store: first.store });
    back.view.open(SOURCE); await tick();
    assert.equal(await back.view.recover(), false);
    assert.ok(chip(back.root, 'Cruiser') !== undefined, 'the setup is still there');
  });
});

describe('L3: Resume and Run them again start one job per press', () => {
  test('a double click on Resume starts one job', async () => {
    const r = await rig();
    r.engine.next(pairs(() => 'ok'), 'running', 2);
    await r.startCruisers();
    r.engine.set('job-1', { state: 'lost' }); await r.fire();
    r.engine.next(pairs(() => 'ok').slice(2), 'running', 0);
    const b = btn(r.root, 'Resume');
    b.click(); b.click(); await tick();
    assert.equal(r.engine.starts.length, 2, 'the first job and one new job');
    assert.ok(status(dialog(r.root)!).startsWith('Converting…'), status(r.root));
  });
});

describe('L4: the results folder date is the local calendar day', () => {
  const inZone = (tz: string, fn: () => void): void => { const was = process.env.TZ; process.env.TZ = tz; try { fn(); } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; } };
  test('just after local midnight east of UTC, and just before it west of UTC', () => {
    inZone('Pacific/Auckland', () => assert.equal(dayOf(new Date(2026, 10, 10, 0, 5)), '2026-11-10'));   // 2026-11-09T11:05Z
    inZone('America/Los_Angeles', () => assert.equal(dayOf(new Date(2026, 10, 9, 23, 55)), '2026-11-09'));   // 2026-11-10T07:55Z
    inZone('UTC', () => assert.equal(dayOf(new Date(2026, 0, 5, 12, 0)), '2026-01-05'));
  });
});
