// The shell wires the addendum board's menus and the solver and batch dialogs into the real window. The shown character is a stand-in for what
// the Skills picker or Fly as gives (a skills read cannot be scripted in this rig; the e2e of the host covers it). Everything else is the real shell over the real app.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { boardFacts } from '../boards.js';
import { byClass, byRole, resetRecord, type FakeNode } from '../fakedom.js';
import type { App } from '../../src/app/app.js';
import type { Folder, Run } from '../../src/logic/model.js';
import { t } from '../../src/logic/strings.js';
import { FIT_A, fmRig, offBoards, row, seedLocal, until, type FmRig } from '../rig.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(offBoards(facts), []); });
let r: FmRig | null = null;
afterEach(() => { r?.done(); r = null; });

const VELA = 9990001;
const menu = (x: FmRig): FakeNode | undefined => byRole(x.root, 'menu')[0];
const entry = (m: FakeNode, label: string): FakeNode => { const b = byRole(m, 'menuitem').find((n) => n.children[0]!.textContent === label); assert.ok(b, label); return b; };

/** The shell over a real app whose Skills source shows Fixture Pilot A, and whose runs table is `runs` (read by the page that comes back). */
async function shown(runs: Run[] = []) {
  const base = await fmRig({ mountShell: false, start: false });
  const real = base.app.skills();
  const pilotSource = Object.create(real) as typeof real;
  pilotSource.shown = () => ({ kind: 'character', characterId: VELA });
  pilotSource.inputFor = () => ({ kind: 'allV' });
  const asked: string[] = [];
  const folder: Folder = { id: 'f1', parentId: null, name: 'Conversion results 2026-11-09' };
  const app = new Proxy(base.app, {
    get(target, key, recv) {
      if (key === 'skills') return () => pilotSource;
      if (key === 'batchRecoverable') return () => ({ runs: async () => { asked.push('runs'); return runs; }, attach: async () => { asked.push('attach'); return { folder, fits: [{ ref: 'a', fit: {} as never, name: 'Fit A' }], hulls: [] }; } });
      return Reflect.get(target, key, recv);
    },
  }) as App;
  return { base, app, asked };
}

describe('T11.3 the batch dialog is wired into the window', () => {
  test('a run of an earlier page is looked for at the start, for the shown character, and its dialog opens (SV-13, results expired)', async () => {
    const run: Run = { id: 'run-1', jobId: 'job-gone', characterId: VELA, folderId: 'f1', refs: ['a'], hulls: [587], policy: { baseline: 'flown', allowT2toT1: true, allowRigChanges: false }, read: [] } as unknown as Run;
    const s = await shown([run]);
    const { mount } = await import('../../src/pages/shell-view.js');
    const { makeDom } = await import('../fakedom.js');
    const { doc, root } = makeDom();
    const asDoc = (d: unknown): Document => d as Document; const asEl = (n: unknown): HTMLElement => n as HTMLElement;
    mount(asDoc(doc), asEl(root), s.app, { clock: s.base.clock, copyText: () => true });
    await s.app.start(); await s.base.settle();
    await until(() => byRole(root, 'dialog').length > 0 || byRole(root, 'alertdialog').length > 0);
    // Catches: the batch view never mounted in the shell, so a batch that ended while the page was closed is lost for good.
    assert.deepEqual(s.asked.slice(0, 2), ['runs', 'attach']);
    const d = (byRole(root, 'dialog')[0] ?? byRole(root, 'alertdialog')[0])!;
    assert.equal(d.getAttribute('aria-label'), t('fm.sv.title.convert', { name: 'Fixture Pilot A' }));
    s.base.done();
  });
  test('without a shown character nothing is looked for', async () => {
    r = await fmRig({ granted: [] }); await r.step('started');
    assert.equal(byRole(r.root, 'dialog').length, 0);
  });
});

describe('13.1 Fix from the row menu in the real window', () => {
  test('the row menu of a fit carries Fix for the shown character; choosing it opens the fit and the Fix dialog (SV-1)', async () => {
    const s = await shown();
    const { mount } = await import('../../src/pages/shell-view.js');
    const { makeDom } = await import('../fakedom.js');
    const { doc, root } = makeDom();
    mount(doc as unknown as Document, root as unknown as HTMLElement, s.app, { clock: s.base.clock, copyText: () => true });
    await s.app.start(); await s.base.settle();
    await seedLocal({ app: s.app, settle: s.base.settle }, FIT_A);
    await s.app.expand('root:local'); await s.app.expand('folder:@unfiled'); await s.base.settle();
    row(root, /Alpha/).dispatch('contextmenu', { clientX: 1, clientY: 1 });
    const m = byRole(root, 'menu')[0]!;
    entry(m, 'Fix for Fixture Pilot A').click();
    await until(() => byRole(root, 'dialog').some((d) => d.getAttribute('aria-label') === 'Fix for Fixture Pilot A'));
    assert.equal(s.app.editorRow()?.name, 'Alpha Rifter');
    assert.equal(byClass(root, 'fm-float').length, 0, 'the menu closed');
    s.base.done();
  });
});
describe('13.1 Convert from the editor toolbar (T11.4, coordinator ruling 2026-11-09)', () => {
  test('with a shown character the toolbar has "Convert for {name}…"; it opens the hull picker whose action carries that text and no Enter clause; picking a ship opens the Convert dialog for it', async () => {
    const s = await shown();
    const { mount } = await import('../../src/pages/shell-view.js');
    const { makeDom } = await import('../fakedom.js');
    const { doc, root } = makeDom();
    mount(doc as unknown as Document, root as unknown as HTMLElement, s.app, { clock: s.base.clock, copyText: () => true });
    await s.app.start(); await s.base.settle();
    await seedLocal({ app: s.app, settle: s.base.settle }, FIT_A);
    await s.app.expand('root:local'); await s.app.expand('folder:@unfiled'); await s.base.settle();
    row(root, /Alpha/).dispatch('click');
    await until(() => byClass(root, 'fm-ed-tools').length > 0);
    const label = t('fm.mn.convert', { name: 'Fixture Pilot A' });
    assert.equal(label, 'Convert for Fixture Pilot A\u2026');
    const tools = byClass(root, 'fm-ed-tools')[0]!;
    assert.deepEqual(tools.children.map((b) => b.textContent).slice(0, 3), ['Fix for Fixture Pilot A', 'Downgrade to what Fixture Pilot A can use', label]);
    tools.children.find((b) => b.textContent === label)!.click();
    const pick = (): FakeNode | undefined => byRole(root, 'dialog').find((d) => d.getAttribute('aria-label') === 'Pick a ship');
    await until(() => pick() !== undefined && byRole(pick()!, 'option').length > 0);
    const d = pick()!;
    assert.deepEqual(byClass(d, 'fm-dlg-f')[0]!.children.map((b) => b.textContent), ['Cancel', label]);
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, '\u2191 \u2193 move \u00b7 Esc closes');
    assert.equal(byRole(d, 'option').some((o) => byClass(o, 'fm-nm')[0]!.textContent.startsWith('Capsule')), false, 'no slot at all: not a Convert target (11)');
    byRole(d, 'option').find((o) => byClass(o, 'fm-nm')[0]!.textContent.startsWith('Drake'))!.click();
    byClass(d, 'fm-dlg-f')[0]!.children.find((b) => b.textContent === label)!.click();
    await until(() => byRole(root, 'dialog').some((x) => x.getAttribute('aria-label') === 'Convert for Fixture Pilot A'));
    assert.equal(pick(), undefined, 'the picker closed');
    s.base.done();
  });
  test('without a shown character the toolbar has no Convert entry', async () => {
    r = await fmRig({ granted: [] }); await r.step('start');
    await seedLocal(r, FIT_A);
    await r.app.expand('root:local'); await r.app.expand('folder:@unfiled'); await r.settle();
    row(r.root, /Alpha/).dispatch('click');
    await until(() => byClass(r!.root, 'fm-ed-tools').length > 0);
    assert.equal(byClass(r.root, 'fm-ed-tools')[0]!.children.some((b) => b.textContent.startsWith('Convert for')), false);
  });
});
void menu; void entry;
