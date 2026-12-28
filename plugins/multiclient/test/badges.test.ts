import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeAria, badgeChips, cornerOf, fontPx, groupByCorner, hasStatus, labelFor } from '../src/logic/badges.js';
import { CHIP_LEVEL, CHIP_ORDER } from '../src/vendor/gamelog-state/index.js';
import type { Chip, ChipId } from '../src/vendor/gamelog-state/index.js';
import type { BusStatus } from '../src/bus.js';

const NOW = 5_000_000;
const chipOf = (id: ChipId, extra: Partial<Chip> = {}): Chip => ({ id, level: CHIP_LEVEL[id], since: NOW - 5_000, ...extra });
const view = (chip: Chip | null, frame: BusStatus['frame'], more: ChipId[] = []): BusStatus => ({ level: chip ? chip.level : 'none', frame, chip, more, late: false });

test('cornerOf follows the board and is total over every chip id', () => {
  const want: Record<ChipId, string> = {
    tackled: 'tl', attack: 'tl', jammed: 'tl', miningStopped: 'tr', miningStalled: 'tr', miningActive: 'tr', repaired: 'bl', quiet: 'br', unsupported: 'br',
  };
  for (const id of CHIP_ORDER) assert.equal(cornerOf(id), want[id], id); // a new ChipId without a corner fails here (and in tsc)
  assert.equal(Object.keys(want).length, CHIP_ORDER.length);
});

test('groupByCorner keeps chip order, the first chip is at the corner, empty corners are absent', () => {
  assert.deepEqual(groupByCorner([]), []);
  assert.deepEqual(groupByCorner(['attack', 'jammed', 'quiet']), [{ corner: 'tl', chips: ['attack', 'jammed'] }, { corner: 'br', chips: ['quiet'] }]);
  assert.deepEqual(groupByCorner(['repaired', 'miningActive', 'tackled']).map((g) => g.corner), ['tl', 'tr', 'bl']);
  assert.deepEqual(groupByCorner(['miningStopped', 'miningActive']), [{ corner: 'tr', chips: ['miningStopped', 'miningActive'] }]);
});

test('badgeChips: the top chip, then the others; hasStatus is true for any chip including miningActive', () => {
  assert.deepEqual(badgeChips(view(chipOf('tackled'), 'alert', ['attack'])), ['tackled', 'attack']);
  assert.deepEqual(badgeChips(view(null, 'none')), []);
  assert.equal(hasStatus(view(chipOf('miningActive'), 'none')), true);
  for (const id of CHIP_ORDER) assert.equal(hasStatus(view(chipOf(id), 'none')), true, id);
  assert.equal(hasStatus(null), false);
  assert.equal(hasStatus(view(null, 'none')), false);
});

test('hasStatus: a frame-only state (combat engaged, no chip) opens no badge overlay, since a badge shows chips', () => {
  assert.equal(hasStatus(view(null, 'attention')), false);
});

test('labelFor: the word on the first badge of a corner only', () => {
  const g = groupByCorner(['tackled', 'attack', 'repaired']);
  assert.equal(labelFor(g, 'tackled', 'tackled', 'normal', 320).word, true);
  assert.equal(labelFor(g, 'attack', 'tackled', 'normal', 320).word, false);
  assert.equal(labelFor(g, 'repaired', 'tackled', 'normal', 320).word, true);
});

test('labelFor: the detail only on the top chip, normal density, 260 px or wider', () => {
  const g = groupByCorner(['attack']);
  assert.equal(labelFor(g, 'attack', 'attack', 'normal', 260).detail, true);
  assert.equal(labelFor(g, 'attack', 'attack', 'normal', 259).detail, false);
  assert.equal(labelFor(g, 'attack', 'attack', 'compact', 600).detail, false);
  const two = groupByCorner(['tackled', 'attack']);
  assert.equal(labelFor(two, 'attack', 'tackled', 'normal', 600).detail, false); // not the top chip
  assert.equal(labelFor(two, 'tackled', 'tackled', 'normal', 600).detail, true);
  assert.equal(labelFor(two, 'tackled', 'tackled', 'normal', 300).detail, false); // below 420 px it needs its corner alone
});

test('labelFor: below 420 px the detail needs its corner and its edge alone', () => {
  assert.equal(labelFor(groupByCorner(['attack']), 'attack', 'attack', 'normal', 419).detail, true);
  assert.equal(labelFor(groupByCorner(['attack']), 'attack', 'attack', 'normal', 420).detail, true);
  const sharedTop = groupByCorner(['attack', 'miningActive']);
  assert.equal(labelFor(sharedTop, 'attack', 'attack', 'normal', 419).detail, false);
  assert.equal(labelFor(sharedTop, 'attack', 'attack', 'normal', 420).detail, true);
  const otherEdge = groupByCorner(['attack', 'repaired']);
  assert.equal(labelFor(otherEdge, 'attack', 'attack', 'normal', 300).detail, true);
  const bottomShared = groupByCorner(['repaired', 'quiet']);
  assert.equal(labelFor(bottomShared, 'repaired', 'repaired', 'normal', 300).detail, false);
});

test('labelFor: a chip that is in no group shows nothing', () => {
  assert.deepEqual(labelFor([], 'attack', 'attack', 'normal', 400), { word: false, detail: false });
});

test('fontPx is 11 to 15 and monotonic in the width', () => {
  let last = 0;
  for (let w = 0; w <= 1200; w += 10) { const f = fontPx(w); assert.ok(f >= 11 && f <= 15, String(w)); assert.ok(f >= last, String(w)); last = f; }
  assert.equal(fontPx(0), 11); assert.equal(fontPx(400), 13);
  assert.equal(fontPx(NaN), 11); assert.equal(fontPx(5000), 15);
});

test('badgeAria: the top chip gets its accessible name, the others the word', () => {
  const v = view(chipOf('attack', { dpsIn: 120 }), 'alert', ['miningActive']);
  assert.equal(badgeAria(v, 'attack', NOW), 'Under attack, 120 in');
  assert.equal(badgeAria(v, 'miningActive', NOW), 'Mining');
});
