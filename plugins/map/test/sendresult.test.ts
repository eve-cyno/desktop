import { TOO_LONG_TEXT } from '../src/logic/sendflow.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooserToast, messageToast, resultLines, routedToast, sentToast, undoneToast, type SentFacts } from '../src/logic/sendresult.js';

const names = new Map([[1, 'Hophib Ranger'], [2, 'Vela Nyx'], [3, 'Tamsin Rho']]);

test('resultLines: all sent', () => {
  const l = resultLines([{ characterId: 1, ok: true }, { characterId: 2, ok: true }], names, 5);
  assert.deepEqual(l, [{ kind: 'ok', text: 'Hophib Ranger sent' }, { kind: 'ok', text: 'Vela Nyx sent' }]);
});

test('resultLines: partial failure says how many reached the game', () => {
  const l = resultLines([
    { characterId: 1, ok: true },
    { characterId: 2, ok: false, code: 'rate_limited', message: 'ESI is busy; send again', sent: 2 },
    { characterId: 3, ok: false, code: 'not_permitted', message: 'x', sent: 0 },
  ], names, 5);
  assert.deepEqual(l, [
    { kind: 'ok', text: 'Hophib Ranger sent' },
    { kind: 'partial', text: 'Vela Nyx 2 of 5 sent, ESI is busy. Send again.' },
    { kind: 'failed', text: 'Tamsin Rho needs re-authorisation' },
  ]);
});

test('resultLines: other failures, unknown names', () => {
  const l = resultLines([
    { characterId: 1, ok: false, code: 'unavailable', message: 'x', sent: 0 },
    { characterId: 2, ok: false, code: 'failed', message: 'x', sent: 3 },
    { characterId: 99, ok: true },
  ], names, 5);
  assert.deepEqual(l, [
    { kind: 'failed', text: 'Hophib Ranger not sent, the character is unavailable. Send again.' },
    { kind: 'partial', text: 'Vela Nyx 3 of 5 sent, ESI did not take the next one. Send again.' },
    { kind: 'ok', text: 'A character sent' },
  ]);
});

test('resultLines: a re-authorisation that hits mid-route says how many went in; a plain failure with nothing sent says so', () => {
  const l = resultLines([
    { characterId: 1, ok: false, code: 'not_permitted', message: 'x', sent: 2 },
    { characterId: 2, ok: false, code: 'failed', message: 'x', sent: 0 },
  ], names, 5);
  assert.deepEqual(l, [
    { kind: 'partial', text: 'Hophib Ranger 2 of 5 sent, needs re-authorisation.' },
    { kind: 'failed', text: 'Vela Nyx not sent, ESI did not take the next one. Send again.' },
  ]);
});

// ---- toast summaries: pure text and button rules, drawn by pages/toast-view.ts -------------------------------------------------------

const facts = (over: Partial<SentFacts> = {}): SentFacts => ({
  destination: 'Hophib', hops: 'destination', waypoints: 1, fell: null, total: 3, attempted: 3, okIds: [1, 2, 3], okNames: ['Hophib Ranger', 'Vela Nyx', 'Tamsin Rho'],
  lines: [{ kind: 'ok', text: 'Hophib Ranger sent' }], error: null, again: null, rest: null, restCount: 0, ...over,
});
const labels = (t: { acts: { label: string }[] }): string[] => t.acts.map(a => a.label);

test('toast summary: one character, many characters, every jump', () => {
  const one = sentToast(facts({ total: 1, attempted: 1, okIds: [1], okNames: ['Hophib Ranger'] }));
  assert.deepEqual([one.kind, one.text, one.small, labels(one)], ['ok', 'Hophib sent to Hophib Ranger.', null, ['Undo']]);
  const many = sentToast(facts());
  assert.deepEqual([many.kind, many.icon, many.text, labels(many)], ['ok', 'check', 'Hophib sent to 3 characters.', ['Undo', 'Details']]);
  const every = sentToast(facts({ hops: 'every', waypoints: 4 }));
  assert.deepEqual([every.text, labels(every)], ['Route to Hophib sent to 3 characters, 4 waypoints each.', ['Undo', 'Details']]);
});

test('toast summary: partial results keep their lines, offer Send again for the failed ones and Undo for the sent ones', () => {
  const lines = [{ kind: 'ok' as const, text: 'Hophib Ranger sent' }, { kind: 'failed' as const, text: 'Tamsin Rho needs re-authorisation' }];
  const t = sentToast(facts({ okIds: [1, 2], okNames: ['Hophib Ranger', 'Vela Nyx'], lines, again: { ids: [3] } }));
  assert.deepEqual([t.kind, t.icon, t.text, labels(t), t.lines], ['partial', 'alert', 'Hophib sent to 2 of 3 characters.', ['Send again (1)', 'Undo'], lines]);
  const none = sentToast(facts({ okIds: [], okNames: [], again: { ids: [1, 2, 3] } }));
  assert.deepEqual([none.kind, none.text, labels(none)], ['failed', 'Hophib sent to 0 of 3 characters.', ['Send again (3)']], 'nothing to undo when nothing went through');
});

test('toast summary: a cut list says how many went and offers the rest; every fallback adds the second line', () => {
  const over = sentToast(facts({ total: 23, attempted: 20, okIds: Array.from({ length: 20 }, (_, i) => i), okNames: [], rest: {}, restCount: 3 }));
  assert.deepEqual([over.kind, over.text, labels(over)], ['partial', 'Sent to 20 of 23. The host takes 20 at a time.', ['Send to the other 3', 'Undo']]);
  const fell = sentToast(facts({ fell: { reason: 'too_many', note: '11 jumps for 20 characters, 200 waypoints at most' } }));
  assert.equal(fell.small, 'Sent as the destination: no route for every jump.', 'the same line for every fallback');
  assert.equal(sentToast(facts({ fell: { reason: 'no_route', note: null } })).small, 'Sent as the destination: no route for every jump.');
  assert.equal(sentToast(facts({ error: 'The host could not send the route. Try again.', okIds: [], okNames: [], lines: [] })).kind, 'failed');
});

test('toast summary: offline members left out of a group send get a small line, joined to the fallback line', () => {
  const one = sentToast(facts({ left: ['Pilot A'] }));
  assert.equal(one.small, 'Left out, offline: Pilot A');
  assert.equal(sentToast(facts({ left: ['Pilot A', 'Pilot B', 'Pilot C'] })).small, 'Left out, offline: Pilot A, Pilot B, Pilot C');
  assert.equal(sentToast(facts({ left: ['Pilot A', 'Pilot B', 'Pilot C', 'Pilot D'] })).small, 'Left out, offline: 4 characters');
  assert.equal(sentToast(facts({ left: [] })).small, null);
  const both = sentToast(facts({ left: ['Pilot A'], fell: { reason: 'no_route', note: null } }));
  assert.equal(both.small, 'Sent as the destination: no route for every jump. Left out, offline: Pilot A');
  const failed = sentToast(facts({ left: ['Pilot A'], error: 'The host could not send the route. Try again.', okIds: [], okNames: [], lines: [] }));
  assert.equal(failed.small, 'Left out, offline: Pilot A');
});

test('toast summary: route only, undo done, the chooser and a plain message', () => {
  const r = routedToast({ destination: 'Hophib', from: 'Jita', jumps: 4 });
  assert.deepEqual([r.kind, r.icon, r.text, labels(r)], ['info', 'route', 'Route to Hophib: 4 jumps from Jita.', ['Show list']]);
  const d = undoneToast(3);
  assert.deepEqual([d.kind, d.text, d.acts], ['ok', 'Back to the earlier route for 3 characters.', []]);
  const c = chooserToast({ heading: 'Undo: send each character its earlier map route.', buttons: [{ label: 'Back to Amarr (2)', disabled: null }, { label: 'Back to Jita (1)', disabled: 'No route now' }], missing: 'No earlier map route for Vela Nyx.' });
  assert.deepEqual([c.kind, c.icon, c.text, c.small, c.acts.map(a => a.label)], ['info', 'info', 'Undo: send each character its earlier map route.', 'No earlier map route for Vela Nyx.', ['Back to Amarr (2)', 'Back to Jita (1)']]);
  assert.equal(c.acts[1].disabled, 'No route now'); assert.equal(c.acts[0].disabled, null);
  const m = messageToast('Still sending. Wait for the result.', 'info');
  assert.deepEqual([m.kind, m.text, m.acts], ['info', 'Still sending. Wait for the result.', []]);
});

test('one rule for counts: singular when n is 1, in every toast text', () => {
  assert.equal(undoneToast(1).text, 'Back to the earlier route for 1 character.');
  assert.equal(undoneToast(2).text, 'Back to the earlier route for 2 characters.');
  assert.equal(routedToast({ destination: 'Hophib', from: 'Jita', jumps: 1 }).text, 'Route to Hophib: 1 jump from Jita.');
  assert.equal(sentToast(facts({ okIds: [], okNames: [], attempted: 1, total: 1 })).text, 'Hophib sent to 0 of 1 character.');
  assert.equal(sentToast(facts({ okIds: [], okNames: [], attempted: 3 })).text, 'Hophib sent to 0 of 3 characters.');
  assert.equal(sentToast(facts({ hops: 'every', waypoints: 1 })).text, 'Route to Hophib sent to 3 characters, 1 waypoint each.');
  assert.equal(sentToast(facts({ hops: 'every', waypoints: 4 })).text, 'Route to Hophib sent to 3 characters, 4 waypoints each.');
});

test('a send past the limits under the avoid list or Zarzakh is a partial outcome that says so', () => {
  for (const fell of [null, { reason: 'too_many' as const, note: 'n' }]) {
    const s = sentToast(facts({ tooLong: true, fell }));
    assert.equal(s.kind, 'partial'); assert.equal(s.icon, 'alert');
    assert.equal(s.small, TOO_LONG_TEXT);
  }
  const u = undoneToast(1, undefined, true);
  assert.equal(u.kind, 'partial'); assert.equal(u.small, TOO_LONG_TEXT);
  const c = chooserToast({ heading: 'h', buttons: [], missing: 'm' }, true);
  assert.equal(c.small, `${TOO_LONG_TEXT} m`);
});
