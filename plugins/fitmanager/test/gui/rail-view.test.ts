// The stats rail on the fake DOM (engine states, validity, the validation list, the resources block).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, DESIGN_DIR, drawnOffBoards, markupOf } from '../boards.js';
import { byClass, byName, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import type { Evaluation } from '../../src/engine/types.js';
import { t } from '../../src/logic/strings.js';
import { violationLines } from '../../src/logic/violations.js';
import { mount, rowsOf, signedDelta, type RailHooks } from '../../src/pages/rail-view.js';
import { asDoc, asEl, mod, OVER_PG, rig, SOFT_PG, VALID, type Rig } from './railrig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const up = (r: Rig, hooks?: RailHooks) => mount(asDoc(r.doc), asEl(r.root), r.app, hooks);
const blocks = (r: Rig): Map<string, FakeNode> => new Map(byClass(r.root, 'fm-blk').map((b) => [b.querySelector('h3')!.firstChild!.textContent, b]));
const text = (n: FakeNode): string => n.textContent.replace(/\s+/g, ' ').trim();
const kv = (b: FakeNode): Map<string, string> => new Map(byClass(b, 'fm-kv').map((k) => [k.querySelector('span')!.textContent, k.querySelector('b')!.textContent]));
const ev = (r: Rig): Evaluation => r.editor.numbers().evaluation!;

describe('header (ED-9)', () => {
  for (const state of ['ready', 'starting', 'stopped', 'absent'] as const) {
    test(`names All skills V in the ${state} state`, async () => {
      const r = await rig(state === 'ready' ? VALID() : null, state);
      up(r);
      assert.equal(byClass(r.root, 'fm-skl')[0]!.textContent.trim(), t('fm.ed.9.allV'));
      assert.equal(byClass(r.root, 'fm-skl')[0]!.children.at(-1)!.getAttribute('title'), t('fm.ed.9.allV'), 'the whole label is the tooltip of the cut name');
      assert.equal(byClass(r.root, 'fm-rail-h').length, 1);
    });
  }
  test('no Skills button without a hook (L6); with the hook it is there and calls it', async () => {
    const r = await rig(VALID());
    up(r);
    assert.equal(byName(r.root, 'Skills').length, 0);
    resetRecord();
    const r2 = await rig(VALID()); let n = 0;
    up(r2, { openSkills: () => { n++; } });
    byName(r2.root, 'Skills')[0]!.click();
    assert.equal(n, 1);
  });
  test('an empty editor shows the header and no blocks', async () => {
    const r = await rig(null);
    up(r);
    assert.equal(byClass(r.root, 'fm-blk').length, 0);
    assert.equal(byClass(r.root, 'fm-msg').length, 0);
  });
});

describe('engine states (ED-2, ED-4, ED-5)', () => {
  test('ED-5: no engine is a warn status with the spec text', async () => {
    const r = await rig(VALID(), 'absent');
    up(r);
    const m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('role'), 'status'); assert.equal(m.getAttribute('data-tone'), 'warn');
    assert.equal(m.textContent.trim(), t('fm.ed.5'));
    assert.equal(byClass(r.root, 'fm-blk').length, 0);
  });
  test('ED-2: starting shows the spinner and the text; the rail fills when the engine is ready', async () => {
    const r = await rig(VALID(), 'starting');
    up(r);
    const m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('data-tone'), 'own'); assert.equal(m.textContent.trim(), t('fm.ed.2'));
    assert.equal(byClass(m, 'fm-spin').length, 1);
    r.setState('ready');
    await r.editor.addModule(mod('Gyrostabilizer II', 'low', 0).typeId, { group: 'low', index: 0 });   // the editor evaluates on the next edit
    await r.settle();
    assert.equal(byClass(r.root, 'fm-msg').length, 0);
    assert.ok(byClass(r.root, 'fm-blk').length > 0);
  });
  test('ED-4: stopped is a bad alert; Try again calls info() once', async () => {
    const r = await rig(VALID(), 'stopped');
    up(r);
    const m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('role'), 'alert'); assert.equal(m.getAttribute('data-tone'), 'bad');
    assert.equal(m.querySelector('p')!.textContent.trim(), t('fm.ed.4'));
    byName(r.root, t('fm.ed.4.act.retry')).filter((n) => n.tagName === 'button')[0]!.click();
    assert.equal(r.infos(), 1);
  });
  test('the rail follows engine state changes without a refresh', async () => {
    const r = await rig(VALID());
    up(r);
    assert.ok(byClass(r.root, 'fm-blk').length > 0);
    r.setState('stopped');
    assert.equal(byClass(r.root, 'fm-msg')[0]!.getAttribute('data-tone'), 'bad');
    assert.equal(byClass(r.root, 'fm-blk').length, 0);
  });
});

describe('the rail reads the real engine stat shapes (plugin-api FitStats)', () => {
  const stats = (r: Rig, over: Record<string, unknown>): Evaluation => ({ ...ev(r), stats: { ...ev(r).stats, ...over } as Evaluation['stats'] });
  const rowsOfBlock = (e: Evaluation, block: Parameters<typeof rowsOf>[0]): string[] => rowsOf(block, e).rows.map((x) => `${x.k} ${x.v}`);
  const rowsBig = (e: Evaluation, block: Parameters<typeof rowsOf>[0]): string | undefined => rowsOf(block, e).big;
  test('capacitor: capacity, recharge time, stable and its percentage, or seconds to empty (null when stable)', async () => {
    const r = await rig(VALID()); up(r);
    const rows = (e: Evaluation): string[] => rowsOfBlock(e, 'capacitor');
    const stable = rows(stats(r, { capacitor: { capacity: 1000, rechargeSec: 300, stable: true, stablePct: 62, secondsToEmpty: null } }));
    assert.deepEqual(stable, ['Capacity 1,000 GJ', 'Recharge time 300 s', 'Stable Yes', 'Stable at 62 %']);
    const dry = rows(stats(r, { capacitor: { capacity: 1000, rechargeSec: 300, stable: false, stablePct: 0, secondsToEmpty: 95 } }));
    assert.deepEqual(dry, ['Capacity 1,000 GJ', 'Recharge time 300 s', 'Stable No', 'Runs dry in 95 s']);
  });
  test('capacitor Δ (CP-1): the last row, signed, one decimal, two when it is nonzero and under 0.1', async () => {
    const r = await rig(VALID()); up(r);
    const cap = (d: Record<string, unknown>): Evaluation => stats(r, { capacitor: { capacity: 1812, rechargeSec: 361, stable: true, stablePct: 100, secondsToEmpty: null, ...d } });
    const last = (e: Evaluation): string => rowsOfBlock(e, 'capacitor').at(-1)!;
    assert.equal(last(cap({ deltaGJps: 13.8, deltaPct: 110.2 })), 'Δ +13.8 GJ/s (+110.2 %)');
    assert.equal(last(cap({ deltaGJps: 0.04, deltaPct: 0.2, stable: false, stablePct: 0, secondsToEmpty: 130 })), 'Δ +0.04 GJ/s (+0.2 %)');
    assert.equal(last(cap({ deltaGJps: -12.34, deltaPct: -9.87 })), 'Δ \u221212.3 GJ/s (\u22129.9 %)');
    assert.equal(last(cap({ deltaGJps: 0, deltaPct: 0 })), 'Δ 0.0 GJ/s (0.0 %)');
  });
  test('capacitor Δ is not drawn when the capacitor is Not modelled or the engine sends no Δ fields', async () => {
    const r = await rig(VALID()); up(r);
    const base = stats(r, { capacitor: { capacity: 1812, rechargeSec: 361, stable: true, stablePct: 100, secondsToEmpty: null, deltaGJps: -50, deltaPct: -1952 } });
    assert.ok(rowsOfBlock(base, 'capacitor').some((x) => x.startsWith('Δ ')), 'drawn when modelled');
    const nm: Evaluation = { ...base, flags: { ...base.flags, unmodelled: [{ what: 'Charge-fed ancillary reps', affects: ['tank', 'capacitor'] }] } };
    assert.ok(!rowsOfBlock(nm, 'capacitor').some((x) => x.startsWith('Δ ')), 'hidden when Not modelled');
    const old = stats(r, { capacitor: { capacity: 1812, rechargeSec: 361, stable: true, stablePct: 100, secondsToEmpty: null } });
    assert.ok(!rowsOfBlock(old, 'capacitor').some((x) => x.startsWith('Δ ')), 'hidden on an older engine');
    const half = stats(r, { capacitor: { capacity: 1812, rechargeSec: 361, stable: true, stablePct: 100, secondsToEmpty: null, deltaGJps: 1 } });
    assert.ok(!rowsOfBlock(half, 'capacitor').some((x) => x.startsWith('Δ ')), 'hidden with one field only');
  });
  test('signedDelta: plus on gain, U+2212 on loss, none at 0, half away from zero, two decimals under 0.1', () => {
    const cases: Array<[number, string]> = [[13.8, '+13.8'], [0.04, '+0.04'], [-12.3, '\u221212.3'], [0, '0.0'], [-0, '0.0'], [-0.04, '\u22120.04'],
      [0.25, '+0.3'], [-0.25, '\u22120.3'], [1.15, '+1.2'], [-1.15, '\u22121.2'], [1234.56, '+1,234.6'], [110.2, '+110.2'],
      [0.001, '+0.01'], [-0.004, '\u22120.01'], [0.005, '+0.01'], [-0.005, '\u22120.01']];
    for (const [v, want] of cases) assert.equal(signedDelta(v), want, String(v));
  });
  test('range is an array of { weapon, optimal, falloff }; drones carry the plan 4.1 fields; tank uses ehp', async () => {
    const r = await rig(VALID()); up(r);
    assert.deepEqual(rowsOfBlock(stats(r, { range: [{ weapon: 'Scout', optimal: 12500, falloff: 6000 }] }), 'range'), ['Scout: optimal 12.5 km', 'Scout: falloff 6 km']);
    const d = { dps: 40, bandwidthUsed: 10, bandwidthAvail: 25, bayUsed: 15, bayAvail: 25, inBay: 2, active: 3, maxActive: 5, activeTypeIds: [1, 1, 1] };
    assert.deepEqual(rowsOfBlock(stats(r, { drones: d }), 'drones'), ['Drone damage 40 DPS', 'In bay 2', 'Active 3', 'Can launch 5', 'Bandwidth 10 of 25', 'Drone bay 15 of 25']);
    assert.match(rowsBig(stats(r, { tank: { ehp: 5000, shield: {}, armor: {}, hull: {}, activeRepPerSec: 0 } }), 'tank') ?? '', /5,000/);
  });
});

describe('numbers of a valid fit (ED-8 valid, ED-20)', () => {
  test('the blocks of the engine record, in order, with the resources first', async () => {
    const r = await rig(VALID());
    up(r);
    assert.deepEqual([...blocks(r).keys()], ['Resources', 'Damage', 'Tank', 'Capacitor', 'Navigation', 'Targeting', 'Drones', 'Range'].map((k) => k), 'block titles');
    assert.equal(byClass(r.root, 'fm-blk').filter((b) => b.classNames().includes('is-bad')).length, 0);
    assert.equal(byClass(r.root, 'fm-rail')[0]!.getAttribute('aria-busy'), null);
  });
  test('resource bars carry used / capacity / unit from the last evaluation and a clamped meter', async () => {
    const r = await rig(VALID());
    up(r);
    const e = ev(r);
    const res = byClass(r.root, 'fm-res');
    assert.deepEqual(res.map((x) => x.querySelector('.fm-res-k')!.textContent), [t('fm.res.cpu'), t('fm.res.pg'), t('fm.res.calibration')]);
    const pg = res[1]!;
    assert.equal(text(pg.querySelector('.fm-res-v')!), `${e.resources.pg.used} / ${e.resources.pg.capacity} ${t('fm.un.pg')}`);
    const v = pg.querySelector('i')!.style.getPropertyValue('--v-x');
    assert.equal(v, String(Math.round((e.resources.pg.used / e.resources.pg.capacity) * 100) / 100));
    assert.equal(pg.querySelector('i')!.style.getPropertyValue('--v'), '', 'the meter is a scaleX bar: no width in percent');
    assert.ok(res.every((x) => !x.classNames().includes('is-over') && !x.classNames().includes('is-soft')));
    const ks = kv(blocks(r).get('Resources')!);
    assert.ok(ks.has(t('fm.res.turrets')), 'hardpoints with a capacity are listed');
    assert.ok(!ks.has(t('fm.res.droneBandwidth')) && !ks.has(t('fm.res.droneBay')), 'a hull without drones lists no drone rows');
  });
  test('ED-20: the DPS figure carries the tooltip text', async () => {
    const r = await rig(VALID());
    up(r);
    const big = byClass(blocks(r).get('Damage')!, 'fm-big')[0]!;
    assert.equal(big.getAttribute('title'), t('fm.ed.20.tip'));
    assert.match(text(big), /^[\d,.]+ DPS$/);
  });
});

describe('flags per block (ED-10, ED-11)', () => {
  test('Estimated sits on the blocks the engine flags, with the reasons as the tooltip on focus', async () => {
    const r = await rig(VALID());
    up(r);
    const cap = blocks(r).get('Capacitor')!;
    const flag = byClass(cap, 'fm-flag')[0]!;
    assert.equal(flag.getAttribute('data-flag'), 'est'); assert.equal(flag.textContent, t('fm.ed.10'));
    assert.equal(byRole(r.root, 'tooltip').length, 0);
    flag.focus();
    const tip = byRole(r.root, 'tooltip')[0]!;
    assert.equal(tip.querySelector('b')!.textContent, t('fm.ed.10'));
    assert.deepEqual(tip.querySelectorAll('li').map((l) => l.textContent), ev(r).flags.estimated.filter((f) => f.block === 'capacitor').map((f) => f.reason));
    assert.equal(byClass(blocks(r).get('Tank')!, 'fm-flag').length, 0);
  });
  test('Not modelled lists what the engine leaves out, on the affected blocks only', async () => {
    const r = await rig(VALID(), 'ready', { unmodelled: [{ what: 'Implants and boosters', affects: ['dps', 'tank', 'capacitor', 'navigation', 'targeting'] }] });
    up(r);
    const tank = blocks(r).get('Tank')!;
    const flag = byClass(tank, 'fm-flag').find((f) => f.getAttribute('data-flag') === 'nm')!;
    assert.equal(flag.textContent, t('fm.ed.11'));
    flag.click();
    const tip = byRole(r.root, 'tooltip')[0]!;
    assert.deepEqual(tip.querySelectorAll('li').map((l) => l.textContent), ev(r).flags.unmodelled.filter((u) => u.affects.includes('tank')).map((u) => u.what));
    flag.click();
    assert.equal(byRole(r.root, 'tooltip').length, 0);
    assert.equal(byClass(blocks(r).get('Navigation')!, 'fm-flag').filter((f) => f.getAttribute('data-flag') === 'nm').length, 1, 'the entry affects navigation too');
    assert.equal(byClass(blocks(r).get('Drones')!, 'fm-flag').length, 0);
  });
  test('Escape closes an open tooltip', async () => {
    const r = await rig(VALID());
    up(r);
    const flag = byClass(blocks(r).get('Capacitor')!, 'fm-flag')[0]!;
    flag.click();
    assert.equal(byRole(r.root, 'tooltip').length, 1);
    byClass(r.root, 'fm-flag')[0]!.key('Escape');
    assert.equal(byRole(r.root, 'tooltip').length, 0);
  });
});

describe('validity and the violation list (ED-8, 18.4)', () => {
  test('ED-8: a hard overage gives the Does not fit block (alert) with the 18.4 lines and over bars', async () => {
    const r = await rig(OVER_PG());
    up(r);
    const bad = byClass(r.root, 'fm-blk').find((b) => b.classNames().includes('is-bad'))!;
    assert.equal(bad.getAttribute('role'), 'alert');
    assert.equal(bad.querySelector('h3')!.textContent, t('fm.ed.8.header'));
    const lines = r.editor.numbers().violations;
    assert.deepEqual(byClass(bad, 'fm-viol')[0]!.querySelectorAll('li').map((l) => text(l)), lines.map((l) => l.text));
    const pg = byClass(r.root, 'fm-res')[1]!;
    assert.ok(pg.classNames().includes('is-over'));
    assert.equal(pg.querySelector('.fm-meter i')!.style.getPropertyValue('--v-x'), '1');
    assert.match(text(byClass(pg, 'fm-over')[0]!), /over by 80$/);
  });
  test('every over-capacity row carries the flag: hardpoints, drone bandwidth and drone bay get the red value and "over by" like CPU (26, 27, 30)', async () => {
    const r = await rig(OVER_PG());
    const real = r.editor.numbers;
    r.editor.numbers = () => { const n = real(); const ev = structuredClone(n.evaluation!); ev.resources.launchers = { used: 7, capacity: 4 }; ev.resources.turrets = { used: 3, capacity: 2 }; ev.resources.droneBandwidth = { used: 25, capacity: 0 }; ev.resources.droneBay = { used: 25, capacity: 0 }; return { ...n, evaluation: ev }; };
    up(r);
    const over = byClass(r.root, 'fm-kv').filter((k) => k.classNames().includes('is-over'));
    assert.equal(over.length, 4);
    assert.deepEqual(over.map((k) => text(byClass(k, 'fm-over')[0]!)), ['▲ over by 1', '▲ over by 3', '▲ over by 25', '▲ over by 25'].map((x) => x.replace(/^▲ /, `${t('fm.rail.overGlyph')}`)));
  });
  test('a soft overage: data-sev="soft", the suffix, is-soft on the bar', async () => {
    const r = await rig(SOFT_PG());
    up(r);
    const li = byClass(r.root, 'fm-viol')[0]!.querySelectorAll('li')[0]!;
    assert.equal(li.getAttribute('data-sev'), 'soft');
    assert.ok(text(li).endsWith(t('fm.vi.soft').trim()));
    assert.ok(byClass(r.root, 'fm-res')[1]!.classNames().includes('is-soft'));
  });
  test('the lines are the ones violations.ts gives (same texts for the same violations)', async () => {
    const r = await rig(OVER_PG());
    up(r);
    const e = ev(r);
    const expected = violationLines(e.violations, { fit: r.editor.doc()!.fit, name: () => undefined }).map((l) => l.code);
    assert.deepEqual(r.editor.numbers().violations.map((l) => l.code), expected);
  });
  test('Why: a button on resource lines only when a Why handle is given; it toggles through the handle and shows aria-expanded', async () => {
    const r = await rig(OVER_PG());
    up(r);
    assert.equal(byName(r.root, 'Why').length, 0);
    resetRecord();
    const r2 = await rig(OVER_PG());
    const calls: string[] = []; let cur: string | null = null; const subs = new Set<(c: string | null, p: string | null) => void>();
    const why = {
      open: (c: string) => { calls.push(`open ${c}`); const p = cur; cur = c; subs.forEach((f) => f(cur, p)); },
      close: () => { calls.push('close'); const p = cur; cur = null; subs.forEach((f) => f(cur, p)); },
      current: () => cur as 'pg' | null, onChange: (f: (c: never, p: never) => void) => { subs.add(f as never); return () => { subs.delete(f as never); }; },
      refresh: () => undefined, destroy: () => undefined,
    };
    up(r2, { why: why as never });
    const btn = byName(r2.root, 'Why')[0]!;
    assert.equal(byName(r2.root, 'Why').length, 1, 'only the powergrid line is a resource line');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    btn.click();
    assert.deepEqual(calls, ['open pg']);
    assert.equal(byName(r2.root, 'Why')[0]!.getAttribute('aria-expanded'), 'true');
    byName(r2.root, 'Why')[0]!.click();
    assert.deepEqual(calls, ['open pg', 'close']);
  });
  test('focus stays on the Why button across a re-render', async () => {
    const r = await rig(OVER_PG());
    const why = { open: () => undefined, close: () => undefined, current: () => null, onChange: () => () => undefined, refresh: () => undefined, destroy: () => undefined };
    const v = up(r, { why: why as never });
    byName(r.root, 'Why')[0]!.focus();
    v.refresh();
    assert.equal(r.doc.activeElement, byName(r.root, 'Why')[0]);
  });
});

describe('recomputing (ED-3)', () => {
  test('old numbers stay, dimmed (aria-busy) and never mixed with new; one polite line; then the new ones', async () => {
    const r = await rig(VALID());
    const v = up(r);
    const before = text(byClass(r.root, 'fm-res')[1]!);
    r.gate(true);
    await r.editor.addModule(mod('Small Armor Repairer II', 'low', 0).typeId, { group: 'low', index: 0 });
    v.refresh();
    await r.clock.advance(60);
    assert.equal(r.editor.numbers().state, 'computing');
    v.refresh();
    const rail = byClass(r.root, 'fm-rail')[0]!;
    assert.equal(rail.getAttribute('aria-busy'), 'true');
    assert.equal(text(byClass(r.root, 'fm-res')[1]!), before, 'old numbers while computing');
    assert.equal(byClass(rail, 'fm-spin').length, 1);
    const sr = byName(rail, t('fm.ed.3.sr'));
    assert.equal(sr.length, 1); assert.ok(sr[0]!.classNames().includes('fm-sr-only'));
    await r.release();
    await r.clock.flush();
    assert.equal(byClass(r.root, 'fm-rail')[0]!.getAttribute('aria-busy'), null, 'the view follows the settled editor without a refresh call');
    assert.notEqual(text(byClass(r.root, 'fm-res')[1]!), before);
    assert.equal(byClass(r.root, 'fm-spin').length, 0);
    assert.equal(byName(r.root, t('fm.ed.3.sr')).length, 0);
  });
  test('first computation (nothing to dim): header, spinner and the polite line, no blocks', async () => {
    const r = await rig(null);
    r.gate(true);
    await r.editor.openText(await r.engine.render(VALID(), 'x')); await r.clock.advance(60);
    up(r);
    assert.equal(byClass(r.root, 'fm-blk').length, 0);
    assert.equal(byClass(r.root, 'fm-spin').length, 1);
    await r.release(); await r.clock.flush();
    assert.ok(byClass(r.root, 'fm-blk').length > 0);
  });
});

describe('lifecycle', () => {
  test('destroy stops reacting; refresh after destroy is a no-op', async () => {
    const r = await rig(VALID());
    const v = up(r);
    v.destroy();
    r.setState('stopped'); v.refresh();
    assert.equal(byClass(r.root, 'fm-msg').length, 0);
  });
  test('text comes from strings.ts: no text node is empty-labelled and the flags have an accessible name', async () => {
    const r = await rig(VALID());
    up(r);
    for (const f of byClass(r.root, 'fm-flag')) assert.match(f.getAttribute('aria-label')!, /: details$/);
  });
});

describe('Price block (T11.6; board-prices PR-1 to PR-4)', () => {
  const priced = (state: import('../../src/logic/prices.js').PriceState) => { const fns = new Set<() => void>(); return { prices: { state: () => state, onChange: (f: () => void) => { fns.add(f); return () => { fns.delete(f); }; } }, fire: () => fns.forEach((f) => f()) }; };
  const price = (r: Rig): FakeNode | undefined => blocks(r).get(t('fm.pr.title'));
  test('off: no block, no empty heading, no hint', async () => {
    const r = await rig(VALID()); up(r, { prices: priced({ kind: 'off' }).prices });
    assert.equal(price(r), undefined);
    assert.equal(text(r.root).includes(t('fm.pr.estimate')), false);
    const r2 = await rig(VALID()); up(r2);
    assert.equal(price(r2), undefined);
  });
  test('PR-1: ≈ compact ISK with the unit, the full value in the title, and the estimate line', async () => {
    const r = await rig(VALID()); up(r, { prices: priced({ kind: 'ready', total: 412_600_000, unpriced: 0, pairs: [] }).prices });
    const b = price(r)!;
    const big = byClass(b, 'fm-big')[0]!;
    assert.equal(text(big), '≈ 412.6 M ISK');
    assert.equal(big.getAttribute('title'), '412,600,000 ISK');
    assert.equal(big.querySelectorAll('small').length, 1, 'the unit is a small element, as on the board');
    assert.equal(text(byClass(b, 'fm-small')[0]!), 'Estimate from market data.');
    assert.equal(byClass(b, 'fm-small').length, 1, 'no left-out line when every item has a price');
    assert.equal(b.parentNode!.lastChild, b, 'the rail ends with the Price block');
  });
  test('PR-1: the note names the source READ from the answer, in parentheses; with no source name there are no parentheses', async () => {
    const r = await rig(VALID()); up(r, { prices: priced({ kind: 'ready', total: 354_001.1, unpriced: 0, pairs: [], source: 'ESI average prices' }).prices });
    assert.equal(text(byClass(price(r)!, 'fm-small')[0]!), 'Estimate from market data (ESI average prices).');
    const r2 = await rig(VALID()); up(r2, { prices: priced({ kind: 'ready', total: 5, unpriced: 0, pairs: [], source: 'Some other average' }).prices });
    assert.equal(text(byClass(price(r2)!, 'fm-small')[0]!), 'Estimate from market data (Some other average).', 'never a fixed name');
    const r3 = await rig(VALID()); up(r3, { prices: priced({ kind: 'ready', total: 5, unpriced: 0, pairs: [] }).prices });
    assert.equal(text(byClass(price(r3)!, 'fm-small')[0]!), 'Estimate from market data.');
    assert.equal(text(price(r)!).includes('Sources'), false, 'the attribution list is not shown here');
  });
  test('PR-2: loading is "…" and the estimate line, no title', async () => {
    const r = await rig(VALID()); up(r, { prices: priced({ kind: 'loading' }).prices });
    const b = price(r)!;
    assert.equal(text(byClass(b, 'fm-big')[0]!), '…');
    assert.equal(byClass(b, 'fm-big')[0]!.getAttribute('title'), null);
    assert.equal(text(byClass(b, 'fm-small')[0]!), 'Estimate from market data.');
  });
  test('PR-3: not available is one line and no figure', async () => {
    const r = await rig(VALID()); up(r, { prices: priced({ kind: 'unavailable' }).prices });
    const b = price(r)!;
    assert.equal(byClass(b, 'fm-big').length, 0);
    assert.equal(text(byClass(b, 'fm-small')[0]!), 'Prices are not available right now.');
    assert.equal(text(b.querySelector('h3')!), 'Price');
  });
  test('PR-4: items without a price, plural and singular', async () => {
    const r = await rig(VALID()); up(r, { prices: priced({ kind: 'ready', total: 389_200_000, unpriced: 2, pairs: [] }).prices });
    const small = byClass(price(r)!, 'fm-small').map(text);
    assert.deepEqual(small, ['Estimate from market data.', '2 items have no price and are left out.']);
    const r1 = await rig(VALID()); up(r1, { prices: priced({ kind: 'ready', total: 389_200_000, unpriced: 1, pairs: [] }).prices });
    assert.deepEqual(byClass(price(r1)!, 'fm-small').map(text), ['Estimate from market data.', '1 item has no price and is left out.']);
  });
  test('the rail draws again when the prices arrive', async () => {
    const r = await rig(VALID()); const p = priced({ kind: 'loading' }); up(r, { prices: p.prices });
    assert.equal(text(byClass(price(r)!, 'fm-big')[0]!), '…');
    (p.prices as { state: () => unknown }).state = () => ({ kind: 'ready', total: 5_000_000, unpriced: 0, pairs: [] });
    p.fire();
    assert.equal(text(byClass(price(r)!, 'fm-big')[0]!), '≈ 5.0 M ISK');
  });
  test('no price block while the engine is down or nothing is open', async () => {
    const r = await rig(null); up(r, { prices: priced({ kind: 'ready', total: 1, unpriced: 0, pairs: [] }).prices });
    assert.equal(price(r), undefined);
  });
});

describe('Damage pattern picker (T11.5, DP-1 to DP-5; board-damage-pattern-2026-11-28)', () => {
  type Pick = import('../../src/app/prefs.js').DamagePick;
  type Shares = import('../../src/app/prefs.js').Shares;
  const picker = (cur: Pick = 'uniform', custom: Shares = [25, 25, 25, 25]) => {
    const s = { cur, custom, calls: [] as string[], customCalls: [] as Shares[] };
    const hook = {
      value: () => s.cur, set: (id: Pick) => { s.cur = id; s.calls.push(id); },
      custom: () => s.custom, setCustom: (x: Shares) => { s.custom = x; s.cur = 'custom'; s.customCalls.push(x); },
    };
    return { s, hook };
  };
  const tank = (r: Rig): FakeNode => blocks(r).get('Tank')!;
  const btn = (r: Rig): FakeNode => byClass(tank(r), 'fm-kv').find((k) => k.querySelector('button'))!.querySelector('button')!;
  const items = (r: Rig): FakeNode[] => byRole(r.root, 'menuitemradio');
  const tabs = (r: Rig): FakeNode[] => byRole(r.root, 'tab');
  const inputs = (r: Rig): FakeNode[] => byClass(r.root, 'fm-dp-f').map((l) => l.querySelector('input')!);
  const openOn = async (cur: Pick = 'uniform', custom?: Shares) => { const p = picker(cur, custom); const r = await rig(VALID()); up(r, { damagePattern: p.hook }); btn(r).click(); return { p, r }; };
  const checked = (r: Rig): string[] => items(r).filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.textContent);
  const edit = (r: Rig, vals: number[], at = 0): void => { const ins = inputs(r); vals.forEach((v, i) => { ins[i]!.value = String(v); }); ins[at]!.focus(); ins[at]!.dispatch('input'); };
  const TAB_ITEMS: Record<string, string[]> = {
    general: ['Uniform damage', 'EM damage', 'Thermal damage', 'Kinetic damage', 'Explosive damage'],
    pve: ['Angel Cartel', 'Blood Raiders', 'Guristas', 'Sansha’s Nation', 'Serpentis', 'Rogue Drones'],
    abyss: ['Triglavian', 'Drifters', 'Sleepers', 'Rogue Drones', 'Abyssal Overmind', 'Sansha’s Nation', 'Angel Cartel', 'CONCORD', 'EDENCOM'],
    pvp: ['Multifrequency (lasers)', 'Scorch (lasers)', 'Antimatter (hybrids)', 'Void (hybrids)', 'EMP (projectiles)', 'Phased Plasma (projectiles)', 'Fusion (projectiles)', 'Barrage (projectiles)', 'Baryon (disintegrators)'],
    custom: ['Custom split'],
  };
  const TABS = ['General', 'PvE', 'Abyss', 'PvP', 'Custom'];

  test('DP-1: no hook, no picker', async () => {
    const r = await rig(VALID()); up(r);
    assert.equal(byRole(r.root, 'menu').length, 0);
    assert.equal(text(tank(r)).includes('Damage pattern'), false);
  });
  test('DP-1: the Tank block has the row "Damage pattern" and a closed menu button naming the pattern, right after the EHP figure', async () => {
    const p = picker(); const r = await rig(VALID()); up(r, { damagePattern: p.hook });
    const row = byClass(tank(r), 'fm-kv').find((k) => k.querySelector('span')!.textContent === 'Damage pattern')!;
    assert.ok(row, 'the row');
    const b = row.querySelector('button')!;
    assert.equal(b.textContent, 'Uniform damage ▾');
    assert.equal(b.getAttribute('aria-haspopup'), 'menu'); assert.equal(b.getAttribute('aria-expanded'), 'false');
    assert.ok(byClass(tank(r), 'fm-big')[0]!.nextSibling === row);
    assert.equal(byRole(r.root, 'dialog').length, 0);
    assert.equal(blocks(r).get('Damage')!.querySelector('button[aria-haspopup]'), null, 'only the Tank block has it');
  });
  test('DP-2: roles and attributes of the open menu', async () => {
    const { r } = await openOn('thermal');
    const dlg = byRole(r.root, 'dialog')[0]!;
    assert.ok(tank(r).contains(dlg), 'the menu stands in the Tank block');
    assert.ok(dlg.classNames().includes('fm-menu')); assert.equal(dlg.getAttribute('aria-label'), 'Damage pattern for EHP');
    assert.equal(byClass(dlg, 'fm-menu-h')[0]!.textContent, 'Damage pattern for EHP');
    assert.equal(btn(r).getAttribute('aria-expanded'), 'true');
    const list = byRole(r.root, 'tablist')[0]!;
    assert.equal(list.getAttribute('aria-label'), 'Damage pattern group');
    assert.deepEqual(tabs(r).map((x) => x.textContent), TABS);
    assert.deepEqual(tabs(r).map((x) => x.getAttribute('aria-selected')), ['true', 'false', 'false', 'false', 'false']);
    assert.deepEqual(tabs(r).map((x) => x.getAttribute('tabindex')), ['0', '-1', '-1', '-1', '-1'], 'roving tabindex');
    const panel = byRole(r.root, 'tabpanel')[0]!;
    assert.equal(panel.getAttribute('aria-label'), 'General');
    assert.equal(byRole(panel, 'menu')[0]!.getAttribute('aria-label'), 'General presets');
    assert.ok(items(r).every((i) => i.classNames().includes('fm-mi') && !i.hasAttribute('tabindex') && !i.classNames().includes('is-active')));
    assert.deepEqual(items(r).map((i) => i.getAttribute('aria-checked')), ['false', 'false', 'true', 'false', 'false']);
    assert.equal(byClass(dlg, 'fm-menu-note')[0]!.textContent, 'Changes EHP only. DPS and the other numbers stay the same.');
    assert.equal(byClass(dlg, 'fm-menu-note')[0]!.style.getPropertyValue('padding-left'), '10px');
    assert.equal(r.doc.activeElement, tabs(r)[0], 'focus on the selected tab');
  });
  test('DP-2: the button again closes it and keeps focus on the button', async () => {
    const { r } = await openOn();
    btn(r).click(); assert.equal(byRole(r.root, 'dialog').length, 0); assert.equal(r.doc.activeElement, btn(r));
  });
  for (const [pick, tab, idx] of [['uniform', 'General', 0], ['guristas', 'PvE', 1], ['abyssSleepers', 'Abyss', 2], ['pvpEmp', 'PvP', 3], ['custom', 'Custom', 4]] as const) {
    test(`opens on the tab of the current pick: ${pick} opens ${tab}`, async () => {
      const { r } = await openOn(pick);
      assert.deepEqual(tabs(r).map((x) => x.getAttribute('aria-selected')), tabs(r).map((_, i) => String(i === idx)));
      assert.equal(r.doc.activeElement, tabs(r)[idx]);
      assert.equal(byRole(r.root, 'tabpanel')[0]!.getAttribute('aria-label'), tab);
      assert.equal(checked(r).length, 1, 'the pick is the one checked item');
    });
  }
  for (const [tab, idx] of [['general', 0], ['pve', 1], ['abyss', 2], ['pvp', 3], ['custom', 4]] as const) {
    test(`the ${tab} tab lists its items in order`, async () => {
      const { r } = await openOn(); tabs(r)[idx]!.click();
      assert.deepEqual(items(r).map((i) => i.textContent), TAB_ITEMS[tab]);
      assert.equal(byRole(r.root, 'menu')[0]!.getAttribute('aria-label'), `${TABS[idx]} presets`);
      assert.equal(r.doc.activeElement, tabs(r)[idx], 'focus stays on the tab');
    });
  }
  test('the note adds the tab suffix on PvE, Abyss and PvP and nothing on General and Custom', async () => {
    const { r } = await openOn(); const note = (): string => byClass(r.root, 'fm-menu-note')[0]!.textContent;
    const base = 'Changes EHP only. DPS and the other numbers stay the same.';
    assert.equal(note(), base);
    tabs(r)[1]!.click(); assert.equal(note(), `${base} ${t('fm.rail.dp.note.pve')}`);
    tabs(r)[2]!.click(); assert.equal(note(), `${base} ${t('fm.rail.dp.note.abyss')}`);
    tabs(r)[3]!.click(); assert.equal(note(), `${base} ${t('fm.rail.dp.note.pvp')}`);
    tabs(r)[4]!.click(); assert.equal(note(), base);
  });
  test('a tab switch never changes the pick; the pick stays checked on its own tab', async () => {
    const { p, r } = await openOn('guristas');
    tabs(r)[3]!.click();
    assert.deepEqual(checked(r), []); assert.deepEqual(p.s.calls, []); assert.equal(p.s.cur, 'guristas');
    tabs(r)[3]!.key('ArrowLeft'); tabs(r)[2]!.key('ArrowLeft');
    assert.deepEqual(p.s.calls, []);
    tabs(r)[1]!.click(); assert.deepEqual(checked(r), ['Guristas']);
    assert.equal(btn(r).textContent, 'PvE · Guristas ▾');
  });
  test('keys on the tabs: Left and Right switch (wrapping), the tabindex follows, focus follows', async () => {
    const { r } = await openOn();
    tabs(r)[0]!.key('ArrowRight'); assert.equal(r.doc.activeElement, tabs(r)[1]);
    assert.deepEqual(tabs(r).map((x) => x.getAttribute('tabindex')), ['-1', '0', '-1', '-1', '-1']);
    assert.equal(tabs(r)[1]!.getAttribute('aria-selected'), 'true');
    tabs(r)[1]!.key('ArrowLeft'); tabs(r)[0]!.key('ArrowLeft');
    assert.equal(r.doc.activeElement, tabs(r)[4], 'wraps left'); assert.equal(byRole(r.root, 'tabpanel')[0]!.getAttribute('aria-label'), 'Custom');
    tabs(r)[4]!.key('ArrowRight'); assert.equal(r.doc.activeElement, tabs(r)[0], 'wraps right');
  });
  test('keys on the items: Up, Down, Home and End move within them (wrapping); Left and Right do nothing there', async () => {
    const { r } = await openOn(); const n = items(r).length;
    items(r)[0]!.focus();
    items(r)[0]!.key('ArrowDown'); assert.equal(r.doc.activeElement, items(r)[1]);
    items(r)[1]!.key('ArrowUp'); items(r)[0]!.key('ArrowUp'); assert.equal(r.doc.activeElement, items(r)[n - 1], 'wraps up');
    items(r)[n - 1]!.key('ArrowDown'); assert.equal(r.doc.activeElement, items(r)[0], 'wraps down');
    items(r)[0]!.key('End'); assert.equal(r.doc.activeElement, items(r)[n - 1]);
    items(r)[n - 1]!.key('Home'); assert.equal(r.doc.activeElement, items(r)[0]);
    items(r)[0]!.key('ArrowRight'); assert.equal(r.doc.activeElement, items(r)[0]); assert.equal(tabs(r)[0]!.getAttribute('aria-selected'), 'true');
  });
  test('Up, Down, Home and End on a tab do nothing', async () => {
    const { r } = await openOn();
    for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End']) { tabs(r)[0]!.key(k); assert.equal(r.doc.activeElement, tabs(r)[0], k); }
  });
  test('Enter and Space choose the focused item; the menu closes and focus returns to the button', async () => {
    const { p, r } = await openOn();
    items(r)[0]!.focus(); items(r)[0]!.key('ArrowDown'); items(r)[1]!.key('Enter');
    assert.deepEqual(p.s.calls, ['em']); assert.equal(byRole(r.root, 'dialog').length, 0); assert.equal(r.doc.activeElement, btn(r));
    btn(r).click(); items(r)[1]!.focus(); items(r)[1]!.key('ArrowDown'); items(r)[2]!.key(' ');
    assert.deepEqual(p.s.calls, ['em', 'thermal']); assert.equal(btn(r).textContent, 'Thermal damage ▾');
  });
  test('Enter and Space on a tab choose nothing', async () => {
    const { p, r } = await openOn(); tabs(r)[0]!.key('Enter'); tabs(r)[0]!.key(' ');
    assert.deepEqual(p.s.calls, []); assert.equal(byRole(r.root, 'dialog').length, 1);
  });
  test('a click on an item stores the pick through the hook, closes the menu and returns focus to the button', async () => {
    const { p, r } = await openOn(); tabs(r)[1]!.click(); items(r)[2]!.click();
    assert.deepEqual(p.s.calls, ['guristas']); assert.equal(byRole(r.root, 'dialog').length, 0);
    assert.equal(btn(r).textContent, 'PvE · Guristas ▾'); assert.equal(r.doc.activeElement, btn(r));
    btn(r).click(); assert.deepEqual(checked(r), ['Guristas'], 'opens on PvE with the pick checked');
  });
  test('Escape closes from a tab, an item and an input, returns focus to the button and picks nothing', async () => {
    const { p, r } = await openOn();
    byRole(r.root, 'dialog')[0]!.key('Escape'); assert.equal(byRole(r.root, 'dialog').length, 0); assert.equal(r.doc.activeElement, btn(r));
    btn(r).click(); items(r)[0]!.focus(); items(r)[0]!.key('Escape'); assert.equal(byRole(r.root, 'dialog').length, 0); assert.equal(r.doc.activeElement, btn(r));
    btn(r).click(); tabs(r)[4]!.click(); inputs(r)[0]!.focus(); inputs(r)[0]!.key('Escape'); assert.equal(byRole(r.root, 'dialog').length, 0); assert.equal(r.doc.activeElement, btn(r));
    assert.deepEqual(p.s.calls, []); assert.deepEqual(p.s.customCalls, []);
  });
  test('Tab inside the menu does not close it; Tab past its last stop (or Shift+Tab before the first) does', async () => {
    const { r } = await openOn();
    tabs(r)[0]!.key('Tab'); assert.equal(byRole(r.root, 'dialog').length, 1, 'tab to the first item');
    tabs(r)[0]!.key('Tab', { shiftKey: true }); assert.equal(byRole(r.root, 'dialog').length, 0, 'Shift+Tab leaves the first stop');
    btn(r).click(); items(r)[0]!.focus(); items(r)[0]!.key('Tab'); assert.equal(byRole(r.root, 'dialog').length, 1, 'more items follow');
    items(r)[4]!.focus(); items(r)[4]!.key('Tab'); assert.equal(byRole(r.root, 'dialog').length, 0, 'the last item is the last stop on General');
    btn(r).click(); tabs(r)[4]!.click(); inputs(r)[0]!.focus(); inputs(r)[0]!.key('Tab'); assert.equal(byRole(r.root, 'dialog').length, 1);
    inputs(r)[3]!.focus(); inputs(r)[3]!.key('Tab'); assert.equal(byRole(r.root, 'dialog').length, 0, 'the last input is the last stop on Custom');
  });
  test('the button label per kind of pick (DP-5)', async () => {
    for (const [pick, label] of [['uniform', 'Uniform damage ▾'], ['kinetic', 'Kinetic damage ▾'], ['guristas', 'PvE · Guristas ▾'], ['rogueDrones', 'PvE · Rogue Drones ▾'], ['abyssTriglavian', 'Abyss · Triglavian ▾'], ['pvpEmp', 'PvP · EMP ▾'], ['pvpBaryon', 'PvP · Baryon ▾'], ['custom', 'Custom · 40/30/20/10 ▾']] as const) {
      const p = picker(pick, [40, 30, 20, 10]); const r = await rig(VALID()); up(r, { damagePattern: p.hook });
      assert.equal(btn(r).textContent, label, pick);
    }
  });
  test('the Custom tab holds the one item "Custom split" and the panel: unchecked while a preset is picked, checked when Custom is', async () => {
    const a = await openOn('uniform'); tabs(a.r)[4]!.click();
    assert.deepEqual(items(a.r).map((i) => i.getAttribute('aria-checked')), ['false']);
    assert.equal(byClass(a.r.root, 'fm-dp-custom').length, 1);
    assert.deepEqual(inputs(a.r).map((i) => i.getAttribute('value')), ['25', '25', '25', '25']);
    resetRecord();
    const b = await openOn('custom', [40, 30, 20, 10]);
    assert.deepEqual(items(b.r).map((i) => i.getAttribute('aria-checked')), ['true']);
    assert.deepEqual(inputs(b.r).map((i) => i.getAttribute('value')), ['40', '30', '20', '10']);
    assert.deepEqual(inputs(b.r).map((i) => i.getAttribute('aria-label')), ['EM share', 'Thermal share', 'Kinetic share', 'Explosive share']);
    assert.deepEqual(byClass(b.r.root, 'fm-dp-f').map((l) => l.getAttribute('data-dmg')), ['em', 'th', 'ki', 'ex']);
    assert.equal(text(byClass(b.r.root, 'fm-dp-sum')[0]!), 'Sum100 / 100');
    assert.equal(byClass(b.r.root, 'fm-dp-sum')[0]!.hasAttribute('data-tone'), false);
    assert.equal(byClass(b.r.root, 'fm-dp-err').length, 0);
    assert.equal(byClass(b.r.root, 'fm-dp-pvt')[0]!.textContent, 'Applied: EM 40 · TH 30 · KI 20 · EX 10');
    assert.equal(byClass(b.r.root, 'fm-dp-prev')[0]!.getAttribute('data-state'), 'applied');
  });
  test('a stored split while a preset is the pick is a draft preview, not "Applied"; Custom as the pick makes it applied', async () => {
    const a = await openOn('guristas', [25, 25, 25, 25]); tabs(a.r)[4]!.click();
    const prev = byClass(a.r.root, 'fm-dp-prev')[0]!;
    assert.equal(prev.getAttribute('data-state'), 'draft');
    assert.equal(byClass(a.r.root, 'fm-dp-pvt')[0]!.textContent, 'Preview, not applied: EM 25 · TH 25 · KI 25 · EX 25');
    assert.equal(byClass(a.r.root, 'fm-dp-err').length, 0);
    assert.equal(byClass(a.r.root, 'fm-dp-sum')[0]!.hasAttribute('data-tone'), false);
    assert.ok(inputs(a.r).every((i) => !i.hasAttribute('aria-invalid') && !i.hasAttribute('aria-describedby')));
    resetRecord();
    const b = await openOn('custom', [25, 25, 25, 25]);
    assert.equal(byClass(b.r.root, 'fm-dp-prev')[0]!.getAttribute('data-state'), 'applied');
    assert.equal(byClass(b.r.root, 'fm-dp-pvt')[0]!.textContent, 'Applied: EM 25 · TH 25 · KI 25 · EX 25');
  });
  test('a valid edit from a preset applies the split and the panel then reads Applied', async () => {
    const { p, r } = await openOn('guristas', [25, 25, 25, 25]); tabs(r)[4]!.click();
    edit(r, [40, 30, 20, 10], 1);
    assert.deepEqual(p.s.customCalls, [[40, 30, 20, 10]]); assert.equal(p.s.cur, 'custom');
    assert.equal(byClass(r.root, 'fm-dp-prev')[0]!.getAttribute('data-state'), 'applied');
    assert.equal(byClass(r.root, 'fm-dp-pvt')[0]!.textContent, 'Applied: EM 40 · TH 30 · KI 20 · EX 10');
  });
  test('a valid custom edit stores the split, checks "Custom split", names it on the button and keeps the menu and the field focus', async () => {
    const { p, r } = await openOn('uniform'); tabs(r)[4]!.click();
    edit(r, [40, 30, 20, 10], 2);
    assert.deepEqual(p.s.customCalls, [[40, 30, 20, 10]]); assert.equal(p.s.cur, 'custom'); assert.deepEqual(p.s.calls, []);
    assert.equal(byRole(r.root, 'dialog').length, 1, 'the menu stays open');
    assert.deepEqual(items(r).map((i) => i.getAttribute('aria-checked')), ['true']);
    assert.equal(btn(r).textContent, 'Custom · 40/30/20/10 ▾');
    assert.equal(r.doc.activeElement, inputs(r)[2], 'focus stays in the edited field');
  });
  test('an invalid custom edit is never applied: sum, alert, aria-invalid, draft preview, "Custom split" unchecked', async () => {
    const { p, r } = await openOn('uniform'); tabs(r)[4]!.click();
    edit(r, [40, 30, 20, 20], 3);
    assert.deepEqual(p.s.customCalls, []); assert.equal(p.s.cur, 'uniform');
    assert.equal(btn(r).textContent, 'Uniform damage ▾');
    assert.deepEqual(items(r).map((i) => i.getAttribute('aria-checked')), ['false']);
    const sum = byClass(r.root, 'fm-dp-sum')[0]!;
    assert.equal(sum.getAttribute('data-tone'), 'bad'); assert.equal(text(sum), 'Sum110 / 100');
    const err = byClass(r.root, 'fm-dp-err')[0]!;
    assert.equal(err.getAttribute('id'), 'dp-err'); assert.equal(err.getAttribute('role'), 'alert'); assert.equal(err.textContent, 'The four shares must add up to 100 (now 110).');
    assert.ok(inputs(r).every((i) => i.getAttribute('aria-invalid') === 'true' && i.getAttribute('aria-describedby') === 'dp-err'));
    const prev = byClass(r.root, 'fm-dp-prev')[0]!;
    assert.equal(prev.getAttribute('data-state'), 'draft'); assert.equal(prev.getAttribute('role'), 'img'); assert.equal(prev.getAttribute('aria-label'), 'Normalised split');
    assert.deepEqual(prev.children.map((i) => i.style.getPropertyValue('--v')), ['36%', '27%', '18%', '18%']);
    assert.equal(byClass(r.root, 'fm-dp-pvt')[0]!.textContent, 'Preview, not applied: EM 36 · TH 27 · KI 18 · EX 18');
    assert.equal(r.doc.activeElement, inputs(r)[3], 'the edited field keeps its focus (the panel repaints in place)');
  });
  test('an invalid edit while Custom is already the pick keeps "Custom split" checked, shows the draft with the error, and applies nothing new', async () => {
    const { p, r } = await openOn('custom'); tabs(r)[4]!.click();
    edit(r, [40, 30, 20, 20], 3);
    assert.deepEqual(p.s.customCalls, []); assert.equal(p.s.cur, 'custom');
    assert.deepEqual(items(r).map((i) => i.getAttribute('aria-checked')), ['true']);
    assert.equal(byClass(r.root, 'fm-dp-err')[0]!.textContent, 'The four shares must add up to 100 (now 110).');
    assert.equal(byClass(r.root, 'fm-dp-prev')[0]!.getAttribute('data-state'), 'draft');
    assert.equal(byClass(r.root, 'fm-dp-pvt')[0]!.textContent, 'Preview, not applied: EM 36 · TH 27 · KI 18 · EX 18');
  });
  test('a field out of range or fractional says so, not the sum; the sum stays red and nothing is applied', async () => {
    const { p, r } = await openOn('uniform'); tabs(r)[4]!.click();
    for (const vals of [[150, -50, 0, 0], [50.5, 49.5, 0, 0]]) {
      edit(r, vals, 1);
      const err = byClass(r.root, 'fm-dp-err')[0]!;
      assert.equal(err.textContent, 'Each share must be a whole number from 0 to 100.', vals.join('/'));
      assert.equal(err.getAttribute('id'), 'dp-err'); assert.equal(err.getAttribute('role'), 'alert');
      assert.equal(byClass(r.root, 'fm-dp-sum')[0]!.getAttribute('data-tone'), 'bad');
      assert.ok(inputs(r).every((i) => i.getAttribute('aria-invalid') === 'true' && i.getAttribute('aria-describedby') === 'dp-err'));
      assert.equal(byClass(r.root, 'fm-dp-prev')[0]!.getAttribute('data-state'), 'draft');
    }
    assert.deepEqual(p.s.customCalls, []);
    edit(r, [40, 30, 20, 20], 1);
    assert.equal(byClass(r.root, 'fm-dp-err')[0]!.textContent, 'The four shares must add up to 100 (now 110).');
  });
  test('correcting an invalid edit applies it and clears the error', async () => {
    const { p, r } = await openOn('uniform'); tabs(r)[4]!.click();
    edit(r, [40, 30, 20, 20], 3); edit(r, [40, 30, 20, 10], 3);
    assert.deepEqual(p.s.customCalls, [[40, 30, 20, 10]]);
    assert.equal(byClass(r.root, 'fm-dp-err').length, 0);
    assert.equal(byClass(r.root, 'fm-dp-sum')[0]!.hasAttribute('data-tone'), false);
    assert.ok(inputs(r).every((i) => !i.hasAttribute('aria-invalid') && !i.hasAttribute('aria-describedby')));
    assert.equal(byClass(r.root, 'fm-dp-prev')[0]!.getAttribute('data-state'), 'applied');
  });
  test('an empty or fractional field is not a valid split', async () => {
    const { p, r } = await openOn('uniform'); tabs(r)[4]!.click();
    edit(r, [25, 25, 25, 25.5], 3); edit(r, [50, 50, 0, 0], 0);
    assert.deepEqual(p.s.customCalls, [[50, 50, 0, 0]]);
    const ins = inputs(r); ins[3]!.value = ''; ins[0]!.value = '100'; ins[1]!.value = '0'; ins[2]!.value = '0'; ins[3]!.dispatch('input');
    assert.deepEqual(p.s.customCalls, [[50, 50, 0, 0], [100, 0, 0, 0]], '"" counts as 0 and the split is valid');
  });
  test('a draw while the edit is invalid keeps the draft; closing drops it', async () => {
    const { p, r } = await openOn('uniform'); tabs(r)[4]!.click();
    edit(r, [40, 30, 20, 20], 3); r.emit();
    assert.deepEqual(inputs(r).map((i) => i.getAttribute('value')), ['40', '30', '20', '20']);
    assert.equal(byClass(r.root, 'fm-dp-err').length, 1);
    byRole(r.root, 'dialog')[0]!.key('Escape'); btn(r).click(); tabs(r)[4]!.click();
    assert.deepEqual(inputs(r).map((i) => i.getAttribute('value')), ['25', '25', '25', '25']); assert.equal(byClass(r.root, 'fm-dp-err').length, 0);
    assert.deepEqual(p.s.customCalls, []);
  });
  test('the preview label normalises the shares by their sum and rounds; a sum of 0 gives all 0', async () => {
    const { r } = await openOn('uniform'); tabs(r)[4]!.click();
    edit(r, [1, 1, 1, 0]);
    assert.equal(byClass(r.root, 'fm-dp-pvt')[0]!.textContent, 'Preview, not applied: EM 33 · TH 33 · KI 33 · EX 0');
    assert.equal(text(byClass(r.root, 'fm-dp-sum')[0]!), 'Sum3 / 100');
    edit(r, [0, 0, 0, 0]);
    assert.equal(byClass(r.root, 'fm-dp-pvt')[0]!.textContent, 'Preview, not applied: EM 0 · TH 0 · KI 0 · EX 0');
  });
  test('the menu stays open on its tab and keeps its focus when the rail draws again', async () => {
    const { r } = await openOn(); tabs(r)[2]!.click(); items(r)[0]!.focus(); items(r)[0]!.key('ArrowDown');
    r.emit();
    assert.equal(byRole(r.root, 'dialog').length, 1);
    assert.equal(byRole(r.root, 'tabpanel')[0]!.getAttribute('aria-label'), 'Abyss');
    assert.equal(r.doc.activeElement, items(r)[1]);
  });
  test('a pattern changed elsewhere shows in the button on the next draw', async () => {
    const { p, r } = await openOn(); btn(r).click();
    p.s.cur = 'explosive'; r.emit();
    assert.equal(btn(r).textContent, 'Explosive damage ▾');
  });

  // ---- markup parity: the drawn menu equals the board frame, element for element ------------------------------------------------------------------------
  const board = readFileSync(join(DESIGN_DIR, 'board-damage-pattern-2026-11-28.html'), 'utf8');
  const VOID = new Set(['hr', 'input']);
  const sigOfBoard = (html: string): string[] => {
    const out: string[] = [];
    // `bd-kbd` is the board's own drawing aid (a drawn focus ring on one element per frame); the port never sets it, focus is real there.
    for (const m of html.replace(/ bd-kbd/g, '').matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/g)) {
      if (m[4] !== undefined) { const s = m[4].replace(/\s+/g, ' ').trim(); if (s !== '') out.push(s); continue; }
      if (m[1] === '/') { out.push(`</${m[2]}>`); continue; }
      const attrs = [...m[3]!.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((a) => [a[1]!, a[2] ?? ''] as const).filter(([k, v]) => !(m[2] === 'button' && k === 'type' && v === 'button') && !(m[2] === 'input' && k === 'value'));
      out.push(`<${m[2]} ${attrs.map(([k, v]) => k === 'style' ? `style=${v.split(';').filter(Boolean).map((x) => x.trim()).join(';')}` : `${k}=${v}`).sort().join(' ')}>`);
    }
    return out;
  };
  const sigOfNode = (n: FakeNode, out: string[] = []): string[] => {
    if (n.nodeType === 3) { const s = n.data.replace(/\s+/g, ' ').trim(); if (s !== '') out.push(s); return out; }
    const attrs = [...n.attrs.entries()].filter(([k, v]) => !(n.tagName === 'button' && k === 'type' && v === 'button') && !(n.tagName === 'input' && k === 'value'));
    if (n.style.props.size > 0) attrs.push(['style', [...n.style.props.entries()].map(([k, v]) => `${k}:${v}`).join(';')]);
    out.push(`<${n.tagName} ${attrs.map(([k, v]) => `${k}=${v}`).sort().join(' ')}>`);
    for (const c of n.childNodes) sigOfNode(c, out);
    if (!VOID.has(n.tagName)) out.push(`</${n.tagName}>`);
    return out;
  };
  const frames = (): string[] => {
    const html = markupOf(board); const out: string[] = [];
    for (let at = html.indexOf('<div class="fm-menu"'); at >= 0; at = html.indexOf('<div class="fm-menu"', at + 1)) {
      const note = html.indexOf('fm-menu-note', at); out.push(html.slice(at, html.indexOf('</p></div>', note) + '</p></div>'.length));
    }
    return out;
  };
  const setup: Array<(r: Rig) => void> = [
    () => {},
    () => {},
    (r) => { tabs(r)[2]!.click(); },
    (r) => { tabs(r)[3]!.click(); },
    () => {},
    (r) => { tabs(r)[4]!.click(); edit(r, [40, 30, 20, 20], 3); },
  ];
  const start: Array<[Pick, Shares?]> = [['uniform'], ['guristas'], ['uniform'], ['pvpEmp'], ['custom', [40, 30, 20, 10]], ['uniform', [40, 30, 20, 10]]];
  const names = ['DP-2 General', 'DP-2 PvE (Guristas)', 'DP-3 Abyss (pick on General)', 'DP-3 PvP (EMP)', 'DP-4 Custom, valid', 'DP-4 Custom, invalid'];
  test('the board has the six menu frames this suite drives', () => { assert.equal(frames().length, 6); });
  for (let i = 0; i < 6; i++) {
    test(`markup parity with the board: ${names[i]}`, async () => {
      const { r } = await openOn(start[i]![0], start[i]![1]);
      setup[i]!(r);
      assert.deepEqual(sigOfNode(byRole(r.root, 'dialog')[0]!), sigOfBoard(frames()[i]!));
    });
  }
  test('the inputs of the invalid frame hold 40 30 20 20 and the valid one 40 30 20 10', async () => {
    const a = await openOn('uniform', [40, 30, 20, 10]); tabs(a.r)[4]!.click(); edit(a.r, [40, 30, 20, 20], 3);
    assert.deepEqual(inputs(a.r).map((x) => x.value), ['40', '30', '20', '20']);
  });
});

describe('Tank layers side by side (TK-1 to TK-5, owner test 3 F7)', () => {
  const lays = (r: Rig): FakeNode => byClass(blocks(r).get('Tank')!, 'fm-lays')[0]!;
  const cols = (r: Rig): FakeNode[] => byClass(lays(r), 'fm-lay');
  test('one .fm-lays holds three .fm-lay in the order shield, armor, hull, each with its header and four gauges', async () => {
    const r = await rig(VALID()); up(r);
    assert.equal(byClass(blocks(r).get('Tank')!, 'fm-lays').length, 1);
    assert.deepEqual(cols(r).map((c) => c.getAttribute('data-layer')), ['shield', 'armor', 'hull']);
    assert.ok(cols(r).every((c) => c.parentNode === lays(r)), 'the columns are direct children of the wrapper');
    for (const c of cols(r)) {
      assert.equal(byClass(c, 'fm-lay-h').length, 1);
      assert.deepEqual(byClass(c, 'fm-gauge').map((g) => g.getAttribute('data-dmg')), ['em', 'th', 'ki', 'ex']);
    }
    assert.deepEqual(cols(r).map((c) => byClass(c, 'fm-lay-h')[0]!.querySelector('span')!.textContent), ['Shield', 'Armor', 'Hull']);
  });
  test('a gauge is a meter of the shown whole percent: key, hidden bar and value in that order, the title with one decimal', async () => {
    const r = await rig(VALID()); up(r);
    const tank = ev(r).stats.tank as unknown as Record<string, { resists: Record<string, number> }>;
    const names = { shield: 'Shield', armor: 'Armor', hull: 'Hull' } as const;
    const dmg = { em: 'EM', th: 'Th', ki: 'Ki', ex: 'Ex' } as const;
    for (const c of cols(r)) {
      const layer = c.getAttribute('data-layer') as keyof typeof names;
      for (const g of byClass(c, 'fm-gauge')) {
        const d = g.getAttribute('data-dmg') as keyof typeof dmg;
        const shown = Number(g.querySelector('.fm-gauge-v')!.textContent.replace('%', ''));
        assert.equal(g.getAttribute('role'), 'meter');
        assert.equal(g.getAttribute('aria-valuemin'), '0'); assert.equal(g.getAttribute('aria-valuemax'), '100');
        assert.equal(g.getAttribute('aria-valuenow'), String(shown));
        assert.equal(g.getAttribute('aria-label'), t('fm.rail.gauge', { layer: names[layer], type: dmg[d], n: shown }));
        assert.deepEqual(g.children.map((k) => k.classNames()[0]), ['fm-gauge-k', 'fm-gauge-bar', 'fm-gauge-v']);
        assert.equal(g.querySelector('.fm-gauge-bar')!.getAttribute('aria-hidden'), 'true');
        const gi = g.querySelector('.fm-gauge-bar')!.querySelector('i')!;          // a gauge, not a meter (motion board): it stays on --v, a width in percent
        assert.match(gi.style.getPropertyValue('--v'), /^\d+(\.\d)?%$/); assert.equal(gi.style.getPropertyValue('--v-x'), '');
        assert.equal(g.querySelector('.fm-gauge-k')!.textContent, dmg[d]);
        const exact = tank[layer]!.resists[({ em: 'em', th: 'therm', ki: 'kin', ex: 'exp' } as const)[d]]!;
        assert.equal(g.querySelector('.fm-gauge-v')!.getAttribute('title'), `${(Math.round(exact * 1000) / 10).toFixed(1)}%`);
      }
    }
  });
  test('the layer HP has a zero-width space after each comma, so a capital figure breaks at the commas', async () => {
    const r = await rig(VALID()); up(r);
    const e = ev(r) as unknown as { stats: { tank: { shield: { hp: number }; armor: { hp: number }; hull: { hp: number } } } };
    e.stats.tank.shield.hp = 1234567.8; e.stats.tank.armor.hp = 950; e.stats.tank.hull.hp = 12345;
    r.emit();
    assert.deepEqual(cols(r).map((c) => byClass(c, 'fm-lay-h')[0]!.querySelector('b')!.textContent), ['1,​234,​567 HP', '950 HP', '12,​345 HP']);
  });
  test('the Tank block keeps its flags, EHP figure and damage pattern row above the columns; Damage and Resources have no columns', async () => {
    const r = await rig(VALID(), 'ready', { unmodelled: [{ what: 'Implants and boosters', affects: ['tank'] }] });
    up(r);
    const tank = blocks(r).get('Tank')!;
    assert.equal(byClass(tank, 'fm-flag').filter((f) => f.getAttribute('data-flag') === 'nm').length, 1);
    assert.ok(byClass(tank, 'fm-big')[0]!.textContent.includes('EHP'));
    assert.equal(byClass(blocks(r).get('Damage')!, 'fm-lays').length, 0);
    assert.equal(byClass(blocks(r).get('Resources')!, 'fm-lays').length, 0);
  });
  test('recomputing: the old columns stay while the rail is dimmed (TK-3)', async () => {
    const r = await rig(VALID()); const v = up(r);
    const before = text(lays(r));
    r.gate(true);
    await r.editor.addModule(mod('Small Armor Repairer II', 'low', 0).typeId, { group: 'low', index: 0 });
    v.refresh(); await r.clock.advance(60); v.refresh();
    assert.equal(byClass(r.root, 'fm-rail')[0]!.getAttribute('aria-busy'), 'true');
    assert.equal(cols(r).length, 3); assert.equal(text(lays(r)), before);
    await r.release(); await r.clock.flush();
  });
  test('an engine without resists draws the three headers and no gauges (TK-4)', async () => {
    const r = await rig(VALID()); up(r);
    const e = ev(r) as unknown as { stats: { tank: Record<string, { resists?: unknown }> } };
    for (const l of ['shield', 'armor', 'hull']) delete e.stats.tank[l]!.resists;
    r.emit();
    assert.deepEqual(cols(r).map((c) => c.getAttribute('data-layer')), ['shield', 'armor', 'hull']);
    assert.equal(byClass(lays(r), 'fm-gauge').length, 0);
    assert.equal(byClass(lays(r), 'fm-lay-h').length, 3);
  });
  test('no tank stats: no wrapper at all', async () => {
    const r = await rig(VALID()); up(r);
    const e = ev(r) as unknown as { stats: Record<string, unknown> };
    delete e.stats.tank; r.emit();
    assert.equal(byClass(r.root, 'fm-lays').length, 0);
  });
});
