import { TOO_LONG_TEXT } from '../src/logic/sendflow.js';
// The result toast (pages/toast-view.ts) against the minimal fake DOM: the texts, the roles, the 12 s hide with a fake clock, the buttons and the Undo flow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MSG } from '../src/app/menuactions.js';
import type { Outcome, SendRequest } from '../src/app/menuactions.js';
import { sendError, UNDO_TEXT } from '../src/logic/sendflow.js';
import type { SentRoute } from '../src/logic/sentroutes.js';
import type { SendToResult, UndoButton, UndoOptions, UndoOutcome } from '../src/logic/sendflow.js';
import { mountToast } from '../src/pages/toast-view.js';
import type { ToastHooks } from '../src/pages/toast-view.js';
import { clock } from './clock.js';
import { El, makeDoc } from './fakedom.js';

type Sent = Extract<Outcome, { kind: 'sent' }>;
const sent = (over: Partial<Sent> = {}): Outcome => ({
  kind: 'sent', destination: 'Hophib', from: 'Jita', hops: 'destination', waypoints: 1, fell: null, total: 3, attempted: 3, okIds: [1, 2, 3], okNames: ['Hophib Ranger', 'Vela Nyx', 'Tamsin Rho'],
  lines: [{ kind: 'ok', text: 'Hophib Ranger sent' }, { kind: 'ok', text: 'Vela Nyx sent' }, { kind: 'ok', text: 'Tamsin Rho sent' }], error: null, again: null, rest: null, restCount: 0, seq: 1, ...over,
});
const REQ: SendRequest = { ids: [3], rest: [], route: { from: 1, to: 2, mode: 'fastest', avoid: [], useJb: true }, hops: 'destination', destination: 'Hophib', fell: null };
const OLD: SentRoute = { from: 1, to: 2, mode: 'fastest', avoid: [], useJb: true, hops: 'destination', at: 0 };
const btn = (label: string, disabled: string | null = null, ids: number[] = [1]): UndoButton => ({ label, characterIds: ids, route: OLD, disabled });
const RES = (r: Partial<SendToResult> = {}): SendToResult => ({ seq: null, skipped: null, results: [], lines: [], error: null, waypoints: 1, hops: 'destination', ...r });

interface Rig { stage: El; clk: ReturnType<typeof clock>; toast: ReturnType<typeof mountToast>; calls: string[]; focusBack: number[]; undo: { next: UndoOutcome; options: UndoOptions | null; clicked: UndoButton[]; seqs: (number | undefined)[] } }
function mk(): Rig {
  const d = makeDoc(), stage = new El('div', d), clk = clock(), calls: string[] = [], focusBack: number[] = [];
  const undo = { next: { kind: 'none' } as UndoOutcome, options: null as UndoOptions | null, clicked: [] as UndoButton[], seqs: [] as (number | undefined)[] };
  const hooks: ToastHooks = {
    resend: r => calls.push(`resend:${r.ids.join(',')}`), showList: () => calls.push('show'), focusBack: () => focusBack.push(1), timers: clk,
    undo: seq => { calls.push('undo'); undo.seqs.push(seq); return Promise.resolve(undo.next); },
    undoButton: (b, seq) => { calls.push(`back:${b.label}`); undo.clicked.push(b); undo.seqs.push(seq); return Promise.resolve(undo.next); },
    undoOptions: seq => { undo.seqs.push(seq); return undo.options; },
  };
  return { stage, clk, toast: mountToast(stage as unknown as HTMLElement, hooks), calls, focusBack, undo };
}
const flush = (): Promise<void> => new Promise(r => setImmediate(r));
const shown = (t: Rig): El[] => t.stage.kids.filter(k => k.hasClass('map-toast'));
const one = (t: Rig): El => { const s = shown(t); assert.equal(s.length, 1, 'one toast at a time'); return s[0]; };
const textOf = (t: El): string => t.all().find(k => k.tag === 'p' && k.parent?.hasClass('map-toast-row'))!.text;
const smallOf = (t: El): string | null => t.all().find(k => k.tag === 'small')?.text ?? null;
const acts = (t: El): El[] => t.all().filter(k => k.hasClass('map-btn') && k.hasClass('sm'));
const labelsOf = (t: El): string[] => acts(t).map(b => b.textContent);
const act = (t: El, label: string): El => { const b = acts(t).find(x => x.textContent.startsWith(label)); assert.ok(b, `button ${label}`); return b; };
const close = (t: El): El => t.all().find(k => k.hasClass('map-ib'))!;
const lines = (t: El): El[] => t.all().filter(k => k.tag === 'li');

// ---- "Toast texts": every row, text and buttons (Close is always there) ----------------------------------------------------------------------------------
test('the toast rows of spec 8: text, second line, buttons and role', async () => {
  const t = mk();
  const rows: { name: string; show: () => void; text: string; small: string | null; buttons: string[]; role: string; kind: string }[] = [
    { name: 'sent to one', show: () => t.toast.show(sent({ total: 1, attempted: 1, okIds: [1], okNames: ['Hophib Ranger'] })), text: 'Hophib sent to Hophib Ranger.', small: null, buttons: ['Undo'], role: 'status', kind: 'ok' },
    { name: 'sent to many', show: () => t.toast.show(sent()), text: 'Hophib sent to 3 characters.', small: null, buttons: ['Undo', 'Details'], role: 'status', kind: 'ok' },
    { name: 'every jump', show: () => t.toast.show(sent({ hops: 'every', waypoints: 4 })), text: 'Route to Hophib sent to 3 characters, 4 waypoints each.', small: null, buttons: ['Undo', 'Details'], role: 'status', kind: 'ok' },
    { name: 'partial', show: () => t.toast.show(sent({ okIds: [1, 2], again: { ...REQ, ids: [3] }, lines: [{ kind: 'ok', text: 'Hophib Ranger sent' }, { kind: 'failed', text: 'Tamsin Rho needs re-authorisation' }] })),
      text: 'Hophib sent to 2 of 3 characters.', small: null, buttons: ['Send again (1)', 'Undo'], role: 'status', kind: 'partial' },
    { name: 'fell back to the destination', show: () => t.toast.show(sent({ fell: { reason: 'no_route', note: null } })), text: 'Hophib sent to 3 characters.', small: 'Sent as the destination: no route for every jump.', buttons: ['Undo', 'Details'], role: 'status', kind: 'ok' },
    { name: 'over 20', show: () => t.toast.show(sent({ total: 23, attempted: 20, okIds: Array.from({ length: 20 }, (_, i) => i), rest: { ...REQ, ids: [21, 22, 23] }, restCount: 3 })),
      text: 'Sent to 20 of 23. The host takes 20 at a time.', small: null, buttons: ['Send to the other 3', 'Undo'], role: 'status', kind: 'partial' },
    { name: 'route only', show: () => t.toast.show({ kind: 'routed', destination: 'Hophib', from: 'Jita', jumps: 4 }), text: 'Route to Hophib: 4 jumps from Jita.', small: null, buttons: ['Show list'], role: 'status', kind: 'info' },
    ...([
      ['busy', MSG.busy, 'Still sending. Wait for the result.'],
      ['credit lost', sendError({ code: 'not_permitted', message: 'no user gesture' }, 'menu'), 'The click was held too long. Click again.'],
      ['no shortcut character', MSG.noShortcutChar, 'Ctrl+click sends to the character you follow. Follow one in Characters.'],
      ['Active mode, no character in the window', MSG.activeNoChar, 'The active EVE window has no character yet.'],
      ['nobody online', MSG.nobodyOnline, 'No character has an EVE window open.'],
      ['no start (Shift+click)', MSG.noStart, 'Set a start: type From in Route, or follow a character.'],
      ['keyboard, nothing pinned', 'Find a system first, then press Shift+F10.', 'Find a system first, then press Shift+F10.'],
      ['host refused: permission', sendError({ code: 'not_permitted', message: 'x' }), 'The host did not accept the request: this plugin may not set waypoints. Update the plugin permissions in Plugins.'],
      ['host refused: gone', sendError({ code: 'not_found' }), 'A character is no longer available. Pick again.'],
      ['host refused: as written', sendError({ code: 'bad_params' }), 'The host refused the request as written.'],
      ['host refused: other', sendError(new Error('x')), 'The host could not send the route. Try again.'],
    ] as const).map(([name, got, want]) => ({ name, show: () => t.toast.show({ kind: 'message', text: got }), text: want, small: null, buttons: [] as string[], role: got === MSG.busy ? 'status' : 'alert', kind: got === MSG.busy ? 'info' : 'failed' })),
  ];
  for (const r of rows) {
    r.show();
    const s = one(t);
    assert.equal(textOf(s), r.text, `${r.name}: text`);
    assert.equal(smallOf(s), r.small, `${r.name}: second line`);
    assert.deepEqual(labelsOf(s), r.buttons, `${r.name}: buttons`);
    assert.equal(s.getAttribute('role'), r.role, `${r.name}: role`);
    assert.equal(s.getAttribute('data-kind'), r.kind, `${r.name}: kind`);
    assert.equal(close(s).getAttribute('aria-label'), 'Close', `${r.name}: Close`);
  }
  assert.equal(rows.length, 18);
  // Undo done and Undo pressed with differing earlier routes (the two rows that come from the Undo click).
  t.undo.next = { kind: 'restored', count: 3, result: RES() }; t.undo.options = null;
  t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(textOf(one(t)), 'Back to the earlier route for 3 characters.'); assert.deepEqual(labelsOf(one(t)), []);
  t.undo.next = { kind: 'chooser', options: { heading: UNDO_TEXT.heading, buttons: [btn('Back to Amarr (2)', null, [1, 2]), btn('Back to Jita (1)', null, [3])], missing: 'No earlier map route for Vela Nyx.' } };
  t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(textOf(one(t)), 'Undo: send each character its earlier map route.'); assert.equal(smallOf(one(t)), 'No earlier map route for Vela Nyx.');
  assert.deepEqual(labelsOf(one(t)), ['Back to Amarr (2)', 'Back to Jita (1)']);
});

test('markup is the board: icon, p, Close .map-ib with the x icon, lists and the button row; names only as text', () => {
  const t = mk();
  t.toast.show(sent());
  const s = one(t);
  assert.equal(s.getAttribute('aria-live'), 'polite'); assert.equal(s.getAttribute('data-t'), 'toast');
  const row = s.kids[0]; assert.ok(row.hasClass('map-toast-row'));
  assert.deepEqual(row.kids.map(k => k.tag), ['svg', 'p', 'button']);
  assert.equal(row.kids[0].getAttribute('class'), 'map-ico'); assert.equal(row.kids[0].kids[0].getAttribute('href'), '#map-i-check');
  assert.equal(row.kids[2].kids[0].kids[0].getAttribute('href'), '#map-i-x'); assert.equal(row.kids[2].getAttribute('data-t'), 'toast-close');
  const bar = s.kids[s.kids.length - 1]; assert.ok(bar.hasClass('map-toast-acts'));
  assert.deepEqual(bar.kids.map(k => k.getAttribute('data-t')), ['toast-undo', 'toast-details']);
  t.toast.show(sent({ error: 'The host could not send the route. Try again.', okIds: [], lines: [] }));
  assert.equal(one(t).getAttribute('role'), 'alert'); assert.equal(one(t).getAttribute('aria-live'), null, 'an alert has no aria-live');
  assert.equal(one(t).kids[0].kids[0].kids[0].getAttribute('href'), '#map-i-alert');
});

test('Details expands the panel lines in .map-res and sets aria-expanded; partial results show them at once', () => {
  const t = mk();
  t.toast.show(sent());
  assert.equal(lines(one(t)).length, 0); assert.equal(act(one(t), 'Details').getAttribute('aria-expanded'), 'false');
  act(one(t), 'Details').fire('click');
  assert.deepEqual(lines(one(t)).map(l => [l.getAttribute('data-kind'), l.textContent]), [['ok', 'Hophib Ranger sent'], ['ok', 'Vela Nyx sent'], ['ok', 'Tamsin Rho sent']]);
  assert.ok(one(t).kids.some(k => k.hasClass('map-res'))); assert.equal(act(one(t), 'Details').getAttribute('aria-expanded'), 'true');
  act(one(t), 'Details').fire('click'); assert.equal(lines(one(t)).length, 0);
  t.toast.show(sent({ okIds: [1, 2], again: { ...REQ, ids: [3] }, lines: [{ kind: 'ok', text: 'Hophib Ranger sent' }, { kind: 'failed', text: 'Tamsin Rho needs re-authorisation' }] }));
  assert.equal(lines(one(t)).length, 2);
});

// ---- timing and focus -------------------------------------------------------------------------------------------------------------------------------------
test('success hides after 12 s; a new toast replaces it and restarts the time', () => {
  const t = mk();
  t.toast.show(sent()); t.clk.advance(11_999); assert.equal(shown(t).length, 1);
  t.clk.advance(1); assert.equal(shown(t).length, 0, 'gone after 12 s');
  t.toast.show(sent()); t.clk.advance(8_000);
  t.toast.show({ kind: 'routed', destination: 'Hophib', from: 'Jita', jumps: 4 });
  assert.equal(shown(t).length, 1, 'replaced, not stacked'); assert.equal(textOf(one(t)), 'Route to Hophib: 4 jumps from Jita.');
  t.clk.advance(8_000); assert.equal(shown(t).length, 1, 'the new toast has its own 12 s'); t.clk.advance(4_000); assert.equal(shown(t).length, 0);
  assert.equal(t.clk.pending(), 0, 'no timer is left behind');
});

test('no hide while the pointer or the focus is inside; the time restarts when they leave', () => {
  const t = mk();
  t.toast.show(sent());
  one(t).fire('mouseenter'); t.clk.advance(60_000); assert.equal(shown(t).length, 1, 'pointer inside');
  one(t).fire('mouseleave'); t.clk.advance(11_999); assert.equal(shown(t).length, 1); t.clk.advance(1); assert.equal(shown(t).length, 0);
  t.toast.show(sent());
  one(t).fire('focusin'); t.clk.advance(60_000); assert.equal(shown(t).length, 1, 'focus inside');
  one(t).fire('focusout'); t.clk.advance(12_000); assert.equal(shown(t).length, 0);
});

test('failures, partial results and the chooser stay until closed; Close gives the focus back', async () => {
  const t = mk();
  const stays: (() => void)[] = [
    () => t.toast.show({ kind: 'message', text: MSG.noStart }),
    () => t.toast.show(sent({ okIds: [1, 2], again: { ...REQ, ids: [3] } })),
    () => t.toast.show(sent({ total: 23, attempted: 20, rest: { ...REQ, ids: [21] }, restCount: 3 })),
    () => t.toast.show(sent({ error: 'The host could not send the route. Try again.', okIds: [] })),
  ];
  for (const s of stays) { s(); t.clk.advance(10 * 60_000); assert.equal(shown(t).length, 1); }
  t.undo.next = { kind: 'chooser', options: { heading: UNDO_TEXT.heading, buttons: [btn('Back to Amarr (2)')], missing: null } };
  t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush(); t.clk.advance(10 * 60_000); assert.equal(shown(t).length, 1, 'a chooser waits for the user');
  close(one(t)).fire('click'); assert.equal(shown(t).length, 0); assert.deepEqual(t.focusBack, [1]);
  assert.equal(t.clk.pending(), 0);
});

// ---- the buttons: each is its own click and one host call ---------------------------------------------------------------------------------------------
test('Send again, Send to the other n and Show list each run their action once', () => {
  const t = mk();
  t.toast.show(sent({ okIds: [1, 2], again: { ...REQ, ids: [3] } })); act(one(t), 'Send again (1)').fire('click');
  t.toast.show(sent({ total: 23, attempted: 20, rest: { ...REQ, ids: [21, 22, 23] }, restCount: 3, again: { ...REQ, ids: [5] }, okIds: [] })); act(one(t), 'Send to the other 3').fire('click');
  t.toast.show({ kind: 'routed', destination: 'Hophib', from: 'Jita', jumps: 4 }); act(one(t), 'Show list').fire('click');
  assert.deepEqual(t.calls, ['resend:3', 'resend:21,22,23', 'show'], 'never chained: one click, one call');
});

test('Undo with one earlier route runs once; a chooser button runs once and a disabled one makes no call', async () => {
  const t = mk();
  t.undo.next = { kind: 'restored', count: 2, result: RES() };
  t.toast.show(sent()); act(one(t), 'Undo').fire('click');
  assert.deepEqual(t.calls, ['undo'], 'one click, one call, started synchronously');
  await flush();
  const t2 = mk();
  t2.undo.next = { kind: 'chooser', options: { heading: UNDO_TEXT.heading, buttons: [btn('Back to Amarr (2)', null, [1, 2]), btn('Back to Jita (1)', UNDO_TEXT.noRouteNow, [3])], missing: null } };
  t2.toast.show(sent()); act(one(t2), 'Undo').fire('click'); await flush();
  const disabled = act(one(t2), 'Back to Jita');
  assert.equal(disabled.getAttribute('aria-disabled'), 'true'); assert.ok(disabled.textContent.includes('No route now'), 'the reason is shown');
  disabled.fire('click'); await flush();
  assert.deepEqual(t2.calls, ['undo'], 'a disabled button makes no call');
  t2.undo.next = { kind: 'restored', count: 2, result: RES() }; t2.undo.options = { heading: UNDO_TEXT.heading, buttons: [btn('Back to Jita (1)', null, [3])], missing: null };
  act(one(t2), 'Back to Amarr').fire('click'); await flush();
  assert.deepEqual(t2.calls, ['undo', 'back:Back to Amarr (2)'], 'one click, one call');
});

test('after a chooser button the options are read again and the chooser is redrawn; no buttons left still shows the missing line', async () => {
  const t = mk();
  const both = { heading: UNDO_TEXT.heading, buttons: [btn('Back to Amarr (2)', null, [1, 2]), btn('Back to Jita (1)', null, [3])], missing: 'No earlier map route for Vela Nyx.' };
  t.undo.next = { kind: 'chooser', options: both }; t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  t.undo.next = { kind: 'restored', count: 2, result: RES() }; t.undo.options = { ...both, buttons: [both.buttons[1]] };
  act(one(t), 'Back to Amarr').fire('click'); await flush();
  assert.deepEqual(labelsOf(one(t)), ['Back to Jita (1)'], 'redrawn from undoOptions()');
  t.undo.options = { heading: UNDO_TEXT.heading, buttons: [], missing: 'No earlier map route for Vela Nyx.' };
  act(one(t), 'Back to Jita').fire('click'); await flush();
  assert.deepEqual(labelsOf(one(t)), []); assert.equal(smallOf(one(t)), 'No earlier map route for Vela Nyx.'); assert.equal(textOf(one(t)), UNDO_TEXT.heading);
  t.undo.options = null; t.undo.next = { kind: 'restored', count: 1, result: RES() };
  t.toast.show(sent()); t.undo.next = { kind: 'chooser', options: both }; act(one(t), 'Undo').fire('click'); await flush();
  t.undo.next = { kind: 'restored', count: 1, result: RES() }; t.undo.options = null;
  act(one(t), 'Back to Jita').fire('click'); await flush();
  assert.equal(textOf(one(t)), 'Back to the earlier route for 1 character.', 'nothing left: the done line with N = count');
});

test('Undo on characters that are all offline names them and does not reopen the chooser; a partial Undo says who was left out', async () => {
  const t = mk();
  t.toast.show(sent()); t.undo.next = { kind: 'offline', names: ['Pilot A'] }; t.undo.options = { heading: UNDO_TEXT.heading, buttons: [btn('Back to Jita', UNDO_TEXT.offline)], missing: null };
  act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(textOf(one(t)), 'Pilot A is offline. Log in first: the game ignores a route sent to an offline character.');
  assert.deepEqual(labelsOf(one(t)), []);
  t.undo.next = { kind: 'offline', names: ['Pilot A', 'Pilot B'] }; t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  assert.match(textOf(one(t)), /^None of those characters is online\./);
  t.undo.next = { kind: 'restored', count: 2, result: RES(), left: ['Pilot A'] }; t.undo.options = { heading: UNDO_TEXT.heading, buttons: [btn('Back to Jita', UNDO_TEXT.offline)], missing: null };
  t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(textOf(one(t)), 'Back to the earlier route for 2 characters.'); assert.equal(smallOf(one(t)), 'Left out, offline: Pilot A');
  assert.deepEqual(labelsOf(one(t)), [], 'no chooser again');
});

test('a partial Undo with another route still on offer redraws the chooser; an offline click does too', async () => {
  const t = mk();
  const two: UndoOptions = { heading: UNDO_TEXT.heading, buttons: [btn('Back to Amarr (2)'), btn('Back to Jita (1)', null, [3])], missing: null };
  t.toast.show(sent()); t.undo.next = { kind: 'chooser', options: two }; act(one(t), 'Undo').fire('click'); await flush();
  t.undo.next = { kind: 'restored', count: 1, result: RES(), left: ['Pilot A'] }; t.undo.options = { ...two, buttons: [two.buttons[1]] };
  act(one(t), 'Back to Amarr').fire('click'); await flush();
  assert.deepEqual(labelsOf(one(t)), ['Back to Jita (1)'], 'the Jita button stays');
  t.undo.next = { kind: 'offline', names: ['Pilot A'] };
  act(one(t), 'Back to Jita').fire('click'); await flush();
  assert.deepEqual(labelsOf(one(t)), ['Back to Jita (1)'], 'still an enabled route: the chooser is redrawn');
  t.undo.options = { ...two, buttons: [btn('Back to Jita (1)', UNDO_TEXT.offline, [3])] };
  act(one(t), 'Back to Jita').fire('click'); await flush();
  assert.match(textOf(one(t)), /^Pilot A is offline\./);
});

test('an Undo that fails or finds the model busy says so; nothing to undo closes the toast', async () => {
  const t = mk();
  t.undo.next = { kind: 'restored', count: 0, result: RES({ skipped: 'busy' }) }; t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(textOf(one(t)), MSG.busy);
  t.undo.next = { kind: 'restored', count: 0, result: RES({ error: 'The host could not send the route. Try again.' }) }; t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(textOf(one(t)), 'The host could not send the route. Try again.'); assert.equal(one(t).getAttribute('role'), 'alert');
  t.undo.next = { kind: 'none' }; t.toast.show(sent()); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(shown(t).length, 0);
});

test('the panel Undo uses the same flow: toast.undo() makes one Undo call', async () => {
  const t = mk();
  t.undo.next = { kind: 'restored', count: 3, result: RES() };
  t.toast.undo(); assert.deepEqual(t.calls, ['undo'], 'started synchronously'); await flush();
  assert.equal(textOf(one(t)), 'Back to the earlier route for 3 characters.');
});

test('the panel Undo passes no seq (the toast own Undo button still passes the seq)', async () => {
  const t = mk();
  t.undo.next = { kind: 'restored', count: 1, result: RES() };
  t.toast.show(sent({ seq: 7 })); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(t.undo.seqs[0], 7, 'the toast button carries its seq');
  t.undo.seqs.length = 0;
  t.toast.show(sent({ seq: 7 })); t.toast.undo(); await flush();
  assert.equal(t.undo.seqs[0], undefined, 'the panel Undo carries none');
});

test('character names reach the DOM only as text', () => {
  const t = mk();
  t.toast.show(sent({ okNames: ['<b>Evil</b>'], total: 1, attempted: 1, okIds: [1], lines: [{ kind: 'ok', text: '<b>Evil</b> sent' }] }));
  assert.equal(textOf(one(t)), 'Hophib sent to <b>Evil</b>.');
  assert.ok(![...one(t).all()].some(k => k.tag === 'b'));
});

test('the toast Undo carries the seq of the send it shows; the panel Undo carries none', async () => {
  const t = mk();
  t.undo.next = { kind: 'restored', count: 3, result: RES() };
  t.toast.show(sent({ seq: 7 })); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(t.undo.seqs[0], 7);
  const u2 = mk(); u2.undo.next = { kind: 'restored', count: 3, result: RES() };
  u2.toast.undo(); await flush();
  assert.equal(u2.undo.seqs[0], undefined, 'the panel acts on the newest send');
  // the chooser that came from a seq'd Undo keeps the seq for its buttons and for the options read
  const c = mk();
  c.undo.next = { kind: 'chooser', options: { heading: UNDO_TEXT.heading, buttons: [btn('Back to Amarr (2)', null, [1, 2])], missing: null } };
  c.toast.show(sent({ seq: 9 })); act(one(c), 'Undo').fire('click'); await flush();
  c.undo.seqs.length = 0; c.undo.next = { kind: 'restored', count: 2, result: RES() }; c.undo.options = null;
  act(one(c), 'Back to Amarr').fire('click'); await flush();
  assert.deepEqual(c.undo.seqs, [9, 9]);
});

test('a stale Undo (nothing left for that send) closes the toast instead of showing another send\'s chooser', async () => {
  const t = mk();
  t.undo.next = { kind: 'none' }; t.undo.options = null;   // the model answers none and undoOptions(seq) is null for a stale seq
  t.toast.show(sent({ seq: 3 })); act(one(t), 'Undo').fire('click'); await flush();
  assert.equal(shown(t).length, 0);
});

// a chooser button answered "busy" (another send in flight) keeps the chooser and its seq guard.
test('a busy answer to a chooser button leaves the chooser and its seq untouched', async () => {
  const t = mk();
  t.undo.next = { kind: 'chooser', options: { heading: UNDO_TEXT.heading, buttons: [btn('Back to Amarr (2)', null, [1, 2]), btn('Back to Jita (1)', null, [3])], missing: null } };
  t.toast.show(sent({ seq: 9 })); act(one(t), 'Undo').fire('click'); await flush();
  t.undo.seqs.length = 0; t.undo.next = { kind: 'restored', count: 0, result: RES({ skipped: 'busy' }) };
  act(one(t), 'Back to Amarr').fire('click'); await flush();
  assert.equal(textOf(one(t)), UNDO_TEXT.heading, 'the chooser stays (its kind is info; the heading tells it from the busy toast)');
  assert.deepEqual(labelsOf(one(t)), ['Back to Amarr (2)', 'Back to Jita (1)']);
  t.undo.next = { kind: 'restored', count: 1, result: RES() }; t.undo.options = null;
  act(one(t), 'Back to Jita').fire('click'); await flush();
  assert.deepEqual(t.undo.seqs.slice(0, 2), [9, 9], 'the later press still carries the seq of the send');
});

test('an Undo that went past the limits says so, also above the buttons still on offer', async () => {
  for (const more of [false, true]) {
    const t = mk();
    t.undo.next = { kind: 'restored', count: 1, result: { ...RES({}), tooLong: true } };
    t.undo.options = more ? { heading: 'h', buttons: [{ label: 'B', characterIds: [1], route: {} as never, disabled: null }], missing: null } : null;
    t.toast.undo(); await flush();
    assert.equal(smallOf(t.stage), TOO_LONG_TEXT, String(more));
  }
});
