// The import dialog and the dialog shell (focus trap, Escape, focus back to the opener) on the fake DOM, over a real createApp for the
// flows and a stub App for states that pass too fast. Every board class, attribute and style property the view draws is on the boards.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts, drawnOffBoards } from '../boards.js';
import { byClass, byName, byRole, focusables, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { pt } from '../../src/pages/dialog.js';
import { mount, TOAST_MS } from '../../src/pages/import-view.js';
import { manualClock } from '../clock.js';
import { asDoc, asEl, realRig, stubApp } from './t24rig.js';
import { makeDom } from '../fakedom.js';

const EFT = ['// doctrine: Frigates', '// role: DPS', '[Rifter, Rifter Test]', 'Gyrostabilizer II', '', '1MN Afterburner II', '', '200mm AutoCannon II, Barrage S', '', '', '',
  '[Rifter, Rifter Two]', 'Gyrostabilizer II', 'Bogus Module', ''].join('\n');

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const dialog = (root: FakeNode): FakeNode | undefined => byRole(root, 'dialog')[0];
const btn = (root: FakeNode, name: string | RegExp): FakeNode => { const b = byName(root, name, undefined).filter((n) => n.tagName === 'button'); assert.equal(b.length, 1, String(name)); return b[0]!; };
const field = (root: FakeNode): FakeNode => root.querySelector('textarea')!;
const type = (n: FakeNode, v: string): void => { n.value = v; n.dispatch('input'); };
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('IM-1 the dialog', () => {
  test('Import opens a modal dialog with the hint, the box and Read disabled until there is text', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    assert.equal(dialog(r.root), undefined);
    await r.app.importOpen();
    const d = dialog(r.root)!;
    assert.equal(d.getAttribute('aria-modal'), 'true');
    assert.equal(d.getAttribute('aria-label'), t('fm.im.1.title'));
    assert.equal(d.querySelector('h2')!.textContent, t('fm.im.1.title'));
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, t('fm.im.1.hint'));
    assert.equal(field(d).getAttribute('placeholder'), t('fm.im.1.hint'));
    assert.equal(field(d).getAttribute('spellcheck'), 'false');
    const read = btn(d, t('fm.im.1.act.read'));
    assert.equal(read.hasAttribute('disabled'), true);
    type(field(d), '[Rifter, A]');
    assert.equal(read.hasAttribute('disabled'), false);
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), [t('fm.im.1.act.openFile'), t('fm.im.1.act.cancel'), t('fm.im.1.act.read')]);
  });
  test('typing keeps the same box (focus and text survive a state change)', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    const box = field(r.root); box.focus(); type(box, 'abc');
    await r.app.importOpen();                                     // another emit
    assert.equal(field(r.root), box);
    assert.equal(r.doc.activeElement, box);
    assert.equal(box.value, 'abc');
  });
  test('Cancel and the close button close it', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    btn(r.root, t('fm.im.1.act.cancel')).click();
    assert.equal(dialog(r.root), undefined); assert.equal(r.app.state().importDialog.kind, 'closed');
    await r.app.importOpen();
    btn(r.root, t('fm.ed.21.act.close')).click();
    assert.equal(r.app.state().importDialog.kind, 'closed');
  });
});

describe('dialog shell: focus trap, Escape, focus returns to the opener', () => {
  test('Tab wraps inside the dialog, Escape closes and focus goes back to the opener', async () => {
    const r = await realRig();
    const opener = r.doc.createElement('button'); r.root.appendChild(opener); opener.focus();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    const d = dialog(r.root)!;
    const list = focusables(d).filter((n) => !n.hasAttribute('disabled'));
    assert.ok(list.length >= 3);
    assert.ok(d.contains(r.doc.activeElement), 'focus moved into the dialog');
    list.at(-1)!.focus();
    const ev = list.at(-1)!.key('Tab');
    assert.equal(ev.defaultPrevented, true); assert.equal(r.doc.activeElement, list[0]);
    const back = list[0]!.key('Tab', { shiftKey: true });
    assert.equal(back.defaultPrevented, true); assert.equal(r.doc.activeElement, list.at(-1));
    list.at(-1)!.key('Escape');
    assert.equal(dialog(r.root), undefined);
    assert.equal(r.doc.activeElement, opener);
  });
});

describe('IM-4 to IM-7 errors', () => {
  test('IM-4: a box over 1 MiB shows the count, the alert and a disabled Read', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    type(field(r.root), 'x'.repeat(1.3 * 1048576));
    assert.equal(byClass(r.root, 'fm-count')[0]!.textContent, '1.3 MiB / 1 MiB');
    assert.equal(byClass(r.root, 'fm-err')[0]!.textContent, t('fm.im.4'));
    assert.equal(byClass(r.root, 'fm-err')[0]!.getAttribute('role'), 'alert');
    assert.equal(byClass(r.root, 'fm-field')[0]!.classNames().includes('is-bad'), true);
    assert.equal(btn(r.root, t('fm.im.1.act.read')).hasAttribute('disabled'), true);
    type(field(r.root), 'ok');
    assert.equal(byClass(r.root, 'fm-err').length, 0);
  });
  test('IM-5 and IM-6: a file error is an alert above the box; nothing was imported', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    r.files.queueOpen({ reject: 'too_large' }, { reject: 'unavailable' });
    await r.files.click(async () => { btn(r.root, t('fm.im.1.act.openFile')).click(); await tick(); });
    let m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('data-tone'), 'bad'); assert.equal(m.getAttribute('role'), 'alert'); assert.equal(m.textContent, t('fm.im.5'));
    await r.files.click(async () => { btn(r.root, t('fm.im.1.act.openFile')).click(); await tick(); });
    m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.textContent, t('fm.im.6'));
    assert.equal(r.app.state().fits, 0);
  });
  test('the gesture error (not_permitted, no id in 18.7) has its own text, not the misleading IM-6', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    btn(r.root, t('fm.im.1.act.openFile')).click(); await tick();              // no click credit: the host refuses
    assert.equal(byClass(r.root, 'fm-msg')[0]!.textContent, t('fm.im.file.notPermitted'));
    assert.notEqual(t('fm.im.file.notPermitted'), t('fm.im.6'));
  });
  test('IM-7: no fits found is a warning and keeps the text', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    type(field(r.root), 'Gila with two launchers');
    btn(r.root, t('fm.im.1.act.read')).click(); await r.app.settled(); await tick();
    const m = byClass(r.root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('data-tone'), 'warn'); assert.equal(m.textContent, t('fm.im.7'));
    assert.equal(field(r.root).value, 'Gila with two launchers');
  });
  test('H: a change of the text clears the IM-7 banner, so it never shows beside the IM-4 error; the counter never reads equal to the limit while over', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    type(field(r.root), 'Gila with two launchers');
    btn(r.root, t('fm.im.1.act.read')).click(); await r.app.settled(); await tick();
    assert.equal(byClass(r.root, 'fm-msg').length, 1);
    type(field(r.root), 'x'.repeat(1048576 + 10));
    assert.equal(byClass(r.root, 'fm-msg').length, 0);
    assert.equal(byClass(r.root, 'fm-err')[0]!.textContent, t('fm.im.4'));
    assert.equal(byClass(r.root, 'fm-count')[0]!.textContent, '1.1 MiB / 1 MiB');
  });
});

describe('IM-8, IM-9, IM-12 preview, target, done', () => {
  async function toPreview(extra: Partial<Parameters<typeof mount>[3]> = {}) {
    const r = await realRig();
    const opened: Array<string | null> = [];
    mount(asDoc(r.doc), asEl(r.root), r.app, { onOpen: (id) => opened.push(id), ...extra });
    await r.app.importOpen();
    type(field(r.root), EFT);
    btn(r.root, t('fm.im.1.act.read')).click(); await r.app.settled(); await tick();
    return { r, opened };
  }
  test('IM-8: the summary, the doctrine group row with its count, the unread-line badge', async () => {
    const { r } = await toPreview();
    assert.equal(r.app.state().importDialog.kind, 'preview');
    const plan = r.app.state().importDialog.plan!;
    assert.equal(byRole(r.root, 'status')[0]!.textContent, plan.summary);
    const rows = byClass(r.root, 'fm-tbl')[0]!.querySelectorAll('tbody tr');
    assert.equal(rows[0]!.classNames().includes('is-grp'), true);
    assert.match(rows[0]!.textContent, /Frigates/);
    assert.equal(rows[0]!.children[1]!.textContent, String(plan.byDoctrine['Frigates']));
    assert.equal(rows.length, 1 + plan.fits.length);
    assert.equal(byClass(r.root, 'fm-bdg').length, plan.fits.filter((f) => f.unresolved.length > 0).length);
    for (const th of byClass(r.root, 'fm-tbl')[0]!.querySelectorAll('th')) assert.ok(th.textContent !== '');
  });
  test('WN-1, WN-2: a fit with engine warnings gets one row under its own row with each sentence; a fit without gets none; the badge and summary stay', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    type(field(r.root), ['[Rifter, With warnings]', 'Gyrostabilizer II [MUTATED]', '1MN Afterburner II [MUTATED]', '', '[Rifter, Clean]', 'Gyrostabilizer II'].join('\n'));
    btn(r.root, t('fm.im.1.act.read')).click(); await r.app.settled(); await tick();
    const plan = r.app.state().importDialog.plan!;
    const warned = plan.fits.find((f) => f.name === 'With warnings')!;
    assert.equal(warned.warnings.length, 2);
    assert.equal(plan.fits.find((f) => f.name === 'Clean')!.warnings.length, 0);
    const rows = byClass(r.root, 'fm-tbl')[0]!.querySelectorAll('tbody tr');
    assert.equal(rows.length, plan.fits.length + 1, 'one extra row, for the fit with warnings');
    const ix = rows.findIndex((x) => x.classNames().includes('is-warns'));
    assert.equal(rows[ix - 1]!.textContent.includes('With warnings'), true, 'the row sits under its fit');
    assert.equal(rows.filter((x) => x.classNames().includes('is-warns')).length, 1);
    const w = rows[ix]!;
    assert.equal(w.children.length, 1); assert.equal(w.children[0]!.getAttribute('colspan'), String(byClass(r.root, 'fm-tbl')[0]!.querySelectorAll('thead th').length), 'the warning row spans every column');
    const ul = w.querySelector('ul')!;
    assert.deepEqual(ul.classNames().sort(), ['fm-lines', 'fm-warns']);
    const lis = ul.querySelectorAll('li');
    assert.deepEqual(lis.map((li) => li.querySelector('span')!.textContent), warned.warnings);
    assert.equal(lis[0]!.querySelector('i')!.textContent, '!'); assert.equal(lis[0]!.querySelector('i')!.getAttribute('aria-hidden'), 'true');
    assert.equal(lis[0]!.querySelector('span')!.getAttribute('dir'), 'auto');
    assert.equal(byClass(r.root, 'fm-bdg').length, 0, 'warnings alone draw no unread badge');
    assert.equal(byRole(r.root, 'status')[0]!.textContent, plan.summary);
  });
  test('WN-1: a warning sentence is untrusted text: bidi controls are stripped', () => {
    const { doc, root } = makeDom();
    const fit = { block: 1, name: 'A', fit: { hullTypeId: 1, modules: [], drones: [], cargo: [], implants: [] }, hullName: 'Gila', hullClass: 'Cruiser', hash: 'h', hashVersion: 1, designKey: 'd',
      doctrine: null, comments: [], unresolved: [], warnings: ['Line 4: \u202Eevil\u2069 sentence.', 'Line 5: second.'] };
    const plan = { fits: [fit], skipped: [], doctrines: [], byDoctrine: {}, unresolvedLines: 0, alreadyInLibrary: 0, linkedWhole: [], linkedPaste: 0, summary: 's' };
    const s = stubApp({ importDialog: { kind: 'preview', plan } as never });
    mount(asDoc(doc), asEl(root), s.app);
    const spans = byClass(root, 'fm-warns')[0]!.querySelectorAll('span');
    assert.deepEqual(spans.map((x) => x.textContent), ['Line 4: evil sentence.', 'Line 5: second.']);
  });
  test('the Role column shows only when some fit has a role: no column of blanks (08)', async () => {
    const { r } = await toPreview();
    const tbl = byClass(r.root, 'fm-tbl')[0]!;
    const heads = tbl.querySelectorAll('thead th').map((x) => x.textContent);
    const rows = tbl.querySelectorAll('tbody tr').filter((tr) => !tr.classNames().includes('is-grp') && !tr.classNames().includes('is-warns'));
    const anyRole = rows.some((tr) => tr.children.length === 4 && tr.children[2]!.textContent !== '');
    assert.equal(heads.includes(t('fm.im.8.col.role')), anyRole);
    for (const tr of rows) assert.equal(tr.children.length, heads.length, 'every row has as many cells as the head');
  });
  test('IM-9: Corporation and Alliance need a name (1-60), Local does not; the counter and Import follow', async () => {
    const { r } = await toPreview();
    const imp = btn(r.root, t('fm.im.9.act.import'));
    const seg = byClass(r.root, 'fm-seg')[0]!;
    assert.equal(seg.getAttribute('role'), 'radiogroup');
    const radios = seg.querySelectorAll('input');
    assert.deepEqual(seg.querySelectorAll('label').map((l) => l.textContent), [t('fm.im.9.corporation'), t('fm.im.9.alliance'), t('fm.im.9.local')]);
    radios[0]!.dispatch('change');
    assert.equal(radios[0]!.hasAttribute('checked'), true);
    assert.equal(imp.hasAttribute('disabled'), true);
    const name = r.root.querySelector('input[maxlength="60"]')!;
    assert.equal(name.getAttribute('aria-required'), 'true');
    assert.equal(byClass(r.root, 'fm-count')[0]!.textContent, '0/60');
    assert.equal(name.closest('.fm-field')!.classNames().includes('is-bad'), false, 'not red before the user has been in the field (08)');
    name.dispatch('blur', { bubbles: false });
    assert.equal(name.closest('.fm-field')!.classNames().includes('is-bad'), true, 'red after leaving it empty');
    type(name, 'Northwind Compact SRP');
    assert.equal(byClass(r.root, 'fm-count')[0]!.textContent, '21/60');
    assert.equal(imp.hasAttribute('disabled'), false);
    type(name, '');
    radios[2]!.dispatch('change');
    assert.equal(imp.hasAttribute('disabled'), false);
    assert.equal(name.hasAttribute('aria-required'), false);
  });
  test('UX-F-03: Import defaults to Local and explains a disabled Import', async () => {
    const { r } = await toPreview();
    const imp = btn(r.root, t('fm.im.9.act.import'));
    const seg = byClass(r.root, 'fm-seg')[0]!;
    const radios = seg.querySelectorAll('input');
    const name = r.root.querySelector('input[maxlength="60"]')!;
    const field = name.closest('.fm-field')!;
    const star = (): boolean => field.querySelector('.fm-lbl')!.textContent.includes('*');
    const hint = (): FakeNode[] => byClass(field, 'fm-hint');
    assert.equal(radios[2]!.hasAttribute('checked'), true, 'Local is checked on open');
    assert.equal(imp.hasAttribute('disabled'), false, 'Import is enabled on open');
    assert.equal(star(), false); assert.equal(hint().length, 0);
    radios[0]!.dispatch('change');
    assert.equal(imp.hasAttribute('disabled'), true);
    assert.equal(star(), true, 'the star shows for Corporation');
    assert.equal(hint().length, 1, 'the hint shows before any touch');
    assert.equal(hint()[0]!.textContent, t('fm.im.9.hint'));
    assert.equal(hint()[0]!.getAttribute('role'), 'status');
    assert.equal(field.children[field.children.length - 1], hint()[0], 'the hint is the last child of the label');
    radios[1]!.dispatch('change');
    assert.equal(star(), true, 'the star shows for Alliance');
    assert.equal(hint().length, 1);
    type(name, 'Northwind');
    assert.equal(hint().length, 0, 'a name removes the hint');
    type(name, '');
    radios[2]!.dispatch('change');
    assert.equal(star(), false); assert.equal(hint().length, 0);
    assert.equal(imp.hasAttribute('disabled'), false);
    assert.equal(seg.parentNode!.children[0]!.textContent, t('fm.im.9.group'), 'the label has no list of kinds and no colon');
  });
  test('Import into a named collection ends in the IM-12 toast; Open calls the hook with the collection', async () => {
    const { r, opened } = await toPreview();
    type(r.root.querySelector('input[maxlength="60"]')!, 'Northwind');
    btn(r.root, t('fm.im.9.act.import')).click(); await r.app.settled(); await tick();
    assert.equal(dialog(r.root), undefined);
    const toast = byClass(r.root, 'fm-toast')[0]!;
    assert.equal(toast.getAttribute('data-tone'), 'ok');
    assert.match(toast.textContent, /Imported 2 fits into Northwind/);
    btn(toast, t('fm.im.12.act.open')).click();
    assert.equal(opened.length, 1); assert.equal(typeof opened[0], 'string');
    assert.equal(byClass(r.root, 'fm-toast').length, 0);
    assert.equal(r.app.state().fits, 2);
  });
  test('the IM-12 toast closes itself after TOAST_MS on the page clock, not before', async () => {
    const clock = manualClock();
    const { r } = await toPreview({ clock });
    type(r.root.querySelector('input[maxlength="60"]')!, 'Northwind');
    btn(r.root, t('fm.im.9.act.import')).click(); await r.app.settled(); await tick();
    assert.equal(byClass(r.root, 'fm-toast').length, 1);
    await clock.advance(TOAST_MS - 1);
    assert.equal(byClass(r.root, 'fm-toast').length, 1, 'still there just before');
    await clock.advance(1);
    assert.equal(byClass(r.root, 'fm-toast').length, 0);
    assert.equal(r.app.state().importDialog.kind, 'closed');
  });
  test('Back returns to the box with the text', async () => {
    const { r } = await toPreview();
    btn(r.root, pt('fm.im.9.act.back')).click(); await tick();
    assert.equal(r.app.state().importDialog.kind, 'edit');
    assert.equal(field(r.root).value, EFT);
  });
});

describe('L3 round 2 E4: the IM-8 linked note follows the selected target and equals the run', () => {
  test('linked into the root that holds the file, nothing linked into the others; the run adds what the preview says', async () => {
    const r = await realRig();
    mount(asDoc(r.doc), asEl(r.root), r.app);
    const read = async (): Promise<void> => { await r.app.importOpen(); type(field(r.root), EFT); btn(r.root, t('fm.im.1.act.read')).click(); await r.app.settled(); await tick(); };
    await read();
    byClass(r.root, 'fm-seg')[0]!.querySelectorAll('input')[0]!.dispatch('change');
    type(r.root.querySelector('input[maxlength="60"]')!, 'Set A');
    btn(r.root, t('fm.im.9.act.import')).click(); await r.app.settled(); await tick();
    await read();                                                          // the same file again; the target is still Corporation
    const plan = r.app.state().importDialog.plan!;
    const note = t('fm.im.8.linked', { k: 2 });
    const status = (): string => byRole(r.root, 'status')[0]!.textContent;
    const radios = byClass(r.root, 'fm-seg')[0]!.querySelectorAll('input');
    const name = r.root.querySelector('input[maxlength="60"]')!;
    assert.deepEqual(plan.linkedRoots, ['corporation']);
    assert.equal(status(), `${plan.summary} ${note}`, 'Corporation links');
    radios[1]!.dispatch('change');
    assert.equal(status(), plan.summary, 'Alliance links nothing: no note');
    radios[2]!.dispatch('change');
    assert.equal(status(), plan.summary, 'Local links nothing');
    radios[0]!.dispatch('change');
    assert.equal(status(), `${plan.summary} ${note}`);
    radios[1]!.dispatch('change');
    type(name, 'Set B');
    btn(r.root, t('fm.im.9.act.import')).click(); await r.app.settled(); await tick();
    const res = r.app.state().importDialog.result!;
    assert.ok(res.status === 'done');
    assert.deepEqual([res.added, res.linked], [2, 0], 'the run into Alliance adds what the preview promised not to link');
  });
});

describe('IM-2, IM-3, IM-10, IM-11, IM-13 states (stub app)', () => {
  test('IM-2: the clipboard chip is a toast with Import; IM-3 is a warning', () => {
    const { doc, root } = makeDom();
    const s = stubApp({ chip: { kind: 'chip', id: 'fm.im.2', message: 'EFT fit on the clipboard: Gila, Shield Gila v3', action: 'fm.im.2.act.import', ship: 'Gila', name: 'Shield Gila v3', text: 'x' } });
    const r = { doc, root }; const calls = s.calls;
    const v = mount(asDoc(r.doc), asEl(r.root), s.app);
    const toast = byClass(r.root, 'fm-toast')[0]!;
    assert.equal(toast.getAttribute('data-tone'), 'own'); assert.equal(toast.getAttribute('role'), 'status');
    assert.equal(toast.querySelector('p')!.textContent, 'EFT fit on the clipboard: Gila, Shield Gila v3');
    btn(toast, t('fm.im.2.act.import')).click();
    assert.deepEqual(calls, [['importChip']]);
    v.notifyClipboardTooLarge();
    assert.equal(byClass(r.root, 'fm-toast').at(-1)!.getAttribute('data-tone'), 'warn');
    assert.equal(byClass(r.root, 'fm-toast').at(-1)!.textContent, t('fm.im.3'));
  });
  test('IM-10: progress text, the meter value and Cancel (which aborts through the app)', () => {
    const { doc, root } = makeDom();
    const s = stubApp({ importDialog: { kind: 'importing', progress: { done: 120, total: 412, text: t('fm.im.10', { done: 120, total: 412 }) } } });
    mount(asDoc(doc), asEl(root), s.app);
    const p = byClass(root, 'fm-prog')[0]!;
    assert.equal(p.getAttribute('role'), 'status'); assert.equal(p.textContent, 'Reading fits… 120 of 412');
    assert.equal(byClass(root, 'fm-meter')[0]!.querySelector('i')!.style.getPropertyValue('--v-x'), '0.29');
    assert.equal(byClass(root, 'fm-meter')[0]!.querySelector('i')!.style.getPropertyValue('--v'), '', 'the meter is a scaleX bar: no width in percent');
    s.set({ importDialog: { kind: 'importing', progress: { done: 200, total: 412, text: t('fm.im.10', { done: 200, total: 412 }) } } });
    assert.equal(byClass(root, 'fm-meter')[0]!.querySelector('i')!.style.getPropertyValue('--v-x'), '0.49');
    btn(root, t('fm.im.10.act.cancel')).click();
    assert.deepEqual(s.calls, [['importCancel']]);
  });
  test('IM-11: the diff table and Apply / Cancel', () => {
    const { doc, root } = makeDom();
    const message = t('fm.im.11', { collection: 'Northwind Compact SRP', added: 4, removed: 2, changed: 3, unchanged: 403 });
    const s = stubApp({ importDialog: { kind: 'diff', diff: { added: 4, removed: 2, changed: 3, unchanged: 403, message }, collectionId: 'c1' } });
    mount(asDoc(doc), asEl(root), s.app);
    const d = dialog(root)!;
    assert.equal(d.getAttribute('aria-label'), t('fm.lb.11.act.reimport'));
    assert.equal(d.querySelector('p')!.textContent, message);
    assert.deepEqual(d.querySelectorAll('tbody tr').map((r) => r.children.map((c) => c.textContent)), [['Added', '4'], ['Removed', '2'], ['Changed', '3'], ['Unchanged', '403']]);
    btn(d, t('fm.im.11.act.apply')).click(); btn(d, t('fm.im.11.act.cancel')).click();
    assert.deepEqual(s.calls, [['importApply'], ['importCancel']]);
  });
  test('IM-11: a failed Apply shows its error on the diff, with Apply still there', () => {
    const { doc, root } = makeDom();
    const message = t('fm.im.11', { collection: 'Northwind', added: 1, removed: 0, changed: 0, unchanged: 2 });
    const s = stubApp({ importDialog: { kind: 'diff', diff: { added: 1, removed: 0, changed: 0, unchanged: 2, message }, collectionId: 'c1', error: t('fm.im.14') } });
    mount(asDoc(doc), asEl(root), s.app);
    const m = byClass(root, 'fm-msg')[0]!;
    assert.equal(m.getAttribute('data-tone'), 'bad'); assert.equal(m.textContent, t('fm.im.14'));
    btn(dialog(root)!, t('fm.im.11.act.apply')).click();
    assert.deepEqual(s.calls, [['importApply']]);
  });
  test('IM-13: cancelled is a toast, no dialog', () => {
    const { doc, root } = makeDom();
    const s = stubApp({ importDialog: { kind: 'cancelled', result: { status: 'cancelled', message: t('fm.im.13') } } });
    mount(asDoc(doc), asEl(root), s.app);
    assert.equal(dialog(root), undefined);
    assert.equal(byClass(root, 'fm-toast')[0]!.textContent, t('fm.im.13'));
  });
  test('IM-13: the cancelled toast closes itself after TOAST_MS; a warn toast (IM-3) never does', async () => {
    const { doc, root } = makeDom(); const clock = manualClock();
    const s = stubApp({ importDialog: { kind: 'cancelled', result: { status: 'cancelled', message: t('fm.im.13') } } });
    mount(asDoc(doc), asEl(root), s.app, { clock });
    await clock.advance(TOAST_MS - 1);
    assert.deepEqual(s.calls, []);
    await clock.advance(1);
    assert.deepEqual(s.calls, [['importClose']]);
    const w = makeDom(); const wc = manualClock();
    const v = mount(asDoc(w.doc), asEl(w.root), stubApp({}).app, { clock: wc });
    v.notifyClipboardTooLarge();
    assert.equal(byClass(w.root, 'fm-toast').length, 1);
    await wc.advance(TOAST_MS * 10);
    assert.equal(byClass(w.root, 'fm-toast').length, 1);
  });
  test('destroy removes the dialog and the toasts and stops listening', async () => {
    const r = await realRig();
    const v = mount(asDoc(r.doc), asEl(r.root), r.app);
    await r.app.importOpen();
    v.destroy();
    assert.equal(dialog(r.root), undefined);
    await r.app.importOpen();
    assert.equal(dialog(r.root), undefined);
  });
});
