// The plan scheduler: foreground plans first, background plans one at a time and only while the player is idle.
// A manual clock and jobs settled by hand, so every order here is exact.
import { test as nodeTest } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { AGAIN, planQueue } from '../src/ui/plan-queue.js';
import type { PlanQueue } from '../src/ui/plan-queue.js';

/** A job that never settles must fail its test, not hang the run. */
const test = (name: string, fn: (t: TestContext) => Promise<void>): void => { void nodeTest(name, { timeout: 5000 }, fn); };

/** Lets every promise reaction queued so far run. */
const flush = (): Promise<void> => new Promise((r) => { setImmediate(r); });

function rig(idleMs?: number, pick?: (keys: ReadonlyArray<string | undefined>) => number) {
  let now = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const q: PlanQueue = planQueue({
    setTimer: (fn, ms) => { timers.set(++id, { at: now + ms, fn }); return id; },
    clearTimer: (h) => { timers.delete(h as number); },
    ...(idleMs === undefined ? {} : { idleMs }), ...(pick === undefined ? {} : { pick }),
  });
  const tick = async (ms: number): Promise<void> => {
    now += ms;
    for (const [h, t] of [...timers]) if (t.at <= now && timers.delete(h)) t.fn();
    await flush();
  };
  /** The names of the jobs in the order they started. */
  const log: string[] = [];
  const job = (name: string) => {
    let ok!: (v: string) => void;
    let fail!: (e: Error) => void;
    const p = new Promise<string>((res, rej) => { ok = res; fail = rej; });
    return {
      run: (): Promise<string> => { log.push(name); return p; },
      end: async (): Promise<void> => { ok(name); await flush(); },
      fail: async (): Promise<void> => { fail(new Error(name)); await flush(); },
    };
  };
  return { q, tick, log, job, timers };
}

test('background jobs run one at a time, in the order they were queued', async () => {
  const { q, log, job } = rig();
  const [a, b, c] = [job('a'), job('b'), job('c')];
  const all = Promise.all([q.bg(0, a.run), q.bg(0, b.run), q.bg(0, c.run)]);
  await flush();
  assert.deepEqual(log, ['a']);
  await a.end();
  assert.deepEqual(log, ['a', 'b']);
  await b.end();
  await c.end();
  assert.deepEqual(await all, ['a', 'b', 'c']);
});

test('pick chooses the next background job each time one starts, by the keys in line', async () => {
  let first = 'c';
  const { q, log, job } = rig(undefined, (keys) => Math.max(0, keys.indexOf(first)));
  const [a, b, c, d] = [job('a'), job('b'), job('c'), job('d')];
  const all = Promise.all([q.bg(0, a.run, 'a'), q.bg(0, b.run, 'b'), q.bg(0, c.run, 'c'), q.bg(0, d.run, 'd')]);
  await flush();
  assert.deepEqual(log, ['a'], 'nothing else was in line');
  await a.end();
  assert.deepEqual(log, ['a', 'c']);
  first = 'd';
  await c.end();
  assert.deepEqual(log, ['a', 'c', 'd'], 'asked again, not once when queued');
  await d.end();
  await b.end();
  assert.deepEqual(await all, ['a', 'b', 'c', 'd']);
});

test('a foreground job starts at once behind a running background job, and no other background job starts before it settles and the idle time passes', async () => {
  const { q, tick, log, job } = rig();
  const [a, b, f] = [job('a'), job('b'), job('f')];
  void q.bg(0, a.run);
  void q.bg(0, b.run);
  const got = q.fg(f.run);
  assert.deepEqual(log, ['a', 'f']);
  await a.end();
  await tick(10_000);
  assert.deepEqual(log, ['a', 'f']);
  await f.end();
  assert.equal(await got, 'f');
  await tick(199);
  assert.deepEqual(log, ['a', 'f']);
  await tick(1);
  assert.deepEqual(log, ['a', 'f', 'b']);
});

test('idleMs sets the idle time', async () => {
  const { q, tick, log, job } = rig(50);
  const f = job('f');
  void q.fg(f.run);
  await f.end();
  void q.bg(0, job('a').run);
  await tick(49);
  assert.deepEqual(log, ['f']);
  await tick(1);
  assert.deepEqual(log, ['f', 'a']);
});

test('with two foreground jobs the idle time counts from the last one to settle', async () => {
  const { q, tick, log, job } = rig();
  const [f, g] = [job('f'), job('g')];
  void q.fg(f.run);
  void q.fg(g.run);
  void q.bg(0, job('a').run);
  await f.end();
  await tick(1000);
  assert.deepEqual(log, ['f', 'g']);
  await g.end();
  await tick(200);
  assert.deepEqual(log, ['f', 'g', 'a']);
});

test('a foreground job started inside the idle time restarts it', async () => {
  const { q, tick, log, job } = rig();
  const [f, g] = [job('f'), job('g')];
  void q.fg(f.run);
  void q.bg(0, job('a').run);
  await f.end();
  await tick(150);
  void q.fg(g.run);
  await g.end();
  await tick(199);
  assert.deepEqual(log, ['f', 'g']);
  await tick(1);
  assert.deepEqual(log, ['f', 'g', 'a']);
});

test('a foreground job started from inside another one does not deadlock', async () => {
  const { q, job } = rig();
  const f = job('f');
  const got = q.fg(() => q.fg(f.run));
  await f.end();
  assert.equal(await got, 'f');
  assert.equal(q.pending().fg, 0);
});

test('hold stops background starts until release and the idle time', async () => {
  const { q, tick, log, job } = rig();
  const a = job('a');
  void q.bg(0, a.run);
  void q.bg(0, job('b').run);
  q.hold();
  await a.end();
  await tick(10_000);
  assert.deepEqual(log, ['a']);
  q.release();
  await tick(199);
  assert.deepEqual(log, ['a']);
  await tick(1);
  assert.deepEqual(log, ['a', 'b']);
});

test('holds do not stack: one release ends them', async () => {
  const { q, tick, log, job } = rig();
  q.hold();
  q.hold();
  void q.bg(0, job('a').run);
  q.release();
  await tick(200);
  assert.deepEqual(log, ['a']);
});

test('release with nothing held neither delays nor arms anything', async () => {
  const { q, tick, log, job, timers } = rig();
  q.release();
  assert.equal(timers.size, 0);
  const f = job('f');
  void q.fg(f.run);
  void q.bg(0, job('a').run);
  await f.end();
  await tick(150);
  q.release();
  await tick(50);
  assert.deepEqual(log, ['f', 'a']);
});

test('release while a foreground job runs waits for that job', async () => {
  const { q, tick, log, job } = rig();
  const f = job('f');
  q.hold();
  void q.fg(f.run);
  void q.bg(0, job('a').run);
  q.release();
  await tick(10_000);
  assert.deepEqual(log, ['f']);
  await f.end();
  await tick(200);
  assert.deepEqual(log, ['f', 'a']);
});

test('a foreground job that starts and settles under a hold does not end it, also by a rejection: only release and the idle time do', async () => {
  for (const how of ['end', 'fail'] as const) {
    const { q, tick, log, job } = rig();
    const f = job('f');
    q.hold();
    void q.bg(0, job('a').run);
    q.fg(f.run).catch(() => {});
    await f[how]();
    await tick(10_000);
    assert.deepEqual(log, ['f'], how);
    q.release();
    await tick(199);
    assert.deepEqual(log, ['f'], how);
    await tick(1);
    assert.deepEqual(log, ['f', 'a'], how);
  }
});

test('bump drops the queued jobs of older generations: they answer null at once and never start', async () => {
  const { q, tick, log, job } = rig();
  const [a, n] = [job('a'), job('new')];
  void q.bg(0, a.run);
  const old = [q.bg(0, job('b').run), q.bg(0, job('c').run)];
  const gen = q.bump();
  assert.deepEqual(await Promise.all(old), [null, null]);
  const fresh = q.bg(gen, n.run);
  assert.equal(await q.bg(0, job('late').run), null);
  await a.end();
  await n.end();
  await tick(10_000);
  assert.deepEqual(log, ['a', 'new']);
  assert.equal(await fresh, 'new');
});

test('a background job that has started runs to its end and gives its value through hold, bump and dispose', async () => {
  for (const act of ['hold', 'bump', 'dispose'] as const) {
    const { q, job } = rig();
    const a = job('a');
    const got = q.bg(0, a.run);
    q[act]();
    await a.end();
    assert.equal(await got, 'a', act);
  }
});

test('a background job that answers AGAIN goes back to the front, uncounted, and starts again when the foreground lets it', async () => {
  const { q, tick, log, job } = rig();
  const f = job('f');
  let first!: () => void, runs = 0;
  const gate = new Promise<void>((res) => { first = res; });
  const got = q.bg(0, async () => { log.push('a'); if (runs++ === 0) { await gate; return AGAIN; } return 'date'; });
  void q.bg(0, job('b').run);
  void q.fg(f.run);
  first(); await flush();
  assert.deepEqual(q.pending(), { fg: 1, bg: 2, bgDone: 0, bgTotal: 2 });
  assert.deepEqual(log, ['a', 'f']);
  await f.end();
  await tick(200);
  assert.equal(await got, 'date');
  assert.deepEqual(log, ['a', 'f', 'a', 'b']);
  assert.deepEqual(q.pending(), { fg: 0, bg: 1, bgDone: 1, bgTotal: 2 });
});

test('a background job that answers AGAIN after a bump or a dispose answers null and does not start again', async () => {
  for (const act of ['bump', 'dispose'] as const) {
    const { q, tick } = rig();
    let first!: () => void, runs = 0;
    const gate = new Promise<void>((res) => { first = res; });
    const got = q.bg(0, async () => { runs++; await gate; return AGAIN; });
    q[act]();
    first();
    assert.equal(await got, null, act);
    await tick(10_000);
    assert.equal(runs, 1, act);
  }
});

test('a background job that rejects or throws reaches its caller and the next one starts', async () => {
  const { q, log, job } = rig();
  const [a, c] = [job('a'), job('c')];
  const first = assert.rejects(q.bg(0, a.run), /^Error: a$/);
  const second = assert.rejects(q.bg(0, () => { throw new Error('b'); }), /^Error: b$/);
  const third = q.bg(0, c.run);
  await a.fail();
  await Promise.all([first, second]);
  assert.deepEqual(log, ['a', 'c']);
  await c.end();
  assert.equal(await third, 'c');
  assert.deepEqual(q.pending(), { fg: 0, bg: 0, bgDone: 3, bgTotal: 3 });
});

test('a foreground job that throws reaches its caller and frees the background', async () => {
  const { q, tick, log, job } = rig();
  await assert.rejects(q.fg(() => { throw new Error('f'); }), /^Error: f$/);
  void q.bg(0, job('a').run);
  assert.deepEqual(log, []);
  await tick(200);
  assert.deepEqual(log, ['a']);
});

test('dispose answers every queued job null, clears the timer and starts no background job again', async () => {
  const { q, tick, log, job, timers } = rig();
  const f = job('f');
  void q.fg(f.run);
  const queued = [q.bg(0, job('a').run), q.bg(0, job('b').run)];
  await f.end();
  assert.equal(timers.size, 1);
  q.dispose();
  assert.deepEqual(await Promise.all(queued), [null, null]);
  assert.equal(timers.size, 0);
  assert.equal(await q.bg(q.bump(), job('c').run), null);
  q.hold();
  q.release();
  await tick(10_000);
  assert.deepEqual(log, ['f']);
  assert.equal(timers.size, 0);
});

test('a foreground job still settles after dispose, whether it started before or after', async () => {
  const { q, job, timers } = rig();
  const [f, g] = [job('f'), job('g')];
  const before = q.fg(f.run);
  q.dispose();
  const after = q.fg(g.run);
  await f.end();
  await g.end();
  assert.deepEqual(await Promise.all([before, after]), ['f', 'g']);
  assert.equal(timers.size, 0);
});

test('pending counts the work, and the progress of the current batch', async () => {
  const { q, job } = rig();
  const [a, b, c, d] = [job('a'), job('b'), job('c'), job('d')];
  assert.deepEqual(q.pending(), { fg: 0, bg: 0, bgDone: 0, bgTotal: 0 });
  void q.bg(0, a.run);
  void q.bg(0, b.run);
  assert.deepEqual(q.pending(), { fg: 0, bg: 2, bgDone: 0, bgTotal: 2 });
  await a.end();
  assert.deepEqual(q.pending(), { fg: 0, bg: 1, bgDone: 1, bgTotal: 2 });
  await b.end();
  assert.deepEqual(q.pending(), { fg: 0, bg: 0, bgDone: 2, bgTotal: 2 });
  // The queue was empty, so this is a new batch.
  void q.bg(0, c.run);
  void q.bg(0, job('dropped').run);
  assert.deepEqual(q.pending(), { fg: 0, bg: 2, bgDone: 0, bgTotal: 2 });
  // A job left over from the old generation still runs, but is not part of the new progress.
  const gen = q.bump();
  assert.deepEqual(q.pending(), { fg: 0, bg: 1, bgDone: 0, bgTotal: 0 });
  void q.bg(gen, d.run);
  assert.deepEqual(q.pending(), { fg: 0, bg: 2, bgDone: 0, bgTotal: 1 });
  await c.end();
  assert.deepEqual(q.pending(), { fg: 0, bg: 1, bgDone: 0, bgTotal: 1 });
  const f = job('f');
  void q.fg(f.run);
  assert.equal(q.pending().fg, 1);
  await f.end();
  await d.end();
  assert.deepEqual(q.pending(), { fg: 0, bg: 0, bgDone: 1, bgTotal: 1 });
  // Jobs queued while nothing may start are one batch too.
  q.hold();
  void q.bg(gen, job('x').run);
  void q.bg(gen, job('y').run);
  assert.deepEqual(q.pending(), { fg: 0, bg: 2, bgDone: 0, bgTotal: 2 });
});

test('on calls back after each change of pending, until it is removed or the queue is disposed', async () => {
  const { q, job } = rig();
  const seen: string[] = [];
  const off = q.on(() => { const p = q.pending(); seen.push(`${p.fg}/${p.bg}/${p.bgDone}/${p.bgTotal}`); });
  let other = 0;
  q.on(() => { other++; });
  const [a, f] = [job('a'), job('f')];
  void q.bg(0, a.run);
  void q.bg(0, job('b').run);
  void q.fg(f.run);
  await a.end();
  await f.end();
  q.bump();
  assert.deepEqual(seen, ['0/1/0/1', '0/2/0/2', '1/2/0/2', '1/1/1/2', '0/1/1/2', '0/0/0/0']);
  off();
  void q.fg(job('g').run);
  assert.equal(seen.length, 6);
  assert.equal(other, 7);
  q.dispose();
  q.bump();
  assert.equal(other, 7);
});

test('a listener that throws neither breaks a job nor stalls the queue', async (t) => {
  const err = t.mock.method(console, 'error', () => {});
  const { q, tick, log, job } = rig();
  q.on(() => { throw new Error('listener'); });
  const [f, a] = [job('f'), job('a')];
  const got = q.fg(f.run);
  const bg = q.bg(0, a.run);
  void q.bg(0, job('b').run);
  await f.end();
  assert.equal(await got, 'f');
  await tick(200);
  await a.end();
  assert.equal(await bg, 'a');
  assert.deepEqual(log, ['f', 'a', 'b']);
  assert.ok(err.mock.callCount() > 0);
});
