// What Build or buy asks the engine for, and when. The engine answers one request at a time, so a finish-date plan sent early
// makes the player's next click wait. A serial fake engine (one request at work, the rest queued) under a manual clock shows the order.
//   L1  while a foreground plan is pending or the debounce is armed no background plan starts, and a foreground plan waits behind one at most.
//   L2  at most one engine request between two yields.
//   L3  after a new decision no queued background plan of an older generation starts.
// Every case starts from a plan off its defaults: a Buy and a split already set, custom slots, one group open and the others closed.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRig, byT, CARBIDE, cellsOf, depthCell, flush, PYER, world } from './fakes/views-rig.js';
import type { Rig, RigOpts } from './fakes/views-rig.js';
import type { El } from './fakedom.js';
import { BG_IDLE_MS } from '../src/ui/plan-queue.js';
import { yieldTask } from '../src/ui/yield.js';

const T = { timeout: 20_000 };
const T5 = { timeout: 5_000 };
const DEBOUNCE = 300;
const START = { dec: ['c'], split: { b: 10 }, slots: { '90000001': { manufacturing: 3, reactions: 2, science: 1 } }, many: 4 } satisfies RigOpts;
/** The items of the open group, and the keys each group's Buy sets. */
const ITEMS = ['b', 'x1', 'x2', 'x3', 'x4'];
const GROUPS = [ITEMS, ['c']];

const keyOf = (dec: Iterable<string>): string => [...new Set(dec)].sort().join(',');
const decOf = (p: Record<string, unknown>): string => keyOf(Object.entries((p.decisions ?? {}) as Record<string, { choice?: string }>).filter(([, d]) => d.choice === 'buy').map(([k]) => k));
/** The decision sets the finish dates of `dec` need: each item, and each group, all built and all bought. */
const finishSets = (dec: string[]): Set<string> => {
  const out = new Set<string>();
  for (const ks of [...ITEMS.map((k) => [k]), ...GROUPS]) { out.add(keyOf(dec.filter((k) => !ks.includes(k)))); out.add(keyOf([...dec, ...ks])); }
  return out;
};

/** One request at work at a time; `step` answers it and lets the page run on. `begun`: the decision set of each request, as the engine took it up. */
function serial() {
  const queue: Array<{ dec: string; run: () => Promise<unknown>; done: (v: unknown) => void; fail: (e: unknown) => void }> = [];
  const begun: string[] = [];
  let auto = true, hang: string | null = null;
  const begin = (): void => { if (queue.length > 0) begun.push(queue[0]!.dec); };
  return {
    begun, waiting: () => queue.map((x) => x.dec),
    manual: () => { auto = false; }, hangOn: (dec: string | null) => { hang = dec; },
    gate: (p: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> => {
      const dec = decOf(p);
      if (hang === dec) { begun.push(dec); return new Promise(() => undefined); }
      if (auto) { begun.push(dec); return run(); }
      return new Promise((done, fail) => { queue.push({ dec, run, done, fail }); if (queue.length === 1) begin(); });
    },
    async step(): Promise<boolean> {
      const x = queue.shift();
      if (x === undefined) return false;
      begin();
      await x.run().then(x.done, x.fail);
      await flush();
      return true;
    },
    async failOne(): Promise<void> { const x = queue.shift()!; begin(); x.fail(new Error('engine')); await flush(); },
  };
}
type Engine = ReturnType<typeof serial>;

const toggleOf = (r: Rig, key: string): El => {
  const row = byT(r.body, 'decision-item').find((x) => x.getAttribute('data-key') === key);
  if (row === undefined) throw new Error(`no row ${key}`);
  return row.querySelectorAll('[data-t="decision-toggle"]')[0]!;
};
const click = (r: Rig, key: string, buy = true): void => { (toggleOf(r, key).childNodes[buy ? 1 : 0] as El).fire('click'); };
const finishOf = (r: Rig, key: string): string => byT(r.body, 'decision-item').find((x) => x.getAttribute('data-key') === key)!.querySelectorAll('[data-t="finish-effect"]')[0]!.textContent;
/** The row of a group (its label holds `name`), and the finish date in it. */
const groupRow = (r: Rig, name: string): El => {
  const row = byT(r.body, 'decision-row').find((x) => byT(x, 'group-expand').length === 1 && x.textContent.includes(name));
  if (row === undefined) throw new Error(`no group ${name}`);
  return row;
};
const groupFinish = (r: Rig, name: string): string => byT(groupRow(r, name), 'finish-effect')[0]!.textContent;
const expand = (r: Rig, name: string): void => { byT(groupRow(r, name), 'group-expand')[0]!.fire('click'); };
const CAPITAL = 'Capital components', REACTIONS = 'Reactions';
const pressedBuy = (r: Rig, key: string): boolean => (toggleOf(r, key).childNodes[1] as El).getAttribute('aria-pressed') === 'true';
const tick = async (ms: number): Promise<void> => { mock.timers.tick(ms); await flush(); };
/** Answers and time until nothing is left to do. */
const quiet = async (e: Engine): Promise<void> => {
  for (let idle = 0, n = 0; idle < 3; n++) {
    if (n > 600) throw new Error('the page never came to rest');
    if (await e.step()) idle = 0; else { await tick(BG_IDLE_MS); idle++; }
  }
};

/** The page at rest with the capital components open; the engine then answers by hand. */
async function page(o: RigOpts = {}): Promise<{ r: Rig; e: Engine }> {
  mock.timers.enable({ apis: ['setTimeout'] });
  const e = serial();
  const r = await buildRig({ ...START, gate: e.gate, ...o, deps: { debounceMs: DEBOUNCE, ...o.deps } });
  const g = byT(r.body, 'group-expand').find((x) => x.text === '▸' && x.parentNode!.textContent.includes('Capital components'));
  if (g === undefined) throw new Error(`no group: ${byT(r.body, 'group-expand').map((x) => x.parentNode!.textContent).join(' / ')}`);
  g.fire('click');
  await flush();
  for (let i = 0; i < 80; i++) await tick(BG_IDLE_MS);
  e.manual();
  return { r, e };
}
const run = (name: string, f: () => Promise<void>, t = T): void => { test(name, t, async () => { try { await f(); } finally { mock.timers.reset(); } }); };

run('L1: no background plan starts under an armed debounce or a pending foreground plan, which waits behind one at most', async () => {
  const { r, e } = await page();
  click(r, 'x1'); await tick(DEBOUNCE);
  // The decision is drawn and the page is idle: one finish-date plan is at work, no other is sent.
  while (e.waiting().includes(keyOf(['c', 'x1']))) await e.step();
  await tick(BG_IDLE_MS);
  const running = e.waiting();
  assert.equal(running.length, 1, `one background request at a time: ${running.join(' | ')}`);
  let from = e.begun.length;
  click(r, 'x2');
  // The plan at work runs to its end under the debounce; nothing new starts, however long the idle time.
  for (let i = 0; i < 12; i++) await e.step();
  await tick(DEBOUNCE - 1);
  assert.deepEqual([...new Set(e.begun.slice(from))].filter((d) => d !== running[0]), [], 'nothing starts under the debounce');
  from = e.begun.length;
  await tick(1);
  const now = keyOf(['c', 'x1', 'x2']);
  assert.ok(e.waiting().includes(now), 'the foreground plan is asked at once');
  for (let i = 0; i < 40 && e.waiting().includes(now); i++) { mock.timers.tick(BG_IDLE_MS); await e.step(); }
  assert.deepEqual([...new Set(e.begun.slice(from, e.begun.lastIndexOf(now) + 1))].filter((d) => d !== now && d !== ''), [], 'nothing else is planned before the draw');
  r.close();
});

run('L1: a foreground plan asked while a background plan runs waits behind that one plan only', async () => {
  const { r, e } = await page();
  click(r, 'x1'); await tick(DEBOUNCE);
  while (e.waiting().includes(keyOf(['c', 'x1']))) await e.step();
  await tick(BG_IDLE_MS);
  const running = e.waiting()[0]!;
  const from = e.begun.length;
  click(r, 'x2'); await tick(DEBOUNCE);
  const now = keyOf(['c', 'x1', 'x2']);
  const drawnAt = (): boolean => !e.waiting().includes(now) && e.begun.includes(now, from);
  for (let i = 0; i < 40 && !drawnAt(); i++) await e.step();
  const others = new Set(e.begun.slice(from, e.begun.lastIndexOf(now) + 1).filter((d) => d !== now && d !== '' && d !== running));
  assert.deepEqual([...others], [], 'only the plan that was running is ahead');
  r.close();
});

/** The Capital components group is all Build (no split, which would put it on both sides) and open; no finish date is made yet. */
async function undated(o: RigOpts = {}): Promise<{ r: Rig; e: Engine }> {
  mock.timers.enable({ apis: ['setTimeout'] });
  const e = serial();
  const r = await buildRig({ ...START, split: {}, gate: e.gate, ...o, deps: { debounceMs: DEBOUNCE, ...o.deps } });
  byT(r.body, 'group-expand').find((x) => x.text === '▸' && x.parentNode!.textContent.includes('Capital components'))!.fire('click');
  await flush();
  e.manual();
  return { r, e };
}
const ALL = keyOf(['c', ...ITEMS]);
/** That page with the date of the Capital components at work, on the one plan it needs: the plan on screen is its other side. With `hang` that plan never answers. */
async function midDate(o: RigOpts = {}, hang = false): Promise<{ r: Rig; e: Engine; first: string }> {
  const { r, e } = await undated(o);
  if (hang) e.hangOn(ALL);
  await tick(BG_IDLE_MS);
  // The date of the group above it needs no new plan: both of its sides were planned with the page.
  if (!hang) assert.deepEqual(e.waiting(), [ALL], 'the date is at its plan');
  return { r, e, first: ALL };
}
/** That page with the date of the Reactions at work on the first of two plans: the plan on screen is no longer kept either. */
async function firstOfTwo(): Promise<{ r: Rig; e: Engine; second: string }> {
  const { r, e } = await undated();
  r.s.fulls.clear();
  e.begun.length = 0;
  await tick(BG_IDLE_MS);
  assert.deepEqual(e.waiting(), [''], 'the date is at its first plan');
  return { r, e, second: keyOf(['c']) };
}

run('L1: a date at work when a decision comes ends after the request it has out', async () => {
  const { r, e, second } = await firstOfTwo();
  // Build of the Reactions themselves: the two sets of their date stay the same, so only the new generation ends it.
  (byT(groupRow(r, REACTIONS), 'decision-toggle')[0]!.childNodes[0] as El).fire('click');
  while (await e.step());
  await tick(DEBOUNCE - 1);
  assert.ok(!e.begun.includes(second), 'its second plan is not asked for under the debounce');
  await tick(1);
  await quiet(e);
  assert.ok(e.begun.includes(second), 'its second plan comes after the decision');
  assert.equal(groupFinish(r, REACTIONS), 'Finish +1 d if built');
  r.close();
});

run('L1: Finish sooner goes ahead of the second plan of a date at work, and the date is asked again after it', async () => {
  const { r, e, second } = await firstOfTwo();
  const all = (x: El): El[] => [x, ...(x.childNodes ?? []).flatMap((y) => all(y as El))];
  all(r.body).find((x) => x.tagName?.toLowerCase() === 'button' && x.textContent === 'Finish sooner')!.fire('click');
  await flush();
  assert.equal(e.waiting().length, 2, `the plan of the press is out: ${e.waiting().join(' | ')}`);
  const pressed = e.waiting()[1]!;
  assert.notEqual(pressed, second);
  await e.step();
  assert.deepEqual(e.waiting(), [pressed], 'nothing is added behind it');
  await quiet(e);
  assert.ok(e.begun.includes(second), 'the date came back for its second plan');
  r.close();
});

run('L1: a group opened under the debounce asks for no date yet', async () => {
  const { r, e } = await page();
  click(r, 'x1'); click(r, 'x2');
  const from = e.begun.length;
  const shut = byT(r.body, 'group-expand').find((x) => x.text === '▸')!;
  shut.fire('click');
  await tick(DEBOUNCE - 1);
  assert.deepEqual(e.begun.slice(from), []);
  await tick(1);
  assert.deepEqual(e.waiting(), [keyOf(['c', 'x1', 'x2'])], 'the plan of the decision is first');
  // The same while that plan is at work, past the idle time.
  for (let i = 0; i < 2; i++) { byT(r.body, 'group-expand').at(-1)!.fire('click'); await tick(BG_IDLE_MS * 2); }
  assert.deepEqual(e.waiting(), [keyOf(['c', 'x1', 'x2'])], 'no date joins the plan of the decision');
  r.close();
});

run('L1: a Buy dropped for a lost price starts no date before the plan without it is drawn', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const e = serial();
  const cells = cellsOf(world());
  const had = cells.get(CARBIDE)!;
  cells.set(CARBIDE, { ...had, depthReason: 'no_sell_orders', depth: { ...had.depth!, ladder: [] } });
  const r = await buildRig({
    ...START, dec: ['c', 'x1'], cells, deps: { debounceMs: DEBOUNCE },
    gate: (p, go) => e.gate(p, async () => {
      const out = (await go()) as { nodes: Array<{ key: string; buyCost: number | null }> };
      for (const n of out.nodes) if (n.key === 'c') n.buyCost = null;
      return out;
    }),
  });
  assert.ok(!r.s.dec.has('c'), 'the Buy is dropped');
  e.manual();
  const from = e.begun.length;
  await tick(DEBOUNCE - 1);
  assert.deepEqual(e.begun.slice(from), []);
  await tick(1);
  assert.deepEqual(e.waiting(), [keyOf(['x1'])], 'the plan without it is first');
  r.close();
});

run('L2: the page yields between two engine requests and before it places the jobs', async () => {
  const log: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  const r = await buildRig({
    ...START, gate: (_p, go) => { log.push('plan'); return go(); },
    deps: { debounceMs: DEBOUNCE, breathe: async () => { log.push('yield'); await new Promise((res) => setImmediate(res)); } },
  });
  for (const x of byT(r.body, 'group-expand')) if (x.text === '▸') x.fire('click');
  for (let i = 0; i < 60; i++) await tick(BG_IDLE_MS);
  click(r, 'x1');
  for (let i = 0; i < 60; i++) await tick(BG_IDLE_MS);
  assert.ok(log.filter((x) => x === 'plan').length > 10, `${log.length} entries`);
  assert.equal(log.findIndex((x, i) => x === 'plan' && log[i - 1] === 'plan'), -1, 'no two requests in a row');
  assert.ok(log.join(' ').includes('plan yield yield'), 'after the answer and before the jobs are placed');
  r.close();
});

run('L2: a pass that cuts the long jobs waits for a turn of its own after the first answer', async () => {
  const log: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  const r = await buildRig({
    ...START,
    gate: async (p, go) => {
      log.push(p.splits === undefined ? 'plan' : 'cut');
      const out = (await go()) as { jobs: Array<Record<string, unknown>> };
      for (const j of out.jobs) j.runs = 10;
      return out;
    },
    deps: { debounceMs: DEBOUNCE, breathe: async () => { log.push('yield'); await new Promise((res) => setImmediate(res)); } },
  });
  r.s.assume = { ...r.s.assume, longestJobS: 86_400 };
  for (const x of byT(r.body, 'group-expand')) if (x.text === '▸') x.fire('click');
  click(r, 'x1');
  for (let i = 0; i < 20; i++) await tick(BG_IDLE_MS);
  const cuts = log.flatMap((x, i) => (x === 'cut' ? [i] : []));
  assert.ok(cuts.length > 0, log.join(' '));
  for (const i of cuts) assert.deepEqual(log.slice(i - 3, i), ['plan', 'yield', 'yield'], 'reading the answer and building the request are two tasks');
  r.close();
});

run('L3: after a new decision no background plan of the older one starts', async () => {
  const { r, e } = await page();
  click(r, 'x1'); await tick(DEBOUNCE);
  while (e.waiting().includes(keyOf(['c', 'x1']))) await e.step();
  await tick(BG_IDLE_MS);
  const running = e.waiting()[0];
  const from = e.begun.length;
  click(r, 'x2');
  await quiet(e);
  await tick(DEBOUNCE);
  await quiet(e);
  const after = [...new Set(e.begun.slice(from))].filter((d) => d !== running);
  const mine = new Set([keyOf(['c', 'x1', 'x2']), '', ...finishSets(['c', 'x1', 'x2'])]);
  assert.deepEqual(after.filter((d) => !mine.has(d)), [], 'every later plan belongs to the last decision');
  // And the dates of the last decision do arrive.
  for (const k of ['x1', 'x2', 'x3']) assert.notEqual(finishOf(r, k), '', `${k} has its finish text`);
  r.close();
});

run('three decisions in a row: the last is drawn, its finish dates arrive, and the first two are never planned for dates', async () => {
  const { r, e } = await page();
  for (const k of ['x1', 'x2', 'x3']) { click(r, k); await tick(100); }
  const from = e.begun.length;
  await tick(DEBOUNCE);
  await quiet(e);
  for (const k of ['x1', 'x2', 'x3']) assert.ok(pressedBuy(r, k));
  const mine = new Set([keyOf(['c', 'x1', 'x2', 'x3']), '', ...finishSets(['c', 'x1', 'x2', 'x3'])]);
  assert.deepEqual([...new Set(e.begun.slice(from))].filter((d) => !mine.has(d)), []);
  for (const k of ['x1', 'x4']) assert.notEqual(finishOf(r, k), '');
  r.close();
});

run('a finish date in the queue when a decision comes is asked again, never kept as "no answer"', async () => {
  const { r, e } = await page();
  click(r, 'x1'); await tick(DEBOUNCE);
  while (e.waiting().includes(keyOf(['c', 'x1']))) await e.step();
  await tick(BG_IDLE_MS);
  click(r, 'x1', false); await tick(DEBOUNCE);
  await quiet(e);
  click(r, 'x1'); await tick(DEBOUNCE);
  await quiet(e);
  for (const k of ['x1', 'x2', 'x3', 'x4']) assert.notEqual(finishOf(r, k), '', k);
  r.close();
});

run('a background plan that never answers is given up after the time limit and the dates after it still come', async () => {
  const { r, e } = await page({ deps: { ganttTimeoutMs: 5000 } });
  click(r, 'x1'); await tick(DEBOUNCE);
  // The Build plan of the second group hangs, a plan not made before: a group job, ahead of the item jobs.
  e.hangOn(keyOf(['x1']));
  await quiet(e);
  assert.equal(finishOf(r, 'x2'), 'Finish: working…', 'the queue waits for the hung plan');
  await tick(5000);
  await quiet(e);
  assert.notEqual(finishOf(r, 'x2'), '');
  assert.notEqual(finishOf(r, 'x3'), '');
  r.close();
});

run('a decision whose plan fails keeps the page usable: the next decision is drawn and gets its dates', async () => {
  const { r, e } = await page();
  // Two at once: the plan of one alone is known from its finish date.
  click(r, 'x1'); click(r, 'x2'); await tick(DEBOUNCE);
  assert.deepEqual(e.waiting(), [keyOf(['c', 'x1', 'x2'])], 'the plan of the decision is out');
  await e.failOne();
  await quiet(e);
  click(r, 'x4'); await tick(DEBOUNCE);
  await quiet(e);
  assert.ok(pressedBuy(r, 'x4'));
  assert.notEqual(finishOf(r, 'x4'), '');
  assert.notEqual(finishOf(r, 'x3'), '');
  r.close();
});

run('the finish dates come back by themselves after the plan of a decision failed', async () => {
  const { r, e, first } = await midDate();
  assert.equal(finishOf(r, 'x3'), 'Finish: working…', 'its date has not come yet');
  click(r, 'x2'); await tick(DEBOUNCE);
  assert.deepEqual(e.waiting(), [first, keyOf(['c', 'x2'])]);
  await e.step();
  await e.failOne();
  assert.match(r.body.textContent, /The plan could not be updated\./);
  await quiet(e);
  for (const k of ['x1', 'x2', 'x3']) assert.notEqual(finishOf(r, k), '', k);
  assert.notEqual(groupFinish(r, REACTIONS), '');
  r.close();
}, T5);

run('the finish dates come back by themselves after the re-plan of a price change failed', async () => {
  const { r, e, first } = await midDate({ extra: { [PYER]: null }, deps: { repriceMs: 100 } });
  assert.equal(finishOf(r, 'x3'), 'Finish: working…', 'its date has not come yet');
  r.cells.set(PYER, depthCell(PYER, 800, 720));
  r.pricesChanged();
  await tick(100);
  assert.deepEqual(e.waiting(), [first, keyOf(['c'])], 'the re-plan is out');
  await e.step();
  await e.failOne();
  assert.match(r.body.textContent, /The prices could not be updated\./);
  await quiet(e);
  for (const k of ['x1', 'x2', 'x3']) assert.notEqual(finishOf(r, k), '', k);
  assert.notEqual(groupFinish(r, CAPITAL), '');
  r.close();
}, T5);

run('a group date answered after a new decision is not taken for the date of that decision', async () => {
  // What the group shows when the page starts from the decision the click below ends at.
  const ref = await page({ dec: [], split: {} });
  await quiet(ref.e);
  const want = groupFinish(ref.r, CAPITAL);
  ref.r.close();
  mock.timers.reset();
  const { r, e, first } = await midDate();
  // The Reactions group back to Build: Carbide's job then counts in the date of the group above it. Its plan is not kept from the date before.
  r.s.fulls.clear();
  (byT(groupRow(r, REACTIONS), 'decision-toggle')[0]!.childNodes[0] as El).fire('click');
  await tick(DEBOUNCE);
  assert.deepEqual(e.waiting(), [first, ''], 'the old answer lands before the new plan');
  await e.step();
  await quiet(e);
  assert.notEqual(want, '');
  assert.equal(groupFinish(r, CAPITAL), want);
  r.close();
}, T5);

run('a finish date whose job threw is asked again at the next draw', async () => {
  const log = mock.method(console, 'error', () => undefined);
  try {
    const { r, e } = await page({ split: {} });
    // Not an item of the Capital components: that would leave them on both sides, without a date.
    (byT(groupRow(r, REACTIONS), 'decision-toggle')[0]!.childNodes[0] as El).fire('click'); await tick(DEBOUNCE);
    while (e.waiting().length > 0) await e.step();
    // The first date to start reads the rows once, and that read throws.
    let armed = true;
    for (const p of await Promise.all(r.s.fulls.values())) {
      for (const n of (p as { nodes: Array<{ buyCost: unknown }> }).nodes) {
        const v = n.buyCost;
        Object.defineProperty(n, 'buyCost', { configurable: true, enumerable: true, get: () => { if (armed) { armed = false; throw new Error('row'); } return v; } });
      }
    }
    await tick(BG_IDLE_MS);
    assert.equal(armed, false, 'a date job threw');
    await quiet(e);
    const names = [CAPITAL, REACTIONS];
    assert.equal(names.filter((g) => groupFinish(r, g) === '').length, 1, 'only the date that threw is missing');
    expand(r, REACTIONS);
    await quiet(e);
    for (const g of names) assert.notEqual(groupFinish(r, g), '', g);
    assert.equal(log.mock.callCount(), 1, 'the error is logged once');
    r.close();
  } finally { log.mock.restore(); }
}, T5);

run('a group date that timed out is not asked again before the next decision', async () => {
  const { r, e, first } = await midDate({ deps: { ganttTimeoutMs: 5000 } }, true);
  await quiet(e);
  assert.ok(e.begun.includes(first), 'its plan hangs');
  await tick(5000);
  await quiet(e);
  assert.equal(groupFinish(r, CAPITAL), '');
  // Another group is opened: its item date does not wait behind the hung plan a second time.
  expand(r, REACTIONS);
  await quiet(e);
  assert.notEqual(finishOf(r, 'c'), '');
  // A new decision asks for the group's date again.
  e.hangOn(null);
  click(r, 'c', false); await tick(DEBOUNCE);
  await quiet(e);
  assert.notEqual(groupFinish(r, CAPITAL), '');
  r.close();
}, T5);

run('a group date in line is dropped when an item press puts the group on both sides, and is asked for again when the group is on one side', async () => {
  const { r, e } = await firstOfTwo(); // the date of the group above it is at work, its own is in line
  assert.equal(groupFinish(r, CAPITAL), 'Finish: working…');
  click(r, 'x1');
  const hint = (): string => byT(groupRow(r, CAPITAL), 'build-hint')[0]!.textContent;
  assert.equal(hint(), 'Part bought, part built', 'at the press, before any plan');
  await tick(DEBOUNCE);
  await quiet(e);
  assert.equal(hint(), 'Part bought, part built');
  assert.ok(!e.begun.includes(ALL), 'nobody asks what buying the whole group does');
  for (const k of ITEMS) assert.notEqual(finishOf(r, k), '', `${k} keeps its own date`);
  click(r, 'x1', false); await tick(DEBOUNCE);
  await quiet(e);
  assert.ok(e.begun.includes(ALL));
  assert.match(hint(), /saves.*Finish/);
  r.close();
}, T5);

run('a closed page starts no background plan', async () => {
  const { r, e } = await page();
  click(r, 'x1'); await tick(DEBOUNCE);
  while (e.waiting().includes(keyOf(['c', 'x1']))) await e.step();
  r.close();
  const from = e.begun.length;
  await quiet(e);
  assert.deepEqual(e.begun.slice(from), []);
});

test('yieldTask ends in a new task, not in the one that asked, and uses the scheduler of the browser when there is one', T, async () => {
  let turned = false;
  setImmediate(() => { turned = true; });
  await yieldTask();
  for (let i = 0; i < 50 && !turned; i++) await yieldTask();
  assert.equal(turned, true, 'other tasks run between two yields');
  const g = globalThis as { scheduler?: unknown };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
  let asked = 0;
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: async () => { asked++; } } });
  try { await yieldTask(); } finally { if (had === undefined) delete g.scheduler; else Object.defineProperty(globalThis, 'scheduler', had); }
  assert.equal(asked, 1);
});
