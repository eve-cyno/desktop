// Build or buy says that it is working. The busy slot in the view bar names the work, the table on screen carries aria-busy
// (the busy line at the top of the view follows it), and a finish cell whose date is on its way says so. Nothing stays busy after its work.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRig, byT, CARBIDE, cellsOf, depthCell, flush, PYER, world } from './fakes/views-rig.js';
import type { Rig, RigOpts } from './fakes/views-rig.js';
import { El } from './fakedom.js';

const T = { timeout: 30_000 };
const START = { dec: ['c'], split: { b: 10 }, slots: { '90000001': { manufacturing: 3, reactions: 2, science: 1 } }, many: 4 } satisfies RigOpts;
const PLAN = 'Updating the plan…', SETTING = 'Planning with the new setting…', PRICES = 'New prices are in. Updating the plan…', WAIT = 'Finish: working…';

/** `ok` plans as usual, `fail` refuses every plan, `hold` keeps each request until the test answers it. */
function engine() {
  const held: Array<{ ok: () => void; bad: () => void }> = [];
  const state = { mode: 'ok' as 'ok' | 'fail' | 'hold' };
  const gate = (_p: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> => {
    if (state.mode === 'ok') return run();
    if (state.mode === 'fail') return Promise.reject(new Error('engine'));
    return new Promise((res, rej) => { held.push({ ok: () => { void run().then(res, rej); }, bad: () => { rej(new Error('engine')); } }); });
  };
  /** Answers what is held and lets everything after it through. */
  const letGo = (how: 'ok' | 'bad' = 'ok', then: 'ok' | 'hold' = 'ok'): void => { state.mode = then; for (const h of held.splice(0)) h[how](); };
  return { held, state, gate, letGo };
}
const pause = async (ms: number): Promise<void> => { await new Promise((r) => setTimeout(r, ms)); await flush(); };
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await pause(5); };
/** Long enough for a shown text to have been held, and for the finish dates to be done. */
const rest = (): Promise<void> => pause(1100);

/** Every page is closed, also after a failed test: an open one keeps timers. */
const opened: Rig[] = [];
afterEach(() => { for (const r of opened.splice(0)) r.close(); });

async function page(o: RigOpts = {}): Promise<{ r: Rig; e: ReturnType<typeof engine> }> {
  const e = engine();
  const r = await buildRig({ ...START, gate: e.gate, deps: { debounceMs: 20 }, ...o });
  opened.push(r);
  r.body.className = 'in-wiz';
  byT(r.body, 'group-expand').find((x) => x.text === '▸' && x.parentNode!.textContent.includes('Capital components'))!.fire('click');
  await settle();
  return { r, e };
}
const item = (r: Rig, key: string): El => byT(r.body, 'decision-item').find((x) => x.getAttribute('data-key') === key)!;
/** Clicks the decisions. The finish dates have planned most single changes already, so the kept plans go first: the engine must be asked. */
const decide = (r: Rig, ...keys: string[]): void => { r.s.fulls.clear(); for (const k of keys) (item(r, k).querySelectorAll('[data-t="decision-toggle"]')[0]!.childNodes[1] as El).fire('click'); };
const basis = (r: Rig): void => { const x = byT(r.body, 'basis-pick').flatMap((h) => [h, ...h.querySelectorAll('[data-v]')]).find((b) => b.getAttribute('data-v') === 'buy')!; x.fire('click'); };
const chip = (r: Rig, id: string): void => { byT(r.body, 'view-chip').find((x) => x.getAttribute('data-id') === id)!.fire('click'); };
const says = (r: Rig): string => byT(r.body, 'busy-text')[0]!.textContent;
const notes = (r: Rig): string => byT(r.body, 'busy-note')[0]!.textContent;
const all = (x: El): El[] => [x, ...x.kids.filter((k): k is El => k instanceof El).flatMap(all)];
const tables = (r: Rig): El[] => all(r.body).filter((x) => x.className.split(' ').includes('in-lined'));
const lined = (r: Rig): string => tables(r).map((x) => x.getAttribute('aria-busy') ?? '-').join();
const waits = (r: Rig): number => byT(r.body, 'finish-effect').filter((x) => x.textContent === WAIT && x.getAttribute('data-s') === 'wait').length;
/** Nothing is shown as busy any more, and every waiting mark is gone. */
const quiet = (r: Rig, why: string): void => {
  assert.equal(says(r), '', `${why}: no text`); assert.equal(notes(r), '', `${why}: no note`); assert.equal(lined(r), '-', `${why}: no aria-busy`);
  assert.equal(byT(r.body, 'finish-effect').filter((x) => x.textContent === WAIT || x.getAttribute('data-s') !== null).length, 0, `${why}: no waiting cell`);
};

test('the slot is the last part of the view bar, with the board markup, in every view', T, async () => {
  const { r } = await page();
  await rest();
  for (const v of ['tree', 'raw', 'stage']) {
    chip(r, v);
    const kids = byT(r.body, 'view-bar')[0]!.kids as El[];
    const slot = kids[kids.length - 1]!;
    assert.equal(slot.tagName, 'SPAN'); assert.equal(slot.className, 'in-busy'); assert.equal(slot.getAttribute('data-t'), 'busy');
    const [t, n, ...more] = slot.kids as El[];
    assert.equal(more.length, 0);
    assert.deepEqual(['data-t', 'role', 'aria-live', 'aria-atomic'].map((a) => t!.getAttribute(a)), ['busy-text', 'status', 'polite', 'true']);
    assert.deepEqual(['data-t', 'role', 'aria-live'].map((a) => n!.getAttribute(a)), ['busy-note', null, null], 'the progress is not announced');
    assert.equal(tables(r).length, 1, `${v}: one table for the busy line`);
    await rest();
    quiet(r, v);
  }
  r.close();
});

test('a long plan shows after 400 ms, marks the table, and both end with its draw', T, async () => {
  const { r, e } = await page();
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1');
  await pause(200);
  assert.equal(says(r), '', 'not yet'); assert.equal(lined(r), '-');
  await pause(400);
  assert.equal(says(r), PLAN); assert.equal(lined(r), 'true');
  await pause(500);
  e.letGo(); await settle();
  assert.equal(says(r), ''); assert.equal(lined(r), '-');
  await rest(); quiet(r, 'after');
  r.close();
});

test('a short plan shows nothing', T, async () => {
  const { r } = await page();
  await rest();
  const seen = new Set<string>();
  decide(r, 'x1');
  for (let i = 0; i < 30; i++) { await pause(20); seen.add(says(r)); }
  assert.deepEqual([...seen], ['']);
  r.close();
});

test('the text and the mark survive a view switch and a second click', T, async () => {
  const { r, e } = await page();
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1'); await pause(600);
  const node = byT(r.body, 'busy-text')[0]!;
  chip(r, 'tree'); assert.equal(says(r), PLAN); assert.equal(lined(r), 'true', 'the tree');
  chip(r, 'raw'); assert.equal(lined(r), 'true', 'raw');
  chip(r, 'stage'); decide(r, 'x2');
  assert.ok(byT(r.body, 'busy-text')[0] === node, 'one live region for the whole step');
  assert.equal(says(r), PLAN);
  await pause(100);
  // The first plan is overtaken: its answer must not end the text of the second.
  e.held.shift()!.ok(); await settle();
  assert.equal(says(r), PLAN, 'the second plan still runs'); assert.equal(lined(r), 'true');
  e.letGo(); await rest(); quiet(r, 'after');
  r.close();
});

test('a failed plan ends the busy state; Retry starts it again', T, async () => {
  const { r, e } = await page();
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1', 'x2'); await pause(600);
  assert.equal(says(r), PLAN);
  e.letGo('bad'); await rest();
  assert.equal(byT(r.body, 'toast-error').length, 1);
  quiet(r, 'failed');
  e.state.mode = 'hold';
  byT(r.body, 'toast-retry')[0]!.fire('click'); await pause(600);
  assert.equal(says(r), PLAN); assert.equal(lined(r), 'true');
  e.letGo(); await rest(); quiet(r, 'retried');
  r.close();
});

test('a setting says it plans with the setting, the control stays marked too, and it ends on success and on failure', T, async () => {
  for (const how of ['ok', 'bad'] as const) {
    const { r, e } = await page();
    await rest();
    const marked = (): number => all(r.body).filter((x) => x.getAttribute('aria-busy') === 'true' && !x.className.includes('in-lined')).length;
    e.state.mode = 'hold';
    basis(r);
    assert.equal(marked(), 1, 'the settings are busy at once');
    await pause(600);
    assert.equal(says(r), SETTING); assert.equal(lined(r), 'true');
    e.letGo(how); await rest();
    assert.equal(marked(), 0); quiet(r, how);
    r.close();
  }
});

test('a decision made while a setting is planned: the setting is named first, and both end', T, async () => {
  const { r, e } = await page();
  await rest();
  e.state.mode = 'hold';
  basis(r); await pause(600);
  decide(r, 'x1'); await pause(100);
  assert.equal(says(r), SETTING);
  // Both plans may end in the same round, so only the order is fixed: the setting is never named again after the decision.
  const seen: string[] = [];
  for (let i = 0; i < 10 && e.held.length > 0 && says(r) !== ''; i++) { e.letGo('ok', 'hold'); await settle(); if (seen[seen.length - 1] !== says(r)) seen.push(says(r)); }
  assert.ok(['', SETTING, `${SETTING},${PLAN}`, PLAN].includes(seen.filter((x) => x !== '').join()), seen.join());
  e.letGo(); await rest(); quiet(r, 'after');
  r.close();
});

const PRICED = { extra: { [PYER]: null }, deps: { debounceMs: 20, repriceMs: 700 } } satisfies RigOpts;
const move = (r: Rig, sell: number): void => { r.cells.set(PYER, depthCell(PYER, sell, sell - 80)); r.pricesChanged(); };

test('new prices are named while they settle, through a second move, until their plan is drawn', T, async () => {
  const { r, e } = await page(PRICED);
  await rest();
  e.state.mode = 'hold';
  move(r, 800); await pause(500);
  assert.equal(says(r), PRICES); assert.equal(e.held.length, 0, 'the plan has not started');
  move(r, 820); await pause(500);
  assert.equal(says(r), PRICES); assert.equal(e.held.length, 0, 'the second move waits again');
  await pause(400);
  assert.ok(e.held.length > 0); assert.equal(says(r), PRICES); assert.equal(lined(r), 'true');
  e.letGo(); await rest(); quiet(r, 'after');
  r.close();
});

test('new prices whose plan fails, or that another plan has already taken in, end too', T, async () => {
  const a = await page(PRICED);
  await rest();
  a.e.state.mode = 'fail';
  move(a.r, 800); await pause(800); a.e.state.mode = 'ok'; await rest();
  assert.equal(byT(a.r.body, 'toast-error').length, 1); quiet(a.r, 'failed');
  a.r.close();
  const b = await page(PRICED);
  await rest();
  move(b.r, 800); decide(b.r, 'x1');
  await pause(2200);
  quiet(b.r, 'overtaken');
  b.r.close();
});

test('waiting finish cells say so, the note counts them, and neither is announced or marks the table', T, async () => {
  const { r, e } = await page();
  await rest();
  decide(r, 'x1');
  // The decision's own plan passes; the finish dates after it are held.
  for (let i = 0; i < 200 && waits(r) === 0; i++) await pause(2);
  e.state.mode = 'hold';
  await pause(700);
  assert.ok(waits(r) > 0, 'cells wait');
  assert.match(notes(r), /^Working out finish dates… \d+ of \d+$/);
  assert.equal(says(r), ''); assert.equal(lined(r), '-');
  e.letGo(); await rest(); await rest();
  quiet(r, 'dates in');
  assert.ok(byT(r.body, 'finish-effect').some((x) => /^Finish [+\u2212]/.test(x.textContent)), 'a date took a waiting cell');
  r.close();
});

test('a finish date that never answers is given up: its cell goes blank and the note ends', T, async () => {
  const { r, e } = await page({ deps: { debounceMs: 20, ganttTimeoutMs: 60 } });
  await rest();
  decide(r, 'x1');
  for (let i = 0; i < 200 && waits(r) === 0; i++) await pause(2);
  assert.ok(waits(r) > 0);
  e.state.mode = 'hold';
  await pause(2500);
  quiet(r, 'given up');
  r.close();
});

test('a failed plan asks for the dates again and leaves no cell waiting', T, async () => {
  const { r, e } = await page();
  decide(r, 'x1');
  for (let i = 0; i < 200 && waits(r) === 0; i++) await pause(2);
  e.state.mode = 'fail';
  decide(r, 'x2'); await rest(); await rest();
  quiet(r, 'failed');
  r.close();
});

test('leaving the step while it plans empties the slot, and no later answer fills it', T, async () => {
  const { r, e } = await page();
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1'); await pause(600);
  const slot = byT(r.body, 'busy')[0]!;
  assert.equal(slot.textContent, PLAN);
  r.close();
  assert.equal(slot.textContent, '');
  e.letGo(); await rest();
  assert.equal(slot.textContent, '');
});

test('Undo and Reset of a decision are plan updates', T, async () => {
  const { r, e } = await page();
  await rest();
  for (const t of ['change-undo', 'change-reset']) {
    decide(r, 'x1'); await rest();
    const b = byT(r.body, t).find((x) => x.getAttribute('disabled') === null);
    assert.ok(b !== undefined, t);
    e.state.mode = 'hold';
    // The plan of the earlier decisions is kept: drop it, so the engine is asked and the wait is a long one.
    r.s.fulls.clear();
    b.fire('click'); await pause(600);
    assert.equal(says(r), PLAN, t);
    e.letGo(); await rest(); quiet(r, t);
  }
  r.close();
});

test('an earlier plan that is drawn does not end the text of a decision still waiting for its own', T, async () => {
  const { r, e } = await page({ deps: { debounceMs: 300 } });
  await rest();
  e.state.mode = 'hold';
  // Longer than the wait and the hold time together, so only the work itself keeps the text.
  decide(r, 'x1'); await pause(1500);
  assert.ok(e.held.length > 0); assert.equal(says(r), PLAN);
  decide(r, 'x2'); e.letGo(); await pause(150);
  assert.equal(says(r), PLAN); assert.equal(lined(r), 'true');
  e.letGo(); await rest(); quiet(r, 'after');
  r.close();
});

test('a plan drawn while new prices settle leaves their text', T, async () => {
  const { r, e } = await page({ ...PRICED, deps: { debounceMs: 20, repriceMs: 2000 } });
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1'); await pause(200);
  move(r, 800); await pause(400);
  e.letGo(); await pause(1000);
  assert.equal(says(r), PRICES); assert.equal(lined(r), 'true');
  await pause(1500); await rest(); quiet(r, 'after');
  r.close();
});

test('new prices that are being read again when their turn comes end without a plan', T, async () => {
  const { r } = await page(PRICED);
  await rest();
  move(r, 800); await pause(500);
  assert.equal(says(r), PRICES);
  r.cells.delete(PYER);
  await pause(1300);
  quiet(r, 'not settled');
  r.close();
});

test('the wait before a decision is planned counts as work', T, async () => {
  const { r, e } = await page({ deps: { debounceMs: 900 } });
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1'); await pause(550);
  assert.equal(e.held.length, 0, 'the plan has not started');
  assert.equal(says(r), PLAN); assert.equal(lined(r), 'true');
  await pause(500); e.letGo(); await rest(); quiet(r, 'after');
  r.close();
});

test('a decision or a setting made while the finish dates load never says "0 of 0"', T, async () => {
  for (const act of ['decision', 'setting'] as const) {
    const { r, e } = await page();
    await rest();
    decide(r, 'x1');
    for (let i = 0; i < 200 && waits(r) === 0; i++) await pause(2);
    e.state.mode = 'hold';
    await pause(700);
    assert.match(notes(r), /^Working out finish dates… \d+ of [1-9]\d*$/, act);
    const seen = new Set<string>();
    if (act === 'decision') decide(r, 'x2'); else basis(r);
    for (let i = 0; i < 15; i++) { seen.add(notes(r)); await pause(20); }
    assert.ok(![...seen].some((x) => x.endsWith(' of 0')), `${act}: ${[...seen].join(' / ')}`);
    assert.ok([...seen].every((x) => x !== ''), `${act}: the note stays until the text takes its place`);
    e.letGo(); await rest(); await rest(); quiet(r, act);
    r.close();
  }
});

test('a Buy dropped for a lost price is a plan update: the text shows, and ends with the plan without it', T, async () => {
  const cells = cellsOf(world());
  const had = cells.get(CARBIDE)!;
  cells.set(CARBIDE, { ...had, depthReason: 'no_sell_orders', depth: { ...had.depth!, ladder: [] } });
  const e = engine();
  const r = await buildRig({
    ...START, dec: ['c', 'x1'], cells, deps: { debounceMs: 1200 },
    gate: (p, run) => e.gate(p, async () => {
      const out = (await run()) as { nodes: Array<{ key: string; buyCost: number | null }> };
      for (const n of out.nodes) if (n.key === 'c') n.buyCost = null;
      return out;
    }),
  });
  opened.push(r);
  assert.ok(!r.s.dec.has('c'), 'the Buy is dropped');
  e.state.mode = 'hold';
  // Inside the wait: the plan would start the same text itself, so only here is it the drop that shows it.
  await pause(700);
  assert.equal(e.held.length, 0, 'the plan without it has not started');
  assert.equal(says(r), PLAN); assert.equal(lined(r), 'true');
  await pause(900);
  assert.ok(e.held.length > 0, 'the plan without it is asked for'); assert.equal(says(r), PLAN);
  e.letGo(); await rest(); await rest(); quiet(r, 'after');
  r.close();
});

test('a setting that fails after it overtook a decision: the plan of the decision is drawn, and the error stays', T, async () => {
  const { r, e } = await page();
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1'); await pause(100);
  assert.equal(e.held.length, 1, 'the plan of the decision is on its way');
  basis(r); await pause(600);
  assert.equal(says(r), SETTING);
  const before = r.plans();
  // The dropped plan is answered, the plan of the setting fails, the one after it is held.
  e.state.mode = 'hold';
  for (let i = 0; i < 5 && byT(r.body, 'toast-error').length === 0; i++) { e.letGo(i === 0 ? 'ok' : 'bad', 'hold'); await settle(); }
  assert.equal(byT(r.body, 'toast-error').length, 1, 'the setting failed');
  assert.ok(e.held.length > 0, 'the plan of the decision is asked for again');
  assert.equal(says(r), PLAN, 'and is named'); assert.equal(lined(r), 'true');
  e.letGo(); await settle();
  assert.ok(r.plans() > before);
  assert.ok(byT(r.body, 'toast-error').length === 1 && byT(r.body, 'msg-error').length === 1, 'the error of the setting outlives the draw');
  const drawn = (): string => [...byT(r.body, 'totals'), item(r, 'x1'), ...tables(r)].map((x) => x.textContent).join('|');
  await rest(); await rest();
  quiet(r, 'after');
  const got = drawn();
  // The same decision without the failed setting is what the page must show.
  const want = await page();
  decide(want.r, 'x1'); await rest(); await rest();
  const w = [...byT(want.r.body, 'totals'), item(want.r, 'x1'), ...tables(want.r)].map((x) => x.textContent).join('|');
  assert.equal(got, w);
  r.close(); want.r.close();
});

test('a setting that fails with no other plan on its way makes no plan of its own', T, async () => {
  const { r, e } = await page();
  await rest(); await rest();
  e.state.mode = 'hold';
  basis(r); await pause(50);
  // The plan on screen is kept: drop it, so a needless plan would ask the engine and show its text.
  r.s.fulls.clear();
  e.letGo('bad', 'hold'); await settle();
  assert.equal(byT(r.body, 'toast-error').length, 1);
  await pause(600);
  assert.equal(says(r) === PLAN, false, 'no plan update after it');
  e.letGo(); await rest(); quiet(r, 'after');
  r.close();
});

test('a setting that fails while a decision still waits for its timer leaves the plan to that decision', T, async () => {
  const { r, e } = await page({ deps: { debounceMs: 900 } });
  await rest();
  e.state.mode = 'hold';
  decide(r, 'x1'); await pause(1000);
  assert.equal(e.held.length, 1, 'the first plan is on its way');
  decide(r, 'x2'); basis(r); await pause(50);
  for (let i = 0; i < 5 && byT(r.body, 'toast-error').length === 0; i++) { e.letGo(i === 0 ? 'ok' : 'bad', 'hold'); await pause(20); }
  assert.equal(byT(r.body, 'toast-error').length, 1, 'the setting failed');
  await pause(100);
  assert.equal(e.held.length, 0, 'no plan before the timer');
  await pause(900);
  assert.equal(e.held.length, 1, 'one plan after it'); assert.equal(says(r), PLAN);
  e.letGo(); await rest(); await rest(); quiet(r, 'after');
  r.close();
});

// A Reset that did not take: its Retry is the whole Reset, the longest job included.
const UPDATE_FAILED = 'The plan could not be updated.';
const oneDay = (r: Rig): void => { byT(r.body, 'maxjob-pick').find((x) => x.getAttribute('data-v') === '1')!.fire('click'); };
const press = async (r: Rig, t: string): Promise<void> => { byT(r.body, t)[0]!.fire('click'); await settle(); await rest(); };
/** Reset with an engine that fails: `after` 'ok' lets the re-plan that follows the Reset through, so the toast is the Reset's own. */
async function failedReset(r: Rig, e: ReturnType<typeof engine>, after: 'ok' | 'fail' = 'ok'): Promise<void> {
  r.s.fulls.clear();
  e.state.mode = 'hold';
  byT(r.body, 'change-reset')[0]!.fire('click');
  // The line is empty while the Reset is on its way: its changes back on it say that the Reset is over.
  for (let i = 0; i < 200 && byT(r.body, 'change-reset').length === 0; i++) { e.letGo('bad', 'hold'); await pause(2); }
  assert.equal(byT(r.body, 'toast-error').length, 1, 'the Reset failed');
  if (after === 'fail') { e.letGo('bad'); e.state.mode = 'fail'; } else e.letGo();
  await rest();
}
const allReset = (r: Rig): void => {
  assert.equal(r.s.assume.longestJobS, 2_592_000, 'the longest job is back to 30 days');
  assert.notEqual(r.s.basis?.side, 'buy', 'the side is back');
  assert.equal(byT(r.body, 'change-reset').length + byT(r.body, 'change-undo').length, 0, 'the change line is empty');
  assert.equal(byT(r.body, 'toast-error').length + byT(r.body, 'msg-error').length, 0, 'no error is left');
};

test('Retry after a failed Reset of the side and the longest job resets both, and records no change', T, async () => {
  for (const after of ['ok', 'fail'] as const) {
    const { r, e } = await page();
    await rest();
    basis(r); await rest(); oneDay(r); await rest();
    assert.equal(r.s.assume.longestJobS, 86_400);
    await failedReset(r, e, after);
    assert.equal(r.s.assume.longestJobS, 86_400, after);
    e.state.mode = 'ok';
    await press(r, 'toast-retry');
    allReset(r);
    r.close();
  }
});

test('a Reset of the longest job alone that fails is said, and its Retry puts it back', T, async () => {
  const { r, e } = await page();
  await rest();
  oneDay(r); await rest();
  await failedReset(r, e);
  assert.equal(byT(r.body, 'msg-error').length, 1, 'said in place');
  assert.equal(r.s.assume.longestJobS, 86_400);
  await press(r, 'toast-retry');
  allReset(r);
  r.close();
});

test('a price failure after a failed Reset keeps the title of the plan update, as Retry repeats the Reset', T, async () => {
  const { r, e } = await page(PRICED);
  await rest();
  basis(r); await rest();
  await failedReset(r, e);
  e.state.mode = 'fail';
  r.s.fulls.clear();
  move(r, 800); await pause(800); e.state.mode = 'ok'; await rest();
  const said = byT(r.body, 'toast-error')[0]!.textContent + byT(r.body, 'msg-error')[0]!.textContent;
  assert.ok(said.includes(UPDATE_FAILED), said);
  assert.ok(!said.includes('prices'), said);
  await press(r, 'toast-retry');
  assert.notEqual(r.s.basis?.side, 'buy');
  r.close();
});

test('Retry pressed while another Reset is on its way starts no second one: that Reset keeps its changes', T, async () => {
  const { r, e } = await page();
  await rest();
  basis(r); await rest();
  await failedReset(r, e);
  r.s.fulls.clear();
  e.state.mode = 'hold';
  byT(r.body, 'change-reset')[0]!.fire('click');
  byT(r.body, 'toast-retry')[0]?.fire('click');
  for (let i = 0; i < 20; i++) { e.letGo('bad', 'hold'); await pause(2); }
  e.letGo(); await rest();
  assert.equal(r.s.basis?.side, 'buy', 'the second Reset failed too');
  assert.ok(byT(r.body, 'change-reset').length === 1, 'and its change is still on the line');
  r.close();
});

test('a page closed while its Reset is on its way shows no error for it later', T, async () => {
  const { r, e } = await page();
  await rest();
  basis(r); await rest(); oneDay(r); await rest();
  r.s.fulls.clear();
  e.state.mode = 'hold';
  byT(r.body, 'change-reset')[0]!.fire('click'); await pause(20);
  // The longest job's reset has failed, the side's is on its way.
  e.letGo('bad', 'hold'); await pause(20);
  assert.ok(e.held.length > 0, 'the Reset still runs');
  r.close();
  byT(r.body, 'toast-error')[0]?.remove();
  for (let i = 0; i < 20; i++) { e.letGo('bad', 'hold'); await pause(2); }
  assert.equal(byT(r.body, 'toast-error').length, 0);
});
