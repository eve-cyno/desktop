// Chip words, details, tooltips: the board 'Status chip copy' (design/plugin-multiclient-overlay-html-2026-10-31.html) is the source of truth.
// Times in a Chip handed to these functions are already on this PC's clock (the engine converts them with CharacterState.toPc).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chipText, chipIcon, chipTitle, chipWord, chipDetail, chipAria, formatClock, notifyText } from '../src/logic/statustext.js';
import type { BusStatus } from '../src/bus.js';
import { CHIP_ORDER, CHIP_LEVEL, QUIET_MS } from '../src/vendor/gamelog-state/index.js';
import type { Chip, ChipId } from '../src/vendor/gamelog-state/index.js';
import { chromeOf, statusDraw } from '../src/logic/overlayview.js';
import { badgeAria } from '../src/logic/badges.js';
import { defaultProfile } from '../src/logic/profile.js';

const NOW = 10_000_000;
const chip = (id: ChipId, extra: Partial<Chip> = {}): Chip => ({ id, level: CHIP_LEVEL[id], since: NOW - 5_000, ...extra });
const view = (c: Chip | null, more: ChipId[] = [], late = false): BusStatus => ({ level: c ? c.level : 'none', frame: 'none', chip: c, more, late });

test('formatClock is m:ss', () => {
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(999), '0:00');
  assert.equal(formatClock(5_000), '0:05');
  assert.equal(formatClock(94_000), '1:34');
  assert.equal(formatClock(400_000), '6:40');
  assert.equal(formatClock(555_999), '9:15');
  assert.equal(formatClock(3_600_000), '60:00');
  assert.equal(formatClock(-5), '0:00');
  assert.equal(formatClock(NaN), '0:00');
});

test('icons: one per chip id', () => {
  const want: Record<ChipId, string> = {
    tackled: 'mc-i-tackle', attack: 'mc-i-attack', jammed: 'mc-i-jam', miningStopped: 'mc-i-stop', miningStalled: 'mc-i-pause',
    repaired: 'mc-i-rep', miningActive: 'mc-i-mine', quiet: 'mc-i-quiet', unsupported: 'mc-i-unread',
  };
  for (const id of CHIP_ORDER) assert.equal(chipIcon(id), want[id], id);
});

test('words', () => {
  const want: Record<ChipId, string> = {
    tackled: 'Tackled', attack: 'Under attack', jammed: 'Jammed', miningStopped: 'Mining stopped', miningStalled: 'Mining stalled',
    repaired: 'Being repaired', miningActive: 'Mining', quiet: 'Quiet', unsupported: 'Log not readable',
  };
  for (const id of CHIP_ORDER) assert.equal(chipWord(id), want[id], id);
});

test('chipText: tackled', () => {
  assert.equal(chipText(chip('tackled', { tackle: 'scramble' }), NOW, 'normal'), 'Tackled scramble');
  assert.equal(chipText(chip('tackled', { tackle: 'disruption' }), NOW, 'normal'), 'Tackled disruption');
  assert.equal(chipText(chip('tackled', { tackle: 'scramble' }), NOW, 'compact'), 'Tackled');
});

test('chipText: attack with and without reps', () => {
  assert.equal(chipText(chip('attack', { dpsIn: 120 }), NOW, 'normal'), 'Under attack 120 in');
  assert.equal(chipText(chip('attack', { dpsIn: 120, repIn: 80 }), NOW, 'normal'), 'Under attack 120 in / 80 rep');
  assert.equal(chipText(chip('attack', { dpsIn: 119.6, repIn: 80.4 }), NOW, 'normal'), 'Under attack 120 in / 80 rep');
  assert.equal(chipText(chip('attack', { dpsIn: 120, repIn: 0.2 }), NOW, 'normal'), 'Under attack 120 in');
  assert.equal(chipText(chip('attack', { dpsIn: 120, repIn: 80 }), NOW, 'compact'), 'Under attack');
});

test('chipText: jammed, quiet-style chips without a detail', () => {
  assert.equal(chipText(chip('jammed'), NOW, 'normal'), 'Jammed');
  assert.equal(chipText(chip('unsupported'), NOW, 'normal'), 'Log not readable');
  assert.equal(chipDetail(chip('jammed'), NOW), '');
});

test('chipText: mining stopped per reason', () => {
  assert.equal(chipText(chip('miningStopped', { reason: 'HoldFull' }), NOW, 'normal'), 'Mining stopped hold full');
  assert.equal(chipText(chip('miningStopped', { reason: 'AsteroidDepleted' }), NOW, 'normal'), 'Mining stopped asteroid depleted');
  assert.equal(chipText(chip('miningStopped', { reason: 'TargetLost' }), NOW, 'normal'), 'Mining stopped target lost');
  assert.equal(chipText(chip('miningStopped', { reason: 'HoldFull' }), NOW, 'compact'), 'Mining stopped');
});

test('chipText: mining stalled counts from the last volley, not from since', () => {
  const c = chip('miningStalled', { since: NOW - 10_000, lastVolley: NOW - 400_000, expectedMs: 94_000 });
  assert.equal(chipText(c, NOW, 'normal'), 'Mining stalled 6:40');
  assert.equal(chipText(c, NOW + 1_000, 'normal'), 'Mining stalled 6:41');
  assert.equal(chipText(c, NOW, 'compact'), 'Mining stalled');
  assert.equal(chipDetail(chip('miningStalled', { since: NOW - 30_000, lastVolley: NOW - 555_000 }), NOW), '9:15');
  assert.equal(chipDetail(chip('miningStalled', { since: NOW - 30_000 }), NOW), '0:30', 'without a volley the clock falls back to since');
});

test('chipText: repaired, mining active, quiet', () => {
  assert.equal(chipText(chip('repaired', { repIn: 80 }), NOW, 'normal'), 'Being repaired 80 rep');
  assert.equal(chipText(chip('miningActive', { expectedMs: 94_000 }), NOW, 'normal'), 'Mining 94 s cycle');
  assert.equal(chipText(chip('miningActive', { expectedMs: 93_600 }), NOW, 'normal'), 'Mining 94 s cycle');
  assert.equal(chipText(chip('miningActive'), NOW, 'normal'), 'Mining', 'none while the cycle is being learned');
  assert.equal(chipText(chip('miningActive', { expectedMs: 94_000 }), NOW, 'compact'), 'Mining');
  // Quiet: since is when the silence reached QUIET_MS (10 min); the board shows the whole silence, 12 min two minutes later.
  assert.equal(QUIET_MS, 600_000);
  assert.equal(chipDetail(chip('quiet', { since: NOW - 120_000 }), NOW), '12 min');
  assert.equal(chipDetail(chip('quiet', { since: NOW }), NOW), '10 min');
  assert.equal(chipDetail(chip('quiet', { since: NOW + 5_000 }), NOW), '10 min', 'never below the threshold');
  assert.equal(chipText(chip('quiet', { since: NOW - 120_000 }), NOW, 'compact'), 'Quiet');
});

test('chipAria: word and detail, the word only for Mining stalled', () => {
  assert.equal(chipAria(chip('tackled', { tackle: 'scramble' }), NOW), 'Tackled, scramble');
  assert.equal(chipAria(chip('attack', { dpsIn: 120, repIn: 80 }), NOW), 'Under attack, 120 in / 80 rep');
  assert.equal(chipAria(chip('miningStalled', { lastVolley: NOW - 400_000 }), NOW), 'Mining stalled');
  assert.equal(chipAria(chip('jammed'), NOW), 'Jammed');
  assert.equal(chipAria(chip('miningActive'), NOW), 'Mining');
});

test('chipTitle: the board tooltip for every chip', () => {
  assert.equal(chipTitle(view(chip('tackled', { tackle: 'scramble' })), NOW), 'Warp scrambled. This ship cannot warp or use a microwarpdrive.');
  assert.equal(chipTitle(view(chip('tackled', { tackle: 'disruption' })), NOW), 'Warp disrupted. This ship cannot warp.');
  assert.equal(chipTitle(view(chip('attack', { dpsIn: 120 })), NOW), 'Taking 120 HP/s of damage.');
  assert.equal(chipTitle(view(chip('attack', { dpsIn: 120, repIn: 80 })), NOW), 'Taking 120 HP/s of damage and receiving 80 HP/s of remote repairs.');
  assert.equal(chipTitle(view(chip('jammed')), NOW), 'Jammed by electronic warfare. This ship cannot lock targets.');
  assert.equal(chipTitle(view(chip('miningStopped', { reason: 'HoldFull' })), NOW), 'Mining stopped: the ore hold is full.');
  assert.equal(chipTitle(view(chip('miningStopped', { reason: 'AsteroidDepleted' })), NOW), 'Mining stopped: the asteroid is depleted.');
  assert.equal(chipTitle(view(chip('miningStopped', { reason: 'TargetLost' })), NOW), 'Mining stopped: the target was lost.');
  assert.equal(chipTitle(view(chip('miningStalled', { since: NOW - 10_000, lastVolley: NOW - 400_000, expectedMs: 94_000 })), NOW),
    'No mining cycle for 6:40; the usual cycle is 94 s. It may have stopped on purpose.');
  assert.equal(chipTitle(view(chip('miningStalled', { lastVolley: NOW - 400_000 })), NOW), 'No mining cycle for 6:40. It may have stopped on purpose.');
  assert.equal(chipTitle(view(chip('repaired', { repIn: 80 })), NOW), 'Receiving 80 HP/s of remote repairs.');
  assert.equal(chipTitle(view(chip('miningActive', { expectedMs: 94_000 })), NOW), 'Mining, one cycle every 94 s.');
  assert.equal(chipTitle(view(chip('miningActive')), NOW), 'Mining. Still learning the cycle time.');
  assert.equal(chipTitle(view(chip('miningActive', { expectedMs: 94_000 }), [], true), NOW), 'Mining, one cycle every 94 s. The next cycle is late.');
  assert.equal(chipTitle(view(chip('quiet', { since: NOW - 120_000 })), NOW), 'No log line for 12 minutes. The client may be idle.');
  assert.equal(chipTitle(view(chip('unsupported')), NOW),
    'Most lines in this log are not recognised. The game may be running in a language other than English.');
});

test('chipTitle: a second line lists the other chips; none without a chip', () => {
  const t = chip('tackled', { tackle: 'scramble' });
  assert.equal(chipTitle(view(t, ['attack', 'miningStopped']), NOW),
    'Warp scrambled. This ship cannot warp or use a microwarpdrive.\nAlso: Under attack, Mining stopped.');
  assert.equal(chipTitle(view(chip('jammed'), ['unsupported']), NOW), 'Jammed by electronic warfare. This ship cannot lock targets.\nAlso: Log not readable.');
  assert.equal(chipTitle(view(null), NOW), '');
});

test('no chip text mentions Unverified, and every chip id has a non-empty word, icon and title', () => {
  for (const id of CHIP_ORDER) {
    const c = chip(id, { tackle: 'scramble', dpsIn: 1, repIn: 1, reason: 'HoldFull', expectedMs: 90_000, lastVolley: NOW - 300_000 });
    const all = [chipText(c, NOW, 'normal'), chipTitle(view(c, CHIP_ORDER.filter((x) => x !== id)), NOW), chipAria(c, NOW)].join('|');
    assert.ok(chipIcon(id).startsWith('mc-i-') && chipWord(id).length > 0 && chipTitle(view(c), NOW).length > 0, id);
    assert.doesNotMatch(all, /unverified/i, id);
  }
});

// Notification text (board 'Final copy'); times are PC time as in the rest of this file
test('notifyText: title and body per chip', () => {
  const n = 'Test Pilot 1';
  const t = (c: Chip) => notifyText(n, c, NOW);
  assert.deepEqual(t(chip('tackled', { tackle: 'scramble' })), { title: 'Test Pilot 1 is tackled', body: 'Warp scrambled. This ship cannot warp or use a microwarpdrive.' });
  assert.deepEqual(t(chip('tackled', { tackle: 'disruption' })), { title: 'Test Pilot 1 is tackled', body: 'Warp disrupted. This ship cannot warp.' });
  assert.deepEqual(t(chip('attack', { dpsIn: 120 })), { title: 'Test Pilot 1 is under attack', body: 'Taking 120 HP/s of damage.' });
  assert.deepEqual(t(chip('attack', { dpsIn: 120, repIn: 80 })), { title: 'Test Pilot 1 is under attack', body: 'Taking 120 HP/s of damage and receiving 80 HP/s of remote repairs.' });
  assert.deepEqual(t(chip('jammed')), { title: 'Test Pilot 1 is jammed', body: 'Electronic warfare is blocking target locks.' });
  assert.deepEqual(t(chip('miningStopped', { reason: 'HoldFull' })), { title: 'Test Pilot 1 stopped mining', body: 'The ore hold is full.' });
  assert.deepEqual(t(chip('miningStopped', { reason: 'AsteroidDepleted' })), { title: 'Test Pilot 1 stopped mining', body: 'The asteroid is depleted.' });
  assert.deepEqual(t(chip('miningStopped', { reason: 'TargetLost' })), { title: 'Test Pilot 1 stopped mining', body: 'The target was lost.' });
  assert.deepEqual(t(chip('repaired', { repIn: 80 })), { title: 'Test Pilot 1 is being repaired', body: 'Receiving 80 HP/s of remote repairs.' });
  for (const id of ['miningActive', 'quiet', 'unsupported'] as const) assert.equal(t(chip(id)), null, id);
});
test('notifyText: the stalled body counts from the last volley, 2:00 or more at the edge (a 94 s cycle)', () => {
  // The stall deadline `since` is behind `now`; the clock reads the silence since the last volley (a 94 s cycle with 25 % tolerance and no extra wait: the deadline is 94 + 23.5 + 3 = 120.5 s after it).
  const c = chip('miningStalled', { since: NOW, expectedMs: 94_000, lastVolley: NOW - 120_500 });
  assert.deepEqual(notifyText('Test Pilot 2', c, NOW), { title: 'Test Pilot 2 may have stopped mining', body: 'No mining cycle for 2:00; the usual cycle is 94 s. It may have stopped on purpose.' });
  assert.equal(notifyText('Test Pilot 2', chip('miningStalled', { since: NOW }), NOW)!.body, 'No mining cycle for 0:00. It may have stopped on purpose.', 'no volley known: counts from since');
});
test('notifyText: the name is cleaned, fitted to 60 characters, and an empty one gives nothing', () => {
  const c = chip('miningStalled', { since: NOW, expectedMs: 94_000, lastVolley: NOW - 270_000 });
  const long = 'Test Pilot ' + 'W'.repeat(29);   // 40 code points
  const r = notifyText(long, c, NOW)!;
  assert.ok(Array.from(r.title).length <= 60, r.title);
  assert.ok(r.title.endsWith(' may have stopped mining'));
  assert.ok(r.title.startsWith('Test Pilot WWW') && r.title.includes('…'));
  assert.equal(notifyText(long, chip('tackled', { tackle: 'scramble' }), NOW)!.title, `${long} is tackled`, 'a short title keeps the whole name');
  const ugly = notifyText('  Test\u0000‮ Pilot​  3 ', chip('jammed'), NOW)!;
  assert.equal(ugly.title, 'Test Pilot 3 is jammed');
  assert.ok(!/[\p{Cc}\p{Cf}]/u.test(ugly.title));
  assert.equal(notifyText('', chip('jammed'), NOW), null);
  assert.equal(notifyText(' ​ ', chip('jammed'), NOW), null);
});

// ---- status looks: the words are the same in every look ----------------------------------------------------------------------------------------
test('every chip id: the tooltip, the accessible name and the detail text are the same in Chip, Strip and Badges', () => {
  for (const id of CHIP_ORDER) {
    const c = chip(id, { tackle: 'scramble', dpsIn: 120, repIn: 80, reason: 'HoldFull', expectedMs: 60_000, lastVolley: NOW - 65_000 });
    const v = view(c, CHIP_ORDER.filter((x) => x !== id).slice(0, 2));
    const tip = chipTitle(v, NOW), aria = chipAria(c, NOW);
    for (const look of ['chip', 'strip', 'badges'] as const) {
      const p = defaultProfile('p1', 'P'); p.look = look;
      const d = statusDraw(v, chromeOf(p, 'normal', false, 'live'), true, 'live', NOW, look);
      assert.equal(d.chip === null ? d.title : d.chipTitle, tip, `${id} ${look}: the tooltip`);
      assert.equal(d.level, v.frame === 'none' ? null : v.frame, `${id} ${look}: the frame level`);
      if (d.chip !== null) { assert.equal(d.chip.id, id); assert.equal(chipAria(d.chip, NOW), aria); assert.equal(chipDetail(d.chip, NOW), chipDetail(c, NOW)); }
    }
    assert.equal(badgeAria(v, id, NOW), aria, `${id}: the badge's name is the chip's`);
  }
});

test('the stalled-mining clock reads the same in every look (chipDetail from lastVolley, formatClock)', () => {
  const c = chip('miningStalled', { lastVolley: NOW - 125_000 });
  for (const look of ['chip', 'strip', 'badges'] as const) {
    const p = defaultProfile('p1', 'P'); p.look = look;
    const d = statusDraw(view(c), chromeOf(p, 'normal', false, 'live'), true, 'live', NOW, look);
    assert.equal(look === 'badges' ? chipDetail(c, NOW) : chipDetail(d.chip!, NOW), '2:05', look);
  }
  assert.equal(chipDetail(c, NOW + 10_000), '2:15');
});
