// FM-esi: character nodes from characters.list(), the first expand reads ESI once, the as-of time, a busy ESI keeps the last good list
// a character that must sign in again shows the re-authorise line and the others are unaffected, Retry recovers. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { CHARS, esiOk, esiRejects } from '../fakes.js';
import { FIT_A, FIT_B, FIT_C, btn, byClass, esiFitting, fmRig, nameOfRow, offBoards, row, treeItems, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const [A, B, C] = CHARS as [typeof CHARS[0], typeof CHARS[0], typeof CHARS[0]];
const esiCalls = (x: FmRig): number => x.rec.of('esi', 'get').length;
const owner = (x: FmRig, c: typeof A) => row(x.root, new RegExp(c.name));
const chip = (x: FmRig, c: typeof A): string | undefined => byClass(owner(x, c), 'fm-chip')[0]?.textContent;
const note = (x: FmRig, c: typeof A): string => byClass(owner(x, c), 'fm-note')[0]?.textContent ?? '';

describe('FM-esi', () => {
  test('character nodes, one read on first expand with its as-of, a busy ESI keeps the last list (LB-6), re-authorise (LB-5) hits one character only, Retry recovers', async () => {
    r = await fmRig({ esi: 'none' });
    const asOf = r.clock.now() - 2 * 60_000;                                   // the list is two minutes old: 11:58
    const good = esiOk([await esiFitting(r.engine, 11, FIT_A), await esiFitting(r.engine, 12, FIT_B), await esiFitting(r.engine, 13, FIT_C)], { lastModified: asOf });
    r.esi.script(A.id, good); r.esi.script(B.id, esiRejects('not_permitted')); r.esi.script(C.id, good);
    await r.step('started');
    // Catches: the nodes missing or in another order than characters.list(); a read happening before anyone opened a character.
    row(r.root, t('fm.tr.characters')).focus(); row(r.root, t('fm.tr.characters')).key('ArrowRight'); await r.step('characters open');
    assert.deepEqual(treeItems(r.root).map(nameOfRow).filter((n) => CHARS.some((c) => n.includes(c.name))).map((n) => n.split(' ·')[0]), CHARS.map((c) => c.name));
    assert.equal(esiCalls(r), 0);

    owner(r, A).focus(); owner(r, A).key('ArrowRight'); await r.step('A opened');
    // Catches: ESI read twice (expand and focus) or not at all.
    assert.equal(esiCalls(r), 1);
    // Catches: the node showing no count for a read character (line "name · n fittings").
    assert.equal(nameOfRow(owner(r, A)), t('fm.lb.9', { name: A.name, count: 3 }));
    // Catches: the as-of time missing or showing the time of the fetch instead of the age of the list.
    owner(r, A).focus(); await r.step('LB-9');
    assert.equal(byClass(owner(r, A), 'fm-tip')[0]!.textContent.includes(t('fm.lb.9.tip', { time: '11:58' })), true);

    owner(r, B).focus(); owner(r, B).key('ArrowRight'); await r.step('B opened');
    // Catches: the re-authorise line missing, or its fix hint ("Re-authorise it in Characters") lost; and B's failure leaking to A and C.
    assert.equal(chip(r, B)!.endsWith(t('fm.chip.reauth')), true);
    assert.equal(note(r, B), t('fm.lb.5') + t('fm.lb.5.act'));
    assert.equal(chip(r, A), undefined); assert.equal(chip(r, C), undefined);

    // the next read of A is refused as too busy; the last good list stays readable and the chip says so.
    r.esi.script(A.id, esiRejects('rate_limited'));
    owner(r, A).focus(); btn(byClass(owner(r, A), 'fm-tip')[0]!, t('fm.lb.9.act.refresh')).click(); await r.step('A busy');
    assert.equal(chip(r, A)!.endsWith(t('fm.chip.esiBusy')), true);
    assert.equal(note(r, A).startsWith(t('fm.lb.6', { time: '11:58', seconds: 0 }).split(' Next try')[0]!), true, note(r, A));
    assert.equal(r.app.state().fits, 3, 'the last good list is still in the library');
    // The fits are still there to open.
    await r.app.expand(`grp:owner:char:${A.id}:Frigate`); await r.step('group open');
    assert.equal(treeItems(r.root).map(nameOfRow).some((n) => /Alpha Rifter/.test(n)), true);

    // Retry: ESI answers again.
    r.esi.script(A.id, good);
    btn(owner(r, A), t('fm.lb.6.act.retry')).click(); await r.step('A retried');
    assert.equal(chip(r, A), undefined);
    assert.equal(nameOfRow(owner(r, A)), t('fm.lb.9', { name: A.name, count: 3 }));
    assert.deepEqual(r.hostReads, []);
  });
});
