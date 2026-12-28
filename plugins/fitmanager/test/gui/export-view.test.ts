// Export and copy, backup and restore (both variants), the backup reminder banner and the delete confirmation, on the fake DOM.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, byName, byRole, makeDom, resetRecord, type FakeNode } from '../fakedom.js';
import type { ExportItem } from '../../src/logic/export.js';
import type { BackupSession } from '../../src/store/types.js';
import { t } from '../../src/logic/strings.js';
import { pt } from '../../src/pages/dialog.js';
import { mount, TOAST_MS } from '../../src/pages/export-view.js';
import { manualClock } from '../clock.js';
import { asDoc, asEl, realRig, stubApp } from './t24rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const btn = (root: FakeNode, name: string | RegExp): FakeNode => { const b = byName(root, name).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, String(name)); return b[0]!; };
const dialog = (root: FakeNode): FakeNode | undefined => byRole(root, 'dialog')[0] ?? byRole(root, 'alertdialog')[0];
const toastText = (root: FakeNode): string[] => byClass(root, 'fm-toast').map((n) => n.querySelector('p')!.textContent);
const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r)); };
const RIFTER = ['[Rifter, Rifter Test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', ''].join('\n');

async function item(r: Awaited<ReturnType<typeof realRig>>, over: Partial<ExportItem> = {}, community = false): Promise<ExportItem> {
  const p = (await r.engine.parse(RIFTER)).fits[0]!;
  const provenance = community
    ? { source: 'dataapi', ref: { kind: 'dataapi', id: 'f1' }, importedAt: '2026-11-04T00:00:00Z', sourceName: 'EVE Workbench', author: 'Kestrel' }
    : { source: 'local', ref: { kind: 'local', id: 'l1' }, importedAt: '2026-11-04T00:00:00Z' };
  return { name: community ? 'Cheap T4 Abyss' : 'Shield Gila v3', fit: p.fit, provenance: provenance as ExportItem['provenance'], ...over };
}

describe('EX-1, EX-7 copy', () => {
  test('copyFit starts the copy synchronously inside the click, through the app', () => {
    const { doc, root } = makeDom();
    let called = 0;
    const s = stubApp({}, { copyEft: () => { called++; return new Promise(() => undefined); } });
    mount(asDoc(doc), asEl(root), s.app).copyFit({} as ExportItem);
    assert.equal(called, 1);
  });
  test('EX-1: plain copy shows "Copied EFT for {name}." and no action', async () => {
    const r = await realRig();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    const out = await v.copyFit(await item(r));
    assert.equal(out.copied, true); assert.equal(r.copied.length, 1);
    assert.deepEqual(toastText(r.root), ['Copied EFT for Shield Gila v3.']);
    assert.equal(byClass(r.root, 'fm-toast')[0]!.querySelectorAll('button').length, 0);
  });
  test('an ok toast closes itself after TOAST_MS on the page clock; a warn toast stays', async () => {
    const r = await realRig(); const clock = manualClock();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app, { clock });
    await v.copyFit(await item(r));
    assert.equal(byClass(r.root, 'fm-toast').length, 1);
    await clock.advance(TOAST_MS - 1);
    assert.equal(byClass(r.root, 'fm-toast').length, 1);
    await clock.advance(1);
    assert.equal(byClass(r.root, 'fm-toast').length, 0);
    v.notify('careful', 'warn');
    await clock.advance(TOAST_MS * 10);
    assert.equal(byClass(r.root, 'fm-toast').length, 1);
  });
  test('the toast stands two levels under the host (host > box > toast): the window CSS that overlays it (`.fm>div>div:has(>.fm-toast)`) depends on it', async () => {
    const r = await realRig();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    v.notify('hello');
    const toast = byClass(r.root, 'fm-toast')[0]!;
    assert.equal(toast.parentNode!.parentNode, r.root);
  });
  test('EX-7: a community fit copies without attribution and offers Copy attribution; the click copies the line and shows the follow-up', async () => {
    const r = await realRig();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    const it = await item(r, {}, true);
    await v.copyFit(it);
    assert.deepEqual(toastText(r.root), [t('fm.ex.7', { name: 'Cheap T4 Abyss' })]);
    btn(r.root, t('fm.ex.7.act.copyAttribution')).click(); await tick();
    assert.equal(r.copied.length, 2); assert.match(r.copied[1]!, /Cheap T4 Abyss · EVE Workbench · by Kestrel/);
    assert.deepEqual(toastText(r.root), [t('fm.ex.7.done')]);
  });
  test('a failed copy is said out loud (a warning toast; 18.7 has no text, so fm.ex.fail.copy)', async () => {
    const r = await realRig({ copy: () => false });
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    assert.equal((await v.copyFit(await item(r))).copied, false);
    assert.deepEqual(toastText(r.root), [t('fm.ex.fail.copy')]);
    assert.equal(byClass(r.root, 'fm-toast')[0]!.getAttribute('data-tone'), 'warn');
  });
  test('Escape dismisses the toast', async () => {
    const r = await realRig();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    await v.copyFit(await item(r));
    r.root.key('Escape');
    assert.equal(byClass(r.root, 'fm-toast').length, 0);
  });
});

describe('EX-2, EX-3 save', () => {
  test('one file: saved in the click chain, EX-2 toast', async () => {
    const r = await realRig();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    const items = [await item(r), await item(r, { name: 'Second' })];
    await r.files.click(() => v.saveFits(items, 'fits'));
    assert.equal(r.files.saved.length, 1); assert.equal(r.files.saved[0]!.suggestedName, 'fits.txt');
    assert.deepEqual(toastText(r.root), [t('fm.ex.2', { n: 2 })]);
  });
  test('over 1 MiB: a dialog with the notice and one click per file; Cancel of a save stays; the last file closes it', async () => {
    const r = await realRig();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    const big = 'x'.repeat(600 * 1024);
    const items = await Promise.all([1, 2, 3].map((i) => item(r, { name: `Big ${i}`, description: big })));
    await r.files.click(() => v.saveFits(items, 'fits'));
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('aria-label'), pt('fm.ex.3.title'));
    assert.equal(d.querySelector('p')!.textContent, t('fm.ex.3', { k: 3 }));
    assert.equal(r.files.saved.length, 0);
    r.files.cancelNextSave();
    await r.files.click(async () => { btn(d, t('fm.ex.3.act.save', { i: 1, k: 3 })).click(); await tick(); });
    assert.equal(r.files.saved.length, 0); assert.ok(btn(r.root, t('fm.ex.3.act.save', { i: 1, k: 3 })));
    await r.files.click(async () => { btn(r.root, t('fm.ex.3.act.save', { i: 1, k: 3 })).click(); await tick(); });
    assert.equal(r.files.saved.length, 1);
    assert.equal(byClass(r.root, 'fm-meter')[0]!.querySelector('i')!.style.getPropertyValue('--v-x'), '0.33');
    assert.equal(byClass(r.root, 'fm-meter')[0]!.querySelector('i')!.style.getPropertyValue('--v'), '', 'the meter is a scaleX bar: no width in percent');
    await r.files.click(async () => { btn(r.root, t('fm.ex.3.act.save', { i: 2, k: 3 })).click(); await tick(); });
    await r.files.click(async () => { btn(r.root, t('fm.ex.3.act.save', { i: 3, k: 3 })).click(); await tick(); });
    assert.equal(r.files.saved.length, 3);
    assert.equal(dialog(r.root), undefined);
    assert.deepEqual(toastText(r.root), [t('fm.ex.2', { n: 3 })]);
  });
});

describe('failures are visible (export, backup, restore)', () => {
  test('an export that cannot start shows fm.ex.fail.export', async () => {
    const { doc, root } = makeDom();
    const s = stubApp({}, { exportFits: async () => { throw new Error('too large'); } });
    await mount(asDoc(doc), asEl(root), s.app).saveFits([{} as ExportItem], 'fits');
    assert.deepEqual(toastText(root), [t('fm.ex.fail.export')]);
  });
  test('a single-file save that throws shows fm.ex.fail.export', async () => {
    const { doc, root } = makeDom();
    const s = stubApp({}, { exportFits: async () => ({ total: 1, done: 0, next: async () => { throw new Error('disk'); } }) as never });
    await mount(asDoc(doc), asEl(root), s.app).saveFits([{} as ExportItem], 'fits');
    assert.deepEqual(toastText(root), [t('fm.ex.fail.export')]);
  });
  test('a backup that cannot start, or fails on a click, shows fm.ex.fail.backup', async () => {
    const a = makeDom();
    await mount(asDoc(a.doc), asEl(a.root), stubApp({}, { backup: async () => { throw new Error('x'); } }).app).openBackup();
    assert.deepEqual(toastText(a.root), [t('fm.ex.fail.backup')]);
    const b = makeDom();
    const session: BackupSession = { kind: 'host', total: 1, done: 0, next: async () => { throw new Error('x'); } } as never;
    const v = mount(asDoc(b.doc), asEl(b.root), stubApp({ backend: 'host' }, { backup: async () => session }).app);
    await v.openBackup();
    btn(b.root, t('fm.ex.4.act.backup')).click(); await tick();
    assert.equal(dialog(b.root), undefined);
    assert.deepEqual(toastText(b.root), [t('fm.ex.fail.backup')]);
  });
  test('a restore that throws shows fm.ex.fail.restore; a cancelled restore stays quiet', async () => {
    const a = makeDom();
    const v = mount(asDoc(a.doc), asEl(a.root), stubApp({}, { restore: async () => { throw new Error('x'); } }).app);
    v.openRestore(); btn(a.root, t('fm.ex.6.act.restore')).click(); await tick();
    assert.deepEqual(toastText(a.root), [t('fm.ex.fail.restore')]);
    const b = makeDom();
    const w = mount(asDoc(b.doc), asEl(b.root), stubApp({}, { restore: async () => 'cancelled' as const }).app);
    w.openRestore(); btn(b.root, t('fm.ex.6.act.restore')).click(); await tick();
    assert.deepEqual(toastText(b.root), []);
  });
});

describe('EX-4, EX-5 backup', () => {
  test('stand-in: k files, one save per click, done toast', async () => {
    const r = await realRig();
    await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'local' });
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    await v.openBackup();
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('aria-label'), t('fm.lb.19.act.backup'));
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, t('fm.st.3'));
    assert.match(d.textContent, new RegExp(t('fm.ex.4.standin', { k: 2 })));
    assert.equal(byClass(d, 'fm-prog')[0]!.querySelector('span')!.textContent, pt('fm.ex.4.progress', { i: 0, k: 2 }));
    btn(r.root, t('fm.ex.4.act.save', { i: 1, k: 2 })).click(); await tick();
    assert.equal(byClass(r.root, 'fm-prog')[0]!.querySelector('span')!.textContent, pt('fm.ex.4.progress', { i: 1, k: 2 }));
    btn(r.root, t('fm.ex.4.act.save', { i: 2, k: 2 })).click(); await tick();
    assert.equal(r.storeFiles.saved.length, 2);
    assert.equal(dialog(r.root), undefined);
    assert.deepEqual(toastText(r.root), [t('fm.ex.4.done')]);
  });
  test('EX-5: a cancelled later save stops with the count and Continue resumes at that file', async () => {
    const r = await realRig({ cancelStoreSaveAt: [1] });
    await r.app.importOpen(); await r.app.importRead(RIFTER); await r.app.importRun({ kind: 'local' });
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    await v.openBackup();
    btn(r.root, t('fm.ex.4.act.save', { i: 1, k: 2 })).click(); await tick();
    btn(r.root, t('fm.ex.4.act.save', { i: 2, k: 2 })).click(); await tick();
    assert.equal(dialog(r.root), undefined);
    assert.deepEqual(toastText(r.root), [t('fm.ex.5', { i: 1, k: 2 })]);
    btn(r.root, t('fm.ex.5.act.continue')).click();
    btn(r.root, t('fm.ex.4.act.save', { i: 2, k: 2 })).click(); await tick();
    assert.deepEqual(toastText(r.root), [t('fm.ex.4.done')]);
    assert.equal(r.storeFiles.saved.length, 2);
  });
  test('host store: one file, one button, no stand-in hint', async () => {
    const { doc, root } = makeDom();
    let n = 0;
    const session: BackupSession = { kind: 'one', total: 1, done: 0, async next() { n++; session.done = 1; return 'done'; } };
    const s = stubApp({ backend: 'host' }, { backup: async () => session });
    const v = mount(asDoc(doc), asEl(root), s.app);
    await v.openBackup();
    const d = dialog(root)!;
    assert.equal(d.querySelector('p')!.textContent, `${t('fm.ex.4.host')} ${t('fm.ex.4.note')}`);
    assert.equal(byClass(d, 'fm-hint').length, 0);
    btn(d, t('fm.ex.4.act.backup')).click(); await tick();
    assert.equal(n, 1); assert.equal(dialog(root), undefined);
    assert.deepEqual(toastText(root), [t('fm.ex.4.done')]);
  });
});

describe('EX-6 restore, LB-23 delete, LB-21 reminder', () => {
  test('EX-6: an alertdialog; Restore asks the app and says how many fits', async () => {
    const { doc, root } = makeDom();
    const s = stubApp({ fits: 1204 }, { restore: async () => 'done' });
    const v = mount(asDoc(doc), asEl(root), s.app);
    v.openRestore();
    const d = dialog(root)!;
    assert.equal(d.getAttribute('role'), 'alertdialog'); assert.equal(d.querySelector('p')!.textContent, t('fm.ex.6'));
    btn(d, t('fm.ex.6.act.restore')).click(); await tick();
    assert.equal(dialog(root), undefined);
    assert.deepEqual(toastText(root), [t('fm.ex.6.done', { n: 1204 })]);
  });
  test('EX-6: Cancel and Escape restore nothing', () => {
    const { doc, root } = makeDom();
    let restored = 0;
    const s = stubApp({}, { restore: async () => { restored++; return 'done' as const; } });
    const v = mount(asDoc(doc), asEl(root), s.app);
    v.openRestore(); btn(root, t('fm.ex.6.act.cancel')).click();
    v.openRestore(); btn(root, t('fm.ex.6.act.restore')).key('Escape');
    assert.equal(dialog(root), undefined); assert.equal(restored, 0);
  });
  test('LB-23: the confirmation names the count and place; Delete runs the hook; focus returns to the opener', () => {
    const { doc, root } = makeDom();
    const opener = doc.createElement('button'); root.appendChild(opener); opener.focus();
    const v = mount(asDoc(doc), asEl(root), stubApp().app);
    let gone = 0;
    v.confirmDelete({ n: 3, place: 'Local' }, () => { gone++; });
    const d = dialog(root)!;
    assert.equal(d.getAttribute('role'), 'alertdialog'); assert.equal(d.getAttribute('aria-label'), pt('fm.lb.23.title'));
    assert.equal(d.querySelector('p')!.textContent, 'Delete 3 fits from Local? Fits in the game are not changed.');
    assert.equal(doc.activeElement !== opener, true);
    btn(d, t('fm.lb.23.act.cancel')).click();
    assert.equal(gone, 0); assert.equal(doc.activeElement, opener);
    v.confirmDelete({ n: 3, place: 'Local' }, () => { gone++; });
    const del = btn(root, t('fm.lb.23.act.delete'));
    assert.deepEqual([del.classNames().includes('is-bad'), del.classNames().includes('is-pri')], [true, false], 'Delete is the red .fm-btn.is-bad, not the primary (coordinator 2026-11-10)');
    del.click();
    assert.equal(gone, 1); assert.equal(dialog(root), undefined); assert.equal(doc.activeElement, opener);
  });
  test('LB-21: the banner follows the state; Later calls the app; Back up library opens the backup dialog', async () => {
    const { doc, root } = makeDom();
    const session: BackupSession = { kind: 'chunked', total: 4, done: 0, async next() { return 'saved'; } };
    const s = stubApp({}, { backup: async () => session });
    mount(asDoc(doc), asEl(root), s.app);
    assert.equal(byClass(root, 'fm-banner').length, 0);
    s.set({ reminder: { text: t('fm.lb.21', { days: 16 }), backup: t('fm.lb.21.act.backup'), later: t('fm.lb.21.act.later') } });
    const b = byClass(root, 'fm-banner')[0]!;
    assert.equal(b.getAttribute('data-tone'), 'warn'); assert.equal(b.getAttribute('role'), 'status');
    assert.equal(b.querySelector('p')!.textContent, 'Last backup: 16 days ago. Revoking Characters for this plugin deletes the library.');
    btn(b, t('fm.lb.21.act.later')).click();
    assert.deepEqual(s.calls, [['reminderLater']]);
    btn(b, t('fm.lb.21.act.backup')).click(); await tick();
    assert.match(dialog(root)!.textContent, /Back up library: 4 files/);
    s.set({ reminder: null });
    assert.equal(byClass(root, 'fm-banner').length, 0);
  });
  test('M-3: an export dialog stands last in the window root, so it paints above a dialog opened earlier (the set builder)', async () => {
    const { doc, root } = makeDom();
    root.setAttribute('class', 'fm');
    const host = doc.createElement('div'); root.appendChild(host);
    const session: BackupSession = { kind: 'chunked', total: 4, done: 0, async next() { return 'saved'; } };
    const s = stubApp({}, { backup: async () => session });
    mount(asDoc(doc), asEl(host as unknown as FakeNode), s.app);
    const builder = doc.createElement('div'); builder.setAttribute('class', 'fm-scrim'); root.appendChild(builder);     // a dialog opened before the export dialog
    s.set({ reminder: { text: 'x', backup: t('fm.lb.21.act.backup'), later: 'l' } });
    btn(byClass(root, 'fm-banner')[0]!, t('fm.lb.21.act.backup')).click(); await tick();
    const scrim = dialog(root)!.parentNode!;
    assert.equal(root.childNodes.at(-1), scrim, 'the export scrim is the last child of .fm');
    assert.ok(root.childNodes.indexOf(scrim) > root.childNodes.indexOf(builder as unknown as FakeNode));
  });
  test('destroy removes everything', () => {
    const { doc, root } = makeDom();
    const s = stubApp({ reminder: { text: 'x', backup: 'b', later: 'l' } });
    const v = mount(asDoc(doc), asEl(root), s.app);
    v.openRestore(); v.destroy();
    assert.equal(dialog(root), undefined); assert.equal(byClass(root, 'fm-banner').length, 0);
  });
});

describe('the library menu dialog body names the backend (owner 2026-11-04)', () => {
  test('stand-in store: several files, not the host one-file text', () => {
    const { doc, root } = makeDom();
    mount(asDoc(doc), asEl(root), stubApp({ backend: 'standin' }).app).openLibraryMenu(async () => []);
    const d = dialog(root)!;
    assert.equal(d.querySelector('p')!.textContent, t('fm.lb.menu.standin'));
    assert.doesNotMatch(d.textContent, new RegExp(t('fm.ex.4.host')));
  });
  test('host store: the one-file text', () => {
    const { doc, root } = makeDom();
    mount(asDoc(doc), asEl(root), stubApp({ backend: 'host' }).app).openLibraryMenu(async () => []);
    assert.equal(dialog(root)!.querySelector('p')!.textContent, t('fm.ex.4.host'));
  });
});
