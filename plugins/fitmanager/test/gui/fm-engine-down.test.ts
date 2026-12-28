// FM-engine-down: the engine stops while a fit is open. The rail says so (an alert), the status line says stopped, editing still works
// (the slot list changes, the fit is saved), Try again while it is still down changes nothing, and once it is back Try again brings the numbers back.
// No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, btn, byClass, fmRig, offBoards, row, seedLocal, type FmRig, until } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const rail = (x: FmRig): FakeNode => byClass(x.root, 'fm-rail-pane')[0]!;
const slotRows = (x: FmRig): FakeNode[] => byClass(x.root, 'fm-slr');
const footer = (x: FmRig): string => byClass(x.root, 'fm-status')[0]!.textContent;

describe('FM-engine-down', () => {
  test('stopped: ED-4 and ST-1; editing works; Try again fails while down and recovers when the engine is back', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('opened');
    row(r.root, /Alpha/).focus(); row(r.root, /Alpha/).key('Enter'); await r.step('fit open');
    assert.equal(byClass(rail(r), 'fm-blk').length > 0, true);
    assert.equal(footer(r).includes(t('fm.st.demo')), true, 'the fake engine of the rig is a demo: ST-1 says so in place of ready (review #11)');

    r.engine.kill(); await r.step('engine killed');
    // Catches: the rail keeping the last numbers as if they were current, or showing no reason (it is an alert).
    const msg = byClass(rail(r), 'fm-msg')[0]!;
    assert.equal(msg.getAttribute('role'), 'alert'); assert.equal(msg.getAttribute('data-tone'), 'bad');
    assert.equal(msg.querySelector('p')!.textContent.trim(), t('fm.ed.4'));
    assert.equal(byClass(rail(r), 'fm-blk').length, 0);
    // Catches: the status line still saying the engine is ready.
    assert.equal(footer(r).includes(t('fm.st.1.engine.stopped')), true);
    assert.equal(byClass(r.root, 'fm-status')[0]!.querySelector('.fm-dot')!.getAttribute('data-tone'), 'bad');

    // Editing still works with no engine: remove the afterburner, the list and the saved fit change.
    const mid = slotRows(r).find((s) => s.textContent.includes('1MN Afterburner II'))!;
    mid.focus(); mid.key('Delete'); await r.step('edited while down');
    // Catches: an edit being refused or lost when the engine is down (the engine-stopped text promises "Editing still works").
    assert.equal(slotRows(r).some((s) => s.textContent.includes('1MN Afterburner II')), false);
    assert.equal(byClass(rail(r), 'fm-msg')[0]!.getAttribute('role'), 'alert');

    // Try again while it is still down: asks the engine once, stays stopped.
    const asked = r.engine.infos();
    btn(rail(r), t('fm.ed.4.act.retry')).click(); await r.step('retry while down');
    assert.equal(r.engine.infos(), asked + 1);
    assert.equal(byClass(rail(r), 'fm-msg')[0]!.querySelector('p')!.textContent.trim(), t('fm.ed.4'));

    // The engine is back: Try again recovers and the numbers return for the edited fit.
    r.engine.revive();
    btn(rail(r), t('fm.ed.4.act.retry')).click(); await r.step('retry when back');
    // Catches: Try again reaching the engine but the rail staying blank or on "Updating stats" until the next edit (the rail is mounted before the editor exists,
    // so its engine-state handler runs before the editor starts the evaluation).
    assert.equal(byClass(rail(r), 'fm-msg').length, 0);
    assert.equal(byClass(rail(r), 'fm-blk').length > 0, true);
    assert.equal(footer(r).includes(t('fm.st.demo')), true);
    assert.equal(/CPU(\d+) \/ 200/.exec(rail(r).textContent)![1], '36', 'numbers are of the edited fit: 56 tf with the afterburner, 36 tf without');
    assert.deepEqual(r.hostReads, []);
  });
});
