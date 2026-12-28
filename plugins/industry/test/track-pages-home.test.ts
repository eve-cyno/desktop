// The project's Prices, Materials and Build pages show the project's own Home read-only; the stored default Home is never
// asked for or written from them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import { FakeAssets, blueprintRow } from './fakes/assets.js';
import { nameOf } from '../src/ui/market.js';
import { PID, RUN, SUMMARY, settle, targets, trackRig as rig, withHome } from './fakes/track-rig.js';

(globalThis as unknown as { document: unknown }).document = doc;
type Q = { textContent: string; getAttribute(n: string): string | null };
const all = (root: HTMLElement, sel: string): Q[] => (root as unknown as { querySelectorAll(s: string): Q[] }).querySelectorAll(sel);
const t = (root: HTMLElement, name: string): string[] => all(root, `[data-t="${name}"]`).map((e) => e.textContent);

describe('My market is read-only on a project page', () => {
  // Materials shows the mount only in its buy list; its Home cases are in materials.test.ts (and the Track pages test).
  for (const page of ['openPrices'] as const) {
    test(`${page}: the project Home is shown read-only and is the one the market read is asked for, not the stored key`, async () => {
      const r = rig(withHome);
      r.pages[page](r.root, PID, () => undefined);
      await settle();
      assert.equal(all(r.root, '[data-t="my-market"]').length, 0, 'no picker');
      assert.deepEqual(all(r.root, '[data-t="my-market-mount"]').map((e) => e.getAttribute('data-id')), ['project']);
      assert.deepEqual(t(r.root, 'my-market-ro'), ['Home']);
      assert.deepEqual(t(r.root, 'my-market-hint'), ['Change for this project in Assumptions']);
      assert.equal(r.asked.some((m) => JSON.stringify(m).includes('amarr')), false, 'the stored key is never asked for');
      assert.deepEqual(r.writes, []);
    });
    test(`${page}: a project with no Home says Not used, shows no M value and reads no market`, async () => {
      const r = rig({ targets });
      r.pages[page](r.root, PID, () => undefined);
      await settle();
      assert.equal(all(r.root, '[data-t="my-market"]').length, 0, 'no picker');
      assert.deepEqual(all(r.root, '[data-t="my-market-mount"]').map((e) => e.getAttribute('data-id')), ['project']);
      assert.deepEqual(t(r.root, 'my-market-ro'), ['Not used']);
      assert.deepEqual(t(r.root, 'my-market-hint'), ['Change for this project in Assumptions']);
      assert.equal(all(r.root, '[data-t="px-mine"]').length, 0, 'no M value');
      assert.deepEqual(r.asked, [], 'no market read');
      assert.deepEqual(r.writes, []);
    });
  }

  test('openBuild: the px-head names the project Home as M, the mount is read-only with its hint, and there is no picker', async () => {
    const r = rig(withHome);
    r.pages.openBuild(r.root, PID, () => undefined);
    await settle();
    assert.equal(all(r.root, '[data-t="my-market"]').length, 0, 'no picker');
    assert.deepEqual(all(r.root, '[data-t="my-market-mount"]').map((e) => e.getAttribute('data-id')), ['project']);
    assert.deepEqual(t(r.root, 'my-market-ro'), ['Home']);
    assert.deepEqual(t(r.root, 'my-market-hint'), ['Change for this project in Assumptions']);
    assert.match(t(r.root, 'px-head').join('|'), /M Home/);
    assert.equal(r.asked.some((m) => JSON.stringify(m).includes('amarr')), false, 'the stored key is never asked for');
    assert.deepEqual(r.writes, []);
  });

  test('openBuild: a project with no Home says Not used and its px-head shows no M', async () => {
    const r = rig({ targets });
    r.pages.openBuild(r.root, PID, () => undefined);
    await settle();
    assert.equal(all(r.root, '[data-t="my-market"]').length, 0, 'no picker');
    assert.deepEqual(all(r.root, '[data-t="my-market-mount"]').map((e) => e.getAttribute('data-id')), ['project']);
    assert.deepEqual(t(r.root, 'my-market-ro'), ['Not used']);
    assert.deepEqual(t(r.root, 'my-market-hint'), ['Change for this project in Assumptions']);
    assert.equal(all(r.root, '[data-t="px-head"]').length > 0, true, 'the head line is drawn');
    assert.doesNotMatch(t(r.root, 'px-head').join('|'), /M /);
    assert.deepEqual(r.writes, []);
  });

  test('openPrices: a re-price in place moves the project Home: sell to My market names it and shows M, and back to sell says Not used', async () => {
    const r = rig({ targets });
    r.pages.openPrices(r.root, PID, () => undefined);
    await settle();
    assert.deepEqual(t(r.root, 'my-market-ro'), ['Not used']);
    const reprice = async (to: string): Promise<void> => {
      const sel = all(r.root, '[data-t="price-basis-pick"]')[0] as unknown as { value: string; fire(n: string, e?: object): void };
      sel.value = to; sel.fire('change', {});
      (all(r.root, '[data-t="reprice-confirm"]')[0] as unknown as { fire(n: string): void }).fire('click');
      await settle();
    };
    await reprice('market');
    assert.equal(r.repriced.length, 1, 'the project was re-priced');
    assert.deepEqual(t(r.root, 'my-market-ro'), [nameOf({ v: 1, kind: 'hub', hub: 'amarr' })], 'the mount names the new Home');
    assert.equal(all(r.root, '[data-t="px-mine"]').length > 0, true, 'M is shown');
    await reprice('sell');
    assert.deepEqual(t(r.root, 'my-market-ro'), ['Not used']);
    assert.equal(all(r.root, '[data-t="px-mine"]').length, 0, 'no M');
    assert.deepEqual(r.writes, [], 'the stored market is never written');
  });
});

/** A Fake-DOM element as the page leaves it: its text, attributes and the click the page listens to. */
type Ev = Q & { fire(n: string, e?: object): void };
const evs = (root: HTMLElement, name: string): Ev[] => all(root, `[data-t="${name}"]`) as unknown as Ev[];

describe('T12b carry: the read-only Home is memoised by head revision', () => {
  test('a redraw at the same head reads no revision again; a head move shows the new Home', async () => {
    const r = rig({ targets });
    r.pages.openBuild(r.root, PID, () => undefined);
    await settle();
    assert.deepEqual(t(r.root, 'my-market-ro'), ['Not used']);
    const row = evs(r.root, 'step-row')[0]!;
    row.fire('click', {});
    await settle();
    const before = r.st.reads.length;
    evs(r.root, 'step-row')[0]!.fire('click', {});
    await settle();
    assert.equal(r.st.reads.length, before, 'a redraw at the same head reads no revision');
    r.moveHead(withHome);
    evs(r.root, 'step-row')[0]!.fire('click', {});
    await settle();
    assert.deepEqual(t(r.root, 'my-market-ro'), ['Home'], 'the moved head shows its Home');
    assert.equal(r.st.reads.includes(2), true);
  });
});

describe('T15c2 carry: the Invention row follows the head revision', () => {
  test('after a re-price moves the head, the row shows the new head input\'s levels', async () => {
    const r = rig({ targets, invention: { science1: 1, science2: 1, encryption: 1 } }, { seam: true, afterReprice: { invention: { science1: 2, science2: 3, encryption: 4 } } });
    r.pages.openPrices(r.root, PID, () => undefined);
    await settle();
    assert.deepEqual(t(r.root, 'assume-inv'), ['Science 1 \u00b7 Science 1 \u00b7 Encryption 1']);
    const sel = all(r.root, '[data-t="price-basis-pick"]')[0] as unknown as { value: string; fire(n: string, e?: object): void };
    sel.value = 'market'; sel.fire('change', {});
    evs(r.root, 'reprice-confirm')[0]!.fire('click');
    await settle();
    assert.equal(r.repriced.length, 1);
    assert.deepEqual(t(r.root, 'assume-inv'), ['Science 2 \u00b7 Science 3 \u00b7 Encryption 4']);
  });
});

describe('T15c1 carry: the track-pages wiring of the Prices page', () => {
  const HEAD = { longestJobS: 604_800, fromSlots: false, slotLimits: { '90000001': { manufacturing: 3 } } };
  test('a Longest job change plans on the head revision\'s assumptions, names the type, and its line reads the head summary', async () => {
    const r = rig({ targets }, { seam: true, assume: HEAD });
    r.pages.openPrices(r.root, PID, () => undefined);
    await settle();
    evs(r.root, 'longest-opt')[0]!.fire('click');
    await settle();
    assert.equal(r.plans.length, 1, 'the page plans through the session\'s re-plan seam');
    assert.deepEqual((r.plans[0] as { slotLimits: unknown }).slotLimits, HEAD.slotLimits, 'the plan builds on the head revision\'s assumptions');
    assert.equal(r.saves.length, 1);
    const line = t(r.root, 'basis-change').join('|');
    assert.match(line, /jobs 10 \u2192 12/, 'before is the head\'s summary, after the draft\'s');
    evs(r.root, 'change-undo')[0]!.fire('click');
    await settle();
    assert.equal(r.undos.length, 1);
    assert.equal(JSON.stringify(r.undos[0]!.summary), JSON.stringify(SUMMARY), 'Undo restores the head summary read before the plan');
  });
  test('a refused change names the type through the session\'s typeName', async () => {
    const r = rig({ targets }, { seam: true, assume: HEAD, capJobs: [{ node: '24692:1:0', typeId: 24692 }] });
    r.pages.openPrices(r.root, PID, () => undefined);
    await settle();
    evs(r.root, 'longest-opt')[0]!.fire('click');
    await settle();
    assert.equal(r.saves.length, 0, 'a refusal writes nothing');
    assert.match(t(r.root, 'assume-capjobs').join('|'), /Abaddon/);
  });
});

test('Materials asks Assets who owns the formulas of the plan, corporation included, and names the ones to buy (KI-32)', async () => {
  const node = (typeId: number, bp: number): Record<string, unknown> => ({ key: `${typeId}:11`, typeId, name: `R${typeId}`, depth: 1, activity: 11, demand: 10, stock: 0, runs: 1, blueprint: { typeId: bp, source: 'default' } });
  const run = { ...RUN, result: { ...RUN.result, plan: { nodes: [{ key: '24692:1', typeId: 24692, depth: 0, activity: 1, demand: 1, stock: 0, runs: 1 }, node(1, 101), node(2, 102), node(3, 103)], jobs: [], buyList: [] } } };
  const rows = async (share: boolean, characters = [{ id: 90000001, name: 'Main' }]): Promise<Array<string | null>> => {
    const assets = new FakeAssets();
    assets.blueprints = [blueprintRow(101, 1), blueprintRow(102, 1, { holder: 'corp', ownerKey: 'corp-98000001' })];
    assets.shareCorp = share;
    const r = rig({ targets }, { run, assets, characters });
    r.pages.openMaterials(r.root, PID, () => undefined);
    await settle();
    assert.ok(!t(r.root, 'mat-name').some((n) => n.startsWith('Type ')), t(r.root, 'mat-name').join());
    return all(r.root, '[data-t="mat-row"]').map((e) => e.getAttribute('data-id')).sort();
  };
  assert.deepEqual(await rows(false), ['102', '103']);
  assert.deepEqual(await rows(true), ['103'], 'the corporation owns 102 and shares it');
  assert.deepEqual(await rows(true, []), [], 'nobody to ask: no formula is listed, as none is charged');
});

describe('A project made a moment ago (its names are not learned yet)', () => {
  const noNames = { typeName: () => undefined };
  test('Prices names the product from the game data, and never by its number', async () => {
    let answer: (v: unknown) => void = () => undefined;
    const slow = new Promise((res) => { answer = res; });
    const r = rig({ targets }, { ...noNames, recipe: async (p) => (p.typeId === 24692 ? slow : { typeId: p.typeId, name: 'Tritanium', activities: [] }) });
    r.pages.openPrices(r.root, PID, () => undefined);
    await settle();
    assert.deepEqual(t(r.root, 'product-name'), ['Product'], 'a neutral word while the name is read');
    assert.equal((r.root as unknown as Q).textContent.includes('24692'), false);
    assert.equal(all(r.root, '[data-t="product-name"]').length, 1);
    answer({ typeId: 24692, name: 'Abaddon', activities: [] });
    await settle();
    assert.deepEqual(t(r.root, 'product-name'), ['Abaddon']);
    assert.equal((r.root as unknown as Q).textContent.includes('Type 24692'), false);
  });
  test('Prices shows no number when the name cannot be read', async () => {
    const r = rig({ targets }, { ...noNames, recipe: async () => { throw new Error('refused'); } });
    r.pages.openPrices(r.root, PID, () => undefined);
    assert.deepEqual(t(r.root, 'product-name'), ['Product']);
    await settle();
    assert.deepEqual(t(r.root, 'product-name'), [], 'the page says that the read failed');
    assert.equal((r.root as unknown as Q).textContent.includes('24692'), false);
  });
});

describe('Invention skills in a plan without invention', () => {
  const rows = (activity: number) => ({ pass1Jobs: [{ id: `24692:${activity}:1`, typeId: 24692, activity, runs: 1, seconds: 3600 }] });
  const inv = async (o: Parameters<typeof rig>[1]): Promise<string[]> => {
    const r = rig({ targets }, { seam: true, preview: rows(1), ...o });
    r.pages.openPrices(r.root, PID, () => undefined);
    await settle();
    return t(r.root, 'assume-inv');
  };
  const LEVELS = ['Science 0 \u00b7 Science 0 \u00b7 Encryption 0'];
  test('the row says the levels are not used', async () => {
    assert.deepEqual(await inv({}), ['not used in this plan']);
  });
  test('the levels stay with an invention job in the plan, in progress, delivered or fixed, and while the page cannot know', async () => {
    assert.deepEqual(await inv({ preview: rows(8) }), LEVELS, 'the re-plan would invent');
    assert.deepEqual(await inv({ run: { ...RUN, result: { ...RUN.result, jobs: [{ id: '1072:8:1' }] } } }), LEVELS, 'an invention job of the last run');
    assert.deepEqual(await inv({ run: { ...RUN, carried: [{ jobKey: '1072:8:1' }] } }), LEVELS, 'a carried one');
    assert.deepEqual(await inv({ rev: { jobFloors: { '1072:8:1': 1 } } }), LEVELS, 'a job of the head revision');
    assert.deepEqual(await inv({ rev: { basis: { claims: [], carried: {}, frozen: { attempts: { '1072:8': 3 }, runCaps: {}, blueprints: {} } } } }), LEVELS, 'frozen attempts');
    assert.deepEqual(await inv({ preview: undefined }), LEVELS, 'no preview');
    assert.deepEqual(await inv({ run: undefined }), LEVELS, 'Track has not run');
  });
});

describe('a run after a change of the project', () => {
  /** A project planned with an older version of the app: the offer to recompute goes with its first new revision. */
  const older = (): ReturnType<typeof rig> => rig({ targets }, { offer: (head) => (head === 1 ? 'Calculations 2.0.0 \u2192 2.1.0' : undefined) });
  test('Prices keeps what Re-price said under its button, also for a project whose recompute offer goes with it', async () => {
    const r = older();
    r.pages.openPrices(r.root, PID, () => undefined);
    await settle();
    evs(r.root, 'reprice-now')[0]!.fire('click');
    await settle();
    assert.equal(r.repriced.length, 1);
    const said = t(r.root, 'basis-change');
    assert.equal(said.length, 1);
    assert.match(said[0]!, /^Re-priced at Jita sell/);
    r.ran();
    await settle();
    assert.deepEqual(t(r.root, 'basis-change'), said, 'the run leaves the line');
  });
  test('Build opens again when the offer goes', async () => {
    const r = older();
    r.pages.openBuild(r.root, PID, () => undefined);
    await settle();
    assert.equal(t(r.root, 'recompute-versions').length, 1);
    r.moveHead({});
    r.ran();
    await settle();
    assert.equal(t(r.root, 'recompute-versions').length, 0);
  });
});
