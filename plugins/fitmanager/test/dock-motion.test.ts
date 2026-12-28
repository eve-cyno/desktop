// Motion board board-fitmanager-motion-2026-11-18: the proposals dock keeps one node per card and moves nothing it does not have to.
// "Renderer: the port keeps one node per card id and updates data-state and the children in place." A new key is a new node (it arrives, fm-rise); a state step is the same node;
// a card that goes takes .mo-leave and inert for --fm-dur-1 + 30 ms (0 at Off), focus never waits for the fade, a leaving card's buttons never count. The gap slides at Full only.
// The dock model is stubbed (the stub holds a model and fires its subscribers); the cards' own logic is tested in gui/fm-dock.test.ts. Synthetic text only.
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CardModel, Dock, DockModel } from '../src/app/dock.js';
import { mount as mountDock } from '../src/pages/dock-view.js';
import type { MotionLevel } from '../src/pages/theme.js';
import { makeDom, resetRecord, byClass, type FakeNode } from './fakedom.js';
import { manualClock, type ManualClock } from './clock.js';

beforeEach(() => resetRecord());
afterEach(() => resetRecord());              // the slide writes an inline transform the boards do not draw (the board script's own glue): the recorder of the next test starts clean

const card = (id: string, o: Partial<CardModel> = {}): CardModel => ({ id, state: 'pending', title: `Proposal ${id}`, meta: `From AI Chat ${id}`, line: null, figures: `figures ${id}`, note: null, rule: null, actions: ['preview', 'accept', 'reject'], acceptDisabled: false, ...o });
const checking = (id: string): CardModel => card(id, { state: 'checking', figures: null, actions: [] });

interface Rig {
  pane: () => FakeNode; list: () => FakeNode; cards: () => FakeNode[]; set(m: Partial<DockModel>): void; cardsIn(...c: CardModel[]): void; clock: ManualClock;
  calls: string[]; doc: ReturnType<typeof makeDom>['doc']; level: { v: MotionLevel | null }; destroy(): void;
}
function rig(start: MotionLevel | null | 'hookless' = 'full', ...first: CardModel[]): Rig {
  const calls: string[] = [];
  let model: DockModel = { visible: true, pinned: false, removedOldest: false, empty: false, groups: [{ key: '', header: null, cards: first }], batches: [], answers: [], shares: [], preview: null };
  const subs: Array<() => void> = [];
  const set = (m: Partial<DockModel>): void => { model = { ...model, ...m }; for (const f of [...subs]) f(); };
  const cardsIn = (...c: CardModel[]): void => { set({ groups: [{ key: '', header: null, cards: c }] }); };
  const dock = {
    model: () => model, subscribe: (fn: () => void) => { subs.push(fn); return () => undefined; }, setPinned: () => undefined, close: () => undefined, toggleGroup: () => undefined, noteAsk: () => undefined,
    noteAccepted: () => undefined, open: () => undefined, refresh: () => undefined, recheck: () => undefined, stop: () => undefined,
    reject: async (id: string, trusted: boolean) => { calls.push(`reject ${id} ${trusted}`); cardsIn(...model.groups[0]!.cards.filter((c) => c.id !== id)); return true; },
    accept: async (id: string, trusted: boolean) => { calls.push(`accept ${id} ${trusted}`); return true; },
    preview: async () => false, openDraft: async () => false, dismissGroup: async () => true, dismissAnswer: () => true, share: () => true, notNow: () => undefined, closePreview: () => undefined,
  } as unknown as Dock;
  const { doc } = makeDom();
  const clock = manualClock();
  const level = { v: start === 'hookless' ? null : start };
  const v = mountDock(doc as unknown as Document, dock, { ...(start === 'hookless' ? {} : { level: () => level.v }), clock });
  const pane = v.pane() as unknown as FakeNode;
  (doc as unknown as { body: FakeNode }).body.appendChild(pane);
  const list = (): FakeNode => byClass(pane, 'fm-dock-l')[0]!;
  return { pane: () => pane, list, cards: () => byClass(pane, 'fm-card'), set, cardsIn, clock, calls, doc, level, destroy: () => { v.destroy(); } };
}
const live = (r: Rig): FakeNode[] => r.cards().filter((c) => !c.classNames().includes('mo-leave'));
const titles = (r: Rig): string[] => r.cards().map((c) => c.children[0]!.textContent);
const inertOf = (n: FakeNode): boolean => (n as unknown as { inert?: boolean }).inert === true;

describe('M10: one node per card id, updated in place', () => {
  test('a state change keeps the node: data-state moves, what did not change is the same child, what joins is new (it fades in once)', () => {
    const r = rig('full', checking('a'));
    const node = r.cards()[0]!;
    const title = node.children[0]!, meta = node.children[1]!;
    assert.equal(node.getAttribute('data-state'), 'checking');
    assert.deepEqual(node.children.map((c) => c.classNames()[0]), ['fm-card-t', 'fm-card-m', 'fm-card-s']);
    r.cardsIn(card('a'));
    assert.equal(r.cards().length, 1);
    assert.equal(r.cards()[0], node, 'the same article');
    assert.equal(node.getAttribute('data-state'), 'pending');
    assert.deepEqual(node.children.map((c) => c.classNames()[0]), ['fm-card-t', 'fm-card-m', 'fm-card-n', 'fm-acts'], 'the status line went, the figures and the actions joined');
    assert.equal(node.children[0], title); assert.equal(node.children[1], meta);
    const figures = node.children[2]!, acts = node.children[3]!;
    r.cardsIn(card('a', { figures: 'figures a, changed' }));
    assert.equal(node.children[3], acts, 'the action row is not drawn again: it would replay its fade');
    assert.notEqual(node.children[2], figures); assert.equal(node.children[2]!.textContent, 'figures a, changed');
    r.cardsIn(card('a', { figures: 'figures a, changed', acceptDisabled: true }));
    assert.notEqual(node.children[3], acts, 'a changed row is drawn again');
    assert.deepEqual(node.children[3]!.children.filter((b) => b.hasAttribute('disabled')).map((b) => b.textContent), ['Accept as draft']);
  });
  test('the batch, share and answer cards are keyed the same way: a new text is the same node', () => {
    const r = rig('full');
    r.set({ batches: [{ askId: 'b1', text: 'AI Chat: 1 draft ready.' }], shares: [{ id: 7, text: 'Share Vela Nyx?' }], answers: [{ askId: 'a1', meta: 'm1', text: 'answer one' }] });
    const by = (s: string): FakeNode => r.cards().find((c) => c.getAttribute('data-state') === s)!;
    const [b, sh, an] = [by('batch'), by('share'), by('answer')];
    assert.ok(b && sh && an);
    r.set({ batches: [{ askId: 'b1', text: 'AI Chat: 2 drafts ready.' }], answers: [{ askId: 'a1', meta: 'm1', text: 'answer two' }] });
    assert.equal(by('batch'), b); assert.equal(by('share'), sh); assert.equal(by('answer'), an);
    assert.equal(b.children[0]!.textContent, 'AI Chat: 2 drafts ready.');
    assert.equal(byClass(an, 'fm-quote')[0]!.textContent, 'answer two');
  });
  // A card in a section is under a header; every join or leave changes the header, which is replaced in place. Counting the inserts of a node that is already in the document counts the
  // restarts of fm-rise and fm-in a real engine would do (an insert restarts the CSS animation of the node).
  const head = (n: number) => ({ label: 'Asked now', text: 'Asked now', full: null, sr: null, count: String(n), collapsed: false });
  const inserts = (r: Rig, f: () => void): FakeNode[] => {
    const moved: FakeNode[] = [];
    const proto = Object.getPrototypeOf(r.list()) as { insertBefore: (n: FakeNode, ref: FakeNode | null) => FakeNode };
    const was = proto.insertBefore;
    proto.insertBefore = function (this: FakeNode, n: FakeNode, ref: FakeNode | null): FakeNode { if (n.parentNode !== null) moved.push(n); return was.call(this, n, ref); };
    try { f(); } finally { proto.insertBefore = was; }
    return moved;
  };
  const section = (...c: CardModel[]): Partial<DockModel> => ({ groups: [{ key: 'ask1', header: head(c.length), cards: c }] });
  test('a card that joins a section does not move the cards that are in it (its header is replaced in place)', () => {
    const r = rig('full');
    r.set(section(checking('a')));
    const [a] = r.cards();
    const oldHead = byClass(r.pane(), 'fm-dkg-h')[0]!;
    const moved = inserts(r, () => r.set(section(checking('a'), checking('b'))));
    assert.equal(r.cards().length, 2);
    assert.equal(r.cards()[0], a, 'the same article');
    assert.notEqual(byClass(r.pane(), 'fm-dkg-h')[0], oldHead, 'the header was rebuilt (its count changed)');
    assert.deepEqual(moved.filter((n) => n.classNames().includes('fm-card')).map((n) => n.children[0]!.textContent), [], 'no card that was in the document was inserted again');
    assert.equal(moved.length, 0);
  });
  test('a card that goes from a section leaves the others where they are, and itself where it stood (under the header, not above it)', async () => {
    const r = rig('full');
    r.set(section(checking('a'), checking('b'), checking('c')));
    const [a, b, c] = r.cards();
    const moved = inserts(r, () => r.set(section(checking('a'), checking('c'))));
    assert.equal(moved.length, 0, 'no insert of a node that was in the document');
    const sec = byClass(r.pane(), 'fm-dkg')[0]!;
    assert.equal(sec.children[0]!.classNames()[0], 'fm-dkg-h', 'the header is still first');
    assert.deepEqual(sec.children.slice(1), [a, b, c], 'the card that goes fades where it stood');
    assert.ok(b!.classNames().includes('mo-leave'));
    await r.clock.advance(150);
    assert.deepEqual(byClass(r.pane(), 'fm-dkg')[0]!.children.slice(1), [a, c]);
  });
  test('the last card of a section that goes fades at the end of the section, under the header', async () => {
    const r = rig('full');
    r.set(section(checking('a'), checking('b')));
    r.set(section(checking('a')));
    const sec = byClass(r.pane(), 'fm-dkg')[0]!;
    assert.equal(sec.children[0]!.classNames()[0], 'fm-dkg-h');
    assert.equal(sec.children.length, 3);
    assert.ok(sec.children[2]!.classNames().includes('mo-leave'));
  });
  test('a node that really has to move is moved with moveBefore where the engine has it, and with insertBefore where it has not', () => {
    for (const has of [true, false]) {
      const r = rig('full');
      r.set({ groups: [{ key: 'g1', header: head(1), cards: [checking('a')] }, { key: 'g2', header: head(1), cards: [checking('b')] }] });
      const calls: string[] = [];
      const list = r.list() as unknown as Record<string, unknown>;
      if (has) list.moveBefore = function (this: FakeNode, n: FakeNode, ref: FakeNode | null) { calls.push('moveBefore'); return Object.getPrototypeOf(this).insertBefore.call(this, n, ref); };
      const was = list.insertBefore as (n: FakeNode, ref: FakeNode | null) => FakeNode;
      list.insertBefore = function (this: FakeNode, n: FakeNode, ref: FakeNode | null) { if (n.parentNode !== null) calls.push('insertBefore'); return was.call(this, n, ref); };
      r.set({ groups: [{ key: 'g2', header: head(1), cards: [checking('b')] }, { key: 'g1', header: head(1), cards: [checking('a')] }] });   // the newer ask sorts first
      assert.deepEqual(calls.length > 0 ? [...new Set(calls)] : [], [has ? 'moveBefore' : 'insertBefore']);
    }
  });
  test('a null level follows the system setting: Full slides when the system does not ask for less, nothing moves when it does or when there is no way to ask', () => {
    for (const [system, slides] of [[{ matchMedia: () => ({ matches: false }) }, true], [{ matchMedia: () => ({ matches: true }) }, false], [null, false]] as const) {
      const r = rig(null, card('a'), card('b'));
      (r.doc as unknown as { defaultView: unknown }).defaultView = system;
      const moves: string[] = [];
      r.cards().forEach((n, i) => {
        (n as unknown as { getBoundingClientRect: () => object }).getBoundingClientRect = () => { const top = 100 * r.list().children.indexOf(n); return { x: 0, y: top, width: 100, height: 90, top, left: 0, right: 100, bottom: top + 90 }; };
        const set = n.style.setProperty.bind(n.style);
        n.style.setProperty = (k: string, v: string): void => { if (k === 'transform') moves.push(`${i}: ${v}`); set(k, v); };
        void n;
      });
      r.cardsIn(card('n'), card('a'), card('b'));
      assert.equal(moves.length > 0, slides, JSON.stringify(system));
    }
  });
  test('a new proposal adds one node; the cards that were there stay the same nodes', () => {
    const r = rig('full', card('a'), card('b'));
    const [a, b] = r.cards();
    r.cardsIn(card('n'), card('a'), card('b'));
    assert.equal(r.cards().length, 3);
    assert.deepEqual(titles(r), ['Proposal n', 'Proposal a', 'Proposal b']);
    assert.equal(r.cards()[1], a); assert.equal(r.cards()[2], b);
  });
  test('a render with nothing changed draws nothing again (the live list announces what is new and nothing else)', () => {
    const r = rig('full', card('a'));
    const [a, ...kids] = [r.cards()[0]!, ...r.cards()[0]!.children];
    r.cardsIn(card('a'));
    assert.equal(r.cards()[0], a); assert.deepEqual(r.cards()[0]!.children, kids);
  });
});

describe('M10: a card that goes leaves with .mo-leave and inert for --fm-dur-1 + 30 ms (0 at Off)', () => {
  test('Full: still in the list, faded and inert, gone at 150 ms and not before', async () => {
    const r = rig('full', card('a'), card('b'));
    const a = r.cards()[0]!;
    r.cardsIn(card('b'));
    assert.deepEqual(titles(r), ['Proposal a', 'Proposal b'], 'it stays where it stood');
    assert.ok(a.classNames().includes('mo-leave')); assert.equal(inertOf(a), true);
    assert.equal(live(r).length, 1);
    await r.clock.advance(149);
    assert.deepEqual(titles(r), ['Proposal a', 'Proposal b']);
    await r.clock.advance(1);
    assert.deepEqual(titles(r), ['Proposal b']);
    assert.equal(a.parentNode, null);
  });
  test('Reduced and a host that sends no level fade the same 150 ms; Off, and a dock without a level hook, remove at once', async () => {
    for (const [lvl, wait] of [['reduced', 150], [null, 150], ['off', 0], ['hookless', 0]] as const) {
      const r = rig(lvl, card('a'), card('b'));
      r.cardsIn(card('b'));
      assert.deepEqual(titles(r), wait === 0 ? ['Proposal b'] : ['Proposal a', 'Proposal b'], String(lvl));
      await r.clock.advance(wait);
      assert.deepEqual(titles(r), ['Proposal b'], String(lvl));
      assert.equal(r.clock.pending(), 0, `${String(lvl)}: no timer left`);
      r.destroy();
    }
  });
  test('the level is read when the card goes: a change to Off between renders is followed', async () => {
    const r = rig('full', card('a'), card('b'));
    r.level.v = 'off';
    r.cardsIn(card('b'));
    assert.deepEqual(titles(r), ['Proposal b']);
  });
  test('the leaving card sits in a group in place; a group that goes with its last card takes the card with it at once', async () => {
    const r = rig('full');
    const head = { label: 'Asked 14:02', text: 'Asked 14:02', full: null, sr: null, count: '2', collapsed: false };
    const groups = (...ids: string[]): Partial<DockModel> => ({ groups: [{ key: 'g1', header: ids.length === 0 ? null : head, cards: ids.map((i) => card(i)) }] });
    r.set(groups('a', 'b'));
    const sec = byClass(r.pane(), 'fm-dkg')[0]!;
    const a = r.cards()[0]!;
    r.set(groups('b'));
    assert.deepEqual(titles(r), ['Proposal a', 'Proposal b']);
    assert.equal(a.parentNode, sec, 'inside its section');
    await r.clock.advance(150);
    assert.deepEqual(titles(r), ['Proposal b']);
    r.set({ groups: [] });
    assert.equal(byClass(r.pane(), 'fm-dkg').length, 0, 'the section goes with its last card');
    assert.equal(r.cards().length, 0);
    await r.clock.advance(1000);
  });
  test('a key that comes back while its old card still fades: one card, the old node is gone at once', async () => {
    const r = rig('full', card('a'), card('b'));
    const old = r.cards()[0]!;
    r.cardsIn(card('b'));
    await r.clock.advance(50);
    r.cardsIn(card('a'), card('b'));
    assert.deepEqual(titles(r), ['Proposal a', 'Proposal b']);
    assert.equal(old.parentNode, null);
    assert.equal(live(r).length, 2); assert.equal(r.cards().length, 2);
    await r.clock.advance(1000);
    assert.equal(r.cards().length, 2, 'the cancelled timer does not remove the new node');
  });
  test('focus never waits for the fade: Reject hands it to the next card at once, while the old card still fades', async () => {
    const r = rig('full', card('a'), card('b'));
    const [a, b] = r.cards();
    const reject = byClass(a!, 'fm-acts')[0]!.children.find((x) => x.textContent === 'Reject')!;
    reject.focus();
    reject.dispatch('click');
    await r.clock.flush();
    assert.equal(r.doc.activeElement, b, 'focus is on the next card');
    assert.ok(a!.classNames().includes('mo-leave') && a!.parentNode !== null, 'the old one is still fading');
    assert.deepEqual(r.calls, ['reject a true']);
  });
  test('a leaving card\'s buttons never count: a press on them does nothing', async () => {
    const r = rig('full', card('a'), card('b'));
    const a = r.cards()[0]!;
    r.cardsIn(card('b'));
    for (const b of a.querySelectorAll('button')) { assert.equal(b.closest('.mo-leave'), a); b.dispatch('click'); }
    await r.clock.flush();
    assert.deepEqual(r.calls, []);
  });
  test('the live cards are the ones the focus order counts: after a card goes, Reject on the next one hands the focus to the one after it, not to the fading one', async () => {
    const r = rig('full', card('a'), card('b'), card('c'));
    r.cardsIn(card('b'), card('c'));                                // a fades
    const [, b, c] = r.cards();
    byClass(b!, 'fm-acts')[0]!.children.find((x) => x.textContent === 'Reject')!.dispatch('click');
    await r.clock.flush();
    assert.equal(r.doc.activeElement, c);
  });
});

describe('M10: the gap slides at Full only (first, last, invert, play)', () => {
  /** Lays the cards out 100 px apart, in list order, the fading ones included; the moves are recorded. */
  function layout(r: Rig): { moves: string[] } {
    const moves: string[] = [];
    const place = (n: FakeNode): void => {
      (n as unknown as { getBoundingClientRect: () => object }).getBoundingClientRect = () => { const top = 100 * (r.list().children.indexOf(n)); return { x: 0, y: top, width: 100, height: 90, top, left: 0, right: 100, bottom: top + 90 }; };
      const set = n.style.setProperty.bind(n.style);
      n.style.setProperty = (k: string, v: string): void => { if (k === 'transform') moves.push(`${n.children[0]!.textContent}: ${v}`); set(k, v); };
    };
    r.cards().forEach(place);
    return { moves };
  }
  test('Full: when the fading card goes, the cards below slide up from where they stood (mo-move for the slide, off again after it)', async () => {
    const r = rig('full', card('a'), card('b'), card('c'));
    const { moves } = layout(r);
    const [, b, c] = r.cards();
    r.cardsIn(card('b'), card('c'));
    await r.clock.advance(150);
    assert.deepEqual(moves, ['Proposal b: translate(0px,100px)', 'Proposal c: translate(0px,100px)']);
    assert.ok(b!.classNames().includes('mo-move') && c!.classNames().includes('mo-move'));
    await r.clock.advance(240);
    assert.ok(!b!.classNames().includes('mo-move'), 'the class goes after --fm-dur-2 + 60 ms');
    assert.equal(r.clock.pending(), 0);
  });
  test('Full: a card that joins above the others pushes them down, and they slide from where they stood', () => {
    const r = rig('full', card('a'), card('b'));
    const { moves } = layout(r);
    r.cardsIn(card('n'), card('a'), card('b'));
    assert.deepEqual(moves.sort(), ['Proposal a: translate(0px,-100px)', 'Proposal b: translate(0px,-100px)']);
  });
  test('Reduced, Off and an unknown level: the gap closes at once, nothing is measured or moved', async () => {
    for (const lvl of ['reduced', 'off', null] as const) {
      const r = rig(lvl, card('a'), card('b'));
      const { moves } = layout(r);
      r.cardsIn(card('n'), card('a'), card('b'));
      r.cardsIn(card('n'), card('b'));
      await r.clock.advance(1000);
      assert.deepEqual(moves, [], String(lvl));
      assert.equal(r.cards().some((c) => c.classNames().includes('mo-move')), false, String(lvl));
    }
  });
});

describe('M10: destroy', () => {
  test('timers are cleared with the view', async () => {
    const r = rig('full', card('a'), card('b'));
    r.cardsIn(card('b'));
    assert.ok(r.clock.pending() > 0);
    r.destroy();
    assert.equal(r.clock.pending(), 0);
  });
});
