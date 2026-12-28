// The no-AI DOM scan: with AI Chat absent no screen of the window holds an AI word, an AI element or the Ask field or the dock.
// The scan (test/rig.ts scanNoAi) reads every text node, accessible name, placeholder, tooltip, class and data attribute. This file walks the window through its states
// (first run, every Import step, the tree with every ESI state, offline, the editor with engine states and violations, Why, the module browser, Compare, every search
// search state, the community preview, the dialogs) and scans each one; the FM-* scenarios scan their steps as well (rig.step). The only text allowed to name
// "Settings > AI" is the host page name inside the search states fm.sr.4, fm.sr.6 and fm.sr.7; this file checks that those three are the ONLY states where it appears.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { CHARS, daOk, daRejects, esiOk, esiRejects, esiStatus, fixture } from '../fakes.js';
import { FIT_A, FIT_B, FIT_C, btn, byClass, byName, byRole, communityCopy, dialogOf, eftFixture, esiFitting, fmRig, offBoards, row, scanNoAi, searchBox, seedLocal, settingsAiTexts, type, type FmRig, until } from '../rig.js';
import { asDoc, asEl, override, rig, seed } from './shellrig.js';
import { mount } from '../../src/pages/shell-view.js';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { App } from '../../src/app/app.js';
import { initialForm, policyOf } from '../../src/logic/solver.js';
import type { EngineFit, Evaluation, FitSolveResult, SolveParams } from '../../src/engine/types.js';
import { createFakeEngine } from '../../src/engine/fake.js';
import { mount as mountBatch, type BatchHooks } from '../../src/pages/batch-view.js';
import { mount as mountSolver, type SolverHooks } from '../../src/pages/solver-view.js';
import type { BatchSource, HullRef } from '../../src/logic/batch.js';
import type { FlyColumn } from '../../src/logic/flyas.js';
import { FIT as BFIT, result as bresult, runnerOver, solved } from '../batchrig.js';
import { makeHostStore } from '../harness.js';
import { BANNED_IDS, BANNED_TEXTS, SCOPE_OFFENCES, scopeOffences, takeScopeOffences } from '../scope.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
const open: FmRig[] = [];
afterEach(() => { for (const x of open.splice(0)) x.done(); });
/** Every rig of this file is the SHIPPED build's window: the engine is not the demo engine (its demo-engine notices are development-only), so the scope scan below runs with `release`. */
const mk = async (o: Parameters<typeof fmRig>[0] = {}): Promise<FmRig> => { const x = await fmRig({ release: true, ...o }); open.push(x); return x; };

/**
 * "Pick a ship" is the title of the hull picker and nowhere else. Every node that carries exactly this text, as its own text or as an accessible name or tooltip,
 * must sit inside the dialog labelled with it. Returns the places that do not.
 */
function pickShipOutside(root: object): string[] {
  const title = t('fm.mn.10.title');
  const bad: string[] = [];
  const walk = (n: FakeNode): void => {
    for (const c of n.children) {
      const own = c.childNodes.filter((k) => k.nodeType === 3).map((k) => k.data).join('').trim();
      const named = ['aria-label', 'title', 'placeholder', 'alt'].some((a) => c.getAttribute(a)?.trim() === title);
      if ((own === title || named) && c.closest('[role="dialog"]')?.getAttribute('aria-label') !== title) bad.push(`<${c.tagName}> "${title}" outside the hull picker`);
      walk(c);
    }
  };
  walk(root as FakeNode);
  return bad;
}

/** One visited state: scan it, and note whether it names the host page. */
const hits = new Map<string, string[]>();
async function visit(x: FmRig, label: string): Promise<void> {
  await x.step(label);                                  // settles, then scans; throws with the offences
  assert.deepEqual(scopeOffences(x.root, { release: true }), [], `${label}: no L7/L8 or development-only element, text or id`);
  assert.deepEqual(pickShipOutside(x.root), [], `${label}: "Pick a ship" only in the hull picker`);
  const h = settingsAiTexts(x.root);
  if (h.length > 0) hits.set(label, h);
  // With AI Chat absent nothing is drawn for the dock or the Ask field. The only text input in the main window is the search box.
  const fields = x.root.descendants().filter((n) => (n.tagName === 'input' && !['radio', 'checkbox'].includes(n.getAttribute('type') ?? '')) || n.tagName === 'textarea');
  const outside = fields.filter((n) => n.closest('[role="dialog"]') === null && n.closest('[role="alertdialog"]') === null && n.closest('.fm-mb') === null && n.closest('.fm-tag-add') === null);   // the module browser and the dialogs have their own fields; the tag field of an open fit is a second text field of the editor
  assert.deepEqual(outside.map((n) => n.getAttribute('type') ?? n.tagName), ['search'], `${label}: only the search box takes text outside dialogs and the module browser`);
}

describe('no AI text, element or field in any state (24.5, 24.6; DK-0 and AQ-3 draw nothing)', () => {
  test('the scan itself finds what it must: a planted AI word, an AI class, an Ask field, and "Settings > AI" outside SR-4, SR-6, SR-7', async () => {
    const x = await mk({ granted: [] });
    const planted = (build: (n: FakeNode) => void): string[] => { const d = x.doc.createElement('div'); build(d); x.root.appendChild(d); const bad = scanNoAi(x.root); d.remove(); return bad; };
    // Catches: a scan that cannot fail (the whole file would then prove nothing).
    assert.ok(planted((d) => { d.textContent = 'Ask AI about this fit'; }).length > 0);
    assert.ok(planted((d) => { d.textContent = 'Ask the assistant'; }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('class', 'fm-dock'); }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('aria-label', 'Powered by Claude'); }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('placeholder', 'Ask AI'); }).length > 0);
    assert.ok(planted((d) => { d.textContent = 'Open Settings > AI to continue'; }).length > 0);
    // The ask and proposal vocabulary stays banned while AI Chat is absent: each phrase, the word Proposal(s), their classes, the share/proposal data attributes.
    for (const phrase of ['Stop sharing', 'Share until Fit manager closes', 'Checking the proposal', 'Accept as draft', 'No proposals', 'Older proposals were removed', 'Out of date: the fit it was based on changed', 'Keep open', 'Go on without an answer', 'Select fits in the library, or open one, to ask about them', 'Shown in the dock']) {
      assert.ok(planted((d) => { d.textContent = phrase; }).length > 0, `phrase: ${phrase}`);
    }
    assert.ok(planted((d) => { d.textContent = 'Proposal'; }).length > 0);
    assert.ok(planted((d) => { d.textContent = 'Two Proposals'; }).length > 0);
    for (const cls of ['fm-dock', 'fm-dkg', 'fm-dkg-row', 'fm-dk', 'fm-dk-x', 'fm-ask', 'fm-aq', 'fm-aq-x', 'fm-share', 'fm-share-x']) {
      assert.ok(planted((d) => { d.setAttribute('class', cls); }).length > 0, `class: ${cls}`);
    }
    assert.ok(planted((d) => { d.setAttribute('data-share', '1'); }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('data-proposal-id', 'x'); }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('data-x', 'shared'); }).length > 0);
    assert.deepEqual(planted((d) => { d.setAttribute('class', 'fm-sharp fm-asterisk-not fm-shared fm-dkx fm-aqua'); }), [], 'near-miss classes pass');
    assert.deepEqual(planted((d) => { d.textContent = t('fm.sr.6'); }), []);
    assert.deepEqual(planted((d) => { d.textContent = t('fm.sr.4', { seconds: 12 }); }), []);
    assert.deepEqual(planted((d) => { d.textContent = 'Rail, chair and air are fine words'; }), []);
  });

  test('first run, the whole Import path, the restore dialog', async () => {
    const x = await mk({ granted: [] });
    await visit(x, 'LB-1');
    btn(x.root, t('fm.lb.empty.act.paste')).click(); await visit(x, 'IM-1');
    type(dialogOf(x.root)!.querySelector('textarea')!, 'Gila with two launchers'); btn(dialogOf(x.root)!, t('fm.im.1.act.read')).click(); await visit(x, 'IM-7');
    type(dialogOf(x.root)!.querySelector('textarea')!, FIT_A + '\n\n' + FIT_B); btn(dialogOf(x.root)!, t('fm.im.1.act.read')).click();
    await until(() => x.app.state().importDialog.kind === 'preview'); await visit(x, 'IM-8');
    btn(dialogOf(x.root)!, t('fm.im.9.act.back')).click(); await visit(x, 'IM-1 again');
    btn(dialogOf(x.root)!, t('fm.im.1.act.read')).click(); await until(() => x.app.state().importDialog.kind === 'preview');
    byClass(dialogOf(x.root)!, 'fm-seg')[0]!.querySelectorAll('input')[2]!.dispatch('change'); await visit(x, 'IM-9 Local');
    btn(dialogOf(x.root)!, t('fm.im.9.act.import')).click(); await until(() => x.app.state().importDialog.kind === 'closed'); await visit(x, 'IM-12');
    x.app.stop();
    const y = await mk({ granted: [] });
    await visit(y, 'LB-1 after restart (not empty any more)');
    await y.app.deleteRows((await (async () => { await y.app.expand('root:local'); await y.app.expand('folder:@unfiled'); return y.app.tree()!.flatten().flatMap((f) => (f.node?.row ? [f.node.row.id] : [])); })()));
    await visit(y, 'LB-1 again');
    btn(y.root, t('fm.lb.empty.act.restore')).click(); await visit(y, 'EX-6');
  });

  test('the tree: no characters, every ESI state, offline, a collection with LB-11, Local with drafts', async () => {
    const five = [...CHARS, { id: 9990004, name: 'Fixture Pilot D' }, { id: 9990005, name: 'Fixture Pilot E' }];
    const x = await mk({ granted: five, esi: 'none' });
    const good = esiOk([await esiFitting(x.engine, 11, FIT_A)], { lastModified: x.clock.now() - 60_000 });
    x.esi.script(five[0]!.id, good); x.esi.script(five[1]!.id, esiRejects('not_permitted')); x.esi.script(five[2]!.id, esiRejects('rate_limited'));
    x.esi.script(five[3]!.id, esiStatus(403)); x.esi.script(five[4]!.id, esiOk([]));
    await visit(x, 'LB-2..LB-4 tree');
    row(x.root, t('fm.tr.characters')).focus(); row(x.root, t('fm.tr.characters')).key('ArrowRight'); await visit(x, 'characters, not read');
    for (const c of five) await x.app.expand(`owner:char:${c.id}`);
    await visit(x, 'LB-5 .. LB-9 owners');
    row(x.root, new RegExp(five[0]!.name)).focus(); await visit(x, 'LB-9 tip');
    x.esi.script(five[0]!.id, esiRejects('rate_limited')); await x.app.refreshCharacter(five[0]!.id); await visit(x, 'LB-6 with the last list');
    x.online.v = false; x.esi.scriptAll(esiRejects('unavailable')); await x.app.refreshAll(); await visit(x, 'LB-10');
    x.online.v = true;
    x.files.queueOpen(eftFixture('doctrine-40.eft')); btn(x.root, t('fm.shell.import')).click(); await visit(x, 'IM-1');
    await x.files.click(async () => { btn(dialogOf(x.root)!, t('fm.im.1.act.openFile')).click(); });
    await until(() => x.app.state().importDialog.kind === 'preview'); await visit(x, 'IM-8 doctrine');
    byClass(dialogOf(x.root)!, 'fm-seg')[0]!.querySelectorAll('input')[0]!.dispatch('change');
    type(dialogOf(x.root)!.querySelector('input[maxlength="60"]')!, 'Corp doctrines'); btn(dialogOf(x.root)!, t('fm.im.9.act.import')).click();
    await until(() => x.app.state().importDialog.kind === 'closed'); await visit(x, 'IM-12 corporation');
    await x.app.expand('root:corporation'); const coll = row(x.root, 'Corp doctrines'); coll.focus(); await visit(x, 'LB-11');
    await seedLocal(x, FIT_B, FIT_C); await x.app.expand('root:local'); await x.app.expand('folder:@unfiled'); await visit(x, 'Local');
  });

  test('the editor: ED-1, engine states ED-2 and ED-4 and ED-5, a violation, Why, the module browser, Compare', async () => {
    const x = await mk({ granted: [] }); await seedLocal(x, FIT_A, FIT_B);
    await x.app.expand('root:local'); await x.app.expand('folder:@unfiled');
    await visit(x, 'ED-1');
    row(x.root, /Alpha/).focus(); row(x.root, /Alpha/).key('Enter'); await visit(x, 'editor, numbers');
    x.engine.setState('starting'); await visit(x, 'ED-2');
    x.engine.setState('absent'); await visit(x, 'ED-5');
    x.engine.kill(); await visit(x, 'ED-4');
    x.engine.revive(); btn(byClass(x.root, 'fm-rail-pane')[0]!, t('fm.ed.4.act.retry')).click(); await visit(x, 'recovered');
    const slots = byClass(x.root, 'fm-slr'); slots[1]!.focus(); slots[1]!.key('Enter'); await visit(x, 'ED-22 browser');
    const big = byRole(byClass(x.root, 'fm-mb')[0]!, 'option').find((o) => byClass(o, 'fm-nm')[0]!.textContent === '425mm AutoCannon II')!; big.focus(); big.key('Enter'); await visit(x, 'ED-8 violation');
    byName(x.root, 'Why')[0]!.click(); await visit(x, 'ED-21 Why');
    row(x.root, /Alpha/).focus(); row(x.root, /Alpha/).key(' '); row(x.root, /Bravo/).focus(); row(x.root, /Bravo/).key(' ');
    byClass(x.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!.click(); await visit(x, 'Compare');
    x.app.clearPicks(); await visit(x, 'CP-1 after clearing');
  });

  test('every search state SR-1 to SR-12, the community preview and EX-7; "Settings > AI" appears in SR-4, SR-6 and SR-7 only', async () => {
    const x = await mk({ granted: [] }); await seedLocal(x, FIT_A);
    const box = searchBox(x.root); box.focus();
    const ask = async (label: string, q: string): Promise<void> => { await x.clock.advance(120_000); type(box, q); await x.step(`${label} typed`); box.key('Enter'); await visit(x, label); };
    type(box, 'alpha'); await visit(x, 'SR-1 local');
    x.dataapi.script('list_fits', daOk({ ok: false, reason: 'key_required', message: 'm' } as never)); await ask('SR-6', 'alpha one');
    x.dataapi.script('list_fits', daOk({ ok: false, reason: 'key_rejected', message: 'm' } as never)); await ask('SR-7', 'alpha two');
    x.dataapi.script('list_fits', daRejects('rate_limited')); await ask('SR-5', 'alpha three');
    x.dataapi.script('list_fits', daRejects('unavailable')); await ask('SR-8', 'alpha four');
    x.dataapi.script('list_fits', daOk(fixture('dataapi/list_fits.empty.json').result)); await ask('SR-3', 'nothing like this');
    x.dataapi.script('list_fits', daOk(fixture('dataapi/list_fits.ok.json').result)); await ask('SR-9 results', 'gila');
    x.dataapi.script('get_fits', daOk(communityCopy('fx-gila-001', FIT_B)));
    byClass(x.root, 'fm-srr').find((n) => /Synthetic Gila Alpha/.test(n.textContent))!.click(); await visit(x, 'SR-11 preview');
    btn(byClass(x.root, 'fm-ed-pane').find((p) => p.getAttribute('aria-label') === t('fm.sr.11.pane'))!, t('fm.sr.11.act.copyEft')).click(); await visit(x, 'EX-7');
    x.settings.set('communitySearch', false); await ask('SR-12', 'alpha five');
    x.settings.set('communitySearch', true);
    x.dataapi.script('list_fits', daOk({ ok: false, reason: 'quota', retryAfterSec: 30, message: 'm' } as never)); await ask('SR-4', 'alpha six');
    // Catches: the allow-list drifting (an AI hint added to another message) or one of the three texts losing its host page name.
    assert.deepEqual([...hits.keys()].sort(), ['SR-4', 'SR-6', 'SR-7']);
  });

  test('the banner and failure states a real run passes too fast to hold: LB-19, LB-20, LB-21, ST-3, LB-10', async () => {
    const x = await rig(); await seed(x, FIT_A);
    const states = {
      'LB-19': { full: { text: t('fm.lb.19.standin', { used: 212 }), action: t('fm.lb.19.act.backup') } },
      'LB-20': { library: { kind: 'failed' as const, text: t('fm.lb.20') } },
      'LB-21': { reminder: { text: t('fm.lb.21', { days: 16 }), backup: t('fm.lb.21.act.backup'), later: t('fm.lb.21.act.later') } },
      'ST-3 and LB-10': { backend: 'standin' as const, offline: true },
    };
    for (const [label, patch] of Object.entries(states)) {
      resetRecord();
      const y = await rig(); const app = override(y.app, patch); mount(asDoc(y.doc), asEl(y.root), app, y.env);
      // Catches: a banner or failure text that mentions AI (the scan reads text, names, classes and attributes).
      assert.deepEqual(scanNoAi(y.root), [], label);
      assert.deepEqual(settingsAiTexts(y.root), [], label);
    }
    void x;
  });
});

// ---- the scope scan: the solver release draws nothing of the AI hub or Save to game and nothing development-only -----------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..', '..', '..');          // build/test/gui -> the plugin root
const files = (dir: string, ext: RegExp): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p, ext) : ext.test(f) ? [p] : []; });

/** The window of the shipped build with a character shown (the Skills choice stands in, as in shell-menus.test.ts): the Fix, Downgrade and Convert entries exist. */
async function shownRig(): Promise<{ x: FmRig; app: App }> {
  const x = await mk({ mountShell: false, start: false });
  const real = x.app.skills();
  const source = Object.create(real) as typeof real;
  source.shown = () => ({ kind: 'character', characterId: 9990001 });
  source.inputFor = () => ({ kind: 'allV' });
  const app = new Proxy(x.app, { get: (t0, key, recv) => (key === 'skills' ? () => source : Reflect.get(t0, key, recv)) }) as App;
  mount(asDoc(x.doc), asEl(x.root), app, { clock: x.clock, copyText: () => true });
  await app.start(); await x.settle();
  await seedLocal(x, FIT_A); await app.expand('root:local'); await app.expand('folder:@unfiled'); await x.settle();
  return { x, app };
}

describe('scope scan: no L8 machinery (scope id, host call name, L8 class or data attribute); nothing development-only in the release window', () => {
  test('the scan finds what it must: the L8 scope and host call names, an L8 class, id and data attribute, and the development-only Demo flag in a release scan only', async () => {
    const x = await mk({ granted: [] });
    const planted = (build: (n: FakeNode) => void, o: { release?: boolean } = { release: true }): string[] => { const d = x.doc.createElement('div'); build(d); x.root.appendChild(d); const bad = scopeOffences(x.root, o); d.remove(); return bad; };
    const before = SCOPE_OFFENCES.length;
    // Catches: a scan that cannot fail (the whole block would then prove nothing).
    // the Save to game texts are drawn (the dialog is in the window); the scope id and the host call names never are.
    for (const text of [t('fm.sg.1.title'), t('fm.lb.24.title'), t('fm.sg.2')]) assert.deepEqual(planted((d) => { d.textContent = text; }), [], text);
    assert.deepEqual(planted((d) => { d.setAttribute('aria-label', t('fm.sg.1.title')); }), []);
    assert.ok(planted((d) => { d.textContent = 'esi-fittings.write_fittings.v1'; }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('aria-label', 'deleteFitting'); }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('title', 'esi-fittings.write_fittings.v1'); }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('data-command', 'esi.saveFitting'); }).length > 0);
    // the Ask field is drawn (the scope scan no longer bans it; scanNoAi still does while AI Chat is absent)
    assert.deepEqual(planted((d) => { d.setAttribute('class', 'fm-ask'); d.textContent = 'Ask about these fits'; }), []);
    assert.ok(planted((d) => { d.setAttribute('class', 'fm-sg-dialog'); }).length > 0);
    assert.ok(planted((d) => { d.setAttribute('data-sg', 'on'); }).length > 0, 'the data-* branch');
    // the dock is drawn (the scope scan no longer bans it; scanNoAi still does while AI Chat is absent)
    assert.deepEqual(planted((d) => { d.setAttribute('class', 'fm-dock'); d.textContent = 'Proposals'; }), []);
    assert.ok(planted((d) => { d.setAttribute('id', 'fm-sg-field'); }).length > 0);
    assert.deepEqual(planted((d) => { d.setAttribute('id', 'fm-ask-in'); }), [], 'the Ask field ids are drawn');
    assert.ok(planted((d) => { d.setAttribute('data-flag', 'demo'); }).length > 0, 'the Demo flag is an offence of the release build (MN-12)');
    assert.ok(planted((d) => { d.textContent = t('fm.st.demo'); }).length > 0, 'the demo status text is an offence of the release build (MN-13)');
    assert.deepEqual(planted((d) => { d.setAttribute('data-flag', 'demo'); }, { release: false }), [], 'a development build may draw the flag');
    assert.deepEqual(planted((d) => { d.textContent = 'Save as EFT file, Saved, Share a link to the proposal'; }).filter((o) => /Save to game|Saved to/.test(o)), []);
    assert.deepEqual(planted((d) => { d.textContent = t('fm.ed.1'); d.setAttribute('class', 'fm-empty'); }), [], 'ordinary window text is clean');
    assert.ok(takeScopeOffences().length > 0, 'the draw hook (fakedom) saw the planted elements too');
    assert.equal(SCOPE_OFFENCES.length, 0);
    void before;
  });

  test('the L8 scope and host calls are named only in src/app/save.ts and the manifest\'s optional esi list; the strings hold no banned text', () => {
    const own = [...files(join(pluginRoot, 'src'), /\.(ts|js)$/), ...files(join(pluginRoot, 'static'), /\.(html|css|js|json)$/)];
    const saveFile = join('src', 'app', 'save.ts');
    const offences: string[] = [];
    let named = 0;
    for (const f of own) {
      const body = readFileSync(f, 'utf8');
      const hits = BANNED_IDS.filter((id) => body.includes(id));
      // Catches: a second file that calls the host's fitting writes or names their scope (the service, the logic, a view, the tool pack, the strings).
      if (f.endsWith(saveFile)) { named = hits.length; continue; }
      for (const id of hits) offences.push(`${f.slice(pluginRoot.length)}: ${id}`);
    }
    assert.deepEqual(offences, []);
    assert.equal(named, BANNED_IDS.length, 'src/app/save.ts is the one file that names the scope and both calls');
    const strings = readFileSync(join(pluginRoot, 'src', 'logic', 'strings.ts'), 'utf8');
    assert.deepEqual(BANNED_TEXTS.filter((b) => strings.includes(b)), []);
    // Catches: the write scope in the required esi list (every character would be asked to re-authorise) or anywhere else in the manifest.
    const manifest = JSON.parse(readFileSync(join(pluginRoot, 'plugin.json'), 'utf8')) as { permissions: { esi: string[]; optional: { esi: string[] } } };
    assert.equal(manifest.permissions.esi.some((x) => x.includes('write_fittings')), false);
    assert.equal(manifest.permissions.optional.esi.filter((x) => x.includes('write_fittings')).join(), 'esi-fittings.write_fittings.v1');
    const { optional: _o, ...rest } = manifest.permissions;
    assert.equal(JSON.stringify({ ...manifest, permissions: rest }).includes('write_fittings'), false, 'nowhere else in the manifest');
  });

  test('L6 states in the window: SK-1 picker, Fly as, damage pattern picker (DP-2), hull picker (MN-10, MN-11), row menu (MN-1), the Fix dialog (SV-1)', async () => {
    const x = await mk({ granted: [] }); await seedLocal(x, FIT_A);
    await x.app.expand('root:local'); await x.app.expand('folder:@unfiled');
    await visit(x, 'MN-10 closed library');
    byClass(x.root, 'fm-ph')[0]!.querySelector('.fm-acts')!.children.find((b) => b.textContent === 'New fit')!.click();
    await until(() => byRole(x.root, 'dialog').some((d) => d.getAttribute('aria-label') === 'Pick a ship' && byRole(d, 'option').length > 0));
    await visit(x, 'MN-10 hull picker');
    const d = byRole(x.root, 'dialog').find((n) => n.getAttribute('aria-label') === 'Pick a ship')!;
    const box = d.querySelector('input')!; box.value = 'zzzzzzzz'; box.dispatch('input'); await visit(x, 'MN-11 nothing matches');
    (x.doc.activeElement as FakeNode).key('Escape'); await x.settle();
    row(x.root, /Alpha/).dispatch('click'); await until(() => byClass(x.root, 'fm-ed-tools').length > 0); await visit(x, 'editor with the L6 rail');
    const pat = x.root.descendants().find((n) => n.tagName === 'button' && n.getAttribute('aria-haspopup') === 'menu' && /damage/.test(n.textContent));
    assert.ok(pat, 'the damage pattern button of the Tank block');
    pat.click(); await visit(x, 'DP-2 damage pattern menu'); (x.doc.activeElement as FakeNode).key('Escape'); await x.settle();
    const skills = x.root.descendants().find((n) => n.tagName === 'button' && n.getAttribute('aria-haspopup') === 'menu' && n.textContent === t('fm.rail.act.skills'));
    assert.ok(skills, 'the Skills button');
    skills.click(); await visit(x, 'SK-1 picker');
    (x.doc.activeElement as FakeNode).key('Escape'); await x.settle();
    const fly = byClass(x.root, 'fm-fly-t')[0];
    assert.ok(fly, 'the Fly as toggle');
    fly.click(); await visit(x, 'FA-1 Fly as expanded');
  });

  test('with a character shown: the row menu (MN-1) carries Fix, Downgrade and Convert, the Fix dialog (SV-1) opens, the Convert hull picker and dialog open; none draws L8', async () => {
    const { x, app } = await shownRig();
    row(x.root, /Alpha/).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    await visit(x, 'MN-1 row menu');
    const m = byRole(x.root, 'menu')[0]!;
    byRole(m, 'menuitem').find((n) => n.children[0]!.textContent === 'Fix for Fixture Pilot A')!.click();
    await until(() => byRole(x.root, 'dialog').some((d) => d.getAttribute('aria-label') === 'Fix for Fixture Pilot A'));
    await visit(x, 'SV-1 Fix dialog');
    assert.equal(app.editorRow()?.name, 'Alpha Rifter');
    (x.doc.activeElement as FakeNode).key('Escape'); await x.settle();
    const label = t('fm.mn.convert', { name: 'Fixture Pilot A' });
    const tools = byClass(x.root, 'fm-ed-tools')[0]!;
    tools.children.find((b) => b.textContent === label)!.click();
    const pick = (): FakeNode | undefined => byRole(x.root, 'dialog').find((n) => n.getAttribute('aria-label') === 'Pick a ship');
    await until(() => pick() !== undefined && byRole(pick()!, 'option').length > 0);
    await visit(x, 'MN-10 Convert hull picker');
    byRole(pick()!, 'option').find((o) => byClass(o, 'fm-nm')[0]!.textContent.startsWith('Drake'))!.click();
    byClass(pick()!, 'fm-dlg-f')[0]!.children.find((b) => b.textContent === label)!.click();
    await until(() => byRole(x.root, 'dialog').some((n) => n.getAttribute('aria-label') === 'Convert for Fixture Pilot A'));
    await visit(x, 'SV-1 Convert dialog');
  });

  test('SV-14 is unreachable in L6 by design: every dialog sends a request policy; the fallback policy is built nowhere in src; SV-14 stays a unit-tested engine and logic path', () => {
    // Listed as such: `from: 'fallback'` is the engine's own default, taken only when a request left the rule open.
    // An ask of AI Chat can leave it open; no solver dialog can (the dialog is the request).
    for (const kind of ['refit', 'downgrade', 'convert'] as const) {
      for (const baseline of ['flown', 'designed'] as const) {
        for (const tolerance of [90, 98, 100]) for (const allowT2toT1 of [true, false]) for (const allowRigChanges of [true, false]) {
          assert.equal(policyOf(kind, { ...initialForm(kind), baseline, tolerance, allowT2toT1, allowRigChanges }).from, 'request', `${kind}/${baseline}/${tolerance}`);
        }
      }
    }
    // solver.ts prefills the form from fallback() ("prefilled with the fallback") and turns it into a request in policyOf; every other file must not touch it.
    const offenders: string[] = [];
    for (const f of files(join(pluginRoot, 'src'), /\.ts$/)) {
      if (f.endsWith(join('logic', 'acceptance.ts'))) continue;                         // defines fallback() and the Policy type
      if (f.endsWith(join('logic', 'proposals.ts')) || f.endsWith(join('service', 'tools-char.ts'))) continue;   // these only RECORD that a draft came from the fallback (a stored origin tag); they build no rule
      if (f.endsWith(join('service', 'policy.ts'))) continue;                            // the ask path leaves the rule open by design; no page, adapter or dialog may
      const body = readFileSync(f, 'utf8');
      const solver = f.endsWith(join('logic', 'solver.ts'));
      if (/from:\s*'fallback'/.test(body) || (!solver && /\bfallback\s*\(/.test(body))) offenders.push(f.slice(pluginRoot.length));
    }
    assert.deepEqual(offenders, [], 'only acceptance.ts defines the fallback policy; solver.ts prefills the form from it and src/service/policy.ts (R19) builds it for a tool call that leaves the rule open (proposals.ts and tools-char.ts only record the origin); no page, adapter or dialog does');
  });
});

describe('T12.1 scope scan over the batch states SV-7 to SV-15, the result views SV-2 to SV-6 and CP-5 (plan P12)', () => {
  const tick = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r)); await new Promise<void>((r) => setTimeout(r, 20)); for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r)); };
  const byText = (root: FakeNode, text: string): FakeNode => { const b = root.descendants().filter((n) => n.tagName === 'button' && n.textContent === text); assert.equal(b.length, 1, text); return b[0]!; };
  const chip = (root: FakeNode, text: string): FakeNode => root.descendants().find((n) => n.classNames().includes('fm-fchip') && n.textContent === text)!;
  /** What the scope scan reads of a window the shell does not draw (a dialog on its own DOM): the same two checks `visit` makes. */
  function scan(label: string, root: FakeNode, has: string): void {
    const dlg = byRole(root, 'dialog')[0] ?? byRole(root, 'alertdialog')[0];
    assert.ok(dlg !== undefined && dlg.textContent.includes(has), `${label}: the state is on screen (${has})`);
    assert.deepEqual(scopeOffences(root, { release: true }), [], `${label}: no L7/L8 or development-only element, text or id`);
    assert.deepEqual(pickShipOutside(root), [], `${label}: "Pick a ship" only in the hull picker`);
  }

  test('the Pick a ship check finds what it must: the title outside a dialog, as an aria-label or a tooltip; not inside the picker, not the longer editor hint', async () => {
    const x = await mk({ granted: [] });
    const planted = (build: (n: FakeNode) => void): string[] => { const d = x.doc.createElement('div'); build(d); x.root.appendChild(d); const bad = pickShipOutside(x.root); d.remove(); return bad; };
    // Catches: a check that cannot fail (the "never outside the picker" claim would prove nothing).
    assert.equal(planted((d) => { d.textContent = t('fm.mn.10.title'); }).length, 1);
    assert.equal(planted((d) => { d.setAttribute('aria-label', t('fm.mn.10.title')); }).length, 1);
    assert.equal(planted((d) => { d.setAttribute('title', t('fm.mn.10.title')); }).length, 1);
    assert.equal(planted((d) => { d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Other'); const h = x.doc.createElement('h2'); h.textContent = t('fm.mn.10.title'); d.appendChild(h); }).length, 1, 'a dialog of another name does not excuse it');
    assert.deepEqual(planted((d) => { d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', t('fm.mn.10.title')); const h = x.doc.createElement('h2'); h.textContent = t('fm.mn.10.title'); d.appendChild(h); }), [], 'inside the picker');
    assert.deepEqual(planted((d) => { d.textContent = t('fm.ed.1'); }), [], 'the editor hint starts with the words but is another text');
    await x.settle();
    assert.deepEqual(pickShipOutside(x.root), [], 'and the real window draws none');
  });

  // ---- batch ----
  const HULLS: HullRef[] = [
    { typeId: 626, name: 'Vexor', hullClass: 'Cruiser' }, { typeId: 621, name: 'Caracal', hullClass: 'Cruiser' }, { typeId: 24698, name: 'Drake', hullClass: 'Battlecruiser' },
    { typeId: 24702, name: 'Hurricane', hullClass: 'Battlecruiser' }, { typeId: 24688, name: 'Rokh', hullClass: 'Battleship' }, { typeId: 587, name: 'Rifter', hullClass: 'Frigate' },
  ];
  const [VEXOR, CARACAL] = [626, 621];
  const INFO = { evalMs: 50, workers: 8, evaluationsPerSolve: { refit: 40, downgrade: 60, convert: 150 }, maxJobMs: 30 * 60_000 };
  const SOURCE: BatchSource = { label: 'Kestrel Works doctrines', fits: [{ ref: 'fit-1', fit: BFIT(1), name: 'Drake one' }, { ref: 'fit-2', fit: BFIT(1), name: 'Drake two' }] };
  async function batch(o: { info?: Partial<typeof INFO> } = {}) {
    const { doc, root } = makeDom();
    const store = await makeHostStore();
    const { runner, engine } = runnerOver(store);
    let tickFn: (() => void) | null = null;
    const hooks: BatchHooks = {
      engine: {
        info: (async () => ({ version: 'x', sdeVersion: 'x', hashVersion: 0, state: 'ready' as const, engine: { version: 'x', sdeVersion: 'x', hashVersion: 0 }, ...INFO, ...o.info })) as never,
        searchItems: async (q) => { const from = q.cursor === undefined ? 0 : Number(q.cursor); const items = HULLS.slice(from, from + 2).map((h) => ({ typeId: h.typeId, name: h.name, group: h.hullClass, slot: null, metaTier: 1, cpu: 0, pg: 0 })); return from + 2 < HULLS.length ? { items, cursor: String(from + 2) } : { items }; },
        canUse: async (_s, ids) => ({ items: ids.map((typeId) => ({ typeId, ok: true, missing: [] })), unknown: [], skillsIgnored: 0 }),
      },
      runner,
      pilot: () => ({ id: 7, name: 'Vela Nyx', label: 'Vela Nyx · as of 14:02', input: { kind: 'allV' } }),
      clock: { setTimeout: (fn) => { tickFn = fn; return 1; }, clearTimeout: () => { tickFn = null; } },
      openFolder: () => undefined,
    };
    const view = mountBatch(doc as unknown as Document, root as unknown as HTMLElement, hooks);
    const pairs = (st: Parameters<typeof solved>[0] = 'ok') => ['fit-1', 'fit-2'].flatMap((f) => [CARACAL, VEXOR].map((h) => bresult(f, h, solved(st, { changes: 1, warnings: st === 'ok' ? [{ code: 'officer', group: 'high', index: 0, typeId: 99, message: "Hakim's Modified Heavy Missile Launcher is an Officer module. Officer modules cost far more than the other variants." }] : [] }))));
    return {
      root: root as unknown as FakeNode, view, engine,
      fire: async () => { const f = tickFn; tickFn = null; f?.(); await tick(); },
      pairs,
      async start(state: 'running' | 'done' = 'running', done = 2) {
        engine.next(pairs(), state, done);
        view.open(SOURCE); await tick();
        chip(root as unknown as FakeNode, 'Every hull Vela Nyx can fly').click(); chip(root as unknown as FakeNode, 'Cruiser').click();
        byText(root as unknown as FakeNode, 'Start').click(); await tick();
      },
    };
  }
  test('SV-7 setup, SV-12 over the limit', async () => {
    const r = await batch(); r.view.open(SOURCE); await tick(); scan('SV-7 setup', r.root, 'Target hulls');
    const big = await batch({ info: { evalMs: 20_000 } }); big.view.open(SOURCE); await tick();
    assert.ok(byRole(big.root, 'alert').length > 0, 'the over-limit alert is up');
    scan('SV-12 over the limit', big.root, 'the limit is 30 min');
  });
  test('SV-8 progress, SV-9 report with warning rows, SV-10 cancelled', async () => {
    const a = await batch(); await a.start('running', 2); scan('SV-8 progress', a.root, 'Converting');
    a.engine.set('job-1', { state: 'done', done: 4 }); await a.fire(); scan('SV-9 report', a.root, 'Officer module');
    const b = await batch(); await b.start('running', 3); byText(b.root, 'Cancel').click(); await tick(); scan('SV-10 cancelled', b.root, 'Cancelled after');
  });
  test('SV-11 lost, SV-13 expired, SV-15 failed', async () => {
    for (const [label, patch] of [['SV-11 lost', { state: 'lost' as const }], ['SV-13 expired', { state: 'expired' as const, unread: 1 }], ['SV-15 failed', { state: 'failed' as const }]] as const) {
      const r = await batch(); await r.start('running', 2);
      r.engine.set('job-1', patch); await r.fire(); scan(label, r.root, label.startsWith('SV-11') ? 'The engine stopped' : label.startsWith('SV-13') ? 'finished while Fit manager was closed' : 'The batch stopped with an error');
    }
  });
  test('the scan is red when an offence is injected into a batch state (self-test: planted in the live dialog, then removed)', async () => {
    const r = await batch(); await r.start('running', 2);
    const d = byRole(r.root, 'dialog')[0] ?? byRole(r.root, 'alertdialog')[0]!;
    const plant = (text: string): string[] => { const n = r.root.ownerDocument.createElement('p'); n.textContent = text; d.appendChild(n); const bad = [...scopeOffences(r.root, { release: true }), ...pickShipOutside(r.root)]; n.remove(); return bad; };
    // Catches: a batch dialog scan that reads another window, or one that cannot fail.
    // Save to game is drawn now (not an offence); the write scope id never is
    assert.deepEqual(plant(t('fm.sg.1.title')), [], 'Save to game is not an offence of the scope scan since L8-16');
    assert.ok(plant('esi-fittings.write_fittings.v1').length > 0);
    assert.deepEqual(plant('Ask without them'), [], 'L7 text is not an offence of the scope scan since T16');
    assert.ok(plant(t('fm.st.demo')).length > 0);
    assert.ok(plant(t('fm.mn.10.title')).length > 0, 'Pick a ship inside the batch dialog is outside the picker');
    takeScopeOffences();
    scan('SV-8 after the plants are gone', r.root, 'Converting');
  });

  // ---- solver views ----
  const OUT: EngineFit = { hullTypeId: 1, modules: [{ group: 'low', index: 0, typeId: 11, state: 'online' }], drones: [], cargo: [], implants: [] } as unknown as EngineFit;
  const nums = (dps: number, ehp: number) => ({ dps, ehp, capStable: true, valid: true });
  const solveResult = (over: Partial<FitSolveResult> = {}): FitSolveResult => ({
    status: 'ok', fit: OUT, changes: [{ group: 'low', index: 0, from: 11, to: 12, downgrade: false }],
    baseline: { designed: nums(512, 68400), flown: nums(489, 66900), used: 'flown' }, result: nums(481, 67500),
    warnings: [{ code: 'officer', group: 'high', index: 0, typeId: 99, message: "Hakim's Modified Heavy Missile Launcher is an Officer module. Officer modules cost far more than the other variants." }],
    capped: false, evaluations: 10, skillsIgnored: 0,
    policy: { gates: [{ stat: 'dps', atLeast: 98 }, { stat: 'ehp', atLeast: 98 }], baseline: 'flown', allowT2toT1: true, allowRigChanges: false, from: 'request' },
    engine: { version: 'x', sdeVersion: 'x', hashVersion: 1 }, ...over,
  });
  function solver(res: FitSolveResult, hold = false) {
    const { doc, root } = makeDom();
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const eng = createFakeEngine();
    const hooks: SolverHooks = {
      engine: {
        evaluate: async () => ({ stats: { dps: { total: 489 }, tank: { ehp: 66900 } }, violations: [] }) as unknown as Evaluation,
        solve: async (_p: SolveParams) => { if (hold) await gate; return res; },
        itemInfo: async (ids) => eng.itemInfo(ids),
      },
      fit: () => ({ fit: OUT, name: 'Shield Gila v3', hullName: 'Gila' }),
      pilot: () => ({ id: 7, name: 'Vela Nyx', label: 'Vela Nyx · as of 14:02', input: { kind: 'levels', levels: [[3300, 4]] } }),
      openDraft: async () => true,
    };
    const view = mountSolver(doc as unknown as Document, root as unknown as HTMLElement, hooks);
    return { view, root: root as unknown as FakeNode, release };
  }
  const found = async (res: FitSolveResult, kind: 'refit' | 'downgrade' = 'refit', hold = false) => {
    const r = solver(res, hold); r.view.open(kind); await tick(); byText(r.root, 'Find').click(); await tick(); return r;
  };
  test('SV-2 searching, SV-3 found, the Downgrade kind, SV-5 no candidate, SV-6 uncertain', async () => {
    const searching = await found(solveResult(), 'refit', true); scan('SV-2 searching', searching.root, 'Cancel'); searching.release(); await tick();
    scan('SV-3 found', (await found(solveResult())).root, 'Found a fit');
    scan('Downgrade kind', (await found(solveResult(), 'downgrade')).root, 'Found a fit');
    scan('SV-5 no candidate', (await found(solveResult({ status: 'no_candidate', fit: undefined, changes: [], result: undefined, warnings: [],
      binding: { code: 'pg', use: { used: 1078, capacity: 1061 }, unit: 'MW' }, closest: [{ fit: OUT, changes: [{ group: 'low', index: 0, from: 11, to: 12, downgrade: false }], result: nums(470, 66240) }] } as Partial<FitSolveResult>))).root, 'Closest');
    scan('SV-6 uncertain', (await found(solveResult({ status: 'uncertain', uncertain: [{ what: 'ancillary repairer charge use' }] } as Partial<FitSolveResult>))).root, 'Uncertain');
  });

  // ---- Compare all ----
  test('CP-5 cross compare: one fit across the characters, in the window', async () => {
    const x = await mk({ granted: [] });
    const fit = (await x.app.engine().parse(['[Rifter, Fly test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n'))).fits[0]!.fit;
    const ev = await x.app.engine().evaluate(fit, { kind: 'allV' });
    const col = (key: string, label: string, kind: 'can' | 'cannot', missing: number): FlyColumn => ({
      key, label, face: label.slice(0, 2), sub: `${label} · as of 14:02`, evaluation: structuredClone(ev),
      result: { kind, badge: { tone: kind === 'can' ? 'ok' : 'warn', icon: kind === 'can' ? '✓' : '!', text: kind === 'can' ? 'Can fly' : 'Cannot fly' }, dps: '489', ehp: '66,900', cpu: { pct: 80, over: false }, pg: { pct: 90, over: false }, missing },
    });
    x.app.compareAcross({ comparison: () => [col('c1', 'Vela Nyx', 'can', 0), col('c2', 'Orsa Kell', 'cannot', 2)] } as never, 'Fly test');
    await until(() => byClass(x.root, 'fm-cmp-t').length > 0);
    await visit(x, 'CP-5 Compare all');
  });
});
