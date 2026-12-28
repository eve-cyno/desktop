// The Jobs view on the fake DOM, from the board plugin-industry-jobs.html: the running ESI jobs matched or not against the plans,
// the ask dialog (focus trap, Escape, focus back to the opener), the answers written through the runner, and the carried list.
// Asserts compare strings and attributes only (never a DOM node with deepEqual).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc, mount } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountJobs } from '../src/ui/jobs.js';
import type { JobsDeps } from '../src/ui/jobs.js';
import type { ProjectRun } from '../src/track/runner.js';
import type { TrackAsk } from '../src/track/facts.js';
import type { Fact } from '../src/store/schema.js';
import type { JobRow } from '../src/assets/types.js';
import { setIconPort } from '../src/ui/item.js';

(globalThis as unknown as { document: unknown }).document = doc;

const NOW = 1_764_849_600_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const PID = '01900000-0000-7000-8000-00000000000a';
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const click = (root: El, t: string, id?: string): void => {
  const x = byT(root, t).find((n) => id === undefined || n.getAttribute('data-id') === id);
  assert.ok(x, `${t} ${id ?? ''} present`);
  x.fire('click', {});
};
const text = (e: El): string => e.textContent;
const active = (): string | null => doc.activeElement?.getAttribute('data-t') ?? null;

const NAMES: Record<number, string> = { 1: 'Avatar', 2: 'Nyx', 3: 'Capital Armor Plates' };

const jr = (jobId: number, over: Partial<JobRow> = {}): JobRow => ({
  jobId, activity: 1, blueprintTypeId: 100, productTypeId: 1, runs: 40, licensedRuns: 40, status: 'active', startAt: NOW - HOUR, endAt: NOW + 6 * HOUR,
  facilityId: 1, placeId: 1000, holder: 'char', ownerKey: 'c91', installedByCountedCharacter: true, ...over,
});

function result(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { engineVersion: '2.2.0', rev: 2, jobs: [{ id: 'j1', state: 'running', esiJobId: 8841207 }, { id: 'j7', state: 'planned' }], steps: [], next: [], ask: [], insideJobs: [], drift: [], claimsOpen: [], warnings: [],
    jobsAsOf: NOW - 2 * MIN, stockAsOf: NOW - 12 * MIN, ...over };
}
const run = (res: Record<string, unknown>, extra: Partial<Extract<ProjectRun, { ok: true }>> = {}): ProjectRun => ({ id: PID, ok: true, result: res, carried: [], asOf: NOW, ...extra });

interface Rig { root: El; answers: Array<[string, string, number | null]>; facts: Fact[]; runs: number; backs: number; copies: string[]; view: ReturnType<typeof mountJobs> }

async function rig(r: ProjectRun | undefined, o: { jobs?: JobRow[]; asks?: TrackAsk[]; carriedKeys?: Record<string, number>; share?: boolean; official?: boolean; readFails?: boolean; rawJobsAsOf?: number | null; answerFails?: boolean; clearAsks?: boolean; view?: 'slots'; recompute?: JobsDeps['recompute']; readName?: JobsDeps['readName'] } = {}): Promise<Rig> {
  const root = mount(doc.createElement('div'));
  const answers: Array<[string, string, number | null]> = [];
  const facts: Fact[] = [];
  const copies: string[] = [];
  const st = { runs: 0, backs: 0 };
  let answered = false;
  const fake = new FakeAssets();
  fake.shareIndustry = o.share ?? true;
  fake.official = o.official ?? true;
  fake.readFails = o.readFails ?? false;
  fake.jobs = o.jobs ?? [];
  const deps: JobsDeps = {
    runner: { noticeSeen: () => undefined,
      latest: (id: string) => (id === PID ? r : undefined),
      asks: () => (answered && o.clearAsks ? [] : o.asks ?? []),
      answer: async (p: string, k: string, id: number | null) => { if (o.answerFails) throw new Error('the fact was refused'); answers.push([p, k, id]); answered = true; },
      runOnce: async () => { st.runs++; return { projects: r ? [r] : [], stockAsOf: null, jobsAsOf: null }; },
    },
    store: {
      getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 6, qty: 10 } }],
      getRev: () => ({ basis: { carried: o.carriedKeys ?? {} } }),
      appendFact: async (_id: string, f: Fact) => { facts.push(f); },
      getFacts: () => facts,
    } as unknown as JobsDeps['store'],
    projectId: PID,
    copy: (t: string) => { copies.push(t); return true; },
    nowMs: () => NOW,
    characters: [{ id: 91, name: 'Pilot B' }],
    typeName: (id: number) => NAMES[id],
    assets: createAssetsSource({ call: fake.call }),
    onBack: () => { st.backs++; },
    ...(o.recompute ? { recompute: o.recompute } : {}),
    ...(o.readName ? { readName: o.readName } : {}),
  };
  const view = mountJobs(root as unknown as HTMLElement, deps);
  await view.ready;
  await flush();
  // The page opens on Slots (slotview.test.ts); these tests read the Jobs list.
  if (o.view !== 'slots') byT(root, 'view-tab').find((n) => n.getAttribute('data-id') === 'jobs')?.fire('click', {});
  return { root, answers, facts, copies, get runs() { return st.runs; }, get backs() { return st.backs; }, view };
}

test('a running job of no plan is named from the game data, asked for once; until then, and when it cannot be read, it has no number', async () => {
  const asked: number[] = [];
  let answer: (n: string | undefined) => void = () => undefined;
  const r = await rig(run(result()), { jobs: [jr(9000001, { productTypeId: 587 }), jr(9000002, { productTypeId: 587 })], readName: (id) => { asked.push(id); return new Promise((res) => { answer = res; }); } });
  const names = (): string[] => byT(r.root, 'job-name').map(text);
  assert.deepEqual(names(), ['Unknown product']);
  assert.equal(text(r.root).includes('587'), false);
  answer('Rifter');
  await flush();
  assert.deepEqual(names(), ['Rifter']);
  assert.deepEqual(asked, [587]);
  const bad = await rig(run(result()), { jobs: [jr(9000001, { productTypeId: 587 })], readName: async () => undefined });
  assert.equal(text(bad.root).includes('587'), false);
  bad.view.unmount();
  r.view.unmount();
});

// ---- rows ------------------------------------------------------------------------------------------------------------------------------

test('T3.2 a job the plan links shows the project; a job no plan links shows Not in a plan with the slot note', async () => {
  const r = await rig(run(result()), { jobs: [jr(8841207), jr(9000001, { productTypeId: 2 })] });
  const rows = byT(r.root, 'job-row');
  assert.equal(rows.length, 2);
  const matched = rows.find((x) => x.getAttribute('data-id') === '8841207')!;
  const chipM = matched.querySelectorAll('[data-t="job-match"]')[0]!;
  assert.equal(chipM.getAttribute('data-s'), 'esi');
  assert.equal(chipM.getAttribute('title'), 'Linked to a plan step');
  assert.equal(text(chipM), 'Avatar');
  assert.equal(matched.querySelectorAll('[data-t="job-unmatched"]').length, 0);
  const free = rows.find((x) => x.getAttribute('data-id') === '9000001')!;
  const chipU = free.querySelectorAll('[data-t="job-match"]')[0]!;
  assert.equal(chipU.getAttribute('data-s'), 'manual');
  assert.equal(text(chipU), 'Not in a plan');
  assert.equal(chipU.getAttribute('title'), 'No plan step or pin links this job');
  assert.ok(text(free.querySelectorAll('[data-t="job-unmatched"]')[0]!).startsWith('Still uses a slot.'));
  assert.equal(text(free.querySelectorAll('[data-t="job-name"]')[0]!), 'Nyx');
  assert.equal(text(free.querySelectorAll('[data-t="job-char"]')[0]!), 'Pilot B');
});

test('T3.2 the state and the end time: running ends in, a finished job is ready to deliver and shows done ago', async () => {
  const r = await rig(run(result()), { jobs: [jr(8841207), jr(9000001, { endAt: NOW - 2 * HOUR }), jr(9000002, { status: 'paused', productTypeId: 3 })] });
  const row = (id: string): El => byT(r.root, 'job-row').find((x) => x.getAttribute('data-id') === id)!;
  assert.equal(text(row('8841207').querySelectorAll('[data-t="job-state"]')[0]!), 'Running');
  assert.equal(text(row('8841207').querySelectorAll('[data-t="job-ends"]')[0]!), 'in 6 h');
  assert.equal(text(row('9000001').querySelectorAll('[data-t="job-state"]')[0]!), 'Ready to deliver');
  assert.equal(text(row('9000001').querySelectorAll('[data-t="job-ends"]')[0]!), 'done 2 h ago');
  assert.equal(text(row('9000002').querySelectorAll('[data-t="job-state"]')[0]!), 'Paused');
});

test('T3.2 jobs of one product, owner and state fold into one line with the runs of each', async () => {
  const r = await rig(run(result()), { jobs: [jr(9000001, { runs: 40 }), jr(9000002, { runs: 19 })] });
  const rows = byT(r.root, 'job-row');
  assert.equal(rows.length, 1);
  assert.ok(text(rows[0]!).includes('2 jobs, 40 and 19 runs'), text(rows[0]!));
  assert.equal(text(one(r.root, 'job-count')).startsWith('2 running or ready'), true, text(one(r.root, 'job-count')));
});

test('T3.2 the runs of a folded line: a list reads runs, only a single value is counted', async () => {
  const one = async (runs: number[]): Promise<string> => {
    const r = await rig(run(result()), { jobs: runs.map((n, i) => jr(9000001 + i, { runs: n })) });
    return text(byT(r.root, 'job-row')[0]!);
  };
  assert.ok((await one([10, 1])).includes('2 jobs, 10 and 1 runs'));
  assert.ok((await one([1, 10])).includes('2 jobs, 1 and 10 runs'));
  assert.ok((await one([5, 5])).includes('2 jobs, 5 runs each'));
  assert.ok((await one([1, 1])).includes('2 jobs, 1 run each'));
});

test('T3.2 an estimate: a job with inputs the engine only estimated says so in the note', async () => {
  const r = await rig(run(result({ insideJobs: [{ esiJobId: 9000001, inputs: [], estimate: true }] })), { jobs: [jr(9000001, { productTypeId: 2 }), jr(9000005, { productTypeId: 3 })] });
  const row = (id: string): El => byT(r.root, 'job-row').find((x) => x.getAttribute('data-id') === id)!;
  assert.ok(text(row('9000001').querySelectorAll('[data-t="job-unmatched"]')[0]!).includes('estimate in Materials (est.)'));
  assert.equal(text(row('9000005').querySelectorAll('[data-t="job-unmatched"]')[0]!), 'Still uses a slot.');
});

test('T3.2 the filter keeps Matched or Not in a plan rows', async () => {
  const r = await rig(run(result()), { jobs: [jr(8841207), jr(9000001, { productTypeId: 2 })] });
  const f = (id: string): El => byT(r.root, 'job-filter')[0]!.all().filter((n) => n.tag === 'button').find((b) => b.getAttribute('data-id') === id)!;
  f('matched').fire('click', {});
  assert.deepEqual(byT(r.root, 'job-row').map((x) => x.getAttribute('data-id')), ['8841207']);
  f('unmatched').fire('click', {});
  assert.deepEqual(byT(r.root, 'job-row').map((x) => x.getAttribute('data-id')), ['9000001']);
  assert.equal(f('unmatched').getAttribute('aria-pressed'), 'true');
  f('all').fire('click', {});
  assert.equal(byT(r.root, 'job-row').length, 2);
});

test('T3.2 the head names the project and revision, the Jobs tab is selected, and Projects goes back', async () => {
  const r = await rig(run(result()), { jobs: [jr(8841207)] });
  assert.ok(text(one(r.root, 'job-head')).includes('Avatar'));
  assert.ok(text(one(r.root, 'job-head')).includes('revision 2'));
  assert.ok(text(one(r.root, 'job-head')).includes('Avatar × 10 · revision 2'), 'the quantity comes from the project index');
  assert.equal(byT(r.root, 'view-tab').find((n) => n.getAttribute('data-id') === 'jobs')!.getAttribute('aria-selected'), 'true');
  assert.equal(byT(r.root, 'age-jobs').length, 1);
  click(r.root, 'back');
  assert.equal(r.backs, 1);
});

// ---- the states ------------------------------------------------------------------------------------------------------------------------

test('T3.2 the states: empty, sharing off, official install, read error', async () => {
  const empty = await rig(run(result()), { jobs: [] });
  assert.equal(byT(empty.root, 'msg-empty').length, 1);
  const off = await rig(run(result()), { share: false });
  assert.equal(byT(off.root, 'msg-noshare').length, 1);
  assert.equal(byT(off.root, 'job-row').length, 0);
  const notOfficial = await rig(run(result()), { official: false });
  assert.equal(byT(notOfficial.root, 'official-install').length, 1);
  assert.equal(text(one(notOfficial.root, 'official-scope')), 'Jobs: jobs and slots are read as usual; stock is not.');
  const bad = await rig(run(result()), { readFails: true });
  assert.equal(byT(bad.root, 'msg-error').length, 1);
});

test('T3.2 the rebaseline notice from the run shows and Got it hides it', async () => {
  const r = await rig(run(result(), { notice: 'The plan was recomputed.' }), { jobs: [jr(8841207)] });
  assert.equal(byT(r.root, 'rebaseline-notice').length, 1);
  click(r.root, 'rebaseline-dismiss');
  assert.equal(byT(r.root, 'rebaseline-notice').length, 0);
});

// ---- the ask dialog --------------------------------------------------------------------------------------------------------------------

const ASK_JOBS = [jr(9000001, { productTypeId: 2 }), jr(9000002, { productTypeId: 2 })];
const asks = (reason: string, candidates = [9000001, 9000002]): TrackAsk[] => [{ jobKey: 'j7', reason, candidates }];

for (const [reason, title] of [['several', 'Several ESI jobs fit'], ['other_runs', 'Run count differs'], ['facility_unknown', 'Facility has no profile']] as const) {
  test(`T3.2 the ask dialog for ${reason}: the reason, the candidates and the None of these row`, async () => {
    const r = await rig(run(result({ ask: asks(reason) })), { jobs: ASK_JOBS, asks: asks(reason) });
    assert.equal(byT(r.root, 'ask-dialog').length, 0, 'closed until the opener is clicked');
    click(r.root, 'job-ask');
    const d = one(r.root, 'ask-dialog');
    assert.equal(d.getAttribute('data-reason'), reason);
    assert.equal(d.getAttribute('role'), 'dialog');
    assert.equal(d.getAttribute('aria-modal'), 'true');
    assert.equal(text(one(r.root, 'ask-reason-code')), { several: 'Several fit', other_runs: 'Other run count', facility_unknown: 'No profile' }[reason as string]);
    assert.ok(text(one(r.root, 'ask-reason')).includes(title), text(one(r.root, 'ask-reason')));
    const cands = byT(r.root, 'ask-candidate');
    assert.equal(cands.length, 3);
    assert.deepEqual(cands.slice(0, 2).map((c) => c.getAttribute('data-id')), ['9000001', '9000002']);
    assert.equal(cands[2]!.getAttribute('data-none'), '1');
    assert.equal(byT(r.root, 'job-confirm').length, 2);
    assert.equal(byT(r.root, 'job-reject').length, 1);
  });
}

test('K1 review: the page opens on Jobs while asks are pending, so their Link to a step is in view; a tab the user picks stays', async () => {
  const sel = (r: Rig): string | null | undefined => byT(r.root, 'view-tab').find((n) => n.getAttribute('aria-selected') === 'true')?.getAttribute('data-id');
  const r = await rig(run(result({ ask: asks('several') })), { jobs: ASK_JOBS, asks: asks('several'), view: 'slots' });
  assert.equal(sel(r), 'jobs');
  assert.equal(byT(r.root, 'job-ask').length, 1);
  byT(r.root, 'view-tab').find((n) => n.getAttribute('data-id') === 'slots')!.fire('click', {});
  await r.view.refresh();
  assert.equal(sel(r), 'slots', 'a refresh does not take the tab the user picked');
  const none = await rig(run(result()), { jobs: ASK_JOBS, view: 'slots' });
  assert.equal(sel(none), 'slots', 'no asks: Slots, as before');
});

test('T3.2 the dialog traps Tab, Escape closes it and focus goes back to the opener', async () => {
  const r = await rig(run(result({ ask: asks('several') })), { jobs: ASK_JOBS, asks: asks('several') });
  one(r.root, 'job-ask').focus();
  click(r.root, 'job-ask');
  assert.equal(active(), 'ask-later', 'the dialog opens on its safe button');
  let ev = r.root.fire('keydown', { key: 'Tab' });
  assert.equal(ev.defaultPrevented, true, 'Tab on the last button wraps to the first');
  assert.equal(active(), 'job-confirm');
  ev = r.root.fire('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(ev.defaultPrevented, true, 'Shift+Tab on the first wraps to the last');
  assert.equal(active(), 'ask-later');
  byT(r.root, 'view-tab')[0]!.focus();
  ev = r.root.fire('keydown', { key: 'Tab' });
  assert.equal(ev.defaultPrevented, true, 'focus outside the dialog goes back in');
  assert.equal(active(), 'job-confirm');
  r.root.fire('keydown', { key: 'Escape' });
  assert.equal(byT(r.root, 'ask-dialog').length, 0);
  assert.equal(active(), 'job-ask', 'focus is back on the opener');
  assert.equal(r.answers.length, 0, 'Escape writes nothing');
  ev = r.root.fire('keydown', { key: 'Tab' });
  assert.equal(ev.defaultPrevented, false, 'no dialog, no trap');
});

test('T3.2 answering writes the fact through the runner: This one links the job, None of these and Ask later write nothing', async () => {
  const r = await rig(run(result({ ask: asks('several') })), { jobs: ASK_JOBS, asks: asks('several') });
  click(r.root, 'job-ask');
  click(r.root, 'job-confirm', '9000002');
  await flush();
  assert.deepEqual(r.answers, [[PID, 'j7', 9000002]]);
  assert.equal(byT(r.root, 'ask-dialog').length, 0, 'the dialog closes after the answer');
  assert.equal(r.runs >= 1, true, 'the view reads the plan again');
  click(r.root, 'job-ask');
  click(r.root, 'job-reject');
  await flush();
  assert.deepEqual(r.answers[1], [PID, 'j7', null], 'None of these dismisses through answer(null); it appends no fact');
  assert.equal(r.facts.length, 0);
  click(r.root, 'job-ask');
  click(r.root, 'ask-later');
  assert.equal(r.answers.length, 2);
  assert.equal(byT(r.root, 'ask-dialog').length, 0);
});

test('T3.2 a refused answer keeps its error after the plan is read again, and focus goes back to the opener', async () => {
  const r = await rig(run(result({ ask: asks('several') })), { jobs: ASK_JOBS, asks: asks('several'), answerFails: true });
  one(r.root, 'job-ask').focus();
  click(r.root, 'job-ask');
  click(r.root, 'job-confirm', '9000002');
  await flush();
  assert.ok(text(one(r.root, 'msg-error')).includes('the fact was refused'));
  assert.equal(active(), 'job-ask', 'the opener has the focus again');
});

test('T3.2 a character the list does not know shows Unknown character, never the owner key', async () => {
  const r = await rig(run(result()), { jobs: [jr(8841207, { ownerKey: 'c777' })] });
  assert.equal(text(one(r.root, 'job-char')), 'Unknown character');
});

test('T3.2 an ask whose candidates are not among the running jobs has no opener', async () => {
  const r = await rig(run(result({ ask: asks('several', [1, 2]) })), { jobs: ASK_JOBS, asks: asks('several', [1, 2]) });
  assert.equal(byT(r.root, 'job-ask').length, 0);
});

// ---- the carried list ------------------------------------------------------------------------------------------------------------------

const CARRIED = [
  { jobKey: 'n1#0', units: 40, esiJobId: 8841300, status: 'active', endAt: NOW + 2 * HOUR, missing: false },
  { jobKey: 'n2#0', units: 12, esiJobId: 8841301, missing: true },
];

test('T3.2 the carried list: one row per job with its state, and a missing job says so', async () => {
  const r = await rig(run(result(), { carried: CARRIED as never }), { jobs: [jr(8841207)], carriedKeys: { 'n1#0': 40, 'n2#0': 12 } });
  const list = one(r.root, 'carried-list');
  assert.ok(text(list).includes('Carried from revision'));
  const rows = byT(r.root, 'carried-row');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((x) => x.getAttribute('data-id')), ['8841300', '8841301']);
  assert.equal(text(rows[0]!.querySelectorAll('[data-t="carried-job-state"]')[0]!), 'Running');
  assert.equal(rows[1]!.querySelectorAll('[data-t="carried-missing"]').length, 1);
  assert.match(text(rows[1]!), /EVE no longer lists job \d+\. Mark it delivered or cancelled\./);
});

test('T3.2 no carried jobs, no carried section', async () => {
  const r = await rig(run(result()), { jobs: [jr(8841207)] });
  assert.equal(byT(r.root, 'carried-list').length, 0);
});

test('T3.2 Mark delivered and Mark cancelled append their fact and read the plan again', async () => {
  const r = await rig(run(result(), { carried: CARRIED as never }), { jobs: [jr(8841207)], carriedKeys: { 'n1#0': 40, 'n2#0': 12 } });
  const row = byT(r.root, 'carried-row')[0]!;
  row.querySelectorAll('[data-t="carried-delivered"]')[0]!.fire('click', {});
  await flush();
  assert.equal(r.facts.length, 1);
  assert.equal(r.facts[0]!.kind, 'delivered_seen');
  assert.equal((r.facts[0] as unknown as { jobKey: string }).jobKey, 'n1#0');
  byT(r.root, 'carried-row')[1]!.querySelectorAll('[data-t="carried-cancelled"]')[0]!.fire('click', {});
  await flush();
  assert.equal(r.facts[1]!.kind, 'step_skipped');
  assert.equal((r.facts[1] as unknown as { jobKey: string }).jobKey, 'n2#0');
  assert.equal(r.runs >= 2, true);
});

test('T3.2 a refused mark shows the error and writes nothing', async () => {
  const r = await rig(run(result(), { carried: CARRIED as never }), { jobs: [jr(8841207)], carriedKeys: {} });
  byT(r.root, 'carried-row')[0]!.querySelectorAll('[data-t="carried-delivered"]')[0]!.fire('click', {});
  await flush();
  assert.equal(r.facts.length, 0);
  assert.equal(byT(r.root, 'msg-error').length, 1);
});

test('T3.2 after a successful answer the opener is gone and focus falls back to the view tab', async () => {
  const r = await rig(run(result({ ask: asks('several') })), { jobs: ASK_JOBS, asks: asks('several'), clearAsks: true });
  one(r.root, 'job-ask').focus();
  click(r.root, 'job-ask');
  click(r.root, 'job-confirm', '9000002');
  await flush();
  assert.equal(byT(r.root, 'job-ask').length, 0, 'the answered ask has no opener');
  assert.equal(active(), 'view-tab');
});

test('M7 smoke: a failed run shows plain words, never the raw host code', async () => {
  const e = await rig({ id: PID, ok: false, error: 'Assets is not available to Industry (not_permitted).' } as ProjectRun);
  assert.equal(text(one(e.root, 'msg-error')).includes('not_permitted'), false);
  assert.ok(text(one(e.root, 'msg-error')).includes('Assets is not available to Industry.'));
});

// The engine keys basis.carried as `typeId:activity:ordinal` (eve-cyno-data f94e7f3, industry/plan_stock.go wipKey), the plan job id
// format; a carried key is from the earlier revision, so the head plan's jobs need not hold it.
test('K1.11 M3: a carried row shows the type name from its key, not the raw key', async () => {
  const c = [{ jobKey: '3:1:4', units: 40, esiJobId: 8841300, status: 'active', endAt: NOW + 2 * HOUR, missing: false }];
  const r = await rig(run(result(), { carried: c as never }), { jobs: [jr(8841207)], carriedKeys: { '3:1:4': 40 } });
  const row = one(r.root, 'carried-row');
  assert.ok(text(row).startsWith('Capital Armor Plates40'), text(row));
  assert.equal(text(row).includes('3:1:4'), false);
});

test('K1.12 M4: a running job that a carried key holds is listed under its project, not Not in a plan', async () => {
  const c = [{ jobKey: '3:1:4', units: 40, esiJobId: 8841300, status: 'active', endAt: NOW + 2 * HOUR, missing: false }];
  const r = await rig(run(result(), { carried: c as never }), { jobs: [jr(8841300, { productTypeId: 3 })], carriedKeys: { '3:1:4': 40 } });
  const row = byT(r.root, 'job-row').find((x) => x.getAttribute('data-id') === '8841300');
  assert.ok(row, 'the job row is listed');
  const chipM = row.querySelectorAll('[data-t="job-match"]')[0]!;
  assert.equal(text(chipM), 'Avatar');
  assert.equal(chipM.getAttribute('data-s'), 'esi');
  assert.equal(row.querySelectorAll('[data-t="job-unmatched"]').length, 0);
});

test('Q21 Jobs: the recompute offer lists the missing facility places pre-ticked with the consent line; the click hands over only the ticked ones', async () => {
  const got: Array<readonly number[] | undefined> = [];
  const r = await rig(run(result()), { recompute: { versions: 'x', places: [{ placeId: 11, name: 'Sotiyo Home Forge' }, { placeId: 22, name: 'Tatara Home Reactions' }], run: async (p) => { got.push(p); } } });
  assert.equal(byT(r.root, 'stock-place').length, 2);
  assert.ok(byT(r.root, 'stock-place').every((x) => x.getAttribute('aria-checked') === 'true' && x.getAttribute('data-s') === 'facility' && text(x).startsWith('✓')));
  assert.match(text(one(r.root, 'facility-consent')), /Untick it and that place is not read\. Nothing leaves this computer\./);
  byT(r.root, 'stock-place')[1]!.fire('click', {});
  assert.equal(byT(r.root, 'stock-place')[1]!.getAttribute('aria-checked'), 'false');
  assert.equal(text(byT(r.root, 'stock-place')[1]!), 'Tatara Home Reactions', 'the check mark is gone');
  assert.deepEqual(got, [], 'nothing before the click');
  click(r.root, 'recompute');
  await flush();
  assert.deepEqual(got, [[11]]);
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

const jobRow = (root: El, id: string): El => { const r = byT(root, 'job-row').find((x) => x.getAttribute('data-id') === id); assert.ok(r, `row ${id}`); return r; };
const GOAL = { plan: { nodes: [{ key: '1:1', typeId: 1, depth: 0, name: 'Avatar' }], jobs: [] } };

test('T-U7 a job line opens with the item cell; the label keeps name and runs, the copy takes the bare name; no prices', async () => {
  const r = await rig(run(result()), { jobs: [jr(8841207)] });
  const cell = jobRow(r.root, '8841207').kids[0]!.kids[0]!;
  assert.equal(shape(cell), 'span.in-item[item]');
  assert.deepEqual(kids(cell), CELL('span'));
  assert.deepEqual(kids(cell.kids[1]!), ['span.in-name[job-name]', '#text', 'span.in-dim']);
  assert.equal(labelOf(cell), 'Copy Avatar');
  one(cell, 'copy-name').dispatch('click');
  assert.deepEqual(r.copies, ['Avatar']);
  assert.equal(byT(r.root, 'px').length, 0);
});

test('T-U7 copy and invention jobs draw bpc, research draws bp; a line with no product stays plain', async () => {
  const r = await rig(run(result()), { jobs: [jr(1, { activity: 8, productTypeId: 11 }), jr(2, { activity: 5, productTypeId: 12 }), jr(3, { activity: 3, productTypeId: 13 }), jr(4, { activity: 4, productTypeId: 14 }), jr(5, { activity: 11, productTypeId: 15 }), jr(6, { productTypeId: null as never })] });
  assert.deepEqual(['1', '2', '3', '4', '5'].map((id) => variantOf(jobRow(r.root, id))), ['bpc', 'bpc', 'bp', 'bp', 'icon']);
  assert.equal(byT(jobRow(r.root, '6'), 'item').length, 0);
  assert.equal(byT(jobRow(r.root, '6'), 'job-name').length, 1);
});

test('T-U7 the head names the goal item, a carried row its item; ask candidates stay plain', async () => {
  const c = [{ jobKey: '3:1:4', units: 40, esiJobId: 8841300, status: 'active', endAt: NOW + 2 * HOUR, missing: false }, { jobKey: 'n2#0', units: 12, esiJobId: 8841301, missing: true }];
  const r = await rig(run(result(GOAL), { carried: c as never }), { jobs: ASK_JOBS, asks: asks('several'), carriedKeys: { '3:1:4': 40 } });
  const head = one(r.root, 'job-head').kids[0]!;
  assert.equal(shape(head), 'span.in-item[item]');
  assert.deepEqual(kids(head), CELL('h3'));
  assert.equal(labelOf(head), 'Copy Avatar');
  assert.equal(text(head.kids[1]!), 'Avatar × 10 · revision 2');
  const [named, raw] = byT(r.root, 'carried-row');
  assert.deepEqual(kids(named!.kids[0]!), CELL('span.in-name'));
  assert.equal(labelOf(named!), 'Copy Capital Armor Plates');
  assert.equal(shape(raw!.kids[0]!), 'span.in-name');
  click(r.root, 'job-ask');
  assert.equal(byT(one(r.root, 'ask-dialog'), 'item').length, 0);
});

test('T-U7 a redraw keeps the focus; the same job in the list and in the carried list stay apart', async () => {
  const c = [{ jobKey: '3:1:4', units: 40, esiJobId: 8841300, status: 'active', endAt: NOW + 2 * HOUR, missing: false }];
  const r = await rig(run(result(GOAL), { carried: c as never }), { jobs: [jr(8841300, { productTypeId: 3 })], carriedKeys: { '3:1:4': 40 } });
  const pick = [(): El => one(jobRow(r.root, '8841300'), 'copy-name'), (): El => one(one(r.root, 'carried-row'), 'copy-name'), (): El => one(one(r.root, 'job-head'), 'copy-name')];
  for (const get of pick) {
    const before = get();
    before.focus();
    await r.view.refresh();
    assert.ok(get() !== before, 'redrawn');
    assert.ok(doc.activeElement === get(), 'the same control has the focus');
  }
});

test('T-U7 unmount stops the icon loader and the drawing', async () => {
  const l = loaders();
  try {
    const r = await rig(run(result()), { jobs: [jr(8841207)] });
    assert.equal(l.disconnected(), 0);
    r.view.unmount();
    assert.equal(l.disconnected(), 1);
    const kept = r.root.kids[0]!;
    await r.view.refresh();
    assert.ok(r.root.kids[0] === kept, 'nothing is drawn after unmount');
  } finally { l.restore(); }
});

test('UX-I-13: two quick clicks on Try again start one read', async () => {
  const r = { id: PID, ok: false, error: 'Assets is not available to Industry (not_permitted).' } as unknown as ProjectRun;
  const e = await rig(r, { jobs: [jr(1)], view: 'slots' });
  click(e.root, 'view-tab', 'jobs');
  click(e.root, 'retry');
  click(e.root, 'retry');
  await flush();
  assert.equal(e.runs, 1, 'the second click while the read runs is ignored');
});

test('copy and research jobs on one blueprint stay on their own lines', async () => {
  const r = await rig(run(result()), { jobs: [jr(9000001, { activity: 5 }), jr(9000002, { activity: 3 }), jr(9000003, { activity: 5 })] });
  const rows = byT(r.root, 'job-row');
  assert.deepEqual(rows.map((x) => x.getAttribute('data-id')), ['9000001', '9000002']);
});

test('UX-I-13: a failed Jobs read keeps the tabs and offers Try again', async () => {
  const r = { id: PID, ok: false, error: 'Assets is not available to Industry (not_permitted).' } as unknown as ProjectRun;
  const e = await rig(r, { jobs: [jr(1)], view: 'slots' });
  assert.equal(byT(e.root, 'job-count').length, 0, 'the failed read draws no job-count span');
  assert.equal(byT(e.root, 'job-head').length, 1, 'the head stays');
  const tabs = byT(e.root, 'view-tab');
  assert.ok(tabs.length >= 3, 'the tabs stay');
  assert.equal(text(tabs.find((n) => n.getAttribute('data-id') === 'jobs')!), 'Jobs ', 'the Jobs tab has no count');
  click(e.root, 'view-tab', 'timeline');
  assert.equal(tabs.length, byT(e.root, 'view-tab').length, 'a tab still works');
  click(e.root, 'view-tab', 'jobs');
  const m = one(e.root, 'msg-error');
  assert.ok(text(m).startsWith('Jobs could not be read'));
  assert.equal(byT(e.root, 'msg-error').length, 1);
  assert.equal((text(e.root).match(/Jobs could not be read/g) ?? []).length, 1, 'one failed-read message');
  assert.ok(!text(e.root).includes('Jobs not read'));
  assert.equal(text(one(e.root, 'retry')), 'Try again');
  assert.equal(e.runs, 0);
  Object.assign(r, run(result()));
  delete (r as { error?: string }).error;
  click(e.root, 'retry');
  await flush();
  assert.equal(e.runs, 1, 'the click re-runs the read once');
  assert.equal(byT(e.root, 'msg-error').length, 0);
  assert.equal(byT(e.root, 'job-row').length, 1, 'a later success shows the list');
});
