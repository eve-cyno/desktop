// The Tree view on the fake DOM, from the board plugin-industry-tree.html: the plan's nodes as rows with Need, Stock, Make and a state
// from tracking, the scope, stage and search filters, the detail panel, and the notices. Asserts compare strings and attributes only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountTree } from '../src/ui/tree.js';
import type { TreeDeps } from '../src/ui/tree.js';
import { setIconPort } from '../src/ui/item.js';
import { createTrackPages } from '../src/ui/track-pages.js';
import type { TrackPagesDeps } from '../src/ui/track-pages.js';
import type { ProjectRun } from '../src/track/runner.js';

(globalThis as unknown as { document: unknown }).document = doc;

const NOW = 1_764_849_600_000;
const MIN = 60_000;
const PID = '01900000-0000-7000-8000-00000000000a';
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const tags = (e: El, tag: string): El[] => e.all().filter((x) => x.tag === tag);
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const click = (root: El, t: string, id?: string): void => {
  const x = byT(root, t).find((n) => id === undefined || n.getAttribute('data-id') === id);
  assert.ok(x, `${t} ${id ?? ''} present`);
  x.fire('click', {});
};
const text = (e: El): string => e.textContent;
const rowIds = (root: El): string[] => byT(root, 'tree-row').map((r) => r.getAttribute('data-id') ?? '');
const inRow = (root: El, id: string, t: string): El => {
  const r = byT(root, 'tree-row').find((x) => x.getAttribute('data-id') === id);
  assert.ok(r, `row ${id}`);
  return one(r, t);
};

const node = (key: string, typeId: number, depth: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  key, activity: 1, typeId, name: `Item ${typeId}`, groupId: 1, categoryId: 4, kind: 'manufacturing', depth, demand: 10, stock: 0, runs: 1, unitsPerRun: 10, produced: 10, surplus: 0, jobIds: [], ...over,
});
// Avatar (hull) > Capital Armor Plates (component, 2 jobs) > Tritanium (leaf); Avatar > Fermionic Condensates (reaction, delivered); Avatar > Pyerite (leaf, in stock).
const NODES = [
  node('1:1', 1, 0, { name: 'Avatar', categoryId: 6, demand: 1, produced: 1, unitsPerRun: 1, jobIds: ['j1'], stage: 'hull-assembly' }),
  node('3:1', 3, 1, { name: 'Capital Armor Plates', groupId: 334, demand: 20, runs: 4, produced: 20, jobIds: ['j2', 'j3'], stage: 'components' }),
  node('34:0', 34, 2, { name: 'Tritanium', kind: 'market', demand: 5000, stock: 2000, runs: 0, produced: 0, jobIds: [] }),
  node('4051:11', 4051, 1, { name: 'Fermionic Condensates', kind: 'reaction', groupId: 429, demand: 8100, runs: 41, jobIds: ['j4'], stage: 'reactions' }),
  node('35:0', 35, 1, { name: 'Pyerite', kind: 'market', demand: 100, stock: 400, runs: 0, produced: 0, jobIds: [] }),
];
const JOBS = [{ id: 'j1', state: 'planned' }, { id: 'j2', state: 'running', esiJobId: 8841207 }, { id: 'j3', state: 'planned' }, { id: 'j4', state: 'delivered' }];
const PLAN_JOBS = [
  { id: 'j1', typeId: 1, activity: 1, runs: 1, inputs: [{ typeId: 3, quantity: 20 }, { typeId: 4051, quantity: 8100 }], needs: [] },
  { id: 'j2', typeId: 3, activity: 1, runs: 2, inputs: [{ typeId: 34, quantity: 2500 }], needs: [] },
  { id: 'j3', typeId: 3, activity: 1, runs: 2, inputs: [{ typeId: 34, quantity: 2500 }], needs: [] },
  { id: 'j4', typeId: 4051, activity: 11, runs: 41, inputs: [], needs: [] },
];

function result(over: Record<string, unknown> = {}, nodes: unknown[] = NODES): Record<string, unknown> {
  return { engineVersion: '2.2.0', rev: 2, plan: { nodes, jobs: PLAN_JOBS, buyList: [], surplus: [], haulList: [], totals: {}, warnings: [] }, jobs: JOBS, steps: [], next: [], ask: [], insideJobs: [], drift: [], claimsOpen: [], warnings: [],
    jobsAsOf: NOW - 2 * MIN, stockAsOf: NOW - 12 * MIN, ...over };
}
const run = (res: Record<string, unknown>, extra: Partial<Extract<ProjectRun, { ok: true }>> = {}): ProjectRun => ({ id: PID, ok: true, result: res, carried: [], asOf: NOW, ...extra });

interface Rig { replans: number; prios: string[]; root: El; runs: number; backs: number; materials: number; created: number; assetsOpened: number; copies: string[]; view: ReturnType<typeof mountTree> }

async function rig(r: ProjectRun | undefined, o: { share?: boolean; official?: boolean; runOnceFails?: boolean; wait?: boolean; reserved?: TreeDeps['reserved']; onReplan?: boolean; onChangePriority?: boolean } = {}): Promise<Rig> {
  const root = mount(doc.createElement('div'));
  const st = { runs: 0, backs: 0, materials: 0, created: 0, assetsOpened: 0, replans: 0, prios: [] as string[], copies: [] as string[] };
  const fake = new FakeAssets();
  fake.shareStock = o.share ?? true;
  fake.official = o.official ?? true;
  let cur = r;
  const deps: TreeDeps = {
    runner: { noticeSeen: () => undefined,
      latest: (id: string) => (id === PID ? cur : undefined),
      asks: () => [],
      answer: async () => undefined,
      runOnce: async () => { st.runs++; if (o.runOnceFails === true) throw new Error('the engine did not answer'); cur = r; return { projects: r ? [r] : [], stockAsOf: null, jobsAsOf: null }; },
    },
    store: { getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 4, qty: 1 } }] } as unknown as TreeDeps['store'],
    projectId: PID,
    reserved: o.reserved,
    copy: (t: string) => { st.copies.push(t); return true; },
    ...(o.onReplan === true ? { onReplan: () => { st.replans++; } } : {}),
    ...(o.onChangePriority === true ? { onChangePriority: (id: string) => { st.prios.push(id); } } : {}),
    nowMs: () => NOW,
    typeName: (id: number) => (id === 99 ? 'Named By Pack' : undefined),
    assets: createAssetsSource({ call: fake.call }),
    onBack: () => { st.backs++; },
    onShowMaterials: () => { st.materials++; },
    onNewProject: () => { st.created++; },
    onOpenAssets: () => { st.assetsOpened++; },
  };
  const view = mountTree(root as unknown as HTMLElement, deps);
  if (o.wait !== true) { await view.ready; await flush(); }
  return { root, view, copies: st.copies, get runs() { return st.runs; }, get replans() { return st.replans; }, get prios() { return st.prios; }, get backs() { return st.backs; }, get materials() { return st.materials; }, get created() { return st.created; }, get assetsOpened() { return st.assetsOpened; } };
}

test('T4.1 rows: one per node with depth, Need, Stock and Make; the root is the Goal', async () => {
  const r = await rig(run(result()));
  assert.deepEqual(rowIds(r.root).slice(0, 2), ['1:1', '3:1']);
  assert.equal(byT(r.root, 'tree-row').length, 5);
  assert.equal(byT(r.root, 'tree-row').find((x) => x.getAttribute('data-id') === '34:0')!.getAttribute('data-depth'), '2');
  assert.equal(text(inRow(r.root, '34:0', 'row-need')), '5,000');
  assert.equal(text(inRow(r.root, '34:0', 'row-stock')), '2,000');
  assert.equal(text(inRow(r.root, '34:0', 'row-make')), 'buy 3,000');
  assert.equal(inRow(r.root, '34:0', 'row-make').getAttribute('data-dim'), '1');
  assert.equal(text(inRow(r.root, '3:1', 'row-make')), '2 jobs');
  assert.equal(text(inRow(r.root, '4051:11', 'row-make')), '1 × 41');
  assert.equal(text(inRow(r.root, '35:0', 'row-make')), '—');
  const root = byT(r.root, 'tree-row')[0]!;
  assert.ok(text(root).includes('Goal'));
  assert.equal(byT(r.root, 'tree-header').length, 1);
  assert.equal(tags(byT(r.root, 'tree-header')[0]!, 'span').length, 7);
});

test('T4.1 a name falls back to the pack name, then to the type id; the head and the count read the plan', async () => {
  const nodes = [node('1:1', 1, 0, { name: 'Avatar', demand: 1, jobIds: ['j1'] }), node('99:0', 99, 1, { name: undefined, kind: 'market' }), node('77:0', 77, 1, { name: undefined, kind: 'market' })];
  const r = await rig(run(result({}, nodes)));
  assert.equal(text(inRow(r.root, '99:0', 'row-need').parent!.querySelectorAll('[class="in-name"]')[0]!), 'Named By Pack');
  assert.equal(text(byT(r.root, 'tree-row').find((x) => x.getAttribute('data-id') === '77:0')!.querySelectorAll('[class="in-name"]')[0]!), 'Type 77');
  assert.equal(text(tags(one(r.root, 'tree-head'), 'h3')[0]!), 'Avatar × 1 · revision 2');
  assert.equal(text(one(r.root, 'tree-count')), '3 steps, 2 bought items');
  assert.equal(one(r.root, 'tree-count').getAttribute('title'), 'Planetary materials: bought. Longest chain: 2 steps.');
});

test('T4.1 the state chip follows the tracked jobs of the node; a node without a job is To buy or In stock', async () => {
  const r = await rig(run(result()));
  const chipOf = (id: string): El => inRow(r.root, id, 'row-state');
  assert.equal(chipOf('1:1').getAttribute('data-s'), 'planned');
  assert.equal(text(chipOf('3:1')), 'Running');
  assert.equal(chipOf('3:1').getAttribute('data-s'), 'running');
  assert.equal(text(chipOf('4051:11')), 'Delivered');
  assert.equal(text(chipOf('34:0')), 'To buy');
  assert.equal(chipOf('34:0').getAttribute('data-s'), 'to-buy');
  assert.equal(text(chipOf('35:0')), 'In stock');
});

test('T4.1 the decision column is read-only: Goal for the root, Buy for a leaf, the chosen one of Build, Buy, Stock otherwise', async () => {
  const r = await rig(run(result()));
  const dec = (id: string): El => inRow(r.root, id, 'decision');
  assert.equal(byT(byT(r.root, 'tree-row')[0]!, 'decision').length, 0);
  assert.equal(dec('34:0').getAttribute('data-ro'), '1');
  assert.equal(text(dec('34:0')), 'Buy');
  assert.equal(dec('3:1').getAttribute('data-ro'), '1');
  assert.equal(tags(dec('3:1'), 'button').length, 3);
  assert.equal(text(dec('3:1')), 'BuildBuyStock');
  assert.deepEqual(tags(dec('3:1'), 'button').map((b) => b.getAttribute('aria-pressed')), ['true', 'false', 'false']);
});

test('T4.1 a node met by running jobs (wip) shows nothing to buy and a state that is not "To buy"; the buy figure is demand less stock and wip', async () => {
  const nodes = [NODES[0], node('36:0', 36, 1, { name: 'Mexallon', kind: 'market', demand: 1000, stock: 100, wip: 900, runs: 0, produced: 0, jobIds: [] }),
    node('37:0', 37, 1, { name: 'Isogen', kind: 'market', demand: 1000, stock: 100, wip: 300, runs: 0, produced: 0, jobIds: [] })];
  const r = await rig(run(result({}, nodes)));
  assert.equal(text(inRow(r.root, '36:0', 'row-make')), '—');
  assert.equal(inRow(r.root, '36:0', 'row-state').getAttribute('data-s'), 'in-stock');
  assert.equal(text(inRow(r.root, '37:0', 'row-make')), 'buy 600');
  assert.equal(inRow(r.root, '37:0', 'row-state').getAttribute('data-s'), 'to-buy');
});

test('T4.1 the pressed decision follows the data: Stock for a node met by stock with nodes below, Buy for a bought part, Build for a part with jobs', async () => {
  const nodes = [NODES[0], node('3:1', 3, 1, { name: 'Plates', demand: 20, stock: 20, runs: 0, produced: 0, jobIds: [] }), node('34:0', 34, 2, { name: 'Tritanium', kind: 'market', demand: 5, runs: 0, produced: 0, jobIds: [] }),
    node('5:1', 5, 1, { name: 'Bought hull part', kind: 'market', demand: 5, runs: 0, produced: 0, jobIds: [] }), node('6:1', 6, 1, { name: 'Made', jobIds: ['j2'] })];
  const r = await rig(run(result({}, nodes)));
  const pressed = (id: string): unknown[] => tags(inRow(r.root, id, 'decision'), 'button').map((b) => b.getAttribute('aria-pressed'));
  assert.deepEqual(pressed('3:1'), ['false', 'false', 'true']);
  assert.deepEqual(pressed('6:1'), ['true', 'false', 'false']);
  assert.deepEqual(pressed('5:1'), ['true']);
});

test('T4.1 a click on a read-only decision button does not open the detail panel', async () => {
  const r = await rig(run(result()));
  const b = tags(inRow(r.root, '3:1', 'decision'), 'button')[1]!;
  b.dispatch('click', {});
  assert.equal(byT(r.root, 'tree-detail').length, 0);
  inRow(r.root, '3:1', 'row-need').dispatch('click', {});
  assert.equal(byT(r.root, 'tree-detail').length, 1, 'a click on the row still opens it');
});

test('a decision button keeps only Enter and Space from the row; other keys go on to the page', async () => {
  const r = await rig(run(result()));
  const b = tags(inRow(r.root, '3:1', 'decision'), 'button')[1]!;
  for (const key of ['Escape', 'Tab', 'ArrowDown']) assert.equal(b.dispatch('keydown', { key }).propagationStopped, false, key);
  for (const key of ['Enter', ' ']) assert.equal(b.dispatch('keydown', { key }).propagationStopped, true, JSON.stringify(key));
});

test('T4.1 Space or Enter on a focused decision button, or a click in the gap between the buttons, does not open the detail; the row itself still opens on Enter and Space', async () => {
  const r = await rig(run(result()));
  const dec = inRow(r.root, '3:1', 'decision');
  for (const key of ['Enter', ' ']) {
    const ev = tags(dec, 'button')[1]!.dispatch('keydown', { key });
    assert.equal(ev.defaultPrevented, false, `${JSON.stringify(key)} on a button keeps its own default`);
    assert.equal(byT(r.root, 'tree-detail').length, 0, `${JSON.stringify(key)} on a button`);
  }
  dec.dispatch('click', {});
  assert.equal(byT(r.root, 'tree-detail').length, 0, 'a click in the gap');
  const row = byT(r.root, 'tree-row').find((x) => x.getAttribute('data-id') === '3:1')!;
  row.dispatch('keydown', { key: 'Enter' });
  assert.equal(byT(r.root, 'tree-detail').length, 1, 'Enter on the row opens it');
  byT(r.root, 'tree-row').find((x) => x.getAttribute('data-id') === '3:1')!.dispatch('keydown', { key: ' ' });
  assert.equal(byT(r.root, 'tree-detail').length, 0, 'Space on the row closes it');
});

test('T4.1 a node with no jobs and running jobs that meet part of the need presses Buy, as its chip says; one fully met presses Stock', async () => {
  const nodes = [NODES[0], node('36:0', 36, 1, { name: 'Mexallon', kind: 'market', demand: 1000, stock: 100, wip: 300, runs: 0, produced: 0, jobIds: [] }),
    node('360:0', 360, 2, { name: 'Below', kind: 'market', demand: 1, runs: 0, produced: 0, jobIds: [] }),
    node('37:0', 37, 1, { name: 'Isogen', kind: 'market', demand: 1000, stock: 100, wip: 900, runs: 0, produced: 0, jobIds: [] }),
    node('370:0', 370, 2, { name: 'Below two', kind: 'market', demand: 1, runs: 0, produced: 0, jobIds: [] })];
  const r = await rig(run(result({}, nodes)));
  const pressed = (id: string): unknown[] => tags(inRow(r.root, id, 'decision'), 'button').map((b) => b.getAttribute('aria-pressed'));
  assert.equal(inRow(r.root, '36:0', 'row-state').getAttribute('data-s'), 'to-buy');
  assert.deepEqual(pressed('36:0'), ['false', 'true', 'false']);
  assert.equal(inRow(r.root, '37:0', 'row-state').getAttribute('data-s'), 'in-stock');
  assert.deepEqual(pressed('37:0'), ['false', 'false', 'true']);
});

test('T4.1 the toggle folds the nodes below a row; the row shows how many sit below', async () => {
  const r = await rig(run(result()));
  assert.equal(text(inRow(r.root, '3:1', 'row-below')), '+1');
  assert.equal(inRow(r.root, '3:1', 'row-below').getAttribute('title'), '1 step below');
  assert.equal(inRow(r.root, '3:1', 'row-toggle').getAttribute('aria-expanded'), 'true');
  click(r.root, 'row-toggle', '3:1');
  assert.deepEqual(rowIds(r.root), ['1:1', '3:1', '4051:11', '35:0']);
  assert.equal(inRow(r.root, '3:1', 'row-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(inRow(r.root, '3:1', 'row-toggle').getAttribute('aria-label'), 'Expand Capital Armor Plates');
  click(r.root, 'row-toggle', '3:1');
  assert.equal(rowIds(r.root).length, 5);
  assert.equal(byT(byT(r.root, 'tree-row').find((x) => x.getAttribute('data-id') === '34:0')!, 'row-toggle').length, 0);
});

test('T4.1 Only open work hides delivered and in-stock rows; Everything shows all again', async () => {
  const r = await rig(run(result()));
  assert.equal(byT(r.root, 'filter-chip').filter((x) => ['all', 'open'].includes(x.getAttribute('data-id') ?? '')).length, 2);
  click(r.root, 'filter-chip', 'open');
  assert.deepEqual(rowIds(r.root), ['1:1', '3:1', '34:0']);
  assert.equal(text(one(r.root, 'tree-footer')), 'Showing 3 of 5 steps');
  click(r.root, 'filter-chip', 'all');
  assert.equal(rowIds(r.root).length, 5);
});

test('T4.1 stage chips count the nodes of each stage, hide an empty one and filter the rows', async () => {
  const r = await rig(run(result()));
  const ids = byT(r.root, 'filter-chip').map((x) => x.getAttribute('data-id') ?? '').filter((x) => x.startsWith('stage-'));
  assert.deepEqual(ids, ['stage-components', 'stage-hull', 'stage-delivered']);
  const chip = (id: string): El => byT(r.root, 'filter-chip').find((x) => x.getAttribute('data-id') === id)!;
  assert.equal(text(chip('stage-components')), 'Components 1');
  click(r.root, 'filter-chip', 'stage-components');
  assert.deepEqual(rowIds(r.root), ['3:1']);
  assert.equal(chip('stage-components').getAttribute('aria-pressed'), 'true');
  click(r.root, 'filter-chip', 'stage-components');
  assert.equal(rowIds(r.root).length, 5);
  click(r.root, 'filter-chip', 'stage-delivered');
  assert.deepEqual(rowIds(r.root), ['4051:11']);
});

test('M8 T1.3 (D2): the stage chip is the engine node.stage; a node with no stage has no chip, whatever its kind, depth or group', async () => {
  // A depth-0 manufacturing node with no stage, a group-334 node the engine put in capital-components, a reaction with no stage.
  const nodes = [
    node('1:1', 1, 0, { name: 'Avatar', categoryId: 6, demand: 1, produced: 1, unitsPerRun: 1, jobIds: ['j1'] }),
    node('3:1', 3, 1, { name: 'Capital Armor Plates', groupId: 334, demand: 20, runs: 4, produced: 20, jobIds: ['j2', 'j3'], stage: 'capital-components' }),
    node('4051:11', 4051, 1, { name: 'Fermionic Condensates', kind: 'reaction', groupId: 429, demand: 8100, runs: 41, jobIds: [] }),
    node('9:1', 9, 1, { name: 'Odd', demand: 1, runs: 1, produced: 1, jobIds: [], stage: 'not-a-stage' }),
  ];
  const r = await rig(run(result({}, nodes)));
  const ids = byT(r.root, 'filter-chip').map((x) => x.getAttribute('data-id') ?? '').filter((x) => x.startsWith('stage-'));
  assert.deepEqual(ids, ['stage-capital']);
  click(r.root, 'filter-chip', 'stage-capital');
  assert.deepEqual(rowIds(r.root), ['3:1']);
});

test('T4.1 the search keeps the rows whose name has the text, and the box stays the same element', async () => {
  const r = await rig(run(result()));
  const box = one(r.root, 'tree-search');
  box.value = 'trit';
  box.fire('input', {});
  assert.deepEqual(rowIds(r.root), ['1:1', '3:1', '34:0']);
  assert.equal(one(r.root, 'tree-search') === box, true);
  box.value = '';
  box.fire('input', {});
  assert.equal(rowIds(r.root).length, 5);
});

test('T4.1 a click on a row opens the detail: the inputs of its job, where the numbers come from; Close and Show in Materials', async () => {
  const r = await rig(run(result()));
  assert.equal(byT(r.root, 'tree-detail').length, 0);
  byT(r.root, 'tree-row').find((x) => x.getAttribute('data-id') === '3:1')!.fire('click', {});
  const dtl = one(r.root, 'tree-detail');
  assert.equal(text(tags(dtl, 'h3')[0]!), 'Capital Armor Plates · Components');
  assert.ok(text(one(r.root, 'detail-recipe')).includes('Tritanium'), text(one(r.root, 'detail-recipe')));
  assert.ok(text(one(r.root, 'detail-recipe')).includes('5,000'));
  assert.ok(text(one(r.root, 'detail-recipe')).includes('Inputs for 4 runs'));
  assert.ok(text(one(r.root, 'detail-explain')).includes('20'));
  assert.equal(byT(r.root, 'tree-row').find((x) => x.getAttribute('data-id') === '3:1')!.getAttribute('aria-selected'), 'true');
  click(r.root, 'detail-materials');
  assert.equal(r.materials, 1);
  click(r.root, 'detail-close');
  assert.equal(byT(r.root, 'tree-detail').length, 0);
});

test('T4.1 a tree over 60 rows draws 60, says so, and the more button draws the next 60', async () => {
  const nodes = [node('1:1', 1, 0, { name: 'Avatar', demand: 1, jobIds: ['j1'] }), ...Array.from({ length: 129 }, (_, i) => node(`${1000 + i}:0`, 1000 + i, 1, { kind: 'market' }))];
  const r = await rig(run(result({}, nodes)));
  assert.equal(byT(r.root, 'tree-row').length, 60);
  assert.equal(text(one(r.root, 'tree-footer')).startsWith('Showing 60 of 130 steps'), true);
  assert.equal(text(one(r.root, 'large-tree-note')), 'Large tree: 60 rows are drawn at a time.');
  assert.equal(text(one(r.root, 'row-more')), '70 more rows below; narrow the list with a stage chip or the search');
  click(r.root, 'row-more');
  assert.equal(byT(r.root, 'tree-row').length, 120);
  click(r.root, 'row-more');
  assert.equal(byT(r.root, 'tree-row').length, 130);
  assert.equal(byT(r.root, 'row-more').length, 0);
});

test('T4.1 while the first read runs the board shows the skeleton; a project with no plan shows the empty state with New project', async () => {
  const w = await rig(undefined, { wait: true });
  assert.equal(byT(w.root, 'msg-loading').length, 1);
  assert.equal(byT(w.root, 'msg-loading')[0]!.getAttribute('aria-busy'), 'true');
  await w.view.ready;
  await flush();
  assert.equal(byT(w.root, 'msg-loading').length, 0);
  assert.equal(byT(w.root, 'msg-empty').length, 1);
  click(w.root, 'new-project');
  assert.equal(w.created, 1);
});

test('T4.1 a failed read shows the error with Try again; the error stays across a refresh that fails again', async () => {
  const r = await rig(undefined, { runOnceFails: true });
  assert.ok(text(one(r.root, 'msg-error')).includes('the engine did not answer'));
  click(r.root, 'retry');
  await flush();
  assert.equal(r.runs, 2);
  assert.ok(text(one(r.root, 'msg-error')).includes('the engine did not answer'));
  const bad = await rig({ id: PID, ok: false, error: 'The project\'s plan could not be read.' });
  assert.ok(text(one(bad.root, 'msg-error')).includes('plan could not be read'));
});

test('T4.1 sharing off shows the Assets warning with Open Assets above the tree; the tree is still drawn', async () => {
  const r = await rig(run(result()), { share: false });
  assert.equal(byT(r.root, 'msg-noshare').length, 1);
  click(r.root, 'open-assets');
  assert.equal(r.assetsOpened, 1);
  assert.equal(byT(r.root, 'tree-row').length, 5);
});

test('T4.1 a developer-folder install shows the official-install notice with the Tree scope line; Stock reads as a dash', async () => {
  const r = await rig(run(result()), { official: false });
  assert.equal(byT(r.root, 'official-install').length, 1);
  assert.equal(text(one(r.root, 'official-scope')), 'Tree: the plan is drawn as usual; on-hand quantities are not shown.');
  assert.equal(text(inRow(r.root, '34:0', 'row-stock')), '—');
  assert.equal(byT(r.root, 'tree-row').length, 5);
});

test('T4.1 the re-baseline notice shows once and Got it dismisses it; the ages block marks an old read', async () => {
  const r = await rig(run(result({ stockAsOf: NOW - 3 * 60 * MIN }), { notice: 'Revision 1 was recomputed.' }));
  assert.equal(byT(r.root, 'rebaseline-notice').length, 1);
  click(r.root, 'rebaseline-dismiss');
  assert.equal(byT(r.root, 'rebaseline-notice').length, 0);
  assert.equal(byT(r.root, 'age-combined').length, 1);
  assert.equal(byT(r.root, 'age-src').length, 2);
});

test('T4.1 the back button calls onBack; the tree has no recompute offer (the board has none)', async () => {
  const r = await rig(run(result()));
  click(r.root, 'back');
  assert.equal(r.backs, 1);
  assert.equal(byT(r.root, 'recompute-offer').length, 0);
});

// A row says which higher-priority project holds some of its stock. `reserved` is a seam (boot wires it from the runner).
test('a row whose stock another project reserves carries the board row note: stock, units reserved, who', async () => {
  const r = await rig(run(result()), { reserved: (typeId) => (typeId === 34 ? { units: 500, by: ['Nyx', 'Orca'] } : null) });
  await r.view.ready;
  const note = byT(inRow2(r.root, '34:0'), 'row-note');
  assert.equal(note.length, 1);
  assert.equal(note[0]!.getAttribute('data-k'), 'bad');
  assert.equal(text(note[0]!), 'Stock 2,000 of 2,500: 500 set aside for Nyx, Orca (higher priority).');
  assert.equal(byT(inRow2(r.root, '35:0'), 'row-note').length, 0);
});
test('no reserved seam, or nothing reserved: no row note', async () => {
  const a = await rig(run(result()));
  await a.view.ready;
  assert.equal(byT(a.root, 'row-note').length, 0);
  const b = await rig(run(result()), { reserved: () => null });
  await b.view.ready;
  assert.equal(byT(b.root, 'row-note').length, 0);
});
function inRow2(root: El, id: string): El {
  const r = byT(root, 'tree-row').find((x) => x.getAttribute('data-id') === id);
  assert.ok(r, `row ${id}`);
  return r;
}

// The board ( plugin-industry-tree.html): the .in-hint with the Re-plan prompt and Change priority. Both are optional seams.
const DRIFT = [{ node: '3:1', basisRuns: 4, liveRuns: 5 }];
test('replan-prompt: drawn in an in-hint when onReplan is wired and the run drifted; Re-plan calls it, Change priority calls onChangePriority with the project', async () => {
  const r = await rig(run(result({ drift: DRIFT })), { onReplan: true, onChangePriority: true });
  const hint = byT(r.root, 'replan-prompt');
  assert.equal(hint.length, 1);
  assert.ok(hint[0]!.className.split(' ').includes('in-hint'));
  assert.equal(text(hint[0]!), 'Re-plan? Revision 2 keeps its job list. Re-plan creates revision 3.Re-planChange priority');
  assert.equal(byT(hint[0]!, 'replan')[0]!.getAttribute('data-pri'), '1');
  byT(r.root, 'replan')[0]!.fire('click'); assert.equal(r.replans, 1);
  byT(r.root, 'change-priority')[0]!.fire('click'); assert.deepEqual(r.prios, [PID]);
});
test('replan-prompt: a replan_suggested warning also draws it; no drift and no warning draws none; without onReplan it is not drawn', async () => {
  const w = await rig(run(result({ warnings: [{ code: 'replan_suggested' }] })), { onReplan: true });
  assert.equal(byT(w.root, 'replan-prompt').length, 1);
  assert.equal(byT(w.root, 'change-priority').length, 0, 'no onChangePriority: no button');
  const calm = await rig(run(result()), { onReplan: true, onChangePriority: true });
  assert.equal(byT(calm.root, 'replan-prompt').length, 0);
  assert.equal(byT(calm.root, 'change-priority').length, 0);
  const none = await rig(run(result({ drift: DRIFT })), { onChangePriority: true });
  assert.equal(byT(none.root, 'replan-prompt').length, 0);
  assert.equal(byT(none.root, 'replan').length, 0);
});
test('change-priority: with a reserved row and onChangePriority the button is drawn outside the prompt; with no reserved row it is not', async () => {
  const r = await rig(run(result()), { onChangePriority: true, reserved: (t) => (t === 34 ? { units: 500, by: ['Nyx'] } : null) });
  assert.equal(byT(r.root, 'replan-prompt').length, 0);
  assert.equal(byT(r.root, 'change-priority').length, 1);
  byT(r.root, 'change-priority')[0]!.fire('click'); assert.deepEqual(r.prios, [PID]);
  const q = await rig(run(result()), { onChangePriority: true });
  assert.equal(byT(q.root, 'change-priority').length, 0);
});

test('M7 smoke: a failed read shows plain words, never the raw host code', async () => {
  const bad = await rig({ id: PID, ok: false, error: 'Assets is not available to Industry (not_permitted).' });
  assert.equal(text(one(bad.root, 'msg-error')).includes('not_permitted'), false);
  assert.ok(text(one(bad.root, 'msg-error')).includes('Assets is not available to Industry.'));
});

// A plan warning about a rig, tied to a built type, sits under that node's row as the board's rig note.
test('T2.6 a rig warning of the plan for a built type is a rig note under its row; other warnings and bought types get none', async () => {
  const res = result();
  (res.plan as Record<string, unknown>).warnings = [
    { code: 'rig_overlap', typeId: 4051, detail: 'fac-2: Tatara Reaction Yard' },
    { code: 'rig_overlap', typeId: 34 },
    { code: 'price_top_of_book', typeId: 3 },
  ];
  const r = await rig(run(res));
  await r.view.ready;
  const note = byT(inRow2(r.root, '4051:11'), 'rig-note');
  assert.equal(note.length, 1);
  assert.equal(note[0]!.getAttribute('data-k'), 'warn');
  assert.ok(note[0]!.hasClass('in-note') && note[0]!.hasClass('in-rn'));
  assert.match(text(note[0]!), /^Several rigs of one kind apply/);
  assert.equal(byT(r.root, 'rig-note').length, 1, 'no note for a bought type or a price warning');
});

// ---- item cells ----------------------------------------------------------------------------------------------------------------------
const shape = (e: El): string => `${e.tag}${e.className ? `.${e.className.split(/\s+/).join('.')}` : ''}${e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : ''}`;
const kids = (e: El): string[] => e.kids.map(shape);
const CELL = (name: string): string[] => ['span.in-thumb[item-ico]', name, 'button.in-copy-name[copy-name]'];
const variantOf = (e: El): string | null => one(e, 'item-ico').getAttribute('data-v');
const labelOf = (e: El): string | null => one(e, 'copy-name').getAttribute('aria-label');

/** An icon port plus a fake IntersectionObserver that counts the loaders' disconnects. */
function loaders(): { disconnected: () => number; restore: () => void } {
  const g = globalThis as unknown as Record<string, unknown>;
  let n = 0;
  g['IntersectionObserver'] = class { observe(): void {} unobserve(): void {} disconnect(): void { n++; } };
  setIconPort(async () => null);
  return { disconnected: () => n, restore: () => { delete g['IntersectionObserver']; setIconPort(null); } };
}

const treeRow = (root: El, id: string): El => { const r = byT(root, 'tree-row').find((x) => x.getAttribute('data-id') === id); assert.ok(r, `row ${id}`); return r; };

test('T-U7 a tree row carries the item cell between the toggle and the count; blueprint kinds draw bp or bpc; no prices', async () => {
  const r = await rig(run(result()));
  const it = one(treeRow(r.root, '3:1'), 'item').parent!;
  assert.deepEqual(kids(it), ['span.in-ind', 'button.in-tg[row-toggle]', 'span.in-item[item]', 'span.in-cnt[row-below]']);
  const cell = one(treeRow(r.root, '3:1'), 'item');
  assert.deepEqual(kids(cell), CELL('span.in-name'));
  assert.equal(cell.kids[1]!.getAttribute('title'), 'Capital Armor Plates');
  assert.equal(labelOf(cell), 'Copy Capital Armor Plates');
  assert.equal(variantOf(cell), 'icon');
  assert.equal(byT(r.root, 'px').length, 0);
  const nodes = [node('1:1', 1, 0, { name: 'Ishtar' }), node('5:8', 5, 1, { name: 'A Blueprint', kind: 'invention' }), node('6:5', 6, 1, { name: 'B Blueprint', kind: 'copy' }), node('7:3', 7, 1, { name: 'C Blueprint', kind: 'research' })];
  const b = await rig(run(result({}, nodes)));
  assert.deepEqual(['1:1', '5:8', '6:5', '7:3'].map((id) => variantOf(treeRow(b.root, id))), ['icon', 'bpc', 'bpc', 'bp']);
});

test('T-U7 copying from a row copies the bare name and does not open the row, by mouse or by Enter', async () => {
  const r = await rig(run(result()));
  one(treeRow(r.root, '3:1'), 'copy-name').dispatch('click');
  assert.deepEqual(r.copies, ['Capital Armor Plates']);
  const ev = one(treeRow(r.root, '3:1'), 'copy-name').dispatch('keydown', { key: 'Enter' });
  assert.equal(ev.defaultPrevented, false, 'the browser still turns Enter into the button click');
  assert.equal(byT(r.root, 'tree-detail').length, 0);
});

test('T-U7 the head, the detail title and each recipe line carry the item cell', async () => {
  const r = await rig(run(result()));
  const head = one(r.root, 'tree-head').kids[0]!;
  assert.equal(shape(head), 'span.in-item[item]');
  assert.deepEqual(kids(head), CELL('h3'));
  assert.equal(labelOf(head), 'Copy Avatar');
  treeRow(r.root, '3:1').fire('click', {});
  const detail = one(r.root, 'tree-detail');
  assert.equal(shape(detail.kids[0]!), 'span.in-item[item]');
  assert.deepEqual(kids(detail.kids[0]!), CELL('h3'));
  assert.equal(labelOf(detail.kids[0]!), 'Copy Capital Armor Plates');
  const li = one(r.root, 'detail-recipe').all().filter((x) => x.tag === 'li')[0]!;
  assert.deepEqual(kids(li), ['span.in-item[item]', 'span']);
  assert.deepEqual(kids(li.kids[0]!), CELL('span'));
  assert.equal(labelOf(li.kids[0]!), 'Copy Tritanium');
});

test('T-U7 a redraw keeps the focus on the same control, the detail title apart from the head', async () => {
  const r = await rig(run(result()));
  treeRow(r.root, '1:1').fire('click', {});
  const pick = [(): El => one(treeRow(r.root, '3:1'), 'copy-name'), (): El => one(one(r.root, 'tree-detail').kids[0]!, 'copy-name'), (): El => treeRow(r.root, '34:0')];
  for (const get of pick) {
    const before = get();
    before.focus();
    await r.view.refresh();
    assert.ok(get() !== before, 'redrawn');
    assert.ok(doc.activeElement === get(), 'the same control has the focus');
  }
});

test('T-U7 dispose stops the icon loader and the drawing', async () => {
  const l = loaders();
  try {
    const r = await rig(run(result()));
    assert.equal(l.disconnected(), 0);
    r.view.dispose();
    assert.equal(l.disconnected(), 1);
    const kept = r.root.kids[0]!;
    await r.view.refresh();
    assert.ok(r.root.kids[0] === kept, 'nothing is drawn after dispose');
  } finally { l.restore(); }
});

test('T-U7 the Track pages dispose the Tree when another page or Back replaces it', async () => {
  const l = loaders();
  try {
    const session = {
      onRun: () => () => undefined, recompute: () => undefined, typeName: () => 'x', reserved: () => () => null,
      runner: { noticeSeen: () => undefined, latest: () => undefined, asks: () => [], answer: async () => undefined, runOnce: async () => ({ projects: [], stockAsOf: null, jobsAsOf: null }) },
    };
    const store = { getProjectIndex: () => [], getMarket: () => null, listFacilities: () => [] };
    const pages = createTrackPages({ session, store, assets: createAssetsSource({ call: new FakeAssets().call }), nowMs: () => 1, characters: [], showPriority: () => undefined } as unknown as TrackPagesDeps);
    const root = mount(doc.createElement('div'));
    const into = root as unknown as HTMLElement;
    pages.openTree(into, PID, () => undefined); await flush();
    pages.openTree(into, PID, () => undefined); await flush();
    assert.equal(l.disconnected(), 1, 'the second page replaced the first');
    click(root, 'back');
    assert.equal(l.disconnected(), 2, 'Back disposes it');
  } finally { l.restore(); }
});

const rowOf = (root: El, id: string): El => byT(root, 'tree-row').find((x) => x.getAttribute('data-id') === id)!;

test('Enter or Space on the row toggle stays on the toggle: the row neither cancels it nor opens the detail', async () => {
  const r = await rig(run(result()));
  for (const key of ['Enter', ' ']) {
    const ev = one(rowOf(r.root, '3:1'), 'row-toggle').dispatch('keydown', { key });
    assert.equal(ev.defaultPrevented, false, key);
    assert.equal(byT(r.root, 'tree-detail').length, 0, key);
  }
});

test('folding and unfolding keeps the focus on the row toggle, whose label flips', async () => {
  doc.activeElement = null;
  const r = await rig(run(result()));
  const toggle = (): El => one(rowOf(r.root, '3:1'), 'row-toggle');
  for (const open of ['false', 'true']) {
    toggle().focus();
    toggle().fire('click', {});
    assert.equal(toggle().getAttribute('aria-expanded'), open);
    assert.ok(doc.activeElement === toggle(), `the toggle has the focus, expanded ${open}`);
  }
});

test('the item cell keeps only Enter and Space from the row; other keys go on to the page', async () => {
  const r = await rig(run(result()));
  const copy = one(rowOf(r.root, '3:1'), 'copy-name');
  for (const key of ['Escape', 'Tab', 'ArrowDown']) assert.equal(copy.dispatch('keydown', { key }).propagationStopped, false, key);
  for (const key of ['Enter', ' ']) assert.equal(copy.dispatch('keydown', { key }).propagationStopped, true, key);
});

test('a recipe line of a type with several nodes draws the blueprint copy when a copy or invention node makes it', async () => {
  for (const kind of ['copy', 'invention']) {
    const nodes = [node('1:1', 1, 0, { name: 'Avatar', jobIds: ['j1'] }), node('3:3', 3, 1, { kind: 'research', jobIds: [] }), node('3:5', 3, 1, { kind, jobIds: ['j2'] })];
    const r = await rig(run(result({}, nodes)));
    rowOf(r.root, '1:1').fire('click', {});
    const line = tags(one(r.root, 'detail-recipe'), 'li')[0]!;
    assert.equal(one(line, 'item-ico').getAttribute('data-v'), 'bpc', kind);
  }
});

test('a redraw keeps the focus on the same decision button', async () => {
  doc.activeElement = null;
  const r = await rig(run(result()));
  const button = (i: number): El => tags(one(rowOf(r.root, '3:1'), 'decision'), 'button')[i]!;
  for (const i of [0, 1, 2]) {
    const before = button(i);
    before.focus();
    await r.view.refresh();
    assert.ok(button(i) !== before, 'redrawn');
    assert.ok(doc.activeElement === button(i), `button ${i} has the focus`);
  }
});

test('UX-I-01: the first child of every in-tr row holds the item name (the stacked layout makes it the full-width line)', async () => {
  const r = await rig(run(result()));
  const rows = r.root.all().filter((x) => x.hasClass('in-cols') && x.hasClass('in-tr') && x.hasClass('in-row-main'));
  assert.ok(rows.length > 0, 'tree rows are drawn');
  for (const row of rows) {
    const first = row.firstChild;
    assert.ok(first, 'a first child');
    const name = first.all().find((x) => x.hasClass('in-name'));
    assert.ok(name && name.textContent.length > 0, `the first child holds the item name, got "${first.textContent}"`);
  }
});
