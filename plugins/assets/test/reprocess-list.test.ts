// The wiring of the reprocess panel in the list page, on the fakes with the real components (the page of test/list-fixes.test.ts):
// `Reprocess…` follows the selection and opens the panel, a row opened with Enter takes the panel's place (one `.as-detail` at a time, the focus on the
// details), Esc closes the panel before anything else, and the narrow sheets start their focus on Back from the width of the shell root.
// Never pass a FakeNode to assert.equal: the checks compare strings, numbers and booleans.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/pages/main.js';
import { openStore } from '../src/store/store.js';
import { fakeHost } from './fakes/host.js';
import { SCOPE_ASSETS } from './fakes/esi.js';
import { makeDom, byClass, type FakeNode, type FakeDocument } from './fakes/dom.js';
import { characterA } from './fixtures/assets.js';
import { FakeWorker } from './helpers/fake-worker.js';
import { T0, pressStart } from './helpers/rig.js';

async function rig() {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() } });
  return { h, dom, app };
}
const settle = async (h: Awaited<ReturnType<typeof rig>>['h'], ms = 120_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
const grid = (root: FakeNode): FakeNode => byClass(root, 'as-grid')[0]!;
const selectAll = (root: FakeNode): void => { grid(root).fire('keydown', { key: 'a', ctrlKey: true } as never); };
const button = (root: FakeNode): FakeNode | undefined => byClass(root, 'as-vb-r')[0]?.childNodes.find((b) => b.textContent === 'Reprocess…');
const panels = (root: FakeNode): FakeNode[] => byClass(root, 'as-detail');
function press(doc: FakeDocument, target: FakeNode, key: string): void {
  let stopped = false;
  const ev = { type: 'keydown', key, target, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
  for (let n: FakeNode | null = target; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of doc.listeners.get('keydown') ?? []) f(ev as never);
}

test('`Reprocess…` is in the view bar only while rows are selected, and its press opens the panel for them', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  assert.equal(button(dom.root), undefined, 'no selection, no button');
  selectAll(dom.root);
  const b = button(dom.root);
  assert.ok(b, 'the button follows the selection');
  assert.equal(b!.hasAttribute('disabled'), false, 'packs and prices are in');
  b!.click();
  await settle(h, 3000);
  assert.equal(panels(dom.root).length, 1);
  assert.match(byClass(panels(dom.root)[0]!, 'as-rp-sub')[0]!.textContent, /^\d+ selected items$/);
  app.stop();
});

test('a row opened with Enter closes the reprocess panel first: one `.as-detail`, the focus on the details, none restored to the button', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  selectAll(dom.root);
  button(dom.root)!.click();
  await settle(h, 3000);
  assert.equal(panels(dom.root).length, 1);
  assert.equal(byClass(panels(dom.root)[0]!, 'as-rp-sub').length, 1, 'it is the reprocess panel');
  grid(dom.root).fire('keydown', { key: 'Enter' });
  await settle(h, 3000);
  const now = panels(dom.root);
  assert.equal(now.length, 1, 'two panels never stand side by side');
  assert.equal(byClass(now[0]!, 'as-rp-sub').length, 0, 'the one left is the details panel');
  assert.equal(dom.doc.activeElement, byClass(now[0]!, 'as-detail-x')[0], 'the focus is on Close details');
  app.stop();
});

test('Esc with the panel open closes the panel (and nothing else)', async () => {
  const { h, dom, app } = await rig();
  await settle(h);
  selectAll(dom.root);
  button(dom.root)!.click();
  await settle(h, 3000);
  press(dom.doc as FakeDocument, dom.root, 'Escape');
  await settle(h, 500);
  assert.equal(panels(dom.root).length, 0);
  app.stop();
});

test('the narrow sheets read the width of the shell root: below 480 px the panel focus starts on Back, from 480 px on Close', async () => {
  for (const [width, want] of [[360, 'as-back'], [900, 'as-detail-x']] as const) {
    const { h, dom, app } = await rig();
    await settle(h);
    const root = byClass(dom.root, 'as')[0] ?? dom.root;
    (root as unknown as { clientWidth: number }).clientWidth = width;
    selectAll(dom.root);
    button(dom.root)!.click();
    await settle(h, 3000);
    const panel = panels(dom.root)[0]!;
    assert.equal(dom.doc.activeElement, byClass(panel, want)[0], `${width} px`);
    // the details panel the same way
    grid(dom.root).fire('keydown', { key: 'Enter' });
    await settle(h, 3000);
    assert.equal(dom.doc.activeElement, byClass(panels(dom.root)[0]!, want)[0], `details at ${width} px`);
    app.stop();
  }
});
