// FM-search (attribution included): typing searches the library at once and never asks the community; Enter asks it; the fm.sr.4 quota
// pause counts down and its text is the only place "Settings > AI" may appear; opening a community result shows its attribution before the copy is read; Save to Local
// keeps the copy with its attribution; Copy EFT copies plain EFT and Copy attribution copies the attribution line. No AI Chat; services present, never called.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { resetRecord } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { daOk } from '../fakes.js';
import { FIT_A, FIT_B, btn, byClass, communityCopy, fmRig, offBoards, row, searchBox, seedLocal, type, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const calls = (x: FmRig, tool: string): number => x.rec.of('dataapi', 'call').filter((c) => (c.args as { tool: string }).tool === tool).length;
const results = (x: FmRig) => byClass(x.root, 'fm-srr');
const nm = (n: { querySelector(s: string): { textContent: string } | null }): string => n.querySelector('.fm-nm')?.textContent ?? '';
const preview = (x: FmRig) => byClass(x.root, 'fm-ed-pane').find((p) => p.getAttribute('aria-label') === t('fm.sr.11.pane'))!;

describe('FM-search', () => {
  test('local results at once, community on Enter only, the preview carries the attribution, Save to Local keeps the copy', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await r.step('seeded');
    const box = searchBox(r.root); box.focus();
    type(box, 'alpha'); await r.step('typing');
    // Catches: typing asking the community (a request per keystroke; community search is explicit).
    assert.equal(calls(r, 'list_fits'), 0);
    // Catches: local results waiting for the network or missing the fit by name.
    assert.equal(results(r).some((n) => /Alpha Rifter/.test(nm(n))), true);

    box.key('Enter'); await r.step('Enter');
    // Catches: Enter not reaching the data API, or reaching it twice.
    assert.equal(calls(r, 'list_fits'), 1);
    const names = results(r).map(nm);
    assert.equal(names.some((n) => /Synthetic Gila Alpha/.test(n)), true, names.join(' | '));
    assert.equal(names.some((n) => /Alpha Rifter/.test(n)), true, 'the local results stay when the community answers');

    r.dataapi.script('get_fits', daOk(communityCopy('fx-gila-001', FIT_B, { name: 'Synthetic Gila Alpha' })));
    results(r).find((n) => /Synthetic Gila Alpha/.test(nm(n)))!.click(); await r.step('SR-11');
    // Catches: the preview without its attribution (source, author, licence) or without the copyable URL.
    const foot = byClass(preview(r), 'fm-attr')[0]!;
    assert.equal(foot.children[0]!.textContent, 'Source: Fixture Workbench · by Fixture Author One · Test License 1.0');
    assert.equal(byClass(foot, 'fm-url')[0]!.textContent, 'https://example.invalid/workbench/fx-gila-001');
    assert.equal(r.root.querySelectorAll('a').length, 0, 'the URL is text, not a link (spec 26.10)');

    const before = r.app.state().fits;
    btn(preview(r), t('fm.sr.11.act.saveLocal')).click(); await r.step('saved');
    // Catches: Save to Local dropping the copy, or the copy losing its author and licence on the way into the library.
    assert.equal(r.app.state().fits, before + 1);
    type(box, ''); box.key('Escape'); await r.step('search cleared');
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.step('Local open');
    const mine = row(r.root, /Synthetic Gila Alpha/);
    mine.focus(); mine.key('Enter'); await r.step('opened copy');
    assert.equal(r.app.editorRow()!.provenance.author, 'Fixture Author One');
    assert.equal(r.app.editorRow()!.provenance.license, 'Test License 1.0');
    assert.equal(byClass(r.root, 'fm-attr').length, 1, 'the editor shows the attribution of a saved community copy (ED-19)');
    assert.deepEqual(r.hostReads, []);
  });

  test('SR-4: the quota pause counts down in the community group; "Settings > AI" is on this screen and only in this sentence', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A);
    r.dataapi.script('list_fits', daOk({ ok: false, reason: 'quota', retryAfterSec: 30, message: 'quota' } as never));
    const box = searchBox(r.root); box.focus(); type(box, 'alpha'); await r.step('typed'); box.key('Enter'); await r.step('SR-4');
    const msg = byClass(r.root, 'fm-msg').find((m) => m.textContent.includes('Settings > AI'))!;
    // Catches: the pause text with a wrong second count, or the data-key hint lost (it is how a person lifts the limit).
    assert.equal(msg.textContent, t('fm.sr.4', { seconds: 30 }));
    assert.equal(byClass(r.root, 'fm-chip').some((c) => c.textContent.endsWith(t('fm.chip.communityPaused', { seconds: 30 }))), true);
    // Catches: the countdown frozen (the user would wait for a pause that already ended).
    await r.clock.advance(5000); await r.step('SR-4 later');
    assert.equal(byClass(r.root, 'fm-msg').find((m) => m.textContent.includes('Settings > AI'))!.textContent, t('fm.sr.4', { seconds: 25 }));
    // Local results are still there during the pause.
    assert.equal(results(r).some((n) => /Alpha Rifter/.test(nm(n))), true);
  });

  test('Copy EFT of a community fit copies plain EFT; EX-7 offers Copy attribution, which copies the attribution line', async () => {
    r = await fmRig({ granted: [] });
    const box = searchBox(r.root); box.focus(); type(box, 'gila'); await r.step('typed'); box.key('Enter'); await r.step('community');
    r.dataapi.script('get_fits', daOk(communityCopy('fx-gila-001', FIT_B, { name: 'Synthetic Gila Alpha' })));
    results(r).find((n) => /Synthetic Gila Alpha/.test(nm(n)))!.click(); await r.step('SR-11');
    btn(preview(r), t('fm.sr.11.act.copyEft')).click(); await r.step('copied');
    // Catches: attribution text mixed into the EFT (it would break the paste into the game), or nothing copied.
    assert.equal(r.copied.length, 1);
    assert.match(r.copied[0]!, /^\[Rifter, /);
    assert.doesNotMatch(r.copied[0]!, /Fixture Author One|Test License|example\.invalid/);
    const toast = byClass(r.root, 'fm-toast')[0]!;
    assert.equal(toast.textContent.includes(t('fm.ex.7', { name: 'Synthetic Gila Alpha' })), true);
    btn(toast, t('fm.ex.7.act.copyAttribution')).click(); await r.step('attribution copied');
    // Catches: Copy attribution copying nothing, or a line without author, licence or source.
    assert.equal(r.copied.length, 2);
    for (const part of ['Fixture Author One', 'Test License 1.0', 'Fixture Workbench']) assert.equal(r.copied[1]!.includes(part), true, part);
  });
});
