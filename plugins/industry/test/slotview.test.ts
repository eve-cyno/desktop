// The Slots view of the Jobs page on the fake DOM, from the board plugin-industry-jobs.html (states "Slots per character and pool",
// "Slots unknown", "Error: jobs scope missing"): used, free and next per pool and character, the pool totals, slots-unknown when a character's
// skills are not read, jobs-not-read when the jobs read fails, and the Slots tab selected on open.
// Asserts compare strings and attributes only (never a DOM node with deepEqual).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from './fakedom.js';
import type { El } from './fakedom.js';
import { FakeAssets } from './fakes/assets.js';
import { createAssetsSource } from '../src/assets/client.js';
import { mountJobs } from '../src/ui/jobs.js';
import type { JobsDeps } from '../src/ui/jobs.js';
import type { ProjectRun } from '../src/track/runner.js';
import type { JobRow } from '../src/assets/types.js';
import type { SlotCount } from '../src/plan/slots.js';

(globalThis as unknown as { document: unknown }).document = doc;

const NOW = 1_764_849_600_000;
const HOUR = 3_600_000;
const PID = '01900000-0000-7000-8000-00000000000a';
const byT = (root: El, t: string): El[] => root.querySelectorAll(`[data-t="${t}"]`);
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const text = (e: El): string => e.textContent;

const jr = (jobId: number, over: Partial<JobRow> = {}): JobRow => ({
  jobId, activity: 1, blueprintTypeId: 100, productTypeId: 1, runs: 1, licensedRuns: 1, status: 'active', startAt: NOW - HOUR, endAt: NOW + 6 * HOUR,
  facilityId: 1, placeId: 1000, holder: 'char', ownerKey: '91', installedByCountedCharacter: true, ...over,
});
const run: ProjectRun = { id: PID, ok: true, result: { rev: 2, jobs: [], stockAsOf: NOW }, carried: [], asOf: NOW };

async function rig(o: { jobs?: JobRow[]; slots?: Map<number, SlotCount>; readFails?: boolean; runFails?: boolean } = {}): Promise<El> {
  const root = doc.createElement('div');
  const fake = new FakeAssets();
  fake.shareIndustry = true;
  fake.official = true;
  fake.readFails = o.readFails ?? false;
  fake.jobs = o.jobs ?? [];
  const slots = o.slots ?? new Map([[91, { manufacturing: 11, science: 11, reactions: 11 }]]);
  const deps: JobsDeps = {
    runner: {
      noticeSeen: () => undefined, latest: () => (o.runFails === true ? undefined : run), asks: () => [], answer: async () => undefined,
      runOnce: async () => { if (o.runFails === true) throw new Error('The engine did not start.'); return { projects: [run], stockAsOf: null, jobsAsOf: null }; },
      context: () => (o.runFails === true ? undefined : ({ live: { slots } }) as unknown as ReturnType<NonNullable<JobsDeps['runner']['context']>>),
    },
    store: {
      getProjectIndex: () => [{ id: PID, name: 'Avatar', status: 'active', priority: 0, headRev: 2, createdAt: '2026-12-04T10:00:00Z', summary: { derived: true, asOf: '2026-12-04T10:00:00Z', jobsTotal: 6 } }],
      getRev: () => ({ basis: { carried: {} } }),
      appendFact: async () => undefined,
    } as unknown as JobsDeps['store'],
    projectId: PID,
    nowMs: () => NOW,
    characters: [{ id: 91, name: 'Pilot B' }, { id: 92, name: 'Pilot C' }],
    assets: createAssetsSource({ call: fake.call }),
  };
  const view = mountJobs(root as unknown as HTMLElement, deps);
  await view.ready;
  await flush();
  return root;
}
const row = (root: El, id: string): El => {
  const r = byT(root, 'slot-row').find((x) => x.getAttribute('data-id') === id);
  assert.ok(r, `slot-row ${id}`);
  return r;
};
const inRow = (r: El, t: string): string => text(r.querySelectorAll(`[data-t="${t}"]`)[0]!);

test('T2.2 the Slots tab is selected on open, next to Jobs; the pools come in board order', async () => {
  const root = await rig({ jobs: [jr(1)] });
  const tabs = byT(root, 'view-tab');
  const sel = tabs.filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.getAttribute('data-id'));
  assert.deepEqual(sel, ['slots']);
  assert.ok(tabs.some((t) => t.getAttribute('data-id') === 'jobs'));
  assert.equal(byT(root, 'slot-pools').length, 1);
  assert.deepEqual(byT(root, 'slot-pool').map((p) => p.getAttribute('data-id')), ['mfg', 'rea', 'sci']);
  assert.equal(byT(root, 'job-row').length, 0, 'the job list waits behind the Jobs tab');
  assert.equal(byT(root, 'slack-note').length, 1);
  assert.equal(byT(root, 'slack-note')[0]!.textContent, 'Slack counts each character\'s job slots, and a busy slot from the time it frees. A job with no character, or whose character\'s slots are unknown, is counted as if it had a free slot.');
});

test('T2.2 used, free and next per pool and character; the pool total counts the pool', async () => {
  const root = await rig({ jobs: [jr(1), jr(2, { endAt: NOW + 4 * HOUR }), jr(3, { activity: 11, status: 'paused' })] });
  const m = row(root, 'mfg-91');
  assert.equal(inRow(m, 'slot-used'), '2/11');
  assert.equal(inRow(m, 'slot-free'), '9 free now');
  assert.equal(inRow(m, 'slot-next'), 'next job ends in 4 h');
  assert.equal(m.querySelectorAll('[data-t="pool-chip"]')[0]!.getAttribute('data-s'), 'esi');
  const r = row(root, 'rea-91');
  assert.equal(inRow(r, 'slot-used'), '1/11');
  assert.equal(inRow(r, 'slot-next'), 'Paused');
  const s = row(root, 'sci-91');
  assert.equal(inRow(s, 'slot-used'), '0/11');
  assert.equal(inRow(s, 'slot-next'), 'idle');
  const totals = byT(root, 'pool-total').map(text);
  // Character 92 has no slot totals: one slot per pool is assumed.
  assert.equal(totals[0], 'Pool (Pilot B + Pilot C): 2 of 12 used, 10 free');
  assert.equal(totals[2], 'Pool (Pilot B + Pilot C): 0 of 12 used, 12 free');
});

test('T2.2 a character without slot totals shows slots-unknown; more jobs than the one assumed slot warn', async () => {
  const root = await rig({ jobs: [jr(5, { ownerKey: '92' }), jr(6, { ownerKey: '92' })] });
  const m = row(root, 'mfg-92');
  assert.equal(inRow(m, 'slots-unknown'), 'Slots unknown, 1 assumed');
  assert.equal(inRow(m, 'slot-used'), '2/1');
  assert.equal(inRow(m, 'slot-free'), '0 free');
  const note = m.querySelectorAll('[data-k="warn"]');
  assert.equal(note.length, 1);
  assert.equal(text(note[0]!), '2 jobs run, more than the 1 slot assumed. The plan will not schedule onto this character until skills are read.');
  assert.equal(row(root, 'mfg-91').querySelectorAll('[data-t="slots-unknown"]').length, 0);
  assert.equal(byT(root, 'pool-total').map(text)[0], 'Pool (Pilot B + Pilot C): 1 of 12 used, 11 free');
});

test('T2.2 a failed jobs read shows the error, then every character as jobs not read', async () => {
  const root = await rig({ readFails: true });
  assert.equal(byT(root, 'msg-error').length, 1);
  const tabs = byT(root, 'view-tab');
  assert.equal(tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.getAttribute('data-id'), 'slots');
  const r = row(root, 'mfg-91');
  assert.equal(inRow(r, 'jobs-not-read'), 'Jobs not read');
  assert.equal(r.querySelectorAll('[data-t="pool-chip"]')[0]!.getAttribute('data-s'), 'manual');
  assert.equal(inRow(r, 'slot-next'), 'jobs not read');
  assert.equal(byT(root, 'slot-used').length, 0);
});

test('T2.2 the Jobs tab shows the job list and selects itself', async () => {
  const root = await rig({ jobs: [jr(1)] });
  byT(root, 'view-tab').find((t) => t.getAttribute('data-id') === 'jobs')!.fire('click', {});
  assert.equal(byT(root, 'job-row').length, 1);
  assert.equal(byT(root, 'slot-pools').length, 0);
  assert.equal(byT(root, 'view-tab').find((t) => t.getAttribute('aria-selected') === 'true')?.getAttribute('data-id'), 'jobs');
});

test('T2.2 a run that failed before Track (no runner context): the Slots view claims no "Slots unknown", it shows the run error only', async () => {
  const root = await rig({ jobs: [jr(1)], runFails: true });
  assert.equal(byT(root, 'slots-unknown').length, 0, 'no slot totals were read: nothing to call unknown');
  assert.equal(byT(root, 'slot-row').length, 0);
  const errs = root.querySelectorAll('[data-t="msg-error"]').map(text);
  assert.equal(errs.length, 1, errs.join(' | '));
  assert.match(errs[0]!, /The engine did not start/);
});
