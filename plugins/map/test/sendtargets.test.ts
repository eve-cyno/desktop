import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MenuContext } from '../src/logic/menu.js';
import { allTarget, atATime, characterTarget, groupTarget, takeBatch } from '../src/logic/sendtargets.js';

const many = (n: number, online = (i: number) => i % 2 === 0) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, online: online(i + 1) }));
function ctx(chars: ReturnType<typeof many>, groups: { id: string; name: string; characterIds: number[] }[] = [], windows = true): Pick<MenuContext, 'send' | 'grants'> {
  return { send: { available: true, busy: false, characters: chars, groups, shortcutId: null, shortcutWhy: null, lastFail: new Map() }, grants: { characters: true, esi: true, windows, clipboard: false } };
}

test('one character is a batch of one', () => {
  assert.deepEqual(characterTarget(7), { ids: [7], rest: [], total: 1 });
});
test('a batch holds 20 and offers the rest in the same order', () => {
  const t = takeBatch(Array.from({ length: 23 }, (_, i) => i + 1));
  assert.deepEqual(t.ids, Array.from({ length: 20 }, (_, i) => i + 1)); assert.deepEqual(t.rest, [21, 22, 23]); assert.equal(t.total, 23);
  assert.deepEqual(takeBatch([1, 2, 2, 3]).ids, [1, 2, 3], 'a repeated id is sent once');
});
test('a group is its members in the group order; unknown members are left out; a gone group is null', () => {
  const c = ctx(many(5), [{ id: 'g', name: 'G', characterIds: [4, 2, 9] }]);
  assert.deepEqual(groupTarget(c, 'g'), { ids: [4, 2], rest: [], total: 2, offline: [] });
  assert.equal(groupTarget(c, 'nope'), null);
});
test('a group sends to its online members only; the offline ones are returned in the group order', () => {
  const c = ctx(many(6), [{ id: 'g', name: 'G', characterIds: [5, 4, 3, 2, 9] }]);   // online: 2, 4, 6
  assert.deepEqual(groupTarget(c, 'g'), { ids: [4, 2], rest: [], total: 2, offline: [5, 3] });
  const none = groupTarget(ctx(many(6, () => false), [{ id: 'g', name: 'G', characterIds: [1, 2] }]), 'g')!;
  assert.deepEqual(none, { ids: [], rest: [], total: 0, offline: [1, 2] });
  const noWin = groupTarget(ctx(many(6), [{ id: 'g', name: 'G', characterIds: [5, 4] }], false), 'g')!;
  assert.deepEqual(noWin, { ids: [5, 4], rest: [], total: 2, offline: [] }, 'without the window list nobody is offline');
});
test('a group over 20 reads "20 of 23 at a time" and sends the first 20', () => {
  const ids = Array.from({ length: 23 }, (_, i) => i + 1);
  const t = groupTarget(ctx(many(23, () => true), [{ id: 'g', name: 'G', characterIds: ids }]), 'g')!;
  assert.equal(t.ids.length, 20); assert.deepEqual(t.rest, [21, 22, 23]);
  assert.equal(atATime(t.total), '20 of 23 at a time');
  assert.equal(atATime(20), null); assert.equal(atATime(3), null);
});
test('all online is the characters with an EVE window open, in the submenu order, first 20', () => {
  const t = allTarget(ctx(many(50, () => true)));
  assert.equal(t.ids.length, 20); assert.equal(t.rest.length, 30); assert.deepEqual(t.ids.slice(0, 3), [1, 2, 3]);
  assert.deepEqual(allTarget(ctx(many(6))).ids, [2, 4, 6], 'offline ones are left out');
  assert.deepEqual(allTarget(ctx(many(6, () => false))), { ids: [], rest: [], total: 0 });
});
test('without the window list all means every character', () => {
  assert.deepEqual(allTarget(ctx(many(5, () => false), [], false)).ids, [1, 2, 3, 4, 5]);
});
