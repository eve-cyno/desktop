// The route menu view (pages/menu-view.ts) against the minimal fake DOM (no jsdom in the tree): the board's markup, the roles, the keys of logic/menunav.ts, the closing rules
// and the placement. The pixels and the real page are the MPL steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displaySecurity, findByName } from '../src/data/universe.js';
import { ENTRIES, GROUPS } from '../src/logic/menu.js';
import type { MenuActions, MenuContext, MenuEntry, MenuGroup } from '../src/logic/menu.js';
import { DRILL_BELOW, mountMenu, placeMenu, placeSub } from '../src/pages/menu-view.js';
import type { MenuHooks, MenuSource } from '../src/pages/menu-view.js';
import { bundled } from './bundled.js';
import { El, makeDoc, Rect } from './fakedom.js';
import type { Doc } from './fakedom.js';

const u = bundled(), HOPHIB = findByName(u, 'Hophib'), JITA = findByName(u, 'Jita');
const CHARS = [
  { id: 1, name: 'Hophib Ranger', online: true, portrait: null },
  { id: 2, name: 'Vela Nyx', online: true },
  { id: 3, name: 'Tamsin Rho', online: true },
  { id: 4, name: 'Orsa Kell', online: false },
];
function ctxFor(idx: number, over: Partial<MenuContext> = {}, send: Partial<MenuContext['send']> = {}): MenuContext {
  return {
    target: { kind: 'system', idx, id: u.ids[idx], regionId: u.region[idx], markers: 0 }, targetName: u.names[idx], view: 'universe', via: 'pointer', at: { x: 0, y: 0 },
    route: { start: JITA, path: [JITA, idx], why: null, every: false, everyNote: null },
    send: { available: true, busy: false, characters: CHARS, groups: [{ id: 'g1', name: 'Miners', characterIds: [1, 2, 3] }], shortcutId: 1, shortcutWhy: null, lastFail: new Map([[3, 'reauth' as const]]), ...send },
    grants: { characters: true, esi: true, windows: true, clipboard: false }, shortcutsOn: true, ...over,
  };
}

interface Rig { timers: { fn: () => void; ms: number; live: boolean }[]; d: Doc; stage: El; canvas: El; calls: string[]; menu: ReturnType<typeof mountMenu>; closed: number[]; over: { ctx: Partial<MenuContext>; send: Partial<MenuContext['send']> }; universe: { u: typeof u | null }; refreshed: number[] }
function mk(opts: { w?: number; h?: number; source?: boolean; tables?: { groups: MenuGroup[]; entries: MenuEntry[] } } = {}): Rig {
  const d = makeDoc(), stage = new El('div', d), canvas = new El('canvas', d);
  stage.clientWidth = opts.w ?? 800; stage.clientHeight = opts.h ?? 600; stage.append(canvas);
  d.measure = el => (el.getAttribute('role') === 'menu' ? { w: 240, h: 200 } : { w: 0, h: 0 });
  const timers: Rig['timers'] = [], calls: string[] = [], closed: number[] = [], refreshed: number[] = [], over = { ctx: {} as Partial<MenuContext>, send: {} as Partial<MenuContext['send']> }, universe: { u: typeof u | null } = { u };
  const actions: MenuActions = {
    routeTo: () => calls.push('routeTo'), sendChar: (_c, id) => calls.push(`char:${id}`), sendGroup: (_c, id) => calls.push(`group:${id}`), sendAll: () => calls.push('all'), toggleAvoid: () => calls.push('avoid'),
  };
  const source: MenuSource & MenuActions = {
    ...actions,
    context: (idx: number, via: 'pointer' | 'keyboard', at: { x: number; y: number }) => (idx < 0 ? null : { ...ctxFor(idx, over.ctx, over.send), via, at }),
    refresh: async () => { refreshed.push(1); },
  };
  const hooks: MenuHooks = { source: () => (opts.source === false ? null : source), universe: () => universe.u, fallbackFocus: () => canvas as unknown as HTMLElement, onClose: () => closed.push(1), tables: opts.tables, setTimer: (fn, ms) => { const h = { fn, ms, live: true }; timers.push(h); return () => { h.live = false; }; } };
  const menu = mountMenu(stage as unknown as HTMLElement, hooks);
  return { timers, d, stage, canvas, calls, menu, closed, over, universe, refreshed };
}
const roots = (t: Rig): El[] => t.stage.kids.filter(k => k.getAttribute('role') === 'menu');
const root = (t: Rig): El => { const r = roots(t)[0]; assert.ok(r, 'the menu is open'); return r; };
const byClass = (e: El, c: string): El[] => e.all().filter(k => k.hasClass(c));
const rowsOf = (e: El): El[] => e.all().filter(k => k.getAttribute('role') === 'menuitem');
const label = (b: El): string => b.kids[0].textContent;
const key = (t: Rig, k: string, extra: Record<string, unknown> = {}) => {
  const target = t.d.activeElement ?? root(t);
  return target.dispatch('keydown', { key: k, ...extra });
};
const POINT = { x: 100, y: 80 };
/** Identity of two nodes; a failing assert.equal would print a cyclic fake node. */
const same = (a: El | null, b: El | null, msg?: string): void => assert.ok(a === b, msg ?? 'the same element');

test('MV-rows: the board markup, one menuitem per row in groups, a separator between groups, the roles of spec 10', () => {
  const t = mk();
  assert.equal(t.menu.open(HOPHIB, 'pointer', POINT), true);
  const r = root(t);
  assert.equal(r.className, 'map-menu map-cm'); assert.equal(r.getAttribute('role'), 'menu');
  const sec = displaySecurity(u.security[HOPHIB]).toFixed(1), region = u.regions.get(u.region[HOPHIB])!.name;
  assert.equal(r.getAttribute('aria-label'), `Actions for Hophib, ${sec}, ${region}`);
  const [head, body] = r.kids;
  assert.equal(head.className, 'map-cm-h'); assert.equal(head.getAttribute('aria-hidden'), 'true'); assert.equal(body.className, 'map-cm-body');
  const groups = body.kids.filter(k => k.getAttribute('role') === 'group');
  assert.deepEqual(groups.map(g => g.getAttribute('aria-label')), ['Route']);
  const rows = rowsOf(body);
  assert.deepEqual(rows.map(label), ['Route to Hophib', 'Route and send to a character', 'Route and send to a group', 'Route and send to all online (3)', 'Avoid Hophib']);
  assert.ok(rows.every(b => b.tag === 'button' && b.getAttribute('role') === 'menuitem'));
  const [to, ch, gr, all] = rows;
  assert.equal(to.getAttribute('aria-haspopup'), null);
  for (const b of [ch, gr]) { assert.equal(b.getAttribute('aria-haspopup'), 'menu'); assert.equal(b.getAttribute('aria-expanded'), 'false'); }
  // the right-hand side: the shortcut keys on the two rows with one, the next icon on the submenu rows
  assert.deepEqual(byClass(to, 'map-key').map(k => [k.tag, k.textContent]), [['kbd', 'Shift+click']]);
  assert.deepEqual(byClass(all, 'map-key').map(k => k.textContent), ['Ctrl+Shift+click']);
  for (const b of [ch, gr]) {
    const more = byClass(b, 'map-cm-more');
    assert.equal(more.length, 1); assert.equal(more[0].getAttribute('class'), 'map-ico map-cm-more'); assert.equal(more[0].kids[0].getAttribute('href'), '#map-i-next'); assert.equal(byClass(b, 'map-key').length, 0);
  }
});

test('MV-separators: a separator (role=separator, .map-cm-sep) sits between two groups and each group has its own label', () => {
  const t = mk({ tables: { groups: [...GROUPS], entries: [...ENTRIES, { id: 'system.open', group: 'system', order: 10, targets: ['system'], label: () => 'Open in EVE', run: () => { /* test entry */ } }] } });
  t.menu.open(HOPHIB, 'pointer', POINT);
  const body = root(t).kids[1];
  assert.deepEqual(body.kids.map(k => k.getAttribute('role')), ['group', 'separator', 'group']);
  assert.equal(body.kids[1].className, 'map-cm-sep');
  assert.deepEqual([body.kids[0], body.kids[2]].map(g => g.getAttribute('aria-label')), ['Route', 'System']);
  assert.equal(label(rowsOf(body.kids[2])[0]), 'Open in EVE');
});

test('MV-header: name, security chip, region and the sub-line; the root is described by the sub-line', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  const r = root(t), head = r.kids[0];
  assert.deepEqual(head.kids.map(k => k.className.split(' ')[0]), ['map-cm-name', 'map-sec', 'map-cm-reg', 'map-cm-sub']);
  assert.equal(head.kids[0].textContent, 'Hophib');
  assert.equal(head.kids[1].textContent, displaySecurity(u.security[HOPHIB]).toFixed(1)); assert.match(head.kids[1].getAttribute('data-s')!, /^\d\d$/);
  assert.equal(head.kids[2].textContent, u.regions.get(u.region[HOPHIB])!.name);
  assert.match(head.kids[3].textContent, /^From Jita · 1 jump · destination only$/);
  assert.equal(r.getAttribute('aria-describedby'), head.kids[3].id); assert.ok(head.kids[3].id);
});

test('MV-header-none: no route and nothing avoided gives no sub-line element and no describedby', () => {
  const t = mk(); t.over.ctx = { route: { start: JITA, path: null, why: 'none', every: false, everyNote: null } }; t.menu.open(HOPHIB, 'pointer', POINT);
  const r = root(t);
  assert.equal(byClass(r, 'map-cm-sub').length, 0); assert.equal(r.getAttribute('aria-describedby'), null);
});

test('MV-disabled: a disabled row says why, is focusable, has aria-disabled and never runs; equal reasons show once, under the last, and all rows describe by it', () => {
  const t = mk(); t.over.send = { characters: [] };
  t.menu.open(HOPHIB, 'pointer', POINT);
  const rows = rowsOf(root(t)), [to, ch, gr, all] = rows;
  assert.equal(to.getAttribute('aria-disabled'), null);
  for (const b of [ch, gr, all]) assert.equal(b.getAttribute('aria-disabled'), 'true');
  const whys = byClass(root(t), 'map-cm-why');
  assert.deepEqual(whys.map(w => w.textContent), ['Add a character in Characters'], 'shown once');
  same(whys[0].parent, all, 'under the last of the equal rows');
  for (const b of [ch, gr, all]) assert.ok((b.getAttribute('aria-describedby') ?? '').split(' ').includes(whys[0].id), 'the reason is in the accessible description');
  // focusable, never run
  all.fire('click'); gr.fire('click'); ch.fire('click');
  assert.deepEqual(t.calls, []); assert.equal(t.menu.isOpen(), true);
  same(t.d.activeElement, ch, 'a click on a disabled row focuses it');
  assert.equal(ch.getAttribute('aria-expanded'), 'false', 'a disabled submenu row does not open');
  assert.equal(roots(t).length, 1);
});

test('MV-disabled-enter: Enter and Space on a disabled row run nothing and keep the menu open', () => {
  const t = mk(); t.over.ctx = { route: { start: null, path: null, why: 'no_start', every: false, everyNote: null } };
  t.menu.open(HOPHIB, 'pointer', POINT);
  const to = rowsOf(root(t))[0];
  assert.equal(to.getAttribute('aria-disabled'), 'true'); same(t.d.activeElement, to);
  key(t, 'Enter'); key(t, ' ');
  assert.deepEqual(t.calls, []); assert.equal(t.menu.isOpen(), true);
  assert.equal(byClass(to, 'map-cm-why')[0].textContent, 'Set a start: type From in Route, or follow a character');
});

test('MV-run: a click on a row runs it from the click and closes the menu; the focus goes back to the opener', () => {
  const t = mk(); const opener = new El('input', t.d); t.d.activeElement = opener;
  t.menu.open(HOPHIB, 'pointer', POINT);
  same(t.d.activeElement, rowsOf(root(t))[0], 'the first row has the focus');
  rowsOf(root(t))[0].fire('click');
  assert.deepEqual(t.calls, ['routeTo']); assert.equal(t.menu.isOpen(), false); assert.equal(roots(t).length, 0);
  same(t.d.activeElement, opener); assert.equal(t.closed.length, 1);
});

test('MV-focus-fallback: no opener with focus gives the canvas the focus back', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT); key(t, 'Escape');
  same(t.d.activeElement, t.canvas);
});

test('MV-submenu: ArrowRight opens the character list beside the row; Enter on a character sends and closes; aria on the rows and the portrait', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  key(t, 'ArrowDown'); key(t, 'ArrowRight');
  const [r, sub] = roots(t);
  assert.ok(sub, 'a second menu'); assert.equal(sub.className, 'map-menu map-cm'); assert.equal(sub.getAttribute('aria-label'), 'Route and send to a character');
  assert.equal(rowsOf(r)[1].getAttribute('aria-expanded'), 'true');
  const kids = rowsOf(sub);
  assert.deepEqual(kids.map(k => k.kids.find(c => c.tag === 'span' && !c.hasClass('map-pt'))!.textContent), CHARS.map(c => c.name));
  assert.equal(sub.kids[0].className, 'map-cm-body'); assert.equal(sub.kids[0].kids[0].getAttribute('role'), 'group'); assert.equal(sub.kids[0].kids[0].getAttribute('aria-label'), 'Characters');
  assert.ok(kids.every(k => k.hasClass('map-cm-ch')));
  const pt = byClass(kids[0], 'map-pt')[0];
  assert.equal(pt.getAttribute('aria-hidden'), 'true'); assert.equal(pt.getAttribute('data-follow'), '1'); assert.equal(pt.kids[0].className, 'im'); assert.equal(pt.kids[0].kids[0].className, 'ini');
  assert.equal(pt.kids[0].kids[0].textContent, 'HR');
  assert.equal(byClass(kids[1], 'map-pt')[0].getAttribute('data-follow'), '0');
  assert.equal(byClass(kids[3], 'map-pt')[0].getAttribute('data-state'), 'off');
  // the followed character carries the Ctrl+click key; the others do not
  assert.deepEqual(byClass(kids[0], 'map-key').map(k => k.textContent), ['Ctrl+click']);
  assert.equal(byClass(kids[1], 'map-key').length, 0);
  // the reasons under the rows
  assert.deepEqual(byClass(kids[2], 'map-cm-why').map(w => [w.textContent, w.getAttribute('data-warn')]), [['needs re-authorisation', '1']]);
  assert.deepEqual(byClass(kids[3], 'map-cm-why').map(w => [w.textContent, w.getAttribute('data-warn')]), [['offline. Log in to send', null]]);
  assert.equal(kids[3].getAttribute('aria-disabled'), 'true'); assert.equal(kids[0].getAttribute('aria-disabled'), null);
  same(t.d.activeElement, kids[0], 'the focus is on the first character');
  key(t, 'ArrowDown'); key(t, 'Enter');
  assert.deepEqual(t.calls, ['char:2']); assert.equal(t.menu.isOpen(), false);
});

test('MV-offline-child: an offline character is aria-disabled with its reason and Enter makes no call', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  key(t, 'ArrowDown'); key(t, 'ArrowRight');
  const kid = rowsOf(roots(t)[1])[3];
  assert.equal(kid.getAttribute('aria-disabled'), 'true');
  assert.deepEqual(byClass(kid, 'map-cm-why').map(w => w.textContent), ['offline. Log in to send']);
  assert.equal(byClass(kid, 'map-pt')[0].getAttribute('data-state'), 'off');
  key(t, 'ArrowDown'); key(t, 'ArrowDown'); key(t, 'ArrowDown'); same(t.d.activeElement, kid, 'a disabled row stays focusable');
  key(t, 'Enter');
  assert.deepEqual(t.calls, [], 'Enter on the disabled row makes no call'); assert.equal(t.menu.isOpen(), true);
});

test('MV-submenu-back: ArrowLeft and Escape in a submenu go back to its row and keep the menu open', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  key(t, 'ArrowDown'); key(t, 'ArrowRight'); assert.equal(roots(t).length, 2);
  key(t, 'ArrowLeft'); assert.equal(roots(t).length, 1); same(t.d.activeElement, rowsOf(root(t))[1]); assert.equal(rowsOf(root(t))[1].getAttribute('aria-expanded'), 'false');
  key(t, 'ArrowRight'); const esc = key(t, 'Escape');
  assert.equal(roots(t).length, 1); assert.equal(t.menu.isOpen(), true); assert.ok(esc.propagationStopped, 'a handled Escape does not reach the page');
});

test('MV-group-submenu: groups list their size as small detail and run sendGroup', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  key(t, 'ArrowDown'); key(t, 'ArrowDown'); key(t, 'ArrowRight');
  const sub = roots(t)[1], kid = rowsOf(sub)[0];
  assert.equal(sub.getAttribute('aria-label'), 'Route and send to a group'); assert.equal(sub.kids[0].kids[0].getAttribute('aria-label'), 'Groups');
  assert.equal(label(kid), 'Miners'); assert.deepEqual(byClass(kid, 'small').length + kid.all().filter(k => k.tag === 'small').length >= 1, true);
  assert.deepEqual(kid.all().filter(k => k.tag === 'small').map(k => k.textContent), ['3 characters']);
  key(t, 'Enter'); assert.deepEqual(t.calls, ['group:g1']);
});

test('MV-drill: a stage narrower than two menus shows the submenu in place, with a Back row on top', () => {
  assert.ok(DRILL_BELOW > 480 && DRILL_BELOW < 600);
  const t = mk({ w: 400, h: 300 }); t.menu.open(HOPHIB, 'pointer', POINT);
  key(t, 'ArrowDown'); key(t, 'ArrowRight');
  assert.equal(roots(t).length, 1, 'one menu only');
  const rows = rowsOf(root(t));
  assert.equal(rows[0].hasClass('map-cm-back'), true); assert.equal(rows[0].kids[0].getAttribute('class'), 'map-ico'); assert.equal(rows[0].kids[0].kids[0].getAttribute('href'), '#map-i-back');
  assert.equal(rows[0].kids[1].textContent, 'Route and send to a character');
  assert.equal(rows.length, 1 + CHARS.length); assert.equal(root(t).kids[0].className, 'map-cm-h', 'the header stays');
  same(t.d.activeElement, rows[1]);
  key(t, 'ArrowUp'); same(t.d.activeElement, rows[0]); key(t, 'Enter');
  assert.equal(rowsOf(root(t)).length, 5, 'Back returns to the top rows'); assert.deepEqual(t.calls, []);
});

test('MV-escape: Escape closes, stops propagation, and the page-level Escape (unpin) does not run', () => {
  const t = mk(); let unpinned = 0; t.d.addEventListener('keydown', (e: any) => { if (e.key === 'Escape') unpinned++; });
  t.menu.open(HOPHIB, 'pointer', POINT);
  const e = key(t, 'Escape');
  assert.equal(t.menu.isOpen(), false); assert.ok(e.propagationStopped && e.defaultPrevented); assert.equal(unpinned, 0, 'the document handler never saw it');
  // a key the menu does not handle goes on to the page
  t.menu.open(HOPHIB, 'pointer', POINT);
  const f = key(t, 'F5'); assert.equal(f.propagationStopped, false); assert.equal(t.menu.isOpen(), true);
});

test('MV-outside: a press outside closes the menu and is swallowed; a press inside is not', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  const inside = t.d.fire('pointerdown', { target: rowsOf(root(t))[0] });
  assert.equal(inside.propagationStopped, false); assert.equal(t.menu.isOpen(), true);
  const outside = t.d.fire('pointerdown', { target: t.canvas });
  assert.ok(outside.propagationStopped && outside.defaultPrevented, 'swallowed: the canvas never picks or unpins');
  assert.equal(t.menu.isOpen(), false); assert.equal(roots(t).length, 0);
  const after = t.d.fire('pointerdown', { target: t.canvas }); assert.equal(after.propagationStopped, false, 'closed menu swallows nothing');
});

test('MV-outside-click: the click that follows an outside press is eaten once; a later click is not', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  t.d.fire('pointerdown', { target: t.canvas, button: 0 });
  const eaten = t.d.defaultView.fire('click', { target: t.canvas, button: 0 });
  assert.ok(eaten.propagationStopped && eaten.defaultPrevented, 'the click after the press reaches nothing');
  const later = t.d.defaultView.fire('click', { target: t.canvas, button: 0 });
  assert.equal(later.propagationStopped, false, 'only the one click');
  t.menu.open(HOPHIB, 'pointer', POINT); t.d.fire('pointerdown', { target: t.canvas, button: 2 });
  assert.equal(t.d.defaultView.fire('click', {}).propagationStopped, false, 'a secondary press eats nothing');
});

test('MV-outside-click-expiry: after one second without a click the eater is gone and a later click is not stopped', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  t.d.fire('pointerdown', { target: t.canvas, button: 0 });
  assert.equal(t.timers.length, 1); assert.equal(t.timers[0].ms, 1_000);
  t.timers[0].fn();
  const later = t.d.defaultView.fire('click', { target: t.canvas, button: 0 });
  assert.equal(later.propagationStopped, false); assert.equal(later.defaultPrevented, false);
});

test('MV-onclose-paths: onClose fires once for Escape, run, outside press, blur and dispose (sync() and wheel need mountViews: not covered here)', () => {
  const t = mk(); const opened = (): void => { t.menu.open(HOPHIB, 'pointer', POINT); };
  opened(); key(t, 'Escape'); assert.equal(t.closed.length, 1, 'Escape');
  opened(); rowsOf(root(t))[0].fire('click'); assert.equal(t.closed.length, 2, 'run');
  opened(); t.d.fire('pointerdown', { target: t.canvas, button: 0 }); assert.equal(t.closed.length, 3, 'outside press');
  opened(); t.d.defaultView.fire('blur'); assert.equal(t.closed.length, 4, 'blur');
  opened(); t.menu.dispose(); assert.equal(t.closed.length, 5, 'dispose');
});

test('MV-follow-ring-off: the followed character keeps its ring when shortcuts are off', () => {
  const t = mk(); t.over.ctx = { shortcutsOn: false }; t.menu.open(HOPHIB, 'pointer', POINT);
  key(t, 'ArrowDown'); key(t, 'ArrowRight');
  const kids = rowsOf(roots(t)[1]);
  assert.equal(byClass(kids[0], 'map-pt')[0].getAttribute('data-follow'), '1'); assert.equal(byClass(kids[1], 'map-pt')[0].getAttribute('data-follow'), '0');
  assert.equal(byClass(kids[0], 'map-key').length, 0, 'no key hint with shortcuts off');
});

test('MV-outside-sub: a press inside the open submenu is inside', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT); key(t, 'ArrowDown'); key(t, 'ArrowRight');
  const e = t.d.fire('pointerdown', { target: rowsOf(roots(t)[1])[0] }); assert.equal(e.propagationStopped, false); assert.equal(t.menu.isOpen(), true);
});

test('MV-blur: the window losing focus closes the menu; so does a new universe', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT); t.d.defaultView.fire('blur'); assert.equal(t.menu.isOpen(), false);
  t.menu.open(HOPHIB, 'pointer', POINT); t.menu.sync(); assert.equal(t.menu.isOpen(), true, 'the same universe keeps it');
  t.universe.u = { ...u }; t.menu.sync(); assert.equal(t.menu.isOpen(), false, 'a new universe closes it (spec 4.3)'); assert.equal(roots(t).length, 0);
  t.menu.sync();   // nothing open: nothing happens
});

test('MV-close-api: close() is safe when closed and calls onClose once per open', () => {
  const t = mk(); t.menu.close(); assert.equal(t.closed.length, 0);
  t.menu.open(HOPHIB, 'pointer', POINT); t.menu.close(); t.menu.close(); assert.equal(t.closed.length, 1);
  t.menu.open(HOPHIB, 'pointer', POINT); t.menu.open(JITA, 'pointer', POINT);   // a second open replaces the first
  assert.equal(roots(t).length, 1); assert.equal(root(t).getAttribute('aria-label')!.startsWith('Actions for Jita,'), true);
});

test('MV-no-menu: no context, no source or no universe gives no menu', () => {
  const t = mk(); assert.equal(t.menu.open(-1, 'pointer', POINT), false); assert.equal(roots(t).length, 0);
  const n = mk({ source: false }); assert.equal(n.menu.open(HOPHIB, 'pointer', POINT), false);
  const m = mk(); m.universe.u = null; assert.equal(m.menu.open(HOPHIB, 'pointer', POINT), false); assert.equal(m.menu.isOpen(), false);
});

test('MV-place: at the pointer, flipped to stay inside the stage with an 8 px margin (400 x 300)', () => {
  assert.deepEqual(placeMenu({ w: 240, h: 200 }, { w: 400, h: 300 }, { x: 20, y: 30 }), { left: 20, top: 30 });
  assert.deepEqual(placeMenu({ w: 240, h: 200 }, { w: 400, h: 300 }, { x: 300, y: 30 }), { left: 60, top: 30 }, 'flipped to the left of the pointer');
  assert.deepEqual(placeMenu({ w: 240, h: 200 }, { w: 400, h: 300 }, { x: 20, y: 250 }), { left: 20, top: 50 }, 'flipped above the pointer');
  assert.deepEqual(placeMenu({ w: 240, h: 200 }, { w: 400, h: 300 }, { x: 200, y: 20 }), { left: 8, top: 20 }, 'does not fit on either side: kept at the margin');
  assert.deepEqual(placeMenu({ w: 240, h: 200 }, { w: 400, h: 300 }, { x: 0, y: 0 }), { left: 8, top: 8 }, 'never nearer than 8 px');
  assert.deepEqual(placeMenu({ w: 240, h: 290 }, { w: 400, h: 300 }, { x: 390, y: 290 }), { left: 150, top: 8 }, 'taller than the room: kept at the top margin');
});

test('MV-place-open: the menu opens at the pointer, flipped by its measured size', () => {
  const t = mk({ w: 400, h: 300 }); t.menu.open(HOPHIB, 'pointer', { x: 350, y: 250 });
  assert.deepEqual([root(t).style.left, root(t).style.top], ['110px', '50px']);
  t.menu.close(); t.menu.open(HOPHIB, 'pointer', { x: 30, y: 40 });
  assert.deepEqual([root(t).style.left, root(t).style.top], ['30px', '40px']);
});

test('MV-place-sub: the submenu goes right of the menu, else left, level with its row, inside the margin', () => {
  const stage = { w: 800, h: 600 }, root = { left: 100, right: 340 }, row = { top: 120 }, size = { w: 240, h: 150 };
  assert.deepEqual(placeSub(size, stage, root, row), { left: 340, top: 120 });
  assert.deepEqual(placeSub(size, stage, { left: 540, right: 780 }, row), { left: 300, top: 120 }, 'no room on the right: left');
  assert.deepEqual(placeSub(size, stage, root, { top: 560 }), { left: 340, top: 442 }, 'pulled up to stay above the bottom margin');
  assert.deepEqual(placeSub(size, { w: 800, h: 100 }, root, row), { left: 340, top: 8 });
});

test('MV-names: a hostile name is text only (innerHTML would throw), in the label and in the title', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const t = mk(); t.over.send = { characters: [{ id: 9, name: evil, online: true }], groups: [{ id: 'g<', name: evil, characterIds: [9] }], shortcutId: 9 };
  t.menu.open(HOPHIB, 'pointer', POINT);
  key(t, 'ArrowDown'); key(t, 'ArrowRight');
  const kid = rowsOf(roots(t)[1])[0];
  assert.ok(kid.all().some(k => k.textContent === evil && k.getAttribute('title') === evil));
  assert.equal(byClass(kid, 'ini')[0].textContent, '<S');   // the initials are a letter of the name, as text
  t.menu.close(); t.over.ctx = { targetName: evil }; t.menu.open(HOPHIB, 'pointer', POINT);
  assert.equal(root(t).kids[0].kids[0].textContent, evil, 'the header name is text too'); assert.equal(root(t).kids[0].kids[0].getAttribute('title'), evil);
});

test('MV-shortcuts-off: no key hint, no "Shortcut:" description; the labels stay', () => {
  const t = mk(); t.over.ctx = { shortcutsOn: false }; t.over.send = { shortcutId: 1 };
  t.menu.open(HOPHIB, 'pointer', POINT);
  assert.equal(byClass(root(t), 'map-key').length, 0);
  assert.ok(!root(t).all().some(k => k.textContent.startsWith('Shortcut:')));
  key(t, 'ArrowDown'); key(t, 'ArrowRight');
  assert.equal(byClass(roots(t)[1], 'map-key').length, 0);
  assert.equal(rowsOf(root(t)).length, 5);
});

test('MV-shortcuts-on: the shortcut is in the description of its row ("Shortcut: ...")', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  const [to, , , all] = rowsOf(root(t));
  for (const [row, text] of [[to, 'Shortcut: Shift+click'], [all, 'Shortcut: Ctrl+Shift+click']] as const) {
    const ids = (row.getAttribute('aria-describedby') ?? '').split(' ');
    const d = row.all().find(k => ids.includes(k.id));
    assert.ok(d && d.textContent === text && d.hidden, text);
  }
});

test('MV-refresh: opening asks the controller to read the lists again, and the rows follow when the answer changes them', async () => {
  const t = mk(); t.over.send = { characters: [] };
  t.menu.open(HOPHIB, 'pointer', POINT);
  assert.equal(t.refreshed.length, 1);
  assert.equal(rowsOf(root(t))[1].getAttribute('aria-disabled'), 'true');
  t.over.send = {};   // the feed has read the characters meanwhile
  await Promise.resolve(); await Promise.resolve();
  assert.equal(rowsOf(root(t))[1].getAttribute('aria-disabled'), null, 'the row is enabled now');
  assert.equal(t.menu.isOpen(), true);
});

test('MV-refresh-closed: an answer that arrives after the menu closed draws nothing', async () => {
  const t = mk(); t.over.send = { characters: [] }; t.menu.open(HOPHIB, 'pointer', POINT); t.menu.close(); t.over.send = {};
  await Promise.resolve(); await Promise.resolve();
  assert.equal(roots(t).length, 0);
});

test('MV-hooks: the page-made data-t hooks (the board has none) are exactly these', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT); key(t, 'ArrowDown'); key(t, 'ArrowRight');
  const hooks = new Set<string>();
  for (const r of roots(t)) for (const e of [r, ...r.all()]) { const h = e.getAttribute('data-t'); if (h) hooks.add(h); }
  assert.deepEqual([...hooks].sort(), ['menu', 'menu-child', 'menu-head', 'menu-row', 'menu-subline', 'menu-submenu']);
  const narrow = mk({ w: 400, h: 300 }); narrow.menu.open(HOPHIB, 'pointer', POINT); key(narrow, 'ArrowDown'); key(narrow, 'ArrowRight');
  assert.ok(root(narrow).all().some(e => e.getAttribute('data-t') === 'menu-back'));
});

test('MV-letters-and-tab: Tab moves like ArrowDown and does not leave the menu; a letter jumps to the next row starting with it', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  const e = key(t, 'Tab'); assert.ok(e.defaultPrevented); same(t.d.activeElement, rowsOf(root(t))[1]);
  key(t, 'Tab', { shiftKey: true }); same(t.d.activeElement, rowsOf(root(t))[0]);
  key(t, 'R'); same(t.d.activeElement, rowsOf(root(t))[1], 'a letter goes to the next row that starts with it, any case');
  key(t, 'r'); same(t.d.activeElement, rowsOf(root(t))[2]);
  key(t, 'z'); same(t.d.activeElement, rowsOf(root(t))[2], 'no match: stays');
});

test('MV-hover: the pointer over a submenu row opens it; over a plain row closes it', () => {
  const t = mk(); t.menu.open(HOPHIB, 'pointer', POINT);
  const rows = rowsOf(root(t));
  rows[1].fire('pointerenter'); assert.equal(roots(t).length, 2); assert.equal(rows[1].getAttribute('aria-expanded'), 'true');
  rows[0].fire('pointerenter'); assert.equal(roots(t).length, 1); assert.equal(rows[1].getAttribute('aria-expanded'), 'false');
});

/** A menu whose height follows its content: 30 px a row, 100 px a reason line (the fake DOM has no layout). */
function growing(t: Rig, why = 100): void {
  t.d.measure = el => (el.getAttribute('role') === 'menu' ? { w: 240, h: 30 * rowsOf(el).length + why * byClass(el, 'map-cm-why').length } : { w: 0, h: 0 });
}
const bottom = (t: Rig): number => parseFloat(root(t).style.top) + t.d.measure(root(t)).h;

test('MP-M4: a redraw after the lists arrive places the grown menu again, inside the stage margin', async () => {
  const t = mk({ w: 800, h: 300 }); growing(t);
  t.menu.open(HOPHIB, 'pointer', { x: 100, y: 170 });
  assert.ok(bottom(t) <= 300 - 8, 'the first placement fits');
  t.over.send = { characters: [] };   // the feed answers: the disabled reason is drawn under the send rows
  await Promise.resolve(); await Promise.resolve();
  assert.ok(byClass(root(t), 'map-cm-why').length > 0, 'the rows were drawn again with a reason');
  assert.ok(bottom(t) <= 300 - 8, `bottom ${bottom(t)} is inside the stage`);
});

test('MP-M4: a drill-in to a taller submenu places the menu again, inside the stage margin', () => {
  const t = mk({ w: 400, h: 300 }); growing(t, 0);
  t.menu.open(HOPHIB, 'pointer', { x: 100, y: 170 });
  assert.ok(bottom(t) <= 300 - 8, 'the top level fits');
  key(t, 'ArrowDown'); key(t, 'ArrowRight');
  assert.equal(rowsOf(root(t))[0].hasClass('map-cm-back'), true, 'drilled in');
  assert.ok(bottom(t) <= 300 - 8, `bottom ${bottom(t)} is inside the stage`);
});

test('MP-M4 (Opus review): a submenu open before the lists arrive follows its row when the refreshed menu flips', async () => {
  const t = mk({ w: 800, h: 300 });
  const grown = { on: false };
  t.d.measure = el => (el.getAttribute('role') === 'menu' ? { w: 240, h: 30 * rowsOf(el).length + (grown.on && el === roots(t)[0] ? 100 : 0) } : { w: 0, h: 0 });
  // A stand-in layout: a menu sits at its style, a row 30 px apart inside its menu (the header is ignored).
  const proto = El.prototype as { getBoundingClientRect(): unknown };
  const orig = proto.getBoundingClientRect;
  const menuOf = (e: El): El | null => { for (let p: El | null = e; p; p = p.parent) if (p.getAttribute('role') === 'menu') return p; return null; };
  proto.getBoundingClientRect = function (this: El) {
    if (this.getAttribute('role') === 'menu') return new Rect(parseFloat(this.style.left ?? '0') || 0, parseFloat(this.style.top ?? '0') || 0, 240, t.d.measure(this).h);
    const m = menuOf(this);
    if (this.getAttribute('role') === 'menuitem' && m) return new Rect(parseFloat(m.style.left) || 0, (parseFloat(m.style.top) || 0) + 30 * rowsOf(m).indexOf(this), 240, 30);
    return new Rect();
  };
  try {
    t.menu.open(HOPHIB, 'pointer', { x: 100, y: 100 });
    key(t, 'ArrowDown'); key(t, 'ArrowRight');
    assert.equal(roots(t).length, 2, 'the submenu is open');
    const top0 = parseFloat(root(t).style.top);
    grown.on = true;
    t.over.send = { characters: [{ ...CHARS[0], id: 99, name: 'Extra Pilot' }, ...CHARS] };   // the feed answers with a longer list: the menu is redrawn and taller
    await Promise.resolve(); await Promise.resolve();
    const [r, sub] = roots(t);
    assert.ok(sub, 'the submenu is still open');
    assert.notEqual(parseFloat(r.style.top), top0, 'the menu moved (flipped)');
    const row = rowsOf(r).find(b => b.getAttribute('aria-expanded') === 'true')!;
    assert.equal(parseFloat(sub.style.top), (parseFloat(r.style.top) || 0) + 30 * rowsOf(r).indexOf(row), 'the submenu is level with its row');
    assert.equal(parseFloat(sub.style.left), parseFloat(r.style.left) + 240, 'and beside the menu');
  } finally { proto.getBoundingClientRect = orig; }
});
