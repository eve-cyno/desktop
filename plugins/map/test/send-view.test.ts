// The panel's Undo button (board 8) and the tip order in "Send to EVE" (pages/send-view.ts) against the minimal fake DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SendModel } from '../src/logic/sendflow.js';
import { mountSend } from '../src/pages/send-view.js';
import { indexOf } from '../src/data/universe.js';
import { findRoute } from '../src/logic/route.js';
import { bundled } from './bundled.js';
import { El, doc } from './fakedom.js';

(globalThis as any).document = doc;
const u = bundled();
const flush = (): Promise<void> => new Promise(r => setImmediate(r));

function rig(over: { undoable?: boolean } = {}) {
  const root = new El('div', doc), box = new El('div', doc), used = new El('button', doc), menu = new El('div', doc);
  box.setAttribute('data-t', 'send'); used.setAttribute('data-t', 'route-used'); menu.setAttribute('data-t', 'route-used-menu'); root.append(box, used, menu);
  const store: Record<string, unknown> = {};
  const model = new SendModel({ storage: { get: async ({ key }) => store[key], set: async ({ key, value }) => { store[key] = value; } }, universe: () => u }, { characterIds: [], every: false });
  const calls: string[] = [];
  const state = { undoable: over.undoable ?? false };
  const view = mountSend(root as unknown as HTMLElement, model, { use: () => {}, names: () => '', undo: () => calls.push('undo'), undoable: () => state.undoable });
  view.setRoute({ path: [0, 1], from: 0, to: 1, mode: 'fastest', avoid: [], useJb: true });
  return { box, calls, state, view, model };
}

test('the panel Undo button is the board one: button.map-btn.sm with the inline align-self, before the tip, which stays the last child', () => {
  const t = rig({ undoable: true }); t.model.clearResult(); t.view.setRoute({ path: [0, 1], from: 0, to: 1, mode: 'fastest', avoid: [], useJb: true });
  const kids = t.box.kids, undo = kids.find(k => k.getAttribute('data-t') === 'send-undo')!;
  assert.ok(undo, 'the button is built');
  assert.equal(undo.tag, 'button'); assert.equal(undo.className, 'map-btn sm'); assert.equal(undo.textContent, 'Undo'); assert.equal(undo.style.alignSelf, 'flex-start');
  assert.equal(undo.hidden, false);
  const tip = kids[kids.length - 1];
  assert.equal(tip.getAttribute('data-t'), 'send-tip'); assert.equal(tip.textContent, 'Right-click a system on the map to route and send without this panel.');
  assert.equal(kids.indexOf(undo), kids.length - 2, 'the Undo line is just before the tip');
  assert.ok(kids.indexOf(undo) > kids.findIndex(k => k.getAttribute('data-t') === 'send-result'), 'after the result lines');
});

test('the Undo button shows only while there is a send to undo, and one click is one undo call', () => {
  const t = rig();
  const undo = () => t.box.kids.find(k => k.getAttribute('data-t') === 'send-undo')!;
  assert.equal(undo().hidden, true, 'nothing to undo');
  t.state.undoable = true; t.view.setRoute({ path: [0, 1], from: 0, to: 1, mode: 'fastest', avoid: [], useJb: true });
  assert.equal(undo().hidden, false);
  undo().fire('click');
  assert.deepEqual(t.calls, ['undo']);
});

test('every jump forced by the avoid list: the switch is on and disabled, not clickable-but-dead', () => {
  const J = indexOf(u, 30000142), A = indexOf(u, 30002187);
  const plain = findRoute(u, J, A, 'fastest', new Set())!, avoid = [u.ids[plain[5]]];
  const path = findRoute(u, J, A, 'fastest', new Set([plain[5]]))!;
  const box = new El('div', doc), used = new El('button', doc), menu = new El('div', doc), root = new El('div', doc);
  box.setAttribute('data-t', 'send'); used.setAttribute('data-t', 'route-used'); menu.setAttribute('data-t', 'route-used-menu'); root.append(box, used, menu);
  let rules = { avoid, throughZarzakh: false };
  const model = new SendModel({ characters: { list: async () => [], groups: async () => [] }, esi: { setWaypoints: async () => [] }, storage: { get: async () => undefined, set: async () => true }, universe: () => u, rules: () => rules }, { characterIds: [], every: false });
  const view = mountSend(root as unknown as HTMLElement, model, { use: () => {}, names: () => '' });
  const every = () => box.kids.find(k => k.getAttribute('data-t') === 'send-every')!;
  view.setRoute({ path, from: u.ids[J], to: u.ids[A], mode: 'fastest', avoid, useJb: false });
  assert.equal(every().getAttribute('aria-checked'), 'true');
  assert.equal(every().getAttribute('aria-disabled'), 'true');
  rules = { avoid: [], throughZarzakh: false };
  view.setRoute({ path: plain, from: u.ids[J], to: u.ids[A], mode: 'fastest', avoid: [], useJb: false });
  assert.equal(every().getAttribute('aria-checked'), 'false');
  assert.equal(every().getAttribute('aria-disabled'), 'false');
});
