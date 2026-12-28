import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMenu, ENTRIES, GROUPS, COLLAPSE_AT, MAX_TOP_ROWS,
  type MenuActions, type MenuContext, type MenuEntry, type MenuGroup, type MenuModel, type MenuTarget,
} from '../src/logic/menu.js';

const SYSTEM: MenuTarget = { kind: 'system', idx: 7, id: 30000142, regionId: 10000002, markers: 0 };
const CHARS = [
  { id: 1, name: 'Hophib Ranger', online: true },
  { id: 2, name: 'Vela Nyx', online: true },
  { id: 3, name: 'Old Alt', online: false },
];

function ctx(over: Partial<MenuContext> = {}): MenuContext {
  return {
    target: SYSTEM, targetName: 'Hophib', view: 'universe', via: 'pointer', at: { x: 10, y: 10 },
    route: { start: 3, path: [3, 5, 7], why: null, every: false, everyNote: null },
    send: { available: true, busy: false, characters: CHARS, groups: [{ id: 'g1', name: 'Haulers', characterIds: [1, 2] }], shortcutId: 1, shortcutWhy: null, lastFail: new Map() },
    grants: { characters: true, esi: true, windows: true, clipboard: false },
    shortcutsOn: true, ...over,
  };
}
function withSend(s: Partial<MenuContext['send']>, over: Partial<MenuContext> = {}): MenuContext {
  const c = ctx(over); return { ...c, send: { ...c.send, ...s } };
}
function rows(m: MenuModel | null) { assert.ok(m); return m.items.filter(i => i.kind === 'row') as Extract<MenuModel['items'][number], { kind: 'row' }>[]; }
function row(m: MenuModel | null, id: string) { const r = rows(m).find(x => x.id === id); assert.ok(r, id); return r; }
const built = (c: MenuContext) => buildMenu(c, GROUPS, ENTRIES);

test('group and entry order: route group, four v1 entries in table order', () => {
  assert.deepEqual(GROUPS.map(g => g.id), ['route', 'system', 'marks']);
  assert.deepEqual(GROUPS.map(g => g.order), [10, 20, 30]);
  assert.deepEqual(rows(built(ctx())).map(r => r.id), ['route.to', 'route.send.char', 'route.send.group', 'route.send.all', 'route.avoid']);
});

test('labels are exact', () => {
  const m = built(ctx());
  assert.equal(row(m, 'route.to').label, 'Route to Hophib');
  assert.equal(row(m, 'route.send.char').label, 'Route and send to a character');
  assert.equal(row(m, 'route.send.group').label, 'Route and send to a group');
  assert.equal(row(m, 'route.send.all').label, 'Route and send to all online (2)');
  const noWin = built(ctx({ grants: { characters: true, esi: true, windows: false, clipboard: false } }));
  assert.equal(row(noWin, 'route.send.all').label, 'Route and send to all (3)');
});

test('click shortcuts bind as in the action table and are unique', () => {
  const byId = new Map(ENTRIES.map(e => [e.id, e.click]));
  assert.equal(byId.get('route.to'), 'shift');
  assert.equal(byId.get('route.send.char'), 'ctrl');
  assert.equal(byId.get('route.send.all'), 'ctrl+shift');
  const clicks = ENTRIES.filter(e => e.click).map(e => e.click);
  assert.equal(new Set(clicks).size, clicks.length);
});

const E = (id: string, group: string, order: number, over: Partial<MenuEntry> = {}): MenuEntry =>
  ({ id, group, order, targets: ['system'], label: () => id, run: () => {}, ...over });
const G = (id: string, order: number, collapse: MenuGroup['collapse'] = 'never'): MenuGroup => ({ id, order, label: id.toUpperCase(), collapse });
const kinds = (m: MenuModel | null) => { assert.ok(m); return m.items.map(i => i.kind === 'sep' ? '-' : i.id); };

test('entries sort by order inside a group, groups by order', () => {
  const m = buildMenu(ctx(), [G('b', 20), G('a', 10)], [E('b1', 'b', 1), E('a2', 'a', 2), E('a1', 'a', 1)]);
  assert.deepEqual(kinds(m), ['a1', 'a2', '-', 'b1']);
});

test('separator only between two visible groups; a hidden group leaves none', () => {
  const gs = [G('a', 10), G('b', 20), G('c', 30)];
  const es = [E('a1', 'a', 1), E('b1', 'b', 1, { visible: () => false }), E('c1', 'c', 1)];
  assert.deepEqual(kinds(buildMenu(ctx(), gs, es)), ['a1', '-', 'c1']);
  assert.deepEqual(kinds(buildMenu(ctx(), gs, [es[0]])), ['a1']);
  assert.deepEqual(kinds(buildMenu(ctx(), gs, [E('b1', 'b', 1), E('c1', 'c', 1)])), ['b1', '-', 'c1']);
});

test('an entry whose targets exclude the target kind is hidden', () => {
  assert.equal(buildMenu(ctx(), [G('a', 10)], [E('a1', 'a', 1, { targets: ['region'] })]), null);
});

test('no menu for empty, region, link, character targets', () => {
  const targets: MenuTarget[] = [
    { kind: 'empty', view: 'universe', regionId: null }, { kind: 'region', regionId: 1 },
    { kind: 'link', fromIdx: 1, toIdx: 2, regionId: 1 }, { kind: 'character', characterId: 1, idx: null },
  ];
  for (const t of targets) assert.equal(built(ctx({ target: t })), null, t.kind);
});

test('disabled reasons: all nine, exact', () => {
  const reasonOf = (c: MenuContext, id: string) => row(built(c), id).reason;
  const startless = ctx({ route: { start: null, path: null, why: 'no_start', every: false, everyNote: null } });
  assert.equal(reasonOf(startless, 'route.to'), 'Set a start: type From in Route, or follow a character');
  assert.equal(reasonOf(ctx({ route: { start: 7, path: null, why: 'is_start', every: false, everyNote: null } }), 'route.to'), 'Hophib is the start');
  assert.equal(reasonOf(ctx({ route: { start: 3, path: null, why: 'avoided', every: false, everyNote: null } }), 'route.to'), 'No route without your avoided systems or Zarzakh');
  assert.equal(reasonOf(ctx({ route: { start: 3, path: null, why: 'none', every: false, everyNote: null } }), 'route.to'), 'No route between these systems');
  const noChars = withSend({ characters: [], shortcutId: null });
  assert.equal(reasonOf(noChars, 'route.send.char'), 'Add a character in Characters');
  const noApi = withSend({ available: false });
  assert.equal(reasonOf(noApi, 'route.send.char'), 'This map cannot set waypoints. Update the plugin permissions in Plugins.');
  assert.equal(reasonOf(withSend({ busy: true }), 'route.send.char'), 'Sending…');
  assert.equal(reasonOf(withSend({ groups: [] }), 'route.send.group'), 'No groups yet. Make one in Settings, Characters.');
  const nobody = withSend({ characters: CHARS.map(c => ({ ...c, online: false })) });
  assert.equal(reasonOf(nobody, 'route.send.all'), 'No character has an EVE window open');
});

test('enabled rows have no reason; disabled rows stay and carry no run-able children', () => {
  const m = built(ctx());
  for (const r of rows(m)) { assert.equal(r.reason, null); assert.equal(r.disabled, false); }
  const d = row(built(withSend({ busy: true })), 'route.send.char');
  assert.equal(d.disabled, true); assert.equal(d.children, null); assert.equal(d.run, null);
});

test('without the window list, nobody-online does not apply', () => {
  const c = withSend({ characters: CHARS.map(c => ({ ...c, online: false })) }, { grants: { characters: true, esi: true, windows: false, clipboard: false } });
  assert.equal(row(built(c), 'route.send.all').reason, null);
});

test('equal neighbouring reasons show once, under the last row; each row keeps its reason', () => {
  const m = built(withSend({ busy: true }));
  const rs = rows(m);
  // route.to is enabled (no reason); the three send rows share "Sending…"
  assert.deepEqual(rs.map(r => r.reason), [null, 'Sending…', 'Sending…', 'Sending…', null]);
  assert.deepEqual(rs.map(r => r.showReason), [false, false, false, true, false]);
  const diff = built(withSend({ groups: [], available: true }, {}));
  const r2 = rows(diff);
  assert.equal(r2.find(r => r.id === 'route.send.group')!.showReason, true);
});

test('differing reasons each show', () => {
  const m = built(ctx({ route: { start: null, path: null, why: 'no_start', every: false, everyNote: null }, send: { ...ctx().send, groups: [] } }));
  const rs = rows(m);
  assert.equal(rs[0].showReason, true);
  assert.equal(rs[2].showReason, true);
});

test('collapse never keeps rows inline', () => {
  const es = [1, 2, 3, 4, 5, 6].map(i => E('e' + i, 'a', i));
  assert.equal(rows(buildMenu(ctx(), [G('a', 10, 'never')], es)).length, 6);
});

test('collapse auto: 4 stay inline, 5 become one row with children', () => {
  const es = (n: number) => Array.from({ length: n }, (_, i) => E('e' + (i + 1), 'a', i + 1));
  assert.equal(COLLAPSE_AT, 4);
  assert.deepEqual(kinds(buildMenu(ctx(), [G('a', 10, 'auto')], es(4))), ['e1', 'e2', 'e3', 'e4']);
  const m = buildMenu(ctx(), [G('a', 10, 'auto')], es(5));
  assert.deepEqual(kinds(m), ['group:a']);
  const g = row(m, 'group:a');
  assert.equal(g.label, 'A');
  assert.deepEqual(g.children!.map(c => c.id), ['e1', 'e2', 'e3', 'e4', 'e5']);
});

test('collapse always: one row even for one entry', () => {
  const m = buildMenu(ctx(), [G('p', 100, 'always')], [E('p1', 'p', 1)]);
  assert.deepEqual(kinds(m), ['group:p']);
});

test('collapsed children carry the disabled reason; depth stays 1', () => {
  const es = [E('p1', 'p', 1, { disabled: () => 'nope' }), E('p2', 'p', 2, { children: () => [{ id: 'x', label: 'x', run: () => {} }] })];
  const g = row(buildMenu(ctx(), [G('p', 100, 'always')], es), 'group:p');
  assert.equal(g.children!.length, 1);
  assert.equal(g.children![0].disabled, 'nope');
});

test('rows run through the injected actions', () => {
  const calls: string[] = [];
  const a: MenuActions = {
    routeTo: () => { calls.push('routeTo'); },
    sendChar: (_c, id) => { calls.push('char:' + id); },
    sendGroup: (_c, id) => { calls.push('group:' + id); },
    sendAll: () => { calls.push('all'); },
    toggleAvoid: () => { calls.push('avoid'); },
  };
  const m = built(ctx());
  row(m, 'route.to').run!(a);
  row(m, 'route.send.all').run!(a);
  assert.ok(row(m, 'route.send.char').run === null, 'a row with children has no run');
  row(m, 'route.send.char').children![1].run(a);
  row(m, 'route.send.group').children![0].run(a);
  assert.deepEqual(calls, ['routeTo', 'all', 'char:2', 'group:g1']);
});

test('character submenu: order kept, shortcut and re-auth marks, offline flagged', () => {
  const c = withSend({ lastFail: new Map([[2, 'reauth' as const]]) });
  const kids = row(built(c), 'route.send.char').children!;
  assert.deepEqual(kids.map(k => k.label), ['Hophib Ranger', 'Vela Nyx', 'Old Alt']);
  assert.equal(kids[0].detail, 'Ctrl+click');
  assert.equal(kids[1].detail, undefined);
  assert.equal(kids[1].tag, 'needs re-authorisation');
  assert.equal(kids[1].warn, true);
  assert.equal(kids[1].disabled ?? null, null);
  assert.equal(kids[2].portrait!.online, false);
  assert.equal(kids[2].disabled, 'offline. Log in to send', 'an offline character cannot be sent to');
  assert.equal(kids[0].disabled ?? null, null);
});

test('offline child is disabled only when the window list is granted', () => {
  const noWin = withSend({}, { grants: { characters: true, esi: true, windows: false, clipboard: false } });
  assert.ok(row(built(noWin), 'route.send.char').children!.every(k => (k.disabled ?? null) === null), 'without the windows grant nothing is disabled');
});

test('group child: "2 of 3 online" detail; nobody online disables it; all online keeps the count', () => {
  const c = withSend({ groups: [
    { id: 'a', name: 'Mixed', characterIds: [1, 2, 3] }, { id: 'b', name: 'None', characterIds: [3] }, { id: 'c', name: 'All', characterIds: [1, 2] },
  ] });
  const kids = row(built(c), 'route.send.group').children!;
  assert.equal(kids[0].detail, '2 of 3 online'); assert.equal(kids[0].disabled ?? null, null);
  assert.equal(kids[1].disabled, 'nobody in it is online');
  assert.equal(kids[2].detail, '2 characters'); assert.equal(kids[2].disabled ?? null, null);
  const noWin = withSend({ groups: [{ id: 'a', name: 'Mixed', characterIds: [1, 2, 3] }] }, { grants: { characters: true, esi: true, windows: false, clipboard: false } });
  const k2 = row(built(noWin), 'route.send.group').children![0];
  assert.equal(k2.detail, '3 characters'); assert.equal(k2.disabled ?? null, null);
});

test('group submenu: member count, and "20 of 23 at a time" above 20', () => {
  const ids = Array.from({ length: 23 }, (_, i) => i + 100);
  const c = withSend({ groups: [{ id: 'a', name: 'Big', characterIds: ids }, { id: 'b', name: 'Few', characterIds: [1, 2] }] });
  const kids = row(built(c), 'route.send.group').children!;
  assert.equal(kids[0].detail, '20 of 23 at a time');
  assert.equal(kids[1].detail, '2 characters');
});

test('group child above 20 online keeps both facts; an offline row that also needs re-authorisation carries no warning', () => {
  const chars = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, online: i < 22 }));
  const c = withSend({ characters: chars, groups: [{ id: 'a', name: 'Big', characterIds: chars.map(x => x.id) }] });
  assert.equal(row(built(c), 'route.send.group').children![0].detail, '22 of 25 online, 20 at a time');
  const k = row(built(withSend({ lastFail: new Map([[3, 'reauth' as const]]) })), 'route.send.char').children![2];
  assert.equal(k.disabled, 'offline. Log in to send'); assert.ok(!k.warn, 'the offline reason is not drawn as a warning');
});

test('top-level limit: at most 12 rows over every target kind, real and synthetic worst case', () => {
  assert.equal(MAX_TOP_ROWS, 12);
  const targets: MenuTarget[] = [
    SYSTEM, { kind: 'empty', view: 'universe', regionId: null }, { kind: 'region', regionId: 1 },
    { kind: 'link', fromIdx: 1, toIdx: 2, regionId: 1 }, { kind: 'character', characterId: 1, idx: null },
  ];
  for (const t of targets) {
    const m = built(ctx({ target: t }));
    assert.ok(!m || rows(m).length <= MAX_TOP_ROWS, t.kind);
  }
  // worst case: every group is one row at most 4 inline entries; 3 groups of 4 = 12
  const gs = [G('a', 1, 'auto'), G('b', 2, 'auto'), G('c', 3, 'auto')];
  const es = gs.flatMap(g => [1, 2, 3, 4].map(i => E(`${g.id}${i}`, g.id, i)));
  assert.equal(rows(buildMenu(ctx(), gs, es)).length, 12);
});

test('a group with no known members is not offered (and with only such groups the row says there are none)', () => {
  const groups = [{ id: 'g0', name: 'Ghosts', characterIds: [] }, { id: 'g1', name: 'Haulers', characterIds: [1, 2] }, { id: 'g2', name: 'Solo', characterIds: [2] }];
  const r = row(built(withSend({ groups })), 'route.send.group');
  assert.deepEqual(r.children!.map(k => [k.id, k.detail]), [['group:g1', '2 characters'], ['group:g2', '1 character']]);
  assert.equal(row(built(withSend({ groups: [groups[0]] })), 'route.send.group').reason, 'No groups yet. Make one in Settings, Characters.');
});

test('the last Route row avoids the system, or stops avoiding it; it needs no start and no character', () => {
  const m = built(ctx());
  assert.equal(row(m, 'route.avoid').label, 'Avoid Hophib');
  const c = ctx({ route: { start: null, path: null, why: 'no_start', every: false, everyNote: null, avoided: true } });
  assert.equal(row(built(c), 'route.avoid').label, 'Stop avoiding Hophib');
  const calls: MenuContext[] = [];
  const r = row(built(c), 'route.avoid');
  assert.equal(r.reason, null);
  r.run!({ toggleAvoid: (x: MenuContext) => calls.push(x) } as unknown as MenuActions);
  assert.deepEqual(calls, [c]);
});
