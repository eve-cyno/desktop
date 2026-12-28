// BadgeSet (the Badges look's overlay lifecycle) with the real OverlaySet against a fake host that has the real caps: 64 overlays per plugin, `too_large` beyond,
// children closed with their parent. The host calls are recorded in order, so the serial chain shows in the tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadgeSet } from '../src/app/badges.js';
import { OverlaySet, type SyncCtx } from '../src/app/overlays.js';
import { LIMITS } from '../src/logic/limits.js';
import type { BusStatus, ToBadge, ToOverlay } from '../src/bus.js';
import type { DisplayLite, Rect, StatusLook, WindowLite } from '../src/logic/types.js';
import { CHIP_LEVEL } from '../src/vendor/gamelog-state/index.js';
import type { Chip, ChipId } from '../src/vendor/gamelog-state/index.js';
import { clock } from './clock.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const D1: DisplayLite = { id: 1, bounds: R(0, 0, 1920, 1080), scaleFactor: 1 };
const key = (n: number): string => n.toString(16).padStart(32, '0');
const client = (id: number, k: string): WindowLite => ({ id, kind: 'client', key: k, active: false, minimized: false, bounds: R(0, 0, 640, 400) });
const login = (id: number): WindowLite => ({ id, kind: 'login', key: null, active: false, minimized: false, bounds: R(0, 0, 640, 400) });
const err = (code: string): Error => Object.assign(new Error(code), { code });

const chip = (id: ChipId): Chip => ({ id, level: CHIP_LEVEL[id], since: 1, ...(id === 'attack' ? { dpsIn: 10 } : {}) }) as Chip;
const view = (id: ChipId | null = 'attack'): BusStatus => ({ level: id === null ? 'none' : CHIP_LEVEL[id], frame: id === null ? 'none' : 'alert', chip: id === null ? null : chip(id), more: [], late: false });

function rig(o: { look?: StatusLook; show?: boolean } = {}) {
  let nextId = 100;
  const calls: { fn: string; arg: Any }[] = [];
  const open = new Map<number, { type: string; above?: number; visible: boolean; key?: string; bounds: Rect }>();
  const hook: { create?: (p: Any) => void; afterCreate?: (p: Any) => void; list?: () => void; setBounds?: (p: Any) => void } = {};
  const eve = {
    overlays: {
      create: async (p: Any) => {
        calls.push({ fn: 'create', arg: p });
        hook.create?.(p);
        if (open.size >= 64) throw err('too_large');
        if (p.type === 'badge' && [...open.values()].some((x) => x.type === 'badge' && x.above === p.above)) throw new Error('two badge overlays over one thumbnail');
        const id = nextId++;
        const bounds = p.bounds ?? R(0, 0, 384, 216);
        open.set(id, { type: p.type, above: p.above, visible: true, key: p.key, bounds: { ...bounds } });
        return { id, type: p.type, key: p.key ?? null, bounds: { ...bounds }, visible: true };
      },
      close: async (p: Any) => {
        calls.push({ fn: 'close', arg: p });
        if (!open.has(p.id)) throw err('not_found');
        open.delete(p.id);
        for (const [id, x] of [...open]) if (x.above === p.id) open.delete(id); // the host closes the overlays stacked over it
        return true as const;
      },
      update: async (p: Any) => { calls.push({ fn: 'update', arg: p }); const x = open.get(p.id); if (!x) throw err('not_found'); x.visible = p.visible; return true as const; },
      raise: async (p: Any) => { calls.push({ fn: 'raise', arg: p }); return true as const; },
      list: async () => { calls.push({ fn: 'list', arg: {} }); hook.list?.(); return [...open].map(([id, x]) => ({ id, type: x.type, key: x.key ?? null, bounds: { ...x.bounds }, visible: x.visible })); },
      setBounds: async (p: Any) => { calls.push({ fn: 'setBounds', arg: p }); hook.setBounds?.(p); for (const i of p.items) { const x = open.get(i.id); if (!x) throw err('not_found'); x.bounds = { ...i.bounds }; } return true as const; },
    },
  };
  // The host moves a thumbnail (a display change, a drag of its page): the overlays stacked over it are carried by the same delta.
  const moveThumb = (id: number, to: Rect): void => {
    const t = open.get(id)!; const dx = to.x - t.bounds.x, dy = to.y - t.bounds.y;
    t.bounds = { ...to };
    for (const x of open.values()) if (x.above === id) x.bounds = { ...x.bounds, x: x.bounds.x + dx, y: x.bounds.y + dy };
  };
  const posted: (ToOverlay | ToBadge)[] = [];
  const state = { look: (o.look ?? 'badges') as StatusLook, show: o.show ?? true };
  const clk = clock();
  const set: OverlaySet = new OverlaySet(eve as Any, () => {}, { timers: clk, onGone: (k) => badges.reconcile(k) });
  const badges: BadgeSet = new BadgeSet(eve as Any, {
    look: () => state.look, show: () => state.show, thumb: (k) => set.get(k), thumbs: () => set.keys(), serial: (j) => set.serial(j), post: (m) => posted.push(m),
    sleep: () => Promise.resolve(), timers: clk,
  });
  const ctx = (): SyncCtx => ({ layout: {}, displays: [D1], sizeOf: () => ({ width: 320, height: 180 }), names: {} });
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await set.serial(async () => { await Promise.resolve(); }); };
  const idsCreated: number[] = [];
  const origCreate = eve.overlays.create;
  eve.overlays.create = async (p: Any) => { const info = await origCreate(p); if (p.type === 'badge') { idsCreated.push(info.id); hook.afterCreate?.(p); } return info; };
  const badgeCalls = (_fn: 'create'): Any[] => calls.filter((c) => c.fn === 'create' && c.arg.type === 'badge').map((c) => c.arg);
  const openBadges = (): number => [...open.values()].filter((x) => x.type === 'badge').length;
  return { eve, calls, moveThumb, open, posted, state, set, badges, ctx, settle, badgeCalls, openBadges, hook, clk, idsCreated };
}

test('a character thumbnail with a chip (miningActive included) gets one clickThrough badge overlay above it, with its bounds and no key', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx());
  r.badges.noteStatus(key(1), view('miningActive'));
  r.badges.noteStatus(key(2), view('attack'));
  await r.settle();
  const thumb1 = r.set.get(key(1))!, thumb2 = r.set.get(key(2))!;
  const creates = r.badgeCalls('create');
  assert.equal(creates.length, 2);
  assert.deepEqual(creates[0], { type: 'badge', clickThrough: true, above: thumb1.id, bounds: thumb1.bounds });
  assert.deepEqual(creates[1], { type: 'badge', clickThrough: true, above: thumb2.id, bounds: thumb2.bounds });
  assert.ok(creates.every((c) => !('key' in c)));
  r.badges.noteStatus(key(1), view('miningActive')); // the same status again: nothing new
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 2);
});

test('every shown thumbnail gets one layer with no status at all: a login spot too, in every look, with Show statuses off', async () => {
  for (const [look, show] of [['badges', true], ['chip', true], ['strip', true], ['badges', false]] as const) {
    const r = rig({ look, show });
    await r.set.sync([client(1, key(1)), login(2)], r.ctx());
    r.badges.reconcileAll();
    await r.settle();
    const creates = r.badgeCalls('create');
    assert.equal(creates.length, 2, `${look} ${show}`);
    for (const c of creates) assert.deepEqual(Object.keys(c).sort(), ['above', 'bounds', 'clickThrough', 'type']);
    assert.equal(r.badges.has(key(1)), true);
    assert.equal(r.badges.has('login:1'), true);
    assert.equal(r.openBadges(), 2);
    r.badges.reconcileAll(); // again: nothing new
    await r.settle();
    assert.equal(r.badgeCalls('create').length, 2);
  }
});

test('the layer opens with the thumbnail, closes with it, and an empty slot (no thumbnail) has none', async () => {
  const r = rig();
  r.badges.reconcileAll();
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 0, 'no thumbnail, no layer');
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.reconcileAll();
  await r.settle();
  assert.equal(r.openBadges(), 1);
  await r.set.sync([], r.ctx());
  r.clk.advance(60_000);
  r.badges.reconcile(key(1));
  await r.settle();
  assert.equal(r.openBadges(), 0, 'the grace hid the thumbnail: its layer is closed');
});

test('chip content only for the Badges look with Show statuses on and a chip status; a frame-only status reaches the layer in every look', async () => {
  const frameOnly: BusStatus = { level: 'attention', frame: 'attention', chip: null, more: [], late: false };
  for (const [look, show, chips] of [['badges', true, true], ['chip', true, false], ['strip', true, false], ['badges', false, false]] as const) {
    const r = rig({ look, show });
    await r.set.sync([client(1, key(1))], r.ctx());
    r.badges.noteStatus(key(1), view('attack'));
    await r.settle();
    assert.equal(r.openBadges(), 1, `${look} ${show}: layer open`);
    r.posted.length = 0;
    r.badges.noteStatus(key(1), view('jammed'));
    const sent = r.posted.find((m) => m.t === 'bstatus') as Any;
    assert.equal(sent.view.chip?.id ?? null, chips ? 'jammed' : null, `${look} ${show}: chip`);
    assert.equal(sent.view.frame, view('jammed').frame, 'the frame level is always sent');
    if (!chips) assert.deepEqual(sent.view.more, []);
    r.posted.length = 0;
    r.badges.noteStatus(key(1), frameOnly);
    await r.settle();
    assert.deepEqual(r.posted.filter((m) => m.t === 'bstatus'), [{ t: 'bstatus', overlayKey: key(1), view: frameOnly }]);
    assert.equal(r.openBadges(), 1, 'a frame-only status keeps the layer');
  }
});

test('switching the look or Show statuses changes the chip content, never the layer: no close, no new create', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  let prevChip = true; // the content the layer was sent last: the chip of the first status
  for (const [look, show] of [['strip', true], ['badges', false], ['badges', true], ['chip', true]] as const) {
    r.state.look = look; r.state.show = show;
    r.posted.length = 0;
    r.badges.reconcileAll();
    await r.settle();
    const sent = r.posted.filter((m) => m.t === 'bstatus') as Any[];
    const chipOn = look === 'badges' && show;
    assert.equal(sent.length, chipOn === prevChip ? 0 : 1, `${look} ${show}: sent only when the content changed`);
    if (sent.length > 0) assert.equal(sent[0].view.chip === null, !chipOn, `${look} ${show}: chip content`);
    prevChip = chipOn;
  }
  assert.equal(r.badgeCalls('create').length, 1);
  assert.equal(r.calls.filter((c) => c.fn === 'close').length, 0);
});

test('each reason to close gives exactly one close of the layer: only the thumbnail going, never a status or a setting', async () => {
  const many = Array.from({ length: 32 }, (_, i) => client(i + 1, key(i + 1)));
  const reasons: [string, ReadonlyArray<WindowLite>, (r: ReturnType<typeof rig>) => Promise<void> | void][] = [
    ['the thumbnail overlay goes (dropById)', [client(1, key(1))], (r) => { r.set.dropById(r.set.get(key(1))!.id); }],
    ['the thumbnail is evicted', many, async (r) => { await r.set.sync(many.slice(1).concat(client(99, key(99))), r.ctx()); }],
    ['the grace hides the thumbnail', [client(1, key(1))], async (r) => { await r.set.sync([], r.ctx()); r.clk.advance(60_000); r.badges.reconcile(key(1)); }],
  ];
  for (const [name, wins, act] of reasons) {
    const r = rig();
    await r.set.sync([...wins], r.ctx());
    r.badges.noteStatus(key(1), view('attack'));
    await r.settle();
    assert.equal(r.openBadges(), 1, name);
    const bid = r.idsCreated[0];
    await act(r);
    await r.settle();
    assert.equal(r.calls.filter((c) => c.fn === 'close' && c.arg.id === bid).length, 1, `${name}: one close of the layer`);
    assert.equal(r.openBadges(), 0, name);
  }
});

test('a flapping status gives one layer, never a second one, and no close', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  for (let i = 0; i < 20; i++) { r.badges.noteStatus(key(1), view(i % 2 === 0 ? 'attack' : null)); if (i % 3 === 0) await Promise.resolve(); }
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 1);
  assert.equal(r.calls.filter((c) => c.fn === 'close').length, 0);
  assert.equal(r.openBadges(), 1);
});

test('32 thumbnails with a status open 64 overlays in all, no too_large; the 33rd client has neither', async () => {
  assert.equal(LIMITS.badgeOverlays, LIMITS.slots);
  const r = rig();
  const wins = Array.from({ length: 33 }, (_, i) => client(i + 1, key(i + 1)));
  await r.set.sync(wins, r.ctx());
  for (let i = 1; i <= 33; i++) r.badges.noteStatus(key(i), view('attack'));
  await r.settle();
  assert.equal(r.open.size, 64);
  assert.equal(r.openBadges(), 32);
  assert.equal(r.badges.size, 32);
  assert.ok(!r.posted.some((m) => m.t === 'bfallback'), 'no refusal');
  assert.equal(r.set.has(key(33)), false);
  assert.equal(r.badges.has(key(33)), false);
});

test('a badge create never runs while an eviction is pending: both are on the one serial chain, in call order', async () => {
  const r = rig();
  const wins = Array.from({ length: 32 }, (_, i) => client(i + 1, key(i + 1)));
  await r.set.sync(wins, r.ctx());
  // client 1 left (its overlay is stale), client 99 arrives: sync evicts key(1)'s thumbnail. A badge create for key(2) is asked right after the sync.
  const next = wins.slice(1).concat(client(99, key(99)));
  const s = r.set.sync(next, r.ctx());
  r.badges.noteStatus(key(2), view('attack'));
  await s;
  await r.settle();
  const order = r.calls.slice(32).map((c) => `${c.fn}:${c.arg.type ?? (c.arg.id !== undefined ? 'id' : '')}`);
  const closeAt = order.indexOf('close:id'), thumbAt = order.indexOf('create:thumb'), badgeAt = order.indexOf('create:badge');
  assert.ok(closeAt >= 0 && closeAt < thumbAt && thumbAt < badgeAt, order.join(','));
  // the other way round: a badge create first, then a sync: the create is finished before the sync's first host call
  const r2 = rig();
  await r2.set.sync(wins, r2.ctx());
  r2.badges.noteStatus(key(2), view('attack'));
  const s2 = r2.set.sync(next, r2.ctx());
  await s2; await r2.settle();
  const order2 = r2.calls.slice(32).map((c) => `${c.fn}:${c.arg.type ?? (c.arg.id !== undefined ? 'id' : '')}`);
  assert.ok(order2.indexOf('create:badge') < order2.indexOf('close:id'), order2.join(','));
});

test('fallback: a refused create tells the thumbnail to draw its Chip; a status change or a config change retries once; success ends the fallback', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  let refuse = true;
  r.hook.create = (p) => { if (p.type === 'badge' && refuse) throw err('too_large'); };
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 1);
  assert.deepEqual(r.posted.filter((m) => m.t === 'bfallback'), [{ t: 'bfallback', overlayKey: key(1), on: true }]);
  assert.equal(r.badges.has(key(1)), false);
  assert.equal(r.badges.isFallback(key(1)), true);
  r.badges.reconcile(key(1)); // nothing else retries: no unbounded loop
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 1);
  r.badges.noteStatus(key(1), view('jammed')); // a status change: one more try, refused again
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 2);
  r.badges.reconcileAll(); // a pass (focus or title change): no retry
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 2, 'a plain reconcileAll does not retry');
  r.badges.reconcileAll({ retry: true }); // a config change: one more try
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 3);
  assert.equal(r.posted.filter((m) => m.t === 'bfallback').length, 1, 'still the fallback, said once');
  refuse = false;
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 4);
  assert.equal(r.badges.has(key(1)), true);
  assert.deepEqual(r.posted.filter((m) => m.t === 'bfallback').pop(), { t: 'bfallback', overlayKey: key(1), on: false });
});

test('a refused layer gives the Chip fallback only for the Badges look with Show statuses on; no throw, no ring, no layer; the look decides it live', async () => {
  for (const [look, show] of [['chip', true], ['strip', true], ['badges', false]] as const) {
    const r = rig({ look, show });
    await r.set.sync([client(1, key(1))], r.ctx());
    r.hook.create = (p) => { if (p.type === 'badge') throw err('too_large'); };
    r.badges.noteStatus(key(1), view('attack'));
    r.badges.reconcileAll();
    await r.settle();
    assert.equal(r.openBadges(), 0, `${look} ${show}`);
    assert.equal(r.badges.isFallback(key(1)), false);
    assert.deepEqual(r.posted.filter((m) => m.t === 'bfallback'), [], `${look} ${show}: no fallback`);
  }
  const r = rig({ look: 'chip' });
  await r.set.sync([client(1, key(1))], r.ctx());
  r.hook.create = (p) => { if (p.type === 'badge') throw err('too_large'); };
  r.badges.reconcileAll();
  await r.settle();
  r.state.look = 'badges';
  r.badges.reconcileAll();
  await r.settle();
  assert.deepEqual(r.posted.filter((m) => m.t === 'bfallback'), [{ t: 'bfallback', overlayKey: key(1), on: true }], 'the look switched to Badges: the Chip is drawn now');
  r.state.look = 'strip';
  r.badges.reconcileAll();
  await r.settle();
  assert.deepEqual(r.posted.filter((m) => m.t === 'bfallback').pop(), { t: 'bfallback', overlayKey: key(1), on: false });
});

test('a rate_limited create is asked again (retry.ts) and then succeeds without a fallback', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  let n = 0;
  r.hook.create = (p) => { if (p.type === 'badge' && n++ < 2) throw err('rate_limited'); };
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 3);
  assert.equal(r.badges.has(key(1)), true);
  assert.ok(!r.posted.some((m) => m.t === 'bfallback'));
});

test('pair visibility: hide and show go parent first, then child; a show raises the parent; no badge stays visible over a hidden thumbnail', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1)), client(2, key(2))], r.ctx());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  const t1 = r.set.get(key(1))!.id, b1 = r.idsCreated[0];
  r.calls.length = 0;
  const hide = new Set<string>();
  await r.set.setVisible(hide);
  await r.badges.setVisible(hide);
  assert.deepEqual(r.calls.filter((c) => c.arg.id === t1 || c.arg.id === b1).map((c) => `${c.fn}:${c.arg.id}:${c.arg.visible}`), [`update:${t1}:false`, `update:${b1}:false`]);
  assert.ok([...r.open.values()].every((x) => !x.visible), 'hide-all leaves nothing visible');
  r.calls.length = 0;
  const all = new Set([key(1), key(2)]);
  await r.set.setVisible(all);
  await r.badges.setVisible(all);
  assert.deepEqual(r.calls.filter((c) => c.arg.id === t1 || c.arg.id === b1).map((c) => `${c.fn}:${c.arg.id}:${c.arg.visible ?? ''}`), [`update:${t1}:true`, `update:${b1}:true`, `raise:${t1}:`]);
  assert.ok([...r.open.values()].every((x) => x.visible));
  r.calls.length = 0;
  await r.badges.setVisible(all); // nothing changed: no host call
  assert.equal(r.calls.length, 0);
});

test('a badge opened over a hidden thumbnail is hidden at once', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  await r.set.setVisible(new Set());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.equal(r.badges.has(key(1)), true);
  assert.equal([...r.open.values()].filter((x) => x.type === 'badge')[0].visible, false);
});

test('the badge page crashing (dropById) is forgotten without a close, and reopened on the next view', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  const bid = r.idsCreated[0];
  assert.equal(r.badges.dropById(bid), key(1));
  assert.equal(r.badges.dropById(bid), null);
  assert.equal(r.badges.has(key(1)), false);
  await r.settle();
  assert.equal(r.calls.filter((c) => c.fn === 'close').length, 0);
  assert.equal(r.badgeCalls('create').length, 1, 'not reopened by itself');
  r.open.delete(bid);
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.equal(r.badgeCalls('create').length, 2);
});

test('hello: the page that says its overlay id gets its bind and the last status; a status change reaches an open badge', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  const bid = r.idsCreated[0];
  r.posted.length = 0;
  assert.equal(r.badges.bindById(bid + 1), false);
  assert.equal(r.badges.bindById(bid), true);
  assert.deepEqual(r.posted, [{ t: 'bbind', overlayKey: key(1), overlayId: bid }, { t: 'bstatus', overlayKey: key(1), view: view('attack') }, { t: 'bbound', overlayKey: key(1), badgeId: bid }]); // the last one: the thumbnail page resends slot and hover now that this page listens
  r.posted.length = 0;
  r.badges.noteStatus(key(1), view('jammed'));
  await r.settle();
  assert.deepEqual(r.posted, [{ t: 'bstatus', overlayKey: key(1), view: view('jammed') }]);
});

test('the thumbnail page learns its badge overlay id (bbound) when it opens, and null when it closes or is dropped', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.reconcileAll(); // the layer opens with no status
  await r.settle();
  const bid = r.idsCreated[0];
  assert.deepEqual(r.posted.filter((m) => m.t === 'bbound'), [{ t: 'bbound', overlayKey: key(1), badgeId: bid }]);
  r.posted.length = 0;
  await r.set.sync([], r.ctx());
  r.clk.advance(60_000);
  r.badges.reconcile(key(1));
  await r.settle();
  assert.deepEqual(r.posted.filter((m) => m.t === 'bbound'), [{ t: 'bbound', overlayKey: key(1), badgeId: null }]);
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.reconcileAll();
  await r.settle();
  r.posted.length = 0;
  r.badges.dropById(r.idsCreated[1]);
  assert.deepEqual(r.posted.filter((m) => m.t === 'bbound'), [{ t: 'bbound', overlayKey: key(1), badgeId: null }]);
  assert.equal(r.badges.badgeIdOf(key(1)), null);
});

const badgeOf = (r: ReturnType<typeof rig>, k: string): { id: number; bounds: Rect } => { const id = r.badges.badgeIdOf(k)!; return { id, bounds: r.open.get(id)!.bounds }; };

test('a new badge is put at its thumbnail\'s real rect when a display change moved the thumbnail and onMoved never reached the main page (a)', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  const thumb = r.set.get(key(1))!;
  r.moveThumb(thumb.id, R(700, 300, 384, 216)); // the main page's rect is still the old one
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.deepEqual(badgeOf(r, key(1)).bounds, R(700, 300, 384, 216));
  assert.equal(r.calls.filter((c) => c.fn === 'list').length, 1);
  assert.equal(r.calls.filter((c) => c.fn === 'setBounds').length, 1);
});

test('a status that arrives right after a drag release, before the main page has the new position, still gets its badge over the thumbnail (b)', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  const thumb = r.set.get(key(1))!;
  r.moveThumb(thumb.id, R(thumb.bounds.x + 120, thumb.bounds.y + 40, thumb.bounds.width, thumb.bounds.height)); // dropped; `placed` is not here yet
  r.badges.noteStatus(key(1), view('tackled'));
  await r.settle();
  assert.deepEqual(badgeOf(r, key(1)).bounds, r.open.get(thumb.id)!.bounds);
});

test('a badge create between the main page\'s place and the thumbnail page\'s move is not offset twice (c)', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  const thumb = r.set.get(key(1))!;
  const target = R(thumb.bounds.x + 200, thumb.bounds.y + 100, thumb.bounds.width, thumb.bounds.height);
  r.set.noteBounds(key(1), target); // the main page's `place` already says: target
  r.hook.afterCreate = () => { r.moveThumb(thumb.id, target); }; // the page's move lands after the create: the host carries the badge by the delta
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.deepEqual(badgeOf(r, key(1)).bounds, target);
});

test('the host moving a thumbnail updates the main page\'s rect for it', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  const id = r.set.get(key(1))!.id;
  r.set.noteBoundsById(id, R(5, 6, 384, 216));
  assert.deepEqual(r.set.get(key(1))!.bounds, R(5, 6, 384, 216));
  r.set.noteBoundsById(9999, R(1, 1, 1, 1)); // not ours: ignored
});

test('followMoved asks again while the host says rate_limited, and then puts the badge at the thumbnail\'s rect', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  const thumb = r.set.get(key(1))!;
  let refuse = 2;
  r.hook.setBounds = () => { if (refuse > 0) { refuse--; throw err('rate_limited'); } };
  const to = R(40, 50, 384, 216);
  r.set.noteBoundsById(thumb.id, to);
  const before = r.calls.filter((c) => c.fn === 'setBounds').length;
  await r.badges.followMoved(thumb.id, to);
  assert.equal(r.calls.filter((c) => c.fn === 'setBounds').length - before, 3);
  assert.deepEqual(badgeOf(r, key(1)).bounds, to);
});

test('followMoved uses the thumbnail rect the main page has when it runs, not the older one of the event', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  const thumb = r.set.get(key(1))!;
  const stale = R(40, 50, 384, 216), newer = R(90, 95, 384, 216);
  r.set.noteBoundsById(thumb.id, newer); // a `place` landed after the event
  await r.badges.followMoved(thumb.id, stale);
  assert.deepEqual(badgeOf(r, key(1)).bounds, newer);
});

test('a layer is sent its view only when it changed: not on every reconcileAll, again after a rebind, a look change or a recreated layer', async () => {
  const r = rig();
  await r.set.sync([client(1, key(1))], r.ctx());
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  const n = (): number => r.posted.filter((m) => m.t === 'bstatus').length;
  const base = n();
  for (let i = 0; i < 3; i++) r.badges.reconcileAll();
  r.badges.noteStatus(key(1), view('attack'));
  await r.settle();
  assert.equal(n(), base, 'nothing changed: nothing sent');
  r.badges.noteStatus(key(1), view('jammed'));
  assert.equal(n(), base + 1, 'a changed view is sent');
  const id = r.badges.badgeIdOf(key(1))!;
  assert.equal(r.badges.bindById(id), true);
  assert.equal(n(), base + 2, 'a new hello gets the view again');
  r.state.look = 'badges'; r.state.show = true;
  r.badges.reconcileAll();
  const afterLook = n();
  r.badges.reconcileAll();
  assert.equal(n(), afterLook, 'a look change is sent once');
  assert.ok(afterLook >= base + 2);
  // the thumbnail goes, the layer closes and is forgotten; a new one gets the view again
  await r.set.sync([], r.ctx()); r.clk.advance(60_000); r.badges.reconcile(key(1)); await r.settle();
  assert.equal(r.badges.has(key(1)), false);
  await r.set.sync([client(1, key(1))], r.ctx()); r.badges.reconcileAll(); await r.settle();
  assert.equal(r.badges.has(key(1)), true);
  assert.ok(n() > afterLook, 'the recreated layer is sent the view again');
});
