// The Projects home on the fake DOM: tabs by their rules, the project card as the board draws it (stage chips, qty, cost, finish,
// "N of M jobs delivered", no Next line, no Today panel, no created date), the empty first run and the Active tab with nothing active yet.
// Asserts compare strings and attribute values only: never a DOM node with deepEqual (cyclic nodes, the 2026-10-30 OOM).
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { FakeClock } from './fakes/esi.js';
import { tickAges } from '../src/ui/ages.js';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { mountProjects } from '../src/ui/projects.js';
import type { ProjectsDeps } from '../src/ui/projects.js';
import { setIconPort } from '../src/ui/item.js';
import type { Fact, ProjectEntry, StageCount } from '../src/store/schema.js';

const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const texts = (root: El, t: string): string[] => byT(root, t).map((x) => x.textContent);

type Summary = ProjectEntry['summary'];
function entry(id: string, o: Partial<Omit<ProjectEntry, 'summary'>> & { summary?: Partial<Summary> } = {}): ProjectEntry {
  const { summary, ...rest } = o;
  return { id, name: `Project ${id}`, status: 'active', priority: 0, headRev: 1, createdAt: '2026-12-01T10:00:00Z', ...rest, summary: { derived: true, asOf: '2026-12-01T10:00:00Z', ...summary } };
}
const LINKED: Fact = { id: 'f1', at: '2026-12-02T10:00:00Z', kind: 'job_linked' };
const stages = (...s: Array<[StageCount['kind'], number]>): StageCount[] => s.map(([kind, total]) => ({ kind, done: 0, total }));

function rig(entries: ProjectEntry[], facts: Record<string, Fact[]> = {}, extra: { deps?: Partial<ProjectsDeps>; targets?: Record<string, number[]> } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const root = mount(doc.createElement('div'));
  const calls = { newProject: 0 };
  const tools = mount(doc.createElement('div'));
  tools.setAttribute('class', 'in-tools');
  const deps: ProjectsDeps = {
    store: {
      getProjectIndex: () => entries, getFacts: (id: string) => facts[id] ?? [],
      ...(extra.targets ? {
        getRev: ((id: string) => ({ input: { targets: (extra.targets![id] ?? []).map((typeId) => ({ typeId, quantity: 1 })) } })) as never,
        getSettings: (() => ({})) as never, setSettings: (async () => undefined) as never,
      } : {}),
    },
    onNew: () => { calls.newProject++; },
    tools: tools as unknown as HTMLElement,
    nowMs: () => Date.UTC(2026, 11, 16, 12),
    ...extra.deps,
  };
  const view = mountProjects(root as unknown as HTMLElement, deps);
  return { root, view, calls, entries, facts, tools };
}

test('tabs follow D16: Active has a linked job, Planned has none, Done is done or archived; the counts show', () => {
  const r = rig(
    [entry('a1', { name: 'A1' }), entry('a2', { name: 'A2', status: 'paused' }), entry('p1', { name: 'P1' }), entry('p2', { name: 'P2' }), entry('p3', { name: 'P3' }),
      entry('d1', { name: 'D1', status: 'done' }), entry('d2', { name: 'D2', status: 'archived' })],
    { a1: [LINKED], a2: [{ ...LINKED, id: 'f2' }], d1: [LINKED] },
  );
  const tabs = one(r.root, 'tab-active').parent!;
  assert.equal(tabs.getAttribute('role'), 'tablist');
  assert.equal(one(r.root, 'tab-active').textContent, 'Active 2');
  assert.equal(one(r.root, 'tab-planned').textContent, 'Planned 3');
  assert.equal(one(r.root, 'tab-done').textContent, 'Done 2');
  assert.equal(one(r.root, 'tab-active').getAttribute('aria-selected'), 'true');
  assert.deepEqual(texts(r.root, 'card-title'), ['A1', 'A2']);
  one(r.root, 'tab-planned').fire('click');
  assert.equal(one(r.root, 'tab-planned').getAttribute('aria-selected'), 'true');
  assert.equal(one(r.root, 'tab-active').getAttribute('aria-selected'), 'false');
  assert.deepEqual(texts(r.root, 'card-title').sort(), ['P1', 'P2', 'P3']);
  one(r.root, 'tab-done').fire('click');
  assert.deepEqual(texts(r.root, 'card-title').sort(), ['D1', 'D2']);
});

test('the card: name, qty, state chip, stage chips with Delivered, jobs line, revision, cost and finish', () => {
  const r = rig([entry('p1', {
    name: 'Avatar', headRev: 2,
    summary: { stages: stages(['reactions', 81], ['components', 45], ['capital-components', 126], ['hull-assembly', 1]), qty: 1, targetCount: 1, jobsTotal: 253, costTotal: '4180000000000', finishAt: '2026-12-21T08:00:00Z' },
  })], { p1: [LINKED] });
  const c = one(r.root, 'project-card');
  assert.equal(c.getAttribute('data-id'), 'p1');
  assert.equal(one(c, 'card-title').textContent, 'Avatar');
  assert.equal(one(c, 'card-qty').textContent, '1 unit');
  assert.equal(one(c, 'card-state').textContent, 'Running');
  assert.equal(one(c, 'card-state').getAttribute('data-s'), 'running');
  assert.deepEqual(texts(c, 'card-stage'), ['Reactions 0/81', 'Components 0/45', 'Capital components 0/126', 'Hull assembly 0/1', 'Delivered 0/253']);
  assert.deepEqual(byT(c, 'card-stage').map((x) => x.getAttribute('data-id')), ['Reactions', 'Components', 'Capital components', 'Hull assembly', 'Delivered']);
  assert.deepEqual(byT(c, 'card-stage').map((x) => x.getAttribute('data-s')), ['active', 'todo', 'todo', 'todo', 'todo']);
  assert.equal(c.textContent.includes('0 of 253 jobs delivered'), true);
  assert.equal(c.textContent.includes('Revision 2'), true);
  assert.equal(one(c, 'card-finish').textContent, 'Finish about Dec 21');
  assert.equal(one(c, 'card-cost').textContent, '41.80 B ISK');
  assert.equal(one(c, 'card-cost').getAttribute('title'), '41,800,000,000.00 ISK');
  assert.equal(one(c, 'card-progress').getAttribute('data-ok'), '0');
  assert.equal(one(c, 'card-progress').kids[0]!.attrs.get('style'), 'width:0%');
});

test('R6 B a card whose finish is a lower bound reads "Finish at least"', () => {
  const r = rig([entry('p1', { summary: { stages: stages(['components', 4]), jobsTotal: 4, finishAt: '2026-12-21T08:00:00Z', finishAtLeast: true } })], { p1: [LINKED] });
  assert.equal(one(one(r.root, 'project-card'), 'card-finish').textContent, 'Finish at least Dec 21');
});

test('a card has no Next line, no Today panel and none of the job-read parts', () => {
  const r = rig([entry('p1', { createdAt: '2026-11-03T10:00:00Z', summary: { stages: stages(['components', 4]), qty: 2, targetCount: 1, jobsTotal: 4, costTotal: '100', finishAt: '2026-12-09T08:00:00Z' } })]);
  one(r.root, 'tab-planned').fire('click');
  for (const t of ['card-next', 'today-panel', 'today-row', 'card-materials', 'card-running', 'card-replan', 'slots', 'age-jobs', 'age-stock', 'sign-in']) assert.equal(byT(r.root, t).length, 0, t);
});

test('the card of a project just created with newer prices says so beside its date, until Projects is left', () => {
  const r = rig([entry('p1', { createdAt: '2026-11-28T23:30:00Z' }), entry('p2', { createdAt: '2026-11-28T23:30:00Z' }), entry('p3', { createdAt: 'not a date' })]);
  const said = (): string[] => byT(r.root, 'project-card').map((x) => `${x.getAttribute('data-id')}:${texts(x, 'card-created').join()}`).sort();
  r.view.refresh('planned', { id: 'p1', text: 'with newer prices: 137.17 B \u2192 148.02 B ISK' });
  assert.deepEqual(said(), ['p1:Created Nov 28 with newer prices: 137.17 B \u2192 148.02 B ISK', 'p2:Created Nov 28', 'p3:']);
  r.view.refresh();
  assert.match(said()[0]!, /148\.02 B ISK$/, 'a redraw keeps it');
  r.view.leave();
  r.view.refresh();
  assert.equal(said()[0], 'p1:Created Nov 28');
  r.view.refresh('planned', { id: 'p3', text: 'with newer prices' });
  assert.equal(said()[2], 'p3:Created with newer prices');
});

test('T5.5 the card shows its created date from the index entry, in UTC, before the cost; a bad date draws nothing', () => {
  const r = rig([entry('p1', { createdAt: '2026-11-28T23:30:00Z', summary: { costTotal: '100' } }), entry('p2', { createdAt: 'not a date' })]);
  one(r.root, 'tab-planned').fire('click');
  const c = byT(r.root, 'project-card');
  assert.deepEqual(c.map((x) => `${x.getAttribute('data-id')}:${texts(x, 'card-created').join()}`).sort(), ['p1:Created Nov 28', 'p2:']);
  const p1 = c.find((x) => x.getAttribute('data-id') === 'p1')!;
  const meta = one(p1, 'card-created').parent!;
  const order = meta.kids.map((k) => k.getAttribute('data-t'));
  assert.equal(order.indexOf('card-created') < order.indexOf('card-cost'), true);
});

test('qty wording: a hull-assembly stage still says units (armor plates are not hulls); one is singular; several targets say N items', () => {
  const r = rig([
    entry('h1', { name: 'H1', summary: { stages: stages(['hull-assembly', 10]), qty: 10, targetCount: 1, jobsTotal: 10 } }),
    entry('u1', { name: 'U1', summary: { stages: stages(['components', 7]), qty: 40, targetCount: 1, jobsTotal: 7 } }),
    entry('u2', { name: 'U2', summary: { stages: stages(['components', 1]), qty: 1, targetCount: 1, jobsTotal: 1 } }),
    entry('m1', { name: 'M1', summary: { stages: stages(['components', 3], ['hull-assembly', 2]), targetCount: 3, jobsTotal: 5 } }),
    entry('m2', { name: 'M2', summary: { stages: stages(['components', 2]), targetCount: 2, jobsTotal: 2 } }),
    entry('n1', { name: 'N1', summary: {} }),
  ]);
  one(r.root, 'tab-planned').fire('click');
  const qty = (name: string): string => {
    const card = byT(r.root, 'project-card').find((c) => one(c, 'card-title').textContent === name)!;
    return byT(card, 'card-qty').map((x) => x.textContent).join('|');
  };
  assert.equal(qty('H1'), '10 units', 'a depth-0 product is not always a ship');
  assert.equal(qty('U1'), '40 units');
  assert.equal(qty('U2'), '1 unit');
  assert.equal(qty('M1'), '3 items');
  assert.equal(qty('M2'), '2 items');
  assert.equal(qty('N1'), '', 'no summary numbers: no qty text invented');
});

test('cost: three significant digits from the decimal string, B from a billion, M from a million, a plain figure below, absent means no total', () => {
  const cost = (v: string | undefined): string => {
    const r = rig([entry('p1', { summary: v === undefined ? {} : { costTotal: v } })]);
    one(r.root, 'tab-planned').fire('click');
    return byT(r.root, 'card-cost').map((x) => x.textContent).join('|');
  };
  assert.equal(cost('4180000000000'), '41.80 B ISK');
  assert.equal(cost('104000000000'), '1.04 B ISK');
  assert.equal(cost('61200000000'), '612 M ISK');
  assert.equal(cost('1250000000'), '12.5 M ISK');
  assert.equal(cost('100000000000'), '1.00 B ISK', 'exactly a billion');
  assert.equal(cost('100000000'), '1 M ISK', 'exactly a million');
  assert.equal(cost('123456'), '1,235 ISK');
  assert.equal(cost('0'), '0 ISK');
  assert.equal(cost(undefined), '—', 'no total: the board draws a dash');
});

test('finish: shown for a project that is not done and has a finish time, in UTC; never for a done one', () => {
  const r = rig([
    entry('p1', { name: 'P1', summary: { finishAt: '2026-01-04T23:30:00Z' } }),
    entry('p2', { name: 'P2' }),
    entry('d1', { name: 'D1', status: 'done', summary: { finishAt: '2026-12-21T08:00:00Z' } }),
  ]);
  one(r.root, 'tab-planned').fire('click');
  assert.deepEqual(texts(r.root, 'card-finish'), ['Finish about Jan 4']);
  one(r.root, 'tab-done').fire('click');
  assert.equal(byT(r.root, 'card-finish').length, 0);
});

test('stage chips: done stages are done, the first open one is active; no stages means no chip row and no Delivered chip', () => {
  const r = rig([
    entry('p1', { name: 'P1', summary: { stages: [{ kind: 'reactions', done: 4, total: 4 }, { kind: 'components', done: 1, total: 9 }, { kind: 'hull-assembly', done: 0, total: 1 }], jobsTotal: 14 } }),
    entry('p2', { name: 'P2', summary: { jobsTotal: 0 } }),
  ]);
  one(r.root, 'tab-planned').fire('click');
  const cards = byT(r.root, 'project-card');
  const p1 = cards.find((c) => one(c, 'card-title').textContent === 'P1')!;
  assert.deepEqual(byT(p1, 'card-stage').map((x) => x.getAttribute('data-s')), ['done', 'active', 'todo', 'todo']);
  assert.deepEqual(texts(p1, 'card-stage'), ['Reactions 4/4', 'Components 1/9', 'Hull assembly 0/1', 'Delivered 0/14']);
  const p2 = cards.find((c) => one(c, 'card-title').textContent === 'P2')!;
  assert.equal(byT(p2, 'card-stages').length, 0);
  assert.equal(byT(p2, 'card-stage').length, 0);
});

test('state chip: running (linked job), paused, planned, delivered (done), done by hand (archived)', () => {
  const r = rig(
    [entry('a', { name: 'a' }), entry('b', { name: 'b', status: 'paused' }), entry('c', { name: 'c' }), entry('d', { name: 'd', status: 'done' }), entry('e', { name: 'e', status: 'archived' })],
    { a: [LINKED], b: [LINKED] },
  );
  const chip = (tab: string, name: string): string => {
    one(r.root, `tab-${tab}`).fire('click');
    const c = byT(r.root, 'project-card').find((x) => one(x, 'card-title').textContent === name)!;
    return `${one(c, 'card-state').getAttribute('data-s')}:${one(c, 'card-state').textContent}`;
  };
  assert.equal(chip('active', 'a'), 'running:Running');
  assert.equal(chip('active', 'b'), 'paused:Paused');
  assert.equal(chip('planned', 'c'), 'planned:Planned');
  assert.equal(chip('done', 'd'), 'delivered:Delivered');
  assert.equal(chip('done', 'e'), 'done:Done (manual)');
});

test('the empty first run shows the board empty state with the wizard as the only action, tabs at zero', () => {
  const r = rig([]);
  const m = one(r.root, 'msg-empty');
  assert.equal(m.getAttribute('data-k'), 'empty');
  assert.equal(m.textContent, 'No projects yetPlan a build from a ship or a component. The wizard walks you through it.New project');
  assert.equal(one(r.root, 'tab-active').textContent, 'Active 0');
  assert.equal(one(r.root, 'tab-planned').textContent, 'Planned 0');
  assert.equal(one(r.root, 'tab-done').textContent, 'Done 0');
  assert.equal(one(r.root, 'tab-active').getAttribute('aria-selected'), 'true');
  const b = one(r.root, 'new-project');
  assert.equal(b.getAttribute('data-pri'), '1');
  b.fire('click');
  assert.equal(r.calls.newProject, 1);
  assert.equal(byT(r.root, 'project-card').length, 0);
});

test('Active with nothing active but projects waiting: the board message, Open Planned switches the tab', () => {
  const r = rig([entry('p1', { name: 'P1' }), entry('p2', { name: 'P2' })]);
  const m = one(r.root, 'msg-empty');
  assert.equal(m.textContent.startsWith('No active projectsA project is active once Industry sees a job of it in your ESI jobs. Your new projects are waiting in Planned.'), true);
  assert.equal(one(r.root, 'tab-active').textContent, 'Active 0');
  assert.equal(one(r.root, 'tab-planned').textContent, 'Planned 2');
  one(r.root, 'open-planned').fire('click');
  assert.equal(one(r.root, 'tab-planned').getAttribute('aria-selected'), 'true');
  assert.equal(byT(r.root, 'msg-empty').length, 0);
  assert.equal(byT(r.root, 'project-card').length, 2);
});

test('a Done card without a total draws a dash too', () => {
  const r = rig([entry('d1', { name: 'D1', status: 'done' })]);
  one(r.root, 'tab-done').fire('click');
  assert.equal(one(r.root, 'card-cost').textContent, '—');
});

test('paused with no linked job is Planned (D16 names only active-without-a-link; the rest of the open work waits there)', () => {
  const r = rig([entry('p', { name: 'P', status: 'paused' })]);
  assert.equal(one(r.root, 'tab-active').textContent, 'Active 0');
  assert.equal(one(r.root, 'tab-planned').textContent, 'Planned 1');
});

test('New project goes into the bar tools the host gives, not into the panel; it is gone when there are no projects', () => {
  const r = rig([entry('p1', { name: 'P1' })]);
  assert.equal(byT(r.root, 'new-project').length, 0, 'not in the panel');
  assert.equal(byT(r.tools, 'new-project').length, 1, 'in the bar tools');
  assert.equal(byT(r.tools, 'new-project')[0]!.getAttribute('data-pri'), '1');
  byT(r.tools, 'new-project')[0]!.fire('click');
  assert.equal(r.calls.newProject, 1);
  const e = rig([]);
  assert.equal(byT(e.tools, 'new-project').length, 0, 'the empty first run keeps its own button in the message');
  assert.equal(byT(e.root, 'new-project').length, 1);
});

test('New project is one button in a list with projects; it calls onNew; refresh(tab) re-reads the index and opens that tab', () => {
  const r = rig([entry('p1', { name: 'P1' })]);
  byT(r.tools, 'new-project')[0]!.fire('click');
  assert.equal(r.calls.newProject, 1);
  r.entries.push(entry('p2', { name: 'P2', createdAt: '2026-12-03T10:00:00Z' }));
  r.view.refresh('planned');
  assert.equal(one(r.root, 'tab-planned').getAttribute('aria-selected'), 'true');
  assert.deepEqual(texts(r.root, 'card-title'), ['P2', 'P1'], 'newest first');
  assert.equal(one(r.root, 'tab-planned').textContent, 'Planned 2');
});

test('Done or Planned empty while other projects exist: no message the board does not draw, an empty list', () => {
  const r = rig([entry('p1', { name: 'P1' })]);
  one(r.root, 'tab-done').fire('click');
  assert.equal(byT(r.root, 'project-card').length, 0);
  assert.equal(byT(r.root, 'msg-empty').length, 0);
});

test('cards are listed newest first', () => {
  const r = rig([entry('o', { name: 'Old', createdAt: '2026-12-01T10:00:00Z' }), entry('n', { name: 'New', createdAt: '2026-12-03T10:00:00Z' }), entry('m', { name: 'Mid', createdAt: '2026-12-02T10:00:00Z' })]);
  one(r.root, 'tab-planned').fire('click');
  assert.deepEqual(texts(r.root, 'card-title'), ['New', 'Mid', 'Old']);
});

// ---- The Next line and the Today panel, read from the runner's latest answers (a seam: boot wires the runner later) ----------
type NextRec = Record<string, unknown>;
const nx = (kind: string, typeId: number, o: NextRec = {}): NextRec => ({ kind, jobIds: [`${typeId}:1:0`], typeId, quantity: null, from: null, to: null, reason: null, ...o });
function today(entries: ProjectEntry[], nextOf: Record<string, NextRec[]>, priority?: string[]) {
  const settings = { priority };
  const runner = { latest: (id: string) => (nextOf[id] === undefined ? undefined : { ok: true as const, result: { next: nextOf[id] } }) };
  (globalThis as { document: unknown }).document = doc;
  const root = mount(doc.createElement('div'));
  const tools = mount(doc.createElement('div'));
  const facts: Record<string, Fact[]> = Object.fromEntries(entries.map((e) => [e.id, [LINKED]]));
  const deps = {
    store: { getProjectIndex: () => entries, getFacts: (id: string) => facts[id] ?? [], getSettings: () => settings },
    onNew: () => undefined, tools: tools as unknown as HTMLElement, runner,
    typeName: (t: number) => ({ 100: 'Capital Armor Plates', 200: 'Tritanium' } as Record<number, string>)[t], placeName: (p: number) => (p === 7 ? 'Home' : undefined),
  } as unknown as ProjectsDeps;
  const view = mountProjects(root as unknown as HTMLElement, deps);
  return { root, view, settings };
}

test('the card has a Next line from the first next step of its run, and none without a run', () => {
  const r = today([entry('a1', { name: 'Avatar' }), entry('a2', { name: 'Nyx' })], { a1: [nx('deliver', 100, { jobIds: ['100:1:0', '100:1:1', '100:1:2'] }), nx('start', 200)] });
  const cards = byT(r.root, 'project-card');
  assert.equal(byT(cards[0]!, 'card-next').length, 1);
  assert.equal(one(cards[0]!, 'card-next').textContent, 'Deliver 3 jobs of Capital Armor Plates');
  assert.equal(byT(cards[1]!, 'card-next').length, 0, 'no run, no line');
});

test('K1 review: a done or archived card has no Next line, even when the runner still holds a next step for it', () => {
  const r = today([entry('d1', { name: 'Done', status: 'done' }), entry('d2', { name: 'Archived', status: 'archived' })], { d1: [nx('deliver', 100)], d2: [nx('start', 200)] });
  one(r.root, 'tab-done').fire('click');
  const cards = byT(r.root, 'project-card');
  assert.equal(cards.length, 2);
  for (const c of cards) assert.equal(byT(c, 'card-next').length, 0, c.getAttribute('data-id') ?? '');
});

test('the Today panel lists the next steps of the active projects in project order, one row per project and verb', () => {
  const r = today([entry('a1', { name: 'Avatar' }), entry('a2', { name: 'Nyx' })], {
    a1: [nx('deliver', 100), nx('deliver', 100, { jobIds: ['100:1:1'] }), nx('haul', 200, { from: 3, to: 7 })], a2: [nx('buy', 200, { quantity: 84000 }), nx('blocked', 100, { reason: 'No blueprint' })],
  });
  const panel = one(r.root, 'today-panel');
  assert.equal(panel.kids[0]!.textContent, 'Today, across projects');
  assert.deepEqual(byT(panel, 'today-row').map((x) => x.getAttribute('data-g')), ['deliver', 'haul', 'buy', 'blocked']);
  assert.deepEqual(byT(panel, 'today-row').map((x) => x.kids[0]!.textContent), ['Deliver', 'Haul', 'Buy', 'Blocked']);
  assert.match(byT(panel, 'today-row')[0]!.textContent, /Avatar: 2 jobs of Capital Armor Plates/);
  assert.match(byT(panel, 'today-row')[1]!.textContent, /Avatar: Tritanium to Home/);
  assert.match(byT(panel, 'today-row')[2]!.textContent, /Nyx: 84,000 Tritanium/);
  assert.match(byT(panel, 'today-row')[3]!.textContent, /Nyx: Capital Armor Plates · No blueprint/);
});

test('settings.priority orders the Today rows; a reorder plus refresh swaps them', () => {
  const r = today([entry('a1', { name: 'Avatar' }), entry('a2', { name: 'Nyx' })], { a1: [nx('start', 100)], a2: [nx('start', 200)] });
  const names = (): string[] => byT(r.root, 'today-row').map((x) => x.textContent.split(':')[0]!.replace(/^Start/, ''));
  assert.deepEqual(names(), ['Avatar', 'Nyx']);
  r.settings.priority = ['a2', 'a1'];
  r.view.refresh();
  assert.deepEqual(names(), ['Nyx', 'Avatar']);
});

test('no Today panel without a next step, on the Planned tab, or without a runner', () => {
  const r = today([entry('a1')], { a1: [] });
  assert.equal(byT(r.root, 'today-panel').length, 0);
  const q = today([entry('a1')], { a1: [nx('start', 100)] });
  one(q.root, 'tab-planned').fire('click');
  assert.equal(byT(q.root, 'today-panel').length, 0);
});

// ---- The Today Free slots row, from the live sources of the runner's last Track call --------------------------------------------
const NOW = Date.parse('2026-12-06T12:00:00Z');
const job = (owner: number, activity: number, status: string, endAt: number | null): Record<string, unknown> => ({
  jobId: owner * 10 + activity, activity, blueprintTypeId: 1, productTypeId: 2, runs: 1, licensedRuns: 1, status, startAt: NOW - 3_600_000, endAt,
  facilityId: 1, placeId: 1, holder: 'char', ownerKey: String(owner), installedByCountedCharacter: true,
});
function slotsToday(nextOf: Record<string, NextRec[]>, live: { slots?: Map<number, Record<string, number>>; jobs?: Array<Record<string, unknown>> } | null, extra: { assist?: boolean; suggest?: ProjectsDeps['suggest']; characters?: Array<{ id: number; name: string }> } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const runner = { latest: (id: string) => (nextOf[id] === undefined ? undefined : { ok: true as const, result: { next: nextOf[id] } }), context: () => (live === null ? undefined : { live, ctx: {} }) };
  const root = mount(doc.createElement('div'));
  const deps = {
    store: { getProjectIndex: () => [entry('a1', { name: 'Avatar' })], getFacts: () => [LINKED], getSettings: () => (extra.assist === true ? { assist: true } : {}) },
    onNew: () => undefined, tools: mount(doc.createElement('div')) as unknown as HTMLElement, runner, nowMs: () => NOW,
    ...(extra.suggest !== undefined ? { suggest: extra.suggest } : {}),
    characters: extra.characters ?? [{ id: 1, name: 'Pilot A' }, { id: 2, name: 'Pilot B' }],
    typeName: (t: number) => ({ 100: 'Capital Armor Plates', 200: 'Tritanium' } as Record<number, string>)[t],
  } as unknown as ProjectsDeps;
  mountProjects(root as unknown as HTMLElement, deps);
  return root;
}
const FULL = { manufacturing: 2, reactions: 1, science: 0 };

test('T2.5 Today has one Free slots row after Deliver and Start: free slots now per character and when the next one frees', () => {
  const root = slotsToday({ a1: [nx('deliver', 100), nx('haul', 200, { to: 7 })] }, {
    slots: new Map([[1, FULL], [2, FULL]]),
    jobs: [job(1, 1, 'active', NOW + 42 * 60_000), job(1, 1, 'active', NOW + 3 * 3_600_000), job(1, 11, 'active', NOW + 2 * 3_600_000), job(2, 1, 'active', NOW + 5 * 3_600_000)],
  });
  const rows = byT(root, 'today-row');
  assert.deepEqual(rows.map((x) => x.getAttribute('data-g')), ['deliver', 'slots', 'haul']);
  const s = rows[1]!;
  assert.equal(s.getAttribute('data-id'), 'slots');
  assert.deepEqual([s.kids[0]!.textContent, s.kids[0]!.getAttribute('data-g')], ['Free slots', 'slots']);
  assert.equal(s.kids[1]!.textContent, 'Pilot B: 1 manufacturing, 1 reaction slots free.');
  assert.equal(s.kids[2]!.textContent, 'next frees in 42 min');
});

test('KI-54: "next frees in" counts down, goes on to the next job and ends with the last one', async () => {
  const clock = new FakeClock(NOW);
  const root = slotsToday({ a1: [] }, { slots: new Map([[1, FULL]]), jobs: [job(1, 1, 'active', NOW + 42 * 60_000), job(1, 11, 'active', NOW + 2 * 3_600_000)] });
  const e = byT(root, 'today-row')[0]!.kids[2]!;
  const stop = tickAges(root as unknown as Element, clock.now, clock);
  assert.equal(e.textContent, 'next frees in 42 min');
  await clock.advance(12 * 60_000);
  assert.equal(e.textContent, 'next frees in 30 min');
  await clock.advance(48 * 60_000);
  assert.equal(e.textContent, 'next frees in 1 h');
  await clock.advance(61 * 60_000);
  assert.equal(e.textContent, '');
  stop();
});

test('T2.5 every slot in use: the row says so and when the next one frees; a character with unread skills counts one slot per pool', () => {
  const root = slotsToday({ a1: [nx('start', 100)] }, {
    slots: new Map([[1, { manufacturing: 1, reactions: 0, science: 0 }]]),
    jobs: [job(1, 1, 'active', NOW + 2 * 3_600_000), job(2, 1, 'ready', null), job(2, 11, 'paused', null), job(2, 5, 'active', NOW + 3_600_000)],
  });
  const s = byT(root, 'today-row').find((x) => x.getAttribute('data-g') === 'slots')!;
  assert.equal(s.kids[1]!.textContent, 'No slots free.');
  assert.equal(s.kids[2]!.textContent, 'next frees in 1 h');
});

test('T2.5 no Free slots row without the jobs read, without live sources, or with nothing free and nothing running', () => {
  const g = (root: El): string[] => byT(root, 'today-row').map((x) => x.getAttribute('data-g')!);
  assert.deepEqual(g(slotsToday({ a1: [nx('start', 100)] }, { slots: new Map([[1, FULL]]) })), ['start']);
  assert.deepEqual(g(slotsToday({ a1: [nx('start', 100)] }, null)), ['start']);
  assert.deepEqual(g(slotsToday({ a1: [nx('start', 100)] }, { slots: new Map([[1, { manufacturing: 0, reactions: 0, science: 0 }], [2, { manufacturing: 0, reactions: 0, science: 0 }]]), jobs: [] })), ['start']);
});

test('T2.5 the Free slots row shows alone when no project has a Deliver, Start or other step today', () => {
  const root = slotsToday({ a1: [] }, { slots: new Map([[1, FULL]]), jobs: [job(1, 1, 'active', NOW + 42 * 60_000)] });
  assert.equal(byT(root, 'today-panel').length, 1);
  const rows = byT(root, 'today-row');
  assert.deepEqual(rows.map((x) => x.getAttribute('data-g')), ['slots']);
  assert.match(rows[0]!.kids[1]!.textContent, /^Pilot A: 1 manufacturing, 1 reaction slots free\. /);
});

// ---- The Free slots row names Assist's suggestion when Settings.assist is on ------------------------------------------------
const SLOTS_LIVE = { slots: new Map([[1, FULL], [2, FULL]]), jobs: [job(1, 1, 'active', NOW + 42 * 60_000)] };
const sugg = (member: string[]) => async () => ({ key: 'k1', proposals: member.map((m, i) => ({ pin: { target: `j${i}`, characterId: 1 }, kind: 'assign' as const, member: m })) });
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));
const slotRow = (root: El): El => byT(root, 'today-row').find((x) => x.getAttribute('data-g') === 'slots')!;

test('T3.5 assist on and proposals for a character: the Free slots row adds the suggestion and the "assist on" tag', async () => {
  const root = slotsToday({ a1: [] }, SLOTS_LIVE, { assist: true, suggest: sugg(['Pilot B', 'Pilot B']) });
  await settle();
  const s = slotRow(root);
  assert.equal(s.kids[1]!.textContent, 'Pilot A: 1 manufacturing, 1 reaction slots free. Pilot B: 2 manufacturing, 1 reaction slots free. Suggest the 2 jobs.');
  assert.equal(s.kids[2]!.textContent, 'assist on');
});

/** `n` pilots, each with 2 manufacturing and 1 reaction slot; pilot 1 has one manufacturing job, so one slot fewer. */
const crowd = (n: number) => ({
  characters: Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `P${i + 1}` })),
  live: { slots: new Map(Array.from({ length: n }, (_, i) => [i + 1, FULL] as const)), jobs: [job(1, 1, 'active', NOW + 42 * 60_000)] },
});

test('Free slots: up to 5 pilots with free slots are listed, more are summed up in one sentence', () => {
  const five = crowd(5), six = crowd(6);
  assert.equal(slotRow(slotsToday({ a1: [] }, five.live, { characters: five.characters })).kids[1]!.textContent,
    'P1: 1 manufacturing, 1 reaction slots free. ' + ['P2', 'P3', 'P4', 'P5'].map((p) => `${p}: 2 manufacturing, 1 reaction slots free.`).join(' '));
  const s = slotRow(slotsToday({ a1: [] }, six.live, { characters: six.characters }));
  assert.equal(s.kids[1]!.textContent, '6 pilots: 11 manufacturing, 6 reaction slots free.');
  assert.equal(s.kids[2]!.textContent, 'next frees in 42 min');
  // The pools keep their order when the first pilot has only a science slot free.
  const sci = crowd(6);
  sci.live.slots.set(1, { manufacturing: 1, reactions: 0, science: 3 } as typeof FULL);
  assert.equal(slotRow(slotsToday({ a1: [] }, sci.live, { characters: sci.characters })).kids[1]!.textContent, '6 pilots: 10 manufacturing, 5 reaction, 3 science slots free.');
  // A pilot with every slot in use is not one of the pilots with free slots: five are left, so they are listed.
  six.live.slots.set(6, { manufacturing: 0, reactions: 0, science: 0 } as typeof FULL);
  assert.match(slotRow(slotsToday({ a1: [] }, six.live, { characters: six.characters })).kids[1]!.textContent, /^P1: .* P5: 2 manufacturing, 1 reaction slots free\.$/);
});

test('Free slots with many pilots: the sums, then at most 5 pilots with a suggestion and how many more have one', async () => {
  const c = crowd(22);
  const text = async (members: string[]): Promise<string[]> => {
    const root = slotsToday({ a1: [] }, c.live, { characters: c.characters, assist: true, suggest: sugg(members) });
    await settle();
    return [slotRow(root).kids[1]!.textContent, slotRow(root).kids[2]!.textContent];
  };
  const SUM = '22 pilots: 43 manufacturing, 22 reaction slots free.';
  const line = (p: string, k: string): string => `${p}: 2 manufacturing, 1 reaction slots free. Suggest the ${k}.`;
  assert.deepEqual(await text([]), [SUM, 'next frees in 42 min']);
  assert.deepEqual(await text(['P9', 'P3', 'P9']), [`${SUM} ${line('P3', '1 job')} ${line('P9', '2 jobs')}`, 'assist on']);
  const five = ['P2', 'P3', 'P4', 'P5', 'P6'], shown = five.map((p) => line(p, '1 job')).join(' ');
  assert.deepEqual(await text(five), [`${SUM} ${shown}`, 'assist on']);
  assert.deepEqual(await text([...five, 'P7']), [`${SUM} ${shown} And 1 more pilot with suggestions.`, 'assist on']);
  assert.deepEqual(await text([...five, 'P7', 'P8', 'P20']), [`${SUM} ${shown} And 3 more pilots with suggestions.`, 'assist on']);
});

test('T3.5 assist off, no suggest dep, no proposals or an error: the row is the T2.5 row, nothing is asked when off', async () => {
  let asked = 0;
  const ask = async () => { asked++; return sugg(['Pilot B'])(); };
  const off = slotsToday({ a1: [] }, SLOTS_LIVE, { suggest: ask });
  await settle();
  assert.equal(asked, 0);
  assert.equal(slotRow(off).kids[2]!.textContent, 'next frees in 42 min');
  for (const sg of [undefined, async () => null, async () => undefined, async () => ({ error: 'no' }), sugg([]), sugg(['Somebody Else'])]) {
    const root = slotsToday({ a1: [] }, SLOTS_LIVE, { assist: true, ...(sg === undefined ? {} : { suggest: sg as never }) });
    await settle();
    assert.equal(slotRow(root).kids[2]!.textContent, 'next frees in 42 min');
    assert.doesNotMatch(slotRow(root).kids[1]!.textContent, /Suggest/);
  }
});

test('M8 review F: the suggestion is asked for the project the Free slots row counts (the first with a context), and an error is not asked again on each draw', async () => {
  (globalThis as { document: unknown }).document = doc;
  const asked: string[] = [];
  let now = NOW;
  const runner = { latest: () => ({ ok: true as const, result: { next: [] } }), context: (id: string) => (id === 'a2' ? { live: SLOTS_LIVE, ctx: {} } : undefined) };
  const root = mount(doc.createElement('div'));
  const deps = {
    store: { getProjectIndex: () => [entry('a1', { name: 'Avatar' }), entry('a2', { name: 'Nyx' })], getFacts: () => [LINKED], getSettings: () => ({ assist: true }) },
    onNew: () => undefined, tools: mount(doc.createElement('div')) as unknown as HTMLElement, runner, nowMs: () => now,
    suggest: async (id: string) => { asked.push(id); return { error: 'no' }; },
    characters: [{ id: 1, name: 'Pilot A' }, { id: 2, name: 'Pilot B' }],
    typeName: () => undefined,
  } as unknown as ProjectsDeps;
  const view = mountProjects(root as unknown as HTMLElement, deps);
  await settle();
  assert.deepEqual(asked, ['a2']);
  view.refresh(); view.refresh(); await settle();
  assert.deepEqual(asked, ['a2'], 'an error answer is kept, the engine is not called per draw');
  now += 10 * 60_000;
  view.refresh(); await settle();
  assert.deepEqual(asked, ['a2', 'a2'], 'asked again once the kept error is old');
});

test('T2.5 there is no Invention row (ruling Q11): an invention step draws nothing', () => {
  const r = today([entry('a1', { name: 'Avatar' })], { a1: [nx('invention', 100), nx('start', 200)] });
  assert.deepEqual(byT(r.root, 'today-row').map((x) => x.getAttribute('data-g')), ['start']);
});

// ---- The priority editor (the board's Change priority frames) ---------------------------------------------------------------
type Held = { typeId: number; units: number; of: number; by: string[] };
function prio(entries: ProjectEntry[], o: { priority?: string[]; held?: Record<string, Held>; extra?: Record<string, unknown>; onPriorityChange?: () => void; failSave?: boolean } = {}) {
  const settings: Record<string, unknown> = { ...(o.priority === undefined ? {} : { priority: o.priority }), ...(o.extra ?? {}) };
  const writes: Array<Record<string, unknown>> = [];
  (globalThis as { document: unknown }).document = doc;
  const root = mount(doc.createElement('div'));
  const tools = mount(doc.createElement('div'));
  const facts: Record<string, Fact[]> = Object.fromEntries(entries.filter((e) => e.status === 'active').map((e) => [e.id, [LINKED]]));
  const deps = {
    store: {
      getProjectIndex: () => entries, getFacts: (id: string) => facts[id] ?? [], getSettings: () => ({ ...settings }),
      setSettings: (s: Record<string, unknown>) => { if (o.failSave === true) return Promise.reject(new Error('full')); writes.push(s); Object.keys(settings).forEach((k) => delete settings[k]); Object.assign(settings, s); return Promise.resolve(); },
      getRev: (id: string) => ({ input: { reserve: { reserve: id === 'a1' || id === 'a2' } } }),
    },
    onNew: () => undefined, tools: tools as unknown as HTMLElement,
    typeName: (t: number) => ({ 100: 'Capital Armor Plates' } as Record<number, string>)[t],
    held: (id: string) => o.held?.[id] ?? null,
    ...(o.onPriorityChange === undefined ? {} : { onPriorityChange: o.onPriorityChange }),
  } as unknown as ProjectsDeps;
  const view = mountProjects(root as unknown as HTMLElement, deps);
  return { root, tools, view, writes, settings };
}
const three = (): ProjectEntry[] => [
  entry('a1', { name: 'Avatar', createdAt: '2026-11-28T10:00:00Z', summary: { qty: 1, stages: stages(['hull-assembly', 1]) } }),
  entry('a2', { name: 'Nyx', createdAt: '2026-12-01T10:00:00Z', summary: { qty: 1, stages: stages(['hull-assembly', 1]) } }),
  entry('a3', { name: 'Ishtar', status: 'paused', createdAt: '2026-12-04T10:00:00Z' }),
];
const rows = (r: { root: El }): string[] => byT(r.root, 'priority-row').map((x) => x.getAttribute('data-id')!);
const dis = (e: El): boolean => e.getAttribute('disabled') !== null;
const active = (): string | null => doc.activeElement?.getAttribute('data-t') ?? null;

test('T5.3 the bar has Change priority only when the store can save; it opens the editor with the projects in order, reserve chips and end arrows off', () => {
  const none = today([entry('a1')], {});
  assert.equal(byT(none.root, 'priority-editor').length, 0);
  const r = prio(three(), { priority: ['a2', 'a1'] });
  assert.equal(byT(r.root, 'priority-editor').length, 0, 'closed at first');
  one(r.tools, 'change-priority').focus();
  one(r.tools, 'change-priority').fire('click');
  const box = one(r.root, 'priority-editor');
  assert.equal(box.getAttribute('role'), 'dialog');
  assert.equal(box.getAttribute('aria-modal'), 'true');
  assert.equal(box.getAttribute('aria-label'), 'Change priority');
  assert.deepEqual(rows(r), ['a2', 'a1', 'a3'], 'settings.priority first, then the creation order');
  assert.deepEqual(byT(r.root, 'priority-row').map((x) => x.getAttribute('aria-selected')), ['true', 'false', 'false']);
  assert.deepEqual(texts(r.root, 'priority-reserve'), ['Reserves', 'Reserves', 'No reserve']);
  assert.deepEqual(byT(r.root, 'priority-reserve').map((x) => x.getAttribute('data-s')), ['esi', 'esi', 'manual']);
  assert.deepEqual(byT(r.root, 'priority-up').map(dis), [true, false, false]);
  assert.deepEqual(byT(r.root, 'priority-down').map(dis), [false, false, true]);
  assert.equal(byT(r.root, 'priority-up')[1]!.getAttribute('aria-label'), 'Move Avatar up');
  assert.equal(byT(r.root, 'priority-row')[0]!.textContent.includes('1 unit · running'), true);
  assert.equal(dis(one(r.root, 'priority-save')), true, 'nothing to save yet');
  assert.equal(byT(r.root, 'priority-why').length, 0);
  assert.equal(one(r.root, 'priority-keys').textContent, 'Keyboard: ↑ and ↓ select a project, Alt+↑ and Alt+↓ move it, Enter saves, Esc cancels.');
});

test('T5.3 a move announces itself and turns Save on; Save writes settings.priority beside the other settings and closes; focus goes back to the opener', async () => {
  const r = prio(three(), { priority: ['a2', 'a1'], extra: { notifications: { jobFinished: false }, priority2: 1 } });
  one(r.tools, 'change-priority').focus();
  one(r.tools, 'change-priority').fire('click');
  byT(r.root, 'priority-down')[0]!.fire('click');
  assert.deepEqual(rows(r), ['a1', 'a2', 'a3']);
  assert.equal(one(r.root, 'priority-moved').textContent, 'Nyx moved to 2 of 3. Save order to keep it.');
  assert.equal(one(r.root, 'priority-moved').getAttribute('role'), 'status');
  assert.equal(dis(one(r.root, 'priority-save')), false);
  one(r.root, 'priority-save').fire('click');
  await new Promise((f) => setTimeout(f, 0));
  assert.deepEqual(r.writes.map((w) => w.priority), [['a1', 'a2', 'a3']]);
  assert.deepEqual(r.writes[0]!.notifications, { jobFinished: false }, 'the other settings stay');
  assert.equal(r.writes[0]!.priority2, 1);
  assert.equal(byT(r.root, 'priority-editor').length, 0);
  assert.equal(active(), 'change-priority');
});

test('T5.3 a saved order asks for a run once; a failed save asks for none', async () => {
  let runs = 0;
  const r = prio(three(), { priority: ['a2', 'a1'], onPriorityChange: () => { runs++; } });
  one(r.tools, 'change-priority').fire('click');
  byT(r.root, 'priority-down')[0]!.fire('click');
  one(r.root, 'priority-save').fire('click');
  await new Promise((f) => setTimeout(f, 0));
  assert.equal(runs, 1);
  const f = prio(three(), { priority: ['a2', 'a1'], failSave: true, onPriorityChange: () => { runs++; } });
  one(f.tools, 'change-priority').fire('click');
  byT(f.root, 'priority-down')[0]!.fire('click');
  one(f.root, 'priority-save').fire('click');
  await new Promise((g) => setTimeout(g, 0));
  assert.equal(runs, 1, 'no run after a refused write');
});

test('T5.3 Alt+arrows move, plain arrows select, Enter saves, Esc and Cancel write nothing and give focus back', async () => {
  const r = prio(three());
  one(r.tools, 'change-priority').focus();
  one(r.tools, 'change-priority').fire('click');
  const box = (): El => one(r.root, 'priority-editor');
  const sel = (): string => byT(r.root, 'priority-row').find((x) => x.getAttribute('aria-selected') === 'true')!.getAttribute('data-id')!;
  box().fire('keydown', { key: 'ArrowDown' });
  assert.equal(sel(), 'a2');
  assert.deepEqual(rows(r), ['a1', 'a2', 'a3'], 'a plain arrow moves nothing');
  box().fire('keydown', { key: 'ArrowUp', altKey: true });
  assert.deepEqual(rows(r), ['a2', 'a1', 'a3']);
  assert.equal(sel(), 'a2');
  box().fire('keydown', { key: 'Escape' });
  assert.equal(byT(r.root, 'priority-editor').length, 0);
  assert.equal(r.writes.length, 0);
  assert.equal(active(), 'change-priority');
  one(r.tools, 'change-priority').fire('click');
  assert.deepEqual(rows(r), ['a1', 'a2', 'a3'], 'a cancelled move is gone');
  byT(r.root, 'priority-down')[0]!.fire('click');
  one(r.root, 'priority-cancel').fire('click');
  assert.equal(byT(r.root, 'priority-editor').length, 0);
  assert.equal(r.writes.length, 0);
  one(r.tools, 'change-priority').fire('click');
  box().fire('keydown', { key: 'Enter' });
  assert.equal(r.writes.length, 0, 'Enter with nothing moved saves nothing');
  box().fire('keydown', { key: 'ArrowDown', altKey: true });
  box().fire('keydown', { key: 'Enter' });
  await new Promise((f) => setTimeout(f, 0));
  assert.deepEqual(r.writes.map((w) => w.priority), [['a2', 'a1', 'a3']]);
});

test('T5.3 one project says so and only closes; none draws the empty message and Close', () => {
  const one1 = prio([entry('a1', { name: 'Avatar' })]);
  one(one1.tools, 'change-priority').focus();
  one(one1.tools, 'change-priority').fire('click');
  assert.equal(one(one1.root, 'priority-single').textContent, 'Avatar is the only project, so it is first. Order matters once a second project is planned.');
  assert.equal(byT(one1.root, 'priority-save').length, 0);
  assert.deepEqual([byT(one1.root, 'priority-up')[0]!, byT(one1.root, 'priority-down')[0]!].map(dis), [true, true]);
  one(one1.root, 'priority-close').fire('click');
  assert.equal(byT(one1.root, 'priority-editor').length, 0);
  assert.equal(active(), 'change-priority');
  const none = prio([]);
  one(none.tools, 'change-priority').fire('click');
  assert.equal(byT(none.root, 'priority-empty').length, 1);
  assert.equal(one(none.root, 'priority-empty').getAttribute('data-k'), 'empty');
  assert.equal(byT(none.root, 'priority-row').length, 0);
  one(none.root, 'priority-close').fire('click');
  assert.equal(byT(none.root, 'priority-editor').length, 0);
});

test('no Revision text when headRev is 1', () => {
  const r = rig([entry('p1', { name: 'Avatar', headRev: 1 })], { p1: [LINKED] });
  assert.equal(one(r.root, 'project-card').textContent.includes('Revision'), false);
});

test('T5.3 the Today panel names a project whose stock a higher one holds; its Change priority opens the editor on that project with the reason', () => {
  const held: Record<string, Held> = { a2: { typeId: 100, units: 40, of: 120, by: ['Avatar'] } };
  const r = prio(three(), { held });
  const row = byT(r.root, 'today-row').find((x) => x.getAttribute('data-id') === 'reserved')!;
  assert.equal(row.getAttribute('data-g'), 'blocked');
  assert.equal(row.kids[0]!.textContent, 'Set aside');
  assert.equal(row.kids[1]!.textContent, 'Nyx: 40 of 120 Capital Armor Plates in stock are set aside for Avatar, which is higher in priority.');
  const b = row.kids.find((k) => k.getAttribute('data-t') === 'change-priority')!;
  assert.equal(b.getAttribute('data-id'), 'a2');
  b.focus();
  b.fire('click');
  assert.equal(byT(r.root, 'priority-row').find((x) => x.getAttribute('aria-selected') === 'true')!.getAttribute('data-id'), 'a2');
  assert.equal(one(r.root, 'priority-why').textContent, 'Nyx is short 40 Capital Armor Plates. Avatar is higher in priority and reserves them. Move Nyx up to let it take free stock first.');
  one(r.root, 'priority-cancel').fire('click');
  assert.equal(byT(r.root, 'priority-editor').length, 0);
  assert.equal(byT(r.root, 'priority-why').length, 0);
});

test('T5.3 openPriority(id) from the Tree selects that project; with nothing held there is no reason line', () => {
  const r = prio(three());
  r.view.openPriority('a1');
  assert.equal(byT(r.root, 'priority-row').find((x) => x.getAttribute('aria-selected') === 'true')!.getAttribute('data-id'), 'a1');
  assert.equal(byT(r.root, 'priority-why').length, 0);
});

// ---- pause, resume, mark done and delete on a card; delete asks first ----

function ctl(entries: ProjectEntry[], o: { failDelete?: boolean; failAfterIndex?: boolean } = {}) {
  (globalThis as { document: unknown }).document = doc;
  const root = mount(doc.createElement('div'));
  const tools = mount(doc.createElement('div'));
  const calls: string[] = [];
  let changed = 0;
  const facts: Record<string, Fact[]> = Object.fromEntries(entries.filter((e) => e.status !== 'done' && e.status !== 'archived').map((e) => [e.id, [LINKED]]));
  const deps = {
    store: {
      getProjectIndex: () => entries, getFacts: (id: string) => facts[id] ?? [],
      setStatus: (id: string, status: ProjectEntry['status']) => { calls.push(`status ${id} ${status}`); const i = entries.findIndex((e) => e.id === id); entries[i] = { ...entries[i]!, status }; return Promise.resolve(); },
      deleteProject: (id: string) => {
        calls.push(`delete ${id}`);
        if (o.failDelete === true) return Promise.reject(new Error('host refused'));
        // the real Store takes the index entry first, then the revisions and facts: a later key can still fail
        if (o.failAfterIndex === true) { entries.splice(entries.findIndex((e) => e.id === id), 1); return Promise.reject(new Error('host refused')); }
        entries.splice(entries.findIndex((e) => e.id === id), 1); return Promise.resolve();
      },
    },
    onNew: () => undefined, tools: tools as unknown as HTMLElement,
    onStatusChange: () => { changed++; },
  } as unknown as ProjectsDeps;
  const view = mountProjects(root as unknown as HTMLElement, deps);
  return { root, view, calls, changed: () => changed };
}
const acts = (root: El, id: string): string[] => byT(root, 'card-actions').filter((x) => x.parentNode?.getAttribute('data-id') === id)
  .flatMap((x) => x.querySelectorAll('[data-t]')).map((b) => `${b.getAttribute('data-t')}:${b.textContent}`);
const tick = (): Promise<void> => new Promise((res) => setTimeout(res, 0));
const hit = (root: El, t: string, id: string): El => byT(root, t).find((x) => x.getAttribute('data-id') === id)!;

test('K1.8 every card carries its controls: Pause, Mark done and Delete while it runs; Resume and Delete when paused; Delete only when done', () => {
  const r = ctl([entry('a1'), entry('a2', { status: 'paused' }), entry('d1', { status: 'done' }), entry('d2', { status: 'archived' })]);
  assert.deepEqual(acts(r.root, 'a1'), ['project-pause:Pause', 'project-done:Mark done', 'project-delete:Delete']);
  assert.deepEqual(acts(r.root, 'a2'), ['project-resume:Resume', 'project-delete:Delete']);
  assert.equal(hit(r.root, 'project-delete', 'a1').getAttribute('data-bad'), '1');
  assert.equal(hit(r.root, 'project-delete', 'a1').getAttribute('class'), 'in-btn');
  assert.equal(byT(r.root, 'card-actions')[0]!.getAttribute('class'), 'in-bact');
  const note = one(r.root, 'card-paused-note');
  assert.equal(note.getAttribute('class'), 'in-card-next');
  assert.match(note.textContent, /^Paused\. Industry stops tracking this project and sets nothing aside for it\. Resume to track it again\.$/);
  r.view.refresh('done');
  assert.deepEqual(acts(r.root, 'd1'), ['project-delete:Delete']);
  assert.deepEqual(acts(r.root, 'd2'), ['project-delete:Delete']);
  assert.equal(one(r.root, 'card-done-note').parentNode?.getAttribute('data-id'), 'd2', 'only the project marked done by hand says so');
  assert.equal(byT(r.root, 'card-state').find((x) => x.parentNode?.parentNode?.getAttribute('data-id') === 'd2')!.getAttribute('data-s'), 'done');
});

test('K1.8 Pause, Resume and Mark done write the status, redraw and ask for a run; Mark done is archived (chip Done (manual))', async () => {
  const r = ctl([entry('a1')]);
  hit(r.root, 'project-pause', 'a1').fire('click', {});
  await tick();
  assert.deepEqual(r.calls, ['status a1 paused']);
  assert.equal(r.changed(), 1);
  assert.deepEqual(acts(r.root, 'a1'), ['project-resume:Resume', 'project-delete:Delete']);
  hit(r.root, 'project-resume', 'a1').fire('click', {});
  await tick();
  hit(r.root, 'project-done', 'a1').fire('click', {});
  await tick();
  assert.deepEqual(r.calls, ['status a1 paused', 'status a1 active', 'status a1 archived']);
  assert.equal(r.changed(), 3);
  r.view.refresh('done');
  assert.equal(one(r.root, 'card-state').textContent, 'Done (manual)');
});

test('K1.8 a paused project is not in Today', () => {
  (globalThis as { document: unknown }).document = doc;
  const root = mount(doc.createElement('div'));
  const entries = [entry('a1', { status: 'paused' })];
  mountProjects(root as unknown as HTMLElement, {
    store: { getProjectIndex: () => entries, getFacts: () => [LINKED] }, onNew: () => undefined, tools: mount(doc.createElement('div')) as unknown as HTMLElement,
    runner: { latest: () => ({ ok: true, result: { next: [{ kind: 'deliver', jobIds: ['1:1:0'], typeId: 1, quantity: null, from: null, to: null, reason: null }] } }) } as unknown as ProjectsDeps['runner'],
  });
  assert.equal(byT(root, 'today-panel').length, 0);
});

test('K1.8 Delete asks first: the dialog names the project; Cancel and Esc write nothing; Delete project removes it and asks for a run', async () => {
  const r = ctl([entry('a1', { name: 'Nyx' }), entry('a2')]);
  hit(r.root, 'project-delete', 'a1').fire('click', {});
  const box = one(r.root, 'delete-confirm');
  assert.equal(box.getAttribute('data-id'), 'a1');
  assert.equal(box.getAttribute('class'), 'in-box');
  assert.equal(box.getAttribute('role'), 'dialog');
  assert.equal(box.getAttribute('aria-label'), 'Delete project');
  assert.match(box.textContent, /^Delete Nyx\?This removes the project and its history from this computer\. Jobs in the game are not touched\. It cannot be undone\./);
  assert.equal(one(r.root, 'delete-confirm-yes').getAttribute('data-bad'), '1');
  assert.equal(one(r.root, 'delete-confirm-yes').getAttribute('data-id'), 'a1');
  one(r.root, 'delete-cancel').fire('click', {});
  await tick();
  assert.equal(byT(r.root, 'delete-confirm').length, 0);
  assert.deepEqual(r.calls, [], 'Cancel writes nothing');
  hit(r.root, 'project-delete', 'a1').fire('click', {});
  one(r.root, 'delete-confirm').fire('keydown', { key: 'Escape' });
  await tick();
  assert.equal(byT(r.root, 'delete-confirm').length, 0);
  assert.deepEqual(r.calls, [], 'Esc writes nothing');
  hit(r.root, 'project-delete', 'a1').fire('click', {});
  one(r.root, 'delete-confirm-yes').fire('click', {});
  await tick();
  assert.deepEqual(r.calls, ['delete a1']);
  assert.equal(byT(r.root, 'delete-confirm').length, 0);
  assert.deepEqual(byT(r.root, 'project-card').map((x) => x.getAttribute('data-id')), ['a2']);
  assert.equal(r.changed(), 1);
});

test('K1.8 a refused delete keeps the dialog open and says why; nothing else is drawn as gone', async () => {
  const r = ctl([entry('a1', { name: 'Nyx' })], { failDelete: true });
  hit(r.root, 'project-delete', 'a1').fire('click', {});
  one(r.root, 'delete-confirm-yes').fire('click', {});
  await tick();
  assert.match(one(r.root, 'delete-confirm').textContent, /host refused/);
  assert.equal(r.changed(), 0);
});

test('K1 review: a delete that took the index entry and then failed keeps the project name in the retry dialog, not the id', async () => {
  const id = '01a240ec-f200-7913-9939-2347a8a04488';
  const r = ctl([entry(id, { name: 'Nyx' })], { failAfterIndex: true });
  hit(r.root, 'project-delete', id).fire('click', {});
  one(r.root, 'delete-confirm-yes').fire('click', {});
  await tick();
  const box = one(r.root, 'delete-confirm');
  assert.match(box.textContent, /^Delete Nyx\?The delete did not finish: host refused\./);
  assert.doesNotMatch(box.textContent, new RegExp(id));
});

test('K1.8 without setStatus and deleteProject in the store there are no controls', () => {
  const r = rig([entry('a1')], { a1: [LINKED] });
  assert.equal(byT(r.root, 'card-actions').length, 0);
});

// ---- item cells ----------------------------------------------------------------------------------------------------------------------
const shape = (e: El): string => `${e.tag}${e.className ? `.${e.className.split(/\s+/).join('.')}` : ''}${e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : ''}`;
const kids = (e: El): string[] => e.kids.map(shape);
const NAMES: Record<number, string> = { 11567: 'Avatar', 21009: 'Capital Jump Drive' };
const named = (copies: string[] = []): Partial<ProjectsDeps> => ({ typeName: (id) => NAMES[id], copy: (t) => { copies.push(t); return true; } });

test('T-U8 a card title is the item cell: icon, the title button, copy name of the target item', () => {
  const copies: string[] = [];
  const opened: string[] = [];
  const r = rig([entry('p1', { name: 'Fleet Avatar' })], { p1: [LINKED] }, { targets: { p1: [11567] }, deps: { ...named(copies), onOpen: (id) => { opened.push(id); } } });
  const cell = one(r.root, 'project-card').kids[0]!.kids[0]!;
  assert.equal(shape(cell), 'span.in-item[item]');
  assert.deepEqual(kids(cell), ['span.in-thumb[item-ico]', 'button.in-name[card-title]', 'button.in-copy-name[copy-name]']);
  assert.equal(cell.kids[1]!.textContent, 'Fleet Avatar');
  assert.equal(one(cell, 'item-ico').getAttribute('data-v'), 'icon');
  assert.equal(one(cell, 'copy-name').getAttribute('aria-label'), 'Copy Avatar');
  one(cell, 'copy-name').dispatch('click');
  assert.deepEqual(copies, ['Avatar']);
  assert.deepEqual(opened, []);
  one(cell, 'card-title').fire('click');
  assert.deepEqual(opened, ['p1']);
});

test('T-U8 a card with several targets, no revision or an unnamed type keeps the plain title', () => {
  const r = rig([entry('two', { name: 'Two' }), entry('none', { name: 'None' }), entry('odd', { name: 'Odd' })], {}, { targets: { two: [11567, 21009], odd: [999] }, deps: named() });
  one(r.root, 'tab-planned').fire('click');
  assert.equal(byT(r.root, 'item').length, 0);
  assert.deepEqual(byT(r.root, 'project-card').map((c) => shape(c.kids[0]!.kids[0]!)), ['button.in-name[card-title]', 'button.in-name[card-title]', 'button.in-name[card-title]']);
});

test('T-U8 a priority row has the icon and no copy name', () => {
  const r = rig([entry('p1', { name: 'Fleet Avatar', summary: { qty: 1 } }), entry('p2', { name: 'Odd' })], {}, { targets: { p1: [11567] }, deps: named() });
  r.view.openPriority();
  const [first, second] = byT(r.root, 'priority-row');
  const cell = first!.kids[1]!.kids[0]!;
  assert.equal(shape(cell), 'span.in-item[item]');
  assert.deepEqual(kids(cell), ['span.in-thumb[item-ico]', 'span.in-itx']);
  assert.deepEqual(kids(cell.kids[1]!), ['span.in-itn', 'span.in-ms']);
  assert.deepEqual(kids(cell.kids[1]!.kids[0]!), ['span.in-name']);
  assert.equal(cell.kids[1]!.kids[0]!.textContent, 'Fleet Avatar');
  assert.equal(byT(first!, 'copy-name').length, 0);
  assert.deepEqual(kids(second!.kids[1]!), ['span.in-name', 'span.in-ms']);
});

test('T-U8 one icon loader per visit: redraws share it, leave stops it, the next draw gets a new one', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  let made = 0, gone = 0;
  g['IntersectionObserver'] = class { constructor() { made++; } observe(): void {} unobserve(): void {} disconnect(): void { gone++; } };
  setIconPort(async () => null);
  try {
    const r = rig([entry('p1')], { p1: [LINKED] }, { targets: { p1: [11567] }, deps: named() });
    r.view.refresh();
    assert.deepEqual([made, gone], [1, 0]);
    r.view.leave();
    r.view.leave();
    assert.deepEqual([made, gone], [1, 1]);
    r.view.refresh();
    assert.deepEqual([made, gone], [2, 1]);
  } finally { delete g['IntersectionObserver']; setIconPort(null); }
});

test('a card copies its head revision once per head: redraws read it again only after a new head, and a late name still appears', () => {
  const reads: string[] = [];
  const names: Record<number, string> = {};
  const entries = [entry('p1', { name: 'Fleet' })];
  const r = rig(entries, { p1: [LINKED] }, { deps: { typeName: (id) => names[id], store: {
    getProjectIndex: () => entries, getFacts: () => [LINKED],
    getRev: ((id: string, n: number) => { reads.push(`${id}:${n}`); return { input: { targets: [{ typeId: n === 1 ? 11567 : 21009, quantity: 1 }] } }; }) as never,
  } } });
  assert.equal(byT(r.root, 'item').length, 0, 'no name yet');
  names[11567] = 'Avatar';
  names[21009] = 'Capital Jump Drive';
  r.view.refresh();
  r.view.refresh();
  assert.equal(one(r.root, 'copy-name').getAttribute('aria-label'), 'Copy Avatar');
  assert.deepEqual(reads, ['p1:1']);
  entries[0] = entry('p1', { name: 'Fleet', headRev: 2 });
  r.view.refresh();
  r.view.refresh();
  assert.equal(one(r.root, 'copy-name').getAttribute('aria-label'), 'Copy Capital Jump Drive');
  assert.deepEqual(reads, ['p1:1', 'p1:2']);
});

test('a priority row copies the revision once for the icon and the reserve chip, and a revision not there yet is asked again', () => {
  const reads: string[] = [];
  let there = false;
  const entries = [entry('p1', { name: 'One' })];
  const r = rig(entries, {}, { deps: { ...named(), store: {
    getProjectIndex: () => entries, getFacts: () => [],
    getRev: ((id: string) => { reads.push(id); return there ? { input: { targets: [{ typeId: 11567, quantity: 1 }], reserve: { reserve: true } } } : null; }) as never,
    getSettings: (() => ({})) as never, setSettings: (async () => undefined) as never,
  } } });
  one(r.root, 'tab-planned').fire('click');
  assert.equal(byT(r.root, 'item').length, 0, 'no revision yet');
  there = true;
  reads.length = 0;
  r.view.openPriority();
  r.view.refresh();
  assert.equal(one(r.root, 'priority-row').querySelectorAll('[data-t="item-ico"]').length, 1);
  assert.equal(one(r.root, 'priority-reserve').textContent, 'Reserves');
  assert.deepEqual(reads, ['p1']);
});

test('an await that ends after leave draws nothing and makes no icon loader; refresh draws again', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  let made = 0, gone = 0;
  g['IntersectionObserver'] = class { constructor() { made++; } observe(): void {} unobserve(): void {} disconnect(): void { gone++; } };
  setIconPort(async () => null);
  try {
    for (const act of ['pause', 'delete', 'save'] as const) {
      for (const ok of [true, false]) {
        const label = `${act} ${ok ? 'ok' : 'refused'}`;
        let settle!: () => void;
        const wait = (): Promise<void> => new Promise<void>((res, rej) => { settle = () => { if (ok) res(); else rej(new Error('refused')); }; });
        const entries = [entry('p1', { name: 'One' }), entry('p2', { name: 'Two' })];
        const r = rig(entries, { p1: [LINKED], p2: [LINKED] }, { deps: { ...named(), store: {
          getProjectIndex: () => entries, getFacts: () => [LINKED],
          getRev: (() => ({ input: { targets: [{ typeId: 11567, quantity: 1 }] } })) as never,
          getSettings: (() => ({})) as never, setSettings: wait as never, setStatus: wait as never, deleteProject: wait as never,
        } } });
        if (act === 'pause') byT(r.root, 'project-pause')[0]!.fire('click', {});
        else if (act === 'delete') { byT(r.root, 'project-delete')[0]!.fire('click', {}); one(r.root, 'delete-confirm-yes').fire('click', {}); }
        else { r.view.openPriority(); byT(r.root, 'priority-down')[0]!.fire('click'); one(r.root, 'priority-save').fire('click'); }
        r.view.leave();
        const before = made;
        const shownBefore = r.root.textContent;
        settle();
        await tick();
        assert.equal(made, before, `${label}: no new loader`);
        assert.equal(r.root.textContent === shownBefore, true, `${label}: no draw`);
        r.view.refresh();
        assert.equal(made, before + 1, `${label}: refresh makes one`);
        r.view.leave();
      }
    }
    assert.equal(made, gone);
  } finally { delete g['IntersectionObserver']; setIconPort(null); }
});

test('UX-I-06: the Today panel words a blocked reason, never its code', () => {
  const r = today([entry('a1', { name: 'Avatar' }), entry('a2', { name: 'Nyx' })], { a1: [nx('blocked', 100, { reason: 'no_blueprint' })], a2: [nx('blocked', 200, { reason: 'brand_new_code' })] });
  const t = one(r.root, 'today-panel').textContent;
  assert.equal(/\b[a-z]+_[a-z_]+\b/.test(t), false, t);
  assert.match(t, /Capital Armor Plates · No blueprint is available for it/);
  assert.match(t, /Tritanium · Needs a decision/);
});

test('UX-I-11: the project title button keeps a focus ring', () => {
  const css = readFileSync(new URL('../../static/main.css', import.meta.url), 'utf8');
  assert.match(css, /\.in-card \.in-name:focus-visible\{outline:2px solid var\(--in-own-ink\);outline-offset:1px\}/);
});

test('UX-I-07: a long project name is the full card title tooltip, with or without a product item', () => {
  const long = 'Capital ship hull assembly for the winter deployment, second batch, corporation hangar only';
  const plain = rig([entry('p1', { name: long })], { p1: [LINKED] });
  assert.equal(one(plain.root, 'card-title').getAttribute('title'), long);
  const withItem = rig([entry('p1', { name: long })], { p1: [LINKED] }, { targets: { p1: [34] }, deps: { typeName: () => 'Tritanium' } });
  assert.equal(one(withItem.root, 'card-title').getAttribute('title'), long);
});

test('UX-I-16 a finish or creation date in another year than the clock shows its year; the same year does not', () => {
  const r = rig([
    entry('p1', { name: 'P1', createdAt: '2025-11-28T10:00:00Z', summary: { finishAt: '2027-01-04T08:00:00Z' } }),
    entry('p2', { name: 'P2', createdAt: '2026-11-28T10:00:00Z', summary: { finishAt: '2026-12-21T08:00:00Z' } }),
  ]);
  one(r.root, 'tab-planned').fire('click');
  const c = byT(r.root, 'project-card');
  const by = (id: string, t: string): string => texts(c.find((x) => x.getAttribute('data-id') === id)!, t).join();
  assert.equal(by('p1', 'card-finish'), 'Finish about Jan 4, 2027');
  assert.equal(by('p1', 'card-created'), 'Created Nov 28, 2025');
  assert.equal(by('p2', 'card-finish'), 'Finish about Dec 21');
  assert.equal(by('p2', 'card-created'), 'Created Nov 28');
});

// The estimate mark (0.7.10): the chip and the formula line come from summary.costLacks; an older project has neither.
test('the card of a project whose total was made before every order book was read has the estimate chip with the reason in its title', () => {
  const lacks = (costLacks: { books?: number; formulas?: number } | undefined) => {
    const r = rig([entry('p1', { summary: { costTotal: '65280000000000', ...(costLacks === undefined ? {} : { costLacks }) } })]);
    one(r.root, 'tab-planned').fire('click');
    return r.root;
  };
  const many = lacks({ books: 12 });
  const chip = one(many, 'estimate-chip');
  assert.equal(chip.textContent, 'Estimate');
  assert.equal(chip.getAttribute('data-s'), 'esi');
  assert.equal(chip.getAttribute('title'), 'The order books of 12 items were not read when this total was made. Re-price on the Prices page reads them.');
  assert.equal(one(many, 'estimate-chip').parent, one(many, 'card-cost').parent, 'the amount and the chip share one line');
  assert.equal(byT(many, 'card-formulas').length, 0);
  assert.equal(one(lacks({ books: 1 }), 'estimate-chip').getAttribute('title'), 'The order book of 1 item was not read when this total was made. Re-price on the Prices page reads it.');
  for (const old of [undefined, { formulas: 2 }]) assert.equal(byT(lacks(old), 'estimate-chip').length, 0, 'an older project, or one with only formulas left out, shows no chip');
  assert.equal(byT(lacks(undefined), 'card-formulas').length, 0, 'absent claims nothing');
});

test('the card says how many formulas are not priced, in the number the count asks for', () => {
  const line = (formulas: number, books?: number): string[] => {
    const r = rig([entry('p1', { summary: { costTotal: '100', costLacks: { formulas, ...(books === undefined ? {} : { books }) } } })]);
    one(r.root, 'tab-planned').fire('click');
    return texts(r.root, 'card-formulas');
  };
  assert.deepEqual(line(2), ['2 formulas not priced, left out of the total']);
  assert.deepEqual(line(1), ['1 formula not priced, left out of the total']);
  assert.deepEqual(line(3, 4), ['3 formulas not priced, left out of the total'], 'with the chip too');
  const r = rig([entry('p1', { summary: { costTotal: '100', costLacks: { formulas: 2, books: 4 } } })]);
  one(r.root, 'tab-planned').fire('click');
  assert.match(one(r.root, 'card-formulas').getAttribute('style') ?? '', /flex-basis:100%/, 'the formula line takes its own line');
});
