import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SystemState, countOf } from '../src/logic/state.js';
import type { Flag, ParsedLine, ShipCount } from '../src/logic/parse.js';

const MIN = 60_000; const EXPIRY = 15 * MIN; const CLEAR = 5 * MIN;
const T0 = 1_800_000_000_000;

function rig(start = T0) {
  let t = start;
  const s = new SystemState({ expiryMs: EXPIRY, clearMs: CLEAR, now: () => t });
  return { s, set: (v: number) => { t = v; }, add: (ms: number) => { t += ms; } };
}
const ship = (typeId: number, name: string, count: number): ShipCount => ({ typeId, name, group: 'g', count });
test('a silent line keeps its own time for expiry, a live one goes by C9', () => {
  const a = rig().s.apply(line(), T0 - 14 * MIN, true)!.entry;
  assert.equal(a.expiresAt, T0 + MIN);
  assert.equal(rig().s.apply(line(), T0 - 14 * MIN)!.entry.expiresAt, T0 + EXPIRY);
  assert.equal(rig().s.apply(line(), T0 + 5 * MIN, true)!.entry.expiresAt, T0 + EXPIRY, 'never from the future');
  assert.equal(rig().s.apply(line({ kind: 'clear' }), T0 - 2 * MIN, true)!.entry.expiresAt, T0 + 3 * MIN);
});
test('outdated: only a line older than the news on that system', () => {
  const { s } = rig();
  assert.equal(s.outdated(T0 - MIN, 7), false);
  s.apply(line(), T0);
  assert.equal(s.outdated(T0 - MIN, 7), true); assert.equal(s.outdated(T0, 7), false); assert.equal(s.outdated(T0 - MIN, 8), false);
});
test('cleared: only a line older than a clr on that system', () => {
  const { s } = rig();
  s.apply(line(), T0);
  assert.equal(s.cleared(T0 - MIN, 7), false, 'an open entry takes late lines');
  s.apply(line({ kind: 'clear' }), T0);
  assert.equal(s.cleared(T0 - MIN, 7), true); assert.equal(s.cleared(T0, 7), false); assert.equal(s.cleared(T0 - MIN, 8), false);
});
function line(o: Partial<ParsedLine> & { kind?: ParsedLine['kind'] } = {}): ParsedLine {
  return { kind: 'report', system: 7, confidence: 'exact', candidates: [7], pilots: [], plus: null, ships: [], flags: [], ...o };
}

test('C16: a silent line on a channel entry never grows it into an alarm', () => {
  const s = new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => 1_000 });
  const G = 7;
  const p = (plus: number): ParsedLine => ({ kind: 'report', system: G, confidence: 'exact', candidates: [G], pilots: [], plus, ships: [], flags: [] });
  s.apply(p(6), 1_000);
  const c = s.apply(p(42), 1_000, true)!;
  assert.equal(c.type, 'updated'); assert.equal(c.entry.silent, false);
  assert.equal(s.apply(p(50), 1_000)!.type, 'grew');
});
test('a bare clr closes an open entry only; a named clr always leaves its marker', () => {
  const s = new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => 1_000 });
  const clr = (fromLast: boolean): ParsedLine => ({ kind: 'clear', system: 7, confidence: 'exact', candidates: [7], pilots: [], plus: null, ships: [], flags: [], ...(fromLast ? { fromLast } : {}) });
  assert.equal(s.apply(clr(true), 1_000), null);
  assert.equal(s.apply(clr(false), 1_000)!.type, 'closed');
  assert.equal(s.apply(clr(true), 1_000), null, 'already closed');
});
test('stale: a line as old as the expiry', () => {
  const s = new SystemState({ expiryMs: 900_000, clearMs: 300_000, now: () => 2_000_000 });
  assert.equal(s.stale(2_000_000 - 899_999), false); assert.equal(s.stale(2_000_000 - 900_000), true);
});
test('a bare +12 is 12, and a later +3 replaces it: the last +N counts', () => {
  const { s } = rig();
  const a = s.apply(line({ plus: 12 }), T0)!;
  assert.equal(a.type, 'opened'); assert.equal(countOf(a.entry), 12);
  assert.equal(countOf(s.apply(line({ plus: 3 }), T0)!.entry), 3);
});
test('a name with +7 is 8', () => assert.equal(countOf(rig().s.apply(line({ pilots: ['a'], plus: 7 }), T0)!.entry), 8));
test('ships alone can raise the count', () => assert.equal(countOf(rig().s.apply(line({ pilots: ['x'], ships: [ship(1, 'E', 5), ship(2, 'A', 3)] }), T0)!.entry), 8));
test('a report with nothing else counts 1', () => assert.equal(countOf(rig().s.apply(line(), T0)!.entry), 1));
test('two reports naming two pilots count 2; a repeated pilot does not grow it', () => {
  const { s } = rig();
  s.apply(line({ pilots: ['a'] }), T0);
  const b = s.apply(line({ pilots: ['b'] }), T0)!;
  assert.equal(b.type, 'grew'); assert.equal(countOf(b.entry), 2); assert.equal(b.before, 1);
  const c = s.apply(line({ pilots: ['a'] }), T0)!;
  assert.equal(c.type, 'updated'); assert.equal(countOf(c.entry), 2);
});
test('an nv report refreshes the entry, adds the tag and counts its pilot', () => {
  const { s, add } = rig();
  s.apply(line({ pilots: ['a'] }), T0);
  add(MIN);
  const e = s.apply(line({ pilots: ['b'], flags: ['nv' as Flag] }), T0 + MIN)!.entry;
  assert.equal(e.expiresAt, T0 + MIN + EXPIRY);
  assert.ok(e.flags.has('nv')); assert.equal(countOf(e), 2);
});
test('repeated ships take the larger number, not the sum', () => {
  const { s } = rig();
  s.apply(line({ ships: [ship(1, 'E', 5)] }), T0);
  assert.equal(countOf(s.apply(line({ ships: [ship(1, 'E', 3)] }), T0)!.entry), 5);
});
test('clr closes: count 0, a short marker, the report data gone', () => {
  const { s } = rig();
  s.apply(line({ pilots: ['a'], plus: 3 }), T0);
  const c = s.apply(line({ kind: 'clear' }), T0)!;
  assert.equal(c.type, 'closed'); assert.equal(c.before, 4); assert.equal(countOf(c.entry), 0);
  assert.equal(c.entry.expiresAt, T0 + CLEAR);
  assert.equal(s.open().length, 0); assert.equal(s.all().length, 1);
});
test('clr with nothing open makes only that closed entry', () => {
  const c = rig().s.apply(line({ kind: 'clear' }), T0)!;
  assert.equal(c.type, 'closed'); assert.equal(c.before, 0); assert.equal(c.entry.closed, true);
});
test('a report after clr opens fresh, with the old pilots gone', () => {
  const { s } = rig();
  s.apply(line({ pilots: ['a', 'b'] }), T0);
  s.apply(line({ kind: 'clear' }), T0);
  const r = s.apply(line({ pilots: ['c'] }), T0)!;
  assert.equal(r.type, 'opened'); assert.equal(countOf(r.entry), 1);
});
test('a follow-up adds to an open entry and reports updated even when the count rises (C16)', () => {
  const { s } = rig();
  s.apply(line({ pilots: ['a'] }), T0);
  const f = s.apply(line({ kind: 'follow-up', ships: [ship(1, 'E', 5)] }), T0)!;
  assert.equal(f.type, 'updated'); assert.equal(countOf(f.entry), 5);
});
test('a follow-up never opens an entry', () => {
  const { s } = rig();
  assert.equal(s.apply(line({ kind: 'follow-up', plus: 3 }), T0), null);
  s.apply(line({ kind: 'clear' }), T0);
  assert.equal(s.apply(line({ kind: 'follow-up', plus: 3 }), T0), null);
});
test('ambiguous and none change nothing', () => {
  const { s } = rig();
  assert.equal(s.apply(line({ confidence: 'ambiguous', system: -1 }), T0), null);
  assert.equal(s.apply(line({ confidence: 'none', system: -1 }), T0), null);
  assert.equal(s.apply(line({ kind: 'question' }), T0), null);
  assert.equal(s.apply(line({ kind: 'chatter' }), T0), null);
  assert.equal(s.all().length, 0);
});
test('tick expires an entry at last report plus the expiry', () => {
  const { s, set } = rig();
  s.apply(line({ pilots: ['a'] }), T0);
  set(T0 + EXPIRY - 1);
  assert.equal(s.tick().length, 0);
  set(T0 + EXPIRY);
  const out = s.tick();
  assert.equal(out.length, 1); assert.equal(out[0].type, 'expired'); assert.equal(out[0].before, 1);
  assert.equal(s.all().length, 0);
});
test('setExpiry applies to new reports', () => {
  const { s } = rig();
  const a = s.apply(line({ system: 1 }), T0)!.entry;
  s.setExpiry(MIN);
  assert.equal(a.expiresAt, T0 + EXPIRY);
  assert.equal(s.apply(line({ system: 2 }), T0)!.entry.expiresAt, T0 + MIN);
});
test('a Local list on an open entry sets the number only: kind and count stay', () => {
  const { s } = rig();
  s.apply(line({ pilots: ['a'] }), T0);
  const c = s.applyLocal(7, 12, T0);
  assert.equal(c.type, 'updated'); assert.equal(c.entry.localCount, 12); assert.equal(countOf(c.entry), 1); assert.equal(c.entry.silent, false);
});
test('a Local list with no entry opens a silent one that counts its number', () => {
  const c = rig().s.applyLocal(7, 12, T0);
  assert.equal(c.type, 'opened'); assert.equal(countOf(c.entry), 12); assert.equal(c.entry.silent, true); assert.equal(c.entry.reports, 0);
});
test('silent opens a silent entry, a channel report clears the mark and counts as opened (C16)', () => {
  const { s } = rig();
  assert.equal(s.apply(line({ pilots: ['a'] }), T0, true)!.entry.silent, true);
  assert.equal(s.apply(line({ pilots: ['b'] }), T0, true)!.entry.silent, true);
  const c = s.apply(line({ pilots: ['a'] }), T0)!;
  assert.equal(c.entry.silent, false); assert.equal(c.type, 'opened');
});
test('Review Focus 1: a log time 20 minutes behind the PC clock still lands (C9)', () => {
  const { s, set } = rig();
  set(T0 + 20 * MIN);
  const e = s.apply(line(), T0)!.entry;
  assert.equal(e.expiresAt, T0 + 20 * MIN + EXPIRY);
  assert.equal(s.tick().length, 0);
});
test('Review Focus 1: a log time ahead of the PC clock is clamped, so no age is negative (C9)', () => {
  const e = rig().s.apply(line(), T0 + 5 * MIN)!.entry;
  assert.equal(e.firstAt, T0); assert.equal(e.lastAt, T0); assert.equal(e.expiresAt, T0 + EXPIRY);
});
test('a small skew keeps the log time', () => {
  const { s, set } = rig();
  set(T0 + 30_000);
  assert.equal(s.apply(line(), T0)!.entry.expiresAt, T0 + EXPIRY);
});
