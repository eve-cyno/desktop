import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextInCycle, nextLogin, toggleSkip } from '../src/logic/cycle.js';
import type { WindowLite } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';

const [A, B, C, D] = KEYS;
const bounds = { x: 0, y: 0, width: 100, height: 100 };
const client = (id: number, key: string): WindowLite => ({ id, kind: 'client', key, active: false, minimized: false, bounds });
const login = (id: number): WindowLite => ({ id, kind: 'login', key: null, active: false, minimized: false, bounds });
const other = (id: number): WindowLite => ({ id, kind: 'other', key: null, active: false, minimized: false, bounds });
const none: ReadonlySet<string> = new Set();
// Window ids are the key's index + 10, so ids and member order differ in some tests.
const all = [client(10, A), client(11, B), client(12, C), client(13, D)];
const run = (members: string[], windows: WindowLite[], activeWindowId: number | null, dir: 1 | -1 = 1, skipped: ReadonlySet<string> = none) =>
  nextInCycle({ members, windows, activeWindowId, skipped, dir });

test('goes to the member after the active window', () => {
  assert.equal(run([A, B, C], all, 11), 12);
  assert.equal(run([A, B, C], all, 10), 11);
  assert.equal(run([C, A, B], all, 12), 10); // member order, not window order
});
test('wraps and goes backward', () => {
  assert.equal(run([A, B, C], all, 10, -1), 12);
  assert.equal(run([A, B, C], all, 12, 1), 10);
  assert.equal(run([A, B, C], all, 12, -1), 11);
});
test('skips offline and skipped members', () => {
  const w = [client(10, A), client(12, C), client(13, D)]; // B offline
  assert.equal(run([A, B, C, D], w, 10, 1, new Set([C])), 13);
  assert.equal(run([A, B, C, D], w, 10, -1, new Set([C])), 13);
  assert.equal(run([A, B, C, D], w, 13, 1, new Set([C])), 10);
});
test('returns null when only the active member is left', () => {
  const w = [client(10, A), client(12, C), client(13, D)];
  assert.equal(run([A, B, C, D], w, 10, 1, new Set([C, D])), null);
  assert.equal(run([A], all, 10), null);
  assert.equal(run([A], all, 10, -1), null);
  assert.equal(run([A, A, A], all, 10), null); // duplicate members are one member
});
test('never focuses an unlisted character', () => {
  for (const active of [10, 11, 12, 13, null]) for (const dir of [1, -1] as const) {
    const r = run([A, B, C], all, active, dir);
    assert.notEqual(r, 13);
  }
  assert.equal(run([A, B, C], all, 12), 10); // wraps past D, which is online but unlisted
});
test('active window outside the group goes to the first online member', () => {
  const w = [...all, login(1), other(2)];
  assert.equal(run([B, C], w, 10), 11); // active is an unlisted client
  assert.equal(run([B, C], w, 1), 11); // active is a login window
  assert.equal(run([B, C], w, 2), 11); // active is some other window
  assert.equal(run([B, C], w, null), 11);
  assert.equal(run([B, C], w, 999), 11); // active id not in the list at all
  assert.equal(run([B, C], w, null, -1), 12); // backward enters from the end
  assert.equal(run([B, C], all, 10, 1, new Set([B])), 12); // first ONLINE and not skipped
  assert.equal(run([B, C], [client(10, A)], null), null); // nobody online
});
test('an empty group cycles every client in window-id order', () => {
  const w = [client(12, C), client(10, A), client(13, D), client(11, B), login(1), other(2)];
  assert.equal(run([], w, 10), 11);
  assert.equal(run([], w, 13), 10);
  assert.equal(run([], w, 10, -1), 13);
  assert.equal(run([], w, 1), 10);
  assert.equal(run([], w, null), 10);
  assert.equal(run([], [client(10, A)], 10), null);
  assert.equal(run([], [], null), null);
  assert.equal(run([], w, 10, 1, new Set([B])), 12); // skips apply to an empty group as well
});
test('login windows are never in a cycle', () => {
  const w = [login(1), client(10, A), login(2), client(11, B), login(3)];
  assert.equal(run([A, B], w, 10), 11);
  assert.equal(run([A, B], w, 11), 10);
  assert.equal(run([], w, 11), 10);
  assert.equal(run([A, B], [login(1), login(2)], null), null);
  assert.equal(run([], [login(1), login(2)], 1), null);
});
test('same character with two windows uses the lowest window id', () => {
  const w = [client(15, B), client(11, B), client(10, A), client(12, C)];
  assert.equal(run([A, B, C], w, 10), 11);
  assert.equal(run([A, B, C], w, 11), 12);
  assert.equal(run([A, B, C], w, 15), 12); // the other B window counts as B
  assert.equal(run([A, B, C], w, 12), 10);
  assert.equal(run([A, B], [client(10, A), client(11, A)], 11), null); // only A exists
});
test('a member key with no online window is passed over', () => {
  assert.equal(run([A, 'f'.repeat(32), B], all, 10), 11);
});
test('a skipped active member still moves on', () => {
  assert.equal(run([A, B, C], all, 10, 1, new Set([A])), 11);
});
test('works with 33 and more clients', () => {
  const keys = Array.from({ length: 40 }, (_, i) => i.toString(16).padStart(32, '0'));
  const w = keys.map((k, i) => client(100 + i, k)).reverse();
  assert.equal(run(keys, w, 100 + 32), 100 + 33);
  assert.equal(run(keys, w, 100 + 39), 100);
  assert.equal(run([], w, 100 + 39), 100);
  assert.equal(run(keys.slice(0, 33), w, 100 + 32), 100);
  assert.equal(run(keys.slice(0, 33), w, 100, -1), 100 + 32);
});
test('does not mutate its input', () => {
  const members = [A, B, C], skipped = new Set([B]), w = structuredClone(all);
  run(members, w, 10, 1, skipped);
  assert.deepEqual(members, [A, B, C]);
  assert.deepEqual([...skipped], [B]);
  assert.deepEqual(w, all);
});
test('nextLogin rotates login windows in id order', () => {
  const w = [login(7), client(10, A), login(3), other(1), login(5)];
  assert.equal(nextLogin(w, 3, 1), 5);
  assert.equal(nextLogin(w, 5, 1), 7);
  assert.equal(nextLogin(w, 7, 1), 3);
  assert.equal(nextLogin(w, 3, -1), 7);
  assert.equal(nextLogin(w, 7, -1), 5);
  assert.equal(nextLogin(w, 10, 1), 3); // active is not a login window: first
  assert.equal(nextLogin(w, null, 1), 3);
  assert.equal(nextLogin(w, null, -1), 7);
  assert.equal(nextLogin([login(3)], 3, 1), null);
  assert.equal(nextLogin([login(3)], null, 1), 3);
  assert.equal(nextLogin([client(10, A)], null, 1), null);
  assert.equal(nextLogin([], null, 1), null);
});
test('toggleSkip is a pure toggle', () => {
  const s: ReadonlySet<string> = new Set([A]);
  const added = toggleSkip(s, B);
  assert.deepEqual([...added].sort(), [A, B].sort());
  assert.deepEqual([...toggleSkip(s, A)], []);
  assert.deepEqual([...s], [A]); // input untouched
  assert.notEqual(added, s);
  assert.deepEqual([...toggleSkip(toggleSkip(s, C), C)], [A]);
});
