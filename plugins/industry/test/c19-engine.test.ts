// Engine findings that only engine 2.3.0 fixes.
// Each test runs on the real engine. They were written as todo on 2.2.0, where they failed; the re-pin to 2.3.0 removed the
// flags and aligned two with how 2.3.0 behaves (the consumer sits at the unread place, as the data test does; the unfinished case reads schedule.finishUnknownBy, since a
// blocked job keeps its Seconds and makespan is then a lower bound). The cases are the oracle's own Track requests, changed only
// where the scenario needs it; every compared number comes from an engine answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineHelper, oracle } from './fakes/oracle.js';
import type { Helper } from './fakes/oracle.js';
import { readReplanBase, shownMakespan } from '../src/track/result.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Params = any;
interface Claim { typeId: number; place: number; quantity: number }
interface Job { id: string; state: string; reason?: string; action?: string; slack?: number; short?: { typeId: number; quantity: number }[] }
interface Next { kind: string; jobIds?: string[]; reason?: string; action?: string }
interface Answer { jobs: Job[]; next: Next[]; claimsOpen: Claim[]; schedule: { makespan: number; criticalPath: string[]; finishUnknownBy: string[] } }
interface Track { track(p: Params): Promise<Answer> }

const FACILITY = 1040000000001; // where the oracle's jobs run and its delivered job's row puts the output
const OTHER = 1040000000002;

async function withEngine(t: { skip(m: string): void }, fn: (h: Helper, client: Track) => Promise<void>): Promise<void> {
  const h = await engineHelper();
  if (h.missingDist()) { t.skip(`no engine dist: ${h.missingData() ?? 'build packages/industry-wasm'}`); return; }
  const { client } = await h.realClient();
  try { await fn(h, client as Track); } finally { client.dispose(); }
}

const params = (h: Helper, id: string): Params => structuredClone(oracle(h, id));
const job = (a: Answer, id: string): Job => { const j = a.jobs.find((x) => x.id === id); assert.ok(j, `no job ${id} in ${JSON.stringify(a.jobs)}`); return j; };

test('E2 (C2 engine half): a consumer of a delivered job\'s output at a facility that is not a stock place is not blocked input_short', { timeout: 900_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    // track-delivered-gap: 4312:1:1 (Oxygen Fuel Block, 19 runs) is delivered at FACILITY; 17769:11:1 takes 250 of its output.
    // The reactions run at FACILITY too, a build site nobody ticked: stock is read at OTHER only (it holds all of the oracle's stock,
    // so only 4312 is in question). As in the data test TestTrackDeliveredProducerUnreadPlace, the consumer sits at the unread place
    // where the delivered units are. 2.3.0: an event at a place outside stockPlaces counts after the read,
    // and with no read every event counts. On 2.2.0 the stockAsOf 'now' case is blocked input_short on 4312 (checked on the re-pin).
    for (const stockAsOf of [0, 'now'] as const) {
      const p = params(h, 'track-delivered-gap');
      p.input.reactions.placeId = FACILITY;
      p.input.stockPlaces = [OTHER];
      p.snapshots.stock = { [OTHER]: { ...p.snapshots.stock[OTHER], ...p.snapshots.stock[FACILITY] } };
      p.stockAsOf = stockAsOf === 'now' ? p.now : 0;
      const a = await client.track(p);
      assert.equal(job(a, '4312:1:1').state, 'delivered', 'the producer is delivered');
      const consumer = job(a, '17769:11:1');
      assert.equal(consumer.state, 'planned', `stockAsOf ${stockAsOf}: spec 10.1, a delivered output does not block its consumer: ${JSON.stringify(consumer)}`);
      assert.ok(!(consumer.short ?? []).some((q) => q.typeId === 4312), `stockAsOf ${stockAsOf}: the delivered 4312 is short: ${JSON.stringify(consumer)}`);
    }
  });
});

test('E4 (I9, T4): a started job keeps its inputs claimed while its start is after the stock read, so a lower project does not see them free', { timeout: 900_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    // track-start-gap: 4312:1:1 started at 1800000060000, the stock read is from 1800000000000 and still shows its inputs.
    const started = params(h, 'track-start-gap');
    assert.ok(started.jobs[0].startAt > started.stockAsOf, 'the case starts the job after the stock read');
    const unstarted = params(h, 'track-start-gap');
    delete unstarted.jobs;
    delete unstarted.facts;
    const held = (await client.track(unstarted)).claimsOpen.filter((c) => c.place === FACILITY);
    assert.ok(held.length > 0, 'before the start the project claims the job\'s inputs at the facility');

    const higher = await client.track(started);
    const stock = started.snapshots.stock[FACILITY] as Record<string, number>;
    for (const c of held) {
      const claimed = higher.claimsOpen.filter((x) => x.place === FACILITY && x.typeId === c.typeId).reduce((s, x) => s + x.quantity, 0);
      const freeBelow = Math.max(0, (stock[String(c.typeId)] ?? 0) - claimed);
      assert.equal(freeBelow, Math.max(0, (stock[String(c.typeId)] ?? 0) - c.quantity),
        `type ${c.typeId}: the stale stock still shows the started job's ${c.quantity} units; the lower project must not see them free`);
    }
  });
});

test('E7 (M6): a blocked job on the critical path is listed in finishUnknownBy, so the makespan is a lower bound', { timeout: 900_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    // track-reservation-input holds 0 of the 76 type 44 that 4312:1:1 needs (reserved elsewhere); with them it can start.
    // 2.3.0: a blocked job keeps its Seconds in the schedule, so makespan is unchanged; finishUnknownBy names it.
    const ready = params(h, 'track-reservation-input');
    ready.snapshots.stock[FACILITY]['44'] = 76;
    const open = await client.track(ready);
    const blocked = await client.track(params(h, 'track-reservation-input'));
    assert.equal(job(blocked, '4312:1:1').state, 'blocked');
    assert.notEqual(job(open, '4312:1:1').state, 'blocked');
    assert.ok(open.schedule.criticalPath.includes('4312:1:1'), 'the job is on the critical path when it can start');
    assert.deepEqual(open.schedule.finishUnknownBy, [], 'nothing is unknown when every job can run');
    assert.equal(shownMakespan(open)?.atLeast, false, 'an open schedule is exact');
    assert.equal(shownMakespan(blocked)?.atLeast, true, 'a blocked job makes makespan a lower bound');
    assert.ok(blocked.schedule.finishUnknownBy.includes('4312:1:1'),
      `the blocked job is not in finishUnknownBy (${JSON.stringify(blocked.schedule.finishUnknownBy)}): its finish date reads as known`);
  });
});

test('E7 (M6): a cancelled job restarts with full Seconds after now, so it can be critical, and is listed in finishUnknownBy', { timeout: 900_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    // track-cancelled-schedule: the linked ESI job of 4312:1:1 is cancelled. The same row still active is the comparison.
    // In this case the restarted chain ties the 4247 chain, so the makespan stays equal; the restart shows in the critical path.
    const cancelled = await client.track(params(h, 'track-cancelled-schedule'));
    const activeP = params(h, 'track-cancelled-schedule');
    activeP.jobs[0].status = 'active';
    const active = await client.track(activeP);
    const j = job(cancelled, '4312:1:1');
    assert.equal(j.state, 'cancelled');
    assert.equal(j.action, 'restart', 'any cancel but a node skip keeps restart');
    assert.equal(job(active, '4312:1:1').state, 'running');
    assert.ok(!active.schedule.criticalPath.includes('4312:1:1'), 'the running job has slack');
    assert.ok(cancelled.schedule.criticalPath.includes('4312:1:1'), 'the restart takes full Seconds and becomes critical');
    assert.equal(j.slack, 0);
    assert.ok(cancelled.schedule.makespan >= active.schedule.makespan, 'a restart never finishes earlier than the running job');
    assert.ok(cancelled.schedule.finishUnknownBy.includes('4312:1:1'));
    assert.deepEqual(active.schedule.finishUnknownBy, []);
  });
});

test('E7 (M6, amendment): a node-skipped job takes 0 s, is never critical, has action replan; its consumers are blocked producer_skipped', { timeout: 900_000 }, async (t) => {
  await withEngine(t, async (h, client) => {
    // track-node-skip: a node-level step_skipped on 4312:1.
    const a = await client.track(params(h, 'track-node-skip'));
    const j = job(a, '4312:1:1');
    assert.equal(j.state, 'cancelled', 'the state stays cancelled');
    assert.equal(j.action, 'replan', '2.2.0 said restart');
    assert.ok(!a.schedule.criticalPath.includes('4312:1:1'), 'a 0 s job is never on the critical path');
    assert.ok(a.schedule.finishUnknownBy.includes('4312:1:1'));
    for (const id of ['16663:11:1', '17769:11:1', '17960:11:1']) {
      const c = job(a, id);
      assert.deepEqual([c.state, c.reason, c.action], ['blocked', 'producer_skipped', 'replan'], id);
      assert.ok(a.schedule.finishUnknownBy.includes(id), id);
    }
    // The Build page draws a blocked row's control from its next entry's action (ui/build.ts blockedControls): it is the job's action.
    const blocked = a.next.filter((n) => n.kind === 'blocked');
    assert.ok(blocked.length >= 3);
    for (const n of blocked) assert.equal(n.action, job(a, n.jobIds![0]!).action, JSON.stringify(n));
    // The typed read (src/track/result.ts) takes the real answer: makespan is a lower bound, and a replanBase is there.
    assert.deepEqual(shownMakespan(a), { seconds: a.schedule.makespan, atLeast: true });
    assert.notEqual(readReplanBase(a), null);
  });
});
