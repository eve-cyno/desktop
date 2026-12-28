// The Timeline view of the Jobs page on the fake DOM, from the board plugin-industry-jobs.html (states "Timeline, critical path,
// slack, finish", "Ishtar T2 timeline", "Narrow pane (420 px)", the slack label): the stage groups with their delivered counts, one row
// per plan node with a bar from the live plan (the Plan call on the Track answer's replanBase, slot-aware start and end in
// seconds after its `at`; Track's own plan is the basis plan and is never drawn), tl-critical from the Track answer, slack, the finish
// estimate and the critical path, both the live plan's (one finish date everywhere). The live plan is asked for on open: a skeleton until it resolves, its
// error when it fails.
// Asserts compare strings and attributes only (never a DOM node with deepEqual).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountJobs } from '../src/ui/jobs.js';
import type { JobsDeps, JobsView } from '../src/ui/jobs.js';
import type { ProjectRun } from '../src/track/runner.js';
import type { LivePlanResult } from '../src/track/live.js';
import { refreshedSummary } from '../src/track/summary.js';

(globalThis as unknown as { document: unknown }).document = doc;

// Dec 4 2025 12:00 UTC.
const NOW = 1_764_849_600_000;
const H = 3_600;
const D = 86_400;
const PID = '01900000-0000-7000-8000-00000000000b';
const NOTE = 'Slack counts each character\'s job slots, and a busy slot from the time it frees. A job with no character, or whose character\'s slots are unknown, is counted as if it had a free slot. The bars and the finish are the schedule as it would be re-planned now. Slack and the critical path marks are the tracker\'s own and may not add up to that finish.';
const SUMMARY = { derived: true as const, asOf: '2025-12-04T10:00:00Z', stages: [], jobsTotal: 0 };
const dayOf = (iso: string): string => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const text = (e: El): string => e.textContent;
const one = (root: El, t: string): El => { const x = byT(root, t); assert.equal(x.length, 1, `${t} x${x.length}`); return x[0]!; };

type TJob = { id: string; state: string; slack: number; critical?: boolean; endAt?: number };
type PJob = { id: string; start: number; end: number };
/**
 * `plan`: the live plan's jobs with their slot-aware start and end; `chain`: the live plan's makespan, the finish estimate;
 * `trackMakespan`: Track's schedule makespan, the finish only without a live plan. `unknownBy`: the Track schedule's finishUnknownBy.
 */
interface Case {
  nodes: Array<{ key: string; name: string; stage: string | null; kind?: string; jobIds?: string[] }>; track: TJob[]; plan: PJob[]; trackMakespan: number; chain: number;
  unknownBy?: string[];
  /** The Track schedule has no criticalPath (a malformed or partial answer). */
  noCritical?: boolean;
}
/** Track's own plan is the basis plan: its times are not the live ones. The rig puts them BASIS later, so a bar drawn from it is wrong. */
const BASIS = 9 * D;

/** The Avatar board state: reactions all delivered, a running and a blocked capital component, the hull on the critical path. */
const AVATAR: Case = {
  nodes: [
    { key: '500:11', name: 'Ferrogel', stage: 'reactions' },
    { key: '600:1', name: 'Capital Computer System', stage: 'capital-components' },
    { key: '700:1', name: 'Capital Construction Parts', stage: 'capital-components' },
    { key: '800:1', name: 'Avatar', stage: 'hull-assembly' },
  ],
  track: [
    { id: '500:11:0', state: 'delivered', slack: 0 },
    { id: '600:1:0', state: 'running', slack: 40 * H, endAt: NOW + 10 * H * 1000 },
    { id: '600:1:1', state: 'planned', slack: 20 * H },
    { id: '700:1:0', state: 'blocked', slack: 0, critical: true },
    { id: '800:1:0', state: 'planned', slack: 0, critical: true },
  ],
  plan: [{ id: '600:1:1', start: 10 * H, end: 30 * H }, { id: '700:1:0', start: 0, end: 2 * D }, { id: '800:1:0', start: 2 * D, end: 6 * D }],
  trackMakespan: 5 * D, chain: 6 * D,
};
/** The Ishtar T2 board state: invention first, nothing running. */
const ISHTAR: Case = {
  nodes: [
    { key: '100:8', name: 'Ishtar Blueprint', stage: 'invention' },
    { key: '200:11', name: 'Ferrogel', stage: 'reactions' },
    { key: '300:1', name: 'Ishtar', stage: 'hull-assembly' },
  ],
  track: [{ id: '100:8:0', state: 'planned', slack: 0, critical: true }, { id: '200:11:0', state: 'planned', slack: 12 * H }, { id: '300:1:0', state: 'planned', slack: 0, critical: true }],
  plan: [{ id: '100:8:0', start: 0, end: D }, { id: '200:11:0', start: 0, end: 2 * D }, { id: '300:1:0', start: 2 * D, end: 3 * D }],
  trackMakespan: 3 * D, chain: 3 * D,
};

function runOf(c: Case): ProjectRun {
  const typeOf = (key: string): number => Number(key.split(':')[0]);
  const result = {
    rev: 2, stockAsOf: NOW,
    plan: { nodes: c.nodes.map((n) => ({
      key: n.key, name: n.name, stage: n.stage, typeId: typeOf(n.key), kind: n.kind ?? 'manufacturing',
      jobIds: n.jobIds ?? c.track.filter((j) => j.id.startsWith(`${n.key}:`)).map((j) => j.id),
    })), jobs: c.track.map((j) => {
      const p = c.plan.find((x) => x.id === j.id);
      return { id: j.id, typeId: typeOf(j.id), ...(p === undefined ? {} : { start: p.start + BASIS, end: p.end + BASIS }) };
    }), makespan: c.chain + BASIS },
    jobs: c.track, schedule: {
      makespan: c.trackMakespan, ...(c.noCritical === true ? {} : { criticalPath: c.track.filter((j) => j.critical).map((j) => j.id) }), ...(c.unknownBy === undefined ? {} : { finishUnknownBy: c.unknownBy }),
    },
  };
  return { id: PID, ok: true, result, carried: [], asOf: NOW };
}
const liveOf = (c: Case, at = NOW): LivePlanResult => ({ plan: { jobs: c.plan, makespan: c.chain }, at, headRev: 2, key: 'k' });

async function rig(o: { c?: Case; now?: number; at?: number; runAsOf?: number; live?: () => Promise<LivePlanResult | undefined>; out?: { view?: JobsView } } = {}): Promise<El> {
  const c = o.c ?? AVATAR;
  const root = doc.createElement('div');
  const fake = new FakeAssets();
  fake.shareIndustry = true;
  fake.official = true;
  const run = o.runAsOf === undefined ? runOf(c) : { ...runOf(c), asOf: o.runAsOf };
  const deps: JobsDeps = {
    runner: {
      noticeSeen: () => undefined, latest: () => run, asks: () => [], answer: async () => undefined,
      runOnce: async () => ({ projects: [run], stockAsOf: null, jobsAsOf: null }),
    },
    store: {
      getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2025-12-04T10:00:00Z', summary: { derived: true, asOf: '2025-12-04T10:00:00Z', jobsTotal: 5 } }],
      getRev: () => ({ basis: { carried: {} } }),
      appendFact: async () => undefined,
    } as unknown as JobsDeps['store'],
    projectId: PID,
    nowMs: () => o.now ?? NOW,
    characters: [{ id: 91, name: 'Pilot B' }],
    assets: createAssetsSource({ call: fake.call }),
    livePlan: o.live ?? (async () => liveOf(c, o.at)),
  };
  const view = mountJobs(root as unknown as HTMLElement, deps);
  if (o.out !== undefined) o.out.view = view;
  await view.ready;
  await flush();
  return root;
}
const openTimeline = async (root: El): Promise<void> => {
  byT(root, 'view-tab').find((t) => t.getAttribute('data-id') === 'timeline')!.fire('click', {});
  await flush();
  await flush();
};
const row = (root: El, id: string): El => {
  const r = byT(root, 'tl-row').find((x) => x.getAttribute('data-id') === id);
  assert.ok(r, `tl-row ${id}`);
  return r;
};
const barOf = (r: El): El => r.querySelectorAll('[data-k]')[0]!;

test('T2.3 the Timeline tab sits after Slots and counts the plan jobs', async () => {
  const root = await rig();
  const tabs = byT(root, 'view-tab');
  assert.deepEqual(tabs.map((t) => t.getAttribute('data-id')), ['jobs', 'slots', 'timeline']);
  assert.equal(text(tabs[2]!), 'Timeline 5 jobs');
  await openTimeline(root);
  assert.equal(byT(root, 'view-tab').find((t) => t.getAttribute('aria-selected') === 'true')?.getAttribute('data-id'), 'timeline');
  assert.equal(byT(root, 'timeline').length, 1);
  assert.equal(byT(root, 'slot-pools').length, 0);
});

test('T2.3 the Avatar timeline: C8 groups with delivered counts, a row per open node, bars from the live plan', async () => {
  const root = await rig();
  await openTimeline(root);
  const ax = byT(root, 'tl-axis')[0]!;
  assert.equal(text(ax.childNodes[0]!), 'Day 0 = Dec 4 12:00');
  assert.equal(ax.childNodes[1]!.childNodes.length, 7);
  const groups = byT(root, 'tl-group');
  assert.deepEqual(groups.map((g) => g.getAttribute('data-id')), ['reactions', 'capital-components', 'hull-assembly', 'delivered']);
  assert.deepEqual(groups.map(text), ['Reactions1 of 1 job delivered', 'Capital components0 of 3 jobs delivered', 'Hull assembly0 of 1 job delivered', 'Delivered1 of 5 jobs']);
  assert.ok(text(byT(root, 'timeline')[0]!).includes('All delivered; nothing left to schedule'), 'the delivered Reactions group says so');
  assert.deepEqual(byT(root, 'tl-row').map((r) => r.getAttribute('data-id')), ['600:1', '700:1', '800:1']);
  // The running job and the live plan's planned job: from now to the later end (30 h of 6 days).
  const cs = row(root, '600:1');
  assert.equal(barOf(cs).getAttribute('data-t'), 'tl-bar');
  assert.equal(barOf(cs).getAttribute('data-k'), 'run');
  assert.equal(barOf(cs).getAttribute('style'), 'left:0%;width:20.8%');
  assert.equal(text(cs.childNodes[0]!.childNodes[0]!), 'Capital Computer System');
  assert.equal(text(cs.childNodes[0]!.childNodes[1]!), '2 jobs: 1 running');
  assert.equal(text(cs.querySelectorAll('[data-t="slack"]')[0]!), 'Dec 4 to Dec 5slack 20 h');
  const hull = row(root, '800:1');
  assert.equal(barOf(hull).getAttribute('style'), 'left:33.3%;width:66.7%');
  assert.equal(barOf(hull).getAttribute('data-k'), 'plan');
  const fin = byT(root, 'finish-estimate')[0]!;
  assert.equal(text(fin), 'Finish estimate Dec 10');
  // No "whole chain" clause; it repeated the finish estimate's plan as if it were a longer chain.
  assert.equal(text(byT(root, 'critical-path')[0]!), 'Critical path 6 d 0 h remaining');
  assert.equal(byT(root, 'slack-note').length, 1);
  assert.equal(text(byT(root, 'slack-note')[0]!), NOTE);
});

test('T2.3 a critical job gets tl-critical; a blocked one says so', async () => {
  const root = await rig();
  await openTimeline(root);
  const cp = row(root, '700:1');
  const bar = barOf(cp);
  assert.equal(bar.getAttribute('data-t'), 'tl-critical');
  assert.equal(bar.getAttribute('data-crit'), '1');
  assert.equal(bar.getAttribute('data-k'), 'blocked');
  assert.equal(cp.querySelectorAll('[data-t="job-state"]')[0]!.getAttribute('data-s'), 'blocked');
  assert.equal(text(cp.querySelectorAll('[data-t="slack"]')[0]!), 'Dec 4 to Dec 6critical path');
  assert.equal(barOf(row(root, '600:1')).getAttribute('data-crit'), null);
});

test('T2.3 the Ishtar T2 timeline: Invention first, nothing running, every bar planned', async () => {
  const root = await rig({ c: ISHTAR });
  await openTimeline(root);
  assert.deepEqual(byT(root, 'tl-group').map((g) => g.getAttribute('data-id')), ['invention', 'reactions', 'hull-assembly', 'delivered']);
  assert.deepEqual(byT(root, 'tl-row').map((r) => barOf(r).getAttribute('data-k')), ['plan', 'plan', 'plan']);
  assert.equal(text(byT(root, 'critical-path')[0]!), 'Critical path 3 d 0 h remaining');
});

test('T2.3 at 420 px every row keeps its text line (tl-text), with the dates and the slack', async () => {
  const root = await rig();
  await openTimeline(root);
  const rows = byT(root, 'tl-row');
  assert.equal(byT(root, 'tl-text').length, rows.length);
  assert.equal(text(rows[1]!.querySelectorAll('[data-t="tl-text"]')[0]!), 'Dec 4 to Dec 6critical path');
});

test('K2.12 review: the bars come from the live plan, seconds after its `at`, never from Track\'s basis plan; so does the finish', async () => {
  // The live plan was computed an hour ago: its times are seconds after then, so each bar moves an hour earlier, and the finish with them.
  const root = await rig({ at: NOW - H * 1000 });
  await openTimeline(root);
  assert.equal(byT(root, 'msg-loading').length, 0);
  assert.equal(byT(root, 'timeline').length, 1);
  // Hull: 2 d to 6 d after the live plan's `at`, so 47 h to 143 h from now, on an axis of six whole days (144 h).
  assert.equal(barOf(row(root, '800:1')).getAttribute('style'), 'left:32.6%;width:66.7%');
  // The planned Capital Computer System job: 9 h to 29 h from now; the running one holds 0 to 10 h.
  assert.equal(barOf(row(root, '600:1')).getAttribute('style'), 'left:0%;width:20.1%');
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate Dec 10');
  assert.equal(text(byT(root, 'critical-path')[0]!), 'Critical path 5 d 23 h remaining');
});

test('K2.12 review: a pending live plan shows a skeleton, then the timeline; a failed one shows its error', async () => {
  let done!: (r: LivePlanResult) => void;
  const root = await rig({ live: () => new Promise((r) => { done = r; }) });
  await openTimeline(root);
  assert.equal(byT(root, 'msg-loading').length, 1);
  assert.equal(byT(root, 'timeline').length, 0);
  done(liveOf(AVATAR));
  await flush();
  await flush();
  assert.equal(byT(root, 'msg-loading').length, 0);
  assert.equal(byT(root, 'timeline').length, 1);
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate Dec 10');

  const bad = await rig({ live: async () => ({ error: 'The tracker answer has no re-plan base, so the plan was not recomputed.' }) });
  await openTimeline(bad);
  assert.equal(byT(bad, 'timeline').length, 0);
  const m = byT(bad, 'msg-error');
  assert.equal(m.length, 1);
  assert.ok(text(m[0]!).includes('no re-plan base'));
});

test('K2.12 re-review: refresh (as after an accept) asks for the live plan again, and the new bars show', async () => {
  let asks = 0;
  const out: { view?: JobsView } = {};
  // The second answer is the plan after the accept: the hull one day later.
  const later = AVATAR.plan.map((j) => (j.id === '800:1:0' ? { ...j, end: j.end + D } : j));
  const root = await rig({ out, live: async () => { asks++; return asks === 1 ? liveOf(AVATAR) : { ...liveOf(AVATAR), plan: { jobs: later, makespan: AVATAR.chain + D }, key: 'k2' }; } });
  await openTimeline(root);
  assert.equal(asks, 1);
  assert.equal(text(row(root, '800:1').querySelectorAll('[data-t="slack"]')[0]!), 'Dec 6 to Dec 10critical path');
  await out.view!.refresh();
  await flush();
  await flush();
  assert.equal(asks, 2, 'refresh drops the pending ask, so the Timeline asks again');
  assert.equal(text(row(root, '800:1').querySelectorAll('[data-t="slack"]')[0]!), 'Dec 6 to Dec 11critical path');
  // The finish is the re-asked live plan's, like the bars.
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate Dec 11');
});

test('K2.12 review: with no live plan yet the rows are drawn without bars; the finish falls back to Track\'s schedule, unknown without one', async () => {
  const root = await rig({ live: async () => undefined });
  await openTimeline(root);
  assert.equal(barOf(row(root, '800:1')).getAttribute('style'), 'left:0%;width:0%');
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate Dec 9');
  const bare = await rig({ c: { ...AVATAR, trackMakespan: Number.NaN }, live: async () => undefined });
  await openTimeline(bare);
  assert.equal(text(byT(bare, 'finish-estimate')[0]!), 'Finish estimate unknown');
  assert.equal(text(byT(bare, 'critical-path')[0]!), 'Critical path unknown');
});

test('K2.12 review: a job whose finish the engine cannot know makes the finish and the critical path lower bounds ("at least")', async () => {
  const root = await rig({ c: { ...AVATAR, unknownBy: ['700:1:0'] } });
  await openTimeline(root);
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate at least Dec 10');
  assert.equal(text(byT(root, 'critical-path')[0]!), 'Critical path at least 6 d 0 h remaining');
  // The date stays the board's <b>.
  const b = byT(root, 'finish-estimate')[0]!.childNodes[1]!;
  assert.equal(b.tag, 'b');
  assert.equal(text(b), 'Dec 10');
});

test('R6 B the Timeline reads "at least" with the shared makespan read, as the card does, even when the schedule has no critical path', async () => {
  const root = await rig({ c: { ...AVATAR, unknownBy: ['700:1:0'], noCritical: true } });
  await openTimeline(root);
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate at least Dec 10');
  assert.equal(text(byT(root, 'critical-path')[0]!), 'Critical path at least 6 d 0 h remaining');
});

test('one finish: a stale run with no live plan dates the finish from the run, like the card, and counts the remaining from now', async () => {
  const asOf = NOW - D * 1000;
  const root = await rig({ runAsOf: asOf, live: async () => undefined });
  await openTimeline(root);
  const card = refreshedSummary(SUMMARY, (runOf(AVATAR) as { result: unknown }).result, [], {}, asOf);
  assert.equal(dayOf(card!.finishAt!), 'Dec 8');
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate Dec 8');
  assert.equal(text(byT(root, 'critical-path')[0]!), 'Critical path 4 d 0 h remaining');
  // With a live plan the run's age does not matter: the plan has its own time.
  const live = await rig({ runAsOf: asOf });
  await openTimeline(live);
  assert.equal(text(byT(live, 'finish-estimate')[0]!), 'Finish estimate Dec 10');
});

test('one finish (review): a finish that has passed reads overdue, not 1 min remaining', async () => {
  const run = await rig({ runAsOf: NOW - 9 * D * 1000, live: async () => undefined });
  await openTimeline(run);
  assert.equal(text(byT(run, 'critical-path')[0]!), 'Critical path overdue');
  const plan = await rig({ c: ISHTAR, at: NOW - 9 * D * 1000 });
  await openTimeline(plan);
  assert.equal(text(byT(plan, 'critical-path')[0]!), 'Critical path overdue');
});

test('one finish: the finish estimate, the critical path and the card name the live plan\'s date, not Track\'s', async () => {
  // Track's schedule (5 d) and the live plan (6 d) disagree. Every finish figure is
  // the live plan's, the schedule as it would be re-planned now; slack and the critical marks stay Track's, and the note says so.
  const root = await rig();
  await openTimeline(root);
  assert.equal(text(byT(root, 'finish-estimate')[0]!), 'Finish estimate Dec 10');
  assert.equal(text(byT(root, 'critical-path')[0]!), 'Critical path 6 d 0 h remaining');
  // The card: the summary's finishAt is the same instant.
  const card = refreshedSummary(SUMMARY, (runOf(AVATAR) as { result: unknown }).result, [], {}, NOW, [], liveOf(AVATAR) as { plan: unknown; at: number });
  assert.equal(card?.finishAt, new Date(NOW + AVATAR.chain * 1000).toISOString());
  assert.equal(barOf(row(root, '800:1')).getAttribute('style'), 'left:33.3%;width:66.7%');
  assert.equal(text(byT(root, 'slack-note')[0]!), NOTE);

  // A Track finish past the plan's moves nothing: not the date, not the axis.
  const late = await rig({ c: { ...AVATAR, trackMakespan: 8 * D } });
  await openTimeline(late);
  assert.equal(text(byT(late, 'finish-estimate')[0]!), 'Finish estimate Dec 10');
  assert.equal(barOf(row(late, '800:1')).getAttribute('style'), 'left:33.3%;width:66.7%');

  // The finish is never before the end of a running job: 10 h from now, past a plan of 1 h.
  const short = await rig({ c: { ...AVATAR, chain: H } });
  await openTimeline(short);
  assert.equal(text(byT(short, 'critical-path')[0]!), 'Critical path 10 h 0 min remaining');
});

test('one finish: a finish that moves a few minutes over midnight UTC is written, so the card never names another day than the Timeline', () => {
  const { result } = runOf(AVATAR) as { result: unknown };
  const at = (makespan: number): { plan: unknown; at: number } => ({ plan: { makespan }, at: NOW });
  const card = refreshedSummary(SUMMARY, result, [], {}, NOW, [], at(6 * D + 12 * H - 60))!;
  assert.equal(dayOf(card.finishAt!), 'Dec 10');
  assert.equal(refreshedSummary(card, result, [], {}, NOW, [], at(6 * D + 12 * H - 240)), null, 'three minutes on the same day write nothing');
  assert.equal(dayOf(refreshedSummary(card, result, [], {}, NOW, [], at(6 * D + 12 * H + 60))!.finishAt!), 'Dec 11');
});

test('T2.3 buy nodes and nodes without jobs form no group; a job node without a C8 stage is drawn with Components', async () => {
  // Engine plan nodes: a leaf (buy) node has kind "leaf", stage null and no jobIds; a node with stage "" and no jobIds has nothing to draw.
  const c: Case = {
    ...AVATAR,
    nodes: [
      ...AVATAR.nodes,
      { key: '34:0', name: 'Tritanium', stage: null, kind: 'leaf', jobIds: [] },
      { key: '900:1', name: 'Unscheduled part', stage: '', jobIds: [] },
    ],
  };
  const root = await rig({ c });
  await openTimeline(root);
  assert.deepEqual(byT(root, 'tl-group').map((g) => g.getAttribute('data-id')), ['reactions', 'capital-components', 'hull-assembly', 'delivered']);
  assert.ok(!text(byT(root, 'timeline')[0]!).includes('Tritanium'));

  // A manufacturing node with jobs but no card stage (other manufacturing) still gets its row, under Components.
  const other: Case = {
    ...AVATAR,
    nodes: [...AVATAR.nodes, { key: '950:1', name: 'Other part', stage: '' }],
    track: [...AVATAR.track, { id: '950:1:0', state: 'planned', slack: 5 * H }],
  };
  const r2 = await rig({ c: other });
  await openTimeline(r2);
  assert.deepEqual(byT(r2, 'tl-group').map((g) => g.getAttribute('data-id')), ['reactions', 'components', 'capital-components', 'hull-assembly', 'delivered']);
  assert.equal(byT(r2, 'tl-row').filter((x) => x.getAttribute('data-id') === '950:1').length, 1);
});

test('T2.3 a paused job keeps its node open: the row is drawn as planned, from the live plan, not as running', async () => {
  const c: Case = {
    ...AVATAR,
    track: AVATAR.track.map((j) => (j.id === '600:1:0' ? { id: j.id, state: 'paused', slack: 40 * H } : j)),
  };
  const root = await rig({ c });
  await openTimeline(root);
  const cs = row(root, '600:1');
  assert.equal(barOf(cs).getAttribute('data-k'), 'plan');
  assert.equal(barOf(cs).getAttribute('data-t'), 'tl-bar');
  assert.equal(text(cs.childNodes[0]!.childNodes[1]!), '2 jobs');
  // No running hold: the bar is the live plan's job alone (10 h to 30 h of 6 days).
  assert.equal(barOf(cs).getAttribute('style'), 'left:6.9%;width:13.9%');
  assert.equal(text(cs.querySelectorAll('[data-t="slack"]')[0]!), 'Dec 4 to Dec 5slack 20 h');
});

test('T2.3 an open node with no live-plan job and nothing running gets a zero-width bar at now', async () => {
  const c: Case = { ...AVATAR, plan: AVATAR.plan.filter((j) => j.id !== '800:1:0') };
  const root = await rig({ c });
  await openTimeline(root);
  const hull = row(root, '800:1');
  assert.equal(barOf(hull).getAttribute('data-k'), 'plan');
  assert.equal(barOf(hull).getAttribute('style'), 'left:0%;width:0%');
  assert.equal(text(hull.querySelectorAll('[data-t="slack"]')[0]!), 'Dec 4 to Dec 4critical path');
  assert.equal(text(hull.querySelectorAll('[data-t="tl-text"]')[0]!), 'Dec 4 to Dec 4critical path');
});

// ---- item cells ----------------------------------------------------------------------------------------------------------------------
const shape = (e: El): string => `${e.tag}${e.className ? `.${e.className.split(/\s+/).join('.')}` : ''}${e.getAttribute('data-t') ? `[${e.getAttribute('data-t')}]` : ''}`;
const kids = (e: El): string[] => e.kids.map(shape);
const CELL = (name: string): string[] => ['span.in-thumb[item-ico]', name, 'button.in-copy-name[copy-name]'];
const variantOf = (e: El): string | null => one(e, 'item-ico').getAttribute('data-v');
const labelOf = (e: El): string | null => one(e, 'copy-name').getAttribute('aria-label');

test('T-U7 a timeline node row carries the item cell, blueprint kinds as bpc; stage rows carry none', async () => {
  const root = await rig();
  await openTimeline(root);
  const cell = row(root, '800:1').kids[0]!.kids[0]!;
  assert.equal(shape(cell), 'span.in-item[item]');
  assert.deepEqual(kids(cell), CELL('span.in-name'));
  assert.equal(labelOf(cell), 'Copy Avatar');
  assert.equal(variantOf(cell), 'icon');
  const stageRows = byT(root, 'tl-group').concat(byT(root, 'tl-row').filter((x) => !(x.getAttribute('data-id') ?? '').includes(':')));
  assert.ok(stageRows.length > 3, 'group headers and the all-delivered row are there');
  for (const s of stageRows) assert.equal(byT(s, 'item').length, 0);
  const inv: Case = { ...ISHTAR, nodes: ISHTAR.nodes.map((n) => (n.key === '100:8' ? { ...n, kind: 'invention' } : n)) };
  const b = await rig({ c: inv });
  await openTimeline(b);
  assert.equal(variantOf(row(b, '100:8')), 'bpc');
});

const tickText = (root: El): string => byT(root, 'tl-axis')[0]!.childNodes[1]!.childNodes.map((k) => text(k as El)).join('|');

test('F1: the Time line ticks never repeat: whole days as dates (Avatar, 6 d), whole hours after Day 0 under 4.5 d (Ishtar, 3 d)', async () => {
  const av = await rig();
  await openTimeline(av);
  assert.equal(tickText(av), 'Dec 4|Dec 5|Dec 6|Dec 7|Dec 8|Dec 9|Dec 10');
  const ish = await rig({ c: ISHTAR });
  await openTimeline(ish);
  assert.equal(text(byT(ish, 'tl-axis')[0]!.childNodes[0]!), 'Day 0 = Dec 4 12:00');
  assert.equal(tickText(ish), '0 h|12 h|1 d 0 h|1 d 12 h|2 d 0 h|2 d 12 h|3 d 0 h');
});

test('A4: a short live plan gets a short axis, in minutes, not a one-day floor', async () => {
  const short: Case = {
    nodes: [{ key: '800:1', name: 'Avatar', stage: 'hull-assembly' }], track: [{ id: '800:1:0', state: 'planned', slack: 0, critical: true }],
    plan: [{ id: '800:1:0', start: 0, end: 240 }], trackMakespan: 240, chain: 240,
  };
  const root = await rig({ c: short });
  await openTimeline(root);
  assert.equal(tickText(root), '0 min|1 min|2 min|3 min|4 min|5 min|6 min');
});

test('UX-I-16: an axis that crosses into the next year shows the year on the next year\'s dates only', async () => {
  const now = Date.UTC(2025, 11, 29, 12);
  const root = await rig({ now, at: now, runAsOf: now });
  await openTimeline(root);
  assert.equal(tickText(root), 'Dec 29|Dec 30|Dec 31|Jan 1, 2026|Jan 2, 2026|Jan 3, 2026|Jan 4, 2026');
  assert.equal(text(byT(root, 'tl-axis')[0]!.childNodes[0]!).startsWith('Day 0 = Dec 29 '), true);
});
