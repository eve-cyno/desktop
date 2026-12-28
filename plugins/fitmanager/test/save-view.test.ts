// Save to game and Delete from game on the fake DOM, with a fake esi namespace that records every write call.
// What is pinned: only a trusted event opens a dialog or reaches the host; one press is one call and nothing is sent again; nothing claims a result before the host's answer;
// an unclear answer gets its own message (never a success, never the failure one) and leaves no button that sends again; every save text is the board's; the saving-off hold follows the picker.
// Names of characters, fits and items are invented.
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardFacts, drawnOffBoards } from './boards.js';
import { byClass, byName, byRole, makeDom, resetRecord, type FakeNode } from './fakedom.js';
import { createSaveGame, WRITE_SCOPE, type SaveGameDeps } from '../src/app/save.js';
import type { EngineFit } from '../src/engine/types.js';
import { t } from '../src/logic/strings.js';
import { entryMenu } from '../src/pages/menus.js';
import { mount, type SaveSource } from '../src/pages/save-view.js';

beforeEach(() => resetRecord());
const facts = boardFacts();
after(() => { assert.deepEqual(drawnOffBoards(facts), []); });

const asDoc = (d: unknown): Document => d as Document;
const asEl = (n: unknown): HTMLElement => n as HTMLElement;
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r)); };
interface Deferred<T> { promise: Promise<T>; resolve(v: T): void }
const deferred = <T>(): Deferred<T> => { let resolve!: (v: T) => void; const promise = new Promise<T>((a) => { resolve = a; }); return { promise, resolve }; };
const hostError = (code: string, message: string): Error => Object.assign(new Error(message), { code });

const A = 9001, B = 9002;
const CHARS = [{ id: A, name: 'Test Pilot A' }, { id: B, name: 'Test Pilot B' }];
const FIT = {} as EngineFit;
const TRUSTED = { isTrusted: true };
const BODY_ITEMS = [{ type_id: 2873, flag: 'HiSlot0', quantity: 1 }];

interface Rig {
  doc: FakeNode['doc']; root: FakeNode; view: ReturnType<typeof mount>;
  saves: unknown[]; deletes: unknown[]; rereads: number[]; opens: unknown[]; sources: number;
  onSave(f: () => Promise<unknown>): void; onDelete(f: () => Promise<unknown>): void;
}
function rig(o: { granted?: string[]; noWrites?: boolean; dropped?: Array<{ typeId: number; reason: string }>; canFly?: (id: number) => boolean | null; prepareFails?: boolean; rereadWait?: Promise<void>; noItems?: boolean; openCharacters?: boolean; flyGate?: Promise<void> } = {}): Rig {
  const { doc, root } = makeDom();
  const saves: unknown[] = []; const deletes: unknown[] = []; const rereads: number[] = []; const opens: unknown[] = [];
  let nextSave: () => Promise<unknown> = () => Promise.resolve({ status: 'saved', fittingId: 77 });
  let nextDelete: () => Promise<unknown> = () => Promise.resolve({ status: 'deleted' });
  const esi = {
    saveFitting: (p: unknown) => { saves.push(p); return nextSave(); },
    deleteFitting: (p: unknown) => { deletes.push(p); return nextDelete(); },
  };
  const engine = {
    toEsi: async (_fit: EngineFit, name: string, description: string) => (o.prepareFails === true ? Promise.reject(new Error('engine down')) : { body: { name, description, ship_type_id: 587, items: o.noItems === true ? [] : BODY_ITEMS }, dropped: o.dropped ?? [], truncated: { name: false, description: false } }),
    itemInfo: async (ids: number[]) => new Map(ids.map((id) => [id, { typeId: id, name: `Test booster ${id}` }])),
    fromEsi: async () => ({ fit: FIT, name: '', description: '', unmapped: [], hash: 'h', hashVersion: 1, designKey: 'k' }),
    render: async (_fit: EngineFit, name: string) => `[Test hull, ${name}]\nTest module I\n\nTest drone I x2`,
  } as unknown as SaveGameDeps['engine'];
  const game = createSaveGame({
    esi: () => (o.noWrites === true ? {} : esi) as never,
    permissions: { get: async () => ({ granted: { esi: o.granted ?? [WRITE_SCOPE] } }) },
    engine, reread: (id) => { rereads.push(id); return o.rereadWait; },
  });
  const view = mount(asDoc(doc), asEl(root), {
    game, characters: () => CHARS, count: (id) => (id === A ? 12 : null), canFly: async (_f, id) => { await o.flyGate; return o.canFly?.(id) ?? true; }, preferred: () => null,
    ...(o.openCharacters === true ? { openCharacters: (id: number) => { opens.push({ characterId: id }); } } : {}),
  });
  const r: Rig = { doc, root, view, saves, deletes, rereads, opens, sources: 0, onSave: (f) => { nextSave = f; }, onDelete: (f) => { nextDelete = f; } };
  return r;
}
const source = (x: Rig, over: Partial<SaveSource> = {}) => async (): Promise<SaveSource> => { x.sources++; return { fit: FIT, name: 'Test fit', description: 'A test.', replace: null, ...over }; };
async function openSave(x: Rig, over: Partial<SaveSource> = {}): Promise<FakeNode> {
  assert.equal(x.view.openSave(TRUSTED, source(x, over)), true);
  await flush();
  const d = byRole(x.root, 'dialog')[0];
  assert.ok(d, 'SG-1 is open');
  return d;
}
const dialogOf = (x: Rig): FakeNode | undefined => byRole(x.root, 'dialog')[0] ?? byRole(x.root, 'alertdialog')[0];
const saveBtn = (d: FakeNode): FakeNode | undefined => byName(d, t('fm.sg.1.act.save'), 'button')[0];
const toasts = (root: FakeNode): string[] => byClass(root, 'fm-toast').map((n) => n.querySelector('p')!.textContent);
/** The note under a disabled Save: a p.fm-hint with role=status (the count hint is a span). */
const why = (d: FakeNode): FakeNode[] => byClass(d, 'fm-hint').filter((n) => n.hasAttribute('role'));
const notes = (root: FakeNode): string[] => byClass(root, 'fm-msg').map((n) => n.textContent);
const disabled = (n: FakeNode | undefined): boolean => n?.hasAttribute('disabled') === true;
const pick = (d: FakeNode, id: number): void => { const s = d.querySelector('select')!; s.value = String(id); s.dispatch('change'); };
const typeIn = (n: FakeNode, v: string): void => { n.value = v; n.dispatch('input'); };
const press = async (n: FakeNode | undefined): Promise<void> => { assert.ok(n); n.dispatch('click'); await flush(); };

describe('save-untrusted-click: only the user\'s own click opens SG-1 or reaches the host', () => {
  test('a synthetic click on Save to game opens nothing and reads nothing; a trusted one opens SG-1', async () => {
    const x = rig();
    const opener = x.doc.createElement('button');
    x.root.appendChild(opener);
    opener.addEventListener('click', (ev) => { x.view.openSave(ev as unknown as { isTrusted: boolean }, source(x)); });
    opener.click();                                                             // HTMLElement.click(): never trusted
    await flush();
    assert.equal(dialogOf(x), undefined); assert.equal(x.sources, 0); assert.deepEqual(x.saves, []);
    opener.dispatch('click');                                                   // the user's click
    await flush();
    assert.ok(dialogOf(x)); assert.equal(x.sources, 1);
  });
  test('openSave with an untrusted event returns false and draws nothing', async () => {
    const x = rig();
    assert.equal(x.view.openSave({ isTrusted: false }, source(x)), false);
    await flush();
    assert.equal(dialogOf(x), undefined); assert.equal(x.sources, 0);
  });
  test('a synthetic click on the dialog\'s Save to game makes no host call', async () => {
    const x = rig(); const d = await openSave(x);
    assert.equal(disabled(saveBtn(d)), false);
    saveBtn(d)!.click();
    await flush();
    assert.deepEqual(x.saves, []); assert.deepEqual(toasts(x.root), []);
  });
});

describe('SG-1 the form', () => {
  test('character, name, description, every line, the count from the library rows; Save sends the body once with the typed name and description', async () => {
    const x = rig(); const d = await openSave(x);
    assert.equal(d.getAttribute('aria-label'), t('fm.sg.1.title'));
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, t('fm.sg.1.count', { name: 'Test Pilot A', count: 12 }), 'save-count');
    assert.equal(byClass(d, 'fm-hint')[0]!.textContent, 'Test Pilot A has 12 saved fittings.');
    assert.deepEqual(byClass(d, 'fm-count').map((n) => n.textContent), ['8/50', '7/500']);
    assert.deepEqual(byClass(d, 'fm-lines')[0]!.querySelectorAll('li').map((n) => n.textContent), ['[Test hull, Test fit]', 'Test module I', 'Test drone I x2']);
    assert.equal(byClass(d, 'fm-opts').length, 0, 'no Replace offered for a fit with no in-game source');
    typeIn(d.querySelector('input[type="text"]')!, 'Renamed fit');
    typeIn(d.querySelector('textarea')!, 'New text.');
    await press(saveBtn(d));
    assert.deepEqual(x.saves, [{ characterId: A, fitting: { name: 'Renamed fit', description: 'New text.', ship_type_id: 587, items: BODY_ITEMS } }]);
  });
  test('save-blank-name: a blank name disables Save and shows the name note; a 51-character name shows SG-2 and disables Save; 501 in the description shows SG-3', async () => {
    const x = rig(); const d = await openSave(x);
    const name = d.querySelector('input[type="text"]')!; const desc = d.querySelector('textarea')!;
    typeIn(name, '   ');
    assert.equal(disabled(saveBtn(d)), true); assert.deepEqual(notes(d), []); assert.equal(byRole(d, 'alert').length, 0);
    assert.deepEqual(why(d).map((n) => n.textContent), [t('fm.sg.1.noteName')]);
    typeIn(name, 'n'.repeat(51));
    assert.equal(disabled(saveBtn(d)), true); assert.equal(why(d).length, 0, 'SG-2 has its own text');
    assert.deepEqual(byRole(d, 'alert').map((n) => n.textContent), [t('fm.sg.2')]);
    assert.equal(byClass(d, 'fm-count')[0]!.textContent, '51/50');
    assert.ok(name.parentNode!.classNames().includes('is-bad'));
    typeIn(name, 'n'.repeat(50));
    assert.equal(disabled(saveBtn(d)), false); assert.equal(byRole(d, 'alert').length, 0);
    typeIn(desc, 'd'.repeat(501));
    assert.deepEqual(byRole(d, 'alert').map((n) => n.textContent), [t('fm.sg.3')]);
    assert.equal(disabled(saveBtn(d)), true);
    await press(saveBtn(d));
    assert.deepEqual(x.saves, [], 'a press on a disabled form makes no call');
  });
  test('the note under a disabled Save: blank name (empty, white space, invisible only), p.fm-hint role=status, last in the body; gone when the name is filled', async () => {
    const x = rig(); const d = await openSave(x, { name: '' });
    const name = d.querySelector('input[type="text"]')!;
    const body = byClass(d, 'fm-dlg-b')[0]!;
    for (const blank of ['', '   ', '\u200e\u202a\u2066', ' \u200f \t']) {
      typeIn(name, blank);
      const w = why(d);
      assert.equal(w.length, 1, JSON.stringify(blank));
      assert.equal(w[0]!.tagName.toLowerCase(), 'p'); assert.equal(w[0]!.getAttribute('role'), 'status'); assert.ok(w[0]!.classNames().includes('fm-hint'));
      assert.equal(w[0]!.textContent, 'Give the fit a name to save it.');
      assert.ok(body.children[body.children.length - 1] === w[0], 'at the end of the dialog body');
      assert.equal(disabled(saveBtn(d)), true);
    }
    typeIn(name, 'Test fit');
    assert.equal(why(d).length, 0); assert.equal(disabled(saveBtn(d)), false);
    typeIn(name, '');
    assert.equal(why(d).length, 1);
  });
  test('the fit cannot be prepared: Save off and the prepare note; the name note wins while the name is blank, and neither shows before the source is read', async () => {
    const x = rig({ prepareFails: true });
    assert.equal(x.view.openSave(TRUSTED, source(x)), true);
    assert.equal(why(byRole(x.root, 'dialog')[0]!).length, 0, 'nothing before the source is read');
    await flush();
    const d = byRole(x.root, 'dialog')[0]!;
    assert.deepEqual(why(d).map((n) => n.textContent), ['This fit cannot be prepared for the game.']);
    assert.equal(why(d)[0]!.getAttribute('role'), 'status'); assert.ok(why(d)[0]!.classNames().includes('fm-hint'));
    assert.equal(disabled(saveBtn(d)), true);
    typeIn(d.querySelector('input[type="text"]')!, '');
    assert.deepEqual(why(d).map((n) => n.textContent), [t('fm.sg.1.noteName')]);
    typeIn(d.querySelector('input[type="text"]')!, 'Test fit');
    assert.deepEqual(why(d).map((n) => n.textContent), [t('fm.sg.1.notePrepare')]);
  });
  test('no note under Save for SG-3, SG-6, SG-7 (their own text), nor on a ready form', async () => {
    const x = rig(); const d = await openSave(x);
    assert.equal(why(d).length, 0);
    typeIn(d.querySelector('textarea')!, 'd'.repeat(501));
    assert.equal(disabled(saveBtn(d)), true); assert.equal(why(d).length, 0);
    typeIn(d.querySelector('textarea')!, 'ok');
    x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(saveBtn(d));
    assert.equal(disabled(saveBtn(d)), true); assert.deepEqual(notes(d), [t('fm.sg.6', { name: 'Test Pilot A' })]); assert.equal(why(d).length, 0);
    const y = rig({ granted: [] }); const e = await openSave(y);
    assert.deepEqual(notes(e), [t('fm.sg.7')]); assert.equal(disabled(saveBtn(e)), true); assert.equal(why(e).length, 0);
  });
  test('SG-4 names the items left out; SG-5 warns for a character who cannot fly it and Save stays on', async () => {
    const x = rig({ dropped: [{ typeId: 7001, reason: 'implant' }], canFly: (id) => id !== B });
    const d = await openSave(x);
    assert.deepEqual(notes(d), [t('fm.sg.4', { list: 'Test booster 7001' })]);
    pick(d, B); await flush();
    assert.deepEqual(notes(d), [t('fm.sg.4', { list: 'Test booster 7001' }), t('fm.sg.5', { name: 'Test Pilot B' })]);
    assert.equal(disabled(saveBtn(d)), false);
  });
  test('save-sg7: without the write item granted, SG-7 shows and Save is disabled; no host call', async () => {
    const x = rig({ granted: [] }); const d = await openSave(x);
    assert.deepEqual(notes(d), [t('fm.sg.7')]);
    assert.equal(disabled(saveBtn(d)), true);
    await press(saveBtn(d));
    assert.deepEqual(x.saves, []);
  });
  test('a host without the write calls counts as not allowed (SG-7)', async () => {
    const x = rig({ noWrites: true }); const d = await openSave(x);
    assert.deepEqual(notes(d), [t('fm.sg.7')]); assert.equal(disabled(saveBtn(d)), true);
  });
});

describe('one press, one call, nothing claimed before the answer', () => {
  test('SG-9 while the host answers; a second press makes no call; then SG-10, the list read once, no Save left', async () => {
    const x = rig(); const d = await openSave(x);
    const answer = deferred<unknown>();
    x.onSave(() => answer.promise);
    await press(saveBtn(d));
    assert.equal(x.saves.length, 1);
    assert.deepEqual(toasts(x.root), [t('fm.sg.9', { name: 'Test Pilot A' })], 'only "Saving to…" while the host answers');
    assert.equal(disabled(saveBtn(d)), true);
    saveBtn(d)!.dispatch('click'); await flush();
    assert.equal(x.saves.length, 1, 'a second press while a write is out makes no call');
    d.querySelector('.fm-dlg-h')!.querySelector('button')!.dispatch('click'); await flush();
    assert.ok(dialogOf(x), 'the dialog stays while the write is out');
    answer.resolve({ status: 'saved', fittingId: 77 });
    await flush();
    assert.deepEqual(toasts(x.root), [t('fm.sg.10', { name: 'Test Pilot A', fit: 'Test fit' })]);
    assert.equal(toasts(x.root)[0], "Saved to Test Pilot A as 'Test fit'. The game list can take up to 5 minutes to show it.");
    assert.equal(saveBtn(dialogOf(x)!), undefined, 'no Save to game after a result');
    assert.deepEqual(x.rereads, [A]);
    assert.equal(x.saves.length, 1);
  });
  test('save-unknown-rereads: {status: unknown} is SG-16, never a success or SG-15; the list is read once; no second save call, no button to send again', async () => {
    const x = rig(); const d = await openSave(x);
    x.onSave(() => Promise.resolve({ status: 'unknown' }));
    await press(saveBtn(d));
    await flush();
    assert.deepEqual(toasts(x.root), [t('fm.sg.16')]);
    assert.equal(toasts(x.root)[0], "Check the game's fittings before you try again.");
    const all = dialogOf(x)!.textContent;
    assert.ok(!all.includes('Saved') && !all.includes(t('fm.sg.15')) && !all.includes(t('fm.sg.10', { name: 'Test Pilot A', fit: 'Test fit' })), all);
    assert.equal(byClass(x.root, 'fm-toast')[0]!.getAttribute('data-tone'), 'warn');
    assert.equal(saveBtn(dialogOf(x)!), undefined);
    assert.deepEqual(x.rereads, [A]);
    assert.equal(x.saves.length, 1);
  });
  test('an answer that is not a documented shape is SG-16 as well (a saved without a fitting id, a garbage value)', async () => {
    for (const raw of [{ status: 'saved' }, { status: 'saved', fittingId: -1 }, 'ok', null, { status: 'done' }]) {
      const x = rig(); const d = await openSave(x);
      x.onSave(() => Promise.resolve(raw));
      await press(saveBtn(d));
      assert.deepEqual(toasts(x.root), [t('fm.sg.16')], JSON.stringify(raw));
      assert.deepEqual(x.rereads, [A], JSON.stringify(raw));
    }
  });
  test('cancelled in the host confirmation: no toast, the form stays, Save is on again; no re-read', async () => {
    const x = rig(); const d = await openSave(x);
    x.onSave(() => Promise.resolve({ status: 'cancelled' }));
    await press(saveBtn(d));
    assert.deepEqual(toasts(x.root), []); assert.ok(dialogOf(x));
    assert.equal(disabled(saveBtn(d)), false);
    assert.deepEqual(x.rereads, []); assert.equal(x.saves.length, 1);
  });
});

describe('every SG result code', () => {
  const cases: Array<[string, () => Promise<unknown>, string]> = [
    ['refused', () => Promise.resolve({ status: 'refused', message: 'Invalid fitting items' }), t('fm.sg.13', { message: 'Invalid fitting items' })],
    ['refused, full', () => Promise.resolve({ status: 'refused', message: 'Too many fittings' }), t('fm.sg.14', { name: 'Test Pilot A' })],
    ['not_permitted', () => Promise.reject(hostError('not_permitted', 'no user gesture')), t('fm.sg.8')],
    ['rate_limited', () => Promise.reject(hostError('rate_limited', 'busy')), t('fm.sg.15')],
    ['unavailable', () => Promise.reject(hostError('unavailable', 'down')), t('fm.sg.15')],
    ['timeout', () => Promise.reject(hostError('timeout', 'timed out before the request was sent')), t('fm.sg.15')],
    ['an unknown code', () => Promise.reject(hostError('internal', 'x')), t('fm.sg.15')],
    ['not_found', () => Promise.reject(hostError('not_found', 'no such character')), t('fm.sg.13', { message: 'no such character' })],
    ['bad_params', () => Promise.reject(hostError('bad_params', 'too many items')), t('fm.sg.13', { message: 'too many items' })],
  ];
  for (const [label, answer, text] of cases) {
    test(`${label}: its text; nothing was written, so the form stays with Save on; no re-read; one call`, async () => {
      const x = rig(); const d = await openSave(x);
      x.onSave(answer);
      await press(saveBtn(d));
      assert.deepEqual(toasts(x.root), [text]);
      assert.equal(disabled(saveBtn(d)), false);
      assert.deepEqual(x.rereads, []); assert.equal(x.saves.length, 1);
    });
  }
  test('SG-15 is never shown for an answer after the send, and the error texts claim no save', () => {
    assert.ok(!/Saved/.test(t('fm.sg.15')) && !/Saved/.test(t('fm.sg.16')) && !/Saved/.test(t('fm.sg.8')));
  });
});

describe('save-sg6-holds: needs_reauth', () => {
  test('SG-6 shows the ruled copy and Save stays off for that character until the picker changes; one call', async () => {
    const x = rig(); const d = await openSave(x);
    x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(saveBtn(d));
    assert.deepEqual(notes(d), [t('fm.sg.6', { name: 'Test Pilot A' })]);
    assert.equal(notes(d)[0], 'Test Pilot A must sign in again to allow saving fittings. Turn on saving fittings for Test Pilot A in Settings > Characters.');
    assert.deepEqual(toasts(x.root), []);
    assert.equal(disabled(saveBtn(d)), true);
    await press(saveBtn(d));
    assert.equal(x.saves.length, 1, 'no call while held');
    pick(d, B); await flush();
    assert.deepEqual(notes(d), []); assert.equal(disabled(saveBtn(d)), false);
    pick(d, A); await flush();
    assert.deepEqual(notes(d), [], 'picking A again keeps it clear until a new SG-6');
    assert.equal(disabled(saveBtn(d)), false);
  });
});

describe('save-sg6-open: the Open Characters button of SG-6 (close-out C3)', () => {
  const charsBtn = (n: FakeNode): FakeNode[] => byName(n, t('fm.sg.6.act'), 'button');
  test('the button is Open Characters, a small button in .fm-acts after the p, in the fm-msg', async () => {
    assert.equal(t('fm.sg.6.act'), 'Open Characters');
    assert.equal(t('fm.sg.6', { name: 'N' }), 'N must sign in again to allow saving fittings. Turn on saving fittings for N in Settings > Characters.');
    const x = rig({ openCharacters: true }); const d = await openSave(x);
    x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(saveBtn(d));
    const msg = byClass(d, 'fm-msg')[0]!;
    const b = charsBtn(msg)[0]!;
    assert.ok(b);
    assert.ok(b.classList.contains('fm-btn') && b.classList.contains('is-sm'));
    assert.equal(msg.children[0]!.tagName.toLowerCase(), 'p');
    assert.ok(msg.children[1]!.classList.contains('fm-acts') && msg.children[1]!.children[0] === b);
  });
  test('press calls openCharacters once with the picked character (no reauth key); Save stays off and the hold stays', async () => {
    const x = rig({ openCharacters: true }); const d = await openSave(x);
    x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(saveBtn(d));
    await press(charsBtn(d)[0]);
    assert.deepEqual(x.opens, [{ characterId: A }]);
    assert.equal(disabled(saveBtn(d)), true);
    assert.deepEqual(notes(d).length, 1);
    await press(saveBtn(d));
    assert.equal(x.saves.length, 1, 'still held: no second call');
    assert.equal(charsBtn(d).length, 1);
  });
  test('the picked character is the one passed', async () => {
    const x = rig({ openCharacters: true }); const d = await openSave(x);
    pick(d, B); await flush();
    x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(saveBtn(d));
    await press(charsBtn(d)[0]);
    assert.deepEqual(x.opens, [{ characterId: B }]);
  });
  test('without the dep there is no button', async () => {
    const x = rig(); const d = await openSave(x);
    x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(saveBtn(d));
    assert.equal(notes(d).length, 1);
    assert.deepEqual(charsBtn(d), []);
    assert.deepEqual(byClass(d, 'fm-acts'), []);
  });
  test('SG-6 after the delete step of a replace save: the button is there too', async () => {
    const old = { characterId: A, fittingId: 41, name: 'Old test fit' };
    const x = rig({ openCharacters: true });
    x.view.openDelete(TRUSTED, old); await flush();
    x.onDelete(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(byName(x.root, t('fm.lb.24.act.delete'), 'button')[0]);
    assert.deepEqual(toasts(x.root), [t('fm.sg.6', { name: 'Test Pilot A' })]);
    await press(charsBtn(x.root)[0]);
    assert.deepEqual(x.opens, [{ characterId: A }]);
    const y = rig();
    y.view.openDelete(TRUSTED, old); await flush();
    y.onDelete(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(byName(y.root, t('fm.lb.24.act.delete'), 'button')[0]);
    assert.deepEqual(charsBtn(y.root), []);
  });
  test('Delete old answered with SG-6: the button stands beside Keep both', async () => {
    const old = { characterId: A, fittingId: 41, name: 'Old test fit' };
    const x = rig({ openCharacters: true }); const d = await openSave(x, { replace: old });
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78, old: 'not_deleted' }));
    await press(saveBtn(d));
    assert.deepEqual(charsBtn(x.root), [], 'SG-12 alone has no Open Characters');
    x.onDelete(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(byName(x.root, t('fm.sg.12.act.delete'), 'button')[0]);
    await press(charsBtn(x.root)[0]);
    assert.deepEqual(x.opens, [{ characterId: A }]);
  });
});

describe('Replace (add, then delete the old one)', () => {
  const old = { characterId: A, fittingId: 41, name: 'Old test fit' };
  test('offered only for the source\'s own character; the call carries replaces; old deleted is SG-11', async () => {
    const x = rig(); const d = await openSave(x, { replace: old });
    assert.equal(byClass(d, 'fm-opts').length, 1);
    assert.equal(byClass(d, 'fm-opt')[1]!.textContent, t('fm.sg.1.replace', { old: 'Old test fit' }));
    pick(d, B); await flush();
    assert.equal(byClass(d, 'fm-opts').length, 0, 'not offered for another character');
    pick(d, A); await flush();
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78, old: 'deleted' }));
    await press(saveBtn(d));
    assert.deepEqual(x.saves, [{ characterId: A, fitting: { name: 'Test fit', description: 'A test.', ship_type_id: 587, items: BODY_ITEMS }, replaces: 41 }]);
    assert.deepEqual(toasts(x.root), [t('fm.sg.11', { name: 'Test Pilot A' })]);
    assert.deepEqual(x.rereads, [A]);
  });
  test('replace, saved without `old`: SG-16, not SG-10 or SG-11', async () => {
    const x = rig(); const d = await openSave(x, { replace: old });
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78 }));
    await press(saveBtn(d));
    assert.deepEqual(toasts(x.root), [t('fm.sg.16')]);
  });
  test('replace, the delete\'s answer lost (old: unknown): SG-16', async () => {
    const x = rig(); const d = await openSave(x, { replace: old });
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78, old: 'unknown' }));
    await press(saveBtn(d));
    assert.deepEqual(toasts(x.root), [t('fm.sg.16')]);
  });
  test('save-flow-replace-partial: old not deleted is SG-12; a synthetic Delete old calls nothing; a trusted one calls the delete once; deleted is SG-11', async () => {
    const x = rig(); const d = await openSave(x, { replace: old });
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78, old: 'not_deleted' }));
    await press(saveBtn(d));
    assert.deepEqual(toasts(x.root), [t('fm.sg.12')]);
    const delOld = byName(x.root, t('fm.sg.12.act.delete'), 'button')[0]!;
    delOld.click(); await flush();
    assert.deepEqual(x.deletes, []);
    await press(delOld);
    assert.deepEqual(x.deletes, [{ characterId: A, fittingId: 41 }]);
    assert.deepEqual(toasts(x.root), [t('fm.sg.11', { name: 'Test Pilot A' })]);
    assert.deepEqual(x.rereads, [A, A]);
  });
  test('SG-12 Keep both makes no call and closes the dialog', async () => {
    const x = rig(); const d = await openSave(x, { replace: old });
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78, old: 'not_deleted' }));
    await press(saveBtn(d));
    await press(byName(x.root, t('fm.sg.12.act.keep'), 'button')[0]);
    assert.deepEqual(x.deletes, []); assert.equal(dialogOf(x), undefined);
  });
});

describe('LB-24 Delete from game', () => {
  const target = { characterId: A, fittingId: 41, name: 'Old test fit' };
  const delBtn = (x: Rig): FakeNode | undefined => byName(dialogOf(x)!, t('fm.lb.24.act.delete'), 'button')[0];
  test('delete-untrusted-click: an untrusted event opens nothing; in the confirmation a synthetic click calls nothing', async () => {
    const x = rig();
    assert.equal(x.view.openDelete({ isTrusted: false }, target), false);
    assert.equal(dialogOf(x), undefined);
    assert.equal(x.view.openDelete(TRUSTED, target), true);
    await flush();
    delBtn(x)!.click(); await flush();
    assert.deepEqual(x.deletes, []);
  });
  test('delete-flow: the text; a trusted press calls the delete once with the row\'s character and fitting; deleted closes it and reads the list again', async () => {
    const x = rig();
    x.view.openDelete(TRUSTED, target); await flush();
    const d = byRole(x.root, 'alertdialog')[0]!;
    assert.equal(d.getAttribute('aria-label'), t('fm.lb.24.title'));
    assert.equal(d.querySelector('p')!.textContent, "Delete 'Old test fit' from Test Pilot A in EVE? This cannot be undone.");
    assert.ok(delBtn(x)!.classList.contains('is-bad') && !delBtn(x)!.classList.contains('is-pri'), 'LB-24: the confirm button is the danger style, not the primary');
    const answer = deferred<unknown>();
    x.onDelete(() => answer.promise);
    await press(delBtn(x));
    delBtn(x)!.dispatch('click'); await flush();
    assert.deepEqual(x.deletes, [{ characterId: A, fittingId: 41 }], 'one call per press, none while one is out');
    answer.resolve({ status: 'deleted' }); await flush();
    assert.equal(dialogOf(x), undefined);
    assert.deepEqual(x.rereads, [A]);
  });
  test('unknown: SG-16 and no button that deletes again; needs_reauth: SG-6; cancelled: the confirmation stays', async () => {
    for (const [raw, text] of [[{ status: 'unknown' }, t('fm.sg.16')], [{ status: 'needs_reauth' }, t('fm.sg.6', { name: 'Test Pilot A' })]] as const) {
      const x = rig();
      x.view.openDelete(TRUSTED, target); await flush();
      x.onDelete(() => Promise.resolve(raw));
      await press(delBtn(x));
      assert.deepEqual(toasts(x.root), [text]);
      assert.equal(delBtn(x), undefined);
      assert.equal(x.deletes.length, 1);
    }
    const x = rig();
    x.view.openDelete(TRUSTED, target); await flush();
    x.onDelete(() => Promise.resolve({ status: 'cancelled' }));
    await press(delBtn(x));
    assert.ok(dialogOf(x)); assert.equal(disabled(delBtn(x)), false); assert.deepEqual(x.rereads, []);
  });
  test('SG-8 on Delete names Delete from game; the same answer on Save still names Save to game', async () => {
    assert.equal(t('fm.sg.8.delete'), 'The click did not reach the game in time. Press Delete from game again.');
    assert.equal(t('fm.sg.8'), 'The click did not reach the game in time. Press Save to game again.');
    const x = rig();
    x.view.openDelete(TRUSTED, target); await flush();
    x.onDelete(() => Promise.reject(hostError('not_permitted', 'no user gesture')));
    await press(delBtn(x));
    assert.deepEqual(toasts(x.root), [t('fm.sg.8.delete')]);
    assert.equal(disabled(delBtn(x)), false, 'Delete can be pressed again');
    const y = rig(); const d = await openSave(y);
    y.onSave(() => Promise.reject(hostError('not_permitted', 'no user gesture')));
    await press(saveBtn(d));
    assert.deepEqual(toasts(y.root), [t('fm.sg.8')]);
  });
  test('SG-8 on Delete old names Delete old; Save and Delete from game keep their own wording', async () => {
    assert.equal(t('fm.sg.8.deleteOld'), 'The click did not reach the game in time. Press Delete old again.');
    const x = rig(); const d = await openSave(x, { replace: { characterId: A, fittingId: 41, name: 'Old test fit' } });
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78, old: 'not_deleted' }));
    await press(saveBtn(d));
    x.onDelete(() => Promise.reject(hostError('not_permitted', 'no user gesture')));
    await press(byName(x.root, t('fm.sg.12.act.delete'), 'button')[0]);
    assert.deepEqual(toasts(x.root), [`${t('fm.sg.12')} ${t('fm.sg.8.deleteOld')}`]);
    assert.notEqual(t('fm.sg.8.deleteOld'), t('fm.sg.8')); assert.notEqual(t('fm.sg.8.deleteOld'), t('fm.sg.8.delete'));
  });
  test('without the write item the confirmation shows SG-7 and its button stays off', async () => {
    const x = rig({ granted: [] });
    x.view.openDelete(TRUSTED, target); await flush();
    assert.deepEqual(notes(x.root), [t('fm.sg.7')]);
    assert.equal(disabled(delBtn(x)), true);
    await press(delBtn(x));
    assert.deepEqual(x.deletes, []);
  });
});

describe('the gesture menu entry (LB-24 in the row menu)', () => {
  test('a synthetic click and an untrusted Enter do nothing; a trusted click and a trusted Enter run it', () => {
    const { doc, root } = makeDom();
    const runs: boolean[] = [];
    const m = entryMenu(asDoc(doc), { title: t('fm.lb.24.title'), items: [{ label: t('fm.lb.24.title'), gesture: true, run: (ev) => { runs.push(ev?.isTrusted === true); } }] }, () => undefined);
    root.appendChild(m.el as unknown as FakeNode);
    const item = byRole(root, 'menuitem')[0]!;
    item.click();
    assert.deepEqual(runs, []);
    item.dispatch('click');
    assert.deepEqual(runs, [true]);
    m.focusFirst();
    item.key('Enter', { isTrusted: false });
    assert.deepEqual(runs, [true]);
    item.key('Enter');
    assert.deepEqual(runs, [true, true]);
  });
});

describe('save-from-proposal and the scope of the write', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');          // build/test -> the plugin root
  const all = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? all(p) : p.endsWith('.ts') ? [p] : []; });
  const rel = (f: string): string => relative(src, f).split(/[\\/]/).join('/');
  /** The files of src that import `target` (src-relative, .ts), by resolving every relative specifier of a static or dynamic import. */
  const importersOf = (target: string): string[] => all(src).filter((f) => {
    const specs = [...readFileSync(f, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)].map((m) => m[1]!);
    return specs.some((s) => rel(join(dirname(f), s)).replace(/\.js$/, '.ts') === target);
  }).map(rel).sort();
  test('only the shell opens the save view; only the shell and the view reach the save controller: no proposal, dock, ask, service or tool path', () => {
    assert.deepEqual(importersOf('pages/save-view.ts'), ['pages/shell-view.ts']);
    assert.deepEqual(importersOf('app/save.ts'), ['pages/save-view.ts', 'pages/shell-view.ts']);
  });
});

describe('Fable fix round F3', () => {
  const cancelBtn = (d: FakeNode): FakeNode | undefined => byName(d, t('fm.sg.1.act.cancel'), 'button')[0];
  test('I4 (ruling 12): an SG-6 hold ends when the Save dialog opens again', async () => {
    const x = rig(); const d = await openSave(x);
    x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
    await press(saveBtn(d));
    assert.deepEqual(notes(d), [t('fm.sg.6', { name: 'Test Pilot A' })]); assert.equal(disabled(saveBtn(d)), true);
    await press(cancelBtn(d));
    const d2 = await openSave(x);
    assert.deepEqual(notes(d2), [], 'the same character, a new dialog: the hold is gone'); assert.equal(disabled(saveBtn(d2)), false);
    await press(saveBtn(d2));
    assert.equal(x.saves.length, 2, 'the host is asked again (and may say needs_reauth again)');
  });
  test('M8: the answer shows at once; the re-read runs in the background', async () => {
    const wait = deferred<void>(); const x = rig({ rereadWait: wait.promise }); const d = await openSave(x);
    await press(saveBtn(d));
    assert.deepEqual(toasts(x.root), [t('fm.sg.10', { name: 'Test Pilot A', fit: 'Test fit' })], 'SG-10 shown while the re-read is still out');
    assert.deepEqual(x.rereads, [A]);
    wait.resolve();
  });
  test('I3 (ruling 13): the fitting a replace deleted is not offered as a Replace target again while the game\'s list may still show it', async () => {
    const x = rig(); const old = { characterId: A, fittingId: 41, name: 'Old test fit' };
    const d = await openSave(x, { replace: old });
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.resolve({ status: 'saved', fittingId: 78, old: 'deleted' }));
    await press(saveBtn(d));
    const d2 = await openSave(x, { replace: old });                  // the stale list still names 41
    assert.equal(byClass(d2, 'fm-opts').length, 0, 'Replace is not offered for a fitting that is gone');
    const d3 = await openSave(x, { replace: { ...old, fittingId: old.fittingId + 1 } });
    assert.equal(byClass(d3, 'fm-opts').length, 1, 'another fitting is still offered');
  });
  test('I3: a delete from the library row also hides the fitting as a Replace target', async () => {
    const x = rig();
    assert.equal(x.view.openDelete(TRUSTED, { characterId: A, fittingId: 55, name: 'Old' }), true);
    await flush();
    await press(byName(dialogOf(x)!, t('fm.lb.24.act.delete'), 'button')[0]);
    const d = await openSave(x, { replace: { characterId: A, fittingId: 55, name: 'Old' } });
    assert.equal(byClass(d, 'fm-opts').length, 0);
  });
  test('M9: a fit with no items cannot be prepared and Save stays off; a name of only invisible marks is blank', async () => {
    const x = rig({ noItems: true }); const d = await openSave(x);
    assert.equal(disabled(saveBtn(d)), true);
    assert.deepEqual(why(d).map((n) => n.textContent), [t('fm.sg.1.notePrepare')]);
    const y = rig(); const d2 = await openSave(y);
    typeIn(d2.querySelector('input[type="text"]')!, '\u200b\u200d\ufeff');
    assert.equal(disabled(saveBtn(d2)), true, 'the host would clip every mark and refuse a blank name');
  });
  test('M9: the host\'s not_found names one word (\'fitting\'); SG-13 says what is meant', async () => {
    const x = rig(); const d = await openSave(x, { replace: { characterId: A, fittingId: 41, name: 'Old' } });
    d.querySelectorAll('input[type="radio"]')[1]!.dispatch('change');
    x.onSave(() => Promise.reject(hostError('not_found', 'fitting')));
    await press(saveBtn(d));
    assert.deepEqual(toasts(x.root), [t('fm.sg.13', { message: 'the fitting is no longer in the character\'s list' })]);
  });
  test('M10: Replace is not offered after the character switches, and the radio goes back to Save as new', async () => {
    const x = rig(); const d = await openSave(x, { replace: { characterId: A, fittingId: 41, name: 'Old' } });
    const radios = d.querySelectorAll('input[type="radio"]');
    const asInput = (n: FakeNode | undefined) => n as unknown as { checked?: boolean };
    asInput(radios[1]).checked = true; radios[1]!.dispatch('change');           // the user picked Replace
    pick(d, B); await flush();                                                  // no Replace for B: the radios go back to Save as new
    assert.equal(asInput(radios[0]).checked, true, 'Save as new is checked');         // the fieldset is out of the dialog now: the nodes taken before are read
    assert.equal(asInput(radios[1]).checked === true, false, 'Replace is not left checked');
  });
});

describe('save-sg6-focus: the async canFly answer keeps the focus on the SG-6 button (close-out C3 review)', () => {
  const charsBtn = (n: FakeNode): FakeNode[] => byName(n, t('fm.sg.6.act'), 'button');
  for (const [label, flies] of [['notes unchanged', true], ['SG-5 joins the notes (they are rebuilt)', false]] as const) {
    test(`a focused Open Characters button stays the active element when the canFly answer arrives: ${label}`, async () => {
      let release: () => void = () => undefined;
      const x = rig({ openCharacters: true, flyGate: new Promise<void>((r) => { release = r; }), canFly: () => flies });
      x.onSave(() => Promise.resolve({ status: 'needs_reauth' }));
      const d = await openSave(x);
      await press(saveBtn(d));
      const b = charsBtn(d)[0]!;
      b.focus();
      assert.equal(x.doc.activeElement, b);
      release(); await flush();
      assert.equal(notes(d).length, flies ? 1 : 2, 'the answer was drawn');
      const now = charsBtn(d)[0]!;
      assert.equal(x.doc.activeElement, now, 'the focus is on the button');
      assert.equal(charsBtn(d).length, 1);
    });
  }
});
