// The tags of the open fit. Chips with a remove button, the add field, the suggestions from the library, the duplicate line.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { FakeNode as FakeNodeClass, byClass, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, FIT_B, fmRig, offBoards, seedLocal, until, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const tagRow = (x: FmRig): FakeNode => byClass(x.root, 'fm-ed-sub').find((n) => n.querySelector('.fm-tags') !== null)!;
const chips = (x: FmRig): string[] => byClass(tagRow(x), 'fm-chip').map((c) => c.children[0]!.textContent);
const field = (x: FmRig): FakeNode => tagRow(x).querySelector('input')!;
const type = (x: FmRig, v: string): void => { const i = field(x); i.value = v; i.dispatch('input'); };
async function openFit(x: FmRig, i = 0): Promise<void> {
  await x.app.expand('root:local'); await x.app.expand('folder:@unfiled'); await x.step('opened');
  const rows = x.app.tree()!.flatten().flatMap((n) => (n.node?.row ? [n.node.row] : []));
  await x.app.openRow(rows[i]!); await x.app.settled(); await x.step('editor');
}
const storedTags = async (x: FmRig, id: string): Promise<string[] | undefined> => {
  const fresh = await fmRig({ share: x.share, mountShell: false });
  try { return (await fresh.app.loadFit(id))?.row.tags; } finally { fresh.done(); }
};

describe('MN-6 tags', () => {
  test('the row follows the board: label, a list of chips each with a remove button, the add field with both labels', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await openFit(r);
    const row = tagRow(r);
    assert.equal(row.children[0]!.textContent, 'Tags');
    const list = byRole(row, 'list')[0]!;
    assert.equal(list.getAttribute('aria-label'), 'Tags');
    const add = byClass(row, 'fm-tag-add')[0]!;
    assert.equal(byClass(add, 'fm-sr-only')[0]!.textContent, 'Add a tag');
    assert.equal(field(r).getAttribute('placeholder'), 'Add a tag');
    assert.equal(field(r).getAttribute('aria-label'), 'Add a tag');
  });
  test('L7(f): while the field has the focus the row shows the board hint "Enter adds Backspace removes the last one", with both keys as keys', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await openFit(r);
    assert.equal(byClass(tagRow(r), 'fm-hint').length, 0, 'the board draws it with the field in use, not at rest');
    field(r).focus();
    const hint = byClass(tagRow(r), 'fm-hint')[0]!;
    assert.equal(hint.textContent, 'Enter adds Backspace removes the last one');
    assert.deepEqual(byClass(hint, 'fm-kbd').map((k) => k.textContent), ['Enter', 'Backspace']);
    field(r).dispatch('blur');
    assert.equal(byClass(tagRow(r), 'fm-hint').length, 0);
  });
  test('Enter adds the tag as one chip and stores it; the field is empty again', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await openFit(r);
    type(r, '  pve  '); field(r).key('Enter');
    assert.deepEqual(chips(r), ['pve']);
    assert.equal(field(r).value, '');
    const id = r.app.editorRow()!.id;
    await r.app.editor()!.flush();
    assert.deepEqual(await storedTags(r, id), ['pve']);
  });
  test('the remove button takes that chip away, names it, and gives the focus to the field', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await openFit(r);
    for (const v of ['pve', 'abyss']) { type(r, v); field(r).key('Enter'); }
    const x = byClass(tagRow(r), 'fm-tagx');
    assert.equal(x[0]!.getAttribute('aria-label'), 'Remove tag pve');
    x[0]!.click();
    assert.deepEqual(chips(r), ['abyss']);
    assert.equal(r.doc.activeElement, field(r));
  });
  test('Backspace in an empty field removes the last tag', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await openFit(r);
    for (const v of ['pve', 'abyss']) { type(r, v); field(r).key('Enter'); }
    field(r).key('Backspace');
    assert.deepEqual(chips(r), ['pve']);
  });
  test('the suggestion list is placed from the window root under the Tags field, not from the editor pane it sits in', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B); await openFit(r, 0);
    type(r, 'abyss'); field(r).key('Enter');
    await openFit(r, 1);
    const proto = FakeNodeClass.prototype as unknown as { getBoundingClientRect(): unknown };
    const real = proto.getBoundingClientRect;
    const box = (left: number, top: number, w: number, h: number) => ({ x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h });
    try {
      const add = byClass(tagRow(r), 'fm-tag-add')[0]!;
      proto.getBoundingClientRect = function (this: FakeNode) {
        if (this === (r!.root as unknown as FakeNode)) return box(0, 0, 1280, 800);
        if (this === add) return box(440, 88, 122, 22);
        if (this.classNames().includes('fm-pane')) return box(386, 42, 586, 700);       // the editor pane starts at x 386: the old offset
        return box(0, 0, 0, 0);
      };
      type(r, 'aby');
      const fl = byClass(r.root, 'fm-float')[0]!;
      assert.equal(fl.style.props.get('--x'), '440');
      assert.equal(fl.style.props.get('--y'), '110');
    } finally { proto.getBoundingClientRect = real; }
  });
  test('typing lists the library tags that contain it under "Tags in your library"; a click adds the tag; Escape closes the list', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A, FIT_B); await openFit(r, 0);
    type(r, 'abyss'); field(r).key('Enter');
    await openFit(r, 1);
    assert.deepEqual(chips(r), []);
    type(r, 'aby');
    const box = byRole(r.root, 'listbox').find((n) => n.getAttribute('aria-label') === 'Tag suggestions');
    assert.ok(box, 'suggestions');
    assert.equal(byClass(box, 'fm-menu-h')[0]!.textContent, 'Tags in your library');
    assert.deepEqual(byRole(box, 'option').map((o) => o.textContent), ['abyss']);
    field(r).key('Escape');
    assert.equal(byRole(r.root, 'listbox').find((n) => n.getAttribute('aria-label') === 'Tag suggestions'), undefined);
    type(r, 'aby');
    field(r).key('ArrowDown'); field(r).key('Enter');
    assert.deepEqual(chips(r), ['abyss']);
  });
});

describe('MN-7 a tag the fit already has', () => {
  test("Enter on it adds nothing and says so in an alert; typing again clears the line", async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await openFit(r);
    type(r, 'pve'); field(r).key('Enter');
    type(r, 'pve'); field(r).key('Enter');
    assert.deepEqual(chips(r), ['pve']);
    const err = byRole(tagRow(r), 'alert')[0]!;
    assert.equal(err.textContent, t('fm.mn.7', { tag: 'pve' }));
    assert.equal(err.textContent, "This fit already has the tag 'pve'.");
    assert.equal(field(r).value, 'pve', 'the text stays, as the board shows');
    type(r, 'pv');
    assert.equal(byRole(tagRow(r), 'alert').length, 0);
  });
  test('L: the duplicate line and the field text go with blur, Escape and a change of the open fit; they never show on another fit', async () => {
    r = await fmRig({ granted: [] }); await seedLocal(r, FIT_A); await seedLocal(r, FIT_B); await openFit(r);
    const dup = (): void => { type(r!, 'pve'); field(r!).key('Enter'); type(r!, 'pve'); field(r!).key('Enter'); };
    dup(); assert.equal(byRole(tagRow(r), 'alert').length, 1);
    field(r).dispatch('blur');
    assert.equal(byRole(tagRow(r), 'alert').length, 0, 'blur clears the line');
    dup(); field(r).key('Escape');
    assert.equal(byRole(tagRow(r), 'alert').length, 0); assert.equal(field(r).value, '', 'Escape clears line and text');
    type(r, 'pv'); dup(); type(r, 'half');
    await openFit(r, 1);
    assert.equal(field(r).value, '', 'another fit starts with an empty field'); assert.equal(byRole(tagRow(r), 'alert').length, 0);
    assert.equal(byClass(r.root, 'fm-float').length, 0);
  });
});
