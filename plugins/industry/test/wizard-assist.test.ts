// The wizard's accepted pins. acceptInto keeps the draft's pins as the Who step accepts proposals into them:
// rebased to the moment of each accept, the latest pin of a target winning, refused with nothing to accept or past ASSIST_PINS_MAX.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptInto } from '../src/ui/wizard-assist.js';
import { ACCEPT_NOTHING, ACCEPT_TOO_MANY } from '../src/track/accept.js';
import { ASSIST_PINS_MAX } from '../src/store/validate.js';

const T = Date.parse('2026-12-04T12:00:00Z');

test('acceptInto: nothing to accept is refused and the pins stay as they are', () => {
  const cur = { pins: [{ target: 'a', characterId: 1 }], at: T };
  assert.deepEqual(acceptInto(cur, T, []), { error: ACCEPT_NOTHING });
  assert.deepEqual(cur.pins, [{ target: 'a', characterId: 1 }]);
});

test('acceptInto: a new pin is appended; one of a kept target replaces it; the kept pins are rebased to the accept (D8)', () => {
  const cur = { pins: [{ target: 'a', characterId: 1, startAfter: 7200 }, { target: 'b', characterId: 2, startAfter: 300 }], at: T };
  const r = acceptInto(cur, T + 600_000, [{ target: 'b', characterId: 1, startAfter: 60 }, { target: 'c', characterId: 2 }]);
  assert.deepEqual(r, { pins: [{ target: 'a', characterId: 1, startAfter: 6600 }, { target: 'b', characterId: 1, startAfter: 60 }, { target: 'c', characterId: 2 }], at: T + 600_000 });
  assert.equal(cur.pins.length, 2, 'the given pins are not changed');
});

test('acceptInto: past ASSIST_PINS_MAX, counting the stage pins a new pin does not replace, nothing is accepted', () => {
  const pins = Array.from({ length: ASSIST_PINS_MAX - 1 }, (_, i) => ({ target: `${i + 1}:1`, characterId: 1 }));
  const cur = { pins, at: T };
  assert.ok(!('error' in acceptInto(cur, T, [{ target: 'x', characterId: 1 }])), 'exactly at the cap is accepted');
  assert.deepEqual(acceptInto(cur, T, [{ target: 'x', characterId: 1 }], ['reactions']), { error: ACCEPT_TOO_MANY });
  // A stage pin the new pin replaces does not count twice.
  assert.ok(!('error' in acceptInto(cur, T, [{ target: 'reactions', characterId: 1 }], ['reactions'])));
});
