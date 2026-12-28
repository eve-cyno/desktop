// FM-offline: with the network gone the status line says so, a community search ends in the offline state with Retry and keeps the local results,
// and the lists last read from the game stay readable and openable. Back online, Retry works and the line goes. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { CHARS, daOk, daRejects, esiOk, esiRejects, fixture } from '../fakes.js';
import { FIT_A, FIT_B, btn, byClass, esiFitting, fmRig, nameOfRow, offBoards, row, searchBox, type, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const A = CHARS[0]!;
const footers = (x: FmRig): string[] => byClass(x.root, 'fm-status').map((f) => f.children[1]!.textContent);

describe('FM-offline', () => {
  test('LB-10 on the status line, SR-8 with Retry and the local results kept, cached ESI lists readable; back online everything returns', async () => {
    r = await fmRig({ esi: 'none' });
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, FIT_A), await esiFitting(r.engine, 12, FIT_B)], { lastModified: r.clock.now() - 60_000 }));
    await r.step('online');
    row(r.root, t('fm.tr.characters')).focus(); row(r.root, t('fm.tr.characters')).key('ArrowRight'); await r.step('characters');
    await r.app.expand(`owner:char:${A.id}`); await r.step('A read');
    assert.equal(r.app.state().fits, 2);
    assert.equal(r.app.state().offline, false);
    assert.equal(footers(r).includes(t('fm.lb.10')), false);

    // The network goes: ESI and the data API are unreachable and the browser says offline.
    r.online.v = false;
    r.esi.scriptAll(esiRejects('unavailable'));
    r.dataapi.script('list_fits', daRejects('unavailable'));
    btn(r.root, t('fm.lb.refresh')).click(); await r.step('refresh offline');
    // Catches: the window looking healthy while offline (the user would think the lists are fresh).
    assert.equal(r.app.state().offline, true);
    assert.equal(footers(r)[0], t('fm.lb.10'));
    assert.equal(byClass(r.root, 'fm-status')[0]!.querySelector('.fm-dot')!.getAttribute('data-tone'), 'warn');
    // Catches: the cached lists vanishing when ESI cannot be reached (the status line promises "the fittings last read from the game").
    assert.equal(r.app.state().fits, 2);
    await r.app.expand(`grp:owner:char:${A.id}:Frigate`); await r.step('group open');
    const alpha = row(r.root, /Alpha Rifter/);
    alpha.focus(); alpha.key('Enter'); await r.step('cached fit opened');
    assert.equal(r.app.editorRow()!.name, 'Alpha Rifter');
    assert.equal(byClass(r.root, 'fm-slr').some((s) => s.textContent.includes('200mm AutoCannon II')), true);

    // a community search while offline.
    const box = searchBox(r.root); box.focus(); type(box, 'alpha'); await r.step('typed'); box.key('Enter'); await r.step('SR-8');
    const msg = byClass(r.root, 'fm-msg').find((m) => m.textContent.includes(t('fm.sr.8')))!;
    // Catches: an offline community search showing "Nothing found" instead of the real reason, or dropping the local results.
    assert.ok(msg, 'SR-8 is shown');
    assert.equal(byClass(r.root, 'fm-srr').some((n) => /Alpha Rifter/.test(nameOfRow(n) || n.textContent)), true);
    const searched = r.rec.of('dataapi', 'call').length;

    // Back online: Retry searches again and the offline line goes after the next refresh.
    r.online.v = true; r.dataapi.script('list_fits', daOk(fixture('dataapi/list_fits.ok.json').result));
    r.esi.scriptAll(esiOk([await esiFitting(r.engine, 11, FIT_A), await esiFitting(r.engine, 12, FIT_B)], { lastModified: r.clock.now() }));
    btn(msg, t('fm.sr.8.act.retry')).click(); await r.step('SR-8 retry');
    // Catches: Retry doing nothing (no new request) or the offline state staying after a good answer.
    assert.equal(r.rec.of('dataapi', 'call').length, searched + 1);
    assert.equal(byClass(r.root, 'fm-msg').some((m) => m.textContent.includes(t('fm.sr.8'))), false);
    type(box, ''); box.key('Escape'); await r.step('search cleared');
    btn(r.root, t('fm.lb.refresh')).click(); await r.step('refresh online');
    assert.equal(r.app.state().offline, false);
    assert.equal(footers(r).includes(t('fm.lb.10')), false);
  });
});
