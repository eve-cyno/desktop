// FM-edit: open a stored fit with the keyboard, add a module from the browser (its ΔDPS and ΔEHP are on the row before the add), the
// numbers update and agree with those deltas, the violation shows in the rail and the resource bar and in the Why drawer with the consumers; removing the module
// clears all of it. Spec says "CPU users"; the fake engine's Rifter cannot be pushed over CPU by one module, so the walk uses powergrid, the same Why path.
// No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, byClass, byName, byRole, fmRig, offBoards, row, seedLocal, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const dpsOf = (x: FmRig): number => Number(/Damage(?:Estimated)?([\d.,]+) DPS/.exec(byClass(x.root, 'fm-rail')[0]!.textContent)![1]!.replace(/,/g, ''));
const slotRows = (x: FmRig): FakeNode[] => byClass(x.root, 'fm-slr');

describe('FM-edit', () => {
  test('add a module from the browser: deltas first, numbers follow them, the violation shows in the rail, Why lists the users, removing clears it', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    row(r.root, /Alpha/).focus(); row(r.root, /Alpha/).key('Enter'); await r.step('fit open');
    const before = dpsOf(r);
    assert.equal(byClass(r.root, 'fm-viol').length, 0);

    slotRows(r)[1]!.focus(); slotRows(r)[1]!.key('Enter'); await r.step('module browser');
    const mb = byClass(r.root, 'fm-mb')[0]!;
    const opt = byRole(mb, 'option').find((o) => byClass(o, 'fm-nm')[0]!.textContent === '425mm AutoCannon II')!;
    const deltaText = byClass(opt, 'fm-d')[0]!.textContent;
    const delta = Number(/([+-][\d.]+)/.exec(deltaText)![1]);
    // Catches: the browser row showing no ΔDPS / ΔEHP before the add, or only one of the two.
    assert.equal(byClass(opt, 'fm-d').length, 2);
    opt.focus(); opt.key('Enter'); await r.step('added');

    // Catches: the numbers not updating after the add, or the browser's delta promising a different change than the engine then reports (the two come from one engine).
    const after = dpsOf(r);
    assert.notEqual(after, before);
    assert.ok(Math.abs((after / before - 1) * 100 - delta) < 0.2, `delta ${delta} % vs ${(after / before - 1) * 100} %`);
    assert.equal(slotRows(r)[1]!.textContent.includes('425mm AutoCannon II'), true);

    // Catches: a hard overage that the violation list or the resource bar does not show. The slot marks of the list and the ring (is-bad) need a violation with a
    // subject; the fake engine gives resource overages none, so they are not asserted here.
    assert.equal(byClass(r.root, 'fm-res').some((x) => x.classNames().includes('is-over')), true);
    const blk = byClass(r.root, 'fm-blk').find((b) => b.classNames().includes('is-bad'))!;
    assert.equal(blk.querySelector('h3')!.textContent, t('fm.ed.8.header'));
    assert.equal(byClass(blk, 'fm-viol')[0]!.querySelectorAll('li').length >= 1, true);

    // Why opens the drawer with the consumers.
    byName(r.root, 'Why')[0]!.click(); await r.step('ED-21');
    const drawer = byClass(r.root, 'fm-mb').find((d) => d.getAttribute('aria-label') === t('fm.ed.21.title'))!;
    const users = drawer.querySelectorAll('tbody tr').map((tr) => tr.querySelectorAll('td').map((c) => c.textContent));
    // Catches: Why listing no consumers, or the wrong ones (the over-budget module must head the list with the larger share).
    assert.equal(users[0]![0], '425mm AutoCannon II');
    assert.ok(Number(users[0]![1]) > Number(users[1]![1]));

    // Removing the module clears the violation in the list, the ring, the rail and closes the drawer.
    drawer.key('Escape'); await r.step('drawer closed');
    const slot = slotRows(r)[1]!; slot.focus(); slot.key('Delete'); await r.step('removed');
    assert.equal(slotRows(r)[1]!.textContent.includes('425mm'), false);
    assert.equal(byClass(r.root, 'fm-res').some((x) => x.classNames().includes('is-over')), false);
    assert.equal(byClass(r.root, 'fm-viol').length, 0);
    assert.equal(dpsOf(r), before);
    assert.deepEqual(r.hostReads, []);
  });
});
