// The window shell (top bar, panes, F6, `/`, Ctrl+V, narrow drawer, very narrow tabs, compact density) and the wiring of every view hook, on the fake DOM over a
// real createApp. Board classes and attributes only: the suite ends by comparing everything drawn with the boards.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { FakeNode as FakeNodeClass, byClass, byName, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { mount } from '../../src/pages/shell-view.js';
import { GILA, RIFTER, asDoc, asEl, firstLocalRow, localRows, override, rig, seed, tick, until, type Rig } from './shellrig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const up = (r: Rig, app = r.app, env = r.env) => mount(asDoc(r.doc), asEl(r.root), app, env);
const main = (r: Rig): FakeNode => byClass(r.root, 'fm-main')[0]!;
const panes = (r: Rig): string[] => main(r).children.map((p) => p.classNames().filter((c) => c !== 'fm-pane').join(' '));
const label = (n: FakeNode): string | null => n.getAttribute('aria-label');
const btn = (root: FakeNode, name: string | RegExp): FakeNode => { const b = byName(root, name).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, String(name)); return b[0]!; };
const box = (r: Rig): FakeNode => r.root.querySelector('input[type="search"]')!;
const paste = (to: FakeNode, text: string | null) => to.dispatch('paste', { clipboardData: text === null ? undefined : { getData: () => text } });

describe('the top bar and the frame (board library, whole window)', () => {
  test('bar, panel tabs, main and status in the board order, with the board texts', async () => {
    const r = await rig(); await seed(r, RIFTER);
    up(r);
    assert.deepEqual(r.root.children.map((c) => c.tagName + (c.classNames()[0] ? `.${c.classNames()[0]}` : '')).filter((x) => /fm-/.test(x)), ['header.fm-bar', 'div.fm-vtabs', 'div.fm-main', 'footer.fm-status', 'footer.fm-status', 'footer.fm-legal']);
    const bar = byClass(r.root, 'fm-bar')[0]!;
    assert.equal(bar.querySelector('h1')!.textContent, t('fm.shell.title'));
    const drawer = byClass(bar, 'fm-drawer-btn')[0]!;
    assert.equal(drawer.textContent, `☰ ${t('fm.lb.pane')}`);
    assert.equal(drawer.getAttribute('aria-expanded'), 'false');
    const search = byClass(bar, 'fm-search')[0]!;
    assert.equal(search.tagName, 'label');
    assert.equal(search.querySelector('input')!.getAttribute('type'), 'search');
    assert.equal(search.querySelector('input')!.getAttribute('placeholder'), t('fm.sr.field'));
    assert.equal(byClass(search, 'fm-sr-only')[0]!.textContent, t('fm.sr.field'));
    assert.equal(byClass(search, 'fm-kbd')[0]!.textContent, '/');
    const imp = btn(bar, t('fm.shell.import'));
    assert.equal(imp.getAttribute('aria-haspopup'), 'dialog');
    const cmp = byClass(bar, 'fm-btn').find((b) => b.textContent.startsWith(t('fm.cp.title')))!;
    assert.equal(cmp.hasAttribute('disabled'), true);
    assert.equal(byClass(cmp, 'fm-n')[0]!.textContent, '0');
    const tabs = byRole(r.root, 'tablist').find((x) => label(x) === t('fm.shell.panels'))!;
    assert.deepEqual(tabs.children.map((x) => [x.textContent, x.getAttribute('aria-selected'), x.getAttribute('role')]),
      [[t('fm.lb.pane'), 'true', 'tab'], [t('fm.ed.lbl.paneEditor'), 'false', 'tab'], [t('fm.ed.lbl.paneStats'), 'false', 'tab']]);
  });
  test('Import opens the dialog (IM-1)', async () => {
    const r = await rig(); up(r);
    btn(r.root, t('fm.shell.import')).click(); await tick();
    assert.equal(byRole(r.root, 'dialog').length, 1);
    assert.equal(byRole(r.root, 'dialog')[0]!.getAttribute('aria-label'), t('fm.im.1.title'));
  });
  test('Compare: disabled with no pick, plain with one, primary with two, the count follows', async () => {
    const r = await rig(); await seed(r, RIFTER, GILA); up(r);
    const cmp = (): FakeNode => byClass(r.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!;
    assert.equal(cmp().hasAttribute('disabled'), true);
    const row = await firstLocalRow(r);
    r.app.togglePick(row.id);
    assert.equal(cmp().hasAttribute('disabled'), false);
    assert.equal(cmp().classNames().includes('is-pri'), false);
    assert.equal(byClass(cmp(), 'fm-n')[0]!.textContent, '1');
    const second = (await localRows(r))[1]!;
    r.app.togglePick(second.id);
    assert.equal(cmp().classNames().includes('is-pri'), true);
    assert.equal(byClass(cmp(), 'fm-n')[0]!.textContent, '2');
  });
  test('Compare with two picks gives the centre to the comparison; its Close gives the editor back', async () => {
    const r = await rig(); await seed(r, RIFTER, GILA); up(r);
    const rows = await localRows(r);
    r.app.togglePick(rows[0]!.id); r.app.togglePick(rows[1]!.id);
    const cmp = byClass(r.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!;
    cmp.click(); await tick(); await r.app.settled(); await tick();
    assert.deepEqual(panes(r), ['fm-tree-pane', 'fm-ed-pane', 'fm-rail-pane']);
    assert.equal(label(main(r).children[1]!), t('fm.cp.title'));
    assert.equal(byClass(r.root, 'fm-cmp').length, 1);
    btn(main(r), t('fm.ed.21.act.close')).click();
    assert.equal(label(main(r).children[1]!), t('fm.ed.lbl.paneEditor'));
  });
  test('two picks without a press on Compare: the columns load later and the pane stays parked, never a grid row of its own under the library', async () => {
    const r = await rig(); await seed(r, RIFTER, GILA); up(r);
    const rows = await localRows(r);
    r.app.togglePick(rows[0]!.id); r.app.togglePick(rows[1]!.id);
    await tick(); await r.app.settled(); await tick(); await tick();
    assert.deepEqual(panes(r), ['fm-tree-pane', 'fm-ed-pane', 'fm-rail-pane']);
    assert.equal(label(main(r).children[1]!), t('fm.ed.lbl.paneEditor'));
    assert.equal(byClass(main(r), 'fm-cmp').length, 0);
  });
  test('the Skills picker (SK-1) is a 300 px popover under the top-bar chip, its right edge on the chip: a float, never a block in the page flow', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    const proto = FakeNodeClass.prototype as unknown as { getBoundingClientRect(): unknown };
    const real = proto.getBoundingClientRect;
    const box = (left: number, top: number, w: number, h: number) => ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h });
    try {
      const chip = byClass(r.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith('Skills:'))!;
      proto.getBoundingClientRect = function (this: FakeNode) {
        if (this === (r.root as unknown as FakeNode)) return box(0, 0, 1280, 800);
        if (this === chip) return box(1150, 6, 124, 28);
        return box(0, 0, 0, 0);
      };
      chip.click(); await tick();
      const menu = byRole(r.root, 'menu').find((m) => label(m) === t('fm.sk.1.title'))!;
      const float = menu.closest('.fm-float')!;
      assert.ok(float, 'in a float');
      assert.equal(menu.style.props.get('width'), '300px');
      assert.equal(float.style.props.get('--x'), String(1274 - 300));
      assert.equal(float.style.props.get('--y'), String(34 + 4));
    } finally { proto.getBoundingClientRect = real; }
  });
  test('Compare with one pick shows CP-1 in the centre', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    r.app.togglePick((await firstLocalRow(r)).id);
    byClass(r.root, 'fm-bar')[0]!.children.find((b) => b.textContent.startsWith(t('fm.cp.title')))!.click(); await tick();
    assert.equal(label(main(r).children[1]!), t('fm.cp.title'));
    assert.ok(main(r).textContent.includes(t('fm.cp.1')));
  });
});

describe('panes', () => {
  test('tree, editor and rail are the three panes of main, in that order', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    assert.deepEqual(panes(r), ['fm-tree-pane', 'fm-ed-pane', 'fm-rail-pane']);
    assert.deepEqual(main(r).children.map(label), [t('fm.lb.pane'), t('fm.ed.lbl.paneEditor'), t('fm.ed.lbl.paneStats')]);
  });
  test('typing in the search box puts the results in the tree place; clearing it brings the tree back', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    const b = box(r); b.value = 'rifter'; b.dispatch('input'); await until(() => label(main(r).children[0]!) === t('fm.sr.pane'));
    assert.equal(label(main(r).children[0]!), t('fm.sr.pane'));
    assert.equal(byClass(main(r), 'fm-tree').length, 0);
    b.value = ''; b.dispatch('input'); await until(() => label(main(r).children[0]!) === t('fm.lb.pane'));
    assert.equal(label(main(r).children[0]!), t('fm.lb.pane'));
  });
  test('the SR-11 preview pane takes the centre when it appears and gives it back when it goes', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    const { el } = await import('../../src/pages/dom.js');
    const pv = el(asDoc(r.doc), 'section', { cls: ['fm-pane', 'fm-ed-pane'], attrs: { 'aria-label': t('fm.sr.11.pane') } });
    main(r).appendChild(pv as unknown as FakeNode); byClass(r.root, 'fm-bar')[0]!.dispatch('click');
    assert.deepEqual(main(r).children.map(label), [t('fm.lb.pane'), t('fm.sr.11.pane'), t('fm.ed.lbl.paneStats')]);
    (pv as unknown as FakeNode).remove(); byClass(r.root, 'fm-bar')[0]!.dispatch('click');
    assert.deepEqual(main(r).children.map(label), [t('fm.lb.pane'), t('fm.ed.lbl.paneEditor'), t('fm.ed.lbl.paneStats')]);
  });
});

describe('keyboard', () => {
  test('F6 moves focus tree -> editor -> rail -> tree, Shift+F6 goes back', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    await r.app.openRow(await firstLocalRow(r)); await r.app.settled(); await tick();
    const where = (): number => main(r).children.findIndex((p) => p.contains(r.doc.activeElement));
    const first = main(r).children[0]!.querySelector('[tabindex="0"]')!;
    first.focus(); assert.equal(where(), 0);
    r.doc.activeElement!.key('F6'); assert.equal(where(), 1);
    r.doc.activeElement!.key('F6');
    const w2 = where(); assert.ok(w2 === 2 || w2 === 0, `rail has no focusable: ${w2}`);
    r.doc.activeElement!.key('F6', { shiftKey: true });
    assert.notEqual(where(), -1);
  });
  test('F6 from the top bar enters the first pane', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    box(r).focus(); box(r).key('F6');
    assert.equal(main(r).children[0]!.contains(r.doc.activeElement), true);
  });
  test('/ focuses the search box outside a text field and types into one otherwise', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    const row = main(r).children[0]!.querySelector('[tabindex="0"]')!; row.focus();
    const e = row.key('/'); assert.equal(e.defaultPrevented, true); assert.equal(r.doc.activeElement, box(r));
    const again = box(r).key('/'); assert.equal(again.defaultPrevented, false);
  });
  test('Ctrl+V outside a text field opens Import with the clipboard text; inside a field nothing happens', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    const row = main(r).children[0]!.querySelector('[tabindex="0"]')!; row.focus();
    const e = paste(row, RIFTER); await tick(); await tick();
    assert.equal(e.defaultPrevented, true);
    const d = byRole(r.root, 'dialog')[0]!;
    assert.equal(d.querySelector('textarea')!.value, RIFTER);
    r.app.importClose(); await tick();
    paste(box(r), RIFTER); await tick();
    assert.equal(byRole(r.root, 'dialog').length, 0);
  });
  test('a paste event without clipboard data is ignored', async () => {
    const r = await rig(); up(r);
    paste(r.root, null); await tick();
    assert.equal(byRole(r.root, 'dialog').length, 0);
  });
});

describe('narrow: the drawer, and very narrow: the panel tabs', () => {
  const drawerBtn = (r: Rig): FakeNode => byClass(r.root, 'fm-drawer-btn')[0]!;
  const left = (r: Rig): FakeNode => main(r).children[0]!;
  test('the drawer starts closed; the button opens it and closes it again', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    assert.equal(left(r).getAttribute('data-open'), 'false');
    drawerBtn(r).click();
    assert.equal(left(r).getAttribute('data-open'), 'true'); assert.equal(drawerBtn(r).getAttribute('aria-expanded'), 'true');
    drawerBtn(r).click();
    assert.equal(left(r).getAttribute('data-open'), 'false'); assert.equal(drawerBtn(r).getAttribute('aria-expanded'), 'false');
  });
  test('Escape inside the drawer closes it and returns the focus to the button', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    drawerBtn(r).click();
    const row = left(r).querySelector('[tabindex="0"]')!; row.focus(); row.key('Escape');
    assert.equal(left(r).getAttribute('data-open'), 'false'); assert.equal(r.doc.activeElement, drawerBtn(r));
  });
  test('opening a fit closes the drawer', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    drawerBtn(r).click(); await r.app.openRow(await firstLocalRow(r)); await tick();
    assert.equal(left(r).getAttribute('data-open'), 'false');
  });
  test('typing in the search box opens the drawer so the results can be seen', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    box(r).value = 'rifter'; box(r).dispatch('input'); await until(() => left(r).getAttribute('data-open') === 'true');
    assert.equal(left(r).getAttribute('data-open'), 'true');
  });
  test('the panel tabs set data-panel on the root and aria-selected; opening a fit shows the editor panel', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    assert.equal(r.root.getAttribute('data-panel'), 'library');
    const sel = (name: string): string | null => btn(r.root, name).getAttribute('aria-selected');
    btn(r.root, t('fm.ed.lbl.paneStats')).click();
    assert.equal(r.root.getAttribute('data-panel'), 'stats');
    assert.deepEqual([sel(t('fm.lb.pane')), sel(t('fm.ed.lbl.paneEditor')), sel(t('fm.ed.lbl.paneStats'))], ['false', 'false', 'true']);
    btn(r.root, t('fm.lb.pane')).click();
    assert.equal(r.root.getAttribute('data-panel'), 'library');
    await r.app.openRow(await firstLocalRow(r)); await tick();
    assert.equal(r.root.getAttribute('data-panel'), 'editor');
    assert.equal(sel(t('fm.ed.lbl.paneEditor')), 'true');
  });
});

describe('hooks', () => {
  test('wired: the views get the hooks the app can serve (the library menu is a dialog of existing parts); the row menu is wired since T11.4b, the Also in N hook since T11.4e', async () => {
    const r = await rig(); const v = up(r);
    const h = v.hooks;
    assert.equal(typeof h.search.loadCopy, 'function'); assert.equal(typeof h.search.onOpenDraft, 'function'); assert.ok(h.search.clock); assert.ok(h.search.input); assert.ok(h.search.previewHost);
    assert.equal(typeof h.compare.loadFit, 'function'); assert.equal(typeof h.compare.onClose, 'function');
    assert.equal(typeof h.tree.onReimport, 'function'); assert.equal(typeof h.tree.onCopyLink, 'function'); assert.equal(typeof h.tree.onDelete, 'function');
    assert.equal(typeof h.import.onOpen, 'function');
    assert.ok(h.rail.why);
    assert.equal(typeof h.tree.onAlsoIn, 'function'); assert.equal(typeof h.tree.onRowMenu, 'function');
    assert.equal(typeof h.tree.onLibraryMenu, 'function'); assert.equal(typeof h.tree.onNotice, 'function');     // review #17: the existing ⋯ button opens the library dialog
    assert.equal('editor' in h, false, 'the editor view takes no hooks: Pick ship is descoped');
    assert.equal(typeof h.rail.openSkills, 'function'); assert.equal(h.rail.source, r.app.skills());   // the Skills button opens the picker
    assert.equal(typeof h.rail.implantDetails!.ids, 'function'); assert.equal(typeof h.rail.implantDetails!.evaluateWithout, 'function');      // the rail's Details popover
    assert.equal(h.rail.implantDetails!.bonuses, r.app.implantBonuses());
  });
  test('the rail of an open fit has the Details button of the implant line (the app serves implantDetails to the rail)', async () => {
    const r = await rig(); await seed(r, RIFTER); up(r);
    await r.app.openRow(await firstLocalRow(r)); await r.app.settled(); await tick();
    await until(() => byClass(r.root, 'fm-impline').length > 0);
    const details = byClass(r.root, 'fm-impline')[0]!.querySelectorAll('button').filter((b) => label(b) === t('fm.imp.rail.show.label'));
    assert.equal(details.length, 1);
    assert.equal(details[0]!.textContent, t('fm.imp.rail.show'));
  });
  test('compare.loadFit reads the stored row and body', async () => {
    const r = await rig(); await seed(r, RIFTER); const v = up(r);
    const row = await firstLocalRow(r);
    const got = await v.hooks.compare.loadFit(row.id);
    assert.equal(got!.row.id, row.id); assert.equal(got!.body.name, row.name);
    assert.equal(await v.hooks.compare.loadFit('nope'), null);
  });
  test('search.loadCopy goes to the app; onOpenDraft saves the copy to Local and opens it', async () => {
    const r = await rig(); const calls: unknown[][] = [];
    const app = override(r.app, {});
    (app as unknown as Record<string, unknown>).fetchCopy = async (id: string) => { calls.push(['fetchCopy', id]); return { kind: 'gone' }; };
    (app as unknown as Record<string, unknown>).openCommunityCopy = async (id: string) => { calls.push(['open', id]); return { kind: 'saved' }; };
    const v = up(r, app);
    await v.hooks.search.loadCopy!('f1'); await v.hooks.search.onOpenDraft!('f2');
    assert.deepEqual(calls, [['fetchCopy', 'f1'], ['open', 'f2']]);
  });
  test('tree.onCopyLink copies through the page', async () => {
    const r = await rig(); const v = up(r);
    v.hooks.tree.onCopyLink!('https://example.test/x');
    assert.deepEqual(r.copied, ['https://example.test/x']);
  });
  test('tree.onDelete deletes the rows after the tree confirmed', async () => {
    const r = await rig(); await seed(r, RIFTER, GILA); const v = up(r);
    const row = await firstLocalRow(r);
    await v.hooks.tree.onDelete!([row]); await r.app.settled();
    await r.app.expand('root:local');
    assert.equal(r.app.tree()!.flatten().filter((x) => x.node?.row?.kind === 'fit').length, 1);
  });
  test('tree.onReimport opens Import and, once the file is read, asks for the diff against that collection', async () => {
    const r = await rig(); const calls: unknown[][] = [];
    const app = override(r.app, {});
    (app as unknown as Record<string, unknown>).importDiff = async (id: string) => { calls.push(['diff', id]); };
    const v = up(r, app);
    v.hooks.tree.onReimport!('c1'); await tick();
    assert.equal(byRole(r.root, 'dialog').length, 1);
    assert.deepEqual(calls, []);
    await app.importRead(RIFTER); await until(() => calls.length > 0); await tick();
    assert.deepEqual(calls, [['diff', 'c1']]);
  });
  test('import.onOpen shows the imported collection in the tree and gives it the focus', async () => {
    const r = await rig(); const calls: string[] = [];
    const app = override(r.app, {});
    (app as unknown as Record<string, unknown>).expand = async (k: string) => { calls.push(k); };
    const v = up(r, app);
    v.hooks.import.onOpen!('c9'); await tick();
    assert.deepEqual(calls, ['root:local', 'coll:c9']);
    assert.equal(app.state().focus, 'tree');
    calls.length = 0; v.hooks.import.onOpen!(null); await tick();
    assert.deepEqual(calls, ['root:local']);
  });
  test('rail.why is mounted inside the editor, where the browser also opens', async () => {
    const r = await rig(); await seed(r, RIFTER); const v = up(r);
    assert.equal(typeof v.hooks.rail.why!.open, 'function');
    assert.ok(byClass(r.root, 'fm-ed').length >= 1);
  });
});

describe('a corporation or alliance fit in the search results names its collection (52, 119)', () => {
  test('the chip reads the collection label, not Local, once the fit was imported into an alliance collection', async () => {
    const r = await rig(); up(r);
    for (const [n, target] of [['Alt Corp', 'corporation'], ['Alt Ally', 'alliance']] as const) {
      await r.app.importOpen(); await r.app.importRead(RIFTER.replace('Rifter Test', `Rifter ${n}`)); await r.app.importRun({ kind: target, label: n }); await r.app.settled();
    }
    await r.app.searchType('Rifter'); await r.app.settled(); await tick();
    await until(() => byClass(r.root, 'fm-srr').length >= 2);
    const chips = byClass(r.root, 'fm-srr').map((n) => n.textContent);
    assert.ok(chips.some((x) => x.includes('Alt Corp')), chips.join(' | '));
    assert.ok(chips.some((x) => x.includes('Alt Ally')), chips.join(' | '));
  });
});

describe('the same fit imported into several collections (50, 52)', () => {
  test('its search chip names one of its collections, never Local', async () => {
    const r = await rig(); up(r);
    for (const n of ['Alt B', 'Alt C', 'Alt D']) { await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'alliance', label: n }); await r.app.settled(); }
    await r.app.searchType('Rifter'); await r.app.settled(); await tick();
    await until(() => byClass(r.root, 'fm-srr').length >= 1);
    const rows = byClass(r.root, 'fm-srr').map((n) => n.textContent);
    assert.ok(rows.some((x) => /Alt [BCD]/.test(x)), rows.join(' | '));
    assert.ok(!rows.some((x) => /Local/.test(x)), rows.join(' | '));
  });
});

describe('the Why drawer (ED-21) Open in module browser (35)', () => {
  test('the button closes the drawer and opens the module browser', async () => {
    const r = await rig(); await seed(r, ['[Rifter, Over]', '', '1MN Afterburner II', '', '425mm AutoCannon II', '', '', ''].join('\n')); up(r);
    await r.app.openRow(await firstLocalRow(r)); await r.app.settled(); await tick();
    await until(() => byName(r.root, t('fm.rail.act.why'), 'button').length > 0);
    byName(r.root, t('fm.rail.act.why'), 'button')[0]!.click();
    await until(() => byName(r.root, t('fm.ed.21.act.openBrowser'), 'button').length > 0);
    byName(r.root, t('fm.ed.21.act.openBrowser'), 'button')[0]!.click();
    await until(() => byClass(r.root, 'fm-mb').some((n) => n.getAttribute('aria-label') !== t('fm.ed.21.title')));
    assert.equal(byClass(r.root, 'fm-mb').filter((n) => n.getAttribute('aria-label') === t('fm.ed.21.title')).length, 0, 'the Why drawer is gone');
    assert.ok(byClass(r.root, 'fm-mb').length >= 1, 'the module browser is open');
  });
});

describe('the library menu (⋯) reaches Back up, Restore and Save EFT file (review #17)', () => {
  const open = async (r: Rig) => {
    const v = up(r); await until(() => byClass(r.root, 'fm-tree-pane').length > 0);
    byName(r.root, t('fm.lb.menu'), 'button')[0]!.click(); await tick();
    return v;
  };
  const dlg = (r: Rig): FakeNode => byRole(r.root, 'dialog')[0]!;
  test('the ⋯ button opens a dialog with the three actions', async () => {
    const r = await rig(); await open(r);
    assert.equal(dlg(r).getAttribute('aria-label'), t('fm.lb.menu'));
    for (const name of [t('fm.lb.19.act.backup'), t('fm.ex.6.title'), t('fm.ex.3.title'), t('fm.ex.6.act.cancel')]) assert.equal(byName(dlg(r), name, 'button').length, 1, name);
  });
  test('Restore library opens the restore confirmation, Back up library the backup dialog', async () => {
    const r = await rig(); await open(r);
    byName(dlg(r), t('fm.ex.6.title'), 'button')[0]!.click(); await tick();
    assert.equal(byRole(r.root, 'alertdialog')[0]!.getAttribute('aria-label'), t('fm.ex.6.title'));
    byName(r.root, t('fm.ex.6.act.cancel'), 'button')[0]!.click(); await tick();
    byName(r.root, t('fm.lb.menu'), 'button')[0]!.click(); await tick();
    byName(dlg(r), t('fm.lb.19.act.backup'), 'button')[0]!.click(); await until(() => byRole(r.root, 'dialog').length > 0);
    assert.equal(dlg(r).getAttribute('aria-label'), t('fm.lb.19.act.backup'));
  });
  test('Export fits saves the picked fits as an EFT file', async () => {
    const r = await rig(); await seed(r, RIFTER, GILA);
    const rows = await localRows(r); for (const x of rows) r.app.togglePick(x.id);
    await open(r);
    await r.files.click(async () => { byName(dlg(r), t('fm.ex.3.title'), 'button')[0]!.click(); await until(() => r.files.saved.length > 0); });
    assert.equal(r.files.saved.length, 1);
    assert.match(r.files.saved[0]!.text, /\[Rifter, Rifter Test\]/); assert.match(r.files.saved[0]!.text, /\[Rifter, Rifter Two\]/);
  });
});

describe('Open as draft says when it failed (review #17)', () => {
  test('a copy that could not be saved shows the SR-11 failure text as a toast', async () => {
    const r = await rig(); const answer: { kind: string } = { kind: 'failed' };
    const app = override(r.app, {});
    (app as unknown as Record<string, unknown>).openCommunityCopy = async () => answer;
    const v = up(r, app);
    await v.hooks.search.onOpenDraft!('f1'); await tick();
    assert.deepEqual(byClass(r.root, 'fm-toast').map((n) => n.textContent), [t('fm.sr.11.saveFailed')]);
  });
});
