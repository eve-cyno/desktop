// logic/linked.ts: linked host groups. Names are synthetic ("Pilot A"), ids fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRead, effectiveOrder, resolveMember, shownList, entryIsDefault, setChords, setOrder, resetOrder, forget, syncNames, hostKeysOf, type HostAnswer, type HostGroup } from '../src/logic/linked.js';
import { LIMITS } from '../src/logic/limits.js';
import type { LinkedOverride, WindowLite } from '../src/logic/types.js';
import { KEYS } from './fixtures.js';

const R = { x: 0, y: 0, width: 1, height: 1 };
const win = (id: number, key: string | null, characterId?: number): WindowLite => ({ id, kind: 'client', key, active: false, minimized: false, bounds: R, ...(characterId === undefined ? {} : { characterId }) });
const member = (id: number, name = `Pilot ${id}`) => ({ id, name });
const grp = (id: string, name: string, ids: number[]): HostGroup => ({ id, name, members: ids.map((i) => member(i)) });
const ans = (...groups: HostGroup[]): HostAnswer => ({ groups });
const ent = (host: string, o: Partial<LinkedOverride> = {}): LinkedOverride => ({ host, name: host.toUpperCase(), order: [], forward: [], backward: [], ...o });

test('effective order keeps the override and appends new host members in host order', () => {
  const rows = [{ id: 1, name: 'Pilot A', key: KEYS[1] }, { id: 2, name: 'Pilot B', key: KEYS[2] }, { id: 3, name: 'Pilot C', key: KEYS[3] }, { id: 4, name: 'Pilot D', key: null }];
  const o = effectiveOrder(rows, ent('g1', { order: [KEYS[3], KEYS[1]] }));
  assert.deepEqual(o.map((r) => r.id), [3, 1, 2, 4]);
  assert.deepEqual(effectiveOrder(rows, undefined).map((r) => r.id), [1, 2, 3, 4]);
});
test('a member removed in the host leaves the cycle at once, and the override keeps its place', () => {
  const e = ent('g1', { order: [KEYS[3], KEYS[1], KEYS[2]] });
  const now = [{ id: 1, name: 'A', key: KEYS[1] }, { id: 3, name: 'C', key: KEYS[3] }];
  assert.deepEqual(effectiveOrder(now, e).map((r) => r.key), [KEYS[3], KEYS[1]]);
  assert.deepEqual(e.order, [KEYS[3], KEYS[1], KEYS[2]]); // not mutated: a quick move out and back keeps its place
});
test('effective order is capped at LIMITS.members and drops duplicate keys', () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({ id: i, name: `P${i}`, key: i.toString(16).padStart(32, '0') }));
  assert.equal(effectiveOrder(rows, undefined).length, LIMITS.members);
  const dup = [{ id: 1, name: 'A', key: KEYS[1] }, { id: 2, name: 'A2', key: KEYS[1] }];
  assert.deepEqual(effectiveOrder(dup, undefined).map((r) => r.id), [1]);
});
test('a host rename changes the shown name, not the override', () => {
  const e = ent('g1', { name: 'Old', order: [KEYS[1]], forward: ['F9'] });
  const a = ans(grp('g1', 'New', [1]));
  const items = shownList(a, [e]).items;
  assert.equal(items[0].name, 'New');
  const synced = syncNames([e], a);
  assert.deepEqual(synced, [{ ...e, name: 'New' }]);
  assert.equal(syncNames(synced, a), synced); // nothing to write: same array
});
test('an absent group with an override is dormant; without one it is not listed', () => {
  const a = ans(grp('g2', 'Two', [1]));
  const s = shownList(a, [ent('g1', { forward: ['F9'] })]);
  assert.deepEqual(s.items.map((i) => [i.host, i.state]), [['g2', 'live'], ['g1', 'dormant']]);
  assert.deepEqual(shownList(ans(), []).items, []);
  assert.deepEqual(shownList(a, []).items.map((i) => i.host), ['g2']);
});
test('a failed read keeps the last answer and makes nothing dormant', () => {
  const a = ans(grp('g1', 'One', [1]));
  const bad = { ok: false } as const;
  const r = applyRead(a, { ok: true, value: [{ id: 'g1', name: 'One', characterIds: [1] }] }, bad);
  assert.equal(r.failed, true);
  assert.equal(r.answer, a);
  assert.deepEqual(shownList(r.answer, [ent('g1')]).items.map((i) => i.state), ['live']);
});
test('groups() works and list() fails: the read failed; the other way too', () => {
  const g = { ok: true, value: [{ id: 'g1', name: 'One', characterIds: [1] }] } as const;
  const l = { ok: true, value: [{ id: 1, name: 'Pilot 1' }] } as const;
  assert.equal(applyRead(null, g, { ok: false }).failed, true);
  assert.equal(applyRead(null, { ok: false }, l).failed, true);
  assert.equal(applyRead(null, g, { ok: false }).answer, null);
  const good = applyRead(null, g, l);
  assert.equal(good.failed, false);
  assert.deepEqual(good.answer, ans(grp('g1', 'One', [1])));
});
test('a good read joins names, drops members list() does not know, and rejects a bad group id', () => {
  const r = applyRead(null, { ok: true, value: [{ id: 'g1', name: 'One', characterIds: [1, 9] }, { id: 'bad', name: 'X', characterIds: [1] }] }, { ok: true, value: [{ id: 1, name: 'Pilot 1' }] });
  assert.deepEqual(r.answer, ans(grp('g1', 'One', [1])));
});
test('no answer yet: stored entries are listed as unread, no live groups', () => {
  const s = shownList(null, [ent('g1'), ent('g2')]);
  assert.deepEqual(s.items.map((i) => i.state), ['unread', 'unread']);
  assert.equal(s.liveTotal, 0);
});
test('at most 10 live groups shown; a live group with an entry is shown past the tenth; dormant follow and do not count; the rest is reported', () => {
  const groups = Array.from({ length: 13 }, (_, i) => grp(`g${i + 1}`, `Group ${i + 1}`, [i + 1]));
  const a = ans(...groups);
  const plain = shownList(a, []);
  assert.deepEqual(plain.items.map((i) => i.host), groups.slice(0, 10).map((g) => g.id));
  assert.equal(plain.liveTotal, 13);
  assert.equal(plain.shownLive, 10);
  const s = shownList(a, [ent('g12', { forward: ['F9'] }), ent('g99', { forward: ['F8'] }), ent('g3')]);
  assert.deepEqual(s.items.map((i) => i.host), [...groups.slice(0, 10).map((g) => g.id), 'g12', 'g99']);
  assert.equal(s.items[11].state, 'dormant');
  assert.equal(s.shownLive, 11);
  assert.equal(s.liveTotal, 13);
  assert.equal(s.hidden, 2);
  // the cap is on live groups counted before the entry ones: 10 first + entry-groups past the tenth
  const ten = shownList(a, [ent('g1'), ent('g2')]);
  assert.equal(ten.shownLive, 10);
});
test('resolution: window characterId first, then remembered name; unresolved members are not cycled', () => {
  const names = { [KEYS[5]]: 'Pilot 1', [KEYS[6]]: 'Pilot 2', [KEYS[7]]: 'Pilot 3' };
  const ws = [win(1, KEYS[0], 1), win(2, KEYS[6])];
  assert.equal(resolveMember(member(1), ws, names), KEYS[0]); // characterId wins over the name match KEYS[5]
  assert.equal(resolveMember(member(2), ws, names), KEYS[6]); // by name
  assert.equal(resolveMember(member(3), ws, names), KEYS[7]); // remembered, offline
  assert.equal(resolveMember(member(4), ws, names), null);
  const g = grp('g1', 'One', [1, 4]);
  assert.deepEqual(hostKeysOf(g, ws, names), [KEYS[0]]);
});
test('with the host vault map null (no window has characterId) every member resolves by name', () => {
  const names = { [KEYS[1]]: 'Pilot 1', [KEYS[2]]: 'Pilot 2' };
  const ws = [win(1, KEYS[1]), win(2, KEYS[2])];
  assert.deepEqual(hostKeysOf(grp('g1', 'One', [2, 1]), ws, names), [KEYS[2], KEYS[1]]);
});
test('two keys with one name: the one with a window wins', () => {
  const names = { [KEYS[1]]: 'Pilot 1', [KEYS[2]]: 'Pilot 1' };
  assert.equal(resolveMember(member(1), [win(1, KEYS[2])], names), KEYS[2]);
});

test('entry rules: an entry with no chord and the host order is dropped; the 32 cap refuses a new entry', () => {
  const host = [KEYS[1], KEYS[2]];
  assert.equal(entryIsDefault(ent('g1'), host), true);
  assert.equal(entryIsDefault(ent('g1', { order: [KEYS[1], KEYS[2]] }), host), true);
  assert.equal(entryIsDefault(ent('g1', { order: [KEYS[2], KEYS[1]] }), host), false);
  assert.equal(entryIsDefault(ent('g1', { forward: ['F9'] }), host), false);
  let list: LinkedOverride[] = [];
  list = setChords(list, 'g1', 'One', 1, ['F9'], host) as LinkedOverride[];
  assert.deepEqual(list, [{ host: 'g1', name: 'One', order: [], forward: ['F9'], backward: [] }]);
  list = setChords(list, 'g1', 'One', 1, [], host) as LinkedOverride[];
  assert.deepEqual(list, []); // last chord removed, host order: gone
  list = setOrder(list, 'g1', 'One', [KEYS[2], KEYS[1]], host) as LinkedOverride[];
  assert.equal(list.length, 1);
  list = resetOrder(list, 'g1', host);
  assert.deepEqual(list, []);
  const full = Array.from({ length: LIMITS.linked }, (_, i) => ent(`g${i + 1}`, { forward: ['F9'] }));
  assert.equal(setChords(full, 'g99', 'X', 1, ['F8'], host), null);
  assert.equal(setOrder(full, 'g99', 'X', [KEYS[2], KEYS[1]], host), null);
  assert.notEqual(setChords(full, 'g1', 'One', 1, ['F7'], host), null); // an existing entry may change
});
test('setChords keeps the order and the other direction; setOrder keeps the chords', () => {
  const host = [KEYS[1], KEYS[2]];
  let list: LinkedOverride[] = [ent('g1', { order: [KEYS[2], KEYS[1]], backward: ['F8'] })];
  list = setChords(list, 'g1', 'One', 1, ['F9'], host) as LinkedOverride[];
  assert.deepEqual(list[0], { host: 'g1', name: 'One', order: [KEYS[2], KEYS[1]], forward: ['F9'], backward: ['F8'] });
  list = setOrder(list, 'g1', 'One', [KEYS[1], KEYS[2]], host) as LinkedOverride[];
  assert.deepEqual(list[0].forward, ['F9']);
});
test('Forget deletes the entry and nothing else', () => {
  const list = [ent('g1', { forward: ['F9'] }), ent('g2', { forward: ['F8'] })];
  assert.deepEqual(forget(list, 'g1').map((e) => e.host), ['g2']);
  assert.equal(forget(list, 'g7'), list);
});
