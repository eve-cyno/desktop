// The window states of board-states (first run, offline, store full, library not opened, backup reminder placement, status line) and the status line variants of board-library.
// A real createApp for the flows; the app's state() is patched for states a real run passes too fast to hold.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, byName, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { mount } from '../../src/pages/shell-view.js';
import { RIFTER, asDoc, asEl, firstLocalRow, override, rig, seed, shared, tick, until, type Rig } from './shellrig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const up = (r: Rig, app = r.app) => mount(asDoc(r.doc), asEl(r.root), app, r.env);
const main = (r: Rig): FakeNode => byClass(r.root, 'fm-main')[0]!;
const footers = (r: Rig): FakeNode[] => byClass(r.root, 'fm-status');
const dot = (f: FakeNode): FakeNode => byClass(f, 'fm-dot')[0]!;
const line = (f: FakeNode): string => f.children[1]!.textContent;
const btn = (root: FakeNode, name: string | RegExp): FakeNode => { const b = byName(root, name).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, String(name)); return b[0]!; };
const status = (over: Partial<ReturnType<Rig['app']['state']>['status']>) => ({ n: 1204, esi: t('fm.st.1.esi', { ok: 3 }), community: t('fm.st.1.community.trial'), engine: t('fm.st.1.engine.ready'), text: '', demo: null, ...over });

describe('ST-1 the status line', () => {
  test('one line: a dot that is decoration, then the app text', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    const f = footers(r)[0]!;
    assert.equal(f.getAttribute('role'), 'status');
    assert.equal(dot(f).getAttribute('aria-hidden'), 'true');
    const st = r.app.state().status;                                  // the fake engine of this rig is a demo: the engine word of the status line is the demo text
    assert.equal(line(f), st.demo === null ? st.text : st.text.replace(`Engine: ${st.engine}`, st.demo));
    assert.match(line(f), /^1 fits? · ESI: /);
  });
  test('the dot is ok with the engine ready, warn while it starts or a character needs re-authorisation, bad when it stopped (board status variants)', async () => {
    const r = await rig(); const app = override(r.app, { backend: 'host', status: status({ engine: t('fm.st.1.engine.ready') }) }); up(r, app);
    const tone = (): string | null => dot(footers(r)[0]!).getAttribute('data-tone');
    assert.equal(tone(), 'ok');
    app.set({ status: status({ engine: t('fm.st.1.engine.starting') }) }); assert.equal(tone(), 'warn');
    app.set({ status: status({ engine: t('fm.st.1.engine.stopped') }) }); assert.equal(tone(), 'bad');
    app.set({ status: status({ community: t('fm.st.1.community.paused', { s: 42 }) }) }); assert.equal(tone(), 'warn');
    app.set({ status: status({}), characters: { kind: 'list', text: null, list: [{ id: 1, name: 'A', state: { kind: 'reauth' } as never }] } }); assert.equal(tone(), 'warn');
  });
  test('the text follows the app', async () => {
    const r = await rig(); const app = override(r.app, { backend: 'host', status: status({ text: 'first' }) }); up(r, app);
    assert.equal(line(footers(r)[0]!), 'first');
    app.set({ status: status({ text: 'second' }) });
    assert.equal(line(footers(r)[0]!), 'second');
  });
});

describe('LB-10 offline', () => {
  test('the status line is the offline sentence with a warn dot, and ST-1 returns when the network does', async () => {
    const r = await rig(); const app = override(r.app, { backend: 'host', offline: true, status: status({ text: 'ST1' }) }); up(r, app);
    assert.equal(footers(r).length, 1);
    assert.equal(line(footers(r)[0]!), t('fm.lb.10')); assert.equal(dot(footers(r)[0]!).getAttribute('data-tone'), 'warn');
    app.set({ offline: false });
    assert.equal(line(footers(r)[0]!), 'ST1');
  });
});

describe('ST-3 development stand-in', () => {
  test('a second line under ST-1 with a warn dot; the host store has none', async () => {
    const r = await rig(); const app = override(r.app, { backend: 'standin' }); up(r, app);
    assert.equal(footers(r).length, 2);
    assert.equal(line(footers(r)[1]!), t('fm.st.3')); assert.equal(dot(footers(r)[1]!).getAttribute('data-tone'), 'warn');
    app.set({ backend: 'host' });
    assert.equal(footers(r).length, 1);
  });
  test('it shows with LB-10 too (the store is still the stand-in)', async () => {
    const r = await rig(); const app = override(r.app, { backend: 'standin', offline: true }); up(r, app);
    assert.deepEqual(footers(r).map(line), [t('fm.lb.10'), t('fm.st.3')]);
  });
});

describe('LB-19 store full', () => {
  const bannerOf = (r: Rig): FakeNode | undefined => byClass(r.root, 'fm-banner').find((b) => b.getAttribute('data-tone') === 'bad');
  test('an alert banner with the sentence and Back up library; Back up opens the backup (EX-4); it goes when the write works again', async () => {
    const r = await rig(); await seed(r, RIFTER);
    const app = override(r.app, { full: { text: t('fm.lb.19.standin', { used: 212 }), action: t('fm.lb.19.act.backup') } }); up(r, app);
    const b = bannerOf(r)!;
    assert.equal(b.getAttribute('role'), 'alert');
    assert.equal(b.querySelector('p')!.textContent, t('fm.lb.19.standin', { used: 212 }));
    btn(b, t('fm.lb.19.act.backup')).click(); await until(() => byRole(r.root, 'dialog').length > 0);
    assert.equal(byRole(r.root, 'dialog')[0]!.getAttribute('aria-label'), t('fm.lb.19.act.backup'));
    app.set({ full: null });
    assert.equal(bannerOf(r), undefined);
  });
  test('the host store variant carries the quota', async () => {
    const r = await rig(); const app = override(r.app, { full: { text: t('fm.lb.19', { used: 256, quota: 256 }), action: t('fm.lb.19.act.backup') } }); up(r, app);
    assert.equal(bannerOf(r)!.querySelector('p')!.textContent, t('fm.lb.19', { used: 256, quota: 256 }));
  });
});

describe('LB-20 the library could not be opened', () => {
  test('the tree place holds the alert; there is no tree', async () => {
    const r = await rig(); const app = override(r.app, { library: { kind: 'failed', text: t('fm.lb.20') } }); up(r, app);
    const pane = main(r).children[0]!;
    assert.deepEqual(pane.classNames(), ['fm-pane', 'fm-tree-pane']);
    assert.equal(pane.getAttribute('aria-label'), t('fm.lb.pane'));
    assert.equal(byClass(pane, 'fm-ph')[0]!.textContent, t('fm.lb.pane'));
    const m = byClass(pane, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('data-tone'), 'bad'); assert.equal(m.getAttribute('role'), 'alert');
    assert.equal(m.querySelector('p')!.textContent, t('fm.lb.20'));
    assert.equal(byClass(r.root, 'fm-tree').length, 0);
  });
});

describe('LB-21 backup reminder', () => {
  test('sits between the bar and the main area, with Back up library and Later', async () => {
    const r = await rig(); await seed(r, RIFTER);
    const app = override(r.app, { reminder: { text: t('fm.lb.21', { days: 16 }), backup: t('fm.lb.21.act.backup'), later: t('fm.lb.21.act.later') } }); up(r, app);
    const kids = r.root.children;
    const at = (cls: string): number => kids.findIndex((k) => k.classNames().includes(cls) || k.querySelector(`.${cls}`) !== null);
    const banner = byClass(r.root, 'fm-banner').find((b) => b.getAttribute('data-tone') === 'warn')!;
    assert.equal(banner.querySelector('p')!.textContent, t('fm.lb.21', { days: 16 }));
    const bannerAt = kids.findIndex((k) => k.contains(banner));
    assert.ok(at('fm-bar') < bannerAt && bannerAt < at('fm-main'), `${at('fm-bar')} ${bannerAt} ${at('fm-main')}`);
    btn(banner, t('fm.lb.21.act.later')).click();
  });
});

describe('LB-1 first run and PL-3 stand-in (revoked: the same page with Restore)', () => {
  test('the empty library puts the LB-1 message in the editor place with the three actions and Restore backup', async () => {
    const r = await rig(); up(r);
    assert.equal(r.app.state().library.kind, 'empty');
    const centre = main(r).children[1]!;
    assert.deepEqual(centre.classNames(), ['fm-pane', 'fm-ed-pane']);
    assert.equal(centre.getAttribute('aria-label'), t('fm.ed.lbl.paneEditor'));
    const e = byClass(centre, 'fm-empty')[0]!;
    assert.equal(e.getAttribute('role'), 'status');
    assert.equal(e.querySelector('h3')!.textContent, t('fm.lb.empty.title'));
    assert.deepEqual(e.children.filter((c) => c.tagName === 'p').map((p) => p.textContent), [t('fm.lb.empty.hint'), t('fm.lb.empty.restore')]);
    const acts = byClass(e, 'fm-acts');
    assert.deepEqual(acts[0]!.children.map((b) => [b.textContent, b.classNames().join(' ')]), [
      [t('fm.lb.empty.act.paste'), 'fm-btn is-pri'], [t('fm.lb.empty.act.open'), 'fm-btn'], [t('fm.lb.empty.act.search'), 'fm-btn'], [t('fm.mn.10.new'), 'fm-btn'], [t('fm.ed.1.act.pick'), 'fm-btn'],
    ]);
    assert.deepEqual(acts[1]!.children.map((b) => [b.textContent, b.classNames().join(' ')]), [[t('fm.lb.empty.act.restore'), 'fm-btn is-sm']]);
    assert.equal(main(r).children.length, 3);
    assert.equal(main(r).children[2]!.classNames().includes('fm-rail-pane'), true);
  });
  test('Paste fit opens Import; Search community focuses the search box; Restore backup opens the restore dialog (EX-6)', async () => {
    const r = await rig(); up(r);
    btn(r.root, t('fm.lb.empty.act.paste')).click(); await tick();
    assert.equal(byRole(r.root, 'dialog')[0]!.getAttribute('aria-label'), t('fm.im.1.title'));
    r.app.importClose(); await tick();
    btn(r.root, t('fm.lb.empty.act.search')).click(); await tick();
    assert.equal(r.doc.activeElement, r.root.querySelector('input[type="search"]'));
    btn(r.root, t('fm.lb.empty.act.restore')).click(); await tick();
    assert.equal(byRole(r.root, 'alertdialog')[0]!.getAttribute('aria-label'), t('fm.ex.6.title'));
  });
  test('New fit and Pick ship each open the hull picker; choosing a ship starts a new fit in the editor', async () => {
    for (const label of [t('fm.mn.10.new'), t('fm.ed.1.act.pick')]) {
      const r = await rig(); up(r);
      const inCentre = (): FakeNode[] => byClass(main(r).children[1]!, 'fm-btn').filter((b) => b.textContent === label);
      assert.equal(inCentre().length, 1, label);
      inCentre()[0]!.click();
      await until(() => byRole(r.root, 'dialog').some((d) => d.getAttribute('aria-label') === t('fm.mn.10.title') && byRole(d, 'option').length > 0));
      const d = byRole(r.root, 'dialog').find((x) => x.getAttribute('aria-label') === t('fm.mn.10.title'))!;
      byRole(d, 'option')[0]!.click();
      byClass(d, 'fm-dlg-f')[0]!.children.find((b) => b.textContent === t('fm.mn.10.start'))!.click();
      await until(() => r.app.editor()?.state() === 'open');
      assert.equal(byRole(r.root, 'dialog').length, 0, 'the picker closed');
    }
  });
  test('Open file asks for a file inside the click and reads it into Import', async () => {
    const r = await rig(); up(r);
    r.files.queueOpen(RIFTER);
    await r.files.click(() => { btn(r.root, t('fm.lb.empty.act.open')).click(); }); await until(() => r.app.state().importDialog.kind === 'preview');
    assert.equal(r.rec.of('files', 'openText').length, 1);
    assert.equal(r.app.state().importDialog.kind, 'preview');
  });
  test('the first fit leaves the first-run state: the editor pane is back', async () => {
    const r = await rig(); up(r);
    await seed(r, RIFTER); await tick();
    assert.equal(byClass(r.root, 'fm-empty').filter((e) => e.querySelector('h3')?.textContent === t('fm.lb.empty.title')).length, 0);
    assert.equal(main(r).children[1]!.getAttribute('aria-label'), t('fm.ed.lbl.paneEditor'));
    assert.equal(byClass(main(r), 'fm-ed').length, 1);
  });
});

describe('PL-1 the window comes back as it was left', () => {
  test('a new session over the same storage opens the last fit and the tree expansion', async () => {
    const share = shared();
    const a = await rig({ share }); await seed(a, RIFTER);
    const row = await firstLocalRow(a); await a.app.openRow(row); await a.app.settled();
    a.app.stop();
    const b = await rig({ share }); up(b);
    await tick();
    assert.equal(b.app.state().library.kind, 'ready');
    assert.match(main(b).children[1]!.textContent, new RegExp(row.name));
    const local = byClass(main(b).children[0]!, 'fm-node').find((n) => n.textContent.includes(t('fm.tr.local')))!;
    assert.equal(local.getAttribute('aria-expanded'), 'true');
  });
});
