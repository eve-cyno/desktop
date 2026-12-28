// The real engine and the product's own answer limit. A plan of more than 5,000 jobs is refused in the player's words before
// its large answer is built, Next follows the words, and the largest Avatar order that fits is planned as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { El } from './fakedom.js';
import { engineHelper } from './fakes/oracle.js';
import { LIMIT, NOW, ONE, PILOTS, SOTIYO, byT, click, one, rig, text, until } from './fakes/guard-rig.js';
import type { Call } from './fakes/guard-rig.js';
import { FakeAssets, stockRow } from './fakes/assets.js';
import { fakeTimer, SKILLS } from './fakes/runner.js';
import { FakeStorage } from './fakes/storage.js';
import { createAssetsSource } from '../src/assets/client.js';
import { createRunner } from '../src/track/runner.js';
import type { RebaselineClient } from '../src/track/rebaseline.js';
import { rowsClient } from '../src/plan/job-guard.js';
import { buildPlanCall } from '../src/plan/run.js';
import { createFromDraft } from '../src/project/create.js';
import type { CreateDraft } from '../src/project/create.js';
import { Store } from '../src/store/store.js';

type CreateClient = Parameters<typeof createFromDraft>[1]['client'];

const WORDS = /^The plan is too large ?The plan needs about ([\d,]+) jobs; Industry plans at most 5,000\. Mark items Buy, lower the quantity or split it into several projects\.$/;
const noRaw = (root: El): void => {
  assert.doesNotMatch(text(root), /larger than the client takes|too_large/);
  assert.doesNotMatch(text(one(root, 'msg-error')), /facility/i);
};

/** How many jobs the engine really makes of the plan the page refused: the last probe's input with the splitting on and no answer limit. */
async function realCount(w: { calls: Call[] }, quantity: number): Promise<number> {
  const { client } = await (await engineHelper()).realClient({ maxResultBytes: 64 * 1024 * 1024 });
  try {
    const p = w.calls.filter((c) => c.p.split !== undefined).at(-1)!.p;
    const targets = (p.targets as Array<Record<string, unknown>>).map((x) => ({ ...x, quantity }));
    return (await client.plan({ ...p, targets, split: { thirtyDays: true, maxProductionLimit: true } }) as { jobs: unknown[] }).jobs.length;
  } finally { client.dispose(); }
}

for (const [name, quantity, pilots] of [['Avatar', 36, ONE], ['Avatar', 38, PILOTS], ['Nyx', 110, []]] as const) {
  test(`real engine: ${name} x${quantity} is refused in Build or buy with the count, before the large answer is asked for`, { timeout: 30_000 }, async (t) => {
    const w = await rig([...pilots]);
    if (w === null) { t.skip('no industry-wasm dist'); return; }
    try {
      await w.add(name, quantity);
      await w.to(6);
      await w.failed();
      const m = WORDS.exec(text(one(w.root, 'msg-error')));
      assert.ok(m !== null, text(one(w.root, 'msg-error')));
      const n = Number(m[1]!.replace(/,/g, ''));
      const really = await realCount(w, quantity);
      t.diagnostic(`says ${n}, really ${really}`);
      assert.ok(Math.abs(n - really) <= really / 100, `says ${n}, really ${really}`);
      assert.ok(really > 6_000);
      noRaw(w.root);
      assert.equal(w.nextOn(), false, 'Next is off');
      assert.equal(w.planned().length, 0, 'the split plan is never asked for');
    } finally { w.dispose(); }
  });
}

test('real engine: Avatar x22 is refused on its exact count; lowered to x21 it is planned', { timeout: 30_000 }, async (t) => {
  const w = await rig(ONE);
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    await w.add('Avatar', 22);
    await w.to(6);
    await w.failed();
    const m = /The plan needs ([\d,]+) jobs; Industry plans at most 5,000\. Mark items Buy, lower the quantity or split it into several projects\.$/.exec(text(one(w.root, 'msg-error')));
    assert.ok(m !== null, text(one(w.root, 'msg-error')));
    const n = Number(m[1]!.replace(',', ''));
    assert.ok(n > 5_000 && n < 5_100, `${n} jobs`);
    assert.equal(w.nextOn(), false);
    // The words say to lower the quantity: that works.
    while (w.stepId() !== '1') await click(one(w.root, 'back'));
    await w.setQty(21);
    await w.to(6);
    await until(() => w.nextOn(), 'Next on again');
    assert.equal(byT(w.root, 'msg-error').length, 0);
  } finally { w.dispose(); }
});

test('real engine: Avatar x21, the largest that fits these places, is planned to Review and created', { timeout: 30_000 }, async (t) => {
  const w = await rig(ONE);
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    await w.add('Avatar', 21);
    await w.to(6);
    await until(() => w.nextOn(), 'Next on');
    await w.to(7);
    await until(() => byT(w.root, 'review-summary').length === 1 && byT(w.root, 'create')[0]?.getAttribute('disabled') === null, 'Create on');
    const most = Math.max(...w.planned().map((c) => c.jobs ?? 0).filter((x) => x <= 5_000));
    assert.ok(most > 4_700, `the plan has ${most} jobs`);
    await click(one(w.root, 'create'));
    await until(() => w.creates.length === 1, 'the project');
  } finally { w.dispose(); }
});

test('real engine: a saved draft now over the limit says so in Review, with no facility advice and Create off', { timeout: 30_000 }, async (t) => {
  const a = await rig(ONE);
  if (a === null) { t.skip('no industry-wasm dist'); return; }
  try { await a.add('Avatar', 1); await a.to(7); await until(() => byT(a.root, 'review-summary').length === 1, 'Review'); await until(() => a.store.getDraft() !== null, 'the draft'); } finally { a.dispose(); }
  const d = structuredClone(a.store.getDraft()!);
  (d.input as { targets: Array<{ quantity: number }> }).targets[0]!.quantity = 38;
  await a.store.putDraft(d);
  const w = (await rig(ONE, a.storage))!;
  try {
    await until(() => byT(w.root, 'draft-continue').length === 1, 'the draft offer');
    await click(one(w.root, 'draft-continue'));
    await until(() => w.stepId() === '7', `Review (at ${w.stepId()})`);
    await w.failed();
    assert.match(text(one(w.root, 'msg-error')), WORDS);
    noRaw(w.root);
    assert.equal(byT(w.root, 'edit-facility').length, 0);
    assert.notEqual(one(w.root, 'create').getAttribute('disabled'), null, 'Create is off');
    assert.equal(w.planned().length, 0);
  } finally { w.dispose(); }
});

/** Marks the groups of Build or buy Buy, one after the other, until the note is gone; answers how many it took. */
async function buyUntilFits(root: El): Promise<number> {
  const note = (): string => byT(root, 'msg-error').map(text).join();
  for (let n = 0; ; n++) {
    const now = note();
    if (now === '') return n;
    const b = byT(root, 'decision-row').flatMap((r) => byT(r, 'decision-toggle')).flatMap((g) => g.all().filter((x) => x.tag === 'button'))
      .find((x) => text(x) === 'Buy' && x.getAttribute('aria-pressed') === 'false');
    assert.ok(b !== undefined, 'a group left to buy');
    await click(b);
    await until(() => note() !== now, 'the redrawn step');
  }
}
/** The largest Avatar order with every item built, no facility and these skills (4,816 jobs; one more takes 5,125). */
const MOST = 16;
const PRICED = { create: true, priced: true, places: [SOTIYO] };

test('real engine: an all-build order past the limit keeps its rows, and marking groups Buy brings it under and lets it on to Review', { timeout: 30_000 }, async (t) => {
  const w = await rig(ONE, undefined, PRICED);
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    await w.add('Avatar', 28);
    await w.to(6);
    await w.failed();
    const note = text(one(w.root, 'msg-error'));
    assert.match(note, WORDS);
    assert.ok(byT(w.root, 'decision-row').length > 3, 'the rows are drawn');
    assert.equal(byT(w.root, 'state-strip').length, 0);
    assert.equal(w.nextOn(), false, 'Next is off while the decisions need more than 5,000 jobs');
    assert.equal(w.planned().length, 0, 'the rows do not ask for the large answer');
    const n = await buyUntilFits(w.root);
    assert.ok(n > 0);
    await until(() => w.nextOn(), 'Next on');
    await w.to(7);
    assert.equal(byT(w.root, 'msg-error').length, 0);
    const counts = w.planned().map((c) => c.jobs).filter((j) => j !== null);
    assert.ok(counts.some((j) => j > 0 && j <= 5_000), `${counts.join(', ')} jobs`);
    t.diagnostic(`${n} groups bought, ${counts.join(', ')} jobs`);
  } finally { w.dispose(); }
});

/** Create without the wizard: every item built, but for `buy`. */
async function headless(typeId = 11567, invention?: Record<string, unknown>) {
  const h = await engineHelper();
  if (h.missingDist() !== '') return null;
  const { client } = await h.realClient({ maxResultBytes: LIMIT });
  const store = await Store.open(new FakeStorage(), { now: () => NOW });
  const make = (quantity: number, decisions?: Record<string, unknown>) => createFromDraft(
    { name: 'Avatar run', input: { targets: [{ typeId, quantity }], ...(invention === undefined ? {} : { invention }), split: { thirtyDays: true, maxProductionLimit: true }, ...(decisions === undefined ? {} : { decisions }) }, profiles: [] } as CreateDraft,
    { store, client: client as unknown as CreateClient, live: { now: NOW, skills: SKILLS }, clock: { now: () => NOW } },
  );
  return { client, store, make };
}

test('real engine: Create refuses an all-build order past the limit in the same words, and accepts it with an item bought', { timeout: 30_000 }, async (t) => {
  const h = await headless();
  if (h === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const over = await h.make(MOST + 1);
    assert.equal(over.ok, false);
    assert.match(over.ok ? '' : over.text, /^The plan needs (?:about )?([\d,]+) jobs; Industry plans at most 5,000\. Mark items Buy, lower the quantity or split it into several projects\.$/);
    assert.equal(h.store.getProjectIndex().length, 0);
    const nodes = (await rowsClient(h.client).plan(callOf(11567, MOST + 1, false)) as { nodes: Array<{ key: string; kind: string }> }).nodes;
    const bought = nodes.filter((n) => n.kind === 'reaction').map((n) => [n.key, { choice: 'buy' }]);
    assert.ok(bought.length > 0);
    const r = await h.make(MOST + 1, Object.fromEntries(bought));
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  } finally { h.client.dispose(); }
});

test('real engine: the largest Avatar order Create accepts is tracked', { timeout: 30_000 }, async (t) => {
  const h = await headless();
  if (h === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const r = await h.make(MOST);
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    const fake = new FakeAssets();
    fake.asOf = NOW;
    const run = await createRunner({
      store: h.store, client: h.client as unknown as RebaselineClient, assets: createAssetsSource({ call: (p) => fake.call(p) }), live: () => Promise.resolve({ skills: SKILLS }),
      clock: { now: () => NOW }, timer: fakeTimer(),
    }).runOnce();
    assert.equal(run.projects[0]?.ok, true, JSON.stringify(run).slice(0, 300));
  } finally { h.client.dispose(); }
});

const INV = { enabled: true, science1: 0, science2: 0, encryption: 0, decryptorTypeId: 0 };
const callOf = (typeId: number, quantity: number, invention: boolean): Record<string, unknown> =>
  buildPlanCall({ targets: [{ typeId, quantity }], ...(invention ? { invention: INV } : {}) } as Parameters<typeof buildPlanCall>[0], { now: NOW, skills: SKILLS }).params as Record<string, unknown>;
const bytes = (a: unknown): number => JSON.stringify(a, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)).length;

test('real engine: the rows stay far under the answer limit at any quantity, with and without invention', { timeout: 30_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client } = await h.realClient({ maxResultBytes: LIMIT });
  try {
    for (const [typeId, invention] of [[11567, false], [23913, false], [12005, true]] as const) {
      for (const quantity of [100, 20_000, 1e12]) {
        const a = await rowsClient(client).plan(callOf(typeId, quantity, invention)) as { nodes: unknown[] };
        assert.ok(a.nodes.length > 0, `${typeId} x${quantity} has rows`);
        assert.ok(bytes(a) < LIMIT / 2, `${typeId} x${quantity}: ${bytes(a)} bytes`);
      }
    }
  } finally { client.dispose(); }
});

test('real engine: the invention question asks one unit, and its node list is the same as at the full quantity', { timeout: 30_000 }, async (t) => {
  const h = await engineHelper();
  if (h.missingDist() !== '') { t.skip('no industry-wasm dist'); return; }
  const { client } = await h.realClient({ maxResultBytes: LIMIT });
  try {
    const nodesOf = async (typeId: number, q: number): Promise<string[]> =>
      (await client.plan(callOf(typeId, q, true)) as { nodes: Array<{ key: string; kind: string }> }).nodes.map((n) => `${n.key} ${n.kind}`).sort();
    for (const typeId of [12005, 11567, 587]) {
      const at1 = await nodesOf(typeId, 1);
      assert.equal(at1.some((n) => n.endsWith(' invention')), typeId === 12005);
      for (const q of [7, 300]) assert.deepEqual(await nodesOf(typeId, q), at1, `${typeId} x${q}`);
    }
  } finally { client.dispose(); }
});

test('real engine: Ishtar x20,000 is refused in plain words; the invention question asked for one unit', { timeout: 30_000 }, async (t) => {
  const w = await rig(ONE);
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    await w.add('Ishtar', 20_000);
    const detect = w.calls.filter((c) => c.p.invention !== undefined);
    await w.to(6);
    await w.failed();
    // No Buy brings it under the limit: the ship itself is the order, and it takes a job per invented copy.
    assert.match(text(one(w.root, 'msg-error')), /^The plan is too large ?The plan needs about [\d,]+ jobs; Industry plans at most 5,000\. Lower the quantity or split it into several projects\.$/);
    noRaw(w.root);
    assert.ok(byT(w.root, 'decision-row').length > 0, 'the rows are drawn');
    assert.equal(w.planned().length, 0);
    const asked = [...detect, ...w.calls].filter((c) => c.p.snapshots === undefined && c.p.invention !== undefined);
    assert.ok(asked.length > 0);
    assert.ok(asked.every((c) => (c.p.targets as Array<{ quantity: number }>)[0]!.quantity === 1), JSON.stringify(asked.map((c) => c.p.targets)));
  } finally { w.dispose(); }
});

test('real engine: a tracked Tech II project asks for its stock types with a small answer, whatever its quantity', { timeout: 30_000 }, async (t) => {
  const h = await headless(12005, INV);
  if (h === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const r = await h.make(1_000);
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    const fake = new FakeAssets();
    fake.asOf = NOW;
    const answers: number[] = [];
    const { client: real } = h;
    // Bound to the real client: it keeps its Worker state on itself.
    const client = {
      plan: async (p: Parameters<typeof real.plan>[0]) => { const a = await real.plan(p); answers.push((a as { jobs: unknown[] }).jobs.length); return a; },
      track: (p: Parameters<typeof real.track>[0]) => real.track(p), recipe: (p: Parameters<typeof real.recipe>[0]) => real.recipe(p),
    };
    const run = await createRunner({
      store: h.store, client: client as unknown as RebaselineClient, assets: createAssetsSource({ call: (p) => fake.call(p) }), live: () => Promise.resolve({ skills: SKILLS }),
      clock: { now: () => NOW }, timer: fakeTimer(),
    }).runOnce();
    assert.equal(run.projects[0]?.ok, true, JSON.stringify(run).slice(0, 300));
    assert.ok(answers.length > 0 && answers[0]! < 100, `${answers.join(', ')} jobs`);
  } finally { h.client.dispose(); }
});

const HINTED = { priced: true, places: [SOTIYO], fees: true };
const hintOf = (r: El): string => text(one(r, 'build-hint'));
/** Every row of the table, its groups opened. */
async function openRows(root: El): Promise<Array<{ name: string; hint: string; build: string }>> {
  for (let i = 0; i < byT(root, 'group-expand').length; i++) { const b = byT(root, 'group-expand')[i]!; if (b.getAttribute('aria-expanded') !== 'true') await click(b); }
  return [...byT(root, 'decision-row'), ...byT(root, 'decision-item')].map((r) => ({ name: text(r), hint: hintOf(r), build: text(one(r, 'cost-build')) }));
}

test('real engine: a row built from a Tech II item planned without its invention has no Build or Buy hint, and the refusal does not say to buy', { timeout: 30_000 }, async (t) => {
  // The invented drone itself has no row; the order that takes it has. At x40,000 the rows keep the invention, at x100,000 it alone passes the limit.
  for (const [quantity, left] of [[40_000, false], [100_000, true]] as const) {
    const w = await rig(ONE, undefined, HINTED);
    if (w === null) { t.skip('no industry-wasm dist'); return; }
    try {
      await w.add("'Augmented' Hobgoblin", quantity);
      await w.to(6);
      await w.failed();
      const rows = await openRows(w.root);
      const lastRows = w.calls.filter((c) => c.p.snapshots !== undefined && c.jobs !== null).at(-1)!;
      assert.equal(lastRows.p.invention === undefined, left, `x${quantity}: invention left out`);
      const drone = rows.filter((r) => /Hobgoblin|Hull/.test(r.name));
      assert.equal(drone.length, 2, `the group and the item: ${JSON.stringify(rows)}`);
      assert.ok(drone.every((r) => r.build !== '—'), 'they have a build cost');
      for (const r of drone) assert.equal(r.hint === '', left, `x${quantity}: ${r.name}: ${r.hint}`);
      assert.ok(rows.some((r) => !drone.includes(r) && r.hint !== ''), 'the other rows keep a hint');
      assert.equal(/Mark items Buy/.test(text(one(w.root, 'msg-error'))), !left);
      await click(byT(w.root, 'view-chip').find((x) => /Tree/.test(text(x)))!);
      const treeHints = byT(w.root, 'build-hint').map(text).filter((x) => x !== '');
      assert.ok(treeHints.length > 0, 'the tree has hints');
      const top = byT(w.root, 'tree-row').find((r) => /'Augmented' Hobgoblin/.test(text(r)))!;
      assert.equal(hintOf(top) === '', left, `the tree, x${quantity}`);
    } finally { w.dispose(); }
  }
});

test('real engine: over the limit the build cost of a part covered row is not split into jobs and materials', { timeout: 30_000 }, async (t) => {
  const PLACE = 60003760;
  const w = await rig(ONE, undefined, HINTED);
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    w.fake.asOf = NOW;
    w.fake.places = [{ placeId: PLACE, name: 'Station A', systemId: 30000142, kind: 'station', holderKinds: ['char'] }];
    w.fake.stock = [stockRow(21025, PLACE, 5_000)]; // an input of the hull, 300 a unit
    await w.add('Avatar', 28);
    await w.to(4);
    await until(() => byT(w.root, 'stock-place').length > 0, 'the places');
    await click(byT(w.root, 'stock-place')[0]!);
    await w.to(6);
    await w.failed();
    await openRows(w.root);
    const titles = byT(w.root, 'cost-build').map((x) => x.getAttribute('title') ?? '');
    assert.ok(titles.some((x) => /Stock used 0 ISK/.test(x)), JSON.stringify(titles));
    assert.deepEqual(titles.filter((x) => /Jobs|Materials/.test(x)), []);
    assert.ok(titles.filter((x) => /Stock used/.test(x)).every((x) => /^[\d.,]+ ISK · Stock used 0 ISK \(market /.test(x)), JSON.stringify(titles));
  } finally { w.dispose(); }
});

const NOTE = 'Invention is not counted while the plan needs more than 5,000 jobs.';
const MARKS = ['in-best', 'in-part', 'in-tie'];
const marks = (row: El, t: string): string[] => MARKS.filter((c) => one(row, t).hasClass(c));

test('real engine: over the limit a row planned without its invention says so and its Build never goes green; a Buy under the limit ends both', { timeout: 300_000 }, async (t) => {
  const w = await rig(ONE, undefined, HINTED);
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const paste = one(w.root, 'paste-input');
    paste.value = "'Augmented' Hobgoblin 50000\n'Augmented' Warrior 50000"; paste.fire('input', {});
    await until(() => byT(w.root, 'paste-row').length === 2, 'both lines');
    await w.to(6);
    await w.failed();
    const left = (): boolean => w.calls.filter((c) => c.p.snapshots !== undefined && c.jobs !== null).at(-1)!.p.invention === undefined;
    const item = (): El => byT(w.root, 'decision-item').find((r) => /Hobgoblin/.test(text(r)))!;
    await openRows(w.root);
    assert.equal(left(), true, 'invention left out');
    assert.deepEqual(byT(w.root, 'noprice-line').map(text), [NOTE, NOTE], 'a note under each drone row');
    assert.ok(byT(w.root, 'noprice-line')[0]!.hasClass('in-note') && byT(w.root, 'noprice-line')[0]!.hasClass('in-subline'));
    assert.deepEqual(marks(item(), 'cost-build'), [], 'its Build cost lacks the invention');
    const hulls = byT(w.root, 'decision-row').find((r) => /Hull assembly/.test(text(r)))!;
    assert.deepEqual([marks(hulls, 'cost-build'), marks(hulls, 'cost-buy')], [[], []], 'a group of only such rows: Buy is not marked either');
    await click(byT(w.root, 'view-chip').find((x) => /Tree/.test(text(x)))!);
    const top = (): El => byT(w.root, 'tree-row').find((r) => /'Augmented' Hobgoblin/.test(text(r)))!;
    assert.deepEqual(byT(w.root, 'noprice-line').map(text), [NOTE, NOTE], 'the tree says it too');
    assert.deepEqual(marks(top(), 'cost-build'), []);
    await click(byT(w.root, 'view-chip').find((x) => !/Tree/.test(text(x)))!);
    await openRows(w.root);
    const other = byT(w.root, 'decision-item').find((r) => /Warrior/.test(text(r)))!;
    await click(byT(other, 'decision-toggle')[0]!.kids[1]!);
    await until(() => !left() && byT(w.root, 'noprice-line').length === 0, 'the invention counted again');
    await openRows(w.root);
    assert.equal(byT(w.root, 'noprice-line').length, 0);
    assert.deepEqual([marks(item(), 'cost-build'), marks(item(), 'cost-buy')], [[], ['in-best']], 'the normal rule: Buy is cheaper');
  } finally { w.dispose(); }
});

test('real engine: over the limit a row planned without its invention gets no green Build even when its floor is under Buy', { timeout: 300_000 }, async (t) => {
  const w = await rig(ONE, undefined, { ...HINTED, dear: [28276, 28304] });
  if (w === null) { t.skip('no industry-wasm dist'); return; }
  try {
    const paste = one(w.root, 'paste-input');
    paste.value = "'Augmented' Hobgoblin 50000\n'Augmented' Warrior 100000"; paste.fire('input', {});
    await until(() => byT(w.root, 'paste-row').length === 2, 'both lines');
    await w.to(6);
    await w.failed();
    await openRows(w.root);
    const item = byT(w.root, 'decision-item').find((r) => /Hobgoblin/.test(text(r)))!;
    assert.equal(byT(w.root, 'noprice-line').length, 2, 'planned without invention');
    assert.deepEqual([marks(item, 'cost-build'), marks(item, 'cost-buy')], [[], []], 'the floor is under Buy, yet Build is not best');
    // Bought, the drone keeps that Build cost, and the other order alone still passes the limit: only the all-build plan knows the invention is missing.
    const plans = w.calls.length;
    await click(byT(item, 'decision-toggle')[0]!.kids[1]!);
    await until(() => w.calls.length > plans && byT(w.root, 'noprice-line').length === 1, 'the plan with the drone bought');
    await openRows(w.root);
    const bought = byT(w.root, 'decision-item').find((r) => /Hobgoblin/.test(text(r)))!;
    assert.notEqual(text(one(bought, 'cost-build')), '\u2014', 'the engine keeps the Build cost of a bought node');
    assert.deepEqual([marks(bought, 'cost-build'), marks(bought, 'cost-buy')], [[], []], 'bought: still a floor');
  } finally { w.dispose(); }
});

// The engine lists neither the invented blueprint nor the copy as an input: the datacores, and the Data Sheets a copy of the cloak's blueprint takes,
// are reached through the blueprints of the jobs.
for (const [name, id, thin, what] of [
  ["'Augmented' Hobgoblin", 28276, [], 'everything on sale'], ["'Augmented' Hobgoblin", 28276, [20418, 20419], 'too few datacores'],
  ['Improved Cloaking Device II', 11577, [], 'everything on sale'], ['Improved Cloaking Device II', 11577, [3812], 'too few Data Sheets for the copy'],
] as const) {
  test(`real engine: the Build cost of an invented ${name}, built and bought, with ${what}`, { timeout: 120_000 }, async (t) => {
    const w = await rig(ONE, undefined, { ...HINTED, dear: [id], thin: [...thin] });
    if (w === null) { t.skip('no industry-wasm dist'); return; }
    try {
      const paste = one(w.root, 'paste-input');
      paste.value = `${name} 10`; paste.fire('input', {});
      await until(() => byT(w.root, 'paste-row').length === 1, 'the line');
      await w.to(6);
      await until(() => byT(w.root, 'decision-row').length > 0, 'the rows');
      await openRows(w.root);
      const item = (): El => byT(w.root, 'decision-item').find((r) => text(r).includes(name))!;
      const want = thin.length === 0 ? ['in-best'] : [];
      // The hint, and so the mark, comes with the plans of both choices.
      const hinted = (): Promise<void> => until(() => !/^$|working/.test(text(byT(item(), 'build-hint')[0]!)), 'the hint');
      await hinted();
      assert.deepEqual([marks(item(), 'cost-build'), marks(item(), 'cost-buy')], [want, []], 'built');
      await click(byT(item(), 'decision-toggle')[0]!.kids[1]!);
      await until(() => /The plan has no job/.test(text(w.root)), 'the plan with the drone bought');
      await openRows(w.root);
      await hinted();
      assert.notEqual(text(one(item(), 'cost-build')), '\u2014', 'the Build cost stays');
      assert.deepEqual([marks(item(), 'cost-build'), marks(item(), 'cost-buy')], [want, []], 'bought');
    } finally { w.dispose(); }
  });
}

for (const [dear, what] of [[[28304], 'dearer'], [[], 'cheaper']] as const) {
  test(`real engine: a bought row whose Build cost is known only from an all-build plan made without invention gets no mark, Buy ${what}`, { timeout: 300_000 }, async (t) => {
    const w = await rig(ONE, undefined, { ...HINTED, dear: [...dear] });
    if (w === null) { t.skip('no industry-wasm dist'); return; }
    try {
      const paste = one(w.root, 'paste-input');
      paste.value = "'Augmented' Hobgoblin 50000\n'Augmented' Warrior 50000"; paste.fire('input', {});
      await until(() => byT(w.root, 'paste-row').length === 2, 'both lines');
      await w.to(6);
      await w.failed();
      await openRows(w.root);
      assert.equal(byT(w.root, 'noprice-line').length, 2, 'planned without invention');
      const item = (): El => byT(w.root, 'decision-item').find((r) => /Warrior/.test(text(r)))!;
      await click(byT(item(), 'decision-toggle')[0]!.kids[1]!);
      await until(() => byT(w.root, 'noprice-line').length === 0, 'the invention counted again');
      await openRows(w.root);
      assert.notEqual(text(one(item(), 'cost-build')), '\u2014', 'the Build cost stays');
      assert.deepEqual([marks(item(), 'cost-build'), marks(item(), 'cost-buy')], [[], []], 'nothing below the invention can be judged');
    } finally { w.dispose(); }
  });
}
