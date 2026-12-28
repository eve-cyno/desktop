// A re-plan that fails in Build or buy also says so in an error toast. The toast is a sticky last child of the step (inside the
// scrolling .in), so a player far down the page sees it; the in-place error stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRig, byT, depthCell, flush, PYER } from './fakes/views-rig.js';
import type { Rig, RigOpts } from './fakes/views-rig.js';
import { doc, El } from './fakedom.js';
import { copyName } from '../src/ui/item.js';

const T = { timeout: 30_000 };
const START = { dec: ['c'], split: { b: 10 }, slots: { '90000001': { manufacturing: 3, reactions: 2, science: 1 } }, many: 4 } satisfies RigOpts;
const PLAN = 'The plan could not be updated.';
const PRICES = 'The prices could not be updated.';

/** `ok` plans as usual, `fail` refuses every plan, `hold` keeps each request until the test answers it. */
function engine() {
  const held: Array<{ ok: () => void; bad: () => void }> = [];
  const state = { mode: 'ok' as 'ok' | 'fail' | 'hold', asked: (): void => undefined, answer: (x: unknown): unknown => x };
  const gate = (_p: Record<string, unknown>, run: () => Promise<unknown>): Promise<unknown> => {
    state.asked();
    if (state.mode === 'ok') return run().then((x) => state.answer(x));
    if (state.mode === 'fail') return Promise.reject(new Error('engine'));
    return new Promise((res, rej) => { held.push({ ok: () => { void run().then(res, rej); }, bad: () => { rej(new Error('engine')); } }); });
  };
  return { gate, held, state };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 5)); await flush(); } };

async function page(o: RigOpts = {}): Promise<{ r: Rig; e: ReturnType<typeof engine> }> {
  const e = engine();
  const r = await buildRig({ ...START, gate: e.gate, deps: { debounceMs: 20 }, ...o });
  r.body.className = 'in-wiz'; // as the shell's step body, where the "Copied" toast goes
  byT(r.body, 'group-expand').find((x) => x.text === '▸' && x.parentNode!.textContent.includes('Capital components'))!.fire('click');
  await settle();
  return { r, e };
}

/** Buys the items in one go: the debounce makes one re-plan of them, of a set no finish date has planned (and kept) before. */
const decide = (r: Rig, ...keys: string[]): void => {
  for (const key of keys) {
    const row = byT(r.body, 'decision-item').find((x) => x.getAttribute('data-key') === key)!;
    (row.querySelectorAll('[data-t="decision-toggle"]')[0]!.childNodes[1] as El).fire('click');
  }
};
const toasts = (r: Rig): El[] => byT(r.body, 'toast-error');
const isLast = (r: Rig, x: El | undefined): boolean => x !== undefined && r.body.kids[r.body.kids.length - 1] === x;
const inPlaceTitles = (r: Rig): string[] => byT(r.body, 'msg-error').map((m) => (m.childNodes[0] as El | undefined)?.textContent ?? '');
const retryOf = (r: Rig): El => byT(r.body, 'toast-retry')[0]!;

test('a failed re-plan of a decision shows the error toast as the last child of the step, with the board markup', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  const t = toasts(r);
  assert.equal(t.length, 1, 'one toast');
  assert.ok(isLast(r, t[0]), 'the last child of .in-wiz, so it sticks to the bottom for a player far down');
  assert.ok(t[0]!.parent === r.body, 'inside the step, not the document body');
  assert.equal(t[0]!.className, 'in-toast');
  assert.equal(t[0]!.getAttribute('data-k'), 'error');
  assert.equal(t[0]!.getAttribute('role'), 'alert');
  const [ico, span, button, ...rest] = t[0]!.childNodes as El[];
  assert.equal(rest.length, 0);
  assert.equal(ico!.getAttribute('class'), 'in-ico');
  assert.equal(ico!.getAttribute('aria-hidden'), 'true');
  assert.equal((ico!.childNodes[0] as El).getAttribute('href'), '#in-i-alert');
  assert.equal(span!.tagName, 'SPAN');
  assert.equal(span!.textContent, PLAN);
  assert.equal(button!.tagName, 'BUTTON');
  assert.equal(button!.getAttribute('class'), 'in-btn');
  assert.equal(button!.getAttribute('data-t'), 'toast-retry');
  assert.equal(button!.type, 'button');
  assert.equal(button!.textContent, 'Retry');
  assert.ok(inPlaceTitles(r).includes(PLAN), `the in-place error stays, same title: ${inPlaceTitles(r).join(' / ')}`);
  r.close();
});

test('the error toast stays the last child across a view switch', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  e.state.mode = 'ok';
  byT(r.body, 'view-chip').find((x) => x.getAttribute('data-id') === 'raw')!.fire('click');
  await settle();
  assert.equal(toasts(r).length, 1);
  assert.ok(isLast(r, toasts(r)[0]));
  r.close();
});

test('Retry plans again and the toast goes', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  e.state.mode = 'ok';
  const before = r.plans();
  retryOf(r).fire('click');
  assert.equal(toasts(r).length, 0, 'gone on the press');
  await settle();
  assert.ok(r.plans() > before, 'a plan was made');
  assert.equal(toasts(r).length, 0);
  assert.equal(byT(r.body, 'msg-error').length, 0, 'the plan is drawn');
  r.close();
});

test('the next successful plan takes the toast away', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  assert.equal(toasts(r).length, 1);
  e.state.mode = 'ok';
  decide(r, 'x3');
  await settle();
  assert.equal(toasts(r).length, 0);
  r.close();
});

test('a failed price re-plan says the prices; Retry plans again', T, async () => {
  const { r, e } = await page({ extra: { [PYER]: null }, deps: { debounceMs: 20, repriceMs: 0 } });
  e.state.mode = 'fail';
  r.cells.set(PYER, depthCell(PYER, 800, 720));
  r.pricesChanged();
  await settle();
  assert.equal(toasts(r).length, 1);
  assert.equal(toasts(r)[0]!.childNodes[1]!.textContent, PRICES);
  assert.ok(inPlaceTitles(r).includes(PRICES), inPlaceTitles(r).join(' / '));
  retryOf(r).fire('click');
  await settle();
  assert.equal(toasts(r)[0]!.childNodes[1]!.textContent, PRICES, 'a Retry that fails again still says the prices');
  e.state.mode = 'ok';
  const before = r.plans();
  retryOf(r).fire('click');
  await settle();
  assert.ok(r.plans() > before);
  assert.equal(toasts(r).length, 0);
  r.close();
});

test('a failed change of an assumption shows the toast; Retry makes the change again', T, async () => {
  const { r, e } = await page();
  const side = (v: string): El => byT(r.body, 'basis-pick').find((x) => x.getAttribute('data-v') === v)!;
  e.state.mode = 'fail';
  side('buy').fire('click');
  await settle();
  assert.equal(side('buy').getAttribute('aria-pressed'), 'false', 'the change was put back');
  assert.equal(toasts(r).length, 1);
  assert.equal(toasts(r)[0]!.childNodes[1]!.textContent, PLAN);
  assert.ok(inPlaceTitles(r).includes(PLAN), inPlaceTitles(r).join(' / '));
  e.state.mode = 'ok';
  retryOf(r).fire('click');
  await settle();
  assert.equal(side('buy').getAttribute('aria-pressed'), 'true', 'the change is made');
  assert.equal(toasts(r).length, 0);
  r.close();
});

test('an overtaken re-plan that fails shows no toast', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'hold';
  decide(r, 'x1', 'x2');
  await settle();
  assert.equal(e.held.length, 1, 'the first re-plan is out');
  decide(r, 'x3');
  await settle();
  e.held[0]!.bad();
  await settle();
  assert.equal(toasts(r).length, 0);
  // The same setup, failing the request that was not overtaken: it does say so.
  assert.equal(e.held.length, 2, 'the second re-plan is out');
  e.held[1]!.bad();
  await settle();
  assert.equal(toasts(r).length, 1);
  r.close();
});

test('a closed view shows no toast', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'hold';
  decide(r, 'x1', 'x2');
  await settle();
  r.close();
  e.held[0]!.bad();
  await settle();
  assert.equal(toasts(r).length, 0);
  // The same setup left open does say so.
  const twin = await page();
  twin.e.state.mode = 'hold';
  decide(twin.r, 'x1', 'x2');
  await settle();
  twin.e.held[0]!.bad();
  await settle();
  assert.equal(toasts(twin.r).length, 1);
  twin.r.close();
});

test('one toast at a time: the error replaces "Copied", and no "Copied" covers the error', T, async () => {
  const { r, e } = await page();
  const copy = (): boolean => { const b = byT(r.body, 'copy-name')[0]!; return copyName('Tritanium', b as unknown as HTMLElement, () => true); };
  copy();
  assert.equal(byT(r.body, 'toast').length, 1, 'the success toast');
  assert.equal(byT(r.body, 'toast')[0]!.getAttribute('role'), 'status');
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  assert.equal(toasts(r).length, 1);
  assert.equal(byT(r.body, 'toast').length, 0, 'replaced');
  assert.equal(copy(), true, 'still copied');
  assert.equal(byT(r.body, 'toast').length, 0);
  assert.ok(isLast(r, toasts(r)[0]));
  r.close();
});

test('Retry of a failed Undo undoes: it does not leave the change or a new Undo behind', T, async () => {
  const { r, e } = await page({ extra: { [PYER]: null }, deps: { debounceMs: 20, repriceMs: 0 } });
  const side = (v: string): El => byT(r.body, 'basis-pick').find((x) => x.getAttribute('data-v') === v)!;
  side('buy').fire('click');
  await settle();
  // A price lands while the engine is down: the plans kept for the old prices are dropped, so the Undo has to ask the engine.
  e.state.mode = 'fail';
  r.cells.set(PYER, depthCell(PYER, 800, 720));
  r.pricesChanged();
  await settle();
  assert.equal(byT(r.body, 'change-undo').length, 1, 'the change can be undone');
  byT(r.body, 'change-undo')[0]!.fire('click');
  await settle();
  assert.equal(side('buy').getAttribute('aria-pressed'), 'true', 'the undo did not take');
  assert.equal(toasts(r)[0]!.childNodes[1]!.textContent, PLAN);
  e.state.mode = 'ok';
  retryOf(r).fire('click');
  await settle();
  assert.equal(side('sell').getAttribute('aria-pressed'), 'true', 'undone');
  assert.equal(byT(r.body, 'change-undo').length, 0, 'nothing left to undo');
  r.close();
});

const one = (r: Rig, t: string): El => byT(r.body, t)[0]!;
const click = async (x: El): Promise<void> => { x.fire('click'); await settle(); };
const sidePick = (r: Rig, v: string): El => byT(r.body, 'basis-pick').find((x) => x.getAttribute('data-v') === v)!;
const home = (r: Rig): unknown => r.s.basis?.home;
const BASIS = { v: 2, side: 'sell', hub: 'jita', from: { side: false, home: false, haul: false } } as const;
const HOME = { v: 1, kind: 'station', stationId: 60099999, systemId: 30000001, regionId: 10000001, name: 'Home' } as const;
const homeUse = async (r: Rig, on: boolean): Promise<void> => {
  const box = one(r, 'home-use') as El & { checked: boolean };
  box.checked = on; box.fire('change'); await settle();
};

test('Retry of a failed Home change keeps the Home it replaced for the toggle', T, async () => {
  const { r, e } = await page({ home: { market: HOME as never, ladder: {} } });
  await click(one(r, 'assume-open'));
  e.state.mode = 'fail';
  await homeUse(r, false);
  assert.equal(toasts(r).length, 1);
  assert.deepEqual(home(r), HOME, 'put back');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal(home(r) ?? null, null, 'the Home is off');
  await homeUse(r, true);
  assert.deepEqual(home(r), HOME, 'the toggle brings the Home back');
  r.close();
});

/** A Home structure picked by ID in Assumptions, the engine down for its re-plan. `answer` is what the access question says. */
async function pickStructureFailed(answer: (r: Rig, e: ReturnType<typeof engine>) => Promise<string>) {
  const asked: unknown[] = [];
  let e!: ReturnType<typeof engine>;
  const permissions = { get: async () => ({ granted: {}, declined: {} }), request: async (p: unknown) => { asked.push(p); return answer(rig, e); } };
  let rig!: Rig;
  const roster = { list: () => [{ id: 90000001, name: 'Pilot A' }], refresh: async () => undefined };
  const p = await page({ basis: BASIS as never, deps: { debounceMs: 20, repriceMs: 100_000, permissions: permissions as never, roster: roster as never } });
  e = p.e;
  const { r } = p;
  rig = r;
  await click(one(r, 'assume-open'));
  const field = one(r, 'home-structure') as El & { value: string };
  field.value = '1022734985679'; field.fire('change'); await settle();
  return { r, e, asked };
}

test('Retry of a failed structure pick goes on to ask for market access', T, async () => {
  const { r, e, asked } = await pickStructureFailed(async () => 'granted');
  e.state.mode = 'fail';
  await click(one(r, 'mm-use'));
  assert.equal(toasts(r).length, 1);
  assert.equal(asked.length, 0, 'not asked for a pick that did not take');
  assert.equal(home(r), undefined);
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal((home(r) as { structureId: number }).structureId, 1022734985679);
  assert.equal(asked.length, 1, 'asked');
  assert.equal(toasts(r).length, 0);
  r.close();
});

test('Retry of a failed re-plan of a declined pick takes the Home back and says why', T, async () => {
  // The plan of the Home from before is no longer kept when the answer comes, and the engine is down for it.
  const { r, e } = await pickStructureFailed(async (rig, eng) => { rig.s.fulls.clear(); eng.state.mode = 'fail'; return 'declined'; });
  await click(one(r, 'mm-use'));
  assert.equal(toasts(r).length, 1, 'the way back could not be planned');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal(home(r) ?? null, null, 'taken back');
  assert.match(r.body.textContent, /was not allowed/);
  r.close();
});

test('Retry while another change is on its way keeps the toast', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  e.state.mode = 'hold';
  await click(sidePick(r, 'buy'));
  assert.equal(e.held.length, 1, 'the side change is out');
  await click(retryOf(r));
  assert.equal(toasts(r).length, 1, 'nothing was retried, so the offer stays');
  r.close();
});

test('Retry of a failed Reset resets every row again', T, async () => {
  const { r, e } = await page({ basis: BASIS as never, extra: { [PYER]: null }, deps: { debounceMs: 20, repriceMs: 100_000 } });
  await click(one(r, 'assume-open'));
  await click(sidePick(r, 'buy'));
  const cell = byT(r.body, 'slots-set')[1] as El & { value: string };
  cell.value = '1'; cell.fire('input'); cell.fire('change'); await settle();
  e.state.mode = 'fail';
  r.cells.set(PYER, depthCell(PYER, 800, 720));
  r.pricesChanged();
  await settle();
  await click(one(r, 'change-reset'));
  assert.equal(toasts(r).length, 1);
  assert.equal(sidePick(r, 'buy').getAttribute('aria-pressed'), 'true', 'the side did not go back');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal(sidePick(r, 'sell').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(r.s.assume.slotLimits ?? null, null);
  assert.equal(toasts(r).length, 0);
  r.close();
});

test('the in-place error of a failed re-plan stays while the toast does, across a view switch and a price event', T, async () => {
  const { r, e } = await page({ deps: { debounceMs: 20, repriceMs: 100_000 } });
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  await click(byT(r.body, 'view-chip').find((x) => x.getAttribute('data-id') === 'raw')!);
  assert.ok(inPlaceTitles(r).includes(PLAN), `view switch: ${inPlaceTitles(r).join(' / ')}`);
  r.pricesChanged();
  await settle();
  assert.equal(toasts(r).length, 1);
  assert.ok(inPlaceTitles(r).includes(PLAN), `price event: ${inPlaceTitles(r).join(' / ')}`);
  r.close();
});

test('Retry from the keyboard leaves focus on the chosen view', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  e.state.mode = 'ok';
  retryOf(r).focus();
  await click(retryOf(r));
  const at = doc.activeElement;
  assert.equal(at?.getAttribute('data-t'), 'view-chip');
  assert.equal(at?.getAttribute('aria-pressed'), 'true');
  r.close();
});

test('a redraw keeps the toast in place: it is not appended again, so it is not announced again', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  decide(r, 'x1', 'x2');
  await settle();
  const t = toasts(r)[0]!;
  let moved = 0;
  const append = r.body.append.bind(r.body);
  const replace = r.body.replaceChildren.bind(r.body);
  r.body.append = ((...n: El[]) => { if (n.includes(t)) moved += 1; append(...n); }) as typeof r.body.append;
  r.body.replaceChildren = ((...n: El[]) => { if (t.parent === r.body) moved += 1; replace(...n); }) as typeof r.body.replaceChildren;
  await click(byT(r.body, 'view-chip').find((x) => x.getAttribute('data-id') === 'raw')!);
  assert.equal(moved, 0);
  assert.ok(isLast(r, t));
  assert.equal(byT(r.body, 'view-chip').length > 0, true, 'the view was drawn');
  r.close();
});

test('after a change that takes, a later failure retries itself, not the Reset that failed before', T, async () => {
  const { r, e } = await page({ basis: BASIS as never, extra: { [PYER]: null }, deps: { debounceMs: 20, repriceMs: 0 } });
  await click(one(r, 'assume-open'));
  await click(sidePick(r, 'buy'));
  const reprice = async (sell: number): Promise<void> => { r.cells.set(PYER, depthCell(PYER, sell, sell - 80)); r.pricesChanged(); await settle(); };
  // No plan of the default side is kept, so the Reset has to plan it, and cannot.
  r.s.fulls.clear();
  e.state.mode = 'fail';
  await click(one(r, 'change-reset'));
  assert.equal(toasts(r).length, 1, 'the Reset failed');
  e.state.mode = 'ok';
  const slots = (): El & { value: string } => byT(r.body, 'slots-set')[1] as El & { value: string };
  slots().value = '1'; slots().fire('input'); slots().fire('change'); await settle();
  assert.equal(toasts(r).length, 0);
  e.state.mode = 'fail';
  // The first depth of a type the plan priced without it: a price re-plan.
  await reprice(800);
  assert.equal(toasts(r).length, 1, 'the price re-plan failed');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal(sidePick(r, 'buy').getAttribute('aria-pressed'), 'true', 'the side the player keeps is not reset');
  assert.equal(slots().value, '1', 'nor the slots');
  r.close();
});

// Every step that failed is owed: Retry makes all of them again, in the order they were made, not only the one on screen.
const PRICED = { extra: { [PYER]: null }, deps: { debounceMs: 20, repriceMs: 0 } } satisfies RigOpts;
const newPrices = async (r: Rig, sell: number): Promise<void> => { r.cells.set(PYER, depthCell(PYER, sell, sell - 80)); r.pricesChanged(); await settle(); };
const pick = (r: Rig, t: string, v: string): El => byT(r.body, t).find((x) => x.getAttribute('data-v') === v)!;
const oneDay = (r: Rig): Promise<void> => click(pick(r, 'maxjob-pick', '1'));
const slotCell = (r: Rig, i: number): El & { value: string } => byT(r.body, 'slots-set')[i] as El & { value: string };
const setSlot = async (r: Rig, i: number, v: string): Promise<void> => { const x = slotCell(r, i); x.value = v; x.fire('input'); x.fire('change'); await settle(); };
const DAY = 86_400, MONTH = 2_592_000;
/** What each request to the engine planned: the side and the longest job in the draft when it was asked. */
const watch = (r: Rig, e: ReturnType<typeof engine>): string[] => { const seen: string[] = []; e.state.asked = () => { seen.push(`${r.s.basis?.side ?? 'sell'} ${r.s.assume.longestJobS / DAY}`); }; return seen; };
const clean = (r: Rig): void => { assert.equal(toasts(r).length, 0, 'no toast'); assert.deepEqual(inPlaceTitles(r), [], 'no error in place'); };

test('a setting and the re-plan it overtook both fail: Retry makes the setting too', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'hold';
  decide(r, 'x1', 'x2');
  await settle();
  await click(sidePick(r, 'buy'));
  // Every plan asked for fails: the one the side overtook, the side's, and the one then owed for the decision.
  for (let i = 0; i < e.held.length; i++) { e.held[i]!.bad(); await settle(); }
  assert.ok(e.held.length >= 3, `${e.held.length} plans`);
  assert.equal(toasts(r).length, 1, 'one failure at a time');
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await click(retryOf(r));
  assert.equal(sidePick(r, 'buy').getAttribute('aria-pressed'), 'true', 'the side is set');
  assert.ok(r.s.dec.has('x1') && r.s.dec.has('x2'));
  assert.equal(seen[0], 'buy 30', 'the side first; its plan is the re-plan too');
  clean(r);
  r.close();
});

test('two settings fail one after the other: Retry makes both, in order', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await oneDay(r);
  assert.equal(toasts(r).length, 1);
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await click(retryOf(r));
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['buy', DAY]);
  assert.deepEqual([...new Set(seen)].slice(0, 2), ['buy 30', 'buy 1']);
  clean(r);
  r.close();
});

test('a setting and then a prices refresh fail: Retry makes the setting on the new prices', T, async () => {
  const { r, e } = await page(PRICED);
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await newPrices(r, 800);
  assert.equal(toasts(r)[0]!.childNodes[1]!.textContent, PRICES, 'the last failure is the one said');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal(r.s.basis?.side, 'buy');
  clean(r);
  r.close();
});

test('a prices refresh and then a setting fail: Retry makes the re-plan, then the setting', T, async () => {
  const { r, e } = await page(PRICED);
  e.state.mode = 'fail';
  await newPrices(r, 800);
  await click(sidePick(r, 'buy'));
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await click(retryOf(r));
  assert.deepEqual([...new Set(seen)].slice(0, 2), ['sell 30', 'buy 30']);
  clean(r);
  r.close();
});

test('settings that share a store each come back: two rows of the basis, two slots', T, async () => {
  const { r, e } = await page({ home: { market: HOME as never, ladder: {} } });
  await click(one(r, 'assume-open'));
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await homeUse(r, false);
  const was = [0, 1].map((i) => slotCell(r, i).value);
  await setSlot(r, 0, '7'); await setSlot(r, 1, '8');
  assert.deepEqual([0, 1].map((i) => slotCell(r, i).value), was, 'put back');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal(r.s.basis?.side, 'buy');
  assert.equal(home(r) ?? null, null, 'the Home is off');
  assert.deepEqual([0, 1].map((i) => slotCell(r, i).value), ['7', '8']);
  clean(r);
  r.close();
});

test('a setting chosen again since is not set back to the choice that failed', T, async () => {
  const { r, e } = await page();
  await click(one(r, 'assume-open'));
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await setSlot(r, 0, '7');
  await setSlot(r, 1, '8');
  await oneDay(r);
  // The side in effect pressed: nothing to plan, but the player has chosen it. A slot set to another value takes.
  await click(sidePick(r, 'sell'));
  await setSlot(r, 0, '6');
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await click(retryOf(r));
  assert.ok(!seen.some((x) => x.startsWith('buy')), seen.join(', '));
  assert.notEqual(r.s.basis?.side, 'buy');
  assert.deepEqual([slotCell(r, 0).value, slotCell(r, 1).value, r.s.assume.longestJobS], ['6', '8', DAY]);
  clean(r);
  r.close();
});

test('the one failed setting chosen back by hand takes its error away', T, async () => {
  const { r, e } = await page();
  await click(one(r, 'assume-open'));
  e.state.mode = 'fail';
  const back: Array<[() => Promise<void>, () => Promise<void>]> = [
    [() => click(sidePick(r, 'buy')), () => click(sidePick(r, 'sell'))],
    [() => oneDay(r), () => click(byT(r.body, 'pace-pick').find((x) => x.getAttribute('aria-pressed') === 'true')!)],
    [() => setSlot(r, 0, '7'), () => setSlot(r, 0, slotCell(r, 0).value)],
  ];
  for (const [change, undo] of back) {
    await change();
    assert.equal(toasts(r).length, 1);
    await undo();
    clean(r);
  }
  r.close();
});

test('a Retry that fails again keeps all that is owed, and one press runs once', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await oneDay(r);
  await click(retryOf(r));
  assert.equal(toasts(r).length, 1);
  assert.deepEqual([r.s.basis?.side ?? 'sell', r.s.assume.longestJobS], ['sell', MONTH], 'nothing took');
  e.state.mode = 'hold';
  e.held.length = 0;
  const again = retryOf(r);
  await click(again);
  await click(again);
  assert.equal(e.held.length, 1, 'one step at a time');
  assert.equal(toasts(r).length, 0, 'no Retry to press while one runs');
  // The first fails, the second takes: only the first is owed after that.
  e.held[0]!.bad(); await settle();
  assert.equal(toasts(r).length, 0, 'the run is not over');
  assert.equal(e.held.length, 2, 'one run, so one request for the second step');
  e.state.mode = 'ok';
  e.held[1]!.ok(); await settle();
  assert.deepEqual([r.s.basis?.side ?? 'sell', r.s.assume.longestJobS], ['sell', DAY]);
  assert.equal(toasts(r).length, 1);
  await click(retryOf(r));
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['buy', DAY]);
  clean(r);
  r.close();
});

test('a prices re-plan Retry repeats is not doubled by a second press', T, async () => {
  const { r, e } = await page(PRICED);
  e.state.mode = 'fail';
  await newPrices(r, 800);
  e.state.mode = 'hold';
  const again = retryOf(r);
  await click(again); await click(again);
  assert.equal(e.held.length, 1);
  r.close();
});

test('a choice made while Retry runs is the last word on its setting', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await oneDay(r);
  await click(sidePick(r, 'buy'));
  e.state.mode = 'hold';
  await click(retryOf(r));
  const seen = watch(r, e);
  await click(sidePick(r, 'sell'));
  e.state.mode = 'ok';
  e.held[0]!.ok(); await settle();
  assert.equal(r.s.assume.longestJobS, DAY);
  assert.notEqual(r.s.basis?.side, 'buy');
  assert.ok(!seen.some((x) => x.startsWith('buy')), `the old choice is not made at all: ${seen.join(', ')}`);
  clean(r);
  r.close();
});

test('a choice of another setting made while Retry runs waits for all of it', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await oneDay(r);
  e.state.mode = 'hold';
  await click(retryOf(r));
  await click(pick(r, 'maxjob-pick', '1'));
  await click(sidePick(r, 'sell'));
  e.state.mode = 'ok';
  const seen = watch(r, e);
  e.held[0]!.ok(); await settle();
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['sell', DAY], seen.join(', '));
  clean(r);
  r.close();
});

test('a page closed while Retry runs makes no further step', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await oneDay(r);
  e.state.mode = 'hold';
  await click(retryOf(r));
  assert.equal(e.held.length, 1);
  r.close();
  e.held[0]!.bad(); await settle();
  assert.equal(e.held.length, 1);
  assert.equal(toasts(r).length, 0);
});

test('a setting a decision overtook fails, then the plan after it fails too: Retry makes both', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'hold';
  await click(sidePick(r, 'buy'));
  decide(r, 'x1', 'x2');
  await settle();
  for (let i = 0; i < e.held.length; i++) { e.held[i]!.bad(); await settle(); }
  assert.equal(toasts(r).length, 1);
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal(r.s.basis?.side, 'buy');
  assert.ok(r.s.dec.has('x1') && r.s.dec.has('x2'));
  clean(r);
  r.close();
});

test('a Reset and then a setting fail: Retry runs the Reset, then the setting; while the Reset fails, both stay owed', T, async () => {
  const { r, e } = await page({ basis: BASIS as never });
  await click(one(r, 'assume-open'));
  const slot = slotCell(r, 0).value;
  await setSlot(r, 0, '7');
  await click(sidePick(r, 'buy'));
  r.s.fulls.clear();
  e.state.mode = 'fail';
  await click(one(r, 'change-reset'));
  assert.equal(r.s.basis?.side, 'buy');
  await oneDay(r);
  await click(retryOf(r));
  assert.equal(toasts(r).length, 1);
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['buy', MONTH]);
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.deepEqual([r.s.basis?.side, slotCell(r, 0).value === '7', r.s.assume.longestJobS], ['sell', false, DAY], `the slot was ${slot}`);
  assert.equal(byT(r.body, 'change-undo').length, 1, 'the setting is the one change on the line');
  clean(r);
  r.close();
});

test('a Reset takes back every setting that failed before it', T, async () => {
  const { r, e } = await page();
  await oneDay(r);
  e.state.mode = 'fail';
  r.s.fulls.clear();
  await click(sidePick(r, 'buy'));
  e.state.mode = 'ok';
  await click(one(r, 'change-reset'));
  assert.equal(r.s.assume.longestJobS, MONTH);
  assert.notEqual(r.s.basis?.side, 'buy');
  clean(r);
  r.close();
});

const said = (r: Rig): string => toasts(r)[0]?.childNodes[1]?.textContent ?? '';
/** The engine refuses the plans of a draft `bad` names and makes the others. */
const refuse = (e: ReturnType<typeof engine>, bad: () => boolean): void => { e.state.asked = () => { e.state.mode = bad() ? 'fail' : 'ok'; }; };
const noAsk = (e: ReturnType<typeof engine>, mode: 'ok' | 'fail' | 'hold'): void => { e.state.asked = () => undefined; e.state.mode = mode; };

test('Retry keeps the order: a failure said again keeps its place, one made again since comes last', T, async () => {
  const { r, e } = await page(PRICED);
  e.state.mode = 'fail';
  await newPrices(r, 800);
  await click(sidePick(r, 'buy'));
  assert.equal(said(r), PLAN);
  await click(retryOf(r));
  assert.equal(said(r), PLAN, 'the setting is still the last');
  await newPrices(r, 900);
  assert.equal(said(r), PRICES, 'new prices failed after it');
  await click(retryOf(r));
  assert.equal(said(r), PRICES, 'and still did after the setting');
  await oneDay(r);
  await click(sidePick(r, 'buy'));
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await click(retryOf(r));
  assert.deepEqual([...new Set(seen)].slice(0, 3), ['sell 30', 'sell 1', 'buy 1'], 'the side was pressed last');
  clean(r);
  r.close();
});

test('taking an earlier failure off does not say the last one again', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await oneDay(r);
  const t = toasts(r)[0];
  await click(sidePick(r, 'sell'));
  assert.ok(toasts(r)[0] === t, 'the same toast');
  r.close();
});

test('a structure pick and then a setting fail: Retry waits for the pick, then makes the setting', T, async () => {
  const { r, e } = await pickStructureFailed(async () => 'granted');
  e.state.mode = 'fail';
  await click(one(r, 'mm-use'));
  await oneDay(r);
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.equal((home(r) as { structureId: number }).structureId, 1022734985679);
  assert.equal(r.s.assume.longestJobS, DAY);
  clean(r);
  r.close();
});

test('a Reset takes a failure before it for good: Retry of the Reset does not make that setting', T, async () => {
  const { r, e } = await page();
  await oneDay(r);
  e.state.mode = 'fail';
  r.s.fulls.clear();
  await click(sidePick(r, 'buy'));
  await click(one(r, 'change-reset'));
  assert.equal(toasts(r).length, 1);
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await click(retryOf(r));
  assert.ok(!seen.some((x) => x.startsWith('buy')), seen.join(', '));
  assert.equal(r.s.assume.longestJobS, MONTH);
  clean(r);
  r.close();
});

/** The side moved to buy and the job limit to a day, then a Reset that failed. */
async function resetFailed(o: RigOpts = {}) {
  const p = await page({ basis: BASIS as never, ...o });
  await click(sidePick(p.r, 'buy'));
  await oneDay(p.r);
  p.r.s.fulls.clear();
  p.e.state.mode = 'fail';
  await click(one(p.r, 'change-reset'));
  assert.equal(toasts(p.r).length, 1);
  assert.deepEqual([p.r.s.basis?.side, p.r.s.assume.longestJobS], ['buy', DAY]);
  return p;
}
const week = (r: Rig): El => pick(r, 'maxjob-pick', '7');

test('a setting that failed after a Reset, of a row the Reset puts back: Retry makes it after the Reset', T, async () => {
  const { r, e } = await resetFailed();
  await click(week(r));
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['sell', 7 * DAY]);
  clean(r);
  r.close();
});

test('while the Reset fails again, a setting after it is not made', T, async () => {
  const { r, e } = await resetFailed();
  await click(week(r));
  refuse(e, () => r.s.assume.longestJobS !== 7 * DAY);
  const seen: number[] = [];
  const was = e.state.asked;
  e.state.asked = () => { seen.push(r.s.assume.longestJobS / DAY); was(); };
  await click(retryOf(r));
  assert.ok(!seen.includes(7), seen.join(', '));
  assert.equal(toasts(r).length, 1);
  noAsk(e, 'ok');
  await click(retryOf(r));
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['sell', 7 * DAY]);
  r.close();
});

test('a decision after a failed Reset takes the Reset off: Retry of its failed plan does not reset', T, async () => {
  const { r, e } = await resetFailed();
  decide(r, 'x1', 'x2');
  await settle();
  assert.equal(toasts(r).length, 1);
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.ok(r.s.dec.has('x1') && r.s.dec.has('x2'));
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['buy', DAY]);
  clean(r);
  r.close();
});

test('a decision made while Retry resets does not end the Reset early: the setting after it still comes last', T, async () => {
  const { r, e } = await resetFailed();
  await click(week(r));
  e.state.mode = 'hold';
  e.held.length = 0;
  await click(retryOf(r));
  decide(r, 'x1');
  await settle();
  noAsk(e, 'ok');
  for (let i = 0; i < e.held.length; i++) { e.held[i]!.ok(); await settle(); }
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['sell', 7 * DAY]);
  assert.ok(r.s.dec.has('x1'));
  clean(r);
  r.close();
});

test('a setting chosen while Retry runs comes after every step owed', T, async () => {
  const { r, e } = await page();
  await click(one(r, 'assume-open'));
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  await setSlot(r, 0, '7');
  e.state.mode = 'hold';
  await click(retryOf(r));
  await oneDay(r);
  const seen: string[] = [];
  noAsk(e, 'ok');
  e.state.asked = () => { seen.push(`${r.s.assume.longestJobS / DAY} ${r.s.assume.slotLimits?.['90000001']?.manufacturing === 7 || r.s.assume.slotLimits?.['90000001']?.reactions === 7 || r.s.assume.slotLimits?.['90000001']?.science === 7}`); };
  e.held[0]!.ok(); await settle();
  assert.equal(slotCell(r, 0).value, '7');
  assert.equal(r.s.assume.longestJobS, DAY);
  assert.ok(!seen.includes('1 false'), seen.join(', '));
  clean(r);
  r.close();
});

test('a setting queued behind one that fails takes, and the one that failed is still owed', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'hold';
  await click(sidePick(r, 'buy'));
  await oneDay(r);
  e.state.mode = 'ok';
  e.held[0]!.bad(); await settle();
  assert.deepEqual([r.s.basis?.side ?? 'sell', r.s.assume.longestJobS], ['sell', DAY]);
  assert.equal(toasts(r).length, 1, 'the side is owed');
  await click(retryOf(r));
  assert.deepEqual([r.s.basis?.side, r.s.assume.longestJobS], ['buy', DAY]);
  clean(r);
  r.close();
});

for (const waits of [true, false]) {
  test(`a setting fails over a decision ${waits ? 'that waits for its timer' : 'whose plan is on its way'}: the decision's plan leaves it owed`, T, async () => {
    const { r, e } = await page({ deps: { debounceMs: waits ? 60 : 20 } });
    if (!waits) e.state.mode = 'hold';
    decide(r, 'x1', 'x2');
    if (!waits) { await settle(); assert.ok(e.held.length > 0); }
    refuse(e, () => r.s.basis?.side === 'buy');
    await click(sidePick(r, 'buy'));
    for (const h of e.held) h.ok();
    await settle();
    assert.ok(r.s.dec.has('x1') && r.s.dec.has('x2'));
    assert.equal(toasts(r).length, 1, 'the side is owed');
    noAsk(e, 'ok');
    await click(retryOf(r));
    assert.equal(r.s.basis?.side, 'buy');
    clean(r);
    r.close();
  });
}

test('hauling and a side fail: Retry makes both; hauling typed back, or the Home toggled back, is not owed', T, async () => {
  const { r, e } = await page({ home: { market: HOME as never, ladder: {} } });
  await click(one(r, 'assume-open'));
  const haul = async (...v: string[]): Promise<void> => {
    const f = byT(r.body, 'haul-set') as Array<El & { value: string }>;
    v.forEach((x, i) => { f[i]!.value = x; f[i]!.fire('input'); });
    f[3]!.fire('change'); await settle();
  };
  e.state.mode = 'fail';
  await haul('1000', '2', '300', '60');
  await haul('', '', '', '');
  clean(r);
  await homeUse(r, false);
  assert.equal(toasts(r).length, 1);
  await homeUse(r, true);
  clean(r);
  await haul('1000', '2', '300', '60');
  await click(sidePick(r, 'buy'));
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.ok(r.s.basis?.haul, 'hauling');
  assert.equal(r.s.basis?.side, 'buy', 'the side is not taken back by the older basis');
  clean(r);
  // The other order.
  e.state.mode = 'fail';
  r.s.fulls.clear();
  await click(sidePick(r, 'sell'));
  await haul('', '', '', '');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.deepEqual([r.s.basis?.side, r.s.basis?.haul], ['sell', undefined]);
  clean(r);
  r.close();
});

test('a slot count and then the Undo of another fail: Retry of the Undo puts back its own count only', T, async () => {
  const { r, e } = await page();
  await click(one(r, 'assume-open'));
  const was = slotCell(r, 0).value;
  await setSlot(r, 0, '7');
  r.s.fulls.clear();
  e.state.mode = 'fail';
  await setSlot(r, 1, '8');
  await click(one(r, 'change-undo'));
  assert.equal(slotCell(r, 0).value, '7', 'the Undo failed');
  e.state.mode = 'ok';
  await click(retryOf(r));
  assert.deepEqual([slotCell(r, 0).value, slotCell(r, 1).value], [was, '8']);
  clean(r);
  r.close();
});

test('a Home that failed to go on, then left off, is not owed: by its box, or by its field emptied', T, async () => {
  const { r, e } = await page({ home: { market: HOME as never, ladder: {} } });
  await click(one(r, 'assume-open'));
  await homeUse(r, false);
  r.s.fulls.clear();
  e.state.mode = 'fail';
  const field = async (): Promise<void> => { const x = one(r, 'home-structure') as El & { value: string }; x.value = ''; x.fire('change'); await settle(); };
  for (const off of [() => homeUse(r, false), field]) {
    await homeUse(r, true);
    assert.equal(toasts(r).length, 1);
    await off();
    clean(r);
    assert.equal(home(r) ?? null, null);
  }
  r.close();
});

/** What the step shows: the side pressed and the longest job in effect. */
const shows = (r: Rig): string => `${['sell', 'buy'].filter((v) => sidePick(r, v).getAttribute('aria-pressed') === 'true').join('+')} ${r.s.assume.longestJobS / DAY}`;
/** One failure is said, in the toast and in place; the step shows `state`, and the last plan was made of it. */
const owes = (r: Rig, seen: string[], state: string): void => {
  assert.equal(toasts(r).length, 1, 'the failure is still said');
  assert.equal(said(r), PLAN);
  assert.deepEqual(inPlaceTitles(r), [PLAN], 'and in place');
  assert.equal(shows(r), state, 'the old value is on screen');
  assert.equal(seen.at(-1), state, 'and in the plan drawn');
};
/** Retry leaves nothing owed; the step shows `state`, and the last plan was made of it. */
const retried = async (r: Rig, seen: string[], state: string): Promise<void> => {
  await click(retryOf(r));
  assert.equal(shows(r), state, 'on screen after Retry');
  assert.equal(seen.at(-1), state, 'in the plan after Retry');
  clean(r);
};

test('a setting that failed is owed after new prices are drawn, and a Buy after them', T, async () => {
  const { r, e } = await page(PRICED);
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await newPrices(r, 800);
  owes(r, seen, 'sell 30');
  const n = seen.length;
  decide(r, 'x1', 'x2');
  await settle();
  assert.ok(seen.length > n, 'the Buy was planned');
  owes(r, seen, 'sell 30');
  await retried(r, seen, 'buy 30');
  assert.ok(r.s.dec.has('x1') && r.s.dec.has('x2'), 'the Buy stays');
  r.close();
});

test('a setting that failed is owed after another setting takes', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await click(sidePick(r, 'buy'));
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await oneDay(r);
  owes(r, seen, 'sell 1');
  await retried(r, seen, 'buy 1');
  r.close();
});

test('a slot count that failed is owed after the side changes', T, async () => {
  const { r, e } = await page();
  await click(one(r, 'assume-open'));
  const was = slotCell(r, 0).value;
  assert.notEqual(was, '7');
  e.state.mode = 'fail';
  await setSlot(r, 0, '7');
  e.state.mode = 'ok';
  const seen = watch(r, e);
  const sent: boolean[] = [];
  const look = e.state.asked;
  e.state.asked = () => { look(); sent.push(Object.values(r.s.assume.slotLimits?.['90000001'] ?? {}).includes(7)); };
  await click(sidePick(r, 'buy'));
  owes(r, seen, 'buy 30');
  assert.equal(slotCell(r, 0).value, was, 'the old count is on screen');
  assert.equal(sent.at(-1), false, 'and in the plan drawn');
  await retried(r, seen, 'buy 30');
  assert.equal(slotCell(r, 0).value, '7');
  assert.equal(sent.at(-1), true);
  r.close();
});

test('a Reset that failed is owed after new prices are drawn', T, async () => {
  const { r, e } = await resetFailed(PRICED);
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await newPrices(r, 800);
  owes(r, seen, 'buy 1');
  await retried(r, seen, 'sell 30');
  assert.equal(byT(r.body, 'change-reset').length, 0, 'no change left to reset');
  r.close();
});

for (const last of ['the failure', 'the plan'] as const) {
  test(`a setting overtaken by new prices fails, ${last} comes last: it is said and owed`, T, async () => {
    const { r, e } = await page(PRICED);
    e.state.mode = 'hold';
    await click(sidePick(r, 'buy'));
    assert.ok(e.held.length > 0);
    const side = e.held.splice(0);
    await newPrices(r, 800);
    const prices = e.held.splice(0);
    assert.ok(prices.length > 0, 'the new prices are planned meanwhile');
    noAsk(e, 'ok');
    const seen = watch(r, e);
    const bad = async (): Promise<void> => { for (const h of side) h.bad(); await settle(); };
    const ok = async (): Promise<void> => { for (const h of prices) h.ok(); await settle(); };
    if (last === 'the failure') { await ok(); await bad(); } else { await bad(); await ok(); }
    owes(r, seen, 'sell 30');
    await retried(r, seen, 'buy 30');
    r.close();
  });
}

test('a setting overtaken by new prices fails and so does every plan after it: it is said at once, the old value is on screen', T, async () => {
  const { r, e } = await page(PRICED);
  e.state.mode = 'hold';
  await click(sidePick(r, 'buy'));
  const side = e.held.splice(0);
  await newPrices(r, 800);
  for (const h of side) h.bad();
  await settle();
  assert.equal(toasts(r).length, 1, 'said at once, not with the next plan');
  e.state.mode = 'fail';
  for (const h of e.held.splice(0)) h.bad();
  await settle();
  assert.equal(shows(r), 'sell 30');
  assert.equal(toasts(r).length, 1);
  noAsk(e, 'ok');
  await retried(r, watch(r, e), 'buy 30');
  r.close();
});

test('a Reset whose own change is overtaken and fails is owed', T, async () => {
  const { r, e } = await page({ ...PRICED, basis: BASIS as never });
  await oneDay(r);
  r.s.fulls.clear();
  e.state.mode = 'hold';
  await click(one(r, 'change-reset'));
  assert.ok(e.held.length > 0);
  const cap = e.held.splice(0);
  await newPrices(r, 800);
  noAsk(e, 'ok');
  const seen = watch(r, e);
  for (const h of e.held.splice(0)) h.ok();
  await settle();
  for (const h of cap) h.bad();
  await settle();
  owes(r, seen, 'sell 1');
  await retried(r, seen, 'sell 30');
  r.close();
});

test('a setting that takes after a failed Reset takes the Reset off, as a Buy does', T, async () => {
  for (const move of [(r: Rig) => click(week(r)), async (r: Rig) => { decide(r, 'x1', 'x2'); await settle(); }]) {
    const { r, e } = await resetFailed();
    e.state.mode = 'ok';
    await move(r);
    assert.equal(r.s.basis?.side, 'buy');
    clean(r);
    r.close();
  }
});

test('a failed Reset is not made again by Retry of a setting that failed before another took', T, async () => {
  const { r, e } = await resetFailed();
  await click(sidePick(r, 'sell'));
  e.state.mode = 'ok';
  const seen = watch(r, e);
  await click(week(r));
  owes(r, seen, 'buy 7');
  await retried(r, seen, 'sell 7');
  r.close();
});

test('a limit Retry finds refused is still said after the setting Retry makes next', T, async () => {
  const { r, e } = await page();
  e.state.mode = 'fail';
  await oneDay(r);
  await click(sidePick(r, 'buy'));
  e.state.mode = 'ok';
  // One job of 9,000 runs: within 30 days a job it is one job, at a day a job it is past the 5,000 a plan may have.
  e.state.answer = (x) => {
    const p = x as { jobs: Array<Record<string, unknown>> };
    return { ...p, jobs: p.jobs.map((j, i) => (i === 0 ? { ...j, runs: 9000, seconds: 9000 * DAY } : j)) };
  };
  await click(retryOf(r));
  assert.equal(shows(r), 'buy 30', 'the limit is refused, the side takes');
  assert.deepEqual(byT(r.body, 'assume-capjobs').map((x) => x.textContent), ['A 1 day longest job would need about 9,000 jobs; a plan holds at most 5,000. Choose a longer longest job.']);
  clean(r);
  r.close();
});

test('Retry of a Reset goes on after the plan is read again meanwhile', T, async () => {
  const { r, e } = await resetFailed();
  e.state.mode = 'hold';
  e.held.length = 0;
  await click(retryOf(r));
  assert.ok(e.held.length > 0, 'the Reset is on its way');
  const pi = byT(r.body, 'decision-toggle').find((x) => x.getAttribute('data-id') === 'pi')!;
  await click(pi.childNodes[1] as El);
  noAsk(e, 'ok');
  for (const h of e.held) h.ok();
  await settle();
  assert.equal(shows(r), 'sell 30', 'the side was put back too');
  clean(r);
  await click(sidePick(r, 'buy'));
  assert.equal(shows(r), 'buy 30', 'a change after it is taken');
  r.close();
});

for (const what of ['side', 'slot count'] as const) {
  test(`an Undo of a ${what} on its way fails after a Reset was pressed: it is said, and Retry resets the row`, T, async () => {
    const { r, e } = await page();
    const side = what === 'side';
    if (!side) await click(one(r, 'assume-open'));
    // The Undo takes its own change off the line; the Buy before it keeps the Reset there.
    decide(r, 'x1', 'x2');
    await settle();
    await (side ? click(sidePick(r, 'buy')) : setSlot(r, 0, '7'));
    const reset = (): boolean => (side ? shows(r) === 'sell 30' : r.s.assume.fromSlots);
    assert.equal(reset(), false, 'off the default');
    r.s.fulls.clear();
    e.state.mode = 'hold';
    await click(one(r, 'change-undo'));
    const undo = e.held.splice(0);
    assert.ok(undo.length > 0, 'the Undo is on its way');
    await click(one(r, 'change-reset'));
    noAsk(e, 'ok');
    for (const h of undo) h.bad();
    for (const h of e.held.splice(0)) h.ok();
    await settle();
    assert.equal(toasts(r).length, 1, 'the toast');
    assert.equal(said(r), PLAN);
    assert.deepEqual(inPlaceTitles(r), [PLAN], 'and in place');
    await click(retryOf(r));
    assert.equal(reset(), true, 'back at the default');
    clean(r);
    r.close();
  });
}

test('a Reset with nothing on its way says nothing when its plans succeed', T, async () => {
  const { r } = await page({ basis: BASIS as never });
  await oneDay(r);
  await click(sidePick(r, 'buy'));
  assert.equal(shows(r), 'buy 1');
  r.s.fulls.clear();
  await click(one(r, 'change-reset'));
  assert.equal(shows(r), 'sell 30');
  clean(r);
  r.close();
});

test('a setting refused by the limit after a failed Reset leaves the Reset owed', T, async () => {
  const { r, e } = await page({ basis: BASIS as never });
  await click(sidePick(r, 'buy'));
  await click(week(r));
  r.s.fulls.clear();
  e.state.mode = 'fail';
  await click(one(r, 'change-reset'));
  assert.equal(shows(r), 'buy 7', 'the Reset failed');
  e.state.mode = 'ok';
  // One job of 9,000 runs: past the 5,000 jobs a plan may have at a day a job.
  e.state.answer = (x) => {
    const p = x as { jobs: Array<Record<string, unknown>> };
    return { ...p, jobs: p.jobs.map((j, i) => (i === 0 ? { ...j, runs: 9000, seconds: 9000 * DAY } : j)) };
  };
  await oneDay(r);
  assert.equal(byT(r.body, 'assume-capjobs').length, 1, 'the limit is refused');
  assert.equal(shows(r), 'buy 7');
  assert.equal(toasts(r).length, 1, 'the Reset is still owed');
  assert.deepEqual(inPlaceTitles(r), [PLAN]);
  await click(retryOf(r));
  assert.equal(shows(r), 'sell 30');
  clean(r);
  r.close();
});

// Known gap (accepted 2026-12-24): a change on its way when Reset is pressed, whose plan then fails, is said although the Reset undid it.
// Retry takes the false error away and leaves everything reset.
for (const [what, o, change] of [
  ['side', {}, (r: Rig) => click(sidePick(r, 'buy'))],
  ['slot count', {}, (r: Rig) => setSlot(r, 0, '7')],
  ['longest job', {}, (r: Rig) => click(week(r))],
  ['side over a stored basis', { basis: BASIS as never }, (r: Rig) => click(sidePick(r, 'buy'))],
] as Array<[string, RigOpts, (r: Rig) => Promise<void>]>) {
  test(`Known gap: a ${what} on its way that fails after a Reset is said; Retry clears it and all stays reset`, T, async () => {
    const { r, e } = await page({ ...PRICED, ...o });
    await click(one(r, 'assume-open')); // the slot counts are in the assumptions
    await oneDay(r);
    r.s.fulls.clear();
    e.state.mode = 'hold';
    await change(r);
    const mine = e.held.splice(0);
    assert.ok(mine.length > 0, 'the change is on its way');
    await click(one(r, 'change-reset'));
    noAsk(e, 'ok');
    for (const h of mine) h.bad();
    for (const h of e.held.splice(0)) h.ok();
    await settle();
    assert.equal(toasts(r).length, 1, 'said, though the Reset undid it');
    await click(retryOf(r));
    clean(r);
    assert.equal(shows(r), 'sell 30');
    assert.notEqual(slotCell(r, 0).value, '7');
    r.close();
  });
}
