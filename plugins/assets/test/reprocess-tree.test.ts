// `Reprocess…` in the Tree toolbar, on the page with the real components and the real Worker shell (the rig of
// test/reprocess-list.test.ts). The focused row is the selected node (aria-selected="true", as on the board); the button follows it; the panel takes the details' place.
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
import { Requests } from '../src/pages/list-requests.js';
import type { Msg, WorkerMsg } from '../src/worker/protocol.js';

async function rig() {
  const h = fakeHost({ start: T0, characters: [{ id: 1, name: 'Dask Morrow' }], settings: { hourlyDays: 90, syncPaused: false } });
  h.esi.account(1, { scopes: [SCOPE_ASSETS], assets: characterA() });
  h.esi.prices([{ type_id: 34, average_price: 5, adjusted_price: 5.5 }]);
  await openStore(h.db);
  await pressStart(h);
  const dom = makeDom();
  const app = await boot(h, dom.doc, dom.root, { list: { createWorker: () => new FakeWorker() } });
  await settle(h);
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 3000);
  return { h, dom, app };
}
const settle = async (h: Awaited<ReturnType<typeof fakeHost>>, ms = 120_000): Promise<void> => { for (let t = 0; t < ms; t += 1000) await h.clock.advance(1000); };
const tree = (root: FakeNode): FakeNode => byClass(root, 'as-tree')[0]!;
const rows = (root: FakeNode): FakeNode[] => byClass(tree(root), 'as-row');
const selected = (root: FakeNode): FakeNode[] => rows(root).filter((r) => r.getAttribute('aria-selected') === 'true');
const button = (root: FakeNode): FakeNode => byClass(byClass(root, 'as-viewbar')[0]!, 'as-vb-r')[0]!.childNodes.find((b) => b.textContent === 'Reprocess…')!;
const panels = (root: FakeNode): FakeNode[] => byClass(root, 'as-detail');
const key = async (h: Awaited<ReturnType<typeof fakeHost>>, root: FakeNode, k: string): Promise<void> => { tree(root).fire('keydown', { key: k }); await settle(h, 2000); };
function press(doc: FakeDocument, target: FakeNode, k: string): void {
  let stopped = false;
  const ev = { type: 'keydown', key: k, target, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; } };
  for (let n: FakeNode | null = target; n && !stopped; n = n.parentNode) for (const f of n.listeners.get('keydown') ?? []) f(ev as never);
  if (!stopped) for (const f of doc.listeners.get('keydown') ?? []) f(ev as never);
}

test('the focused row is the selected node: one row has aria-selected="true", it follows the arrow keys', async () => {
  const { h, dom, app } = await rig();
  assert.equal(selected(dom.root).length, 1);
  assert.equal(rows(dom.root)[0]!.getAttribute('aria-selected'), 'true');
  await key(h, dom.root, 'ArrowDown');
  assert.equal(selected(dom.root).length, 1, 'never two');
  assert.equal(rows(dom.root)[0]!.getAttribute('aria-selected'), 'false');
  assert.equal(rows(dom.root)[1]!.getAttribute('aria-selected'), 'true');
  app.stop();
});

test('`Reprocess…` sits at the end of the Tree bar, enabled on a folder and disabled on a leaf row', async () => {
  const { h, dom, app } = await rig();
  const bar = byClass(dom.root, 'as-viewbar')[0]!;
  assert.equal(bar.childNodes[bar.childNodes.length - 1]!, byClass(bar, 'as-vb-r')[0], 'the right group is last, as S53-2 draws it');
  assert.equal(button(dom.root).hasAttribute('disabled'), false, 'a region is a folder');
  await byClass(dom.root, 'as-btn').find((b) => b.textContent === 'Expand all')!.click();
  await settle(h, 2000);
  await key(h, dom.root, 'End');
  const last = selected(dom.root)[0]!;
  assert.equal(last.hasAttribute('data-folder'), false, 'the last row is an item');
  assert.equal(button(dom.root).hasAttribute('disabled'), true);
  await key(h, dom.root, 'Home');
  assert.equal(button(dom.root).hasAttribute('disabled'), false);
  app.stop();
});

test('the press opens the panel with the node subtitle: the name, then everything inside with the count of the node\'s own totals', async () => {
  const { h, dom, app } = await rig();
  const node = selected(dom.root)[0]!;
  const name = byClass(node, 'as-tname')[0]!.textContent;
  const items = /^([\d,]+) items/.exec(byClass(node, 'as-tmeta')[0]!.textContent)![1]!;
  button(dom.root).click();
  await settle(h, 3000);
  assert.equal(panels(dom.root).length, 1);
  assert.equal(byClass(panels(dom.root)[0]!, 'as-rp-sub')[0]!.textContent, `${name} · everything inside, ${items} items`);
  app.stop();
});

test('a container node reprocesses what is inside it, not itself', async () => {
  const { h, dom, app } = await rig();
  await byClass(dom.root, 'as-btn').find((b) => b.textContent === 'Expand all')!.click();
  await settle(h, 2000);
  const all = rows(dom.root);
  const at = all.findIndex((r) => r.hasAttribute('data-folder') && /Mammoth/.test(byClass(r, 'as-tname')[0]!.textContent));
  assert.ok(at > 0, 'the Mammoth container is in the tree');
  for (let i = 0; i < at; i++) await key(h, dom.root, 'ArrowDown');
  assert.match(byClass(selected(dom.root)[0]!, 'as-tname')[0]!.textContent, /Mammoth/);
  button(dom.root).click();
  await settle(h, 3000);
  const sub = byClass(panels(dom.root)[0]!, 'as-rp-sub')[0]!.textContent;
  assert.match(sub, /^Mammoth.* · everything inside, 2 items$/, 'the cargo: tritanium and isogen');
  app.stop();
});

test('the panel is exclusive with the details: one `.as-detail` at a time, also after the Items tab opened its details first', async () => {
  const { h, dom, app } = await rig();
  byClass(dom.root, 'as-tab')[0]!.click();
  await settle(h, 2000);
  byClass(dom.root, 'as-grid')[0]!.fire('keydown', { key: 'Enter' });
  await settle(h, 2000);
  assert.equal(panels(dom.root).length, 1, 'the details are open');
  byClass(dom.root, 'as-tab')[1]!.click();
  await settle(h, 2000);
  button(dom.root).click();
  await settle(h, 3000);
  assert.equal(panels(dom.root).length, 1);
  assert.equal(byClass(panels(dom.root)[0]!, 'as-rp-sub').length, 1, 'the one left is the reprocess panel');
  app.stop();
});

test('Esc closes the panel and the focus returns to the button', async () => {
  const { h, dom, app } = await rig();
  const b = button(dom.root);
  b.focus();
  b.click();
  await settle(h, 3000);
  assert.equal(panels(dom.root).length, 1);
  press(dom.doc as FakeDocument, dom.root, 'Escape');
  await settle(h, 500);
  assert.equal(panels(dom.root).length, 0);
  assert.equal(dom.doc.activeElement, b);
  app.stop();
});

test('the narrow sheet: below 480 px the panel focus starts on Back', async () => {
  const { h, dom, app } = await rig();
  const root = byClass(dom.root, 'as')[0] ?? dom.root;
  (root as unknown as { clientWidth: number }).clientWidth = 360;
  button(dom.root).click();
  await settle(h, 3000);
  assert.equal(dom.doc.activeElement, byClass(panels(dom.root)[0]!, 'as-back')[0]);
  app.stop();
});

test('a node that is gone: the Worker answers found:false and the request is null, so the page opens nothing; a found node gives its stacks', async () => {
  const sent: Msg[] = [];
  let push: (m: WorkerMsg) => void = () => undefined;
  const client = { send: (m: Msg) => { sent.push(m); }, onMessage: (f: (m: WorkerMsg) => void) => { push = f; } } as never;
  const r = new Requests(client);
  const gone = r.treeContents('p:1');
  push({ type: 'tree-contents', gen: (sent[0] as { gen: number }).gen, key: 'p:1', found: false, items: 0, stacks: [] });
  assert.equal(await gone, null);
  const here = r.treeContents('p:2');
  push({ type: 'tree-contents', gen: (sent[1] as { gen: number }).gen, key: 'p:2', found: true, items: 2, stacks: [[34, 5]] });
  assert.deepEqual(await here, { items: 2, stacks: [[34, 5]] });
});
